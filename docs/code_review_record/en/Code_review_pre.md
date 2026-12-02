# Ripple · Full Code Review Report

**Review target**: `repository root`  
**Review date**: 2026-11-15  
**Review scope**: `app/` (PWA frontend: 7 JS + 3 CSS + HTML), `server.js`, `android/` (Java shell: 8 classes + Gradle + Manifest), `app/sw.js`  
**Code size**: frontend JS approx. 2100 + 460 + 420 + 240 + 90 + 80 lines; Java approx. 1500 lines; CSS approx. 1100 lines

---

## 0. One-sentence conclusion

The project structure is clear, comments are detailed, and exception fallback is well done (many try/catch blocks, crash forensics, safeMode degradation). **No fatal syntax error that would immediately cause a white screen was found**: all JS files pass `node --check`; all 29 files in `app/` and `android/app/src/main/assets/www/` have **identical MD5** (build sync is fine); all 175 ids in HTML were compared against JS selectors with none missing.

However, there are **4 high-risk functional defects** (the online playback CORS policy is self-contradictory, a second click on the same search result silently fails to play, volume fade-in ramps to 100%, and settings are largely no-op) and **1 remotely triggerable service crash point** (`server.js` uncaught URI parsing exception; one malformed URL can take down the entire Node process). There are also many fake toggles and dead buttons that "exist in the UI but not in the code."

**Suggested fix priority**: P0 → P1 → P2 → P3.

---

## 1. P0 · Critical issues

### P0-1 `server.js:303` uncaught URI parsing exception → entire service process crashes

**Location**: `server.js` L303

```js
function serveStatic(req, res) {
  let p = decodeURIComponent(req.url.split('?')[0]);   // ← L303
  ...
```

**Actual test result** (after actually starting `node server.js 18098` locally and sending requests):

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
    at serveStatic (repository root/server.js:303:11)
```

One malformed URL (`/%`, `/%zz`, `/%E0%A4%A`) will make the **entire Node process exit**, and all phones / PWAs currently using the service on the LAN will be disconnected. This is not theoretical — **anyone can take it down with a single GET**, which is a remotely triggerable denial of service.

Similarly, `new URL(req.url, 'http://localhost')` at `server.js` L331 throws `TypeError: Invalid URL` for malformed request targets (verified that `new URL('http://[')` throws), and it also has no try/catch.

**Fix**:

```js
let p;
try {
  p = decodeURIComponent(req.url.split('?')[0]);
} catch (e) {
  res.writeHead(400); return res.end('bad request');
}
```

Also wrap the outermost callback of `server.createServer` in a try/catch (or add `process.on('uncaughtException')`). In addition, it is recommended to add a request body size limit for `/ncm/` and `/audio`.

### P0-2 Online playback CORS policy is self-contradictory and may cause "all online songs fail to play"

**Location**: `app/js/player.js` L38-40, `app/js/netease.js` L266, `server.js` L288-300

The three places conflict with each other:

1. `player.js` L39 sets `crossOrigin = 'anonymous'` on **both** audio elements:

   ```js
   el.preload = 'auto';
   el.crossOrigin = 'anonymous';
   ```

   `elA` is specifically used for online streams (`_pickEl`: online→elA, local→elB). **Once `crossOrigin` is set, media element loading is subject to CORS**, and the server must return `Access-Control-Allow-Origin`, otherwise loading fails directly. NetEase Cloud audio CDN (`m*.music.126.net`) usually **does not return an ACAO header**.

2. `netease.js` L266 rewrites the address directly to https and hands it to `<audio>`:

   ```js
   url: String(d.url).replace(/^http:/, 'https:'),
   ```

   **It does not go through any proxy**.

3. `server.js`'s `proxyAudio` (L288) **specifically sets** `Access-Control-Allow-Origin: '*'` and Range passthrough — this is exactly designed to solve CORS. But the frontend **has never called `/audio?u=...` anywhere in the project** (the only hit is in `server.js` itself).

In other words: **the CORS proxy is written but not connected; at the same time, `crossOrigin='anonymous'` is added to the online stream, making CORS a hard requirement.**

Two possible current states (need real-device verification):

- If the NetEase Cloud CDN does not return ACAO → **all online songs fail to load**, manifesting as "Resolving audio source…" forever after clicking a song, then "This song cannot be played."
- If it can indeed play → it means the CDN returns ACAO, and `crossOrigin` is redundant at this point, but **switching to any non-CDN direct-link source will fail immediately** (see P2-13).

**Fix (choose one)**:

- **A. Route online streams through the existing proxy**: `netease.js` changes the url to `` `${Netease.base}/audio?u=${encodeURIComponent(url)}` ``; the proxy already has ACAO and Range, so seeking works.
- **B. Keep direct connection**: remove `crossOrigin='anonymous'` from `player.js` L39 (CORS only affects WebAudio/canvas reads, not normal playback); keep it separately on the local element elB for EQ sampling.

> Side issue: `app/js/app.js` L235's `img.crossOrigin = 'anonymous'` (cover color extraction) has the same problem — most NetEase Cloud cover images do not carry CORS headers, so the canvas is tainted, `getImageData` throws SecurityError → `paletteFor` always falls back to `hashHue`. **The "dynamic cover color extraction" feature has actually never truly extracted colors for online songs.**

### P0-3 The same song in search results, when clicked a second time, "resolves successfully but never plays"

**This is the most hidden and experience-damaging logic defect in this project.**

**Reproduction steps**:

1. Search "Jay Chou" → click any song → plays normally ✅ (at this point `rememberOnline()` has written it into `onlineCache`)
2. Search the same keyword again → click **the same song** → shows "Resolving audio source…", then **nothing happens: neither plays nor reports an error** ❌

**Root-cause chain** (all in `app/js/app.js`):

| Step | Code | Behavior |
|---|---|---|
| 1 | `findTrack(id)` L1698 | Lookup order: `Store.byId()` → `onlineResults` → `_dailyCache` → …。And `Store.byId` internally is `this.all().find(...) || this.cached().find(...)`, where `cached()` is `onlineCache`. **⇒ On the second click, findTrack returns the object in onlineCache (denoted trackA), not the object in the search-result array (trackB)** |
| 2 | `playTrack(track, ctx)` L598 | `ctx = App.onlineResults` (L1435), `i = list.findIndex(...)` matches by **id** → `i` points to **trackB** |
| 3 | `playOnline(trackA, list, i)` L618 | After resolution succeeds, executes `track.src = got.url` (L632) — **src is attached to trackA, trackB.src is still undefined** |
| 4 | `Player.playAt(list, i)` L645 | `list[i]` is **trackB**, `src` is empty → `_needsResolve` is true → hands over to `RippleApp.play(trackB, list)` |
| 5 | `playTrack(trackB, list)` L598 | Hits the guard at L606: `if (_resolvingId === track.id && !track.src) return;` — `_resolvingId` is exactly the same id set by this round of playTrack, and trackB.src is still empty → **silently return** |

**Result**: The URL resolves successfully, the toast disappears, but **trackB in the queue never gets src, `Player.load` is never executed, and the player stays on the previous song**.

Same-origin paths also hit this: the home recommendation carousel (`#carousel`, ctx = `App._dailyCache`) uses the same logic; any scenario where "findTrack hits onlineCache while ctx points to another array" reproduces it.

**Fix** (recommended option 1):

1. **Unify object identity** — after `playOnline` resolves successfully, write src back to the object with the same id in ctx:

   ```js
   track.src = got.url;
   const twin = (list || []).find(x => x && x.id === track.id);
   if (twin && twin !== track) twin.src = track.src;   // ← key
   ```

2. Or in `playTrack`, when `list[i] !== track`, directly do `list[i] = track` (replace the object in ctx with the same reference).

3. Or change the `findTrack` lookup order so `onlineResults` / `_dailyCache` take precedence over `onlineCache`.

### P0-4 Version numbers are inconsistent in four places, and Gradle build artifact version code is lower than the manual script

| Location | Value |
|---|---|
| `android/app/build.gradle` L13-14 | `versionCode 12` / `versionName '1.3.3'` |
| `android/build-apk.sh` | `--version-code 13` / `--version-name 1.3.4` |
| `CrashLog.java` L99 | `version: 1.3.4 (13)` |
| `RippleApp.java` L25 | `version=1.3.4(13)` |
| `app/js/app.js` L1960 (About dialog) | `Version 1.1.0 · build 260` |
| `app/index.html` L398 (`#aboutVer`) | `1.1.0 · build 260` |
| `MainActivity.java` L246 (User-Agent) | `RippleApp/1.1.1` |

**Consequences**:

- The version number users see in "My → About" (1.1.0) is wrong, two minor versions behind the actual APK (1.3.4).
- **The APK built via the Gradle path has versionCode=12 < 13 from the manual script** → overwrite installation reports `INSTALL_FAILED_VERSION_DOWNGRADE`, and users cannot install it. README and BUILD-ANDROID.md both describe the two paths in parallel as equivalent, which is a real release incident.
- The DOM id `#aboutVer` is **never assigned in JS** (no grep hit); it is hardcoded in HTML, so changing the version requires changing two places.

**Fix**: Consolidate version numbers into a single source (`gradle.properties` or `version.txt`), and have build scripts and web version numbers read from it; change `#aboutVer` to be injected by the native bridge `version()`.

---

## 2. P1 · Severe issues (feature does not work / clearly violates UI promises)

### P1-1 Volume fade-in target is 1.0 (100%), not the user-set value

`app/js/player.js` L166:

```js
this._fadeTo(s.fade ? 1 : targetVol, s.fade);
```

`targetVol` (= `this._targetVol`, from the setting `volume: 0.85`) is **completely unused when fade-in is enabled**. Every playback ramps volume from 0 to **100%**, and it never falls back.

- User sets volume to 0.3 → playback still uses full volume.
- After fade-out pause `el.volume = 0`, next playback ramps to 1.0 → audibly "sometimes loud, sometimes quiet."
- `_playMuted()` (L209) uses the correct `want = _targetVol` → **after muted start resumes, it stays at 0.85; normal start stays at 1.0**, so the same song has two volumes.

**Fix**: `this._fadeTo(targetVol, s.fade);` (if you want a "slight overshoot during fade-in" feel, fall back to targetVol after fade-in completes).

### P1-2 There is no volume adjustment entry at all

`store.js` DEFAULTS has `volume: 0.85`, and `app.js` L32 calls `Player.setVolume(S().volume)`, but all `data-set` toggles in `index.html` are:

```text
dynamicColor, glassBlur, animSpeed, compactList, gapless, normalize,
speed, showLyric, showTrans, lyricSize, lyricOffset, mediaSession, notifyQuiet
```

**There is no volume**, and no UI can adjust volume. In WebView, HTML5 audio volume also does not follow system volume keys (unless using MediaSession native controls). **Users actually cannot control volume** — combined with P1-1, volume is completely out of control.

### P1-3 Four settings toggles are "no-op" fake features

| Toggle | Description in HTML | Actual implementation |
|---|---|---|
| `gapless` (gapless playback) | "Preload next track, zero gap between songs" | **No preload logic at all**. `player.js` only has `el.preload='auto'`, no next-track prefetch code |
| `normalize` (volume normalization) | "Level volumes from different sources" | **No implementation at all**. `player.js` creates `gainNode` (L77), but **`gainNode.gain` is never assigned** (grep `gainNode` only has 4 occurrences, all creation/connection) |
| `notifyQuiet` (notifications do not interrupt playback) | "Banner only prompts, does not pause or duck volume" | **Not implemented**. `HttpBridge.notify()` (L155) always uses `IMPORTANCE_LOW` + `setSound(null)`, regardless of the toggle |
| `apiBase` (NetEase Cloud API address) | README explicitly teaches users "My → NetEase Cloud API address" | **There is no such row in the UI**, users cannot change it. `app.js` L35 reads it, but cannot change it |

grep verification: `gapless` / `normalize` / `notifyQuiet` have **0 hits** in `app.js` and `player.js` (they only appear in `store.js` DEFAULTS and `index.html`).

**These four toggles have no observable effect when clicked**, which is the most trust-damaging class of issue (users will think the app is broken).

### P1-4 "Lyric font size" slider has no effect on the main playback page

- `app.js` L159 sets `--lyric-size`, but **no CSS uses `var(--lyric-size)`** (grep: 0 in css).
- `.np-lyric .ln` (the three persistent lyric lines) has hardcoded font size in `base.css` L291-295 (13px / 15.5px).
- `app.js` L832 only sets `style.fontSize` via JS on `.lyric .ln` **after expansion**.

**Result**: When the user drags "Lyric font size" in settings and goes to the playback page to view the three lyric lines — **nothing changes**; it only takes effect after opening full lyrics.

### P1-5 "Animation speed" slider is almost ineffective

`applyVars()` (L154-160) computes `--anim` and `--dur = 0.42/animSpeed`, but:

- `var(--anim)` is referenced **0 times** in CSS;
- `var(--dur)` has only **3 occurrences** (body background transition, body color transition, .np container background);
- The other hundreds of rules hardcode `.2s` / `.3s` / `.42s` / `.38s`.

When dragged to 1.6×, only the background color transition becomes faster; **all transitions, dialogs, and page-switch speeds remain unchanged**.

### P1-6 The "Online" filter always returns 0 songs; online content cannot enter the library

`app.js` L406-412:

```js
function libFiltered() {
  let list = Store.all();               // ← only localTracks (DEMO already cleared)
  if (App.filter === 'local') list = list.filter(t => t.source === 'local');
  else if (App.filter === 'lossless') ...
  else if (App.filter === 'online') list = list.filter(t => t.source === 'online');  // ← always empty
}
```

`Store.all()` = `DEMO.concat(localTracks)`, and `DEMO = []` (`store.js` L43, sample tracks removed since 1.2.4). **Online tracks are not in `Store.all()` at all**, so the "Online" chip on the library page always shows "0 songs" when clicked.

The same root cause also causes:

- The library page is always an empty list when there are no local files (shows "No music here yet"), and **online content cannot enter the library at all**;
- `#recList` (search page "Try these", L452) uses `Store.all().slice(0,4)` → always empty;
- `openNP()` L956-958: `const all = Store.all(); if (all.length) playTrack(all[0], all);` → with no local files, opening the playback page **silently does nothing**;
- `renderQueue()` L885: falls back to `Store.all()` when the queue is empty → opening the "Playlist" sheet shows an **empty list with no empty-state hint**.

### P1-7 "Minutes listened" statistic is always 0

`Store.addPlayed(sec)` (`store.js` L220) is **never called in the entire project** (grep: only 1 definition occurrence in store.js). `#statSongs` (`app.js` L485) reads `Store.state.playedSec / 60` → always 0.

### P1-8 `/ncm/` endpoint has no authentication + CORS `*` → any webpage on the LAN can hijack your NetEase Cloud login session

`server.js` L335-355: `/ncm/<cmd>` accepts arbitrary POST and returns `Access-Control-Allow-Origin: '*'` (L347), **with no token / origin validation**, and internally uses the `MUSIC_U` login session in `.ripple-cookie`.

**Consequences**: Anyone on the same Wi-Fi can open a webpage and use `fetch('http://<your-IP>:8080/ncm/likelist', {method:'POST'})` to use **your account** to fetch your liked list, call `like` to modify your favorites, or even `logout` to kick you offline.

**Also**: `.ripple-cookie` stores the login session in plaintext (the current file already contains a real `NMTID=...`). Although it is already in `.gitignore`, copying/uploading the entire directory will leak it. Recommendations: file permissions `0600` + listen only on `127.0.0.1` by default + add a random token.

### P1-9 `/audio?u=` proxy constitutes SSRF

`server.js` L358-370 only validates that the protocol is http/https and does not validate the target host. Anyone on the LAN can request `http://192.168.x.x/admin` and read the response back. Fix: add a target host allowlist (only allow `*.music.126.net` / `*.music.163.com`), or only allow resolved NetEase Cloud domains.

---

## 3. P2 · Medium issues

### P2-1 Local music import probes serially; large imports are extremely slow

`store.js` L163: `const dur = await this._probe(f);` — each `await` runs one by one in a for loop, and `_probe` (L188-194) must **wait the full 4-second timeout** when metadata cannot be parsed.

**Importing 20 files with unrecognized formats = 80 seconds** (during which the UI only shows a "Importing…" toast, with no progress bar). Change to `Promise.all` concurrency, or reduce the timeout to 1.5s.

### P2-2 Insufficient feedback when autoplay fails

`player.js` L171-181: in catch, if it is not `NotAllowedError`, it does `_emit('sourcefail')` and returns, with `playing = false`. The handler at `app.js` L721 shows a toast, so the main path is okay; but **failures on the `restoreLast()` path only log, with no user-visible prompt**.

### P2-3 `_skipCount` threshold is effectively useless

`app.js` L733-734: `Player.on('state', (p) => { if (p) App._skipCount = 0; });`. As long as a song **briefly** plays successfully (even 0.1 seconds), the count is reset to zero → with a batch of bad sources, it loops infinitely "skip → toast → skip."

### P2-4 Gesture conflicts with lyric scrolling

`app.js` L1842-1872: `#np` has touchstart/move/end bound, and `dy > 8 && fromTop` moves the entire page down. The `fromTop` check is `t.clientY < 220` (L1845); **after expanding lyrics, the lyric list falls exactly in the upper part of the screen**, so users scrolling up/down in lyrics drag the entire playback page down. Add a check: do not trigger pull-down-to-close when the touch target is inside `.lyric` (the scrollable container).

### P2-5 Comments / docs and implementation mismatch extensively

| Documentation claim | Actual |
|---|---|
| README "Gapless playback (preload next track)" | No implementation (see P1-3) |
| README "Volume normalization" | No implementation |
| README "Sleep timer 15/30/60/90 minutes" | `cycleSetting('#sleepVal','sleepMin',[0,15,30,60])` (`app.js` L1641) — **no 90 minutes** |
| README "Lyric font size 11–20px" | HTML slider `min=11 max=19` (`index.html` L305) |
| README "Lyric offset ±3s" | HTML slider `min=-2 max=2` (L310) |
| README "My → NetEase Cloud API address" | That UI does not exist |
| README "Built-in 6 sample tracks" | `DEMO = []`, sample tracks removed; but `app/assets/audio/*.mp3` (6 files, approx. 5.4 MB) and 6 SVG covers **are still packed into the APK**, and are only precached by `sw.js`, never referenced by code → **wasting approx. 5.4 MB** |
| README "In browser, restricted by same-origin policy… fill in proxy address" | `Netease.mode` directly returns `'proxy'` under http(s) (`netease.js` L92), same-origin is enough; docs are outdated |
| `manifest.webmanifest` description | Still says "three layouts", actually only one layout |
| BUILD-ANDROID.md "What exactly is in the APK" | Does not mention `RippleApp`/`CrashLog`/`LogBridge`/`NeteaseClient`/`Weapi`/`StrictModes` — 6 classes total; the actual dex is far more than "MainActivity + HttpBridge about 12 KB" |

### P2-6 Outdated syntax can break old WebViews (minSdk 24 contradicts actual requirements)

The project claims **minSdk 24 (Android 7.0)**, but the frontend uses:

- `app.js` L679: `?? 2` (nullish coalescing, Chrome 80+)
- `store.js` L147: `?.` (optional chaining, Chrome 80+)

If the system WebView on Android 7/8 devices is stuck at Chrome 74–79, **the entire app.js / store.js fails to parse → no script executes → permanent white screen** (not even an error prompt).

CSS side also has version thresholds:

- `color-mix()` (`base.css` L222-226, L368, L833) → Chrome **111+** (2023)
- `:has()` (`components.css` L104) → Chrome **105+** (2022)
- `aspect-ratio` (`base.css` L158, L672) → Chrome **88+**

On old WebViews, `color-mix` failing makes `.np-veil` (playback page overlay) and `.np-sheet::before` (panel background) **completely transparent** → the playback page becomes a pile of text directly over the background image.

**Fix**: Either raise minSdk to 26+ and detect WebView version at startup, or add babel downleveling + prepare CSS fallbacks (for example, add a `rgba(7,7,11,.7)` fallback declaration before `color-mix` for `.np-veil`).

### P2-7 `restoreLast()` blocks startup and can send up to 5 network requests

`app.js` L42: `await restoreLast();` is **awaited** in `boot()`. And `restoreLast` internally (L2049) does a fallback loop for online songs:

```js
for (let k = qualityLevel(); k >= 0; k--) {
  try { const got = await Netease.songUrl(t.neId, k); ... } catch (e) { ... }
}
```

**Up to 5 serial requests**, each up to 22 seconds (native timeout). During this period `registerSW()`, `setInterval`, and `loadHomeOnline()` are all delayed → the UI does not refresh and toasts do not appear for more than ten seconds after startup.

Similarly, `playOnline` (L627-629) also does up to 5 serial fallbacks → **user clicks 10 songs in a row = 50 `song_url` requests**, very likely to trigger NetEase Cloud risk control (return 301 / be rate-limited). Recommendation: try at most 2 quality levels for fallback (exhigh→standard).

### P2-8 Login page polling does not stop, and sends 4 network requests each time

`MainActivity.java` L611-624: `startLoginPoll` calls `harvestLogin` every 900ms, **and only stops when `loginLayer == null`**. Once `harvestLogin` (L626) reads a new `MUSIC_U`, it starts a new thread to run `netease.call("status")`, and `status()` internally sends 4 POSTs (account/get + vip/info/v2 + user/level + song/like/get).

If the login page is left open and the cookie is repeatedly refreshed by the server → threads are repeatedly started and 4 requests are repeatedly sent. Add a "tried N times" limit and debounce `status` calls.

In addition, `song/like/get` in `status()` fetches the **full liked list** (possibly thousands of songs) — it is fetched at startup and every time "Refresh profile" is clicked, which is wasteful and slow.

### P2-9 safeMode silently changes UI and login behavior

`RippleApp.java` L30-35:

```java
int streak = sp.getInt(KEY_BOOT_STREAK, 0);
sp.edit().putInt(KEY_BOOT_STREAK, streak + 1).apply();
StrictModes.safeMode = streak >= 1;
```

One "exit/crash within 3 seconds after startup" → next startup enters safeMode → `MainActivity` L248-255 **skips `CookieManager.setAcceptCookie(true)` and `setAcceptThirdPartyCookies`**, and also disables edge-to-edge.

For users: **the UI appearance suddenly changes (no longer full-screen edge-to-edge), and login may fail, but there is no prompt at all**; it can only automatically recover after "3 consecutive successful startups of 3 seconds." Recommendation: show a clear banner in the UI when in safeMode.

### P2-10 `MainActivity.onPause` calls `resumeTimers()`

`MainActivity.java` L764-771:

```java
protected void onPause() {
    super.onPause();
    try {
        if (web != null) web.resumeTimers();   // ← "resume" timers when going to background?
    } catch (Throwable ignored) {}
}
```

**`onPause` should call `pauseTimers()` / `onPause()`**. Currently, when switched to background, WebView timers continue running (`app.js`'s `setInterval(1000)` continues writing localStorage, `requestAnimationFrame` continues running), **causing continuous background battery drain and disk writes**.

`onResume` (L774-784) likewise only has `resumeTimers()` + `web.onResume()`, **and never `web.onPause()` throughout**. Audio continuing to play may be intentional, but JS timers should not continue.

### P2-11 Notification permission dialog pops up immediately at startup

`MainActivity.java` L100: `askNotificationPermission();` is called unconditionally at the end of `onCreate`. On Android 13+, the "Allow notifications" dialog pops up on first launch — **the user is intercepted just after opening the app before doing anything**, and it is unrelated to "playback." Delay it until the user first clicks "Send test notification."

Also, `onRequestPermissionsResult` is not implemented; after the user denies, `#permHint` still shows "Not authorized," and there is no further guidance.

### P2-12 Static file directory prefix validation is not strict

`server.js` L306: `if (!file.startsWith(ROOT))`, where `ROOT = '<project>/app'`. `path.join` resolves `..` first; if sibling directories such as `app2/` or `app-backup/` exist, `'/../app2/x'` after normalization still starts with `.../app` → false allow (there are no such sibling directories in the current repository; this is a hardening item). The standard way is `file === ROOT || file.startsWith(ROOT + path.sep)`.

### P2-13 Locally imported "Add from link" is muted (CORS taint)

`app.js` L1463-1467: `source: 'local'`. And `player.js` `_pickEl`: online→elA, everything else→elB. **elB is connected into the WebAudio graph via `createMediaElementSource`** (L76), and WebAudio reading cross-origin audio requires CORS headers.

Result: **A cross-origin direct link pasted by the user is judged by the browser as a tainted source → output is muted → no sound at all** (not even an error).

README says "online streams use native decoding (avoid CORS taint)," but this rule does not cover the path of "links added by users themselves."

### P2-14 `HttpBridge.httpGet` is a blocking synchronous bridge and can request arbitrary URLs

`HttpBridge.java` L105: `@JavascriptInterface public String httpGet(String url)` — **synchronous** execution, network blocking up to 15–27 seconds. A synchronous `@JavascriptInterface` method **blocks the WebView JS thread**, freezing the entire UI.

The frontend currently does not call it (no grep reference), but exposing it on the JS bridge is a landmine. Recommendation: switch to the existing `httpGetAsync` (L144), or delete it directly.

Likewise, `HttpBridge.cookie()` (L93) exposes the full cookie (including `MUSIC_U`) to arbitrary JS. If an external page is loaded in the WebView, the cookie leaks directly.

---

## 4. P3 · Minor issues / experience details

| # | Issue | Location |
|---|---|---|
| P3-1 | `toast` icon table lacks `infinite` and `download` → the icons for the two toasts "Roaming" and "Download started" fall back to `i-info` (SVG actually has `i-infinite` / `i-download`) | `app.js` L1972-1976, call sites L1081 / L1195 |
| P3-2 | `#npMore` (top-right "More" button on playback page) has **no event binding at all**; clicking does nothing | `index.html` L443 |
| P3-3 | `#segline` (the four tabs "Songs/Albums/Artists/Downloads" on library page) has **no event binding**; clicking neither switches nor takes effect | `index.html` L117-119 |
| P3-4 | Home "Rankings → More" (`data-act="toplist"`) has **no event binding** | `index.html` L106 |
| P3-5 | `#dailyMore` has a handler, but the `data-act="daily"` attribute is redundant | `index.html` L102 |
| P3-6 | `data-id="${t.id}"` in `rowHTML`/`gridHTML`/`qitem` is **not escaped**. Locally imported id = `'loc_' + filename`; filenames containing quotes break HTML attributes (injection) | `app.js` L290 / L303 / L889 |
| P3-7 | `Store.clearLocal()` does not call `URL.revokeObjectURL()`, leaking audio blob memory | `store.js` L196-201 |
| P3-8 | `Store.load()` does not validate that `saved.history`/`saved.liked` are arrays; when localStorage is corrupted, `h.slice` throws → boot fails | `store.js` L52-60 |
| P3-9 | `Store.cached()` maps all 60 entries on every call; `recent()` also calls `byId()` → O(n·m) | `store.js` L137-145, L225-236 |
| P3-10 | "Restore default settings" (`#rowReset`) only resets the settings array, **without calling** `Player.setVolume/setEQ/setRate`, `syncModeButtons()`, `body.classList.toggle('compact')` → after restore, EQ/volume/speed/play mode/list density are **inconsistent with the UI** | `app.js` L1664-1671 |
| P3-11 | "Restore default settings" also clears `lastTrackId`/`lastPosition` → no longer resumes the last position after restore | `app.js` L1666 |
| P3-12 | Sleep timer only starts once when set, **becomes invalid after switching to background/process kill** (WebView setTimeout is throttled in background), and is not restored after app restart | `player.js` L370-379 |
| P3-13 | After switching `#qualitySeg`, `Player.track.src = null`, but **the currently playing audio element's src does not change**; duration still uses the old `track.duration`, inconsistent behavior | `app.js` L1614 |
| P3-14 | "Buffered progress" is fake: fixed offset `p*100+18`, not `audio.buffered` | `app.js` L767 |
| P3-15 | `Player.duration()` prioritizes `track.duration`; if it is 0, `seek()` is clamped to 0 | `player.js` L115-118, L233-238 |
| P3-16 | `toast()` has no quantity limit; consecutive failures stack and flood the screen | `app.js` L1977-1985 |
| P3-17 | Queue sheet and comment sheet can be opened at the same time (they do not call each other's close), overlapping each other | `app.js` L896-904 / L1091-1098 |
| P3-18 | `Player.on('time')` is triggered by both `timeupdate` and rAF → `updateTimes()` is called about 5 times per second, redundant | `player.js` L40, L316-325 |
| P3-19 | `Log.add` calls `console.log` every time, double-writing with native logs, noisy console | `log.js` L36-39 |
| P3-20 | `LogBridge.write()` rewrites up to 200 KB in full every time; `CrashLog.step()` fully rewrites `Ripple-trace.txt` + one MediaStore write at every step → 10+ full disk writes during startup | `LogBridge.java` L96-140, `CrashLog.java` L45-56 |
| P3-21 | `showLog` uses deprecated `document.execCommand('copy')`, which fails in some browsers | `app.js` L1946 |
| P3-22 | `LRC.merge` uses `Math.round(t*10)` (100ms precision) to match translation timestamps → when original and translated timestamps differ by >50ms, **the entire line's translation is not displayed** | `lrc.js` L34, L38 |
| P3-23 | Home hero title "Late-night low frequencies, and a little warm distortion" is hardcoded and unrelated to current time (it still says "late-night" in the morning) | `app.js` L346 |
| P3-24 | `applyTheme` uses fixed `#07070B/#F1EEEA` to derive status bar, while `refreshSystemBars` uses `currentBarColor()` (accent-derived) → the two sources produce inconsistent colors | `app.js` L86-89 vs L111-131 |
| P3-25 | viewport contains `maximum-scale=1,user-scalable=no` → disables pinch zoom, affecting accessibility for low-vision users | `index.html` L5 |
| P3-26 | `#dockMeta`'s `dataset.id` is assigned but never used | `app.js` L756 |
| P3-27 | `TITLES` constant is defined but never used | `app.js` L1242 |
| P3-28 | `netease.js`'s `prof()` wrapper catches and rethrows as-is, equivalent to no wrapper | `netease.js` L401-407 |
| P3-29 | `App._likeIds` is never assigned → `(App._likeIds || []).includes(t.neId)` is always false (dead code) | `app.js` L790 |
| P3-30 | `syncLikes()` merges the NetEase Cloud liked list using **union**, so locally manually unfavorited items are not removed | `app.js` L580-593 |
| P3-31 | In `updateAccountCard`, `toast('Refreshed', Netease.profile.nickname, 'check')` — when `status()` fails, `Netease.profile` is `null` → **TypeError** (uncaught) | `app.js` L499 |
| P3-32 | `HttpBridge.logout()` calls `clearCookie()` before `post("logout")` (cookie is already empty at this point) → **the NetEase Cloud server session may not actually be logged out**, only locally cleared | `HttpBridge.java` L98, `NeteaseClient.java` L172 |
| P3-33 | `Netease.proxyCall` **has no timeout** (native has 22s); in browser mode, if the API hangs, the UI stays at "Searching…" forever | `netease.js` L48-60 |
| P3-34 | `#plLoading` (right of track count on playlist page) exists in HTML but **no JS writes to it** → always blank | `index.html` L183 |
| P3-35 | `#rowSleep` id is unused; `#aboutVer` is not written by JS (see P0-4) | `index.html` L281, L398 |
| P3-36 | `sw.js` CACHE constant `'ripple-v7'` does not increment with code updates; offline returns old HTML/JS | `app/sw.js` L1 |
| P3-37 | `sw.js` has no `message` event handling SKIP_WAITING; new versions only take effect after all pages are closed | `app/sw.js` |
| P3-38 | CSS dead code: entire `.np-full` / `.np.expanding` blocks, 6 `[data-layout]` rules, `.gcard .pl`, `.scopebar`, `.cmt-wrap` | `base.css` L407-427; `layouts.css` L17-22 / L133-139; `components.css` L76-77 / L104-110 |
| P3-39 | `#listView` is `display:none` in `layouts.css` L147, but `renderHome()` still renders these 6 rows of DOM → meaningless overhead | `app.js` L354 |
| P3-40 | `restoreLast()` internally calls `renderAll()` again (L2041), while `boot()` already called it once before | `app.js` L41 / L2041 |
| P3-41 | `loginWeb` is **not destroyed** in `onDestroy` → WebView leak | `MainActivity.java` L786-797 |
| P3-42 | `loginWeb` has no `shouldOverrideUrlLoading`; clicking links in the login page navigates away and users cannot find "Back" | `MainActivity.java` L574-581 |
| P3-43 | `setAllowUniversalAccessFromFileURLs(true)` + `setAllowFileAccessFromFileURLs(true)` + `setAllowFileAccess(true)` are all enabled; file:// pages can therefore read arbitrary local files and cross-origin fetch arbitrary sites. Combined with `cookie()`/`httpGet()` exposed by `addJavascriptInterface`, the attack surface is relatively large; at least turn off universal access | `MainActivity.java` L237-240 |
| P3-44 | In `NeteaseClient.post`, `conn.getOutputStream()` is called twice (once for write and once for flush) | `NeteaseClient.java` L87-89 |
| P3-45 | `HttpBridge.httpGet`'s `safe()` replaces quotes in Chinese error messages, possibly producing invalid JSON | `HttpBridge.java` L133-138 |
| P3-46 | `ncmPost` (server.js) has no lock on `cookieJar` under concurrent requests; multiple responses setting Set-Cookie at the same time may overwrite and lose each other | `server.js` L120-140 |
| P3-47 | `server.js` lacks `server.on('error')`; `EADDRINUSE` is printed as an uncaught exception | end of `server.js` |

---

## 5. Dead code / redundancy list (safe to delete)

| Location | Content | Notes |
|---|---|---|
| `app/js/app.js` L1242 | `const TITLES = {...}` | Never used |
| `app/js/app.js` L790 | `App._likeIds` | Never assigned |
| `app/js/app.js` L756 | `$('#dockMeta').dataset.id = t.id` | Never read |
| `app/js/netease.js` L401-407 | `prof()` | Catches and rethrows as-is |
| `app/js/player.js` L77-90 | `gainNode` created but `gain` never assigned | Normalization not implemented |
| `app/js/store.js` L37-43, L238 | `DEMO = []` + `g.DEMO` + comment block | Compatibility retained, can delete |
| `app/css/base.css` L407-427 | `.np-full` / `.expanding` | Old full-screen lyric layer, deprecated |
| `app/css/layouts.css` L17-22 | 6 `[data-layout]` rules | JS never sets this attribute |
| `app/css/layouts.css` L133-139 | `.gcard .pl` | HTML has no such element |
| `app/css/components.css` L76-77 | `.scopebar` | Unused |
| `app/css/components.css` L104-110 | `.modal:has(.cmt-wrap)` / `.cmt-wrap` | Switched to sheet solution |
| `app/assets/audio/*.mp3` (6 files, 5.4 MB) + `app/assets/covers/*.svg` (6 files) | Only precached by `sw.js` | Never referenced by code, **recommend removing from package to reduce size** |
| `server.js` L288-370 | `proxyAudio` / `/audio` | Frontend never calls it (the P0-2 fix happens to need it) |

---

## 6. Suggested fix order

**First batch (half a day, greatest benefit)**

1. Add try-catch at `server.js` L303 / L331 — eliminate remotely triggerable process crash (P0-1)
2. Change `player.js` L166 to `this._fadeTo(targetVol, s.fade)` (P1-1)
3. In `playOnline`, write src back to the object with the same id in ctx (P0-3)
4. Clarify whether online streams go through the `/audio` proxy, and decide `crossOrigin` accordingly (P0-2)
5. Consolidate version numbers into a single source and sync `#aboutVer` (P0-4)

**Second batch (1 day)**

6. Hide or implement the 4 no-op toggles: `gapless` / `normalize` / `notifyQuiet` / `apiBase` (P1-3)
7. Connect lyric font size to `.np-lyric .ln`; connect animation speed to major transitions (P1-4, P1-5)
8. Truly merge online tracks into the library (`Store.all()` merges `onlineCache`), fix the "Online" filter, empty library, and empty queue (P1-6)
9. Add a volume slider (P1-2)
10. Connect `addPlayed` to playback timing (P1-7)

**Third batch (experience polish)**

11. Bind functionality to or remove `#npMore` / `#segline` / `data-act="toplist"` (P3-2 ~ P3-4)
12. Fix side-effect synchronization in `#rowReset` (P3-10)
13. Change `onPause` to `pauseTimers()`; delay notification permission request (P2-10, P2-11)
14. Make import concurrent + shorten probe timeout (P2-1)
15. Add token authentication, restrict target domains, and limit request body in `server.js` (P1-8, P1-9)
16. Clean up dead code and the 5.4 MB unused resources

---

## 7. Review method notes

- **Syntax check**: all 8 JS files pass `node --check` (app.js / player.js / netease.js / store.js / lrc.js / log.js / sw.js / server.js).
- **Selector check**: all `$()` / `$$()` selectors in `app/js/app.js` were compared against all 175 ids in `index.html`; **only `#btnReload` / `#btnLogout` do not appear in static HTML** — they are dynamically injected by `updateAccountCard()` and **are not defects**.
- **Static asset consistency**: all 29 files in `app/` and `android/app/src/main/assets/www/` have **identical MD5** (build sync chain is normal).
- **Server behavior**: **actually started `node server.js`** and verified three paths with an HTTP client — normal request 200, `/../server.js` → 403, malformed URL `/%` → **process crash (exit 1)**.
- **Feature search**: cross-project grep and manual confirmation were performed for `gapless` / `normalize` / `notifyQuiet` / `addPlayed` / `_likeIds` / `gainNode` / `--lyric-size` / `var(--anim)` / `/audio` / `toast` icon table, etc.
- **Frontend new-syntax thresholds**: checked `??`, `?.`, `:has()`, `color-mix()`, `aspect-ratio` compatibility with minSdk 24 one by one.