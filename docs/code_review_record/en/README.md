# Code Review Report Archive

This is the English translation of the Chinese archive in `../zh/` — the two trees map one to one.
It contains Ripple's historical code review reports from 1.0.0 to 1.6.0:
18 formal reports, two raw per-module report directories, one Linux hands-on review,
and (from 1.4.5) a desktop field review together with its review reply.

> **Version coverage**: 1.4.2 and 1.4.3 have no external review reports (those rounds were
> driven by hands-on user feedback and self-review — see "this release had no external
> review" note in the matching `CHANGELOG` section). 1.4.4 was reviewed by **MiniMax M4**:
> 28 items (1 blocker / 5 high / 12 medium / 10 low), and it is the first round in this
> repository to uncover a blocker that had survived five releases.
>
> 1.4.5 was field-tested on the desktop by **Seed 2.1 Pro** (22 items), and that author
> **also produced a v1.1 reply after the maintainer's review**. This round is unusual: the
> maintainer first rejected 5 items, reproduced 13, and judged the remaining "700×480 layout
> breaks" to be an environment difference; the report's author disagreed and supplied both
> the root cause and three reproduction paths — and on measurement **he was right**. Both
> files (the original report and the reply) are kept, because "the process of one side
> admitting it was wrong" is worth more to read than "a list with the correct conclusions".
> The data is in `docs/measurements/en/measurement-record_1.4.6.md`.
>
> 1.5.0 / 1.5.2 / 1.5.3 were **internal multi-reviewer rounds** (not external reviews);
> 1.5.4 / 1.5.5 have no standalone review reports (those rounds were driven by on-device
> feedback and self-review). 1.6.0 was covered by **four independent-context reviewers in
> parallel** (front-end UI/CSS, interface layer, Android+desktop native, test guards /
> i18n / docs), with the Lead re-verifying every item against source and running
> reproducible experiments personally, plus one external review used for cross-validation.
> The 1.6.0 report has 32 items: 3 blocker / 6 high / 9 medium / 10 low / 4 docs-tests-build.
> What is most worth keeping from that round is the **guardrail quality** (22 of 24
> mutation experiments produced a red test, and the assertions depend on no font, no
> browser, no network and no timing) — set against the **three blockers** it also exposed
> (the artist page's track rows are dead; "set to private" posts to a path that does not
> exist upstream; the i18n meta-test is blind to the remote containers 1.6.0 added). The
> latter two are the "all three ends changed to the same wrong path" / "new code stepped
> outside an existing defence" shapes.

## First, Clarify What These Files Are

**They are "snapshots at a particular commit", not a description of the current code.**

Each report is valid only for **the version it labels**. The line numbers, file line counts, test counts, and function locations in it have almost certainly changed in later versions. If you see "`app/js/recognize.js` is 513 lines", do not compare it with the current file — that will only lead to the irrelevant conclusion that "the document is wrong".

So the correct way to use them is:

- Want to know **how a problem was originally discovered** → read the report
- Want to know **what the code looks like now** → read the code
- Want to know **what changed in this version** → read the corresponding section of `CHANGELOG_en.md`

When the two conflict, **always take the code as authoritative**.

## Why They Were Put in the Repository

Because this project has a very high density of pitfalls, and most of them **cannot be found just by reading the code** — someone must step on them first and record "why it is written this way" and "what happens if it is written differently".

The failure cases in the reports are especially valuable: the same mistake appeared repeatedly in 1.3.8 and 1.4.0 (the "CHANGELOG claims a feature that is opposite to the actual implementation" recurred for two versions in a row). Keeping the process on file is much more useful than keeping only a sentence saying "fixed".

## Numbering and File Names

| File | Meaning |
|---|---|
| `Code_review_<version>.md` | Formal review report for that version |
| `Code_review_<version>-2.md` | **Second** review of the same version (re-checking fixes from the previous round) |
| `<version>_raw_module_reports/` | Raw reports from parallel reviewers, unmerged (only 1.3.0 and 1.3.3, the two rounds that reviewed modules in parallel) |
| `Ripple_<version>_Linux_RTSR.md` | List of problems found by actually running on a real Linux machine |

## Reading Suggestions

Reading in reverse chronological order is more useful — the more recent the report, the closer it is to the current code. Read the two for `1.4.0` (`Code_review_1.4.0.md` and `Code_review_1.4.0-2.md`) together to see a complete cycle of "discover problem → fix → the fix itself causes another problem". This is the typical shape of this project's quality problems.

When you want the original source of a conclusion, go to `<version>_raw_module_reports/` and find the module: `AND.md` (Android native layer) / `BLD.md` (build, CI, docs) / `CORE.md` / `CSS.md` / `DES.md` (desktop) / `FA.md` and `FB.md` (first and second half of `app.js`) / `SRV.md` (server). Every item in the merged report carries its module prefix (`AND-01`, `SRV-07`, …), so they line up directly.

## Desensitization Note

These reports were desensitized before being committed: absolute paths from the original reports that appeared on the development machine (repository location, build copy directory, toolchain path, credential file location) have been uniformly replaced with placeholders such as `Root directory of the repo` / `<rust-toolchain>` / `<android-sdk>`.

There are two reasons for doing this: first, there is no need for a public repository to expose the maintainer's directory structure; second, those paths do not exist on any other machine, and leaving them in the documents would only confuse people.