# Ripple maintainer handbook

> Last verified: **2026-12-06**, against version **1.5.0 / versionCode 150**, branch `main` (check `git log -1`).
> If the version no longer matches, **the code wins** — this document only provides leads.
>
> This document only records **what you cannot learn by reading the code**: why things are designed
> the way they are, where the traps are, what will break if you touch it.
> User-facing usage is in `README.md`; build environment in `CONTRIBUTING.md`;
> desktop specifics in `desktop/README.md`; security model in `SECURITY.md`.
>
> **Machine-specific procedures (this dev box's environment, the exact release commands) are not in
> this document** — they depend on one particular machine and are useless to any other maintainer.

---

## Contents

1. [The project in one minute](#1-the-project-in-one-minute)
2. [Three-target architecture and data flow](#2-three-target-architecture-and-data-flow)
3. [Directory map and file responsibilities](#3-directory-map-and-file-responsibilities)
4. [Six mechanisms you must know](#4-six-mechanisms-you-must-know)
5. [Local development: running all three targets](#5-local-development-running-all-three-targets)
6. [Tests and guardrails: what the machines enforce](#6-tests-and-guardrails-what-the-machines-enforce)
7. [Historical bugs and their real root causes (the most valuable section)](#7-historical-bugs-and-their-real-root-causes-the-most-valuable-section)
8. [Known debt and TODOs (an honest list)](#8-known-debt-and-todos-an-honest-list)
9. [Troubleshooting: symptom → where to look first](#9-troubleshooting-symptom--where-to-look-first)
10. [Your first week](#10-your-first-week)

---

## 1. The project in one minute

**Ripple is a third-party NetEase Cloud Music client** with three targets sharing **one frontend**:

| Target | Host | Code | Artifact |
|---|---|---|---|
| Android | Hand-written Java shell + WebView (no Kotlin, no AndroidX) | `android/` (17 classes, 10,713 lines) | `Ripple-x.y.z.apk`, ~0.62 MB (310 KB of that is the identification fingerprint wasm), no `.so`, one package for every ABI |
| Browser / PWA | `node server.js` static hosting + `/ncm` proxy | `server.js` + `server-security.js` | None — just open the page |
| Desktop | Tauri 2 (Windows / Linux) | `desktop/` (Rust 4,784 lines + bridge JS) | `.deb` / `.AppImage` / `.tar.gz` / setup.exe / `.zip` |

- Shared frontend: `app/` (JS 16,336 lines / CSS 3,887 lines / `index.html` 994 lines), used by all three targets **without a single line changed**.
- Online content goes through NetEase's **real weapi protocol** (double AES-128-CBC + textbook RSA), not scraped public endpoints.
- All three targets expose **25** identically-named commands (measured by `node scripts/check-manifest-consistency.js`: 25 each in server.js / Java / Rust); command names and upstream paths must match exactly, enforced by a script (see §4.1).
- The version number has **exactly one source**: `version.json` at the repo root, synced to 8 copies (see §4.2).
- Current test scale: Node unit/integration **327** (`bash tests/run.sh`, ~33 s; 8 are skipped when jsdom/Chrome are absent), Rust unit **38** (`cargo test --lib`).
- Git tracks **162** files; build artifacts, local logs and the machine-specific handbook are not committed (review reports *are*, after redaction).

**Things this project deliberately does not do** (read before "improving" it):

| Not introduced | Why |
|---|---|
| Kotlin / AndroidX / AppCompat | JDK + Android SDK only; `javac` compiles directly, `build-apk.sh` uses just aapt2 / javac / d8 / zipalign / apksigner |
| npm dependencies | `server.js` uses Node built-ins only; tests use `node --test`, no `npm install` needed |
| A frontend build chain | `app/` **is** the final artifact — edit, refresh, done |
| Gradle as the official entry point | `android/build.gradle` exists only for IDE completion and people who insist on Gradle; **there is no wrapper in the repo**, `./gradlew` will not work |
| A third-party UI framework | Hand-written CSS with a single "liquid glass" look |

The desktop target is the one exception: it needs cargo and a Rust dependency tree — the price of
native system integration. It is therefore isolated in its own directory and its own CI job
(`desktop-build.yml`) and **does not affect** the zero-dependency build of the other two targets.

---

## 2. Three-target architecture and data flow

### 2.1 The core design: the frontend believes it is talking to Java

`app/` was written for Android's WebView and calls native capabilities through `window.RippleNative`
(Java's `@JavascriptInterface`). The other two targets do not write a second frontend — they
**recreate the same object verbatim**:

```
                        app/js/netease.js
                  window.RippleNative.netease(cmd, paramsJson, cbId)
                                 │
        ┌────────────────────────┼────────────────────────┐
        │                        │                        │
   Android                   Desktop (Tauri)          Browser
 HttpBridge.java           desktop/bridge.js       netease.js proxy channel
   ↓                          ↓ invoke('netease')       ↓ fetch POST /ncm/<cmd>
 NeteaseClient.java         main.rs → netease.rs      server.js
   ↓                          ↓                        ↓
 Weapi.java (AES+RSA)       weapi.rs (AES+RSA)       same crypto in server.js
        └────────────────────────┴────────────────────────┘
                                 ↓
                        music.163.com /weapi/*
```

**The hard constraint**: zero frontend changes. So the bridge **shape** must be identical, including:

- synchronous call, immediate return (no result returned);
- the result comes back to JS through an **async callback**: `window.__rippleNativeResult(cbId, text)`;
- `cbId` is the key into the frontend's own pending table; both sides must agree on its semantics;
- every frontend call site is written as `if (window.RippleNative && typeof N.xxx === 'function')`,
  so **a missing method means automatic degradation**. That is what lets the desktop target implement
  only the important few and leave the rest absent.

> The desktop target **deliberately does not provide** `mediaState`. That call is a yes/no question
> ("is there a native media notification?"). Shipping a stub that always returns false would make the
> UI claim "controllable from notification shade / lock screen" when the desktop has no such thing —
> a false promise. With the method absent, the frontend naturally shows the fallback copy (the
> reasoning is in the module header of `main.rs`).

### 2.2 22 weapi commands (all three targets must align) + 1 independent command

```
status            login_qr_key      login_qr_check   logout
search            hot_search        song_detail      song_url
lyric             playlist          playlist_tracks  like
likelist          comments          comment_add      recommend
personalized      toplist           user_playlist    simi_song
heart_mode        personal_fm
```

- Frontend function names do not always match command names (e.g. `personal_fm` hits `v1/radio/get`).
- Validation: `node scripts/check-manifest-consistency.js` **strips comments, splits command blocks by
  braces**, extracts "command → upstream path set" and compares item by item. **A new command must be
  added on all three targets at once**, otherwise the CI "manifest consistency" step goes red.
- Two actions skip path comparison; the whitelist (`LOCAL_ONLY`) lives in the script and **every entry
  must carry a reason**: `logout` (clears the local cookie only) and `comment_add` (reuses the comments
  bridge for form submission, no independent upstream path).
  > `audio_match` **used to** be on that whitelist. It was removed during the 1.4.0 closing review —
  > all four justifications for exempting it were disproven by the code. It now goes through
  > "independent upstream endpoint comparison": each target has its own `AUDIO_MATCH_HOST` +
  > `AUDIO_MATCH_PATH`, the checker extracts them, and corrupting any one target turns it red.

**`audio_match` is the one exceptional command.** It differs from the other 22 in three essential ways:

| Dimension | The other 22 | audio_match |
|---|---|---|
| Upstream host | music.163.com | **interface.music.163.com** |
| Encryption | weapi (AES+RSA) | **plaintext form, unencrypted** |
| Login state | mostly required | **not required at all** |
| Implementations | Java / Rust / Node, one each | **Java + Rust + Node, one each** (Rust added in 1.4.0) |

Before 1.4.0 the Rust side genuinely lacked this command; the stated reason was "desktop has no
microphone". **That reasoning was later disproven by measurement**: the desktop captures the
**system loopback** (PulseAudio/PipeWire sink monitor), not a microphone, so it needs no permission at
all; on Windows it falls back to WebView2's microphone. So 1.4.0 added the Rust implementation
(`audio_match_post()` in `netease.rs` — plaintext form, no Cookie, separate host). That was 1.4.0's
B-1 blocker.

> ⚠️ **This was actually shipped broken once, in the first 1.4.0 build. Recorded so it is not repeated**:
> the first version put `if (this.mode !== 'proxy') throw` in the frontend `audioMatch()`, reasoning
> that "identification does not use weapi, so only the Node side can implement it". **That reasoning is
> wrong** — the APK has no `server.js`, so Java must issue that plaintext request itself. On a real
> device it reported "song identification is web-only" on every tap, while the web version worked:
> a textbook "only reproducible on a real device" bug.
>
> The right approach: Java's `NeteaseClient.audioMatch()` issues the HTTP request itself (skips
> REQ_LOCK, sends no Cookie, uses the upstream's own Origin/Referer), and the frontend only asks
> "is the channel available", not "is the channel proxy".

### 2.3 Time budgets: why it must be "pool + separate lock"

- The frontend budgets **25 seconds** for `song_url` (timeout copy: `请求超时（song_url）`).
- Desktop Rust: worker pool of **8** threads, per-request timeout **12 s** + connect_timeout **6 s**.
- The desktop `Client` is **not** `Arc<Mutex<Client>>` but a cheaply-clonable
  `reqwest::blocking::Client` (one internal runtime, multiplexed, naturally concurrent);
  only the cookie jar is `Arc<Mutex<CookieJar>>`, and that critical section only does **pure in-memory**
  "snapshot / merge Set-Cookie" work — it **never wraps network IO**. This was 1.3.9's most important
  fix; the reasoning is in §8.1.
- Callbacks are delivered only to **the webview that issued the command** (the command signature takes
  `webview: tauri::Webview`, and the framework injects "who called"). Do not change this back to
  broadcasting (§8.2).

---

## 3. Directory map and file responsibilities

### 3.1 `app/` — the frontend shared by all three targets (edit here = all three change)

| File | Lines | Responsibility / notes |
|---|---|---|
| `index.html` | 994 | Script order matters: version → perf → log → lrc → lyricfill → netease → store → player → qrcode → i18n → lang/en → app. Add a new language with one line, per the comment |
| `js/app.js` | 10,519 | UI and business logic, **one large file**. UI events, routing, settings page, sheets all live here |
| `js/store.js` | 1,047 | State, local library, IndexedDB, settings migrations (v2…v6, every layer has tests) |
| `js/player.js` | 1,012 | Playback engine: **three audio elements cross-fading**, WebAudio equaliser, resume |
| `js/netease.js` | 1,035 | NetEase client: native / proxy dual channel + pending callback table + timeouts |
| `js/i18n.js` | 818 | i18n: `walk()` traversal + SKIP_SEL pruning + MutationObserver. Read §8.4 before touching |
| `js/lang/en.js` | 873 | English dictionary (a missing entry **silently falls back to Chinese**; tests watch this) |
| `js/qrcode.js` | 536 | QR code for scan login (self-drawn, no dependency) |
| `js/lyricfill.js` | 260 | Karaoke fill maths, **pure functions**, unit-testable (which is why it is its own file) |
| `js/recognize.js` | 658 | Song identification business layer (1.4.0): capture → fingerprint → submit. Read §8.7 first |
| `vendor/afp.js` | 2,304 | NetEase audio fingerprint engine (1.4.0), vendored from third party — **source and licence in the file header** |
| `vendor/afp-wasm.js` | 33 | Inlines the 231 KB `afp.wasm` as base64 and turns it into a blob URL at runtime (§8.7) |
| `js/perf.js` | 235 | Auto quality reduction on low-end devices (`ripple:perf` event → drop `filter: blur`) |
| `js/log.js` | 130 | Logging (localStorage in the browser, forwarded to LogBridge natively) |
| `js/lrc.js` | 97 | LRC parsing + bilingual merge |
| `js/version.js` | 4 | **Generated at build time, do not edit** |
| `sw.js` | — | Service Worker; the desktop target must **not** have it (`build-frontend.sh` deletes it) |
| `css/base.css` | 2,340 | Design tokens (`--safe-*`, theme colours, karaoke colours), player page, toast |
| `css/layouts.css` | 334 | Page skeleton, dock, tabbar |
| `css/components.css` | 414 | Buttons, cards, switches |
| `css/responsive.css` | 799 | Breakpoints and safe-area handling (`.topbar` consumes `--safe-t` here) |

**The CSS variables `--safe-t` / `--safe-b` / `--safe-l` / `--safe-r` mean "the height / width taken
by system chrome"** (status bar / gesture bar / notch). On phones they hold real values (the APK
overwrites them from insets), in browsers they come from `env()`, and **on desktop both are 0** — which
is exactly where 1.3.9 had to add 18 px (`:root[data-plat="desktop"]`). See §8.3; do not put that
compensation into shared CSS.

### 3.2 `android/` — the Java shell (17 classes, 10,713 lines)

| Class | Lines | Responsibility |
|---|---|---|
| `MainActivity.java` | 2,025 | Shell: WebView, back key, permissions, theme, startup |
| `LyricOverlay.java` | 2,820 | Status-bar lyric overlay (`TYPE_APPLICATION_OVERLAY`) + 1.3.8 native control strip |
| `PlaybackService.java` | 925 | Foreground service + MediaSession + notification; `foregroundServiceType=mediaPlayback` |
| `HttpBridge.java` | 788 | Native bridge for the page (`@JavascriptInterface`): netease / logging / overlay / updates |
| `CrashLog.java` | 837 | Crash and startup-trajectory forensics (`Ripple-crash-*`, quota in private dir and Downloads) |
| `NeteaseClient.java` | 892 | The real NetEase client (cookies / 25-command dispatch) |
| `UpdateChecker.java` | 572 | Check for updates / download APK / launch the system installer (via the versionCode marker in the Release body) |
| `FillTextView.java` | 439 | Overlay drawing view (**draws itself**, not a TextView, to per-character colouring) |
| `GlyphButton.java` | 245 | Self-drawn icon buttons (control strip) |
| `LogBridge.java` | 213 | Runtime log (`Ripple-log.txt`) |
| `PublicFile.java` | 175 | MediaStore writes into Downloads (shared by logs and crashes; 1.3.9 fixed "log shattered into dozens of copies") |
| `ApkProvider.java` | 175 | Minimal ContentProvider handing the APK to the system installer |
| `HueBar.java` | 167 | Hue bar (custom colour picking in the style page) |
| `Weapi.java` | 161 | weapi crypto (**must stay protocol-identical** to the Rust and Node implementations) |
| `RippleApp.java` | 191 | Process-level crash forensics; must be installed first |
| `L10n.java` | 78 | Minimal native i18n (error copy follows the UI language) |
| `StrictModes.java` | 10 | Conservative-mode switch: repeated startup failures degrade gracefully so the UI stays reachable |

Config: minSdk **24** (Android 7.0), targetSdk / compileSdk **34**, applicationId **com.ripple.app**.
Permissions: INTERNET / POST_NOTIFICATIONS / SYSTEM_ALERT_WINDOW / FOREGROUND_SERVICE /
FOREGROUND_SERVICE_MEDIA_PLAYBACK / REQUEST_INSTALL_PACKAGES / RECORD_AUDIO / MODIFY_AUDIO_SETTINGS.

> `android/debug.keystore` **must be committed** (public password `android`). It is not a secret, but
> the signature must stay stable forever — otherwise every fresh CI checkout generates a new key and
> users hit `INSTALL_FAILED_UPDATE_INCOMPATIBLE` on upgrade.

### 3.3 `desktop/` — Tauri 2 (Windows / Linux)

| File | Responsibility |
|---|---|
| `bridge.js` | Recreates `RippleNative` verbatim (all desktop adaptation cost lives here). Also draws the window buttons `#tauri-winbtns`, sets `data-plat="desktop"`, reports lyric-window errors |
| `lyric.html` | Page for the always-on-top lyric window (**not in `app/`**, desktop-only) |
| `build-frontend.sh` | `app/` + `bridge.js` + `lyric.html` → `dist/`; also syncs versions in `tauri.conf.json` / `Cargo.toml` / `Cargo.lock`. Pure bash + python, no npm |
| `src-tauri/src/main.rs` | Window management, 16 Tauri commands, logging, single-instance lock, lyric window |
| `src-tauri/src/netease.rs` | `Client` (clonable) + `CookieJar` + 24-command dispatch + 15 unit tests |
| `src-tauri/src/weapi.rs` | AES/RSA crypto + 10 unit tests |
| `src-tauri/src/i18n.rs` | Bilingual native error strings + 3 unit tests |
| `src-tauri/src/audio_capture.rs` | 814 lines. Audio capture for song identification (Linux loopback / Windows fallback) + 10 unit tests |
| `src-tauri/src/lib.rs` | Library entry point, for tests |
| `src-tauri/tauri.conf.json` | Window 1180×760 (min 700×480), `decorations:false`, identifier `com.ripple.app.desktop`, bundles deb / appimage / nsis |

**Tauri commands** (16): `netease` · `audio_capture` · `open_external` · `notify` · `log_write` ·
`log_path` · `log_flush` · `safe_mode` · `set_lang` · `lyric_overlay_show` · `lyric_overlay_text` ·
`lyric_overlay_progress` · `lyric_overlay_timing` · `lyric_overlay_hide` · `lyric_overlay_sync` ·
`lyric_save_pos`.

> **`tauri::command` runs on the main thread by default**: anything blocking (network, IO) must be
> declared `#[tauri::command(async)]` (1.3.9 fixed "all 14 commands on the main thread").

**Runtime file locations** (measured on Linux):

```
~/.config/com.ripple.app.desktop/          ← app_config_dir
├── netease-cookie                         ← fallback login (MUSIC_U=...)
├── lyric-pos.json                         ← lyric window position
└── .ripple-instance                       ← single-instance PID lock (unix only)
~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt   ← app_log_dir
```

On Windows the equivalent lives under `%APPDATA%\com.ripple.app.desktop`, with logs under the
same-named directory in `%LOCALAPPDATA%`.

### 3.4 Server and scripts

| File | Lines | Responsibility |
|---|---|---|
| `server.js` | 1,753 | Static hosting for `app/` (no-cache for code + ETag) + `POST /ncm/<cmd>` proxy + `/ripple-token.js` short-lived token |
| `server-security.js` | 307 | Security predicates as pure functions: Host allow-list / same-origin / token validity / upstream path validation. Split out so they **can be unit-tested** |
| `scripts/check-manifest-consistency.js` | 1,371 | Cross-target manifest consistency + version copies + build-chain predicates (the core CI guardrail) |
| `scripts/version-facts.js` | 385 | The **single version parser** (locates the `[package]` section rather than "the first `version =`") |
| `scripts/release-notes.js` | 394 | Generates the Release body from CHANGELOG (4 hard-failure branches + tests + meta-tests) |

Server notes:
- By default it **listens on 127.0.0.1 only**; `--lan` or `RIPPLE_LAN=1` opens it to the LAN
  (the token gate relies on forgeable request headers and is no real defence against a same-subnet
  attacker — this is documented in SECURITY.md).
- `.ripple-token` is valid for **30 minutes** and rotates on page load; `.ripple-cookie` /
  `.ripple-token` both carry login state and **must never be committed**.
- `--data-dir <dir>` moves those two files out of the repo (on `/sdcard` — a FUSE mount —
  `chmod 0600` is a no-op; measured 660).

---
## 4. Six mechanisms you must know

### 4.1 Cross-target consistency = three lifelines

1. **Command name + upstream path**: sections A/B of `check-manifest-consistency.js` (see §2.2).
2. **QR login status codes**: one source only, 803 is allow-listed (section C).
3. **Version number**: one source + bidirectional comparison across 8 copies (sections D/G).

The standard procedure for adding a command (**order matters**):

```
① app/js/netease.js                    add the frontend function (goes through nativeCall)
② android/.../NeteaseClient.java       add a case + the upstream path
③ desktop/src-tauri/src/netease.rs     add a match arm + the same path
④ server.js                            add a case + the same path
⑤ node scripts/check-manifest-consistency.js      # must be green
⑥ add tests/ cases if needed
```

Missing any target is caught by CI, but **the easiest thing to get wrong is path spelling**: Java
concatenates strings, JS uses `+`, Rust uses `format!` — after normalisation they must match byte for byte.

### 4.2 Version number: one source, 8 copies

```
version.json  ← the only truth (versionCode integer + versionName "x.y.z")
   ├─ android/app/build.gradle
   ├─ android/.../CrashLog.java
   ├─ android/.../RippleApp.java
   ├─ app/js/version.js
   ├─ the CACHE name in app/sw.js
   ├─ desktop/src-tauri/tauri.conf.json
   ├─ desktop/src-tauri/Cargo.toml      (inside the [package] section)
   └─ desktop/src-tauri/Cargo.lock      (the ripple-desktop section)
```

- Syncing is done by `android/sync-version.sh` (shared by Gradle and `build-apk.sh`) plus
  `desktop/build-frontend.sh`. **Never edit those 8 places by hand** — the next build overwrites them.
- The parser is `scripts/version-facts.js`. Historical lesson: both implementations used to read
  "the first `version =` in the file", so inserting one `version` line before `[package]` made both
  workflows report green (fixed in 1.3.9).
- `release-notes.js` requires `versionCode` to be a **positive integer**, otherwise **CI hard-fails** —
  1.3.5 once shipped a Release whose versionCode marker was empty, and the app **silently** degrades to
  version-name comparison when parsing fails. That marker is the only basis for in-app update checks;
  do not touch it.

### 4.3 The desktop frontend is **embedded at compile time**

`tauri.conf.json`'s `frontendDist` points at `../dist`, and `dist/` is the output of
`build-frontend.sh`, **compiled into the binary**. Therefore:

> After editing `app/css`, `app/js` or `desktop/bridge.js` you must run
> `bash desktop/build-frontend.sh` **and then** `cargo build` — merely restarting
> `target/debug/ripple` will not pick it up. This is why people's first desktop style change
> "does nothing".

`desktop/dist/` and `desktop/src-tauri/target/` are both git-ignored; **do not hand-edit `dist`**.

### 4.4 Four lyric surfaces + one shared semantics

| Surface | Implementation |
|---|---|
| Expanded full lyrics | `app/` player page (DOM + percentage colouring from `lyricfill.js`) |
| Collapsed three lines | The same DOM with a different class (the animation must be **strictly reversible** with the expanded state; a 1.3.8 regression test watches this) |
| Status-bar overlay | Android `LyricOverlay` (self-drawn `FillTextView`) / desktop `lyric.html` as a separate window |
| Desktop mini window | `WebviewWindow`, `always_on_top` + `skip_taskbar`; locked means `set_ignore_cursor_events(true)` |

All four surfaces share the same progress semantics: **the current line's 0..1**, not the whole song.
Before touching the colouring, read the pure functions in `lyricfill.js` and their 31 tests.

### 4.5 Settings migration: add only, never change

`store.js` has a schema version (currently v6). Each migration transforms an old save into the new
defaults; **a shipped migration's logic must never be changed** — only new versions may be appended.
Tests live in `tests/store-migrate.test.js` (34 cases). Their reason for existing: a wrong migration
manifests as "the user's settings were silently altered", which is invisible in the UI.

### 4.6 The silence of i18n

A missing dictionary entry **silently falls back to Chinese**, so the UI "looks mostly English" while
leaking words. That is why `tests/i18n.test.js` (30 cases) specifically watches "dictionary
completeness + the pruning rules". `walk()` must **run `inSkip()` pruning first** when handling text
nodes, otherwise `el.textContent = X` (a childList mutation) will translate song titles, lyrics and
user data along with everything else (§8.4).
Adding a language: `app/js/lang/xx.js` + one script line in `index.html` + tests.

---

## 5. Local development: running all three targets

### 5.1 Web (fastest — edit, refresh, done)

```bash
node server.js            # port 8080 by default, binds 127.0.0.1 only
node server.js 8080 --lan # to reach it from a phone / same subnet
```

Online features need a token; the page fetches it itself. No API base URL to configure.

### 5.2 APK

```bash
export ANDROID_HOME=/path/to/android-sdk   # needs build-tools + platforms/android-34
export JAVA_HOME=/path/to/jdk17+
bash android/build-apk.sh
# artifact: android/build-manual/Ripple-<versionName>-debug.apk
```

- `build-manual/` also contains intermediate artifacts (`base.apk`, `aligned.apk`, …);
  **only `Ripple-*.apk` counts**.
- **On aarch64 the two tools need different versions**: `aapt2` **34.0.0**, but `d8` **36.0.0**
  (R8 8.2.2 from 34.0.0 NPEs on JDK21 + aarch64). The script exposes `AAPT2_BT` / `D8_BT` overrides;
  x86_64 machines normally do not care.

### 5.3 Desktop

```bash
bash desktop/build-frontend.sh            # app/ + bridge.js + lyric.html → dist/
cd desktop/src-tauri && cargo build       # debug; release via cargo tauri build
./target/debug/ripple
```

Linux dependencies: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf`.
`cargo tauri` comes from `cargo install tauri-cli --version "^2"`.

**Windows packaging**: `cargo tauri build` on a Windows runner produces an NSIS `setup.exe` and a zip;
Linux produces deb / AppImage / tar.gz. **No macOS build** (unsigned bundles are blocked by Gatekeeper
and would need an Apple Developer account plus notarisation).

### 5.4 Frontend changes require recompiling the binary

The `custom-protocol` feature is in `tauri`'s `default`, so **the frontend is embedded in the binary**.
Running `build-frontend.sh` alone is not enough after editing `app/` — you must also
`cargo build --release` (~3 min incremental, ~12 min cold), otherwise you are still running the old UI.

### 5.5 Running the GUI headless / in a container

With no real display, start a virtual framebuffer first and confirm it actually came up:

```bash
Xvfb :98 -screen 0 1400x900x24 -nolisten tcp &
DISPLAY=:98 xdpyinfo | head -3        # confirm it connects before going further
```

WebKitGTK in an environment without a compositor will show **an entirely black window, run no JS at
all, and log nothing**; force software rendering:

```bash
export LIBGL_ALWAYS_SOFTWARE=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
```

Mind the coordinate scaling when taking screenshots: `import -window root` produces the raw
resolution, while a preview is often scaled down — treating display coordinates as real coordinates
will click empty space.

### 5.6 Killing processes when you are done

**Do not** use `pkill -f 'target/debug/ripple'`: the pattern matches the shell running it, so it kills
that shell and Xvfb too. Use a bracketed pattern to avoid self-matching, or `pgrep` first and kill by PID:

```bash
pgrep -f 'debug/ripp[l]e'
```

---

## 6. Tests and guardrails: what the machines enforce

### 6.1 How to run them

```bash
bash tests/run.sh                             # node --test, 327 cases, ~33 s, no npm install needed
node scripts/check-manifest-consistency.js
cd desktop/src-tauri && cargo test --lib      # 38 cases (needs a recent toolchain, see §5.4)
cargo fmt --all -- --check
```

`tests/run.sh` expands the file list explicitly before handing it to `node --test`, because some Node
versions try to `import` a directory.

> The script also **fails when any test is skipped** (N-8). Silently skipped assertions used to make
> CI report `pass 270 / fail 0` while eight critical i18n assertions never ran. `RIPPLE_ALLOW_SKIP=1`
> is the explicit escape hatch, used by CI only when Chromium cannot be installed.

### 6.2 What each test file guards

| File | Cases | What it guards |
|---|---|---|
| `server-http.test.js` | 19 | Server HTTP end to end (token / same-origin / rate limit / 413 / offline page) |
| `server-security.test.js` | 31 | Security pure functions (Host / same-origin / token / upstream path traversal) |
| `store-migrate.test.js` | 34 | Settings migrations v2…v6 (the defence against **user settings being silently altered**) |
| `i18n.test.js` | 31 | Dictionary completeness + pruning rules + copy assets |
| `lrc.test.js` | 38 | LRC parsing / bilingual merge |
| `lyricfill.test.js` | 31 | Karaoke fill maths (pure functions) |
| `review-1.3.1.test.js` | 35 | Item-by-item regressions from the 1.3.0 review → 1.3.1, numbered |
| `heartmode.test.js` | 15 | Heart-mode response shape (it nests one extra `data` layer; get it wrong and the list is always empty) |
| `lyric-collapse.test.js` | 10 | Collapsed lyric animation is strictly reversible with the expanded state (1.3.8) |
| `lyric-karaoke-align.test.js` | 3 | Karaoke alignment + cover-size jitter (1.3.8, needs Chrome) |
| `manifest-consistency.test.js` | 9 | Regressions of the manifest checker itself (including meta-tests) |
| `release-notes.test.js` | 16 | The Release body generator's 4 hard-failure branches + meta-tests + summary/detail block ordering guard (1.5.0) |
| `recognize.test.js` | 30 | Identification: capture, fingerprint, fallback chain, parameter validation |
| `release-1.4.1.test.js` | 19 | 1.4.1 song details / comment pagination / Tauri alignment |
| `statusbar-lyric.test.js` | 16 | Status-bar lyric display state machine (see §8.9) |
| `release-1.4.2.test.js` | 27 | 1.4.2 dictionary completion / comment stripper / CHANGELOG number guard |
| `strip-comments.test.js` | 27 | The comment stripper's three guards + mutation meta-tests (1.4.3) |
| `bg-idle.test.js` | 20 | Background idle savings + the three refuted judgements (1.4.4) |
| `css-bg-idle.test.js` | 7 | bg-idle coverage vs. what the CSS actually does (1.4.5, guards the list) |
| `i18n-skip-sel.test.js` | 10 | i18n pruning list, both the missing and the over-pruned direction (1.4.5) |
| `release-1.4.6.test.js` | 14 | Rail following / hero yielding / cover fallback / probe threshold / deb metadata (1.4.6) |
| `release-1.5.0.test.js` | 61 | Comment threads/replies, detail skeleton, clear-on-scroll lyrics, settings preview, online equalizer, lexer nested templates (1.5.0) |
| `release-1.5.2.test.js` | 40 | The 1.5.2 five/six-round repairs (silent-playback causes, accordion headers, glass drag, AudioContext resume, download retry shell) + the 1.5.2 review guards (1.5.2) |
| `release-1.5.3.test.js` | 31 | Identification cancel (runs the real `recognize.js`), A-1 retries exactly once + its own mutation self-proof, A-5 track-switch window, A-7 `interrupted` resume (1.5.3) |
| `glass-manifest.test.js` | 6 | Two-way reconciliation of the **six** glass manifests (`SURFACES` ↔ base.css main chain / `@supports` / `will-change` / `lg-off` / `perf-low`); one missing entry turns it red (1.5.4) |
| `u-group.test.js` | 5 | Behaviour guards for U-2/U-3/U-4/U-5/U-7, all **running the real product functions** (function body extracted, real pointer events driven in jsdom) (1.5.4) |
| `store-s6-s7.test.js` | 6 | S-6 read-side cap of 200 and S-7's two read paths agreeing (runs the real `store.js` plus a single-source structural check) (1.5.4) |
| `release-1.5.5.test.js` | 6 | Behaviour/geometry guards for six real-device reports: low-quality ambient layer count, Play-all shadow not clipped, playlist back honoring its origin page, comment like/un-like across all three backends (like and unlike are two separate paths) plus optimistic-update rollback, collapse border-radius staying in sync with height, and the glass preview's own stage (1.5.5; the 1st and last two need Chrome) |
| `release-1.6.0.test.js` | 40 | 1.6.0 guards, three blocks by the file's own sectioning: (1) new features (16, `(1)`–`(9)-appendix`) — the retired hot-search / VIP paths must be gone (checked after stripping comments), playlist ownership via creator, delete confirmed exactly once, hero card set follows settings, carousel offset and drag threshold, tappable artist names (capture-phase delegation), genre chip visibility, all 19 new commands present on three backends, identical parameter validation on three backends, new pages registered in TITLES; (2) on-device fixes (14, `(1)-a`–`(10)-(3)`) — hero gap included in the offset, the shadow band under the hero (clipping must only crop horizontally), the VIP badge stretched by `.acct .who span`, the player artist name tappable (after collapsing the player), search covering artists (type=100), genre chips moved to the library, the New button aligned by box centre, hot searches from the real endpoint, and the hero height staying constant in three places; (3) third-round regressions (7, `(11)-(1)`–`(11)-(7)`) — the genre chip row never scrolls vertically, `Try these` must not read from the library alone, artist grid columns use minmax(0,1fr), the dot template must close its opening tag, all three hero titles share one height, the scan dialog must **not** offer a client-login exit, and the player artist name stays tappable while `onlineCache` keeps `artistIds` (behavioural: really runs `rememberOnline`); plus one guard for the **macOS package** (matrix includes macos-latest, `dmg`/`app` must not go into the shared three-platform `tauri.conf.json`, the Release gather must collect `*.dmg`, and the artifact count threshold must rise); two more for **macOS's own bash 3.2** (a variable name followed directly by a full-width punctuation mark must be written `${VAR}` or `set -u` aborts with unbound variable; the beforeBuildCommand entry script may not use associative arrays / case conversion / mapfile and other bash 4+ syntax) |
| `release-1.6.1.test.js` | 15 | 1.6.1 guards, pinned on shapes that are invisible on desktop but required by iOS: (1) `run()` with `mobile_entry_point` must live in lib.rs and `main.rs` must contain no `tauri::Builder` (mobile links the lib; the bin never enters the Xcode project); (2) `crate-type` must include `staticlib` (iOS links a `.a`) and `cdylib`; (3) command layering — shared commands in app.rs, the seven lyric-window commands in lyric.rs behind a module-level `#[cfg(desktop)]`; (4) the command table opens per cfg (shared commands carry no cfg, desktop-only ones must); (5) CI has a **separate** ios job (it must not go into the bundle matrix) with the full shape (macos-latest / `tauri ios init` / `build --no-sign` / xcodegen / the aarch64-apple-ios target / upload-artifact); (6) the IPA is collected into the Release and the artifact-count threshold rises to 7 (without raising it, a lost IPA stays green); (7) `platform` in bridge.js must not be hard-coded to 'desktop' and must use UA detection, including the Mac-plus-multi-touch fallback for iPadOS masquerading as Mac; (8) no desktop window controls injected on iOS; (9) the Android-only criterion must be its own `isNativeNonAndroidShell()` while `shouldFoldGroups` keeps using `isDesktopShell()` (the two meanings are opposite); (10) the recognition desktop-capture criterion must be `platform === 'desktop'` (a bare typeof check sends iOS down the Rust path that returns unsupported); (11) `bundle.iOS` must not set `bundleVersion` (it would become a ninth version copy while version-facts.js only checks eight); (12)(13) the CHANGELOG and both READMEs must state the iDroid v0.6+ requirement |
| `review-fixes-1.6.0.test.js` | 20 | Guards for the fixes coming out of the 1.6.0 **code review** (`docs/code_review_record/zh/代码审查_1.6.0.md`): H-1 artist-page rows are tappable (`findTrack` registers `_arCur` + playback context), H-4 hero auto-rotation starts on the state change, H-5 the cache short-circuit waits for every enabled card, H-6 reordering submits only self-created playlists, H-7 the artist subtitle goes through `TT()`, H-8 the instant-snap class must exist in CSS, H-9 the description editor reads the right field and truncates by code point, M-1 a remove-songs entry, M-2 self-built panels join the modal stack, M-5 the useless hot-tags request is gone, M-6 one comment template, M-7 artist page does not cache an empty result, M-8 backend validation messages have translations and the toast translates, L-3 a quick flick really turns the page, L-6/L-7 errors no longer leak upstream wording |
| `backend-fixes-1.6.0.test.js` | 13 | Guards for the **three-backend** fixes from the 1.6.0 review: H-2 all three backends call `playlist/update/privacy` for `playlist_privacy` and map 10/0 (the path set is an *exact-equal* assertion), M-9 length counting is by code point on all three (Node `Array.from` / Java `codePointCount` / Rust `chars().count()`, behavioural with real emoji), M-8 mechanically derives every reachable validation message from `server.js` and requires an `en.js` entry for each, §7 the retired commands must not come back on any backend |
| `meta-guards-1.6.0.test.js` | 2 | Two **meta-guards** (they stop the class of bug rather than one instance): (1) every literal class name passed to `classList.add/remove/toggle` must exist in CSS or index.html (catches the H-8 family); (2) every container that renders tappable track rows must have a matching data source registered in `findTrack` (catches the H-1 family) |
| **`accordion-collapse-height.test.js`** | **2** | **Real browser checks that accordions collapse to exactly 0 and never freeze mid-way** (1.5.0, needs Chrome; 1.6.0 replaced guessed `sleep`s with waiting on the `.acc-busy` transition marker) |
| `lazy-identify-engine.test.js` | 11 | Lazy identify engine: the three scripts stay but become type=text/plain, loader sits after the tags, async=false, 12 s fallback, and startup must not depend on window.Recognize (1.5.1) |
| **`desktop-ui-700.test.js`** | **3** | **Real browser measures the hero heading vs. cover geometry** (1.4.6, needs Chrome) |
| `real-browser-token.test.js` | 3 | Whether a **real browser** can obtain a token (1.4.5) |
| `undeclared-calls.test.js` | 3 | `app.js` must not call an undeclared function (1.4.5) |

> The **counts** in this table are now machine-checked: `node scripts/test-count.js --check`
> compares every row against `^test(` in `tests/*.test.js` and fails on drift. The **order**
**There is also a separate set of Java tests (not in the table above, and not counted in the JS totals)**:

| File | Count | What it covers |
|---|---|---|
| `tests/java/DownloadLogicTest.java` | 32 | The D-1–D-7 Java-layer guards: stall criterion (including trickle), failure classification by type, and the watchdog really calling `disconnect()` (1.5.4, needs JDK 17+) |

It is run by `tests/java/run-java-tests.sh`, which `tests/run.sh` calls after the node section
(no JDK → warn and skip, without failing the node suite). It exercises the very criteria the product
runs — which is why 1.5.4 extracted the stall criterion and failure classification out of
`UpdateChecker` (it extends `android.app.Activity`, so a plain JVM cannot instantiate it) into the
dependency-free `DownloadLogic`. The tests therefore exercise the product code, not stubs.

> and the "What it guards" text are still maintained by hand — the script only owns numbers.
> That happened because 1.5.2's review caught the same table drifting twice over: it still
> said 58 for `release-1.5.0.test.js` (actually 60) and had no row at all for
> `release-1.5.2.test.js`, while a second copy of the total further down already said
> 555 + 38. The 1.4.4 review's M-11 had measured the same drift for three releases.
> **Remember to add a row when you add a test file** (`--check` will tell you it is missing).

**Cultural conventions (important)**:

- Any script implementing a *predicate* must have a **meta-test** — i.e. "deliberately feed it a bad
  input and prove the predicate really goes red". Existing ones: `versionCode=0`, a `version` line
  before `[package]`, and the manifest checker itself.
- Every bug fix should come with a case that **would have failed before the fix**, named with the
  review number (B-1 / H-12 / M-7).
- Tests depending on an external Chrome must honour `CHROME_PATH`, otherwise CI skips the whole group
  and "pretends to be green" (fixed in 1.3.9).

### 6.3 What CI actually checks

**`build.yml`** (push to main / feat/desktop-* / PR / dispatch):

The `check` job, in order — JS syntax → manifest consistency → install headless Chrome → unit tests →
Java / resource / manifest compile check → docs match the repo (**warning only**) → no sensitive file
committed → no build artifact committed → version copies agree → **tag agrees with version.json / HEAD
(prevents tag drift)** → debug keystore present.

The `build` job (dispatch only): install SDK → `build-apk.sh` → upload artifact → generate the Release
body → publish.

**`desktop-build.yml`**: test (Rust unit tests on a **matrix of ubuntu-22.04 + windows-latest**) →
frontend (assemble + check) → bundle (Windows / Linux packaging, upload artifacts) →
release (**main + workflow_dispatch only**, appending assets to the existing Release via softprops).

---

## 7. Historical bugs and their real root causes (the most valuable section)

### 7.1 "Not a single song plays on Windows" = one global lock serialised every request

- Symptom: the log was full of "request timed out (song_url)", which looks like a bad network — but
  even the minimise button would not respond.
- Two earlier misdiagnoses: (1) the worker pool had only 2 threads → widened to 8; (2) timeouts were
  too long → cut 25 s to 12 s. **Neither fixed it.** The real cause was `Arc<Mutex<Client>>` wrapping
  the whole of `c.call()` (including network IO) in the lock, so a bigger pool just meant "more threads
  queueing on the same mutex".
- Measured against the real NetEase API: a single `song_url` takes **0.13 s**; eight of them serialised
  through the lock take **0.92 s** (0.07 / 0.21 / 0.45 / 0.61 / 0.74 / 0.85 / 1.03 — nearly additive);
  eight concurrently without the lock take **0.51 s**.
- Reasoning: on a weak network a single request is 3–5 s, and the home page issues a dozen commands, so
  30–50 s of queueing against a 25 s frontend budget means guaranteed timeout.
- Fix (commit `471d51e`): `Client` became a cheaply-clonable value type; only the cookie jar stayed
  `Arc<Mutex<CookieJar>>`, with the critical section reduced to pure in-memory snapshot / merge work.
- Bonus: extracting the cookie merge rules into `CookieJar` with 8 new unit tests **immediately caught a
  real bug** — "delete then append" reordered the jar on every response, so every response was judged
  "changed" and the jar was written to disk twice for nothing (NetEase sends `Set-Cookie` on almost
  every response).

### 7.2 Broadcast callbacks → 13 "received an orphan callback" log lines

The first version broadcast results to **all webviews** (the desktop has two: main window and lyric
window), on the assumption that "one extra delivery is a harmless no-op". Measurement disproved it:
within a 30-second startup log there were 13 lines of "API: received an orphan callback (may have timed
out)" — all artifacts of broadcasting. Fix (commit `9be4620`): the command signature takes
`webview: tauri::Webview` (the framework injects "who called"), and the result goes only there.
Orphan-callback logging is now rate-limited (first five logged individually, then counted only).

> ⚠️ The module header comment in `main.rs` still says "results are delivered to all webviews" — **that
> is outdated**; delivery is single-target now. Do not be misled by it (§8 debt 1).

### 7.3 Desktop "hugging the window edge" = `--safe-t` / `--safe-b` are 0 on desktop

- Symptom (user screenshot): the top bar's "17:43 · Friday" sat too close to the window's top edge; the
  three buttons at the bottom of the player page (comments / details / download) sat too close to the
  bottom edge.
- The cause was not "padding written too small" but that these two CSS variables mean **the height
  occupied by system chrome**: phones have real values (the APK overwrites them from insets),
  **the desktop has neither status bar nor gesture bar → both are 0**, so the spacing the system was
  supposed to provide vanished entirely.
- Fix: `bridge.js` adds `data-plat="desktop"` to `<html>`, and
  `:root[data-plat="desktop"]` adds **18 px** to both `--safe-t` and `--safe-b`.
- **Why this cannot live in shared CSS padding**: `app/` is shared by all three targets, so a fixed
  value there would give Android "real status-bar height + new value" = double spacing. Only the desktop
  knows "there is no system bar here".
- The number was measured: 15 px / 13 px before (visibly flush), 19 px / 19 px symmetric after adding 18.

### 7.4 The English UI translated song titles and lyrics

`i18n.js`'s `walk()` called `translateTextNode` directly on text nodes and **skipped the `inSkip()`
pruning**. But `el.textContent = X` produces a childList mutation, which is exactly that branch — so
"全部" became "All", "深" became "Dark", and every song title, artist and lyric line was replaced with
English words. A related bug: UI labels had crept into `SKIP_SEL` (`.c-k` holds "playlist / favourites",
not remote data).

### 7.5 Several classes of silent failure: "the UI looks fine but the feature is wrong"

| Symptom | Real root cause |
|---|---|
| The log shatters into `Ripple-log (1).txt`, dozens of copies | `PublicFile` decided "is this mine?" from `OWNER_PACKAGE_NAME`, a column that only exists from API 29 and that many ROMs return null for even on the app's own files → every write inserted → MediaStore auto-renamed (a real device had accumulated 32 logs + 101 crash files) |
| Background playback stops itself | `onDestroy` called `stopService` unconditionally, but `onDestroy` is not "the user left" (the system reclaiming the Activity still leaves playback running) |
| Settings change by themselves after closing the overlay | A style push was already queued; it executed and persisted even after the overlay closed |
| Restart returns to the previous track | The progress mini-key is throttled to 12 s while the full save writes immediately; they drift, and at load time the stale mini-key overwrote `lastTrackId` |
| Songs with id 0 are dropped | Truthiness check treated 0 as false |
| White screen on first offline open | `caches.match` miss resolved to `undefined`, and `respondWith(undefined)` throws a TypeError |
| Partial SW install deletes the old cache | After switching `addAll` to individual `add` calls, "20 items, 3 failed" counted as a successful install → `activate` wiped the old cache |
| Desktop lyric window position "snaps back when dragged" | On desktop `sbX` / `sbY` are always -1 (position is stored only on the Rust side and never flows back), and `want_reset` treated "received a negative number" as "reset to default" |
| Desktop search fallback differs from the other two targets | `netease.rs` only checked "is there `result.songs`" and was missing the `code != 200` half |

### 7.6 Desktop loopback capture: why the web layer is unusable (measured in 1.4.0)

Desktop identification uses a **completely different capture path** from Android, because neither
WebView is trustworthy:

| Platform | Engine | `getUserMedia` measured |
|---|---|---|
| Linux | WebKitGTK 2.52.6 | ❌ `Audio capture was requested but no device was found amongst 0 devices`, `OverconstrainedError`. It enumerates devices through GStreamer's `GstDevice` and **cannot see pulse monitor sources** |
| Windows | WebView2 | ✅ Microphone works (`COREWEBVIEW2_PERMISSION_KIND_MICROPHONE`), but there is **no loopback API** |

So the desktop captures through Rust (`desktop/src-tauri/src/audio_capture.rs`).

#### Why "loopback first" rather than "microphone first"

This is counter-intuitive but the evidence is hard:

- **Loopback** records the system's **original digital signal** — zero loss, zero ambient noise.
- **Microphone** records sound in the air — noise, reverb, and often a low level once AGC is disabled.

For an algorithm that feeds on spectral detail, loopback identifies markedly better. The more concrete
evidence: on Android, "phone playing aloud while identifying itself" makes the system suppress
microphone gain (anti-howling) and recognition gets poor — loopback has no such problem.

So `recognize.js` orchestrates **loopback → microphone**, using the microphone only as a fallback.

#### Linux implementation: a `parec` child process (not `cpal`)

Measured: `parec` can output **8 kHz mono directly**, exactly the format `ExtractQueryFP` wants — no
resampling needed at all (6 seconds produced exactly 48,000 samples with peaks matching the fed signal).

Two reasons `cpal` was not used:
1. `cpal` has **no loopback API on Linux** (upstream issue #906 was closed without implementation, merely
   confirming "you can do it yourself with ALSA").
2. Adding `cpal` would impose a build dependency (`libasound2-dev`) on every user's Linux system, which
   conflicts with "the desktop dependency tree is already heavy enough". `parec` ships with pulse.

⚠️ **Trap**: `parec --raw` has no `--duration` flag (that belongs to `parecord`), so the implementation
reads 96,000 bytes and then kills the child. **The kill is mandatory** — otherwise `parec` keeps
recording system audio in the background, the microphone/loopback indicator stays lit, and users will
believe the app is secretly recording them. This is a privacy issue, not a tidiness one.

#### Windows implementation: not yet verified on hardware

Development happens on Linux, so the Windows side can only guarantee "it compiles and the logic is
sound". Today `capture_loopback()` on Windows **explicitly returns `Unsupported`** rather than running a
script that will not produce data — an implementation that "looks like a real effort but actually fails"
is far harder to diagnose than an explicit "unsupported".

Doing it properly needs WASAPI COM (`IMMDevice` → `IAudioClient` → `AUDIO_EVENTCALLBACK`, roughly 200
lines of unsafe) or the `cpal` / `windows` crates. To be added when a Windows machine is available
(tracked in §8 debt).

#### Test-timing trap (hit four times locally)

Between `cargo test` starting and actually invoking `parec` several seconds pass (compile / load). If the
test audio has already finished by then, the capture is **complete silence** — while the byte count,
exit code and stderr all look perfectly normal and only the content is zero.

When verifying real capture you must: (1) pre-build with `cargo test --no-run`; (2) use a long enough
audio clip (60 seconds in the end); (3) when you see `silent=true`, suspect timing first, not the code.

### 7.7 Song identification: three traps that fail silently (all measured during 1.4.0)

This section deserves its own subsection because all three traps **manifest as "no error at all"**, and
each one can burn half a day.

#### ① wasm simply cannot be loaded from `file://` on Android

On a `File` page, `fetch('afp.wasm')` and XHR are both blocked (`ProgressEvent`), and once Emscripten's
async load path fails, the object returned by `createBuffer()` **has no `ExtractQueryFP`** — it throws
`TypeError: not a function`, which looks like "the API was renamed" but is really "wasm never
instantiated".

Three approaches that were tried and **all failed** (do not repeat them):
- stuffing a `data:` URI into the internal `Q` constant — this Emscripten build has no
  `tryParseAsDataURI` / base64 branch;
- passing `Module.wasmBinary` — the async path first tests `!w && (d||h)`, and `w` is not visible
  inside the closure;
- temporarily removing `WebAssembly.instantiateStreaming` — this does redirect to `n(r)`, but `rt()` is
  never called (the `readAsync` branch first returns a Promise that never settles).

**The eventual solution: a blob URL.** `URL.createObjectURL` + `fetch/XHR(blob:)` both return 200 under
`file://` (browsers only restrict real protocols across origins). The key point: **`Q` must be handed to
`tt()` as a `blob:` URL**, otherwise it is treated as a relative path and concatenated into
`file:///.../blob:null/xxx`, giving a 404 — that is the sole reason `vendor/afp.js`'s `tt()` has a blob
check.

#### ② You must use an 8 kHz AudioContext; hand-written downsampling always fails

`ExtractQueryFP` consumes **48,000 samples at 8 kHz** (6 seconds). Hand-writing "48k → 8k by stride"
produced `noMatchReason: 10` on all three attempts; switching to `new AudioContext({sampleRate: 8000})`
so the browser resamples with an anti-aliasing filter made the same clip match **at four different
offsets**.

Also: feeding more causes `Aborted(OOM)` (288,000 points crashed outright), so the sample count must be
exactly 48,000.

#### ③ Without `resume()` the AudioContext delivers not a single sample

`getUserMedia` + `createScriptProcessor` look correctly wired, but while the context is `suspended`
(autoplay policy) `onaudioprocess` **never fires** — the symptom is "captured for 6 seconds, received 0
samples", with no error at all.

And `await ctx.resume()` **must not be awaited bare**: with no user gesture its Promise never settles and
the whole flow hangs with the button spinning forever (always reproducible headless). `recognize.js`
guards it with `Promise.race` and an 800 ms timeout.

> One more: `ExtractQueryFP` returns an **Int8Array**, and `String.fromCharCode.apply(null, i8)` on
> negative values produces characters outside Latin-1, making `btoa` throw. Convert to an unsigned view
> with `new Uint8Array(i8.buffer)` first.

### 7.8 Desktop platform traps

| Symptom | Root cause / fix |
|---|---|
| The Windows build ships with a cmd black box | Missing the `windows_subsystem = "windows"` attribute |
| Transparent window cannot be created and the lyric window will not open on trimmed Windows builds | Trimmed builds often cut DWM, so `transparent(true)` fails outright → try transparent first, fall back to an opaque window; failures must log and raise the `lyric-window-error` toast, **never silently** |
| The lyric window is blank with no console error | `build-frontend.sh` forgot to copy `lyric.html`; Tauri's 404 on the app protocol is **silent** |
| The main thread freezes | `tauri::command` runs on the main thread by default; network / IO must be explicitly `(async)` |
| The lyric window turns opaque with no compositor on Linux | Known limitation: transparency needs a desktop compositor. Text is still readable after degrading — do not disable the feature just for looks |
| Windows packaging script throws `UnicodeEncodeError: charmap` | Python defaults to cp1252 on stdout when printing Chinese; force UTF-8 on stdout and keep logs ASCII |

---

### 7.9 The 1.4.0 closing review: four lessons worth remembering

> The full reports are `docs/code_review_record/zh/代码审查_1.4.0.md` (30 items) and
> `代码审查_1.4.0-2.md` (24 items re-checking the first round).
> This section keeps only what **will be hit again**; it does not restate the items.

#### ① Exemption justifications go stale, and machines will not notice

`check-manifest-consistency.js` used to carry a `LOCAL_ONLY` exemption for `audio_match` with four
justifications (no microphone on desktop / Java only handles authorization / the frontend only goes
through proxy / missing two targets is by design). By the 1.4.0 closing review **all four had been
disproven by the code**, while the checker only verified "the reason is non-empty".
The result: Rust lacked the entire command, desktop identification failed 100 %, and **CI was 260/260
green**.

The fix is not "remember to update the reason" but deleting the exemption so all three targets really
take part. The current shape (`independentHostEndpoint()`):
- each target declares the same pair of constants `AUDIO_MATCH_HOST` + `AUDIO_MATCH_PATH`;
- the checker extracts all three endpoints and requires them to be **identical**;
- commands using an independent host must be explicitly listed in `INDEPENDENT_HOST_CMDS` (the only
  place to touch when adding a channel).

Both directions were verified to be caught: corrupting the Rust path reports only `audio_match`;
deleting the whole Rust branch reports "missing Rust implementation" — the original B-1 scenario.

#### ② "Skip translation for the whole container" fixes one bug by creating a subtler one

B-2 (song titles returned by identification were translated in the English UI) came with two suggested
fixes, and **both cause a regression**:

`toast()` has 131 call sites, and the vast majority of `desc` values are **UI copy** like "one moment,
starting playback". A blanket skip would push all of them back to Chinese.

The correct shape is **precise to the call site**: `toast(title, desc, icon, descIsData)`, with only the
identification-success call passing `true`. Measured comparison: the remote title "全部 · 深" stays
Chinese ✅ while UI copy is still translated to "One moment, starting playback" ✅.

> Remember this pattern: when fixing i18n over-translation, "don't translate data" and "keep
> translating UI copy" must hold **simultaneously**. Satisfying either one alone is not a fix.

#### ③ Locking to protect "waiting on IO" turns a timeout into no timeout

H-6's first fix put `Child` in an `Arc<Mutex<..>>` and had the reader thread call `read_to_string`
inside `lock()`. After the timeout the main thread needed `lock()` to grab the handle and kill it — but
the reader was holding the lock, blocked on IO. Measured: **the timeout decision took 30 seconds** —
worse than the original bug (which did not kill, but at least returned on time).

The correct shape: the lock protects the `Child` handle only, **never blocking IO**.
`take()` stdout out first, drop the lock immediately, then read outside it.

Also: killing the direct child is not enough. `sh -c 'sleep 30'` leaves `sleep` alive after `sh` dies.
Use `process_group(0)` + `killpg` to collect the whole subtree (zero dependencies — declare libc's
`kill` via `extern "C"`; a negative pid addresses a process group).

#### ④ All tests green ≠ the user can walk the path

1.4.0's problem was not "a few tests missing" but that **the tests and the user's path did not overlap**:
`recognize.js` was 643 lines with five failure branches and a whole fallback chain, and had zero
coverage; meanwhile the only check that could have caught B-1 was bypassed by one stale exemption.

Two kinds of guardrail were added afterwards:
- `tests/recognize.test.js` (28 cases): loads the real `recognize.js` into a fake window and asserts
  "getUserMedia must be called when unsupported", "must not be called when silent", "errors must carry a
  `kind`", "short PCM must be rejected";
- meta-tests guarding **shapes** and not just behaviour: the i18n test may not regress to a hand-written
  file list, and `recognize.js` may not regex-match on `msg`.

The "short PCM must be rejected" case is a **new hole discovered while writing the tests** (it is not in
the review): if Rust supplied PCM shorter than 96,000 bytes, `charCodeAt` returns NaN out of range,
`(NaN<<8)|NaN` happens to equal 0 → **silent zero-padding**, producing a well-formed but wrong
fingerprint. The upstream then always answers `noMatchReason:10` with not a single clue in the log.
It now fails explicitly with `kind='no-data'`.

---

## 8. Known debt and TODOs (an honest list)

> Ordered by "how much it misleads or wastes other people's time".

1. **One comment in `main.rs` still describes the old behaviour** (`:382`): it says "delivered to all
   webviews", while since 1.3.9 delivery goes to the caller only (§7.2; the three-step history comment at
   `:445` is the accurate one). Comment-only, no behavioural impact — fix it to "delivered to the webview
   that issued the command" when touching that area.
2. ~~Stale numbers in the README~~ **fixed** (1.4.0 second review, N-22/N-24): the "12 classes" claim is
   now 17, `desktop/README.md`'s "8,200-line frontend" is now ~21,000, and "shipped as of 1.3.4" is now
   1.4.0; `desktop/README.md` now says `bridge.js` is 756 lines (it said 377).
3. ~~Wrong cookie path in docs~~ **fixed** (1.4.1): `desktop/README.md` / `README_en.md` said
   `~/.config/ripple/netease-cookie`; the real path (measured on this machine) is
   `~/.config/com.ripple.app.desktop/netease-cookie` — Tauri's `app_config_dir` uses the identifier,
   not the product name. Both READMEs corrected.
4. **The desktop "reset position" button has no explicit reset parameter**: it relies on the dual
   condition "sbX / sbY received negatives + there is currently no valid position", so the semantics are
   still distinguished by placeholder values. Fixing it properly needs an explicit reset field in the
   bridge — which would change the bridge shape on all three targets, so it has stayed undone.
5. **No system tray / SMTC / MPRIS / system notifications**: the desktop `notify()` always returns false
   and the frontend degrades.
6. **No macOS bundle**: it compiles, but an unsigned bundle is blocked by Gatekeeper and needs a paid
   developer account plus notarisation.
7. **The Windows "it can play songs" claim rests on measurement plus CI compilation**: the 1.3.9 root-cause
   fix was measured on Linux against the real API and compiled on Windows CI, but **has never been run
   end to end on Windows**. Do "home → play one → skip" when a Windows machine is available.
8. **The NSIS installer's language selector is unverified on hardware** (`displayLanguageSelector: true`
   is a valid config, but NSIS cannot run on the dev box and there is no Windows to click it on).
9. **The single-instance lock is unix-only** (`.ripple-instance` + `kill(pid, 0)`); Windows has no such
   protection.
10. **Monolithic files**: `app/js/app.js` 10,519 lines, `app/css/base.css` 2,340 lines, `main.rs` 2,014.
    Splitting them needs integration tests first, otherwise the risk outweighs the benefit. (Measured
    during the 1.4.0 retro: mechanically moving one 104-line section into its own file dropped
    `RippleApp`'s members from 24 to **0** and left the page half-dead, while all 256 tests of that
    time stayed **green** — removing the guardrails is far more dangerous than removing the code.)
11. **No coverage measurement**: 709 + 38 tests, **plus 32 Java tests** (`tests/java/`, requires a JDK, run by the Java section of `tests/run.sh`). This is the **live** count for 1.6.0; `node scripts/test-count.js --fix` recomputes it. Historical: 694 + 38 at the 1.6.0 release, 616 + 38 at 1.5.5 release, 610 + 38 at 1.5.4 release, 593 + 38 at 1.5.3 release, 555 + 38 at 1.5.2, 514 + 38 at 1.5.1, 503 + 38 at 1.5.0, 439 + 38 at 1.4.6, 422 + 38 at 1.4.5, 327 + 38 at 1.4.1, but no line-coverage metric; it is held up by the culture
    of "every fix ships with a case that would go red".
12. **Windows desktop loopback is unverified on hardware** (1.4.0): `audio_capture.rs` explicitly returns
    `Unsupported` on Windows and the frontend's `listen()` falls back to the web-layer microphone by kind
    (that fallback chain was only connected during review B-3 — before that it was broken between the two
    levels, so Windows users were told "this machine does not support system loopback" while the
    microphone worked fine). Still never run on real Windows. Doing it needs WASAPI COM
    (`IMMDeviceEnumerator` + `IAudioClient` + `AUDCLNT_STREAMFLAGS_LOOPBACK`); **do not** take the
    PowerShell + NAudio route (review L-3: that dead `PS_SCRIPT` constant was deleted because it depended
    on a third-party DLL that may not exist).
13. **Identification capability gaps** (two remain after the 1.4.0 fixes; item ① is resolved):
    ① ~~desktop has nothing at all~~ → **Linux desktop works** (Rust captures the pulse monitor with
       `parec`; identification measured successful). Windows still relies on the microphone fallback, see
       debt 12.
    ② Results depend on NetEase's identification service: hit rate is only good in quiet environments
       with phone speakers; in noisy rooms it basically cannot identify. This is not a bug but the
       physical limit of audio fingerprinting.
    ③ **No history** — every identification result goes straight into the play queue, so once the user
       switches away it is unrecoverable. Doing it needs an identification history table in the store.
14. ~~Cross-target i18n translation drift~~ **fixed** (1.4.0 second review, N-11): 5 sites in
    `LyricOverlay.java` and `PlaybackService.java` were aligned to the en.js wording (Previous track /
    Next track / Playback). **Still missing**: a cross-target consistency test with a single glossary
    source — alignment is manual today, so copy can drift again.
15. **Stale log fragments** (review M-4 → second round N-10): **partially fixed**. A "runtime log" pool now
    keeps the newest 4 by `DATE_MODIFIED` (criterion: a ` (N)` suffix marks a historical copy, while the
    suffix-less file is the one being written and never enters the pool). **Still missing**: a one-off
    migration cleanup — fragments already accumulated before the upgrade (32/32/30 on a real device) only
    shrink as they rotate out naturally.

---

## 9. Troubleshooting: symptom → where to look first

| Symptom | Look at |
|---|---|
| All desktop requests time out / top-bar buttons do not respond | The log at `~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt` → any "request timed out (xxx)"; then confirm the `Client` was not wrapped back in a `Mutex` (§7.1) and the worker pool is still 8 |
| Desktop window entirely black, no log file | Whether the software-rendering environment variables are set (§5.5), and on Linux whether a compositor exists |
| The lyric mini window will not open | `[LYRIC]` lines in the log + the frontend `lyric-window-error` toast; on trimmed Windows check whether it fell back to an opaque window |
| Lyric window in the wrong place / will not drag | `~/.config/com.ripple.app.desktop/lyric-pos.json`; the `lyric_save_pos` / `want_reset` logic |
| "New version found" but the version number is inverted | `compareVersion` in `app.js` (fixed in 1.3.9); then check `RIPPLE_VERSION.name` against the Release tag |
| Web version online features 403 / 401 | Whether `.ripple-token` expired (30 min), whether the Host is allow-listed, whether an IP address was used directly (same-origin check). All in `server-security.js`, unit-tested |
| Phone browser cannot connect but the local machine can | It binds 127.0.0.1 only by default; needs `--lan` (trade-offs documented in SECURITY.md) |
| APK will not install / upgrade conflicts | Whether `android/debug.keystore` is committed and unchanged; any signature change means `INSTALL_FAILED_UPDATE_INCOMPATIBLE` |
| Logs missing / shattered into many files | APK: `Download/Ripple-log.txt` (no longer renamed by MediaStore since 1.3.9). Desktop: `logs/` under `app_log_dir` |
| Settings "changed by themselves" | The `store.js` migration chain + `tests/store-migrate.test.js`; an overlay-close race is also possible (§7.5) |
| Chinese in the English UI / Chinese being translated | `walk()` pruning and `SKIP_SEL` in `i18n.js`; `tests/i18n.test.js` |
| CI green but the Release body is wrong | Preview locally with `node scripts/release-notes.js`; check block order / duplicate `###` / the position of the first `---` |
| CI reports "manifest consistency" | Command names or upstream paths disagree across targets (§4.1); run the script to see which |
| The identification button does not appear | Check `window.Recognize.available()`: desktop needs `RippleNative.captureAudio` and `platform==='desktop'`; web/APK need the engine, the microphone API and `AudioContext`. **The desktop does show the button now** (the old claim that it does not is outdated) |
| Tapping identify spins forever | `AudioContext` stuck in `suspended` (§7.7 ③); or wasm never instantiated (§7.7 ①) — check in the console whether `window.RippleAFP.createBuffer().ExtractQueryFP` is undefined |
| Identification always says "couldn't catch that" | Sample rate is not 8 kHz (§7.7 ②); or the room is too noisy |

---

## 10. Your first week

**Day 1 · Get it running**

1. `node server.js`, open the web version, play a song (this alone verifies the weapi protocol still works).
2. `bash tests/run.sh` + `node scripts/check-manifest-consistency.js` to confirm the environment is green.
3. Read `README.md` → `CONTRIBUTING.md` → §2 / §3 of this document.

**Day 2 · Read the code**

4. Follow one path end to end: `nativeCall()` in `netease.js` → `HttpBridge.java` / `bridge.js`
   → `NeteaseClient.java` / `netease.rs` → `Weapi.java` / `weapi.rs` / `server.js`.
5. Read `app/js/lyricfill.js` (~270 lines of pure functions) and its tests — it is the single algorithmic
   source for all four lyric surfaces.

**Day 3 · Change something**

6. Pick a debt from §8 (1 or 3 recommended: comments / docs, lowest risk), fix it, run the full suite and
   commit — get used to the "change → test → CHANGELOG" rhythm.
7. Change some CSS and see it on the desktop (walk through §4.3's "rebuild frontend + recompile").

**Day 4 · Ship once (or rehearse it)**

8. Walk through §6: preview locally with `release-notes.js` → push `main` → dispatch → verify the 6
   assets. Do a small change first to get the flow smooth, then attempt bigger ones.

**Day 5 · Build judgement**

9. Read the historical review reports in `docs/code_review_record/zh/` (Chinese originals) and
   `docs/code_review_record/en/` (English translations, one to one) — **both committed**:
   12 formal reports (`代码审查_1.0.0` … `1.4.0-2`) + `Ripple_1.3.8_Linux实测锐评.md` (9 items),
   plus two raw per-module report directories (8 files for 1.3.0, 3 drafts for 1.3.3).
   Start with `代码审查_1.3.8.md` (53 items) and the two 1.4.0 rounds (30 + 24 items).
   Reading their "not a problem / already fixed" annotations teaches you this project's taste in
   judgement.
   ⚠️ These are **historical snapshots**; line numbers and conclusions are valid only for the version they
   describe — **the code wins**. That directory has its own `README.md` with the full explanation.
10. Read the "Basis" note at the top of every entry after 1.3.0 in `CHANGELOG.md` — that is the
    first-hand material on "why this was changed".

---

## Appendix: quick index

| To find out | Go to |
|---|---|
| User-facing usage / feature list | `README.md` |
| Build environment and "what we deliberately do not use" | `CONTRIBUTING.md` |
| Method-by-method table for the desktop bridge | `desktop/README.md` |
| Security model (token / Host / privacy) | `SECURITY.md` |
| What changed and why, per version | `CHANGELOG.md` (Chinese) / `docs/en/CHANGELOG_en.md` |
| Historical third-party review reports | `docs/code_review_record/zh/` (originals) / `en/` (translations); committed, historical snapshots, code wins |
| Every predicate for version / manifests / build chain | `scripts/check-manifest-consistency.js` (1,371 lines, more comments than code, worth reading) |
| What CI actually checks | `.github/workflows/build.yml` / `desktop-build.yml` (heavily commented) |
| Local troubleshooting (release / build / rendering) | §5.5 / §6 / §7 of this document |
