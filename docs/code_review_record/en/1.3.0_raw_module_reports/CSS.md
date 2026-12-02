# CSS / Layout Review Results (Ripple 1.3.0)

- **Review target**: `/sdcard/DSHBox/ripple` (git HEAD `4ef66f3`, version 1.3.0)
- **Review scope**: `app/css/base.css` (1629), `components.css` (210), `layouts.css` (289), `responsive.css` (687), the `app/index.html` (841) structure, `app/manifest.webmanifest`; cross-checked against the class toggles / inline-style writes in `app/js/app.js`, the window sizes in `desktop/src-tauri/tauri.conf.json`, and the edge-to-edge / insets injection in `android/.../MainActivity.java`
- **Review method**: read all four CSS files line by line; a `node` script computing the bidirectional difference for "variable definitions/uses" and for "CSS class names/HTML+JS class names"; measured `getComputedStyle` / `getBoundingClientRect` in 18 viewports with local headless Chrome (`/opt/chrome/chrome-linux64/chrome --headless=new` + CDP): 390×844 / 360×780 / 359×700 / 844×390 / 700×480 / 1024×556 / 1024×600 / 1024×768 / 1180×760 / 1280×800 / 1366×728 / 1400×760 / 1500×860 / 1600×866 / 1600×900 / 1920×1040 / 1920×1080 / 2560×1440; contrast measured on both themes with a script that composites alpha layer by layer and only then applies WCAG; the breakpoint boundary scanned at 1px granularity from 1840×1000 to 1851×1000. Every item marked "measured" in this report is reproducible; items marked "unconfirmed" are static inference.
- **Conclusion**: **no blocker**. The three layout fixes 1.3.0 claims (the third lyric line's `justify-content:center`, the centered `.rail-brand` in the collapsed state, and `min-height:0` on the now-playing page) **are really in place** per the team lead's and this round's independent re-check. But **2 high, 5 medium, 8 low and 2 info** items were found, and the two same-root problems deserve the first pass: **the desktop layout only exists in windows with ar ≤ 1.84** — maximizing on a 16:9 screen falls into the 1.84–1.85 gap or gets eaten by the "phone landscape" criterion (CSS-01 + CSS-03, which together mean the desktop layout that is the headline of this release fails at the most common window size); and `--accent-ink` looks only at lightness, not hue (CSS-02: the light theme already falls short of AA in its default state).

## Summary

| Severity | Items |
|---|---|
| blocker | 0 |
| high | 2 |
| medium | 5 |
| low | 8 |
| info | 2 |
| **Total** | **17** |

**If only 5 items are fixed:**

1. **CSS-01 [high]** Breakpoint gap 1.84 ≤ ar < 1.85 — 1920×1040 (a 1080p screen maximized minus the taskbar, exactly the default outcome for a Tauri window with `decorations:false`) drops the whole screen back to the phone layout; together with CSS-03, 1366×728 (a 768p laptop maximized) also loses the desktop layout
2. **CSS-02 [high]** `--accent-ink` looks only at lightness, not hue: 2.20:1 for the light theme's static fallback, and under dynamic color 40%–48% of hue combinations are below AA
3. **CSS-03 [medium]** When the desktop window is shorter than 560px, `max-height:560px` (intended for phone landscape) wraps the desktop in the phone-landscape layout
4. **CSS-04 [medium]** The four library tabs behind `.segline` **have not a single rule across the four CSS files** (unchanged since 1.0.0), so the selected state `.on` has no visual difference at all
5. **CSS-05 [medium]** Collapsing the sidebar: the content gives way in a single instant while the nav width animates over 0.5s — for half a second the content dives under the sidebar

## Findings

### CSS-01 [high] Breakpoint gap: between `max-aspect-ratio:184/100` and `min-aspect-ratio:185/100` is no man's land, and a maximized desktop 16:9 window drops whole-screen back to the phone layout (measured)

- Location: `app/css/responsive.css:44`, `:58`, `:66`, `:108`, `:200`, `:224`, `:233`, `:288` (every wide-screen tier uses `max-aspect-ratio: 184/100`); `app/css/responsive.css:407` (phone landscape uses `min-aspect-ratio: 185/100`); between the two adjacent tiers, ar ∈ [1.84, 1.85) **matches neither block**
- Cause: the wide-screen tier uses "≤ 1.84" and phone landscape uses "≥ 1.85", so the 0.01-wide window in between is neither wide-screen nor phone landscape and falls through to the base styles (phone single column + bottom capsule).
- Reproducible (measured, reading `getComputedStyle` after CDP sets the viewport):

  | Viewport | ar | `#rail` display | `#tabbar` display | `--pad-x` | `--content-max` | `--grid-cols` | Content column |
  |---|---|---|---|---|---|---|---|
  | 1840×1000 | 1.8400 | flex | none | 34px | 1360px | 5 | 1360 |
  | 1841×1000 | 1.8410 | **none** | **flex** | **22px** | **660px** | 3 | 660 |
  | 1920×1040 (1920×1080 minus a 40px taskbar) | 1.8462 | **none** | **flex** | **22px** | **660px** | 3 | **660**, `page.padding-left = 630px` |
  | 1600×860 | 1.8605 | none | flex | 14px | 100% | 2 | 1572 |
  | 1920×1080 | 1.7778 | flex | none | 34px | 1360px | 5 | 1360 |

  So in a 1920-wide window the content is squeezed into a 660px strip in the middle, 630px of emptiness on each side, and the phone capsule navigation even pops up at the bottom (screenshot below). **This is not a theoretical corner**: when a Tauri window with `decorations:false` is maximized on 1080p, the work area is exactly 1920×1040 (screen height minus a 40px taskbar) → ar 1.8462, **dead centre of this gap**.
- Impact: the entire 1.3.0 headline layout — "wide-screen information-architecture convergence" and "collapsible left nav rail" — **fails completely** at that window size, with no hint whatsoever: what the user sees is "the desktop suddenly turned into the mobile version". A fuller comparison (three common desktop window sizes, all measured):

  | Scenario | Viewport | ar | Result |
  |---|---|---|---|
  | 1080p full screen (no taskbar) | 1920×1080 | 1.778 | Desktop layout ✓ |
  | 1080p maximized (minus the 40px taskbar, the Tauri default case) | 1920×1040 | 1.846 | **Breakpoint gap → phone layout ✗** |
  | 768p laptop maximized (1366×768 minus the 40px taskbar) | 1366×728 | 1.876 | **Phone-landscape tier → phone layout ✗** |
  | 1440p maximized (2560×1440 minus 40px) | 2560×1400 | 1.829 | Desktop layout ✓ |

  In other words, "the desktop layout only exists in windows with ar ≤ 1.84", and a 16:9 screen loses it the moment it is maximized — two branches of the same root cause as CSS-03 (one falls into the gap, the other is eaten by the phone-landscape criterion), so they must be fixed together.
- Recommendation: give both tiers the same number, moving the wide-screen side to `185/100` (the phone-landscape block sits at the end of the file and wins at equal specificity, which exactly catches the boundary):

```css
/* responsive.css：把 5 处 max-aspect-ratio: 184/100 全部改成 185/100 */
@media (min-width:700px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:1180px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:1500px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:700px) and (max-width:1179px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:700px) and (max-aspect-ratio: 185/100){ /* 播放页两栏 */ }
/* 同时把 responsive.css:407 的 185/100 去掉，改为只判高度更稳妥：
   @media (orientation:landscape) and (min-aspect-ratio: 186/100) */
```

  A more robust approach is to add an upper width bound to "phone landscape" (`max-width:1180px`) so that any aspect ratio above 1180 keeps the desktop layout — however flat a desktop window gets, it must never degrade into phone landscape (see CSS-03).

  Note: changing 184 to 185 alone is **not enough**, because both criteria then hold at 185/100 and only "the later block wins at equal specificity" lets phone landscape win — a fragile dependency in a responsive sheet. The recommended rewrite is "wide-screen tier ≥ 700px and ar ≤ 185/100 **and no min-width bound**" + "phone-landscape tier ar ≥ 186/100 and max-width:1180px", leaving a 0.01 overlap that the width bound separates, so the logic no longer depends on source order.

### CSS-02 [high] `--accent-ink` picks the text color from a lightness threshold alone, ignoring hue: 2.20:1 for the light theme's static fallback, and under dynamic color nearly half of the primary buttons / segmented labels fall below WCAG AA (measured)

- Location: `app/css/base.css:79` (`--accent:#b3a2ff`), `:87` (`--accent-ink:#17102b`), `:173` (the light block's `--accent-ink:#fff`); `app/js/app.js:453` (`root.setProperty('--accent-ink', l > 62 ? '#120a24' : '#ffffff')`), `app/js/app.js:476` (`theme === 'dark' ? '#120a24' : '#fff'`); consumers `base.css:1170` (`.btn.solid`), `base.css:410` (`.dock .play`), `base.css:712` (`.np-ctl .main`), `layouts.css:255` (`.rail-nav a.on`), `components.css:180` (`.cmt-go`)
- Cause: `applyPaletteFrom()` clamps the accent lightness to 56–72 (dark) / 34–50 (light), and the text color is a two-way choice on `l > 62`. **Lightness is not sufficient for contrast** — at the same l=62 purple reaches 8.7:1 while yellow only reaches 1.24:1. The light theme's static fallback is even more direct: `--accent-ink:#fff` against `--accent:#b3a2ff` measures 2.20:1, while the `#17102b` in `:root` already had 8.71:1 (the light block broke it).
- Reproducible (measured: write `--accent`/`--accent-ink`, then read `getComputedStyle` and compute the composited contrast):

  | Theme | Accent | Ink | Measured |
  |---|---|---|---|
  | dark | `#b3a2ff` (static) | `#120a24` | 8.71 PASS |
  | **light** | `#b3a2ff` (static fallback) | `#fff` | **2.20 FAIL** |
  | dark | `hsl(60,82%,62%)` | `#fff` | **1.24 FAIL** |
  | dark | `hsl(60,82%,63%)` | `#120a24` | 15.52 PASS (a cliff on both sides of the threshold) |
  | dark | `hsl(0,88%,56%)` | `#fff` | 4.06 FAIL |
  | **light** | `hsl(60,82%,50%)` | `#fff` | **1.31 FAIL** |
  | light | `hsl(45,82%,50%)` | `#fff` | 1.91 FAIL |
  | light | `hsl(258,88%,34%)` | `#fff` | 12.07 PASS |

  Exhaustive scan of `h ∈ 0..360 step15 / s ∈ 42..88 / l ∈ 56..72` (dark), 1080 combinations: **437 (40.5%)** below 4.5:1; of the 1080 light-theme combinations, **515 (47.7%)** below 4.5:1. The affected elements are `.btn.solid` (12–13px), `.cmt-go` (12px send button), `.rail-nav a.on` (13px current page) and `.dock .play`.
- Impact: put in an album cover that skews yellow / green / cyan (dynamic color is on by default, `store.js:18 dynamicColor:true`) and the primary-button text, the current sidebar item and the send button become "white text on a light fill" that is barely readable; the light theme is worse — it **fails in its default state** (before the JS runs, and as the fallback when there is no cover).
- Recommendation: two steps. ① Fix the static fallback on the CSS side (the light theme must not repaint ink white):

```css
/* base.css:173 浅色主题块：删掉这行，让 :root 的 #17102b(对 #b3a2ff 8.71:1) 生效 */
:root[data-theme="light"]{
  /* --accent-ink:#fff;  ← 删除 */
}
```

  ② On the JS side, pick the ink by actual contrast (keeping a 4.5:1 fallback):

```js
// app.js applyPaletteFrom() / paletteFor() 里替换 l > 62 的判定
function inkFor(h, s, l) {
  const toRgb = (hh, ss, ll) => { /* hsl→rgb，或直接用 color-mix + canvas 取色 */ };
  const lum = (c) => { /* WCAG 相对亮度 */ };
  const cr = (a, b) => { const x = lum(a), y = lum(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const accent = toRgb(h, s, l);
  const dark = [0x12, 0x0a, 0x24], light = [0xff, 0xff, 0xff];
  return cr(dark, accent) >= cr(light, accent) ? '#120a24' : '#ffffff';
}
root.setProperty('--accent-ink', inkFor(h, s, l));
```

  This `inkFor()` is "pick the higher-contrast of the two candidates" — measured, that wording pushes the failure rate from 40.5%/47.7% down to **1.4% (dark) / 2.8% (light)**, with a residual worst case of 4.38:1 (h=220/s=70/l=56 and h=10/s=70/l=50, both off by only 0.12). If the JS must stay untouched and only a single ink is allowed, then the lightness clamp **must be narrowed at the same time**: measured, raising the lower bound of `l` from 56 to **69** in the dark tier lets every hue pass with `#120a24` (4.59:1 minimum); white ink never passes no matter how it is tuned (across the whole 30–60 range there is always ≥1 hue below 4.5:1 with white). That is to say, the "single ink + the existing 56–72 clamp" path does not exist; the ink has to be computed from the hue.

### CSS-03 [medium] When the desktop window is shorter than 560px it gets the "phone landscape" layout: the rail disappears, the bottom capsule comes back, and `--pad-x` drops to 14px (measured)

- Location: `app/css/responsive.css:407` (inside `@media (orientation:landscape) and (min-aspect-ratio: 185/100)`: `--rail-w:0px` / `.tabbar{display:flex}`), `:459` (`@media (orientation:landscape) and (max-height:560px)` turns `.np-inner` into two columns and keeps only `--safe-t` for the safe area); `desktop/src-tauri/tauri.conf.json`'s `minHeight:480`
- Cause: the two "phone landscape" criteria look at the aspect ratio and at the absolute height respectively, and neither constrains "is this a phone". Drag the desktop window to 1280×540 (legal, minimum height 480) and both match at once.
- Reproducible (measured):

  | Viewport | ar | `#rail` | `#tabbar` | `--rail-w` | `--pad-x` | `.np-inner` |
  |---|---|---|---|---|---|---|
  | 1280×600 | 2.133 | flex | none | 138px | 34px | flex (single column) |
  | **1280×560** | 2.286 | **none** | **flex(54px)** | **0px** | **14px** | **grid, two columns** |
  | **1280×540** | 2.370 | **none** | **flex** | 0px | 14px | grid, two columns |
  | 1180×500 | 2.360 | none | flex | 0px | 14px | grid, two columns |

  (1280×800 is normal: rail flex, tabbar none)
- Impact: flatten the desktop window a little and the whole thing turns into phone-landscape form: the left nav disappears, a finger-sized capsule pops up at the bottom, the horizontal page padding drops from 34 to 14, and the now-playing page becomes two columns with a small cover. The user will think the layout broke.
- Recommendation: give both phone-landscape tiers an upper width bound so the desktop never joins:

```css
/* responsive.css:407 */
@media (orientation:landscape) and (min-aspect-ratio: 186/100) and (max-width: 900px){
  /* 原内容 */
}
/* responsive.css:459 */
@media (orientation:landscape) and (max-height:560px) and (max-width: 900px){
  /* 原内容 */
}
```

  If landscape tablets in the 700–900px band should keep the tablet layout, change the bound to `max-width: 900px` and relax the CSS-01 wide-screen criteria accordingly.

### CSS-04 [medium] The four library group tabs behind `.segline` have no styling at all: the `<b>` elements are a default 16px bold squeezed onto one line, and the selected `.on` state is exactly the same color as the unselected ones (measured + history check)

- Location: `app/index.html:279-281` (the `.segline` / `data-seg` structure); **zero hits** across the four CSS files (`grep -c segline app/css/*.css` is 0 for all; `git show 889c8d2/8f32bc2/e79c134/78b49cd/69ffb29/e3f1cd2:app/css/*.css` checked version by version, also 0; `git log -S'.segline'` has no record); compare `base.css:1161`'s `.segmini` (segmented control), which could have been reused
- Cause: since 1.0.0 the HTML has hard-coded `<div class="segline"><b class="on">歌曲</b><b>专辑</b>…`, but the stylesheets never contain a rule for `.segline` / `.on` / `[data-seg]`. 1.2.3 added `role="tablist"/"tab"`, `aria-selected` and roving tabindex (accessibility); the visual half of the layer never existed.
- Reproducible (measured at 1280×800 and 390×844): `#segline` computes to `display:block`, `height:25px`, all four `<b>` are `display:inline` at `font-size:16px` with no gap; the selected and unselected items have identical `color` (both `rgb(23,19,27)` under the light theme). In the screenshot `/tmp/shots/lib-only-1280.png` the four labels Songs / Albums / Artists / Downloads are visibly strung together as one run of text at the top.
- Impact: the group switcher at the top of the library page looks like a line of unspaced heading text, **it is impossible to tell which tier is the current group** or that it is tappable; the four tabs' hit areas sit flush against each other (32px wide, 0 spacing), so mis-taps are likely.
- Recommendation: add a set of pills in the same family as `.segmini` (leaving the existing DOM/ARIA untouched):

```css
/* base.css 追加 */
.segline{display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;
  padding:11px 0;margin:-9px 0 -7px}
.segline::-webkit-scrollbar{display:none}
.segline b{flex:none;height:26px;padding:0 12px;border-radius:14px;
  display:inline-flex;align-items:center;
  border:1px solid var(--line2);color:var(--text2);
  font-size:11.5px;font-weight:500;cursor:pointer;
  transition:.2s var(--ease)}
.segline b.on{background:var(--accent-soft);border-color:var(--accent);
  color:var(--accent);font-weight:600}
.segline b:active{transform:scale(.96)}
.segline b:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
```

### CSS-05 [medium] Collapsing/expanding the sidebar: the content gives way in an instant while the nav width animates over 0.5s — for half a second the content dives under the sidebar (measured frame by frame)

- Location: `app/css/layouts.css:210` (`.rail{transition:width var(--dur) var(--ease)}`) and `app/css/responsive.css:71` (`.app{padding-left:calc(var(--safe-l) + var(--rail-w))}` — no transition), `:134` (the `html[data-rail="mini"]{--rail-w:var(--rail-mini)}` variable switch), `:164-169` (the `.dock` padding also reads `--rail-w`)
- Cause: `--rail-w` is a custom-property switch (no interpolation), so the `padding-left` of `.app`/`.dock` immediately becomes the collapsed value, while `.rail`'s own `width` has a `transition`. The two are out of sync, and in opposite directions: the content yields first, the nav shrinks slowly.
- Reproducible (measured at 1280×800, sampling frame by frame after clicking `#railFold` to collapse):

  | t(ms) | `.app` padding-left | `#rail` actual width | `#rail` right edge | dock padding-left |
  |---|---|---|---|---|
  | 0 | 150px | 150px | 150 | 184px |
  | 49 | **68px** | **150px** | **150** | **102px** |
  | 168 | 68px | 102.1px | 102 | 102px |
  | 320 | 68px | 71.2px | 71 | 102px |
  | 570 | 68px | 68px | 68 | 102px |

  That is, between t=49~139ms the content starts at 68px while the rail is still 124~150px wide → body/topbar text sits under the sidebar (translucent glass) for up to **≈82px, about 0.4s**.
- Impact: every collapse/expand is one "text squeezing out from under the nav" beat, which reads as a reflow flicker; the 1.2.3 CHANGELOG claims "the nav getting wider or narrower and the content giving way are always the same layout pass", but in reality only the end state agrees, not the process.
- Recommendation: drive the yielding of `.app`/`.dock`/`.bottom-scrim` through the same transition (or, conversely, drop the width animation on `.rail`):

```css
/* responsive.css 宽屏档内 */
.app{transition:padding-left var(--dur) var(--ease)}
.dock{transition:padding-left var(--dur) var(--ease)}
.bottom-scrim{transition:left var(--dur) var(--ease)}
/* 更省事：把导航栏宽度过渡去掉，两边都瞬时切换 —— 一致性优先于平滑 */
.rail{transition:none}
```

### CSS-06 [medium] The wide-screen tier's `.np-inner{padding:8px …}` swallows `--safe-t`: on an Android tablet / unfolded foldable in landscape the top of the now-playing page sits under the status bar (measured)

- Location: `app/css/responsive.css:316` (`padding:8px var(--np-pad-x) 0`, inside the now-playing two-column tier `min-width:700px and max-aspect-ratio:184/100`); compare the phone tier `base.css:507` (`padding:var(--safe-t) 22px 0`) and phone landscape `responsive.css:479` (`padding:var(--safe-t) …`)
- Cause: the wide-screen tier writes the top padding as the constant 8px, justified by the comment "on desktop --safe-t is usually 0". But that tier also covers **Android tablets (1024×768, ar 1.33) and unfolded foldables (ar 1.1~1.3)**, where under edge-to-edge `--safe-t` is the real status-bar height (24~32 CSS px).
- Reproducible (measured: set `--safe-t` to 32px, open the now-playing page, read `.np-inner`'s `padding-top` and the `.np-top` position):

  | Viewport | Effective tier | `--safe-t` | `.np-inner` padding-top | `.np-top` from the top |
  |---|---|---|---|---|
  | 1024×768 | tablet two-column | 32px | **8px** | 8 (pressed under the status bar) |
  | 1180×800 | desktop two-column | 32px | **8px** | 8 |
  | 390×844 | phone single column | 32px | 32px | 32 (normal) |

- Impact: watching the now-playing page on a tablet in landscape, the "collapse" button at the top left and the "Now playing" title sit under the status bar / punch-hole, so they cannot be tapped or read; this is exactly the same class of problem 1.2.2 fixed for "the window title bar no longer covers the top of the page", and it is still there on the now-playing page.
- Recommendation:

```css
/* responsive.css:316 */
.np-inner{
  padding:calc(var(--safe-t) + 8px) var(--np-pad-x) 0;
}
```

  (On desktop `--safe-t` is 0, so nothing changes visually.)

### CSS-07 [low] `--dock-bg` is a dead token: overridden in both modes by higher-specificity rules, so both the dark and the light value never take effect (measured)

- Location: definitions `app/css/base.css:133` (dark `rgba(24,21,34,.66)`), `:172` (light `rgba(255,253,250,.78)`); the only consumer `app/css/layouts.css:52` (`.dock-inner{background:var(--dock-bg)}`); the rules that override it `base.css:379` (`html:not(.perf-low) .dock-inner{background:<三层渐变…var(--glass)>}`, specificity 0,2,1 > 0,1,0) and `responsive.css:645` (`html.perf-low .dock-inner{background:color-mix(...)}`)
- Cause: `.dock-inner` has lower specificity than `html:not(.perf-low) .dock-inner`, so regardless of load order the gradient always wins in normal mode; low-end mode is then taken over by the perf-low rule. Both `--dock-bg` values are dead data.
- Reproducible (measured at 390×844): normal mode `background-image` = `linear-gradient(128deg, rgba(255,255,255,0.196)…` and `background-color` = `rgba(0,0,0,0)`; under `html.perf-low`, `background-image:none` and `background-color:color(srgb 0.945 0.933 0.917 / 0.92)`. Neither is `rgba(255,253,250,.78)`.
- Impact: no visual bug; but a maintainer tuning `--dock-bg` will find that "changing it does nothing", which is what will trigger a misjudgement next round.
- Recommendation: pick one — delete `layouts.css:52` and both `--dock-bg` definitions; or make normal mode actually use it:

```css
/* 若想保留令牌：把 base.css:379 的多层渐变改成「渐变叠加 --dock-bg」 */
html:not(.perf-low) .dock-inner{
  background:
    linear-gradient(128deg, /* 扫光 */),
    linear-gradient(180deg, rgba(255,255,255,.06) 0%, transparent 34%, rgba(0,0,0,.05) 100%),
    var(--dock-bg);
}
```

### CSS-08 [low] The equalizer's `--h` is written by JS every frame but never consumed by CSS: the "bar height follows the value" promise in the comment does not exist (measured + difference set)

- Location: written in `app/js/app.js:3075` (`el.parentElement.parentElement.style.setProperty('--h', ((v + 12) / 24 * 100) + '%')`); the comment `app/css/base.css:825` ("5 vertical bars: --h converted from dB by JS"); `grep -c 'var(--h)' app/css/*.css` = 0/0/0/0
- Cause: only JS writes it, no CSS reads it. `.eq-track input` is a native range with `transform:rotate(-90deg)`, so visually it already follows the value — the feature is not broken, but the `--h` chain and the comment are both empty promises.
- Reproducible: open the equalizer → Custom → drag any vertical bar; the row's inline `--h` on that `.eq-band` has a value (e.g. `--h:62.5%`), but nothing in `getComputedStyle` references it; a global `grep 'var(--h' app/css` gets 0 hits.
- Impact: no functional impact; one dead chain that "looks like it works but is not wired up", the same family as 1.2.3's theme of "more said than done".
- Recommendation: delete that JS line and the comment at `base.css:825`; or actually wire it up:

```css
/* base.css .eq-band 附近：想让竖条高度跟随 dB，需要一根真柱子，range 本身不行 */
.eq-band .bar{height:112px;display:flex;align-items:flex-end}
.eq-band .bar i{width:6px;border-radius:3px;background:var(--accent);
  height:calc(var(--h, 50%) * 1)}
```

### CSS-09 [low] Expanding the lyrics only animates row height, two columns → one column is an instant jump: the song title "jumps" sideways by a full column width (measured frame by frame)

- Location: `app/css/responsive.css:318` (`transition:grid-template-rows var(--dur-ani) var(--ease-inout)`), `:385-389` (`.np.expanded .np-inner{grid-template-columns:1fr; …}`, no transition on columns)
- Cause: grid row tracks can interpolate and so can column tracks, but the transition was only declared for `grid-template-rows`.
- Reproducible (measured at 1280×800: add `.expanded` to `#np`, then read the left of `.np-meta` and the row tracks frame by frame):

  | Frame | meta left | grid-template-rows |
  |---|---|---|
  | Before the class is added | 680 | `38px 243.391px 328.609px 33px 72px 77px 0px` |
  | Frame 0 | **44** (instant 636px shift left) | same as above (interpolation has not started) |
  | Frame 4 | 44 | `38px 249.688px 322.312px …` |
  | Frame 5 | 44 | `38px 255.812px 316.188px …` |

- Impact: entering the expanded lyrics, the title/artist/favorite button jump from the right column to the left column within one composited frame and only then animate vertically; it reads as "a flash first, then movement".
- Recommendation:

```css
.np-inner{transition:grid-template-rows var(--dur-ani) var(--ease-inout),
                     grid-template-columns var(--dur-ani) var(--ease-inout)}
```

  (Between `grid-template-columns:1fr` and `minmax(0,1.08fr) minmax(0,1fr)` interpolation is supported; verified in Chrome.)

### CSS-10 [low] Punch-hole phones in landscape: the bottom capsule still uses `left/right:12px` while the mini player yields by `--safe-l/r`, a 44px discrepancy (measured)

- Location: `app/css/responsive.css:417-422` (phone-landscape tier `.tabbar{left:12px;right:12px}`, no `--safe-l/r`) and `:439` (`.dock{padding-left:calc(var(--safe-l) + 12px); …}`)
- Cause: when 1.2.3 fixed "align the dock and the capsule widths" it unified on 12px, but only the dock got the safe-area offset; the capsule is still an absolute 12px.
- Reproducible (measured at 844×390, injecting `--safe-l:44px; --safe-r:44px; --safe-b:21px`):

  | Element | left | right |
  |---|---|---|
  | `#tabbar` | 12 | 832 |
  | `#dockInner` | **56** | **788** |
  | `.bottom-scrim` | 0 | 844 |

- Impact: on a notched / punch-hole phone in landscape the capsule pushes 32px into the cutout (the first icon at the top left may be clipped) and is visibly misaligned with the mini player's left and right edges — exactly the kind of misalignment 1.2.3 claims to have fixed, it just missed the safe-area dimension.
- Recommendation:

```css
/* responsive.css 手机横屏档 */
.tabbar{left:calc(var(--safe-l) + 12px);right:calc(var(--safe-r) + 12px)}
.bottom-scrim{left:var(--safe-l);right:var(--safe-r)}
```

### CSS-11 [low] The light theme's `--text3` measures 3.55~3.64:1, below AA 4.5:1, and it carries 9.5~10px small text (measured; a known trade-off)

- Location: `app/css/base.css:147` (light `--text3:rgba(23,19,27,.52)`); the comment at `:142-146` states explicitly that ".52 is 3.56:1 (the acceptable tier for small text)"; consumers `base.css:292/309/313/431/452/517/695/812/840/846/950/962/980/986/1113/1120/1121/1163/1194` and others
- Cause: the author already knows this is a trade-off (raising it would collide with `--text2`), but WGAC AA is 4.5:1 for small text and the measurement falls short.
- Reproducible (measured, compositing alpha layer by layer):

  | Element | Font size | Measured | Conclusion |
  |---|---|---|---|
  | `.sec-head .n` (`01`/`LIB`) | 9.5px | 3.55 | FAIL |
  | `.set-row .tx span` (description text) | 10px | 3.60 | FAIL |
  | `.sheet-hd span` | 10px | 3.56 | FAIL |
  | `.dock .meta span` (artist name) | 10px | 3.55 | FAIL |
  | `.segmini button` | 10.5px | 3.64 | FAIL |
  | `.rail-acct .who i` (sidebar account card subtitle) | 9.5px | 3.65 | FAIL |
  | `.about-note` (uses `--text2`) | 10px | 4.86 | PASS (control) |

- Impact: under the light theme every "label-level" piece of small text is greyish and hard to read in dim light; the same places in the dark theme are 5.08~5.34:1, all PASS.
- Recommendation: move only the few places carrying **sentences** (`.set-row .tx span`, `.dock .meta span`, `.rail-acct .who i`) to `--text2`, and keep `--text3` for pure labels (indices, group headings):

```css
/* 方案 A（最小改动、不动令牌值）：把这几处「读成句子」的小字改用 --text2（实测 4.87:1） */
.set-row .tx span,.dock .meta span,.rail-acct .who i,.opt-row .tx span{
  color:var(--text2)}
/* 方案 B（若要全局提 --text3）：实测 alpha 与对比度对照
   .52 → 3.56 | .56 → 4.02 | .58 → 4.28 | .60 → 4.57 | .62 → 4.87 | .64 → 5.20
   要过 4.5 至少要 .60；但 .60 与 --text2(.62→4.87) 只差 0.02，层次几乎消失 ——
   所以推荐方案 A，让「标签」和「句子」用两种令牌分开，层次反而更清楚。 */
```

### CSS-12 [low] The light theme's gold VIP badge background composites to 4.41:1: at 9px the 0.09 shortfall misses AA (measured)

- Location: `app/css/base.css:162-163` (light `--gold:#8a5c08`, `--gold-bg:rgba(138,92,8,.10)`); consumers `base.css:609-612` (`.np-vip`, 9px), `layouts.css:168-170` (`.acct .badge`, 9px), `base.css:451` (`.row .r-fmt.vip`, 8px)
- Cause: 1.2.3 computed 5.02:1 against "the solid background #F1EEEA" and called it compliant, but the badge carries its own `background:var(--gold-bg)` — the gold text sits on a translucent gold fill, which lifts the background and measures down to 4.41:1.
- Reproducible (measured at 1280×800, light theme, reading `.np-vip`'s color and the composited background): `--gold` on `gold-bg over --bg` = **4.41:1** (9px needs 4.5).
- Impact: under the light theme the VIP badge is still a hair short, i.e. "99% fixed"; the dark theme is 10.13:1 with no problem.
- Recommendation: push the light `--gold` down one more notch (the dark theme is unaffected):

```css
:root[data-theme="light"]{ --gold:#7d5206; } /* #7D5206 对 gold-bg 合成底实测 5.17:1、对纯底 5.89:1 */
```

### CSS-13 [low] In the wide-screen tier the three sidebar blocks' icon left edges do not line up (expanded 12/19/17, collapsed 12/8/9); 1.2.3 fixed "centering" but not "a shared left edge" (measured 1920×1080 / 1280×800)

- Location: `app/css/layouts.css:236-237` (`.rail-brand{padding:0 4px}`), `:248-250` (`.rail-nav a{padding:0 11px}`), `:262-264` (`.rail-acct{padding:8px}`)
- Cause: the three blocks each have different left/right padding, and the inner icons differ in size too (logo 30 / nav svg 19 / ava 30), so the left edges naturally drift apart; the 1.2.3 fix only handled the centering branch of `data-rail="mini"`.
- Reproducible (measured, reading the three `getBoundingClientRect().left`):

  | State | Viewport | rail width | `.rail-logo` | `.rail-nav a svg` | `.rail-acct .ava` |
  |---|---|---|---|---|---|
  | Expanded full | 1920×1080 | 150px | 12 | **19** | **17** |
  | Collapsed mini | 1280×800 | 68px | 12 | **8** | **9** |

  Expanded, the three left edges are 12/19/17, a 7px spread; collapsed, 12/8/9, a 4px spread — in neither state is the icon column a single vertical line (1.2.3 only centered the "blocks" in mini state, while the icons inside each block still each drift).
- Impact: with the sidebar expanded the left icon column looks jagged; a visual-quality issue.
- Recommendation: unify on a single inset variable:

```css
.rail{--rail-in:12px}
.rail-brand{padding:0 4px}
.rail-brand .rail-logo{margin-left:calc(var(--rail-in) - 4px)      /* 让 logo 左沿落在 12 */ }
.rail-nav a{padding-left:calc(var(--rail-in) - 3px)}                /* svg 左沿 12 */
.rail-acct{padding-left:calc(var(--rail-in) - 5px)}
```

  Or the simplest route: set all three blocks' `padding-left` so the icon left edge = 12px (with a 30-wide logo, padding 4 → before the svg, 9 → …), and write down in the comment where that 12 comes from.

### CSS-14 [info] Three pieces of dead CSS (bidirectional JS/HTML grep already ruled them dead)

- Location and evidence:
  1. The whole 9-rule `.login-opt` set (`components.css:199-210`): `grep -rn "login-opt" app/` hits only the CSS itself, `app/index.html` and `app/js/app.js` get 0 hits; at runtime `document.querySelectorAll('.login-opt').length === 0`.
  2. `.hero-cap` (`layouts.css:83` `display:none` + present at `index.html:248` but JS never writes it, and no other rule turns it on): at runtime `getComputedStyle` = `display:none`, and its three children never show.
  3. `.row .r-al` (`base.css:454` `display:none`): neither the HTML nor the JS produces that class (`rowHTML()` only emits `.r-fmt`), and at runtime `querySelectorAll('.r-al').length === 0`.
  4. `#listView{display:none}` (`layouts.css:147`): `app/index.html` has no `#listView` element (since 1.2.3 the home page only keeps the grid); `app.js:963` has an `if (lv && …)` null check and notes "compatible with old cached pages", so this is a deliberate keep and can stay.
  5. `.np-flexspacer` (`base.css:718` + `responsive.css:367/:512`, three `display:none` spots): `index.html:732` has the node, but all three CSS spots are `display:none`, making it a pure placeholder dead node.
- Impact: the stylesheet reads worse; `.login-opt` is especially a pity — it is a complete set of styles for choosing a login method, while login has now moved to a QR modal (`modal()` in `app.js`), so keeping it invites the assumption that it is still in use.
- Recommendation: delete the 9 `.login-opt` rules and `.hero-cap`; clean up `.r-al` and `.np-flexspacer` too. Keep the `#listView` one (the comment says it is a fallback for old caches).

### CSS-15 [info] Two places where the comment does not match the implementation

- Location and evidence:
  1. `responsive.css:46-52` the comment says "this used to be 84… 112 was chosen to leave headroom for second-level entries of up to three characters", but the code is `--rail-w:138px` (`:52`). The 112 in the comment does not match the implementation (measured: the expanded rail is 150px wide at ≥1180 and 138px at 700–1179).
  2. `base.css:1204-1205` the comment on the bottom-capsule hint derives 146px from "dock bottom = safe-b + 78", but the wide-screen tier's `.dock` bottom has been changed to `safe-b + 13` (`responsive.css:145`) and the comment was not updated. Measured (measuring the real rect after the toast animation finishes): in the phone tier at 390×844 / 360×780 / 844×390 the dock top is 138/138/138px and the toast bottom is 146px → an 8px gap (the comment's wording holds); **in the wide-screen tier at 1280×800 / 1024×768 the dock top is only 73px while the toast bottom is still 146px → 73px of empty space**, which is neither the "138+8" the comment says nor the value the "intentional whitespace" note states.
- Impact: a documentation-level mismatch that affects the next round's maintenance decisions.
- Recommendation: provide two values by breakpoint so the wide-screen tier hugs the dock too:

```css
/* responsive.css 宽屏档内（dock bottom = safe-b + 13、高 60 → 顶边 safe-b + 73） */
.toasts.bottom{bottom:calc(var(--safe-b) + 81px)}   /* 73 + 8，与手机档同一套「+8 呼吸」 */
```

  And update the comment to "phone tier: dock top 138 → 146; wide-screen tier: dock top 73 → 81".

### CSS-16 [low] The sidebar's three `:hover` rules have no touch guard: on an Android tablet a tap leaves the highlight background stuck (static inference, not verified on a real device)

- Location: `app/css/layouts.css:217` (`.rail-fold:hover`), `:254` (`.rail-nav a:hover{background:var(--panel);color:var(--text)}`), `:265` (`.rail-acct:hover`); across the four CSS files `@media (hover:hover)` / `(pointer:fine)` / `any-hover` have **zero hits**
- Cause: `.rail` only appears under `min-width:700px and max-aspect-ratio:184/100` (`responsive.css:108-109`), and that tier also covers **Android tablets / unfolded foldables** (touch devices). On touch devices `:hover` does not clear itself after a tap (Chrome/WebView "sticky hover"); it only goes away on the next tap elsewhere.
- Reproducible (needs a real device to confirm; local Chrome touch emulation does not do sticky hover, hence the static-inference label): open on a 1024×768 tablet → tap any nav item in the sidebar → that item carries both `.on` (solid accent) and `:hover` (`var(--panel)`, translucent white) backgrounds; only a tap elsewhere restores it.
- Impact: after a tap the current sidebar item gets an extra `--panel` layer and looks brighter/greyer than the designed solid accent; the `.rail-acct` border sticks with `--accent-soft` as well. A visual blemish, not a functional one.
- Recommendation: add a capability guard to hover (desktop mouse behavior unchanged, touch devices skip it):

```css
@media (hover:hover) and (pointer:fine){
  .rail-fold:hover{background:var(--panel);color:var(--text)}
  .rail-nav a:hover{background:var(--panel);color:var(--text)}
  .rail-acct:hover{border-color:var(--accent-soft)}
}
/* 触摸设备改用 :active 给即时反馈 */
@media (hover:none){
  .rail-nav a:active{background:var(--panel)}
  .rail-fold:active{background:var(--panel);color:var(--text)}
}
```

### CSS-17 [low] The `.topbar{padding-right:…!important}` injected by the desktop bridge overrides the topbar's centering formula, leaving the greeting's right edge 108px narrower than the content column (measured, cross-platform)

- Location: `desktop/bridge.js:214` (injects `.topbar{padding-right:calc(142px)!important}`), `:219` (`.np-inner{padding-right:calc(138px)!important}`) and `app/css/responsive.css:94-97` (`.topbar{padding-left/right:max(var(--pad-x), calc((100% - var(--content-max))/2))}`)
- Cause: the bridge uses `!important` to pin the topbar's right padding to the constant 142px (to make room for the window buttons), while the page content column uses the "half the surplus width" centering formula. At wide widths the two compute different right edges.
- Reproducible (measured at 1280×800, reading the rects after injecting the bridge's equivalent rules):

  | Element | left | right |
  |---|---|---|
  | `.topbar` | 68 | 1280 (`padding-left:34px`, `padding-right:142px`) |
  | `.hello` (greeting block) | 102 | **1138** |
  | `.page` content column | 102 | **1246** |

  That is, the right edge of the "Good evening, welcome back" block is 108px narrower than everything below it, and the title's ellipsis triggers earlier than in the content column. 1920×1080 is the same but mirrored (hello right 1778 vs content right 1715 — in the other direction, 63px wider, because the window buttons then sit entirely outside the content column and the 142px becomes superfluous indentation).
- Impact: on desktop the topbar and the body text do not align left/right, and the misalignment **flips direction** with window width (indenting when narrow, overhanging when wide) — the one line that never converged in the "wide-screen information architecture" that was supposed to converge.
- Recommendation: in the bridge, stack the button width on top of the centering formula instead of replacing it:

```js
/* desktop/bridge.js 注入的 CSS 改成 */
.topbar{
  padding-right:calc(
    max(var(--pad-x, 34px), (100% - var(--content-max, 1240px)) / 2)
    + ${TB_EDGE + TB_BTN * 3 + TB_GAP * 2 + 10}px
  )!important;
}
```

  (Same for the `.np-inner` rule: use `var(--np-pad-x)` and stack, do not hard-code 138px, otherwise this stays misaligned even after CSS-06 fixes `--safe-t`.)

> Note: the final call on CSS-17 belongs to desk-rev's DES.md (bridge/desktop is theirs); only the CSS-side measurement evidence is recorded here.

## Breakpoint matrix (the key rules in effect for each width band and the known risks)

> Criteria combination: `min-width` × `aspect-ratio` (`184/100` and `185/100`) × `orientation` × `max-height:560px` × `horizontal-viewport-segments`. Below, ar = viewport width/height.

| Band (width) | Conditions also required | `--rail-w` | `--pad-x` | `--content-max` | `--grid-cols` | `--sheet-max` | Nav form | Known risk |
|---|---|---|---|---|---|---|---|---|
| < 360 | — | 0 | 14px | 100% | 2 | 100% | bottom capsule 56px | `.row .r-fmt` hidden (intentional) |
| 360–599 | — | 0 | 18px | 100% | 2 | 640px | bottom capsule 62px | phone main tier; `.toasts.bottom` bottom 146px / dock top 138px → 8px gap (measured sufficient, no occlusion in the end state) |
| 600–699 | — | 0 | 22px | 660px | 3 | 560px | bottom capsule | `.np-sheet` becomes centered with a max width (`:264`); `#rail` display:none → leftover `data-rail` values are harmless |
| ≥700 and ar ≤ 1.84 | `max-aspect-ratio:184/100` | 138px (68 in mini) | 26px | 1100px | 3 | 720px | **left rail** | topbar's three buttons hidden (`:121`); dock hugs the bottom by 13px; now-playing page two columns |
| ≥1180 and ar ≤ 1.84 | same as above | 150px (68 in mini) | 34px | 1240px | 4 | 820px | left rail | settings page two columns (`.set-cols` grid); `data-rail` defaults to expanded at ≥1180 (JS from `:3883`) |
| ≥1500 and ar ≤ 1.84 | same as above | 150px | 34px | 1360px | 5 | 820px | left rail | measured at 1920×1080 the content column is 1360 with 205px of whitespace on each side (normal) |
| 700–1179 and ar ≤ 1.84 | `+max-width:1179` | 138/68 | 26px | 1100px | 3 | 720px | left rail | settings page single column capped at 820px (`:224`) |
| **ar ∈ [1.84, 1.85)** | **no tier matches** | **0** | **22px** | **660px** | 3 | 640px | **bottom capsule** | **CSS-01: a desktop 16:9 window falls back to the phone layout (measured at 1920×1040)** |
| ar ≥ 1.85 (any width) | `orientation:landscape and min-aspect-ratio:185/100` | 0 | 14px | 100% | 2 | 100% | bottom capsule 54px | **CSS-03: short desktop windows (1280×540) are swallowed by this tier too**; CSS-10 punch-hole misalignment |
| ar ≥ 1.85 and height ≤ 560 | `+max-height:560` | inherits the tier above | 14px | 100% | 2 | 100% | bottom capsule | now-playing page two columns, cover derived from height; desktop 1280×540 matches by mistake |
| `horizontal-viewport-segments:2` | foldable segmented | unchanged | unchanged | unchanged | unchanged | unchanged | unchanged | `.np-inner` column-gap up to 36px; `.page` +12px on each side (the only such rule; `padding` overrides `.page`'s centering formula) |
| `prefers-reduced-motion:reduce` | — | — | — | — | — | — | — | global `transition-duration:.001ms`; the liquid-glass refraction `url(#lg-warp)` is degraded by `!important` |

**Breakpoint gap/overlap conclusion**: on the width axis (359/360, 599/600, 699/700, 1179/1180, 1499/1500) everything is contiguous, with no gap and no overlap; **the only gap is on the aspect-ratio axis at 1.84–1.85** (CSS-01). There is also one **logical overlap**: `ar ≥ 1.85` and the `min-width:700` tablet tier are mutually exclusive (correct), but `ar ≥ 1.85` and `max-height:560px` are crossing criteria that can both match (intentional, but they pull the desktop in with it — see CSS-03).

## Measured contrast table

> Method: a CDP-injected script first composites foreground/background alpha layer by layer (including translucent layers such as `--panel`/`--accent-soft`/`--gold-bg` and the last stop of each gradient), then applies the WCAG 2.1 relative-luminance formula. Thresholds: 4.5:1 for body text; 3:1 is acceptable for ≥18.66px bold or ≥24px text. The "Measured" column comes from real rendering, not hand calculation.

| Element | Font size | Dark theme | Light theme | Light conclusion |
|---|---|---|---|---|
| `--text` body | 12–15px | 20.11 | 15.85 | PASS |
| `--text2` secondary body | 10–11.5px | 7.77 | 4.87 | PASS |
| `--text3` labels | 8–10.5px | 5.32 | **3.56** | **FAIL** (CSS-11) |
| `--lyric-dim` non-current lyric line | 11–19px | 6.26 | 5.95 | PASS |
| `--lyric-tr` lyric translation | 11.5px | 5.32 | 5.20 | PASS |
| `--gold` VIP gold (solid background) | 8–9px | 12.62 | 5.02 | PASS |
| `--gold` on `--gold-bg` badge | 8–9px | 10.13 | **4.41** | **FAIL** (CSS-12) |
| `--warn` warning copy | 10.5px | 9.46 | 5.12 | PASS |
| `.about-note` (`--text2`) | 10px | 7.72 | 4.86 | PASS |
| `.rail-nav a:not(.on)` (`--text2`) | 13px | 7.05 | 4.91 | PASS |
| `.rail-acct .who i` (`--text3`) | 9.5px | 4.57 | **3.65** | **FAIL** (CSS-11) |
| `.segmini button` (`--text3`) | 10.5px | 4.81 | **3.64** | **FAIL** (CSS-11) |
| `.dock .meta span` (`--text3`) | 10px | 5.34 | **3.55** | **FAIL** (CSS-11) |
| `.btn.solid` text on `--accent` | 12–13px | 8.71 | **2.20** | **FAIL** (CSS-02) |
| `.cmt-go` "Send" on `--accent` | 12px | 8.71 | **2.20** | **FAIL** (CSS-02) |
| `.rail-nav a.on` on `--accent` | 13px | 8.71 | **2.20** | **FAIL** (CSS-02) |
| `.np-ctl .main` play button (gradient) | 13px | 12.27 | **1.56** | **FAIL** (CSS-02) |
| `.np-ctl .c.mode .tag` (7.5px) | 7.5px | 9.13 | **1.91** | **FAIL** (CSS-02) |
| `.chip.on` selected chip | 11px | 6.85 | **1.72** | **FAIL** (CSS-02) |
| `.np-vip` badge | 9px | 10.13 | 4.41 | see CSS-12 |
| `.tabbar a` (9px) | 9px | 19.52 | 15.71 | PASS |

**Dynamic color (`applyPaletteFrom`) measured scan**: `h` every 15°, `s` 42–88%, `l` 56–72% (dark) / 34–50% (light), 1080 combinations per theme; the contrast of `--accent-ink` against `--accent`: **dark 437 combinations (40.5%) < 4.5:1, worst 1.24:1 (h=60,l=62, white text); light 515 combinations (47.7%) < 4.5:1, worst 1.31:1 (h=60,l=50)**. The root cause is the `l > 62` threshold at `app.js:453`, which has nothing to do with hue.

## Areas checked and clean

- **All three layout fixes 1.3.0 claims are really in place** (consistent with the team lead's conclusion, independently re-checked): `responsive.css:358` `.np-lyric .ln:nth-child(3){display:flex;justify-content:center}` (measured at 1024/1180/1280/1500/1600 wide, the 1st/2nd/3rd line's `textCenter === lineCenter`, e.g. 958/958 at 1280); `layouts.css:286` `html[data-rail="mini"] .rail-brand{justify-content:center;padding:0}` (measured in mini state, brand/nav/acct centers are all 34px at 700–1024 and 75px at 1280); the full `min-height:0` set (`.app:284`, `.view:297`, `.np-inner:506`, the `calc()` version on `.np-lyricbox`, `.np`:648, `responsive.css:330/505`).
- **`min-height:auto` grid overflow**: the wide-screen now-playing `.np-lyricbox{align-self:stretch;min-height:0}` is fixed; measured across 700×480 / 844×390 / 1024×600 / 1280×800 / 1600×900 / 1920×1080, before and after expanding, `.np-inner`'s `scrollHeight === clientHeight` (0 overflow) and `.np-lyricbox` does not overlap `.np-seek` (`overlap_lyric_seek = 0`).
- **`.np-ctl` centering**: `responsive.css:365` `margin:8px auto 0` takes effect; measured, in the wide-screen tier `.np-ctl` is centered within the right column (at 1280: 657~1117, right column 631~1142, symmetric 26/25px on both sides).
- **Wide-screen hides the topbar's three buttons**: `responsive.css:121` `.topbar .tb-btn{display:none}` measured `display:none` at all of 700/1024/1180/1280/1500/1600/1920, and `display:grid` at all of 390/360/600 on phone (no leakage).
- **`html[data-rail="mini"]{--rail-w:var(--rail-mini)}` really is inside the breakpoint** (`responsive.css:134`, in the `min-width:700 and max-aspect-ratio:184/100` block): measured, a 390×844 phone session keeping `data-rail="mini"` still has `--rail-w` = `0px` and `#rail` `display:none` (no blank residue).
- **`--rail-w` drives everything from one variable**: `.app` padding-left, `.dock` left/right padding and `.bottom-scrim` left all read the same variable, and measured end states are fully in sync (1280 expanded: rail 150, `app.padding-left` 150, `dock.padding-left` 184; collapsed: 68 / 68 / 102).
- **CSS variable difference set**: 59 definitions × 66 uses, and apart from `--anim` (`base.css:51`, where the comment already records it as a deliberate "written but never read" keep) there are **no dead definitions**; the five "used but undefined" ones — `--c`/`--cover-size`/`--ln-size`/`--lyric-size`/`--p` — are all written by JS at `app.js:5702/3275/2340/398/4282`, so the chain is complete.
- **Class-name difference set**: 220 class tokens in the CSS, cross-checked bidirectionally against "HTML `class=` literals + JS `classList.*` + JS template strings + JS dynamic concatenation (`rowHTML`/`gridHTML`/`artHTML`/`c-card` etc.)", only `.login-opt`/`.hero-cap`/`.r-al` are judged dead (CSS-14); everything else has a producer — including the easy-to-misjudge `.hi`/`.vip` (built dynamically at `app.js:594`), `.c-art`/`.th`/`.pl` (passed as parameters such as `artHTML(t,'c-art')`), `.perf-low` (`index.html:69` inline script + `perf.js:86`) and `.kb-open` (injected by `MainActivity.java:220`).
- **z-index stacking**: `ambient 0 / grain 1 / app 2 / topbar 3 / scrim 15 / tabbar 19 / dock 20 / rail 22 / np 60 / sheet-mask 80（cmtMask 81）/ np-sheet 81（cmt 82）/ pickMask 88 / pickSheet 89 / toasts 90 / modal 120` — monotonic, no conflicts; the desktop window buttons at 99999 (`desktop/bridge.js:169`) sit above np (60) and modal (120), as 1.3.0 claims.
- **`prefers-reduced-motion`**: `responsive.css:662-687` covers both halves — refraction `url(#lg-warp)` degraded by `!important`, `animation-duration/transition-duration` at a global `.001ms`, and the `.ambient i` animation and `.grain` turned off.
- **Low-end mode (`html.perf-low`)**: `responsive.css:607-649` sets `backdrop-filter:none!important` on 13 kinds of elements, swaps the ambient light for a pure radial-gradient (no longer carrying the 46px filter, as 1.2.3 claims), and the `.np*` rules carry `will-change:auto!important` to beat base.css's on-demand promotion.
- **Animation performance points**: `.ambient` no longer has the 76px blur on its parent (`base.css:218-226` comment matches the implementation), `.grain` has lower opacity in normal mode and no `will-change`, `will-change` on `.np`/`.np-sheet` is attached on demand by `liftWhileAnimating()` (`app.js:3129`, measured: 9 call sites covering np/npBg/npMask/npQueueSheet), and `dock-prog`/`np-seek fill` use `scaleX` instead of `width`.
- **`.np-sheet` collapse offset**: `base.css:783` `translateY(calc(100% + 40px))` and `responsive.css:275` `translate(-50%, calc(100% + 40px))` both carry the 40px absolute margin, so the `101%` top-peek trap is fixed in both places.
- **Safe-area variables**: `MainActivity.java:215-218` writes the real insets into `--safe-t/b/l/r` (px), with `env()` as the CSS-side fallback at `base.css:35-38`; measured, after injecting 32/44/21px, `.topbar`, `.dock` and `.np-actions` yield by the variables (normal in the phone tier; for the wide-screen tier see CSS-06).
- **`app/index.html` structure**: the `<section class="np">` carries `inert` + `aria-hidden="true"` (`:671`), and `app.js:3411/3434` correctly removes/restores them when opening and closing; the ids of the 5 `.sheet-mask` and 6 `.np-sheet` elements map one-to-one to the CSS, with no orphans.
- **`manifest.webmanifest`**: `display_override`, `start_url`, `scope` and the three icons (192/512/512-maskable) all point at files that exist (`app/assets/icons/` verified to exist); `theme_color:#07070b` matches the value set on the first frame by the inline script in `index.html`.
- **The three CSS copies in the repo are identical**: `app/css/*`, `android/app/src/main/assets/www/css/*` and `desktop/dist/css/*` are byte-identical per file under `diff` (`index.html` does differ in `desktop/dist` because of the bridge injection, which is expected build output).

## Not verified

- **Rendering differences in a real-device Android WebView**: this machine measured with Chrome 159 headless, where `color-mix()` (26 places), `:has()` (5), `linear()` easing (`--ease-inout`, 20 references) and `@property` (3) are all supported; but old WebViews at `minSdk 24` (Android 7) support these unevenly — static reasoning: without `@property`, `--accent` falls back to string substitution (losing transitions, as the comment says), and without `color-mix`/`:has` the respective rules fail wholesale (`.np-sheet::before`'s base color, the glass-cost reduction on the four panels, and `.eq-bands`' base color would be missing), but the actual look on those devices cannot be confirmed in this environment. Marked "unconfirmed".
- **iOS WKWebView**: the project ships no iOS build, not assessed.
- **Foldable `horizontal-viewport-segments:2`**: this machine's Chrome has no real dual-segment environment, so only selector presence was checked (`responsive.css:535-538`); it was not measured whether, under segmentation, `.np-inner`'s `column-gap` and `.page`'s +12px fight the `--content-max` centering formula. Marked "unconfirmed".
- **A real desktop window (Tauri WebView2 / WebKitGTK)**: the window-button injection (`bridge.js`'s `!important` padding-right) was only simulated at the CSS layer in a real WebView (injecting equivalent rules); measured at 1280×800, `.np-inner`'s content right edge goes from 1236 to 1142 and `.np-actions`' right edge is 1186 (44px past the content area), which suggests the desktop now-playing page's "Comments / Details / Download" buttons overflow right by 44px; a real WebView was not run, marked "unconfirmed".
- **The `--glass-strength:0` (`html.lg-off`) path**: statically checked that the rules at `base.css:1611-1621` exist and that `app.js:382` adds the class, but did not verify element by element whether a transparent base shows through after degradation (that needs a real device to see the glass layer). Marked "unconfirmed".
- **Quantified animation frame drops**: this environment has no GPU / frame-time sampling, so the impact of the `backdrop-filter` layer count and of `.ambient`/`.grain` on actual fps can only cite the historical measurement recorded in the code comment (30 fps on tablet); it was not re-measured.
