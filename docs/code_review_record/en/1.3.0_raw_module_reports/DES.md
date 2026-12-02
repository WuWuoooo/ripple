# Ripple 1.3.0 Code Review · desktop/ (DES)

- Repository: `/sdcard/DSHBox/ripple` @ `4ef66f3`, versionName 1.3.0
- Reviewer: desk-rev2 (**changed no file in the repository**; read-only plus recomputation in a temp directory)
- Scope: `desktop/bridge.js`, `desktop/src-tauri/src/{main.rs,lib.rs,netease.rs,weapi.rs}`,
  `tauri.conf.json`, `capabilities/default.json`, `Cargo.toml`, `build-frontend.sh`,
  `.github/workflows/desktop-build.yml`, `desktop/README.md`

## Summary

This round adds **15 items** (excluding the 3 the team lead already confirmed): high 1, medium 7, low 7.

**The three most severe:**

1. **DES-01 [high]**: the **only** login method the README specifies (`echo 'MUSIC_U=...' > .../netease-cookie`)
   trips on two problems at once: ① the path is wrong (the real path is `~/.config/com.ripple.app.desktop/`, not `~/.config/ripple/`);
   ② even with the right path, the trailing `\n` that `echo`/`Out-File` adds is spliced verbatim into the HTTP `Cookie` header,
   `HeaderValue` validation rejects it → **every** netease command uniformly reports `请求失败（...）：builder error`.
   Desktop app = completely unusable, and the error message has nothing to do with "the cookie was written wrong".
2. **DES-02 [medium]**: the "9 fixed-vector tests" repeatedly cited across the CHANGELOG / README / weapi.rs header as
   the correctness argument **do not exist**: there are actually 8, and **not one** of them was ever compared against Java/Node output (all self-proving:
   the same function computed twice being equal, length modulo, a constant equal to its own literal). Get the encryption wrong by one byte and this suite still goes all green.
3. **DES-04 + DES-05 [medium]**: CI's "version consistency" assertion runs **after** `build-frontend.sh`,
   and what that script does is precisely set `tauri.conf.json` to the version in version.json → **the assertion is always true**, and it does not check
   `Cargo.toml` at all (still 1.2.3). Meanwhile the path filter lists a `desktop.yml` that does not exist, so
   **editing the real file `desktop-build.yml` does not trigger that workflow**.

---

## Findings

### DES-01 [high] The only login method the README specifies fails twice over: wrong path + trailing newline makes every request report builder error
- Location:
  - `desktop/README.md:112-119` (the login method the docs give)
  - `desktop/src-tauri/src/netease.rs:44-45` (reads the cookie, no trim)
  - `desktop/src-tauri/src/netease.rs:125` (assembles the Cookie header, no trim)
  - `desktop/src-tauri/src/netease.rs:134,136-137` (`.header("Cookie", ...)` → `.send()`)
  - `desktop/src-tauri/src/main.rs:178-181`, `desktop/src-tauri/tauri.conf.json:5` (the real directory)
  - `desktop/bridge.js:87` (`login: undefined` → no QR-scan UI is available)
- Cause (two parts, independent of each other):

  **(a) The path is wrong.** `main.rs:178-181` uses `app.path().app_config_dir()`. Checking the
  tauri 2.12.7 source already downloaded on this machine, `tauri-2.12.7/src/path/desktop.rs:239-245`, it resolves to
  `config_dir()/${config().identifier}`; the identifier in `tauri.conf.json:5` is
  `com.ripple.app.desktop`. So the real path:
  - Linux: `~/.config/com.ripple.app.desktop/netease-cookie`
  - Windows: `%APPDATA%\com.ripple.app.desktop\netease-cookie`

  while both the README and the comment at `main.rs:174-176` say `~/.config/ripple` / `%APPDATA%\ripple`.

  **(b) The newline makes every request fail.** `netease.rs:45` is
  `fs::read_to_string(&cookie_path).unwrap_or_default()`, with **no trim**; `:125` directly
  splices `format!("os=android; appver=8.9.70; osver=13; {}", self.cookie_jar)` into the header value;
  `:134` `.header("Cookie", cookie)`. reqwest 0.12.28's `header_sensitive`
  (`src/async_impl/request.rs:205-231`) runs `HeaderValue::try_from` on the header value and stores the error
  in the builder on failure; `send()` in `blocking/request.rs:583-585` is `self.client.execute(self.request?)`
  → returns Err directly. `http-1.5.0/src/header/value.rs:212-227` + `is_valid` (`b >= 32 && b != 127 || b == b'\t'`)
  explicitly reject `\n` (0x0A). So a cookie file with a trailing newline → every command returns
  `请求失败（<path>）：builder error`.
  On Windows the `Out-File -Encoding utf8` the README gives is worse: PowerShell 5.1 adds a UTF-8 **BOM**,
  `MUSIC_U=` becomes `\u{FEFF}MUSIC_U=`, `contains("MUSIC_U=")` cannot detect a login (`netease.rs:222`, `:394`),
  and a header containing illegal bytes gives builder error too.
- Reproducible (already recomputed locally, no network needed):
  ```
  $ printf 'MUSIC_U=test\n' > /tmp/nc   # 等价于 README 的 echo > 重定向
  # python: open('/tmp/nc').read() -> 'MUSIC_U=test\n'
  # 拼出的 Cookie 头含 0x0A -> is_valid 为 false -> HeaderValue::try_from Err
  # reqwest .send() -> Err("builder error")
  ```
  End to end: write the file at the **wrong path** as the README says → the app cannot read it (`unwrap_or_default()` silently returns an empty string),
  and the UI says "not logged in to NetEase Cloud Music" forever; guess the path right and write at the **correct path** with `echo` → the app reads it,
  but every online feature (search / daily recommendations / playback) fails uniformly, with the error `builder error`.
- Impact: the desktop app currently has **not a single login path that works**. `bridge.js:70-84` explicitly sets `login` to
  `undefined` (`bridge.js:87`), so the only way to log in is to write the cookie by hand — and that is blocked by the two points above.
  The failure message (`builder error`) points nowhere near the real cause, making diagnosis extremely expensive.
- Recommendation:
  1. change `netease.rs:45` to `fs::read_to_string(...).map(|s| s.trim().to_string())`,
     and strip the BOM as well (`trim_start_matches('\u{feff}')`);
  2. change the path in the README to `com.ripple.app.desktop` and the login example to `printf` (no trailing newline):
     `printf 'MUSIC_U=xxx' > ~/.config/com.ripple.app.desktop/netease-cookie`;
  3. better: print the actual cookie path into the log / settings page so users do not have to guess; and trim automatically after `save_cookie`.

### DES-02 [medium] The "9 fixed-vector tests" do not exist: there are actually 8, and not one of them is a cross-platform vector
- Location: `desktop/src-tauri/src/weapi.rs:130-208`, `desktop/src-tauri/src/netease.rs:507-541`,
  `desktop/README.md:185`, `CHANGELOG.md:27`, `CHANGELOG.md:78`
- Cause: all three documents say "with 9 fixed-vector tests / compared character by character with Java and Node". Measured:
  - `grep -c '#\[test\]'` → weapi.rs **7** + netease.rs **1** = **8 items**, not 9.
  - **not one** of the 8 contains an "expected-value constant":
    `aes_is_deterministic` is `f(x)==f(x)`; `rsa_is_deterministic` likewise;
    `rsa_output_is_fixed_length` only checks the length 256; `form_has_two_fields_and_is_encoded`
    only checks the separator and `%2B/%2F`; `url_encode_matches_java` covers only 4 hand-written cases;
    `constants_match_other_implementations` is "compare this file's constant against a literal once more" —
    change both places together and it is green; `random_key_shape` has nothing to do with encryption correctness.
  - a repo-wide `grep` finds no expected value referencing any Java/Node artifact.
- Reproducible: change the `weapi.rs:28` `PRESET_KEY` to any other 16-byte string, and change the literal at `:138`
  along with it → the 8 tests still go **all green**, while live NetEase Cloud Music returns only `{"code":400}`. That is, this suite cannot stop
  the very class of error it claims to stop (a crate-version change altering the padding, a wrong IV, base64 with newlines…).
- Impact: CI's "main gate for desktop correctness" (self-described at `desktop-build.yml:44-49`) is nominal.
- Recommendation: add real known-answer tests. A usable vector has already been computed independently on this machine with **openssl AES-128-CBC + python pow()**
  (same algorithm as all three platforms, ready to drop into a test):
  ```
  secret  = "abcdefghijklmnop"
  json    = {"s":"周杰伦","type":1}
  first   = V9Vu+x+fuurEfbP2qyBZjC6rkAvHb1mkgXo5hQ6Bv20=
  params  = n2nXn8LzSZtTIMti/1xqFqy5fgWVpTduKbnKYofx58y9iihREQxDVYhuI1MIV3GS
  encSecKey =
    d15a1683c992095d0c234c19966605c5c5964911268bbeda8cb8d08d834913e59d53b32358903a121b5fca78
    4c1f5ae44951fd02524df58ecc98e52cc7cf8689b42c2e93ddf05b0592512d87f5960467e2f086c018849d7601
    4d323500e30f13ef4cafbb0cf5a66731a3f1776c75ca35d0062dac70a3e33245afabcf47938487
  ```
  (that is the expected output of `form_with_key(json, secret)`)

### DES-03 [medium] The path-whitelist test never goes through the production code, and its assertion is the opposite of the production implementation
- Location: `desktop/src-tauri/src/netease.rs:511-540` (the test) vs `netease.rs:104-118` (production)
- Cause: the test body **never calls `self.post()`**; it copies the character-check closure again:
  allowing only `is_ascii_lowercase() || 数字 || '/' || '_' || '-'`. The production implementation is
  `is_ascii_alphanumeric()` and additionally allows `.` `?` `=` `&`. The two use different wording and point in opposite directions:
  - the test asserts `"A/uppercase"` is illegal → production **allows** it (uppercase is exactly what the `:96-100` comment opens up on purpose for
    `R_SO_4_`);
  - the test asserts `"a?x=1"` is illegal → production **allows** it (explicitly opening `?` `=` `&`).
- Reproducible: delete the whole whitelist `if` at production `:104-118` (i.e. no validation at all) and the 8 tests **still all go green** —
  they never touch the production path. Conversely, the "a legal path should pass" case at `:530-539` only holds for the same character set as production.
- Impact: it creates the illusion that "path traversal is covered". The `comments` / `comment_add` case that actually needs guarding,
  "the id must be purely numeric", has no test at all (`:457`, `:477`).
- Recommendation: extract the whitelist into `fn assert_safe_path(p: &str) -> Result<(), String>` and call it directly from the test;
  then add a behavioural test that `comments` with `id="1/../../user/level"` must return Err.

### DES-04 [medium] The CI version-consistency assertion runs after the file is rewritten by the script under test → always true, and it misses Cargo.toml
- Location: `.github/workflows/desktop-build.yml:109-110` (runs `build-frontend.sh`) →
  `:142-147` (the version assertion); `desktop/build-frontend.sh:72-85` (the script rewrites `tauri.conf.json`);
  `desktop/src-tauri/Cargo.toml:3` (`version = "1.2.3"`)
- Cause: the assertion compares versionName from `version.json` against version from `tauri.conf.json`. But the previous step,
  `build-frontend.sh`, has as its **last** section setting the version of `tauri.conf.json` to versionName
  (`:79-83`, writing it back when they differ). So as long as the script does not crash, the assertion must hold — it actually only verifies
  "build-frontend.sh ran to the end", which `set -euo pipefail` (`:13`) already guarantees.
  **The item the team lead suspected holds.** Also, the assertion never looks at `Cargo.toml`: repo-wide
  `grep -rn "1.2.3" desktop/` has exactly one hit, `Cargo.toml:3`, which **CI will never catch**.
- Reproducible: change `Cargo.toml:3` to `0.0.1` → CI is all green; change the version in `tauri.conf.json`
  to `9.9.9` → the script also overwrites it back to 1.3.0, so the 1.3.0 in the repo is not "someone synced it"
  but an illusion written by the script (`git log -- desktop/src-tauri/tauri.conf.json` shows only version 1.3.0).
- Impact: the Windows file-property version / SW metadata (from Cargo.toml) stays out of sync with the Release version number for a long time;
  users download a 1.3.0 installer whose binary calls itself 1.2.3.
- Recommendation: move the assertion **before** `build-frontend.sh` (or into a separate job that only checks out and does not build),
  and fold `Cargo.toml.version` into the three-way comparison; the root fix is to have `build-frontend.sh` also
  `sed` Cargo.toml (turning "assert" into "sync + assert").

### DES-05 [medium] The workflow's path filter points at a filename that does not exist, so a change to the workflow itself does not trigger it
- Location: `.github/workflows/desktop-build.yml:19-23`
- Cause: the last entry of `on.push.paths` is `'.github/workflows/desktop.yml'`.
  In reality `ls .github/workflows/` = `build.yml`, `desktop-build.yml`, with **no `desktop.yml`**.
  A commit that only changes `desktop-build.yml` hits no path entry → the workflow does not run.
- Reproducible: modify and push only `.github/workflows/desktop-build.yml` to `feat/desktop-tauri`
  → no new run appears in Actions. Yet `desktop/README.md:228-232` "CI pitfall record #3" has just finished recording
  "after fixing the workflow you must also change the filename to trigger a rescan", and here the old filename is left in the filter again,
  the same pitfall recurring in a different shape.
- Impact: when changing CI there is no way to verify it — exactly the class of failure the README itself calls "the worst" (no run appears, no error is reported).
- Recommendation: change it to `.github/workflows/desktop-build.yml`; `pull_request.paths` is also missing
  `version.json` and the workflow itself, so add both.

### DES-06 [medium] `rust-version = "1.77"` contradicts the locked dependency graph, and on this machine it already fails at dependency resolution
- Location: `desktop/src-tauri/Cargo.toml:7`, `desktop/README.md:18`, `desktop/src-tauri/Cargo.lock` (already checked in)
- Cause: `Cargo.lock` locks `tauri 2.12.7` (its manifest: `edition = "2024"`,
  `rust-version = "1.90"`), `time 0.3.55` (1.88), `time-macros 0.2.32` (edition 2024, 1.88).
  `rust-version` is only a declaration; it does not stop cargo from resolving dependencies that need a newer toolchain.
- Reproducible (measured on this machine, rustc/cargo 1.75.0, finished within 7 minutes):
  ```
  $ cd desktop/src-tauri && cargo test --lib
  error: failed to download `time-macros v0.2.32`
  Caused by: feature `edition2024` is required
             The package requires the Cargo feature called `edition2024`,
             but that feature is not stabilized in this version of Cargo (1.75.0).
  ```
  it does not even get past download/resolution, let alone compilation. CI uses `dtolnay/rust-toolchain@stable` (`:60`, `:182`)
  so it never shows.
- Impact: anyone preparing the environment per the README's "Rust 1.77+" (including the ARM local measurement recorded at README:310-347)
  will inevitably hit a wall; the documentation does not match the facts.
- Recommendation: change `rust-version` to the real lower bound (≥1.90) and sync the README; or pin the tauri dependency to an early 2.x version
  and narrow the time version (unrealistic, changing the docs is the better call).

### DES-07 [medium] The global Client lock covers the whole command; `status` takes up to 100s while the frontend only waits 60s, and threads are unbounded
- Location: `desktop/src-tauri/src/main.rs:36` (a single `Mutex<Option<Arc<Mutex<Client>>>>`),
  `:100` (`std::thread::spawn` with no pool), `:104-107` (`client.lock()` wraps the entire `c.call()`),
  `desktop/src-tauri/src/netease.rs:220-246` (status = 1+3 serial posts),
  `:47-48` (reqwest timeout 25s), `app/js/netease.js:56` (`status: 60000`)
- Cause: every `netease` command spawns a new thread, and inside that thread `client.lock()` **wraps the whole command**.
  `call("status")` internally does 4 serial posts, each up to 25s worst case → the lock is held for up to 100s.
  The frontend has `CALL_TIMEOUT.status = 60000`, so on a weak network it necessarily times out first:
  after `_pending.delete(id)` the result comes back and falls into the "orphan callback" branch and is dropped (`app/js/netease.js:17-34`),
  and `refreshAccount()` swallows the error too → the account card shows "not logged in to NetEase Cloud Music" (exactly the symptom
  described by comment H-8 at `netease.js:40-50`, with coarser granularity on desktop).
  At the same time the single lock means effective concurrency = 1: one slow request blocks the 4 concurrent home-page requests and every later `search`/`song_url`.
  spawn has no cap and no cancellation either: clicking search 50 times = 50 threads stuck on the same mutex.
- Note: the Java side is **deliberately** serial over the whole POST (`NeteaseClient.java:57-71` argues it properly, for cookie consistency),
  so "serial" itself is not a defect; the defect is ① the frontend budget does not match the real worst case ② no concurrency cap and no cancellation.
- Reproducible: raise upstream latency to 20s (or cut the network so reqwest runs the full 25s) → after startup the whole home page queues serially,
  the 60s JS timeout on `status` arrives first and the UI shows not-logged-in; those requests keep running in the background and keep holding the lock.
- Impact: one slow request freezes all online features of the app until timeout; after the timeout the queued threads keep hammering requests
  for nothing (raising the risk-control probability) and all results are dropped.
- Recommendation: ① align the JS `status` budget with Rust's real worst case (or lower the reqwest timeout to 12s);
  ② replace unbounded spawn with a fixed-size thread pool (say 4) and support cancellation after a frontend timeout;
  ③ long term, split `Client` into "lock-free http + `Mutex<CookieJar>`" so network IO does not hold the lock.

### DES-08 [medium] The Rust side's `recommend` still uses string matching to detect 301, the Java side is already fixed (U-07) → three-platform drift
- Location: `desktop/src-tauri/src/netease.rs:390-401` (the key being `:394` `r.contains("\"code\":301")`)
  against `android/app/src/main/java/com/ripple/app/NeteaseClient.java:356-367`; `server.js:669`
- Cause: Java has already been changed per U-07 to `codeOf(r) == 301` (parse the JSON and take the number), and its comment lists the
  three failure modes of string matching (`"code": 301` with a space, escaping, 301 appearing inside another string). Rust still uses the
  string match copied verbatim, yet the comment at `netease.rs:391` says "consistent with server.js:667 and NeteaseClient.java:345".
  Measured, `server.js:669` is still `/'"code":301'/.test(...)` too, so the three platforms' wording **is not consistent**.
- Reproducible: upstream returns `{"code": 301}` (with a space after the colon) → Rust cannot detect the not-logged-in state and returns the failure body as-is;
  the frontend `_callOnce` sees `code != 200` and throws (`app/js/netease.js:243-250`) → the home-page daily recommendations become an empty panel.
  The Java side falls back to `personalized/newsong` normally for the same response.
- Impact: on desktop, when the login has expired or the user is not logged in, daily recommendations fail outright without degrading; users perceive it as "the desktop home page is empty, the APK is fine".
- Recommendation: copy Java's `codeOf` (the `serde_json::from_str::<Value>` form is ready in Rust) and unify across all three platforms.

### DES-09 [low] `search`'s fallback condition is the opposite of its own comment (the comment says AND, the code is OR), and it disagrees with Java
- Location: `desktop/src-tauri/src/netease.rs:290-312` (comment at `:291-294`)
- Cause: the comment says it falls back "only when 'there is no result.songs' **and** 'code != 200'… the earlier criterion…
  fires an extra request and gives a different batch of data". But the implementation only computes `ok = 有 result.songs`,
  `if ok { return }`, and **never looks at code**. So "`code == 200` but there are no songs in `result`"
  still fires another `search/get` — exactly the behaviour the comment declares fixed.
  Java `:501-508` is a real AND (`!has && optInt("code",200) != 200`).
- Reproducible: upstream returns `{"result":{},"code":200}` (the real shape under rate limiting) → Rust fires one extra old-endpoint request, Java returns directly.
- Impact: one extra request (higher risk-control probability + slower), and the comment misleads later readers into thinking it is fixed.
- Recommendation: add `&& code != 200`; or at least change the comment to match the implementation.

### DES-10 [low] A `params` JSON parse failure is silently swallowed into `{}`, so the user sees a downstream semantic error
- Location: `desktop/src-tauri/src/main.rs:78-82`
- Cause: `serde_json::from_str(&params).unwrap_or_else(|_| json!({}))`. With bad JSON the command still runs,
  entering `call()` with an empty object: `song_url` → `ids:"[]"`; `comment_add` → "id must be a number";
  `search` → a request with an empty keyword. All go through the normal error channel, but **nothing anywhere records "the parameter itself is bad"**.
- Reproducible: `invoke('netease', {cmd:'search', params:'{bad', cbId:'x'})` →
  the frontend receives an upstream semantic error instead of "parameter format is wrong".
- Impact: expensive to diagnose (it looks like an upstream/frontend bug); the actual probability is low (the frontend always uses `JSON.stringify`).
- Recommendation: on a parse failure just `return Err(format!("参数不是合法 JSON：{e}"))`, so the catch at `bridge.js:51-57`
  sends "desktop call failed: …" back to the frontend and into the log.

### DES-11 [low] Set-Cookie is read twice in `post()`, and the first read is dead code
- Location: `desktop/src-tauri/src/netease.rs:141-148`
- Cause: it first takes the first line with `get_all(SET_COOKIE).iter().next()`, and the only statement in that whole block is
  `let _ = lines;` (a no-op); then `:149-155` reads the same headers in full all over again.
  Clearly a leftover from refactoring.
- Reproducible: `cargo clippy` reports the useless binding; reading the code makes it easy to assume "only the first Set-Cookie is taken",
  while everything is actually processed later (the logic itself is correct).
- Impact: purely readability/maintainability, no functional impact.
- Recommendation: delete `:141-148`.

### DES-12 [low] The desktop bridge's placeholder `mediaState` fools the capability probe, so `#mediaHint` still renders "notification shade controllable"
- Location: `desktop/bridge.js:64` (the placeholder `mediaState` implementation returning false),
  `app/js/app.js:4172-4174`, `app/index.html:578-581`
- Cause: `hasNativeMedia` tests the capability with `typeof RippleNative.mediaState === 'function'`, and the desktop bridge
  **creates** that function, so `hasNativeMedia === true` → `#mediaHint` is written as
  "notification shade / lock screen / headset keys controllable". The desktop app actually has no MediaSession/SMTC/MPRIS (README:100-104 admits this).
  Right now it is only kept out of sight by `platform === 'desktop'` hiding the entire `#rowMediaSession` row —
  that is "cancelling a wrong state by hiding it", not the state itself being correct.
- Reproducible: in devtools, `document.getElementById('rowMediaSession').hidden = false`
  → a row appears claiming notification-shade control that does nothing when toggled (exactly what the comment at `bridge.js:109-113`
  calls "worse than not supporting it").
- Impact: invisible to users today; the moment the settings-page grouping is adjusted the fake capability is exposed.
- Recommendation: the desktop bridge should not provide a `mediaState` placeholder (or make it `undefined`) and let the frontend degrade on its own;
  if it must stay (`pushMediaState` tests with typeof), make `hasNativeMedia` look at platform as well.

### DES-13 [low] release `panic = "abort"` with no panic hook: one panic makes the window vanish with no log; the Exit hook is empty
- Location: `desktop/src-tauri/Cargo.toml:69` (`panic = "abort"`), `main.rs:100` (worker threads),
  `main.rs:199-203` (the empty `RunEvent::Exit` branch), `weapi.rs:54` (`expect`),
  `weapi.rs:64` (`assert!`)
- Cause: under release, panic = abort, so there is no unwind, and `std::panic::set_hook` is never installed either.
  The current panic points are in practice protected by internal invariants (the key is always 16 bytes), so this is **potential** rather than an existing crash;
  but any `unwrap` introduced on that path later will manifest as "the window just vanishes with no log at all"
  (stderr is invisible in a Windows GUI).
  Also, the `main.rs:200-203` `if let RunEvent::Exit` callback body is **empty**, while the comment says
  "make sure the cookie is persisted on exit" — under abort that callback never runs at all, giving a false sense of safety.
- Reproducible: temporarily insert a `panic!()` in `post()`, build the release artifact with `cargo tauri build`,
  click one online feature, and the process exits without any prompt.
- Impact: the desktop app has no crash fallback and no log persistence at all.
- Recommendation: add `panic::set_hook` to write the panic into `data_dir/crash.log` (the hook still runs before abort);
  and delete the empty Exit branch or actually implement it.

### DES-14 [low] The release job's `fail_on_unmatched_files: false` lets "assets were not uploaded" pass silently
- Location: `.github/workflows/desktop-build.yml:396-398`, `:371-381`, `:364-367`
- Cause: `COUNT < 5 → exit 1` at `:378` only guarantees that `release/` has ≥5 files **locally**;
  the real upload is done by `softprops/action-gh-release` with `files: release/*`, and with
  `fail_on_unmatched_files: false`. When the glob matches nothing, or a platform's artifact is silently missed by
  `cp ... 2>/dev/null || true` / `find ... -exec cp`, the step still goes green.
  Measured by recomputation: the bundle targets in `tauri.conf.json` are `deb/appimage/nsis`, plus the extra
  `tar.gz`/`zip` CI produces, which is exactly **5** when the APK download fails — right on the threshold, so one missing platform cannot even be detected.
- Reproducible: break the `find` condition at `:366` (say, drop `*-setup.exe`) → `COUNT` can still be 5
  (apk + tar.gz + zip + deb + AppImage) → the assertion passes → the Release is missing the Windows installer and the workflow is all green.
- Impact: a crippled Release is published silently — exactly the consequence the comment at `:326-336` says "the first release got bitten by"
  (the same class of problem as the team-lead-confirmed `:351`, at a different layer).
- Recommendation: set `fail_on_unmatched_files` to `true`; after upload, assert the expected filenames platform by platform
  (one `test -f` each for `*.deb` / `*.AppImage` / `*.tar.gz` / `*.zip` / `*-setup.exe` / `*.apk`).

### DES-15 [low] Three dependencies are completely unused (they enlarge the attack surface and the binary)
- Location: `desktop/src-tauri/Cargo.toml:24` (`tauri-plugin-shell = "2"`), `:35` (`sha1 = "0.10"`),
  `url = "2"`; also the `[lib] crate-type` at `desktop/src-tauri/Cargo.toml:5-6`
- Cause: `grep -rn "sha1\|tauri_plugin_shell\|url::" src/*.rs` → **0 hits**;
  the builder at `main.rs:172-196` makes **no** `.plugin(...)` call, and capabilities grant no
  shell permission either, so `tauri-plugin-shell` is compiled into the artifact and completely unusable.
  `url` is the same (`reqwest` bundles url, and the source has no `url::` reference).
- Reproducible: `grep -c` as above; `cargo tree` shows plugin-shell and its dependencies being pulled in.
- Impact: build time and artifact size grow for nothing; `tauri-plugin-shell` is a "command execution" class plugin — not registered and not used,
  but left in the dependency table it means that anyone later writing `.plugin(tauri_plugin_shell::init())` instantly expands the attack surface.
- Recommendation: delete these three dependencies (if shell is planned, state the purpose in a README/Cargo.toml comment).

---

## Areas checked and clean (confirmed by measurement this round)

1. **22/22 commands identical across all three platforms**: 22 match branches in `netease.rs`
   (status / login_qr_key / login_qr_check / logout / search / song_detail / song_url / lyric /
   playlist / playlist_tracks / toplist / recommend / likelist / like / user_playlist /
   personalized / hot_search / heart_mode / simi_song / comment_add / comments / personal_fm),
   **exactly the same set** as the 22 `case`s in `NeteaseClient.java` and the 22 `case`s in `server.js` (compared by script).
   Incidentally: the "20 commands" in the docs is an old number (README:159, netease.rs:6,200, CHANGELOG:29,80 all say 20,
   the real number is 22, the extra 2 being QR login first used on desktop) — a small documentation error, worth fixing in passing, not filed as an item.
2. **The three weapi constants are consistent across platforms**: after script extraction and concatenation `MODULUS_HEX` = 256 hex characters, character-for-character the same as
   `Weapi.java:35-38` (`True`); `IV`/`PRESET_KEY`/`EXPONENT=65537`/`MOD_BYTES=128`
   agree across all three platforms (same in `server.js:84-90`). The double-layer AES + textbook RSA operation order, `reverse(secret)`,
   left zero-padding, and the fixed 256-hex output are semantically equivalent to Java's `Weapi.rsaNoPadding`.
3. **`url_encode` matches Java's `URLEncoder.encode(s,"UTF-8")`**: it keeps
   `A-Za-z0-9.-*_`, space→`+`, and everything else as uppercase UTF-8 `%XX` (`weapi.rs:105-117`);
   the tests cover `中 → %E4%B8%AD` and `a+b → a%2Bb`.
4. **`cargo fmt --check` passes**: locally `rustfmt --edition 2021 --check src/*.rs` → rc=0, no output
   (CI's `cargo fmt --all -- --check` should be green too).
5. **The path whitelist does block traversal at the production-implementation level**: `netease.rs:104-118` rejects the empty string/`..`/non-whitelisted characters;
   the id in `comments`/`comment_add` is forced to be purely numeric before the path is assembled (`:457`, `:477`).
   (The problem is that the tests do not cover production, see DES-03; the production implementation itself is correct.)
6. **`bridge.js` injection/ordering and idempotency**: `build-frontend.sh:59-64` has an `if 'src="bridge.js"' in html`
   guard, and the injection point is before `js/version.js` (`ANCHOR` defined at `:50`); consistent with the team lead's conclusion.
7. **Window label and capability agree** (already confirmed by the team lead, recorded only): `tauri.conf.json` writes no label →
   it defaults to `"main"`; `capabilities/default.json:5` has `"windows": ["main"]`; `main.rs:132` matches.
8. **`__TAURI__.window.getCurrentWindow` really exists** (settling one of my suspicions): in the local tauri 2.12.7
   `scripts/bundle.global.js` the tail is `return e.app=…,e.core=g,…,e.window=ye,…; window.__TAURI__=__TAURI_IIFE__;`
   and the bundle contains `getCurrentWindow:le` / `invoke:` / `plugin:window|minimize`.
   So the window-button API path at `bridge.js:240-245` holds.
9. **`internal_toggle_maximize` needs no extra authorization**: `tauri-2.12.7/build.rs:122` has
   `("internal_toggle_maximize", true)` — the `true` in the second column means **it belongs to the default permission set**,
   so the comment at `bridge.js:231-233` "double-click maximize is handled by Tauri's internal script" holds at the permission level.
10. **"mediaProgress every second makes threads explode" does not hold on desktop**: `bridge.js` has **no** `mediaProgress`,
    and `pushMediaState` (`app/js/app.js:6079-6108`) calling `N.mediaState(...)` is just a local empty function returning false,
    **with no IPC crossing**; the `N.mediaProgress` call throws a TypeError inside `try/catch` and is swallowed (`:6098`).
    The thread count correlates only with the real `netease` call volume (see DES-07).

## Items the team lead already confirmed (accepted, not re-verified)

- `bridge.js:35/46/53` the `pending` table only grows and never deletes (re-checked locally: `grep "pending\." bridge.js` → only
  `:46 set` / `:53 delete`, and the `.then()` success path really has no delete at all) → memory on a long-running app grows monotonically.
- `Cargo.toml:3` is 1.2.3 vs `tauri.conf.json:4` / `version.json` at 1.3.0, and `build-frontend.sh` only syncs the former
  (this round added "why CI cannot catch it": DES-04).
- `desktop-build.yml:351` `curl -o release/...` runs before `mkdir -p release` (`:362`) → rc=23,
  and being wrapped in an `if` it only prints a misleading warning.

## Not verified

1. **`cargo test --lib` could not be run to completion** (not a test failure, an unmet environment): local cargo 1.75.0 fails resolving
   `Cargo.lock`'s `time-macros 0.2.32` (`feature 'edition2024' is required`),
   and it does not even get past the dependency download phase. It was stopped after 7 minutes; installing a ≥1.90 toolchain was not attempted (`rustup` is not installed and it would need the network).
   So "whether the 8 tests actually go red/green" is judged by static reading only (conclusion: they go all green, see DES-02/DES-03).
   Recommend someone with a 1.90+ environment run it once, focusing on verifying the known-answer vector I supplied.
2. **Whether the Actions versions really exist**: the workflow uses `checkout@v7`, `setup-node@v7`,
   `upload-artifact@v7`, `download-artifact@v5`. This machine is offline, so it could not be confirmed whether these majors have been released.
   `build.yml` uses the same batch of versions; if they do not exist, both workflows fail at parse time —
   inferred to exist from the README's "CI verified working", but **not confirmed**.
3. **The real filename of the Tauri NSIS artifact**: `:366` only picks up `*-setup.exe`, relying on Tauri's default naming
   `Ripple_1.3.0_x64-setup.exe`; there is no Windows build locally, so it was not verified.
4. **The exact bytes of `echo`/`Out-File` on Windows**: the BOM conclusion in DES-01(b) rests on PowerShell 5.1's
   `-Encoding utf8` behaviour (PS 7+ has no BOM by default) and was not measured on real Windows; the `\n` point, however, is platform-independent
   and was confirmed by recomputation with equivalent input locally.
5. **Doc/code state drift in the README (not filed as separate items; for the team lead to classify)**:
   - `desktop/README.md:6-10` still says "verification stage / uploads Artifacts only / not into a public Release",
     while the release job at `desktop-build.yml:307-310` already implements "main + dispatch → publish Release",
     and CHANGELOG:84 also says "all three platforms ship together in the same Release" → the README is out of date.
   - `desktop/README.md:106-110` says "QR login not implemented / the UI is left for a separate decision", but
     `app/js/app.js:1446-1470` already implements `chooseLoginMode → startQrLogin`, and on desktop
     `btnLogin` calls it directly (`app/js/app.js:1408-1409`); the whole description at `bridge.js:70-84` is out of date too.
     That is, "the docs say to log in by hand with a cookie" while "QR login already works in the code".
   - `bridge.js:4` says "these 60 lines", `README:52` and `CHANGELOG:23` say "86 lines", the reality is **287 lines**.
   - the cookie path at `desktop/README.md:112-119` is wrong (already escalated to the high item DES-01).
   (These are all doc/implementation inconsistencies; whether they count as defects is for the team lead to decide per the report's wording. I record them as "inconsistencies with source evidence".)
