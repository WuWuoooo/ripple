# Ripple · Code Review Report

> Review date: 2026-11-16
> Review target: `app/` (JS/CSS/HTML, 9,387 lines), `android/` (Java shell, 10 classes), `server.js` (700 lines), `.github/workflows/build.yml`, `android/build-apk.sh`
> Current version: `version.json` → versionCode 134 / versionName 1.2.14 (workspace contains uncommitted changes)
> Review method: static line-by-line reading + actual browser run reproduction (`node server.js 8080` + Chrome DevTools Protocol) + `curl` attack-surface verification + contrast numerical calculation
> Output: 4 special reports (159 raw findings); this file is the consolidated version after deduplication, re-review, and re-rating

---

## 0. One-page overview

| Dimension | Conclusion |
|---|---|
| **Code quality** | The single-file 4,849-line `app.js` is overloaded (navigation, settings, search, playback page, lyrics, status-bar lyrics, panels, popups all inside). Comment density is high and style is consistent, but there are multiple gaps between “comments say it was fixed” and “code actually fixed it”. |
| **Code logic** | Main body is above average: correct async race sequence numbers (`_searchSeq`/`_resolveSeq`/`_qualitySeq`), `dataset.bound` prevents duplicate binding, `safeCoverUrl`/`esc()` XSS protection. **But there are 6 real function-breaking bugs**, 3 of which I reproduced in the browser. |
| **User experience** | Core paths (playback, lyrics, notifications, equalizer) are designed more carefully than similar open-source players; weaknesses are the completeness of the three entry points—**search/playlist/import**—and **a large number of silent failures** (errors swallowed by `catch(e){}`, users only see “no response”). |
| **Animation aesthetics** | **Medium-to-good, good skeleton but cracks in the flesh**. The duration token system (`--dur`/`--dur-s`/`--dur-l`/`--dur-ani`) is the most mature part of this project; but **1 of the most visible curves has the wrong direction** (lyric expansion is ease-in), **2 animation stacking conflicts**, **8 transitions bypass the token system**, **1 harsh linear transition applied to a layout property**. |
| **Overall** | **Releasable, but there are 3 blockers that must be fixed first**: ① one search permanently breaks the search page and cascades to interrupt global refresh; ② Service Worker version decoupled from code version + browser caching old code → the whole app freezes on an old version; ③ `server.js` same-origin check can be forged via Host header → any web page on the LAN can steal NetEase Cloud login state. |

### Issue distribution (severity after re-review)

| Severity | Count | Meaning |
|---|---|---|
| **blocker** | **9** | Feature directly unusable / data loss / security breach / version permanently scrambled |
| **high** | **26** | Users clearly feel “it’s broken” on normal use paths |
| **medium** | **32** | Scenario-specific defects, races, resource leaks, readability |
| **low** | **24** | Consistency, polish, dead code |
| **Total** | **91** | Original 159; after merging same-root items |

---

## 1. Blocker issues (blocker, 9)

### B-1 · One search permanently breaks the search page and cascades to interrupt global refresh ⚠️ Reproduced in actual run

**Location**: `app/js/app.js:3562`, `:3576` (writes) · `app/index.html:212-217` (structure)

`#hotWords` (hot searches) and `#recList` (try these) **are themselves child nodes of `#searchBody`**:

```html
<!-- index.html:212-217 -->
<div id="searchBody">
  <div class="sec-head">…Hot searches</div>
  <div class="chiprow" id="hotWords"></div>
  <div class="sec-head">…Try these</div>
  <div class="list" id="recList"></div>
</div>
```

And `doSearch()` replaces `#searchBody` wholesale with `body.innerHTML = html`:

```js
// app.js:3562
body.innerHTML = html;   // wipes out #hotWords / #recList too
```

**Reproduced in actual run** (Chrome + local server.js):

```
Before search: #hotWords exists=true  #recList exists=true
After search:  #hotWords exists=false #recList exists=false
Calling renderSearchDefaults() again → TypeError: Cannot set properties of null (setting 'innerHTML')
```

**Impact**: `renderSearchDefaults()` is called by `renderAll()` (`:520`), and the call order inside `renderAll()` is `renderHome → renderLibrary → renderSearchDefaults → syncSettingsUI → updateDock → renderNP`. The throw point comes **before** `syncSettingsUI`/`renderNP`, so:

1. After the user **searches once**, every track change causes the **playback page and settings page to stop refreshing entirely** (playback title, progress, EQ state, settings toggles all out of sync).
2. After clearing the search box, the hot-search shortcut entry is gone, leaving only blank space, and the user has to type again.
3. Clicking the “Local Import” range (`:3071`) likewise throws directly.

**Suggestion** (move hot-search/recommendation areas out of the result container):

```html
<!-- index.html -->
<div class="sec-head"><span class="n">HOT</span><h2>Hot searches</h2></div>
<div class="chiprow" id="hotWords"></div>
<div class="sec-head"><span class="n">REC</span><h2>Try these</h2></div>
<div class="list" id="recList"></div>
<div id="searchBody"></div>
```

And add null fallback in `doSearch` to prevent future DOM moves from breaking it:

```js
// app.js — suggested defensive style
const hot = $('#hotWords'); if (hot) hot.innerHTML = ...;
```

---

### B-2 · Service Worker cache version decoupled from code version → entire app frozen on old version ⚠️ Reproduced in actual run

**Location**: `app/sw.js:1`, `:5` · `app/js/version.js:3` · `android/build-apk.sh` (does not touch sw.js)

```js
// app/sw.js:1
const CACHE = 'ripple-v20';   // hand-written constant, completely unrelated to versionCode 134 / versionName 1.2.14
```

`android/build-apk.sh` only syncs `version.js` (`:101-103`), **never changes `sw.js`**. And `activate` only deletes caches where `k !== CACHE`, so the old shell **persists forever** on every release.

**Reproduced in actual run**: after clearing SW and cache it loads normally (`aboutVer` shows `1.2.14 · build 134`), but as long as the browser HTTP cache holds old `store.js`/`player.js`, the page loads old code:

```
Startup log: 23:41:34.869 BOOT: start, mode=proxy native=false
             23:41:34.XXX PROMISE: ERROR Player.setNormalize is not a function
             TypeError: Player.setNormalize is not a function
                 at HTMLDocument.boot (http://127.0.0.1:8080/js/app.js:44:12)
```

New `app.js` calls `Player.setNormalize`, which does not exist in old `player.js` → **boot is interrupted directly**, UI stays half-initialized (`#aboutVer` always shows `— · build —`, nav clicks do nothing, `_tickTimer` not created).

**Impact**:
- When offline or network jitter causes `fetch` to fail, it falls back to `caches.match('./index.html')` (`sw.js:48`) → gets **previous version index.html** → which references old js → js also falls back to old cache → **the whole app silently freezes on the old version with no prompt**.
- Users see the classic “changes didn’t take effect” phenomenon, and all “network-first” efforts in code are canceled out by the old cache.

**Suggestion**:

```bash
# android/build-apk.sh, right after version.js sync
sync_file "$APP/sw.js" "$(sed "s/^const CACHE = .*/const CACHE = 'ripple-${VC}';/" "$APP/sw.js")"
```

Also complete SHELL (currently missing `js/animtune.js`, which `index.html:685` explicitly loads):

```js
const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './css/base.css', './css/layouts.css', './css/components.css', './css/responsive.css',
  './js/version.js', './js/perf.js', './js/log.js', './js/lrc.js', './js/netease.js',
  './js/store.js', './js/player.js', './js/app.js', './js/animtune.js',
  './assets/icons/icon-192.png', './assets/icons/icon-512.png', './assets/icons/icon-180.png'
];
```

**Companion**: add a “new version found” prompt to `sw.js` so users know to refresh instead of thinking changes had no effect.

---

### B-3 · `server.js` same-origin check can be forged via Host header → NetEase Cloud login state can be stolen ⚠️ Verified by actual run

**Location**: `server.js:126` (`hostMatches`), `:139-144` (`originAllowed`), `:151-155` (`tokenEndpointAllowed`), `:686` (listens on `0.0.0.0`)

```js
// server.js:126
function hostMatches(req, candidate) {
  return new URL(candidate).host === String(req.headers.host || '');   // Host header is client-controlled
}
```

The server **does not whitelist Host**. An attacker resolves `evil.example.com` to `127.0.0.1:8080`; browser requests carry `Host: evil.example.com` + `Origin: http://evil.example.com` → the two naturally match → same-origin check passes directly.

**Verified by actual run** (local port 8080, forged Host):

```
$ curl -H "Host: evil.example.com" -H "Origin: http://evil.example.com" \
       -H "Sec-Fetch-Site: same-origin" http://127.0.0.1:8080/ripple-token.js
window.RIPPLE_TOKEN="6fb0f8f2e9174507d7011130ca4707fc";   ← token leaked
```

`Sec-Fetch-Site: same-origin` is automatically sent by the browser; the attack page cannot get cross-site permission — this is exactly what makes the attack **fully feasible**.

**Impact**: both defense lines promised by `SECURITY.md`, “same-origin + token”, fail simultaneously. Any device / any malicious web page on the LAN can:
- obtain `.ripple-token` (long-lived, persisted);
- call `/ncm/like` (change favorites), `/ncm/logout` (kick the user offline), `/ncm/comment_add` (post comments) as the victim;
- read back profile/avatar/nickname via `/ncm/status`.

**Suggestion**:

```js
// server.js — collect allowed Hosts at startup
const ALLOWED_HOSTS = new Set();
function hostAllowed(req) {
  const h = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.size) return true;
  if (ALLOWED_HOSTS.has(h)) return true;
  return ALLOWED_HOSTS.has(h.split(':')[0]);       // bare IP / localhost
}
```

Add at the very front of `handleRequest`:

```js
if (!hostAllowed(req)) { res.writeHead(421); return res.end('misdirected request'); }
```

Also downgrade `tokenEndpointAllowed`'s trust in `Sec-Fetch-Site` (in rebinding scenarios it is necessarily `same-origin` and cannot be an independent criterion).

---

### B-4 · Remote direct links added “from link” are guaranteed not to play (with no prompt)

**Location**: `app/js/app.js:3018-3026` · `app/js/player.js:58`, `:74-77`

```js
// app.js:3021-3024
const t = {
  id: 'url_' + Date.now(), source: 'local', title: …, src: url, format: 'URL',
};
```

```js
// player.js:58
try { this.elB.crossOrigin = 'anonymous'; } catch (e) {}
```

`source:'local'` makes `_pickEl()` route it to `elB` (`player.js:74-77`), and `elB` has `crossOrigin='anonymous'` — third-party audio direct links do not return `Access-Control-Allow-Origin`, so media loading is judged as failed by the browser under CORS.

**Impact**: this feature is completely unusable for the vast majority of real direct links (NetEase Cloud external links, mp3 on other CDNs); clicking it only shows “Playback error · source may be invalid”, completely inconsistent with the real cause (not invalid, but CORS).

**Suggestion**: add a third element `elC` (without `crossOrigin`) dedicated to cross-origin direct links, and route in `_pickEl` by flag:

```js
// player.js
this.elC = new Audio();      // dedicated to cross-origin direct links, no crossOrigin
_pickEl(track) {
  if (track.source === 'online') return this.elA;
  if (track.remoteUrl) return this.elC;     // ← new
  return this.elB;
}
```

---

### B-5 · Track switching / fades throughout use mutable `this.el` → will fade out and pause the new track

**Location**: `app/js/player.js:312-315`, `:438`, `:461-478`

All three continue to read `this.el` after crossing timer callbacks, and `this.el` is swapped to another element in `load()`:

```js
// player.js:438 — the fade-out callback pauses the "current" element, which may already be the new track
this._fadeTo(0, s.fade, () => { try { this.el.pause(); } catch (e) {} });

// player.js:469-477 — timer writes volume to this.el every 30ms; load() never clears the interval
this._fadeTimer = setInterval(() => {
  const k = Math.min(1, (performance.now() - t0) / dur);
  this.el.volume = from + (target - from) * k;
}, 30);
```

**Impact** (all three visible to users):
1. Click “Pause”, then within 0.4s click “Next” → fade-out callback executes `this.el.pause()` → **it pauses the newly switched track**.
2. Switching during fade-in → old fade-in curve keeps writing volume to **the new element** → **the new track starts almost silent, then suddenly jumps to normal**.
3. `this.el.pause()` in `load()` triggers that element's `pause` event (`player.js:46`) → `state=false` → play icon flashes to ▶, then `play()` emits `state=true` again → back to ⏸ → **icon flashes once per track switch**, plus one extra native bridge call.

**Suggestion**:

```js
// player.js — _fadeTo binds the element at that time and validates before callback
_fadeTo(target, secs, done) {
  const el = this.el;                       // ← lock
  if (!el) return;
  clearInterval(this._fadeTimer);
  if (!secs) { el.volume = target; this._fading = false; done && done(); return; }
  this._fading = true;
  const from = el.volume, t0 = performance.now(), dur = secs * 1000;
  this._fadeTimer = setInterval(() => {
    if (el !== this.el) { clearInterval(this._fadeTimer); this._fading = false; return; }  // ← track changed, abort
    const k = Math.min(1, (performance.now() - t0) / dur);
    el.volume = from + (target - from) * k;
    if (k >= 1) { clearInterval(this._fadeTimer); this._fading = false; done && done(); }
  }, 30);
}
```

And in `load()`'s track-switch branch: `clearInterval(this._fadeTimer); this._fading = false;`

---

### B-6 · EQ presets completely ineffective for the first local track (settings page still shows “enabled”)

**Location**: `app/js/app.js:88-98` (sent at startup) · `app/js/player.js:100-101` (build graph), `:156-162` (`setEQ`)

At startup `applyEQFromSettings()` is called when `Player.track === null`:

```js
// player.js:159
setEQ(name) {
  const gains = EQ_PRESETS[name] || EQ_PRESETS.off;
  if (this._canGraph(this.track)) this._ensureGraph(this.elB);   // ← track is null → no graph built
  this.filters.forEach(...);                                     // ← filters is empty array, nothing done
}
```

And `_ensureGraph()` hardcodes each filter's gain to 0 when building the graph (`player.js:115` `f.gain.value = 0`), and EQ is **never re-sent in `Player.on('track')`**.

**Impact**: after restart, the “Pop/Rock/Vocal” preset the user selected is **completely ineffective for the first local track** (settings page still shows “enabled · effective for local/same-origin sources”); the user must switch to the next track or manually click the preset again for it to suddenly take effect. This is the most typical “UI says one thing, reality does another”.

**Suggestion**:

```js
// player.js — extract a method to re-send EQ
_reapplyEQ() {
  const s = g.Store.state.settings;
  if (s.eq === 'custom' && Array.isArray(s.eqCustom)) this.setEQBands(s.eqCustom);
  else this.setEQ(s.eq);
}

// near player.js:329 — after load() builds the graph
if (this._canGraph(track)) { this._ensureGraph(this.elB); this._reapplyEQ(); }
```

---

### B-7 · Promise never settles when IndexedDB transaction aborts → import hangs forever

**Location**: `app/js/store.js:151-159`

```js
async dbPut(rec) {
  const db = await this.db();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(rec);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
    // ← no tx.onabort
  });
}
```

When storage quota is full, IndexedDB transactions go through **abort** rather than error → `onerror` is not triggered → Promise stays pending forever → `await this.dbPut(rec)` in `addFiles()` **hangs forever** → UI stays at “Importing…”, and the user can only kill the process.

**Suggestion**:

```js
tx.oncomplete = res;
tx.onerror = () => rej(tx.error);
tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted (possibly storage quota full)'));
```

And add timeout protection in `addFiles`:

```js
await Promise.race([this.dbPut(rec), new Promise((_, rej) => setTimeout(() => rej(new Error('write timeout')), 8000))]);
```

---

### B-8 · Light theme lyrics non-current lines almost invisible (contrast 1.43:1)

**Location**: `app/css/base.css:421-423`

```css
.np-lyric .ln{
  font-size:var(--lyric-size,13px);
  color:var(--text3);              /* light theme rgba(23,19,27,.38) */
  opacity:.45;                    /* ← multiplied by 0.45 again */
}
```

**Actual contrast calculation** (sRGB relative luminance formula):

| Theme | Composite color | Contrast |
|---|---|---|
| Dark (`--text3` = rgba(255,255,255,.36)) | rgb(47,47,51) | **1.51 : 1** |
| Light (`--text3` = rgba(23,19,27,.38)) | rgb(204,201,199) | **1.43 : 1** |

WCAG AA requires 4.5:1 for body text and 3:1 for large text — **both are far below standard**. Lyrics are the core information of the playback page; non-current lines (adjacent lines above/below, parts not yet sung) fade until almost invisible.

**Suggestion**: choose one of “opacity” and “color depth”, do not stack them; and define a dedicated dim color for lyrics:

```css
:root[data-theme="dark"]{ --lyric-dim:rgba(255,255,255,.55); }
:root[data-theme="light"]{ --lyric-dim:rgba(23,19,27,.55); }
.np-lyric .ln{ color:var(--lyric-dim); opacity:1; }   /* contrast ≈ 4.6:1 */
```

---

### B-9 · `prefers-reduced-motion` not truly degraded, and `.no-anim` is dead code

**Location**: `app/css/responsive.css:477-482` · `app/css/base.css:839`

```css
@media (prefers-reduced-motion:reduce){
  .ambient i{animation:none!important}
  .grain{display:none}
  .page.on{animation:none}
  *{animation-duration:.001ms!important;animation-iteration-count:1!important}
}
```

Problems:
1. **Only `animation` is disabled, not `transition`** — all 42 `transition`s in the project still run (`grep transition-duration` zero hits). Users who enable system “reduce motion” still see all slides/fades.
2. `*{animation-duration:.001ms}` duplicates the previous 4 dedicated rules and has different semantics (dedicated rules “stop”, wildcard “instant”).
3. `.no-anim *{animation:none!important;transition:none!important}` (`base.css:839`) — **no place in the project adds this class to `html`** (`grep no-anim app/js/ app/index.html` zero hits) — a dead code block that will never take effect.

**Suggestion**:

```css
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{
    animation-duration:.001ms!important;
    animation-iteration-count:1!important;
    transition-duration:.001ms!important;
    scroll-behavior:auto!important;
  }
}
```

And delete the `.no-anim` dead rule (or actually use it in JS: `<html class="no-anim">` controlled by a user setting “animation speed = 0”).

---

## 2. High-severity issues (high, 26)

### 2.1 Functional defects directly affecting experience

| # | Location | Problem | Impact | Suggestion |
|---|---|---|---|---|
| H-1 | `app.js:2704-2718` | On `openPlaylist` failure, `App._plCurrent` keeps **the previous playlist**, while `#plPlay`/`#plShuffle` read it | Clicking “Play All” plays the previous playlist's songs, but the title is the new playlist — mismatch | Set `App._plCurrent = null` before request, assign after success; add null guards to buttons |
| H-2 | `app.js:2150` | `syncModeButtons()` calls `Store.save()` every time, **fully serializing** state (history 200 + onlineCache 60) to localStorage; it is called by `renderNP()` | **Synchronous disk write on every track change**, a fixed source of track-change jank | Only `Store.save()` when the value actually changes; or use `Store.saveProgress()` small key |
| H-3 | `app.js:1349` + `:1314` | `renderLyric()` **unconditionally fully rebuilds** lyric DOM (40–80 nodes per song) + 80 inline `style.fontSize` writes in `renderNP()` | Does this work even when the playback page is not open | Add signature short-circuit (like `listSig`), or only render when lyrics are expanded |
| H-4 | `app.js:88-96` | Background 1-second timer **never cleared** (`clearInterval(App._tickTimer)` after the `_booted` guard is dead code, `App._tickTimer` is always `undefined`), and the `document.hidden` check happens **after the timer wakes** | Still 2 JNI bridge calls + 5 DOM writes per second in background | Change to `clearInterval` in `visibilitychange` + rebuild on foreground |
| H-5 | `app.js:4390-4443` | In the top 220px of the playback page, a 60px horizontal swipe triggers `Player.next()`; judgment area too wide | **Accidental touch at the top changes the track** | Shrink `fromTop` area; horizontal swipe only effective in the cover area |
| H-6 | `app.js:246-256` (`netease.js`) | Search is fixed at 30 items; the `offset` parameter is **unused project-wide**, but the UI shows `songs.total` (e.g. “Singles · 3127”) | Users think there are only 30 songs; **99% of search results are unreachable forever** — search is the music app's first function | Add pagination + “Load more”, actually pass `offset` |
| H-7 | `netease.js:294-308` + `app.js:2714` | Both playlist sides pass `n:100000`; the 300-song limit at `app.js:2701` **only works when tracks is empty** (actually not empty) | A 10k-song playlist does `innerHTML` on tens of thousands of nodes at once → main thread blocked for seconds to tens of seconds | Reduce upstream `n` to 300 + client `slice(0,300)` + prompt “showing first N songs (total M)” |
| H-8 | `netease.js:26-38` + `NeteaseClient.java:74-75` | JS timeout 22s; Java connect 12s + read 18s worst 30s; and `status` is 4 serial requests | On poor network `status` inevitably times out → `refreshAccount` swallows error → **account card falsely shows “Not logged in to NetEase Cloud”** | Timeout by cmd (`status` 45s), align with upstream |
| H-9 | `app.js:3346` | “Clear play history” has **no confirmation**, while adjacent “Clear imported music” has one (`:3341`); the two buttons look the same | Accidental touch permanently deletes history | Add `confirmDialog`, consistent with adjacent item |
| H-10 | `app.js:2237-2244` / `:4682` | Back key “double confirm exit” window is **2500ms**, text says “within 2 seconds”, prompt bar only shows **1800ms** | **After the prompt disappears, pressing back exits directly**, like “exits without prompt” | Unify all three to 2500ms |
| H-11 | `app.js:270-274` | `refreshEQUI()`'s `catch(e){}` swallows real errors | When panel is blank, nothing in logs, impossible to troubleshoot | `Log.err('EQ', e, 'renderEQ')` |
| H-12 | `app.js:2192` | `#winHint` **does not exist in HTML at all** (only reference project-wide) | The diagnostic line that comments solemnly say is for troubleshooting “narrow bar in the middle” **never landed** | Add DOM, or delete this dead code and comments |
| H-13 | `app.js:3815` / `sw.js:5` | SW's `SHELL` list **misses `js/animtune.js`** (`index.html:685` loads it) | 404 offline; animation curves silently fall back to CSS defaults | Add to SHELL (see B-2) |
| H-14 | `app.js:462` | `cssUrl()` puts the cover URL directly into `style.backgroundImage`, only escaping `\` and `"` | URL containing `)` or newline can truncate `url()` | Filter `)` and control characters |

### 2.2 Animation and visual (answer to “Question 4”)

| # | Location | Problem | Impact | Suggestion |
|---|---|---|---|---|
| H-15 | `app/css/base.css:27` | `--ease-inout` comment says “fast at both ends, slow in middle”, actually `linear(0,.1 18%,…)` — **an ease-in with flat front and rush at back** | **The most visible lyric expansion curve has the wrong direction**: after clicking, the first half barely moves; user thinks the click missed. Measured: 5.6% progress at 10% time, 20.7% at 30% | Change to `cubic-bezier(.25,.46,.45,.94)` (existing `--ease-soft`), or adjust the `linear()` polyline to a symmetric shape |
| H-16 | `app/css/base.css:194-198` + `:837-838` | `.page` runs **both** `transition` (.3/.38s, start offset 10px) and `animation:pageIn` (.34s, start offset 14px) | Two animations differ in duration and start → about 40ms “pullback” at end of page switch | Choose one. Recommend **deleting `pageIn`**, keeping only transition |
| H-17 | `app/css/base.css:238` | `.dock-prog{transition:width .3s linear}` is the **only harsh linear animation** project-wide, and applies to `width` which triggers layout | Triggers reflow containing frosted glass once per second; progress bar visually “jumps” | Change to `transform:scaleX()` + `transform-origin:left` (composited layer, no layout) |
| H-18 | `app/css/base.css:210/245`, `:723`, `components.css:8/180` | **8 transitions have no easing function**, use browser default `ease` | A sixth feel outside the 6 curve systems | Fold all into `--ease`/`--ease-out`/`--ease-soft` |
| H-19 | `app/css/base.css:423` | `.np-lyric .ln` transitions `font-size` (triggers layout), and is decoupled from `height:var(--lyr-lh)` | Lyric line height misaligned during transition | Remove `font-size` transition, use `transform:scale()` |
| H-20 | `app/css/base.css:284`, `:641`, `layouts.css:27/48/60` | `will-change:transform` **permanently** on `.np`, `.np-sheet.peek`, `.sheet-mask` (mask only animates opacity) | Persistent `will-change` occupies GPU memory/compositing layers long-term | Add at animation start and remove at end, or delete |
| H-21 | `app/css/base.css:167`, `:498`, `:798`, `layouts.css:27/48/60` | `backdrop-filter` saturation has **4 levels** (180/190/120/none) | Glass texture inconsistent; different “glass concentration” on the same screen | Unify into one token `--glass-sat` |
| H-22 | `app/css/*` (panel stacking) | When panels stack, **4 layers of `backdrop-filter`** exist simultaneously | Low-end devices definitely drop frames | Set lower layer `backdrop-filter:none` when upper panel opens |
| H-23 | `app/css/*` (whole project) | **`focus-visible` completely absent** (zero hits in 4 CSS files), `aria-label` zero, `aria-live` zero | Keyboard/screen-reader users cannot navigate at all | Add `:focus-visible{outline:2px solid var(--accent);outline-offset:2px}` and `aria-label` on key buttons |
| H-24 | `app/css/base.css:177/244/248/313/369/558`, `components.css:88/182` | **14 touch targets < 44×44px** (30/34/36/38px) | One-handed mis-touch rate significantly increases | Use `padding` to extend small icons to 44px visual hot area |
| H-25 | `app/js/app.js:2600-2637` + `base.css:430` | Progress bar `.bar` height **4px** → touch hot area only 4px | Dragging progress extremely hard to hit | Cover the visual bar with a transparent 24px high hit-area |
| H-26 | `app/js/app.js:340` + `base.css:354-357` | Dynamic color extraction makes `--accent` **jump instantly**, no transition | Whole screen main color “flashes” on track change | Register with `@property --accent{ syntax:'<color>' }` and add transition |

### 2.3 Security (see Section 5)

`server.js:459`'s `json()` hardcodes `Access-Control-Allow-Origin` to `*` for all error responses, contradicting `/ncm/*` same-origin policy (error response body readable cross-site); `MainActivity.java:953`'s back key uses async `evaluateJavascript` to decide whether to exit, with two problems: “double press exits directly” and “callback lost causes hang”.

---

## 3. Logic and consistency issues (medium 32 / low 24, merged by theme)

### 3.1 Async and races

| Location | Problem |
|---|---|
| `app.js:1475` + `:3680` | Lyric current line index is linearly full-scanned separately in `syncLyric` and `pushSbText`; 10Hz × 2 × 80 lines = about 2400 iterations per second. Lyrics are already sorted; change to binary search |
| `app.js:990` (downgrade loop) / `:3548-3551` (search) | **No in-flight request deduplication** — `_pending` only maps id→Promise, does not merge concurrent requests for the same command; double-clicking the same song triggers multiple concurrent requests |
| `app.js:1178` (heart mode queue extension) | `heartMode` lacks the `_roamBusy`-like concurrency protection that `extendRoam` has → fast track switching may extend the queue repeatedly |
| `app.js:2172` | `resize` listener not throttled; repeatedly triggers `getComputedStyle` when dragging window/rotating |
| `app.js:2352` | Expanding lyrics uses 3 `setTimeout` fallback scrolls, causing duplicate scrolling and races |
| `player.js:546-569` | `_loop()`'s rAF loop is **not canceled** when `playing` becomes false, and every `play` event restarts a loop |
| `player.js:45-46` | `play`/`pause` events and explicit `_emit('state')` in `play()`/`pause()` **trigger twice** → icon flashes, notification bar duplicate bridge calls |

### 3.2 Resources and performance

| Location | Problem |
|---|---|
| `store.js:204-215` | `restoreLocal()` creates blob URLs for each local track but **never revokes them**, leaking a batch every cold start |
| `store.js:127-129` | `Store.set()` writes full localStorage every time; settings panel sliders also trigger on `input` event |
| `store.js:76` + `:107-111` | localStorage write failures are **completely swallowed** — user changes settings but loses them after restart, with no prompt |
| `app.js:3268` | Settings slider's `input` event calls `applyVars()` every frame, repeatedly writing CSS variables while dragging |
| `app.js:1188` | `Player.on('error')` has **no retry** (only `sourcefail` does) |
| `player.js:41` | `el.preload='auto'` set on **both elements**, plus `_prefetchNext` fully pulls the next track; default-on “seamless” wastes mobile data |
| `player.js:247-274` | Seamless prefetch is **ineffective for online songs** (online track `src` is usually empty at prefetch) → default-on switch does not work in the main scenario |
| `player.js:47-49` | `error` event does not distinguish “network error” from “decode error”, and has no automatic retry |
| `player.js:592-603` | `updatePositionState()` returns directly when `duration` is not ready → **notification bar progress always stuck at 0** |
| `player.js:47-49` (another) | `waiting`/`stalled` events **not listened at all** → user sees progress bar stuck, doesn't know if buffering or frozen |

### 3.3 Correctness

| Location | Problem |
|---|---|
| `player.js:130-131` + `:231-240` | Normalization `AnalyserNode` connected **after** `gainNode` → measures signal amplified by gain; actual gain = `√(target/rms)` instead of `target/rms`; loudness leveling inaccurate and breathes/oscillates. Analyzer should be before gain |
| `player.js:326` | `load()` reads `settings.speed`, but `setRate()` only writes `playbackRate` → changing speed in settings panel **does not affect the current song** |
| `app.js:970` / `player.js:253` | `reResolveQuality` / `rememberOnline` write back `src` without `srcAt` → TTL judgment invalid across sessions (15-minute expiry mechanism useless) |
| `lrc.js:27` | Adjacent duplicate lyric filter condition `x.t - out[i-1].t > 0.3` **incorrectly deletes legitimate duplicate lyrics** (chorus repetition is the most common scenario) |
| `lrc.js:38-72` | `merge()`'s “by line number fallback” misaligns translation when original and translation **line counts differ** |
| `netease.js:118-142` | `code` compared with strict `!==`; string `"301"` does not match; and 301 **does not clear `_profile`** → whole app still thinks “logged in”. User sees technical text “Error code 301” instead of “Please log in again” |
| `netease.js:342-359` | `likelist()`/`like()`/`userPlaylists()` use `this._profile.userId`, but `_profile` only has value after `status()` succeeds |
| `netease.js:361-368` | `hotSearch()` swallows all errors and returns empty array → user never sees “Hot Searches” |
| `netease.js:440-446` | `prof()` wrapper is an empty shell; the “fallback” behavior claimed in comments does not exist at all |
| `app.js:770-780` | `refreshAccount()` completely swallows errors → expired login silently shown as “Not logged in to NetEase Cloud” |
| `app.js:1017-1021` | Deliberately removed trial-listening prompt (only logs) → user hears 30-second cut-off but doesn't know why (VIP badge is small text, easily ignored) |
| `app.js:3815`/`sw.js:5` | See H-13 |
| `sw.js:54-62` | Audio/image “cache-first” has no invalidation strategy, falls back to HTML on failure |
| `sw.js:65-70` | `notificationclick` only focuses the first window, does not handle multiple windows |
| `app.js:3034-3044` | “Add from link” tracks **not written to IndexedDB or `state.imports`** → disappear after restart |
| `app.js:4419` | Pull-down close playback page inline `transform` directly overrides CSS `translateY(101%)` → **as soon as finger moves, cover teleports from off-screen to finger position**; on release, first bounces back then slides out = two-stage animation |
| `app.js:4486` | Panel top white bar (`.grab`) declares `touch-action:none` but does not implement horizontal drag |

### 3.4 Native shell and build

| Location | Problem |
|---|---|
| `PlaybackService.java:56` + `MainActivity.java:1303` | Sink is a weak reference and actively set null when Activity is destroyed, but foreground service outlives Activity → **lock-screen controls, headset keys, notification “like” button all silently fail** |
| `HttpBridge.java:76/183` + `NeteaseClient.java:66` | Every JS call bare `new Thread` (unbounded), and `post()` not locked while `absorbCookies()` read-modify-writes cookie → concurrent responses overwrite login state (Node side has `cookieWriteChain` protection, Java side does not, asymmetric) |
| `MainActivity.java:1277-1280` | `web.onPause()` pauses web `<audio>`, race with `webPlaying` flag → “click play then immediately background, sound stops directly, but notification bar still shows playing” |
| `MainActivity.java:805` | Login check starts a new thread for `status()` on every failure/cookie refresh (4 POSTs each); cooldown window ineffective → login request volume 4–10x, easy to trigger NetEase risk control |
| `MainActivity.java:1039` | `pushViewport()` uses **screen** size not **window** size → foldables/small windows/split screen web viewport always full-screen width |
| `MainActivity.java:202` | `pushInsets` misses `ime()` insets on API 30+ → input box obscured when keyboard pops up |
| `LyricOverlay.java:34`, `:72-79` | Static singleton holds `Context` and `Callback`; after Activity destruction floating window callback still points to dead Activity |
| `LyricOverlay.java:205-222` | Unlocked state uses `FLAG_NOT_TOUCH_MODAL`; floating window **takes over all touch events in its covered area** (README's “locked state does not block touch” is true, but unlocked state is another matter) |
| `CrashLog.java:116-136` | Crash log writes **full startup trace** to public download directory, may contain sensitive user operation paths |
| `MainActivity.java:323-341` | `shouldOverrideUrlLoading` directly `startActivity(ACTION_VIEW)` for `http(s)` links, **no scheme whitelist** |
| `AndroidManifest.xml:32` | `usesCleartextTraffic="true"` globally allows cleartext HTTP |
| `build-apk.sh:79-92` | Version number changed by `sed` regex on Java source; silently fails if format changes; CI only validates `build.gradle`/`version.js`, **does not validate the two Java copies** → crash reports show outdated version number |
| `build-apk.sh:112` | Copies entire `app/` directory into assets, including `icon-1024.png` (257 KB, zero references project-wide) and dev tools |
| `server.js:346-348` | `logout` clears cookie before sending request; async `Set-Cookie` writes session back → residual after logout (Java side order correct, two sides inconsistent) |
| `server.js:222-224` | `.ripple-cookie` write **not serialized**, inconsistent with `cookieWriteChain` protection |
| `server.js:265-267` | `assertUpstreamPath` whitelist allows `/`, but does not block `//evil.com` form |
| `perf.js:57-59` | Auto-downgrade conclusion **permanently saved** and no recovery path → user doesn't know they've been downgraded |

### 3.5 Animation system consistency (medium/low)

| Location | Problem |
|---|---|
| `app/css/base.css:27` vs `animtune.js:34` | Two comments **contradict each other**: `base.css` says “fast at both ends, slow in middle”, `animtune.js` says “front almost flat, back accelerates (ease-in)” |
| `app/js/animtune.js` vs `tools/anim-tuner.html` | **Two independent tuners**, defaults/output format/variable names all inconsistent |
| `app/js/app.js:286` + `:294` | `RippleAnimTune.override()` uses `state.base/state.speed` to override `--dur-ani`, **completely ignoring the user's `animSpeed`**. **Verified by actual run**: drag “Animation Speed” to 0.5×, `--dur-l` becomes 1.04s, but `--dur-ani` remains `0.30s` — lyric expand/collapse does not speed up at all |
| `app/index.html:684-685` | Debug tool `animtune.js` marked “delete after tuning” **ships with the production package**; `#animtune` brings up a full-screen debug panel and can change the user's animation archive |
| `app/css/base.css:801-803` | toast exit uses `ease` (fast start), opposite direction from entrance; exit feels “rushed” |
| `app/css/responsive.css:445` | Low-spec mode `html.perf-low .ambient{filter:blur(46px)}` — **adds back the full-screen blur that `base.css:107-116` deliberately removed**; performance regression |
| `app/css/base.css:762` | `.sw` switch uses `left` for movement, triggering layout; and `left:21px` hardcoded, decoupled from `.sw` width |
| `app/css/base.css:436` | `.np-seek .bar .knob` positioned by `left` and written by JS every frame → layout every second |
| `app/css/base.css:514` | `.np-sheet .grab::after` transitions `width`, also triggers layout |
| `app/css/layouts.css:69` | `.hero .halo`'s `transition:background .8s` is the longest transition project-wide, and triggers repaint |
| `app/css/base.css:839` | `.no-anim` dead rule (see B-9) |
| `app/css/base.css` | Dead tokens: `--anim` (written by JS but never used in CSS), `--r-lg`/`--r-md`/`--r-sm`/`--radius`/`--shade` five defined but never used |
| `app/css/components.css:136/147` | Skeleton screen two keyframes (`sk-sweep` animates `background-position`, `skSweep` animates `transform`) naming and technique inconsistent |
| `app/css/base.css:226` | `.eq i` EQ bars only animate `height` → layout every frame |
| `app/css/*` (`>=600px` breakpoint) | `.toasts` centering uses `transform:translateX(-50%)`, conflicts with `.toasts.bottom` transform |
| `app/css/responsive.css` (`360–599px` breakpoint) | This breakpoint has no own `:root` token definitions; comments inconsistent with reality |
| `app/css/responsive.css` (`<360px` breakpoint) | `--np-pad-x` not connected to `.np-actions` hardcoded `22px` |
| `app/css/responsive.css` (landscape) | Does not restore `--safe-t`; top obscured by status bar |
| `app/css/responsive.css` (foldable) | Uses `viewport-segment-left` but does not handle `viewport-segment-right` |
| `app/css/components.css:159` | `.cmt-go` hardcodes `color:#062018`. **Actual calculation**: contrast as low as **1.51:1** under light theme dynamic accent (dark purple accent), while `#fff` text has 11.36:1 |
| `app/css/base.css` (`.eq-note.warn`) | `#e0a84f` contrast 1.84:1 on light theme |
| `app/css/base.css` (`.np-like.on`) | Pink `#ff4f8b` insufficient contrast on light theme |
| `app/css/base.css:41` | Static `--accent:#b3a2ff` as text color on light background only **1.91:1** |
| `app/css/components.css` | `.segline` exists in HTML, completely undefined in CSS |
| `app/css/components.css` | `.row .r-fmt` (quality/lossless badge) is `display:none` in CSS, but JS keeps rendering it |
| `app/css/base.css:484` | `.eq-track input` is `outline:none` and uses `transform:rotate(-90deg)`, keyboard completely unusable |
| `app/js/app.js:4622` | Toast queue auto-disappears after 3.2 seconds; long text (API errors) cannot be read completely |
| `app/js/app.js:1893` | Share failure silently degrades to “copy song name”, inconsistent with button semantics |
| `app/js/app.js:380` | `hourNow` participates in `renderHome` signature → recalculates home DOM every hour |
| `app/js/app.js:3218` | Account card click popup and `#btnReload`'s `onclick` duplicate “refresh profile” |
| `app/js/app.js:1893`/`1188` | Playback errors and source invalidation only toast, **no error-state UI**; continuous failures “silently skip songs” |
| `app/js/app.js:1605`, `:2372` | `optSlider()` / `toggleLyric()` are dead code |
| `app/js/app.js:1597` | `Player.on('track')` registered **4 times**, `state` registered **3 times** (one is logging) |
| `app/js/app.js:2889` | Multiple `document.addEventListener` in `bindEvents()` have no unload path |
| `app/js/log.js:53-69` | `Log.err()` constructs `new Error(String(r))` when `e` is null; stack is all internal frames |
| `app/js/log.js:29-48` | `Log.add()` no longer outputs console in APK, but `Log.err()` still outputs → native logs drowned in noise |
| `app/js/netease.js:15-20` | `__rippleNativeResult` returns directly for unknown id; native callback silently dropped |
| `app/js/netease.js:75-82` | `cover()`'s `?param=` override **loses other params in the original query string**; `size` has no upper bound protection |
| `app/js/player.js:579` | MediaSession cover type only distinguishes svg/jpeg; png/webp all labeled `image/jpeg` |
| `app/js/player.js:592-603` | See 3.2 |
| `app/js/version.js:3` | Version number hardcoded; consistency entirely dependent on build script; no runtime validation |
| `app/index.html:121` | `#helloDate` default value `20:47 · Saturday` hardcoded in HTML → wrong time flashes before boot |
| `app/index.html:484-486` | “About” line version placeholder `— · build —` visible in HTML; always shows this if boot fails |
| `app/js/app.js:794` | Account nickname concatenated with `innerHTML` (should use `esc()`) |
| `app/js/app.js:3006` | File import `await Store.addFiles(files)` has no try/catch → silent interruption on failure |

---

## 4. Animation overall evaluation and spec table (direct answer to Question 4)

### 4.1 Overall evaluation: above average, good skeleton but cracks in the flesh

**What is done well** (worth keeping):

1. **Duration token system mature**: `--dur/.22s`, `--dur-s/.22s`, `--dur-l/.52s`, `--dur-ani/.3s` four tiers by purpose; many commercial apps do not do this well.
2. **Press feedback is textbook**: `.np-ctl .main:active{transform:scale(.93)}` + `transition:transform .16s`; 160ms is exactly in the “responsive” range.
3. **Numeric bubble uses independent `scale` property** (`base.css:762` `transition:opacity .16s,scale .16s`), avoiding `transform` being overridden by other rules — a mature detail.
4. **Ambient light removed full-screen blur and uses `radial-gradient`** (`base.css:107-116`); realizing “softening can be traded by gradient radius, not necessarily Gaussian blur” is a true performance insight.
5. **`prefers-reduced-motion` has basic handling**; skeleton uses `transform` rather than `width` (`components.css:147`); direction is correct.

**Execution cracks** (ordered by impact):

1. **The most visible curve direction is reversed**. `--ease-inout` is actually ease-in: measured 5.6% progress at 10% time, 20.7% at 30% — after the user clicks “Expand Lyrics”, the first half barely moves; **the first impression is “it’s stuck”**. And `base.css` comments say “fast at both ends, slow in middle”, while `animtune.js` comments say “front almost flat, back accelerates” — **the two comments contradict each other**, indicating it was changed but not synced.
2. **Two animations stack and fight**. `.page` has both `transition` (.3/.38s, 10px offset) and `animation:pageIn` (.34s, 14px offset); duration and start differ → about 40ms “pullback” at end of page switch.
3. **8 transitions bypass the token system** (browser default `ease`), plus 3 custom curves → **6 feels** project-wide.
4. **One harsh linear progress bar + layout property**. `.dock-prog{transition:width .3s linear}`: every 0.1% progress change triggers a reflow containing frosted glass; visually it “jumps”.
5. **Animation inconsistent with devices**. `minSdk 24` old WebView does not support `linear()` → `animtune.js:77` degrades to a completely different `cubic-bezier(.25,y,.75,y)`; same phone, different browser, feel changes abruptly.
6. **`--anim` is a dead variable**: JS writes it every time, but CSS never uses it; the “Animation Speed” slider actually only affects `--dur/--dur-s/--dur-l`; **lyric expansion uses `--dur-ani`, which is overridden by animtune and completely uncontrolled** (verified by actual run).
7. **Contrast is the hard flaw of “beauty”**: lyric non-current line 1.43:1, light theme accent text 1.91:1, comment button dark green ink minimum 1.51:1 — these are not “not elegant”, they are **cannot see clearly**.

### 4.2 Suggested animation spec table (converge to 4 durations + 4 curves)

| Element | Property | Duration | Easing |
|---|---|---|---|
| Button press `.btn/.c/.row:active` | `transform:scale()` | **160ms** | `--ease` ✅ keep |
| Switch `.sw` | `transform:translateX()` + `background` | **180ms** | `--ease` |
| Chip / segmented control selected | `background,color,border-color` | **180ms** | `--ease` (add easing, forbid all-property transition) |
| Numeric bubble `.sld-tip` | `opacity,scale` | **160ms** | `--ease` ✅ optimal |
| Theme switch / accent change | `background,color,--accent` | **300ms** | `--ease` (requires `@property` registration) |
| Page switch `.page` | `opacity,transform` | **300ms** | `--ease` (**delete `pageIn`**) |
| Bottom sheet `.np-sheet` | `transform` | **420ms** | `--ease-out` ✅ |
| Modal `.modal` | `transform` | **300ms** | `--ease-out` ✅ |
| Playback page push `.np` | `transform` | **420ms** | `--ease` ✅ |
| Toast in / out (top) | `opacity,transform` | **300 / 220ms** | `--ease-out` / `--ease-in` (new) |
| Toast in / out (bottom capsule) | `opacity,transform` | **340 / 220ms** | `--ease-out` / `--ease-in` |
| **Lyric expand/collapse** | `flex-grow,transform,opacity` | **340ms** | **`--ease-soft`** (slow at both ends, predictable; **do not use ease-in**) |
| Lyric line highlight | `color,opacity` | **300ms** | `--ease` (**delete `font-size`**, use `scale`) |
| EQ bars `.eq i` | `transform:scaleY()` | 900ms loop | `ease-in-out` |
| Progress bar `.dock-prog` / `.fill` | `transform:scaleX()` | **200ms** | `linear` (linear is correct here) |
| Cover drag snap-back | `transform,opacity` | 240ms | `--ease-soft` ✅ |
| Skeleton | `transform:translateX()` | 1500ms loop | `linear` (merge two keyframes) |
| Ambient light drift `.ambient i` | `transform` | 26/32/38s | `ease-in-out` ✅ |

**Token convergence suggestion**:

```css
:root{
  --dur-s:.18s;   /* press, switch, bubble */
  --dur:.30s;     /* hover, color, page switch */
  --dur-l:.42s;   /* panel, playback page push */
  --dur-ani:.34s; /* lyric expand/collapse */
  --ease:cubic-bezier(.22,.9,.24,1);
  --ease-out:cubic-bezier(.16,1,.3,1);
  --ease-in:cubic-bezier(.55,0,1,.45);      /* new: exit only */
  --ease-soft:cubic-bezier(.25,.46,.45,.94);/* lyric expand: slow at both ends */
}
/* delete: --ease-inout (reversed ease-in), --anim (dead variable) */
```

**Use `--ease-out` for entrance and `--ease-in` for exit, paired** — this is the most labor-saving step to unify the whole app's “feel”.

---

## 5. Security special

### 5.1 Can be triggered by external web pages (browser mode / server.js)

| Severity | Location | Problem |
|---|---|---|
| **blocker** | `server.js:126` + `:686` | Host header spoofable → DNS rebinding → token leak + call `/ncm/*` as the user (**verified by actual run**, see B-3) |
| high | `server.js:459` | `json()` hardcodes `Access-Control-Allow-Origin` to `*` for all error responses; 403/401/429 response bodies readable cross-site |
| medium | `server.js:597` | `/ncm/<cmd>` command name comes from URL path; despite switch whitelist, **error messages echo the unescaped command name** |
| medium | `server.js:222-224` | `.ripple-cookie` write not serialized, inconsistent with `cookieWriteChain` protection |
| medium | `server.js:265-267` | `assertUpstreamPath` whitelist allows `/`, does not block `//evil.com` form |
| medium | `server.js:346-348` | `logout` clears cookie before sending request; async `Set-Cookie` writes session back |
| low | `server.js` | Service listens on `0.0.0.0`, reachable by any device on the LAN (README already notes; design choice) |

**Confirmed correct**: malformed URL protection (`decodeURIComponent` wrapped in try/catch), static directory prefix with separator validation, 256KB request body limit, upstream path **validated before concatenation** (not just normalized pathname — many get this wrong).

### 5.2 Can be triggered by external apps (APK mode)

| Severity | Location | Problem |
|---|---|---|
| high | `PlaybackService.java:56` + `MainActivity.java:1303` | After Activity destruction Sink set null, but foreground service still alive → **lock screen/headset keys/notification “like” all silently fail** |
| high | `HttpBridge.java:76/183` + `NeteaseClient.java:66` | Bare `new Thread` unbounded; Java-side cookie read-modify-write unlocked, asymmetric with Node-side protection |
| high | `MainActivity.java:805` | Login polling starts a new thread on every failure → request volume amplified 4–10x, easy to trigger risk control |
| medium | `MainActivity.java:323-341` | `shouldOverrideUrlLoading` no scheme whitelist |
| medium | `AndroidManifest.xml:32` | `usesCleartextTraffic="true"` globally allows cleartext HTTP |
| medium | `CrashLog.java:116-136` | Crash log writes startup trace to public download directory |
| medium | `LyricOverlay.java:205-222` | Unlocked floating window takes over all touch in covered area |
| medium | `LyricOverlay.java:34`, `:72-79` | Static singleton holds dead Activity reference |
| low | `MainActivity.java` | `setAllowFileAccess(true)` + `shouldOverrideUrlLoading` allows `file` scheme; has leak surface |

**Confirmed correct**: **SSL verification not skipped** (no `TrustManager`/`HostnameVerifier`/`ALLOW_ALL`, grep zero hits); `setAllowUniversalAccessFromFileURLs(false)`, `setAllowContentAccess(false)`; `exported="false"`; `PendingIntent` uses `FLAG_IMMUTABLE`; no ContentProvider; weapi's 1024-bit modulus is **byte-for-byte identical** to the JS side ✅.

### 5.3 One point requiring author confirmation

`HttpBridge.java` has **20+ `@JavascriptInterface` methods** (including `netease()` write API, `logout()`), but README and SECURITY.md **do not mention** this bridge attack surface. Suggest adding a section in SECURITY.md.

---

## 6. Modification suggestions and implementation order

### Batch 1: must fix first (functional damage / security users can immediately perceive)

| Order | Item | Corresponding ID | Estimated change size |
|---|---|---|---|
| 1 | Move hot-search/recommendation areas out of `#searchBody`; `doSearch` uses independent result container | B-1 | HTML 5 lines + JS 3 lines |
| 2 | `sw.js` `CACHE` injected by build script with real versionCode; add `animtune.js` to SHELL | B-2 | script 3 lines + sw.js 2 lines |
| 3 | `server.js` add Host whitelist; `json()` ACAO changed to same-origin | B-3, H-(security) | 20 lines |
| 4 | Add `elC` (no crossOrigin) for cross-origin direct links | B-4 | player.js 8 lines |
| 5 | `_fadeTo` locks element + `load()` clears `_fadeTimer` | B-5 | 12 lines |
| 6 | `load()` re-sends EQ after building graph | B-6 | 8 lines |
| 7 | `dbPut` add `tx.onabort` + 8s timeout | B-7 | 4 lines |
| 8 | Define lyric dim color separately, remove `opacity:.45` stacking | B-8 | CSS 4 lines |
| 9 | `prefers-reduced-motion` add `transition-duration` | B-9 | CSS 3 lines |

### Batch 2: performance and experience (most noticeable after changes)

1. **Eliminate full disk write on every track change** (H-2) — `syncModeButtons` only `save()` when the value changes.
2. **Add signature short-circuit to lyric rendering** (H-3) + **change index to binary search** (3.1) — benefits track switching and 10Hz sync.
3. **Change background timer to visibility-driven** (H-4) — directly saves power, reduces background bridge calls.
4. **Search pagination + playlist limit 300** (H-6, H-7) — complete the two most critical entries.
5. **Move normalization analyzer before gain** (3.3) — loudness leveling truly accurate.
6. **Align timeouts + explicit prompt for expired login** (H-8, `netease.js:118`) — eliminate “logged in but shows not logged in”.
7. **Progress bar change to `transform:scaleX()`** (H-17) + **increase progress bar touch hot area** (H-25).
8. **Unify back key three timings to 2500ms** (H-10).

### Batch 3: animation system convergence (implementation of Question 4)

Execute per 4.2 spec; focus on four steps:

1. **Replace `--ease-inout` with `--ease-soft`** (fix lyric expansion direction) — this step alone noticeably changes the “feel”.
2. **Delete `pageIn` animation**; keep only transition for page switching.
3. **Add curves to 8 transitions without easing**; change progress bar to `scaleX`.
4. **Close the conflict between `--anim` / `--animSpeed` and animtune** (H-15, `app.js:286`) — make the “Animation Speed” slider affect **all** animations; or directly **remove animtune from the production package** (it is marked as a temporary tool).

### Batch 4: accessibility and consistency

- Add `:focus-visible` (H-23), key button `aria-label`, toast container `aria-live="polite"`.
- Unify touch targets to 44×44 (H-24, H-25).
- Clean dead code: `.no-anim`, `--anim`, `--r-lg/--r-md/--r-sm/--radius/--shade`, `optSlider()`, `toggleLyric()`, `#winHint`, `tools/anim-tuner.html` (choose one with `app/js/animtune.js`).
- Add runtime validation to `version.js` (mark red in “About” if inconsistent with `version.json`).

---

## 7. Worth affirming (avoid misleading by only listing problems)

During review, the following parts were confirmed correct through verification; do not break them when making changes:

1. **Four async race protections are correct**: search `_searchSeq`, online resolve `_resolveSeq`, quality re-resolve `_qualitySeq`, comment `wantId` — all correctly discard stale responses.
2. **Event listeners are not registered repeatedly**: `bindLyricScroll` / `bindOptSheet` / `bindSbTune` / `bindPicker` all have `dataset.bound` guards.
3. **XSS protection in place**: `esc()` + `safeCoverUrl()` (only allows http/https/relative paths/data:image).
4. **`lrc.js`'s `g`-flag regex `lastIndex` reset handled correctly**; no infinite loop.
5. **Back key priority consistent with native `MainActivity.onBackPressed` bridge**; panel → lyrics → playback page → search box → exit order well designed.
6. **Playback page background blur, panel drag isolation, white bar drag-to-close, comment skeleton, settings real-time effect, slider value bubble** — these interaction details show real-device polishing.
7. **`sw.js`'s network-first + `skipWaiting` update mechanism itself is sound** (problem is cache version not keeping up, see B-2).
8. **`index.html` first-frame inline theme script** reads theme from localStorage and immediately sets `data-theme` + `meta[theme-color]` — eliminates “black then white” flash; good idea.
9. **weapi encryption implementation byte-for-byte identical to Java side** (1024-bit modulus comparison passed).
10. **Build script commits `debug.keystore` and lets CI verify its existence** — ensures APK signature stable across versions and overwrite upgrades; many miss this.

---

## 8. Appendix: four special reports (original details)

| Report | Scope | Count | Path |
|---|---|---|---|
| UI and business logic | `app.js` 4849 + `store.js` + `lrc.js` | 38 (5/9/13/11) | `.review/ui-logic.md` |
| Playback engine and data layer | `player.js` + `netease.js` + `store.js` + `lrc.js` + `perf.js` + `log.js` + `sw.js` | 40 (4/12/15/9) | `.review/engine-data.md` |
| Visual and motion | `base/layouts/components/responsive.css` + `index.html` + `animtune.js` | 44 (4/9/18/13) | `.review/visual-css.md` |
| Native shell and service | 10 Java classes + `server.js` + CI + build scripts | 37 (2/9/14/12) | `.review/shell-server.md` |

> `.review/` is already in `.gitignore` at the same location as `docs/code_check/`; this report is placed under `docs/` for distribution with the repository.