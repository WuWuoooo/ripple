# Ripple Code Review Report · 1.2.1

- **Review target**: `repository root` (git `d5289d4 1.2.1`, working tree has uncommitted documentation changes; 60 tracked files, approx. 31k lines of source code)
- **Review time**: 2026-11-21
- **Baseline**: 1.1.0 (`8f32bc2`) full review report (1058 lines / 135 items) and the subsequent two commits 1.2.0 and 1.2.1
- **Scope**:
  - Frontend `app/`: `app.js` (6015 lines, read section by section in full), `player.js` (915), `store.js` (527), `netease.js` (569), `lrc.js`, `log.js`, `perf.js`, `version.js`, `sw.js`, `index.html` (747), 4 CSS files totaling 2438 lines, `manifest.webmanifest`
  - Local server `server.js` (1161 lines); tests `tests/`; build/CI (`.github/workflows/build.yml`, `build-apk.sh`, `sync-version.sh`, Gradle configs)
  - Native shell `android/`: 11 Java files (about 4700 lines), `AndroidManifest.xml`, `network_security_config.xml`, icon resources
  - Docs: `README/CHANGELOG/CONTRIBUTING/SECURITY/CODE_OF_CONDUCT` and `docs/en/` English versions, `version.json`
- **Method**: 7 independent contexts deep-read each module separately + team lead full read-through and cross-check; methods included section-by-section reading, cross-file call-chain verification, script checks for id/field/version consistency, full `node --check` syntax check, `bash tests/run.sh` (38/38 passed), `curl` live testing of server.js token and API paths, and `node` live testing of key truth-value behavior. Java layer was only statically analyzed because no JDK/Android SDK was available locally.
- **Conclusion**: **No blocker (completely unusable) issues**. After concentrated remediation of the previous round's 135 items in 1.2.0, overall engineering quality is high: the historically highest-priority E-04/E-05/E-06/E-07/R-01 were independently re-verified as **truly fixed**. This round found 2 high and 9 medium issues, among which the most worth prioritizing are **H-01** (resume "user has taken over" guard is ineffective, a false fix of E-08), **A3-02** ("Load more" inevitably throws `NotFoundError`, online search pagination completely broken, a false fix of E-01), **M-01** (cold start auto audio), **A3-03** (Esc cannot close modal), **H-02** (EQ preset fails after restart), and **S-01** (API returns 403 for all mDNS hostname access).

---

## 0. Statistics and the first items to fix

| Severity | Count |
|---|---|
| blocker | 0 |
| high | 2 |
| medium | 9 |
| low | 14 |
| info | 7 |
| **Total** | **32** |

> IDs retain the original codes from each review section (A1/A2/A3 = app.js front/middle/back sections, H/M/L = auxiliary JS, S = server, J = Android, U = HTML/CSS/docs, G = team lead independent findings) for traceability. Items marked "measured" were verified by actually running locally; the rest are static analysis.

**If only 8 items are fixed (ranked by benefit/cost):**

1. **H-01 [high]** Resume guard registered too late → on slow-network cold start, the song the user taps is pulled back to the old song and progress is written to the wrong new song (historical E-08 false fix)
2. **A3-02 [high]** "Load more" inevitably throws `NotFoundError` → online search can only show the first 30 items (historical E-01 false fix, measured confirmed)
3. **M-01 [medium]** `Player.load(t, {autoplay:false})` passes an object, which is always truthy → cold start auto audio/muted playback (one-line fix)
4. **A3-03 [medium]** Both identifiers used to close modals with Esc do not exist → modals cannot be closed (keyboard users directly affected)
5. **H-02 [medium]** EQ preset whitelist inconsistent with implementation in three places → "bass/night" presets fail after restart (measured confirmed)
6. **S-01 [medium]** `.local` hostname can open page and issue token, but all APIs return 403 → users accessing via hostname cannot use the app at all (measured confirmed)
7. **A2-01 [medium]** Infinite roam queue extension does not deduplicate → queue grows longer and longer, random weights distorted (measured confirmed)
8. **J-02 [medium]** Runtime logs are not flushed on crash → the last segment of logs before the crash is lost (inconsistent with comment promise)
9. **U-01 [medium]** English link at top of CHANGELOG is broken (one-line fix)

---

## 1. Code logic and errors

### H-01 [high] The "user has taken over" guard in restoreLast is registered too late and is effectively useless (E-08 false fix)

- Location: `app/js/app.js:5845-5990`, core `5927-5928`; user song-tap increment point `1349`
- Cause: The comment (5922-5926) claims "at the start of every restoreLast, record a sequence number; any user playback action will ++ it; before every write to the player node, verify it." But the actual `const myRestore = ++App._restoreSeq` appears at **line 5927**—that is, **after** the online quality resolution loop (5881-5895, up to 3 tiers × up to 22 seconds). In the whole file, `_restoreSeq` is incremented only at `1349` (user song tap) and `5927` (guard registration).
- Mechanism: The user taps a song within 1–75 seconds after cold start → goes through `1349` increment; then slow-network resolution completes, and restoreLast itself `++` again, **catching its own sequence number up to the latest value**, so `stillMine()` is always `true`, and the guard is completely ineffective. Finally, the song the user is listening to is switched back to the old song, and the old progress is written into the new song element.
- Evidence:

    // app.js:5927 — registered only after the resolution loop
    const myRestore = ++App._restoreSeq;
    const stillMine = () => App._restoreSeq === myRestore;

- Reproduction: Last stopped on an online song → cold start → tap another song within 2 seconds → wait for slow-network resolution to complete → player is pulled back to old song / progress is wrong.
- Recommendation: Move `++App._restoreSeq` and `stillMine` to the **very beginning** of the function (before `5846`, before `t` parsing and await); before each node write in the `5897` no-src branch, `5930` queueSet/track assignment, and `applyPos`, uniformly do `if (!stillMine()) return;`.

### A3-02 [high] "Load more" inevitably throws NotFoundError, online search pagination completely broken (measured)

- Location: `app/js/app.js:4490-4513` (`appendSearchSongs`), `4477-4487` (`searchSongsTailHTML`), `4592-4596` (DOM structure generated by `doSearch`)
- Cause: In the HTML generated by `doSearch`, the `#searchMore` button is a **sibling** of `#searchSongList` (both are children of `#searchBody`), while `appendSearchSongs` uses `listEl = #searchSongList` and calls `listEl.insertBefore(row, more)`. Per the DOM spec, the reference node `more` for `insertBefore` must be a **child** of `listEl`; otherwise it throws `NotFoundError`. `more` is actually a sibling node → inevitably throws → caught by `catch` at line `4549` → button becomes "Load failed, click here to retry".
- Evidence:

    // 4594-4595: more and #searchSongList are siblings (both under #searchBody)
    `<div class="list" id="searchSongList">...</div> ${searchSongsTailHTML(_searchSession)}`
    // 4511-4512
    const listEl = body.querySelector('#searchSongList') || host.querySelector('.list') || host;
    while (frag.firstChild) listEl.insertBefore(frag.firstChild, more || done || null);

- Measured: Using a minimal DOM implementation to simulate `listEl.insertBefore(row, more)` per spec (more is a sibling) → throws `NotFoundError`; changing to `listEl.appendChild(row)` or `body.insertBefore(row, more)` both succeed.
- Impact: Online search can only show the first 30 items; scrolling to the bottom / clicking "Load more" all fail, and the button permanently shows "Load failed". This is a regression introduced when fixing the previous round's E-01 "search load more inserted into wrong container"—container positioning was fixed, but the insertion method was not updated accordingly.
- Recommendation: `listEl.appendChild(frag.firstChild)` (appending to the end is sufficient; new rows belong at the end of the list); or `body.insertBefore(row, more)` and remove dependence on listEl. The old-cache fallback path (listEl degrades to `.list`) also throws and must be handled too.

### M-01 [medium] restoreLast passes an object to load() which expects a boolean, cold start auto audio (measured)

- Location: `app/js/player.js:426` (`load(track, autoplay = true)`), `484` (`if (autoplay) this.play()`); call site `app/js/app.js:5946`
- Cause: `Player.load(t, { autoplay: false })` passes an **object**, and an object is always truthy; `if (autoplay)` always executes `this.play()`. This is directly opposite to the comment at line 5942: "pass autoplay=false: resume should not automatically produce sound, should remain paused."
- Measured: `load({}, {autoplay:false})` → `if(autoplay)` is true → calls play(); only `load(t, false)` is false.
- Impact: After cold start, playback starts automatically without the user pressing play; without a user gesture the WebView refuses playback → goes through `_playMuted` muted playback, progress bar moves but no sound until the user taps the screen—exactly the typical "looks broken" experience.
- Recommendation: Change `app.js:5946` to `Player.load(t, false);`.

### A3-03 [medium] Esc closing modals/panels is entirely ineffective (historical U-07 not fixed)

- Location: `app/js/app.js:4312-4316` (Escape branch of global keydown)
- Cause: The **two identifiers** referenced in this branch **do not exist**:
  - `closeAnySheet` — grep across the repo finds it **only here**, no definition (dead code), `typeof ... === 'function'` is always false;
  - `[data-modal-cancel]` — grep across the repo finds it only here; the cancel button generated by `modal()` actually has the attribute `[data-cancel]` (5597/5599/5631/5639), so the selector always returns `null`.
- Evidence:

        if (e.key === 'Escape') {
          if (typeof closeAnySheet === 'function' && closeAnySheet()) return;   // 4313: undefined
          if ($('.modal-wrap')) { const b = $('.modal-wrap'); const x = b.querySelector('[data-modal-cancel]'); if (x) x.click(); return; }  // 4314: wrong attribute name
          closeNP();
        }

    — When `x` is `null`, `if (x)` is false, but the immediately following `return` executes unconditionally: it neither closes the dialog nor reaches `closeNP()`, so Esc is completely ineffective in this state.
- Impact: Keyboard users/desktop debugging/PWA users cannot close confirmation boxes, input boxes, about boxes, or opened panels with Esc. Compared with the back key `__rippleBack` (line 2876 `modalTop().close(null)`, lines 2878-2892 close sheet), the implementation is correct—the two implementations are inconsistent. The previous remediation claimed "back key/Esc cannot close modal" was fixed; the Esc part was missed.
- Recommendation: Change the Esc branch to be consistent with `__rippleBack`: first `const mt = modalTop(); if (mt) { mt.close(null); return; }`, then close `.np-sheet.on` and overlay, and finally `closeNP()`.

### A2-01 [medium] Infinite roam queue extension still does not deduplicate (listed for remediation last round, measured not fully fixed)

- Location: `app/js/app.js:3077-3100` (`extendRoam`), core `3088-3090`
- Cause: `concat(list.filter((x) => x && x.id))` only filters items without an id and **does not deduplicate by id**; by contrast, the heart mode queue extension in the same file (1631-1632) uses `have = new Set(Player.queue.map(x => x.id))`. CHANGELOG.md:94 explicitly lists "roam queue extension does not deduplicate, more listening means more repetition" as fixed.
- Measured: `Player.queue=[a,b]`, `list=[b,c]` → concatenated result `a,b,b,c`, b is duplicated.
- Impact: After multiple queue extensions, duplicates accumulate and length has no upper limit; random playback weights are distorted.
- Recommendation: Reuse the `have` set for filtering and set a reasonable queue limit.

### A1-01 [medium] Library "Album/Artist/Download" group rows look clickable but clicks do nothing

- Location: `app/js/app.js:1074, 1091` (`renderLibGrouped`); click delegation `3746-3785` only handles `[data-pl]` and `[data-id]`
- Cause: The grouped view renders `data-album`/`data-artist` rows with the `.row` class (exactly the same style as clickable song rows), showing cover and "N songs", but they have neither `data-id` nor `role/tabindex`; clicks directly return with no feedback. The comment (3795-3799) says this is an intentional "read-only view", but visually it is not distinguished from clickable rows.
- Reproduction: In Library, switch to the "Album" or "Artist" tab → click any row → no response.
- Recommendation: Either add click handling to group rows (filter to corresponding songs and switch back to the "Songs" tab), or use an obviously non-clickable style (remove `.row` hover/pointer) and add `aria-disabled`.

### H-02 [medium] EQ preset whitelist, implementation, and UI lists are inconsistent in three places (measured)

- Location: `app/js/store.js:112` (`ENUMS.eq`), `app/js/player.js:8-15` (`EQ_PRESETS`), `app/js/app.js:2508-2511` (`EQ_PRESETS_UI`)
- Three lists:
  - store whitelist: `off/pop/rock/jazz/classical/vocal/custom`
  - player implementation: `off/pop/rock/vocal/bass/night`
  - UI presentation: `off/pop/rock/vocal/bass/night`
- Measured: Select `bass` (bass) / `night` (night) → save → restart, `coerceSettings` whitelist validation fails → falls back to `off` (preset invalid); `jazz`/`classical` are in the whitelist but have no implementation in player/UI; legacy values cause EQ to be muted and UI to show the original name.
- Recommendation: Use the UI/player list as the standard and unify `ENUMS.eq` (include `bass`/`night`, remove `jazz`/`classical`), or implement both presets and add them to the UI.

### S-01 [medium] mDNS hostname (.local) access: page opens and token can be issued, but all APIs return 403 (measured)

- Location: `server.js:296` (`hostAllowed` allows `.local`) vs `330-343` (`hostMatches`), `352-357` (`originAllowed`)
- Cause: The issuing side `hostAllowed` allows `*.local`, but API Origin validation uses another `hostMatches()` that only checks the exact `allowedHosts()` set (localhost / 127.0.0.1 / NIC IP), not `.local` → fetch with Origin is judged cross-site. This is a half-fix of historical R-26 "hostname access all 421": static access is allowed, but API did not follow.
- Measured (started server locally):
  - `Host: dshgo.local:18977` accessing `/` → **200**
  - Same Host + full Sec-Fetch headers fetching `/ripple-token.js` → **token issued successfully**
  - Same Host + `Origin: http://dshgo.local:18977` + that token POST `/ncm/status` → **403 `origin not allowed`**
  - Control `localhost` → 200
- Recommendation: Let `hostMatches` also allow `.local`, and require the Origin host to match the request Host (stricter than now); use the same decision function for issuance and authentication to eliminate the two logic paths.

### J-01 [medium] CrashLog trace/exit info still synchronously writes to disk on the main thread

- Location: `CrashLog.java:64-82` (`step()`), `140-148` (`recordExitInfo()`); call sites `MainActivity.java:85` (first step in onCreate), `RippleApp.java:33` (onCreate)
- Cause: `LogBridge` has been made asynchronous, but the CrashLog path has not. `step()` has `FLUSH_EVERY_STEPS=8`/`FLUSH_WINDOW_MS=5000` throttling, but the actual disk write still synchronously performs MediaStore query + `openOutputStream` on the calling thread. The first step, because `lastFlushAt` is initially 0, `now-0` is necessarily ≥ 5000 → cold start definitely synchronously writes once on the main thread; `recordExitInfo` synchronously writes again on the main thread in `Application.onCreate`.
- Impact: Between tapping the icon on cold start and the first frame, the main thread has 1–2 cross-process disk writes, which may cause first-screen jank. Compared with 1.1.0 "write every step", frequency is greatly reduced, so medium.
- Recommendation: Post `writeDownloads` to the same background IO thread as LogBridge, or let CrashLog reuse a single-thread executor; crash `record()` can remain synchronous.

### J-02 [medium] Crash does not flush runtime logs, inconsistent with class comment promise

- Location: `LogBridge.java:27` (comment "force flush on crash, can see last segment before crash"), `31/69-87/132-146` (memory BUF + 700ms throttle); `CrashLog.java:113-127` (`UncaughtExceptionHandler` only calls `record()` + `flushTrace()`); the only call to `LogBridge.flush()` in the repo is `HttpBridge.java:266` (actively called by webpage)
- Cause: On crash, logs in LogBridge memory not yet flushed (up to 700ms, possibly longer if no due call during that period) are lost; `CrashLog.record` writes startup trace and does not include `LogBridge.BUF`. The comment promise is unfulfilled.
- Recommendation: Add `LogBridge.flush(ctx)` in CrashLog's handler, or expose synchronous `forceWrite()` for the crash path.

### U-01 [medium] English link at top of CHANGELOG.md is broken

- Location: `CHANGELOG.md:3`: `**简体中文** | [English](../../CHANGELOG_en.md)`
- Cause: Resolving `../../CHANGELOG_en.md` from repo root points to `/sdcard/CHANGELOG_en.md` (nonexistent); the actual file is at `docs/en/CHANGELOG_en.md`. The other 4 Chinese docs all correctly write `./docs/en/xxx_en.md`; only this path direction is reversed.
- Measured: Script verified 5 language links, only this one is BAD.
- Recommendation: Change to `./docs/en/CHANGELOG_en.md`.

---

## 2. User experience issues

### A1-03 [low] Hero "shuffle" is silently swallowed when previous batch has not returned, but old song name is toasted

- Location: `app/js/app.js:746` (`if (_roamHeroBusy) return App._roamHero;` in `loadRoamHero`), `3670-3678` (`btnHeroShuffle`)
- Cause: If `force=true` shuffle hits `_roamHeroBusy`, it directly returns the old hero; but line 3677 still does `toast('换了一首', got.title)`, showing the old song name.
- Recommendation: When busy, show "Switching, please wait" or queue the force request instead of dropping it.

### A1-04 [low] "Refresh profile" calls loadHomeOnline but cache is not invalidated, recommendations/charts do not refresh

- Location: `app/js/app.js:1207-1214` (`btnReload.onclick`), `4107-4113` (same-name button in account details); cache short-circuit in `loadHomeOnline` at `939/1005`
- Cause: Both "Refresh profile" entries only clear `App._myPl`, not `_dailyCache`/`_topCache`/`_recPlCache`, so home recommendations/charts remain old cache (within 10-minute TTL), and this `loadHomeOnline()` is basically ineffective for home.
- Recommendation: Clear the three caches together when refreshing profile, or remove the ineffective `loadHomeOnline()` call.

### A2-02 [low] Opening playlist truncates and writes back cached object, count display wrong

- Location: `app/js/app.js:3395-3418`, core `3404-3405`
- Cause: `let data = App._plCache.get(...)` gets the object reference in cache; `if (total > PL_MAX) data.tracks = data.tracks.slice(0, PL_MAX)` directly modifies the cache. First display "first 300 (of 500)", opening the same playlist again reads the already-truncated 300 from cache, `total` becomes 300, and the hint disappears.
- Recommendation: `const shown = data.tracks.slice(0, PL_MAX);` only truncate the render copy, do not modify `data.tracks`, and use the original array length for `total`.

### A2-03 [low] Playback settings panel slider bubble value format wrong (data-opt and data-set key mismatch)

- Location: `app/js/app.js:3587-3589` (`paintSlider`), `2354-2375` (opt sheet input event), `2161/2176/2193/2195` (slider definitions)
- Cause: `paintSlider` only reads `el.dataset.set` to get the `SLD_FMT` formatting key; the sliders in the playback page "…" settings panel use `data-opt="volume|speed|lyricSize|lyricOffset"` and have no `data-set` → cannot get format, falls back to `String(v)`.
- Reproduction: Open the settings panel from the top-right "…" on the playback page, drag "Volume" bubble shows `0.85` (should be `85%`), speed shows `1.05` (should be `1.05×`), font size shows `12` (should be `12px`), offset shows `0.5` (should be `+0.5s`). The same-name sliders on the settings page display correctly because they use `data-set`—the two are inconsistent.
- Recommendation: `const key = el.dataset.set || el.dataset.opt;`.

### A1-02 [low] VIP badge criteria inconsistent between library list and playback page

- Location: `app/js/app.js:571` (`rowHTML` uses `t.vip`) vs `1795-1796` (`isVip` in `renderNP` includes `fee===1/4`, `privilege.fee===1`)
- Impact: When online track `vip=false` but `fee===1`, playback page shows VIP badge, while library list shows normal quality tag.
- Recommendation: Extract a unified `isVipTrack(t)` function and reuse it in both places.

### M-02 [low] netease.js `_callOnce` silently allows abnormal responses

- Location: `app/js/netease.js:204-221`
- Cause: `if (json && codeNum && codeNum!==200 && ...)` — when `json=null`, it directly returns null, and downstream `status()`'s `r.profile`, `songUrl`'s `r.data` will TypeError; upstream returning `{"code":0}` is also treated as success.
- Recommendation: If json is not an object, directly throw "abnormal response format"; treat codeNum NaN/null as failure (explicitly exempt 200/800/801/802).

### L-01 [low] sw.js audio offline fallback returns index.html

- Location: `app/sw.js:56-62`
- Cause: Audio cache-first branch `.catch(() => caches.match('./index.html'))`; when offline and cache miss, returns HTML as audio response, `<audio>` receives a document, manifesting as "load failed" and hard to diagnose.
- Recommendation: On audio failure directly return 504/empty response; do not fall back to document.

### S-02 [low] Sec-Fetch headers forgeable, same-machine malicious program can still sign a valid token (measured)

- Location: `server.js:375-394` (`browserSignalOk`/`tokenEndpointAllowed`), `208-215` (token bound by IP)
- Measured: Only `Sec-Fetch-Site` → 403 (blocked); but with both `Sec-Fetch-Site: same-origin` + `Sec-Fetch-Mode: no-cors` → successfully obtains token. `curl` with headers is enough.
- Assessment: Compared to 1.1.0's "permanent fixed token", this is already substantial mitigation (short TTL + rotation + IP binding), not an unfixed issue; but the comment "block curl forgery" overstates it—in the same-machine scenario, IP binding is useless. The only real constraint is TTL + rotation.
- Recommendation: If same-machine leakage must be fundamentally cured, introduce a browser-side challenge (cookie validation / CSP nonce / WebCrypto signature); or at least lower TTL and clearly state the same-machine threat model in README.

### S-03 [low] Startup log shows "valid for 0 minutes" under short TTL

- Location: `server.js:1157-1158`
- Cause: `Math.round(TOKEN_TTL_MS/60000)` is 0 when TTL < 30s. Measured `RIPPLE_TOKEN_TTL_MS=20000` outputs "valid for 0 minutes".
- Recommendation: Display in seconds when less than 1 minute.

### S-04 [low] server.js 1161 lines of security-critical logic have zero automated tests

- Location: `tests/lrc.test.js` (319 lines only covers `lrc.js`), `tests/run.sh`, `.github/workflows/build.yml:39-44`
- Cause: Token issuance/rotation/IP binding, Host whitelist, path traversal, malformed URL, rate limiting all rely on manual testing; CI only does `node --check` + lrc unit tests. This S-01 type "change one place, miss another" is exactly the symptom of lacking regression protection.
- Recommendation: Extract testable pure functions (`hostAllowed`/`hostMatches`/`browserSignalOk`/`tokenValid`/`assertUpstreamPath`) and add `node:test` cases into `tests/run.sh`.

### J-03 [low] songDetail Long.parseLong unprotected, malformed id kills whole batch

- Location: `NeteaseClient.java:467-479`
- Cause: `one.put("id", Long.parseLong(t))` inside the for loop has no try-catch; one non-numeric fragment throws `NumberFormatException`, bubbles to `HttpBridge.netease` catch → entire `song_detail` returns `code:-1` instead of skipping the bad id.
- Recommendation: Per-item try/catch; on parse failure `continue`.

### U-02 [low] README "dual audio element architecture" drifts from actual three

- Location: `README.md:38` vs `app/js/player.js:38-47`
- Cause: README says "dual `<audio>` element architecture", but actually creates `elA/elB/elC` three (`elC` dedicated to cross-origin direct links; 1.1.0 CHANGELOG also explicitly says "three `<audio>`").
- Recommendation: Change to "three `<audio>` (online direct / local WebAudio / cross-origin direct link)".

### U-03 [low] Light theme secondary small text contrast below WCAG AA (measured)

- Location: `app/css/base.css:116`, `components.css:20`, `base.css:113-115` comments
- Measured: Light `--text3` = rgba(23,19,27,.52) on `#F1EEEA` = **3.56:1**, `.about-note` inherits it and is 10px small text; WCAG AA normal text requires ≥ 4.5:1. (Dark text3 5.32, dark/light lyric-dim 6.26/5.95, light text2 4.87 all pass.)
- Assessment: 1.1.0 already raised it from 2.38 to 3.56, and the comment admits "acceptable tier for small text", an intentional tradeoff.
- Recommendation: If AA compliance is required, raise light text3 to ~.68 (≈5.9:1), but it would clash with text2(.62) and lose hierarchy; at least give `.about-note` separate elevation.

### G-02 [low] "In-app notification" default off swallows check/info functional success feedback

- Location: `app/js/app.js:5742` (`if (!S().inAppToast && icon !== 'warn') return;`), `store.js:36` (default false)
- Cause: The new 1.2.1 switch intercepts all non-warn toasts at function entry. `warn` (failure/exception) is retained by design, but `check`/`info` such as "Added, still in library after restart" (3877), "Comment published" (4017), "Login successful" (1274), "Restored defaults" — **success confirmations are also swallowed**. After old users upgrade, this item defaults to false, and all success prompts disappear.
- Assessment: This is the design intent explicitly stated in CHANGELOG (notification off = don't disturb), but retaining warn is precisely to avoid "clicked but no response"—operation confirmations in check/info also carry the responsibility of "tell me it worked"; swallowing them all causes similar confusion.
- Recommendation: At least make `check` (operation success confirmation) an exception; or change the default to on and let users actively turn it off in settings.

---

## 3. Maintainability, security, and documentation

### A2-04 [info] `hideSliderTip()` defined but zero calls (dead code)

- Location: `app/js/app.js:3597-3603`; grep in the whole file finds only the definition. Bubble hide actually relies on `paintSlider(el,false)`. Recommendation: delete, or confirm whether it should have been called by the change event and was missed.

### S-05 [info] Three CORS policy styles coexist

- Location: `server.js:804-813` (`json()` hardcodes `ACAO:*`), `1027` (success echoes specific Origin), `969-978` (401/429 without ACAO)
- Impact: Error bodies (containing internal details such as "bad upstream path: ...") can be read by any site; no credentials, no sensitive data, actual risk low, mainly a consistency issue. Recommendation: unify CORS header generation function.

### J-04 [info] Residual dead code and version numbers hardcoded in multiple places

- Location: `CrashLog.java:150-156` (`recordRaw()` zero calls in repo); version numbers hardcoded in `CrashLog.java:165`, `RippleApp.java:25`
- Impact: When bypassing `build-apk.sh` and manually changing the version, the version in reports will not match the real APK. Recommendation: delete `recordRaw()`, read version at runtime from PackageManager (`MainActivity.versionName()` already implemented).

### U-04 [info] responsive.css comment breakpoint number drift

- Location: `app/css/responsive.css:266, 274` comments say "min-width:840 tablet breakpoint", but actual code breakpoint is `min-width:700px` (no 840 in the whole file). Recommendation: comment 840→700.

### U-05 [info] `.dock-inner::before` dead style (1.2.1 reflection layer refactor leftover)

- Location: `app/css/base.css:1455-1458`
- Cause: This `::before` (z-index:-1 sweep light) duplicates the new 1.2.1 background reflection layer, and because `.dock-inner` has `overflow:hidden`, it is clipped and never displays—the third item in CHANGELOG uses exactly this to explain why background was adopted. Recommendation: remove `.dock-inner::before` from the selector group (keep tabbar/hero/acct).

### U-06 [info] manifest theme color hardcoded dark, light PWA window chrome does not follow

- Location: `app/manifest.webmanifest:9-10` (`background_color/theme_color:#07070b`)
- Cause: The inline script at `index.html:35-37` only dynamically changes `<meta theme-color>`; PWA standalone window title bar uses the manifest static value. This is a known PWA limitation and acceptable; if improvement is needed, provide two manifests by system dark/light.

### G-01 [info] Code comment version numbers drift, contradicting current 1.2.1

- Location: `app/js/app.js:2978` ("1.2.23: the whole function now only has one class switch left"), `app/css/base.css:519/963/984` ("1.2.22 and earlier", "1.2.23 changed driver"), `app/js/store.js:70` ("since 1.2.4 no built-in sample songs"), `MainActivity.java:384` ("differs from actual 1.3.x by several versions")
- Cause: These are historical comments copied across versions/prewritten, referencing 1.2.22/1.2.23/1.3.x that do not exist in this repo's history (1.0.0→1.1.0→1.2.0→1.2.1). git log confirms the relevant files were last changed in `d5289d4 1.2.1`, i.e. these version numbers are comment author typos or brought in from another project.
- Impact: No runtime impact, but misleads maintainers judging version evolution. The previous remediation once required "history into CHANGELOG, comments explain why"; these residuals contradict that. Recommendation: use descriptive wording (e.g. "early implementation", "old version") rather than specific version numbers.

---

## 4. Verification of previous round (1.1.0) remediation effectiveness

This round independently re-verified the highest-priority items among the previous round's 135 and several representative items, confirming **truly fixed**, and did not double-count them in this round's issues:

| Item | Re-verification conclusion | Basis |
|---|---|---|
| E-04 dock progress bar inline width:0 | ✅ Truly fixed | `index.html:563` no inline style; CSS `width:100%` effective |
| E-05 list density/show lyrics restart failure | ✅ Truly fixed | `app.js:3434-3436` writes DOM in `syncSettingsUI()` (mandatory on boot) |
| E-06 exit does not stop foreground service | ✅ Truly fixed | `MainActivity.onDestroy:1550-1606` triple fallback + `PlaybackService` idle suicide; frontend zero mediaStop also leaves no zombie notification |
| E-07 link import pollutes library | ✅ Truly fixed | `store.js:379-406` per-item try/catch + `remoteUrl` branch separately rebuilt (382-393) |
| E-08 restoreLast steals playback | ❌ **False fix** | See H-01: guard sequence registered too late, measured logic ineffective |
| R-01 low-config threshold misjudgment | ✅ Truly fixed | `perf.js:39` `PHYS_LOW=4500000`, consistent with `index.html:60` inline threshold |
| E-01 search load more inserted into wrong container | ❌ **False fix/regression introduced** | Container positioning changed to `#searchSongList`, but `insertBefore` reference `more` (sibling node) inevitably throws `NotFoundError` → see A3-02 (measured confirmed) |
| E-02 renderAll clears search | ✅ Truly fixed | Rendering chain checked |
| E-03 dragging progress bar grabbed back by ticker | ✅ Truly fixed | `app.js` has `App._seeking` + `_lastPct` double protection (3286/3274) |
| R-26 hostname access 421 | ⚠️ Partially fixed | Static allows `.local`, API did not follow → this round S-01 |
| token permanent fixed forgeable | ⚠️ Substantially mitigated but not root-cured | Short TTL + rotation + IP binding + double-header validation; residual see S-02 |
| Security items (Host whitelist/path traversal/malformed URL/version sync/signature) | ✅ Effective | curl measured evil Host → 421, `/%zz` → 400, upstream path whitelist correct, 6 version numbers all consistent |

**One-sentence summary**: The previous remediation quality was generally solid (four of the top five highest-priority items truly fixed), but there are three types of omissions—**"comments claim fixed, actual logic ineffective"** (E-08 → H-01), **"container fixed but new bug introduced"** (E-01 → A3-02), and **"half-fixed"** (R-26 → S-01, token → S-02, U-07 → A3-03). This round's 2 high issues all come from the first two types, indicating that "regression verification after remediation" is still the link this project most needs to strengthen.

---

## 5. Healthy items and engineering highlights (confirmed no issues)

- **Syntax and tests**: `node --check` all JS passed; `tests/run.sh` 38/38 cases passed; HTML 209 ids zero duplicates; the 19 "HTML undefined ids" statically referenced by JS were verified to all be dynamically generated by innerHTML, no real mismatch; CSS variable definitions/uses 60 each balanced.
- **Version sync**: `version.json` (121/1.2.1) → `build.gradle` → `app/js/version.js` → `sw.js` `CACHE='ripple-121'` → `CrashLog.java`/`RippleApp.java` six places fully consistent; CI action versions all really exist; debug signing checked in ensures stable upgrade path.
- **Security hardening**: `@JavascriptInterface` methods reconciled one by one with frontend calls, zero-call bridge methods removed; `file://` FileAccess all off; login page URL whitelist parses host suffix validation; `network_security_config` default forbids cleartext and only allows loopback; manifest permissions minimal; `/ncm/*` limited to POST, token bucket after authentication, body capped at 256KB by bytes.
- **Playback core**: `_resolveSeq`/`_qualitySeq`/`_plSeq`/`_searchSeq` sequence protection, direct link 15-minute TTL and `srcAt` written in pairs, three `<audio>` event element validation, signature + dirty flag rendering all correct.
- **Accessibility**: core lists/cards `role="button"`+`tabindex`+`aria-label`, modal focus trap and `role="dialog"`, switches `role="switch"`, contrast comments match measurements, touch hit areas filled.
- **Performance**: `listSig`/`_homeSig`/`_lyricSig` signature short-circuit, value-level DOM idempotency, rAF merged disk writes, MediaStyle notification fingerprint cache, progress bar `transform`, `HttpBridge` fixed thread pool.
- **Server**: Host whitelist real-time NIC refresh, static path traversal protection, upstream path double validation, malformed encoding 400, Set-Cookie serial merge all effective.

---

## 6. Conclusion

1.2.1 is a stable version mainly focused on "visual polish + small feature increments"; the core playback path, security boundary, and version engineering all remain at a high level, and no blocker that would make the app completely unusable was found. However, this round uncovered two **false fixes from the previous remediation** (E-08 → H-01, E-01 → A3-02), both concentrated in "async race guards" and "no regression verification after remediation". This round has 32 issues in total; the 6 truly worth prioritizing are (H-01, A3-02, M-01, A3-03, H-02, S-01); the rest are mostly experience details, documentation drift, and maintainability improvements. It is recommended that the next version focus on "fix the two false fixes + unblock .local access + fix 3 format/list inconsistencies", and take the opportunity to add regression tests for server.js security pure functions and DOM operations such as "Load more", to avoid "change one place, miss another" happening again.

> Note: this report was written on 2026-11-21, when the review-report directory was still git-ignored (`.gitignore` carried the rules `docs/code_review_record/` and `*代码审查*`). **Both rules have since been removed**: reports are redacted and committed under `docs/code_review_record/`, and this file lives in the `zh/` subdirectory — no `git add -f` needed.