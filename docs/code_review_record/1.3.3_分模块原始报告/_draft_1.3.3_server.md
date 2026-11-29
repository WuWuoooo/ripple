# Ripple 1.3.3 代码审查 · 服务端 + 构建/CI/测试/配置（草稿）

- 审查对象：`/sdcard/DSHBox/ripple`，version.json = 1.3.3 / versionCode 133
- 审查范围（只读，未修改任何源码）：`server.js`（1349 行）、`server-security.js`（231 行）、`tests/*.js`、`.github/workflows/*.yml`、`scripts/check-manifest-consistency.js`、`android/build.gradle`、`android/sync-version.sh`、`android/build-apk.sh`、`version.json`、`.editorconfig`、`.gitignore`，README/CHANGELOG 仅扫版本与功能描述一致性
- 基线实测：`bash tests/run.sh` → 169/169 全绿；`node scripts/check-manifest-consistency.js` → 全通过；版本号四处一致
- 结论：**无 blocker；1 high / 1 medium / 5 low**。最严重的是登出竞态导致登录态复活（server.js:620）。

---

## [HIGH] S-01 登出竞态：慢请求的 Set-Cookie 在登出后把登录态复活

- **文件/行号**：`server.js:620`（`const epochAtStart = cookieEpoch;` 所在位置），配合 `server.js:489` 定义、`server.js:617-619` 注释、`server.js:648-663` 合并逻辑、`server.js:734-753` logout 分支
- **问题描述**：`ncmPost()` 的注释明确写「发出请求时记下代际」，但 `const epochAtStart = cookieEpoch` 实际写在 `https.request(..., (res) => {...})` 的 **response 回调里**（第 620 行），也就是「响应头到达时」才记录，而不是「请求发出时」。

  竞态时序：
  1. 用户操作触发一个带登录态的慢请求 A（如 `status` 会串发 vip/level/like 三个子请求，或大歌单 `playlist`）；A 发出时代际为 0。
  2. 用户点退出：`ncmPost('logout')` 快速返回，`cookieEpoch += 1`（→1）、`cookieJar = ''`、`saveCookie()` 落盘清空（第 747-749 行）。
  3. 慢请求 A 的响应头此时才到达，第 620 行记录 `epochAtStart = cookieEpoch`，拿到的是**已自增的 1**。
  4. A 的 `res.on('end')` 收到 `Set-Cookie: MUSIC_U=...`，第 649 行比较 `epochAtStart(1) !== cookieEpoch(1)` 为 false → **不丢弃**，把 `MUSIC_U` 合并回 `cookieJar` 并 `saveCookie()` 写盘。

  结果：界面已显示「已退出」，但磁盘 `.ripple-cookie` 里 `MUSIC_U` 被复活，下次启动又处于登录态。这是 1.2.2 审查 S-03 的**不完整修复**：代际机制建对了，但采样点放错，保护形同虚设（只有当慢请求的响应头在 logout **之前**到达时才生效，而 logout 本身也是一次网络往返，这个窗口很常见）。
- **可复现步骤**：
  1. 登录态下打开一个会发慢请求的页面（首页并发 `status` + `recommend` + `toplist`）。
  2. 立即点「退出登录」。
  3. 等待 2~5 秒，查看数据目录 `.ripple-cookie`；或重启 server 后看是否仍处于登录态。
  4. 实测：用最小脚本按上述时序模拟（`https.request` 的 res 回调延迟 > logout 完成时间），现状实现最终 `cookieJar = "MUSIC_U=OLD"`（复活）；把采样点移到 `https.request` 调用前则 `cookieJar = ""`（正确）。
- **修改建议**：把第 620 行 `const epochAtStart = cookieEpoch;` 移到 `https.request({...}, callback)` **调用之前**（即 `ncmPost` 函数体内、`const req = https.request` 之前），让每个请求在发出瞬间锁定代际；删除 res 回调里的那一行。同时补一个「采样点位置」的静态断言（现有 `tests/review-1.3.1.test.js:520` 只断言了字符串 `/const epochAtStart = cookieEpoch/` 存在，无法区分位置，建议改为断言它出现在 `https.request` 之前，或补一个真实时序的 e2e 用例）。

---

## [MEDIUM] M-01 「换 IP 后失效」e2e 测试名不副实，server.js 侧令牌 IP 绑定零覆盖

- **文件/行号**：`tests/server-http.test.js:122`（测试标题）、`tests/server-http.test.js:162-176`（所谓「换 IP」用例）、`server.js:286-294`（server.js 自己的 `tokenValid`）
- **问题描述**：用例标题为「令牌：签发可用、换 IP 后失效」，但 helper `request()`（第 72-73 行）把 `host: '127.0.0.1'` 写死，第二个请求 `useOtherIp` 其实是**同一来源 IP**。本次改动把断言从「=== 200」放宽成「!== 401 && !== 403」并在注释里直说「本机同 IP，令牌仍应有效」——即该用例实际验证的是「同 IP 仍有效」，与标题宣称的「换 IP 失效」完全相反，真正的「换 IP 即失效」在 e2e 层没有任何断言。令牌绑定 IP 是 `/ncm/*`（携带用户网易云登录态）的关键防线之一；目前只有 `server-security.js` 的纯函数 `sec.tokenValid` 在单测里覆盖了 IP 不符（`tests/server-security.test.js:295`），而 `server.js:286` 那份按 IP 查桶的实际鉴权实现没有任何 e2e 验证。测试标题还会误导后来者以为这条防线已被守住。
- **可复现步骤**：
  1. 阅读 `tests/server-http.test.js:122` 的标题与第 162-176 行断言，可见断言与标题矛盾。
  2. `grep -n "tokenValid" server.js server-security.js tests/*.js` 可见 server.js 的 `tokenValid`（286 行）没有任何测试直接覆盖。
  3. 用 Socket 绑定不同源 IP 或注入 `req.socket.remoteAddress` 发请求，可见服务端确实会拒（逻辑本身没坏），但测试没测。
- **修改建议**：把标题改为「令牌：签发可用、同 IP 内有效、无令牌 401」；若要真覆盖 IP 绑定，在 e2e 里用 `http.request({ localAddress })` 绑定另一个 loopback 别名（如 127.0.0.2，Linux/Android 可用）发请求并断言 401，或把 `server.js` 的 `tokenValid` 改成直接复用可注入的纯函数后单测。至少不要让标题与断言矛盾。

---

## [LOW] L-01 desktop-build.yml 的 push.paths 引用了不存在的 workflow 文件名

- **文件/行号**：`.github/workflows/desktop-build.yml:23`（`- '.github/workflows/desktop.yml'`）
- **问题描述**：push 的 paths 过滤器里写的是 `'.github/workflows/desktop.yml'`，但本仓库实际文件是 `.github/workflows/desktop-build.yml`（`ls .github/workflows/` 只有 `build.yml` 与 `desktop-build.yml`）。后果：仅修改该 workflow 文件本身、并推到 `feat/desktop-*` 分支时，paths 过滤不匹配，push 构建不会触发；`pull_request.paths`（第 25-30 行）也没有任何 `.github/workflows` 条目，PR 里单独改它同样不触发校验。这是一个拼写/文件名漂移导致的配置失效。
- **可复现步骤**：在 `feat/desktop-tauri` 分支只改 `.github/workflows/desktop-build.yml` 并提交 push，观察 Actions 里 desktop workflow 不会因这次 push 启动（对比改 `desktop/**` 下的文件会启动）。
- **修改建议**：第 23 行改为 `'.github/workflows/desktop-build.yml'`；并考虑在 `pull_request.paths` 也加上该路径，使 workflow 自身的改动能被 CI 校验。

---

## [LOW] L-02 server.js:456 注释「轮换窗口只有 3 个槽位」与实现不符

- **文件/行号**：`server.js:456`（`/* 每个 IP 的令牌签发限流：轮换窗口只有 3 个槽位... */`）
- **问题描述**：实际 `TOKEN_KEEP_PREV = 5`、`TOKEN_PER_IP = 6`（第 191-193 行），即每 IP 6 个槽位。第 456 行仍沿用旧的「3 个槽位」说法，与同文件第 140-145 行（已正确写 5 个旧令牌）、第 1208 行（`TOKEN_KEEP_PREV+1`）自相矛盾。陈旧注释会让维护者误判限流强度。
- **可复现步骤**：对照 `server.js:191-193` 与 `server.js:456` 即可见数值冲突。
- **修改建议**：改为「每 IP 轮换窗口为 TOKEN_PER_IP（=6）个槽位」，或直接引用常量名而不写死数字。

---

## [LOW] L-03 app/sw.js:40 注释「只保留最近 3 个（新 + 2 旧）」与实现不符

- **文件/行号**：`app/sw.js:40`
- **问题描述**：SW 注释描述令牌轮换窗口为「最近 3 个（新 + 2 旧）」，而服务端实际是每 IP 6 个（`TOKEN_PER_IP = 6`，5 旧 + 1 新）。这段注释是解释「为什么令牌脚本绝不能缓存」的论据之一，数字写错虽不影响逻辑（结论仍成立），但会误导后来者判断旧令牌的有效期窗口。
- **可复现步骤**：对照 `server.js:191-193` 与 `app/sw.js:40` 可见数值冲突。
- **修改建议**：把「最近 3 个（新 + 2 旧）」改为「每个来源 IP 6 个（新 + 5 旧）」。

---

## [LOW] L-04 CHANGELOG.md:106 写的测试条数与实现不符

- **文件/行号**：`CHANGELOG.md:106`（「新增 tests/lyricfill.test.js（21 条）」）vs `tests/lyricfill.test.js`
- **问题描述**：CHANGELOG 1.3.3 章节称 `tests/lyricfill.test.js` 有 21 条用例，实际文件里 `test(` 出现 31 次（31 条）。属于 1.3.3 功能描述与交付物不一致。
- **可复现步骤**：`grep -c '^test(' tests/lyricfill.test.js` → 31；对照 CHANGELOG.md:106 的「21 条」。
- **修改建议**：把 CHANGELOG 的「21 条」更新为实际数量（31 条），或改为不写死数字的表述。

---

## [LOW] L-05 README.md:243 Java 类数落后于实际（11 vs 12）

- **文件/行号**：`README.md:243`（「Java 外壳（11 个类，见 CONTRIBUTING.md 的『代码结构』）」）
- **问题描述**：`find android/app/src/main/java -name '*.java' | wc -l` = 12，README 写 11。`.github/workflows/build.yml:122-135` 已有一条「仅告警」的检查会因此报 warning；1.3.3 新增了歌词窗相关 Java 类后类数增长，文档未同步。属于功能/结构描述一致性问题（用户要求 README 只扫此类一致性，故列入）。
- **可复现步骤**：按上面命令数出 12 个类，对照 README.md:243 的「11 个类」；或看 CI 的 check job 输出的 warning。
- **修改建议**：把 README 的「11 个类」改为「12 个类」，并同步 `CONTRIBUTING.md` 的代码结构树（CI 告警文案也指向它）。

---

## 复核但未列为问题的点（避免误报）

- Host 白名单 / `.local` 单标签收紧 / DNS rebinding：`server-security.js:30,44-107`，单测齐全，未发现绕过。
- 上游路径校验 `assertUpstreamPath`：`server-security.js:195-203` 拼 URL 前 + 归一化后两道闸，`comments` 的 id 纯数字校验（`server.js:866-867`）到位。
- 静态服务路径穿越 / NUL / 畸形转义：`server.js:953-981`、`tests/server-http.test.js:199-211` 已覆盖。
- 请求体按字节计数（R-20）、响应体 16MB 上限（S-10）、上游断流 error/aborted/close 兜底、25s 硬上限：均在位。
- 令牌按 IP 分桶（S-01）、签发限流、仅 GET、浏览器信号三层：`server.js:191-194,273-294,447-460,1188-1227` 逻辑自洽（IP 绑定的 e2e 缺口见 M-01）。
- Service Worker 不接管 `/ripple-token.js`：`app/sw.js:51` 处理正确（仅注释数字陈旧，见 L-03）。
- 版本号同步：`version.json` → build.gradle / Java / version.js / sw.js / tauri.conf.json / Cargo.toml / Cargo.lock 四处 + 桌面两份，`scripts/check-manifest-consistency.js` 与两个 workflow 交叉校验，实测全部一致（1.3.3 / 133）。
- CI action 大版本（checkout@v7 / setup-node@v7 / setup-java@v6 / upload-artifact@v7 / download-artifact@v5）经 GitHub API 核实均为现存版本，无失效引用。
- `git diff` 显示本轮相对基线改动集中在注释与测试断言放宽（server.js 仅改注释、desktop-build.yml 仅改注释、server-http.test.js 放宽断言），未引入新的功能代码缺陷；HIGH 问题为既有代码遗留、本轮未修。
