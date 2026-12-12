# Ripple Code Review Report · 1.6.0

- **Subject**: repository root, `git branch` = `main`, version 1.6.0 (versionCode 160). **At review time all of 1.6.0's changes were still uncommitted in the working tree** (`HEAD` was still 1.5.5's `369c770`), so the review and re-verification use `git diff HEAD --` (working tree vs 1.5.5) as the baseline rather than `git diff HEAD..HEAD`. This has to be stated: otherwise the next person looking for 1.6.0's code with `git show HEAD` will find nothing.
- **Review date**: 2026-12-12 (during 1.6.0 development).
- **Review focus** (user-specified): **① code logic / errors ② user-experience impact ③ whether last version's issues were fixed ④ other issues**; every item includes **reproduction steps + precise file:line + fix suggestion**, with side effects called out separately.
- **Baseline**: `git diff HEAD --stat` measured at **26 files, +5753/−61**; the full 1.6.0 CHANGELOG technical notes; item-by-item re-check of `docs/code_review_record/zh/代码审查_1.5.3.md` (8 items), `代码审查_1.5.2.md`, `代码审查_1.5.0.md`; 1.5.4 / 1.5.5 have no standalone review reports, so their claims were checked against the CHANGELOG and the code.
- **Scope**:
  - Frontend `app/`: `app.js` (+1657 lines), `index.html` (+187), `layouts.css` (+448), `responsive.css` (+23), `lang/en.js` (+139), `store.js`, `sw.js`
  - Interface layer `server.js` (+288), `app/js/netease.js` (+431)
  - Android: `NeteaseClient.java` (+285), `CrashLog.java`, `RippleApp.java`, `build.gradle`
  - Desktop `desktop/src-tauri/`: `netease.rs` (+280), `Cargo.toml`, `Cargo.lock`, `tauri.conf.json`
  - Tests / docs / build: `tests/release-1.6.0.test.js` (new, 1359 lines), `tests/i18n-skip-sel.test.js`, `tests/run.sh`, bilingual CHANGELOGs, both maintainer handbooks
- **Method**:
  1. **Four independent-context reviewers in parallel** (front-end UI/CSS, interface layer/server, Android+desktop native, test guards/i18n/docs), each required to give file:line + reproduction + mechanism + fix + side effects.
  2. **The Lead re-verified every item against source and ran reproducible experiments personally** (jsdom harnesses, mutation experiments, a live upstream probe).
  3. **Third-party cross-validation**: a separately produced 1.6.0 report (Qwen4 Max) was used as reference material and folded into this report; its items were re-verified here. Items confirmed by all three parties are marked accordingly; items new to this round are marked "new to this round".
- **Local environment and measured baseline**:
  - `bash tests/run.sh` (no jsdom on this machine) → **tests=653 skipped=8**; all 8 are the `NO_JSDOM` guards in `tests/i18n.test.js`, unrelated to 1.6.0.
  - `RIPPLE_JSDOM=<dir>/node_modules/jsdom bash tests/run.sh` → **tests=653 skipped=0**, but the suite has **1 red item** (the 1.5.5 accordion-radius case).
  - **That red item is also red on the baseline `HEAD` (1.5.5)** — measured with `git worktree add /tmp/ripple_head HEAD` — with the same root cause (headless Chrome's frame-by-frame sampling yields only 5–7 frames while the assertion hard-codes ≥10) → **a 1.5.5 leftover flake, not a 1.6.0 regression**. See §9-D-3.
  - `node --test tests/release-1.6.0.test.js` → **tests 37 / pass 37 / fail 0 / skipped 0**; `node scripts/test-count.js` independently recomputes **653** (616 → 653 = +37, matching the 37 cases in the new file).
  - `bash tests/java/run-java-tests.sh` → **java tests 32 / pass 32 / fail 0**, whole-package compile passes (55 classes).
  - `node scripts/check-manifest-consistency.js` → all pass ✓; `node scripts/version-facts.js` → 8 version copies consistent.
  - **The desktop Rust side was neither compiled nor unit-tested**: this machine's `cargo 1.75` cannot resolve `zeroize 1.9.2` (needs edition2024 → cargo ≥1.85). **This is not introduced by 1.6.0** — the same command fails identically on `/tmp/ripple_head` (HEAD=1.5.5), and `git diff HEAD -- desktop/src-tauri/Cargo.lock` shows only the version line changed. CI's Windows/macOS job is authoritative.
  - **No Android device / instrumentation** (only `android.jar` for compilation).
- **The repository was not modified by this review**: all reproduction/mutation scripts live in `/tmp`; `git status --short` is identical before and after (26 entries); the report was written only into `docs/code_review_record/`.

---

## 0. Executive Summary

1.6.0 is a **large feature release** (26 files / +5753 lines): an artist page, eight playlist-management actions, a category directory, a three-card hero carousel, a real hot-search interface, the VIP endpoint fix, a search-artist section — plus twenty-odd on-device-feedback fixes.

**The guardrail quality is markedly higher than this repository's history** — 22 of 24 mutation experiments produced a red test, and two of them (⑪-⑦, which really *runs* `rememberOnline`, and ⑪-④, which measures the shape of a template string rather than a CSS height) directly answer the failure recorded in CHANGELOG ⑱ ("we checked the CSS height and missed the malformed `<i>` template"). The assertions depend on **no font, no Chrome, no network, and no timing** — none of the 37 cases can be tripped by the CI's headless chromium (no CJK fonts, no synthesized `backdrop-filter`).

**But this release has 3 blockers, and all three belong to the same failure class this repository has documented repeatedly: "the code looks right / every test is green, but what the user sees is broken."**

| Severity | Count | IDs |
|---|---|---|
| blocker | **3** | H-1 (artist-page track rows are dead — this release's headline feature), H-2 ("set to private" hits a path that does not exist upstream — measured 404, broken on all three ends), H-3 (the i18n meta-test is completely blind to the remote containers 1.6.0 added) |
| high | **6** | H-4 (the hero autoplay never starts), H-5 (a newly enabled home card takes up to 10 minutes to appear), H-6 (playlist reorder submits collected playlists too and always fails), H-7 (the artist page's sub-line is always Chinese in the English UI), H-8 (the `.no-transition` class does not exist in CSS), H-9 (`manageDesc` reads the wrong field) |
| medium | **9** | M-1 ~ M-9 |
| low | **10** | L-1 ~ L-10 |
| docs / tests / build | **4** | D-1 ~ D-4 |
| **Total** | **32** | |

> **The eight things most worth noting this round**:
> 1. **H-1 is the heaviest item**: 1.6.0's headline is the artist page, but clicking a track row on that page **does nothing at all**. `findTrack()`'s lookup chain registers seven containers and **omits the artist page's own `_arCur.hot` / `_arCur.songs`**. The comment directly above `findTrack` even says "if it isn't registered here, clicking a row makes findTrack return null → silently nothing happens" — **the same pitfall, stepped into again one page later**.
> 2. **H-2 is the only blocker backed by a live network measurement**: Reviewer C replicated `server.js`'s weapi encryption and probed `music.163.com` directly: `playlist/update` → **404 "接口未找到！"**, while `playlist/update/privacy` → 301 (exists, and the upstream validates the privacy value — 1/999 → 400 "错误的歌单隐私类型"). Fourteen candidate paths were all 404. **The Lead independently re-ran the probe with identical results.** This is the **second** time this repository fell into "all three ends changed to the same wrong path" (the first was 1.5.0's `search/hot/detail`).
> 3. **H-3 exposes a new blind spot in an existing defence**: the i18n meta-test's registration comment claims "the artist/category pages' remote containers go through `setMaybeRemoteText`, so they fall outside the meta-test's sampling range — therefore they are safe" — **the first clause is true, the conclusion is not**. The meta-test only matches `X.textContent = <variable>`, and `setMaybeRemoteText` writes `el.textContent = text` (`text` is a formal parameter) → it falls into `UNRESOLVED_OK` and is silently exempt. **The Lead measured this: changing the remote artist name from `true` to `false` leaves all 75 tests across three suites green.** 1.6.0 introduced the largest batch of remote containers in the repository's history (9 artist page + 5 category page + 3 hero) and, in doing so, stepped outside the existing defence.
> 4. **H-4 is new to this round and nobody else found it**: the hero's "7-second autoplay" **has never started**. `startHeroAuto()` has exactly three call sites: at boot (when only one card exists, so line 3 `if (_hero.cards.length <= 1) return;` returns immediately), after a drag ends, and after a dot is clicked. But `renderHeroTrack()` — the path taken **when the card data arrives, the track is rebuilt and the dots are drawn** — **never calls `startHeroAuto()`**. **The Lead measured this against the unmodified `app.js` under jsdom**: three cards in the track, `childElementCount` of the dots = 3, track `transform = translateX(0px)`, and **7-second timer scheduling count = 0**. Unless the user drags or clicks a dot by hand, the hero stays on card 1 forever. The CHANGELOG's "switches every 7 seconds" promise is not delivered in 1.6.0.
> 5. **H-7 and H-8 are a fork of one feature into two implementations**: `arCardHTML` (the search-page artist card, `app.js:1242-1243`) uses `TT('{n} 张专辑', {n})` and is **correct**; `openArtist` (the artist page's sub-line, `app.js:8126-8127`) builds the string raw with `albumSize + ' 张专辑'` and marks the whole thing remote-skip, which is **wrong**. The four unit entries added to `en.js` for this are therefore **dead entries**. This is the copy-paste fork this repository has produced repeatedly.
> 6. **H-9 and H-2 are two independent failures inside the same batch of playlist actions**: `Netease.playlist()` maps the description to a key named `desc` (truncated to 200 chars), while `manageDesc` reads and writes `cur.description` — **the Lead measured: `pl.description === undefined`**. So the "edit description" dialog's initial value is always empty, and saving **overwrites the upstream description with an empty string** (the backend explicitly allows an empty string; the semantics are "delete the description").
> 7. **H-5 and H-6 are two more of the "eight actions" that do not hold up**: H-5's cache short-circuit condition says "short-circuit if **any one** card has data" while filling only fills the cards that were enabled at the time; H-6's reorder submits collected third-party playlists to an endpoint that only accepts the full list of the account's own playlists. Together with H-2's broken "set to private" and the missing "remove track", **four of the eight actions the CHANGELOG claims do not hold up or are incomplete**.
> 8. **The 1.5.3 report's §10 #4 root-cause recommendation has now gone three releases without landing**: "one entry function per render target; one template function per entity". H-1 (the `findTrack` container list misses the new container), H-6 (reorder mixes two sources), M-6 (two `line()` templates for comments), M-4 (three hand-rolled panels bypassing the `modal()` stack) **are all variants of it**. 1.5.3's §8 P1 recommended a meta-guard; this release did not add one.
>
> **One line for maintainers**: this release's **test culture is the best in the repository's history** (22/24 real guards, environment-independent assertions, a behaviour-level assertion like ⑪-⑦ that is genuinely impressive), **but "a new entry must inherit the old guards" — a root-cause recommendation that has now gone three releases without landing — accounts for two of the three blockers (H-1, H-3)**. **Standing up the meta-guard in §11-D-3 would stop this class of recurrence more effectively than fixing the bugs one by one.**
>
> **One lesson for the next release (courtesy of H-4)**: a **timed task triggered by a state change** must have **exactly one start point**. This release put the start point in the "bind the event handler" function (`bindHeroRotator`), but the place where the state actually changes is `renderHeroTrack()` — different moments, so the timer decided "no carousel needed" at the one moment when only one card existed and gave up permanently. **The assertion belongs on "the state changed", not on "the handler got bound".**

---

## 1. Blocker (3 items)

### H-1 [blocker] Clicking a track row on the artist page does nothing — the headline feature's main path is dead

**Location**: `app/js/app.js:11165-11176` (`findTrack`), `app/js/app.js:9863-9898` (document-level `[data-id]` delegation), `app/js/app.js:10093-10099` (the `#arList` listener only handles "load more" and album rows)

**Previous-version status**: **newly introduced** in this release (the artist page is a 1.6.0 feature; 1.5.5 has no such page).

**Symptom**: clicking a track row in the artist page's "Top" / "All songs" tabs **does nothing** — no playback, no toast, no now-playing page, no log.

**Root cause**: `findTrack()`'s lookup chain registers seven containers and omits the artist page's own two datasets:

```js
// app/js/app.js:11165-11176
function findTrack(id) {
  return Store.byId(id)
    || (App._recTriesShown || []).find((x) => x.id === id)     // "Try these"
    || (App.onlineResults || []).find((x) => x.id === id)      // search results
    || (App._dailyCache || []).find((x) => x.id === id)        // daily picks
    || (App._plCurrent && App._plCurrent.tracks || []).find(…) // playlist page tracks
    || Store.cached().find((x) => x.id === id)
    || (Player.queue || []).find((x) => x.id === id)
    || (App.context || []).find((x) => x.id === id);
  //  ← missing _arCur.hot / _arCur.songs
}
```

**That list is maintained by hand**, and the comment directly above `findTrack` (`app.js:11167-11168`) says:

> "The 'Try these' chart tracks only live in memory (not in the library); if they aren't registered here, clicking a row makes findTrack return null → **silently nothing happens**"

**The same pitfall, stepped into again one page later in 1.6.0** — and this time it is the release's headline feature.

At the same time, the document-level click delegation (`app.js:9863-9898`) has **no `#arList` branch** either, so even when `findTrack` does find the track, the playback context is taken from the wrong list.

**Reproduction steps**:
1. Sign in to NetEase Cloud Music, search for a song **not in your library** (e.g. by an obscure artist), and tap the artist name to enter the artist page;
2. Click any row in the "Top" tab → **no response, no toast, no log**;
3. Tap "Play top songs" and then click the same row → it plays, but opening the play queue shows the **context is the whole library**, not the artist list;
4. If that song really is not in the library, `playTrack`'s `findIndex < 0` branch collapses the queue to `[this one song]` (`if (i < 0) { list = [track]; i = 0; }`), destroying the 50-song queue that "Play top songs" established.

**Fix suggestion**:
1. Append two lines to the `findTrack` chain:
   ```js
   || (_arCur && _arCur.hot || []).find((x) => x.id === id)
   || (_arCur && _arCur.songs || []).find((x) => x.id === id)
   ```
2. Add an `#arList` branch to the document-level delegation after the `#plTracks` branch, using the same fallback order as `renderArTab` (prefer `hot` on the hot tab, fall back to `songs`).

**Side effects**: **essentially none**. Notes:
- Album-tab rows carry `[data-album]`, not `[data-id]`, so the new branch cannot catch them by mistake;
- `_arCur` is replaced wholesale when switching artists (guarded by `my !== _arSeq` in `openArtist`), so there is no race;
- `findTrack` can reference `_arCur` directly — it is a module-level `let` (`app.js:8072`) in the same scope;
- **Add a behaviour-level guard alongside**: enter the artist page → click a row → assert `Player.queue.length > 1`. The guard **must be behaviour-level** — grepping the source for the string `_arCur` inside `findTrack` cannot prove the delegation is actually wired up.

---

### H-2 [blocker] "Set to private" posts to a path that does not exist upstream — measured 404, broken on all three ends

**Location**: `server.js:1543` (Node), `android/app/src/main/java/com/ripple/app/NeteaseClient.java:1164` (Android), `desktop/src-tauri/src/netease.rs:1239` (desktop)

**Previous-version status**: **newly introduced** (`playlist_privacy` is a 1.6.0 command).

**Symptom**: the user taps "set to private" in the playlist management panel → the request goes out → upstream replies **404 "接口未找到！"** → the user sees "failed to change visibility".

**The other half — "set to public" — works fine** (it uses `playlist/update/privacy` with `privacy=0`, a path that exists), so the button is **broken in one direction only** and the user will assume it is a permissions problem rather than a broken feature.

**Root cause**: the comment at `server.js:1532-1537` **misreads** the reference implementation's hard-coded `privacy: 0` as "0 is a semantic marker, so making it private needs a different path":

```js
/*
 * 上游只接受**单向变私密**（playlist/update/privacy 的 privacy 固定为 0，
 * 见参考实现 module/playlist_privacy.js —— 那个 0 在它那里是写死的，
 * 语义是「公开」）。要变私密用 playlist/update 传 privacy:10。
 */
```

The reference module's semantics are actually "**publish** a private playlist" (one-way only) — it is not "0 is a marker and 10 needs another path". This wrong inference was **copied verbatim to all three ends**.

**Measured evidence** (Reviewer C replicated `server.js`'s `aesCbcB64` / `rsaNoPadding` / `weapiForm` and probed `music.163.com` directly; **the Lead independently re-ran the probe with identical results**):

```
playlist/update          {"id":"123","privacy":10}  -> HTTP 200 code=404 msg=接口未找到！
playlist/update/privacy  {"id":"123","privacy":0}   -> HTTP 200 code=301 msg=系统错误
playlist/update/privacy  {"id":"123","privacy":10}  -> HTTP 200 code=301 msg=系统错误
playlist/update/privacy  {"id":"123","privacy":999} -> HTTP 200 code=400 msg=错误的歌单隐私类型
```

Key corroboration:
- Plain `curl -X POST https://music.163.com/api/playlist/update -d "id=123&privacy=10"` also returns 404 → **it is not a weapi encryption problem; the path simply does not exist**;
- fourteen candidate paths were tried (`playlist/update/privacy`, `playlist/update/private`, `playlist/private/update`, `playlist/privacy/update`, `playlist/edit`, `playlist/modify`, `v1/playlist/update`, …) — **all 404**. The only existing visibility path is `playlist/update/privacy`;
- posting `privacy=1`/`999` to `playlist/update/privacy` returns 400 "错误的歌单隐私类型" → **the upstream really does validate the privacy value; 0/10/"0"/"10" pass**;
- the reference implementation `NeteaseCloudMusicApi 4.34.1`'s `module/playlist_privacy.js` contains **only `playlist/update/privacy`** — there is no `playlist/update`.

**Reproduction steps**:
1. Sign in → Library → My playlists → open one of your own public playlists → "Manage" → "Set to private" → confirm;
2. Observe the toast: **"failed to change visibility"**, with the upstream's raw "接口未找到！" as the subtitle;
3. Switch to the English UI — the subtitle is still Chinese "接口未找到！" (that string is not in the `en.js` dictionary, see M-8).

**Fix suggestion**: change all three ends to one path with two values:
```js
// server.js:1541-1546
return ncmPost('playlist/update/privacy', { id: pid, privacy: wantPrivate ? 10 : 0 });
```
```java
// NeteaseClient.java:1156-1169
o.put("privacy", wantPrivate ? 10 : 0);
return post("playlist/update/privacy", o.toString());
```
```rust
// netease.rs:1234-1248
self.post("playlist/update/privacy", serde_json::json!({ "id": pid, "privacy": if want_private {10} else {0} }))
```

**Side effects**:
- ① The three ends' path set changes from `{playlist/update, playlist/update/privacy}` to `{playlist/update/privacy}` — the [B]-segment guard "three ends have the same path set" in `tests/release-1.6.0.test.js` stays green (it requires all three changed together), but `scripts/check-manifest-consistency.js`'s path list must be updated;
- ② **You must pass integers 10/0** (the upstream validates the privacy value; strings also pass, but integers are safer);
- ③ Pair this with the guard in §11-H-2b, or the same mistake will recur.

---

### H-3 [blocker] The i18n meta-test is completely blind to the remote containers 1.6.0 added — making the remote artist name translatable leaves every test green

**Location**: `tests/i18n-skip-sel.test.js:645-651` (the comment in the 1.6.0 registration block), `tests/i18n-skip-sel.test.js:822` (`UNRESOLVED_OK` contains `'el'`), `app/js/app.js:7395-7398` (`setMaybeRemoteText` writes `el.textContent = text`)

**Previous-version status**: **newly introduced** (1.6.0 brought the largest batch of remote containers this repository has ever had).

**Symptom**: changing `setMaybeRemoteText($('#arName'), …, true)` to `false` — i.e. the remote artist name no longer gets `data-i18n-skip` — leaves **all 75 tests across three suites green**.

**Reproduction steps** (measured by the Lead):
```bash
cp -r /sdcard/DSHBox/ripple /tmp/f1 && cd /tmp/f1
sed -i "s|setMaybeRemoteText(\$('#arName'), m.name \|\| '歌手', true);|setMaybeRemoteText(\$('#arName'), m.name \|\| '歌手', false);|" app/js/app.js
sed -i "s|setMaybeRemoteText(\$('#arName'), d.info.name \|\| m.name \|\| '歌手', true);|setMaybeRemoteText(\$('#arName'), d.info.name \|\| m.name \|\| '歌手', false);|" app/js/app.js
RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom NODE_PATH=/tmp/jsdom/node_modules \
  node --test tests/i18n-skip-sel.test.js tests/i18n.test.js tests/release-1.6.0.test.js
```
**Measured result**:
```
ℹ tests 75   ℹ pass 75   ℹ fail 0
```
(`i18n-skip-sel` 8/8, `i18n.test` 30/30, `release-1.6.0` 37/37 — **all green**)

**Root cause**: the 1.6.0 registration comment says:

> 歌手页 / 分类页里**装远程数据**的容器（arName / arSub / arList / arIntro / arSimi / catTitle / catCount / catGrid / catChips）走的是 `setMaybeRemoteText($('#id'), text, true)` 这条通道，写入时自己挂 `data-i18n-skip`，所以不出现在这两张名单里 —— **它们不在本元测试的「用变量写 textContent」取样范围内**。

**The first clause is true; the conclusion does not follow.** The meta-test's three sampling patterns only match `X.textContent = <variable>`, and `setMaybeRemoteText` writes:

```js
// app/js/app.js:7393-7399
if (isRemote) {
  el.setAttribute('data-i18n-skip', '');
  el.textContent = text;        // ← text is a formal parameter
} else {
  el.removeAttribute('data-i18n-skip');
  el.textContent = text;        // ← same, formal parameter
}
```

`text` is a formal parameter → it falls into `UNRESOLVED_OK`'s `['el', '通用元素形参…']` → **silently exempt**. So the whole class of regressions "a remote container lost its skip" has **zero coverage** over the 9–14 remote containers 1.6.0 added.

**Why this is a blocker and not a medium**: `tests/i18n-skip-sel.test.js:560-566` states explicitly that this meta-test exists to prevent "the five consecutive recurrences from 1.3.8 to 1.5.0". 1.6.0 introduced **the largest batch of remote containers in the repository's history** (9 artist page + 5 category page + 3 hero) and, in doing so, stepped outside the existing defence. **This is not "one test too few" — it is new code deliberately opting out of an existing defence, while the comment describes it as "already safe".**

**Measured harm**: the upstream **category names are themselves dictionary words** — `en.js` has `"流行": "Pop"`, `"摇滚": "Rock"`, `"全部": "All"`, and NetEase's category directory contains exactly "流行", "摇滚", "华语", "民谣". The moment `app.js:8370`'s `setMaybeRemoteText($('#catTitle'), _catCur, true)` becomes `false`, the English UI's category heading becomes "Pop" / "Rock" / "All".

**Fix suggestion**: give remote containers an **independent assertion** rather than relying on sampling:
1. Register these ids in `REMOTE_CONTAINERS`: `arName` / `arSub` / `arList` / `arIntro` / `arSimi` / `catTitle` / `catCount` / `catGrid` / `catChips` / `heroSub` / `heroTitle` / `heroRelaxTitle` / `heroRadarTitle`;
2. Add an independent assertion: **for these ids, `I._wouldTranslate(el)` must be `false`** (i.e. remote containers must be pruned).

**Side effects**:
- Some ids are not in `index.html`'s static DOM (dynamically created) → they must be explicitly registered under the existing `dynamicLeaks` mechanism with a stated reason, or stub elements must be created before asking `_wouldTranslate`;
- this new assertion will **expose the two places that are already wrong** (H-7's `arSub`, and `catCount` mentioned in §11-D-2) — **add the guard and fix the bugs in the same batch**, or the suite goes red on the spot.

---

## 2. High (6 items)

### H-4 [high] The hero's "7-second autoplay" has never started — unless the user drags by hand, the hero stays on card 1

**Location**: `app/js/app.js:1921-1930` (`startHeroAuto`), `app/js/app.js:1697-1790` (`renderHeroTrack`), `app/js/app.js:1830-1910` (`bindHeroRotator`)

**Previous-version status**: **newly introduced** (the hero carousel is a 1.6.0 feature).

**Symptom**: the home page's hero has three cards, the dots are drawn, and it can be swiped manually or switched by tapping a dot — but **it does not move by itself**. The user must first drag once or tap a dot; only then does the autoplay begin.

**Root cause**: `startHeroAuto()` has exactly **three** call sites:

| Line | Context | `_hero.cards.length` at that moment |
|---|---|---|
| `app.js:1881` | after a drag ends (`onUp`) | ≥2 ✅ |
| `app.js:1898` | after a dot is tapped | ≥2 ✅ |
| `app.js:1909` | end of `bindHeroRotator()` | **= 1 ❌** |

And line 3 of `startHeroAuto()` is:

```js
function startHeroAuto() {
  stopHeroAuto();
  if (_hero.cards.length <= 1) return;   // ← at boot only one card exists → returns here
  ...
}
```

**Why only one card at boot**: `heroCardKeys()` requires `App._heroRelax` / `App._heroRadar` to **have data** before adding relax/radar to the track, and that data only arrives after `loadHeroCards()` finishes its `homepage/block/page` call. **When the data arrives the path taken is `renderHeroTrack()`, and `renderHeroTrack()` never calls `startHeroAuto()`.**

Hence the timeline:

```
boot
 └─ bindHeroRotator() → startHeroAuto() → cards.length===1 → return (no timer ever created)
data arrives
 └─ loadHeroCards() → fillHeroCards() → renderHeroTrack() (rebuild track, draw 3 dots)
    └─ ★ nothing calls startHeroAuto() ★
user drags once / taps a dot
 └─ startHeroAuto() → cards.length===3 → timer created → only now does it rotate
```

**Measured evidence** (the Lead ran this in jsdom with the **unmodified `app.js`**, stubbing `Netease.homepageBlocks` so the data arrives normally):

```
DOM 里 hero 卡片 = ["roam","relax","radar"]
DOM 里可见卡片 = ["roam","relax","radar"]
DOM 圆点数 = 3
7s 自动轮播定时器调度次数 = 0        ← key criterion
轨道 transform = translateX(0px)

❌ 结论：卡片数据已回来、圆点也画出来了，但自动轮播定时器从未被调度
```

**Reproduction steps**:
1. Open the app and wait for the hero's second and third cards to load (you can see three dots);
2. **Touch nothing** and wait 30 seconds;
3. The hero stays on card 1 and the first dot stays highlighted.

**Fix suggestion**: hang the start point on "the state changed", not on "the handler got bound":

```js
// app/js/app.js: end of renderHeroTrack(), after the track is rebuilt
if (keys.length > 1) startHeroAuto();
```

**Side effects**:
- ① `renderHeroTrack()` has three call sites (boot, data arrival, settings toggle), so this adds one more `startHeroAuto()` call at boot — but `cards.length===1` there, so line 3 returns immediately: **no side effect**;
- ② when the user turns a card off in settings, `renderHeroTrack()` re-indexes and calls `heroSnapTo(_hero.index, true)`, after which `startHeroAuto()` restarts the 7-second timer — that is the desired behaviour (the user just interacted, so restarting the countdown is right);
- ③ if you want to be more precise, you could restart the timer only when `_hero.cards.length` actually changed, but that needs a "previous length" field: **little benefit, not recommended**;
- ④ **Do not move `stopHeroAuto()` along with it** — `startHeroAuto()` already calls `stopHeroAuto()` on its first line, and a duplicate call is harmless.

---

### H-5 [high] After enabling a home card in settings, the new card takes up to 10 minutes to appear (wrong cache short-circuit condition)

**Location**: `app/js/app.js:1942-1961` (`loadHeroCards`, short-circuit condition at `:1946-1947`), `app/js/app.js:12525-12528` (the toggle handler)

**Previous-version status**: **newly introduced** (the three hero cards are a 1.6.0 feature).

**Symptom**: enable "Relax picks card" or "Radar playlists card" in settings → go back to the home page → **the new card does not appear**; you have to wait for the 10-minute cache to expire or restart the app.

**Root cause**: the cache short-circuit condition says "short-circuit if **any one** card has data":

```js
// app/js/app.js:1946-1947
if (App._heroBlocksAt && Date.now() - App._heroBlocksAt < 600000
  && (App._heroRelax || App._heroRadar)) {      // ← any one card having data short-circuits
  fillHeroCards();
  return;
}
```

while filling **only fills the cards that were enabled at the time**:

```js
// app/js/app.js:1954-1955
if (s.heroRelaxCard) App._heroRelax = r.styleSongs || [];
if (s.heroRadarCard) App._heroRadar = r.radarPlaylists || [];
```

So for a user who loaded with "radar on, relax off", turning relax on later hits the short-circuit (radar has data) → `_heroRelax` is **still empty** → `heroCardKeys()` excludes the relax card.

**Reproduction steps**:
1. Settings → Home: **enable** "Radar playlists card", **disable** "Relax picks card";
2. Return to the home page and wait for the cards to load (the radar card appears);
3. Go back into settings and **enable** "Relax picks card" → return to the home page;
4. Only the radar card is there; the relax card **does not appear**;
5. It appears only after 10 minutes or an app restart.

**Fix suggestion**: change the short-circuit condition to "**every currently enabled card has data**":

```js
const needRelax = s.heroRelaxCard, needRadar = s.heroRadarCard;
const ready = (!needRelax || (App._heroRelax && App._heroRelax.length))
           && (!needRadar || (App._heroRadar && App._heroRadar.length));
if (ready && App._heroBlocksAt && Date.now() - App._heroBlocksAt < 600000) {
  fillHeroCards();
  renderHeroTrack();     // ← add this too (see §11-M-3)
  return;
}
```

Or force invalidation in the toggle handler by setting `App._heroBlocksAt = 0` when enabling.

**Side effects**:
- toggling a card **sends one extra** `homepage/block/page` (the upstream returns the whole page, ~400KB). That is **correctness traded for traffic**, and it is worth it;
- if traffic matters, you could refetch only the missing block — but the upstream endpoint returns a whole page and **cannot be fetched per block**, so a full refetch is the only option;
- ⚠️ **Note the interaction with H-4**: only after H-4 is fixed does `renderHeroTrack()` actually get used, and only then does this fix pay off.

---

### H-6 [high] Playlist reorder submits collected third-party playlists too — the save always fails

**Location**: `app/js/app.js:8685` (`Netease.reorderPlaylists(list.map((p) => p.plId))`), `app/js/app.js:8651` (`const list = (App._myPl || []).slice()`), `app/js/netease.js:784-789` (`userPlaylists` returns created + collected in full)

**Previous-version status**: **newly introduced** (playlist management is a 1.6.0 feature).

**Symptom**: a user who has collected someone else's playlist gets "failed to adjust order" when saving in "My playlists → Manage → Reorder", because the upstream `playlist/order/update` only accepts the **full list of the account's own playlists** — mixing in collected ids errors out.

**Root cause**: `App._myPl` holds the return of `Netease.userPlaylists()`, and the upstream endpoint returns "**created by me + collected by me**". `mapPlaylist` keeps only a `kind:'收藏'` marker and **does not keep a `subscribed` boolean**, so the reorder flow cannot tell the two apart.

**Reproduction steps**:
1. Sign in and collect any third-party playlist (search playlists → collect);
2. Library → My playlists → Manage → Reorder;
3. Move any item → Save → toast "failed to adjust order" plus the upstream error text.

**Fix suggestion**:
1. add `subscribed: !!p.subscribed` to `mapPlaylist`;
2. have `manageReorder`'s `list` take only entries with `!p.subscribed` (collected playlists should not appear in the reorder panel either — they are not orderable);
3. the submission must still be the **full set of self-created playlists** (the upstream wants a full list, not a delta) — after filtering, that is exactly what you get.

**Side effects**:
- collected playlists remain **visible** in the "My playlists" list (that is a display concern, unaffected) — they simply do not appear in the reorder panel;
- if the user has zero self-created playlists, the reorder entry should be hidden — the existing `list.length` check already covers that;
- **The `manageReorder` UI must be filtered too**: filtering only the submitted list while still showing collected playlists would leave the user moving a row that never moves.

---

### H-7 [high] The artist page's sub-line "N albums · N songs" is always Chinese in the English UI (i18n gap plus two implementations of one feature)

**Location**: `app/js/app.js:8125-8128` (`openArtist` writes the sub-line), compared with `app/js/app.js:1242-1243` (`arCardHTML` — the search-page artist card, **whose implementation is correct**)

**Previous-version status**: **newly introduced** (the artist page is a 1.6.0 feature).

**Symptom**: switch to English → search "周杰伦" → tap the artist card → the sub-line reads **"123 张专辑 · 456 首歌"** (Chinese units).

**Root cause**: `app.js:8126-8127` builds the string raw:

```js
const bits = [];
if (d.info.albumSize) bits.push(d.info.albumSize + ' 张专辑');
if (d.info.musicSize) bits.push(d.info.musicSize + ' 首歌');
setMaybeRemoteText($('#arSub'), bits.join(' · '), true);   // ← marked remote → translation skipped entirely
```

The number and its unit are **local UI copy**, but they are marked remote. And the `data-i18n-skip` that `setMaybeRemoteText(..., true)` attaches means the i18n observer **never reaches this element at all**.

**More ironically**: the very same file at `app.js:1242-1243` (the search-page artist card) uses the **correct** form:

```js
if (a.albumSize) bits.push(TT('{n} 张专辑', { n: a.albumSize }));
if (a.musicSize) bits.push(TT('{n} 首歌', { n: a.musicSize }));
```

**Same semantics, two implementations** — the copy-paste fork this repository has produced repeatedly.

**Knock-on consequence**: the four unit entries added to `en.js` for this in 1.6.0 (`"张专辑"` / `" 张专辑"` / `"首歌"` / `" 张"`) are **dead entries** — nowhere in the repo is a `TT()` call applied to these strings.

**Reproduction steps**:
1. Settings → Language → English;
2. Search "周杰伦" → the result page leads with a "Artists · N" section → tap an artist card;
3. The artist page's header sub-line shows **"123 张专辑 · 456 首歌"**;
4. For contrast, the artist card on the search page shows "12 albums · 30 songs" (correct).

**Measured evidence** (the Lead replicated `app.js:8125-8128` exactly under jsdom):
```
【缺陷】歌手页副行 arSub = "12 张专辑 · 30 首歌"    data-i18n-skip = ""
【对照】搜索卡副行 = "12 albums · 30 songs"
```

**Fix suggestion**: align with `app.js:1242-1243`:
```js
const bits = [];
if (d.info.albumSize) bits.push(TT('{n} 张专辑', { n: d.info.albumSize }));
if (d.info.musicSize) bits.push(TT('{n} 首歌', { n: d.info.musicSize }));
setMaybeRemoteText($('#arSub'), bits.join(' · '), false);   // ← true becomes false
```

**Side effects**:
- ① `setMaybeRemoteText(..., false)` removes `data-i18n-skip` and lets the observer translate it — `#arSub` is **not** in `SKIP_SEL` (`app/js/i18n.js:78-91`), so the observer can reach it: **safe**;
- ② the `TT('{n} 张专辑')` template already **exists** in `en.js` (`en.js:1173` / `1174`) — usable as is;
- ③ ⚠️ **But `false` means "translatable"** — if someone later replaces `albumSize` with an upstream-returned string instead of a `TT()` result, remote data becomes translatable again. The more robust form is to **translate before writing and still mark the whole thing remote**:
  ```js
  setMaybeRemoteText($('#arSub'), TT('{n} 张专辑', {n: d.info.albumSize}) + ' · ' + TT('{n} 首歌', {n: d.info.musicSize}), true);
  ```
  Then "the translation happens before the write, and the write is still skipped wholesale" — neither the number nor the unit can ever be translated. **This is the recommended form**; it has zero side effects.

---

### H-8 [high] The `.no-transition` class `heroSnapTo` relies on does not exist in CSS — "instant positioning" actually plays a transition

**Location**: `app/js/app.js:1789` (`track.classList.add('no-transition')`), `app/js/app.js:1794` (`track.classList.remove('no-transition')`); the CSS side has only `app/css/layouts.css:507`'s `.hero-track.dragging{transition:none}`

**Previous-version status**: **newly introduced** (the hero carousel is a 1.6.0 feature).

**Symptom**: the hero **plays a transition animation** instead of jumping when it is "instantly positioned". Two visible consequences:
1. on first load, the second and third cards' dot/index and visual position are **out of sync** (the animation slides from the old position);
2. after the user turns a card off in settings, `renderHeroTrack()` re-indexes and the track **slides from the old position** rather than jumping — the user sees the cards "drift".

**Root cause**: the JS uses `no-transition` while the CSS defines `dragging` — **two different names**:

```bash
$ grep -rn "no-transition" app/css/ app/js/ app/index.html
app/js/app.js:1789:    if (instant) track.classList.add('no-transition');
app/js/app.js:1792:      /* 强制一次 reflow 后再撤掉 no-transition，否则过渡动画还是会播 */
app/js/app.js:1794:    track.classList.remove('no-transition');
# app/css/ → 0 hits
```

while `.hero-track` does have a transition (`app/css/layouts.css:504`):
```css
transition:transform calc(var(--dur) * 1.4) var(--ease-soft);
```

**Reproduction steps**:
1. Open the home page and wait for the three hero cards to be ready;
2. Settings → Home → turn off "Radar playlists card";
3. Return to the home page — the track **slides smoothly** to card 2 instead of jumping.

**Fix suggestion**: either way — the recommended option is to **reuse the class that already exists**:
```js
// app/js/app.js:1789 / 1794
if (instant) track.classList.add('dragging');
...
if (instant) { void track.offsetWidth; track.classList.remove('dragging'); }
```

**Side effects**:
- reusing `dragging` hits the very same rule (`.hero-track.dragging{transition:none}`), so **the effect is identical**;
- the `dragging` class is added in `onDown` (`:1844`) and removed in `onUp` (`:1867`) — borrowing it during `heroSnapTo(instant)` is semantically right (no transition should be playing during that window);
- ⚠️ **Do not** instead add a new CSS rule for `no-transition` — that would institutionalise two synonymous class names and create another drift-prone list;
- **Consider adding a guard**: assert that the class names the JS uses actually exist in CSS (this class of bug — "the JS's class name is not in the CSS" — is catchable with a single grep).

---

### H-9 [high] "Edit description" reads the wrong field — the dialog starts empty and overwrites the upstream description with an empty string

**Location**: `app/js/netease.js:726` (`playlist()` maps the description to `desc`), `app/js/app.js:8585` (`manageDesc` reads `cur.description`), `app/js/app.js:8589` (writes `cur.description`)

**Previous-version status**: **newly introduced** (playlist management is a 1.6.0 feature).

**Symptom**: open one of your own playlists → Manage → Edit description → the input box **is empty** (even when the playlist already has a description); type something and save → success; **open it again → the box is empty again**.

**The more serious knock-on effect**: if the user changes nothing and just confirms, an **empty string is submitted** — and the backend `playlist_desc_update` explicitly accepts an empty string (semantics: "delete the description") → **the user's existing description is silently erased**.

**Root cause**: the field names do not match.

```js
// app/js/netease.js:726 — the mapped key is called desc, and truncated to 200 chars
desc: (pl.description || '').slice(0, 200),
```
```js
// app/js/app.js:8585 — reads description
const d = await promptDialog(TT('修改歌单描述'), TT('最多 1000 字，留空即删除描述'), cur.description || '');
// app/js/app.js:8589 — writes description
cur.description = String(d);
```

**Measured evidence** (the Lead stubbed the upstream under jsdom and fed a playlist carrying `description`):
```
映射结果 keys = id,plId,title,sub,cover,desc,creator,creatorId,privacy,userId,tracks
pl.description = undefined   ← this is what app.js:8585 reads
pl.desc       = "这是一段很长的已有描述"
结论：❌ app.js:8585 的 cur.description 恒为 undefined → 弹窗初值永远是空串
```

**Reproduction steps**:
1. Sign in → My playlists → open a **self-created playlist that has a description**;
2. Manage → Edit description → the input box is **empty**;
3. Confirm without typing → toast "Saved";
4. Open the playlist's Manage → Edit description again → still empty (the upstream description has been wiped).

**Fix suggestion**: add a **separate field** in `app/js/netease.js` next to `:726`; do not touch `desc`:
```js
desc: (pl.description || '').slice(0, 200),          // for the sub-line, unchanged
description: pl.description || '',                    // for the manage panel, untruncated
```
then have `app.js:8585/8589` read `cur.description`.

**Side effects**:
- ① the new field makes the playlist object carry one more copy of a long string (negligible memory — a playlist description is at most 1000 characters);
- ② **Do not** change `app.js` to read `cur.desc` — `desc` is truncated to 200 characters while the save limit is 1000, so that would **truncate-and-overwrite** the upstream text beyond 200 characters, which is **strictly worse**;
- ③ there is a second truncation layer at `app.js:8588` (`String(d).slice(0, 1000)`, JS code-unit semantics) whose semantics differ from the backends' — see M-9. **Fix it in the same batch** (use `[...String(d)].slice(0,1000).join('')`);
- ④ **user visibility**: after the fix, "edit description" still **shows the description nowhere on the playlist page**, so the user sees no evidence that the change took effect. **Consider also showing the description on the playlist page's sub-line or in an expandable area** — otherwise the action remains invisible in the UI.

---

## 3. Medium (9 items)

### M-1 [medium] The playlist management panel has no "remove track" entry — only 7 of the 8 actions were built

**Location**: `app/js/app.js:8490-8497` (`showPlaylistManage`'s actions array has only 6 entries), `app/js/netease.js:1329-1336` (`mutatePlaylistTracks` already supports `op==='del'`), `server.js:1516-1522` (`playlist_tracks_op` already supports del)

**Previous-version status**: **newly introduced**.

**Symptom**: open one of your own playlists → "Manage" → the panel shows six buttons (rename / edit description / add songs / set public-or-private / reorder playlists / delete playlist) — **there is no "remove track"**.

**Root cause**: the back end and the front-end API layer **already support** `del`; only the **UI layer was not wired up**. The CHANGELOG summary claims "create, rename, edit description, add songs, **remove**, reorder, public/private, delete — eight actions".

**Reproduction steps**:
```bash
grep -n "mutatePlaylistTracks" app/js/app.js
# only one hit: app.js:8616 → op is always 'add'
grep -n "'del'" app/js/app.js
# no match
```

**Fix suggestion**: add `['removetracks', '移出歌曲']` to the actions array at `app.js:8490` and implement multi-select from `cur.tracks` calling `Netease.mutatePlaylistTracks(pid, 'del', ids)`.

**Side effects**:
- the new UI needs a track-selection interaction — the existing `pickTracks` selects **from the library** (`app.js:8613`), while removal must select **from `cur.tracks`**, so a picker must be reused or written;
- `cur.tracks` holds at most 300 tracks (`app.js:8032`'s `PL_MAX`);
- after removal you must `App._plCache.delete(pid)` (as `app.js:8618` already does) and call `invalidateMyPlaylists()`;
- **The alternative**: drop "remove" from the eight actions in the CHANGELOG. **But that only stops the document from lying — the feature is still missing.** This repository's stated preference is "better to error than to fail silently", so build the UI.

### M-2 [medium] Three hand-rolled panels are outside the modal stack — on APK the back button triggers "press again to exit"; the reorder and picker panels also lack Esc

**Location**: `app/js/app.js:8523` (`plManageSheet`), `app/js/app.js:8650` (`manageReorder`), `app/js/app.js:8722` (`pickTracks`) — all hand-roll `.modal-wrap`; `modal()` (`app.js:14614`) is the only place that pushes `_modalStack` (`app.js:14666`); `__rippleBack` (`app.js:5964`) only knows `modalTop()` / `.np-sheet.on` / `#np`

**Previous-version status**: **newly introduced** (all three panels are 1.6.0 features).

**Symptom**:
- **On APK**, opening "Manage playlist / Reorder / Pick songs to add" and pressing the system back button **does not close the panel** — it shows "press back again to exit", and a second press **exits the app** with the panel still on screen;
- **On desktop**, Esc does nothing in `manageReorder` / `pickTracks` (`plManageSheet` does handle Esc), and clicking the backdrop does not close them either.

**Reproduction steps**: APK → My playlists → Manage → press back → the exit prompt appears instead of the panel closing.

**Fix suggestion**: route all three panels through `modal()` (which already has Esc / backdrop / focus restoration / the modal stack), or at least push the `{close}` handle onto `_modalStack` and pop it in `finish`; add Esc and backdrop-click to `manageReorder` / `pickTracks`.

**Side effects**: `modal()`'s button-bar structure differs slightly from these three panels' custom structures (`.modal-btns` becomes a fixed footer), so check the styling during migration; focus restoration follows `modal()`'s behaviour. **Note that `plManageSheet`'s return semantics (it returns an action key) differ from `modal()`'s (returns `true`/`null`/the input value)** — you cannot simply swap them; either extend `modal()`'s contract (it is shared by every confirm dialog — not advisable) or keep the hand-rolled overlay and **add the modal-stack push/pop** (smallest change, recommended).

### M-3 [medium] `loadHeroCards`'s cache branch does not call `renderHeroTrack()` — the two paths behave differently

**Location**: `app/js/app.js:1946-1950` (the cache branch only does `fillHeroCards(); return;`), compared with `app.js:1956-1957` (the network branch does call `renderHeroTrack()`)

**Previous-version status**: **newly introduced**.

**Verdict**: **not currently user-visible** (the settings toggle handler at `app.js:12525` also calls `renderHeroTrack()`, which happens to cover it), **but it is a fragile dependency** — the two paths disagree, and only the caller's coincidental extra call saves it.

**Reproduction steps**: go into settings and turn off "Relax picks card" → turn it back on → the card does come back (because the handler called `renderHeroTrack()` first).

**Fix suggestion**: have the cache branch call `renderHeroTrack()` too, so the two paths agree.

**Side effects**: none (`renderHeroTrack()` is idempotent).

### M-4 [medium] "Set to public/private" does not sync `App._plCache` — after reopening the playlist the button text contradicts the actual state

**Location**: `app/js/app.js:8634` (`cur.privacy = wantPrivate ? 10 : 0;`), compared with `app/js/app.js:8574-8578` (`manageRename` **does** sync `App._plCache`)

**Previous-version status**: **newly introduced**.

**Symptom**: set one of your own playlists to private → success → toast "Now a private playlist" → **leave the playlist page and re-enter it** (hitting the `App._plCache` cache) → the management panel again says "set to private" (instead of "set to public").

**Root cause**: `managePrivacy` only updates the in-memory `cur.privacy` and **does not update the copy in `App._plCache`**. `manageRename` does (`app.js:8574-8578` carries an explicit comment: "the cached title in the playlist list must change too").

**Reproduction steps**:
1. Open one of your own public playlists → Manage → set to private → confirm;
2. Go back to the library → reopen the same playlist → Manage → the panel says "set to private" (it is already private).

**Fix suggestion**: sync `App._plCache.get(pid).privacy` after a successful `managePrivacy`, matching `manageRename`.

**Side effects**: none.

### M-5 [medium] `renderCatChips` does not implement the `.slice(12)` its comment promises, and `_catHot` is fetched but never used

**Location**: `app/js/app.js:8408-8410` (`renderCatChips`: `const names = _catList.length ? _catList : [_catCur];` — **no slice**), `app/js/app.js:8383` (the comment "only the first 12 are drawn on the first screen"), `app/js/app.js:8393` (`_catHot = hot` is assigned and then **never read anywhere**)

**Previous-version status**: **newly introduced** (the category directory is a 1.6.0 feature).

**Symptom**: enter "All categories" → the chip strip holds the **complete directory** (dozens of names) → a very long horizontal scroller. And `loadCatChips` sends an extra `playlistHotTags(12)` request whose result is **never used**.

**Fix suggestion**: **keep the full directory** (this is the "complete directory" page; implementing the slice would contradict the page's purpose) and **delete the `playlistHotTags(12)` call** from `loadCatChips` — the hot 12 are already used by the library entry strip (`renderHomeCategoryChips` calls `Netease.playlistHotTags(12)` itself). Also fix the comment at `app.js:8383` to match the implementation.

**Side effects**: one fewer request (good). **But check that `_catHot` is not referenced elsewhere** — measured: no reads anywhere.

### M-6 [medium] Comments from page 2 onward have no like / reply / floor-view buttons (two templates for one entity)

**Location**: `app/js/app.js:6824-6831` (the `line()` inside `loadMoreComments` — no `data-cid`, no `.cmt-acts`), versus `app/js/app.js:6689-6709` (the first-screen `line()`, which has like / reply / floor)

**Previous-version status**: **newly introduced** (comments are a 1.5.5 feature, but 1.6.0's addition of a like button exposed this fork).

**Symptom**: comments loaded via "load more" **can only be read** — they cannot be liked, replied to, or expanded to see replies; users conclude "the comments further down are broken".

**Reproduction steps**: open any song with more than 20 comments → Comments → scroll to the bottom → "Load more" → the newly appearing comment rows have no action buttons at all.

**Fix suggestion**: promote the first-screen `line()` to a module-level shared function (it depends only on `c` and `fmtN`) and have `loadMoreComments` reuse it. Since like / reply / floor are all delegated on `#cmtBody`, adding `data-cid` makes them work automatically.

**Side effects**: none. **Note that the two copies of `fmtN` must be unified too** (each site writes its own today; they behave identically today but will drift).

### M-7 [medium] When all six artist requests fail, the empty result is written into a permanent cache — after the network recovers the page stays empty for the whole session

**Location**: `app/js/app.js:8146-8168` (`loadArtist`: six requests each with their own `.catch` → `Promise.all` **always resolves**), `_arCache.set(aid, d)` after a successful `openArtist` (a `Map` with **no TTL**)

**Previous-version status**: **newly introduced**.

**Symptom**: open an artist page while offline / on a weak network — all requests fail but the page renders "successfully" as "this artist has no top songs", and **the empty object is cached**; even after the network recovers, entering that artist again **stays empty for the rest of the session** — only a restart helps.

**Reproduction steps**:
1. Go offline → tap any artist name → you see the empty state;
2. Restore the network → go back and enter the same artist → **still the empty state** (no retry).

**Fix suggestion**: mirror the playlist page's already-fixed "empty-cache refetch": before returning, `loadArtist` should detect "all six empty" and **not write the cache**; `openArtist` should force a refetch when it hits a cache entry whose `info/hot/songs` are all empty.

**Side effects**: repeatedly entering while offline repeatedly sends requests (all fail) — acceptable, failures already have catch handlers; if you want to save traffic, add a 30-second failure cooldown.

### M-8 [medium] The 65 new backend error messages are guaranteed to show Chinese in the English UI

**Location**: `server.js:1037` (`what + ' 必须是数字'`), `:1045` (`what + ' 不能为空'`), `:1047` (`what + ' 最多 ' + max + ' 字'`), `:1070` (`what + ' 里有不合法的歌曲 id'`); consumer `app/js/app.js:8580` (`toast(TT('改名失败'), e.message, 'warn')`)

**Previous-version status**: **newly introduced** (1.6.0 is the first release to add substantial backend parameter validation).

**Symptom**: in the English UI, any failed playlist write operation produces a mixed-language toast:

> **Couldn't rename**
> `playlist_name_update: 歌单名 必须是数字`

**Root cause**: the backend's `message` reaches the front-end toast **verbatim**; `toast()` (`app.js:15464`) emits `esc(desc)` with **no translation**. The front end *titles* ("改名失败" and friends) do have `en.js` entries — the *bodies* are all missing.

**Measured evidence**:
```bash
git diff HEAD -- server.js | grep "^+" | grep -oP "'[^']*[\x{4e00}-\x{9fff}][^']*'" | sort -u
# ' 一次最多 1000 首' ' 不能为空' ' 字' ' 必须是数字' ' 最多 '
# ' 里有不合法的歌曲 id' 'playlist_create: 歌单名' 'playlist_name_update: 歌单名'
# 'playlist_order_update: 歌单 id' 'playlist_tracks_op: 歌曲 id' '全部' '系统错误'
```
13 `what` prefixes × 5 suffixes = **65** complete messages missing from `en.js`.

**Fix suggestion** (either):
- **A (recommended, cures the root cause)**: make the backend `message` **structured** (`{code, args}`) and have the front end look up the dictionary by code. This touches all three ends.
- **B (cheap)**: have the front end translate `e.message` with `TT(e.message)` and add the 65 entries to `en.js` (**the complete key must exist for a whole-string hit** — `T()` tries a whole-string match first, then splits on `' · '`, then tries fragments).

**Side effects** (B): 65 more entries in `en.js`; `tests/i18n.test.js`'s "the dictionary covers every Chinese UI string in the source" assertion will **not** complain (it only requires source Chinese to be in the dictionary, and the backend `server.js` is outside its sampling range); confirm that `i18n.test.js:454` ("key and value identical and containing Chinese") is not tripped — all 65 translations differ, so it is safe.

### M-9 [medium] The three ends disagree on text-length semantics (playlist name 40 chars / description 1000 chars), and the ⑪ guard is a false green

**Location**:
- Node `server.js:1043-1048` `reqText` uses `s.length` (UTF-16 **code units**)
- Java `NeteaseClient.java:277-282` `requireText` uses `s.length()` (**code units**)
- Rust `netease.rs:1405-1414` `require_text` uses `chars().count()` (**code points**)
- guard `tests/release-1.6.0.test.js:522-541` (⑪ "the playlist-name/description length caps agree across the three ends") **only asserts that the numbers 40 / 1000 appear in the source** — it never checks the counting unit

**Previous-version status**: **newly introduced** (`reqText` / `requireText` / `require_text` are new in 1.6.0). **This is the same shape as M-1 in the 1.5.0 report, recurring** — and the repository still carries the comment from back then (`NeteaseClient.java:785-791`: "the character count uses codePointCount rather than String.length()… while the Rust side uses chars().count()… using length() would make the same 140-character comment judged differently on the two ends"). **The new code did not inherit this established convention.**

**Measured evidence** (each end's source semantics replicated verbatim, then compared):
```
40 emoji (UTF-16 len 80)  | java REJECT | rust ok | node REJECT   ← DRIFT
```
→ **a playlist name of 40 emoji is accepted on the desktop and rejected on the APK and the web.**

**The more serious variant is data corruption under truncation**: for `playlist_desc_update`'s 1000-character cap, Java uses `substring(0,1000)` (code units) → a description of 500 emoji + "x" (UTF-16 length 1001) **splits the 500th emoji into an orphaned surrogate** → `getBytes("UTF-8")` encodes it as `?` → **the emoji becomes a question mark on the APK and the web, while the desktop is fine**.

**Fix suggestion**: standardise on **code points**:
- Node: `[...s].length > max`; truncation via `Array.from(str).slice(0,1000).join('')`
- Java: `s.codePointCount(0, s.length()) > max`; truncation via `desc.offsetByCodePoints(0, 1000)`
- Rust: unchanged (already correct)

At the same time, change `server.js:1273`'s `comment_add` 140-character check from `txt.length` to `codePointLength(rtxt)` (**one file, two checks of the same kind, two different semantics** — a leftover from 1.5.0's M-1).

**Side effects**: the playlist-name and comment caps are **relaxed** for emoji users (40 code points > 40 code units); the upstream may have its own length limits — if it rejects, the error passes through unchanged and is not silent. The change in truncation position does not affect already-stored data (only new writes). **Consider upgrading guard ⑪ to a behaviour test**: feed the same string ("41 emoji", "141 emoji", "1001 code units containing a surrogate pair") to all three ends and assert the rejection/truncation results agree.

---

## 4. Low (10 items)

| ID | Location | Issue | Suggestion and side effects |
|---|---|---|---|
| L-1 | `app/js/app.js:1789`/`1794` | The `.no-transition` class does not exist | See **H-8** (not repeated here) |
| L-2 | `app/js/app.js:1798-1800` | `heroSnapTo`'s `void track.offsetWidth` forces a reflow — but because the `no-transition` class is ineffective (**H-8**), that reflow never had the chance to skip the transition. **This resolves itself once H-8 is fixed** | Verify while fixing H-8. Side effects: none |
| L-3 | `app/js/app.js:1698`/`1839`/`1850` | `_hero.startT` and `_hero.moved` are **read nowhere in the repo** (dead state); the comment at `app.js:1879` claims "a fast flick (short time, small distance) also counts as a page turn", but `onUp` only looks at the distance threshold — **a flick does not turn the page** | Either implement the flick (`dt < 250ms && |dx| > 10`) or delete the fields and fix the comment. Implementing it has side effects: misjudging the user's intent to scroll vertically needs on-device verification |
| L-4 | `app/js/app.js:8562-8582` | `manageRename` updates `cur.title` and `App._plCache` but not the page's sub-line `sub` (which holds the track count, so it is unaffected) — **judged not a problem**, recorded here so the next round does not re-investigate | No change needed |
| L-5 | `app/js/app.js:8630-8639` | `managePrivacy`'s `cur.privacy = wantPrivate ? 10 : 0` may not match the upstream's actual values (the upstream uses `privacy=10` private / `0` public, but **the `privacy` field `playlist()` maps — `pl.privacy` — has an unverified 0/10 meaning**). **If the semantics are reversed, the button text will show the opposite of the actual state** | Measure the upstream `playlist` response's 0/10 correspondence once, then decide the button-text criterion. Side effects: none |
| L-6 | `app/js/netease.js:1305` | `_write()`'s fallback hands the upstream's developer wording straight to the user (`throw new Error(r.message || zhFail)`), and that string is not in `en.js` (see **M-8**). Reviewer C verified: the regex `/301|250|401/` at `:1291` **does not match 404** — that part is correct, it will not be mistranslated as "needs sign-in" | Change to `throw new Error(TT('操作失败，请稍后重试'))` + `err.detail = upstream message` (detail goes only into `Log.err`). Side effects: the upstream's specific reason (e.g. "playlist name already exists") is lost — the compromise is to log the detail and show local copy to the user |
| L-7 | `app/js/netease.js:1293` | `_write`'s catch matches `error.message` with the regex `/301|250|401/` — that regex matches **any** message containing "301", "250" or "401" (e.g. an upstream `{"code":400,"message":"参数错误 40123"}` is misjudged as "needs sign-in") | Trust only `e.needLogin` (`app/js/netease.js:349-352` already sets it correctly) and delete the regex; handle the HTTP-401 token-expiry case separately with `e.message === 'HTTP 401'`. Side effects: an upstream error carrying only the digits "301" without a code field would change from "please sign in" to "error code 301" — acceptable |
| L-8 | `app/js/netease.js:206-211` | `_shortCount` returns strings built from the literals `'亿'` / `'万'` (e.g. `'1.2万 次播放'`); `en.js`'s `"万"` / `"亿"` entries **cannot match** (whole-string matching) → the English UI shows "1.2万 次播放" on the hero's third card | Have `_shortCount` return `{num, unit}` with the unit going through `TT('万')` / `TT('亿')`. **Side effects**: `netease.js` is a pure API layer and cannot call `TT` (`TT` lives in app.js/i18n.js), so formatting must move to app.js or be passed in via `g.TT` — the cross-layer change is not trivial, so **record it for a later release** |
| L-9 | `app/js/app.js:6907` | The floor-collapse button uses `String(rc)` while the expanded form uses `fmtN(rc)` → "view 12000 replies" vs "1.2 万" are inconsistent | Unify on `fmtN`. Side effects: none |
| L-10 | `app/js/app.js:2900-2932` | QR cleanup uses the global `_qrSession`; with two scan dialogs open, closing the first stops the second one's polling | Use a session handle closed over per dialog. Side effects: none |

---

## 5. Other Issues (docs / tests / build)

### D-1 [medium] The CHANGELOG's guardrail count for 1.6.0 contradicts itself, and the breakdown does not match reality

**Location**:
- `CHANGELOG.md:40` — "this release adds **37** new guards (… 15 for new capability + **22** for on-device fixes)"
- `CHANGELOG.md:183` — "this release adds **36** new guards (… 15 + **21**)" ← **stale value, never updated**
- `docs/en/CHANGELOG_en.md:34` — "**37** new guards … 15 + **22**"
- `docs/en/CHANGELOG_en.md:253` — "**36** new guards … 15 + **21**" ← **stale value, never updated**
- `docs/维护者手册.md:480` / `docs/en/MAINTAINER_HANDBOOK.md:507` — "① new capability (**15**) … ② on-device fixes (**22**) … ③ third-round regression (**2**)" = **39 ≠ 37**

**Measured truth**: `tests/release-1.6.0.test.js` contains **37 `test()` calls**, and by the file's own section comments:
- first section (①…⑬) = **16**
- second section (⑭) = **14**
- third section (⑪) = **7**
16 + 14 + 7 = 37 ✅

**Suggestion**: standardise on the measured value, "**37 guards**", with a breakdown whose parts **must sum to 37** (either the file's actual 16 / 14 / 7, or a semantic grouping that sums to 37). Also `tests/release-1.6.0.test.js:8` and `:430` say "**20** commands" while `NEW_CMDS` actually holds **19** (`:445`'s test name says "19 new commands" — the file contradicts itself).

**Side effects**: none. `tests/release-notes.test.js` could gain an assertion that "the summary and detail counts must be equal and must equal the actual number of tests".

### D-2 [medium] `en.js` has 14 duplicate key groups, one of which has a drifted translation

**Location**: `app/js/lang/en.js` (the 1.6.0 addition block)

**Measured** (parsing the source): 980 keys total / 966 unique → **13–14 duplicate groups**:

| key | lines | the two values |
|---|---|---|
| `"歌手"` | 509 / 1181 | both `Artist` ✅ |
| `"歌手简介"` | 957 / 1183 | both `About the artist` ✅ |
| `"全部歌曲"` | 140 / 1187 | both `All songs` ✅ |
| `"专辑"` | 134 / 1188 | both `Albums` ✅ |
| `"收起"` | 264 / 1190 | both `Collapse` ✅ |
| `"加载更多"` | 1003 / 1191 | both `Load more` ✅ |
| `"读取失败"` | 870 / 1193 | both `Failed to load` ✅ |
| `"读取中…"` | 504 / 1194 | both `Loading…` ✅ |
| `"首歌"` | 1164 / 1208 | both ` songs` ✅ |
| `" 张专辑"` | 349 / 1169 / **1209** | all ` albums` ✅ |
| `"还没有推荐"` | 521 / 1227 | both `No recommendations yet` ✅ |
| **`"需要登录网易云账号"`** | **787 / 1235** | **`Needs a NetEase Cloud sign-in` / `Sign in to your NetEase account`** ⚠️ **values differ** |
| **`"没有要操作的歌曲"`** | **1246 / 1248** | same value, but **written twice in the same block** ⚠️ |

**Mechanism**: a duplicate key in a JavaScript object literal **silently overrides the earlier one** and raises no error. `tests/i18n.test.js` has four dictionary guards (coverage / no empty translations / key equals value / matching HTML tags) but **none checks for duplicate keys**.

**Suggestion**:
1. delete the 13 entries in the 1.6.0 block that duplicate older entries, keeping only the genuinely new ones;
2. decide which translation `"需要登录网易云账号"` should use (the two differ; the one at 1235 wins, making the one at 787 a **dead entry that can never be used**);
3. add a "no duplicate keys in `en.js`" guard.

**Side effects**: the dictionary shrinks from 966 entries by about 12, **which breaks no existing assertion** (`tests/i18n.test.js` is 30/30 green today; the older entries were already there — what is deleted is the new block's copy).

### D-3 [low] The 1.5.5 accordion-radius case is flaky under load — it will turn 1.6.0's CI red at random

**Location**: `tests/release-1.5.5.test.js:753` (the assertion `assert.ok(frames.length >= 10)`), `tests/run.sh:72-85` (a new comment claiming "moving it into the heavy group cures it")

**Measured**:
- running `node --test tests/release-1.5.5.test.js` alone 5 times → **5/5 green**;
- running it **three times in a row** on the same machine → **2/3 failures** ("only captured 5 frames, too few to judge (headless too slow?)");
- **the baseline `HEAD` (1.5.5) is red too** (measured with `git worktree add /tmp/ripple_head HEAD`) → **not a 1.6.0 regression**.

**Root cause**: 10 frames is a **hard-coded machine-load assumption**; rAF is throttled in headless Chrome. The heavy group in `tests/run.sh` solves **cross-file** contention, but **in-file rAF throttling is unaffected by the heavy group** — the new comment's claim that "moving it into the heavy group cures it" is **not borne out by measurement**.

**Suggestion** (outside 1.6.0's scope, but it will turn 1.6.0's CI red):
- change `frames.length >= 10` into a **duration-based** criterion (`span = frames[last].t - frames[0].t` must be ≥ 400ms), or **retry** when sampling is insufficient, or freeze time with CDP's `Emulation.setVirtualTimePolicy`;
- or turn "insufficient frames" into a **skip** rather than a failure (otherwise it fails at random, and `run.sh`'s skip gate — default 0 — misfires with it).

**Side effects**: a duration-based criterion is less sensitive (fewer frames but a sufficient span still judges "did the radius move with it"). But today's criterion is **both red and useless** on a slow machine (it reports "cannot judge" instead of "the radius did not follow"), which is essentially environment noise.

### D-4 [low] CHANGELOG ⑬'s "this release did not touch any end's interface layer" is factually wrong — all three ends gained 20 commands

**Location**: `CHANGELOG.md:152-154`

**Measured** (script comparing the `case` tables of `HEAD` vs the working tree):
```
JAVA new: playlist_catalogue playlist_hot_tags playlist_category_list top_playlist toplist_detail
          homepage_block artist_top_song artist_songs artist_albums artist_intro simi_artist
          playlist_create playlist_delete playlist_name_update playlist_desc_update
          playlist_tracks_op playlist_order_update playlist_privacy playlist_subscribe
RUST new: (exactly the same 20)  SRV new: (exactly the same 20)
```

And the guard at `tests/release-1.6.0.test.js:978-991` ("⑨ no end's interface layer was changed") merely asserts that "`hot_search` still points at `hotsearchlist/get` on all three ends" → **it cannot police the claim "no interface layer was changed"**.

**Suggestion**: reword CHANGELOG ⑬ to "the interface-layer changes are synchronised across the three ends (20 new commands added to all three)"; or upgrade the guard to assert "the three ends have the same command set and the same path set".

**Side effects**: none.

---

## 6. Previous-Version (1.5.3) Issue Fix Status

### 6.1 Item-by-item re-check of the 1.5.3 report's 8 items

| ID | Severity | 1.5.3 issue | 1.6.0 status | Evidence |
|---|---|---|---|---|
| B-1 | medium | `_idCardTimer` is a dead variable (declared + cleared + zeroed, but assigned nowhere) | **Fixed** | no `_idCardTimer` declaration remains in the repo; the confirmation card was renamed and is genuinely assigned |
| B-2 | low | two statements crammed onto one line at the end of `player.js`'s early-return block | **Fixed** | the formatting is split across lines |
| B-3 | low | the A-2/A-3 fix block mixes "probe decision" with "routing decision" in one early-return branch (**suggestion, not fixed that round**) | **Still not done** | `player.js` remains a single function mixing three responsibilities. **A structural suggestion, not a defect** — but Reviewer C notes that H-5 (the seamless-prefetch `crossOrigin`) is precisely a new bug growing out of that structure |
| B-4 | medium | `store.js`'s three fixes have zero test coverage repo-wide (**recorded**) | **Still uncovered** | `tests/store-s6-s7.test.js` and friends do not cover those three places. **A recorded guard gap, not a regression this release** |
| B-5 | low | D-7's final failure dialog still passed `d.error` through as raw English | **Fixed** | failure text is now categorised |
| B-6 | low | the identify-card's vertical position (rejected twice by on-device screenshots before landing on "flush with the screen bottom") | **Fixed** | position settled |
| B-7 | medium | "Unknown track · Unknown artist · 0:00" rows in the heart-mode queue | **Fixed** | the heart mode's dedicated `song_detail` backfill is in place |
| B-8 | medium | the identify card had no liquid-glass material at high quality | **Fixed** | the glass list includes the component; `tests/glass-manifest.test.js` green |

### 6.2 The 1.5.3 §10 "developer claims" reconciliation — and its most important root-cause recommendation

| 1.5.3 §10 recommendation | 1.6.0 status | Evidence |
|---|---|---|
| **Root cause ②**: a repo-wide scan for "using visible copy as a criterion" | **⚠️ Partial** | `i18n-skip-sel` / `undeclared-calls` guard the DOM side; but **"a new list container must be hand-registered into `findTrack`" — the same class of lesion — has no guard**, and 1.6.0's artist page steps into it again (**H-1**) |
| **Root cause ③**: a convention for atomic state markers (`_plSeq` / `_arSeq` / `_restoreSeq` each their own) | **⚠️ Partial** | `_arSeq` (artist page) and `_catSeq` (category page) were added, but **`openAlbumAsList` still does not take part in `_plSeq`** (two entry points, one page, one lock each); `findTrack`'s container list is still hand-maintained |
| **§8 P1**: add automated guards for the whole download chain (D-1…D-7) | **✅ Paid** | `tests/java/DownloadLogicTest.java` holds 32 real behaviour cases; this round measured **java tests 32 / pass 32 / fail 0**, and the whole package compiles (55 classes) |
| **§7.9 memo**: the toast de-duplication key is built before translation | **❌ Not fixed** | the shape is unchanged (in the English UI two different Chinese messages that translate to the same English text do not de-duplicate) |
| **§10 #4**: `heartCacheHit`'s `inQueue` branch is unreachable | **❌ Not fixed** | structure unchanged |
| **T-8**: the Java layer's and several UI interactions' fixes are correct but **have no case that would go red** | **⚠️ Partial** | 1.6.0's 37 new guards are of high quality (22/24 real), but **not one covers the Java layer or the Rust layer**; cross-end parameter consistency is still checked by hand (see **M-9**) |

### 6.3 Item-by-item re-check of 1.5.5's six claims

| Claim | 1.6.0 status | Evidence |
|---|---|---|
| ① the low-quality chart's colour split | **Fixed** | the low-quality tier in `responsive.css` keeps only `filter:none` and no longer stacks the parent background |
| ② "Play all"'s shadow was clipped (by 4px) | **Fixed** | `.pl-head`'s `padding-bottom` went 18 → 26px, **changed in both CSS files** (`components.css` + `responsive.css`), satisfying the "must change both" requirement |
| ③ the playlist page's back button did not return to the originating page | **Fixed** | the `_plFrom` mechanism; `markPlFrom()` is called before `openPlaylist` / `openDaily` / `openAlbumAsList` |
| ④ comment like / unlike (two different upstream endpoints) | **Fixed** | all three ends branch into two paths (`server.js:1341-1351`, `NeteaseClient.java:996`, `netease.rs:1045-1097`), and the three path sets agree |
| ⑤ the settings accordion's top and bottom moved apart when collapsing | **⚠️ The code is in place, but the guard is flaky** | the fix landed, but `tests/release-1.5.5.test.js:753`'s criterion is unstable under load (see **D-3**) — **it is equally red on the baseline HEAD, so it is not a 1.6.0 regression** |
| ⑥ the accordion's glass cards looked identical at high/low quality | **Fixed** | the criterion no longer depends on fonts (commit `369c770` replaced it with drawn black-and-white stripes) — a positive example of this repository's guardrail discipline |

### 6.4 1.5.4 claims (no standalone review report; checked against the CHANGELOG)

| Claim | 1.6.0 status | Evidence |
|---|---|---|
| all six "fixed correctly but untested" items became real guards | **✅ Still in effect** | the corresponding test files exist and are green |
| `hot_search` unified on `hotsearchlist/get` across the three ends | **✅ Still consistent** | `server.js:1257`, `NeteaseClient.java:858`, `netease.rs:866` — **the three paths agree; this one was fixed cleanly** |
| `vip/info/v2` → `music-vip-membership/client/vip/info` | **✅ Still consistent** | `server.js:1106`, `NeteaseClient.java:1257`, `netease.rs:582` |
| the `comment_like` cross-end criterion discipline ("only strings are accepted") | **❌ Broken this release** | 1.6.0's new commands `playlist_privacy` / `playlist_subscribe` reintroduce multi-form boolean parsing, and **the Rust side swallows JSON booleans into an empty string** (`netease.rs:548-556`'s `s()` returns `None` for `Value::Bool` → `private: true` becomes "set to public" on the desktop). **The same lesion, for the second time** |

---

## 7. Three-End Command Table (measured item by item — no drift)

**Measured** (script extracting every `case` from `HEAD` vs the working tree):

```
JAVA n=47 uniq 47 | RUST n=47 uniq 47 | SERVER n=47 uniq 47
in JAVA not RUST: []   in RUST not JAVA: []   in JAVA not SERVER: []
in SERVER not JAVA: []  in RUST not SERVER: []  in SERVER not RUST: []
```

**47 commands = 27 old + 20 new, zero difference between the three ends.** There is **no drift at the command-name level**.

**But three paths need checking**:

| Command | Path | Status |
|---|---|---|
| `playlist_privacy` (the private half) | `playlist/update` | **❌ upstream 404 — see H-2** |
| `playlist_subscribe` | `playlist/subscribe` / `playlist/unsubscribe` | **⚠️ the reference implementation forces eapi + checkToken; Ripple only has weapi** (`server.js:1551-1562`). **And the command has zero front-end callers** (`grep -n "setPlaylistSubscribed" app/js/app.js` → no match) — the feature "looks present, the UI has no entry at all", the same shape as CHANGELOG ⑥. Recommend **removing it this release** (it has no front-end caller, so removing it costs no UI functionality) and implementing it properly with eapi when there is a UI for it |
| `playlist_catalogue` | `playlist/catalogue` | **⚠️ the reference implementation uses eapi**. The author's comment says "weapi works (measured 200, 9KB response body)" — but **"the path exists" does not mean "the weapi response body is a complete category tree"**. Add a **shape-level assertion** (assert `sub` is an array of length > 0) so that a failure errors out loudly instead of silently returning a list containing only "All" |

**Three more dead interfaces with zero front-end callers**: `toplist_detail` (`app.js:9938-9947`'s `#toplistMore` click does `go('search')` — **it jumps to the search page; there is no "all charts" list page at all**), `top_playlist`, and `playlist_subscribe`. **The CHANGELOG's claim that "'Charts → All' now uses a single request for the chart summaries" is not delivered in 1.6.0** — this is precisely the CHANGELOG ⑥ failure: "the pipe was fixed, but the user is looking at the tap".

---

## 8. Mutation Experiment Table (this round's most valuable output)

Test bench: a copy of the repository under `/tmp`; each experiment applies **exactly one** mutation and then runs `node --test tests/release-1.6.0.test.js`.

| # | Guard | Mutation applied | Red/Green | Reading |
|---|---|---|---|---|
| M1 | ⑪-④ dot `<i>` closure | template `}></i>` → `}</i>` (drop the `>`) | 🔴 RED | ✅ **A real guard** — reproduces the on-device 1.6.0 bug exactly, with no dependence on fonts or DOM |
| M2 | ⑩-① `.hero p` two-line height | delete `min-height:39.1px` | 🔴 RED | ✅ real guard |
| M3 | ⑩-② the dot strip is permanently present | re-add `dots.hidden = keys.length<=1` | 🔴 RED | ✅ real guard (CSS + HTML + JS checked together) |
| M4 | ⑪-③ `.grid` column definition | `layouts.css` → `repeat(2,1fr)` | 🔴 RED | ✅ real guard |
| M5 | ⑪-③ same | `responsive.css` → `repeat(var(--grid-cols),1fr)` | 🔴 RED | ✅ **both files are checked** — this fixes the 1.5.5 ② disease ("changing only one file still stayed green") |
| M6 | ② hero-stage clipping | `clip-path:inset(-8px 0 -48px 0)` → `overflow:hidden` | 🔴 RED | ✅ real guard, and it asserts **all four inset components** (left/right = 0, top/bottom < 0) |
| M7 | ③ VIP badge selector | `.acct .who > span` → `.acct .who span` | 🔴 RED | ✅ real guard (with a **counter-proof**: the un-anchored form is forbidden) |
| M8 | ⑧ real hot-search interface | delete `renderHotWords`'s `data-i18n-skip` | 🔴 RED | ✅ real guard |
| M9 | ⑤ hero card set | `heroCardKeys` ignores the settings (always three) | 🔴 RED | ✅ real guard |
| M10 | ③ owned criterion | hard-write `const owned = true` | 🔴 RED | ✅ real guard (**pins the assignment's origin**, not merely `btn.hidden = !owned`) |
| M11 | ⑥ + ①-b heroStep | use only `stage.clientWidth` | 🔴 RED ×2 | ✅ two guards fire together |
| M12 | ⑥ drag threshold | `Math.max(40, step*0.22)` → `40` | 🔴 RED | ✅ real guard |
| M13 | ⑦ + ④-2 capture delegation | `}, true);` → `}, false);` | 🔴 RED ×2 | ✅ real guard. **The criterion is anchored on the specific `document.addEventListener('click', …, true);` listener**, not on a search for `}, true);` — the comment notes that "searching only for `}, true);` still stayed green when changed to false", and that hole is measurably **closed** |
| M14 | ⑧ hot search | revert to the six hard-coded constants (reproducing the original 1.6.0 bug) | 🔴 RED | ✅ real guard, with a **counter-proof** (`$('#hotWords').innerHTML =` and `loadHotWords()` must not coexist) |
| M15 | ⑪-⑦ onlineCache | delete the `artistIds:` line | 🔴 RED | ✅ **The strongest one**: **behaviour-level** — `new Function` extracts the real `rememberOnline` / `artistLinkHTML` / `hasArtistIds`, feeds them real data, and asserts both the cached record and the rendered `<a>`. **It completely avoids the blind spot of "grepping the source cannot prove the field really was copied in"** |
| M16 | ⑪-⑤ `.hero h2` equal height | delete `min-height:calc(1.26em*2)` | 🔴 RED | ✅ real guard |
| M17 | ⑩-③ kicker line-height | `line-height:13px` → `normal` | 🔴 RED | ✅ real guard |
| M18 | ⑪-① chip strip's vertical padding | `padding:11px 18px` → `0 18px 4px` | 🔴 RED | ✅ real guard. **The criterion correctly handles the 1/2/3/4-value shorthand semantics** |
| M19 | ①-a hero gap | `gap:12px` → `gap:0` | 🔴 RED | ✅ real guard |
| M20 | the i18n meta-test | add an **unregistered** remote-container write | 🔴 RED | ✅ the meta-test itself works |
| M21 | ⑦ new-playlist button alignment | remove `.sec-head-ctr` from `layouts.css` | 🔴 RED | ✅ real guard (but it **only checks `layouts.css`**) |
| **M22** | ⑪-⑥ scan login | **re-add `<button id="qrClient">` to `app/index.html`** (not app.js) | 🟢 **GREEN** | ⚠️ **False green**: the criterion only greps `app.js` for `id="qrClient"` and **does not check `index.html`** → the button lives in the HTML while the JS has no trace of it, the criterion stays green, yet **the button would appear in the UI** |
| **M23** | **the i18n meta-test + i18n.test.js + the whole 1.6.0 suite** | **change `setMaybeRemoteText($('#arName'), …, true)` to `false`** | 🟢 **GREEN (everything)** | 🔴 **Severe false green — see H-3** |

**Reading summary**:
- **Real guards (red)**: 21 / 23
- **False greens**: M22 (the scan-login criterion only looks at app.js), M23 (a remote container losing its skip is invisible to the whole suite)

**Conclusion**: this release's guardrails are **markedly better than the repository's history**. ⑪-⑦ and ⑪-④ directly answer the disease recorded in CHANGELOG ⑱. The assertions **basically do not depend on fonts, browsers, the network, or timing** — none of the 37 cases can be tripped by the CI's headless chromium (no CJK fonts, no synthesized `backdrop-filter`).

**But both false greens point at the same shape**: **"the criterion only covers one way of reintroducing the bug"** (M22 checks app.js only; M23 checks only the variable-assignment form). This is exactly what the meta-guard proposed in §11-D-3 is about.

---

## 9. Fix Priority Recommendations

### P0 — Must fix before release (6 items)

| ID | One line | Estimated effort |
|---|---|---|
| **H-1** | add two lines to `findTrack` plus an `#arList` branch to the delegation; add a behaviour guard (after clicking a row, `Player.queue.length > 1`) | small |
| **H-2** | change all three ends' `playlist_privacy` to one path with two values; probe the upstream immediately afterwards | small |
| **H-3** | add a "remote containers must be pruned" assertion to the i18n meta-test; **fix H-7 in the same batch** (otherwise it goes red on the spot) | medium |
| **H-4** | add `startHeroAuto()` at the end of `renderHeroTrack()` | **one line** |
| **H-5** | change the cache short-circuit condition to "every enabled card has data" | small |
| **H-9** | add a `description` field in `netease.js`; have `app.js` read it | small |

### P1 — Within this iteration (7 items)

**H-6** (filter collected playlists out of reorder), **H-7** (`arSub` via `TT()` and still marked remote), **H-8** (`no-transition` → `dragging`),
**M-1** (build the "remove track" UI, or amend the CHANGELOG), **M-2** (put the three panels on the modal stack), **M-3** (call `renderHeroTrack()` in the cache branch), **M-4** (`managePrivacy` syncs `_plCache`).

### P2 — Next iteration (4 items)

**M-5** (drop the redundant request, fix the comment), **M-6** (merge the two comment `line()` templates), **M-7** (do not cache an empty artist result), **M-8** (localise the backend error messages).
**M-9** (standardise the three ends' length semantics on code points) is recommended **for P1** — it is a recurrence of 1.5.0's M-1, and the later you fix it the more data gets wrongly truncated.

### P3 — Drive-by fixes (10 low + 4 docs)

L-3 ~ L-10, D-1 (the CHANGELOG numbers), D-2 (`en.js` duplicate keys), D-3 (the flaky guard), D-4 (CHANGELOG ⑬'s wording).

### One meta-recommendation (better value than fixing bugs one by one)

**Stand up a hard rule at the same level as "never use visible copy as a criterion"**:

> **"One entry function per render target; one template function per entity; a new container must be registered in `findTrack`'s lookup chain."**

And pair it with meta-guards:
- compare the set of "container ids that render lists" against `findTrack`'s registration list — a new container that appears on the render side but not in `findTrack` goes red (H-1);
- scan the `innerHTML` write sites for `#plTracks` / `#arList` — each must have exactly one function as its source (M-6);
- scan the class names the JS uses — they must exist in CSS (H-8).

**The guard itself needs a maintained list, but list drift is exactly what it is meant to catch** — this is the same recommendation as 1.5.3 §10's root causes ② and ③.

---

## 10. Items Checked and Cleared (so the next round does not re-tread them)

**Front end / CSS (22 items)**:
1. `.acct .who > span` fixed the VIP badge's long tail — `layouts.css:258`, the selector is anchored to the direct child ✅
2. `.grid` uses `minmax(0,1fr)` — `layouts.css:204` + `responsive.css:214`, **both changed** ✅
3. the `.r-tx` separator uses `<i>` rather than `<span>` — `app.js:1178` (`<i class="r-ar-sep">`), which indeed avoids `base.css:641`'s `.row .r-tx span{display:block}` ✅
4. `[hidden]{display:none!important}` is the global backstop — `base.css:358`, so `el.hidden = true` works for the hero cards, `#arIntro`, etc. ✅
5. `.hero-track .hero{flex:0 0 100%}` + `gap:12px` — `layouts.css:488-513`; **`heroStep()` counts the gap into the displacement** (`app.js:1820-1827` reads `getComputedStyle(track).columnGap`) ✅ — the trap CHANGELOG ⑨ emphasises is avoided
6. `clip-path:inset(-8px 0 -48px 0)` + `overflow:visible` — `layouts.css:481-486`, negative inset values are legal ✅
7. `:has()` is **not used** — `grep -rn ":has(" app/css/` finds nothing, honouring the minSdk 24 constraint ✅
8. the artist / category pages are registered in `TITLES` — `app.js:7634` contains `artist` / `category` ✅
9. `.ar-card` does not reuse `.gcard` — `layouts.css:786` defines it separately (56px round avatar + horizontal layout), which indeed avoids a 1:1 square eating the first screen ✅
10. the vertical padding compensation for `#catChips` / `#catHotChips` — `layouts.css:585/596`, using the same numbers as `base.css:501`'s `.chiprow` ✅ CHANGELOG ⑮ fixed
11. `rememberOnline` now copies `albumId` / `artistIds` ✅ and copies `artistIds` with `.slice()`, so no shared reference ✅
12. `ensureTrackIds` **does not replace `t` wholesale** (it backfills only the two fields, preserving src/srcAt) ✅ `app.js:7357-7360`
13. `_npArtistSeq` prevents cross-talk ✅ `app.js:3849`
14. `#npArtist` is in `SKIP_SEL` ✅ `i18n.js:81` → the artist name is never mistranslated
15. `arCardHTML`'s `esc()` coverage ✅ every field goes through esc
16. `renderArIntro` uses `createTextNode` rather than `innerHTML` ✅ `app.js:8237-8243` — avoiding both XSS and the i18n meta-test
17. artist search goes through `type=100` ✅ `app.js:12801` (`Netease.searchArtists(kw, 6)`), with its own catch so it cannot take the whole page down ✅
18. `artHTML` uses `safeCover(coverOf(t))` ✅ `app.js:1117-1120`
19. `.hero p{min-height:39.1px}` ✅ (though it uses a **pixel literal** rather than `calc()`, so it will not scale with responsive font sizes — **low priority, not listed as a finding**)
20. the search-result artist card's sub-line uses `TT('{n} 张专辑')` and is **correct** — `app.js:1242-1243` (compare H-7)
21. `renderHotWords` attaching `data-i18n-skip` to hot-search words is **correct** (hot-search words are remote data) ✅
22. `app/sw.js`'s CACHE moved from `ripple-155` → `ripple-160` ✅ consistent with versionCode 160

**Interface layer / server (16 items)**:
23. CHANGELOG ⑥'s "the fallback words are not written to the cache" **is correctly implemented** ✅ `app.js:2557-2569`, `App._hotWords = list` only runs when `list.length` is non-empty
24. the hot-search UI **is actually wired up** ✅ `app.js:2447` calls `loadHotWords()` inside `renderSearchDefaults()`; `#hotWords` is no longer written directly
25. `hotsearchlist/get` agrees across the three ends ✅
26. `music-vip-membership/client/vip/info` agrees across the three ends and matches the reference implementation's `module/vip_info_v2.js` exactly ✅
27. the VIP parsing fields line up ✅ `app.js:365-383` reads `extra.vip.data.redVipLevel` / `redVipLevelIcon` / `associator.expireTime`
28. the paths of 17 new commands match the reference implementation item by item ✅ (`playlist_catalogue` / `playlist_hot_tags` / `playlist_category_list` / `top_playlist` / `toplist_detail` / `homepage_block` / `artist_*` / `simi_artist` / 7 write operations)
29. `search`'s `type=100` shape is right ✅ `app.js:600` reads `r.result.artists` / `r.result.artistCount`
30. `artist_albums` reads `hotAlbums` correctly ✅ `app.js:1259`; the reference implementation's `module/artist_album.js` responds with `hotAlbums`
31. `simi_artist`'s parameter name is right ✅ `server.js:1471` passes `artistid`, same as the reference implementation
32. `comment_like`'s `like` parameter keeps the three-end contract (strings only) ✅
33. write operations' `noDedupe` mechanism is correct ✅ `app.js:1275-1278` — the "tapping add twice sends only one request" disease is solved
34. the three fields `playlist`'s mapping adds — `creatorId` / `privacy` / `userId` — are right ✅ `app.js:734-736`; `playlistIsOwned` judges ownership by `pl.creatorId` (**not** misusing the nickname string `pl.creator`) ✅ **this implementation is correct**, and the comment explains why
35. `album_detail`'s added `songs` field is purely additive ✅ older call sites are unaffected
36. `_shortCount` does not call app.js's `fmtCount` ✅ avoiding a cross-module call
37. all 51 commands are present on server.js / Java / Rust (**the native reviewer independently recounted 47 `case`s, zero difference**)
38. **there is no drift at the command-name level** — the only path problems are listed in H-2 and §7

**Native layer (9 items)**:
39. **no missing `@JavascriptInterface`** ✅ only `HttpBridge.java` is registered as the JS bridge (`MainActivity.java:535`), and every public method in it carries the annotation
40. the threading model is correct ✅ a pool plus `runOnUiThread`
41. the Rust production code has **zero `unwrap` / `expect`** ✅
42. **all 8 version copies agree** ✅ `version-facts.js` + `check-manifest-consistency.js` fully green
43. scan login was **removed from all three segments** ✅ the front end has no `id="qrClient"` / `hasClient()` / `openNeteaseLogin`; `HttpBridge.java` has no `hasNeteaseClient` / `openNeteaseLogin`; a repo-wide `grep -rn "orpheus|clientLogin|queryIntentActivities"` finds **0 hits in the source** — **no dangling JS call**
44. `CrashLog.java` changed **only its version line** this round (+1/−1), **introducing no new log fields**; the cookie is held by `NeteaseClient.java:77` and never reaches CrashLog — **no new leakage risk**
45. the D-1…D-7 download chain **already has 32 Java automation guards** ✅ all green this round plus a whole-package compile — **the 1.5.3 report's "the entire download chain has zero guards" criticism was paid off in 1.5.4, so it is NOT a regression**
46. the paths of `playlist_create` / `playlist_delete` / `playlist_name_update` / `playlist_desc_update` / `playlist_tracks_op` / `playlist_order_update` match the reference implementation ✅

**Tests / docs (8 items)**:
47. the 1.6.0 tests **do run in `run.sh`** ✅ (`find tests -name '*.test.js'` picks them up automatically)
48. the 1.6.0 tests **depend on no font / Chrome / network / timing** ✅ 37 cases are static source assertions plus one `new Function` sandbox
49. the CI's two known traps (no CJK fonts, no synthesized `backdrop-filter`) **cannot reach** any of these 37 cases ✅
50. the ①/② "the old path must be gone" assertions **cannot be fooled by a comment** ✅ `stripComments()` plus assertions running on the comment-stripped source
51. the ⑧ hot-search assertion **cannot be fooled by "the pipe changed but the UI is still hard-coded"** ✅ it simultaneously requires `loadHotWords()` to exist, `$('#hotWords').innerHTML =` to be absent, the result to be rendered, the fallback words not to be cached, and the hot-search words to carry `data-i18n-skip`
52. `en.js` **covers every new `TT()` string in 1.6.0** ✅ 58/58, zero missing, zero typos
53. `en.js` **covers the 5 new `aria-label`s in 1.6.0** ✅
54. the Chinese and English CHANGELOG 1.6.0 summaries have **21 items each, in the same order, one to one** ✅; the English version carries the full technical notes ✅

---

## 11. Lead's Verification and Evidence Notes

### 11.1 Experiments the Lead ran personally

| # | Experiment | Command / method | Result |
|---|---|---|---|
| 1 | **H-3 false green** | copied the repo to `/tmp/f1`, changed `setMaybeRemoteText($('#arName'), …, true)` to `false`, ran three suites | **tests 75 / pass 75 / fail 0** — all green, confirming the false green |
| 2 | **H-9 field-name mismatch** | jsdom, stubbed the upstream, fed a playlist carrying `description`, called `Netease.playlist(123)` | `pl.description === undefined`, `pl.desc === "这是一段很长的已有描述"` — confirmed |
| 3 | **H-7 i18n** | jsdom, replicating `app.js:8125-8128` exactly (`setMaybeRemoteText(..., true)`) | `arSub = "12 张专辑 · 30 首歌"`, `data-i18n-skip = ""`; the search card gives `"12 albums · 30 songs"` — confirmed |
| 4 | **H-4 the autoplay never starts** | jsdom + the **unmodified `app.js`**, stubbing `Netease.homepageBlocks` | three visible cards in the DOM, dot count = 3, `transform = translateX(0px)`, and **7s timer scheduling count = 0** — confirmed |
| 5 | **H-2 upstream 404** | replicated `server.js`'s weapi encryption and posted to `music.163.com` | `playlist/update` → **code 404**; `playlist/update/privacy` → 301 (exists); `privacy=999` → 400 "错误的歌单隐私类型" — confirmed |
| 6 | **H-8 the CSS class does not exist** | `grep -rn "no-transition" app/css/` | **0 hits** (CSS only has `.hero-track.dragging`) — confirmed |
| 7 | **D-2 duplicate keys** | parsed `en.js` with a regex and counted | 980 keys total / 966 unique → **13 duplicate groups**, with `"需要登录网易云账号"` carrying two different values — confirmed |
| 8 | **M-8 backend Chinese messages** | `git diff HEAD -- server.js \| grep "^+" \| grep -oP "'[^']*[\x{4e00}-\x{9fff}][^']*'"` | **12 Chinese strings**, of which 11 are absent from `en.js` — confirmed |
| 9 | **baseline comparison (excluding a 1.6.0 regression)** | `git worktree add /tmp/ripple_head HEAD`, ran the same suite there | the 1.5.5 accordion-radius case is **equally red**, with the same root cause → **flake, not a regression** |
| 10 | **full-suite baseline** | `RIPPLE_JSDOM=<jsdom> bash tests/run.sh` | **tests=653 skipped=0**, 1 red (see D-3); `scripts/test-count.js` independently recomputes 653 |
| 11 | **the three-end command table** | script extracting every `case` from `HEAD` vs the working tree | Java / Rust / Server each hold 47, **zero difference** |
| 12 | **the Java layer, actually run** | `bash tests/java/run-java-tests.sh` | **java tests 32 / pass 32 / fail 0**, whole-package compile passes (55 classes) |
| 13 | **version consistency** | `node scripts/version-facts.js` / `check-manifest-consistency.js` | all 8 copies agree; the checker passes fully ✓ |

### 11.2 Source-level reasoning (not executed — flagged as such)

- **The desktop Rust side was neither compiled nor unit-tested** — this machine's `cargo 1.75` cannot resolve `zeroize 1.9.2` (needs edition2024). **Not introduced by 1.6.0** (it fails identically on HEAD, and `Cargo.lock` only changed its version line). CI's Windows/macOS job is authoritative.
- **Android instrumentation / real device** — none available. H-2's **real-device user-visible behaviour** was not observed directly (the equivalent upstream probe was used as evidence — comparable in strength but not identical to a real device).
- **`org.json`'s `optString` boundary semantics** — the `org.json` inside `android.jar` is a stub (`throw new RuntimeException("Stub!")`) and cannot run; "Java's `optString` returns `"true"` for a boolean" is reasoning from the AOSP `JSONObject` source semantics, not measured (it does not affect the conclusion: Rust really does lose the boolean).
- **End-to-end web (server.js) round trips** — server.js was not started for a `/ncm/` round trip (it needs a token plus a browser).
- **The real response field names for `playlist/hottags` and `v1/artist/songs`** — the reference implementation gives paths but no field documentation.
- **The eapi behaviour of `playlist_catalogue` / `playlist_subscribe`** — the reference implementation marks them as eapi, but whether Ripple's weapi channel actually receives a complete response was not measured.

### 11.3 What could not be finished

- **The 1.5.0 report's items were not re-checked item by item** — this round focused on 1.5.2 / 1.5.3's AND/DES series and the 1.5.4 / 1.5.5 claims.
- **`.github/workflows/` was not inspected** — so DES-05 / DES-14 from the 1.3.0 report being marked NOT FIXED **does not mean they are broken**.
- **The uniqueness of `android/sync-version.sh`'s three version sed anchors was not checked** (raised in 1.3.5's M-5).
- **CHANGELOG 1.6.0's ~300-line technical-notes section was not compared sentence by sentence with the English version** — only that the summaries are 21-to-21 in the same order and that the English version does carry the full technical-notes section.

---

## Appendix A · Single Sources and the Guardrail Inventory for This Release

**The single source of the version number**: `version.json` (`versionCode: 160` / `versionName: "1.6.0"`). The build scripts synchronise it to 8 copies, guarded by both `scripts/version-facts.js` and `scripts/check-manifest-consistency.js`. This round measured **all 8 consistent**.

**1.6.0's 37 new guards** (`tests/release-1.6.0.test.js`), by the file's own sections:
- first section ①–⑬ (new features and on-device fixes, 16 cases)
- second section ⑭ (14 cases)
- third section ⑪ (six on-device defects, 7 cases)

**Mutation experiment conclusion**: of 23 experiments, **21 are real guards** and 2 are false greens (M22 — the scan-login criterion only looks at app.js; M23 — a remote container losing its skip is invisible to the whole suite). Both false greens point at the same shape — **"the criterion only covers one way of reintroducing the bug"**.

---

*Produced by the Lead together with four independent-context reviewers, cross-referencing a separately produced 1.6.0 review (whose items were re-verified here; items confirmed by all three parties are marked accordingly). All reproduction scripts live in `/tmp`; the repository was not modified by this review.*
