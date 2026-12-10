/*
 * Ripple · 下载链路纯逻辑的 JVM 回归护栏（1.5.4 新增）
 *
 * ============================ 这个文件为什么存在 ============================
 *
 * 1.5.2 审查判了 D-1 [high]：停滞看门狗只置标志位、从不中断连接 ——
 * 号称修好的「下载卡住」在两种典型形态下完全无效。它之所以能过审，
 * 结构性的原因是**Java 层一个自动化测试都没有**（`find . -name '*Test*.java'` = 0）。
 *
 * 1.5.3 把这个链路重做了（真 disconnect + 速率判据 + read 循环内自查），
 * 开发者当时在 /tmp 写过 JVM 实验脚本验证：纯挂死 42.6s 被打断、
 * 涓流 46s 判停滞。但那些脚本**没入库**，等于一次性证据 ——
 * 下次谁改动这段，没人能重跑。
 *
 * 1.5.4 的修法不是「给 UpdateChecker 补测试」（它 extends Activity、
 * 依赖 Context/Handler/Looper，纯 JVM 跑不起来，硬测只能测桩子），
 * 而是把链路里**唯一需要判对错的那部分**抽成零依赖的 DownloadLogic：
 *   · 停滞判据        settleWindow()
 *   · 失败分类        classify()
 *   · 四个阈值常量    STALL_TIMEOUT_MS / MIN_PROGRESS_BYTES / …
 *
 * 于是本文件测的就是**产品线上跑的那份判据本身** —— 不是复制一份逻辑，
 * 也不是给 Android 类打桩。这是 1.5.4 补上 D-1~D-7 护栏的方式。
 *
 * ============================ 怎么跑 ============================
 *
 * 由 tests/run.sh 的 java 段自动跑（需要 JDK 17+ 与 android.jar）；
 * 找不到 JDK 时整段 skip 并打印警告，不阻塞其它测试。
 * 手动跑：bash tests/java/run-java-tests.sh
 *
 * 注意：本文件**故意不引 JUnit**。仓库零第三方依赖，装 JUnit 要么提交 jar
 * 要么让 CI 联网拉包；两者都有维护成本，而这里只需要一个 assert。
 * 做法是一个极小的自建断言器 + main()，失败时非零退出 ——
 * run.sh 只认退出码，足够。
 */
package com.ripple.app;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.List;

/**
 * DownloadLogic 的行为级测试。
 *
 * 每条用例都是「真实会发生的形态」，不是「看着像的形态」：
 * 涓流用例用的是 29 秒 1 字节 —— 那正是 1.5.2 漏判的那个真实场景；
 * 停滞用例用的是纯挂死（delta 恒为 0）。
 */
public final class DownloadLogicTest {

    private static int passed = 0;
    private static final List<String> failures = new ArrayList<>();

    public static void main(String[] args) {
        testFreshWindowNeverStalls();
        testPureHangIsStalled();
        testTrickleIsStalled();              // ← 1.5.2 漏判的那个真实形态
        testHealthyDownloadKeepsGoing();
        testBoundaryJustEnoughBytes();
        testClassifyByTypeNotMessage();      // ← 判据必须是类型，不是文案
        testClassifyNullIsNetwork();
        testClassifyInternalBugs();
        testConstantsAreSane();
        testWatchdogActuallyDisconnects();

        System.out.println("ℹ java tests " + (passed + failures.size()));
        System.out.println("ℹ java pass " + passed);
        System.out.println("ℹ java fail " + failures.size());
        if (!failures.isEmpty()) {
            for (String f : failures) System.out.println("✖ " + f);
            System.exit(1);
        }
    }

    /* ------------------------------------------------------------ 断言器 */

    private static void check(boolean ok, String what) {
        if (ok) {
            passed++;
        } else {
            failures.add(what);
        }
    }

    private static void eq(Object actual, Object expected, String what) {
        boolean ok = (actual == null) ? expected == null : actual.equals(expected);
        check(ok, what + "（实际 " + actual + "，期望 " + expected + "）");
    }

    /* -------------------------------------------------- ① 停滞判据：四个形态 */

    /**
     * 下载刚开始的那一瞬间（windowMs=0、delta=0）**不许**判停滞。
     *
     * 这是最容易写错的一条：如果没有「窗口还没攒够时间就一律不判」这一句，
     * 每条下载都会在第一跳被自己掐死 —— 而且第一次真机跑就 100% 复现，
     * 属于那种「一看就知道」的错。但反过来，这行代码也可能被人「顺手优化掉」，
     * 所以要有护栏。
     */
    private static void testFreshWindowNeverStalls() {
        DownloadLogic.WindowVerdict v = DownloadLogic.settleWindow(0, 0, 0);
        check(!v.stalled, "刚起步（windowMs=0, delta=0）不能判停滞");
        eq(v.deltaBytes, 0L, "刚起步的 delta 应为 0");

        DownloadLogic.WindowVerdict v2 = DownloadLogic.settleWindow(1000, 1000, 44000);
        check(!v2.stalled, "窗口还没攒够 " + DownloadLogic.STALL_TIMEOUT_MS + "ms 时不能判停滞");
    }

    /**
     * 情形 A：纯挂死 —— 服务端发了响应头就再也不发 body，也不关连接。
     *
     * 字节数一个都不涨。窗口攒满 45 秒后必须判停滞，否则 read() 永远阻塞在
     * 那里，UI 停在「下载中 0%」，按钮 disabled，永久卡住。
     */
    private static void testPureHangIsStalled() {
        long t = DownloadLogic.STALL_TIMEOUT_MS;
        DownloadLogic.WindowVerdict v = DownloadLogic.settleWindow(0, 0, t);
        check(v.stalled, "纯挂死（45 秒内 0 字节）必须判停滞");
        eq(v.deltaBytes, 0L, "纯挂死的 delta 应为 0");
        eq(v.windowMs, t, "windowMs 应原样带出");

        /* 再多等一会儿也必须还是停滞 —— 不能只在恰好 45 秒那一刻判一次 */
        DownloadLogic.WindowVerdict v2 = DownloadLogic.settleWindow(0, 0, t * 3);
        check(v2.stalled, "纯挂死超过三个窗口仍必须判停滞");
    }

    /**
     * 情形 B：涓流 —— 服务端每 29 秒吐 1 个字节。
     *
     * **这是 1.5.2 漏判的那个形态**：旧判据是「字节数有没有变化」，
     * 而涓流每次都在变（+1），于是永远判为「在动」，1 byte/29s 能挂好几天。
     *
     * 本用例就是审查 D-1 的复现步骤：45 秒窗口里只涨了 1~2 字节
     * （29 秒 × 45 秒内 → 1 或 2 次），远低于 MIN_PROGRESS_BYTES=512，
     * 必须判停滞。
     */
    private static void testTrickleIsStalled() {
        long t = DownloadLogic.STALL_TIMEOUT_MS;
        /* 45 秒里只来了 1 个字节 */
        DownloadLogic.WindowVerdict v1 = DownloadLogic.settleWindow(0, 1, t);
        check(v1.stalled, "涓流 45 秒只涨 1 字节必须判停滞（1.5.2 就是在这里漏判的）");

        /* 45 秒里来了 2 个字节（跨过两个 29 秒周期） */
        DownloadLogic.WindowVerdict v2 = DownloadLogic.settleWindow(0, 2, t);
        check(v2.stalled, "涓流 45 秒只涨 2 字节必须判停滞");

        /*
         * 反向对照：这条是防止「修过头」。
         * 同样是涓流，但只要窗口内增量达到 MIN_PROGRESS_BYTES，就不能误杀 ——
         * 否则弱网用户永远下不完（每次快好了就被判停滞重来）。
         */
        DownloadLogic.WindowVerdict ok =
                DownloadLogic.settleWindow(0, DownloadLogic.MIN_PROGRESS_BYTES, t);
        check(!ok.stalled, "窗口内增量达到 MIN_PROGRESS_BYTES 时不能判停滞（否则弱网永远下不完）");
    }

    /** 正常下载：45 秒内下了几 MB，绝不能被误判停滞。 */
    private static void testHealthyDownloadKeepsGoing() {
        long t = DownloadLogic.STALL_TIMEOUT_MS;
        DownloadLogic.WindowVerdict v = DownloadLogic.settleWindow(0, 2_000_000L, t);
        check(!v.stalled, "正常下载 45 秒 2MB 不能被误判停滞");
        eq(v.deltaBytes, 2_000_000L, "健康下载的 delta 应等于增量");

        /* 增量恰好等于下限：算「在动」（判据是 <，不是 <=） */
        DownloadLogic.WindowVerdict edge =
                DownloadLogic.settleWindow(0, DownloadLogic.MIN_PROGRESS_BYTES, t);
        check(!edge.stalled, "增量恰好等于下限时算在动（判据必须是 delta < MIN，不能是 <=）");
    }

    /** 边界：下限 - 1 字节必须判停滞，下限必须放行。两端一起锁死这个数字。 */
    private static void testBoundaryJustEnoughBytes() {
        long t = DownloadLogic.STALL_TIMEOUT_MS;
        long justUnder = DownloadLogic.MIN_PROGRESS_BYTES - 1;
        DownloadLogic.WindowVerdict v = DownloadLogic.settleWindow(0, justUnder, t);
        check(v.stalled, "增量 = 下限-1 必须判停滞");
    }

    /* -------------------------------------------- ② 失败分类：按类型，不按文案 */

    /**
     * 分类必须看**异常类型**，不能看 message 里有没有某几个字。
     *
     * 这条是 1.5.3 D-7 的护栏。旧实现按 `getMessage()` 里有没有
     * 「没有进展 / stalled」「不完整」「目录」来分类，三个具体危害：
     *   ① 跨语言失效：中文判据在英文界面永远匹配不上；
     *   ② 改文案 = 悄悄改行为，而且不报错；
     *   ③ i18n 测试会把这种写法当成「英文界面显示中文」报红。
     *
     * 本用例的做法：给每个类型配一个**故意误导的 message**
     * （例如让 VerifyFailed 的文案里写「没有进展」），
     * 断言分类结果跟着**类型**走，不跟着文案走。
     */
    private static void testClassifyByTypeNotMessage() {
        /* 文案在说「停滞」，但类型是校验失败 → 必须归 VERIFY */
        DownloadLogic.VerifyFailed vf =
                new DownloadLogic.VerifyFailed("下载停滞（提示：这句是骗你的）");
        eq(DownloadLogic.classify(vf), DownloadLogic.FailKind.VERIFY,
                "分类必须看类型：VerifyFailed 的类型是 VERIFY，不能被 message 里的「停滞」带偏");

        /* 文案在说「网络错误」，但类型是停滞 → 必须归 STALLED */
        DownloadLogic.StalledDownload sd =
                new DownloadLogic.StalledDownload("网络错误（提示：这句也是骗你的）");
        eq(DownloadLogic.classify(sd), DownloadLogic.FailKind.STALLED,
                "分类必须看类型：StalledDownload 的类型是 STALLED");

        /* 写入失败同理 */
        DownloadLogic.VanishedWriteError vw =
                new DownloadLogic.VanishedWriteError("校验失败（骗你的）");
        eq(DownloadLogic.classify(vw), DownloadLogic.FailKind.WRITE,
                "分类必须看类型：VanishedWriteError 的类型是 WRITE");

        /*
         * 系统异常：Message 里塞中文「停滞」也不能被归成 STALLED ——
         * 系统异常的文案完全不可控（可能是任何语言），拿它当判据必然出错。
         */
        IOException io = new IOException("下载停滞 没有进展");   // 故意塞中文
        eq(DownloadLogic.classify(io), DownloadLogic.FailKind.NETWORK,
                "普通 IOException 即使 message 写着「停滞」，也必须归 NETWORK（看类型不看文案）");

        eq(DownloadLogic.classify(new SocketTimeoutException("超时")),
                DownloadLogic.FailKind.NETWORK, "SocketTimeoutException 应归 NETWORK");
        eq(DownloadLogic.classify(new FileNotFoundException("没有那个文件")),
                DownloadLogic.FailKind.WRITE, "FileNotFoundException 应归 WRITE");
    }

    /** null 归 NETWORK（这条链路九成是网络，归错只是文案略偏）。 */
    private static void testClassifyNullIsNetwork() {
        eq(DownloadLogic.classify(null), DownloadLogic.FailKind.NETWORK,
                "classify(null) 必须归 NETWORK，不能抛 NPE");
    }

    /** 我们自己的 bug（NPE / IllegalState / JSON 异常）归 INTERNAL，不是 NETWORK。 */
    private static void testClassifyInternalBugs() {
        eq(DownloadLogic.classify(new NullPointerException()),
                DownloadLogic.FailKind.INTERNAL, "NPE 应归 INTERNAL");
        eq(DownloadLogic.classify(new IllegalStateException("状态不对")),
                DownloadLogic.FailKind.INTERNAL, "IllegalStateException 应归 INTERNAL");
        eq(DownloadLogic.classify(new IllegalArgumentException("参数不对")),
                DownloadLogic.FailKind.INTERNAL, "IllegalArgumentException 应归 INTERNAL");
    }

    /* ------------------------------ ④ 看门狗真的会中断连接（D-1 的核心） */

    /**
     * 【源码级】看门狗判停滞之后必须**真的调用 disconnect()**。
     *
     * 为什么这条只能做源码级检查，不能做行为级：
     *   `disconnect()` 写在 UpdateChecker 的看门狗线程里，而那个类
     *   `extends Activity`、要 Context/Handler/Looper 才能实例化，
     *   纯 JVM 里造不出来（硬造只能塞一堆桩子，测到的是桩子不是产品）。
     *
     * 但这不代表可以没有护栏 —— 恰恰相反，**这一条正是 1.5.2 假修的现场**：
     *   全文件 `grep -n abort` 只有 3 行**注释**、0 次调用，
     *   而注释里写着「用 abort() 而不是 disconnect()」。
     *   读代码的人看到注释会以为已经做了，实际上一次都没调。
     *
     * 所以判据必须是「**去注释以后**还有没有这次调用」：
     *   · 找看门狗线程体（`"ripple-dl-watchdog"` 之前的那段 Runnable）；
     *   · 剥掉注释；
     *   · 断言里面同时有 `stalled.set(true)` 和 `disconnect()`。
     *
     * 只断言「文件里出现过 disconnect」是不够的 —— 文件里有 4 处
     * disconnect（收尾、异常路径都用得到），看门狗那处删掉照样能命中。
     */
    private static void testWatchdogActuallyDisconnects() {
        java.nio.file.Path src = java.nio.file.Paths.get(System.getProperty("ripple.src",
                "android/app/src/main/java/com/ripple/app/UpdateChecker.java"));
        String code;
        try {
            code = new String(java.nio.file.Files.readAllBytes(src),
                    java.nio.charset.StandardCharsets.UTF_8);
        } catch (IOException e) {
            /* 找不到源码：不静默放过，明确失败 —— 否则这条护栏等于不存在 */
            check(false, "读不到 UpdateChecker.java（路径 " + src.toAbsolutePath()
                    + "）—— 看门狗是否真 disconnect 的护栏失效了");
            return;
        }

        /*
         * 剥注释：这一条是本用例的灵魂。
         *
         * 1.5.2 的假修**注释写得比代码还像修好了** —— 文件里三行注释都在说
         * 「主动 abort 当前连接」「用 abort() 而不是 disconnect()」，
         * 而实际调用次数是 0。如果不剥注释就搜关键词，那三行注释会直接
         * 把护栏骗绿（正是 1.5.2 T-1 第 3 处假绿的同一个形状）。
         */
        String stripped = stripJavaComments(code);

        int wd = stripped.indexOf("ripple-dl-watchdog");
        check(wd > 0, "找不到看门狗线程（ripple-dl-watchdog）—— 它被删了或改名了，请同步本用例");
        if (wd <= 0) return;

        /*
         * 往回取一个窗口当线程体。窗口要够大：看门狗线程体本身有 50 行左右
         * （含大量说明），6000 字符足够覆盖，又不足以把下载收尾那段的
         * disconnect 也圈进来 —— 圈进来就会假绿。
         */
        int from = Math.max(0, wd - 6000);
        String body = stripped.substring(from, wd);

        check(body.contains("stalled.set(true)"),
                "看门狗线程体里没有 stalled.set(true) —— 它没有把「停滞」这个结论传出去");
        check(body.contains(".disconnect()"),
                "看门狗线程体里没有 .disconnect() —— 这正是 1.5.2 D-1 的假修："
                        + "只置标志位、从不中断连接。看门狗持有 connRef 却不断开，"
                        + "阻塞中的 read() 永远不会醒，下载停在 0% 永久卡住");

        /*
         * 反向自证：如果这段窗口里**本来就**没有 disconnect，
         * 那上面那条「没有就红」是有效的。但若将来有人把 disconnect
         * 挪到别处（比如抽成 abortCurrent() 辅助函数），这条会误报。
         * 所以额外接受一种等价写法：窗口内出现 abortCurrent/openHttpsAbort
         * 之类的主动中断调用。当前实现是直调，留这个口子给未来重构。
         */
        boolean hasAbortHelper = body.contains("abortCurrent(") || body.contains("abortConn(");
        check(body.contains(".disconnect()") || hasAbortHelper,
                "看门狗既没有 .disconnect() 也没有等价的中断辅助函数调用 —— "
                        + "判停滞之后必须真的中断连接，否则检测≠中断（1.5.2 D-1 的根因）");
    }

    /**
     * 去掉 Java 源码里的注释（`//` 与 `/* *\/`），保留字符串字面量。
     *
     * 为什么不用正则一把梭：字符串里可能含 `//`（例如 URL "https://…"），
     * 直接正则会把整行后半段当注释切掉，反而制造假绿/假红。
     * 这里按字符扫，跟踪是否在字符串内。
     */
    private static String stripJavaComments(String s) {
        StringBuilder out = new StringBuilder(s.length());
        boolean inStr = false;
        boolean inChar = false;
        boolean inLine = false;
        boolean inBlock = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            char n = (i + 1 < s.length()) ? s.charAt(i + 1) : '\0';
            if (inLine) {
                if (c == '\n') { inLine = false; out.append(c); }
                continue;
            }
            if (inBlock) {
                if (c == '*' && n == '/') { inBlock = false; i++; }
                else if (c == '\n') out.append(c);   // 保留换行，行号不错位
                continue;
            }
            if (inStr) {
                out.append(c);
                if (c == '\\') { if (i + 1 < s.length()) { out.append(s.charAt(i + 1)); i++; } }
                else if (c == '"') inStr = false;
                continue;
            }
            if (inChar) {
                out.append(c);
                if (c == '\\') { if (i + 1 < s.length()) { out.append(s.charAt(i + 1)); i++; } }
                else if (c == '\'') inChar = false;
                continue;
            }
            if (c == '/' && n == '/') { inLine = true; i++; continue; }
            if (c == '/' && n == '*') { inBlock = true; i++; continue; }
            if (c == '"') { inStr = true; out.append(c); continue; }
            if (c == '\'') { inChar = true; out.append(c); continue; }
            out.append(c);
        }
        return out.toString();
    }

    /* ------------------------------------------------ ③ 常量本身的自洽性 */

    /**
     * 常量之间的大小关系必须成立。
     *
     * 这几条不是凑数：它们锁的是「判据能不能工作」的前提。
     *   · WATCHDOG_TICK_MS 必须远小于 STALL_TIMEOUT_MS —— 否则看门狗在
     *     窗口到期后才醒，判定精度退化成一个 tick 级别，弱网下误差很大；
     *   · STALL_TIMEOUT_MS 必须大于单次 readTimeout（30s）—— 否则
     *     「29 秒吐 1 字节」的涓流每次 read 都在超时前到达，窗口还没攒够
     *     就被判停滞，正常的慢速下载会被误杀。
     */
    private static void testConstantsAreSane() {
        check(DownloadLogic.WATCHDOG_TICK_MS < DownloadLogic.STALL_TIMEOUT_MS / 4,
                "WATCHDOG_TICK_MS(" + DownloadLogic.WATCHDOG_TICK_MS
                        + ") 必须远小于 STALL_TIMEOUT_MS(" + DownloadLogic.STALL_TIMEOUT_MS
                        + ") 的四分之一 —— 否则判定精度退化成一个 tick");
        check(DownloadLogic.STALL_TIMEOUT_MS > 30000L,
                "STALL_TIMEOUT_MS 必须大于单次 setReadTimeout(30s)，"
                        + "否则慢速但正常的下载会被误杀");
        check(DownloadLogic.MIN_PROGRESS_BYTES > 0,
                "MIN_PROGRESS_BYTES 必须为正 —— 为 0 时「涓流」永远不会被判停滞");
        check(DownloadLogic.MAX_ATTEMPTS >= 2,
                "MAX_ATTEMPTS 至少要 2 —— 否则「重试」这件事本身不成立");
    }
}
