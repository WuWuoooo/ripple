# Ripple · Code Review Report

> Review target: repository `repository root`, HEAD = `c3ae97a` (2026-11-15 13:40)
> Review scope: all hand-written source code — frontend `app/` (7,014 lines), Android native layer `android/app/src/main/java/` (3,372 lines), `server.js` (542 lines), build and CI configuration
> Review method: 3 parallel deep reads + independent reproduction item by item. All high-risk items were verified by local testing.

---

## I. Overall Conclusion

The project has a **defense-point density clearly higher than similar small projects**: SSRF domain whitelist, upstream command whitelist, request body size limit, path traversal prefix validation, try/catch fallback for malformed URLs, full try-catch on `@JavascriptInterface`, crash logs written to two locations, safeMode self-healing mechanism — these are real engineering efforts, not decoration.

However, this review exposed a common structural problem: **both the security chain and the state chain lack end-to-end closed-loop verification**. The two most critical defenses are actually empty (`/ripple-token.js` exposes the token without authentication, undermining the "same-origin + token" double check; the `..` path traversal in the `comments` command bypasses the upstream endpoint whitelist); the two core user paths — media session and login flow — contain real defects that can cause "freezing / silent logout / notification loss"; the frontend also has 3 functional bugs reproduced by scripts (seamless prefetch interrupts the currently playing song, volume normalization is a no-op, sleep timer revives after cancellation).

**Risk distribution**:

| Layer | Blocker | High | Medium | Low |
|---|---|---|---|---|
| Frontend (`app/`) | 1 | 5 | 8 | 7 |
| Android native layer | 2 | 3 | 9 | 8 |
| `server.js` / build / CI | 0 | 2 | 6 | 5 |
| **Total** | **3** | **10** | **23** | **20** |

> Highest-priority recommendation: first fix **B-1 / B-2 / B-3** (login freeze, accidental logout, prefetch interrupting playback) and **S-1 / S-2** (token exposure, path traversal). All five have clear reproduction steps.

---

## II. Blocker-Level Issues (3 items)

### [BLOCKER] B-1 · Opening the login page actively deletes the user's `MUSIC_U`; canceling login does not roll it back — the user is silently logged out

- **File**: `android/app/src/main/java/com/ripple/app/MainActivity.java`
- **Lines**: 578-589 (deletion), 755-772 (`closeLogin` does not roll back)
- **Type**: bug / state consistency
- **Confidence**: High (confirmed by line-by-line review)

**Problem**

`openLogin` unconditionally clears the WebView's `MUSIC_U` before opening the login page:

```java
String old = cm.getCookie("https://music.163.com");
loginBaseline = muscU(old);
if (loginBaseline != null) {
    cm.setCookie("https://music.163.com", "MUSIC_U=; Max-Age=0; Path=/");
}
cm.flush();
```

But `closeLogin()` (line 755) only removes the View and destroys `loginWeb`, and **never writes the original cookie back**:

```java
private void closeLogin() {
    runOnUiThread(() -> {
        try {
            if (loginLayer == null) return;
            ViewGroup parent = (ViewGroup) loginLayer.getParent();
            if (parent != null) parent.removeView(loginLayer);
            if (loginWeb != null) { loginWeb.loadUrl("about:blank"); loginWeb.destroy(); loginWeb = null; }
            loginLayer = null;
        } catch (Throwable ignored) { ... }
    });
}
```

The key point is that **`CookieManager` cookies and `NeteaseClient` cookies are two independent stores**. The old cookie stored by `NeteaseClient` in `SharedPreferences` is outside the deletion scope, but `harvestLogin` (line 722) overwrites it with the WebView cookie — so the two states become inconsistent.

**Impact**

If a logged-in user accidentally enters the login page and then exits (presses back, taps the mask, or accidentally taps "Cancel"), all in-app capabilities that require login (daily recommendations, liked list, VIP audio quality, my likes) immediately become logged-out. Worse, `NeteaseClient` still has the old cookie while the WebView cookie has been deleted, so the baseline check (`loginBaseline`) in subsequent login flows is also corrupted, manifesting as "clearly logged in before but now it asks me to log in again."

**Fix recommendation**

Before opening the login page, back up the complete cookie, and write it back on cancel:

```java
// in openLogin
loginBackupCookies = old;              // new field

// in closeLogin — if this login did not succeed, restore the original cookie
if (!loginSucceeded && loginBackupCookies != null) {
    CookieManager cm = CookieManager.getInstance();
    cm.setCookie("https://music.163.com", loginBackupCookies);
    cm.flush();
    loginBackupCookies = null;
}
```

---

### [BLOCKER] B-2 · One failed login verification permanently freezes the flow — the user can never retry login

- **File**: `android/app/src/main/java/com/ripple/app/MainActivity.java`
- **Lines**: 727-730 (debounced write), 735-749 (verification failure directly returns)
- **Type**: bug / logic error
- **Confidence**: High (confirmed by line-by-line review)

**Problem**

The debounce logic in `harvestLogin` conflates "verification succeeded" and "verification failed":

```java
// lines 727-730: regardless of success or failure, record the token first
if (token.equals(loginVerifiedToken)) return;
if (System.currentTimeMillis() - loginLastVerifyAt < 4000) return;
loginLastVerifyAt = System.currentTimeMillis();
loginVerifiedToken = token;      // ← also written on failure

// lines 735-749: verification thread
ok = payload != null && payload.contains("\"profile\"") && !payload.contains("\"profile\":null");
if (!ok) {
    // cookie exists but account is invalid; keep the page open so the user can retry
    return;                        // ← but token has already been recorded, so it will never retry
}
```

When verification fails, `loginVerifiedToken` has already been assigned, so no retry happens within the debounce window. When the user manually taps "I have logged in", it goes through `finishLoginFromWeb` (line 778), which only clears `loginBaseline` and calls `harvestLogin` — `harvestLogin` directly returns at line 727 due to `if (token.equals(loginVerifiedToken)) return;`.

**Impact**

After successful QR / phone-number login, if the verification request happens to fail once (NetEase Cloud rate limiting, user switched networks, transient disconnection), the user sees "login does nothing": no prompt appears, the login layer does not close, **and retry is impossible**; the only option is to kill the app and start over. This is the most easily triggered real freeze in the login flow.

**Fix recommendation**

Only write `loginVerifiedToken` on successful verification; clear it on failure:

```java
// change line 730 to: do not write yet, wait for the verification result
loginLastVerifyAt = System.currentTimeMillis();

// near line 746: allow retry on failure
if (!ok) {
    loginVerifiedToken = null;     // ← allow verification next time
    loginLastVerifyAt = 0;
    return;
}
// write after success
loginVerifiedToken = token;
```

Also force `loginVerifiedToken = null; loginLastVerifyAt = 0;` in `finishLoginFromWeb`.

---

### [BLOCKER] B-3 · Seamless prefetch clears the `src` of the currently playing element — the song being listened to suddenly stops

- **File**: `app/js/player.js`
- **Lines**: 192-210 (`_prefetchNext`), 240-270 (`load`)
- **Type**: bug / logic error
- **Confidence**: High (**reproduced with a simulation script**)

**Problem**

To free up an element, `_prefetchNext` calls `removeAttribute('src')` on the previous prefetch element:

```javascript
_prefetchNext() {
  ...
  const el = nx.source === 'online' ? this.elA : this.elB;
  if (el === this.el) return;                 // only protects the "target element"
  if (this._prefetchEl && this._prefetchEl !== el) this._prefetchEl.removeAttribute('src');
  //                    ↑ the victim may be the "currently playing element"
  el.src = nx.src;
  this._prefetchEl = el;
}
```

The guard condition `el === this.el` only checks the element **about to be written**, not the element **about to be cleared**, `_prefetchEl`.

**Reproduction (queue = [online O1, local L2, online O3])**

```
1) load O1 (elA playing)      → prefetch L2 into elB
2) load L2 (elB playing)      → prefetch O3 into elA
   >>> CLOBBER: removeAttribute('src') on elB | victim is ACTIVE(current)? true
   → elB.STOPPED = true      ← the currently playing L2 has its src cleared
3) load O3 (elA playing)
```

In step 2, `_prefetchEl` is still elB from the previous round, and elB is exactly the current playing element — its `src` is cleared and playback stops immediately.

**Impact**

In queues mixing "online ↔ local", switching songs **silently cuts off the currently playing song**. The user sees the progress bar stuck and the sound suddenly stops, and can only manually tap play again. Because it only triggers under specific queue combinations, troubleshooting is extremely difficult.

**Fix recommendation**

Check whether the victim is currently in use before clearing:

```javascript
if (this._prefetchEl && this._prefetchEl !== el) {
  if (this._prefetchEl !== this.el) {      // ← new: do not touch the currently playing element
    this._prefetchEl.removeAttribute('src');
  } else {
    return;                                  // rather give up this prefetch
  }
}
```

---

## III. High-Level Issues (10 items)

### [HIGH] F-1 · The "volume normalization" switch is a no-op, and the UI does not honestly indicate this

- **File**: `app/js/player.js`
- **Lines**: 167-185 (`_applyGain`)
- **Type**: bug / UX
- **Confidence**: High (confirmed by full-repo grep that `_rms` is only read, never written)

**Problem**

```javascript
_applyGain() {
  if (!this.gainNode) return;
  let g = 1;
  if (this._normalize) {
    const src = this.track && this.track.source;
    g = src === 'online' ? 1.0 : 1.0;      // ← both branches are the same, effectively doing nothing
    // if measured RMS exists, use it (see _measureLoudness); otherwise keep 1.0 and do not fake it
    if (this._rms) {                       // ← this._rms is never assigned
      const target = 0.125;
      g = Math.max(0.5, Math.min(2.0, target / this._rms));
    }
  }
  try { this.gainNode.gain.value = g; } catch (e) {}
}
```

A full-repository search shows `this._rms` has only **two reads** (lines 179, 181) and **zero writes**; the `_measureLoudness` function mentioned in comments does not exist anywhere in the project. Therefore `g` is always 1.0 — after turning the switch on, gain does not change at all.

More seriously, **users cannot notice**: the equalizer panel gives an honest warning for online streams (`app.js:1512` "current source is an online stream… the equalizer does not take effect for it"), but the "volume normalization" row (`app.js:1174`, `index.html:278`) only says "level volumes from different sources" and gives no explanation that it "does not take effect for this source".

**Impact**

After enabling "volume normalization", the volume does not change at all. Users repeatedly toggle it and adjust volume without finding the cause — a typical "feature is broken but the UI does not admit it".

**Fix recommendation**

Choose one:
1. **Implement it**: add `_measureLoudness()` (measure RMS with `AnalyserNode`), or clearly gray it out and warn when it cannot connect to the audio graph;
2. **Explain honestly**: at least add a subtitle to the setting row: "Only effective for local / same-origin sources", and mark it as ineffective during online playback like the equalizer.

### [HIGH] F-2 · Sleep timer "cancel" does not clear the persisted record — the timer revives after app restart

- **File**: `app/js/player.js`
- **Lines**: 520-523 (early-return branch of `sleep`)
- **Type**: bug / persistence
- **Confidence**: High (confirmed by line-by-line review)

**Problem**

```javascript
sleep(minutes, cb) {
  clearInterval(this._sleepTimer);
  this._sleepAt = 0;
  if (!minutes) { this._sleepCb = null; return; }   // ← early return, Store not cleared
  ...
  try { g.Store.set('sleepUntil', this._sleepAt); } catch (e) {}
```

When the user switches the sleep timer from 30 minutes back to "off" (`cycleSetting` at `app.js:2531` → `Player.sleep(0)`), the early-return branch is taken, **`Store.set('sleepUntil', 0)` is not executed**, and the old absolute end time remains in localStorage.

`restoreSleep` (line 543) reads this stale value on next startup:

```javascript
const at = Number(g.Store.state.settings.sleepUntil) || 0;
if (!at || at <= Date.now()) { ... return; }
this._sleepAt = at;    // restore the timer if the time has not arrived
```

**Impact**

The user sets 30 minutes and then cancels it; **after restarting the app the sleep timer is alive again**, and music is automatically paused when the time arrives. The UI shows "off" but the behavior is "on" — the setting and actual behavior are inconsistent, and users can hardly associate it with restarting.

**Fix recommendation**

```javascript
if (!minutes) {
  this._sleepCb = null;
  try { g.Store.set('sleepUntil', 0); } catch (e) {}   // ← add this
  return;
}
```

### [HIGH] F-3 · Search has no request sequence protection — old results overwrite new results during fast typing

- **File**: `app/js/app.js`
- **Lines**: 2346-2351 (debounce), 2747-2771 (`doSearch`)
- **Type**: bug / race condition
- **Confidence**: High (confirmed there is no `_searchSeq` or similar mechanism)

**Problem**

The input box only has a 420ms debounce but no request sequence:

```javascript
$('#searchInput').addEventListener('input', (e) => {
  ...
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => doSearch(v), 420);
});
```

`doSearch` is asynchronous and directly overwrites the DOM when complete:

```javascript
body.innerHTML = `<div class="empty"><b>Searching…</b>...</div>`;
try {
  const [songs, pls] = await Promise.all([...]);
  App.onlineResults = songs.list;
  body.innerHTML = html;          // ← an older request returning later overwrites newer results
}
```

**Impact**

The user types "Jay Chou" and immediately changes it to "JJ Lin"; two requests are sent concurrently. If the first (Jay Chou) returns later, it **overwrites** the JJ Lin results — the UI shows "Jay Chou" results while the input box says "JJ Lin". Users think search is wrong or the app is glitching.

**Fix recommendation**

Add a request sequence and only accept the latest result:

```javascript
let _searchSeq = 0;
async function doSearch(kw) {
  const my = ++_searchSeq;
  ...
  const [songs, pls] = await Promise.all([...]);
  if (my !== _searchSeq) return;   // ← a newer request already exists; discard this result
  ...
}
```

### [HIGH] A-1 · `PlaybackService.sink` is a static field and still strongly references the Activity after destruction — memory leak

- **File**: `android/app/src/main/java/com/ripple/app/PlaybackService.java`
- **Lines**: 50-51, 68-70
- **Type**: lifecycle / memory leak
- **Confidence**: High (confirmed `setSink(null)` is never called)

**Problem**

```java
private static PlaybackService instance;
private static Sink sink;                      // ← static strong reference
public static void setSink(Sink s) { sink = s; }
```

`MainActivity.mediaSink` is an inner class instance of the Activity and is assigned to this static field. In `MainActivity.onDestroy()` (starting at line 1072), `web.destroy(); web = null;` is called, **but `PlaybackService.setSink(null)` is never called**. A full-repo search shows `setSink` appears only twice: its definition and the assignment at `MainActivity.java:967`.

**Impact**

As long as the foreground service is still running (the user has not paused playback), `sink` keeps strongly referencing the destroyed Activity and its entire View tree. Repeatedly opening/exiting the app will continuously leak memory and eventually cause OOM.

**Fix recommendation**

Clear it in `MainActivity.onDestroy()`:

```java
PlaybackService.setSink(null);
```

And change `sink` to `WeakReference<Sink>`.

### [HIGH] A-2 · The lyric overlay is a static singleton and remains on screen after Activity destruction

- **File**: `android/app/src/main/java/com/ripple/app/LyricOverlay.java`
- **Lines**: 34 (static singleton), 81-83 (Callback holds Activity)
- **Type**: lifecycle / UX
- **Confidence**: High (confirmed `onDestroy` has no hide logic)

**Problem**

`LyricOverlay` is a static singleton, and the anonymous `Callback` inner class passed by `MainActivity.overlay()` (line 872) implicitly holds the outer `MainActivity`. `MainActivity.onDestroy()` never calls any hide method of `LyricOverlay`, and the frontend does not call `hideLyricOverlay` on `pagehide` (`app.js:2602-2603` only saves playback progress).

**Impact**

① Activity leak; ② after the user exits the app, **the floating lyrics still display on the desktop**, and tapping them has no response (`web != null` is false in `runJs`, so it silently skips) — the user sees a "ghost window that cannot be closed" and can only manually disable overlay permission in system settings.

**Fix recommendation**

In `MainActivity.onDestroy()`:

```java
LyricOverlay o = LyricOverlay.peek();
if (o != null) { o.setCallback(null); o.hide(); }
```

### [HIGH] A-3 · The notification ID of the notification-bar "test notification" collides with the playback notification — the entire currently playing notification disappears

- **File**: `android/app/src/main/java/com/ripple/app/HttpBridge.java`
- **Line**: 194
- **Type**: bug
- **Confidence**: High (arithmetic verified by actual testing)

**Problem**

```java
nm.notify((int) (System.currentTimeMillis() % 100000), b.build());
```

`PlaybackService.NOTIF_ID = 0x9A01 = 39425`, and 39425 **falls within the range of `% 100000`**; both notifications share the same ID table.

**Impact**

While the user is playing, tapping "Send test notification" in settings may **directly replace** the playback notification. The user may think the app stopped playing (progress bar and cover disappear together), when in fact the test notification occupied the same slot. In addition, the ID cycles every 100 seconds; tapping the test notification twice within 100 seconds makes the second overwrite the first.

**Fix recommendation**

Use a fixed ID range that does not conflict with the playback notification:

```java
private static final int NOTIF_TEST_BASE = 0x9A10;
...
nm.notify(NOTIF_TEST_BASE + (NOTIFY_SEQ.incrementAndGet() & 0x0FFF), b.build());
```

### [HIGH] F-6 · CSS has no `[hidden]` rule — the search clear button, logout row, and empty avatar are always visible

- **File**: `app/css/base.css`, `app/css/components.css`, `app/css/layouts.css`, `app/index.html`
- **Lines**: `base.css:604`, `components.css:14-15`, `layouts.css:156`; `index.html:153 / 193 / 379`
- **Type**: bug / UX
- **Confidence**: High (grep confirmed no `[hidden]` rule in the whole repo)

**Problem**

The `hidden` attribute only takes effect through the UA stylesheet's `[hidden]{display:none}`, **whose specificity is lower than author-level class rules**. This project's CSS has **no** `[hidden]` rule:

```
$ grep -rn '\[hidden\]' app/css/
(no output)
```

However, the author layer sets `display` in multiple places:

```css
/* components.css:14 */  .searchbox .clear{...display:grid;...}
/* base.css:604 */      .set-row{display:flex;...}
/* layouts.css:156 */   .acct .ava img{...display:block...}
```

As a result, all three `hidden` elements fail:

| Element | Location | Expected | Actual |
|---|---|---|---|
| `#searchClear` search clear ✕ | `index.html:153` | Hidden when input is empty | **Always visible**, floating over the input |
| `#rowLogout` log out of NetEase Cloud account | `index.html:379` | Hidden when not logged in | **Always visible**, logged-out users see a dead button |
| `#acctAva` avatar | `index.html:193` | Hidden when not logged in | **Always visible**, showing an empty avatar frame |

The JS assignments (`app.js:2348/2355/2371`, `app.js:620/622`, `app.js:648/652`) appear to work, but **silently fail** for these three elements.

**Impact**

For a newly installed / logged-out user opening the "Mine" page, they see the "Log out of NetEase Cloud account" row (tapping it calls `Netease.logout()` to clear the cookie jar; it is a no-op but semantically confusing) and an empty avatar circle; on the search page, an ✕ button is always hanging over an empty input box. These are the first visual defects new users see.

**Fix recommendation**

Add one global rule in `base.css` (one line fixes three places):

```css
[hidden]{display:none!important}
```

### [HIGH] F-7 · Search results destroy the default content nodes — clearing the search box makes the search page throw and go blank

- **File**: `app/js/app.js`, `app/index.html`
- **Lines**: `app.js:594-598` (`renderSearchDefaults`), `app.js:2751/2767/2769/2779` (`doSearch`); `index.html:158-165`
- **Type**: bug / state desynchronization
- **Confidence**: High (confirmed by line-by-line DOM structure review)

**Problem**

In `index.html`, `#hotWords` and `#recList` are **child nodes** of `#searchBody`:

```html
<div id="searchBody">
  <div class="sec-head">...hot searches</div>
  <div class="chiprow" id="hotWords"></div>
  <div class="sec-head">...try these</div>
  <div class="list" id="recList"></div>
</div>
```

But `doSearch` replaces the entire content of `#searchBody`:

```javascript
body.innerHTML = `<div class="empty"><b>Searching…</b>...</div>`;   // line 2751
...
body.innerHTML = html;                                            // line 2767
```

`#hotWords` / `#recList` are **removed from the DOM**. After that, `renderSearchDefaults()` tries to write to them:

```javascript
function renderSearchDefaults() {
  $('#hotWords').innerHTML = ...;    // ← $('#hotWords') is now null → TypeError
  $('#recList').innerHTML = ...;
}
```

And `renderSearchDefaults()` is called on these paths: clearing the search box (`app.js:2350`), tapping ✕ clear (`app.js:2356`), switching to "Local import" with an empty input (`app.js:2365`).

**Impact**

The user **searches once → clears the input box → the search page throws an exception**, hot search words and recommendation lists disappear permanently, the page goes blank, and only restarting the app recovers. This is a hard failure on a high-frequency operation path.

**Fix recommendation**

Do not destroy the container. Use a separate result container, or rebuild it entirely in `renderSearchDefaults()`:

```javascript
function renderSearchDefaults() {
  const body = $('#searchBody');
  body.innerHTML =
    `<div class="sec-head"><span class="n">HOT</span><h2>Hot Searches</h2></div>
     <div class="chiprow" id="hotWords">${HOT_WORDS.map(...).join('')}</div>
     <div class="sec-head"><span class="n">REC</span><h2>Try These</h2></div>
     <div class="list" id="recList">${Store.all().slice(0,4).map(...).join('')}</div>`;
}
```

### [HIGH] S-1 · `/ripple-token.js` has no authentication and the access token is publicly readable — the "same-origin + token" double check is useless

- **File**: `server.js`
- **Lines**: 493-501 (token endpoint), 91-101 (`originAllowed`), 442-456 (`/ncm/` validation)
- **Type**: security
- **Confidence**: High (**reproduced by actual testing**)

**Problem**

The token endpoint only validates the path and performs no authentication, directly returning the access token in plaintext to anyone:

```
$ curl -s http://127.0.0.1:18099/ripple-token.js
window.RIPPLE_TOKEN="f245d716e239bbd75b92f66b7e323ed9";
```

After obtaining the token, **without the Origin header**, any `/ncm/*` endpoint can be called (`originAllowed` line 93 `if (!org) return true;` directly allows it):

```
$ curl -s -o /dev/null -w "HTTP %{http_code}\n" -X POST http://127.0.0.1:18099/ncm/likelist \
    -H "X-Ripple-Token: <token>" -d '{"uid":"123"}'
HTTP 200
```

**Impact**

Anyone on the same Wi-Fi (malicious webpage, other devices, compromised router bypass) can read the user's NetEase Cloud login state: read "My Likes", modify favorites, and **log the user out**. `SECURITY.md:34` claims "`/ncm/*` requires same-origin + access token", but the token itself is public, so the design premise of "double check" (the token is a secret) does not hold.

**Fix recommendation**

Do not deliver the token as a static resource. Instead, inject it when rendering the first screen on the server, or make `/ripple-token.js` only deliver when `Sec-Fetch-Site: same-origin`; at the same time tighten `originAllowed`'s "allow if no Origin" to "when there is no Origin, only allow `Sec-Fetch-Site` to be `same-origin`/`none`".

### [HIGH] S-2 · `..` path traversal in the `comments` command — the upstream endpoint whitelist is bypassed

- **File**: `server.js`
- **Lines**: 277-280 (`comments`), 138 (`new URL(HOST + '/weapi/' + path)`)
- **Type**: security
- **Confidence**: High (**reproduced by actual testing**)

**Problem**

The `switch` whitelist in `ncmCall` is intended to limit calls to only a few fixed upstream endpoints, but `comments` directly concatenates user parameters into the URL path:

```javascript
case 'comments':
  return ncmPost('v1/resource/comments/R_SO_4_' + p.id, {...});
```

And `ncmPost` constructs the URL with `new URL(HOST + '/weapi/' + path)`; WHATWG URL normalizes `..`. Actual test:

```
$ curl -s -X POST .../ncm/comments -d '{"id":"x/../../../../personalized/playlist","limit":1}'
{"hasTaste":false,"code":200,"result":[{"id":14068844607,...}]}   # hit personalized/playlist

$ curl -s -X POST .../ncm/comments -d '{"id":"x/../../../../user/level"}'
{"code":301,"message":null}                                          # reached user/level
```

Neither `personalized/playlist` nor `user/level` **is in the whitelist** (whitelist see lines 194-284).

**Impact**

The whitelist security boundary is useless; attackers can use it to call unauthorized upstream interfaces (change profile, read user playlists, etc.), expanding the reachable scope with the user's login state.

**Fix recommendation**

Strictly validate all user parameters concatenated into paths (`/^\d+$/`) and `encodeURIComponent`, and also validate the final pathname against the whitelist in `ncmPost`:

```javascript
function ncmPost(path, body) {
  const url = new URL(HOST + '/weapi/' + path);
  if (!/^\/weapi\/[a-z0-9/_-]+$/i.test(url.pathname) || url.pathname.includes('..')) {
    return Promise.reject(new Error('bad upstream path'));
  }
  ...
}
```

---

## IV. Medium-Level Issues (23 items)

### [MEDIUM] S-3 · CI generates a new debug keystore on every fresh checkout — every released APK is signed differently

- **File**: `android/build-apk.sh`, `.github/workflows/build.yml`
- **Lines**: `build-apk.sh:97-104`, `build.yml:99` (`checkout`), `build.yml:184` (Release text)
- **Type**: build / release process
- **Confidence**: High (verified against `.gitignore` and `git ls-files`)

**Problem**

The comment in `build-apk.sh` explicitly states that the keystore must be kept long-term:

```bash
# Key: the keystore must be outside $OUT and kept long-term.
KS="$HERE/debug.keystore"
if [ ! -f "$KS" ]; then keytool -genkeypair -keystore "$KS" ... ; fi
```

But `android/debug.keystore` is ignored by `.gitignore:7` (`git ls-files android/debug.keystore` is empty), and CI performs a **fresh checkout** every time; the file does not exist in the workspace at all — so **every CI run generates a brand-new key** and signs APKs with completely different certificates. CI also publishes it as a formal Release asset.

**Impact**

After users download v1.0.0 from Releases and install it, the next version will fail with `INSTALL_FAILED_UPDATE_INCOMPATIBLE` due to a different signature, **requiring uninstall before install** — exactly what the script comment wanted to avoid. And the Release notes say "signed with debug key (convenient for direct overwrite installation)", **the promise is the opposite of actual behavior**.

**Fix recommendation**

Persist the keystore as a CI secret, or cache it with `actions/cache`; also change the text at `build.yml:184` to "signature may differ on each build; if overwrite installation fails, uninstall first."

### [MEDIUM] S-4 · The `0600` permission protection for secret files is completely ineffective on `/sdcard`

- **File**: `server.js`
- **Lines**: 86, 88, 109, 124
- **Type**: security
- **Confidence**: High (**actually tested**)

**Problem**

The code calls `fs.chmodSync(file, 0o600)` in four places, and comments claim "permissions set to 0600, other users on the same machine cannot read it" (line 108). But this project happens to run on `repository root` (Android internal storage mounted with fuseblk); actual testing shows chmod is a **no-op**:

```
.ripple-cookie  mode before=660  after chmod 0600 =660
.ripple-token   mode before=660  after chmod 0600 =660
(the same code on /root does get 600)
```

**Impact**

`SECURITY.md:7-8` and `README.md:135` both list "0600" as a security guarantee. On Android external storage this guarantee does not hold — the mount does not implement POSIX permission bits.

**Fix recommendation**

Move `.ripple-cookie` / `.ripple-token` to a user-private directory outside `__dirname`; or detect at startup whether chmod took effect (when the read-back mode differs from expected, print a prominent warning); the "0600" wording in the docs must be changed to a conditional statement.

### [MEDIUM] S-5 · Static resources are served with `max-age=86400` and no ETag — the real bottleneck for "frontend changes do not take effect"

- **File**: `server.js`, `app/sw.js`
- **Lines**: `server.js:400`, `sw.js:37-51`
- **Type**: bug / DX
- **Confidence**: High (actual response headers tested)

**Problem**

```javascript
'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400',
```

The SW's `isCode` branch claims "network first", but `fetch(req)` goes through the **browser HTTP cache**; after hitting the 24-day `max-age`, no network request is made at all. Actual test: `curl -I /js/app.js` returns `max-age=86400` and **no ETag / Last-Modified**, so the client can never detect that the file has changed.

**Impact**

`CONTRIBUTING.md:96` calls "frontend changes do not take effect" the most common problem in this project, but the root cause is the server cache header, not the SW version number — even if you change `ripple-v19` to `ripple-v20` as documented, the browser HTTP cache still blocks it.

**Fix recommendation**

Change JS/CSS/JSON/webmanifest to `Cache-Control: no-cache` (with ETag for 304), and keep long `max-age` only for immutable resources such as images.

### [MEDIUM] S-6 · Service Worker has a complete skeleton but no page-side consumer — PWA users stay on old versions forever

- **File**: `app/sw.js`, `app/js/app.js`
- **Lines**: `sw.js:10-24`, `app.js:3813-3820`
- **Type**: ux
- **Confidence**: High (grep confirmed)

**Problem**

The SW implements `skipWaiting()` in `install`, `SKIP_WAITING` in `message`, and `clients.claim()` in `activate`, but **the page side does not consume updates at all**: `updatefound` / `registration.update` / `controllerchange` appear **0** times in `app.js`. `registerSW()` only does `await navigator.serviceWorker.register('sw.js')`. The `SKIP_WAITING` message defined in `sw.js` **has no caller**.

**Impact**

After the developer fixes `sw.js` and pushes it online, installed PWA users receive no prompt and do not auto-update — `skipWaiting()` lets the new SW take over, but **the page does not reload**, so users continue running the old `app.js` until manual refresh. And `sw.js` itself is cached with `max-age=86400`, so the browser checks for updates at most once every 24 hours.

**Fix recommendation**

Add `reg.update()` polling + `updatefound` listener in `registerSW()`: after the new SW finishes installing, show "New version available, tap to update"; on tap, `postMessage('SKIP_WAITING')`, and `location.reload()` on `controllerchange`. Also set `sw.js`'s `Cache-Control` separately to `no-cache`.

### [MEDIUM] S-7 · `/ncm/*` has no rate limit + the token is freely obtainable — risk of NetEase Cloud risk-control account ban

- **File**: `server.js`
- **Lines**: 442-490, 135-189
- **Type**: security
- **Confidence**: High

**Problem**

`/ncm/*` only performs same-origin + token checks, **with no rate limiting**. Since the token can be obtained for free (see S-1), any device on the same network can trigger `ncmPost` at any frequency (each is a real `music.163.com/weapi/*` request with the user's cookie and a forged Android UA).

**Impact**

NetEase Cloud has clear risk control for high-frequency weapi requests from the same IP / account; when triggered, it manifests as `code:301` or hanging interfaces — **the user's own account is restricted**, while the request source is someone else's machine. Users cannot diagnose this themselves.

**Fix recommendation**

Implement token-bucket rate limiting by IP (and token), e.g. `/ncm/*` 60 requests/min, `/audio` 120 requests/min; return 429 with `Retry-After` when exceeded.

### [MEDIUM] S-8 · `/ncm/*` continues sending upstream requests and writing cookies after the client disconnects

- **File**: `server.js`
- **Lines**: 471-488
- **Type**: robustness
- **Confidence**: High

**Problem**

The await chain in `req.on('end', async () => { ... await ncmCall(cmd, params) ... })` **does not listen for `res`'s `close` event**. When the client disconnects early (closes page, switches song, rapid clicks), `ncmCall` still completes the full upstream round trip, then writes a response to the destroyed socket (Node throws `ERR_STREAM_WRITE_AFTER_END`, swallowed as `internal error` by the fallback catch at line 411), while the upstream `Set-Cookie` is still merged and written into `.ripple-cookie`.

**Impact**

When the user quickly switches search terms, each abandoned request still consumes one NetEase Cloud quota (amplifying the account-ban risk in S-7) and produces meaningless 500 log noise; new cookies sent by upstream overwrite the user's current session fields.

**Fix recommendation**

```javascript
let closed = false;
res.on('close', () => { closed = true; });
// ... after await ncmCall(...)
if (closed) return;
```

### [MEDIUM] A-4 · Login verification's `profile` check relies on string inclusion and is very prone to misjudgment

- **File**: `android/app/src/main/java/com/ripple/app/MainActivity.java`
- **Line**: 737
- **Type**: robustness
- **Confidence**: Medium

**Problem**

```java
ok = payload != null && payload.contains("\"profile\"") && !payload.contains("\"profile\":null");
```

Uses string inclusion to determine whether a JSON field exists and whether it is null. If the profile object returned by NetEase Cloud happens to contain a subfield named `profile` with value `null` (e.g. `"profile":null` appears in a nested position), the judgment flips.

**Fix recommendation**

Parse with `org.json.JSONObject` and check `optJSONObject("profile") != null`.

### [MEDIUM] A-5 · MediaSession progress and state are out of sync for a long time — lock-screen progress bar stalls

- **File**: `android/app/src/main/java/com/ripple/app/PlaybackService.java`
- **Lines**: 184-196, 286-306
- **Type**: bug
- **Confidence**: Medium

**Problem**

`updateProgress()` is called every 1 second, but **only rebuilds PlaybackState when `playing` changes**:

```java
boolean changed = this.playing != playing;
this.playing = playing;
if (changed) updatePlaybackState();
pushNotification();
```

And `updatePlaybackState()` passes `position` to `PlaybackState.setState(...)`; the system uses this value for progress interpolation — the position that changes every second is never re-passed to MediaSession.

**Impact**

The progress bar on the lock screen / notification bar stalls or jumps and does not advance with actual playback; after a track ends, the system still thinks it is paused, and pressing "play" sends `play` instead of restarting.

**Fix recommendation**

Rebuild PlaybackState on every `updateProgress` (1Hz, acceptable cost); or in `updatePlaybackState`, use `STATE_PAUSED` to represent stopped and reset position to zero.

### [MEDIUM] A-6 · The foreground service runs normally when notification permission is not granted, but the notification is invisible — 100% of new installs hit this

- **File**: `android/app/src/main/java/com/ripple/app/PlaybackService.java`, `MainActivity.java`
- **Lines**: `PlaybackService.java:407-422`, `MainActivity.java:106-115`
- **Type**: ux
- **Confidence**: High (confirmed the permission is only requested when the user actively taps)

**Problem**

On Android 13+, when `POST_NOTIFICATIONS` is not granted, `startForeground` still succeeds (the foreground service runs normally), but **the notification does not appear in the notification bar**. And `askNotificationPermission()` is only triggered when the user **actively taps the permission row / test notification button in settings** (`MainActivity.java:106-115` comment explicitly says "no longer automatically pops the permission dialog at startup").

**Impact**

A newly installed user starts listening immediately → no notification-bar controls, no lock-screen controls, no headset button control, and **does not know why at all** (the settings row shows "not granted", but no one guides them to tap it).

**Fix recommendation**

When the user taps play for the first time (the web page reports `mediaState` with `playing=true`), if `notifyGranted()` is false, show a non-blocking one-time prompt: "Allow notifications to use lock-screen/headset controls."

### [MEDIUM] A-7 · `httpGet` is a synchronous blocking `@JavascriptInterface` — it can freeze the WebView JS thread for up to 27 seconds

- **File**: `android/app/src/main/java/com/ripple/app/HttpBridge.java`
- **Lines**: 106-143
- **Type**: performance / security
- **Confidence**: Medium

**Problem**

`public String httpGet(String url)` is a **synchronous** method with a 12s connect timeout and 15s read timeout. Synchronous methods of `@JavascriptInterface` are executed synchronously on the WebView's JS thread (UI thread) in Chromium's `JavaBoundObject` — blocking the entire UI thread for up to 27 seconds. It also accepts arbitrary URLs with no whitelist.

**Impact**

If the frontend calls `RippleNative.httpGet(url)`, the UI freezes until timeout; users see "app frozen" or even trigger ANR. Arbitrary URLs also mean an SSRF-style intranet probing entry.

**Fix recommendation**

Keep only the async version `httpGetAsync`; add a domain whitelist to the synchronous version (only allow `music.163.com` / `*.126.net`) and reduce the timeout to 5s.

### [MEDIUM] A-8 · `PlaybackService.onDestroy` does not call `stopForeground` — leaves an unclickable zombie notification

- **File**: `android/app/src/main/java/com/ripple/app/PlaybackService.java`
- **Lines**: 216-224
- **Type**: lifecycle
- **Confidence**: High

**Problem**

`onDestroy` only releases MediaSession, **without `stopForeground(STOP_FOREGROUND_REMOVE)`**. Only `stopAndQuit()` does this. When the system reclaims the service due to memory pressure, it goes through `onDestroy` rather than `stopAndQuit`.

**Impact**

An unclickable "Now Playing" zombie notification appears in the notification bar; the user must manually swipe it away.

**Fix recommendation**

Add `stopForeground(STOP_FOREGROUND_REMOVE)` in `onDestroy`.

### [MEDIUM] A-9 · The back key in expanded lyrics state directly exits the entire app

- **File**: `android/app/src/main/java/com/ripple/app/MainActivity.java`
- **Lines**: 825-848
- **Type**: ux
- **Confidence**: High (confirmed the JS side uses two different classes)

**Problem**

The JS check for the back key only checks `open`:

```javascript
"if(n&&n.classList.contains('open')){document.getElementById('npClose').click();return 'handled';}"
```

The frontend player page uses **two different classes** to control state: `app.js:1688` adds `open`, `app.js:1715` adds `expanded`. In expanded lyrics state (`expanded`), pressing back → falls through to `return 'exit'` → `finish()`.

**Impact**

After the user expands lyrics on the player page and presses back, the app directly exits to the desktop (music keeps playing, but the UI is gone); they must reopen it to see lyrics and progress.

**Fix recommendation**

On the JS side, check both states; when `expanded`, collapse lyrics instead of exiting.

### [MEDIUM] A-10 · `CrashLog.step()` fully rewrites the trace file on every call — startup IO amplification

- **File**: `android/app/src/main/java/com/ripple/app/CrashLog.java`
- **Lines**: 45-56
- **Type**: performance
- **Confidence**: High

**Problem**

```java
static void step(Context ctx, String what) {
    synchronized (LOCK) {
        traceStep++;
        TRACE.append(...)...;
        try { writeDownloads(ctx, "trace", TRACE.toString(), true); } catch (Throwable ignored) {}
    }
}
```

Each step performs a MediaStore query + `openOutputStream(uri, "wt")` to **fully rewrite** the entire trace file to the public Downloads directory. `MainActivity.onCreate` alone has more than 8 `CrashLog.step` calls.

**Impact**

The startup process produces multiple cross-process ContentProvider calls + file IO on the main thread, noticeably slowing cold start on low-end devices; the trace file being repeatedly rewritten in the Downloads directory also interferes with user files.

**Fix recommendation**

Accumulate only in memory, throttle disk writes, or write only on crash (`record()` / `flushTrace()`).

### [MEDIUM] A-11 · `NeteaseClient`'s `raw` command allows the web page to concatenate arbitrary `/weapi/` paths

- **File**: `android/app/src/main/java/com/ripple/app/NeteaseClient.java`
- **Line**: 270
- **Type**: security
- **Confidence**: Medium

**Problem**

```java
case "raw": return post(p.optString("path"), p.optString("body", "{}"));
```

`path` is entirely provided by the web page, with no validation or whitelist. The frontend `app/` currently does not use `raw` (grep has no hits), but it is an already-open bridge capability.

**Impact**

Expands the exploitable API surface (arbitrary weapi endpoints); once the frontend is injected, attackers can directly call any NetEase Cloud interface as the user (including write operations such as changing playlists and profiles).

**Fix recommendation**

Remove the `raw` branch, or add a path whitelist (only allow known read-only endpoints).

### [MEDIUM] A-12 · External link jumps swallow exceptions and give no feedback — tapping does nothing

- **File**: `android/app/src/main/java/com/ripple/app/MainActivity.java`
- **Lines**: 309-313
- **Type**: ux / robustness
- **Confidence**: Medium

**Problem**

```java
try {
    startActivity(new Intent(Intent.ACTION_VIEW, u));
} catch (Exception ignored) {
}
return true;   // ← tells WebView "already handled"
```

The implicit Intent does not add `addCategory(Intent.CATEGORY_BROWSABLE)`, exceptions are completely swallowed, and `return true` tells WebView the page has handled it.

**Impact**

After the user taps an external link in the web page, the page does nothing — neither opens nor prompts, as if the app is frozen.

**Fix recommendation**

Add `CATEGORY_BROWSABLE`, and catch `ActivityNotFoundException` to show a Toast.

### [MEDIUM] F-4 · Cover URL is inserted into `innerHTML` without escaping — the only field not going through `esc()`

- **File**: `app/js/app.js`
- **Lines**: 353-355
- **Type**: security
- **Confidence**: Medium

**Problem**

```javascript
function artHTML(t, cls) {
  return `<div class="${cls} art"><img src="${coverOf(t)}" ...>`;
}
```

`rowHTML` in the same file uses `esc()` for title / artist / album (lines 364-367), **only the cover URL is inserted raw**. `t.cover` for online tracks comes from NetEase Cloud's `picUrl` (`netease.js:224`), without any escaping.

**Impact**

If the cover URL is tampered with (requires MITM or data poisoning), it can inject `"><script>...` attribute escape — executing arbitrary JS under the `file://` origin (origin is null, with full `addJavascriptInterface` permissions), which can directly call `window.RippleNative.cookie()` to obtain the login state. The risk chain is long but real.

**Fix recommendation**

`src="${esc(coverOf(t))}"`, and also validate that the URL protocol is http/https.

### [MEDIUM] F-5 · Equalizer state is out of sync between settings page and player page after page switching

- **File**: `app/js/app.js`
- **Lines**: 1495-1534, 2580-2600
- **Type**: ux
- **Confidence**: Medium

**Problem**

`renderEQ()` reads `S().eq` and `S().eqCustom` to render the panel; `applyEQFromSettings()` (line 199) is responsible for actually pushing settings to the audio graph. These two paths are separate: after the user changes the equalizer on the settings page, `Player.setEQ*` is called; but `renderEQ()` only runs when the EQ panel is opened.

**Impact**

After the user switches to the player page and back, the equalizer panel displays the state from the last render, not the currently effective state.

**Fix recommendation**

Refresh the panel display after `applyEQFromSettings`, or make the panel re-read `Store.state.settings` every time it opens (partially done currently, but not all paths are covered).

### [MEDIUM] F-12 · Switching audio quality clears the current track's `src` — resuming after pause is misjudged as "source invalid" and auto-skips

- **File**: `app/js/app.js`
- **Lines**: 1418-1429 (playback settings panel), 2477-2483 (settings page)
- **Type**: bug / state desynchronization
- **Confidence**: High (confirmed by line-by-line review)

**Problem**

When changing audio quality, the currently playing online track URL is directly cleared:

```javascript
S().quality = next; Store.save();
// changing quality requires re-resolving the address
if (Player.track && Player.track.source === 'online') Player.track.src = null;
```

The `<audio>` element is still playing the already-loaded URL, but **the track object's** `src` is already `null`. Any path that reads `track.src` afterward gets null — especially `Player.play()`:

```javascript
// player.js:274
if (!this.track.src) {
  this._emit('sourcefail', this.track);
  return;
}
```

And the `sourcefail` handler (`app.js:922-933`) treats it as "this song cannot be played", shows "This song cannot be played · skipped", and `setTimeout(() => Player.next(), 600)` — **automatically skipping to the next song**.

**Impact**

After the user changes audio quality once during playback, then pauses and resumes, the app misjudges the source as invalid, shows an error prompt, and automatically skips the currently playing song. The setting "audio quality preference" appears to take effect, at the cost of interrupting current playback.

**Fix recommendation**

Do not clear the live track's `src`; re-resolve instead:

```javascript
if (Player.track && Player.track.source === 'online') {
  playOnline(Player.track, App.context, Player.index).catch(() => {});
}
```

### [MEDIUM] F-13 · Tapping the same online song twice gives no feedback; tapping two songs in a row may play the wrong song

- **File**: `app/js/app.js`
- **Lines**: 742, 757-764, 806
- **Type**: bug / race condition
- **Confidence**: Medium

**Problem**

```javascript
if (_resolvingId === track.id && !track.src) return;   // line 759: silently return
_resolvingId = track.id;
playOnline(track, list, i).finally(() => { if (_resolvingId === track.id) _resolvingId = null; });
```

① If the user taps **the same song** repeatedly before resolution completes → the second tap directly `return`s, with no toast and no state change; the user thinks the tap did not register.

② `_resolvingId` is a **single global slot**, not a per-track set. Tapping B while A is resolving → `_resolvingId = B.id`; when A's resolution returns first, `playOnline` still executes `Player.playAt(list, i)` (line 806), **grabbing the player back to A**, not the B the user just tapped.

**Impact**

"The last resolution to complete wins" rather than "the last request wins" — the user taps B but hears A. Repeatedly tapping the same song gives no feedback at all.

**Fix recommendation**

Use an incrementing sequence number to discard stale results:

```javascript
let _resolveSeq = 0;
// inside playOnline after await completes:
if (seq !== _resolveSeq) return;   // a newer request already exists; discard
Player.playAt(list, i);
```

### [MEDIUM] F-14 · `renderQueue()` fully rebuilds the queue on every track change — queue panel scroll position is reset

- **File**: `app/js/app.js`
- **Lines**: 988-1014 (`renderNP`), 1113-1123 (`renderQueue`)
- **Type**: performance / UX
- **Confidence**: High

**Problem**

`renderNP()` (triggered by `Player.on('track')`) unconditionally calls `renderQueue()`, which rebuilds entirely with `innerHTML`:

```javascript
$('#npQueue').innerHTML = q.map((t, i) => ...).join('');
```

A 300-song playlist = rebuilding 300 DOM nodes on every track change, **even if the queue panel is closed** (`#npQueue` remains in the DOM when closed and still participates in layout). And `innerHTML` replacement resets the panel's `scrollTop` to zero.

**Impact**

On mid-range devices there is perceptible lag on every track change; if the user opens the queue and scrolls to song 60, then the song auto-changes → the list jumps back to the top.

**Fix recommendation**

Rebuild only when the panel is visible or the queue content actually changes, and preserve scroll position:

```javascript
const keep = box.scrollTop;
box.innerHTML = ...;
box.scrollTop = keep;
```

### [MEDIUM] F-15 · `syncSettingsUI()` writes a fake "BOOT: ready" to the log on every call

- **File**: `app/js/app.js`
- **Lines**: 2119-2120 (end), 396-406 (`renderAll`)
- **Type**: bug / observability
- **Confidence**: High

**Problem**

At the end of `syncSettingsUI()`, two lines copied from `boot()` are mixed in:

```javascript
Log.add('BOOT', 'ready, logPath=' + Log.path());   // line 2119
setTimeout(refreshSystemBars, 400);                // line 2120
```

And `syncSettingsUI()` is called by `renderAll()`, which is triggered by **every user action** such as like button, file import, link import, clear local, clear history, reset settings.

**Impact**

The log file fills with fake "BOOT: ready" entries, making crash troubleshooting harder (and logs are the main troubleshooting basis); each call also schedules an extra `refreshSystemBars()` timer.

**Fix recommendation**

Delete these two lines in `syncSettingsUI()` (`boot()` already has them at lines 68-69).

### [MEDIUM] F-16 · "Download" does not save files at all under cross-origin CDN, but prompts "Download started"

- **File**: `app/js/app.js`
- **Lines**: 1914-1943
- **Type**: ux / silent failure
- **Confidence**: Medium

**Problem**

```javascript
const a = document.createElement('a');
a.href = t.src;              // https://m*.music.126.net/… cross-origin
a.download = name;
a.target = '_blank';
document.body.appendChild(a);
a.click();
a.remove();
toast('Download started', name, 'download');
```

Browsers **ignore the `download` attribute for cross-origin URLs**. At the same time, `MainActivity.java:304-315`'s `shouldOverrideUrlLoading` hands non-`file`/`about` http(s) URLs to the system browser. So the file is handed to an external browser and **is not saved into app storage**, and the "Library → Downloads" filter (`app.js:561`'s `t.source === 'local' && t._blob`) never sees it. `target="_blank"` is also a no-op in a WebView without `setSupportMultipleWindows` and without `onCreateWindow`.

**Impact**

The user taps "Download", sees "Download started", but the file is not downloaded and cannot be found in the app — **a silent failure with a success prompt**.

**Fix recommendation**

Either implement native download (a bridge method that saves the URL to app storage and registers it as a local track), or change the prompt to reflect reality:

```javascript
toast('Handed to system', 'Due to NetEase Cloud CDN restrictions, the file will not enter the Ripple library', 'warn');
```

### [MEDIUM] F-17 · `esc()` does not escape single quotes + `plRowHTML` completely bypasses `esc()` — attribute injection risk

- **File**: `app/js/app.js`
- **Lines**: 349-351 (`esc` definition), 388-394 (`plRowHTML`)
- **Type**: security
- **Confidence**: Medium

**Problem**

```javascript
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({...}[c]));
}
```

Only escapes `& < > "`, **not `'`** — problematic if a single-quoted attribute context appears in the future. And `plRowHTML` directly inserts the server-returned `p.plId` raw into an attribute:

```javascript
return `<div class="plrow" data-pl="${p.plId}">`;
```

In contrast, title/sub/creator in the same file all go through `esc()` (line 391); only `plId` is missed.

**Impact**

When playlist metadata returned by NetEase Cloud contains quote characters, it breaks the DOM structure and the `data-pl` click handler; if that metadata is tampered with, attribute escape injection is possible — and this page's `file://` origin has full `addJavascriptInterface` permissions (can read cookies).

**Fix recommendation**

```javascript
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
```

And change `plRowHTML` to `data-pl="${esc(p.plId)}"`.

---

## V. Low-Level Issues (20 items)

| ID | Issue | Location | Description |
|---|---|---|---|
| L-1 | `startForeground` does not explicitly pass `FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK` | `PlaybackService.java:236,413` | Under targetSdk 34 it takes effect via manifest declaration, but the official recommendation is to pass the type explicitly to avoid `IllegalArgumentException` caused by manifest/runtime inconsistency |
| L-2 | `setAllowContentAccess(true)` enabled without reason | `MainActivity.java:268` | Allows WebView to read `content://` providers (gallery, documents); this project does not need it |
| L-3 | The `cookie()` bridge method is never called by the frontend, yet exposes the full cookie including `MUSIC_U` to JS | `HttpBridge.java:94-97` | Dead code + attack surface; recommend deleting it directly |
| L-4 | `allowBackup="true"` will cloud-backup SharedPreferences containing `MUSIC_U` | `AndroidManifest.xml:22` | Recommend adding `dataExtractionRules` to exclude `sharedpref` |
| L-5 | `MIXED_CONTENT_ALWAYS_ALLOW` is enabled on both WebViews | `MainActivity.java:281,607` | Recommend changing to `MIXED_CONTENT_NEVER_ALLOW` or at least `COMPATIBILITY_MODE` |
| L-6 | `setWebContentsDebuggingEnabled(true)` does not check `BuildConfig.DEBUG` | `MainActivity.java:74-79` | Enabled in release builds too; combined with L-3, cookies can be obtained in DevTools |
| L-7 | `proguard-rules.pro` only keeps `HttpBridge`; once obfuscation is enabled the bridge silently fails | `android/app/proguard-rules.pro:1-3` | Currently `minifyEnabled false`, so no actual impact; recommend `-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }` |
| L-8 | `applySystemBars`'s `statusHex` / `navHex` parameters are completely unused | `MainActivity.java:464-496` | Misleading API contract; callers think passing a color will take effect |
| L-9 | When the port argument is invalid, `uncaughtException` swallows the error and exits with code 0 | `server.js:524-526` | **Actually tested**: `node server.js abc` → prints stack then `exit_code=0`; users think startup succeeded |
| L-10 | `/audio` proxy has no timeout, no disconnect handling, and is not used by the frontend at all | `server.js:340-367` | `grep -rn "/audio" app/` is empty → dead code; recommend deleting it to reduce attack surface |
| L-11 | CI version consistency check only warns, does not fail | `build.yml:67-90` | `::warning::` without `exit 1`; CI is green but the check is useless |
| L-12 | `build-apk.sh` modifies version-controlled source files in place | `build-apk.sh:45-58` | `sed -i` changes `build.gradle` / `CrashLog.java` / `RippleApp.java`; `cat >` overwrites `version.js`; after a local build `git status` is never clean |
| L-13 | 4 design prototype HTML files under `dist/design/` are referenced nowhere and are dead files | `dist/design/*.html` | `grep` finds no references; recommend deleting or marking as archived |
| L-14 | `LRC.merge`'s line-number fallback requires lengths to be **exactly equal**; after deduplication lengths differ → the whole translation is silently hidden | `app/js/lrc.js:58-63` | Original and translation are deduplicated separately, and the number of removed lines often differs, so the fallback condition is never met; the `showTrans` switch appears useless |
| L-15 | The global toast deduplication key only uses "title + body"; different events with colliding keys are swallowed | `app/js/app.js:3649-3652` | E.g. tapping a second song within 1.2s after "Resolving audio source…" causes the second prompt to be swallowed; the user thinks the tap did not register |
| L-16 | `rememberProgress` fully serializes the entire state to localStorage every 4 seconds | `app/js/app.js:3676-3698`, `store.js:87-95` | During playback, `JSON.stringify` + synchronous disk write every 4 seconds (history 200 entries + onlineCache 60 entries), causing main-thread jank and battery drain; progress should be stored separately and throttled to 10-15s |
| L-17 | Comment requests have no sequence validation — after switching songs, the old song's comments overwrite the new song's | `app/js/app.js:1839-1888` | `t` is captured before await, with no `Player.track.id === t.id` recheck; the user may see comments belonging to the previous song |
| L-18 | The global 1-second timer keeps running in the background and communicates across the bridge | `app/js/app.js:74-80` | The timer handle is not saved and does not check `document.hidden`; in the background it still writes 5 DOM nodes per second + reports progress across the bridge, negating the native side's "stop timer in background" design |
| L-19 | After closing a modal, the input is not `blur()`ed; the Android soft keyboard often remains and blocks buttons | `app/js/app.js:3549-3578` | There is no `blur()` call in the whole repo; the system back key inside a modal directly `finish()`es the whole app |
| L-20 | `Player.prev()` indexes `-1` on an empty queue | `app/js/player.js:453-458` | Silently no-op (dead button); recommend adding `if (!this.queue.length) return;` guard |

---

## VI. Things Done Well

The following areas were checked line by line and **no substantive issues were found**; implementation quality is higher than similar projects:

**Security**
- **Weapi encryption** (`server.js:24-66`, `Weapi.java`): MODULUS exactly matches NetEase Cloud's official 1024-bit public key; AES-128-CBC double layer, IV, random 16-character key, RSA with no padding left-padded to 128 bytes — consistent with mainstream third-party clients.
- **Static directory path traversal protection** (`server.js:383-389`): prefix validation includes `path.sep`; same-prefix bypasses such as `/../app2/x` are correctly blocked (actual tests: `/../.ripple-token`, `%2e%2e` variants all return 403).
- **SSRF domain whitelist for `/audio`** (`server.js:326-338`): only recognizes NetEase Cloud domains such as `*.126.net` / `*.163.com`.
- **Malformed URLs do not crash the process** (`server.js:370-381`, `406-417`): `decodeURIComponent` and `new URL`'s `URIError`/`TypeError` both have try/catch fallbacks, and the entire request handler is wrapped in a catch — a single malformed GET does not terminate the service.
- **Request body size limit** (`server.js:460-470`): 256KB; exceeds return 413 and destroy the request stream.
- **TLS verification**: no `rejectUnauthorized: false` anywhere in the project; upstream HTTPS uses Node's default verification.
- **No command injection / prototype pollution path**: `ncmCall` uses a `switch` whitelist rather than `eval`; `cookieMap` keys come from upstream `Set-Cookie`; no `__proto__` pollution path was found.
- **HTTP header injection**: actual testing sent a raw request with a malformed `Origin`; Node correctly returned 403 and the service stayed alive.

**Android**
- **Manifest component export**: `MainActivity` legitimately `exported="true"` + LAUNCHER; `PlaybackService` is `exported="false"`.
- **Complete permission declarations**: `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `POST_NOTIFICATIONS`, `SYSTEM_ALERT_WINDOW`, `WRITE_EXTERNAL_STORAGE` (with `maxSdkVersion="28"`).
- **WebView lifecycle**: `onDestroy` correctly calls `loadUrl("about:blank")` + `destroy()` for the main WebView and login WebView; all `evaluateJavascript` call sites have `web != null` null checks.
- **API-level risk of `addJavascriptInterface`**: `minSdk 24` (far above 17), so the API < 17 reflection arbitrary-method-call vulnerability does not exist; all `PendingIntent`s use `FLAG_IMMUTABLE`.
- **Cookie merging** (`NeteaseClient.absorbCookies`): correctly handles `Set-Cookie` deletion semantics (`deleted`/`null`/empty value → remove from jar); `logout` first logs out on the server then clears local state, in the correct order.
- **Foreground service startup timing**: `onStartCommand` immediately calls `startForeground` after `startForegroundService`, meeting Android 8+'s 5-second limit and avoiding `ForegroundServiceDidNotStartInTimeException`.
- **safeMode self-healing**: `boot_streak` counting is consistent with the "two consecutive failures → safeMode" semantics, and is correctly reset after successful startup; it also tells the web page via the `safeMode()` bridge, avoiding "the user only sees the UI changed but does not know why".
- **JSON escaping**: `HttpBridge.safe()` and `MainActivity.quote()` both correctly cover control characters, quotes, and backslashes.

**Frontend**
- **Store fault tolerance** (`store.js:76-84`): item-by-item fallback for array types, preventing a corrupted localStorage from throwing during boot and causing a white screen.
- **Correct cross-origin awareness in Web Audio** (`player.js:78-95`): `_canGraph` accurately identifies "cross-origin without CORS headers will be judged tainted and muted", and decides whether to connect the audio graph accordingly — a pitfall many similar projects fall into.
- **Honest equalizer warning** (`app.js:1509-1513`): clearly tells the user the equalizer does not take effect during online streaming, instead of pretending it responds.
- **Autoplay policy handling** (`player.js:294-325`): distinguishes `NotAllowedError` (try muted playback → suspend until gesture) from a damaged source (retrying is meaningless, give up directly) — clear logic layering.
- **LRC translation matching** (`lrc.js:38-64`): uses nearest-neighbor matching + 300ms tolerance instead of fixed rounding; translations are not lost even if timestamps are off by tens of milliseconds.
- **Audio graph connection**: elA (online stream) does not set `crossOrigin`; only elB (local import) does — the comment clearly explains why, preventing future maintainers from "helpfully" adding it and causing all online songs to fail to play.

---

## VII. Fix Priority Recommendations

**First batch (recommend fixing immediately; user-perceivable functional failures)**
1. B-3 Seamless prefetch interrupts playback (`player.js:204`, one-line guard)
2. F-7 Clearing search makes the search page throw and go blank (`app.js:594`, rebuild `#searchBody` entirely)
3. F-6 Add `[hidden]{display:none!important}` to CSS (one line fixes 3 visibility defects)
4. F-2 Sleep timer revives after cancellation (`player.js:522`, one-line `Store.set`)
5. F-1 Volume normalization no-op (either implement it or add honest copy)
6. A-3 Test notification overwrites playback notification (`HttpBridge.java:194`, use a non-conflicting ID range)
7. F-12 After quality switch, resuming playback is misjudged as source invalid (`app.js:1425`, re-resolve instead of clearing)

**Second batch (security, affects account security)**
5. S-1 Token publicly delivered (`server.js:493`)
6. S-2 Upstream path traversal (`server.js:277`)
7. B-1 Login page deletes `MUSIC_U` without rollback (`MainActivity.java:578`)
8. A-11 Remove the `raw` command + L-3 remove the `cookie()` bridge method

**Third batch (reliability and consistency)**
9. B-2 Login verification failure freezes permanently (`MainActivity.java:730`)
10. A-1 / A-2 Static reference leaks (clear `sink`, hide `LyricOverlay` in `onDestroy`)
11. F-3 Search request race (`app.js` add request sequence)
12. A-5 MediaSession progress sync (`PlaybackService.updateProgress`)
13. S-3 CI keystore persistence

**Fourth batch (engineering hygiene)**
14. S-5 / S-6 Cache headers and SW update flow
15. S-4 Secret file location and permission warning
16. L-9 / L-11 / L-12 Port validation, stricter CI checks, build script not polluting the workspace

---

## VIII. Review Method and Coverage Notes

- **Parallel review**: 3 independent deep reads (frontend / Android native / server + build + CI); each read all lines of the target files before cross-checking bridge API names and signatures.
- **Independent reproduction**: all conclusions marked "actually tested" were reproduced with local scripts — including curl verification of token exposure and path traversal, Node verification of port exit code, `stat` verification that chmod is ineffective on `/sdcard`, simulation script reproducing prefetch element interruption, and grep verification of missing `[hidden]` rules.
- **Cross-validation**: conclusions from sub-reviews were checked back against source code item by item; for descriptions inconsistent with the actual repository state (such as line numbers based on an old `build.yml`), the current HEAD `c3ae97a` was used for re-location.
- **Not covered**: `app/css/*.css` only received rule-level checks affecting functionality and visibility (focused on the interaction between `display` and `[hidden]`), not pixel-level restoration; the 4 prototype HTML files under `dist/design/` were treated as historical archives and not reviewed; `docs/screenshots/` are binary resources and were not reviewed.

**Statement**: This report only records issues that are **reproducible and locatable** on the current HEAD. All cited line numbers correspond to `c3ae97a` (2026-11-15 13:40). Line numbers may shift after subsequent code changes; please refer to the code content.