package com.ripple.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/**
 * 检查更新 / 下载安装包 / 拉起系统安装器。
 *
 * ===== 为什么不做「热更新」而是直接下 APK =====
 *
 * 曾经考虑过「只更新 assets/www 里的 HTML/CSS/JS，运行时重启生效」——
 * 技术上可行（本项目无 Gradle、无打包器，资源天然可替换）。
 * 但 APK 本体只有 0.6 MB，用户下载一次就完了，
 * 而热更新要引入「可写目录 + 清单签名 + 原子切换 + 自动回滚」一整套机制，
 * 复杂度和风险远高于它省下的那 0.6 MB。所以选择直接下发安装包。
 *
 * ===== 设计要点 =====
 *
 * ① **全部在后台线程跑**：检查更新是网络请求，绝不能碰 UI 线程，
 *    也不能因为 GitHub 慢就拖慢 App 启动。结果通过 Handler 回主线程。
 *
 * ② **6 小时节流**：GitHub 对未认证请求限流 60 次/小时/IP。
 *    每次冷启动都查会很快把额度烧掉（尤其用户频繁切换）。
 *    用 SharedPreferences 记上次检查时间，6 小时内直接跳过。
 *    设置页手动点「检查更新」不受此限制（用户主动要求，必须真查）。
 *
 * ③ **只认 Release 里的确切资产名**：不按「最新文件」或通配符猜，
 *    避免把别的平台包/别的分支产物下进来。
 *
 * ④ **下载后校验大小**：GitHub 给了 `size` 字段，下完必须一致。
 *    这一步不能省 —— 弱网下截断的 APK 装上去会直接崩，
 *    而用户只会觉得「更新完就坏了」。
 */
final class UpdateChecker {

    /** GitHub 仓库坐标，与 README / Release 链接保持一致 */
    private static final String REPO = "WuWuoooo/ripple";
    private static final String API_LATEST =
            "https://api.github.com/repos/" + REPO + "/releases/latest";

    /** 自动检查的节流窗口：6 小时。用户手动点不受限。 */
    private static final long AUTO_CHECK_INTERVAL_MS = 6L * 60 * 60 * 1000;

    private static final String PREF = "ripple";
    private static final String KEY_LAST_CHECK = "update_last_check";

    /** 单线程足够：检查与下载不会并发进行（用户点下载时不会再点第二次） */
    private static final ExecutorService IO = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "ripple-update");
        t.setDaemon(true);
        return t;
    });

    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private UpdateChecker() {
    }

    /** 检查结果回调（都在主线程触发） */
    interface ResultCb {
        /**
         * @param hasNew   是否有新版本
         * @param version  远端版本名（如 "1.3.5"）
         * @param code     远端 versionCode（拿不到时给 0）
         * @param notes    Release 正文摘要（可能为空）
         * @param apkUrl   对应平台的安装包下载地址（拿不到时为 null）
         * @param size     安装包字节数（拿不到时给 0）
         * @param error    出错信息；成功时为 null
         */
        void onResult(boolean hasNew, String version, int code, String notes,
                      String apkUrl, long size, String error);
    }

    /** 下载进度 / 完成回调（都在主线程触发） */
    interface DownloadCb {
        /**
         * 进度百分比。
         *
         * 1.5.3 · D-6：新增「不确定进度」取值 **-1**。
         * 服务端没给 Content-Length、Release 里也没写 size 时（expectSize=0），
         * 旧实现里 `total > 0` 那段整段跳过，于是一次 onProgress 都不推 ——
         * 进度条永远停在 0%，直到 onDone 才跳到「下载完成」。
         * 用户看到的仍然是「卡在 0%」，与 D-1 的「真卡死」在观感上无法区分。
         * 现在这种情况下按字节增量推 -1，前端把进度条切到「不确定态」。
         *
         * @param percent 0~100；-1 = 总量未知（不确定进度）
         */
        void onProgress(int percent);

        void onDone(File file);

        /**
         * 三次都失败后的最终回调。
         *
         * 1.5.3 · D-4：新增 attempts —— 实际尝试了几次。
         * 旧实现里前端文案写死「已自动重试 3 次」，而这个数是两端各写一份的
         * 常量：退避期间线程被中断（用户退出、系统回收）时循环会提前 break，
         * 实际只跑 1 次；将来把 MAX_ATTEMPTS 调到 5，前端也仍然说 3。
         * 现在把真实次数顺着回调传出去，前端不再猜。
         *
         * @param msg      用户可见的失败原因（可与技术细节不同，见 D-2）
         * @param attempts 实际尝试次数（>=1）
         */
        void onError(String msg, int attempts);

        /**
         * 正在重试（1.5.2）。
         *
         * 加这个回调而不是让重试静默进行：一次下载失败后如果界面毫无反应，
         * 用户只会看到进度条停在原地 —— 那和「卡死」在观感上没有区别，
         * 正是这次要修的问题本身。说一句「第 N 次重试」,
         * 用户就知道软件还活着、也知道大概要等多久。
         *
         * 1.5.3 · D-7：reason 改成**归类文案**（网络错误 / 校验失败 / 写入失败 /
         * 下载停滞），不再直接把 `e.getMessage()` 拼进来 ——
         * 后者会把系统英文原话（"Connection reset by peer"）塞进中文
         * 「软件日志」弹窗，属于 1.5.0 H-1 那条「系统原话不翻、用户文案走
         * i18n」边界。原始异常仍然完整进原生 LogBridge。
         *
         * 给默认空实现：HttpBridge 那边的匿名类不必强制实现它。
         */
        default void onRetry(int attempt, int max, String reason) { }

        /**
         * 退避窗口内的倒计时心跳（1.5.3 · D-3）。
         *
         * 旧实现是「先推 onRetry，再 sleep 2s/5s」：一条静态文案推完，
         * 接下来 5 秒界面完全静止 —— 没有百分比、没有倒计时、没有 spinner。
         * 用户感受是「说是在重试，但这 5 秒什么都没动」，与 1.5.1 的「卡住」
         * 相比只是多了一行字。退避是本轮**最长的纯等待段**，恰恰最需要反馈。
         *
         * @param remainingMs 距离这次退避结束还剩多少毫秒
         */
        default void onRetryTick(int attempt, int max, long remainingMs) { }

        /**
         * 退避结束、马上重新开始下载（1.5.3 · D-3）。
         *
         * 与 onRetryTick 配对：倒计时走到 0 之后要有一句「重新开始下载」，
         * 让界面从「等待中」切回「下载中」，而不是让倒计时停在 0 秒不动。
         */
        default void onRetryResume(int attempt, int max) { }
    }

    /**
     * 当前 App 的 versionCode。
     *
     * 从 PackageManager 读，而不是从 assets 的 version.js 读 ——
     * 前者是**安装包真实身份**，后者只是个资源文件，理论上可能不同步。
     * 判断「要不要更新」必须用前者。
     */
    static int currentCode(Context ctx) {
        try {
            return ctx.getPackageManager()
                    .getPackageInfo(ctx.getPackageName(), 0).versionCode;
        } catch (Throwable e) {
            return 0;
        }
    }

    static String currentName(Context ctx) {
        try {
            return ctx.getPackageManager()
                    .getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (Throwable e) {
            return "";
        }
    }

    /**
     * 检查更新。
     *
     * @param manual true = 用户在设置页主动点的，不受 6 小时节流限制
     */
    static void check(final Context ctx, final boolean manual, final ResultCb cb) {
        final Context app = ctx.getApplicationContext();
        IO.execute(() -> {
            final ResultCb safeCb = wrap(cb);
            try {
                if (!manual) {
                    long last = app.getSharedPreferences(PREF, Context.MODE_PRIVATE)
                            .getLong(KEY_LAST_CHECK, 0L);
                    long now = System.currentTimeMillis();
                    if (last > 0 && now - last < AUTO_CHECK_INTERVAL_MS) {
                        long leftH = (AUTO_CHECK_INTERVAL_MS - (now - last)) / 3600000L + 1;
                        safeCb.onResult(false, "", 0, null, null, 0,
                                "throttled:" + leftH);
                        return;
                    }
                }
                /* 先记时间再请求：即使这次请求失败，也不该在 6 小时内反复重试
                   （失败多半是网络问题，立刻重试只会继续失败并烧额度）。 */
                app.getSharedPreferences(PREF, Context.MODE_PRIVATE)
                        .edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply();

                JSONObject rel = fetchJson(API_LATEST);
                String tag = rel.optString("tag_name", "");
                String name = rel.optString("name", tag);
                /* tag 形如 v1.3.5；versionName 想要的是 1.3.5 */
                String ver = tag.startsWith("v") ? tag.substring(1) : tag;
                if (ver.isEmpty()) ver = name;
                String body = rel.optString("body", "");

                int remoteCode = parseCodeFromBody(body);

                /*
                 * 选安装包：只认 Android 的 .apk。
                 *
                 * ⚠️ 不能用「第一个资产」或「名字包含 Ripple」这种模糊判断 ——
                 * Release 里同时有 .deb / .AppImage / .zip / .exe，
                 * 下错一个就是「更新完打不开」。
                 */
                String apkUrl = null;
                long apkSize = 0;
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String n = a.optString("name", "");
                        if (n.toLowerCase(Locale.US).endsWith(".apk")) {
                            apkUrl = a.optString("browser_download_url", null);
                            apkSize = a.optLong("size", 0);
                            break;
                        }
                    }
                }

                int cur = currentCode(app);
                /* 远端 code 拿不到时退化成「版本名不同就当有更新」，
                   这是保守方向：宁可多提示一次，也不要让用户永远收不到更新。 */
                boolean hasNew = remoteCode > 0
                        ? remoteCode > cur
                        : (!ver.isEmpty() && !ver.equals(currentName(app)));

                LogBridge.add(app, "UPDATE",
                        "check: cur=" + cur + " remote=" + ver + "(" + remoteCode + ")"
                                + " hasNew=" + hasNew + " apk=" + (apkUrl != null));
                safeCb.onResult(hasNew, ver, remoteCode, body, apkUrl, apkSize, null);
            } catch (Throwable e) {
                LogBridge.add(app, "UPDATE", "check failed: " + e);
                safeCb.onResult(false, "", 0, null, null, 0, String.valueOf(e));
            }
        });
    }

    /**
     * 从 Release 正文里找 versionCode。
     *
     * 为什么需要它：GitHub Release API **不提供** versionCode，
     * 那只存在于 APK 内部。而「哪个版本更新」必须按整数比，
     * 按版本名字符串比会在 1.3.10 vs 1.3.9 上判错。
     *
     * 所以让 CI 在正文里带一行机器可读的标记，这里解析它。
     * 找不到就返回 0，调用方退化到版本名比较。
     */
    private static int parseCodeFromBody(String body) {
        if (body == null || body.isEmpty()) return 0;
        /* 期望格式：<!-- ripple-version-code: 135 --> */
        try {
            int i = body.indexOf("ripple-version-code:");
            if (i < 0) return 0;
            int j = i + "ripple-version-code:".length();
            StringBuilder sb = new StringBuilder();
            for (int k = j; k < body.length() && sb.length() < 12; k++) {
                char c = body.charAt(k);
                if (c >= '0' && c <= '9') sb.append(c);
                else if (sb.length() > 0) break;
            }
            return sb.length() == 0 ? 0 : Integer.parseInt(sb.toString());
        } catch (Throwable e) {
            return 0;
        }
    }

    /**
     * 打开一个**只允许 https** 的连接（审查 1.4.0 · N-16）。
     *
     * 为什么必须抽成方法而不是在各处各写一遍：这条链路是「下载并安装 APK」，
     * 而真正的地址有两个来源 —— 一个是 GitHub API 给的（第一跳），
     * 另一个是**上游响应里的 Location 头**（第二跳）。上一版 M-3 只校验了
     * 第一跳，第二跳仍然裸开连接，于是白名单只挡住了一半。
     * 以后要是再加跳数，只要继续调这个方法就不会漏。
     *
     * 超时/请求头也一并收进来：原来两跳各写一遍，第二跳少设了 Accept，
     * 这种「抄了一半」正是这类漏洞的温床。
     *
     * @throws java.io.IOException scheme 不是 https 时抛出（文案会到用户面前，所以走 L10n）
     */
    private static HttpURLConnection openHttps(URL u) throws java.io.IOException {
        /*
         * "https".equalsIgnoreCase(u.getProtocol())：URL.getProtocol() 已经
         * 归一成小写，这里再 IgnoreCase 一次是防御「URL 实现换了」这种极端情况，
         * 成本为零。
         */
        if (u == null || !"https".equalsIgnoreCase(u.getProtocol())) {
            String actual = u == null ? "null" : u.getProtocol();
            LogBridge.add(null, "UPDATE", "rejected non-https hop: " + actual);
            /*
             * 这里刻意用普通 IOException 而不是上面三个下载失败子类：
             * 它不是「下载过程中的失败」，而是「压根没开始下载」——
             * classifyReason 会把它归到默认的「网络错误」，语义正确
             * （配置被篡改时用户看到的就是「连不上」级别的一句话）。
             */
            throw new java.io.IOException(L10n.t(
                    "更新地址必须是 https（实际：" + actual + "）",
                    "The update URL must use https (got: " + actual + ")"));
        }
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        /*
         * 关掉 HttpURLConnection 自己的自动跟随：它跟随重定向时**不经过**
         * 上面这段校验，等于把刚开的洞又留回去。我们手动跟一跳，每跳都过校验。
         */
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Accept", "*/*");
        c.setRequestProperty("User-Agent", "Ripple-Android");
        return c;
    }

    /*
     * ===== 1.5.2：下载必须有重试，且必须能「感知到卡住」=====
     *
     * 用户报的现象：「下载新版本时有时卡住了，不会自动重试，而是一直卡着」。
     *
     * 读到源码里有两个彼此独立的原因：
     *
     * ① **完全没有重试**。整个 download() 是一次性的 try/catch，任何一次
     *    网络抖动、CDN 掐连接、手机切网，都直接走 onError —— 用户只能自己
     *    再点一次「检查更新」，而弹窗上写着「下载中…」、按钮是 disabled，
     *    看起来就是「卡死了」。这里补上「断点续传式整段重试」：
     *    失败后按退避间隔重来，最多 MAX_ATTEMPTS 次。
     *
     * ② **读超时挡不住「涓流」**。setReadTimeout(30s) 的语义是
     *    「两次 read 之间超过 30 秒没有任何字节」，而不是「整段超过 30 秒」。
     *    所以只要服务端每 29 秒吐 1 个字节，这个下载就可以无限期地挂着，
     *    永远既不成功也不报错 —— 这才是「一直卡着」最恶的那种形态。
     *    对策是叠一层**总量超时**：用看门狗在 STALL_TIMEOUT_MS 内检查
     *    「进度有没有往前走」，连续若干次毫无进展就主动 abort 当前连接，
     *    交给重试逻辑重新来过。
     *
     * ===== 1.5.3：上面 ② 在 1.5.2 是「假修」，这里重做 =====
     *
     * 1.5.2 的看门狗线程里只有 `stalled.set(true); break;` —— 置一个标志位
     * 就退出了（审查 D-1 取证：全文件 `grep -n abort` 只有 3 行注释、0 次调用）。
     * 而唯一的读者藏在 read 循环**正常结束之后**，可是「卡住」的定义恰恰是
     * read 不会正常结束。于是：
     *   · 情形 A（纯挂死，read 永久阻塞）：标志置了也没人看，永久卡在 0%；
     *   · 情形 B（涓流，29 秒 1 字节）：判据是「字节数完全不变」，
     *     而涓流每次都在变 → 永远判不出停滞，1 byte/29s 挂好几天。
     *
     * 结论：**检测 ≠ 中断**。1.5.3 的做法是两件事一起做：
     *   · 看门狗持有连接引用（AtomicReference<HttpURLConnection>），
     *     判定停滞时**真的 disconnect()**，把阻塞中的 read 打醒；
     *   · 判据从「字节数完全不变」升级成**速率判据**：
     *     滑窗内 已收字节/耗时 < MIN_RATE_BYTES_PER_SEC → 也算停滞。
     *     这样「每 29 秒 1 字节」的涓流同样会被抓到（45 秒窗口内只到 1~2 字节，
     *     远低于 512 B/45s 的阈值）。
     *   · 另外 read 循环内部每读一块都自查一次 stalled 标志并主动抛 IOException，
     *     不依赖 disconnect() 在所有 ROM 上都能立刻打醒 TLS 读（有些实现里
     *     disconnect 对半开连接只是标记，要等下一次 write 才生效）。
     *
     * 为什么重试要重头下而不是 Range 续传：APK 只有 0.6 MB，重下的成本
     * 远低于写对续传的复杂度（服务端是否支持 Range、206 的偏移校验、
     * 半截文件与大小校验的交互）。这里选择简单且不会错的那种。
     */
    /*
     * ===== 1.5.4：这四个常量搬到 DownloadLogic 了 =====
     *
     * 搬走不是为了「整理代码」，是为了让它们**能被 JVM 测试直接验证**。
     * 审查第 10 节把 D-1~D-7 判为「弱」，根因就是这一层没有自动化护栏：
     * 判据藏在一个 extends android.app.Activity 的类里，纯 JVM 跑不起来，
     * 于是「看门狗只置标志位」这种写法能一路过审。
     *
     * 现在判据只有一份（DownloadLogic.settleWindow / classify），
     * 测试测的就是线上跑的那份 —— 不是复制、不是打桩。
     * 这里保留同名别名只是为了让下面几十处 `MAX_ATTEMPTS` 不用全改，
     * 值必须来自 DownloadLogic，不许再写死字面量（否则又成两份）。
     */
    private static final int MAX_ATTEMPTS = DownloadLogic.MAX_ATTEMPTS;

    /** 单次尝试的「毫无进展」上限（值来自 DownloadLogic，判据也在那边） */
    private static final long STALL_TIMEOUT_MS = DownloadLogic.STALL_TIMEOUT_MS;

    /** 看门狗巡检间隔：既要有足够分辨率，又不至于每条下载都狂转一个线程 */
    private static final long WATCHDOG_TICK_MS = DownloadLogic.WATCHDOG_TICK_MS;

    /** 退避倒计时心跳间隔（D-3）：500ms 一条，2s/5s 的退避各推 4/10 条，够密也不吵 */
    private static final long RETRY_TICK_MS = 500L;

    /**
     * 速率判据的下限：STALL_TIMEOUT_MS 窗口内至少要收到这么多字节才算「在动」。
     *
     * 512 字节 / 45 秒 ≈ 11 B/s。为什么取这个值：
     *   · 0.6 MB 的包在 11 B/s 下要下 15 小时 —— 对用户来说和卡死没有区别，
     *     杀掉重试是合理且更快的选择；
     *   · 又不能太高：真正的 2G/弱网（1~5 KB/s）必须能过。
     *
     * 关键：判据是「窗口内**增量** < 512 字节」，不是「窗口内完全没变」。
     * 1.5.2 用的是后者，于是「每 29 秒吐 1 字节」的涓流每次都能刷新
     * lastChangeAt，永远判不出停滞（审查 D-1 情形 B）。换成增量判据之后，
     * 45 秒窗口里只涨 1~2 个字节，照样低于 512 → 判定停滞。
     */
    private static final long MIN_PROGRESS_BYTES = DownloadLogic.MIN_PROGRESS_BYTES;

    /** 进度节流的最小字节增量（D-6）：0.6MB 分块 8192B≈77 块，按字节算才不跳点 */
    private static final long PROGRESS_STEP_BYTES = 128L * 1024L;

    /**
     * 计划中的进度推送条数（D-6）。
     *
     * 按「总量 / 这个数」算实际步长，让大包也保持约 50 次更新的手感：
     * 固定步长在 0.6MB 的包上只能推 2~4 次（25% 一跳），比原来「偶数百分比」
     * 还粗；而按总量自适应后，0.6MB 的包一步约 12KB，50 次铺满全程。
     */
    private static final int PROGRESS_STEPS = 50;

    /**
     * 下载安装包到应用专属的 cache 目录。
     *
     * 失败会自己重试（见上面 MAX_ATTEMPTS 那段），只有三次都失败才回调 onError。
     * onProgress 的百分比是**本次尝试内**的进度；重试时前端会看到它回退，
     * 这是有意的 —— 比一直停在 87% 更能说明「它还在动」。
     *
     * 为什么不用公共 Download 目录：从 Android 10 起写公共目录要走 MediaStore，
     * 而 APK 不在 MediaStore 允许的类型里 —— 硬写会失败或被系统清理。
     * 应用 cache 目录配合 FileProvider 授权给安装器，是最稳的路径。
     */
    static void download(final Context ctx, final String url, final long expectSize,
                         final String version, final DownloadCb cb) {
        final Context app = ctx.getApplicationContext();
        IO.execute(() -> {
            /*
             * 重试外壳（1.5.2）。
             *
             * 每次失败后按 2s / 5s 退避再来，共 MAX_ATTEMPTS 次。
             * 为什么退避而不是立刻重试：立刻重试在「网络刚断」的场景下
             * 三次都打在同一个死连接上，等于只试了一次。
             *
             * 注意最后一次失败才把错误抛给前端 —— 中间失败只写日志。
             * 否则用户会看到弹窗连续闪三次「下载失败」再成功一次，
             * 反而以为软件坏了。
             */
            String lastErr = "";
            /*
             * 1.5.3 · D-4：实际跑了几次。
             *
             * 旧实现里前端文案写死「已自动重试 3 次」，可是循环不一定跑满：
             * 退避 sleep 被 InterruptedException 打断时（用户退出、系统回收、
             * 进程降级）会直接 break —— 那时真实只试了 1 次，文案却在撒谎。
             * 这里把真实计数带出去，顺便也让「将来调大 MAX_ATTEMPTS」不再需要
             * 同步改前端。
             */
            int tried = 0;
            for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                tried = attempt;
                try {
                    attemptDownload(app, url, expectSize, version, cb, attempt);
                    return;                       /* 成功（或已回调 onDone）就走人 */
                } catch (Throwable e) {
                    /*
                     * 1.5.3 · D-2：catch (Throwable) 是宽入口，必须自己兜住 null。
                     *
                     * 旧写法 `String.valueOf(e.getMessage())` 有一个致命边界：
                     * 当异常没有 message 时（NPE、某些 IO 包装异常），
                     * getMessage() 返回 null，String.valueOf(null) 得到字面量
                     * "null" —— 于是用户看到「下载失败：null（已自动重试 3 次）」，
                     * 而日志里也只有这一行，完全无法判断是哪一步（校验/写盘/网络）
                     * 挂的。这里分两层：
                     *   · techMsg 进 LogBridge（含异常类名 + 完整堆栈）；
                     *   · uiMsg 走回调到前端（归类过的用户可读文案）。
                     */
                    lastErr = describeFailure(e);
                    final String stack = stackOf(e);
                    LogBridge.add(app, "UPDATE",
                            "download attempt " + attempt + "/" + MAX_ATTEMPTS + " failed:"
                                    + " " + lastErr + "\n" + stack);
                    if (attempt >= MAX_ATTEMPTS) break;
                    /*
                     * 重试前告诉前端「在重试」，而不是让它停在某个百分比不动。
                     * 这里不等退避结束才报，是为了让用户立刻看到软件还在动。
                     */
                    /*
                     * 这里的 a / why 都必须是 final 局部变量。
                     * lambda 只能捕获「effectively final」的变量 ——
                     * lastErr 在循环里被反复赋值，直接捕获会编译失败：
                     *   error: local variables referenced from a lambda expression
                     *          must be final or effectively final
                     * （本版第一次构建就是这么失败的，别再把 lastErr 直接塞进 lambda）
                     *
                     * 1.5.3 · D-7：传给前端的 why 不再是异常原文，而是**归类文案**
                     * （网络错误 / 校验失败 / 写入失败 / 下载停滞）。异常原文只留在
                     * 上面那行 LogBridge 里 —— 它是系统英文原话，塞进中文「软件日志」
                     * 弹窗属于 1.5.0 H-1 明令禁止的那类混排。
                     */
                    final int a = attempt;
                    final String why = classifyReason(e);
                    MAIN.post(() -> {
                        try { wrapDl(cb).onRetry(a, MAX_ATTEMPTS, why); } catch (Throwable ignored) {}
                    });
                    /*
                     * 1.5.3 · D-3：退避期间按 RETRY_TICK_MS 推倒计时。
                     *
                     * 旧实现是「推一条静态文案 → sleep 2s/5s」，那 5 秒里界面
                     * 完全静止（没百分比、没倒计时、没 spinner）。用户的原话是
                     * 「说是在重试，但 5 秒都没动」—— 和 1.5.1 的「卡住」只差一行字。
                     * 退避是本轮最长的纯等待段，恰恰最需要反馈，所以拆成小段
                     * sleep，每次醒来推一条剩余毫秒。
                     *
                     * 为什么用 System.currentTimeMillis 而不是「段数 × TICK」：
                     * Thread.sleep 会被调度、被 GC 打乱，累计误差能到几百毫秒；
                     * 按真实时间算剩余量，倒计时才不会跳变或提前归零。
                     */
                    final long backoffMs = attempt == 1 ? 2000L : 5000L;
                    final long until = System.currentTimeMillis() + backoffMs;
                    boolean interrupted = false;
                    while (true) {
                        long left = until - System.currentTimeMillis();
                        if (left <= 0) break;
                        try {
                            Thread.sleep(Math.min(RETRY_TICK_MS, left));
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            interrupted = true;
                            break;
                        }
                        final long remain = Math.max(0L, until - System.currentTimeMillis());
                        if (remain > 0) {
                            MAIN.post(() -> {
                                try {
                                    wrapDl(cb).onRetryTick(a, MAX_ATTEMPTS, remain);
                                } catch (Throwable ignored) {}
                            });
                        }
                    }
                    if (interrupted) {
                        /*
                         * 被中断 = 进程要收了 / 线程池正在关闭。
                         *
                         * 1.5.3 · D-5：这里**不需要**再删文件 —— 残包清理已经
                         * 收敛到 attemptDownload 的 finally（用 success 标记判定，
                         * 成功时不删）。旧实现把「清理」散在多个分支里，
                         * 才出现「有的分支删了、有的没删」这种漏。
                         * 这里只记一行日志，让现场能看出「是重试被打断，不是
                         * 三次都试完了」—— 这也正是 D-4 要区分的那件事。
                         */
                        LogBridge.add(app, "UPDATE",
                                "download retry interrupted after attempt "
                                        + attempt + "/" + MAX_ATTEMPTS);
                        break;
                    }
                    final int nextA = attempt + 1;
                    MAIN.post(() -> {
                        try { wrapDl(cb).onRetryResume(nextA, MAX_ATTEMPTS); } catch (Throwable ignored) {}
                    });
                }
            }
            final String msg = lastErr.isEmpty()
                    ? L10n.t("下载失败", "Download failed")
                    : lastErr;
            final int actualTried = Math.max(1, tried);
            LogBridge.add(app, "UPDATE",
                    "download failed after " + actualTried + "/" + MAX_ATTEMPTS + " attempts");
            MAIN.post(() -> wrapDl(cb).onError(msg, actualTried));
        });
    }

    /**
     * 把任意 Throwable 压成**用户可读**的一句失败原因（1.5.3 · D-2）。
     *
     * 三种层次要分清，这是本条修复的核心：
     *   ① 我们自己抛的、已经 L10n 过的 IOException（大小校验、写盘、停滞）——
     *      message 本身就是给人看的，原样用；
     *   ② 网络类异常（未知主机、连接重置、超时）—— 归类成「网络错误」，
     *      不让 "Connection reset by peer" 这种系统英文原话进中文日志；
     *   ③ 其它（NPE 等我们自己的 bug）—— 至少给类名，绝不回落到 "null"。
     *
     * 注意这里**不再**出现 String.valueOf(e.getMessage()) 这种写法：
     * getMessage() 为 null 时 String.valueOf(null) 得到的是字面量 "null"。
     */
    private static String describeFailure(Throwable e) {
        if (e == null) return L10n.t("未知错误（无异常信息）", "Unknown error (no detail)");
        if (e instanceof IOException) {
            String m = e.getMessage();
            /*
             * ===== 1.5.3 审查 B-5：不能把系统原话原样透传给用户 =====
             *
             * 旧写法是「getMessage() 非空就原样用」，理由是「已经是我们自己的
             * L10n 文案」。这个前提对**我们抛的**异常成立（StalledDownload /
             * VerifyFailed / VanishedWriteError 的 message 确实是 L10n 出来的），
             * 但对**系统抛的** IOException 完全不成立：
             *
             *   · HttpURLConnection 断连 → "Connection reset by peer"
             *   · TLS 握手失败     → "SSL handshake aborted: ssl=0x..."
             *   · 磁盘满           → "write failed: ENOSPC (No space left on device)"
             *
             * 这些会原封不动出现在失败弹窗里（`__rippleUpdateDownloaded` 把
             * d.error 拼进「下载失败：{why}」），英文系统原话落在中文界面里，
             * 与 1.5.0 H-1 立的边界「系统原话不翻、用户文案走 i18n」正面冲突。
             *
             * 现在按**异常类型**分流（与上面 classifyReason 同一套纪律 ——
             * 判据必须是类型，不能是文案）：
             *   ① 我们自己抛的三个子类 → message 是 L10n 的，原样用；
             *   ② 系统异常 → 一律给归类文案，原文只进日志堆栈。
             *
             * 为什么 ② 里不保留任何 getMessage()：用户看不懂 "ENOSPC"，
             * 而看得懂「写入失败」；技术细节由 stackOf() 完整写进 LogBridge，
             * 排障时一条都不少。
             */
            if (e instanceof StalledDownload
                    || e instanceof VerifyFailed
                    || e instanceof VanishedWriteError) {
                /* 这三个的 message 是 L10n.t(...) 出来的，已经是用户可读文案 */
                if (m != null && !m.trim().isEmpty()) return m;
            }
            String cls = e.getClass().getSimpleName();
            return L10n.t("网络错误（" + cls + "）", "Network error (" + cls + ")");
        }
        /*
         * java.io.IOException 之外的网络异常（SocketTimeoutException 继承自
         * InterruptedIOException → IOException，已被上面覆盖）；
         * 这里兜住 NPE / IllegalState / JSON 异常这类程序 bug：
         * UI 说「内部错误」，技术细节留给日志堆栈。
         */
        /*
         * 程序 bug 分支同理：getMessage() 可能是 "Attempt to invoke virtual
         * method on a null object reference" 这种原话，不进用户界面。
         * 类名保留在 L10n 模板里（"内部错误（NullPointerException）"），
         * 足以让人知道该去看日志，又不至于把 Java 异常串甩给用户。
         */
        return L10n.t("内部错误（" + e.getClass().getSimpleName() + "）",
                "Internal error (" + e.getClass().getSimpleName() + ")");
    }

    /**
     * 下载链路的失败**类型**（1.5.3 · D-2 / D-7）。
     *
     * 为什么要有这三个子类，而不是靠 getMessage() 里有没有某几个字来分类：
     *   ① 用文案当判据是**跨语言会失效**的 —— 中文判据 "没有进展" 在英文界面下
     *      永远匹配不上（本版第一稿就这么写的，被 tests/i18n.test.js 当场拦下：
     *      它把中文字面量当成「用户可见文案」扫出来，顺带证明了这条判据很脆）；
     *   ② 文案会被人改字（「停滞」→「没有进展」→「长时间无数据」），
     *      改一次就要回头改判据，漏一次归类就错；
     *   ③ 类型不会：它是代码结构的一部分，改文案不影响。
     * 所以「哪一类失败」这件事只在**抛出点**决定一次，后面所有文案都从类型派生。
     */
    /*
     * ===== 1.5.4：三个异常类搬到 DownloadLogic =====
     *
     * 它们原来嵌在这里，导致 classify() 想判它们就必须 import 本类，
     * 也就连带拖进 android.app.Activity / Context / Handler ——
     * 纯 JVM 测试直接跑不起来，这正是 D-1~D-7 一直没有护栏的结构性原因。
     *
     * 挪到零依赖的 DownloadLogic 之后：
     *   · JVM 测试能直接构造它们、断言 classify() 的归类；
     *   · 本类继续用同名别名，40 多处 `new StalledDownload(...)` 不用改；
     *   · instanceof 判据仍然成立（别名就是那个类本身，不是新类）。
     */
    private static final class VanishedWriteError extends DownloadLogic.VanishedWriteError {
        VanishedWriteError(String uiMsg) { super(uiMsg); }
    }

    /** 下载停滞（看门狗命中） */
    private static final class StalledDownload extends DownloadLogic.StalledDownload {
        StalledDownload(String uiMsg) { super(uiMsg); }
    }

    /** 校验失败（大小不符 / 不是 APK） */
    private static final class VerifyFailed extends DownloadLogic.VerifyFailed {
        VerifyFailed(String uiMsg) { super(uiMsg); }
    }

    /**
     * 把失败原因**归类**成四个固定文案之一（1.5.3 · D-7）。
     *
     * 为什么描述失败的文案要分两份：
     *   · {@link #describeFailure} 那份是「最终失败的完整说明」，只在三次都失败
     *     之后用一次，用户会认真读，所以允许带字节数、HTTP 状态这类细节；
     *   · 这份是「每次重试时推到网页的 reason」，会出现 3 次，而且会和
     *     「第 N/3 次重试」并排显示。它必须短、必须归类、**不能**是系统原话 ——
     *     旧实现直接把 e.getMessage() 拼进这里，于是英文系统的
     *     "Connection reset by peer" 会原封不动出现在中文「软件日志」弹窗里，
     *     与 1.5.0 H-1 定下的「系统原话不翻、用户文案走 i18n」边界冲突。
     *
     * 四类怎么分（按「用户下一步该做什么」分，而不是按异常类型分）：
     *   · 网络错误   —— 换个网络、等一会儿再试
     *   · 下载停滞   —— 服务端/链路太慢，重试会重头下
     *   · 校验失败   —— 下到的内容不对（大小不符、不是 APK）
     *   · 写入失败   —— 手机存储问题（目录建不了、写盘报错）
     * 归类不出来的一律归「网络错误」：这条下载链路的失败九成是网络，
     * 归错一类也只是文案略偏，风险远小于让用户看一串英文异常类名。
     */
    private static String classifyReason(Throwable e) {
        /*
         * ===== 1.5.4：分类判据搬到 DownloadLogic.classify =====
         *
         * 这里只做「类型 → 用户文案」的翻译，不做判定。
         *
         * 为什么这么拆：判决（哪一类）是**纯逻辑**，必须能被 JVM 测试直接跑到；
         * 文案要 L10n（依赖 Context 里的语言环境），纯 JVM 里初始化不了。
         * 拆开之后 tests/java 能断言「StalledDownload → STALLED」这类事实，
         * 而文案交给这里翻 —— 判据与文案不再搅在一起。
         *
         * 旧实现把两件事混在一个方法里，还按 getMessage() 里有没有
         * 「没有进展 / stalled」来分类 —— 那是拿**可见文案**当控制流判据，
         * 跨语言会失效、改字会静默改变行为。这个病灶在本项目显形三次
         * （1.5.0 H-1、1.5.2 U-1、1.5.3 D-7），所以这里必须是类型。
         */
        DownloadLogic.FailKind kind = DownloadLogic.classify(e);
        switch (kind) {
            case STALLED:
                return L10n.t("下载停滞", "Download stalled");
            case VERIFY:
                return L10n.t("校验失败", "Verification failed");
            case WRITE:
                return L10n.t("写入失败", "Write failed");
            case NETWORK:
            default:
                return L10n.t("网络错误", "Network error");
        }
    }


    /**
     * 完整堆栈（1.5.3 · D-2）。
     *
     * 旧实现只把 getMessage() 写进 LogBridge，三次重试之后日志里只有三行
     * 「failed: null」，看不出是哪一步。这里用 StringWriter 打全栈，
     * 一次失败约 10~20 行，三次重试最多 60 行，200KB 的日志上限完全承受得住。
     */
    private static String stackOf(Throwable e) {
        if (e == null) return "(no exception)";
        try {
            StringWriter sw = new StringWriter();
            PrintWriter pw = new PrintWriter(sw);
            e.printStackTrace(pw);
            pw.flush();
            return sw.toString();
        } catch (Throwable ignored) {
            /* 取证代码自己抛异常会把「记录失败」变成「制造失败」，一律吞掉 */
            return String.valueOf(e);
        }
    }

    /**
     * 单次下载尝试：成功回调 onDone，失败**抛异常**给外层重试。
     *
     * 为什么改成抛而不是自己回调 onError：重试逻辑要能捕获它。
     * 上一版整个流程里 onError 是终点，所以一次网络抖动就等于失败。
     */
    private static void attemptDownload(final Context app, final String url,
                                        final long expectSize, final String version,
                                        final DownloadCb cb, final int attempt)
            throws Throwable {
        HttpURLConnection c = null;
        InputStream in = null;
        FileOutputStream out = null;
        File dst = null;
        /*
         * 1.5.3 · D-5：这次尝试有没有「把包交出去」。
         *
         * finally 里要靠它决定删不删目标文件 —— 成功时**绝不能删**，
         * 因为 onDone 已经把 File 交给 FileProvider / 安装器，并记进了
         * HttpBridge.pendingApk。1.3.x 出过「消息送到但文件没落盘」，
         * 这里是把同一类事故反过来踩：文件在、消息也发了，然后又被删了。
         *
         * 为什么不能用「onDone 有没有被调用过」当判据：onDone 是 post 到
         * 主线程的异步动作，finally 执行的那一刻它多半还没跑。只有这个
         * 与本次尝试同步的本地布尔值，才是可信的判据。
         */
        boolean success = false;
        /*
         * 停滞看门狗（1.5.2 引入，1.5.3 重做成**真中断**）。
         *
         * 存在理由：setReadTimeout(30s) 只保证「两次 read 间隔不超过 30 秒」，
         * 服务端只要每 29 秒吐一个字节，这个下载就能无限期挂着 ——
         * 既不成功、也不报错、也永远不重试。这正是用户说的「一直卡着」。
         *
         * ⚠️ 1.5.2 在这里是**假修**：线程只 `stalled.set(true); break;`，
         *    而唯一的读者在 read 循环**正常结束之后** —— 可是「卡住」的定义
         *    就是 read 不会正常结束。审查 D-1 用 `grep -n abort` 取证：
         *    全文件只有 3 行注释、0 次调用。于是
         *      · 情形 A（read 永久阻塞）：标志置了也没人看，永久停在 0%；
         *      · 情形 B（涓流，29 秒 1 字节）：判据是「字节数完全不变」，
         *        而涓流每次都在变，永远判不出停滞，挂好几天。
         *
         * 1.5.3 一起做三件事，少一件都不算修好：
         *   ① 看门狗持有**连接引用**（AtomicReference<HttpURLConnection>），
         *      判定停滞时直接 disconnect() —— 这是唯一能打醒阻塞中 read 的动作；
         *   ② 判据换成**速率/增量**：滑窗内增量 < MIN_PROGRESS_BYTES 就算停滞，
         *      于是「29 秒 1 字节」的涓流同样低于 512B/45s，一样被抓到；
         *   ③ read 循环**内部**每读一块自查 stalled，命中就自己抛 IOException ——
         *      不把命交给 disconnect()：某些 ROM/TLS 实现对半开连接只做标记，
         *      要等下一次 IO 才真正醒。
         *
         * 为什么用 disconnect() 而不是 HttpURLConnection.abort()：
         * Android 的 abort() 是 API 26 才有的方法，而本 App minSdk=24；
         * disconnect() 会关掉底层 socket，24 起全版本可用。
         * 1.5.2 的注释写着「用 abort() 而不是 disconnect()」，但它一次都没调用 ——
         * 那条注释描述的是一个并不存在的行为，比没有注释更误导。
         */
        final AtomicLong seen = new AtomicLong(0);
        final AtomicBoolean stalled = new AtomicBoolean(false);
        /*
         * 连接引用：看门狗线程与下载线程共用。
         * 第一跳 openHttps 之后、以及 302 第二跳之后都会换引用，所以必须
         * 是一个能被两边同时读到的原子槽位（AtomicReference 自带 volatile 语义）。
         */
        final AtomicReference<HttpURLConnection> connRef = new AtomicReference<>(null);
        final Thread watchdog = new Thread(() -> {
            /*
             * 起点按「线程真正开始跑」算，不按创建时间算：线程从创建到第一次
             * 被调度可能隔几百毫秒（低端机更久），用创建时间会让判定窗口凭空
             * 少掉那一段，弱网等首包时容易误杀。
             */
            long windowStart = System.currentTimeMillis();
            long windowBytes = 0;
            try {
                while (!Thread.currentThread().isInterrupted()) {
                    Thread.sleep(WATCHDOG_TICK_MS);
                    long nowBytes = seen.get();
                    long now = System.currentTimeMillis();
                    /*
                     * ===== 1.5.4：判据本身在 DownloadLogic.settleWindow =====
                     *
                     * 这里不再写任何一个阈值或比较。原因：判据必须**只有一份**，
                     * 且那份要被 JVM 测试直接跑到 —— 否则「测试测 A、线上跑 B」
                     * 就会重演（本仓库在玻璃名单 / SKIP_SEL / 版本号副本上
                     * 都吃过这个亏）。看门狗这里只做两件事：
                     *   ① 把「窗口基准 / 当前字节 / 窗口时长」交给纯函数；
                     *   ② 按结论动手（重置窗口，或置标志 + disconnect）。
                     *
                     * settleWindow 覆盖了 1.5.2 情形 B（涓流）的修法：
                     * 判据是「窗口内增量 < MIN_PROGRESS_BYTES」，
                     * 而不是「字节数完全没变」—— 后者对 29 秒 1 字节的涓流
                     * 永远为假，会挂好几天。
                     */
                    DownloadLogic.WindowVerdict v =
                            DownloadLogic.settleWindow(windowBytes, nowBytes, now - windowStart);
                    if (v.stalled) {
                        /*
                         * 判定停滞：先置标志（给 read 循环内的自查一个机会），
                         * 再 disconnect（给阻塞中的 read 一个强制唤醒）。
                         * 两条路谁先到都算数 —— 目的只有一个：让这次尝试尽快
                         * 失败，好让外层重试重新来过。
                         */
                        stalled.set(true);
                        final HttpURLConnection victim = connRef.get();
                        LogBridge.add(null, "UPDATE", "watchdog: " + v.logLine());
                        if (victim != null) {
                            try { victim.disconnect(); } catch (Throwable ignored) {}
                        }
                        break;
                    }
                    /*
                     * 没判停滞：如果窗口内增量已经过线，说明「在动」，
                     * 把窗口起点与基准字节都推到此刻，重新观察下一个窗口。
                     * 没过线就什么都不做，让窗口继续累积。
                     */
                    if (v.deltaBytes >= DownloadLogic.MIN_PROGRESS_BYTES) {
                        windowBytes = nowBytes;
                        windowStart = now;
                    }
                    continue;
                }
            } catch (InterruptedException ie) {
                /* 正常收尾路径：下载结束（无论成败）都会 interrupt 它 */
                Thread.currentThread().interrupt();
            } catch (Throwable e) {
                /*
                 * 看门狗不能把下载搞挂：它只是「加速失败」的旁路。
                 * 这里吞掉异常并记日志 —— 真出 bug 从日志能看出来，
                 * 但绝不因此让一次本来可能成功的下载失败。
                 */
                LogBridge.add(null, "UPDATE", "watchdog crashed: " + e);
            }
        }, "ripple-dl-watchdog");
        watchdog.setDaemon(true);
        watchdog.start();
        try {
                File dir = new File(app.getCacheDir(), "update");
                if (!dir.exists() && !dir.mkdirs()) {
                    // 1.3.5 多语言：这句会通过 onError 一路显示到前端弹窗上
                    throw new VanishedWriteError(L10n.t("无法创建更新目录",
                            "Cannot create the update folder"));
                }
                /*
                 * 先清掉旧包：避免磁盘里堆一堆历史版本，
                 * 也避免 FileProvider 授权到过期文件。
                 *
                 * 1.5.3 · D-5：只删**我们自己下过的包**（Ripple-*.apk），
                 * 不再无差别清空整个 update 目录。旧实现是 for 循环里删掉
                 * 目录下所有文件 —— 一旦将来这个目录被复用来放别的东西
                 * （比如校验用的 .sha256、增量补丁），那行就会变成静默数据丢失。
                 * 收窄成前缀匹配之后，「清理残包」这件事的边界就只是残包本身。
                 */
                File[] olds = dir.listFiles();
                if (olds != null) {
                    for (File f : olds) {
                        String nm = f.getName();
                        if (!nm.startsWith("Ripple-") || !nm.endsWith(".apk")) continue;
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
                dst = new File(dir, "Ripple-" + version + ".apk");

                URL u = new URL(url);
                /*
                 * 1.4.0 审查 M-3 + N-16：**每一跳**都必须显式校验 scheme。
                 *
                 * M-3 当时只修了第一跳（下面这几行），302 之后那一步是
                 * `new URL(loc).openConnection()` —— Location 头由上游任意给出，
                 * 完全没校验。这条路径是**下载并安装 APK**的入口
                 * （装进来的代码拥有本应用全部权限），所以把校验抽成
                 * openHttps()，第一跳和每一跳重定向都走它，不再有两份判据。
                 *
                 * 以前靠 AndroidManifest 的 cleartextTrafficPermitted=false
                 * 兜着 —— 那是**隐式**防御，而且只挡 http：传 file:// 时
                 * 强转 HttpURLConnection 会抛 ClassCastException，被外层 catch
                 * 吞成「下载失败」，排查时完全看不出真正原因。
                 * 重定向同理：file:// 目标会在这里变成一句可读的拒绝，
                 * 而不是一个莫名其妙的类型转换异常。
                 */
                c = openHttps(u);
                /* 交给看门狗：从这一刻起它才有资格 disconnect 真正的连接 */
                connRef.set(c);
                /*
                 * GitHub 的下载地址会 302 到 objects.githubusercontent.com。
                 * 手动跟一次，否则某些网络环境下拿到的是空响应。
                 */
                int code = c.getResponseCode();
                if (code == 301 || code == 302 || code == 307 || code == 308) {
                    String loc = c.getHeaderField("Location");
                    if (loc != null && !loc.isEmpty()) {
                        c.disconnect();
                        /*
                         * 第二跳同样走 openHttps()：Location 完全由上游决定，
                         * 不校验就等于第一跳的白名单形同虚设（N-16）。
                         */
                        c = openHttps(new URL(loc));
                        /* 换了连接就立刻换引用，否则看门狗会一直掐旧的那条 */
                        connRef.set(c);
                        code = c.getResponseCode();
                    }
                }
                if (code != 200) throw new java.io.IOException("HTTP " + code);

                final long total = c.getContentLength() > 0 ? c.getContentLength() : expectSize;
                in = c.getInputStream();
                out = new FileOutputStream(dst);
                byte[] buf = new byte[8192];
                long got = 0;
                /*
                 * 1.5.3 · D-6：进度节流从「百分比必须是偶数」改成「按字节增量」。
                 *
                 * 旧写法 `pct != lastPct && pct % 2 == 0` 有两个洞：
                 *   · 0.6MB 的包分块 8192B≈77 块，每块只涨 1.3%，pct 于是
                 *     在 0,1,2,3… 之间走 —— 只有恰好落在偶数的那些块才推，
                 *     进度条一跳一跳，观感像卡住；
                 *   · total <= 0（服务端没给 Content-Length、Release 也没写
                 *     size）时那段被整个跳过 → onProgress 一次都不推，
                 *     进度条永远 0% 直到 onDone，与 D-1 的真卡死无法区分。
                 * 现在按字节算：每涨 PROGRESS_STEP_BYTES 推一次；
                 * total 未知时推 -1，前端切「不确定进度」。
                 */
                long lastPushAt = 0;
                int lastPct = -1;
                /*
                 * 自适应步长：知道了总量就按总量/50 走，保证整段下载约 50 次
                 * 更新；不知道总量就退回固定 128KB 一步（配合下面推 -1）。
                 *
                 * 为什么不用固定 128KB：0.6MB 的包只够推 5 次（20% 一跳），
                 * 比原来「偶数百分比」还粗 —— 那还不如不改。审查报告里举的
                 * 0.6MB / 8192B≈77 块正是这个包的真实尺寸。
                 */
                final long step = total > 0
                        ? Math.max(PROGRESS_STEP_BYTES, total / PROGRESS_STEPS)
                        : PROGRESS_STEP_BYTES;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    got += n;
                    /*
                     * 喂看门狗（1.5.2 起）。每一块都要写：不写的话它永远看到 0，
                     * 永远不会判定卡死 —— 等于白装。
                     */
                    seen.set(got);
                    /*
                     * 看门狗判定停滞后的**第二个读者**（1.5.3 · D-1 的要害）。
                     *
                     * 1.5.2 的这个检查在循环**外面**（read 正常结束之后），
                     * 而卡住的下载根本走不到那里，所以它结构上不可能生效 ——
                     * 这是「检测」和「中断」被混为一谈的典型。挪进循环之后，
                     * 即便 disconnect() 在个别 ROM 上没能打断 TLS 读，
                     * 只要 read 还能返回一次，这里就主动抛异常终止这次尝试。
                     */
                    if (stalled.get()) {
                        throw new StalledDownload(L10n.t(
                                "下载中途没有进展，正在重试",
                                "The download stalled; retrying"));
                    }
                    if (got - lastPushAt >= step) {
                        lastPushAt = got;
                        if (total > 0) {
                            final int pct = (int) Math.min(100L, got * 100L / total);
                            if (pct != lastPct) {
                                lastPct = pct;
                                MAIN.post(() -> wrapDl(cb).onProgress(pct));
                            }
                        } else {
                            /* 总量未知：推 -1，前端画「不确定进度」而不是停在 0% */
                            MAIN.post(() -> wrapDl(cb).onProgress(-1));
                        }
                    }
                }
                /*
                 * 循环正常结束但**没收全**，也是失败：服务端提前关连接时
                 * read() 返回 -1（而不是抛异常），如果不查这里，
                 * 后面的大小校验会报「下载不完整」—— 那是对的，
                 * 但如果 expectSize 为 0（拿不到 size 的 Release），
                 * 就会把半截文件当成成功交给安装器。所以这里显式判一次。
                 *
                 * 1.5.3 · D-1：这个位置在 1.5.2 是 stalled 的**唯一**读者
                 * （所以那条修复永远是空的）。现在循环内已经有读者了，
                 * 这里保留是兜「read 恰好返回 -1 而不是抛」的那种收尾 ——
                 * 比如 disconnect() 先关掉 socket、read 干净地返回 -1。
                 */
                if (stalled.get()) {
                    throw new StalledDownload(L10n.t(
                            "下载中途没有进展，正在重试",
                            "The download stalled; retrying"));
                }
                out.flush();
                out.close();
                out = null;
                in.close();
                in = null;

                /*
                 * 大小校验：弱网下截断的 APK 装上去会直接崩，
                 * 而用户只会觉得「更新完就坏了」。这一步不能省。
                 *
                 * H-15：错误文案里的字节数**必须用删除之前的真实值**。
                 * 以前写的是 dst.length() != expectSize → delete() → 文案里
                 * 再读一次 dst.length()，而 File.length() 对已删除的文件返回 0 ——
                 * 用户看到的永远是「下载不完整（0/12345678 字节）」，
                 * 「实际收到多少」这个唯一有用的诊断信息被代码自己抹掉了。
                 * 这个 bug 从 1.3.4 就在，1.3.5 只在外面套了 L10n.t 没修根因。
                 *
                 * 这里直接用循环里累计的 got（实际写进文件的字节数）——
                 * 它比 dst.length() 更准：既反映真实收到量，又不依赖文件系统
                 * 在这一刻把数据刷到磁盘（fuse / 某些 ROM 上 length 可能滞后）。
                 */
                if (expectSize > 0 && got != expectSize) {
                    //noinspection ResultOfMethodCallIgnored
                    dst.delete();
                    /*
                     * 1.3.5 多语言：这两句会经 onError 原样显示到前端弹窗，
                     * 是用户真正会读到的错误文案，所以随语言走。
                     * 数字和单位保持阿拉伯数字，中英两版都读得通。
                     */
                    throw new VerifyFailed(L10n.t(
                            "下载不完整（" + got + "/" + expectSize + " 字节）",
                            "Download incomplete (" + got + "/" + expectSize + " bytes)"));
                }
                /* 至少得比一个正常 APK 大，防止下到错误页面（比如 HTML 错误页） */
                if (dst.length() < 100 * 1024) {
                    long len = dst.length();
                    //noinspection ResultOfMethodCallIgnored
                    dst.delete();
                    throw new VerifyFailed(L10n.t(
                            "下载内容异常（" + len + " 字节，不是安装包）",
                            "Invalid download (" + len + " bytes, not an APK)"));
                }

                LogBridge.add(app, "UPDATE", "download ok: " + dst.getName()
                        + " " + dst.length() + " bytes");
                final File ok = dst;
                /*
                 * ⚠️ success 必须在 post onDone **之前**置位。
                 * post 只是把任务排进主线程队列，finally 会紧接着执行；
                 * 它看到 success == true 才不会删文件。反过来（先 post 再置位）
                 * 就会留下一个时序窗口：主线程可能已经拿着 File 去授权
                 * FileProvider，而后台线程正好把它 delete 了 —— 这就是
                 * 「消息送到但文件没落盘」那个 bug 的现代版本。
                 */
                success = true;
                MAIN.post(() -> wrapDl(cb).onDone(ok));
        } finally {
            /* 停看门狗：留在后台空转会一直持有一个线程 */
            watchdog.interrupt();
            try { if (out != null) out.close(); } catch (Throwable ignored) {}
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
            try { if (c != null) c.disconnect(); } catch (Throwable ignored) {}
            /*
             * 1.5.3 · D-5：失败时的残包必须在这里删。
             *
             * 旧实现只在「大小校验失败」等几个分支各自 delete()，正常收尾的
             * finally 从不碰文件 —— 于是三次重试全部中途失败时，最后一次的
             * 半截包（可能几百 KB）会永久留在 cache/update 下。
             * 而且重试已经耗尽，用户不会再来一次，它就一直占着地方；
             * 更糟的是 pendingApk 还指着上一次成功下好的旧包，
             * 用户点「重试」如果被误解成「继续安装」，装回去的是旧版本。
             *
             * ⚠️ 判据必须是 success == false，**不能**是「有没有抛异常」：
             * finally 在 return 之前执行，抛没抛它这里根本看不到；
             * 而成功路径上 dst 已经交给 FileProvider 并记进 pendingApk，
             * 这里再删一次就是 1.3.x「消息送到但未落盘」的翻版 ——
             * 用户看到「下载完成」，安装器报「解析包错误」。
             */
            if (!success && dst != null) {
                //noinspection ResultOfMethodCallIgnored
                dst.delete();
            }
        }
    }

    /**
     * 拉起系统安装器。
     *
     * 需要两样东西，缺一样都会失败：
     *   ① AndroidManifest 里声明 REQUEST_INSTALL_PACKAGES 权限；
     *   ② FileProvider 把 cache/update 下的 APK 通过 content:// 授权出去
     *      —— Android 7.0 起 file:// 不能跨应用传递文件了。
     *
     * Android 8.0 起还要用户在系统设置里给本应用「安装未知应用」的权限，
     * 这里会先检查，没有就跳转设置页并提示。
     */
    static void install(Activity act, File apk) {
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                boolean allowed = act.getPackageManager().canRequestPackageInstalls();
                if (!allowed) {
                    /*
                     * 没有权限时不能直接弹安装器（会被系统静默拒绝，
                     * 用户只会觉得「点了没反应」）。跳去设置页，
                     * 让用户自己开这个开关，回来再点一次安装。
                     */
                    try {
                        Intent i = new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + act.getPackageName()));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        act.startActivity(i);
                        LogBridge.add(act, "UPDATE", "需要「安装未知应用」权限，已跳转设置页");
                        MAIN.post(() -> {
                            try {
                                android.widget.Toast.makeText(act,
                                        /*
                                         * 1.3.5 多语言：这条是「跳去设置页之后」唯一的引导文字，
                                         * 用户如果看不懂就永远装不上更新。
                                         */
                                        L10n.t("请允许「安装未知应用」，返回后再点一次安装",
                                                "Please allow \"Install unknown apps\", then tap Install again"),
                                        android.widget.Toast.LENGTH_LONG).show();
                            } catch (Throwable ignored) {}
                        });
                    } catch (Throwable e) {
                        LogBridge.add(act, "UPDATE", "跳转安装权限页失败: " + e);
                    }
                    return;
                }
            }
            Uri uri = ApkProvider.uriFor(act, apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            act.startActivity(i);
            LogBridge.add(act, "UPDATE", "已拉起系统安装器: " + apk.getName());
        } catch (Throwable e) {
            LogBridge.add(act, "UPDATE", "install failed: " + e);
            MAIN.post(() -> {
                try {
                    // 1.3.5 多语言：安装器没拉起来时的兜底 Toast（e.getMessage() 是系统原话，不翻）
                    android.widget.Toast.makeText(act,
                            L10n.t("拉起安装器失败：", "Failed to open the installer: ") + e.getMessage(),
                            android.widget.Toast.LENGTH_LONG).show();
                } catch (Throwable ignored) {}
            });
        }
    }

    /** 把文件打开（桌面端用：Windows 的 setup.exe / Linux 的 AppImage） */
    static void openFile(Activity act, File f) {
        try {
            Uri uri = ApkProvider.uriFor(act, f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/octet-stream");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            act.startActivity(i);
        } catch (Throwable e) {
            LogBridge.add(act, "UPDATE", "openFile failed: " + e);
        }
    }

    /* ================= 内部工具 ================= */

    private static JSONObject fetchJson(String urlStr) throws Exception {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setConnectTimeout(12000);
            c.setReadTimeout(12000);
            /*
             * GitHub API 强制要求 User-Agent，缺了会 403。
             * Accept 指定 v3 json 是为了拿到稳定结构（GitHub 未来可能默认 v4）。
             */
            c.setRequestProperty("User-Agent", "Ripple-Android/" + "update-check");
            c.setRequestProperty("Accept", "application/vnd.github+json");
            int code = c.getResponseCode();
            if (code != 200) {
                /*
                 * 403 多半是限流，把剩余额度打出来 —— 用户反馈「检查更新一直失败」时，
                 * 有这一行就能立刻判断是限流还是网络问题。
                 */
                String remain = c.getHeaderField("X-RateLimit-Remaining");
                // 1.3.5 多语言：这个 error 串会被前端原样显示出来，所以括号里那句也翻
                throw new java.io.IOException("HTTP " + code
                        + (remain != null
                        ? L10n.t("（剩余额度 " + remain + "）", " (rate limit remaining: " + remain + ")")
                        : ""));
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(
                    new InputStreamReader(c.getInputStream(), "UTF-8"))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
            return new JSONObject(sb.toString());
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static ResultCb wrap(final ResultCb cb) {
        return (a, b, c, d, e, f, g) -> MAIN.post(() -> {
            try { cb.onResult(a, b, c, d, e, f, g); } catch (Throwable ignored) {}
        });
    }

    /**
     * 包一层「回调里抛什么都不许炸下载线程」的壳（1.5.2 起）。
     *
     * 为什么每个方法都要 try/catch：回调最终会走到 HttpBridge 的匿名类，
     * 那里跑的是网页侧行为（JSON 组装 + evaluateJavascript）。网页/WebView
     * 的异常（线程已销毁、JSON 序列化失败）不该反过来把原生下载线程打死，
     * 否则一次「回调里的小 bug」会变成「下载永远不结束」。
     *
     * 1.5.3 补上 onError(String,int) 与两个新回调的转发，保持「壳只转发、
     * 不做判断」的单一职责 —— 判断（删不删文件、退避多久）全在调用点上。
     */
    private static DownloadCb wrapDl(final DownloadCb cb) {
        return new DownloadCb() {
            @Override public void onProgress(int percent) {
                try { cb.onProgress(percent); } catch (Throwable ignored) {}
            }
            @Override public void onDone(File file) {
                try { cb.onDone(file); } catch (Throwable ignored) {}
            }
            @Override public void onError(String msg, int attempts) {
                try { cb.onError(msg, attempts); } catch (Throwable ignored) {}
            }
            @Override public void onRetry(int attempt, int max, String reason) {
                try { cb.onRetry(attempt, max, reason); } catch (Throwable ignored) {}
            }
            @Override public void onRetryTick(int attempt, int max, long remainingMs) {
                try { cb.onRetryTick(attempt, max, remainingMs); } catch (Throwable ignored) {}
            }
            @Override public void onRetryResume(int attempt, int max) {
                try { cb.onRetryResume(attempt, max); } catch (Throwable ignored) {}
            }
        };
    }

    /** 计算文件 SHA-256（诊断用；安装包完整性主要靠大小校验） */
    static String sha256(File f) {
        try (InputStream in = new java.io.FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format(Locale.US, "%02x", b));
            return sb.toString();
        } catch (Throwable e) {
            return "";
        }
    }
}
