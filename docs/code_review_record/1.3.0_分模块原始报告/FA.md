# app.js 前半（1-3200）审查结果

- **审查对象**：`/sdcard/DSHBox/ripple`（git `4ef66f3`，1.3.0）
- **审查范围**：`app/js/app.js` 1-3200 行全文逐行（分 5 段读完），交叉 `app/index.html`（841 行）、`app/js/store.js`（657 行）、`app/js/netease.js`（665 行）、`app/js/player.js`、`app/css/{base,components}.css`
- **手段**：逐行阅读；`node` 加载真实 `netease.js` + 打桩原生桥复现；`node` 模拟事件序列与分支；脚本比对 HTML 220 个静态 id 与 JS 引用、四份枚举名单；`node --check`；`bash tests/run.sh`（63/63 通过）；全仓 grep 双向确认动态消费点（避免「零调用」误报）
- **自我证伪**：初稿 12 条，其中 **2 条经复核撤回**（详见文末「已证伪」），最终 **10 条**。

## 摘要

共 **10 条**（blocker 1 / high 2 / medium 4 / low 2 / info 1）。

最严重 3 条：

1. **FA-01 [blocker]** 扫码登录的成功码 `803` 不在 `netease.js` 的放行白名单里 → 扫完确认后必然抛 `Error('授权登陆成功')`，被 `poll()` 当成网络抖动无限重试到 180s 超时，**三端扫码登录 100% 不可用；而 cookie 其实已写入（界面撒谎）**。已用真实 `netease.js` 实测复现。
2. **FA-02 [high]** 推荐歌单/排行榜失败一次后 `_recPlCache/_topCache` 被写成 `[]`（truthy），`if (!cache)` 永久短路**不再重试**；兜底文案却写「下拉重试」，而全仓没有任何下拉刷新实现 —— 未登录用户完全没有恢复入口。
3. **FA-03 [high]** 每日推荐返回空数组时 `if (songs.length)` 整支跳过，首屏骨架的 `sk-card` **永久留在页面上**（真正的空列表分支 `renderCarousel([], '暂无推荐')` 只在抛异常时才走）。

---

## 发现

### FA-01 [blocker] 扫码登录成功码 803 不在放行白名单：扫完确认后必抛错，登录流程 100% 不通（实测）

- 位置：`app/js/netease.js:256`（`codeOk` 白名单）、`app/js/app.js:1577-1585`（`code === 803` 成功分支）、`app/js/app.js:1554-1561`（poll 的 catch 把异常当网络抖动重试）、`CHANGELOG.md:117`（宣称「状态机覆盖 801/802/803/800」）
- 原因：`_callOnce()` 在返回前对所有非白名单 code 一律抛错，白名单只有 `200/800/801/802`，**恰好漏掉成功码 803**：

```js
// netease.js:254-256
const codeNum = json.code == null ? NaN : Number(json.code);
/* 200 = 正常；800/801/802 是扫码登录的过程态（过期/待扫/待确认），都不是错误 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801 || codeNum === 802;
if (!codeOk) { ... throw new Error(msg); }     // 803 落进这里
```

  于是 `app.js:1577` 的 `if (code === 803)` 是**永远不可达的死分支**：`await Netease.call('login_qr_check', …)` 先抛了异常，控制流直接进 `catch`（`app.js:1556-1560`）。
- 可复现（实测，已在本机跑过）：

```js
// 用真实 app/js/netease.js + 打桩 RippleNative.netease 回 {"code":803,"message":"授权登陆成功"}
$ node /tmp/qr803.test.js
mode = native  ready = true
login_qr_key  -> {"code":200,"unikey":"abc123"}
login_qr_check -> 抛错: 授权登陆成功     // ← 期望是正常返回 r.code === 803
```

  逻辑后果：`poll()` 的 catch 里 `state.timer = setTimeout(poll, QR_POLL_MS * 2)` 继续下一轮；服务端对已确认的 key 会持续回 803 → 一直重试到 `QR_TIMEOUT_MS`（180s）→ 界面显示「二维码已过期」。而 Java/Rust 侧在 803 那一次已经把 `MUSIC_U` 收进 cookie jar（`NeteaseClient.post()` 每次响应后都 `absorbCookies(conn)`）。
- 影响：**三端扫码登录全部不可用**（Android / 桌面 / 浏览器共用这段前端）。用户扫完、手机上点了确认，界面停在「已扫码，请在手机上点『确认登录』」直到超时，最后报「二维码已过期」，但账号其实已经登录成功 —— 与 1.2.3 刚修完的 N-01（「扫码成功却被报超时」）是同一类假失败，且这次是**必然发生**而非弱网窗口。`CHANGELOG 1.3.0` / `docs/en/CHANGELOG_en.md:42` 宣称「状态机覆盖 803（成功）」与实现不符。
- 建议：白名单补上 803（一行），并补一条用例把「803 不得抛错」钉住：

```js
// netease.js:255-256
/* 200 = 正常；800/801/802 是扫码过程态，803 = 扫码登录成功 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801
  || codeNum === 802 || codeNum === 803;
```

  顺带把 `poll()` 的 catch 收紧：只对「网络/超时」类错误重试，其它语义错误应当停下并提示，避免把真实失败伪装成抖动：

```js
} catch (e) {
  Log.err('LOGIN', e, 'login_qr_check');
  // 明确的接口语义错误不要重试，否则会一直转圈到 180s
  if (!/超时|网络|Failed to fetch|离线|AbortError/.test(String(e.message || ''))) {
    if (hint) hint.textContent = '扫码状态查询失败：' + e.message;
    if (refresh) refresh.hidden = false;
    return;
  }
  state.timer = setTimeout(poll, QR_POLL_MS * 2);
  return;
}
```

### FA-02 [high] 推荐歌单/排行榜失败一次即永久放弃：「下拉重试」文案承诺的重试根本不存在

- 位置：`app/js/app.js:1059-1065`（推荐歌单）、`:1074-1080`（排行榜）、`:1068-1071` 与 `:1083-1086`（写「下拉重试」文案）、`:990-996`（`invalidateHomeCaches()` 是唯一解药）
- 原因：失败时把缓存赋成**空数组**，而空数组是 truthy，`if (!App._recPlCache)` 从此短路：

```js
// app.js:1059-1065
if (!App._recPlCache) {
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { App._recPlCache = []; }        // ← 一次失败 = 本次会话永久放弃
}
// app.js:1070
: '<div class="c-card ghost">推荐歌单加载失败<br>下拉重试</div>';   // ← 承诺的重试不存在
```

- 可复现：断网（或让 `personalized` 接口 500）启动一次 → 两块区域显示「加载失败 / 下拉重试」；恢复网络后切到别的页再切回首页（`go('home')` → `loadHomeOnline()`，`app.js:3869`）→ **文案不变，接口一次都不会再打**。全仓 `grep -rn "下拉刷新\|pullToRefresh\|onPull\|refresher" app/` 结果为空，`base.css:196` 还明确写了 `overscroll-behavior:none` 去掉橡皮筋 —— **这个手势在 Ripple 里从来不存在**。
- 影响：唯一能救活这两块的入口是 `invalidateHomeCaches()`，而它只挂在「刷新资料」按钮（`app.js:1396-1403`，需登录）与账号详情弹窗（`:4935`）上 —— **未登录用户没有任何恢复路径**，只能杀进程重开。首屏最常出问题的两块内容在弱网下等于一次性消耗品，且界面明确骗用户"可以下拉重试"。
- 建议：① 失败态与空态分开存（`null = 未加载 / [] = 真的空`），失败时不要赋 `[]`：

```js
if (App._recPlCache == null) {          // 只在「从未成功」时重试
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { Log.err('HOME', e, 'recPl'); }   // 缓存保持 null
}
```
  ② 错误卡片改成**可点重试**（例如 `<button class="c-card ghost" data-retry="recpl">点击重试</button>`，点击时 `App._recPlCache = null; loadHomeOnline()`），或至少在文案里写「退出重进软件后重试」，不要再写一个不存在的交互。

### FA-03 [high] 每日推荐返回空数组时首屏骨架永驻：`sk-card` 占位卡一直挂在页面上

- 位置：`app/js/app.js:1006`（首次铺骨架）、`:1011`（`if (songs.length)` 包住全部成功渲染）、`:1052`（`else if` 只处理「有缓存」）、`:975-981`（`renderSkeletonHome`）
- 原因：骨架只在「`_dailyCache` 与 `_topCache` 都为空」时铺，而**只有 `renderCarousel` / 直接写 `#carousel` 才会把骨架换掉**。成功分支被 `if (songs.length)` 整体包住，空数组时什么都不做：

```js
// app.js:1006
if (!App._dailyCache && !App._topCache) renderSkeletonHome();   // 铺 3 张 sk-card
// app.js:1010-1011
const songs = await Netease.dailyRecommend();
if (songs.length) {                      // ← 空数组时整支跳过
  App._dailyCache = songs; ...
  renderCarousel(...);                   // 唯一会清掉骨架的调用
}
// app.js:1052
} else if (App._dailyCache.length) {      // 只在「有缓存」分支兜底，空数组不走这里
```

- 可复现（node 复刻该分支，已跑）：

```
首屏铺了骨架: true
接口回空数组后 carousel 内容: SKELETON
→ 骨架永远留着: true
```

  真机路径：未登录 + `personalized/newsong` 返回 `result: []`（`netease.js:525-526` 对空 `result` 就是返回 `[]`），或登录用户每日推荐被风控降级成空。此时 `#dailyTitle` 也保持 HTML 初始值「每日推荐」，`#carousel` 里是 3 张灰色占位骨架卡（`.sk-card{pointer-events:none}`，点不动）。
- 影响：首页第一屏主区块显示成「永远在加载」的假骨架，用户会以为软件卡死或网络断了；`sk-card` 的扫光动画（`components.css:159`）持续播放，比空白更难受。`_dailyCache` 仍是 `null`，每次 `go('home')` 都重铺一遍骨架。
- 建议：把「空」与「有」拆成两条，空时给确定文案并落时间戳（避免每次重进都重打接口）：

```js
const songs = await Netease.dailyRecommend();
App._dailyCache = songs;                 // 空也要落，代表「已问过」
App._dailyAt = Date.now();
$('#dailyTitle').textContent = Netease.loggedIn ? '每日推荐' : '今日推荐';
renderCarousel(songs.slice(0, 10).map((t) => ({ ... })), '暂无推荐');   // 空 → ghost 卡
if (songs.length) { /* 原有的 renderHome / loadRoamHero / heroArt 补图 */ }
```

### FA-04 [medium] 「换一首」第二次起永远挑到同一首：force 只错开一位

- 位置：`app/js/app.js:805`（`use[(dayKey + (force ? 1 : 0)) % use.length]`）、`:4416`（按钮调用）、`:795-799`（注释自称已修）
- 原因：`force` 只做 `+1` 偏移，而 `dayKey` 与 `use.length` 在同一天内都不变 → **所有 force 请求算出同一个下标**。注释却写「force 时错开一位，否则同一天同一批候选永远挑到同一首，『换一首』点了等于没点」—— 只错开一位并没有解决它：

- 可复现（node 模拟 `dayKey=20261122`、候选 12 首）：

```
初次(force=false) index = 10
第1次点「换一首」(force=true) index = 11
第2次点「换一首」(force=true) index = 11      ← 与上次相同
第3次点「换一首」(force=true) index = 11
```

  真机：连点两次「换一首」，第二次 toast 仍报同一首歌名（`app.js:4417` 的 `toast('换了一首', got.title, 'shuffle')`），hero 封面也不变。
- 影响：hero 的副按钮（明确标注「换一首」）从第二次点击起完全无效，是典型的「点了没反应」；`App._homeSig` 因为 `hero.id` 未变而短路，连封面都不会重绘。
- 建议：force 改用一个单调递增游标，保证连续 press 必然换一首：

```js
const d = new Date();
const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
if (force) App._roamHeroCursor = ((App._roamHeroCursor || 0) + 1) % use.length;
const picked = use[force ? App._roamHeroCursor : dayKey % use.length];
```

  并在 `:807` 写 `App._roamHeroSeed` 处把游标重置为 0，让换种子后的首次 force 从队头开始。

### FA-05 [medium] 播放设置面板里拖滑块看不到数值气泡：一次 input 就被自己关掉

- 位置：`app/js/app.js:2835-2845`（面板 input 处理器）、`:2844` 调 `syncOptSheet()`、`:2697-2705`（`syncOptSheet` 对每个 `[data-opt]` 调 `paintSlider(el, false)`）
- 原因：面板的 input 处理器先 `paintSlider(el, true)` 点亮气泡，**紧接着无条件 `syncOptSheet()`**，而后者会对同一批元素逐个 `paintSlider(el, false)` 把气泡关掉。同一事件内先开后关：

```js
// app.js:2835-2845
body.addEventListener('input', (e) => {
  ...
  paintSlider(el, true);      // 点亮
  applyVars();
  onSettingChange(k, v);
  syncOptSheet();             // ← 2704: paintSlider(el, false)，把它关掉
});
// app.js:2697-2705
$$('[data-opt]', body).forEach((el) => {
  const k = el.dataset.opt;
  el.value = s[k];
  paintSlider(el, false);     // ← 无条件关
});
```

- 可复现（node 复刻这两段调用序列，已跑）：

```
拖动一次后气泡是否亮着: false   （false = 拖的时候看不见数值气泡）
设置页滑块拖动后气泡: true       （对照：设置页路径里没有 syncOptSheet）
```

  真机：播放页「…」面板里拖「音量 / 播放速度 / 歌词字号 / 歌词偏移」四个滑块，**全程看不到数值气泡**；同样四个值在「我的 → 设置」里拖是正常的。
- 影响：1.2.2 章节刚专门修过「面板里的滑块气泡显示裸数字 `0.85` / `1.05`」（`paintSlider` 现在 `data-set`/`data-opt` 两套都认，`app.js:4288-4298`），但修好的格式化结果**一次都不会被看见** —— 修了个不可见的东西，属于「说得比做得多」。用户在面板里调音量/歌词字号完全没有数值反馈。
- 建议：`syncOptSheet()` 增加参数跳过气泡，input 路径传它：

```js
function syncOptSheet(opts) {
  ...
  $$('[data-opt]', body).forEach((el) => {
    const k = el.dataset.opt;
    el.value = s[k];
    if (!(opts && opts.keepTip)) paintSlider(el, false);
  });
```
  面板 input 处理器改调 `syncOptSheet({ keepTip: true })`；`change`（松手）路径仍传默认值收气泡。

### FA-06 [medium] 登录/退出只清一半首页缓存：`_recPlCache` 漏掉，推荐歌单停留在上一个账号的内容

- 位置：`app/js/app.js:1627-1633`（`afterLoginSuccess`）、`:1639-1646`（`doLogout`）、对照 `:990-996`（`invalidateHomeCaches` 清了 4 项）
- 原因：三处「清首页缓存」的名单各不相同 —— 又一个「同一份名单抄三份」：

```js
// app.js:990-996  正确的全量版
function invalidateHomeCaches() {
  App._dailyCache = null; App._dailyAt = 0;
  App._recPlCache = null;          // ← 这一项
  App._topCache = null;
  App._homeSig = '';
}
// app.js:1627-1629  登录成功：漏 _recPlCache
App._myPl = null; App._dailyCache = null; App._topCache = null;
// app.js:1639-1641  退出登录：漏 _recPlCache
App._myPl = null; App._dailyCache = null; App._topCache = null;
```

- 可复现：未登录状态启动（`personalized` 返回游客口味的推荐歌单）→ 扫码登录成功 → 「推荐歌单」区块（`#recPlCarousel`）仍是登录前那 10 张，直到杀进程重开。`loadHomeOnline()` 里 `if (!App._recPlCache)` 直接短路，一次都不会重打。反向（退出登录）同样。
- 影响：已登录用户看到的「推荐歌单」是游客口味（反之亦然），与「每日推荐/排行榜都已按新账号刷新」不一致 —— 同一屏两块内容来自两个身份，用户会觉得推荐不准。
- 建议：两处都改调 `invalidateHomeCaches()`（它本来就为这个存在），统一成唯一入口：

```js
async function afterLoginSuccess() {
  ...
  App._myPl = null;
  invalidateHomeCaches();     // 取代三行手写清理
  updateAccountCard();
  loadHomeOnline();
```
  `doLogout` 同样。

### FA-07 [medium] 队列面板每一行都不可键盘访问：`rowHTML` 加了 role/tabindex，`renderQueue` 漏了

- 位置：`app/js/app.js:2584-2590`（`renderQueue` 的 `.qitem`）、对照 `:591-617`（`rowHTML` 已带 `role="button" tabindex="0" aria-label`）、`:4468-4483`（键盘委派的选择器白名单）
- 原因：1.2.3 的可访问性整改给列表行/卡片都补了 `role/tabindex` 与 Enter/Space 委派，但队列面板单独拼的模板没跟进，键盘委派的选择器里也没有 `.qitem`：

```js
// app.js:2584-2590 —— 无 role / tabindex / aria-label
box.innerHTML = q.map((t, i) =>
  `<div class="qitem${...}" data-i="${i}" data-id="${esc(t.id)}">
    <div class="idx">…</div>
    <div class="tx"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>
    <div class="du">${fmtTime(t.duration)}</div>
  </div>`).join('');
// app.js:4475 —— 白名单里没有 .qitem
if (!t.matches('[role="button"][tabindex], .row[tabindex], .gcard[tabindex], .plrow[tabindex], .c-card[tabindex]')) return;
```

- 可复现：桌面端 / 接键盘的平板打开播放页 → 点「播放列表」→ 按 Tab：焦点从关闭按钮直接跳到面板外，**永远进不到队列里的歌**；读屏也念不出「第几首 / 歌名」。
- 影响：队列是「换一首想听的歌」的主要入口，键盘/读屏用户完全用不了，与 1.2.3「补齐可访问性」的方向自相矛盾。属于同一模式（改 A 漏了同构的 B）的又一处。
- 建议：`.qitem` 补语义，并把 `.qitem` 加入键盘委派白名单：

```js
`<div class="qitem${on}" data-i="${i}" data-id="${esc(t.id)}"
      role="button" tabindex="0"
      aria-label="${esc([t.title, t.artist].filter(Boolean).join(' - '))}${on ? '，正在播放' : ''}">`
```
  `:4475` 的选择器追加 `, .qitem[tabindex]`。

### FA-08 [medium] 后台切歌会把续播进度写成 0：`track` 监听器在 `currentTime` 尚未就绪时强制落盘

- 位置：`app/js/app.js:2009`（`if (t && !App._restoring) { S().lastPosition = 0; rememberProgress(true); }`）、`app/js/app.js:167-177`（后台 `clearInterval` 停掉 ticker）、`app/js/player.js:487-508`（`load()` 里 `_emit('track')` 的时机）、`:5115-5119`（隐藏时才补一次 `rememberProgress(true)`）
- 原因：后台期间周期落盘的唯一来源是 ticker（`:156`，12s 节流），它在 `document.hidden` 时被 `clearInterval` 彻底停掉；`visibilitychange`（`:5116`）与 `pagehide/beforeunload`（`:5118-5119`）各补一次 —— **这只覆盖"进后台那一刻"**。而歌曲**自动切下一首**（无缝播放 / 自动续播）时，`load()` 先 `this.track = track`、再 `el.src = …`、再 `_emit('track')`，此刻新元素的 `currentTime` 还是 0：

```js
// player.js load() 内部顺序
this.track = track;          // 换曲目
el.src = track.src;          // 设地址（异步加载，currentTime=0）
this._emit('track', track);  // ← 监听器在这里读 rememberProgress
// app.js:2009 监听器：先清零 lastPosition，再 rememberProgress(true) → 读到 currentTime = 0
```

  于是后台自动切歌一次，持久化的 `lastPosition` 就被写成 0（不是「冻结在进后台那一刻」，而是每次切歌都清一次）。
- 可复现（node 复刻调用顺序，已跑）：

```
load(): this.track = 新歌
load(): el.src = 新歌地址
load(): _emit(track)
监听器: S().lastPosition = 0; rememberProgress(true)  ← 读到 currentTime=0
之后 el 才 loadedmetadata，真实进度从 0 开始走
```

  真机：播一首歌 → 按 Home 进后台（ticker 停）→ 让它自动播过 2-3 首 → 从最近任务划掉 → 重开：续播回到**最后一次切歌的 0:00**，而不是被杀时的位置。
- 影响：后台播放 + 自动切歌（漫游/心动模式必然发生，因为 `needmore` 会续队列）是主要听歌场景，重启后却总从某首歌的开头开始，用户感知是「续播根本不生效」。`_restoring` 标记只保护了冷启动恢复路径，没有保护「自动切歌」这条同构路径。
- 建议：让 `track` 监听器只在「用户主动切歌」时清零，自动切歌保留 0 也应在 `loadedmetadata` 后再落一次盘：

```js
Player.on('track', (t) => {
  if (t && !App._restoring) {
    S().lastPosition = 0;
    // 此刻 currentTime 必然为 0，先不落盘；等元数据到了再落真实值
    App._restorePending = true;
    const el = Player.el;
    const once = () => { App._restorePending = null; rememberProgress(true); };
    if (el && el.readyState >= 1) once();
    else if (el) el.addEventListener('loadedmetadata', once, { once: true });
  }
  ...
```
  或者更简单：给 `rememberProgress` 加一条「`Player.el.readyState === 0` 时不允许写入 0」的护栏（`pos === 0` 且元素未就绪时跳过，除非是明确的换歌清零）。

### FA-09 [low] `carouselHTML` 的 `data-pl`/`data-id` 仍是裸插：F-17 同类修复漏了这一处

- 位置：`app/js/app.js:628`（`carouselHTML`）、对照 `:639`（`plRowHTML` 已 `esc(p.plId)`）、`:655`（`plGridHTML` 已 `esc`）
- 原因：1.2.2 的 F-17 把「属性值一律走 `esc()`」修到了 `plRowHTML`/`plGridHTML`，同族最早出现的 `carouselHTML` 漏了：

```js
// app.js:628 —— 未 esc
return items.map((it) => `<div class="c-card" data-pl="${it.plId || ''}" data-id="${it.id || ''}"
// app.js:639 —— 已 esc（对照）
return `<div class="plrow" data-pl="${esc(p.plId)}"
// app.js:655 —— 已 esc（对照）
return `<div class="gcard" data-pl="${esc(p.plId)}"
```

- 可复现：`node` 喂 `plId='"/><img src=x onerror=alert(1)>'` 走 `carouselHTML`，属性闭合逃逸、`onerror` 进入 DOM；走 `plRowHTML` 则被转义。
- 影响：**当前无实际可利用面** —— `mapPlaylist` 的 `plId` 来自 `p.id`（数字），`toplist` 的 `plId` 来自 `x.id`（数字），`data-id` 是 `'ne_'+数字`。属于「模式不一致留下的坑」：一旦以后有哪个卡片把上游字符串塞进 `plId`，这一处就是唯一没有护栏的注入口。与本仓已知缺陷模式（一处修了、同构的另一处漏了）完全一致，故报 low 而非 info。
- 建议：两处属性补 `esc()`，与另两个函数对齐：

```js
return items.map((it) => `<div class="c-card" data-pl="${esc(it.plId || '')}" data-id="${esc(it.id || '')}"
```

### FA-10 [low] `cssUrl()` 删掉 data:image/svg 里的括号：兜底封面背景图被写坏（当前被 `.no-cover` 遮住）

- 位置：`app/js/app.js:565-570`（`cssUrl` 的清洗正则）、`:2240`（唯一调用点 `#npBg`）、`:2252`（`no-cover` class）、`app/css/base.css:494`（`body.no-cover .np-bg{opacity:0}`）
- 原因：`cssUrl` 为防 `url()` 截断而删掉 `(`, `)`, `"`, `\` 与控制字符；而 `hashCover()` 生成的 data URL 用 `encodeURIComponent`，它**不编码 `(` `)`**，于是 SVG 里的 `hsl(238,58%,44%)` 被就地删成 `hsl238,58%,44%`：

- 可复现（node 实测，已跑）：

```
encodeURIComponent("hsl(238,58%,44%)") = hsl(238%2C58%25%2C44%25)   ← 括号原样保留
cssUrl 结果里括号被删了吗: true
```

  即 `#npBg` 的 `background-image` 是一个**语法已坏的 SVG data URL**，浏览器按无效图丢弃。
- 影响：**当前不可见** —— `renderNP()` 在 `!t.cover` 时挂 `body.no-cover`，而 `base.css:494` 把 `.np-bg` 的 `opacity` 设为 0，正好掩盖了坏值。属于潜在坑：任何一处改动 `.no-cover` 规则（或以后想让兜底渐变重新可见），播放页背景就会整块空白。
- 建议：清洗前判断 data URL（其内容已由 `encodeURIComponent` 处理），只去掉换行/引号：

```js
function cssUrl(url) {
  const s = safeCoverUrl(url);
  if (!s) return '';
  if (/^data:image\//i.test(s)) {
    return 'url("' + s.replace(/[\u0000-\u001f\u007f"]/g, '') + '")';
  }
  return 'url("' + s.replace(/[\\"()\u0000-\u001f\u007f]/g, '') + '")';
}
```

### FA-11 [info] `optSlider()` 是零调用死代码（`optRow` 内联了同款模板）

- 位置：`app/js/app.js:2609-2612`（定义）
- 原因：`optSlider(key,min,max,step,hintId)` 全仓仅此 1 次出现（脚本扫过 1-3200 内全部 105 个函数定义，只有它 `refs=1`）。它的能力已被 `optRow(...)` 内联的 `<div class="sld"><input type="range" … data-opt=…>` 完全覆盖（`app.js:2641-2676` 全部走内联写法）。
- 影响：无功能影响，属死代码；但它是「播放设置面板该怎么生成一个滑块」的第二份实现，留着会让下一个改动者不知道该改哪一份（本仓最常见的漂移来源）。
- 建议：删除 `optSlider`。若要保留统一入口，反向做 —— 让 `optRow` 的调用方改用 `optSlider` 生成 control，而不是留两套。

---

## 已证伪（初稿报过，复核后撤回，列出以免下轮重复）

- **~~扫码登录「刷新二维码」无并发保护，连点会起多条轮询链~~** —— **不成立**。我初稿假设「等到 800 过期后连点两次」能起两条链，但 `begin()` 第一行就同步 `refresh.hidden = true`（`app.js:1525`），而 `refresh.hidden = false` 只出现在**每条链都已 `return`（不再排期）**的四个分支（`:1541` 参数失败、`:1549` deadline 超时、`:1566` code 800，以及 `:1548` 同处）。逐分支核对：

  | 阶段 | `refresh.hidden` | 能否并发起第二条链 |
  |---|---|---|
  | `begin()` 入口 | `true`（同步写入） | 点击不可达 |
  | code 801 / 802 / poll catch | 保持 `true` | 继续 poll，点击不可达 |
  | code 800 / deadline / key 失败 | `false`，且已 `return` 无 timer | 只能起唯一一条新链 |

  即**任何可点击时刻都不存在 in-flight poll**。机制是安全的，撤回。

- **~~切后台后进度完全冻结，续播倒退到进后台那一刻~~** —— 机制描述**错了**。`visibilitychange→hidden`（`:5116`）、`pagehide`（`:5118`）、`beforeunload`（`:5119`）都会补一次 `rememberProgress(true)`，并非"完全冻结"。真实缺陷是另一件事（**每次自动切歌都会把进度清成 0**），已按修正后的机制重写为 **FA-08**。

---

## 已检查且干净的方面

逐行确认、未发现问题的点（避免下一轮重复审）：

1. **音质五档四处名单已真统一**（`QUALITY_TIERS` / `store.ENUMS.quality` / `netease.LEVELS` / `index.html` 的 5 个 `data-q`），脚本比对四者完全一致；写入前 `QUALITY_TIERS.some()` 校验（`app.js:4957`）挡住非法值；`qualityLevel()` 从主表派生（`app.js:1947-1951`）。
2. **播放模式六档一致**：`MODES`（`app.js:3159-3166`）与 `store.ENUMS.playMode` 逐项相同；`syncModeButtons()` 对 `shuffle/repeat` 的派生只在值变化时才 `Store.save()`（H-2 修复真实有效）。
3. **均衡器名单一致**：`EQ_PRESETS`（player.js）/ `EQ_PRESETS_UI` / `EQ_NAMES` / `ENUMS.eq` 的预设部分完全对齐（`custom` 走 `eqCustom` 分支，符合设计）。
4. **`syncSegAria()` 的 dataKey 分派正确**：`seg/theme/perf/q` 四组各自的 `data-*` 与调用点（`:249`、`:423` 一带、`:4133`、`:4135`、`:4140`）逐一核对无串组；`!hit` 兜底分支在当前四组数据下不可达（白名单与 DOM 同步）。
5. **`bindSegKeys()` 只绑一次**（在 `bindEvents` 内、由 `boot` 的 `_booted` 防重入保护），无重复监听；方向键/Home/End 的取模逻辑对 `cur<0` 与 `cur=0` 两个边界都正确。
6. **扫码登录弹窗的其余部分干净**（不含 FA-01）：`window.RippleQR` 判空（`:1448`）、`paint()` 有 try/catch（`:1505-1513`）、`_qrSession` 在 `ret.then()` 里 `stop()` 并清 timer（`:1610-1616`）、`state.alive` 防重入、`ret.then()` 兜住「modal 无 onClose」的清理缺口（`:1602-1616`）—— 这几处都是真到位的。
7. **`modal()`（`:6491-6557`）**：`_modalStack` 入栈/出栈配对；`close()` 有 `closed` 闭包幂等；blur 掉输入框（L-19）与焦点还原都在移除节点前完成；Tab 陷阱只在 `focusables().length` 非空时生效；`#np` 的 `inert` 在 `openNP`/`closeNP` 成对增删（`:3411`/`:3434`）。
8. **`restoreLast()`（`:6763-7010`）的接管守卫**：序号在函数最开头自增（`:6793`），5 处写播放器节点前都校验 `stillMine()`，`applyPos` 闭包捕获 `posEl` 而非读 `Player.el`，`_restoring` 用 `try/finally` 还原 —— 1.2.2 的两处「假修复」这次是真修好了。
9. **`playTrack()` 的 `_resolveSeq` 竞态防护**：`:1760` 与 `:1766` 两条路径都自增，`playOnline` 在 `await` 后（`:1851`）与 `catch`（`:1866`）各校验一次，`sourcefail` 的 600ms 自动跳歌也复用同一序号（`:2129-2139`）—— 与 1.2.2 E-04 的建议一致。
10. **`loadRoamHero()` 的 busy/queue 互斥**（`:781-828`）：`_roamHeroBusyPromise` 在 `finally` 里复位，`queued` 只保留最后一次并 `.catch(()=>{})`，无未捕获 rejection。
11. **`ensureLyric()` 负缓存**（`:1902-1921`）：失败写 `[]` 避免反复重试；只在当前曲目匹配时刷 UI；所有调用点都挂了 `.catch`。
12. **`renderHome`/`renderLibrary`/`renderQueue` 的签名短路**：`listSig` 覆盖 VIP 角标全部输入（`vip/fee/privilege.fee`），`_libGroup` 与 `filter` 进签名，队列签名含 `Player.track.id` —— 无「该重绘没重绘」的漏项。
13. **`refreshSystemBars()` 的 rAF 合并 + `syncSystemBars()` 值级幂等**（`:259-275`、`:322-329`）：`_lastBarsKey` 与 `_barsRaf` 成对，不会重复跨桥。
14. **`paletteFor()` 的序号丢弃**（`:480-492`）：切歌快时旧 `Image.onload` 被 `seq !== App._paletteSeq` 挡掉；`canvas` 有 try/catch 与 `mono` 兜底。
15. **`toast()` 的三重防护**：入口 `inAppToast` 拦截（`warn/check` 例外，与 CHANGELOG 口径一致）、1.2s 去重键含 icon 类型、`TOAST_MAX=3` 且 `:not(.out)` 过滤 —— 无重复堆叠。
16. **JS→HTML 的 id 引用完整性**：脚本比对 1-3200 行全部 `$('#…')` 引用，仅 `#gridView`/`#listView` 缺失，两处都有 `if (gv)`/`if (lv)` 判空 + 注释说明（为兼容 SW 旧缓存页面），按指示不算缺陷。
17. **`#toasts` / `#toastsBottom` 都存在且带 `role="status" aria-live="polite"`**；`rowMediaSession/rowNotifyQuiet/rowTestNotify/rowPerm` 四个桌面端要隐藏的 id 都真实存在。
18. **无 innerHTML 注入点**（内容来自网易云接口的部分）：`rowHTML`/`gridHTML`/`plRowHTML`/`plGridHTML`/`renderLibGrouped`/`renderQueue`/`renderLyric` 的文本节点全部走 `esc()`；`artHTML` 走 `safeCover()`；`safeCoverUrl()` 的协议白名单挡住了 `javascript:`。唯一属性未转义处见 FA-09。
19. **「三份名单」式检查**：`data-set`（16 项）全部在 `DEFAULTS` 内、`data-opt` 全部在 `DEFAULTS` 内、`onSettingChange` 的 if 分支覆盖了全部有副作用的项；`data-*`（theme/rail/nav/page/seg/filter/scope/set/perf/q/fade）全部有 JS 消费。唯一零消费的是 `data-act`（`index.html:268` 的 `#toplistMore`），但该按钮另有 `id` 绑定（`:4584`），`data-act` 只是冗余属性，不构成死交互。
20. **无定时器泄漏**：`_tickTimer`（visibilitychange 成对）、`_toastBottomTimer`、`_lyricIdle`、`_liftTimers`（WeakMap + 自身 delete）、`_skipResetTimer` 全部有清理路径。
21. **`bash tests/run.sh` 63/63 通过；`node --check app/js/app.js`、`node --check app/js/netease.js` 语法干净。**

---

## 未能验证的部分

1. **FA-01 的真机表现未跑**：本机无网易云账号与扫码环境，803 的复现是「真实 `netease.js` + 打桩原生桥返回 803」的等价验证（代码路径确定、无外部依赖）。未验证：Java/Rust 侧在 803 那一次是否确实已写入 `MUSIC_U`（读代码 `NeteaseClient.post()` 每次响应后 `absorbCookies(conn)`，逻辑成立，但没跑真机）。
2. **FA-02 需要登录态才可能自救**：我确认了 `invalidateHomeCaches()` 只有 `:1396`、`:4935` 两个调用点（都在登录态 UI 内），但未穷举是否有其它路径间接触达。
3. **FA-03 的触发频率未统计**：`dailyRecommend()` 返回 `[]` 多见于未登录走 `personalized/newsong` 且上游 `result` 为空，或登录态被风控降级。代码路径已确认，实际频次未知。
4. **FA-04 依赖候选池大小**：`use.length === 1` 时「换一首」本来就不可能换；缺陷对 `use.length >= 2` 都成立。
5. **FA-05 是静态推演 + node 复刻调用序列**，未在真机 WebView 截图确认。`.sld-tip.on` 过渡 0.16s，若浏览器在同一次事件内完成合成，可能表现为「闪一下」而非「完全不可见」——两者都是缺陷。
6. **FA-08 未做真机长听实测**：机制由 `player.js` 的 `load()` 顺序与 `app.js:2009` 监听器共同决定（`currentTime` 在 `_emit('track')` 时必为 0），逻辑确定，但「划掉进程后位置是否真的回到 0」依赖 Android 是否在 `onDestroy` 前给了 `pagehide` —— 若给了，`:5119` 那次 `rememberProgress(true)` 仍会读到 0（因为元素刚换），结论不变。
7. **CSS 层面不在本段范围**：只做了「app.js 用到的 class 是否真存在」的交叉核对。发现 `.free` 是 JS 挂但 CSS 无定义的孤立 class（只在 `#npLyric` 上 toggle，`.np-lyricbox` 布局不依赖它，属"挂了没用"）；`.near` 只有 CSS、JS 每次无条件置 false（空转）。两者均未单独报，断点/遮挡/对比度归 CSS 审查段。
8. **`app.js` 3200-7034 行的绑定与消费点未逐行审**（属 FB 范围）；本报告涉及该区间的行号仅用于确认「函数确实有调用方」（避免零调用误报）。
9. **`qrcode.js` 的 v7+ 版本信息缺陷**（lead 已独立查实：`app/js/qrcode.js:293-303` 缺 BCH(18,6)、`app/js/qrcode.js:17` 注释声称的 `selfTest` 不存在）**不计入本报告**，避免与 lead 结论重复；但它与 FA-01 叠加意味着「扫码登录」这条路上有两处独立故障：即使修好 803，v7+ 长内容二维码也画不出来。
