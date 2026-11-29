# server 层审查结果

- 审查对象：`/sdcard/DSHBox/ripple`（git HEAD `4ef66f3`，版本 1.3.0）
- 范围：`server.js`（1148 行，全文逐行 4 段）、`server-security.js`（231 行）、`tests/server-security.test.js`（405）、`tests/lrc.test.js`（319）、`tests/run.sh`；交叉 README.md / SECURITY.md / CHANGELOG 1.2.3+1.3.0 / `app/js/netease.js`
- 方式：全文逐行 + **真起服务实测**（非默认端口 18080/18083/18084/18088/18089，`--data-dir` 隔离）+ 自建 HTTPS mock 上游（替换副本里的 `HOST`，**未改动仓库任何文件**）+ `server-security.js` 纯函数断言脚本
- 基线：`bash tests/run.sh` = **63/63 通过**（实测复现）

---

## 摘要

server 层 1.2.3 的三条整改（`.local` 多级收紧、非 http(s) scheme、`cors` 语义）经核实**都是真修复**，`server-security.js` 的纯函数质量与其测试都很好。但本轮仍找到 **3 条 high、11 条 medium、2 条 low**，集中在三个方向：

1. **令牌轮换窗口对未认证来源完全敞开**（SRV-01）：任何局域网设备无需任何令牌即可反复签发，6 个槽位会被单一来源占满，把带登录态的设备挤出窗口 → 成片 401。SECURITY.md 写的「约 6 台设备共存」在实测下不成立。
2. **请求转发链的两处无界等待与状态错乱**（SRV-02 上游截断后 `ncmPost` 永不 settle；SRV-03 客户端已断开时 Set-Cookie 仍写盘，把「退出登录」复活）。
3. **`server.js` 的 HTTP 行为零测试**（SRV-13）：63 个用例里 0 条触及 server.js，而真正出过事故的「签发端/鉴权端口径漂移」恰恰只在 HTTP 端到端才有意义；另有 3 处「测试的输入形状与真实代码路径不一致」导致测试绿、线上错（SRV-06 的 IPv6 就是典型）。

**最该先修的 7 条**：SRV-01（未认证挤兑令牌窗口）、SRV-02（上游断流挂死）、SRV-03（退出登录被复活）、SRV-14（上游响应体无上限累积，实测两并发即 1.4GB RSS）、SRV-04（首次启动永不报 0600 权限，已在真 /sdcard 上复现）、SRV-06（IPv6 Host 判定与自身文案矛盾）、SRV-13（HTTP 行为零测试）。

---

## 发现

### SRV-01 [high] 令牌轮换窗口对未认证来源敞开：单台设备无需令牌连刷 6 次即可把其他设备的令牌全部挤出（实测）

- 位置：`server.js:184`（`TOKEN_KEEP_PREV = 5`）、`:185`（`TOKEN_ISSUE_PER_MIN = 30` 按 IP 计）、`:230-238`（`issueToken` 全局 `unshift` + `slice`）、`:374-377`（`issueTokenLimited` key 为 `ip|tok`）、`server-security.js:150-169`（令牌表无桶隔离）
- 原因：令牌表是**全局单表**（6 槽，新 + 5 旧），而签发限流是**按来源 IP 各 30 次/分钟**。这两条组合起来意味着：任何一个来源只要在自己那 30 次配额内连刷 6 次，就能把整张表填满成自己的令牌，其他来源的令牌被 `slice(0,6)` 全部挤掉。签发端点本身不需要任何令牌 —— 一道 403 只是 `browserSignalOk`，而它**只要求 `Sec-Fetch-Mode` 这**一个**头存在且取值合法**（见 SRV-05），伪造成本为零。
- 可复现（实测，服务跑在 18080）：

```bash
# 1) 合法设备（源地址 127.0.0.9）正常拿令牌
LEGIT=$(curl -s --interface 127.0.0.9 -H 'Host: localhost:18080' \
  -H 'Sec-Fetch-Site: same-origin' -H 'Sec-Fetch-Mode: no-cors' \
  http://127.0.0.1:18080/ripple-token.js | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
# 2) 另一个来源（127.0.0.55）连刷 6 次，不带任何令牌
for i in 1 2 3 4 5 6; do curl -s -o /dev/null --interface 127.0.0.55 \
  -H 'Host: localhost:18080' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: no-cors' http://127.0.0.1:18080/ripple-token.js; done
# 3) 合法设备现在 401
curl -s -o /dev/null -w '%{http_code}\n' --interface 127.0.0.9 \
  -H 'Host: localhost:18080' -H 'Origin: http://localhost:18080' \
  -H "X-Ripple-Token: $LEGIT" -d '{}' http://127.0.0.1:18080/ncm/status
```

  实测输出（`攻击前 legit=200` → 刷 6 次 → `攻击后 legit=401`），落盘的 `.ripple-token` 内容为
  `6 tokens, ips: ['127.0.0.55' ×6]` —— 整张表已被单一来源独占。
- 影响：
  ① **可用性**：同网段任何设备/进程（不需要登录、不需要令牌）都能让正在听歌的设备成片 401，而 401 前端**不会自动续签**（前端只在页面加载时取一次令牌，`app/index.html:825`），用户必须手动刷新页面。攻击者可以定时刷，使刷新也无效。
  ② **文档失真**：`SECURITY.md:49-54` 与 `server.js:177-183` 都写「最多约 6 个『设备+页面』交替刷新还能共存」，实测下是「1 个未认证来源即可独占全部 6 槽」，两者含义相反。
  ③ 该条正是 **S-02 的整改未闭环**：1.2.3 把槽位 3 → 6，把「第三台挤掉第一台」推到「第七台」，但**没有处理「同一来源可以把窗口独占到任何一台都活不下去」**。
- 建议：令牌表按来源 IP 分桶（每 IP 保留自己的 1..N 个），或在 `issueToken` 里把「同一来源瞬间占满」限制住。最小改动是把表改成 `Map<ip, token[]>`：

```js
const tokenMap = new Map();           // ip -> [{t, exp}]，新的在前
function issueToken(ip) {
  const me = normIp(ip); const now = Date.now();
  const arr = (tokenMap.get(me) || []).filter((e) => now < e.exp);
  const t = crypto.randomBytes(16).toString('hex');
  arr.unshift({ t, ip: me, exp: now + TOKEN_TTL_MS });
  tokenMap.set(me, arr.slice(0, TOKEN_KEEP_PREV + 1));   // 窗口按设备算，不是全局
  saveTokenStore();
  return t;
}
```
  并对**单 IP 的存活令牌总数**再设一个上限（例如 2），否则一台设备开 6 个标签页仍会互相挤。
  若维持全局表，至少要把 `TOKEN_ISSUE_PER_MIN` 的语义改成「全局每 N 秒最多签发 1 次」，让 6 次刷击至少需要 6 个窗口期而不是一瞬间完成。

### SRV-02 [high] 上游响应中途断流时 `ncmPost` 永不 settle，请求挂到客户端超时；服务端无超时回收（实测）

- 位置：`server.js:484-545`（`ncmPost`）、`:509-539`（只监听 `res.on('data')` / `res.on('end')`，**没有** `res.on('aborted')` / `res.on('error')` / `res.on('close')`）、`:541`（`req.setTimeout(18000, ...)`）
- 原因：`https.request` 的 `req` 只在请求阶段触发 `'error'`；响应阶段如果上游把 TCP 半关（发完头部和部分 body 后 `socket.destroy()`），Node 会在 **`res`** 上发 `'aborted'` + `'error'`，而代码只挂了 `res.on('data')` 和 `res.on('end')` —— 两者都不会触发，Promise **永远不 resolve 也不 reject**。`req.setTimeout` 是 **socket idle** 计时器，在「已收到头部、数据流被硬断」这条路径上不会触发（实测 18 秒过去仍未触发）。
- 可复现（实测）：

```bash
# mock 上游：先写 {"partial": 再 destroy socket（见 /tmp/srvtest/up3.js 的 abort 模式）
echo abort > /tmp/srvtest/mode
curl -s -m 45 -o /dev/null -w '[%{http_code}] rc=%{exitcode}\n' \
  -H 'Host: 127.0.0.1:18084' -H 'Origin: http://127.0.0.1:18084' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk4)" -d '{}' \
  http://127.0.0.1:18084/ncm/search
```

  实测：`[000] rc=28` → **45 秒后 curl 自己超时**，服务端既不回 502 也不回 200；服务端日志一个字都没有（`srv4.log` 静默）。同一份逻辑单独复刻成 30 行脚本（`/tmp/srvtest/probe3.js`）同样 25 秒不 settle。
- 影响：
  ① **用户**：弱网/上游抖动/网易云侧 edge 断连时，搜索、打开歌单、播放地址解析都可能「转圈到前端 timeout（20-30 秒）」而不是快速失败重试；现在这条路径**比前端超时还长**，等于每次都要等满前端预算。
  ② **服务端**：每个挂起请求把 `<closing>` 闭包、`data` 累积字符串、socket 一起留在内存，无回收路径；长时间运行 + 移动网络 → 内存与 fd 缓慢泄漏（同一 `HOST` 的 keep-alive agent 不会回收挂死的 socket）。
  ③ 这是「错误码映射」缺失的根：上游断流本该映射成 502，现在连错误都没有。
- 建议：

```js
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => { /* ...原逻辑... */ });
      /* 上游中途断流：'aborted'/'error' 只会在 res 上出现，且 'end' 不会再触发 */
      res.on('error', (e) => reject(e));
      res.on('aborted', () => reject(new Error('upstream aborted')));
      res.on('close', () => {
        if (!res.complete) reject(new Error('upstream closed early'));
      });
    });
    req.on('error', reject);
    req.setTimeout(18000, () => req.destroy(new Error('timeout')));
    /* 整体兜底：socket idle 计时覆盖不到「已收头部后断流」，这里再压一个硬上限 */
    const guard = setTimeout(() => req.destroy(new Error('upstream timeout')), 25000);
    req.on('close', () => clearTimeout(guard));
```
  同时建议给 `ncmCall` 外再包一层 `Promise.race` 硬超时（例如 25s），与前端 `CALL_TIMEOUT`（`app/js/netease.js:55-69`，20-60s）保持同一量级，避免「前端先超时、服务端还在跑」。

### SRV-03 [high] 客户端已断开时 Set-Cookie 仍落盘：用户点「退出登录」后被在途请求复活，与代码注释直接矛盾（实测）

- 位置：`server.js:514-536`（`res.on('end')` 里无条件写 cookie）、`:962`（`closed` 标记）、`:988` / `:999`（只在**写响应**时检查 `closed`）、`:594-595`（`logout` 清空 `cookieJar` 并写盘）
- 原因：注释 `server.js:987` 明确写「断开后直接返回：不写响应，**也不让上游的 Set-Cookie 覆盖用户当前会话**」，但 `closed` 只在 `req.on('end')` 的**响应写出分支**里被检查；cookie 的合并与写盘发生在 `ncmPost` 内部的 `res.on('end')` 回调里，那个闭包**完全看不到 `closed`**，也没有任何「已登出则丢弃」的保护。于是顺序变成：慢请求在飞 → 用户 logout 把 `cookieJar` 清空并落盘 → 慢请求的 Set-Cookie 回来 → `cookieMap(cookieJar)`（空）→ 加回 `MUSIC_U=...` → 写盘 → **登录态复活**。
- 可复现（实测，mock 上游让 `cloudsearch` 延迟 2.5s 才回带 `Set-Cookie: MUSIC_U=RESURRECTED`）：

```bash
# 初始 cookie 文件: MUSIC_U=OLDVAL; __csrf=C1
curl -s -m 15 -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{"keywords":"x"}' \
  http://127.0.0.1:18085/ncm/search > /dev/null &
sleep 0.5
curl -s -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{}' http://127.0.0.1:18085/ncm/logout
cat /tmp/srvtest/d6/.ripple-cookie     # 立刻读：为空（退出成功）
wait; sleep 2.6
cat /tmp/srvtest/d6/.ripple-cookie     # 2.6s 后：MUSIC_U=RESURRECTED; __csrf=CSRFX
```

  实测输出：`退出后立即: []` → `搜索回来之后: [MUSIC_U=RESURRECTED; __csrf=CSRFX]`，且随后 `ncm/status` 又返回 `profile:{userId:99}`（前端会显示成「仍在登录」）。
- 影响：真实触发条件是「有一个在飞请求时点退出」——而首页**本来就会并发**（每日推荐 + 推荐歌单 + 排行榜 + status 的 4 次串行），播放器长开时常有 background 请求。用户看到「已退出」又自己弹回登录态，或退出后别人拿到设备仍能用登录态。另外这条也让「退出后 cookie 文件为空」这个安全承诺在时序上不成立（磁盘上明文 `MUSIC_U` 被写回）。
- 建议：把「是否已登出」变成 `ncmPost` 能看到的全局版本号，Set-Cookie 合并前比对；logout 递增版本号：

```js
let cookieEpoch = 0;                       // logout 时 ++
// logout 里：
cookieEpoch++;
cookieJar = '';
saveCookie();
// ncmPost 的 res.on('end') 里：
const epochAtStart = cookieEpoch;
...
cookieWriteChain = cookieWriteChain.then(() => {
  if (epochAtStart !== cookieEpoch || closed) return;   // 登出过 / 客户端已走 → 丢弃这次 Set-Cookie
  /* ...原合并逻辑... */
});
```
  注意 `closed` 也要放进这个判断里 —— 现在 `closed` 只挡响应、不挡写盘，这正是本条与注释不符的地方。

### SRV-04 [medium] 0600 权限告警在「首次运行」永远不出现，而首次运行正是最需要提示的时候（实测）

- 位置：`server.js:246-248`（启动时 `loadTokenStore()` 后立刻 `checkSecretMode(TOKEN_FILE)`）、`:379-386`（`COOKIE_FILE` 同样）、`:1104-1129`（`reportDataDir()` 在 `listen` 回调里执行）、`:255-266`（`checkSecretMode` 只在启动时被调一次）
- 原因：`checkSecretMode` 与 `reportDataDir` 都在**启动阶段**执行，而这两个文件是**运行中才创建**的（第一次签发令牌 / 第一次收到 Set-Cookie）。首次启动时 `fs.statSync` 抛错 → `checkSecretMode` 直接 `return`（无告警），`reportDataDir` 打印「尚未创建」。之后文件被创建、`chmod` 在 fuse 上不生效，但**再没有任何一处复核 mode**（`saveTokenStore` / `saveCookie` 只在写失败时 warn，不检查 mode）。所以「chmod 不生效会大声提醒」这个承诺，只有在用户**第二次启动**时才兑现。
- 可复现（实测）：`node server.js 18080 --data-dir <新建空目录>` 的输出里只有

```
    .ripple-cookie  尚未创建
    .ripple-token  尚未创建
```

  签发令牌后 `stat -c '%a' .ripple-token` 是 `600`（/tmp 正常），在 `/sdcard` 上会是 `660`，但此时**没有任何告警**（因为 `checkSecretMode` 已经跑完且提前 return 了）。

  **已在本机真实 fuseblk（`/sdcard/DSHBox/.rvtest`）上完整复现两轮**：

```bash
# 第一轮：全新空目录
node server.js 18091 --data-dir /sdcard/DSHBox/.rvtest
# 输出只有： .ripple-cookie 尚未创建 / .ripple-token 尚未创建   —— 零告警
curl -s -H 'Host: 127.0.0.1:18091' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18091/ripple-token.js > /dev/null
stat -c '%a %n' /sdcard/DSHBox/.rvtest/.ripple-token     # → 660（chmod 果然无效）
# 第二轮：重启同一目录
node server.js 18091 --data-dir /sdcard/DSHBox/.rvtest
# 输出： .ripple-token  0660  ✗ 不是 0600  +  完整的两段权限告警
```

  即：**权限确实没生效、告警确实要等到第二次启动才出现**，两者都在真机上实证。`SECURITY.md:17-22` 的表述「创建时会尝试 chmod 并在启动时读回 mode 校验、不符即打印警告」在首次运行场景下指向的是一次**必然漏检**的检查。
- 影响：目标平台（Android `/sdcard`，fuseblk）上，用户第一次跑起来就处在「登录态 660、同机可读」的状态却收不到任何提示，而文档承诺会提示。真正需要这句告警的时刻（新用户第一次启动）恰好是唯一不出现的时刻。
- 建议：把 `checkSecretMode` 的调用挪到**每次写盘之后**（`saveTokenStore()` / `saveCookie()` 的 `chmodSync` 之后各调一次，或用「已告警过」标志只告警一次），并在 `reportDataDir` 之外补一条运行期告警：

```js
let warnedMode = false;
function checkSecretMode(file, force) {
  if (warnedMode && !force) return;
  /* ...原逻辑，mode===0o600 时 return，否则 warn 并 warnedMode = true... */
}
function saveCookie() { /* ...原逻辑... */ try { checkSecretMode(COOKIE_FILE); } catch (e) {} }
function saveTokenStore() { /* ...原逻辑... */ try { checkSecretMode(TOKEN_FILE); } catch (e) {} }
```

### SRV-05 [medium] 令牌签发端最小绕过成本是「一个请求头」：只带 `Sec-Fetch-Mode` 即可签发（实测）

- 位置：`server-security.js:118-140`（`browserSignalOk`）、`server.js:1020-1059`（签发分支）
- 原因：`browserSignalOk` 的判据链是「三者全无才拒」→「site 必须是 same-origin」→「mode 必须在白名单」→「mode ∈ {no-cors,cors,navigate} 直接 `return true`」。于是**只发一个 `Sec-Fetch-Mode: no-cors`、不写 Site / Origin / Referer** 就能签出令牌：`site` 为空跳过第二关，`mode` 合法，第三关 `mode === 'no-cors'` 直接放行，`sameOriginRef` 根本没被用到。
- 可复现（实测）：

```bash
curl -s -H 'Host: 127.0.0.1:18080' -H 'Sec-Fetch-Mode: no-cors' \
  http://127.0.0.1:18080/ripple-token.js
# → window.RIPPLE_TOKEN="4f97e727874ac0bdce94fbb54f51a6dc";
curl -s -H 'Host: 127.0.0.1:18080' -H 'Sec-Fetch-Mode: navigate' \
  http://127.0.0.1:18080/ripple-token.js
# → 同样签发
```
  只有 `Sec-Fetch-Mode: websocket` 这种杂值或「三样全无」才被拒。
- 影响：`SECURITY.md:56-63` 与 README:151-153 已经如实承认「同机程序可伪造请求头取到令牌」，所以这不构成**新的**威胁模型漏洞（文档口径是对的）。但它让 SRV-01 变得完全无需技术门槛：不必凑齐两个头，一个头就够，且**测试里把这条现状固化成了「S-02 现状固化」但固化的是 site+mode 两头的组合**，最小绕过（单 mode）没有用例，未来有人把 `mode` 白名单收紧时不会红。
- 建议：既然威胁模型已承认伪造，**这段判据其实只剩「挡盲发跨站请求」一个用途**，而「单 mode」在真实浏览器里**不存在**（浏览器发 `<script src>` 必然同时带 site=no-cors 的 site 值）。因此可以把 `mode === 'no-cors' || 'cors' || 'navigate'` 那条 `return true` 改成 `return !!site || !!sameOriginRef`，让判据至少要求「有 Site 或 有 Origin/Referer」，真实浏览器不受影响，伪造门槛从 1 头升到 2 头。并在测试里补「只有 mode → 拒」「只有 mode=navigate → 拒」两条**拒绝方向**用例（现在一条都没有）。

### SRV-06 [medium] IPv6 网卡的 Host 判定与自身文案自相矛盾：421 页面列出的地址照着点还是 421（实测）

- 位置：`server.js:292-300`（`allowedHosts()` 把 `i.address` **裸地址**塞进集合，如 `fe80::...`、`240e:...`）、`server-security.js:37-41`（`hostKey` 对 `[..]` 保留方括号）、`:44-52`（`hostIsAllowed`）、`server.js:325-333`（`urlFor` 拼 `[addr]:port` 链接）、`:1131`（`listen(PORT, '0.0.0.0')` 仅 IPv4）
- 原因：白名单里存的是裸 IPv6（`240e:565:...`），而浏览器/客户端发来的 Host 一定是带方括号的 `[240e:565:...]:18080`。`hostKey` 对 `[..]` 返回**保留方括号**的 `[240e:...]`，与集合里的裸地址永远不相等 → IPv6 访问一律 421。与此同时 `hostRejectBody`（`urlFor`）却把这些地址拼成 `http://[240e:...]:18080/` 列进 421 正文，告诉用户「当前允许的 Host」——**用户照着这行访问仍然是 421**。而 `listen('0.0.0.0')` 根本不监听 IPv6，所以 `[::1]` 也连不上。
- 可复现（实测）：

```bash
curl -s -H 'Host: [240e:565:2372:cfd2:a024:c2ff:fe92:a751]:18080' -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:18080/            # → 421（该地址就在 allowedHosts() 里）
curl -sv 'http://[::1]:18080/' 2>&1 | head -3
# → connect to ::1 port 18080 failed: Connection refused（服务只监听 0.0.0.0）
curl -s -H 'Host: evil.com' http://127.0.0.1:18080/ | head -20
# → 421 正文里列出 240e:...:18080 / [::1]:18080 的「可用链接」，全部无效
```
  纯函数层面同样可复现（`/tmp` 断言脚本输出）：
  `[fe80::1]:8080 => true`（测试里手工加的方括号形式）但 `fe80::1 => false`（真实代码加的形式）；
  实测构造真实集合后 `[240e:...]:18080 -> false`、`240e:... -> true`。
- 影响：① 双栈环境下用户从「网络面板里看到的 IPv6 地址」访问会一直 421，且 421 正文给的替代地址也是错的，用户无法自救（`server.js:314` 这条 421 文案的设计目的正是「用户自己就能判断该怎么访问」）；② 白名单里存了一批**永不匹配**的条目，属于逻辑死代码；③ 测试的 `hostSet('[fe80::1]')`（`tests/server-security.test.js:52`）**构造了真实代码不会产生的输入形状**，所以测试绿、线上红 —— 见 SRV-13。
- 建议：二选一并写进文档：
  - **支持 IPv6**：`server.listen(PORT)`（不绑 0.0.0.0，Node 会双栈），并在 `allowedHosts()` 里同时加入方括号形式：

```js
if (i && i.address) {
  const a = String(i.address).toLowerCase();
  set.add(a);
  if (a.includes(':')) set.add('[' + a + ']');   // 浏览器 Host 是带方括号的
}
```
  - **明确只支持 IPv4**：`allowedHosts()` 过滤掉含 `:` 的地址，`LOCAL_HOST_NAMES` 去掉 `::1`/`[::1]`，`urlFor` 不再列 IPv6，`SECURITY.md` 写明「不支持 IPv6 直连（用主机名或 IPv4）」。
  测试要加两条以**真实 `allowedHosts()` 形状**为准的用例，不能用方括号手工构造。

### SRV-07 [medium] 同一 `--data-dir` 起两个实例会互相覆盖令牌表与 cookie，而 421 文案正在引导用户这么做（实测）

- 位置：`server.js:158`（`TOKEN_FILE`）、`:198-214`（`loadTokenStore` 只在启动读一次）、`:216-238`（`saveTokenStore` 全量覆盖）、`:379-386`（`COOKIE_FILE` 同理）、`:1066-1076`（`EADDRINUSE` 文案「要么换一个端口：`node server.js 8081`」）
- 原因：两个进程共享同一个 `.ripple-token` / `.ripple-cookie` 时，各自在内存里维护自己的表，`saveTokenStore()` 是**全量写**（不带锁、不做合并）。A 签的令牌写盘后，B 不知道；B 下次签发会用自己内存里的旧表覆盖磁盘 → A 的令牌从磁盘消失（内存里还有，重启后全失效）。cookie 同理（`saveCookie` 全量覆盖）。而 421 文案（`server.js:1071`）和 `EADDRINUSE` 处理正是告诉用户「换一个端口再起一个」——用户很自然会用同一数据目录起第二个实例。
- 可复现（实测关键点，完整脚本见 `/tmp/srvtest`）：两个实例同 `--data-dir` 不同端口 → A 签发令牌 T1 → B 签发令牌 T2（B 的内存表只有 T2）→ 磁盘上是 `{tokens:[T2]}`，T1 已丢失；随后 A 重启（模拟用户重开服务）→ T1 无效、正在播放的页面成片 401。cookie 侧同样：B 在不知情的情况下把 A 写入的 `MUSIC_U` 覆盖成自己的（可能是空串）。
- 影响：多实例共存时登录态与令牌随写入顺序随机丢失，表现是「重启服务后要重新登录 / 页面莫名 401」。这是「换端口」这一官方建议的直接副作用。
- 建议：至少在启动时对数据目录加一个 pid 锁文件，检测到已有实例时明确拒绝并提示；或者把 `saveCookie`/`saveTokenStore` 改成「读-合并-写」（读盘、按 key 合并、再原子 rename），并把 mode 检查带进去：

```js
function saveTokenStore() {
  const onDisk = readTokenStoreFromDisk();        // 失败返回空数组
  const merged = mergeTokenLists(onDisk, tokenList);  // 按 t 去重，保留 exp 更大者
  tokenList = merged.slice(0, TOKEN_KEEP_PREV + 1);
  /* ...原原子写... */
}
```
  若判定「多实例不支持」，就在 `--data-dir` 下写 `<data-dir>/.server.pid` 并在启动时探测存活，同时把 421 文案里的建议改成「先停掉旧实例，别用同一数据目录起两个」。

### SRV-08 [medium] `.local` 单标签仍是对「任意自选名」放行，而项目里根本没有 mDNS 广播（实测 + 全仓 grep）

- 位置：`server-security.js:30`（`MDNS_HOST_RE = /^[a-z0-9-]+\.local$/`）、`:44-52`；`README.md:148`（「用主机名访问也可以…mDNS 与网卡 IP 同属白名单」）
- 原因：1.2.3 把多级 `.local` 收紧成单标签，修掉了 1.2.2 的 S-01，这点**确实是真修复**。但放行的语义仍是「**任何** `<单标签>.local`」，不校验它是否真的是本机主机名。而全仓 grep（`avahi|bonjour|zeroconf|dns-sd`）**零命中** —— 项目自己不广播 mDNS，所以放行的不是「本机真实 mDNS 名」，而是「解析器愿意指到本机的任意单标签名」。攻击者若控制本地解析（公共 Wi-Fi 的恶意路由器/DHCP 下发 DNS、或本机 hosts 被改），把一个攻击者选定的 `<x>.local` 指到 127.0.0.1，仍能完整走通 Host → 令牌 → `/ncm/*` 整条链。
- 可复现（实测）：

```bash
curl -s -H 'Host: f7a2-random-xyz.local:18080' -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18080/
# → 200（任意编造的单标签名）
T=$(curl -s -H 'Host: f7a2-random-xyz.local:18080' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18080/ripple-token.js \
  | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
curl -s -o /dev/null -w 'ncm=%{http_code}\n' -H 'Host: f7a2-random-xyz.local:18080' \
  -H 'Origin: http://f7a2-random-xyz.local:18080' -H "X-Ripple-Token: $T" \
  -d '{}' http://127.0.0.1:18080/ncm/status    # → ncm=200
```
  本机 `hostname` 是 `localhost`（与 `.local` 无关），说明放行与真实主机名无关。
- 影响：比 1.2.2 的 `*.local` 全后缀窄（多级名可落到单播 DNS，攻击面大得多），所以降级为 medium；但「白名单语义 = 任意自选名」这个根本问题仍在，DNS rebinding 防线依赖的是解析器行为而不是本地事实。`README:148`「mDNS 与网卡 IP 同属白名单」在「项目不广播 mDNS」的前提下也不准确。
- 建议：与真实主机名精确绑定（最简单、也最符合文档语义）：

```js
/* server.js 启动时取一次（主机名在进程生命周期内不会变） */
const MDNS_SELF = (() => {
  try { return String(os.hostname()).toLowerCase().split('.')[0] + '.local'; } catch (e) { return ''; }
})();
/* server-security.js 增加可选参数 */
function hostIsAllowed(host, hostSet, mdnsSelf) {
  ...
  return !!mdnsSelf && bare === mdnsSelf;   // 只认本机真正的主机名
}
```
  若坚持「任意 `.local` 都放行」（例如主机名是 `localhost` 时用户想自编），那就必须在 `SECURITY.md` 写清「`*.local` 的放行等价于信任本地解析器」，不能再说「mDNS 名只能由同一局域网解析到本机」（`server-security.js:21-22` 那句注释现在是不成立的）。

### SRV-09 [medium] 令牌窗口的唯一「共用」判据没有按设备隔离，且 `SECURITY.md` 的「约 6 台设备共存」实测不成立（与 SRV-01 同源，单列文档不一致项）

- 位置：`SECURITY.md:49-54`、`server.js:177-183`（注释）、`:142-145`
- 原因/实测：见 SRV-01 的复现输出（`6 tokens, ips: ['127.0.0.55' ×6]`）。文档给出的心理模型是「6 台设备各占一个槽、互不挤兑」，实现的行为是「一张全局表、先到先挤，谁刷得多谁占满」。这不是「上限是 6 台」而是「同时只有 6 个令牌，归属任意」。
- 影响：用户按文档理解「最多 6 台设备没问题」，实际两台设备 + 一次刷新风暴就可能互相 401；SECURITY.md 的「这是已知上限，不是漏洞」掩盖了「上限可以被单方恶意/无意占满」这一层。
- 建议：修 SRV-01 后同步改写这段文案（按 IP 分桶后「每台设备 2 个槽」才是可承诺的语义）；在那之前至少改成「令牌窗口按签发顺序全局限 6 个，任何设备刷新都会挤掉最旧的一份，包括别人的」。

### SRV-10 [medium] 上游非 2xx / 非 JSON 响应被当成 200 原样透传，状态码信息丢失（实测）

- 位置：`server.js:509-539`（`ncmPost` 不读 `res.statusCode`，不校验 `Content-Type`）、`:989-996`（一律 `writeHead(200)`）
- 原因：只要上游不 reject，`ncmPost` 就把 body 原样 resolve，`/ncm` 一律回 200。上游 500 + `<html>server error</html>`、上游 200 但回登录页 HTML，本地都是 `200 + 那段 HTML`。
- 可复现（实测，mock 上游按 `/tmp/srvtest/mode` 切换）：

```bash
echo 500 > /tmp/srvtest/mode
curl -s -w ' [%{http_code}]\n' -H 'Host: 127.0.0.1:18083' -H 'Origin: http://127.0.0.1:18083' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk3)" -d '{}' http://127.0.0.1:18083/ncm/search
# → <html>server error</html> [200]
echo 502html > /tmp/srvtest/mode
# → <html>login page</html> [200]
```
- 影响：前端 `app/js/netease.js:227-231` 靠 `^\s*<` 嗅探才抛「接口返回了 HTML（可能被风控拦截）」，普通文本/空响应则落到「返回内容不是 JSON」。状态码不可见 → 前端无法区分「上游挂了」与「上游限流」与「风控」，也就没有差异化重试或提示；服务端日志不留痕。
- 建议：在 `res.on('end')` 里判断 `res.statusCode >= 500` → `reject(Object.assign(new Error('upstream ' + res.statusCode), { upstream: true }))`，由 `/ncm` 映射成 502；`2xx` 但 `Content-Type` 不是 JSON 时回 502 并带一段截断的上游正文，便于排查：

```js
res.on('end', () => {
  if (res.statusCode >= 400) {
    return reject(new Error('upstream ' + res.statusCode + ': ' + data.slice(0, 200)));
  }
  const ct = String(res.headers['content-type'] || '');
  if (!/json/i.test(ct) && /^\s*</.test(data)) {
    return reject(new Error('upstream returned html'));
  }
  /* ...原逻辑... */
});
```

### SRV-11 [medium] 静态服务不支持 Range，且 `If-Modified-Since` 完全被忽略（实测）

- 位置：`server.js:793-853`（`serveStatic`，无 `Range` / `Accept-Ranges` / `If-Modified-Since` 处理）、`:832-836`（只比对 `if-none-match`）
- 原因/实测：

```bash
curl -s -D- -o /dev/null -H 'Host: 127.0.0.1:18080' -H 'Range: bytes=0-99' \
  http://127.0.0.1:18080/js/app.js | grep -i 'HTTP/\|content-range\|accept-ranges\|content-length'
# → HTTP/1.1 200 OK / Content-Length: 312716（无 206、无 Content-Range、无 Accept-Ranges）
```
- 影响：① 前端资源都是 JS/CSS/PNG，Range 缺失本身影响有限（本地导入音频走 IndexedDB/Blob，不经过这个服务）；② 但 `Last-Modified` 已经发了（`server.js:829`），却只认 ETag，某些代理/旧缓存只发 `If-Modified-Since` 时会拿到全量 200 —— 对 312KB 的 `app.js` 是多一次全量传输。属于「发了头但不兑现」的不一致。
- 建议：要么补 `If-Modified-Since`（改 `st.mtime` 比较，10 行内），要么干脆不发 `Last-Modified`（现在只在 `html` / `no-cache` 时发，正好是会被缓存的那批）。Range 若不做，至少显式说明「静态资源不支持 Range」，避免将来有人往里放音频。

### SRV-12 [medium] 解码后含 NUL 的路径会让 `fs.statSync` 抛 TypeError，回 500 并可无认证刷日志（实测）

- 位置：`server.js:799-805`（`decodeURIComponent` 有 try/catch）、`:807`（`path.normalize(path.join(...))`）、`:815`（`fs.stat(file, ...)` 同步抛在 `handleRequest` 的 try 里）
- 原因：`decodeURIComponent('/a%00.js')` 得到含 `\0` 的字符串，本身不会抛；`fs.stat` 对含 NUL 的路径**同步抛** `TypeError: The argument 'path' must be a string... without null bytes`，被 `server.js:860-865` 的外层 catch 兜成 `500 {"code":500,"msg":"internal error"}`，同时 `console.error('[ripple] request failed: ...')` 打一条。
- 可复现（实测）：

```bash
curl -s -i -H 'Host: 127.0.0.1:18080' 'http://127.0.0.1:18080/a%00.js' | head -3
# → HTTP/1.1 500 Internal Server Error / {"code":500,"msg":"internal error"}
tail -1 /tmp/rv-data/server.log   # → [ripple] request failed: ... null bytes ...
```
  进程不退出（这是对的），但一个不带令牌、不带 Host 之外任何条件的 GET 就能无限刷日志。
- 影响：语义错（客户端畸形输入应该是 400，现在是 500）；局域网内可低成本刷日志（每次一条多行堆栈前缀）。不构成崩溃（1.2.2 的「畸形 URL 打挂进程」确实修好了）。
- 建议：解码后立刻拒空字节，并统一走 400：

```js
try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { /* 400 */ }
if (p.includes('\u0000')) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('bad request'); }
```

### SRV-13 [medium] `server.js` 的 HTTP 行为零测试；三处测试输入形状与真实代码路径不一致（SRV-06 是典型）

- 位置：`tests/server-security.test.js`（405 行，25 个 `test(`）、`tests/run.sh`、`server.js:868-1063`（1148 行里 200 行 HTTP 逻辑）
- 原因：63 个用例全部是 `server-security.js` 的**纯函数** + `lrc.js` 的解析。`server.js` 本身（Host/Origin 判定链的接线、令牌签发与轮换、上游路径校验的调用点、静态服务、body 上限、错误码映射、cookie 写盘）**一条都没有**。而 1.2.1→1.2.2 真正的事故恰恰是「同一套判定被抄成两份」（S-01），那是**接线**问题，纯函数测试天生测不到。具体盲区：

| # | 盲区 | 后果 |
|---|---|---|
| a | 令牌窗口多设备挤兑（SRV-01）零覆盖 | S-02 整改未闭环，测试全绿 |
| b | IPv6 的 Host 形状（SRV-06）：测试手工 `hostSet('[fe80::1]')`，真实 `allowedHosts()` 塞裸地址 | 测试绿、线上 421 |
| c | 签发端最小绕过（SRV-05）：固化的是 site+mode 两头的组合，单 mode 无用例 | 收紧 mode 白名单不会红 |
| d | 上游断流 / 超时 / 非 2xx（SRV-02、SRV-10） | 挂死与状态码丢失无人拦 |
| e | cookie 并发与 logout 竞态（SRV-03） | 登录态复活无人拦 |
| f | 静态服务路径穿越**只测了 403 那个方向**吗？——不，`server-security` 里只测上游路径；`serveStatic` 的穿越一条都没有 | 已实测 403 正确，但无回归 |
| g | `RIPPLE_TOKEN_TTL_MS` 边界、`--data-dir`（含 SRV-16 的重叠校验）、`EADDRINUSE`、`uncaughtException` 路径 | 启动参数回归无人守 |
| i | 上游响应体上限（SRV-14）：请求方向有 `MAX_BODY` 测试价值，响应方向连实现都没有 | 内存放大无人拦 |
| h | 401 文案链（SRV-14）跨文件，无测试 | 两端说法打架 |

  另外 `tests/run.sh` 用 `find tests -type f -name '*.test.js'` 展开，`set -euo pipefail` + `exec node --test`，本身没问题（实测 63/63 通过）；`tests/lrc.test.js` 用 `new Function('window', src)` 加载 IIFE 也是合理手法。
- 影响：server 层是唯一「用着用户网易云登录态」的组件，却是测试覆盖率最低的组件。上轮 S-01 的教训（「只锁放行方向不锁拒绝方向」）现在以更结构化的形式重现：**连接线都不测**。
- 建议：把 `server.js` 拆出可注入的 `createServer({dataDir, ttl, upstream})` 工厂（现在 `require('./server.js')` 会直接 listen，这是它无法被测试的根因 —— `server-security.js:5-6` 的注释已经点明了这个问题，但只解决了一半：把**判定**抽出去，没把**HTTP 行为**抽出去）。至少补这几条 e2e（用 `http.request` 打一个监听 0 端口的实例）：

1. `Host: evil.com` → 421；`Host: localhost` → 200
2. `GET /ripple-token.js` 拿令牌 → `POST /ncm/status` 带令牌 200 / 不带 401 / 换 IP 401
3. 连签 7 次 → 第 1 个令牌失效（把 SRV-01 的现状**先固化成用例**，修的时候改成「第 1 个仍有效」）
4. `/a%00.js` → 400（修完 SRV-12 后）
5. body 300KB → 413；`Range` 请求 → 记录现状
6. logout + 在飞慢请求 → cookie 文件保持为空（修完 SRV-03 后）

### SRV-14 [medium] 上游响应体无上限累积，与请求方向 256KB 上限形成单边不对称（实测：单请求 214MB、两并发 1491MB RSS）

- 位置：`server.js:510-513`（`let data = ''; res.on('data', (c) => (data += c))` —— 无任何长度上限、无截断、无 abort）、对照 `:963-979`（请求方向 `MAX_BODY = 256 * 1024`，超限 413 并 `req.destroy()`）
- 原因：请求方向做了 256KB 上限（R-20，代码里还专门把 `length` 改成 `Buffer.byteLength`），**响应方向完全没有任何上限**。`data` 是个不断拼接的字符串，每个 chunk 都产生新字符串（V8 的 cons-string 也只在 flatten 前省内存），直到上游 `end` 才释放。若上游返回一个超大 body（错误页/被劫持/被中间设备替换成下载页/CDN 异常），这个进程会把整份 body 吃进内存。
- 可复现（实测，mock 上游按 1MB × 200 次 = 200MB 输出）：

```bash
# /tmp/srvtest/up5.js：每次 write 1MB，共 200 次
node up5.js &                       # 监听 127.0.0.1:19447
# 副本 s6.js 的 HOST 指向 https://127.0.0.1:19447
node s6.js 18090 --data-dir /tmp/srvtest/dA &
TK=$(curl -s -H 'Host: 127.0.0.1:18090' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18090/ripple-token.js \
  | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
grep VmRSS /proc/<pid>/status       # 起始 47936 kB
curl -s -o /dev/null -H 'Host: 127.0.0.1:18090' -H 'Origin: http://127.0.0.1:18090' \
  -H "X-Ripple-Token: $TK" -d '{}' http://127.0.0.1:18090/ncm/search &
# 每 2 秒采一次 VmRSS
```

  实测数据：

| 场景 | RSS |
|---|---|
| 起始 | 47.9 MB |
| 单请求 200MB body，t=2s | 274.7 MB |
| t=4s | **958.7 MB**（峰值） |
| 单请求峰值（40 次采样取最大） | **219.4 MB**（不同时序下） |
| **两并发** 同一 200MB body 峰值 | **1491.2 MB** |

  进程没被杀（本机内存够），响应结束后回落到 ~467MB（尚未完全 GC）。
- 影响：
  ① **可用性**：任意能打通 `/ncm/*` 的来源（按 SRV-01/SRV-05，局域网内任一设备伪造一个 `Sec-Fetch-Mode` 就能拿到令牌）可以并发发起大响应请求，把服务进程的 RSS 推到 GB 级；在手机上（Ripple 的典型部署就是 Android）这会直接触发 LMK/OOM，把 Node 进程甚至整个 Termux/proot 会话带走 —— 用户感知是「网页版突然断连、服务自己没了」。
  ② **正常场景也有放大**：本地实测真实上游 `playlist` 513KB、`playlist_tracks (limit=1000)` 432KB、`search (limit=100)` 160KB。虽然都不大，但 `status` 分支（`:565-580`）会对同一类 body 再做 3 次 `JSON.parse`（vip / level / like），峰值内存是 body 的数倍；弱网下多个并发 `playlist` 打开会叠加。
  ③ 与 SRV-02 组合更糟：响应中途断流时既没有上限也没有超时，`data` 会一直挂在那里等一个永不到来的 `end`。
- 建议：给响应加与请求对称的上限，超限即销毁并 502：

```js
const MAX_UPSTREAM_BODY = 8 * 1024 * 1024;   // 真实最大约 0.5MB，8MB 留足余量
let bytes = 0;
res.on('data', (c) => {
  bytes += Buffer.byteLength(c, 'utf8');
  if (bytes > MAX_UPSTREAM_BODY) {
    res.destroy();                            // 停止接收
    return reject(new Error('upstream body too large'));
  }
  data += c;
});
```
  同时建议把 `status` 的 `_extra` 三次 `JSON.parse` 改成按需字段提取（或直接透传上游原文），减少同一 body 的重复驻留。

### SRV-15 [low] 槽位数从 3 改到 6 后，两处注释仍写「3 个槽位」（文档与实现漂移）

- 位置：`server.js:373`（`/* 每个 IP 的令牌签发限流：轮换窗口只有 3 个槽位，不限制的话别人能把它刷没 */`）、`server.js:142-145`（`窗口从 2 提到 5 是 S-02 的整改：令牌表是**全局**的，两台以上局域网设备先后刷新页面时，3 个槽位不够用`——这句是叙述历史，尚可；但紧接着的「5 个旧令牌 = 最多约 6 台设备交替刷新还能共存」与实测不符，见 SRV-01/SRV-09）
- 原因：1.2.3 把 `TOKEN_KEEP_PREV` 从 2 改成 5（总槽 6），`:373` 的注释没跟着改，仍写「只有 3 个槽位」。`:142-145` 的「3 个槽位不够用」是历史叙述本身没错，但它与 `:373` 一起读会让后来者以为当前仍是 3 槽。
- 可复现：`grep -n "3 个槽位" server.js` → 命中 `:143`、`:373`；而 `grep -n "TOKEN_KEEP_PREV = " server.js` → `5`。实测 `.ripple-token` 里稳定保留 6 条（`6 tokens`）。
- 影响：维护者按注释理解容量会得出错误结论（3 槽 → 以为第 4 台就挤；实际 6 槽）。属于 1.2.3「加长数量」整改漏改注释，与本轮 SRV-09 是同一条链上的文档问题。
- 建议：`:373` 改为「轮换窗口只有 `TOKEN_KEEP_PREV + 1`（当前 6）个槽位」；`:142-145` 的「5 个旧令牌 = 最多约 6 台设备交替刷新还能共存」按 SRV-01/SRV-09 的实测结论改写。

### SRV-16 [low] `--data-dir` 指到静态根 `app/` 时，`.ripple-cookie` / `.ripple-token` 会被静态服务直接下载

- 位置：`server.js:35-58`（`--data-dir` 任意路径，无任何「不得与 ROOT 重叠」校验）、`:79`（`ROOT = path.join(__dirname, 'app')`）、`:793-853`（`serveStatic` 只做 `startsWith(ROOT + sep)` 校验，不排除隐藏文件）、`:158` / `:379`（两个状态文件都在 DATA_DIR 下）
- 原因：`DATA_DIR` 与 `ROOT`（静态根）之间没有任何重叠检查。用户把 `--data-dir` 指到 `app/`、或 `app/` 的子目录时，两个含明文登录态/令牌的文件就落在静态服务能读到的位置，`/.ripple-cookie`、`/.ripple-token` 直接 200 返回。
- 可复现（实测）：

```bash
cd /tmp/srvtest-app            # 仓库的 app/ + server.js + server-security.js 副本
node server.js 18087 --data-dir /tmp/srvtest-app/app &
curl -s -H 'Host: 127.0.0.1:18087' http://127.0.0.1:18087/.ripple-token
# → {"v":2,"tokens":[{"t":"c1755fd86a3c9679d1ee121302d3afe2",...}]}   [200]
printf 'MUSIC_U=SECRETVALUE' > app/.ripple-cookie
curl -s -H 'Host: 127.0.0.1:18087' http://127.0.0.1:18087/.ripple-cookie
# → MUSIC_U=SECRETVALUE   [200]
```
- 影响：默认配置不受影响（默认 `DATA_DIR = __dirname`，`ROOT = __dirname/app`，不重叠；实测默认下 `/.ripple-token` → 404）。但这是「用户按 README 的 `--data-dir` 建议操作」时的一个零提示自伤入口，且一旦命中就是明文登录态被同一页面域内任意脚本/任何人读走。
- 建议：启动时校验 `DATA_DIR` 与 `ROOT` 不重叠，重叠直接 `exit(1)` 并说明原因；同时在 `serveStatic` 里拒绝点开头的路径段作为纵深防御：

```js
// 启动时
const relToRoot = path.relative(ROOT, DATA_DIR);
if (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot)) {
  console.error('\n  --data-dir 不能放在静态目录 app/ 内（含登录态的文件会被直接下载）。\n');
  process.exit(1);
}
// serveStatic 里，prefix 校验之后
if (p.split('/').some((seg) => seg.startsWith('.'))) { res.writeHead(404); return res.end('404'); }
```
  注意后者会连带影响 `.well-known/` 之类，按本项目用途（纯静态前端）直接拒绝是安全的。

---

## 测试覆盖盲区分析

（正文见 SRV-13。核心结论：63 个用例覆盖的是 `server-security.js` 的 8 个纯函数与 `lrc.js`；`server.js` 的 1148 行里约 200 行 HTTP 逻辑零覆盖。三处「输入形状造假」：IPv6 方括号、`hostSet` 手工注入、单 mode 绕过未固化。）

**另外核到一条文档/数字不符（Lead 已记，此处只落档以免遗漏）**：`CHANGELOG.md:344` 与 `docs/en/CHANGELOG_en.md:183` 声称「用例 60 → 79」，git 实测 `69ffb29`(=1.2.2) 是 60、`e3f1cd2`(=1.2.3) 是 63、`ecd1eaa`(=1.3.0) 仍是 63；`grep -c '^test('` 分别为 `38+22=60`、`38+25=63`。CHANGELOG 1.2.3 同段还写「新增 `tests/server-security.test.js` 22 条用例」，而 1.2.2 时该文件已有 22 条（1.2.3 只加了 3 条）。

---

## 已检查且干净的方面

1. **Host 白名单的接线是统一的**：签发（`tokenEndpointAllowed`）与鉴权（`/ncm` 的 `originAllowed`）都走 `sec.hostAllowed` / `sec.hostMatches`，1.2.1 的「两套判定漂移」确已消除（逐行核对 `server.js:310-347`、`server.js:368-371`、`server.js:369/922/1035`）。
2. **`.local` 多级拒绝是真修复**：`MDNS_HOST_RE` 已收紧，实测 `x.y.attacker.local` / `a-b.c1.local` / `evil.local.attacker.local` 全拒，`dshgo.local` 放行，大小写不敏感。
3. **非 http(s) scheme 拒绝是真修复**：`hostMatches` 先判 `u.protocol`，实测 `ftp:// ws:// wss:// file:// chrome-extension://` 全拒。
4. **静态目录前缀校验带分隔符**：实测 `/../server.js`、`/..%2fserver-security.js`、`/%2e%2e%2f%2e%2e%2fserver.js` 全部 403；`file !== ROOT && startsWith(ROOT + sep)` 这个写法正确。
5. **畸形转义不再打挂进程**：`/%zz` → 400；原始 socket 灌 `\x00\x01 garbage`、`PRI * HTTP/2.0`、20KB URL → 400/431，进程存活。
6. **`/ncm/*` 方法限制到位**：`GET /ncm/status` → 405 + `Allow: POST, OPTIONS`（1.2.2 的 E-34 是真修复）。
7. **签发端点方法限制到位**：`HEAD /ripple-token.js` → 405 + `Allow: GET`。
8. **上游路径校验两道闸有效**：`x/../../../../user/level`、`x/%2e%2e/...`、`//evil.com/...`、`http://evil.com/...`、`x?y=1`、`x#frag`、`x\y`、`''`、`null`、`123` 全部 400（实测 `comments` 注入 → 400）。
9. **`/ncm` 参数校验**：`song_detail` 非数字 ids → 400（不再发 `[{"id":null}]`）；`comment_add` 长度/空内容/非数字 id 都有 400。
10. **请求方向的 body 上限按真实字节算**：300KB body → 413（`Buffer.byteLength` 而非 `length`，R-20 是真修复）。注意**响应方向没有对应上限**（见 SRV-14）。
11. **限流按 IP 生效**：30 并发 burst 触发 429 + `Retry-After`；令牌签发 30/min 实测第 31 次开始 429。
12. **令牌 TTL 与 IP 绑定生效**：`RIPPLE_TOKEN_TTL_MS=10000` 实测 11 秒后 401；用 `--interface 127.0.0.2` 签的令牌给 `127.0.0.1` 用 → 401。
13. **启动参数校验到位**：`abc` / `0` / `65536` / `0x50` / `8e3` / `' 8080'` 全部拒绝并给中文提示；`--data-dir` 缺参也拒绝。
14. **`EADDRINUSE` 有中文提示且退出码 1**（实测），不会假启动。
15. **原子写盘**：`saveCookie` / `saveTokenStore` 都是 `tmp + rename`，失败有 warn，临时文件被清理；`.gitignore` 已忽略 `.ripple-cookie.tmp-*` / `.ripple-token.tmp-*`。
16. **嵌套 try/catch 与进程兜底**：`uncaughtException` / `unhandledRejection` 只记录不退出（有意），外层 `http.createServer` 的 try 保证单请求 500 不带走进程（`/a%00.js` 实测进程存活）。
17. **`--data-dir` 默认值安全**：默认 `__dirname`（仓库根），`ROOT` 是 `__dirname/app`，不重叠 —— 默认配置下 `.ripple-*` 不会被静态服务下载到（实测 `/.ripple-token` → 404）。
18. **`sw.js` 对 `/ripple-token.js` 直接放行不接管**（`app/sw.js:51`），1.2.3 的 SW-01 是真修复。
19. **`server-security.js` 的纯函数风格很好**：无副作用、`now` 可注入、`hostSet` 由调用方传，测试能构造任意边界（这点值得保留）。
20. **63 个用例全过、无 flaky**：连跑两次结果一致，耗时 ~465ms。

---

## 未能验证的部分

1. **真实网易云上游的边界行为**：本机可达 `music.163.com`（`/ncm/search` 实测能拿到真数据），但无法构造「上游 5xx / 中途断流 / 重定向」这些真实故障 —— SRV-02 / SRV-10 用的是自建 HTTPS mock 上游 + 替换副本里的 `HOST` 常量（**仓库文件未改**），逻辑同构但上游实现细节（HTTP/2、keep-alive 复用、CDN 行为）无法确证。
2. ~~`/sdcard`（fuseblk）上 chmod 的真实行为~~ —— **已在本机真实 fuseblk 上实证**：首次启动零告警、文件实际 `660`、第二次启动才告警（见 SRV-04 的复现块）。
3. **真机浏览器的 Sec-Fetch-* 组合**：SRV-05 的最小绕过（只带 `Sec-Fetch-Mode`）用 curl 实测成立；真实 Chrome 在 `file://`/`chrome-extension` 等场景下会不会恰好发这个组合没验证（威胁模型上不影响结论 —— 文档已承认伪造可行）。
4. **DNS rebinding 的完整攻击链**：SRV-08 只证明了「任意单标签 `.local` 被放行、且项目不广播 mDNS」，没有在真机/真路由上构造「恶意解析器把 `<x>.local` 指向 127.0.0.1」的端到端攻击（需要可控 DNS 环境）。
5. **多实例共享 `--data-dir`（SRV-07）的完整脚本**：机制已从源码与部分实测确认（全量覆盖写、启动只读一次），但没有把「A 重启后 T1 失效」的完整两进程编排跑完（受本机进程管理限制），标注为「机制确认、完整复现未跑完」。
6. **长时间运行的 fd/内存泄漏量化**：SRV-02 的内存增长只做了机制分析（挂起请求持有闭包与 data 字符串），没有做 1 小时 soak 测试量化曲线。
7. **`app/js/netease.js` 之外的调用方**：只核了浏览器模式的 `/ncm` 调用链；`RippleNative` 原生桥与桌面端 bridge 不走 `server.js`，不在本次范围。
8. **SRV-14 在真机上的 OOM 阈值**：本机（proot，内存充裕）只量化到 RSS 1.49GB 仍未被杀，没有在真实 Android LMK 阈值下复现「进程被系统杀掉」；「手机 OOM」这一影响是从 RSS 实测 + Android 部署场景推的。
9. **`status` 分支的 `_extra` 三次 JSON.parse 的峰值放大**：只做了源码分析与单次真实体积测量（body 42B 是未登录态；登录态下会大得多），没有在登录态下量化。
