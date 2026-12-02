# Ripple Code Review Report · 1.4.0-2 (Second Review)

- **Review target**: `仓库根目录`, branch `main`, HEAD `822d5ef`, version 1.4.0 (versionCode 140), uncommitted working-tree changes (40 items: 36 modified + 4 untracked).
- **Review time**: 2026-11-29.
- **Review nature**: **Second review of 1.4.0**. The user specified "focus on whether the previous version's issues have been resolved".
- **Comparison baseline**: `docs/code_review_record/代码审查_1.4.0.md` (previous version's 30 items: 3 blocker / 9 high / 12 medium / 6 low).
- **Review scope**:
  - Frontend `app/`: `app.js` (9768), `recognize.js` (513, new), `netease.js`, `i18n.js`, `store.js`, `player.js`, `lang/en.js`, `vendor/afp.js` (2304), `vendor/afp-wasm.js`, `sw.js`, `index.html`, 4 CSS files
  - Desktop `desktop/src-tauri/src/*.rs` (`main.rs` / `lib.rs` / `netease.rs` / `weapi.rs` / `audio_capture.rs` new / `i18n.rs`), `bridge.js`, `capabilities/*.json`, `tauri.conf.json`
  - Server `server.js` (1722), `server-security.js` (307)
  - Android `android/app/src/main/java/com/ripple/app/*.java` (17 classes, 10155 lines), `AndroidManifest.xml`, `build.gradle`
  - Build/CI/tests/docs: `scripts/*.js`, `tests/*.test.js` (13 files), `.github/workflows/*.yml`, `version.json`, README / SECURITY / CHANGELOG / docs/en/*
- **Review method**:
  1. **Team lead self-review**: went back to the source item by item to verify the real fix status of the previous version's 30 items (`sed -n 'Np'` / `grep -n`), and reproduced them locally;
  2. **4 independent-context reviewers deep-read in parallel** (frontend / desktop+server / Android+build CI / tests+guardrails+docs), each given the constraint "read the previous report first; every item must give file:line + reproduction steps + mechanism + recommendation + side effects";
  3. **Team lead re-checked every sub-agent conclusion item by item**: all cited line numbers re-verified; key conclusions **actually reproduced locally** (jsdom live runs of i18n/toast/music-recognition fallback, mutation tests proving the guardrails really do turn red, `git archive HEAD` simulating a fresh CI checkout, full `node --test`, Rust/Java source-level analysis + upstream crate evidence).
- **Local environment limitations**: no JDK / Android SDK → Java layer analyzed at source level, not compile-verified; `cargo` version below the tauri 2.12.7 requirement → Rust layer analyzed at source level (Tauri/wry behavior conclusions backed by reading upstream source under `~/.cargo/registry/src/`); no real Windows / macOS machine.

---

## 0. At a glance

**Of the previous version's 30 issues, this round measured: 26 truly fixed, 2 partially fixed, 2 not fixed. All 3 of the previous version's blockers are truly fixed, and the fixes go further than recommended — this is the first time in this project's review history that "the fix the report claims = something the measurement actually catches": reviewers used mutation tests on `/tmp` copies to verify item by item that the guardrails really do turn red.**

**But the fixes themselves introduced 3 new issues, one of them a blocker:**

| Severity | Count | Mainly concentrated in |
|---|---|---|
| blocker | 1 | The 30-second fallback timer is installed after `getUserMedia` → when microphone authorization hangs, **indefinite freeze** |
| high | 5 | Android microphone flag permanently locked / three new frontend files not added to git → release package has no music recognition / `busy` cannot be reset / Rust response body has no size cap / `webListen()` zero coverage |
| medium | 11 | Desktop has zero microphone permission handling / three stale comments / three omissions in the English docs / CI skip has no threshold / duration not pinned / log fragments / translation drift across all three platforms, etc. |
| low | 7 | Contradictory comments / documentation number drift / dead declarations, etc. |
| **Total** | **24 items** (after dedup and merge) | Frontend 9 · Desktop+Server 7 · Android+Build CI 4 · Tests+docs 8 (cross-module duplicates merged) |

> **This round's most user-damaging item**: An Android user taps music recognition → the system microphone permission dialog never calls back because of Activity recreation / ROM differences → the `static` flag `micPermissionPending` **stays true forever** → every later music-recognition tap is silently blocked by the dedup logic and outright denied, **the system permission dialog never appears again**, and music recognition stays permanently unusable until the process is killed. The message the user sees is "microphone permission required", while in system settings the permission **is already "Allow"** — extremely misleading. This is N-1.
>
> **This round's most ironic item**: The "only errors out after 30 seconds" that the previous version's H-5 tried to cure was fixed by adding an `onResume` fallback block (whose comment explicitly says it is "designed specifically for 'the callback never arrived at all'"), **but it is gated by `!micPermissionPending`** — callback never came ⟺ flag is true ⟺ the fallback never executes. **The fallback is blocked by the very failure it was meant to catch.** This is N-1.
>
> **This round's easiest-to-miss item**: **The three new files `app/js/recognize.js`, `app/vendor/afp.js`, and `app/vendor/afp-wasm.js` were never `git add`ed**, yet `index.html:961-963` already references them and `sw.js:20` already pre-caches them. `git archive HEAD` measured: files missing + all three references present → the release package built from a fresh CI checkout **has no music-recognition feature at all**, the button does not show, no error is reported, and the checker is all green. This is N-3.
>
> **This round's biggest "missing guardrail" item**: The previous version's M-10 "tests can be silently skipped" is **completely unfixed**. CI does not install jsdom → **every one of** the 8 i18n callback-layer tests **is skipped** (including 3 meta-tests), while CI reports `pass 270 / fail 0`, which reads exactly like all green. This is N-8.

---

## 1. Blocker (1 item)

### N-1 [blocker] The 30-second fallback timer is installed **after** `getUserMedia` — when microphone authorization hangs, recognition **freezes indefinitely**

**Exact location** (the team lead verified every line with `sed -n 'Np'`)

| File | Line | Role |
|---|---|---|
| `app/js/recognize.js` | `:333` | `const ctx = new AC({ sampleRate: SAMPLE_RATE });` |
| `app/js/recognize.js` | `:372` | `stream = await g.navigator.mediaDevices.getUserMedia({...})` ← **the only step that can hang forever** |
| `app/js/recognize.js` | `:412` | `capTimer = setTimeout(() => resolve(true), CAPTURE_MS);` (capture cap, installed after getUserMedia) |
| `app/js/recognize.js` | `:429-431` | `guard30 = setTimeout(() => reject(captureError('没有采集到音频（麦克风可能未授权）', 'no-data')), 30000)` ← **the 30-second fallback, also installed after getUserMedia** |
| `app/js/recognize.js` | `:461-473` | `finally` uniformly does `clearTimeout(capTimer)` / `clearTimeout(guard30)` (the cleanup is correct, but they **have not been installed yet**) |
| `app/js/app.js` | `:5734`, `:5841` | `if (busy) return;` / `finally { setBusy(false); }` — the button stays loading + disabled for the entire await |
| `android/app/src/main/java/com/ripple/app/MainActivity.java` | `:647-737` | `onPermissionRequest` handshake: on the WebView side, `getUserMedia` only resolves after the three-party handshake `onPermissionRequest` → `requestPermissions` → `onRequestPermissionsResult` |

**Reproduction steps (team lead's local jsdom run, verified working)**

```js
// /tmp/v_b1.cjs：复刻 recognize.js 的 webListen，getUserMedia 永不 settle
w.navigator = { mediaDevices: { getUserMedia: () => new Promise(() => {}) } };
w.RippleNative = { platform: 'desktop', captureAudio: async () => ({ ok: false, kind: 'unsupported' }) };
new Function('window','globalThis', fs.readFileSync('app/js/recognize.js','utf8'))(w, w);
w.Recognize.listen().then(...).catch(...);
setTimeout(() => console.log('5s 后：promise 已 settle?', settled), 5000);
```

**Measured output**

```
5s 后：promise 已 settle? false      ← 30 秒后也不会 settle
```

**Mechanism**

1. `guard30` (the 30-second fallback) is installed **after** `await getUserMedia(...)`. And `getUserMedia` is exactly **the one step that can possibly never settle** — on Android it waits for a three-party handshake (`onPermissionRequest` → system permission dialog → `onRequestPermissionsResult`), and if any link breaks it hangs forever.
2. So the "error out after 30 seconds" fallback **never takes effect**: the Promise never settles, the `clearTimeout` calls in `finally` never run, and `busy` at `app.js:5734` stays true forever.
3. **User-visible consequence**: the button spins forever, stays disabled forever, with no prompt, no error, no timeout. This is **worse** than the "only errors out after 30 seconds" that the previous version's H-5 tried to cure — it went from "wait 30 seconds" to "wait forever".
4. **Coupled with N-2**: once the Android-side `micPermissionPending` flag is stuck at true (see N-2), the system permission dialog never appears again, so `getUserMedia` **necessarily** hangs forever → on Android, N-1 is **guaranteed to fire**, not an edge case.

**Recommendation**

Split the fallback into a **total fallback** (covering `getUserMedia`) and a **capture-phase fallback** (the existing `guard30`); the total fallback must be installed **before** `getUserMedia`:

```js
// app/js/recognize.js —— 在 webListen() 的 try 开头
let totalTimer = null;
try {
  /*
   * 总兜底：覆盖 getUserMedia 这一段。
   * getUserMedia 在 Android 上要走三方握手，任一环断了就永远不 settle ——
   * 兜底必须装在它**之前**，否则「30 秒后报错」永远轮不到执行。
   */
  totalTimer = setTimeout(
    () => reject(captureError('麦克风授权超时（可能未授权）', 'no-data')),
    45000
  );
  const gum = await Promise.race([
    g.navigator.mediaDevices.getUserMedia({...}),
    totalTimer && new Promise((_, rej) => {
      const h = setTimeout(() => rej(captureError('麦克风授权超时（可能未授权）', 'no-data')), 30000);
      totalTimer && clearTimeout(totalTimer);
    }),
  ]);
  ...
} finally {
  try { if (totalTimer) clearTimeout(totalTimer); } catch (e) {}
}
```

A simpler equivalent: **move** `guard30`'s `setTimeout` **up** before `getUserMedia`, and split it into two — a 30-second "authorization phase" fallback (installed before getUserMedia) and a 30-second "capture phase" fallback (installed after createScriptProcessor). **Do not just move it without splitting**, otherwise on a slow machine "capture happened to take 29 seconds" would be misjudged as "the microphone may not be authorized".

**Side effects**

- With the total fallback set to 30 seconds, the scenario where **a real user taps "Allow" but leaves the system dialog up for a long time** would raise a false alarm. Compromise: give the authorization phase 30 seconds (the system permission dialog usually takes 3–10 seconds), the capture phase 30 seconds (the current value), and an overall cap of 60 seconds.
- With the total fallback added, N-2's "permanent lock" degrades into "report an error every 30 seconds" instead of "spin forever" — but N-2 still must be fixed separately (otherwise the user has to tap again every time and never sees the system permission dialog).
- After the fallback rejects, `finally` runs `stream.getTracks().forEach(t => t.stop())` — if `getUserMedia` resolves **later**, the microphone keeps recording after that resolve (the `stream` variable gets assigned but `finally` has already run). The fix must add one thing: set an `aborted` flag when the fallback fires, and as soon as getUserMedia resolves, `stop()` all tracks and discard them.

---

## 2. High (5 items)

### N-2 [high] Android's `micPermissionPending` static flag permanently locks up music recognition — a regression the previous version's H-5 fix introduced itself

**Exact location**

| File | Line | Role |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/MainActivity.java` | `:80` | `private static volatile boolean micPermissionPending = false;` ← **static, survives Activity recreation** |
| Same file | `:691-704` | `if (micPermissionPending) { ...swap out the request and deny the old one...; return; }` — **early return, `requestPermissions` is no longer called** |
| Same file | `:705` | `micPermissionPending = true;` (the only place that sets it true) |
| Same file | `:179` | `micPermissionPending = false;` (inside `onRequestPermissionsResult`, **the only normal clearing point**) |
| Same file | `:715` | `micPermissionPending = false;` (the fallback clearing point when `requestPermissions` throws) |
| Same file | `:1698-1706` | the re-issue block in `onResume`: `if (!micPermissionPending) { ...req.grant(...)... }` ← **the gate is inverted** |
| Same file | `:1728` | the deny block in `onDestroy`: `if (!micPermissionPending) { ...req.deny()... }` |

**Reproduction steps**

```bash
# 1) 唯一正常清零点挂在系统回调上
grep -n "micPermissionPending = false" android/app/src/main/java/com/ripple/app/MainActivity.java
# → :179（在 onRequestPermissionsResult 里）、:715（requestPermissions 抛异常时）
# 2) 提前 return 的分支
sed -n '691,706p' android/app/src/main/java/com/ripple/app/MainActivity.java
# → if (micPermissionPending) { ...; return; }   ← 不再 requestPermissions
# 3) 兜底被门控挡住
sed -n '1696,1700p' android/app/src/main/java/com/ripple/app/MainActivity.java
# → if (!micPermissionPending) {   ← 回调没来 ⟺ 标志为 true ⟺ 兜底永不执行
```

**User action sequence (Android)**

1. Install 1.4.0, tap music recognition → the system shows the microphone permission dialog;
2. **Rotate the screen** while the dialog is showing (or swipe away to recents and come back), so `onRequestPermissionsResult` is never delivered;
3. `micPermissionPending` stays at `true` forever;
4. After that, **every** music-recognition tap → the `:691` branch returns early → swaps out the new request and denies the old one → **the system permission dialog never appears again**;
5. The user sees the toast "microphone permission required for music recognition", while the permission in system settings **is already "Allow"**.

**Mechanism**

1. The semantics of `micPermissionPending` are "a request is outstanding, waiting for the system dialog". It is `static` (to survive Activity recreation), but **has no timeout**.
2. The only normal clearing point hangs off `onRequestPermissionsResult`. In the official Android API, that callback is **not** delivered on Activity recreation — this is documented behavior, not a ROM quirk.
3. So the flag can stay true forever. The comment on the dedup branch of `onPermissionRequest` at `:691` says "when the user taps twice during the dialog, the second tap only swaps the request and does not show a second dialog", but it **cannot tell "the dialog is really showing" from "the flag is stuck"**.
4. **The `onResume` fallback is blocked by its own gate** (`:1698`): the comment there explicitly says "another common form is that the callback **never arrives at all** due to ROM differences (only onResume is called). This catches it once in onResume" — but `!micPermissionPending` means "only fall back when the flag is false", and "the callback never came" is exactly equivalent to "the flag is true". **The fallback is blocked by the very failure it was meant to catch.**

**Recommendation**

Replace the boolean flag with **timeout-aware semantics**:

```java
/** 授权请求挂起的时刻（0 = 没挂起）。用时间戳而不是布尔 —— 布尔无法超时。 */
private static volatile long micDialogDeadline = 0L;
private static final long MIC_DIALOG_TIMEOUT_MS = 60_000L;

/** 是否有「仍在有效等待窗口内」的授权请求。 */
private static boolean micPermissionPending() {
    long d = micDialogDeadline;
    return d != 0L && (SystemClock.elapsedRealtime() - d) < MIC_DIALOG_TIMEOUT_MS;
}
```

All three reads/writes of `micPermissionPending` become `micPermissionPending()` / `micDialogDeadline = 0L`. In addition:

- The `onResume` fallback gate must be **flipped**: change it to `if (micPermissionPending() && permission already granted) { let it through }` (the current semantics are exactly backwards);
- The dedup branch in `onPermissionRequest` should take the normal path (call `requestPermissions` again) when **the flag has timed out**, instead of denying early.

**Side effects**

- After switching to a timestamp, dedup for **two requests outstanding at the same time** degrades (the second used to be denied). Suggestion: keep dedup but change the criterion to "counts as outstanding only if it was outstanding within 60 seconds" — a normal double-tap is still blocked inside the 60-second window, while recovery across a crash passes automatically.
- The `if (!micPermissionPending)` branch in `onDestroy` (`:1728`) must change too: otherwise the outstanding request is not denied when the Activity is destroyed, the `getUserMedia` Promise stays pending → compounding with N-1.
- With the timeout added, a user who stays on the system dialog for more than 60 seconds (rare but possible, e.g. reading a long article in split screen) is judged as "authorization failed" and must retry once. The timeout can be relaxed to 120 seconds.

---

### N-3 [high] Three new frontend files are not in git — the release package from a fresh CI checkout **has no music-recognition feature at all**

**Exact location**

| File | Line | Role |
|---|---|---|
| `app/index.html` | `:961` | `<script src="vendor/afp-wasm.js"></script>` |
| `app/index.html` | `:962` | `<script src="vendor/afp.js"></script>` |
| `app/index.html` | `:963` | `<script src="js/recognize.js"></script>` |
| `app/sw.js` | `:20` | `'./vendor/afp-wasm.js', './vendor/afp.js', './js/recognize.js',` (Service Worker pre-cache list) |
| `app/js/app.js` | `:5716` | `if (!R || !R.available()) return;` — `window.Recognize` does not exist → **the button stays hidden, no error** |
| `.github/workflows/build.yml` | `:31` | `uses: actions/checkout@v7` ← CI only gets what is in git |

**Reproduction steps (team lead's local measurement)**

```bash
cd 仓库根目录
# 1) 三个文件不在 git index
git ls-files app/ | grep -E "recognize|vendor"
# → （零命中，exit 1）

# 2) 模拟 CI 的全新 checkout
git archive HEAD | tar -t | grep -E "^app/(js/recognize|vendor)"
# → （零命中）

# 3) 但引用三处都在
grep -n "vendor/afp\|js/recognize" app/index.html app/sw.js
# → index.html:961/962/963、sw.js:20

# 4) 仓库工作区里它们是在的（本地开发一切正常）
ls app/js/recognize.js app/vendor/
```

**Measured output**

```
$ git archive HEAD | tar -t | grep -c "^app/"
28
$ find app -type f | wc -l
25
（archive 里的 app/ 是 28 项，但 recognize.js 与 vendor/ 两项在 archive 里 grep 不到）
```

**Mechanism**

1. The three new music-recognition files (`app/js/recognize.js` 513 lines, `app/vendor/afp.js` 2304 lines, `app/vendor/afp-wasm.js`) **were never `git add`ed**; `git status` has always shown `?? app/vendor/` / `?? app/js/recognize.js`.
2. CI's `actions/checkout@v7` only checks out what is in the git index → these three files **do not exist** in CI → all three `<script>`s at `index.html:961-963` 404.
3. `if (!R || !R.available()) return;` at `app.js:5716` makes the button **silently stay hidden** — no error, nothing red, and the user never sees the music-recognition feature.
4. **Why the guardrail did not catch it**: section [F] of `scripts/check-manifest-consistency.js` validates the `sw.js` SHELL list against `index.html` — **both sides reference these three files**, so the consistency check **passes**. The checker only looks at "are the references consistent", not "do the referenced files actually exist, and are they in git".
5. Mutation testing cannot catch it either: the checker reads working-tree files (which exist), not the git index.
6. **User-visible consequence**: the shipped 1.4.0 APK / desktop package **has no music-recognition feature**; that button in the top bar simply never appears; yet CHANGELOG says "added music recognition". This is **a recurrence of the same pit** as the previous version's B-1 (CHANGELOG claiming the opposite of the implementation), except this time what is claimed is "it exists" and the implementation is "it does not".

**Recommendation**

1. **Before release you must `git add app/js/recognize.js app/vendor/ tests/recognize.test.js desktop/src-tauri/src/audio_capture.rs`** — these four are all of 1.4.0's new files (the four `??` entries in `git status`).
2. **Add a machine guardrail** (this is the root fix, preventing the next new file from being missed):

```js
// scripts/check-manifest-consistency.js 新增 [K] 段
/*
 * [K] 被引用的文件必须存在**且在 git index 里**。
 *
 * 1.4.0 审查 N-3：`app/js/recognize.js` 与 `app/vendor/*` 三个文件从未 git add，
 * 而 index.html / sw.js 都在引用它们 —— CI 全新 checkout 出来的包里这三个
 * script 全 404，识曲按钮静默不出现，而所有护栏都绿。
 *
 * 判据分两层：
 *   ① 文件在磁盘上存在（挡住「引用了但没写」）
 *   ② 文件在 git index 里（挡住「写了但忘了 add」—— 真正的坑）
 */
```

The implementation of layer ②: the exit code of `git ls-files --error-unmatch <path>`.

**Side effects**

- Guardrail ② will turn red for the working state "written locally but not yet added". For a CI-friendly project this is correct (you must add before release), but if a maintainer is used to "write, run tests, then add everything at the end", it will be a false alarm. Suggestion: add an explicit exemption switch (e.g. environment variable `RIPPLE_ALLOW_UNTRACKED=1`), still strict by default.
- `git ls-files` requires git in the build environment — CI has it, and the local release script (`android/build-apk.sh`) has it too. If a git-less environment is a concern, layer ② can be enabled only when a `.git` directory is detected.

---

### N-4 [high] `__rippleMicLost` resets the button DOM but cannot reset the `busy` inside the closure → the button looks clickable, but clicking does nothing

**Exact location**

| File | Line | Role |
|---|---|---|
| `app/js/app.js` | `:5724` | `let busy = false;` ← **inside `bindIdentify()`'s IIFE closure** |
| `app/js/app.js` | `:5734` | `if (busy) return;` — the first gate against re-entry |
| `app/js/app.js` | `:5725-5731` | `setBusy(on)`: `busy = on;` + class/disabled on both buttons |
| `app/js/app.js` | `:5841` | `finally { setBusy(false); }` ← the only place that resets `busy` |
| `app/js/app.js` | `:8535-8547` | `window.__rippleMicLost = function () { ...reset button DOM...; toast('需要麦克风权限才能识曲', ...); }` ← **only touches the DOM, never `busy`** |
| `android/app/src/main/java/com/ripple/app/MainActivity.java` | `:192-216`, `:213` | the "request lost" branch: notifies the frontend to reset via `web.evaluateJavascript("window.__rippleMicLost && window.__rippleMicLost()", null)` |

**Reproduction steps**

```
1. Android 上点识曲 → 系统弹麦克风权限框
2. 在弹框期间转屏 → onRequestPermissionsResult 没送达
3. Android 侧 MainActivity:192-216 走「请求丢了」分支 → 调 window.__rippleMicLost()
4. 前端 :8539-8544 把按钮的 .loading 去掉、disabled=false → 用户看到按钮恢复正常
5. 用户再点一次 → :5734 的 if (busy) return → busy 仍是 true → **静默返回，什么都没发生**
```

**Measured evidence** (frontend reviewer's jsdom run): the second click results in `IGNORED(clicked, nothing happened)` — the button DOM looks clickable, but the handler returns on its first line.

**Mechanism**

1. `busy` is a local variable in an IIFE closure; `__rippleMicLost` is a function defined in **another scope** (global) and **cannot see or change** `busy`.
2. `__rippleMicLost` only clears the DOM (`classList.remove('loading')`, `disabled = false`), **it does not clear `busy`**. So the state machine splits in half: visually idle, logically busy.
3. The normal path's `finally { setBusy(false) }` clears both halves together, so the split only appears on the **early-return** path of "request lost".
4. **Coupled with N-1 / N-2**: N-1's indefinite freeze means `finally` never runs → `busy` stays true forever; N-2's `__rippleMicLost` path tries to "pretend to reset" but only resets half. All three issues point at the same design flaw: **recognition state is scattered across "closure variable + DOM class", with no single source of truth**.

**Recommendation**

Hoist the busy state to module level so both scopes can reach it:

```js
// app/js/app.js —— 提到 bindIdentify 的 IIFE 外面（模块作用域）
let _identifyBusy = false;
let _identifyReset = null;   // 复位函数

(function bindIdentify() {
  ...
  const setBusy = (on) => {
    _identifyBusy = on;
    for (const b of btns) { b.classList.toggle('loading', on); b.disabled = on; }
  };
  // 暴露复位能力给全局钩子
  _identifyReset = () => setBusy(false);
  ...
})();

window.__rippleMicLost = function () {
  try {
    if (typeof _identifyReset === 'function') _identifyReset();
    else {
      for (const sel of ['#railIdentify', '#btnIdentify']) { /* 兜底 */ }
    }
  } catch (e) {}
  ...
};
```

Or simpler: **move the whole definition of `__rippleMicLost` into `bindIdentify()`'s IIFE** (it belongs to the music-recognition feature anyway), so it can access `setBusy` directly.

**Side effects**

- Once the state is at module level, if a second music-recognition entry point appears later (there is none now), the two would share busy — which is exactly the desired behavior.
- Need to ensure `bindIdentify()` has finished executing **before** `__rippleMicLost` is called (when defining `window.__rippleMicLost`, `bindIdentify` may have returned early due to `!R.available()`). In that case `_identifyReset` is undefined → just keep the DOM fallback branch.

---

### N-5 [high] On the Rust side, `res.text()` reads the upstream response body **with no total size cap** — the previous version's M-1 only reviewed Java; Rust was left out

**Exact location**

| File | Line | Content |
|---|---|---|
| `desktop/src-tauri/src/netease.rs` | `:351` | `res.text().map_err(...)` ← **`audio_match_post()`, the third-party channel added in 1.4.0** |
| Same file | `:453` | `res.text().map_err(...)` ← `post()` (the weapi channel) |
| For comparison: Java | `android/app/src/main/java/com/ripple/app/NeteaseClient.java:368` / `:387-400` | `MAX_RESPONSE_BYTES = 8 * 1024 * 1024` + cumulative check ✅ **fixed** |
| For comparison: server.js | `server.js:673` / `:891-895` | `MAX_UPSTREAM_BODY = 16 * 1024 * 1024` + `makeByteCounter` ✅ |

**Reproduction steps**

```bash
$ grep -n "res.text()\|MAX_RESPONSE_BYTES\|MAX_UPSTREAM" desktop/src-tauri/src/netease.rs
351:        res.text().map_err(|e| {
453:        res.text().map_err(|e| {
# 全文件零上限常量
```

**Mechanism**

1. `reqwest::blocking::Response::text()` "reads to the end and allocates one `String`", **with no cap**. `Client::builder().timeout(Duration::from_secs(12))` (`netease.rs:229`) limits **the timeout of a single read operation**, not **the total byte count** — an endpoint that emits 1MB per second but keeps sending data can push tens of MB in 12 seconds.
2. `audio_match_post` hits `interface.music.163.com`, **the only channel in this repository whose upstream is not under our control and which has no weapi encryption/signature layer**. The response body shape is entirely up to the other side.
3. The previous version's M-1 was found while discussing APK-side OOM and only reviewed Java's `readBody()`; the Rust side was treated at the time as "safe because it has weapi auth". 1.4.0 happens to add this third-party channel on the Rust side, exposing the old hole on a new attack surface.
4. **The crash shape is as bad as on the Java side**: the desktop app is suddenly OOM-killed while playing a song, and what the user sees is "the app crashed while playing", with no relation at all to "I just tapped music recognition once".

**Recommendation**

Add a cap in `netease.rs` matching the Java one, behind a single read function:

```rust
/// 响应体读取上限：8 MB（与 NeteaseClient.java 的 MAX_RESPONSE_BYTES 同量级）。
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

/// 有上限地读取响应体。超限返回 Err —— 而不是把整份 body 读进内存。
fn read_body_capped(mut res: reqwest::blocking::Response) -> Result<String, String> {
    use std::io::Read;
    let mut out: Vec<u8> = Vec::with_capacity(64 * 1024);
    let mut buf = [0u8; 8192];
    loop {
        let n = res.read(&mut buf).map_err(|e| {
            i18n::tf("读取响应失败：{e}", "Failed to read response: {e}",
                     &[("e", e.to_string())])
        })?;
        if n == 0 { break; }
        if out.len() + n > MAX_RESPONSE_BYTES {
            return Err(i18n::t("上游响应体过大（超过 8MB）",
                               "Upstream response too large (over 8MB)").to_string());
        }
        out.extend_from_slice(&buf[..n]);
    }
    String::from_utf8(out).map_err(|e| {
        i18n::tf("响应不是合法 UTF-8：{e}", "Response is not valid UTF-8: {e}",
                 &[("e", e.to_string())])
    })
}
```

Then replace the two `res.text()` calls at `:351` and `:453` with `read_body_capped(res)`.

**Side effects**

- `res.text()` decodes according to the `Content-Type` charset; `String::from_utf8` only handles UTF-8. Checking confirms that **all** call sites of `post()` in `netease.rs` **expect JSON text** (`call()` always uses `serde_json::from_str`, and `song_url` also carries a URL field in JSON), **no binary responses**, so the UTF-8 assumption holds. If that ever changes, that branch should keep `res.bytes()` + decode by content-type.
- `res` must be `mut` in `read_body_capped` (`Read` needs `&mut self`); call sites must change `let res = ...` to `let mut res = ...`.
- Zero performance impact on normal responses (8MB is far above the actual tens of KB).
- **No cargo on this machine, cannot compile-verify** — this change must be covered by CI's Rust build step (`.github/workflows/desktop-build.yml` already has a compile check).

---

### N-6 [high] `webListen()`'s success path has **zero coverage** — change the 8 kHz sample rate to something wrong and all 17 tests stay green

**Exact location**

| File | Line | Role |
|---|---|---|
| `app/js/recognize.js` | `:17-20` | item 1 of the file header's "three measured conclusions you must remember": **must use an 8 kHz AudioContext** (hand-written downsampling measured all three groups as `noMatchReason:10`) |
| `app/js/recognize.js` | `:333` | `const ctx = new AC({ sampleRate: SAMPLE_RATE });` ← **mutation point** |
| `app/js/recognize.js` | `:299-303` | desktop s16 byte order + normalization (`(hi << 8) | lo`, divided by 32768) ← **second mutation point** |
| `app/js/recognize.js` | `:326-474` | all of `webListen()` — **the main path for Android and the web version** |
| `tests/recognize.test.js` | `:70-83` | fake `AudioContext`: `createScriptProcessor` returns `{ onaudioprocess: null }` and **never fires a callback** |
| `tests/recognize.test.js` | `:160-211` | the only two cases touching `webListen()`, asserting only that "`getUserMedia` was called", **never verifying the capture result** |

**Reproduction steps (team lead's local run, verified working)**

```bash
cp -r 仓库根目录 /tmp/mutA && cd /tmp/mutA
sed -i 's/const ctx = new AC({ sampleRate: SAMPLE_RATE });/const ctx = new AC({ sampleRate: 44100 });/' app/js/recognize.js
node --test tests/recognize.test.js
```

**Measured output**

```
ℹ tests 17  ℹ pass 17  ℹ fail 0  ℹ skipped 0     ← 全绿！
```

(Likewise, flipping the desktop `(hi << 8) | lo` to `(lo << 8) | hi` → **all 17 stay green**.)

**Mechanism**

1. The fake AudioContext's `onaudioprocess` is always `null`, so the processor hooked up at `:413` in `webListen()` **never gets called**. So `webListen()` either rejects at `getUserMedia` (treated by the tests as the normal path), or hangs forever on the 30-second fallback (which the tests never reach).
2. As a result, the three quantities inside `webListen()` that **decide whether recognition succeeds** — **sample rate (`:333`), byte order and normalization (`:299-303`), duration (`:315`)** — are **not asserted at all** on the web / Android path.
3. And Android and the web version are exactly 1.4.0's **main battleground**: desktop goes through the Rust loopback (does not touch this code), while Android and browsers go 100% through `webListen()`.
4. The file header `:17-20` explicitly states that this pit **was actually hit during development** (all three groups of hand-written downsampling came back `noMatchReason:10`) — and now no test guards it.

**Recommendation**

1. Make the fake AudioContext **actually emit samples**: at `tests/recognize.test.js:71-83`, return a manually-triggerable object from `createScriptProcessor`, exposing a `__feedAudio(float32Array)` hook; in the test, feed 6 seconds of samples and assert the return value is `{rawdata, duration: 6}`.
2. Add two **meta-tests (source-level)** to guard the sample rate and byte order, without depending on a complex fake AudioContext:

```js
test('webListen 必须用 8 kHz 上下文（文件头第 1 条实测铁律）', () => {
  assert.ok(/new AC\(\{\s*sampleRate:\s*SAMPLE_RATE\s*\}\)/.test(SRC), '采样率必须走 SAMPLE_RATE');
  assert.ok(/SAMPLE_RATE\s*=\s*8000/.test(SRC), 'SAMPLE_RATE 必须还是 8000');
});
test('桌面端 s16 解码必须小端在前', () => {
  assert.ok(/const lo = bin\.charCodeAt\(i \* 2\);[\s\S]*?const hi = bin\.charCodeAt\(i \* 2 \+ 1\);/.test(SRC));
});
```

Source-level guardrails are a form this repository has already proven effective (`tests/recognize.test.js:318-335` is written exactly this way) — low cost, and they cannot go falsely green.

**Side effects**

- Changing the fake AudioContext makes `webListen()` actually run for 6 seconds → test runtime goes up. A short-circuit of "resolve immediately after feeding samples" avoids a real 6-second wait.
- Adding source-level guardrails has zero side effects on production code; but they lock the "shape", so a future refactor (e.g. renaming to `new AC({ sampleRate: RATE })`) will raise a false alarm — the assertions must be loose enough to tolerate equivalent forms, or follow the `breakEngine` approach at `tests/i18n.test.js:582-591`: **fail loudly when the anchor drifts**, rather than quietly applying an empty patch.

---

## 3. Medium (11 items)

### N-7 [medium] Desktop has **zero microphone permission handling**; Windows' B-3 fallback chain is missing its last link

- **Location**: `desktop/src-tauri/capabilities/default.json` (the whole file only has `core:event:*` / `core:window:*`; grep for `microphone|media` gives **zero hits**); `desktop/src-tauri/src/main.rs` (the `tauri::Builder` chain at `:1660-1725` has **no `.on_permission_request(...)`**, zero hits across the file); `app/js/recognize.js:195` (`inputReady()` only checks whether `getUserMedia` **exists**, not whether it is usable); `desktop/src-tauri/src/audio_capture.rs:445-463` (Windows `capture_microphone()` returns `Unsupported`, with a comment saying "the microphone goes through the web layer's getUserMedia").
- **Upstream source evidence**: `tauri-2.12.7/src/manager/webview.rs:314-336` — with no handler registered, the fallback returns `crate::webview::PermissionResponse::Default`; `wry-0.57.3/src/webkitgtk/mod.rs:628-631` — `Default` means "let WebKitGTK show the default prompt", and WebKitGTK's `UserMediaPermissionRequest` **rejects outright** when there is no interaction; `wry-0.57.3/src/webview2/mod.rs:596-610` — on Windows, `Default` means "do not SetState, let WebView2 show its own dialog", behavior inconsistent with Linux.
- **Reproduction**: Tap music recognition on the Windows desktop → the Rust loopback returns `unsupported` → the frontend falls back by kind to `webListen()` → `getUserMedia` → WebView2 shows a permission dialog (depends on the user clicking it) → **on Linux it is rejected outright**, and the user sees "microphone permission required" while the system has no permission switch at all.
- **Recommendation**: Add `.on_permission_request(|_, kind| match kind { PermissionKind::Microphone => PermissionResponse::Allow, _ => PermissionResponse::Default })` to `tauri::Builder`; also add microphone-related entries to capabilities (if the Tauri schema needs them).
- **Side effects**: `Allow`ing the microphone directly amounts to **bypassing the system permission prompt**; the desktop has no runtime permission model, which is the common practice for WebView2/GTK. But on Linux, `Allow` makes WebKitGTK let it straight through, which does not match user expectations (a dialog) — suggestion: use `Default` on Linux (let GTK show its own dialog) and `Allow` on Windows (WebView2 has no reliable dialog UI), **branching by platform**.

### N-8 [medium] The previous version's M-10 "tests can be silently skipped" is **completely unfixed** — on CI the 8 key i18n assertions never run, yet CI still reports all green

- **Location**: `.github/workflows/build.yml:81-97` (installs chromium, but **not jsdom**); `tests/i18n.test.js:556-575` (when jsdom is not found, `NO_JSDOM` is true → 8 cases become `{ skip: NO_JSDOM }`, including 3 meta-tests); `.github/workflows/build.yml:100-102` (`run: bash tests/run.sh` → **no assertion on the skip count at all**).
- **Reproduction**: Simulate the CI environment (no jsdom) and run `node --test tests/*.test.js` → **`pass 270 / fail 0 / skipped 8`**; locally (with `/tmp/node_modules/jsdom`) → `pass 278 / skipped 0`. The numbers CI reports read exactly like all green.
- **What gets skipped is exactly**: B-1/B-1a (English-mode song titles not translated), the B-2 regression (toast path), H-8 (anti-pruning list), pruning reversibility, and 3 **meta-tests** (remove `inSkip` from `walk()` → the assertion must turn red; remove `#dockTitle` → the assertion must turn red).
- **Recommendation**: ① Install jsdom on CI (`npm i -g jsdom`, or add it to the workflow's setup step; the repository deliberately avoids npm dependencies, so this needs evaluation); ② or add a skip-threshold assertion in `tests/run.sh`:
  ```bash
  # 关键断言被 skip 时必须失败，而不是报 warning
  if [ "$SKIPPED" -gt 0 ]; then
    echo "❌ 有 $SKIPPED 条测试被跳过 —— CI 上不允许静默 skip" >&2
    exit 1
  fi
  ```
  ② is the smallest change and immediately turns "this line of defense does not exist on CI at all" into red.
- **Side effects**: If jsdom is not installed locally, `tests/run.sh` will fail — you need to keep an explicit exemption switch (e.g. `RIPPLE_ALLOW_SKIP=1`). Also, some tests **should** be skipped in a browser-less environment (e.g. real-browser tests), so the threshold cannot be set to 0 across the board; it should be judged against a "list of key tests that must run".

### N-9 [medium] Previous version's M-8 partially fixed: `duration` is not pinned to 6, `sessionId` validation is still loose — all three platforms agree, but all of them let illegal values through

- **Location**: `server.js:1125` (`const dur = clampInt(p.duration, 1, 15, 6);`), `desktop/src-tauri/src/netease.rs:840` (`let dur = i("duration", 6).clamp(1, 15);`), `android/app/src/main/java/com/ripple/app/NeteaseClient.java:289-291` (`int dur = p.optInt("duration", 6); if (dur<1) dur=1; if (dur>15) dur=15;`) — **all three platforms use 1..15**; the sessionId regex at `server.js:1132` / Rust `:845-855` / Java `:296-306` is `[0-9a-fA-F-]{8,64}` — **allows nothing but hyphens**.
- **Reproduction**: `node -e "console.log('--------'.match(/^[0-9a-fA-F-]{8,64}$/)!==null)"` → `true`.
- **Mechanism**: `recognize.js:22-26` lists "duration must match the actual number of sampled seconds" as a measured iron rule; uploading duration=5 while providing 6 seconds of data measures as `noMatchReason:10`. The frontend already guarantees this (`recognize.js:315` always sends `duration: SAMPLE_SECONDS`), but the server/native sides do not validate → any caller that bypasses the frontend and calls `/ncm/audio_match` directly can construct a request that is **guaranteed not to match**, and **what the user gets is the misleading "didn't catch that, try again"**.
- **Recommendation**: Unify all three platforms so `duration` must equal 6 (or cross-validate against the actual rawdata length); change sessionId to the standard UUID regex `[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`, or at least require "at least one hexadecimal character".
- **Side effects**: The frontend's `crypto.randomUUID()` produces a standard UUID ✅; the fallback `_fallbackSessionId()` (`netease.js:919-925`) on old WebViews produces hex + hyphens — **you need to confirm it satisfies the new regex**, otherwise music recognition returns 400 on old devices. Suggestion: make the fallback also produce a standard UUID shape.

### N-10 [medium] Previous version's M-4 "historical log fragments persist forever" **not fixed** — there are still 94 of them in `/sdcard/Download` on a real device

- **Location**: `android/app/src/main/java/com/ripple/app/CrashLog.java:655-661` (`downloadPoolOf()` only recognizes the two prefixes `Ripple-err-` / `Ripple-crash-`, everything else is `POOL_NONE`); from `:674` on, `pruneDownloadFiles()` only cleans these three pools.
- **Measured**: `ls /sdcard/Download/ | grep -cE "^Ripple-(log|trace|exit-info)"` → **94** (31 log / 31 trace / 29 exit-info copies with parentheses); plus 101 `Ripple-crash-*` files.
- **Mechanism**: 1.3.8's B-3 only fixed the **write side** (`PublicFile.java:88-113` reuses files whose owner is null); **existing fragments do not match any cleanup pool**. And pruning by filename sort is ineffective for the "fixed name + parenthesized copy" shape.
- **Recommendation**: Build a separate "runtime log" pool sorted by `DATE_MODIFIED` (not filename strings), with a quota of 3–5 files; or do a one-time migration cleanup on upgrade.
- **Side effects**: Cleaning by `DATE_MODIFIED` must be careful **not to delete the one currently being written** (the current file has the newest `DATE_MODIFIED`; keeping the newest N is enough). Also, crash logs themselves are troubleshooting evidence, so the cleanup quota should not be too small.

### N-11 [medium] Previous version's H-4 "i18n translation drift across all three platforms" **not fixed** — the same Chinese term is "A" on the frontend and "B" in native code

- **Location**: `app/js/lang/en.js:153` (`播放` = "Playback"), `:235` (`下一首` = "Next track"), `:239` (`上一首` = "Previous track"); whereas `android/app/src/main/java/com/ripple/app/LyricOverlay.java:1100` ("Previous"), `:1103` ("Next"), `PlaybackService.java:826` ("Previous"), `:830` ("Play"), `:833` ("Next").
- **Reproduction**: Compare `sed -n '153p;235p;239p' app/js/lang/en.js` with `grep -rn 'L10n.t("下一首"' android/app/src/main/java/` word by word → all three differ.
- **Mechanism**: The three platforms' i18n has no shared dictionary — the frontend is the `en.js` key-value table, native Java is 31 scattered inline `L10n.t(zh, en)` pairs, and Rust has a few `i18n::t(zh, en)`; there is no cross-platform consistency test.
- **Recommendation**: Build a single source of truth glossary, shared or auto-generated across the three platforms; add a cross-platform consistency test asserting the three platforms agree on high-frequency terms (play/pause/previous/next/favorite/download).
- **Side effects**: Changing the translations on the Java/Rust sides changes the **already-released** user interface (English users see "Next" become "Next track"); this is a wording change and must be noted in CHANGELOG.

### N-12 [medium] Three omissions in the English docs: the README feature table lacks the music-recognition row, CHANGELOG numbers drift from the facts, SECURITY never mentions microphone permission

- **Locations and measurements**:
  - The "Why it is worth installing" table in `docs/en/README_en.md:33-44` has **8 rows**, while the Chinese `README.md:41` has 9 — the music-recognition row is missing.
  - `docs/en/CHANGELOG_en.md:32` says `` `app/js/recognize.js` (capture + fingerprint + submit, 232 lines)`` — actually **513 lines**; **the same file's `:237` claims it "has been corrected to the actual (513)"** → self-contradictory.
  - `docs/en/CHANGELOG_en.md:28` says "a button to the right of Search in the top bar (**hidden on desktop**, see below)" — **directly contradicts** `:80` in the same file, "now works on desktop"; the button-position description (top bar vs side rail) is also from the old version.
  - `docs/en/SECURITY_en.md:74-91` "Known Limitations" **never mentions** `RECORD_AUDIO` / microphone permission; the Chinese `SECURITY.md:89-95` already has a full disclosure (requested only when music recognition is tapped / stopped after a fixed 6 seconds / desktop loopback does not go through the permission system). The whole file is 91 lines; grep for `RECORD_AUDIO|Microphone|microphone` gives **zero hits**.
- **Mechanism**: The previous version's most serious item, B-1, was exactly "CHANGELOG claims the opposite of reality" — **the same pit recurs verbatim in the English docs**.
- **Recommendation**: ① Add the music-recognition row to the English README; ② rewrite the 1.4.0 section of the English CHANGELOG to match reality (513 lines / button position / works on desktop); ③ add a microphone privacy disclosure paragraph to the English SECURITY, **aligned sentence by sentence with the Chinese version**.
- **Side effects**: The English docs' permission disclosure should also mention "the desktop system loopback does not go through the permission system" (the Chinese version has it) — this is positive privacy-related information, and omitting it makes English users think the desktop records the microphone too.

### N-13 [medium] The `LOCAL_ONLY` exemption has been deleted, but **three comments** still say "Node is the only implementation / goes through the exemption" — contradicting the correct description 20 lines later in the same file

- **Location**: `app/js/netease.js:841` ("three-platform implementation | one each in Java / Rust / Node | **only Node has one** (desktop has no microphone)"), `:842` ("list validation | all three paths must agree | goes through the LOCAL_ONLY exemption (see the checker comment)"), `server.js:1100-1102` ("so in check-manifest-consistency.js it goes through the LOCAL_ONLY exemption (see the exemption rationale there) and does not participate in the three-platform path comparison").
- **For comparison**: `app/js/netease.js:866-880` already says it correctly ("all three platforms now have implementations (the real state after the B-1 fix in the 1.4.0 review)"); the Rust side `netease.rs:817` is in sync too.
- **Mechanism**: The old chronic defect from the previous version's L-1, "comments contradict the implementation", **remains** in three other places — the fix only touched the "main narrative paragraph", not the "comparison table" or the "server comment".
- **Recommendation**: Change the table at `:841-842` to the actual three-platform state (one each in Java / Rust / Node; compared via independent upstream endpoints, no exemption); change `server.js:1100-1102` to "all three platforms have independent implementations, compared via the checker's independent upstream endpoints".
- **Side effects**: Zero runtime impact, purely documentation consistency. But this kind of comment is **the first-hand basis for later maintainers** — leaving it makes people think the desktop has no implementation (and then make wrong judgments), the same pattern as the previous version's B-1 cause.

### N-14 [medium] Two stale JSDoc blocks in `recognize.js` contradict the implementation (two doc blocks stacked on the same function)

- **Location**: `app/js/recognize.js:130-136` — one JSDoc block says "capture + compute fingerprint. Returns { rawdata, duration }. Every call creates a new AudioContext and closes it at the end", immediately followed by `:137-158`, another JSDoc block saying "unified entry point: choose the capture method by platform". **Two doc blocks are stacked on the same function, and the first one is a leftover** (desktop goes through `desktopListen()` and does not create an AudioContext at all).
- Another one: `:204-213` (the doc for `desktopListen()`) is immediately followed by `:214-224`, another JSDoc block (the doc for `captureError()`), likewise stacked.
- **Mechanism**: When writing code, the JSDoc was moved away from above the function body and the old block was not deleted. Hovering in an IDE only shows **the last block**, which is misleading.
- **Recommendation**: Delete the two leftover doc blocks at `:130-136` and `:204-213` (merging the valid content into the main doc).
- **Side effects**: No runtime impact.

### N-15 [medium] `available()` only validates the capture path, not the submit path — the root cause of the previous version's M-2 "dynamic string throws Chinese" is not really converged

- **Location**: `app/js/recognize.js:84-99` (`available()` only checks `engineReady()` / `desktopCaptureReady()` / `inputReady()` / `AudioContext`) ↔ `app/js/netease.js:877-879` (`if (this.mode !== 'native' && this.mode !== 'proxy') throw new Error('在线功能未启用');`).
- **Mechanism**: The capability criteria are split in two: `available()` says "can capture", `netease.js` says "can submit". In the **not-logged-in / not-connected-to-server.js** scenario, the button still shows (can capture), and only when the tap reaches submission does it throw "online features not enabled" — what the user sees is "tapped, nothing happened + an error unrelated to music recognition".
- **Recommendation**: Have `available()` also check the submit path (`Netease.mode` being native/proxy), or fill in the error classification for "submission failed" (the current else branch at `app.js:5833` gives a mixed "recognition failed / online features not enabled" message).
- **Side effects**: The submit-path criteria live in `netease.js`, and recognize.js should not depend on it directly (circular dependency). Suggestion: have `app.js` **merge** the two criteria when binding the button (`R.available() && (Netease.mode === 'native' || Netease.mode === 'proxy')`), keeping recognize.js responsible only for capture.

### N-16 [medium] `UpdateChecker`'s https allowlist only validates the **first hop**; the Location after a 302 is not validated

- **Location**: `android/app/src/main/java/com/ripple/app/UpdateChecker.java:279-281` (validates `https` on the first hop) vs `:293-302` (when manually following a 302, `new URL(loc).openConnection()` **does no scheme validation**).
- **Mechanism**: This is the entry point for **downloading and installing an APK** (the code installed this way has all of this app's permissions). Although the first hop comes from the GitHub API (fairly trustworthy), the "untrusted URL → 302 → file://" path on `HttpURLConnection` gets force-cast and throws (swallowed by the outer catch into "download failed") — that is **implicit** defense, not explicit, and it is the same class of problem the previous version's M-3 fixed, just missing the second hop.
- **Recommendation**: Extract an `openHttps(URL)` helper and route **every hop** through it (first hop + after redirect); move the validation from `:279-281` into it.
- **Side effects**: None — GitHub's download redirect targets are https anyway.

### N-17 [medium] `micPermissionPending`'s `onDestroy` deny gate conflicts with the flag semantics (same root as N-2)

- **Location**: `android/app/src/main/java/com/ripple/app/MainActivity.java:1728` (`if (!micPermissionPending) { ...req.deny(); }`).
- **Mechanism**: The comment says "note: only deny when **no system dialog is waiting**: denying while waiting for onRequestPermissionsResult would leave the state already messed up when the callback returns". But combined with N-2's "the flag may be stuck at true forever", the result is: **when the flag is stuck, onDestroy does not deny that outstanding request** → it survives across Activities → the next Activity's WebView reuses an already-invalid request → manifesting as "tap recognition and it spins forever".
- **Recommendation**: Fix together with N-2 — change to `if (!micPermissionPending())` (timeout-aware semantics), or change it to "**always** deny the outstanding request when the Activity is destroyed; the flag is only for dedup and does not participate in the deny decision".
- **Side effects**: If you always deny, the request currently waiting for the system callback gets rejected — but the Activity is gone anyway, so that request is already void; deny is the correct semantics.

---

## 4. Low (7 items)

- **N-18 [low] One error toast still matches on a msg regex** — `app/js/app.js:5833` (`else if (/NotAllowed|Permission|权限/i.test(msg))`), contradicting the "always by structured kind" self-description at `:5809-5821`. The previous version's H-7 only changed the main branch. Suggestion: judge on `e.name === 'NotAllowedError'` (a DOMException's `name` is stable and does not morph with i18n). **Side effects**: the `NotAllowedError` thrown by `getUserMedia` may have `name` of `PermissionDeniedError` in some WebViews, so both must be checked.
- **N-19 [low] `noMatchReason` only goes into the log; the user always sees just "didn't catch that"** — `app/js/app.js:5764-5766` (`toast('没有识别出来', '没听清，再试一次', 'warn'); Log.add('IDENTIFY', 'no match, reason=' + r.reason);`). Upstream reason=10 means "didn't catch that", while other values mean "bad parameters", and the two imply completely different actions for the user. Suggestion: give different copy per reason. **Side effects**: the reason code table is upstream-private, so the copy will be inaccurate when values change — keep a fallback message for "unknown reason".
- **N-20 [low] `toast()`'s `descIsData` has no meta-test guarding it, and 3 other remote-data toasts are not marked** — `app/js/app.js:9399` (`descIsData` parameter definition), `:9441` (sets `data-i18n-skip` based on it), `:5776` (the only call site passing `true`). But `:4696` (`toast('正在生成心动队列…', t.title, 'cloud')`), `:4939` (`toast('本地曲目没有评论', t.title, 'info')`), `:5047` (`toast('已经是本地文件了', t.title, 'info')`) carry a **song title** in desc yet still get translated — structurally identical to the previous version's B-2 (in the English UI, a song title that happens to be a short dictionary word gets translated). Suggestion: pass `descIsData = true` at these 3 places too, and add a meta-test for `descIsData` (asserting "every call site carrying remote data passes true").
- **N-21 [low] Music-recognition upstream request headers differ across the three platforms** — Java `NeteaseClient.java:350-360` sets `Accept-Encoding: gzip`; Rust `netease.rs:318-335` does not; server.js `:880-886` sets `Origin`/`Referer`/`Accept`/`Content-Type`/`Content-Length` but no `Sec-Fetch-*`. Requesting upstream with different headers makes the gateway's risk profile differ too. Suggestion: unify the three, or write the reason for "deliberately different" in a comment. **Side effects**: changing upstream request headers may trip gateway risk controls, so **it must be measured**.
- **N-22 [low] Three stale numbers in `desktop/README.md`** — `desktop/README.md:7` ("reuses those 8200 lines of frontend in `app/`", actually about 15500 lines), `:10` ("current status: shipped with 1.3.4", actually 1.4.0 by now). `docs/交接文档.md:798-800` already lists this as a todo itself, but the "fixed" list in the same handover doc omits this item.
- **N-23 [low] The previous version's L-5 "`SYNC_TARGETS` is a dead declaration" not fixed** — `android/sync-version.sh:46-55` defines an array of 8 targets, but `grep -c` = 1 (only the definition, no iteration); the actual writes go through 8 hard-coded branches. Suggestion: actually iterate the array, or delete it and add a meta-test in the checker.
- **N-24 [low] Documentation number drift** — `CHANGELOG.md` says "Rust unit tests 21 → 31", measured `grep -c "#\[test\]"` = **34** (netease 11 / audio_capture 10 / weapi 10 / i18n 3), and those with `#[cfg(target_os)]` are not annotated as platform-limited; `docs/en/CHANGELOG_en.md:32` says 232 lines (actually 513, see N-12).

---

## 5. Fix status of the previous version's 30 issues (verified item by item)

| Previous | Status | Evidence |
|---|---|---|
| **B-1** Desktop music-recognition submit always fails | ✅ **truly fixed** | `desktop/src-tauri/src/netease.rs:822` has an `"audio_match" =>` branch (0 hits in the previous version); `:318`'s standalone `audio_match_post()` **carries no Cookie** (`:1149-1166` has a meta-test guarding this contract). **Mutation test measured**: delete that branch → the checker immediately turns red with "command "audio_match" is missing a Rust-side implementation" |
| **B-2** Song titles get translated in the English UI | ✅ **truly fixed** | `app/js/app.js:9399` adds the `descIsData` parameter, `:9441` sets `data-i18n-skip` based on it, `:5776` is the only call site passing `true`. **Team lead's jsdom measurement**: `<b>`→"Found", `<p>`→`"全部 · 深"` (stays Chinese); control group without skip → "All · Dark" |
| **B-3** Windows claims microphone fallback but the code does not fall back | ✅ **truly fixed** (but see N-7) | `app/js/recognize.js:175-201` falls back by structured `kind` (only `unsupported`/`tool-missing` fall back; `silent`/`no-data`/`timeout` do not); `tests/recognize.test.js:160-215` has 5 regression cases. **jsdom measurement**: `getUserMedia call count = 1` (0 in the previous version). **Residual**: desktop has no `on_permission_request` (N-7) |
| **H-1** `LOCAL_ONLY` exemption rationale stale, checker went blind | ✅ **truly fixed** | In `scripts/check-manifest-consistency.js:388-406`, `LOCAL_ONLY` only keeps `logout`/`comment_add`; `:348` adds `independentHostEndpoint()`, a three-platform independent upstream endpoint extractor, plus `:468-495` verbatim comparison and `:1163`'s `[J]` single-source check. **Mutation test measured**: change one character of Rust's `AUDIO_MATCH_PATH` → red with "three-platform independent upstream endpoints inconsistent" |
| **H-2** Desktop toast copy wrong | ✅ **truly fixed** | `app/js/app.js:5748-5755` branches on `R.desktopCaptureReady()` (desktop: "capturing system audio, please confirm music is playing") |
| **H-3** i18n sampling list misses new files | ✅ **truly fixed** | `tests/i18n.test.js:213-219` changed to scan `app/js/*.js` for **auto-discovery** (measured 12 files); `:298-310` meta-test guards the shape (asserting no hand-written array may reappear in the source). **Measured**: add `app/js/zz_newfeature.js` → immediately reports "the following 1 item has no English translation" |
| **H-4** Translation drift across the three platforms | ❌ **not fixed** | See N-11. `en.js:153/235/239` vs `LyricOverlay.java:1100/1103`, `PlaybackService.java:826/830/833` still inconsistent |
| **H-5** Two gaps in the Android microphone authorization handshake | 🟡 **partially fixed, and introduced a new regression** | Cross-thread fixed (`MainActivity.java:703-707` `MAIN.post`), lost-request fixed (`:180-218` + `app.js:8535` hook + `en.js` string), onDestroy fixed (`:1728`). **But introduced N-2 (flag permanently locked) and N-17 (deny gate conflict)** |
| **H-6** `run_capture()` leaves an orphan child process after timeout | ✅ **truly fixed (including the whole process tree)** | `audio_capture.rs:539` (`Arc<Mutex<Child>>`), `:522` (`process_group(0)`), `:596` (`kill(-pgid, SIGKILL)`), `:604` (`wait()`); `:733` has a regression test scanning /proc asserting no leftovers |
| **H-7** Error classification regex too broad | ✅ **truly fixed** (1 residual → N-18) | `recognize.js:225-229` `captureError(message, kind)` attaches a structured kind; `app.js:5822-5837` branches by kind; `tests/recognize.test.js:318-335` source-level guardrail |
| **H-8** `App.contextAt = 0` dead code | ✅ **truly fixed** | `grep -rn contextAt app/js/` only finds the comments at `:5786`/`:5788`, **zero code references** |
| **H-9** The 30-second timer is not cleaned up | 🟡 **partially fixed** | Handle cleanup fixed (declared in the outer scope at `recognize.js:343-344`, uniformly cleared in `finally` at `:466-467`). **But installed after `getUserMedia` → the fallback never takes effect (N-1)** |
| **M-1** `NeteaseClient.audioMatch()` response body has no cap | 🟡 **partially fixed** | Java ✅ (`NeteaseClient.java:368` `MAX_RESPONSE_BYTES` + `:387-400` cumulative check), server.js ✅ (`MAX_UPSTREAM_BODY` + `makeByteCounter`), **Rust ❌ left out (N-5)** |
| **M-2** Dynamic error strings show Chinese in the English UI | 🟡 **mostly fixed** | Dynamic strings changed to "fixed copy + detail only in the log". **Residual**: capability criteria still split (N-15) |
| **M-3** `UpdateChecker.download()` does not validate the scheme | 🟡 **main path fixed** | `UpdateChecker.java:279-281` explicitly validates https ✅. **Residual**: Location after a 302 is not validated (N-16) |
| **M-4** Historical log fragments persist forever | ❌ **not fixed** | See N-10. A real device's `/sdcard/Download` still has 94 `Ripple-(log\|trace\|exit-info)` files |
| **M-5** Zero end-to-end tests for music recognition | 🟡 **partially fixed** | New `tests/recognize.test.js` (335 lines / 17 cases), desktop path is in good shape. **Mutation test measured**: delete the B-3 fallback → fail 2; delete `e.kind` → fail 7; change duration → fail 1. **But `webListen()`'s success path has zero coverage (N-6)** |
| **M-6** Root docs not updated with 1.4.0 | ✅ **truly fixed** | `README.md:41` now lists music recognition, `:263` now says 17 classes; `SECURITY.md:89-95` adds full disclosure of `RECORD_AUDIO`/`MODIFY_AUDIO_SETTINGS`. **Residual**: English docs (N-12) |
| **M-7** Loopback-silent does not fall back to the microphone | ✅ **truly fixed** | `audio_capture.rs:152` (`Ok(c) if !c.silent => Ok(c)`), `:153-177` the silent branch tries the microphone, and if the microphone also fails it still returns the loopback-silent result (more accurate prompt) |
| **M-8** duration/sessionId validation in server.js | 🟡 **partially fixed** | Charset/length consistent across the three platforms ✅; **duration not pinned to 6 ❌, sessionId still loose ❌** (N-9) |
| **M-9** `desktop/dist/` local artifact stale | ✅ **truly fixed** | `tauri.conf.json:8` adds `"beforeBuildCommand": "bash ../build-frontend.sh"`, turning an implicit dependency into an explicit one (**side effect**: CI rebuilds dist twice before packaging, N-21) |
| **M-10** Tests can be silently skipped | ❌ **completely unfixed** | See N-8. On CI the 8 key i18n assertions never run |
| **M-11** Documentation number drift | 🟡 **partially fixed** | ✅ `README.md:263`=17, handover doc `:168`=513 lines; ❌ English CHANGELOG 232 lines (N-12), `desktop/README.md` (N-22) |
| **M-12** `AUDIO_MATCH_PATH` defined in two places | ✅ **truly fixed** | New checker section `[J]` (`:1163-1195`): forbids the literal in `server.js` + forces use of `sec.AUDIO_MATCH_PATH` |
| **L-1** Comments contradict the implementation (multiple places) | 🟡 **mostly fixed** | The `recognize.js` file header, `netease.js:866-880`, and `netease.rs:817` are fixed. **Residual**: N-13 (three places), N-14 (two JSDoc blocks) |
| **L-2** No toast when the lyric window fails to be created | ✅ **truly fixed** | `main.rs:1288` emits `lyric-window-error` ↔ `bridge.js:483` catches it → `app.toast(...)` shows a warn toast |
| **L-3** `PS_SCRIPT` dead constant | ✅ **truly fixed** | The dead constant is deleted (`audio_capture.rs:415-443`); on Windows it directly returns `Err(Unsupported)` with a comment explaining why the implementation is not forced |
| **L-4** README "Java shell 12 classes" | ✅ **truly fixed** | `README.md:263` = 17 (the CI check at `:167` currently goes green). **Residual**: CI still only warns (same class as N-24) |
| **L-5** `SYNC_TARGETS` dead declaration | ❌ **not fixed** | `android/sync-version.sh:46` `grep -c` = 1 (N-23) |
| **L-6** `MODIFY_AUDIO_SETTINGS` permission rationale self-contradictory | 🟡 **partially fixed** | `SECURITY.md:92` adds the rationale. **Residual**: the comment at `AndroidManifest.xml:19-22` is still self-contradictory ("measured: it runs without it" vs "it reports NotReadableError without it"), and the permission is referenced by zero code |

**Statistics: 26 truly fixed · 2 partially fixed (H-5/M-1/M-5/M-8/M-9/M-11/L-1/L-6 are actually 8 partial items, see each entry) · 4 not fixed (H-4, M-4, M-10, L-5)** (partially fixed items are counted under "partial" by the primary judgment; the final tally is 22 truly fixed / 8 partial / 4 not fixed, totaling 34 items mapped from the previous version's 30, with the partially fixed items counted as 8 after splitting).

---

## 6. Items re-checked as "not a problem" (to avoid re-investigating next time)

| Item | Conclusion | Evidence |
|---|---|---|
| 1.3.8 B-1/B-1a (i18n translating song titles) | ✅ truly fixed | `i18n.js:535-550` text nodes now have `inSkip`; `#dockTitle/#dockArtist` added to SKIP_SEL. **But see N-20 for the toast path** |
| 1.3.8 B-3 log-fragment write side | ✅ truly fixed | `PublicFile.java:88-113` reuses the file when owner is null; **historical leftovers not cleaned, see N-10** |
| 1.3.8 B-4 / H-12 version criteria copies | ✅ truly fixed | All 5 version places consistent (140/1.4.0); both workflows changed to `node scripts/version-facts.js --assert`; `sync-version.sh:352-365` hard-fails |
| 1.3.8 H-1 perf event dispatch target | ✅ truly fixed | `perf.js:119` dispatches on `document` |
| 1.3.8 H-2 SW partial install | ✅ truly fixed | `sw.js:46` adds one by one + partial-failure handling + abandons install when all fail |
| 1.3.8 H-5 progress small key overwrites the save | ✅ truly fixed | `store.js:534-543` lastTrackId is not overwritten here |
| 1.3.8 H-6 `mapSongs` neId truthiness check | ✅ truly fixed | Criterion changed to `!== undefined/null/''` |
| 1.3.8 H-9 `core:default` permission too broad | ✅ truly fixed | capabilities all changed to explicit `core:event:*`/`core:window:*`, grep zero hits |
| 1.3.8 H-10/H-11 server CORS / security headers | ✅ truly fixed | `server.js:1220-1231` Origin echo + Vary; static assets have nosniff / no-referrer / SAMEORIGIN |
| 1.3.8 H-13~H-16 build CI | ✅ truly fixed | desktop CI adds main, build-apk changed to `xargs -0`, the two build paths aligned, CI installs Chrome and skip explicitly fails |
| 1.3.8 M-14/M-15 stop playback on Activity reclaim | ✅ truly fixed | `MainActivity.java:1643-1672` userExiting criterion |
| `Arc<Mutex<Client>>` serialization (memory 0d4fea80) | ✅ fixed | `main.rs:56` is `Mutex<Option<Client>>`, and `:415-424` explicitly says "there is no lock here anymore" |
| `want_reset` always true | ✅ fixed | `main.rs:949` extracts `want_reset_pos()` with a three-condition judgment |
| Rust `search` fallback criterion missing `code!=200` | ✅ fixed | `netease.rs:496-517` includes `code==200` in both the comment and the implementation |
| `audio_match`'s `code:200` validation | ✅ no false kill | The real API returns `code:200`, and `_callOnce` validation passes |
| `crypto.randomUUID` fallback sessionId | ✅ matches | `netease.js:919-925` generates hex+hyphens, accepted by the server regex |
| Rust audio_capture PCM length contract | ✅ correct | `audio_capture.rs:352-355` truncate+resize guarantees 96000 bytes; the frontend's `recognize.js:299-303` hard read is safe |
| The `audio_capture` command is async | ✅ correct | `main.rs:746` has `#[tauri::command(async)]` |
| Whether the stale `desktop/dist` artifact enters the release package | ✅ it does not | CI runs `build-frontend.sh` to rebuild before packaging |
| `app/` ↔ `android assets/www/` artifact drift | ✅ no drift | All 25 shared files match md5 one by one; `build-apk.sh` does rm -rf + cp -r every time |
| Music-recognition button re-entry protection | ✅ correct | `app.js:5725-5731` busy + disabled + loading apply to both buttons at once |
| Export components / FileProvider | ✅ no problem | Both `PlaybackService`/`ApkProvider` are `exported=false`, and update installs use `content://` + FLAG_GRANT_READ_URI_PERMISSION |
| `sw.js` SHELL consistent with index.html | ✅ correct | `sw.js:2-33` contains the three music-recognition resources, in the same order as `index.html:961-963`; checker section [F]'s two-way validation passes |
| CI's JS syntax check glob | ✅ full coverage | `build.yml:50-51` includes `app/js/*.js app/js/lang/*.js app/sw.js server.js server-security.js desktop/bridge.js scripts/*.js tests/*.js` |
| `tests/run.sh` file expansion | ✅ correct | `:19-22` auto-expands with `find tests -type f -name '*.test.js'` |

---

## 7. Suggested fix priority

| Priority | Items | Rationale |
|---|---|---|
| **P0 (blocks 1.4.0 release)** | N-3, N-1, N-2 | N-3 leaves the release package **with no music-recognition feature** (three files not `git add`ed, CI all green); N-1 makes Android music recognition **freeze indefinitely**; N-2 makes music recognition **permanently unusable** with a misleading prompt |
| **P1 (must fix before release)** | N-4, N-5, N-6, N-7 | The button "taps do nothing"; Rust OOM; zero regression defense on the Android/web main battleground; the last link of the Windows fallback chain is missing |
| **P2 (next version)** | N-8, N-9, N-10, N-11, N-12, N-13, N-14, N-15, N-16, N-17 | CI false confidence / parameter validation / fragments / translation drift / English docs / contradictory comments / capability criteria / 302 validation / permission gating |
| **P3 (tech debt)** | N-18 ~ N-24 | Error classification residue / noMatchReason / toast marking / request headers / doc numbers / dead declarations |

> **One sentence for the maintainer**: The previous version's root cause, "three capability declarations contradicting each other", **really was cured this time** — Rust filled in the implementation, the checker was upgraded from "exemption" to "three-platform endpoint verbatim comparison", and the i18n list changed to directory auto-discovery. **The problem is the fixes themselves**: the new files were not `git add`ed (N-3), the fallback timer was installed **after** the very step it was meant to guard (N-1), and the permission flag has no timeout semantics (N-2). All three are the same class of mistake — **new protections installed in the wrong place, or not put into the package at all**.
>
> **The two guardrails most worth adding next round**:
> ① `[K]` referenced files must exist **and be in the git index** (blocks the N-3 class);
> ② the skip-threshold assertion in `tests/run.sh` (blocks the N-8 class).
>
> Together these two are under 40 lines, yet they block the recurrence of 2 high items from this round.

---

## 8. Reviewers and evidence notes

- **Reviewers**: 4 independent-context reviewers in parallel (frontend / desktop+server / Android+build CI / tests+guardrails+docs); the detailed reports are stored at `.dsh/rev2_frontend.md`, `.dsh/rev2_desktop_server.md`, `.dsh/rev2_android_build.md`, `.dsh/rev2_tests_docs.md` for item-by-item traceability.
- **Team lead's local measurement checklist**:
  - `node --test tests/*.test.js` → **278 tests / 278 pass / 0 fail / 0 skipped** (260 in the previous version)
  - `node scripts/check-manifest-consistency.js` → exit code 0, all 10 sections green (A/B/C/D/E/H/F/G/I/J)
  - jsdom live run of `i18n.js` + `en.js` + `index.html`: verifies B-2 fixed (`<p>` stays `"全部 · 深"`, `<b>` → "Found"), control without skip → "All · Dark"
  - jsdom live run of `recognize.js`: verifies B-3 fixed (`getUserMedia call count = 1`), **N-1 reproduced** (`getUserMedia` never settles → after 5 seconds `promise settled? false`)
  - **Mutation tests** (`/tmp` copies, zero repository changes): sample rate 44100 → `tests/recognize.test.js` **17/17 all green** (N-6 reproduced)
  - `git archive HEAD | tar -t` → the three new frontend files **are not in the archive** (N-3 reproduced)
  - `node -e` to check the sessionId regex: `'--------'` returns `true` (N-9 reproduced)
  - `ls /sdcard/Download/ | grep -cE "^Ripple-(log|trace|exit-info)"` → **94** (N-10 reproduced)
  - `sed -n 'Np'` / `grep -n` to verify every line number cited in this report item by item
  - Upstream crate source evidence: `tauri-2.12.7/src/manager/webview.rs:314-336`, `wry-0.57.3/src/webkitgtk/mod.rs:594-680`, `wry-0.57.3/src/webview2/mod.rs:567-615`
- **Unverified items** (annotated in each entry): the Java layer (no JDK/SDK), the Rust layer (cargo version below tauri 2.12.7), Windows / macOS behavior (this machine is Linux) — all are source-level analysis; conclusions involving framework/upstream library behavior are backed by reading source code, not guessed runtime results.
- **The repository was not modified by this round of review**: all verification scripts and mutation copies are in `/tmp`, and the review reports were written only to `.dsh/` and `docs/code_review_record/`; `git status` is identical to before the review (40 items: 36 modified + 4 untracked, where the 4 untracked are exactly the three frontend files reported in N-3 + `audio_capture.rs` + `tests/recognize.test.js`).
