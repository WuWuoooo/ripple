# Ripple 1.3.3 Code Review · Server + Build/CI/Tests/Config (draft)

- Review target: `/sdcard/DSHBox/ripple`, version.json = 1.3.3 / versionCode 133
- Review scope (read-only, no source modified): `server.js` (1349 lines), `server-security.js` (231 lines), `tests/*.js`, `.github/workflows/*.yml`, `scripts/check-manifest-consistency.js`, `android/build.gradle`, `android/sync-version.sh`, `android/build-apk.sh`, `version.json`, `.editorconfig`, `.gitignore`; README/CHANGELOG were scanned only for version and feature-description consistency
- Baseline measured: `bash tests/run.sh` → 169/169 all green; `node scripts/check-manifest-consistency.js` → all pass; the version number is consistent in all four places
- Conclusion: **no blockers; 1 high / 1 medium / 5 low**. The most serious is a logout race that resurrects the login state (server.js:620).

---

## [HIGH] S-01 Logout race: a slow request's Set-Cookie resurrects the login state after logout

- **File/Line**: `server.js:620` (where `const epochAtStart = cookieEpoch;` sits), together with the definition at `server.js:489`, the comment at `server.js:617-619`, the merge logic at `server.js:648-663`, and the logout branch at `server.js:734-753`
- **Problem**: the comment in `ncmPost()` explicitly says "record the generation when the request is sent", but `const epochAtStart = cookieEpoch` is actually written **inside the response callback** of `https.request(..., (res) => {...})` (line 620), that is, it is recorded "when the response headers arrive", not "when the request is sent".

  Race timeline:
  1. A user action triggers a slow request A that carries the login state (e.g. `status` fans out vip/level/like as three sub-requests, or a large playlist `playlist`); when A is sent, the generation is 0.
  2. The user clicks log out: `ncmPost('logout')` returns quickly, `cookieEpoch += 1` (→1), `cookieJar = ''`, and `saveCookie()` persists the empty state (lines 747-749).
  3. Only now do the response headers of slow request A arrive, line 620 records `epochAtStart = cookieEpoch`, and what it captures is **the already-incremented 1**.
  4. A's `res.on('end')` receives `Set-Cookie: MUSIC_U=...`; line 649 compares `epochAtStart(1) !== cookieEpoch(1)`, which is false → **not discarded**, so `MUSIC_U` is merged back into `cookieJar` and `saveCookie()` writes it to disk.

  Result: the UI already shows "logged out", but `.ripple-cookie` on disk has had `MUSIC_U` resurrected, and the next start is logged in again. This is the **incomplete fix** of S-03 in the 1.2.2 review: the generation mechanism was built correctly, but the sampling point was placed wrongly, so the protection is nominal (it only works when the slow request's response headers arrive **before** logout, while logout is itself a network round trip, so that window is common).
- **Reproduction steps**:
  1. While logged in, open a page that issues slow requests (the home page concurrently issues `status` + `recommend` + `toplist`).
  2. Immediately click "log out".
  3. Wait 2~5 seconds and inspect `.ripple-cookie` in the data directory; or restart the server and see whether it is still logged in.
  4. Measured: simulating the timeline above with a minimal script (the `https.request` res callback delayed beyond the logout completion time), the current implementation ends with `cookieJar = "MUSIC_U=OLD"` (resurrected); moving the sampling point to before the `https.request` call gives `cookieJar = ""` (correct).
- **Suggested fix**: move `const epochAtStart = cookieEpoch;` on line 620 to **before** the `https.request({...}, callback)` **call** (i.e. inside the `ncmPost` function body, before `const req = https.request`), so that every request locks in its generation at the moment it is sent; delete that line from the res callback. Also add a static assertion on "where the sampling point sits" (the existing `tests/review-1.3.1.test.js:520` only asserts that the string `/const epochAtStart = cookieEpoch/` exists and cannot tell where it is; change it to assert that it appears before `https.request`, or add a real-timeline e2e case).

---

## [MEDIUM] M-01 The "invalid after IP change" e2e test does not live up to its name, and the server.js-side token IP binding has zero coverage

- **File/Line**: `tests/server-http.test.js:122` (test title), `tests/server-http.test.js:162-176` (the so-called "IP change" case), `server.js:286-294` (server.js's own `tokenValid`)
- **Problem**: the case title is "token: issuance works, invalid after IP change", but the helper `request()` (lines 72-73) hard-codes `host: '127.0.0.1'`, so the second request, `useOtherIp`, is in fact from **the same source IP**. This round's change relaxed the assertion from "=== 200" to "!== 401 && !== 403" and says plainly in the comment "same IP on this machine, the token should still be valid" — that is, the case actually verifies "still valid on the same IP", exactly the opposite of what the title claims, and the real "invalid when the IP changes" has no assertion at all at the e2e layer. Token-to-IP binding is one of the key defenses for `/ncm/*` (which carries the user's NetEase Cloud login state); currently only `server-security.js`'s pure function `sec.tokenValid` covers an IP mismatch in unit tests (`tests/server-security.test.js:295`), while the actual authentication implementation in `server.js:286` that looks up a bucket by IP has no e2e verification whatsoever. The test title will also mislead later readers into thinking this defense is held.
- **Reproduction steps**:
  1. Read the title at `tests/server-http.test.js:122` against the assertion on lines 162-176; the assertion contradicts the title.
  2. `grep -n "tokenValid" server.js server-security.js tests/*.js` shows that server.js's `tokenValid` (line 286) is not directly covered by any test.
  3. Send a request with a socket bound to a different source IP or with `req.socket.remoteAddress` injected; the server does reject it (the logic itself is fine), but the test does not test it.
- **Suggested fix**: change the title to "token: issuance works, valid within the same IP, 401 without a token"; if you really want to cover IP binding, bind another loopback alias in the e2e via `http.request({ localAddress })` (e.g. 127.0.0.2, available on Linux/Android), send the request and assert 401, or refactor `server.js`'s `tokenValid` to reuse an injectable pure function and unit-test it. At the very least, do not let the title contradict the assertion.

---

## [LOW] L-01 desktop-build.yml's push.paths references a workflow filename that does not exist

- **File/Line**: `.github/workflows/desktop-build.yml:23` (`- '.github/workflows/desktop.yml'`)
- **Problem**: the push paths filter contains `'.github/workflows/desktop.yml'`, but the actual file in this repository is `.github/workflows/desktop-build.yml` (`ls .github/workflows/` shows only `build.yml` and `desktop-build.yml`). Consequence: when only that workflow file itself is changed and pushed to a `feat/desktop-*` branch, the paths filter does not match and the push build never triggers; `pull_request.paths` (lines 25-30) has no `.github/workflows` entry either, so changing it alone in a PR does not trigger validation either. This is a config breakage caused by a spelling/filename drift.
- **Reproduction steps**: on the `feat/desktop-tauri` branch, change only `.github/workflows/desktop-build.yml` and commit+push; observe that the desktop workflow does not start in Actions for that push (compare with changing a file under `desktop/**`, which does start it).
- **Suggested fix**: change line 23 to `'.github/workflows/desktop-build.yml'`; and consider adding that path to `pull_request.paths` as well, so that changes to the workflow itself get validated by CI.

---

## [LOW] L-02 The comment at server.js:456 "the rotation window has only 3 slots" does not match the implementation

- **File/Line**: `server.js:456` (`/* 每个 IP 的令牌签发限流：轮换窗口只有 3 个槽位... */`)
- **Problem**: the actual values are `TOKEN_KEEP_PREV = 5` and `TOKEN_PER_IP = 6` (lines 191-193), i.e. 6 slots per IP. Line 456 still uses the old "3 slots" wording, which contradicts lines 140-145 of the same file (which correctly say 5 old tokens) and line 1208 (`TOKEN_KEEP_PREV+1`). A stale comment makes maintainers misjudge the strength of the rate limit.
- **Reproduction steps**: compare `server.js:191-193` with `server.js:456` and the numeric conflict is visible.
- **Suggested fix**: change it to "the rotation window per IP has TOKEN_PER_IP (=6) slots", or reference the constant name directly instead of hard-coding a number.

---

## [LOW] L-03 The comment at app/sw.js:40 "keep only the most recent 3 (1 new + 2 old)" does not match the implementation

- **File/Line**: `app/sw.js:40`
- **Problem**: the SW comment describes the token rotation window as "the most recent 3 (1 new + 2 old)", while the server actually keeps 6 per IP (`TOKEN_PER_IP = 6`, 5 old + 1 new). This comment is one of the arguments for "why the token script must never be cached"; the wrong number does not change the logic (the conclusion still holds), but it misleads later readers about the validity window of old tokens.
- **Reproduction steps**: compare `server.js:191-193` with `app/sw.js:40` and the numeric conflict is visible.
- **Suggested fix**: change "the most recent 3 (1 new + 2 old)" to "6 per source IP (1 new + 5 old)".

---

## [LOW] L-04 The test count written at CHANGELOG.md:106 does not match the implementation

- **File/Line**: `CHANGELOG.md:106` ("added tests/lyricfill.test.js (21 cases)") vs `tests/lyricfill.test.js`
- **Problem**: the CHANGELOG 1.3.3 section says `tests/lyricfill.test.js` has 21 cases, while `test(` occurs 31 times in the actual file (31 cases). The 1.3.3 feature description does not match the deliverable.
- **Reproduction steps**: `grep -c '^test(' tests/lyricfill.test.js` → 31; compare with the "21 cases" at CHANGELOG.md:106.
- **Suggested fix**: update the CHANGELOG's "21 cases" to the actual number (31 cases), or phrase it without a hard-coded number.

---

## [LOW] L-05 README.md:243 Java class count lags behind reality (11 vs 12)

- **File/Line**: `README.md:243` ("Java shell (11 classes, see the 'code structure' section of CONTRIBUTING.md)")
- **Problem**: `find android/app/src/main/java -name '*.java' | wc -l` = 12, while README says 11. `.github/workflows/build.yml:122-135` already has a "warning only" check that will report a warning because of this; 1.3.3 added lyric-window-related Java classes, so the class count grew and the documentation was not updated. This is a feature/structure description consistency issue (the user asked README to be scanned only for this kind of consistency, hence its inclusion).
- **Reproduction steps**: count 12 classes with the command above, compare with "11 classes" at README.md:243; or look at the warning printed by CI's check job.
- **Suggested fix**: change README's "11 classes" to "12 classes", and update the code structure tree in `CONTRIBUTING.md` to match (the CI warning text points at it too).

---

## Items re-checked but not listed as problems (to avoid false positives)

- Host whitelist / `.local` single-label tightening / DNS rebinding: `server-security.js:30,44-107`, unit tests are complete, no bypass found.
- Upstream path validation `assertUpstreamPath`: `server-security.js:195-203` has two gates, before the URL is built and after normalization; the pure-numeric validation of the `comments` id (`server.js:866-867`) is in place.
- Static serving path traversal / NUL / malformed escapes: `server.js:953-981`, `tests/server-http.test.js:199-211` are covered.
- Request body counted by bytes (R-20), the 16MB response body cap (S-10), the upstream stream-break error/aborted/close fallback, the 25s hard cap: all in place.
- Token bucketing by IP (S-01), issuance rate limiting, GET-only, the three browser-signal layers: `server.js:191-194,273-294,447-460,1188-1227` are self-consistent (the e2e gap for IP binding is in M-01).
- The Service Worker does not take over `/ripple-token.js`: `app/sw.js:51` handles it correctly (only the numbers in the comment are stale, see L-03).
- Version number sync: `version.json` → build.gradle / Java / version.js / sw.js / tauri.conf.json / Cargo.toml / Cargo.lock in four places + the two desktop files, cross-checked by `scripts/check-manifest-consistency.js` and the two workflows; measured to be all consistent (1.3.3 / 133).
- The CI action major versions (checkout@v7 / setup-node@v7 / setup-java@v6 / upload-artifact@v7 / download-artifact@v5) were verified against the GitHub API as existing versions, with no obsolete references.
- `git diff` shows that this round's changes relative to the baseline are concentrated on comments and relaxed test assertions (server.js changed only comments, desktop-build.yml changed only comments, server-http.test.js relaxed an assertion), introducing no new functional code defects; the HIGH problem is a legacy of existing code and was not fixed this round.
