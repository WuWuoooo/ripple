# Ripple memory measurements · background playback

- **Target**: the Android build (`com.ripple.app`), measured on version 1.4.2, `targetSdk` 34.
- **Device**: one Android phone whose vendor offers a "free-form small window" multi-window
  mode (**model and vendor name redacted**).
- **Measured**: 2026-12-04.
- **Method**: sampled item by item with `dumpsys meminfo`, with music **playing in the
  background the whole time** — playback was never stopped.
- **Purpose**: this is the **only** primary evidence behind 1.4.4's `html.bg-idle` work and
  the 1.4.5 background-cost conclusions. The text below is the external report, redacted and
  extended with our own A/B re-checks; the original (device identifiers and developer paths
  intact) stays local under `docs/内部文档/` and is not committed.

> **Why this document is committed**: the 1.4.4 CHANGELOG, `app/js/app.js`,
> `tests/bg-idle.test.js` and `app/css/responsive.css` all point at "the memory measurement
> report" as their evidence — four references to a file that `.gitignore` kept out of the
> repository. Anyone following those references got a 404, which turns "this number was
> measured" into an unverifiable claim (1.4.4 review, M-8).

---

## 1. The two options the external report proposed

### Option 1: fully destroy the WebView at the right moment

Triggers: the user leaves the Activity hosting the WebView / a free-form window is detected /
`onTrimMemory(TRIM_MEMORY_BACKGROUND)` fires.

Standard sequence (Kotlin):

```kotlin
webView?.stopLoading()
(webView?.parent as ViewGroup?)?.removeView(webView)
webView?.destroy()
webView = null
```

Cost: the next use has to `new WebView()` again and reload the page.

### Option 2 (compromise): keep it alive, only cut CPU

When destroying the WebView is not acceptable (fast restore matters), call
`webView.onPause()` to pause JS and timers. EGL/GL memory is **not** released, Graphics does
not drop — only CPU load goes down.

---

## 2. What the external report observed (redacted)

| Item | Reading | Conclusion |
|---|---|---|
| Native Heap (Private Dirty) | ≈ 15–16 MB while playing | audio decoder heap looks normal |
| Same session, later | dropped to 3796 KB | music **never stopped** — so the decoder partially frees/rebuilds; this is not "it drops once playback ends" |
| Java heap | low throughout | rules out Bitmap / Java object leaks |
| Graphics (full-screen background) | steady ≈ 21 MB | the WebView instance stays resident, so its video memory does too |
| Graphics (switched to free-form window) | +≈ 50 MB | the system allocates a separate Surface for the small window; **not an app leak** |
| Combined stress (background playback + resident WebView + free-form window) | Graphics in the 70 MB range, total Pss ≈ 147 MB | — |

Report conclusions:

1. The `PlaybackService` foreground service runs normally and music keeps playing.
2. The WebView lifecycle only hides the view and **never calls `destroy()`**; backgrounding
   and going into a small window both keep the Chromium sandbox process bound to the host.
3. Java / Bitmap leaks are ruled out.
4. The extra Surface cost of the vendor's free-form window is system behaviour — no app code
   can remove it.

---

## 3. Our re-check: neither option applies to this project

The external report assumes **playback happens in a native decoder**. This project's premise
is completely different. Every row below was verified during 1.4.4 by measurement or by
reading the source, and is recorded so the next person can re-check it.

### 3.1 Premise: the player lives entirely in the web page

| Claim | How it was checked | Result |
|---|---|---|
| `PlaybackService` is only a notification + `MediaSession` facade | source grep | `MediaPlayer` / `MediaCodec` / `AudioTrack` / `ExoPlayer`: **zero hits** |
| The player is the page's `<audio>` elements | `app/js/player.js` | `this.elA/elB/elC = new Audio()` — three elements |
| The APK contains no native libraries | zip directory scan | `.so` files: **0** |

So "destroy the WebView and playback continues" **does not hold here** — destroying the
WebView kills the player. Option 1's premise is absent.

### 3.2 "Set INVISIBLE in the background": **refuted, code removed**

Setting `View.INVISIBLE` on the WebView inside `onPause()`, A/B controlled:

| Metric | Without INVISIBLE | With INVISIBLE | Delta |
|---|---|---|---|
| View flags | `VFEDHVC..` | `IFEDHVC..` | the change really applied |
| Background Graphics (KB) | 19384 | 19272 | **−112 KB (0.6%, within noise)** |

Root cause: on backgrounding, the host window is already `mWindowVisibility=8` (GONE), so
Chromium has already stopped its compositor — setting INVISIBLE is giving orders to a machine
that has already stopped.

**This refuted judgement is pinned in `tests/bg-idle.test.js`** (3 assertions + 1 meta-test)
so nobody adds it back on intuition.

### 3.3 "Suspend decorative animations and filters in the background": **works, adopted**

`html.bg-idle`: while the page is hidden, this class goes on `<html>` and CSS turns off
things that cost frames while producing nothing visible.

**Compositor frames** (headless Chrome + Tracing, 6-second windows, three independent runs):

| Run | Without bg-idle | With bg-idle | Reduction |
|---|---|---|---|
| ① | 298 frames | 62 frames | −79.2% |
| ② | 304 frames | 98 frames | −67.8% |
| ③ | 366 frames | 130 frames | −64.5% |
| **Mean** | — | — | **−70.5%** |

**Renderer CPU on a real device** (25-second window, utime+stime ticks from
`/proc/<pid>/stat`):

| State | ticks |
|---|---|
| Foreground | 1255 |
| Background | 137 |
| **Reduction** | **−89.1%** |

What gets suspended: the `.ambient i` infinite drift loop, the full-screen
`mix-blend-mode` on `.grain`, `.np-bg`'s `blur(44px)`, every `backdrop-filter`, and
compositor layer promotion.

### 3.4 "Lazy-decode the afp wasm": **negative optimisation, reverted**

The most counter-intuitive one, and the most worth keeping.

| Approach | Memory |
|---|---|
| Decode on load | 434 KB |
| Lazy decode (call `atob` only when used) | **729 KB** |
| Emit only the 308 KB literal, never decode (control experiment) | 728 KB |

**Lazy decoding costs 295 KB more than decoding on load.**

Root cause: V8 keeps the 308 KB base64 as a **resident literal** in the source; only after
`atob` produces the decoded form can that literal be released. For base64-inlined resources
the "save memory" intuition is exactly backwards.

---

## 4. Real-device memory baseline (1.4.4, playing, PSS)

| State | Host process | Renderer process | Total |
|---|---|---|---|
| Background | 97 MB | 124 MB | **≈ 221 MB** |
| Foreground | 182 MB | 130 MB | **≈ 312 MB** |

The ≈ 91 MB that foreground adds over background is **almost entirely the host process's
Graphics** (25.0 → 87.5 MB, of which `EGL mtrack` accounts for 56.4 MB).

> RSS (background ≈ 269 + 277 MB, foreground ≈ 371 + 288 MB) double-counts shared pages.
> Compare memory with PSS, not RSS.

---

## 5. Measurement traps (do not repeat these)

1. **Any number without an A/B control is noise.** The INVISIBLE change looked like it saved
   5.6 MB only because the control group was dropping too.
2. **`getHeapUsage().usedSize` misses LargeObjectSpace** — external strings and
   ArrayBuffers are not counted: an empty page reported 427 KB and a page carrying a 308 KB
   string reported 428 KB.
3. **`performance.memory` is quantised** — three completely different test pages all
   reported 9766 KB.
4. **Cross-page measurement gets polluted by the previous page's globals** — create a fresh
   target (`Target.createTarget`) for every measurement and load via a real `<script src>`
   instead of reusing a page.
5. **Claim the renderer by ownership**: `dumpsys activity processes | grep -A6
   sandboxed_process0` and check whether `packageList` contains `com.ripple.app` — other
   WebView apps can be running on the same device.
