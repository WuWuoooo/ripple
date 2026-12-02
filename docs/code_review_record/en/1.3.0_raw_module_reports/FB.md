# app.js Second Half (3200-7034) Review Results

Review target: `/sdcard/DSHBox/ripple` @ `4ef66f3` (1.3.0). Scope: `app/js/app.js:3200-7034` (read through line by line), cross-checked against `app/index.html` (all 841 lines read), `app/js/store.js`, `app/js/player.js`, `app/css/{base,layouts,responsive}.css`, `desktop/bridge.js`, `android/.../MainActivity.java`.
Method: line-by-line reading plus scripted comparison (220 HTML ids × 202 id references in JS, 16 `data-set` keys × DEFAULTS × `onSettingChange` branches, 6 slider min/max × `NUM_RANGE` clamping, `onSettingChange` coverage, HSV round-trip, SVG symbol × references); every key conclusion was traced back to the source to confirm the line number; no runtime DOM (no jsdom/browser on this machine), so items that involve runtime behaviour are derived from the source path and flagged as such.

## Summary

This stretch (navigation / player page / search / comments / settings binding / panels / colour picker / gestures / dialogs / Toast / progress memory) is clearly better overall than 1.2.x: the race guards (`_plSeq`/`_searchSeq`/`_resolveSeq`/`_restoreSeq`/`_roamBusy`/`_heartBusy`) are all in place, innerHTML almost always goes through `esc()`/`safeCover()`, panel open/close are paired, and the `App._seeking` short-circuit that blocks DOM writes during dragging really is implemented.

But there is **1 high item that "looks clickable but does nothing when clicked"** (the trending search chips), plus a batch of **broken state machines / three inconsistencies**: the input-field short-circuit in Esc handling makes every dialog with an input field impossible to close with Esc, Esc on the player page skips "collapse the lyrics first", the desktop build misses hiding two Android-only settings rows, 37 clickable rows on the settings page are keyboard-unreachable, a cover swipe double-swipes on consecutive swipes, and unhandled `touchcancel` leaves residual displacement on the player page. Separately confirmed that part of the 1.2.3 remediation really did land (see "Areas checked and clean").

Severity distribution: high 1, medium 6, low 4, info 2. **No blocker**.

---

## Findings

### FB-01 [high] Search page "trending" chips do nothing at all when clicked: the `[data-hot]` delegation is bound to the sibling container `#searchBody`

- Location: `app/js/app.js:4720-4730` (delegation binding), `app/js/app.js:1331` (chip rendering), `app/index.html:328-334` (DOM structure)
- Cause:
  - The trending chips are rendered by `renderSearchDefaults()` into `#hotWords` (`app.js:1328-1331`), and `#hotWords` sits inside `#searchIntro` (`index.html:328-333`).
  - `#searchIntro` and `#searchBody` are **sibling nodes** (`index.html:333` closes intro, and `334` is only then `<div id="searchBody"></div>`; I verified with a tag-stack script that the two are not nested).
  - The listener that handles `[data-hot]` lives in `$('#searchBody').addEventListener('click', ...)` (`app.js:4720`). The click happens inside `#searchIntro`, so the bubble path is `button → #hotWords → #searchIntro → .page → body`, which **never passes through `#searchBody`**, so that branch is unreachable.
  - The only two places `data-hot` appears in the whole repo are the rendering (1331) and this dead delegation (4724); `grep -rn 'data-hot' app/` finds no third one; the `document`-level click delegation (`app.js:4483`) only recognises `[data-pl]`, `#libList [data-album]/[data-artist]`, `[data-id]`, and the chip matches none of the three, so it ends in `if (!card) return;` and returns immediately.
  - Corroboration: when 1.2.3 fixed B-1 the trending/recommended blocks were moved wholesale out of `#searchBody` (the comment at `index.html:321-327` gives the reason: `doSearch` replaces everything via `innerHTML`, which would wipe them), and **the move missed updating the host of these two delegations**.
- Reproducible: open the app → bottom "Search" → clear the input box to get back to the default page (trending: Jay Chou / No Party for Cao Dong / City Pop / Chen Li / Lofi / Piano) → tap any hot word. Expected: fill it into the search box and search. Actual: the input box does not change, the result area does not change, no toast, only the chip's `:active` scale feedback, which reads as "the app froze".
- Impact: all six of the most prominent entry points on the first screen of the search page are dead, and these are the first elements a new user is most likely to tap; `#searchClear`/`#searchScope` both work normally, so users lean towards "search is broken" rather than "these buttons are broken".
- Recommendation: attach the delegation to `#searchIntro` (or add a rule to the `document`-level delegation). Minimal change:

```js
// app.js:4720 起，把宿主从 #searchBody 换成一个同时包含两者的容器
const searchPageEl = $('.page[data-page="search"]');
if (searchPageEl) {
  searchPageEl.addEventListener('click', (e) => {
    const more = e.target.closest('#searchMore');
    if (more) { if (!more.disabled) loadMoreSearch(); return; }
    const hot = e.target.closest('[data-hot]');
    if (hot) {
      $('#searchInput').value = hot.dataset.hot;
      $('#searchClear').hidden = false;
      doSearch(hot.dataset.hot);
    }
  });
}
```

(Keeping the one on `#searchBody` is harmless too, but having both makes a further drift easy — recommend keeping only one and writing in the comment that "trending lives in the intro area, more lives in the body area, and their common ancestor is .page".)

---

### FB-02 [high] Every dialog with an input field cannot be closed with Esc: the `INPUT` short-circuit in the global keydown runs before the `Escape` check

- Location: `app/js/app.js:5122-5171` (global keydown), `app/js/app.js:6552-6554` (`modal()` auto-focuses the input field)
- Cause:
  ```js
  // app.js:5131-5134
  const t = e.target;
  const tag = (t && t.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // ← 先返回
  ...
  if (e.key === 'Escape') { const mt = modalTop(); if (mt) { mt.close(null); return; } ... }  // app.js:5152
  ```
  `modal()` at `app.js:6552-6553` does `setTimeout(() => inp.focus(), 120)` and pushes focus into the dialog's input field. So:
  - `promptDialog()` ("Add from link" `app.js:4623`, "NetEase API address" `app.js:5039`) — the focus is on the `INPUT` the moment the dialog opens, Esc is swallowed by 5133, and the block at 5152 never runs.
  - The comment box `#cmtInput` (`app.js:4816`) likewise ignores Esc while focused.
  - Every `<input type="range">` on the settings page (volume/speed/glass strength/lyric font size…) behaves the same while focused.
  The comment (5142-5150) explicitly claims that "no second copy is written here, the `__rippleBack` decision is reused" and that "pressing Esc in the dialog state does nothing at all" is an **already fixed old problem**, but the position of the short-circuit makes it fail wholesale for "dialogs with an input field".
- Reproducible (desktop / with a keyboard): Library → "Add from link" → the dialog appears (the caret is already in the input) → press Esc. Expected: the dialog closes (same as "Cancel"). Actual: nothing at all happens; you can only tap "Cancel" or click the backdrop with the mouse. (`confirmDialog` has no input field and the focus lands on a `BUTTON`, so that one closes — which is exactly why this went unnoticed for so long.)
- Impact: Esc is the most basic close gesture on desktop (the main delivery target of 1.3.0); having "half the dialogs respond to Esc and half not" is more confusing than none responding. `__rippleAndroid back` is unaffected (Java calls `__rippleBack` through `evaluateJavascript`, not keydown), so the back key on the phone is fine — this is a **desktop-only defect**.
- Recommendation: move the `Escape` check ahead of the input short-circuit (Esc is never consumed by an IME in any input field), and `preventDefault` before swallowing it:

```js
// app.js:5131 之前插入
if (e.key === 'Escape') {
  const mt = modalTop();
  if (mt) { e.preventDefault(); mt.close(null); return; }
  // 面板/播放页的优先级仍交给下面那段，先把遮罩收掉
  const sheet = $('.np-sheet.on');
  if (sheet) { e.preventDefault(); __rippleBack(); return; }   // 复用同一套判定，见 FB-03
}
const t = e.target;
const tag = (t && t.tagName) || '';
if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
```

---

### FB-03 [medium] Esc on the player page skips "collapse the lyrics first": the comment claims it "reuses the `__rippleBack` decision", but it is a copy of a third implementation

- Location: `app/js/app.js:5152-5170` (Esc branch) vs `app/js/app.js:3345-3390` (`__rippleBack`)
- Cause: the priority order in `__rippleBack` is modal → panel → **expanded lyrics (`collapseLyric`)** → player page (`closeNP`) → search box blur → twice to exit. The Esc branch only does modal → panel → `closeNP()`, **missing the `expanded` step and also missing the `#searchInput` blur**. Yet the comment at 5142-5146 says "no second copy is written here, the `__rippleBack` decision is reused directly" — comment and implementation disagree, and this is the same class of mistake as 1.2.3's "the same list copied three times" (one priority order copied twice, one copy short of a step).
- Reproducible (desktop): player page → tap the three lyric lines to expand (`#npLyricMini`, `app.js:4851`) → press Esc. Expected: collapse the three lyric lines first (consistent with the back key). Actual: the whole player page is dismissed, and the lyric expanded state is wiped by the incidental `collapseLyric()` inside `closeNP()`, so the user loses their place.
- Impact: the semantics of Esc on desktop differ from the Android back key — one UI with two behaviours; and "press Esc while reading the expanded lyrics" is one of the most common operations (the instinct for leaving the lyric focus mode is Esc).
- Recommendation: delete this copy and call `__rippleBack()` directly, handling only whether it closed something:

```js
if (e.key === 'Escape') {
  // 返回键与 Esc 共用同一套优先级（模态框 → 面板 → 歌词 → 播放页 → 搜索框）
  const r = window.__rippleBack();
  if (r === 'handled') return;
  // 'exit' 不适用于 Esc：什么都不做，别把「再按一次退出」带到键盘上
}
```
(`__rippleBack` pops "press back again to exit" and returns `'handled'` when "nothing is open", so Esc landing in an empty state would add one extra bottom hint. If you do not want that, give `__rippleBack` a `dryRun` parameter, or call it only when any of `modalTop()/  .np-sheet.on / #np.expanded / #np.open` exists.)

---

### FB-04 [medium] The "dynamic cover colour" toggle does not take effect immediately: `onSettingChange` has no branch for it, and `paletteFor` is never called again

- Location: `app/index.html:409` (the toggle `data-set="dynamicColor"`), `app/js/app.js:4978-4989` (generic toggle binding), `app/js/app.js:5211-5267` (`onSettingChange`), `app/js/app.js:457-462` (`paletteFor`'s signature short-circuit)
- Cause:
  - The toggle click goes through the generic handler at 4978: writes `S()`, calls `applyVars()`, calls `onSettingChange(k, v)`.
  - `onSettingChange`'s branches only cover `speed/volume/normalize/gapless/notifyQuiet/sbLyric/apiBase/showLyric/lyricSize/lyricOffset/showTrans/compactList/glassBlur/animSpeed/mediaSession` (a scripted comparison of the 16 `data-set` keys; `dynamicColor` and `inAppToast` have no branch; the latter is harmless because `toast()` reads `S()` directly).
  - What actually decides the primary colour is `paletteFor()`, and it only has 7 call sites: `__rippleSystemTheme`(204), `Player.on('track')`(2010), `cycleTheme`(4343), `#themeSeg`(4947), auto theme change/visibility(5179/5189), `restoreLast`(6879/6996). **The user flipping `dynamicColor` is not on any of these 7 paths.**
  - So after "turning off dynamic cover colour" the primary colour stays at the current cover's colour until the track changes / the theme is switched / the app restarts; "turning on" is the same (it stays fixed purple until a restart).
- Reproducible: play a song (wait for the primary colour to follow the cover) → Me → Interface → turn off "Dynamic cover colour". Expected: the primary colour returns to the default purple immediately. Actual: the UI primary colour does not change at all until the next track.
- Impact: a setting where "you change it and see no difference" makes users believe the toggle is fake; and the selling point of this toggle is precisely the visual difference, so it damages trust more than a harmless setting.
- Recommendation:

```js
// onSettingChange 里补一条（注意 paletteFor 有 sig 短路，改完 dynamicColor 后 sig 会变，能正常重算）
if (k === 'dynamicColor') { paletteFor(Player.track || { title: 'ripple', artist: '' }); }
```
(If `Player.track` is empty, passing the dummy object matches the existing style at 4947, and `coverOf` inside `paletteFor` falls back.)

---

### FB-05 [medium] Hiding phone-only settings on desktop misses the two "status bar lyrics" rows: flipping the toggle shows "needs overlay permission" with no way to grant it

- Location: `app/js/app.js:4191-4200` (the hide list has only 4 rowIds), `app/index.html:466-475` (`data-set="sbLyric"` and `#rowSbTune`), `app/js/app.js:5226-5237` (the `sbLyric` failure rollback), `desktop/bridge.js` (no `showLyricOverlay` anywhere)
- Cause:
  - Item 8 of 1.3.0 claims "desktop hides phone-only settings"; the implementation is `isDesktop` + 4 rowIds (`rowMediaSession/rowNotifyQuiet/rowTestNotify/rowPerm`). The criterion itself is right (the lead already verified it; I will not repeat).
  - But **the "status bar lyrics" toggle row (`index.html:466-470`) and the "status bar lyrics style" row (`471-475`, `#rowSbTune`) are equally Android-only**: `sbNative()` requires `RippleNative.showLyricOverlay` (`app.js:5541-5544`), and `desktop/bridge.js` has no such method in the whole file (it is a `LyricOverlay` overlay window needing `SYSTEM_ALERT_WINDOW`).
  - The consequence chain (flipping this toggle on desktop): `S().sbLyric=true` → `onSettingChange('sbLyric')` → the guard `!(window.RippleNative && canDrawOverlay && canDrawOverlay())`; the desktop bridge **does** have `canDrawOverlay()` and it always returns `false` → the guard fires → rollback `sbLyric=false` + `toast('需要悬浮窗权限', ...)` + `requestOverlayPermission()` (a no-op in the bridge that returns false). All the user sees is "needs overlay permission", but on Windows/Linux there is no such permission to grant at all.
  - The `#sbHint` in the same group already honestly shows "APK only" (`app.js:5637-5639`), so the author knew it was unavailable — they just did not add it to the hide list.
- Reproducible (desktop): Me → lyrics group → flip "Status bar lyrics" → the toggle springs back, the "needs overlay permission" toast appears → tap "Status bar lyrics style" → the panel opens but every control in it does nothing to a native overlay (`applySbOverlay` returns immediately because `showLyricOverlay` does not exist, and `#sbHint` shows "APK only").
- Impact: exactly the same class as the remediation goal of CHANGELOG item 8 ("leaving it there only makes people think it is broken"); this is a **missed remediation item**, not a new problem. `#rowSbTune` is worse — it does not even show a hint, it just opens a no-op panel.
- Recommendation: add both rows to the same list (note `#rowSbTune` is in the lyrics group, not the notification group, so collect by id rather than hiding by group):

```js
// app.js:4192 的数组补两项
[
  'rowMediaSession', 'rowNotifyQuiet', 'rowTestNotify', 'rowPerm',
  'rowSbLyric',      // ← 需要先在 index.html:466 那行加 id="rowSbLyric"
  'rowSbTune',
].forEach((id) => { const row = document.getElementById(id); if (row) row.hidden = isDesktop; });
```
(The row at `index.html:466` has no id right now, so it must be added first. An easier alternative: add `data-desktop-hide` to these two elements and loop over `$$('[data-desktop-hide]')` — the list is read from the DOM, so adding more later will not forget a spot again.)

---

### FB-06 [medium] The 37 clickable `.set-row` elements on the settings page are all plain `div`s: no `tabindex` / `role`, unreachable by keyboard and screen reader

- Location: `app/index.html` (`class="set-row"` appears 37 times, `role="button"` appears **0** times in the whole file); bindings at `app/js/app.js:4595`(rowImport), `4622`(rowSheet), `4677`(except plBack), `4798-4809`(backdrop/close), `4806`(rowSbTune), `4920`(acctRow), `5032`(rowTestNotify), `5033`(permVal), `5034`(rowApiBase), `5048`(rowApiTest), `5049`(rowRefreshLike), `5050`(rowLogout), `5058`(rowClearHistory), `5067`(rowReset), `5111`(rowLog), `5112`(rowAbout), `5017-5022`(eqVal)
- Cause: 1.2.3's accessibility remediation added `role="button" tabindex="0"` to list rows/cards (`rowHTML`/`gridHTML`/`carouselHTML`/`plRowHTML`, `app.js:607-608,620-621,628-629,639-640`) and a global delegation that synthesises a click on Enter/Space (`app.js:4471-4481`), **but that delegation's selector only recognises `.row/.gcard/.plrow/.c-card/[role=button]`**, which `.set-row` is not; and none of the 37 settings rows in `index.html` has any `tabindex`. Toggles (`<button class="sw">`) and sliders (`<input range>`) are focusable themselves, so "everything you can Tab to is a control, everything you cannot click is a row" — which conveniently excludes half of the settings page from the accessibility tree.
  - Script check: `grep -c 'class="set-row"' app/index.html` = 37; `grep -c 'role="button"' app/index.html` = 0.
- Reproducible (desktop / external keyboard): Me → press Tab repeatedly. Focus only hops between the three `#themeSeg` buttons → the toggles → the sliders → the quality buttons; "Import music from phone", "Add from link", "API address", "Test connection", "Sync liked songs", "Log out of NetEase", "Clear imported", "Clear play history", "Restore defaults", "App log", "About" are all unreachable (they only work with a mouse click). A screen reader likewise cannot tell these rows are buttons.
- Impact: the settings page is the page with the densest set of feature entry points, and 17 of them are actions where **only the row itself is clickable** (no child button); for keyboard users those actions do not exist. Directly related to 1.2.3's explicit accessibility theme; this is incomplete remediation coverage.
- Recommendation: do both (doing only one gives "you can Tab there but Enter does nothing"):

```html
<!-- index.html：给可点击的设置行加语义 -->
<div class="set-row" id="rowImport" role="button" tabindex="0">
```
```js
// app.js:4475 的选择器补上设置行
if (!t.matches('[role="button"][tabindex], .row[tabindex], .gcard[tabindex], .plrow[tabindex], .c-card[tabindex], .set-row[tabindex]')) return;
```
(Hand-editing 37 places is easy to miss; recommend scripting it: batch-replace `<div class="set-row" id="rowXxx">` with a form carrying `role/tabindex`, or convert to `<button class="set-row">` + CSS `text-align:left`. Note `#acctRow` is inside the `.acct` card and `#libCount`/`#plBack` have a different shape, so check those separately.)

---

### FB-07 [medium] The `#np` gesture never handles `touchcancel`: after a system interruption the player page keeps a residual `translateY` offset and `_cvActive` gets stuck too

- Location: `app/js/app.js:6333-6397` (`#np` only has `touchstart`/`touchmove`/`touchend`), vs `app/js/app.js:2424-2427` (the lyric area **does** have `touchcancel`), `app/js/app.js:6371-6374` (writes an inline transform)
- Cause:
  - Swipe-down-to-close writes the gesture offset as inline style: `np.style.transform = translateY(dy); np.style.transition='none'` (6372-6373), and the reset happens **only** on `touchend` (6391-6392).
  - On "notification shade pulled down, edge back gesture, incoming call, system gesture takeover, multi-finger interruption" the browser fires `touchcancel`, **not** `touchend`. There is no `touchcancel` listener on `#np` → the offset stays, and `dragging` remains `true` while `_cvActive/_cvArmed` keep their state.
  - In the same file the lyric area (`box.addEventListener('touchcancel', ...)` 2424) and the colour picker (`pointercancel`) both handle it, which shows this was **an omission** rather than a deliberate saving.
- Reproducible (real device): player page → drag down a little from the top (do not release) → pull down the system notification shade / trigger the edge back gesture → return to the app. Expected: the player page goes back into place. Actual: it stays at the half-swiped position (`translateY(Npx)`) and needs another tap/swipe to reset (only `touchend` 588-592 clears it).
- Impact: visually it looks like "the player page is stuck"; if `_cvActive` is stuck, the next vertical swipe is treated as a horizontal cover drag (the priority branch at 6370), giving the illusion that "swiping does not track the finger". Occasional, but state pollution every user will eventually see.
- Recommendation: extract one reset function shared by the three entries:

```js
const resetNpGesture = () => {
  dragging = false; _cvActive = false; _cvArmed = false; onCoverStart = false; fromTop = false;
  np.style.transition = ''; np.style.transform = '';
};
np.addEventListener('touchcancel', resetNpGesture, { passive: true });
// 顺便：touchend 里也是同一段（6391-6392），改成调它，减少下一次漂移
```

---

### FB-08 [medium] The 230ms delay in cover-swipe track switching has no sequence guard: two fast swipes skip two tracks, and the first reset overwrites the second drag

- Location: `app/js/app.js:6308-6331` (the commit branch of `_cvEnd`), `app/js/app.js:6383-6388` (`touchend` calls `_cvEnd`)
- Cause:
  ```js
  if (commit) {
    _cv.style.transform = ...; _cvPeekAt(0, 1);
    setTimeout(() => {                       // ← 230ms 后才真正切歌 + 复位
      try { _cvSign === 1 ? Player.next() : Player.prev(); } catch (e) {}
      _cv.style.transition = 'none';
      if (_cvPeek) _cvPeek.style.transition = 'none';
      _cv.style.transform = '';              // ← 无条件复位
      _cvPeekAt(_cvSign * gap, 0);
      void _cv.offsetWidth;
    }, 230);
  }
  ```
  Two quick swipes (both past the 30% threshold) queue two `setTimeout`s: the first switches to the next track and resets at T+230; the second switches another track at T+~300 (the user only swiped the cover twice, but `Player.next()` is called twice, and the `_cvBegin`-set `_cvSign`/`_cvW` is also read by the first callback — `_cvSign` is a shared variable, not a per-gesture snapshot). The symptom is "one continuous swipe skips 2 tracks", and the transform of the second drag is wiped by the first callback (the cover snaps back instantly).
  - Compare how other async paths in the same file do it: `_resolveSeq` (`app.js:1680-1690`), `_plSeq` and `_restoreSeq` all have sequence guards; only this one does not.
- Reproducible (real device / desktop touchscreen): on the player page swipe quickly left then right (no pause in between); watch how many tracks are skipped and whether the cover animation is interrupted. Or press and drag the cover past the threshold, release, then swipe again immediately.
- Impact: consecutive swipes are the natural operation for "I want to skip several tracks", and exactly here they get amplified into double skips; the track may have already changed while the cover/title still show the previous one (the `_cvBegin` of the second gesture gets a `_cvNeighbor` based on `Player.index`, so if the first track has not really advanced yet the preview image is computed from stale state → preview image and the finally played track disagree).
- Recommendation: add a sequence number to the gesture and only reset when it is still "this gesture":

```js
let _cvSeq = 0;
function _cvEnd(commit) {
  const my = ++_cvSeq;
  ...
  if (commit) {
    const sign = _cvSign, w0 = _cvW;          // 快照，别在回调里读共享变量
    setTimeout(() => {
      if (my !== _cvSeq) return;              // 已被新手势接管：这次结果作废
      try { sign === 1 ? Player.next() : Player.prev(); } catch (e) {}
      _cv.style.transition = 'none';
      if (_cvPeek) _cvPeek.style.transition = 'none';
      _cv.style.transform = '';
      _cvPeekAt(sign * (w0 + 14), 0);
      void _cv.offsetWidth;
    }, 230);
  }
}
```

---

### FB-09 [medium] The sleep timer's subtitle contradicts the real state for long stretches: `#sleepHint` has a single write site, and neither restart nor expiry updates it

- Location: `app/index.html:560` (`<span id="sleepHint">关闭</span>`), `app/js/app.js:5027-5031` (the only write site), `app/js/app.js:4209` (`syncSettingsUI` only writes `#sleepVal`), `app/js/player.js:899-930` (`restoreSleep` does change `sleepMin`)
- Cause:
  - The "Sleep timer" row has two display slots: the main value `#sleepVal` (`app.js:4209`, refreshed by `syncSettingsUI` every time) and the subtitle `#sleepHint`. **`#sleepHint` is written only once** inside `cycleSetting`'s `after()` (5030); `syncSettingsUI`, `restoreSleep` and timer expiry (`player.js:918-925` sets `sleepMin` to 0) all leave it alone.
  - So both paths produce a self-contradiction: ① kill the process with a timer set and reopen → `restoreSleep` changes `sleepMin` to the remaining minutes (player.js:917), `syncSettingsUI` makes the main value show "42 min ›", while the subtitle stays at the HTML initial value "Off"; ② the timer expires and auto-pauses (`sleepMin`→0) → the main value goes back to "Off ›" while the subtitle still says "pauses after 60 min".
  - Compare the comment on `#sleepVal` (`app.js:5026` "README says 15/30/60/90, actually only up to 60, filled in here"): the author knew the two pieces of copy on this row must be maintained together, but only maintained one.
- Reproducible: set the sleep timer to 15 minutes → kill the app → reopen → Me → Playback. The "Sleep timer" main value shows the remaining minutes while the subtitle still says "Off". (Or wait for expiry and come back: the subtitle still says "pauses after N min".)
- Impact: the same settings row simultaneously claims "on" and "off", so the user cannot tell whether the timer is in effect; this kind of contradiction hurts more than simply not showing anything (users will set it again, changing the timer to restart from now).
- Recommendation: fold this row's copy into `syncSettingsUI` (written in the same place as `#sleepVal`, so the two cannot drift):

```js
// syncSettingsUI 内，4209 那两行旁边
$('#sleepVal').textContent = (s.sleepMin ? s.sleepMin + ' 分钟 ›' : '关闭 ›');
const sh = $('#sleepHint'); if (sh) sh.textContent = s.sleepMin ? s.sleepMin + ' 分钟后暂停' : '关闭';
// 然后删掉 app.js:5030 那次重复写入
```

---

### FB-10 [low] The colour picker's 2D area attaches a new `pointermove/up` pair on every `pointerdown`: `setPointerCapture` throws, and once the pointer leaves the element the listeners accumulate forever

- Location: `app/js/app.js:5960-5987` (`#pickSV`), `5996-6008` (`#pickHue`, homologous)
- Cause: `pointerdown` calls `addEventListener('pointermove'|'pointerup'|'pointercancel', ...)` and removes them only in `up`. The comment itself admits `setPointerCapture` can throw ("throws in some environments (including synthetic events)"). Once capture fails and the user releases outside the element, `pointerup` is never dispatched to this element → the three listeners stay on `#pickSV` forever; the next press adds another set. Repeated colour picking in the same session makes the `move` handlers grow linearly (every move runs `pick` N times). `#pickSV` itself is not rebuilt every time (`renderPicker` swaps the innerHTML of `#pickBody`, and `#pickSV` is replaced along with it — accumulation only happens when "you keep operating while the picker stays open and never once release successfully", hence low).
- Reproducible (desktop): open any colour picker → press in the colour field and **drag outside the element to the window edge** before releasing → press once more → observe (needs the DevTools Event Listeners panel, or without DevTools watch for ghosting/lag when dragging).
- Impact: dragging in the colour picker gradually gets sluggish (one move triggers several redraws), and only under unusual gesture combinations.
- Recommendation: use pointer capture's `lostpointercapture` as a fallback cleanup, or attach to `window` with `once` semantics:

```js
const pick = (e) => { ... };
const onMove = (ev) => pick(ev);
const onUp = () => {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
};
sv.addEventListener('pointerdown', (e) => {
  pick(e);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
});
```

---

### FB-11 [low] `renderSbTune` interpolates `sbColor`/`sbFillColor` raw into the `style` attribute and `<code>`: polluted localStorage can inject an attribute

- Location: `app/js/app.js:5694-5754` (template), `app/js/app.js:5765-5774`; value source `app/js/store.js:120-145` (`sbColor` has no format check, `typeof def === 'string'` is enough to accept it)
- Cause: every interpolation outside `SB_COLORS` skips `esc()`:
  ```js
  `<button data-hex="${hex}" class="..." style="--c:${hex}">`      // hex 来自常量，安全
  `style="--c:${s.sbColor || '#FFFFFF'}"`                          // ← 未转义
  `<code id="sbColorHex">${(s.sbColor || '#FFFFFF').toUpperCase()}</code>`  // ← 未转义
  `style="--c:${s.sbFillColor || '#7DE3D0'}"`                       // ← 未转义
  ```
  `coerceSettings` (`store.js:186-204`) only checks `typeof v === 'string'` for string items and does not validate the format; `sbX/sbY` have numeric clamping and `sbSize/sbAlpha` have ranges, but the two colour strings have nothing. If localStorage is written with a value like `x" onmouseover="..."`, `renderSbTune` (called when the panel opens) splices it into an attribute position.
  **Reachability note**: nothing on the network side can get here — the only write sites of `sbColor` are the `SB_COLORS` constant (5808) and the `#RRGGBB` produced by the hand-rolled picker (6038). So this is a "local data pollution injection surface", on the same level as the threat model listed in the `store.js` comment (manual edits, leftovers from old versions), **not an XSS reachable through the NetEase cloud API**.
- Reproducible: in DevTools run `Store.state.settings.sbColor='x" style="background:red'; Store.save()` → open the status bar lyrics style panel → the colour swatch style is injected.
- Impact: same-origin scripts could do much more anyway, so the practical risk is low; but this kind of "the only string that bypasses `esc()`" is exactly the theme of the F-17/H-14 cleanup round, and leaving one behind means it gets checked again next round.
- Recommendation: put colour strings through a format allowlist plus `esc()`:

```js
const safeHex = (v, dflt) => /^#[0-9a-f]{6}$/i.test(String(v || '')) ? v : dflt;
// 模板里
style="--c:${safeHex(s.sbColor, '#FFFFFF')}"
<code id="sbColorHex">${esc(safeHex(s.sbColor, '#FFFFFF').toUpperCase())}</code>
```
(An easier option: add a `^#[0-9a-fA-F]{6}$` check for `sbColor`/`sbFillColor` in `coerceSettings` in `store.js` and fall back to the default on bad values — one place to close it, and every consumer is safe.)

---

### FB-12 [info] Dead code and stale comments (within this stretch)

- Locations and evidence:
  1. **`mediaNative()` is a dead function**: `app/js/app.js:6072-6075` has only the definition. `grep -rn 'mediaNative' .` finds only the definition line in the 3 copies of app.js across the repo (source / `android/.../assets/www` / `desktop/dist`), **with no callers**, and there is no dynamic concatenation like `window['media'+'Native']` (I searched both the `media[` and the string-concatenation wording). `pushMediaState`(6079) in the same file uses its own `typeof N.mediaState === 'function'` check, so that function is entirely redundant.
  2. **`App._vp` is written but never read**: `app.js:3323` writes `{w,h,dpr}`, and `grep '_vp'` across the repo finds this one write and zero reads. The comment on `__rippleViewport` (3318-3319) says "keeping it means less bridge surgery later when picking quality by physical pixels" — that is a deliberate reservation, but the `dpr` in parentheses has no consumer at all, which conflicts with the "no dead code" orientation (1.2.3 deleted three bridge methods on the grounds of "delete it if the frontend never calls it").
  3. **`winInfoText()`'s layout wording is stale**: `app.js:6597-6599` outputs `railW > 0 ? '竖排导航' : '底部导航'`. 1.3.0 has already replaced the wide-screen "vertical capsule" with a collapsible left navigation bar (CHANGELOG 1.3.0 section 3), yet this still calls it "vertical nav". This line exists for user troubleshooting (the long comment at `3298-3311` stresses that it must use "the final value computed from CSS, and the criterion must not be rewritten"), and wrong copy makes the troubleshooter think it is still the old form.
- Reproducible: desktop → Me → App log → the first line shows "viewport … · vertical nav · content max 1240px".
- Recommendation: delete 6072-6075; either use `_vp` or delete it (if kept, state in the comment "currently has no consumer"); change 6598 to `railW > 0 ? '左侧导航' : '底部导航'`.

---

## Areas checked and clean

1. **id / event delegation consistency**: a scripted comparison of all 202 id references in `app.js` (`$('#x')`/`$$('#x')`/`getElementById`/`querySelector('#x')`) against the 220 static ids in `index.html` plus the ids generated dynamically by JS found **only `gridView`/`listView` missing**, and both have null guards at `app.js:956/963` with a comment saying "compatible with old cached pages" — a deliberate backward-compatibility measure, not a bug.
2. **`[data-set]` three-way consistency**: all 16 `data-set` keys in `index.html` exist in `store.js`'s `DEFAULTS` (scripted comparison, 0 missing); `applyVars`/`onSettingChange` cover everything except `dynamicColor` (see FB-04) and `inAppToast` (`toast()` reads it directly, no branch needed).
3. **Slider min/max vs `NUM_RANGE` clamping**: `glassBlur 0~40`, `lyricSize 11~19`, `volume 0~1` are **identical value by value** to the clamp ranges; `animSpeed`(0.5~1.6 vs 0.4~2.5), `speed`(0.75~1.5 vs 0.5~2), `lyricOffset`(-2~2 vs -10~10) have **clamp ranges wider than the UI** (the UI is a subset, so there is no "selectable in the UI but truncated on save" value loss), which is the right direction and is not reported.
4. **Panel open/close are paired**: `openQueue/closeQueue`, `openComments/closeComments`, `openEQ/closeEQ`, `openOptSheet/closeOptSheet`, `openSbTune/closeSbTune`, `openColorPicker/closeColorPicker` all toggle "backdrop `.on` + panel `.on`" together; backdrop click, close button, `.grab` pull-down (Pointer Events, with `pointercancel` and `setPointerCapture`), back key and Esc are all present as five close paths (the Esc input-field problem is FB-02).
5. **Race guards**: `_plSeq` (playlist detail, including the H-1 fix that does not clear `App._plCurrent` on failure and the double check on cache refill), `_searchSeq`/`_searchSession` (search pagination, including "clear the session when the query changes" and discarding stale results), `_resolveSeq` (online resolution, avoiding A/B out-of-order), `_roamBusy`/`_heartBusy` (mutual exclusion on the continuation queue), `_restoreSeq`+`_restoring`+`_restorePending` (cold-start restore and user takeover, with `applyPos` additionally capturing the element in a closure) — all really implemented, and comments match the code.
6. **innerHTML injection**: in this stretch all data coming from NetEase Cloud or the user goes through `esc()` or `safeCover()` (comments `esc(c.user)/esc(c.content)`, avatars `safeCover(c.avatar)`, `e.message` also escaped, queue/row/card ids all escaped; `safeCoverUrl` only allows http/https/relative/`data:image`). The only miss is the local settings string `sbColor` (FB-11, not network-reachable).
7. **Desktop criterion**: `app.js:4191` uses `RippleNative.platform === 'desktop'` rather than capability probing (consistent with the lead's verification; I did not re-dispute it); `desktop/bridge.js:103` really does provide this field, and the Android side has no such field → `undefined` does not hide.
8. **Three 1.3.0 remediation items really landed** (re-checked once against the locations the lead gave, not re-reported): `inAppToast: true` (`store.js:37`, comment carries the date and reason), the third lyric line centred, the collapsed-state logo centred.
9. **Toast channel**: the entry short-circuit for `inAppToast` correctly exempts `warn`/`check` (`app.js:6684`), the dedupe key includes type (L-15), the stack caps at 3, the bottom channel is single-item and matches the dock hint's 2500ms window and the `_exitHintAt` decision.
10. **`modal()` state machine**: `_modalStack` push/pop, idempotent `closed`, `blur()` before `remove()` (L-19), focus restoration, `role=dialog`/`aria-modal`/`aria-labelledby`, the Tab focus trap, backdrop-click close, and the `data-ok`/`data-cancel` two-button setup — all present.
11. **Progress memory**: `rememberProgress`'s `_restorePending` gate, `PROGRESS_EVERY=12000`, `saveProgress` writing only 4 fields, and the `dt<40` filter that holds off all match the comments; `App._seeking` short-circuiting `updateTimes`'s progress write during dragging (including the `_lastPct` sync) is also correct.
12. **HSV colour conversion**: measured round-trip `hexToHsv → hsvToHex` for the seven colours `#FFFFFF/#7DE3D0/#000000/#FF0000/#808080/#123456/#B3A2FF` is **equal in every case**, with no precision loss.
13. **Panel stacking CSS**: `#pickMask:88 / #pickSheet:89` is above the generic `80/81`, and the `html:has(...)` glass degradation rule covers all 4 layer combinations — the colour picker really can sit above the status bar lyrics panel.

## Not verified

1. **Runtime behaviour could not actually be run**: this machine has no jsdom and no usable Chrome/WebView instance (`require('jsdom')` fails), so the "click/keypress/gesture" conclusions in FB-01/02/04/07/08 are all derived statically from "DOM structure + delegation host + event bubble path", **with no real event-replay evidence**. Among them FB-01's DOM sibling relationship was verified with a tag-stack script and grep confirmed there is no third `[data-hot]` handler, so it has the highest confidence; FB-07/08 depend on the `touchcancel` timing and swipe speed on a real touchscreen, so they are "code path certain, trigger frequency unknown".
2. **Timing coupling between the `#np` gesture and `--dur-ani`**: the 230ms in `_cvEnd` is hard-coded, while `--dur-ani` is scaled by the "animation speed" setting (`app.js:395`, `Math.min(0.3, 0.3/k)`). At speed 0.5× the CSS transition becomes 0.3s (capped) while JS still resets at 230ms — whether the two are out of step (reset before the transition ends, causing a dropped frame) needs actual frame-time measurement; I only confirmed that numerically 230ms < 300ms means overlap exists, without verifying the visual consequence.
3. **The native contract of `#rowTestNotify`/`#permVal`/`requestPerm`**: the Java implementations of `requestNotifyPermission`, `notifyGranted`, `notify(...)` belong to the AND section's review scope; I only judged by bridge signature existence (the `typeof === 'function'` guards are all there) and did not check whether the Java-side behaviour matches the frontend's assumptions.
4. **The per-frame exception cost of the missing desktop `mediaProgress`**: the lead has already confirmed "there is a `mediaState` guard + try/catch → no crash, just one exception per second". I re-checked that the guard order at `app.js:6079-6110` is indeed so (`typeof N.mediaState === 'function'` at 6081, `mediaProgress` at 6098 inside try), and agree it is low and should not be its own item — the only addition is: on desktop `mediaState` returns `false` while `mediaProgress` is undefined, which means **the first push of every track goes straight to the `mediaState` placeholder implementation at 6103 and does `Log.add('MEDIA', ...)` once**, so frequent track switching gets that placeholder call spamming the log (`Log` has a capacity cap, so it is noise, not a fault).
5. **The missing `pointerup` removal in `#pickHue`** (the second homologous site of FB-10): the structure is copied exactly, I consider the same leak given the code is homologous, and did not construct a separate reproduction.
