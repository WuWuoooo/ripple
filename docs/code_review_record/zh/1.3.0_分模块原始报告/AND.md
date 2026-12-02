# Android 原生层审查结果

- 审查对象：`/sdcard/DSHBox/ripple`（git HEAD `4ef66f3`，版本 1.3.0 / versionCode 130）
- 审查范围：`android/app/src/main/java/com/ripple/app/` 全部 11 个 Java 文件（4707 行）、`AndroidManifest.xml`、`res/xml/network_security_config.xml`、`res/values/*.xml`、`res/drawable/*.xml`、`app/build.gradle`、`proguard-rules.pro`；交叉核对 `app/js/*.js` 对 `window.RippleNative` 的调用点、`server.js` / `desktop/src-tauri/src/netease.rs` 的同构实现
- 方式：逐行通读；`grep -rn` / `grep -c` 双向核对调用链到端点（Java 方法 ↔ 前端调用 ↔ Manifest ↔ 资源）；`git diff 69ffb29..HEAD` 与 `git log -S` 区分「本轮新引入」与「历史遗留」；`node` 实测复现一处判定逻辑
- 本机无 JDK / Android SDK / 真机，全部为静态分析；无法编译、无法真机验证的部分在第 5 节逐条列出

## 摘要

| 严重度 | 条数 |
|---|---|
| blocker | 1 |
| high | 2 |
| medium | 6 |
| low | 6 |
| info | 5 |
| 合计 | 20 |

1.2.3 那轮 71 条的 Android 侧整改（J-01 ~ J-12）经逐条回源码核实**基本为真修复**：前台服务 5 秒时限（重试 300/300/700ms + 退出前 `settleForegroundBeforeExit`）、`mediaState` 首条元数据指数退避、`CrashLog` 双线程落盘与 `recordAsync`、`LyricOverlay` 的 `clampY` 与闭包捕获、Manifest 权限清理（ACCESS_NETWORK_STATE / WAKE_LOCK / WRITE_EXTERNAL_STORAGE 已删）都已落地，Manifest 与 network_security_config 跟 SECURITY.md 的描述也对得上。

但 1.3.0 引入**扫码登录**时留下一条**三端共用的阻断性缺陷**（AND-01，成功码白名单漏了 803，Java 侧新增的 `login_qr_*` 命令因此无法走完流程），以及**整条内嵌 WebView 登录链已死但没删**（AND-02，约 330 行 Java + 3 个桥方法，注释仍宣称在用）；上轮 J-03 的 `window.__rippleMediaUnavailable` 至今前端零定义（AND-03，与组长结论一致，我补上了它为什么会**必然**触发的原因）。

**最该先修三条**：AND-01（否则 1.3.0 的扫码登录根本登不进去）→ AND-02（砍掉一大块死攻击面）→ AND-03（让「后台播放受限」有提示）。

---

## 发现

### AND-01 [blocker] 扫码登录的成功码 803 不在 `_callOnce` 失败白名单里：三端扫码登录永远登不进去

- 位置：`app/js/netease.js:256-257`（成功码白名单）、`app/js/app.js:1554-1560`（轮询 catch）、`app/js/app.js:1577`（`code === 803` 分支）；Java 侧为 1.3.0 新增的 `android/app/src/main/java/com/ripple/app/NeteaseClient.java:308-310`
- 原因：1.3.0 把登录改成扫码（`login_qr_key` / `login_qr_check`），轮询状态机写了 800/801/802/803 四种码，`app.js:1577` 明确等 `code === 803` 才判成功。但所有命令都先过 `Netease.call → _callOnce`，那里的成功码白名单是：

```js
// app/js/netease.js:256-257
/* 200 = 正常；800/801/802 是扫码登录的过程态（过期/待扫/待确认），都不是错误 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801 || codeNum === 802;
if (!codeOk) { ... throw new Error(msg); }
```

  **漏了 803**（803 = 扫码成功）。上游扫码成功时回的正是 `{"code":803,...}`，于是 `_callOnce` 在 803 上直接抛错，`app.js:1554` 的 catch 把它当成「轮询期网络抖动」处理：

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

- 实测（`node`，直接复现同一段判定）：

```
$ node -e 'const n=803; console.log(n===200||n===800||n===801||n===802)'
false    → _callOnce 抛 "错误码 803"
```

  并核对了 git：`codeOk` 是 1.2.2（`69ffb29`）引入的，1.3.0 加扫码登录的 `85a0315` **没有同步这一行**（`git show 85a0315 -- app/js/netease.js | grep codeOk` 零命中）—— 属本轮新引入。
- 可复现：任意端（APK / 桌面 / 浏览器）点「登录网易云」→ 扫码 → 手机端确认 → 界面永远停在「已扫码，请在手机上点『确认登录』」，1.5 秒一轮直到 3 分钟超时报「二维码已过期」；`Log.add('LOGIN', ...)` 里持续出现 `login_qr_check` 错误日志。而账号其实**已经登录成功**（Java 的 `post() → absorbCookies` 已把 MUSIC_U 收进 jar），只能杀进程重开才进入已登录态。
- 影响：**1.3.0 的核心新功能（三端统一扫码登录）完全不可用**，且陷入「显示未登录、实际已登录」的错乱态。判 blocker 而非 medium 的原因：它挡住整个登录入口，不是某个边角。
- 建议：补 803，并把「过程态集合」提成与状态机同源的具名常量，避免第四个数再次漏网：

```js
// app/js/netease.js
const QR_STATE_CODES = [800, 801, 802, 803];   // 800 过期 / 801 待扫 / 802 待确认 / 803 成功
const codeOk = codeNum === 200 || QR_STATE_CODES.includes(codeNum);
```

  顺带注明：`tests/` 目前没有任何 `login_qr` 相关用例（第 5 节第 7 点），这正是它没被测试挡住的原因。

### AND-02 [high] 内嵌 WebView 登录链在 1.3.0 已彻底死亡但整段留着：约 330 行 Java + 3 个桥方法零调用，注释仍宣称在用

- 位置：
  - `MainActivity.java:752-1100`（`openLogin` / `isNeteaseHost` / `restoreCookie` / `muscU` / `startLoginPoll` / `harvestLogin` / `hasProfile` / `verifyCooldownMs` / `closeLogin` / `closeLoginFromWeb` / `finishLoginFromWeb`），字段 `:157 loginWeb`、`:158 loginLayer`、`:163-171` 及其余登录态字段
  - `HttpBridge.java:152-185`（`login` / `loginClose` / `loginFinish` 三个 `@JavascriptInterface`）
  - `HttpBridge.java:26`（头注释仍写「其余保留：… login / loginClose / loginFinish（内嵌官方登录页）」）、`:48-51`（「保留但前端暂时零调用…等前端补按钮」）
  - 前端唯一调用点位于 `app/js/netease.js:306-336` 的 `async login(mode)` 内部，而 `Netease.login(` 全仓 **0 调用**
- 原因：1.3.0 把登录整体换成扫码（`app/js/app.js:1446-1600`，`chooseLoginMode → startQrLogin`），旧的 `Netease.login()` 随之失去调用方。逐条 grep：

```
$ grep -rnE "\.login\s*\(" app/js/*.js app/index.html
app/js/netease.js:331:            N.login(mode || 'phone', id);   ← 在 login() 定义内部，定义本身无人调用

$ grep -rn "Netease\.login\|Netease.login(" app/ --include=*.js --include=*.html
（零命中）

$ grep -rn "loginClose\|loginFinish" app/ --include=*.js --include=*.html
app/js/netease.js:391:  if (N && typeof N.loginClose === 'function') N.loginClose();  ← 在 loginCancel() 内部，同样无人调用
（loginFinish 零命中）
```

  所以 `HttpBridge.login` / `loginClose` / `loginFinish` 三个桥方法实际零调用；`NeteaseClient.setCookie()`（唯一调用方 `MainActivity.java:966` harvestLogin）与 `getCookie()`（零调用）一并成为死代码。`MainActivity` 里那 330 行（含 `loginWeb` 第二个 WebView、900ms×340 次的 cookie 轮询 Handler、cookie 备份/回滚）全部走不到。
- 影响：
  1. **攻击面**：三个方法仍是 `@JavascriptInterface` 入口。`login` 会在主 Activity 上叠一个**新 WebView**（`MainActivity.java:786-800`）并加载 `https://music.163.com/...`；页面一旦被注入即可白嫖（打开会被 `isNeteaseHost` 放行的站、占内存、抢焦点）。这与 `HttpBridge.java:29-32` 自写的删除口径（「前端零调用 + Java 无内部调用 → 删」）直接冲突 —— 上轮 J-07 正是按这条删了 4 个方法。
  2. **注释撒谎**：`HttpBridge.java:26` 说这三个方法服务「内嵌官方登录页」，而 `NeteaseClient.java:34-39` 已写明「不再用内嵌 WebView 打开官方登录页」。两份注释互相矛盾。
  3. **维护成本**：`MainActivity` 1764 行里约 19% 是不会执行的登录页代码。
- 可复现：`grep -rn "Netease\.login(" app/` 零命中；在 WebView 控制台执行 `RippleNative.login('qr','x')` 仍能拉起第二个 WebView（说明它确实活着、确实可被注入页面调用）。
- 建议：二选一，别留半截。既然扫码已是唯一入口，直接删：
  - 删 `MainActivity.java:157-171` 登录字段、`:752-1100` 整段登录逻辑；同步删 `onDestroy` 里 `loginWeb.destroy()` 那段（`:1661-1673`）与 `onBackPressed` 的 `loginLayer != null` 分支（`:1130-1133`）。
  - 删 `HttpBridge.java:152-185` 三个方法 + 头注释 `:26` 与 `:48-51` 那段说明。
  - 删 `NeteaseClient.setCookie()` / `getCookie()`（`clearCookie` 与 `absorbCookies` 保留）。
  - 若确实想保留 WebView 登录作备选，则必须**先接上前端入口**（把 `Netease.login` 挂到登录弹窗的「网页登录」按钮），否则下轮审查还会提同一条。

### AND-03 [high] J-03 未修复：`window.__rippleMediaUnavailable` 前端依旧零定义，而触发条件在 Android 12+ 是必然的

- 位置：`MainActivity.java:1389-1390`（Java 调用）、`:1376-1388`（完整契约注释）；`app/js/app.js` / `app/js/netease.js` / `app/index.html` 全目录 grep `MediaUnavailable` **0 命中**
- 参照组（Java 调 JS 的 9 个回调里其余 8 个全部有定义）：`__rippleNativeResult` → `netease.js:17`、`__rippleBack` → `app.js:3345`、`__rippleMediaCmd` → `app.js:6113`、`__rippleMediaSeek` → `app.js:6130`、`__rippleLyricTap` → `app.js:5646`、`__rippleLyricMoved` → `app.js:5660`、`__rippleNotifyPerm` → `app.js:6175`、`__rippleSystemTheme` → `app.js:201`、`__rippleViewport` → `app.js:3321`
- 原因：与组长结论一致（未重复查，独立复核了 grep 与对照表）。补充一条**为什么它一定会被触发**的机制，让严重度有据：
  `applyMediaNotification`（`MainActivity.java:1352-1410`）只在 `!PlaybackService.isRunning()` 时走启动分支。targetSdk 34 下 App 在**后台**调 `startForegroundService()` 会被 Android 12+ 抛 `ForegroundServiceStartNotAllowedException`，紧随其后的 `startService()` 同样受后台启动限制约束。而这条上报只在「服务已经没了、网页还在播」时发生 —— 那时 App 几乎必然在后台（用户从通知栏恢复播放，或服务被 idleCheck 自杀后切歌）。所以「双双失败 → 走死回调」不是边角，是这条路径的主干。
- 影响：后台播放受限时通知栏/锁屏/耳机控制彻底消失且**没有任何提示**；`LogBridge` 只有一条 `MEDIA startForegroundService failed`，用户看不到。`CHANGELOG.md:250` 把这条列为「已整改的一部分」，实际只改了注释。
- 可复现：`grep -rn "__rippleMediaUnavailable" app/` 零命中；真机切后台→让服务被杀→切歌，通知不出现且界面无提示。
- 建议：前端补注册（放在 `app.js` 媒体通知区块，与 `__rippleMediaCmd` 同处），按 Java 注释已写好的契约去重：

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

  若判断不值得做，则删 `MainActivity.java:1389-1390` 的调用与 `:1376-1388` 整段契约注释 —— 现状「注释写得比实现完整」比不写更糟。

### AND-04 [medium] 非崩溃错误与真崩溃共用 10 份保留配额：故障期真崩溃的取证会被错误日志挤掉

- 位置：`CrashLog.java:245-261`（`recordAsync` → `writePrivate` + `writeDownloads(..., false)`）、`:389-405`（`writeDownloads` 里 `if (!overwrite) { prunePrivateCrashFiles; pruneDownloadCrashFiles; }`）、`:66`（`MAX_CRASH_FILES = 10`）、`:345-357`（`writePrivate` 用 `crash-<stamp>-<tag>.txt`）
- 原因：1.2.3 的 J-11 只把 **trace / exit-info** 两个高频 tag 摘到固定文件名（`writePrivateLatest` → `trace-latest.txt` / `exit-info-latest.txt`，`CrashLog.java:372-384`），**没有处理 `recordAsync`**。而 `recordAsync` 现在有 **35 个真实调用点**（实测：`LyricOverlay.java:9` + `MainActivity.java:19` + `PlaybackService.java:7`），每次生成新的 `crash-yyyyMMdd-HHmmss-<tag>.txt` 并参与 `MAX_CRASH_FILES` 淘汰。
- 影响：故障场景（ROM 省电杀后台、渲染进程反复被杀）正是 `recordAsync` 高发时；10 份配额可被几秒内刷满，**最早那份真崩溃（`uncaught-*`）被按文件名倒序删掉**。J-11 想保住的「真崩溃取证」被这条重新挤掉，且比 1.2.3 之前更隐蔽（噪音文件名与真崩溃同前缀）。
- 可复现：向 `recordAsync` 注入异常或用会触发的操作反复打点，数 `Download/Ripple-crash-*.txt` 很快超 10 份、`uncaught-*` 消失。
- 建议：非崩溃错误换独立前缀与独立配额，彻底不参与崩溃淘汰：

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

### AND-05 [medium] 冷启动时 `readPreviousExit` 在主线程读进最多 5 份进程 trace（不限长度）

- 位置：`RippleApp.java:43`（`onCreate` 里直接调）、`:93-137`（`readPreviousExit`）、`:113-123`（`info.getTraceInputStream()` 全量读入 `ByteArrayOutputStream`，`while ((n = in.read(buf)) > 0)`，**无任何长度上限**）
- 原因：1.2.3 的 J-01/J-05 把 `step()` 与 `recordExitInfo()` 的**写盘**挪到了后台线程，`recordExitInfo` 的注释还准确写了「调用点是 RippleApp.onCreate，正处在冷启动首帧之前的那段主线程上，跨进程写盘不该挡在那里」（`CrashLog.java:213`）。但 `readPreviousExit` 本身在调 `recordExitInfo` **之前**就已经在主线程做完了更重的工作：`getHistoricalProcessExitReasons(..., 0, 5)` + 逐个 `getTraceInputStream()` 读到 EOF + `bos.toString("UTF-8")`。Android 的 exit-info trace 是 **native tombstone / ANR traces 的原文**，单份可达数 MB（ANR trace 含全进程栈，大型 App 常见 1-3MB）；循环遍历最多 5 条且跳过 `EXIT_SELF`/`USER_REQUESTED` 之外的都保留。
- 影响：这是**冷启动路径上唯一一处没有上限的主线程 IO + 大字符串分配**，且恰好发生在 `Application.onCreate`（首帧之前）。若上一次是被 LMK / ANR 杀的（正是用户最常抱怨的场景），本次冷启动会先花几十到几百毫秒读几 MB trace、再分配同等大小的 String —— 叠加在 1.2.3 刚花力气优化掉的「首帧前跨进程写盘」之上，等于同一类问题换了入口复发（与上轮 J-05 的形态完全一致）。低端机上可感知为「点开图标要顿一下才出界面」。
- 可复现：`adb shell am kill com.ripple.app`（触发 LMK 类退出）后冷启动，对比 `LogBridge` 里 `APP onCreate start` 到 `UI onCreate` 之间的时间差；或把 `readPreviousExit` 临时包上计时日志。
- 建议：整段挪到后台，且给 trace 读入加硬上限：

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

  注意 `readPreviousExit` 内部只碰 `ctx` 与静态方法，挪线程无需改可见性。

### AND-06 [medium] `stopSelf()` 不带 startId：新的播放上报刚把服务拉起来，旧收尾会把它立刻停掉

- 位置：`PlaybackService.java:313-332`（`finishAndStopSelf` 末尾 `:331 stopSelf()`）、`:495-519`（`fgGiveUp` 的 `:519 stopSelf()`）、`:239-241`（`idleCheck` 调 `stopAndQuit`）、`:436-467`（`onStartCommand` 只收 `startId` 从不保存）
- 原因：无参 `stopSelf()` 是「停掉整个服务」，`stopSelf(startId)` 才是「停到这一次启动为止」。本服务被 `MainActivity` 每秒级上报反复 `startForegroundService`（`MainActivity.java:1355-1356`），而 `idleCheck` / `fgGiveUp` 的收尾都是主线程 `post` 的异步任务。时间线：idle 判定成立 → 排入 `stopAndQuit` → 同一帧内网页又上报 `mediaState` → `onStartCommand` 正常进前台 → 随后 `finishAndStopSelf()` 执行 → 服务被停，但 `MainActivity` 已判过 `isRunning()` 为 true，这一轮不会再拉起 → 通知消失直到下一次切歌。
- 影响：偶发「通知栏突然没了、要切歌才回来」，与 J-04/J-02 同族症状但成因不同（不是通知被划掉，是服务被自杀）。**说明：本条为静态推断，未在真机复现**（第 5 节）。
- 建议：把 startId 传进收尾路径：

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

### AND-07 [medium] MediaSession 从未 `setSessionActivity`：点锁屏/媒体卡片主体回不到 App

- 位置：`PlaybackService.java:146-172`（`new MediaSession(this, "Ripple")` + `setFlags` + `setCallback`，全程无 `setSessionActivity`）、`:618-630`（只给 Notification 设了 `contentIntent`）
- 原因：`Notification.MediaStyle` 卡片在锁屏/媒体面板上的点击行为由 **MediaSession 的 sessionActivity** 决定，而不是 Notification 的 `contentIntent`。本实现只设了后者，于是「点展开的媒体卡片主体」不会拉起 `MainActivity`，而点通知本体可以 —— 两处行为不一致。
- 影响：锁屏/通知中心里最自然的手势（点卡片回 App）失效，用户只能去点更窄的通知横幅。属「通知栏控件」体验缺口。**说明：依据 Android 官方 `MediaSession#setSessionActivity` 语义静态推断，本机无真机未实测**。
- 建议：

```java
// onCreate 内，session 建好之后
PendingIntent open = contentIntent();
if (open != null) session.setSessionActivity(open);
```

### AND-08 [medium] 长歌词「走跑马灯」是空头承诺：从未 `setSelected(true)`，且窗口 `FLAG_NOT_FOCUSABLE` 永远拿不到焦点

- 位置：`LyricOverlay.java:224-241`（`setSingleLine` / `setEllipsize(MARQUEE)` / `setMarqueeRepeatLimit(-1)` / `setHorizontallyScrolling(true)` / `setMaxWidth(...)`，紧跟注释「长歌词别把窗口撑出屏幕：给一个上限，超了走跑马灯」）、`:258` 与 `:516`（`lp.flags` 恒含 `FLAG_NOT_FOCUSABLE`）
- 原因：`TextView` 的 `ELLIPSIZE_MARQUEE` 只在视图 **selected 或 focused** 时才滚动，Android 官方文档与 `TextView.onFocusChanged`/`setSelected` 的语义都是如此；不选中时它表现为**直接裁切**（连省略号都没有）。本实现既没有 `view.setSelected(true)`，又因为 `FLAG_NOT_FOCUSABLE` 永远无法获得焦点 → 跑马灯永不启动。
- 影响：超过 `screenW - 24dp` 的长歌词被**静默截断且没有任何视觉提示**（不是省略号、不是滚动）。这正是「注释与实现不符」的典型：注释承诺跑马灯，实际是硬裁。用户会觉得「歌词显示被切掉了」。
- 可复现：播放一首含超长歌词行的歌（或把 `sizeSp` 调到 28 让常见行超宽），观察长行尾部被裁掉、不滚动。
- 附带发现（同一处）：`configure()` 里 `final boolean reposition = (this.posX < 0 || this.posY < 0) || nx >= 0 || ny >= 0;`（`:156`）—— `nx >= 0 || ny >= 0` 等价于「输入不是负数」，而 `posX/posY` 已被上一行赋值成 `nx < 0 ? -1 : nx`，所以该表达式**恒为 true**（`nx>=0` 与 `posX>=0` 同真同假）。这不是 bug（每次 configure 都重新摆位恰好是想要的行为），但这段布尔推理是死的，读者会以为存在「不需要重新摆位」的分支。建议直接删掉变量、无条件 `applyPosition()`。
- 建议：

```java
view.setSingleLine(true);
view.setEllipsize(TextUtils.TruncateAt.MARQUEE);
view.setMarqueeRepeatLimit(-1);
view.setHorizontallyScrolling(true);
view.setSelected(true);      // ← 缺这一行，跑马灯才会滚
```

  若判断「状态栏歌词滚动会分心、硬裁才是本意」，则把注释改成「超长部分直接裁切，不滚动」，别留空头承诺。

### AND-09 [medium] 主 WebView 的 `shouldOverrideUrlLoading` 对任意 scheme 一律 `startActivity`，没有能力探测

- 位置：`MainActivity.java:413-437`
- 原因：只放行 `file` / `about` / `http(s)+localhost`，其余**所有** scheme 都拼成 `Intent.ACTION_VIEW` 直接丢给系统：

```java
if ("file".equals(scheme) || "about".equals(scheme)) return false;
if (scheme.startsWith("http") && "localhost".equals(u.getHost())) return false;
try { Intent it = new Intent(Intent.ACTION_VIEW, u); ... startActivity(it); }
```

  `data:` / `blob:` / `intent:` / `javascript:` 全部走这条路，结果只有一句「没有可以打开该链接的应用」toast。对照：登录 WebView 的同类钩子（`:826-840`）有 `javascript:` 放行 + `isNeteaseHost` 后缀校验，主 WebView 反而更粗糙。
- 影响（**如实降级**）：我 grep 了 `app/index.html` 与 `app/js/*.js`，页面里**没有任何 `https?://` 外链**（`href="http` 零命中），`javascript:` 只出现在 3 处注释与一个 URL 白名单正则（`app.js:544/552/555`），不是可点链接。所以当前没有实际受害路径 —— 这是**纵深防御缺口**而非现存缺陷，故给 medium 而非 high。一旦将来加外链、或动态注入的评论/歌词内容里出现 `data:` 图链，就会立刻暴露。
- 建议：明确分派，别一律 ACTION_VIEW：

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

### AND-10 [low] `quote()` 不转义 U+2028/U+2029：payload 含行分隔符时回调变 SyntaxError，前端记成「请求超时」

- 位置：`MainActivity.java:1105-1126`（`quote`）、`:1091-1104`（`replyToWeb` 拼 JS 字面量）
- 原因：`quote` 的转义表只有 `"` `\` `\n` `\r` `\t` 与 `c < 0x20`（实测 `grep -rn "2028\|2029" *.java` 零命中）。U+2028 / U+2029 在 ES2019 之前是合法的 JS 行终止符，出现在字符串字面量里就是语法错误；API 26~28 与未更新的 Android System WebView（Chromium < 66）仍是老规范。这类字符会真实出现在评论正文 / 歌名 / 歌词 / 签名里（复制粘贴来的内容）。
- 影响：该条命令的 `evaluateJavascript` 静默失败 → 回调永不到达 → 前端 `_pending` 等到超时，用户看到「请求超时（comments）」，而 `HttpBridge` 日志显示请求成功。与 1.2.3 修掉的「迟到回调被吞」是同一种「成功却被报失败」。
- 建议：

```java
case '\u2028': b.append("\\u2028"); break;
case '\u2029': b.append("\\u2029"); break;
```

  更稳的是 `replyToWeb` 不再手写字面量，改用 Android 自带 `org.json.JSONObject.quote()`（已正确处理这两个字符）。

### AND-11 [low] `show()` 先摆位后 addView：开启歌词浮层时多一次跨进程 `updateViewLayout`（非功能错误）

- 位置：`LyricOverlay.java:283-305`（`hide` 清 `added`/`view`/`lp` 与 `text`，**不清 `posX`/`posY`**）、`:261-275`（`show` 里的 `placeDefault → applyPosition`）
- 原因：`hide()` 的注释专门解释了「必须把 text 一起清掉」，但同样的理由对位置不成立时就没人管了。`posX/posY` 是「用户拖动后持久化的位置」，语义上应该跨 hide/show 保留 —— 所以**这不是 bug**，问题在于 `configure()` 与 `show()` 的调用顺序会让它产生一次多余的 `updateViewLayout`：`show()` 先 `placeDefault()`（用旧 posX 摆位）再 `wm.addView`，而前端紧接着的 `applySbOverlay` 往往带着同一份配置又 `configure` 一次（`app.js:5566` → `applySbOverlay` → 重排）。翻 `git show 69ffb29` 确认 1.2.2 就是这个顺序，属历史遗留。
- 影响：每次开启状态栏歌词会多一次 `updateViewLayout` 跨进程调用；极端情况下（两次位置不同）可能看到一次瞬移。纯性能/顺滑度问题，不影响正确性。**降为 low，且明确标注这是「多余调用」而非「功能错误」。**
- 建议：`show()` 内改为「先 `wm.addView` 再 `placeDefault()`」，或让 `configure` 与 `show` 合并成一次调用（前端本来就在 `applySbOverlay` 里连着调两者）。

### AND-12 [low] 死方法若干（零调用、无反射可能）

- 位置与证据（全部 `grep -rn` 确认零调用；这些类都不做反射/序列化，`@JavascriptInterface` 已单独核对过不在其列）：
  - `LyricOverlay.java:102` `isShowing()` —— 零调用（`MainActivity.java:1304` 的注释还专门写「不判断 isShowing()」）
  - `LyricOverlay.java:106` `isLocked()` —— 零调用
  - `LyricOverlay.java:202` `setLocked()` —— 零调用（锁定状态由 `showLyricOverlay` 一次性带下）
  - `CrashLog.java:317` `recordMessage()`（同步版） —— 零调用（调用点全走 `recordMessageAsync`）
  - `MainActivity.java:1125` `netease()` 访问器 —— 零调用
- 影响：与 `HttpBridge` 那条「零调用就删」的自写口径不一致，会让下轮审查重复提。
- 建议：删。若要保留 `LyricOverlay.setLocked` 作为未来入口，就在类注释里写明「当前无调用方」。

### AND-13 [low] `CrashLog.java:322` 注释仍写「1.2.2 (122)」：版本号注释漂移

- 位置：`CrashLog.java:321-322`
- 原因：`versionOf` 的 javadoc 写 `真实版本号（"1.2.2 (122)" 这种形状）`，实际常量已是 `1.3.0 (130)`（`:296`），而 `sync-version.sh` 的 `sed` 只改 `version: x.y.z (` 那一行、不管这句注释。与上轮 U-01（`MainActivity:384` 的「1.3.x」）同族 —— 上轮那处已修（实测 `grep "1.3.x"` 零命中），这里漏了。
- 建议：改成不含具体版本的描述：`真实版本号（versionName + versionCode 的形状）`。

### AND-14 [low] 无 adaptive icon：`roundIcon` 与 `icon` 指同一份方图

- 位置：`res/mipmap-*/ic_launcher.png`（5 种密度，均方图）、`AndroidManifest.xml:66-67`（`android:icon` / `android:roundIcon` 同为 `@mipmap/ic_launcher`）、无 `mipmap-anydpi-v26/`
- 原因：没有自适应图标（`<adaptive-icon>`），Android 8+ 会把方图塞进圆形/方圆形蒙版，前景比例不受控；`roundIcon` 指同一份等于没有圆图标。
- 影响：桌面图标在原生启动器上被强制裁剪，显旧。不影响功能。矢量资源侧是干净的：`ic_stat_music.xml` 是纯白单色（符合状态栏小图标要求），`ic_heart.xml` 供通知 Action 用，1.2.3 换掉系统 `ic_media_play` 的判断是对的。
- 建议：加 `mipmap-anydpi-v26/ic_launcher.xml`（`<adaptive-icon>` + foreground/background），并补 `ic_launcher_round`。

### AND-15 [low] `build.gradle` 的 `aaptOptions { noCompress 'mp3' }` 与实际资源不符

- 位置：`android/app/build.gradle:82-84`
- 原因：`find app -name "*.mp3"` 零命中；音频全部运行时由用户导入/网络下载，没有 mp3 进 assets。
- 影响：无功能影响，属配置噪音（同类还有 `buildTypes.debug.applicationIdSuffix ''` 这种显式空值）。
- 建议：删 `aaptOptions` 块；将来真打包内置音频再加回来。

### AND-16 [info] `proguard-rules.pro` 的 keep 规则正确，但当前不生效（`minifyEnabled false`）—— 不存在「proguard 破坏 JS 桥」的风险

- 位置：`android/app/proguard-rules.pro:1-3`、`build.gradle:58-62`
- 说明：`-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }` 正是官方推荐写法，能保证「若开启混淆，JS 桥方法名不被改名」。但 release 的 `minifyEnabled false`，这条规则现在不起作用 —— 审查要求里这一项的结论是**干净**。
- 提示：将来若把 `minifyEnabled` 改成 true，除这条外还需补 `-keep class com.ripple.app.RippleApp`（`AndroidManifest` 的 `android:name=".RippleApp"` 由反射实例化）与 `-keepclassmembers class * implements android.os.Parcelable`，当前都没有。

### AND-17 [info] 命令白名单与前端调用逐条对齐（22/22），三端一致

- 位置：`NeteaseClient.java:298-443`（22 个 case）vs `app/js/netease.js` + `app/js/app.js:1529/1555`
- 说明：前端真实调用的命令为 `status / logout / search / song_detail / song_url / lyric / playlist / playlist_tracks / toplist / recommend / likelist / like / user_playlist / personalized / hot_search / heart_mode / simi_song / comments / comment_add / personal_fm / login_qr_key / login_qr_check`，与 Java 白名单**完全一致（22/22）**，也与 `desktop/src-tauri/src/netease.rs` 的 22 个分支逐条一致（`grep -oE '"[a-z_]+" =>'` = 22 条）。上轮「白名单里有前端不用的命令」在本轮已不复存在（`login_qr_*` 是新增且**真有**调用方）。唯一残留问题在 AND-01 的码值判定，不在这张表。

### AND-18 [info] Manifest 权限与 SECURITY.md 描述一致，三处删权限的论证经核对成立

- 位置：`AndroidManifest.xml:5-16`（仅 5 条权限）、`:18-34`（删权限注释）、`SECURITY.md:83-87`、`docs/en/SECURITY_en.md:83-86`
- 说明：`ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE` 确已从 Manifest 删除，且「没有 ConnectivityManager / PowerManager 调用」的主张经 `grep` 核实（两者在 Java 侧零命中）；落盘路径确实只有 `PublicFile`（MediaStore / `getExternalFilesDir`）两条，都不依赖存储权限。`FOREGROUND_SERVICE_MEDIA_PLAYBACK` 与 `foregroundServiceType="mediaPlayback"` 配对正确。`allowBackup=false` 的论证（SharedPreferences 存 MUSIC_U）成立。`enableOnBackInvokedCallback` 刻意不开的理由与 `onBackPressed()` 实际实现一致（`:1128-1160`）。

### AND-19 [info] `network_security_config.xml` 已生效且与代码一致，「loopback 明文」这条口子目前没有使用者

- 位置：`res/xml/network_security_config.xml`、`AndroidManifest.xml:56`（`android:networkSecurityConfig` 已挂上）
- 说明：`base-config cleartextTrafficPermitted="false"` + 只给 `127.0.0.1` / `localhost` 留明文，确实生效（Manifest 已无 `usesCleartextTraffic`，无冲突）。核对了所有出网路径：`NeteaseClient` 只连 `https://music.163.com`；`PlaybackService.loadCoverAsync` 允许 `http://` 但封面 URL 经前端 `cover()` 已统一改写为 https（`netease.js:142`）；前端 `apiBase` 在 APK 内被 `Netease.nativeOn` 提前拦并 toast（`app.js:5034-5036`）。所以「给 127.0.0.1 留口子」目前**没有真实使用者**（`grep 127.0.0.1` 在 `app/` 零命中）。
- 提示（不单列条目）：设置页 prompt 举例的 `http://192.168.1.9:3000`（`app.js:5040`）在 APK 内永远走不到；若将来放开这条设置会被 NSC 挡掉，届时记得同步加 `domain-config`。

### AND-20 [info] `onDestroy` 收尾顺序、WebView 销毁顺序、歌词浮层单例清理都正确

- 位置：`MainActivity.java:1610-1701`
- 说明：先 `setSink(null)` → `stopService` → `get().stopAndQuit()`（补前台销账）→ `cancelPlaybackNotification()` → 浮层 `setCallback(null)+hide()` → 登录 WebView 销毁 → `destroyWeb()`（`stopLoading → about:blank → removeView → destroy`，符合 R-02 要求）→ `LogBridge.flush`。`onDestroy` 内没有任何同步磁盘 IO（`flush` 是异步的，`LogBridge.java:94-100`），不会拖慢退出。渲染进程崩溃后的 `discardWeb` / `recreateWeb`（`:531-575`）也按官方要求先摘 View 再 destroy，并有失败兜底界面。

---

## 桥方法调用矩阵（Java 方法 × 前端调用点 × 是否零调用）

**`@JavascriptInterface` 共 26 个方法（`HttpBridge.java`，程序化枚举确认），逐个核对：**

| Java 方法 | 前端调用点 | 零调用 |
|---|---|---|
| `netease(cmd,params,cbId)` | `app/js/netease.js:107`（`nativeCall`） | 否 |
| `login(mode,cbId)` | 仅 `netease.js:331`（在 `Netease.login()` 内部）；`Netease.login` 全仓 **0 调用** → 实际零调用 | **是（间接死）** |
| `loginClose()` | 仅 `netease.js:391`（在 `loginCancel()` 内部），`loginCancel` 亦 0 调用 → 实际零调用 | **是（间接死）** |
| `loginFinish(cbId)` | 全仓 `grep loginFinish` **0 命中** | **是** |
| `notify(title,body)` | `app.js:6215`（老桥兜底分支） | 否 |
| `notify(title,body,quiet)` | `app.js:6213` | 否 |
| `log(tag,msg)` | `app/js/log.js:37`、`:71` | 否 |
| `logFlush()` | `log.js:72`、`:89` | 否 |
| `logPath()` | `log.js:102` | 否 |
| `logDump()` | `log.js:111`（`Log.nativeDump()` ← `app.js:6611`） | 否 |
| `jsError(msg,stack)` | `log.js:69` | 否 |
| `systemBars(status,nav,light)` | `app.js:270`（`syncSystemBars`） | 否 |
| `notifyGranted()` | `app.js:6156` | 否 |
| `requestNotifyPermission()` | `app.js:6189` | 否 |
| `setPlaying(b)` | `app.js:5528` | 否 |
| `systemDark()` | `app.js:220` | 否 |
| `mediaState(...)` | `app.js:6104` | 否 |
| `mediaProgress(...)` | `app.js:6098` | 否 |
| `canDrawOverlay()` | `app.js:5231`、`:5693` | 否 |
| `requestOverlayPermission()` | `app.js:5232`、`:5853` | 否 |
| `showLyricOverlay(...)` | `app.js:5566` | 否 |
| `setLyricProgress(p)` | `app.js:5627` | 否 |
| `updateLyricOverlay(t)` | `app.js:5611` | 否 |
| `hideLyricOverlay()` | `app.js:5591` | 否 |
| `safeMode()` | `app.js:72` | 否 |
| `clearSafeMode()` | `app.js:88` | 否 |

**结论：零调用桥方法 3 个（`login` / `loginClose` / `loginFinish`），全部属于已死的「内嵌 WebView 登录」**（见 AND-02）。上轮 J-07 剩下的 5 个（`loggedIn` / `logout` / `mediaStop` / `lockLyricOverlay` / `loginFinish`）里前 4 个已在 1.2.3 删除（`git diff 69ffb29..e3f1cd2 -- HttpBridge.java` 可见 4 个 `-    @JavascriptInterface` 块），`loginFinish` 仍在按 `HttpBridge.java:48-51` 的说法「保留等前端接按钮」—— 但 1.3.0 换了登录方式，这个按钮永远不会来了。

**Java 侧内部零调用（非桥）**：`LyricOverlay.isShowing/isLocked/setLocked`、`CrashLog.recordMessage`、`MainActivity.netease()`、`NeteaseClient.getCookie/setCookie`（后者随登录链死亡，见 AND-02）。

**Java → JS 方向性回调**：9 个里 8 个有定义，**唯独 `__rippleMediaUnavailable` 缺失**（AND-03）。

**`NeteaseClient` 命令白名单 × 前端**：22 个 case 全部被前端调用，无多余无缺失（AND-17）；`server.js` 与 Rust 侧同为 22 条，三端一致。

---

## 已检查且干净的方面

1. **前台服务 5 秒时限（J-01）**：`onStartCommand` 首次失败 300ms → 重试 300ms / 700ms，最坏累计约 1.3s（`PlaybackService.java:436-498`），远在 5 秒内；三次失败 `fgGiveUp()` 主动 `stopSelf`（`:495-519`）；两条退出路径（`stopAndQuit` / `onDestroy`）都先走 `settleForegroundBeforeExit`（`:292-311`、`:378-395`、`:455-476`）。**确认是真修复，不是改注释。**
2. **PendingIntent 的 `FLAG_IMMUTABLE`**：`contentIntent`（`:618-630`）与 `cmdIntent`（`:704-715`）都在 `SDK >= 23` 分支带 `FLAG_IMMUTABLE`，`SDK < 23` 时不需要。**无 Android 12+ 缺 flag 的崩溃风险。**
3. **`mediaState` 首条元数据丢失（J-02）**：`scheduleMediaStateRetry`（`MainActivity.java:1443-1470`）按 50/100/200/400/800/1600ms 指数退避、上限 6 次，超限记日志放弃（不无限轮询）；`PlaybackService.updateProgress` 在 `title.isEmpty() && wasPlaying != playing` 时留诊断日志（`:266-273`）。**修复成立。**
4. **`CrashLog` 主线程同步写盘（J-05）**：`recordAsync` / `recordMessageAsync` / `recordExitInfo` / `step` 全走 daemon 单线程（`CrashLog.java:96-105`、`:245-266`、`:216-228`、`:110-135`），只有崩溃 handler 与 `showFatal` 保留同步 `record()`（`grep -c "CrashLog.record("` = 1）。`record()` / `flushTrace()` 用 `LOCK → IO_LOCK` 固定顺序，`step()` 只拿 `LOCK`（纯内存），不会因后台写盘卡主线程。**修复成立**（残留的配额问题见 AND-04，残留的主线程读盘见 AND-05，都不是这一条本身的问题）。
5. **`LyricOverlay` 的 NPE（J-08）**：`applyProgressFill` 捕获 `final TextView v = view` 并在任务内复查 `v.getParent() == null`（`:355-370`）；`centerHorizontally` 捕获 `final View v`（`:451-456`）。**没有可复现的 NPE 路径。**
6. **`LyricOverlay` y 方向钳制（J-10）**：`clampY` 有上限（`sh - vh`）与下限 0（`:503-513`），`applyPosition` 对存量坏坐标也过一遍 `clampY`（`:432-441`）；前端 `__rippleLyricMoved` 再做 `Number.isFinite` + 视口钳制（`app.js:5661-5684`）。双保险。
7. **`@JavascriptInterface` 输入校验**：`showLyricOverlay` 的 10 个字符串参数 → `parseBool` / `parseFloat` 兜底 + `sizeSp` 钳 9~28、`alpha` 钳 0.15~1（`LyricOverlay.java:126-142`）；`setLyricProgress` 拒绝 NaN/Infinity 并钳 0~1（`:390-405`）；`systemBars` 色值走 `parseColor` 校验（`MainActivity.java:672-679`）；`netease` 的 `paramsJson` 只在 trim 后以 `{` 开头才 `new JSONObject`（`HttpBridge.java:132-136`）；`comments` 的歌曲 id 强制 `^\d+$`（`NeteaseClient.java:425-428`）。
8. **`NeteaseClient` 的 JSON 解析异常**：`status()` 的 4 连发整体 try-catch（`:471-484`）；`search()` fallback 用 JSON 而非字符串 contains（`:501-509`）；`recommend` 用 `codeOf()` 数字判定（`:458-465`、`:365`）；`song_detail` 单个坏 id 只跳过（`:524-529`）；`playlistTracks` 对 `playlist`/`trackIds` 为 null 有保护（`:550-555`）。**没有「一个坏字段毁整批」的路径。**
9. **命令路径安全**：`assertSafePath` 字符集白名单 + 拒绝 `..`（`:210-221`），`comments` 再叠一道纯数字校验，`raw` 通配命令已删除（`:438-442`）。注入页面无法借 `netease()` 打到任意 `/weapi/` 路径。
10. **`Weapi` 加密常量**：RSA 模数 128 字节、与 NeteaseCloudMusicApi 常量逐字符一致（脚本比对 `ref match: True`）；AES 双层 + `params`/`encSecKey` 表单格式与 server.js / Rust 三端一致。
11. **`PublicFile` 落盘收敛**：MediaStore（API 29+）→ `getExternalFilesDir` 兜底，全 try-catch，`overwrite` 语义正确（先按 DISPLAY_NAME 查 `_ID` 再复用，避免同名堆积）。`CrashLog` 与 `LogBridge` 都调用它，不再各抄一份。
12. **`LogBridge` 的写盘**：`add()` 只进内存 + 700ms 节流 + `PENDING` 合并（`:73-91`、`:157-171`），`MAX_CHARS=200KB` 截断保留尾部（`:149-154`），`WRITE_LOCK` 串行化后台与崩溃路径，`body.equals(lastBody)` 跳过无变化重写（`:186-189`）。
13. **`RippleApp` 的 safeMode 判据**：`streak >= 3` 才降级（`:61-70`），清零时机在 `onPageFinished + 5000ms` 且用 `bootToken` 防旧任务误清（`MainActivity.java:330-352`），并有 `clearSafeMode()` 用户自救通道（`HttpBridge.java:484-496`）。1.2.3 修掉的「一次就永久降级」确认已改。（注：`boot_streak` 全仓只有 4 个读写点，没有 onPause/onStop 的提前清零 —— 这是设计如此，靠 `onPageFinished + 5s` 判定启动成功。）
14. **版本号唯一来源**：`version.json` = 130/1.3.0 → `sync-version.sh` 同步 `build.gradle` / `CrashLog` / `RippleApp` / `app/js/version.js` / `app/sw.js`，脚本对每个点做「替换后断言」、失败即 `exit 1`（`sync-version.sh:67-97`）。Java 侧两处 fallback（`CrashLog.java:296`、`RippleApp.java:28`）与真实值一致。
15. **`onTrimMemory`**：只清 WebView cache 与封面 Bitmap 引用（不碰 DOM storage），并在 `releaseCover()` 里刻意不调 `bitmap.recycle()`（Bitmap 已交给系统 MediaSession）—— 这个判断正确，注释也解释得清楚（`PlaybackService.java:338-366`）。

---

## 未能验证的部分（无 JDK / Android SDK / 真机）

1. **无法编译**：未做 `javac` / `d8` / `aapt2` 验证，「代码能否编译」只能靠人工确认符号存在（`MainActivity.LinearLayoutCompat` 是私有内部类、`PlaybackService.NOTIF_ID` 等引用都核对到定义处）。`build.gradle` 的 `signingConfigs` / `tasks.register` 语法未实际执行。
2. **AND-06 / AND-07（`stopSelf` 竞态、`setSessionActivity`）属静态推断**，未在真机复现；AND-03 的「Android 12+ 后台 startForegroundService 抛异常」依赖具体机型/ROM 行为。
3. **`getResources().getDisplayMetrics()` 在分屏下的返回值**：`pushViewport`（`MainActivity.java:1218-1238`）用它算逻辑宽高。按 Android 文档 Activity 的 resources 会跟随窗口配置更新，但**未能确认**自由窗口拖拽过程中该值是否与 `onMultiWindowModeChanged` 的 `newConfig` 一致；若漂移，网页 `__rippleViewport` 会拿到过期尺寸。不列为发现，仅备注。
4. **`web.pauseTimers()` 是进程级 API**（影响所有 WebView 实例，含登录 WebView）：`MainActivity.java:1540-1597` 只按 `webPlaying` 与 `isForeground` 判断。因登录链已死（AND-02）当前无实际冲突；**若 AND-02 选择「恢复 WebView 登录入口」，这里会成为新问题**。仅备注。
5. **`android/app/src/main/assets/www/` 不在仓库里**（`.gitignore:10`，构建时由 `syncWebAssets` / `build-apk.sh:69-71` 从 `../app` 复制），所以「打包后的 assets 与源码 `app/` 是否一致」无法在仓库内验证 —— 只能确认两条构建路径都指向 `../app`，且 Gradle 那条 `mustRunAfter syncVersion`。
6. **AND-08 的跑马灯行为**依据 `TextView` 的 `setSelected`/`setFocusable` 语义静态推断（官方文档：`ELLIPSIZE_MARQUEE` 仅在 selected/focused 时滚动），未在真机观察；但 `grep -c setSelected` = 0 与 `FLAG_NOT_FOCUSABLE` 两处事实是硬的。
7. **测试覆盖缺口**：`tests/` 只有 `lrc.test.js` / `server-security.test.js` / `run.sh`，**没有任何原生桥相关测试**（`grep login_qr tests/` 零命中）。AND-01 这类「码值白名单与状态机不同步」的缺陷，在纯 JS 层可测而当前完全没测 —— 建议把 `_callOnce` 的码值判定抽成纯函数并加表驱动用例。
8. **`server.js` / Rust 侧只做「三端一致性」抽查**（命令表、cookie 合并、路径白名单、803 处理），完整审查属 SRV / DES 两段职责；AND-01 引用的两侧代码仅用于说明「803 是三端共同的上游约定」，未对 server.js / Rust 给独立结论。
