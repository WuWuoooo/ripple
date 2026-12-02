# Ripple 1.3.3 Desktop (Tauri 2 + Rust) Code Review · Draft

- Review time: 2026-11-24
- Review scope: `desktop/src-tauri/src/{main.rs,lib.rs,netease.rs,weapi.rs}`, `capabilities/default.json`, `tauri.conf.json`, `Cargo.toml`, `desktop/bridge.js`, `desktop/build-frontend.sh`, `desktop/lyric.html`, `desktop/README.md` / `README_en.md`
- Method: line-by-line static review + source cross-check (tauri 2.12.7 offline registry) + independent recomputation of the weapi KAT vectors; read-only throughout, no source modified
- Toolchain status: local cargo is 1.75.0; `cargo check --offline --locked` cannot complete because the cache is missing `adler2 v2.0.1`, so **this round is a purely static review and no compile/run verification was done**
- 12 items in total: high 2, medium 4, low 6; no blockers

---

## D-01 [high] The standalone lyric window's "draggable when unlocked" was never implemented: there is no drag region in the page at all

**File/Line**
- `desktop/src-tauri/src/main.rs:209` (the comment claims "unlocked | draggable … data-tauri-drag-region drag")
- `desktop/src-tauri/src/main.rs:286-319` (the builder chain of `ensure_lyric_window` contains no drag-related setting at all)
- `desktop/lyric.html:114-115` (the body holds only `<div id="wrap"><span id="t" class="idle">Ripple</span></div>`, and the whole file has no `data-tauri-drag-region` attribute)
- `desktop/README.md:124` (the feature comparison table explicitly says "unlocked | draggable")

**Problem**
Dragging in Tauri 2.12.7 is driven entirely by `isDragRegion(composedPath)` in `tauri/src/window/scripts/drag.js`: it walks the event path looking for a `data-tauri-drag-region` attribute, returns false when it finds none, and the window does not respond to that drag. This project's lyric window sets nothing on the builder and writes no such attribute on any page element either, so **dragging the lyric window with the mouse has exactly the usual effect, which is none** (only the window manager's own Alt+drag can move it). This is not a "Linux has no compositor" environment problem; the code path is missing — README lists "draggable" as an implemented feature, so the feature promise does not match the implementation.

**Reproduction steps**
1. Start the desktop app and turn on the status-bar lyrics (the standalone lyric window appears).
2. Confirm the lyric window is unlocked (Rust has not called `set_ignore_cursor_events(true)`).
3. Press and hold the lyric text with the left mouse button and drag.
4. Actual: the window does not move at all; only after releasing, and then using the WM's Alt+left button, can it be moved.

**Suggested fix**
Add the attribute to the container element in `desktop/lyric.html`, and it must use the `deep` value (when the click lands on the `<span id="t">` child, a bare attribute stops working because `el !== composedPath[0]`; see tauri 2.12.7 `drag.js:55-70`):
```html
<div id="wrap" data-tauri-drag-region="deep"><span id="t" class="idle">Ripple</span></div>
```
The locked state needs no extra JS check — `main.rs:315/383` already uses `set_ignore_cursor_events(true)` to make the whole window click-through, so dragging naturally cannot happen there. After the change, fix the comment wording at main.rs:209 to match.

---

## D-02 [high] The desktop bridge has no `setLyricTiming`: the "background karaoke real-time fill" that 1.3.3 focused on fixing falls straight back to the broken path on desktop

**File/Line**
- `desktop/bridge.js:150-153` (only `setLyricProgress` is implemented; a grep of the whole file finds no `setLyricTiming`)
- `app/js/app.js:6511-6555` (`hasTiming = typeof N.setLyricTiming === 'function'`, and only when it is true does the code take the time-extrapolation path)
- `app/js/app.js:6557-6560` (the else branch falls back to per-frame `setLyricProgress`)
- Comparison: `android/app/src/main/java/com/ripple/app/HttpBridge.java:440-441` (already implemented on Android)

**Problem**
To fix "after switching to another App the page is throttled in the background and the progress push stalls, so a line fills up instantly once it finishes", the 1.3.3 frontend added the `setLyricTiming(progress, lineDur, rate, playing)` anchor point plus a native time-extrapolation protocol, and Android has already implemented it. On desktop, a standalone always-on-top lyric window's **main use case is precisely "watching while you are in some other program" (main.rs:200-202's own design note)**, yet bridge.js provides no such method, so the frontend always takes the fallback per-frame push. Once you switch away, the main window's rAF pauses and the ticker gets `clearInterval`ed, so the progress pushes collapse, and what the user sees is exactly the "the color fills up all at once and only moves when the line changes" that 1.3.3 set out to eliminate. README.md:101 nonetheless lists both "karaoke line-by-line coloring" and "standalone always-on-top lyric mini-window" as "fully working".

**Reproduction steps**
1. On desktop, enable the status-bar lyrics + "fill with progress".
2. Play a song that has lyrics, and send the main window to the background (minimize it or click into another program).
3. Watch the coloring in the always-on-top lyric window: the progress no longer advances smoothly; it sits still for a long time, then jumps to full in one step, and only the next line starts moving.
4. Compare with Android on the same version and the same song, where the coloring advances smoothly with playback.

**Suggested fix**
Add `setLyricTiming(progress, lineDur, rate, playing)` to `bridge.js` and forward it to a new Rust command, with the Rust side applying `LyricOverlay.setLyricTiming`'s extrapolation logic (local interpolation over `lineDur`/`rate`/`playing`, re-anchoring on each new anchor point) to drive `push_lyric_state`; or state plainly in README that "the desktop build does not support real-time background extrapolation, so the coloring stutters after you switch away", and stop claiming it is equivalent to Android.

---

## D-03 [medium] Lyric window position units are mismatched: physical pixels are saved but treated as logical pixels on restore, so on HiDPI the window drifts further with every drag

**File/Line**
- `desktop/src-tauri/src/main.rs:307-309` (`builder.position(x as f64, y as f64)`)
- `desktop/src-tauri/src/main.rs:252-269` (`read_lyric_pos` / `save_lyric_pos` read and write the integers as-is)
- `desktop/lyric.html:241-250` (`win.outerPosition()` takes the coordinates, and `Math.round(x/y)` is invoked directly)

**Problem**
Checking the tauri 2.12.7 source at `webview_window.rs:859-863`: `WebviewWindowBuilder::position(x, y)` is explicitly in **logical pixels**, while at `webview_window.rs:1829` the `outer_position()` returns **PhysicalPosition\<i32\>** (physical pixels). The JS side at `lyric.html:243` receives physical coordinates, writes them into `lyric-pos.json` without converting through `scaleFactor()`, and the next `ensure_lyric_window` hands them down as logical coordinates again. On a screen scaled to 150%/200%, every drag multiplies the window coordinates once more, and after a few drags the window runs off the screen. README.md:131 claims "position persistence | lyric-pos.json under the config directory", but the persistence is actually broken.

**Reproduction steps**
1. Set the Windows display scale to 150% (or use a macOS Retina display).
2. Open the lyric window and drag it somewhere in the middle of the screen.
3. Close the lyric window and open it again, or restart the app.
4. Actual: the window appears at roughly 1.5 times the coordinates; repeat a few times and it disappears entirely.

**Suggested fix**
Unify the units: in `lyric_save_pos` (main.rs:478), convert the incoming physical coordinates to logical ones with `app.get_webview_window(LYRIC_WINDOW).scale_factor()` before saving; or in `lyric.html:243` call `win.scaleFactor()` first and convert the `outerPosition()` result to logical coordinates before reporting. Pick one of the two, and add a regression note covering multiple scale factors.

---

## D-04 [medium] "Restore default position" in settings does nothing for an existing lyric window, and the old position file is not deleted

**File/Line**
- `app/js/app.js:6815-6819` (reset branch: `S().sbX = -1; S().sbY = -1; Store.save(); applySbOverlay();`)
- `desktop/src-tauri/src/main.rs:358-363` (writes `"-1"` into `guard.x/y` as if it were a legal value)
- `desktop/src-tauri/src/main.rs:371-385` (creates the window only when `!guard.window_ok || 窗口不存在`; when the window already exists it only syncs ignore-cursor-events and pushes state, **never moving the window**)
- `desktop/src-tauri/src/main.rs:307-309` (the position is read only once, when `ensure_lyric_window` creates the window)

**Problem**
The frontend's "restore default position" means setting sbX/sbY to -1 so the native side returns to the default position. On desktop, receiving -1 only writes it into `LyricState.x/y`; it performs no `set_position` on the lyric window that **already exists**, nor does it delete `lyric-pos.json`. Result: the user clicks the button, gets the "default position restored" prompt, and the lyric window stays exactly where it was; after an app restart `read_lyric_pos` reads the old file again and it is back at the old position. This is a functional bug of the "the UI clearly reports success while nothing actually happened" kind.

**Reproduction steps**
1. Drag the lyric window into a screen corner (this writes `lyric-pos.json`).
2. Open the lyric adjustment panel, click "restore default position", and see the toast "default position restored · centered below the status bar".
3. Actual: the window is still in the corner; quit the app and restart, and it is still in the corner.

**Suggested fix**
In `lyric_overlay_show`, when x/y changes from >=0 to <0 (or when the frontend explicitly passes force): delete `lyric-pos.json`, and `win.set_position(...)` the existing window back to the default position; also mind the coordinate-unit conversion from D-03.

---

## D-05 [medium] The single-instance guard does not live up to its name: it does not use O_EXCL, it does not delete the lock on exit, and once a pid is reused it refuses to start forever

**File/Line**
- `desktop/src-tauri/src/main.rs:506-530` (`acquire_single_instance`)
- `desktop/src-tauri/src/main.rs:532-541` (`kill(pid, 0)` probing)
- `desktop/src-tauri/src/main.rs:595-616` (the `RunEvent::Exit` branch never deletes the lock file)
- `desktop/src-tauri/src/main.rs:501` (comment: "create with O_EXCL instead of a file lock")

**Problem**
Three real problems:
1. **The comment does not match the implementation**: the code uses `std::fs::File::create(&lock)` (`OpenOptions`' write+create+truncate), not O_EXCL. When two processes both read a stale pid (or the file does not exist yet), both can create successfully and write their own pid, so the "only possible in an extreme race" the comment claims is in fact wide open.
2. **A normal exit does not clean up the lock**: `.ripple-instance` stays in the config directory forever. Pids are a finite resource and are inevitably reused on a long-running system; once the pid in the file happens to be assigned to another live process, `kill(pid, 0) == 0` holds, and Ripple prints "already running" and `exit(0)` on every start, **so unless the user deletes the file by hand the app can never be opened again**.
3. `kill(pid, 0)` returns -1 (EPERM) for a process that exists but belongs to another user, and that gets treated as "dead", letting a second instance through (a minor impact in the single-user desktop case).

**Reproduction steps**
1. Start and exit Ripple normally once, then look at the pid still stored in `~/.config/ripple/.ripple-instance` (on Windows, `%APPDATA%\ripple`).
2. Replace the file contents with the pid of some unrelated process that is guaranteed to be alive, e.g. `echo $$ > ~/.config/ripple/.ripple-instance`.
3. Start Ripple again.
4. Actual: it prints "Ripple is already running" and exits immediately; the app cannot start.

**Suggested fix**
Actually implement O_EXCL with `std::fs::OpenOptions::new().write(true).create_new(true).open(&lock)`; in `RunEvent::Exit`, verify that the lock content is our own pid and then delete the file; when probing liveness, add an identity check such as `/proc/<pid>/cmdline` (Linux) to avoid misjudging a reused pid. On the Windows side `main.rs:543-548` simply `return true`, which amounts to no protection at all; README needs to say so, or use a named mutex instead.

---

## D-06 [medium] The two Rust commands `can_draw_overlay` / `request_overlay_permission` are dead code, and the comment contradicts what the bridge actually does

**File/Line**
- `desktop/src-tauri/src/main.rs:181-191` (both commands return `false`; the comment says "always false on desktop (there is no floating-window concept)" and "the frontend hides the status-bar lyric settings based on this")
- `desktop/bridge.js:95-98` (the JS side hard-codes `canDrawOverlay: return true` and `requestOverlayPermission: return true`, and **never calls the Rust commands at all**)

**Problem**
What the frontend actually gets is bridge.js's hard-coded `true` (which is correct: creating a window on desktop needs no permission), and the two commands in main.rs are never `invoke`d (a grep of the whole `desktop/` directory finds no `invoke('can_draw_overlay')` / `invoke('request_overlay_permission')`). The harm is that the comment is strongly misleading: if someone later follows `main.rs:182`'s comment "the frontend hides the status-bar lyric settings based on this" and changes the JS to really call the Rust commands, the `false` return will immediately wipe the entire lyric feature out of the settings page. On top of that, `generate_handler!` (main.rs:579-592) registers them as external commands, which amounts to exposing two interfaces whose semantics are the opposite of the UI's actual behavior.

**Reproduction steps**
1. Search `bridge.js` for the `canDrawOverlay` implementation and see the hard-coded `return true`.
2. Read the comment at `main.rs:182` — "always false on desktop, the frontend hides … based on this" — and comparing the two sides exposes the contradiction.
3. grep `desktop/` for `invoke('can_draw_overlay'`: the result is 0 — the command is never called.

**Suggested fix**
Pick one: delete both Rust commands and their registrations, and change the comment to "the JS bridge returns true directly; there is no corresponding Rust command"; or make bridge.js really forward to Rust, change the Rust return value to `true`, and update the comment accordingly.

---

## D-07 [low] The path-whitelist test rewrites the criterion itself, and its cases are the exact opposite of production, so it cannot catch a real regression

**File/Line**
- `desktop/src-tauri/src/netease.rs:108-122` (the production whitelist: `is_ascii_alphanumeric` allows uppercase, and `. ? = &` are allowed)
- `desktop/src-tauri/src/netease.rs:515-544` (the test body writes its own copy of `is_ascii_lowercase() || ...` and never calls `Client::post`)

**Problem**
The `ok` inside the test function `upstream_path_whitelist_rejects_traversal` is recomputed by the test itself from literals, so even if the production whitelist in `post()` is broken (for example `path.contains("..")` is deleted, or uppercase support is removed), this test still goes all green. Worse still, the test's criterion is the **opposite** of production: it classifies `A/uppercase` and `a?x=1` as "should not pass", while the production code explicitly allows uppercase and query strings — the comment in the production code (netease.rs:99-106) is precisely there to fix the old bug "uppercase R_SO was wrongly rejected", yet the test is still stuck on the old criterion. This is the same class of problem the comment at `weapi.rs:144-163` already criticizes itself for, "the test copies its own constants", which shows this round of test rework never reached netease.rs.

**Reproduction steps**
1. Delete the check at `netease.rs:109` for `path.contains("..")`.
2. Run `cargo test upstream_path_whitelist_rejects_traversal`.
3. Actual: the test still passes (it never calls `Client::post`), while a path containing `..` goes into `weapi::form` and is sent upstream.

**Suggested fix**
Extract the whitelist into a standalone function `fn is_safe_upstream_path(path: &str) -> bool` shared by `post()` and the test; rewrite the test's expectation table to the production criterion: `../user/level` and `a%2e%2e/b` are illegal, while `v1/resource/comments/R_SO_4_123` and `a?x=1` are legal.

---

## D-08 [low] `netease.rs::post` contains a purely dead code block

**File/Line**
- `desktop/src-tauri/src/netease.rs:145-152`

**Problem**
```rust
if let Some(lines) = res.headers().get_all(reqwest::header::SET_COOKIE).iter().next() {
    let _ = lines;
}
```
This block takes the first value of `get_all(SET_COOKIE)` once and then throws it away unchanged, while lines 153-159 immediately take `get_all` again in full for the real cookie merge. The former has zero effect on program behavior; it only makes a reader think there is some special handling here.

**Reproduction steps**
Static reading of lines 145-159 is enough to confirm it; deleting lines 145-152 changes nothing.

**Suggested fix**
Just delete lines 145-152 (together with the reference to this block in the now-outdated "merge line by line" comment on lines 143-144).

---

## D-09 [low] capabilities grant the main window permissions it never uses, violating least privilege

**File/Line**
- `desktop/src-tauri/capabilities/default.json:5` (`windows: ["main", "lyric"]`)
- `desktop/src-tauri/capabilities/default.json:16-18` (`allow-set-ignore-cursor-events` / `allow-set-position` / `allow-outer-position`)

**Problem**
`set_ignore_cursor_events` is always called directly from the Rust side (`main.rs:315/383`), and calls inside Rust are not subject to the frontend ACL; `set_position` is never called by the frontend; `outer_position` is used only in `lyric.html`. None of these permissions should be granted to the `main` window as well. This involves no file/network privilege, but the user explicitly cares about "permission configuration being too broad", so this one is a cleanup candidate.

**Reproduction steps**
1. Grep the whole `desktop/` directory for `setIgnoreCursorEvents` / `setPosition` / `outerPosition`: only `lyric.html:242` uses `outerPosition`; the rest are zero.
2. Compare with default.json:5, which grants those three permissions to both windows.

**Suggested fix**
Grant `allow-outer-position` to the `lyric` window only (group `windows` by capability), and remove `allow-set-ignore-cursor-events` / `allow-set-position` from the frontend ACL. Note: if the lyric window dragging is later switched to JS `startDragging` (see D-01), `allow-start-dragging` is already enabled, so nothing needs to be added.

---

## D-10 [low] The build script syncs only the tauri.conf.json version, so Cargo.toml/Cargo.lock drift

**File/Line**
- `desktop/build-frontend.sh:79-98` (rewrites only the `version` in `tauri.conf.json`)
- `desktop/src-tauri/Cargo.toml:3` (currently happens to be `1.3.3` as well)
- `version.json:3-4` (versionCode 133 / versionName 1.3.3, the single source of truth)

**Problem**
`build-frontend.sh` reads the version from `version.json` but syncs only `tauri.conf.json`. After the next release bumps `version.json` to 1.3.4 and the build is run, `tauri.conf.json` becomes 1.3.4 while `Cargo.toml` is still 1.3.3 and the package version in `Cargo.lock` is old too. The compiled artifact's `CARGO_PKG_VERSION`, crash logs, and Windows file version resource then disagree with the installer's version number, which easily leads to a misjudged version when triaging user reports.

**Reproduction steps**
1. Temporarily change `versionName` in `version.json` to `1.3.4`.
2. Run `bash desktop/build-frontend.sh`.
3. Observe: `tauri.conf.json` becomes 1.3.4, while `Cargo.toml:3` is still 1.3.3.

**Suggested fix**
In the same Python sync block, also rewrite `version = "<x>"` in `Cargo.toml` (matching only the `[package]` section) and run `cargo update -p ripple-desktop` or `cargo check` once so the lock file syncs; or, the other way round, let `tauri.conf.json` inherit the version from Cargo.

---

## D-11 [low] README's "Not implemented: there is currently nothing that should exist but does not" contradicts several statements in the document itself

**File/Line**
- `desktop/README.md:136-138` ("### ❌ Not implemented / At present there is no feature item that 'should exist but was not done'.")
- `desktop/README.md:108-110` (the feature comparison table in the same document says "media control | … | none (system tray / SMTC / MPRIS to do)")
- `desktop/README.md:169-178` (`notify` is always false; system notifications are explicitly unsupported)
- the corresponding paragraph in `desktop/README_en.md` (`### Not implemented` / `Nothing at present that "should exist but doesn't".`)
- also `README.md:8` / `README_en.md:9` say "current status: officially released with 1.3.0", but the current version is already 1.3.3 and the lyric window was only added in 1.3.3 (README.md:109 says so itself), so the first-screen status description is out of date.

**Problem**
The absolute claim "there are no unimplemented items" directly conflicts with at least three "to do / not supported" statements in the same document; adding the two capabilities actually missing per D-01 and D-02, the user is misled into thinking the desktop build is already fully aligned with Android. The first-screen "released with 1.3.0" should also be updated to 1.3.3.

**Reproduction steps**
Reading `desktop/README.md:8`, `:108-110`, `:136-138` side by side shows the contradiction; the same holds for `README_en.md`.

**Suggested fix**
Turn the "Not implemented" section into a concrete list (media control / system tray, system notifications, Windows single instance, background lyric time extrapolation), and change the first-screen status to 1.3.3.

---

## D-12 [low] A comment references a nonexistent file, `lyric.rs`

**File/Line**
- `desktop/src-tauri/src/main.rs:38` ("the state of the lyric window (see lyric.rs)")
- `desktop/bridge.js:80-81` ("see the lyric.rs section comment in src-tauri/src/main.rs and desktop/lyric.html")

**Problem**
There is no `lyric.rs` in the project; all lyric-window logic lives in `main.rs:199-488`. Both comments point the reader at a nonexistent file/section (the part in main.rs exists only as a comment block, not as a separate file), which wastes time during triage.

**Reproduction steps**
Glob `desktop/src-tauri/src/` for `lyric.rs`: the result is 0 files.

**Suggested fix**
Change both references to "see the 'lyric window' comment block in `main.rs`".

---

## Items checked and confirmed as not a problem (for cross-checking)

- **The `AppHandle::eval` pitfall has not recurred**: `main.rs:160-162` correctly gets the window from `get_webview_window("main")` and then calls `win.eval(&js)`, consistent with the historical conclusion.
- **camelCase command argument mapping is correct**: `bridge.js:47` passes `cbId` and `main.rs:104` receives `cb_id`, matching the Tauri macro default `ArgumentCase::Camel`.
- **The weapi KAT vectors are genuine and reliable**: using openssl and Python `pow()` we independently recomputed both AES passes and the RSA output of KAT-1, and they match the expected constants at `weapi.rs:176/182/190` character for character, so there is no "test copies itself" problem here.
- **cookie concurrency and persistence**: sharing via `Arc<Mutex<Client>>` plus the tmp+rename pattern in `save_cookie` is correct; `post()` merges and persists as soon as it receives Set-Cookie (`netease.rs:143-196`).
- **IPC callback string injection safety**: both `main.rs:146-150`'s `cb_id` and `text` go through `serde_json::Value::String(...).to_string()` escaping before being spliced into the JS string passed to `eval`, so there is no quote injection.
- **Drag region "deep" criterion**: `bridge.js:353-357` sets `data-tauri-drag-region="deep"` on `.topbar .hello`, that element does exist at `app/index.html:218`, consistent with the tauri 2.12.7 `drag.js` implementation (D-01's problem is that the lyric window **omitted** this, not that this part is wrong).
- **Key ACL entries are all present**: `capabilities/default.json:14-17` explicitly enables `allow-start-dragging` / `allow-set-ignore-cursor-events` / `allow-set-position` / `allow-outer-position` per the historical conclusion; the `tauri://move` event name matches tauri 2.12.7 `manager/window.rs:27`.
