# Ripple Code Review Report · 1.4.4

- **Reviewed**: repository root, git branch `main`, HEAD `075b4b6`, version 1.4.4 (versionCode 144, clean working tree).
- **Review date**: 2026-12-05.
- **Focus** (as requested by the user): **① code logic / errors ② things that affect user experience ③ whether last version's issues were fixed ④ other problems**; every item gives **reproducible steps + exact location and line numbers + fix suggestions**, and any suggestion with side effects says so explicitly.
- **Baselines**: `docs/code_review_record/zh/代码审查_1.4.1.md` (15 items), `_1.4.0.md` (30 items), `_1.4.0-2.md` (24 items); the CHANGELOG claims for 1.4.2 / 1.4.3 / 1.4.4; `git diff 64277f8..HEAD` (everything since the 1.4.1 release).
- **Scope**:
  - Frontend `app/`: `app.js` (10626 lines), `netease.js`, `i18n.js`, `store.js`, `player.js`, `recognize.js`, `lang/en.js`, `sw.js`, `index.html`, 4 CSS files
  - Desktop `desktop/`: Rust `src/*.rs` (main.rs 2030 / netease.rs 1482 / audio_capture.rs 814), `bridge.js` (793 lines), `capabilities/*.json`, `tauri.conf.json`, `build-frontend.sh`, `run-before-build.sh`
  - Android / build: `android/.../*.java` (17 files), `build.gradle`, `build-apk.sh`, `sync-version.sh`; `scripts/*.js` (including the 674-line `strip-comments.js` added in 1.4.3), `server.js`, `server-security.js`, `.github/workflows/*.yml`, `version.json`
  - Tests and docs: `tests/*.test.js` (18 files), `tests/run.sh`, README / CHANGELOG / SECURITY / docs/*
- **Method**:
  1. **Lead self-review** (cross-module leads + adjudication): 8 version copies, artifact freshness, item-by-item recheck of all 15 items from the 1.4.1 report, mutation testing of the 1.4.3 stripper guardrails, measured coverage of 1.4.4's `bg-idle`, recomputation of every number in the CHANGELOG;
  2. **4 independent-context reviewers in parallel** (frontend / desktop / Android+build+CI / server+tests+docs), each constrained to "read the 1.4.1 report first to avoid duplicates; every item must give file:line + repro steps + mechanism + suggestion + side effects". Together they reported 40 raw items;
  3. **Lead re-verified every item against source and reproduced the key ones locally**: all cited line numbers checked with `grep -n` / `sed -n 'Np'`; key conclusions actually run on this machine — **real headless Chrome for B-1** (single-variable method), **jsdom for H-3 / H-4 / F-5 / F-8**, **extracted function bodies for H-2 / F-6 / F-7**, **mutation testing for M-5 / M-1 / H-5 / L-9 and the stripper blind spot**, **two servers head-to-head for M-1 / M-2**, **headless Chrome for the `bg-idle` coverage gap**.
- **Local environment limits**: no Android SDK → Java layer is source-level analysis; `cargo` 1.75.0 is older than the edition2024 some dependency requires → **the Rust layer cannot be compiled**, source-level analysis only; no Windows / macOS hardware.
- **The repository was not modified by this review**: all mutation/repro experiments ran on `/tmp` copies, jsdom was installed under `/tmp`, `git status` was empty before and after; the report only writes to `.dsh/` and `docs/code_review_record/`.

---

## 0. Executive Summary

**The functional change in 1.4.4 is the most restrained and most honest release this repository has had in several versions**: it adds a single `html.bg-idle` class, and the CHANGELOG devotes a whole section to two judgements **refuted by its own measurements and reverted** — the methodology is worth more than the change. All 15 items from the 1.4.1 report were **genuinely fixed, none recurred** — the first time that has happened in several consecutive versions.

**But this round uncovered a blocker that five versions of reviews had missed: online features are completely broken in browser / PWA mode.** The `Referrer-Policy: no-referrer` at `server.js:1363` **collides head-on** with the token-issuance gate at `:524`: a same-origin `<script src="/ripple-token.js">` uses `mode: no-cors` (the browser sends no Origin), and the Referer is wiped by `no-referrer`, so `sameOriginRef` is always false → 403 → `window.RIPPLE_TOKEN` is permanently undefined → every `/ncm/*` returns 401. **Real headless Chrome confirms it, and changing that one response header fixes it immediately.** The hole has survived since 1.3.9 because not one of the 394 tests ever loaded the token script in a real browser (B-1).

**The second finding is the fourth recurrence of the i18n problem that 1.4.2 declared "fixed", and this time it cuts both ways**: `SKIP_SEL` both **under-prunes** (7 remote-data containers missing from the list → the song title 「深」 becomes "Dark") and **over-prunes** (`#plTracks` / `#searchBody` / `#cmtBody` are pruned wholesale → the English entries 1.4.2 just added are **unreachable at runtime**, so the search page is entirely Chinese in the English UI). Confirmed on both paths with jsdom (H-3 / H-4).

| Severity | Count | Where |
|---|---|---|
| blocker | 1 | browser/PWA online features completely broken (B-1) |
| high | 5 | undefined function calls / i18n failing both ways / stripper guardrails that are fake defences / no real-browser test |
| medium | 12 | unguarded token validation / `bg-idle` coverage gap / malformed JSON / three-platform divergence / docs vs. implementation |
| low | 10 | dead code / dead CSS / no-op rules / number conventions / doc drift |
| **Total** | **28 items** (after dedup) | frontend 10 · server 7 · build/CI/tests 8 · cross-module 3 |

> **Most damaging to users**: in browser / PWA mode (listed as one of four platforms on the README front page) **every online feature is unusable** — search, playlists, daily recommendations, comments and song identification all return 401, while the UI says "tokens are bound to the source IP and expire; refresh the page to get a new one" — **refreshing a hundred times will not help**. Android and desktop use native channels and are unaffected, which is exactly why the hole survived five versions.
>
> **Most ironic**: the 1.4.3 CHANGELOG contains a whole section titled "a self-check and the implementation under test using two different sets of criteria is worse than no self-check at all", while `strip-comments.js`'s **three guardrails are all same-sourced with the implementation under test** — mutation testing that makes comments survive as regex literals (233 block comments + 118 line comments left in the output) leaves all three guardrails **green, CLI exit 0** (H-5). The CSS guardrail's reference `ref` **is `stripped` itself** in the default mode, and the HTML guardrail's `inner()` pushes `m[1]` (the tag name) instead of `m[2]` (the content). Two of the three "defences" are structurally incapable of going red.
>
> **Verdict on last version's fixes**: all 15 items from the 1.4.1 report were **genuinely fixed** (Section 5 lists evidence item by item). However, the `strip-comments.js` guardrails introduced in 1.4.3 and the `bg-idle` coverage list introduced in 1.4.4 each brought their own gaps — **the fix itself became the next round's problem source**, the Nth time this repository has shown that shape.

---

## 1. Blocker (1 item)

### B-1 [blocker] `Referrer-Policy: no-referrer` collides with the token-issuance gate; browser / PWA online features completely broken (survived 5 versions since 1.3.9)

**Exact locations** (all verified with `grep -n`)

| File | Line | Role |
|---|---|---|
| `server.js` | `:1363` | `'Referrer-Policy': 'no-referrer'` — emitted by `serveStatic()` for **all** static assets, including `index.html` |
| `server.js` | `:524` | `function browserSignalOk(req)` — the token-issuance gate, forwards to `sec.browserSignalOk()` |
| `server-security.js` | `:157-159` | `sameOriginRef = hostMatches(req, h.origin, ...) \|\| hostMatches(req, h.referer, ...)`; `if (!sameOriginRef) return false;` |
| `server.js` | `:1580-1584` | `if (!tokenEndpointAllowed(req)) { res.writeHead(403); ... }` |
| `app/index.html` | `:955` | `<script src="/ripple-token.js" onerror="void 0"></script>` — a same-origin subresource load |
| `app/js/netease.js` | `:149-150` | `const tk = g.RIPPLE_TOKEN; if (tk) headers['X-Ripple-Token'] = tk;` |
| `tests/server-http.test.js` | `:441-471` | the only token e2e: **a Node `http.request` with a hand-written `Referer` header** (Node does not implement referrer policy) |
| `tests/server-http.test.js` | `:497-513` | H-11 only asserts the response header **exists**, never checks whether its value breaks later requests |

**Reproduction** (lead ran real headless Chrome locally, not curl)

1. Copy the repo to `/tmp/s1rv`, start the unmodified server with `node server.js 18111`.
2. Confirm `index.html` really carries the header:
   ```
   $ curl -s -D- -o /dev/null http://127.0.0.1:18111/index.html | grep -i referrer
   Referrer-Policy: no-referrer
   ```
3. Open a page **served by that server** in real Chrome, containing only a same-origin `<script src="/ripple-token.js">` (mirroring `index.html:955`):
   ```
   $ google-chrome --headless --no-sandbox --disable-gpu --virtual-time-budget=6000 \
       --dump-dom "http://127.0.0.1:18111/probe.html"
   id="OUT">SCRIPT_ERROR (403/404)
   ```
4. Instrument to record the headers Chrome **actually sent** (`appendFileSync` inside the `/ripple-token.js` branch):
   ```json
   {"origin":null,"referer":null,"sfs":"same-origin","sfm":"no-cors","sfd":"script","host":"127.0.0.1:18112"}
   ```
   → both `origin` and `referer` are **null**, so `sameOriginRef` is always false.
5. End-to-end confirmation that online features are dead (page sends `X-Ripple-Token` exactly as `netease.js:149-150` does):
   ```
   RIPPLE_TOKEN=undefined | hot_search HTTP 401
   body: {"code":401,"msg":"missing or expired X-Ripple-Token",
          "hint":"令牌按来源 IP 绑定且有有效期，刷新页面即可重新签发"}
   ```
6. **Single-variable method**: change `no-referrer` to `strict-origin-when-cross-origin` at `server.js:1363` in the `/tmp` copy (nothing else touched) and rerun the same page:
   ```
   RIPPLE_TOKEN=string | hot_search HTTP 200
   ```

**Mechanism**

`index.html` is served by `serveStatic()`, and its response headers include `Referrer-Policy: no-referrer`. Once the browser receives that policy, **every subsequent request initiated by that document omits the Referer**. `/ripple-token.js` is a same-origin `<script src>` subresource load:

- such requests have `Sec-Fetch-Mode: no-cors`, and **the browser does not attach an Origin header** (Origin is only sent for CORS requests / POSTs and similar);
- the Referer is wiped by `no-referrer`;
- so both branches of `sameOriginRef` at `server-security.js:157-159` fail → `browserSignalOk()` returns false → 403 at `server.js:1580`.

`git log -S"Referrer-Policy" -- server.js` shows a single commit, `025d8ab` (1.3.9), and `browserSignalOk` already existed then (`git show 025d8ab:server.js | grep -c browserSignalOk` = 5) — **the two pieces of logic have coexisted and conflicted since 1.3.9**; nobody ever verified with a real browser.

**Why the tests miss it**: `tests/server-http.test.js:441-471` uses Node's `http.request` with a hand-written `Referer: 'http://localhost:PORT/'` — Node does not implement referrer policy, the header is supplied by the test itself, so it is always "present". And the H-11 case at `:497-513` only asserts that the `Referrer-Policy` response header **exists**, never checking its value. Both are individually correct; neither combines them.

**Fix**

```js
// server.js:1363
// was: 'Referrer-Policy': 'no-referrer',
'Referrer-Policy': 'strict-origin-when-cross-origin',
```

`strict-origin-when-cross-origin` means: same-origin requests carry the full Referer (which token issuance needs), cross-origin requests carry only the origin (**H-11's intent — "this site's URL need not leak its query string to external links" — is fully preserved**), and HTTPS→HTTP downgrades send nothing. Relative to `no-referrer` it only relaxes the same-origin tier, where there is no leak concern in the first place.

Companion guardrail (**more important than the fix itself**, see H-1): add a real-browser e2e test.

**Side effects**:
- The meta-test regexes at `tests/server-http.test.js:508` and `:744` hard-code `no-referrer` and will go red — **that is expected**; update them to the new value.
- Browser behaviour change: same-origin requests now carry a Referer. Nothing in the repo depends on "Referer is always empty" (`server-security.js` only uses it for the same-origin check), so the risk is low.
- If the site ever links from an HTTPS page to HTTP resources, the Referer is still stripped (`strict-origin-when-cross-origin`'s downgrade protection), so no extra handling is needed.

---

## 2. High (5 items)

### H-1 [high] There is no "real browser loads the token" test at all — zero ability to detect B-1

- **Location**: `tests/server-http.test.js:441-471` (hand-written headers on a Node request), `:497-513` (only checks the header exists); repo-wide `grep -rln "ripple-token" tests/` hits only this one file.
- **Repro**: change `Referrer-Policy` at `server.js:1363` to any value (including `no-referrer`, the value that has been live for two years) and `bash tests/run.sh` → 394/394 green.
- **Mechanism**: every assertion on the token path is built on the premise that "the test constructs the request headers itself", while B-1's failure happens precisely at the layer where **the browser decides which headers to send** — the test's abstraction sits one level above the bug and can never see it.
- **Fix**: add a headless-Chrome e2e (CI already has chromium, installed for the karaoke/cover cases in `build.yml`):

  ```js
  test('B-1-e2e a real browser must be able to obtain a token (Referrer-Policy must not wipe the Referer)', async () => {
    const { chromium } = require('playwright');   // or puppeteer-core + system chromium
    const browser = await chromium.launch({ args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + port + '/');
    const got = await page.evaluate(() => typeof window.RIPPLE_TOKEN);
    assert.strictEqual(got, 'string', 'a real browser cannot get a token — check whether Referrer-Policy and browserSignalOk collide');
    await browser.close();
  });
  ```

  A cheaper variant: `google-chrome --headless --dump-dom` against a probe page that prints `RESULT:GOT_TOKEN` (exactly how the lead reproduced it this round), with no playwright dependency.
- **Side effects**: without Chrome the skip count goes from 2 to 3, so `tests/run.sh:141`'s default and `.github/workflows/build.yml:134`'s `RIPPLE_MAX_SKIP=2` must become 3. **Be careful not to loosen the 8 jsdom skips at the same time** (that is exactly the lesson from 1.4.1's M-4).

---

### H-2 [high] `renderNPOpt` / `closeModal` / `closeUpdateSheet` do not exist anywhere in the repo; calling them throws ReferenceError and aborts the rest of the logic

**Exact locations**

| File | Line | Role |
|---|---|---|
| `app/js/app.js` | `:7685` | `renderNPOpt();` — inside `onSettingChange`'s karaoke branch (`:7682-7699`), **thrown before `syncLyric(true)` (`:7686`) and `syncSbOverlay()` (`:7698`)** |
| `app/js/app.js` | `:9954` | `closeUpdateSheet && closeUpdateSheet();` — update-download failure branch |
| `app/js/app.js` | `:10137` | `closeModal && closeModal();` — desktop "go install" click |
| `app/js/app.js` | `:3716` | `function renderOptSheet()` — the real name after the 1.3.3 rename |
| `app/js/app.js` | `:9796` | `function modalTop()` — the real modal close entry point is `modalTop().close(v)` |
| `app/index.html` | `:529/534/555` | `data-set="karaokeLyric"` / `karaokeDone` / `karaokeColorVal` — the UI that triggers those three branches |

**Reproduction** (lead ran it locally, extracting the `:7683-7701` branch body verbatim)

```
$ node /tmp/f1repro/repro.js
renderNPOpt definition count = 0 (does not exist anywhere)

THREW        : ReferenceError: renderNPOpt is not defined
REACHED      : {"applyKaraokeSwitches":1,"syncKaraokeColorRow":1}
did syncLyric run?     false   ← lyrics stuck half-tinted
did syncSbOverlay run? false   ← status-bar overlay not cleaned up
```

**User sequence**: toggle "karaoke tint" / "mark sung lines" in Settings, or tap "tint colour" → `onSettingChange('karaokeLyric', ...)` → `applyKaraokeSwitches()` and `syncKaraokeColorRow()` run → `renderNPOpt()` throws ReferenceError → **`syncLyric(true)` and `syncSbOverlay()` never execute** → the lyric line stays half-tinted (text is `transparent` + gradient background, so it looks truncated) and the status-bar overlay freezes mid-tint until the next line change or track change overwrites it.

`git log -S renderNPOpt` shows this is a call site missed when 1.3.3 renamed `renderNPOpt` to `renderOptSheet`; 1.4.2's fix for 1.4.1's M-1 did not sweep it either. The other two names, `closeModal` / `closeUpdateSheet`, never existed (`:9954` and `:10137` are written as `xxx && xxx()`, and the left-hand side is an undeclared identifier → **also throws ReferenceError**, it does not "safely skip").

**Fix**

```js
// app.js:7685
-      renderNPOpt();          // 播放器面板里的同款开关也要跟着变
+      renderOptSheet();       // renamed in 1.3.3 (see :3716), this call site was missed

// app.js:9954 — update download failed: close the update dialog (use the proper modal-stack entry)
-        closeUpdateSheet && closeUpdateSheet();
+        const mt = modalTop();
+        if (mt) mt.close(null);

// app.js:10137 — desktop "go install": same
-        closeModal && closeModal();
+        const mt = modalTop();
+        if (mt) mt.close(null);
```

Companion guardrail: an **undeclared-identifier scan** test (the lead found these three with a scope-aware acorn scan this round), or at minimum an assertion that every `xxx(...)` call form in `app.js` has a `function xxx` / `const xxx =` declaration in the same file.

**Side effects**:
- `renderOptSheet()` re-renders the player panel's option sheet. If the user has that sheet open at the moment, its state refreshes — which is exactly what the `:7685` comment wants ("the matching switches in the player panel must follow"), not a regression.
- `modalTop().close(null)` resolves the modal's Promise. `:9954` is in the failure branch of `window.__rippleUpdateDownloaded` and `:10137` is after the desktop "go install" click — both mean "this layer should close now", and resolving with `null` matches the callers' expectation (`:9954` is immediately followed by `return`, so it is safe; confirm `updateSheetToInstall` has no later step depending on that Promise).

---

### H-3 [high] Remote data translated by i18n, 4th recurrence: 7 containers missing from `SKIP_SEL` (1.3.8 B-1 → 1.4.0 B-2 → 1.4.1 H-2 → this round)

**Exact locations**

| File | Line | Role |
|---|---|---|
| `app/js/i18n.js` | `:78-91` | the `SKIP_SEL` list — **does not contain** `#heroSub` / `#acctName` / `#acctSub` / `#railWho` / `#plTitle` / `#plSub` / `#libCount` |
| `app/js/app.js` | `:1334` | `$('#heroSub').textContent = hero && hero.title ...` — daily-recommendation title (remote) |
| `app/js/app.js` | `:1810` / `:1813` | `$('#acctName').innerHTML` / `$('#acctSub').textContent` — account nickname (remote) |
| `app/js/app.js` | `:5752` | `const who = $('#railWho');` — sidebar user (remote) |
| `app/js/app.js` | `:5858` / `:5859` | `$('#plTitle').textContent = data.title;` / `$('#plSub').textContent = [data.creator, data.sub, data.desc]...` — playlist title and sub-line (remote) |
| `app/js/app.js` | `:1662` | `$('#libCount').textContent = g` — library count (concatenated, contains the UI word 「全部」) |

**Reproduction** (lead ran jsdom locally with the real `i18n.js` and the real `lang/en.js`, `setLang('en')`)

```
$ node /tmp/f2repro/repro.js
lang = en

container     app.js line  wrote           read back          verdict
#heroSub     1334        深              Dark             TRANSLATED
#acctName    1810        下载             Downloads        TRANSLATED
#acctSub     1813        无损             Lossless         TRANSLATED
#railWho     5752        全部             All              TRANSLATED
#plTitle     5858        深              Dark             TRANSLATED
#plSub       5859        全部 · 3 首       All · 3 songs    TRANSLATED
#libCount    1662        全部 · 3 首       All · 3 songs    TRANSLATED

control #npTitle (inside SKIP_SEL): wrote 「深」 → read back 「深」 ✓ correctly skipped

containers mistranslated = 7 / 7
```

**Mechanism**

i18n's `MutationObserver` watches the whole `document.body`; `walk()` and the characterData branch both use `inSkip()` to decide whether a node lives inside a "remote data container". 1.4.2 added `data-i18n-skip` + `setMaybeRemoteText()` (`app.js:5397`) to the detail panel's four fields, **but did not generalise it to the other containers** — and `SKIP_SEL` is a **hand-maintained selector list**, so every new remote-data container is one more chance to forget. The 1.4.1 report's H-2 already asserted that "hand-maintaining SKIP_SEL is not sustainable as a pattern"; 1.4.2 fixed that one container without changing the pattern.

`T()`'s whole-string exact match (`i18n.js:262-280`) hits short song titles very easily: `en.js` has about 129 entries of 1–3 characters (「深」→「Dark」, 「下载」→「Downloads」, 「无损」→「Lossless」, 「全部」→「All」). So this is not "an unlucky word collision" — **any short song title is guaranteed to be translated**.

**Fix** (pick one; the first is recommended)

Option A (root cause: change the pattern from "hand-written list" to "declare at write time") — generalise `setMaybeRemoteText()` into the common entry point:

```js
// app.js:1334
-    $('#heroSub').textContent = hero && hero.title
+    setMaybeRemoteText($('#heroSub'), hero && hero.title, true);
// app.js:5858-5859
-    $('#plTitle').textContent = data.title;
-    $('#plSub').textContent = [data.creator, data.sub, data.desc].filter(Boolean).join(' · ');
+    setMaybeRemoteText($('#plTitle'), data.title, true);
+    setMaybeRemoteText($('#plSub'), [data.creator, data.sub, data.desc].filter(Boolean).join(' · '), true);
// the other 4 sites likewise
```

Option B (symptom: extend the list) — add the 7 ids to `SKIP_SEL` at `i18n.js:78-91`. **Not recommended**: the 1.4.1 report already ruled this pattern unsustainable; adding 7 ids only pushes the next recurrence one version out.

Companion guardrail: a **meta-test** — scan every `\$('#xxx').textContent =` / `.innerHTML =` write in `app.js`; if the right-hand side is not a literal (i.e. it is a variable/expression), require the target id to be in `SKIP_SEL` or the write to go through `setMaybeRemoteText()`. That test goes red the moment a new container appears.

**Side effects**:
- `#libCount` (`:1662`) writes `g` (a concatenated string containing the UI word 「全部 · 3 首」); skipping it means the **whole string** stops being translated, while `en.js` has an entry for 「全部」. This needs the same treatment as 1.4.2's `setMaybeRemoteText(el, text, isRemote)`: split the UI word from the number and only skip the remote part. Taking the shortcut and skipping the whole string turns that cell into 「全部 · 3 首」 (Chinese) in the English UI — a regression.
- `#acctName` (`:1810`) uses `innerHTML` (not `textContent`), and `setMaybeRemoteText` currently only handles text nodes — confirm first whether it writes plain text or markup.

---

### H-4 [high] `SKIP_SEL` over-prunes: the app's own UI strings inside `#plTracks` / `#searchBody` / `#cmtBody` always fall back to Chinese in the English UI (1.4.2's "filled in the missing entries" has no runtime effect)

**Exact locations**

| File | Line | Role |
|---|---|---|
| `app/js/i18n.js` | `:87-89` | `'#plTracks', '#npQueue'` / `'#cmtBody'` / `'#searchBody'` — three containers pruned wholesale |
| `app/js/app.js` | `:5811` | `$('#plTracks').innerHTML = '<div class="plrow"><div class="tx"><b>正在读取曲目…</b></div></div>';` |
| `app/js/app.js` | `:5877` | `\|\| '<div class="empty"><b>空歌单</b></div>';` |
| `app/js/app.js` | `:7944` | `: \`<div class="empty"><b>没有找到</b><p>换个关键词试试</p></div>\`;` |
| `app/js/app.js` | `:7974` | `<b>${ok ? '搜索你想听的歌' : '在线搜索不可用'}</b>` |
| `app/js/app.js` | `:5031` | `<b>评论读取失败</b><p>${esc(e.message)}</p>` |
| `app/js/app.js` | `:5083` | `'<div class="empty" style="padding:26px 0"><b>还没有评论</b></div>'` |
| `app/js/lang/en.js` | `:447/464/465/513/567/568/900` | the English entries for all of these **already exist** (added in 1.4.2) |

**Reproduction** (lead ran jsdom locally, replicating the real `innerHTML` statements, one isolated container per case)

```
$ node /tmp/f3repro/repro3.js
lang = en

container     app.js  UI string           en.js entry  DOM actually             verdict
plTracks    5811    正在读取曲目…        yes         正在读取曲目…              STUCK (still Chinese in English UI)
plTracks    5877    空歌单              yes         空歌单                    STUCK
searchBody  7944    没有找到             yes         没有找到换个关键词试试        STUCK
searchBody  7974    搜索你想听的歌        yes         搜索你想听的歌              STUCK
cmtBody     5031    评论读取失败         yes         评论读取失败x               STUCK
cmtBody     5083    还没有评论          yes         还没有评论                  STUCK

control (written outside the prune list): "No comments yet"

UI strings still Chinese in the English UI = 6 / 6
```

**Mechanism**

This is the **mirror image** of H-3: the same `SKIP_SEL` both misses remote containers (H-3) and prunes wholesale three containers that hold the app's own UI strings (H-4). 1.4.2's CHANGELOG says "all missing English entries filled in"; the lead checked `I18n.dict('en')` — **not one of the 13 keys is missing**. The problem is not the dictionary, it is the prune list in `i18n.js`: the translation engine never reaches the nodes inside those three containers, so the entries sit there unused.

**What the user sees**: open the search page in the English UI → the whole first screen is Chinese (「搜索你想听的歌」/「在线搜索不可用」); no results → Chinese; open a playlist → 「正在读取曲目…」/「空歌单」 are Chinese; open the comments panel → 「还没有评论」/「评论读取失败」 are Chinese.

In the same file, `:5850` / `:7919` / `:7948` / `:7960` wrap the source in `esc(TT(...))`, which bypasses the observer, so those are English — meaning **the fix is to wrap those 6 bare literals in `TT()` as well**.

**Fix**

```js
// app.js:5811
-    $('#plTracks').innerHTML = '<div class="plrow"><div class="tx"><b>正在读取曲目…</b></div></div>';
+    $('#plTracks').innerHTML = `<div class="plrow"><div class="tx"><b>${esc(TT('正在读取曲目…'))}</b></div></div>`;
// app.js:5877
-      || '<div class="empty"><b>空歌单</b></div>';
+      || `<div class="empty"><b>${esc(TT('空歌单'))}</b></div>`;
// app.js:7944
-          : `<div class="empty"><b>没有找到</b><p>换个关键词试试</p></div>`;
+          : `<div class="empty"><b>${esc(TT('没有找到'))}</b><p>${esc(TT('换个关键词试试'))}</p></div>`;
// app.js:7974
-      <b>${ok ? '搜索你想听的歌' : '在线搜索不可用'}</b>
+      <b>${esc(TT(ok ? '搜索你想听的歌' : '在线搜索不可用'))}</b>
// app.js:5031
-        <b>评论读取失败</b><p>${esc(e.message)}</p></div>`;
+        <b>${esc(TT('评论读取失败'))}</b><p>${esc(e.message)}</p></div>`;
// app.js:5083
-      : '<div class="empty" style="padding:26px 0"><b>还没有评论</b></div>';
+      : `<div class="empty" style="padding:26px 0"><b>${esc(TT('还没有评论'))}</b></div>`;
```

**Why fix the write sites rather than `SKIP_SEL`**: `#searchBody` / `#cmtBody` / `#plTracks` must stay on the prune list — search result rows, comment bodies and playlist tracks are all remote data. Removing them would immediately bring back H-3-style "song title becomes Dark" (search results first of all). So the correct direction is to **translate UI strings explicitly with `TT()` inside pruned containers** — which is a legitimate path already provided by `i18n.js` and already in use at `:5850` and friends.

**Side effects**:
- `TT()` must return the original text when `lang === 'zh'` (confirm `i18n.js`'s `T()` behaviour for `zh` — if it looks up the dictionary for zh too and returns `undefined` for missing keys, the Chinese UI would be printed as `undefined`). **Measure the zh state before landing this.**
- The `<p>${esc(e.message)}</p>` at `:5031` is an upstream error string and must not be wrapped in `TT()` (error messages should not be translated, consistent with the 1.4.0 M-2 fix).

---

### H-5 [high] The 1.4.3 stripper's CSS and HTML guardrails are fake defences that are **structurally incapable of going red** (mutation-tested)

**Exact locations**

| File | Line | Role |
|---|---|---|
| `scripts/strip-comments.js` | `:586` | `const ref = stripCss(text);` — the CSS guardrail's reference: **same function, same input, same mode** as `stripped` |
| `scripts/strip-comments.js` | `:587-589` | `if (cnt(stripped) !== cnt(ref)) throw ...` — the criterion |
| `scripts/strip-comments.js` | `:618` | `while ((m = re.exec(x))) out.push(m[1]);` — `m[1]` is the **tag name** (`script`/`style`), not `m[2]` (the content) |
| `scripts/strip-comments.js` | `:621-630` | the comment claims "confirm each `<script>`/`<style>`'s inner content is byte-for-byte unchanged", but it only compares tag names |
| `scripts/strip-comments.js` | `:94` | `const isCommentStart = c === '/' && (nx === '/' \|\| nx === '*');` — the comment-vs-regex ordering |

**Reproduction** (lead ran three mutation groups locally)

**Mutation 1 — CSS guardrail** (make `stripCss` swallow a closing brace):

```
$ node /tmp/strip-mutA1.js /tmp/a1b /tmp/a1b_outmut
[strip] 1 file, 38 → 26 bytes (-12, 31.6%), blank mode collapse
exit=0                                    ← guardrail stayed green
$ cat /tmp/a1b_outmut/css/a.css
a{color:red  b{color:blue}                ← 2 { against 1 }, the CSS is broken
```

**Mutation 2 — HTML guardrail** (make `stripHtml` empty the inline `<script>` bodies):

```
$ node /tmp/strip-mutA2b.js /tmp/a2in /tmp/a2out
[strip] 1 file, 61540 → 44774 bytes (-16766, 27.2%), blank mode collapse
exit=0                                    ← guardrail stayed green
```

**Mutation 3 — the three JS guardrails** (make comments survive as regex literals):

```
$ node /tmp/strip-mut1.js /tmp/striptest_app /tmp/striptest_mut1
[strip] 21 files, 1481222 → 975588 bytes (-505634, 34.1%), blank mode collapse
exit=0                                    ← all three guardrails green
$ grep -c '^\s*/\*' /tmp/striptest_mut1/js/app.js   → 233    (clean version: 0)
$ grep -c '^\s*//'  /tmp/striptest_mut1/js/app.js   → 118    (clean version: 0)
$ node --check /tmp/striptest_mut1/js/app.js        → PARSE OK
```

**Mechanism**

All three guardrails' criteria are **same-sourced** with the implementation under test:

- **CSS**: `:586`'s `ref = stripCss(text)` and `stripped = stripCss(text, blankMode)` are **the same value** in the default `collapse` mode (the lead measured `stripped === ref` as `true`). The criterion `cnt(stripped) !== cnt(ref)` is permanently false. Even in a different mode the brace counts match — measured: `keep-lines` and `collapse` give equal `cnt`. **This guardrail cannot go red in any mode.**
- **HTML**: `:618` pushes `m[1]`. In the regex `/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi`, `m[1]` is the tag name and `m[2]` is the content. `:621-630` compares `a[k] !== b2[k]` over the tag-name sequence, so **not a single content byte is compared**. The comment's "confirm each inline script's content is byte-for-byte unchanged" is false.
- **JS**: `sameLiterals(literalsOf(text), literalsOf(stripped))` uses a `literalsOf` whose implementation is `tokenize()` (`:502`), and `tokenize()` is exactly the function being mutated. Mutation 3 makes `tokenize` treat comments as regex tokens, so **both sides treat the comments as literals**, with identical count and content → the criterion is permanently true. Parseability also passes (comments-as-regex still yields valid JS), and idempotency passes too (the second pass leaves them alone again).

CHANGELOG 1.4.3's section ⑤ says: "a self-check and the implementation under test using two different sets of criteria is worse than no self-check at all — it goes red in the wrong place and then gets ignored as noise." What we have here is the other failure mode of **using the same criteria twice**: the self-check is always green.

**Why the unit tests missed it**: under mutation 3, `node --test tests/strip-comments.test.js` does go red on 4 cases (`块注释被删除` / `行注释被删除` / `除号后跟注释` / `正则后跟行注释`), **but the end-to-end case at `tests/strip-comments.test.js:128` is green** — its criterion is `after < before * 0.75`; the real repo drops 37.7% and the mutant drops 34.1%, so both clear the 25% threshold. This blind spot is only masked in a real repo where comments are not the majority; on a minimal fixture (113 → 113 bytes, -0%) the e2e criterion would go red.

**Fix**

```js
// ① CSS guardrail: make the reference an independent criterion ("original with comments removed")
// scripts/strip-comments.js:586
-      const ref = stripCss(text);   // 同一函数，但用花括号数做独立核对
+      /* The reference must not be same-sourced with the implementation: use an independent
+       * scan that deletes /* … *\/ block comments character-wise, instead of calling
+       * stripCss again (that is comparing the function with itself — criterion always true). */
+      const ref = text.replace(/\/\*[\s\S]*?\*\//g, '');
+      /* Add a criterion that depends on no stripping function at all: braces must balance. */
+      const open = (stripped.match(/\{/g) || []).length;
+      const close = (stripped.match(/\}/g) || []).length;
+      if (open !== close) {
+        throw new Error('[strip] ' + s + ' unbalanced braces after stripping: '
+          + open + ' { against ' + close + ' }');
+      }

// ② HTML guardrail: inner() must push m[2]
// scripts/strip-comments.js:618
-        while ((m = re.exec(x))) out.push(m[1]);
+        while ((m = re.exec(x))) out.push(m[2]);   // m[1] is the tag name, m[2] is the content

// ③ JS guardrail: add a criterion that does not go through tokenize()
// after sameLiterals at scripts/strip-comments.js:552
+      /* When comments survive as regex literals, tokenize() treats them as literals on
+       * both sides and sameLiterals is permanently true. So there must be a criterion
+       * that does not go through tokenize() at all: */
+      if (/^[ \t]*\/\*/m.test(stripped)) {
+        throw new Error('[strip] ' + s + ' line-leading /* still present after stripping — comments not fully removed');
+      }
+      if (/^[ \t]*\/\//m.test(stripped)) {
+        throw new Error('[strip] ' + s + ' line-leading // still present after stripping — comments not fully removed');
+      }
```

Companion guardrail: one **meta-test** per criterion (using the existing `runMutatedStrip()` helper at `tests/strip-comments.test.js:164`), asserting the error message contains the corresponding keyword. **Note that the 3 existing meta-tests only cover the JS guardrails; not one covers CSS or HTML** (lead mutation test: changing the CSS `/*`-residue check to `if (false && ...)` → `tests 21 pass 21 fail 0`).

**Side effects**:
- ③'s "line-leading `/*` / `//`" criterion will false-positive on **multi-line comment text inside template strings** (e.g. an `innerHTML = \`...<!-- ... -->\`` containing a line-leading `//` in a CSS/JS fragment). It must be restricted to positions that are not inside a string/template token — the cheapest approach is to check only when `tokenize()` confirms the position is not a string/template, or to blank out template strings first and then scan (1.4.2 hit the same pitfall when extending the i18n extraction, see CHANGELOG 1.4.2 ③).
- After ②, the guardrail goes from permanently green to genuinely red — **if `stripHtml`'s `<script>` protection really does alter content for some input, the stripper itself has a bug** and the build will fail on the spot. That is a good outcome, but run `node scripts/strip-comments.js app /tmp/stripout` first to confirm the current implementation is clean (the lead did this round: `21 files, 1481222 → 922198 bytes, exit 0`).
- After ①, the 8 braces inside `base.css`'s comments are excluded from `ref` (because `ref` is the original with comments removed), so there is no false positive.

---

## 3. Medium (12 items)

### M-1 [medium] The real token validation at `server.js:344` has zero regression protection: making it always-true leaves all 50 tests green (mutation-tested)

- **Location**: `server.js:344-352` (`function tokenValid(got, ip)`, the live implementation), `:1468` (the only call site); `server-security.js:208-215` (**a same-named second implementation that `server.js` never calls**, see L-8); `tests/server-http.test.js:134-215` (the S-13-e2e token case).
- **Repro** (lead ran two servers head-to-head):
  ```
  # baseline 18111: same IP + WRONG token
  $ curl -X POST -H 'Origin: http://127.0.0.1:18111' -H 'Sec-Fetch-Site: same-origin' \
         -H 'X-Ripple-Token: WRONGTOKEN123456' --data '{}' http://127.0.0.1:18111/ncm/toplist
  401  {"code":401,"msg":"missing or expired X-Ripple-Token"

  # mutant 18115 (:1468 changed to `if (false)`): same request
  200  {"code":200,"list":[{"subscribers":[],...
  ```
  The mutation demonstrably changes behaviour. Yet `server-security.test.js` 31/31 and `server-http.test.js` 19/19 are **all green**.
- **Mechanism**: the case at `tests/server-http.test.js:134` is titled "issuance works, **valid on same IP**, **401 on different IP**, **401 with no token**" — it covers "correct token", "different IP" and "no token", but **never "same IP + wrong token"**. Meanwhile the pure-function tests at `:216` exercise the same-named function in `server-security.js` that is **never called** (dead code, see L-8).
- **Fix**: ① add an e2e case "same IP + wrong token must be 401"; ② when fixing L-8, change `server.js:344` to reuse `sec.tokenValid` (**do ① first**, otherwise deleting the dead code removes the only indirect coverage).
- **Side effects**: ② requires either changing `server.js`'s token table from `Map<ip,[{t,exp}]>` to the `[{t,ip,exp}]` shape `sec.tokenValid` expects, or changing `sec.tokenValid`'s signature to match `server.js`. Either way `server-security.test.js`'s 31 cases must be updated. **Recommend doing only ① and recording ② as tech debt.**

### M-2 [medium] `server.js:1528` silently turns non-object JSON into `{}`; the error codes for `null` / arrays / malformed JSON contradict each other

- **Location**: `server.js:1528` (`try { params = body ? JSON.parse(body) : {}; } catch (e) {}`), `:933` (`async function ncmCall(cmd, p = {})` — a default parameter does not apply to `null`), `:1541-1555` (error classification).
- **Repro** (lead ran it locally, using M-1's mutant server to bypass the token):
  ```
  search       null→502  {"code":502,"msg":"Cannot read properties of null (reading 'keywords')"}
  song_detail  null→502  {"code":502,"msg":"Cannot read properties of null (reading 'ids')"}
  lyric        null→502  {"code":502,"msg":"Cannot read properties of null (reading 'id')"}
  comments     null→502  {"code":502,"msg":"Cannot read properties of null (reading 'id')"}
  toplist      null→200  {"code":200,"list":[...}
  logout       null→200  {"code":200}
  ```
- **Mechanism**: `:1528`'s `catch (e) {}` swallows the `JSON.parse` exception so `params` stays `{}`; but `JSON.parse('null')` **does not throw** — it returns `null`, so `ncmCall(cmd, null)` receives `null` (`:933`'s default parameter only applies to `undefined`), and `p.keywords` in the command body throws a TypeError. `:1541-1555`'s classification labels it 502 (upstream failure) and returns the raw V8 message to the client.
- **Fix**:
  ```js
  // server.js:1528
  -      try { params = body ? JSON.parse(body) : {}; } catch (e) {}
  +      let params = {};
  +      if (body) {
  +        try { params = JSON.parse(body); } catch (e) {
  +          return json(res, 400, { code: 400, msg: '请求体不是合法 JSON' }, req);
  +        }
  +        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
  +          return json(res, 400, { code: 400, msg: '请求体必须是 JSON 对象' }, req);
  +        }
  +      }
  ```
- **Side effects**: `logout`'s behaviour changes (garbage bodies now return 400 instead of logging out anyway) — **that is a correction, but it is a behaviour change and belongs in the CHANGELOG**. Already checked: `app/js/netease.js:157` sends `params || {}`, so the normal frontend is unaffected.

### M-3 [medium] 1.4.4's `duration` / `sessionId` validation diverges across the three platforms: Java and Rust pinned it, `server.js` still uses the loose criteria

- **Location**: `server.js:1156` (`const dur = clampInt(p.duration, 1, 15, 6);`), `:1163` (`if (!/^[0-9a-fA-F-]{8,64}$/.test(sid))`); contrast `android/.../NeteaseClient.java:306-313` (`if (dur != SAMPLE_SECONDS) throw`) and `desktop/src-tauri/src/netease.rs:971-978` (`if dur != 6 { return Err(...) }`), both with comments saying "pinned to exactly 6, review N-9".
- **Repro**:
  ```
  $ node -e "console.log(/^[0-9a-fA-F-]{8,64}\$/.test('--------'))"
  true                                    ← a string of pure hyphens passes
  ```
  The Java comment records this exact repro command (`NeteaseClient.java:320-323`) and so does the Rust one (`netease.rs:988-991`). **Both ends were fixed; `server.js` was not.**
- **Mechanism**: the 1.4.0-2 report's N-9 recommendation was "pin it to the front-end's measured 6". Java and Rust did; `server.js` kept the loose criteria from 1.4.0-2. The exposure is limited (`rawdata` is capped at 64KB → 49152 B decoded = 3.1 s of 8000 Hz s16, so a forged `duration` cannot beat the local size cap), but **the three platforms went from "uniformly loose" to "two strict, one loose"**, which is harder for the checker to catch (the checker's three-platform id guard only covers `album_detail` / `artist_detail` / `comment_add`, not `audio_match`).
- **Fix**: change `duration` to `if (dur !== 6) throw badRequest(...)`; add an "at least one hex digit" criterion for `sessionId` (already checked: `netease.js:935-938`'s `_fallbackSessionId()` output contains hex, so old WebViews are unaffected). Also add a fourth group to the three-platform guard in `tests/release-1.4.1.test.js:277-345`.
- **Side effects**: if some old frontend really sends `duration !== 6`, it changes from 200 to 400. Already checked: `recognize.js:55`'s `SAMPLE_SECONDS = 6` is the single source of truth and both `:351` and `:594` pass it, so the current frontend is unaffected.

### M-4 [medium] `html.bg-idle` misses 3 `backdrop-filter` rules, 2 of them on always-present DOM (measured)

- **Location**: `app/css/responsive.css:852-866` (13 selectors); the misses:
  - `app/css/base.css:2305` `html:not(.perf-low) .tb-btn` — the **4 round buttons in the top bar** (`index.html:248/257/258/259`), carrying the `url(#lg-warp-sm)` SVG refraction filter
  - `app/css/layouts.css:203-214` `.rail` — the tablet/desktop sidebar (`responsive.css:108`'s `min-width:700px` tier)
  - `app/css/components.css:37-39` `.modal-wrap` — the dialog scrim, `blur(6px)`
  - (`app/css/base.css:1280` `.np-sheet.peek` is already covered by `html.bg-idle .np-sheet{...!important}` via specificity + `!important`, so it is **actually safe**)
- **Repro** (lead, headless Chrome with the real four CSS files at 1400×900):
  ```
  off       .glass         before=blur(2px) saturate(1.8) brightness(1.03) url  after=none
  STILL-ON  .tb-btn        before=blur(1.1px) saturate(1.8) url("#lg-warp-sm")  after=unchanged
  off       .np-top .cir   before=blur(1.1px) ... url("#lg-warp-sm")           after=none
  STILL-ON  .rail          before=blur(2px) saturate(1.8)                       after=unchanged
  STILL-ON  .modal-wrap    before=blur(6px)                                     after=unchanged
  off       .np-sheet.peek before=blur(2px) ...                                 after=none
  ```
- **Mechanism**: bg-idle's backdrop-filter list is a **hand-written selector list**. The rule at `base.css:2305` puts `.tb-btn` / `.np-top .cir` / `.c-card .c-k` in one rule and bg-idle copied only the latter two — the classic "copied the list, missed one entry".
- **CHANGELOG claim check**: `CHANGELOG.md:21` says "36 backdrop filters" are all suspended. Measured: 36 active declarations, bg-idle covers 31 selector parts / 13 selectors. **The claim does not match the implementation.**
- **Fix**: add `.tb-btn, .rail, .modal-wrap`; or use `html.bg-idle *` (with `!important`) once and for all.
- **Side effects**: `html.bg-idle *` would also disable any filter added in future — invisible in the background, no visual impact; but `*` selector matching is not free on a very large DOM. The safer route is **add the three + add a meta-test** (scan every selector with `backdrop-filter` in the CSS and assert its classes are on the bg-idle list). That test prevents the next missed entry.

### M-5 [medium] `tests/bg-idle.test.js:126-133` only checks comment text; deleting the real startup toggle still leaves 17/17 green (mutation-tested)

- **Location**: `tests/bg-idle.test.js:131` (criterion `/visibilitychange 只在\*\*变化\*\*时触发/.test(APP_JS)`); the code being guarded is at `app/js/app.js:248`.
- **Repro**: delete only the startup `classList.toggle('bg-idle', document.hidden)` (keep the one in the `:270` callback, `grep -c` confirms 1 remains) → `node --test tests/bg-idle.test.js` → **17 pass / 0 fail**.
- **Mechanism**: the criterion inspects **a sentence in a comment**, not code. The meta-test at `:242-246` in the same file uses the correct `replace` + `notEqual` form, but it only covers the same regex (the **existence** of `toggle('bg-idle', document.hidden)`) — with one deleted and one remaining, the meta-test passes too.
- **Fix**: change the criterion to "there must really be a toggle in the source between `startTicker();` and `addEventListener('visibilitychange'`":
  ```js
  const a = APP_JS.indexOf('startTicker();');
  const b = APP_JS.indexOf("addEventListener('visibilitychange'");
  assert.ok(a > 0 && b > a, 'anchor drifted');
  assert.ok(/classList\.toggle\('bg-idle',\s*document\.hidden\)/.test(APP_JS.slice(a, b)),
    'the startup alignment was deleted — sessions that load while hidden never enter bg-idle');
  ```
  and add the matching meta-test.
- **Side effects**: the anchor `startTicker();` may appear more than once in `app.js` (near `:224`, at the `startTicker` definition), so `indexOf` may not land on the intended position. Run `grep -n "startTicker()"` first to confirm uniqueness, or use "the last `startTicker();` before `visibilitychange`".

### M-6 [medium] Gradle's `syncWebAssets` is a bare `Copy` that bypasses the 1.4.3 stripper, so the two build paths produce different artifacts

- **Location**: `android/app/build.gradle:68-74` (`tasks.register('syncWebAssets', Copy) { from "${rootDir}/../app" into ".../assets/www" }`), `:95-97` (`preBuild` depends on it); contrast `android/build-apk.sh:66-89` (`rm -rf` + `node "$STRIP_JS" ...`).
- **Repro**: the lead measured the assets size difference between the two paths: `app/` raw 1,665,272 B vs stripped 1,106,248 B, **a difference of 559,024 B** (about 260 KB / ~40% after deflate inside the APK).
- **Mechanism**: `build-apk.sh` (the official entry point, used by CI, see `build.yml:348`) goes through the stripper; the Gradle path (README:238-240 explicitly says it is "not the official build entry, only for IDE completion") does a bare `Copy`. 1.4.3 added three guardrails to `strip-comments.js`, but **only one build path is protected**.
- **Fix**: change `syncWebAssets` from `Copy` to an `Exec` that calls `node scripts/strip-comments.js` (the same command as `build-apk.sh:89`), or at least add a comment in `build.gradle` saying "this path does not strip comments, so its output is 40% larger than the official entry point".
- **Side effects**: Gradle-path users (IDE completion / local debugging) lose the "assembleDebug is immediately up to date" convenience (node must be on PATH). If changed to `Exec`, the `mustRunAfter 'syncVersion'` ordering constraint must be kept. **This is lower priority** (the official entry point does not use Gradle), but the checker's [I] section is titled "artifact equivalence" while only guarding `noCompress`, which is a misnomer (see L-10).

### M-7 [medium] `comment_add` has zero validation of `id` and `content` on the Java side, while the other two platforms have it

- **Location**: `android/app/src/main/java/com/ripple/app/NeteaseClient.java:630-641` (`case "comment_add"`: `o.put("threadId", "R_SO_4_" + p.optString("id")); o.put("content", p.optString("content"));` — no validation at all); contrast `server.js:1089-1098` (`/^\d+$/` + non-empty + ≤140 chars) and `desktop/src-tauri/src/netease.rs:876-888` (the same three checks).
- **Mechanism**: `id` is interpolated into the **JSON body**'s `threadId` field (not a URL path), so this is not path traversal; `post()` at `NeteaseClient.java:166` also has a generic `assertSafePath` backstop. The real gap is that **`content` has no 140-character cap** — Android can send an over-long comment while the other two platforms reject it.
- **Fix**: add the three checks on the Java side, matching the other two:
  ```java
  String cid = p.optString("id", "");
  if (cid.isEmpty() || !cid.matches("^\\d+$")) throw new Exception(L10n.t("comment_add: id 必须是数字", "comment_add: id must be numeric"));
  String txt = p.optString("content", "").trim();
  if (txt.isEmpty()) throw new Exception(L10n.t("comment_add: 内容不能为空", "comment_add: content must not be empty"));
  if (txt.length() > 140) throw new Exception(L10n.t("comment_add: 最多 140 字", "comment_add: at most 140 characters"));
  ```
- **Side effects**: `txt.length()` in Java counts UTF-16 code units while Rust uses `chars().count()` (Unicode scalar values) — for surrogate pairs such as emoji the two counts differ by 1–2. **Use `txt.codePointCount(0, txt.length())` on the Java side**, otherwise the same 140-character comment is judged differently on the two platforms.
- **Note**: the "three-platform id validation guard" recommended by 1.4.1's M-6 was implemented in 1.4.2 only for `album_detail` / `artist_detail`; `comment_add` was never in scope.

### M-8 [medium] The only evidence document is gitignored, while four tracked files cite it

- **Location**: `.gitignore:33` (`docs/内部文档/`, an ignore rule added in 1.4.4 itself); citing files `CHANGELOG.md:31`, `app/js/app.js:258`, `tests/bg-idle.test.js:6`, `docs/en/CHANGELOG_en.md:24`.
- **Repro**: `git ls-files docs/内部文档/` → empty; `git check-ignore -v docs/内部文档/项目内存占用测试.md` → `.gitignore:33`.
- **Mechanism**: the **only primary evidence** for every 1.4.4 conclusion (vivo V2425A / Pss 227–249 MB / Graphics 19384 vs 19272 / afp 434 vs 729 KB) is not in the repository. Anyone following the comments gets a 404, while `bg-idle.test.js:6`'s header describes it as "the trigger was `docs/内部文档/项目内存占用测试.md` (a vivo measurement report)" — readers will assume it is a retrievable document.
- **Fix**: commit a **desensitised** version of that report (following the `docs/code_review_record/` practice of replacing developer-machine absolute paths and device identifiers), or copy the key numbers into the CHANGELOG details.
- **Side effects**: committing it exposes the test device model and memory distribution (vivo V2425A in the on-device report). If that is undesirable, at least write next to the `.gitignore` line that "1.4.4's bg-idle conclusions rest on this document, kept locally", and add the key numbers to the CHANGELOG details.

### M-9 [medium] The commit title's "measured background CPU -89%" has zero provenance in the CHANGELOG; the summary sentence splices two different conventions

- **Location**: commit `075b4b6` title and body ("real-device renderer CPU 25 s 1255 ticks → 137 ticks (-89%)"); `CHANGELOG.md:20` (summary: "measured compositor frames in the background dropped from 298 to 62 (about -70%)"), `:73` (detail table 298/304/366 vs 62/98/130); `docs/en/CHANGELOG_en.md:12` (same sentence in English).
- **Repro** (lead recomputation):
  ```
  298 → 62  = -79.2%
  304 → 98  = -67.8%
  366 → 130 = -64.5%
  3-run mean = -70.5%
  ```
  "298 frames down to 62" is **-79.2%**, while "about -70%" is the **three-run mean**. Two different conventions in one sentence.
  `-89%`: `1255 → 137 ticks` = -89.1% (arithmetically consistent), but `grep -c "CPU\|ticks" CHANGELOG.md` = 1 (and that one hit is an unrelated old entry) — **the strongest real-device evidence never made it into the CHANGELOG**, only into the commit message.
- **Fix**: reword the summary to "measured compositor frames in the background dropped by about 70% on average across three runs (298/304/366 → 62/98/130)"; add the CPU-ticks figures to the 1.4.4 details (they are more convincing than compositor frames). Update the English version too.
- **Side effects**: documentation only, zero runtime impact.

### M-10 [medium] CHANGELOG 1.4.4 claims "3 premise assertions", there are only 2; the English "3 more" is actually 6

- **Location**: `CHANGELOG.md:146-147` ("3 of them are **premise assertions**: no `.so` in the APK, `PlaybackService` does no decoding, the player is three `<audio>` elements"); `docs/en/CHANGELOG_en.md:15` ("3 more exist specifically to pin down judgements").
- **Repro**: `grep -c "^test('前提" tests/bg-idle.test.js` = **2** (`:57` PlaybackService, `:66` three Audio elements in player.js). `grep -rn "\.so\b" tests/*.test.js` **zero hits** — no case checks that the APK contains 0 `.so` files. Measured breakdown: premise 2 / refutation 6 / regression guard 1 / bg-idle 5 / meta-test 3 = 17 ✓ (the total is right). The English "3 more" is actually 6 refutation assertions.
- **Mechanism**: the comment at `tests/bg-idle.test.js:48-56` calls itself "the only basis for refuting the report's option 1" and says "these three", but only two `test(` calls exist. The "no `.so` in the APK" item was written into the CHANGELOG and the comment but never implemented.
- **Fix**: add a `.so` assertion. The APK may not exist in CI, so make it conditional:
  ```js
  test('premise: no .so in the APK (if the APK exists)', () => {
    const apk = path.join(ROOT, 'android/build-manual/Ripple-1.4.4-debug.apk');
    if (!fs.existsSync(apk)) return;   // skip when CI produces no package; not counted by the skip gate
    const out = require('node:child_process').execFileSync('python3', ['-c',
      'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);print(sum(1 for n in z.namelist() if n.endswith(".so")))', apk],
      { encoding: 'utf8' });
    assert.equal(Number(out.trim()), 0, '.so files appeared in the APK — playback may have moved to native code, so the bg-idle premise needs re-evaluation');
  });
  ```
  Or more robustly: assert that `android/app/build.gradle` contains no `ndk` / `externalNativeBuild` / `jniLibs` (pure text check, no APK needed).
- **Side effects**: shelling out to `python3` adds a Python dependency to the test suite (the repo already uses python3 for the injection at `build-frontend.sh:64`, so that is acceptable). A `build.gradle` text check cannot detect `.so` files pulled in by a third-party aar — **do both**: the text check in CI, the APK check manually before release.

### M-11 [medium] The maintainer handbook (both languages) is missing 3 test files, has 2 wrong counts, and claims to be 1.4.1

- **Location**: `docs/维护者手册.md:3` / `docs/en/MAINTAINER_HANDBOOK.md:3` (both say "corresponds to version 1.4.1 / versionCode 141", actual 1.4.4 / 144); `:456-472` / `:479-493` (15-row tables each).
- **Repro**: `comm` difference → the tables are missing `bg-idle.test.js` (17 cases), `release-1.4.2.test.js` (27) and `strip-comments.test.js` (21), 65 cases in total, 16.5% of 394; `recognize.test.js` is listed as 28 but is actually 30; the English handbook says i18n "29 cases" at `:369` while the same file says 30 at `:482` (**self-contradictory**); `:178`/`:184` say `recognize.js` is 643 lines, actually 658; `:786` says "327 + 38 cases", actually 394 + 38.
- **Mechanism**: 1.4.2 added machine guardrails for the CHANGELOG's test numbers (`tests/release-1.4.2.test.js:705/754`), but **the handbook is a separate document with no guardrail at all**, so it drifted for three versions unchanged.
- **Fix**: add the three rows and correct the four numbers; add a test asserting "the handbook table covers every file under `tests/` with matching counts".
- **Side effects**: the handbook table is hand-maintained, so after adding the check every new test file requires a handbook update — the same trade-off 1.4.2 accepted for the CHANGELOG (in exchange for numbers no longer drifting silently). If that maintenance cost is unacceptable, the alternative is to generate that table by script.

### M-12 [medium] `tests/run.sh:115` prints the log path to the user, but the `trap ... EXIT` at `:69` then deletes it

- **Location**: `tests/run.sh:69` (`trap 'rm -f "$log"' EXIT`), `:110-117` (`echo "   日志：$log" >&2` then `exit 1`).
- **Repro** (lead ran a minimal repro):
  ```
  $ bash /tmp/s5test/t.sh
  ❌ 解析不到测试总数
     日志：/tmp/ripple-tests.LVdV2E.log
  $ ls -la /tmp/ripple-tests.*.log
  ls: cannot access '/tmp/ripple-tests.*.log': No such file or directory
  ```
- **Mechanism**: `exit 1` fires `trap ... EXIT`, which runs `rm -f "$log"`. "Cannot parse the total" is the **hardest scenario to debug** (node's output format changed), and the advertised log path is 100% invalid.
- **Fix**: keep a copy before exiting in the failure branch:
  ```bash
  if [ -z "$total" ]; then
    keep="${TMPDIR:-/tmp}/ripple-tests-last.log"
    cp "$log" "$keep" 2>/dev/null || keep="$log"
    echo "   日志：$keep" >&2
    exit 1
  fi
  ```
- **Side effects**: leaves one fixed-name file in `/tmp` (overwritten, not accumulated, so it cannot fill the disk).

---

## 4. Low (10 items)

### L-1 [low] Two rules inside bg-idle are no-ops (measured)

- **Location**: `app/css/responsive.css:838` (`html.bg-idle .grain` sets `animation-play-state:paused`), `:846` (`html.bg-idle .ambient{filter:none}`).
- **Repro** (headless Chrome):
  ```
  .grain animation-name   = none      ← .grain (base.css:399) has no animation at all
  .ambient filter (base)   = none      ← .ambient (base.css:360) never had a filter set by any rule
  ```
- **Mechanism**: `.ambient`'s 76px blur was removed back in 1.x (`base.css:355-359`'s comment records "one full-screen resample per frame, so use a wider gradient transition radius instead"). `.grain` only has `mix-blend-mode`, no animation.
- **Fix**: delete both rules (or merge the `.grain` one into `:845`'s `display:none`).
- **Side effects**: zero risk. But leaving them makes the next reader believe "grain's animation is paused".

### L-2 [low] The "solid-colour fallback" the comment claims was never implemented (measured)

- **Location**: `app/css/responsive.css:847-851` comment: "use a solid `background` as a fallback rather than `opacity:0` — if the class has not been removed at the moment the user returns to the foreground, they at least see a complete UI instead of transparency."
- **Repro** (headless Chrome, dark theme):
  ```
  BEFORE background-image = linear-gradient(150deg, rgba(255,255,255,0.15), ...)
  AFTER  background-image = linear-gradient(150deg, rgba(255,255,255,0.15), ...)   ← identical
  BEFORE background-color = rgba(0, 0, 0, 0)
  AFTER  background-color = rgba(0, 0, 0, 0)                                        ← identical
  ```
- **Mechanism**: the bg-idle rule only writes `-webkit-backdrop-filter:none` / `backdrop-filter:none`; it never writes `background`.
- **Fix**: either add `html.bg-idle .glass,...{background:var(--bg)}`, or correct the comment to say "no fallback; there is a 0.42 s transition (`--dur`) on return".
- **Side effects**: adding a solid fallback means that on return the glass jumps from solid colour back to the translucent gradient (`.glass`'s `transition` only covers `backdrop-filter`, not `background`) — possibly a colour flash. **Recommend only fixing the comment** and treating the fallback as an optional optimisation.

### L-3 [low] CI's JS syntax-check glob misses `app/vendor/*.js`

- **Location**: `.github/workflows/build.yml:50-51` (`for f in app/js/*.js app/js/lang/*.js app/sw.js server.js server-security.js desktop/bridge.js scripts/*.js tests/*.js; do`); the comment at `:40-49` lists M-7's lesson about missing `app/js/lang/*.js` but **does not mention vendor**.
- **Repro**: both vendor files (`afp.js` 70 KB + `afp-wasm.js` 310 KB) are loaded by `<script src>` at `index.html:970-971` and precached in `sw.js:20`'s SHELL, yet neither is in the glob.
- **Mechanism**: same shape as M-7 missing `app/js/lang/*.js` — `*` does not cross directories, and nobody updates the line when a new directory appears.
- **Fix**: change the glob to `find app -name '*.js' -not -path '*/node_modules/*'` (the comment already suggests "or switch to find"), or at least add `app/vendor/*.js`.
- **Side effects**: `find` sweeps in any future directory, but may also pick up files that should not be checked (e.g. `.min.js`); add `-not -name '*.min.js'`.

### L-4 [low] `tests/bg-idle.test.js:23` mislabels the "728 KB graded experiment" as "lazy decode", contradicting the 729 KB elsewhere in the same file

- **Location**: `tests/bg-idle.test.js:23` ("lazy decode is 728 KB. **Lazy decode occupies 294 KB more than immediate decode**") vs `:180`/`:186`/`:193` (729 / 295).
- **Repro**: the CHANGELOG is internally consistent — `CHANGELOG.md:118` is the lazy-decode variant at **729 KB**, `:122` is the graded experiment "only the 308 KB base64 literal, **no decoding at all**" at **728 KB**. The arithmetic confirms it: `728-434=294`, `729-434=295`. So `:23` is a **single-line typo** mixing two different experiments.
- **Fix**: change `:23` to "lazy decode is 729 KB. **Lazy decode occupies 295 KB more than immediate decode** (a separate graded experiment that only places the literal without decoding measures 728 KB, see CHANGELOG 1.4.4 ④)".
- **Side effects**: comment only.

### L-5 [low] 1.4.3's size reduction uses two different conventions

- **Location**: commit `6cff511` ("APK 889KB → 646KB (-27.3%)") vs `CHANGELOG.md:157` ("APK 0.86 → 0.62 MB (-28.2%)").
- **Repro**: `889→646` = -27.3% ✓; `0.86→0.62` = **-27.9%**, but 28.2% is written. Root cause: 889 KB = 0.868 MB and 646 KB = 0.631 MB; rounding to 0.86/0.62 and then computing the reduction inflates it. The actual APK `android/build-manual/Ripple-1.4.4-debug.apk` = 645,913 B = 0.616 MB ✓ (consistent with README:11/26/35 and the English README).
- **Fix**: use bytes or KB consistently, and compute the reduction in exactly one place.
- **Side effects**: documentation only.

### L-6 [low] `.gcard .pl` is dead CSS, yet both the bg-idle and perf-low degradation lists maintain it

- **Location**: `app/css/layouts.css:143-148` (`.gcard .pl{...backdrop-filter:blur(8px)...}`) + `:149` (`.gcard.on .pl{opacity:1;transform:none}`); `app/css/base.css:1916` / `:1971`; `app/css/responsive.css:674` (perf-low) / `:862` (bg-idle).
- **Repro**: both templates in `app/js/app.js:961-967` (`gridHTML`) and `:996-1002` (`plGridHTML`) emit only `artHTML` + `<b>` + `<span>` — **no element with `class="pl"` anywhere**; `index.html`'s `class="pl-head"` / `pl-art` / `pl-tx` are not `.pl`.
- **Fix**: delete `.gcard .pl` and `.gcard.on .pl`, and remove them from the bg-idle / perf-low lists.
- **Side effects**: if the "card corner play button" is ever restored, the rules must come back — leave a one-line comment at the deletion site pointing at `gridHTML`/`plGridHTML`, saying "there used to be a `.pl` button; removed in 1.4.4 after confirming it was dead code".

### L-7 [low] The update-download progress text `正在下载 {p}%` cannot be translated because of its concatenated form (the entry exists but cannot be hit)

- **Location**: `app/js/app.js:9980` (`if (tx) tx.textContent = '正在下载 ' + p + '%';`); `app/js/lang/en.js:656` (`"正在下载 ": "Downloading "` — the entry **exists**, with a trailing space).
- **Repro** (jsdom):
  ```
  dict["正在下载 "] = "Downloading "
  wrote 「正在下载 42%」 → DOM: "正在下载 42%"      ← whole-string exact match misses the dictionary
  ```
- **Mechanism**: i18n's `T()` is a whole-string exact match. What gets written is `正在下载 42%` produced by `'正在下载 ' + p + '%'`; there is no such key, and `"正在下载 "` (with trailing space) cannot match as a standalone fragment either, because the observer receives the complete text node.
- **Fix**: separate the UI word from the number so the observer can hit the fragment:
  ```js
  // app.js:9980
  -      if (tx) tx.textContent = '正在下载 ' + p + '%';
  +      if (tx) tx.textContent = TT('正在下载 {p}%', { p });
  ```
  (`TT` supports interpolation, see `app.js:30`; add `"正在下载 {p}%": "Downloading {p}%"` to `en.js` and drop the trailing-space fragment entry at `:656`.)
- **Side effects**: confirm how `TT` handles `{p}` (whether an unprovided variable throws). Before deleting the `"正在下载 "` fragment entry, `grep` to confirm nothing else depends on it.

### L-8 [low] `server-security.js:208`'s `sec.tokenValid` is dead code with different semantics from the live same-named function

- **Location**: `server-security.js:208-215` (`function tokenValid(list, got, ip, now)`, 4 params, expects `[{t,ip,exp}]`) + `:301` (export); `server.js:344` (`function tokenValid(got, ip)`, 2 params, `Map<ip,[{t,exp}]>`); `grep -n "tokenValid" server.js` returns only `:344` (definition) and `:1468` (call) — **`sec.tokenValid` is never called**.
- **Mechanism**: copied verbatim when the module was split in 1.2.x; afterwards `server.js`'s token table changed to `Map<ip,[{t,exp}]>` (the S-01 rework) and the `sec` version did not follow — so it is only exercised by `server-security.test.js`'s 31 pure-function cases.
- **Fix**: fold into M-1's option ② (reuse `sec.tokenValid`) or delete it. **If deleting, first add an e2e "token expired" case** — there is none today, so breaking `now < e.exp` at `server.js:351` would also go undetected (the only coverage is the dead code's pure-function tests).
- **Side effects**: deleting it leaves the `server-security.test.js` cases that depend on `tokenValid` without a subject (either delete them too or repoint them at `server.js`'s implementation).

### L-9 [low] The "do not add INVISIBLE back" guardrail only inspects the `onPause` / `onResume` bodies, and the `onResume` one lacks an anchor assertion

- **Location**: `tests/bg-idle.test.js:88-94` (`const i = MAIN_JAVA.indexOf('protected void onResume()');` — **no `assert.ok(i > 0)`**, unlike the `onPause` version at `:80`), `:79-86` (only inspects the span between `onPause` and `onResume`).
- **Repro** (lead mutation test): change `protected void onResume()` to `public void onResume()` in `MainActivity.java` → `indexOf` returns -1 → `slice(-1, 3999)` returns an empty string → `/setVisibility\(View\.VISIBLE\)/.test("")` === false → **the assertion passes (false green)**.
- **Mechanism**: the criterion locates the method body with `indexOf` but never asserts the anchor was actually found. Once the anchor drifts (`protected` → `public`, or the method is extracted into a helper), the guardrail silently stops working. The same problem means "written into `onStop` / `onDestroy` / an extracted helper" is entirely green (the reviewer measured both shapes as undetected).
- **Fix**: ① add `assert.ok(i > 0, 'cannot find onResume')`; ② change the criterion from "inspect two method bodies" to "inspect the whole file":
  ```js
  assert.equal(/web\.setVisibility\(\s*View\.INVISIBLE\s*\)/.test(MAIN_JAVA), false,
    'setVisibility(INVISIBLE) is back in MainActivity — this was refuted by A/B testing');
  assert.equal(/web\.setVisibility\(\s*View\.VISIBLE\s*\)/.test(MAIN_JAVA), false,
    'setVisibility(VISIBLE) appeared in MainActivity — INVISIBLE was never set in the background, so this is a no-op');
  ```
  (Keep the "the measurement record must stay" comment assertion at `:96-103`; it inspects comment text with a different anchor and is unaffected.)
- **Side effects**: inspecting the whole file will false-positive on the string `setVisibility(INVISIBLE)` **inside comments** — and `MainActivity.java:1736/1743/1746/1791` contain exactly that. Strip comments before matching (`tests/run.sh` / `check-manifest-consistency.js` already have a `stripComments()` helper to reuse).

### L-10 [low] The checker's [I] section is titled "artifact equivalence" but never checks artifact freshness

- **Location**: `scripts/check-manifest-consistency.js:974` (`console.log('\n[I] 构建链判据不重复 / 平台下限 / 产物等价');`), `:1148` (`ok('构建链 ' + checked + ' 项防护通过（版本判据 / 平台下限 / 产物等价 / 触发分支 / 日志复用）')`).
- **Mechanism**: that section actually checks CI version criteria / platform floor / `noCompress` extension consistency / trigger branches / log reuse — it never checks the freshness of `desktop/dist/` or `android/app/src/main/assets/www/`. The words "artifact equivalence" in the title make maintainers believe such a guard exists (directly related to M-6's Gradle-path gap).
- **Fix**: rename the section to "build-chain criteria not duplicated / platform floor / `noCompress` consistency / trigger branches / log reuse", or actually add an artifact-freshness check (compare `app/` sources against the stripped output of both artifacts).
- **Side effects**: a real artifact check means running the stripper twice in the check job (+2 s), and `desktop/dist/` may not exist in CI (desktop build is a separate workflow) — needs a conditional skip.

---

## 5. Status of last version's (1.4.1) issues, verified item by item

### 5.1 Genuinely fixed (not re-reported)

| Source | ID | Summary | Evidence (lead measured) |
|---|---|---|---|
| 1.4.1 | H-1 | Desktop titlebar alignment used the wrong visibility criterion | ✅ fixed: `desktop/bridge.js:730-736` has all three criteria (`offsetParent` / size / `r.top<0 \|\| r.bottom>innerHeight`); headless Chrome measured the collapsed `#npMore` as `offsetParent=np vis=hidden rect=713/747/34/34 innerH=673` → caught by the third criterion. **Note `offsetParent` returns non-null for `visibility:hidden`** (measured); what actually works is the third criterion, consistent with the 1.4.1 report's analysis |
| 1.4.1 | H-2 | Detail panel remote data translated | ✅ fixed: `app.js:5297/5298/5302` carry `data-i18n-skip`; `setMaybeRemoteText()` (`:5397`) toggles the attribute by source; `SKIP_SEL` contains `[data-i18n-skip]` (`i18n.js:90`). **But not generalised to the other containers → this round's H-3** |
| 1.4.1 | M-1 | `__rippleMicLost` could not reset the closure's `busy` | ✅ fixed: `app.js:6246` closure version calls `setBusy(false)` (`:6248`), global fallback kept at `:9376` |
| 1.4.1 | M-2 | `Math.max(0,…)` clamp + uncleaned 800 ms polling | ✅ fixed: `bridge.js:753` clamp removed; `:772-775` visibilityState gate + `:776-778` beforeunload clearInterval; handle at `:521` module level |
| 1.4.1 | M-3 | "技术信息" / "知道了" missing English entries | ✅ fixed: `app/js/lang/en.js:866-867` |
| 1.4.1 | M-4 | `RIPPLE_ALLOW_SKIP` global exemption | ✅ fixed: `tests/run.sh:141` `RIPPLE_MAX_SKIP:-0`; `:150` counts by `﹣` + `jsdom` to separate the two dependency classes; CI `build.yml:134` sets only 2. The old switch has zero hits repo-wide |
| 1.4.1 | M-5 | CHANGELOG test-number drift | ✅ fixed + guarded: `tests/release-1.4.2.test.js:705/754` assert against the current `version.json` section; measured 1.4.4's "JS tests 377 → 394" matches the actual 394 ✓ |
| 1.4.1 | M-6 | Three-platform id validation unguarded | ✅ fixed (partial scope): `tests/release-1.4.1.test.js:277-322` window criterion + `DIGIT_RE`. **But `comment_add` was never in scope → this round's M-7** |
| 1.4.1 | M-7 | CI's jsdom not pinned | ✅ fixed: `build.yml:104` `jsdom@26.1.0`; local `/tmp/jsdom` measured at exactly 26.1.0 |
| 1.4.1 | M-8 / L-5 | Checker does not detect "backend added a command the frontend never calls" | ❌ **not fixed (tech debt)**: `grep -n "\[L\]" scripts/check-manifest-consistency.js` zero hits. The 1.4.1 report already marked it "optional / low priority" and it was not done this version either |
| 1.4.1 | L-1 | `hsl2rgb` dead code | ✅ fixed: `grep -n "function hsl2rgb" app/js/app.js` → only `:860`; `:861` has `h = ((h % 360) + 360) % 360;` |
| 1.4.1 | L-2 | Album release date locale | ✅ fixed: `app.js:5453` picks the locale from `I18n.lang` (comment at `:5445`) |
| 1.4.1 | L-3 | macOS `prefer_opaque` undefined | ✅ fixed: `main.rs:1083/1085/1098/1101` four branches (windows/linux/macos/not-any) |
| 1.4.1 | L-4 | English CHANGELOG number drift | ✅ fixed: `docs/en/CHANGELOG_en.md:157-158` 377→394 / Rust 38, matching measurement |
| 1.4.0-2 | N-15 | `available()` does not check the submission path | ✅ fixed (as part of 1.4.2): `recognize.js:114-116` `N.mode !== 'native' && N.mode !== 'proxy'` → false |
| 1.4.0-2 | N-2 / N-3 / N-10 / N-16 / N-17 | Android permission timing / three files committed / log fragmentation / UpdateChecker / onDestroy gating | ✅ all remain genuinely fixed (reviewer listed line-number evidence for each) |
| 1.4.1 itself | six claimed improvements | lyric-window opaque-first / Linux no-compositor fallback / detail descriptions / titlebar alignment / build syntax self-check / comment load-more | ✅ all landed (the titlebar alignment implementation defect was fixed in 1.4.2) |

### 5.2 Still not fixed (recorded in this report)

- **M-8 / L-5** (checker frontend difference set) → tech debt; the 1.4.1 report already marked it optional
- **1.4.0-2 N-9** (duration not pinned) → this round's M-3 (Java/Rust fixed, `server.js` not)
- **1.4.0-2 N-8 residue** (skip gate) → 1.4.2 changed it to a numeric threshold, ✅ genuinely fixed

**Verdict: all 15 items from the 1.4.1 report were genuinely fixed, none recurred.** This is the first time in several consecutive versions that this repository has achieved that.

---

## 6. Items re-checked and found NOT to be problems (to avoid re-investigating)

| Item | Verdict | Evidence |
|---|---|---|
| The three frontend artifacts have different md5s | ✅ not a problem | `desktop/dist/` and `android/app/src/main/assets/www/` are both in `.gitignore` (`:63` / `:4`); `build-frontend.sh:41` and `build-apk.sh:66` both `rm -rf` and rebuild via strip-comments; tauri's `beforeBuildCommand` goes through `run-before-build.sh` which calls it too. The local `desktop/dist` sitting at 12-04 20:24 (HEAD 22:20) only means the desktop build was not re-run locally |
| Re-running the stripper matches the android assets | ✅ identical | Lead re-ran `node scripts/strip-comments.js app /tmp/striptest_out` → `21 files, 1481222 → 922198 bytes`; `diff` against `android/app/src/main/assets/www/js/app.js` is **byte-identical** |
| APK size 0.62 MB | ✅ true | `android/build-manual/Ripple-1.4.4-debug.apk` = 645,913 B = 0.616 MB; README:11/26/35 and the English README agree |
| No `.so` in the APK | ✅ true | zipfile scan of `Ripple-1.4.4-debug.apk` → 0 `.so`; 25 www entries; `bg-idle` appears 30 times in responsive.css and 2 times in app.js ✓ |
| README's "310 KB wasm" | ✅ true | `assets/www/vendor/afp-wasm.js` raw 308,652 B in the APK; base64 literal 308,244 chars → 231,182 B decoded (matching the assertion at `bg-idle.test.js:210`) |
| Did 1.4.4 leave half-deleted code in `onPause` / `onResume`? | ✅ clean | repo-wide `grep -rn INVISIBLE` (excluding build-manual) leaves only 5 **comments** (`MainActivity.java:1736/1743/1746/1791` + `app/js/app.js:261`), zero executable `setVisibility` calls; `git diff b5d45fc..HEAD -- android/` shows the Java change is 21 lines of comments + 3 version numbers |
| `onPause`'s `if (!webPlaying)` guard | ✅ preserved | `MainActivity.java:1763-1766` |
| `strip-comments.js` single `tokenize()` | ✅ true | `:63` is the only `tokenize()`; `:502` reuses it for the self-check (**but being same-sourced is what creates the guardrail blind spot, see H-5**) |
| `<!--` inside a script in `index.html` | ✅ no risk | 18 `<script>` blocks, 0 contain `<!--`; the stripper does not touch `<script>`/`<style>` internals (measured) |
| Conditional comments `<!--[if IE]>` | ✅ no risk | none in `index.html` (all 48 `<!--` are ordinary comments) |
| Does `document.hidden` actually flip on Android? | ✅ corroborated | `LyricOverlay.java:215`'s comment explicitly says "visibilitychange actively clears the 1-second ticker", so this path is known to work on real devices |
| 1.4.2's 9 mutation verifications | ✅ spot-check passes | Lead redid the "comments as regex" group → 4 unit tests go red (`块注释被删除` / `行注释被删除` / `除号后跟注释` / `正则后跟行注释`). **But the e2e case is green, see H-5** |
| Archive README stuck at "up to 1.4.1 / 13 reports" | ✅ not a defect | both languages agree, `ls 代码审查_*.md \| wc -l` = 13. 1.4.2–1.4.4 genuinely had no external report (`CHANGELOG.md:30`). Suggest only adding one sentence: "1.4.2–1.4.4 had no external report, hence stopping at 1.4.1" |
| Can `RIPPLE_MAX_SKIP=8` release all 8 at once? | ✅ not a problem | the threshold mechanism allows it, but CI only sets 2 (`build.yml:134`); M-4's goal — "physically impossible to also let the 8 jsdom skips through" — is met |
| Path traversal / 405 / 413 / CORS / no-token-doesn't-consume-quota | ✅ all measured as passing | reviewer ran each one |
| The 4 `unwrap()`s in Rust | ✅ not a problem | all inside `#[cfg(test)]` test code (`netease.rs:1241/1264/1382/1439`); zero `unwrap` on production paths |
| No microphone entry in capabilities | ✅ correct state | `default.json`'s description argues it in detail: Tauri 2's ACL governs "which Rust commands the frontend may call"; microphone permission goes through the WebView's `PermissionRequested` / `permission-request` signal, answered in the host process by `main.rs`'s `.on_permission_request(...)` |
| Are `bg-idle` and `perf-low` mixed? | ✅ not mixed | `grep -c "html.bg-idle[^{]*\.perf-low"` = 0; `app.js` has no `localStorage.setItem('ripple.bgIdle'` |

---

## 7. Fix priority

| Priority | Items | Reason |
|---|---|---|
| **P0 (fix immediately)** | B-1 | browser / PWA online features completely broken, survived 5 versions. One response header fixes it, but H-1's real-browser test must ship with it |
| **P0 (must fix before release)** | H-2, H-3, H-4 | H-2 is three undefined function calls (toggling a Settings switch throws); H-3/H-4 are the 4th recurrence of the i18n problem, and this time bidirectional |
| **P1 (must fix before release)** | H-1, H-5, M-1, M-4 | H-1 is B-1's only durable defence; H-5 is the two fake guardrails in the 1.4.3 stripper; M-1 is the unguarded token validation; M-4 is the bg-idle coverage gap |
| **P2 (next iteration)** | M-2, M-3, M-5, M-6, M-7, M-9, M-10, M-12, L-9 | malformed-JSON error codes, three-platform consistency, test-criterion precision, Gradle path, doc numbers, guardrail anchors |
| **P3 (tech debt / optional)** | M-8, M-11, L-1 ~ L-8, L-10 | evidence document, handbook guardrail, dead code / dead CSS / no-op rule cleanup, checker section title |

> **One sentence for the maintainer**: this version's problems have a different shape from the previous ones — **not "was the feature written", but "is the defence actually defending"**. B-1 survived five versions because not one of 394 tests used a real browser; H-5's three guardrails are all green because their criteria are same-sourced with the implementation; H-3/H-4 are the same `SKIP_SEL` both under- and over-pruning. **Fixing B-1 must go together with H-1** (otherwise the next response header will silently break things again); **fixing H-3/H-4 must change `SKIP_SEL` from a "hand-written list" to "declare at write time"** (the 1.4.1 report already ruled the pattern unsustainable, and 1.4.2 only fixed one container); **fixing H-5 must add one meta-test per guardrail** (today not one covers CSS or HTML).
>
> One more thing worth recording on its own: **1.4.4's `bg-idle` and 1.4.2's `setMaybeRemoteText()` are both "maintain a list" mechanisms**, and this report's M-4 (bg-idle misses 3 selectors) and H-3/H-4 (`SKIP_SEL` misses 7 and over-prunes 3) are two manifestations of the same shape. **Every "list + hand maintenance" mechanism needs a "list matches reality" meta-test** — otherwise a missed entry is a matter of time, not probability.

---

## 8. Reviewers and evidence notes

- **Reviewers**: 4 independent-context reviewers in parallel — frontend `fe-audit` / desktop `desktop-audit` / Android+build+CI `android-audit` / server+tests+docs `server-tests-audit`. The first three raw reports are at `.dsh/review_fe_144.md` (819 lines), `.dsh/review_android_build_144.md` (1136 lines), `.dsh/review_server_tests_docs_144.md` (915 lines); the lead's verification notes are at `.dsh/lead_findings_144.md`. The desktop reviewer did not deliver within this session, so **all desktop conclusions were obtained directly by the lead** (full `bridge.js` + the key sections of `main.rs` / `netease.rs` / `audio_capture.rs` + capabilities + build scripts).
- **Lead adjudication of reviewer conclusions**:
  - **F-10 downgraded**: the reviewer reported "the `正在下载 {p}%` text is missing an English entry"; the lead measured `en.js:656` and the entry `"正在下载 ": "Downloading "` **does exist** (with a trailing space). The real problem is that the concatenated form cannot hit it → downgraded to low with the mechanism rewritten (L-7).
  - **S-9 withdrawn**: the reviewer reported "the archive README is stuck at 1.4.1"; the lead verified that 1.4.2–1.4.4 genuinely had no external report and that the count of 13 is correct → withdrawn, changed to "suggest adding one clarifying sentence".
  - **A-7 / M-10 merged**: reviewer A-7 and lead L-7 are the same item (CHANGELOG claims 3 premise assertions, there are 2) → merged as M-10.
  - **A-1 / A-2 vs. lead M-1 distinguished**: the reviewer's A-1 (CSS `ref === stripped`) and A-2 (HTML `m[1]`) and the lead's M-1 (JS guardrails same-sourced) are **three distinct bugs**, merged as the three evidence groups of H-5.
- **Local measurement list**:
  - `RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom bash tests/run.sh` → tests=394 pass=394 fail=0 skipped=0
  - without jsdom → tests=394 skipped=8, exit 1, error text already separates the two dependency classes ✓ (M-4 remediation in place)
  - `node scripts/version-facts.js --assert` → 8 copies consistent
  - `node scripts/check-manifest-consistency.js` → A~K all green
  - `node scripts/strip-comments.js app /tmp/striptest_out` → 21 files 1481222→922198 bytes, exit 0; byte-identical to `android/app/src/main/assets/www/js/app.js`
  - **real headless Chrome for B-1** (single-variable: `no-referrer` → `strict-origin-when-cross-origin`) + instrumented capture of Chrome's actual request headers
  - **jsdom for H-3** (7/7 containers translated, control `#npTitle` correct), **H-4** (6/6 UI strings stuck, control translated correctly), **F-5** (cold start picks zh; re-deciding after en.js gives en), **F-8** (9/10 toast call sites translate the song title)
  - **extracted function bodies for H-2** (`ReferenceError: renderNPOpt is not defined`, `syncLyric`/`syncSbOverlay` never run), **F-6** (`ReferenceError: g is not defined`), **F-7** (`contains('on')` is false, Esc does not close the player page)
  - **mutation tests**: stripper 3 groups (CSS swallows a brace / HTML empties inline scripts / comments as regex) + disabling the CSS residue check + deleting bg-idle's startup toggle + `MainActivity` `protected`→`public` + `server.js:1468` token check always-true (two servers head-to-head, 401 vs 200)
  - **headless Chrome for the bg-idle coverage gap** (`.tb-btn` / `.rail` / `.modal-wrap` still blurred), **no-op rules** (`.grain` has no animation, `.ambient` has no filter), **unimplemented solid fallback** (background identical before and after)
  - APK zipfile scan (0 `.so`, 25 www entries, bg-idle 30+2 occurrences, afp-wasm raw 308,652 B)
  - Rust `#[test]` count 38; JS `^test(` count 394 (`bg-idle.test.js` 17 cases: premise 2 / refutation 6 / regression guard 1 / bg-idle 5 / meta-test 3)
- **Not verified**:
  - **Java layer** (no Android SDK) — source-level analysis
  - **Rust layer** (`cargo` 1.75.0 is older than the edition2024 a dependency requires, so `cargo check` cannot complete) — source-level analysis
  - **Windows / macOS real-device behaviour** (this machine is Linux)
  - Conclusions involving framework behaviour were read from source or explicitly marked as lacking evidence; nothing was guessed
- **The repository was not modified by this review**: all mutation/repro experiments ran on `/tmp` copies (`/tmp/s1rv`, `/tmp/striptest_*`, `/tmp/f1repro` ~ `/tmp/f8repro`, `/tmp/mutrepo`, etc.), jsdom was installed at `/tmp/jsdom`, and `git status` was empty before and after.

(End of file)
