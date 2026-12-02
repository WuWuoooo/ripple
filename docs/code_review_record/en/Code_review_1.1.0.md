# Ripple Code Review Report

- **Review target**: repository root (git `8f32bc2 1.1.0`, clean working tree, 60 version-controlled files, about 16k lines of source code)
- **Review time**: 2026-11-17
- **Review scope**: frontend `app/` (app.js 5556 lines, player.js 789, store.js 355, netease.js 522, lrc.js, log.js, perf.js, animtune.js, version.js, sw.js, index.html 733 lines, 4 CSS files totaling 2258 lines); native shell `android/` (10 Java files, manifest, gradle, build-apk.sh); local server `server.js` (750 lines); CI `.github/workflows/build.yml`; 6 documents and `version.json`.
- **Review method**: line-by-line reading + cross-file call-chain verification + executable validation (started server with Node, `node --check`, ran the page in a headless browser, scripted cross-checks of DOM/id/version number/CSS variables, actual WCAG contrast calculation, actual GitHub Action version lookup). The Java layer could not be compiled because this machine has no JDK / Android SDK; related items are marked "static analysis".
- **Conclusion**: **No blocker (completely unusable) issues found**. Overall engineering quality is higher than similar personal projects: weapi encryption, version number synchronization, path traversal protection, Host allowlist, XSS escaping, and SW cache versioning were all actually verified and correct. Remaining issues are concentrated in four categories: **"failure paths only half implemented"** (exit/crash/degradation/abnormal input), **"two implementations of the same thing overriding each other"**, **"async races lacking 'latest request / user has taken over' guards"**, **"documentation drifting from code"**, and **overall lack of accessibility**.

## 0. Statistics and Top 10 to Fix First

| Severity | Item count |
|---|---|
| blocker | 0 |
| high | 16 |
| medium | 62 |
| low | 56 |
| info | 1 |
| **Total** | **135** |

> Note: To make each perspective readable independently, some issues appear once in "Risks" and once in "User Experience" with "same as X-XX" annotations (about 20 cross-references). After deduplication, there are about 115 independent issues. All items include file line numbers and evidence snippets; items marked "actually tested" were really run locally by me or an independent review thread; items marked "static analysis" need a real device / compilation environment for confirmation.

**If fixing only 10 items (ordered by benefit/cost):**

1. **E-07** Adding from a link writes a record without blob into IndexedDB; on next startup **the entire local music library disappears** (data loss, always reproducible)
2. **E-01** Search "load more" inserts new songs into the playlist list (fixable within a few dozen lines)
3. **E-04** Bottom dock progress bar is never visible due to inline `width:0`
4. **E-02** renderAll() clears search results (liking a song makes results disappear)
5. **E-03** Dragging the progress bar is snapped back by ticker every second
6. **E-06** After exiting the App, foreground service / notification never stops (notification cannot be swiped away, buttons all dead)
7. **E-08** restoreLast races with user actions (steals playback / jumps progress after restart)
8. **R-01** Low-end detection threshold is too low → liquid glass is permanently disabled on almost all phones
9. **E-05** "List density" and "Show lyrics" do not take effect after restart
10. **R-03/R-04** Logs and crash files are written cross-process on the main thread, and grow without bound

---

## 1. Code Errors and Logic Errors

### E-01 [high] Search "load more" inserts new songs into the "playlist" list

- Location: `app/js/app.js:4168-4179` (appendSearchSongs), `app/js/app.js:4253-4262` (doSearch builds HTML)
- Cause: `appendSearchSongs()` uses `host.querySelector('.list')` to find the "single-song container", but `host` is `#searchBody`, the parent of `#searchMore`; doSearch renders in the order "playlist `div.list` → single-song title → single-song `div.list` → button", so the selector hits the **first** `.list` (playlist container). The 30 newly appended songs are inserted into the playlist list.
- Evidence:

    const more = body.querySelector('#searchMore');
    const host = more ? more.parentElement : ...;          // = #searchBody
    const listEl = host.querySelector('.list') || host;    // ← first .list = playlist
    while (frag.firstChild) listEl.insertBefore(frag.firstChild, more || done || null);

- Reproduction: Search page → scope "NetEase Cloud" → search "Jay Chou" → scroll to bottom or click "Load more" → songs 31-60 appear in the "Playlist · 8" block; the "Singles" block still has 30 rows, but the button count has become `60 / 3127`.
- Recommendation: Give the single-song container an id (e.g. `#searchSongList`) and target it directly; or wrap the button inside the single-song container and use `more.closest('.list')`.

### E-02 [high] renderAll() unconditionally resets the search page: one ♥ click and search results are gone

- Location: `app/js/app.js:605-613` (renderAll), `app/js/app.js:1062-1077` (renderSearchDefaults), trigger points `1231 / 3557 / 3605 / 3800 / 3941 / 3950 / 3977`
- Cause: `renderAll()` hardcodes `renderSearchDefaults()`, which does `searchBody.innerHTML = ''` and puts hot searches back. Therefore liking, importing music, clearing local music, clearing history, restoring defaults, syncing liked songs — any one of these clears the current search results, while the keyword remains in the search box, producing "keyword present but no results".
- Evidence:

    function renderAll() { renderHome(); renderLibrary(); renderSearchDefaults(); syncSettingsUI(); ... }
    function renderSearchDefaults() { const sbody = $('#searchBody'); if (sbody) sbody.innerHTML = ''; ... }

- Reproduction: Search any term to get results → open player page and click ♥ → return to search page → results gone, hot searches back, keyword still there.
- Recommendation: renderAll should not touch the search page; or make renderSearchDefaults clear only when `App.page !== 'search' || !keyword`.

### E-03 [high] While dragging the player-page progress bar, ticker grabs the knob back to the playback position every second

- Location: `app/js/app.js:3087-3126` (bindSeek), `app/js/app.js:1603-1625` (updateTimes)
- Cause: bindSeek's local `dragging` is used only in its own listeners; updateTimes does not look at it at all. During dragging, `apply()` directly writes `#npFill.width` / `#npKnob.left`, and **does not update** `App._lastPct`, so the per-second ticker necessarily moves the knob back to the real playback position.
- Reproduction: Play a song ≥3 minutes → open player page → press and drag the progress bar to 70% and hold for 1-2 seconds → the knob jumps back to the current playback position by itself.
- Recommendation: When dragging, set `App._seeking = true` so updateTimes returns immediately; or synchronize `App._lastPct` inside `apply()`.

### E-04 [high] Bottom dock progress bar is never visible: inline `style="width:0"` overrides CSS `width:100%`

- Location: `app/index.html:549`, `app/css/base.css:298-301`, `app/js/app.js:1616`
- Cause: H-17 changed the progress bar to `transform:scaleX()`, and CSS sets `width:100%`, but the legacy inline `style="width:0"` in HTML was not removed. Inline has higher priority → the element's actual width is always 0 → scaling a 0-width box → the 2px progress line in the mini player **is never displayed under any circumstance**.
- Evidence:

    <!-- index.html:549 -->
    <div class="dock-prog" id="dockProg" style="width:0"></div>
    /* base.css:298 */
    .dock-prog{...width:100%;height:2px;...transform:scaleX(0)}
    // app.js:1616 —— the only place in the project that writes it
    $('#dockProg').style.transform = 'scaleX(' + p.toFixed(4) + ')';

- Reproduction: Play any song → the 2px primary-color progress line should be at the lower-left of the bottom mini player, but it is absent; in DevTools, `#dockProg` computed width is 0px.
- Recommendation: Delete the inline `style="width:0"`.

### E-05 [high] "List density" and "Show lyrics" settings do not take effect after restart

- Location: `app/js/app.js:4067` (showLyric), `app/js/app.js:4083` (compactList), compared with `app/js/app.js:348-388` (applyVars, the only "settings → UI" channel that runs at startup)
- Cause: The DOM side effects of these two items are written only in `onSettingChange()` (triggered only when the user manually changes settings). In the whole project, `body.classList.toggle('compact')` appears only twice (3975 restore defaults, 4083 change settings), and `#npLyricMini` hidden appears only once (4067). No startup flow re-applies them.
- Reproduction: Settings → enable "List density" → return to library and confirm row spacing is tighter → fully exit and re-enter → back to standard row spacing; turn off "Show lyrics", restart, and the three-line lyrics appear on the player page again.
- Recommendation: In syncSettingsUI or boot, uniformly rewrite the DOM once according to store values.

### E-06 [high] Exiting the App does not stop the foreground service: notification bar leaves a "now playing" notification that cannot be swiped away and whose buttons are all dead

- Location: `HttpBridge.java:427-433` (mediaStop), `MainActivity.java:1228-1233` (stopMediaNotification), `MainActivity.java:1341-1346` (onDestroy only setSink(null)); frontend grep for `mediaStop` has **zero hits**
- Cause: The only entry to stop the service is `stopMediaNotification() → svc.stopAndQuit()`, triggered only by `RippleNative.mediaStop()`, and the web page never calls it. Play a song → service starts → user presses back twice → JS returns 'exit' → `finish()` → WebView destroyed (sound stops), but the service remains; the notification has `setOngoing(playing=true)` and cannot be swiped, and its four buttons all no-op because Sink is null. The App process is also kept alive by FGS.
- Reproduction (static analysis, confirmable on real device): Play a song → press back twice to exit → notification bar still shows "now playing", cannot be swiped away, buttons do nothing; `adb shell dumpsys activity services com.ripple.app` still shows PlaybackService.
- Recommendation: (a) Call `mediaStop()` before `__rippleBack` returns exit; (b) call `stopService(...)` in onDestroy; (c) service detects Sink null and no report for 3 seconds, then automatically stopAndQuit.

### E-07 [high] "Add from link" writes a record without blob into IndexedDB → on next startup **the entire local music library disappears**

- Location: `app/js/app.js:3590-3606` (link import writes `Store.dbPut(t)`), `app/js/store.js:239-247` (restoreLocal), `app/js/store.js:88-93` (imports only read into memory)
- Cause: The link track object `t` has no `blob` (audio is remote, `src` is URL, `remoteUrl: true`), but it is written via `Store.dbPut(t)` into the same ObjectStore as local files. On next startup `restoreLocal()` executes `URL.createObjectURL(r.blob)` for every record; a record without blob throws `TypeError`, swallowed by outer `catch (e) { this.localTracks = []; }` → **localTracks cleared**, and all locally imported songs disappear from the UI together (IDB data is actually still there, but no UI path can recover it). The comment claims "record into state.imports, the library is fully restored after restart", but imports is never used to rebuild tracks, so the toast "still in the library after restart" is a false promise.
- Evidence:

    // app.js (link import)
    Promise.resolve(Store.dbPut(t)).catch((e) => Log.err('IMPORT', e, 'url import dbPut'));
    // store.js (next startup)
    const recs = await this.dbAll();
    this.localTracks = recs.map((r) => ({ ..., src: URL.createObjectURL(r.blob), ... }));  // r.blob is undefined
    } catch (e) { this.localTracks = []; }

- Reproduction (sub-agent actually tested with Node vm + fake IDB): Put one link-import record and one normal local record into the records array → after `restoreLocal()`, `localTracks.length === 0`. Real device: Add a song from link → kill process and reopen → library blank, all original local songs gone. `URL.createObjectURL(undefined)` throwing was actually tested in headless Chrome.
- Recommendation: Write link track metadata into **another** store (or add `kind: 'url'` field; restoreLocal skips records with `!r.blob` and rebuilds them separately from `state.imports`); do not clear everything in restoreLocal catch (use per-record try/catch).

### E-08 [high] restoreLast() has no "user has taken over playback" guard, and applyPos writes to the "current" element → steals playback, jumps progress, loses control

- Location: `app/js/app.js:62` (not awaited in boot), `app/js/app.js:5441-5465`, `app/js/app.js:5507-5526`
- Cause: In boot, `restoreLast().catch(...)` is not awaited, and the UI is already interactive; internally it serially tries resolving online addresses (each attempt up to 25s, up to 3 attempts = 75s). If the user clicks another song during this period, restoreLast still unconditionally does `Player.queueSet / Player.track = t / Player.el = _pickEl(t) / Player.el.src = …`, replacing the currently playing song; if the user is playing another element (elC/elB), "Player.el points to an element that is not sounding" can occur — progress bar does not move, pause button cannot stop it. More subtly, `applyPos`: it reads the outer `Player.el`, and `setTimeout(applyPos, 1200)` and `loadedmetadata once` both execute later; if the song has been switched by then, it writes the old position into the **new song's** currentTime.
- Evidence:

    restoreLast().catch((e) => Log.err('RESTORE', e, 'restoreLast failed'));   // boot, not awaited
    // end of restoreLast (no "user has started playing" check at all):
    Player.queueSet(list, at); Player.track = t; Player.el = Player._pickEl(t);
    Player.el.src = new URL(t.src, location.href).href;
    ...
    const applyPos = () => { const d = Player.el.duration; ... Player.el.currentTime = pos; };
    setTimeout(applyPos, 1200);

- Reproduction: Last exit left an online song playing → within 1-2 seconds after cold start, click another local song → after background resolution completes, the player is pulled back to the old song, or the new song's progress is changed to the old position (more likely on slow network).
- Recommendation: restoreLast records a startup sequence and invalidates it on every "user action" (playTrack/playAt); applyPos captures the element and track in its closure instead of reading `Player.el`; give up automatic restore if resolution exceeds 3 seconds.

### E-09 [medium] Crash handler installed twice: duplicate crash files + leaks Activity into a static field

- Location: `MainActivity.java:73` (`CrashLog.installQuietly(this)`), `RippleApp.java:26` (`CrashLog.installQuietly(this)`), `CrashLog.java:93-106`
- Cause: `installQuietly` semantically means "wrap the current default handler"; installing twice forms handler2(MainActivity) → handler1(Application) → default chain: (a) one crash executes record twice + flushTrace twice, writing 2 private files + 2 Download directory files; (b) MainActivity passes the **Activity itself**, the lambda captures it, and the handler is stored in static `Thread.setDefaultUncaughtExceptionHandler` → every Activity instance leaks permanently (along with the entire WebView view tree).
- Recommendation: Install only once in RippleApp and pass applicationContext; add an idempotency flag inside installQuietly.

### E-10 [medium] onRenderProcessGone returns true but does not destroy/rebuild WebView → back key permanently dead

- Location: `MainActivity.java:374-383`, `MainActivity.java:1012-1017`
- Cause: When the render process is killed, only `showFatal()` is called; `web` still points to the dead WebView (Android docs require callers returning true to destroy it afterward). Back key goes through `web.evaluateJavascript(...)`; the render process is dead → callback never arrives → `finish()` never executes, and the user can only press Home to leave; the error screen also has no "Exit" button.
- Recommendation: In `onRenderProcessGone`, `removeView(web)` then `destroy()`, then rebuild; or give the error page an "Exit/Restart" button.

### E-11 [medium] safeMode counter is cleared as soon as WebView is created successfully → never works for "page-load-period failures"

- Location: `MainActivity.java:464-477`, `RippleApp.java:43-52` (`boot_streak >= 3`), `StrictModes.java:5-6`
- Cause: Immediately after `new WebView()` succeeds, `boot_streak` is written to 0 (the other clear point is onPageFinished + 3s). Typical failures described in comments (edge-to-edge / insets / page self-crash) all happen after clearing, so the count can never reach 3; even if safeMode is entered, it is unconditionally cleared on next startup, making the problem reproduce as "crash 3 times, downgrade 1 time" oscillation.
- Recommendation: Move clearing to after "page actually rendered successfully and did not crash within 5 seconds", or have JS boot success explicitly report it.

### E-12 [medium] Status-bar lyrics permanently blank after "turn off then on", until the next lyric line

- Location: `LyricOverlay.java:143-167` (setText early return), `LyricOverlay.java:238-247` (hide does not clear text); corresponding `app/js/app.js:4385-4387`
- Cause: `hide()` sets `view` to null but **does not clear `text`**; `show()` creates a new empty TextView; when shown again, the web page pushes "the current line" again (frontend `_lastSbText` was cleared on hide), but Java's `setText` has `if (v.equals(text)) return;` and returns directly → the new TextView remains empty forever.
- Reproduction: Turn on status-bar lyrics → turn off → immediately turn on again → the overlay is blank before the next line change.
- Recommendation: Add `text = ""` in `hide()`, or have the frontend force-push once after show.

### E-13 [medium] netease.js: code has been normalized to a number, but the 301 check still uses strict comparison → string "301" loses needLogin

- Location: `app/js/netease.js:196-206`
- Cause: The comment (review 3.3) says "code may be a string, strict !== would miss it, already unified to number", but the error branch writes `if (json.code === 301)` — using the original value. When upstream returns `"code": "301"`, a plain `Error('error code 301')` is thrown without `needLogin`, so the upper-layer `e.needLogin` branch does not take effect (the user sees "error code 301" instead of "login required").
- Reproduction (sub-agent actually tested with Node vm): Return `{"code":"301"}` → `needLogin === undefined`; return numeric 301 → `true`.
- Recommendation: Change to `if (codeNum === 301)`.

### E-14 [medium] server.js logout clears cookie before requesting upstream → browser-mode "logout" does not actually terminate the session

- Location: `server.js:389-392`, compared with `NeteaseClient.java:174-184` (comment explicitly says it must not be reversed)
- Evidence:

    // server.js:389
    case 'logout':
      cookieJar = '';            // ← clear first
      saveCookie();
      return ncmPost('logout', {});   // ← then request logout with empty cookie

- Reproduction (actually testable): Log in in browser mode and then log out → locally shows not logged in, but the server-side session is still valid (the same MUSIC_U still works).
- Recommendation: First `ncmPost('logout')`, then clear jar and write to disk.

### E-15 [medium] Same search uses different fallbacks in APK and web version: results may differ

- Location: `NeteaseClient.java:331-341` vs `server.js:393-403`
- Cause: Java falls back to the old API only when `code != 200`; server.js falls back whenever `result.songs` does not exist. When cloud search is rate-limited but returns `{"result":{},"code":200}`, APK gets empty results and web version gets results. Both implementations' comments say "one-to-one correspondence with the other side".
- Recommendation: Unify the criterion, or extract the command table into a shared spec + test cases.

### E-16 [medium] Same playlist command fetches opposite counts in APK and web version (300 vs 100000), and pagination parameters also differ

- Location: `NeteaseClient.java:194-204` (`n=300`), `NeteaseClient.java:366-383` (playlist_tracks limit defaults to 1000), `server.js:414-420` (`n=100000`, limit defaults to 200, ignores offset)
- Impact: For the same 10k-song playlist, APK shows only 300 songs, while the web version downloads 100k trackIds and then takes 200; "how many songs the playlist has" differs between the two.
- Recommendation: Unify as "300 songs + on-demand pagination", align offset/limit on both ends.

### E-17 [medium] Restoring last playback on restart bypasses Player.load(): playbackRate, MediaSession, and equalizer graph do not take effect

- Location: `app/js/app.js:5511-5512`, compared with `app/js/player.js:379-421`
- Cause: load() sets `playbackRate`, emits `track` event, updates MediaSession, creates WebAudio graph when needed and resends EQ; the restore path only writes src/volume. Therefore "playback speed" returns to 1.0 after restart; the equalizer preset for restored local songs appears on but does not take effect; notification metadata refreshes only on next interaction.
- Reproduction: Set speed 1.5× → play a local song → kill process and reopen → speed back to 1.0×; local song EQ preset does not take effect.
- Recommendation: Complete the restore path with `el.playbackRate` / `_updateMediaSession()` / `_ensureGraph + _reapplyEQ`, or use a "load branch without autoplay".

### E-18 [medium] comments/comment_add parameter errors are treated as "upstream failure", returning 502 instead of 400

- Location: `server.js:684`
- Cause: Errors thrown by `comment_add` such as `'comment_add: content cannot be empty'` do not match the `bad` regex (which only lists `bad upstream path` / `^comments: id must be numeric`), so client parameter errors return 502.
- Reproduction (already actually tested): `POST /ncm/comment_add`, `{"id":"1","content":""}` → 502.
- Recommendation: Parameter validation errors uniformly carry `err.badRequest = true`, and return 400 accordingly.

### E-19 [medium] login() ties "login successful" to status(): status failure/timeout makes the whole login report failure

- Location: `app/js/netease.js:239-261`, `app/js/app.js:1194-1208`
- Cause: After the native login page completes, login() has already obtained the profile, but does `return this.status()` (4 serial calls, up to 60s). If status fails, doLogin enters catch and shows "login not completed", although the account is actually logged in and cookie has been written; the user will retry repeatedly. Login success should depend only on the login callback; status failure should degrade to "profile will refresh later".
- Recommendation: Return `json` and refresh profile asynchronously; update the account card even on failure path.

### E-20 [medium] Home online content is serially blocked by account query

- Location: `app/js/app.js:174-177`
- Cause: `refreshAccount().then(() => loadHomeOnline())` — status is 4 serial calls (worst 60s); for logged-in users on weak network, home stays on skeleton screen for a long time, while daily recommendations/charts do not depend on the account at all.
- Recommendation: Issue in parallel, or use status's own timeout as fallback.

### E-21 [medium] playOnline awaits ensureLyric before actually playing: when lyric API is slow, clicking a song can take up to 18s before sound

- Location: `app/js/app.js:1341-1354`, `app/js/netease.js:45` (lyric budget 18s)
- Cause: After getting the playback URL, it does `await ensureLyric(track)` before `Player.playAt`. Lyrics are optional data but block sound.
- Reproduction: Rate-limit/hang `/ncm/lyric`, click an online song whose lyrics are not cached: time to sound = lyric request completion time.
- Recommendation: `playAt` first, then `ensureLyric` in the background (`Player.on('track')` already has a fallback layer).

### E-22 [medium] openPlaylist() has no request sequence: quickly switching playlists lets old request overwrite new playlist

- Location: `app/js/app.js:3170-3221`
- Cause: Click playlist A then B; both requests run concurrently; if A returns later, it changes header, cover, tracks, and `App._plCurrent` all to A while the user is viewing B. After `App._plCurrent` is overwritten, "Play all" will play the wrong playlist. In contrast, doSearch has `_searchSeq`, but here there is none.
- Reproduction: On weak network, quickly click A → return to list and click B, repeat several times; observe title inconsistent with tracks / play-all content.
- Recommendation: Add `_plSeq`, accept only the latest request.

### E-23 [medium] "Restore default settings" does not roll back Netease.base or an already-set sleep timer; UI and runtime state inconsistent

- Location: `app/js/app.js:3953-3978`, `app/js/player.js:730-761`
- Cause: Reset only does `Store.state.settings = Object.assign({}, DEFAULTS)` and re-issues volume/EQ/speed, but does not `Netease.setBase('')` or `Player.sleep(0)`. So "API address" shows "default" but requests still use the old base; sleep timer shows "off" but the already-set timer still pauses playback when due. In addition, DEFAULTS.theme is 'auto', but the toast hardcodes "Liquid Glass · Dark".
- Recommendation: Add `Netease.setBase(S().apiBase)` and `Player.sleep(0)` to reset; make toast text follow actual theme.

### E-24 [medium] Fade target volume is a constant from the start moment: changing volume during fade-in is eaten by the curve

- Location: `app/js/player.js:229-233` (setVolume only writes _targetVol while fading), `app/js/player.js:551-574` (_fadeTo target is a constant)
- Cause: `_fadeTo`'s `target` is a numeric value captured at call time, and at the end of the curve the volume is pulled back to the old value; setVolume during `_fading` only updates `_targetVol` and does not write the element. Therefore "dragging volume within 0.4s after playback starts" is discarded: UI slider 30%, actual 85%.
- Reproduction (sub-agent actually tested with Node + fake Audio): Start playback at volume 0 → call `setVolume(0.3)` at 60ms → after 500ms `el.volume = 0.85`, `_targetVol = 0.3`. Real device: immediately drag volume slider after switching songs, and volume jumps back after release.
- Recommendation: _fadeTo reads `this._targetVol` every frame (or restarts the curve when volume changes during fade).

### E-25 [medium] Three <audio> event callbacks do not verify "event comes from current element"; ended unconditionally advances queue

- Location: `app/js/player.js:48-57`, `app/js/player.js:635-640`
- Cause: `waiting/stalled/playing/canplay` all have `if (el !== this.el) return`, but `timeupdate/loadedmetadata/ended/play/pause` do not. The prefetch element or a switched-away element firing `ended` also goes through `_onEnded → next(true)`, switching away the current playback; its pause event flashes the state to paused. Two styles coexist in the same file.
- Recommendation: Add `if (el !== this.el) return` uniformly (timeupdate can keep it but not emit).

### E-26 [medium] dbClear / dbAll lack onabort, and "clear imported music" also has no try/catch

- Location: `app/js/store.js:184-201`, `app/js/app.js:3937-3943`
- Cause: `dbPut` has already been patched with `tx.onabort` (B-7), but `dbClear` (readwrite + clear) and `dbAll` are not. When a transaction aborts, onerror/oncomplete are not triggered → Promise never settles; and the `#clearLocal` handler is `await Store.clearLocal()` with no try/catch → after clicking "Clear", nothing happens and no prompt. `dbAll` abort makes boot hang at `await restoreLocal()`, and home cannot start.
- Reproduction (sub-agent actually tested with Node): After simulating `tx.onabort`, 300ms later `dbClear`'s Promise is still pending.
- Recommendation: Add `tx.onabort = () => rej(...)` to both methods; add try/catch and prompt at clearLocal call site.

### E-27 [medium] Store.set uses requestAnimationFrame to delay disk write; rAF does not run when page hidden → settings changed in background (especially sleepUntil) are not persisted

- Location: `app/js/store.js:142-149`, `app/js/player.js:730-761`/764-784
- Cause: set() merges save() into the next frame, and "rAF is paused when page is not visible", so the value set may never be persisted. The most typical is sleep timer: `Player.sleep` only uses `Store.set('sleepUntil', …)` to write the end time; if the user sets it and immediately locks the screen → sleepUntil is not written → after restart restoreSleep reads 0 and returns early, while sleepMin still shows "pause after 60 minutes" (UI says on, actually no timer). In addition, sleep and restoreSleep are two duplicate tick logic, and neither resets sleepMin to zero after firing.
- Reproduction: Set sleep timer 60 minutes → immediately press Home/lock screen → kill process and reopen → sleep timer shows on but actually does not work.
- Recommendation: `Store.set` falls back to `setTimeout` when `document.hidden`; sleep timer persists sleepUntil and sleepMin together, and resets to zero after firing.

### E-28 [medium] load() directly calls new URL() on `track.src`: invalid direct link throws, and track has already been changed

- Location: `app/js/player.js:384-402`, `app/js/app.js:3565-3576` ("Add from link" only does prompt, no URL validation)
- Cause: `load()` first does `this.track = track`, and only then compares `new URL(track.src, location.href)`. User inputs invalid string like `http://` → `TypeError`; at this point track has changed, `el.src` has not changed, and `_emit('track')` has not executed → UI/internal state shows new song while old song is actually still playing. playTrack → playAt → load chain has no try/catch; exception bubbles directly to click handler, and user only sees "nothing happens after clicking".
- Reproduction (sub-agent actually tested with Node): `load({src:'http://'})` throws `TypeError: Invalid URL`, while `Player.track` has become the new song and `el.src` is still the old blob. Real device: "Mine → Add from link", paste `http://` → click this song in library.
- Recommendation: try/catch before load and prompt "invalid link"; or validate src before changing track.

### E-29 [medium] status command worst-case takes 120s, exceeding frontend 60s budget → weak network still falsely shows "not logged in"

- Location: `NeteaseClient.java:66-99` (connect 12s + read 18s, status internally 4 serial calls), `server.js:360` (18s), `app/js/netease.js:36-48` (status 60000)
- Cause: Worst case 4×(12+18)=120s (native) or 72s (proxy) > 60s. On weak network JS times out first → refreshAccount swallows error → account card shows "Not logged in to NetEase Cloud", exactly the symptom H-8 wanted to fix.
- Recommendation: Make Java-side status's 4 requests concurrent, or reduce connect/read to 8s/12s; distinguish "timeout" from "not logged in" on JS side.

### E-30 [low] When paused at 0 seconds, PlaybackState degrades to STATE_NONE, media controls may disappear entirely

- Location: `PlaybackService.java:325-345`
- Explanation: `state = playing ? PLAYING : (position > 0 ? PAUSED : NONE)`. When just starting and pausing, or seeking back to 0 and pausing, it reports NONE; the system treats it as "no playback", and on some ROMs the notification's MediaStyle controls / lock-screen progress bar disappear directly (notification itself remains).
- Recommendation: Treat `position > 0 || duration > 0` as PAUSED.

### E-31 [low] store.js comment and implementation mismatch: comment says "4 second timeout", actual 1.5 seconds; `_volatile` is written but never read

- Location: `app/js/store.js:253-256` (comment), `:302` (1500ms), `:279` (`this._volatile = true`)
- Explanation: The "4 seconds" in the comment is from a previous version; `_volatile` was intended to mean "IndexedDB write failed → available only for this session → UI prompt", but nobody reads it. After import, user restarts and finds songs gone with no explanation (same origin as E-07 but independent).
- Recommendation: Fix comment; wire `_volatile` into import-completion prompt.

### E-32 [low] `_inflight` deduplication is also applied to write operations, contradicting the comment; addComment's error branch is dead code

- Location: `app/js/netease.js:162-177`, `:417` (like), `:494` (comment_add), `:490-500`
- Explanation: The comment says "write operations do not go through call()", but like/addComment both go through call() deduplication. Also `if (code !== 200)` in `addComment` never executes — `_callOnce` already throws first for non-200/800/801/802, so the "login required to comment" text for 250/301 is dead.
- Recommendation: Add `opts.noDedupe` to call, or update comment; delete dead branch.

### E-33 [low] `prof()` is a meaningless empty wrapper

- Location: `app/js/netease.js:513-519`, call site `:326`
- Explanation: `try { return await fn(); } catch (e) { throw e; }` is completely equivalent to a direct call.
- Recommendation: Delete.

### E-34 [low] /ncm/* does not restrict HTTP method: GET can also trigger logout / like / comment_add

- Location: `server.js:620-689`
- Explanation: Only prefix and token validation exist; no method check. Comments and README both say "POST /ncm/<cmd>". A GET with token executes write commands (`GET /ncm/logout` actually logs out in testing).
- Recommendation: `if (req.method !== 'POST') 405` for non-OPTIONS.

### E-35 [low] song_detail does not validate ids, inconsistent with comments' strict validation

- Location: `server.js:404-407` vs `server.js:462-474`
- Explanation: `ids="abc"` sends `[{"id":null}]` upstream; the Java counterpart uses `Long.parseLong` and throws directly. Validation strength is inconsistent.
- Recommendation: Unify as "numeric comma-separated string" validation; invalid → 400.

### E-36 [low] Playlist page header always shows "Loading…" (success path does not clear #plLoading)

- Location: `app/js/app.js:3185-3186` (set text), `:3204-3220` (success path does not write back)
- Explanation: When entering a playlist, `#plLoading` is set to "Loading…"; failure path changes it to "Failed", success path does not clear it → this span remains next to the "Tracks" title.
- Reproduction: Open any playlist, wait for tracks to load, header still shows "Loading…".
- Recommendation: Success path `plLoad.textContent = ''`.

### E-37 [low] Home hero cover overwritten by first daily recommendation, not the same song as title/subtitle

- Location: `app/js/app.js:810-811` (renderHome writes cover according to hero), `:911-917` (loadHomeOnline overwrites with `songs[0]`)
- Explanation: After recommendations return, `songs[0].cover` overwrites the hero image, while hero text refers to the roaming-seed song. When roam request fails/no seed, the mismatch persists (comment says "fill first-frame placeholder", legacy logic).
- Reproduction: Look at home immediately after cold start (roam API not returned): large image and song name below are not the same song; entering roam also starts from a song inconsistent with the cover.
- Recommendation: Do placeholder overwrite only when `!App._roamHero`.

### E-38 [low] Hero roam data not invalidated on track change: `_roamHeroSeed` only used to skip request

- Location: `app/js/app.js:694-698`, `:1467-1474`, `:909`
- Explanation: `loadRoamHero` is called only in "daily recommendation first success" and user "random" click; when switching songs, renderHome recomputes `pickSeedForRoam`, but `App._roamHero` is still the song fetched by the old seed (`_roamHeroSeed` only used to judge "skip same seed"). As a result, home roam entry stays at old recommendation for a long time.
- Recommendation: Re-fetch when seed changes (or trigger on demand in `Player.on('track')`).

### E-39 [low] Roam queue extension does not deduplicate, heartbeat mode does: two implementations inconsistent, roam becomes more repetitive

- Location: `app/js/app.js:2919-2921` (roam `concat`), `:1519-1529` (heartbeat uses `have` set)
- Explanation: `simiSong` with different seed/offset often returns overlapping songs; roam queue accumulates duplicate entries (same songs in list, random weights distorted), queue length unbounded.
- Recommendation: Deduplicate roam by id too.

### E-40 [low] Clicking lyrics to seek does not subtract lyricOffset: after setting offset, clicking any line is misaligned

- Location: `app/js/app.js:1858-1859` (highlight uses `time + lyricOffset`), `:3772-3779` (click `Player.seek(+ln.dataset.t)`)
- Explanation: Highlight looks up by "time + offset", seek uses raw LRC time. With offset +2s, clicking a line seeks such that highlight lands on a different line.
- Recommendation: `seek(+ln.dataset.t - offset)`.

### E-41 [low] Roam mode failure does not fall back playMode (heartbeat mode does): button stays "Roam" but queue will not extend

- Location: `app/js/app.js:2886-2890` (heartbeat failure fallback), `:2898-2905` (roam only toasts then returns)
- Explanation: When playing a local song and switching to "Roam" → toast says online song required, but mode button remains roam; every subsequent needmore toasts again.
- Recommendation: Fall back to 'list' consistently with heartbeat.

### E-42 [low] First-frame theme detection uses media query (always dark in WebView), different from later detection

- Location: `app/index.html:28-31` (first-frame inline), `app/js/app.js:207-213` (runtime)
- Explanation: app.js comment explicitly records that in WebView `prefers-color-scheme` follows Activity's dark base and always returns dark, so `RippleNative.systemDark()` must be used; but the first-frame script still uses `matchMedia` for `theme==='auto'`. Thus "follow system + system light" users see a dark frame on every cold start, then light after boot — exactly the "loading from black to white" this script comment says to avoid.
- Recommendation: First-frame script should prefer native flag (or Java injects `data-theme` in `onCreate`); matchMedia only fallback.

### E-43 [low] seek() has no finiteness validation: MediaSession seekto can write NaN into currentTime

- Location: `app/js/player.js:531-542`, `:684`
- Explanation: When `target` is undefined/NaN, `this.el.currentTime = NaN`; Chrome testing throws `TypeError: The provided double value is non-finite`. The system usually supplies seekTime, but this is an unhandled exception path.
- Recommendation: `if (!isFinite(sec)) return;`.

### E-44 [low] _ensureGraph half-success (element already captured, later node creation fails) causes permanent silence and repeated rebuilds

- Location: `app/js/player.js:136-181`
- Explanation: Outer catch only sets `srcNode = null`, does not close ctx or fall back connection. At this point elB output has been captured by MediaElementSource and not connected to destination → permanent silence; next `_ensureGraph` sees srcNode empty and does `new AudioContext` + `createMediaElementSource` again (Chrome throws InvalidStateError); after catch still silent, while EQ/normalization UI shows enabled.
- Recommendation: In catch, `ctx.close()` and connect element directly back to destination; or set unrecoverable flag and explain in UI.

### E-45 [low] Concurrent first calls to db() open two IndexedDB connections, and there is no onblocked

- Location: `app/js/store.js:152-168`
- Explanation: `this._db` is assigned only after await completes; two concurrent calls (startup `restoreLocal` + user immediately imports) each `indexedDB.open`; the second is unused and not closed; no `onblocked/onversionchange`; when upgrade is blocked by another connection, open hangs forever.
- Recommendation: Cache the "opening Promise" instead of the result; add onblocked.
---

## 2. Code Risks (Security / Data / Crash / Performance)

### R-01 [high] Performance tier threshold is too low: almost all phones permanently judged "low-end", liquid glass/blur constantly off

- Location: `app/js/perf.js:26-48` (key line 36), `app/index.html:57-73` (key line 60)
- Cause: `guessLow()` uses `phys = screen.width × screen.height × dpr²` (this is **physical pixels**), condition is `phys > 2000000`. But 1080p itself is 2.07 million, and any 1080p+ or dpr≈2-3 phone is above 2-3 million:
  - 1080×2400 / dpr 2.75 (common 6.7" phone, CSS 393×873): 393×873×7.56 ≈ **2.59 million** → low-end
  - 1080p desktop 1920×1080 / dpr 1: **2.07 million** → low-end
  - Only 720p and dpr 2 (360×640×4 = 920k) is judged high-end
  The comment says "starts considering degradation only above about 2 million (≈1080×1920)", which puts the **reference resolution itself** into the degradation zone. Consequence: the "liquid glass (high-quality exclusive)" heavily promoted in CHANGELOG never appears on most phones; users also see "Graphics performance: Auto · Degraded".
- Evidence:

    /* perf.js:29-36 */
    /* Total physical pixels: starts considering degradation only above about 2 million (≈ 1080×1920). */
    var phys = w * h * dpr * dpr;
    if (phys > 2000000) low = true;   // ← 1080p itself is 2.07 million

- Reproduction: After opening page in phone browser/WebView, execute `document.documentElement.dataset.perf` → most models return `"low"`; or directly calculate `screen.width*screen.height*devicePixelRatio**2` and see if > 2000000.
- Recommendation: Reset threshold based on actual median SoC (e.g. degrade only above 4.5 million), or show the basis in settings so users can verify and manually override.

### R-02 [medium] Exit/crash resource reclamation incomplete (WebView destroyed without detach)

- Location: `MainActivity.java:1366-1374`
- Cause: `web` is a subtree member of `setContentView(root)`; in onDestroy there is neither `root.removeView(web)` nor detach before `web.destroy()`. Chromium may throw IllegalStateException or log `WebView.destroy() called while still attached` when destroying an attached WebView; here it is swallowed by `catch (Throwable ignored)`, manifesting as "no error, but render process/internal resources not released", accumulating on repeated enter/exit. Combined with E-06 (service not stopped) and E-09 (Activity leak), the exit path is overall leaky.
- Recommendation: Before destroy, `((ViewGroup) web.getParent()).removeView(web)`; also stopService (see E-06).

### R-03 [medium] LogBridge does MediaStore query + 200KB full rewrite on UI thread; error path also bypasses throttling

- Location: `LogBridge.java:45-59`, `:84-152`, `HttpBridge.java:320-327` (`jsError` = add + flush), `app/js/log.js:53-69` (every err goes through jsError)
- Cause: `add()` is `synchronized static` and does not switch threads internally; call sites include MainActivity.onCreate (main thread), CrashLog.step, LyricOverlay.show. One write during startup is `cr.query(Downloads)` + `openOutputStream` + 200KB disk write, tens to hundreds of ms on slow storage. `jsError` unconditionally `flush` every time, so any JS error recurring once per second (lyric rendering, status-bar lyrics) causes a 200KB double write every second.
- Evidence:

    static synchronized void add(Context ctx, String tag, String msg) {
        BUF.append(...); trim();
        if (now - lastFlush >= FLUSH_MS) { lastFlush = now; write(ctx); }  // calling thread writes disk directly
    }

- Recommendation: Move disk writes to a single-thread executor (or HandlerThread); throttle flush too; change write to incremental/delta.

### R-04 [medium] "Last killed" forensics may write a new file to public Download directory on every cold start, with no cleanup limit

- Location: `CrashLog.java:159-162`, `RippleApp.java:56-94` (only filters `REASON_EXIT_SELF/REASON_USER_REQUESTED`)
- Cause: Music apps stay in background long-term; the most common death is LMK kill (`REASON_LOW_MEMORY`) or `REASON_OTHER`, neither in the filter list → next startup always hits → writes `Ripple-crash-<stamp>-exit-info.txt`. Filename has second-level timestamp, never overwrites, never cleaned, and includes native thread stacks. Over time, hundreds of files accumulate in Download.
- Reproduction (confirmable on real device): After `adb shell am kill com.ripple.app`, reopen once and observe file count in `/sdcard/Download` +1.
- Recommendation: Use fixed filename overwrite for this "last exit reason", or keep only latest N; prune crash files similarly.

### R-05 [medium] HttpBridge creates a new thread for every call, no concurrency limit

- Location: `HttpBridge.java:74-89`, `:181-187`
- Cause: Rapid web clicks, fast list scrolling, or page injection can start one thread per call, each doing blocking HTTP up to 30s. No thread pool, no gate → thread count explodes.
- Recommendation: Fixed-size `ThreadPoolExecutor` (4-6 threads), plus "per-command concurrency limit".

### R-06 [medium] MediaStyle notification rebuilt once per second during playback (4 PendingIntents + large bitmap over Binder)

- Location: `PlaybackService.java:194-211`, `:457-472`, `app/js/app.js:153` (ticker pushes mediaState every second)
- Cause: `buildNofitication()` creates a new `MediaStyle`, 4 `Notification.Action` (4 `PendingIntent.getService`), and if cover exists passes bitmap over Binder to SystemUI every time. The system already interpolates progress according to `setState(position)`; this notification does not need rebuilding every second.
- Recommendation: Rebuild only when metadata/playback state/cover changes; progress only via `setPlaybackState`.

### R-07 [medium] localStorage settings not type-coerced: bad values silently take effect with no prompt (testable)

- Location: `app/js/store.js:74-103` (only arrays for liked/history/onlineCache, settings directly Object.assign), `app/js/app.js:348-388`
- Cause: Any field in `settings` written with an invalid value enters runtime as-is: `theme: 42` → treated as dark; `lyricSize: "abc"` → `"abcpx"` dropped by browser, font size setting "seems to do nothing"; `glassBlur: null` → `nullpx` dropped. User gets no prompt and can only reset item by item.
- Reproduction (already tested): Execute in browser console:

    localStorage.setItem('ripple.state.v1', JSON.stringify({
      settings: { theme: 42, eqCustom: 'not-an-array', lyricSize: 'abc', glassBlur: null, quality: 99 },
      liked: 'x', history: {a:1}, playedSec: 'zzz'
    }));

  Refresh → page starts, no errors, but theme/font size/glass strength clearly wrong (tested booted=true, errs=[]).
- Recommendation: Add `coerceSettings(saved)`: validate each item by DEFAULTS type (number with Number.isFinite and clamp, enum allowlist, array check), fall back to default for bad values and log one entry.

### R-08 [medium] NeteaseClient cookie "read-modify-write" not under lock; concurrent requests overwrite each other's Set-Cookie

- Location: `NeteaseClient.java:39-45`, `:67/84` (bare read `cookie`), `:116-137` (`parseCookie(cookie)` read outside lock → `setCookie(joinCookie(jar))` overwrite whole string)
- Cause: (a) Cross-thread visibility: new value just set by another thread may not be read; (b) lost update: two concurrent requests each rebuild whole cookie string from "old jar at read time" and write back, latter erases `MUSIC_U`/`__csrf` just obtained by former. Most likely when login verification thread (4 serial calls inside status) races with user actions. server.js already fixed same issue with serial chain (`server.js:341-354`); Java side does not.
- Recommendation: Put "POST + absorbCookies" entirely inside same lock, or use single-thread serial queue like server.js; make field volatile or use immutable snapshot.

### R-09 [medium] Same login state has three copies, logout clears only two

- Location: `NeteaseClient.java:37-62/179-184`, `MainActivity.java:667-681/758-779`
- Cause: Cookie exists in ① `NeteaseClient.cookie` + SharedPreferences; ② WebView `CookieManager`. `logout` only does `post("logout") + clearCookie()` and **does not touch CookieManager** → any later WebView request carries logged-out identity; `restoreCookie` rewrites each item as `name=value; Path=/` and loses original Domain/Expires.
- Recommendation: Clear CookieManager and flush in logout too; unify into one "session manager".

### R-10 [medium] Media state written by JS bridge thread, read by service main thread, no synchronization at all

- Location: `HttpBridge.java:407-424` → `MainActivity.java:1188-1226` → `PlaybackService.java:62-71/171-211/283-288`
- Cause: `mediaState/mediaProgress` are called directly from JS bridge thread into `update/updateProgress`, writing plain fields `title/artist/playing/position/coverBmp`; `onStartCommand` (main thread) reads `playing` to build notification and handle toggle. No volatile, no post to main thread: notification content and toggle semantics may be based on stale values, `coverBmp` visibility not guaranteed. Compared with `LyricOverlay`, which posts everything to `main`, this is clearly inconsistent.
- Recommendation: All PlaybackService entry points `main.post(...)`; centralize field access on main thread.

### R-11 [medium] LyricOverlay config fields also bare read/write across threads

- Location: `LyricOverlay.java:105-146/169-175/319-327`
- Cause: `configure/setText/setProgress/setLocked` are called from JS bridge thread and directly write `locked/color/sizeSp/alpha/bold/shadow/fillProgress/progress/text`, read by main thread. Most paths then `main.post` forming happens-before, but `setText`'s `if (v.equals(text))` and `setProgress`'s `if (!fillProgress) return;` read fields on the **cross-thread caller** side, a data race: lyrics may be judged "duplicate" and drop an update, progress fill may appear not enabled.
- Recommendation: Make fields volatile, or put "read + compare + write" entirely into `main.post`.

### R-12 [medium] After background startForegroundService is rejected by system, media notification silently given up

- Location: `MainActivity.java:1199-1211`
- Cause: `updateMediaNotification` is called by JS bridge thread, while page reporting continues in background (onPause intentionally does not pause timers when `webPlaying`). Under targetSdk 34, calling `startForegroundService()` from background throws `ForegroundServiceStartNotAllowedException`; inner catch falls back to `startService()` (also not allowed in background) → returns directly. Result: after service is reclaimed by system, notification bar/lock screen/headset keys permanently disappear, with no prompt or retry.
- Recommendation: Show "background playback may be interrupted" prompt on web side; or use MediaSession + onStartCommand self-retry.

### R-13 [medium] /ripple-token.js trusts only Sec-Fetch-Site: curl with that header gets token, SECURITY.md promise does not hold

- Location: `server.js:189-199`, `:696-708`
- Cause: `if (site) return site === 'same-origin';` — this header is freely written by client. Any program that can execute on same machine (script, other App, ADB) can add `-H 'Sec-Fetch-Site: same-origin'` and get token, then call `/ncm/*` with user's login state. In real browsers, cross-site requests automatically get cross-site, so "web page theft" layer is blocked by browser; but SECURITY.md:35 saying "cross-site, headless requests are all 403" does not hold; this layer has degraded from "cryptography" to "courtesy".
- Reproduction (already tested):

    curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/ripple-token.js
    # → 403
    curl -s -w ' %{http_code}\n' -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8080/ripple-token.js
    # → 200 window.RIPPLE_TOKEN="…"

- Recommendation: Change token to one-time nonce delivered with page + short TTL; or explicitly change docs to "only prevents browser cross-site".

### R-14 [medium] .ripple-cookie non-atomic write + swallows all exceptions → crash/disk-full corrupts login state silently

- Location: `server.js:266-268`
- Cause: `fs.writeFileSync(COOKIE_FILE, cookieJar)` truncates and rewrites in place; if process is killed mid-write/disk full, half file remains; `catch (e) {}` has no log at all. Next startup reads half cookie → "mysteriously logged out", no clue.
- Recommendation: Write temp file + `fs.renameSync` atomic replace; warn on failure.

### R-15 [medium] httpGet does not re-validate host after redirects, and read has no limit (web page does not use this API at all)

- Location: `HttpBridge.java:127-133/140-187`
- Cause: `allowedHost()` only validates **initial** URL; line 145 `setInstanceFollowRedirects(true)`, after 302 no more validation → if any open redirect exists on 163 domain, page can direct requests to intranet/arbitrary address. Also `while ((n = in.read(buf)) > 0)` has no limit; one large response can OOM. And grep `httpGetAsync` in `app/js/*.js` has zero hits — attack surface exposed to arbitrary page JS with no functionality using it.
- Recommendation: `followRedirects(false)` and re-validate host on each hop; add cumulative byte limit; if confirmed unused, delete these two bridge methods (and allowedHost).

### R-16 [medium] comments command concatenates id directly into URL path (Java side), conflicting with the goal of "raw channel removed"

- Location: `NeteaseClient.java:275-283`, `:69`
- Cause: The `default:` branch deliberately removed "web page can pass arbitrary /weapi/ path" raw channel and noted reason, but comments concatenates `p.optString("id")` directly into path: `post("v1/resource/comments/R_SO_4_" + id, ...)`, while `post()` is just string concatenation. Passing `id="1../../logout"` can hit arbitrary paths under `/weapi/`. Current id comes from API-returned song id (not external link input), so this is defense-in-depth; same file `song_detail` uses `Long.parseLong` validation, inconsistent strength (server.js comments already enforce `^\d+$\n `).
- Recommendation: Add `^\d+$\n ` to comments too, or assert in `post()` that path only contains `[a-z0-9/_-]`.

### R-17 [low] Login WebView off-site interception uses `url.contains("music.163.com")`, bypassable via query string

- Location: `MainActivity.java:730`
- Cause: `https://evil.example/?music.163.com` passes contains → login layer can jump to arbitrary site (login layer has no address bar/back button, user gets stuck, also phishing surface).
- Recommendation: Use `Uri.parse(url).getHost()` suffix check (same as allowedHost).

### R-18 [low] CrashLog.record reads StringBuilder outside lock; concurrent step() may throw and lose the most-needed log

- Location: `CrashLog.java:116-136`
- Cause: `pw.println(TRACE.toString())` is outside `synchronized (LOCK)`, while `step()` appends inside lock. StringBuilder concurrent toString/append is not thread-safe (count concurrently increased may cause StringIndexOutOfBoundsException); exception swallowed by `installQuietly`.
- Recommendation: Move toString inside lock, or use StringBuffer/snapshot.

### R-19 [low] server.js createReadStream has no error listener: response hangs on stat→open race

- Location: `server.js:575`
- Cause: After `fs.stat` succeeds, file is deleted/permissions change; `createReadStream`'s 'error' has no listener (pipe does not forward error) → uncaughtException triggered and swallowed by global handler (does not exit, but response hangs until timeout).
- Recommendation: `stream.on('error', () => res.destroy())`.

### R-20 [low] /ncm request body limit measured in UTF-16 length, actual bytes up to 3x

- Location: `server.js:652-661`
- Explanation: After `req.setEncoding('utf8')`, `body.length` is code units; Chinese 1 char 3 bytes, emoji 4 bytes; 256KB limit can actually consume about 700KB memory.
- Recommendation: Accumulate by bytes (`Buffer.byteLength(chunk)`).

### R-21 [low] `usesCleartextTraffic="true"` enables cleartext app-wide, contradicting WebView NEVER_ALLOW declaration

- Location: `AndroidManifest.xml:32`, corresponding `MainActivity.java:325-326` comment
- Explanation: Java side tightened WebView with `MIXED_CONTENT_NEVER_ALLOW`, but manifest opens cleartext at application level, allowing NeteaseClient / HttpBridge / cover download to use http (these code paths actually all use https). SECURITY.md lists it as a "known limitation", but there is no network config to limit scope.
- Recommendation: Add `networkSecurityConfig` to allow cleartext only for explicit private domains, or turn it off.

### R-22 [low] Three permissions declared but never used

- Location: `AndroidManifest.xml:6` (ACCESS_NETWORK_STATE), `:8` (WAKE_LOCK), `:12-13` (WRITE_EXTERNAL_STORAGE maxSdk 28)
- Explanation: Full Java source grep for `ConnectivityManager`/`PowerManager` has zero hits; `WRITE_EXTERNAL_STORAGE` only meaningful for API<29, and those two branches write to `getExternalFilesDir()` (no permission needed). Side effect: install page permission text inconsistent with actual capability (WAKE_LOCK especially makes users think it needs to stay awake).
- Recommendation: Delete or add real usage.

### R-23 [low] Gradle build path has no signingConfigs → different signature from build-apk.sh, overwrite install fails

- Location: `android/app/build.gradle:17-25`
- Explanation: `./gradlew assembleDebug` uses random `~/.android/debug.keystore` signature, different from repo's checked-in `android/debug.keystore` → overwrite install gives `INSTALL_FAILED_UPDATE_INCOMPATIBLE`.
- Recommendation: Point gradle explicitly to `file('../debug.keystore')`, or delete gradle (see V-04).

### R-24 [low] Gradle path bypasses build-apk.sh version number / SW cache synchronization

- Location: `android/app/build.gradle:37-47`, `android/build-apk.sh:101-111`
- Explanation: `./gradlew assembleDebug` produces "old versionCode hardcoded in gradle + old version.js + old SW CACHE name". CHANGELOG lists "SW cache version decoupled from code version → entire app frozen on old version" as a fixed blocker; this path can recur at any time. `syncWebAssets` also has no inputs/outputs, incremental build skips it.
- Recommendation: Extract version sync into standalone script and make gradle preBuild depend on it; or always use build-apk.sh.

### R-25 [low] MIME table lacks woff2/woff/ttf/gif/webp, but static assets cached for 1 day

- Location: `server.js:484-497` (MIME), `:513-514` (ASSET_EXT includes these extensions)
- Explanation: Actually tested `.woff2` returns `application/octet-stream`; gif/webp same, non-standard behavior in some scenarios.
- Recommendation: Complete MIME table.

### R-26 [low] ALLOWED_HOSTS snapshots NIC IP at startup: changing network / using hostname / reverse proxy → whole site 421

- Location: `server.js:133-152/735`
- Explanation: After phone switches Wi-Fi or IP changes, accessing via new address is blocked by Host allowlist (421, even static files not served), only restarting service fixes it; hostname/domain access same. README encourages "phone on same Wi-Fi access http://<your IP>:8080", exactly hitting this pit.
- Recommendation: Query NIC in real time, or make 421 response a "currently allowed Host list + how to handle".

### R-27 [low] build-apk.sh silently falls back to 14 / 1.3.5 when version parsing fails

- Location: `android/build-apk.sh:40-44`
- Explanation: If version.json is syntactically broken/corrupted, produces a package with versionCode far lower than installed version (1.3.5 is old internal iteration number), cannot install or downgrade fails, script reports no error.
- Recommendation: `exit 1` directly on parse failure.

### R-28 [low] build-apk.sh uses one-line sed to inject package into manifest; silently fails if format changes

- Location: `android/build-apk.sh:124-131`
- Explanation: `sed` depends on `<manifest xmlns:android="...">` being byte-for-byte identical. Add one attribute to `<manifest>` and replacement silently does nothing, aapt2 link reports "manifest missing package". Script has no "did it match" assertion.
- Reproduction (current version matches): `sed 's|<manifest xmlns:android="http://schemas.android.com/apk/res/android">|<manifest ... package="com.ripple.app">|' manifest | grep package`.
- Recommendation: Use `aapt2 link --rename-manifest-package`, or structured insertion in script with assertion.

### R-29 [low] debug keystore checked in + public password: anyone can sign same-package APK for overwrite install

- Location: `android/debug.keystore`, `.gitignore:2-6` (intentionally kept), `SECURITY.md:48`
- Explanation: This is a tradeoff already documented (ensures stable signature, supports overwrite upgrade), but risk must be clear: anyone with repo can sign a same-package APK for users to "upgrade" (original UPDATE_INCOMPATIBLE protection bypassed).
- Recommendation: Installation instructions should say "install only from this repo's Releases", or use self-held release keystore + CI secret.

### R-30 [low] .ripple-cookie / .ripple-token are actually 0660 in working directory (tested), service only warns, does not block

- Location: `server.js:110-120`, tested `stat -c '%a'`
- Explanation: README honestly says "chmod is a no-op on fuseblk". But service still listens on 0.0.0.0 and stores cleartext token/login state on shared storage (current workspace `.ripple-cookie` only has `NMTID`, not logged in; once logged in browser mode, MUSIC_U is cleartext 660).
- Recommendation: Change default data directory to app-private directory, or support `--data-dir` in server.js, and upgrade warning to explicit first-start confirmation.
---

## 3. User Experience Impact

### U-01 [high] Core visual selling point (liquid glass) permanently off on most phones

Same as R-01. CHANGELOG uses a whole section on "refraction/reflection/dynamic response", but the threshold leaves most devices at `perf-low` (no backdrop-filter, solid panels), and settings page shows "Auto · Degraded"; users think their phone is incapable.

### U-02 [high] After exit, notification bar leaves "now playing" that cannot be swiped away and whose buttons do not respond

Same as E-06. This is the item most likely to make users think "this App has a bug".

### U-03 [high] One ♥ click makes the entire search result block disappear

Same as E-02. User perspective: "I liked a song and everything disappeared; I have to search again."

### U-04 [high] While dragging progress bar, knob bounces back every second

Same as E-03. User perspective: "The progress bar won't stick; I can't drag it."

### U-05 [high] After adding from link and restarting, entire local library disappears

Same as E-07. User perspective: "I added one song, and all my original songs disappeared."

### U-06 [high] Accessibility: core lists/settings rows are all divs, keyboard/screen reader completely unusable

- Location: `app/js/app.js:565-603` (rowHTML/gridHTML/plRowHTML/carouselHTML all produce divs), `app/js/app.js:3471-3514` (all rely on document click delegation), `app/index.html:193/197/201` (span.more in sec-head)
- Explanation: Song rows, grid cards, playlist cards, playlist rows, "All/More/History" entries, and 16 settings function rows (`#rowImport`, `#rowReset`, `#rowLog`…) have no tabindex, no `role="button"`, no keyboard activation. Full grep for `tabindex`/`role=` in app.js has **0 hits**. "Play a song with keyboard or screen reader" is structurally impossible.
- Reproduction: Tab through once; only top bar 3 buttons, tabbar 4 links, sliders, and switches can receive focus.
- Recommendation: Change rows/cards to `<button>` or add `tabindex="0"` + `role="button"` + Enter/Space handling; settings rows likewise (highest-frequency actionable items, biggest benefit).

### U-07 [high] Custom dialogs have no dialog semantics, do not take focus, cannot be closed by Back/Esc, and can exit the App

- Location: `app/js/app.js:5205-5235` (modal), `app/js/app.js:2720-2753` (__rippleBack), `app/js/app.js:3991-3997`
- Explanation: `modal()` just inserts `.modal-wrap` into body: no `role="dialog"`, no `aria-modal`, does not move focus into dialog, no focus trap, Esc does not close. Android Back goes through `__rippleBack()`, which only recognizes `.np-sheet.on` and player page, **does not recognize `.modal-wrap`** at all: when confirm dialog is open, pressing Back → toast "press back again to exit" → press again → **App exits, dialog action silently discarded** (`await confirmDialog()` never resolves). Esc same (instead closes NP).
- Reproduction: Settings → "Clear playback history" → confirm dialog appears → press Back twice → App exits, dialog still on screen.
- Recommendation: `modal()` maintains a "modal stack"; `__rippleBack` checks and calls `close(null)` first; add `role="dialog" aria-modal="true"` + focus transfer + Esc listener.

### U-08 [medium] Automatic quality degradation gives no prompt, and the entry name in the text does not match

- Location: `app/js/perf.js:103-107`, `app/js/app.js:5552-5554`
- Explanation: perf.js tries to notify user via `window.RippleApp.toast(...)`, but app.js only exports `App.play` and `App.go`; `toast` is an IIFE-internal function → `typeof g.RippleApp.toast === 'function'` is always false. On low-end devices the visuals **suddenly become ugly** with no explanation; text says "Mine → Performance mode", but settings page actually calls it "Graphics performance".
- Recommendation: Export `App.toast = toast`; align text with settings page.

### U-09 [medium] 10 pure icon buttons have no accessible names

- Location: `app/index.html:244/269/555/556/575/577/597/624/625/626`
- Explanation: These buttons contain only an svg/use, no text, no title, no aria-label: search clear, playlist back, dock play/next, player collapse/more/favorite/previous/play/next. Screen readers uniformly say "button". Top bar's three buttons have title, so this is omission not tradeoff.
- Recommendation: Add `aria-label`.

### U-10 [medium] Light theme secondary text contrast only 2.38:1, yet used for 9-10.5px small text and bottom navigation

- Location: `app/css/base.css:111-112` (`--text3`/`--lyric-dim`), usage `app/css/layouts.css:33-35` (tabbar 9px), `app/css/base.css:911` (settings row subtitle 10px)
- Explanation (WCAG calculated by sRGB→linear→relative luminance): Light `--text3`(23,19,27,.38) over `#F1EEEA` = **2.38:1**; over panel = 2.41:1; `--lyric-dim`(.55) = **3.88:1** (body lyrics need 4.5:1); `.about-note` (times opacity .8) = light 2.73 / dark 2.43. Dark `--text3` = 3.21:1. Even "large text 3:1" not met.
- Recommendation: Raise light `--text3` to ≈ .52 (about 3.5:1), dark to .5; 9px tabbar text should use `--text2`.

### U-11 [medium] Collapsed player page and six sheets remain focusable; off-screen controls stay in Tab order

- Location: `app/css/base.css:346-357`, `app/css/base.css:611-642`, `app/js/app.js:2778/2785`
- Explanation: Collapsed state has neither `visibility:hidden`, nor `display:none`, nor `inert`; player page's 9 buttons, comment input and send button, queue panel are all off-screen but **still Tab-focusable**; `#np` internal `aria-hidden="true"` + focusable is a combination forbidden by ARIA spec. `#cmtSheet/#eqSheet/#pickSheet/#sbSheet/#npOptSheet/#npQueueSheet` do not even have aria-hidden.
- Recommendation: Add `inert` or `visibility:hidden` when collapsed; add inert to main content when sheet open.

### U-12 [medium] Switches are empty labels (not focusable, no role/aria-checked), 6 sliders have no accessible names

- Location: `app/index.html:320-324/328/338/388/414/419/450/455`, `app/css/base.css:919-924`
- Explanation: `<label class="sw on" data-set="dynamicColor"></label>` — empty label, no for, no `role="switch"`, no `aria-checked`, not focusable; click and state rely entirely on JS class changes. Screen reader neither knows what switch this is nor gets on/off state. 6 ranges also have no aria-label; screen reader only says "slider 26".
- Recommendation: Change to `<button role="switch" aria-checked>`, or add role/tabindex/aria-checked/keyboard; add aria-label to ranges.

### U-13 [medium] Touch targets smaller than 44px; H-24's 44px hit-area list contradicts its own comment

- Location: `app/css/base.css:270-274` (.chip 26px), `:919` (.sw 44×26), `app/css/components.css:14-15` (`#searchClear` 26×26), `app/css/base.css:267` (.sec-head .more ≈15px high), `app/css/base.css:1076-1090`
- Explanation: Library/search scope chip height 26, switch height 26, search clear 26, "All/More/History" about 40×15, `.gcard .pl` 28px, `.c-card .c-play` 34px. More specific bug: H-24 lists `.gcard .pl`, `.c-card .c-play` in the "needs 44px hit area" list and gives `position:relative`, but the following `::after` rule **does not include them** — hit area not effective, the two smallest click targets remain 28/34px.
- Recommendation: Add these two selectors to `::after` rule; add padding or pseudo-element hit area to chip and switch.

### U-14 [medium] Complete lyrics "current line enlarged" suppressed by inline font-size

- Location: `app/css/base.css:894-898` (`.lyric .ln.on{font-size:16px}`), `app/js/app.js:1729-1732` (each line writes inline font-size)
- Explanation: Inline priority higher → current line font size always equals slider value, `.on` only has bold and color left; in long lyrics, "which line is being sung" only differs by color.
- Reproduction: Open lyrics on player page → current highlighted line font size same as adjacent lines (should be larger).
- Recommendation: Change inline to `--ln-size` variable, `.on` uses `calc(var(--lyric-size) * 1.12)`.

### U-15 [medium] Player-page progress bar still uses width/left (layout every 100ms), contradicting H-17 conclusion

- Location: `app/js/app.js:1612-1618`, `app/css/base.css:555-558`
- Explanation: H-17 explicitly says "transitioning width triggers layout… switch to scaleX pure compositing layer", dock did it; but the more prominent player-page progress bar still uses `#npFill.style.width` + `#npKnob.style.left`, every 100ms, right next to a full-screen backdrop-filter.
- Recommendation: Change `#npFill` to `transform:scaleX()`, `#npKnob` to `translateX`.

### U-16 [medium] "Do not draw blur layer when no cover" degradation rule never hits

- Location: `app/css/base.css:367-368` (`.np-bg:not([style*="url"]){opacity:0}`), `app/js/app.js:425-429`
- Explanation: `coverOf()` always returns a URL (when no cover, it's a data: SVG from `hashCover()`), renderNP always writes it to background-image → selector never matches → every song without cover still gets full-screen `blur(44px)`.
- Recommendation: Use a class (e.g. `body.no-cover .np-bg{opacity:0}`), toggled by renderNP based on `t.cover`.

### U-17 [medium] "Reduce motion" preference treated as "insufficient performance", directly lowers whole visual quality

- Location: `app/index.html:61`, `app/js/perf.js:45`, `app/css/responsive.css:456-463`
- Explanation: `prefers-reduced-motion` semantically means "do not animate"; here it is treated as weak hardware signal and sets `perf-low`: turns off ambient light, noise, **all backdrop-filter**, replaces panels with solid colors. Result: a flagship phone with system "Remove animations" enabled makes Ripple lose glass texture and look power-saving.
- Recommendation: Remove reduced-motion from `guessLow`, keep only "disable animations/transitions" in responsive.css.

### U-18 [medium] Download directory accumulates `Ripple-crash-*.txt` (users cannot see reason)

Same as R-04.

### U-19 [medium] Status-bar lyrics blank after turning off then on

Same as E-12.

### U-20 [medium] Frame rate measurement misjudged when offline/backgrounded, permanently degrades quality

- Location: `app/js/perf.js:85-111`
- Explanation: Measurement starts 2.5s after load and runs 3s; if user switches away/locks screen during this time (very common), rAF pauses, when returning to foreground `ts-start` already far exceeds 3s but frames are few, fps computed as single digits; code only checks `document.hidden` at **end** (now visible), so writes `ripple.perf.auto='1'` permanent degradation and shows toast. Reverse case (still hidden at completion) discards measurement and never retests.
- Reproduction: Clear `ripple.perf.auto` → cold start → switch to another App/lock screen for 5s within 2 seconds → observe toast and `html.perf-low`.
- Recommendation: During measurement, accumulate "visible frames" per frame using `document.visibilityState`, or abandon and restart measurement when hidden detected.

### U-21 [low] "Animation speed" has no effect on lyric expand/cover yield animations

- Location: `app/js/app.js:383-386`, `app/js/animtune.js:92-108`, `app/index.html:730-731`
- Explanation: applyVars first computes `--dur-ani = min(0.3, 0.3/k)` according to user setting, then `RippleAnimTune.override(r)` **overwrites** `--dur-ani` and `--ease-inout` with `state.base/speed` (default 0.3/1). animtune.js loads unconditionally → overrides on every startup.
- Reproduction: Set "Animation speed" 1.6× → click lyrics to expand on player page → still about 0.3s.
- Recommendation: animtune should override only when user actually tuned parameters; otherwise delete (see U-23).

### U-22 [low] Format/VIP badges in list permanently `display:none`; "lossless" filter has no visual feedback

- Location: `app/css/base.css:337-343`, `app/js/app.js:565-577`, `app/index.html:213`
- Explanation: CSS carefully defines colors for `.r-fmt.hi/.vip`, but base rule is `display:none`, and no rule in whole project re-shows it (including tablet breakpoints). Rows filtered by "Lossless/local/online" look the same; VIP tracks not visible either.
- Recommendation: Show based on breakpoint or filter state; otherwise delete dead styles and dead DOM.

### U-23 [low] Development animation tuner shipped in production build; long-press "About" opens full-screen dev panel

- Location: `app/index.html:730-731`, `app/js/animtune.js:318-330`, `app/sw.js:6` (even SW pre-caches it)
- Explanation: File header itself says "temporary tool… after tuning delete this line and js/animtune.js", but it is still in page and still in SW pre-cache list. Long-press last row "Ripple" in settings for 700ms covers a z-index:300 full-screen panel; ordinary users think App is broken.
- Reproduction: Long-press last row in settings for about 0.7s.
- Recommendation: Delete, or load only when `#animtune`.

### U-24 [low] Bottom capsule toast has no live region

- Location: `app/index.html:714` vs `:716`
- Explanation: Top `#toasts` has `role="status" aria-live="polite"`, bottom `#toastsBottom` does not; yet "press back again to exit", "roam enable failed" and other operation confirmations go through bottom.
- Recommendation: Add same role/aria-live.

### U-25 [low] Space key globally hijacked as play/pause; pressing Space on focused button does not activate button

- Location: `app/js/app.js:3991-3997`
- Explanation: `if (e.code === 'Space') { e.preventDefault(); Player.toggle(); }`; preceding check only looks at `INPUT` (misses TEXTAREA/contenteditable). Keyboard users Tab to a button and press Space, playback toggles, button activation swallowed.
- Recommendation: Only take effect when body focused, and add TEXTAREA, contenteditable to exclusion list.

### U-26 [low] manifest locks portrait; responsive.css whole landscape layout becomes dead code in PWA form

- Location: `app/manifest.webmanifest:9` (`"orientation": "portrait"`), `app/css/responsive.css:265-403`
- Recommendation: Remove orientation, or redesign together with tablet breakpoints.

### U-27 [low] "Download" in browser hands file to system browser; never found in library

- Location: `app/js/app.js:3047-3086`
- Explanation: Text already honestly says "due to NetEase Cloud CDN restrictions, file will not be saved to Ripple library"; not deceptive, but users click "Download" and find nothing in "Library → Downloads" filter, still a high-frequency confusion point.
- Recommendation: Rename entry to "Open in browser", or make it "Copy direct link".

### U-28 [low] Notification small icon uses system `android.R.drawable.ic_media_play`

- Location: `PlaybackService.java:407`, `HttpBridge.java:217`
- Explanation: System built-in icon may be tinted white block or display abnormally on some ROMs (notification small icon requires monochrome alpha image). Project already has style reference in `res/drawable/ic_heart.xml`.
- Recommendation: Add a custom 24dp monochrome icon.

---

## 4. Where Current Version and Documentation Differ

> The version mechanism itself is healthy: `version.json`(1.1.0/110) → build.gradle / CrashLog.java / RippleApp.java / app/js/version.js / app/sw.js **all five copies consistent**, CI also verifies (I replicated build-apk.sh's four sed operations, all matched and idempotent). Problems are all in **documentation descriptions**.

### V-01 [medium] All 7 screenshots in README are 404 (`docs/` directory does not exist)

- Location: `README.md:16,20,24,26` → `docs/screenshots/{home,player,lyrics,options,eq,sblyric,notification}.png`
- Reproduction: `ls docs` → No such file or directory; GitHub homepage shows broken images.
- Recommendation: Add images, or delete these lines and change to "screenshots see Releases".

### V-02 [medium] README references non-existent `BUILD-ANDROID.md` in two places, and "8 classes" is actually 10

- Location: `README.md:107`, `README.md:125`
- Explanation: Real content is in `CONTRIBUTING.md:43-46` (aapt2/d8 ARM pitfalls). Java files actually 10 (extra Weapi, StrictModes).
- Recommendation: Link to CONTRIBUTING or add file; change class count to 10.

### V-03 [medium] README "0.67 MB" is actually uncompressed `app/` directory size; APK actual 466 KiB

- Location: `README.md:7`
- Actual test: `app/` directory 676,799 B ≈ 0.65 MiB; `android/build-manual/Ripple-1.1.0-debug.apk` = **477,396 B ≈ 466 KiB**.
- Recommendation: Write actual APK size, or change to "about 0.5 MB".

### V-04 [medium] "No Gradle dependency" contradicts actual repository contents

- Location: `README.md:7`, `CONTRIBUTING.md:3` vs `android/build.gradle` (AGP 8.4.2) / `settings.gradle` / `gradle.properties` / `app/build.gradle`
- Explanation: Real situation is "**build process** does not depend on Gradle (build-apk.sh only uses aapt2/javac/d8)", but repository keeps optional Gradle config; and `build-apk.sh:6` says "if Gradle installed, ./gradlew same", but repo has no wrapper. Three statements contradict each other, and Gradle path bypasses version sync (R-24) and signing (R-23).
- Recommendation: Unify wording; either delete gradle files, or make it "one of the only build entry points" and complete sync/signing.

### V-05 [medium] CONTRIBUTING teaches manual SW cache name change; method does not match script implementation

- Location: `CONTRIBUTING.md:92-96` ("CACHE = 'ripple-vNN' → increment NN"), `CONTRIBUTING.md:39-41` (sync list misses sw.js)
- Actual: `app/sw.js:1` is `const CACHE = 'ripple-110'` (**no v prefix**), and is rewritten by `build-apk.sh:111` according to versionCode. Manual change to `ripple-v110` will be overwritten next build.
- Recommendation: Change docs to "SW cache name is automatically synchronized by script; do not edit manually".

### V-06 [medium] CHANGELOG internal iteration numbers self-contradictory

- Location: `CHANGELOG.md:8` (1.0.0 "includes 1.0.0 / 1.1.x / 1.2.x / **1.3.x**"), `:9` (1.1.0 "includes **1.2.16 ~ 1.2.30**"), `:114` ("internal iterations 1.0.0 ~ **1.3.5**")
- Explanation: 1.0.0 claims to include up to 1.3.5, while 1.1.0 only up to 1.2.30 — 1.0.0 instead "covers later iterations". Readers cannot judge content attribution.
- Recommendation: Write explicit boundaries (e.g. "1.0.0 = internal 1.0.0~1.1.15; 1.1.0 = internal 1.2.16~1.2.30").

### V-07 [medium] SECURITY.md claims cookie/token permissions 0600, conflicting with actual test/README

- Location: `SECURITY.md:7-8`, `:51` vs `README.md:136-146`
- Actual test: `stat -c '%a' .ripple-cookie .ripple-token` → `660 660`.
- Recommendation: Add to SECURITY.md "no effect on /sdcard and similar mounts, see README", avoid false sense of security.

### V-08 [medium] MainActivity class comment claims v1.1.1, actual 1.1.0

- Location: `MainActivity.java:34`, alignment items `version.json:3-4`, `build.gradle:13-14`, `CrashLog.java:122`, `RippleApp.java:25`
- Explanation: Users see 1.1.0 in "About" and crash reports; only code readers think 1.1.1 (file also has historical 1.2.2 comments).
- Recommendation: Delete hardcoded version comment, or inject by build.

### V-09 [low] SECURITY.md "cross-site, headless requests are all 403" does not hold

- Location: `SECURITY.md:35` vs actual test R-13.
- Recommendation: Change to "browser-initiated cross-site requests are rejected; other programs on same machine can still access (see storage permission notes)".

### V-10 [low] CI version consistency check uses substring grep, and does not verify sw.js

- Location: `.github/workflows/build.yml:88-96`
- Explanation: `grep -q "versionCode $VC"` where "versionCode 11" matches "versionCode 110"; `sw.js` `CACHE` not verified at all (and this is exactly the defense line for a historical blocker-level failure).
- Recommendation: Use `grep -Eq "versionCode[[:space:]]+$VC([^0-9]|$)"`, and add sw.js check.

### V-11 [low] CI release step fails when CHANGELOG lacks section for current version

- Location: `.github/workflows/build.yml:184-200` (only if branch writes `/tmp/notes.md`), `:224-228` (`cat "$OUT"`), `:247` (`--notes-file /tmp/notes.md`)
- Explanation: Else branch only echoes "use placeholder notes", **does not create file**; subsequent `cat "$OUT"` fails under `bash -e` (actual test `cat: No such file or directory`, exit code 1). If next version forgets CHANGELOG, release job fails.
- Recommendation: In else branch `echo "…" > "$OUT"`.

### V-12 [low] Comments and implementation contradict each other (will mislead next change)

- `app/css/base.css:57-58`: comment "expand/collapse animation duration: base .7s", actual `--dur-ani:.3s`
- `app/js/app.js:2602-2605` vs `2636-2640`: "cover side length follows only width, never reads container height" coexists with `size = min(availW, wrapRoom)`
- `app/js/animtune.js:20` says curve is approximation of `cubic-bezier(.85,.53,.31,.02)`, `app/css/base.css:55` says polyline sampled from `y=-20/x`
- `app/js/perf.js:105` text "Mine → Performance mode", settings page actually calls it "Graphics performance"
- `app/js/animtune.js:313` exported parameter writes `--ease-ani`, actual consumed one is `--ease-inout` (`base.css:56`); copied curve never takes effect
- Recommendation: Unify comments with code; "fake comments" are more dangerous than no comments.

---

## 5. Code Quality

### Q-01 [medium] Two identical copies of frontend exist under `app/` and `android/app/src/main/assets/www/` (about 4.7MB each), synchronized by two different paths

- Location: `.gitignore:4`, `android/app/build.gradle:39-47` (Gradle Copy), `android/build-apk.sh:117-119` (`cp -r`)
- Explanation: `diff -r app android/app/src/main/assets/www` → completely identical. But this is one artifact maintained by two synchronizers (Copy does not clean, cp does clean): deleted/renamed files remain under Gradle path; if you forget to rebuild after code change, "why didn't my change take effect".
- Recommendation: Generate `assets/www` only at build time, or `doFirst { delete ... }` in Gradle.

### Q-02 [medium] app.js 5556 lines / base.css 1355-line giant single files, core pure logic has zero tests

- Explanation: LRC parsing and bilingual merging (`lrc.js`, 97 lines of pure functions), URL TTL judgment, deduplicated merging, `fmtTime/esc/safeCoverUrl`, `rgb2hsl/hsl2rgb`, search session state machine can all be unit-tested directly with node, but repository has no test files (`find -name '*test*'` empty), CI only runs `node --check`.
- Recommendation: First add 20 cases for lrc.js parse/merge and dedup logic (these two functions have many historical bug comments, highest regression risk), add to CI.

### Q-03 [medium] 18 instances of `catch (e) {}` silently swallowing exceptions

- Location: 18 in `app/js/app.js` (grep count), plus several `catch (e) { /* ignore */ }` variants
- Explanation: Project convention "always try/catch system calls" is correct (custom ROMs throw weird exceptions), but "swallow and leave no trace" makes troubleshooting impossible. `Log.err` already exists but is not used.
- Recommendation: At least log one entry where swallowing (mind R-03 write amplification, pair with throttling).

### Q-04 [medium] No Java/resource-level gate at all

- Location: `.github/workflows/build.yml:30-37` (check only runs node --check), `:103-107` (APK build only on workflow_dispatch)
- Explanation: At push/PR stage, compile errors, manifest errors, missing resources in `android/app/src/main/java/**` are not discovered; and local machine also has no JDK/SDK for local verification (this review also could not compile). Changing Java equals flying blind.
- Recommendation: Add a "compile only, no publish" job for PR, or at least `javac -classpath android.jar`.

### Q-05 [low] sw.js install uses `cache.addAll`: any resource 404 fails whole install; `SKIP_WAITING` message channel never used

- Location: `app/sw.js:10-18`, `app/js/app.js:5544-5550`
- Explanation: addAll is "all or nothing"; any css/js/icon rename or missing in SHELL makes SW fail to install (skipWaiting also not executed), and App only silently swallows in `register().catch(()=>{})` → offline shell entirely broken with no one knowing. Also message branch's `SKIP_WAITING` requires page postMessage, but app.js has no postMessage at all, dead path (install already unconditionally skipWaiting).
- Recommendation: `cache.add` one by one + aggregate failures; either delete message branch, or actually postMessage in "new version available" prompt.

### Q-06 [low] Three media notification channels with overlapping names/purposes

- Location: `HttpBridge.java:32-33` (`ripple_playback` "Playback and alerts", `ripple_alert` "Alerts (with sound)"), `PlaybackService.java:42` (`ripple_now_playing` "Now playing")
- Explanation: Users see three entries in system notification settings; `ripple_playback` and `ripple_now_playing` have highly overlapping name/purpose (former only used for alert notification but named playback).
- Recommendation: Converge to "playback controls / alert sounds" two categories.

### Q-07 [low] MediaStore disk-write logic copied in both CrashLog / LogBridge (about 40 lines each)

- Location: `CrashLog.java:159-218`, `LogBridge.java:84-152`
- Explanation: Two blocks almost line-by-line duplicated (differ only in filename and overwrite flag); change one and forget the other causes behavior divergence.
- Recommendation: Extract `PublicFile.write(ctx, name, data, overwrite)`.

### Q-08 [low] Dead code and dead style list

- JS/Java: `DEMO` empty array (`store.js:66`), `exitApp/httpGetAsync/platform` three bridge methods (zero frontend calls), `prof()` (E-33)
- CSS: `.brand/.tbspacer/.navtabs/.titleblock/.acct.signed/.login-tip/.np-artisticon/.cmt-wrap/.no-anim/.np-full` etc. about 10 classes appear in neither HTML/JS
- CSS variables: `--anim` (only written, never read), `--lg-blur`/`--lg-refract` (only declared), `--glass-blur-soft` (only declared), `--np-meta-exit` (only read, never written, equivalent to hardcoded 6px)
- HTML ids: `#dockMeta`, `#rowPerf`, `#rowSbLyric`, `#rowSleep`, `#plHead` never referenced in JS
- Recommendation: Clean once (especially bridge methods; keeping them needlessly expands `@JavascriptInterface` attack surface).

### Q-09 [low] log.err does not obey MAX limit, nor "do not print console in APK" policy

- Location: `app/js/log.js:29-33/53-68`
- Explanation: add() pushes one line then shifts once; err() pushes two lines per call (message + stack) and does not truncate, repeated errors slowly exceed MAX; meanwhile err unconditionally console.error at end, opposite to add()'s "if APK has native log, do not print console".
- Recommendation: err should also go through same trim; console only when no native bridge.

### Q-10 [low] .np-inner grid declaration duplicated twice in responsive.css

- Location: `app/css/responsive.css:321-335` and `:342-351` (completely equivalent within same @media block), former always overwritten.
- Recommendation: Delete one.

### Q-11 [low] First-screen inline script and perf.js are two identical `guessLow` copies, kept consistent only by comments

- Location: `app/index.html:57-73`, `app/js/perf.js:26-48`
- Explanation: Inlining is necessary for "coarse judgment before first screen", duplication itself understandable; but the two already have subtle differences (position of reduced-motion), future threshold changes easily only one place.
- Recommendation: Centralize threshold in one place with cross-reference comments, or inject a tiny inline snippet at build.

### Q-12 [low] Large number of "review X.Y fixed" comments, some outdated

- Explanation: Such comments were valuable at fix time, but many now contradict implementation (E-13/E-15/E-31/E-32, V-12), making later readers mistakenly think already fixed.
- Recommendation: Change to "why this way", remove review numbers and "fixed" wording, move history into CHANGELOG.

### Q-13 [low] Missing linter / formatter configuration

- Explanation: Only `.editorconfig`; no eslint/prettier, CI only `node --check`. `app.js` already shows "two indentation styles in same file" and "line width 200+".
- Recommendation: Add minimal eslint (no-unused-vars / no-empty / no-undef) to CI.

---

## 6. Other (Platform / Build / CI / Security Baseline)

### O-01 [medium] CI artifact uploads unsigned intermediate products together

- Location: `.github/workflows/build.yml:158-164` (`path: android/build-manual/*.apk`)
- Explanation: `build-manual/` contains `base.apk` (unsigned, no dex), `aligned.apk`, `Ripple-<version>-debug.apk`. Wildcard uploads first two too; downloaders may install unsigned package.
- Recommendation: Upload only `Ripple-*.apk`.

### O-02 [low] Missing `enableOnBackInvokedCallback`: Android 13+ predictive back has no animation

- Location: `AndroidManifest.xml` (not declared), targetSdk 34
- Explanation: System-level "predictive back gesture" requires explicit enabling; now back key still uses old callback, gesture animation "flashes then exits" on some ROMs. Polishing item.
- Recommendation: Enable and migrate to `OnBackInvokedCallback`.

### O-03 [low] No CSP / trusted-domain allowlist: once XSS occurs on page, can directly call RippleNative

- Location: `app/index.html` (no CSP), `MainActivity.java:342` (`addJavascriptInterface`)
- Explanation: Project's `esc()` is good (I scanned all `innerHTML` templates; unescaped interpolations all go to `textContent` or static text), but lacks a defense-in-depth layer. Any injected script on `file://` page can comment/like as user, read/write logs, open login page (CookieManager may still have MUSIC_U).
- Recommendation: Add `<meta http-equiv="Content-Security-Policy" ...>`, or block non-allowlisted resources in `WebViewClient`.

### O-04 [low] No `onTrimMemory` / `onLowMemory` handling

- Explanation: WebView stays in background + large image cache; under memory pressure system kills it directly (triggering R-04 file accumulation). Can clear WebView cache, release `coverBmp` on `onTrimMemory(TRIM_MEMORY_RUNNING_LOW)`.
- Recommendation: At least release cover bitmap in service.

### O-05 [low] server.js port parsing accepts `0x50` / `8e3`

- Location: `server.js:26-32`
- Explanation: `Number('0x50')=80`, `Number('8e3')=8000`, not fully consistent with "must be integer 1-65535" text.
- Recommendation: Use `/^\d+$/.test(RAW_PORT)`.

### O-06 [low] server.js only handles `uncaughtException`, no `unhandledRejection`

- Location: `server.js:731-733`
- Explanation: Node ≥15 by default throws on unhandled Promise rejection (process exits). Currently `req.on('end', async …)` and `ncmPost` error paths are wrapped in try/catch or `.catch`; I found no reachable path, but this is a gap where "one branch missing await" silently kills service.
- Recommendation: Add `process.on('unhandledRejection', ...)` (log without exit, consistent with existing strategy).

### O-07 [info] Recommend also stating debug signature and install source in README "Installation" section

- Status: `SECURITY.md:48` and CI release notes already say it. Just reminder: R-29 (anyone can sign same-package APK) deserves a line in installation instructions too.

---

## 7. Reproduction and Verification Quick Reference (Copy-Paste Ready)

```bash
# 0) Start local server (browser mode), another terminal; Ctrl+C to stop
cd repo-root
node server.js 18080

# 1) R-13: token endpoint only trusts client-forgeable Sec-Fetch-Site
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18080/ripple-token.js
#   → 403
curl -s -w ' %{http_code}\n' -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:18080/ripple-token.js
#   → 200 window.RIPPLE_TOKEN="…"

# 2) E-34: GET can also trigger write commands (with token obtained above)
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Ripple-Token: <token>' \
  -H 'Sec-Fetch-Site: none' http://127.0.0.1:18080/ncm/logout
#   → 200 (actually logs out session)

# 3) E-18: comment_add parameter error reported as 502
curl -s -w ' %{http_code}\n' -X POST -H 'X-Ripple-Token: <token>' \
  -H 'Origin: http://127.0.0.1:18080' -H 'Content-Type: application/json' \
  -d '{"id":"1","content":""}' http://127.0.0.1:18080/ncm/comment_add
#   → {"code":502,…} 502

# 4) Other protections verified "correct" (avoid false positives)
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: evil.example.com' http://127.0.0.1:18080/   # 421
curl -s -o /dev/null -w '%{http_code}\n' --path-as-is http://127.0.0.1:18080/../server.js     # 403
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:18080/%zz'                          # 400
ET=$(curl -sI http://127.0.0.1:18080/index.html | grep -i etag | tr -d '\r' | cut -d' ' -f2)
curl -s -o /dev/null -w '%{http_code}\n' -H "If-None-Match: $ET" http://127.0.0.1:18080/index.html  # 304

# 5) All JS syntax (the CI step)
for f in app/js/*.js app/sw.js server.js; do node --check "$f" || echo "FAIL $f"; done

# 6) R-01: whether this machine is judged low-end (execute in page console)
#    document.documentElement.dataset.perf
#    screen.width*screen.height*devicePixelRatio**2   → if > 2000000 then low
```

**Frontend issue UI reproduction paths (no tools needed):**

| Item | Operation |
|---|---|
| E-07 | "Add from link" any http direct link → kill process and reopen → library blank (all original local songs gone) |
| E-01 | Search → scope "NetEase Cloud" → search "Jay Chou" → scroll to bottom/click "Load more" → new songs appear in "Playlist" block |
| E-02 | Search results → click ♥ on player page → return to search page → results gone |
| E-03 | Hold player-page progress bar still for 1-2 seconds → knob bounces back every second |
| E-04 | Play song → look at lower-left of bottom mini player → no 2px progress line |
| E-05 | Enable "List density" in settings → exit and re-enter → back to standard row spacing; same for "Show lyrics" |
| E-08 | Last stopped on an online song → click another song within 1-2 seconds after cold start → player pulled back to old song |
| E-12 | Turn on status-bar lyrics → off → immediately on again → overlay blank (recovers next line) |
| E-19 | After login success, immediately disconnect network/hang status → toast shows "login not completed" |
| E-36 | Open any playlist, wait for tracks to load → header still shows "Loading…" |
| U-07 | Settings → "Clear playback history" → press Back twice → App exits, dialog still there |
| U-14 | Expand lyrics on player page → current line font size same as adjacent lines |
| U-20 | Clear ripple.perf.auto → cold start → lock screen for 5 seconds within 2 seconds and return → toast "automatically reduced graphics effects" |
| U-21 | Set "Animation speed" 1.6× → click lyrics to expand on player page → still 0.3s |
| U-23 | Long-press last row "Ripple" in settings for about 0.7s → full-screen tuning panel |

---

## 8. Fix Recommendations (Batched)

**Batch 1 (within half a day, all deterministic bugs / one-line-level changes)**
E-04 (delete inline width), E-07 (do not write link records into files store + per-record try/catch in restoreLocal), E-01 (add id to single-song container), E-03 (seeking short-circuit), E-02 (renderAll does not touch search page), E-05 (supplement once in boot), E-13 (codeNum), E-18 (error code), E-34 (method restriction), E-36 (clear plLoading), V-01/V-02/V-03/V-08 (docs and comments), V-11 (CI notes create file).

**Batch 2 (1-2 days, involves state machine / thread boundaries)**
E-06 (stop service on exit), E-08 (restoreLast guard + applyPos closure), E-09 (crash handler idempotent + ApplicationContext), E-10 (rebuild on render-gone), E-11 (safeMode clear timing), E-12 (hide clears text), E-14 (logout order), E-19/E-20/E-21 (serial dependencies in login/home/song click), E-22 (playlist request sequence), E-26 (onabort), E-27 (persist when page hidden), R-03 (async logging), R-04 (crash file overwrite + prune), R-05 (thread pool), R-07 (settings type coercion), R-08/R-09 (single source of cookie + serial merge), R-10/R-11 (main-thread confinement).

**Batch 3 (visual / accessibility, larger workload but biggest benefit)**
R-01 (reset threshold + decouple reduced-motion), U-06/U-07/U-09/U-10/U-11/U-12/U-13/U-14 (overall accessibility overhaul), U-15 (progress bar scaleX), U-16 (class-based cover detection), U-21 (delete animtune first), U-22 (badge tradeoff), U-26 (orientation strategy).

**Batch 4 (engineering)**
Q-01 (single frontend source), Q-02 (lrc unit tests), Q-04 (PR compile gate), Q-08 (dead code cleanup), V-04 (Gradle keep/remove decision), R-13 (redesign token mechanism), O-03 (CSP).

---

## Appendix A: Parts **Verified as "No Problem"** in This Review (Avoid Re-Investigation / False Positives)

- **weapi encryption implementation correct**: Java `Base64` (including `i+2 < length` boundary and trailing 1/2 byte branches) compared against standard Base64 on 402 random-length datasets with **0 difference**; `rsaNoPadding` (left-pad 128 bytes + leading 0 handling) matches reference implementation 300/300; double-layer AES + RSA(reverse(secret)) pipeline decrypts back to original byte-for-byte in server order; constants (IV / preset key / 1024-bit modulus / 65537 / B62) completely consistent with server.js.
- **server.js main protections hold** (actually tested): Host forgery → 421; path traversal (`../`, `%2e%2e`, `%252e`) → 403/403/404 with no directory listing; malformed escapes → 400 without process crash; `/ncm` no token → 401, cross-origin → 403, >256KB → 413; rate-limit burst 100 times produces 429; invalid/occupied port → exit 1; ETag → 304; code-like resources `no-cache`.
- **Version mechanism healthy**: `version.json` → all five locations consistent; build-apk.sh's four `sed` operations all match and are idempotent under 999/9.9.9; `app/js/version.js` and `android/debug.keystore` are checked in; SW CACHE synchronized with versionCode (not "decoupled").
- **CI action versions actually exist**: checkout v7.0.1 / setup-node v7.1.0 / setup-java v6.3.0 / upload-artifact v7.0.2 (queried GitHub Releases API, not guessed).
- **XSS surface basically closed**: All 58 `innerHTML` templates in `app.js` have external data passed through `esc()` / `safeCover()`; I scripted out 8 unescaped interpolations and verified each lands in `textContent` or static text; cover URL has protocol allowlist; `cssUrl` filters quotes/parentheses/control chars.
- **WebView security baseline correct**: `setAllowUniversalAccessFromFileURLs(false)`, `setAllowFileAccessFromFileURLs(false)`, `setAllowContentAccess(false)`, `MIXED_CONTENT_NEVER_ALLOW`, remote debugging only in debug; login layer blocks external navigation; `allowBackup=false`.
- **Accessibility basics exist**: `viewport-fit=cover`, `lang="zh-CN"`, top `aria-live="polite"`, `:focus-visible` styles, CSS degradation for `prefers-reduced-motion`, `content-visibility`, `contain:paint`.
- **Core async protections for playback/search/lyrics in place**: `seq` invalidates stale resolves, `_inflight` deduplication, `srcFresh` 15-minute TTL, fade locks element, IndexedDB `onabort` fallback (dbPut), lyric re-fetch on playback restore, `URL_TTL` and `srcAt` written in pairs.
- **Browser actual run has no JS errors**: Loaded page through server.js, walked through 4 pages + opened player page; `window.onerror` / `unhandledrejection` / `console.error` had 0 entries throughout; injecting corrupted localStorage still starts normally (liked/history/onlineCache array fallback effective).
- **LRC parsing and bilingual merge correct**: Same-timestamp dedup (0.05s), original/translation 300ms nearest neighbor, line-number fallback when timelines inconsistent; three test groups consistent with comments; mixed `[mm:ss]`/`[mm:ss.x]`/`[mm:ss.xx]`/`[mm:ss.xxx]` parsed correctly.
- **DOM coverage correct**: All 184 ids referenced by app.js exist in index.html or are dynamically created by innerHTML; native bridge parameter counts (mediaState 7 / mediaProgress 3 / showLyricOverlay 10 / systemBars 3 / notify 2-3 / setLyricProgress 1 / updateLyricOverlay 1) match HttpBridge.java.

## Appendix B: Review Methods and Tools

1. **Static**: Read about 16k lines of source line by line; used scripts to check selectors and DOM, id usage points, five version copies, CSS variable writes/reads, dead class names, dead ids, bridge method call sites, `catch (e) {}` count, innerHTML interpolation escaping.
2. **Dynamic**: `node server.js 18080` + curl covering auth/traversal/malformed URL/rate limit/ETag/method restriction; headless browser actually loaded page and navigated, collecting `window.onerror`; GitHub Releases API checked action versions; WCAG contrast script calculation.
3. **Cross-check**: Four independent review directions (frontend JS core, HTML/CSS/accessibility, Android shell, server.js/docs/CI) mutually verified with main review; conclusions with conflicts (e.g. whether CI notes fails job, whether action versions exist) were finalized after actual testing or lookup.
4. **Not verified**: Real compilation and real-device behavior of Java/resources (this machine has no JDK / Android SDK / adb device); related items all marked "static analysis" and given real-device or command-level confirmation methods.