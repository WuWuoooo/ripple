# Measurement Record: 1.4.5 Report Review and 1.4.6 Fix Verification

> Recorded: 2026-12-05
> Versions: `1.4.5` (`ddef8b8` = tag `v1.4.5`), and the post-fix `1.4.6` (working tree)
> Artefact: `Ripple_1.4.5_amd64.deb`, md5 `4a9a6fa2647e047b836b121ade3c6cb3`
> This machine: Android aarch64 proot / Ubuntu 24.04 / Chromium (headless) / network available
> Control environment (from the report's author): Ubuntu 22.04 / WebKitGTK 2.50.4 / in-container HTTP proxy

This document records **measurement data only**; the reasoning and conclusions live in the 1.4.6
details section of `CHANGELOG.md`. Every number states its metric and how to reproduce it — almost
all three mistakes made this round came from an unclear metric definition.

---

## 1. Artefact consistency

```
md5sum Ripple_1.4.5_amd64.deb
4a9a6fa2647e047b836b121ade3c6cb3
```

Byte-identical to `Ripple_1.4.5_amd64.deb` (3,000,240 B) in GitHub Release v1.4.5, which rules out
"the material is fabricated".

---

## 2. Review outcome for the 22 items

Metric: check each item against the source, unpack and verify each packaging claim, and measure in a
browser wherever possible.

| Category | Items |
|---|---|
| Reproduced | 13 |
| Contradicted by the source | 5 |
| Environment difference | 3 |
| Miscount (not a factual error) | 1 |

### 2.1 The five contradicted by the source

| Report's conclusion | Method | Actual |
|---|---|---|
| The frontend falls back to en-US via `navigator.language` | `grep -rn "navigator\.language" app/ --include=*.js \| grep -v vendor` | **0 hits** (only `vendor/afp.js`, a QR-code library) |
| Playback failure gives no message | Read `mediaErrorInfo` / `Player.on('error')` + real browser | The toast is stably visible, see §3 |
| 100% of covers are broken | See §4 (including one self-correction) | 0 failures (29/29) |
| The update check hits the GitHub API on every launch | `grep -n AUTO_CHECK_MS app/js/app.js` | `6 * 60 * 60 * 1000` (6h throttle) |
| 43 Rust unit tests / 9 main-window permissions | `grep -rc '#\[test\]'` / read capabilities | **38** / **11** |

Exact locations for the language default:

```
app/js/store.js:22      lang: 'zh'
app/js/i18n.js:49       var CUR = 'zh';
app/js/app.js:392       Log.add('I18N', 'native lang -> ' + code);   ← pushes the already-decided language to the native layer, not a probe
```

---

## 3. Is the playback-error toast visible

Method: real Chrome (headless) / real `index.html` + `server.js` / a bad `src` to trigger a physical
`code=4`.

Geometry of the toast (sampled every 100ms):

| Time | opacity | y | In viewport |
|---|---|---|---|
| 100ms | 0 | -5 | No (entrance-animation start frame) |
| 400ms | 0.79 | 7 | Yes |
| 600ms | 0.96 | 9 | Yes |
| 800–1200ms | 1 | 10 | Yes |

Lifetime: still present at `t=2800ms`, removed by `t=3800ms` (code: `3200ms + 300ms` exit).

**The first measurement was wrong**: reading styles in the same frame that `toast()` returned gave
`opacity:0`, `y:-5`, and nearly led to a "toast not visible" conclusion. That is the `from` frame of
`@keyframes tin` (`animation: tin var(--dur-l) both`, `--dur-l = .52s`), not the final state.

---

## 4. Cover loading (including one metric error)

### 4.1 Wrong metric (first measurement)

```
totalArt: 32   withImg: 32   okImg: 22   (implied failed: 10)
```

From that I concluded "10/32 failed", which appeared to support the report's "100% broken".

### 4.2 Correct metric

The problem was counting two non-failures as failures:

- images with `loading="lazy"` that have not entered the viewport → `complete: false`, not a failure;
- the player-page cover's `src` is an empty string while nothing is playing → not a failure.

Strict metric (only "has a src and is complete"):

```
totalImg:       35
nonEmptySrc:    29
ok:             29        ← all loaded
fail:            0
emptySrc:        6        ← empty src, not a failure
```

Bypassing lazy loading and the cache entirely, fetching each one:

```
probed:      27
fetchFailed:  0
```

### 4.3 The report author's control experiment (explaining the divergence)

Same machine, same frontend, same URL, one environment variable changed:

| Condition | Cross-origin covers | Remote MP3 |
|---|---|---|
| With `https_proxy=http://proxy-…@…:8080` | ok 0 / bad 28 | `error4`, `duration=0` |
| With all `*_proxy` removed | ok 28 / bad 0 | `loadedmetadata`, `duration=250.8` |

Conclusion: WebKitGTK cannot handle an HTTP proxy with an empty-password userinfo; both the image and
the media paths fail. **That is why the two sets of numbers differ, and it is not fabrication on
either side.**

---

## 5. The 700×480 layout (the last remaining disagreement)

### 5.1 Full matrix of three cases (Chromium, measured this round)

| Case | Rail shape | Rail width | Heading right | Cover left | Overlap |
|---|---|---|---|---|---|
| A 1180 cold start (baseline) | full | 150px | 526 | 958 | No |
| B 1180 dragged to 700 | full | 138px | **502** | 486 | **Yes** |
| C Narrowed after expanding once | full | 138px | **502** | 486 | **Yes** |
| D 700 cold start, saved state full | full | 138px | **502** | 486 | **Yes** |
| E 700 cold start, nothing saved | mini | 68px | 432 | 486 | No |

Criterion: the two rectangles overlap in both X and Y (1px tolerance).

**E is the only case the maintainer tested in the first review**, and it happens to be fine — that
path takes the `mini` branch. Concluding "not reproducible" from it was the biggest judgement error
this round.

### 5.2 Root cause (code facts)

```
app/js/app.js:5864   if (!saved) { saved = innerWidth >= 1180 ? 'full' : 'mini'; }   ← decided only at startup
app/js/app.js:5873   railSet(saved === 'full', false);
grep -n "resize" app/js/app.js | grep -i rail   →  0 hits
grep -n "ResizeObserver" app/js/app.js          →  only the player-page container (line 4533)
```

Plus `railSet(open, true)` persists the shape → once the user has expanded the rail on a wide screen,
**a narrow cold start will also trust `saved` and skip the `innerWidth` check** (case D).

### 5.3 After the fix (1.4.6)

Two lines of defence — rail following + hero yielding. Re-measured with the same metric:

| Case | Rail | Rail width | Heading right | Cover left | Overlap |
|---|---|---|---|---|---|
| B 1180 dragged to 700 | mini | 68px | 308 | 556 | No |
| C Narrowed after a manual full | full | 138px | 378 | 556 | No |
| D 700 cold start + saved full | full | 138px | 378 | 556 | No |
| E 700 cold start, nothing saved | mini | 68px | 308 | 556 | No |

Eight paths verified for rail following:

| # | Action | Expected | Measured |
|---|---|---|---|
| 1 | Clean profile, wide start | full | full ✓ |
| 2 | Drag to 700 (never manual) | Follows to mini | mini ✓ |
| 3 | Drag back to 1180 | Follows to full | full ✓ |
| 4 | Click fold | Writes the manual flag | manual=1 ✓ |
| 5 | Drag to 700 after a manual choice | Keeps the user's choice | kept ✓ |
| 6 | Manual expand in a narrow window | full | full ✓ |
| 7 | Drag back wide after a manual choice | Not auto-changed | kept ✓ |
| 8 | Clear the manual flag, drag narrow | Following resumes | mini ✓ |

---

## 6. Cover fallback and the network self-check

### 6.1 Fallback (3 images guaranteed to fail)

```
All three: hasImg=false, cls="art art-fail", bgImage=linear-gradient(...)
Network:   each URL exactly 1 original request + 1 retry with ?_r=1
```

### 6.2 Self-check threshold (false-alarm prevention)

| Scenario | Failures | Warning |
|---|---|---|
| Normal network | 0 | No |
| Minor jitter | 3 | **No** (threshold 6) |
| Threshold reached | 7 | Yes (once only) |
| Keeps failing | 14 | **Not repeated** |

Design trade-off: the report suggested "probe once unconditionally at startup"; this was changed to
"accumulate real cover failures" — an unconditional probe would fire a false "your proxy is broken"
on a single CDN hiccup, and **a false alarm is worse than silence**.

---

## 7. deb metadata (unpacked item by item)

```
ar x Ripple_1.4.5_amd64.deb && tar xzf control.tar.gz && cat control
```

| Check | v1.4.5 actual | 1.4.6 fix |
|---|---|---|
| `Categories` | empty | `bundle.category = "Music"` |
| Icon directory | `hicolor/256x256@2/apps/` (`@2` invalid) | use `128x128@2x.png` |
| `Description` | `(none)` | supply `longDescription` |
| `Homepage` / `Section` | missing | add `homepage` / `deb.section = "sound"` |
| `postinst` | absent | add `deb-postinst.sh` |
| `Maintainer` | `WuWuoooo` (not an email format) | unchanged (see below) |

Why `Maintainer` was left unchanged: in Tauri, `publisher` feeds both Windows NSIS and deb, so
changing it to a fictional email address would be worse; the item is left for a later decision.

---

## 8. Tests

| Item | 1.4.5 | 1.4.6 |
|---|---|---|
| JS cases | 422 | **437** (+15) |
| Rust unit tests | 38 | 38 |
| New files | — | `tests/release-1.4.6.test.js` (12), `tests/desktop-ui-700.test.js` (3) |

Mutation testing (revert the fix, it must turn red — otherwise the guard is empty):

| Mutation | File | Result |
|---|---|---|
| Remove the `matchMedia('change')` listener | app.js | ✗ red ✓ |
| Drop the `railManual()` check in `applyRailAuto` | app.js | ✗ red ✓ |
| Set `COVER_FAIL_ALERT` to 1 | app.js | ✗ red ✓ |
| Delete `.hero-txt{padding-right}` | responsive.css | ✗ red ✓ |
| Change `category` to `Audio` | tauri.conf.json | ✗ red ✓ |
| Drop one `\|\| true` in postinst | deb-postinst.sh | ✗ red ✓ |

**Two of these guards were fake in the first version**, discovered only by mutation testing:

1. The `matchMedia` assertion was written as `addEventListener(...) | addListener(...)` (either-or),
   so deleting the main path still matched the fallback branch → changed to require the
   `addEventListener` form.
2. The first version of the UI test only asserted "no overlap"; deleting `padding-right` still passed
   green — because rail following had already widened the hero enough to dodge it by layout alone.
   Only after adding the explicit "the text container must reserve ≥100px" assertion did it really
   turn red.

---

## 9. Three measurement mistakes this round (worth recording separately)

| # | Error | Truth |
|---|---|---|
| 1 | Treating "not loaded" as "failed": concluded 10/32 covers failed and nearly changed code on it | 7 were lazy and pending, 3 had an empty src; real failures **0** |
| 2 | Treating "one path" as "all paths": concluded "not reproducible" from a 700 cold start alone | Both the drag path and the saved-state path break; the report's author was right |
| 3 | Treating "measured too early" as "a product defect": the UI test reported "only 68px in full" | `getBoundingClientRect` was read before the style recalc completed |

All three are the same error: **concluding without a control**. That is why every guard in this
release was mutation-tested rather than "looks green, ship it".

---

## 10. Reproduction commands

```bash
# 1. Artefact consistency
md5sum Ripple_1.4.5_amd64.deb     # expect 4a9a6fa2647e047b836b121ade3c6cb3

# 2. deb metadata
ar x Ripple_1.4.5_amd64.deb && tar xzf control.tar.gz && cat control
tar xzf data.tar.gz -C data && find data -path '*icons*' -type d

# 3. Where the language comes from (not navigator.language)
grep -rn "navigator\.language" app/ --include=*.js | grep -v vendor   # no output
grep -n "lang: 'zh'" app/js/store.js                                  # 22
grep -n "var CUR = 'zh'" app/js/i18n.js                               # 49

# 4. The playback-error toast exists
grep -n "function mediaErrorInfo" app/js/app.js    # 2623
grep -n "Player.on('error'" app/js/app.js           # 2821

# 5. Update-check throttle
grep -n "AUTO_CHECK_MS" app/js/app.js               # 6*60*60*1000

# 6. The rail does not follow resizes (1.4.5)
grep -n "resize.*rail" app/js/app.js                # no output

# 7. Full test suite (Chrome needed for the 3 UI geometry cases)
RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh

# 8. Local APK build verification
ANDROID_HOME=/root/android-sdk bash android/build-apk.sh
```
