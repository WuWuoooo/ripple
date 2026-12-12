//! 桌面端的独立歌词窗 —— 「状态栏歌词」在桌面端的对等物。
//!
//! # 为什么这块只在桌面端编译（1.6.1 逐条核实过，别照抄直觉）
//!
//! 先说清一件事，避免误判：**Tauri 从 2.11 起移动端是支持多窗口的**
//! （changelog #14484 "Support creating multiple windows on Android
//! (Activity Embedding) and iOS (scenes)"，2.12.7 已含），
//! `WebviewWindowBuilder::new` / `Manager::get_webview_window` /
//! `scale_factor()` 在移动端**都能编译、能跑**。
//! 所以「移动端没有多窗口」这句话是错的，不能拿它当理由。
//!
//! 真正把这个模块挡在桌面端的，是**两件具体的事**：
//!
//! ① 本模块用的窗口能力有一半落在 `#[cfg(desktop)]` 里。
//!    `transparent()` / `always_on_top()` / `decorations(false)` /
//!    `skip_taskbar()` / `set_ignore_cursor_events()` 这批方法在 tauri 2.12.7 的
//!    `src/webview/webview_window.rs:495-497`「Desktop APIs」整块 impl 中，
//!    移动端根本不存在。歌词窗的形态恰恰全靠这几个方法。
//!
//! ② 更根本的是产品边界：iOS **不允许**一个 App 画一层浮窗盖在别的 App 上面。
//!    桌面端的歌词窗之所以成立，是因为桌面有「置顶无边框窗口」这个概念；
//!    iOS 没有，Android 手机端是用 `SYSTEM_ALERT_WINDOW` 悬浮窗实现的，
//!    iOS 上那条路连权限模型都不存在（不是「没申请」，是「没有这个权限」）。
//!
//! 所以这是「本来就不该在 iOS 上出现」，不是「暂时没做」。
//! iOS 的歌词仍然显示在播放页内（前端本来就有那套），
//! 只是没有「切到别的 App 还能看歌词」这个形态。
//!
//! # 设计
//!
use crate::app::{log_line_at, AppState, LyricState};
use crate::i18n;

use std::path::PathBuf;

use tauri::{Emitter, Manager, State};

/* ================= 歌词窗（状态栏歌词的桌面端对等物） =================
 *
 * Android 那边是「盖在系统状态栏上的悬浮窗」（LyricOverlay.java），
 * 桌面端没有系统状态栏，于是用一个**独立的无边框置顶小窗口**承担同一职责：
 *
 *   | 行为 | Android | 桌面端 |
 *   |---|---|---|
 *   | 载体 | TYPE_APPLICATION_OVERLAY 浮层 | 独立的 Tauri WebviewWindow |
 *   | 置顶 | 系统级悬浮窗天然在最上 | always_on_top + skip_taskbar |
 *   | 锁定 | FLAG_NOT_TOUCHABLE（点击穿透） | set_ignore_cursor_events(true) |
 *   | 未锁定 | 可拖动，点一下回调网页弹面板 | data-tauri-drag-region 拖动 |
 *   | 内容 | TextView + LinearGradient 硬边 | lyric.html + background-clip:text |
 *   | 进度 | setProgress(0..1) | 同一个 0..1，语义一致 |
 *
 * 为什么承载歌词的是一个 **webview 窗口**而不是原生绘制：
 *   卡拉OK染色在网页里只需要一条 CSS 渐变（background-clip:text），
 *   而在原生侧要自己算字形边界、裁切、处理 DPI —— 那套东西 app/ 里
 *   已经有了（四个表面共用同一份 CSS 变量），复用它比重新实现可靠得多。
 *
 * 窗口是**懒创建**的：第一次 showLyricOverlay 才建。理由是启动即建会让
 * 每个用户都多一个窗口（哪怕从没开过状态栏歌词），而且在没有合成器的
 * 环境里还会多一条启动失败记录。
 */

/// 歌词窗口的 label。前端 lyric.html 用同一个名字发/收事件。
pub(crate) const LYRIC_WINDOW: &str = "lyric";
/// Rust → 歌词窗口的事件名。
pub(crate) const LYRIC_EVENT: &str = "lyric-state";

/// 把歌词状态序列化成发给歌词窗的 payload。
///
/// 审查 M-16：这个函数抽出来的理由是**两份 payload 各写一遍必然漂移**。
/// 以前 `push_lyric_state`（事件推送）与 `lyric_overlay_sync`（首帧拉取）
/// 各手写一遍 json!({...})，结果前者有 baseProgress / lineDur / rate / playing，
/// 后者没有 —— 于是歌词窗每次打开的第一句，外推所需字段是 undefined，
/// 卡拉OK 填充静止不动，要等下一次换句才恢复。
/// 那种「一下填满 / 不动」正是 1.3.3 在 Android 侧查了十一轮的症状。
///
/// 现在只有一个构造点：加字段只改这里，两条通路自动同步。
pub(crate) fn lyric_payload(st: &LyricState) -> serde_json::Value {
    serde_json::json!({
        "locked": st.locked,
        "text": st.text,
        "progress": st.progress,
        "color": st.color,
        "size": st.size,
        "alpha": st.alpha,
        "bold": st.bold,
        "shadow": st.shadow,
        "fill": st.fill,
        "fillHex": st.fill_hex,
        /* 以下四个字段只有推送路径有过 —— 正是 M-16 的缺口所在 */
        "baseProgress": st.base_progress,
        "lineDur": st.line_dur,
        "rate": st.rate,
        "playing": st.playing,
        /*
         * 1.3.9：窗口是不是降级的不透明形态。
         * 页面据此决定要不要自己铺一层深色底 —— 透明窗铺底等于白做，
         * 不透明窗不铺底则是白底白字（看不见）。
         */
        "opaque": st.opaque,
    })
}

/// 把当前状态推给歌词窗口。
///
/// 推的是**整份状态**而不是增量：状态字段总共十几个小值，
/// 每次全量推反而让 lyric.html 不必维护「哪些字段这次没变」的判断，
/// 少一类「某个字段忘了同步」的 bug。
pub(crate) fn push_lyric_state(app: &tauri::AppHandle, st: &LyricState) {
    let payload = lyric_payload(st);
    // 窗口还没建 / 已被关闭时 emit 会返回错误 —— 这不是异常情况，
    // 用户关掉歌词窗再打开就会走到这条路径，所以只忽略不报错。
    let _ = app.emit_to(LYRIC_WINDOW, LYRIC_EVENT, payload);
}

/// 读位置文件。返回 (x, y)，没有文件或解析失败时返回 None。
pub(crate) fn read_lyric_pos(dir: &std::path::Path) -> Option<(i32, i32)> {
    let p = dir.join("lyric-pos.json");
    let raw = std::fs::read_to_string(p).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let x = v.get("x")?.as_i64()?;
    let y = v.get("y")?.as_i64()?;
    Some((x as i32, y as i32))
}

/// 写位置文件。失败只记日志：位置存不下来不是致命问题，
/// 下次就回到默认位置而已，不该因此让整个命令失败。
pub(crate) fn save_lyric_pos(dir: &std::path::Path, x: i32, y: i32) {
    let p = dir.join("lyric-pos.json");
    let body = format!("{{\"x\":{},\"y\":{}}}\n", x, y);
    if let Err(e) = std::fs::write(&p, body) {
        eprintln!("[lyric] 位置保存失败（{}）：{e}", p.display());
    }
}

/// 判断这次 `lyric_overlay_show` 是不是真的要「恢复默认位置」（审查 H-3）。
///
/// 三个条件必须**同时**成立：
///   1. 前端传来的 x 是负数；
///   2. 前端传来的 y 是负数；
///   3. state 里当前没有有效位置（x、y 也都是负数）。
///
/// 为什么第 1、2 条要用「且」而不是「或」：以前是或 —— 任何一个负值就算
/// 重置。而 x/y 是成对传的，只有一个负数意味着调用方传错了参数；
/// 那种情况应该老老实实保留原位置，而不是把窗口甩回默认点。
///
/// 为什么第 3 条不能省：桌面端前端**永远**传 -1（S().sbX/sbY 恒为 -1，
/// 因为没有 __rippleLyricMoved 回流），于是前两条恒真。少了第 3 条，
/// 每一次推送都会重置位置 —— 这正是「一拖就弹回去」的根因。
///
/// 加上第 3 条之后的语义：
///   · 已知位置无效（首次创建 / 刚从旧版本升上来）→ 重置到默认位置，
///     **并且**顺便把默认位置写进 state（调用方在 want_reset 分支里做），
///     于是下一次推送时第 3 条就不成立了，不会再重置；
///   · 已知位置有效 → 忽略前端的负值占位，继续用 state 里的位置。
///
/// ===== 这条判据的功能代价（必须如实写明，不要假装没有）=====
///
/// 桌面端的「恢复默认位置」按钮**会失效**。原因：按钮的实现是
/// `S().sbX = -1; S().sbY = -1; Store.save(); applySbOverlay()`
/// （app/js/app.js 的 #sbAct reset 分支），它传下来的 -1 与
/// 「前端没有位置」的占位 -1 **完全同形** —— bridge.js 的 10 参数
/// 载荷里没有第二个通道能表达「这是重置而不是占位」。
/// 于是本判据无法区分两者：只要 Rust 侧有有效位置，就一律按占位处理
/// （不重置）。用户点按钮的观感是「点了没用」。
///
/// 为什么这个代价可以接受：
///   · 修之前是**反过来的更严重故障** —— 每次改设置都把窗口弹回默认，
///     用户连位置都保不住，功能等于不可用（这是 H-3 要修的东西）；
///   · 修之后正常的「拖动 → 记住位置」完全成立，这才是主路径；
///   · 要彻底修好按钮，得给桥加一个显式的 reset 参数（改 bridge.js 的
///     签名 + app.js 的调用点）。那两处不在本任务的写入范围内
///     （本任务只许可改 main.rs / netease.rs / capabilities / Cargo /
///     lyric.html），而且改签名会波及 Android 三端一致的形状约定，
///     应该单独评估。已作为遗留项写进回报，由 Lead 决定是否开单。
///
/// 一旦桥有了显式 reset 信号，只需把这里换成
/// `x_neg_and_explicit_reset && ...`，本函数是唯一的改动点。
///
/// 另外：真正「首次启动 / 存档损坏」的情形仍然会重置，因为那种情况下
/// state 里确实没有位置（guard 读不到 lyric-pos.json）—— 那一侧的行为
/// 与修之前完全一致，没有退化。
pub(crate) fn want_reset_pos(x: &str, y: &str, cur_x: i32, cur_y: i32) -> bool {
    let x_neg = x.trim().parse::<i32>().map(|v| v < 0).unwrap_or(false);
    let y_neg = y.trim().parse::<i32>().map(|v| v < 0).unwrap_or(false);
    x_neg && y_neg && cur_x < 0 && cur_y < 0
}

/// 惰性创建歌词窗口；已存在则直接返回。
///
/// 三个平台都能走到，但 Linux 上没有合成器时透明窗口可能创建失败 ——
/// 那种情况下把 window_ok 置 false 并返回 Err，调用方据此让前端走降级路径
/// （前端所有 RippleNative 调用点都有 typeof 判空，返回失败不会崩）。
/// Linux 上「当前会话有合成器吗」。
///
/// 为什么需要：透明窗口的 alpha 混合完全依赖合成器（X11 的 `_NET_WM_CM_S0`）。
/// 没有合成器时，`transparent(true)` 的窗口只能退化成一块不透明黑底 ——
/// 用户看到的是一块黑板盖在屏幕上，比「难看」严重得多，是**完全不可用**。
///
/// 这在真实世界里会发生：只跑窗口管理器不跑 compositor 的老桌面、
/// 精简版发行版、远程 X、容器里的 Xvfb。本轮实机测试就在 Xvfb 上踩到了。
///
/// ===== 为什么不用 gtk::Screen::is_composited()（走过的弯路）=====
///
/// 第一版用的是 GDK 的结论，看着最省事（GTK 已经替我们核对过实现细节）。
/// 但它在真机上**崩溃**：
///
///   thread 'tokio-rt-worker' panicked at gtk-0.18.2/src/rt.rs:122:
///   Attempted to initialize GTK from two different threads.
///
/// 原因是这个函数由 tauri 的 worker 线程调用，而 GTK 初始化必须发生在
/// 主线程 —— `gtk::init()` 虽然是幂等的，但「在错误线程上调用」它会直接 panic
/// （GTK 的硬性约束，不是能绕过去的实现细节）。要把这个调用挪回主线程
/// 就得再加一层线程调度，为了一个探测值不值得。
///
/// 所以改成直接读 X11 根窗口的 `_NET_WM_CM_S0` 属性 —— 这**正是**合成器
/// 自己声明的「我接管了 0 号屏幕的合成」标记，是 EWMH 标准，
/// 所有主流合成器（picom/mutter/kwin/xfwm4/compiz）都会设置它。
/// 纯属性读取，不初始化任何工具包，因此**线程无关**，在 worker 线程里也安全。
///
/// 退出码语义陷阱（本轮实测踩到的）：
///
/// ⚠️ `xprop -root <prop>` 在属性**不存在**时**仍然以 0 退出**！
/// 手工验证：查一个不存在的属性，输出 `_NET_WM_CM_S0:  not found.`，退出码 0。
/// 所以第一版写的 `status.success()` 恒为 true —— 探测永远认为「有合成器」，
/// 降级逻辑一次都不会触发（本机没有合成器，歌词窗仍是黑板，就是这个原因）。
///
/// 正确判据只能看**输出内容**：属性存在时输出形如
/// `_NET_WM_CM_S0(CARDINAL) = 1`；不存在时输出 `<名字>:  not found.`。
/// 所以这里捕获 stdout，判它不含 "not found" 且非空。
#[cfg(target_os = "linux")]
pub(crate) fn linux_has_compositor() -> bool {
    /*
     * 用 `xprop -root _NET_WM_CM_S0` 探测。
     *
     * 为什么调外部命令而不是直接链 x11 库：
     *   · x11-dl 是**动态加载**库，异常路径（库缺失、DISPLAY 无效）会 panic；
     *   · 真正的属性读取要自己写 XGetWindowProperty + 原子查找，几十行 unsafe，
     *     只为一个布尔值不划算 —— 而且这部分逻辑没法被现有测试覆盖。
     * xprop 是 x11-utils 的标配，桌面 Linux 几乎必有；缺了就当「没有合成器」，
     * 然后走不透明窗 —— 这个降级方向是安全的（最坏结果只是少了透明观感）。
     *
     * 用 output() 而不是 status()：必须拿到 stdout 才能分辨
     * 「属性存在」与「not found」（原因见上面的注释）。
     */
    let out = std::process::Command::new("xprop")
        .args(["-root", "_NET_WM_CM_S0"])
        .stderr(std::process::Stdio::null())
        .output();
    match out {
        Ok(o) => {
            /* 非 UTF-8 时 lossy 转换即可：我们只关心里面有没有 ASCII 的 "not found" */
            let text = String::from_utf8_lossy(&o.stdout).to_ascii_lowercase();
            let trimmed = text.trim();
            /* 空输出 = 命令没给结果（异常），按「没有合成器」处理，走安全降级 */
            !trimmed.is_empty() && !trimmed.contains("not found")
        }
        /* xprop 不存在 / 跑不起来 → 当作没有合成器，降级为不透明窗 */
        Err(_) => false,
    }
}

pub(crate) fn ensure_lyric_window(app: &tauri::AppHandle, st: &LyricState) -> Result<bool, String> {
    if app.get_webview_window(LYRIC_WINDOW).is_some() {
        /* 窗口已存在：沿用它在 state 里记录的形态，不要凭猜测重算 */
        return Ok(st.opaque);
    }

    /*
     * 1.3.9 修复（Windows 11 精简版上「歌词小窗点不开」的真凶）：
     *
     * 先按原本的样子建「透明 + 无边框 + 置顶」的窗口。这条路在 Windows 上
     * 走的是 DwmEnableBlurBehindWindow + WebView2 合成控制器的组合，是
     * 已知最容易失败的一条 —— 精简版系统常常裁掉 DWM 组件、关掉透明效果，
     * 于是 build() 直接返回 Err。1.3.8 及以前这个 Err 被 .is_ok() 吞掉，
     * 用户看到的只有「点了开关没反应」。
     *
     * 现在分两步走：**透明窗失败就退一步，用不透明窗再建一次**。
     * 只有两步都失败才算真失败，那时才写日志 + 弹 toast。
     *
     * ===== 1.4.1：Windows 上把顺序反过来（用户实测「能开了，但很糊」）=====
     *
     * 起因：1.3.9 之后用户在 Win11 精简版上终于能打开歌词窗了，但**字发虚**，
     * 而手机端没有这个问题。根因不在 CSS，在窗口合成方式：
     *
     *   · 透明窗口（WS_EX_LAYERED / DWM 合成）下，DirectWrite **关闭 ClearType**，
     *     退回灰度抗锯齿 —— ClearType 需要知道最终背景色才能做次像素渲染，
     *     而透明窗口没有确定的背景，只能放弃。表现为整行字发灰、发毛。
     *     这是 WebView2/WPF 透明窗口的已知行为，不是本项目独有的 bug。
     *   · 我们那份文字描边更是雪上加霜：桌面端固定 6px 模糊阴影，
     *     而 Android 侧是按字号算的 max(2, sizeSp*0.28)（15sp ≈ 4.2px）。
     *     同样一行字，桌面端的阴影比手机粗约 40%，再叠上灰度抗锯齿 => 糊。
     *
     * 所以 Windows 上改成**优先不透明**：窗口有实底，ClearType 恢复，
     * 字立刻变清晰；代价是失去「文字浮在桌面上」的观感，换来可读性。
     * 这个取舍跟 1.3.9 那句「为了观感让功能不可用是本末倒置」是同一条原则 ——
     * 只是这次不可用的不是功能，是**看清字**这个最基本的要求。
     *
     * Linux 保持原顺序（透明优先）：X11 合成没有这个 ClearType 问题，
     * 用户实测 Linux 端一直正常。
     *
     * ===== 1.4.1：Linux 上「没有合成器」也要先降级（本轮实机测试抓到的）=====
     *
     * 本机在 Xvfb（没有 compositor）上跑桌面端时，歌词窗是一块**黑色方块**。
     * 这不是产品 bug，是环境差异，但值得处理：透明窗口的 alpha 混合
     * **完全依赖合成器**（X11 的 _NET_WM_CM_S0）。没有合成器时，
     * 窗口只能退化成不透明黑底 —— 用户看到的就是那块黑。
     *
     * 现实里确实存在这种环境：精简版发行版、只跑窗口管理器不跑合成器的
     * 老式桌面、远程 X、容器里的 Xvfb。对这些用户，透明窗不但不好看，
     * 而是**完全不可用**（一块黑板盖在屏幕上）。
     *
     * 所以 Linux 上加一次探测：拿不到合成器就直接走不透明窗。
     * 判据见 linux_has_compositor()（X11 的 _NET_WM_CM_S0）。
     */
    #[cfg(target_os = "windows")]
    let prefer_opaque = true;
    #[cfg(target_os = "linux")]
    let prefer_opaque = !linux_has_compositor();
    /*
     * 1.4.2 审查 L-3：这里原来只声明了 windows / linux 两份，
     * macOS 或任何第三个平台上 `prefer_opaque` 是**未定义变量** ——
     * 编译直接报 `cannot find value prefer_opaque in this scope`。
     * 当前 CI 不构建 macOS 所以发版不受影响，但 README 写了
     * 「matrix 补一行 macos-latest 即可」的恢复路径，一旦照做就会红。
     *
     * macOS 没有 Windows 那条 DWM 合成关闭 ClearType 的问题
     * （它是系统级合成，不存在「没有合成器」的降级形态），
     * 所以默认 false —— 与「有合成器的 Linux」同一档。
     */
    #[cfg(target_os = "macos")]
    let prefer_opaque = false;
    /* 兜住将来任何新平台：宁可先走透明（有合成器时的常态），也不要编译不过 */
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let prefer_opaque = false;

    /*
     * 把探测结果写进日志。
     *
     * 为什么必须留这一行：这个探测的**输入来自外部环境**（有没有合成器），
     * 而我们无法在 CI 或本机稳定复现用户的桌面形态。没有日志的话，
     * 「用户说歌词窗是黑块」时我们只能猜；有这一行就能立刻看出
     * 走的是透明还是实底、以及探测判成了什么。
     *
     * 本轮就吃过这个亏：第一版判据写错（用了 status.success()，而 xprop
     * 在属性不存在时也以 0 退出），探测恒为 true、降级从不触发，
     * 但日志里没有任何痕迹，只能靠反复改代码去试。
     */
    log_line_at(
        app,
        &format!(
            "[LYRIC] 窗口形态决策：prefer_opaque={prefer_opaque}（平台 {}）",
            std::env::consts::OS
        ),
    );

    let (first_transparent, second_transparent) = if prefer_opaque {
        (false, true)
    } else {
        (true, false)
    };

    match build_lyric_window(app, st, first_transparent) {
        Ok(()) => Ok(!first_transparent),
        Err(first_err) => {
            let first_kind = if first_transparent {
                "透明"
            } else {
                "不透明"
            };
            let second_kind = if second_transparent {
                "透明"
            } else {
                "不透明"
            };
            log_line_at(
                app,
                &format!(
                    "[LYRIC] {first_kind}歌词窗创建失败，改用{second_kind}窗重试：{first_err}（平台 {}）",
                    std::env::consts::OS
                ),
            );
            match build_lyric_window(app, st, second_transparent) {
                Ok(()) => {
                    if second_transparent {
                        log_line_at(
                            app,
                            "[LYRIC] 已降级为透明窗（观感更好，但 Windows 上文字可能发虚）",
                        );
                    } else {
                        log_line_at(
                            app,
                            "[LYRIC] 已降级为不透明窗（功能可用，仅少了桌面透明观感）",
                        );
                    }
                    /*
                     * 返回「是不是降级形态」而不是在这里改 state：
                     * 本函数拿不到 State（它只收 AppHandle），
                     * 硬塞一个全局锁反而多一处要维护的状态。
                     * 由调用方（lyric_overlay_show）把它写进 LyricState，
                     * 再随 payload 传给页面。
                     */
                    Ok(!second_transparent)
                }
                Err(second_err) => Err(i18n::tf(
                    "透明窗与不透明窗都创建失败：{a} / {b}",
                    "Both the transparent and opaque lyric windows failed: {a} / {b}",
                    &[("a", first_err), ("b", second_err)],
                )),
            }
        }
    }
}

/// 建一次歌词窗。`transparent` 为 false 时走降级形态。
///
/// 拆成独立函数而不是在一个大函数里写两遍，是因为两次尝试**除了透明
/// 与背景色之外必须完全一致**（尺寸、置顶、不抢焦点、位置恢复逻辑）。
/// 复制粘贴两份的话，以后改一处忘另一处就会变成「透明版有某个修复、
/// 降级版没有」这种极难发现的偏差。
pub(crate) fn build_lyric_window(
    app: &tauri::AppHandle,
    st: &LyricState,
    transparent: bool,
) -> Result<(), String> {
    let data_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let pos = read_lyric_pos(&data_dir);

    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        LYRIC_WINDOW,
        tauri::WebviewUrl::App("lyric.html".into()),
    )
    /* 窗口标题是任务栏/窗口列表里能被看到的一处；歌词窗没有装饰（decorations(false)），
    所以这行主要对「窗口列表」「无障碍接口」可见。仍跟语言走。 */
    .title(i18n::t("Ripple 歌词", "Ripple lyrics"))
    .inner_size(360.0, 64.0)
    .min_inner_size(120.0, 32.0)
    .decorations(false)
    /*
     * 透明底：让文字直接浮在桌面上。降级形态（transparent=false）时
     * 不透明，并且给一个深色背景 —— 否则是一个纯白/纯黑的裸窗。
     * 用 #0b0b12 跟主题暗底接近，白字依然清晰。
     */
    .transparent(transparent)
    .always_on_top(true)
    .skip_taskbar(true)
    /* 不抢焦点：用户正在别的程序里打字时，弹一句歌词不该把光标抢走 */
    .focused(false)
    .resizable(false)
    .shadow(false)
    .visible_on_all_workspaces(true)
    .accept_first_mouse(true);

    /*
     * 降级窗铺一层深色底，避免 WebView 默认白底刺眼。
     * (u8,u8,u8) → Color 是 tauri-utils 提供的 From 实现，不引入额外依赖。
     */
    if !transparent {
        builder = builder.background_color((11u8, 11u8, 18u8).into());
    }

    /*
     * M-15：这里**不再**给 builder.position()。
     *
     * 原因是窗口对象还不存在，而「默认位置」必须知道窗口尺寸与所在显示器
     * 才能算（default_lyric_pos_logical 要 &WebviewWindow）。以前的做法是
     * 「有位置文件就用 builder.position，没有就交给系统默认」——
     * 这正好造成了「首次创建」与「点恢复默认位置」落在两个不同地方。
     *
     * 改成建完窗口立刻落位：有存档位置就用存档，没有就用与
     * 「恢复默认位置」完全相同的那个函数算。两条路径从此不可能再分叉。
     */
    match builder.build() {
        Ok(win) => {
            /* 按当前锁定状态决定是否穿透。锁定 = 鼠标事件直接穿过去，
            盖在别的程序上也不影响用户点它下面的东西。 */
            let _ = win.set_ignore_cursor_events(st.locked);

            let scale = win.scale_factor().unwrap_or(1.0);
            let scale = if scale > 0.0 { scale } else { 1.0 };
            match pos {
                /* 存档位置是逻辑坐标，set_position 要物理坐标 */
                Some((lx, ly)) => {
                    let px = (lx as f64 * scale).round() as i32;
                    let py = (ly as f64 * scale).round() as i32;
                    let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                }
                None => {
                    // 与「恢复默认位置」走同一个函数、同一套坐标口径。
                    // 首次落位顺便把位置存下来，下次启动就稳定了。
                    if let Ok((lx, ly)) = default_lyric_pos_logical(&win) {
                        let px = (lx as f64 * scale).round() as i32;
                        let py = (ly as f64 * scale).round() as i32;
                        let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                        save_lyric_pos(&data_dir, lx, ly);
                    }
                }
            }
            Ok(())
        }
        Err(e) => Err(i18n::tf(
            "歌词窗口创建失败：{e}",
            "Failed to create lyric window: {e}",
            &[("e", e.to_string())],
        )),
    }
}

/// 与 Android `HttpBridge.showLyricOverlay` 同签名（10 个参数）。
///
/// 参数全部按字符串收：前端那边是 `String(!!x)` / `String(n)` 这样传的，
/// 与 Android 完全一致。这样三端桥的形状相同，前端不需要为桌面端写分支。
///
/// 解析容错与 Android 一致：解析失败就沿用旧值，而不是报错让调用方失败 ——
/// 一次脏数据不该让整条歌词链路停摆。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_show(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    locked: String,
    color: String,
    size: String,
    alpha: String,
    x: String,
    y: String,
    bold: String,
    shadow: String,
    fill: String,
    fill_hex: String,
) -> bool {
    let mut guard = match state.lyric.lock() {
        Ok(g) => g,
        Err(_) => return false,
    };
    guard.locked = locked == "true";
    if !color.is_empty() {
        guard.color = color;
    }
    if let Ok(v) = size.trim().parse::<f32>() {
        guard.size = v.clamp(8.0, 32.0);
    }
    if let Ok(v) = alpha.trim().parse::<f32>() {
        guard.alpha = v.clamp(0.15, 1.0);
    }
    /*
     * D-04（审查报告，1.3.4）：负值 = 「恢复默认位置」。
     *
     * 以前这里把 -1 当成合法坐标原样写进 state 和磁盘：
     *   · 窗口已存在时，这个函数**从不 set_position**，
     *     所以用户点完「恢复默认位置」窗口原地不动；
     *   · -1 又被持久化了，重启后读回来还是 -1，等于一直没恢复。
     *   UI 反馈「已恢复默认位置」，实际什么都没发生。
     *
     * 现在的口径：
     *   · 收到 < 0 → 视为「恢复默认」：删掉位置文件、把 state 也清成 -1、
     *     并对**已存在的窗口**真的 set_position 到默认位置；
     *   · 收到 >= 0 → 正常保存（逻辑坐标，见 lyric_save_pos 的 D-03 说明）。
     *
     * ===== H-3（审查报告，1.3.8）：为何还要「且当前已知位置也无效」=====
     *
     * 只判「收到的是不是负数」在桌面端是**恒真**的，因为前端永远传 -1：
     *   · app.js 的 applySbOverlay 传 String(s.sbX == null ? -1 : s.sbX)；
     *   · 而 S().sbX / S().sbY 在桌面端**永远是 -1** —— 它们只由
     *     window.__rippleLyricMoved 写入，那是 Android 原生浮层拖动后
     *     回推的钩子，桌面端没有任何地方调用它。桌面端的位置只存在
     *     Rust 侧的 lyric-pos.json 与 LyricState.x/y，从不回流到前端 settings。
     *
     * 后果：applySbOverlay 有 11 处调用点（改颜色、改字号、切播放态、
     * 改锁定……），每次都会走到这里、每次都被判成「恢复默认」——
     * 用户拖完歌词窗、下一次点任何设置它就被弹回默认位置，
     * 表现就是「一拖就弹回去 / 位置保存不了」。
     *
     * 修法（报告推荐方案）：把「前端要求重置」与「真有位置要重置」两个
     * 条件取交集 —— 只有当前确实有位置时，重置才有意义。判据抽成
     * want_reset_pos()，让「什么算重置」只有一个定义点。
     *
     * ===== 光有交集还不够：判定前必须先把存档读回 state =====
     *
     * want_reset_pos 的第三个条件（cur_x/cur_y < 0）只有在 guard 里真的
     * 存着有效位置时才有意义。而 guard 的有效值只有两个来源，都覆盖不到
     * 「进程刚启动后的第一次 show」：
     *   · lyric_save_pos（拖动落盘）→ 要用户先拖一次才会写；
     *   · build_lyric_window 建窗落位 → 它只 save_lyric_pos 写**文件**，
     *     拿的是 &LyricState（只读），算出来的位置**回不到 guard**。
     * 于是进程启动后 guard.x/y 一直是 LyricState::default() 的 -1，
     * want_reset_pos 的第三个条件恒真 —— 判据退化成和修之前一模一样，
     * 而且更糟：建窗时明明已按 lyric-pos.json 把窗口摆到了存档位置，
     * 紧接着这里又判「要重置」把它甩回默认位置、还删掉了位置文件。
     * 用户看到的就是「位置保存不了，每次重开都回默认」。
     *
     * 所以先把存档读进 state，让「已知位置」这个状态在进程启动后
     * 第一次判定时就正确。读不到（真·首次运行）才保持 -1，那时重置
     * 才是符合预期的行为。
     */
    if guard.x < 0 && guard.y < 0 {
        let dir = app
            .path()
            .app_config_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        if let Some((sx, sy)) = read_lyric_pos(&dir) {
            guard.x = sx;
            guard.y = sy;
        }
    }

    let want_reset = want_reset_pos(&x, &y, guard.x, guard.y);
    if want_reset {
        guard.x = -1;
        guard.y = -1;
        let dir = app
            .path()
            .app_config_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let _ = std::fs::remove_file(dir.join("lyric-pos.json"));
    } else {
        /*
         * H-3：负值不再是合法坐标 —— 它是「前端没给位置」的占位。
         *
         * 以前这里无条件写入，于是 guard 被 -1 污染：下一次调用又满足
         * 「state 里没有有效位置」这个条件，窗口位置在两次调用之间反复横跳。
         * 只接受 >= 0 的值，让「已知位置」这个状态是**单调**的
         * （一旦有真位置，就不会被占位值覆盖回去）。
         */
        if let Ok(v) = x.trim().parse::<i32>() {
            if v >= 0 {
                guard.x = v;
            }
        }
        if let Ok(v) = y.trim().parse::<i32>() {
            if v >= 0 {
                guard.y = v;
            }
        }
    }
    guard.bold = bold == "true";
    guard.shadow = shadow == "true";
    guard.fill = fill == "true";
    if !fill_hex.is_empty() {
        guard.fill_hex = fill_hex;
    }

    // 首次创建窗口。失败就如实返回 false，前端会走降级。
    if !guard.window_ok || app.get_webview_window(LYRIC_WINDOW).is_none() {
        /*
         * 1.3.9 修复（Windows 11 上「点了开关没反应」的排障死路）：
         *
         * 这里以前是 `ensure_lyric_window(...).is_ok()` —— 只留一个 bool，
         * 把 `Err("歌词窗口创建失败：{e}")` 里那份**系统真实错误码整个丢掉**。
         * 后果：日志里没有一行、界面上一句提示都没有、release 版又没有
         * 可见控制台，于是「窗口为什么建不出来」在用户机器上永远查不到。
         *
         * 改成 match 后：成功照旧，失败时先写日志（用户能通过
         * 「我的 → 软件日志」把它发出来），再由前端弹 toast。
         * 这样同一个 bug 下次出现时，第一手信息就是错误原文。
         */
        match ensure_lyric_window(&app, &guard) {
            Ok(opaque) => {
                guard.window_ok = true;
                /*
                 * 记住这次是用哪种形态建出来的。降级窗（opaque=true）需要
                 * 页面自己铺深色底，否则白字在白底 WebView 上看不见。
                 * 存进 state 是为了重连（切歌、改样式）时不必重新判断。
                 */
                guard.opaque = opaque;
            }
            Err(e) => {
                guard.window_ok = false;
                log_line_at(
                    &app,
                    &format!(
                        "[LYRIC] 歌词窗口创建失败：{e}（平台 {} / 透明窗+置顶+无边框组合）",
                        std::env::consts::OS
                    ),
                );
                /*
                 * 同时推给前端：用户点开关是为了「看到歌词」，
                 * 静默失败会让他以为是自己点错了或 App 卡住了。
                 * 事件名与 bridge.js 里监听的一致。
                 */
                let _ = app.emit("lyric-window-error", e);
                return false;
            }
        }
        // 新建的窗口还没加载完页面，此时 emit 会被丢掉 ——
        // lyric.html 自己会在加载完成后主动 invoke 一次 lyric_overlay_sync
        // 把首帧状态取回去，所以这里不需要额外等待。
    }
    // 锁定状态变化要同步到窗口的点击穿透设置
    if let Some(win) = app.get_webview_window(LYRIC_WINDOW) {
        let _ = win.set_ignore_cursor_events(guard.locked);
        /*
         * D-04：位置变化（尤其「恢复默认」）必须作用到**已存在的窗口**。
         * 以前这段完全缺失 —— set_position 只在创建时读一次，
         * 于是「恢复默认位置」对已经开着的歌词窗永远无效。
         */
        if want_reset {
            /*
             * M-15：default_lyric_pos_logical 返回**逻辑**像素，
             * set_position 要**物理**像素 —— 这里乘 scale。
             * 同时把恢复后的位置回写 state 与 lyric-pos.json，
             * 否则下一次拖动保存会把「恢复默认」的结果覆盖掉，
             * 而且重启后读不到位置又回到创建路径。
             */
            if let Ok((lx, ly)) = default_lyric_pos_logical(&win) {
                let scale = win.scale_factor().unwrap_or(1.0);
                let scale = if scale > 0.0 { scale } else { 1.0 };
                let px = (lx as f64 * scale).round() as i32;
                let py = (ly as f64 * scale).round() as i32;
                let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
                guard.x = lx;
                guard.y = ly;
                let dir = app
                    .path()
                    .app_config_dir()
                    .unwrap_or_else(|_| PathBuf::from("."));
                save_lyric_pos(&dir, lx, ly);
            }
        } else if guard.x >= 0 && guard.y >= 0 {
            let scale = win.scale_factor().unwrap_or(1.0);
            let px = (guard.x as f64 * scale).round() as i32;
            let py = (guard.y as f64 * scale).round() as i32;
            let _ = win.set_position(tauri::PhysicalPosition::new(px, py));
        }
    }
    push_lyric_state(&app, &guard);
    true
}

/// 默认歌词窗位置（**逻辑像素**）：水平居中、竖直靠上。
///
/// 审查 M-15：这里以前有两个毛病，都是「两套口径并存」造成的：
///
/// ① **创建**时用了 `builder.position(x, y)`（Tauri 的 position 收逻辑坐标），
///    但只在位置文件里读到值时才用它；首次创建**根本不调用它** ——
///    窗口落在系统默认位置（通常屏幕左上角附近）。
/// ② **恢复默认**时用 `set_position(PhysicalPosition)`（物理坐标），
///    位置由本函数按 monitor.size()/outer_size() 算 —— 那两个都是物理像素。
///
/// 于是「首次打开」和「点恢复默认位置」落在两个完全不同的地方，
/// 用户会以为恢复默认功能坏了。而且恢复后的位置**没有回写** lyric-pos.json，
/// 下次拖一下就被覆盖。
///
/// 现在统一成：本函数只返回**逻辑像素**，创建与恢复都走它，
/// 由调用方按各自的 API 需要乘/不乘 scale（builder.position 收逻辑，
/// set_position 收物理）。恢复后同时回写位置文件。
pub(crate) fn default_lyric_pos_logical(win: &tauri::WebviewWindow) -> Result<(i32, i32), ()> {
    let monitor = win.current_monitor().ok().flatten().ok_or(())?;
    /* monitor.size() 与 outer_size() 都是物理像素，除 scale 换回逻辑坐标 */
    let scale = win.scale_factor().unwrap_or(1.0);
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let size = monitor.size();
    let win_size = win.outer_size().map_err(|_| ())?;
    let x = (((size.width as f64) - (win_size.width as f64)) / 2.0 / scale).round() as i32;
    let y = ((size.height as f64) / 8.0 / scale).round() as i32;
    Ok((x.max(0), y.max(0)))
}

/// 更新歌词文字。与 Android `updateLyricOverlay` 同语义。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_text(app: tauri::AppHandle, state: State<'_, AppState>, text: String) {
    let mut guard = match state.lyric.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let v = text.trim().to_string();
    if guard.text == v {
        return; // 同一句不重复推送（与 Android setText 的去重同义）
    }
    guard.text = v;
    /*
     * 换句时进度归零。
     *
     * 与 Android LyricOverlay.setText 里那段是同一个理由：
     * 前端先推新文字、再推新进度，两次跨桥之间必然隔一帧。
     * 不清的话新歌词会顶着上一句的 0.99 先渲染一次 —— 一次很明显的闪烁，
     * 而且正好出现在最该顺滑的换句时刻。
     */
    guard.progress = 0.0;
    push_lyric_state(&app, &guard);
}

/// 更新「当前这一句」的进度 0..1。
///
/// ⚠️ 语义是**句内**进度，不是整首进度 —— 与 1.3.3 改过的前端一致。
/// 桌面端这里不做任何「除以时长」的换算，直接当 --p 用。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_progress(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    progress: String,
) {
    let mut guard = match state.lyric.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let v = match progress.trim().parse::<f32>() {
        Ok(v) if v.is_finite() => v.clamp(0.0, 1.0),
        _ => return,
    };
    if (v - guard.progress).abs() < 0.004 {
        return; // 0.4% 以内不推（与 Android setProgress 的阈值一致）
    }
    guard.progress = v;
    push_lyric_state(&app, &guard);
}

/// 设置填充的「基准点」，由歌词窗口自己按时间外推（D-02，1.3.4）。
///
/// 与 Android `LyricOverlay.setTiming` 完全同语义，参数含义也一样：
/// @param progress 当前这一句的进度 0..1（推送那一刻的真值）
/// @param lineDur  本句总时长（秒）；<= 0 表示未知，不启用外推
/// @param rate     播放倍速（1.0 = 正常）
/// @param playing  是否正在播放；false 时冻结不推进
///
/// 为什么要这套机制（与 Android 同一个理由）：
///   歌词窗的使用场景就是「切到别的程序时看」—— 那时主窗口 rAF 暂停、
///   1 秒 ticker 被 clearInterval、timeupdate 被节流，逐帧推送断流。
///   只推「基准点」让接收方自己外推，就不依赖发送方的定时器还活着。
///
/// 为什么外推在 lyric.html 里做、不在这里开定时器：
///   那个窗口自己可见，rAF 照常运行；而在 Rust 侧要多开一个线程、
///   多一处启停逻辑，还要处理跨进程时钟对齐 —— 不值得。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_timing(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    progress: String,
    line_dur: String,
    rate: String,
    playing: String,
) {
    let mut guard = match state.lyric.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    let p = progress.trim().parse::<f32>().unwrap_or(0.0);
    let p = if p.is_finite() {
        p.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let d = line_dur.trim().parse::<f32>().unwrap_or(0.0);
    let d = if d.is_finite() && d > 0.0 { d } else { 0.0 };
    let r = rate.trim().parse::<f32>().unwrap_or(1.0);
    let r = if r.is_finite() && r > 0.0 { r } else { 1.0 };
    let play = playing.trim().eq_ignore_ascii_case("true");

    guard.base_progress = p;
    guard.line_dur = d;
    guard.rate = r;
    guard.playing = play;
    /* progress 也同步成基准值：外推不可用时（d<=0）退化成静态显示，
    此时窗口读的就是 progress，必须是最新的。 */
    guard.progress = p;
    push_lyric_state(&app, &guard);
}

/// 隐藏（销毁）歌词窗口。与 Android `hideLyricOverlay` 同语义。
///
/// 销毁而不是 hide：与 Android 那头 `wm.removeView` 一致，
/// 也更省资源 —— 用户关掉状态栏歌词后不该还挂着一个看不见的 webview。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_hide(app: tauri::AppHandle, state: State<'_, AppState>) {
    if let Some(win) = app.get_webview_window(LYRIC_WINDOW) {
        let _ = win.close();
    }
    if let Ok(mut g) = state.lyric.lock() {
        g.window_ok = false;
        g.text.clear();
        g.progress = 0.0;
    }
}

/// 歌词窗加载完成后主动拉一次当前状态（解决「首帧空白」）。
///
/// 为什么需要它：窗口创建和页面加载是异步的，Rust 那边 push 首帧时
/// webview 可能还没跑起来，事件就被丢了。让页面自己来要一次最稳妥。
#[tauri::command(async)]
pub(crate) fn lyric_overlay_sync(state: State<'_, AppState>) -> serde_json::Value {
    let guard = match state.lyric.lock() {
        Ok(g) => g,
        Err(_) => return serde_json::json!({}),
    };
    // 与事件推送共用同一个构造点（M-16）—— 首帧也必须带
    // baseProgress / lineDur / rate / playing，否则第一句不动。
    let v = lyric_payload(&guard);
    drop(guard);
    v
}

/// 歌词窗拖动结束后回报新位置并落盘。
#[tauri::command(async)]
pub(crate) fn lyric_save_pos(app: tauri::AppHandle, state: State<'_, AppState>, x: i32, y: i32) {
    /*
     * D-03（审查报告，1.3.4）：这里收到的 x/y 是**物理像素**，
     * 而 builder.position() 接受的是**逻辑像素** —— 必须换算后再存，
     * 否则 150% / 200% 缩放的屏幕上每拖一次就放大一次，
     * 几次之后窗口跑出屏幕，「位置持久化」实际是坏的。
     *
     * lyric.html 那边用 window.outerPosition() 取位置，它返回物理像素
     * （Tauri 的 webview_window.rs 里 outer_position 就是物理坐标）。
     * 这里用当前窗口的 scale_factor 把它除回逻辑坐标。
     */
    let scale = app
        .get_webview_window(LYRIC_WINDOW)
        .and_then(|w| w.scale_factor().ok())
        .filter(|s| *s > 0.0)
        .unwrap_or(1.0);
    let lx = (x as f64 / scale).round() as i32;
    let ly = (y as f64 / scale).round() as i32;

    if let Ok(mut g) = state.lyric.lock() {
        g.x = lx;
        g.y = ly;
    }
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    save_lyric_pos(&dir, lx, ly);
}
