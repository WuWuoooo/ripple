# Ripple Code Review Report · 1.4.1

- **Review target**: repository root, git branch `main`, HEAD `72b5f43`, version 1.4.1 (versionCode 141, working tree clean). The 1.4.1 feature commit is `64277f8`; the release-tail commits are `bf7a5a6` (CI installer packaging) and `72b5f43` (documentation bilingualization).
- **Review time**: 2026-12-02.
- **Review focus** (specified by the user): **① code logic/errors ② things that affect user experience ③ whether previous-version issues were fixed ④ other issues**; every item gives **reproduction steps + exact error location and line numbers + suggested fix**, and side effects of a suggestion are called out separately.
- **Comparison baseline**: `docs/code_review_record/zh/代码审查_1.4.0.md` (30 items), `_1.4.0-2.md` (24 items); the claims in the CHANGELOG 1.4.1 section; `git diff e5a2fdf..HEAD` (91 files, +18926/-218, much of it historical document archiving); the report about `hsl2rgb` dead code relayed by the user from another AI.
- **Review scope**:
  - Frontend `app/`: `app.js` (10,519 lines), `netease.js`, `i18n.js`, `store.js`, `player.js`, `recognize.js`, `lang/en.js`, `sw.js`, `index.html`, 4 CSS files
  - Desktop `desktop/`: Rust `src/*.rs` (main.rs 2014 / netease.rs 1482 / audio_capture.rs 814), `bridge.js` (756 lines), `lyric.html`, `capabilities/*.json`, `tauri.conf.json`, `build-frontend.sh`, `run-before-build.sh`
  - Android / build: `android/.../*.java` (17 files), `AndroidManifest.xml`, `build.gradle`, `sync-version.sh`; `scripts/*.js`, `server.js`, `server-security.js`, `.github/workflows/*.yml`, `version.json`
  - Tests and docs: `tests/*.test.js` (16 files), `tests/run.sh`, README / CHANGELOG / SECURITY / docs/en/*
- **Review method**:
  1. **Team-lead self-review** (cross-module clues + adjudication): the version criteria in 8 places, md5 of the three frontend artifacts, three-platform command consistency, item-by-item re-check of the previous 30+24 items, and a mathematical test of the relayed `hsl2rgb` report;
  2. **4 independent-context reviewers reading in parallel** (frontend / desktop / Android + build CI / tests-guardrails-docs), each given the constraint "read both 1.4.0 reports first to avoid duplicate reports, and every item must give file:line + reproduction steps + mechanism + recommendation + side effects"; together the four reported 20 raw issues;
  3. **Team lead re-checking each item against the source**: every cited line number was verified with `grep -n` / `sed -n 'Np'`; key conclusions were **actually reproduced** locally — `node scripts/check-manifest-consistency.js` all green, `bash tests/run.sh` (327/319/8 skipped), Rust/JS case counts, headless Chrome reproducing the titlebar alignment, jsdom reproducing the detail-panel translation, and 3 mutation tests (delete the Java id check / change a Rust command name / change the sw.js version number).
- **Local environment limitations**: no JDK / Android SDK → the Java layer is source-level analysis; no jsdom (CI installs it) → full DOM cases are skipped locally (8 cases); no Windows / macOS hardware → related behavior is source-level analysis. The reviewers' citations of upstream tauri/wry/tauri-runtime behavior all give concrete line numbers under `~/.cargo/registry/src/`, with no guesswork.
- **Repository was not modified by this review**: all mutation tests ran on copies under `/tmp`, jsdom was installed under `/tmp`, and `git status` was empty both before and after the review; reports were written only to `.dsh/` and `docs/code_review_record/`.

---

## 0. At a glance

**1.4.1 is the highest-quality release this repository has produced so far: 0 blockers, all four previous-version blockers (desktop recognition / toast translation / Windows fallback / 30s hang) are truly fixed, all six claimed improvements are essentially landed within the desktop scope, the three-platform checker and version criteria are all green, and the async handling of comment pagination and song details (skeleton, `isConnected` guard, key+offset double check) is solid.**

**But one governing conclusion must come first: the item that most needs fixing in this version is not in a new feature — it is in the titlebar alignment that 1.4.1 itself claimed "measured and now perfectly aligned."** In a borderless window, `alignTitlebar()` uses the wrong visibility check and treats `#npMore` (which the transform has moved out of the viewport in the collapsed player page) as its reference, pushing all three window buttons to `top=720px` (window height is only 673px) — **the user cannot see or click minimize/maximize/close**. Reproduced with headless Chrome. This is not a cosmetic "misalignment"; it is a functional failure (H-1).

**The second is the third recurrence of an old chronic defect:** 1.3.8 B-1 fixed song-title translation on the player page, 1.4.0 B-2 fixed song-title translation in toasts, and the 1.4.1 song-detail panel once again exposes remote data (title / artist / album / description) to the i18n observer — in the English UI, "深" becomes "Dark" and "下载" becomes "Downloads". Confirmed via jsdom on both write paths (H-2). Three recurrences show that the pattern "add a new data container → manually maintain SKIP_SEL" is not sustainable.

| Severity | Count | Mainly concentrated in |
|---|---|---|
| blocker | 0 | — |
| high | 2 | Desktop titlebar buttons unclickable / detail-panel remote data translated |
| medium | 8 | Previous N-4 leftover / global skip exemption / i18n entries and test blind spot / doc numbers / test-guard gaps |
| low | 5 | hsl2rgb dead code / date locale / macOS build / English doc drift / checker frontend-call diff |
| To be confirmed | 2 | Missing real-device environment evidence (Linux compositor / Windows ClearType), not code defects |
| **Total** | **15 items** (after dedup and merge) | Frontend 5 · Desktop 2 · build/CI/tests/docs 6 · cross-module 2 |

> **The most user-harming item this round**: in the desktop default state (player page collapsed), all window buttons land off-screen and the user cannot close/minimize the app with the mouse. Yet the CHANGELOG says "after the fix both center lines measured 162.5px, perfectly overlapping" — that measurement only covered the player page **open** state. This is H-1.
>
> **The most ironic item this round**: the repository had just established a "skip gate" for N-8, and the CI comment claims "the conditional exemption only lets through 2 browser tests; the 8 jsdom items still fail" — but `RIPPLE_ALLOW_SKIP=1` is actually a **global switch**; once triggered it lets all 8 through (including 3 meta-tests). Local test: without the exemption exit 1, with it exit 0. This is M-4.
>
> **Verification result for the relayed report**: the `hsl2rgb` dead code is **real** (two definitions in app.js, the first overwritten by the second), but the report's color-shift example `hsl(-30,…)` **does not shift** (-30 happens to be equivalent in both versions); `-120` is what really shifts. All four call sites currently pass non-negative hue and 10,000 random comparisons show zero differences between the two versions, so **there is no current bug**; recorded as low (L-1).

---

## 1. High (2 items)

### H-1 [high] Desktop titlebar alignment uses the wrong visibility check; with the player page collapsed, the window buttons are pushed out of the viewport and cannot be clicked

**Exact locations** (all verified with `grep -n` / `sed -n 'Np'`)

| File | Line | Role |
|---|---|---|
| `desktop/bridge.js` | `:709-711` | Comment claims "use `offsetParent` to judge visibility: a `visibility:hidden` element has `offsetParent` null" — **the implementation never reads `offsetParent`** |
| `desktop/bridge.js` | `:721` | Actual check: `if (r.width > 0 && r.height > 0 && r.bottom > 0) { ref = r; break; }` |
| `desktop/bridge.js` | `:713` | Candidate order: `#npMore` → `.topbar .tb-btn:last-of-type` → `.topbar .tb-btn` |
| `desktop/bridge.js` | `:725-726` | `mid = ref.top + height/2`; `box.style.top = Math.max(0, Math.round(mid - h/2)) + 'px'` |
| `app/css/base.css` | `:630-643` | `.np` collapsed state: `transform:translateY(calc(100% + 40px))` + `visibility:hidden` |
| `desktop/src-tauri/tauri.conf.json` | `:21` | `"decorations": false` — window buttons are the only way to close the window |

**Reproduction steps** (reviewer ran this locally with headless Chrome, no Windows needed)

1. Copy `app/index.html` to a temp page and inject a probe script before `</body>`: it fully replicates the candidates and check from `bridge.js:706-726` and prints the chosen reference and computed `box.style.top` into `<pre id="PROBE">`.
2. `google-chrome --headless --no-sandbox --disable-gpu --window-size=1180,760 --dump-dom --virtual-time-budget=3000 file://…/__real_probe.html | grep -A3 'id="PROBE"'`
3. Observed output:

```
css=4 vis=hidden
CLOSED: npMore mid=738 boxTop=720px winH=673
OPEN:   npMore mid=738 boxTop=720px winH=673
```

**User action sequence**: launch the desktop app (player page collapsed by default) → the three buttons in the top-right of the borderless window render at `top=720px`, while the visible window height is 673px → the user cannot see or click minimize/maximize/close, and can only close the window via the system taskbar's right-click menu or Alt+F4.

**Mechanism analysis**

1. `visibility:hidden` **does not affect `getBoundingClientRect()`**: hidden elements still have geometry (measured `#npMore` is 34px wide and 34px tall). `transform:translateY(100%+40px)` moves it **below** the viewport (rect.top≈721, bottom≈755), so `bottom > 0` also holds.
2. The only check that would have stopped it — `r.top < window.innerHeight` (is the element actually inside the viewport) — is missing. The author got it right at design time (the comment says use `offsetParent`) but landed on rect width/height + `bottom>0` instead; comment and implementation directly contradict each other.
3. Every `scheduleAlign()` (once on injection + a permanent 800ms poll) sets the button container to "the center line of the player-page button below the screen." The player is an SPA and never unloads the bridge, so the error persists.
4. CHANGELOG item ⑦ claims "after the fix both center lines measured 162.5px, perfectly overlapping" — that measurement was taken with the player page **open** (when `#npMore` is inside the viewport), missing the default collapsed state. This is the only claimed fix this round disproved by actual measurement.

**Suggested fix** (replace the candidate loop at `desktop/bridge.js:713-726` in full)

```js
const cands = [document.getElementById('npMore'),
  document.querySelector('.topbar .tb-btn:last-of-type'),
  document.querySelector('.topbar .tb-btn')];
let ref = null;
for (const el of cands) {
  if (!el) continue;
  // ① Exclude genuinely hidden elements (fulfills the design in the :710-711 comment)
  if (el.offsetParent === null) continue;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) continue;
  // ② Must lie fully inside the viewport: the collapsed .np sits below the viewport
  //    (top≈721 > innerHeight=673), so this excludes it
  if (r.top < 0 || r.bottom > window.innerHeight) continue;
  ref = r;
  break;
}
if (!ref) return;
```

Companion guardrail: add a Chrome/jsdom case under `tests/` asserting that "when `.np` does not have `.open` and `#npMore` has been moved out of the viewport by transform, `alignTitlebar()` must pick `.topbar .tb-btn` as its reference." Mutation test: remove the `offsetParent` check → the case should turn red.

**Side effects**: `offsetParent === null` is also null for `position:fixed` elements, so if a target button is changed to fixed in the future it would be wrongly excluded. In this project `.topbar .tb-btn` and `#npMore` are not fixed (the former is in the header, the latter in `.np-inner`), so it is safe now. A more robust alternative is to check `getComputedStyle(el).visibility !== 'hidden'` plus `r.bottom <= innerHeight`; either is fine.

---

### H-2 [high] In the English UI, the song detail panel's title/artist/album/description are translated by i18n (third recurrence of the same root cause as 1.3.8 B-1 / 1.4.0 B-2)

**Exact locations**

| File | Line | Role |
|---|---|---|
| `app/js/app.js` | `:5268` | `<b class="td-title">${esc(t.title)}</b>` ← title (first-render innerHTML path) |
| `app/js/app.js` | `:5269` | `<span class="td-sub">${esc(t.artist)}</span>` ← artist |
| `app/js/app.js` | `:5273` | `<div class="td-album">…<b>${esc(t.album)}</b>…` ← album name |
| `app/js/app.js` | `:5389` | `$('[data-body]', sec).textContent = a.description;` ← album description (async textContent path) |
| `app/js/app.js` | `:5451` | `body.appendChild(document.createTextNode(ar.briefDesc));` ← artist description (async textNode path) |
| `app/js/i18n.js` | `:78-90` | `SKIP_SEL` does not include `.td-head` / `.td-title` / `.td-sub` / `.td-album` / `[data-sec] [data-body]` |
| `app/js/app.js` | `:9603-9628` | `modal()` only sets role/aria on `.modal-wrap`, **does not** add `data-i18n-skip` to the container |
| `app/js/lang/en.js` | `:73/80/81/107/108/109/287` | `"全部":"All"`, `"下载":"Downloads"`, `"无损":"Lossless"`, `"深":"Dark"` and other short-word entries (about 129 entries of 1–3 characters) |

**Reproduction steps** (confirmed with jsdom)

Load the real `i18n.js` + `en.js`, call `I18n.setLang('en', true)`, replicate the `showTrackDetail()` modal DOM, set title to 「深」, artist to 「下载」, album to 「全部」, description to 「无损」, wait 100ms, then read the DOM:

```
textContent path (fillAlbum/fillArtist):
  .td-title (title=深)       -> "Dark"       ← BUG
  .td-sub   (artist=下载)    -> "Downloads"  ← BUG
  .td-album b (album=全部)   -> "All"        ← BUG
  [data-body] (desc=无损)    -> "Lossless"   ← BUG
  #npTitle control (深)      -> "深"          ← correct, SKIP_SEL works on the player page

First-render innerHTML path (showTrackDetail):
  first-render .td-title (深)     -> "Dark"
  first-render .td-sub (下载)     -> "Downloads"
  first-render .td-album b (全部) -> "All"
```

**Mechanism analysis**

i18n's `MutationObserver` (`i18n.js:593-700`, with `OBS_CFG:596-601` having `childList/subtree/characterData: true`) watches the entire `document.body`. `walk()` (`:533`) and the characterData branch both use `inSkip()` (`:143`) to decide whether a node lies in a "remote-data container." The player page/queue/comments are protected by `#npTitle`/`.row`/`#cmtBody` in `SKIP_SEL`; the 1.4.0 B-2 fix added `data-i18n-skip` to the desc segment of `toast()` (`app.js:10187`).

The 1.4.1 detail panel's **two write paths are both missing from that list**: the first render's `wrap.innerHTML` (`:9620`) creates a childList change; the async `textContent`/`createTextNode` (`:5389`/`:5451`) creates childList/characterData changes — neither matches `SKIP_SEL`, so both fall through to `translateTextNode()`. `T()`'s exact whole-string match (`i18n.js:262-280`) hits the dictionary directly for short titles. The team lead also replicated `T()` using the real en.js dictionary to verify: `T('未知艺人')='Unknown artist'`, `T('心动一半')='Heartbeat一半'`, `T('专辑 · 2024-01-01')='Albums · 2024-01-01'` — the hit surface is wide.

This is the third recurrence of the same root cause: the file header at `i18n.js:27` explicitly promises "do not translate what the user is listening to (title / artist / album / lyrics / comments)", which this version directly violates. NOTE: **N-8 (CI silently skipping 8 i18n assertions, including 3 meta-tests) is the direct reason this escaped** — the callback-layer tests that could have caught it never ran in CI.

**Suggested fix** (precise version — add the attribute only to genuinely remote text nodes)

```js
// First-render three spots (:5268/:5269/:5273)
<b class="td-title" data-i18n-skip>${esc(t.title)}</b>
<span class="td-sub" data-i18n-skip>${esc(t.artist || '未知艺人')}</span>
<b data-i18n-skip>${esc(t.album)}</b>
// Description body (the skeleton's [data-body], shared by the two writes at :5389/:5451)
<p class="td-p" data-body data-i18n-skip></p>
```

`SKIP_SEL:90` already includes the `[data-i18n-skip]` selector, so one attribute covers both write paths. `[data-h]` ("专辑简介" / "About the album") is static UI copy and should be left to i18n — do not skip it too. Add a jsdom regression in `tests/i18n.test.js`: open the detail panel in the English state and assert the title 「深」 stays 「深」 (modeled on the existing B-1/B-1a cases), and fix M-4 so it actually runs in CI.

**Side effects**: adding `data-i18n-skip` to `[data-body]` means the description body keeps the upstream original text in any language — this is the desired behavior. But `[data-body]` is also used for **local UI copy** such as 「本地文件没有在线简介。」 and that would be skipped too, staying Chinese (those entries already exist in `en.js:848`). This must be handled together: put such local placeholder strings in a separate element without skip, or translate them explicitly with `I18n.T()` before writing. Otherwise the English UI will show Chinese placeholder text when opening a local file's detail panel.

---

## 2. Medium (8 items)

### M-1 [medium] Previous N-4 unfixed: `__rippleMicLost` resets the button DOM but not the closure's `busy`, so a second click is silently ignored

- **Location**: `app/js/app.js:6146` (`let busy = false` inside the `bindIdentify()` IIFE closure), `:6156` (`if (busy) return` re-entry gate), `:9269-9284` (`window.__rippleMicLost` is defined in global scope, only clears DOM class/disabled, never touches `busy`).
- **Reproduction** (jsdom state-machine replay): `before busy=false/disabled=false` → first click `busy=true/disabled=true/loading=true` → after calling `__rippleMicLost()`: `busy=true, disabled=false, loading=false` (visually idle, logically busy) → second click `IGNORED (nothing happens)`. User path: tap recognition on Android → rotate the screen / Activity recreated during the permission dialog → native side calls `__rippleMicLost()` → the button looks clickable → a second tap does nothing.
- **Mechanism**: `busy` is a closure-local variable and `__rippleMicLost`, defined in global scope, cannot reach `setBusy`. This version fixed N-1 (auth fallback moved earlier) and N-3 (three files added to git), but the N-4 fix never landed.
- **Suggestion**: move the definition of `window.__rippleMicLost` from `:9269` into the `bindIdentify()` IIFE so it can call `setBusy(false)` directly while resetting the DOM; to keep the `!R.available()` early-return case working, keep a DOM-only global fallback that the IIFE version overrides.
- **Side effects**: if `bindIdentify()` returns early, the IIFE version is not defined and the native side's `window.__rippleMicLost && …` check simply skips it — there is no busy state to reset in that case, so no impact; keeping the global fallback is enough.

### M-2 [medium] `alignTitlebar()`'s `Math.max(0,…)` clamp masks a wrong reference, and the 800ms `setInterval` polls forever with no cleanup

- **Location**: `desktop/bridge.js:726` (`Math.max(0, …)`), `:741` (`setInterval(scheduleAlign, 800)`), `:729` (double-nested `requestAnimationFrame`).
- **Reproduction**: before H-1 is fixed, at window sizes where the `#npMore` rect is negative, `Math.max(0,…)` pins the buttons at `top:0`, still not matching the titlebar center line — and hides the real cause ("wrong reference selected") from debugging; when the tab is invisible rAF does not run and `scheduleAlign` keeps queuing idle work.
- **Suggestion**: once the reference is corrected, remove the clamp: `box.style.top = Math.round(mid - h/2) + 'px'`; add a visibility gate to the poll: `if (document.visibilityState === 'visible') scheduleAlign()`; store `alignTimer` in a module-level variable and `clearInterval` it in `beforeunload`.
- **Side effects**: after removing the clamp, a genuinely negative `mid` would put the buttons at a negative top and hide them — but that is exactly the case a test should catch, and is more debuggable than silently pinning to the top.

### M-3 [medium] New static strings "技术信息" / "知道了" in the detail panel are missing English entries, and the i18n coverage test has a blind spot for HTML inside template strings

- **Location**: `app/js/app.js:5277` (`<summary>技术信息</summary>`), `:5287` (`<button …>知道了</button>`), `:9773` (same button in `promptDialog`); zero hits in `app/js/lang/en.js` (`grep -c` = 0); `tests/i18n.test.js:269` (`if (body.includes('${')) continue;` skips whole template strings containing interpolation).
- **Reproduction** (jsdom): `summary 技术信息 -> "技术信息"`, `button 知道了 -> "知道了"`, while the control `h3 歌曲详情 -> "Song details"` (translated because it has an entry). `node --test tests/i18n.test.js` still reports 22 pass / 8 skip all green — both strings are in HTML inside template strings and get skipped by `:269` during extraction.
- **Suggestion**: add `"技术信息": "Technical details"` and `"知道了": "Got it"` to `en.js`; add a meta-test to `tests/i18n.test.js` that scans text nodes of the form `>Chinese<` inside template strings and requires an entry.
- **Side effects**: after adding `"知道了"` to the dictionary, all dialogs using it will show "Got it" in English — this is a fix, not a regression; spot-checks at `app.js:5287/9773` are plain confirm buttons with no special semantics.

### M-4 [medium] `RIPPLE_ALLOW_SKIP=1` is a global exemption switch, contradicting the CI comment's claim of a "conditional exemption"; one trigger lets all 8 skips through

- **Location**: `tests/run.sh:124-135` (`if [ "${RIPPLE_ALLOW_SKIP:-0}" = "1" ]` lets through based only on the total skip count, with no categorization); `.github/workflows/build.yml:117-126` (comment claims "this is a conditional exemption, not a global relaxation … the i18n skips from missing jsdom still fail").
- **Reproduction** (measured locally): without the exemption, `bash tests/run.sh` → `tests=327 skipped=8`, exit 1 (correct); `RIPPLE_ALLOW_SKIP=1 bash tests/run.sh` → exit 0, **all 8 let through** (including 3 meta-tests), directly contradicting the comment. If CI cannot install Chrome and triggers the exemption, the 8 jsdom items that should fail get swallowed too, and escapes like H-2 will silently recur.
- **Mechanism**: `run.sh`'s `count_of()` only reads the global `ℹ skipped N` summary (the Android reviewer's H-1 also noted it does not distinguish jsdom from Chrome dependencies, forcing manual counting through 327 log lines; that point is merged into this item).
- **Suggestion**: change the switch to a threshold count `RIPPLE_MAX_SKIP` (set to 2 in CI, allowing only the two browser cases), failing beyond it; parse skip counts per file section and assert separately, reporting explicitly when jsdom is missing: "N i18n callback-layer cases skipped, check RIPPLE_JSDOM"; distinguish the two dependency types in error text.
- **Side effects**: renaming the switch requires updating `build.yml` too. Changes to node --test's spec output format will break per-file parsing, so a "fail if parsing fails" fallback like the existing `total` check is required — never silently treat it as 0.

### M-5 [medium] CHANGELOG 1.4.1 test numbers are wrong across the board; doc-number drift recurs for a third version

- **Location**: `CHANGELOG.md:233` ("JS tests 308 → 324, +16 new in `tests/release-1.4.1.test.js`"), `:238` ("Rust unit tests: 35 passing"); `docs/en/CHANGELOG_en.md:248` (same numbers); within the same CHANGELOG, `:280` itself says "Rust unit tests 21 → 38" while `:233` says 35 — **self-contradictory**.
- **Reproduction**: `grep -c '^test(' tests/release-1.4.1.test.js` = **19**; sum over `grep -rc '^test(' tests/*.test.js`: baseline `e5a2fdf` = **307**, this version = **327** (including 8 skips); sum over `grep -rc '#\[test\]' desktop/src-tauri/src/*.rs` = **38**. So it should read "JS tests 307 → 327 (+19 new)" and "Rust unit tests: 38 passing." `docs/en` also says "actually 513 lines" while the source is now 643 lines.
- **Mechanism**: the CHANGELOG was written during development; the test file later grew from 16 to 19 cases and the numbers were never updated. Same root as the previous M-11 "doc number drift" — **the previous version claimed it was fixed, and it recurred verbatim**; the root cause (no machine check of doc numbers) was not addressed.
- **Suggestion**: fix `:233/:238` and the corresponding English numbers; add an assertion to the release script comparing the CHANGELOG's test counts with the sums of `grep -c '^test(' tests/*.test.js` and `#[test]` counts, failing on mismatch; generate numbers only from scripts, never by hand.
- **Side effects**: docs only, zero runtime impact; but the English CHANGELOG is maintained manually, so two places must be updated in sync.

### M-6 [medium] Java/Rust id validation for `album_detail` / `artist_detail` has no regression guard; breaking the backend check leaves all tests green

- **Location**: `android/.../NeteaseClient.java:599-618` (`aid.matches("^\\d+$")`), `server.js:1019-1034`, `desktop/src-tauri/src/netease.rs:751-767` (`is_ascii_digit()`); `tests/release-1.4.1.test.js:246-274` (asserts command names and path shapes only, not id validation; `:236-242` checks only the frontend).
- **Reproduction** (team lead's mutation test passed): change Java's `if (!aid.matches("^\\d+$")) {` to `if (false) {`, then `node --test tests/release-1.4.1.test.js` → 19/19 all green. The id is concatenated into the upstream URL (`v1/album/<id>`); without validation there is a path-traversal risk, and the comment itself cites the `comments` lesson (a previous version fixed `id="1../../logout"`).
- **Suggestion**: in the "all three platforms implement it with consistent paths" case, add three assertions requiring server.js's `/^\d+$/.test`, Java's `.matches("^\\d+$")`, and Rust's `is_ascii_digit()` to be present; follow the `breakEngine` approach at `tests/i18n.test.js:582-591` so a drifted anchor fails loudly instead of silently patching nothing.
- **Side effects**: source-level assertions lock a particular writing style; a refactor (e.g. to `TextUtils.isDigitsOnly`) would false-positive, so the assertions should tolerate equivalent forms.

### M-7 [medium] CI installs jsdom without pinning a version; 8 callback-layer tests depend on jsdom's API shape staying stable

- **Location**: `.github/workflows/build.yml:98-105` (`npm install --prefix "$RUNNER_TEMP/jsdom" --no-save --no-audit --no-fund jsdom`, no `@version`); `tests/i18n.test.js:556-574` (calls `require('jsdom')` and uses the `JSDOM` constructor directly).
- **Reproduction**: CI pulls the latest jsdom each run; its majors have changed `runScripts` / `resources` default behavior. A breaking change could turn all 8 tests red or silently green for a reason unrelated to Ripple's code. This is a side effect of the 1.4.0 N-8 fix — moving the dependency from one `package.json` to a one-line npm install in the workflow lost lockfile reproducibility.
- **Suggestion**: pin a version (e.g. `jsdom@26.1.0`, verified locally) and note in the workflow comment that upgrades require a local `bash tests/run.sh` verification; a more thorough option is a CI-only lockfile, but that conflicts with the repo's "no node_modules tree" design choice.
- **Side effects**: pinning means someone must periodically upgrade; security updates will not apply automatically — but CI's jsdom only runs local HTML and never touches external input, so the risk is low.

### M-8 [medium] checker's A/B sections rely on "frontend calls" to detect missing implementations; if the frontend forgets to call a new command, the checker is green

- **Location**: `scripts/check-manifest-consistency.js:438` (`frontendCommands()`), `:444-456` (four-way union `allCmds` — presence on any side counts), `:447-454` (section A only checks that all three platforms implement a command, not whether the frontend calls it); the only thing guarding "the frontend really calls the new command" is `assert.match(src, /Netease\.albumDetail\(/)` at `tests/release-1.4.1.test.js:286-294`.
- **Reproduction** (team lead's mutation test): delete the `Netease.albumDetail(t.albumId)` call in `app.js` → checker 0 (green); test → red. 1.4.0 B-1 survived precisely because of the gap "desktop has the capability but the frontend never calls it"; 1.4.1's test patched it but only for the two new commands.
- **Suggestion** (optional, low priority): add a `[L]` section to the checker that diffs `async xxx()` definitions in `netease.js` against `frontendCommands()` calls, reporting "defined but never called commands."
- **Side effects**: `Netease` has several internal helper methods (`loggedIn`/`_callOnce`) that are not commands and need an explicit exemption list; maintenance cost may exceed the benefit — an acceptable engineering trade-off, worth recording as tech debt.

---

## 3. Low (5 items)

### L-1 [low] `hsl2rgb` is defined twice in `app.js`; the first is dead code and the effective version lacks hue normalization (relayed report, confirmed by measurement)

> This item comes from another AI's report relayed by the user. The team lead measured it point by point: **the conclusion is correct, but the report's color-shift example is inaccurate**, so it is recorded as low with a correction.

- **Location**: `app/js/app.js:711-725` (first definition, W3C standard form with normalization, **dead code**), `:832-838` (second definition, k/f simplified form, actually in effect); `grep -c "function hsl2rgb" app/js/app.js` = **2**.
- **Reproduction**:
  ```
  # Confirm the two definitions
  grep -n "function hsl2rgb" app/js/app.js     # → 711 and 832
  # Team lead's mathematical measurement (both versions' output for the same h/s/l)
  h=  30  v1=[186,115,44] v2=[186,115,44] OK
  h= 400  v1=[186,138,44] v2=[186,138,44] OK
  h=  -1  v1=[186,44,46]  v2=[186,44,46]  OK
  h= -30  v1=[186,44,115] v2=[186,44,115] OK   ← report claims a shift here; measured equivalent
  h=-120  v1=[44,44,186]  v2=[186,44,186] <<< difference  ← this is where it really shifts
  # 10,000 random non-negative comparisons: differences = 0
  ```
- **Mechanism**: a later declaration in the same scope overrides the earlier one. All four call sites (`:562` cssColorToRgb, `:727` inkForAccent, `:822`/`:827` paletteFor) pass non-negative hue — `hashHue` (`:682`) always returns 0..359 and the regex at `:562` only matches `[\d.]+` — so **there is no current bug**. But the second version lacks `h = ((h%360)+360)%360`, so a future negative hue (e.g. `hsl(-120,…)`) would silently shift color.
- **Suggestion**: ① delete the first definition at `:710-725` (including the comment above it), leaving `srgbToLinear`/`relativeLuminance`/`contrastRatio` untouched; ② add `h = ((h % 360) + 360) % 360;` at the top of the function body at `:832`; ③ add `tests/color.test.js` covering `h=0/360/400/-1/-30/-120`, asserting agreement with the first version (extract the function or copy its body via vm). Verification: `grep -c "function hsl2rgb" app/js/app.js` should be 1, and `bash tests/run.sh` should be all green (locally jsdom must be installed, or use `RIPPLE_ALLOW_SKIP=1`).
- **Side effects**: the pure function's behavior is unchanged for non-negative input; but the three copies of `app.js` (`app/`, `desktop/dist/`, `android assets/www/`) currently have identical md5 (`fdc3f56d…`), so after changing the source all three artifacts must be resynced (run `build-apk.sh` / `build-frontend.sh`) or the three platforms will drift.
- **Correction to the original report**: it claimed "a negative hue such as `hsl(-30,…)` would silently shift color" — measured `h=-30` is equivalent in both versions (the k/f form happens to be correct at -30); `-1` is also equivalent. The real shifts are at `-120`, `-60`, etc. The direction was right, the example wrong.

### L-2 [low] Album release date calls `toLocaleDateString()` with no locale; the English UI may show a Chinese date format following the system locale

- **Location**: `app/js/app.js:5382` (`if (a.publishTime) bits.push(new Date(a.publishTime).toLocaleDateString());`); contrast the same file's `:212`, which already uses `d.toLocaleDateString('en-US', { weekday: 'short' })`.
- **Reproduction**: `node -e "const d=new Date('2020-05-17');console.log('no-arg:',d.toLocaleDateString(),'zh-CN:',d.toLocaleDateString('zh-CN'),'en-US:',d.toLocaleDateString('en-US'))"` → the no-arg form follows the host locale entirely. A WebView on a Chinese system often defaults to zh-CN, so in the English UI this field shows `2020/5/17`, inconsistent with the neighboring, already-translated "Album / 网易云 · 在线". A date string of digits and slashes will not be converted to another date format by the i18n observer, so it must be fixed at the source.
- **Suggestion**: choose the locale explicitly from `I18n.lang`: `const loc = (window.I18n && window.I18n.lang === 'en') ? 'en-US' : 'zh-CN'; bits.push(new Date(a.publishTime).toLocaleDateString(loc));`
- **Side effects**: the Chinese UI's date format changes from "follow system" to a fixed `2020/5/17`; almost all Chinese devices already use this format, so the impact is negligible; to fully preserve the Chinese system default, pass `'en-US'` only in the English branch.

### L-3 [low] `prefer_opaque` is undefined on macOS, causing a build failure (CI does not build macOS, so releases are unaffected)

- **Location**: `desktop/src-tauri/src/main.rs:1082-1085` (only `#[cfg(target_os = "windows")] let prefer_opaque = true;` and `#[cfg(target_os = "linux")] let prefer_opaque = !linux_has_compositor();` are declared), referenced at `:1102`/`:1107` and elsewhere.
- **Reproduction**: run `cargo build` on macOS or for a cross-compilation target such as `x86_64-apple-darwin` → `cannot find value prefer_opaque in this scope`. No macOS toolchain locally; source-level confirmation. The same file already has a `#[cfg(target_os = "macos")]` branch at `:577`, and the README documents a recovery path of "just add a macos-latest row to the matrix" — once someone follows the README and re-adds macOS to CI, it will immediately go red.
- **Suggestion**: after `:1085`, add `#[cfg(target_os = "macos")] let prefer_opaque = false;` (macOS transparent windows are unrelated to Windows ClearType, so false is a sensible default, consistent with Linux with a compositor); optionally add `#[cfg(not(any(windows, linux, macos)))]` as a fallback for future platforms.
- **Side effects**: none. macOS is not shipped; this only restores the "CI can build" capability the README promises.

### L-4 [low] English CHANGELOG line counts and facts have drifted; doc-number drift recurs for a third version

- **Location**: `docs/en/CHANGELOG_en.md:248` (test numbers, see M-5) and the "actually 513 lines" statement (source is now 643 lines).
- **Suggestion**: fix together with M-5, and turn "line count" statements into auto-generated placeholders to avoid drifting again next version.
- **Side effects**: docs only, zero runtime impact.

### L-5 [low] `checker` does not check the "backend added a command but the frontend forgot to call it" direction; only two new commands are covered by tests

- This item shares a root with M-8 and is the **unadopted/low-priority form** of M-8's suggestion (add an `[L]` section). Currently `tests/release-1.4.1.test.js` guards only `album_detail`/`artist_detail`; if a future command is added only on the backend and the frontend forgets to call it, the checker is green. Recorded as tech debt, not fixed separately.
- **Side effects**: if M-8's proposal is adopted, this item disappears with it; no separate handling needed.

---

## 4. Items to be confirmed (missing real-device environment evidence, not code defects)

| ID | Item | Evidence missing | Current status |
|---|---|---|---|
| W-1 | Linux `linux_has_compositor()` uses `xprop -root _NET_WM_CM_S0` with the check `!trimmed.is_empty() && !trimmed.contains("not found")` (`main.rs:998-1024`) | Runtime evidence for both on/off states of a real X11 compositor; locally with no DISPLAY the error goes to stderr and stdout is empty → it takes the `Err`/empty-output fallback branch, which behaves correctly | Logic correct, runtime evidence missing |
| W-2 | After the Windows lyric window switches to opaque-first, double same-color backgrounds + the `Ok(!first_transparent)` semantic inversion (`main.rs:1107-1157`, `lyric.html:333-337`) | Windows 11 real-device ClearType evidence; the code chain (transparency choice → guard.opaque → redraw after form switch) has been verified line by line and is consistent | Semantics correct, real-device visual evidence missing |

---

## 5. Previous-version (1.4.0 / 1.4.0-2) fix-status checklist (verified item by item)

### 5.1 Truly fixed (not re-reported)

| Source | ID | Summary | Evidence (team lead / reviewer measurements) |
|---|---|---|---|
| 1.4.0 | B-1 | Desktop recognition submission always failed (`audio_match` missing in Rust) | ✅ Fixed: `netease.rs:918` new branch + `:410` `audio_match_post` + H-1 exemption removed |
| 1.4.0 | B-2 | Song title in toast translated | ✅ Fixed: `app.js:10150/10187` `toast()` 4th param `descIsData`, recognition call at `:6198` passes true |
| 1.4.0 | B-3 | Windows recognition microphone fallback broken | ✅ Fixed: `recognize.js:175-215` falls back to `webListen()` by structured `kind` (only unsupported/tool-missing fall back) |
| 1.4.0 | H-1 | Stale `LOCAL_ONLY` exemption | ✅ Fixed: `LOCAL_ONLY` now has only `logout`/`comment_add`; `check-manifest-consistency.js:411` validates non-empty reasons |
| 1.4.0 | H-2 | Recognition toast wording wrong on desktop | ✅ Fixed: `app.js:6170-6173` branches on `R.desktopCaptureReady()` |
| 1.4.0 | H-3 | i18n sampling list missed `recognize.js` | ✅ Fixed: `tests/i18n.test.js:215-219` auto-discovers `app/js/*.js` + meta-test |
| 1.4.0 | H-4 / N-11 | Three-platform i18n translation drift | ✅ **Fixed (adjudication corrected a reviewer conclusion)**: `app/js/lang/en.js:153/235/239` now read `Playback`/`Next track`/`Previous track`, and Java `LyricOverlay.java:1239/1242`, `PlaybackService.java:844/848/851` are synced to the same translations. The reviewer repeated the previous version's "unfixed" conclusion, which is outdated; the live source prevails |
| 1.4.0 | H-6 | `run_capture()` timeout leaves orphan processes | ✅ Fixed: `audio_capture.rs:506-605` process-group kill + wait, `:733` regression test |
| 1.4.0 | H-7 | Overly broad error-classification regex | ✅ Fixed: `recognize.js:232` `captureError(msg, kind)` attaches a structured kind |
| 1.4.0 | H-8 | `contextAt` dead code | ✅ Fixed: `app.js:6208/6210` explicitly does not set it; only comments remain |
| 1.4.0 | H-9 | 30-second timer not cleared | ✅ Fixed: `recognize.js:365-367` handle declared in outer scope + unified cleanup in `finally` |
| 1.4.0 | H-10/11/12/13/14/15 | Server security headers / CORS / perf / SW / build CI | ✅ Remain fixed, no regression this version |
| 1.4.0 | M-2 | Dynamic error strings show Chinese in English UI | ✅ Fixed: fixed template + detail into logs |
| 1.4.0 | M-3/M-8/M-9 | UpdateChecker https / duration / stale dist | ✅ Fixed: `UpdateChecker.java:247-270` dual-hop validation; `tauri.conf.json:8` beforeBuildCommand + three app.js copies have identical md5 |
| 1.4.0 | M-4 | Historical log fragments remain forever | ✅ Fixed: `CrashLog.java:592` `POOL_RUNTIME` + `:714-735` fragment recognition + time-based eviction (94 fragments on a real device await gradual cleanup on next startup) |
| 1.4.0 | M-7 | Silent loopback does not fall back to microphone | ✅ Fixed: `audio_capture.rs:152-177` |
| 1.4.0 | M-11 | Doc number drift | 🟡 **Partially fixed / recurred**: numbers listed last version were fixed, but 1.4.1's own CHANGELOG numbers are wrong again (M-5/L-4) |
| 1.4.0 | L-5 | `SYNC_TARGETS` dead declaration | ✅ Fixed: `android/sync-version.sh:363-395` really iterates + `version-facts.js --verify-path`, mutation test confirms it can fail |
| 1.4.0-2 | N-1 [blocker] | 30s fallback installed after getUserMedia | ✅ Fixed: `recognize.js:408-460` moved earlier + split into two + `aborted` flag prevents late-stream leaks |
| 1.4.0-2 | N-2 | `micPermissionPending` static flag locks recognition | ✅ Fixed: `MainActivity.java:106-118` changed to a `micDialogDeadline` timeout mechanism, `:1799` gate reversed, `:1842` onDestroy always denies |
| 1.4.0-2 | N-3 | Three new frontend files not in git | ✅ Fixed: all three files in git index; checker `[K]` section verified 43 files present |
| 1.4.0-2 | N-5 | Rust `res.text()` had no size limit | ✅ **Fixed (adjudication corrected a reviewer conclusion)**: `netease.rs:172` 8MB constant, `:216-254` `read_body_capped`, both reads at `:443`/`:539` replaced, grep `res.text()` zero hits, 4 unit tests at `:1358`. The Android reviewer's "untouched, unfixed this version" was a scope misunderstanding; the live source prevails |
| 1.4.0-2 | N-6 | `webListen()` success path had zero coverage | ✅ Fixed: from `tests/recognize.test.js:414`, 17 → 28 cases |
| 1.4.0-2 | N-7 | Desktop had zero microphone permission | ✅ Fixed: `main.rs:1924` `.on_permission_request` + `permission_response()`; upstream tauri/wry source evidence confirms Linux Default=Deny, so giving Allow on both sides is correct (no microphone entry in `capabilities` is the correct state) |
| 1.4.0-2 | N-8 | Tests could silently skip | ✅ Mainly fixed: `build.yml:98-105` installs jsdom, `run.sh:124-140` skip gate, locally verified exit 1 when jsdom missing; residual global exemption flaw see M-4 |
| 1.4.0-2 | N-9 | duration not pinned / sessionId loose | 🟡 **Partially fixed**: `server.js:1156` `clampInt(p.duration,1,15,6)` still allows 1–15, not pinned to the measured rule of 6; sessionId regex is still `[0-9a-fA-F-]{8,64}`. Untouched this version, carried over |
| 1.4.0-2 | N-10 | Historical log fragments remain forever | ✅ Fixed (see M-4 above) |
| 1.4.0-2 | N-12 | English docs missing | ✅ 2/3 fixed: `README_en.md:292` recognition row added; numbers still drift (M-5/L-4) |
| 1.4.0-2 | N-13/N-14 | Stale comments / outdated JSDoc | ✅ Fixed |
| 1.4.0-2 | N-15 | `available()` does not check the submission path | ❌ **Unfixed (frontend side)**: `recognize.js:101-116` still checks only the engine/capture, not `Netease.mode` |
| 1.4.0-2 | N-16/M-3 | UpdateChecker 302 Location | ✅ Fixed: `openHttps()` dual-hop validation |
| 1.4.0-2 | N-17 | onDestroy deny gate | ✅ Fixed |
| 1.4.1 itself | New `album_detail`/`artist_detail` three-platform chain | ✅ All four sides present (`app/js/netease.js:580/605`, `server.js:1027/1032`, `netease.rs:751/760`, `NeteaseClient.java:599/609`); checker auto-discovers them, no hand-maintained list to drift |

### 5.2 Still unfixed this version (already recorded in this report, not expanded again)

- **N-4** → M-1 (busy closure)
- **M-11 recurrence** → M-5 / L-4 (doc numbers)
- **N-8 residual** → M-4 (global skip exemption)
- **N-15** → unfixed (frontend side, no separate item; recommend handling next version)
- **N-9 partially fixed** → carried over (duration not pinned to 6)

---

## 6. Items rechecked as "not problems" (avoid re-investigating next time)

| Item | Conclusion | Evidence |
|---|---|---|
| Authenticity of the six claimed 1.4.1 improvements | ✅ Essentially all landed | Opaque-first lyric window + shadow scaled to font size, Linux no-compositor fallback, detail descriptions (skeleton + isConnected + textContent), titlebar alignment (**has the H-1 defect**), build-time syntax self-check, comment load-more — see H-1 and section 5.1 item by item |
| Comment pagination correctness | ✅ Correct | `app.js:4985` resets `_cmtPage` on open, `:5111` loadMore, `:5128` key+offset double check prevents cross-song contamination, `:5148` empty array converges total to prevent a dead loop, `:5199` rebinds button; all three platforms' comments carry offset; covered by `release-1.4.1.test.js:644` |
| Detail-panel XSS defense | ✅ Correct | `fillAlbum`/`fillArtist` use only `textContent`/`createTextNode`/`esc()`; upstream arbitrary text never goes into `innerHTML`; H-2 is "translation", not injection |
| id path-traversal protection | ✅ Correct | frontend `netease.js:576/602` + server `:1027/1032` + Rust `:751/760` + Java `:599/609` all validate with `^\d+$` / `is_ascii_digit()`; `assertSafePath`/`is_safe_upstream_path` as backstop (guard gap see M-6) |
| Version criteria consistency | ✅ Correct | `version.json` 1.4.1/141, all 8 copies consistent; `version-facts.js --assert` green, `--verify-path` exit-code tri-state (0/1/2) confirmed by mutation test |
| Three-platform command name and path consistency | ✅ Correct | `check-manifest-consistency.js` sections A~K all green, all 23 frontend commands covered on all three platforms; counts of 25 vs 23 frontend commands are different scopes (2 backend-only), no error |
| Three frontend artifact drift | ✅ No drift | `app/`, `desktop/dist/`, `android assets/www/` app.js have identical md5 (`fdc3f56d…`) |
| Three-platform translation consistency | ✅ Consistent (corrects the previous version's conclusion) | See section 5.1 H-4 row; Java and frontend now both use Playback/Next track/Previous track |
| N-5 Rust response body limit | ✅ Truly fixed (corrects a reviewer conclusion) | See section 5.1 N-5 row |
| `version-facts.js --verify-path` with multi-field copies | ✅ Correct | `:333-344` `if (r.ok) continue` reports only inconsistent fields; the reviewer's first draft suspected a problem and withdrew it after measurement |
| `sync-version.sh` `_rc` handling | ✅ Correct | under `set -euo pipefail`, `cmd || var=$?` does not trigger errexit; the writing is correct |
| Recognition button re-entry guard | ✅ Correct | `app.js:6146/6156` busy + disabled + loading; repeated taps within 6 seconds are swallowed (N-4 is a state split after permission loss, not this) |
| `daemon` / exported components / FileProvider | ✅ No problem | service/provider all `exported=false`; update install uses `content://` + FLAG_GRANT_READ_URI_PERMISSION |

---

## 7. Fix-priority recommendations

| Priority | Items | Reason |
|---|---|---|
| **P0 (must fix in the next version)** | H-1, H-2 | Unclickable desktop window buttons are a functional failure; translated remote data in the detail panel is the third recurrence of an old defect and pollutes four fields at once |
| **P1 (must fix before release)** | M-4, M-1, M-3, M-5 | Global skip exemption lets critical tests escape again; split busy state means taps do nothing; missing entries make the detail panel half English half Chinese; doc numbers drift for three versions straight |
| **P2 (next iteration)** | M-2, M-6, M-7, M-8, L-1, L-2 | Guardrail precision and test coverage, dead color code cleanup, date format, CI dependency version pinning |
| **P3 (tech debt / awaiting evidence)** | L-3, L-4, L-5, W-1, W-2 | macOS build capability, English doc governance, checker frontend-call diff, two items awaiting real-device evidence |

> **One line for the maintainer**: 1.4.1's code quality is already high; the remaining issues are not about "whether the feature was written" but about **three things** — ① whether a claimed effect covers the default state (H-1 measured the player page open state and missed the collapsed state); ② whether a new data container was placed on the remote-data pruning list (H-2's three recurrences prove manual maintenance is unsustainable — use a shared wrapper + meta-test); ③ whether the guardrail itself was bypassed by an exemption hole (M-4's global switch makes N-8's defense nominal whenever the condition triggers). When fixing H-1, fix M-2's clamp too; when fixing H-2, fix M-4's skip gate too — otherwise it will all happen again.

---

## 8. Reviewer and evidence notes

- **Reviewers**: 4 independent-context reviewers in parallel — frontend `fe-audit` / desktop `desktop-audit` / Android + build CI `android-audit` / tests-guardrails-docs `tests-docs-audit`. Their detailed reports are at `.dsh/review_fe_141.md` (294 lines), `.dsh/review_desktop_141.md` (239 lines), `.dsh/review_android_build_141.md` (358 lines), `.dsh/review_tests_docs_141.md`; the team lead's recheck notes are at `.dsh/lead_findings_141.md`, all available for item-by-item tracing. The team lead made **on-site adjudication corrections** to reviewer conclusions (H-4 translation drift already fixed, N-5 already fixed — both reviewers had repeated stale previous-version conclusions), withdrew one invalid M-7 from its own draft (the checker mutation "false positive" was actually an invalid input using a command name with uppercase letters; a valid-name mutation shows no false positive), and made a mathematical correction to the relayed hsl2rgb report (L-1); all are noted in the body.
- **Local measurement list**: `node scripts/check-manifest-consistency.js` all green; `bash tests/run.sh` → tests=327 / pass=319 / fail=0 / skipped=8, with `RIPPLE_ALLOW_SKIP=1` reproducing the global exemption's exit 0; `node scripts/version-facts.js --assert` 8 copies consistent; headless Chrome reproducing H-1 (top=720px / winH=673); jsdom reproducing H-2 and M-3 (jsdom itself installed under `/tmp`, 8 skips because jsdom is missing locally); real en.js dictionary used to replicate `T()` and verify its hit surface; 3 mutation tests (delete Java id check → 19/19 green; change Rust command name to the valid `album_detail_x` → checker reports only two normal missing-implementation errors, no false positive; change sw.js CACHE → `--verify-path` correctly turns red); `hsl2rgb` compared at 13 representative hues plus 10,000 random pairs; md5 of three frontend artifacts; Rust `#[test]` count 38.
- **Unverified items**: Java layer (no JDK/SDK), full DOM callback layer (no jsdom, CI installs it), Windows / macOS real-device behavior (local machine is Linux) — all are source-level analysis or environment-limited; conclusions involving framework behavior were all verified by reading upstream sources or marked as missing evidence, with no guesswork.
- **Repository was not modified by this review**: all mutation tests ran on copies under `/tmp`, jsdom was installed under `/tmp`, and `git status` was empty before and after the review.

（End of file）
