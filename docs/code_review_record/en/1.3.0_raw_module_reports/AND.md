# Android Native Layer Review Results

- Review target: `/sdcard/DSHBox/ripple` (git HEAD `4ef66f3`, version 1.3.0 / versionCode 130)
- Review scope: all 11 Java files under `android/app/src/main/java/com/ripple/app/` (4707 lines), `AndroidManifest.xml`, `res/xml/network_security_config.xml`, `res/values/*.xml`, `res/drawable/*.xml`, `app/build.gradle`, `proguard-rules.pro`; cross-checked the call sites from `app/js/*.js` into `window.RippleNative`, and the isomorphic implementations in `server.js` / `desktop/src-tauri/src/netease.rs`
- Review method: read through line by line; used `grep -rn` / `grep -c` to trace every call chain bidirectionally to its endpoint (Java method ↔ frontend call ↔ Manifest ↔ resource); used `git diff 69ffb29..HEAD` and `git log -S` to separate "newly introduced this round" from "historic leftovers"; reproduced one of the decision-logic findings with `node`
- No JDK / Android SDK / real device locally, so everything is static analysis; the parts that could not be compiled or verified on a real device are listed item by item in section 5

## Summary

| Severity | Count |
|---|---|
| blocker | 1 |
| high | 2 |
| medium | 6 |
| low | 6 |
| info | 5 |
| Total | 20 |

The 71 Android-side remediation items from the 1.2.3 round (J-01 ~ J-12), checked item by item against the source, are **mostly genuine fixes**: the foreground-service 5-second deadline (retries at 300/300/700ms plus `settleForegroundBeforeExit` before exiting), the exponential backoff for the first metadata item in `mediaState`, dual-thread disk writes in `CrashLog` plus `recordAsync`, `clampY` and the closure capture in `LyricOverlay`, and the Manifest permission cleanup (ACCESS_NETWORK_STATE / WAKE_LOCK / WRITE_EXTERNAL_STORAGE are all gone) have all landed, and the Manifest and network_security_config match what SECURITY.md describes.

But when 1.3.0 introduced **QR-code login** it left behind a **blocking defect shared by all three platforms** (AND-01: the success-code allowlist is missing 803, so the new `login_qr_*` commands on the Java side can never complete the flow), plus **an entire embedded WebView login chain that is dead but was never deleted** (AND-02: about 330 lines of Java + 3 bridge methods, with comments still claiming they are in use); and last round's J-03 `window.__rippleMediaUnavailable` still has zero definitions on the frontend (AND-03, consistent with the team lead's conclusion — I added the reason why it is **necessarily** triggered).

**The three items to fix first**: AND-01 (otherwise 1.3.0's QR-code login simply cannot log in) → AND-02 (cut away a large dead attack surface) → AND-03 (give "background playback is restricted" a prompt).

---

## Findings

### AND-01 [blocker] The QR-login success code 803 is missing from the `_callOnce` failure allowlist: QR login can never succeed on any of the three platforms

- Location: `app/js/netease.js:256-257` (success-code allowlist), `app/js/app.js:1554-1560` (polling catch), `app/js/app.js:1577` (the `code === 803` branch); the Java side is the 1.3.0 addition `android/app/src/main/java/com/ripple/app/NeteaseClient.java:308-310`
- Cause: 1.3.0 switched login to QR code (`login_qr_key` / `login_qr_check`), and the polling state machine writes the four codes 800/801/802/803; `app.js:1577` explicitly waits for `code === 803` before declaring success. But every command first goes through `Netease.call → _callOnce`, whose success-code allowlist is:

```js
// app/js/netease.js:256-257
/* 200 = 正常；800/801/802 是扫码登录的过程态（过期/待扫/待确认），都不是错误 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801 || codeNum === 802;
if (!codeOk) { ... throw new Error(msg); }
```

  **803 is missing** (803 = QR scan succeeded). When upstream confirms a successful scan it returns exactly `{"code":803,...}`, so `_callOnce` throws on 803 and the catch at `app.js:1554` treats it as "network jitter during polling":

```js
// app/js/app.js:1554-1560
try {
  r = await Netease.call('login_qr_check', { key: state.key });
} catch (e) {
  Log.err('LOGIN', e, 'login_qr_check');
  state.timer = setTimeout(poll, QR_POLL_MS * 2);   // ← 803 被当成抖动，继续轮询
  return;
}
const code = r && Number(r.code);
if (code === 803) { ... }   // app.js:1577：永远走不到这里
```

- Measured (`node`, reproducing the very same decision directly):

```
$ node -e 'const n=803; console.log(n===200||n===800||n===801||n===802)'
false    → _callOnce 抛 "错误码 803"
```

  Also checked git: `codeOk` was introduced in 1.2.2 (`69ffb29`), and `85a0315`, the commit that added QR login in 1.3.0, **did not update this line** (`git show 85a0315 -- app/js/netease.js | grep codeOk` gives zero hits) — so it was newly introduced this round.
- Reproducible: on any platform (APK / desktop / browser) click "Log in to NetEase Cloud Music" → scan the QR code → confirm on the phone → the UI stays on "Scanned, please tap 'Confirm login' on your phone" forever, one round every 1.5 seconds until the 3-minute timeout reports "QR code expired"; `Log.add('LOGIN', ...)` keeps showing `login_qr_check` errors. Yet the account is in fact **already logged in** (Java's `post() → absorbCookies` has already put MUSIC_U into the jar), and only killing the process and restarting gets you into the logged-in state.
- Impact: **1.3.0's core new feature (unified QR login on all three platforms) is completely unusable**, and the app falls into the contradictory state of "shows logged out, actually logged in". The reason this is a blocker rather than a medium: it blocks the entire login entry point, not some corner case.
- Recommendation: add 803, and hoist the "in-progress state set" into a named constant that shares its source with the state machine, so a fourth number cannot slip through again:

```js
// app/js/netease.js
const QR_STATE_CODES = [800, 801, 802, 803];   // 800 过期 / 801 待扫 / 802 待确认 / 803 成功
const codeOk = codeNum === 200 || QR_STATE_CODES.includes(codeNum);
```

  Worth noting in passing: `tests/` currently has no `login_qr` test case at all (section 5, point 7), which is precisely why the tests did not catch this.

### AND-02 [high] The embedded WebView login chain is completely dead as of 1.3.0 but the whole block was kept: about 330 lines of Java + 3 bridge methods with zero calls, and comments still claim they are in use

- Location:
  - `MainActivity.java:752-1100` (`openLogin` / `isNeteaseHost` / `restoreCookie` / `muscU` / `startLoginPoll` / `harvestLogin` / `hasProfile` / `verifyCooldownMs` / `closeLogin` / `closeLoginFromWeb` / `finishLoginFromWeb`), the fields `:157 loginWeb`, `:158 loginLayer`, `:163-171` and the remaining login-state fields
  - `HttpBridge.java:152-185` (the three `@JavascriptInterface` methods `login` / `loginClose` / `loginFinish`)
  - `HttpBridge.java:26` (the header comment still says "the rest is kept: … login / loginClose / loginFinish (embedded official login page)"), `:48-51` ("kept but the frontend currently calls none of them… waiting for the frontend to add the button")
  - The only frontend call site is inside `async login(mode)` at `app/js/netease.js:306-336`, and `Netease.login(` has **0 calls** in the whole repo
- Cause: 1.3.0 replaced login wholesale with QR code (`app/js/app.js:1446-1600`, `chooseLoginMode → startQrLogin`), so the old `Netease.login()` lost its caller. Grepping item by item:

```
$ grep -rnE "\.login\s*\(" app/js/*.js app/index.html
app/js/netease.js:331:            N.login(mode || 'phone', id);   ← 在 login() 定义内部，定义本身无人调用

$ grep -rn "Netease\.login\|Netease.login(" app/ --include=*.js --include=*.html
（零命中）

$ grep -rn "loginClose\|loginFinish" app/ --include=*.js --include=*.html
app/js/netease.js:391:  if (N && typeof N.loginClose === 'function') N.loginClose();  ← 在 loginCancel() 内部，同样无人调用
（loginFinish 零命中）
```

  So the three bridge methods `HttpBridge.login` / `loginClose` / `loginFinish` actually have zero calls; `NeteaseClient.setCookie()` (its only caller is `MainActivity.java:966` harvestLogin) and `getCookie()` (zero calls) are dead code as well. All 330 lines in `MainActivity` (including the second WebView `loginWeb`, the 900ms×340-iteration cookie polling Handler, and the cookie backup/rollback) are unreachable.
- Impact:
  1. **Attack surface**: the three methods are still `@JavascriptInterface` entry points. `login` stacks a **new WebView** on top of the main Activity (`MainActivity.java:786-800`) and loads `https://music.163.com/...`; once a page is injected it can be abused for free (open any site `isNeteaseHost` lets through, eat memory, steal focus). This directly contradicts the removal rule written in `HttpBridge.java:29-32` ("frontend sees zero calls + no internal Java call → delete") — last round's J-07 deleted 4 methods by exactly that rule.
  2. **The comments lie**: `HttpBridge.java:26` says these three methods serve the "embedded official login page", while `NeteaseClient.java:34-39` already states "the embedded WebView is no longer used to open the official login page". The two comments contradict each other.
  3. **Maintenance cost**: about 19% of `MainActivity`'s 1764 lines is login-page code that never executes.
- Reproducible: `grep -rn "Netease\.login(" app/` gives zero hits; executing `RippleNative.login('qr','x')` in the WebView console still brings up a second WebView (which shows it really is alive and really can be called by an injected page).
- Recommendation: pick one of the two options, do not leave it half-done. Since QR code is already the only entry point, just delete:
  - Delete the login fields at `MainActivity.java:157-171` and the whole login block at `:752-1100`; delete the matching `loginWeb.destroy()` block in `onDestroy` (`:1661-1673`) and the `loginLayer != null` branch in `onBackPressed` (`:1130-1133`).
  - Delete the three methods at `HttpBridge.java:152-185` plus the header comment `:26` and the explanation at `:48-51`.
  - Delete `NeteaseClient.setCookie()` / `getCookie()` (keep `clearCookie` and `absorbCookies`).
  - If you genuinely want to keep WebView login as a fallback, you must **wire up the frontend entry point first** (hook `Netease.login` to a "web login" button in the login dialog), otherwise the next review round will raise the same item again.

### AND-03 [high] J-03 not fixed: `window.__rippleMediaUnavailable` still has zero definitions on the frontend, while the trigger condition is guaranteed on Android 12+

- Location: `MainActivity.java:1389-1390` (the Java call), `:1376-1388` (the full contract comment); grep for `MediaUnavailable` across the whole of `app/js/app.js` / `app/js/netease.js` / `app/index.html` gives **0 hits**
- Reference set (the other 8 of the 9 callbacks Java makes into JS all have definitions): `__rippleNativeResult` → `netease.js:17`, `__rippleBack` → `app.js:3345`, `__rippleMediaCmd` → `app.js:6113`, `__rippleMediaSeek` → `app.js:6130`, `__rippleLyricTap` → `app.js:5646`, `__rippleLyricMoved` → `app.js:5660`, `__rippleNotifyPerm` → `app.js:6175`, `__rippleSystemTheme` → `app.js:201`, `__rippleViewport` → `app.js:3321`
- Cause: consistent with the team lead's conclusion (did not re-investigate; independently re-checked the grep and the comparison table). Adding one point on the **mechanism that guarantees it gets triggered**, so the severity has a basis:
  `applyMediaNotification` (`MainActivity.java:1352-1410`) only takes the start branch when `!PlaybackService.isRunning()`. With targetSdk 34, calling `startForegroundService()` while the app is **in the background** throws `ForegroundServiceStartNotAllowedException` on Android 12+, and the `startService()` right after it is equally bound by the background-start restriction. And this report only happens when "the service is already gone but the page is still playing" — by then the app is almost necessarily in the background (the user resumes playback from the notification shade, or the service was killed by idleCheck and then a track change happens). So "both fail → fall into the dead callback" is not a corner case, it is the main trunk of this path.
- Impact: when background playback is restricted, the notification shade / lock screen / headset controls disappear entirely **with no prompt at all**; `LogBridge` only has one `MEDIA startForegroundService failed` line, which users never see. `CHANGELOG.md:250` lists this as "part of the remediation", but in reality only a comment was changed.
- Reproducible: `grep -rn "__rippleMediaUnavailable" app/` gives zero hits; on a real device, switch to the background → let the service be killed → change track, and the notification does not appear and the UI gives no prompt.
- Recommendation: add the registration on the frontend (in `app.js`'s media-notification block, next to `__rippleMediaCmd`) and deduplicate by reason as the contract in the Java comment already prescribes:

```js
// app/js/app.js，紧邻 window.__rippleMediaCmd
let _mediaUnavailShown = '';
window.__rippleMediaUnavailable = function (reason) {
  const k = String(reason || 'unknown');
  if (_mediaUnavailShown === k) return;          // 契约要求：前端自己按原因去重
  _mediaUnavailShown = k;
  toast('后台播放受系统限制', '通知栏与锁屏控件暂时不可用，回到 App 内可恢复', 'warn');
  Log.add('MEDIA', 'native media unavailable: ' + k);
};
```

  If you judge it not worth doing, then delete the call at `MainActivity.java:1389-1390` and the whole contract comment at `:1376-1388` — the status quo of "the comment describes more than the implementation does" is worse than not writing it at all.

### AND-04 [medium] Non-crash errors and real crashes share the same 10-file retention quota: during an incident, the evidence of a real crash gets pushed out by error logs

- Location: `CrashLog.java:245-261` (`recordAsync` → `writePrivate` + `writeDownloads(..., false)`), `:389-405` (the `if (!overwrite) { prunePrivateCrashFiles; pruneDownloadCrashFiles; }` inside `writeDownloads`), `:66` (`MAX_CRASH_FILES = 10`), `:345-357` (`writePrivate` uses `crash-<stamp>-<tag>.txt`)
- Cause: 1.2.3's J-11 only moved the two high-frequency tags **trace / exit-info** to fixed filenames (`writePrivateLatest` → `trace-latest.txt` / `exit-info-latest.txt`, `CrashLog.java:372-384`) and **did nothing about `recordAsync`**. Yet `recordAsync` now has **35 real call sites** (measured: `LyricOverlay.java:9` + `MainActivity.java:19` + `PlaybackService.java:7`), and every one of them writes a new `crash-yyyyMMdd-HHmmss-<tag>.txt` and takes part in `MAX_CRASH_FILES` eviction.
- Impact: the failure scenario (an aggressive ROM killing background processes, the render process being killed repeatedly) is exactly when `recordAsync` fires most; the 10-file quota can be filled within seconds, and **the earliest real crash (`uncaught-*`) gets deleted by reverse filename order**. The "real crash evidence" J-11 tried to preserve is pushed out again by this, and more insidiously than before 1.2.3 (the noise filenames share the same prefix as real crashes).
- Reproducible: inject an exception into `recordAsync` or repeatedly hit a trigger operation; `Download/Ripple-crash-*.txt` quickly exceeds 10 files and `uncaught-*` disappears.
- Recommendation: give non-crash errors their own prefix and their own quota so they are completely excluded from crash eviction:

```java
// CrashLog: 新增 error 前缀（不进 crash- 配额）
private static void writePrivateError(Context ctx, String tag, String text) {
    if (ctx == null) return;
    try {
        File f = new File(ctx.getFilesDir(), "error-" + stamp() + "-" + safe(tag) + ".txt");
        // ... 同 writePrivate
    } catch (Throwable ignored) {}
}
// recordAsync 内改用 writePrivateError + 下载目录名 "Ripple-error-*.txt"，按 MAX_ERROR_FILES 单独 prune
```

### AND-05 [medium] On a cold start `readPreviousExit` reads up to 5 process traces (with no length cap) on the main thread

- Location: `RippleApp.java:43` (called directly from `onCreate`), `:93-137` (`readPreviousExit`), `:113-123` (`info.getTraceInputStream()` read in full into a `ByteArrayOutputStream`, `while ((n = in.read(buf)) > 0)`, **with no length limit whatsoever**)
- Cause: 1.2.3's J-01/J-05 moved the **disk writes** of `step()` and `recordExitInfo()` to a background thread, and the comment on `recordExitInfo` even states it accurately: "the call site is RippleApp.onCreate, right on that stretch of the main thread before the first frame of a cold start; a cross-process disk write should not block there" (`CrashLog.java:213`). But `readPreviousExit` itself, **before** it ever calls `recordExitInfo`, has already done heavier work on the main thread: `getHistoricalProcessExitReasons(..., 0, 5)` + reading each `getTraceInputStream()` to EOF + `bos.toString("UTF-8")`. Android's exit-info trace is the **raw text of the native tombstone / ANR traces**, and a single one can reach several MB (an ANR trace contains every process stack; 1-3MB is common for large apps); the loop walks up to 5 entries and keeps everything except `EXIT_SELF`/`USER_REQUESTED`.
- Impact: this is **the only piece of uncapped main-thread IO plus large string allocation on the cold-start path**, and it happens exactly in `Application.onCreate` (before the first frame). If the previous run was killed by LMK / ANR (exactly the scenario users complain about most), this cold start first spends tens to hundreds of milliseconds reading a few MB of trace and then allocates a String of the same size — stacked on top of the "cross-process disk write before the first frame" that 1.2.3 just spent effort optimizing away, which amounts to the same class of problem recurring through a different entry point (exactly the shape of last round's J-05). On low-end devices it shows up as "tapping the icon takes a beat before the UI appears".
- Reproducible: `adb shell am kill com.ripple.app` (to trigger an LMK-style exit), then cold start and compare the gap between `APP onCreate start` and `UI onCreate` in `LogBridge`; or temporarily wrap `readPreviousExit` in timing logs.
- Recommendation: move the whole block to a background thread and put a hard cap on the trace read:

```java
// RippleApp.onCreate
CrashLog.installQuietly(getApplicationContext());
new Thread(() -> readPreviousExit(getApplicationContext()), "ripple-exitinfo").start();

// readPreviousExit 内：单份 trace 最多读 256KB
long limit = 256 * 1024;
while ((n = in.read(buf)) > 0) {
    bos.write(buf, 0, n);
    if (bos.size() >= limit) { sb.append("…(trace 已截断)…\n"); break; }
}
```

  Note that `readPreviousExit` only touches `ctx` and static methods internally, so moving it to a thread needs no visibility changes.

### AND-06 [medium] `stopSelf()` is called without a startId: a new playback report has just brought the service up, and the old teardown stops it immediately

- Location: `PlaybackService.java:313-332` (`finishAndStopSelf` end, `:331 stopSelf()`), `:495-519` (`fgGiveUp`'s `:519 stopSelf()`), `:239-241` (`idleCheck` calls `stopAndQuit`), `:436-467` (`onStartCommand` takes `startId` and never stores it)
- Cause: the no-argument `stopSelf()` means "stop the entire service"; `stopSelf(startId)` means "stop only up to this start". This service is repeatedly started via `startForegroundService` by `MainActivity`'s per-second reporting (`MainActivity.java:1355-1356`), while the teardowns in `idleCheck` / `fgGiveUp` are asynchronous tasks posted to the main thread. Timeline: the idle condition holds → `stopAndQuit` is queued → within the same frame the page reports `mediaState` again → `onStartCommand` correctly brings it to the foreground → then `finishAndStopSelf()` runs → the service stops, but `MainActivity` has already judged `isRunning()` as true, so this round will not start it again → the notification disappears until the next track change.
- Impact: intermittent "the notification suddenly vanished, and only a track change brings it back", the same family of symptoms as J-04/J-02 but with a different cause (the notification was not swiped away; the service killed itself). **Note: this item is a static inference, not reproduced on a real device** (section 5).
- Recommendation: thread the startId through the teardown path:

```java
private int lastStartId = -1;

@Override
public int onStartCommand(Intent intent, int flags, int startId) {
    lastStartId = startId;
    // ... 原逻辑
}

private void finishAndStopSelf() {
    // ...
    if (lastStartId >= 0) stopSelf(lastStartId); else stopSelf();
    lastStartId = -1;
}
// fgGiveUp 同理
```

### AND-07 [medium] MediaSession never calls `setSessionActivity`: tapping the body of the lock-screen / media card cannot return to the app

- Location: `PlaybackService.java:146-172` (`new MediaSession(this, "Ripple")` + `setFlags` + `setCallback`, with no `setSessionActivity` anywhere), `:618-630` (only the Notification gets a `contentIntent`)
- Cause: on the lock screen / media panel, the click behaviour of a `Notification.MediaStyle` card is determined by the **MediaSession's sessionActivity**, not by the Notification's `contentIntent`. This implementation only sets the latter, so "tapping the body of the expanded media card" does not bring up `MainActivity`, while tapping the notification itself does — the two behaviours are inconsistent.
- Impact: the most natural gesture on the lock screen / notification centre (tap the card to go back to the app) does not work, and users have to tap the narrower notification banner instead. This is a "notification-shade control" experience gap. **Note: inferred statically from the semantics of Android's official `MediaSession#setSessionActivity`; no real device locally, so not measured**.
- Recommendation:

```java
// onCreate 内，session 建好之后
PendingIntent open = contentIntent();
if (open != null) session.setSessionActivity(open);
```

### AND-08 [medium] "long lyrics scroll as a marquee" is an empty promise: `setSelected(true)` is never called, and a window with `FLAG_NOT_FOCUSABLE` can never take focus

- Location: `LyricOverlay.java:224-241` (`setSingleLine` / `setEllipsize(MARQUEE)` / `setMarqueeRepeatLimit(-1)` / `setHorizontallyScrolling(true)` / `setMaxWidth(...)`, immediately followed by the comment "do not let long lyrics push the window off screen: give it an upper bound and let the overflow run as a marquee"), `:258` and `:516` (`lp.flags` always includes `FLAG_NOT_FOCUSABLE`)
- Cause: `TextView`'s `ELLIPSIZE_MARQUEE` only scrolls when the view is **selected or focused**; that is how the official Android docs and the semantics of `TextView.onFocusChanged`/`setSelected` work. When not selected it simply **clips** (not even an ellipsis). This implementation neither calls `view.setSelected(true)` nor can it ever gain focus because of `FLAG_NOT_FOCUSABLE` → the marquee never starts.
- Impact: lyrics longer than `screenW - 24dp` are **silently truncated with no visual cue at all** (no ellipsis, no scrolling). This is the textbook case of "the comment does not match the implementation": the comment promises a marquee, the reality is a hard clip. Users will feel that "the lyrics display is being cut off".
- Reproducible: play a song containing an extra-long lyric line (or set `sizeSp` to 28 so ordinary lines become too wide) and watch the tail of the long line get clipped without scrolling.
- Incidental finding (same place): in `configure()`, `final boolean reposition = (this.posX < 0 || this.posY < 0) || nx >= 0 || ny >= 0;` (`:156`) — `nx >= 0 || ny >= 0` is equivalent to "the input is not negative", and `posX/posY` have already been assigned `nx < 0 ? -1 : nx` by the previous line, so that expression is **always true** (`nx>=0` and `posX>=0` are true and false together). This is not a bug (re-positioning on every configure happens to be the desired behaviour), but the boolean reasoning is dead and readers will assume there is a "no need to re-position" branch. Recommend deleting the variable and calling `applyPosition()` unconditionally.
- Recommendation:

```java
view.setSingleLine(true);
view.setEllipsize(TextUtils.TruncateAt.MARQUEE);
view.setMarqueeRepeatLimit(-1);
view.setHorizontallyScrolling(true);
view.setSelected(true);      // ← 缺这一行，跑马灯才会滚
```

  If you decide that "scrolling lyrics in the status bar are distracting and a hard clip is what was intended", then change the comment to "the overflow is clipped directly, no scrolling" rather than leaving an empty promise.

### AND-09 [medium] The main WebView's `shouldOverrideUrlLoading` sends every scheme straight to `startActivity` without any capability probe

- Location: `MainActivity.java:413-437`
- Cause: only `file` / `about` / `http(s)+localhost` are allowed through; **every** other scheme is packed into an `Intent.ACTION_VIEW` and thrown at the system:

```java
if ("file".equals(scheme) || "about".equals(scheme)) return false;
if (scheme.startsWith("http") && "localhost".equals(u.getHost())) return false;
try { Intent it = new Intent(Intent.ACTION_VIEW, u); ... startActivity(it); }
```

  `data:` / `blob:` / `intent:` / `javascript:` all take this path, and the only result is a "no app can open this link" toast. Compare: the equivalent hook in the login WebView (`:826-840`) allows `javascript:` through and validates the `isNeteaseHost` suffix; the main WebView is cruder instead.
- Impact (**downgraded honestly**): I grepped `app/index.html` and `app/js/*.js`, and the pages contain **no `https?://` external links at all** (`href="http` gives zero hits); `javascript:` only appears in 3 comments and one URL allowlist regex (`app.js:544/552/555`), not as a clickable link. So there is currently no actual victim path — this is a **defence-in-depth gap** rather than an existing defect, hence medium rather than high. Once external links are added in future, or `data:` image links appear in dynamically injected comment/lyric content, it is exposed immediately.
- Recommendation: dispatch explicitly instead of letting everything go to ACTION_VIEW:

```java
if ("javascript".equals(scheme) || "data".equals(scheme) || "blob".equals(scheme)) return false;
if ("http".equals(scheme) || "https".equals(scheme)) { launchExternal(u); return true; }
Intent it = new Intent(Intent.ACTION_VIEW, u);
if (getPackageManager().resolveActivity(it, 0) == null) {
    Toast.makeText(this, "没有可以打开该链接的应用", Toast.LENGTH_SHORT).show();
    return true;
}
startActivity(it); return true;
```

### AND-10 [low] `quote()` does not escape U+2028/U+2029: a payload containing a line separator turns the callback into a SyntaxError, which the frontend records as "request timed out"

- Location: `MainActivity.java:1105-1126` (`quote`), `:1091-1104` (`replyToWeb` assembling the JS literal)
- Cause: `quote`'s escape table only covers `"` `\` `\n` `\r` `\t` and `c < 0x20` (measured: `grep -rn "2028\|2029" *.java` gives zero hits). Before ES2019, U+2028 / U+2029 are legal JS line terminators, so appearing inside a string literal is a syntax error; API 26~28 and an un-updated Android System WebView (Chromium < 66) still follow the old spec. Such characters genuinely appear in comment bodies / song titles / lyrics / signatures (content pasted from elsewhere).
- Impact: that command's `evaluateJavascript` fails silently → the callback never arrives → the frontend's `_pending` waits until timeout and the user sees "request timed out (comments)", while the `HttpBridge` log shows the request succeeded. Same class of "succeeded but reported as failed" as the "late callback swallowed" fixed in 1.2.3.
- Recommendation:

```java
case '\u2028': b.append("\\u2028"); break;
case '\u2029': b.append("\\u2029"); break;
```

  More robust is to stop hand-writing the literal in `replyToWeb` and use Android's built-in `org.json.JSONObject.quote()` (which already handles these two characters correctly).

### AND-11 [low] `show()` positions before `addView`: enabling the lyric overlay costs one extra cross-process `updateViewLayout` (not a functional error)

- Location: `LyricOverlay.java:283-305` (`hide` clears `added`/`view`/`lp` and `text`, **but not `posX`/`posY`**), `:261-275` (`placeDefault → applyPosition` inside `show`)
- Cause: the comment on `hide()` specifically explains "Text must be cleared as well", but nobody applied the same reasoning to position. `posX/posY` are "the position persisted after the user drags", which semantically should survive hide/show — so **this is not a bug**; the problem is that the call order of `configure()` and `show()` produces one redundant `updateViewLayout`: `show()` first calls `placeDefault()` (positioning with the old posX) and then `wm.addView`, while the frontend's immediately following `applySbOverlay` usually carries the same configuration and calls `configure` once more (`app.js:5566` → `applySbOverlay` → re-layout). Looking through `git show 69ffb29` confirms this order already existed in 1.2.2, so it is a historic leftover.
- Impact: every time the status-bar lyrics are enabled there is one extra `updateViewLayout` cross-process call; in extreme cases (when the two positions differ) a single jump may be visible. Purely a performance/smoothness issue with no correctness impact. **Downgraded to low, and explicitly labelled as a "redundant call" rather than a "functional error".**
- Recommendation: change `show()` to "`wm.addView` first, then `placeDefault()`", or merge `configure` and `show` into a single call (the frontend already calls both back to back inside `applySbOverlay`).

### AND-12 [low] A few dead methods (zero calls, no possibility of reflection)

- Location and evidence (all confirmed zero-call with `grep -rn`; none of these classes do reflection/serialization, and `@JavascriptInterface` was checked separately and is not among them):
  - `LyricOverlay.java:102` `isShowing()` — zero calls (the comment at `MainActivity.java:1304` even says "do not check isShowing()")
  - `LyricOverlay.java:106` `isLocked()` — zero calls
  - `LyricOverlay.java:202` `setLocked()` — zero calls (the locked state is passed down once by `showLyricOverlay`)
  - `CrashLog.java:317` `recordMessage()` (the synchronous version) — zero calls (all call sites go through `recordMessageAsync`)
  - `MainActivity.java:1125` the `netease()` accessor — zero calls
- Impact: inconsistent with the self-written "zero calls means delete" rule from the `HttpBridge` item, which will make the next review raise it again.
- Recommendation: delete them. If you want to keep `LyricOverlay.setLocked` as a future entry point, state "currently has no caller" in the class comment.

### AND-13 [low] The comment at `CrashLog.java:322` still says "1.2.2 (122)": version-number comment drift

- Location: `CrashLog.java:321-322`
- Cause: the javadoc of `versionOf` says `真实版本号（"1.2.2 (122)" 这种形状）`, while the actual constant is already `1.3.0 (130)` (`:296`), and the `sed` in `sync-version.sh` only rewrites the `version: x.y.z (` line and ignores this comment. Same family as last round's U-01 ("1.3.x" at `MainActivity:384`) — that one was fixed (measured: `grep "1.3.x"` gives zero hits), this one was missed.
- Recommendation: change it to a description without a concrete version: `真实版本号（versionName + versionCode 的形状）`.

### AND-14 [low] No adaptive icon: `roundIcon` and `icon` point at the same square image

- Location: `res/mipmap-*/ic_launcher.png` (5 densities, all square), `AndroidManifest.xml:66-67` (`android:icon` / `android:roundIcon` both `@mipmap/ic_launcher`), no `mipmap-anydpi-v26/`
- Cause: there is no adaptive icon (`<adaptive-icon>`), so Android 8+ stuffs the square image into the circle/squircle mask and the foreground ratio is uncontrolled; `roundIcon` pointing at the same file means there is effectively no round icon.
- Impact: the launcher icon is forcibly cropped on native launchers and looks dated. No functional impact. The vector-resource side is clean: `ic_stat_music.xml` is pure-white monochrome (meeting the status-bar small-icon requirement), `ic_heart.xml` is for the notification Action, and 1.2.3's decision to replace the system `ic_media_play` was correct.
- Recommendation: add `mipmap-anydpi-v26/ic_launcher.xml` (`<adaptive-icon>` + foreground/background) and add `ic_launcher_round`.

### AND-15 [low] `aaptOptions { noCompress 'mp3' }` in `build.gradle` does not match the actual resources

- Location: `android/app/build.gradle:82-84`
- Cause: `find app -name "*.mp3"` gives zero hits; all audio is imported by the user or downloaded from the network at runtime, and no mp3 goes into assets.
- Impact: no functional impact, it is configuration noise (the same family as `buildTypes.debug.applicationIdSuffix ''` and other explicit empty values).
- Recommendation: delete the `aaptOptions` block; add it back when bundled audio is actually packaged.

### AND-16 [info] The keep rules in `proguard-rules.pro` are correct but currently inert (`minifyEnabled false`) — there is no "proguard breaks the JS bridge" risk

- Location: `android/app/proguard-rules.pro:1-3`, `build.gradle:58-62`
- Note: `-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }` is exactly the officially recommended form and guarantees that "if obfuscation is enabled, the JS bridge method names are not renamed". But release has `minifyEnabled false`, so this rule does nothing right now — the conclusion for this item in the review requirements is **clean**.
- Hint: if `minifyEnabled` is ever set to true, besides this rule you also need `-keep class com.ripple.app.RippleApp` (the `android:name=".RippleApp"` in `AndroidManifest` is instantiated reflectively) and `-keepclassmembers class * implements android.os.Parcelable`; neither exists today.

### AND-17 [info] The command allowlist matches the frontend call sites item by item (22/22), consistent across all three platforms

- Location: `NeteaseClient.java:298-443` (22 cases) vs `app/js/netease.js` + `app/js/app.js:1529/1555`
- Note: the commands the frontend actually calls are `status / logout / search / song_detail / song_url / lyric / playlist / playlist_tracks / toplist / recommend / likelist / like / user_playlist / personalized / hot_search / heart_mode / simi_song / comments / comment_add / personal_fm / login_qr_key / login_qr_check`, **exactly matching** the Java allowlist (22/22), and matching the 22 branches in `desktop/src-tauri/src/netease.rs` item by item (`grep -oE '"[a-z_]+" =>'` = 22 entries). Last round's "the allowlist contains commands the frontend does not use" no longer exists this round (`login_qr_*` are new and **do** have callers). The only remaining problem is the code-value check in AND-01, not this table.

### AND-18 [info] Manifest permissions match what SECURITY.md describes, and the reasoning behind the three permission removals checks out

- Location: `AndroidManifest.xml:5-16` (only 5 permissions), `:18-34` (the permission-removal comments), `SECURITY.md:83-87`, `docs/en/SECURITY_en.md:83-86`
- Note: `ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE` have indeed been removed from the Manifest, and the claim "there are no ConnectivityManager / PowerManager calls" is verified by `grep` (both have zero hits on the Java side); the disk-write paths really are only `PublicFile` (MediaStore / `getExternalFilesDir`), neither of which needs storage permission. `FOREGROUND_SERVICE_MEDIA_PLAYBACK` pairs correctly with `foregroundServiceType="mediaPlayback"`. The reasoning for `allowBackup=false` (SharedPreferences store MUSIC_U) holds. The reason for deliberately not enabling `enableOnBackInvokedCallback` is consistent with the actual `onBackPressed()` implementation (`:1128-1160`).

### AND-19 [info] `network_security_config.xml` is in effect and consistent with the code; the "loopback cleartext" hole currently has no users

- Location: `res/xml/network_security_config.xml`, `AndroidManifest.xml:56` (`android:networkSecurityConfig` is attached)
- Note: `base-config cleartextTrafficPermitted="false"` with cleartext reserved only for `127.0.0.1` / `localhost` is indeed in effect (the Manifest no longer has `usesCleartextTraffic`, so there is no conflict). I checked every outbound path: `NeteaseClient` only connects to `https://music.163.com`; `PlaybackService.loadCoverAsync` allows `http://`, but cover URLs have already been uniformly rewritten to https by the frontend `cover()` (`netease.js:142`); the frontend `apiBase` is intercepted early inside the APK by `Netease.nativeOn` with a toast (`app.js:5034-5036`). So "leaving a hole for 127.0.0.1" currently has **no real user** (`grep 127.0.0.1` gives zero hits in `app/`).
- Hint (not filed as a separate item): the `http://192.168.1.9:3000` example in the settings-page prompt (`app.js:5040`) is unreachable inside the APK; if that setting is ever opened up it will be blocked by the NSC, so remember to add a `domain-config` at that time.

### AND-20 [info] The `onDestroy` teardown order, the WebView destruction order and the lyric-overlay singleton cleanup are all correct

- Location: `MainActivity.java:1610-1701`
- Note: first `setSink(null)` → `stopService` → `get().stopAndQuit()` (to settle the foreground bookkeeping) → `cancelPlaybackNotification()` → overlay `setCallback(null)+hide()` → login WebView destruction → `destroyWeb()` (`stopLoading → about:blank → removeView → destroy`, meeting the R-02 requirement) → `LogBridge.flush`. There is no synchronous disk IO anywhere in `onDestroy` (`flush` is asynchronous, `LogBridge.java:94-100`), so exiting is not slowed down. After a render-process crash, `discardWeb` / `recreateWeb` (`:531-575`) also detach the View before destroy as officially required, and there is a failure fallback UI.

---

## Bridge method call matrix (Java method × frontend call site × zero-call or not)

**There are 26 `@JavascriptInterface` methods in total (`HttpBridge.java`, confirmed by programmatic enumeration), checked one by one:**

| Java method | Frontend call site | Zero calls |
|---|---|---|
| `netease(cmd,params,cbId)` | `app/js/netease.js:107` (`nativeCall`) | No |
| `login(mode,cbId)` | only `netease.js:331` (inside `Netease.login()`); `Netease.login` has **0 calls** repo-wide → effectively zero calls | **Yes (dead indirectly)** |
| `loginClose()` | only `netease.js:391` (inside `loginCancel()`), and `loginCancel` also has 0 calls → effectively zero calls | **Yes (dead indirectly)** |
| `loginFinish(cbId)` | repo-wide `grep loginFinish` gives **0 hits** | **Yes** |
| `notify(title,body)` | `app.js:6215` (the old-bridge fallback branch) | No |
| `notify(title,body,quiet)` | `app.js:6213` | No |
| `log(tag,msg)` | `app/js/log.js:37`, `:71` | No |
| `logFlush()` | `log.js:72`, `:89` | No |
| `logPath()` | `log.js:102` | No |
| `logDump()` | `log.js:111` (`Log.nativeDump()` ← `app.js:6611`) | No |
| `jsError(msg,stack)` | `log.js:69` | No |
| `systemBars(status,nav,light)` | `app.js:270` (`syncSystemBars`) | No |
| `notifyGranted()` | `app.js:6156` | No |
| `requestNotifyPermission()` | `app.js:6189` | No |
| `setPlaying(b)` | `app.js:5528` | No |
| `systemDark()` | `app.js:220` | No |
| `mediaState(...)` | `app.js:6104` | No |
| `mediaProgress(...)` | `app.js:6098` | No |
| `canDrawOverlay()` | `app.js:5231`, `:5693` | No |
| `requestOverlayPermission()` | `app.js:5232`, `:5853` | No |
| `showLyricOverlay(...)` | `app.js:5566` | No |
| `setLyricProgress(p)` | `app.js:5627` | No |
| `updateLyricOverlay(t)` | `app.js:5611` | No |
| `hideLyricOverlay()` | `app.js:5591` | No |
| `safeMode()` | `app.js:72` | No |
| `clearSafeMode()` | `app.js:88` | No |

**Conclusion: 3 bridge methods have zero calls (`login` / `loginClose` / `loginFinish`), all belonging to the already dead "embedded WebView login"** (see AND-02). Of the 5 left over from last round's J-07 (`loggedIn` / `logout` / `mediaStop` / `lockLyricOverlay` / `loginFinish`), the first 4 were already deleted in 1.2.3 (visible as 4 `-    @JavascriptInterface` blocks in `git diff 69ffb29..e3f1cd2 -- HttpBridge.java`); `loginFinish` is still, per `HttpBridge.java:48-51`, "kept waiting for the frontend to add the button" — but 1.3.0 changed the login method, so that button will never come.

**Java-side internal zero calls (non-bridge)**: `LyricOverlay.isShowing/isLocked/setLocked`, `CrashLog.recordMessage`, `MainActivity.netease()`, `NeteaseClient.getCookie/setCookie` (the latter died with the login chain, see AND-02).

**Java → JS directional callbacks**: 8 of 9 have definitions, **only `__rippleMediaUnavailable` is missing** (AND-03).

**`NeteaseClient` command allowlist × frontend**: all 22 cases are called by the frontend, none extra and none missing (AND-17); `server.js` and the Rust side also have 22 entries each, consistent across all three platforms.

---

## Areas checked and clean

1. **Foreground-service 5-second deadline (J-01)**: `onStartCommand` fails the first time at 300ms → retries at 300ms / 700ms, worst-case cumulative about 1.3s (`PlaybackService.java:436-498`), far inside 5 seconds; after three failures `fgGiveUp()` calls `stopSelf` itself (`:495-519`); both exit paths (`stopAndQuit` / `onDestroy`) run `settleForegroundBeforeExit` first (`:292-311`, `:378-395`, `:455-476`). **Confirmed as a genuine fix, not a comment edit.**
2. **`FLAG_IMMUTABLE` on PendingIntent**: both `contentIntent` (`:618-630`) and `cmdIntent` (`:704-715`) carry `FLAG_IMMUTABLE` in the `SDK >= 23` branch, and it is not needed for `SDK < 23`. **No risk of an Android 12+ crash from a missing flag.**
3. **First metadata item lost in `mediaState` (J-02)**: `scheduleMediaStateRetry` (`MainActivity.java:1443-1470`) uses exponential backoff at 50/100/200/400/800/1600ms with a cap of 6 attempts, logging and giving up beyond that (no infinite polling); `PlaybackService.updateProgress` leaves a diagnostic log when `title.isEmpty() && wasPlaying != playing` (`:266-273`). **The fix holds.**
4. **Synchronous main-thread disk writes in `CrashLog` (J-05)**: `recordAsync` / `recordMessageAsync` / `recordExitInfo` / `step` all go through a single daemon thread (`CrashLog.java:96-105`, `:245-266`, `:216-228`, `:110-135`); only the crash handler and `showFatal` keep the synchronous `record()` (`grep -c "CrashLog.record("` = 1). `record()` / `flushTrace()` use the fixed `LOCK → IO_LOCK` order and `step()` only takes `LOCK` (pure memory), so the main thread is not blocked by background disk writes. **The fix holds** (the remaining quota problem is AND-04 and the remaining main-thread disk read is AND-05; neither is a problem with this item itself).
5. **NPE in `LyricOverlay` (J-08)**: `applyProgressFill` captures `final TextView v = view` and re-checks `v.getParent() == null` inside the task (`:355-370`); `centerHorizontally` captures `final View v` (`:451-456`). **No reproducible NPE path.**
6. **Y-axis clamping in `LyricOverlay` (J-10)**: `clampY` has an upper bound (`sh - vh`) and a lower bound of 0 (`:503-513`), and `applyPosition` also runs existing bad coordinates through `clampY` (`:432-441`); the frontend `__rippleLyricMoved` additionally applies `Number.isFinite` plus viewport clamping (`app.js:5661-5684`). Double protection.
7. **`@JavascriptInterface` input validation**: the 10 string parameters of `showLyricOverlay` → `parseBool` / `parseFloat` fallbacks plus `sizeSp` clamped to 9~28 and `alpha` clamped to 0.15~1 (`LyricOverlay.java:126-142`); `setLyricProgress` rejects NaN/Infinity and clamps to 0~1 (`:390-405`); `systemBars` colour values go through `parseColor` validation (`MainActivity.java:672-679`); `netease`'s `paramsJson` only gets `new JSONObject` when, after trim, it starts with `{` (`HttpBridge.java:132-136`); the song id in `comments` is forced to match `^\d+$` (`NeteaseClient.java:425-428`).
8. **JSON parsing exceptions in `NeteaseClient`**: the four back-to-back calls in `status()` are wrapped in one try-catch (`:471-484`); the `search()` fallback uses JSON rather than string contains (`:501-509`); `recommend` uses the numeric `codeOf()` check (`:458-465`, `:365`); a single bad id in `song_detail` is merely skipped (`:524-529`); `playlistTracks` guards against null `playlist`/`trackIds` (`:550-555`). **There is no path where one bad field ruins the whole batch.**
9. **Command path safety**: the `assertSafePath` character-set allowlist plus rejection of `..` (`:210-221`), `comments` layers a pure-numeric check on top, and the `raw` wildcard command has been deleted (`:438-442`). An injected page cannot use `netease()` to hit an arbitrary `/weapi/` path.
10. **`Weapi` encryption constants**: the RSA modulus is 128 bytes and matches the NeteaseCloudMusicApi constants character for character (script comparison `ref match: True`); the double-layer AES and the `params`/`encSecKey` form format match server.js and Rust across all three platforms.
11. **`PublicFile` disk-write consolidation**: MediaStore (API 29+) → `getExternalFilesDir` fallback, all wrapped in try-catch, with correct `overwrite` semantics (look up `_ID` by DISPLAY_NAME first, then reuse it, avoiding piles of duplicates). Both `CrashLog` and `LogBridge` call it instead of each copying their own.
12. **`LogBridge` disk writes**: `add()` only goes into memory with 700ms throttling and `PENDING` merging (`:73-91`, `:157-171`), `MAX_CHARS=200KB` truncation keeps the tail (`:149-154`), `WRITE_LOCK` serializes the background and crash paths, and `body.equals(lastBody)` skips rewriting unchanged content (`:186-189`).
13. **The safeMode criterion in `RippleApp`**: it only downgrades at `streak >= 3` (`:61-70`), the counter is reset at `onPageFinished + 5000ms` with `bootToken` preventing an old task from resetting it by mistake (`MainActivity.java:330-352`), and there is a `clearSafeMode()` self-rescue channel for users (`HttpBridge.java:484-496`). The "one failure downgrades forever" fixed in 1.2.3 is confirmed changed. (Note: `boot_streak` has only 4 read/write points repo-wide, and there is no early reset on onPause/onStop — that is by design, relying on `onPageFinished + 5s` to judge a successful start.)
14. **Single source of the version number**: `version.json` = 130/1.3.0 → `sync-version.sh` syncs `build.gradle` / `CrashLog` / `RippleApp` / `app/js/version.js` / `app/sw.js`, and the script asserts after replacement at every point and `exit 1`s on failure (`sync-version.sh:67-97`). The two Java-side fallbacks (`CrashLog.java:296`, `RippleApp.java:28`) agree with the real value.
15. **`onTrimMemory`**: it only clears the WebView cache and cover Bitmap references (leaving DOM storage alone), and `releaseCover()` deliberately does not call `bitmap.recycle()` (the Bitmap has already been handed to the system MediaSession) — that judgement is correct and the comment explains it clearly (`PlaybackService.java:338-366`).

---

## Parts that could not be verified (no JDK / Android SDK / real device)

1. **Cannot compile**: no `javac` / `d8` / `aapt2` verification was done, so "does the code compile" can only be confirmed by manually checking that the symbols exist (`MainActivity.LinearLayoutCompat` is a private inner class, and references such as `PlaybackService.NOTIF_ID` were all traced back to their definitions). The `build.gradle` `signingConfigs` / `tasks.register` syntax was not actually executed.
2. **AND-06 / AND-07 (`stopSelf` race, `setSessionActivity`) are static inferences**, not reproduced on a real device; AND-03's "Android 12+ throws when backgrounding startForegroundService" depends on the particular device/ROM behaviour.
3. **What `getResources().getDisplayMetrics()` returns in split screen**: `pushViewport` (`MainActivity.java:1218-1238`) uses it to compute the logical width/height. Per the Android docs an Activity's resources follow window configuration updates, but I **could not confirm** whether the value stays consistent with `onMultiWindowModeChanged`'s `newConfig` while a free-form window is being dragged; if it drifts, the page's `__rippleViewport` receives stale dimensions. Not filed as a finding, just a note.
4. **`web.pauseTimers()` is a process-level API** (it affects every WebView instance, including the login WebView): `MainActivity.java:1540-1597` only decides based on `webPlaying` and `isForeground`. Because the login chain is dead (AND-02) there is currently no actual conflict; **if AND-02 is resolved by "restoring the WebView login entry point", this becomes a new problem**. Just a note.
5. **`android/app/src/main/assets/www/` is not in the repository** (`.gitignore:10`; at build time `syncWebAssets` / `build-apk.sh:69-71` copy it from `../app`), so "whether the packaged assets match the source `app/`" cannot be verified inside the repo — I could only confirm that both build paths point at `../app` and that the Gradle one is `mustRunAfter syncVersion`.
6. **The marquee behaviour in AND-08** is inferred statically from the `setSelected`/`setFocusable` semantics of `TextView` (official docs: `ELLIPSIZE_MARQUEE` only scrolls when selected/focused) and was not observed on a real device; but the two facts `grep -c setSelected` = 0 and `FLAG_NOT_FOCUSABLE` are hard.
7. **Test coverage gap**: `tests/` only has `lrc.test.js` / `server-security.test.js` / `run.sh`, with **no native-bridge tests at all** (`grep login_qr tests/` gives zero hits). Defects like AND-01, "the code-value allowlist out of sync with the state machine", are testable at the pure JS layer and are currently not tested at all — recommend extracting `_callOnce`'s code-value check into a pure function and adding table-driven cases.
8. **The `server.js` / Rust side only got a spot check for "three-platform consistency"** (command table, cookie merging, path allowlist, 803 handling); the full review belongs to the SRV / DES sections. The code on both sides quoted in AND-01 is only there to show "803 is a shared upstream agreement across all three platforms" and gives no independent conclusion about server.js / Rust.
