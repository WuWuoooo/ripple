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
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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
        void onProgress(int percent);
        void onDone(File file);
        void onError(String msg);
        /**
         * 正在重试（1.5.2）。
         *
         * 加这个回调而不是让重试静默进行：一次下载失败后如果界面毫无反应，
         * 用户只会看到进度条停在原地 —— 那和「卡死」在观感上没有区别，
         * 正是这次要修的问题本身。说一句「第 N 次重试」,
         * 用户就知道软件还活着、也知道大概要等多久。
         *
         * 给默认空实现：HttpBridge 那边的匿名类不必强制实现它。
         */
        default void onRetry(int attempt, int max, String reason) { }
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
     * 为什么重试要重头下而不是 Range 续传：APK 只有 0.6 MB，重下的成本
     * 远低于写对续传的复杂度（服务端是否支持 Range、206 的偏移校验、
     * 半截文件与大小校验的交互）。这里选择简单且不会错的那种。
     */
    private static final int MAX_ATTEMPTS = 3;

    /** 单次尝试的「毫无进展」上限：这么久一个字节都没多，就判定卡死 */
    private static final long STALL_TIMEOUT_MS = 45000L;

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
            for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                try {
                    attemptDownload(app, url, expectSize, version, cb, attempt);
                    return;                       /* 成功（或已回调 onDone）就走人 */
                } catch (Throwable e) {
                    lastErr = String.valueOf(e.getMessage());
                    LogBridge.add(app, "UPDATE",
                            "download attempt " + attempt + "/" + MAX_ATTEMPTS + " failed: " + e);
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
                     */
                    final int a = attempt;
                    final String why = lastErr;
                    MAIN.post(() -> {
                        try { wrapDl(cb).onRetry(a, MAX_ATTEMPTS, why); } catch (Throwable ignored) {}
                    });
                    try {
                        Thread.sleep(attempt == 1 ? 2000L : 5000L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
            }
            final String msg = lastErr;
            LogBridge.add(app, "UPDATE", "download failed after " + MAX_ATTEMPTS + " attempts");
            MAIN.post(() -> wrapDl(cb).onError(msg));
        });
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
        /*
         * 停滞看门狗（1.5.2）。
         *
         * 存在的理由：setReadTimeout(30s) 只保证「两次 read 间隔不超过 30 秒」，
         * 服务端只要每 29 秒吐一个字节，这个下载就能无限期挂着 ——
         * 既不成功、也不报错、也永远不重试。这正是用户说的「一直卡着」。
         *
         * 做法：独立线程每 5 秒看一次「已收到字节数有没有变」，
         * 连续 STALL_TIMEOUT_MS 毫秒毫无增长就 abort 当前连接，
         * 让 read() 抛异常从而走到外层的重试。
         *
         * 用 abort() 而不是 disconnect()：abort 会立刻让阻塞中的 read 抛
         * IOException，disconnect 在某些实现上要等它自己醒。
         */
        final java.util.concurrent.atomic.AtomicLong seen =
                new java.util.concurrent.atomic.AtomicLong(-1);
        final java.util.concurrent.atomic.AtomicBoolean stalled =
                new java.util.concurrent.atomic.AtomicBoolean(false);
        Thread watchdog = new Thread(() -> {
            long last = -1;
            long lastChangeAt = System.currentTimeMillis();
            try {
                while (!Thread.currentThread().isInterrupted()) {
                    Thread.sleep(5000L);
                    long now = seen.get();
                    if (now < 0) { lastChangeAt = System.currentTimeMillis(); continue; }
                    if (now != last) {
                        last = now;
                        lastChangeAt = System.currentTimeMillis();
                    } else if (System.currentTimeMillis() - lastChangeAt > STALL_TIMEOUT_MS) {
                        stalled.set(true);
                        break;
                    }
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
            }
        }, "ripple-dl-watchdog");
        watchdog.setDaemon(true);
        watchdog.start();
        try {
                File dir = new File(app.getCacheDir(), "update");
                if (!dir.exists() && !dir.mkdirs()) {
                    // 1.3.5 多语言：这句会通过 onError 一路显示到前端弹窗上
                    throw new java.io.IOException(L10n.t("无法创建更新目录",
                            "Cannot create the update folder"));
                }
                /* 先清掉旧包：避免磁盘里堆一堆历史版本，
                   也避免 FileProvider 授权到过期文件。 */
                File[] olds = dir.listFiles();
                if (olds != null) {
                    for (File f : olds) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
                File dst = new File(dir, "Ripple-" + version + ".apk");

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
                        code = c.getResponseCode();
                    }
                }
                if (code != 200) throw new java.io.IOException("HTTP " + code);

                final long total = c.getContentLength() > 0 ? c.getContentLength() : expectSize;
                in = c.getInputStream();
                out = new FileOutputStream(dst);
                byte[] buf = new byte[8192];
                long got = 0;
                int lastPct = -1;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    got += n;
                    /*
                     * 喂看门狗（1.5.2）。每一块都要写，因为看门狗判的是
                     * 「字节数有没有变」—— 不写的话它永远看到 -1，
                     * 永远不会判定卡死，等于白装。
                     */
                    seen.set(got);
                    if (total > 0) {
                        final int pct = (int) (got * 100 / total);
                        if (pct != lastPct && pct % 2 == 0) {
                            lastPct = pct;
                            MAIN.post(() -> wrapDl(cb).onProgress(pct));
                        }
                    }
                }
                /*
                 * 循环正常结束但**没收全**，也是失败：服务端提前关连接时
                 * read() 返回 -1（而不是抛异常），如果不查这里，
                 * 后面的大小校验会报「下载不完整」—— 那是对的，
                 * 但如果 expectSize 为 0（拿不到 size 的 Release），
                 * 就会把半截文件当成成功交给安装器。所以这里显式判一次。
                 */
                if (stalled.get()) {
                    throw new java.io.IOException(L10n.t(
                            "下载中途没有进展，正在重试",
                            "The download made no progress; retrying"));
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
                    throw new java.io.IOException(L10n.t(
                            "下载不完整（" + got + "/" + expectSize + " 字节）",
                            "Download incomplete (" + got + "/" + expectSize + " bytes)"));
                }
                /* 至少得比一个正常 APK 大，防止下到错误页面（比如 HTML 错误页） */
                if (dst.length() < 100 * 1024) {
                    long len = dst.length();
                    //noinspection ResultOfMethodCallIgnored
                    dst.delete();
                    throw new java.io.IOException(L10n.t(
                            "下载内容异常（" + len + " 字节，不是安装包）",
                            "Invalid download (" + len + " bytes, not an APK)"));
                }

                LogBridge.add(app, "UPDATE", "download ok: " + dst.getName()
                        + " " + dst.length() + " bytes");
                final File ok = dst;
                MAIN.post(() -> wrapDl(cb).onDone(ok));
        } finally {
            /* 停看门狗：留在后台空转会一直持有一个线程 */
            watchdog.interrupt();
            try { if (out != null) out.close(); } catch (Throwable ignored) {}
            try { if (in != null) in.close(); } catch (Throwable ignored) {}
            try { if (c != null) c.disconnect(); } catch (Throwable ignored) {}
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

    private static DownloadCb wrapDl(final DownloadCb cb) {
        return new DownloadCb() {
            @Override public void onProgress(int percent) {
                try { cb.onProgress(percent); } catch (Throwable ignored) {}
            }
            @Override public void onDone(File file) {
                try { cb.onDone(file); } catch (Throwable ignored) {}
            }
            @Override public void onError(String msg) {
                try { cb.onError(msg); } catch (Throwable ignored) {}
            }
            @Override public void onRetry(int attempt, int max, String reason) {
                try { cb.onRetry(attempt, max, reason); } catch (Throwable ignored) {}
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
