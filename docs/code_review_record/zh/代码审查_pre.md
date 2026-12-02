# Ripple 涟漪 · 全量代码审查报告

**审查对象**：`仓库根目录`  
**审查时间**：2026-11-15  
**审查范围**：`app/`（PWA 前端 7 个 JS + 3 个 CSS + HTML）、`server.js`、`android/`（Java 外壳 8 个类 + Gradle + Manifest）、`app/sw.js`  
**代码规模**：前端 JS 约 2100 + 460 + 420 + 240 + 90 + 80 行；Java 约 1500 行；CSS 约 1100 行

---

## 0. 一句话结论

项目结构清晰、注释详尽、异常兜底做得好（大量 try/catch、崩溃取证、safeMode 降级），**没有发现会立刻白屏的致命语法错误**：所有 JS 文件通过 `node --check`；`app/` 与 `android/app/src/main/assets/www/` 的 29 个文件 MD5 **完全一致**（构建同步没问题）；HTML 里 175 个 id 与 JS 选择器全量比对无缺。

但存在 **4 个高危功能缺陷**（在线播放的 CORS 策略自相矛盾、搜索结果二次点击静默不播、音量淡入冲到 100%、设置项大面积空转）和 **1 个远程可触发的服务崩溃点**（`server.js` 未捕获的 URI 解析异常，一个畸形 URL 就能打挂整个 Node 进程）。另有大量「UI 上有、代码里没有」的假开关与死按钮。

**建议修复优先级**：P0 → P1 → P2 → P3。

---

## 1. P0 · 致命问题

### P0-1 `server.js:303` 未捕获的 URI 解析异常 → 整个服务进程崩溃

**位置**：`server.js` L303

```js
function serveStatic(req, res) {
  let p = decodeURIComponent(req.url.split('?')[0]);   // ← L303
  ...
```

**实测结果**（在本机实际启动 `node server.js 18098` 后发请求）：

```text
1) /%  -> {"code":"ERR","err":"socket hang up"}
   exited? 1
2) /index.html -> {"code":"ERR","err":"connect ECONNREFUSED 127.0.0.1:18098"}
--- stderr ---
server.js:303
  let p = decodeURIComponent(req.url.split('?')[0]);
          ^
URIError: URI malformed
    at decodeURIComponent (<anonymous>)
    at serveStatic (仓库根目录/server.js:303:11)
```

一个畸形 URL（`/%`、`/%zz`、`/%E0%A4%A`）就会让 **整个 Node 进程退出**，局域网内所有正在使用该服务的手机 / PWA 全部断连。这不是理论问题——**任何人一次 GET 就能打挂**，属于可远程触发的拒绝服务。

同样地，`server.js` L331 的 `new URL(req.url, 'http://localhost')` 对畸形请求目标会抛 `TypeError: Invalid URL`（已验证 `new URL('http://[')` 抛异常），同样没有 try/catch。

**修法**：

```js
let p;
try {
  p = decodeURIComponent(req.url.split('?')[0]);
} catch (e) {
  res.writeHead(400); return res.end('bad request');
}
```

并在 `server.createServer` 的回调最外层包一层 try/catch（或加 `process.on('uncaughtException')`）。另外建议给 `/ncm/`、`/audio` 加请求体大小上限。

### P0-2 在线播放的 CORS 策略自相矛盾，可能导致「在线歌曲全部播不出」

**位置**：`app/js/player.js` L38-40、`app/js/netease.js` L266、`server.js` L288-300

三处代码互相打架：

1. `player.js` L39 给 **两个** audio 元素都设了 `crossOrigin = 'anonymous'`：

   ```js
   el.preload = 'auto';
   el.crossOrigin = 'anonymous';
   ```

   而 `elA` 专门用于在线流（`_pickEl`：online→elA，local→elB）。**一旦设置 `crossOrigin`，媒体元素加载就受 CORS 约束**，服务端必须返回 `Access-Control-Allow-Origin`，否则加载直接失败。网易云音频 CDN（`m*.music.126.net`）通常**不返回 ACAO 头**。

2. `netease.js` L266 把地址直接改写成 https 后交给 `<audio>`：

   ```js
   url: String(d.url).replace(/^http:/, 'https:'),
   ```

   **没有走任何代理**。

3. `server.js` 的 `proxyAudio`（L288）**专门设置了** `Access-Control-Allow-Origin: '*'` 和 Range 透传——这正是为解决 CORS 设计的。但前端 **grep 全项目从未调用过 `/audio?u=...`**（唯一命中在 `server.js` 自己）。

也就是说：**写好了 CORS 代理，却没接上；同时给在线流加了 `crossOrigin='anonymous'`，把 CORS 变成了硬性要求。**

两种可能的现状（需真机验证）：

- 若网易云 CDN 不返回 ACAO → **所有在线歌曲加载失败**，表现为点歌后一直「正在解析音源…」然后「这首歌放不了」。
- 若确实能播 → 说明 CDN 返回了 ACAO，此时 `crossOrigin` 是多余的，但**换成任何非 CDN 的直链来源都会立刻失败**（见 P2-13）。

**修法（二选一）**：

- **A. 在线流走已有代理**：`netease.js` 把 url 换成 `` `${Netease.base}/audio?u=${encodeURIComponent(url)}` ``，代理已带 ACAO 与 Range，可正常拖动。
- **B. 保持直连**：删掉 `player.js` L39 的 `crossOrigin='anonymous'`（CORS 只影响 WebAudio/canvas 读取，不影响普通播放），本地元素 elB 单独保留以便做 EQ 取样。

> 附带问题：`app/js/app.js` L235 的 `img.crossOrigin = 'anonymous'`（封面取色）同理——网易云封面图多数不带 CORS 头，canvas 会被污染，`getImageData` 抛 SecurityError → `paletteFor` 永远走 `hashHue` 兜底分支。**「封面动态取色」这个功能对在线歌曲实际上从未真正取过色。**

### P0-3 搜索结果里的同一首歌，第二次点击会「解析成功但永远不播」

**这是本项目最隐蔽、最影响体验的逻辑缺陷。**

**复现步骤**：

1. 搜索「周杰伦」→ 点任意一首 → 正常播放 ✅（此时 `rememberOnline()` 已把它写进 `onlineCache`）
2. 再次搜索同一个关键词 → 点 **同一首** → 提示「正在解析音源…」，然后 **没有任何反应：既不播，也不报错** ❌

**根因链**（全部在 `app/js/app.js`）：

| 步骤 | 代码 | 行为 |
|---|---|---|
| 1 | `findTrack(id)` L1698 | 查找顺序 `Store.byId()` → `onlineResults` → `_dailyCache` → …。而 `Store.byId` 内部是 `this.all().find(...) || this.cached().find(...)`，`cached()` 就是 `onlineCache`。**⇒ 第二次点击时 findTrack 返回的是 onlineCache 里的对象（记为 trackA），而不是搜索结果数组里的对象（trackB）** |
| 2 | `playTrack(track, ctx)` L598 | `ctx = App.onlineResults`（L1435），`i = list.findIndex(...)` 按 **id** 匹配 → `i` 指向 **trackB** |
| 3 | `playOnline(trackA, list, i)` L618 | 解析成功后执行 `track.src = got.url`（L632）——**src 挂在 trackA 上，trackB.src 仍是 undefined** |
| 4 | `Player.playAt(list, i)` L645 | `list[i]` 是 **trackB**，`src` 为空 → `_needsResolve` 为真 → 转交 `RippleApp.play(trackB, list)` |
| 5 | `playTrack(trackB, list)` L598 | 命中 L606 守卫：`if (_resolvingId === track.id && !track.src) return;`——`_resolvingId` 正是本轮 playTrack 设的同一个 id，且 trackB.src 仍为空 → **静默 return** |

**结果**：URL 解析成功了、toast 也消失了，但 **队列里的 trackB 永远没有 src，`Player.load` 从未执行，播放器停在上一首**。

同源路径也会中招：首页推荐轮播（`#carousel`，ctx = `App._dailyCache`）走的是同一套逻辑，凡是「findTrack 命中 onlineCache 而 ctx 指向另一个数组」的场景都会复现。

**修法**（推荐第 1 个）：

1. **统一对象身份**——`playOnline` 解析成功后把 src 同步写回 ctx 里同 id 的那个对象：

   ```js
   track.src = got.url;
   const twin = (list || []).find(x => x && x.id === track.id);
   if (twin && twin !== track) twin.src = track.src;   // ← 关键
   ```

2. 或在 `playTrack` 里当 `list[i] !== track` 时直接 `list[i] = track`（把 ctx 里的对象替换成同一引用）。

3. 或把 `findTrack` 的查找顺序改成 `onlineResults` / `_dailyCache` 优先于 `onlineCache`。

### P0-4 版本号四处不一致，且 Gradle 构建产物版本码低于手工脚本

| 位置 | 值 |
|---|---|
| `android/app/build.gradle` L13-14 | `versionCode 12` / `versionName '1.3.3'` |
| `android/build-apk.sh` | `--version-code 13` / `--version-name 1.3.4` |
| `CrashLog.java` L99 | `version: 1.3.4 (13)` |
| `RippleApp.java` L25 | `version=1.3.4(13)` |
| `app/js/app.js` L1960（关于弹窗） | `版本 1.1.0 · build 260` |
| `app/index.html` L398（`#aboutVer`） | `1.1.0 · build 260` |
| `MainActivity.java` L246（User-Agent） | `RippleApp/1.1.1` |

**后果**：

- 用户在「我的 → 关于」看到的版本号（1.1.0）是错的，和实际 APK（1.3.4）差了两个小版本。
- **Gradle 路径构建出的 APK versionCode=12 < 手工脚本的 13** → 覆盖安装会报 `INSTALL_FAILED_VERSION_DOWNGRADE`，用户装不上去。README 与 BUILD-ANDROID.md 都把两条路径并列描述为等价，这是真实的发布事故。
- `#aboutVer` 这个 DOM id 在 JS 里**从未被赋值**（grep 无命中），写死在 HTML 里，改版本要同时改两处。

**修法**：版本号收敛到单一来源（`gradle.properties` 或 `version.txt`），构建脚本与网页版本号都从它读取；`#aboutVer` 改由原生桥 `version()` 注入。

---

## 2. P1 · 严重问题（功能不成立 / 明显违背 UI 承诺）

### P1-1 音量淡入的目标是 1.0（100%），不是用户设定值

`app/js/player.js` L166：

```js
this._fadeTo(s.fade ? 1 : targetVol, s.fade);
```

`targetVol`（= `this._targetVol`，来自设置里的 `volume: 0.85`）在**开启淡入时完全没被用到**。每次播放都把音量从 0 拉到 **100%**，且再也不会回落。

- 用户把音量设成 0.3 → 播放时依然全音量。
- 淡出暂停后 `el.volume = 0`，下次播放又冲到 1.0 → 听感「忽大忽小」。
- `_playMuted()`（L209）用的是正确的 `want = _targetVol` → **静音起播恢复后停在 0.85，正常起播停在 1.0**，同一首歌两种音量。

**修法**：`this._fadeTo(targetVol, s.fade);`（若想要「淡入时轻微上冲」的听感，应在淡入完成后回落到 targetVol）。

### P1-2 完全没有音量调节入口

`store.js` DEFAULTS 有 `volume: 0.85`，`app.js` L32 会 `Player.setVolume(S().volume)`，但 `index.html` 里所有 `data-set` 开关是：

```text
dynamicColor, glassBlur, animSpeed, compactList, gapless, normalize,
speed, showLyric, showTrans, lyricSize, lyricOffset, mediaSession, notifyQuiet
```

**没有 volume**，也没有任何 UI 能调音量。在 WebView 里 HTML5 audio 的音量也不跟随系统音量键（除非走 MediaSession 原生控件）。**用户实际上无法控制音量**——与 P1-1 叠加后音量彻底失控。

### P1-3 四个设置开关是「空转」的假功能

| 开关 | HTML 上的说明 | 实际实现 |
|---|---|---|
| `gapless`（无缝播放） | 「预加载下一首，曲间零间隔」 | **完全没有预加载逻辑**。`player.js` 只有 `el.preload='auto'`，没有任何 next-track 预取代码 |
| `normalize`（音量归一化） | 「不同来源音量拉平」 | **没有任何实现**。`player.js` 建了 `gainNode`（L77），但 **`gainNode.gain` 从未被赋值**（grep `gainNode` 只有 4 处，全是创建/连接） |
| `notifyQuiet`（通知不打断播放） | 「横幅只提示，不暂停、不压低音量」 | **没有实现**。`HttpBridge.notify()`（L155）永远用 `IMPORTANCE_LOW` + `setSound(null)`，与开关无关 |
| `apiBase`（网易云接口地址） | README 明确教用户「我的 → 网易云接口地址」 | **UI 里根本没有这一行**，用户改不了。`app.js` L35 读了它，但改不了 |

grep 验证：`gapless` / `normalize` / `notifyQuiet` 在 `app.js` 与 `player.js` 中命中数 **均为 0**（只出现在 `store.js` DEFAULTS 和 `index.html`）。

**这四个开关点下去没有任何可观察效果**，是最伤用户信任的一类问题（用户会以为 App 坏了）。

### P1-4 「歌词字号」滑块对主播放页无效

- `app.js` L159 设置 `--lyric-size`，但 **CSS 里没有任何一处 `var(--lyric-size)`**（grep：css 0 处）。
- `.np-lyric .ln`（三行常驻歌词）字号写死在 `base.css` L291-295（13px / 15.5px）。
- `app.js` L832 只对 **展开后**的 `.lyric .ln` 用 JS 直接设 `style.fontSize`。

**结果**：用户在设置里拖「歌词字号」，进播放页看三行歌词——**完全没变化**；只有点开完整歌词才生效。

### P1-5 「动画速度」滑块几乎无效

`applyVars()`（L154-160）算了 `--anim` 和 `--dur = 0.42/animSpeed`，但：

- `var(--anim)` 在 CSS 中 **0 处引用**；
- `var(--dur)` 只有 **3 处**（body 背景过渡、body 颜色过渡、.np 容器背景）；
- 其余上百条规则写死了 `.2s` / `.3s` / `.42s` / `.38s`。

拖到 1.6× 时只有背景色过渡会变快，**所有转场、弹窗、页面切换速度都不变**。

### P1-6 「在线」筛选永远返回 0 首，在线内容进不了曲库

`app.js` L406-412：

```js
function libFiltered() {
  let list = Store.all();               // ← 只有 localTracks（DEMO 已清空）
  if (App.filter === 'local') list = list.filter(t => t.source === 'local');
  else if (App.filter === 'lossless') ...
  else if (App.filter === 'online') list = list.filter(t => t.source === 'online');  // ← 永远空
}
```

`Store.all()` = `DEMO.concat(localTracks)`，而 `DEMO = []`（`store.js` L43，1.2.4 起移除示例曲）。**在线曲目根本不在 `Store.all()` 里**，所以曲库页的「在线」chip 点了永远是「0 首」。

同一根因还导致：

- 曲库页在没有本地文件时永远是空列表（显示「这里还没有音乐」），**在线内容完全进不了曲库**；
- `#recList`（搜索页「试试这些」，L452）用 `Store.all().slice(0,4)` → 永远空；
- `openNP()` L956-958：`const all = Store.all(); if (all.length) playTrack(all[0], all);` → 无本地文件时打开播放页 **静默无反应**；
- `renderQueue()` L885：队列为空时回退到 `Store.all()` → 「播放列表」sheet 打开是 **空列表且没有空状态提示**。

### P1-7 「已听分钟」统计永远是 0

`Store.addPlayed(sec)`（`store.js` L220）在全项目 **从未被调用**（grep：只在 store.js 出现 1 次定义）。`#statSongs`（`app.js` L485）读 `Store.state.playedSec / 60` → 永远是 0。

### P1-8 `/ncm/` 接口无鉴权 + CORS `*` → 局域网内任意网页可盗用你的网易云登录态

`server.js` L335-355：`/ncm/<cmd>` 接受任意 POST，返回头带 `Access-Control-Allow-Origin: '*'`（L347），**没有任何 token / origin 校验**，内部使用 `.ripple-cookie` 里的 `MUSIC_U` 登录态。

**后果**：同一 Wi-Fi 下任何人打开一个网页，`fetch('http://<你的IP>:8080/ncm/likelist', {method:'POST'})` 就能用 **你的账号** 拉取我喜欢列表、调用 `like` 改你收藏、甚至 `logout` 把你踢下线。

**另**：`.ripple-cookie` 明文存放登录态（当前文件里已有真实 `NMTID=...`），虽然已在 `.gitignore` 里，但整个目录被拷贝/上传就会泄露。建议：文件权限 `0600` + 默认只监听 `127.0.0.1` + 加随机 token。

### P1-9 `/audio?u=` 代理构成 SSRF

`server.js` L358-370 只校验协议是 http/https，不校验目标主机。局域网内可请求 `http://192.168.x.x/admin` 之类的内网地址并把响应读回来。修法：加目标主机白名单（只允许 `*.music.126.net` / `*.music.163.com`），或只允许已解析出的网易云域名。

---

## 3. P2 · 中等问题

### P2-1 导入本地音乐是串行探测，大批量导入极慢

`store.js` L163：`const dur = await this._probe(f);` —— for 循环里逐个 `await`，而 `_probe`（L188-194）在无法解析元数据时要 **等满 4 秒超时**。

**导入 20 个格式不被识别的文件 = 80 秒**（期间界面只有「正在导入…」toast，无进度条）。应改为 `Promise.all` 并发，或把超时降到 1.5s。

### P2-2 自动播放失败时提示不足

`player.js` L171-181：catch 里若不是 `NotAllowedError`，会 `_emit('sourcefail')` 并 return，此时 `playing = false`。`app.js` L721 的 handler 会弹 toast，所以主路径还行；但 **`restoreLast()` 路径下的失败只有日志，用户看不到任何提示**。

### P2-3 `_skipCount` 阈值形同虚设

`app.js` L733-734：`Player.on('state', (p) => { if (p) App._skipCount = 0; });`。只要某首歌**短暂**播放成功（哪怕 0.1 秒），计数就清零 → 遇到一批坏音源时会无限循环「跳过 → 提示 → 跳过」。

### P2-4 手势与歌词滚动冲突

`app.js` L1842-1872：`#np` 上绑了 touchstart/move/end，`dy > 8 && fromTop` 就整页下移。`fromTop` 判定是 `t.clientY < 220`（L1845），**展开歌词后歌词列表正好落在屏幕上部**，用户在歌词里上下滚动会把整个播放页一起拖下来。应加判断：触摸目标在 `.lyric`（可滚动容器）内时不触发下拉关闭。

### P2-5 注释 / 文档与实现大面积不符

| 文档说法 | 实际 |
|---|---|
| README「无缝播放（预加载下一首）」 | 无实现（见 P1-3） |
| README「音量归一化」 | 无实现 |
| README「睡眠定时 15/30/60/90 分钟」 | `cycleSetting('#sleepVal','sleepMin',[0,15,30,60])`（`app.js` L1641）—— **没有 90 分钟** |
| README「歌词字号 11–20px」 | HTML 滑块 `min=11 max=19`（`index.html` L305） |
| README「歌词偏移 ±3s」 | HTML 滑块 `min=-2 max=2`（L310） |
| README「我的 → 网易云接口地址」 | 该 UI 不存在 |
| README「内置 6 首示例曲」 | `DEMO = []`，示例曲已移除；但 `app/assets/audio/*.mp3`（6 个约 5.4 MB）与 6 张 SVG 封面**仍打进 APK**，且只被 `sw.js` 预缓存、代码从不引用 → **白占约 5.4 MB 体积** |
| README「浏览器里受同源策略限制…填代理地址」 | `Netease.mode` 在 http(s) 下直接返回 `'proxy'`（`netease.js` L92），同源即可，文档已过期 |
| `manifest.webmanifest` description | 仍写「三套布局」，实际只有一套 |
| BUILD-ANDROID.md「APK 里到底装了什么」 | 未提 `RippleApp`/`CrashLog`/`LogBridge`/`NeteaseClient`/`Weapi`/`StrictModes` 共 6 个类，实际 dex 远不止「MainActivity + HttpBridge 约 12 KB」 |

### P2-6 过时的语法会打断老 WebView（minSdk 24 与实际要求矛盾）

项目宣称 **minSdk 24（Android 7.0）**，但前端用了：

- `app.js` L679：`?? 2`（空值合并，Chrome 80+）
- `store.js` L147：`?.`（可选链，Chrome 80+）

Android 7/8 设备的系统 WebView 若停留在 Chrome 74–79，**整个 app.js / store.js 解析失败 → 脚本全不执行 → 永久白屏**（连错误提示都没有）。

CSS 侧同样有版本门槛：

- `color-mix()`（`base.css` L222-226、L368、L833）→ Chrome **111+**（2023）
- `:has()`（`components.css` L104）→ Chrome **105+**（2022）
- `aspect-ratio`（`base.css` L158、L672）→ Chrome **88+**

在老 WebView 上，`color-mix` 失效会让 `.np-veil`（播放页遮罩）和 `.np-sheet::before`（面板底色）**完全透明** → 播放页变成一堆文字直接叠在背景图上。

**修法**：要么把 minSdk 提到 26+ 并在启动时检测 WebView 版本，要么加 babel 降级 + 准备 CSS fallback（例如给 `.np-veil` 补一条 `rgba(7,7,11,.7)` 兜底声明写在 `color-mix` 之前）。

### P2-7 `restoreLast()` 阻塞启动，且最多发 5 次网络请求

`app.js` L42：`await restoreLast();` 在 `boot()` 里被 **await**。而 `restoreLast` 内部（L2049）对在线歌曲做降级循环：

```js
for (let k = qualityLevel(); k >= 0; k--) {
  try { const got = await Netease.songUrl(t.neId, k); ... } catch (e) { ... }
}
```

**最多 5 次串行请求**，每次最长 22 秒（native 超时）。这期间 `registerSW()`、`setInterval`、`loadHomeOnline()` 全部推迟 → 启动后十几秒内界面不刷新、toast 不出现。

同样地，`playOnline`（L627-629）也是最多 5 次串行降级 → **用户连续点 10 首歌 = 50 次 `song_url` 请求**，极易触发网易云风控（返回 301 / 被限流）。建议降级最多试 2 档（exhigh→standard）。

### P2-8 登录页轮询不停止，且每次都发 4 个网络请求

`MainActivity.java` L611-624：`startLoginPoll` 每 900ms 调一次 `harvestLogin`，**直到 `loginLayer == null` 才停**。`harvestLogin`（L626）一旦读到新的 `MUSIC_U` 就起一个新线程跑 `netease.call("status")`，而 `status()` 内部会发 4 个 POST（account/get + vip/info/v2 + user/level + song/like/get）。

登录页开着不动 + cookie 被服务端反复刷新 → 反复起线程、反复发 4 个请求。应加「已尝试 N 次」上限和 `status` 调用的去抖。

另外 `status()` 里的 `song/like/get` 会拉 **全量喜欢列表**（可能几千首）——启动时、每次点「刷新资料」都拉一遍，浪费且慢。

### P2-9 safeMode 会静默改变界面与登录行为

`RippleApp.java` L30-35：

```java
int streak = sp.getInt(KEY_BOOT_STREAK, 0);
sp.edit().putInt(KEY_BOOT_STREAK, streak + 1).apply();
StrictModes.safeMode = streak >= 1;
```

一次「启动后 3 秒内退出/崩溃」→ 下次启动进入 safeMode → `MainActivity` L248-255 **跳过 `CookieManager.setAcceptCookie(true)` 与 `setAcceptThirdPartyCookies`**，同时关闭 edge-to-edge。

对用户来说：**界面外观突然变了（不再全屏铺边），且登录可能失效，但没有任何提示**，只能靠「连续成功启动 3 秒」自动恢复。建议 safeMode 时在界面上给一条明确横幅。

### P2-10 `MainActivity.onPause` 里调的是 `resumeTimers()`

`MainActivity.java` L764-771：

```java
protected void onPause() {
    super.onPause();
    try {
        if (web != null) web.resumeTimers();   // ← 后台反而在「恢复」计时器？
    } catch (Throwable ignored) {}
}
```

**`onPause` 里应该 `pauseTimers()` / `onPause()`**。现在切到后台时 WebView 计时器继续跑（`app.js` 的 `setInterval(1000)` 继续写 localStorage、`requestAnimationFrame` 继续跑），**后台持续耗电和写盘**。

`onResume`（L774-784）同样只有 `resumeTimers()` + `web.onResume()`，**全程没有 `web.onPause()`**。音频继续播可能是设计意图，但 JS 定时器不该继续。

### P2-11 启动即弹通知权限对话框

`MainActivity.java` L100：`askNotificationPermission();` 在 `onCreate` 末尾无条件调用。Android 13+ 首次启动即弹「允许通知」——**用户刚打开 App 还没做任何事就被拦一次**，且与「播放」无关。应延迟到用户第一次点「发送测试通知」时再申请。

另外没有实现 `onRequestPermissionsResult`，用户拒绝后 `#permHint` 仍显示「未授权」，也不会再次引导。

### P2-12 静态文件目录前缀校验不严谨

`server.js` L306：`if (!file.startsWith(ROOT))`，其中 `ROOT = '<项目>/app'`。`path.join` 会先解析 `..`，若同级出现 `app2/`、`app-backup/` 这类目录，`'/../app2/x'` 归一化后仍以 `.../app` 开头 → 误放行（当前仓库没有这种同级目录，属加固项）。规范写法是 `file === ROOT || file.startsWith(ROOT + path.sep)`。

### P2-13 本地导入的「从链接添加」会被静音（CORS 污染）

`app.js` L1463-1467：`source: 'local'`。而 `player.js` `_pickEl`：online→elA，其余→elB。**elB 被 `createMediaElementSource` 接进 WebAudio 图**（L76），而 WebAudio 读取跨域音频需要 CORS 头。

结果：**用户粘贴的跨域直链会被浏览器判定为污染源 → 输出静音 → 什么都没声音**（连报错都没有）。

README 里写「在线流走原生解码（避免 CORS 污染）」，但这条规则没有覆盖「用户自己加的链接」这条路径。

### P2-14 `HttpBridge.httpGet` 是阻塞式同步桥，且可请求任意 URL

`HttpBridge.java` L105：`@JavascriptInterface public String httpGet(String url)`——**同步**执行，网络最长阻塞 15–27 秒。`@JavascriptInterface` 的同步方法会**阻塞 WebView 的 JS 线程**，导致整个界面卡死。

目前前端没有调用它（grep 无引用），但它暴露在 JS 桥上等于留了一颗雷。建议：改用已存在的 `httpGetAsync`（L144），或直接删除。

同样，`HttpBridge.cookie()`（L93）把完整 cookie（含 `MUSIC_U`）暴露给任意 JS。若 WebView 里加载了外部页面，cookie 直接泄露。

---

## 4. P3 · 轻微问题 / 体验细节

| # | 问题 | 位置 |
|---|---|---|
| P3-1 | `toast` 图标表缺 `infinite` 和 `download` → 「漫游中」「已开始下载」两个 toast 的图标 fallback 成 `i-info`（SVG 里其实有 `i-infinite` / `i-download`） | `app.js` L1972-1976，调用处 L1081 / L1195 |
| P3-2 | `#npMore`（播放页右上「更多」按钮）**完全没有事件绑定**，点了没反应 | `index.html` L443 |
| P3-3 | `#segline`（曲库页「歌曲/专辑/艺人/下载」四个 tab）**没有事件绑定**，点了既不切换也不生效 | `index.html` L117-119 |
| P3-4 | 首页「排行榜 → 更多」（`data-act="toplist"`）**没有事件绑定** | `index.html` L106 |
| P3-5 | `#dailyMore` 有 handler，但 `data-act="daily"` 属性是冗余的 | `index.html` L102 |
| P3-6 | `rowHTML`/`gridHTML`/`qitem` 的 `data-id="${t.id}"` **未转义**。本地导入的 id = `'loc_' + 文件名`，文件名含引号会破坏 HTML 属性（注入） | `app.js` L290 / L303 / L889 |
| P3-7 | `Store.clearLocal()` 不 `URL.revokeObjectURL()`，音频 blob 内存泄漏 | `store.js` L196-201 |
| P3-8 | `Store.load()` 不校验 `saved.history`/`saved.liked` 是数组，localStorage 被写坏时 `h.slice` 抛错 → boot 失败 | `store.js` L52-60 |
| P3-9 | `Store.cached()` 每次调用都 map 一遍 60 条；`recent()` 又调 `byId()` → O(n·m) | `store.js` L137-145, L225-236 |
| P3-10 | 「恢复默认设置」（`#rowReset`）只重置 settings 数组，**没调用** `Player.setVolume/setEQ/setRate`、`syncModeButtons()`、`body.classList.toggle('compact')` → 恢复后均衡器/音量/速度/播放模式/列表密度与 UI **不一致** | `app.js` L1664-1671 |
| P3-11 | 「恢复默认设置」同时把 `lastTrackId`/`lastPosition` 清掉 → 恢复后不再续播上次位置 | `app.js` L1666 |
| P3-12 | 睡眠定时只在设置时启动一次，**切后台/被杀进程后失效**（WebView 的 setTimeout 后台被节流），App 重启也不恢复 | `player.js` L370-379 |
| P3-13 | `#qualitySeg` 切换后 `Player.track.src = null`，但**正在播放的 audio 元素 src 没变**，时长仍取旧的 `track.duration`，行为不一致 | `app.js` L1614 |
| P3-14 | 「缓冲进度」是假的：`p*100+18` 固定偏移，不是 `audio.buffered` | `app.js` L767 |
| P3-15 | `Player.duration()` 优先返回 `track.duration`；若为 0 则 `seek()` 会被钳到 0 | `player.js` L115-118, L233-238 |
| P3-16 | `toast()` 无数量上限，连续失败时会堆叠刷屏 | `app.js` L1977-1985 |
| P3-17 | 队列 sheet 与评论 sheet 可以同时打开（互相不调用对方的 close），会叠在一起 | `app.js` L896-904 / L1091-1098 |
| P3-18 | `Player.on('time')` 同时由 `timeupdate` 和 rAF 触发 → `updateTimes()` 每秒被调约 5 次，冗余 | `player.js` L40, L316-325 |
| P3-19 | `Log.add` 每次都 `console.log`，与原生日志双写，控制台噪音 | `log.js` L36-39 |
| P3-20 | `LogBridge.write()` 每次把最多 200 KB 全量重写；`CrashLog.step()` 每一步都全量重写 `Ripple-trace.txt` + 一次 MediaStore 写 → 启动阶段 10+ 次全量写盘 | `LogBridge.java` L96-140, `CrashLog.java` L45-56 |
| P3-21 | `showLog` 用已废弃的 `document.execCommand('copy')`，部分浏览器失效 | `app.js` L1946 |
| P3-22 | `LRC.merge` 用 `Math.round(t*10)`（100ms 精度）匹配翻译时间戳 → 原文与译文时间戳差 >50ms 时**整行翻译不显示** | `lrc.js` L34, L38 |
| P3-23 | 首页 hero 标题「深夜的低频，和一点失真的暖意」是硬编码，与当前时间无关（早上也显示「深夜」） | `app.js` L346 |
| P3-24 | `applyTheme` 用固定 `#07070B/#F1EEEA` 推状态栏，而 `refreshSystemBars` 用 `currentBarColor()`（accent 派生）→ 两个来源颜色不一致 | `app.js` L86-89 vs L111-131 |
| P3-25 | viewport 含 `maximum-scale=1,user-scalable=no` → 禁用双指缩放，影响低视力用户无障碍 | `index.html` L5 |
| P3-26 | `#dockMeta` 的 `dataset.id` 赋值后无人使用 | `app.js` L756 |
| P3-27 | `TITLES` 常量定义后从未使用 | `app.js` L1242 |
| P3-28 | `netease.js` 的 `prof()` 包装函数 catch 后原样 rethrow，等价于没包 | `netease.js` L401-407 |
| P3-29 | `App._likeIds` 从未被赋值 → `(App._likeIds || []).includes(t.neId)` 永远 false（死代码） | `app.js` L790 |
| P3-30 | `syncLikes()` 用**并集**合并网易云喜欢列表，本机手动取消的收藏不会被移除 | `app.js` L580-593 |
| P3-31 | `updateAccountCard` 里 `toast('已刷新', Netease.profile.nickname, 'check')`——`status()` 失败时 `Netease.profile` 为 `null` → **TypeError**（uncaught） | `app.js` L499 |
| P3-32 | `HttpBridge.logout()` 先 `clearCookie()` 再 `post("logout")`（此时 cookie 已空）→ **网易云服务端会话可能没被真正注销**，只是本地清了 | `HttpBridge.java` L98, `NeteaseClient.java` L172 |
| P3-33 | `Netease.proxyCall` **没有超时**（native 有 22s），浏览器模式下接口挂住时 UI 永远停在「搜索中…」 | `netease.js` L48-60 |
| P3-34 | `#plLoading`（歌单页曲目数右侧）HTML 里存在但**没有任何 JS 写入它** → 永远空白 | `index.html` L183 |
| P3-35 | `#rowSleep` 的 id 未被使用；`#aboutVer` 未被 JS 写入（见 P0-4） | `index.html` L281, L398 |
| P3-36 | `sw.js` 的 CACHE 常量 `'ripple-v7'` 不随代码更新递增；离线时会返回旧版 HTML/JS | `app/sw.js` L1 |
| P3-37 | `sw.js` 无 `message` 事件处理 SKIP_WAITING，新版本要等所有页面关闭才生效 | `app/sw.js` |
| P3-38 | CSS 死代码：`.np-full` / `.np.expanding` 整块、`[data-layout]` 6 条、`.gcard .pl`、`.scopebar`、`.cmt-wrap` | `base.css` L407-427；`layouts.css` L17-22 / L133-139；`components.css` L76-77 / L104-110 |
| P3-39 | `#listView` 在 `layouts.css` L147 被 `display:none`，但 `renderHome()` 仍渲染这 6 行 DOM → 无意义开销 | `app.js` L354 |
| P3-40 | `restoreLast()` 内部会再调一次 `renderAll()`（L2041），而 `boot()` 之前已调过一次 | `app.js` L41 / L2041 |
| P3-41 | `loginWeb` 在 `onDestroy` 里**没有 destroy** → WebView 泄漏 | `MainActivity.java` L786-797 |
| P3-42 | `loginWeb` 没有 `shouldOverrideUrlLoading`，登录页内点链接会跳走且用户找不到「返回」 | `MainActivity.java` L574-581 |
| P3-43 | `setAllowUniversalAccessFromFileURLs(true)` + `setAllowFileAccessFromFileURLs(true)` + `setAllowFileAccess(true)` 三个全开；file:// 页面因此可读任意本地文件、跨域 fetch 任意站点。配合 `addJavascriptInterface` 暴露的 `cookie()`/`httpGet()`，攻击面偏大，建议至少关掉 universal access | `MainActivity.java` L237-240 |
| P3-44 | `NeteaseClient.post` 里 `conn.getOutputStream()` 调用了两次（write 和 flush 各一次） | `NeteaseClient.java` L87-89 |
| P3-45 | `HttpBridge.httpGet` 的 `safe()` 会把中文错误信息里的引号替换掉，可能产生非法 JSON | `HttpBridge.java` L133-138 |
| P3-46 | `ncmPost`（server.js）在并发请求下对 `cookieJar` 无锁，多个响应同时 Set-Cookie 可能互相覆盖丢失 | `server.js` L120-140 |
| P3-47 | `server.js` 缺 `server.on('error')`，`EADDRINUSE` 会以未捕获异常形式打印 | `server.js` 末尾 |

---

## 5. 死代码 / 冗余清单（可安全删除）

| 位置 | 内容 | 说明 |
|---|---|---|
| `app/js/app.js` L1242 | `const TITLES = {...}` | 从未使用 |
| `app/js/app.js` L790 | `App._likeIds` | 从未赋值 |
| `app/js/app.js` L756 | `$('#dockMeta').dataset.id = t.id` | 无人读取 |
| `app/js/netease.js` L401-407 | `prof()` | catch 后原样 rethrow |
| `app/js/player.js` L77-90 | `gainNode` 创建后 `gain` 从未赋值 | 归一化未实现 |
| `app/js/store.js` L37-43, L238 | `DEMO = []` + `g.DEMO` + 注释块 | 兼容保留，可删 |
| `app/css/base.css` L407-427 | `.np-full` / `.expanding` | 旧版全屏歌词层，已废弃 |
| `app/css/layouts.css` L17-22 | `[data-layout]` 6 条 | JS 从不设置该属性 |
| `app/css/layouts.css` L133-139 | `.gcard .pl` | HTML 无此元素 |
| `app/css/components.css` L76-77 | `.scopebar` | 未使用 |
| `app/css/components.css` L104-110 | `.modal:has(.cmt-wrap)` / `.cmt-wrap` | 已改用 sheet 方案 |
| `app/assets/audio/*.mp3`（6 个，5.4 MB）+ `app/assets/covers/*.svg`（6 个） | 仅被 `sw.js` 预缓存 | 代码从不引用，**建议从包中移除以减小体积** |
| `server.js` L288-370 | `proxyAudio` / `/audio` | 前端从不调用（P0-2 的修复正好需要它） |

---

## 6. 建议的修复顺序

**第一批（半天，收益最大）**

1. `server.js` L303 / L331 加 try-catch —— 消除远程可触发的进程崩溃（P0-1）
2. `player.js` L166 改成 `this._fadeTo(targetVol, s.fade)`（P1-1）
3. `playOnline` 里把 src 同步写回 ctx 中的同 id 对象（P0-3）
4. 明确在线流走不走 `/audio` 代理，并据此决定 `crossOrigin`（P0-2）
5. 版本号收敛到单一来源，同步 `#aboutVer`（P0-4）

**第二批（1 天）**

6. 隐藏或实现 4 个空转开关：`gapless` / `normalize` / `notifyQuiet` / `apiBase`（P1-3）
7. 歌词字号接到 `.np-lyric .ln`；动画速度接到主要转场（P1-4、P1-5）
8. 把在线曲目真正并入库（`Store.all()` 合并 `onlineCache`），修好「在线」筛选、空曲库、空队列（P1-6）
9. 加一个音量滑块（P1-2）
10. `addPlayed` 接入播放计时（P1-7）

**第三批（体验打磨）**

11. 给 `#npMore` / `#segline` / `data-act="toplist"` 绑定功能或移除（P3-2 ~ P3-4）
12. 修 `#rowReset` 的副作用同步（P3-10）
13. `onPause` 改 `pauseTimers()`；通知权限延后申请（P2-10、P2-11）
14. 导入并发化 + 缩短探测超时（P2-1）
15. `server.js` 加 token 鉴权、限目标域名、限请求体（P1-8、P1-9）
16. 清理死代码与 5.4 MB 无用资源

---

## 7. 复核方法说明

- **语法检查**：`node --check` 全部 8 个 JS 文件通过（app.js / player.js / netease.js / store.js / lrc.js / log.js / sw.js / server.js）。
- **选择器核对**：把 `app/js/app.js` 里所有 `$()` / `$$()` 选择器与 `index.html` 的 175 个 id 全量比对，**仅 `#btnReload` / `#btnLogout` 未出现在静态 HTML 中**——它们由 `updateAccountCard()` 动态注入，**不是缺陷**。
- **静态资源一致性**：`app/` 与 `android/app/src/main/assets/www/` 的 29 个文件 MD5 **全部一致**（构建同步链路正常）。
- **服务端行为**：**实际启动 `node server.js`** 并用 HTTP 客户端验证了三条路径 —— 正常请求 200、`/../server.js` → 403、畸形 URL `/%` → **进程崩溃（exit 1）**。
- **特征检索**：对 `gapless` / `normalize` / `notifyQuiet` / `addPlayed` / `_likeIds` / `gainNode` / `--lyric-size` / `var(--anim)` / `/audio` / `toast` 图标表等做全项目交叉 grep，逐条人工确认。
- **前端新语法门槛**：逐一核对 `??`、`?.`、`:has()`、`color-mix()`、`aspect-ratio` 与 minSdk 24 的兼容性。
