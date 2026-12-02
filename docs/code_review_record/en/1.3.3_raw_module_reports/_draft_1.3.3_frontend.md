# Ripple 1.3.3 Frontend Code Review (draft)

- **Review target**: `/sdcard/DSHBox/ripple`, the `app/` source directory (`version.json` = 1.3.3 / 133; the working tree has uncommitted changes relative to tag `v1.3.2`, and this review covers exactly that batch of 1.3.3 changes)
- **Scope**: `app/js/*.js` (app.js 8137 lines, store.js 903, player.js, netease.js, lyricfill.js, lrc.js, perf.js, log.js, qrcode.js, version.js), `app/css/*.css`, `app/index.html`, `app/sw.js`
- **Read-only**: no source was modified. `android/app/src/main/assets/www/` is the packaged copy and was not reviewed again as required; the native Java layer was used only to check the bridge contract, not as a review target.
- **Focus**: the status-bar lyric chain (`pushSbProgress` / `setLyricTiming` / `setLyricProgress` / `sbFill` / `sbColor` / `sbBg` / the dark-mode inversion switch / the `store.js` default-value migration).
- **Conclusion**: **11 items** found (2 high, 5 medium, 4 low). **The most serious are "the dark-theme inversion switch has no effect on the status-bar overlay" and "after the master switch is turned off the status-bar overlay keeps coloring"** — both belong to the user-reported "the switch will not turn off / inversion does nothing" class, and both point at specific lines.

---

## 1. High priority (high)

### H-01 [high] Overlay colors are not recomputed when the theme changes: the `sbInvert` / `sbFillInvert` inversion switches have no effect at all after a theme switch

- **Location**:
  - `app/js/app.js:248-274` `applyTheme()` — it calls only `refreshSystemBars()` and `applyKaraokeSwitches()` (line 266), and **never calls `applySbOverlay()` / `syncSbOverlay()`**.
  - `app/js/app.js:6354-6356` — whether the overlay inverts is computed on the spot inside `applySbOverlay()` from `resolvedTheme() === 'dark'`:
    ```js
    const darkNow = resolvedTheme() === 'dark';
    const pushColor = (darkNow && s.sbInvert) ? invertHex(s.sbColor || '#FFFFFF') : (s.sbColor || '#FFFFFF');
    let pushFill = (darkNow && s.sbFillInvert) ? invertHex(s.sbFillColor || '#b3a2ff') : (s.sbFillColor || '#b3a2ff');
    ```
  - All three theme-switch entry points go only through `applyTheme()`: `app.js:4964-4968` (top bar / side bar `cycleTheme`), `app.js:5684-5690` (settings page `#themeSeg`), `app.js:219-224` + `app.js:5950-5960` (system theme change / return to foreground).
  - The only general entry point that calls `syncSbOverlay()` is `syncSettingsUI()` (`app.js:4767`), and the theme-switch path does not go through it.

- **Problem**: the comment on lines 262-265 of `applyTheme()` explicitly says "when the theme changes the coloring colors must be recomputed … previously there was no call here, so after switching themes the coloring color did not change and the user could not see the inversion they enabled" — but it only added **web lyric coloring** (`applyKaraokeSwitches`) and missed the **status-bar overlay**. The overlay's inversion is computed in `applySbOverlay()`, and although the signature `sig` (`app.js:6384-6385`) contains `pushColor`/`pushFill`, a theme switch never triggers that function at all, so no cross-bridge call happens and the overlay keeps the colors computed for the previous theme. This is exactly the user-reported "clicking the dark-mode inversion switch does nothing". Moreover, the very problem `applyKaraokeSwitches()` fixes inside `applyTheme()` is the same class, which shows the author knew the pattern and simply missed one place.

- **Reproduction steps**:
  1. Settings → Appearance → Theme, choose "Light".
  2. Enable the status-bar lyrics (`sbLyric=true`), open "auto-invert in dark mode" in the overlay adjustment panel's color picker, and pick a text color (e.g. pure white #FFFFFF).
  3. Switch to the "Dark" theme.
  4. Symptom: the web lyric coloring inverts as expected, but the status-bar overlay text is still white (`sbInvert` should have inverted it to black under the dark theme). The overlay only inverts after you touch any setting again (triggering `syncSettingsUI()`) or restart the app.

- **Suggested fix**: in `applyTheme()` (around `:266`), add a `syncSbOverlay()` call after `applyKaraokeSwitches()` (it recomputes `pushColor`/`pushFill` for the current theme and relies on `sig` idempotence to decide whether to cross the bridge); or call it uniformly at the three theme-switch entry points. Do not call `applySbOverlay()` directly without checking the `sbLyric` switch, otherwise an overlay that was turned off gets brought back up — just use the existing `syncSbOverlay()` (`app.js:6611`).

### H-02 [high] After the "karaoke coloring" master switch is turned off, the status-bar overlay keeps showing coloring (sig does not include the switch, so nothing is re-pushed at the moment of switching off)

- **Location**:
  - `app/js/app.js:6036-6041` the `karaokeLyric` branch inside `onSettingChange()`: it calls only `applyKaraokeSwitches()` / `syncKaraokeColorRow()` / `renderNPOpt()` / `syncLyric(true)`, and **never calls `applySbOverlay()` or `syncSbOverlay()`**.
  - `app/js/app.js:6479-6491` `pushSbProgress()` does already block subsequent progress pushes with `!S().karaokeLyric`.
  - `app/js/app.js:6384-6385` the overlay cross-bridge signature `sig = [locked, pushColor, sbSize, sbAlpha, sbX, sbY, sbBold, sbShadow, sbFill, pushFill].join('|')` — **does not include `karaokeLyric`**.

- **Problem**: the code comment (`:6474-6477`) says "previously only sbFill was checked, and the master switch added in 1.3.3 has no effect on the status-bar overlay … after the user turns karaoke coloring off, the status-bar line still colors, which looks like a broken switch". This fix **only stops new progress pushes** (`:6479` returns directly) and does not handle **the frame already painted on the overlay**: when the master switch is turned off, `sig` does not change because it does not include `karaokeLyric`, so `applySbOverlay()` is not triggered, the native side's `fillProgress` stays true and `progress` freezes at the moment of switching off (usually 0.3~0.9), and the overlay keeps showing the old half-colored state. The user turns the master switch off, the web's three-line lyric coloring disappears, yet the status-bar line stays frozen half-colored — still the "cannot turn it off" impression.

- **Reproduction steps**:
  1. Enable the status-bar lyrics + fill with progress + karaoke coloring, and play a song that has lyrics.
  2. Play to the middle of some line, then go into settings and turn the "karaoke coloring" master switch off.
  3. Symptom: the coloring of the expand/collapse lyrics on the playback page disappears immediately, while the status-bar overlay keeps the coloring from the moment of switching off (and never changes again), until the line changes, the track changes, or the overlay is manually reopened, before it returns to a solid color.

- **Suggested fix**: in the `k==='karaokeLyric'` branch of `onSettingChange()` (`:6036-6041`), add a call to `syncSbOverlay()`; and fold `karaokeLyric` into `applySbOverlay()`'s `sig` (`:6384`) and into the `fill` argument passed to the native side (`:6394` becomes `String(!!(s.sbFill && s.karaokeLyric))`), so that turning the master switch off immediately triggers one cross-bridge call that resets the overlay to a solid color.

---

## 2. Medium priority (medium)

### M-01 [medium] The fill-color brightness fallback overrides the `sbFillInvert` inversion result: with the default purple, enabling inversion under the dark theme equals not enabling it

- **Location**: `app/js/app.js:6356` (inversion first), `:6378-6383` (brightness fallback):
  ```js
  let pushFill = (darkNow && s.sbFillInvert) ? invertHex(s.sbFillColor || '#b3a2ff') : (s.sbFillColor || '#b3a2ff');
  ...
  const fillLum = hexLuminance(pushFill);
  if (fillLum < 0.12) { ...; pushFill = DEFAULTS_SB_FILL; }   // DEFAULTS_SB_FILL = '#b3a2ff'
  ```
  The constant is defined at `app/js/app.js:26`.

- **Problem**: the inverse of the default fill color `#b3a2ff` is `#4C5D00` (measured relative luminance **0.0937**), which is below the fallback threshold **0.12**, so `pushFill` is immediately changed back to `#b3a2ff`. Result: with `sbFillInvert` enabled under the dark theme, the color pushed to the overlay is exactly the same as with it disabled — this switch **never works** for the default color. This is not an edge case: the default value is this purple, so the inversion is bound to be swallowed by the fallback. The fallback's intent (blocking pure black `#000000`) is fine, but it hits a legitimate inverted dark purple by mistake, which is "fix one bug, introduce another". Like H-02, it falls under the user-reported "inversion switch does not work".

- **Reproduction steps**:
  1. On the light theme, keep the fill color at the default purple, and enable the status-bar lyrics + fill with progress.
  2. In the fill-color picker, enable "auto-invert in dark mode" and save.
  3. Switch to the dark theme (note: because of H-01, you also need to touch any setting again before the overlay is really re-pushed).
  4. Symptom: in the log, the `fillColor` pushed by `overlay apply` before and after is `#b3a2ff` both times (you can look directly at the log at `app.js:6398` and at `fillColor` in the native `reportTiming()`), so the inversion never happened.

- **Suggested fix**: change the brightness fallback from "an indiscriminate check on the final `pushFill`" to "a check only on the user's actively chosen **original color**, performed before inversion": first check `s.sbFillColor` with `hexLuminance < 0.12` to decide whether to fall back to the default color, and only then apply the inversion; or exempt the inverted color from the fallback (for example, record an `inverted` flag and let the inversion result skip the brightness fallback). The threshold itself should also be recalibrated — 0.12 kills a whole class of dark but clearly distinguishable colors.

### M-02 [medium] A user-chosen dark fill color is silently replaced with purple, which conflicts with the store v5 migration's "respect the user's choice" wording

- **Location**: `app/js/app.js:6378-6383` (runtime fallback); `app/js/store.js:313-317` + `tests/store-migrate.test.js:334-339` (when schema≥5 the requirement is explicitly to **respect** the `#000000` the user stored).

- **Problem**: `applySbOverlay()` replaces any `pushFill` with luminance < 0.12 by `#b3a2ff`. Yet the `SB_COLORS` presets include pure black `#000000` (`app.js:6665`), and the color picker can pick any dark color. The user picks black, the panel shows black (`renderSbTune` uses `s.sbFillColor`), and the overlay is purple — a pure "the setting does not take effect". What is more contradictory is that `store.js`'s v5 migration and its test specifically guarantee that "a user with schema=5 who stored `#000000` must keep it as-is": it is respected in memory and then overridden when pushing to the overlay, so the two sets of logic fight each other, and triage easily misjudges it as a migration failure.

- **Reproduction steps**:
  1. Overlay adjustment panel → fill color → pick the preset "Black" `#000000` (or any very dark color in the picker).
  2. The panel's hex shows `#000000`, but the overlay fill is purple `#b3a2ff`.
  3. Compare with `tests/store-migrate.test.js:334-339`: a schema=5 `#000000` is asserted by the test as "must be kept", yet the runtime replaces it.

- **Suggested fix**: change it together with M-01: let the brightness fallback target only "historical bad values that the migration did not clean up", or fire only when `sbFillColor` is an explicitly known old value (`#000000`/`#7DE3D0`), and do not also override the color the user actively picked right now; or at least give the user a log line/toast when the fallback fires saying "this color is too dark and was temporarily replaced with purple", instead of silently changing the value.

### M-03 [medium] When paused from the notification shade in the background, `playing=false` is not pushed to the overlay and the fill progress keeps extrapolating to full

- **Location**:
  - `app/js/app.js:2200-2227` the `Player.on('state')` callback: it calls only `reportPlaying()` / `pushMediaState()` / `rememberProgress()` etc., and **has no `pushSbProgress()`**.
  - `app/js/app.js:6536-6540`: the `playing` state is part of `sig`, and it is pushed to the native `setLyricTiming(..., playing)` only when `pushSbProgress()` is called.
  - In the foreground a per-second ticker covers this (`app.js:168-177`, line 175); in the background the ticker is `clearInterval`ed (`app.js:186-189`), and `Player._loop()` also stops emitting `emit('time')` when `!playing` (`player.js:842-843`).

- **Problem**: the pause event's callback chain does not lead to `pushSbProgress()`. In the foreground the `playing=false` push is delayed by at most 1 second (the ticker), but after switching to the background the ticker stops and the time event is no longer emitted either, so pausing from the system notification shade means `playing=false` **never reaches the native side**. The native `setTiming`'s `timingPlaying` stays true and keeps extrapolating with `lineDur` (the native `LyricOverlay.pushFrame`'s `!timingPlaying` freeze branch never gets entered), so the progress climbs all the way to 1 — the user pauses, then looks back at the status bar and the lyric fill has already gone full, inconsistent with the playback state.

- **Reproduction steps**:
  1. Enable the status-bar lyrics + progress fill, start playback, and switch the app to the background.
  2. Tap "Pause" in the notification shade.
  3. Symptom: the status-bar overlay's fill keeps slowly advancing to full and does not stop (the native side never received `playing=false`). Only about 1 second after returning to the foreground does the ticker correct it.

- **Suggested fix**: explicitly call `pushSbProgress()` once in the `Player.on('state')` callback (`app.js:2200-2227`); since the `sig` deduplication may swallow a push of the same value, consider giving `pushSbProgress` a `force` parameter (or clearing `_sbTimingSig` once separately) to make sure the paused state is always pushed down. It would be safer still to proactively push `playing=false` once before switching to the background.

### M-04 [medium] The v1→v2 migration unconditionally re-enables an `sbFill` the user deliberately turned off

- **Location**: `app/js/store.js:228-232`:
  ```js
  if (fromVersion < 2) {
    if (saved.sbFill === false || saved.sbFill === undefined) {
      out.sbFill = true;
    }
  }
  ```

- **Problem**: the comment (`:221-227`) already admits "there is no way to distinguish 'the user never touched it' from 'the user deliberately turned it off'" and chooses to "force it on for this one upgrade". The cost: an old user who deliberately turned fill off on 1.3.2 (`sbFill` defaulted to false) finds it silently turned on the first time they start 1.3.3 — users really did hit "I clearly turned it off, why is it on again". The version number guarantees this happens only once, but it is still a **real user setting being overwritten**, and it is inconsistent with the principle "a migration only fixes old defaults and respects the user's choice" (which v2→v3/v4→v5 all follow): only v1→v2 broke the rule.

- **Reproduction steps**:
  1. Keep a save from 1.3.2 (schema=1, `sbFill=false`) where the user manually confirmed `sbFill` is off.
  2. Upgrade to 1.3.3 and start it.
  3. Symptom: after `Store.load()`, `settings.sbFill` becomes `true` (`tests/store-migrate.test.js:74-89` pins exactly this behavior as the expectation).

- **Suggested fix**: free up an independent flag (such as `sbFillUserSet`) to distinguish "the user changed it" from "never touched", and have the migration fill in only the latter; if you do not want a new field, at least show a one-time note after the migration saying "the new version enables lyric fill by default; turn it off in settings if you do not need it", instead of silently overriding. When changing this, update the expectations in `tests/store-migrate.test.js:74-89` accordingly.

### M-05 [medium] `Store.set()`'s rAF frame-coalesced write: if the screen locks right after the first frame is queued, that batch of settings is only persisted after returning to the foreground (and is lost if the process is killed)

- **Location**: `app/js/store.js:534-543`:
  ```js
  set(key, val) {
    this.state.settings[key] = val;
    if (this._saveRaf) return;
    const run = () => { this._saveRaf = 0; this.save(); };
    const hidden = ... document.hidden ...;
    this._saveRaf = (!hidden && typeof requestAnimationFrame === 'function')
      ? requestAnimationFrame(run) : setTimeout(run, 0);
  }
  ```

- **Problem**: `hidden` is checked only on the **first** `set`, and later `set` calls return directly as soon as `_saveRaf` is non-empty. If the first batch of `set` calls is queued into `requestAnimationFrame` and the user then locks the screen (the WebView pauses rAF), the callback never runs; and if further setting changes come in at that point (even with `document.hidden` already true), they are skipped too because `_saveRaf` was never cleared. The comment (`:525-532`) claims "when the page is hidden fall back to setTimeout (at least it is guaranteed to run)", but that fallback has no effect on "a rAF batch already queued" — the write only happens once rAF resumes after returning to the foreground. In the typical "set it and immediately lock the screen" scenario, such as a sleep timer, a process reclaim during that window loses the setting.

- **Reproduction steps**:
  1. In settings, change a value (triggering `Store.set`, which queues a rAF).
  2. Before the next frame arrives (within about 16ms; automation or a weak device can widen the window), immediately lock the screen / switch to the background.
  3. Symptom: that batch of changes is not persisted right away; `localStorage` still holds the old value until the app returns to the foreground. If the system kills the process in between, the change is lost permanently.

- **Suggested fix**: on the `visibilitychange` to hidden, check `_saveRaf`, and if it is set, `cancelAnimationFrame(_saveRaf)` and switch to `setTimeout(run,0)` to write immediately; or have `set()` re-choose the scheduling method from the latest `document.hidden` every time, and actively flush the previous batch when it detects the switch from rAF to setTimeout.

---

## 3. Low priority (low)

### L-01 [low] A diagnostic blind spot in status-bar fill: when every call is blocked by "overlay not ready", `reportSbDiag()` never logs anything

- **Location**: `app/js/app.js:6588` `if (!_sbDiag.skip && !_sbDiag.dedup && !_sbDiag.send) return;`; the counters are at `:6469-6472` (`enter` / `noBridge` / `notReady`), but the reset is at `:6606-6607`.

- **Problem**: when `pushSbProgress()` is blocked at "no bridge / not ready" it only bumps `noBridge`/`notReady`, not `skip`/`dedup`/`send`. And `reportSbDiag()` looks only at the latter three and returns directly when they are all 0. So "the overlay is on but `_sbNativeReady=false` and progress has never been pushed at all" — the failure that most needs diagnosis — produces not a single `fill diag` line in the log, which contradicts the function's design goal of "making every stage's counters visible" (`:6566-6572`) and misdirects triage.

- **Reproduction steps**: because permission was never granted, `showLyricOverlay` throws (`:6399-6400`, `_sbNativeReady` stays false) while `sbLyric=true`; play for more than 8 seconds. Symptom: no `fill diag` appears even though `enter`/`notReady` keep climbing.

- **Suggested fix**: change the condition to `if (!enter && !skip && !dedup && !send) return;`, so that `notReady`/`noBridge` alone can also trigger the summary.

### L-02 [low] The overlay adjustment panel's fill-color fallback is hard-coded to the old default `#7DE3D0`, inconsistent with the current default `#b3a2ff`

- **Location**: `app/js/app.js:6707-6708`, `app/js/app.js:6801`: `s.sbFillColor || '#7DE3D0'`; compare `app/js/store.js:73`'s `DEFAULTS.sbFillColor = '#b3a2ff'` and `app.js:26`'s `DEFAULTS_SB_FILL`.

- **Problem**: `#7DE3D0` is the old default color from 1.3.2 (light cyan — exactly the one the comment at `:64-72` says was replaced because "its lightness is too close to white text so the fill is invisible"). When `sbFillColor` becomes an empty string due to dirty data, the panel shows/opens the old mint color while the actual push uses `#b3a2ff` (`:6356`), so the panel and the overlay disagree. This is the classic "one default value copied into several places, each going its own way".

- **Reproduction steps**: manually set `sbFillColor` in the save to `""`, open the overlay adjustment panel; the fill-color dot shows `#7DE3D0` while the overlay shows `#b3a2ff`.

- **Suggested fix**: use `DEFAULTS_SB_FILL` (or `DEFAULTS.sbFillColor`) as the fallback in all three places; `app.js:6662-6666`'s `SB_COLORS` can stay as the enumeration.

### L-03 [low] `_pickTarget = key` is assigned twice in `openColorPicker()`

- **Location**: `app/js/app.js:6896-6897`:
  ```js
  _pickTarget = key;
  _pickTarget = key;
  ```

- **Problem**: harmless but an obvious copy-paste leftover that adds maintenance noise.

- **Suggested fix**: delete one of the two lines.

### L-04 [low] In `onSettingChange()` the playback settings panel's `karaokeLyric` switch is not synced to the aria/visibility of the settings page's master switch (switch state is maintained in two separate places)

- **Location**: `app/js/app.js:3129-3134` (the settings page `karaokeLyric` switch), `app.js:6036-6041` (the `onSettingChange` unified entry point), `app.js:3335-3349` (the playback settings panel's switch click handler).

- **Problem**: `karaokeLyric` has one switch on the settings page (`#optSheet`'s `data-optsw`) and another in the playback settings panel (`renderNPOpt`'s `optSwitch('karaokeLyric')`). Tapping the switch in the panel updates only the panel itself (`syncOptSheet()`, `app.js:3347`); although `onSettingChange` calls `renderNPOpt()` to sync back to the playback page, the settings page's copy depends on the next `syncSettingsUI()`. When switching quickly back and forth between the two panels, one switch's visual state can lag behind `S().karaokeLyric`. This is a state-consistency hazard with very small impact.

- **Reproduction steps**: turn "karaoke coloring" off in the playback settings panel, then look at the same switch on the settings page without re-entering it (if the DOM is cached), and it may still show the previous state.

- **Suggested fix**: have the `karaokeLyric` branch of `onSettingChange()` call `syncSettingsUI()` once (it already walks `[data-set]` to sync `.on`/`aria-checked`), so that no panel has to maintain its own copy of the display state.

---

## 4. Notes and excluded items

- The following high-priority problems from earlier 1.2.x/1.3.0 reports have been re-checked this round and confirmed **genuinely fixed**, so they are not listed again: the scan-code `803` whitelist (`netease.js` `codeOk`), the `qrcode.js` version info block, search hot-item delegation, Esc closing dialogs, seamless prefetch, `load()` not resetting `currentTime`, `restoreLocal`'s single bad record, and the `sw.js` token script not taking over.
- In `lyricfill.js`, `lineProgress` / `lineSpan` / `estimateLineDur` all compute "this line's duration" on the same basis (`lineSpan` reuses `lineProgress`'s compromise algorithm); the earlier root cause of "web coloring duration disagreeing with native extrapolated duration" is fixed; no new problems were found in `lrc.js`'s deduplication and nearest-neighbor translation matching.
- No real-device run verification was done this round; every conclusion about how the native overlay finally renders rests on "the frontend code path + a static check of the native bridge contract", and the reproduction steps of the corresponding items name the log points you can observe directly (such as `overlay apply` at `app.js:6398` and `fillColor` in `LyricOverlay.reportTiming()`).
