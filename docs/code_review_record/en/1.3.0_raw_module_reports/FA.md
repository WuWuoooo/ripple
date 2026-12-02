# app.js First Half (1-3200) Review Results

- **Review target**: `/sdcard/DSHBox/ripple` (git `4ef66f3`, 1.3.0)
- **Review scope**: all of `app/js/app.js` lines 1-3200, line by line (read in 5 chunks), cross-checked against `app/index.html` (841 lines), `app/js/store.js` (657 lines), `app/js/netease.js` (665 lines), `app/js/player.js` and `app/css/{base,components}.css`
- **Method**: line-by-line reading; `node` loading the real `netease.js` with a stubbed native bridge to reproduce; `node` simulating event sequences and branches; scripts comparing the 220 static ids in the HTML against JS references and comparing the four enum lists; `node --check`; `bash tests/run.sh` (63/63 passing); bidirectional grep across the whole repo to confirm dynamic consumers (avoiding "zero calls" false positives)
- **Self-falsification**: 12 items in the first draft, of which **2 were withdrawn after re-check** (see "Disproved" at the end), leaving **10 items**.

## Summary

**10 items** in total (blocker 1 / high 2 / medium 4 / low 2 / info 1).

The three most serious:

1. **FA-01 [blocker]** The QR login success code `803` is not in `netease.js`'s allowlist → after scanning and confirming it necessarily throws `Error('授权登陆成功')`, which `poll()` mistakes for network jitter and retries forever until the 180s timeout, so **QR login is 100% broken on all three platforms; and the cookie has actually been written (the UI is lying)**. Reproduced with the real `netease.js`.
2. **FA-02 [high]** After one failure of the recommended playlists / charts, `_recPlCache/_topCache` are written as `[]` (truthy), so `if (!cache)` short-circuits forever and **never retries**; the fallback copy says "pull down to retry", while the repo has no pull-to-refresh implementation at all — a logged-out user has no way to recover.
3. **FA-03 [high]** When the daily recommendation returns an empty array, `if (songs.length)` skips the whole branch and the first-screen skeleton's `sk-card` **stays on the page forever** (the real empty-list branch, `renderCarousel([], '暂无推荐')`, only runs when an exception is thrown).

---

## Findings

### FA-01 [blocker] QR login success code 803 is not in the allowlist: it always throws after the confirm, so the login flow is 100% broken (measured)

- Location: `app/js/netease.js:256` (the `codeOk` allowlist), `app/js/app.js:1577-1585` (the `code === 803` success branch), `app/js/app.js:1554-1561` (poll's catch treats the exception as network jitter and retries), `CHANGELOG.md:117` (claims "the state machine covers 801/802/803/800")
- Cause: `_callOnce()` throws for every non-allowlisted code before returning, and the allowlist only holds `200/800/801/802`, **missing exactly the success code 803**:

```js
// netease.js:254-256
const codeNum = json.code == null ? NaN : Number(json.code);
/* 200 = 正常；800/801/802 是扫码登录的过程态（过期/待扫/待确认），都不是错误 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801 || codeNum === 802;
if (!codeOk) { ... throw new Error(msg); }     // 803 落进这里
```

  So the `if (code === 803)` at `app.js:1577` is a **permanently unreachable dead branch**: `await Netease.call('login_qr_check', …)` throws first and control flow goes straight into `catch` (`app.js:1556-1560`).
- Reproducible (measured, already run on this machine):

```js
// 用真实 app/js/netease.js + 打桩 RippleNative.netease 回 {"code":803,"message":"授权登陆成功"}
$ node /tmp/qr803.test.js
mode = native  ready = true
login_qr_key  -> {"code":200,"unikey":"abc123"}
login_qr_check -> 抛错: 授权登陆成功     // ← 期望是正常返回 r.code === 803
```

  Logical consequence: the catch in `poll()` sets `state.timer = setTimeout(poll, QR_POLL_MS * 2)` and continues; the server keeps returning 803 for a key that is already confirmed → it retries until `QR_TIMEOUT_MS` (180s) → the UI shows "QR code expired". Yet the Java/Rust side has already put `MUSIC_U` into the cookie jar on that same 803 response (`NeteaseClient.post()` runs `absorbCookies(conn)` after every response).
- Impact: **QR login is broken on all three platforms** (Android / desktop / browser share this frontend). The user scans, taps confirm on the phone, and the UI sits at "Scanned, tap 'Confirm login' on your phone" until it times out and finally reports "QR code expired" — but the account has in fact logged in successfully. This is the same class of fake failure as N-01 ("QR success reported as timeout") that 1.2.3 had just fixed, except this time it is **guaranteed to happen** rather than being a weak-network window. `CHANGELOG 1.3.0` / `docs/en/CHANGELOG_en.md:42` claim "the state machine covers 803 (success)", which does not match the implementation.
- Recommendation: add 803 to the allowlist (one line), and add a test case that pins "803 must not throw":

```js
// netease.js:255-256
/* 200 = 正常；800/801/802 是扫码过程态，803 = 扫码登录成功 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801
  || codeNum === 802 || codeNum === 803;
```

  While at it, tighten poll()'s catch: retry only on "network / timeout" errors, and stop with a message on other semantic errors, so a real failure is not disguised as jitter:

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

### FA-02 [high] The recommended playlists / charts give up permanently after a single failure: the retry promised by the "pull down to retry" copy does not exist

- Location: `app/js/app.js:1059-1065` (recommended playlists), `:1074-1080` (charts), `:1068-1071` and `:1083-1086` (the "pull down to retry" copy), `:990-996` (`invalidateHomeCaches()` is the only cure)
- Cause: on failure the cache is assigned an **empty array**, and an empty array is truthy, so `if (!App._recPlCache)` short-circuits from then on:

```js
// app.js:1059-1065
if (!App._recPlCache) {
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { App._recPlCache = []; }        // ← 一次失败 = 本次会话永久放弃
}
// app.js:1070
: '<div class="c-card ghost">推荐歌单加载失败<br>下拉重试</div>';   // ← 承诺的重试不存在
```

- Reproducible: go offline (or make the `personalized` endpoint return 500) and start once → both blocks show "load failed / pull down to retry"; restore the network, switch to another page and back to home (`go('home')` → `loadHomeOnline()`, `app.js:3869`) → **the copy does not change and the endpoint is never called again**. Across the repo `grep -rn "下拉刷新\|pullToRefresh\|onPull\|refresher" app/` returns nothing, and `base.css:196` explicitly sets `overscroll-behavior:none` to remove the rubber band — **that gesture has never existed in Ripple**.
- Impact: the only entry point that can revive these two blocks is `invalidateHomeCaches()`, and it is only hooked to the "refresh profile" button (`app.js:1396-1403`, needs login) and the account detail modal (`:4935`) — **a logged-out user has no recovery path** and can only kill and reopen the process. The two blocks most likely to fail on the first screen become single-use under a weak network, and the UI explicitly lies to the user that "you can pull down to retry".
- Recommendation: ① store the failure state separately from the empty state (the wording `null = 未加载 / [] = 真的空`, i.e. null means never loaded and [] means genuinely empty), and do not assign `[]` on failure:

```js
if (App._recPlCache == null) {          // 只在「从未成功」时重试
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { Log.err('HOME', e, 'recPl'); }   // 缓存保持 null
}
```
  ② Make the error card **clickable to retry** (for example `<button class="c-card ghost" data-retry="recpl">点击重试</button>`, and on click do `App._recPlCache = null; loadHomeOnline()`), or at least write "retry after restarting the app" in the copy and stop advertising an interaction that does not exist.

### FA-03 [high] When the daily recommendation returns an empty array the first-screen skeleton stays put: the `sk-card` placeholder card is stuck on the page

- Location: `app/js/app.js:1006` (lays the skeleton the first time), `:1011` (`if (songs.length)` wraps the entire success render), `:1052` (the `else if` only handles "has cache"), `:975-981` (`renderSkeletonHome`)
- Cause: the skeleton is only laid when "both `_dailyCache` and `_topCache` are empty", and **only `renderCarousel` / writing `#carousel` directly replaces it**. The success branch is wrapped entirely in `if (songs.length)`, so an empty array does nothing:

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

- Reproducible (node replaying that branch, already run):

```
首屏铺了骨架: true
接口回空数组后 carousel 内容: SKELETON
→ 骨架永远留着: true
```

  Real-device path: logged out and `personalized/newsong` returns `result: []` (`netease.js:525-526` returns `[]` for an empty `result`), or a logged-in user whose daily recommendation is downgraded to empty by risk control. In that case `#dailyTitle` also keeps the HTML initial value "Daily Recommendations", and `#carousel` shows 3 grey placeholder skeleton cards (`.sk-card{pointer-events:none}`, not tappable).
- Impact: the main block of the home page's first screen shows a fake skeleton that is "forever loading", so the user thinks the app is hung or the network is down; the `sk-card` shimmer (`components.css:159`) keeps playing, which is worse than blank. `_dailyCache` stays `null`, so every `go('home')` lays the skeleton again.
- Recommendation: split "empty" and "has items" into two paths, and on empty show a definite message plus record a timestamp (so re-entering does not re-hit the endpoint every time):

```js
const songs = await Netease.dailyRecommend();
App._dailyCache = songs;                 // 空也要落，代表「已问过」
App._dailyAt = Date.now();
$('#dailyTitle').textContent = Netease.loggedIn ? '每日推荐' : '今日推荐';
renderCarousel(songs.slice(0, 10).map((t) => ({ ... })), '暂无推荐');   // 空 → ghost 卡
if (songs.length) { /* 原有的 renderHome / loadRoamHero / heroArt 补图 */ }
```

### FA-04 [medium] From the second tap on, "Shuffle" always lands on the same track: force only offsets by one

- Location: `app/js/app.js:805` (`use[(dayKey + (force ? 1 : 0)) % use.length]`), `:4416` (the button call), `:795-799` (a comment claiming this was fixed)
- Cause: `force` merely adds an offset of `+1`, and `dayKey` and `use.length` do not change within a day → **every forced request computes the same index**. Yet the comment says "offset by one when forcing, otherwise the same batch of candidates picks the same track all day and tapping Shuffle does nothing" — offsetting by one does not solve it:

- Reproducible (node simulating `dayKey=20261122`, 12 candidates):

```
初次(force=false) index = 10
第1次点「换一首」(force=true) index = 11
第2次点「换一首」(force=true) index = 11      ← 与上次相同
第3次点「换一首」(force=true) index = 11
```

  Real device: tap "Shuffle" twice in a row and the second toast still reports the same song title (`app.js:4417`'s `toast('换了一首', got.title, 'shuffle')`), and the hero cover does not change either.
- Impact: the hero's secondary button (explicitly labelled "Shuffle") is completely ineffective from the second tap on — the classic "tap does nothing"; `App._homeSig` short-circuits because `hero.id` has not changed, so not even the cover is repainted.
- Recommendation: switch force to a monotonically increasing cursor so consecutive presses are guaranteed to change tracks:

```js
const d = new Date();
const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
if (force) App._roamHeroCursor = ((App._roamHeroCursor || 0) + 1) % use.length;
const picked = use[force ? App._roamHeroCursor : dayKey % use.length];
```

  And where `:807` writes `App._roamHeroSeed`, reset the cursor to 0 so the first forced pick after a seed change starts from the head of the queue.

### FA-05 [medium] Dragging a slider in the playback-settings panel never shows a value bubble: one `input` event turns it off itself

- Location: `app/js/app.js:2835-2845` (the panel's input handler), `:2844` calls `syncOptSheet()`, `:2697-2705` (`syncOptSheet` calls `paintSlider(el, false)` for every `[data-opt]`)
- Cause: the panel's input handler first calls `paintSlider(el, true)` to light the bubble, **then unconditionally calls `syncOptSheet()`**, which runs `paintSlider(el, false)` over the same elements and turns the bubble off. Within one event it turns it on and then off:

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

- Reproducible (node replaying those two call sequences, already run):

```
拖动一次后气泡是否亮着: false   （false = 拖的时候看不见数值气泡）
设置页滑块拖动后气泡: true       （对照：设置页路径里没有 syncOptSheet）
```

  Real device: drag the four sliders "volume / playback speed / lyric font size / lyric offset" in the now-playing page's "…" panel and **the value bubble is never visible at any point**; dragging the same four values under "Mine → Settings" works normally.
- Impact: the 1.2.2 section had just specifically fixed "the slider bubble in the panel showed the raw number `0.85` / `1.05`" (`paintSlider` now accepts both `data-set` and `data-opt`, `app.js:4288-4298`), but the fixed formatting result **is never seen even once** — something was fixed invisibly, the same family as "more said than done". Adjusting volume / lyric font size from the panel gives the user no numeric feedback at all.
- Recommendation: give `syncOptSheet()` a parameter that skips the bubble and pass it from the input path:

```js
function syncOptSheet(opts) {
  ...
  $$('[data-opt]', body).forEach((el) => {
    const k = el.dataset.opt;
    el.value = s[k];
    if (!(opts && opts.keepTip)) paintSlider(el, false);
  });
```
  The panel's input handler should call `syncOptSheet({ keepTip: true })`; the `change` (release) path still passes the default so the bubble is dismissed.

### FA-06 [medium] Login/logout only clears half the home caches: `_recPlCache` is missed, so the recommended playlists stay on the previous account's content

- Location: `app/js/app.js:1627-1633` (`afterLoginSuccess`), `:1639-1646` (`doLogout`), compare `:990-996` (`invalidateHomeCaches` clears 4 entries)
- Cause: the three "clear home caches" lists differ — another case of "one list copied in three places":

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

- Reproducible: start logged out (`personalized` returns a guest-taste recommended playlist list) → QR login succeeds → the "Recommended playlists" block (`#recPlCarousel`) still shows the same 10 cards as before login, until the process is killed and reopened. In `loadHomeOnline()` `if (!App._recPlCache)` short-circuits directly and never re-calls. The reverse (logging out) is the same.
- Impact: a logged-in user sees guest-taste "recommended playlists" (and vice versa), inconsistent with "daily recommendations and charts have both been refreshed for the new account" — two blocks on the same screen come from two identities, and the user concludes the recommendations are off.
- Recommendation: call `invalidateHomeCaches()` in both places (that is exactly why it exists), unifying on a single entry point:

```js
async function afterLoginSuccess() {
  ...
  App._myPl = null;
  invalidateHomeCaches();     // 取代三行手写清理
  updateAccountCard();
  loadHomeOnline();
```
  `doLogout` the same.

### FA-07 [medium] Not one row of the queue panel is keyboard-accessible: `rowHTML` got role/tabindex, `renderQueue` did not

- Location: `app/js/app.js:2584-2590` (`.qitem` in `renderQueue`), compare `:591-617` (`rowHTML` already carries `role="button" tabindex="0" aria-label`), `:4468-4483` (the keyboard delegation selector allowlist)
- Cause: 1.2.3's accessibility remediation added `role/tabindex` and Enter/Space delegation to list rows and cards, but the template built separately by the queue panel did not follow suit, and the keyboard delegation selector list has no `.qitem` either:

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

- Reproducible: on desktop / a tablet with a keyboard, open the now-playing page → tap "Playlist" → press Tab: focus jumps straight from the close button to outside the panel and **can never reach the songs in the queue**; a screen reader also cannot announce "which track number / song title".
- Impact: the queue is the main entry point for "switch to the song I want", and keyboard / screen-reader users cannot use it at all, directly contradicting the direction of 1.2.3's "complete the accessibility work". One more instance of the same pattern (fix A, miss the isomorphic B).
- Recommendation: add the semantics to `.qitem` and add `.qitem` to the keyboard delegation allowlist:

```js
`<div class="qitem${on}" data-i="${i}" data-id="${esc(t.id)}"
      role="button" tabindex="0"
      aria-label="${esc([t.title, t.artist].filter(Boolean).join(' - '))}${on ? '，正在播放' : ''}">`
```
  At `:4475` the selector gets `, .qitem[tabindex]` appended.

### FA-08 [medium] Background track changes write the resume position as 0: the `track` listener persists before `currentTime` is ready

- Location: `app/js/app.js:2009` (`if (t && !App._restoring) { S().lastPosition = 0; rememberProgress(true); }`), `app/js/app.js:167-177` (background `clearInterval` stops the ticker), `app/js/player.js:487-508` (when `_emit('track')` fires inside `load()`), `:5115-5119` (one extra `rememberProgress(true)` only on hide)
- Cause: while in the background the only source of periodic persistence is the ticker (`:156`, throttled to 12s), which is fully stopped by `clearInterval` once `document.hidden`; `visibilitychange` (`:5116`) and `pagehide/beforeunload` (`:5118-5119`) each add one write — **that only covers "the moment it goes to the background"**. But when the song **auto-advances** (gapless playback / auto-continue), `load()` sets `this.track = track`, then `el.src = …`, then `_emit('track')`, and at that moment the new element's `currentTime` is still 0:

```js
// player.js load() 内部顺序
this.track = track;          // 换曲目
el.src = track.src;          // 设地址（异步加载，currentTime=0）
this._emit('track', track);  // ← 监听器在这里读 rememberProgress
// app.js:2009 监听器：先清零 lastPosition，再 rememberProgress(true) → 读到 currentTime = 0
```

  So every background auto-advance overwrites the persisted `lastPosition` with 0 (not "frozen at the moment it went to the background" — it is cleared once per track change).
- Reproducible (node replaying the call order, already run):

```
load(): this.track = 新歌
load(): el.src = 新歌地址
load(): _emit(track)
监听器: S().lastPosition = 0; rememberProgress(true)  ← 读到 currentTime=0
之后 el 才 loadedmetadata，真实进度从 0 开始走
```

  Real device: play a song → press Home to background it (the ticker stops) → let it auto-advance 2-3 tracks → swipe it out of recents → reopen: resume goes back to **0:00 of the last track change**, not the position when it was killed.
- Impact: background playback plus auto-advance (unavoidable in roam / heartbeat mode, because `needmore` extends the queue) is the primary listening scenario, yet after a restart it always starts from the beginning of some track, and the user perceives it as "resume does not work at all". The `_restoring` flag only protects the cold-start restore path, not the isomorphic "auto-advance" path.
- Recommendation: make the `track` listener clear the position only on a user-initiated change, and for auto-advance persist once more after `loadedmetadata` instead of keeping the 0:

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
  Or simpler: give `rememberProgress` a guardrail — "do not write 0 when `Player.el.readyState === 0`" (skip when `pos === 0` and the element is not ready, unless it is an explicit track change clearing the position).

### FA-09 [low] `carouselHTML`'s `data-pl`/`data-id` are still inserted raw: the fix of the same class as F-17 missed this one

- Location: `app/js/app.js:628` (`carouselHTML`), compare `:639` (`plRowHTML` already uses `esc(p.plId)`), `:655` (`plGridHTML` already uses `esc`)
- Cause: 1.2.2's F-17 fixed "attribute values always go through `esc()`" in `plRowHTML`/`plGridHTML`, but missed `carouselHTML`, the earliest member of the same family:

```js
// app.js:628 —— 未 esc
return items.map((it) => `<div class="c-card" data-pl="${it.plId || ''}" data-id="${it.id || ''}"
// app.js:639 —— 已 esc（对照）
return `<div class="plrow" data-pl="${esc(p.plId)}"
// app.js:655 —— 已 esc（对照）
return `<div class="gcard" data-pl="${esc(p.plId)}"
```

- Reproducible: feed `plId='"/><img src=x onerror=alert(1)>'` through `carouselHTML` with `node` and the attribute closes and escapes, letting `onerror` into the DOM; through `plRowHTML` it is escaped.
- Impact: **there is no actual exploitable surface right now** — `plId` in `mapPlaylist` comes from `p.id` (a number), `plId` in `toplist` comes from `x.id` (a number), and `data-id` is `'ne_'+数字`. This is a "pit left by an inconsistent pattern": if any card ever puts an upstream string into `plId`, this is the only injection point without a guardrail. It matches this repo's known defect pattern exactly (one place fixed, the isomorphic other missed), hence low rather than info.
- Recommendation: add `esc()` to both attributes, aligning with the other two functions:

```js
return items.map((it) => `<div class="c-card" data-pl="${esc(it.plId || '')}" data-id="${esc(it.id || '')}"
```

### FA-10 [low] `cssUrl()` deletes the parentheses inside data:image/svg, corrupting the fallback cover background (currently masked by `.no-cover`)

- Location: `app/js/app.js:565-570` (`cssUrl`'s sanitizing regex), `:2240` (the only call site, `#npBg`), `:2252` (the `no-cover` class), `app/css/base.css:494` (`body.no-cover .np-bg{opacity:0}`)
- Cause: to keep `url()` from being truncated, `cssUrl` strips `(`, `)`, `"`, `\` and control characters; but the data URL built by `hashCover()` uses `encodeURIComponent`, which **does not encode `(` `)`**, so the SVG's `hsl(238,58%,44%)` is stripped in place to `hsl238,58%,44%`:

- Reproducible (node measured, already run):

```
encodeURIComponent("hsl(238,58%,44%)") = hsl(238%2C58%25%2C44%25)   ← 括号原样保留
cssUrl 结果里括号被删了吗: true
```

  That is, `#npBg`'s `background-image` is a **syntactically broken SVG data URL** that the browser discards as an invalid image.
- Impact: **currently invisible** — the `!t.cover` branch of `renderNP()` adds `body.no-cover`, and `base.css:494` sets `.np-bg`'s `opacity` to 0, which happens to mask the bad value. It is a latent pit: any change to the `.no-cover` rule (or a future attempt to make the fallback gradient visible again) leaves the now-playing page's background entirely blank.
- Recommendation: detect data URLs before sanitizing (their content is already handled by `encodeURIComponent`) and only strip newlines / quotes:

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

### FA-11 [info] `optSlider()` is zero-call dead code (`optRow` inlines the same template)

- Location: `app/js/app.js:2609-2612` (the definition)
- Cause: `optSlider(key,min,max,step,hintId)` occurs exactly once in the whole repo (a script scanned all 105 function definitions within 1-3200, and only this one has `refs=1`). Its capability is fully covered by the `<div class="sld"><input type="range" … data-opt=…>` inlined in `optRow(...)` (`app.js:2641-2676` all use the inline form).
- Impact: no functional impact; it is dead code. But it is a second implementation of "how the playback-settings panel should build a slider", and keeping it leaves the next person unsure which one to edit (the most common source of drift in this repo).
- Recommendation: delete `optSlider`. If a single entry point must be kept, do it the other way round — have `optRow`'s callers use `optSlider` to build the control instead of keeping two.

---

## Disproved (reported in the first draft, withdrawn after re-check; listed so the next round does not repeat them)

- **~~QR login's "refresh QR code" has no concurrency guard, and rapid taps start multiple poll chains~~** — **does not hold**. My first draft assumed that "wait until 800 expires, then tap twice" could start two chains, but the first line of `begin()` synchronously sets `refresh.hidden = true` (`app.js:1525`), and `refresh.hidden = false` only appears in the four branches **where every chain has already `return`ed (no longer scheduled)** (`:1541` parameter failure, `:1549` deadline timeout, `:1566` code 800, and `:1548` in the same place). Branch-by-branch check:

  | Phase | `refresh.hidden` | Can a second chain start concurrently |
  |---|---|---|
  | `begin()` entry | `true` (written synchronously) | click unreachable |
  | code 801 / 802 / poll catch | stays `true` | keeps polling, click unreachable |
  | code 800 / deadline / key failure | `false`, and already `return`ed with no timer | only one new chain can start |

  That is, **at any tappable moment there is no in-flight poll**. The mechanism is safe; withdrawn.

- **~~After backgrounding, progress freezes completely and resume rolls back to the moment of backgrounding~~** — the mechanism description was **wrong**. `visibilitychange→hidden` (`:5116`), `pagehide` (`:5118`) and `beforeunload` (`:5119`) each add one `rememberProgress(true)`, so it is not "completely frozen". The real defect is something else (**every auto-advance clears the progress to 0**), rewritten as **FA-08** per the corrected mechanism.

---

## Areas checked and clean

Points confirmed line by line with no issue found (to avoid re-auditing next round):

1. **The four quality-tier lists are genuinely unified** (`QUALITY_TIERS` / `store.ENUMS.quality` / `netease.LEVELS` / the 5 `data-q` entries in `index.html`); a script compared all four and they match exactly; before writing, `QUALITY_TIERS.some()` validates (`app.js:4957`) and blocks illegal values; `qualityLevel()` is derived from the main table (`app.js:1947-1951`).
2. **The six playback modes agree**: `MODES` (`app.js:3159-3166`) and `store.ENUMS.playMode` match item by item; when the derived `shuffle/repeat` value actually changes, `syncModeButtons()` then calls `Store.save()` (the H-2 fix is genuinely effective).
3. **The equalizer lists agree**: the presets of `EQ_PRESETS` (player.js) / `EQ_PRESETS_UI` / `EQ_NAMES` / `ENUMS.eq` are fully aligned (`custom` goes through the `eqCustom` branch, as designed).
4. **`syncSegAria()`'s dataKey dispatch is correct**: the `data-*` of each of the four groups `seg/theme/perf/q` and its call sites (`:249`, around `:423`, `:4133`, `:4135`, `:4140`) were checked one by one with no cross-group leakage; the `!hit` fallback branch is unreachable with the current four data sets (the allowlist and the DOM stay in sync).
5. **`bindSegKeys()` binds only once** (inside `bindEvents`, protected against re-entry by `boot`'s `_booted`), with no duplicate listeners; the modulo logic for arrow keys / Home / End handles both `cur<0` and `cur=0` correctly.
6. **The rest of the QR login modal is clean** (excluding FA-01): the `window.RippleQR` null check (`:1448`), a try/catch around `paint()` (`:1505-1513`), `_qrSession` calling `stop()` and clearing the timer inside `ret.then()` (`:1610-1616`), the `state.alive` re-entry guard, and `ret.then()` covering the cleanup gap when the modal has no `onClose` (`:1602-1616`) — these are all genuinely solid.
7. **`modal()` (`:6491-6557`)**: `_modalStack` push/pop is paired; `close()` is idempotent via a `closed` closure; blurring the input (L-19) and restoring focus both complete before the node is removed; the Tab trap only arms when `focusables().length` is non-empty; `#np`'s `inert` is added and removed in pairs by `openNP`/`closeNP` (`:3411`/`:3434`).
8. **`restoreLast()`'s (`:6763-7010`) takeover guard**: the sequence number increments at the very top of the function (`:6793`), all 5 places that write to the player node verify `stillMine()`, the `applyPos` closure captures `posEl` instead of reading `Player.el`, and `_restoring` is restored with `try/finally` — the two "fake fixes" from 1.2.2 are really fixed this time.
9. **`playTrack()`'s `_resolveSeq` race protection**: both paths at `:1760` and `:1766` increment it, `playOnline` verifies after the `await` (`:1851`) and in `catch` (`:1866`), and the 600ms auto-skip on `sourcefail` reuses the same sequence number (`:2129-2139`) — consistent with 1.2.2's E-04 recommendation.
10. **`loadRoamHero()`'s busy/queue mutual exclusion** (`:781-828`): `_roamHeroBusyPromise` is reset in `finally`, `queued` keeps only the last request with `.catch(()=>{})`, and there is no unhandled rejection.
11. **`ensureLyric()`'s negative cache** (`:1902-1921`): on failure it writes `[]` to avoid repeated retries; it only refreshes the UI when the current track matches; every call site has a `.catch`.
12. **The signature short-circuits in `renderHome`/`renderLibrary`/`renderQueue`**: `listSig` covers every VIP-badge input (`vip/fee/privilege.fee`), `_libGroup` and `filter` are part of the signature, and the queue signature includes `Player.track.id` — no missed repaint.
13. **`refreshSystemBars()`'s rAF coalescing + `syncSystemBars()`'s value-level idempotence** (`:259-275`, `:322-329`): `_lastBarsKey` and `_barsRaf` come as a pair, so crossings are never duplicated.
14. **`paletteFor()`'s sequence-number discarding** (`:480-492`): when tracks change quickly a stale `Image.onload` is blocked by `seq !== App._paletteSeq`; the `canvas` path has try/catch and a `mono` fallback.
15. **`toast()`'s three protections**: the `inAppToast` entry interception (`warn/check` excepted, matching the CHANGELOG wording), a 1.2s dedupe key that includes the icon type, and `TOAST_MAX=3` filtered by `:not(.out)` — no duplicate stacking.
16. **JS→HTML id reference integrity**: a script compared every `$('#…')` reference in lines 1-3200, and only `#gridView`/`#listView` are missing; both have `if (gv)`/`if (lv)` null checks plus a comment (for compatibility with old SW-cached pages), so per the instructions they do not count as defects.
17. **`#toasts` / `#toastsBottom` both exist with `role="status" aria-live="polite"`**; the four ids the desktop needs to hide — `rowMediaSession/rowNotifyQuiet/rowTestNotify/rowPerm` — all really exist.
18. **No innerHTML injection point** (for the part whose content comes from the NetEase API): the text nodes of `rowHTML`/`gridHTML`/`plRowHTML`/`plGridHTML`/`renderLibGrouped`/`renderQueue`/`renderLyric` all go through `esc()`; `artHTML` goes through `safeCover()`; `safeCoverUrl()`'s protocol allowlist blocks `javascript:`. The only unescaped attribute is FA-09.
19. **"Three lists"-style checks**: every `data-set` (16 items) is in `DEFAULTS`, every `data-opt` is in `DEFAULTS`, and `onSettingChange`'s if branches cover every setting with a side effect; every `data-*` (theme/rail/nav/page/seg/filter/scope/set/perf/q/fade) has a JS consumer. The only zero-consumer one is `data-act` (`#toplistMore` at `index.html:268`), but that button is also bound by `id` (`:4584`), so `data-act` is merely a redundant attribute and not a dead interaction.
20. **No timer leaks**: `_tickTimer` (paired on visibilitychange), `_toastBottomTimer`, `_lyricIdle`, `_liftTimers` (a WeakMap that deletes itself) and `_skipResetTimer` all have cleanup paths.
21. **`bash tests/run.sh` passes 63/63; `node --check app/js/app.js` and `node --check app/js/netease.js` are syntactically clean.**

---

## Not verified

1. **FA-01's real-device behavior was not run**: this machine has no NetEase account and no QR-scan environment, so the 803 reproduction is the equivalent verification of "the real `netease.js` + a stubbed native bridge returning 803" (the code path is deterministic, with no external dependency). Unverified: whether the Java/Rust side really had written `MUSIC_U` on that 803 response (reading the code, `NeteaseClient.post()` runs `absorbCookies(conn)` after every response, so the logic holds, but a real device was not run).
2. **FA-02 can only self-heal with a login session**: I confirmed that `invalidateHomeCaches()` has only two call sites, `:1396` and `:4935` (both inside logged-in UI), but did not exhaustively check whether some other path reaches it indirectly.
3. **FA-03's trigger frequency was not counted**: `dailyRecommend()` returning `[]` mostly happens when logged out with `personalized/newsong` and an empty upstream `result`, or when a logged-in session is downgraded by risk control. The code path is confirmed; the real frequency is unknown.
4. **FA-04 depends on the size of the candidate pool**: when `use.length === 1`, "Shuffle" could never change the track anyway; the defect holds for any `use.length >= 2`.
5. **FA-05 is static reasoning plus a node replay of the call sequence**, not confirmed by a screenshot in a real WebView. The `.sld-tip.on` transition is 0.16s, so if the browser completes compositing within the same event it may manifest as "a quick flash" rather than "completely invisible" — both are defects.
6. **FA-08 was not tested by long listening on a real device**: the mechanism is determined jointly by the order inside `player.js`'s `load()` and the `app.js:2009` listener (`currentTime` is necessarily 0 at `_emit('track')`), which is deterministic logic, but "whether the position really returns to 0 after swiping the process away" depends on whether Android delivers `pagehide` before `onDestroy` — if it does, the `rememberProgress(true)` at `:5119` still reads 0 (because the element has just changed) and the conclusion is unchanged.
7. **The CSS layer is out of scope for this part**: only the cross-check "do the classes app.js uses really exist" was done. Found that `.free` is an orphan class that JS adds but CSS never defines (only toggled on `#npLyric`, and `.np-lyricbox`'s layout does not depend on it, so it is "added but unused"); `.near` exists only in CSS while JS unconditionally sets it to false every time (a no-op). Neither is reported separately; breakpoints/occlusion/contrast belong to the CSS review part.
8. **Lines 3200-7034 of `app.js` — their bindings and consumers — were not reviewed line by line** (that is FB's scope); the line numbers in this report that fall in that range are only used to confirm "the function really has callers" (avoiding zero-call false positives).
9. **The v7+ version-information defect in `qrcode.js`** (independently confirmed by the lead: `app/js/qrcode.js:293-303` is missing BCH(18,6), and the `selfTest` claimed by the comment at `app/js/qrcode.js:17` does not exist) **is not counted in this report**, to avoid duplicating the lead's conclusion; but stacked with FA-01 it means there are two independent failures on the QR-login path: even with 803 fixed, a v7+ QR code with long content still cannot be drawn.
