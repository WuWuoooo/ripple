package com.ripple.app;

/**
 * 下载链路的**纯逻辑**（1.5.4 为审查第 10 节「弱」档里最高风险的那一组补护栏）。
 *
 * ============================ 为什么要拆出这个类 ============================
 *
 * 1.5.2 审查判了 D-1 [high]：停滞看门狗只置标志位、从不中断连接 ——
 * 「下载卡住」的核心修复在两种典型形态下完全无效。而它之所以能一路活到
 * 发版，根本原因是**Java 层一个自动化测试都没有**：
 *
 *   · `tests/` 下 30 个文件全是 JavaScript，`find . -name '*Test*.java'` = 0；
 *   · 判断「看门狗到底会不会真的断开」只能靠人读 `UpdateChecker.java` 的
 *     800 多行注释和代码，而「只置标志位」这种写法读起来**非常像**已经修好了；
 *   · 开发者在 /tmp 写过 JVM 实验脚本，验过 42.6s 打断、46s 涓流判定，
 *     但**没入库** —— 下次改动没人能重跑，等于一次性证据。
 *
 * 1.5.4 的对策不是「给 UpdateChecker 补测试」（它 `extends` 里一堆
 * android.app.Activity / Context / Handler，纯 JVM 跑不起来，硬做只能靠
 * 一堆桩子，测到的是桩子不是产品），而是把这个链路里**唯一需要判对错的那部分**
 * 抽成一个零 Android 依赖的类：
 *
 *   ① 停滞判据 —— 「这个下载到底算不算卡住了」（原来散在 3 个常量 + 1 个 if 里）
 *   ② 失败分类 —— 「这次失败属于哪一类」（原来在 classifyReason 里靠类型分流）
 *
 * 拆出来之后，`UpdateChecker` 变成**薄壳**：读字节、调这个类、按结论动手。
 * 于是 JVM 测试能直接测到产品真正执行的那份判据 —— 不是复制一份逻辑，
 * 也不是给 Android 类打桩。
 *
 * ============================ 这一拆的纪律 ============================
 *
 * 1. **判据只有一份**。`UpdateChecker` 里不许再出现等价的 if/阈值常量，
 *    否则就是「单测测 A、线上跑 B」那种最坏情况（本仓库在
 *    glass-lens / SKIP_SEL / 版本号副本上都吃过这个亏）。
 * 2. **本类零 Android 依赖**。不许 import android.*，不许碰 L10n
 *    （那是靠 Context 初始化语言环境的）—— 分类结果用**枚举**表达，
 *    文案由调用方去翻。这样它在纯 JVM 上就能跑。
 * 3. **判据是事实，不是文案**。分类看异常**类型**，不看 message 里有没有
 *    「没有进展」这种字 —— 那条教训（1.5.0 H-1 / 1.5.2 U-1 / D-7）已经
 *    写过三遍了，这里必须是类型。
 */
final class DownloadLogic {

    private DownloadLogic() { /* 纯静态工具类，不许实例化 */ }

    /* ------------------------------------------------------------ 常量 */

    /**
     * 单次尝试的「毫无进展」上限：这么久内收到的字节不够 MIN_PROGRESS_BYTES，
     * 就判定卡死。
     *
     * 为什么是 45 秒：`setReadTimeout(30s)` 只能挡「两次 read 间隔超过 30 秒」，
     * 也就是纯粹的死连接。要挡住「29 秒吐 1 字节」的涓流，就必须有一个
     * **跨多次 read 的累计判据**，窗口得显著大于单次 readTimeout，
     * 否则每次 read 都在超时前到达，窗口永远攒不满。45 = 30 * 1.5，
     * 既留够余量又不至于让用户等太久。
     */
    static final long STALL_TIMEOUT_MS = 45000L;

    /**
     * 看门狗巡检间隔。
     *
     * 2000ms 的取舍：比 STALL_TIMEOUT_MS 小一个数量级，判定精度足够
     * （最坏晚 2 秒发现停滞，用户感知不到）；又不至于让每条下载都狂转
     * 一个 sleep 循环 —— 手机上多一个每一两秒醒一次的线程是实打实的耗电。
     */
    static final long WATCHDOG_TICK_MS = 2000L;

    /**
     * 速率判据的下限：STALL_TIMEOUT_MS 窗口内至少要收到这么多字节才算「在动」。
     *
     * 为什么要速率而不是「字节数有没有变化」：1.5.2 的判据是
     * `now != last`，而涓流**每次都在变**（哪怕只多 1 个字节），
     * 于是永远判不出停滞，1 byte/29s 能挂好几天。512 字节 / 45 秒 ≈ 11 B/s，
     * 远低于任何能用的网络速率，正常下载一秒就过线，只有涓流会卡在下面。
     */
    static final long MIN_PROGRESS_BYTES = 512L;

    /** 总尝试次数上限（含首次）。失败后按 2s / 5s 退避重来。 */
    static final int MAX_ATTEMPTS = 3;

    /* -------------------------------------------------------- 停滞判据 */

    /**
     * 一次「窗口结算」的结果。
     *
     * 用对象而不是布尔，是因为调用方需要知道**为什么**判定为停滞 ——
     * 日志里写明「窗口内只走了 3 字节」比一句 `stalled=true` 有用得多，
     * 而排障时正是靠这条日志区分「真挂死」和「网络太慢」。
     */
    static final class WindowVerdict {
        /** true = 判定停滞，应当中断这次下载 */
        final boolean stalled;
        /** 本窗口内实际收到的字节增量（= 速率证据） */
        final long deltaBytes;
        /** 本窗口已经持续了多久 */
        final long windowMs;

        WindowVerdict(boolean stalled, long deltaBytes, long windowMs) {
            this.stalled = stalled;
            this.deltaBytes = deltaBytes;
            this.windowMs = windowMs;
        }

        /** 判定停滞时给日志用的一句话（英文，日志不走 i18n） */
        String logLine() {
            return "stalled: windowMs=" + windowMs
                    + " delta=" + deltaBytes
                    + " (need " + MIN_PROGRESS_BYTES + "B per " + STALL_TIMEOUT_MS + "ms)";
        }
    }

    /**
     * 结算一个观察窗口：这段时间里的进度够不够「在动」？
     *
     * 调用方（看门狗的每一跳）用法：
     * <pre>
     *   if (verdict.stalled) { abort(); }
     *   else if (verdict.deltaBytes &gt;= MIN_PROGRESS_BYTES) { 重置窗口 }
     *   else { 继续观察 }
     * </pre>
     *
     * 注意这是**纯函数**：不读时钟、不改状态，所有输入都是参数。
     * 也正因如此，测试可以精确构造「29 秒 1 字节」「45 秒 500 字节」
     * 这些真实网络上很难复现的形态。
     *
     * @param windowBytes  本次窗口开始时已收字节数的基准
     * @param nowBytes     此刻已收字节数
     * @param windowMs     windowBytes 采样至今经过的毫秒数
     * @return 是否停滞 + 速率证据
     */
    static WindowVerdict settleWindow(long windowBytes, long nowBytes, long windowMs) {
        long delta = nowBytes - windowBytes;
        /*
         * 窗口还没攒够时间 → 一律不判停滞。
         *
         * 这一条必不可少：没有它，下载**刚开始**的那一瞬间
         * （windowMs=0、delta=0）就会立刻被判成停滞，
         * 每条下载都会在第一跳被自己掐死。
         */
        if (windowMs < STALL_TIMEOUT_MS) {
            return new WindowVerdict(false, delta, windowMs);
        }
        /*
         * 判据是「窗口内增量 < 下限」，**不是**「增量 == 0」。
         *
         * 这正是 1.5.2 情形 B（涓流）漏判的根因：旧判据要求字节数完全不变，
         * 而涓流每 29 秒吐 1 个字节，45 秒里 delta 可能是 1 或 2，
         * 「变化了」→ 永远判为在动。改成增量下限后，1~2 字节远低于 512，
         * 与「完全卡死」一样被抓住。
         */
        return new WindowVerdict(delta < MIN_PROGRESS_BYTES, delta, windowMs);
    }

    /* -------------------------------------------------------- 失败分类 */

    /**
     * 下载失败的类别。**枚举而不是字符串**，理由同类的头部第 3 条纪律：
     * 文案可以随便翻译、随便改字，类型不会。
     */
    enum FailKind {
        /** 网络错误（断连、超时、DNS、TLS 握手失败等系统类异常） */
        NETWORK,
        /** 下载停滞（看门狗命中，或读到一半判定无进展） */
        STALLED,
        /** 校验失败（大小不符、不是 APK） */
        VERIFY,
        /** 写入失败（目录建不了、写盘报错、存储满） */
        WRITE,
        /** 我们的程序 bug（NPE、IllegalState、JSON 解析异常等） */
        INTERNAL
    }

    /**
     * 按异常**类型**给失败归类。
     *
     * 为什么必须看类型而不看 message（这条教训在本项目显形三次：
     * 1.5.0 H-1、1.5.2 U-1、1.5.3 D-7）：
     *   ① 跨语言失效 —— 中文判据 `msg.contains("没有进展")` 在英文界面
     *      永远匹配不上，英文用户的失败全部落到默认分类；
     *   ② 改文案 = 悄悄改行为 —— 「停滞」改成「无进展」，分类就静默错位，
     *      而且**不报错**；
     *   ③ 测试层面会误报 —— `tests/i18n.test.js` 会把这类判据当成
     *      「英文界面显示中文」报红。
     *
     * 分类结果只有 5 个，决定的是「用户下一步该做什么」：
     *   NETWORK  → 换网络、等一会儿再试
     *   STALLED  → 链路太慢，重试会重头下
     *   VERIFY   → 下到的内容不对
     *   WRITE    → 手机存储问题
     *   INTERNAL → 我们的 bug，收集日志
     *
     * @param e 失败原因；null 视为未知错误，归 NETWORK（这条链路九成是网络，
     *          归错一类只是文案略偏，风险远小于甩一串异常类名给用户）
     * @return 类别，绝不为 null
     */
    static FailKind classify(Throwable e) {
        if (e == null) return FailKind.NETWORK;

        /*
         * 我们自己在抛出点定的类型优先 —— 它们携带的信息最准确
         * （例如「读到了字节但校验不过」只有校验那一步知道）。
         */
        if (e instanceof StalledDownload) return FailKind.STALLED;
        if (e instanceof VerifyFailed) return FailKind.VERIFY;
        if (e instanceof VanishedWriteError) return FailKind.WRITE;

        /* 文件系统类：看类型，不看 message */
        if (e instanceof java.io.FileNotFoundException) return FailKind.WRITE;
        /*
         * FileOutputStream 的写盘异常在 JDK 里就是普通 IOException，
         * 没法从类型上区分。这里退一步看**类名**（不是文案）：
         * 类名是代码结构的一部分，不会随语言变，也不会被人改字。
         */
        String cls = e.getClass().getSimpleName();
        if (cls != null && cls.contains("FileOutput")) return FailKind.WRITE;

        /* 其它 IOException / SocketTimeoutException：网络 */
        if (e instanceof java.io.IOException) return FailKind.NETWORK;

        /* 剩下的都是我们自己的 bug */
        return FailKind.INTERNAL;
    }

    /* -------------------------------------------------- 抛出点用的类型 */

    /*
     * 下面三个异常类原来嵌在 UpdateChecker 里。挪到这里是为了让
     * classify() 能在**没有 Android 类**的纯 JVM 里判它们 ——
     * 否则测试要 import UpdateChecker，连带拖进 android.app.Activity。
     *
     * 它们必须 extends IOException：调用方的 catch 链是按 IOException
     * 收口的（以及 1.5.3 的 describeFailure 靠这三个类型区分
     * 「message 是 L10n 出来的」与「message 是系统原话」）。
     */

    /** 下载停滞（看门狗命中） */
    static class StalledDownload extends java.io.IOException {
        StalledDownload(String uiMsg) { super(uiMsg); }
    }

    /** 校验失败（大小不符 / 不是 APK） */
    static class VerifyFailed extends java.io.IOException {
        VerifyFailed(String uiMsg) { super(uiMsg); }
    }

    /** 写入失败（目录建不了、写盘报错） */
    static class VanishedWriteError extends java.io.IOException {
        VanishedWriteError(String uiMsg) { super(uiMsg); }
    }
}
