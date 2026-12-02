# 核心层（player/store/netease/lrc/log/perf/sw）审查结果

- 审查对象：`/sdcard/DSHBox/ripple`（git HEAD `4ef66f3`，版本 1.3.0）
- 审查范围：`app/js/player.js`(937)、`store.js`(657)、`netease.js`(665)、`lrc.js`(97)、`log.js`(130)、`perf.js`(188)、`app/sw.js`(111)，交叉 `app/index.html`、`app/js/app.js`（相关调用点）、`server.js`（对应接口）、`tests/`、CHANGELOG 1.2.3/1.3.0
- 方法：逐行读 + 回源码确认行号；用 `node` 桩出 `window/localStorage/Audio/AudioContext/fetch` 实测状态机（脚本见 `/tmp/ripple-review-1.3.0/h*.js`）；`bash tests/run.sh` 实测 63/63；`git show`/`git diff` 对比 1.2.2(`69ffb29`)、1.2.3(`e3f1cd2`)、HEAD 的整改真实性
- 结论：**1 条 blocker**（1.3.0 主推的扫码登录因状态码判定缺 803 而必然失败，node 实测），另有 2 条 high（gapless 对同类型连续曲目完全不生效、元素 src 复用导致重置播放位置失败），7 条 medium、9 条 low、4 条 info。1.2.2 的 E-01/E-02/E-03 与 SW-01 经本轮复核**均为真修复**。

## 摘要

| 严重度 | 条目 |
|---|---|
| blocker | 1（CORE-01） |
| high | 2（CORE-02、CORE-03） |
| medium | 7（CORE-04~CORE-07、CORE-17、CORE-20、CORE-21） |
| low | 9（CORE-08~CORE-11、CORE-15、CORE-16、CORE-18、CORE-19、CORE-22） |
| info | 4（CORE-12~CORE-14、CORE-23） |
| **合计** | **23** |

最该先修：**CORE-01**（扫码登录 100% 失败，一行补 803 即可）、**CORE-03**（点「正在播的那首」/切走再切回都不从 0 开始，一段 else 分支即可）、**CORE-02**（「无缝播放」对占绝大多数的同类型连续曲目完全不生效）。

## 发现

### CORE-01 [blocker] `_callOnce` 的成功码白名单缺 803：1.3.0 主推的扫码登录在校验层就被判成错误（实测）

- 位置：`app/js/netease.js:254-257`（`codeOk` 白名单）、`app/js/app.js:1577`（`if (code === 803)` 成功分支）、`app/js/app.js:1553-1560`（轮询 catch 只记日志继续轮询）
- 原因：`_callOnce` 只把 `200/800/801/802` 当成功，**803（扫码授权成功）不在其中**。扫码成功时上游返回 `{"code":803,"message":"授权登陆成功"}`，`codeOk` 为 false → 抛 `Error('错误码 803')`，`app.js` 的 `poll()` 落在 `catch` 里 → 记一条 `login_qr_check` 错误日志 → `setTimeout(poll, QR_POLL_MS*2)` **继续轮询**；此后每一轮都是 803，直到 3 分钟 `QR_TIMEOUT_MS` 到期，界面显示「二维码已过期」。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h4.js`，桩 fetch 直接回 server.js 会透传的上游 JSON）：

```
code 801 → OK   {"code":801,...}
code 802 → OK   {"code":802,...}
code 800 → OK   {"code":800,...}      ← 800 会被 app.js 正确识别为过期
code 803 → THROW 错误码 803           ← 登录成功反而抛错
```

  手工步骤：APK/桌面端点「扫码登录」→ 用手机网易云 App 扫码并确认 → 手机显示授权成功、Java/Rust 侧已把 `MUSIC_U` 写进 cookie，而页面一直停在「等待扫码…」，约 3 分钟后变「二维码已过期」；重启 App 后账号卡片才显示已登录（cookie 确实有了）。
- 影响：1.3.0 三端统一的扫码登录**完全不可用**（CHANGELOG 1.3.0「三、桌面端扫码登录（三端统一）」）。而且失败形态是「看起来扫码成功、界面说二维码过期」，用户会反复重扫。`app.js:1577` 的 803 分支是死代码，`afterLoginSuccess()` 永远不会由此触发。
- 建议：把 803 加进成功码（与 `800` 一样属于「过程态/终态」而非错误）：

```js
// netease.js:256
const codeOk = codeNum === 200 || codeNum === 803   // 803 = 扫码授权成功
  || codeNum === 800 || codeNum === 801 || codeNum === 802;
```

  并补一条 node 单测锁四个扫码状态码（801/802/803/800），避免下次改白名单又漏；`app.js:1557` 的 catch 也应区分「业务错误」与「网络抖动失望」，803 抛错不该被当成抖动重试。

### CORE-02 [high] 「无缝播放」只在「在线 ↔ 本地」交替时才预取：同类型连续曲目（歌单/搜索/每日推荐的绝大多数形态）完全不生效（实测）

- 位置：`app/js/player.js:359-387`（`_prefetchNext`）、`:367-369`（`const el = this._pickEl(nx); if (el === this.el) return;` 是首个守卫）、`:129-145`（`_pickEl` 只按**音源类型**选元素：online→elA / blob·同源→elB / remoteUrl→elC）、`:487-489`（`if (el.src !== resolved) el.src = track.src;` 是预取的隐式消费点）；UI 承诺见 `app/index.html:545`（「预加载下一首，曲间零间隔」）
- 原因：`_prefetchNext` 的目标元素由 `_pickEl(下一首)` 决定，而 `_pickEl` 与「当前元素」无关 —— 所以连续两首同类音源必然解析到同一个元素，`el === this.el` → 直接 return，**不会预取**。这与「交替」场景的结果完全不同（我最初的判断有误，实测后修正）：
  - **交替（在线→本地）**：预取真的发生，并且被 `load()` 里 `el.src !== resolved` 为 false 这一条**隐式消费** —— 元素上已经是下一首的地址并已缓冲，`load()` 不重设 src 所以不重新加载。这条路是通的。
  - **同类（在线→在线 / 本地→本地）**：一次都不预取，每首都走完整的 `el.src = ...` + 网络加载。

  而实际使用中「一个歌单/搜索结果/每日推荐全是在线歌」「一个导入的专辑全是本地歌」是绝对主流，交替才是少数。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h3.js` 与 `h15.js`）：

```
连续在线两首：预取后 elB.src="" elC.src=""   → 预取是否发生: false
连续本地两首：elA.src="" elC.src=""           → 预取是否发生: false

交替（O1 在线 → L2 本地）：
预取后 elB.src = "blob:http://x/2" | _prefetchEl=elB? true
切到 L2 后：el=elB  elB.src 是否被重设? false  → 预取被隐式消费 ✓
```

  手工：开「无缝播放」→ 播一个全是在线歌的歌单 → 每首之间仍要等直链解析 + 网络加载，曲间有明显空隙；换成「在线歌 + 本地歌交替」的队列才听得出差别。
- 影响：设置页承诺的是无条件「曲间零间隔」，实际只在一个少数形态下成立。用户开不开这个开关，日常听歌体验没有区别 —— 属「开关看起来在工作、实际基本不工作」。
- 建议：二选一：
  1. **真做**：同类型也预取需要「元素池」而不是「一个元素」。最小改动是给 `_prefetchNext` 在「目标元素 === 当前元素」时改用**同类型的备用元素**（例如在线曲目固定 2 个元素 A1/A2 轮换、本地 2 个 B1/B2），`load()` 里按「哪一个是 `_prefetchEl` 且 src 命中」优先接管。改动面比现在大，需要同步改 `_pickEl`、`_canGraph`（只有 elB 建了 WebAudio 图，多一个本地元素就要多一张图）、以及 EQ 的下发路径。
  2. **诚实降级**（推荐，成本极低）：把设置项文案改成实际能力，例如「预加载下一首（仅在线/本地交替时生效）」过于技术化，更合适的做法是**隐藏这个开关**（`gapless` 默认 true 且不暴露 UI），代码里的注释写明「同类型连续曲目不预取」的原因，避免维护者以为它是完整实现。

  无论哪条，都建议在 `_prefetchNext` 的 `el === this.el` 分支补一条 `Log.add('PLAY', 'gapless skip: same element ' + nx.id)`，让「为什么不预取」可诊断。

### CORE-03 [high] `load()` 不重置被复用元素的 src/currentTime：重复点「正在播的那首」或切走再切回同一首，都不从 0 开始（实测，与 CORE-02 同一处机制）

- 位置：`app/js/player.js:471-489`（`switching` 只 `pause()` 旧元素；`if (el.src !== resolved) el.src = track.src`，**没有 else 分支**）、`app/js/app.js:1720-1766`（`playTrack` → `Player.playAt` → `load`，全程不做 `currentTime = 0`）、`:6970`（全仓唯一的 `currentTime` 写入点是 `restoreLast` 的 `applyPos`）
- 原因：切歌是「元素轮换」而不是「单元素改 src」。`load()` 只在新地址与元素当前地址不同时才写 `el.src`（写 src 会让浏览器重置 `currentTime`）；两者相同时直接跳过，于是元素上残留的播放位置被继承。两个真实触发路径：
  1. **点「正在播的那首」**（队列里它就在当前行）：`playTrack(t) → playAt(list, i) → load(t)`，`el.src === t.src` → 不重设 → 从当前秒数继续（用户期待「从头播」）；`Player.on('track')` 那边还会把 `S().lastPosition` 归零，状态与实际互相矛盾。
  2. **切走再切回**（中间那首路由到另一个元素、且原地址仍在 15 分钟 `srcFresh` TTL 内）：切到本地歌走 elB 后，elA 仍挂着上一首在线歌的 src 与 `currentTime`；点回那首 → 沿用 95s。这条与 CORE-02 是**同一个 `el.src !== resolved` 判定**的两个后果（交替场景下它既让预取生效、也让残留进度生效）。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h5.js`）：

```
elB 播放中；elA.currentTime 保留 = 95
切回 A：el === elA，src 相同 → 不重设 src
切回 A 后 elA.currentTime = 95   ← 期望 0
```

  手工：播在线歌 A 到 1:30 → 点另一首 B（元素换到 elB，例如本地歌）→ 再点回 A → 进度条直接落在 1:30 继续播。或更简单：播 A 到 1:30 → 打开队列点 A 自己 → 同样不从 0 开始。
- 影响：「重新点一首歌」的预期是从头播，实际是「续播上次中断点」；且与 `S().lastPosition` 的归零逻辑（`app.js:2009`）不一致，UI 数字与元素状态打架。对「想重听这一首」的用户是明确的错误行为。
- 建议：在 `load()` 里对「复用的目标元素」显式归零（要与 `restoreLast` 的「续播」需求区分开 —— 续播由 `applyPos` 显式 seek，不依赖元素残留）：

```js
if (el.src !== resolved) {
  el.src = track.src;          // 换源：浏览器自动把 currentTime 归零
} else if (autoplay) {
  /* 同一元素上重播（点当前曲目 / 切走又切回同一首）：从 0 开始。
     冷启动恢复走 load(t, false)，位置由 restoreLast 的 applyPos 决定，这里不拦。 */
  try { el.currentTime = 0; } catch (e) {}
}
```

  更稳妥的写法是给 `load()` 加第三个参数（`{keepPosition:false}`），由 `restoreLast` 显式传 `true`，避免靠 `autoplay` 反推意图。同时建议在 CORE-02 的「元素池」改造里一并设计：元素池化后「哪个元素挂着哪首歌」就要显式记账，不能靠 `el.src` 猜。

### CORE-04 [medium] `cycleSetting` 的 `indexOf(-1)` 会把「睡眠定时」从任意非标称值直接关掉；`restoreSleep` 恢复后必然踩中（实测）

- 位置：`app/js/app.js:5280-5291`（`cycleSetting`：`const i = values.indexOf(S()[key]);S()[key] = values[(i + 1) % values.length]`）、调用点 `app.js:5027-5031`（设置页 sleepVal）、`app.js:2939-2947`（播放页「…」面板同类逻辑）、`app/js/player.js:899-918`（`restoreSleep` 写回 `Math.max(1, Math.round((at-now)/60000))`）
- 原因：睡眠定时的合法档位是 `[0,15,30,60,90]`，但 `restoreSleep()` 会把剩余分钟数写回 `sleepMin` 供 UI 显示 —— 这个值是**任意整数**（如剩余 57 分钟就写 57）。`indexOf(57)` 返回 -1 → `(i+1) % 5` = `0` → 下一次点「睡眠定时」直接把定时器**关闭**（`Player.sleep(0)` 清 `sleepUntil`），而不是循环到下一档。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h3.js` 的 cycleSetting 段）：

```
sleepMin=0   indexOf=0  → 点击后 15
sleepMin=58  indexOf=-1 → 点击后 0     ← 关闭
sleepMin=45  indexOf=-1 → 点击后 0
sleepMin=undefined → 0
```

  手工：设 60 分钟睡眠定时 → 杀掉 App / 重启 → 设置页显示「剩余 N 分钟」（N 很可能不是 15/30/60/90）→ 点那一行想改成 90 → 定时器被关闭，界面变「关闭」。
- 影响：重启后想调整睡眠定时，第一次点击必然是「取消」而不是「加档」；两处入口（设置页 + 播放面板）都有。
- 建议：`indexOf` 为 -1 时从「最近的一档」起步，且不要借机关闭：

```js
// cycleSetting
const cur = S()[key];
let i = values.indexOf(cur);
if (i < 0) {
  /* 非标称值（例如 restoreSleep 写回的剩余分钟数）：落到不小于它的最近一档 */
  i = values.findIndex((v) => v >= cur);
  if (i < 0) i = values.length - 1;
  S()[key] = values[i]; Store.save(); after && after(); return;
}
S()[key] = values[(i + 1) % values.length];
```

  `app.js:2941` 的面板路径同样处理；更彻底的做法是 `restoreSleep` 不回写 `sleepMin`，改用独立的只读 `sleepLeft` 字段（避免把「显示值」写进「枚举值」字段）。

### CORE-05 [medium] 401 文案未同步：`netease.js` 仍说「请用最新 server.js」，而 1.2.3 已把权威口径改成「刷新页面重新签发」（1.2.2 S-03 未整改，git 证据）

- 位置：`app/js/netease.js:117`（`throw new Error('接口需要令牌（请用最新 server.js 打开本页）')`）↔ `server.js:938-945`（401 hint：「令牌按来源 IP 绑定且有有效期，刷新页面即可重新签发」，并且 `:940` 注释明确要求「改动时务必同步前端 app/js/netease.js 里 401 的提示文案，别让两边说法打架」）
- 原因：1.2.2 审查的 S-03 就是这条（前端把唯一可行动作指向「换新版 server.js」）。1.2.3 CHANGELOG 声称 71 条「全部处理完毕，65 条实际修改、6 条判定不改并说明理由」，而「判定不改」只列了 TTL 与通知两条；S-03 既没改、也没被列进说明。git 证据：`69ffb29`（1.2.2）、`e3f1cd2`（1.2.3）、`HEAD` 三个版本的 `netease.js` 这一行文字**逐字相同**（只在文件内的行号从 96 → 117 漂移）。
- 可复现：`git show 69ffb29:app/js/netease.js | grep 最新 server.js` 与 `git show HEAD:app/js/netease.js | grep 最新 server.js` 输出一致；浏览器模式下让令牌过期（`RIPPLE_TOKEN_TTL_MS=1000` 起服务、页面放着不动）→ 任意在线操作报「请用最新 server.js 打开本页」，而正确动作是刷新页面。
- 影响：局域网浏览器用户遇到 401 时的第一排查动作被带偏到「换 server.js」，而 1.2.3 刚把令牌窗口扩容（3→6 槽），401 的主因已经变成「过期/被挤出窗口」，两个说法正好互相矛盾。也说明「71 条全覆盖」这句话不成立。
- 建议：

```js
// netease.js:117
if (r.status === 401) throw new Error('访问令牌已失效（按来源 IP 绑定、有有效期），刷新页面即可重新签发');
```

  并在 `tests/` 里加一条「前端 401 文案与服务端 hint 关键词一致」的轻量断言（读两个文件做字符串包含检查），这类「两份文案必须同步」的约定才守得住。

### CORE-06 [medium] `_reapplyEQ` 不做 ±12 钳制，而 `setEQBands` 钳 —— 同一条自定义曲线两条下发路径结果不同（实测）

- 位置：`app/js/player.js:256-262`（`_reapplyEQ` → `applyBandsToFilters(s.eqCustom)`）、`:264-266`（`applyBandsToFilters` 只 `gains[i] || 0`，**无范围钳制**）、`:277-285`（`setEQBands` 有 `Math.max(-12, Math.min(12, ...))`）、`app/js/store.js:157-174`（`coerceSettings` 对 `eqCustom` 只做「补齐 + Number 有限性」，**不做范围收敛**，`NUM_RANGE` 里也没有 `eqCustom` 条目）
- 原因：`eqCustom` 是唯一没有范围收敛的数值数组项。用户拖动滑块时走 `setEQBands`（钳到 ±12），所以正常路径看起来没事；但 `_reapplyEQ()` 在「建图之后」「`load()` 切到本地曲目」时都会直接下发 `s.eqCustom` 原值。只要 localStorage 里出现过超范围值（手改、旧版本写入、或将来新增的写入点忘了钳），启动后第一次建图就把 ±99 dB 灌给 BiquadFilter。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h3.js`）：

```
settings.eqCustom = [99,-99,3,4,5]
_reapplyEQ() 下发增益: [ 99, -99, 3, 4, 5 ]     ← 未钳制
setEQBands([99,-99,3,4,5]) 下发: [ 12, -12, 3, 4, 5 ]  ← 钳制
```

  手工：`localStorage.setItem('ripple.state.v1', JSON.stringify({settings:{eq:'custom',eqCustom:[99,99,99,99,99]}}))` → 刷新 → 播一首本地歌 → 严重失真/爆音。
- 影响：极端增益导致爆音（BiquadFilter 不会抛错，所以没有日志、没有任何提示）；两个入口行为不一致，属「同一份数据两条下发路径」的经典漂移。
- 建议：把钳制收敛到唯一出口：

```js
// player.js
applyBandsToFilters(gains) {
  this.filters.forEach((f, i) => {
    const v = Math.max(-12, Math.min(12, Number(gains && gains[i]) || 0));
    try { f.gain.value = v; } catch (e) {}
  });
},
```

  `setEQBands` 里那段重复钳制可删（或保留也无害）；`store.js` 的 `eqCustom` 分支顺带收敛（`out5.push(Math.max(-12, Math.min(12, n)))`），让持久化层也不接受坏值。

### CORE-07 [medium] `NUM_RANGE` 的收敛区间与 UI 滑块 range 不一致：三处口径再次漂移（animSpeed / speed / lyricOffset）

- 位置：`app/js/store.js:85-102`（`NUM_RANGE`：`animSpeed [0.4, 2.5]`、`speed [0.5, 2]`、`lyricOffset [-10, 10]`）↔ `app/index.html:419`（animSpeed `min=0.5 max=1.6`）、`:556`（speed `min=0.75 max=1.5`）、`:464`（lyricOffset `min=-2 max=2`）↔ 播放面板同一批滑块 `app/js/app.js:2657/2676`（speed、lyricOffset 同 UI 值）
- 原因：本轮把 quality/playMode/eq 三处名单统一了，但「数值范围」这第三种「三处」没做同样核对：白名单允许 `animSpeed=2.5`，滑块最大只有 1.6；允许 `speed=2`，滑块最大 1.5。`syncSettingsUI()` 里 `el.value = s[k]` 会被浏览器**静默 clamp 到滑块上限**，用户看到的是 1.6× / 1.5×，而运行时的 `S().speed` 仍是 2 —— UI 撒谎；用户只要不做任何操作，这个不一致就一直存在（下一次拖动才写回）。
- 可复现：`localStorage` 里把 `settings.speed` 设成 `2`（或从早期版本升级，早期 `NUM_RANGE.speed` 已是 [0.5,2]）、`animSpeed` 设成 `2.5` → 刷新 → 设置页滑块停在 1.5× / 1.6×，但 `Player.setRate` 实际按 2× 播；点一下滑块（哪怕拖回同一位置）才会变成 1.5×。
- 影响：低概率但真实的「显示值与实际值不一致」；与 1.2.3 主题（同一份名单三处漂移）完全同构，说明这类核对没有做成机制。
- 建议：`NUM_RANGE` 直接由 UI 的 range 派生（或反过来，在 `syncSettingsUI` 里对超出滑块范围的值做一次显式写回），最小改法是把三对区间改成一致：

```js
animSpeed: [0.5, 1.6],
speed: [0.75, 1.5],
lyricOffset: [-2, 2],
```

  并在 `coerceSettings` 里对「被钳过的值」记一条日志（沿用 `MIGRATE` 那条 `Log.info` 的做法），这样升版本时能看到哪些设置被改过。

### CORE-08 [low] `netease.login()` / `loginCancel()` / `CALL_TIMEOUT.login` 是扫码改造后的死代码（grep 零调用）

- 位置：`app/js/netease.js:306-387`（`login(mode)`，含 180s 超时、`loginCancel()`、`status()` 自愈那一整套）、`:389-392`（`loginCancel`）、`:57`（`CALL_TIMEOUT.login: 45000`）；`app/js/app.js` 全目录 grep `Netease.login(` 零命中（登录统一走 `chooseLoginMode → startQrLogin`，`app.js:1446`）
- 原因：1.3.0 把三端登录统一成扫码（`app/js/app.js:1420-1620`），旧的内嵌 WebView 登录路径整段失去调用方，但函数、超时常量、`loginCancel` 全部保留。1.2.2 审查的 N-01（登录超时竞态）修的是这条已经不再被调用的路径 —— 换句话说上一轮那条 medium 修的是死代码。
- 影响：死代码混淆后来者（读代码会以为还有两条登录路径）；`CALL_TIMEOUT.login` 无消费方。
- 建议：删掉 `login/loginCancel` 与 `CALL_TIMEOUT.login`；若想保留「原生登录页」作为兜底，就在设置页给它一个真入口。顺带核对 Android 侧 `HttpBridge.login/loginClose/loginFinish` 与 `NeteaseClient` 的登录相关方法是否也已成死桥（属 Android 审查范围，建议与那边合并处理）。

### CORE-09 [low] 持久化死字段：`lastIndex` 与 `queueIndex` 只写不读

- 位置：`app/js/store.js:49`（`DEFAULTS.lastIndex`）、`:100`（`NUM_RANGE.lastIndex`）、`:240`（load 从进度小键读 `queueIndex` 塞进 settings）、`:263`（`saveProgress` 写 `queueIndex`）、`app/js/app.js:6779/6781`（`rememberProgress` 写）；读取侧：`app.js:1769-1776` 注释自认「全仓再没有任何地方读它」，`restoreLast`（`app.js:6805-6860`）已改用 `list.findIndex` / `savedQueue.indexOf`
- 原因：1.2.2 的 E-08 只删了「写入点」，字段定义、钳制规则、进度小键的读写都还在；`queueIndex` 同理 —— 1.2.2 的 E-23 整改后 `restoreLast` 不再用它，现在只剩 `rememberProgress` 每 12 秒写一次。
- 影响：每 12 秒多写两个无用字段（bytes 级，可忽略）；维护误导（读者会以为它是可信的下标来源）。
- 建议：删 `DEFAULTS.lastIndex`、`NUM_RANGE.lastIndex`、`Store.load` 里的 `queueIndex` 赋值、`saveProgress.queueIndex` 与 `rememberProgress` 里的两处写入。若想保留 `queueIndex` 做「诊断/调试」用途，就在注释里写明「只写不读，供日志排查」。

### CORE-10 [low] `state.imports` 仍是「只写不读」的清单，且每次 `save()` 全量序列化

- 位置：`app/js/store.js:232`（load）、`:249`（save 全量）、`:556`（`addFiles` 写）、`:612`（`clearLocal` 清空）；`app/js/app.js:4663-4668`（「从链接添加」写，已统一成 id 字符串形态）；全仓无任何读取 `imports` 内容的代码（曲库恢复实际走 `restoreLocal()`/IndexedDB）
- 原因：1.2.2 的 E-09 指出了「两种不相容形态 + 无消费方」，1.2.3 统一了形态（都写 id 字符串，读取侧按 `x.id` 兼容旧对象），但**没有给它真正的消费方**，清单本身仍然无人读。
- 影响：localStorage 白占空间（每导入一首多一条 id）且跟随每次设置变更全量序列化；读者会以为它是曲库恢复的来源。
- 建议：两选一 —— 删掉 `imports` 的全部读写；或让它成为 `restoreLocal()` 在 IndexedDB 失败（`_volatile`）时的降级清单，并在 `restoreLocal` 里显式消费它（这样它才有存在理由）。

### CORE-11 [low] `index.html` 的 `#npFrom` 初始文案仍是「示例曲库」：1.2.2 E-11 只清了 JS 三处，HTML 初始值漏改

- 位置：`app/index.html:678`（`<span id="npFrom">示例曲库</span>`）；对照 `app/js/app.js:2261-2268`（三处兜底文案已改成「—」，注释自认「示例曲库早就删了」）
- 原因：1.2.2 的 E-11 建议「三处文案改『—』或『未在播放』」，1.2.3 改了 JS 里的渲染分支与兜底，**HTML 里的初始文本没改**。首屏未播放时如果播放页在 `renderNP()` 之前被打开（或 `renderNP` 的 `!t` 早退分支 `app.js:2230-2234` 只改了 `npTitle/npArtist`，**不碰 `npFrom`**），这一格就停在「示例曲库」。
- 可复现：冷启动未播任何歌 → 立即点迷你播放器打开播放页（`renderNP()` 走 `!t` 早退，不写 `npFrom`）→ 「正在播放」下面显示「示例曲库」。
- 影响：一个已经被删除的概念仍在界面上（与 1.2.2 审查同款「文案残留」）。
- 建议：HTML 改成 `<span id="npFrom">—</span>`；并在 `renderNP()` 的 `!t` 早退分支里补 `$('#npFrom').textContent = '—';`，让空态三个字段一起被显式设置。

### CORE-12 [info] `Log.flush()` 零调用（死代码）；正常退出路径的 JS 侧 flush 不存在

- 位置：`app/js/log.js:86-91`（`flush()` 定义）；全仓 grep `.flush()` 在 `app/js/` 零命中（原生侧 `MainActivity.java:1692` 已有 `LogBridge.flush(this)`，1.2.2 的 C-10 已在 Java 侧修好）
- 原因：JS 侧的 `flush()` 是历史入口，Java/Rust 侧已改为退出时自己 flush，前端这个 API 没有消费方。
- 影响：仅死代码。
- 建议：删掉 `Log.flush()`，或保留并在 `app.js:5118-5119` 的 `pagehide`/`beforeunload` 里调一次（成本几乎为零，多一层保险）。

### CORE-13 [info] `netease.js:564` 用裸 `Log` 而全文件其余地方用 `g.Log`：风格不一致，且在 `log.js` 加载前会 ReferenceError

- 位置：`app/js/netease.js:564`（`Log.err('NCM', e, 'hotSearch');`）；同文件其它 8 处均为 `g.Log`（`:30`、`:249`、`:351`、`:384`、`:467` 等）
- 原因：`Log` 之所以能用是因为 `index.html:828` 先加载 `log.js` 把 `Log` 挂到 window；当前加载顺序下不会出错，但这是「靠加载顺序侥幸成立」的隐性依赖（1.2.2 审查里证伪过一条同类误报，说明这个文件里确实有 g.Log/Log 混用的传统）。
- 影响：若将来 `netease.js` 被更早加载（或改成模块），`hotSearch` 的 catch 会抛 ReferenceError 把真实错误盖掉。
- 建议：改成 `if (g.Log) g.Log.err('NCM', e, 'hotSearch');`。

### CORE-14 [info] `sw.js` 的 `activate` 会删除同源下所有非本版本 cache（未限定前缀）

- 位置：`app/sw.js:20-25`（`caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))`）
- 原因：`filter` 只排除当前版本名，没有 `k.startsWith('ripple-')` 前缀保护。Ripple 自己独占 origin（server.js 只托管 app/），当前无其它 SW 共存，所以没有可观测影响；但一旦同 origin 下出现第二个 SW（例如将来把文档站/演示页挂到同一 server.js），升级 Ripple 会把对方的 cache 一起清掉。
- 影响：纵深不足，暂无实际表现。
- 建议：`keys.filter((k) => k.startsWith('ripple-') && k !== CACHE)`。

### CORE-15 [low] `clearLocal` 保留的「在播 blob」永远不会被回收：`kept` 返回值无人消费（实测）

- 位置：`app/js/store.js:594-615`（`clearLocal`：命中在播曲目就 `kept.push(t.id); return;` 不 revoke，随后 `this.localTracks = []`）、`app/js/app.js:5051-5058`（唯一调用方 `await Store.clearLocal();` **不看返回值**）；全仓 grep `kept` 仅出现在 store.js 的注释/返回里
- 原因：1.2.2 的 E-05 用「不 revoke 在播那一条」修掉了「清空曲库打断播放」，但**收尾没做**：`localTracks` 与 `imports` 照常清空，被保留的那条 blob URL 从此没有任何持有者（曲目对象已不在 `localTracks` 里），`kept` 清单只是返回、注释里承诺的「切歌之后再回收」没有任何代码实现。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h9.js`）：

```
clearLocal 返回: {"revoked":["l2"],"kept":["l1"]}
已 revoke: [ 'blob:http://x/1' ] | localTracks: 0 | imports: 0
→ l1 的 blob:http://x/0 无人 revoke；Player.track._blob 仍持有 File 引用
```

  手工：导入两首本地歌 → 播第一首 → 设置里「清空已导入的音乐」→ 当前歌继续播（符合设计）→ 切到下一首 → 第一首的 blob 与 File 一直挂到进程结束；重复导入/清空多轮会累积。
- 影响：blob + 原始 File 常驻内存（整张专辑导入后单条可达几十 MB），直到 App 被杀；且确认框文案「会删除本机保存的音频文件」没说明「正在播放的那一首会继续留在内存里」。
- 建议：在调用方消费返回值做收尾，或让 store 自己记住待回收项：

```js
// store.js:614 之前
this._keptBlobs = this.localTracks.filter((t) => playingSrc && t.src === playingSrc);
// 新增一个可在切歌时调用的回收钩子
revokeKept() {
  (this._keptBlobs || []).forEach((t) => {
    try { if (t.src && /^blob:/.test(t.src)) URL.revokeObjectURL(t.src); } catch (e) {}
  });
  this._keptBlobs = [];
},
```

  `Player.on('track')`（`app.js:2009` 附近）里对「曲目已变」的情况调一次 `Store.revokeKept()`；同时把确认框文案补成「正在播放的那一首会在切歌后释放」。

### CORE-16 [low] `perf.js` 的自动降级结论无「观测窗口保护」：测量期间用户手动选了高画质，3 秒后 stale 结果仍会写回 `KEY_AUTO`（实测）

- 位置：`app/js/perf.js:140-178`（`measure`：开头 `if (mode() !== 'auto') return;` 只在**进入时**判一次）、`:166-168`（3 秒后 `if (fps < threshold && !autoLow())` 直接写 `KEY_AUTO='1'` 并 `apply()`）、`:118-126`（`set()` 在选 `high` 时清 `KEY_AUTO`）
- 原因：`measure()` 只在**启动后 2.5 秒**调起时检查一次 `mode()`。若用户在这 3 秒测量窗口内打开设置选了「高画质」，`set('high')` 会清掉 `KEY_AUTO`，但已在跑的测量循环 `done` 之后仍会按 `fps < 45` 判定，重新写回 `KEY_AUTO='1'` 并 `apply()` —— 此时 `mode()` 已是 `high`，`apply()` 里 `m === 'low' || (m === 'auto' && ...)` 为 false，所以**当次不会**变低配（用户赢了），但 `KEY_AUTO` 被这个「用户已否决的结论」污染了。用户之后再把档位切回「自动」，`apply()` 立刻看到 `autoLow()===true` → 未经任何新测量就永久降级，`why()` 还显示「实测帧率偏低（自动）」。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h8.js`）：

```
set(high) 后 KEY_AUTO = undefined  mode high  isLow false
（测量回调按等价逻辑写回）KEY_AUTO = 1
set(auto) 后 mode: auto  isLow: true   ← 未重新测量就立刻降级
why(): 实测帧率偏低（自动）
```

  手工步骤时序：启动 2.5s 后测量开始 → 3 秒窗口内进设置点「高画质」→ 待测量结束 → 再点「自动」→ 立刻变省电外观，且没有任何新的帧率实测。
- 影响：低频（要求 3 秒内完成设置操作）但结论是**永久且不可解释**的：用户看到的是「我刚选过高画质，为何切回自动就变丑了」。与 1.2.2 修过的「切后台被误判」是同一族问题（测量结论没有校验「判定前提是否还成立」）。
- 建议：写回前复核两个前提：

```js
// perf.js measure 的 done 分支
done = true;
/* 测量期间用户可能已手动改档：模式不再是 auto 或已有人写过结论，都作废这次结果 */
if (mode() !== 'auto') return;
var fps = frames / ((ts - start) / 1000);
if (fps < threshold && !autoLow()) { ... }
```

  另外 `set('high')` 之后应让在跑的测量自我作废（加一个 `measureEpoch` 计数器，`set()` 自增，`measure` 记下启动时的值并在 `done` 时比对）。

### CORE-17 [medium] `duration()` 恒优先 `track.duration`：试听片段（30s）的进度条只走到 13%，拖动整段无效（实测）

- 位置：`app/js/player.js:432-435`（`duration(){ if (this.track && this.track.duration) return this.track.duration; ... }`）、`app/js/netease.js:401-423`（`mapSong` 用 `dt/1000` 取**完整**时长）、`:457-474`（`songUrl` 对 `freeTrialInfo` 只置 `trial:true`，不改时长）、`app/js/app.js:2174-2215`（`updateTimes` 用 `Player.duration()` 算百分比与总时长文本）
- 原因：会员受限曲目返回的是**30 秒试听片段**，媒体元素真实 `duration≈30s`，而曲目对象上的 `duration` 仍是网易云元数据里的整首时长（如 230s）。`duration()` 的设计是「优先用已知元数据，避免 `el.duration` 在 metadata 到达前为 NaN」，但它**无条件**优先，且没有任何地方在 `track.trial` 时改用元素时长 —— 于是界面上分母永远是 230。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h10.js`）：

```
track.duration = 230   元素真实 duration = 30
Player.duration() = 230  ← 进度条与 seek 上限用的是它
播到 30s 元素 ended，进度显示 30/230 = 13.0%
seek(120) 目标 = 120 （浏览器钳到媒体末端 30s → 立刻 ended）
```

  手工：登录非会员账号 → 播一首 VIP 曲目（返回 trial）→ 进度条走到 13% 就「播完」自动下一首；把进度条拖到中间 → 松手立刻跳下一首。
- 影响：所有试听曲目的进度显示与拖动都是坏的，且「13% 就切歌」看起来像播放器 bug（代码注释 `app.js:1831-1834` 说「试听到 30 秒会自然停，用户看角标就知道原因」，但实际是进度条与总时长对不上，比「自然停」更难理解）。
- 建议：`duration()` 对 trial 曲目改用元素时长（元素 metadata 到了就以元素为准）：

```js
duration() {
  const elDur = (this.el && isFinite(this.el.duration) && this.el.duration > 0) ? this.el.duration : 0;
  /* 试听片段：元数据里的整首时长与实际媒体长度不符，必须以元素为准 */
  if (this.track && this.track.trial) return elDur || this.track.duration || 0;
  if (this.track && this.track.duration) {
    /* 元数据与元素时长差得多（>5s）时也以元素为准，避免同类错位 */
    if (elDur && Math.abs(elDur - this.track.duration) > 5) return elDur;
    return this.track.duration;
  }
  return elDur;
}
```

  并在 UI 上给试听曲目一个明确标识（如总时长后面加「试听」），而不是只靠 VIP 角标暗示。

### CORE-18 [low] `Netease.level()` 把档位上限硬编码成 `4`：与「音质只有一个名单来源」的注释相矛盾，加第 6 档必然失效（实测）

- 位置：`app/js/netease.js:178-180`（`level(i){ return LEVELS[Math.max(0, Math.min(4, i||0))] || 'exhigh'; }`）、`:10`（`LEVELS` 五档）；对照 `app/js/app.js:1930-1952`（`QUALITY_TIERS` 注释明确写「**唯一的名单来源** …… 新增一档时只改这里，别再散落出去」）
- 原因：`LEVELS` 的长度是 5，但 `level()` 里把上界写死 `4`，没有用 `LEVELS.length - 1`。本轮把 quality 三处名单统一后，`app.js` 的 `QUALITY_TIERS` 成了「新增一档只改这里」的承诺，但真正决定发给网易云 `level` 字符串的是 `netease.js` 这张独立的 `LEVELS` + 硬编码上界 —— 两处仍然是两份名单，只是当前值恰好一致。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h11.js`）：

```
现有 5 档：level(0..4) = standard,higher,exhigh,lossless,hires
level(5) = hires   ← 硬编码 Math.min(4,...) 把它夹回 4
加了第 6 档后 level(5) = hires  ← 期望 jymaster，实际仍 hires
```

- 影响：当前无用户可见错误（5 档与上限 4 恰好对得上）；但它使「新增一档只改 `QUALITY_TIERS`」这条约定失效 —— 将来加「超清母带/jymaster」时会出现「设置页能选、实际仍按 Hi-Res 请求」，且现象与 1.2.2 的 Hi-Res 回升问题一模一样，非常难查。
- 建议：

```js
level(i) {
  const n = Math.max(0, Math.min(LEVELS.length - 1, Number(i) || 0));
  return LEVELS[n] || 'exhigh';
},
```

  更彻底的做法是让 `app.js` 的 `QUALITY_TIERS[].level` 直接对应 `LEVELS` 的下标并在启动时断言两者等长（一行 `console.assert`/`Log.err` 即可），把「两份名单」的同步变成可检出的失败。

### CORE-19 [low] 1.2.3 的令牌扩容（3 槽 → 6 槽）没同步进 sw.js 与 server.js 的两处注释：注释仍说「只保留最近 3 个」

- 位置：`app/sw.js:40`（「服务端只保留最近 3 个（新 + 2 旧）」）、`server.js:143`（「3 个槽位不够用」）、`server.js:373`（「轮换窗口只有 3 个槽位」）↔ `server.js:184`（`const TOKEN_KEEP_PREV = 5`，即新 + 5 旧 = 6 槽）
- 原因：1.2.3 把 `TOKEN_KEEP_PREV` 从 2 提到 5（`server.js:177-185` 的注释写得很清楚「提到 5 之后，最多约 6 个设备 + 页面可以交替刷新」），但同文件里另外两处旧注释、以及 `sw.js` 里描述这套机制的那段注释都还停在「3 槽」。这三处都是**解释性注释**，正是维护者判断「令牌为什么会被挤掉」时的依据。
- 可复现：`grep -n "3 个" app/sw.js server.js` 与 `grep -n "TOKEN_KEEP_PREV" server.js` 对读即可。
- 影响：无运行时影响，但会把后来排查 401 的人引向错误的容量假设（以为第三台设备就会挤兑，实际是第六台起）。与 1.2.2 审查的 U-01/S-04（注释引用不存在的东西）同类。
- 建议：三处统一改成「新 + `TOKEN_KEEP_PREV` 个旧（当前 6 槽）」，或直接写「见 `TOKEN_KEEP_PREV`」避免再次随常量漂移。

### CORE-20 [medium] 每次切歌都 `Store.save()` 全量序列化（约 42 KB）：1.2.2 H-2 修了 `syncModeButtons`，但 `playAt` 这条同源路径漏了（实测量化）

- 位置：`app/js/player.js:715-718`（`playAt`：`g.Store.pushHistory(track); g.Store.save();`）、`app/js/store.js:244-252`（`save()` 全量序列化 settings + liked + history(200) + imports + onlineCache(60)）；对照 `app/js/app.js:3182-3192`（`syncModeButtons` 的 H-2 注释：「这里以前无条件 Store.save()，而它被 renderNP() 调用 —— 每切一次歌就把 history(200) + onlineCache(60) 全量序列化写盘一次，是切歌卡顿的固定来源。现在只在值真的变了时才存」）
- 原因：`playAt` 里的 `save()` 是为了把 `pushHistory` 的改动落盘，但它复用的是**全量** `save()`：一次写 42 KB 的 JSON 进 localStorage。而 1.2.2 的 H-2 已经把 `syncModeButtons` 里同一笔「切歌导致的 save」按「值变了才存」处理掉了 —— 也就是说 1.2.2 只关掉了切歌链上两个写入口中的一个，`playAt` 这个更**必然**发生的入口（每切一首必然走）留在原地。`pushHistory` 本身有 60 秒去重（`store.js:626-633`），多数切歌其实什么都没改。
- 实测（`/tmp/ripple-review-1.3.0/h14.js`，按 200 条 history + 60 条 onlineCache + 300 个 liked 的典型规模）：

```
单次 save() 序列化字节数: 43151 ≈ 42.1 KB
100 次 stringify 耗时: 36 ms → 单次约 0.36 ms
切歌调用链：Player.playAt → Store.pushHistory + Store.save()（player.js:717-718）
```

  stringify 只占 0.36 ms，但 `localStorage.setItem` 是**同步**写盘（WebView 里会走磁盘/LevelDB），42 KB 的量级在中低端机上单次几十毫秒，且发生在用户点「下一首」的那一帧。手动连点 10 首 = 10 次 42 KB 同步写。
- 影响：切歌/连点时的掉帧与主线程阻塞（正是 H-2 要治的那一类），且 1.2.2 的修复被理解成「已解决」，实际只解决了一半。
- 建议：`playAt` 里只在 `pushHistory` 真的插入时才保存，或改走小键：

```js
// player.js playAt
const added = g.Store.pushHistory(track);   // 让 pushHistory 返回是否新增
if (added) g.Store.save();
```

```js
// store.js pushHistory
pushHistory(track) {
  const h = this.state.history;
  const last = h[0];
  if (!last || last.id !== track.id || Date.now() - last.at > 60000) {
    h.unshift({...});
    if (h.length > 200) h.length = 200;
    return true;
  }
  return false;
},
```

  更彻底的方向与 `saveProgress` 一致：新增 `saveHistory()` 只写 `history` 一个键（`ripple.state.v1` 是整份，拆键需要迁移，成本偏高），最小可行修复是上面那句条件保存。

### CORE-21 [medium] 1.2.3 声称「主题 / 性能分段控件补齐 role」，实际只有 segline 与 qualitySeg 加了：themeSeg / perfSeg 的 `aria-checked` 落在无 role 的 `<button>` 上（git 证据）

- 位置：`app/index.html:402-404`（`#themeSeg`，三个 `data-theme` 按钮，**无 `role`、无 `aria-label`**）、`:429-431`（`#perfSeg`，三个 `data-perf` 按钮，同样无 role）；对照 `:279-280`（`#segline` 有 `role="tablist"` + 子项 `role="tab" aria-selected`）、`:522-523`（`#qualitySeg` 有 `role="radiogroup"` + 子项 `role="radio"`）；`app/js/app.js:1142-1167`（`syncSegAria` 对**所有**组都写 `aria-checked` 与 roving `tabindex`）、`:1178-1182`（`bindSegKeys` 把 `#themeSeg`/`#perfSeg` 都登记进键盘组）
- 原因：CHANGELOG 1.2.3「可访问性补齐」一节写的是「**曲库分组、主题、性能、音质**这些分段控件……现在有 `role="tablist"/"tab"/"radiogroup"` + `aria-selected`/`aria-checked`、roving tabindex」。`git diff 69ffb29..e3f1cd2 -- app/index.html | grep role=` 只出现 `segline`（tablist/tab）与 `qualitySeg`（radiogroup/radio）两处，`themeSeg`/`perfSeg` 一行都没加。于是 `syncSegAria` 会给这两组按钮设 `aria-checked="true|false"`，而它们的隐式角色是 `button` —— **`aria-checked` 不是 `button` 支持的属性**，读屏与校验器都会忽略/报错，比「只编码在 CSS 类里」更糟（半套 ARIA 会让审计工具报错、而用户仍然感知不到选中态）。
- 可复现：`git diff 69ffb29..e3f1cd2 -- app/index.html | grep -n 'role='`（只有两处新增）；`grep -n 'id="themeSeg"' -A2 app/index.html` 与 `grep -n 'id="qualitySeg"' -A2 app/index.html` 对照即可。运行期：DevTools 元素面板看 `#themeSeg button`，会看到 `aria-checked` 但 `role` 为空。
- 影响：主题/画面性能两组对读屏用户仍不可用（选中态不可感知），但验收时「aria 属性存在」看起来是对的 —— 与 1.2.2 审查里「假修复」同类。另：`#fadeSeg`（`:539-541`）连 `syncSegAria` 都没走（`app.js:4134` 只 `classList.toggle`），也没有登记进 `bindSegKeys`，键盘完全进不去，同样没被本轮 a11y 整改覆盖。
- 建议：补齐三处（themeSeg/perfSeg 加 `role="radiogroup"` + `aria-label`，子按钮加 `role="radio"`；fadeSeg 同法并领进 `bindSegKeys`）：

```html
<div class="segmini" id="themeSeg" role="radiogroup" aria-label="主题">
  <button type="button" data-theme="dark" role="radio" aria-checked="false">深</button>
  <button type="button" data-theme="light" role="radio" aria-checked="false">浅</button>
  <button type="button" data-theme="auto" role="radio" aria-checked="false">自动</button>
</div>
```

  `#perfSeg`、`#fadeSeg` 同法（`aria-label="画面性能"` / `"淡入淡出"`），并在 `app.js:1178-1182` 的 `groups` 里补 `{ sel:'#fadeSeg', key:'fade' }`（注意 `syncSegAria` 的 `dataKey` 分支要加 `fade`）。建议再加一条静态检查（CI 里 grep：凡 `class="segmini"` 必须带 `role`），这类「只改了一半的组」才拦得住。

### CORE-22 [low] `Store.save()` / `saveProgress()` 静默吞掉配额错误：localStorage 写满后所有设置永久不落盘，用户以为「保存了」（实测）

- 位置：`app/js/store.js:244-252`（`save()` 整段 `try { ... } catch (e) {}`）、`:257-266`（`saveProgress()` 同样空 catch）、`:288-297`（`Store.set` 只排队落盘、不感知失败）；对照手写日志的一贯做法（`store.js:184-187` 的 MIGRATE 迁移会 `Log.info`）
- 原因：`localStorage.setItem` 抛 `QuotaExceededError`（5~10 MB 上限，`history` 200 条 + `onlineCache` 60 条 + `liked` 可达数百条，长期使用会逼近）时，两个写入函数都把异常吞掉、不记日志、不通知 UI、也不重试。于是「内存里的 `S()` 已经改了、磁盘没改」这一状态可以持续整个会话。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h13.js`，把 `localStorage.setItem` 换成抛 `QuotaExceededError` 的桩）：

```
save() 抛错? false | 日志条数: 0 | 设置值仍为 0.5
set(volume,0.9) 后内存值: 0.9 （内存改了，磁盘没改）
```

  手工：在 DevTools 里塞满 localStorage（循环 `localStorage.setItem('x'+i, 'y'.repeat(100000))` 直到抛错）→ 改任意设置 → 界面正常变化、无任何提示 → 刷新页面 → 设置全部回到旧值。
- 影响：正是任务里关注的「重启丢设置」。相比「写坏了」，「写不进去且不说」更难排查：用户只看到「我设了它却变了回去」。而 `save()` 的注释（`:270-287`）大段讨论了「合并写盘」「rAF 在后台会被暂停」，说明这条链路被认真设计过，唯独失败路径是空的。
- 建议：至少做到「可观测 + 可行动」：

```js
save() {
  const s = this.state;
  try {
    localStorage.setItem(KEY, JSON.stringify({...}));
    this._saveFailed = false;
  } catch (e) {
    /* 配额满 / 隐私模式：内存态继续用，但必须让用户知道设置不会保存 */
    if (!this._saveFailed) {
      this._saveFailed = true;
      try { if (g.Log) g.Log.err('STORE', e, '设置写入 localStorage 失败（可能是存储配额已满）'); } catch (_) {}
      try { if (g.App && g.App.toast) g.App.toast('设置无法保存', '本机存储已满，清理浏览器数据后重试', 'warn'); } catch (_) {}
    }
  }
},
```

  `saveProgress` 同理（它是每 12 秒一次的静默写入，失败时更该留痕）。顺带可以在 `save()` 前做一次主动瘦身：`history` 从 200 降到 100、`onlineCache` 从 60 降到 30 后重试一次。

### CORE-23 [info] `load()` 从进度小键恢复 `lastQueue` 时不截断，与 `saveProgress` 写入时的 200 上限不对称（实测）

- 位置：`app/js/store.js:239`（`if (Array.isArray(prog.lastQueue)) this.state.settings.lastQueue = prog.lastQueue.filter(...)`，**无 slice**）↔ `:262`（`saveProgress` 写时 `slice(0, 200)`）
- 原因：写入侧限 200，读取侧只过滤类型。若进度键被手工/旧版本写进 500 条 id，`load()` 会全部收下；随后 `restoreLast` 的 `tracksFromIds(savedQueue)` 会对 500 个 id 逐个 `findTrack()`（每次 `Store.all().find`，`all()` 内部还要 `cached().filter` 重建一次数组）→ 冷启动 O(n·m) 的重复扫描。
- 可复现（node 实测，`/tmp/ripple-review-1.3.0/h7.js`）：`lastQueue` 写 500 条 → `load()` 后长度仍是 500。
- 影响：正常路径不受影响（写入侧已截断）；属「读写两侧口径不一致」的健壮性小洞，与本轮主题同族。
- 建议：`:239` 补 `.slice(0, 200)`，与 `saveProgress` 对齐。

## 枚举三处一致性核查表（键 × 白名单 store.js / 实现 / UI / MIGRATE）

| 键 | store.js ENUMS 白名单 | 实现侧（唯一来源） | UI 可选值 | MIGRATE | 结论 |
|---|---|---|---|---|---|
| quality | `:112` 5 档 standard/higher/exhigh/lossless/**hires** | `netease.js:10 LEVELS` 5 档；`app.js:1937 QUALITY_TIERS` 5 档带 level 序号 | `index.html:523` 5 个 `data-q`（含 higher/hires） | 无（无需） | ⚠️ 值域一致（1.2.2 E-01/E-03 真修复；node 实测五值存取往返全通），但 `netease.js:178` 的档位上限硬编码 4 → CORE-18 |
| playMode | `:131` 6 档 list/one/seq/rand/heart/roam | `app.js:3159 MODES` 6 档 | 播放页单按钮循环 6 档（`app.js:4771`） | 无 | ✅ 一致（1.2.2 E-02 真修复；node 实测 6 值往返全通）。旧值 `shuffle`（1.2.0~1.2.2 白名单里有过、但无任何写入点）会回落 `list` —— 实测 `DROP playMode=shuffle → list`；因为它从未被写入过，判为无需 MIGRATE |
| eq | `:121` 7 值 off/pop/rock/vocal/bass/night/custom | `player.js:8 EQ_PRESETS` 6 条曲线（custom 走 eqCustom，不在预设表里，符合设计）；`app.js:2988 EQ_PRESETS_UI` 6 个按钮 + 自带 custom 按钮 | 面板 7 个按钮（6 预设 + 自定义） | ✅ `:142 MIGRATE.eq` jazz/classical→off | ✅ 一致（node 实测 jazz/classical 迁移到 off、其余 7 值原样往返） |
| repeat | `:122` off/one/all | `player.js:733/741` 用 `repeat==='one'/'off'`；`app.js:3188` 由 playMode 派生 | 无直接 UI（由 playMode 按钮派生） | 无 | ✅ 一致 |
| theme | `:105` auto/dark/light | `app.js:applyTheme`；`index.html` 内联首帧脚本读同一键 | `index.html:403` 3 个 `data-theme` | 无 | ✅ 一致 |
| perf | ——（**不在 store.js**，走 `localStorage 'ripple.perf.v1'` = auto/high/low，`perf.js:22/71-76`） | `perf.js:82-90 apply()` 挂 `perf-low` + `data-perf`；`index.html:58-72` 有同值的内联首帧副本 | `index.html:430` 3 个 `data-perf` | 无 | ✅ 值域一致；但**两处实现副本**（`perf.js:39 PHYS_LOW=4500000` 与 `index.html:60` 同值）无机制保证同步，注释自己承认「改一处必须同步另一处」—— 属 info 级脆弱点（本轮未发现实际漂移，实测两侧都是 4500000 与同一套 cores/mem 判据） |
| view | —— | 无 | 无 | 无 | 无此键（任务里点名要查，实际不存在；`data-view` 全仓零命中） |
| lang | —— | 无 | 无 | 无 | 无此键（全仓零命中；界面纯中文，`docs/en/` 只是文档翻译） |
| fade | 数值 `:88` `[0,5]` | `index.html:539-541` 3 档 0 / 0.4 / 0.8 | 3 个 `data-fade` | 无 | ✅ 值域一致（float 比较用 `+b.dataset.fade === +s.fade`，安全） |
| speed | 数值 `:89` `[0.5,2]` | `player.js:397 setRate` 无钳制 | `index.html:556` 0.75~1.5 | 无 | ⚠️ **不一致** → CORE-07 |
| animSpeed | 数值 `:87` `[0.4,2.5]` | `app.js:364` `Math.max(0.4, Math.min(2.5, ...))` | `index.html:419` 0.5~1.6 | 无 | ⚠️ **不一致** → CORE-07 |
| lyricOffset | 数值 `:91` `[-10,10]` | `app.js:syncLyric` 直接用 | `index.html:464` -2~2 | 无 | ⚠️ **不一致** → CORE-07 |
| eqCustom | 数组，无范围收敛（`store.js:157-174`） | `player.js:264` 不钳 / `:281` 钳 ±12 | 面板 ±12 | 无 | ⚠️ **不一致** → CORE-06 |
| sleepMin | 数值 `:94` `[0,1440]` | 档位 `[0,15,30,60,90]`（两处 UI） | 设置页 + 播放面板循环 5 档 | 无 | ⚠️ 枚举与「任意分钟数」混用 → CORE-04 |

## 已检查且干净的方面

1. **1.2.2 E-01/E-02/E-03 是三处名单的真修复**：`store.js:112` 五档、`netease.js:10` 五档、`index.html:523` 五个按钮含 higher+hires；`store.js:131` 六档与 `app.js:3159 MODES` 六档对齐。node 桩实测五值/六值存取往返全部通过（`quality` 5/5、`playMode` 6/6 均 OK，只有非法值按设计回落）。
2. **1.2.2 SW-01 是真修复**（与 lead 已核实结论一致）：`sw.js:51` 对 `/ripple-token.js` 直接 return 不 `respondWith`；`:53-82` 代码类请求离线回 `504` 而不再回落 `index.html`（`isDoc` 分支单独保留 HTML 兜底）；`:84-102` 音频/图片同策略。`CACHE='ripple-130'` 已跟版本升级，`SHELL` 16 项全部真实存在（含本轮新增的 `js/qrcode.js`）。
3. **1.2.3 几处「说得比做得多」在核心层确实兑现了**：`personal_fm` 已走 `noDedupe`（`netease.js:597`，对应 1.2.2 E-07）；`__rippleNativeResult` 无主回调已加日志（`:29-32`，对应 N-01 的一半）；`_pickEl` 的 `remoteUrl` 判定已提到 `source==='online'` 之前（`player.js:142`，对应 1.2.2 E-15，git diff 确认是本轮新增）；`eqCustom` 短数组已补齐（`store.js:167-169`，node 实测 `[1,2] → [1,2,0,0,0]`，对应 E-13）。
4. **`store.js` 坏值收敛的基本盘是干净的**：node 实测 42 个 DEFAULTS 键的遍历、`typeof null === 'object'` 的坑（`:198`）已正确规避、数组项过滤非字符串、`eqCustom` 补齐、`MIGRATE` 迁移后仍校验白名单（`:180-188`）、`ENUMS` 未知键回落默认。`db()` 的 `_dbPromise` 共享、`onblocked`/`onabort` 三件套（`:311-341`、`:346-355`、`:360-367`、`:370-378`、`:386-396`）都齐。
5. **`player.js` 的三个 `<audio>` 事件守卫完整**：`timeupdate/loadedmetadata/ended/play/pause/error/waiting/stalled/playing/canplay` 十个回调全部有 `if (el !== this.el) return`（`:63-99`），1.2.2 审查点名的「同一文件两套写法」已统一。
6. **`_fadeTo` 的活目标曲线与切歌作废**（`:648-697`）：锁定发起时的元素、`el !== this.el` 时作废、每帧读 `_targetVol` 支持拖动中改音量 —— node 实测切歌后旧曲线不再写新元素音量。
7. **`_ensureGraph` 的半成功收尾**（`:211-238`）：`srcNode.connect(destination)` 回退 + `ctx.close()` + `_graphBroken` 永久标记，避免了「elB 永久无声 + 无限重建」的死循环（1.2.2 审查同一处）。
8. **`load()` 的地址前置校验**（`:463-470`）：先 `new URL()` 再改任何状态，非法地址只 emit `error` 不污染 `this.track`；`autoplay` 同时接受布尔与 `{autoplay}` 对象并归一化（`:448`）。
9. **播放链的所有权序号**：`App._restoreSeq` / `_restorePending` / `App._restoring` 三件套闭环（`app.js:1711-1732`、`6805-6992`）；sourcefail 的 600ms 跳歌守卫已带「序号 + 曲目 id」双校验（`app.js:2129-2140`），对应 1.2.2 E-04 真修复。
10. **`lrc.js` 的解析与合并**：`TAG.lastIndex = 0` 每行重置（`:11`）、同一时间戳重复行去重阈值收紧到 0.05s（`:46-48`）、`merge` 的最近邻 300ms 容差 + 行号兜底（`:59-94`）、`used` 集合防一译多配。63/63 测试里 38 条覆盖这一块，实测全通过。
11. **`log.js` 的环形缓冲**：`MAX=400`，`add` 单行裁、`err` 双行（message+stack）后 `while` 裁（`:57-65`）；原生桥存在时不重复打 console（`:45-47`）；`error`/`unhandledrejection` 全局兜底已注册。
12. **`perf.js` 的降级逻辑**：`PHYS_LOW=4500000` 与内联首帧脚本同值；「减少动效」已从低配判据里摘出（`:58-66`）；`measure()` 只在 `auto` 档改结论、逐帧跳过不可见时段、完成后写 `KEY_AUTO` 并 toast 告知（`:140-178`）。
13. **跨端常量口径**：`song_url` 的 `level` 默认值三端一致（`server.js:639`、`NeteaseClient.java:324`、`netease.rs:345` 都是 `exhigh`）；`playlist` 的 `n=300` 三端一致；`comment_add` 的 140 字与 id 数字校验三端一致（`server.js:699-704`、`netease.rs:458-466`）。
14. **`server.js` 的静态缓存策略**（`:775-785`）：代码类 `no-cache` + ETag、资源类 `max-age=86400`、`.html` 附 `Last-Modified` —— 与 `sw.js` 的网络优先策略方向一致，「缓存导致旧版页面」的场景已被两侧同时覆盖。
15. **`tests/run.sh` 与测试体量**：实测 63/63 通过（lrc 38 + server-security 25），两种 `--test` 调用方式（目录 vs 文件列表）的坑已在脚本注释里记录并有 `find` 展开兜底。

## 未能验证的部分

1. **真实浏览器/PWA 下的元素行为**：本机无浏览器内核，`<audio>` 的「换 src 是否重置 currentTime」「同一元素重设相同 src 是否重新加载」等只能按规范推断。CORE-03 的结论基于代码路径（`el.src !== resolved` 为 false 时不重设）与桩环境实测；真实内核若在 `pause()` 后自动重置 `currentTime` 则不成立 —— **建议真机点一遍「A→B→A」确认**。
2. **803 的真实响应形状**：CORE-01 依赖「上游 `login/qrcode/client/login` 成功时返回 `code:803`」。代码里三处注释（`app.js:1433`、`NeteaseClient.java:305`、`netease.rs:256`）都这么写，但没有本机抓包证据（本机无登录态、无法走完扫码）。**若上游实际在成功时回 `200`，则本条应降级**；无论如何 `_callOnce` 的白名单与 `app.js` 的 803 分支自相矛盾是确定的。
3. **Tauri 桌面端实际加载哪些文件**：`sw.js` 在 Tauri（`http://tauri.localhost`）下是否注册、`bridge.js` 的 `RippleNative.platform` 如何影响 `Netease.mode`，属桌面端审查范围（task-1），本报告未展开。
4. **Android `PlaybackService` 与 `Player` 的 MediaSession 双写**：JS 侧 `navigator.mediaSession` 与原生 `MediaSession` 在 APK 里共存时的优先级，需要真机 + `adb shell dumpsys media_session` 才能确认，本机无 adb。
5. **CHANGELOG 声明的「用例 60 → 79」与实测 63 不一致**：`bash tests/run.sh` 实测 63（1.2.3 提交 `e3f1cd2` 与 HEAD 都是 63；1.2.2 时是 60 = 38+22，本轮实际只 +3）。这属于「文档与实现不符」但落在测试/文档审查范围，**建议 BLD 段复核时一并采信**（中英文 CHANGELOG 都写了 79）。本报告不重复计一条。
