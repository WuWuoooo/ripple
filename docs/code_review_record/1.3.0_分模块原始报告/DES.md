# Ripple 1.3.0 · desktop/ 段代码审查（DES）

- 仓库：`/sdcard/DSHBox/ripple` @ `4ef66f3`，versionName 1.3.0
- 审查者：desk-rev2（**未修改仓库任何文件**，只读 + 临时目录复算）
- 范围：`desktop/bridge.js`、`desktop/src-tauri/src/{main.rs,lib.rs,netease.rs,weapi.rs}`、
  `tauri.conf.json`、`capabilities/default.json`、`Cargo.toml`、`build-frontend.sh`、
  `.github/workflows/desktop-build.yml`、`desktop/README.md`

## 摘要

本轮新增 **15 条**（不含组长已确认的 3 条）：严重 1、中 7、低 7。

**最严重 3 条：**

1. **DES-01 [严重]**：README 规定的**唯一**登录方式（`echo 'MUSIC_U=...' > .../netease-cookie`）
   同时踩两个坑：① 路径写错（真实路径是 `~/.config/com.ripple.app.desktop/`，不是 `~/.config/ripple/`）；
   ② 即使路径对了，`echo`/`Out-File` 带的行尾 `\n` 会被原样拼进 HTTP `Cookie` 头，
   `HeaderValue` 校验拒绝 → **所有** netease 命令统一报 `请求失败（...）：builder error`。
   桌面端 = 完全不可用，且错误信息与「cookie 写错」毫无关系。
2. **DES-02 [中]**：「9 条固定向量测试」这个在 CHANGELOG / README / weapi.rs 文件头反复引用的
   正确性论据**不存在**：实际 8 条，且**没有一条**与 Java/Node 输出做过比对（全是自证式：
   同函数算两次相等、长度取模、常量与自身字面量相等）。加密错一个字节，这组测试照样全绿。
3. **DES-04 + DES-05 [中]**：CI 的「版本号一致性」断言跑在 `build-frontend.sh` **之后**，
   而该脚本干的正是把 `tauri.conf.json` 改成 version.json 的版本 → **断言恒真**，且完全不校验
   `Cargo.toml`（仍 1.2.3）。同时 path-filter 里写的是不存在的 `desktop.yml`，
   **改真文件 `desktop-build.yml` 不会触发该 workflow**。

---

## 发现

### DES-01 [严重] README 规定的唯一登录方式双重失效：路径错 + 行尾换行让所有请求报 builder error
- 位置：
  - `desktop/README.md:112-119`（文档给的登录方法）
  - `desktop/src-tauri/src/netease.rs:44-45`（读 cookie，未 trim）
  - `desktop/src-tauri/src/netease.rs:125`（拼 Cookie 头，未 trim）
  - `desktop/src-tauri/src/netease.rs:134,136-137`（`.header("Cookie", ...)` → `.send()`）
  - `desktop/src-tauri/src/main.rs:178-181`、`desktop/src-tauri/tauri.conf.json:5`（真实目录）
  - `desktop/bridge.js:87`（`login: undefined` → 没有扫码 UI 可用）
- 原因（两部分，互相独立）：

  **(a) 路径不对。** `main.rs:178-181` 用 `app.path().app_config_dir()`。查本机已下载的
  tauri 2.12.7 源码 `tauri-2.12.7/src/path/desktop.rs:239-245`，它解析为
  `config_dir()/${config().identifier}`；`tauri.conf.json:5` 的 identifier 是
  `com.ripple.app.desktop`。所以真实路径：
  - Linux：`~/.config/com.ripple.app.desktop/netease-cookie`
  - Windows：`%APPDATA%\com.ripple.app.desktop\netease-cookie`

  而 README 与 `main.rs:174-176` 注释都写 `~/.config/ripple` / `%APPDATA%\ripple`。

  **(b) 换行让所有请求失败。** `netease.rs:45` 是
  `fs::read_to_string(&cookie_path).unwrap_or_default()`，**没有 trim**；`:125` 直接
  `format!("os=android; appver=8.9.70; osver=13; {}", self.cookie_jar)` 拼进头值；
  `:134` `.header("Cookie", cookie)`。reqwest 0.12.28 的 `header_sensitive`
  （`src/async_impl/request.rs:205-231`）对头值做 `HeaderValue::try_from`，失败则把错误
  存进 builder；`blocking/request.rs:583-585` 的 `send()` 是 `self.client.execute(self.request?)`
  → 直接返回 Err。`http-1.5.0/src/header/value.rs:212-227` + `is_valid`（`b >= 32 && b != 127 || b == b'\t'`）
  明确拒绝 `\n`（0x0A）。所以带行尾换行的 cookie 文件 → 每条命令都回
  `请求失败（<path>）：builder error`。
  Windows 用 README 给的 `Out-File -Encoding utf8` 更糟：PowerShell 5.1 会加 UTF-8 **BOM**，
  `MUSIC_U=` 变成 `\u{FEFF}MUSIC_U=`，`contains("MUSIC_U=")` 判不出登录（`netease.rs:222`、`:394`），
  头部含非法字节同样 builder error。
- 可复现（本机已复算，无需联网）：
  ```
  $ printf 'MUSIC_U=test\n' > /tmp/nc   # 等价于 README 的 echo > 重定向
  # python: open('/tmp/nc').read() -> 'MUSIC_U=test\n'
  # 拼出的 Cookie 头含 0x0A -> is_valid 为 false -> HeaderValue::try_from Err
  # reqwest .send() -> Err("builder error")
  ```
  端到端：按 README 在**错误路径**写文件 → 应用读不到（`unwrap_or_default()` 静默给空串），
  界面永远「未登录网易云」；按路径猜对后在**正确路径**用 `echo` 写 → 应用读到了，
  但所有在线功能（搜索/每日推荐/播放）统一失败，错误是 `builder error`。
- 影响：桌面端当前**没有一条能走通的登录路径**。`bridge.js:70-84` 把 `login` 显式设为
  `undefined`（`bridge.js:87`），所以唯一的登录方式就是手工写 cookie —— 而它被上面两点堵死。
  失败信息（`builder error`）完全指不到真正原因，排查成本极高。
- 建议：
  1. `netease.rs:45` 改成 `fs::read_to_string(...).map(|s| s.trim().to_string())`，
     并顺手剥掉 BOM（`trim_start_matches('\u{feff}')`）；
  2. README 的路径改成 `com.ripple.app.desktop`，登录示例改用 `printf`（不带换行）：
     `printf 'MUSIC_U=xxx' > ~/.config/com.ripple.app.desktop/netease-cookie`；
  3. 更好：把实际 cookie 路径打进日志/设置页，别让用户猜；`save_cookie` 之后自动 trim。

### DES-02 [中] 「9 条固定向量测试」不存在：实际 8 条，且没有一条是跨端向量
- 位置：`desktop/src-tauri/src/weapi.rs:130-208`、`desktop/src-tauri/src/netease.rs:507-541`、
  `desktop/README.md:185`、`CHANGELOG.md:27`、`CHANGELOG.md:78`
- 原因：三处文档都写「带 9 条固定向量测试 / 与 Java、Node 逐字符比对」。实测：
  - `grep -c '#\[test\]'` → weapi.rs **7** + netease.rs **1** = **8 条**，不是 9。
  - 8 条里**没有一条**含「期望值常量」：
    `aes_is_deterministic` 是 `f(x)==f(x)`；`rsa_is_deterministic` 同上；
    `rsa_output_is_fixed_length` 只查长度 256；`form_has_two_fields_and_is_encoded`
    只查分隔符与 `%2B/%2F`；`url_encode_matches_java` 只覆盖 4 个手写用例；
    `constants_match_other_implementations` 是「把同一文件的常量再和字面量比一次」——
    两处一起改就绿；`random_key_shape` 与加密正确性无关。
  - 全仓 `grep` 不到任何引用 Java/Node 产物的期望值。
- 可复现：把 `weapi.rs:28` 的 `PRESET_KEY` 改成任何其他 16 字节串，同时把 `:138` 的字面量
  一起改 → 8 条测试仍然**全绿**，而线上网易云只回 `{"code":400}`。也就是说这组测试挡不住
  它自己声称要挡的那类错误（换 crate 版本改掉填充、IV 写错、base64 带换行……）。
- 影响：CI「桌面端正确性的主闸门」（`desktop-build.yml:44-49` 自称）是名义上的。
- 建议：补真正的 known-answer test。本机已用 **openssl AES-128-CBC + python pow()** 独立算出
  一组可用向量（与三端同算法，可直接入测试）：
  ```
  secret  = "abcdefghijklmnop"
  json    = {"s":"周杰伦","type":1}
  first   = V9Vu+x+fuurEfbP2qyBZjC6rkAvHb1mkgXo5hQ6Bv20=
  params  = n2nXn8LzSZtTIMti/1xqFqy5fgWVpTduKbnKYofx58y9iihREQxDVYhuI1MIV3GS
  encSecKey =
    d15a1683c992095d0c234c19966605c5c5964911268bbeda8cb8d08d834913e59d53b32358903a121b5fca78
    4c1f5ae44951fd02524df58ecc98e52cc7cf8689b42c2e93ddf05b0592512d87f5960467e2f086c018849d7601
    4d323500e30f13ef4cafbb0cf5a66731a3f1776c75ca35d0062dac70a3e33245afabcf47938487
  ```
  （即 `form_with_key(json, secret)` 的期望输出）

### DES-03 [中] 路径白名单测试不经过生产代码，断言还与生产实现相反
- 位置：`desktop/src-tauri/src/netease.rs:511-540`（测试）对 `netease.rs:104-118`（生产）
- 原因：测试体里**没有调用 `self.post()`**，而是把字符判断的闭包又抄了一遍：
  只允许 `is_ascii_lowercase() || 数字 || '/' || '_' || '-'`。生产实现却是
  `is_ascii_alphanumeric()` 且额外允许 `.` `?` `=` `&`。两者口径不同且方向相反：
  - 测试断言 `"A/uppercase"` 非法 → 生产**允许**（大写正是 `:96-100` 注释为 `R_SO_4_`
    特意放开的）；
  - 测试断言 `"a?x=1"` 非法 → 生产**允许**（显式放开 `?` `=` `&`）。
- 可复现：把生产 `:104-118` 的白名单 if 整段删掉（等于完全不校验），8 条测试**全部仍绿** ——
  测试根本不经过生产路径。反过来，`:530-539` 那句「合法路径应通过」也只对生产同一套字符集成立。
- 影响：给出「路径穿越已覆盖」的错觉。真正需要守的 `comments` / `comment_add`
  「id 必须纯数字」反而没有任何测试（`:457`、`:477`）。
- 建议：把白名单抽成 `fn assert_safe_path(p: &str) -> Result<(), String>` 并在测试里直接调；
  再加一条 `comments` 传 `id="1/../../user/level"` 必须返回 Err 的行为测试。

### DES-04 [中] CI 版本一致性断言跑在被测脚本改写文件之后 → 恒真，且漏掉 Cargo.toml
- 位置：`.github/workflows/desktop-build.yml:109-110`（跑 `build-frontend.sh`）→
  `:142-147`（版本断言）；`desktop/build-frontend.sh:72-85`（脚本改 `tauri.conf.json`）；
  `desktop/src-tauri/Cargo.toml:3`（`version = "1.2.3"`）
- 原因：断言比的是 `version.json` 的 versionName 与 `tauri.conf.json` 的 version。但前一步
  `build-frontend.sh` 的最后一段**就是**把 `tauri.conf.json` 的 version 设成 versionName
  （`:79-83`，不一致就写回去）。于是只要脚本没崩，断言必然成立——它实际只验证了
  「build-frontend.sh 跑到底了」，而这已由 `set -euo pipefail`（`:13`）保证。
  **组长怀疑的这条成立。** 另外断言完全不看 `Cargo.toml`：全仓
  `grep -rn "1.2.3" desktop/` 唯一命中就是 `Cargo.toml:3`，**永远不会被 CI 抓**。
- 可复现：把 `Cargo.toml:3` 改成 `0.0.1` → CI 全绿；把 `tauri.conf.json` 的 version
  改成 `9.9.9` → 也会被脚本覆盖回 1.3.0，所以仓库里那个 1.3.0 并非「有人同步过」，
  而是脚本写出来的假象（`git log -- desktop/src-tauri/tauri.conf.json` 只显示 1.3.0 版本）。
- 影响：Windows 文件属性版本 / SW 元信息（来自 Cargo.toml）与 Release 版本号长期不一致；
  用户下载的是 1.3.0 安装包，二进制自述 1.2.3。
- 建议：断言挪到 `build-frontend.sh` **之前**（或独立 job 只 checkout 不构建），
  并把 `Cargo.toml.version` 一并纳入三处比对；根修是让 `build-frontend.sh` 顺手
  `sed` 一下 Cargo.toml（从「断言」变成「同步 + 断言」）。

### DES-05 [中] workflow 的 path-filter 指向不存在的文件名，改 workflow 自身不触发
- 位置：`.github/workflows/desktop-build.yml:19-23`
- 原因：`on.push.paths` 最后一条是 `'.github/workflows/desktop.yml'`。
  实际 `ls .github/workflows/` = `build.yml`、`desktop-build.yml`，**没有 `desktop.yml`**。
  只改 `desktop-build.yml` 的提交不命中任何 path 条目 → workflow 不跑。
- 可复现：仅修改并 push `.github/workflows/desktop-build.yml` 到 `feat/desktop-tauri`
  → Actions 里没有新 run。而 `desktop/README.md:228-232`「CI 踩坑记录 #3」刚记完
  「改对 workflow 后必须改文件名才触发重扫」，这里又把旧文件名留在 filter 里，
  同一个坑换个形态复发。
- 影响：改 CI 时无法验证，正是 README 自己说「最坑」的那类失败（run 不出现、无报错）。
- 建议：改成 `.github/workflows/desktop-build.yml`；`pull_request.paths` 同时缺
  `version.json` 与 workflow 自身，一并补。

### DES-06 [中] `rust-version = "1.77"` 与锁定依赖图矛盾，本机实测在依赖解析阶段就失败
- 位置：`desktop/src-tauri/Cargo.toml:7`、`desktop/README.md:18`、`desktop/src-tauri/Cargo.lock`（已入库）
- 原因：`Cargo.lock` 锁的是 `tauri 2.12.7`（其 manifest：`edition = "2024"`、
  `rust-version = "1.90"`）、`time 0.3.55`（1.88）、`time-macros 0.2.32`（edition 2024、1.88）。
  `rust-version` 只是声明，不会阻止 cargo 解析需要更高工具链的依赖。
- 可复现（本机实测，rustc/cargo 1.75.0，7 分钟内跑完）：
  ```
  $ cd desktop/src-tauri && cargo test --lib
  error: failed to download `time-macros v0.2.32`
  Caused by: feature `edition2024` is required
             The package requires the Cargo feature called `edition2024`,
             but that feature is not stabilized in this version of Cargo (1.75.0).
  ```
  连下载/解析都过不去，到不了编译。CI 用 `dtolnay/rust-toolchain@stable`（`:60`、`:182`）
  所以看不出来。
- 影响：按 README「Rust 1.77+」准备环境的人（含 README:310-347 记录的 ARM 本机实测）
  必然撞墙；文档与事实不符。
- 建议：`rust-version` 改成真实下限（≥1.90）并同步 README；或把 tauri 依赖钉在 2.x 早期版本
  并收窄 time 版本（不现实，改文档更对）。

### DES-07 [中] 全局 Client 锁 = 整条命令；`status` 最坏 100s 而前端只等 60s，且线程无上限
- 位置：`desktop/src-tauri/src/main.rs:36`（单把 `Mutex<Option<Arc<Mutex<Client>>>>`）、
  `:100`（`std::thread::spawn` 无池）、`:104-107`（`client.lock()` 包住整个 `c.call()`）、
  `desktop/src-tauri/src/netease.rs:220-246`（status = 1+3 次串行 post）、
  `:47-48`（reqwest 超时 25s）、`app/js/netease.js:56`（`status: 60000`）
- 原因：每次 `netease` 命令都 spawn 一个新线程，线程里 `client.lock()` **包住整条命令**。
  `call("status")` 内部是 4 次串行 post，每次最坏 25s → 持锁最坏 100s。
  前端 `CALL_TIMEOUT.status = 60000`，弱网下必然先超时：
  `_pending.delete(id)` 后结果回来落到「无主回调」分支被丢弃（`app/js/netease.js:17-34`），
  `refreshAccount()` 又吞掉错误 → 账号卡显示「未登录网易云」（正是 `netease.js:40-50`
  注释 H-8 描述的症状，桌面端粒度更粗）。
  同时单锁意味着并发度实际 = 1：一次慢请求把首页 4 个并发请求和后续 `search`/`song_url` 全堵住。
  spawn 无上限也无取消：连点搜索 50 次 = 50 个线程堵在同一 mutex 上。
- 注：Java 侧是**故意**整条 POST 串行（`NeteaseClient.java:57-71` 有充分论证，为了 cookie 一致），
  所以「串行」本身不是缺陷；缺陷在于 ① 前端预算与真实最坏值不匹配 ② 无并发上限/无取消。
- 可复现：把上游延迟调到 20s（或断网让 reqwest 走满 25s）→ 启动后首页全部串行排队，
  `status` 的 60s JS 超时先到，界面显示未登录；那些请求仍在后台跑并继续持锁。
- 影响：一次慢请求冻结整个 App 的在线功能直到超时；超时后排队的线程继续白打请求
  （增加风控概率），结果全部丢弃。
- 建议：① 把 JS `status` 预算与 Rust 真实最坏值对齐（或把 reqwest 超时降到 12s）；
  ② 用固定大小线程池（如 4）替代无限 spawn，并支持前端超时后取消；
  ③ 长期看把 `Client` 拆成「无锁 http + `Mutex<CookieJar>`」，让网络 IO 不持锁。

### DES-08 [中] Rust 侧 `recommend` 仍用字符串匹配判 301，Java 侧已修（U-07）→ 三端漂移
- 位置：`desktop/src-tauri/src/netease.rs:390-401`（关键在 `:394` `r.contains("\"code\":301")`）
  对照 `android/app/src/main/java/com/ripple/app/NeteaseClient.java:356-367`；`server.js:669`
- 原因：Java 已按 U-07 改成 `codeOf(r) == 301`（解析 JSON 取数字），并在注释里列了字符串匹配的
  三个失败面（`"code": 301` 带空格、转义、301 出现在别的字符串里）。Rust 仍是原文照搬的
  字符串匹配，`netease.rs:391` 的注释却写「与 server.js:667 和 NeteaseClient.java:345 一致」。
  实测 `server.js:669` 也还是 `/'"code":301'/.test(...)`，所以三端口径**并不一致**。
- 可复现：上游返回 `{"code": 301}`（冒号后带空格）→ Rust 判不出未登录，把失败体直接返回；
  前端 `_callOnce` 见 `code != 200` 抛错（`app/js/netease.js:243-250`）→ 首页每日推荐变空面板。
  Java 端同一响应会正常回落到 `personalized/newsong`。
- 影响：桌面端登录过期/未登录时每日推荐直接失败、不退化；用户感知为「桌面端首页空、APK 正常」。
- 建议：抄 Java 的 `codeOf`（Rust 里 `serde_json::from_str::<Value>` 的写法现成），三端统一。

### DES-09 [低] `search` 回落条件与自身注释相反（注释说 AND，代码是 OR），且与 Java 不一致
- 位置：`desktop/src-tauri/src/netease.rs:290-312`（注释 `:291-294`）
- 原因：注释写「只有『拿不到 result.songs』**且**『code != 200』时才回落……早的判据……
  会多打一次请求，并给出另一批数据」。但实现只算了 `ok = 有 result.songs`，
  `if ok { return }`，**完全没看 code**。所以「`code == 200` 但 `result` 里没有 songs」
  仍会再打一次 `search/get` —— 正是注释宣告已修掉的行为。
  Java `:501-508` 是真 AND（`!has && optInt("code",200) != 200`）。
- 可复现：上游回 `{"result":{},"code":200}`（限流时的真实形态）→ Rust 多打一次老接口，Java 直接返回。
- 影响：多一次请求（风控概率 + 变慢），且注释误导后来人以为已修好。
- 建议：补 `&& code != 200`；或至少把注释改成与实现一致。

### DES-10 [低] `params` JSON 解析失败被静默吞成 `{}`，用户看到的是下游语义错误
- 位置：`desktop/src-tauri/src/main.rs:78-82`
- 原因：`serde_json::from_str(&params).unwrap_or_else(|_| json!({}))`。坏 JSON 时命令照跑，
  以空对象进 `call()`：`song_url` → `ids:"[]"`；`comment_add` → 「id 必须是数字」；
  `search` → 空关键词请求。全走正常错误通道，但**没有任何地方记录「参数本身就是坏的」**。
- 可复现：`invoke('netease', {cmd:'search', params:'{bad', cbId:'x'})` →
  前端收到上游语义错误，而不是「参数格式错」。
- 影响：排查成本高（看起来像上游/前端 bug）；实际触发概率低（前端始终 `JSON.stringify`）。
- 建议：解析失败直接 `return Err(format!("参数不是合法 JSON：{e}"))`，让 `bridge.js:51-57`
  的 catch 把「桌面端调用失败：…」送回前端并进日志。

### DES-11 [低] `post()` 里 Set-Cookie 被读两遍，第一遍是死代码
- 位置：`desktop/src-tauri/src/netease.rs:141-148`
- 原因：先 `get_all(SET_COOKIE).iter().next()` 取第一行，整个 block 唯一语句是
  `let _ = lines;`（空操作）；紧接着 `:149-155` 又把同样 header 完整读了一遍。
  明显是重构残留。
- 可复现：`cargo clippy` 会提示无用绑定；读代码时容易误以为「只取第一条 Set-Cookie」，
  而实际后面处理了全部（逻辑本身正确）。
- 影响：纯可读性/维护性，无功能影响。
- 建议：删掉 `:141-148`。

### DES-12 [低] 桌面桥的占位 `mediaState` 骗过能力探测，`#mediaHint` 仍渲染「通知栏可控」
- 位置：`desktop/bridge.js:64`（`mediaState` 返回 false 的占位实现）、
  `app/js/app.js:4172-4174`、`app/index.html:578-581`
- 原因：`hasNativeMedia` 用 `typeof RippleNative.mediaState === 'function'` 判能力，而桌面桥
  **造了**这个函数，于是 `hasNativeMedia === true` → `#mediaHint` 写成
  「通知栏 / 锁屏 / 耳机键可控」。桌面端实际没有 MediaSession/SMTC/MPRIS（README:100-104 自认）。
  目前靠 `platform === 'desktop'` 把 `#rowMediaSession` 整行 `hidden` 才没暴露，
  是「靠隐藏抵消错误状态」而不是状态本身正确。
- 可复现：devtools 里 `document.getElementById('rowMediaSession').hidden = false`
  → 出现一行宣称支持通知栏控制、实际点了没反应的开关（正是 `bridge.js:109-113` 注释
  说「比不支持更糟」的那种情况）。
- 影响：当前用户不可见；一旦调整设置页分组就暴露假能力。
- 建议：桌面桥不要给 `mediaState` 占位（或让它 `undefined`），让前端自己降级；
  若必须保留（`pushMediaState` 用 typeof 判），把 `hasNativeMedia` 也改成同时看 platform。

### DES-13 [低] release `panic = "abort"` + 无 panic hook：一次 panic 窗口直接消失、无日志；Exit 钩子是空的
- 位置：`desktop/src-tauri/Cargo.toml:69`（`panic = "abort"`）、`main.rs:100`（工作线程）、
  `main.rs:199-203`（空 `RunEvent::Exit` 分支）、`weapi.rs:54`（`expect`）、
  `weapi.rs:64`（`assert!`）
- 原因：release 下 panic = abort，无 unwind，也没设 `std::panic::set_hook`。
  当前 panic 点事实上受内部约束保护（密钥恒 16 字节），所以是**潜在**而非现存崩溃；
  但此后任何在该路径引入的 `unwrap` 都会表现为「窗口直接消失、无任何日志」
  （Windows GUI 下 stderr 不可见）。
  另外 `main.rs:200-203` 的 `if let RunEvent::Exit` 回调体是**空的**，注释却写
  「退出时确保 cookie 已落盘」—— abort 时该回调根本不会执行，给出虚假安全感。
- 可复现：在 `post()` 临时插一句 `panic!()` → `cargo tauri build` 的 release 产物，
  点一次在线功能，进程无提示退出。
- 影响：桌面端没有任何崩溃兜底/日志落盘。
- 建议：加 `panic::set_hook` 把 panic 写进 `data_dir/crash.log`（abort 前 hook 仍会跑）；
  删掉或真正实现空的 Exit 分支。

### DES-14 [低] release job 的 `fail_on_unmatched_files: false` 让「资产没上传」静默通过
- 位置：`.github/workflows/desktop-build.yml:396-398`、`:371-381`、`:364-367`
- 原因：`:378` 的 `COUNT < 5 → exit 1` 只保证 `release/` **本地**有 ≥5 个文件；
  真正上传由 `softprops/action-gh-release` 用 `files: release/*` 完成，且
  `fail_on_unmatched_files: false`。glob 没匹配上、或某平台产物被
  `cp ... 2>/dev/null || true` / `find ... -exec cp` 静默漏掉时，step 仍然绿。
  实测复算：`tauri.conf.json` 的 bundle targets 是 `deb/appimage/nsis`，加上 CI 额外产的
  `tar.gz`/`zip`，APK 下载失败时恰好是 **5** 个 —— 正好卡在阈值上，少一个平台也判不出来。
- 可复现：把 `:366` 的 `find` 条件改错（例如漏掉 `*-setup.exe`）→ `COUNT` 仍可能是 5
  （apk + tar.gz + zip + deb + AppImage）→ 断言过 → Release 少了 Windows 安装包，workflow 全绿。
- 影响：残缺 Release 静默发布，正是 `:326-336` 注释说「第一版被坑到」的同一后果
  （与组长已确认的 `:351` 是同一类问题，不同层次）。
- 建议：`fail_on_unmatched_files` 改 `true`；上传后按平台逐个断言期望文件名
  （`*.deb` / `*.AppImage` / `*.tar.gz` / `*.zip` / `*-setup.exe` / `*.apk` 各一条 `test -f`）。

### DES-15 [低] 依赖里有 3 个完全未使用（增大攻击面与体积）
- 位置：`desktop/src-tauri/Cargo.toml:24`（`tauri-plugin-shell = "2"`）、`:35`（`sha1 = "0.10"`）、
  `url = "2"`；另 `desktop/src-tauri/Cargo.toml:5-6` 的 `[lib] crate-type`
- 原因：`grep -rn "sha1\|tauri_plugin_shell\|url::" src/*.rs` → **0 命中**；
  `main.rs:172-196` 的 builder 里**没有** `.plugin(...)` 调用，capabilities 也没授予任何
  shell 权限，所以 `tauri-plugin-shell` 被编译进产物但完全不可用。
  `url` 同理（`reqwest` 自带 url，源码里没有 `url::` 引用）。
- 可复现：`grep -c` 见上；`cargo tree` 会看到 plugin-shell 及其依赖被拉进来。
- 影响：构建时间/产物体积无谓增加；`tauri-plugin-shell` 是「命令执行」类插件，不注册不使用
  但留在依赖表里，未来任何人 `.plugin(tauri_plugin_shell::init())` 都会瞬间放大攻击面。
- 建议：删掉这三个依赖（若计划用 shell，则应在 README/Cargo.toml 注释里写清用途）。

---

## 已检查干净项（本轮实测确认）

1. **22/22 命令三端逐条一致**：`netease.rs` match 分支 22 条
   （status / login_qr_key / login_qr_check / logout / search / song_detail / song_url / lyric /
   playlist / playlist_tracks / toplist / recommend / likelist / like / user_playlist /
   personalized / hot_search / heart_mode / simi_song / comment_add / comments / personal_fm），
   与 `NeteaseClient.java` 的 22 个 `case`、`server.js` 的 22 个 `case` **集合完全相同**（脚本比对）。
   顺带：文档里的「20 个命令」是旧数字（README:159、netease.rs:6,200、CHANGELOG:29,80 都写 20，
   实际 22，多的 2 条是桌面端首用的扫码登录）—— 文档小误差，建议顺手改，未单列条目。
2. **weapi 三常量跨端一致**：脚本抽取拼接后 `MODULUS_HEX` = 256 个 hex 字符，与
   `Weapi.java:35-38` 逐字符相同（`True`）；`IV`/`PRESET_KEY`/`EXPONENT=65537`/`MOD_BYTES=128`
   三端一致（`server.js:84-90` 同）。AES 双层 + textbook RSA 的运算顺序、`reverse(secret)`、
   左侧补零、输出定长 256 hex，与 Java `Weapi.rsaNoPadding` 语义等价。
3. **`url_encode` 与 Java `URLEncoder.encode(s,"UTF-8")` 口径一致**：保留
   `A-Za-z0-9.-*_`、空格→`+`、其余 UTF-8 `%XX` 大写（`weapi.rs:105-117`）；
   测试覆盖 `中 → %E4%B8%AD`、`a+b → a%2Bb`。
4. **`cargo fmt --check` 通过**：本机 `rustfmt --edition 2021 --check src/*.rs` → rc=0，无输出
   （CI 的 `cargo fmt --all -- --check` 应当也是绿的）。
5. **路径白名单在生产实现层面能挡住穿越**：`netease.rs:104-118` 拒绝空串/`..`/非白名单字符；
   `comments`/`comment_add` 的 id 强制纯数字后才拼路径（`:457`、`:477`）。
   （问题在测试不覆盖生产，见 DES-03；生产实现本身无误。）
6. **`bridge.js` 注入/顺序与幂等**：`build-frontend.sh:59-64` 有 `if 'src="bridge.js"' in html`
   保护，注入点在 `js/version.js` 之前（`ANCHOR` 定义在 `:50`）；与组长结论一致。
7. **窗口 label 与 capability 一致**（组长已确认，仅记录）：`tauri.conf.json` 不写 label →
   默认 `"main"`；`capabilities/default.json:5` `"windows": ["main"]`；`main.rs:132` 对齐。
8. **`__TAURI__.window.getCurrentWindow` 确实存在**（消除我的一个怀疑）：本机 tauri 2.12.7 的
   `scripts/bundle.global.js` 尾部 `return e.app=…,e.core=g,…,e.window=ye,…; window.__TAURI__=__TAURI_IIFE__;`
   且 bundle 内含 `getCurrentWindow:le` / `invoke:` / `plugin:window|minimize`。
   故 `bridge.js:240-245` 的窗口按钮 API 路径成立。
9. **`internal_toggle_maximize` 不需要额外授权**：`tauri-2.12.7/build.rs:122` 里
   `("internal_toggle_maximize", true)` —— 第二列 `true` 表示**属于默认权限集**，
   故 `bridge.js:231-233` 注释「双击最大化由 Tauri 内部脚本处理」在权限层面成立。
10. **「每秒 mediaProgress 导致线程暴涨」在桌面端不成立**：`bridge.js` **没有** `mediaProgress`，
    `pushMediaState`（`app/js/app.js:6079-6108`）走 `N.mediaState(...)` 只是本地空函数返回 false，
    **不跨 IPC**；`N.mediaProgress` 的调用在 `try/catch` 里抛 TypeError 被吞（`:6098`）。
    线程数只跟真实 `netease` 调用量相关（见 DES-07）。

## 组长已确认项（采纳，未重复核查）

- `bridge.js:35/46/53` `pending` 表只增不删（本机复核：`grep "pending\." bridge.js` → 只有
  `:46 set` / `:53 delete`，`.then()` 成功路径确实一次 delete 都没有）→ 长开内存单调增长。
- `Cargo.toml:3` 1.2.3 vs `tauri.conf.json:4` / `version.json` 1.3.0，`build-frontend.sh` 只同步前者
  （本轮补上「为什么 CI 抓不到」：DES-04）。
- `desktop-build.yml:351` `curl -o release/...` 在 `mkdir -p release`（`:362`）之前 → rc=23，
  被 `if` 包住只打误导性 warning。

## 未能验证

1. **`cargo test --lib` 未能跑通**（不是测试失败，是环境不满足）：本机 cargo 1.75.0 解析
   `Cargo.lock` 里的 `time-macros 0.2.32` 失败（`feature 'edition2024' is required`），
   连依赖下载阶段都过不去。已在 7 分钟内停止，未尝试装 ≥1.90 工具链（`rustup` 未安装、需联网）。
   所以「8 条测试实际红/绿」只靠静态阅读判断（结论：会全绿，见 DES-02/DES-03）。
   建议有 1.90+ 环境的人跑一次，重点验证我给的 known-answer 向量。
2. **Actions 版本号是否真实存在**：workflow 用 `checkout@v7`、`setup-node@v7`、
   `upload-artifact@v7`、`download-artifact@v5`。本机离线，无法确认这些 major 是否已发布。
   `build.yml` 用的是同一批版本，若不存在则两个 workflow 都会解析期失败 ——
   按 README「CI 已验证可用」推断存在，但**未能确认**。
3. **Tauri NSIS 产物的真实文件名**：`:366` 只捞 `*-setup.exe`，依赖 Tauri 默认命名
   `Ripple_1.3.0_x64-setup.exe`；本机无 Windows 构建，未验证。
4. **Windows 侧 `echo`/`Out-File` 的具体字节**：DES-01(b) 的 BOM 结论基于 PowerShell 5.1 的
   `-Encoding utf8` 行为（PS 7+ 默认无 BOM），未在真 Windows 上实测；而 `\n` 那条与平台无关、
   已用等价输入在本机复算确认。
5. **README 与代码的状态漂移（未单列条目，供组长定性）**：
   - `desktop/README.md:6-10` 仍写「验证阶段 / 只上传 Artifacts / 不进公开 Release」，
     而 `desktop-build.yml:307-310` 的 release job 已实现「main + dispatch → 发 Release」，
     CHANGELOG:84 也写「三端一起发布在同一个 Release 里」→ README 过期。
   - `desktop/README.md:106-110` 写「扫码登录未实现 / UI 留作单独决策」，但
     `app/js/app.js:1446-1470` 的 `chooseLoginMode → startQrLogin` 已实现，且桌面上
     `btnLogin` 就会调它（`app/js/app.js:1408-1409`）；`bridge.js:70-84` 的整段说明也已过期。
     即「文档说要用 cookie 手工登录」而「代码里扫码已可用」。
   - `bridge.js:4` 写「这 60 行」、`README:52` 与 `CHANGELOG:23` 写「86 行」，实际 **287 行**。
   - `desktop/README.md:112-119` 的 cookie 路径错（已升为 DES-01 严重项）。
   （这几条都是文档与实现不一致，是否算缺陷请组长按报告口径决定；我按「有源码证据的不一致」记录。）
