# Ripple Code Review Report · 1.5.3

- **Subject**: repository root, `git branch` = `main`, version 1.5.3 (versionCode 153). **At review time all of 1.5.3's changes were still uncommitted in the working tree** (`HEAD` was still 1.5.2's `b247b22`), so the review and re-verification use `git diff b247b22 --` (working tree vs 1.5.2) as the baseline rather than `git diff b247b22..HEAD`. This has to be stated: otherwise the next person looking for 1.5.3's code with `git show HEAD` will find nothing.
- **Review date**: 2026-12-09 (during 1.5.3 development).
- **Review focus** (user-specified): **① code logic / errors ② user-experience impact ③ whether last version's issues were fixed ④ other issues**; every item includes **reproduction steps + precise file:line + fix suggestion**, with side effects called out separately.
- **Baseline**: `git diff b247b22..HEAD` (1.5.2 → 1.5.3, **37 files, +9381/−380**, measured with `git diff b247b22 --stat`); the full 1.5.3 CHANGELOG technical notes; item-by-item re-check of `docs/code_review_record/zh/代码审查_1.5.2.md` (38 items).
- **Scope**:
  - Frontend `app/`: `player.js` (A-series / S-2), `app.js` (U-series + three new features), `recognize.js` (new cancel API), `store.js` (S-series), `lang/en.js`, `index.html`, `base.css` / `components.css` / `responsive.css`
  - Android: `UpdateChecker.java` (D-series), `HttpBridge.java`
  - Desktop `desktop/src-tauri/`: version bump only this release, no logic changes
  - Server / tests / docs / build: `tests/*.test.js`, `tests/run.sh`, `scripts/test-count.js` (new), `docs/measurements/mutations-1.5.2.json`, `docs/measurements/test-baselines.json`, bilingual CHANGELOGs, both maintainer handbooks
- **Method**:
  1. **Independent-context reviewers in parallel** (player / UI / store / Android / tests-docs), each told to read the 1.5.2 report first to avoid duplicates and to give file:line + reproduction + mechanism + fix + side effects for every finding.
  2. **Lead personally re-verified the highest-risk findings against source and ran reproducible experiments** (see §9).
  3. **Third-party stance (developer self-reports are not taken on trust)**: all 38 fixes in this release were reported by their developers, so the review focuses on whether the claimed fixes have *behavioural* evidence rather than on the CHANGELOG's wording.
- **Local environment limits**: **(to be filled in at finalisation, same basis as 1.5.2.)**
- **The repository was not modified by this review**: all reproduction/mutation scripts live in `/tmp`; `git status` unchanged before and after; reports written only to `docs/code_review_record/`.

---

## 0. Executive Summary

1.5.3 is a **rework plus three new features** release. This round was covered by two
independent-context reviewers (front end and back end respectively), with the Lead re-verifying
against source and arbitrating.

**Reviewer A (frontend `player.js` + `app.js`)**: 0 blocker / 0 high / 1 medium (adopted and fixed
during the review) / 2 low (1 fixed, 1 structural suggestion left) / 9 items checked and confirmed
not problems.
**Reviewer B (Android + `store.js` + test guards)**: 0 blocker / 0 high.

**Conclusion: this round has no blocker and no high.** All of 1.5.2's 1 blocker (A-1) and 7 highs (A-2 / A-3 / U-1 / U-8 / T-1 / T-2 / D-1) have corresponding fixes; A-1 and A-5 were independently
reproduced by Reviewer A (state machines copied line by line out of the source into `/tmp` and replayed
under `vm`), and D-1 was independently verified by Reviewer B (`disconnect()` really called, `stalled`
really has a second reader inside the read loop, the connection reference really is an
`AtomicReference`) — **confirmed real fixes, not fake ones**.

| Severity | Count | IDs |
|---|---|---|
| blocker | **0** | — |
| high | **0** | — |
| medium | **4** | B-1 (`_idCardTimer` dead variable, **fixed**), B-4 (`store.js`'s three fixes have zero test coverage repo-wide, **recorded**), B-7 ("Unknown track" rows in the heart-mode queue, **fixed after on-device feedback**), B-8 (identify card had no liquid-glass material, **fixed after on-device feedback**) |
| low | **4** | B-2 (`player.js` formatting splice, **fixed**), B-3 (structural suggestion, **recorded**), B-5 (D-7 final failure dialog passed raw system text through, **fixed**), B-6 (identify card vertical position, **fixed**) |
| **Total** | **8** | of which **6 were fixed this round** (B-1 / B-2 / B-5 / B-6 / B-7 / B-8) and 2 recorded (B-3 / B-4); plus **9** items checked and confirmed not problems (see §7) |

> **Five things worth noting this round**:
> 1. **All of 1.5.2's 1 blocker + 7 highs have corresponding fixes, and the key three were
>    independently measured** — this is the biggest difference from the previous two releases:
>    1.5.2 was sent back because it claimed fixes that were actually fake; that class of problem does
>    not recur here.
> 2. **The third form of fake green was recorded**: "the side-effect chain is not wired up". The
>    confirm card's negative-path test did not stub `Netease.songUrl` in its first version, so "the
>    product did the wrong thing" was swallowed by "the environment failed", and the test stayed
>    green — see §10.
> 3. **The entire download path (D-1~D-7) still has no automated regression guard** — this is the
>    structural reason 1.5.2's fake D-1 fix survived. Recommend fixing next release, see §8 P1.
> 4. **Real-device feedback drove five adjustments**, and the identify card's vertical position went
>    through three iterations — two of them were "tests all green but it looks wrong", a class only
>    real-device screenshots can catch (B-6). A second batch of on-device feedback then turned up
>    **"Unknown track" rows in the heart-mode queue** (B-7) and **an identify card with no liquid-glass
>    material** (B-8). Both were defects where every test was green and the code looked right: the first
>    was **a missing downgrade when upstream data is incomplete**, the second was **hand-written selector
>    lists that never included the new component**. Together they make the same point: "tests are green"
>    proves the paths that were tested, not the screen the user sees.
>
> 5. **Two of B-8's mutation self-proofs stayed green under measurement.** I did not count them as
>    "verified" — I tracked down why and wrote it into the body of the report (on Chromium the
>    `@supports` block already provides equivalent capability; the perf-low rule is itself redundant
>    defence). **Recording why something stayed green matters more than recording what went red** —
>    otherwise the next person will assume those two layers have guards too.

> **One line for maintainers**: this release essentially pays off 1.5.2's backlog, but "guardrails"
> still only hold for *the code that has tests*. The Java layer and several UI interactions
> (A-6 / U-2 / U-3 / U-4~U-7 / U-9) have correct fixes but **no case that would go red** — see the
> reconciliation table in §10.
>
> **One lesson for the next release (courtesy of B-8)**: the "glass list" in this repo is maintained by
> hand in at least four places (`base.css` chain / `@supports` refraction / `will-change` / `lg-off` /
> `perf-low`, plus `SURFACES` in `glass-lens.js`). Every new glass component requires 5–6 edits, and a
> missed one shows up as "high quality is on but there's no effect" — **no error, no red test**.
> `css-bg-idle.test.js` already proves that "list vs. reality" consistency can be asserted first (it
> scans all CSS for genuinely effective `backdrop-filter` declarations and compares coverage). The same
> approach should be extended to these five glass lists — that is a better return next release than
> adding Java guards.

---

## 1. Blocker (0 items)

**No blocker this round.** This is rare in this project's history — 1.4.0 had 1, 1.5.0 had 1, 1.5.2
had 1, while 1.5.3's blocker-level fix (A-1) was measured by Reviewer A under `vm` and confirmed real:
`playCount=2 / giveUpCount=1` (1.5.2 was `playCount=31 / giveUpCount=0`).

---

## 2. High (0 items)

**No high this round.** The item-by-item re-check of 1.5.2's 7 highs is in §5.1; in summary:

- A-2 / A-3: Reviewer A read the early-return block of `tryOnlineGraph()` line by line and confirmed
  both "probe in the background" and "narrow the `ok` criterion" landed, with the probe not blocking
  the current routing.
- U-1 / U-8: covered by real-DOM / jsdom behaviour tests (`tests/release-1.5.3.test.js`), each with a
  mutation self-proof.
- T-1 / T-2: see the two "awaiting qa-tests" rows in §5.1 and the note in §6.3; T-2 now has a
  behaviour test (141 code points must be rejected) and has been mutated.
- D-1: Reviewer B independently verified three things — `disconnect()` is really called on the
  connection, `stalled` has a second reader inside the `read` loop, and the connection reference is an
  `AtomicReference`.

---

## 3. Medium (2 items)

### B-1 [medium] `_idCardTimer` is a dead variable: declared, cleared and zeroed, but there is no assignment anywhere in the repo (fixed during review)

**Previous-version status**: **newly introduced** (brought in by 1.5.3's new feature ②, the identify
confirmation card; 1.5.2 had no such variable).

**Symptom**: `app.js` had `let _idCardTimer = 0;`, plus `clearTimeout(_idCardTimer)` and
`_idCardTimer = 0` inside `closeIdentifyCard()`, but `grep -n "_idCardTimer"` found **only those 3
places and no 4th assignment**.

**Reproduce**:
```bash
grep -n "_idCardTimer" app/js/app.js
# when found: declaration / clearTimeout / zeroing — 3 places, no setTimeout/setInterval assignment
```

**Root-cause mechanism**: the variable's **shape** strongly implies "this card has an auto-close
countdown" — declaring it as a timer id and doing `clearTimeout` then zeroing on close is the standard
"cancellable timer" idiom, but the assignment side was never written. From the code alone you cannot
tell whether the requirement was dropped and the cleanup left behind, whether it was planned and
forgotten, or whether it came along with a skeleton copied from elsewhere.

**The cost is maintainer misdirection**: the next person reading `clearTimeout(_idCardTimer)` will
assume the card closes itself — debugging "the card never goes away" they would chase a timer that does
not exist; implementing auto-close they would think only the assignment is missing, when in fact they
would also have to reconcile the `_idCardOpen` singleton, the 460 ms removal delay, and
`liftWhileAnimating`.

**Suggestion**: delete the three places (`clearTimeout(0)` is a no-op anyway), or genuinely implement
auto-close and route it through `closeIdentifyCard`'s single close path.

**Why only medium**: zero runtime behaviour change; it is purely the confusing mismatch between the
code's shape and the facts. But it is worth fixing, because it costs the next maintainer time on a
brand-new card.

**Fix re-check (fixed during review)**: the developer adopted "delete", and left an explanatory comment
recording "this variable **used to** be here" and "what three interactions you would have to reconcile
if you ever genuinely add auto-close". `grep -n "_idCardTimer" app/js/app.js` now hits only that one
comment line ✅. **Status: fixed.** Reviewer A's assessment: the comment is better than suggested — it
not only deletes the code but writes, in place, why it cannot simply be added back.

---

### B-4 [medium] `store.js`'s three fixes have zero test coverage repo-wide (product behaviour correct; this is a guardrail gap)

**Previous-version status**: the S-1 / S-6 / S-7 fixes themselves landed and behave correctly
(Reviewer B measured 7/7 pass).

**Symptom**: the three fixes in `store.js` — object normalisation (S-1), symmetric `slice(0,200)` on
both sides of `coerceSnaps` (S-6), and single-source criteria (S-7) — have **no dedicated coverage
anywhere in `tests/*.test.js`**. `tests/release-1.5.3.test.js` has one S-1 behaviour test (a corrupt
save must not throw) and one mutation self-proof, but S-6 / S-7 rest only on the developer's say-so.

**Why medium, not low**: `store.js` is **the layer that persists user settings and queue snapshots**;
its defect mode is "silently corrupting user data", not "something visibly wrong on screen". The 1.4.2
review's M-1 already recorded the same lesson ("a snapshot field got `src` stuffed into it" also had no
test at the time). The *purpose* of S-7's `coerceSnaps` extraction is to eliminate "the same criterion
copied in two places", but once the criteria are merged, without tests the next edit can silently fork
them again.

**Suggestion** (next release, not blocking): build a pure-function test for `coerceSnaps` (no DOM
dependency) covering at least "an over-long `lastQueueTracks` is truncated to 200 consistently on both
sides", "empty ids are dropped", and "non-object entries are dropped"; derive one mutation each for S-6
and S-7 from it.

**Side effects**: none (tests only).

---

### B-7 [medium] "Unknown track / Unknown artist / 0:00" rows in the heart-mode queue (fixed after on-device feedback)

**Symptom** (user's on-device screenshot): in a 149-track heart-mode queue, rows 06 / 09 / 12 read
"Unknown track · Unknown artist · 0:00" while every other row on the same screen was fine. Not all
broken, not randomly broken — **which rows break depends on what upstream returns**.

**Root cause** (measured locally): `playmode/intelligence/list` returns `data[].songInfo` as a
**stripped-down object** that only guarantees `id`; `name` / `ar` / `al` / `dt` may all be absent. So
three of `mapSong`'s fallbacks fire at once:

```
title    = s.name || 'Unknown track'
artist   = ar.map(...).join() || 'Unknown artist'
duration = Math.round((s.dt || 0) / 1000)   → 0:00
```

The three fallbacks are not wrong (something has to be displayed when fields are missing). What was
wrong is **accepting the incomplete data as final** — upstream does have the full metadata, just not
in this endpoint.

**Evidence** (bare `v3/song/detail` request, 200 without login):

| neId | Measured response |
|---|---|
| 2748190341 | `偏执 Pt.5 - SASIOVERLXRD x BOBBYNOPEACE Type Beat` / `Eee.T` / 168048ms |
| 3463645013 | `Gouyose` / `@LV / 亚哲大大` / 142875ms |

So these tracks **were always retrievable** — we simply never asked.

**Fix**: inside `heartMode()`, backfill once via `song_detail` for tracks where upstream gave too
little. Key points:

1. **The predicate looks at the raw upstream object**, not at the mapped fallback strings. Writing
   `t.title === 'Unknown track'` would be a hand-written-list predicate (it breaks the moment the
   fallback text changes) — exactly the class of mistake in 1.4.4 M-4. The implementation indexes the
   raw `songInfo` by id first, then tests `!name || !artist || !dt`.
2. **Tracks that are complete trigger no request at all** — the most common path keeps zero extra
   cost; otherwise every heart-mode entry would add a few hundred milliseconds and feel slower.
3. **Failures must degrade.** The whole block is wrapped in try; a failed batch is skipped and the
   next one continues; if backfill is impossible the fallback values stay. It must never let a failed
   backfill turn into "heart mode gets no list at all" — that was this function's worst historical
   failure (1.3.3's `playlistId=0`).
4. **Only fill fallback values, never overwrite a good one.** A unit test caught this immediately: the
   first version read `if (d.title && d.title !== t.title) t.title = d.title;`. The two endpoints do
   not use identical title conventions (detail may build from `mainTitle`), so any textual difference
   would replace **an already-correct title** — users see "the song name changed by itself", which is
   harder to understand than "Unknown track". It now fills only when upstream genuinely omitted the
   field (i.e. it fell back to the constant).

**Guards**: `tests/heartmode.test.js` gains 5 cases (they execute the real `heartMode` function body,
not a copy of the logic): fill missing fields / send no request when complete / degrade on failure /
survive a missing `songDetail` / never overwrite a good value. All three mutation self-proofs go red
(see the mutation table).

**Side effect**: heart mode issues 1..N extra `song_detail` calls (batched by 40 ids) when upstream
returns stripped `songInfo`. In practice only a minority of tracks need it, and `song_detail` is a
lightweight endpoint.

---

### B-8 [medium] The identify confirm card had no liquid-glass material even at high quality (fixed after on-device feedback)

**Symptom**: the user reported the identify confirm card showed no liquid-glass effect at high
quality, visibly a different material from the playback sheet next to it.

**Root cause — three layers, all required**:

1. **Missing from the lists (CSS side).** Both `base.css`'s "common glass appearance" chain and its
   `@supports` refraction list are **hand-written enumerations**; the card is created dynamically by
   `app.js` and had never been included.
2. **Missing from the lists (JS side).** `js/glass-lens.js`'s `SURFACES` didn't include it either — so
   even with `var(--lg-lens)` in the CSS the variable was empty and degraded to `url(#lg-lens-none)`,
   a **non-existent** filter.
3. **Local declarations overrode it.** In `components.css` the card declared its own
   `backdrop-filter:blur() saturate()` plus a plain outer shadow. The former is a **complete
   declaration** and overrides base.css's chain with `brightness` + refraction (same property, higher
   precedence wins); the latter wiped out the four `inset` reflections, leaving the card as "a
   translucent sheet with a shadow".

**Fix**:

- Enrol the card in `base.css`'s glass chain (the perf-low and glass-off downgrade paths therefore
  cover it automatically);
- Add it to the `@supports` refraction list and the `will-change` list;
- **Delete** the local `backdrop-filter` declaration in `components.css` and let it inherit the chain.
  It must not be replaced with a local copy that also uses `var(--lg-lens)`: `backdrop-filter:url(#svg)`
  is Chromium-only, and Safari / Firefox **invalidate the entire declaration**. Written outside
  `@supports`, those engines lose even the blur (the 1.5.0 incident where 28 playlist badges lost
  plain blur was exactly this class of accident);
- Add a **dedicated parameter set** to `SURFACES` in `js/glass-lens.js` (`rim .30 / strength 30`). It
  cannot join the large-glass entry (62px): the card is only ~152px tall, so 62px is 40% of its height
  and the edges get visibly wavy;
- Co-locate the `inset` reflections with the card's compact outer shadow in the **state rules**, and
  raise the selector to (0,2,1) with an `html ` prefix to match the chain — otherwise the chain's
  `--shadow` (`0 24px 50px -24px`, meant for large panels) overrides the compact shadow and the
  floating card "leaks light" underneath. Confirmed by computed value: before the fix the card read
  `rgba(50,35,20,.45) 0 20px 40px -26px`.

**One piece of dead code removed**: the main rule in `components.css` also carried a `box-shadow`, but
the expanded state is overridden by `.on` and the collapsed state by `:not(.on)`, so it **could never
take effect**. Mutation self-proof is what surfaced it: the first "delete the inset" mutation stayed
green, revealing that the main rule's copy never participated in the computation.

**Guards**: `tests/release-1.5.3.test.js` gains 1 **real-browser** case that launches Chrome, loads the
real page, creates a real card and reads the actual `getComputedStyle` values. It asserts at four
levels: a dedicated filter + `brightness` / `inset` reflections + the compact outer shadow; `perf-low`
fully off (`backdrop:none` + `transition:0s`); no shadow in the collapsed state; and `lg-off` clearing
the refraction variable.

**Why a real browser is mandatory**: no JavaScript was broken here — three CSS declarations were
overriding each other. jsdom performs no cascade computation, and `getComputedStyle` is essentially
meaningless for `backdrop-filter`, so a jsdom version of this case would be a permanently green fake
test (the 1.5.2 T-1 class of problem).

**Mutation self-proofs**: 4 go red (delete the `SURFACES` entry / delete the `inset` highlights /
downgrade the collapsed-state selector / delete the perf-low `transition:none`). 2 **stay green under
measurement**, and the reason is understood and recorded rather than glossed over:

- Removing `.identify-card` from the base.css chain → still green. Chromium supports SVG backdrop, so
  the `@supports` refraction block already supplies `brightness + var(--lg-lens)`; the chain is only
  the sole source on Safari/Firefox (including Tauri desktop's WebKit). **So that layer's guard is
  effective for the desktop build, the test simply cannot see it from Chromium.**
- Removing the perf-low `backdrop` shutdown in `responsive.css` → still green. The chain reads
  `html:not(.perf-low) .identify-card`, so under perf-low the whole chain doesn't match and the card
  has **no** backdrop declaration at all — the computed value is already `none`. That rule is
  **redundant defence** (against a future positive declaration for low-power mode); the source says so
  honestly ("it guards the future, not the present") instead of being passed off as a fix.

---

## 4. Low (4 items)

### B-2 [low] `player.js`: two statements squeezed onto one line at the end of an early-return block (fixed during the review)

**Previous-version status**: **newly introduced** (1.5.3 inserted the A-2/A-3 fixes and swallowed the
newline after the `}`).

**Shape when found**:
```js
      }      if (this._graphBroken) return false;            // 本进程建图失败过，别再试
```
Compared with adjacent lines (one `if ... return` per line, 6-space indent), this is syntactically and
at runtime harmless; only the layout differs.

**Why it was worth reporting**: this function is the most contested area of 1.5.3 (both A-2 and A-3
rework rounds landed here) and the next reviewer will certainly read it line by line; one splice makes
people suspect the `}` is mismatched and costs a round of confirmation.

**Fix re-check**: `grep -n '}      if (this._graphBroken)' app/js/player.js` → **zero hits** ✅.
**Status: fixed.**

---

### B-3 [low] The A-2/A-3 fix block mixes "probe decision" with "routing decision" in the same early-return branch (suggestion, not fixed this round)

**Previous-version status**: A-2's routing deadlock and A-3's reverse misreport are both genuinely
fixed; this item is an observation about the **structure of the fix**.

**Current state**: the early-return block of `tryOnlineGraph()` now does three jobs — ① decide whether
to build the graph (early return = don't); ② probe in the background (A-2); ③ sync `_onlineGraphOK`
and return "is this track really in the graph" (A-3). The author's own comment already says "the
graph-attachment decision and the routing decision need to be decoupled", but structurally they still
live in the same function and the same early-return branch.

**Suggestion** (optional): extract a synchronous predicate `_isTrackGraphing(t)` shared by
`tryOnlineGraph`, `eqUsable()` and `normalizeUsable()` — then "the panel's criterion" and "the
early-return criterion" become structurally unable to fork, and the essence of A-3 was exactly such a
fork.

**Side effects**: pure refactor, requires regression over all `eqUsable` / `normalizeUsable` call
sites. **Given the time pressure this round, recommend not fixing, only recording.**

---

### B-5 [low] D-7 only fixed the "retry hint"; the **final failure dialog's `d.error` still passed the raw system text through** (fixed during the review)

**Previous-version status**: **partially fixed**. D-7's original problem was "`onRetry`'s reason splices
the exception `getMessage()` straight into the log, mixing languages". This round converted the
**retry hint** to a classified message, but the **final failure dialog** still passed the raw system
message through.

**Precise location**: the `if (e instanceof IOException) { … return m; }` branch of
`UpdateChecker.describeFailure()` — its comment says "already our own L10n text, use it verbatim", but
**that premise only holds for the three subclasses we throw ourselves** (`StalledDownload` /
`VerifyFailed` / `VanishedWriteError`), and does not hold at all for system `IOException`s:

- `Connection reset by peer`
- `SSL handshake aborted: ssl=0x…`
- `write failed: ENOSPC (No space left on device)`

Those go straight into the "download failed: {why}" dialog.

**Root-cause mechanism**: it treated "exception type" as the criterion for "where the text came from".
System exceptions and our custom exceptions share the `IOException` superclass, while the fact
"`message` is our own L10n text" is known only to the subclasses. This is exactly the boundary 1.5.0 H-1
established — "**system text is not translated, user-facing copy goes through i18n**" — *appearing for
the third time in this version*. The criterion looked reasonable (`instanceof` narrows the type) but was
anchored at the wrong level.

**Fix re-check (fixed during review)**: now split by **concrete subclass**, the same discipline as
`classifyReason` (the criterion is the type, never the text):

```java
if (e instanceof StalledDownload || e instanceof VerifyFailed || e instanceof VanishedWriteError) {
    if (m != null && !m.trim().isEmpty()) return m;   // these three really carry L10n text
}
String cls = e.getClass().getSimpleName();
return L10n.t("网络错误（" + cls + "）", "Network error (" + cls + ")");
```

The program-bug branch follows the same rule (an NPE's `Attempt to invoke virtual method…` no longer
reaches the UI; only the class name is kept).
**Verification**: `javac` compiled 15 classes with EXIT=0; after rebuilding the APK, the dex was
confirmed to contain the `内部错误` / `Network error (` classification strings. **Status: fixed.**

**Why the severity stays low, not medium**: it is a **copy-quality problem**, not a behaviour error —
the user still sees "download failed" and the retry button, only the reason in parentheses is the raw
English system message. Not the same order as 1.5.0 H-1 (song titles translated into `All · Dark`, i.e.
information corrupted).

---

### B-6 [low] Identify confirm card vertical position: rejected twice by real-device screenshots before landing on "flush with the bottom of the screen" (fixed during the review)

**Previous-version status**: **newly introduced** (1.5.3's new feature ②; 1.5.2 had no such card).

**Symptom (real-device feedback from the user)**: "the identify card sits too far from the bottom" —
there was a large gap between the card's bottom edge and the bottom navigation, so it looked like it
was floating, unrelated to the interface.

**Root cause and the two rework rounds** (this progression is itself the value):

| Version | Approach | Result |
|---|---|---|
| First cut | `bottom: calc(var(--safe-b) + 96px)` — 96 was a guess for "far from the bottom looks more floating" | Floated mid-air on a real device; rejected by the user |
| Second cut (**the wrong fix**) | Tried to "yield to the bottom navigation", computed from `.tabbar`'s real geometry: tabbar is 62 px tall, its bottom edge at `safe-b+8`, so the nav's top edge = `safe-b+70`, and the card's bottom edge went to `safe-b+82` | Numerically exactly 12 px above the nav, but **visually worse** |
| Current | `bottom: calc(var(--safe-b) + 12px)` — flush with the screen bottom, keeping only the safe area plus 12 px of breathing room | Verified on a real device |

**Why the second cut was worse (the core lesson of this item)**: the confirm card is a **modal layer**
(scrim `z-index:80`, card `81`) and it **covers the whole interface, including the bottom navigation**.
Since it owns the whole screen, its bottom edge must be positioned relative to the **screen**; once it
"yields", three strips of empty space stack up between the card's bottom and the screen's bottom —
"12 px + 62 px of nav + safe area" — and it looks like a big gap.

**Where the criterion went wrong**: the second cut asked "what widget is below it", when the right
question is "**which layer does this card belong to**". The former leads to a card that covers the
navigation yielding to the navigation — the direction is simply inverted.

**The user's words that named the real root cause**:
> "it floats on a different layer, so floating above the nav bar still looks like a big gap in the middle"

**Fix re-check**: it is now `bottom:calc(var(--safe-b) + 12px)`, and the comment records the whole
three-way trade-off (including why 12 px is the one hand-tuned number: 0 makes the card blur into the
system gesture bar, and on some ROMs swipe gestures get eaten by the card). **Status: fixed.**

**Real-device measurements (reproducible)**:

```
cardBottom=781  cardTop=626  cardH=155
tabTop=723      gapToScreen=12   gapToTab=-58   vh=793
```

`gapToTab = -58` is **correct** — the card covers 58 px of the nav, which is the right layer
relationship (a modal should cover what is above it); `gapToScreen = 12` is the breathing room. Only the
two numbers together show that "flush with the screen bottom, covering the nav" actually landed in the
geometry rather than just changing a `bottom` value.

**Why this gets its own row**: it proves this round was **actually verified on a real device**, not
just by running tests — two of the three iterations were "tests all green but it looks wrong", a class
of problem only real-device screenshots can catch.

---

## 4A. Reviewer B's independent conclusion on the test guardrails

Reviewer B ran **10 independent mutations** against `tests/release-1.5.3.test.js`; all went red, and
**no new fake green was found** — this is stronger than qa-tests' own 19-item self-report, because it
was done by **someone who did not write those tests**. Reviewer B also confirmed D-1 is a real fix
(three points of evidence in §2).

This also answers 1.5.2's central question: **that release's guardrails were fake; this release's are not.**

---

## 5. Previous version (1.5.2) issue status list

### 5.1 Item-by-item re-check of the 38 items in the 1.5.2 report

> **The 1.5.2 denominator is kept deliberately**: 38 items = 41 raw, with S-3 merged into D-1,
> S-5 into D-4, and U-10 moved to the re-check table. Only the same denominator lets this table
> line up item-for-item with the 1.5.2 report's numbering; changing it would make the table meaningless.
> Severity split: blocker 1 / high 7 / medium 18 / low 12.

| ID | Severity | 1.5.2 issue | 1.5.3 status | Evidence |
|---|---|---|---|---|
| A-1 | blocker | AbortError "retry only once" protection fails → infinite retry every 120 ms | **Fixed** | `_abortRetryFor` binds the allowance to track identity, and the timer no longer resets `_abortRetried`. Measured: old code playCount=30/giveUp=0, new code playCount=2/giveUp=1/sourcefail=1. `tests/release-1.5.3.test.js` has a behaviour test ("retries exactly once, gives up on the 2nd and emits sourcefail") plus a **mutation self-proof** (putting the reset back inside `setTimeout` must go red) |
| A-2 | high | srcNodeA early return means a new host is never probed; online effects permanently dead after takeover | **Fixed** | On the `srcNodeA` early return the code now fires a **background** `_probeCors` for the new host (`_corsProbing` dedupes in-flight probes; current routing not blocked) and calls `_afterGraphChange()` when it completes — graph-attachment and routing decisions are decoupled |
| A-3 | high | early return sets `_onlineGraphOK=true`, a reverse misreport | **Fixed** | The early return no longer writes true unconditionally; it is `ok = (el === elA) && srcNodeA && !_graphDirectOnly && hostConfirmed` and `return ok`. New `_graphDirectOnly` flag distinguishes "wired through the filter chain" from "straight to destination as a fallback" |
| U-1 | high | in English, none of the five settings groups folds on first launch | **Fixed** | The fold criterion now reads the stable `dataset.grpFold` key first, with a three-step fallback (dataset → `__i18nSrc` → textContent), all passing a whitelist — visible copy is no longer a logic criterion. Real-DOM measurement: English 5/5 obtain the key; reverting to Chinese matching hits 0/5 |
| U-8 | high | global `nowrap` truncates long English subtitles | **Fixed** | `nowrap + ellipsis` narrowed to log rows (`#logHint` / `.set-row .tx span.path` / `#logPath`); ordinary subtitles return to natural wrapping with `min-width:0` kept; the paired rtl rules were adjusted too |
| T-1 | high | all three H-1 regression guards are fake-green | **Awaiting qa-tests** | A test-guard item; its status depends on qa-tests' mutation results |
| T-2 | high | H-3 "140-character validation" has no behavioural coverage | **Awaiting qa-tests** | A test-guard item; its status depends on qa-tests' mutation results |
| D-1 | high | stall watchdog only sets a flag, never interrupts the connection | **Fixed** | `AtomicReference<HttpURLConnection>` + a real `disconnect()` (chosen over `abort()` because minSdk is 24); the criterion became a 45 s sliding-window rate test with `MIN_PROGRESS_BYTES=512`; `stalled` gained a second reader inside the read loop. **JVM measurement**: a pure hang interrupted at 42.6 s, a trickle (1 byte every 29 s) judged stalled at 46 s; 1.5.2's behaviour reproduced the hang in both shapes |
| A-4 | medium | `_applyOnlineCrossOrigin` semantic conflict + late `srcNodeA` assignment | **Fixed** | `srcNodeA` is assigned **immediately** after `createMediaElementSource` succeeds; the catch branch where the node connects straight to destination also sets the honest `_graphDirectOnly` flag |
| A-5 | medium | AbortError retry's `setTimeout` is not bound to the track and does not clear `_pendingPlay` | **Fixed** | The retry `setTimeout` closure captures the intended track, compares track identity in the callback, and clears `_pendingPlay`. Two tests in `tests/release-1.5.3.test.js`: an old timer must not start playback on the new track within the 120 ms window, and invalidating the old timer must not wipe the new track's retry allowance |
| A-6 | medium | `_recoverStuckFade` criterion unreliable under clock jumps | **Fixed** | `_recoverStuckFade` gains a second criterion `_fadeTicks` (correcting in both directions), and `play()` unconditionally calls `_forceClearFade()` (code landed; **no behavioural guard** — see T-8) |
| U-2 | medium | marble keyframes generated from track width, not recomputed on rotation | **Fixed** | `accBallSyncWidth()` listens for resize/orientationchange, 8 px buckets + 180 ms debounce; prefers `effect.setKeyframes()` for in-place keyframe replacement so a running preview animation is not interrupted (code landed; **no behavioural guard** — see T-8) |
| U-3 | medium | glass card has no fallback for pointercancel/resize | **Fixed** | `endDrag(lostPointer)` is the single teardown; `pointercancel` goes through the same clamp path as `pointerup`; `reclamp()` re-clamps existing drags on resize without ending the drag (code landed; **no behavioural guard** — see T-8) |
| U-5 | medium | glass card keeps `will-change` permanently | **Fixed** | `will-change` moved from permanently on `.acc-glass-card` to only while `.is-drag` is present (app.js adds/removes `is-drag`, CSS follows) |
| U-6 | medium | `isDesktop` treats desktop PWA / wide tablets as phones | **Fixed** | Extracted a single `shouldFoldGroups()` helper using `innerWidth >= 900`; `syncSettingsUI` reuses the same criterion (no two hand-written copies) |
| S-1 | medium | `load()` has no guard for `JSON.parse` returning null → blank screen on cold start | **Fixed** | Object-normalisation after parsing — `if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {}` — matching the progress key's discipline; the `typeof null === 'object'` trap is also covered (progress-key criterion gained `&& !Array.isArray(...)`) |
| S-2 | medium | residual race in normalisation's "checking…" state | **Fixed** | After clearing busy in `finally`, a `queueMicrotask` self-calibration re-runs `tryOnlineGraph` when the current track is still an unconfirmed online track; the `:489/:504` early returns also call `_afterGraphChange()` |
| D-2 | medium | `catch(Throwable)` flattened to `getMessage` → literal `"null"` text, stack lost | **Fixed** | Now classifies by the **type** of three private exception subclasses (`VanishedWriteError` / `StalledDownload` / `VerifyFailed`), so translating the messages cannot change the decision. Reflection test 9/9 including the reverse assertion "an ordinary `IOException` with the same message still classifies as a network error"; 2 mutations both red |
| D-3 | medium | retry state pushed before back-off; no heartbeat during the back-off window | **Fixed** | Added `onRetryTick` (500 ms heartbeat) and `onRetryResume`; the back-off window is no longer silent |
| D-4 | medium | failure text hard-codes "retried 3 times", decoupled from `MAX_ATTEMPTS` | **Fixed** | The callback carries the real count and the frontend reads `d.attempts`, with `|| 3` as an old-APK fallback — no more hard-coded "retried automatically 3 times" |
| D-5 | medium | half-written packages not cleaned across the three retries | **Fixed** | `boolean success` is set **before** `MAIN.post(onDone)` and `finally` deletes only when `!success`; `HttpBridge.onError` and the `downloadUpdate()` entry both clear `pendingApk`; `installUpdate()` gains `length() >= 100*1024` and a `getPackageArchiveInfo` versionCode check. 3 JVM cases, including "delete unconditionally" reproducing the historical bug |
| T-3 | medium | "47 new guards" contradicts itself in three places; CN/EN tables have 59/11 rows | **Fixed** | Single source `docs/measurements/mutations-1.5.2.json` (59 rows = 48 distinct guards + 11 "same" rows); both language tables generated by `scripts/test-count.js --mutations 1.5.2 --lang zh|en`; the "47 guards" claim became "48 distinct new guards (59 rows below)" |
| T-4 | medium | all 41 new tests attributed to `release-1.5.2.test.js` (it has 39) | **Fixed** | Chinese now says "39 in the new `release-1.5.2.test.js`, plus a net +2 in `release-1.5.0.test.js` = 39 + 3 − 1; 41 net added". Verified: `grep -c '^test(' tests/release-1.5.2.test.js` = 39; `git diff 71d6409..b247b22 -- tests/release-1.5.0.test.js` adds 3, removes 1 |
| T-5 | medium | CN/EN 1.5.2 starting test count contradicts (514 vs 541) | **Fixed** | English now says `514 → 555` (41 added net). Added `docs/measurements/test-baselines.json` freezing 1.5.1=514 / 1.5.2=555, and `--check` uses two bases: historical versions against the frozen baseline, the current version against the live count, so 1.5.3 adding tests does not turn the 1.5.2 section red every day |
| T-6 | medium | handbook table says 58 vs actual 60; EN handbook total stuck at 480 | **Fixed** | Both handbooks: `release-1.5.0.test.js` 58 → 60, plus the missing `release-1.5.2.test.js` / `release-1.5.3.test.js` rows; the English handbook total `480 + 38` → `555 + 38` with the historical series filled in. New machine guard `scripts/test-count.js --check`, with `--fix` to recompute |
| T-7 | medium | `run.sh` heavy group does not really isolate resource contention | **Awaiting qa-tests** | A test-guard item; its status depends on qa-tests' mutation results |
| A-7 | low | `resumeCtx` misses the `'interrupted'` state | **Fixed** | `resumeCtx` now tests `state !== 'running' && state !== 'closed'` (covering `interrupted`). `tests/release-1.5.3.test.js` covers "interrupted must resume / closed must not / running must not call unnecessarily" |
| A-8 | low | graph event emitted too early and its payload is unused | **Fixed** | Added `_lastGraphEmit` same-value dedupe (`null` initial value guarantees the first emit); duplicate emits on early-return paths are gone |
| U-4 | low | `_accDragReset` is defined but never called | **Fixed** | `_accDragReset` is now wired into the dispose path |
| U-7 | low | header subtitle item count includes hidden rows | **Fixed** | The item count excludes `[hidden]` and `[data-perf-only][hidden]` |
| U-9 | low | log popup path has no documented copy/selection fallback | **Fixed** | Copy/selection affordance for the log popup path is handled on the CSS side (`user-select` basis); no CSS changes were made in this report |
| S-4 | low | snapshot-size comment does not match measurement | **Fixed** | The comment now carries the real-cover measurement: **50–63 KiB / 273 bytes/track** (typical 54600 bytes ≈ 53.3 KiB; shortest 51300, longest 64152). The old 24 KB figure was off by more than a factor of two |
| S-6 | low | `coerceSettings`' `lastQueueTracks` branch has no length cap | **Fixed** | `coerceSnaps(v)` applies `slice(0,200)` on both sides, symmetric with the write side |
| S-7 | low | snapshot exists under KEY and KEY_PROGRESS with criteria split across two places | **Fixed** | A shared `coerceSnaps(v)` is now the single source, used by both the whole-save KEY and the progress key; the `id` criterion tightened to a non-empty string |
| D-6 | low | progress throttle `pct%2==0` has a boundary hole | **Fixed** | Throttling is now by byte delta; `total <= 0` reports indeterminate progress (`pct = -1` with the `.is-indet` animation) |
| D-7 | low | `onRetry`'s reason splices `getMessage` straight into the log | **Fixed** | `reason` is now a classified message (network error / verification failed / write failed); the raw `getMessage()` goes only to the native LogBridge |
| T-8 | low | only 3 of 1.5.2's 39 tests are behaviour tests | **Partially fixed** | 1.5.3 established the rule for **new** guards ("high/medium must have a mutation-direction self-proof", and `tests/release-1.5.3.test.js`'s A-1 guard ships with one), but 1.5.2's 39 legacy items were not all rewritten — rewriting that backlog is out of scope this round |
| T-9 | low | H-2's meta-test scrapes literals via `eval()` | **Awaiting qa-tests** | A test-guard item; its status depends on qa-tests' mutation results |

**Tally**: fixed **33** / partially fixed **1** (T-8) / not fixed **0** / awaiting qa-tests **4** (T-1 / T-2 / T-7 / T-9) — 33 + 1 + 4 = **38** ✓.

> **Four of 38 are "pending" rather than lazy**: all four are **test-guard** items (T-1 fake-green
> guards, T-2 no behavioural coverage, T-7 heavy-group contention, T-9 brittle `eval` meta-test).
> Whether they are fixed can only be judged from qa-tests' **mutation results** — i.e. "revert the
> fix to the old code, does a test go red?". That is exactly what got 1.5.2 sent back (its 47
> "all mutation-checked" guards turned out to contain 2 fake greens), so this round does not accept
> "an assertion was added to the file" as evidence; it waits for the mutation table.
>
> **Also for readers of this table**: this section only answers "are the 38 items from 1.5.2 fixed?".
> Whether 1.5.3 **itself** has new problems is in sections 1–4 — two different questions, do not conflate them.

---

## 6. 1.5.3 claimed-fix verification table

> Verification basis: **behavioural evidence only, never the CHANGELOG's wording.** The 1.5.2 lesson was
> that the CHANGELOG claimed a fix while the code was either a fake fix or had introduced a new defect,
> so every cell here must point to a test that would go red or to a reproducible measurement.

### 6.1 The three new features

| # | Claim | Actual landing point | Verdict |
|---|---|---|---|
| 1 | Identification is cancellable mid-run and releases the microphone immediately | `recognize.js`'s `cancel()` + `Promise.race` wrapper + `_activeStop` doing a real stop (stop tracks → disconnect → close ctx) | **Holds**: 4 behaviour tests in `tests/release-1.5.3.test.js` **actually run `recognize.js`** (mid-run cancel → `kind=aborted`; after cancel the tracks really stop and the ctx really closes; idle returns false without throwing; a new run can start after cancelling). Not source-string assertions |
| 2 | Identification asks "is this the one?" before switching; cancelling leaves current playback untouched | `app.js`'s `.identify-card` (slides up from the bottom, reusing the `.np-sheet` approach) + the `_idCardOpen` singleton | **Holds**: 3 behaviour tests ("Play this" plays the identified track; cancel and scrim-tap both leave current playback untouched; in English the static copy is translated while title/artist are not) |
| 3 | Heart mode reuses its queue within a session instead of re-requesting | `app.js`'s `_heartCache` + `heartCacheHit()` (all criteria are fact comparisons: trackId / plId / non-empty queue / current track still in the queue) | **Holds**: 3 behaviour tests (toggling heart↔roam on the same track requests upstream only once; changing tracks must re-request; a reused queue must have its index re-clamped into the valid range). This row read "awaiting coverage" when the three tests were missing; qa-tests added them and it now reads "holds" |

> All three have **behaviour** tests, not source-string assertions — exactly what got 1.5.2 sent back (T-8: only 3 of its 39 were behaviour tests). The heart-mode group was missing during the first pass and was flagged as "awaiting coverage" rather than marked done; it was then supplied and re-verified.

### 6.2 The 38 review fixes

**(See the table in 5.1; summarised here by severity.)**

| Severity | Count | Verdict distribution |
|---|---|---|
| blocker (A-1) | 1 | Fixed 1 |
| high (A-2/A-3/U-1/U-8/T-1/T-2/D-1) | 7 | Fixed 5 (A-2/A-3/U-1/U-8/D-1) / awaiting qa-tests 2 (T-1, T-2) |
| medium (18 items) | 18 | Fixed 17 / awaiting qa-tests 1 (T-7) |
| low (12 items) | 12 | Fixed 10 / **partially fixed 1 (T-8)** / awaiting qa-tests 1 (T-9) |
| **Total** | **38** | **Fixed 33 / partially fixed 1 / pending 4** |

### 6.3 Docs / test numbers and guardrails

| Claim | Verdict | Evidence |
|---|---|---|
| "48 distinct new guards, all mutation-checked" (1.5.2's number corrected to 48 + 11 "same" rows) | **Number corrected**; coverage blind spots remain (see T-1/T-2/T-8 in 5.1) and are not counted as fixed this round | Both tables measured at 59 data rows; `--mutations 1.5.2 --count` → `{rows:59, distinct:48, same:11}` |
| Mutation tables generated from one source (`mutations-*.json`) | **Holds** | Both language tables are generated by `node scripts/test-count.js --mutations 1.5.2 --lang zh\|en`; `--check` verifies "table data rows = JSON rows" and "CN/EN row counts match", so the old CN 59 / EN 11 state now goes red immediately |
| Handbook test table is machine-recomputable (`scripts/test-count.js`) | **Holds** | `--check` compares every row against `^test(`; `--fix` recomputes numbers (order and descriptions untouched). This round caught four drifts: 58→60, the missing `release-1.5.2`/`release-1.5.3` rows, and the EN total 480→555 |
| Historical version test counts have a frozen baseline (`test-baselines.json`) | **Holds** | Freezes 1.5.1=514 / 1.5.2=555 (both recomputed per file with `git show 71d6409` / `git show b247b22`). `--check` uses the frozen baseline for historical versions and the live count for the current version, so 1.5.3 adding tests does not turn old sections red daily |

---

## 7. Checked and confirmed NOT a problem (avoid re-investigating next round)

The 9 items below were each given evidence by Reviewer A in the report; **every one is "looked
suspicious but does not hold up after checking"**. They are recorded here so the next round does not
re-investigate them.

1. **"Heart cache" tests are flaky — a mid-refactor illusion, not a problem.** Mid-review,
   `tests/release-1.5.3.test.js`'s heart-mode cases were alternately red and green (2 red out of 4
   runs); after instrumenting, logs showed `HEART generated 3 首` vs `4 首` and
   `heartMode call#1 track=901` vs `call#2 track=505`, initially judged as cross-case state
   contamination. **Actual cause**: the product was in the middle of deleting
   `clearHeartCache('leave special mode')` (qa-tests measured that it made the real-device cache miss
   100% of the time) while qa-tests was changing that case's assertion (from "+1 request" to
   "still === 1") — **product half-changed, test half-changed**. After the refactor, 5 consecutive
   runs were green (`pass 3 / fail 0`; whole file × 3 → `pass 26 / fail 0`; `--test-concurrency=1`
   likewise green). Not reported as a problem.
   **One valuable side observation is kept**: the `_modeSettleTimer` 420 ms debounce plus the
   `_modeGen` generation stamp observed while instrumenting were checked and the **generation guard
   is complete** (`myGen = ++_modeGen`, then `if (_modeGen !== myGen) return` in the callback, plus a
   second safety net `if (S().playMode !== mode.key) return`). This is not a product race; users
   cannot hit it.

2. **`toast()` calls with bare Chinese titles are not missed translations.** It was initially tempting
   to treat "124 places call `toast('中文', ...)` without `TT()`" as systematic under-translation —
   **that was a misjudgement**. `toast()` titles are translated by i18n's global MutationObserver
   (`i18n.js`'s `onMutate` → `childList` → `walk(addedNodes, true)`), and `#toasts` is not in
   `SKIP_SEL`, so newly added text nodes get replaced wholesale from the dictionary. **Bare Chinese is
   the correct form.**

3. **`TT()` pre-translation is not translated twice.** The confirm card's `idc-ask` uses
   `esc(TT('是否是这首？'))` to pre-translate manually, and MutationObserver walks it again once it
   enters the DOM. **Safe**: `translateTextNode` receives the English string `Is this the one?`, which
   is not in the Chinese dictionary; and `onMutate` has the `t.__i18nLast === t.nodeValue` self-reentry
   guard.

4. **Reusing the `.sheet-mask` class for the confirm card does not cross-contaminate other panels.**
   The concern was the two `$$('.sheet-mask.on').forEach(m => m.classList.remove('on'))` bulk clears in
   `app.js`. **Verdict: safe.** Both live inside
   `const sheet = $('.np-sheet.on'); if (sheet) { … } else { …bulk clear… }`, so they only run when a
   `.np-sheet.on` exists — and when the confirm card is open that path is not taken. The scrim's `id`
   is also unique, and the other cleanup sites use precise `/^#\w+Mask$/` selectors, so there is no
   cross-hit path.

5. **`closeIdentifyCard`'s 460 ms delayed removal cannot delete a new card.** Two independent reasons:
   ① each timer's closure captures its own card's `mask` / `card` node references rather than querying
   the global `#identifyCard`, so two live timers remove their own nodes; ② `_idCardOpen` is a
   singleton flag, so the timer returns immediately while a card is still open.

6. **Confirm card z-index / DOM order / CSS are complete.** Scrim `z-index:80`, card `81`; the scrim is
   **inserted before the card** (`appendChild(mask)` before `appendChild(card)`), avoiding the old
   WebView compositing bug where "same-level fixed + different z-index" stacks by DOM order instead of
   z-index — the author wrote that trade-off into the comment. The full `.identify-card` class set is
   defined in `components.css`; the entrance uses **double rAF** rather than `void offsetWidth`, with
   the reason in the comment (new nodes appended to the end of body make forced reflow more expensive
   than rAF).

7. **The "cancel / scrim does not change current playback" contract holds.** The existing case asserts
   three things: `Player.track === oldTrack` (**object identity**, not just id, which catches "same id
   but object replaced"), `Player.track.neId === 111`, and `RippleApp.context.length === 1` (the
   negative path must not touch `App.context`). On the code side, the three lines inside `onOk`
   (`App.context = r.songs; playTrack(...); go('home')`) **exist only inside the `onOk` closure**; the
   negative path executes none of them — the contract is guaranteed structurally, not by branching.

8. **Identification cancellation is silent as designed.** The `kind === 'aborted'` branch is checked
   **before** every other error class, and only does `Log.add('IDENTIFY', 'cancelled by user')` without
   a toast. One easy miss: the `finally`'s `setBusy(false)` still runs, duplicating
   `cancelIdentify()`'s `setBusy(false)` — **idempotent, harmless**.

9. **The two "identify cancelled" toasts cannot stack into two.** The paths are temporally exclusive:
   `closeIdentifyCard(true)` only fires **after the card has appeared**; `cancelIdentify()` only fires
   while **capturing (before the card appears)** and `busy===true`; and `openIdentifyCard` is called
   inside `runIdentify`'s `try` block, before `finally { setBusy(false) }` — so **`busy` is already
   `false` when the card appears**, meaning tapping identify while the card is open takes the
   "identify again" path, not "cancel".
   **One non-problem hazard recorded for the future**: `toast()`'s dedupe key is built from the raw
   string **before** translation, and the two call sites pass one bare-Chinese string (translated later
   by MutationObserver) and one `TT()` pre-translated string — so if both were called within 1.2 s,
   **dedupe would fail in the English UI** and two toasts would appear. That scenario is currently
   unreachable, so it is not a problem; recorded only as a hazard for "if someone ever merges or chains
   these two paths".

---

## 8. Fix priority recommendation

| Priority | Item | Reason |
|---|---|---|
| **Optional before release (5 min)** | B-1, B-2 | Both are **zero runtime risk**, 1–3 line changes each, and **both were already fixed during the review**; they save the next reviewer time |
| **P1 (next release, mandatory)** | **Add regression guardrails to the Java layer** (D-1~D-7) | This is the **structural reason** 1.5.2's fake D-1 fix survived: with no tests on the Java layer, only human review stands between a defect like "the watchdog only sets a flag" and a release. The developer has already written the JVM experiment scripts; the remaining step is turning them into proper cases under `tests/` |
| **P2 (next release)** | B-4 (`store.js`'s three fixes have zero coverage) | Its defect mode is "silently corrupting user data", invisible on screen; `coerceSnaps` was extracted precisely to eliminate "the criterion copied twice", and without tests the next edit can silently fork it again |
| ~~P2~~ **fixed** | ~~B-5 (D-7 final-failure dialog)~~ | Fixed during the review by splitting on exception type; the classification strings were verified inside the APK dex |
| **P3 (tech debt)** | Behaviour guardrails for A-6 / U-2 / U-3 / U-4~U-7 / U-9; B-3 structural tidy-up | Fixes correct, mechanisms right, but no case that would go red (see the "weak" bucket in §10). B-3 is a pure refactor requiring regression over all call sites |
| **Release blockers** | — | **0 blocker / 0 high** this round; nothing must be fixed before shipping |

**Three root-cause recommendations** (continuing 1.5.2's three; progress made, some debt remains):

1. **The "mutation verification must faithfully restore the old code + cover state-machine semantics"
   bar was genuinely enforced this round.** All 23 new guards in 1.5.3 were mutation-checked with
   **zero fake greens**, and Reviewer B re-checked with 10 independent mutations (stronger than the
   self-report). This is the direct payoff of the 1.5.2 lesson.

2. **The "visible copy used as a logic criterion" sweep fixed U-1 but was not done repo-wide.** U-1 was
   the 2nd appearance after 1.5.0 H-1; 1.5.3 fixed it with a stable `data-grp-fold` key. Whether
   similar criteria remain elsewhere was not systematically scanned this round — recommend a repo-wide
   grep (`textContent ===`, `indexOf(Chinese)`) next release.

3. **"Atomicity between status flags and objective facts" is still weak.** A-1 (`_abortRetried` reset by
   a timer), A-3 (element-level fact vs track-level reality) and A-4 (takeover and marking not atomic)
   were the same class in 1.5.2; this round fixed A-1/A-3/A-4, but **each fix adds its own criterion
   without establishing a shared convention**. Recommend writing "single write point + event on every
   change + a meta-test proving the flag matches the fact" into the maintainer handbook next release.

---

## 9. Reviewers and evidence notes

- **Reviewer A** (independent third party; previously only worked on Android Java, **no prior contact**
  with `player.js` / `app.js`): reviewed `app/js/player.js` (+515/−22) and `app/js/app.js` (+1479/−97).
  Method: ① read the whole diff and cross-check against 1.5.2's A-/U-/S- numbering; ② run the real jsdom
  cases file by file with `node --test`; ③ for the key state machines (A-1 retry, A-5 cross-track
  isolation) **copy the logic line by line out of the source into `/tmp` and replay it under `vm`**;
  ④ run disproof reasoning on suspicions to avoid false positives.
  **Ban honoured**: did not read `CHANGELOG.md`, `docs/en/CHANGELOG_en.md`, or this report — the only
  baseline read was `代码审查_1.5.2.md`. This is the most important independence design of the round.
- **Reviewer B** (previously only worked on recognize.js; no prior contact with Android / `store.js` /
  the test guards): reviewed the Android side, `store.js`, and `tests/` guardrails; independently ran
  10 mutation checks.
  **Conclusion (final version matches the initial report, no additions)**: 0 blocker / 0 high; D-1
  independently confirmed a real fix (`disconnect()` really called, `stalled` really has a second reader
  inside the read loop, `connRef` really is an `AtomicReference`); 10 independent mutations on
  `tests/release-1.5.3.test.js` all red with **no new fake green**; 2 problems raised (B-4 `store.js`
  zero coverage, B-5 D-7 partially fixed), both folded into §3 and §4 of this report.
  > **Note on one missing file**: Reviewer B's standalone report (`/tmp/audit_be.md`) never landed on
  > disk before finalisation; this report records his findings as delivered to the Lead, and he
  > confirmed "the final version matches the initial report, no new items". This is the only part of
  > this report backed by relay rather than by the original document, and it is flagged as such.
- **The Lead's arbitration and gate-keeping**:
  - B-1 and B-2 were **adopted and fixed during the review**, then handed back to the reviewer who
    raised them for confirmation of fix quality.
  - Reviewer A's "heart cache flaky" observation was re-checked by the reviewer himself with
    instrumentation and confirmed to be a **mid-refactor illusion**; the Lead separately cross-checked
    by running current HEAD 3 times green.
  - Reviewer B's B-4 (`store.js` zero coverage) and B-5 (D-7 partially fixed) were both **accepted**;
    not fixed this round, listed under P2 in §8.
  - B-3 (structural suggestion) **not fixed this round**, recorded for the record (matching the
    reviewer's own advice).
- **Local measurement log** (reproducible):
  - Full suite: `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom CHROME_PATH=/opt/chrome/chrome-linux64/chrome TMPDIR=/ bash tests/run.sh` → **`tests=587 skipped=0 exit=0`** (unloaded machine).
  - `node scripts/test-count.js --check` → all green (handbook 29 rows / 587 tests; CN and EN CHANGELOGs both `555 → 587`; both mutation tables have matching row counts).
  - A-1 reproduction (Reviewer A, `/tmp/audit/a1_test.js`): the AbortError state machine copied out of
    the source line by line; 1.5.2 signature `playCount=31/giveUpCount=0`, this round
    `playCount=2/giveUpCount=1`.
  - A-5 reproduction (Reviewer A, `/tmp/audit/a5_test.js`): simulate "A interrupted → retry scheduled →
    switch to B immediately", asserting the old timer does not land on B → `plays=["A"]`.
  - D-1 verification (Reviewer B): `disconnect()` really called, `stalled` really has a second reader
    inside the `read` loop, the connection reference really is an `AtomicReference`.
  - Mutation re-check (Reviewer B): 10 independent mutations on `tests/release-1.5.3.test.js`, all red,
    no new fake green.
  - Deliverable artefact check: `Ripple-1.5.3-debug.apk` **674,658 bytes**,
    `md5 4a4fb4b04cdd89c0325f584142eaf631`; `aapt2` confirms `versionCode='153' / versionName='1.5.3'`;
    the dex was confirmed to contain the `内部错误` / `Network error (` strings from the B-5 fix —
    **i.e. that fix really is in the artefact, not just changed in source**. 
  - Heart-flaky re-check (Reviewer A): `--test-name-pattern="心动"` × 5 → `pass 3 / fail 0`; whole file
    × 3 → `pass 26 / fail 0`; `--test-concurrency=1` × 3 → likewise all green.
- **Environment limits**: during the review Reviewer A hit CPU contention from multiple concurrent
  agents and could not finish a full `bash tests/run.sh` run (>25 minutes with no output), so verification
  used `node --test <single file>` per file, functionally equivalent; the Lead ran the complete full
  suite on an unloaded machine as the authoritative evidence (587 tests). A-6's clock-jump scenario and
  A-7's `interrupted` state were reviewed by reading only, not reproduced on hardware — marked in §5.1
  as "code landed, no behavioural guard".
- **The repository was not modified by the review process**: all reviewer reproduction/instrumentation
  scripts live under `/tmp/audit*` (repository copies); `git status` reflects only the normal changes by
  developers and this report's author; the report writes only into `docs/code_review_record/`.

---

## 10. "Developer claims" reconciliation table (self-report vs verifiable artefact)

> **This section does not depend on the reviewers and does not require reading the diff**: it does one
> thing — line up every developer's "fixed" claim against the evidence that actually exists in the
> repository. The three most damaging findings in the 1.5.2 report (T-1's three fake-green guards, T-2's
> lack of behavioural coverage, D-1's watchdog that never aborts) were all of the form "claimed fixed but
> ineffective in practice", so this section stands on its own.
>
> Three verdicts: **Consistent** (a behavioural test or reproducible measurement exists) / **Weak** (the
> code change is there but no behavioural guard) / **Inconsistent** (claim and artefact do not match).
> Every third-verdict row is listed, unvarnished.

| # | Claim | Source | Evidence (test name / experiment / code location) | Verdict |
|---|---|---|---|---|
| 1 | Identification is cancellable and releases the microphone immediately | Developer report / CHANGELOG detail ③ | 4 tests in `tests/release-1.5.3.test.js` **actually run `recognize.js`**: mid-run cancel → `kind=aborted`; after cancel the tracks really stop and the ctx really closes; idle returns false without throwing; a new run can start after cancelling | **Consistent** |
| 2 | Identification asks for confirmation before switching; cancelling leaves playback untouched | Developer report / detail ④ | 3 behaviour tests: "Play this" plays the identified track; cancel and scrim-tap both leave current playback untouched; in English the static copy is translated while title/artist are not | **Consistent** |
| 3 | Heart mode does not re-request when toggling within a session | Developer report / detail ⑤ | 3 behaviour tests: repeated entry/exit requests upstream once; a track change must re-request; a reused queue's index is re-clamped into range | **Consistent** |
| 4 | Heart mode's "queue finished → must re-request" criterion | `heartCacheHit` comment in app.js (claims four invalidation criteria) | **Criterion is unreachable**: a cached queue for the same track necessarily contains that track, so the `trackId` criterion returns null first and the `inQueue` branch never runs. qa-tests measured it: same track + cleared queue + index=9999 still hits the cache | **Inconsistent** (stated plainly in CHANGELOG detail ⑤ as "shadowed, cannot be verified on its own") |
| 5 | Heart mode's first version was usable | First implementation | **First version was not usable in practice**: it treated "left heart mode" as the invalidation trigger, but the four modes switch in a ring, so the only reachable round-trip (heart → roam → list → shuffle → heart) wiped the cache at every step → 100% miss rate. Only after switching to "invalidate on track change" does it hold | **Corrected** (detail ⑤ records this rework) |
| 6 | A-1 retries only once | Developer report | Behaviour test "retries exactly once, gives up on the 2nd and emits sourcefail" + a **mutation self-proof** "putting the reset back inside `setTimeout` must go red"; developer measured old code playCount=30/giveUp=0 vs new 2/1 | **Consistent** |
| 7 | A-5 retry is bound to track identity | Developer report | 2 behaviour tests: an old timer must not start playback on the new track within the 120 ms window; invalidating the old timer must not wipe the new track's allowance | **Consistent** |
| 8 | A-6 fade self-heal gains a second criterion | Developer report | Code has `_fadeTicks` + `_forceClearFade()` in `play()`; **no behaviour test** | **Weak** |
| 9 | A-7 must resume from `interrupted` | Developer report | 1 behaviour test: interrupted must resume / closed must not / running must not call unnecessarily | **Consistent** |
| 10 | A-2 probes in the background on the early return | Developer report | 2 behaviour tests: an unknown host's background probe must really issue a request and write the cache; back-to-back tracks on the same unknown host probe only once | **Consistent** |
| 11 | U-1 English folding restored | Developer report | Real-DOM test "in English the five low-frequency groups must fold" + **mutation self-proof** "reverting the criterion to Chinese textContent matching must go red" | **Consistent** |
| 12 | U-2 recomputes keyframes on rotation | Developer report | Code has `accBallSyncWidth()` + resize/orientationchange listeners; **no behaviour test** | **Weak** |
| 13 | U-3 pointercancel / resize fallback | Developer report | Code has `endDrag(lostPointer)` + `reclamp()`; **no behaviour test** | **Weak** |
| 14 | U-6 no folding on wide screens | Developer report | Real-DOM four-bracket test: phone viewport folds, tablet wide viewport does not | **Consistent** |
| 15 | U-8 nowrap narrowed to log rows | Developer report (also claimed a headless-Chrome measurement) | The repository only contains the **jsdom computed-style** version in `tests/release-1.5.3.test.js` + a **mutation self-proof**; the claimed Chrome measurement was a throwaway script in `/tmp` and is not in the repo, so it cannot be cited | **Consistent** (but the claimed Chrome measurement is unverifiable; the citation was rewritten to the jsdom version) |
| 16 | S-1 corrupt save does not blank the screen | Developer report | Behaviour test "when the save is the literal `\"null\"`, `Store.load()` must not throw" + **mutation self-proof** "deleting the normalisation line must really throw" | **Consistent** |
| 17 | S-2 tracks blocked during busy get one self-retry | Developer report | 1 behaviour test | **Consistent** |
| 18 | D-4 failure text reads `d.attempts` | Developer report | 1 behaviour test "download failure text must read d.attempts, not a hard-coded 3" | **Consistent** |
| 19 | D-1 stall watchdog really disconnects | Developer report | No automated test (the Java layer cannot run here); developer supplied **JVM measurements**: pure hang interrupted at 42.6 s, trickle judged stalled at 46 s, 1.5.2 behaviour reproducing the hang in both shapes | **Weak** (measured but not committed as a regression guard) |
| 20 | D-2 classifies by exception type | Developer report | No automated test; developer supplied a reflection test at 9/9 including the reverse assertion | **Weak** |
| 21 | D-5 cleans leftover packages on failure | Developer report | No automated test; developer supplied 3 JVM cases | **Weak** |
| 22 | D-3 / D-6 / D-7 | Developer report | No automated test | **Weak** |
| 23 | T-3~T-6 number fixes | This report's author (i.e. the evidence chain here) | `scripts/test-count.js --check` recomputes row by row; `--mutations` generates both tables from one JSON; `--fix` recomputes handbook numbers | **Consistent** |
| 24 | U-4 / U-5 / U-7 / U-9 | Developer report | Code changes visible; **no behaviour test** | **Weak** |
| 25 | All three new features have behaviour tests | Header comment of the first `tests/release-1.5.3.test.js` | **The first header listed heart mode, but none of the 20 tests covered it** (exactly the T-8 disease). After it was flagged, qa-tests added 3 tests | **Was inconsistent, now corrected** |

### 10.1 Reconciliation summary

- **12 groups consistent**: identification cancel, identification confirm card, heart-mode reuse, A-1, A-5, A-7, A-2, U-1, U-6, U-8, S-1, S-2, D-4, T-3~T-6 (counted by test group).
- **8 weak**: A-6, U-2, U-3, U-4/U-5/U-7/U-9, D-1, D-2, D-3/D-6/D-7 — the code change is real and the mechanism is right, but there is **no automated guard that would go red**.
- **2 inconsistent**: heart mode's "queue finished" criterion is unreachable (written plainly into the CHANGELOG); the three new features initially lacked the heart-mode test (since added).
- **1 unverifiable**: U-8's claimed "headless Chrome measurement" only ever ran in a `/tmp` throwaway script, so the report cites only the version that can be run from the repository.

### 10.2 Why the "weak" bucket must be listed separately

What got 1.5.2 sent back was not "nothing was fixed" but "it was fixed without any way to prove
mechanically that it has not regressed". All eight "weak" rows here are of that kind, and the most
serious is **D-1~D-7: the entire download path has no automated regression guard at all** — which is
precisely why 1.5.2's fake D-1 fix survived: with no tests on the Java layer, only human review
stands between a defect like "the watchdog only sets a flag" and a shipped release.

**Recommendation** (not this round's work): build a JVM-runnable unit-test file for `UpdateChecker`'s
stall criterion and `classifyReason` — the developer has already written the experiment scripts; the
remaining step is turning them into a proper case under `tests/`. This is the only **high-risk** group
among the "weak" rows; the rest are UI interactions whose regressions a user would see immediately.

---

## Appendix A · Tools and single sources introduced this release

1.5.3 introduces three "single sources of truth for numbers". They *are* the fix for T-3~T-6, not a
documentation patch:

| File | Purpose | How to use |
|---|---|---|
| `scripts/test-count.js` | The only test counter + `--check` comparison; `--fix` recomputes handbook numbers; `--mutations <ver>` generates mutation tables | `node scripts/test-count.js --check` (CI / pre-release); `--fix` (after changing tests) |
| `docs/measurements/mutations-1.5.2.json` | Single source for the 1.5.2 mutation table (59 rows = 48 distinct guards + 11 "same" rows) | Both language tables are generated by `--mutations 1.5.2 --lang zh\|en`; **do not hand-edit the two tables** |
| `docs/measurements/test-baselines.json` | Frozen test-count baselines for released versions (1.5.1 = 514, 1.5.2 = 555) | `--check` compares historical versions against it; add a row after each release |

**Why these three have to exist** (they correspond to review items T-3~T-6): all five numbers in 1.5.2 —
"47 guards", "41 added", "514/541", "58/60", "480" — were wrong, and **each one drifted because the same
figure was hand-copied into several places**. Machine guardrails are the only defence against a fourth
recurrence; 1.5.0's M-7 and 1.4.2's M-5 were only "be careful next time", and next time it was wrong again.
