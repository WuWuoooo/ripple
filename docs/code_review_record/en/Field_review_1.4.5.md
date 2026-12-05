# Ripple 1.4.5 Desktop Field Review

> **Translated from the original Chinese report, archived for reference.**
> The original is `docs/code_review_record/zh/实测锐评_1.4.5.md`.
> Environment details below are reproduced as reported by the author; the CDN/proxy
> hostnames have been redacted to placeholders.

> Subject: `Ripple_1.4.5_amd64.deb` (provided by the user) + GitHub `WuWuoooo/ripple` 1.4.5 source
> Environment: Ubuntu 22.04.5 container / Xvfb 1920×1080 / no GPU (software compositing) /
> no audio device / egress through an HTTP proxy / WebKitGTK 2.50.4 (jammy-updates)
> Method: `dpkg -i` install → launch under `dbus-run-session` → screenshots + process PSS/RSS +
> the app's own log `~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt` + run the same
> frontend under Chromium for a memory comparison + read the source to verify observations
> Not covered: signed-in state (no account), song identification (no microphone / no loopback),
> the desktop lyric window, the Windows/macOS artefacts

---

## One-line conclusion

**This is the highest "engineering self-discipline" I have seen in an open-source personal
project, and also the worst mismatch between that discipline and the product's desktop
completion.** The protocol layer, permission surface, escaping system and performance
degradation are all done at a senior level; but once installed on a Linux desktop it exposes
three very ordinary things: **covers all broken, playback silently skipped, and the window
falls apart at its minimum size** — and none of the three tells the user what happened.

### Scores (out of 10, covering only the scope measured here)

| Dimension | Score | One-line basis |
|---|---|---|
| Code engineering | **8.5** | Per-window minimum capabilities, zero shell plugins, systematic escaping / colour extraction / logging / single-instance design |
| Architectural coherence | 7.0 | The three-target protocol layer is genuinely impressive; "identical logic" is marketing — the bridge layer is two implementations |
| Desktop completion | **5.0** | Layout collapses at minimum size, theme switching leaves rendering residue, second launch exits silently |
| Performance | 5.5 | 2.2s cold start is acceptable; 263MB PSS / 449MB RSS resident is heavy for a "one screen of list" player |
| Observability | **3.0** | Has its own logging system (a plus), but broken images / playback failures give the user zero signal and zero degradation |
| Packaging & distribution | 4.0 | `Description: (none)`, empty `Categories=`, wrong icon directory `256x256@2`, no postinst |
| Product identity | 7.5 | Liquid glass + cover-derived colour + desktop lyric window — the direction is right |

---

## 1. It installs and runs, but the first launch is "naked"

The dependency declaration is clean (`Depends: libwebkit2gtk-4.1-0, libgtk-3-0`) and it opens
once installed. But **on this machine Ubuntu 22.04's `libwebkit2gtk-4.1-0` only exists in
`jammy-updates`**, so a bare `apt-get install` without an update reports "Unable to locate
package" — not Ripple's fault, but it means README's "download and run" does not hold for users
on older mirrors.

The real first launch looks like this: **the UI is entirely in English**. The log says
`I18N: native lang -> en` — the container has no `LANG`, so the frontend falls back to
`navigator.language`, which resolves to `en-US`. A player whose copy is 90% Chinese-first shows
"Good afternoon, welcome back / Today's picks / Not signed in" on first screen in a minimal
Linux environment. **Two layers of i18n were built (DOM + native error strings), but not the
third: falling back to Chinese when the system language is undeterminable.**

![First launch: English UI, all covers broken](https://aka.doubaocdn.com/s/KEeHK5N3PT)

---

## 2. Performance: the numbers are not bad, but do not expect optimising JS to save it

| Metric | Measured | Note |
|---|---|---|
| Window appears | **~0.16s** | xdotool polling window map at 20ms, consistent across runs (empty window first, content filled later) |
| Frontend ready | **2.24 / 2.29 / 2.24 / 2.29s** | Log `BOOT: start → BOOT: ready`, includes restoring the last track and resolving its playback URL |
| Idle CPU | **0.0–0.2%** | If nothing is touched, it genuinely does nothing |
| ripple (Rust host) | RSS 155MB / **PSS 77MB** | High for a Tauri shell |
| WebKitWebProcess | RSS 241MB / **PSS 165MB** | Renderer, with only one screen of cards |
| WebKitNetworkProcess | RSS 53MB / **PSS 21MB** | |
| **Total** | **RSS 449MB / PSS 263MB** | Page idle, no playback, no lyric scrolling |
| Control: same frontend under Chromium | RSS 866MB / **PSS 335MB** | 1180×760, same `app/`, same machine |

That last row is the most valuable conclusion of this test: **the same frontend, the same page,
Chromium uses more memory than WebKitGTK (335MB vs 263MB).** So "swap the engine / use a lighter
renderer / switch to Electron" is a net negative on the memory axis. The 263MB bill is not
WebKit's — it is "rendering one screen of moving glass with a web stack": a dozen
`backdrop-filter: blur()` elements each resampling offscreen, a full-screen `mix-blend-mode`
noise layer, a full-screen `blur(52px)` on the player page — your own `perf.js` comments already
list all of them.

In other words: **this is not a bug, it is the fixed cost of the technology choice.** All you can
do is judge the tier more aggressively (the current `PHYS_LOW = 4500000` is "high quality" for a
1080p desktop, and on this machine with software compositing, high quality means a full-screen
resample) and cut the "glass layers" from a dozen down to three to five.

---

## 3. Interaction: three hard defects, none requiring deep testing to hit

**1) The 700×480 minimum is a promise on paper, not a layout capability.** `tauri.conf.json`
declares `minWidth: 700 / minHeight: 480`; dragging to 700×480 in practice: the hero headline is
cut off into the cover image, the account block bottom-left becomes `Not signe…`, the card row is
reduced to a sliver at the right edge, and the bottom playback bar covers the content area.

![700×480: hero headline pressed into the cover, account name truncated](https://aka.doubaocdn.com/s/H2dSvvBQk2)

**2) Theme switching leaves a visible rendering residue.** Toggling dark/light twice quickly
leaves a solid black rectangle in the top-left (the rail logo area), which disappears on the
second screenshot. Under software compositing + `backdrop-filter`, this is a repaint dirty
region; calling it "definitely a code bug" is unfair, but **when users on GPU machines hit
similar flicker, you have no self-check for it** — `perf.js` measures FPS, not "is this frame
drawn wrong".

![Light theme + black residue top-left after switching + toast covering the greeting](https://aka.doubaocdn.com/s/1UH4qMXEze)

**3) The second launch is "nothing happened".** The single-instance logic probes with `kill(pid,0)`
(a more restrained implementation than pulling in `tauri-plugin-single-instance`, worth praising),
but when it detects a running instance it does `eprintln!` + `exit(0)`: in a terminal you see
"Ripple is already running", **a desktop user double-clicking the icon just thinks "nothing
happened"**. The right move is to raise the existing window: Tauri 2's
`WebviewWindow::set_focus()` is enough.

One incidental observation: under Xvfb + Openbox, clicking the left navigation **occasionally has
no effect** (same coordinate retried, or Tab+Enter switches pages), while top-bar buttons are
always fine. Cannot determine whether it is compositing / focus or the event layer, but it shows
**this self-drawn UI's robustness on "non-standard desktop environments" has never been tested.**

![Search page entered via keyboard navigation: layout intact, hot words / recommendations from real APIs](https://aka.doubaocdn.com/s/Pse05Zecaf)

---

## 4. Functionality: the API works, the images are broken, the sound is mute

Let me nail the conclusion first: **the NetEase Cloud API path works.** The log shows
`RESTORE: resolve ok level=exhigh`, and the home recommendations and search hot words are real
data, so the Rust-side weapi (AES-128-CBC double layer + textbook RSA) works on this machine.
That is this project's hardest technical asset and it holds up under measurement.

But the UI looks like this:

**① 100% of cover images are broken; four cold starts and page-repaint cycles alike.** It is not
an empty `src`; the URLs are correct (`https://p1.music.126.net/...jpg?param=500y500`), and the
same URL fetched via `curl` directly or through the proxy returns `200 / 14433 bytes / image/jpg`;
pasting the same `<img>` into a clean WebKit page **sometimes yields `naturalWidth=500`,
sometimes `error`**. So this path has "first-request failure" jitter, and the frontend has **no
`onerror` fallback for `<img>`** (`artHTML()` emits a bare `<img>`; the `img.onerror` in
`paletteFor()` only drives colour extraction, not display). Consequence: one failure = a
permanent broken-image icon until the whole page is rebuilt.

![Player page: 320K MP3, lyric metadata present, cover broken, progress 0:00/4:27](https://aka.doubaocdn.com/s/wKpE7th01D)

**② Playback always fails, and it fails "silently".** The log sequence is identical every time:

```
PLAY: state playing
PLAY: source error, give up: The operation is not supported.
PLAY: media error code=4        ← MEDIA_ERR_SRC_NOT_SUPPORTED
PLAY: retry with fresh src → fails again → auto-advance to the next track
```

Attribution must be restrained: I downloaded the same 320K MP3 locally and served it to bare
WebKit over HTTP; `duration=250.8s` decodes fine; `curl` against that CDN URL returns
`206 audio/mpeg` over both http and https. **The failure is in "fetching the stream", not
"decoding it"**; the most likely explanation on this machine is that GStreamer's `souphttpsrc`
does not use the HTTP proxy (WebKit's network process does, the media pipeline does not),
compounded by the absence of an audio device. **This is an environment problem, not your bug.**

But what did you do after `code=4`? "give up", change the src and retry once, then **silently
skip to the next track**. Under real network jitter users would see "the progress bar moves, one
second later it jumps to the next track by itself, with no message" — exactly the class of
experience you most want to prevent in the "UI shows no reason" section. `showUpdateSheet` has an
error toast; playback errors do not.

---

## 5. Code: the real skill is here, and so are the real problems

Let me give credit where it is due first; this is not politeness:

- **The permission surface is textbook-level restrained.** `capabilities` are scoped per window
  (9 window capabilities for the main window, 7 for the lyric window, which alone holds
  `set-ignore-cursor-events`), `Cargo.toml` carries a comment explaining "why not
  `tauri-plugin-shell`", and `open_external` only allows http(s). This boundary is rare in
  personal projects.
- **The injection surface is handled systematically, not with scattered patches.** `esc()` /
  `safeCoverUrl()` / `cssUrl()` have clearly divided responsibilities (HTML attributes /
  `<img src>` / `style.backgroundImage` each follow their own escaping rules — `cssUrl` even
  strips `)` and `\u0000-\u001f`), and all lyrics go through `textContent`. Numbered review
  records like `F-4`/`H-14`/`M-02` are more disciplined than many company repos.
- **Performance degradation uses dual criteria — hardware rough judgement + measured FPS** — and
  keeps a "respect the user's manual choice" switch; the comment on moving `PHYS_LOW` from 2M to
  4.5M ("1080×1920 is 2.07M on its own, which puts the reference resolution into the degraded
  zone") is genuine self-falsification.
- **Single instance avoids the plugin, hand-writes `kill(pid,0)` + lock cleanup on exit + pid
  reuse handling**, and the comment explains "why the plugin cannot be used under aarch64 proot".
- **43 Rust unit tests + 23 JS tests + CI running `cargo test --lib`** is over-delivery for a
  three-target personal project.

Now the real problems:

**① `csp: null` + `withGlobalTauri: true` is a self-contradictory defence-in-depth gap.** You
narrowed the ACL to almost nothing and kept the shell plugin out, but at the same time exposed a
global `__TAURI__` to the page with no CSP at all. The moment one `esc()` call is missed (10.7k
lines in a single file + 77 `innerHTML` sites; relying on human eyes for 100% is unrealistic),
injected script gains the full `invoke()` command surface. Suggestion: add a minimal CSP
(`default-src 'self'; img-src 'self' https: data:; media-src https:; connect-src 'self' https:`)
and import `@tauri-apps/api` on demand instead of `withGlobalTauri`.

**② A 10,770-line `app.js`, zero build, zero types, 77 `innerHTML` string assemblies.** You paid
part of the engineering cost with "comments as a knowledge base + build-time strip", which is a
clever trade-off; but the price is that **no static check can catch "a new `innerHTML` forgot
`esc`"**, there is no incremental diff (every `renderLibrary` rebuilds the whole block) and no
virtual list (`grep IntersectionObserver|virtual` returns nothing). When the library reaches a few
thousand tracks, this rendering model will hit the wall before the WebView does.

**③ Test coverage has a gap.** All 23 JS tests sit on the protocol/lyric/i18n/server side, all 43
Rust tests on the weapi/audio-capture side — **not a single test has touched "window creation,
minimum size, theme switching, second launch"**. That is why the three defects in section 3 can
only be found by installing the package by hand. The desktop target should at least add one
`tauri-driver` smoke case: open the window, measure size, switch theme, screenshot diff.

**④ 38% comment density (6,364 / 16,602 JS lines) is both an asset and a liability.** It makes the
repository read like an executable design document, but it also means **the risk of comments
drifting from the implementation is amplified by the same factor** — I already saw two traces this
time: the comment above `safeCoverUrl` says "the caller falls back to the default cover" while
`artHTML()` actually has no fallback; and `withGlobalTauri` and the "minimum privilege" narrative
are not on the same channel.

---

## 6. Packaging: a 5.9MB artefact and a pile of uncleaned fingerprints

| Check | Actual | Should be |
|---|---|---|
| `Description` | `Ripple 涟漪 · 桌面客户端` + a line of `(none)` | Two-paragraph long description (Tauri emits `(none)` when `longDescription` is missing) |
| `Categories` | **empty** | `Audio;AudioVideo;Player;`, otherwise the menu puts it in "Uncategorised" |
| Icon directory | `hicolor/256x256@2/apps` | **`256x256@2x`** (`@2` is not a legal size name, so the 512px icon is effectively not installed) |
| `postinst` | none | `gtk-update-icon-cache` / `update-desktop-database` (otherwise the icon does not refresh after install) |
| `Homepage` / `Section` | missing | `Homepage: https://github.com/WuWuoooo/ripple`, `Section: sound` |
| Binary | 5.65MB text, stripped, **133 dynamic libraries** | Normal (pulled in by WebKit), but AppImage would be a more painless distribution format |
| Second launch | `eprintln!` + `exit(0)` | Raise the existing window |

One detail worth recording: `Maintainer: WuWuoooo` rather than an email format, which `lintian`
flags as an error; it does not affect installation, but it shows **no `lintian` /
`appstreamcli validate` was run before the release**.

---

## 7. Issue list (by priority)

| Level | Issue | Evidence | Suggested action |
|---|---|---|---|
| **P0** | Cover `<img>` has no `onerror` fallback; one failure = permanent broken image | `artHTML()` is a bare `<img>`; all broken across 4 cold starts | Add `onerror` falling back to a gradient + one exponential-backoff retry |
| **P0** | Playback errors skip silently with no user-visible message | Log `source error, give up` / `code=4`, no UI toast | Distinguish "network / copyright / decode" and at least toast once |
| **P1** | Layout collapses at the 700×480 minimum size | Screenshot 02 | Limit the hero headline to 2 lines + `text-overflow`; collapse the rail below 760px |
| **P1** | `csp: null` + global `__TAURI__` | `tauri.conf.json` / `withGlobalTauri` | Add a minimal CSP, narrow the global object |
| **P1** | Second launch exits silently | `main()` setup branch | `set_focus()` + `unminimize()` |
| **P2** | Falls back to English when the system language is undeterminable | Log `I18N: native lang -> en` | Default to zh when `LANG` is empty / `C` |
| **P2** | Rendering residue on theme switch | Screenshot 03 | Force a full `requestAnimationFrame` repaint after switching |
| **P2** | deb metadata / icon directory / postinst | Text | Put `lintian` + `appstreamcli validate` into CI |
| **P2** | Update check hits the GitHub API on every launch; a 403 only writes a log | Log `JS-ERROR: HTTP 403 ... desktop check failed` | 24h throttle + silent degradation on failure |

---

## 8. Five suggestions for the maintainer (by return on investment)

1. **Fix "failure is visible" first**: cover `onerror`, playback-error toast, update-check failure
   message. Twenty lines each turns "it looks broken" into "I know why it is broken", worth far
   more than another 10% memory saving.
2. **Treat "minimum size" as a test case**, not a configuration entry. 700×480 is a promise you
   made to users in `tauri.conf.json`; honouring it needs CSS breakpoints, not new features.
3. **Stop pushing memory optimisation; do "tier convergence" instead**: in the `perf-low` tier,
   cut `backdrop-filter` from a dozen places to 3 (rail / bottom bar / player page) and turn the
   noise layer off entirely. That is what can actually be saved out of the 263MB.
4. **Give `app.js` a "minimum toolchain"**: not Vite/React, just ESLint (`no-innerHTML` rule) plus
   TypeScript `checkJs` is enough — the goal is to turn "forgot `esc`" from a human-review issue
   into a red CI light.
5. **Add one desktop smoke E2E** (`tauri-driver` or Playwright + CDP): open the window, measure
   pixels, switch theme, close the window. All 66 of your tests sit at the protocol layer, and
   nothing the user sees first is covered.

---

## 9. Honest disclosure

- This machine **has no audio device**; `ALSA` cannot open `default`; remote media in bare WebKit
  also yields `error4 + duration 0`, so **"playback failure" cannot be attributed to Ripple**.
  What I can confirm is that **its error handling does not tell the user about it**.
- Broken covers **occasionally succeed** in clean WebKit (one `ok:500`, many `err`), showing
  jitter on this path; Ripple's problem is **the absence of a fallback**, not "wrong images".
- The theme-switch black block appeared in a **software-compositing** environment and may not
  reproduce with a GPU.
- Not verified: the signed-in path, song identification (Linux system loopback), the desktop lyric
  window, the Windows NSIS artefact, the 0.62MB APK claim.
- All screenshots come from this measurement (`ripple-review-assets/`); log excerpts are verbatim
  from `~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt`.

---

**Last line.** This project's technical foundation (real weapi protocol, permission surface,
escaping system, performance degradation) already exceeds most "personal works"; what it lacks is
not deeper optimisation but **turning "I know how it breaks" into "the user also knows it broke"**.
The desktop 1.4.5 experience is stuck in the last mile of productisation — and that stretch is
precisely the one that should not be patched with comments.
