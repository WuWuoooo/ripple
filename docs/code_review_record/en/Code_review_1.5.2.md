# Ripple Code Review Report · 1.5.2

- **Subject**: repository root, git branch `main`, HEAD `b247b22` (`feat(1.5.2): experience improvements + five rounds of rework`), version 1.5.2 (versionCode 152). Working tree clean, no uncommitted changes.
- **Review date**: 2026-12-09.
- **Review focus** (user-specified): **① code logic / errors ② user-experience impact ③ whether last version's issues were fixed ④ other issues**; every item includes **reproduction steps + precise file:line + fix suggestion**, with side effects called out separately.
- **Baseline**: `git diff 71d6409..HEAD` (1.5.1 → 1.5.2, 22 files, +5218/−147, the cumulative result of all 1.5.2 commits, main commit `b247b22`); full 1.5.2 CHANGELOG technical notes (lines 18–694); item-by-item re-check of `docs/code_review_record/zh/代码审查_1.5.0.md` (16 items); verification of fixes claimed by the 1.5.1 perf commit `71d6409`.
- **Scope**:
  - Frontend `app/`: `player.js` (~1987 lines / 96.9KB), `app.js` (~12687 lines / 594.9KB), `store.js` (1139 lines), `i18n.js`, `lang/en.js`, `sw.js`, `index.html`, `base.css`/`components.css`/`layouts.css`/`responsive.css`
  - Android: `android/app/src/main/java/com/ripple/app/*.java` (`UpdateChecker.java` +191 lines, `HttpBridge.java` +20 lines, `CrashLog.java`, `RippleApp.java`), `build.gradle`, `android/build-apk.sh`, `scripts/version-facts.js`
  - Desktop `desktop/src-tauri/`: `Cargo.toml`/`Cargo.lock`/`tauri.conf.json` (version bump only this release)
  - Server / tests / docs: `server.js`, `tests/*.test.js` (28 files, 555 tests), `tests/run.sh`, `.github/workflows/build.yml`, bilingual CHANGELOGs, both maintainer handbooks
- **Method**:
  1. **5 independent-context reviewers in parallel** (player/silence, UI/accordion/CSS, store/persistence, Android/build, tests/CI/last-version re-check), each told to read the 1.5.0 report first to avoid duplicates and to give file:line + reproduction + mechanism + fix + side effects for every finding; raw reports at `.dsh/review_152_{audio,ui,store,android,tests}.md`.
  2. **Lead personally re-verified the highest-risk findings against source and ran reproducible experiments**:
     - Full suite `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh` → unloaded machine `tests=555 skipped=0 EXIT=0`; under parallel load `EXIT=1`, sole failure `accordion-collapse-height:291` (2/2 green when run alone).
     - `node` reproduction of **A-1 AbortError state machine**: 31 `play()` calls, `giveUp=0`, confirming infinite retry.
     - `node` reproduction of **S-1 corrupt save**: only literal `"null"` throws `TypeError`; all other JSON primitives safe.
     - jsdom with real `i18n.js`+`en.js` reproduction of **U-1**: all five English `.lbl` translated, `GROUP_FOLD` Chinese match hits 0.
     - `grep`/`sed` verification of **T-3/T-4/T-5** number contradictions (514 vs 541, 47 vs 60/24, new file has 39 but claims 41).
- **Local environment limits**: no Android SDK / real-device WebView → Java layer and WebAudio "tainted-silence" behavior are source-level analysis + static evidence; `cargo` version insufficient and `/sdcard` noexec → Rust layer version-check only. All device-related conclusions state their trigger conditions.
- **The repository was not modified by this review**: all reproduction/mutation scripts are in `/tmp` (`/tmp/ripple_mut`, `/tmp/verify_abort_retry.js`, `/tmp/review152_store_probe*.js`), `git status` unchanged before and after; reports written only to `.dsh/` and `docs/code_review_record/`.

---

## 0. Executive Summary

1.5.2 is a release with **clear goals, exceptionally detailed comments, and a large test increment**: the five/six rounds of silence rework really fixed most root causes (stuck-fade timer, AudioContext suspension, muted leak, stale source URL, the first form of EQ misreporting); the settings accordion, in-place parameter preview, playlist snapshot, and download retry shell are all real features. Versions are consistent across 8 places (`version.json`/`version.js`/`sw.js`/Gradle/Tauri), signing/permissions/JS-bridge contracts have no regressions, and all 555 tests pass on an unloaded machine.

**However, the core finding of this round is highly homologous with 1.5.0's "the guardrail itself is fake"**: it lands exactly **inside the "silence fix" the owner cares most about** — the "retry only once" protection is completely broken (infinite retry every 120ms), the "unknown-CDN bypass" fix makes online audio effects deterministically dead when combined with the early-return, the "fix misreporting" change creates a new misreport in the opposite direction, and the "download stuck auto-retry" watchdog never aborts the connection. These are **not legacy issues but defects in this version's own newly written code**, and 1.5.2's new tests only assert source-code strings, so they cannot detect any of them. Two more high-value findings: in the English UI, 1.5.2's group folding fails 100% of the time (U-1, the 2nd manifestation of the same class as 1.5.0 H-1), and fixing log-path overflow by adding global `nowrap` truncates a batch of English subtitles (U-8).

| Severity | Count | IDs |
|---|---|---|
| blocker | 1 | A-1 |
| high | 7 | A-2, A-3, U-1, U-8, T-1, T-2, D-1 |
| medium | 18 | A-4, A-5, A-6, U-2, U-3, U-5, U-6, S-1, S-2, D-2, D-3, D-4, D-5, T-3, T-4, T-5, T-6, T-7 |
| low | 12 | A-7, A-8, U-4, U-7, U-9, S-4, S-6, S-7, D-6, D-7, T-8, T-9 |
| **Total** | **38** | (41 raw; S-3 merged into D-1, S-5 into D-4, U-10 moved to the re-check table) |

> **The four most noteworthy this round** (all independently reproduced by the Lead):
> 1. **A-1 (blocker)**: AbortError "retry only once" protection fails → infinite retry every 120ms, give-up branch unreachable.
> 2. **U-1 (high)**: On first launch in English, all five low-frequency settings groups fail to fold — logic judges by visible Chinese text, but `GROUP_FOLD` can't match the already-translated `.lbl`. Same class as 1.5.0 H-1, missed by earlier reviews because tests only check source strings, not real DOM.
> 3. **D-1 (high)**: The download "stall watchdog" only sets a flag, never `abort()`s the connection, and its criterion can't catch "1 byte per 29s" trickle — the user-reported "download stuck" still hangs in both typical forms. Android version of 1.5.0 H-2's "structurally impossible-to-go-red assertion".
> 4. **T-1 (high)**: 1.5.0 H-1's product fix is correct, but all three tests guarding it are fake-green — revert the fix and e2e + meta + source-level tests all stay green.

> **One line for the maintainer**: 1.5.2 treated "adding a guardrail" as "fixing the problem". Five of the seven high findings this round are either new defects introduced by the fix itself or fake-green guardrails — exactly the same root pattern as 1.5.0. Recommend making "mutation must faithfully restore the old form AND cover state-machine semantics" a hard release gate, and doing a repo-wide sweep for "logic judged by visible text" (U-1 is manifestation #2).

---

## 1. Blocker (1)

### A-1 [blocker] AbortError "retry only once" protection fails → infinite retry every 120ms, give-up branch unreachable

**Conclusion**: Round 5③ claimed "retry only once, avoid an infinite loop", but the `setTimeout` resets `_abortRetried` to `false` before calling `play()` again, so as long as the element stays not-alive it retries forever — the "already retried" state is wiped the instant the retry is launched.

**Precise locations** (grep-verified, real line numbers at HEAD `b247b22`):

| File | Line | Role |
|---|---|---|
| `app/js/player.js` | `:1469` | `if (this._abortRetried) {` — give-up decision (only entered when true) |
| `app/js/player.js` | `:1471` | give-up branch sets `this._abortRetried = false;` |
| `app/js/player.js` | `:1479` | `this._abortRetried = true;` — mark "retried" |
| `app/js/player.js` | `:1480-1483` | `setTimeout(() => { this._abortRetried = false; this.play(); }, 120);` — **bug: reset before play** |
| `app/js/player.js` | `:153 / :1335` | init / `load()` reset to false |

**Reproduction**:

1. Node reproduction (Lead ran independently, script `/tmp/verify_abort_retry.js`): simulate an element that stays not-alive (reloaded by `load()`/system stutter, `play()` keeps throwing AbortError), copying the 1469–1484 state machine verbatim.
2. Output: `playCount=31, giveUpCount=0` (stopped only at the artificial cap of 30), `giveUp` always 0 → give-up branch unreachable → infinite retry.
3. Browser: enable EQ, play an online track, stutter → `load()`'s `play()` races `tryOnlineGraph()`'s `el.load()` → `play()` rejects with AbortError → if `el.paused && currentTime===0` (common after reload) → `alive=false` (`:1453`) → retry branch, replaying every 120ms, never `sourcefail`. The software log shows `play() aborted (element not playing), retry once` dozens or hundreds of times in a row.

**Root cause**: `_abortRetried` is meant to be a persistent cross-retry marker "this track has already retried once". But the `setTimeout` callback at line 1481 executes `this._abortRetried = false` before `this.play()`, clearing it. The replay throws AbortError again → `_abortRetried` is false again → set true again → schedule another timer and reset again. The give-up branch is only reachable if two AbortErrors occur **without** passing through the setTimeout, but the normal retry path always passes through it, so it is effectively unreachable. Directly contradicts CHANGELOG lines 409–410 ("retry only once, avoid an infinite loop").

**Fix**: don't reset the marker inside the timer; keep the "retried" state until give-up or the next `load()` (which already resets at `:1335`):

```js
// delete line 1481: this._abortRetried = false;
this._abortRetried = true;
setTimeout(() => { this.play(); }, 120);  // marker stays true; second AbortError hits give-up
```

More robust: bind a retry object to the track id (`this._abortRetryFor = this.track.id`), check `if (this._abortRetryFor === this.track.id)` at `play()` entry to avoid an old retry landing on a new track (see A-5), and set `this._abortRetryFor = null` after give-up.

**Side effects**: after the fix each track retries at most once; "retry once then fail → sourcefail skip" is the intended contract. Verify the app-side `sourcefail` (skip to next) isn't too aggressive on transient stutter; consider making the give-up branch "emit state false + wait for user gesture" instead of direct sourcefail.

**Last-version status**: **Newly introduced**. 1.5.1's `play()` catch had no AbortError branch at all (everything went through the `notAllowed` split), so there was no retry loop; this is a defect in 1.5.2's own round-5③ code. 1.5.2's new test only verifies "AbortError is recognized", **none cover retry-count semantics**, so it escaped.

---

## 2. High (7)

### A-2 [high] "Unknown CDN → elC" is a conditional fix: srcNodeA early-return means new hosts are never probed, so after takeover all online tracks permanently use elC and EQ/normalize are deterministically dead

**Locations**: `app/js/player.js:225` (`_pickEl` routing), `:241-250` (`_hostCorsConfirmed`, cache-only), `:424-457` (`tryOnlineGraph` `srcNodeA` early-return), `:364` (only `_probeCors` cache write), `:832` (`_applyOnlineCrossOrigin` hard constraint), `app/js/app.js:4439-4446` (EQ panel copy).

**Reproduction**:

1. Enable EQ (`eq != off`), play online track A on a host already confirmed true in `_corsHosts` (e.g. m801) → `tryOnlineGraph()` builds the full graph, `srcNodeA` is assigned (`:716`), elA is permanently taken over.
2. Switch to online track B on a different host (e.g. m804, not in cache) → `_pickEl()` line 225: `srcNodeA` non-empty and `_hostCorsConfirmed` false → returns elC.
3. `tryOnlineGraph(B)` (`:1363`) → line 424 `if (this.srcNodeA)` hits → sets `_onlineGraphOK=true` → returns true, **without `_probeCors('m804')`**.
4. m804 never enters the cache → from track 2 on, all unknown-host tracks go to elC; elC isn't in the audio graph → EQ/normalize permanently fail on online tracks.

**Root cause**: the fix makes "CORS confirmed" the admission condition for elA but provides no path to turn an unconfirmed host into a confirmed one — the only writer `_probeCors()` is short-circuited by the `srcNodeA` early-return. This is a **negative interaction** between two 1.5.2 fixes (round-6 elC bypass + round-5⑨ early-return status sync): each is reasonable alone, but together they lock online audio effects to "the host of the first graph build". CHANGELOG lines 575–577 understate the cost as "a few tracks lose effects" when it's actually "all new-host tracks after takeover lose effects".

**Fix**: let the `srcNodeA` early-return **not block probing** — even when taken over, run `_probeCors()` for the new host and write the cache; the probe's purpose is no longer "decide whether to build a graph" (takeover is a fact) but "decide whether this track can safely use elA". Decouple "graph decision" from "routing decision":

```js
if (this.srcNodeA) {
  const host = new URL(t.src, location.href).host;
  if (this._corsHosts.get(host) === undefined) {
    this._probeCors(t.src).then(() => this._afterGraphChange());
  }
  return true; // status sync see A-3
}
```

More fundamental: if elC tracks must also have effects, abandon the "elA exclusive takeover" assumption — build a separate audio graph for elC, otherwise "online track + unknown CDN + effects" is structurally impossible.

**Side effects**: reintroduces the up-to-6s first-probe window (CHANGELOG lines 783–784 deliberately accepted "first track lags one beat"). If probing happens in the background without changing the current track's route, there's no perceptible delay and it takes effect from the next track.

**Last-version status**: **Partial fix + newly introduced negative interaction**. The elC bypass genuinely fixed the old "unknown CDN silent after takeover", but combined with the early-return it introduced "online effects permanently dead".

---

### A-3 [high] srcNodeA early-return sets `_onlineGraphOK=true`, making the panel claim "effects active" for a track that never entered the graph (fix direction reversed)

**Locations**: `app/js/player.js:424-457` (esp. `:453-455`), `:764-768` (`eqUsable`), `:1050-1054` (`normalizeUsable`); `app/js/app.js:4439-4446` (EQ panel), `:6762/6781` (normalize panel).

**Reproduction** (same sequence as A-2, watch the panel):

1. Enable EQ, play m801 track A, graph built, `srcNodeA` non-empty → panel "active" (correct).
2. Switch to m804 track B → `_pickEl()` routes to elC, `load()` line 1254 clears `_onlineGraphOK=false` and emits graph event (panel flashes "not supported").
3. `tryOnlineGraph(B)` line 424 early-return → line 453 sets `_onlineGraphOK` back to **true** → emits graph event.
4. Panel redraws "EQ active (WebAudio filter chain)" / "enabled · smoothing loudness".
5. Actually B plays direct through elC, never passing through filters/analyser. Raising EQ bands produces **no audible change**, but the UI insists it's active.

**Root cause**: `srcNodeA` is an **element-level** fact (elA was once taken over); `_onlineGraphOK` is a **track-level** current state (is the current track actually output through the graph). Round 5⑨ equated them: if elA was ever taken over, the current track is assumed to be in the graph — false when `_pickEl()` routes the current track to elC. The 1.5.2 diff introduced A-2 (route to elC) and A-3 (early-return writes true) without aligning their boundary conditions.

**Fix**: only write true in the early-return when the current track is actually on elA and the host CORS is confirmed:

```js
if (this.srcNodeA) {
  const ok = this.el === this.elA && this._hostCorsConfirmed(t.src);
  if (this._onlineGraphOK !== ok) { this._onlineGraphOK = ok; this._afterGraphChange(); }
  return ok;
}
```

More fundamental: `eqUsable()`/`normalizeUsable()` for online sources should directly read "current element is elA && srcNodeA non-empty && this track actually fed into the graph", not rely on a boolean reused across tracks.

**Side effects**: elC tracks will honestly display "not active" — exactly the honesty CHANGELOG lines 571–573 claim, so this is delivering on the promise. Cost: users see more "not active" notices, but that's the truth.

**Last-version status**: **Newly introduced**. 1.5.1's early-return was a bare `return true`, never wrote `_onlineGraphOK` (panel showed "not supported" from track 2 on — conservative misreport); 1.5.2 changed it to write true, becoming a reverse misreport on the elC path. Note this is a different mechanism from 1.5.0 M-4 (that was inconsistent criteria, genuinely fixed; A-3 is a newly introduced negative interaction).

---

### U-1 [high] First launch in English: all five low-frequency settings groups fail to fold

**Locations**: `app/js/app.js:9345` (`isDesktop` then `if (isDesktop) return;`), `:9354` (`const name = (lbl.textContent || '').trim();` ← already translated), `:9355` (`if (GROUP_FOLD.indexOf(name) < 0) return;`), `:9299` nearby (`GROUP_FOLD = ['歌词','通知与后台','网易云','存储','关于']`); `app/index.html:482/566/656/691/714` (five `.lbl` Chinese originals); `app/js/lang/en.js:98/110/125/159/176/189/199` (English entries); `app/js/i18n.js:820-830` (`boot()` translates the whole page before app.js); `tests/release-1.5.2.test.js:647-667` (only source-string assertions, no DOM).

**Reproduction** (Lead reproduced independently with jsdom loading real `i18n.js`+`en.js`):

1. jsdom loads five `.set-group`, each with `.lbl` (Chinese original) + `.set-card`.
2. `localStorage['ripple.state.v1'] = JSON.stringify({settings:{lang:'en'}})`.
3. Load in real order: `eval(i18n.js)` → `eval(lang/en.js)`, then `I18n.setLang('en', true)` to simulate `applyLangSetting()`.
4. Read `.lbl` → `["Lyrics","Notifications & background","NetEase Cloud","Storage","About"]`.
5. Filter with the source's Chinese `GROUP_FOLD` → **0 hits** (the same script hits 5 in Chinese state).
6. Browser console: `document.querySelectorAll('[data-page="settings"] .grp-head').length` expects 5, English state gets 0.
7. Real-device path: switch app language to English → fully quit → relaunch → settings → all five low-frequency groups are wide open; 1.5.2's "settings folded away" experience does not exist for English users.

**Root cause**: i18n's `boot()` replaces the whole page's Chinese text during the synchronous `<script>` execution of `i18n.js`, so by the time `bindGroupAccordion()` runs, `.lbl.textContent` is English, while `GROUP_FOLD` is a hard-coded Chinese array — `indexOf` never matches, `grp._grpBound` is never set, and no fold head/`.grp-body` is inserted. Same class as 1.5.0 H-1 (new DOM writing remote data missing SKIP_SEL) — here it breaks functionality rather than display. **Earlier reviews missed it because tests only check source strings, not real DOM; all 47 "mutation-verified" guards staying green can't catch it.**

**Fix**:

1. **Recommended**: add stable markers to the five `.set-group` in `app/index.html` (e.g. `data-grp-fold="lyrics|notify|netease|storage|about"`), change `GROUP_FOLD` to an English key array, match via `grp.dataset.grpFold`, eliminating dependence on visible text entirely.
2. Fallback: reverse-map with `I18n.T(name)` or read `.lbl.__i18nSrc` — but both still depend on i18n internals.
3. Add a **real DOM test**: jsdom loads `index.html`+i18n+en, sets `lang=en`, runs `bindGroupAccordion`, asserts `.grp-head` count = 5; then mutate `GROUP_FOLD` back to Chinese matching and require the test to go red.

**Side effects**: data attributes require 5 HTML edits; the `__i18nSrc` approach breaks again if i18n refactors field names. The test needs jsdom (repo already has the `RIPPLE_JSDOM` mechanism).

**Last-version status**: **Newly introduced** (1.5.2's group-folding feature). Manifestation #2 of the same class as 1.5.0 H-1.

---

### U-8 [high] Global nowrap + ellipsis truncates English subtitles — fixing one overflow creates a batch of new ones

**Locations**: `app/css/base.css:1933-1934` (`.set-row .tx span,.grp-head .tx span{... width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` ← global nowrap), `:1949-1950` (rtl fallback only for log rows); `app/index.html:317` (MP3/FLAC… support), `:718` (`#logHint`); `app/js/lang/en.js:95/201` (long English translations); `tests/release-1.5.2.test.js:1532` nearby (only CSS strings).

**Reproduction**:

1. Switch to English, open settings → "About" group (wide open due to U-1) → look at the "Import music from phone" subtitle.
2. Chinese 23 chars originally wrapped to two lines; the English `Supports MP3 / FLAC / M4A / WAV / OGG, saved on this device` (60+ chars), with `.tx` usable width ~240px at 10px font, doesn't fit — `saved on this device` is cut.
3. "Sign in to NetEase Cloud": English `Sign in to play member tracks and sync Liked Songs and Daily Picks` (66 chars) → the whole tail is invisible.
4. Browser check: `[...document.querySelectorAll('[data-page="settings"] .set-row .tx span')].filter(e=>e.scrollWidth>e.clientWidth)` → many in English, basically 0 in Chinese. No `title` on hover, nothing on tap — information is permanently lost.

**Root cause**: while fixing log-path overflow, "subtitle" was uniformly defined as "single-line description", assuming subtitles are short. But English translations average 2–3× Chinese length, and the repo has no "translation length cap" or "overflow fallback" guardrail. `.tx`'s `min-width:0` only lets the flex child shrink; nowrap + ellipsis is what actually truncates — good for log rows (a dialog shows the full text), pure loss for ordinary subtitles (no other way to view them).

**Fix**:

1. Scope nowrap+ellipsis **to log rows only**: `#logHint, .set-row .tx span.path { ... }`; restore natural wrapping for ordinary `.set-row .tx span`.
2. Or keep global nowrap but give every potentially overflowing span a `title`; more thorough is an i18n meta-assert "no nowrap when translation > 2× Chinese".
3. The log row is being changed to show only the file name (`app.js:11697`), so global truncation is no longer needed to rescue it.

**Side effects**: restoring wrap adds ~1 line (15px) to a few cards, making settings slightly taller — still better than information loss. If log rows lose the `path` class they lose rtl truncation, so keep the `#logHint` selector.

**Last-version status**: **Newly introduced** (1.5.2 round-6 log-overflow fix).

---

### T-1 [high] H-1's three regression guards are all fake-green: revert the fix and e2e + meta + source-level tests all stay green

**Locations**: product fix `app/js/app.js:5705-5706` (`setMaybeRemoteText($('#cmtReplyUser'), ...)`); fake-green ① `tests/i18n-skip-sel.test.js:344-350` (e2e itself calls `who.setAttribute('data-i18n-skip','')`, never invokes product code); ② `:460-467/476-496` (variable form only counted into `varTargets`, no `_wouldTranslate` judgment); ③ `:132-137` (window hits `setMaybeRemoteText` inside an explanatory comment and passes).

**Reproduction** (tests-reviewer mutation in `/tmp/ripple_mut`):

```bash
cd /tmp/ripple_mut
# revert H-1 fix to the 1.5.0 bare textContent form
python3 - <<'PY'
p='app/js/app.js'; s=open(p,encoding='utf-8').read()
old="""      setMaybeRemoteText($('#cmtReplyUser'),
         _cmtReplyTo ? _cmtReplyTo.user : '', !!_cmtReplyTo);"""
new="""      { const who = $('#cmtReplyUser'); if (who) who.textContent = _cmtReplyTo ? _cmtReplyTo.user : ''; }"""
assert old in s
open(p,'w',encoding='utf-8').write(s.replace(old,new,1))
PY
node --test --test-name-pattern='H-1' tests/i18n-skip-sel.test.js
# measured: ℹ tests 2 / pass 2 / fail 0 ← should be red, stays green
```

Lead re-verified all three fake-green structures in source: e2e line 345 sets the skip attribute itself (test manufactures data, doesn't verify the product path); the meta test's `reVar` matches only feed `varTargets` counts, and the reverted form is the variable form `who.textContent`, bypassing every judgment; the source-level window hits the keyword in the comment "setMaybeRemoteText auto-attaches/detaches", which survives deletion of the product call, so `win.includes(...)` is always true.

**Root cause**: all three tests' criteria are disconnected from real behavior — "looks like a guardrail, actually zero", a same-shape recurrence risk of 1.5.0 H-1, more insidious than H-2 because it happens after "the patch is applied and everything looks normal".

**Fix**: e2e should load real `setCmtReplyTarget()` in jsdom, write the nickname, and assert `#cmtReplyUser` **automatically** gets `data-i18n-skip`; map meta-test variable names to concrete ids (at least explicitly register `who → #cmtReplyUser`) and run `_wouldTranslate()`; strip comments before taking the source window; add a meta-test requiring all three to go red when the H-1 fix is deleted.

**Side effects**: e2e must load full app.js, raising jsdom cost; meta test needs manual registration of variable forms. Benefit: manifestation #6 can finally be caught.

**Last-version status**: H-1 **partially fixed** (product fixed, guardrails ineffective).

---

### T-2 [high] H-3's "140-char check" has no behavior coverage: delete it and the behavior test stays green, only the string meta-test goes red

**Locations**: check at `server.js:981` (`if (codePointLength(rtxt) > 140) throw badRequest(...)`); missing behavior case `tests/release-1.5.0.test.js:1582-1609` (11 `bad()` cases, none overlong); string guard `:1628`.

**Reproduction** (mutation in `/tmp/ripple_mut`):

```bash
cd /tmp/ripple_mut
python3 - <<'PY'
p='server.js'; s=open(p,encoding='utf-8').read()
old="  if (codePointLength(rtxt) > 140) throw badRequest('comment_reply: 最多 140 字');"
assert old in s
open(p,'w',encoding='utf-8').write(s.replace(old,'  /* MUTATED */',1))
PY
node --test --test-name-pattern='H-3 server 的 comment_floor' tests/release-1.5.0.test.js
# measured pass 1 / fail 0 ← behavior test fake-green
node --test --test-name-pattern='H-3 变异方向' tests/release-1.5.0.test.js
# measured fail 1 ← only the source-string meta-test goes red
```

**Root cause**: the 11 `bad()` cases cover threadId/parentCommentId/commentId/empty content/limit, but not "'x'.repeat(141) must throw badRequest". The meta-test is source-string checking, one layer removed from behavior.

**Fix**: add to the comment_reply section at `:1591-1595`:

```js
bad(srv.validateCommentReply, {
  threadId: 'R_SO_4_1', commentId: '1', content: '😀'.repeat(141),
}, 'comment_reply exceeds 140 code points');
```

Plus a positive assertion that exactly 140 code points pass (linked to 1.5.0 M-1's emoji criterion).

**Side effects**: none, pure test input.

**Last-version status**: H-3 **partially fixed** (the other 10 checks have behavior coverage and go red under mutation; the 140-char one doesn't).

---

### D-1 [high] The stall watchdog only sets a flag, never interrupts the connection — the "download stuck" core fix is ineffective in both typical stuck forms

(Note: store-reviewer's independently found S-3 is the same issue, merged here with the more complete Android-side analysis.)

**Locations** (grep-verified): `android/app/src/main/java/com/ripple/app/UpdateChecker.java:412-433` (watchdog thread, only `stalled.set(true); break`), `:496-524` (read loop + post-loop `if (stalled.get())`), `:302/402-406` (comments explicitly say "actively abort the connection" / "use abort() not disconnect()" — `grep -n abort` finds only 3 **comment** lines, 0 calls), `:273` (`setReadTimeout(30000)` is the only real timeout).

**Reproduction**:

1. Device: any Android 24+ (vivo V2425A / Android 17 most likely, aggressive battery policies suspend long connections); point the download URL at a controllable slow source via Charles/Fiddler/nginx rate-limit proxy.
2. **Case A (pure hang)**: server sends headers only, never body, never closes → `in.read(buf)` blocks → after 45s the watchdog (`:417` wakes every 5s) sets `stalled=true` and its thread ends → `read()` still blocks, `setReadTimeout(30s)` may not fire for a "headers present, no body bytes" half-open connection on some ROM/TLS stacks → `stalled` has no second reader → UI sticks at "Downloading 0%", button disabled, permanent hang.
3. **Case B (trickle — exactly the scenario the comment promises to solve)**: server emits 1 byte every 29s → `:504 seen.set(got)` updates each time → watchdog `:420` sees `now != last` and keeps refreshing `lastChangeAt` → `stalled` stays false → download hangs at 1 byte/29s for days.
4. Static evidence: `grep -n 'abort' UpdateChecker.java` returns only 3 comment lines, no `c.abort()` / `future.cancel()` / `socket.setSoTimeout()` / read-thread interrupt.

**Root cause**: the author conflated "detection" with "interruption". The watchdog is a separate daemon thread with no reference to `HttpURLConnection c` (`:412`'s lambda captures only `seen`/`stalled`), so it structurally cannot abort. The flag's only read point (`:520`) sits after the `read()` loop ends normally — but "stuck" precisely means `read()` **won't end normally**. The exception path only works if `read()` itself throws, so the watchdog degrades into "a useless assertion on a download that would finish anyway". The "byte count unchanged" criterion also contradicts the promised "trickle counts as stalled". This is the Android version of 1.5.0 H-2's "structurally impossible-to-go-red assertion"; `tests/release-1.5.2.test.js:612` only asserts `stalled.get()` exists, unable to distinguish "detect" from "interrupt".

**Fix**:

1. Give the watchdog a connection reference and actively interrupt: `AtomicReference<HttpURLConnection>`, call `disconnect()` on stall; or run `read()` in a separate Executor and `Future.cancel(true)`; or hold a `Socket` and `setSoTimeout`.
2. Upgrade the criterion from "byte count unchanged" to a rate window: `Δbytes/Δt < MIN_RATE` (e.g. 512B/45s), plus a total-timeout backstop.
3. Move `stalled.get()` inside the read loop and have the watchdog `throw new IOException(...)` so the retry shell catches it.
4. Update `tests/release-1.5.2.test.js:609-612` to assert the watchdog thread body contains `disconnect()`/`cancel(true)` and to distinguish "abort in a comment" from "abort in code".

**Side effects**: active `disconnect()` leaves a half-written `FileOutputStream` file, requiring D-5 cleanup; a rate criterion may kill legitimately slow 2G networks, so use a conservative threshold and only as a total-timeout backstop. Real-device regression needs a slow proxy on vivo V2425A; static assertions can't replace it.

**Last-version status**: 1.5.1 had no retry or watchdog (one failure = onError). 1.5.2 added both a retry shell (effective) and a watchdog (ineffective); the core "permanent hang" remains in both forms — a **fake fix**.

---

## 3. Medium (18)

### A-4 [medium] `_applyOnlineCrossOrigin` unconditional `want=true` is redundant/conflicting with the elC bypass; `_ensureGraph` assigns the `srcNodeA` marker late on half-success

**Locations**: `app/js/player.js:832` (`if (this.srcNodeA) { want = true; }`), `:844-847` (add/remove crossOrigin), `:625-639` (`_rollbackElA`), `:705-716/718-728` (`_ensureGraph` takeover and marker).

**Analysis**: `_applyOnlineCrossOrigin` unconditionally adds crossOrigin to elA when `srcNodeA` is non-empty, but when a new track's host definitively lacks ACAO, `_pickEl` already routes it to elC and elA never loads it — the "hard constraint" is redundant for elA tracks and ineffective for elC tracks. The real danger is `_ensureGraph` half-success: line 706 `createMediaElementSource` succeeds (element output taken over) but line 716 is where `srcNodeA` is written; if `node.connect(head)` at 712–713 throws, the catch at 728 connects node directly to destination to keep sound, but never sets `srcNodeA` → the element is in fact taken over while the marker is null → `_pickEl`/`_applyOnlineCrossOrigin` think it's not taken over and later remove crossOrigin → **silence**.

**Root cause**: the "fact" of takeover (browser-internal) and the code "marker" (`this.srcNodeA`) are not written atomically; any throw in between desynchronizes them. The entire round-6 fix depends on `srcNodeA` as its criterion, so this window punches through it.

**Fix**: assign `srcNodeA` immediately after `createMediaElementSource()` succeeds (right after line 706), and in the catch's destination fallback (728) also set `srcNodeA = node`. Check `:656`'s early-return under half-success (the direct fallback guarantees sound, so it's fine).

**Side effects**: none, pure correctness.

**Last-version status**: **Legacy + newly introduced dependency**. The half-success desync was a 1.5.0 latent issue; 1.5.2 amplified it from "rare case" to "round-6 fix premise broken".

---

### A-5 [medium] AbortError retry's setTimeout isn't bound to a track and doesn't clear `_pendingPlay`; an old retry can hit a new track

**Locations**: `app/js/player.js:1480-1483` (setTimeout), `:1357` (`if (autoplay) this.play()` in load).

**Reproduction**: trigger an AbortError retry → a 120ms timer is queued → at 100ms the user taps next → `load()` swaps `this.track`/`this.el` → at 120ms `this.play()` runs **on the new track** carrying the old track's `_abortRetried`. Combined with A-1's infinite retry, the old retry chain keeps disturbing the new track: double start, interleaved logs, `state` jitter.

**Root cause**: the async callback lacks a "track identity" check. `_onEnded`/`_fadeTo` both have `if (el !== this.el) return` guards (`:77-79`, `:1682`); only this new setTimeout lacks one.

**Fix**: capture `const intended = this.track;` in the closure and check `if (this.track !== intended) return;` in the callback, and bind the retry to an id (see A-1).

**Side effects**: old retries are discarded after a switch, which matches intuition. The new track has its own `play()` in `load()`, so no lost start.

**Last-version status**: **Newly introduced** (no such setTimeout in 1.5.1).

---

### A-6 [medium] `_recoverStuckFade`'s self-heal criterion can misjudge under WebView frozen-clock jumps

**Locations**: `app/js/player.js:928-943` (`elapsed <= dur*2+200`), `:932` (`performance.now()`), `:1658-1659` (timestamps), `app/js/app.js:8365` (foreground call).

**Reproduction**: play a local track with `settings.fade=0.4`, switch to background at start → WebView `pauseTimers()` freezes setInterval and some kernels slow/pause `performance.now()` in background → return after 30s, if `performance.now()` advanced only a little, `elapsed < 1000ms` → self-heal returns false → `_fading` stays true → `setVolume()` (`:913`) still won't write element volume → **still silent** until the user manually adjusts volume or switches tracks. Reverse: a large clock jump on resume misclassifies a normal fade as stuck, snapping volume to target.

**Root cause**: inferring "timer frozen" from "wall-clock elapsed" assumes wall clock and timer advance together. `pauseTimers()` freezes the task scheduler; most implementations keep `performance.now()` monotonic in background (criterion works), but some kernels/power policies desynchronize them, breaking the criterion. A boundary where the design assumption isn't fully covered by real devices.

**Fix**: add a clock-independent second criterion — record tick execution count or last-tick timestamp; more directly, at `play()` and foreground (`app.js:8365`) **unconditionally** fall back: `if (this._fading) { clearInterval(this._fadeTimer); this._fading = false; this.el.volume = this._targetVol ?? 0.85; }` (these are already "user intends sound" moments, so skipping the fade is acceptable).

**Side effects**: unconditional fallback skips a fade that was in progress when backgrounding — volume snaps to target, consistent with CHANGELOG's "prefer skipping one fade to permanent silence". No functional downside.

**Last-version status**: **Partially fixed** (self-heal mechanism correct, criterion unstable at clock-desync boundary).

---

### U-2 [medium] Marble keyframes generated from track width but not recomputed on rotation/resize

**Locations**: `app/js/app.js:8932-8938` (`accBallKfFor` width-keyed cache), `:8943-8962` (`accBoxPlay`, `:8956` reads `track.clientWidth`), `:8990` (only call, inside `accBindDemo`), `:8813` (`ACC_BALL_N=97`), `app/css/components.css:848` (track width follows row width).

**Reproduction**: portrait (411px) → settings → "Interface" → expand "Animation speed", ball keyframes for ~380px track (hx≈167) → rotate to landscape (~800px), track widens but ball still oscillates ±167px with 200px empty on each side; reverse (wide then narrow) makes ±370px exceed the track and get clipped by `overflow:hidden`. Reopening the same preview doesn't recompute (`accRender` reuses structure) — only a language switch/rebuild does.

**Root cause**: keyframes depend on geometry (`trackW`) but are generated on a one-time "build structure" event. `ACC_BALL_KF_CACHE` caches by width bucket but there's no "width changed → re-run `accBoxPlay`" trigger — the cache is dead.

**Fix**: listen for `resize`/`orientationchange`, re-run `accBoxPlay` when the width bucket changes, with debouncing.

**Side effects**: one animation rebuild on rotation; verify it doesn't interrupt a running preview animation.

**Last-version status**: **Newly introduced** (1.5.2 parameter-preview feature).

---

### U-3 [medium] Glass-card drag: pointercancel/resize can leave displacement out of bounds with no feedback

**Locations**: `app/js/app.js:9084-9205` (`accGlassDrag`), `:9121-9132` (`limits()` margins), `app/css/components.css:754-756`.

**Reproduction**: during a drag, a system gesture interrupts (call/app switch) firing `pointercancel`, or the window resizes mid-drag → the card is clamped using a stale `limits()` result and can stop outside the track; with no explicit `pointercancel` handling, it stays stuck out of bounds until the next drag.

**Root cause**: `onUp` clamping covers normal `pointerup` but not `pointercancel`; resize doesn't re-clamp an already-applied transform.

**Fix**: route `pointercancel` through the same clamp path as `pointerup`; on `resize`, re-clamp already-dragged cards with new `limits()`.

**Side effects**: snapping back on `pointercancel` is intuitive; resize re-clamp must not conflict with an active drag.

**Last-version status**: **Newly introduced** (1.5.2 drag feature).

---

### U-5 [medium] Persistent `will-change:transform` on the glass card plus nested contain/overflow layer cost

**Locations**: `app/css/components.css:754-756` (`.acc-glass-card{...will-change:transform...}` persistent), `:680-681` (`.acc-glass{overflow:hidden}`), `:563` (`.acc-slot{contain:layout paint}`), `app/css/base.css:1880` (`.grp-body{contain:layout paint}`), `app/js/app.js:8723-8751` (`accCollapse` keeps structure on collapse).

**Reproduction**: expand the glass-strength preview → card built, `will-change:transform` always active (not just while dragging) → collapse (1.5.0 keeps structure, only removes `.open`) → card remains in DOM with `will-change` still on → Chrome DevTools → Rendering → "Layer borders" shows a composited layer inside the hidden 0-height `.acc-slot`. Combined with 1.5.0 L-2's glass-lens filter accumulation, layers/filters grow monotonically with use.

**Root cause**: 1.5.0's `accCollapse` deliberately keeps structure to remove collapse stutter; 1.5.2 added a persistent `will-change` to the inner card, turning "cheap hidden node" into "node permanently occupying a composited layer". This contradicts the existing convention at `app.js:8707-8714`/`components.css:569` where `.acc-slot` only gets `will-change` during `.acc-busy`.

**Fix**: move `will-change:transform` from the base `.acc-glass-card` rule into `.acc-glass-card.is-drag` (on only while dragging); or clear glass drag state in `accDispose`.

**Side effects**: first drag frame may promote a layer (~1 frame); verify no perceptible stutter.

**Last-version status**: **Newly introduced** (amplified by 1.5.0's "keep structure on collapse").

---

### U-6 [medium] "Android-only" criterion uses `platform === 'desktop'`, mis-treating desktop PWA / wide tablets as phones

**Locations**: `app/js/app.js:9345` (`const isDesktop = !!(window.RippleNative && window.RippleNative.platform === 'desktop');`), `:9346` (`if (isDesktop) return;`), `:6679` (same criterion in `syncSettingsUI`), `desktop/bridge.js:358` (desktop bridge injects `platform:'desktop'`), `android/.../HttpBridge.java:38-42` (Android bridge deleted the `platform` method), `app/css/responsive.css:277` (`@media (min-width:1180px)` two-column), `tests/release-1.5.2.test.js:741-772` (source-string assertion only).

**Reproduction**: desktop Chrome PWA (no `RippleNative` bridge) → `isDesktop=false` → folding applies; widen to 1400px, settings is a two-column layout with ample space (`responsive.css:277`), but the five groups still fold — exactly the "net loss on desktop" the CHANGELOG itself describes. A 10-inch Android tablet (1280px) WebView has `RippleNative` but no `platform` (Android bridge deleted it) → also folds, though tablet use is closer to desktop.

**Root cause**: the criterion references "is desktop bridge" instead of "is narrow-screen phone". CHANGELOG's reasoning (PWA narrow single-column → folding helps) only holds when the window is actually narrow. The test only checks source strings, locking in a fragile criterion.

**Fix**: `const wide = Math.max(window.innerWidth, window.innerHeight) >= 900; if (isDesktop || wide) return;`, plus a jsdom assertion "no `.grp-head` in wide window".

**Side effects**: large phones in landscape (foldables ~8") also won't fold — which is the intent (wide screens don't need folding). Confirm the 900px threshold with the owner.

**Last-version status**: **Newly introduced**.

---

### S-1 [medium] `load()` has no guard for `JSON.parse` returning `null` → cold-start white screen

**Locations**: `app/js/store.js:553-566` (`JSON.parse` then `saved.settings` directly), `app/js/app.js:80` (`Store.load()` inside `boot()` without try/catch), contrast `app/js/store.js:587` (progress key has `if (prog && typeof prog === 'object')`).

**Reproduction** (Lead reproduced independently with node): set localStorage key `ripple.state.v1` to the string `"null"` (4 chars) → call `Store.load()` → `TypeError: Cannot read properties of null (reading 'settings')` → `boot()` has no try/catch, the whole startup chain breaks, white screen. Control experiment: only `"null"` crashes; `{}`/`[]`/`"x"`/`123`/`garbage` are all safe.

**Root cause**: try/catch only blocks `JSON.parse`'s parse exception, not a successfully parsed legitimate `null`. `JSON.parse('null') === null`, and `null.settings` is a TypeError (unlike `undefined`, but catch already replaces parse failures with `{}` so undefined won't appear here). Legacy code conflated "parse failed" with "parsed to a non-object".

**Fix**: normalize `:554`'s result to an object, same as the progress key: `if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};`; also wrap `Store.load()` in `boot()` with try/catch to fall back to default settings rather than a white screen.

**Side effects**: minimal — downgrades an otherwise-white-screen corrupt save to "settings reset to default". The user loses custom settings in an extreme case, but that's better than the app not opening.

**Last-version status**: **Not introduced this version** (line is outside the diff's 4 hunks, existed in older versions), newly found this round. Low trigger probability (normal `save()` always writes an object; only manual edits/external corruption/abnormal WebView produce literal null), but fatal consequence.

---

### S-2 [medium] Normalize "confirming" still has a residual race: switching tracks during probing swallows the new track's probe with no retry

**Locations**: `app/js/player.js:465` (`_onlineGraphBusy=true`), `:460` (`if (this._onlineGraphBusy) return false;`), `:489/:504` (early-return on track change during probe/reload), `:522-524` (`finally` only clears the flag, no rescan), `:1362-1364` (load-tail, the only automatic trigger), `app/js/app.js:6777-6781` ("confirming" copy condition).

**Reproduction**: enable normalize, play online track A (unprobed host, `_probeCors` takes seconds) → A's `tryOnlineGraph` awaits `_probeCors` (busy=true) → switch to online track B before it returns → `load(B)` calls `tryOnlineGraph(B)`, B hits `:460` busy → returns false, `_onlineGraphOK` stays at the load-reset false → A's probe returns, `:489` sees the track changed → returns false, finally clears busy — but **nothing re-triggers a probe for B** → B shows "confirming…" forever until the user switches again or toggles normalize.

**Root cause**: `_onlineGraphBusy` is a process-wide single lock, but "who holds the lock" and "who needs the result" are two different tracks. On release it only clears the flag, without checking "did the current track lose its probe opportunity because of this lock". A reentrancy lock without "re-do after release" logic.

**Fix**: after clearing busy in `finally`, add self-calibration: `if (this.track && this.track.source === 'online') queueMicrotask(() => this.tryOnlineGraph(this.track).catch(()=>{}));`, and call `_afterGraphChange()` at the `:489/:504` early-returns too.

**Side effects**: one extra Range request when switching during a locked probe (normal single-track cases are blocked by `_onlineGraphTried`/`srcNodeA` early-return, so no increase there) — acceptable.

**Last-version status**: 1.5.0 M-4 genuinely fixed, but this is a third, narrower race root cause (matches the "sometimes" in "normalize sometimes sticks on confirming").

---

### D-2 [Medium-High] Retry shell flattens any Throwable to `String.valueOf(e.getMessage())` — NPE produces a `"null"` message and loses the stack

**Locations**: `UpdateChecker.java:345-348` (`catch (Throwable e) { lastErr = String.valueOf(e.getMessage()); ... }`), `:375-377` (`final String msg = lastErr;` → onError), contrast `:208-210` (check path uses `String.valueOf(e)`, includes class name).

**Reproduction**: make `L10n.t(...)` (`:438`/`:521`) or `:489 c.getContentLength()` throw NPE (no message) under concurrent init → `e.getMessage()==null` → `lastErr="null"` → all three retries take this path → frontend `app.js:11842` shows "Download failed: null (retried 3 times)", and LogBridge has a single line with no stack, so the user can't tell whether check/write/network failed.

**Root cause**: a wide `catch (Throwable)` entry should preserve `e.toString()` and the stack, but it inherited the old habit of "show getMessage() directly to the user". 1.5.2 changed "failure" from one to three occurrences, amplifying how often `null` appears and how hard it is to diagnose; the newly added LogBridge retry log had a chance to fix it and didn't.

**Fix**: `lastErr = e==null ? "unknown" : (e.getMessage()==null||e.getMessage().isEmpty() ? e.toString() : e.getMessage());`; also print the full stack via `StringWriter` into LogBridge; separate UI copy from technical copy.

**Side effects**: UI text gets longer (with exception class name), verify dialog width and i18n entry; ~10–20 more log lines per failure, acceptable for 3 retries.

**Last-version status**: **Inherited unchanged** from 1.5.1, amplified by 1.5.2.

---

### D-3 [Medium] Retry state pushed *before* backoff, no heartbeat during the wait — progress bar resets to zero then sits still for 2s/5s

**Locations**: `UpdateChecker.java:350-368` (`MAIN.post(onRetry)` first, then `Thread.sleep`), `app/js/app.js:11908-11924` (`__rippleUpdateRetry` clears to 0 and changes copy), `:11880-11898` (`__rippleUpdateProgress` only updates on real bytes).

**Reproduction**: simulate a second-attempt failure → `onRetry(2,3,...)` reaches the page, progress 0%, copy "Download interrupted, retrying (2/3)", button "Downloading…" → the next 5 seconds (`:368 attempt==2 ? 5000L`) the screen is completely still: no percentage, no countdown, no spinner. The user feels "it says retrying but nothing moved for 5 seconds" — versus 1.5.1's "stuck", only one extra line of text.

**Root cause**: the author treated "notification" as "feedback", but backoff is the longest pure-wait segment and most needs feedback. Comment `:351-353` says "report before backoff ends so the user immediately sees the app is still moving", but pushing one static line and then never moving again is self-contradictory.

**Fix**: push a countdown every 500ms during backoff (`onRetry(attempt,max,reason,remainingMs)` or `onRetryTick`), or have the frontend start a local CSS animation/countdown on `onRetry`; push "restarting download" when backoff ends.

**Side effects**: more callbacks (up to 14/download); `runJs` already `runOnUiThread`s and swallows exceptions, so structurally safe.

**Last-version status**: 1.5.1 had no `onRetry`; 1.5.2's callback direction is right but feedback timeliness is insufficient.

---

### D-4 [Medium] Failure copy hardcodes "retried 3 times", decoupled from MAX_ATTEMPTS

(Note: store-reviewer's independently found S-5 is the same issue, merged here.)

**Locations**: `app/js/app.js:11842-11843` (`TT('下载失败：{why}（已自动重试 {n} 次）', {..., n: 3})`), `UpdateChecker.java:309` (`MAX_ATTEMPTS=3`, no JS contract), `:369-372` (InterruptedException → possibly only 1 attempt), `HttpBridge.java:709-718` (`onError` passes only msg, no attempt count).

**Reproduction**: on weak network the first attempt fails into 2s backoff → user backs out / system reclaims the process → `Thread.sleep` interrupted, `:371 break` → only 1 attempt → if `onError` still arrives, the dialog says "retried 3 times" though it only tried once. Another: a later version sets `MAX_ATTEMPTS=5`, the frontend still says 3.

**Root cause**: the same semantic constant is written in two places with no single source (this repo already has the mature `version.json` single-source + three-way assertion pattern — the retry count didn't reuse it).

**Fix**: `DownloadCb.onError(String msg, int attempts)`, `HttpBridge.onError` puts the real value in `o.put("attempts", n)`, frontend uses `d.attempts` instead of literal 3; old JS connecting to a new bridge needs `|| 3` fallback.

**Side effects**: cross Java↔JS contract, requires syncing `HttpBridge`/`UpdateChecker`/`app.js`/`en.js`/tests.

**Last-version status**: 1.5.1 had no retry or count copy; 1.5.2 introduced a cross-end constant-drift risk.

---

### D-5 [Medium] No partial-APK cleanup across three retries; last failure leaves a half file and pendingApk may point at an older complete package

**Locations**: `UpdateChecker.java:441-450` (each attempt clears the dir then creates the target file), `:572-579` (finally only interrupts watchdog + closes streams, doesn't delete `dst`), `:546-566` (only validation-failure branches call `dst.delete()`), `HttpBridge.java:702-703/742-749` (`pendingApk` static field, assigned only in onDone, not cleared in onError).

**Reproduction**: all three attempts fail midway → each clears the previous half file then writes a new one, the last failure's finally doesn't delete → `cache/update/Ripple-1.5.3.apk` stays at e.g. 200KB permanently. If the same process previously downloaded a package successfully, `pendingApk` still points at the old File; if the failure dialog's "Download again" is mistaken for "install", `installUpdate` installs the old package (versionCode dropping from 152 or reinstalling the same version). Stronger edge: a content:// URI from a previous onDone is held by an external app; the next round's `:447 f.delete()` makes the URI point at an empty file and the installer reports "parse error".

**Root cause**: the retry shell treats a "single attempt's temp file" as a "download session's persistent artifact", but cleanup is missing in `attemptDownload`'s finally; `pendingApk` spans download sessions (static) with no invalidation. 1.5.2's retries changed failures from 1 to 3, turning a short window into a persistent state.

**Fix**: use a `boolean success` flag in finally and `dst.delete()` if onDone wasn't reached; change "clear the whole directory" to delete only this session's target; `HttpBridge.onError` and `downloadUpdate()` entry both set `pendingApk = null`; `installUpdate()` checks `length() >= 100*1024` and versionCode (`getPackageArchiveInfo`).

**Side effects**: finally-delete races with onDone's `MAIN.post` — the `success` flag must guarantee "don't delete on success", otherwise you delete the valid package just handed to FileProvider (a 1.3.x "message sent but not persisted" class bug).

**Last-version status**: 1.5.1 also left a half file on single failure, but users usually retried immediately (which cleared it); 1.5.2's 3 automatic retries have no "next time", turning a short window into a persistent state.

---

### T-3 [medium] "All 47 new guards mutation-verified" contradicts itself in three places and has fake greens in practice

**Locations**: `CHANGELOG.md:627` ("all 47 new guards mutation-verified"), `:628-688` (Chinese mutation table measured 60 lines, ~58 data rows), `docs/en/CHANGELOG_en.md:475` (also 47), `:476-560` (English table only 24 lines); measured fake greens in T-1 (3) and T-2 (1).

**Reproduction** (Lead verified independently): `sed -n '627,725p' CHANGELOG.md | grep -cE '^\|'` → 61 (incl. header+separator → 58 rows); `sed -n '473,560p' docs/en/CHANGELOG_en.md | grep -cE '^\|'` → 24; `grep -c '^test(' tests/release-1.5.2.test.js` → 39. 8 mutations measured: 6 truly red (H-2, setNormalize, clampTo, chev-down, coerceSettings, threadId), 2 fake-green (H-1, 140-char behavior).

**Root cause**: "47" came from an early draft (1.5.1 said 43) and wasn't recounted after rounds 5/6; the two language tables are maintained separately — Chinese grew to 58 rows, English stalled at 24.

**Fix**: use "39 in the new file + 2 net in release-1.5.0" as the denominator, mark each "mutated / not mutated"; generate both language tables from one source (e.g. `docs/measurements/mutations.json`).

**Side effects**: docs only; making up the unmutated ones is ~10 mutations of work.

**Last-version status**: 1.5.0 M-7 (number contradictions) **recurred**.

---

### T-4 [medium] CHANGELOG attributes all 41 new tests to release-1.5.2.test.js, which actually has 39

**Location**: `CHANGELOG.md:625` ("JS tests 514 → 555 (added tests/release-1.5.2.test.js 41 tests)").

**Reproduction**: `grep -c '^test(' tests/release-1.5.2.test.js` → 39; `git diff 71d6409..b247b22 -- tests/release-1.5.0.test.js | grep -cE '^\+test\('` → 3; `... | grep -cE '^-test\('` → 1; 39+3−1=41 ✓ net gain correct, but the new file isn't 41.

**Root cause**: the CHANGELOG equated "net +41" with "41 in the new file", missing that the 3 new parabola tests landed in release-1.5.0.test.js.

**Fix**: change to "514 → 555 (39 in release-1.5.2.test.js, net +2 in release-1.5.0.test.js)".

**Side effects**: none.

**Last-version status**: new issue (number class, same family as M-7).

---

### T-5 [medium] Bilingual CHANGELOGs disagree on the 1.5.2 starting test count (514 vs 541)

**Locations**: `CHANGELOG.md:625` vs `docs/en/CHANGELOG_en.md:473` ("541 → 555 (14 added)").

**Reproduction**: `grep -n '514\|541\|555' CHANGELOG.md docs/en/CHANGELOG_en.md`. Against the 1.5.1 CHANGELOG: 503→514 (added 11), after 1.5.0 it was 503, never 541 → 514 is correct and the English 541 is wrong.

**Root cause**: the English 1.5.2 section was written from a different draft, not aligned with Chinese.

**Fix**: `JS tests 514 → 555 (41 added net: 39 in release-1.5.2.test.js, +2 net in release-1.5.0.test.js)`.

**Side effects**: none.

**Last-version status**: 1.5.0 M-7 family **recurred**.

---

### T-6 [medium] Bilingual maintainer handbooks still have wrong test-table counts (58 vs actual 60), English total stuck at 480

**Locations**: `docs/维护者手册.md:473` (`release-1.5.0.test.js | 58`), `docs/en/MAINTAINER_HANDBOOK.md:500` (also 58), `:846` (`480 + 38 tests` from 1.5.0); contrast `docs/维护者手册.md:802` already says 555+38 (correct on the Chinese side). Actual `grep -c '^test(' tests/release-1.5.0.test.js` = 60.

**Root cause**: 1.5.0 M-6 changed 21→58 (an intermediate number), then 1.5.2 added 3 more to that file (net +2) without re-syncing; the English "480+38" paragraph was never updated. The handbook table still has no machine guardrail.

**Fix**: change both to 60, English `:846` to 555+38; generate the handbook table from `tests/*.test.js`, or add a meta-test comparison.

**Side effects**: adding a meta-test means every new test file requires updating both handbooks.

**Last-version status**: 1.5.0 M-6 **partially fixed** (numbers still wrong).

---

### T-7 [medium] run.sh's heavy group doesn't truly isolate resource contention; the accordion test still occasionally goes red under full-suite load

**Locations**: `tests/run.sh:59-75` (heavy array collects two files), `:102-104` (comment claims `--test-concurrency=2` leaves resources for Chrome), `:107` (normal segment, explicit concurrency), `:112` (heavy segment `node --test "${heavy[@]}"`, **no concurrency specified**); fragile point `tests/accordion-collapse-height.test.js:291/333`.

**Reproduction** (Lead measured): unloaded machine `RIPPLE_JSDOM=... bash tests/run.sh` → `tests=555 skipped=0 EXIT=0`; with 5 teammates reading files/running mutations in parallel → `EXIT=1`, sole failure `accordion-collapse-height:291` "no frames sampled during collapse (rAF didn't run?)" (failure at `:333`), while `node --test tests/accordion-collapse-height.test.js` alone is 2/2 green. Root cause: the test relies on rAF sampling ≥6 frames in 1200ms (`:315-330`); under machine load headless Chrome's rAF is throttled/frozen → `tr.length <= 5` → assertion red.

**Root cause**: `run.sh:112` hands both heavy files to one node invocation; node's `--test-concurrency` defaults to the CPU count; `--test-concurrency=2` is only on `:107`'s normal-segment command and has no effect on `:112`. The 1.5.1 commit `71d6409` claimed adding this file to the heavy group "cured" the concurrent red; in reality it only made the two heavy files mutually serial (and still concurrency 2), not isolated from external load.

**Fix**: make the heavy segment a for loop, one `node --test "$f"` at a time, or `node --test --test-concurrency=1 "${heavy[@]}"`; also change the accordion "rAF didn't run" criterion to distinguish environment (skip/retry) from a real product freeze.

**Side effects**: CI time grows ~40s (100s→140s) for a repeatable full-suite result, zero product impact.

**Last-version status**: 1.5.0 L-3 / 1.5.1 "cured" claim — **not fixed**.

---

## 4. Low (12)

### A-7 [low] `resumeCtx` only checks `state==='suspended'`, misses the `'interrupted'` state

`app/js/player.js:1024-1038`, criterion at `:1028`. Some WebKit kernels (iOS WebView / certain Android custom kernels) put AudioContext in `'interrupted'` after media interruption; `resume()` isn't called → whole audio graph silent. Needs real-device WebKit verification. Fix: `if (c.state !== 'running' && c.state !== 'closed')` (exclude closed to avoid throwing on a closed ctx; try/catch already present). **Newly introduced** (no unified resumeCtx before 1.5.2).

### A-8 [low] `graph` event sent on every srcNodeA early-return, and `_afterGraphChange`'s `{ok}` payload is unused

`app/js/player.js:997-999` (emit), `:453-456` (early-return emit), `app/js/app.js:2881-2895` (listener ignores payload). With EQ + settings panel open, switching 10 online tracks triggers multiple rounds of three-place redraws (`refreshEQUI` rebuilds innerHTML), causing perceptible flicker. The early-return already dedupes via `if (!this._onlineGraphOK)`, so this is an observation. Fix: debounce the app.js listener (merge within 50ms). **Newly introduced**.

### U-4 [low] `_accDragReset` is defined but never called; comment and code disagree

`app/js/app.js` defines `_accDragReset` with no call site repo-wide, and the described behavior isn't wired up. Fix: delete the dead code or call it where intended (e.g. `accDispose`). **Newly introduced**.

### U-7 [low] Fold header subtitle count includes hidden rows

`app/js/app.js:9365` (`card.querySelectorAll('.set-row').length`), `:9382` (`TT('{n} 项设置',{n})`), `app/index.html:526-529` (lyrics group has a `data-perf-only` row), `app/js/app.js:6633-6637` (low-tier hides it). On low-tier devices the header says "9 settings" while 8 are visible. Fix: exclude `[hidden]` when counting, or make the subtitle number-free ("Expand/Collapse"). **Newly introduced**.

### U-9 [low] Log dialog path wrapping covers long strings, but no copy/Chinese-path fallback notes

`app/js/app.js:11720-11723` (`<code>` with `display:block+word-break:break-all+overflow-wrap:anywhere+white-space:normal`), `:11697` (settings row shows only the file name), `app/css/base.css:1949` (`#logHint` rtl). Chinese paths and 500-char no-space strings were verified not to overflow (`break-all` works); residual issues are `break-all` splitting Chinese mid-word and long-press selection possibly including the label on old WebViews. Fix: prefer `overflow-wrap:anywhere` for paths, add `user-select:all` with the copy button. **Already fixed** in 1.5.2 round 6; this is an edge optimization.

### S-4 [low] Snapshot-size comment contradicts measurement (claims 24KB, actually 37KB)

`app/js/store.js:78-79` (comment "≈120 bytes/track, 200 ≈ 24KB"), `:676-677` (`slice(0,200)`). Measured 200 tracks with cover URLs: 37943 bytes ≈37.1KB (55% over), because `QUEUE_SNAP_KEYS` includes cover + multi-byte Chinese. Fix: update comment to "≈190 bytes/track, 200 ≈ 37KB", or don't store cover (rebuild URL from id) to get under 20KB. **New comment this version**.

### S-6 [low] coerceSettings' lastQueueTracks branch has no length cap

`app/js/store.js:502` (`v.filter(...)` with no `.slice()`), contrast write side `:676-677` with `slice(0,200)`. A corrupt overlong save (tens of thousands of small objects) is read fully into memory. Fix: `v.filter(...).slice(0,200)` symmetric with the write side; same for `lastQueue`. **New branch boundary omission**.

### S-7 [low] Snapshot exists in both KEY and KEY_PROGRESS, criteria split across two places

`app/js/store.js:624` (write whole settings) → `:566`→`:502` (coerce), versus `:676-677` (write progress key) →`:595-598` (independent criterion) → the latter overrides; comment `:591-594` admits "adding a field means changing two places". Currently the two criteria agree so results are correct, but it's maintained by "two hand-written copies staying in sync". Fix: have `lastQueueTracks` held only by the progress key, or extract a shared `coerceSnaps(v)`. **New design this version**.

### D-6 [Low-Medium] Progress callback's `pct%2==0` throttle has boundary holes

`UpdateChecker.java:493-511` (`pct != lastPct && pct % 2 == 0` gate), `app/js/app.js:11880-11898` (frontend passive). A 0.6MB APK in 8192B chunks ≈77 blocks, each +1.3%, so `pct%2==0` skips points and the bar jumps; if the server doesn't return Content-Length and `expectSize=0`, `total<=0` means `:505` is skipped entirely → `onProgress` never fires → bar sits at 0% until onDone, indistinguishable from D-1. Fix: throttle by byte delta, and push an "indeterminate progress" state when `total<=0`. **1.5.1 throttle, amplified by 1.5.2 retries**.

### D-7 [low] onRetry's reason concatenates raw exception getMessage() into logs, mixing languages

`HttpBridge.java:729-737` (`o.put("reason", reason==null?"":reason)` then `"...(" + o + ")"` into `evaluateJavascript`; JSONObject correctly escapes JSON so JS is safe), `UpdateChecker.java:346` (reason from `e.getMessage()`), `app/js/app.js:11916` (`Log.add('UPDATE', 'download retry ... reason=' + d.reason)`). English system messages appear in the Chinese "software log" dialog, conflicting with 1.5.0 H-1's "don't translate system text, route user copy through i18n" boundary (low risk, not a live failure). Fix: write `reason` only to native LogBridge; push a categorized message (e.g. "network error") to the page and register it in en.js. **New callback**.

### T-8 [low] Only 3 of 1.5.2's 39 tests are behavior tests; the rest are source-string assertions

`tests/release-1.5.2.test.js` uses `read()`+`assert.match/doesNotMatch` throughout; the only behavior tests are `:1263/:1288/:1314` (`bootStoreWith()` really runs store.js). `grep -c 'bootStoreWith'` = 3 (definition + 3 calls). String assertions are naturally immune to "change a comment, not code" and "equivalent rewrite" mutations; T-1/T-2's fake greens are both this kind. Fix: add a "mutation direction" comment + self-proving meta-test to high/medium guards only. **New observation**.

### T-9 [low] H-2's meta-test uses eval() to extract a literal — fragile but currently effective

`tests/release-1.5.0.test.js:1536-1557`: regex-extracts `const openRule = comp.match(...)` from the test file itself, then `eval`. Changing `:1323`'s assignment style (e.g. splitting lines) gives a false "regex literal not found" red, but the mutation test (reverting the regex to `\\[hidden\\]`) genuinely goes red — a real guard. Fix: define a module-level `OPEN_RULE_RE` shared by the product assertion and the meta-test. **H-2 itself is fixed**; low-priority implementation-quality note.

---

## 5. Last-Version (1.5.0 / 1.5.1) Issue Fix Status

### 5.1 All 16 items from the 1.5.0 report

| ID | 1.5.0 issue | 1.5.2 status | Evidence |
|---|---|---|---|
| H-1 | i18n nickname translated | **Partial** | Product `app.js:5705-5706` now uses `setMaybeRemoteText`; but all three guards fake-green (T-1), revert → all green |
| H-2 | Fake divider assertion | **Fixed** | `tests/release-1.5.0.test.js:1323` regex → bare `[hidden]`; `:1522-1558` meta-test, reverting → red |
| H-3 | Server validation zero behavior coverage | **Partial** | `server.js:948-982` extracted/exported `validateCommentFloor/Reply`; `:1562-1609` 11 behavior assertions; 140-char lacks behavior coverage (T-2) |
| M-1 | 140-char cross-end inconsistency | **Fixed** | `tests/release-1.5.0.test.js:1637-1683` pins JS `Array.from().length`×2, Java `codePointCount`×2, Rust `chars().count()` |
| M-2 | Desktop limit string failure | **Fixed** | `:1687-1712` asserts `s("limit")+parse`, forbids `i("limit",20)` |
| M-3 | moreCmtFloor missing guards | **Fixed** | `app.js:5660/5671` wantId + track-change guard, test `:1716-1743` |
| M-4 | normalizeUsable misreport | **Fixed** | `player.js:1050-1054` reads `_onlineGraphOK`, same source as eqUsable; no recurrence (A-3 is a different mechanism) |
| M-5 | strip-comments quoted-backtick leak | **Fixed** | `scripts/strip-comments.js:211-221` expr mode skips quoted strings, test `:1776-1805` |
| M-6 | Handbook test-table count wrong | **Partial** | 21→58, actual 60, English handbook `:846` still 480 (T-6) |
| M-7 | Measurement-doc number contradictions | **Partial** | 1.5.0 bilingual measurement records synced; but 1.5.2 514/541 and mutation table 60/24/47 contradict (T-3/T-5) |
| L-1 | time invalid value cross-end | **Fixed** | `server.js:948-968` invalid time → -1; tests `:1809-1829/:2028-2075` |
| L-2 | glass-lens bound grows unbounded | **Fixed** | `glass-lens.js:253-274` unbindAt + reclaim; test `:1844-1864`; file untouched this version, no regression |
| L-3 | Full run.sh occasional red | **Not fixed** | heavy group still concurrency 2 (T-7); Lead's load test exit=1, alone 2/2 green |
| L-4 | CHANGELOG "6 accordion items" unverifiable | **Unconfirmed / unfixed** | `CHANGELOG.md:29` wording unchanged, not recomputed |
| L-5 | comment_floor limit unvalidated | **Fixed** | `server.js:965-967` number + 1–100 range, tests `:1831-1840/:1587-1589` |
| L-6 | Two Rust commands lack unit tests | **Partial** | `tests/release-1.5.0.test.js:1868-1896` only counts `#[test]`≥38 + checks strings, no real command dispatch table tests |

**Tally**: fixed 8 (H-2, M-1~M-5, L-1, L-2, L-5), partial 5 (H-1, H-3, M-6, M-7, L-6), not fixed 1 (L-3), unconfirmed 1 (L-4).

### 5.2 Verification of 1.5.1's claimed fixes

Both "incidental fixes" from 1.5.1 (`71d6409`, deferred recognize engine) are **effective**:
- `release-1.4.2.test.js`'s M-1 meta-test window changed from blind `slice(mi,mi+700)` to precise `};`-delimited function body → effective.
- 4 new Chinese strings added to the English dictionary → i18n auto-discovery passes.
- Test grouping: accordion-collapse-height added to the heavy group (claimed to cure concurrent red) — **ineffective in practice** (see T-7 / L-3).

---

## 6. 1.5.2 Claimed-Fix Verification Table

### 6.1 Silence rework, rounds 5/6 (owner's top concern)

| # | Claimed fix | Real location | Conclusion |
|---|---|---|---|
| 1 | Stuck fade timer, `_fading` permanently true | `player.js:928-943` `_recoverStuckFade`, 4 call sites (`:912/:87/:1394/app.js:8365`) | **Partial**: mechanism and call sites right, criterion depends on clock sync, boundary miss (A-6) |
| 2 | AudioContext suspended by system | `player.js:1024-1038` `resumeCtx`, multiple fallbacks | **Really fixed (small edge)**: main scenario covered, `'interrupted'` missed (A-7) |
| 3 | wasPlaying misjudgment | `player.js:588/615` changed to "element or app intent" | **Really fixed**: no residue |
| 4 | muted state residue | `player.js:1329` (clear per track), `:1561` (finally) | **Really fixed** |
| 5 | `_playMuted` reset uses finally | `player.js:1544-1562` | **Really fixed** |
| 6 | AbortError misjudgment / retry only once | `player.js:1437-1485` | **Partial fix / new bug**: recognition direction right, but "retry only once" protection broken (A-1 blocker) |
| 7 | Stale source URL | `app.js:2466 srcFresh`, `:12486` unified criterion | **Really fixed** (out of scope this round, confirmed present) |
| 8 | elA taken over → unknown CDN silent → elC | `player.js:225/241-250/832` | **Partial fix**: first route works, combined with early-return kills effects (A-2) + half-success desync (A-4) |
| 9 | EQ misreport → srcNodeA early-return syncs `_onlineGraphOK` | `player.js:453-455` | **Fix direction reversed**: solved "misreport unsupported from track 2", but reverse-misreports "active" on the elC path (A-3) |
| 10 | Normalize stuck on "confirming" | `player.js:982/997-999/363-403` + graph event | **Mostly fixed, one narrow residue**: probe-during-switch race (S-2) |
| 11 | All 47 new guards mutation-verified | `tests/release-1.5.2.test.js` | **Coverage blind spots**: retry-count, 140-char behavior uncovered (T-1/T-2) |

### 6.2 Settings / store / download / test numbers

| Claim | Conclusion | Evidence |
|---|---|---|
| Low-frequency groups fold into cards, accordion expand | **Partially true**: Chinese works, English fails 100% | U-1 (jsdom English `.grp-head`=0 / Chinese=5) |
| Card draggable, springs back / 45° text / min-height weight / z-index geometry | **True** (normal paths), drag edges have holes | U-3, U-5 |
| Marble parabola + wall bounce + color picker / rotation fit | **Mostly true**, no recompute on rotation | U-2 |
| Three parameter previews take effect live and persist | **True** | Writes global CSS variables, kept after refresh (non-issue section) |
| Playlist survives restart (coerceSettings object array) | **Really fixed** | `store.js:474-502` object criterion, script verified 30-track snapshot idempotent |
| Stale links re-injected into save (cached shallow copy) | **Really fixed** | `store.js:864-902` all branches return copies, script verified state not polluted |
| Download auto-retry 3 times + 2s/5s backoff | **Effective** | `UpdateChecker.java:309/341-378` |
| Stall watchdog detects trickle and aborts | **Ineffective (fake fix)** | D-1: 0 abort calls, criterion can't catch trickle |
| Three failures keep dialog + "Download again" button | **Effective** | `app.js:11826-11847` |
| Log path row no overflow / dialog path wraps | **True but side effect spills** | U-8 (global nowrap truncates English subtitles), U-9 (wrapping covered) |
| All new i18n strings in dictionary | **True** | 6 new strings all in en.js, jsdom verified translation |
| 555 tests / net +41 | **Total and net correct, composition wrong** | T-4/T-5/T-3 |
| Version synced in 8 places | **Consistent** | `version.json`/`version.js`/`sw.js`/Gradle×2/Tauri×2/Cargo.lock×2 all 152/1.5.2 |

---

## 7. Verified Not-Issues (avoid repeat investigation)

1. **`_hostCorsConfirmed(track.src)` misjudges host with unresolved URL**: not true. Node proved `new URL(src, location.href).host` gives correct host for absolute/`//host/path`/relative; `load()`'s `resolved` and `_pickEl(track)`'s `track.src` aren't rewritten between them in one call.
2. **`_prefetchNext()`'s `_pickEl(nx)` misbehavior**: not true. Same routing is intentional; `:1121 if (el === this.el) return` prevents prefetching the playing element; gapless off by default.
3. **`muted` double-reset in load and `_playMuted` conflicts**: no, different timing, same target (false), idempotent.
4. **get-attribute comment vs elA crossOrigin implementation mismatch**: consistent; init sets crossOrigin only on elB, elA is set dynamically by `_applyOnlineCrossOrigin`.
5. **One `resumeCtx()` on foreground enough**: `app.js:8364` verified, plus play-event/play()/post-build fallbacks.
6. **`:scope > .grp-body` not found after wrapping**: not true; jsdom verified both `:scope > .grp-body` and `:scope > .grp-head` are true.
7. **"Tapping a second group auto-closes the first" accordion semantics**: correct (`_grpOpen` + `setGrpOpen(page,prev,false)`).
8. **Platform bridge method deleted on Android causing a crash**: no; `window.RippleNative.platform` is undefined → `!!undefined=false` → folding applies (this is the source of U-6's misfire, but no crash).
9. **`#logHint` rtl truncation scrambling Latin order**: no, configured with `unicode-bidi:plaintext` + `text-align:left`.
10. **HttpBridge's +20 lines missing `@JavascriptInterface`**: not true. Those 20 lines implement `DownloadCb.onRetry` (not a public JS bridge method); all 34 existing `@JavascriptInterface` methods map to JS calls, no Flux-style omission.
11. **Swallowed exceptions crashing the Bridge**: no. `onRetry`/`runJs` have `try/catch(Throwable)` + `runOnUiThread` + swallowed exceptions.
12. **Thread safety (pendingApk / watchdog)**: `download`/`attemptDownload` run entirely on the single IO thread, callbacks all MAIN.post, Handler message boundary provides happens-before.
13. **Built-artifact JS line count differs from source**: expected (assets/www is gitignored, build-apk.sh generates it via strip-comments); the new callback and strings are present in the artifact.
14. **UpdateChecker HTTPS/redirect validation**: both first hop and Location second hop pass the scheme whitelist, implicit redirects off, old fix intact.
15. **Download chain has no signature verification**: an architectural legacy from 1.3.x (only size + minimum length), not a 1.5.2 regression, but worth flagging to the maintainer.
16. **CHANGELOG "online tracks use elA direct (no CORS header)"**: a historical paragraph (1.4.x decision record), explicitly overturned in 1.5.0's `_canGraph` comment — not a leftover error.

---

## 8. Fix Priority

| Priority | Items | Reason |
|---|---|---|
| **P0 (before release)** | A-1 | blocker, infinite retry every 120ms — battery drain + state jitter + cross-track interference; delete one line + add track binding |
| **P0 (before release)** | D-1 | core "download stuck" fix ineffective in both typical forms — a fake fix |
| **P0 (before release)** | U-1 | English users lose 1.5.2's core settings experience 100%, manifestation #2 of 1.5.0 H-1's class |
| **P1 (before release)** | A-2 + A-3 | two fixes' negative interaction: online effects deterministically dead + panel reverse-misreport; must decouple graph/routing decisions together |
| **P1 (before release)** | T-1 + T-2 | last version's two High guards fake-green; without fixing them manifestation #6 can't be caught |
| **P1 (before release)** | U-8 | fixing one overflow creates English subtitle truncation — permanent information loss |
| **P2 (next iteration)** | A-4, A-5, D-2~D-5, S-1, S-2, T-7 | half-success desync, retry cross-talk, download diagnostics/backoff/partial file, corrupt-save white screen, normalize race, test stability |
| **P3 (tech debt / docs)** | remaining medium + all low | layer persistence, hidden-row count, number contradictions, eval meta-test, etc. |

**Three root-level recommendations** (against "guardrail ≠ fix"):

1. **Make "mutation must faithfully restore the old form AND cover state-machine semantics" a hard release gate**. A-1/T-1/T-2/D-1 all share: tests check "what code is written" (string/keyword presence), not "is behavior correct" (retry count, real abort, output of a written form). 1.5.2's 47 "all mutated" had 2 fake greens and three contradictory numbers under measurement — not a valid acceptance basis.
2. **Do a repo-wide sweep for "logic judged by visible text"**. U-1 is manifestation #2 after 1.5.0 H-1 — replace any `textContent === 'Chinese'`/`indexOf(visible copy)` judgment with data attributes/stable ids and add real DOM tests.
3. **Establish an atomicity convention for "state markers vs objective facts"**. A-1 (`_abortRetried` reset by a timer), A-3 (element-level `srcNodeA` vs track-level `_onlineGraphOK`), A-4 (takeover and marker assignment non-atomic) are all one class: a marker doesn't faithfully reflect the reality it describes. Require "single write point + emit on change + meta-test proving marker/fact sync" for such cross-async/cross-track markers.

---

## 9. Reviewers and Evidence Notes

- **Reviewers**: 5 independent-context teammates in parallel — `audio-reviewer` (player/silence), `ui-reviewer` (settings/accordion/CSS), `store-reviewer` (persistence/migration), `android-reviewer` (Android/build), `tests-reviewer` (tests/CI/last-version re-check). Raw reports at `.dsh/review_152_{audio,ui,store,android,tests}.md`.
- **Lead's adjudication and re-verification**:
  - **A-1 promoted to blocker and independently reproduced**: audio-reviewer reported "retry protection broken"; Lead reproduced the state machine with `/tmp/verify_abort_retry.js` (31 plays, giveUp=0).
  - **U-1 promoted to high and independently reproduced**: ui-reviewer reported "English folding fails"; Lead loaded real `i18n.js`+`en.js` in jsdom and confirmed all five English `.lbl` hit the Chinese `GROUP_FOLD` 0 times.
  - **S-1 independently reproduced**: store-reviewer reported "null white screen"; Lead confirmed only literal `"null"` throws TypeError with node.
  - **Merge/dedupe**: store-reviewer's S-3 and android-reviewer's D-1 are the same download-watchdog issue, merged into D-1; S-5 and D-4 are the same retry-count hardcoding, merged into D-4; U-10 (1.5.0 L-2) was a re-check item, moved to §5/§7 and excluded from the problem count.
  - **T-1/T-2 re-checked against source**: confirmed the three fake-green structures — e2e self-attaches skip, meta counts variables only, source window hits a comment keyword.
- **Local test checklist**:
  - `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh` → unloaded `tests=555 skipped=0 EXIT=0`; under load `EXIT=1` (sole failure accordion:291), alone 2/2 green.
  - `node /tmp/verify_abort_retry.js` → `playCount=31, giveUpCount=0` (A-1).
  - node corrupt-save reproduction → only `"null"` throws TypeError, other primitives safe (S-1).
  - jsdom i18n reproduction → all five English `.lbl` translated, `GROUP_FOLD` hits 0 (U-1).
  - `grep -c '^test(' tests/release-1.5.2.test.js` → 39; bilingual CHANGELOG mutation tables 61/24 lines; starting counts 514/541 (T-3/T-4/T-5).
  - `grep -n 'abort' UpdateChecker.java` → only 3 comment lines, 0 calls (D-1).
  - Mutation tests (in `/tmp/ripple_mut`, repo untouched): H-2 regex, setNormalize, clampTo, chev-down, coerceSettings, threadId check — 6 truly red; H-1's three and 140-char behavior — 2 fake-green.
