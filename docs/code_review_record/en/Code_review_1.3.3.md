# Ripple Code Review Report · 1.3.3

- **Review target**: `repository root`, git branch `main`, HEAD `f277836` (release 1.3.2), working tree holds the uncommitted 1.3.3 changes (`version.json` = 1.3.3 / versionCode 133), 38 files changed (+3826 / -443).
- **Review time**: 2026-11-24
- **Review focus** (user-specified): **the Android status-bar lyrics (lyric overlay)** — the user and the main session have been fixing it and still cannot find the root cause; this round relies mainly on real-device crash logs plus line-by-line call-chain verification to deliver a definitive root cause and reproducible steps.
- **Comparison baseline**: the earlier reports `docs/code_review_record/代码审查_1.3.0.md` / `_1.3.1` / `_1.2.2`, the remediation claimed by the CHANGELOG 1.3.3 section, and the current working-tree diff.
- **Review scope**:
  - Android native `android/app/src/main/java/com/ripple/app/*.java` (11 files, about 6100 lines), with the focus on `LyricOverlay.java` (1327 lines, +821 this version), `FillTextView.java`, `MainActivity.java`, `HttpBridge.java`
  - Frontend `app/` (`app.js` 8137 lines, `store.js` 903, `player.js` 1012, `lyricfill.js` 260, `netease.js` 713, 4 CSS files, `sw.js`, `index.html`)
  - Desktop `desktop/src-tauri/src/*.rs`, `desktop/bridge.js`
  - Server `server.js` / `server-security.js`, tests `tests/`, CI / build scripts
  - **Real-device evidence**: `/sdcard/Download/Ripple-crash-20261124-0629*.txt` (11 `lyric-redraw` crashes), `Ripple-exit-info.txt` (device vivo V2425A / SDK 37 / 1.3.3)
- **Review method**: multiple contexts deep-reading each module in parallel + team lead re-checking every item against the source; the toolkit included line-by-line reading, bidirectional cross-file call-chain grep, line-number comparison against the crash stack, real-device log corroboration, and static analysis (no JDK / Android SDK locally, so the Java layer is source-level analysis).

---

## 0. At a glance

The **most important** output of this round is pinning down the root cause of the status-bar lyrics: this is not a problem of "some switch / color / default value"; rather, **a CSS / drawing-layer illusion was misjudged as a different bug for seven consecutive rounds**, each round layering another mechanism on top of the wrong direction until the code became an 821-line patch tower, while the real first cause was already planted when the first 1.3.3 build introduced `Choreographer` — and **it is still not fully closed in the current working-tree code**.

| Severity | Count |
|---|---|
| blocker | 0 |
| high | 6 (A-01 recurrence risk, E-01, E-02, S-01, D-01, D-02) |
| medium | 14 (A-03/A-04 + E-03~E-07 + S-02 + D-03~D-06) |
| low | see the per-module sections |
| **Total** | **Android 6 + frontend 11 + server 7 + desktop 12 = 36 items** |

> A-05/A-06 were downgraded to low after re-check; the two high items newly found this round are desktop D-01 (lyric window dragging was never implemented) and D-02 (missing setLyricTiming).

> **The key timeline fact (the user should read this one first)**: the `lyric-redraw` crash log is timestamped **2026-11-24 06:29**, while the current working-tree `LyricOverlay.java` was last modified at **2026-11-24 18:51**. After checking all 7 `scheduleTick()` call sites line by line, it is confirmed that **the current source has already fixed the root cause** (every entry point runs inside the `main.post` main thread). That is: the user and the main session say "we still cannot find the root cause", but **the root cause was already nailed down by that 06:29 crash log, and the 18:51 code has already fixed it**. If the phone still reproduces "it only fills on a line change" right now, **the first thing to do is confirm whether the installed APK is one rebuilt after 18:51**, not to keep changing code. See the end of section 1.1 and A-01 for details.

> Numbering convention: A = Android native (the A-SB sub-series = status-bar lyrics special topic), E = frontend / storage, P = playback chain, D = desktop, S = server / build. Every item carries a "file:line" reference.

---

## 1. Focus topic: root-cause review of the Android status-bar lyrics (A-SB)

### 1.1 Real-device evidence (decisive)

File: `/sdcard/Download/Ripple-crash-20261124-062954-lyric-redraw.txt` (plus 10 more of the same shape, timestamps 06:29:53–06:29:54, meaning the exception was thrown more than ten times within a few seconds):

```
tag: lyric-redraw
sdk: 37  device: vivo V2425A
version: 1.3.3 (133)

android.view.ViewRootImpl$CalledFromWrongThreadException:
  Only the original thread that created a view hierarchy can touch its views.
  Expected: main  Calling: JavaBridge
    at android.view.ViewRootImpl.checkThread(ViewRootImpl.java:14135)
    at android.view.ViewRootImpl.requestLayout(ViewRootImpl.java:3450)
    at android.view.View.requestLayout(View.java:29894)
    at com.ripple.app.LyricOverlay.forceRedraw(LyricOverlay.java:643)
    at com.ripple.app.LyricOverlay.pushFrame(LyricOverlay.java:616)
    at com.ripple.app.LyricOverlay.lambda$ensureFrameCb$6(LyricOverlay.java:712)
    ...
    at android.view.Choreographer$FrameDisplayEventReceiver.run(Choreographer.java:2528)
    at android.os.HandlerThread.run(HandlerThread.java:157)     ← JavaBridge 线程
```

**This stack already nails the root cause**: the `Choreographer` frame callback runs on the **JavaBridge (the WebView JS bridge) thread**, while `pushFrame → forceRedraw → view.requestLayout()` touches a View hierarchy created on the main thread, so every frame throws `CalledFromWrongThreadException`. The exception is swallowed by `forceRedraw`'s `catch(Throwable)`, and therefore:

- The counter `dTicks` (incremented inside `pushFrame` **before** `forceRedraw`) keeps climbing;
- But `FillTextView.onDraw` almost never runs (`draws=13/22`);
- The visible symptom = **"the progress data moves but the text color simply never changes"**; on a line change, `setText` happens to go through another `forceRedraw` path that happens to be on the main thread, so a frame is occasionally painted → exactly the user's description, **"it only fills when the line changes; it is not that it is invisible"**, word for word.

> The comment at `LyricOverlay.java:622-634` already records this crash and this conclusion, which shows the main session did reach the first cause. **Key timeline**: crash log at 06:29, current source mtime 18:51; after checking all 7 `scheduleTick()` entry points line by line it is confirmed that the current code has fixed the root cause (see A-01 for details). If the phone still reproduces it now, **first confirm whether the installed APK is one rebuilt after 18:51** — the `killDueToPackageUpdate` in the exit-info shows repeated over-installs during that period, so the old package is very likely still the one installed.

### 1.2 Root-cause chain: why seven rounds of fixes never converged

The CHANGELOG 1.3.3 section "8. The 6 problems reported by real-device feedback" plus the source comments record several consecutive rounds of judgement; laid out by time and causality they read:

| Round | Judgement / change at the time | Actually the first cause? | Leftover |
|---|---|---|---|
| Round 1 | Progress used whole-song progress → switched to in-line progress | Real bug, fixed | — |
| Round 2 | Existing users had `sbFill=false` stored → schema migration fills in true | Real bug, fixed | See the 5th pitfall of the E-x migration |
| Round 3 | Web timer stalls in the background → native "anchor point + extrapolation" | Real bug, right direction | Introduced the threading problem in this report |
| Round 4 | `invalidate` was swallowed → switched to Choreographer + a drawMode ladder | **Misjudgement**: the real "swallowed frame" was a thread throwing, not WMS merging | Start of the 821-line patch tower |
| Round 5 | Duration estimate `estimateLineDur` → export `lineSpan` | Real bug, fixed | — |
| Round 6 | No vsync in the background → `setAppBackground` switches back to Handler | Right direction | See the race in A-01(b) |
| Round 7 | "the frame was submitted but the compositor never took it" → add a `setTranslationX(0.01px)` nudge | **Misjudgement**, masks the symptom | One extra render node change per frame: power drain, and the exception is still thrown on the wrong thread |

### 1.3 A-01 [high · fixed, with recurrence risk] Root cause: the `Choreographer` frame callback was once bound to the JavaBridge thread, so every frame's View operation threw and was swallowed

> **Severity correction (important)**: the intermediate build behind the 06:29 crash stack did trigger this item; **the current 18:51 working-tree source already wraps all 7 `scheduleTick()` entry points in `main.post` (checked one by one at `:279 / :358 / :665 / :899 / :932 / :1017 / :1068`), so this item no longer constitutes a current blocker**. It is listed as high because point 4 below still leaves a recurrence window, and because it is the key to understanding the whole symptom chain.

- **Historical location** (the intermediate build that triggered the crash): `LyricOverlay.forceRedraw():643`, `pushFrame():616`, `lambda$ensureFrameCb$6():712`
- **Current corresponding locations**: `android/app/src/main/java/com/ripple/app/LyricOverlay.java:616` (`setTiming`), `:649` (`main.post`), `:690-763` (`pushFrame`), `:791-856` (`forceRedraw`), `:893-919` (`ensureFrameCb`/`postFrame`), `:1014-1021` (`scheduleTick`)
- **Symptom**: the status-bar lyric fill "changes only once per line change" and does not move within a line; the intermediate build threw `CalledFromWrongThreadException` every frame and it was silently swallowed.

**Mechanism (line by line, and why it was once the first cause)**:

1. `setTiming()` / `configure()` / `setText()` / `setAppBackground()` are all `@JavascriptInterface` and run on the WebView's **JavaBridge thread** (`HandlerThread`).
2. `Choreographer.getInstance()` is **thread-bound**: it returns the instance for the current thread, and callbacks execute on that thread's Looper. In the intermediate build, `postFrame()` (`:906-919`) registered `frameCb` on the JavaBridge thread, so the `frameCb` callback kept running on the JavaBridge thread.
3. Inside the callback, `pushFrame()` → `forceRedraw()` → `v.requestLayout()` touches a View created on the main thread and throws outright: `CalledFromWrongThreadException: Expected: main Calling: JavaBridge`.
4. The exception is swallowed by `forceRedraw():843-855`'s `catch(Throwable)`, which only writes one `CrashLog` entry and drops `drawMode` to 0, **without unregistering the `frameCb` on the wrong thread**; `frameScheduled` stays true, so the next frame throws again on the same wrong thread (the source of the 11 back-to-back logs).
5. The counter `dTicks` is incremented **before** `forceRedraw` (`:723`), so the log shows "frames running but draws not climbing" — that illusion steered the investigation towards "invalidate swallowed / compositor never submitted" (the misjudgements in rounds 4 and 7).

**Why the current code is already fixed**: the `main.post(() -> { ... scheduleTick(); })` at `:649` guarantees that `scheduleTick → postFrame → Choreographer.getInstance()` all happen on the main thread, so `frameCb` binds to the main-thread Looper and `requestLayout` no longer throws.

**Recurrence risk (the only place still needing a change)**: the `frameScheduled` flag in `postFrame():912-914` and the `removeFrameCallback` in `stopTick():1046-1050` are **not tied to "which thread the callback was registered on"**. If someone later calls `scheduleTick()` directly on the JavaBridge thread (a new bridge method, a reordered entry point, and so on), `frameCb` binds to the wrong thread again, and `frameScheduled=true` makes the main-thread entry point skip registration — the same bug silently recurs.

**Reproduction steps (historical build)**:

1. Install the 1.3.3 intermediate build (vivo / OriginOS, SDK 34+ triggers it more easily), enable the status-bar lyrics and turn on fill.
2. Play a song with LRC and wait for one line change (`setText:358` goes through the main-thread `forceRedraw` and can paint color).
3. Switch to another app (triggering `MainActivity.onPause → setAppBackground(true)`) and watch the current line: the color stays where the line change left it and does not move within the line; on the next line change it jumps once more.
4. Look in `/sdcard/Download/Ripple-crash-*-lyric-redraw.txt` and you will find dozens of `Expected: main Calling: JavaBridge` entries.
5. Compare against `timing diag: ticks=xxx draws=13`: the frame count climbs while drawing barely does.

**Suggested fixes (by priority)**:

0. **Verify the APK version first; do not rush to change code**: confirm whether the build installed on the phone is the one rebuilt after 18:51. The `killDueToPackageUpdate` exit-info shows repeated over-installs during that period, so it is very easy for the 06:29 old package to still be installed. If the symptom disappears on the new package, this item ends here.
1. **Harden**: assert the calling thread inside `ensureFrameCb()` (`:893`), or simply delete the Choreographer branch and uniformly use the main-thread `Handler.postDelayed(ticker, 33)` (that fallback already exists in `scheduleTick():1014`). The latter removes both root causes at once — "thread binding" and "the ticker stalls with no vsync in the background" (the round 6 problem) — and can cut most of the 821-line patch tower.
2. If Choreographer is kept: in `forceRedraw()`'s `catch` (`:843`), besides dropping `drawMode`, also call `main.post(() -> { stopTick(); scheduleTick(); })` to unregister the possibly mis-bound callback and rebuild it on the main thread; the `removeFrameCallback` in `stopTick()` (`:1046`) must match the thread where `frameCb` was actually registered.
3. Move `dTicks++` (`:723`) to after `forceRedraw` succeeds, and add `dRedrawErr` to the summary log in `reportTiming():980` — so that "frames running but throwing" is visible at a glance in the log.

### 1.4 A-02 [low · defensive] The two drivers' flags never check each other

- **Location**: `LyricOverlay.java:1014-1021` (`scheduleTick`), `:1040-1047` (`stopTick`), `:1060-1070` (`setAppBackground`)
- **Re-check conclusion**: the initial suspicion was "the two drivers run in parallel when switching foreground/background", but re-checking confirmed that `stopTick()+scheduleTick()` in `setAppBackground` all execute **serially inside the same `main.post`**, and the main thread is single-threaded, so there is no real concurrency today — **this is not a current bug**; it is rated low purely as a defensive note.
- **Residual risk**: the Choreographer branch of `scheduleTick()` (`postFrame()`) does not check `tickScheduled`, and the Handler branch does not check `frameScheduled`; the two are only cleared together in `stopTick()`. If a new path is added later that calls `scheduleTick()` directly, bypassing `stopTick()`, the old driver may linger.
- **Suggested fix**: follow A-01 and keep only the Handler driver, eliminating it structurally; or unconditionally call `stopTick()` first at the top of `scheduleTick()`, then register one of the two according to the current state.

### 1.5 A-03 [medium] `forceRedraw` changing `translationX(0.01px)` every frame masks the symptom and adds overhead plus a potential visual bug

- **Location**: `LyricOverlay.java:785-805`, especially `:793-794`; `FillTextView.java:184-224`
- **Problem**: the comment on the round-7 nudge claims "0.01px is invisible at any screen density", but flipping `setTranslationX` every frame **forces a render node change and a fresh composition submit**; `drawMode` defaults to 1 and auto-climbs to 2 (`updateViewLayout` crosses processes every frame), and together they mean this always-resident overlay, with fill enabled, **produces 30~60 renders per second plus possible WMS round-trips**. With A-01 already throwing on every frame, all of that overhead is paid for nothing.
- **Symptom**: battery drain and heat; on some ROMs 0.01px after scaling / subpixel rendering can show up as slight text jitter.
- **Suggested fix**: fix the threading problem per A-01 first, then measure again whether the nudge / drawMode ladder is still needed. If not, simplify the whole `:791-856` block down to a single `v.invalidate()`. Once the root cause is confirmed, keep the diagnostic `DRAW_*` counters (`FillTextView.java:67-105`) and the seven rounds of probe fields (`:90-180`) for one or two versions for regression verification, then clean them up, so as to avoid permanently raising maintenance cost.

### 1.6 A-04 [medium] The driver never stops while paused, contradicting its own "power saving" comment

- **Location**: `LyricOverlay.java:702` (`if (!timingPlaying) return true;`), `:763-762` (`if (p >= 1f) { baseProgress=1f; ... }` still followed by `return true`), `:1014-1016` (the gate in `scheduleTick`)
- **Problem**: `pushFrame` returns `true` in both the "paused" and the "played to the end" case, so `scheduleTick` extends frames forever; the comment says "real power saving is stopTick's job — it stops whenever playback is paused", but **nowhere in the code is `stopTick()` called when `!timingPlaying`**. `stopTick` is only called from `hide()` (`:497`) and `configure(fill=false)` (`:275`).
- **Symptom**: after pausing playback or after a line is fully sung, the overlay still spins at 30fps as a no-op, the opposite of the power-saving design goal; under Doze it is more likely to be throttled by the system, which then leaves it out of sync when playback resumes.
- **Suggested fix**: call `stopTick()` when `setTiming` receives `playing=false` and `scheduleTick()` when it receives `playing=true`; or return `false` from the paused branch to stop extending frames, and explicitly restart from the `@JavascriptInterface` entry point used on resume (the frontend's `pushSbProgress` in `Player.on('state')`).

### 1.7 A-05 [low] `setSelected(true)` is only added in `setText`, never set in `show()`

- **Location**: `LyricOverlay.java:376` (`view.setSelected(true)` inside the main-thread block of `setText`), `:409-478` (`show()` creates the TextView and sets the MARQUEE attribute but **does not `setSelected(true)`**)
- **Problem**: `show()` initialises `view.setText(cur)` with the current `text` (`:464`) and then calls `wm.addView` directly, without setting selected. If the user "turns the status-bar lyrics off → turns them back on", there is no new `setText` call at that moment (`hide():493` clears text, but `show()` again initialises from `text` — note hide has already cleared it, so in practice the next lyric line is what triggers `setText`), and **until the next lyric line arrives** the lyrics in the overlay are frozen (if that line is long). More importantly, the missing selected flag is the root cause of MARQUEE not scrolling on a `FLAG_NOT_FOCUSABLE` window, and `show()` is where a new TextView starts.
- **Reproduction steps**: Play a song with many long lines → turn the status-bar lyrics off → immediately turn them back on → before the next line arrives, watch the current long lyric fail to scroll.
- **Suggested fix**: Add `view.setSelected(true)` immediately after `view.setText(cur)` in `show()`, matching the one in `setText()`.

### 1.8 A-06 [low] `hide()` clearing `text` leaves a blank overlay on reopen (the opposite of what its own comment targets)

> Re-check addendum: A-05 and A-06 are two sides of the same root cause — `hide():489` clears `text`, and `show():453-455` wants to initialise from `text` but gets an empty string, so a reopened overlay starts blank and unselected; only when the next lyric line goes through `setText` (`:376`) are selected and content filled in. Fixing both together is simpler.

- **Location**: `LyricOverlay.java:492-494` (`text = ""` in `hide()`) vs `:462-468` (in `show()`, "write the last lyric into the new TextView, otherwise it stays blank after reopening")
- **Problem**: `hide()` clears text so that `setText`'s "content unchanged, early return" check stops firing (the E-12 fix), but by the time `show()` wants to initialise from it, text has already been cleared — the two pieces of logic fight each other. The `show()` comment "otherwise it stays blank forever after reopening the tab" therefore never holds; when the user turns it off and on, they see a blank overlay until the next lyric line is reported.
- **Suggested fix**: Split it into two fields: `lastText` (keeps the last lyric for `show()` to initialise from) and `text` (for `setText`'s early-return check, cleared on hide); `show()` initialises from `lastText` while `setText` keeps deduplicating on `text`.

---

### Status-bar lyrics topic summary

**Root-cause verdict**: the crash stack in 1.1 is hard proof — **the frame callback ran on the JavaBridge thread, so every frame's View operation threw and was swallowed**, and that is the first cause of "it only fills on a line change and never within a line". The round-4 and round-7 judgements ("invalidate swallowed", "the compositor never took the frame") among the previous seven rounds were **misjudgements**; the surface they saw (draws not climbing) was actually caused by the exception, not by WMS / compositor behaviour.

**Current fix status**: `setTiming` now uses `main.post` (`:649`) and is correctly fixed at the main entry point, but the callback thread-binding mechanism of `postFrame/ensureFrameCb` is unchanged (A-01), and `forceRedraw`'s catch does not rebuild a main-thread callback either (A-01 point 5), so the **hole is still reproducible**; it must be closed per A-01's suggested fix 1 (recommended: go back to a single Handler driver).

> One-line advice for the main session: **stop tuning colors, durations and thresholds — first look at which thread registers the callback in `postFrame()`, then delete the whole Choreographer branch and replace it with a main-thread Handler; that single cut makes this whole symptom chain disappear together.**

---

## 2. Frontend / storage (E) review

> This section comes from the parallel frontend review (draft `_draft_1.3.3_frontend.md`, 201 lines); the team lead re-checked H-01/H-02/M-01 against the source and all three hold. 11 items in total: 2 high / 5 medium / 4 low.

### E-01 [high] Overlay colors are not recomputed on theme switch: the `sbInvert` / `sbFillInvert` inversion switches stop working after switching theme

- **Location**: `app/js/app.js:248-274` `applyTheme()` (only calls `refreshSystemBars()` and `applyKaraokeSwitches()`, `:266`, **missing `syncSbOverlay()`**); overlay inversion is computed on the fly at `:6354-6356`; all three theme-switch entry points `:4964-4968` / `:5684-5690` / `:219-224`+`:5950-5960` only go through `applyTheme()`.
- **Symptom**: web lyric coloring inverts when the theme changes, but the status-bar overlay does not — it keeps using the color computed for the previous theme, and only updates after touching any other setting (triggering `syncSettingsUI()`) or restarting. This is the user's report "clicking the dark-mode inversion switch does nothing".
- **Reproduction steps**:
  1. Set the theme to "light", turn on the status-bar lyrics, enable "auto-invert in dark mode" in the overlay panel, and pick pure white `#FFFFFF` for the text color.
  2. Switch to the "dark" theme.
  3. Symptom: web lyrics invert, but the overlay text is still white (it should become black); touch some other setting and it suddenly turns black.
- **Suggested fix**: After `applyKaraokeSwitches()` in `applyTheme()`, add a call to `syncSbOverlay()` (the function already exists at `:6611`; it recomputes `pushColor`/`pushFill` for the current theme and is idempotent via `sig`). Do not call `applySbOverlay()` directly, or it will bring back an overlay the user has already turned off.

### E-02 [high] Turning the master "karaoke coloring" switch off leaves the overlay stuck half-filled

- **Location**: `app/js/app.js:6036-6041` (the `karaokeLyric` branch of `onSettingChange` does not call `syncSbOverlay()`); `:6479-6491` only blocks new progress pushes; the cross-bridge `sig` at `:6384-6385` does not include `karaokeLyric`.
- **Symptom**: this fix only closes off "no more coloring from now on", but **the frame already drawn** on the overlay at the moment of switching off is nobody's job to clear — `sig` is unchanged → `applySbOverlay()` is not triggered → native `fillProgress` is still true and `progress` stays at the value at the moment of switching off (0.3~0.9), so the overlay freezes half-filled. The user turns the master switch off; the three web lyric lines revert immediately, but the status-bar line "cannot be turned off".
- **Reproduction steps**:
  1. Enable the status-bar lyrics + fill + karaoke coloring and play into the middle of a line.
  2. Turn "karaoke coloring" off in settings.
  3. Symptom: the coloring on the three web lines disappears, while the status-bar overlay stays half-filled and motionless until the line changes or the song changes.
- **Suggested fix**: Add a `syncSbOverlay()` call at `:6036-6041`; and fold `karaokeLyric` into `sig` (`:6384`) and into the `fill` argument passed to native (change `:6394` to `String(!!(s.sbFill && s.karaokeLyric))`), so that switching off immediately triggers one cross-bridge pass that clears the overlay to a solid color.

### E-03 [medium] The brightness fallback eats the `sbFillInvert` inversion result: with the default purple, enabling inversion is the same as not enabling it

- **Location**: `app/js/app.js:6356` (inverts first), `:6378-6383` (brightness fallback `if (fillLum < 0.12) pushFill = DEFAULTS_SB_FILL`), the constant at `:26`.
- **Symptom**: the default fill color `#b3a2ff` inverts to `#4C5D00`, whose measured relative luminance is **0.0937 < 0.12**, so the fallback rewrites it back to `#b3a2ff` — under the dark theme, turning on `sbFillInvert` pushes exactly the same color to the overlay as leaving it off. The default value is precisely this purple, so the switch is **never effective for the default color**.
- **Reproduction steps**: With the default fill color, turn on `sbFillInvert` → switch to the dark theme (because of E-01 you also need to touch a setting to force a re-push) → check the `app.js:6398` log and the native `reportTiming()` `fillColor`: it is `#b3a2ff` before and after.
- **Suggested fix**: Move the brightness fallback to **before** the inversion and only test the original color the user actively picked; or add an `inverted` flag so the inversion result is exempt from the fallback. The 0.12 threshold is also worth recalibrating.

### E-04 [medium] A user-chosen dark fill color is silently replaced with purple, conflicting with the store v5 migration wording

- **Location**: `app/js/app.js:6378-6383`; `app/js/store.js:313-317` and `tests/store-migrate.test.js:334-339` (for schema≥5 they explicitly preserve the user-stored `#000000`).
- **Symptom**: `SB_COLORS` presets already include pure black (`:6665`), the panel shows black but the overlay is purple — "respect the user's choice" in memory and "overwrite it when pushing to the overlay", two sets of logic fighting each other.
- **Suggested fix**: Change together with E-03: let the fallback trigger only for the known bad migration values (`#000000`/`#7DE3D0`) and never override the color the user has actively selected; or at least emit a log/toast explaining the temporary substitution.

### E-05 [medium] Pausing from the notification bar in the background does not push `playing=false` to the overlay, so the fill keeps crawling to full

- **Location**: `app/js/app.js:2200-2227` `Player.on('state')` has no `pushSbProgress()` in its callback; in `:6536-6540` `playing` is only pushed down inside `pushSbProgress`; in the foreground a 1-second ticker at `:175` fallback-covers it, but the background ticker is cleared at `:186-189`, and `player.js:842-843` stops emitting `time` events while paused.
- **Symptom**: after pausing in the background, native `timingPlaying` is still true and keeps extrapolating to 1 — when the user pauses and looks at the status bar, the lyric is already fully colored.
- **Reproduction steps**: Enable fill and play → switch to the background → pause from the notification bar → watch the overlay fill keep advancing to full; it only corrects about 1 second after returning to the foreground.
- **Suggested fix**: Explicitly call `pushSbProgress()` once in the `Player.on('state')` callback, and give it a `force` parameter (or clear `_sbTimingSig` once) to guarantee that the paused state is always pushed down.

### E-06 [medium] The v1→v2 migration unconditionally re-enables `sbFill` that the user turned off on purpose

- **Location**: `app/js/store.js:228-232`.
- **Symptom**: existing users who deliberately turned fill off in 1.3.2 find it secretly enabled on the first launch after upgrading to 1.3.3 — "I clearly turned it off, why is it on again". The comment at `:221-227` admits it cannot distinguish "never touched" from "deliberately turned off" and chooses to force-enable; v2→v3/v4→v5 all respect "respect the user's choice", and this is the only exception (`tests/store-migrate.test.js:74-89` pins this behaviour as expected).
- **Suggested fix**: Add a separate `sbFillUserSet` flag to distinguish the two; or at least show a one-time explanation after migrating. Update the corresponding test expectation when changing this.

### E-07 [medium] `Store.set()`'s rAF frame-merged write: locking the screen right after queuing delays or loses that batch of settings

- **Location**: `app/js/store.js:534-543` (`hidden` is only checked once on the first `set`; later calls return immediately when `_saveRaf` is non-null).
- **Symptom**: after the first batch of `set` calls is queued into `requestAnimationFrame` the user locks the screen; rAF pauses and the callback never runs. New changes arriving at that point are skipped even with `document.hidden=true`, because `_saveRaf` was never cleared. The comment at `:525-532` promises "when hidden we fall back to setTimeout, which is guaranteed to run", which is not true for batches already queued as rAF. If the process is reclaimed the settings are lost.
- **Suggested fix**: On `visibilitychange` to hidden, check `_saveRaf` and, if set, `cancelAnimationFrame` it and switch to `setTimeout(run,0)` to flush immediately; or have `set()` re-pick the scheduling mode on every call based on the latest `document.hidden`.

### E-08~E-11 [low] The remaining four

| ID | Location | Problem | Suggestion |
|---|---|---|---|
| E-08 | `app.js:6588` | `reportSbDiag()` only looks at skip/dedup/send, so when everything is blocked by "overlay not ready" (`noBridge`/`notReady` climbing) it never logs at all — the very failure that most needs diagnosis stays silent | Change the check to `if (!enter && !skip && !dedup && !send) return` |
| E-09 | `app.js:6707-6708`, `:6801` | The fill-color fallback in the overlay panel is hard-coded to the old default `#7DE3D0`, inconsistent with the current default `#b3a2ff`, so the panel and the actual color disagree | Use `DEFAULTS_SB_FILL` |
| E-10 | `app.js:6896-6897` | `_pickTarget = key;` is assigned twice (copy-paste leftover) | Delete one line |
| E-11 | `app.js:3129-3134`/`:6036-6041`/`:3335-3349` | `karaokeLyric` has a switch in the settings page and another in the playback panel; changing it in the panel only syncs the settings-page copy on the next `syncSettingsUI()`, so fast back-and-forth switching can show stale state | Have that branch of `onSettingChange` always call `syncSettingsUI()` |

> Frontend items not included in the review: `lyricfill.js`'s `lineProgress`/`lineSpan`/`estimateLineDur` wording is consistent ("coloring duration inconsistent with native extrapolation" was truly fixed); the earlier high items (scan-code 803 whitelist, hot-search delegation, Esc closing modals, seamless prefetch, `sw.js` not taking over the token script, etc.) are confirmed truly fixed.

---

## 3. Server / build / CI / test (S) review

> This section comes from the parallel server review (draft `_draft_1.3.3_server.md`). 7 items in total: 1 high / 1 medium / 5 low, no blocker. The baseline measured `bash tests/run.sh` at 169/169 all green, all manifest scripts pass, and the version number is consistent in all four places.

### S-01 [high] Logout race: a slow request's `Set-Cookie` resurrects the login session back onto disk after logout

- **Location**: `server.js:620` (`const epochAtStart = cookieEpoch;` is actually written **inside the response callback** of `https.request(..., (res) => {...})`, not at "request send time" as the comment at `:617-619` claims); together with the definition at `:489`, the merge logic at `:648-663`, and the logout branch at `:734-753`.
- **Symptom**: the user clicks logout, the UI shows "logged out", and `.ripple-cookie` is emptied, but the response headers of a slow request still in flight (such as the vip/level/like fired in a burst by `status`, or a large playlist) only arrive at that point; `:620` sampled the **already-incremented generation**, `:649` compares them as equal → not discarded → `MUSIC_U` is merged back into `cookieJar` and written to disk. The next launch is logged in again. This is an **incomplete fix** of S-03 from the 1.2.2 review: the generation mechanism was built correctly, but the sampling point was placed wrong, so the protection is effectively useless.
- **Reproduction steps**: While logged in, open the home page (concurrent `status`+`recommend`+`toplist`) → click logout immediately → wait 2~5 seconds and inspect `.ripple-cookie`; a minimal script simulating "response headers later than logout completion" ends with `cookieJar="MUSIC_U=OLD"` (resurrected) in the current state, whereas sampling before the request gives `cookieJar=""`.
- **Suggested fix**: Move `const epochAtStart = cookieEpoch;` to **before** the `https.request(...)` call and delete that line from the res callback; the existing `tests/review-1.3.1.test.js:520` only asserts the string exists and cannot distinguish positions, so change it to assert it appears before `https.request`, or add a real timing e2e.

### S-02 [medium] The "invalid after IP change" e2e test does not live up to its name, and `tokenValid` on the `server.js` side has zero coverage

- **Location**: `tests/server-http.test.js:122` (title), `:162-176` (case), `server.js:286-294` (the actual auth `tokenValid`).
- **Symptom**: the `request()` helper (`:72-73`) hard-codes `host` to `127.0.0.1`, so the so-called "IP change" is actually the same IP; this change relaxes the assertion to "!==401 && !==403" and says outright in a comment "still valid on the same IP locally", the opposite of what the title claims. The real "invalid as soon as the IP changes" has no assertion at the e2e layer, and the auth implementation at `server.js:286` has zero coverage (only the pure functions in `server-security.js` have unit tests).
- **Suggested fix**: Rename the title to "token: issued token works, valid within the same IP, 401 without a token"; if IP binding really must be covered, send the request with `http.request({ localAddress: '127.0.0.2' })` and assert 401, or make `server.js` reuse the injectable pure function and unit-test that.

### S-03~S-07 [low] The remaining five

| ID | Location | Problem | Suggestion |
|---|---|---|---|
| S-03 | `.github/workflows/desktop-build.yml:23` | push.paths says `'.github/workflows/desktop.yml'` while the actual file is `desktop-build.yml`; changing that workflow alone does not trigger a build, and the PR paths do not include this path either | Change it to `desktop-build.yml` and add it to the PR paths too |
| S-04 | `server.js:456` | The comment "the rotation window has only 3 slots" contradicts the implementation `TOKEN_PER_IP = 6` (`:191-193`) | Reference the constant name instead of hard-coding a number |
| S-05 | `app/sw.js:40` | The comment "the last 3 (new + 2 old)" contradicts the server's 6 (new + 5 old) | Change it to "6 per IP (new + 5 old)" |
| S-06 | `CHANGELOG.md:106` | Says `lyricfill.test.js` (21 items), but `test(` occurs 31 times when measured | Change the number or drop the hard-coded count |
| S-07 | `README.md:243` | Says "Java shell (11 classes)"; 12 measured, and the CI check job already warns | Change to 12 and sync the code structure tree in `CONTRIBUTING.md` |

> Server items not included in the review: Host whitelist / DNS rebinding, upstream path validation `assertUpstreamPath`, static serving path traversal + NUL + malformed escapes, the 16MB/25s request body limit, token per-IP bucketing and rate limiting, `sw.js` not taking over the token script, the version number consistent in all four places, and CI action major versions still valid — no bypass or failure was found in any of them. On the server side this round's `git diff` is mostly comments and relaxed test assertions and introduces no new functional defect; S-01 is pre-existing and was not fixed this round.

---

## 4. Desktop (D) review

> This section comes from the parallel desktop review (draft `_draft_1.3.3_desktop.md`, 268 lines; the team lead re-checked D-01/D-05 and they hold). 12 items in total: 2 high / 4 medium / 6 low, no blocker. **Note**: the local cargo 1.75 offline cache is missing `adler2 v2.0.1`, so `cargo check --offline --locked` cannot run; this section is pure static review plus comparison against the tauri 2.12.7 offline source, with no compile/run verification.

### D-01 [high] "Draggable when unlocked" on the standalone lyric window was never implemented: there is no drag region in the page

- **Location**: `desktop/src-tauri/src/main.rs:209` (comment claims draggable), `:286-319` (the builder has no drag setting at all); `desktop/lyric.html:115` (`<div id="wrap">`, no `data-tauri-drag-region` anywhere in the document); `desktop/README.md:124` (the feature table says "unlocked | draggable").
- **Symptom**: Tauri 2.12.7 drives dragging through `isDragRegion(composedPath)` in `drag.js:55-70`, which looks for `data-tauri-drag-region`; without that attribute dragging does not respond at all. Dragging the lyric window with the mouse does nothing, and only the WM's Alt+drag can move it. The README lists "draggable" as implemented, so the feature promise does not match the implementation.
- **Reproduction steps**: Open the lyric window on desktop (unlocked) → hold the left mouse button on the lyric text and drag → the window does not move.
- **Suggested fix**: Add `data-tauri-drag-region="deep"` to the host element (`deep` is required: when the click lands on the `<span id="t">` child, the bare attribute fails because `el !== composedPath[0]`): `<div id="wrap" data-tauri-drag-region="deep">…</div>`. In the locked state, click-through comes from `set_ignore_cursor_events(true)` at `main.rs:315/383` and needs no extra JS. Fix the comment at main.rs:209 at the same time.

### D-02 [high] The desktop bridge has no `setLyricTiming`: the "background real-time fill" this 1.3.3 focuses on falls back to the broken path on desktop

- **Location**: `desktop/bridge.js:150-153` (only `setLyricProgress`; no `setLyricTiming` anywhere in the file); `app/js/app.js:6511-6555` (extrapolation only runs when `hasTiming` is true), `:6557-6560` (the else branch falls back to per-frame); compare `HttpBridge.java:440-441` (already implemented on Android).
- **Symptom**: the lyric window's most important scenario is precisely "look at it after switching to another program" (`main.rs:200-202`'s own design note), but desktop has no `setLyricTiming`, so after switching away the main window's rAF pauses and the ticker is cleared, killing the per-frame push → the user sees exactly the "fills in one go, only moves on a line change" that 1.3.3 set out to eliminate. Yet README.md:101 claims it is equivalent to Android.
- **Reproduction steps**: Enable the lyric window + fill → play → minimize the main window → watch the coloring in the lyric window: it stays still for a long time and then jumps to full; compare with Android, where the same song advances smoothly.
- **Suggested fix**: Add `setLyricTiming` to the bridge forwarding to a new Rust command, and on the Rust side drive `push_lyric_state` with the same extrapolation logic as `LyricOverlay.setLyricTiming`; or state honestly in the README that "desktop does not support background extrapolation".

### D-03 [medium] Position coordinate unit mismatch: physical pixels stored, logical pixels restored, so HiDPI drifts further with every drag

- **Location**: `main.rs:307-309` (`builder.position` takes **logical pixels**, tauri source `webview_window.rs:859-863`), `:252-269` (reads and writes the integer as-is); `desktop/lyric.html:241-250` (`outerPosition()` returns **physical pixels**, `webview_window.rs:1829`).
- **Symptom**: physical coordinates are written to disk without `scaleFactor()` conversion and then handed back as logical coordinates on the next launch, so on a 150%/200% scaled screen the window grows by that factor on every drag and after a few times runs off screen. The "position persistence" described at README:131 is in fact broken.
- **Suggested fix**: After `lyric_save_pos` (`:478`) receives physical coordinates, convert them to logical with `scale_factor()` before storing; or convert first at `lyric.html:243` before reporting.

### D-04 [medium] "Restore default position" has no effect on an existing lyric window and does not delete `lyric-pos.json`

- **Location**: `app.js:6815-6819` (reset sets sbX/sbY to -1); `main.rs:358-363` (`-1` is written into state as a legitimate value), `:371-385` (when the window already exists it only syncs click-through + pushes state and **never calls `set_position`**), `:307-309` (position is only read once at creation).
- **Symptom**: the user clicks it, sees the toast "default position restored", yet the window does not move at all; after a restart it reads the old file and returns to the old position — "the UI reports success, nothing actually happened".
- **Suggested fix**: When x/y is detected changing from ≥0 to <0, delete `lyric-pos.json` and `set_position` the existing window to the default position (mind the unit conversion in D-03).

### D-05 [medium] The single-instance guard does not live up to its name: no O_EXCL, no lock removal on exit, and a reused pid permanently blocks startup

- **Location**: `main.rs:506-530` (`acquire_single_instance`), `:532-541` (`kill(pid,0)`), `:595-616` (`RunEvent::Exit` does not delete the lock), `:501` (comment claims O_EXCL).
- **Symptom**: ① it actually uses `File::create` (write+create+truncate), not O_EXCL, so the "extreme race" the comment mentions is wide open; ② a normal exit does not delete `.ripple-instance`, so if the pid is reused and happens to match a live process, `kill(pid,0)==0` holds → every launch prints "already running" and exits immediately, and the user can never open it again without deleting the file by hand; ③ the Windows branch (`:543-548`) just `return true` with no guard at all.
- **Reproduction steps**: Exit normally once; `echo $$ > ~/.config/ripple/.ripple-instance` (fill in a live pid); launch again → it prints "already running" and exits immediately.
- **Suggested fix**: Use `OpenOptions.create_new(true)` for real O_EXCL; on Exit, verify the pid is our own before deleting the lock; add a `/proc/<pid>/cmdline` identity check to the liveness probe. Document the Windows side in the README or use a named mutex there instead.

### D-06 [medium] `can_draw_overlay` / `request_overlay_permission` are dead code, and the comments contradict the bridge behavior

- **Location**: `main.rs:181-191` (both commands always return false; the comment says "the frontend hides the status-bar lyrics settings item based on this"); `bridge.js:95-98` (JS hard-codes `canDrawOverlay: return true` and never calls Rust).
- **Symptom**: grep across all of `desktop/` finds no `invoke('can_draw_overlay')`; the commands are never called. The harm is that the comment is misleading: if someone later follows it and makes JS really call Rust, the false return would immediately wipe the whole lyrics feature from the settings page; and both commands are registered in `generate_handler!` (`:579-592`), exposing an interface with the opposite semantics.
- **Suggested fix**: Delete the two Rust commands and their registration and change the comment to "the JS bridge just returns true, there is no corresponding Rust command"; or make the bridge really forward and change Rust to return true.

### D-07~D-12 [low] The remaining six

| ID | Location | Problem | Suggestion |
|---|---|---|---|
| D-07 | `netease.rs:108-122` vs `:515-544` | The whitelist test rewrites the criteria itself without calling `Client::post`, and its wording is the opposite of production (it judges legitimate uppercase/query strings as invalid) — deleting the `..` check from production leaves the test green | Extract and share `is_safe_upstream_path`, and rewrite the expectation table with production's wording |
| D-08 | `netease.rs:145-152` | A dead code block that fetches `get_all(SET_COOKIE)` once and discards it, immediately followed by the real use at 153-159 | Delete lines 145-152 |
| D-09 | `capabilities/default.json:5,16-18` | `allow-set-ignore-cursor-events`/`allow-set-position`/`allow-outer-position` are granted to both main and lyric, but main does not need them | Group by capability, give `outer-position` only to lyric, and remove the other two |
| D-10 | `desktop/build-frontend.sh:79-98` | Only the `tauri.conf.json` version is synced, so Cargo.toml/Cargo.lock drift on the next release → the crash-log version no longer matches the installer | Also rewrite the Cargo.toml `[package]` version and refresh the lock |
| D-11 | `desktop/README.md:8,108-110,136-138` | "No unimplemented items" contradicts the same document's "media control TODO" and "system notifications not supported"; the landing page "released with 1.3.0" is stale (the lyric window was added in 1.3.3) | Replace with a concrete TODO list and change the landing page to 1.3.3 |
| D-12 | `main.rs:38`, `bridge.js:80-81` | The comment references a nonexistent `lyric.rs` (the actual lyrics logic is all in main.rs:199-488) | Change it to "see the 'lyric window' comment block in main.rs" |

> Desktop re-check confirms no problems with: the `AppHandle::eval` pitfall has not recurred (`:160-162` uses `get_webview_window("main").eval`); the camelCase `cbId`→`cb_id` mapping is correct; the weapi KAT vectors match character for character when independently recomputed with openssl/Python; the cookie `Arc<Mutex>` + tmp+rename persistence is correct; the eval JSON escaping has no injection; the bridge.js top bar's `data-tauri-drag-region="deep"` wording is correct (D-01 is the lyric window missing it); the key ACL entries are all present.

---

## 5. Summary and fix priority

### 5.1 Final conclusion on the status-bar lyrics problem (answering the user's core request)

1. **The root cause has been found, and it is in the crash log you provided yourself**: the 06:29 `Ripple-crash-*-lyric-redraw.txt` explicitly says `Expected: main Calling: JavaBridge` — the `Choreographer` frame callback is bound to the WebView's JavaBridge thread, every frame's `requestLayout` throws and is swallowed, hence "the data moves but the color is never painted", and only a line change goes through another main-thread path that occasionally paints one frame.
2. **The current source (18:51) has already fixed this root cause**: all 7 `scheduleTick()` entry points are inside `main.post`, and `frameCb` binds to the main thread. Having checked it line by line, A-01 is downgraded to "recurrence risk + hardening advice" and is no longer a current blocker.
3. **So the first thing to do now is not change code, it is verify the APK**: confirm whether the build installed on the phone is the one rebuilt after 18:51. The `killDueToPackageUpdate` in the exit-info plus the 11 back-to-back crash logs show repeated over-installs during that period, so what is being tested is very likely still the 06:29 old build.
4. **If the new package still reproduces**, investigate in this order (stop touching colors/durations/thresholds):
   - Look at `LogBridge`'s `timing diag`: if `draws` climbs together with `ticks` → the threading problem is solved, so switch to checking color visibility (but E-03's fallback bug makes inversion of the default purple ineffective);
   - If `draws` still does not climb → check which thread registers the callback in `postFrame()`, and per A-01's suggestion 1 delete the Choreographer branch and unify on the main-thread Handler;
   - At the same time fix the three frontend chains E-01/E-02/E-05 (theme switch does not re-push, the master switch does not clear the screen, background pause does not push playing=false); each of these can independently produce "it looks like it is not filling / cannot be turned off".

### 5.2 Whole-project fix priority (Top 10)

| Priority | Item | One-line action |
|---|---|---|
| 0 | A-01 | **Verify the APK build time first**, then decide whether to touch the native threading code |
| 1 | E-01 / E-02 | Add `syncSbOverlay()` to `applyTheme()` and the `karaokeLyric` branch, and fold the master switch into sig and the fill argument |
| 2 | E-03 / E-04 | Move the brightness fallback before inversion and test only the original color; do not eat the inversion result or the user's chosen dark color |
| 3 | E-05 | Add `pushSbProgress()` (with force) to `Player.on('state')` so a background pause reaches native |
| 4 | S-01 | Move the `epochAtStart` sampling point before `https.request` to stop the login session resurrecting after logout |
| 5 | D-02 | Add `setLyricTiming` to the desktop bridge, or state in the README that background extrapolation is unsupported |
| 6 | D-01 | Add `data-tauri-drag-region="deep"` to the lyric window's `<div id="wrap">` to honour the "draggable" promise |
| 7 | A-06 / A-05 | Initialise `show()` from lastText and `setSelected(true)`, fixing the blank reopen and non-scrolling long lines |
| 8 | E-06 / E-07 / D-03 / D-04 | A migration flag to distinguish user settings; flush rAF-merged writes when hidden; desktop position coordinate units and restore-default-position |
| 9 | S-02 / D-05 / D-06 + the various low items | Test name not living up to its name, single-instance lock, dead commands, CI path typos, comment/doc number sync |

### 5.3 Review boundary notes

- The Java layer is source-level static analysis (no JDK / Android SDK locally), not compile-verified; the key conclusions are all corroborated by real-device crash logs plus line-by-line call-chain verification.
- The desktop is a pure static review (the local cargo 1.75 offline cache is missing `adler2 v2.0.1`, so `cargo check --offline --locked` cannot run), with no compositor environment, so the real behavior of `transparent` / `always_on_top` / dragging is not measured (the CHANGELOG records this honestly). D-01/D-02 are source-level confirmations (the attribute/method really is missing) and do not depend on runtime verification.
- The server baseline `bash tests/run.sh` measured 169/169 all green; `scripts/check-manifest-consistency.js` passes fully.
- Of the 11 frontend items, H-01/H-02/M-01 were re-checked against the source by the team lead and hold; the rest come from the parallel review and were not verified one by one on a real device.
- All sub-agent drafts are saved in this directory as `_draft_1.3.3_*.md`; this file is the formal report after consolidation and re-check.
