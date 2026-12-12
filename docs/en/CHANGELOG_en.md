# Changelog

[简体中文](../../CHANGELOG.md) | **English**

The single source of truth for the version number is `version.json` in the root directory. The build script automatically syncs it to several places: Gradle / Java / web page / Service Worker cache name (`CACHE` in `app/sw.js`).

---

---

## 1.6.1 — Thirty-first Version

- **iOS build (IPA)**: after restructuring to Tauri's official mobile layout we now ship an arm64, **unsigned** IPA alongside the APK, Windows, Linux and macOS packages in the same Release. Install it with [iDroid](https://github.com/tiann/iDroid) **v0.6 or newer** — since v0.6 iDroid ad-hoc signs unsigned binaries at install time; on v0.5 and earlier the app installs but crashes on launch
- **Native layer split the official way**: the 2030-line `main.rs` became `lib.rs` (assembly + startup) + `app.rs` (commands shared by all platforms) + `lyric.rs` (desktop lyric window). This is a **hard requirement** for mobile builds, not a style preference — mobile links the lib, the bin never enters the Xcode project
- **No dead buttons on iOS**: the desktop window controls (minimise / maximise / close) are no longer injected on iOS, and the Android-only settings rows (notification playback controls, request notification permission, send test notification) are hidden there too
- **Song recognition on iOS uses the web microphone**: the desktop Rust loopback capture returns `unsupported` on iOS, so the path is now chosen per platform instead of failing after a full 6-second recording
- **Corrected a piece of wrong knowledge that would have misled the next person**: a comment claimed "Tauri mobile has no multi-window". That is false — since Tauri 2.11 mobile supports multiple windows (Android Activity Embedding / iOS scenes). iOS has no separate lyric window because that window's shape depends on `transparent` / `always_on_top` and other desktop-only APIs, and because iOS forbids floating a window over other apps

## 1.6.1 details (technical record)

### (1) Why a restructure was required before an iOS build could exist

An iOS build is not "add a target". Tauri 2 imposes two hard requirements that this repository met neither of at 1.6.0:

| Requirement | State at 1.6.0 | Consequence |
|---|---|---|
| Entry symbol must come from **lib** (`#[cfg_attr(mobile, tauri::mobile_entry_point)]`) | everything lived in `main.rs` (a bin) | the CLI cannot find `start_app`; the Xcode project has nothing to link |
| `[lib] crate-type` must include `staticlib` | only `cdylib` + `rlib` | the CLI reports "Library not found … Make sure your Cargo.toml has staticlib" |

`staticlib` is the hard requirement for iOS (Xcode links a `.a` static library); `cdylib` is the hard requirement for Android. This project only ships iOS right now (Android goes through the older WebView + Java path, not Tauri), but keeping both means a future Android build needs no second restructure.

The resulting layout:

| File | Contents | Platforms |
|---|---|---|
| `lib.rs` | Builder assembly, the `generate_handler!` command table, `run()` | all three |
| `app.rs` | network commands, logging, language, permissions, audio capture, single-instance lock | all three |
| `lyric.rs` | the separate lyric window (7 commands on `LYRIC_WINDOW`) | `#[cfg(desktop)]` |
| `main.rs` | 12 lines, just calls `ripple_desktop::run()` | desktop |

Every arm of `generate_handler!` carries `#[cfg(desktop)]` where relevant. That is a supported tauri idiom (the macro copies the command's attributes onto the match arm). Measured locally: **cfg strips the whole arm before the macro is resolved**, so a cfg'd-out command does not fail because "that macro does not exist". That detail is what makes "one command table, opened per platform" viable instead of requiring two tables.

### (2) Why iOS has no separate lyric window (a wrong comment almost became tech debt)

While restructuring I wrote, from intuition, "Tauri mobile has no multi-window, so the lyric window is desktop-only". Reading the upstream source proved that **wrong**:

- Since **2.11.0** Tauri supports mobile multi-window (changelog #14484: "Support creating multiple windows on Android (Activity Embedding) and iOS (scenes)"; present in 2.12.7)
- `WebviewWindowBuilder::new`, `Manager::get_webview_window` and `scale_factor()` all **compile and run** on mobile (`tauri-2.12.7/src/lib.rs:602-627`, `webview_window.rs:101`)
- What really is desktop-only is the whole "Desktop APIs" impl block of `WebviewWindowBuilder` (`webview_window.rs:495-497`): `transparent` / `always_on_top` / `decorations` / `skip_taskbar` / `set_ignore_cursor_events`

The lyric window's shape depends entirely on those methods. More fundamental still is the product boundary: iOS does not allow one app to draw a floating window over another — not "we did not request the permission" but "there is no such permission".

So the conclusion stands (no lyric window on iOS) while the **reason changed**. Getting the reason right matters: with the wrong reason written down, the next person concludes "this will work once Tauri supports multi-window", which will never arrive.

### (3) Why an unsigned IPA is usable (this had to be proven before writing code)

"Unsigned" sounds like "cannot install". Both ends were checked first:

**Build side**: `tauri ios build --no-sign` in tauri-cli 2.13.0 passes `CODE_SIGNING_REQUIRED=NO / CODE_SIGNING_ALLOWED=NO / CODE_SIGN_IDENTITY=""` to xcodebuild, then **never runs `xcodebuild -exportArchive`** — it zips the `.app` out of the `.xcarchive` into `Payload/xxx.app` itself with Rust's zip crate (`crates/tauri-cli/src/mobile/ios/build.rs:530-546` plus `create_ipa()`). That path needs no certificate, no team, no `ExportOptions.plist`.

**Install side**: users install with iDroid (native iOS on Android). Since iDroid **v0.6** (PR #543, merged 2026-12-12) it **ad-hoc signs unsigned arm64 Mach-O binaries at install time** (`guest/installer/idroid-installd.m`, `adhoc_sign_file()`, appending a minimal `LC_CODE_SIGNATURE`). On v0.5 and earlier the app installs but crashes on launch with `dyld: missing code signature` — which is exactly why the version requirement belongs in the README rather than a vague "install it with iDroid".

iDroid's validation only checks three things: an arm64 slice exists, the file is not truncated, and there is no `LC_ENCRYPTION_INFO_64`. **The constraint is "must not be encrypted", not "must be signed".**

**Known limitation (written into the README rather than glossed over)**: unsigned means no entitlements, and such builds cannot read the keychain under iDroid (`errSecMissingEntitlement -34018`; issue #891 is still open). Ripple keeps its login state in its own config directory and does not use the keychain, so it is unaffected.

### (4) One shell, two systems: `platform` cannot be hard-coded

`bridge.js` used to hard-code `platform` as `'desktop'`, because only a desktop shell existed. From 1.6.1 the same Tauri shell also produces an iOS build, and hard-coding causes three real defects:

| Site | Consequence of hard-coding `'desktop'` |
|---|---|
| Window control injection | iOS is full-screen and undecorated, so the result is three dead buttons that also cover the page's own top-right buttons |
| Four Android-only settings rows (notification playback controls etc.) | the frontend hides them by "not Android", so on iOS they reappear and do nothing when toggled |
| Song recognition | iOS is judged desktop → goes through Rust `captureAudio` → `audio_capture` returns `unsupported` on iOS → **fails only after a full 6-second recording** |

The criterion uses the UA (WKWebView always carries iPhone/iPad/iPod; iPadOS 13+ masquerades as Mac in its desktop UA, so "Mac + more than one touch point" covers iPad).

At the same time the "Android-only" criterion was split out of `isDesktopShell()` into `isNativeNonAndroidShell()`: the former means **desktop** (used for "collapse low-frequency groups" — a wide desktop should not collapse, an iOS phone screen should, the two are opposite), the latter means **any non-Android native shell**. One predicate serving two opposite meanings was the easiest trap to leave in this release.

### (5) The four reds on the first CI run — two of them were invisible locally

The first push turned both workflows red. Each of the four was traced, and **every one was introduced by this restructure**, not by the environment:

| # | Symptom | Cause | Reproducible locally? |
|---|---|---|---|
| 1 | Rust tests red on all three platforms, proc-macro panic at `src/lib.rs:139` | `generate_context!()` moved into the lib, so it reads `frontendDist` (`../dist`) at **compile time**, while the test job only runs `cargo test --lib` and never assembles the frontend | **No** — the local `desktop/dist/` was left over from an earlier build and happened to exist |
| 2 | Two 1.4.1 historical guards red | they hard-coded a read of `main.rs`, while `prefer_opaque` / `linux_has_compositor` now live in `lyric.rs` | yes |
| 3 | 1.4.2 L-3 red | same as above | yes |
| 4 | 1.4.2 M-5 red | the CHANGELOG said `JS 测试 **694 → 711**` while the check wants `JS 测试 694 → **711**` (`**` in front of the number breaks the match) | yes |

Number 1 is the one worth remembering: at 1.6.0 and earlier this code lived in `main.rs` (a bin), and `cargo test --lib` **does not compile the bin**, so "the test job needs no frontend" held for years. Moving the entry point into the lib invalidated that premise — a **side cost of a structural refactor**, not a mistake by any one person.

Reproducing locally is trivial: `rm -rf desktop/dist && cargo test --lib` produces the identical panic; then `bash desktop/build-frontend.sh` and it is green again. **A textbook case of "works on my machine"**: the local `dist` was dirty state, while CI always starts from a fresh checkout.

The fix: add `setup-node` + `build-frontend.sh` to the test job, and it must come **before** `cargo test`. No workaround such as hiding `generate_context!` behind `cfg(test)` — the Context is a genuine dependency shared by all platforms, and hiding it only buries the problem.

For 2 and 3 the fix was to widen the **read scope**, not to weaken the assertions: a new `NATIVE_RS` constant concatenates `lib.rs`/`app.rs`/`lyric.rs`/`main.rs`. The facts those guards defend ("on Windows, `prefer_opaque = true`") have nothing to do with which file the code sits in; hard-coding a filename is what makes a refactor turn historical guards red, and that is the recurring "criterion drifts with implementation location" failure.

Guard `(17)` pins number 1: the test job must include `build-frontend.sh`, must include `setup-node`, and assembly must precede `cargo test`. Mutation-verified: removing the assembly step turns it red.

(While writing that guard I hit a small trap: slicing the job with `/^\s+test:$/m` anchors on the blank lines **before** the job name, because `\s` matches newlines — the slice came back as newlines only and the assertion saw an empty string. `[ \t]+` is what actually lands on the name line.)

### (6) The iOS artifact checked item by item (CI green is not the same as correct artifacts)

Following this project's standing rule, a green CI is not enough — the IPA was downloaded, unpacked and checked item by item:

| Item | Measured |
|---|---|
| Structure | `Payload/Ripple.app/` plus 13 entries, conforming to the IPA layout |
| Binary | `Mach-O 64-bit arm64 executable`, 5,852,416 bytes (PIE + TLV descriptors) |
| `CFBundleIdentifier` | `com.ripple.app.desktop` |
| `CFBundleShortVersionString` / `CFBundleVersion` | both `1.6.1` (derived from `version`, no hand-written ninth copy) |
| `MinimumOSVersion` | `15.0` (matches `bundle.iOS.minimumSystemVersion`) |
| `NSMicrophoneUsageDescription` | **actually merged in** — without it, requesting the microphone on iOS terminates the process |
| `UIApplicationSceneManifest` | absent (single-window app, as intended) |
| Frontend assets | `js/app.js` / `bridge.js` / `css/layouts.css` / `lyric.html` are embedded in the binary; `sw.js` is correctly **absent** |
| Signing | **no** `_CodeSignature`, **no** `embedded.mobileprovision` — exactly what "unsigned" should look like, and the precondition for iDroid v0.6+ adding an ad-hoc signature itself |

### Version and tests

- JS tests 694 → **711** (this round only touched the desktop and native layers; the 16 new guards are listed below)
- Rust unit tests **38** (`cargo test --lib`, all green)
- Java tests **32**
- **The first CI run went red in four places — all four were real regressions introduced by this restructure** (see section (5) below)
- New guard file `release-1.6.1.test.js`, **17** tests, six of them mutation-verified (removing `staticlib`, dropping `mobile_entry_point`, hard-coding `platform` back to `'desktop'`, lowering the threshold back to 6, dropping the `feat/ios-*` trigger, dropping the frontend-assembly step from the test job — each was confirmed red before being trusted). They pin: the post-restructure file layout, `crate-type` containing `staticlib`, `mobile_entry_point` living in the lib, the command table opening per cfg, the shape of the CI iOS job, the IPA being collected into the Release, the artifact-count threshold rising to 7, `platform` not being hard-coded, `isDesktopShell` / `isNativeNonAndroidShell` staying separate, and `Info.ios.plist` carrying `NSMicrophoneUsageDescription` (without it, requesting the microphone on iOS **terminates the process**)

## 1.6.0 — Thirtieth Version

- **Artist pages**: tap an artist name in any track row or search result to open one. Three sections — top 50 / all songs / albums — plus a segmented biography and similar artists. The back button returns to wherever you came from. Search also gained an Artists section
- **Playlist management**: create, rename, edit description, add songs, remove songs, reorder, public/private and delete — eight actions in total. The "Manage" entry only appears on your own playlists
- **Genre browsing**: a horizontally scrollable strip of popular genres sits right under the All / Lossless / Local / Online chips in the library; tapping one opens the full genre catalogue
- **Hero card carousel**: the hero section went from one card to three draggable cards — roam picks, relax picks and radar playlists. Dots show the current page and it advances every 7 seconds; the last two can be switched off in Settings
- **Two already-dead endpoints fixed**: hot searches (`search/hot/detail` had long returned 404; now `hotsearchlist/get`) and VIP info (`vip/info/v2` also 404; now `music-vip-membership/client/vip/info`). The latter is why the VIP badge, level and expiry date in your profile were always empty
- **"Charts → All" now uses the chart summary**: one request brings back cover / name / update frequency / track count instead of pulling each chart's tracks one at a time
- **Hot searches are no longer six hard-coded words**: the previous release only rewired the endpoint; this one connects the live list
- **The first screen no longer jumps, and several misalignments are fixed**: the hero changed height three times while the app loaded (subtitle line count, dot row appearing, font metrics); the hero buttons differed by 29px between cards; a missing `>` in the dot template parsed three dots into one; artist cards ran off the right edge; the membership badge's gold background filled the whole row; the New playlist button was not aligned with the count on its right; the genre strip in the library could be dragged up and down
- **The artist name on the player page is now actually tappable**: the rendering code in the previous release was right, but the cache stripped `artistIds` from any track that had been played — the input was wrong. The cache no longer loses those fields, and older tracks backfill them automatically
- **macOS build added**: Apple Silicon (arm64) `.dmg` and `.app.tar.gz`, in the same Release as the APK, Windows and Linux packages. The package is neither signed nor notarised; if opening it says "is damaged", clear the quarantine flag with `xattr -dr com.apple.quarantine /Applications/Ripple.app` (since macOS 15, right-click → Open no longer works for a quarantined unsigned bundle)

## 1.6.0 details (technical record)

### (0) Code review at 1.6.0 freeze — all 31 findings fixed

Before release, 1.6.0 went through a full code review. The report lives at
`docs/code_review_record/zh/代码审查_1.6.0.md` (English: `docs/code_review_record/en/Code_review_1.6.0.md`).
Four independent reviewers read the diff in parallel, the lead re-checked every item against the
source, and 23 mutation experiments were run. 31 findings total: **3 blocker / 6 high / 9 medium /
10 low / 3 docs-and-tests**. All are fixed in this release; guards went from 653 to **694**.

**The three blockers**

- **H-1 Tapping a row on the artist page did nothing** — the flagship feature's main path was dead.
  `findTrack()` is a **hand-maintained** lookup list with seven containers registered, and the artist
  page's own `_arCur.hot` / `_arCur.songs` were missing → it returned null → the click handler bailed
  out silently. The exact same trap had already been hit once in this release, on a different page
  (the comment above the function even says "skip this registration and rows will silently do
  nothing"). Fix: two lines in the lookup list, plus an `#arList` branch in the document-level
  delegation whose playback context uses `arPlayingList()` — same fallback rule as `renderArTab`.
- **H-2 "Make private" hit a path that does not exist upstream** — measured `playlist/update` →
  404 "interface not found"; all 14 candidate paths 404; the only working one is
  `playlist/update/privacy`. Root cause: a hard-coded `privacy: 0` in the reference implementation was
  misread as "0 is a marker, so going private needs a different path", and that wrong reasoning was
  copied verbatim into all three backends. Fix: one path, two values (10 private / 0 public) on all
  three. This is the **second** time this repository has shipped the same wrong path on all three
  backends at once.
- **H-3 The i18n meta-test was blind to every new remote container** — flipping a remote artist name
  from `true` to `false` (i.e. dropping `data-i18n-skip`) left all 75 tests green across three suites,
  because the meta-test only matches `X.textContent = <variable>` while `setMaybeRemoteText` writes its
  formal parameter `text` → into the "unresolved, skip" bucket. 1.6.0 introduced the largest batch of
  remote containers in this repo's history (9 artist + 5 genre + 3 hero), and they landed exactly in
  that blind spot. Fix: a separate assertion that every write to a remote container passes `true`.

**The six highs**

H-4 the hero's 7-second auto-rotation **never started** (`startHeroAuto` ran at boot — when only one
card existed, so the single-card early return fired — and after a drag or a dot tap; `renderHeroTrack`,
the only path where cards actually multiply, never called it). Measured in a real browser: 0 timer
schedules before the fix; after it, `translateX(0px) → -476px` and dot 0 → 1 within nine seconds. The
guard is now anchored on "state changed", not "listeners bound".
H-5 enabling a home-page card in settings took up to ten minutes to appear (the cache short-circuit
fired when *any* card had data, while filling only populated cards that were enabled at the time).
H-6 playlist reordering submitted playlists saved from others (upstream only accepts the full id list
of your own playlists). H-7 the artist page subtitle stayed Chinese in the English UI (bare-concatenated
unit words, wrongly marked remote). H-8 the `.no-transition` class never existed in CSS, so "instant
snap" actually played the transition. H-9 the description editor read the wrong field (the mapping
produces `desc`, the editor read `description`) → the dialog was always empty and saving overwrote the
upstream description with an empty string.

**The nine mediums and ten lows**

M-1 "remove songs" (backends and the API layer had supported `op=del` all along; only the UI was
missing, so the "eight actions" claimed in the changelog were really seven). M-2 three self-built
panels now register in the modal stack (on the APK, pressing Back with a panel open exited the app
while the panel stayed on screen). M-3 the cache branch calls `renderHeroTrack()`. M-4 visibility
changes sync `_plCache`. M-5 dropped a hot-tags request whose result was written but never read.
M-6 one comment template (comments past page two could be read but not liked, replied to, or
expanded). M-7 the artist page no longer caches an empty result with no TTL. M-8 43 backend
validation messages got English translations and the toast subtitle now goes through `TT()` (while
remote data is not translated). M-9 length counting is by code point on all three backends (a
40-emoji playlist name used to be accepted on desktop and rejected on the APK and the web build).
L-1/L-2 follow from H-8. L-3 a quick flick really turns the hero page now (it was only a promise in a
comment). L-5 `privacy` parsing widened. L-6 upstream developer wording no longer reaches the user.
L-7 removed a `/301|250|401/` regex that misclassified unrelated errors as "needs sign-in". L-8
`_shortCount`'s Chinese units no longer leak into the English UI. L-9 the floor button uses the same
`fmtN`. L-10 QR sessions moved into a Set (opening two dialogs and closing the first no longer stops
the second's polling).

**The three docs-and-tests items**

D-1 guard counts (36 / 37 / 39 across files) reconciled to the measured **37 = 16 + 14 + 7**.
D-2 the 13 duplicate keys in `en.js` removed, with a guard. D-3 two real-browser tests were flaky under
load (also red on the 1.5.5 baseline, so not a regression from this version): in `release-1.5.5.test.js`
the corner-radius criterion changed from "at least 10 frames" to a duration-based sample with two
retries; in `accordion-collapse-height.test.js` the blanket fixed `sleep` calls were replaced by waiting
on the product's own `.acc-busy` transition marker plus a quiet-height window (measured: the expand
transition has a 127.81 -> 132 plateau, and the height is still at full value for the first 100 ms after
collapse is requested, so guessing durations necessarily misfires). Not one assertion was loosened, and
injecting a 10 px residue still turns it red.

**The methodology worth remembering**

The report's §9 points out that 1.5.3's root-cause recommendation — "one entry function per rendering
target, one template function per entity, every new container registered in `findTrack`" — had **gone
unimplemented for three versions**, and two of this version's three blockers (H-1, H-3) are variants of
it. This round turned it into **two meta-guards** (`tests/meta-guards-1.6.0.test.js`): (1) every literal
class name passed to `classList` must exist in CSS or HTML; (2) every container that renders tappable
track rows must have a data source registered in `findTrack`. **One guard that catches a class of bug is
worth more than fixing one instance.**

**Three numeric errors in the report itself (corrected here)**

The review report miscalculated a few things too, verified while fixing:

- D-1 says the handbooks claim "15 + 22 + 2 = 39"; the working tree already said **16 + 14 + 7 = 37**. What actually needed fixing was the stale block in the CHANGELOG and the per-block breakdown in the English edition.
- §7 says each backend has **47 = 27 old + 20 new** commands. Measured by extracting the case tables: 1.5.5 had **28** old commands per backend, 1.6.0 added **19**; after `playlist_subscribe` was retired the count is **46 = 28 + 18**.
- So the "19 commands" wording in `tests/release-1.6.0.test.js` became **18** (`NEW_CMDS` only ever had 18 entries; the prose over-counted by one).

**One process failure worth recording**

While building a mutation baseline, a teammate used `git stash --include-untracked`, which stashed the
**shared working tree including two other members' uncommitted work** for about a minute. It was fully
restored and verified file by file, but on a shared tree a baseline must be made by copying to `/tmp`,
never by stashing. The same round also hit a second trap: this repo's comment stripper is a zero-dependency
tokenizer, and **an inline backtick inside a comment is treated as the start of a template literal**,
swallowing a large block of real code — which makes a guard "look right but stay green under mutation".
Every static-source guard now uses the real tokenizer from `scripts/strip-comments.js`.


> This release is different in nature from 1.5.5. 1.5.5's six items were all "the code looks right,
> what the eye sees is wrong"; 1.6.0 is **new capability** (artist pages, playlist management,
> genre browsing, the hero carousel) plus **two endpoints that had silently died**. The guards
> therefore split into three kinds: the three backends must agree command by command, the retired
> paths must be gone entirely, and the new behaviour must be pinned down.

### ① Artist pages: a second-level page rather than a sixth tab

The bottom bar already has five entries. A sixth would leave each about 62px wide, and two-character
Chinese labels would wrap vertically. An artist page is also, in the actual usage path, "something you
tap into from a song" — making the artist name tappable fits that better than inventing an entry point.

Artist names are real `<a>` elements (`data-artist-id`), not a `<span>` with a click handler. The track
row itself is `role="button"`, so a nested `role="button"` would be a button inside a button: screen
readers announce "button inside button" and the keyboard gets an extra stop. A link has neither problem.

All clicks go through one **document-level capture-phase delegate**. Track lists are rebuilt wholesale
via `innerHTML`, so per-element bindings would all die on every redraw — a trap this repository already
fell into in 1.2.2.

### ② Playlist management: permission has to be known in advance, not read off an error code

Upstream returns the **same** `{code:301, message:'系统错误'}` for "editing someone else's playlist" and
for "not signed in". The two are indistinguishable from the response. So permission cannot be decided
after the click — it has to be computed when the playlist is opened, from
`playlist.creator.userId === my uid`. Only then is the "Manage" entry shown, which means the user never
sees an action that is guaranteed to fail.

Deletion asks for **one** confirmation only (no typing the playlist name), with copy that states plainly
that it cannot be undone.

### ③ The two dead endpoints

| Command | Old path | Measured | Now |
|---|---|---|---|
| Hot search | `search/hot/detail` | **404, endpoint not found** | `hotsearchlist/get` |
| VIP | `vip/info/v2` | **404, endpoint not found** | `music-vip-membership/client/vip/info` |

Neither was guessed: the new paths come from the corresponding modules of the reference implementation
`NeteaseCloudMusicApi 4.34.1`, and both were confirmed by direct requests. The hot-search symptom is a
search page that never shows trending words. The VIP one was subtler — it sits inside `status()`'s
sequential requests, its failure was swallowed by an outer `catch`, so the VIP badge, level and expiry
date in the user's profile were **permanently empty**.

### ④ Hero carousel: transform rather than scroll-snap

During a drag the cards must follow the finger, and after "turning a card off in Settings" the app must
programmatically re-position onto a legal one. With `transform` both share a single state
(`_hero.index` + `_hero.dx`); `scroll-snap` would require reverse-engineering "which card did we stop on"
from `scrollLeft` and the card width — and the card width changes with the viewport, so every resize
would need a recomputation.

Both ends are damped: dragging right on the first card, or left on the last, moves only a third of the
distance so the user can feel the boundary. The commit threshold is `max(40px, card width × 22%)` — a
pure ratio is too twitchy on small screens, a pure pixel value too sluggish on large ones.

### ⑤ A guard that has to be satisfied before anything else

Any newly added "DOM that holds text" forces a decision in `tests/i18n-skip-sel.test.js`'s H-1
meta-test: does it belong in `REMOTE_CONTAINERS` (remote data, must be pruned from translation) or
`LOCAL_CONTAINERS` (local copy, may be translated). Eight containers were added this round, each
classified by what is actually written into it:

- those written through `setMaybeRemoteText(..., true)` (genre names, per-genre playlist counts, artist
  name/subtitle/bio/similar artists) attach `data-i18n-skip` themselves and stay out of both lists;
- `arIntroMore` (`TT('展开')`), `arMoreSongs` (`TT('加载更多')`) and `pickN` (a bare number) are
  registered as LOCAL.

The artist biography is written with `appendChild(createTextNode(...))` rather than
`el.textContent = ...`: the latter is caught by the meta-test as "an unidentified variable writing to
textContent", because static analysis cannot tell which container that element lands in.

### ⑥ Hot searches: the pipe was rewired, the tap was never opened

1.6.0 did switch the hot-search endpoint on all three backends from `search/hot/detail` (404 in
practice) to `hotsearchlist/get`, and `Netease.hotSearch()` did get a correct parser — but
`renderSearchDefaults()` **never called it**. The six words on screen were constants hard-coded back
in 1.0.

This is the textbook "all tests green, what the user sees is broken" shape: the guards checked
"the old path must be gone" and "the new path must exist", but never "what is displayed comes from
the endpoint". The guard added now asserts directly that `renderSearchDefaults` calls
`loadHotWords()`, and that it no longer writes `#hotWords.innerHTML` itself.

The fallback words stay, but they are **not written into the cache** — after one offline session,
the real list must reappear the moment the network is back, not when the cache expires.

### ⑦ Artist pages had no entry point: search was missing a whole branch

1.6.0 added the artist page, but search results only had playlists (type=1000) and songs (type=1).
The only entry was the small second line of a track row, which is essentially undiscoverable on a
phone — the entire artist page was dead weight.

`type=100` was added (search artists, readable anonymously; verified response
`{artistCount, artists:[{id,name,picUrl,albumSize,musicSize,alias}]}`), with an "Artists · N"
section at the top of the results.

Artist cards **cannot reuse `.gcard`**: that is a 1:1 square cover plus three lines, 225×273 each.
Measured in a real browser, two of them eat the whole first screen and the playlist and song
sections are a full scroll away. They became a compact horizontal card (56px round avatar, name,
two numbers), 273 → 96 in height, six to a screen.

### ⑧ The artist name on the player page did nothing

`renderNP` wrote `$('#npArtist').textContent = [t.artist, ...].join(' · ')` — plain text. It now
reuses `artistLinkHTML()` from the track rows.

One trap: `#np` is a full-screen overlay, and **without collapsing it first** `go('artist')` only
switches the page behind it — from the user's side, "tapping the artist name does nothing". So the
delegate checks `classList.contains('open')` and calls `closeNP()` first.

### ⑨ Hero cards jammed together, plus a grey band underneath

Two separate problems, both on `.hero-stage`.

**Jammed**: 1.6.0 used `gap:0` with cards at 100% width, so the next card only showed through the
stage's 18px right padding — and the corner radius is 26px. The sliver is narrower than the radius,
so what you see is "the right edge of one card", not "another card". Now `gap:12px`.

⚠️ After adding the gap, `heroStep()` has to include it in the offset, or every page turn falls
12px short and the third card ends up 24px off. Measured: before the fix card 3 stopped at x=38.2
(should be 18); after, exactly x=18.

**Grey band**: `overflow:hidden` was there to hide the next card horizontally, but it cropped
vertically too. The card shadow `0 20px 40px -26px` extends about 34px below the card, while the
stage bottom is only 16px below it — so the shadow got cut into a straight edge at the stage bottom.

Pixel measurements (500×644 viewport, card bottom 270.9, stage bottom 286.9):

| | Behaviour |
|---|---|
| `overflow:visible` | from y271, 209 fades smoothly to 241 (the background) at y305 |
| `overflow:hidden` | at y287, 226 **jumps straight** to 241 — a grey band on screen |

The fix is `overflow:visible` plus `clip-path:inset(-8px 0 -48px 0)`: `inset` accepts negative
values, so the negative top/bottom extend the clip region down far enough for the shadow to fade
out naturally, while left/right stay 0 and the next card is still hidden. After the fix the fade
region went from 16px to 42px with no jump.

### ⑩ The membership badge dragged a long tail

`.acct .who span{display:block}` is a **descendant** selector, and it matched the
`<span class="badge">` after the nickname. On specificity, `.acct .who span` (0-2-1) beats
`.acct .badge` (0-2-0), so the badge was stretched into a block box.

Measured at 390 width: the badge box was **326px** wide while the text "Vinyl VIP V3" inside it was
56.6px — the other 270px was all gold background.

Changed to `.acct .who > span` (direct child). After the fix the badge is 64.5px (48.5 text plus
16 padding) and `display` is back to `inline-flex`.

This is the **same class of bug** as `.r-tx span` matching the separator in 1.6.0: a descendant
selector written too broadly, swallowing another layer of the structure.

### ⑪ Genre browsing was on the wrong page

On Discover it sat between the "Recommended playlists" and "Charts" carousels, reading as a third
content block. But it is a **filter** — the same kind of thing as All / Lossless / Local / Online.
Moved under those four chips in the library, where it becomes recognisable.

Removing the block also orphaned the standalone "All ›" button, so the chip row now ends with an
"All genres" chip; otherwise the full catalogue would have no entry point.

### ⑫ The New button sat higher than the text on its right

Not a margin problem. `.sec-head{align-items:baseline}` met two elements whose **baselines come from
different places**:

- "＋ New" is a `<button>` containing an svg (12×12) plus text. A button's baseline is the baseline
  of its last line box, and the svg is a replaced element aligned to the bottom by default — it
  makes the line box taller, pushing the text baseline down, and the whole button with it.
- "Sign in to see this" is a plain text `<span>`, whose baseline is just the text baseline.

Measured: the button's text box at y=445.4, the hint's at y=449.4 — 4px apart.

The fix is `align-items:center` on that row (`.sec-head-ctr`) plus `display:block` on the svg.
After the fix the centre-line difference is 0.5px.

⚠️ `:has()` **cannot** be used here: it needs Chrome 105+, the minSdk is 24, and on an old WebView
the whole selector silently fails — the symptom returns exactly as before, with no error. An
explicit class name is used instead.

### ⑬ This release touched no backend interface

All eight items are front-end fixes. One test guards that fact: `hot_search` still points at
`hotsearchlist/get` on all three backends, and must not be switched to another upstream path just
to "make hot searches look better".

### ⑭ The hero changed height three times while the first screen loaded

What the user sees is "the home header jumps when the app opens, leaving odd gaps below". Frame-by-frame sampling in a real browser (reading `getBoundingClientRect` every 8ms) found **three independent causes**, each contributing its own jump:

| Time | stageH | What changed |
|---|---|---|
| t=551ms | 205.5 | Initial: kicker is the Latin "Daily Mix", subtitle "正在读取你的口味…" is one line |
| t=1314ms | 227.0 | kicker becomes the Chinese "无限漫游"; subtitle becomes the fallback copy, **wrapping to two lines** |
| t=2059ms | 207.5 | subtitle becomes "title · artist", back to one line |
| t=2405ms | 223.5 | the second and third cards arrive and the **dot row goes from hidden to shown** |

The three causes:

**① Subtitle line count** (19.5 ↔ 39.1px). The content is swapped asynchronously: placeholder (one line), fallback copy (two lines), track name (one line). The fix gives `.hero p` a `min-height:39.1px` (two lines), leaving whitespace when it is one line. Single-line truncation was not used — it would cut off the artist name, which is exactly what tells the user whether they want to listen.

**② Dot row visibility** (0 ↔ 16px). `#heroDots` was toggled with `hidden` in 1.6.0: `display:none` whenever there were one or fewer cards. The fix keeps the container **always in the layout** (CSS gives it a fixed `height:6px` plus 10px top margin), and JS only adds or removes the `<i>` children, never touching the container's visibility.

**③ The kicker's line box differs by 2px** — the subtlest one. `.hero .kicker` used `line-height:normal`, so the line box height came from the **current font's metrics**: a Chinese fallback font has larger ascent/descent than a Latin one, measured at 11px for Latin and 13px for Chinese at a 9px font size. The initial HTML says `Daily Mix`, it gets swapped for Chinese at runtime, and the hero grows 2px. The fix pins `line-height:13px` (the larger of the two) — pinned rather than `normal` because *which* is larger depends on which fonts the user has installed; on a device without Chinese fonts the Chinese text may fall back differently.

Fixing only the first two still left a measured 2px jump, so all three had to be fixed together. Afterwards, from the first frame until all three cards are ready, `stageH` stays at 243.0 and `roamH` at 227.03 — zero movement.

The guards are three separate tests (⑩-①②③), each mutation-verified: removing `min-height` → ① red; removing the container `height` or restoring `dots.hidden` → ② red; going back to `line-height:normal` → ③ red.

### Version and tests

- JS tests 616 → **694**
- Rust unit tests **38**, unchanged
- 36 new guards in this release (`tests/release-1.6.0.test.js`: 15 for the new features, 21 for the on-device fixes)
  > Note: this line is the count as recorded at the time. The measured value at 1.6.0 freeze is **37** (16 + 14 + 7); the summary at the top of this file and `scripts/test-count.js` are authoritative.

### (15)–(20) Fourth round of on-device feedback: six independent defects

**(15) The genre strip could be dragged vertically.** The chip's 44px touch target is a
pseudo-element overflowing 9px at each end; `overflow-x:auto` implicitly makes `overflow-y`
`auto`, so the container gained scrollable content. Measured `clientHeight 30 / scrollHeight 35`
— exactly 5px of drag. Fixed by restoring 11px of vertical padding and cancelling the space
with an equal negative margin (the same numbers `.chiprow` already uses).

**(16) "Try these" was empty before any song had been played.** It read `Store.all()` (the
library), which is blank on a fresh install; more importantly the semantics were wrong — this
block exists to answer "I don't know what to search for, just play me something", so it must
not depend on private data. It now reads chart hits (`toplist` for the chart, then
`playlistTracks` for the tracks — `toplist()` only returns summaries, no tracks), falling back
to play history and then the library offline. The playback context is now "the list on screen",
matching play history.

**(17) Artist cards ran off the right edge.** `.grid`'s `1fr` has an implicit `min-content`
floor, and artist cards contain a 56px round avatar plus a non-breaking subtitle, so the column
stretched past the container. Measured (462px content): columns computed to `231.016 / 237.922`,
the second column's right edge at 499 — past the container's 481. With `minmax(0,1fr)` the two
columns split evenly (225.5 / 225.5) and land exactly on 481.

**(18) The switcher under the hero displayed incorrectly.** The dot template was written as
`<i data-hi="${i}"${…}</i>` — **missing the `>`** between the count interpolation and the
class condition. The browser parsed the output as "one `<i>` whose attributes contain `<` and
`i`", making the last two dots children of the first: three dots in the source, one in the DOM,
and that one was the 16px-wide active pill. Adding the `>` fixes it. Worth recording: guard
⑩-② checks that the *container* has a fixed height, and it stayed green on this bug — so the
new guard measures the template string's shape directly.

**(19) The hero buttons on the three cards were not aligned.** The titles differ in line count
(card 1 has a `<br>` so it is always two lines; card 3 "Radar" is one), and the hero's height is
content-driven, so one fewer title line moved the subtitle and buttons up a line. Measured
button y: `roam 219.3 / relax 190.3 / radar 219.3` — a 29px gap. Pinning `.hero h2` to two lines
tall (in `em`, so it follows the responsive font size) puts all three at 219.

**(20) The QR dialog's "Sign in with the app" button: built, then withdrawn (on-device proof it cannot work).**

This one deserves its own write-up because it was **implemented and then removed**, and the reason
was on-device evidence, not a hunch.

The idea: Ripple runs *on* the phone, yet scanning requires a *second* device. On the same device
the user has to bring the NetEase app forward and point it at the screen, and most ROM scanners
cannot scan their own display. So when the client was installed, hand
`https://music.163.com/login?codekey=<unikey>` to it and let it show its own confirmation page.

On-device testing (this phone, current NetEase client) disproved that assumption with three
independent pieces of evidence:

1. `cmd package query-activities -a VIEW -c BROWSABLE -d "https://music.163.com/login?codekey=…"`
   matches only a **browser** — zero NetEase entries. Its https intent-filter declares
   `audio/*`-style MIME types only, so a plain https link does not match.
2. Even forcing the link at `com.netease.cloudmusic/.activity.RedirectActivity` with
   `am start -n` makes it **hand the link to the browser** (landing on
   `c.163.com/m/login?codekey=…`) — it never shows its own confirmation page.
3. `orpheus://login?codekey=…` does match and does launch the client, but it stops at the splash
   ad and then the main screen — **no login confirmation page**.

Conclusion: the client only accepts codes produced by its own scanner; it does **not** consume a
login link handed to it by another app. The button promised something the client cannot do —
lit, but opening a browser, which is worse than absent. The feature is therefore not shown: the
front-end button, the bridge methods and the native implementation are all removed together, and
guard ⑪-⑥ now holds the opposite line — "do not add this back".

> A fact only the device revealed: even adding the Android 11+ `<queries>` element so that
> `queryIntentActivities` can see the client would just make the button light up — tapping it
> would still open a browser. Package visibility decides whether you can *see* the client; the
> real problem here is that the client does not consume the link at all.

All six guards (⑪-①～⑥) were mutation-verified: reverting the chip padding → (1) red;
`renderSearchDefaults` back to writing `Store.all()` → (2) red; `repeat(…,1fr)` → (3) red;
removing the `>` → (4) red; deleting `min-height` → (5) red; adding the button or bridge method
back → (6) red (verified separately for the front end and the native side).

> (6) was **green** on the first mutation attempt — it asserted on the word
> `queryIntentActivities` appearing somewhere in the file, and a comment inside the
> implementation happens to contain it. It only went red after tightening to "must actually
> `return` its result". That "the guard asserted on a comment" false-green is the one failure
> mode only mutation testing catches.

---

### (21)–(22) Fifth round of on-device feedback: the artist name on the player page is not tappable

**(21) The artist name on the player page is plain text.** The previous round (⑧) had already
switched `#npArtist` to render via `artistLinkHTML(t)`, yet on the device it still did not respond.
The root cause was **not** in the rendering layer — the data had been stripped:

`rememberOnline()` copied only 11 fields into the `onlineCache` record, dropping `albumId` and
`artistIds`. `findTrack()` searches `onlineCache` early in its order — so **once a track has been
played**, the player page receives that id-less object, and `artistLinkHTML()` falls back to plain
text by design (better no entry than a link that does nothing). The rendering code was right; the
input was wrong.

Both halves had to be fixed:

- **Write side**: `rememberOnline()` now copies `albumId` / `artistIds` into the cache record.
- **Read side**: `renderNP()` asynchronously backfills a missing id via `song_detail` and repaints
  in place — otherwise **records already on disk** from before the upgrade could never be fixed.
  A `_npArtistSeq` token invalidates stale backfills so fast track switching cannot paint one
  track's data onto another.

**(22) The artist name's rendering was extracted into `paintNpArtist()`.** That line now has to
both *decide* text-vs-link from the data and *repaint in place* after the ids arrive. Keeping the
predicate and the paint in two places drifts into "the predicate says tappable, the paint emits
text", so `hasArtistIds()` and `paintNpArtist()` each have exactly one implementation.

Guard ⑪-⑦ is **behavioural**: it extracts `artistLinkHTML` / `hasArtistIds` / `rememberOnline`,
feeds them a real track object, actually runs `rememberOnline`, then checks whether the record it
wrote can render a tappable `<a>`. Grepping the source cannot prove the fields were really copied
in — that was exactly the blind spot in the previous round's "the code looks like it's there".

Both mutations go red: deleting `albumId`/`artistIds` from the cache record → red; deleting the
read-side `ensureTrackIds` backfill → red. The guard also holds the opposite line: **a track with
no ids must fall back to plain text** — never emit an `<a>` just to make it "tappable", since a
dead link is worse than no entry at all.


### (23) macOS package: from "not shipped" to "shipped"

From 1.3.x through 1.5.x the desktop README carried an explicit judgement:

> there is no macOS build (it needs the Apple SDK and signing certificates,
> which cannot be produced or verified here).

That sentence bundled **two reasons of very different kinds**:

| Reason | State at 1.6.0 |
|---|---|
| "Cannot be produced" — needs the Apple SDK / Xcode | `macos-latest` runners ship with it, so it **can** be produced |
| "Cannot be verified" — nobody could install and run it | there is a verification channel now |
| "Unsigned packages are blocked by Gatekeeper" | **still true** — but that is something to disclose, not a reason not to ship |

So this release overturns the last two while keeping the third exactly as it was;
the handling changes from "don't publish" to "publish, and document the bypass clearly":

```bash
xattr -dr com.apple.quarantine /Applications/Ripple.app
```

That command is worth spelling out rather than glossing over: **since macOS 15,
right-click → Open no longer works** for a quarantined unsigned bundle, and telling
users only "right-click and open" would make them think the package is actually broken.
`xattr` is Apple's own way of clearing the quarantine flag; the cost is that the user
has to confirm once that they know it is unsigned.

**A technical detail: `dmg` / `app` must not go into `tauri.conf.json`.**
That config is **shared by all three platforms**, and Tauri treats a target the platform
cannot build as a **hard failure**, not a skip. Putting `dmg` into `bundle.targets` turns
the Linux and Windows bundlers red — a change meant to "get macOS building" would break
all three platforms. So the two macOS targets are passed on the CLI as
`--bundles app,dmg` and the config is left untouched.

**arm64 only**: there is no Intel hardware to verify on. A universal build needs `lipo`
to merge two sets of artifacts and the Intel half would be equally unverified, which
conflicts with the "don't ship unverified artifacts" principle.

Guard `(13)` pins four things (all four mutation-tested; reverting any one turns it red):
the matrix must contain `macos-latest`; `dmg`/`app` must **not** appear in the shared
`tauri.conf.json`; the Release gather `find` must collect `*.dmg`; and **the artifact
count threshold must rise from 5 to 6**. That last one is the real defence against
"silently losing a platform": with the threshold still at 5, even a completely missing
dmg passes, because `apk + linux tar.gz + windows zip + deb + AppImage + exe` is exactly 5.

**The first real macOS packaging run went red, and the root cause is worth its own note.**

The packing step never even started — it reported a missing `.app`. The real cause was
dozens of lines further up:

```
run-before-build.sh: line 42: f?: unbound variable
```

The offending line was a plain Chinese status message:

```bash
echo "[before-build] 找到 $f（cwd=$(pwd)）"
```

The problem is `$f（` — **the bash shipped with macOS is 3.2** (a 2007 release that Apple
has never upgraded because of GPLv3). In bash 3.2 the first byte of the full-width
parenthesis「（」is 0xEF, a high-bit byte, and the variable-name scanner **swallows it into
the name**, so the variable becomes `f` + 0xEF; under `set -uo pipefail` that variable does
not exist and the script aborts with unbound variable.

The same line is **perfectly fine on bash 4/5** (Linux, Git Bash on Windows), which is why
this stayed green on the Linux and Windows CI legs — it only surfaced once macOS entered the
matrix. The `f?` in the error message also gives no hint that the following Chinese text is
involved.

The fix is the plainest one available: brace the variable. `${f}（` is unambiguous on every
bash version. The same shape existed in 24 places across six `.sh` files (they all share one
Chinese-notation style), all fixed together.

Two guards: `⑭` scans every `.sh` in the repo and requires `${VAR}` whenever a variable is
immediately followed by full-width punctuation; `⑮` keeps the two scripts used by
`beforeBuildCommand` free of bash 4+ syntax (associative arrays, `${x^^}`, `mapfile`) —
those run under the system bash 3.2, and using them fails **before** packing, showing up as
"missing .app".

> **iOS (IPA) is deferred to 1.6.1.** It was assessed for this release and blocked on a
> hard prerequisite: a Tauri iOS build requires cross-compiling with the Apple SDK
> (on this machine `cargo check --target aarch64-apple-ios` fails outright with
> `failed to find tool "xcrun"`), and it requires restructuring `main.rs` from a
> "single binary" into a "`staticlib` + `mobile_entry_point`" shape — the desktop-only
> lyric overlay window, the single-instance lock and `open_external` all need `cfg`
> gates plus mobile fallbacks. That is not "add one target" work, so it becomes its own
> release rather than being crammed into 1.6.0.

## 1.5.5 — Twenty-ninth Version

- **Charts no longer look "cut in half" in low-quality mode**: the low-quality mode stacked an extra layer of background glow, so the chart page drifted toward teal from the cover downward; both modes now share one background stack
- **The "Play all" button shadow is no longer clipped**: in high-quality mode the soft glow under the button had 4px shaved off by the card edge; it now has enough bottom padding
- **The playlist page's back button finally returns to where you came from**: before, entering from Discover, Search or Me all dumped you on Library; now it goes back to the origin page
- **Comments can now be liked and un-liked**: every comment has a heart button that turns red and bumps the count immediately, and tapping again removes the like; on failure it rolls itself back. Liking and un-liking are two different NetEase endpoints (`like` / `unlike`) — the first version only hit `like`, so un-liking did nothing. Fixed in this release
- **Folded settings groups now move as one piece when collapsing**: the "NetEase" style fold header used to finish rounding its corners first while the content below was still shrinking, which read as disconnected
- **The glass card inside the accordion looks the same in high and low quality**: previously the same card over the same text produced two different effects

---

## 1.5.5 details (technical record)

> All six items in this release come from real-device reports. All six are "the code looks right,
> what the eye sees is wrong", so every guard added here is a **geometry / pixel / behaviour**
> assertion. None of them is a source-string assertion — 1.5.4 already proved those cannot catch
> "the CSS is written but overridden".

### ① Low-quality chart "colour split" (screenshot + per-row sampling)

**Symptom**: in low-quality mode the background of the playlist/chart page drifts toward teal from
the cover downward, looking like it was cut in two.

**Root cause**: the low-quality downgrade in `responsive.css` painted **two large radial gradients on
the `.ambient` parent**, but the three child elements `.ambient i` only had `animation` disabled —
they were **never removed**. So the two modes have different layer counts:

- high quality: 3 child blobs
- low quality: 2 parent gradients **+** the same 3 child blobs = **5 layers**

Real Chrome at 411×914, per-row horizontal median colour (immune to text):

| y | high | low |
|---|---|---|
| 240 | `[241,238,234]` | `[241,238,234]` |
| 300 | `[241,238,234]` | `[237,237,235]` |
| 360 | `[241,238,234]` | `[234,236,235]` |
| 420 | `[241,238,234]` | `[230,236,236]` |

High quality is a flat solid colour from y≈240 down; low quality is off by 15 levels. Attribution
experiment (injecting `<style>` only): removing the parent background drops the total difference from
**1006** to **93**; removing the child blobs alone changes nothing (1020).

**Fix**: low quality keeps only `filter:none` and no longer stacks a parent background. The "haze"
still comes from the three child blobs — they are pure fill + transform with no filter. What is
actually expensive is the parent's 46px blur and the full-screen grain, and both are still disabled.

### ② "Play all" shadow clipped (a 4px gap)

**Root cause**: two numbers that never matched, each correct on its own:

- `.btn.solid`'s shadow `0 10px 24px -12px` reaches `10+24−12 = 22px` downward
- `.pl-head` has `overflow:hidden` (its `::after` gradient mask depends on it), and the button's
  bottom edge sits only `18px` above the header's bottom edge

So the shadow is sheared off exactly at the header's bottom edge. Scanning x=68 downward: the button
edge at 242px, a gradual brightening to 259px, then a **hard jump** at 260px to the page background.
With `padding-bottom:26px` injected, the same span becomes a smooth 260→266px fade.

**Fix**: `.pl-head`'s `padding-bottom` 18 → **26px** (22 needed + 4 margin). Both `components.css`
and `responsive.css` **must change together** — a mutation test confirmed that changing only one leaves
the test green (the override wins). That is documented in both files.

### ③ Playlist back button not returning to the origin page

**Root cause**: `#plBack` was hard-wired to `go('library')`, but both entries into the playlist page
(chart cards on Discover, the Daily Picks "more" link) are not on Library.

**Fix**: a `markPlFrom()` records the current page **before** `go('playlist')`; back reads it.
No real history stack: the app has only 5 pages and the playlist is the only second-level one —
adding a stack would touch `go()`, which every entry point shares, for the sake of one field. The
fallback is `'home'`, not `'library'`.

### ④ Comment likes (a new command on all three backends)

**The endpoint was found empirically** — do not "unify" it into the add/reply shape:

| candidate path | result |
|---|---|
| `v1/comment/like` | **code 301** (not signed in) — exists and needs login ✓ |
| `v1/resource/comments/like` | code 400 `illegal resourceId!` |
| `resource/comments/like` | code 400 `illegal resourceId!` |
| `v1/resource/comment/like` | code 404 not found |
| `resource/comment/like` | code 404 not found |

Note that within the same family add/reply go through `v1/resource/comments/…` while like goes
through `v1/comment/like`.

#### Liking and un-liking are **two different endpoints** (the real-device "cannot un-like" report)

The first version hit only `v1/comment/like` with `like: true/false`, assuming the parameter picked
the action. **Upstream does not read that parameter at all.** Two hard pieces of evidence:

| request | response |
|---|---|
| `v1/comment/like` `{threadId, commentId, like:'true'}` | code 301 |
| `v1/comment/like` `{threadId, commentId, like:'false'}` | code 301 |
| `v1/comment/like` `{threadId, commentId, like:'__garbage__'}` | code 301 ← the key one |
| `v1/comment/like` `{threadId, commentId}` (no `like` at all) | code 301 ← byte-identical to the row above |
| `v1/comment/unlike` `{threadId, commentId}` | code 301 ← exists separately ✓ |
| `v1/comment/toggle` / `v1/comment/like/cancel` | code 404 |

Rows 3 and 4 are the discriminator: **a garbage string and omitting the key produce the same
response** — the parameter is accepted by the JSON layer and participates in no branch. Row 5 is the
correct answer. The official reference implementation (`NeteaseCloudMusicApi` 4.34.1,
`module/comment_like.js`) splits it the same way:
`query.t = query.t == 1 ? 'like' : 'unlike'` and then `/api/v1/comment/${query.t}`.

**Fix**: each backend now has two paths inside the `comment_like` case, and **both are written as
literals** (never folded into a ternary or a variable — the consistency checker's section [B]
extractor only recognises literals, and folding them makes that command's path comparison go silently
dead). The front end still only expresses intent (`like=true/false`); the backend decides which path
to hit. Upstream knowledge like this, once spread into the front end, means two places to change the
next time upstream reshapes its API.

**Why the earlier test did not catch it**: the first version only asserted "all three backends hit
`v1/comment/like`" — which is exactly the state produced by the bug. An assertion that only checks
"this line of text is present" is blind to "an endpoint is missing". The current criterion slices out
that case block and requires **both** `like` and `unlike` inside it, plus a separate "the `like` key
must no longer be sent upstream". Not slicing (and keeping a `[\s\S]{0,1400}?` window instead) already
bit this release: adding 30 lines of comment to that case blew the window and turned the test red with
"must hit v1/comment/like" — a red that looks like a product regression but is only a test window
that was too small.

The `like` parameter accepts **only the strings** `"true"` / `"false"` on all three backends —
even boolean `true` is rejected with a 400. Reason: Java's `optString` turns a boolean into `"true"`
while Rust's `as_bool` returns `None` for a string — each backend being a little lenient is exactly
how behaviour starts to drift. Failing here is better. It is now purely the **input contract** for
the three backends and is no longer sent upstream.

The front end uses **optimistic updates**: the heart flips and the count ±1 immediately; on failure it
rolls back **to the exact previous value** (not a negation — the user may tap again while the request
is in flight, and negating would move in the wrong direction).

### ⑤ Folded group "collapses its body first"

**Root cause**: the border radii had **no transition**, while `setGrpOpen()` removes `.grp-open` first:

```
expanded:    head 18px 18px 0 0 / card 0 0 18px 18px   ← joined into one card
1st frame:   head 18px        / card 18px              ← instantly two separate cards
height:      256 → 222 → 130 → 44 → 10 → 0            ← still animating for 520ms
```

Frame-by-frame measurement confirms the radii reach their final value on frame 1 while `bodyH` keeps
changing until 520ms.

**Fix**: give `.grp-head` and `.grp-body .set-card` a `border-radius` transition with the **same curve
and duration** as the height (`var(--dur-l)`) — they are the same "join into one card" motion.

### ⑥ Glass card in the accordion differs between quality modes

**Root cause**: `.acc-glass-card` has a `backdrop-filter`, so it samples the composited result of its
ancestors. The ancestor `.set-card` carries `blur + saturate + brightness + url(#lg-lens)` in high
quality and `none` in low quality. Same card, same CSS, completely different backdrop:

| | card-region pixel diff between modes | "text blur" drop (closer to 1 = not blurred) |
|---|---|---|
| 1.5.4 | 41.03 | high **0.947** / low 0.579 |

In other words, **"glass blurs the text under it" barely worked in high quality and only worked in
low quality.**

Two approaches tried and **rejected** (both measured):

- adding only `isolation:isolate` to `.acc-glass` → diff 16.64
- disabling only the ancestor's `backdrop-filter` → diff 16.86

**Fix**: give the preview its **own stage**,
`color-mix(in srgb,var(--bg) 88%,transparent)`, sitting between the card and its ancestor. The glow
and the diagonal text are **above** it and still show through.

Result: card-region diff **3.11**, text-blur drop high **0.588** / low **0.581** (gap 0.007).

**Note: `isolation` is deliberately not added here** — it was, and the measurement went the other way:
with it the diff rose from 3.11 to **29.27**. The stage is painted by `.acc-glass` itself, and
`isolation` puts the backdrop root on that same element: per spec, a root's own background is not part
of its descendants' backdrop, so the stage stops doing anything. Without it, the stage is an ordinary
element genuinely sitting in between. That is documented in the CSS so nobody "restores" it.

#### This assertion was rewritten three times — the first two were wrong (it took three CI rounds)

Three consecutive 1.5.5 dispatches stopped on case ⑥, and each explanation I gave was
**overturned by the next round**. The full record is here because it is worth more than the fix:

**Round 1**: "in high quality the glass does not blur the text: drop=0.923" (0.588 locally).
My explanation: "CI's chromium does not composite `backdrop-filter`" — reasoning that 0.923 is
close to the 0.947 this machine produces when the stage is removed.
**That explanation was wrong.**

**Round 2**: added a capability probe (black/white stripes, half covered with
`backdrop-filter:blur(6px)`, comparing horizontal edge energy of the two halves). CI measured
`ratio=0.015` (0.012 locally) — **it composites perfectly**, no different from this machine.
The hypothesis was refuted by its own probe.

**Round 3**: stop guessing; print every number the decision needs and get them all back in one run:

| | base edge energy | cov | drop |
|---|---|---|---|
| local, high quality | 44.61 | 26.22 | 0.588 |
| **CI, high quality** | **22.12** | 20.41 | **0.923** |

**CI's base is half of this machine's.** The denominator collapsed, so the ratio goes to 1.

Root cause: the assertion used the **explanatory text** as its high-frequency source, and the CI
runner has **no CJK fonts** — Chinese falls back to a thinner rendering with far less edge energy.
So "does the glass blur" was actually measuring "does this machine have a CJK font installed".
It was green forever locally and red forever on CI, and the red looked like a product regression.

**Fix**: replace the high-frequency source with **drawn** black/white stripes (3px black / 3px
white) placed inside the stage and beneath the card. Stripes are independent of font, language and
size, their frequency is fixed, and it sits exactly at the scale where blur shows up most.

Post-fix readings: base rises from 44 to **226** (5× more signal), and the two modes measure
**0.563 / 0.559** (gap 0.004 — steadier than before).

**Did the guard get weaker? No, measured**: remove the stage and the cross-quality assertion goes
from 3.11 to **12.07**, crossing the threshold of 12 and going red; the stage assertion still goes
red as before.

The lesson in one line: **an assertion must not depend on the test environment's fonts.** The
previous version used "text edge energy", which looked rigorous but disguised an environment
difference as a product defect — and across three CI rounds I guessed each time, each guess costing
another ten minutes, until printing the numbers made it obvious in one shot.

### Tests

JS tests **610 → 616**, adding `tests/release-1.5.5.test.js` (6 cases).
Rust unit tests stay at 38, Java at 32.

All 12 new guards in this release were mutation-verified (revert the fix, the case must go red —
one table, zero false greens):

| mutation | result |
|---|---|
| restore the parent dual gradient on `perf-low .ambient` | ✗ red: per-row colour difference total 681 (threshold < 120); the 1.5.4 baseline was 1006 |
| `.pl-head`'s `padding-bottom` back to 18px in both files | ✗ red: 18.0px measured against the 22.0px the shadow needs |
| `#plBack` back to `go('library')` | ✗ red: expected home, got library |
| delete `toggleCmtLike`'s failure-branch rollback | ✗ red: stays at liked/8 instead of rolling back to unliked/7 |
| send `like` as a boolean `!!on` | ✗ red: all three backends accept strings only; a boolean 400s in `validateCommentLike` |
| re-add "booleans are OK too" to `validateCommentLike` | ✗ red: the illegal input `like=true` must be rejected |
| **"un-like" back to hitting `v1/comment/like` with `like=false` (any one backend)** | ✗ red: `v1/comment/unlike` is gone from the block; the consistency checker's section [B] also reports "path sets differ: Java=`["v1/comment/like"]` / server.js and Rust=`["v1/comment/like","v1/comment/unlike"]`" |
| **put the `like` key back into the `comment_like` body (Java)** | ✗ red: "must not send `like` upstream" — upstream does not read it, and keeping it only leads the next reader to believe passing false cancels the like |
| **leave one backend with `v1/comment/like` only** | ✗ red: checker section [B] independently catches that the path sets are no longer identical (same error text as above) |
| remove `border-radius` from `.grp-head`'s transition | ✗ red: 2/2 mid frames (height 130.1 / 44.2px) already at 18px |
| remove the `.acc-glass` stage | ✗ red: background measures `rgba(0, 0, 0, 0)` (this assertion precedes the capability probe, so it goes red regardless of browser support) |
| change ⑥'s backing from drawn stripes back to the explanatory text (the first two versions) | ✗ red **only on a machine without CJK fonts**: CI measured base edge energy of 22.12 (44.61 locally), pushing drop from 0.563 to 0.923 past the threshold. It does not go red locally — this row records the "assertion depends on fonts" mistake itself |

Row 2 records a fact worth keeping: `.pl-head`'s `padding-bottom` is written in **two places**
(`components.css` and `responsive.css`), and changing only one leaves the case green because the
`responsive.css` rule is an override and wins. Both the fix and the mutation must touch both files —
one more instance of "the same value copied into several places".

Rows 7–9 are three sides of one root cause (the "un-like" hitting the wrong endpoint), so they share
**one** test case ④: one is behaviour (un-like must hit `unlike`), one is the contract (stop sending a
parameter upstream ignores), one is structure (checker section [B] independently catches a three-way
path-set mismatch — a second gate that does not depend on ④).

The last row is special: it is the only one that does **not** go red locally — its trigger is
"this machine has no CJK fonts", and this machine has 90 of them. It records not a code defect but a
**mistake in the assertion's design** (see the three CI rounds in section ⑥). Putting an
environment-only failure into the mutation table is deliberate, so the next reader knows why this
assertion looks the way it does.

---

## 1.5.4 — Twenty-eighth Version

- **"Turn glass off" now really turns all of it off**: the four round buttons in the top bar and the two round buttons on the playback sheet were still running backdrop blur after you turned glass off, quietly burning performance behind your back
- **High-quality glass no longer has silently missing pieces**: the identify confirm card and the tablet sidebar could lose their refraction without any error; a test now watches the "which surface should refract" list, and a missing entry fails loudly
- **The "download stuck" fix for update checks finally has machine-verifiable guards**: correctness used to depend on a human reading the code; the Java layer now has 32 automated tests covering stall detection, failure classification and the real disconnect
- **Settings-page folding, glass-card dragging and the marble animation's rotation recompute now all have regression tests**, so breaking them fails immediately instead of surfacing on your device weeks later
- **"My stuff was gone after a restart" class of bugs** (corrupted save, unrecoverable queue snapshot) now has tests, and the two read paths are guaranteed to agree

---

## 1.5.4 details (technical record)

> This release ships **no new features**. It does one thing: every item the 1.5.3 review marked as
> "the code was changed correctly, but **nothing would turn red if it regressed**" is now backed by a
> real guard. The value of 1.5.4 is not something you can do more of today — it is that the next
> person who breaks these areas gets stopped by CI instead of you finding it on your device weeks later.

### ① "Turn glass off" missed two classes of small elements (a real defect found in 1.5.4)

**Symptom**: after the user drags glass strength to 0 or picks "glass off", the large glass surfaces
(navigation, playback sheet, toasts, settings cards) correctly stop blurring — but the **four round
buttons in the top bar** and the **two round buttons on the playback sheet** keep running
`backdrop-filter`.

**Root cause**: the small elements' blur comes from a **separate rule**
(`html:not(.perf-low) .tb-btn, … .np-top .cir`, "small elements keep blur only"). That rule is written
as `html:not(.perf-low)` and does **not** exclude `lg-off`. Meanwhile the shutdown list
`html.lg-off:not(.perf-low) …` only ever named the large surfaces. So "turn glass off" only turned
off half of it.

**Why nobody noticed**: these elements are small, so "still burning performance" is invisible, and it
is not enough to make a phone stutter. But "off" is something the user explicitly tapped, and leaving
a few pieces quietly filtering is the same class of problem as 1.5.2 U-1 (folding broken in English):
**the user believes it took effect when it did not.**

**How it was found**: by the new clause E in `tests/glass-manifest.test.js`. It judges
"the main chain already excludes `lg-off`" and "the main chain does not, so it must be shut down
explicitly" as **two separate cases**, and `.tb-btn` / `.np-top .cir` fell into the latter. The test
went red the first time it ran; I suspected a bad criterion, checked the CSS line by line, and
confirmed it is a **real defect**.

**Fix** (`app/css/base.css`): a separate rule inside the `lg-off` section turns `backdrop-filter` off
for those three small element classes and restores a solid background. Note that `--lg-lens` is
deliberately not cleared — the small-element rules never had that variable (refraction is only for
large surfaces).

### ② The glass manifests went from "six hand-written lists" to "six hand-written lists with a test watching"

**Background**: liquid glass in this repo means maintaining **six** lists, none of which may be
missed — `base.css`'s main chain / `@supports` refraction / `will-change` / `lg-off`, plus
`responsive.css`'s `perf-low`, plus `glass-lens.js`'s `SURFACES` (the JS side). Missing any one is
extremely quiet: **no error, no crash, just "high quality is on but nothing changed"**. That is
exactly how 1.5.3's B-8 (identify card had no glass) happened.

**What this release does**: `tests/glass-manifest.test.js` performs a **two-way reconciliation**
rather than "check whether one specific component is present":

- **A**: every selector in `SURFACES` must be consumed by a real CSS rule (otherwise JS computes a
  pile of SVGs that CSS never reads through `var(--lg-lens)` — wasted work and no visible effect);
- **B**: every surface that references `var(--lg-lens)` must have a `SURFACES` entry (otherwise the
  variable is permanently an empty filter);
- **C**: the `@supports` refraction list must cover every refracting surface;
- **D**: `will-change` must cover every **large** glass surface (small round buttons are
  **intentionally** excluded — the CSS comments state that boundary, and the test must follow the
  real design intent rather than blanket-requiring everything);
- **E**: the `lg-off` / `perf-low` degradation paths must really turn off every glass surface;
- **F**: no duplicate class names inside `SURFACES` (a duplicate makes the earlier tier silently
  ineffective, which shows up as "I changed the upper tier and nothing happened").

**Mutation checks**: removing `.identify-card` from `SURFACES` (the original B-8 defect) turns B / C /
D red together; removing the small elements from the `lg-off` list turns E red.

**Why not "scan the DOM and auto-discover what needs glass"**: that requires a real browser, is
expensive and flaky. List-to-list reconciliation already catches the overwhelming majority of misses;
the remainder is covered by the real-browser case in `release-1.5.3.test.js`.

### ③ The download pipeline (D-1–D-7) finally has 32 automated Java tests

**Background**: this was the **only group marked high-risk** in section 10 of the 1.5.3 review, for a
very direct reason: all 30 files under `tests/` were JavaScript and
`find . -name '*Test*.java'` returned 0. The 1.5.2 D-1 fake fix (the watchdog set a flag and never
interrupted the connection) survived all the way to release because there was **no Java test capable
of going red** — correctness depended on a human reading 800 lines of heavily commented source, and
that shape **reads very much like it is already fixed**. 1.5.3 rebuilt the pipeline (real
`disconnect()` + rate criterion + in-loop self-check), but the developer only verified it with a JVM
script in `/tmp`; that was **never committed**, so it is one-off evidence nobody can re-run.

**Why not simply write tests for `UpdateChecker`**: it `extends android.app.Activity` and needs
`Context` / `Handler` / `Looper`, so a plain JVM cannot construct it. Forcing it would mean a pile of
stubs, and **you would be testing the stubs, not the product**.

**What this release does**: extract the only part of the pipeline that has to be *judged correctly*
into the dependency-free `DownloadLogic.java`:

- `settleWindow()` — the stall criterion (a pure function: reads no clock, mutates no state);
- `classify()` — failure classification, returning an **enum** so callers do the translation and the
  logic stays JVM-testable;
- four threshold constants (`STALL_TIMEOUT_MS` / `MIN_PROGRESS_BYTES` / `WATCHDOG_TICK_MS` /
  `MAX_ATTEMPTS`).

`UpdateChecker` becomes a thin shell: read bytes → ask this class → act on the verdict. It must not
carry any equivalent `if` or threshold of its own, or we get "tests exercise A, production runs B" —
a mistake this repo has already made with the glass manifests, `SKIP_SEL` and the version copies.

**What the 32 tests cover** (`tests/java/DownloadLogicTest.java`):

| Group | Count | Key criteria |
|---|---|---|
| Stall criterion | 5 | A fresh window must not be flagged / a pure hang must be / **a trickle of 1–2 bytes over 45 s must be** (this is precisely what 1.5.2 missed) / a healthy download must not be killed / boundaries |
| Failure classification | 4 | **By exception type, not by message text** — the case deliberately puts "download stalled" in a `VerifyFailed` message and asserts the result is still VERIFY |
| Watchdog really interrupts | 2 | Source-level (comments stripped): the thread body must contain `.disconnect()`; guards against "the comment says it disconnects but the call is gone" |
| Constants sanity | 4 | Tick must be far below the window, window must exceed a single readTimeout, etc. |

**Mutation checks** (all measured red): reverting the rate criterion to `delta === 0` (the 1.5.2
trickle blind spot) → 3 red; sniffing `getMessage()` again → 3 red; deleting `disconnect()` (the
1.5.2 D-1 shape) → 2 red; **replacing `disconnect()` with a comment claiming it was interrupted plus
a harmless log line** → still 2 red.

That last one was added deliberately: the 1.5.2 fake fix had **comments that read more like a fix
than the code did** (three comment lines across the file all saying "actively abort the current
connection", with zero real calls). Searching for keywords without stripping comments lets those
comments turn the guard green.

**How it is wired in**: `tests/java/run-java-tests.sh` is called by `tests/run.sh` after the node
section. If no JDK is found it **warns and skips** (so people who only want the JS suite are not
blocked), but it says so out loud — a silent skip is another form of "a guard that looks present but
does nothing". It also does a **full-package compile check** (needs `android.jar`) so a Java-layer
breakage cannot slip through.

### ④ All three i18n false greens (1.5.2 T-1) rewritten

**Problem**: the product fix for 1.5.0 H-1 ("reply @Deep") was correct, but all **three** tests
guarding it were false greens — revert the fix to the old writing style and `e2e` + the meta-test +
the source-level test went **green together**. This was one of the direct reasons 1.5.2 was rejected.

1.5.4 rewrites all three:

**① e2e now runs the real product function.** The old version fabricated its own data
(`who.setAttribute('data-i18n-skip','')` then asserted "it was not translated") — that proves "the
i18n observer honours the skip attribute", **not** "the product code attaches skip automatically when
it writes the nickname". Delete the product line and the test notices nothing.

The new version extracts the full source of `setCmtReplyTarget` from `app.js` by **brace matching**
(skipping strings and comments, or the object literals in the body and the braces inside comments
will throw the count off), installs the same `$` / `TT` / `setMaybeRemoteText` in jsdom, runs it via
`new Function`, and asserts it **automatically** sets `data-i18n-skip` on `#cmtReplyUser`. The
criterion moves from "does the observer behave" to "does the product call site declare its source".

**② The meta-test's variable form must really go through the check.** The old version only pushed
`el.textContent = ...` style targets into a Set and **counted them**
(`assert.ok(varTargets.size >= 15)`), never feeding them to `_wouldTranslate()`. Reverting the H-1
fix to `if (who) who.textContent = ...` turned the source-level test red while the **meta-test stayed
green** — the regex only recognised `$('#id')` literals.

The new version does **nearest-scope resolution**: for each `X.textContent = ...`, look back up to
12,000 characters for a `const X = $('#id')` binding, then run exactly the same `_wouldTranslate()`
check as the direct form. (Why not a global unique mapping: the name `box` is bound to six different
containers in `app.js`, so a global map would necessarily mis-attribute.)

Anything unresolvable (loop variables, parameters) may not pass silently — it must be registered in
`UNRESOLVED_OK` with a reason, which is far stricter than the old "fifteen is enough".

This upgrade also **surfaced 27 containers that had never been monitored at all** (`volHint`,
`speedHint`, `updateVal` and other settings status values, all local strings). Each was verified and
moved into `LOCAL_CONTAINERS`.

**③ The source-level criterion must strip comments first.** The old version opened a 400–2400
character window over source *including* comments and accepted it if the window **contained**
`setMaybeRemoteText` — and those very call sites are preceded by long comments explaining that
`setMaybeRemoteText` attaches `data-i18n-skip` automatically. Delete the product call, keep the
comment, and the test stays green.

The new version strips comments with `stripJs()` before judging, and narrows the window to ±600 (once
comments are gone, a call and its target name are on the same screen anyway).

**Mutation check**: reverting the H-1 fix to bare `textContent` turns the source-level test, the e2e
and the meta-test **red together** — which is exactly the acceptance criterion stated in T-1.

### ⑤ Behaviour tests for U-2 / U-3 / U-5 / U-7 / S-6 / S-7

All of these were marked "weak" in the 1.5.3 review — the code was changed correctly and the
mechanism pointed the right way, but **nothing would go red**. This release adds the guards, and
wherever possible they **run the real product code** rather than grepping source strings:

| Item | How it is tested | Mutation check |
|---|---|---|
| U-3 `pointercancel` teardown | Extract `accGlassDrag`'s source, drive real pointer events in jsdom, assert `pointerup` and `pointercancel` reach **exactly the same final state** | Revert `onCancel` to the early return → red |
| U-5 `will-change` not permanent | Read computed styles: the main rule must not have it, `.is-drag` must; also assert the JS really adds/removes the class | Move it back to the main rule → red |
| U-2 keyframe recompute on rotation | Really run `ensureAccBallResizeWatch`'s listener, assert `accBallSyncWidth` is called after `resize`, with debounce | Drop the `orientationchange` listener → red |
| U-7 count excludes hidden rows | Take the real selector from source, evaluate it on a real DOM, and contrast with "bare `.set-row` counts 4" | Remove `:not([hidden])` → red |
| U-4 `_accDragReset` has a call site | Source check (definition vs call), recognising the assignment form | — |
| S-6 read-side cap of 200 | Really run `store.js`, feed 5000 snapshots, assert only 200 come back; pin both ends (199/200/201) | Delete `.slice(0,200)` → red |
| S-7 two read paths agree | Read the same data through the full KEY and through the progress key, assert `deepEqual`; plus a structural check that `typeof x.id === 'string'` appears exactly once repo-wide | Revert to an inline hand-copied filter → structural check red |

**Why S-7 needs the structural check**: two identical inline filters would also keep the behaviour
tests green, and the next field addition would miss one side — which is exactly what S-7 said. The
behaviour test proves "the results agree today"; the structural check proves "there is only one
implementation". Both are needed.

### ⑥ T-8: existing false greens replaced on a "rewrite only what you touch" basis

Of the 39 tests in the 1.5.2 batch only 3 were behaviour tests; the rest were `read() + assert.match`
source-string assertions, which are immune to "an equivalent rewrite" and to "the call moved into a
branch that never executes".

1.5.4 does not attempt a one-shot rewrite (highest risk, lowest return). It converts only the ones it
actually touches. This release changed:

- **Accordion semantics**: the old criterion was "the source contains `_grpOpen` /
  `setGrpOpen(page, prev, false)` / `aria-expanded`". The new one clicks twice in jsdom and asserts
  "after clicking B, A closes automatically", "clicking B again closes B", and "`aria-expanded` and
  the class stay in sync" — **the semantic difference between an accordion and multi-open drawers is
  simply not observable through three string assertions**. Mutation: removing "close the previous one
  before opening the new one" → red.

It also fixed one stale assertion caused by the constant relocation in ③ (`MAX_ATTEMPTS` is now an
alias to `DownloadLogic`, so a regex expecting a literal number no longer matched).

### ⑦ The numbers this round

- JS tests 593 → 610 (+17: `glass-manifest` 6 + `u-group` 5 + `store-s6-s7` 6)
- Rust unit tests: 38, unchanged
- Java tests: **32** (brand new; previously zero)
- Mutation table: **17 rows**, all measured red, zero false greens
- Full run: `tests=610 skipped=0` plus `java pass 32`, exit 0

---

## 1.5.3 — Twenty-seventh Version

- **Track changes no longer retry in a loop when playback stalls**: in some situations the player used to retry every 120 ms and never give up; now it retries at most once and then moves on, so it no longer drains battery or makes the state jump around
- **A stalled update download now really disconnects and reconnects**: previously "retry when stuck" only set a flag and the connection was never actually dropped; now a stall is detected and the connection is genuinely torn down and reopened, and the half-written package is cleaned up between attempts instead of being left behind
- **Song identification can be cancelled halfway**: used to mean waiting out the full 6 seconds; now tapping the button again during identification stops it immediately and releases the microphone
- **Identification asks "is this the one?" before switching**: the result now slides up from the bottom as a card with the cover and title; tapping "Play this" switches the track, while cancel, tapping the scrim or pressing back leaves what you are listening to untouched
- **Heart mode no longer re-requests when you toggle back and forth**: within the same session, switching back to the same track reuses the previous queue and opens instantly; it only fetches again when the track actually changes
- **Group folding in the settings page works again in English**, and long English subtitles are no longer squeezed onto one truncated line
- **Corrupted local data no longer leaves you with a blank screen on launch**: a broken save is detected and falls back to defaults instead of making the whole interface fail to open
- **The heart-mode list no longer shows "Unknown track / Unknown artist / 0:00"**: for a handful of tracks upstream supplies only the id with no title or duration, which used to surface as "unknown"; a detail lookup now fills them in, and tracks that are already complete trigger no extra request
- **The identify confirm card now has a real liquid-glass finish**: at high quality it used to be a translucent white card that visibly was not the same material as the playback sheet beside it; refraction, highlights and thickness now match

---

## 1.5.3 details (technical record)

### ① Track changes: the AbortError "retry only once" now really retries only once (review A-1, blocker)

**Symptom**: in some situations changing tracks made `play()` retry every 120 ms and never give up, until the user manually moved on. The software log filled with dozens or hundreds of consecutive `play() aborted (element not playing), retry once` lines.

**Root cause**: the AbortError branch of `play()` used a single boolean `_abortRetried` to mean "this track has already been retried once". But the retry's `setTimeout` callback reset that boolean to `false` **before calling `play()` again** — so the flag was wiped at the very moment the retry was launched, and the give-up branch (`if (this._abortRetried)`) was effectively unreachable. It only fired when two AbortErrors arrived back-to-back without going through `setTimeout`, and the normal retry path always goes through the timer — so that branch did nothing.

**Fix** (`app/js/player.js`):

- The timer no longer resets the boolean; the "already retried" state survives until give-up or the next `load()`.
- A boolean alone is not enough: the allowance must be bound to **track identity** — a new `_abortRetryFor` records which track this retry belongs to (`this.track && this.track.id`). `play()` only honours the allowance when it still exists *and* belongs to the same track, and give-up clears it.
  Without this layer you hit review A-5: the user changes tracks within those 120 ms and the old retry lands on the **new** track, consuming someone else's "one attempt", with `_pendingPlay` left dirty.

**Measured comparison** (the lead independently reproduced the state machine):

| Version | playCount | giveUp | sourcefail | pending timers |
|---|---|---|---|---|
| 1.5.2 old code | 30 (hit the artificial cap) | 0 | 0 | — |
| 1.5.3 new code | 2 | 1 | 1 | 0 |

"Pending timers = 0" is an assertion added deliberately: if a timer is still queued after give-up, the next track receives a `play()` that does not belong to it 120 ms later.

---

### ② Update download: the stall watchdog now really disconnects (review D-1, high)

**Symptom**: tapping "check for updates" stalls the APK download at some percentage, and it never moves no matter how long you wait.

**Root cause (two of them; fixing only one leaves it broken)**:

1. **Detecting ≠ interrupting.** The 1.5.2 watchdog only did `stalled.set(true); break` when it judged the download stalled — it never disconnected the connection. A `grep -n abort` over the whole file found 3 comment lines and 0 calls. And "stuck" is *defined* by `read()` never finishing normally, so the code that checks `stalled` after the read loop completes is unreachable by construction.
2. **The criterion cannot catch a trickle.** "Byte count exactly unchanged" does not catch a connection delivering 1 byte every 29 seconds, which is effectively dead; the user just sees the same progress bar not moving.

**Fix** (`android/.../UpdateChecker.java`):

- An `AtomicReference<HttpURLConnection>` lets the watchdog hold the connection and call a **real** `disconnect()` when it judges the download stalled. `disconnect()` was chosen over the older `abort()` because minSdk is 24 and `abort()` is unreliable in some implementations.
- The criterion moves from "byte count unchanged" to a **rate sliding window**: a delta below 512 bytes over a 45-second window means stalled (`MIN_PROGRESS_BYTES = 512`), with the overall timeout kept as a backstop.
- `stalled` gains a **second reader**: it is checked inside the `read` loop and raises an `IOException` so the retry shell can catch it. Without that reader the flag remains decoration.

**Measured on the JVM**: a pure hang was interrupted at 42.6 s; a trickle (1 byte every 29 s) was judged stalled at 46 s; the 1.5.2 behaviour reproduced the hang in both shapes.

**D-2 / D-3 / D-4 / D-5 / D-6 / D-7 fixed along the way**:

- **D-2**: the retry shell's `catch (Throwable)` flattened any exception into `String.valueOf(e.getMessage())`, so an NPE produced the literal string `"null"` and the stack trace was lost. It now classifies by the **type** of three private exception subclasses (`VanishedWriteError` / `StalledDownload` / `VerifyFailed`), so translating the messages cannot change the decision. Reflection test: 9/9, including a key reverse assertion — **an ordinary `IOException` with the same message still classifies as a network error**.
- **D-3**: the back-off window used to sit silent for 2 s / 5 s. Added `onRetryTick` (a 500 ms heartbeat) and `onRetryResume`.
- **D-4**: the failure text hard-coded "retried automatically 3 times", decoupled from `MAX_ATTEMPTS`. The callback now carries the real count (`d.attempts`), with `|| 3` as a fallback for old APKs.
- **D-5**: half-written packages were never cleaned between the three retries, so a final failure left a truncated APK behind. A `boolean success` is now set **before** `MAIN.post(onDone)`, and `finally` deletes only when `!success`. The ordering matters: deleting unconditionally on success would remove the valid package just handed to FileProvider. Verified with 3 JVM cases, including "delete unconditionally" reproducing the historical bug.
- **D-6**: the `pct % 2 == 0` throttle had a boundary hole — with 0.6 MB chunks each chunk is 1.3%, so it skipped; and with an unknown content length it never pushed a progress update at all. Now throttled by byte delta, and `total <= 0` reports indeterminate progress (`pct = -1`).
- **D-7**: `onRetry`'s reason spliced the exception `getMessage()` straight into user-visible text, mixing languages. It is now a classified message (network error / verification failed / write failed), with the raw reason going only to the native LogBridge.

---

### ③ Song identification can be cancelled (new feature ①)

**Old behaviour**: once you tapped identify you had to wait it out. The fixed cost is "authorisation + 6 seconds of capture", and on desktop an extra Rust capture step comes first; the whole path had **no interruption point**. `app.js`'s `runIdentify` began with `if (busy) return;`, so the second tap was **swallowed** — the user's experience was "the button is stuck", followed by repeated taps, leaving the page, or killing the process.

**New API** (`app/js/recognize.js`):

- A new `cancel()` returns a boolean: `true` means an identification really was running and cancellation was initiated; `false` means nothing was running (idle mis-tap / repeated cancel) and it **does not throw**. Making it throw would pop a red toast on the second tap of a double-click.
- Three handles with distinct jobs:
  - `_cancelReject` — the reject of the cancellable wrapper promise in `listen()`. It makes the **outer** call return immediately so the UI does not wait for capture to finish;
  - `_activeStop` — the forced-stop function for the current capture. `webListen()` registers a real one (`stop()` all tracks → `disconnect()` → `close()` the AudioContext); `desktopListen()` registers `null` (the Rust IPC cannot be interrupted);
  - `_activeToken` — this run's cancellation token `{ aborted, reject }`, checked after every `await`.
- `listen()` wraps the whole thing in `Promise.race([realListen(), cancelPromise])`.
- **Cancellation is a structured error, not a silent success**: a cancelled `listen()` always rejects with `kind === 'aborted'`. The caller uses that to **skip** the "identification failed" toast and simply reset the button.

**Three hard constraints (all earned the hard way)**:

1. **Cancelling must not leave the microphone occupied** — the only side effect the user can see directly (the mic indicator in the status bar, battery drain, and the "is it secretly recording" impression). The forced stop really calls `track.stop()`, `disconnect()` and `close()`, and must be **idempotent**: the normal path's `finally` and the cancel path's `_activeStop` reach the same objects one after the other. Calling `disconnect()` after `close()` throws on some WebViews, so each step is wrapped in try/catch and a stop-once flag blocks re-entry.
2. **Cancellation only affects "this one run"** — the previous run's `finally` may arrive **late** (it has to wait for its own `await`). Hence a token object rather than scattered booleans, and every cleanup compares token identity first (`_endOp`). Without that identity check: cancel → immediately tap again → the old run's `finally` fires 6 seconds later and sets `_activeStop` to `null` → the new run's microphone can never be stopped, with no error reported anywhere.
3. **`desktopListen`'s known cost must be stated**: the Rust `captureAudio` IPC promise cannot be interrupted, so cancelling only makes the UI return immediately; the native capture runs its full 6 seconds and the result is discarded.

---

### ④ Identification asks "is this the one?" first (new feature ②)

**Why this confirmation is necessary (not an unnecessary extra step)**: the old behaviour ran `App.context = r.songs; playTrack(first, r.songs); go('home')` **immediately** on a successful match — tapping identify once **replaced the track you were listening to**. Identification is inherently error-prone: ambient noise, bleed from speakers, and picking the wrong version of a candidate (studio / live / remix) can all land on a song that merely "looks like" it. Under the old behaviour the user had no veto, and what they lost was "the track I was halfway through" — possibly without even remembering what it was. A textbook case of **the feature succeeding and the experience failing**.

So it became two-stage: identify → confirm → play. The **negative path produces no side effects at all**, and that is a hard requirement — the tests assert that after the secondary button, the scrim, or Esc, `Player.track` is unchanged.

**Why not reuse `modal()`**: `modal()` is a centred dialog that **scales and fades in**. This card belongs visually to "a confirmation panel rising from the bottom", sliding in from below. Sharing one transition would conflict — using `modal()` gives the hybrid of "centred scale plus a slide-in bolted on underneath".

**Implementation** (`app/js/app.js` + `app/css/components.css`): standalone, but **copying the mature approach from `.np-sheet`**:

- a separate `.sheet-mask` scrim node (layer 80), card at 81;
- the `.on` class drives `transform` + `visibility` (CSS owns geometry, JS only toggles);
- collapsed `translateY(calc(100% + 40px))` ↔ `none`, with a delayed `visibility` switch;
- **Bottom edge position: three attempts, two rejected by real-device screenshots** (the full
  trade-off lives in the `.identify-card` comment in `components.css`; only the conclusion is recorded
  here):
  - ① `bottom: calc(var(--safe-b) + 96px)` — 96 was a guess for "far from the bottom looks more
    floating"; on a real device it hung in mid-air, unrelated to the interface;
  - ② trying to "yield to the bottom navigation", computed from `.tabbar`'s geometry to
    `safe-b + 82px` (tabbar 62 px, bottom edge at `safe-b+8`, nav top edge `safe-b+70`, plus 12 px) —
    **numerically exactly 12 px above the nav, yet visually worse**;
  - ③ now `bottom: calc(var(--safe-b) + 12px)`, **flush with the screen bottom**.
  **② was wrong in its criterion**: the confirm card is a modal layer (scrim 80 / card 81) and it
  covers the whole interface **including the bottom navigation**. Since it owns the whole screen, its
  bottom edge must be positioned relative to the **screen**; "yielding" to something that is already a
  layer below means stacking three strips of empty space — "12 px + 62 px of nav + safe area" — between
  the card's bottom and the screen's bottom. The user put it exactly:
  "it floats on a different layer, so floating above the nav bar still looks like a big gap in the
  middle". 12 px is the only hand-tuned number: 0 makes the card blur into the system gesture bar (on
  some ROMs swipe gestures get eaten by the card).
- `padding-bottom: calc(var(--safe-b) + …)` respects the safe area;
- `liftWhileAnimating()` only promotes the compositing layer during the transition;
- both dark and light themes use CSS variables (`--glass` / `--glass-border` / `--glass-blur` / `--glass-sat`) rather than hard-coded white card colours;
- under `prefers-reduced-motion` it appears directly with no animation.

**The scrim must be inserted before the card**: both are `position:fixed` siblings and the z-index is already fixed (80 / 81), so order should not matter in theory. But some older WebViews have a compositing-layer ordering bug with "same-level fixed + different z-index" and stack by DOM order instead — a scrim placed after the card covers it. Following `.np-sheet`'s order (mask first) is the safest.

**Singleton**: at most one confirmation card may exist at a time (the `_idCardOpen` flag), so consecutive identifications do not stack two cards.

---

### ⑤ Heart mode: no repeated requests when toggling within a session (new feature ③)

**Symptom**: heart mode → switch to another mode → back to heart mode re-requested `Netease.heartMode()` every time, costing hundreds of milliseconds or more, even though the queue had not changed.

**Fix** (`app/js/app.js`): a module-level `_heartCache = { trackId, plId, queue, context, at }`.

- On entering heart mode a cache hit reuses `_heartCache.queue` directly (`Player.queueSet` + renderQueue + syncModeButtons + toast) with **no request**.
- **The hit criterion is "same track + same playlist context + non-empty queue"**, and after reuse the index is re-located from the current track (the old index is not copied — the user may have changed tracks in between, and the old index would no longer point at the same song).
- **A track change always re-requests**: the heart queue is generated from the current track's neId, so if the user changed tracks (even while staying in heart mode) it must fetch again, otherwise the new track would inherit the previous track's taste. Every criterion is a **fact comparison** (trackId / plId / queue non-empty); no time-based or generation-stamp heuristics — a time window would produce the unexplainable behaviour of "the same action re-fetches only if you waited 10 minutes".
- **The code also keeps a "queue already finished" criterion as a redundant defence** (when the current track is not in the cached queue and the index is out of range, it must re-request). But to be honest: **it is currently fully shadowed by the trackId criterion and cannot fire on its own** — a cached queue for the same track necessarily contains that track, so the precondition "current track not in the queue" never holds. qa-tests confirmed this by measurement: same track + cleared current queue + index set to 9999 still hits the cache. So on the real heart-mode path that defence is effectively absent; the real protection is the trackId criterion plus re-clamping the index after reuse.
- **Why heart mode only, not roam**: roam is infinitely continued (`extendRoam` + `ROAM_QUEUE_MAX=300`); caching a batch of the current roam queue and reusing it would freeze "continuous exploration" into a snapshot, and users would find that roam stops producing new songs — which destroys roam's only selling point. Heart mode is a one-shot fixed queue (30 tracks generated from the current track's taste), so it is naturally cacheable. The two look like the same kind of "special mode" but need opposite caching policies.

**Rework 1: the first version treated "left heart mode" as the invalidation trigger, so the feature missed 100% of the time on the only reachable round-trip path.** The first cut cleared the cache when leaving heart mode, reasoning "you are no longer in that mode". That sounds sensible but does not survive measurement: the four play modes switch **in a ring**, so switching from heart to repeat-one and back necessarily passes through repeat-one → list → shuffle → roam → heart (or the reverse), and every pass wipes the cache. On that **only reachable round-trip path via the mode button**, the cache therefore never hits and the feature does nothing.
The fix is to invalidate **only on a track change** (the criterion lives in `heartCacheHit`: `c.trackId !== t.neId` means the track changed, so nothing needs clearing — it simply misses). `clearHeartCache` was narrowed to exactly two callers: "the user manually edited the queue" and "signed out" — see the long comment in app.js.
This is a textbook "sounds reasonable, fails in practice" case: the criterion described a **mode state**, while what the user actually cares about is "did the song change".

---

### ⑥ English UI: settings group folding + subtitle truncation (review U-1 / U-8, high)

**U-1: on first launch in English, none of the five low-frequency settings groups folds.**

Root cause: `i18n`'s `boot()` replaces the page's Chinese source text with translations during synchronous execution of the `i18n.js` `<script>`, so by the time `bindGroupAccordion()` runs, `.lbl.textContent` is already English while the folding criterion is a hard-coded Chinese array `GROUP_FOLD`; `indexOf` misses everything, so no header and no `.grp-body` is ever inserted.

Fix: read `grp.dataset.grpFold` first (a stable key added in `index.html`), falling back in three steps (`__i18nSrc` → textContent), all of which must pass a whitelist. **Visible copy must never be used as a logic criterion** — this is the second appearance of the same lesion (1.5.0 H-1 was the first).

Real-DOM measurement: in English the key is obtained 5/5; reverting the criterion to Chinese matching yields 0/5 → the test goes red.

**U-8: a global `nowrap` squeezed long English subtitles onto one truncated line.**

Root cause: `base.css` had `.set-row .tx span, .grp-head .tx span { white-space:nowrap; text-overflow:ellipsis }` to fix a log-row overflow, but it matched **every** subtitle; English translations run 2–3× longer, so they were truncated with no way to view them (information lost permanently).

Fix: `nowrap + ellipsis` is kept only for the log row (`#logHint` / `.set-row .tx span.path` / `#logPath`), and ordinary subtitles return to natural wrapping (keeping `min-width:0`). The paired rtl rules are adjusted together so the log row's leading ellipsis is not broken.

**U-series fixed along the way**: U-2 (marble keyframes generated from track width and not recomputed on rotation → `resize`/`orientationchange` listeners + 8 px bucket + 180 ms debounce, preferring in-place keyframe replacement so a running animation is not interrupted), U-3 (glass card had no fallback for `pointercancel` / `resize` → `pointercancel` goes through the same clamp path as `pointerup`, and `resize` re-clamps using the new limits), U-4 (`_accDragReset` was defined but never called → wired up), U-5 (`will-change` permanently on → moved under `.is-drag`), U-6 (`isDesktop` treated desktop PWA / wide tablets as phones → a single `shouldFoldGroups()` helper with a wide-screen fallback at >= 900 px), U-7 (header item count included hidden rows → excludes `[hidden]`), U-9 (copy / selection experience for the path in the log popup).

---

### ⑦ Local save data: bad data no longer blanks the screen (review S-1) + snapshot keys (S-6 / S-7)

**S-1**: `Store.load()` read `saved.settings` straight off the `JSON.parse` result, and `JSON.parse('null') === null` → TypeError; `app.js`'s `Store.load()` has no try/catch inside `boot()` → **the screen goes blank**. Only the literal `"null"` triggers it; other JSON primitives are safe — but one is enough.

Fix: normalise after parsing —
`if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};` — the same discipline as the progress key's guard. The `typeof null === 'object'` trap is the other, parallel case (the progress key's criterion gained `&& !Array.isArray(...)`).

**S-6 / S-7**: `lastQueueTracks`' convergence rules were hand-copied in two places (the whole-save KEY and the progress key KEY_PROGRESS); the write side had `slice(0,200)` and the read side did not. Extracted into a **shared `coerceSnaps(v)`** so both use one rule, with `slice(0,200)` on both sides. The `id` criterion tightened from "is a string" to "is a non-empty string" — an empty id produces a blank queue row with a card but no title that cannot be tapped.

**S-4: the old comment's snapshot size was a fake number.** It claimed "about 120 bytes per track, about 24 KB for 200 tracks". Rebuilt from the real pipeline (`app.js`'s `QUEUE_SNAP_KEYS` field set + `queueSnap`'s field-picking rules + `netease.js`'s `mapSong` value shapes + `cover(picUrl, 500)`), measured:

| Construction | 200-track snapshot | Per track |
|---|---|---|
| Shortest (short titles / single artist) | 51300 bytes ≈ 50.1 KiB | — |
| Typical (Chinese titles / multiple artists / real cover) | 54600 bytes ≈ 53.3 KiB | **273 bytes/track** |
| Longest | 64152 bytes ≈ 62.6 KiB | — |

The order of magnitude is **50–63 KiB**, not 24 KB — the old comment was off by **more than a factor of two**. The reason is concrete: a real cover is
`https://pN.music.126.net/<24-char base64 hash>/<18-char id>.jpg?param=500y500` = **86 bytes**, which alone is a third of one entry; add Chinese UTF-8 at 3 bytes per character.

It still fits comfortably in the 5 MB localStorage quota, but **the headroom is less than half of what the old comment implied**; when adding fields, budget "per field, per 200 tracks: +4 KB".

> Note on measurement basis: the 1.5.2 review report says "37943 bytes ≈ 37.1 KB for 200 tracks" — that was measured with placeholder covers (a dozen or so bytes each), which is a different construction from the real-cover basis here. The two figures do not contradict each other.

---

### ⑧ Playback chain: online-track audio effects no longer fail permanently (review A-2 / A-3 / A-4 / A-6 / A-7 / A-8 / S-2)

**A-2 (high)**: `tryOnlineGraph()` returned early on `if (this.srcNodeA) { … return true; }`, and `_probeCors()` is the only writer of the host CORS cache — so after takeover, **every online track on an unfamiliar host permanently goes through elC**, and the equalizer / normalisation deterministically stop working. Fix: on the early return, still fire a probe for the new host in the background (`_corsProbing` dedupes it; the current routing is not blocked), and call `_afterGraphChange()` when it completes.

**A-3 (high)**: unconditionally writing `_onlineGraphOK = true` on the early return used an **element-level** fact (`srcNodeA` is set) to answer an **audio-graph-level** question (is this track really wired into the filter chain) — a reverse lie. Fix: `ok = (el === elA) && srcNodeA && !_graphDirectOnly && hostConfirmed`, and `return ok`.

**A-4**: `srcNodeA` was assigned late when `_ensureGraph` only half-succeeded; the catch branch where the node connects straight to destination must also set the honest `_graphDirectOnly` flag. `srcNodeA` is now assigned **immediately** after `createMediaElementSource` succeeds.

**A-6**: `_recoverStuckFade`'s self-heal criterion is unreliable under WebView freezing / clock jumps. Added a second criterion `_fadeTicks` (correcting in both directions) plus an unconditional `_forceClearFade()` inside `play()`.

**A-7**: `resumeCtx` only tested `state === 'suspended'` and missed `'interrupted'`. Changed to `if (c.state !== 'running' && c.state !== 'closed')`.

**A-8**: the graph event was emitted even on early-return paths and its payload was unused. Added `_lastGraphEmit` same-value dedupe (with `null` as the initial value so the first emit always fires).

**S-2**: changing tracks during a probe left the new track stuck on "checking…" forever. Fix: after clearing busy in `finally`, a `queueMicrotask` self-calibration re-runs `tryOnlineGraph` if the current track is still an unconfirmed online track.

---

### ⑨ Tests and guards

- JS tests 555 → **593** (**38** net added): **31** in the new `tests/release-1.5.3.test.js`;
  `tests/release-1.5.0.test.js` **+1** (T-2's behaviour assertion and its mutation self-proof share one
  `test`); `tests/release-1.5.2.test.js` **+1** (one case split in two while the old anchors were
  rewritten); `tests/heartmode.test.js` **+5** (heart-mode detail backfill: fill missing fields, send
  no request when complete, degrade on failure, survive a missing `songDetail`, never overwrite a
  good existing value). 0 fail / 0 skip
- Rust unit tests unchanged at **38** (this release does not touch Rust)
- Full-run measurement: `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom CHROME_PATH=/opt/chrome/chrome-linux64/chrome TMPDIR=/ bash tests/run.sh`
  → `tests=593 skipped=0 exit=0` (on an unloaded machine; `TMPDIR=/` is required, otherwise headless Chrome will not start)
- The test count is recomputed by `node scripts/test-count.js`, not typed by hand — this is the direct fix
  for the 1.5.2 review's T-3~T-6 (that release wrote the same figure four different ways in four places)

**All 23 new guards in this release were mutation-checked**, each one confirmed to go red when the thing
it guards is broken, with **zero fake greens**:

| Mutation | Must go red |
|---|---|
| Degrade `cancel()` to an immediate `return false` | Identify-cancel: `listen()` must reject with `kind='aborted'` |
| Guard with `if (false)` so `_activeStop` is never registered | Identify-cancel: the microphone must really be released after cancel |
| Put `_abortRetried = false` back inside `setTimeout` (the 1.5.2 code) | A-1: retries exactly once, gives up exactly once |
| Replace `_probeCors` with `Promise.resolve({ok:false})` | A-2: must still probe in the background on the early return |
| Delete `if (this._corsProbing.has(host)) return;` | A-2: one probe per host |
| Remove the `this.track !== intended` guard | A-5: an old timer must not cross tracks |
| Clear `_abortRetried` / `_abortRetryFor` unconditionally | A-5: invalidating the old timer must not wipe the new track's allowance |
| Set the `_fadeTicks` threshold so a healthy fade-in trips it | A-6: must not misjudge a healthy fade as frozen while ticks are running |
| Make `_forceClearFade` clear the flag only and skip settling the volume | A-6: `_forceClearFade` must stop the timer and settle the volume |
| Revert the criterion to `c.state === 'suspended'` | A-7: `interrupted` must resume |
| Relax the criterion to `c.state !== 'running'` | A-7: `closed` must not resume |
| Revert `grpFoldKeyOf` to reading only `lbl.textContent` | U-1: all five low-frequency groups must fold in English |
| Drop the wide-screen fallback from `shouldFoldGroups` | U-6: the platform criterion must use the wide-screen threshold |
| Append the whole-family `nowrap` rule back into `base.css` | U-8: ordinary subtitles must wrap |
| Delete the `c.trackId !== t.neId` comparison | Heart cache: a track change must re-request |
| Put the 'clear the cache when leaving heart mode' line back | Heart cache: repeated entry/exit must not re-request |
| Reuse the old `Player.index` when reusing the queue | Heart cache: the index must be re-located after reuse |
| Call `onOk()` from the cancel branch too | Confirm card: cancelling must not change current playback |
| Delete the object-normalisation line | S-1: a corrupt save must not throw |
| Remove the `queueMicrotask` self-calibration from `finally` | S-2: must self-retry once after the lock is released |
| Hard-code the text back to 3 | D-4: failure text reads `d.attempts` |
| Carve out `codePointLength(rtxt) > 140` | T-2: 141 code points must be rejected |
| Meta-test feeds old/new samples directly as a structural self-proof | T-9: the regex must be sensitive to the old spelling |

**Why "zero fake greens" is defensible this time**: 1.5.2's mutation table contained 4 fake greens, 3 of
them of the form "the assertion looked at something that looked related rather than at what actually
decided the behaviour". Per the rule T-8 established, every new high/medium guard this round ships with
its own **mutation-direction self-proof** — i.e. both directions exist as evidence: "fix present → green"
and "fix reverted to the old code → red". The last row, `T-9`, is structural: the meta-test feeds the old
and new spellings in as input samples instead of scraping literals out of the source with `eval()`.

**This round's testing lesson: the third form of fake green — "the side-effect chain is not wired up".**
The confirm-card guard "cancelling does not change current playback" **did not stub `Netease.songUrl`**
in its first version. As a result, when the product code was changed to "cancel also plays", the chain
`playTrack → playOnline → songUrl` **failed silently** because it could not reach the network,
`Player.track` stayed on the old track, and the test stayed green. After stubbing `songUrl`, the same
mutation went red immediately.

This is more insidious than the first two forms (wrong assertion semantics, unfaithful mutation), because
**the product really did the wrong thing but the environment failure swallowed it**, making it look like
"the product did not do that thing at all". The lesson in one sentence: **a negative-path test must still
wire up the positive path's whole side-effect chain.**

One more piece of self-reflection worth recording (from the test author): their tests not only failed to
catch the bug, they **actively accommodated the wrong design** (bypassing the button to set `playMode`
directly, then asserting the request count went up by one) — so the product and the test were **wrong in
the same direction and vouched for each other**. That explains why, throughout this repository's history,
"all tests green" has repeatedly failed to mean "the feature works".


---

## 1.5.2 — Twenty-sixth Version

- **Settings page (Android only) is folded up**: "Lyrics", "Notifications & background", "NetEase Cloud", "Storage" and "About" collapse into card buttons that look just like settings rows — tap to open the group below, and opening another one closes the previous
- **Three sliders now show their effect on the spot**: glass intensity — the card can be dragged, and dragging it over the text below shows how much blur you are getting; animation speed — a ball bounces in a box, flat colour taken from the current cover; lyric size — the three lyric lines themselves
- **Fixed "intermittently no sound"**: mid-playback several tracks in a row could come out silent, then the next one worked again. It turned out to be several different causes stacked (backgrounding or a slowdown, the muted state being left on the player, an expired playback link, and some tracks sitting on servers that cannot feed the audio-effect chain) — all fixed separately, and it now recovers by itself
- **The equalizer no longer lies**: it used to say "this track's audio source cannot be read yet" while pushing the custom bands up clearly did work; the panel now reflects what is actually happening
- **The playlist survives a restart**: listening to a single track and quitting used to leave you with only that one track on return; now the whole queue is restored, heart mode included
- Volume normalisation no longer gets stuck on "checking…"; a stalled update download retries automatically, and after a failure you can tap "Download again"
- The "Software log" row no longer has its path run into and cover "View", and the full path in the popup wraps properly

---

## 1.5.2 details (technical record)

### ① Glass preview: draggable, bounded, 45° backdrop

**Requirement**: the card can be dragged, the range is inside the expanded accordion, it cannot leave that area, and going out of bounds pulls it back automatically; plus some text placed at a 45° angle in the background.

**Why the backdrop text is not decoration**: this preview shows the `backdrop-filter` blur value. The backdrop used to be a smooth gradient — blurring a smooth gradient by 2 px versus 4 px is visually almost identical, so dragging the slider looked like it did nothing. With a layer of angled small text, "can you still make out the strokes through the glass" becomes a comparable criterion, which is what this parameter actually controls.

**How the boundary works** (there is an easy way to get this wrong): CSS `overflow:hidden` alone gives you "the card is sliced in half", not "the card is pulled back". So the offset is clamped during the drag: allowed half-range = (container size − card size) / 2, recomputed on every pointer-down (reading it while the expand animation is still running gives 0).

**Release does not zero the offset unconditionally**: the user asked for "**out of bounds** pulls it back". Dragging within bounds should stop where you let go. Snapping back to the origin every time means "dragging does nothing", the opposite of the request — there is an explicit reverse assertion for this, and the mutation that makes `onUp` set `dx=dy=0` must go red.

**A fake parameter dating from 1.5.0 got fixed along the way**: `.acc-glass{min-height:112px}` computed to **0 px** and never took effect — `.acc-demo` is also a direct child of `.acc-slot`, and `.acc-slot>div{min-height:0}` (specificity 0,2,0) beats `.acc-glass` (0,1,0) and flattened it. The symptom: the preview was only its natural content height of 76 px, leaving an 18 px vertical drag range — barely draggable. Writing it as `.acc-slot>.acc-glass` overrides that properly; height is 132 px (about 46 px of travel).

**Fourth round (real-device feedback): the dragged glass card does not cover the caption below it.**

> "when dragging the glass card the caption 'drag the slider…' below it is not covered by the glass"

That turned out to be **two independent defects stacked**, and fixing only one is not enough:

**Defect 1: z-index was the wrong way round.**
The caption had `z-index:2` while the glass card had only `position:relative` with
z-index auto(0) — so **the text painted above the card**. Dragging the card down over
it left the text sitting crisply on top of the glass, as if the card had been sliced.

This is not merely a layering slip; it destroyed the point of the preview. The whole
idea is "look at things through the glass", and that caption is exactly the content
that **should** end up blurred behind it. Now three explicit layers:
background 0 → caption 1 → glass card 2.

Why the card must use z-index rather than DOM order: its displacement is a
`transform`, and transform **does not change paint order**. Only z-index decides who
is on top; being later in the DOM does nothing.

**Defect 2: the card could not reach the caption at all (the subtler one).**
After fixing z-index, measurement showed that at the bottom of its travel the card's
bottom edge was 631.3 while the caption's top edge was 643.3 — 12 px short. No amount
of glass gets to blur a line it never reaches.

Root cause: the travel range was wrong. It was written as a symmetric half-extent:

```
my = (container height − card height) / 2
```

That assumes the card sits dead centre. Horizontally that holds (flex column +
align-items:center), but vertically it does not: below the card there is a gap of 12
plus 15 px of caption, and the parent is flex column with
`justify-content:center` — so "card + gap + caption" is centred **as one group** and
the card's resting centre sits 13.5 px above the container centre.

The symmetric half-extent therefore under-counted the reachable travel by half. Now
each of the four directions (up / down / left / right) is computed separately, with
the rule that the card's edges may not leave the container's edges. Travel went
46 → 56.5 px, and the card now covers the caption.

Verified by simulating a real pointer drag to the limit: card bottom edge 687.8,
caption top edge 643.3 (44.5 px of overlap), and `elementFromPoint` at the caption's
centre resolves to `.acc-glass-card` — the glass really is on top.

A related fix: `limits()` must subtract the current offset to recover the resting
position. Without that the range drifts as you drag, which feels like "the further I
push, the less room I get".

### ② Animation speed: three attempts, landing on "a marble with gravity"

This one was sent back twice, and both times the root cause was the same.

**First attempt (the 1.5.2 initial build): box → ball.**
Following the reference image it became "ball springs in from the top-left → hits the bottom → bounces back up → falls again", written as six hand-placed keyframes each with its own `cubic-bezier`.

**The user's feedback: "the animation is unnatural, it needs to be parabolic, and it needs continuity."**
Those two sentences are two faces of one problem, and both come from **hand-placing keyframes**:

- **It is not a parabola.** Free fall displaces by y = ½g·t², a quadratic. Six hand-placed points with per-segment easing produce several S-curves stitched end to end, with velocity discontinuities at every join — it reads as having no weight, as if something is pushing it.
- **It is not continuous.** The first frame is `x = −96 px` and the last is `x = +96 px`, and `iterations: Infinity` restarts every 1.4 s — the ball **teleports** back to the left. That is the most visible source of "incoherent".

**Second attempt: bounce in place.** That killed the teleport, but only two bounces and 17.5 px of travel still looked thin.

**Third attempt (final): sample the physics, place no keyframes by hand at all.**

```
vertical:  p = (2u)² falling, (2−2u)² rising   ← a true parabola, zero speed at both ends
horizontal: constant-speed straight line, bouncing off the left and right walls (triangle wave)
```

- Constant horizontal speed plus a quadratic vertical curve means **every flight arc is a real parabola**, and six of them in sequence give the classic "marble bouncing in a box".
- Wall bouncing solves continuity: the ball never leaves the frame, position is continuous, and velocity only changes direction, never magnitude. One loop covers exactly one round trip and an integer number of bounces, returning to the start position **with the same velocity direction** — mathematically closed, so there is no seam to hide.

**Why no per-segment easing.** 96 linear segments approximate the quadratic with a measured maximum in-segment error of 0.28 px (far below one pixel). The sampling already follows the curve; adding a `cubic-bezier` on top twists a correct parabola a second time, which is exactly why the first two attempts got worse the more they were tuned. A reverse assertion goes red if `easing:` ever appears in the keyframes.

**How it was verified (not by eye).** In a real browser the animation is `pause()`d and sampled at successive `currentTime` values through `getComputedStyle().transform`, then **second differences** are taken:

| Quantity | Measured | Theory | Result |
|---|---|---|---|
| Vertical acceleration | 8.100e-3 px/ms² | 8.100e-3 px/ms² | ratio 1.0000 |
| Worst single-sample deviation | — | — | 0.44% |
| Displacement across the loop seam (2 ms) | 1.03 px | a normal step is also 1.03 px | no teleport |

One note about a **criterion that was itself wrong**: the first version of the verification script wrote the theoretical acceleration as `32T/bounce²` when the correct value is `16T/bounce²`, so the measurement was judged to be "only half of theory". The ball was not wrong; the criterion was. Recorded here so nobody suspects the implementation next time.

The track also grew from 60 px to 96 px: at 60 px the travel was 19 px, and a ball bouncing in that short a range reads as "shivering in place"; 96 px gives a readable arc.

**Fourth round (after the user saw it on a real device): still too fast, and drop the highlight.**

> "the ball is too fast, even at 1x it is this fast, and a flat solid colour is fine,
>  take the colour from the song (if it isn't already), no reflection needed"

**Speed**: 1600 ms / 6 bounces = 267 ms each. What is 267 ms — a human blink is
150–300 ms, so the ball dropped and returned within a single blink. That is not a
bounce, that is a twitch. (For reference, a real marble on a desk takes roughly
400–600 ms from launch to impact.)

Now 2400 ms / **4** bounces = **600 ms** each. Both numbers change together; you
cannot only stretch the total duration: keeping the count and doubling the total
makes it look like slow motion (each move stretched thin) rather than heavier.
Fewer bounces is what makes each one feel unhurried.

The criterion is **per-bounce duration** (`ACC_BALL_MS / ACC_BALL_PER`), not the
total — 6 bounces in 1600 ms and 4 in 2400 ms differ by less than 2× in total, yet
one is 267 ms and the other 600 ms per bounce. Lower bound 450 ms (past the "can
take in the whole arc at a glance" threshold), upper bound 900 ms (beyond that it
looks like slow motion).

**Flat colour + song-derived**: it used to be a `radial-gradient` (white highlight
top-left fading into accent), the way you would paint a glass or plastic ball. But
this control is about speed and weight; a ball with a highlight and an inner shadow
pulls attention to its material. And a gradient plus inner shadow inside a 22 px
circle reads as "muddy", not "refined".

Now `background: var(--accent)` flat, the `inset` inner shadow removed (that was the
"reflection"), leaving only a very faint outer drop shadow to separate the ball from
the backdrop.

**On "take the colour from the song"**: this already exists — `--accent` is the
dominant colour `applyPaletteFrom()` computes from the current song's cover art
(falling back to theme purple when "cover-derived accent" is off). The ball uses it
directly, so no separate colour extraction is needed and the ball can never disagree
with the UI accent.

`--accent2` is deliberately not blended in: two different hues inside 22 px read as
muddy rather than as a gradient.

### ③ The two root causes of normalisation sticking on "checking…"

**Symptom**: the user reported volume normalisation sometimes showing "checking whether this track's audio source can be read" forever.

That string means "normalisation is on, but this track has not been confirmed as connectable to the audio graph". Two independent causes:

**Cause 1: toggling it never built the graph.**
`setEQ()` and `setEQBands()` both call `_ensureGraphForCurrent()`; `setNormalize()` did not. So when normalisation is switched on at a moment that did not go through `load()` (either the settings page or the player panel), the current online track never probes or builds a graph, and `_onlineGraphOK` stays at the `false` written by `load()` — so the UI says "checking" forever. **It is not that probing is slow; probing never started.**

**Cause 2: a transient probe failure became a permanent verdict.**
`_probeCors()`'s `done()` did not distinguish "a response really arrived" from "the probe never completed": abort on timeout, DNS failure, a brief disconnect — all became `done(false)`, and that `false` was written into `_corsHosts` **permanently** (host-level cache). So a single network blip at probe time marked that CDN host as "no CORS" for the rest of the process, and the track was recorded in `_onlineGraphTried` — **not even changing tracks recovers**.

Now the two cases are separated: an HTTP response (with or without ACAO) is a definite verdict and is cached; a timeout or network error is a transient failure that writes no cache entry and no `tried` record, so it will be re-probed. Re-probing costs one Range request; caching a wrong verdict costs the feature for the whole session — the asymmetry is obvious.

**Cause 3 (related): nothing repainted the UI when the verdict arrived.**
`tryOnlineGraph()` is asynchronous (a real response header plus up to 8 s of reload window), while the UI text is rendered synchronously. Nothing refreshed after `_onlineGraphOK` was written, so even when the graph was already connected the "checking…" string never changed. A new `_afterGraphChange()` event fires on every verdict branch (no CORS / reload failed / graph built), and `app.js` listens and repaints the settings row, the equaliser panel and the playback-settings panel.

### ④ Update download: automatic retries + a no-progress watchdog

**Symptom**: the user reported that downloading a new version sometimes hangs with no retry.

**Cause 1: there was no retry at all.** The whole `download()` was a single try/catch; any network hiccup, CDN reset or network switch went straight to `onError`. Meanwhile the front end had set the button to `disabled` with the text "Downloading…" — the user's only option was to tap "Check for updates" again, which looks like a hang. It is now split into `download()` (retry shell) and `attemptDownload()` (single attempt), retried with 2 s / 5 s backoff up to 3 times, and the new `onRetry` callback reports each retry to the UI.

**Cause 2: `readTimeout` cannot stop a trickle.** `setReadTimeout(30000)` means "no bytes for more than 30 seconds between two `read()` calls", not "more than 30 seconds in total". A server dribbling one byte every 29 seconds can keep the download alive indefinitely — neither succeeding nor failing. A stall watchdog thread now samples the received byte count every 5 s and, after 45 s with no growth, throws so the retry logic takes over.

**Cause 3 (front end): after a failure the user could not try again.**
When all three attempts failed, the old code closed the whole dialog and showed a toast — a toast disappears after a few seconds, so trying again meant tapping "Check for updates" and waiting for another GitHub round trip. The dialog now stays open, the button is restored to "Download again", and the failure reason plus retry count are shown.

### ④.5 The queue collapsing after a restart (reported by the user)

**Symptom**: after quitting and reopening, the previously playing playlist had disappeared, leaving a single track.

**Reproduce first, do not guess.** A script drove the **real `store.js`**: build a 30-track online playlist, play only track 3, quit and reopen. The saved `lastQueue` really did contain all 30 ids, yet the restart restored **1 track** — matching the report.

**The root cause is not "the queue was not saved", it is "the queue cannot be restored"**:

- `lastQueue` has always stored a **list of ids**, and `restoreLast()` resolves each id through `findTrack()`;
- for online tracks `findTrack()` depends on `onlineCache`, and that cache only holds **tracks that actually played** (capped at 60);
- so after listening to one track and quitting, only 1 of the 30 is in the cache and the other 29 make `findTrack()` return null — the queue collapses to a single track.

**Fix**: store a **minimal track snapshot** (`lastQueueTracks`) alongside the ids, and fall back to it when the live lookup fails (live objects still win, so anything already resolved in this session is not thrown away).

The snapshot fields are deliberate (`QUEUE_SNAP_KEYS`): `id / source / neId / title / artist / album / duration / cover / format / vip`. It does **not** store `src` — NetEase stream URLs are signed and expire within hours, so replaying a stored one later returns 403 and is harder to diagnose than re-resolving (the user just sees one track that will not play). It does **not** store `lyric` — thousands of LRC lines times 200 tracks reaches several MB, would blow the localStorage quota, and that failure would in turn stop **settings** from being saved.

`source` has to be normalised explicitly: tracks in older saves have no such field, and without it they are treated as "local tracks with no source" and silently skipped.

**A TDZ crash avoided along the way**: `QUEUE_SNAP_KEYS` is a `const` and `rememberProgress` runs during startup restore. The first version declared the constant **after** `rememberProgress` — `queueSnap` is a hoisted function declaration, but the `const` it reads is not initialised yet, so the call throws `ReferenceError: Cannot access 'QUEUE_SNAP_KEYS' before initialization`. The constant now sits above `rememberProgress`.

**The third false-green caught by mutation testing**: the `saveProgress` assertion did not strip comments, so deleting the two lines that write the snapshot left the test green — because the explanatory comment beside them contains the word `lastQueueTracks`. Every "does this code contain X" assertion in this release now runs through `stripComments()` first.

### ④.6 "Some tracks play with no sound" after backgrounding / a slowdown (reported by the user)

**Symptom**: after switching to the background, while the system is somewhat slow, some tracks play with no sound.

The log contained a clean bad sequence (the 20:49:30 track change):

```
30.752  PLAY: state paused
30.762  PLAY: play() ...                     ← play() issued (async)
30.779  PLAY: state playing                  ← element really starts
31.021  EQ: reloaded for CORS, position 0.0s ← ★ element interrupted by load()
31.025  EQ: online source connected to graph
```

Following that thread turned up **three** independent root causes, each of which alone produces "no sound".

**Cause 1: a frozen fade timer leaves `_fading` true forever (worst, and it never self-heals)**

1. the fade advances the volume with `setInterval(tick, 30)`;
2. Android WebView calls `pauseTimers()` in the background or under load, freezing all timers;
3. `tick` stops running → `k` never reaches 1 → `clearInterval` never runs → `_fading` stays `true`;
4. and `setVolume()` reads `if (this.el && !this._fading) this.el.volume = t` — with `_fading` true it **never writes the element volume**;
5. so the element volume stays frozen at whatever mid-fade value it had (usually 0 at start), and from then on no amount of volume changes or track changes produces sound.

Crucially it never recovers: `load()` clears `_fading` only when the **element changes**, and changing tracks on the same element does not take that branch.

Fix: record when the fade started and how long it should take; if more than twice that has elapsed, the timer must have been frozen — stop it, write the target volume and clear `_fading`. This recovery runs from `setVolume`, `play()`, the `'playing'` event and the return to foreground — skipping one fade (heard as the volume snapping into place) is far better than permanent silence.

**Cause 2: nobody resumes a suspended AudioContext**

Once an online track is connected to the audio graph (equaliser or normalisation on), **the only output path** is `ctx.destination` — the element's own output has been taken over by `createMediaElementSource`. WebView sets the AudioContext to `suspended` in the background or under memory pressure (resource reclamation, not an error). While suspended the whole chain is silent, yet the media element keeps advancing: the user sees "progress moving, lyrics scrolling, no sound".

Only three places used to resume: the start of `play()`, `setEQ` / `setEQBands`, and right after building the graph. None of them covers "did nothing, just came back to the foreground to keep listening" — exactly the reported scenario.

Fix: one `resumeCtx()` called on **return to foreground**, in `play()`, on the `'playing'` event and after a successful graph build.

**Cause 3: the graph-upgrade reload decides "should I resume playback?" from `el.paused`, which is wrong under load**

`_upgradeElAForGraph()` computes `const wasPlaying = !el.paused`, while probing and playback run in parallel: `load()` calls `play()` and immediately kicks off `tryOnlineGraph`. Under load their ordering gets scrambled — the `play()` promise has not settled, `el.paused` is still `true`, so `wasPlaying = false` → `el.load()` **interrupts** the playback that just started, and the "restore playback" branch is skipped: the element sits paused and never makes a sound. The `position 0.0s` in the log above is the trace of that interruption.

Fix: the criterion is now "the element is playing **or** the app believes it should be playing" (`!el.paused || this.playing`) — under load `paused` flickers to true, but the user's intent to listen has not changed. Restoring playback no longer hangs off `wasPlaying` either, but off the live intent `this.playing`: an extra `play()` while already playing is a no-op, whereas missing one costs all the sound.

### ④.7 Fifth round: two dead tracks in a row + the equalizer lying (reported by the user)

**Symptom** (user's words):

> "sometimes after the app has been playing for a long while, I skip to the next track and it makes no sound, and the one after that makes no sound either, and the one after that works. It's intermittent."

Follow-up confirmation: on screen it is **the progress bar moving and the lyrics scrolling, just no sound**.

That one detail rules out the source by itself — a broken source does not keep the progress bar advancing cleanly. The sound is dying in the **output chain**. Two switches on that chain were found, each capable of causing it alone.

**Cause 1: `el.muted` is left on the element and is never reset when the track changes (the closest match to the symptom)**

`muted` is a property of the `<audio>` **element**, not of the track. And online tracks all reuse the same element (`_pickEl()` routes them to `elA`), so switching tracks only reassigns `el.src`.

This round confirmed a premise that is easy to assume wrongly, using jsdom:

```
el.muted = true  →  el.setAttribute('src', newUrl)  →  el.muted is still true
```

The only place that turns it on is `_playMuted()` — the autoplay-policy fallback that starts muted to obtain permission, then restores it with the `el.muted = false` line **after** `await el.play()`. And that `await` is the hole: if anything interrupts it (a track change, an `el.load()` reload, a system slowdown), the restore may never run and muted stays true for good.

After that every track reuses the same element → **it stays silent all the way down**, while the progress bar, lyrics and duration all look perfectly normal, so it does not look broken at all. "And the one after that works" fits too: the next successful `_playMuted` restores it in passing.

The old `load()` only reset `volume` and **never touched `muted`** — whoever wrote it assumed "muted is a temporary state, it gets restored when we're done". But in an asynchronous world there is no "done". Fix: at the start of every new track, explicitly set `el.muted = false`, returning the element to a known audible state instead of relying on the world the previous track left behind.

**Cause 2: `_playMuted` did not guarantee the restore runs**

The same problem, fixed inside the function: `el.muted = false` moved from "one line on the success path plus one in catch" into `finally`. Whether it succeeds, fails, or throws through, the element's muted is false by the time the function exits. Muting is only a means for the instant of starting playback; no path should let it escape the function.

**Cause 3: `AbortError` treated as "the source is broken"**

`play()`'s catch had exactly two categories: `NotAllowedError` (autoplay refused) → muted start; **everything else → "source error, giving up" + `emit('sourcefail')`**.

And the code contains a path that **necessarily** produces an AbortError:

```
load() calls if (autoplay) this.play()   ← playback starts (promise not settled)
        ↓ immediately after
        tryOnlineGraph()                 ← probes CORS
        ↓ probe passes
        _upgradeElAForGraph() → el.load() ← reload, aborting the pending play()
```

So with the equalizer or normalization on, every online track's "start playback" and "reload to attach the graph" are racing. Under load `play()` has not settled, the reload arrives first → `AbortError` → judged a dead source → `sourcefail` → the app treats it as an unplayable track. The source was fine.

Fix: separate "interrupted" from "the source really is broken". An AbortError only says this attempt was voided, it is not a verdict — so check the element's real state first (not paused + readyState ≥ 3 + currentTime > 0): if it is genuinely playing, correct the state and carry on; if it really is not moving, retry once (once only, to avoid a loop), and never emit `sourcefail`.

**Also fixed: the equalizer claiming "this track's audio source cannot be read yet" (user's item 3)**

> "but in fact with custom mode opened and everything pushed to the top it clearly has an effect, and a very obvious one"

Two flags with **different granularity**, treated by the code as one:

- `srcNodeA`: **element-level** — true forever once elA is attached to the graph, unaffected by track changes;
- `_onlineGraphOK`: **track-level** — reset to false by `load()` on every track change.

`tryOnlineGraph()` opens with an early return `if (this.srcNodeA) return true;` that returns true **without writing back** `_onlineGraphOK`. So from the second track onwards: the graph really is attached (the user hears an obvious effect), while the panel says it is not in effect.

The "sometimes" pattern matches too: the first track takes the full graph-building path and sets the flag to true (correct display), from the second one on everything hits the early return → every track lies. Fix: set `_onlineGraphOK = true` on the early return and notify the UI to repaint.

**Also fixed: the press-scale on the collapse headers (user's item 2)**

> "the collapsed settings don't need a press animation"

`.grp-head:active{transform:scale(.985)}` shrank the whole card on press. The problem is not the amount, it is the vocabulary: press-scaling is the expression of a **button**, whereas this header means **a container opening** (a whole block grows below it) — scaling cannot express that, and it makes a card holding an icon, two lines of text and an arrow all move together, which reads as the page twitching. The row's feedback is already carried by the arrow rotating 180° plus the expand animation below; another layer is a third redundant signal.

The `:active` rule is gone, and `transform` was dropped from `.grp-head`'s `transition` along with it — once the scaling is gone, keeping it leaves a transition declaration that can never fire, and anyone reading the code would assume that line still animates. The `:focus-visible` ring stays: keyboard users still need to see where they are.

**Also fixed: the track snapshot silently emptied by `coerceSettings` (the real cause of the user's item 4)**

Last round added a `lastQueueTracks` snapshot to fix "the playlist collapses to one track after a restart". **That fix never actually took effect** — it wrote correctly and read back as empty every time.

Cause: `coerceSettings` coerces field by field according to the **type in `DEFAULTS`**. `lastQueueTracks` defaults to `[]` (an array), so it takes the array branch, and that branch applies this to every non-`eqCustom` array:

```js
out[k] = v.filter((x) => typeof x === 'string');
```

Each snapshot entry is `{id, source, neId, title, ...}` — an object, never equal to `'string'` — so **every entry is filtered out** and the snapshot becomes `[]`.

So `restoreLast()` always got an empty snapshot and fell back to the old `findTrack(id)` logic, while online tracks only enter `onlineCache` once they have actually been played (cap 60) → the queue collapsed to one track. Heart mode's queue is generated on the spot and is almost entirely unplayed online tracks, so it shows the problem most clearly: after a restart only the single playing track can be recovered, while `playMode` still says `heart`, and the moment `needmore` fires on a track change it pulls in a fresh batch of heart-mode tracks — so what the user sees is not "the same playlist as last time" but **a new playlist**.

Fix: `lastQueueTracks` gets its own branch with the criterion "an object with a string id", the **same rule** used by the `KEY_PROGRESS` path in `load()` — two read paths with different rules turn into "the small key reads fine, the main one does not", a problem that only reproduces under particular timing.

**What is worth recording here is not the fix but why it slipped past six assertions.**

Last round wrote six tests for `lastQueueTracks`, all of the form "does this string appear in the source": is there `lastQueueTracks: Array.isArray(...)` in `saveProgress`, is there `this.state.settings.lastQueueTracks =` in `load`, is there `queueSnap(full)` in `rememberProgress`… **All green, and the feature was broken.**

Because the bug was not in any of those places — it was in `coerceSettings`, which no test had ever looked at. "It is written" and "it reads back" are two different things, and the assertions only checked the first. This round switches to **actually running store.js**: build a fake `window` with `new Function`, call the real `load()`, then assert on the length of the array that comes back. Mutation testing proves this one goes red.

**Also fixed: the cold-start restore using an expired direct link (hard log evidence)**

A real-device log left hard evidence:

```
19:21:19.139  PLAY: load() Normal no more (sped up) autoplay=false
19:21:19.598  PLAY: media error code=4 msg=MEDIA_ELEMENT_ERROR: Format error
19:21:20.339  PLAY: sourcefail ... hasSrc=true trial=false age=46671s
```

`age=46671s` ≈ 13 hours, while the process had only been up for 2 seconds — that `srcAt` can only have come from the previous session's save file. NetEase direct links expire in 15–20 minutes, so a 13-hour-old one is bound to be code=4.

Two problems stacked:

1. `Store.cached()` returned, for online items, **the very same object reference** held in `state.onlineCache`. Callers write `src` / `srcAt` onto it (that is what `playOnline` does), and that object is the one in the save file — so the next `Store.save()` writes the expired link to disk. Fix: every return is now a shallow copy.
2. `restoreLast()` checked `if (!t.src)` — only whether an address **exists**, not whether it is fresh. `playOnline()` (the user picking a track) uses `srcFresh()` (15-minute TTL). Two paths with different criteria, so **only the cold-start restore** handed an expired direct link to `<audio>` as if it were real. Fix: use `srcFresh()` throughout, and clear the link before re-resolving when it is stale.

**Note**: this one explains "no sound when you tap play right after opening the app", which is a **different symptom** from "silent after skipping tracks during a long session" above. The first fix mixed the two into one, which was a misdiagnosis; they are handled separately this round.

### ④.8 Sixth round: once elA is taken over by the audio graph, tracks from an unfamiliar CDN are guaranteed to be silent

**Symptom** (user's words): "Take a Walk again came up with no sound. Still the progress bar is normal, the lyrics scroll normally, just no sound."

The device log exposed the whole chain:

```
22:28:43.785  EQ: 在线音源已按 CORS 重载，位置 67.7s, wantPlay=true: 妒恨 Beat
22:28:43.805  EQ: 在线音源已接入音频图: 妒恨 Beat          ← elA permanently taken over
22:28:58.708  ONLINE: url ok level=standard br=128012 trial=true
22:28:58.711  PLAY: load() Take a Walk autoplay=true source=online
(then not a single EQ line for the whole of Take a Walk)
```

**The key line is `level=standard`.** `Take a Walk` is the trial version (`trial=true`), while the previous track `妒恨 Beat` was `exhigh` — on NetEase Cloud different quality levels are served from **different CDN hosts**.

**Cause: the takeover is a permanent, element-level fact, while the crossOrigin decision is made per host.**

1. Once `createMediaElementSource(elA)` succeeds, **elA's output goes only to `ctx.destination` from then on** — changing src does not undo the takeover, and the same element cannot be taken over twice (it throws `InvalidStateError`; see the notes in `_ensureGraph`).
2. After the takeover elA **can only** play CORS-enabled resources: WebAudio treats "cross-origin with no CORS" media as tainted and **silences** it — no error, the element keeps decoding, the progress bar keeps moving.
3. Meanwhile `_applyOnlineCrossOrigin()` decides on "is **this host** true in the probe cache?". `Take a Walk` landed on an unfamiliar host → not cached → `want=false` → the code **removes** elA's `crossorigin` attribute → loads with no CORS → but the output still goes through the already-attached graph → **silent**.
4. Worse still, `tryOnlineGraph()` opens with `if (this.srcNodeA) return true;` — the early return fires, so it never probes and never reloads, which is why **this track produced not one EQ log line**. The state stays stuck until the next track happens to land on a host with known CORS.

That fully explains "intermittent": **it depends on which CDN the track lands on.** Same host → sound; unfamiliar host → silence. To the user it looks random.

**Why "just force CORS on everything" is wrong** (the first idea I had, and the one the measurements killed)

After the takeover, both options are broken on an unknown host:

| Approach | Outcome |
|---|---|
| Remove crossOrigin (the old code) | Output is tainted → **silence** (what the user saw) |
| Force crossOrigin on | If that host does not send ACAO → media **fails to load** → `sourcefail` → skip, which is worse |

And the premise "every host sends ACAO" **does not hold**. Range-request sampling this round:

```
m801  ACAO=*      m10   ACAO=*      m701  ACAO=*
m804  no ACAO
```

So forcing CORS would make every track on m804 unplayable. **This measurement is the most important step in this section**: shipping without it would have traded "intermittently silent" for "some tracks silently skipped", which is far harder to diagnose.

**The actual fix: stop using the element that has been taken over.**

`_pickEl()` gains a route: when `srcNodeA` is non-empty (elA already taken over) **and** the host's CORS is unconfirmed, route to `elC`. elC never sets `crossOrigin` and is never attached to the graph (`_ensureGraph` explicitly rejects it), making it the only element that can safely play a source of "unknown CORS status".

The cost, stated plainly: tracks played through elC **cannot use the equalizer or normalization**. That trade is clearly worth it — the user wants sound first, and `eqUsable()` / `normalizeUsable()` will honestly report "not in effect for this track" rather than lying. **Sound plus an honest hint beats silence plus a fake "in effect".**

The guard uses two conditions, not one (`this.srcNodeA && !this._hostCorsConfirmed(...)`): looking at `srcNodeA` alone would push **every** online track to elC and kill the equalizer entirely; looking at CORS alone would misfire early on, before the element has been taken over, when elA playing directly is harmless.

**Why this is the third fix for "no sound"**

The previous two rounds fixed real, independent defects (frozen fade timer, suspended AudioContext, the `wasPlaying` misjudgement, the muted leak, the AbortError misjudgement), but all of them assumed the element itself could produce sound. This round is the **architectural** half: the coupling between the takeover and crossOrigin. Three reports, three different root causes, and the logs differ too — the earlier ones had `wantPlay` / `state playing` lines, this one has **not a single EQ line**, which is the fingerprint of "early return + silence".

### ④.9 The software-log path overflows in two places (reported by the user)

**Two different places with opposite requirements** — fixing only one breaks the other:

1. **The settings row's subtitle** (the user's screenshot): it showed the full path `/storage/emulated/0/Android/data/com.ripple.app/files/Download/Ripple-log.txt`, long enough to push out of the row and cover the "View ›" label on the right.

   Two layers to the cause: in CSS `.set-row .tx span` only set font-size/colour/spacing and had **no overflow handling at all**. The `min-width:0` on `.tx` only lets the flex child shrink; the text inside still has to be truncated explicitly. Fix: `overflow:hidden` + `text-overflow:ellipsis` + `white-space:nowrap`.

   The content was also wrong: this row is the **entry point's** caption, and all the user needs to know is "the log is on this device, here is its name". It now shows just the filename, `Ripple-log.txt · tap to see the full path`. The full path was always displayed in the popup anyway, with a Copy button.

   Path-like text is truncated with `direction:rtl` so the ellipsis appears at the **start**, combined with `unicode-bidi:plaintext` — that keeps the filename rather than the `/storage/emulated/0/Android/...` prefix that is identical for every app.

2. **The full path in the popup** (the user's follow-up): cut off, not wrapping correctly.

   Cause: `<code>` is an **inline** element, and the path is one uninterrupted run of characters (no spaces; a slash is not a line-break opportunity). An inline element does not wrap an unbroken long run, so the whole string overflowed the popup width and was clipped on the right.

   Fix: `display:block` + `word-break:break-all` + `white-space:normal`. `break-all` rather than `overflow-wrap:anywhere`, because a path is equally readable broken at any character (unlike an English word), and break-all is stable across all WebViews. Being block-level has a second benefit: the path usually needs two lines, so it wraps line by line instead of dragging the "File location:" label along into half a sentence.

For contrast: `.log-wrap pre` already had `white-space:pre-wrap;word-break:break-all` — the log body was never truncated, so this problem was **only** in that one path line.

### ⑤ Settings page: low-frequency groups fold

Measured: 7 groups (plus 1 account card), 43 rows — on a phone you scroll more than 3 screens from "Appearance" to "About". Five of them ("Lyrics", "Notifications & background", "NetEase Cloud", "Storage", "About") are low-frequency (set once, rarely touched) yet took the same vertical space as "Appearance" and "Playback".

**What was wrong with the first version (rejected outright by the user).** The first version turned the old `.lbl` (9.5 px, .2em tracking, grey uppercase caption) into a tappable button, so a collapsed group left a single line of small text:

> "don't leave just one line of text for the collapsed settings — make it a settings button like the app-log row, tap to expand the settings below, don't make a line of text that the user can't see"

That feedback is right, and the reason is **not that the text is small** — it is that it does not look tappable. The established meaning of `.lbl` on this page is "group caption", and captions are not tappable; making it tappable does not make hands reach for it.

**The header is now a settings card row**: icon square + group name + "N settings" + a right chevron, directly reproducing the `.set-row` layout. Rules are shared through **grouped selectors** such as `.set-row .ic, .grp-head .ic`, not written twice — so tuning one can never leave the other half a pixel off.

- The count is **counted**, not hardcoded: `card.querySelectorAll('.set-row').length`. Hardcoding means the subtitle keeps claiming the old number after someone adds a setting, and nobody remembers to change it.
- The chevron is `i-chev-down` and rotates 180° on expand, not `chev-right` — the meaning is "content grows downward", not "navigate into a subpage".
- On expand the header's bottom corners and the content card's top corners are flattened so the two join into one card; leaving them rounded shows a background-coloured seam, making them look like two unrelated blocks.

**Collapsing happens on phones only (added in the third round).** The user was explicit: "the Linux/Windows settings should not be simplified, Android only". Desktop windows are tall (700 up, commonly 900+) and the settings page is two-column there, so seven groups spread out take barely more than one screen; collapsing is a net loss on desktop — every lookup costs an extra tap.

The criterion is `RippleNative.platform === 'desktop'`, **exactly** the definition `syncSettingsUI` uses for `isDesktop` (whose comment explains why capability probing is avoided: the desktop bridge implements every method and merely returns false, so probing is fooled by the stubs). The browser PWA does not count as desktop — it is narrow and single-column like a phone, so collapsing pays off there.

**Why wrap at runtime in JS instead of editing `index.html`**: those 400-plus lines contain a lot of explanatory comments plus hooks that JS looks up by id and attribute (`data-perf-only`, `data-desktop-hide`, `#grpNotify`), so hand-editing the structure is guaranteed to miss something; and the 1.5.0 tests assert **DOM structure** (for example "`.acc-slot` must be the immediate sibling of `.set-row`"). Wrapping a `.grp-body` at runtime leaves every id, class and attribute untouched, so all existing bindings and tests keep working.

The fold body uses `grid-template-rows: minmax(0,0fr) → minmax(0,1fr)`: the 1.5.0 accordion was fixed three times for exactly this trap (a bare `0fr` leaves residual height, mismatched track functions kill the transition), so the new one uses the correct form from the start and has a reverse assertion against reverting to a bare `0fr`.

The fold state is **not persisted**: it is a temporary "where did I leave that" state, not a preference; putting it in the store would also make "Restore defaults" ambiguous.

Real-browser measurements (411×914): all five headers are 64 px tall with icon, title and subtitle present; the expand transition goes 0 → 611.6 → 651 px smoothly; opening the second group closes the first; after collapsing everything each body height is exactly 0.

### ⑥ Tests and guards

- JS tests 514 → **555** (41 added net: **39** in the new `tests/release-1.5.2.test.js`, plus a net **+2** in `tests/release-1.5.0.test.js` = 39 + 3 − 1), 0 fail / 0 skip
- Rust unit tests unchanged at **38** (this release only touches the front end and Android Java)
- All **48 distinct new guards** in this release were **mutation-checked** (the table below has 59 rows = 48 guards + 11 second criteria marked "same"), each one confirmed to go red when the thing it guards is broken

The three guards from the fifth round that matter most:

| Mutation | Must go red |
|---|---|
| Remove `_ensureGraphForCurrent()` from `setNormalize` | the normalisation case goes red |
| Write the host cache even when the probe failed temporarily | the host-cache case goes red |
| Record `_onlineGraphTried` unconditionally | same (second criterion) |
| `onUp` zeroes `dx=dy=0` unconditionally on release | the drag case goes red |
| Put `.acc-hint` back into the animation preview | the no-caption case goes red |
| Drop `rotate(-45deg)` from the backdrop text | the 45° case goes red |
| Revert `min-height` to a bare `.acc-glass` | same (the specificity case) |
| Make the download retry loop run only once | the retry case goes red |
| Delete the watchdog's `seen.set(got)` | the watchdog case goes red |
| Leave the button at `disabled=true` after a failure | the re-enable case goes red |
| Add the high-frequency groups (interface / playback) to `GROUP_FOLD` | the high-frequency-group case goes red |
| Revert the fold body to a bare `0fr` | the `minmax` case goes red |
| Drop the `Player.on('graph')` listener | the repaint case goes red |
| Change `store.js`'s `glassBlur` to 3 | the default-value case goes red |
| Make `saveProgress` stop writing the snapshot | the queue-restore case goes red |
| Make `restoreLast` pass ids only, no snapshot | same |
| Stuff `src` into the snapshot | the snapshot-field case goes red |
| Let the snapshot win over the live object (reversed order) | the ordering case goes red |
| Make `rememberProgress` stop generating the snapshot | the queue-restore case goes red |
| Delete the definition of `_recoverStuckFade` | the fade-in self-heal case goes red |
| Drop the self-heal from `setVolume` | same |
| Do not call `resumeCtx` when returning to the foreground | the audio-graph-resume case goes red |
| Revert `wasPlaying` to reading `el.paused` only | the reload-resume case goes red |
| Revert resume-on-play to hanging off `wasPlaying` only | same (second criterion) |
| Do not resume inside the `playing` event | the audio-graph-resume case goes red |
| Change `accBallP`'s `u*u` to `u` (parabola becomes constant speed) | the parabola numeric case goes red |
| Change the rising segment's `(2-2ph)` to `(2ph)` (no mirroring) | same |
| Turn `accBallX`'s triangle wave into a sine | the wall-bounce case goes red |
| Put `easing:'linear'` into the keyframes | the "no easing" case goes red |
| Write the last frame's t as `i/N` (never reaches 1, loop breaks) | the closed-loop case goes red |
| Drop the header subtitle (back to a single line of text) | the card-row case goes red |
| Drop the header's icon square | same |
| Hard-code the item count to 5 | same (the count-it-up case) |
| Do not skip folding on desktop | the phone-only case goes red |
| Judge the platform by `innerWidth>=1180` (guessing from width) | same |
| Switch the header arrow to chev-right | the arrow-semantics case goes red |
| Let `.grp-head` keep the UA button border | the appearance case goes red |
| Give `.grp-head` a height other than 52 px | the alignment case goes red |
| Make `.grp-head` stop sharing the `.set-row` rules | the shared-rule case goes red |
| Revert the track height to 60 px (only 19 px of travel) | the travel case goes red |
| Revert the ball's `transform-origin` to center | the ground-squash case goes red |
| Revert the ball to a radial-gradient (shading/highlight) | the flat-colour case goes red |
| Put the ball's `inset` inner shadow back | the no-highlight case goes red |
| Blend the ball from two colours (`--accent2`) | the flat-colour case goes red |
| Revert the ball timing to 1600 ms / 6 bounces (267 ms each) | the per-bounce-duration case goes red |
| Raise the caption's z-index 1 → 3 (back on top of the card) | the stacking-order case goes red |
| Revert the drag range to the symmetric half `(height−cardHeight)/2` | the real-geometry case goes red |
| Revert `clampTo` to two params (value + symmetric amplitude) | same |
| Drop `el.muted = false` from `load()` | fifth-round ① (the muted leak) goes red |
| Move `_playMuted`'s reset from `finally` back into `catch` | fifth-round ② goes red |
| Stop recognising `AbortError` | fifth-round ③ goes red |
| Revert `coerceSettings`' array branch to string filtering | fifth-round ⑤ (snapshot emptied) goes red |
| Restore `.grp-head:active{transform:scale(.985)}` | fifth-round ⑦ (press scale) goes red |
| Add `transform` back to `.grp-head`'s `transition` | fifth-round ⑧ goes red |
| Delete the state sync in the `srcNodeA` early return | fifth-round ⑨ (the equalizer lying) goes red |
| Remove the "taken over + CORS unconfirmed → elC" route from `_pickEl` | sixth-round ① (silent track) goes red |
| Make the guard read `srcNodeA` only, ignoring CORS confirmation | same (incomplete condition) |
| Remove overflow/ellipsis/nowrap from the subtitle | sixth-round ④ goes red |
| Remove `word-break:break-all` from the popup path | sixth-round ⑤ goes red |

**The lesson from the fifth round**: the six assertions written for `lastQueueTracks` last round were all "does this string appear in the source", and all of them passed while the feature was completely broken. The bug lived in `coerceSettings`, which none of those assertions ever looked at. The fix for the guards themselves is to **actually run store.js** (build a fake `window` with `new Function`, call the real `load()`, assert on what comes back) rather than pattern-matching source text.

---

## 1.5.1 — Twenty-fifth Version

- **Faster cold start**: the song-identification engine (`vendor/afp-wasm.js`, 301 KB of inlined wasm, plus `vendor/afp.js` at 64 KB and `js/recognize.js`) now loads **after the first screen has rendered**. Those three files make up **46% (381 KB / 823 KB)** of the JS on the startup path, yet they are only needed when you tap "Identify song"
- The identify button behaves the same: it still appears in the top bar. If the engine has not arrived yet when you tap it, it waits (up to 15 s) and then identifies as usual; on failure it says plainly that the engine could not be loaded instead of failing silently or making you wait
- Added 11 regression tests (**514 total**), **43 of them mutation-checked** (reverting to the old code must go red). All 3 new guards in this release were verified in reverse: turning `type="text/plain"` back into a normal script, and making `bindIdentify` read `window.Recognize` at startup — both must go red

---

## 1.5.1 details (technical record)

### ① Cold start: taking the 46% that only song identification needs off the startup path

**Symptom**: the user reported the APK taking over a second to fully come up on a cold start, roughly "0.7 s black screen + 0.3 s data loading".

**Measure first, do not guess.** Aligning the checkpoints from the user's real-device startup log (vivo V2425A, 1.5.0/150):

| Stage | Time |
|---|---|
| `onCreate` → JS already running (`ROAM` checkpoint) | **864 ms** ← most of the black screen |
| first script → `boot()` entry | 461 ms |
| `boot()` entry → `BOOT ready` | **533 ms** ← data loading |
| total | 1858 ms |

That matches the user's perception (0.7 s black / 0.3 s loading) closely.

**Then locate it.** Pulling `assets/www` out of the APK as-is and counting bytes on the startup path:

- JS required at startup: 441,581 bytes
- **Only needed by song identification: 381,344 bytes = 46.3%**

`vendor/afp-wasm.js` alone is **301 KB** (a base64-inlined wasm fingerprint engine); the page runs `atob` at top level and builds a Blob the moment it opens.

**The attribution mistake I made** (recorded so it is not repeated): the first attempt instrumented each script and measured `perf.js` at 313 ms, which nearly made it the culprit. Replacing `perf.js` with an empty stub moved that 300 ms **to `log.js`**; replacing another script moved it to `netease.js`. Conclusion: that 300 ms is not any single file's cost but a **one-off V8 initialisation cost paid per startup**, attributed to whichever script first does real work. Measuring individual files in isolation will always misattribute it.

**Cross-checking that size really is the bottleneck**: the same assets measured a cold DCL of 1169 ms versus 478 ms after one warm navigation in the same profile — a 691 ms gap that is exactly the cost of V8 building its code cache, which scales with byte count. So removing 301 KB is a hard win.

**The change**: the three `<script>` tags become `type="text/plain"` (the browser does not execute an unknown type, but the tags stay in the DOM so `sw.js`'s SHELL and the consistency checker can still extract the paths), and a new `ripple-afp-loader` injects them in their original order after `load`.

Three implementation details that must be remembered:

1. **The loader must come after those three tags** — it uses `querySelector` to find the placeholder tags and read their `src`; placed before them it finds nothing (the first version did exactly this, and identification was permanently unavailable).
2. **`async = false` is not optional** — a dynamically created `<script>` defaults to async and will execute out of order, while these three have a strict dependency chain (wasm → afp → recognize).
3. **`defer` is not a substitute** — `defer` still finishes **before** `DOMContentLoaded`, and `app.js`'s `boot()` hangs off `DOMContentLoaded`, so using it would defer nothing.

**The most dangerous part**: `bindIdentify` is an immediately-invoked IIFE, and the old code did `const R = window.Recognize; if (!R || !R.available()) return;` at the moment of startup. With the engine loading late, `Recognize` is necessarily `undefined` at that point → the button would be **permanently hidden**, with no error, no log entry, and every other part of the page working normally. It is now split in two:

- **whether to show it** = `precheck()` (computed in place, no engine criterion, purely synchronous and free)
- **whether it works** = on click, wait for the engine and then ask `available()` (the capability criterion still has exactly one home)

**Measured result** (headless Chrome, same process, 8 alternating rounds, median):

| Metric | Before | After |
|---|---|---|
| DOMInteractive (scripts parsed) | 1060 ms | **873 ms (−187 ms)** |
| DOMContentLoaded | 1370 ms | **1225 ms (−145 ms)** |
| JS heap on first screen | 20020 KB | **18848 KB (−1.1 MB)** |

**Stated plainly**: FCP did not improve (1036 ms → 1056 ms). Removing the CSS entirely drops FCP from 1056 ms to 340 ms, which shows this machine's first-screen bottleneck is rendering (llvmpipe software rasterisation plus the glass effects), not JS. This optimisation therefore targets **script parsing and memory**, and on a real device the gain should show up in the "black screen" stage rather than at the first-frame instant; the exact number needs real-device confirmation and is not inflated here.

### ② Two cases of "the guard itself was broken", fixed along the way

- `release-1.4.2.test.js`'s M-1 meta-test sliced the function body with a **blind window** `slice(mi, mi + 700)`. This release inserted `ensureEngine` ahead of it in the closure, so the window drifted onto another function and "deleting `setBusy(false)` still matches" — the meta-test silently stopped guarding while nobody noticed. It now cuts the body precisely at `};`, independent of how much code is inserted ahead of it.
- Four new Chinese strings did not make it into the English dictionary (so the English UI would silently fall back to Chinese); `i18n.test.js`'s automatic discovery caught it immediately and they have been added.

### ③ Tests and guards

JS tests 503 → **514** (11 added), **43 of them mutation-checked**. All 3 new guards in this release were verified in reverse: turning `type="text/plain"` back into a normal script, and making `bindIdentify` read `window.Recognize` at startup — both must go red, and both did. Rust unit tests unchanged at **38**.

---

## 1.5.0 — Twenty-fourth Version

- Comments can now **show replies**: tap "View N replies" to expand the thread in place, with paging
- Comments can now **reply to a specific comment**: the bottom input switches into reply mode and the reply is attached to that thread
- The song-detail summary area now uses a **skeleton screen**: a visible placeholder while loading instead of a blank block
- Lyrics **clear up as soon as you scroll**: touching the lyric area removes the blur, and it fades back about 0.9 s after you let go
- Adjusting "glass strength / animation speed / list density / lyric font size / lyric offset" in Settings now expands an **accordion preview** below it (slides out from underneath), which closes when you tap elsewhere
- The accordion was revised after real-device feedback: toggling a switch no longer collapses it, the animation-speed demo is now a looping square whose speed changes live, the glass preview fills the row with no rounded corners, and the lyric-size preview is centred again
- **The equalizer now works on online songs**: it probes the real response headers to see whether the audio source allows cross-origin reads, wires it into WebAudio when it does, and falls back to a direct connection when it does not
- Fixed a **template-string lexer bug** in `scripts/strip-comments.js`: a template nested inside a template ended the string early, so every later comment silently survived stripping (which surfaced as a false failure in an unrelated test)
- **Fixed all 16 findings of the Hy4 Flash code review** (3 high / 7 medium / 6 low). Three of them were the "the guard itself is not guarding" kind, caught **before release**: the reply-bar nickname being translated as UI copy with the UI in English (the 5th recurrence of the hand-written i18n list — now fixed at the root with "declare the source when writing" plus a meta-test), two assertions that structurally could never go red (a regex with one escape too many / deleting the server-side validation left everything green), and the stripper silently keeping comments after a template containing a quoted backtick
- Unified the 140-character cap to **code points** across all four targets (Android used to cap at the 70th emoji), and fixed the desktop's custom page size silently falling back to 20, replies for the old song landing in the new panel after a track change, and the normalize panel falsely reporting "active"
- Fixed the **reply bar's Cancel button doing nothing**: the click delegation lives on `#cmtBody`, but the button sits in its **sibling** `#cmtReplyBar`, so that `closest()` was dead code
- Fixed the **accordion stuttering when collapsing**: `.acc-slot` now uses `contain:layout paint` to isolate reflow, `will-change` is only set during the transition, and the structure is **kept** after collapsing (it used to `innerHTML=''` the moment the transition ended, so the compositor dropped its layer texture — a visible "click")
- Fixed the **coloured bar left behind after an accordion collapses** (all five previews, not just the glass one): the previous "keep the structure after collapsing" change relied only on `grid-template-rows:0fr` + `overflow:hidden` clipping, but content already promoted to a composited layer (the blurred glow / backdrop-filter / the running box animation) does not release its texture the moment it is clipped — measured: the ghost was still there 3 s after collapsing. It now uses `visibility:hidden` **after** the transition finishes, which removes the ghost without bringing back the "stutter on collapse"
- Fixed the **extra blank space under an accordion after collapsing, plus the stutter at the very end** (one root cause): in `grid-template-rows:0fr` the **minimum size of a `0fr` track is `min-content`**, and `.acc-demo` has vertical padding of its own (glass 6+4, lyrics 4+2, others 6, density 2) — padding is not constrained by `min-height:0` (that only squeezes the content box, not the padding of a border-box). So the collapsed height stuck at the padding level — measured **10 / 6 / 2 / 6 / 6 px** across the five previews. That leftover also made the height transition hit its floor at t≈180ms and then **freeze for 390ms** (22 identical frames) until `visibility:hidden` hard-cut it — which is exactly the "stutters then snaps back". Now `minmax(0,0fr)` ↔ `minmax(0,1fr)` (both ends must use the same track function, otherwise nothing interpolates and it jumps in one frame); measured: all five now collapse to exactly 0, and the collapse curve is monotonic with no plateau
- Added 64 regression tests (503 total), **41 of them mutation-checked** (reverting to the old code must go red); the 6 accordion, 7 liquid-glass, 9 review and 4 third-round mutations were each verified (including 2 real-browser geometry assertions)

---

## 1.5.0 details (technical record)

> **Three of this release's six requirements overturned conclusions written into the repository**,
> so the focus here is not "what was built" but "**how it was proven to hold now**" — otherwise the
> next round will change it back to match the old comments.
>
> **Sources**: the six features were built to the user's requirements; the code-quality work comes
> from **Hy4 Flash**'s 1.5.0 code review
> (`docs/code_review_record/en/Code_review_1.5.0.md`, 16 findings: 3 high / 7 medium / 6 low).
> All 16 were **fixed before release**, each with a regression guard and a mutation check — see
> "8. Fixing the 16 review findings" at the end of this document.

### 1. The equalizer now works on online songs (overturning an old constraint)

`player.js` used to say:

> Online streams go through elA directly (the audio CDN sends no CORS headers, so wiring it into the
> graph is judged tainted and goes silent), so adjusting the EQ while an online song plays is
> inaudible — this is not a bug, it is a platform limit.

That was true when written, but the code treated it as a **permanent constraint**. Measured on
2026-12-06:

| Sample | CDN host | `Access-Control-Allow-Origin` |
|---|---|---|
| id=33894312 | m10.music.126.net | `*` |
| id=1330348068 | m801.music.126.net | `*` |
| id=569213220 | m801.music.126.net | `*` |
| 30-song bulk | 6 different CDN nodes | **30/30 all `*`** |

Requests with `Range: bytes=0-1023` return `206 Partial Content` and still carry `ACAO: *`. Wired
into `createMediaElementSource` with `crossOrigin='anonymous'` in real Chrome the result was
`RMS=0.1147 / peak=0.338 / duration=267.25s / readyState=4 / ctxState=running` — **it makes sound and
there is real signal in the graph**.

**But the criterion must not become "NetEase is fine".** If the upstream ever stops sending ACAO,
the whole song goes silent: not an error, just a moving progress bar with no sound. So it is a
**probe plus rollback**:

```
_probeCors(src)     one Range: bytes=0-1 request, only looks for the ACAO header
                    -> the result is cached per CDN host
tryOnlineGraph()    probe passes -> _upgradeElAForGraph() (reload with CORS enabled)
                    -> failure
_rollbackElA()      drop crossOrigin, reload, restore the playback position
                    (better no effect than no sound)
```

Three places that must be right, each of which alone produces "the song plays but there is no sound":

1. **`crossOrigin` is only read when loading starts.** Adding it after `src` is set does not
   renegotiate, so `createMediaElementSource` gets a tainted, silent output. In `load()`,
   `_applyOnlineCrossOrigin()` must run **before** `el.src = track.src`.
2. **Once `createMediaElementSource` succeeds the element's output is taken over**; without a
   destination it is permanently silent. So build the graph by connecting the chain to the
   destination first, then take over the input, and on failure connect the already-taken-over node
   straight to the destination to keep sound alive.
3. **Switching tracks must clear the probe result.** The result belongs to the previous song;
   without clearing, the new song reports "equalizer active" while the user hears no change.

The panel copy was also changed from "definitely does not work on online streams" to speaking from
the actual probe result — otherwise the user hears an effect while the UI says there is none, which
is worse than saying nothing.

### 2. Viewing replies / replying to comments (the endpoint was found by probing)

Each top-level comment carries `showFloorComment.replyCount` but **not the reply bodies**
(`showFloorComment.comments` is always `null`), so replies need a second request. The path is
unusual — tried one by one, only the first works:

| Upstream path | Result |
|---|---|
| `resource/comment/floor/get` | **code 200, "success", 12 items** |
| `v1/resource/comment/floor/get` | 404 |
| `v1/resource/comments/<tid>/comments` | 404 |
| `v1/resource/comments/hug/list` | 404 |
| `v1/resource/comment/floor` | 404 |
| `v1/comment/floor` | 404 |

**Note the missing `v1/` prefix** — every other command has one. This is deliberate and documented,
because the consistency checker compares "command name -> upstream path" across three platforms and
this is the kind of thing a later contributor would "unify" into a tidier-looking path that 404s.

The response has `data.comments` for the replies, `data.hasMore` (a boolean, more reliable than the
estimated total on the main endpoint) and `data.time` as the next-page cursor.

Replying goes through `v1/resource/comments/reply` (logged out returns 301, proving the path
exists). It **must not degrade into `comment_add`** — that posts a new top-level comment instead of
attaching to the thread.

Two front-end guards that are easy to miss:

- After the replies arrive, re-check "is this still the same song, is this node still attached" —
  the same class of error as L-17 on main comments (a stale request polluting a new panel).
- The reply target must be **reset when the panel opens**. Otherwise a reply target from the
  previous song survives a track change and the reply lands in the wrong thread — another case of
  cross-song pollution.

### 3. Song detail skeleton screen

Previously `<div class="td-sec" hidden>`: a **blank area** between opening the panel and the response
arriving. That was deliberate back in 1.4.1 (to avoid a flash of skeleton) but the album and artist
requests each take hundreds of milliseconds, and blank looks far worse than a brief flash — users
assume the panel is simply empty.

Now it is a visible skeleton (`data-sk` marker plus three `.sk-line` shimmer bars). The key
invariant: **`data-sk` must be removed when real content is written.** Otherwise "still loading"
stays true forever, and any style gating on it would permanently cover the body text.

### 4. Lyrics clear up on scroll

Lyric blur is designed for singing along: the current line is sharp and distant ones blur, pulling
the eye to the current line. But when the user is **actively browsing** it becomes an obstacle — the
line they want may sit in the blurred zone.

While scrolling, `.lyr-focus` is added to the container and a single `filter:none !important` clears
every line; it is removed **900 ms** after release. Why the delay: removing it immediately means the
line the user just scrolled to goes blurry the moment they lift their finger — exactly what they were
avoiding. 900 ms is deliberately offset from the 1000 ms "restore auto-follow" timer so the two do
not race.

A class rather than per-line `data-lbd` edits: per-line editing means writing dozens of attributes
and restoring them all afterwards, and any single failure leaves a dirty "half sharp, half blurred"
state; a class toggles once and wins on specificity naturally.

### 5. Settings accordion preview

Covers glass strength / animation speed / list density / lyric font size / lyric offset. All five
affect the real interface, which the user cannot see from the settings page — so a sample must be
built in place.

Three constraints:

- Only one opens at a time. Five open at once would hang five previews off the settings page and
  jump the scroll position, and "tap elsewhere to close" becomes ambiguous with several open.
- Preview elements must **not** carry `data-set`, or the settings binding treats them as real
  controls and editing the preview changes the setting.
- The preview always reads `S()` and **never keeps its own state**. A local copy inevitably drifts
  and the user sees "the preview looks like this, reality does not".

"Tap elsewhere to close" uses `pointerdown` in the capture phase: `click` waits for release (the
user is already operating elsewhere while the preview still hangs), and the capture phase
sidesteps `stopPropagation` on the target.

### 6. Fixing the template-string lexer bug in `strip-comments.js` (a bug in the tooling itself)

This was not one of the requirements; it was **caught by the tests while building them**.

After the "show replies" button was added, the `undeclared-calls` test suddenly reported
"`renderNPOpt` has appeared again in app.js" — about 500 lines away from anything changed this
round.

The root cause is in the template-string lexer of `scripts/strip-comments.js`:

```js
// old implementation: a depth counter only
if (ch === '$' && next === '{') depth++;
else if (ch === '}' && depth > 0) depth--;
else if (ch === '`' && depth === 0) break;   // <-- wrong
```

With a template **nested inside a template**:

```
`...${cond ? `<button>${x}</button>` : ''}...`
```

The inner `${x}` raises depth to 2 and `}` brings it back to 1; the inner **closing** backtick
appears at depth 1 (correctly not treated as an end); but the following `}` drops depth to 0, so
everything before the outer backtick is treated as still inside the string — whenever the inner
template contains fewer literal `}` than the `${` it opened, the count reaches zero early and the
inner closing backtick is mistaken for the outer end, truncating the string there.

Consequence: **every later comment stops being stripped**, silently. Measured, the leftover comment
blocks went from 0 to 372 and the strip ratio fell from 39% to 29%.

The fix maintains a **mode stack** (`tpl` / `expr`); a backtick only closes the current level when
the top of the stack is `tpl`. After the fix the ratio returned to 39% (proving a large block really
had been surviving) and `undeclared-calls` went green again.

Worth listing separately because it shows that **a bug in a test tool can masquerade as a bug in the
code under test**, and it appears far from its real cause.

### 7. A locally built deb exposed that the 1.4.6 icon workaround only did half the job

The 1.4.6 conclusion was: "the bundler writes `128x128@2x.png` into `256x256@2`
(illegal), so supply an extra 512 px png without `@2x` in its name and it lands in a
legal `512x512/`". The diagnosis was right, **but it only added a legal directory
without removing the illegal one**.

1.5.0 built a real deb from the actual configuration and unpacked it; the artefact
contained both:

```
usr/share/icons/hicolor/128x128/apps/ripple.png      128x128   ok
usr/share/icons/hicolor/256x256@2/apps/ripple.png    256x256   ILLEGAL directory name
usr/share/icons/hicolor/32x32/apps/ripple.png         32x32    ok
usr/share/icons/hicolor/512x512/apps/ripple.png      512x512   ok
```

So "hi-dpi screens have an icon" was achieved, but **the illegal directory sat in the
package the whole time**. `gtk-update-icon-cache` does not recognise `@2` as a size
name and skips it (sometimes with a warning).

Fix: drop `icons/128x128@2x.png` from `bundle.icon`. Measured after removal:

```
usr/share/icons/hicolor/128x128/apps/ripple.png    128x128  ok
usr/share/icons/hicolor/32x32/apps/ripple.png       32x32   ok
usr/share/icons/hicolor/512x512/apps/ripple.png    512x512  ok
```

All three directories are legal and each one's **actual pixel size matches its
directory name** (verified by reading the IHDR of every PNG).

**The test was strengthened too**: the 1.4.6 assertion only required "at least one
legal directory of ≥256 px", so "keep the illegal one as well" also passed — half the
criterion was missing. It now asserts "**no @2 (non-@2x) directory may appear at
all**", mutation-checked by putting `@2x` back (3 red).

### 8. Two environment facts about building the deb locally

1. The local Rust was 1.75 while `Cargo.toml` requires `rust-version = "1.90"`, so
   even `cargo metadata` would not run. Upgrading to 1.100.1 fixed it.
2. **The project cannot be compiled from `/sdcard`**: that partition is `noexec`, so a
   build script cannot be executed:

   ```
   error: failed to run custom build command for `quote v1.0.47`
   could not execute process `.../build_script_build` (never executed)
   Caused by: Permission denied (os error 13)
   ```

   Exactly the same trap this project already documented for Android builds
   (`/sdcard` must be copied to ext4 first). Copying to `/root/build/` works.

### 9. Fixing the 16 review findings (Hy4 Flash, all fixed before release)

Report: `docs/code_review_record/en/Code_review_1.5.0.md`. 16 findings (3 high / 7 medium / 6 low).
What follows is **what changed for each one and how it was proven not to be yet another
"there is a test but it guards nothing"**.

#### H-1 The nickname in the reply bar was translated as UI copy (i18n, 5th recurrence)

`#cmtReplyBar` is a **sibling** of `#cmtBody`, so it is outside the pruned subtree; `SKIP_SEL` is a
hand-written list, and the new `<b id="cmtReplyUser">` was never registered — so with the UI in
English, a nickname 「深」 became "Dark".

The fix is **not** another selector in `SKIP_SEL` (that is exactly the pattern that recurred five
times). Instead the source is declared **at write time**: `setCmtReplyTarget()` now calls
`setMaybeRemoteText(who, user, !!_cmtReplyTo)`, which attaches/removes `data-i18n-skip` for us.
`i18n.js` also exposes its real predicate `inSkip()` as `_wouldTranslate()`, so tests can ask the
**889 real elements of index.html** "would you be translated?" instead of copying a selector string.

Guards in `tests/i18n-skip-sel.test.js`:
① a behavioural reproduction (write 「深」, read back 「深」; the bare control reads back "Dark",
proving the test really reaches the `characterData` path);
② a **meta-test** that collects every container written via a variable assignment (both spellings),
asks the real predicate, and requires each one to be registered in
`REMOTE_CONTAINERS` / `LOCAL_CONTAINERS`. Unregistered means red — the 6th recurrence gets caught
while the code is being written.

> The first version only scanned literal `$('#id')` targets. Mutation testing showed that
> reverting the fix to `if (who) who.textContent = ...` (the variable spelling) still passed —
> a guard that only works "when the next person happens to use a particular spelling" guards
> nothing. Scanning both spellings is what actually catches it.

#### H-2 The divider regression assertion could never go red

In `/\.acc-slot:not\(\\[hidden\\]\)/` the `\\[` means "a literal backslash followed by a
bracket", while the real CSS has a bare `[hidden]`, so `openRule.length` was always 0 and
`assert.equal(0, 0)` always passed.

Fix: drop the extra escaping. But fixing the regex alone is not enough — the **shape** of that
assertion ("expected match count is 0") invites the same mistake. The guard now extracts the current
regex literal, feeds it the old and the current CSS, and requires "old must match (>=1), current must
not (=0)". If someone double-escapes again it goes red immediately, because it tests *sensitivity to
the old spelling*, not a count.

Mutation: revert to double escaping -> red.

#### H-3 The new server commands had zero behavioural coverage

The `comment_floor` / `comment_reply` validation lived inside the `switch` cases, and the tests only
compared the upstream path. **Deleting all of it left 41 tests green.**

Fix: extract `validateCommentFloor()` / `validateCommentReply()` as pure functions and export them,
so tests can feed illegal input like a SDK call. `codePointLength()` was extracted too (shared with
M-1).

Guards: every branch is asserted to throw an error carrying `badRequest: true` (a plain `Error`
would surface as 502 instead of 400), plus a meta-test that each of the six source anchors still
exists. Mutation: delete any single validation -> 2 red.

#### M-1 The 140-character cap differed across four targets (Android capped at 70 emoji)

Three conventions across four targets: Java `length()` (UTF-16, emoji counts 2), Rust
`chars().count()` (code points), JS `.length` (UTF-16). Unified on **code points**: both Java sites
now use `codePointCount(0, x.length())`, both JS sites (`addComment` and `replyComment`) use
`Array.from(text).length`, Rust stays as is.

> The first version of this test went red — because `addComment` in `app/js/netease.js` also used
> `.length`. I had only fixed `replyComment`; the test found the **other same-shaped path in the
> same file**. The criterion therefore became "no UTF-16 140-check anywhere in the file" rather than
> "this one line exists in this one function".

#### M-2 The desktop `comment_floor` limit silently fell back to 20

The front end serialises `limit` as the string `"5"`, while Rust used `i("limit", 20)` ->
`Value::as_i64()` returns `None` for a JSON string -> silently falls back to 20. Now it takes
`s("limit")` and parses, while numeric input stays supported.

#### M-3 "View more replies" had no track-change guard

The same feature has two paths; `toggleCmtFloor()` has two guards and `moreCmtFloor()` had none — so
replies for the old song get `insertBefore`-ed into the new song's panel. Both guards are copied
(check `Player.track.id` and `isConnected`), and the test asserts they appear **before**
`insertBefore`.

#### M-4 `normalizeUsable` falsely reported "already active"

It only consulted `_canGraph()` (capability) while its comment claimed to share `eqUsable()`'s
predicate (current state). On the first play of an online song capability is true but the graph is
not built yet, so the panel said "active" when it was not. It now reads `_onlineGraphOK` for online
sources.

#### M-5 The stripper did not understand quoted strings inside `${}`

A backtick inside `${foo('`')}` was treated as the start of a nested template, the inner closing
backtick got swallowed, the stack never emptied, the template swallowed the rest of the file, and
every later comment silently stayed. All three guards **stayed green** (the output is still
parseable JS).

Fix: in `expr` mode, skip `'...'` / `"..."` wholesale (honouring backslash escapes) before testing
`` ` `` / `{` / `}`. Guarded by 3 samples (single quote, double quote, ternary with two strings).
Mutation: delete that skip -> red.

#### M-6 / M-7 / L-4 Documentation numbers drifted

The handbook's 1.5.0 row said 21 (actually 53), the zh/en measurement records were stuck at 20/26
(actually 57), and CHANGELOG's "6 accordion tests" was not recomputable. All aligned with reality,
and "6" now names the group it refers to.

#### L-1 / L-5 `time` and `limit` conventions

An invalid `time` now consistently **falls back to -1** (Android/Rust already did silently, the
server used to 400; raising it would break legacy tolerant callers). `limit` gained numeric and
1–100 range validation (any object used to be pasted straight into the upstream body).

#### L-2 The Liquid Glass filter list only ever grew

`bound` pushed on every `scan()`, removed elements were never reclaimed, and filters stayed in
`<defs>` forever. New `prune()` drops disconnected elements via `isConnected` —
`observer.unobserve` + remove the `<filter>` + `splice`. `scan()` now prunes before binding.
Mutation: drop the `prune()` call -> red.

#### L-3 The full suite failed intermittently

Three places waited a fixed `setTimeout(4500)` and then asserted directly; under concurrency Chrome
starved and `rail` read `(unset)`. Replaced with `waitReady()` polling (`readyState === 'complete'`
+ `data-rail` set + `.rail` width > 0), 20 s timeout. Waiting longer is not a fix — slower machines
just need more of it; the predicate had to change.

#### L-6 The new Rust commands had no unit tests

Covered by M-2's source-level guard (string limit must go through `s()` then parse), plus a pin on
the Rust test count staying >= 38 across all five source files (not just `netease.rs` — the first
version of this assertion did exactly that and went red on the spot).

#### The nine mutations run this round (all injected as the real old code)

| Mutation | Expected | Actual |
|---|---|---|
| H-1 fix reverted to bare `who.textContent = ...` (variable spelling) | red | red (after widening the scan) |
| H-2 regex back to double-escaped `\\[hidden\\]` | red | 1 red |
| H-3 delete the parentCommentId validation | red | 2 red |
| M-2 `limit` back to `i("limit", 20)` | red | 3 red |
| M-3 delete both `moreCmtFloor` guards | red | 1 red |
| M-4 `normalizeUsable` back to bare `_canGraph` | red | 1 red |
| M-5 delete the quoted-string skip in `expr` | red | 1 red |
| L-2 drop `prune()` from `scan()` | red | 1 red |
| Move the detail block back under the 1.4.6 summary (reproduce the ordering bug) | red | 1 red |

#### Third round of real-device feedback (reported by the user on 2026-12-06)

**① The reply bar's Cancel button did nothing**

Not a broken button — **the event delegation was attached to the wrong node**. The comment
area's click delegation lives on `#cmtBody` (the list is redrawn wholesale, so delegation is the
only option); but the Cancel button lives in `#cmtReplyBar`, which is a **sibling** of `#cmtBody`
(`index.html:862` is the empty `<div id="cmtBody">`, `:870` is the bar). The event bubbles
`#cmtReplyBar -> .cmt-wrap -> ...` and never reaches `#cmtBody`, so that
`closest('#cmtReplyCancel')` branch never ran — dead code.

Fix: the button is static (present in index.html, not redrawn with the list), so it gets its own
click listener guarded by `_bound`; the dead branch inside the `#cmtBody` delegation is deleted
(leaving it would suggest the case is already handled).

Guards: ① `#cmtReplyCancel` must have its own `addEventListener('click')`;
② `bindCmtFloor()`'s delegation must **not** contain `closest('#cmtReplyCancel')` any more.
Mutation: delete the standalone binding -> red.

**② The accordion stuttered when collapsing**

Not the transition being slow, but extra work on every frame plus a spike at the end:

1. `grid-template-rows` going from `1fr` to `0fr` re-runs layout every frame;
2. the preview holds 5 `backdrop-filter`s (the glass card) plus a blurred glow, and every height
   change shifts the sampling area behind them, so they all get re-evaluated;
3. **the worst part**: `accDispose()` fired the moment the transition ended (cancel the animation
   + `innerHTML=''`). The browser had just computed the sampling regions for those filters, and the
   node was then deleted wholesale -> the compositor drops the layer texture and has to rebuild the
   parent next frame — visually a "click".

Three countermeasures (no visual loss):

- `.acc-slot{contain:layout paint}` — tells the browser this subtree is independent, so a height
  change does not bubble into a full re-layout of the card (the most effective one);
- `will-change:grid-template-rows` is enabled **only during the transition** via an `.acc-busy`
  class, removed when it ends. Leaving it on would reserve a compositing layer for a 0-height
  element forever, which costs more;
- **the structure is no longer cleared when collapsing.** Clearing was a false requirement: with
  `grid-template-rows` already at `0fr` and the parent `overflow:hidden` + `contain:paint`, nothing
  inside is visible and the browser will not paint it. Keeping it has three benefits: ① no DOM
  mutation at the end of the transition; ② no rebuild the next time it expands; ③ transient inner
  state (where the box animation is) survives. The cost is 5 hidden divs per opened accordion.

Related change: `accRender` gained a "reuse if the structure already exists" branch — since
collapsing keeps the structure, rebuilding on the next expand would waste a layout and restart the
box animation. Reuse runs `accUpdate()` to refresh values (the user may have moved a slider while
it was collapsed).

Guards: ① `.acc-slot` must have `contain:layout paint`; ② `will-change` must not be permanent,
only on `.acc-slot.acc-busy`; ③ both `accExpand`/`accCollapse` must add and remove `acc-busy`;
④ `accCollapse` must no longer contain a synchronous `innerHTML=''` or call `accDispose`.
Mutation: drop `contain` -> red.

> I tripped over my own comment while writing these assertions: `accCollapse`'s doc comment
> literally says "it used to call accDispose (cancel the animation + innerHTML='')" to explain why
> it changed, and the assertion scanned the function body directly — so it matched the text
> **inside the comment** and reported a false failure. The fix is to strip comments before
> asserting. "A comment explains the change, the guard forgets to strip comments" has now happened
> more than once in this repository.

#### A repository-documentation structure bug fixed along the way

The user pointed out that `## 1.5.0 details` sat **below** `## 1.4.6 — Twenty-third Version`,
reading as if 1.5.0's technical record belonged under 1.4.6. Checking history showed a long-standing
misordering (1.4.5 was worse: its whole summary was gone, merged into the tail of 1.4.4).

The Release body was never affected — the generator only takes what comes **before the first
`---`** — so only the human-readable half of the repository was wrong. In other words, "the
generator is green" could never have covered this shape. Both languages were reordered, and two
structural guards added:
① "a summary block and its own detail block must be adjacent, with no other `## ` between them";
② "every `## <ver> — alias` heading must be followed by at least one list item".
Mutation: move the detail block back -> red.

---

**JS tests 439 -> 503** (+64; 58 in the new `tests/release-1.5.0.test.js`, the other 10 in
`tests/i18n-skip-sel.test.js` and 2 in `tests/release-notes.test.js`), Rust unit tests stay at
38. Three were mutation-checked:

| Mutation | Expected | Actual |
|---|---|---|
| Probe hard-coded to `done(true)` (always passes) | red | stayed green at first -> red only after strengthening |
| Move the `crossOrigin` call to after `src` is set | red | 3 red |
| Delete `filter:none` from `.lyr-focus` | red | 3 red |

The first is the most valuable finding of the round: the original assertion only checked "is the
ACAO header read", while the mutant **still reads it and merely does not use the result**, so the
test stayed green. Only after strengthening it to "the argument to `done()` must come from that
header" does it catch the mutation.

---

## 1.4.6 — Twenty-third Version

- Fixed a desktop layout bug that **only shows up through specific entry points**: after the window is dragged narrower the rail does not collapse and the heading runs into the cover art (three trigger paths reproduced; the earlier check tested cold start only and wrongly concluded "cannot reproduce")
- The rail now **follows the window width**, while still honouring "if the user picked a side, do not take it back"
- In narrow windows the hero text container now yields space to the cover art, as a second line of defence (no overlap even while the rail stays expanded)
- Added a **single fallback for cover images that fail to load**: a capture-phase listener + one retry + a gradient degrade, instead of per-call-site `onerror`
- Added a **network media self-check**: it only warns "check your proxy" after 6 covers have failed, once per session; a single failure stays silent (a false alarm is worse than silence)
- Fixed 5 deb packaging metadata defects: empty `Categories`, the invalid `256x256@2` icon directory, `Description (none)`, missing `Homepage`/`Section`, and no `postinst`
- Added 17 regression tests (439 total), 3 of them **real-browser geometry tests** — closing the "zero coverage of the desktop UI layer" hole

---

## 1.4.6 details (technical record)

> **Source**: the desktop field report from **Seed 2.1 Pro**
> (`docs/code_review_record/en/Field_review_1.4.5.md`) and its review reply v1.1
> (`docs/code_review_record/en/Field_review_reply_1.4.5.md`).
>
> This release did not start from the report — it started from **a judgement error**.
> The report raised 22 items; the maintainer reproduced 13, rejected 5, and judged the
> remaining "700×480 layout breaks" item to be an environment difference / not reproducible.
> The report's author disagreed and supplied both the root cause and three reproduction paths —
> and on measurement **he was right**.
>
> The lesson, recorded here: **"I cannot reproduce it on this one path" does not mean
> "the problem does not exist".** Concluding "not reproducible" from a single entry point is
> a flaw in the measurement method, not evidence that the code is fine.

### ① The rail's shape was decided once, at startup (P1, a real bug)

`initRail()` in 1.4.5 decided the rail shape once from `innerWidth` at startup and never
recomputed it afterwards, no matter how the window changed.

**Three trigger paths, all reproduced with Chromium this round (independent of the engine)**:

| Case | Rail shape | Heading right edge | Cover left edge | Overlap |
|---|---|---|---|---|
| 1180 cold start (baseline) | full 150px | 526 | 958 | no |
| **1180 dragged to 700** | full 138px | **502** | 486 | **yes** |
| **Narrowed after expanding once** | full 138px | **502** | 486 | **yes** |
| **700 cold start, saved state is full** | full 138px | **502** | 486 | **yes** |
| 700 cold start, nothing saved | mini 68px | 432 | 486 | no |

That last row is exactly what the maintainer tested first time round — it happened to be fine
because that path takes the `mini` branch. **Testing only that and concluding "not reproducible"
was the biggest judgement error here.**

The third row is subtler: `railSet(open, true)` persists the shape, so once a user expands the
rail on a wide window, **even a cold start at 700×480 will trust `saved` and skip the
`innerWidth >= 1180` guard**.

**The fix has two halves**:

- **Follow**: a `change` listener on `matchMedia('(min-width:1180px)')` → recompute the shape.
  Chosen over `ResizeObserver` because the threshold *is* a media query, so the two are
  semantically identical; `ResizeObserver` would fire on every pixel and run `railSet` dozens
  of times for nothing.
- **Respect**: a new `ripple.rail.manual` flag. It is written only when the fold button is
  clicked — the **auto-follow path never writes it**, otherwise merely dragging the window
  would count as "the user chose this" and auto-follow would be dead forever.

Eight paths were measured and all behave as intended (wide→narrow follows, narrow→wide
follows, a manual choice is never taken back, clearing the flag restores following).

### ② The hero heading running into the cover art (P1, fixed independently as a second line of defence)

The root cause is that two rules each mind their own business and neither knows what the
other occupies:

```
.hero h2   { max-width:20ch }                              ← limited by character count, not container
.hero-art  { position:absolute; right:-24px; width:200px } ← floats on the right
```

`20ch` at 28px is about 560px — which crosses into the cover art's 200px territory.

**Why fix this even after ①**: once the user has manually expanded the rail, the `manual` flag
is persisted and the rail staying `full` in a narrow window is **their choice**, not something
to take back. But the overlap has nothing to do with how wide the rail is — it is a geometry
problem between two elements inside the hero — so CSS must yield space as the fallback.

The fix adds `padding-right` to `.hero-txt` (150px below 1180, 120px below 899). Padding rather
than another `max-width` cut, because the kicker / paragraph / buttons all need to yield, and
limiting only `h2` would wreck the line breaks.

### ③ Cover-image fallback (defensive code, not claimed as a fixed bug)

`artHTML()` indeed has no `onerror` fallback. But **"100% of covers are broken" could not be
reproduced** — the report author's own follow-up shows it was WebKitGTK in their container
failing on an HTTP proxy with an empty-password userinfo: removing the proxy variables on the
same machine took covers from `0/28` to `28/28`.

So this is **not a bug fix, it is defence**: if load jitter ever does happen elsewhere, the user
sees a gradient instead of a broken-image glyph.

The implementation uses a **capture-phase global `error` listener** rather than inline
`<img onerror>` attributes, for two reasons:
- six call sites would each need their own copy, and the seventh would inevitably be missed
  (1.4.4's M-4 already proved that "a list maintained by hand" misses items as a matter of
  time, not probability);
- inline attributes also require the handler to hang off `window`, opening a hole in the
  injection surface.

Retries are **exactly once, after 800ms, with a cache-busting parameter**. Capping at one is
deliberate: a cover that is genuinely 404 will be 404 however many times you retry, and retrying
more would only saturate the network and drag out the failure.

On failure the container gets `.art-fail` and the `<img>` is **removed** — leaving it in place
means letting the browser draw its own broken-image glyph into the UI; CSS supplies a gradient
derived from `--accent` instead.

### ④ Network media self-check (the report's most valuable suggestion, with a different implementation)

The report suggested "load a probe image at startup and, on failure, tell the user to check the
proxy". The direction is right, **but running it unconditionally produces false alarms** — a
single CDN hiccup would trigger "your proxy is broken", and **a false alarm is worse than
silence**: users stop trusting any message.

So it was changed to count **real cover failures** instead:

- the warning fires only after `COVER_FAIL_ALERT = 6` distinct covers have failed;
- at most once per session (deduplicated via `sessionStorage`);
- empty `src` values do not count (local tracks and idle playback legitimately have no cover).

Measured in three bands:

| Scenario | Failures | Warning |
|---|---|---|
| Normal network | 0 | no |
| Minor jitter | 3 | **no** (below threshold) |
| Broken proxy | 7 | yes (exactly once) |
| Keeps failing to 14 | 14 | **not repeated** |

The copy deliberately avoids blaming the user ("your proxy is broken" is an insulting
assumption — they may have no idea they are behind one) and only offers an actionable next step.

### ⑤ deb packaging metadata (P1, pure oversight, unrelated to the environment)

Unpacking the v1.4.5 deb and checking item by item:

| Check | Actual | Fix |
|---|---|---|
| `Categories` | empty → lands in "Uncategorised" | `bundle.category = "Music"` |
| Icon directory | `hicolor/256x256@2/` (`@2` is not a legal size name) | use `128x128@2x.png` |
| `Description` | `(none)` | supply `longDescription` |
| `Homepage` / `Section` | missing (`lintian` errors) | add `homepage` / `deb.section = "sound"` |
| `postinst` | absent → icons not refreshed after install | add `deb-postinst.sh` |

The value of `category` cannot be guessed: `Music` is a `AppCategory` enum value in
tauri-utils, and writing `Audio` or `audio` **raises no error but also produces no
`Categories`** — precisely the kind of silent no-op that bites hardest, so the test asserts the
value explicitly.

Both cache-refresh commands in `postinst` are guarded with `command -v` and backed by `|| true`:
a minimal environment may not have `desktop-file-utils`, which is not an error; and more
importantly the script **must not exit non-zero** — that would leave dpkg marking the package
half-configured, far worse than "icons not refreshed".

### ⑥ Closing the desktop UI test-coverage hole (P2, raised by the report's author)

All 422 existing cases lived on the protocol / lyric / i18n / server side, and every
desktop-related hit under `tests/` was a **source-string assertion** — none touched window size
or layout geometry. That is why problems like ① and ② could only be found by installing the
package by hand.

New `tests/desktop-ui-700.test.js`: real Chrome + real `index.html` + real `server.js`, resizing
the viewport over CDP and measuring whether the heading and cover rectangles **intersect**.

Why geometry rather than source assertions: a source assertion can catch "someone deleted this
line", but not "the CSS was written and did not take effect because of specificity or
breakpoints". Geometry measures what the user actually sees.

**A trap in the test itself was hit here too**: the first version only asserted "no overlap", and
a mutation deleting both `.hero-txt{padding-right}` rules still passed green — because the rail
following had already widened the hero enough to dodge it by layout alone. In other words that
assertion was being satisfied incidentally by ①, **without actually testing ②'s defence**. Only
after adding an explicit assertion ("the text container must reserve ≥100px") did the mutation
genuinely turn red.

### ⑦ Methodology: three measurement errors this round

What most deserves recording in this release is not what changed, but **three wrong judgements**:

1. **Treating "not loaded" as "failed"**: the first rough pass concluded "10 of 32 covers
   failed", which appeared to support the report's "100% broken". Strict re-measurement showed
   7 of those 10 were `loading="lazy"` and still pending, and 3 had an empty `src` — the real
   failure count was **0** (29/29 loaded).
2. **Treating "one path" as "all paths"**: testing only a 700×480 cold start and concluding
   "not reproducible", missing the drag and the saved-state paths entirely.
3. **Treating "measured too early" as "a product defect"**: the first run of the UI test
   reported "68px in full shape", when in fact `getBoundingClientRect` had been read before the
   style recalc completed.

All three are the same error: **concluding without a control**. So every guard added in this
release was mutation-tested (revert the fix, it must turn red) rather than "looks green, ship it".

---



- Fixed a blocker that **survived five releases**: every online feature in browser / PWA mode is dead (search, playlists, the daily recommendation, comments and song identification all return 401). Root cause: one response header colliding with the token-issuing gate
- Fixed three calls to functions that **do not exist anywhere in the repository**: flipping a karaoke switch in Settings throws and aborts the rest of the branch, leaving the lyric permanently half-filled
- Fixed the i18n pruning list failing in **both directions**: 7 containers holding remote data were missing from it (a song named 深 got translated to "Dark"), while 3 containers holding our own UI copy were pruned whole (the search page stayed Chinese in the English UI)
- Fixed the comment stripper's **three fake guards**: two of the three added in 1.4.3 could not possibly fail by construction — a mutation that left 233 block comments in the output still exited 0
- Added 28 regression tests (422 total), 9 of them meta-tests; added two new testing categories — **real browser** and **scope-aware static scan** — to close the "the test's abstraction sits one level above the bug" hole
- The fourth release in a row doing the same thing: **fixing whether the defences actually defend**, not adding features

---

## 1.4.5 details (technical record)

> **Source**: the 1.4.4 code review from **MiniMax M4**
> (`docs/code_review_record/en/Code_review_1.4.4.md`, 28 items: 1 blocker / 5 high / 12 medium / 10 low).
>
> The shape of this round's problems differs from previous ones — it is **not "was the feature
> written or not", but "are the defences actually defending"**. So that is where the fixes focus:
> every one comes with a meta-test that must fail if the fix is reverted.

### ① B-1: every online feature in browser / PWA mode is dead (five releases)

`server.js` sends `Referrer-Policy: no-referrer` on **all** static assets, while the gate that
issues `/ripple-token.js` requires "Origin or Referer must resolve to this host". The two
**collide**:

- a same-origin `<script src="/ripple-token.js">` has `Sec-Fetch-Mode: no-cors` — the browser
  **does not add an Origin header** for it (Origin is only sent for CORS requests, POSTs, etc.);
- Referer has been erased by `no-referrer`;
- so both branches of `sameOriginRef` fail → 403 → `window.RIPPLE_TOKEN` is forever undefined →
  every `/ncm/*` request returns 401.

What the user sees: in browser / PWA mode (listed as one of the four targets on the README front
page) search, playlists, the daily recommendation, comments and song identification are **all
unavailable**, while the UI says "the token is bound to the source IP and expires — just refresh
the page" — **refreshing a hundred times does not help**. Android and desktop go through the native
bridge, so the hole lived for five releases.

**Measured in real headless Chrome (single-variable method, nothing else touched)**:

| `Referrer-Policy` | `typeof window.RIPPLE_TOKEN` | `/ncm/hot_search` |
|---|---|---|
| `no-referrer` (before) | `undefined` | **401** |
| `strict-origin-when-cross-origin` (now) | `string` | **200** |

Why this value and not another: same-origin requests carry the full Referer (needed to issue the
token), cross-origin requests carry **only the origin** (the original intent — "our URLs need not
leak their query strings to external sites" — is fully preserved), and HTTPS→HTTP downgrades send
none. Only the "same origin" notch was loosened.

**Why none of the 394 tests caught it**: every assertion on the token path was built on "the test
constructs the request headers itself" — `server-http.test.js` uses a hand-written Node
`http.request`, and **Node does not implement referrer policy**; the H-11 case only asserted that
the header **exists**, never whether its value breaks subsequent requests. Both were individually
correct; neither combined them.

`tests/real-browser-token.test.js` (3 cases) now loads the **real index.html** in a **real headless
Chrome** and asserts `RIPPLE_TOKEN` is a string that passes `/ncm` auth. Case 3 is a meta-test: flip
the header back to `no-referrer` and it must actually go red — proving the guard is not
permanently green.

### ② H-2: three calls to functions that do not exist

| Location | Original | Reality |
|---|---|---|
| `app.js:7685` | `renderNPOpt();` | renamed to `renderOptSheet` in 1.3.3; this call was missed |
| `app.js:9954` | `closeUpdateSheet && closeUpdateSheet();` | that name **never existed** |
| `app.js:10137` | `closeModal && closeModal();` | same |

The last two are especially deceptive: `xxx && xxx()` is the usual idiom for an optional callback,
but that idiom **requires xxx to be declared** (value `undefined`). An undeclared identifier throws
`ReferenceError` on evaluation — it is not a "safe skip", it always blows up.

The first one is worse: it throws **before** `syncLyric(true)` and `syncSbOverlay()`, so

- the lyric stays half-filled (text is `transparent` over a gradient background — it looks truncated);
- the status-bar overlay freezes half-filled too, until the next line or the next track overwrites it.

The trigger is flipping "karaoke fill" / "mark sung lines" / "fill colour" in Settings — ordinary
switches a normal user touches. (Reproducing by extracting and running that branch body yields
`ReferenceError: renderNPOpt is not defined`, with the `syncLyric` / `syncSbOverlay` counters stuck
at 0.)

`tests/undeclared-calls.test.js` (3 cases) uses an **acorn scope-aware static scan**: collect every
declaration (functions / variables / classes / parameters / catch bindings / destructuring) and
every bare-identifier call, and require the difference to contain only built-in JS globals (the
allow-list is explicit, so a typo like `setTimout` fails immediately). Case 3 is a meta-test: inject
a fake call into `app.js` and the scanner must report it.

### ③ H-3 / H-4: the i18n pruning list fails in both directions (fourth recurrence)

`SKIP_SEL` was wrong in **two opposite ways at once**:

**H-3 missing**: 7 containers that hold remote data were absent — a song named 深 became `Dark`, a
nickname 下载 became `Downloads`, an artist 无损 became `Lossless`, a group name 全部 became `All`.
This is not "a rare word collision": `en.js` has about 129 entries that are 1–3 characters, so
**every short song title will be translated**.

**H-4 over-pruned**: `#plTracks` / `#searchBody` / `#cmtBody` were in the list whole — so the English
copy added in 1.4.2 **never took effect at runtime**, and in the English UI the search page stayed
Chinese ("搜索你想听的歌", "没有找到", "还没有评论"), as did "正在读取曲目…" and "空歌单" on the
playlist page.

**The fix is deliberately asymmetric**:

- H-3 does not take the "add 7 ids to the list" route — the 1.4.1 review already concluded that a
  hand-maintained list is not sustainable. It now **declares at write time**:
  `setMaybeRemoteText(el, text, true)` sets `data-i18n-skip` on the element.
- H-4 **cannot** remove those three containers from the list (they are full of remote data; removing
  them would immediately translate search-result song titles into `Dark` — H-3 recurring in the most
  visible place). The right direction is to translate the UI copy **inside** the pruned container
  explicitly with `TT()`.

`#libCount` is a mixed container (the group name is remote, the counter " 首" is UI copy), so it was
split into two child elements that each declare their own origin.

`tests/i18n-skip-sel.test.js` (6 cases) adds source-level assertions plus **jsdom behavioural**
checks (running the real `i18n.js` + real `en.js`, verifying both directions), and one more case
asserting `TT()` does not corrupt copy in the Chinese UI.

### ④ H-5: two of the stripper's three guards cannot fail by construction

The 1.4.3 build-time comment stripper gained three guards. The review proved by mutation that they
share their judgement source with the implementation under test:

| Guard | Original check | Why always green | Mutation result |
|---|---|---|---|
| CSS | `ref = stripCss(text)`, compare brace counts | same function, same input, same mode → `stripped === ref` always true | swallow one `}`, CSS already broken, **exit 0** |
| HTML | `inner()` pushes `m[1]` | `m[1]` is the **tag name**, `m[2]` is the content — not one byte compared | empty the inline `<script>`, **exit 0** |
| JS | `sameLiterals` via `literalsOf` → `tokenize()` | `tokenize()` is exactly what was mutated, so both sides treat comments as literals | 233 + 118 comments left in the output, **exit 0** |

The JS one is the scary one: parseability passes (the output is still valid JS), idempotence passes
(a second pass changes nothing), all three green. And the 1.4.3 CHANGELOG's ⑤ section says verbatim
"a self-check that uses a different standard from the implementation under test is worse than no
self-check" — this is the same standard twice, so the self-check is **permanently green**.

The fix replaces each with a judgement **independent of the implementation under test**:

- CSS: the reference becomes "the original with block comments removed character by character"
  (an independent sweep), plus a **brace balance** check;
- HTML: `inner()` pushes `m[2]`, and the reference becomes "the original with HTML comments
  stripped" (which immediately exposed a real bug: a comment in `index.html` mentions
  `<script src=…>`, and the regex cut a 96-character fake block out of it);
- JS: add a judgement that **never goes through `tokenize()`** — scan for a leading `/*` or `//`
  left in the output, blanking template strings first to avoid false positives (the same trap hit
  when i18n extraction was added in 1.4.2).

6 tests added, 3 of them meta-tests proving each guard **really does go red** under mutation.
(Before this, the CSS and HTML guards had **not a single meta-test** — replacing the CSS residual
check with `if (false && ...)` left all 27 cases green.)

### ⑤ Other fixes (by report id)

| Id | Problem | Fix |
|---|---|---|
| M-1 | Zero regression coverage on token validation: making `tokenValid` always true left 50 tests green | Added "same IP + wrong token must be 401" (only correct token / other IP / no token were covered) |
| M-2 | Non-object JSON silently became `{}`; `null` / arrays / malformed JSON produced contradictory codes | Malformed JSON and non-objects now return 400 with a reason (**behaviour change**: junk body on `logout` goes from "logs you out anyway" to 400) |
| M-3 | `duration` / `sessionId` inconsistent across the three targets: Java / Rust pinned it, `server.js` still loose | `duration` pinned to 6; `sessionId` now requires at least one hex digit (pure `--------` used to pass) |
| M-4 | `bg-idle` missed 3 `backdrop-filter`s, 2 of them always-present DOM | Added `.tb-btn` / `.rail` / `.modal-wrap` plus an `html.bg-idle *` backstop; added a meta-test comparing coverage against what the CSS actually declares |
| M-5 | The `bg-idle` startup-toggle check tested a **comment**, so deleting the real toggle left 18 cases green | Now checks code and pins the location (between `startTicker();` and `visibilitychange`), with a meta-test |
| M-6 | Gradle's `syncWebAssets` was a bare `Copy` bypassing the stripper; the two build paths differed by 559 KB | Now an `Exec` calling the same stripper; `SKIP_WEB_STRIP=1` skips explicitly and warns |
| M-7 | `comment_add` had zero validation on the Java side (the other two targets had three checks) | Added all three; character count uses `codePointCount` to match Rust's `chars().count()` (`length()` counts an emoji as 2) |
| M-8 | The only evidence for 1.4.4's conclusions was gitignored; all four references 404'd | Redacted and committed under `docs/measurements/{zh,en}/`; code references now point there |
| M-9 | The commit title's "CPU -89%" had no source in the CHANGELOG; the summary line mixed two different measures | Summary now says "about 70% average across three runs"; the CPU tick figures moved into the details |
| M-10 | The CHANGELOG claimed "3 premise assertions" when there were 2 | Added "the APK has no `.so`" and "the build scripts have no native deps" |
| M-11 | The maintainer handbooks (zh + en) missed 3 test files, had 2 wrong counts, and were stuck at 1.4.1 | Added 7 new files, corrected every number, bumped to 1.4.5 |
| M-12 | `tests/run.sh` printed the log path, then `trap ... EXIT` deleted the file | Failure path now copies it to a fixed name before exiting |
| L-1 | Two no-op rules inside `bg-idle` (`.grain` has no animation, `.ambient` never had a filter) | Removed, with a comment explaining why they were no-ops |
| L-2 | A comment claimed "a solid background fallback", which was never implemented | Comment now states the fact (no fallback; returning to foreground does the 0.42s gradient) |
| L-3 | CI's JS syntax-check glob missed `app/vendor/*.js` (380 KB, two files) | Changed to `find app -name '*.js'` |
| L-4 | A test comment labelled "the 728 KB control experiment" as "lazy decoding" | Corrected to 729 KB, noting these are two different experiments |
| L-6 | `.gcard .pl` was dead CSS still maintained by two degradation lists | Removed the rules and three references, with a comment explaining why |
| L-7 | The update progress string `正在下载 {p}%` is concatenated, so the dictionary never hits | Now uses an interpolated template entry |
| L-10 | The checker's `[I]` section title said "artifact equivalence" while checking no artifacts | Title now lists what is actually checked |

### ⑥ Self-assessment

One line from the report is quoted verbatim here, because it is the starting point for every change
in this release:

> **Any mechanism built on "a list maintained by hand" needs a meta-test asserting that the list
> matches reality** — otherwise a missing entry is a matter of time, not probability.

The four test files added this release correspond to four such lists:

| File | The list it guards | What keeps it from drifting |
|---|---|---|
| `real-browser-token.test.js` | which request headers token issuing depends on | measured in a real browser (not imagined) |
| `undeclared-calls.test.js` | whether every call in `app.js` has a declaration | scope-aware scan (not the human eye) |
| `i18n-skip-sel.test.js` | which containers hold remote data | declared at write time (not a hand-written list) |
| `css-bg-idle.test.js` | which filters must be off in the background | scanning what the CSS actually does + a `*` backstop |

**Still not done**: the 1.4.1 review's M-8 (the checker does not verify "backend added an endpoint,
frontend forgot to call it") remains technical debt, still registered as such.

## 1.4.4 — Twenty-first Version

- While music plays in the background, decorative animations and full-screen filters are suspended: compositor frames in the background dropped by about 70% on average across three runs (298/304/366 → 62/98/130), and renderer CPU on a real device fell from 1255 to 137 ticks in a 25-second window (-89%)
- What gets suspended is what nobody can see but the browser keeps computing: the ambient blob loops, the full-screen grain blend, the player-page blur, and 36 backdrop filters
- This only applies in the background and is fully restored on return; it is independent of the quality preset, so it never permanently downgrades a user
- Added 17 regression tests, 3 of them meta-tests — 3 more exist specifically to pin down judgements that measurement refuted
- Two of the three changes this round were **refuted by my own measurements and reverted**; both are documented with the data in the details below (more useful than the change itself)

---

## 1.4.4 details (technical record)

> **No external review report this round.** The trigger was an on-device memory measurement:
> `docs/内部文档/项目内存占用测试.md` (vivo V2425A, 1.4.2, playing in the background throughout).
>
> I implemented three changes from reasoning, then A/B-tested each one — **only one survived**.
> What matters here is not *what changed* but **which two judgements were wrong, and why**.

### ⑦ Tests and guards

- **JS tests 394 → 422** (4 new files, 28 cases total: 3 real-browser token / 3 undeclared-call scan /
  6 i18n pruning both directions / 7 CSS coverage consistency; the rest are added assertions in
  existing files), 9 of them meta-tests.
- **Rust unit tests: 38** (`#[test]` count under `desktop/src-tauri/src/`; no desktop logic changed
  this release).
- Local run: `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh`
  → `tests=422 skipped=0 fail=0`.
- CI's browser-absence exemption goes from 2 to 3 (the new real-browser token cases share
  `CHROME_PATH` with the karaoke/cover cases, so they skip together).
- **Packaged on this machine**: `bash android/build-apk.sh` produced
  `Ripple-1.4.5-debug.apk` (645,913 bytes = 0.616 MB, 0 `.so` files, 25 entries under `www`), and
  `aapt2 dump badging` confirmed `versionCode=145 versionName=1.4.5`. The identical size to 1.4.4 is
  a coincidence — source 1,678,546 → 1,106,846 bytes after stripping (472,873 compressed), plus
  dex/resources = 645,913.
- Also fixed the build script's SDK detection: this machine keeps its SDK at `/root/android-sdk`
  while the script only knew `/opt/android-sdk`, so without `ANDROID_HOME` it reported
  "cannot find aapt2" — which makes it look like the machine cannot build at all (misjudged once
  this round). It now probes `ANDROID_HOME` → `/root/android-sdk` → `/opt/android-sdk` →
  `~/Android/Sdk` in order.
- The two test categories added this release are the point of this version:
  - **real browser** (`real-browser-token.test.js`) — none of the previous 394 tests had ever
    loaded a page in an actual browser, which is why nobody saw the B-1 failure of "the browser
    decides what headers to send";
  - **static scan** (`undeclared-calls.test.js`) — acorn scope-aware scanning for "calling a
    function that was never declared". Before this, such an error only surfaced when a user
    happened to click the right switch.

### ① Refuting the report's premise

The report proposes calling `webView.destroy()` when the app goes to the background or enters a
freeform window, with `onPause()` as a fallback.

**Neither holds here**, because Ripple's player is the `<audio>` element inside the web page:

| Check | Measured | Meaning |
|---|---|---|
| `.so` files inside the APK | 0 | no native decoding library |
| `MediaPlayer`/`MediaCodec`/`AudioTrack` in `PlaybackService` | 0 | the service makes no sound; it only drives the notification and MediaSession |
| Playback implementation | `new Audio()` ×3 in `player.js` | decoding runs in the web view's renderer process |

**Destroying the WebView cuts the music**, so "keep playing while destroying the WebView" is not a
premise that exists in this architecture. The report also mentions "the FFmpeg audio decoder
releasing/rebuilding" — `vendor/afp.js` here is the **fingerprint engine for song identification** and
never touches playback decoding; that observation was an artefact of the background EGL counter
dropping to zero.

Magnitude correction too: the report's "total Pss ≈ 147 MB" counted only the host process and missed
the renderer (120~134 MB); the real figure is 227~249 MB.

### ② The one change that survived: `html.bg-idle`

The idea: while playing in the background the user sees nothing, yet all of this keeps running — and
all of it is **compositor-level**:

| Cost | Location |
|---|---|
| `.ambient i` with `drift 26s infinite` | `base.css` |
| `.grain` full-screen `mix-blend-mode:overlay` | `base.css` |
| `.np-bg` `blur(44px)` | `base.css` |
| 36 `backdrop-filter`s | four CSS files |

Implementation: toggle `bg-idle` on `<html>` from `document.hidden`; the CSS pauses the infinite
decorative animations and removes those filters and `will-change` declarations.

**Measured (headless Chrome + Tracing, 6-second window, compositor frames)**:

| Condition | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| without `bg-idle` | 298 | 304 | 366 |
| with `bg-idle` | 62 | 98 | 130 |

About **-70%**, consistent across three alternating runs.

Two deliberate decisions:

- **Not reusing `perf-low`**: that is a hardware verdict ("this machine is weak", written to
  localStorage, affects the user's quality choice); `bg-idle` is a temporary state ("invisible right
  now"). Mixing them would permanently downgrade a user who switched apps once.
- **Not a blanket `animation:none`**: it would also kill the lyric line-change entrance animation —
  go to the background right as a line changes and that line pops in. Only the infinite decorative
  animations are paused.

### ③ First refutation: `webView.setVisibility(INVISIBLE)`

The reasoning looked airtight: not drawing in the background → stop the compositor → save graphics
memory.

A/B test (same device, both playing in the background, repeated `dumpsys meminfo`):

| Build | Graphics | GL mtrack |
|---|---|---|
| control (no INVISIBLE) | 19384 / 21188 / 19384 / 19384 | 11092 |
| change (with INVISIBLE) | 18132 / 20308 / 18356 / 19272 | 9400~10580 |

**A 112 KB difference (0.6%) — inside the noise.**

And the change *did* take effect: in `dumpsys activity top` the WebView's view flags went from
`VFEDHVC..` to `IFEDHVC..` (V→I). So it was not "the code didn't run" — **the premise was wrong**:

> When the app goes to the background the host window is already `mWindowVisibility=8` (GONE) and
> Chromium has already stopped its compositor. Setting INVISIBLE on the WebView afterwards is
> commanding a machine that has already stopped.

The layer was removed, but **the measured numbers were left in the code**, because "adding INVISIBLE
again should save memory" is a very easy thought to have twice.

### ④ Second refutation (the counter-intuitive one): "lazy decode" of the afp wasm

Original design: `afp-wasm.js` `atob`s 308 KB of base64 into a 231 KB `Uint8Array` at the top of
`index.html`, then builds a Blob + URL, all resident. The intuition was that decoding only when the
user taps identify would save that ~540 KB.

**Measurement says the opposite.** Real `<script src>` loading in headless Chrome (`file://`, matching
the APK):

| Page | JS heap |
|---|---|
| empty page | 427 KB |
| "decode on load" build (1.4.3 as shipped) | 434 KB |
| "lazy decode" build (my change) | **729 KB** |

**Lazy decoding used 295 KB more.**

A staged experiment located the cause: including the 308 KB base64 literal with **no decoding at all**
already costs 728 KB; once `atob` runs, V8 can release the source literal and it drops back to 427 KB.

> In other words: **for base64-inlined resources the "save memory" intuition is backwards.** The
> literal itself is resident; only after decoding does the original literal become collectable.

The layer was fully reverted (`git checkout HEAD -- app/vendor/afp-wasm.js app/js/recognize.js`).

### ⑤ What this rework taught about method

Two of the three changes came from reasoning, and both were wrong. The one that survived was also not
settled by reasoning (its 70% came from Tracing, not from "obviously it will save").

- **An A/B control is not optional.** Had I only looked at "Graphics went from 23764 down to 18132"
  for the INVISIBLE change, I would have concluded "saved 5.6 MB" — but that drop happens anyway
  when the app backgrounds; the control build also fell to 19384. **Any number without a control is noise.**
- **Validate a change in a way that could refute it.** For `bg-idle` I measured compositor frames,
  not memory, because CSS filter cost shows up as GPU time first and memory only as residue; much
  better signal-to-noise.
- **Leave the evidence in place for counter-intuitive conclusions.** The 434 vs 729 numbers live in
  the test file header and the assertions, otherwise the next person will certainly think "this can
  obviously be saved".

### ⑥ Tests and guardrails

- New `tests/bg-idle.test.js`: 17 tests (3 of them meta-tests)
- 3 are **premise assertions**: no `.so` in the APK, `PlaybackService` does no decoding, the player
  is three `<audio>` elements. If this project ever gains native playback, those turn red first
- **3 assertions pin down refuted judgements**: INVISIBLE must not come back, lazy decoding must not
  come back, and `onResume` must not carry a no-op symmetric call
- 1 regression guardrail: the `if (!webPlaying)` guard in `onPause` must not disappear (it governs
  timers, unrelated to graphics memory)
- JS tests 377 → **394**
- Rust unit tests: 38 (untouched this version)

---

## 1.4.3 — Twentieth Version

- All three packages get smaller: APK 0.86 → 0.62 MB (-28.2%), Linux tar.gz 3.46 → 2.55 MB (-26.3%), deb 2.85 → 2.47 MB (-13.1%)
- The build now strips comments and redundant blank lines from the web sources; the sources themselves are untouched (the comments record *why* something is written that way and *what went wrong before* — they are the knowledge base)
- Package size no longer grows with the comments: previously every explanatory paragraph also made the user's download bigger
- Fixed the leftover blank-line problem in the shipped web assets (handled for JS, CSS and HTML)
- Added self-checks to the stripper: the output must parse, stripping must be idempotent, and string/regex literals must be unchanged one by one — any failure fails the build
- Added 21 regression tests for the stripper, covering escaped slashes inside regexes, URL strings, template literals, CSS strings and `white-space`, and inline-element spacing in HTML
- Fixed the APK size figure in the README, which was stuck at 0.85 MB

---

## 1.4.3 details (technical record)

> **No external review report this round.** Both changes came from user feedback on the shipped package:
> ① "the app grew from 0.5 MB to 0.9 MB (+80%) — break down what is taking the space";
> ② "why does the code inside the package have huge runs of blank lines".
> The first led to build-time stripping, the second led to three rounds of rework on blank-line handling.
> What is worth recording here is not *what was done* but **where my judgement was wrong the first time** — that part generalises.

### ① Where the size actually went (measure before changing)

Compared entry by entry from v1.1.0 to v1.4.2 (reading `compress_size` per entry with `zipfile`):

| Source | Growth | Share |
|---|---|---|
| Song identification (new in 1.4.0) | 158,036 | 37.6% |
| `app.js` main program | 97,266 | 23.1% |
| Java shell (dex) | 40,423 | 9.6% |
| Other JS | 38,371 | 9.1% |
| Stylesheets | 37,069 | 8.8% |
| i18n | 35,568 | 8.5% |
| Network layer | 11,275 | 2.7% |
| `index.html` | 6,929 | 1.6% |

The compressible part is not "features" but **comments and icons**:

- Of `app.js`'s 492,573 bytes, **119,734 are comments (33%)**
- Comments are **35–45%** of the four CSS files (`base.css`: 37,636 of 91,561 bytes)
- The three PNG icons add up to 183,324 bytes (`icon-512` alone is 127,356 — larger than the whole Java shell)
- Conclusion: **more than half of the growth came from comments and icons**, not from features

### ② Why strip at build time instead of deleting source comments

Tried deleting them directly first — swapped `app/` for the comment-free version and ran the full suite:

```
pass 327   fail 29
```

**29 tests turned red.** Many tests locate source code via anchors inside comments (`bodyOf()` digs a function body out of a comment block; `i18n.test.js` uses comment boundaries for whole-block replacement). And the comments are a knowledge base: `recognize.js` records "three failed attempts (all empirically tested)", `store.js` records the migration history.

So the stripping happens when copying into the build output: the sources stay untouched, only the copy that ships is slimmed down.

### ③ The stripper has to prove it did not break anything

`scripts/strip-comments.js` (zero dependencies) has three built-in guardrails; any failure exits non-zero:

1. **Parsability** — compile once with `vm.Script` (same V8 parser as `node --check`)
2. **Idempotence** — `strip(strip(x)) === strip(x)`, catches "first pass was not thorough"
3. **Literal-by-literal comparison** — string and regex literals must be identical, catches `https://` being cut to `https:`

These three caught **4 real bugs** during development:

- The division sign in `(v / 1000)` was taken for the start of a regex, swallowing a whole block
- `\/\/` inside a regex (escaped slashes) was taken for a line comment, breaking the regex mid-way
- `('` in `fetch('https://x')` collapsed into a single token, cutting the URL to `https:` — this one **stays syntactically valid**, so a syntax check cannot catch it; only the literal comparison can
- A block comment `/* … */` was taken for a regex literal, so no comment was removed at all (size only dropped 17.9%)

### ④ Three rounds of rework on blank lines (the most expensive part)

**Round one**: to keep crash-stack line numbers aligned with the sources, comments were replaced with **the same number of newlines**. Line numbers did line up (10598 lines in the source, 10598 in the output, every `throw` matched) — but the user opened the package and saw 41.3% blank lines.

The key question: is that benefit worth it? Measured — **no**:

- Removing all blank lines: the APK shrinks by only **3,050 bytes (-0.48%)**
- Collapsing runs of blank lines into one: only **912 bytes**

gzip compresses long runs of newlines extremely well. Trading 41.3% of the reading experience for 0.5% of size is clearly a bad deal. Default changed to `collapse` (runs of blank lines become one), with `--blank=keep-lines` kept for debugging scenarios that need exact line numbers.

**Round two**: collapsing blank lines by text line hit the "template literal" trap — the templates are full of HTML, which naturally contains runs of blank lines, and collapsing them is **changing string content**. Rewritten to rebuild tokens, leaving `string` / `regex` tokens untouched byte for byte.

That also surfaced a second bug: keeping only the newlines **swallowed the indentation** (a `space` token is "newline + indent"), squeezing the output code into an unreadable block. Fixed by keeping the indentation after the last newline.

**Round three**: the user reported "CSS and HTML still have blank lines". Measured, it was worse: `base.css` 55.8%, `components.css` 59.3%, `index.html` 29.8%.

But CSS / HTML whitespace rules differ from JS, so **they cannot be copied over**:

- **Whitespace between inline elements in HTML is rendered content.** `<b>Ripple</b>\n<span>涟漪</span>` renders as "Ripple 涟漪"; removing the newline glues it into "Ripple涟漪", with no error anywhere. `index.html` has **11 such places**
- **CSS strings and `white-space` declarations must not be touched** (`components.css` has 3 `pre-wrap`)

So exactly one thing is done: **delete lines that contain only whitespace, never merge whitespace within a line**. That way the gap between `</b>` and `<span>` is a blank *line* rather than the only newline, and the newline survives the deletion.

### ⑤ Three "false green" mutation tests (methodology lesson)

To prove the guardrails really go red, I used mutation testing. **Five of the results were false** — the mutation itself had not been applied:

- The replacement target had a trailing Chinese comment, so `replace` silently did not match
- Escaping went wrong: after three layers (Python / JS / regex), what landed in the script under test was a **real newline** instead of `\n`
- The self-check and the implementation **used two different tokenizers** (the self-check had its own quote scanner that took a quote inside a regex for the start of a string and swallowed dozens of lines → reported "literals 3182 → 750", while the stripper was actually correct)

The last one is the most valuable: **a self-check with different semantics from the implementation is worse than no self-check** — it goes red in the wrong place and then gets ignored as noise. Now `tokenize()` is the single tokenizer, shared by both the stripper and its self-check.

### ⑥ Four bad samples for the idempotence meta-test

When constructing a "non-idempotent" mutation, I tried four samples that **looked right but were idempotent**:

- `res.replace(/\n\n+/g,'\n')` — cleaned up in the first pass, unchanged in the second
- `res + ' '.repeat(res.length % 3)` — the length modulo happened to match both rounds, converging by luck
- `res + String.fromCharCode(10)` — the second pass's trailing-blank-line trim removes it and puts it back
- Inserting a fixed blank line into the output — re-tokenized in the second pass and collapsed back to the threshold

Common trait: they all perturb **the same rules**, and the rules absorb the perturbation. Genuine non-idempotence requires the **rules themselves** to differ between calls — finally achieved by making the collapse threshold depend on the call counter.

### Tests and guardrails

- JS tests 356 → **377** (new `tests/strip-comments.test.js` with 21 cases;
  the rest are the 27 cases of `release-1.4.2.test.js` and `recognize.test.js` +2
  already counted in 1.4.2)
  - Measured locally with jsdom: `tests=377 skipped=0 fail=0`
- **9 mutation checks, all genuinely red** (not decorative): restore the `Math.max` clamp /
  delete the viewport test / delete the title's `data-i18n-skip` / delete the closure's
  `setBusy(false)` / delete the "技术信息" entry / delete the macOS branch / drop the jsdom
  version pin / delete the `available()` submit-path check / bring back the second `hsl2rgb`
- Four additional mutations on the stripper (M1 CSS ignores mode / M2 delete inline
  whitespace / M3 keep comments / M4 change the default mode) — all four turn the tests red
- Three mutations of the id validation, one per platform (Java / server.js / netease.rs) — all red
- `node scripts/check-manifest-consistency.js` fully green
- `node scripts/version-facts.js --assert` fully green (8 copies consistent)
- Real-browser render comparison (source vs output): 892 elements, `innerText`, background
  colour, font and nav spacing all identical; the only geometry difference is the three
  `.ambient` glow elements — they carry `animation: drift 26s infinite`, and running the
  *same* source twice differs by the same amount

---

## 1.4.2 — Nineteenth Version

- Fixed the desktop window buttons (minimise/maximise/close) being pushed off-screen when the player page is collapsed, which made them unclickable
- Fixed song title, artist, album and description being treated as UI copy and translated in English UI ("深" became "Dark")
- Fixed "技术信息" (Technical details) and "知道了" (Got it) in the song-details panel having no English entries and showing Chinese in English UI
- Fixed the identify-song button still showing when online features are disabled, recording for 6 seconds before failing
- Added English copy for 30 UI strings that had never been translated (QR sign-in / playback settings / status-bar lyric settings / about page / update installer)
- Fixed the test skip waiver being a global switch that could pass all 8 skipped tests at once (including 3 meta-tests)
- Fixed the album release date still using a Chinese format in English UI

---

## 1.4.2 details (technical record)

> **Basis**: `docs/code_review_record/zh/代码审查_1.4.1.md` (**by Hy4 Flash**, 15 items:
> 2 high / 8 medium / 5 low, plus 2 unconfirmed), all reviewed and addressed.
> The report also corrected one of my own measurement claims from the previous round —
> that the titlebar alignment "measured the same centre line, perfectly overlapping"
> had only covered the player page in its **expanded** state. See ① for the full post-mortem.
>
> **The thread running through this release is not "15 more bugs fixed" but that three
> of our own safety nets had holes** — the report's section 7 puts it well: the remaining
> problems are not "was the feature written" but ① does a claimed fix cover the default
> state, ② did a new data container get added to the remote-data pruning list, and
> ③ is the net itself bypassable by its own waiver. This release is shaped by those three.
>
> **One directional note first**: the report's M-3 named only two missing entries
> ("技术信息" / "知道了"). I applied its suggested fix to the i18n extractor (also scan
> HTML text nodes inside template literals) and it immediately surfaced **30** strings
> that had never been sampled — not 2, but 30. The root cause of M-3 is deeper than the
> report stated: not "two entries were forgotten" but "an entire class of writing was
> never in scope". See ③.

### ① Desktop window buttons pushed off-screen (H-1 + M-2)

- Symptom: after the desktop app starts (player page collapsed by default), the three
  window buttons at the top right are **invisible and unclickable**. `tauri.conf.json`
  sets `"decorations": false`, so those three are the only way to close the window —
  users had to use the taskbar menu or Alt+F4. Not a cosmetic issue; a functional failure.
- Root cause: `alignTitlebar()` used the wrong visibility test. It only checked
  "has size + `bottom > 0`", and neither `visibility:hidden` nor `transform` affect
  `getBoundingClientRect()`. The collapsed `.np` is moved below the viewport by
  `translateY(calc(100% + 40px))`; its rect still has width and height (34×34) and
  `bottom > 0` still holds — so it was chosen as the reference, producing `top=720px`
  while the visible window height was 673px.
- **Why I missed this last round**: the 1.4.1 changelog said "measured both centre lines
  at 162.5px, perfectly overlapping". That measurement was taken with the player page
  **open**, where `#npMore` really is in the viewport. The default collapsed state was
  never measured. This is the only "fixed" claim in 1.4.1 that measurement disproved.
- Fix: three tests, all required — `offsetParent === null` (exclude hidden), has size,
  and **fully inside the viewport** (`r.top >= 0 && r.bottom <= innerHeight`).
  The third is the actual H-1 cause.
- Also M-2: removed the `Math.max(0, …)` clamp. It silently turns "wrong reference"
  into "glued to the top", so the real cause is invisible while debugging. Added a
  `visibilityState` gate to the 800ms poll (rAF never runs on a hidden tab, so the poll
  kept queueing work for nothing) and a `clearInterval` on `beforeunload` — the handle
  is a module-level variable; previously that timer ran forever.
- **Verified** with a real headless-Chrome layout reproduction (recreating the collapsed
  `.np` CSS and `.topbar` structure), asserting the chosen reference is fully inside the
  viewport and that the computed boxTop keeps the buttons in the window. Mutation test:
  delete the viewport test → the case goes red.

### ② Song-details remote data translated (H-2, third recurrence of an old bug)

- Symptom: in English UI, opening song details turns the title "深" into "Dark",
  the artist "下载" into "Downloads", the album "全部" into "All", and the description
  "无损" into "Lossless".
- Same root cause for the **third** time: 1.3.8 B-1 fixed the player-page title,
  1.4.0 B-2 fixed the toast title, and the 1.4.1 details panel again fed remote data to
  the i18n observer. `i18n.js` promises in its header that "we never translate what the
  user is listening to" — broken three times.
- The root cause is not "someone forgot a selector" but that **manually maintaining
  SKIP_SEL is inherently unsustainable**: every new container holding remote data is
  another chance to forget.
- Fix: added `data-i18n-skip` to the four remote fields (title / artist / album name /
  album sub-line), and routed the description body through a new
  `setMaybeRemoteText(el, text, isRemote)` — attach the attribute before writing upstream
  text, **remove** it before writing local UI copy. The order matters: the observer reads
  the state at write time.
- **I followed the side effect the report called out**: blindly adding skip to
  `[data-body]` would leave local placeholders like "本地文件没有在线简介。" in Chinese
  even in English UI. So it switches by source rather than being hard-coded in the
  template — and those 6 local strings must keep their English entries.
- **Verified** with jsdom reproducing both write paths from the report (innerHTML first
  paint + async textContent), asserting the attribute per field; plus a meta-test that
  `data-i18n-skip` is actually present in SKIP_SEL (attaching the attribute when the list
  doesn't know it is as good as not attaching it).

### ③ i18n coverage test had a blind spot (M-3, measured at 30 strings)

- The report said two entries were missing and pointed at the extractor: `tests/i18n.test.js`
  only recognised **quoted string literals**, but those two strings live in HTML inside
  template literals (`<summary>技术信息</summary>`), which neither loop matched — so
  "hard-coded Chinese inside template literals" had **never been in scope at all**.
- I applied the suggested fix (slice out backtick literals → replace `${…}` with a
  placeholder → then look for `>text<`), and it surfaced **30** entries at once:
  the QR sign-in dialog, the playback settings panel (share / copy link / volume and
  quality), status-bar lyric settings (colour / appearance / position / lock / reset
  position / use this colour), four paragraphs on the about page, the update installer
  (download complete / install / later), common buttons (cancel / OK / copy), the file
  location line, and more. All of these had **always** fallen back to Chinese in English
  UI; no test could see it.
- All English entries added. "加载更多" (the search page button) was the one genuinely
  bare text node; wrapped it in `esc(TT(...))`.
- **A trap worth recording**: my first extractor scanned the whole source for `>…<`,
  which also matched comparison expressions like
  `good.length > 1 ? '歌手简介' : …`. It has to be scoped to template literals — and
  `${…}` must be stripped first, because angle brackets inside expressions break the
  boundaries.

### ④ The test net's own waiver hole (M-4)

- The report's M-4 was blunt and correct: 1.4.0 introduced a "any skip is red" gate
  (N-8), but the waiver was `RIPPLE_ALLOW_SKIP=1` — a **global boolean**. Turning it on
  passed all 8 skipped tests, including the 3 **meta-tests** that jsdom's absence causes.
  And `build.yml`'s comment claimed "this is a conditional waiver … the 8 jsdom ones
  still fail", directly contradicting the implementation. Measured: without the switch
  exit 1, with it exit 0, all 8 passing.
- Fix: replaced with a **numeric threshold**, `RIPPLE_MAX_SKIP` (default 0). CI only sets
  `RIPPLE_MAX_SKIP=2` when chromium can't be installed — enough for the two real-browser
  cases (karaoke / cover), physically impossible to also pass jsdom's 8.
- Also split the two environment dependencies into **separate reports**: count the jsdom
  section's skips by lines starting with `﹣`, and report "i18n section N: missing jsdom"
  vs "the rest is mostly missing Chrome". Previously you had to count through a
  327-line log yourself.
- **Verified** in three configurations — no jsdom (8 skips) exit 1; `RIPPLE_MAX_SKIP=2`
  still exit 1 (exactly the case the old switch passed); `RIPPLE_MAX_SKIP=99` exit 0.

### ⑤ Identify-song state split (M-1, carried over from N-4)

- Symptom: on Android, tap identify → rotate the screen or recreate the Activity while
  the permission dialog is up → the native side calls `__rippleMicLost()` to reset →
  the button looks clickable → **tapping it does nothing**.
- Root cause: `busy` is a closure local inside the `bindIdentify()` IIFE, while
  `window.__rippleMicLost` is defined in global scope. It could only clear the DOM
  class/disabled flag, never `busy`. Result: "visually idle, logically busy", and
  `runIdentify` returns immediately at `if (busy) return`.
- Fix: moved the definition into the closure so it can call `setBusy(false)` (resetting
  DOM and busy together). Kept a DOM-only global fallback — `bindIdentify` returns early
  when `!R.available()`, in which case the closure version is never defined, and the
  native side may still call in.
- **Verified**: assert the closure version calls `setBusy(false)`; mutation test deleting
  that line → red.

### ⑥ Identify button that always fails (N-15, reported in 1.4.0-2, never fixed)

- Symptom: with online features disabled (`mode === 'none'`) the identify button still
  shows. The user records for 6 seconds and only then gets "online features not enabled" —
  wasted a round trip and probably blamed the recognition.
- Root cause: `available()` only answers "can we capture audio" (engine / mic API /
  desktop exclusion) and never asks "where does the captured audio get submitted".
  `audioMatch()` has a hard check on mode; the two disagree.
- Fix: `available()` now also requires mode to be `native` or `proxy`, deliberately
  matching `audioMatch()`. The UI layer deciding "should this button appear" must answer
  that question independently instead of "show it, then let it fail".
- **Verified**: three new cases (unavailable with none / available with proxy / available
  with the full desktop bridge); mutation test removing the check → red.

### ⑦ Guard gap on three-target id validation (M-6)

- The report's mutation test is worth recording: changing the Java
  `if (!aid.matches("^\d+$"))` to `if (false)` left all 19 cases in
  `release-1.4.1.test.js` **green**.
- Why it matters: the `album_detail` / `artist_detail` ids are concatenated into upstream
  URL paths (`v1/album/<id>`); without validation, URL normalisation can escape the
  allowlist (comments hit `1../../logout` in an earlier round). Each target has its own
  check precisely so we don't rely on a single line of defence — so each one needs a guard.
- Fix: added three-target assertions to the "all three have implementations and the paths
  match" case. **I hit two traps of my own here**:
  ① the first version used `.includes()` over the whole file — Java has the same
  `matches("^\d+$")` in three places, so breaking just the album_detail one still matched
  the file-wide search (false green);
  ② the second version used a fixed 400-character window, but server.js's album_detail
  block is only ~150 characters, so the window spilled into artist_detail's check — again
  false green. The final test truncates the window at the next `case` and only requires
  `\d+` or `is_ascii_digit` inside the block, without pinning backslash counts (pinning
  them was the first mistake).
- **Verified**: mutated **each target separately** — Java / server.js / netease.rs each
  broken once, and all three went red.

### ⑧ The rest (L-1 / L-2 / L-3 / M-7)

- **L-1 `hsl2rgb` dead code**: two definitions in one IIFE; the first (W3C standard form)
  was shadowed into dead code. Deleted it, but kept the one advantage it had —
  **hue normalisation**.
- I re-checked the report's correction of the user-relayed "hsl2rgb colour shift" claim and
  agree: the original example `h=-30` is **equivalent** in both versions; the real shift is
  at `-120` (the k/f form leaves a negative modulo for negative hue). All four call sites
  currently pass non-negative hue (`hashHue` always returns 0..359), so **there is no bug
  today**, but normalisation is one line and the mine should be defused.
- Verified: after normalisation the two forms agree value-for-value across `-720..720`;
  a reverse anchor confirms `-120` really does shift without normalisation (so the fix
  isn't decorative).
- **L-2 date locale**: the album release date used a bare `toLocaleDateString()`, following
  the host locale. A Chinese-system WebView defaults to zh-CN, so English UI showed
  `2020/5/17` next to labels already translated to English. Now selects the locale from
  `I18n.lang`. The date string contains only digits and slashes, so the i18n observer
  can't reformat it — it has to be right at the source.
- **L-3 macOS compile**: `prefer_opaque` was only declared for windows / linux, so on
  macOS it was an **undefined variable** and `cargo build` failed with
  `cannot find value`. CI doesn't build macOS so releases are unaffected, but the README
  documents "just add a macos-latest line to the matrix" as the recovery path — following
  that would go red. Added a macos branch (default false, same tier as "Linux with a
  compositor") plus a `#[cfg(not(any(...)))]` catch-all for future platforms.
- **M-7 pin jsdom**: CI ran `npm install jsdom` without a version, pulling the latest major
  every time. jsdom has changed the defaults for `runScripts` / `resources` — a breaking
  change would flip the 8 callback-layer cases wholesale, with a root cause unrelated to
  Ripple. Pinned to `jsdom@26.1.0` (verified locally), with a note that upgrades need a
  local test run first.

### Tests and guardrails

- JS tests 327 → **356** (new `tests/release-1.4.2.test.js` with 27 cases,
  `recognize.test.js` +2; id-validation assertions were extended in
  `release-1.4.1.test.js` without adding cases, and `i18n.test.js` is still at
  30 after adding the template-literal extractor)
  - Measured locally with jsdom: `tests=356 skipped=0 fail=0`
- **9 mutation checks, all genuinely red** (not decorative): restore the `Math.max` clamp /
  delete the viewport test / delete the title's `data-i18n-skip` / delete the closure's
  `setBusy(false)` / delete the "技术信息" entry / delete the macOS branch / drop the jsdom
  version pin / delete `available()`'s submission check / add back the second `hsl2rgb`
- Plus one mutation per target for id validation (Java / server.js / netease.rs) — all red
- `node scripts/check-manifest-consistency.js` green
- `node scripts/version-facts.js --assert` green (8 copies consistent)

---

## 1.4.1 — Eighteenth Version

- Added song details on all three targets: album and artist descriptions are now shown, instead of only artist and duration
- Fixed blurry text in the Windows lyric window (it opened after 1.3.9, but was fuzzy)
- Fixed the song-details button bar and the comment section headers not sharing the same liquid glass as the body (both used to be pale solid strips floating on the glass)
- Added "load more" to comments: it used to show only the first page, with no hint that more existed
- Fixed the "more play settings" button in the desktop player being out of line with the window's minimise/maximise/close buttons
- Fixed the Linux lyric window turning into a black block when no compositor is running

---

## 1.4.1 details (technical record)

> **Basis**: two things reported by the owner.
> ① "On the Windows 11 slim build the lyrics window opens now, but it is very blurry; the phone
> doesn't have this problem."
> ② "The song info only shows the artist and duration; it doesn't show an actual description."
>
> **① Root cause of the blur** (not CSS — the window composition mode):
> On Windows a transparent window makes WebView2/DirectWrite **disable ClearType** and fall back to
> grayscale antialiasing. ClearType needs to know the final background colour to do subpixel
> rendering, and a transparent window has no definite background, so it gives up. This is known
> behaviour for WPF/WebView2 transparent windows, not something specific to this project.
> Our text stroke made it worse: the desktop side hard-coded `0 0 6px`, while Android uses
> `max(2, sizeSp * 0.28)` (15sp ≈ 4.2px) — the same line of text gets a stroke roughly 40% thicker
> on desktop. The phone has no DWM composition path, so it is unaffected.
>
> **② Root cause of the missing description** (not a missing UI block — the id was never carried):
> `mapSong()` kept only the album name and artist name as strings and dropped `al.id` / `ar[].id`;
> and the `al` object from `v3/song/detail` **only** contains id/name/picUrl — no description,
> briefText, publishTime or company (verified field by field on this machine). So the description
> has to be fetched separately from `v1/album/<id>` and `v1/artist/<id>`.
> Measured locally without logging in: a 426-character album description and a 704-character
> artist description, both retrievable.

### ① Windows lyric window: prefer an opaque window

- **On Windows, try the opaque window first**: with a solid backing, ClearType comes back and the
  text becomes sharp immediately. The cost is losing the "text floating on the desktop" look, in
  exchange for legibility — the same principle as the 1.3.9 note that "making the feature unusable
  for the sake of looks is putting the cart before the horse", except that this time what becomes
  unusable is **being able to read the text** at all
- **Linux unchanged**: X11 composition has no such ClearType constraint (this project ships no macOS
  bundle either), and the owner reports it working fine; a problem on one platform should not break another
- Whether each of the two creation attempts is transparent is now driven by `prefer_opaque`, and
  the `opaque` flag follows the actual mode

### ② Lyric text: shadow scales with font size, no blur on a solid window

- **Shadow radius now scales with font size** (0.28 factor, the same formula as Android) instead of
  a hard-coded 6px
- **Gaussian shadow is switched off entirely on an opaque window**, leaving only a faint drop
  shadow: the window background is already a solid dark colour, so the stroke's only purpose
  (readability on any background) no longer exists, and keeping it only makes the text blurrier
- `applyOpaque()` re-renders after switching mode — toggling the class without re-rendering would
  leave the shadow at the old mode's value, i.e. "the window is solid now but the text is still
  fuzzy"

### ③ Song details: from "a few fields" to readable descriptions

- **Track objects now carry `albumId` / `artistIds`**: this was the break in the chain — no id
  means no description. Purely additive fields; no existing logic is affected
- **New `album_detail` / `artist_detail` commands** (three backends plus server.js, with byte-identical paths)
- **Details panel rewritten**: cover + title + artist + album (with release date and label) + album
  description + artist description
- Descriptions **load asynchronously, skeleton first then fill in**: each request takes a few
  hundred milliseconds, and waiting for both before showing the dialog would make the user think
  the tap did nothing
- A failing request does not affect the other sections; the failure reason is shown in its own block
- Long descriptions scroll within a capped height (measured at 426 / 704 characters), and upstream
  line breaks are preserved (NetEase separates paragraphs with blank lines)
- Description text goes through `textContent` / `createTextNode`, never string-concatenated into
  `innerHTML` — the description is **arbitrary text returned by the upstream**, and concatenating
  it would hand an XSS surface to a third-party API
- The async path checks `wrap.isConnected`, because the user may close the dialog while the request
  is still in flight

### ④ Also fixed a bug in one of our own guards

- **`android/sync-version.sh` was verifying against the wrong field**:
  the `SYNC_TARGETS` loop ran `grep -qF "$VN"` (versionName) against every entry, but `app/sw.js`
  carries only the **versionCode** (`const CACHE = 'ripple-141';`). It had been "passing" by pure
  luck — sw.js contained a comment saying "听歌识曲（1.4.0）" and $VN happened to be 1.4.0 at the
  time. That comment was not updated for this release, so the guard immediately reported
  "you didn't sync sw.js"
- Fix: stop guessing the field in bash and ask the single source of truth,
  `scripts/version-facts.js`. Added a `--verify-path` subcommand that verifies each copy against the
  field it declares, and uses exit code 2 to distinguish "path not registered in COPIES" from
  "value mismatch" — the two need completely different fixes, and merging them into one code would
  make accurate guidance impossible
- A guard that cries wolf is worse than no guard: it drowns real omissions in noise, and eventually
  everyone learns to ignore the red light

### ⑤ Modal button bar: from "a strip floating on the glass" to part of the glass itself

> The owner reported this twice. First: "there's no theme coverage under the 'OK' button".
> Second, with a screenshot of the same spot: "the bottom of the song-details page still isn't
> the same liquid glass as the rest of the page".

**The first fix was half wrong, and that lesson matters more than the conclusion.**

- The first diagnosis was correct: both `.modal-btns` and `.cmt-hd` used
  `background: color-mix(in srgb, var(--bg) XX%, ...)`, and `--bg` is the **opaque solid
  application background** (light `#F1EEEA` / dark `#07070b`). Painting it onto glass is like
  taping a strip of solid colour onto frosted glass
- But the first fix was only half right: switching to `var(--panel2)` plus `backdrop-filter`
  turned the tests green while the **real device stayed white**. I had skipped one check —
  `.modal` is already `.glass`, so its background is a translucent white gradient; adding another
  42% white on top multiplies two translucent layers and kills most of the transmission, so the
  bar is permanently brighter than the body. Re-adding `backdrop-filter` on the bar only makes it
  worse: it samples what is *under* the parent glass and blurs it again, ending up whiter and
  fuzzier
- **This time the issue was reproduced in a measurable way instead of judged by eye**: a repro
  page reusing the real `lg-warp` SVG filter from `index.html` plus the real CSS, rendered in
  headless Chrome and pixel-sampled. Before the fix the bar differed from adjacent body pixels by
  ~**100/255**; after, by ~**2/255** — no visible seam
- The actual root cause is **structure**: as long as the bar is "something floating on the glass"
  it must carry its own background to hide text scrolling underneath, and any background makes it
  a separate layer. So the structure changed: `.modal` becomes a column flex container, scrolling
  moves into a new `.modal-body`, and `.modal-btns` becomes an ordinary non-scrolling child with
  `background: transparent`
- `sticky` is then unnecessary, and so is "cover text with an opaque colour" — the bar simply is
  not in the scroll flow. `min-height: 0` is required, otherwise a flex child keeps its default
  `min-height: auto`, refuses to shrink, and the dialog is blown open instead of scrolling
- `modal()` performs the DOM move centrally (lifting `.modal-btns` out of `.modal-body`), so
  **none of the 10 call sites had to change** and none can be missed
- The guard was upgraded: the previous assertion only caught "`--bg` painted solid", not the real
  problem of "`--panel2` stacking a second layer". The new assertions lock the structure — the bar
  must be `background: transparent`, must not carry `backdrop-filter`, must not be `sticky`;
  `modal()` must move the bar out of the scroll area; `.modal` must be a column flex container and
  must not scroll itself; `.modal-body` must set `min-height: 0`. Four mutations (restoring
  `--panel2`, restoring `sticky`, removing the move, letting `.modal` scroll itself) were all
  verified to go red

### ⑥ Load more comments

> The owner reported "comments only show some of them, and there's no load-more button".

- This is not a bug but a **missing feature**: the frontend requested `limit=30 / offset=0` once and
  stopped, with no hint in the UI that more existed — a song with 1605 comments looked like it had 30
- All three backends (server.js / Java / Rust) **already supported** offset / beforeTime paging;
  only the frontend entry point was missing
- 20 per page (30 was too many to fit a screen, which made paging slower)
- An explicit button at the end of the list labelled with "N more"; three states each have copy:
  loading / reached the end ("That's all · N total") / failed (tap to retry)
- Hot comments and latest comments live in separate containers: "load more" appends only to the
  latest list, otherwise new comments would appear to be a continuation of the hot section
- Paging state carries a `key` (song identity) plus an offset re-check: if the user switches songs
  while a request is in flight, the old song's next page is not appended to the new song's list
  (the same cross-song leak risk as L-17, which this path hits more easily)
- A `loading` flag prevents re-entry: double-tapping will not request the same offset twice

### ⑥-b Comment section headers also merged into the glass

> The owner added: "the comments section also needs to merge in too" (with a screenshot showing the
> two section headers still as white strips).

- Same illness as the button bar in ⑤, but **not the same fix**: "精彩评论 · N" and "最新评论 · N"
  live *inside* the `#cmtBody` scroll container and were `position: sticky`
- The previous version changed them to `--panel2` + `backdrop-filter` like the button bar, and the
  real device still showed white strips. Two reasons:
  ① `--panel2` is 42% white; stacked on the already-translucent `.np-sheet` glass, two translucent
     layers multiply and kill most of the transmission, so it is permanently brighter than its
     surroundings;
  ② **the `backdrop-filter` here does nothing at all** — the ancestor `.np-sheet` already has a
     `backdrop-filter`, which forms a backdrop root, so the child cannot sample what is under the
     sheet
- ② was found by experiment this round: rendering "blur only, no background" and "fully transparent"
  as two variants produced screenshots with **byte-identical md5**, proving the blur did nothing.
  In other words, "hide text with blur" simply does not work at this nesting level
- That leaves two options: keep an opaque background (the source of the white strip) or stop sticking.
  Chose the latter: `background: transparent` + `position: static`, so the header scrolls away with
  the list
- **Why the background alone cannot be removed while keeping `sticky`**: a sticky element must cover
  whatever scrolls underneath it. If it cannot, **two lines of text overlap**. That form was tested
  with a long list and real scrolling; it is the worst of the three options, so `sticky` had to go too
- Cost: the current group name no longer stays pinned while scrolling. But hot/latest are just group
  labels, not navigation controls, so losing them mid-scroll does not hurt usability, and the reward
  is one continuous pane of glass
- The guard was upgraded too: `.cmt-hd` must be `transparent`, must not have `backdrop-filter`, must
  not be `sticky`/`fixed`, and must not reintroduce `--panel2`. Two mutations (restoring
  `--panel2` + blur, and removing only the background while keeping `sticky`) were verified to go red

### ⑦ Desktop titlebar button alignment

- Symptom: in the player page the top-right "⋯" (more play settings) was not on the same line as the
  window buttons (minimise / maximise / close)
- Root cause: the two sets are **positioned independently with no shared baseline**. The window
  buttons are placed by `bridge.js` with `position:fixed` (old code: `top:0; height:56px`, centre at
  28px), while the page buttons sit in normal flow (`padding-top: var(--safe-t)` plus button height,
  centre around 35~36px on desktop). Measured gap: 11.8px
- First attempt: make both start from `var(--safe-t)` — **still off by 7px** in practice. Page
  buttons are also affected by margins, line-height and parent padding, and the player page's
  `.np-top` differs in structure and height from the home page's `.topbar`, so pure CSS cannot
  compute it accurately
- Final fix: **measure at runtime** — use `getBoundingClientRect()` on the currently visible titlebar
  button and derive the container's `top`. After the change both centres measured 162.5px, exactly
  coincident
- The measurement prefers `#npMore` (the button that is actually visible when the player page is
  open); measuring the home titlebar instead re-introduces the offset because the two differ in height

### ⑧ Linux lyric window falls back to a solid background without a compositor

- Symptom: running the desktop app on local Xvfb, the lyric window was a **black block** covering
  the top-left of the screen
- Root cause is environmental, not code: transparent-window alpha blending **depends entirely on a
  compositor** (X11's `_NET_WM_CM_S0`). Without one, `transparent(true)` can only degrade to an
  opaque black background
- Such environments are real: old desktops running a window manager but no compositor, slim distros,
  remote X, Xvfb in containers. For those users a transparent window is not "ugly" but **unusable**
- Fix: probe once on Linux; without a compositor go straight to an opaque window (dark `#0b0b12`)
- **Two pitfalls hit along the way, both recorded**:
  1. The first version used `gtk::Screen::is_composited()`, which panicked on the real machine:
     `Attempted to initialize GTK from two different threads` — the function is called from a tauri
     worker thread, while GTK can only be initialised on the main thread
  2. The second version used `xprop -root _NET_WM_CM_S0` but checked `status.success()`.
     **xprop exits 0 even when the property is absent**, so the check was always true and the fallback
     never triggered. The correct check is whether the output contains `not found`
- The check is now "output non-empty and does not contain `not found`", and the decision is logged
  (`[LYRIC] 窗口形态决策：prefer_opaque=...`) — judgements whose inputs come from the external
  environment must leave a trace in the log, otherwise user reports can only be guessed at

### ⑨ Build-time syntax self-check of the artefact (a real accident this round)

- Accident: `bridge.js` contains a large block of CSS inside a template string. While rewriting a
  comment I wrote a backtick, terminating the template string early and breaking the whole file
- The consequence was not "some style is broken" but **the entire adapter layer executing nothing** —
  window buttons, the `RippleNative` bridge and lyric forwarding all disappeared; the UI looked like
  features had been removed
- The build was green throughout: `build-frontend.sh` only copies and substitutes text without
  parsing JS; `cargo` only compiles Rust; and the frontend test suite does not cover `bridge.js`.
  It was only found by running the app, screenshotting it, and noticing the top-right buttons were gone
- Fix: run `node --check` on the **artefact** (`dist/bridge.js`) at the end of the build. Checking the
  artefact rather than the source, because the artefact is what actually ships
- Mutation-verified: deliberately breaking the backtick makes the build fail immediately and prints
  the reason

### Tests and guards

- JS tests 307 → 327 (new `tests/release-1.4.1.test.js` with 19 tests)
- Every new guard was **mutation-verified** (setting `prefer_opaque` back to false, removing the
  `isConnected` check, restoring the hard-coded 6px shadow, reverting `.cmt-hd` to a `--bg` solid
  fill, removing the first-screen footer concat, inserting a backtick into the `bridge.js` template
  string) and each one does go red — they are not decoration
- `node scripts/check-manifest-consistency.js` is green (25 commands consistent across three targets)
- `cargo fmt --check` clean, 35 Rust unit tests pass
- Added 20 English strings so the details panel and comment paging are no longer half-English

---

## 1.4.0 — Seventeenth Version

> **Basis**: one real complaint from the owner — "the app has no song identification, so every time I
> want to identify a song I have to open NetEase Cloud Music first, and I don't want to sit through an
> ad just to identify a song."
> Investigation: the official "云音乐听歌识曲" Chrome extension posts to
> `interface.music.163.com/api/music/audio/match` (plain form body, no weapi encryption, no login
> required), and builds the fingerprint with `afp.wasm` from that same extension. Verified locally
> (headless Chrome 159): capturing a real audio clip at 8 kHz for 6 seconds and submitting the
> fingerprint matched **at four different offsets**, returning `type:1` plus full song metadata.
> Three traps were hit and solved, all measured: (1) you **must** use
> `AudioContext({sampleRate:8000})` so the browser does proper resampling — hand-written decimation
> produced `noMatchReason:10` in all three attempts; (2) wasm cannot be loaded under Android's
> `file:///android_asset/`, solved with a **blob URL**; (3) direct browser calls are blocked by CORS,
> so the web version has to go through the `server.js` proxy.
> **Implementation and docs**: Deepseek V4.1 Flash.


### Highlights

- **New song identification on all three targets**: one tap captures 6 seconds, matches the song and drops it into the play queue. On wide desktop it sits at the top of the sidebar, left of the theme toggle; on phones and narrow windows it is in the top bar
- **Fixed: identification never worked on desktop**: the Rust command was missing entirely, so every attempt ended in "unknown command: audio_match"
- **Fixed: Windows desktop never fell back to the microphone**: when system loopback captured nothing it just failed; it now switches capture path based on the failure kind
- **New: status-bar lyrics follow playback state**: nothing lingers at launch, lyrics appear only while playing, and pausing shows a notice that clears after 3 seconds
- **Fixed: switching to a song without lyrics left the previous song's line on the status bar**
- **Fixed: Android identification could become permanently unusable after a suspended permission dialog**

### Fixes

- **Fixed: Android identification could spin forever** — the authorization timeout was installed after the step it was meant to guard, so it never fired
- **Fixed: desktop had no cap on upstream response size**, so a bad response could crash the app mid-playback
- **Fixed: the Android update download only validated https on the first hop**; redirects were unchecked
- **Fixed: changing the theme or lyric size re-summoned an already-dismissed status-bar lyric window**
- **Fixed: song titles returned by identification were translated as UI copy in the English UI** (a match for "全部 · 深" showed as "All · Dark")
- Identification parameters are now validated identically on all three targets: `duration` must be 6, `sessionId` rejects dashes-only values
- Fixed status-bar lyrics going stale on lyric-less songs, and freezing on the last line after pause

### Tests and guardrails

- JS tests 260 → 307; Rust unit tests 21 → 38; `cargo fmt --check` clean
- New checker section [K]: a referenced file must exist **and be in the git index** — this guards against "the release package is missing a whole feature while every check is green"
- New skip threshold in `tests/run.sh`: silently skipped assertions now fail instead of looking green
- New `tests/statusbar-lyric.test.js` (16 tests); `tests/recognize.test.js` 17 → 28

### Credits

- [userZheng686/wyySongIdentify](https://github.com/userZheng686/wyySongIdentify) (MIT) — the fingerprint computation in `app/vendor/afp.js`
- [MelodyYuuka/NeteaseCloudMusic-Audio-Recognize](https://github.com/MelodyYuuka/NeteaseCloudMusic-Audio-Recognize) (LGPL-2.1) — the upstream source of `afp.wasm`, used by dynamic loading; see the README

---

## 1.4.0 details (technical record)

### All three targets (shared frontend / build chain)

- **New song identification**: a button to the right of Search in the top bar (hidden on desktop, see
  below). One tap captures 6 seconds of audio, builds an audio fingerprint, sends it to NetEase, and
  the matched song goes straight into the play queue. A miss reports "couldn't catch that, try again";
  permission / capture / network failures each get their own wording
- New files: `app/js/recognize.js` (capture + fingerprint + submit, 232 lines),
  `app/vendor/afp.js` (fingerprint engine), `app/vendor/afp-wasm.js` (inline wasm loader)
- 13 new i18n entries (every string in the identification flow has an English translation)

### Credits

The new song-identification capability builds on two open-source projects. Thank you:

- [userZheng686/wyySongIdentify](https://github.com/userZheng686/wyySongIdentify) (MIT) — the
  fingerprint computation in `app/vendor/afp.js` comes from here; this project made only three minimal
  changes (blob-URL recognition, a URL injection point, explicit export). See that file's header
- [MelodyYuuka/NeteaseCloudMusic-Audio-Recognize](https://github.com/MelodyYuuka/NeteaseCloudMusic-Audio-Recognize)
  (LGPL-2.1) — the upstream source of `afp.wasm`. It is used by **dynamic loading**: the wasm binary
  is inlined as base64 and decoded into a blob URL at runtime, not statically linked with this
  project's code. Source and licence are stated both in the README and in the source file headers

Thanks to both authors for packaging NetEase's official identification capability into a reusable form.

### Server

- **New `audio_match` command** forwarding to `interface.music.163.com/api/music/audio/match`.
  It does **not** use weapi (plain form, no encryption, no user cookies), so it has its own
  `audioMatchPost()` instead of reusing `ncmPost()` — the latter would encrypt the body into
  something the upstream cannot read
- New `assertAudioMatchPath()` in `server-security.js`: the identification path is a **constant**, so
  it gets its own exact-string check rather than reusing the `/weapi/` prefix regex
- Request/response size limits, stream-abort handling and the hard timeout are all reused from the
  existing code (same strictness as `ncmPost`)

### Android

- **New `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` permissions**, plus a
  `WebChromeClient.onPermissionRequest` implementation — WebView's `getUserMedia` **never raises the
  system permission dialog itself**; without that method the default is deny, which shows up as
  "the system says the app has microphone permission but the page says it doesn't". The full
  three-step handshake is now wired: runtime permission → hold the `PermissionRequest` → grant/deny
  in the callback
- Only `RESOURCE_AUDIO_CAPTURE` is granted; camera and other resources are always denied
- **`NeteaseClient.audioMatch()`: the Java side sends the identification request itself**. The first
  cut missed this — the frontend decided "web version only", so on a real device every tap reported
  "song identification is available on the web version only". Java now calls
  `interface.music.163.com` directly (plain form, no cookies, outside `REQ_LOCK`, Origin/Referer set
  to the upstream itself), so no server proxy is needed
- The top-bar icon is now a **microphone with sound waves** (the first cut's crosshair-like glyph
  didn't read as "identify a song")

### Desktop

- **Song identification now works on desktop** (added in 1.4.0): neither desktop WebView can capture
  audio from the page — WebKitGTK on Linux reports "no device was found amongst 0 devices" (it
  enumerates devices through GStreamer's `GstDevice` and cannot see PulseAudio's monitor sources),
  and WebView2 on Windows has a microphone but no loopback API. Capture therefore moved to Rust
- New `desktop/src-tauri/src/audio_capture.rs`: **system loopback first, microphone as fallback**
  - **Linux**: `parec` records the PulseAudio monitor source and emits 8 kHz mono s16le directly
    (measured: exactly 48000 samples in 6 s, peak matching the source signal). `cpal` is not used:
    it has no loopback API on Linux and would add a `libasound2-dev` build dependency for users
  - **Windows**: loopback is not yet verified on real hardware (the dev machine is Linux); it
    currently returns `Unsupported` explicitly and falls back to the page-level microphone, rather
    than shipping something that looks like it works but never gets data
- New Tauri command `audio_capture` (declared `#[tauri::command(async)]`; without `async` the UI
  would freeze for 6 seconds)
- Why **loopback first** rather than microphone first: loopback records the exact digital signal the
  system is playing (zero loss, zero ambient noise), while a microphone records sound in the air
  (ambient noise, and low levels once AGC is disabled). Evidence: on Android, identifying a song the
  phone is playing out loud gets the mic gain suppressed by the system and recognition suffers —
  loopback has no such problem. A microphone only wins when identifying an external source
- `bridge.js` gained `captureAudio()`; `recognize.js` split into `desktopListen()` (Rust capture) and
  `webListen()` (page-level microphone)
- New string "Nothing is currently playing" — when nothing is playing, loopback records silence, and
  this tells the user to start playback instead of showing a generic "no match found".

### Build / CI / docs

- The command-table checker gained a three-platform consistency check for `audio_match`
  (**not an exemption** — the first version added an exemption, which the closing review revoked
  because every one of its reasons had been disproven by the code; see B-1/H-1)
- `sw.js` SHELL gained the three new files (the section-F manifest check watches this; changing only
  `index.html` turns it red)
- Single version source `version.json` → 1.4.0 / 140

### Review history

> 1.4.0 went through **two** external reviews. They belong together: the first found 30
> problems (and they were fixed), the second specifically re-checked those fixes and found
> that **the fixes themselves introduced new problems** (24 items).
> Original reports live in `docs/code_review_record/` (git-ignored, see .gitignore).

### 1.4.0 closing-review fixes (`docs/code_review_record/代码审查_1.4.0.md`, 30 items)

> In one sentence: **the real problem in this release was not the quality of the identification
> implementation (capture, fingerprint and forwarding were all measured) — it was that "the same
> capability claim was spread across four places and nobody checked whether they agreed."**
> The frontend said desktop works, a `netease.js` comment said the desktop button was hidden,
> the Rust command table said the command did not exist at all, and the checker exemption said
> "missing two implementations is by design" — each self-consistent, all four wrong together,
> with CI 260/260 green. Fixes by severity:

#### Three blockers

- **B-1 Desktop identification failed 100% (`audio_match` entirely missing on the Rust side)**
  - Root cause: on desktop `Netease.mode` is always `'native'` (the bridge defines a `netease`
    method), so the request lands on Rust — which had no `audio_match` in its command table. The
    user waited 6 seconds for a successful capture, then saw
    "identification failed: unknown command: audio_match".
  - Fix: new `"audio_match"` arm plus `audio_match_post()` in `desktop/src-tauri/src/netease.rs`
    (plaintext form, **no Cookie**, separate host `interface.music.163.com`), with parameter
    validation aligned field by field with Java / `server.js`.
  - Also promoted the Rust endpoint to an `AUDIO_MATCH_HOST` + `AUDIO_MATCH_PATH` constant pair and
    added `AUDIO_MATCH_PATH` on the Java side (which previously inlined the literal) — with all
    three platforms shaped the same way, the checker can extract and compare them with one rule.
- **B-2 Identified song names were translated in the English UI**
  - Root cause: 1.3.8 fixed the `SKIP_SEL` protection for player-page titles, but the identification
    success toast travels a **brand-new path**: a remote song name is interpolated into the toast
    description, and `#toasts` is not in `SKIP_SEL`. In English, "全部 · 深" became "All · Dark"
    (reproduced under jsdom).
  - Fix: `toast()` gained a fourth parameter `descIsData`, passed as true by **the one**
    identification-success call site only.
  - Why not the report's suggestion (skip the whole container or mark every desc): `toast()` has 131
    callers and the vast majority of their descriptions are **UI copy** ("One moment, starting
    playback"), so a blanket skip would drop all of them back to Chinese — a regression verified
    by experiment.
- **B-3 Windows "claims a microphone fallback, never falls back"**
  - Root cause: Rust's loopback→microphone chain only covers a microphone Rust itself can provide;
    Windows `capture_microphone()` deliberately returns Unsupported (its comment says the
    microphone goes through the web layer), pushing the second fallback onto the frontend — and the
    frontend's `listen()` did `return desktopListen()` outright on desktop. The two halves of the
    fallback never met. jsdom measurement: `getUserMedia` call count = 0.
  - Fix: `listen()` now decides by structured `kind` — only `unsupported` / `tool-missing`
    (this machine cannot get audio at all) switch channel; `silent` / `no-data` / `timeout` are
    business outcomes, and retrying would only make the user wait another 6 seconds.

#### High (5 fixed)

- **H-2 Wrong capture-source copy on desktop**: "Listening… bring the music closer to the microphone"
  is wrong on desktop (it captures system output; moving closer is useless and only adds ambient
  noise). Now branched on `Recognize.desktopCaptureReady()`.
- **H-3 The i18n coverage test never scanned `recognize.js`**: the sample list was **hand-written**,
  so any new file was invisible, and three error strings surfaced in Chinese in the English UI while
  CI stayed green. Now it discovers `app/js/*.js` automatically, plus a meta-test that forbids
  returning to a hand-written list. Turning discovery on immediately reported **five** genuinely
  missing entries, all added.
- **H-5 Two Android microphone-authorisation gaps**: (1) `onPermissionRequest` is called by the
  WebView on a **non-main thread**, yet `requestPermissions` was called right there (the file's own
  comment says "some ROMs do this"); (2) after an Activity rebuild `pendingMicRequest` was lost and
  the callback neither granted nor denied, leaving `getUserMedia` hanging to the 30-second backstop.
  Fix: `MAIN.post(...)` onto the main thread, `micPermissionPending` de-duplication, and on a lost
  request a `__rippleMicLost` JS hook resets the UI (**no reload** — that would lose the song that is
  playing), with an `onResume` re-grant as a second chance.
- **H-6 Capture child process orphaned on timeout**: `run_capture()` returned `Err` without killing
  anything, and `child` had been moved into the reader closure, so the main thread held no handle.
  Fix: `Arc<Mutex<Child>>` plus `kill` + `wait` on timeout. Measurement also exposed two deeper
  problems: (1) the first version called `read_to_string` **inside the lock**, so the reader held the
  mutex while blocking and the main thread could not acquire it — the timeout actually took
  **30 seconds**, worse than the original bug; (2) killing the direct child is not enough — the
  `sleep` in `sh -c 'sleep 30'` survives. Final solution: `process_group(0)` plus `killpg` to take
  down the whole subtree.
- **H-7 Error classification by Chinese regex**: `/采集|音频|麦克风/i` fails in both directions —
  "unknown command: audio_match" matches nothing, while an upstream "audio interface error" would be
  misfiled as "no audio captured". Worse, the regex runs against **translated** text, so it is
  entirely dead in the English UI. Fix: `captureError()` attaches `kind` to the Error and `app.js`
  branches on `kind`.

#### Confirmed but left as debt

- **H-4 Three-platform translation drift** ("Next track" in the web UI vs "Next" in native): needs a
  single terminology source; tracked in the handover document.
- **M-1 / M-3 / M-7 / M-9 / M-12 / M-5 fixed**: Java 8 MB response cap; update URLs forced to https;
  loopback that succeeds but is silent now also falls back to the microphone (the typical case is
  playing audio from a phone so the computer can identify it — the old code just reported
  "nothing is currently playing"); `beforeBuildCommand` now runs `build-frontend.sh` (an implicit
  dependency made explicit); a new checker section [J] forbids the upstream path literal in
  `server.js`; and **`tests/recognize.test.js`, 17 cases**, covering the five failure branches, the
  fallback chain and the length contract.

#### Tests and guardrails

- The command-table checker **removed** the `LOCAL_ONLY` exemption for `audio_match` — all four of its
  reasons had been disproven by the code (Java implements it / desktop has capture / native is
  allowed / all three have the constant). It is now back under the A/B three-platform consistency
  check, which also gained a three-platform comparison of the independent-host endpoint
  (measured: deliberately corrupting the Rust path reports only `audio_match`; deleting the Rust arm
  reports "missing Rust implementation" — i.e. **B-1's original scenario is now blocked**).
- New checker section [J]: `server-security.js` is the single source of `AUDIO_MATCH_PATH` and
  `server.js` may no longer contain the literal (verified it catches it).
- `tests/manifest-consistency.test.js`'s temporary-copy list gained the newly needed files (a missing
  file makes the whole section crash with ENOENT and turns assertions into false failures — a hazard
  that test's own comment warns about).
- JS tests 260 → **278 green**; Rust unit tests 21 → **31 green** (new: identification parameter
  validation, the no-Cookie contract, child-process reaping); `cargo fmt --check` clean.

#### Button placement (user feedback)

- The identification button used to live only in the toolbar. On desktop that row collides with the
  window's minimise / maximise / close buttons, and identifying is a "use it in passing" action — so
  it moved to **the top of the left sidebar, to the left of the theme toggle** on wide desktop
  windows; narrow screens / Android keep the toolbar button.
- Both DOM nodes are kept (`#railIdentify` in the sidebar, `#btnIdentify` in the toolbar) and
  **visibility is decided purely by CSS** (`.rail-identify` plus the wide-screen `.topbar .tb-btn`
  rule). JS only decides whether the capability exists (`available()`) — layout and capability
  detection stay separate, which is exactly the lesson from B-1 ("the same capability claim spread
  across four places, each drifting").
- Both buttons share one re-entrancy guard and one loading state (while one spins the other is
  disabled too, otherwise the guard could be bypassed via the other button); `.rail-fold.loading`
  gained its own animation rule, because the sidebar button carries `.rail-fold` rather than
  `.tb-btn` and would otherwise give no visual feedback at all.

#### Docs

- `SECURITY.md` documents `RECORD_AUDIO` / `MODIFY_AUDIO_SETTINGS` and the fact that recording only
  happens for 6 seconds after you tap the button, plus that desktop loopback bypasses the permission
  system entirely; the log-path description now matches reality.
- `README.md` feature list gained song identification; "Java shell (12 classes)" corrected to 17.
- Number drift fixed: `recognize.js` 232/245 lines → the actual 513.

### Second review (`代码审查_1.4.0-2.md`, 24 items, by MiniMax M3.1 Flash)

> The finding this round was that **the previous round's fixes introduced new problems**:
> new files never made it into git, a fallback timer was installed after the step it was
> meant to guard, and a permission flag had no timeout. All three are the same class of
> error — a new guard placed in the wrong spot, or never shipped at all.

#### blocker (1, fixed)

- **N-1 identification hung forever when the microphone prompt was suspended**: the 30-second
  fallback `guard30` was installed **after** `await getUserMedia(...)`, and getUserMedia is
  exactly the one step that can never settle (Android needs the three-way handshake
  `onPermissionRequest` → system prompt → `onRequestPermissionsResult`; break any link and it
  hangs). So the "fail after 30 seconds" fallback **never fired**, the promise never settled,
  the `finally` cleanup never ran, and the button spun forever while staying disabled.
  - Fix: split into an **authorization-phase fallback** (physically before getUserMedia, wrapping
    it in `authGate`) and a **capture-phase fallback** (unchanged position), with a 60-second
    total ceiling; added an `aborted` flag so that if getUserMedia resolves *after* the fallback
    rejected, all tracks are stopped immediately and the stream discarded.
  - **The report's own `Promise.race` suggestion was buggy** (race swallows the loser's later
    completion, which makes "stop the late stream" impossible to implement), so it was not copied.

#### high (5, fixed)

- **N-2 `micPermissionPending` static boolean locked forever** (a regression introduced by the
  previous round's H-5 fix): a boolean has no timeout, and the only normal clear point hangs off
  `onRequestPermissionsResult` — which Android does **not** deliver when the Activity is
  recreated. So the flag stayed true forever → the dedup branch returned early → the system
  permission dialog never appeared again, while the UI said "microphone permission required"
  even though the OS already showed it as granted.
  - Fix: boolean replaced with a `micDialogDeadline` timestamp + 60s window + a
    `micPermissionPending()` predicate; **the `onResume` gate was inverted** (it used to be
    `if (!micPermissionPending)`, but "callback never arrived" is precisely "flag is true" —
    the fallback was blocked by the very failure it was meant to catch); `onDestroy` now always
    denies a pending request, with the flag used only for dedup.
- **N-3 three new frontend files were never `git add`ed → the release package had no
  identification feature at all**: `git archive HEAD` matched none of the three files while both
  index.html and sw.js referenced them. After a clean CI checkout the three `<script>` tags 404,
  `app.js` keeps the button **silently hidden**, nothing errors, and every checker is green.
  - Fix: (1) `git add` all new files; (2) new checker section **[K]**: every referenced file must
    (a) exist on disk and (b) be in the git index. Inputs are fully derived (index.html refs +
    sw.js SHELL + a scan of tests/ + Rust `mod` declarations) with **no hand-written path list**,
    and only that set is checked against the index (not the whole repo, so teammates' in-progress
    files don't trip it). Both layers were verified to go red and name the file, and are pinned by
    2 regression tests — the index layer must `git init` a real index, otherwise it would pass
    "because it isn't checking", which is exactly the N-3 shape.
- **N-4 `__rippleMicLost` reset the button DOM but not the closure's `busy`**: the button looked
  clickable and did nothing. The state machine had split into "visually idle / logically busy".
  Fix: expose the reset through `_identifyReset`.
- **N-5 Rust had no cap on upstream response bodies** (the previous round's M-1 only audited Java):
  `res.text()` reads to the end and allocates it all, while `Client::timeout` bounds a single read,
  not total bytes. Fix: `MAX_RESPONSE_BYTES = 8 MiB` + a generic `read_body_capped<R: Read>`,
  replacing both `res.text()` call sites.
  - **The report's "change both to `let mut res`" was wrong**: `mut` belongs on the parameter when
    passing by value; adding it at the call site produced `unused_mut`.
- **N-6 `webListen()`'s success path had zero coverage**: the fake AudioContext's
  `onaudioprocess` was always null and never fired. Mutation test: changing the 8 kHz sample rate
  to 44100 left all 17 tests **green**.
  - Fix: the fake AudioContext now really emits samples (`feed()` pushes Float32Arrays and
    resolves as soon as 48000 points arrive, without waiting 6 seconds), and the fingerprint engine
    records its input so pass-through is asserted point by point. Plus source-level guards for
    8 kHz / `SAMPLE_RATE=8000` / lo-hi byte order / `÷32768` / fallback ordering / the `aborted` branch.
  - Mutation results: 44100 → fail 2; swapped lo/hi → fail 2; deleted auth fallback → fail 4.

#### medium / low (fixed)

- **N-7 desktop had no microphone permission handling**: added `.on_permission_request(...)`.
  - **The report's advice — "Linux should use Default so GTK prompts" — was wrong**:
    `tauri-runtime-2.12.4`'s own docs (`webview_permissions.rs:148`) say `PermissionResponse::Default`
    on **Linux means Deny**. That advice is the *cause* of "the app asks for microphone permission
    but the OS has no such switch", not the fix. Both platforms now return Allow, in a single branch
    with a comment explaining why it is not split.
  - The report's `|_, kind|` closure signature also does not compile (the real first parameter is
    `Webview`).
- **N-8 tests could be silently skipped (the previous round's M-10 was not fixed at all)**: CI does
  not install jsdom, so 8 critical i18n assertions were skipped (including 3 meta-tests) while CI
  reported `pass 270 / fail 0`, which reads exactly like green.
  - Fix: `tests/run.sh` now captures output and asserts on it, parsing `ℹ skipped N` and exiting 1
    when `> 0`, with an explicit `RIPPLE_ALLOW_SKIP=1` escape hatch. `PIPESTATUS[0]` preserves node's
    own exit code — after inserting a pipe, `$?` is tee's status and always 0, which would mean
    "tests fail but CI reports green". CI conditionally grants the exemption when chromium cannot be
    installed (an environment constraint, not a code defect) while keeping its `::warning::`.
- **N-9 `duration` not pinned / `sessionId` still loose**: all three targets now require `duration`
  to be exactly 6, and `sessionId` rejects dashes-only values (the old regex `[0-9a-fA-F-]{8,64}`
  accepted `'--------'`).
  - **Correction to the review doc**: it claims the fallback sessionId is "32 hex digits"; it is
    actually **27 characters** (8-4-4-8). Off by one would 400 every identification on older devices,
    so the standard UUID regex was deliberately not adopted.
- **N-10 stale log fragments never cleaned (the previous round's M-4)**: a real device still had 94
  of them in `/sdcard/Download`. Added a "runtime log" pool keeping the newest 4 by `DATE_MODIFIED`;
  the criterion is "has a ` (N)` suffix = historical copy", so the suffix-less file currently being
  written never enters the pool (the rename only happens at `insert()`, so this cannot delete live files).
- **N-11 cross-target translation drift (the previous round's H-4)**: 5 sites on the native side
  aligned to the en.js wording (Previous track / Next track / Playback).
- **N-12 three English doc gaps**: en README gained the identification row (8 → 9, matching Chinese),
  the en CHANGELOG numbers and button placement were rewritten to match reality, and en SECURITY
  gained three sentences on microphone permissions (including "desktop loopback bypasses the
  permission system entirely").
- **N-13 / N-14 / N-15 / N-16 / N-17**: three stale "goes through the LOCAL_ONLY exemption" comments
  corrected; two stacked JSDoc blocks in `recognize.js` split; the submit-path capability check merged
  in `app.js` (keeping recognize.js capture-only, avoiding a circular dependency); `UpdateChecker`
  gained `openHttps(URL)` applied to every hop with automatic redirect following disabled; the
  `onDestroy` deny gate fixed alongside N-2.
- **N-18 ~ N-24**: error toast now branches on `e.name` instead of a Chinese regex; `noMatchReason`
  now selects copy by code; 3 more remote-data toast call sites pass `descIsData`; the upstream
  header differences were **verified to be intentional** (Java decompresses itself so it sets gzip,
  Rust lets reqwest do it, and server.js has no gunzip logic so setting it would break JSON parsing
  — unifying them would be a bug); `desktop/README.md` numbers; the dead `SYNC_TARGETS` declaration
  turned into a driving assertion; documentation number drift fixed (Rust unit tests measured at 38,
  `recognize.js` at 643 lines, 23 NetEase commands).

#### Two user-reported issues (the most important part of this round)

- **Status-bar lyrics leaking the previous song**: when playback moved to a song with no lyrics, the
  status bar kept showing the last line from the previous song.
  - Root cause: `syncLyric()` short-circuits the "no lyrics" path with
    `if (!lyricLines.length) { ...; return; }`, and the only bridge call, `pushSbText()`, lives in
    the "has lyrics" branch below it — so the overlay received no instruction at all and simply kept
    painting the last string it had.
  - Fix: that branch now explicitly calls `pushSbText(true)` with an empty string. It must be forced,
    because `pushSbText` dedups "same line, don't resend" — swallowing the clear would mean not clearing.
- **Status-bar lyric display rules reworked** (user request: "don't show it even when the setting is
  on and you enter the app; only show it while music plays; when paused switch it to 'Music paused,
  hiding in 3 seconds' and close it after three seconds"):
  - "Don't show at launch": the old `if (S().sbLyric) syncSbOverlay()` put a lyric line on the status
    bar the moment you opened the app if the setting was on. Startup now shows nothing but explicitly
    tears down a leftover window (the native overlay is a system-level window and does not disappear
    when the app is killed).
  - "Only while playing": `applySbOverlay` gained a `wantWindow` gate.
  - "Hide 3 seconds after pause": **the countdown must live natively**. The typical scenario is
    pausing from the notification shade while another app is in front — the web view is in the
    background, and `MainActivity.setWebPlaying()` calls `web.pauseTimers()` 1500 ms after pausing,
    freezing WebView timers. A JS `setTimeout(3000)` therefore **never fires** and the overlay would
    sit on "hiding in 3 seconds" forever. The main path is the native `hideLyricOverlayAfter(3000)`
    (main-thread Handler, unaffected by the freeze), with the JS timer only as a fallback. The native
    side is generation-guarded: `show()` increments `hideGen` at the top, so stale hides are void.
  - **Two bugs of my own were caught by real-device testing**: (1) `stopSbOverlay`'s
    `if (_sbHidden) return` early exit skipped the three state flags too (after the second hide they
    stayed stale → "the overlay comes back but stops colouring"); (2) `wantWindow` depended on playback
    state, so **opening the switch while paused never created the window at all** (proved by the log
    showing `ready=0 notReady=N` forever while the setting read "On"). The fix is to separate "should
    it be **shown**" from "has the window **object** been created".
  - **One more stale hide flag was found**: both "status bar lyrics" rows in `index.html` carried
    `data-desktop-hide`, justified as "depends on the LyricOverlay window + SYSTEM_ALERT_WINDOW, which
    desktop cannot grant" — but desktop has had an equivalent since 1.3.x (bridge.js → a Rust
    always-on-top window, which needs no permission at all). The consequence was that desktop users
    **could not see the switch**, so the feature effectively did not exist. The flag was removed and a
    guard assertion added.
  - New `tests/statusbar-lyric.test.js` with **16 tests**, each mutation-verified.

#### Testing lessons from this round

- **Tests must cover the path users actually walk.** `webListen()` is the main path on Android and the
  web, yet 17 tests had zero coverage of its success path — sample rate, byte order and duration, the
  three values that decide success, were all unasserted.
- **Meta-tests should guard shapes, not behaviour.** Hand-written file lists drift (H-3), regex on
  message text drifts (H-7), and `if (false && ...)` leaves the string present while the branch never
  runs (the N-8 skip gate was caught this way by its own mutation test). Assertions need to require
  that the path is actually reachable.
- **Green does not mean working.** N-3's three files were absent from the git index: local development
  was perfect, every check was green, and the shipped package had no feature.


---

## 1.3.9 — Sixteenth Version

> **Basis**: three things. (1) On a stripped Windows 11 install the owner reported "the lyric overlay
> won't open, and a cmd black box pops up" — investigation confirmed the WebView2 Runtime *is* installed
> (registry `pv = 157.0.4341.42`) and the main window renders fine, so the failure is not the runtime,
> it is the lyric window's own creation path plus an error that was being discarded.
> (2) Two third-party reports: MiniMax M3.1's `代码审查_1.3.8.md` (53 items) and Seed 2.1 Pro's
> `Ripple_1.3.8_Linux实测锐评.md` (9 items). **Both were re-checked line by line against the source**;
> every reproducible item was verified locally. Items that turned out to be wrong or already fixed
> (e.g. B-2 fixed in the previous round, M-5 already had a two-way comparison) were not re-addressed.
> (3) On 2026-11-27 the owner sent two more Windows screenshots showing two "hugging the window edge"
> gaps: the time + weekday in the titlebar sat too close to the top edge, and the comments / details /
> download buttons at the bottom of the player sat too close to the bottom edge. Filed as pending then,
> fixed together in this release (see "Desktop").
> **Acceptance**: the desktop build was run end to end on a local Linux box (Xvfb + software rendering),
> so the desktop fixes carry end-to-end evidence for the first time instead of only a green compile.
> **Implementation and docs by**: Deepseek V4.1 Flash.

### Shared (frontend / build chain)

- **Fixed track titles and lyrics being translated in the English UI** (review B-1 / B-1a):
  `i18n.js`'s `walk()` returned early on text nodes via `translateTextNode` **without going through
  the `inSkip()` prune** — and `el.textContent = X` produces a *childList* mutation, which takes
  exactly that branch. So "全部" became `All` and "深" became `Dark`, i.e. song titles, artists and
  lyrics were replaced by English words. Also added the missing `#dockTitle` / `#dockArtist`
- **Fixed static labels being wrongly protected** (review H-8): `.c-k` in `SKIP_SEL` holds UI labels
  ("歌单"/"收藏"), not remote data, so the whole subtree was skipped and the home-card badge stayed
  Chinese forever in the English UI
- **Fixed the lyric blur layer never being removed after auto-downgrade** (review H-1): `perf.js`
  dispatched `ripple:perf` on `window` while `app.js` listened on `document` — DOM events only bubble
  upward, so that path never fired and dozens of `filter:blur` layers survived the downgrade
- **Fixed Service Worker deleting old caches on a partial install** (review H-2)
- **Fixed offline first-open white screen** (review M-1): `caches.match` resolves to `undefined` on
  a miss, and `respondWith(undefined)` throws a TypeError
- **Fixed restart returning to the previous track** (review H-5): the progress key is throttled by
  12 seconds while the full save is immediate, so the two disagree; on load the stale key won
- **Fixed tracks with `id: 0` being silently dropped** (review H-6)
- **Fixed "1.2 万 likes" in the English UI** (review H-7)
- **Fixed animations still waiting 300ms under reduced-motion** (review M-2)
- **Fixed blob URLs never being freed after clearing the library** (review M-3)
- **Fixed `mapPlaylist` blowing up the whole list on a single null** (review M-4)
- **Fixed the overlay not receiving new parameters after a language switch** (review M-7)

### Desktop (Windows / Linux share the same code)

- **Fixed the cmd black box on Windows**: added
  `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`; release builds are now
  GUI-subsystem and no longer ship a console window
- **Falls back to an opaque window when the transparent one cannot be created**: stripped Windows
  builds often remove DWM, so a `transparent(true)` window fails outright. We now try the transparent
  window first and, on failure, retry with an opaque one (dark background) — slightly less pretty,
  but it **works**. Only when both attempts fail is it a real failure
- **Fixed the lyric window failing with "not a single trace left"**: `ensure_lyric_window(...).is_ok()`
  threw away `Err("failed to create lyric window: {e}")` — including the real system error code.
  Replaced with a `match` that, on failure, writes a log line (`[LYRIC]` prefix, with the platform)
  and emits a `lyric-window-error` event
- **Failures are now visible to the user**: `bridge.js` listens for that event and shows a `warn`
  toast with the reason, pointing at "Me → App log". This toast is exempt from the in-app
  notification switch, because an error must always be reported
- Extracted `log_line_at()` so Rust code itself can write to the log (previously only the
  `log_write` command could)
- **Fixed "every request times out and the titlebar minimize/close stops responding"**
  (owner-reported P0 on Windows 11): the network worker pool had only **2 threads**, and combined with
  the serialized `Client` lock it degenerated into **a dead IPC channel** — `netease` returns
  immediately and pushes the result back asynchronously, but that push goes through `win.eval` on a
  worker thread; with a 25s per-request timeout and `status` issuing 4 sequential posts (100s worst
  case), two workers fill instantly and **every** later task — including the titlebar minimize click —
  queues behind them. Three fixes together: pool 2 → 8 (resource isolation — one stuck long task must
  not starve a click), per-request timeout 25s → 12s plus a separate 6s `connect_timeout`, and result
  delivery failures are logged as `[IPC]` instead of being swallowed by `let _ =`
  (previously "the result never reached the page" and "the network timed out" looked identical)

- **Fixed the real root cause of "not a single song will play on Windows": requests were serialized
  behind one global lock** (measured in this release): the previous round only enlarged the pool and
  shortened the timeout, but never removed the queueing — `Arc<Mutex<Client>>` wrapped the whole
  `c.call()` in a lock, so a bigger pool just meant more threads queueing for the same lock.
  Local measurement: one `song_url` takes 0.13s; 8 of them through that lock take **0.92s** (nearly
  the sum), while 8 concurrent without the lock take **0.51s**. On a weak network a single request is
  3~5s, so a dozen boot-time commands queue up to 30~50s — the frontend's 25s budget then reports
  "request timed out (song_url)", and the user sees "no song will play". Fix: `Client` became a
  cheaply `Clone`-able value type (`reqwest::blocking::Client` is thread-safe and truly concurrent);
  only the cookie is shared via its own `Arc<Mutex<CookieJar>>`, with the critical section reduced to
  the purely in-memory "snapshot / merge Set-Cookie" steps — it never wraps network IO
- **Extracted the cookie-merge rules into `CookieJar` with 7 new unit tests**: that logic used to sit
  inside `post()` and could only be verified indirectly by running a whole command and checking the
  login state, which offline CI cannot do. Extracting it immediately caught a real bug — replacing a
  same-name key by "remove then append" reordered the jar, so **every response looked changed** and
  triggered two pointless disk writes (NetEase sends Set-Cookie on almost every response). With
  in-place replacement, `merge()` only persists on a real change
- **`BARS: no native bridge` no longer floods the log**: the desktop build has no system status bar by
  design, not by failure, yet it wrote a line on every `applyTheme`/`renderAll`/`paletteFor` call —
  in the owner's 2026-11-27 Windows log dozens of noisy lines squeezed the real error into a few.
  Now it is logged once
- **Results now go only to the webview that issued the command** (cleanup of this release's
  intermediate H-12 state): the first version broadcast every result to **all** webviews, judging
  that "one extra delivery is a harmless no-op". Measurement disproved that — a local 30-second
  startup log contained 13 `API: received an ownerless callback (probably timed out)` lines, all
  produced by the broadcast. The command now takes `webview: tauri::Webview`, which the framework
  fills in with the caller, and replies only there; the frontend's ownerless-callback log is also
  capped (first 5 verbatim, then counted)
- **Fixed the lyric window position being reset on every change** (review H-3): on desktop
  `sbX/sbY` is always `-1` (the position lives only on the Rust side and never flows back), while
  `want_reset` treated "received a negative number" as "reset to default" — so changing a colour
  reset it too. Now it requires both "received negative" **and** "no valid position yet", and the
  state is seeded from `lyric-pos.json` first (otherwise the guard stays -1 and the check degenerates)
- **Fixed the search fallback criterion disagreeing with the other two ends** (review H-4):
  `netease.rs` only checked "is there a result.songs", missing the `code != 200` half that both
  Java and Node have. When upstream rate-limits with `{"result":{},"code":200}` the desktop build
  wrongly fell back to the legacy endpoint — so at the same moment the APK returned an empty result
  while the desktop returned a different set
- **Narrowed the window permission surface** (review H-9): `capabilities/*.json` used
  `core:default`, which grants all default permissions of every core plugin —
  `core:path` / `core:image` / `core:tray` / `core:menu` and more — to both windows,
  none of which the project uses. Now listed explicitly, with a checker assertion so it cannot regress
- **Moved 14 Tauri commands off the main thread** (review H-17): `log_write` fired on every front-end
  `Log.add` (95 call sites) and the per-frame lyric pushes all contended on the main thread.
  Now `#[tauri::command(async)]`, and the first `Client` construction moved into the thread pool
- Fixed a wrong `rust-version` declaration, removed the never-registered
  `tauri-plugin-shell` dead dependency, and stopped `open_external` from rejecting valid URLs
  that contain `%`
- **Fixed the titlebar and the bottom of the player "hugging the window edge"** (the owner's 2026-11-27
  Windows screenshots): both had the same root cause — `.topbar`'s padding-top uses `var(--safe-t)`
  and `.np-actions`'s padding-bottom uses `var(--safe-b)`, and those two variables mean "the height
  taken by the **system** status bar / gesture bar". On a phone they hold real values (the APK rewrites
  them with measured insets); on desktop **both are 0** — there is no status bar and no gesture bar —
  so the breathing space the system chrome used to provide vanished entirely and the content sat
  against the window edge. The compensation lives on the desktop side (`bridge.js` sets
  `data-plat="desktop"` on `<html>`, and `:root[data-plat="desktop"]` tops `--safe-t` /
  `--safe-b` up to 18px each); it is **not** hardcoded padding in the shared CSS, because `app/`
  is shared by all three platforms and a fixed value there would give Android "real status bar height
  + the new value", i.e. double padding. The numbers were measured: 15px at the top and 13px at the
  bottom before, which visibly hugged the edge; with 18px added they measure 19px / 19px
- **Fixed "check for updates" inverting new and old**: the desktop path fetches the GitHub Release and
  compared with `ver !== cur`, a string comparison — with 1.3.9 running locally and only v1.3.8
  published it still popped "a new version is available", printing "current 1.3.9 → latest 1.3.8",
  which is visibly wrong; and further ahead, going from 1.3.9 to 1.3.10 would be judged "no new
  version" by lexicographic order. Now compared per numeric segment (missing segments count as 0), and
  the prompt only appears when the remote version is **actually newer**

### Android

- **Fixed the log shattering into dozens of fragments** (review B-3): `PublicFile` used
  `OWNER_PACKAGE_NAME` to decide "is this a file I wrote earlier", but that column only exists from
  API 29 and many ROMs return null even for their own files — so every write did an `insert` and
  MediaStore renamed it to `Ripple-log (1).txt`… **on a real device this had already accumulated
  32 Ripple-log files and 101 Ripple-crash files**, so opening "Downloads" to troubleshoot showed
  nothing but a pile of sub-100-byte fragments
- **Fixed settings changing themselves after closing the overlay** (review M-9): the user drags the hue
  wheel in the style page and taps ✕ within 120ms; the already-queued style push still ran and wrote the
  colour of a **closed** overlay into settings and to disk
- **Fixed background playback being killed by the app itself** (review M-14 / M-15):
  `onDestroy` unconditionally called `stopService`, and the idle check killed the service 5 seconds
  after the Activity was reclaimed — but `onDestroy` does not mean "the user quit". Now it distinguishes
  "user really exited" from "system reclaimed the Activity while still playing"
- **Unified version handling onto the single parser** (review B-4 / H-12): two workflows, one test and
  the **write path** of `sync-version.sh` all used the wrong "read the first `version =` in the file"
  criterion, while the correct `scripts/version-facts.js` (section-aware `[package]` lookup) was
  **never called by CI**. Verified with an adversarial sample: put a `version` line before
  `[package]` and both workflows still went green before the fix

### Linux

- **Added GStreamer decoder packages to the deb recommendations** (Linux report P0): previously only
  `libwebkit2gtk-4.1-0` / `libgtk-3-0` were declared, so on a minimal distro the symptom was
  "opens, browses, then reports a dead source the moment you press play" — **and that message points
  the user in exactly the wrong direction**. Changed to `Recommends` (not `Depends`) so lightweight
  users are not locked out
- **Split the blanket "the source may have expired" message** (Linux report P1): `MediaError.code`
  is actually distinguishable — 2 network, 3 decode, 4 source unavailable / unsupported format.
  Everything used to be reported as "source expired", so users assumed the track was taken down when
  it might have been the network or a missing codec
- Shares the same Rust and frontend as Windows, so it benefits from all the desktop fixes

### Build / CI / guardrails

- **CI finally verifies the desktop build**: added `main` to the push trigger of
  `desktop-build.yml` (desktop changes on main **never ran** desktop CI before, so the last change
  before a release was completely unverified)
- **The 2 karaoke layout tests no longer skip silently**: they depended on a hardcoded local path
  `/opt/chrome/...` and were skipped wholesale when CI lacked it — yet they are the only regression
  guard for those two 1.3.8 fixes. Now `CHROME_PATH` can override it and CI installs a browser
- **`build-apk.sh` works on macOS**: `mapfile` needs bash 4.0+ while macOS ships 3.2, so following
  the docs failed outright — and the error (`javac: no source files`) had nothing to do with the cause
- **Aligned the two build paths**: `build.gradle` had `noCompress 'mp3'`, `build-apk.sh` did not
- **Guardrails**: exemptions must carry a reason, the version-copy list in docs is compared both ways,
  native i18n sampling switched from a hand-written list to directory scanning (with a meta-test
  asserting full coverage), and `capabilities` may no longer use `core:default`

### Server

- **Fixed inconsistent CORS handling** (review H-10): the `json()` helper hardcoded
  `Access-Control-Allow-Origin: *` and was used by the 413/500/400 paths, while the normal 200 path
  echoed `req.headers.origin`
- **Added security response headers** (review H-11): static assets carried no
  `X-Content-Type-Options` / `Referrer-Policy` / `X-Frame-Options`.
  (`csp` stays `null` — the 1.3.5 trade-off is not being overturned)
- Fixed the upstream body limit being measured in UTF-16 code units instead of real bytes
  (a 16MB limit could actually consume 48MB of all-Chinese text)

---

## 1.3.8 — Fifteenth Version

> **Basis**: two issues reported by the owner — (1) tapping the status-bar lyric only ever opened
> an in-app sheet, so it was useless while other apps were in front; (2) the collapse animation of
> the player lyric did not match the expansion. Also specified that release notes should list only
> what changed, not long essays.
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.

### Shared (frontend / build chain)

- **Player lyric collapse is now the exact reverse of expansion** (same curve, same duration;
  the three-line view and the full view cross-fade)
- **Fixed karaoke fill "pausing for a second after each line change"**: the gradient percentage was
  painted across the full-width row while the text was centred, so the first and last 37% landed on
  empty space (both surfaces; the full view also had to work around translations widening the row)
- **Fixed the cover "jumping in and twitching bigger"**: the collapse animation was misread as a
  settled layout, so a collapsed container height was measured and written as the new cover size
- **Release notes are now a plain summary**: only what changed, no artifact table, no SHA-256
- Release-note extraction moved out of CI awk into `scripts/release-notes.js` — runnable locally, with tests
- Version 1.3.8

### Android

- **New native control bar for the status-bar lyric**: tap in place, no jumping back to the app
- Bar: lock / previous / play-pause / next / style, plus an ✕ to turn the lyric off
- Style page: 8 preset colours, a draggable hue bar, and T+/T- for size, applied immediately
- **The card background is draggable too** (previously only the lyric text itself could be moved)
- Fixed **the card growing wider on every open and being pushed off screen** (the padding top-up was
  accumulating)
- Fixed **the lyric "popping out from the top-left corner"** when closing or locking (padding was
  cleared before the window moved, leaving one frame misaligned)

### Windows

- No changes (no desktop code touched in this release)

### Linux

- No changes (shares the same Rust and frontend as Windows; untouched here)

---

### 1. Status-bar lyric: the control bar moved to native (Android)

**Symptom** (owner's words): with the overlay unlocked, tapping it opened a web bottom sheet —
but in the situation where the feature is actually used (listening while another app is in front),
that sheet is invisible.

**Why it did not work before**: `__rippleLyricTap` called the web-side `openSbTune()`, a bottom
sheet inside the app. Tapping the status-bar lyric means the WebView is necessarily in the
background, so the real effect was "bring Ripple to the foreground, cover half the screen, and let
the user find the right row themselves". The interaction path contradicted the requirement.

**Now**: the panel is drawn by `LyricOverlay` itself — it already is that overlay window, so it can
add content without bringing the app forward.

- The lyric does not move; the card grows around it. The root container always carries the same
  12/28/12/10dp padding (18dp rounded translucent background); closing the panel just hides the
  background and the buttons — **the window geometry never changes**, so nothing can jump.
- **The card background is draggable too** (previously only the lyric text itself): background and
  lyric share the same drag semantics, both anchored on the lyric position.
- The button row adapts through four tiers (single row → tighter margins → two rows 3+2 → smaller
  icons), and never moves the window to fit on screen.
- All icons are self-drawn (`GlyphButton`, Canvas + Path), no emoji and no Unicode symbols: font
  fallback differs across ROMs, so the same "⏸" renders as a colour emoji on one device, a thin
  line on another, and a tofu box on a third.
- The hue bar is self-drawn too (`HueBar`): an HSV gradient with a dot marking the current colour.
- Auto-collapse after 8 seconds of no interaction, so the window never sits on top of other apps.
- Drag coordinate conversion: `onMoved` must report the **lyric** position, not the window origin —
  otherwise every open-drag-close cycle would shift the saved position by one padding step.

**Two on-device bugs fixed in this release** (both introduced by the first 1.3.8 build):

1. **The card grew wider on every open and was eventually pushed off screen.** The first build kept
   the buttons visible when the card extended past the right edge by adding the overflow width to the
   left padding — but that code lived in `reanchorPanel()`, which layout callbacks fired repeatedly,
   so `padL` only ever grew. Device log: `padL += 149px` twice in a row → `pad = 334` → another
   `+19+19` → `410`, pushing the window origin to `x = -652` on a 1258px-wide screen.
   **Conclusion: any padding that changes always produces a visible jump; that path is wrong.**
   Padding is now a constant, and `padL +=` or `padL = 0` anywhere is a bug.
2. **The lyric "popped out from the top-left corner" when closing or locking.** The first build had
   `closePanel()` call `applyPanelChrome(false)` (clearing padding) before `lp.x = lyricX` (moving the
   window); for one frame padding was zero while the window was still at the old origin, so the
   content drew in the top-left corner. Closing now only hides content and touches neither padding
   nor `lp`, so that frame cannot exist.

### 2. Lyric collapse animation (shared)

**Symptom** (owner's words): "the collapse animation of the lyric should be the same as expansion
but reversed; right now it is a different animation and looks off".

**Root cause is not a mistuned curve — the collapse animation did not exist**:

- Expansion: `.np.expanded .lyric` carries the `lyricIn` keyframes, a 0.3s fade-in;
- Collapse: removing `.expanded` returns `.lyric` to the base `display:none` —
  **instant disappearance, no transition.**

So within the same second: the cover slides back over 0.3s, the title slides down over 0.3s, and
the whole lyric block vanishes in one frame. Two rhythms that do not match read as "collapse is a
different action".

**Fix**: on collapse, add `.np.collapsing` first so `.lyric` stays `display:block` and runs
`lyricOut` (1 → 0, **the same `--dur-ani` / `--ease-inout`**), then remove the class when the
animation ends. The two directions are now strictly inverse:

| | Three-line lyric | Full lyric |
|---|---|---|
| Expand | gone on frame 0 | 0.3s fade-in |
| Collapse | appears at the end | 0.3s fade-out |

Two details:

- The cleanup timer reads the **actual milliseconds** of `--dur-ani` instead of a hard-coded 300.
  The "animation speed" setting scales that value down; hard-coding would leave the class on for
  twice the animation length, so tapping expand again would feel stuck.
- No collapse animation while the player page is closing (`closeNP` has already removed `.open`):
  the page is sliding down over 0.52s, and an inner 0.3s fade-out would make the three-line lyric
  flash into view for a frame in the middle of that slide.

### 3. Release notes list only what changed (build chain)

The owner asked for this shape, without long essays and without repeating the install instructions
that README already covers:

```
## 本次更新
- new cross-platform feature
- fixed something on Windows

## This release
- ...
```

**How**: the body used to be assembled by 160 lines of awk in CI (table of contents, artifact
table, SHA-256, certificate digest, bilingual `<details>` folding). Now:

- Extraction moved into `scripts/release-notes.js` (plain node, zero dependencies); CI only calls
  it — because the body format is something worth testing, and awk inside YAML can be neither
  tested nor reproduced locally.
- Rules: cut the version section → **keep only what precedes the first `---`** (everything after it
  is detailed analysis and stays out of the notes) → keep only `### ` headings and `- ` list items.
- Still carries `<!-- ripple-version-code: 138 -->`: the in-app update checker compares integer
  version codes (comparing version-name strings misjudges 1.3.10 vs 1.3.9).
- Five hard failures turn CI red: non-positive versionCode, missing versionName, missing version
  section in the Chinese or the English changelog, and an empty summary block. (1.3.5 once shipped a
  release whose versionCode marker was silently empty.)
- `tests/release-notes.test.js` has 12 cases, all with temporary-directory fixtures rather than the
  real changelog text, including a meta-test proving the assertions are not vacuous.

### 4. Not done in this release

- Desktop: no changes (the player-page animation is shared frontend code, so desktop gets it too).
- The native Android panel is **not verified on a real device**. No usable device here; the geometry
  (padding / window-origin shift / onMoved inverse mapping) was derived from the code path and only
  compile-verified. If the panel is offset, start with how `applyPanelChrome` and `applyPosition`
  interact in `LyricOverlay`.
- The web-side `#sbSheet` panel is still there (Settings → "Style ›" opens it); tapping the overlay
  simply no longer triggers it.

## 1.3.7 — Fourteenth Version

> **Basis**: three real-device issues reported by the owner — (1) the status-bar lyric overlay drifts
> in landscape with the app running as a small window; (2) the Windows installer has no language switch;
> (3) native-layer error strings ignore the UI language.
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.

This release is about the sentence **"synced across all three platforms" itself**.
1.3.5 claimed multilingual support everywhere, but that only covered **strings that pass through the DOM**.
Two kinds of strings never do: **error messages** built in native code and rethrown by the frontend
straight into a toast, and the **installer wizard**, which draws its own UI. The first shows Chinese
to English users; the second shows English to Chinese users — opposite directions, same root cause:
**"UI copy" was only ever sampled from the web layer.**

### Shared (frontend / build chain)

- **Installer supports Chinese and English, with a language picker on first run** (Windows NSIS)
- **Native-layer strings are now covered by the i18n test**, plus a meta-test proving it can fail
- Version 1.3.7

### Android

- **Fixed status-bar lyric overlay drift in landscape + app-small-window mode** (the most impactful fix here)
- User-visible error strings in `NeteaseClient` now go through `L10n.t` (including `Illegal API path`, caught by the new test)

### Windows

- Installer language picker (see below); added the `bundle.windows.nsis` block to the Tauri config
- **All desktop native error strings wired into i18n**: 14 calls in `netease.rs` + 5 in `main.rs`

### Linux

- Shares the same Rust and frontend as Windows, so the native error-string fixes apply here too
- The installer wizard is Windows-only (`.deb` / AppImage have none), so Linux is unaffected

---

### 1. Status-bar lyric overlay drift (Android, reproduced on device)

**Symptom** (owner's words): in landscape, position the status-bar lyric overlay where you want it.
Close the app's small window and the lyric jumps back to the centred-below-status-bar spot on the next line.
Reopen the window, and after the current line finishes, the next line returns to the configured position.
It oscillates and never settles.

**Three stacked causes**, each of which looks correct in isolation:

1. `LyricOverlay` uses `getApplicationContext()`. Its `getDisplayMetrics()` describes the **whole device screen**,
   not the area the overlay lives in. In landscape with OriginOS's small-window mode those widths differ,
   so the "centred" default position is computed wrong to begin with.
2. `clampX(posX)` caps at *current screen width − current window width*, and the window is `WRAP_CONTENT`
   (it hugs the text). **The window width changes with every lyric line**, so the cap changes too, and the
   same saved value gets clamped to a different x at different times — that is the direct source of
   "the next line jumps back".
3. The reposition logic in `setText()` only handled `if (posX < 0)` (only "never dragged" re-centres).
   A dragged position **never moved** when the line changed, even though the window width had changed,
   so the right part got clipped off-screen.

**Fix**:

- Screen size now comes from `WindowManager.getCurrentWindowMetrics().getBounds()` (API 30+), falling back to
  `DisplayMetrics` — it reports the **window's usable area**, not the whole device screen
- Restoring a saved position uses the new `restoreX()`: the only test is "is the window's left edge already
  off-screen?", and it **no longer caps by window width**. Valid positions are restored verbatim; only bad
  data gets pulled back
- After a line change, dragged positions are re-fitted too, but always against `posX` (the user's saved value),
  never against the previous frame's `lp.x` — otherwise it drifts one way and gets worse over time

### 2. The installer has no language switch (Windows)

`tauri.conf.json` had no `bundle.windows` block at all, so Tauri's defaults applied:

```rust
let languages = nsis.languages.clone().unwrap_or_else(|| vec!["English".into()]);
data.insert("display_language_selector", to_json(
    nsis.map(|n| n.display_language_selector && languages.len() > 1).unwrap_or(false)));
```

Neither condition was met — one language, no selector. Verified by running `strings` over the v1.3.6
`setup.exe`: `下一步 / 安装 / 完成 / 取消` return **zero hits** in both UTF-8 and UTF-16LE, while
`Next / Cancel / Browse / Complete` are all present.

Now added:

```json
"windows": { "nsis": {
  "languages": ["SimpChinese", "English"],
  "displayLanguageSelector": true
} }
```

Tauri ships `SimpChinese.nsh` (there is a branch for it in `tauri-bundler`'s `get_lang_data`),
so no translation file has to be written by hand.

> **Not verified locally**: this machine is an Android proot environment — it cannot run the NSIS compiler
> or display the wizard. Config validity is covered by Tauri's schema and CI's `cargo tauri build`, but
> **whether the picker actually appears can only be confirmed by a Windows user installing once.**
> This is stated plainly in the known-limitations section of `desktop/README.md`.

### 3. Native error strings ignored the UI language (all three platforms, opposite directions)

The frontend i18n engine only handles the DOM. But one class of strings **never passes through it**:

```text
native Err("song_detail: ids must not be empty")
  → __rippleNativeResult → throw new Error(msg) in netease.js
  → toast('This song cannot be played', e.message) in app.js
```

Android has wrapped 31 such sites in `L10n.t(zh, en)` since 1.3.5. **The desktop side had zero** —
so on the desktop every network error was Chinese even in the English UI. Now fixed:

| Location | Count | Handling |
|---|---|---|
| `netease.rs` | 14 call sites | All via `i18n::t` / `i18n::tf` |
| `main.rs` | 5 call sites | Same (params parsing, state lock, lyric window creation, lyric window title) |
| `NeteaseClient.java` | 3 call sites | Via `L10n.t` (`Illegal API path` reuses one string for three checks) |

New module `desktop/src-tauri/src/i18n.rs`: **no third-party crate** — a few dozen strings and two
languages need no more than an `AtomicBool` plus a `match`, and it keeps the `--offline --locked` build
from pulling in another dependency tree. The language is pushed from the frontend's `setLang` through
`bridge.js` to the Rust `set_lang` command.

> **Known boundary**: the Rust process starts before the WebView, so it cannot read the frontend's
> localStorage at startup. The first error message after a restart may therefore be in the Chinese default.
> The frontend pushes the language again as soon as boot completes, so the rest of the session is correct.
> Documented in `desktop/README.md`.

### 4. The most important part is why the tests did not catch this before

1.3.6's i18n coverage test was green, and its predicate `I.T(s) !== s` was not wrong — the **sample set** was:

```js
const files = [
  'app/js/app.js', 'app/js/store.js', 'app/js/player.js', 'app/js/netease.js',
  'app/js/log.js', 'app/js/perf.js', 'app/js/qrcode.js', 'app/js/lrc.js',
];
```

`L10n.java`, `NeteaseClient.java`, `bridge.js` and `netease.rs` **were not in it at all**. However strict the
predicate is, it cannot see half the code — so the conclusion was narrower than it looked.

Two tests were added:

- `Native layer: user-visible Chinese strings are all wrapped in L10n.t` — scans Java, skipping comments,
  log calls and internal exceptions
- `Native-layer predicate is effective: unwrapped Chinese strings are caught` — a **meta-test** proving the
  first one can actually fail

The second is the key: without it, "assertion passed" may just mean it saw nothing. This test **caught three
untranslated `Illegal API path` strings on the spot**, which are fixed as well.

### 5. One documentation error corrected along the way

When the 1.3.5 changelog said "synced across all three platforms", readers would assume multilingual support
covered the whole UI. In reality: **frontend copy is shared by all three; only Android's native layer was
translated; the installer was not translated at all.** This release spells that out instead of hiding three
different states behind one blanket phrase.

### 6. Known limitations (listed honestly)

1. **Installer language not verified locally** — no NSIS compiler, no Windows environment (see above).
2. **The first desktop error message after a restart may be Chinese** — Rust starts before the WebView (see above).
3. **The Android overlay-position fix was not re-verified on a real device** — no vivo device here; it is derived
   from the code path. That `getApplicationContext().getDisplayMetrics()` differs from the window area is
   documented behaviour, but **how much they differ in small-window mode has not been measured**. The owner
   needs to install once to confirm.

## 1.3.6 — Thirteenth Version

> **Basis**: the 1.3.5 code review report from MiniMax M3.1 Flash
> (`docs/code_review_record/代码审查_1.3.5.md`, 52 items: 2 blocker / 16 high / 16 medium / 18 low).
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.

No new features — a pure remediation release. But almost everything it fixes is a
**guardrail**, not a feature. The most striking items share one trait: read on their own,
each looks fine; put together, they silently stop working.

### 1. The two blockers: the guardrails themselves were broken

**B-1 `[package] version` in Cargo.toml can be stale while three separate checks all report green**

`version` is a legal key in **any** TOML table. The old implementation replaced and asserted
on "the first `^version =` in the file" — the write and the assertion shared one wrong
predicate, so the assertion was tautologically equal to the write. Add any table with a
`version` key above `[package]` and the sync silently writes to the wrong table while the
desktop installer version stays frozen at the old value.

This is 1.3.0's D-02 recurring verbatim. **The real fix is removing the structure that
allows one predicate to be copied into several places**:

- A new `scripts/version-facts.js` is the **single version parser** (Cargo.toml is located
  by `[package]` section, not by first occurrence)
- `android/sync-version.sh` ends by calling it for an **independently implemented**
  re-check — only an independent implementation can catch a wrong predicate
- The checker and CI call the same parser
- The copy list is declared in three places (parser / `SYNC_TARGETS` in the sync script /
  the CONTRIBUTING.md table) and the checker's `[G]` section compares all three;
  any drift turns it red

**B-2 The i18n coverage test claimed "covers every Chinese UI string" while 3 were untranslated in English mode**

The test asserted "this string is in the dictionary", but the real predicate should be
"**the engine actually turns it into different text in English mode**". The two diverge
exactly when a key exists but the whole string never matches — which is what those 3 cases were.
The predicate is now `I.T(s) !== s`, and templated strings are split into static fragments
for checking.

### 2. The most user-damaging item: song titles and lyrics were being translated

**H-1 `SKIP_SEL` only applied on insertion; the `textContent` and `setAttribute` paths bypassed it entirely**

The i18n engine has three DOM-writing paths, and only the first (`walk()`, recursive
insertion) consulted the skip list. Every `textContent = ` assignment in `app.js` (titles,
lyric lines, comment counts) goes through the second, and `setAttribute('aria-label', …)`
through the third — neither consulted it.

Measured effect: any song whose title happens to hit a short dictionary entry
(`全部`/`深`/`浅`/`自动`/`推荐`… several hundred of them) becomes `All`/`Dark`/`Auto` in the
English UI, so **the title shown no longer matches the file being played**. A Chinese lyric
line ending in a matched fragment (` 分钟` → ` min`) would become mixed Chinese/English.

A shared `inSkip(node)` (walking ancestors) now guards all three paths.

**H-2 `translateAttr` never refreshed its cached source text**

The cache was written only once, and the attributes branch had no "this is our own write"
predicate — so business code calling `setAttribute('aria-label', …)` got reverted to the old
translation. In English mode the sidebar toggle's aria-label **read "Collapse" whether the
nav was expanded or collapsed**. That is a real accessibility bug, not just copy.

### 3. The status-bar lyric "unlock" button never worked (introduced in 1.2.3, carried two releases)

**H-14** The overlay stayed permanently locked: it could not be dragged or tapped, and nothing
was logged.

The root cause was a call blocked by an early `return`:

- `show()` **unconditionally** wrote `FLAG_NOT_TOUCHABLE`
- the only code that clears it is `updateLayoutFlags()`, whose call sites all sit **after**
  `configure()`'s `if (!added || view == null || lp == null) return;`
- the frontend calls `configure()` → `show()`, so when `configure` runs the overlay has not
  been `addView`-ed yet (`added == false`) and returns immediately

Corroborating evidence: `setLocked()` has zero callers — when 1.2.3 removed the
`lockLyricOverlay` bridge method it deleted the only runtime path for changing lock state,
and the new path never picked that step back up.

Everything now goes through `flagsFor(locked)`, the same algorithm as `updateLayoutFlags()`,
so the two cannot drift again.

### 4. LAN privilege escalation: default listen address is now loopback only

**H-9** Three factors combined into a complete escalation chain:

1. `listen(0.0.0.0)` → reachable from the whole LAN (and the README explicitly told users to do this)
2. `allowedHosts()` allow-listed every NIC IP → Host validation defeated
3. token issuance only inspected `Sec-Fetch-*` and friends, **headers the client can forge**
4. tokens are bound to the source IP → a LAN device's own token is usable by that device
5. so with the `MUSIC_U` in `.ripple-cookie` it could call `/ncm/like`, `/ncm/comment_add`, `/ncm/logout`

**This is not a read-only exposure like "see the track title" — it is a writable account operation.**

Now: **the default listen address is `127.0.0.1`**, and LAN access becomes an explicit action
via `--lan` / `RIPPLE_LAN=1`; issuance fallback requires a real `Origin` / `Referer`; and a
new IP issuing a token prints a prominent server log line. The "we defend against the LAN"
wording in `SECURITY.md` was rewritten to match the implementation — documentation should
not imply stronger guarantees than the code provides.

### 5. Remaining high / medium / low, summarised

| Item | Problem | Treatment |
|---|---|---|
| H-3 | "Reset to defaults" set `lang` back to Chinese without telling the engine → UI stayed English, save file said Chinese, next launch silently reverted | Language is excluded from reset; `applyLangSetting()` re-translates the page at the end |
| H-4 | `sw.js` `SHELL` lacked `lyricfill.js` → offline first launch got 504, then `LF` was null and threw every 100ms | Added to SHELL + `!LF` guard at the call site + new `[F]` check comparing SHELL against index.html |
| H-5 | `CrashLog`/`RippleApp` version copies were completely outside the checker | Copies went from 4 to 8, cross-checked against the sync script and docs |
| H-6 | Upstream-path consistency covered only 13 of 17 commands | Extraction widened (block slicing, delegation expansion, local-variable paths); assertion now requires every command on all three ends |
| H-7 | The 413 path `req.destroy()` poisoned the keep-alive pool → next request ECONNRESET (measured 26/30) | 413 now sends `Connection: close`; measured **30/30** |
| H-8 | Notification channel names never updated on language switch | Removed the "already exists, return" guard; channels are rebuilt on language change (**and the incorrect "platform limitation" note in 1.3.5 was corrected**) |
| H-10 | Desktop `mediaState` was a fake implementation → settings falsely promised "notification bar / lock screen / headset keys" | Placeholder removed so it degrades naturally |
| H-11 | Desktop was missing 16 bridge methods (including `systemDark` and the whole `log*` family) | Added `systemDark` (desktop "follow system" always resolved to light before) and native file logging; every other method was judged individually and the reasoning recorded in comments |
| H-12 | The lyric window never received command results | Results go to **all** webviews instead of a hard-coded `main` |
| H-13 | Single-instance protection was vacuous (returned true even with a live instance) | Distinguishes "live instance → refuse" from "stale lock → take over" |
| H-15 | `delete()` before reading `length()` → the byte count in the error was always 0 | Read first, then delete |
| H-16 | Error logs in the Downloads folder still crowded out real crash reports | Separate prefix and separate quota for error logs |
| M-1 | Concatenated strings starting with CJK were never translated | `T()` gained a "split on ` · `" level |
| M-2 | Checker did not compare `sw.js`'s SHELL against `index.html` | New `[F]` section |
| M-3 | `build-apk.sh` never verified the version inside the produced APK | Reads it back with `aapt2 dump badging` and asserts |
| M-5 | The `build.gradle` sed had no anchor-uniqueness constraint | Converged on the shared helper |
| M-6 | The `CONTRIBUTING.md` copy list named 5 places (there are 8) | Completed, and `[G]` now guards it |
| M-7 | CI's `node --check` glob missed `app/js/lang/*.js` and `server-security.js` | Fixed (the language pack is the single point of failure for the English UI, yet a syntax error there left CI green) |
| M-8 | `tests/heartmode.test.js` was a **tautological test**: it copied the implementation into the test and tested the copy | Now slices the function body out of the source and runs it via `new Function`; plus a **meta-test** proving the suite goes red when the implementation is broken |
| M-9 | `perf.js` did not notify the frontend when auto-downgrading → lyric blur kept running on low-end | `perf.js` dispatches an event when the class actually flips; the frontend recomputes |
| M-10 | Six runtime-concatenated counters/headings bypassed i18n | Unified on whole-string `TT()` templates |
| M-11 | Source text was not refreshed in Chinese mode → copy changed in Chinese stayed Chinese after switching to English | The observer also runs in Chinese mode, refreshing source text without writing the DOM |
| M-12 | After a language switch the three notification action titles stayed the same (language was not in the notification fingerprint) | Language added to `notifKey` |
| M-13 | An error message containing U+2028/U+2029 made the whole response invalid JSON → the frontend waited 25s | Both escaping sites fixed |
| M-14 | The status-bar lyric driver scheduled no frames when line duration was unknown, so resuming playback could stall it permanently | Gate removed |
| M-15 | Desktop lyric window "first creation" and "reset to default position" landed in two different places | Extracted into one function with one coordinate convention; the reset position is written back |
| M-16 | The lyric window's first frame lacked `lineDur`/`baseProgress` → the first line's fill was static | The two payloads now share one constructor |
| L-1 | The CSS first-paint fallback for `--glass-strength` was `.65`, a leftover from the old value range (the new default should be `.5`) | Value corrected and stale comment rewritten |
| L-8 | `javac`/`d8` in `build-apk.sh` used unquoted command substitution (breaks on paths containing spaces) | Switched to `mapfile -d` arrays |

The remaining low items (desktop URL filtering, `intent://` scheme, cover-image thread pool,
MediaStore owner check, notification-permission check, JSON construction, dead code and stale
comments) were cleaned up as well.

### 6. Two real bugs this release caught on its own (not in the report)

After M-8 changed the tests to run the real source, they immediately caught two genuine
defects — both **invisible** to the old "test the copy" approach:

1. `netease.js`'s `mapSong(null)` threw `TypeError` outright. A single null in an upstream
   list (delisted track, copyright placeholder, occasional empty element) aborts the whole
   `.map()`, and the user sees "this playlist is entirely empty" while the log holds only one
   context-free error line.
2. `heartMode`'s `pick(x)` dereferenced `x.songInfo` on null, breaking the same chain.

Fix: `mapSong` returns null for non-objects; a shared `mapSongs(arr, pick)` helper now keeps
the filtering rule in one place (a dozen call sites used to each write their own `.map()`,
and half forgot to filter empties).

### 7. Tests and verification

| Item | Result |
|---|---|
| Full unit suite | **204 / 204** |
| Manifest-consistency checker | **All green** (sections A/B/C/D/E/F/G) |
| B-1 mutation | "A version key above `[package]`" → checker **red** |
| H-5 mutation | Breaking the `CrashLog`/`RippleApp` versions → red |
| H-6 mutation | Three-end path mismatch → red (and the new rule caught a fourth command, `comments`, that was previously invisible) |
| M-5 mutation | Two anchors in `build.gradle` → the script errors instead of silently rewriting both |
| M-8 mutation | Deleting the real layer-probing logic → meta-test **red** |
| M-3 artifact check | `[ok] 产物版本校验通过：versionCode=136 versionName=1.3.6` |
| H-7 live test | 413 race reproduction script: 26/30 before, **30/30** after |
| H-9 live test | Default startup binds `127.0.0.1`; the startup log states "add --lan for phone access" |
| Android | `bash android/build-apk.sh` compiles for real |
| Rust | `rustfmt --check` passes (**no cargo on this machine, so no full compile verification**) |

### 8. Known limitations

- **The desktop Rust changes are not fully compile-verified.** The local `--offline` crate
  cache lacks `adler2`, so `cargo check` cannot complete; the changes went through
  `rustfmt` syntax checks plus line-by-line review. The three riskiest spots are the
  hand-written `WorkerPool`, the changed single-instance return semantics, and the lyric
  window coordinate unification. CI (`.github/workflows/desktop-build.yml`) does compile them.
- The other half of `H-9` — moving the HTTP request outside the lock — **was not done**:
  `Client::call(&mut self)` reads cookies and merges `Set-Cookie` back into `self` during the
  call, so splitting it needs a new API that cannot be compile-verified here. Redesigning the
  core network and login-state path on an unverifiable design is a far worse risk than
  "requests occasionally queue".
- The desktop lyric-window result channel delivers to all webviews rather than tracking which
  window issued each cbId. At two windows the former is simpler and harmless (a window
  without that cbId is a no-op); it should become bookkeeping-based once the window count
  grows or callbacks gain side effects.
---

## 1.3.5 — Twelfth Version

> **Basis**: six experience issues reported by the user (UI languages / lyric line
> transition / gaussian blur on line change / theme quick toggle / glass intensity range).
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.
>
> An experience release: five items are new behaviour or new feel, one is a
> behaviour correction. All three platforms (Android / Windows / Linux) ship together.

### 1. UI languages (Chinese / English, extensible)

**Why not the usual `t('settings.appearance.glass')` scheme**

This project has 660+ UI strings spread across 8,600 lines of `app.js` and 890 lines of
`index.html`, most of them one-off literals like `toast('已刷新', …)`. Switching to key
names means touching hundreds of call sites, and every one of them is a chance to break
something — a mistake shows up as *missing copy* or a *raw key on screen*, which is worse
than not translating at all.

So the dictionary is keyed by **the Chinese source string itself**: `T('玻璃强度')` →
`"Glass intensity"`. Two benefits:

- An untranslated entry **falls back to Chinese automatically** — never an empty string,
  never a bare key name.
- The key looks exactly like the code it replaces, so a reviewer can see at a glance
  whether a given line has a translation.

**Three translation paths (skip one and you get gaps)**

| Path | Coverage | How |
|---|---|---|
| Static HTML | 190 | Walk the whole DOM once at load |
| DOM inserted at runtime | 500+ | `MutationObserver` catches it — **no call site changes** |
| Templated strings | 20 | Explicit `TT('{n} 首', {n: 3})` in source |

**Details that had to be handled**

- **Fragment concatenation**: strings built as `n + ' 首'` do not match any dictionary
  entry as a whole. The engine also does prefix/suffix fragment replacement, so
  `30 分钟` → `30 min` and `3 首本机文件` → `3 local files` (longest fragment first,
  otherwise it would produce `3 songs本机文件`).
- **Entries containing HTML**: a whole string like
  `<div class="empty"><b>这里还没有音乐</b>…` never matches — the browser parses
  `innerHTML` into separate text nodes, so the engine only ever sees a short sentence.
  Registering a dictionary therefore splits such entries on tags and adds the
  **inner text segments** as entries too.
- **Single-character fragments over-match**: on a real device, `深` → `Dark` turned the
  hero headline 「深夜很长，歌会一首接一首」 into 「**Dark**夜很长，」. The cause: a
  fragment starting with a Chinese character was being used as a prefix match. Fragments
  must now start with a **non-Chinese** character (space or punctuation).
- **Remote data is never translated**: song titles, artists, albums, lyrics and comments
  are left alone. Beyond "the dictionary simply has no such entries", containers such as
  `.lyric`, `#npTitle`, `.r-tx` and `#cmtBody` are explicitly skipped — this avoids the
  rare but baffling case of a track actually titled 「全部」 turning into "All".
- **Logs are never translated**: strings in `Log.add` / `console.*` are for developers;
  translating them only makes grepping harder.

**English typography is a separate layer**

Swapping copy without adjusting layout always breaks something: `"Volume normalization"`
is far wider than 「音量归一化」, while a settings row gives up 30px to the icon and the
rest to a switch, leaving only 200–240px for the middle. Under `html.lang-en` the
following are tuned separately: settings row `min-height` 52→56px, small text +0.5px,
line-height 1.55, `overflow-wrap:break-word` to contain long words, and tab-bar labels
elided on one line instead of wrapping. **Chinese is unchanged down to the pixel** —
that side has already been tuned over several rounds for contrast and line height.

**The native layer has to follow**

Notification channel names, the three notification action buttons, the crash screen and
the "install unknown apps" guidance all live in Java, where the web layer cannot reach
them. A new `L10n.java` (two-argument `t(zh, en)`, deliberately no key table) covers 31
places, synced from the web layer via `RippleNative.setLang()`.

> **That judgement was wrong (fixed in 1.3.6)**: this originally read "the Android platform
> does not allow renaming an existing notification channel". It does — the official docs state
> that `createNotificationChannel()` **updates the name and description** of an existing
> channel (only user-editable settings such as importance / sound / vibration are ignored).
> What actually blocked the update was the `if (ch != null) return;` guard: once the channel
> existed the code returned before ever reaching the create call. Recording a code bug as a
> platform limitation has one direct consequence: **the next maintainer will not fix it**.
> 1.3.6 corrects the wording and the code; see the 1.3.6 section.

**Adding a third language later**: create `app/js/lang/xx.js` calling
`I18n.register('xx', 'self-name', dict)`, add one `<script>` line in `index.html`, add one
entry to `SHELL` in `sw.js`, and add the code to `ENUMS.lang` in `store.js`. All four
places carry comments; `tests/i18n.test.js` asserts the last two agree with the first two.

### 2. Smooth transition between previous / next lyric lines

Line changes used to be **instantaneous**: `textContent` was rewritten and the browser
painted the new text on the next frame. Visually it snapped, and the direction —
previous line drifting up, next line arriving from below — was entirely lost.

**Why a transition on `.ln` alone does not work**: a line change replaces text content,
not a transitionable property. Fading `opacity` out would animate the **new** text, which
reads as a flash and is worse than no animation.

So two layers are stacked:

1. **Before** the line change, the current three lines are copied into a snapshot layer
   `#lyrGhost` (absolutely positioned, sized from the same `--lyr-lh`).
2. After the change, the snapshot drifts up and blurs out while the new three lines fade
   in from below, blurred.

The duration is its own token, `--lyr-roll: .26s`, not `--dur(.42s)` — lyrics change every
two or three seconds, and .42s would keep the whole block moving and blurry, while .22s is
too fast to read as direction.

Two kinds of line change deliberately get no animation: **changing track** (different
semantics; rolling in makes it look like the previous line was cut off) and **seeking**
(that is a jump, not a scroll), decided by `_lyricRollArmed` / `wentBack`.

### 3. Gaussian blur on line change (high quality only)

This is the `filter:blur(3px)` → `0` inside the transition above.

- **Enabled only under `html:not(.perf-low)`**: blurring a text layer every frame is pure
  cost on a low-end device, and since the transition lasts 260ms, dropping the blur still
  gives a smooth scroll with the semantics intact.
- **Respects `prefers-reduced-motion`**: if the system says no motion, the effect does not
  override that (with a backstop in `responsive.css`).

### 4. Lyric blur: lines blur more the further they are from the current one (new setting, high quality only)

In the expanded lyric view, **the further a line is from the current one, the blurrier it
gets** — not "one clear line, everything else equally blurred":

| Distance from current line | Blur radius |
|---|---|
| 0 (current) | none |
| 1 (one above / below) | 0.2px |
| 2 | 0.45px |
| 3 | 0.8px |
| 4 and beyond | 1.25px (capped) |

This holds the eye on the current line better than lowering opacity uniformly — the human
eye is far more sensitive to **structure** (whether strokes are still separable) than to
brightness. It follows the iOS Music idea of a sharp centre fading with distance.

**New setting "Lyric blur", on by default**, in two places:
- "Me → Lyrics → Lyric blur"
- Player top-right "…" → end of the lyrics group

Both appear **only on high quality**. It does nothing on low-end anyway (dozens of lines
with `filter` means dozens of offscreen layers), and a switch that has no effect is worse
than no switch at all.

**Three implementation trade-offs**:

1. **Per-line `filter:blur` rather than a container mask gradient.** `.lyric` already carries
   a top/bottom mask for the overall fade; stacking both makes the blur edge compute wrong
   and smears neighbouring lines together. Per-line filter keeps each line separate, which is
   exactly what produces the stepped look.
2. **Depth is a `data-lbd` attribute, not an inline filter.** Inline styles win over the
   stylesheet, so a leftover filter after turning the setting off would need a per-line
   `removeProperty`. Attribute plus a positive root class `html.lyr-blur` means switching off
   disables everything at once.
3. **Radii must be small, bounded by "text still readable"**. The numbers went through two
   rounds of real-device tuning: the first version `0.5 / 1.2 / 2.4 / 4` was reported as
   "too strong, can't read the text" (4px smears 14px text), and `0.2 / 0.6 / 1.2 / 2` was
   still heavy, so the final values are `0.2 / 0.45 / 0.8 / 1.25`.
   The adjacent line stays at 0.2px — that is already the threshold of perceptibility, and
   going lower would effectively disable the feature, so only the outer three are reduced,
   with a decreasing ratio (2.25× → 1.78× → 1.56×): fast near, slow far, keeping separation
   close in without a sudden cliff further out. An arithmetic series is indistinguishable
   between neighbouring lines and loses the hierarchy.

Depth is re-marked whenever the current line changes (only on `changed`, not every 100ms),
and again after the lyric DOM is rebuilt — otherwise the blur would wait for the next line
change to appear.

Under `prefers-reduced-motion` the **blur itself is kept** and only the transition is
dropped — blur is a static hierarchy, not motion, and removing it turns the whole lyric view
into a wall of equally weighted text. This differs deliberately from the line-change
animation.

### 5. Theme quick toggle: "auto" no longer looks like a no-op

**Before**: the top-bar button cycled `dark → light → auto`. Starting from `auto` the next
state was `dark` — so **if the system was already dark, the click changed nothing on
screen** (only the toast text). Users assumed the button was broken and clicked twice.

**After**: the button means "flip light/dark", not "cycle three modes".

- dark ⇄ light (unchanged)
- auto → jumps to the **opposite of what is currently displayed** and lands on that
  explicit mode
- once on an explicit mode, further clicks keep flipping between dark and light

Why auto lands on an explicit mode rather than staying on auto: staying on auto would make
every click require reading the screen to know the outcome, which is not how a quick-toggle
should feel. The way back to "follow system" is the three-way segmented control in
settings, whose semantics do not conflict.

Both theme states (`auto` resolving to dark and `auto` resolving to light) follow this rule.

### 6. Glass intensity is now a literal small value

| | Before | After |
|---|---|---|
| Range | 0 – 40 px | **0 – 4 px** |
| Default | 26 px | **2 px** |
| Step | 2 | **0.1** (40 stops, 20× finer) |

**Why**: 26px of blur is no longer glass — you can barely see what is behind it. Real-device
testing puts the best look at 2px; above 4px the content underneath is invisible, and glass
is supposed to be transparent. So the value is now taken literally, with no scaling.

**Three places must change together** (miss one and dragging to the maximum does almost
nothing):

1. `DEFAULTS.glassBlur` and `NUM_RANGE` in `store.js`
2. the **normalisation divisor** for `--glass-strength` in `app.js` (`/40` → `/4`) — the
   subtlest of the three: the blur itself looks fine, only refraction and highlight barely
   move
3. the first-paint fallback `--glass-blur` in `base.css`

**Migration for existing users (`schema` 5 → 6)**: old saves hold values in the old range.
Changing `DEFAULTS` alone would let `NUM_RANGE` **silently clamp** them to 4 — the glass
would jump to maximum thickness for no reason the user can see, unrelated to their own
choice. Values are therefore divided by 10 to preserve their relative position on the
slider; the old default 26 lands directly on the new default 2, otherwise people who never
touched the slider would see 2.6 while fresh installs see 2.0.

Also fixed `Number(null) === 0`: a saved `glassBlur: null` would convert to 0 (glass fully
off), even though `coerceSettings` treats it as invalid. The two now agree.

### 7. Tests and known limitations

New `tests/i18n.test.js` (16 cases, plus 11 migration cases); the full suite is
**197 / 197 passing**. The most valuable one asserts that the dictionary covers every
Chinese UI string in the source — a single missing entry silently falls back to Chinese,
and nobody is going to count 660 strings by hand, so only a machine can check it.

**Not done in this release**:

- Notification channel names do not follow the language (Android platform limitation, above).
- Text inside the lyric surfaces (status-bar overlay / desktop lyric window) is **not
  translated** — it renders lyric content itself, which is remote data.
- Lyric blur applies to the **expanded** view only. The collapsed three-line view has just
  three lines with the current one in the middle, so stepped blur shows no hierarchy there —
  it only makes the lines above and below harder to read, and those are exactly the
  "what's coming next" preview.
- On desktop only the window buttons are localised. Tauri runs a `decorations: false`
  window, so the title bar is drawn by the page and there is no native menu to translate.
- Chinese exception messages inside `ApkProvider` / `NeteaseClient` are not translated —
  they travel internal error paths and never reach the user.

---

## 1.3.4 — Eleventh Version

> **Basis**: the 1.3.3 code review report from Deepseek V4.1 Flash 1017 (Hy4 Flash).
> All 18 remaining items are done here (3 high / 7 medium / 8 low).
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.
>
> No new features — this is a pure remediation release. The previous version got
> lyric colouring right; this one clears the debt the review report pointed out.

### 1. The three high items

**S-01 Logout race: a slow request resurrects the login**

`epochAtStart` used to be captured inside the `https.request` **response callback** —
that is when the response *headers* arrive, by which time the user may long since
have logged out (`cookieEpoch` already incremented). So the snapshot was taken from
the *new* generation, the later `epochAtStart !== cookieEpoch` comparison always
matched, and the generation guard did nothing. A slow request (`status` fires
vip/level/like, or a large playlist) could merge `MUSIC_U` back into `cookieJar`,
write it to disk, and **the next launch is logged in again**.

This was an incomplete fix of review item S-03 from 1.2.2 — the mechanism was right,
the sampling point was wrong. It now samples before the `https.request` call.

**D-01 The lyric window's "draggable when unlocked" was never implemented**

Tauri 2 finds drag regions via the `data-tauri-drag-region` attribute, and
`lyric.html` had none — dragging the window with the mouse did nothing (only the
window manager's Alt+drag worked), yet the README listed "draggable" as done.

Added `data-tauri-drag-region="deep"` to `<div id="wrap">` (the `deep` variant is
required: with the bare attribute, clicking the `<span id="t">` child fails because
`el !== composedPath[0]`).

**D-02 The desktop bridge lacked `setLyricTiming`, so background fill fell back to the broken path**

`app.js` branches on `typeof N.setLyricTiming === 'function'` to choose
"baseline + extrapolation" versus "per-frame push". The desktop bridge had no such
method, so it always took the second path. But the lyric window exists precisely
for **watching while you are in another program**, where the main window's rAF is
paused and its ticker cleared — the per-frame stream stops and it degrades into
"snaps full at the end of a line, jumps at the next one": exactly the symptom that
took eleven rounds to fix on Android in 1.3.3.

Completed across all three layers:
- `bridge.js` gains `setLyricTiming(p, lineDur, rate, playing)`
- Rust gains the `lyric_overlay_timing` command and four baseline fields on `LyricState`
- `lyric.html` extrapolates with `performance.now()` (no extra timer — that window
  stays visible, so its rAF keeps running)

### 2. The seven medium items

| ID | Problem | Fix |
|---|---|---|
| E-03 | The dark-fill guard ran *after* inversion, so the default purple inverted to `#4C5D00` (luminance 0.094) and was reverted — the "auto-invert in dark mode" switch could never work on the default colour | Guard runs before inversion and only inspects the user's own colour; when inversion is on it does not intervene at all |
| E-04 | A user's deliberately chosen dark fill was silently replaced with purple, contradicting the store v5 migration ("respect `#000000`") | Guard only recognises known-bad values (`#000000` / `#4C5D00`); anything else is left alone |
| E-06 | The v1→v2 migration unconditionally re-enabled `sbFill` for users who had turned it off | New `sbFillUserSet` flag written by the settings-change entry point; the migration skips when it is set |
| E-07 | `Store.set()`'s rAF batching lost the batch if the screen locked right after queueing | Re-check visibility on every `set`; if hidden and an rAF is pending, `cancelAnimationFrame` and flush via `setTimeout` |
| S-02 | The "token invalid after IP change" test was misnamed (`host` hardcoded to 127.0.0.1) and `tokenValid` had zero coverage | The helper now takes `localAddress`; the test really switches to 127.0.0.2 and asserts 401 |
| D-03 | Position units mismatched (physical pixels stored, restored as logical), so HiDPI screens drift further with every drag | `lyric_save_pos` divides by `scale_factor()` before storing |
| D-04 | "Reset to default position" did nothing for an existing window and never deleted `lyric-pos.json` | Detect x/y going from ≥0 to <0 → delete the file, clear state, and really `set_position` the live window |
| D-05 | Single-instance had no real O_EXCL and never removed the lock, so PID reuse could permanently refuse to start | Real `OpenOptions.create_new(true)` (`O_CREAT|O_EXCL`); on exit, verify the PID before removing the lock |
| D-06 | `can_draw_overlay` / `request_overlay_permission` were dead commands whose semantics contradicted the bridge | Both commands and their registrations removed; the JS bridge's hardcoded `true` was correct all along |

### 3. The eight low items

| ID | Fix |
|---|---|
| S-03 | workflow `paths`: `desktop.yml` → the real `desktop-build.yml` |
| S-04 | `server.js` comment "3 slots" now references the `TOKEN_PER_IP` constant |
| S-05 | `sw.js` comment "3" → "6 per IP (new + 5 old)" |
| S-06 | `lyricfill.test.js` count 21 → 31 |
| S-07 | README "11 classes" → 12 |
| D-07 | The whitelist test rewrote its own criteria, opposite to production → extracted `is_safe_upstream_path` and shared it |
| D-08 | Removed throwaway dead code in `netease.rs` |
| D-09 | capabilities split into `default.json` (main) and `lyric.json` (lyric window), least privilege |
| D-10 | `build-frontend.sh` now also syncs the Cargo.toml / Cargo.lock version (otherwise the installer and crash-log versions disagree) |
| D-11 | Desktop README "shipped with 1.3.0" → 1.3.4; "nothing unimplemented" → an honest list (media controls / notifications / macOS) |
| D-12 | A comment referenced a non-existent `lyric.rs` → now points at the comment block in `main.rs` |

### 4. Also fixed

- The desktop workflow header and the bundle job comment both claimed "macOS participates
  by default", while the actual `matrix` is Linux + Windows only — two self-contradictory
  stale comments, now consistent with reality (this project ships no macOS bundle:
  an unsigned one is blocked by Gatekeeper, a double-clickable one needs an Apple
  Developer account plus notarisation, and it cannot be verified on this machine)

### 5. Regression tests: 169 → 170

Six added or updated, each mapping to an item above:

| Change | Item |
|---|---|
| `S-13-e2e token` renamed + a real IP-switch assertion expecting 401 | S-02 |
| `E-06: a user who turned it off (flag set) is not re-enabled` (new) | E-06 |
| `E-06: old save (no flag) is enabled on upgrade` (renamed/rewritten) | E-06 |
| The "migrate then save then load" fixture now omits `sbFill` | E-06 |
| `R-13 status-bar fill…` asserts the known-bad-value criteria | E-03 / E-04 |
| Manifest consistency check bumped to 1.3.4 | version |

### 6. Check for updates (user request)

> User's words: "add a 'check for updates' under the settings, below the software log;
> clicking it sends a request to GitHub to see whether a newer version exists; check on
> every launch too; then the update button in the popup should be able to download the
> new installer directly, and then install it. Windows and Linux need it too."

**A rejected idea first**: the user originally suggested something bolder — hot-updating
only the HTML/CSS/JS and restarting at runtime. That is technically entirely feasible
(no Gradle, no bundler here, so `assets/www` is naturally replaceable, and `sw.js`
already carries a version cache).

But **the APK itself is only 0.6 MB**, so one download finishes it. Hot updating would
require a writable directory, manifest signing, atomic switching and automatic rollback —
far more complexity and risk than the 0.6 MB it saves. So the installer is shipped directly.

#### Android

A new "Check for updates" row in Settings → About, right below the software log:

| Capability | Implementation |
|---|---|
| Check | `UpdateChecker.check()` requests the GitHub Release API on a **background single thread** |
| Throttle | Automatic check at most once per 6 hours (timestamp in SharedPreferences); a manual tap is never throttled |
| Download | Into `cacheDir/update/`, with a progress bar |
| Verify | Compares against GitHub's `size`; deletes the file and reports an error on mismatch |
| Install | A hand-written `ApkProvider` (ContentProvider) plus the system installer |

**Why a hand-written ContentProvider**: this project's hard constraint is **no AndroidX**,
so `androidx.core.content.FileProvider` is unavailable — and since Android 7.0 a
`file://` URI cannot be passed across apps, so a `content://` URI is mandatory.
The implementation is deliberately narrow: it only serves `cacheDir/update`, is read-only,
rejects file names containing `/`, `\` or `..`, and additionally verifies the resolved
`getCanonicalPath()`. Once a ContentProvider is granted out, any component holding the URI
can read through it, so the exposed surface has to be minimal.

**Why it asks before installing**: launching the installer takes over the whole screen,
which is a strong interruption; the user may want to download now and install later.
So a "download complete → go install" confirmation appears first.

**The Android 8.0+ "install unknown apps" permission**: it is sensitive but **not a
runtime permission** — the system never prompts for it; the user toggles it per app in
Settings. The code checks `canRequestPackageInstalls()` and, when it is off, opens that
Settings page and shows a toast — otherwise the user concludes "the button does nothing".

#### Windows / Linux

The desktop client **only checks and opens the download page**; it never runs the
installer for the user: the three platforms differ too much (Windows runs `setup.exe`,
Linux swaps the AppImage or needs `dpkg` for the deb), and safely launching that from a
web page is not realistic.

- Check: when `app.js` finds the desktop bridge has no `checkUpdate`, it falls back to
  `fetch`ing the GitHub API directly (`csp` in `tauri.conf.json` is `null`, so cross-origin
  is allowed)
- Open page: a new Rust command `open_external` uses `xdg-open` / `cmd /C start` / `open`
  per platform, and **only accepts http(s) URLs** — every other scheme is rejected

#### CI support

The GitHub Release API **does not expose versionCode** (it exists only inside the APK),
while "which version is newer" must be compared as an integer — comparing version-name
strings gets `1.3.10` vs `1.3.9` wrong. So the workflow embeds
`<!-- ripple-version-code: 134 -->` in the release body; the app parses it and falls back
to name comparison when absent.

#### What this part did not do

- **No "download and install" on desktop**: the three platforms have no unified way to
  launch an installer; forcing it would need privilege escalation on Linux (`pkexec`) or
  yield a worse experience. It opens the download page instead
- **No incremental updates**: every update is the full APK (0.6 MB — a diff is not worth it)

### 7. What this version did not do

- **The desktop client still has not run on a real desktop environment** (this machine is
  aarch64 proot with no display server; its local cargo 1.75 offline cache is missing
  `adler2 v2.0.1`, so `cargo check --offline --locked` cannot run). The desktop changes
  here were verified only at `rustfmt --check` level plus line-by-line static review;
  **compilation and runtime behaviour still need CI / real-user verification.** This has
  to be stated plainly.
- Items the review report already marked fixed (A-01 threading, E-01/E-02/E-05) were not
  touched again in this version.

---

## 1.3.3 — Tenth Version

> **Basis**: a user request — "add lyric scrolling to all three platforms (status-bar lyric /
> the normal expanded view / the collapsed view), with the already-played part covered in
> colour in real time as playback progresses."
> **Implementation and docs by**: Deepseek V4.1 Flash 1017.
>
> This is a **feature release**: it makes "lyrics colouring along with the music" actually
> correct on all four lyric surfaces — the status-bar overlay, the expanded full lyric on the
> playback page, the collapsed three lines, and the desktop standalone lyric window.
>
> Regression tests went from 160 to **169** (`lyricfill.test.js` 21 → 31,
> `store-migrate.test.js` 18 → 22), and the three-platform manifest check passes.

### 1. What it looked like before (otherwise the change is invisible)

The "cover colour with progress" capability **nominally existed**, but all three places were
wrong:

1. **The fill ratio used the whole-song progress**, not the current line's.
   `pushSbProgress()` pushed `Player.time() / duration` — on a 4-minute song, 10 seconds in,
   the overlay tinted the current line by 4%. So the colour edge and the word actually being
   sung never lined up; worse, whole-song progress **never resets** at a line change, so a new
   line starts out pre-tinted.

2. **Long lyrics did not scroll in the status-bar overlay.**
   `TruncateAt.MARQUEE` only scrolls while the TextView is `selected`, but the overlay window
   carries `FLAG_NOT_FOCUSABLE` (and `FLAG_NOT_TOUCHABLE` when locked), so it never gets focus
   → never becomes selected. Long lines were truncated by `maxWidth` and **sat still**; the
   second half was never visible. This is the real cause of "the status-bar lyric only shows
   half a line".

3. **The expanded full lyric had no colouring at all** — only a static bright/dim split.

### 2. Extracted "how far into this line" into a pure, unit-tested module

New **`app/js/lyricfill.js`** (260 lines) — pure math, no DOM, no Store:

- `lineProgress(lines, idx, now, dur)` — 0..1 within the current line
- `estimateLineDur(...)` — duration estimate for the final line
- `toneFor(cur, rel, count)` — `done` / `now` / `todo` per row

**Why a separate module**: `app.js` is over 7000 lines and touches the DOM directly, so it cannot be
unit-tested in Node — and this conversion is exactly what most needs pinning down. Boundary,
line change, final line, offset: get any one wrong and the symptom is "colour out of sync with
the voice".

New **`tests/lyricfill.test.js` (21 cases)**:

| Case | Why it must exist |
|---|---|
| Exactly at the start time → 0 | One missing `=` and it tints before the line starts |
| Next line's start → previous line is exactly 1 | Otherwise a gap, or it never fills |
| Final line just begins → far below 1 | No next line as endpoint; most likely to jump to full |
| Final line after a while → near 1 | And it must not stay forever-partial |
| Estimate uses the median | Not dragged by 10s+ instrumental gaps (the mean is) |
| NaN / string timestamps | Dirty data must not crash the page |
| Monotonic within a line | A regression makes the edge jitter |

> Writing these tests **caught a real bug**: the first `toneFor` was "`abs < c` means done,
> else now"; with `rel=+1`, `abs = c+1` is neither below `c` nor out of range, so it fell into
> `now` — the next line and the current line tinted simultaneously, both moving. The test went
> red immediately.

### 3. The three surfaces

**① Status-bar overlay (Android)**
- `setLyricProgress(p)` changed from whole-song progress to **the current line's** progress
- **No Java interface change needed** — the native side already clips a gradient by ratio
- `LyricOverlay.setText()` resets `progress` on a line change: the front end pushes new text
  then new progress across two bridge calls with a frame in between; without the reset the new
  line renders once at the previous line's 0.99
- `hide()` resets it too (reopening no longer flashes "already half sung")
- **Added `view.setSelected(true)`** — fixes the "long line does not scroll" bug above
- `applyProgressFill()` short-circuits to a flat colour at `p <= 0`, avoiding a 1–2px bright
  edge that looks like a bite taken out of the text

**② Expanded full lyric**
- The current line is coloured word-by-word; finished lines get a flat `.done` colour
- **Translations are not hollowed out**: `background-clip:text` requires
  `-webkit-text-fill-color:transparent`, which is inherited by the `.tr` child — the
  translation has no gradient of its own, so without rescuing it the **entire translation
  vanishes**. CSS explicitly restores fill colour and clip box on `.tr`

**③ Collapsed three lines**
- Current line coloured word-by-word; previous line `.done`; next line force-cleared
- The three lines are **fixed DOM nodes** (`lyrPrev`/`lyrCur`/`lyrNext`), so on a line change
  the identities shift — the previous `--kp` travels with the node into "next line", hence the
  explicit clear every frame

**④ Desktop standalone lyric window**
- Borderless, always-on-top, skipped from the taskbar, draggable; mouse-transparent when locked
- Same six bridge methods with the same signatures as Android, so the front end needs no change

### 4. The colouring colours are **computed**, not picked

The "played" colour cannot be `--accent`: that is a decorative colour, not a carrier for
readable text. Measured against `#F1EEEA`:

| Colour | Contrast | Verdict |
|---|---|---|
| `--accent #b3a2ff` (light theme) | **1.91:1** | ✗ lyric text is body-level; needs 4.5:1 |
| `#5833ff` (same hue, darkened) | **5.45:1** | ✓ passes AA |

So a new pair of tokens, `--karaoke-played` / `--karaoke-togo`, per theme:
dark `#b3a2ff` (9.13:1), light `#5833ff` (5.45:1). Only lightness changes, not hue (251°), so
it stays the same colour family in the light theme.

### 5. Two switches (both genuinely turn it off)

Settings → Lyrics: **Karaoke colouring**, **Mark finished lines**.

> Turning it off cannot merely "stop updating" — at that moment the current line is usually
> half-coloured (`transparent` text plus a gradient background); stopping updates alone leaves
> it **permanently half-coloured** and looking truncated. CSS therefore forces the fill colour
> and clip box back via `html.no-karaoke`.

### 6. Fixed a **false red** test

The "token works" assertion in `server-http.test.js` was `=== 200`, but `/ncm/status` **really
calls the NetEase upstream** — a night-time network blip returns 502, and a re-run goes green.
That kind of false red is the hardest to diagnose (it looks like you broke something; it is the
external network).

Now it asserts "**not 401/403/421** (auth did not block it) and only 200 or 502 may appear":
the test cares about the token, not about NetEase being reachable.

### 7. Fixed a **real** gap: nothing owned `tauri.conf.json`'s version

The new `scripts/check-manifest-consistency.js` (added in 1.3.2) reported this directly:

```
✗ desktop/src-tauri/tauri.conf.json version 1.3.2 ≠ version.json 1.3.3
```

Because that file was written by `desktop/build-frontend.sh`, which only runs **during a
desktop build**. Along the release path "edit version.json → run build-apk.sh → dispatch both
workflows" it stayed on the previous version until someone manually ran a desktop build.

The symptom is subtle: the local APK and the web version are right, only the desktop installer
shows a stale version — and the CI version assertion then goes red in the desktop workflow,
which looks like the workflow itself broke.

`android/sync-version.sh` now syncs it too, with a read-back assertion.

### 8. Six issues reported after real testing (fixed in the same version)

> This section records what came back after the first 1.3.3 APK test round.
> Every item was traced to a **root cause** before changing anything —
> no cosmetic "looks fixed now" patches.

**① Repeat-one restart left the coloured progress uncleared**

Root cause: `syncLyric()` only recomputed the colouring when "the line index
changed". On a repeat-one restart from 0:00 the first line is still the first
line → index unchanged → treated as "no line change" → update skipped, so the new
pass continued from wherever the previous one had filled.

Fix: remember the previous playback position (`lyricLastT`); a **backward jump of
more than 0.5 s** forces a recompute. The 0.5 s threshold separates a "real jump"
from "100 ms sampling jitter" — using "any backward movement" would clear the
colouring on every timeupdate and turn it into flicker. This also fixed
"colouring not reset after seeking" and "not reset after tapping a lyric line".

**② Only the current line should be coloured in the expanded view**

Now only the current row carries colouring, and the previous round's node is
explicitly cleared (`_lyricFocusNode`). Finished lines use the static `.done`
highlight and keep no gradient — out of dozens of rows only one is moving, so the
eye is drawn there naturally.

**③ No fill animation in the status-bar lyric**

Not "the code did not run": **existing users' settings still held the old default.**
`sbFill` defaulted to `false` through 1.3.2; changing the default to `true` in
1.3.3 only affects fresh installs — everyone upgrading still had `false` stored.

Fix: a `schema` version number plus a one-shot migration (v1 → v2 sets
`sbFill=true`). This is the most valuable insight of the round: **changing a
default does nothing for existing users**, so every default change needs a
migration.

> The migration itself was caught by my own test: `schema` lives at the top level
> of the saved blob, while `coerceSettings` receives `saved.settings`, so
> `saved.schema` always read undefined → the migration ran on every launch → a
> switch the user had turned off came back on after every restart and could never
> be turned off. Now the whole blob is passed explicitly, with 8 tests
> (`tests/store-migrate.test.js`).

**④ Colouring colour must be customisable; currently it is the default colour**

New setting `karaokeColor` (empty string = follow the theme) plus a colour-picker
entry. The default is deliberately empty rather than a hard-coded hex: with two
themes the same colour has very different readability on each (`#b3a2ff` measures
1.91:1 on the light background and must be darkened to `#5833ff` for 5.45:1) —
hard-coding necessarily makes one theme wrong.

**⑤ New playback settings must also appear in the in-player panel**

The "Playback settings" sheet (`renderOptSheet`) gained three rows: Karaoke
colouring, Mark finished lines, Colouring colour. They use the same `karaoke*`
keys as Settings → Lyrics, so changing either place syncs both.

**⑥ Lyric progress lags, and the gap grows over time**

The most substantive bug of the round; the root cause is **timeline conversion**:

An LRC timestamp is "when the **next** line starts singing", and between that and
"when **this** line finishes singing" there can be a long intro / interlude /
instrumental section. The old logic used "time until the next line" as this line's
singing duration, so a line that takes 3 s to sing was spread over 15 s — the
colour crawled at 1/5 speed. And since interludes get denser later in a song, the
error **grows as the song goes on**.

Fix: `estimateLineDur()` now **prefers a character-count estimate** (Chinese
articulation is steady at ~4.6 chars/s), falling back through "median of adjacent
gaps" and "total duration / 12", clamped to [1.0, 9] s; and the gap to the next
line is capped at 1.6× the estimate so a long interlude cannot stretch it.

Measured (4 lines, a 15 s interlude after the third):

| Time | Old colouring | New colouring | What you hear |
|---|---|---|---|
| 9 s | 20% | **100%** | third line already sung |
| 21 s | 0% (switched early) | 0% (correct switch) | fourth just started |
| 23 s | 13% | **100%** | fourth already sung |

Five targeted tests added, including "two lines with the same character count must
estimate the same duration" (the exact opposite of "grows over time") and a
regression case for "an interlude must not slow the colouring down".

### 9. Status-bar lyrics "only fill when the line changes": the full eleven-round record

> This gets its own section because it is the longest and most mis-diagnosed
> investigation in this project. Recording every hypothesis and how each was
> falsified is more useful to a future reader than just the conclusion.

**The user's description never changed**: "it only fills when the line changes" /
"the line snaps to full at the end of a line, then jumps to the next one".

#### Five hypotheses that were falsified (all real bugs, none the root cause)

| Round | Hypothesis | Verdict |
|---|---|---|
| 1 | Progress used whole-song position instead of per-line | Real bug, fixed, not this one |
| 2 | Old users still had `sbFill=false` stored | Real bug, fixed (v1→v2 migration), not this one |
| 3 | Web timers stall in the background | Real bug, fixed (baseline + extrapolation), not this one |
| 4 | `invalidate()` gets merged by WMS | **Wrong**. Added a 3-tier drawMode ladder, no effect |
| 5 | Colour duration disagreed with native extrapolation | Real bug, fixed (exported `lineSpan`), not this one |
| 6 | No vsync in the background stalls extrapolation | Real bug (Choreographer really does stop), not this one |
| 7 | The compositor never picks up the frame | **Wrong**. Added a `translationX(0.01px)` nudge, no effect |

#### The actual root causes (both required to reproduce)

**① The frame callback was bound to the JavaBridge thread**
(decisive evidence: `Ripple-crash-*-lyric-redraw.txt`)

```
CalledFromWrongThreadException: Expected: main  Calling: JavaBridge
    at LyricOverlay.forceRedraw(LyricOverlay.java:643)
    at LyricOverlay.pushFrame(LyricOverlay.java:616)
    at Choreographer$FrameDisplayEventReceiver.run(...)
```

`Choreographer.getInstance()` is **thread-bound**. `setTiming` is a
`@JavascriptInterface`, so it runs on WebView's JavaBridge thread, and the
callback was bound there too — `view.requestLayout()` threw every frame and
the exception was swallowed by `catch (Throwable)`. Worse, `dTicks++` sat
*before* `forceRedraw`, so the log showed "frames are running (ticks up) but
nothing is drawn (draws flat)" — an illusion that sent two whole rounds of
investigation toward "WMS merging / compositor", both dead ends.

**② This overlay ignores changes to *how* it is drawn; only *content* changes land**

The comparison that finally located it:

| Draw path | API used | Visible to the user |
|---|---|---|
| `p<=0` flat colour | `setTextColor` | Yes |
| `0<p<1` gradient | `getPaint().setShader` | **No** |
| `p>=1` flat colour | `setTextColor` | **Yes (snaps to full)** |
| `0<p<1` clip + double draw | `canvas.clipRect` (inside TextView) | **No** |

A `TYPE_APPLICATION_OVERLAY` + `FLAG_NOT_FOCUSABLE` window has its Canvas
output cached as a "static window" on vivo OriginOS; only **content / layout**
changes invalidate it.

#### The fix

`FillTextView` moved from `TextView` to a **self-drawing `View`**, taking all
three concerns out of the layout system:

| Need | Implementation | Triggers layout? |
|---|---|---|
| Colouring | `canvas.clipRect` + second `drawText` | No |
| Long-line scrolling | draw-origin offset `offX` | No |
| Progress update | change one `float` + `invalidate` | No |

All three are pure draw parameters — measure/layout never participates, so the
jitter is impossible by construction. The colour boundary also moved from
"character" (the smallest unit of `ForegroundColorSpan`) to **pixel**,
advancing continuously every frame.

The two-round mis-diagnosis patch tower was removed with it: the `drawMode`
ladder, the `translationX` nudge, `probeDrawRate` and the `Choreographer`
branch are all gone. `forceRedraw()` went from thirty-odd lines to one `invalidate()`.

#### One lesson for whoever comes next

**Read the crash log before you read the counters.** The `draws` counter —
which *looked* informative — misled two rounds straight: it counts "how many
times the code ran", not "how many times the picture changed". The real
evidence was sitting in `/sdcard/Download/Ripple-crash-*-lyric-redraw.txt`
the whole time.

### 10. Release notes support expand / collapse

Once the notes get long (1.3.x has ~9 subsections per release, and the bilingual
body runs 400+ lines), the GitHub Release page means scrolling forever — and
scrolling back to find something again is easy to overshoot.

Now a three-layer structure built on GitHub's native `<details>` support:

1. **A permanent "What's in this release" block at the top** — every `###`
   subheading is extracted automatically and listed, never collapsed. Users see
   what the release covers without expanding anything;
2. **Chinese body** in `<details open>` (expanded by default — Chinese is the
   primary audience);
3. **English body** in `<details>` (collapsed by default — non-Chinese readers
   open it themselves).

Default page height drops from 400+ lines to a few dozen, putting
"Artifacts / SHA-256" within a screen or two. Nothing is deleted — expand to
review any detail.

### 11. What this version did not do

- **Desktop window behaviour is only code-level verified**, never run on a real desktop
  environment (this machine is aarch64 proot with no usable display server or compositor;
  `cargo check` / `cargo fmt` pass, but whether the window really goes transparent and
  always-on-top needs the user to test it)
- **No word-level karaoke** (that needs a format beyond `.lrc`, such as a per-word KRC
  timeline); this version is **per line**, linearly interpolated within the line
- **No horizontal auto-scroll to the current word**. Long lines in portrait fall back to
  ellipsis / marquee

---

## 1.3.2 — Ninth Version

> **Basis**: the "what this version did not do" list from 1.3.1 — that is, batch 3
> (next minor version) and batch 4 (tech debt) from the 1.3.0 review report. All done.
> **Review and remediation by**: Deepseek V4.1 Flash 1017.
>
> No new features; this version clears the debt the previous one honestly left behind.

### 1. Batch 3: interaction and accessibility

- **E-05 [medium] Dragging a slider in the playback-settings panel shows no value bubble**
  Open-then-close within one event: the `input` handler first calls
  `paintSlider(el, true)` to light up the bubble, then unconditionally calls
  `syncOptSheet()` which turns it off again — so the "bare number 0.85 / 1.05" fix that
  1.2.2 specifically made was **never once visible**. Fix: `syncOptSheet({ keepTip: true })`
  plus `paintSlider` accepting `null` (update fill/text only, leave bubble visibility
  alone); `change` (real release) and first render still hide the bubble by default.
- **E-06 [medium] "Shuffle one" picks the same track from the second click on**
  The old code was `use[(dayKey + (force ? 1 : 0)) % use.length]` — `dayKey` and
  `use.length` are both constant within a day, so **every** forced call computed the
  same index (two clicks in a row gave the same song, while the comment claimed it
  fixed exactly that). Replaced with a monotonic cursor, reset when the seed changes.
- **E-08 / E-09 [medium] Queue rows and settings rows were not keyboard accessible**
  1.2.3's accessibility pass gave list rows proper semantics, but the **queue template
  was not updated** and **all 37 `.set-row` settings rows were bare `div`s** — the net
  effect was "everything you can Tab to is a control, everything you can't is a row",
  excluding half the entry points from the accessibility tree.
  Fix: `.qitem` now has `role`/`tabindex`/`aria-label` (including "now playing" and the
  track number); each `.set-row` was individually classified and **17** got semantics
  (the other 2 contain a `<button role=switch>` and are **deliberately** left alone —
  adding a role would create "button wrapping a switch", read twice by screen readers
  and ambiguous for Enter); the keyboard delegation whitelist gained
  `.qitem[tabindex]` / `.set-row[tabindex]`.
  Measured: 37 rows → 17 tabbable, all 17 with aria-label.
- **E-16 [medium] When `localStorage` is full, settings silently never persist**
  Two empty `catch` blocks swallowed `QuotaExceededError`: "changed in memory, not on
  disk" could persist for the whole session, and the user only sees "I set it and it
  reverted", with nothing in the logs.
  Fix: on first failure, **slim the payload and retry once** (history 200→100,
  onlineCache 60→30, which usually recovers); if it still fails, log plus one toast
  (`_saveFailed` prevents spam). Progress-write failures only log, no toast.

### 2. Batch 3: layout details

- **U-14 [low] Tablet / punch-hole playback-page top and bottom pill positioning**
  - CSS-06: the wide tier's `.np-inner` top padding was hard-coded to `8px`, but that
    tier **also covers Android tablets / foldables** (edge-to-edge, `--safe-t` is
    24–32px) → the "collapse" button and title sat under the status bar.
    Changed to `calc(var(--safe-t) + 8px)`.
  - CSS-10: on phone-landscape punch-hole devices `.tabbar` used hard-coded
    `left/right:12px` while `.dock` respected the safe area → a **44px** gap measured
    (tabbar left=12 vs dock left=56). Both now use `calc(var(--safe-l/r) + 12px)`;
    measured 12 and 12 after the fix.
- **U-17 [low] Other layout details**
  - CSS-09: expanding lyrics transitioned `grid-template-rows` but columns changed
    instantly → measured at 1280×800, meta's `left` jumped from 680 to 44. Now both
    axes transition.
  - CSS-13: the three rail blocks' icons were not left-aligned (measured 8 / 16 / 17).
    Each of the three formulas was rewritten to the same "container padding + block
    offset + own padding" base and **measured to 16 / 16 / 16**. (Deliberately no shared
    variable: the three formulas differ, sharing would misalign them.)
  - CSS-15: two comments contradicted the code — `--rail-w` said "use 112" while it is
    138; the toast `bottom` was derived as 146 assuming dock at `+78`, but the wide tier
    had moved dock to `safe-b + 13` → measured toast bottom 146 vs dock top 73, a 73px
    gap. Introduced `--toast-dock-clear`, overridden to 81 in the wide tier.
- **U-13 [low] Dead CSS / dead config**
  - The whole `.login-opt` block (12 rules; login moved to a QR dialog, zero HTML/JS hits) → deleted
  - Dead `.row .r-al` rule → deleted
  - `--dock-bg`'s two values **never took effect** (fully overridden by the
    `background` shorthand in `html:not(.perf-low) .dock-inner`) → wired into the
    bottom of the background stack so the dark/light base colors finally apply
  - `--h`: JS called `setProperty('--h', …)` with a comment promising "bar heights
    follow", but `var(--h)` has **zero consumers** repo-wide (the EQ bars are actually
    drawn by a rotated native range input) → removed the unfulfilled promise and
    documented how the bars really work.

### 3. Batch 3: server

- **S-06 [medium] IPv6 Host validation contradicted its own message**
  The whitelist stored **bare** IPv6 while browsers always send bracketed Host →
  `hostKey` keeps the brackets, never equal to the bare entry → IPv6 access always 421
  in dual-stack, and the substitute addresses printed in the 421 body **also 421**,
  leaving the user unable to self-rescue.
  Fix: whitelist now holds both bare and `[addr]` forms; the 421 body deduplicates.
- **S-12 [low] Paths containing NUL returned 500**
  `decodeURIComponent('/a%00.js')` does not throw (`%00` is a legal escape), the string
  with `\0` reached `fs.statSync`, which throws TypeError → wrapped into 500. Semantically
  this is malformed client input (400), and a token-less GET could spam logs forever.
  Fix: reject null bytes immediately after decoding.
- **S-13 [medium] Zero tests for `server.js`'s HTTP behaviour**
  Root cause: `require('./server.js')` listened immediately, so a test grabbed the port
  on load. Fix: export `{ server, PORT, allowedHosts, tokenStats }` and **only listen when
  run directly** (`require.main === module`), behaviour unchanged for CLI use.
  Added `tests/server-http.test.js`, hitting a real instance with real HTTP requests
  (temporary port + isolated data-dir) across the six blind spots the review named:
  Host allow/421, token issuance and 401, `/ncm` POST-only, traversal + `%00` + malformed
  escapes, 300KB body → 413, cookie file empty after logout; plus invalid startup args.

### 4. Batch 3/4: Android native

- **AND-02 [high] Removed the completely dead WebView login chain (350 lines)**
  Since 1.3.0 all three platforms use QR login, and the embedded-login chain had **zero
  callers**: the frontend `Netease.login()` grep only hits its own definition; 10 methods
  (`openLogin` etc.), 9 `login*` fields and 3 `@JavascriptInterface` bridge methods were
  all unused. The cost was not merely dead lines: it layered a second WebView loading
  `music.163.com` onto the main Activity and exposed a JS interface (extra attack
  surface), and two comments contradicted each other (HttpBridge said it was in use,
  NeteaseClient said it was not), leaving no way to tell which was true.
  Fix: 350 lines of Java + frontend `login()`/`loginCancel()` + the three bridge methods
  removed together, with a note in place explaining why and that restoring it must bring
  the UI back too.
- **AND-03 [high] Registered `__rippleMediaUnavailable` on the frontend**
  When both `startForegroundService` and `startService` fail, Java calls this callback,
  yet `app/` had **zero hits** repo-wide — the call site is `&&`-guarded so nothing
  errored, meaning the entire "why can't I control playback from the notification"
  channel was dead. And this is **not** a corner case: the branch only runs when "the
  service is gone but the page is still playing", which almost always means the app is
  backgrounded, where targetSdk 34 makes background `startForegroundService` throw on
  Android 12+ — "both fail" is the main path.
  Fix: registered, showing at most one toast per 5 minutes (the contract explicitly says
  "may be called every second, the frontend must dedupe"), with a counted log entry.
- **AND-04 [medium] Error logs shared a quota with real crash reports**
  `recordAsync` has 35 call sites, all writing `crash-*.txt` and competing for the same
  10-file quota — during a fault storm dozens per second would fill it in seconds,
  **deleting the earliest genuine crash report**.
  Fix: error logs use an `err-` prefix with an independent quota of 20; the two quotas
  no longer interfere.
- **AND-05 [medium] Cold start read up to 5 process traces on the main thread**
  `getTraceInputStream()` read to EOF with **no length cap**, up to megabytes per trace,
  all in `Application.onCreate`. J-01/J-05 had only moved **writing** off the main
  thread — reading stayed and was heavier.
  Fix: moved to a background thread, capped at 256KB per trace (truncated with a note).

### 5. Batch 4: build and repository hygiene

- **"Manifest consistency" CI check (the highest-ROI item the report named)**
  Added `scripts/check-manifest-consistency.js` plus 5 regression tests, checking:
  A. the three platforms' command-name sets are equal (frontend → server.js → Java → Rust)
  B. the same command maps to the same upstream path on all three
  C. QR state codes have a single source (803 must be whitelisted, whitelist must be
     constant-driven)
  D. version numbers agree in four places (version.json / tauri.conf.json / Cargo.toml /
     Cargo.lock)
  E. home-cache invalidation has exactly one entry point
  Wired into CI (`build.yml`'s check job).
  **Verified it actually catches things**: injecting each of 1.3.0's four historical
  defects into a temp copy turned the checker red every time — a checker that cannot
  catch problems is worse than none, so that is covered by tests too.
- **U-05 [medium] CI version validation did not cover desktop**
  `build.yml`'s version check only covered the 5 Android-side spots; the three desktop
  copies are now checked too, giving cross-validation between the two workflows. Also
  added `version.json` to `desktop-build.yml`'s `pull_request.paths`.
- **D-07 [medium] Desktop exit did not guarantee cookie persistence / no single instance**
  - `RunEvent::Exit` previously had **only a comment and no code** (the comment said
    "just a backstop"). Now it actually takes the shared Client and writes to disk.
  - Single instance: this machine's cargo cache has no `tauri-plugin-single-instance`
    (builds run `--offline`), so a minimal implementation is used: hold a lock file in
    the config dir and check whether the recorded pid is alive. On Windows it is
    explicitly **not** done (without windows-sys a semantically correct version is not
    feasible — better to do it for real than to fake it).
- **U-11 [medium] Decision on eslint / prettier**
  Neither config was ever executed by CI or any script (the project deliberately has
  zero dependencies and no frontend build chain). Decision: **delete both** — keeping
  them only makes contributors believe a lint gate exists. This also removes the invalid
  `insertFinalNewline` key in `.prettierrc`.
- **U-19 remaining build hygiene**
  - Gradle wrapper: the repo genuinely has **no** `gradlew`, yet the docs told
    contributors to run `./gradlew assembleDebug` (reported as far back as the 1.1.0
    review). Decision: **do not add a wrapper** (consistent with the zero-build-chain
    stance); instead CONTRIBUTING now states plainly that there is no wrapper and that
    command will not work.
  - `ISSUE_TEMPLATE/config.yml`: `OWNER/REPO` placeholders → real repo; `master` → `main`
    (the security-advisory entry point was broken, which is especially bad).
  - `pull_request_template.md` told contributors to hand-edit `app/sw.js`'s `CACHE`,
    directly contradicting CONTRIBUTING's "do not hand-edit, it is script-synced" →
    now "ran `sync-version.sh`".
  - `.editorconfig` had an inline comment polluting the value
    (`trim_trailing_whitespace` literally became
    `"false   # 行尾两个空格是硬换行"`, so Markdown trailing double spaces were still
    trimmed) → the comment now sits on its own line.
  - `desktop-build.yml` relied on a preinstalled `7z` with no check → added
    `command -v` and a readable error.

### 6. Regression tests: 93 → 105 (12 new)

- `tests/server-http.test.js` (7): server HTTP e2e covering the six blind spots S-13 named.
- `tests/manifest-consistency.test.js` (5): regression for the checker itself — one
  asserts "the current repo passes", four inject historical defects (D-09 path drift /
  G-01 missing state code / G-01 whitelist bypass / D-02 version drift) and assert
  **each is caught**.

### 7. What this version did not do (said honestly)

- **Desktop tray / SMTC / MPRIS media control**: genuinely absent, still needs
  system-level integration.
- **Always-on-top lyric mini window**: genuinely absent.
- **Real single-instance on Windows**: as above, infeasible without the dependency, so
  it is left undone rather than faked.
- **Gradle wrapper**: deliberately not added (see above).
- **Splitting `server.js` into an injectable `createServer({dataDir, upstream})` factory**:
  this version made it **testable** (require no longer grabs the port, plus 12 e2e cases)
  but did **not** produce a full factory — global state (cookie jar / token table / data
  dir) is still module-scoped, so only one instance can exist per process. A full
  factory touches 1300 lines; the risk outweighs the benefit until same-process multiple
  instances are actually needed.

---

## 1.3.1 — Eighth Version

> **Basis for this round**: `docs/code_review_record/代码审查_1.3.0.md` (a full review of 1.3.0,
> 66 independent issues: 1 blocker / 18 high / 35 medium / 12 low).
> **Review and remediation by**: Deepseek V4.1 Flash 1017.
>
> This version adds no features — it only does what the review said must be fixed before shipping.

### 1. Rectification According to the Code Review Report from Deepseek V4.1 Flash 1017 (blocker + all high)

The report's fix roadmap had four batches. **Batch 1 (must-fix before release) and batch 2 (to ship in the same version) are both fully done**, plus a few very cheap batch-3 items.

#### 1.1 QR login finally works (G-01 blocker + G-02 high)

These two stack up to make 1.3.0's core new feature — unified QR login across all three platforms — 100% unusable.

- **G-01 [blocker] Success code `803` missing from the whitelist**: `netease.js`'s `codeOk` only allowed `200/800/801/802`, while `app.js`'s QR state machine waits for `code === 803`. That success branch was therefore **unreachable**, and control fell straight into `catch` where it was treated as network flakiness and kept polling — the user sees "confirmed on phone → spinner forever → QR expired", **but the account actually logged in** (cookies were already absorbed by the native layer). Restarting the app shows logged-in. Fix: promote the four state codes into a single `QR_STATES` constant exported from `netease.js`, shared by both the state machine and the `codeOk` whitelist — a root fix for this repo's number-one defect pattern, "the same list copied several times, then each copy drifts". The polling `catch` now distinguishes network failures from semantic ones: only network errors retry, semantic errors surface a diagnosable message immediately.
- **G-02 [high] QR versions 7–10 are unscannable**: the version-info block in `qrcode.js` wrote only the 12 bare version-number modules, while the spec (ISO/IEC 18004 §7.10) requires 18 bits = 6 version bits + 12 BCH(18,6) check bits. Worse, `set()` marks written positions as function patterns, so **the 12 unwritten positions got filled with data**. Real decoding with `zbarimg`: versions 1–6 fine, versions 7–10 **16/16 undecodable**. Fix: added BCH(18,6) (generator polynomial `0x1F25`) and write all 18 bits. After the fix: **723/723 combinations decode correctly, versions 1–10, all ECLs**.

#### 2. Playback chain

- **P-02 [high] Switching away and back to the same song resumes from where it left off**: `load()` only reset `src`, not `currentTime`. Since `_pickEl()` routes by source type (all online songs share one `<audio>`), "switch to a local song then tap back to that online song" lands on the same element and the browser keeps the position. Fix: reset `currentTime` explicitly in `load()`.
- **P-01 [high] "Gapless" only works when alternating online/local**: consecutive same-type tracks resolve to the same element which is currently playing, so it can't be touched — meaning in the **most common real shape** (a playlist of all-online songs) the switch never prefetches. Applied the report's recommended **honest downgrade**: the setting text now reads "preload the next track (effective when alternating online/local)" and the skip branch logs why. A switch that can be flipped but does almost nothing is worse than a documented limitation.

#### 3. Four "clicked and nothing happened" first-screen issues

- **E-01 [high] Recommended playlists / toplist give up permanently after one failure**: on failure the cache was set to `[]`, and an empty array is truthy, so `if (!App._recPlCache)` short-circuited forever — one offline launch and that section never hits the API again this session. Worse, the failure card said "pull down to retry", but **there is no pull-to-refresh anywhere in the repo** (`base.css` even sets `overscroll-behavior:none`), and logged-out users had zero recovery path. Fix: use `=== null` to mean "never succeeded"; keep `null` on failure so the next mount retries; the failure card is now a real clickable "tap to retry".
- **E-02 [high] Skeleton sticks forever when daily recommendations come back empty**: the success branch was entirely wrapped in `if (songs.length)`, so with an empty array the only call that clears the skeleton (`renderCarousel`) never ran — three grey skeleton cards stayed forever with the shimmer running, looking frozen. Fix: store the empty array too (it means "asked, nothing there") and clear the skeleton.
- **E-03 [high] Search page hot words did nothing at all**: hot words render into `#hotWords`, which is inside `#searchIntro`, while `#searchIntro` and `#searchBody` are **siblings**; the `[data-hot]` delegation was attached to `#searchBody`, which the bubble path never reaches. All six most prominent first-screen entries were dead. Fix: delegate on their common ancestor `.page[data-page="search"]`.
- **E-04 [high] Modals with an input field can't be closed with Esc**: the input short-circuit sat before the Escape check, and `modal()` auto-focuses the input — so "add from link", API address, the comment box and every settings slider swallowed Esc. Fix: move Escape ahead of the input short-circuit (Esc isn't text input; inside an input its only sensible meaning is "close this layer").

#### 4. Server-side

- **S-01 [high] One device can evict every other device's tokens without any token at all**: the token table was a **single global list** while issuance was rate-limited per IP, so any source could fill the whole table with 6 requests inside its own quota; the issuance endpoint requires no token (the only gate, `Sec-Fetch-*`, is free to forge). Measured: legitimate device gets a token → another source fires 6 requests → the legitimate device turns 401, and the frontend only fetches a token once at page load and never auto-renews, so an attacker can keep hammering. Fix: token table is now `Map<source IP, that source's token bucket>`, so A hammering only affects A; plus a per-IP cap. On-disk format stays "flat array with ip per entry" for backward compatibility.
- **S-02 [high] Requests never settle when upstream aborts mid-response**: `req.setTimeout` is a socket-idle timer, while "upstream half-closes after headers" only fires `aborted`/`error` on `res` — yet only `data`/`end` were wired, so the Promise neither resolved nor rejected. Measured: after 45s the client times out on its own, the server logs not a single line, and each hung request keeps its closure, accumulated string and socket in memory with no reclamation. Fix: handle `aborted`/`error`/`close` (using `res.complete` to detect early close) plus a 25s hard cap as backstop.
- **S-03 [high] In-flight requests resurrect the session after "log out"**: `closed` was only checked in the "write response" branch, while cookie merging/persistence happens inside the `ncmPost` closure, which cannot see it. The sequence: slow request in flight → user logs out and clears the jar → the slow request's Set-Cookie arrives → login state written back to disk. Measured: `MUSIC_U` reappears in `.ripple-cookie` 2.6 seconds later — directly contradicting the code comment that says it won't. Fix: a cookie generation counter, incremented on logout and compared before merging; anything from before the logout is dropped.

#### 5. Layout and contrast (the desktop layout 1.3.0 pushed)

- **U-01 [high] Breakpoint gap `ar ∈ [1.84, 1.85)`**: the wide tier used "≤1.84" and the phone-landscape tier "≥1.85", leaving 0.01 where **neither matched** and the page fell back to base styles (phone single column + bottom pill). This is **not a theoretical corner**: a decoration-less Tauri window maximized on 1080p gets a work area of exactly 1920×1040 (screen height minus taskbar), `ar = 1.8462`, **right in the gap** — the whole "collapsible left rail" layout fails. Fix: not just changing 184 to 185 (that makes both tiers match at the same point and lets source order decide, which is fragile), but **adding width as the primary discriminator**: `(min-width:700px) and (max-aspect-ratio:185/100), (min-width:1180px)` — anything ≥1180 wide is desktop regardless of aspect ratio. This also fixes "wide but short" desktop windows like 1366×728.
- **U-03 [medium] Squash a desktop window slightly and it turns into phone layout**: both "phone landscape" criteria looked only at aspect ratio / absolute height with no "is this a phone" constraint. At 1280×560 the rail disappeared, the bottom pill came back and `--pad-x` dropped from 34 to 14. Fix: add `max-width:1179px` to both, meeting the desktop tier with no gap.
- **U-02 [high] Accent ink picked by lightness threshold only; light theme defaults to 2.20:1**: `--accent-ink` was chosen with `l > 62`, but lightness is not a sufficient condition for contrast — at the same `l=62`, purple is 8.7:1 while yellow is only 1.24:1. The light theme was worse: `#fff` on `--accent:#b3a2ff` measures **2.20:1** (WCAG wants 4.5 for small text), while `:root`'s `#17102b` already gave **8.32:1** and the light block broke it. Fix: delete that light-block override; pick ink by **actual WCAG contrast** in JS (relative luminance + contrast ratio). Exhaustive h×s×l sweep: failure rate **40.5% → 1.5%** (dark) and **48.8% → 3.0%** (light).
- **U-04 [medium] Library group tabs never had any styling**: `.segline`'s four `<b>` elements have been 16px bold run-together text with identical selected/unselected colors since 1.0.0 (verified per-version with `git show` — all zero hits, so not a regression). Ironically 1.2.3's accessibility work already gave it `role`/`aria-selected`/roving tabindex — screen-reader users can perceive selection, sighted users cannot. Fix: added styling in `.segmini`'s visual language.

#### 6. Desktop

- **D-01 [high] `bridge.js`'s pending map never deletes on success**: frontend `cbId` increments monotonically, so every successful call left a permanent entry, and the map has no consumers at all. Measured: 100000 entries after 100k successful calls. The typical desktop usage is leaving it playing all day, so this is unbounded growth. Fix: delete on success too.
- **D-02 [high] Desktop version numbers live entirely outside the "single source" chain**: `Cargo.toml` was stuck at 1.2.3 (`tauri.conf.json` is synced by `build-frontend.sh` and does keep up, but nothing wrote `Cargo.toml`). Fix: `sync-version.sh` now also handles the two desktop files (`Cargo.toml`'s `[package] version` via `0,/re/s//x/` scoped to the first match so `[dependencies]` isn't touched; `Cargo.lock` via python matching the `[[package]]` block precisely), with post-replacement assertions.
- **D-03 [high] CI's "versions match" assertion was a tautology**: the frontend job ran the assembly script first and validated afterwards, but assembly's fourth stage **is** rewriting `tauri.conf.json`'s version — the checker first writes the file to the expected value, making the assertion impossible to fail regardless of input. Fix: move validation **before** assembly, add `Cargo.toml` / `Cargo.lock` to the chain, plus a backstop asserting assembly produces no diff in tracked files.
- **D-04 [high] Release job missing `mkdir -p release`**: the APK step writes into `release/`, but the directory was only created later in the "collect installers" step — `curl -o` doesn't create parents, so it returned rc=23, swallowed by the `else` branch into a misleading "no Android APK found" (the real cause was a missing directory, sending troubleshooting the wrong way entirely). Fix: `mkdir -p` up front and differentiate curl exit codes 22/23/6 with distinct messages.
- **D-09 [high] `personal_fm` upstream path wrong**: Rust used `personal/fm` while Java and `server.js` both use `v1/radio/get` → the desktop roam fallback chain was guaranteed 404. Control group: of 22 upstream endpoints only 3 returned 404; this was the only real error in the full three-way path set difference. Fix: `v1/radio/get`.
- **D-06 [medium] Desktop missed hiding the two "status bar lyrics" rows**: flipping the switch popped "overlay permission required", which Windows/Linux simply cannot grant. Fix: declarative `data-desktop-hide` markers read from the DOM, so adding such rows later only needs a marker.

#### 7. Documentation and test truthfulness (fake-fix audit)

- **D-11 [medium] The "9 fixed-vector tests" don't exist, and none is a real known-answer test**: actually 8, and all self-referential — `aes_is_deterministic` only asserts `f(x)==f(x)`, `rsa_output_is_fixed_length` only checks length, `constants_match_other_implementations` compares a constant against a literal declared once in the same file. Measured: change `PRESET_KEY` to any 16 bytes and change the literal in the test to match, and all 8 tests **still pass** while the real API only returns `{"code":400}`. These tests cannot catch the very class of error they claim to guard against. Fix: compute three known-answer vectors **independently** with `openssl` and Python's `pow()` (full weapi chain / song_url shape / complete form body) and add them as real KATs. Effectiveness check: tampering one character of `PRESET_KEY` makes 4 KATs fail immediately while the old self-referential tests all still pass.
- **U-06 [medium] Two `sed` calls in `sync-version.sh` had no anchor assertion**: `build.gradle` and `sw.js` only checked "did content change", but when `sed` doesn't match at all old and new are equal too → reported "already up to date, unchanged" and exited 0, silently producing a wrong-version build. Reproduced: change `versionCode 130` to AGP's recommended `versionCode = 130` form → old script said "already up to date" with exit code 0. Fix: post-replacement assertions that fail loudly. Verified the new assertions catch this exact format drift.
- **U-07 / U-08 / U-09 documentation drift**: README's "desktop not in public Release" (contradicting the shipped fact), CHANGELOG's "test cases 60 → 79" (actually 63; now **89**), and stale line counts / CI status in `desktop/README` — all corrected against measured values.
- **U-10 dead links in `docs/en/`**: fixed 5 links pointing at non-existent files.

#### 8. Two user-reported bugs (Android background playback)

Neither came from the review report — both were found by actually using the app, and both
share the same timing defect.

- **[Reported] After switching to the background, a track that finishes won't start the next one**
  Root cause: when a track ends naturally the browser sequence is "`ended` → `paused` becomes
  true (some kernels also fire `pause`) → we immediately `next(true)` to play the next track".
  That intermediate `pause` flips state to "paused" and reports it to the native side, where it
  triggers `WebView.pauseTimers()` in the background — **freezing the very timers** that drive
  progress, notification refresh and auto-advance. The next track still has to be resolved
  through the async native channel and bridge, so it simply never starts.
  Fix, two layers: (1) a JS-side "transition window" (`_advancing`) suppresses the temporary
  pause report during auto-advance (the audio was never paused by the user); (2) the native
  side now **delays the background freeze by 1500ms** and re-checks a token, so when state
  flips back to playing mid-track-change the freeze is automatically cancelled.
- **[Reported] Repeat-one: after a track ends the notification shows paused while audio keeps playing**
  Root cause: the `repeat === 'one'` branch only did `seek(0) + play()` and returned, but the
  "ended" already flipped the notification to paused; the `state true` right after restart then
  raced the native `pauseTimers` and the push was lost entirely → state never came back.
  Fix: after restart, **explicitly push the state again** (waiting for `play()` to actually
  resolve instead of betting on browser event ordering) and clear the transition window; also
  made the resume `pushMediaState` a forced push to bypass value-level idempotence — in the
  background it is the only signal that wakes the native side back up.

### 2. Docs: bilingual separation, fully fixed

- **Cross-language links no longer leak**: English docs used to cross-reference
  `SECURITY.md`, `CONTRIBUTING.md` and `desktop/README.md` — all of which are the
  **Chinese** versions, so English readers landed on Chinese pages. English docs now
  point at their own `_en.md` counterparts, with only the language-switch line at the
  top pointing at Chinese (and vice versa). Verified by a two-way static check:
  **zero cross-language references in either direction**.
- **`desktop/README` now has an English version**: added `desktop/README_en.md` (386 lines then, 415 since 1.3.3)
  matching the Chinese one section by section — architecture, bridge method mapping,
  feature comparison, three pitfalls, five CI pitfalls, artifact formats, and the
  ARM64 verification log.
- **Fixed stale claims in `desktop/README`**:
  - The header still said "validation phase / only on the feat branch / will decide about
    merging into main after testing", contradicting reality (shipped with 1.3.0, merged
    into `main`).
  - The entire **QR login** item under "Not implemented" was stale — since 1.3.0
    `chooseLoginMode` goes through the QR flow on all three platforms, and
    `login_qr_key` / `login_qr_check` are implemented on the Rust side, so clicking
    "Log in with NetEase" just works with zero UI changes. Replaced with "nothing is
    currently unimplemented" and demoted the manual `MUSIC_U` cookie to a fallback.
  - The `RippleNative.login` row in the bridge table went from "not yet" to
    "not needed (login uses QR)".
  - The "UI left for the next round" comment in `desktop/bridge.js` was equally stale and
    is fixed too — it now says plainly that not providing `login` is deliberate, not missing.
  - Kept as-is after verification: media control (tray / SMTC / MPRIS) and the
    always-on-top lyric window genuinely are not implemented, so those two "pending"
    notes are accurate and unchanged.

### 3. Release notes are now bilingual

At publish time the workflow extracts the same version's section from `CHANGELOG.md`
and `docs/en/CHANGELOG_en.md` **separately**, puts Chinese first and English after,
separated by a horizontal rule (Markdown `---`, rendered as a real `<hr>` by GitHub),
with a bilingual marker line at the top. The artifact table and signing notes go at the
end with one sentence in each language.

Two extraction bugs fixed along the way: (1) the `awk` used `next` to skip the heading
line, leaving the body without a title; (2) the trailing `---` and blank lines were
carried over, stacking up to three separators with the new one.

### 4. Regression tests: 63 → 93 (30 new, each mapping to an ID)

Added `tests/review-1.3.1.test.js` where each case is named after its review ID (`G-01` / `S-01` / `U-01`…) so the next review round can directly check "was this actually fixed". Their defining property: **they all fail before the fix**.

The `G-02` case is a **real decoding** test (feeding the generated bitmap to `zbarimg`), not a structural assertion — the CHANGELOG itself records the lesson "all structural tests pass but it still won't scan", which is exactly how this module slipped through. The `U-01` case recomputes six key viewports from the same criteria as the CSS, including the real 1920×1040 gap.

### 3. What this version did not do (said honestly)

- **Batch 3 and 4** (tech debt) are untouched: removing dead code, splitting `server.js` into a factory, the `localStorage`-full fallback, single-instance/tray, and accessibility leftovers beyond `.segline`, etc.
- The report's proposed "list consistency CI check" is a **structural safeguard** with the highest payoff, but needs separate design — deferred to the next version.
- The report's D-05 (the `v1.3.0` source tag pointing at a 1.2.3 commit) is fixed in this version (`git tag -f` re-point plus a CI precondition), but it's a repository-state repair rather than a code change, recorded here for reference.

---

## 1.3.0 — Seventh Version

The theme of this version is **"taking the desktop build from *runs* to *usable*"**, plus a batch of layout and capability defects that are **only visible once it actually runs on a real device**. In one sentence: the previous version proved that "the same frontend can be moved to the desktop"; this version is about whether every detail is actually *right* after the move.

### 1. New Desktop Build (Windows / Linux, Tauri 2)

The frontend in `app/` (over 7000 lines) is moved to the desktop as-is, with **not a single line of frontend logic changed**.

The approach is to reproduce Android's `@JavascriptInterface` bridge verbatim inside the page: the desktop `bridge.js` provides `window.RippleNative`, forwarding internally to Tauri's Rust commands. The frontend cannot tell the difference — it believes it is talking to Java.

- **weapi encryption on the Rust side**: double AES-128-CBC + textbook RSA, with constants character-for-character identical to the Java / Node sides, covered by 9 fixed-vector tests. Get one byte wrong here and NetEase just returns `{"code":400}`; on screen you cannot tell whether the padding was wrong or the base64 line wrapping differed
- **20 commands**, aligned one by one with Java / server.js (the frontend calls 20, and not one is missing)
- **Pure bash frontend assembly**: `build-frontend.sh` copies `app/` and injects the bridge layer; no npm / frontend build chain required
- **Artifact formats**: Linux produces `.deb` / `.AppImage` / `.tar.gz`; Windows produces an NSIS installer / `.zip` portable build. All three platforms ship in the same Release alongside the APK
- **macOS dropped**: this machine (aarch64 Ubuntu proot) absolutely cannot produce macOS artifacts, which need the Apple SDK and signing certificates. Rather than ship an untested package, it is explicitly not done

### 2. Three Defects That "Look Right but Do Not Work"

What these have in common: **the code reads fine; only running it and actually clicking exposes the problem**.

1. **Window buttons render, but clicking does nothing**
   In Tauri 2's permission system `core:default` grants only the **query-type** window permissions and does not include `allow-minimize` / `allow-close` / `allow-maximize` / `allow-toggle-maximize`. So the three buttons render fine and the handlers are bound, but the IPC is rejected by the permission layer — and it **fails silently**, with nothing in the console. Fixed in `capabilities/default.json`.

2. **Window dragging broken**
   Tauri's **bare** `data-tauri-drag-region` attribute only fires when the click lands **directly on that element** (see `isDragRegion` in `tauri/src/window/scripts/drag.js`: it requires `el === composedPath[0]`). A drag region inevitably contains child elements (text nodes), and clicking the text makes `target` that child, so the bare attribute is dead. It has to be `"deep"` for the whole subtree to drag.

3. **Comments reported "illegal upstream path"**
   The Rust-side path whitelist allowed only lowercase `a-z`, while the comments endpoint path is `v1/resource/comments/R_SO_4_<id>` — **the uppercase letters are part of the interface name**. After checking every backend: Java allows uppercase and Node's regex has `/i`, so **only the Rust side had this defect**. The whitelist was relaxed to `is_ascii_alphanumeric()` (still rejecting `..`).

### 3. Desktop QR Login (Unified Across All Three Platforms)

A new **zero-dependency QR encoder** `app/js/qrcode.js` (about 400 lines): ISO/IEC 18004 byte mode, versions 1–10, ECL L/M/Q/H, 8 masks selected by penalty score, GF(256) Reed-Solomon, BCH format information.

The login flow is now QR scanning on all three platforms: Android / desktop / browser all scan with the NetEase Cloud Music app on a phone. The state machine covers 801 (awaiting scan) / 802 (scanned, awaiting confirmation) / 803 (success) / 800 (expired).

**How this code was verified deserves its own note**: structural tests, BCH validation and module-count checks all passed, yet the QR code **would not scan**. It took a real `zbarimg` decode to find three bugs:

- The serpentine direction of the data fill was derived from the column number instead of the **column-pair index** — both odd and even columns were wrong half the time
- The bit order of the two format-information copies was reversed: the first copy bit14→bit0, the second should be bit0→bit14
- The dark module was written at `(size-8, size-8)`; the correct position is `(size-8, 8)`

The third one makes the point: **one pixel wrong and the entire code becomes unscannable**. No amount of "looks correct" self-checking gets past that; it has to be actually decoded.

### 4. Four Layout Problems on the Player Page

- **Lyrics overlapped the progress bar**: a grid item's `min-height` defaults to `auto`, so it is as tall as its content and **overflows** its track onto the progress bar below. Fixed with `min-height:0` + `align-self:stretch`
- **Controls not centred when lyrics expand**: `.np-ctl` was missing `margin:8px auto 0`, so the box was capped at 460 wide but still left-aligned, leaving "previous / play / next" stuck to the left
- **No transition when expanding / collapsing**: `grid-template-areas` itself cannot interpolate, but `grid-template-rows` tracks of numeric values can — used for a smooth 0.3s transition
- **Too empty when collapsed**: lyrics are now vertically centred, and the wide-screen line count went from 3 to 5

### 5. Window Titlebar No Longer Covers the Top of the Page

The previous version used "a 34px dark bar + `html{padding-top:34px}`". That padding pushes the entire page down 34px, so **whatever sits at the top of any page is permanently covered**, and a solid dark bar over a light page looks like a strip of tape — the opposite of "immersive".

It now follows the approach of mainstream desktop clients: **there is no such thing as a "titlebar"**, only three zero-height window buttons floating in the top-right corner, taking no layout space. The page's own header already has search / theme / settings on its right, and the window buttons line up to their right, visually forming a single row of controls.

Related adjustment: the buttons float on the very top layer, above the full-screen player layer (`z-index:60`) and custom modals (`z-index:120`) — otherwise, opening the player leaves no way to close or minimise the window.

### 6. Wide-Screen Information Architecture Consolidated

With the sidebar expanded, the search / theme / settings circular buttons in the header are **completely redundant** with the left navigation. On wide screens they are withdrawn and folded into the sidebar:

- Search → sidebar "Search"
- Settings → sidebar "Mine"
- Theme → the sidebar fold row, placed to the left of the expand/collapse arrow

**Mobile is unaffected**: the hiding rule lives in the media query where the sidebar is actually shown, and phones have no sidebar, so those three header buttons remain the only entries there.

### 7. Three Small Defects

- **Third lyric line left-aligned**: `.np-lyric .ln` was `display:block` and relied on the parent's `text-align:center`; the wide-screen rule `.ln:nth-child(3){display:flex}` turned it into a flex container, and `text-align` does not control inline content of flex items while the default main-axis alignment is `flex-start`. **Only line 3 was made flex, so only line 3 was crooked**. Measured centres: lines 1 and 2 at 852/870, line 3 at 717. Adding `justify-content:center` brings all three to 860
- **Logo misaligned when the sidebar is collapsed**: the collapsed state relies on a group of "only an icon left, so centre it" rules, but `.rail-brand` was missed. Every other icon centres at 83; only it and the home icon sat at 77
- **In-app notifications defaulted to off**: the top toast is the **only immediate feedback** for actions like changing track, liking, or network failures; defaulting it off leaves people unsure whether an action took effect. Now on by default

### 8. Mobile-Only Settings Hidden on Desktop

Four items in "Notifications & Background" — **notification playback controls / non-interrupting notifications / send test notification / request notification permission** — all depend on Android native capabilities (`PlaybackService`, `POST_NOTIFICATIONS`, `RippleNative.notify`). On desktop they either do nothing or permanently show "not authorised", so keeping them only makes it look broken.

The criterion is the explicit `platform: 'desktop'` from `bridge.js`, **not capability detection** — the desktop bridge reproduces every method with its exact signature (returning `false`) to keep "zero frontend changes", so probing would be fooled by those placeholders. Android has no such field, so it reads `undefined` and stays unchanged.

"In-app notifications" is a pure frontend toast and works fine on desktop, so it is **kept**.

### 9. CI

- Both the Android and the desktop matrices (Linux-x64 / Windows-x64) now pass
- Two GitHub Actions pitfalls hit along the way are recorded in `desktop/README.md`: a job-level `if` **cannot reference `matrix`** (which yields a workflow with 0 jobs and no error); `if: |` multi-line literals are illegal; and once a workflow is broken GitHub caches the bad parse, so **the filename must change** to force a re-parse

---

## 1.2.3 — Sixth Version

### 1. Rectification According to the Code Review Report from GLM-5.3 Flash (Full Coverage of 71 Items)

A full review targeting 1.2.2, with a report of 665 lines and 71 items (**0 blocker** / 5 high / 28 medium / 26 low / 12 info). **All were processed**, of which 65 were actually modified and 6 were verified as not to be changed with reasons given.

The dominant theme this round is "**one list copied into three, and then each one drifting its own way**" — the previous round unified the equaliser preset lists, but two structurally identical spots were missed, and the consequences are exactly the same.

**Three List Mismatches (half of this round's highs)**

- **Five quality tiers, only four recognised**: the data model is `standard/higher/exhigh/lossless/hires`, but the whitelist has four values and **is missing `hires`**, while the settings buttons are yet another set of four that **is missing `higher`**. Picking Hi-Res works for the session and silently falls back to "Extreme" after a restart; and `higher` has no UI entry at all, so the first step of the five-tier downgrade chain is dead. All three are now five tiers, with a "Higher" button added to settings.
- **Six play modes, only three persisted**: the mode button cycles through 6 states but the whitelist holds 4 values, so choosing "Repeat One / Play in Order / Shuffle" is discarded on save. Worse, the derived `shuffle` / `repeat` fields *are* whitelisted and survive — so after a restart **the UI says "List Loop" while playback is actually still repeat-one**. The choice is reset and the interface lies about it, which is worse than simply losing a setting.
- **`.local` hostnames were matched by an arbitrary-suffix wildcard**: the previous round correctly unified issuance and authentication onto one decision function, but that function itself matched `*.local` on any suffix, so `x.y.attacker.local` passed. mDNS only handles single-label names; multi-label ones fall through to unicast DNS, which lets an attacker pick a resolvable name pointing at this machine and bypass the whole same-origin defence. Tightened to the RFC 6762 single-label form, with rejection-direction tests added (the existing tests only pinned the allow direction, which is why the hole never went red).

**The foreground-service failure path really does crash**

- After `startForegroundService()` Android 8+ allows 5 seconds, but the retry schedule landed the third attempt at T+7.5s — the system kills the process with `ForegroundServiceDidNotStartInTimeException` before the retry even runs. On top of that, two exit paths called `stopSelf()` while the foreground state had never been established, which triggers the same class of system exception, and try-catch cannot catch it (the system decides asynchronously). The retry is now two attempts within 1 second and gives up on the third, and every exit path establishes the foreground state first.

**Token window and offline fallback**

- The token table was a global 3 slots, so a third device refreshing would evict the first one's token — the 30-minute TTL could never be used in practice. Widened to 6 slots, with the multi-device coexistence limit documented in SECURITY.
- The token issuance endpoint was entered **before** the method restriction, so `HEAD` / `POST` also issued tokens and rotated the window — prefetches and prerenders were quietly consuming it. Non-GET now returns 405.
- The Service Worker cached `/ripple-token.js`: the server sends `no-store`, but `Cache.put` ignores HTTP cache semantics and stored it anyway. On a weak network or during a server restart the fetch fails → falls back to the stale token script → the token has long been rotated out → a wave of 401s. Worse, that script is not in the precache list, so **opening the PWA offline for the first time** falls back to `index.html` — feeding HTML to a JS loader. The token script is now passed through uncached, and code requests no longer fall back to HTML.

**Places where the comments said more than the code did**

- A comment promised "tap 'I'm already logged in' to retry", and the bridge method existed, but no button called it — the control B-2 intended to give users was never wired up. By the same standard, 5 bridge methods with zero frontend callers were still present, while the header comment justified deleting three others precisely on "delete anything with zero callers".
- Java calls `window.__rippleMediaUnavailable` to let the page show "background playback restricted", but a repo-wide grep finds zero references — the channel is dead and the comment is an IOU.
- The `#i-order` icon was reported as dead code but **that was a false positive** (it is consumed via a dynamically concatenated play-mode name) and was kept. 4 false positives were disproven this round.

**Accessibility**

- The library grouping, theme, performance and quality segmented controls encoded their selected state only in a CSS class, so screen readers could not perceive it at all; `<b>` is not focusable by default, so keyboard users could not enter the group. They now have `role="tablist"/"tab"/"radiogroup"` with `aria-selected`/`aria-checked`, roving tabindex, and arrow-key / Home / End handling. The bottom capsule and the sidebar gained `aria-current="page"`.

**Visuals and contrast**

- The expanded-lyrics translation line was "`--text3` with an extra 0.7 opacity", measuring below WCAG AA in both themes (about 2.5:1 in light) — the same mistake as the `.about-note` fixed last round, just missed here.
- `.eq-note.warn` hardcoded `#e0a84f`, about 1.8:1 in the light theme: the floating-window permission warning is nearly invisible there, so the permission guidance flow simply breaks.
- The VIP gold `#F0C86A` measured about 1.4:1 in light at 8-9px, practically invisible.
- The bottom capsule toast ("press back again to exit") was positioned at 96px while the dock top edge sits at 138px — about 42px of overlap, covering most of the mini player for those 2.5 seconds.
- The `>=600px` breakpoint had lost the "+40px off-screen margin" of the sheet's collapse transform, so short sheets peeked at the top.
- The low-power tier re-added a 46px full-screen parent blur on the ambient light, while the reason it was removed was precisely that "parent-layer blur is the source of halved frame rates"; and since accent has a colour transition registered, every track change re-computed that whole layer.

### 2. Layout Alignment Fixes (Widescreen Single Column / Landscape Double Bar)

Once the left sidebar landed, the positioning baseline of the bottom bars (mini player, bottom capsule) changed, and three spots had to be fixed in a row:

- **Desktop mini player floated 78px above the bottom**: the `.dock` `bottom` still carried the `+78px` meant to make room for the bottom capsule, but on widescreen the capsule had been replaced by the sidebar and there is no capsule at the bottom any more — so the mini player hovered 78px up with a big empty band underneath. Reduced to `+13px` breathing room, flush with the bottom.
- **Landscape / short-wide windows: the mini player and the bottom capsule were not the same width**: `.dock`'s horizontal padding was written as `padding-left:var(--safe-l)`, wiping out the `14px` from `layouts.css`, so the dock stretched edge-to-edge (full width) while the capsule stayed at `left/right:12px` — two bars of similar width directly stacked, and a 2px difference is already obvious at that size. Unified to 12px so both share identical left and right edges.
- **Desktop mini player was 34px wider than the content area on each side**: the content area's horizontal padding is `max(--pad-x, (100% - --content-max) / 2)`, while the dock only had `max-width` plus `margin:auto`, centering within the "already minus sidebar" box — two different algorithms that inevitably disagree on widescreen. Using the exact same formula as `.page` makes all three alignment lines come from one source.

**The settings page's two columns no longer have a big blank gap**

After splitting settings into two columns on large screens, there was always a block of whitespace between "Interface" and "Playback". Measurement showed it was the grid stretching both cells in a row to equal height: "Playback" has 8 rows (557px) while "Interface" has 6 (424px), so the shorter side left 133px blank underneath. Adding `align-items:start` only stops the cell from stretching — the empty space still occupies a layout position, so it still reads as "a gap".

Replaced with two independent column containers (`.set-cols > .set-col`) that stack naturally with no alignment constraint; the two columns are now within 8px of each other and the hole is gone. On phones the column container degrades to `block`, where order equals DOM order, so the HTML has been reordered by reading priority (Interface → Playback → Lyrics → Notifications → NetEase → Storage).

Two alternatives were tried and rejected (reasons recorded in the comments): `columns` in a scrollable container slices content by inline width and lays it out as one long horizontal strip (measurements showed group `left` climbing to 3918px); `grid-auto-flow:dense` produces no backfill at all for equal-width cells.

### 3. New Collapsible Sidebar for Landscape / Desktop

Widescreen used to get a "vertical capsule": a floating 56px pill in the top-left with icons but no labels. That fit poorly on landscape and desktop — the 62px bottom capsule plus the 60px dock stack up to nearly a quarter of the screen height, while horizontal space is actually abundant.

Widescreen breakpoints now use a left sidebar instead:

- **Expanded**: brand mark, four main nav entries (icon + label), account summary card at the bottom
- **Collapsed**: icon strip only, content area yields the space automatically
- **State memory**: expanded/collapsed is written to `localStorage` and survives restarts; with no history the default depends on width (`>=1180` expands, narrower tablets collapse)
- **Keyboard**: `[` collapses/expands directly (not triggered while typing in a field)

Three deliberate trade-offs in the implementation:

- **Width converges on one variable**: `--rail-w` drives both the sidebar width and the `.app` `padding-left`, so "sidebar grows" and "content yields" are always the same layout pass with no chance of two sets of numbers drifting apart. The collapsed state just swaps in `--rail-mini`.
- **Both forms share one DOM and one `go()`**: the bottom capsule and the sidebar are two shells over the same navigation. Keeping a separate "current page" in each would eventually drift into "the highlight moved but the page did not".
- **The sidebar must disappear completely on phones**: the `data-rail` attribute persists across devices, so a collapse rule without a breakpoint would leave an empty strip on phones — that rule must live inside the media query.

The collapse button, brand name and account card are laid out on **three separate rows**. On one row, icon 30 + brand ~70 + button 28 plus three gaps does not fit in a 130px column, and the brand name gets truncated to "Ripp".

### 4. Two Items Judged Not to Change

- **Token TTL stays at 30 minutes**: a shorter TTL looks safer on paper, but the frontend only fetches a token once at page load and does not auto-renew on 401 — shortening it would trade a security worry for an availability bug (the page starts returning 401 after a while). And for the actual threat model of "an attacker on the same machine", a shorter TTL adds almost nothing. This judgement was made last round and the review raised it again; the conclusion stands.
- **`info` toasts stay hidden when "In-app notifications" is off**: that is the intent, with `check` / `warn` as exceptions.

### 5. Regression Testing

- Test cases **60 → 63** (new cases for multi-label `.local` rejection, Host/Origin consistency, token expiry and IP binding, upstream path traversal)
- Five-tier quality and six-tier play mode were verified round-trip in practice (select → persist → reload → still in effect)
- The sidebar was verified item by item at three viewports: 1280×800 (expand / collapse / memory after reload / nav highlight), 390×844 (must be hidden), and 844×390 phone landscape (must be hidden)

---

## 1.2.2 — Fifth Version

### 1. Rectification According to the Code Review Report from Hy4 Flash (Full Coverage of 32 Items)

A full review targeting 1.2.1, with a report of 328 lines and 32 items (0 blocker / 2 high / 9 medium / 14 low / 7 info). **All were processed**, of which 30 were actually modified and 2 were verified as not to be changed with reasons given.

The most important thing this round was **catching two "fake fixes" from the previous round** — the comments and CHANGELOG both claimed they were fixed, but the logic never actually took effect. Neither was covered by tests, so they stayed alive.

**The Two Fake Fixes**

- The resume "user has taken over" guard was a no-op: the sequence number increment was written *after* the online quality-resolution loop. During slow-network resolution the guard would "catch up" to itself, so old tracks overwrote new ones and the old progress was written into the new track's element. The registration now happens at the very start of the function, with checks before all 5 nodes that write to the player. (Second fix for E-08)
- Search "Load More" was guaranteed to throw `NotFoundError`: new rows were inserted with `insertBefore(row, more)`, but `more` is a **sibling** of the list container — per the DOM spec the reference node must be a child. So every click fell into `catch`, the button permanently showed "Load failed", and online search could only ever show the first 30 results. Changed to `appendChild` (new rows belong at the tail anyway), and the old-cache fallback path was rewritten as well. (Second fix for E-01)

**Player**

- Auto-playing on cold start: `Player.load(t, {autoplay:false})` passed an **object**, and objects are always truthy, so `if (autoplay)` always started playback. With no user gesture the WebView refuses and falls back to muted playback — the classic "progress bar is moving but there is no sound". The call site now passes a boolean, and `load()` normalizes both forms so future object-style calls stay silent too
- Roam continuation queue was neither deduplicated nor capped: now deduplicated by id with a 300-track cap, plus a fix for the current-track index offset when truncating from the head (otherwise it pointed at a different track)
- Equalizer preset whitelist, implementation, and panel all had different lists: "Bass" and "Night" were rejected by the whitelist on save and fell back to Off after restart; conversely `jazz`/`classical` were whitelisted but had no curves, so selecting them was just silence. Unified to match the implementation and panel; users who historically picked those two values are explicitly mapped to Off via `MIGRATE` with a log line — simply deleting them from the whitelist would silently wipe old user settings
- Existing logic for lyric-tap seeking, playback speed, and sleep timer is unaffected

**Interface and Interaction**

- Esc could not close any dialog: the branch referenced `closeAnySheet` and `[data-modal-cancel]`, neither of which exists anywhere in the repo (the former is a dead identifier, the latter should be `[data-cancel]`). So on hitting a dialog it neither closed it nor reached `closeNP()`, because of an unconditional `return`. Now it reuses the exact decision order of the back key `__rippleBack`: modal → sheet/mask → player page
- The "Albums" and "Artists" group rows in the library looked exactly like clickable track rows but did nothing when tapped. They are now genuinely clickable — tapping an album/artist filters to its tracks and switches back to the "Songs" tab, and the count heading becomes "Album name · N tracks" and clears the filter on tap. Group views use the unfiltered list, otherwise switching back to the "Albums" tab after drilling into one album would leave only that album
- Hero "Shuffle" was silently dropped when it collided with an in-flight request, yet still showed the old track name. It now queues (keeping only the last request), and the button shows "Switching, one moment" while busy. Also fixed the deterministic randomness in the force branch — the same track was always picked on the same day, making "Shuffle" a no-op
- "Refresh Profile" only cleared `_myPl`: the home page's daily recommendations / recommended playlists / charts caches were never invalidated, so on a weak network it did nothing. Now routed through `invalidateHomeCaches()` (including `_homeSig`, otherwise `renderHome` short-circuits)
- Slider tooltips in the playback settings panel showed bare numbers: the format table read the key from `data-set`, but the four sliders in that panel use `data-opt`, so "Volume" showed `0.85` (should be `85%`), speed `1.05` (should be `1.05×`), font size `12` (should be `12px`). Both attributes are now recognized
- Opening a playlist wrote the truncated result **back into the cached object**: the first open showed "first 300 of 500", and opening the same playlist again showed only 300 with the note gone. Now only the render copy is truncated
- Turning off "In-app notifications" also swallowed `check` success confirmations: "Added", "Logged in", "Restored defaults" carry the same "tell me it worked" duty as `warn`, and swallowing them produces the same "tapped and nothing happened". `check` is now an exception
- Light theme `.about-note` (10px explanatory body text) had a 3.56:1 contrast ratio, below WCAG AA: it now uses `--text2` alone → **4.87:1**. `--text3` itself is untouched — it is a deliberate hierarchy tradeoff, and raising it globally would collide with `--text2`

**Local Server**

- `.local` (mDNS hostnames) could open the page and get a token, but **every API returned 403**: the issuing side allowed `*.local`, while the auth side used a different exact-match set. Both are now unified in a new `server-security.js` module, with issuing and auth sharing the same `hostIsAllowed`; `hostMatches` additionally requires the Origin host to exactly match the request Host (stricter than before)
- Security decisions previously had **zero automated tests**: after extracting `server-security.js`, 22 cases were added in `tests/server-security.test.js`, covering the Host whitelist (including forged suffixes and empty Host), same-origin vs cross-origin, Sec-Fetch combinations, token lifetime and IP binding, and upstream path traversal (`../`, `%2e%2e`, `%2F`, `//`, absolute URLs). Total cases went 38 → **60**
- Startup log showed "valid for 0 minutes" under a short TTL: now displayed in seconds when under one minute
- Sec-Fetch headers can be forged: this layer blocks **blind** cross-site requests (web JS cannot set `Sec-Fetch-*`), but cannot stop forgery by a program able to run on the same machine. The overstated comments were corrected and the threat model documented in `SECURITY.md`/README. **The TTL stays at 30 minutes** — the frontend only fetches a token once at page load and does not auto-renew on 401, so for a player that stays open while listening, shortening the TTL would turn security anxiety into interface-wide failures; meanwhile the benefit against a same-machine attacker is ≈0 (they can just issue another one)

**Android Shell**

- Synchronous disk writes on the main thread during cold start: `CrashLog.step()` and `recordExitInfo()` need a MediaStore query plus a cross-process `openOutputStream`, and the first step always fires (the time window starts at 0). Moved to a background single thread (the crash path stays synchronous — the process is about to die and queued tasks may never run), with a lock around the actual disk I/O so background writes and crash writes cannot truncate the same file
- Runtime logs were lost on crash: `LogBridge`'s header comment promised "force flush on crash", but `flush()` was only ever called when the web page asked. Added a synchronous `forceWrite()` called from the crash handler — deliberately not reusing the asynchronous `flush()`, because after a crash the process is killed almost immediately and queued tasks never get a chance to run
- Bare `Long.parseLong` in `song_detail`: one bad id from upstream throws `NumberFormatException`, which bubbles up to the bridge and makes the whole batch return `code:-1` — the user sees "playlist won't open" when only one item was bad. Now caught per item and skipped
- The crash report version is now read from `PackageManager` at runtime (falling back to a constant only if that fails). Previously, building by hand or bypassing `build-apk.sh` would leave the reported version out of sync with the real APK. The fallback string shape was deliberately preserved so `sync-version.sh`'s sed anchors and the CI `grep -F` assertions are unaffected
- Removed the zero-call `CrashLog.recordRaw()`

**Documentation**

- The English link at the top of `CHANGELOG.md` pointed to `/sdcard/CHANGELOG_en.md` (nonexistent): changed to `./docs/en/CHANGELOG_en.md`. All language cross-links between the 5 Chinese and 5 English documents are now valid (10 links, 0 BAD)
- README said "dual `<audio>` element architecture", but there are actually three: one for direct online streaming, one for local WebAudio (equalizer-capable), and one for cross-origin direct links. The last deliberately omits `crossOrigin` (third-party audio does not return CORS headers, and mixing them up would be judged a load failure)
- README/SECURITY now document `.local` access and the same-machine threat model

**Code Cleanup**

- `hideSliderTip()` was defined but never called (tooltips actually collapse via `paintSlider(el,false)`), removed
- `.dock-inner::before` removed from the liquid-glass reflection selector group: it has `overflow:hidden`, so a negative z-index pseudo-element gets clipped along with the background and never shows. Since 1.2.1 the reflection has been done via multi-layer `background` gradients
- Comments referenced version numbers that do not exist (`1.2.22` / `1.2.23` / `1.2.4` / `1.3.x`): this repo's history is 1.0.0 → 1.1.0 → 1.2.0 → 1.2.1 → 1.2.2, with none of those. Rewritten as descriptive wording
- A `responsive.css` comment claimed "min-width:840 tablet breakpoint", but the actual breakpoint is 700. Corrected

### 2. Two Items Judged Not to Change

- **`manifest.webmanifest` theme color hardcoded dark**: the PWA standalone window title bar takes the static manifest value and does not follow the light theme. Providing two manifests per system light/dark would require `index.html` to dynamically inject a `<link>`; low benefit against a large blast radius, so it stays a known limitation
- **`info` toasts are still swallowed when "In-app notifications" is off**: this is the intent of that switch (`check`/`warn` have been made explicit exceptions). `info` is mostly progress chatter like "Resolving audio source…", exactly what a user turning notifications off wants suppressed

### 3. Regression Testing

- Test cases **38 → 60** (22 new for server security decisions)
- Both fake fixes were reproduced with minimal implementations following DOM/async semantics to confirm "fails before, passes after", rather than concluding from code reading alone

---

## 1.2.1 — Fourth Version

### 1. Home Page Changed to "Daily Recommendations / Recommended Playlists / Charts"

The original second block was "Charts" and the third block was "Recently Played". Now they are replaced with:

| Position | Before | Now |
|---|---|---|
| 01 | Daily Recommendations | Daily Recommendations (unchanged) |
| 02 | Charts | **Recommended Playlists** |
| 03 | Recently Played | **Charts** |

- **Recommended Playlists** uses the `personalized` endpoint (`Netease.personalizedPlaylists(10)`),
  and is cached independently from Charts — previously it was "only fall back to recommended playlists when the chart is empty,"
  so the two endpoints affected each other, and if Charts failed there was no content below. Now they are fetched separately and fail separately.
- The "More" on the right side of Recommended Playlists **expands into a 2-column grid within the home page** (no page jump),
  and tapping again collapses it. When expanded, the horizontal scrolling row is hidden to avoid the same batch of content appearing twice;
  the button text changes to "Collapse" accordingly, and carries an `aria-expanded` state.
- Removed the "Recently Played" block (including `#gridView` / `#listView`).
  **But the rendering code is kept and null checks were added** — old cached pages (the SW may still be serving old HTML)
  still have these two containers; directly assigning `.innerHTML` would throw and interrupt the entire `renderHome`.

### 2. Added "In-App Notifications" Toggle (Off by Default)

Settings → Notifications, first item:

- **Off by default**. When turned off, the toast that pops up at the top no longer appears.
- The interception point is placed at the **entry of the `toast()` function**, rather than modifying 106 call sites —
  the latter would inevitably miss some, and future newly added notifications would be forgotten again.
- **Two exceptions are unaffected**:
  - `warn` (failure/exception) types are still displayed. If "login incomplete" or "this song cannot be played"
    were also swallowed, users would only feel "nothing happened after I tapped," which is worse.
    The intent of turning off notifications is "don't disturb me," not "don't tell me even when something goes wrong."
  - The bottom `toastBottom` (operation confirmations such as "press again to exit") goes through another channel
    and does not pass through this toggle at all.
- Native system notifications are controlled separately by "Notifications do not interrupt playback" (`notifyQuiet`); the two do not interfere with each other.

### 3. Mini Player Adds the Liquid Glass Reflection Layer

The mini player (`.dock-inner`) was already in the liquid glass list, and its `backdrop-filter`
was **completely identical** to the notification above (`blur + saturate + brightness + url(#lg-warp)`).
But visually it was clearly "flatter." The root cause was:

- The notification above does not have `overflow:hidden`, while `.dock-inner` **does**
  (used to clip the 2px progress bar and rounded corners inside it)
- The reflection highlight layer is a `::before` with `z-index:-1`, and **pseudo-elements with negative z-index are also clipped by the parent's `overflow:hidden`** — the highlight could not be drawn at all

Fix: **overlay the reflection directly into the multi-layer gradients of `background`**.
`background` is already the layer that gets clipped, so no extra DOM or pseudo-element is needed.
Three layers from bottom to top: bottom ambient shadow → 128° diagonal sweep light (same curve as `::before`,
intensity scaled by `--glass-strength`) → the original `--glass` base color.
In addition, 3 inset edges were added (top bright line / bottom dark line / inner bright edge) to create a sense of glass thickness.

It does not take effect in low quality mode (`html.perf-low`), preserving the original solid-color appearance.

### 4. Default Lyric Font Size

Continues with 1.2.0's 11px (slider range 11–19px).

---

## 1.2.0 — Third Version

### 1. Rectification According to the Code Review Report from MimiMax M3.1 Flash (Full Coverage of 135 Items)

A full review targeting 1.1.0, with a report of 1058 lines and 135 items (16 high / 62 medium / 56 low / 1 info,
no blocker). **All were processed**, of which 132 were actually modified and 3 were verified as not to be changed with reasons given.

**Data Safety and Crashes (Highest Priority)**

- "Add from link" writing records without blobs would pollute IndexedDB, and on the next startup **the entire local music library would disappear**.
  Changed to per-item try/catch + a separate restoration path for linked tracks, so a single bad record no longer drags down everything
- The crash handler was installed twice: duplicate crash files, and the Activity leaked into a static field. Changed to install only once + idempotent
- `onRenderProcessGone` returned true but did not destroy/rebuild the WebView → the back key permanently stopped working. Changed to actually rebuild
- The safeMode counter was cleared as soon as the WebView was successfully created, so it permanently failed for "failures during page loading." Clearing was moved to after the page stabilizes
- `dbClear` / `dbAll` lacked `onabort`: when a transaction aborted, the Promise would never settle, and the home page could not load

**Search and Lists**

- Search "load more" inserted new songs into the "Playlist" list (the first `.list` in the container)
- `renderAll()` unconditionally reset the search page: tapping ♥ once made the entire search result block disappear
- Playlist details had no request sequence number; when switching quickly, an old request could overwrite the new playlist
- The playlist page header always showed "Loading…" (the success path did not clear it)
- Roam continuation queue was not deduplicated, so listening became more and more repetitive

**Player**

- While dragging the progress bar, the per-second ticker pulled the slider back to the playback position
- The bottom dock progress bar was permanently invisible due to inline `width:0`
- `restoreLast()` had no "user has taken over" guard → it would steal playback, jump progress, and lose control; and it bypassed
  `Player.load()`, causing speed / MediaSession / equalizer graph to not take effect
- The fade target volume was a constant: volume changes during fade-in were eaten by the curve
- The event callbacks of the three `<audio>` elements did not verify "the event comes from the current element," so `ended` would unconditionally advance the queue
- `load()` directly called `new URL()` on invalid direct links and threw, and at that point the track had already been changed
- `seek()` had no finiteness validation: MediaSession could write NaN into `currentTime`
- `_ensureGraph` half-success would cause permanent silence and repeated rebuilding
- Lyric tap-to-seek did not subtract `lyricOffset`; after setting an offset, tapping any line was misaligned

**Exit and Background**

- Exiting the app did not stop the foreground service: the notification bar left a "Now Playing" notification that could not be swiped away and whose buttons all failed
- After the background `startForegroundService` was rejected by the system, media notifications were silently abandoned; changed to log + retry + notify the web page
- The WebView was destroyed before being detached, so resource cleanup on the exit path was incomplete
- A pile of `Ripple-crash-*.txt` files accumulated in the download directory: changed to overwrite a fixed filename + keep the most recent 10

**Login and Network**

- `logout` cleared cookies before requesting upstream (server.js); in browser mode, "Log out" did not actually log out the session
- Cookie "read-modify-write" was not inside a lock, so concurrent requests overwrote each other's `Set-Cookie`
- There were three copies of login state, and logout only cleared two (missing `CookieManager`)
- `login()` tied "login successful" to `status()`: a status timeout would make the entire login report failure
- Home page online content was serially blocked by account queries, so on weak networks it stayed on the skeleton screen for a long time
- When selecting a song, it first `await ensureLyric` before producing sound; if the lyric API was slow, it could wait for more than ten seconds
- `comments` spliced the id directly into the URL path; changed to double validation with `^\d+$` + path character whitelist
- Deleted three bridge methods never called by the frontend (`httpGetAsync`/`exitApp`/`platform`), directly eliminating attack surface

**Security Hardening**

- `/ripple-token.js` only trusted `Sec-Fetch-Site`: changed to a **short-term token** (TTL + bound to source IP +
  rotated on each issuance, keeping only 2 grace entries), and also validates `Sec-Fetch-Mode`/`Origin`/`Referer`.
  The frontend protocol is unchanged; the old "forge one header and get a long-lived token" no longer holds
- `.ripple-cookie` non-atomic write + swallowed exceptions: changed to temporary file + `rename` atomic replacement, with mandatory warning on failure
- `usesCleartextTraffic="true"` allowed cleartext for the entire app: added `networkSecurityConfig`,
  allowing only `127.0.0.1` / `localhost`
- Deleted three never-used permissions (`ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE`)
- Added `error` listener to static file `createReadStream`; `/ncm` request body limit changed to count by **bytes** (previously
  by UTF-16 code units, so Chinese could actually consume 3 times as much)
- `/ncm/*` restricted to `POST` (`GET` could also trigger logout/like/comment_add)
- Parameter validation errors return 400 instead of 502; `song_detail` adds ids validation
- Host whitelist changed to query network interfaces in real time (switching Wi-Fi / IP changes no longer causes the whole site to return 421), and the 421 response body includes the allowed list

**Performance and Image Quality**

- **Low-spec threshold raised from 2 million physical pixels to 4.5 million**: previously 1080p alone was 2.07 million,
  so almost all phones were judged low-spec, and liquid glass (the main selling point) never appeared
- "Reduce motion" no longer participates in low-spec detection (it is a preference, not a performance signal), avoiding the situation where a flagship phone with "Remove animations" enabled
  becomes a power-saving appearance without glass texture
- Frame rate measurement when offline/backgrounded was misjudged and permanently downgraded: changed to count only visible periods frame by frame
- Rebuilding the MediaStyle notification once per second during playback → changed to cache by content fingerprint, with progress interpolated by the system
- `HttpBridge` created a new thread on every call → fixed 5-thread pool + bounded queue, with explicit error when rejected
- `LogBridge` did MediaStore queries + 200KB full rewrite on the UI thread → single-thread executor + throttling
- Player page progress bar changed to `transform` (does not trigger layout)
- Settings are merged and persisted in `requestAnimationFrame`, but fall back to `setTimeout` when the page is hidden
  (previously after locking the screen, rAF paused and the sleep timer was never written)

**State and Settings**

- `settings` in localStorage did not undergo type coercion, so bad values took effect silently: added `coerceSettings()`,
  validating item by item according to `DEFAULTS` types + clamping + enum whitelist
- "List density" and "Show lyrics" settings did not take effect after restart (DOM side effects were only written when manually changing settings)
- "Restore default settings" did not roll back `Netease.base` and the already-set sleep timer
- The sleep timer wrote both `sleepUntil` and `sleepMin` to disk, and reset them to zero after triggering

**Accessibility (The Largest Part of This Round)**

- Core lists/cards/settings rows were all `div`s, and keyboard and screen readers **could not use them at all**:
  song rows, grid cards, playlist cards, playlist rows, and carousel cards were all changed to `role="button" tabindex="0"`
  + `aria-label` + Enter/Space activation; `span.more` changed to a real `<button>`
- Custom-drawn dialogs had no `dialog` semantics, did not take over focus, could not be closed with the back key/Esc, and would exit the app:
  added `role="dialog"` + `aria-modal` + `aria-labelledby` + focus takeover/trap,
  **the back key now preferentially closes the modal** instead of exiting the app
- Added `aria-label` to 15 icon-only buttons; changed 9 switches to `role="switch"` + `aria-checked`
  (written in both the click path and startup sync), and added `aria-label` to 6 sliders
- Secondary text contrast in the light theme was only 2.38:1: `--text3` light .38→.52 (3.56:1),
  dark .36→.50 (5.32:1), `--lyric-dim` light .55→.68 (5.95:1),
  and removed the extra `.8` transparency from `.about-note`
- The collapsed player page and six sheets were still focusable: `visibility:hidden` (with delay to ensure the animation completes)
  + `inert` double interception
- Touch targets smaller than 44px: added hot zones for `.gcard .pl`, `.c-card .c-play`, `.chip`, `.sw`, etc.
  (`.sw`'s `::after` is already occupied by the white dot, so the hot zone uses `::before`)
- Full lyrics "current line enlargement" was suppressed by inline `font-size`: changed to use the `--ln-size` variable + `calc(×1.12)`
- Added a live region to the bottom capsule hint; the space key no longer hijacks button activation

**Visual**

- When lyrics expanded, **the title first jumped down 125.6px and then flew up**: the root cause was that on the first frame of expansion
  `min-height` became zero, and the freed space was grabbed by the cover container's `flex-grow:1`. Changed to keep
  `min-height` in the expanded state; measured title displacement changed from "534.9 → 660.5 → 50" to monotonic "534.9 → 50"
- The expand/collapse easing curve was replaced with a 14-control-point `linear()` finalized by the author's tuning (fast start, slow end),
  with a fixed duration of 0.3s
- The development animation tuner shipped with the production package (long-press "About" to pop up a fullscreen panel): **removed from the production package**
- The fallback rule "if there is no cover, do not draw the blur layer" could never be hit (`coverOf()` always returns a URL):
  changed to use the `body.no-cover` class
- Format/VIP badges in lists were permanently `display:none`: changed to display normally, hiding only below <360px
- `manifest` locked portrait orientation, making `responsive.css` landscape layout dead code: unlocked

**Engineering Quality**

- Added `tests/lrc.test.js`: **38 test cases** covering LRC parsing (four timestamp formats mixed),
  same-timestamp deduplication (0.05s), original/translation 300ms nearest-neighbor merging, and fallback by line number when timelines are inconsistent
- Added `.eslintrc.json` + `.prettierrc`
- CI version consistency check changed to exact matching (`versionCode 11` no longer matches `110`),
  and added `sw.js` `CACHE` validation
- CI added a Java compilation gate (aapt2 compile → link to generate R.java → javac)
- CI artifacts only upload the final `Ripple-*.apk`, no longer including unsigned intermediate products
- The CI release step no longer fails when this section is missing from CHANGELOG (the original else branch did not create a file)
- The Gradle path was completed with `signingConfigs` (same signature as `build-apk.sh`),
  and version syncing was extracted into `android/sync-version.sh` shared by both paths
- `build-apk.sh` directly `exit 1` on version parse failure (previously silently fell back to 14 / 1.3.5)
- Manifest package injection in `build-apk.sh` changed to structured insertion + double assertion, and the build fails if the format changes
  (`--rename-manifest-package` is unavailable on aapt2: it requires the input manifest to already have `package`)
- `MediaStore` persistence logic was extracted from `CrashLog`/`LogBridge` into `PublicFile.write()`
- Notification small icon changed from the system `android.R.drawable.ic_media_play` to a custom 24dp monochrome vector
  (on some ROMs the system icon is tinted into a white block)
- Dead code/dead style cleanup: deleted about 10 classes such as `.brand`/`.tbspacer`/`.navtabs`/`.titleblock`,
  4 CSS variables that were declared but never read, and 5 zero-reference ids; removed the empty `prof()` wrapper
- Merged duplicate grid declarations for `.np-inner` in `responsive.css`

**Documentation**

- README's 7 screenshots were added (`docs/screenshots/`, PNG compressed to about 1.6 MB total),
  corrected "0.67 MB" to the actual APK size, Java class count, and the "no Gradle dependency" wording
- SECURITY.md's "cross-site, headless requests are all 403" was not true in practice, changed to accurate wording
  (browser cross-site requests are rejected; other programs on the same machine can still access, but tokens are short-lived)
- SECURITY.md / README added measured notes that chmod is ineffective on `/sdcard` (fuseblk)
- Installation instructions now state the debug signature and "install only from this repository's Releases"
- CONTRIBUTING's SW cache name modification method is outdated (automatically synced by the script; do not edit manually)
- All "review X.Y fixed" style comments were changed to explain "why it is done this way," and history was collected into this file

### 2. Default Value Changes in This Round

- **Default lyric font size 14px → 11px** (slider range 11–19px). More compact by default, leaving more space on the player page
  for the cover and the breathing room of three lines of lyrics; the font size can still be adjusted at any time in settings.

---

## 1.1.0 — Second Version

### 1. Rectification According to the Code Review Report from MimiMax M3.1 Flash

An external review of 751 lines listing 91 issues (9 blocker / 26 high / 32 medium / 24 low).
Rectification was completed in five batches:

**Blocker (9, all fixed)**

- Searching once permanently broke the search page (hot search/recommendation nodes were wiped by `innerHTML`, and subsequent rendering threw)
- Service Worker cache version was decoupled from the code version → the entire app froze on an old version
- `server.js` same-origin determination could be forged by the Host header → login state could be stolen
- Remote direct links from "Add from link" could never play (CORS routing error)
- Song switching/fade-in/fade-out used the mutable `this.el` throughout → it would fade out and pause the new song
- Equalizer presets did not take effect for the first local song (but the settings page showed it as enabled)
- When an IndexedDB transaction aborted, the Promise never settled → import permanently stuck
- In the light theme, the contrast of non-current lyric lines was only 1.43:1
- `prefers-reduced-motion` did not actually degrade

**High (26, all fixed)**

Experience: search results could only show 30 items (`offset` was never passed down), a playlist with tens of thousands of songs rendered tens of thousands of nodes at once,
`status` timeout caused "Not logged in to NetEase Cloud Music" to be incorrectly displayed, the exit confirmation window
and the prompt duration were inconsistent, "Clear playback history" had no secondary confirmation, and background timers were never cleaned up.

Visual/performance: `.page` ran transition and animation at the same time, causing a pull-back at the end,
the progress bar transitioned `width` and triggered layout, `will-change` permanently occupied GPU memory,
glass saturation mixed four levels, panels stacked 4 layers of `backdrop-filter`, 14 touch targets were smaller than 44px,
and the whole-screen dominant color jumped instantly during dynamic color extraction.

**Medium / Low**: see the sections below; key points were handled according to impact.

### 2. Liquid Glass (High Image Quality Exclusive)

Referencing iOS 26's Liquid Glass, four features:

- **Gaussian blur** — `backdrop-filter:blur()`
- **Refraction** — `backdrop-filter: url(#lg-warp)`, using SVG's `feTurbulence` +
  `feDisplacementMap` to make the content behind actually bend.
  This is the boundary between liquid glass and ordinary frosted glass: ordinary frosted glass is uniformly blurred and looks like frosted plastic;
  real glass has thickness, and its edges **bend and displace** the background.
  Measured confirmation: horizontal stripes became waves after passing through the glass, while the control group (blur only) had straight stripes.
- **Reflection** — top bright line + bottom weak reflection + `::before` laying a 128° diagonal sweep light
- **Dynamic response** — when pressed, blur ×1.18, saturation ×1.06, brightness raised

All are uniformly driven by the "Glass Strength" slider: 0–40px normalized into `--glass-strength` (0–1),
scaling refraction amplitude, reflection highlight, and press strength at the same time. Pulling it to 0 completely disables `backdrop-filter`.

Low quality mode remains as before (ordinary frosted glass + solid base).

### 3. Real-Device Feedback Fixes

A round of intensive user testing, each item tracing the root cause backward from the symptom:

| Symptom | Root Cause |
|---|---|
| Lyrics unavailable after re-entering the app | In the restoration flow, the UI rendered first and lyrics came back later; timing mismatch |
| Layout exploded in floating window (411×685) | Cover size used a "larger value" fallback, ignoring container height |
| 411×851 fullscreen height incorrect, status bar not covered | safeMode judged `streak >= 1`, so after one restart it permanently degraded |
| Comments did not follow when keyboard popped up | Native `getInsets()` missed `ime()` |
| Last row of the music library was blocked by bottom navigation | Page padding was hardcoded to 150px and did not include `--safe-b` |
| Bottom navigation went out of bounds to the right | Liquid glass's `position:relative` overrode the original `absolute` |
| The page could be dragged anywhere | `html` did not lock `overflow` |
| An extra panel inexplicably appeared at the bottom | The panel collapsed with `translateY(101%)`, which was not enough to move it out when content was small |
| Home page large card had no cover after re-entering | After recommendations returned, only the horizontal scrolling area was updated; the hero was never redrawn |
| The time in the upper-left corner stopped at the moment of startup | It was only written once at boot, with no periodic refresh |

### 4. Feature Changes

**Home Page Large Card Changed to "Infinite Roam" Entry**

- Data comes from `v1/discovery/simiSong` (similar songs), no longer the first Daily Recommendation
  (previously it was the same image as the first small card below, looking duplicated)
- Three-level seed fallback: currently playing online song → first song in "Liked" → random Daily Recommendation
- Tap the main button: fill the queue starting from the song on the card and play, switching mode to `roam`
- Tap the secondary button: change to another song for display, without replaying
- Results are stored in `localStorage`, so the first frame on cold start already has a cover

**Search Pagination**

Previously fixed at 30 items; the `offset` parameter was defined but never passed anywhere in the project, and the UI still displayed the total count.
Now there is "Load More" + automatic fetching when scrolling to the bottom; new results are appended rather than rebuilding the list.

**Other**

- In-flight request deduplication (tapping the same song repeatedly no longer sends multiple requests)
- Settings sliders merge disk writes (dragging no longer fully serializes localStorage every frame)
- Back key double-confirmation to exit; the judgment window and prompt duration are unified to 2500ms
- `:focus-visible` keyboard focus styles, `aria-live` prompt area
- Cover size changed to be driven by a single CSS variable; removed the entire measurement/freeze/compensation logic

---

## 1.0.0 — First Complete Version

### Player Page

- Cover absorbs the remaining height; bottom buttons are fixed to the bottom
- Tap lyrics to expand in place (the overall page layout shifts up, no separate overlay)
- Horizontal swipe on the cover to change songs (the next cover slides in)
- Pull down to close the player page
- Playback settings panel (top-right …), equalizer, playlist
- Restore the last played song and progress (online tracks re-resolve the audio source after restart)

### NetEase Cloud Music Integration

- weapi protocol (double AES-128-CBC + RSA)
- Login (phone number / QR code), Daily Recommendations, search, playlists, comments, likes, Heartbeat Mode
- Audio quality tier switching, VIP badge, trial prompt

### Native Shell

- edge-to-edge: status bar/navigation bar transparent, the web page handles insets itself, insets passed through CSS variables
- Foreground service + MediaSession: notification bar playback controls, lock screen controls, headset buttons
- Status bar lyric overlay (adjustable color, font size, position)
- Crash logs, software logs, safe mode

### Adaptation and Performance

- Breakpoints judged by width + aspect ratio (phone / large phone / tablet portrait and landscape / foldable / desktop)
- Tablet left vertical navigation, two-column player page
- Low-spec mode automatically degrades (ambient light, noise, glass blur, panel backdrop-filter)
- Cover grid `content-visibility`, page `contain:paint`

### Themes

- Dark / Light / Follow system
- Dynamic color extraction (extract dominant color from cover)
- Liquid glass appearance (upgraded to real refraction starting from 1.1.0)