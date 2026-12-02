# Core Layer (player/store/netease/lrc/log/perf/sw) Review Results

- Review target: `/sdcard/DSHBox/ripple` (git HEAD `4ef66f3`, version 1.3.0)
- Review scope: `app/js/player.js`(937), `store.js`(657), `netease.js`(665), `lrc.js`(97), `log.js`(130), `perf.js`(188), `app/sw.js`(111), cross-checked against `app/index.html`, `app/js/app.js` (relevant call sites), `server.js` (the corresponding endpoints), `tests/`, CHANGELOG 1.2.3/1.3.0
- Method: line-by-line reading + going back to the source to confirm line numbers; stubbed `window/localStorage/Audio/AudioContext/fetch` with `node` and measured the state machine there (scripts in `/tmp/ripple-review-1.3.0/h*.js`); `bash tests/run.sh` measured 63/63; `git show`/`git diff` compared 1.2.2(`69ffb29`), 1.2.3(`e3f1cd2`) and HEAD against the reality of the claimed remediation
- Conclusion: **1 blocker** (the QR-code login that 1.3.0 pushes hardest necessarily fails because the status-code check is missing 803, measured with node), plus 2 high (gapless does not take effect at all for consecutive tracks of the same type; element src reuse makes resetting the playback position fail), 7 medium, 9 low, 4 info. 1.2.2's E-01/E-02/E-03 and SW-01 were re-checked this round and are **all real fixes**.

## Summary

| Severity | Items |
|---|---|
| blocker | 1 (CORE-01) |
| high | 2 (CORE-02, CORE-03) |
| medium | 7 (CORE-04~CORE-07, CORE-17, CORE-20, CORE-21) |
| low | 9 (CORE-08~CORE-11, CORE-15, CORE-16, CORE-18, CORE-19, CORE-22) |
| info | 4 (CORE-12~CORE-14, CORE-23) |
| **Total** | **23** |

Fix first: **CORE-01** (QR-code login fails 100% of the time, one line adding 803 is enough), **CORE-03** (tapping "the track that is playing" / switching away and back never starts from 0, one else branch is enough), **CORE-02** ("gapless playback" has no effect at all on consecutive tracks of the same type, which are the vast majority).

## Findings

### CORE-01 [blocker] The success-code whitelist in `_callOnce` lacks 803: the QR-code login that 1.3.0 pushes hardest is judged an error right at the validation layer (measured)

- Location: `app/js/netease.js:254-257` (`codeOk` whitelist), `app/js/app.js:1577` (`if (code === 803)` success branch), `app/js/app.js:1553-1560` (the polling catch only logs and keeps polling)
- Cause: `_callOnce` treats only `200/800/801/802` as success, and **803 (QR-code authorisation succeeded) is not among them**. When the scan succeeds the upstream returns `{"code":803,"message":"授权登陆成功"}`, `codeOk` is false → throws `Error('错误码 803')`, and `poll()` in `app.js` lands in the `catch` → logs one `login_qr_check` error entry → `setTimeout(poll, QR_POLL_MS*2)` **keeps polling**; every round after that is 803 again, until the 3-minute `QR_TIMEOUT_MS` runs out and the UI shows "QR code expired".
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h4.js`, stub fetch returning the upstream JSON that server.js passes through):

```
code 801 → OK   {"code":801,...}
code 802 → OK   {"code":802,...}
code 800 → OK   {"code":800,...}      ← 800 会被 app.js 正确识别为过期
code 803 → THROW 错误码 803           ← 登录成功反而抛错
```

  Manual steps: tap "QR-code login" in the APK / on the desktop → scan with the NetEase Cloud Music app on the phone and confirm → the phone reports authorisation succeeded and the Java/Rust side has already written `MUSIC_U` into the cookie, yet the page sits on "waiting for scan…" and turns into "QR code expired" after about 3 minutes; only after restarting the app does the account card show as logged in (the cookie really is there).
- Impact: the three-platform unified QR-code login of 1.3.0 is **completely unusable** (CHANGELOG 1.3.0 "3. Desktop QR-code login (unified across all three platforms)"). And the failure shape is "the scan looks successful but the UI says the QR code expired", so users rescan over and over. The 803 branch at `app.js:1577` is dead code, and `afterLoginSuccess()` is never triggered from it.
- Recommendation: add 803 to the success codes (like `800` it is an "intermediate / terminal state", not an error):

```js
// netease.js:256
const codeOk = codeNum === 200 || codeNum === 803   // 803 = 扫码授权成功
  || codeNum === 800 || codeNum === 801 || codeNum === 802;
```

  Also add a node unit test that pins the four QR status codes (801/802/803/800), so the next whitelist edit cannot miss one again; the catch at `app.js:1557` should also distinguish a "business error" from "a network hiccup", and an 803 throw should not be retried as a hiccup.

### CORE-02 [high] "Gapless playback" only prefetches when alternating "online ↔ local": consecutive tracks of the same type (the vast majority of playlists / search results / daily recommendations) get no effect at all (measured)

- Location: `app/js/player.js:359-387` (`_prefetchNext`), `:367-369` (`const el = this._pickEl(nx); if (el === this.el) return;` is the first guard), `:129-145` (`_pickEl` picks the element purely by **source type**: online→elA / blob·same-origin→elB / remoteUrl→elC), `:487-489` (`if (el.src !== resolved) el.src = track.src;` is the implicit consumption point of the prefetch); the UI promise is at `app/index.html:545` ("preload the next track, zero gap between tracks")
- Cause: the target element of `_prefetchNext` is decided by `_pickEl(下一首)`, and `_pickEl` has nothing to do with "the current element" — so two consecutive tracks of the same source type necessarily resolve to the same element, `el === this.el` → an immediate return, **no prefetch**. This is completely different from the "alternating" case (my first judgement was wrong, corrected after measuring):
  - **Alternating (online→local)**: the prefetch really happens, and it is **implicitly consumed** by `el.src !== resolved` being false inside `load()` — the element already holds the next track's URL and is already buffered, so `load()` does not reset src and therefore does not reload. That path works.
  - **Same type (online→online / local→local)**: not a single prefetch, and every track goes through the full `el.src = ...` plus network load.

  But in real use "one playlist / search result / daily recommendation is all online tracks" and "one imported album is all local tracks" are absolutely the mainstream; alternating is the minority.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h3.js` and `h15.js`):

```
连续在线两首：预取后 elB.src="" elC.src=""   → 预取是否发生: false
连续本地两首：elA.src="" elC.src=""           → 预取是否发生: false

交替（O1 在线 → L2 本地）：
预取后 elB.src = "blob:http://x/2" | _prefetchEl=elB? true
切到 L2 后：el=elB  elB.src 是否被重设? false  → 预取被隐式消费 ✓
```

  Manual: turn on "gapless playback" → play a playlist that is all online tracks → every track change still waits for direct-URL resolution plus network load and there is an obvious gap; only with a queue that alternates "online track + local track" can the difference be heard.
- Impact: the settings page promises an unconditional "zero gap between tracks", while in reality it holds only in one minority shape. Whether the user turns this switch on makes no difference to everyday listening — this is "the switch looks like it works while it basically does not work".
- Recommendation: pick one of the two:
  1. **Really do it**: prefetching same-type tracks too needs an "element pool" instead of "one element". The minimal change is to make `_prefetchNext` switch to **a spare element of the same type** when "target element === current element" (for example, online tracks always rotate two elements A1/A2 and local tracks two B1/B2), and have `load()` take over whichever one "is `_prefetchEl` and whose src matches" first. The change surface is larger than now: `_pickEl`, `_canGraph` (only elB has a WebAudio graph built, one more local element means one more graph) and the EQ delivery path all have to change in step.
  2. **Honest downgrade** (recommended, extremely cheap): change the settings text to the real capability — "preload the next track (only effective when alternating online/local)" is too technical, so the better move is to **hide this switch** (`gapless` defaults to true and is not exposed in the UI) and write the reason "consecutive tracks of the same type are not prefetched" into a code comment, so maintainers do not take it for a complete implementation.

  Either way, it is worth adding to the `_prefetchNext` branch `el === this.el` a `Log.add('PLAY', 'gapless skip: same element ' + nx.id)`, so "why was nothing prefetched" becomes diagnosable.

### CORE-03 [high] `load()` does not reset the src/currentTime of a reused element: tapping "the track that is playing" again, or switching away and back to the same track, never starts from 0 (measured, same mechanism as CORE-02)

- Location: `app/js/player.js:471-489` (`switching` only `pause()`s the old element; `if (el.src !== resolved) el.src = track.src`, **no else branch**), `app/js/app.js:1720-1766` (`playTrack` → `Player.playAt` → `load`, with no `currentTime = 0` anywhere along the way), `:6970` (the only `currentTime` write in the whole repo is `applyPos` in `restoreLast`)
- Cause: switching tracks is "rotating elements" rather than "changing src on a single element". `load()` writes `el.src` only when the new URL differs from the element's current URL (writing src makes the browser reset `currentTime`); when the two are equal it skips, so the playback position left on the element gets inherited. Two real trigger paths:
  1. **Tapping "the track that is playing"** (it sits on the current row of the queue): `playTrack(t) → playAt(list, i) → load(t)`, `el.src === t.src` → no reset → it continues from the current second (the user expects "play from the start"); the `Player.on('track')` side also zeroes `S().lastPosition`, so the state contradicts reality.
  2. **Switching away and back** (the track in between is routed to another element and the original URL is still inside the 15-minute `srcFresh` TTL): after switching to a local track via elB, elA still carries the previous online track's src and `currentTime`; tapping back to that track → inherits 95s. This and CORE-02 are two consequences of **the same `el.src !== resolved` check** (in the alternating case it makes both the prefetch and the leftover progress effective).
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h5.js`):

```
elB 播放中；elA.currentTime 保留 = 95
切回 A：el === elA，src 相同 → 不重设 src
切回 A 后 elA.currentTime = 95   ← 期望 0
```

  Manual: play online track A to 1:30 → tap another track B (the element switches to elB, e.g. a local track) → tap back to A → the progress bar lands straight on 1:30 and keeps playing. Or simpler: play A to 1:30 → open the queue and tap A itself → likewise it does not start from 0.
- Impact: "tapping a track again" is expected to play from the start but actually "resumes from where it was interrupted"; it is also inconsistent with the zeroing logic of `S().lastPosition` (`app.js:2009`), so the UI numbers fight the element state. For a user who "wants to hear this track again" this is plainly wrong behaviour.
- Recommendation: explicitly zero the "reused target element" inside `load()` (keep this distinct from the "resume" requirement of `restoreLast` — resuming seeks explicitly through `applyPos` and does not rely on element leftovers):

```js
if (el.src !== resolved) {
  el.src = track.src;          // 换源：浏览器自动把 currentTime 归零
} else if (autoplay) {
  /* 同一元素上重播（点当前曲目 / 切走又切回同一首）：从 0 开始。
     冷启动恢复走 load(t, false)，位置由 restoreLast 的 applyPos 决定，这里不拦。 */
  try { el.currentTime = 0; } catch (e) {}
}
```

  A safer shape is to give `load()` a third parameter (`{keepPosition:false}`) that `restoreLast` explicitly passes `true` for, instead of inferring the intent from `autoplay`. It is also worth designing this together with the "element pool" rework of CORE-02: once elements are pooled, "which element carries which track" has to be booked explicitly instead of guessed from `el.src`.

### CORE-04 [medium] `cycleSetting`'s `indexOf(-1)` turns "sleep timer" off outright from any non-nominal value; after `restoreSleep` restores it this is necessarily hit (measured)

- Location: `app/js/app.js:5280-5291` (`cycleSetting`: `const i = values.indexOf(S()[key]);S()[key] = values[(i + 1) % values.length]`), call sites `app.js:5027-5031` (settings page sleepVal), `app.js:2939-2947` (same logic on the player page "…" panel), `app/js/player.js:899-918` (`restoreSleep` writes back `Math.max(1, Math.round((at-now)/60000))`)
- Cause: the legal steps of the sleep timer are `[0,15,30,60,90]`, but `restoreSleep()` writes the remaining minutes back into `sleepMin` for the UI to display — that value is **an arbitrary integer** (57 minutes left writes 57). `indexOf(57)` returns -1 → `(i+1) % 5` = `0` → the next tap on "sleep timer" **turns the timer off** outright (`Player.sleep(0)` clears `sleepUntil`) instead of cycling to the next step.
- Reproducible (measured with node, the cycleSetting section of `/tmp/ripple-review-1.3.0/h3.js`):

```
sleepMin=0   indexOf=0  → 点击后 15
sleepMin=58  indexOf=-1 → 点击后 0     ← 关闭
sleepMin=45  indexOf=-1 → 点击后 0
sleepMin=undefined → 0
```

  Manual: set a 60-minute sleep timer → kill the app / restart → the settings page shows "N minutes left" (N is very likely not 15/30/60/90) → tap that row wanting 90 → the timer gets turned off and the UI reads "off".
- Impact: after a restart, the first tap when adjusting the sleep timer is necessarily "cancel" instead of "step up"; both entry points (settings page + player panel) have it.
- Recommendation: when `indexOf` is -1, start from "the nearest step" and do not use it as an excuse to turn the timer off:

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

  Handle the panel path at `app.js:2941` the same way; the more thorough approach is for `restoreSleep` not to write back `sleepMin` at all and to use a separate read-only `sleepLeft` field instead (avoiding writing a "display value" into an "enum value" field).

### CORE-05 [medium] The 401 wording was not synced: `netease.js` still says "please use the latest server.js", while 1.2.3 already made "refresh the page to reissue" the authoritative wording (1.2.2 S-03 not remediated, git evidence)

- Location: `app/js/netease.js:117` (`throw new Error('接口需要令牌（请用最新 server.js 打开本页）')`) ↔ `server.js:938-945` (401 hint: "the token is bound to the source IP and has an expiry, refreshing the page reissues it", and the `:940` comment explicitly demands "when changing this, always sync the 401 hint text in the frontend app/js/netease.js, do not let the two sides contradict each other")
- Cause: this is exactly S-03 from the 1.2.2 review (the frontend points the only actionable step at "switch to a newer server.js"). The 1.2.3 CHANGELOG claims all 71 items were "all dealt with, 65 actually modified, 6 judged not to change with the reasons given", but the "judged not to change" list only covers the TTL and the notification items; S-03 was neither changed nor listed. Git evidence: this line of `netease.js` is **word for word identical** across `69ffb29` (1.2.2), `e3f1cd2` (1.2.3) and `HEAD` (only its line number inside the file drifted from 96 → 117).
- Reproducible: `git show 69ffb29:app/js/netease.js | grep 最新 server.js` and `git show HEAD:app/js/netease.js | grep 最新 server.js` produce identical output; in browser mode let the token expire (start the server with `RIPPLE_TOKEN_TTL_MS=1000`, leave the page idle) → any online action reports "please use the latest server.js to open this page", while the correct action is to refresh the page.
- Impact: the first troubleshooting step for a LAN browser user who hits 401 is steered towards "switch server.js", while 1.2.3 has just widened the token window (3 → 6 slots), so the main cause of 401 has already become "expired / pushed out of the window" — the two statements directly contradict each other. It also shows the claim "all 71 items covered" does not hold.
- Recommendation:

```js
// netease.js:117
if (r.status === 401) throw new Error('访问令牌已失效（按来源 IP 绑定、有有效期），刷新页面即可重新签发');
```

  Also add a lightweight assertion in `tests/` that "the frontend 401 text and the server hint share keywords" (read both files and check string containment); only then does a convention like "the two texts must stay in sync" hold.

### CORE-06 [medium] `_reapplyEQ` does not clamp to ±12 while `setEQBands` does — the same custom curve gives different results on its two delivery paths (measured)

- Location: `app/js/player.js:256-262` (`_reapplyEQ` → `applyBandsToFilters(s.eqCustom)`), `:264-266` (`applyBandsToFilters` only does `gains[i] || 0`, **no range clamping**), `:277-285` (`setEQBands` has `Math.max(-12, Math.min(12, ...))`), `app/js/store.js:157-174` (`coerceSettings` only does "pad + Number finiteness" for `eqCustom`, **no range convergence**, and `NUM_RANGE` has no `eqCustom` entry either)
- Cause: `eqCustom` is the only numeric array item without range convergence. Dragging a slider goes through `setEQBands` (clamped to ±12), so the normal path looks fine; but `_reapplyEQ()` pushes the raw `s.eqCustom` values straight out both "after the graph is built" and "when `load()` switches to a local track". As soon as an out-of-range value ever landed in localStorage (hand-edited, written by an old version, or a future write site that forgets to clamp), the first graph build after startup pours ±99 dB into the BiquadFilter.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h3.js`):

```
settings.eqCustom = [99,-99,3,4,5]
_reapplyEQ() 下发增益: [ 99, -99, 3, 4, 5 ]     ← 未钳制
setEQBands([99,-99,3,4,5]) 下发: [ 12, -12, 3, 4, 5 ]  ← 钳制
```

  Manual: `localStorage.setItem('ripple.state.v1', JSON.stringify({settings:{eq:'custom',eqCustom:[99,99,99,99,99]}}))` → refresh → play a local track → severe distortion / clipping.
- Impact: the extreme gain causes clipping (BiquadFilter does not throw, so there is no log and no warning whatsoever); the two entry points behave differently, the classic drift of "one piece of data, two delivery paths".
- Recommendation: converge the clamping into a single exit:

```js
// player.js
applyBandsToFilters(gains) {
  this.filters.forEach((f, i) => {
    const v = Math.max(-12, Math.min(12, Number(gains && gains[i]) || 0));
    try { f.gain.value = v; } catch (e) {}
  });
},
```

  The duplicate clamping inside `setEQBands` can be deleted (or kept, harmlessly); converge the `eqCustom` branch in `store.js` as well (`out5.push(Math.max(-12, Math.min(12, n)))`), so the persistence layer rejects bad values too.

### CORE-07 [medium] The convergence range of `NUM_RANGE` does not match the UI slider range: the wording drifted again in three places (animSpeed / speed / lyricOffset)

- Location: `app/js/store.js:85-102` (`NUM_RANGE`: `animSpeed [0.4, 2.5]`, `speed [0.5, 2]`, `lyricOffset [-10, 10]`) ↔ `app/index.html:419` (animSpeed `min=0.5 max=1.6`), `:556` (speed `min=0.75 max=1.5`), `:464` (lyricOffset `min=-2 max=2`) ↔ the same batch of sliders on the player panel at `app/js/app.js:2657/2676` (speed, lyricOffset use the same UI values)
- Cause: this round unified the three name lists for quality/playMode/eq, but "numeric range", the third kind of "three places", got no such check: the whitelist allows `animSpeed=2.5` while the slider tops out at 1.6; it allows `speed=2` while the slider tops out at 1.5. In `syncSettingsUI()`, `el.value = s[k]` gets **silently clamped by the browser to the slider maximum**, so the user sees 1.6× / 1.5× while the runtime `S().speed` is still 2 — the UI lies; as long as the user does nothing, the mismatch stays (it is only written back on the next drag).
- Reproducible: set `settings.speed` to `2` in `localStorage` (or upgrade from an older version, where `NUM_RANGE.speed` was already [0.5,2]) and `animSpeed` to `2.5` → refresh → the settings page slider sits at 1.5× / 1.6×, but `Player.setRate` actually plays at 2×; only after tapping the slider (even dragging it back to the same position) does it become 1.5×.
- Impact: a low-probability but real "displayed value differs from actual value"; structurally identical to the 1.2.3 theme (one name list drifting in three places), which shows this kind of check never became a mechanism.
- Recommendation: derive `NUM_RANGE` straight from the UI ranges (or the other way round: explicitly write back out-of-range values in `syncSettingsUI`); the minimal change is to make the three pairs agree:

```js
animSpeed: [0.5, 1.6],
speed: [0.75, 1.5],
lyricOffset: [-2, 2],
```

  Also log a line in `coerceSettings` for "values that were clamped" (following the `Log.info` approach of `MIGRATE`), so a version bump shows which settings were touched.

### CORE-08 [low] `netease.login()` / `loginCancel()` / `CALL_TIMEOUT.login` are dead code after the QR-code rework (zero grep calls)

- Location: `app/js/netease.js:306-387` (`login(mode)`, including the 180s timeout, `loginCancel()` and the whole `status()` self-healing set), `:389-392` (`loginCancel`), `:57` (`CALL_TIMEOUT.login: 45000`); a directory-wide grep of `app/js/app.js` for `Netease.login(` returns zero hits (login uniformly goes through `chooseLoginMode → startQrLogin`, `app.js:1446`)
- Cause: 1.3.0 unified the login of all three platforms onto QR codes (`app/js/app.js:1420-1620`), so the entire old embedded-WebView login path lost its callers, yet the functions, the timeout constant and `loginCancel` were all kept. N-01 from the 1.2.2 review (login timeout race) fixed this path that is no longer called — in other words, that medium from the previous round fixed dead code.
- Impact: dead code confuses newcomers (reading the code suggests there are still two login paths); `CALL_TIMEOUT.login` has no consumer.
- Recommendation: delete `login/loginCancel` and `CALL_TIMEOUT.login`; if the "native login page" is to be kept as a fallback, give it a real entry point on the settings page. While there, check whether `HttpBridge.login/loginClose/loginFinish` and the login-related methods of `NeteaseClient` on the Android side are dead bridges too (that is inside the Android review scope; suggest handling it together with that side).

### CORE-09 [low] Dead persisted fields: `lastIndex` and `queueIndex` are written but never read

- Location: `app/js/store.js:49` (`DEFAULTS.lastIndex`), `:100` (`NUM_RANGE.lastIndex`), `:240` (load reads `queueIndex` from the progress key and stuffs it into settings), `:263` (`saveProgress` writes `queueIndex`), `app/js/app.js:6779/6781` (`rememberProgress` writes); the read side: the comment at `app.js:1769-1776` admits "nothing in the repo reads it any more", and `restoreLast` (`app.js:6805-6860`) has switched to `list.findIndex` / `savedQueue.indexOf`
- Cause: E-08 of 1.2.2 only removed "the write site"; the field definitions, the clamping rules and the reads/writes of the progress key are all still there; `queueIndex` is the same — after the E-23 remediation of 1.2.2, `restoreLast` no longer uses it, so all that is left is `rememberProgress` writing it every 12 seconds.
- Impact: two useless fields extra every 12 seconds (byte-level, negligible); misleading for maintenance (readers assume it is a trustworthy source of the index).
- Recommendation: delete `DEFAULTS.lastIndex`, `NUM_RANGE.lastIndex`, the `queueIndex` assignment in `Store.load`, `saveProgress.queueIndex` and the two writes in `rememberProgress`. If `queueIndex` is to be kept for "diagnosis/debugging", say so in a comment: "write-only, kept for log triage".

### CORE-10 [low] `state.imports` is still a write-only list, and every `save()` serialises it in full

- Location: `app/js/store.js:232` (load), `:249` (save, full), `:556` (`addFiles` writes), `:612` (`clearLocal` empties); `app/js/app.js:4663-4668` ("add from link" writes it, already unified to the id-string shape); nothing in the repo ever reads the contents of `imports` (library restore actually goes through `restoreLocal()`/IndexedDB)
- Cause: E-09 of 1.2.2 pointed out "two incompatible shapes + no consumer"; 1.2.3 unified the shape (both write id strings, the read side tolerates old objects via `x.id`), but **never gave it a real consumer**, so the list itself is still read by nobody.
- Impact: localStorage space wasted for nothing (one more id per imported track) and the whole thing serialised on every settings change; readers assume it is the source of library restore.
- Recommendation: pick one — delete all reads and writes of `imports`; or make it the degraded list `restoreLocal()` falls back to when IndexedDB fails (`_volatile`) and consume it explicitly in `restoreLocal` (that would give it a reason to exist).

### CORE-11 [low] The initial text of `#npFrom` in `index.html` is still "sample library": 1.2.2 E-11 only cleaned the three JS spots, the HTML initial value was missed

- Location: `app/index.html:678` (`<span id="npFrom">示例曲库</span>`); compare `app/js/app.js:2261-2268` (all three fallback texts were changed to "—", and the comment admits "the sample library was deleted long ago")
- Cause: E-11 of 1.2.2 recommended "change the three texts to '—' or 'not playing'"; 1.2.3 changed the render branches and fallbacks in JS, **but the initial text in HTML was not changed**. When nothing is playing on the first screen and the player page is opened before `renderNP()` (or the `!t` early-return branch of `renderNP` at `app.js:2230-2234` only sets `npTitle/npArtist` and **never touches `npFrom`**), this cell stays at "sample library".
- Reproducible: cold start with nothing played → immediately tap the mini player to open the player page (`renderNP()` takes the `!t` early return and does not write `npFrom`) → "sample library" shows under "now playing".
- Impact: a concept that has already been deleted is still on screen (the same "leftover text" as the 1.2.2 review).
- Recommendation: change the HTML to `<span id="npFrom">—</span>`; and in the `!t` early-return branch of `renderNP()` add `$('#npFrom').textContent = '—';` so all three empty-state fields are set explicitly.

### CORE-12 [info] `Log.flush()` has zero calls (dead code); there is no JS-side flush on the normal exit path

- Location: `app/js/log.js:86-91` (`flush()` definition); a repo-wide grep for `.flush()` under `app/js/` returns zero hits (the native side already has `MainActivity.java:1692` calling `LogBridge.flush(this)`, and C-10 of 1.2.2 already fixed it on the Java side)
- Cause: the JS-side `flush()` is a legacy entry; the Java/Rust side now flushes on exit by itself, so this frontend API has no consumer.
- Impact: dead code only.
- Recommendation: delete `Log.flush()`, or keep it and call it once from the `pagehide`/`beforeunload` handlers at `app.js:5118-5119` (near-zero cost, one extra layer of insurance).

### CORE-13 [info] `netease.js:564` uses a bare `Log` while the rest of the file uses `g.Log`: style inconsistency, and a ReferenceError if it runs before `log.js` is loaded

- Location: `app/js/netease.js:564` (`Log.err('NCM', e, 'hotSearch');`); the other 8 occurrences in the same file are all `g.Log` (`:30`, `:249`, `:351`, `:384`, `:467` and so on)
- Cause: `Log` works only because `index.html:828` loads `log.js` first and hangs `Log` onto window; under the current load order it cannot fail, but it is an implicit dependency that "happens to hold thanks to the load order" (the 1.2.2 review disproved one false positive of this kind, which shows this file really does have a tradition of mixing g.Log/Log).
- Impact: if `netease.js` is ever loaded earlier (or turned into a module), the `hotSearch` catch will throw a ReferenceError that masks the real error.
- Recommendation: change it to `if (g.Log) g.Log.err('NCM', e, 'hotSearch');`.

### CORE-14 [info] `sw.js`'s `activate` deletes every cache of the same origin that is not this version (no prefix restriction)

- Location: `app/sw.js:20-25` (`caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))`)
- Cause: `filter` only excludes the current version name; there is no `k.startsWith('ripple-')` prefix guard. Ripple owns the origin by itself (server.js only serves app/), so no other SW coexists today and there is no observable impact; but as soon as a second SW appears on the same origin (for example, the docs site / demo page later mounted on the same server.js), upgrading Ripple will wipe the other one's cache as well.
- Impact: insufficient depth of defence, no actual symptom yet.
- Recommendation: `keys.filter((k) => k.startsWith('ripple-') && k !== CACHE)`.

### CORE-15 [low] The "playing blob" kept by `clearLocal` is never reclaimed: nobody consumes the `kept` return value (measured)

- Location: `app/js/store.js:594-615` (`clearLocal`: on hitting the playing track it does `kept.push(t.id); return;` without revoking, then sets `this.localTracks = []`), `app/js/app.js:5051-5058` (the only caller does `await Store.clearLocal();` and **ignores the return value**); a repo-wide grep for `kept` only finds it in store.js comments/returns
- Cause: E-05 of 1.2.2 fixed "clearing the library interrupts playback" with "do not revoke the playing one", but **never closed the loop**: `localTracks` and `imports` are emptied as usual, so the preserved blob URL has no holder at all any more (the track object is no longer in `localTracks`); the `kept` list is merely returned, and the "reclaim it after the track change" promised in the comment has no code behind it.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h9.js`):

```
clearLocal 返回: {"revoked":["l2"],"kept":["l1"]}
已 revoke: [ 'blob:http://x/1' ] | localTracks: 0 | imports: 0
→ l1 的 blob:http://x/0 无人 revoke；Player.track._blob 仍持有 File 引用
```

  Manual: import two local tracks → play the first → "clear imported music" in settings → the current track keeps playing (as designed) → switch to the next track → the first track's blob and File stay alive until the process ends; importing and clearing several rounds accumulates.
- Impact: the blob plus the original File stay resident (a single entry can reach tens of MB after importing a whole album) until the app is killed; and the confirmation text "will delete the audio files saved on this device" does not say "the one that is playing will stay in memory".
- Recommendation: consume the return value on the caller side to close the loop, or let the store remember the items to reclaim itself:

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

  In `Player.on('track')` (around `app.js:2009`), call `Store.revokeKept()` once when "the track has changed"; also amend the confirmation text to "the one that is playing will be released after the track change".

### CORE-16 [low] The automatic downgrade conclusion in `perf.js` has no "observation window protection": if the user manually picks high quality during measurement, the stale result is still written back to `KEY_AUTO` 3 seconds later (measured)

- Location: `app/js/perf.js:140-178` (`measure`: the opening `if (mode() !== 'auto') return;` is checked only **on entry**), `:166-168` (after 3 seconds `if (fps < threshold && !autoLow())` writes `KEY_AUTO='1'` directly and calls `apply()`), `:118-126` (`set()` clears `KEY_AUTO` when `high` is chosen)
- Cause: `measure()` checks `mode()` only once, when it is started **2.5 seconds after launch**. If the user opens settings within that 3-second measurement window and picks "high quality", `set('high')` clears `KEY_AUTO`, but the measurement loop already running will still judge by `fps < 45` after `done` and write `KEY_AUTO='1'` back and `apply()` — at that point `mode()` is already `high` and `m === 'low' || (m === 'auto' && ...)` in `apply()` is false, so **this time** it does not drop to low quality (the user wins), but `KEY_AUTO` is polluted by a "conclusion the user already vetoed". When the user later switches the level back to "auto", `apply()` immediately sees `autoLow()===true` → permanent downgrade without any new measurement, and `why()` even shows "measured frame rate low (auto)".
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h8.js`):

```
set(high) 后 KEY_AUTO = undefined  mode high  isLow false
（测量回调按等价逻辑写回）KEY_AUTO = 1
set(auto) 后 mode: auto  isLow: true   ← 未重新测量就立刻降级
why(): 实测帧率偏低（自动）
```

  Manual step sequence: measurement starts 2.5s after launch → within the 3-second window open settings and tap "high quality" → wait for the measurement to finish → tap "auto" → it immediately becomes the power-saving look, with no new frame-rate measurement at all.
- Impact: low frequency (it requires finishing a settings change within 3 seconds) but the conclusion is **permanent and unexplainable**: what the user sees is "I just picked high quality, why did it get ugly when I switched back to auto". Same family as the "background switch misjudged" fixed in 1.2.2 (the measurement conclusion never validates "does the premise still hold").
- Recommendation: re-check two premises before writing back:

```js
// perf.js measure 的 done 分支
done = true;
/* 测量期间用户可能已手动改档：模式不再是 auto 或已有人写过结论，都作废这次结果 */
if (mode() !== 'auto') return;
var fps = frames / ((ts - start) / 1000);
if (fps < threshold && !autoLow()) { ... }
```

  Also, after `set('high')` an in-flight measurement should invalidate itself (add a `measureEpoch` counter, `set()` increments it, `measure` records the value at start and compares it in `done`).

### CORE-17 [medium] `duration()` always prefers `track.duration`: for a trial clip (30s) the progress bar only reaches 13% and dragging the whole range does nothing (measured)

- Location: `app/js/player.js:432-435` (`duration(){ if (this.track && this.track.duration) return this.track.duration; ... }`), `app/js/netease.js:401-423` (`mapSong` takes the **full** duration via `dt/1000`), `:457-474` (`songUrl` only sets `trial:true` for `freeTrialInfo` without changing the duration), `app/js/app.js:2174-2215` (`updateTimes` uses `Player.duration()` for the percentage and the total-duration text)
- Cause: tracks restricted to members return a **30-second trial clip**, the media element's real `duration≈30s`, while the `duration` on the track object is still the whole-song length from the NetEase metadata (e.g. 230s). `duration()` is designed to "prefer known metadata, avoiding `el.duration` being NaN before metadata arrives", but it prefers it **unconditionally**, and nothing switches to the element duration when `track.trial` is set — so the denominator on screen is always 230.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h10.js`):

```
track.duration = 230   元素真实 duration = 30
Player.duration() = 230  ← 进度条与 seek 上限用的是它
播到 30s 元素 ended，进度显示 30/230 = 13.0%
seek(120) 目标 = 120 （浏览器钳到媒体末端 30s → 立刻 ended）
```

  Manual: log in with a non-member account → play a VIP track (returns trial) → the progress bar reaches 13% and "finishes", auto-advancing to the next track; drag the progress bar to the middle → releasing jumps to the next track immediately.
- Impact: progress display and dragging are broken for every trial track, and "switching tracks at 13%" looks like a player bug (the comment at `app.js:1831-1834` says "a trial stops naturally at 30 seconds and the user can tell why from the badge", but in reality the progress bar and the total duration simply disagree, which is harder to understand than "stops naturally").
- Recommendation: make `duration()` use the element duration for trial tracks (once the element metadata is there, the element wins):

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

  Also give trial tracks an explicit label in the UI (e.g. append "trial" after the total duration) instead of only hinting at it with the VIP badge.

### CORE-18 [low] `Netease.level()` hard-codes the tier ceiling as `4`: it contradicts the comment "sound quality has only one source of truth for the list", and a 6th tier will necessarily fail (measured)

- Location: `app/js/netease.js:178-180` (`level(i){ return LEVELS[Math.max(0, Math.min(4, i||0))] || 'exhigh'; }`), `:10` (the five tiers of `LEVELS`); compare `app/js/app.js:1930-1952` (the `QUALITY_TIERS` comment explicitly says "**the only source of the list** …… when adding a tier only change it here, do not scatter it again")
- Cause: `LEVELS` has length 5, but `level()` hard-codes the upper bound as `4` instead of using `LEVELS.length - 1`. After this round unified the three quality lists, in `app.js` the `QUALITY_TIERS` list became the promise "when adding a tier only change here", yet what actually decides the `level` string sent to NetEase is this separate `LEVELS` in `netease.js` plus the hard-coded upper bound — the two places are still two lists, it is just that the current values happen to agree.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h11.js`):

```
现有 5 档：level(0..4) = standard,higher,exhigh,lossless,hires
level(5) = hires   ← 硬编码 Math.min(4,...) 把它夹回 4
加了第 6 档后 level(5) = hires  ← 期望 jymaster，实际仍 hires
```

- Impact: no user-visible error today (the five tiers and the ceiling 4 happen to line up); but it invalidates the convention "when adding a tier only change `QUALITY_TIERS`" — adding "master/jymaster" later would produce "selectable in settings, but the request still goes out as Hi-Res", and the symptom would be identical to the 1.2.2 Hi-Res fall-back problem, which is very hard to trace.
- Recommendation:

```js
level(i) {
  const n = Math.max(0, Math.min(LEVELS.length - 1, Number(i) || 0));
  return LEVELS[n] || 'exhigh';
},
```

  The more thorough approach is to let `app.js`'s `QUALITY_TIERS[].level` map directly to the `LEVELS` index and assert at startup that the two are the same length (one `console.assert`/`Log.err` line is enough), turning the synchronisation of "two lists" into a detectable failure.

### CORE-19 [low] The 1.2.3 token expansion (3 slots → 6 slots) was not synced into two comments in sw.js and server.js: they still say "only the latest 3 are kept"

- Location: `app/sw.js:40` ("the server only keeps the latest 3 (new + 2 old)"), `server.js:143` ("3 slots are not enough"), `server.js:373` ("the rotation window has only 3 slots") ↔ `server.js:184` (`const TOKEN_KEEP_PREV = 5`, i.e. new + 5 old = 6 slots)
- Cause: 1.2.3 raised `TOKEN_KEEP_PREV` from 2 to 5 (the comment at `server.js:177-185` states it plainly: "after raising it to 5, about 6 devices + pages at most can refresh alternately"), but the other two old comments in the same file and the comment in `sw.js` describing this mechanism still sit at "3 slots". All three are **explanatory comments**, and they are exactly what a maintainer relies on when judging "why did the token get pushed out".
- Reproducible: read `grep -n "3 个" app/sw.js server.js` against `grep -n "TOKEN_KEEP_PREV" server.js`.
- Impact: no runtime effect, but it steers whoever later investigates 401 towards a wrong capacity assumption (believing the third device pushes others out, when it actually starts at the sixth). Same class as U-01/S-04 of the 1.2.2 review (comments referencing things that do not exist).
- Recommendation: unify all three to "new + `TOKEN_KEEP_PREV` old (currently 6 slots)", or simply write "see `TOKEN_KEEP_PREV`" so it cannot drift with the constant again.

### CORE-20 [medium] Every track change `Store.save()`s a full serialisation (about 42 KB): 1.2.2 H-2 fixed `syncModeButtons`, but the `playAt` path from the same source was missed (measured and quantified)

- Location: `app/js/player.js:715-718` (`playAt`: `g.Store.pushHistory(track); g.Store.save();`), `app/js/store.js:244-252` (`save()` serialises settings + liked + history(200) + imports + onlineCache(60) in full); compare `app/js/app.js:3182-3192` (the H-2 comment on `syncModeButtons`: "this used to call Store.save() unconditionally, and it is called by renderNP() — every track change serialised history(200) + onlineCache(60) to disk in full, a constant source of stutter on track change. Now it only saves when the value really changed")
- Cause: the `save()` in `playAt` exists to persist the `pushHistory` change, but it reuses the **full** `save()`: one write of 42 KB of JSON into localStorage. Yet H-2 of 1.2.2 already handled the same "save caused by a track change" in `syncModeButtons` as "only save when the value changed" — that is, 1.2.2 only closed one of the two write entry points on the track-change chain, and left `playAt`, the more **inevitable** entry point (taken on every single track change), untouched. `pushHistory` itself dedupes for 60 seconds (`store.js:626-633`), so most track changes change nothing at all.
- Measured (`/tmp/ripple-review-1.3.0/h14.js`, at the typical scale of 200 history entries + 60 onlineCache entries + 300 liked items):

```
单次 save() 序列化字节数: 43151 ≈ 42.1 KB
100 次 stringify 耗时: 36 ms → 单次约 0.36 ms
切歌调用链：Player.playAt → Store.pushHistory + Store.save()（player.js:717-718）
```

  stringify is only 0.36 ms, but `localStorage.setItem` writes to disk **synchronously** (inside a WebView that goes through the disk / LevelDB); 42 KB costs tens of milliseconds on a mid-to-low-end phone, and it happens in the very frame where the user taps "next". Ten manual taps in a row = ten synchronous 42 KB writes.
- Impact: dropped frames and main-thread blocking on track changes / rapid taps (exactly the class H-2 was meant to cure), and the 1.2.2 fix was taken as "solved" when it only solved half.
- Recommendation: in `playAt`, save only when `pushHistory` really inserted a row, or switch to the small key:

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

  The more thorough direction matches `saveProgress`: add a `saveHistory()` that writes only the `history` key (`ripple.state.v1` is one whole blob, so splitting keys needs a migration and costs a lot); the minimal viable fix is the conditional save above.

### CORE-21 [medium] 1.2.3 claims "role added to the theme / performance segmented controls", but in reality only segline and qualitySeg got it: the `aria-checked` of themeSeg / perfSeg lands on a `<button>` with no role (git evidence)

- Location: `app/index.html:402-404` (`#themeSeg`, three `data-theme` buttons, **no `role`, no `aria-label`**), `:429-431` (`#perfSeg`, three `data-perf` buttons, likewise no role); compare `:279-280` (`#segline` has `role="tablist"` + child items `role="tab" aria-selected`), `:522-523` (`#qualitySeg` has `role="radiogroup"` + child items `role="radio"`); `app/js/app.js:1142-1167` (`syncSegAria` writes `aria-checked` and a roving `tabindex` for **all** groups), `:1178-1182` (`bindSegKeys` registers both `#themeSeg` and `#perfSeg` into the keyboard groups)
- Cause: the "accessibility completion" section of CHANGELOG 1.2.3 says "these segmented controls — **library grouping, theme, performance, sound quality** … now have `role="tablist"/"tab"/"radiogroup"` + `aria-selected`/`aria-checked`, plus roving tabindex". `git diff 69ffb29..e3f1cd2 -- app/index.html | grep role=` only shows `segline` (tablist/tab) and `qualitySeg` (radiogroup/radio); `themeSeg`/`perfSeg` got not a single line. So `syncSegAria` sets `aria-checked="true|false"` on those two groups of buttons, while their implicit role is `button` — **`aria-checked` is not an attribute `button` supports**, so screen readers and validators both ignore it or error out, which is worse than "encoded only in a CSS class" (half an ARIA implementation makes audit tools report errors while users still cannot perceive the selected state).
- Reproducible: `git diff 69ffb29..e3f1cd2 -- app/index.html | grep -n 'role='` (only two additions); compare `grep -n 'id="themeSeg"' -A2 app/index.html` with `grep -n 'id="qualitySeg"' -A2 app/index.html`. At runtime: look at `#themeSeg button` in the DevTools element panel and you will see `aria-checked` with an empty `role`.
- Impact: the theme and rendering-performance groups are still unusable for screen-reader users (the selected state cannot be perceived), yet at acceptance time "the aria attributes are present" looks right — the same class as the "fake fixes" in the 1.2.2 review. Also: `#fadeSeg` (`:539-541`) does not even go through `syncSegAria` (`app.js:4134` only does `classList.toggle`), is not registered in `bindSegKeys`, and cannot be reached from the keyboard at all — likewise not covered by this round's a11y remediation.
- Recommendation: complete the three places (add `role="radiogroup"` + `aria-label` to themeSeg/perfSeg, and `role="radio"` to their child buttons; treat fadeSeg the same way and lead it into `bindSegKeys`):

```html
<div class="segmini" id="themeSeg" role="radiogroup" aria-label="主题">
  <button type="button" data-theme="dark" role="radio" aria-checked="false">深</button>
  <button type="button" data-theme="light" role="radio" aria-checked="false">浅</button>
  <button type="button" data-theme="auto" role="radio" aria-checked="false">自动</button>
</div>
```

  Do `#perfSeg` and `#fadeSeg` the same way (`aria-label="画面性能"` / `"淡入淡出"`), and add the entry `app.js:1178-1182` needs in `groups`: `{ sel:'#fadeSeg', key:'fade' }` (note that the `dataKey` branch of `syncSegAria` needs `fade` too). It is also worth adding a static check (a CI grep: every `class="segmini"` must carry a `role`); only that stops "half-changed groups" like these.

### CORE-22 [low] `Store.save()` / `saveProgress()` silently swallow quota errors: once localStorage is full, no setting is ever written to disk again while the user thinks it was "saved" (measured)

- Location: `app/js/store.js:244-252` (`save()` wraps everything in `try { ... } catch (e) {}`), `:257-266` (`saveProgress()` has the same empty catch), `:288-297` (`Store.set` only queues the write and never senses failure); compare the consistent practice of writing logs (the MIGRATE migration at `store.js:184-187` calls `Log.info`)
- Cause: when `localStorage.setItem` throws `QuotaExceededError` (the 5~10 MB cap; `history` 200 entries + `onlineCache` 60 entries + `liked` up to several hundred entries gets close over long use), both write functions swallow the exception, write no log, notify no UI and never retry. So the state "`S()` in memory has changed, disk has not" can last the whole session.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h13.js`, replacing `localStorage.setItem` with a stub that throws `QuotaExceededError`):

```
save() 抛错? false | 日志条数: 0 | 设置值仍为 0.5
set(volume,0.9) 后内存值: 0.9 （内存改了，磁盘没改）
```

  Manual: fill localStorage in DevTools (loop `localStorage.setItem('x'+i, 'y'.repeat(100000))` until it throws) → change any setting → the UI updates normally with no warning at all → refresh the page → every setting is back to the old value.
- Impact: exactly the "settings lost on restart" the task worries about. Compared with "wrote garbage", "cannot write and does not say so" is harder to diagnose: the user only sees "I set it and it changed back". And the comment on `save()` (`:270-287`) discusses "merged writes" and "rAF being paused in the background" at length, showing this chain was designed carefully — except that the failure path is empty.
- Recommendation: at minimum make it "observable + actionable":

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

  Do the same for `saveProgress` (it is a silent write every 12 seconds, so a failure deserves a trace even more). While there, slim down proactively before `save()`: drop `history` from 200 to 100 and `onlineCache` from 60 to 30, then retry once.

### CORE-23 [info] `load()` does not truncate `lastQueue` when restoring it from the progress key, asymmetric with the 200 cap that `saveProgress` writes with (measured)

- Location: `app/js/store.js:239` (`if (Array.isArray(prog.lastQueue)) this.state.settings.lastQueue = prog.lastQueue.filter(...)`, **no slice**) ↔ `:262` (`saveProgress` writes with `slice(0, 200)`)
- Cause: the write side caps at 200, the read side only filters by type. If the progress key ever holds 500 ids (hand-edited or written by an old version), `load()` takes them all; then `tracksFromIds(savedQueue)` in `restoreLast` runs `findTrack()` on each of the 500 ids (each a `Store.all().find`, and `all()` internally rebuilds the array once more with `cached().filter`) → O(n·m) repeated scanning on cold start.
- Reproducible (measured with node, `/tmp/ripple-review-1.3.0/h7.js`): write 500 entries into `lastQueue` → after `load()` the length is still 500.
- Impact: the normal path is unaffected (the write side already truncates); it is a small robustness hole of "the two sides disagree on the rule", same family as this round's theme.
- Recommendation: at `:239` add `.slice(0, 200)`, aligning with `saveProgress`.

## Enum three-place consistency check table (key × store.js whitelist / implementation / UI / MIGRATE)

| Key | store.js ENUMS whitelist | Implementation side (single source) | UI options | MIGRATE | Conclusion |
|---|---|---|---|---|---|
| quality | `:112` 5 tiers standard/higher/exhigh/lossless/**hires** | `netease.js:10 LEVELS` 5 tiers; `app.js:1937 QUALITY_TIERS` 5 tiers with level indices | `index.html:523` 5 `data-q` (including higher/hires) | none (not needed) | ⚠️ Value range matches (1.2.2 E-01/E-03 real fix; node measured the store/load round-trip of all five values), but the tier ceiling at `netease.js:178` is hard-coded to 4 → CORE-18 |
| playMode | `:131` 6 tiers list/one/seq/rand/heart/roam | `app.js:3159 MODES` 6 tiers | player page cycles 6 tiers with a single button (`app.js:4771`) | none | ✅ Matches (1.2.2 E-02 real fix; node measured all 6 values round-trip). The old value `shuffle` (present in the 1.2.0~1.2.2 whitelist but written by nothing) falls back to `list` — measured `DROP playMode=shuffle → list`; since it was never written, judged as needing no MIGRATE |
| eq | `:121` 7 values off/pop/rock/vocal/bass/night/custom | `player.js:8 EQ_PRESETS` 6 curves (custom goes through eqCustom and is not in the preset table, as designed); `app.js:2988 EQ_PRESETS_UI` 6 buttons + a built-in custom button | panel has 7 buttons (6 presets + custom) | ✅ `:142 MIGRATE.eq` jazz/classical→off | ✅ Matches (node measured jazz/classical migrating to off and the other 7 values round-tripping unchanged) |
| repeat | `:122` off/one/all | `player.js:733/741` uses `repeat==='one'/'off'`; `app.js:3188` derives it from playMode | no direct UI (derived from the playMode button) | none | ✅ Matches |
| theme | `:105` auto/dark/light | `app.js:applyTheme`; the inline first-frame script in `index.html` reads the same key | `index.html:403` 3 `data-theme` | none | ✅ Matches |
| perf | —— (**not in store.js**; uses `localStorage 'ripple.perf.v1'` = auto/high/low, `perf.js:22/71-76`) | `perf.js:82-90 apply()` attaches `perf-low` + `data-perf`; `index.html:58-72` has an inline first-frame copy with the same values | `index.html:430` 3 `data-perf` | none | ✅ Value range matches; but the **two implementation copies** (`perf.js:39 PHYS_LOW=4500000` and the same value at `index.html:60`) have no mechanism guaranteeing they stay in sync, and the comment itself admits "changing one place requires syncing the other" — an info-level fragile point (no actual drift found this round; both sides measured at 4500000 with the same cores/mem criteria) |
| view | —— | none | none | none | No such key (the task explicitly asked to check it; it does not exist; `data-view` gets zero hits repo-wide) |
| lang | —— | none | none | none | No such key (zero hits repo-wide; the interface is Chinese only and `docs/en/` is just documentation translation) |
| fade | numeric `:88` `[0,5]` | `index.html:539-541` 3 steps 0 / 0.4 / 0.8 | 3 `data-fade` | none | ✅ Value range matches (the float comparison uses `+b.dataset.fade === +s.fade`, which is safe) |
| speed | numeric `:89` `[0.5,2]` | `player.js:397 setRate` without clamping | `index.html:556` 0.75~1.5 | none | ⚠️ **Mismatch** → CORE-07 |
| animSpeed | numeric `:87` `[0.4,2.5]` | `app.js:364` `Math.max(0.4, Math.min(2.5, ...))` | `index.html:419` 0.5~1.6 | none | ⚠️ **Mismatch** → CORE-07 |
| lyricOffset | numeric `:91` `[-10,10]` | `app.js:syncLyric` uses it directly | `index.html:464` -2~2 | none | ⚠️ **Mismatch** → CORE-07 |
| eqCustom | array, no range convergence (`store.js:157-174`) | `player.js:264` does not clamp / `:281` clamps to ±12 | panel ±12 | none | ⚠️ **Mismatch** → CORE-06 |
| sleepMin | numeric `:94` `[0,1440]` | steps `[0,15,30,60,90]` (two UIs) | settings page + player panel cycle 5 steps | none | ⚠️ Enum mixed with "an arbitrary number of minutes" → CORE-04 |

## Areas checked and clean

1. **1.2.2 E-01/E-02/E-03 are real fixes of the three-place lists**: `store.js:112` five tiers, `netease.js:10` five tiers, `index.html:523` five buttons including higher+hires; `store.js:131` six tiers aligned with `app.js:3159 MODES`. The node stub measured the store/load round-trip of five and six values and all passed (`quality` 5/5, `playMode` 6/6 both OK, only illegal values fall back as designed).
2. **1.2.2 SW-01 is a real fix** (consistent with the conclusion already verified by the lead): `sw.js:51` returns directly for `/ripple-token.js` without `respondWith`; `:53-82` code-type requests fall back to `504` offline instead of falling back to `index.html` (the `isDoc` branch keeps its own HTML fallback); `:84-102` uses the same policy for audio/images. `CACHE='ripple-130'` was bumped with the version, and all 16 `SHELL` entries really exist (including the `js/qrcode.js` added this round).
3. **Several 1.2.3 "more talk than work" items really were delivered in the core layer**: `personal_fm` now goes through `noDedupe` (`netease.js:597`, corresponding to 1.2.2 E-07); the ownerless `__rippleNativeResult` callback now logs (`:29-32`, half of N-01); the `remoteUrl` check in `_pickEl` was moved ahead of `source==='online'` (`player.js:142`, corresponding to 1.2.2 E-15, git diff confirms it is new this round); short `eqCustom` arrays are padded (`store.js:167-169`, node measured `[1,2] → [1,2,0,0,0]`, corresponding to E-13).
4. **The basics of bad-value convergence in `store.js` are clean**: node measured the traversal of the 42 DEFAULTS keys, the `typeof null === 'object'` pitfall (`:198`) is correctly avoided, array items are filtered to strings, `eqCustom` is padded, the whitelist is still validated after `MIGRATE` migration (`:180-188`), and unknown `ENUMS` keys fall back to the defaults. `db()`'s `_dbPromise` sharing and the `onblocked`/`onabort` set (`:311-341`, `:346-355`, `:360-367`, `:370-378`, `:386-396`) are all in place.
5. **The three `<audio>` event guards in `player.js` are complete**: all ten callbacks `timeupdate/loadedmetadata/ended/play/pause/error/waiting/stalled/playing/canplay` have `if (el !== this.el) return` (`:63-99`); the "two styles in one file" called out by the 1.2.2 review has been unified.
6. **The live-target curve of `_fadeTo` and its invalidation on track change** (`:648-697`): it locks the element that started it, invalidates when `el !== this.el`, and reads `_targetVol` every frame so volume changes mid-drag work — node measured that after a track change the old curve no longer writes the new element's volume.
7. **The half-success cleanup of `_ensureGraph`** (`:211-238`): `srcNode.connect(destination)` fallback + `ctx.close()` + a permanent `_graphBroken` flag, avoiding the "elB permanently silent + infinite rebuild" infinite loop (the same spot as the 1.2.2 review).
8. **The up-front address validation in `load()`** (`:463-470`): `new URL()` comes before any state change, so an illegal URL only emits `error` and does not pollute `this.track`; `autoplay` accepts both a boolean and a `{autoplay}` object and normalises them (`:448`).
9. **The ownership sequence of the playback chain**: the `App._restoreSeq` / `_restorePending` / `App._restoring` set closes the loop (`app.js:1711-1732`, `6805-6992`); the 600ms sourcefail track-skip guard now carries a double check of "sequence + track id" (`app.js:2129-2140`), corresponding to the real fix of 1.2.2 E-04.
10. **Parsing and merging in `lrc.js`**: `TAG.lastIndex = 0` is reset on every line (`:11`), the dedupe threshold for repeated lines with the same timestamp was tightened to 0.05s (`:46-48`), `merge` uses a nearest-neighbour 300ms tolerance plus a line-number fallback (`:59-94`), and the `used` set prevents one translation being matched twice. 38 of the 63/63 tests cover this area, all measured as passing.
11. **The ring buffer in `log.js`**: `MAX=400`, `add` trims a single line, `err` trims with `while` after two lines (message+stack) (`:57-65`); it does not double-print to console when the native bridge exists (`:45-47`); the global fallbacks for `error`/`unhandledrejection` are registered.
12. **The downgrade logic in `perf.js`**: `PHYS_LOW=4500000` matches the inline first-frame script; "reduce animations" was removed from the low-end criteria (`:58-66`); `measure()` only changes the conclusion in the `auto` tier, skips invisible periods frame by frame, and writes `KEY_AUTO` with a toast when done (`:140-178`).
13. **Cross-platform constant consistency**: the `level` default of `song_url` matches across all three platforms (`server.js:639`, `NeteaseClient.java:324`, `netease.rs:345` are all `exhigh`); `playlist`'s `n=300` matches across all three; `comment_add`'s 140-character limit and id numeric validation match across all three (`server.js:699-704`, `netease.rs:458-466`).
14. **The static caching policy in `server.js`** (`:775-785`): `no-cache` + ETag for code, `max-age=86400` for assets, `Last-Modified` on `.html` — the same direction as the network-first policy of `sw.js`, so the "cache serves an old page" scenario is covered from both sides at once.
15. **`tests/run.sh` and the test volume**: measured 63/63 passing (lrc 38 + server-security 25); the pitfalls of the two `--test` invocation styles (directory vs file list) are recorded in the script comments with a `find` expansion fallback.

## Parts that could not be verified

1. **Element behaviour in a real browser / PWA**: this machine has no browser engine, so questions like "does changing src reset currentTime" and "does setting the same src on the same element trigger a reload" can only be inferred from the spec. The CORE-03 conclusion rests on the code path (no reset when `el.src !== resolved` is false) and on stub-environment measurements; if a real engine automatically resets `currentTime` after `pause()`, it does not hold — **suggest tapping through "A→B→A" once on a real device to confirm**.
2. **The real response shape of 803**: CORE-01 relies on "the upstream `login/qrcode/client/login` returns `code:803` on success". Three comments in the code (`app.js:1433`, `NeteaseClient.java:305`, `netease.rs:256`) all say so, but there is no local packet-capture evidence (no login state on this machine, so the scan cannot be completed). **If the upstream actually returns `200` on success, this item should be downgraded**; in any case, the self-contradiction between the `_callOnce` whitelist and the 803 branch in `app.js` is certain.
3. **Which files the Tauri desktop build actually loads**: whether `sw.js` is registered under Tauri (`http://tauri.localhost`), and how `bridge.js`'s `RippleNative.platform` affects `Netease.mode`, are inside the desktop review scope (task-1) and are not covered by this report.
4. **The MediaSession double-write between Android `PlaybackService` and `Player`**: the priority when the JS-side `navigator.mediaSession` and the native `MediaSession` coexist in the APK can only be confirmed on a real device with `adb shell dumpsys media_session`, and this machine has no adb.
5. **The CHANGELOG claim "test cases 60 → 79" disagrees with the measured 63**: `bash tests/run.sh` measured 63 (both the 1.2.3 commit `e3f1cd2` and HEAD are 63; it was 60 = 38+22 in 1.2.2, so this round actually added only 3). This is "documentation does not match the implementation" but falls inside the test/documentation review scope — **suggest the BLD section accepts this when re-checking** (both the Chinese and English CHANGELOGs say 79). This report does not count it as an extra item.
