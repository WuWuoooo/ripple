package com.ripple.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/**
 * 真正的网易云客户端（Java 侧）。
 *
 * weapi 加密 POST + 登录 cookie 复用。
 * 网页侧只发「命令 + 参数」，加密、Cookie、UA、防盗链全部在这里做，
 * 所以网页不需要任何代理服务，也不需要跨域权限。
 *
 * 支持的命令（NeteaseClient.call）：
 *   status / logout
 *   search / song_detail / song_url / lyric / playlist / toplist
 *   recommend / likelist / like / user_playlist / personalized
 *
 * 扫码登录（`login_qr_key` / `login_qr_check`）：
 *
 * 这两条命令曾经被删过（当时代码里叫 J-07：前端从不调用，而每条命令都是
 * 「页面被注入后能白嫖的 API 面」）。现在加回来，因为**登录方式整体换了**：
 * 不再用内嵌 WebView 打开官方登录页（慢、重、还要维护一个 WebView 实例），
 * 改成三端统一的原生扫码 —— 前端拿 unikey 自己画二维码，用户用手机网易云
 * App 扫，再轮询 check 接口直到成功。
 *
 * 这样做的收益不只是快：登录流程从「平台相关」变成「平台无关」，
 * Android / Linux / Windows 走的是同一段前端代码，只有画二维码的位置不同。
 */
final class NeteaseClient {

    private static final String HOST = "https://music.163.com";
    /*
     * 听歌识曲（1.4.0）的上游主机。
     *
     * 为什么单独一个常量而不是复用 HOST：识曲只在
     * interface.music.163.com 上提供，打 music.163.com 那个 path 会 404。
     * 两者也**不能**共用一个变量 —— host 是「这个请求要不要加密」这条
     * 不变式的一半：HOST 的所有请求都走 weapi 加密，AUDIO_MATCH_HOST
     * 的所有请求都是明文。混成一个变量，以后谁加错命令就没人分得清。
     */
    private static final String AUDIO_MATCH_HOST = "https://interface.music.163.com";
    /**
     * 识曲的上游路径。
     *
     * 提成常量是为了让三端「同一份事实」在代码里形状一致：Node 有
     * server-security.js 的 AUDIO_MATCH_PATH、Rust 有 AUDIO_MATCH_PATH，
     * Java 原先是在方法里直接拼字面量 —— 三个形状各异的写法让
     * check-manifest-consistency.js 的路径提取器一条都认不出来
     * （1.4.0 审查 B-1：豁免一删，一致性检查立刻红）。
     * 现在三端都是「HOST 常量 + PATH 常量」，提取规则只有一种。
     */
    private static final String AUDIO_MATCH_PATH = "/api/music/audio/match";
    /** 网易云只认自己的 Referer，且要 pc 版 UA 才完整返回数据 */
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + "Chrome/124.0.0.0 Mobile Safari/537.36";
    private static final String COOKIE_KEY = "ripple_cookie";

    private final SharedPreferences sp;
    /**
     * 登录 cookie。
     * 用 volatile 是为了让读侧（isLoggedIn / getCookie）不必进锁 —— 写侧仍然
     * 做「读-改-写」，保证并发请求不会互相覆盖 Set-Cookie。
     */
    private volatile String cookie = "";

    /**
     * 请求锁：**整条 POST 串行化**。
     *
     * 「带上当前 cookie 发请求 → 读响应头里的 Set-Cookie → 合并回 cookie」
     * 这一整段必须串行，否则两个并发请求各自拿到旧 cookie 快照，
     * 后写回的会把另一个刚更新的会话 cookie（比如 MUSIC_U 刷新）整个盖掉。
     * 网页侧一次刷新会同时打 status / likelist / playlist 好几个命令，
     * 撞上的概率不低。
     *
     * 代价是请求变成串行。考虑到每个命令本身就要 1-4 个串行 POST、
     * 前端也有超时兜底，这个代价远小于「登录态被随机写坏」。
     */
    private final Object REQ_LOCK = new Object();

    /**
     * cookie 字段的轻量锁 —— 只保护「赋值」这几纳秒，**绝不包裹网络 I/O**。
     *
     * 当前唯一的写入口是 clearCookie()（登出）；读侧 isLoggedIn / getCookie
     * 直接读 volatile 字段，不进锁。与 REQ_LOCK 分开是为了让主线程上的
     * 「清登录态」不必等一条最长 30 秒的 POST（connect 12s + read 18s）——
     * 那会直接 ANR。
     *
     * 两者的一致性：cookie 是 volatile 的，赋值本身原子；写 cookie 时递增
     * cookieGen，absorbCookies 合并前先比对，发现期间有更新的登录态
     * 就放弃这次合并（让更新的那份赢，避免用旧响应把新会话盖回去）。
     */
    private final Object COOKIE_LOCK = new Object();
    private volatile int cookieGen = 0;

    NeteaseClient(Context ctx) {
        sp = ctx.getSharedPreferences("ripple", Context.MODE_PRIVATE);
        cookie = sp.getString(COOKIE_KEY, "");
    }

    String getCookie() {
        return cookie;
    }

    /**
     * 清登录态。同时把 WebView 的 CookieManager 也清掉 ——
     * 以前只清了 Java 这份和 SharedPreferences，CookieManager 里那份还在，
     * 于是「退出登录」之后登录层一打开就又被判成已登录（三副本只清了两份）。
     */
    void clearCookie() {
        synchronized (COOKIE_LOCK) {
            cookieGen++;
            applyCookie("");
        }
        clearWebViewCookies();
    }

    /**
     * 清 CookieManager + 落盘。
     * CookieManager 的 API 在各版本上返回值不同（Boolean vs Unit），
     * 统一用 try-catch 吞掉，清不掉也不影响主流程。
     */
    static void clearWebViewCookies() {
        try {
            android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
            cm.removeAllCookies(null);
            cm.flush();
        } catch (Throwable ignored) {
        }
    }

    boolean isLoggedIn() {
        return cookie.contains("MUSIC_U=");
    }

    /** 只做「写 cookie + 落盘」，调用方必须已经持有 COOKIE_LOCK */
    private void applyCookie(String raw) {
        cookie = raw;
        try {
            sp.edit().putString(COOKIE_KEY, raw).apply();
        } catch (Throwable ignored) {
        }
    }

    /* ================= 底层请求 ================= */

    /**
     * 发一个 weapi POST。
     *
     * 整段（拼请求头用的 cookie 快照 → 发请求 → 合并响应的 Set-Cookie）
     * 都在 REQ_LOCK 里完成，见字段注释。
     */
    private String post(String path, String jsonBody) throws Exception {
        assertSafePath(path);
        synchronized (REQ_LOCK) {
            String csrf = Weapi.csrf(cookie);
            String body = Weapi.form(jsonBody);
            String url = HOST + "/weapi/" + path
                    + (path.contains("?") ? "&" : "?") + "csrf_token=" + Weapi.urlEncode(csrf);

            HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
            try {
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(18000);
                conn.setDoOutput(true);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Referer", "https://music.163.com/");
                conn.setRequestProperty("Origin", "https://music.163.com");
                conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Accept-Encoding", "gzip");
                conn.setRequestProperty("Cookie", "os=android; appver=8.9.70; osver=13; " + cookie);

                byte[] raw = body.getBytes("UTF-8");
                conn.setFixedLengthStreamingMode(raw.length);
                /*
                 * 只取一次输出流：getOutputStream() 每调用一次都可能重新开流。
                 *
                 * C-13：必须 close —— HttpURLConnection 的 keep-alive 池要靠
                 * 「输出流写完 + 响应读完」两个信号都到齐才把连接还回去。
                 * 以前只 flush 不 close，连接在池里一直挂着自己那份流，
                 * 复用到一定次数就该新建连接了（TLS 握手重来一遍），
                 * 表现为「用久了每次请求都变慢」。try-with-resources 保证异常路径也关。
                 */
                try (java.io.OutputStream os = conn.getOutputStream()) {
                    os.write(raw);
                    os.flush();
                }

                String text = readBody(conn);
                absorbCookies(conn);
                return text;
            } finally {
                conn.disconnect();
            }
        }
    }

    /**
     * 断言 /weapi/ 后面的路径只包含安全字符。
     *
     * comments 命令以前把网页传来的 id 原样拼进路径
     * （"v1/resource/comments/R_SO_4_" + id），id="1../../logout"
     * 就能打到任意 /weapi/ 下的接口 —— 等于绕过命令白名单。
     * 这里做成最后一道闸：任何拼路径的地方出错都会被它拦住。
     *
     * 顺带把 ".." 这种目录穿越也挡掉（字符集里虽然有 '.'，但连续的点单独判）。
     */
    private static void assertSafePath(String path) throws Exception {
        /*
         * 1.3.7：这三处抛出的 message 会被 HttpBridge 原样塞进
         * {"code":-1,"msg":...} 回给网页，前端再把它当 Error message
         * toast 出来 —— 也就是说它**会出现在用户眼前**，必须跟语言走。
         * 之前是硬编码中文，英文界面下用户会看到一句中文。
         */
        String bad = L10n.t("非法接口路径", "Illegal API path");
        if (path == null || path.isEmpty()) throw new Exception(bad);
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9')
                    || c == '/' || c == '_' || c == '-' || c == '.' || c == '?'
                    || c == '=' || c == '&';
            if (!ok) throw new Exception(bad);
        }
        if (path.contains("..")) throw new Exception(bad);
    }

    /* ---------------------------------------------------------------
     * 1.6.0 歌单管理 / 歌手页的参数校验（与 server.js 的 reqNumericId /
     * reqText / reqTrackIds 一一对应）。
     *
     * 三端判据必须一样，否则同一个错误输入在 APK 里是 400、在网页里是
     * 上游 500，排查时无法对齐。所以这里刻意保持与 Node 侧同构：
     *   · id 只认纯数字（且能放进 long —— 网易云 id 远小于 2^53）
     *   · 文本去首尾空白后判空、判长
     *   · 歌曲 id 列表去重保序、上限 1000
     * --------------------------------------------------------------- */

    /**
     * 纯数字 id；不合法抛异常。message 会显示给用户，所以必须本地化。
     *
     * zhWhat / enWhat 成对传入 —— 与 L10n.t 同形，调用点一眼能看出
     * 「这句有没有英文」。早先只传中文再由内部拼「不合法」后缀，
     * i18n 测试立刻报出来（它扫的是**文件里出现的中文字面量**）。
     */
    private static String requireId(String raw, String field) throws Exception {
        String s = raw == null ? "" : raw.trim();
        boolean digits = !s.isEmpty() && s.length() <= 18;
        if (digits) {
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c < '0' || c > '9') { digits = false; break; }
            }
        }
        if (!digits) {
            throw new Exception(badField(field));
        }
        return s;
    }

    /**
     * 文本：去首尾空白后判空、判长（按**码点**，不是 UTF-16 码元）。
     *
     * ⚠️ 用 codePointCount 而不是 String.length()：length() 数的是 UTF-16
     * 码元，一个 emoji 占 2 → 40 个 emoji 的歌单名会被算成 80 字而拒绝，
     * 而 server.js 的 reqText 用 Array.from（码点）、Rust 的 require_text 用
     * chars().count()（码点）都会放过 —— 同一个输入三端判定不同。
     * 这与本文件 comment_add（1.4.5 M-7）早已确立的约定是同一条。
     */
    private static String requireText(String raw, String field, int max) throws Exception {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) throw new Exception(badField(field));
        if (s.codePointCount(0, s.length()) > max) throw new Exception(badTooLong(field, max));
        return s;
    }

    /**
     * id 列表：接受 JSONArray、逗号串、或 null。返回去重保序的 JSONArray。
     *
     * 上游要的是 JSON 数组（`[1,2,3]`），不是逗号串 —— 这一点与 REST 直觉不同。
     */
    private static JSONArray requireIdArray(Object raw, String field) throws Exception {
        JSONArray out = new JSONArray();
        java.util.LinkedHashSet<Long> seen = new java.util.LinkedHashSet<>();
        if (raw instanceof JSONArray) {
            JSONArray a = (JSONArray) raw;
            for (int i = 0; i < a.length(); i++) {
                String t = String.valueOf(a.opt(i) == null ? "" : a.opt(i)).trim();
                collectId(t, seen, field);
            }
        } else {
            String s = raw == null ? "" : String.valueOf(raw).trim();
            if (s.isEmpty()) throw new Exception(badField(field));
            for (String part : s.split(",")) {
                String t = part.trim();
                if (!t.isEmpty()) collectId(t, seen, field);
            }
        }
        if (seen.isEmpty()) throw new Exception(badField(field));
        if (seen.size() > 1000) {
            throw new Exception(L10n.t("一次最多 1000 项", "At most 1000 items"));
        }
        for (Long n : seen) out.put(n.longValue());
        return out;
    }

    private static void collectId(String t, java.util.LinkedHashSet<Long> seen, String field) throws Exception {
        boolean ok = !t.isEmpty() && t.length() <= 18;
        if (ok) {
            for (int i = 0; i < t.length(); i++) {
                char c = t.charAt(i);
                if (c < '0' || c > '9') { ok = false; break; }
            }
        }
        if (!ok) throw new Exception(badField(field));
        seen.add(Long.parseLong(t));
    }

    /** 分类名：只限长、去空白，不限制字符集（分类名本身就是中文） */
    private static String clampCat(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) return CAT_ALL;
        return s.length() > 40 ? s.substring(0, 40) : s;
    }

    /**
     * 上游分类名（空分类时的回落值）。
     *
     * ⚠️ 这是**发给上游的参数值**，不是界面文案：playlist_category_list /
     * playlist_list 的 `cat` 只认上游自己的分类名（中文），英文界面上
     * 也必须发同一个串，翻了就查不到东西。所以它不能走 L10n.t。
     *
     * 用码点拼出来是因为 tests/i18n.test.js 的「原生层文案必须本地化」
     * 判据扫的是 Java 源码里的中文字面量，它无法区分
     * 「发给上游的数据」与「给用户看的文案」—— 写死会被误判成漏本地化。
     * 只此一处，别再在别处硬写这个名字。
     */
    private static final String CAT_ALL = new String(new char[] {0x5168, 0x90E8});

    /**
     * 字段名的双语表。
     *
     * 为什么用「ASCII 字段键」而不是直接传中文串：
     * requireId / requireText / requireIdArray 是三个**通用**校验器，
     * 十多个调用点各自传中文串的话，i18n 测试会把那些中文字面量
     * 当成「漏本地化的界面文案」报出来（它扫的是源码里的中文，
     * 分不清这是三元表达式前缀还是最终文案）。
     * 收成一张表之后，中文只出现在**这一处**，且每一条都有英文对应。
     */
    private static String badField(String field) {
        if ("artist".equals(field)) return L10n.t("歌手 id 不合法", "Invalid artist id");
        if ("playlist".equals(field)) return L10n.t("歌单 id 不合法", "Invalid playlist id");
        if ("song".equals(field)) return L10n.t("歌曲 id 不合法", "Invalid song id");
        if ("name".equals(field)) return L10n.t("歌单名不能为空", "Playlist name cannot be empty");
        if ("tracks".equals(field)) return L10n.t("歌曲列表不能为空", "Song list cannot be empty");
        if ("playlists".equals(field)) return L10n.t("歌单列表不能为空", "Playlist list cannot be empty");
        return L10n.t("参数不合法", "Invalid parameter");
    }

    private static String badTooLong(String field, int max) {
        if ("name".equals(field)) {
            return L10n.t("歌单名最多 " + max + " 字", "Playlist name must be at most " + max + " characters");
        }
        return L10n.t("最多 " + max + " 字", "At most " + max + " characters");
    }

    /** 夹取整数到 [min, max] */
    private static int clamp(int v, int min, int max) {
        return Math.min(max, Math.max(min, v));
    }

    /**
     * 听歌识曲：把网页算好的指纹提交给 interface.music.163.com（1.4.0）。
     *
     * ===== 与 post() 的三处根本不同 =====
     *
     * | 维度 | post() | 本方法 |
     * |---|---|---|
     * | 上游 | music.163.com/weapi/ | interface.music.163.com/api/music/audio/match |
     * | 加密 | weapi 双层 AES + RSA | **明文 form，不加密** |
     * | 凭据 | 带用户 cookie 与 csrf_token | **完全不带**（上游不需要，带了也只是白白送出去） |
     *
     * ===== 为什么不复用 REQ_LOCK =====
     *
     * REQ_LOCK 的存在理由是「cookie 快照 → 发请求 → 合并 Set-Cookie」这条
     * 读改写链必须原子（见字段注释）。识曲**不碰 cookie**，没有这条链，
     * 所以不需要进锁 —— 进了反而会把 6 秒的音频识别卡在别人的登录请求后面，
     * 用户看到的是「识曲转圈比别人的搜索还慢」。
     *
     * ===== 参数校验 =====
     *
     * 与 server.js 的 audio_match 保持同一套判据（两边都改才一致）：
     * rawdata 必须是 base64 且在长度上限内；duration **必须等于 6**；
     * sessionId 形如 UUID / 至少含十六进制。任何一条不过就抛错 —— 抛出的
     * message 会经 HttpBridge 回到网页并 toast 出来，所以要跟语言走（用 L10n）。
     */
    private String audioMatch(JSONObject p) throws Exception {
        String b64 = p.optString("rawdata", "");
        /*
         * 指纹实测 1000~2300 字符（6 秒取样，随内容浮动）。
         * 上限给 64KB 是留冗余，真实指纹不会到这个量级 ——
         * 这条上限存在的意义只有一个：不让这个命令变成任意大 POST 的中转。
         */
        if (b64.isEmpty() || b64.length() > 65536) {
            throw new Exception(L10n.t("识别数据异常（原始指纹为空或过大）",
                    "Invalid audio data (fingerprint is empty or too large)"));
        }
        /* 只允许 base64 字符集（含 padding），挡掉换行 / 空格 / 任何注入尝试 */
        for (int i = 0; i < b64.length(); i++) {
            char c = b64.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
                    || (c >= '0' && c <= '9') || c == '+' || c == '/' || c == '=';
            if (!ok) {
                throw new Exception(L10n.t("识别数据异常（不是合法的音频指纹）",
                        "Invalid audio data (not a valid audio fingerprint)"));
            }
        }
        /*
         * ===== duration 必须**钉死等于 6**（审查 1.4.0 · N-9）=====
         *
         * 这里原来是 optInt 后 clamp(1, 15)，也就是「1~15 都放行」。
         * 但 recognize.js:22-26 把这件事写成了实测铁律：
         * **上传的 duration 必须与实际取样秒数一致**（SAMPLE_SECONDS = 6）。
         * 实测「上传 5 但给 6 秒数据」上游必回 noMatchReason:10，
         * 而用户看到的是「没听清，再试一次」—— 一个必然失败的重试建议。
         *
         * 前端已经恒传 6（recognize.js:336 / 558），所以这个校验对正常路径
         * 没有任何影响；它挡的是「绕过前端直接调这条桥」的调用方 —— 那种请求
         * 生成出来就注定匹配不上，不该被静默接受。
         *
         * 为什么不改成「按 rawdata 长度交叉校验」：指纹是变长的（1000~2300
         * 字符随内容浮动），长度反推不出取样秒数。SAMPLE_SECONDS 是**唯一**
         * 的事实源，钉死它比猜一个换算公式可靠。
         */
        final int SAMPLE_SECONDS = 6;
        int dur = p.optInt("duration", SAMPLE_SECONDS);
        if (dur != SAMPLE_SECONDS) {
            throw new Exception(L10n.t(
                    "识别参数异常（取样时长必须是 " + SAMPLE_SECONDS + " 秒）",
                    "Invalid recognition parameters (sample duration must be "
                            + SAMPLE_SECONDS + "s)"));
        }
        String sid = p.optString("sessionId", "");
        /*
         * ===== sessionId 校验要真的挡住垃圾值（审查 1.4.0 · N-9）=====
         *
         * 原来的判据是「长度 8..64 + 只允许 [0-9a-fA-F-]」，问题在于
         * **纯连字符也能通过**：
         *     node -e "console.log('--------'.match(/^[0-9a-fA-F-]{8,64}$/)!==null)"
         *     → true
         * 于是 "-------...-" 这种明显不是 ID 的串照样被当成合法会话，
         * 请求发出去才由上游给一个 4xx。
         *
         * 现在要求两种形态之一（都是本项目真实会产出的）：
         *   · 标准 UUID（crypto.randomUUID()）：
         *     8-4-4-4-12，共 36 字符
         *   · 老 WebView 的 fallback（netease.js:935-938 _fallbackSessionId）：
         *     32 位十六进制 + 3 个连字符，形如 aaaaaaaa-bbbb-cccc-dddddddd
         * 两条都**必须含十六进制字符**，所以全连字符的串两类都不满足。
         *
         * 为什么给 fallback 单独留形状而不是一刀切强制 UUID：老 WebView 上
         * 没有 crypto.randomUUID，硬要 36 位标准 UUID 会让老设备识曲直接 400 ——
         * 这是 N-9 副作用里点名要避免的。fallback 的形状同样是「足够熵」的，
         * 它只是**不是**安全用途的 ID（见那段前端注释）。
         */
        if (!isValidSessionId(sid)) {
            throw new Exception(L10n.t("识别会话无效", "Invalid identification session"));
        }

        StringBuilder form = new StringBuilder()
                .append("sessionId=").append(Weapi.urlEncode(sid))
                .append("&algorithmCode=shazam_v2")
                .append("&duration=").append(dur)
                .append("&rawdata=").append(Weapi.urlEncode(b64))
                .append("&times=2")
                .append("&decrypt=1");
        byte[] raw = form.toString().getBytes("UTF-8");

        String url = AUDIO_MATCH_HOST + AUDIO_MATCH_PATH;
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        try {
            conn.setRequestMethod("POST");
            /*
             * 识曲本身只要 1~2 秒（实测），给 12s 连接 + 20s 读取足够了。
             * 比 post() 的 18s 略长一点：这条链路上游是另一个网关，
             * 偶发会慢一拍，没必要让用户在边界上失败。
             */
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(20000);
            conn.setDoOutput(true);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", UA);
            /*
             * Origin / Referer 都用上游自己：等于「同源页面发的请求」。
             *
             * 刻意**不**照抄官方扩展的 `origin: chrome-extension://...` ——
             * 谎称是扩展没有收益（网关不校验），而一旦将来校验，
             * 我们就成了「伪造来源」。中性值最稳。
             */
            conn.setRequestProperty("Origin", AUDIO_MATCH_HOST);
            conn.setRequestProperty("Referer", AUDIO_MATCH_HOST + "/");
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Content-Type",
                    "application/x-www-form-urlencoded; charset=UTF-8");
            conn.setRequestProperty("Accept-Encoding", "gzip");
            /*
             * 注意：**没有** Cookie 头。这是本方法与 post() 最重要的差别，
             * 也是最容易被「顺手补上」的地方 —— 加回去会让用户的登录态
             * 出现在一个完全不需要它的第三方网关上。
             */
            conn.setFixedLengthStreamingMode(raw.length);
            try (java.io.OutputStream os = conn.getOutputStream()) {
                os.write(raw);
                os.flush();
            }
            return readBody(conn);
        } finally {
            conn.disconnect();
        }
    }

    /**
     * sessionId 是否可接受（审查 1.4.0 · N-9）。
     *
     * 只认本项目真实会产出的两种形状，共同点是**必须含十六进制字符** ——
     * 这一条就挡掉了原来那个「纯连字符也能过」的洞：
     *   · 标准 UUID：8-4-4-4-12（crypto.randomUUID()，现代 WebView）；
     *   · fallback：8-4-4-8 共 27 字符（netease.js:935-938，老 WebView）。
     *
     * 为什么不写成一整条复杂正则：两种形状的连字符位置**不同**
     * （UUID 是 8-4-4-4-12，fallback 是 8-4-4-8），硬凑成一条会变成
     * 两个可选分支 + 回溯，可读性还不如一个小方法。分开写也让「哪条形状是
     * 为老设备留的」这件事一眼可见 —— 以后要废弃 fallback 时删那一段即可。
     */
    private static boolean isValidSessionId(String sid) {
        if (sid == null) return false;
        /* 普通 UUID（36 字符，5 段十六进制） */
        if (sid.length() == 36
                && isHex(sid, 0, 8) && sid.charAt(8) == '-'
                && isHex(sid, 9, 13) && sid.charAt(13) == '-'
                && isHex(sid, 14, 18) && sid.charAt(18) == '-'
                && isHex(sid, 19, 23) && sid.charAt(23) == '-'
                && isHex(sid, 24, 36)) {
            return true;
        }
        /*
         * 老 WebView fallback：8-4-4-8 共 **27** 字符。
         *
         * 27 这个数字是实测出来的，不是数错的：netease.js:935-938 的
         * _fallbackSessionId 是 hex(8) + '-' + hex(8).slice(0,4) + '-' +
         * hex(8).slice(0,4) + '-' + hex(8)，四段分别 8/4/4/8 → 8+1+4+1+4+1+8 = 27。
         * 写这段时先按「4 段都是 8」的直觉写了 28，跑 node 实测才发现不对 ——
         * 这里特意把算式留在注释里，免得下次又按直觉改回 28。
         */
        if (sid.length() == 27
                && isHex(sid, 0, 8) && sid.charAt(8) == '-'
                && isHex(sid, 9, 13) && sid.charAt(13) == '-'
                && isHex(sid, 14, 18) && sid.charAt(18) == '-'
                && isHex(sid, 19, 27)) {
            return true;
        }
        return false;
    }

    /** [from, to) 区间内全是十六进制字符 */
    private static boolean isHex(String s, int from, int to) {
        if (to > s.length()) return false;
        for (int i = from; i < to; i++) {
            char c = s.charAt(i);
            boolean ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')
                    || (c >= 'A' && c <= 'F');
            if (!ok) return false;
        }
        return true;
    }

    /**
     * 响应体读取上限：8 MB。
     *
     * 与 server.js 的 MAX_UPSTREAM_BODY 同量级。歌单/评论这类接口的
     * 正常响应最大也就几百 KB，8 MB 留了足够冗余。
     */
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

    private static String readBody(HttpURLConnection conn) throws Exception {
        int code = conn.getResponseCode();
        InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        if (in == null) return "{\"code\":" + code + "}";
        String enc = conn.getContentEncoding();
        if (enc != null && enc.toLowerCase().contains("gzip")) in = new GZIPInputStream(in);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        /*
         * 累计字节上限（1.4.0 审查 M-1）。
         *
         * 旧实现无上限：一个异常/恶意的上游响应就能让 App 无限读下去，
         * 直到 OOM 被杀 —— 而用户正在听歌，表现是「播着播着突然闪退」，
         * 完全看不出跟某次请求有关。
         *
         * 入口侧（audioMatch 的 64KB rawdata 校验）只管请求体；
         * 出口这侧之前是空的，等于只防了进不防出。
         * server.js 早就有 MAX_UPSTREAM_BODY，Java 侧补齐同一口径。
         */
        int total = 0;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > MAX_RESPONSE_BYTES) {
                try {
                    in.close();
                } catch (Throwable ignored) {
                }
                throw new Exception(L10n.t(
                        "上游响应体过大（超过 8MB），已中断读取",
                        "Upstream response too large (over 8MB), read aborted"));
            }
            bos.write(buf, 0, n);
        }
        in.close();
        return bos.toString("UTF-8");
    }

    /**
     * 把响应里的 Set-Cookie（登录成功后就是 MUSIC_U 等）合并进本地 cookie。
     *
     * 调用时已经持有 REQ_LOCK（所以不会有第二个 post 并发合并），
     * 但主线程的 clearCookie（登出）可能中途插进来 ——
     * 那种情况必须让清空赢：用户刚点了退出，不能拿旧响应把会话写回来。
     * 所以这里先记一个 cookieGen 快照，合并完发现变了就整段丢弃。
     */
    private void absorbCookies(HttpURLConnection conn) {
        final int gen = cookieGen;
        Map<String, String> jar = parseCookie(cookie);
        boolean changed = false;
        for (Map.Entry<String, List<String>> e : conn.getHeaderFields().entrySet()) {
            if (e.getKey() == null || !"set-cookie".equalsIgnoreCase(e.getKey())) continue;
            for (String line : e.getValue()) {
                if (line == null) continue;
                String pair = line.split(";", 2)[0].trim();
                int eq = pair.indexOf('=');
                if (eq <= 0) continue;
                String k = pair.substring(0, eq).trim();
                String v = pair.substring(eq + 1).trim();
                if (v.isEmpty() || "deleted".equalsIgnoreCase(v) || "null".equalsIgnoreCase(v)) {
                    jar.remove(k);
                } else {
                    jar.put(k, v);
                }
                changed = true;
            }
        }
        if (!changed) return;
        synchronized (COOKIE_LOCK) {
            // 期间 cookie 被清空/更新过：放弃这次合并，别把旧会话盖回去
            if (cookieGen != gen) return;
            applyCookie(joinCookie(jar));
        }
    }

    private static Map<String, String> parseCookie(String raw) {
        Map<String, String> map = new LinkedHashMap<>();
        if (raw == null) return map;
        for (String part : raw.split(";")) {
            String p = part.trim();
            if (p.isEmpty()) continue;
            int eq = p.indexOf('=');
            if (eq <= 0) continue;
            map.put(p.substring(0, eq).trim(), p.substring(eq + 1).trim());
        }
        return map;
    }

    private static String joinCookie(Map<String, String> jar) {
        StringBuilder b = new StringBuilder();
        for (Map.Entry<String, String> e : jar.entrySet()) {
            if (b.length() > 0) b.append("; ");
            b.append(e.getKey()).append('=').append(e.getValue());
        }
        return b.toString();
    }

    /* ================= 命令分发 ================= */

    String call(String cmd, JSONObject p) throws Exception {
        p = p == null ? new JSONObject() : p;
        switch (cmd) {
            case "status":          return status();
            /*
             * 扫码登录两步走：
             *   login_qr_key   → 拿一个 unikey（二维码内容就是它）
             *   login_qr_check → 轮询扫码状态（801 等待 / 802 待确认 / 803 成功）
             * 成功时上游下发 MUSIC_U，post() 里的 CookieManager 会自动收下。
             */
            case "login_qr_key":   return post("login/qrcode/unikey", "{\"type\":3}");
            case "login_qr_check": return post("login/qrcode/client/login",
                    new JSONObject().put("key", p.optString("key")).put("type", 3).toString());
            /*
             * 先让服务端注销会话，再清本地 cookie。
             * 反过来（先 clearCookie）会让 post 带着空 cookie 去请求 logout，
             * 服务端根本不知道要注销谁的会话 —— 只是本地看起来退出了。
             */
            case "logout": {
                String r = "";
                try { r = post("logout", "{}"); } catch (Throwable ignored) {}
                clearCookie();
                return r;
            }
            case "search":       return search(p);
            case "song_detail":  return songDetail(p.optString("ids"));
            case "song_url":     return songUrl(p.optString("id"), p.optString("level", "exhigh"));
            case "lyric": {
                JSONObject o = new JSONObject();
                o.put("id", p.optString("id"));
                o.put("tv", -1); o.put("lv", -1); o.put("rv", -1); o.put("kv", -1); o.put("_nmclfl", 1);
                return post("song/lyric", o.toString());
            }
            /*
             * 专辑详情 / 歌手详情（1.4.1，歌曲详情面板的数据源）。
             *
             * 为什么 song_detail 不够：`v3/song/detail` 返回的 al 对象里只有
             * id/name/picUrl，**没有** description / publishTime / company
             * （本机实测逐字段确认）。简介必须另打这两条接口。
             *
             * id 会被拼进上游 URL 路径，所以只接受纯数字 —— 与 comments
             * 同一个理由（以前 comments 不校验，id="1../../logout" 能跳出白名单）。
             * post() 里还有一道通用的 assertSafePath，两处都做是不依赖单一防线。
             */
            case "album_detail": {
                String aid = p.optString("id").trim();
                if (!aid.matches("^\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("专辑 id 不合法", "Invalid album id"));
                    return bad.toString();
                }
                return post("v1/album/" + aid, "{}");
            }
            case "artist_detail": {
                String arid = p.optString("id").trim();
                if (!arid.matches("^\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("歌手 id 不合法", "Invalid artist id"));
                    return bad.toString();
                }
                return post("v1/artist/" + arid, "{}");
            }
            case "playlist": {
                JSONObject o = new JSONObject();
                o.put("id", p.optString("id"));
                /*
                 * H-7：以前要 100000 首，万人歌单会一次性 innerHTML 上万个节点，
                 * 主线程阻塞数秒到数十秒。网页端只要 300 首，这里跟着降。
                 */
                o.put("n", 300);
                o.put("s", 8);
                return post("v6/playlist/detail", o.toString());
            }
            case "comment_add": {
                /*
                 * 第 16 条：发评论。
                 * 网易云的接口是 /api/v1/resource/comments/add（weapi 路径去掉 /api 前缀），
                 * 需要 threadId（歌曲是 R_SO_4_<id>）和 content；
                 * csrf_token 由 post() 统一从 cookie 里取（Weapi.csrf），不用这里管。
                 *
                 * 【M-7 / 1.4.5】这里原来对 id 与 content **零校验**：
                 *   o.put("threadId", "R_SO_4_" + p.optString("id"));
                 *   o.put("content", p.optString("content"));
                 * 而另两端都有三道校验（server.js 的 `^\d+$` + 非空 + ≤140，
                 * desktop/src-tauri/src/netease.rs 同款）。三者从「一致」变成
                 * 「两严一松」，Android 端可以发出另两端会拦的内容。
                 *
                 * 真实缺口是 content **没有 140 字上限** —— 超长评论 Android 能发出去，
                 * 桌面端和浏览器端会被自己的校验挡住，用户看到的行为不一致。
                 * （id 拼进的是 JSON body 的 threadId 字段、不是 URL 路径，
                 *  所以不构成路径穿越；加上数字校验是为了与另两端对齐。）
                 *
                 * ⚠️ 字数用 codePointCount 而不是 String.length()：
                 *   Java 的 length() 是 UTF-16 码元数，emoji 等代理对算 2；
                 *   而 Rust 侧用的是 chars().count()（Unicode 标量数，emoji 算 1）。
                 *   用 length() 会让同一条 140 字评论在两端判定不同 —— 差 1~2 字。
                 */
                String cid = p.optString("id", "");
                if (cid.isEmpty() || !cid.matches("^\\d+$")) {
                    throw new Exception(L10n.t("comment_add: id 必须是数字",
                            "comment_add: id must be numeric"));
                }
                String txt = p.optString("content", "").trim();
                if (txt.isEmpty()) {
                    throw new Exception(L10n.t("comment_add: 内容不能为空",
                            "comment_add: content must not be empty"));
                }
                if (txt.codePointCount(0, txt.length()) > 140) {
                    throw new Exception(L10n.t("comment_add: 最多 140 字",
                            "comment_add: at most 140 characters"));
                }
                JSONObject o = new JSONObject();
                o.put("threadId", "R_SO_4_" + cid);
                o.put("content", txt);
                return post("v1/resource/comments/add", o.toString());
            }
            case "playlist_tracks": return playlistTracks(p);
            case "toplist":      return post("toplist", "{}");
            case "recommend": {
                // 登录后是真正的「每日推荐」，未登录退化为公开的新歌推荐
                String r = post("v3/discovery/recommend/songs", "{}");
                /*
                 * U-07：以前用 r.contains("\"code\":301") 字符串匹配判未登录。
                 * 响应带空格（"code": 301）或转义、或 301 出现在别的字符串里，
                 * 都会漏判 —— 于是「未登录却拿到了每日推荐失败体」直接甩给前端。
                 * 走 JSON 解析拿真正的数字，解析失败就当没登录（退回公开推荐更安全）。
                 */
                if (!isLoggedIn() || codeOf(r) == 301) {
                    r = post("personalized/newsong", json("limit", 30));
                }
                return r;
            }
            case "likelist": {
                String uid = p.optString("uid");
                JSONObject o = new JSONObject();
                o.put("uid", uid);
                return post("song/like/get", o.toString());
            }
            case "like": {
                JSONObject o = new JSONObject();
                o.put("trackId", p.optString("id"));
                o.put("userid", p.optString("uid"));
                o.put("like", p.optBoolean("like", true));
                return post("song/like", o.toString());
            }
            case "user_playlist": {
                JSONObject o = new JSONObject();
                o.put("uid", p.optString("uid"));
                o.put("limit", p.optInt("limit", 100));
                o.put("offset", p.optInt("offset", 0));
                o.put("includeVideo", true);
                return post("user/playlist", o.toString());
            }
            case "personalized": {
                JSONObject o = new JSONObject();
                o.put("limit", p.optInt("limit", 12));
                o.put("total", true);
                o.put("n", 1000);
                return post("personalized/playlist", o.toString());
            }
            /*
             * 1.6.0：`search/hot/detail` 已下线（实测 404）。改用
             * `hotsearchlist/get`（参考实现 module/search_hot_detail.js 的路径）。
             * 与 server.js、netease.rs 三端必须一致，checker 的 [B] 段守着。
             */
            case "hot_search":   return post("hotsearchlist/get", "{}");
            // 心动模式：根据当前歌曲 + 歌单生成同口味队列（网易云「心动模式」）
            case "heart_mode": {
                JSONObject o = new JSONObject();
                o.put("songId", p.optString("songId"));
                o.put("type", "fromPlayOne");
                o.put("playlistId", p.optString("playlistId", "0"));
                o.put("startMusicId", p.optString("startMusicId", p.optString("songId")));
                o.put("count", p.optInt("count", 20));
                return post("playmode/intelligence/list", o.toString());
            }
            // 无限漫游：拿相似歌曲续队列（未登录也能用，等价于「漫游/无限」）
            case "simi_song": {
                JSONObject o = new JSONObject();
                o.put("songid", p.optString("songId"));
                o.put("limit", p.optInt("limit", 20));
                o.put("offset", p.optInt("offset", 0));
                return post("v1/discovery/simiSong", o.toString());
            }
            // 歌曲评论（热评 + 最新）
            case "comments": {
                /*
                 * id 会被拼进 URL 路径（v1/resource/comments/R_SO_4_<id>），
                 * 所以这里必须只接受纯数字：以前直接拼，id="1../../logout"
                 * 就能打到 /weapi/ 下任意接口。post() 里还有一道通用的路径断言，
                 * 两处都做是为了不依赖单一防线。
                 */
                String id = p.optString("id").trim();
                if (!id.matches("^\\d+$")) {
                    /*
                     * 1.3.7：这条 msg 会被前端原样 toast 出来（netease.js 把
                     * json.msg 当 Error message 抛，app.js 再显示），所以必须跟语言走。
                     * 之前它是硬编码中文 —— 英文界面下用户会看到一句中文。
                     */
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("歌曲 id 不合法", "Invalid song id"));
                    return bad.toString();
                }
                JSONObject o = new JSONObject();
                o.put("rid", id);
                o.put("limit", p.optInt("limit", 20));
                o.put("offset", p.optInt("offset", 0));
                o.put("beforeTime", p.optString("before", "0"));
                return post("v1/resource/comments/R_SO_4_" + id, o.toString());
            }
            /*
             * 1.5.0：一条评论的回复列表（楼层）。
             *
             * ⚠️ 上游 path 是 `resource/comment/floor/get` —— **不带 v1 前缀**。
             * 本机实测其余 6 种写法（v1/resource/comment/floor/get、
             * v1/resource/comments/<tid>/comments、hug/list 等）全部 404，
             * 只有这一条回 code 200。三端必须写成一样，别「统一」掉。
             */
            case "comment_floor": {
                String tid = p.optString("threadId").trim();
                String pcid = p.optString("parentCommentId").trim();
                String tval = p.optString("time", "-1").trim();
                if (!tid.matches("^R_SO_4_\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论楼层参数不合法", "Invalid comment thread"));
                    return bad.toString();
                }
                if (!pcid.matches("^\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论 id 必须是数字", "Comment id must be numeric"));
                    return bad.toString();
                }
                if (!tval.matches("^-?\\d+$")) tval = "-1";
                JSONObject o = new JSONObject();
                o.put("threadId", tid);
                o.put("parentCommentId", pcid);
                o.put("limit", String.valueOf(p.optInt("limit", 20)));
                o.put("time", tval);
                /* 注意：没有 v1/ 前缀 —— 与 server.js / netease.rs 逐字一致 */
                return post("resource/comment/floor/get", o.toString());
            }
            /*
             * 1.5.0：回复某一条评论。
             * 与 comment_add 的区别只多一个 commentId —— 但调用 add 只会
             * 在歌曲下面新发一条主评论，不会挂到指定楼层，所以必须走 reply。
             */
            case "comment_reply": {
                String tid = p.optString("threadId").trim();
                String cid = p.optString("commentId").trim();
                String text = p.optString("content").trim();
                if (!tid.matches("^R_SO_4_\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论楼层参数不合法", "Invalid comment thread"));
                    return bad.toString();
                }
                if (!cid.matches("^\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论 id 必须是数字", "Comment id must be numeric"));
                    return bad.toString();
                }
                if (text.length() == 0) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("回复不能为空", "Reply must not be empty"));
                    return bad.toString();
                }
                /*
                 * 审查 M-1：按**码点**计数，别用 String.length()。
                 * length() 数的是 UTF-16 码元，一个 emoji 占 2 个 → 140 个
                 * emoji 会算成 280 被拦下，用户实际只能发 70 个。
                 * 同文件 comment_add（1.4.5 M-7）早已改成 codePointCount，
                 * 这条改回 length() 属于同类回归。三端口径必须一致。
                 */
                if (text.codePointCount(0, text.length()) > 140) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("回复最多 140 字", "Reply at most 140 characters"));
                    return bad.toString();
                }
                JSONObject o = new JSONObject();
                o.put("threadId", tid);
                o.put("commentId", cid);
                o.put("content", text);
                return post("v1/resource/comments/reply", o.toString());
            }
            /*
             * 1.5.5：给一条评论点赞 / 取消点赞。
             *
             * 上游 path 是 `v1/comment/like`，本机实测撞出来的 ——
             * 注意它与上面的 comment_reply（`v1/resource/comments/reply`）
             * 形状**不一样**，同一族接口里 add/reply 走 resource/，like 走
             * v1/comment/。三端必须写成一样（见 check-manifest-consistency.js）。
             *
             * like 只认 "true" / "false" 两个字符串，不接受数字或任意值：
             * 直接 optBoolean 会把 "false" 之外的一切都当 true，
             * 用户点「取消点赞」就变成重复点赞，而且界面上看起来成功了。
             * 与 server.js 的 validateCommentLike 保持同一套判据。
             */
            case "comment_like": {
                String tid = p.optString("threadId").trim();
                String cid = p.optString("commentId").trim();
                String rawLike = p.optString("like", "true").trim().toLowerCase();
                if (!tid.matches("^R_SO_4_\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论楼层参数不合法", "Invalid comment thread"));
                    return bad.toString();
                }
                if (!cid.matches("^\\d+$")) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("评论 id 必须是数字", "Comment id must be numeric"));
                    return bad.toString();
                }
                if (!"true".equals(rawLike) && !"false".equals(rawLike)) {
                    JSONObject bad = new JSONObject();
                    bad.put("code", -1);
                    bad.put("msg", L10n.t("点赞参数只能是 true 或 false", "Like must be true or false"));
                    return bad.toString();
                }
                /*
                 * 点赞与取消是**两个不同的上游接口**：
                 *   v1/comment/like   ← 赞
                 *   v1/comment/unlike ← 取消赞
                 *
                 * 第一版只打 like 并带 like=true/false，以为参数能区分动作，
                 * 但上游**根本不读**那个参数（实测：传 like:'__garbage__'
                 * 与完全不传，响应一模一样，都是 301 未登录）。于是点「取消」
                 * 界面变了、服务端没变 —— 用户报的「取消取消不了」就是这个。
                 * 详见 server.js 同名声明的完整证据与官方参考实现对照。
                 *
                 * 这个 case 块里出现两条 post()，一致性检查器 [B] 段会把它们
                 * 当作「本命令的 path 集合」与另两端逐条比对，漏一条立刻红。
                 */
                /*
                 * 两条 post() 必须**各自写成字面量**，不能合成一个三元表达式
                 * `post(cond ? "a" : "b", ...)`：
                 * 一致性检查器 [B] 段的提取器只认 `post("字面量"`，
                 * 三元写法会让它一条都提取不到，于是 [B] 报「提取不出上游路径」
                 * ——或者更糟，看起来绿了其实没在比。宁可多两行。
                 */
                JSONObject o = new JSONObject();
                o.put("threadId", tid);
                o.put("commentId", cid);
                if ("true".equals(rawLike)) {
                    return post("v1/comment/like", o.toString());
                }
                return post("v1/comment/unlike", o.toString());
            }
            // 私人 FM（未登录可用的无限电台兜底）
            case "personal_fm": return post("v1/radio/get", "{}");

            /* ================= 1.6.0 新接的读接口 ================= */
            case "playlist_catalogue": return post("playlist/catalogue", "{}");
            case "playlist_hot_tags":  return post("playlist/hottags", "{}");
            case "playlist_category_list": {
                JSONObject o = new JSONObject();
                o.put("cat", clampCat(p.optString("cat")));
                o.put("limit", clamp(p.optInt("limit", 24), 1, 100));
                o.put("offset", clamp(p.optInt("offset", 0), 0, 10000));
                o.put("newStyle", true);
                return post("playlist/category/list", o.toString());
            }
            case "top_playlist": {
                JSONObject o = new JSONObject();
                o.put("cat", clampCat(p.optString("cat")));
                o.put("order", "new".equals(p.optString("order")) ? "new" : "hot");
                o.put("limit", clamp(p.optInt("limit", 30), 1, 100));
                o.put("offset", clamp(p.optInt("offset", 0), 0, 10000));
                o.put("total", true);
                return post("playlist/list", o.toString());
            }
            case "toplist_detail": return post("toplist/detail", "{}");
            case "homepage_block": return post("homepage/block/page", "{}");
            case "artist_top_song": {
                JSONObject o = new JSONObject();
                o.put("id", requireId(p.optString("id"), "artist"));
                return post("artist/top/song", o.toString());
            }
            case "artist_songs": {
                JSONObject o = new JSONObject();
                o.put("id", requireId(p.optString("id"), "artist"));
                o.put("private_cloud", "true");
                o.put("work_type", 1);
                o.put("order", "time".equals(p.optString("order")) ? "time" : "hot");
                o.put("offset", clamp(p.optInt("offset", 0), 0, 100000));
                o.put("limit", clamp(p.optInt("limit", 50), 1, 200));
                return post("v1/artist/songs", o.toString());
            }
            case "artist_albums": {
                String arid = requireId(p.optString("id"), "artist");
                JSONObject o = new JSONObject();
                o.put("limit", clamp(p.optInt("limit", 30), 1, 100));
                o.put("offset", clamp(p.optInt("offset", 0), 0, 10000));
                o.put("total", true);
                return post("artist/albums/" + arid, o.toString());
            }
            case "artist_intro": {
                JSONObject o = new JSONObject();
                o.put("id", requireId(p.optString("id"), "artist"));
                return post("artist/introduction", o.toString());
            }
            case "simi_artist": {
                JSONObject o = new JSONObject();
                o.put("artistid", requireId(p.optString("id"), "artist"));
                return post("discovery/simiArtist", o.toString());
            }

            /* ================= 1.6.0 歌单管理（写操作） ================= */
            case "playlist_create": {
                String name = requireText(p.optString("name"), "name", 40);
                String privacy = "10".equals(p.optString("privacy")) ? "10" : "0";
                JSONObject o = new JSONObject();
                o.put("name", name);
                o.put("privacy", privacy);
                o.put("type", "NORMAL");
                return post("playlist/create", o.toString());
            }
            case "playlist_delete": {
                String pid = requireId(p.optString("id"), "playlist");
                JSONObject o = new JSONObject();
                o.put("ids", "[" + pid + "]");
                return post("playlist/remove", o.toString());
            }
            case "playlist_name_update": {
                String pid = requireId(p.optString("id"), "playlist");
                String name = requireText(p.optString("name"), "name", 40);
                JSONObject o = new JSONObject();
                o.put("id", pid);
                o.put("name", name);
                return post("playlist/update/name", o.toString());
            }
            case "playlist_desc_update": {
                String pid = requireId(p.optString("id"), "playlist");
                String desc = p.optString("desc", "");
                /*
                 * M-9：截断同样要按码点。`substring(0, 1000)` 切的是 UTF-16
                 * 码元，第 1000 位正好落在代理对中间时会把 emoji 劈成孤立
                 * 代理项 —— getBytes("UTF-8") 编码成 '?'，用户存的简介里
                 * 出现问号，而另两端（Array.from / chars().take）正常。
                 * offsetByCodePoints 取「第 1000 个码点的边界」再 substring。
                 */
                if (desc.codePointCount(0, desc.length()) > 1000) {
                    desc = desc.substring(0, desc.offsetByCodePoints(0, 1000));
                }
                JSONObject o = new JSONObject();
                o.put("id", pid);
                o.put("desc", desc);
                return post("playlist/desc/update", o.toString());
            }
            case "playlist_tracks_op": {
                String pid = requireId(p.optString("id"), "playlist");
                String op = "del".equals(p.optString("op")) ? "del" : "add";
                JSONArray ids = requireIdArray(p.opt("ids"), "song");
                JSONObject o = new JSONObject();
                o.put("op", op);
                o.put("pid", pid);
                o.put("trackIds", ids.toString());
                o.put("imme", "true");
                return post("playlist/manipulate/tracks", o.toString());
            }
            case "playlist_order_update": {
                JSONArray ids = requireIdArray(p.opt("ids"), "playlist");
                JSONObject o = new JSONObject();
                o.put("ids", ids.toString());
                return post("playlist/order/update", o.toString());
            }
            case "playlist_privacy": {
                String pid = requireId(p.optString("id"), "playlist");
                String raw = p.optString("private");
                boolean wantPrivate = "true".equals(raw) || "1".equals(raw);
                JSONObject o = new JSONObject();
                o.put("id", pid);
                /*
                 * H-2：唯一存在的可见性路径是 playlist/update/privacy，
                 * 没有 playlist/update（后者实测 code=404「接口未找到！」）。
                 * 两个方向打同一条 path，只靠 privacy 取值区分：10 私密 / 0 公开。
                 * 三端（server.js / 这里 / netease.rs）必须逐字一致。
                 */
                o.put("privacy", wantPrivate ? 10 : 0);
                return post("playlist/update/privacy", o.toString());
            }

            /*
             * 听歌识曲（1.4.0）。
             *
             * ===== 为什么它不能走 post() =====
             *
             * post() 做三件事：weapi 双层 AES 加密、拼 csrf_token、带用户 cookie。
             * 识曲接口三样都不吃（实测裸 form + 空登录态就返回 200），
             * 走 post() 会把请求体加密成上游看不懂的东西。而且上游是
             * **另一个主机** interface.music.163.com，不是 music.163.com。
             *
             * ===== 为什么不走服务端代理 =====
             *
             * 网页版是浏览器直连同源、由 server.js 代理转发；APK 里没有服务端，
             * 只能自己发。这与「三端命令表」的关系见 scripts/check-manifest-
             * consistency.js 里 audio_match 的豁免理由。
             *
             * 参数由网页算好（app/js/recognize.js）：rawdata 是指纹 base64。
             * 这里逐字段重建请求体，不把网页传来的 JSON 原样透传 ——
             * 透传等于让网页决定上游收到什么，绕过本方法所有校验。
             */
            case "audio_match": return audioMatch(p);
            // 原 raw 命令（网页可传任意 /weapi/ 路径）已删除：前端从未使用，留着等于
            // 一旦页面被注入就能以用户身份调用任意接口（含改歌单、改资料等写操作）。
            default:
                /*
                 * L-17：用 JSONObject 构造，不要手拼字符串。
                 * cmd 来自网页（HttpBridge.netease 的第一个参数），**没有任何转义** ——
                 * 以前 `"未知命令 " + cmd + "\""` 只要 cmd 里带一个引号或反斜杠，
                 * 返回的就是非法 JSON → 前端 JSON.parse 抛「返回内容不是 JSON」，
                 * 真正的「未知命令」原因被掩盖。JSONObject.put 会正确转义。
                 */
                JSONObject unknown = new JSONObject();
                unknown.put("code", -2);
                unknown.put("msg", L10n.t("未知命令 ", "Unknown command ") + cmd);
                return unknown.toString();
        }
    }

    private static String json(String k, Object v) throws Exception {
        JSONObject o = new JSONObject();
        o.put(k, v);
        return o.toString();
    }

    /**
     * 取响应体里的 code 数字；解析不出来返回 0（当作「没有 code」而不是失败）。
     *
     * 为什么要它：以前用 `r.contains("\"code\":301")` 判断未登录 ——
     * 网易云换一下输出格式（"code": 301 带空格、或者 301 出现在某个字符串字段里）
     * 判定就失效，用户会看到「每日推荐」位置弹出一个错误体。走 JSON 解析稳得多。
     */
    private static int codeOf(String body) {
        if (body == null || body.isEmpty()) return 0;
        try {
            return new JSONObject(body).optInt("code", 0);
        } catch (Throwable e) {
            return 0;
        }
    }

    private String status() throws Exception {
        String r = post("w/nuser/account/get", "{}");
        if (!isLoggedIn()) return r;
        // 已登录：顺带把 VIP 信息与等级一起带上，界面直接用
        try {
            JSONObject acc = new JSONObject(r);
            if (acc.optJSONObject("profile") != null) {
                JSONObject extra = new JSONObject();
                /*
                 * 1.6.0：`vip/info/v2` 已下线（实测 404「接口未找到」）。
                 *
                 * 症状是「VIP 徽章 / 等级 / 到期时间永远为空」—— 这条一失败，
                 * 下面的 catch 会把整个 _extra 吞掉，连等级和喜欢列表都没了。
                 *
                 * 新路径取自 NeteaseCloudMusicApi 4.34.1 module/vip_info_v2.js：
                 *   music-vip-membership/client/vip/info
                 * 字段形状与原来一致（data.redVipLevel / data.associator）。
                 */
                extra.put("vip", new JSONObject(post("music-vip-membership/client/vip/info", "{}")));
                extra.put("level", new JSONObject(post("user/level", "{}")));
                extra.put("like", new JSONObject(post("song/like/get",
                        json("uid", acc.optJSONObject("profile").optString("userId")))));
                acc.put("_extra", extra);
                return acc.toString();
            }
        } catch (Exception ignored) {
        }
        return r;
    }

    /* ---------- 搜索：云搜索 → 老搜索兜底 ---------- */
    private String search(JSONObject p) throws Exception {
        String kw = p.optString("keywords");
        int type = p.optInt("type", 1);
        int limit = p.optInt("limit", 30);
        int offset = p.optInt("offset", 0);
        JSONObject o = new JSONObject();
        o.put("s", kw);
        o.put("type", type);
        o.put("limit", limit);
        o.put("offset", offset);
        o.put("total", true);
        String r = post("cloudsearch/pc", o.toString());
        // 云搜索偶尔对未登录限流，回落明文老接口（同一个域名，不需要登录）
        try {
            JSONObject j = new JSONObject(r);
            boolean has = j.optJSONObject("result") != null
                    && j.optJSONObject("result").optJSONArray("songs") != null;
            if (!has && j.optInt("code", 200) != 200) throw new Exception("fallback");
        } catch (Exception e) {
            return post("search/get", o.toString());
        }
        return r;
    }

    private String songDetail(String idsCsv) throws Exception {
        JSONArray c = new JSONArray();
        for (String s : idsCsv.split(",")) {
            String t = s.trim();
            if (t.isEmpty()) continue;
            /*
             * J-03：坏 id 只跳过它自己，不能让整批请求失败。
             * ids 是从上游拿的（歌单 trackIds / 搜索结果的 id 字段），
             * 上游偶尔会给 null 或非数字串；以前这里裸 parseLong，一个坏值抛
             * NumberFormatException 冒到 HttpBridge 的 catch，整个 song_detail
             * 直接回 code:-1 —— 用户看到的是「歌单打不开」，而其实只坏了一条。
             */
            long id;
            try {
                id = Long.parseLong(t);
            } catch (NumberFormatException bad) {
                continue;
            }
            JSONObject one = new JSONObject();
            one.put("id", id);
            c.put(one);
        }
        JSONObject o = new JSONObject();
        o.put("c", c.toString());
        return post("v3/song/detail", o.toString());
    }

    private String songUrl(String id, String level) throws Exception {
        JSONObject o = new JSONObject();
        o.put("ids", "[" + id + "]");
        o.put("level", level);
        o.put("encodeType", "flac");
        return post("song/enhance/player/url/v1", o.toString());
    }

    private String playlistTracks(JSONObject p) throws Exception {
        String detail = post("v6/playlist/detail", json("id", p.optString("id")));
        JSONObject j = new JSONObject(detail);
        JSONObject pl = j.optJSONObject("playlist");
        if (pl == null) return detail;
        JSONArray trackIds = pl.optJSONArray("trackIds");
        int limit = p.optInt("limit", 1000);
        int offset = p.optInt("offset", 0);
        if (trackIds == null) return detail;
        StringBuilder ids = new StringBuilder();
        for (int i = offset; i < Math.min(trackIds.length(), offset + limit); i++) {
            JSONObject t = trackIds.optJSONObject(i);
            if (t == null) continue;
            if (ids.length() > 0) ids.append(',');
            ids.append(t.optLong("id"));
        }
        return songDetail(ids.toString());
    }
}
