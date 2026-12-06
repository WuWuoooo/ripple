# Ripple Code Review Report · 1.5.0

- **Subject**: repository root, git branch `main`, HEAD `c336706`, version 1.5.0 (versionCode 150). **Includes uncommitted working-tree changes** (`app/js/glass-lens.js` newly added, 355 lines staged, plus 1,200+ uncommitted lines in `app.js` / CSS / `index.html` / tests).
- **Review date**: 2026-12-06.
- **Review focus** (user-specified): **① code logic / errors ② user-experience impact ③ whether last version's issues were fixed ④ other issues**; every item includes **reproduction steps + precise file:line + fix suggestion**, with side effects called out separately.
- **Baseline**: `git diff 91cb42b..HEAD` (since the 1.4.6 wrap-up, 3 commits: `3ebe7d2` release / `ced54bc` fix / `c336706` fix) plus `git diff` (working tree); all 8 technical sections of the 1.5.0 CHANGELOG; item-by-item re-check of `docs/code_review_record/zh/代码审查_1.4.4.md` (28 items); 1.4.6 had no external report, so its 7 self-check items in CHANGELOG lines 362–535 were used as the baseline.
- **Scope**:
  - Frontend `app/`: `app.js` (11,735 lines), `player.js` (1,419), `glass-lens.js` (new, 355), `netease.js`, `i18n.js`, `lang/en.js`, `sw.js`, `index.html`, 4 CSS files
  - Desktop `desktop/src-tauri/`: `netease.rs`, `Cargo.toml`/`Cargo.lock`, `tauri.conf.json`, `bridge.js`, `capabilities/`
  - Android / build: `android/.../*.java`, `build.gradle`, `scripts/strip-comments.js`, `scripts/*.js`, `.github/workflows/*`, `version.json`
  - Server / tests / docs: `server.js`, `tests/*.test.js` (24 files), `tests/run.sh`, CHANGELOG (both languages), both maintainer handbooks, both 1.5.0 measurement records
- **Method**:
  1. **4 independent-context reviewers in parallel** (frontend / desktop / Android+build+CI / server+tests+docs), each instructed to read the 1.4.4 report first to avoid duplicates and to give file:line + reproduction steps + mechanism + fix + side effects for every finding;
  2. **Lead re-verified every finding against source and reproduced key issues locally**: all line numbers checked with `grep -n` / `read`; key conclusions all reproduced — **jsdom reproduction of H-1** (`T('深')='Dark'`, control `#npTitle` stays 「深」), **regex extraction reproduction of H-2** (old CSS pattern matches 0, assertion permanently green), **node reproduction of M-1** (`'😀'.repeat(140)` → JS length=280 / codePoints=140), **stripJs() reproduction of M-5** (4 quote-with-backtick samples, 3 leave comments behind), **full test run** `tests=480 pass=480`.
- **Local environment limits**: no Android SDK → Java layer is source-level analysis only; cargo 1.75 < rust-version 1.90 and `/sdcard` noexec → Rust layer cannot compile, source-level analysis only; no Windows / macOS real device.
- **The repository was not modified by this review**: all reproduction scripts are in `/tmp`, `git status` unchanged before and after; reports were written only to `.dsh/` and `docs/code_review_record/`.

---

## 0. Executive Summary

**The feature work in 1.5.0 is the most solid of any recent version in this repo**: comment floors/replies were discovered by probing the upstream API (`resource/comment/floor/get` has no `v1` prefix, a difference all three platforms deliberately preserve); the detail skeleton, clear-on-scroll lyrics, accordion preview, and liquid-glass rework all carry "why it is written this way" notes; `strip-comments.js` even fixed its own template-string lexer bug. All 480 tests pass, and the CHANGELOG's claims of "41 new tests / 480 total / 7 liquid-glass tests" were verified as accurate.

**But the most user-visible issue found this round is the 5th recurrence of the old 1.4.4 H-3 bug**: the new "replying-to" bar nickname container `#cmtReplyUser` (`index.html:871`, written at `app.js:5654`) is neither in i18n `SKIP_SEL` nor inside the `#cmtBody` pruned subtree — in the English UI, if the replied-to user's nickname happens to be a short dictionary word (「深」/「下载」/「匿名」), the bar "回复 @深" gets translated to "回复 @Dark", treating a remote username as UI copy. **Confirmed with jsdom**: writing 「深」 reads back "Dark", while the same string written to `#npTitle` (which is in SKIP_SEL) reads back 「深」. This is the same shape surfacing for the 5th time (1.3.8 B-1 → 1.4.0 B-2 → 1.4.1 H-2 → 1.4.4 H-3/H-4 → this round H-1), proving that the "hand-maintained list + newly added DOM that writes remote data" path still has no machine guardrail.

**The second is a fake test guardrail**: `tests/release-1.5.0.test.js:870`'s assertion that "the divider must not come back" uses the regex `\\[hidden\\]` (matches a literal backslash), so the real CSS `[hidden]` can never match and `openRule.length` is always 0 — putting the old rule `.acc-slot:not([hidden]){border-bottom:...}` back into the CSS leaves the test fully green. Regex extraction confirmed: the old pattern matches 0 entries. This is the same class as 1.4.4 H-5 (fake stripper guardrails): **the criterion is disconnected from reality, so green means nothing**.

**The third is zero behavior coverage for newly added server validation**: the `comment_floor` / `comment_reply` parameter checks at `server.js:1107-1130` are only tested by comparing the upstream path string; deleting all the checks still leaves all 41 tests green (same shape as 1.4.4 M-1's "token validation with zero guard").

| Severity | Count | Main areas |
|---|---|---|
| blocker | 0 | — |
| high | 3 | i18n 5th recurrence / fake test guardrail / server validation uncovered |
| medium | 7 | emoji length cross-platform / desktop limit broken / stale-track guard / misleading panel / new stripper gap / doc numbers |
| low | 6 | boundary semantics / leak / flaky test / number drift / no unit tests |
| **Total** | **16** (deduplicated) | frontend 5 · desktop 2 · Android+build 2 · server+tests+docs 5 · cross-platform 2 |

> **Most user-visible this round**: in the English UI, tapping "reply" on a comment whose author has a dictionary-short nickname translates the person's name (H-1). Narrow trigger, but once it happens it is nearly impossible to explain, and it is the 5th recurrence.
>
> **Most ironic this round**: the 1.5.0 CHANGELOG devotes a whole section to the lesson "the mutation test showed pass the first time; I almost took it for a failed guard — the mutation was unrealistic" (lines 325–357), while **the very assertion added in this version is structurally incapable of going red** (H-2) — exactly the situation it warns against.
>
> **Last-version fix verdict**: of the 28 items in the 1.4.4 report, H-2 (undefined functions), M-1 (token validation guard), M-4 (bg-idle coverage), M-9/M-10/M-12 and others are **genuinely fixed with no recurrence**; but H-3/H-4 (i18n) recurred for the 5th time (H-1 here), M-11 (handbook counts) recurred (M-6 here), and H-5 (fake stripper guards) was genuinely fixed yet the new lexer changes opened a同类 new gap (M-5 here). All 7 of 1.4.6's self-check items landed; the desktop reviewer verified that the "deb icon directory only half-fixed" issue is now complete.

---

## 1. High (3 items)

### H-1 [high] i18n old bug recurs for the 5th time: the "replying-to @someone" nickname is translated as UI copy in the English UI

**Precise locations** (all verified with `grep -n`)

| File | Line | Role |
|---|---|---|
| `app/index.html` | `:871` | `<span class="cmt-replybar-tx">回复 <b id="cmtReplyUser"></b></span>` — nickname container, **no** `data-i18n-skip` |
| `app/js/app.js` | `:5654` | `if (who) who.textContent = _cmtReplyTo ? _cmtReplyTo.user : '';` — writes the remote nickname |
| `app/js/app.js` | `:5647-5662` | full body of `setCmtReplyTarget()` — writes the nickname without using `setMaybeRemoteText()` |
| `app/js/i18n.js` | `:78-91` | `SKIP_SEL` contains `#cmtBody` / `.cmt-body`, but **not** `#cmtReplyBar` / `#cmtReplyUser` |
| `app/js/i18n.js` | `:623-647` | `onMutate()`'s `characterData` path — text changes in non-SKIP containers get translated |
| `app/js/lang/en.js` | `:447/958/961` | dictionary contains short-word entries 「深→Dark」「匿名→Anonymous」 |
| `app/index.html` | `:868` | `#cmtReplyBar` is a **sibling** of `#cmtBody`, not inside its pruned subtree |

**Reproduction steps** (lead's local jsdom run, loading the real `i18n.js` + `en.js`)

1. Load `app/index.html` in jsdom and execute `app/js/i18n.js` → `app/js/lang/en.js` **in that order** (en.js depends on `g.I18n.register`; reversing the order means the dictionary never registers).
2. `g.I18n.setLang('en', true)`; confirm `T('深') === 'Dark'` and `T('匿名') === 'Anonymous'`.
3. Write the remote nickname 「深」 into `#cmtReplyUser`, wait for the MutationObserver callback (~100 ms).
4. Read back: `#cmtReplyUser.textContent === 'Dark'` (**translated**); control: write 「深」 into `#npTitle` (which is in SKIP_SEL), read back `'深'` (correctly skipped).
5. Real UI path: switch to English → play an online song → open comments → tap "reply" on a comment whose author's nickname is a dictionary short word → bar shows "回复 @Dark".

**Root cause**: `#cmtReplyBar` is a sibling of `#cmtBody`, so it is outside the pruned subtree; `SKIP_SEL` is hand-maintained and the new nickname container was never registered. The `MutationObserver` `characterData` path translates the nickname as UI copy. Nicknames inside the floor list (`app.js:5545` `<b>${esc(c.user)}</b>`) are safe because they are inside `#cmtBody`, so the problem is isolated to the reply bar. This is the same shape as 1.4.4 H-3 ("hand-written SKIP_SEL misses a remote container") recurring for the 5th time, and this version added a DOM node that writes remote data without reusing the existing `setMaybeRemoteText()`.

**Fix suggestion**:
- Preferred: change `app.js:5654` to `setMaybeRemoteText(who, _cmtReplyTo ? _cmtReplyTo.user : '', !!_cmtReplyTo)` — aligned with the 1.4.2 root-fix direction; `setMaybeRemoteText` adds/removes `data-i18n-skip` automatically (`app.js:5889-5896`).
- Or add `data-i18n-skip` directly to `<b id="cmtReplyUser">` at `index.html:871`.
- Add a meta-test: scan `app.js` for all `.textContent = <variable>` assignments; when the right-hand side is not a literal, the target must be in SKIP_SEL or go through `setMaybeRemoteText`.

**Side effects**: **do not put `skip` on the whole `#cmtReplyBar`** — the "回复 / 取消" text inside it is UI copy (with entries in en.js) and would permanently fall back to Chinese. Only the `<b>` or `setMaybeRemoteText` avoids this. With `setMaybeRemoteText`, clearing the target passes `isRemote=false`, so the source state stays correct.

---

### H-2 [high] The divider-regression assertion is structurally incapable of going red (regex extraction)

**Precise locations**

| File | Line | Role |
|---|---|---|
| `tests/release-1.5.0.test.js` | `:870` | `const openRule = comp.match(/\.acc-slot:not\(\\[hidden\\]\)[^{]*\{[^}]*\}/g) \|\| [];` |
| `tests/release-1.5.0.test.js` | `:871-872` | `assert.equal(openRule.length, 0, '…must be removed…')` — expectation always satisfied |
| `app/css/components.css` | `:520-529` | old `.acc-slot:not([hidden])` form already replaced with `.acc-slot.open:last-child` |

**Reproduction steps** (lead's local regex extraction)

1. Extract the regex literal verbatim from `tests/release-1.5.0.test.js:870`: `/\.acc-slot:not\(\\[hidden\\]\)[^{]*\{[^}]*\}/g`.
2. Feed it the old CSS: `.acc-slot:not([hidden]){border-bottom:1px solid red}`.
3. Match count = **0** (should be ≥1 for the assertion to go red); feeding the current form `.acc-slot.open:last-child{...}` also yields 0.
4. Control: the correct regex `/\.acc-slot:not\(\[hidden\]\)[^{]*\{[^}]*\}/g` matches the old form once.
5. The reviewer appended the old form to `components.css` in a `/tmp` copy and ran that single test → **1 pass (should fail)**.

**Root cause**: `\[` / `\]` inside the regex literal mean "match a literal backslash followed by a bracket", while real CSS has a bare `[hidden]`. `openRule.length` is always 0, so `assert.equal(0, 0)` always passes. The assertion is meant to prevent a "2px double divider" regression but is blind to any regression. Same class as 1.4.4 H-5 (two of the three stripper guards were permanently green): **criterion disconnected from the artifact under test**.

**Fix suggestion**: change `:870` to `comp.match(/\.acc-slot:not\(\[hidden\]\)[^{]*\{[^}]*\}/g)`; then mutation-test it — put the old form back into the CSS and confirm the test actually goes red (the 1.5.0 CHANGELOG lines 325–357 just made this exact point: "the mutation must faithfully restore the old form").

**Side effects**: none. Only tightens the assertion; if someone reintroduces the old form it will fail immediately, as intended.

---

### H-3 [high] New `server.js` validations for `comment_floor` / `comment_reply` have zero behavior coverage (mutation-tested)

**Precise locations**

| File | Line | Role |
|---|---|---|
| `server.js` | `:1107-1119` | `case 'comment_floor'`: threadId / parentCommentId / time validation |
| `server.js` | `:1120-1132` | `case 'comment_reply'`: threadId / commentId / content / 140-char validation |
| `tests/release-1.5.0.test.js` | `:241` | test only compares the upstream path string; never calls with invalid params |

**Reproduction steps** (reviewer's `/tmp` mutation)

1. Copy the repo to `/tmp/s150h3`.
2. Delete the threadId check in `comment_floor` and the commentId check in `comment_reply` (return `ncmPost(...)` directly).
3. Run `node --test tests/release-1.5.0.test.js` → **41/41 all green**, nothing goes red.
4. Compare with 1.4.4 M-1: making token validation always-true left 50 tests green; identical shape.

**Root cause**: the tests for the new commands only verify "is the upstream path correct", not "does an invalid argument get a 400". The validation is pure defensive logic; deleting it affects no assertion. All three platforms added validation, but only the server layer has no behavior-level guard.

**Fix suggestion**: extract the two cases' validation into pure functions (e.g. `validateCommentFloor(p)` / `validateCommentReply(p)`) and unit-test them: invalid threadId, non-numeric parentCommentId/commentId, empty content, over 140 chars should each return 400; or add e2e calls with invalid params against a local server asserting 400.

**Side effects**: none. Tests only; if extracting functions, keep the existing return shape unchanged.

---

## 2. Medium (7 items)

### M-1 [medium] `comment_reply`'s 140-char validation has three different definitions across platforms; Android caps at 70 emoji

**Precise locations**

| File | Line | Form |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/NeteaseClient.java` | `:823` | `text.length() > 140` (UTF-16 code units) |
| `android/app/src/main/java/com/ripple/app/NeteaseClient.java` | `:664` | same file's `comment_add` uses `txt.codePointCount(0, txt.length()) > 140` |
| `desktop/src-tauri/src/netease.rs` | `:985` | `txt.chars().count() > 140` (Unicode code points) |
| `server.js` | `:1127` | `String(p.content).trim().length > 140` (UTF-16) |
| `app/js/netease.js` | `:950` | `text.length > 140` (UTF-16) |

**Reproduction**: `node -e "const s='😀'.repeat(140);console.log(s.length,[...s].length)"` → `280 / 140`. Posting a 140-emoji reply on Android: `:823` computes `length()=280 > 140` and blocks it — the 70th emoji hits the cap; the same reply is accepted on desktop (`chars().count()=140`). 139 Chinese chars + 1 emoji is accepted on web but rejected on desktop.

**Root cause**: `comment_reply` is a new case in 1.5.0; the Android side copied `server.js` / `netease.js`'s `length` form instead of reusing the `codePointCount` conclusion already applied to `comment_add` in 1.4.5 M-7; the Rust side uses a third form `chars().count()`. Four platforms, three counting conventions.

**Fix suggestion**: unify on code points — Android `:823` → `text.codePointCount(0, text.length()) > 140`; `server.js:1127` and `app/js/netease.js:950` → count code points (`Array.from(txt).length`); keep Rust's `chars().count()`. Add a cross-platform consistency test.

**Side effects**: Android's emoji reply cap opens from 70 to 140, aligning with `comment_add`; after changing server/frontend, pure-ASCII over-length handling is unchanged, but emoji-containing boundary cases become more permissive — if upstream Netease counts UTF-16, an extreme "locally accepted, upstream rejected" case is possible; confirm the upstream convention before fixing the final baseline.

---

### M-2 [medium] Desktop `comment_floor` parses a string limit with `i()`, silently ignoring a custom page size

**Precise location**: `desktop/src-tauri/src/netease.rs:959` (helper closure `:557`: `let i = |k, d| p.get(k).and_then(Value::as_i64).unwrap_or(d)`); compare `app/js/netease.js:909` sending `limit: String(limit)`; `server.js:1116` uses `String(p.limit || 20)` and handles strings correctly.

**Reproduction**: on desktop, `Netease.commentReplies(songId, cid, 5, '-1')` → the frontend sends `limit: "5"` (string) → Rust `i("limit", 20)` calls `Value::as_i64()`, which returns `None` for a JSON string → silently falls back to 20 → upstream always receives 20. Because the time cursor works, the only symptom is "wrong number of items per page", with no error.

**Root cause**: the shared frontend serializes limit as a string for all platforms; Rust reused the `i()` numeric convention from other commands and didn't align with this new command's actual input shape. Both current call sites pass the default 20, so this is latent; any non-20 value would break.

**Fix suggestion**: at `netease.rs:959`, use `let lim = s("limit"); let lim = if lim.parse::<i64>().unwrap_or(0) > 0 { lim } else { "20".into() };` and inline it into the json. Add a unit test asserting string limit is forwarded.

**Side effects**: needs a companion unit test; numeric limits remain compatible. This command also lacks the `time` invalid-value rejection that server.js has (see L-1) — align both together.

---

### M-3 [medium] `moreCmtFloor()` lacks the stale-track / stale-node guards that `toggleCmtFloor()` has

**Precise location**: `app/js/app.js:5615-5640` (full `moreCmtFloor()`), compare `:5597-5599` (the two guards in `toggleCmtFloor()`).

**Reproduction**: expand a song's floor → tap "view more replies" → switch songs while the request is in flight → when it returns, `:5636` runs `box.insertBefore` and inserts the old song's replies into the current new song's panel.

**Root cause**: one feature, two paths; `toggleCmtFloor()` has two guards (verify `Player.track.id` and `box.isConnected`), `moreCmtFloor()` has neither. It fires the request with `t.neId` but never re-checks the current track or whether the node is still present.

**Fix suggestion**: record `const wantId = t.id;` before the request, then add `if (!Player.track || Player.track.id !== wantId || !box.isConnected) return;` after it (identical to `toggleCmtFloor():5595-5596`).

**Side effects**: none.

---

### M-4 [medium] `normalizeUsable()` uses a different criterion from `eqUsable()`, so the normalization panel can claim "active" prematurely

**Precise location**: `app/js/player.js:687-689` (`normalizeUsable` uses `this._canGraph()`) vs `:565-569` (`eqUsable` uses `this._onlineGraphOK`); the comment at `:686` claims "same criterion as eqUsable", contradicting the implementation.

**Reproduction**: play an online track for the first time, EQ off but normalization on → once `_corsHosts` cache is warm, `_canGraph()` returns true for the online source (`player.js:229-231`) → `normalizeUsable()` reports "enabled" (consumed at `app.js:4121`), but `tryOnlineGraph()` is gated by `_wantGraph()` and graph construction takes time, so normalization is not actually active at that moment.

**Root cause**: the two APIs answer different questions — `_canGraph` asks "can this CDN host be connected", `_onlineGraphOK` asks "is this track connected". The comment claims they are the same.

**Fix suggestion**: make `normalizeUsable()` share `eqUsable()`'s source: read `_onlineGraphOK` for online sources, `_canGraph` otherwise. Or correct the comment to state the semantic difference and have the UI copy distinguish "can connect but not yet connected" from "active".

**Side effects**: the greying logic (`app.js:4116`) becomes more conservative — the normalization icon briefly greys out during probing — consistent with "UI tells the truth" and an expected behavior change.

---

### M-5 [medium] The new `strip-comments.js` lexer silently leaves later comments unstripped when a `${}` string literal contains a backtick

**Precise location**: `scripts/strip-comments.js:203` (expr mode `if (ch === '`') { stack.push('tpl'); j++; continue; }`); the 1.5.0 change is visible in `git diff 91cb42b..HEAD -- scripts/strip-comments.js`.

**Reproduction** (lead's local `stripJs()` run):

```
INPUT : "`pre${foo('`')}post`; /* M1 */\n"
OUTPUT: "`pre${foo('`')}post`; /* M1 */\n"   ← /* M1 */ remains
```

The double-quoted `"``"` form and a single-quoted string containing an escaped `it\'s \`` also leave comments behind; the `\u0060` escape form does not trigger (the lexer doesn't treat it as a backtick). Scanning all 17 js files under `app/` found no such form, so this is **latent, not a live failure**.

**Root cause**: expr mode does not recognize single/double-quoted string boundaries, so a backtick inside a string is pushed as a nested template; the inner closing backtick is consumed and the stack never empties, so the template swallows the rest of the file and all following comments are silently left unstripped. Same class as the "template-within-template ends early" bug the 1.5.0 CHANGELOG lines 238–273 claims to have just fixed. The three guardrails **do not go red** — the artifact is still parseable JS and the literal comparison matches (a leftover comment is not code).

**Fix suggestion**: in expr mode, skip `'`/`"` strings (including `\` escapes) as whole units before testing for `` ` `` / `{` / `}`; add 4 mutation samples to `tests/strip-comments.test.js` covering backticks inside quoted strings.

**Side effects**: the fix must also handle regex literals and comments inside expr mode, or similar boundaries remain; current sources don't trigger it, so verify the output bytes are unchanged after the fix.

---

### M-6 [medium] Both maintainer handbooks have a wrong test count (1.4.4 M-11 recurs)

**Precise locations**: `docs/维护者手册.md:473` and `docs/en/MAINTAINER_HANDBOOK.md:500`, both writing `release-1.5.0.test.js | 21`; the real number is **41**.

**Reproduction**: `grep -c "^test(" tests/release-1.5.0.test.js` → 41; full `tests/run.sh` → 480 total (matching the CHANGELOG). The handbook table says 21.

**Root cause**: when fixing 1.4.4 M-11 (handbook missing 3 test files / wrong counts), the new 1.5.0 row was added with the wrong count; the handbook table has no machine guardrail (unlike the CHANGELOG, which gained one in 1.4.2). This is the same shape as M-11 recurring.

**Fix suggestion**: change both to 41; add a meta-test asserting "the handbook table covers every file in tests/ with matching counts".

**Side effects**: adding the meta-test means every new test file must also update both handbooks — the same cost as the 1.4.2 CHANGELOG guardrail, but it eliminates this class of drift.

---

### M-7 [medium] Three sets of contradictory numbers in the 1.5.0 measurement docs (20 / 26 / 41)

**Precise locations**

| File | Line | Content |
|---|---|---|
| `docs/measurements/zh/实测记录_1.5.0.md` | `:209` | "新增 20 条，3 条做过变异验证" |
| `docs/measurements/en/measurement-record_1.5.0.md` | `:221` | "26 new tests, 6 of them mutation-checked" |
| `CHANGELOG.md` | `:29` / `:325` | "新增 41 条" / "其中 20 条做过变异验证" |

**Reproduction**: `tests/release-1.5.0.test.js` has exactly 41 `test()` calls; the CHANGELOG mutation table (`:327-348`) has 20 rows; the measurement records say 20/3 and 26/6 respectively, with only 4 rows in each mutation table.

**Root cause**: the measurement records carried forward early draft numbers (20 → 26 → final 41); only the CHANGELOG was updated at version wrap-up. The two language versions even stopped at different drafts.

**Fix suggestion**: unify all three documents on "41 new tests, 20 mutation-checked" and restate the CHANGELOG mutation table; add assertions tying the measurement record numbers to the CHANGELOG.

**Side effects**: documentation only, zero runtime impact.

---

## 3. Low (6 items)

### L-1 [low] `comment_floor` treats invalid `time` differently across platforms
- **Locations**: `server.js:1113` (invalid → `badRequest`); `android/.../NeteaseClient.java:787` and `desktop/src-tauri/src/netease.rs:943-950` (silently fall back to `-1`).
- **Reproduction**: pass `time='abc'`; Node returns 400, Android/Rust treat it as a first-page request.
- **Suggestion**: unify on either error or fallback (fallback preferred, to avoid breaking the frontend's tolerant path).
- **Side effects**: switching to errors would break callers relying on tolerance; confirm the frontend only sends valid cursors first.

### L-2 [low] `glass-lens.js`'s `bound` array only grows
- **Locations**: `app/js/glass-lens.js:91` (`bound=[]`), `:250-256` (`bindOne` pushes without reclamation), `:200-248` (`rebuild` only removes same-named old filters).
- **Reproduction**: repeatedly switching pages / toggling the now-playing view creates new `.np-sheet`/`.toast` nodes; every `scan()` pushes; after a node is removed the record stays, `ResizeObserver` keeps observing a dead node, and `<defs>` keeps its displacement filter forever. Memory and filter count accumulate over long sessions.
- **Suggestion**: in `onResize` / `applyOnOff`, for records with `!el.isConnected`, call `observer.unobserve(el)`, `bound.splice`, and remove the corresponding `<filter>`.
- **Side effects**: delay the check by a frame to avoid deleting records for elements temporarily detached during reflow.

### L-3 [low] Full `tests/run.sh` run is occasionally red (resource contention not fully fixed)
- **Locations**: `tests/desktop-ui-700.test.js:236`; `tests/run.sh:83-94` documents the phenomenon.
- **Reproduction**: one full run this round had 1 failure (`rail='(unset)'`); running that file alone is 3/3 green; another full run was 480/480 green.
- **Suggestion**: set concurrency to 1 for the heavy stage, or add an explicit wait after load.
- **Side effects**: longer full-run time.

### L-4 [low] CHANGELOG's "6 accordion tests" cannot be recomputed
- **Location**: `CHANGELOG.md:29`.
- **Reproduction**: "settings preview" 8 tests + "preview" 6 = 14; the mutation table has 9 accordion-related rows — none is 6; 7 liquid-glass tests is accurate.
- **Suggestion**: state which group the "6" refers to, or replace it with the actual count.
- **Side effects**: none.

### L-5 [low] `server.js`'s `comment_floor` limit has no numeric validation
- **Location**: `server.js:1112` `limit: String(p.limit || 20)`.
- **Reproduction**: passing an arbitrary object gets spliced directly into the upstream body (not a path injection; upstream likely ignores it).
- **Suggestion**: align with `comment_add`: validate `^\d+$` and a 1–100 range.
- **Side effects**: extreme inputs change from 200 to 400.

### L-6 [low] The two new Rust commands have no unit tests; the JS test only checks source strings
- **Locations**: `desktop/src-tauri/src/netease.rs:928/966`; `tests/release-1.5.0.test.js:256-276`.
- **Reproduction**: the Rust test section has no `comment_floor` / `comment_reply` cases; the JS test only asserts "the command name appears in the file", which cannot catch M-2's limit type error.
- **Suggestion**: add table-driven command dispatch tests (string/numeric limit, invalid tid, negative time, 140-char boundary).
- **Side effects**: more tests, no runtime impact.

---

## 4. Last Version's Issues: Verification Status

### 4.1 Baseline note

1.5.0's direct predecessor is **1.4.6**, but 1.4.6 had no external review report (its self-checks are in `CHANGELOG.md:362-535`); the most recent external report is **1.4.4 (28 items)**. This section therefore verifies both lines: the status of 1.4.4's 28 items in 1.5.0, and whether 1.4.6's 7 self-check items landed.

### 4.2 Status of the 28 items from the 1.4.4 report

| ID | Summary | Status in 1.5.0 | Evidence |
|---|---|---|---|
| H-2 | Three undefined-function calls | ✅ genuinely fixed, no recurrence | `accBindDemo`/`accRender`/`accBoxPlay` all defined (`app.js:8525/8440/8554`); new `Netease.commentReplies/replyComment` defined and call names match; `undeclared-calls` test green |
| H-3 / H-4 | i18n SKIP_SEL failing both ways | ❌ **5th recurrence** | new `#cmtReplyUser` missing from SKIP_SEL → **H-1** here; the H-4 half (UI strings stuck in Chinese) did not recur — new UI copy goes through `TT()` |
| H-5 | Two of three stripper guards permanently green | ✅ three guards genuinely fixed; ⚠️ new lexer change opens a同类 new gap | mutation test confirms guards are effective (`app.js:253` leftover line-start comment → exit 1); but backticks inside quoted strings in expr mode still silently leave comments → **M-5** here |
| M-1 | Token validation with zero guard | ✅ genuinely fixed | `tests/server-http.test.js:213` has a same-IP wrong-token case; mutation re-check passed |
| M-4 | bg-idle coverage gap | ✅ genuinely fixed with a catch-all | `responsive.css:960` `html.bg-idle *{backdrop-filter:none!important}` covers new glass elements automatically |
| M-9 / M-10 | CHANGELOG number drift / premise count | ✅ genuinely fixed | `CHANGELOG.md:721` CPU 1255→137 ticks; `tests/bg-idle.test.js:144` third premise added, now 4 premises including .so |
| M-11 | Both handbooks missing files / wrong counts | ❌ **recurred (partially)** | files added, but the new 1.5.0 row says 21 (actual 41) → **M-6** here |
| M-12 | `run.sh` prints a log path then deletes it via trap | ✅ genuinely fixed | `tests/run.sh:161` keeps a log copy |
| M-2 / M-3 / M-5 / M-6 / M-7 / M-8 | malformed JSON / three-platform criteria / bg-idle test precision / Gradle path / Java comment_add validation / evidence doc gitignored | ✅ remain fixed or untouched this round | reviewers checked line numbers item by item, no recurrence |
| remaining Low (L-1~L-10) | dead code / dead CSS / no-op rules / number drift | ✅ no recurrence | not reintroduced this round |

### 4.3 Status of 1.4.6's 7 CHANGELOG self-checks

| Item | Content | Verification |
|---|---|---|
| ① | Sidebar shape decided only at startup | ✅ landed, not regressed this round |
| ② | Hero title overlapping cover (second line of defence) | ✅ landed |
| ③ | Unified cover-load failure fallback | ✅ landed |
| ④ | Network-media self-check (warn after 6 failures) | ✅ landed |
| ⑤ | 5 deb packaging metadata fixes | ✅ all present; desktop reviewer verified `Categories` / `longDescription` / `homepage` / `section` / `postInstallScript` in `tauri.conf.json`, postinst fallback correct |
| ⑥ | 3 real-browser desktop UI tests | ✅ present, but occasionally red under full-run contention → **L-3** here |
| ⑦ | "deb icon directory only half-fixed" wrap-up | ✅ **now complete**: `tauri.conf.json:64-70` removed `128x128@2x.png`, keeps 32/128/icon.png(512); local IHDR check confirms pixel dimensions match directory names, no illegal `@2` directories |

**Conclusion**: most of the 28 items in the 1.4.4 report are genuinely fixed with no recurrence; but **i18n (H-3/H-4) recurred for the 5th time**, **handbook counts (M-11) recurred**, and **the stripper guards were fixed yet the new lexer opened a同类 new gap** — the pattern of "the fix becomes the next round's problem" continues in this repo. All 7 of 1.4.6's self-checks landed; the desktop deb icon issue is confirmed complete.

---

## 5. Items Re-checked and Found NOT to Be Problems

| Item | Conclusion | Evidence |
|---|---|---|
| `glass-lens.js` missing from desktop artifacts | ✅ not a problem | `desktop/dist/` is gitignored (`.gitignore:63`) and rebuilt from `app/` through strip-comments by `build-frontend.sh` every time; source `index.html:988` already includes `<script src="js/glass-lens.js">`, `sw.js:25` pre-caches it, and the build script copies the whole directory. The local missing `desktop/dist/js/glass-lens.js` only means the desktop build wasn't re-run |
| Desktop Rust missing command registrations | ✅ not a problem | `netease` is a single generic command (`main.rs:1969`), `bridge.js:69-72` forwards generically; new `comment_floor`/`comment_reply` branches need no new registration; capabilities unchanged |
| Three-platform comment API paths differ | ✅ intentional | `comment_floor` without v1, `comment_reply` with v1; consistent across server/Java/Rust and `check-manifest-consistency.js` is green |
| Version criterion consistency | ✅ all 8 consistent | `version.json` / `version.js` / `sw.js`(`ripple-150`) / `build.gradle`(150/1.5.0) / `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` / `CrashLog`+`RippleApp`; `version-facts.js --assert` exit 0 |
| Artifact/source equivalence | ✅ byte-identical | `strip-comments.js app /tmp/strip_test_out` exit 0, 1613146→969609 bytes (-39.9%); `android/app/src/main/assets/www`'s app.js/netease.js/version.js/sw.js/index.html byte-identical to the fresh strip output |
| H-5 guardrail mutation effectiveness | ✅ independent criterion still effective | removing the tpl backtick pop makes strip throw "line-start /* remains" at `app.js:253` with exit 1; 7 other nested-template/escape/regex samples all strip correctly |
| CHANGELOG's "480 total / 41 new / 7 liquid-glass" | ✅ accurate | full test run 480/480; `release-1.5.0.test.js` has exactly 41 `test()` calls; 7 liquid-glass tests |
| Historical "not a problem" items from 1.4.4 §6 | ✅ still valid | unwraps only in test code, no microphone ACL, bridge injection path, etc. — not reintroduced this round |
| Current `comment_floor` limit call sites | ✅ not triggered yet | both call sites (`app.js:5581`/`:5626`) pass the default 20; M-2 is latent, not a live failure |

---

## 6. Fix Priority

| Priority | Items | Reason |
|---|---|---|
| **P0 (must fix before release)** | H-1 | i18n 5th recurrence; a one-line change plus `setMaybeRemoteText`, but a meta-test is required or the 6th recurrence is only a matter of time |
| **P1 (must fix before release)** | H-2, H-3 | two fake guardrails: one structurally always green, one still green after all validation is deleted; mutation-test after fixing to confirm they really go red |
| **P1 (schedule)** | M-1, M-2, M-3, M-5 | emoji reply cap inconsistent across platforms (UX), desktop limit silently ignored, stale-track replies inserted, lexer silently leaves comments |
| **P2 (next iteration)** | M-4, M-6, M-7, L-1, L-4, L-5, L-6 | misleading panel, handbook counts, measurement doc numbers, boundary semantics and test coverage |
| **P3 (tech debt)** | L-2, L-3 | filter-array leak, flaky full test run (engineering robustness only) |

> **One line for the maintainer**: this round's problem shape closely matches 1.4.4 — **not "was the feature written", but "is the guardrail really guarding"**. H-2's permanently-green regex, H-3's deletion-safe validation, and M-5's three guards blind to backticks inside quoted strings are all "there is a test, but no guard"; H-1 is the 5th proof that "hand-written SKIP_SEL + newly added DOM that writes remote data" is unsustainable.
>
> Three concrete root-fix directions:
> 1. **Fixing H-1 must not stop at adding one selector** — change `setCmtReplyTarget` to `setMaybeRemoteText(who, user, true)` and add a meta-test that every `.textContent = <variable>` declares remote vs. local. The 1.4.1 report already asserted the hand-maintained list is unsustainable; 1.4.2 fixed one container; it has recurred once per version since.
> 2. **Fixing H-2 / H-3 should copy 1.5.0's own methodology** (CHANGELOG lines 325–357): the mutation must faithfully restore the old form, then run it and confirm the test goes red — don't manufacture another "fake green".
> 3. **Fixing M-1 should unify on code points and add a cross-platform consistency test**, otherwise the same regression that fixed `comment_add` but left `comment_reply` using `length` will happen again on the next new command.

---

## 7. Reviewers and Evidence Notes

- **Reviewers**: 4 independent-context reviewers in parallel — frontend `fe-audit` / desktop `desktop-audit` / Android+build+CI `android-build-audit` / server+tests+docs `server-tests-docs-audit`. The four raw reports are at `.dsh/review_fe_150.md`, `.dsh/review_desktop_150.md`, `.dsh/review_android_build_150.md`, `.dsh/review_server_tests_docs_150.md`.
- **Lead's adjudication of reviewer findings**:
  - **H-1 promoted and verified**: fe-audit reported "nickname translated"; the lead reproduced it with correctly ordered jsdom (`T('深')='Dark'`, control `#npTitle` stays 「深」) and rated it high.
  - **H-2 confirmed**: server-tests-docs-audit reported "fake guard"; the lead extracted the regex literal verbatim from the file and ran it — the old form matched 0 entries, confirming the assertion is permanently green.
  - **M-1 merged across modules**: desktop-audit's "chars().count() differs from the other two" and android-build-audit's "Java length() regression" are one three-platform counting issue; merged into M-1 with server.js / netease.js added.
  - **M-2 downgraded to latent**: desktop-audit reported the limit parse failure; the lead verified both current call sites pass 20, so it is labeled latent rather than a live failure.
  - **L-6 distinguished from H-3**: H-3 is zero behavior coverage for server.js validation; L-6 is no Rust unit tests and JS only checking source strings for the new commands — different files, different guard gaps, recorded separately.
  - **Withdrawn**: reviewers reported "desktop dist missing glass-lens.js" and "desktop missing command registration"; the lead verified `desktop/dist` is gitignored and rebuilt, and `bridge.js` is a generic forwarder — both withdrawn (see §5).
- **Local test checklist**:
  - `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh` → two runs: tests=480 pass=480 fail=0; one run had an occasional desktop-ui-700 failure (see L-3)
  - `node scripts/version-facts.js --assert` → 8 version criteria consistent, exit 0
  - `node scripts/strip-comments.js app /tmp/strip_test_out` → 1613146→969609 bytes, exit 0; H-5 guardrail mutation goes red
  - **jsdom reproduction of H-1**: after `I18n.setLang('en')`, writing 「深」 to `#cmtReplyUser` reads back `Dark`; `#npTitle` reads back 「深」
  - **regex extraction reproduction of H-2**: the file's regex matches the old form 0 times
  - **node reproduction of M-1**: `'😀'.repeat(140)` → length=280 / codePoints=140
  - **stripJs() reproduction of M-5**: 4 quote-with-backtick samples, 3 leave comments behind; scanning 17 js files under app/ found no trigger
  - **Reviewer mutations**: deleting server validation leaves 41/41 green (H-3); restoring old CSS leaves the assertion green (H-2)
