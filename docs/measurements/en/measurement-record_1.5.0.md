# Ripple 1.5.0 Measurement Record

> Environment: local Android (aarch64 / Ubuntu 24.04 proot) plus a Chromium desktop cross-check
> Date: 2026-12-06
> Version: 1.5.0 / versionCode 150

Three of this release's six requirements **overturned conclusions that were written into the
repository**. So the point of this record is not "what was built" but "**how it was proven to hold
now**", because otherwise the next round will change it back to match the old comments.

---

## 1. Can the equalizer work on online songs?

### The old conclusion (written into a `player.js` comment)

> Online streams go through elA directly (the audio CDN sends no CORS headers, so wiring it into
> the graph is judged tainted and goes silent), so adjusting the EQ while an online song plays is
> inaudible — this is not a bug, it is a platform limit.

### Measurement A: is ACAO present in the response headers?

Take the real playback URL (`song/enhance/player/url`) and request it with an `Origin` header:

| Sample | CDN host | HTTP | `Access-Control-Allow-Origin` |
|---|---|---|---|
| id=33894312 | m10.music.126.net | 200 | `*` |
| id=1330348068 | m801.music.126.net | 200 | `*` |
| id=569213220 | m801.music.126.net | 200 | `*` |

### Measurement B: what about with a Range request (what the browser audio pipeline sends)?

```
Range: bytes=0-1023
-> HTTP/1.1 206 Partial Content
   Content-Range: bytes 0-1023/4276601
   Accept-Ranges: bytes
   Access-Control-Allow-Origin: *
```

All three returned 206 + ACAO.

### Measurement C: a 30-song bulk sample

Search for 88 candidate ids, take the first 30, resolve each URL and check its headers:

| Has CORS | No CORS | No URL |
|---|---|---|
| **30** | 0 | 0 |

Host distribution: six different CDN nodes (m701 / m802 / m702 / m801 / m7 / m8).

### Measurement D: does it actually make sound when wired into WebAudio in real Chrome?

`--headless=new --autoplay-policy=no-user-gesture-required`, in the page:

```js
el.crossOrigin = 'anonymous';
el.src = url;
src = ctx.createMediaElementSource(el);
src -> filter(peaking, +12dB) -> gain -> analyser -> destination
```

Result:

```json
{
  "graph": "ok",
  "play": "ok",
  "rms": 0.11473,
  "peak": 0.33799,
  "currentTime": 3.01,
  "duration": 267.25,
  "readyState": 4,
  "errCode": 0,
  "ctxState": "running"
}
```

**Conclusion: it can be wired in, it makes sound, and there is real signal in the graph.** The
constraint described by the old comment no longer holds as of 2026-12-06.

### But the criterion must not become "NetEase is fine"

If the upstream ever stops sending ACAO, wiring the element in will **silence** it — not an error,
just a progress bar that keeps moving with no sound. That is the worst kind of failure. So it is
implemented as probe + rollback, with three invariants:

| # | Invariant | Consequence of getting it wrong |
|---|---|---|
| 1 | `crossOrigin` must be decided **before** `src` is set | Setting it after load does not renegotiate -> silent output |
| 2 | Build the graph by connecting to destination **first**, then taking over the input | Taking over without a destination = permanently silent element |
| 3 | Switching tracks must clear the probe result | The new song reports "active" based on the previous song's result |

---

## 2. The "show replies" endpoint path

Every top-level comment carries `showFloorComment.replyCount` but **not the reply bodies**
(`showFloorComment.comments` is always `null`). Paths tried one by one:

| Upstream path | code | message | Count |
|---|---|---|---|
| **`resource/comment/floor/get`** | **200** | **success** | **12** |
| `v1/resource/comment/floor/get` | 404 | not found | 0 |
| `v1/resource/comments/<tid>/comments` | 404 | not found | 0 |
| `v1/resource/comments/hug/list` | 404 | not found | 0 |
| `v1/resource/comments/hug/list/flow` | 404 | not found | 0 |
| `v1/resource/comment/floor` | 404 | not found | 0 |
| `v1/comment/floor` | 404 | not found | 0 |

**Note the missing `v1/` prefix** — all the other 20-plus commands have one. The difference is
deliberate and documented.

Response shape:

```
data.ownerComment  the parent comment itself
data.comments[]    the replies
data.hasMore       boolean (more reliable than the estimated total on the main endpoint)
data.time          next-page cursor
```

Each reply carries `beRepliedUser.nickname` (who it replies to), which the UI renders as
"reply to @someone".

Writing a reply goes through `v1/resource/comments/reply`: logged out returns **301**, which proves
the path exists and requires a login.

---

## 3. Detail skeleton screen

Before: `<div class="td-sec" data-sec="album" hidden>` — a **blank area** between opening the panel
and the response arriving.

After: a `data-sk` marker plus three `.sk-line` shimmer bars, visible.

Invariant: writing real content must `removeAttribute('data-sk')`, otherwise "still loading" stays
true forever.

---

## 4. Lyrics clear up on scroll

| Item | Value |
|---|---|
| Trigger | `touchstart` adds `.lyr-focus` immediately |
| Effect | `filter:none !important` (overrides every `[data-lbd]`) |
| Restore | **900 ms** after `touchend` |
| Auto-follow restore | 1000 ms (deliberately offset from 900 ms) |

Why the delay: removing it immediately means the line the user just scrolled to goes blurry the
moment they lift their finger — exactly what they were trying to avoid.

---

## 5. Settings accordion preview

Covers five items: glass strength / animation speed / list density / lyric font size / lyric offset.

| Constraint | Consequence of violating it |
|---|---|
| Only one open at a time | Five previews would hang off the settings page and jump the scroll position |
| Preview elements carry **no** `data-set` | The settings binding would treat them as real controls; editing the preview would change the setting |
| The preview always reads `S()` | Keeping its own copy drifts -> "the preview looks like this, reality does not" |
| `pointerdown` + capture phase | `click` waits for release; bubbling gets blocked by `stopPropagation` |

---

## 6. Tooling itself: the template lexer bug in strip-comments

### Symptom

After the "show replies" button was added to the comment area, `undeclared-calls` reported:

```
app.js contains renderNPOpt(...) again — its real name is renderOptSheet (see :3716)
```

That code is about 500 lines away from the reported position and **was not touched this round**.

### Root cause

`scripts/strip-comments.js` handled template strings with a `depth` counter only:

```js
if (ch === '$' && next === '{') depth++;
else if (ch === '}' && depth > 0) depth--;
else if (ch === '`' && depth === 0) break;   // <-- wrong here
```

With a template **nested inside a template**, the inner closing backtick occurs at `depth > 0`
(correctly not treated as an end), but if the inner template contains fewer literal `}` than the
`${` it opened, `depth` reaches zero early — so the **inner closing backtick is mistaken for the
outer end**, the string is truncated there, and every later comment is no longer stripped. This
fails **silently**.

### Quantified

| Metric | Before | After |
|---|---|---|
| Comment blocks left in the whole file | **372** | **0** |
| Strip ratio | 29% | 39% |
| `undeclared-calls` | red | green |

The strip ratio going up (29% -> 39%) shows that a large block of comments really was not being
stripped before — the bug had always been there, it just needed nested templates to trigger.

### Fix

Maintain a mode stack (`tpl` / `expr`); a backtick only closes the current level when the top of the
stack is `tpl`.

---

## Tests and mutation checks

**503 JS tests / 38 Rust unit tests**, all green (439 / 38 in 1.4.6).

**64** new tests (58 in `tests/release-1.5.0.test.js`, 8 more added to `tests/i18n-skip-sel.test.js`
and `tests/release-notes.test.js` while fixing the review, plus 2 real-browser geometry assertions in
`tests/accordion-collapse-height.test.js`), **41** of them mutation-checked
(9 in the first round + 3 for the accordion transition + 8 for Liquid Glass; the row-by-row
table lives in the CHANGELOG). By feature: 8 accordion "settings preview" tests + 6 accordion
"preview block" tests + 7 Liquid Glass tests, the rest covering comment threads/replies, the
detail skeleton, clear-on-scroll lyrics, the online equalizer and the lexer's nested templates.

> Fixed 2026-12-06: this used to say "26 new tests, 6 of them mutation-checked", an early draft
> number from the 1.5.0 wrap-up (20 -> 26 -> 41 in the end). Only the CHANGELOG was updated at
> the time, so the measurement records drifted -- and the zh/en copies drifted to *different*
> draft stages. They now agree.

The three most valuable rows from the first round of nine:

| Mutation | Expected | Actual |
|---|---|---|
| Probe result hard-coded to `done(true)` | red | **stayed green at first** -> red only after strengthening the assertion |
| Move the `crossOrigin` call to after `src` is set | red | 3 red |
| Delete `filter:none` from `.lyr-focus` | red | 3 red |

The first one was the most valuable finding this round: the original assertion only checked "is the
ACAO header read", while the mutant **still reads the header and simply does not use the result** —
so the test stayed green. A classic fake guard. It only catches the mutation after being
strengthened to "the argument to `done()` must come from that header".

---

## Third-round measurement: accordion leftover space + end-of-collapse stutter (2026-12-06)

The user reported the same spot for the third time: "after collapsing there is still a bit of blank space below,
and at the very end the content stutters before it finishes collapsing."

The first two rounds only changed JS timing (delayed clearing -> keep the structure -> `visibility:hidden`), and each
round "looked fixed". This round measured **real geometry frame by frame**, which showed both symptoms share one CSS root cause.

### Method

Real app (`node server.js` + headless Chromium 411x914 — the same Blink engine as Android WebView),
open then collapse, sampling `getComputedStyle` + `getBoundingClientRect` per frame together with
`grid-template-rows` / `visibility` / `acc-busy`.

> Why not WebKitGTK: on this machine WebKitGTK's `evaluate_javascript` callback does not return without a window,
> and the Android APK uses the system WebView (Blink), so Chromium is closer to reality.

### Measured (before the fix)

| Preview | Expanded height | Left after collapse | Gap to next row |
|---|---|---|---|
| Glass strength | 76px | **10px** | 10px |
| Animation speed | 74px | **6px** | 6px |
| List density | 169px | **2px** | 2px |
| Lyric size | 100px | **6px** | 6px |
| Lyric offset | 74px | **6px** | 6px |

Every leftover value equals the vertical padding of that `.acc-demo` exactly
(glass 6+4, lyrics 4+2, others 6, density 2).

Frame curve (glass strength, collapsing): `76 -> 66 -> 56 -> 47 -> 38 -> 25 -> 20 -> 16 -> 10`, then
**stuck at 10px for 22 frames (t=181ms -> t=570ms)**, and finally cut in one frame by `visibility:hidden`.
That is the "stutters then snaps back".

### Root cause

In `grid-template-rows:0fr`, the **minimum size of a `0fr` track is `auto` = `min-content`**.
`.acc-demo`'s padding belongs to the border box; `min-height:0` squeezes the content box and therefore
**cannot override the padding**, so the track's minimum height is held up by padding and 0fr never reaches 0.

### Fix and verification

```css
.acc-slot      { grid-template-rows: minmax(0,0fr); }
.acc-slot.open { grid-template-rows: minmax(0,1fr); }
```

Both ends must carry `minmax(0,...)`: `grid-template-rows` only interpolates when **both ends use the same track structure**.
Measured: `minmax(0,0fr)` against a bare `1fr` degrades into a discrete jump (0 -> 76 in one frame, i.e. no animation).

After the fix all five collapse to **0px** with gap 0, and the collapse curve is monotonic with
**zero mid-way plateaus**.

### Mutation check

Reverting the CSS to bare `0fr` / `1fr` turns **both** new tests red, reporting exactly
`[glassBlur] still occupies 10px after collapsing` and the other four — proving the guard is not a no-op.
