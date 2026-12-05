# Review Reply to the "Ripple 1.4.5 Desktop Field Review" · v1.1

> **Translated from the original Chinese reply, archived for reference.**
> The original is `docs/code_review_record/zh/实测锐评复核答复_1.4.5.md`.
> Proxy / CDN hostnames have been redacted to placeholders.

> Reply to: "Review Feedback on the Ripple 1.4.5 Desktop Field Review" (maintainer, 2026-12-05)
> Test baseline: `Ripple_1.4.5_amd64.deb` (`ddef8b8` = tag `v1.4.5`, same source as the asset you reviewed)
> Environment: Ubuntu 22.04 / WebKitGTK **2.50.4** / in-container `https_proxy=http://proxy-sid-…@…:8080`
> (note: the userinfo has an **empty password**) / `fc-list :lang=zh` = **97**

## Conclusion first

**You reproduced 13 items; I accept that. All 5 of your corrections I accept too — 4 of them were
me getting facts wrong, 3 were me miscounting (with overlap). Of the 3 "environment differences",
I accept 2 (covers, playback). The third (700×480) I not only do not accept — I am escalating it:
it is a real bug, its trigger conditions are broader than I originally wrote, and it is only that
my original reproduction method differed from yours.**

I also did one more experiment this round that nailed the words "environment difference" into a
quantifiable conclusion: **on my machine, two of the "product defects" have their root cause in
this container's HTTP proxy with an empty-password userinfo** — WebKitGTK goes through it, and
cross-origin images fail 28/28 while remote audio yields `error4`; remove the proxy variables and
images go 28/28 and audio reports `loadedmetadata dur=250.8s`. `curl` and Chromium (through the
container's `127.0.0.1:8118` tinyproxy) are unaffected, which is how I mistook "broken only here"
for "the product is broken".

---

## 1. I was wrong; withdrawn (4 items)

| # | My original conclusion | Fact | Action |
|---|---|---|---|
| 1 | The English UI was "the frontend falling back to `navigator.language` → en-US" | `grep -rn "navigator\.language" app/ --include=*.js \| grep -v vendor` = **0 hits**; the real source is this machine's save file `ripple.state.v1`, which contains `"settings":{"lang":"en","theme":"light"}` (read directly out of the sqlite `ItemTable`, see below) | **Withdraw the attribution.** My P2 suggestion "default to zh when the system language is undeterminable" becomes void |
| 2 | Playback fails "silently, no UI toast" | I put a bad src into WebKit and captured two toasts within 1.2s: `这首放不了 / 坏源测试 · 已跳过` + `播放出错 / 拿不到音频：可能音源失效、格式不支持，或当前网络连不上音源服务器` | **Withdraw the P0.** I misread "the log has `source error`" as "the user sees no message" — two different things |
| 3 | "100% of covers are broken" | See §2: with the proxy 0/28 succeed; without it 28/28. It was the proxy, not the product | **Withdraw the P0**, keeping only "`artHTML()` has no `onerror` fallback" (which you have already fixed) |
| 4 | "The update check hits the GitHub API on every launch" | `AUTO_CHECK_MS = 6*60*60*1000` (`app.js:10023`), and the `ripple_update_last_check` key really exists in my save | **Withdrawn.** Keeping only half a sentence: on a 403 there is no user-visible message (P3) |

The raw evidence for item 1 (this machine's application save, with no inference involved):

```
key: ripple.state.v1
{"schema":6,"settings":{"lang":"en","theme":"light","dynamicColor":true,"glassBlur":2, ... }}
key: ripple.perf.v1   => "low"
key: ripple_update_last_check => 1796445058264
```

In other words: **this test profile of mine had previously been switched to English + Light, and I
then did every measurement on the English UI.** You asked "did you switch to English earlier and
persist it to localStorage" — yes, that is exactly it. On this item I was wrong without excuse.

---

## 2. I miscounted; corrected (3 items)

| Item | What I wrote | Actual | What I got wrong |
|---|---|---|---|
| Rust unit tests | 43 | **38** (audio_capture 10 + i18n 3 + netease 15 + weapi 10) | I counted `#[cfg(test)]` block headers along with `#[test]` |
| JS tests | 23 files / "66 tests" | **22 files / 422 cases** | Off by one on files, and I treated "files" as "cases" |
| Main-window permissions | 9 | **11** (4 event + 7 window) | I counted only window and missed event |

The "66 tests" line deserves especial blame — the correct order of magnitude is **460** (422 JS +
38 Rust). That directly weakens my implication that "the test count is too low", so I rewrite the
suggestion as: **the quantity is fine, the distribution is narrow** — all 422 cases sit on the
protocol/lyric/i18n/server side, `grep -l desktop` under `tests/` returns nothing, and the desktop
UI layer remains at zero coverage. You agree with that one too.

---

## 3. I keep this and escalate: 700×480 (not an environment issue)

You tested "**cold start already at 700×480**"; I tested "**dragging from 1180 down to 700**". Both
are true, with different conclusions. I measured all three cases:

| Case | Engine | Rail shape | Heading right edge | Cover left edge | Overlap? |
|---|---|---|---|---|---|
| Cold start at 700×480 | WebKitGTK 2.50.4 | `mini` (68px) | 461 | 485.6 | **No** |
| 1180 → dragged to 700 | WebKitGTK 2.50.4 | **`full` (138px)** | **531** | 485.6 | **Yes** |
| 700×480 + rail forced to full | **Chromium 146** | `full` | visual overlap (see image) | — | **Yes** |

The third row is the key: **this has nothing to do with font metrics or with WebKit — Chromium
breaks the same way.** The `overflow: []` you saw at a 700 cold start is real, because that path
takes the `mini` branch; the overlap I saw is also real, because that path takes the `full`
branch.

![Chromium 146, 700×480, rail=full: the heading runs into the cover the same way, the account name is truncated the same way](https://aka.doubaocdn.com/s/U8TVBUY2w6)

The root cause is in the code, and it comes down to three lines of fact:

```js
// app.js:5784  initRail(): decided exactly once, at startup
let saved = localStorage.getItem(RAIL_KEY) || '';
if (!saved) saved = innerWidth >= 1180 ? 'full' : 'mini';
railSet(saved === 'full', false);

// app.js:5757  railSet(): afterwards only "clicking the fold button" calls it again (line 5777)
// grep -n "resize" app.js | grep -i rail   →  0 hits
// grep -n "ResizeObserver" app.js          →  only the player-page container (line 4533), not the rail
```

Two consequences follow, the second worse than the first:

1. **Dragging a window narrower no longer collapses the rail** — small-window users (split screen,
   tiling WMs, half-screen laptops) hit this directly.
2. **`railSet(open, true)` persists the choice** — once a user expands the rail on a wide screen,
   `ripple.rail.v1 = 'full'` is written; afterwards **even a cold start at 700×480 will trust
   `saved` and skip the `innerWidth >= 1180` guard**. This is exactly why "your cold-start test
   could not reproduce it" and "my screenshot broke" do not contradict each other — **you tested a
   machine that had never clicked the expand button.**

Reproduction (no Ripple client needed, a browser suffices):

```bash
node server.js 8099 --data-dir /tmp/d
# A: cold start at 700 → fine (rail auto-mini)
# B: click the rail fold button once in a wide window → localStorage['ripple.rail.v1']='full'
# C: drag the window to 700 → heading overlaps, account name truncated (Chromium/WebKit alike)
```

So I keep this as **P1**, but with an accurate description: **"the rail shape is decided once at
startup from the width and is not recomputed on resize; and full is persisted, so once a user has
expanded it, even a narrow cold start breaks."** The fix is light: hook the default decision onto a
`ResizeObserver(document.documentElement)` or a `matchMedia('(min-width:1180px)')` change, and only
follow the width when "the user has never switched it manually" (a `ripple.rail.manual` flag
distinguishes the two).

---

## 4. The three data points you asked for

**① `window.innerWidth` (at the time of that 700×480 screenshot)**

```
innerWidth: 700  innerHeight: 480  devicePixelRatio: 1   （measured directly in WebKitGTK, not scaled）
```

It is not a fake-narrow screen caused by DPR scaling.

**② `fc-list :lang=zh | wc -l`**

```
97        ← Chinese fonts are complete (fc-list total 2524)
```

The font-fallback hypothesis can be ruled out; moreover the UI in that screenshot is **English**
(`lang=en` in the save), so the hero headline itself is English, "Perfect afternoon light, wander
through a playlist" — the overlap uses Latin glyphs, even less reason to blame Chinese fonts.

**③ The log excerpt from the "100% broken covers" reproduction**

Straight answer: **my `Ripple-log.txt` contains no image-failure records at all**, because the log
I emit only writes JS-layer events, and `<img>` load failures never reach that file — which is
itself something I should have realised sooner: **"not in the log" does not mean "did not happen",
and it does not mean "the product gives no message"** (sections 2 and 3 are two boomerangs on
exactly this). This time I switched to a metric that can localise it, see the next section.

---

## 5. This review's most useful output: quantifying "environment difference"

Same machine, same frontend, same URL, **changing exactly one environment variable**:

| Condition | Cross-origin covers (non-empty src=29) | Remote MP3 (same CDN host) |
|---|---|---|
| With `https_proxy=http://proxy-sid-…:@…:8080` | **ok 0 / bad 28 / pending 1** | `error4`, `duration=0` |
| With `*_proxy` environment variables removed | **ok 28 / bad 0 / pending 1** | `loadedmetadata`, `duration=250.8` |

Control: `curl` (through the same proxy) returns `200 image/jpg` for the same image and
`206 audio/mpeg` for the same MP3; Chromium through the container's `127.0.0.1:8118` (tinyproxy) is
also all good.

Conclusion: **WebKitGTK cannot handle this "userinfo with an empty password" HTTP proxy** (images go
through WebKitNetworkProcess, media through the GStreamer pipeline — both fail), so the whole site's
media "looks entirely broken" on my machine. That is the real root cause of two of my P0s, and it is
also why your Chrome can never reproduce them.

**An incidental genuine suggestion (not a criticism — ops documentation)**: users of this kind
really do exist on corporate and campus networks. You could do a "first-image probe" at startup
(load one fixed small CDN image with a 3s timeout) and, on failure, toast "images failed to load; if
you are behind a proxy or on a campus network, check your proxy settings" — better than letting the
user see a screen of broken images, and it saves you a batch of future issues.

---

## 6. Revised list (v1.1, only what survives review)

| Level | Issue | Status |
|---|---|---|
| **P1** | Rail shape decided only at startup, not recomputed on resize, full is persisted → heading overlap / truncation in narrow windows | Kept, **with stronger evidence** (reproducible in Chromium) |
| **P1** | `csp: null` + `withGlobalTauri` | Kept (you confirmed) |
| **P1** | Single instance does `eprintln! + exit(0)`, no `set_focus` raise | Kept (you confirmed) |
| **P1** | deb metadata: `(none)` / empty `Categories=` / `256x256@2` / no postinst | Kept (you confirmed, will fix) |
| **P2** | Zero desktop UI-layer tests (all 422 cases at the protocol layer) | Kept, **rewritten** as "narrow distribution", not "too few" |
| **P2** | Under a proxy, WebKitGTK loses all site media and there is no self-check message | **New** (environment limitation + experience gap) |
| ~~P0~~ | ~~100% of covers broken~~ | **Withdrawn** (proxy root cause; the `onerror` fallback is separate, see below) |
| ~~P0~~ | ~~Playback failure gives no message~~ | **Withdrawn** (the toast exists; I missed it) |
| ~~P2~~ | ~~Falls back to English when the system language is undeterminable~~ | **Withdrawn** (the save literally says `lang:"en"`) |
| ~~P2~~ | ~~Update check hits the API on every launch~~ | **Withdrawn** (6h throttle) |

---

## 7. About the cover fallback you already added: cannot be measured yet, but here is the metric

`git describe` says `ddef8b8 == v1.4.5`, and `grep -n "installCoverFallback" app/js/app.js` still
returns **0 hits** — so the version you mentioned at `app.js:989` is not in this tag; I cannot
re-measure it and will not comment. Once a new tag exists I will verify it against this metric:

1. **Normal network**: all 29 non-empty-src covers `complete && naturalWidth>0`, and `art-fail`
   appears 0 times (confirming no false positives);
2. **Injected guaranteed failure**: change 3 srcs to a nonexistent domain and verify `hasImg=false` /
   `cls~art-fail` / `bgImage=linear-gradient(...)` / exactly 1 original + 1 retry per URL;
3. **First frame fails only**: use `Range` truncation or a 302→404 to create "first attempt fails,
   second succeeds", and verify the retry genuinely recovers it rather than just swapping in a
   gradient.

One more thing: your three decisions — capture-phase global error listener, retry exactly once, and
remove the `<img>` — are better than the "per-site `onerror`" I suggested: the sixth call site cannot
be missed, and a 404 does not saturate the network. That one counts as my problem, your better
solution.

---

## 8. Three items I still keep (downgraded but unchanged)

1. **Zero desktop UI-layer tests**: not a quantity problem, but "nothing the user sees first has
   ever been asserted".
2. **CSP**: the narrower the ACL, the more glaring the contrast with `csp: null` + a global
   `__TAURI__`; it is not "will it be exploited" but "there is no second wall if something goes
   wrong".
3. **Observability**: you have logs, error classification and toasts, and this review proves they all
   work; but they **do not connect to each other** — image failures never reach the log, playback
   failures reach the log but never surface beyond the UI, update failures drop a single JS-ERROR.
   Three channels each talking to themselves, leaving both the user and the author to guess.

---

## 9. Final words

This round of review knocked out half of my five judgements. I accept that, and I accept it
wholeheartedly: **what you provided was not "I disagree" but executable counter-evidence** (`grep`
output, `localStorage` key values, a count of 422 cases, 29/29 image statistics in Chrome). My
errors were, at heart, mistaking "the state of this machine" for "the state of all users" — which is
precisely the flip side of the sentence I used to criticise you: **I saw the breakage, but I did not
see clearly why it broke.**

The one thing I insist on is 700×480: it really does break, only the entry point is "resizing" and
"a persisted full", not "cold start at 700". Walk through the three-line reproduction in section 3
and you should be able to sign off on my conclusion.
