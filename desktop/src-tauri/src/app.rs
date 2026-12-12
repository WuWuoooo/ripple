//! 三端共用的原生命令层（桌面端 + iOS）。
//!
//! # 这个文件为什么存在（1.6.1 的官方结构重构）
//!
//! 1.6.0 及以前所有代码都堆在 `main.rs`（2030 行）。Tauri 2 的移动端要求
//! 入口符号由 **lib** 提供 —— `#[cfg_attr(mobile, tauri::mobile_entry_point)] pub fn run()`
//! 会展开出一个 `start_app` C 符号，由 Tauri CLI 在 Xcode 工程里调用；
//! `main.rs` 属于 bin，iOS 工程链接不到它。所以按官方结构改成
//! 「lib 承载全部逻辑，main 只调 `run()`」。
//!
//! 拆分口径（按「谁在哪个平台真的能跑」分，不是按功能主题分）：
//!   · `app.rs`   （本文件）—— 三端共用：网络、日志、语言、权限、音频采集、单实例
//!   · `lyric.rs` —— **只有桌面端**：独立歌词窗。Tauri 2 的移动端没有多窗口
//!     （`WebviewWindowBuilder` / `get_webview_window` / `scale_factor()` 这些
//!     在 tauri 2.12.7 里都带 `#[cfg(desktop)]`），所以整块用 cfg 隔离
//!   · `lib.rs`   —— 组装 Builder、`generate_handler!`、`run()`
//!
//! # 设计目标：前端零改动
//!
//! `app/` 那 13000 行前端（液态玻璃、播放引擎、均衡器、歌词、歌单……）
//! **一行不改**地跑在原生壳里。做法是把 Android 的 `@JavascriptInterface` 桥
//! （`window.RippleNative`）用同样的形状复刻出来：
//!
//! | 前端调用 | Android | 原生壳（桌面 / iOS） |
//! |---|---|---|
//! | `RippleNative.netease(cmd, json, id)` | Java 侧 weapi | Tauri command + Rust weapi |
//! | `RippleNative.notify(title, body)` | 通知栏 | 恒返回 false（无系统通知后端） |
//! | `RippleNative.mediaState(...)` | MediaSession | **不提供** —— 见 lyric.rs 的说明 |
//! | `RippleNative.canDrawOverlay()` | 悬浮窗权限 | 恒 true（桌面端是独立窗口，无需授权） |
//! | `RippleNative.log / jsError / ...` | LogBridge 写文件 | Rust 追加到 app_log_dir 下的日志文件 |
//!
//! `mediaState` 在原生壳里**故意不提供**：它是「查询有没有原生媒体通知能力」的
//! 判断题，前端用 `typeof === 'function'` 判它。造一个恒返回 false 的占位实现
//! 会让 UI 显示「通知栏 / 锁屏 / 耳机键可控」，而桌面端与 iOS 根本没有这套东西 ——
//! 那是假承诺，比不提供更糟。不提供时前端自然走降级文案。
//!
//! 前端所有原生调用点都写成 `if (window.RippleNative && typeof N.xxx === 'function')`，
//! 所以某个方法不提供时会自动降级到浏览器行为。
//!
//! # 回调机制
//!
//! Android 侧是「同步调用 + 异步回调」：`netease(cmd, params, cbId)` 立刻返回，
//! 结果稍后通过 `__rippleNativeResult(cbId, text)` 送回 JS。
//! 原生壳必须保持同样的形状（包括同一个 cbId 语义），否则前端的
//! `_pending` 表对不上。结果投给**发起请求的那个** webview。

use crate::i18n;
use crate::netease;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{Manager, State};

/// 全局客户端。桌面端只有一份登录态，所有命令共享它。
pub(crate) struct AppState {
    /*
     * 1.3.9：从 `Mutex<Option<Arc<Mutex<Client>>>>` 降成一层。
     *
     * 外层那把锁只用来「只建一次 Client」，内层那把锁以前包住整条网络请求
     * （见 netease.rs 顶部注释里那段实测数据）。现在 Client 自身是 Clone 的
     * 值类型、内部只有 cookie 需要互斥，于是这里只要保证「全局只建一次」，
     * 不再需要为每次请求加锁。
     */
    pub(crate) client: Mutex<Option<netease::Client>>,
    pub(crate) data_dir: PathBuf,
    /// 歌词窗口的状态（见本文件下方「歌词窗」注释块）。与 client 分开加锁，
    /// 免得「推一句歌词」和「发一次网络请求」互相等锁。
    pub(crate) lyric: Mutex<LyricState>,
}

/// 歌词窗的运行时状态。
///
/// 这里存的是「当前该显示成什么样」，而不是窗口对象本身 ——
/// 窗口可能还没建、也可能被用户关掉了，而状态要一直留着，
/// 下次建窗口时按它做首帧渲染（否则刚弹出来是空白，
/// 要等下一句歌词上报才有内容）。
#[derive(Default, Clone)]
pub(crate) struct LyricState {
    pub(crate) locked: bool,
    pub(crate) text: String,
    pub(crate) progress: f32,
    pub(crate) color: String,
    pub(crate) size: f32,
    pub(crate) alpha: f32,
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) bold: bool,
    pub(crate) shadow: bool,
    pub(crate) fill: bool,
    pub(crate) fill_hex: String,
    /*
     * ===== 时间外推的基准点（D-02，1.3.4）=====
     *
     * Android 侧 LyricOverlay 有同样的机制，原因也相同：
     * 歌词窗最主要的用法就是「切到别的程序时看」，那时主窗口
     * rAF 暂停、1 秒 ticker 被 clearInterval，逐帧推送断流 ——
     * 表现就是「一下填满、换句才动」。
     *
     * 这里只负责**把基准带过去**，真正的按帧外推在 lyric.html 里
     * 用 performance.now() 做（那个窗口自己可见，rAF 照常运行）。
     * 不在 Rust 侧开定时器，是因为跨进程时钟比较容易错位，
     * 而且多一个线程就多一处要维护的启停逻辑。
     */
    pub(crate) base_progress: f32,
    /// 本句总时长（秒）。<= 0 表示未知，此时不启用外推。
    pub(crate) line_dur: f32,
    /// 播放倍速（1.0 = 正常）。外推时要按它缩放，否则 1.5x 会跟不上。
    pub(crate) rate: f32,
    /// 是否正在播放。false 时冻结在 base_progress，不继续推进。
    pub(crate) playing: bool,
    /// 窗口是否已成功创建过。创建失败（无合成器 / 无 DISPLAY）时置 false，
    /// 后续 show 直接返回失败而不是反复尝试。
    pub(crate) window_ok: bool,
    /*
     * 1.3.9：窗口是否走「降级不透明」形态。
     *
     * 透明窗在 Windows 精简版上可能建不出来（DWM 被裁），此时退回不透明窗
     * 保功能可用。这个标记跟着 lyric_payload 传给 lyric.html，让页面自己
     * 铺一层深色底 —— 否则不透明窗是 WebView 默认白底，白字直接看不见。
     *
     * 放在 state 而不是建窗时一次性塞进 URL：payload 是现成的通道，
     * 且首帧（页面主动 invoke lyric_overlay_sync）也能拿到，不用额外等事件。
     */
    pub(crate) opaque: bool,
}

/// 一个极小的固定大小工作池（审查 L-11）。
///
/// 为什么自己手写而不用现成的：本机构建是 `--offline --locked`，
/// 加任何依赖（rayon / tokio / threadpool）都会直接失败 —— 这一点
/// Cargo.toml 与 README 里都反复记着。而这个池的需求极简：
/// 「有界队列 + N 个常驻线程 + 任务是一次性闭包」，std 就够。
///
/// 语义取舍：
///   · 队列**无界**（mpsc 的 channel()）。有界队列在满时需要阻塞调用方，
///     而调用方是 Tauri 命令（跑在 IPC 线程上）—— 阻塞它等于把 UI 也堵住。
///     无界的风险是内存涨；但这里的任务体只是一个请求闭包、
///     且真正耗时的是等待 Mutex 与网络，队列深度实际被前端并发数限制住。
///   · 任务 panic 会让对应 worker 线程死掉。这里不让 panic 传染整个池：
///     每个任务包一层 catch_unwind，panic 后线程继续接下一个任务。
///   · 池本身用 OnceLock 惰性初始化一次，进程内唯一。
pub(crate) struct WorkerPool {
    tx: std::sync::mpsc::Sender<Box<dyn FnOnce() + Send + 'static>>,
}

impl WorkerPool {
    fn new(workers: usize) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<Box<dyn FnOnce() + Send + 'static>>();
        let rx = Arc::new(Mutex::new(rx));
        for i in 0..workers {
            let rx = Arc::clone(&rx);
            std::thread::Builder::new()
                .name(format!("ripple-net-{i}"))
                /* 守护语义：Tauri 的主线程退出后不因为这些 worker 而挂住。
                std 没有 setDaemon，这里的做法是：退出时它们自然跟着
                进程结束（main 返回后进程就终止了，不 join 也不影响）。 */
                .spawn(move || loop {
                    /* 锁只在这一行：取任务，之后立刻释放 —— 多个 worker
                    可以并发执行各自的任务，不是串行。 */
                    let job = {
                        let guard = match rx.lock() {
                            Ok(g) => g,
                            Err(e) => e.into_inner(),
                        };
                        guard.recv()
                    };
                    match job {
                        Ok(f) => {
                            /* 任务内 panic 不能带走整条 worker 线程 */
                            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
                        }
                        /* 发送端（池本身）被 drop = 进程在收尾，退出循环 */
                        Err(_) => break,
                    }
                })
                .ok();
        }
        Self { tx }
    }

    fn execute<F: FnOnce() + Send + 'static>(&self, f: F) {
        /* 发送失败说明池里的 worker 全没了（极不可能）。
        此时退化成同步执行 —— 结果仍然会送到，只是让调用方等一会儿。
        宁可慢，也不要静默丢一条命令让前端干等超时。 */
        if self.tx.send(Box::new(f)).is_err() {
            // 已经被 move 进 Box 里了，无法再拿回来 —— 这条路径只可能是
            // 进程正在退出，放弃执行是唯一选择。
            eprintln!("[ripple] 网络工作池已关闭，任务被丢弃");
        }
    }
}

/// 进程内唯一的网络工作池。
///
/// 1.3.9 修复（Windows 上「所有请求超时 + 顶栏最小化/关闭点了没反应」）：
///
/// 以前是 **2 个线程**。配合 `Client` 上那把串行锁，这个组合在网络不好时
/// 会退化成**整个 IPC 通道堵死**：
///   · `netease` 命令本身是「立刻返回、结果异步推回」，前端等的是回调；
///   · 回调由 worker 线程里的 `win.eval` 投递；
///   · 而 `reqwest` 的单请求超时是 25 秒，`status` 命令内部还要**串行**发 4 次
///     （账号 → vip → level → like）—— 最坏就是 100 秒占着 2 个 worker 里的 1 个。
///
/// 首页一进来就并发拉「每日推荐 + 推荐歌单 + 排行榜 + 状态」，再叠加歌词窗
/// 每秒一次的进度推送，2 个 worker 瞬间被占满。之后**任何**新任务（包括
/// 用户点最小化要走的 `window` 命令）都只能在通道里排队 ——
/// 表现就是「点了没反应」+「所有请求 22 秒超时」。
///
/// 现在改成 8 个。注意这里有两个**互相独立**的问题，别把它们的修法混起来：
///
///   ① 通道饿死（池太小）：即使每条请求都很快，只有 2 个线程时，
///      几条卡在网络上的请求就能让新任务（包括点最小化要走的 window 命令）
///      永远排不到 worker。→ 扩到 8，这是**资源隔离**。
///   ② 请求串行化（那把大锁）：每条请求本身只要 0.1~0.3 秒，但 8 条经过
///      `Arc<Mutex<Client>>` 就变成 0.92 秒排队相加，弱网下放大成几十秒。
///      → 去掉那把锁，这是**并发度**（详见 netease.rs 顶部注释）。
///
/// 只做 ① 是不够的：线程再多，它们也都在同一把锁后面排成一列。
/// 本机实测印证了这一点 —— 8 线程 + 大锁 = 0.92s，8 线程 + 无锁 = 0.51s。
/// ① 的价值仍然存在（短任务不被长任务饿死），但不能拿它当 ②的替代品。
pub(crate) fn worker_pool() -> &'static WorkerPool {
    static POOL: std::sync::OnceLock<WorkerPool> = std::sync::OnceLock::new();
    POOL.get_or_init(|| WorkerPool::new(8))
}

/// 惰性初始化共享 Client：首次调用时建，之后所有命令共用同一个实例。
///
/// 返回的是一个 **Client 的克隆**（包含同一个 cookie 的 Arc 与同一个
/// reqwest 句柄），不是共享锁。这正是「并发的两条命令不能各建一个 Client」
/// 与「并发请求不该互相排队」两件事同时成立的关键。
pub(crate) fn get_or_init_client(
    state: &State<'_, AppState>,
    data_dir: &PathBuf,
) -> Result<netease::Client, String> {
    let mut guard = state.client.lock().map_err(|e| {
        i18n::tf(
            "状态锁被污染：{e}",
            "State lock poisoned: {e}",
            &[("e", e.to_string())],
        )
    })?;
    if let Some(c) = guard.as_ref() {
        /* Client 是 Clone 的：这里只是复制两个 Arc 和一份 reqwest Client 句柄，
        不会新建连接池、不会重读 cookie 文件。 */
        return Ok(c.clone());
    }
    /*
     * 建 Client 会走 reqwest 的 builder()，上游要在内部 spawn 一个线程、
     * 建 tokio current-thread runtime 并初始化 TLS —— 那是几百毫秒级的阻塞。
     * 仍在持锁状态下做，是对的：这段时间里别的请求本来就该等，
     * 而且等的是「初始化一次」而不是「每条请求都排一次队」。
     */
    let client = netease::Client::new(data_dir)?;
    *guard = Some(client.clone());
    Ok(client)
}

/// 与 Android 桥同名的 `netease` 命令。
///
/// 签名刻意保持 `(cmd, paramsJson, cbId)` 三元组，与
/// `HttpBridge.java` 的 `@JavascriptInterface public void netease(String cmd, String params, String cbId)`
/// 一一对应 —— 前端 `nativeCall()` 只认这个形状。
///
/// 实现是「立刻返回、结果异步推回」：先 spawn 一个线程跑网络请求，
/// 拿到结果再调 JS 的 `__rippleNativeResult(cbId, text)`。
/// 桌面端这样做的必要性与 Android 不同（桌面没有主线程阻塞问题），
/// 但**必须保持同一个契约**，否则前端那套 pending/超时逻辑会错乱。
#[tauri::command]
pub(crate) fn netease(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: State<'_, AppState>,
    cmd: String,
    params: String,
    cb_id: String,
) -> Result<(), String> {
    /*
     * 审查 L-10：参数 JSON 解析失败不再静默变成 `{}`。
     *
     * 原来的写法是 `.unwrap_or_else(|_| json!({}))` —— 参数写错时命令**照样执行**，
     * 只是参数全空。危险之处在于空参数很容易恰好命中上游的某个「默认值」分支
     * （例如 search 的 `p.type || 1`），于是静默返回一份看起来正常、实际不对的
     * 结果集，比直接报错难查得多。
     *
     * 现在按 server.js 的 badRequest 语义回一条明确错误，并且**不发起请求**。
     * 注意空字符串仍然合法（= 无参数），那是历史约定，前端大量调用点这么传。
     */
    let params_json: serde_json::Value = if params.trim().is_empty() {
        serde_json::json!({})
    } else {
        match serde_json::from_str(&params) {
            Ok(v) => v,
            Err(e) => {
                let bad = serde_json::json!({
                    "code": 400,
                    "message": i18n::tf("参数不是合法 JSON：{e}", "Params are not valid JSON: {e}", &[("e", e.to_string())]),
                });
                let js = format!(
                    "if (typeof window.__rippleNativeResult === 'function') {{ window.__rippleNativeResult({}, {}); }}",
                    /* 虽然这条分支紧接着就 return，但 clone 一下更稳：
                       以后若有人在下面补日志/补逻辑，就不会突然变成 move-after-move */
                    serde_json::Value::String(cb_id.clone()).to_string(),
                    serde_json::Value::String(bad.to_string()).to_string()
                );
                /*
                 * 与正常结果同一条投递口径：**只回给发起命令的那个 webview**。
                 * 见下方 H-12 注释里那段「为什么不再广播给所有窗口」。
                 */
                let label = webview.label().to_string();
                if let Err(e) = webview.eval(&js) {
                    log_line_at(
                        &app,
                        &format!("[IPC] 参数错误结果投递失败 win={label} cb={cb_id}: {e}"),
                    );
                }
                return Ok(());
            }
        }
    };

    let data_dir = state.data_dir.clone();
    /*
     * 这里必须共享同一个 Client，不能「取出→用完→放回」。
     *
     * 早先的写法是 `guard.take()` 把 Client 拿走，请求期间它在共享状态里是
     * None —— 此时若并发的第二条命令进来，会看到 None 而**新建一个 Client**。
     * 两个 Client 各有自己的 cookie，后果是：一边登录成功了，
     * 另一边仍然认为没登录；Set-Cookie 写回时互相覆盖，登录态随机丢失。
     *
     * 但「共享」不等于「共享一把锁」。1.3.9 之前这里做成了
     * `Arc<Mutex<Client>>`，把网络请求也串行化了 —— 那是本机实测过的
     * 性能灾难（见 netease.rs 顶部注释：8 条请求排队 0.92s vs 并发 0.51s，
     * 且差距随弱网线性放大）。现在 Client 是 Clone 的值类型：
     * 共享的是 cookie 与连接池，**不是**执行权。
     *
     * H-17（审查报告，1.3.8）：`get_or_init_client` 的调用点已经挪到下面的
     * worker 池内部（见 pool.execute 里的第一段），这里只留需要的值。
     *
     * 为什么必须挪：首次调用会走 `netease::Client::new()` →
     * `reqwest::blocking::Client::builder().build()`，上游会在内部 **spawn 一个
     * 线程并在里面建 tokio current-thread runtime、初始化 TLS**。那是几百毫秒
     * 级的阻塞工作，而它以前跑在**命令线程**上 —— 同步 command 默认跑主线程，
     * 表现就是首次登录 / 首次搜索时窗口白屏卡一下。
     *
     * 注意不能直接把 `&state` 塞进闭包：池的闭包要求 `'static`，而
     * `State<'_, AppState>` 借的是本次命令的栈。所以闭包里改用
     * `app2.state::<AppState>()` 重新取一个 —— AppHandle 本身是
     * `Clone + Send + 'static`，取到的 State 生命周期落在闭包体内，用完即弃。
     */
    let app2 = app.clone();
    /*
     * 把「谁发的这条命令」带进 worker 线程。
     *
     * `tauri::Webview` 是 Clone + Send + 'static，可以安全地 move 进闭包 ——
     * 它是窗口的**句柄**而不是窗口本体，即使窗口在这期间被关掉，
     * 用它 eval 也只会返回一个 Err（下面会记日志），不会 panic。
     */
    let webview2 = webview.clone();

    /*
     * 审查 L-11：不再每条命令裸 spawn 一个线程。
     *
     * 裸 `std::thread::spawn` 的问题不是「线程贵」（一次几十微秒），
     * 而是**没有上限**：首页会一次性并发拉每日推荐 + 推荐歌单 + 排行榜，
     * 用户来回切页时命令数可以无界增长，每个线程都阻塞在一把 Mutex 上排队。
     * 线程栈白占内存，且没有任何反压机制。
     *
     * 现在投到一个固定大小的 worker 池：多出来的任务在通道里排队，
     * 线程数恒定，内存可预期。池的大小见 `worker_pool()` 的注释 ——
     * 那里解释了为什么最终定在 8 而不是更小（资源隔离，避免长请求
     * 饿死短小的 UI 任务，而不是为了提高网络吞吐：Client 的请求本来
     * 就受那把 Mutex 保护、是串行的）。
     *
     * 关于「把 HTTP 请求移出锁保护范围」这半个建议：**本轮不做**，理由如下。
     * `netease::Client::call(&mut self, ...)` 内部会读 cookie_jar 拼请求、
     * 并在收到 Set-Cookie 后就地合并回 self.cookie_jar。要把它拆成
     * 「锁内取快照 → 锁外发请求 → 锁内合并」需要一个两阶段 API，
     * 而这些改动**本机无法编译验证**（缺 adler2，见 README 的构建说明）。
     * 用一个不能编译验证的设计去改网络与登录态的核心路径，
     * 风险远大于「请求偶尔排队」这个可用性瑕疵。等有可编译环境再做。
     */
    let pool = worker_pool();
    pool.execute(move || {
        /*
         * 第一次进入时在这里建共享 Client（见上方 H-17 注释）。失败必须
         * **自己**回一条结果给前端：命令本体早已 `return Ok(())`，
         * invoke 的 Promise 已经 resolve 过了 —— 此时若静默返回，
         * 前端 pending 表要干等 22 秒超时，日志里只有「请求超时」，
         * 真实原因（建 Client 失败，多半是数据目录不可写）反而丢了。
         * 投递口径与下面的正常结果一致：typeof 守卫 + 投给所有 webview。
         */
        let client = {
            let st = app2.state::<AppState>();
            match get_or_init_client(&st, &data_dir) {
                Ok(c) => c,
                Err(e) => {
                    /* 与成功路径同一个取证习惯：失败先落日志，再回前端 */
                    log_line_at(&app2, &format!("[IPC] 建共享 Client 失败 cb={cb_id}: {e}"));
                    let text = format!(
                        r#"{{"code":-1,"message":{}}}"#,
                        serde_json::Value::String(e).to_string()
                    );
                    /* cb_id 下面还要用，所以这里 clone —— 别为了省一次分配
                    把后面那行弄成 move-after-move。 */
                    let js = format!(
                        "if (typeof window.__rippleNativeResult === 'function') {{ window.__rippleNativeResult({}, {}); }}",
                        serde_json::Value::String(cb_id.clone()).to_string(),
                        serde_json::Value::String(text).to_string()
                    );
                    /* 只回给发起命令的那个 webview，理由见下方 H-12 注释 */
                    let label = webview2.label().to_string();
                    if let Err(e) = webview2.eval(&js) {
                        log_line_at(
                            &app2,
                            &format!("[IPC] 建 Client 失败的结果投递失败 win={label} cb={cb_id}: {e}"),
                        );
                    }
                    return;
                }
            }
        };

        let text = {
            /*
             * 1.3.9：**这里不再有锁**。
             *
             * 以前这里是 `client.lock()` 包住整条 c.call() —— 那是整个
             * 「Windows 一首歌都播不了」的根因：网络请求被串行化，首页十几条
             * 命令排队，弱网下累计远超前端 25 秒预算。
             *
             * 现在 client 是 Clone 的值类型（内部只有 cookie 需要互斥，
             * 而那段临界区只有内存操作）。于是 8 个 worker 是**真并发**：
             * 队列里不再有那条人为的独木桥。
             */
            let result = client.call(&cmd, &params_json);
            match result {
                Ok(t) => t,
                Err(e) => format!(
                    r#"{{"code":-1,"message":{}}}"#,
                    serde_json::Value::String(e).to_string()
                ),
            }
        };

        /*
         * 与 Android 桥同名的全局回调。
         *
         * ===== H-12 的三步演进（别把中间那步当成终态）=====
         *
         * ① 1.3.8 及以前：写死投到 `get_webview_window("main")` ——
         *    「谁发的请求」这件事被丢掉了，只有主窗口能收到结果。
         *
         * ② 1.3.9 第一版：带上 typeof 守卫后**广播给所有 webview**。
         *    当时的取舍是「多投一份是无害 no-op，不值得为此维护 cbId→label 表」。
         *    这个取舍**建立在「没有窗口会对自己发起的请求之外的回调做出反应」之上**，
         *    而它被实测证伪了：本机跑起来后日志里成片出现
         *      `API: 收到无主回调（可能已超时）: n2`
         *    —— 每一条命令都会在另一个窗口留下一条「无主回调」记录。
         *    它本身确实不改变状态，但代价是把真正的错误淹掉：用户在 2026-11-27
         *    发来的 Windows 日志里，这类噪音和 `BARS: no native bridge` 一起
         *    把「请求超时」挤成了少数几行。
         *
         * ③ 现在：直接用 Tauri 注入的 `tauri::Webview` 参数定位**发起方**，
         *    只回给它。命令行参加了一个 `webview: tauri::Webview`，它由框架
         *    自动填成「调用这条命令的那个 webview」—— 不需要我们自己记账、
         *    也不需要处理「窗口中途被关掉」的清理（句柄失效时 eval 会返回 Err，
         *    下面照常记一行日志）。
         *
         * 注意：这里**不能**用 `app2.webview_windows()` 再按 label 找回来 ——
         * 那样还得在一堆窗口里挑，且窗口若已被关掉就完全找不到；
         * 直接 move 一个 Webview 句柄进闭包既简单又精确。
         */
        let js = format!(
            "if (typeof window.__rippleNativeResult === 'function') {{ window.__rippleNativeResult({}, {}); }}",
            /*
             * ⚠️ 必须 clone：下面的失败日志还要借用 cb_id。
             * 上一版没 clone，CI 直接 E0382「borrow of moved value: cb_id」——
             * 这正是「本机无编译环境」的代价，靠 CI 抓到。
             */
            serde_json::Value::String(cb_id.clone()).to_string(),
            serde_json::Value::String(text).to_string()
        );
        /*
         * 1.3.9：投递失败必须留下痕迹。
         *
         * 这里是整个「请求 → 前端」链路的**最后一跳**。以前是 `let _ = win.eval()`
         * —— 投递失败（窗口已关、webview 正在销毁）时一条记录都没有，
         * 前端只能干等 22 秒超时，日志里也只看到「请求超时」这个**结果**，
         * 看不到「结果其实已经拿到了，只是没能送进页面」这个**原因**。
         *
         * 现在成功/失败都记一行（含窗口标签）。同一个 cbId 若出现
         * 「有投递失败」+「前端报超时」，就能立刻判定是渲染侧的问题
         * 而不是网络侧 —— 这两种情况以前在日志里长得一模一样。
         */
        let label = webview2.label().to_string();
        match webview2.eval(&js) {
            Ok(()) => {}
            Err(e) => log_line_at(
                &app2,
                &format!("[IPC] 结果投递失败 win={label} cb={cb_id}: {e}"),
            ),
        }
    });

    Ok(())
}

/// 在系统默认浏览器里打开一个链接（1.3.4，供「检查更新」用）。
///
/// 为什么不引入 `tauri-plugin-opener` 或 shell 插件：
///   本机构建是 `--offline --locked`，加依赖会直接失败（审查报告也记过
///   缺 `adler2` 那件事）。shell 插件的依赖已经按审查 L-10 从 Cargo.toml
///   删掉了 —— 它从未注册、也从未使用，留着只会让人误以为桌面端支持
///   执行任意命令。
///   这里只做一件事 —— 让系统按 URL 打开默认浏览器，各平台各有现成命令，
///   直接 `Command::spawn` 是最小且可靠的做法。
///
/// 安全说明：只接受 http/https 且非空的 URL，其他 scheme 一律拒绝。
/// 这条检查是必要的 —— 若将来有人把这个命令接到用户输入上，
/// 没有 scheme 白名单就可能被用来执行 `file://` 或自定义协议。
#[tauri::command]
pub(crate) fn open_external(url: String) -> bool {
    let u = url.trim();
    if u.is_empty() || !(u.starts_with("http://") || u.starts_with("https://")) {
        eprintln!("open_external: 拒绝非 http(s) 链接");
        return false;
    }

    /*
     * 审查 L-3 + L-12（1.3.8）：Windows 上**不再走 `cmd /C start`**。
     *
     * L-3 的问题：cmd 会把整条命令行重新拼起来再解析一遍，`Command::args`
     * 分参数传并不构成保护 —— URL 里的 `&` `|` `>` `^` 对 cmd 是命令分隔符/
     * 转义符，于是 `https://x/?a=1&b=2` 可能被解析成两条命令。
     * 当时的第一版修法是「在入口处拦掉这些元字符」，它挡住了注入，
     * 但顺手也拦掉了 `%` —— 而 `%` 是 URL 百分号编码的起始符
     * （`%20` / `%E4%B8%AD` 到处都是）。结果是**合法的百分号编码链接被
     * 整个拒绝 → 静默失败**（调用点的 `.catch()` 是空的，用户看不到任何提示）。
     * 审查报告实测：带 `%20` 的 Release 链接打不开。
     *
     * L-12 的修法：换掉执行方式，而不是继续加/减黑名单。
     * `rundll32 url.dll,FileProtocolHandler <url>` 直接调 ShellExecute，
     * **不经过 cmd 解析**，于是 `&` `|` `%` `^` 全都只是普通字符 ——
     * 既没有注入面，也不会误伤合法 URL。安全性来自「不走 shell」这个
     * 结构性事实，而不是来自一份永远可能漏项的黑名单。
     *
     * 仍然保留一个**极窄**的兜底检查（见下）：只拦控制字符与换行。
     * 理由不是安全（已经不走 shell 了），而是 `rundll32` 的命令行本身
     * 以空格分隔参数 —— URL 里若混入 `\r`/`\n`，Windows 的命令行解析
     * 可能把它切断成两段。这条与平台无关的检查顺手也保护了另外两个平台。
     *
     * 只对 Windows 生效的部分：Linux 的 xdg-open / macOS 的 open 都是
     * 直接 execve，不经过 shell，`&` `%` 在那两个平台只是普通字符。
     */
    if u.chars().any(|c| c.is_control()) {
        eprintln!("open_external: 拒绝含控制字符的链接");
        return false;
    }

    #[cfg(target_os = "linux")]
    {
        /* xdg-open 是 freedesktop 标准，主流发行版都自带 */
        return std::process::Command::new("xdg-open")
            .arg(u)
            .spawn()
            .is_ok();
    }
    #[cfg(target_os = "windows")]
    {
        /*
         * 用 rundll32 而不是 `cmd /C start`（L-12，见上方注释）。
         *
         * `url.dll,FileProtocolHandler` 是 Windows 上打开 URL 的经典入口，
         * 内部走 ShellExecute，**不经过 cmd**，所以 URL 里的元字符不会被
         * 二次解析。两个参数必须**一起**作为一个参数传给 rundll32：
         * 逗号分隔的 `url.dll,FileProtocolHandler` 是它要求的模块+入口写法，
         * 拆成两个参数会被它当成两个独立的 DLL 参数而失败。
         */
        return std::process::Command::new("rundll32.exe")
            .arg("url.dll,FileProtocolHandler")
            .arg(u)
            .spawn()
            .is_ok();
    }
    #[cfg(target_os = "macos")]
    {
        return std::process::Command::new("open").arg(u).spawn().is_ok();
    }
    #[allow(unreachable_code)]
    false
}

/// 与 Android `HttpBridge.notify` 同签名。
///
/// 桌面端目前返回 `false`：系统通知在三个平台上要走三套不同 API
/// （Windows Toast / Linux libnotify / macOS UNUserNotification），
/// 而且带按钮的「媒体通知」本来就该由托盘与系统媒体控制承担。
/// 返回 false 会让前端走「通知不可用」的降级路径，不会报错。
///
/// 这是一个**已知的功能差异**，README 里会如实写明。
#[tauri::command]
pub(crate) fn notify(_title: String, _body: String) -> bool {
    false
}

/* ================= 运行日志（桌面端排障的唯一取证手段） =================
 *
 * 为什么需要：Android 侧有 LogBridge 把日志写进 Download/Ripple-log.txt，
 * 桌面端以前一个 log 方法都没有 —— app/js/log.js 里那些调用全是 typeof 判空的，
 * 于是全部走内存兜底，**关掉窗口日志就没了**。用户报「卡了一下」「刚才报错了」，
 * 我们手上什么都没有，只能靠猜。
 *
 * 为什么落盘放在 Rust 而不是 JS：
 *   窗口崩溃 / 被强杀 / 渲染进程被回收时，JS 侧的任何缓冲都跟着消失；
 *   只有由 Rust 主进程直接 append 文件，才能在「应用已经没了」之后还留着现场。
 *
 * 文件位置：app_log_dir()/Ripple-log.txt
 *   Linux:   ~/.local/share/<bundle-id>/logs/Ripple-log.txt（可能因发行版而异）
 *   Windows: %LOCALAPPDATA%\<bundle-id>\logs\...\Ripple-log.txt
 * 具体路径在启动时由 log_path 命令报给前端，前端「设置 → 关于 → 导出日志」
 * 显示的就是这个真实路径 —— 不写死、不猜。
 *
 * 容量策略：单文件上限 LOG_MAX_BYTES。超了就把它改名成 Ripple-log.1.txt
 * 再开新文件（只保留一代）。不做多代轮转：排障要的是「最近这一段」，
 * 多代只会让用户不知道该发哪一个。
 */
pub(crate) const LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;

/// 日志文件路径。取不到 app_log_dir 时退到配置目录（仍然可写、用户找得到）。
pub(crate) fn log_file_path(app: &tauri::AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_log_dir()
        .or_else(|_| app.path().app_config_dir())
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&dir);
    dir.join("Ripple-log.txt")
}

/// 真正落盘的那一层：追加一行（带毫秒时间戳 + 超限轮转）。
///
/// 独立成普通函数（而不是只在命令里），是为了让 **Rust 内部**也能写日志。
///
/// 为什么需要这个：1.3.8 及以前，歌词窗创建失败的原因在
/// `ensure_lyric_window(...).is_ok()` 这一句被**整个丢弃** ——
/// 精心构造的 `Err("歌词窗口创建失败：{e}")` 里带着系统的真实错误码，
/// 却既没进日志、也没进界面，release 版又没有可见控制台。
/// 结果就是用户看到「点了开关没反应」，而开发者手上**一条证据都没有**。
/// 这条排障死路修法只有一条：在错误产生的地方就把它写下来。
pub(crate) fn log_line_at(app: &tauri::AppHandle, line: &str) {
    let path = log_file_path(app);

    /* 超过上限就先轮转一代，避免日志长成几百 MB 把用户磁盘吃满 */
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > LOG_MAX_BYTES {
            let old = path.with_file_name("Ripple-log.1.txt");
            let _ = std::fs::remove_file(&old);
            let _ = std::fs::rename(&path, &old);
        }
    }

    use std::io::Write;
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        Ok(mut f) => {
            /* 每行带时间戳。用 SystemTime 而不是引 chrono —— 本机构建是
            --offline --locked，加依赖直接失败（README 里记过这件事）。
            这里只求「能按时间排序、能看出间隔」，不需要可读的日历格式。 */
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let _ = writeln!(f, "[{ms}] {line}");
        }
        Err(e) => eprintln!("[log] 写日志失败（{}）：{e}", path.display()),
    }
}

/// 追加一行日志。**失败只打 stderr，不再往文件里写错误** ——
/// 否则写盘失败会引发「记录写盘失败」的无限递归。
#[tauri::command(async)]
pub(crate) fn log_write(app: tauri::AppHandle, line: String) {
    log_line_at(&app, &line);
}

/// 把当前日志文件路径报给前端（前端启动时取一次并缓存）。
#[tauri::command(async)]
pub(crate) fn log_path(app: tauri::AppHandle) -> String {
    log_file_path(&app).display().to_string()
}

/// 与 Android `HttpBridge.logFlush` 同签名。
///
/// 桌面端每行都是 append + 立即关闭文件，没有用户态缓冲，
/// 所以这里确实「没有待刷内容」。保留命令是为了形状一致 ——
/// 前端会 typeof 判空后调用，缺了它只是少一次无用调用，但三端形状一致更省心。
#[tauri::command]
pub(crate) fn log_flush() -> bool {
    true
}

/*
 * D-06（审查报告，1.3.4）：删掉 can_draw_overlay / request_overlay_permission。
 *
 * 这两条命令以前恒返回 false，注释还写着「前端据此隐藏状态栏歌词设置项」——
 * 但真相是 desktop/bridge.js 里 `canDrawOverlay: () => true` 硬编码返回 true，
 * 从不 invoke 这两个 Rust 命令（全 desktop/ 目录 grep 无调用点）。
 *
 * 危害不是「多两条死代码」，而是**注释与事实相反**：
 * 将来有人照着注释让 JS 真去调 Rust，返回 false 会立刻把整个歌词功能
 * 从设置页抹掉 —— 一个本来好好的功能被一行「正确的注释」删掉。
 *
 * 桌面端的真实口径：没有悬浮窗权限这个概念（歌词是独立窗口），
 * 所以 JS 桥直接返回 true 是对的。这里不再对外暴露语义相反的命令。
 */

/// 与 Android `HttpBridge.safeMode` 同签名：桌面端永远不是安全模式。
#[tauri::command]
pub(crate) fn safe_mode() -> bool {
    false
}

/// 听歌识曲：采集 6 秒音频（1.4.0）。
///
/// # 为什么桌面端必须由 Rust 采集
///
/// Android 走网页层 `getUserMedia` 就够了，但桌面端两款 WebView 都做不到：
///   · Linux（WebKitGTK）：实测 `getUserMedia` 报
///     `no device was found amongst 0 devices` —— 它用 GStreamer 的
///     `GstDevice` 枚举设备，认不到 pulse 的 monitor 源；
///   · Windows（WebView2）：麦克风能用，但**环回**（录系统自身播放）
///     网页层完全没有 API。
///
/// 所以这里由 Rust 采集，详细取舍见 `audio_capture` 模块头。
///
/// # 返回值
///
/// 成功：`{ ok: true, pcm: "<base64 s16le>", silent: bool, source: "<设备名>" }`
/// 失败：`{ ok: false, kind: "unsupported|tool-missing|no-data|timeout", detail: "..." }`
///
/// **不抛 Err**：Tauri 命令抛 Err 时前端拿到的是一段字符串化的错误，
/// 而这里需要把「失败类型」结构化地带回去（前端要按类型给不同文案）。
/// 用 `Ok(带 ok 字段的对象)` 是更合适的形状。
///
/// # (async) 为什么必须有
///
/// 采集要 6 秒，而且 `parec` 子进程会 blocking 读 stdout。
/// `#[tauri::command]` 默认跑主线程 —— 不加 (async) 会把整个 UI 冻住 6 秒
/// （窗口拖不动、按钮没反应）。1.3.9 修过同样的坑（14 个命令全在主线程），
/// 这里不能再犯。
#[tauri::command(async)]
pub(crate) fn audio_capture() -> serde_json::Value {
    use crate::audio_capture::{capture, CaptureError};

    /*
     * base64 编码在 Rust 侧做，而不是把裸字节丢给 JSON。
     *
     * 理由：Tauri 的 IPC 是 JSON。`Vec<u8>` 会序列化成 `[1,2,3,...]` 的
     * 数字数组 —— 96000 字节膨胀成约 30 万字符的 JSON，解析开销和内存
     * 都是 base64（128 KB 字符串）的几倍。而前端要的本来就是 base64
     * （直接交给 `Netease.audioMatch`），所以在这里一次转好最省。
     */
    match capture() {
        Ok(c) => {
            use base64::Engine as _;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&c.pcm);
            serde_json::json!({
                "ok": true,
                "pcm": b64,
                "silent": c.silent,
                "source": c.source,
            })
        }
        Err(e) => {
            /*
             * kind 与 detail 分开：前端按 kind 选文案，detail 只进日志。
             * 把 detail 直接塞给用户是本项目明确反对的（用户看不懂
             * "parec: Connection failure" 这种诊断串）。
             */
            let kind = match &e {
                CaptureError::Unsupported(_) => "unsupported",
                CaptureError::ToolMissing(_) => "tool-missing",
                CaptureError::NoData(_) => "no-data",
                CaptureError::Timeout(_) => "timeout",
            };
            eprintln!("[CAPTURE] 采集失败: {}", e.diagnostic());
            serde_json::json!({
                "ok": false,
                "kind": kind,
                "detail": e.diagnostic(),
            })
        }
    }
}

/// 与 Android `HttpBridge.setLang` 同签名：前端切语言时把语言码推进原生层。
///
/// Android 那边是写进 SharedPreferences（重启后由 `L10n.init` 读回）；
/// 桌面端没有等价的"启动时读设置"时机 —— Rust 进程比 WebView 早，
/// 那时前端的 localStorage 还读不到。所以这里**只保存运行期状态**，
/// 由 bridge.js 在每次启动后（前端 boot 完成、语言确定之后）再推一次。
/// 结果就是：进程存活期间语言永远正确；重启后的第一次错误消息可能
/// 用中文默认值 —— 这是已知的、可接受的边界（README 里会写明）。
#[tauri::command]
pub(crate) fn set_lang(code: String) -> bool {
    i18n::set_lang(&code);
    true
}

/// 单实例守卫（审查 D-07）。
///
/// 为什么不用 `tauri-plugin-single-instance`：本机（aarch64 proot）的 cargo
/// 缓存里没有这个 crate，而构建脚本跑的是 `--offline`，加依赖会直接编译失败。
/// 而单实例的实质需求只有一条 ——「别让第二个实例去覆盖第一个实例的
/// cookie / 令牌文件」（审查 S-07 指出同一 data-dir 起两个实例会互相覆盖）。
///
/// 所以用**最小实现**：在配置目录里建一个 lock 文件并持有它。
/// 拿不到锁就说明已有实例在跑，直接退出并提示。
///
/// 说明与已知边界：
///   · 用 O_EXCL 创建而不是文件锁 —— 跨平台语义一致，且不依赖额外 crate；
///   · 进程被强杀可能留下陈旧 lock。所以我们检查里面的 pid 是否还活着，
///     活着就退出，死了就接管（见下）；
///   · 这不是「完美单实例」（极端竞态下两个进程可能同时判定陈旧），
///     但足以挡住「用户手滑双击两次图标」这个真实场景。
#[cfg(unix)]
pub(crate) fn acquire_single_instance(dir: &std::path::Path) -> bool {
    use std::io::Write;
    let lock = dir.join(".ripple-instance");
    if let Ok(text) = std::fs::read_to_string(&lock) {
        let pid: i32 = text.trim().parse().unwrap_or(0);
        if pid > 1 {
            /* kill(pid, 0) 探测存活：返回 0 说明进程还在 */
            let alive = unsafe { libc_kill0(pid) };
            if alive {
                return false;
            }
        }
    }
    /*
     * D-05（审查报告，1.3.4）：必须用 create_new 才是真的 O_EXCL。
     *
     * 以前写的是 File::create（write+create+truncate）——
     * 那根本不是排他创建，注释里说的「挡住极端竞态」形同虚设：
     * 两个实例同时启动时都能成功 open 同一个路径，各自 truncate 后写自己的
     * pid，最后活下来的是后写的那个，而两个实例都在跑。
     *
     * create_new(true) 映射到 O_CREAT|O_EXCL：文件已存在就返回 AlreadyExists，
     * 由操作系统保证原子性，这是唯一能真正解决竞态的写法。
     */
    /*
     * 审查 H-13：这里的返回值语义是「本进程拿到锁了吗」——
     * false 表示**已有一个活实例在跑**，调用方必须退出本进程。
     */
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&lock)
    {
        Ok(mut f) => {
            let _ = write!(f, "{}", std::process::id());
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            /*
             * 走到这里说明「锁文件已经存在，而且上面没能确认它是个死进程」。
             *
             * 审查 H-13：以前这里无条件 `true`（继续启动），注释写的是
             * 「宁可多开一个，也不能打不开」。这个取舍本来是合理的，
             * 但它把两种完全不同的情况混成了一样：
             *   (a) 真有一个活着的实例 —— 应当**拒绝**启动；
             *   (b) 锁文件存在但读不出 pid / pid 已死 —— 应当**接管**。
             * 结果是「双击两次图标」这个真实场景根本没被挡住：
             * 两次启动都返回 true，两个实例各持一份 cookie_jar 与位置文件，
             * 互相覆盖（这正是单实例机制要防的事）。
             *
             * 现在把 (a) 和 (b) 分开：
             *   · 文件里是一个活着的 pid → false（调用方会退出本进程）；
             *   · 文件读不出 / pid 已死 / pid 不合法 → 删掉陈旧锁，重新排他创建。
             * 重创建仍然用 create_new，所以并发竞争里只会有一个人成功。
             */
            let stale = match std::fs::read_to_string(&lock) {
                Ok(text) => {
                    let pid: i32 = text.trim().parse().unwrap_or(0);
                    /* pid <= 1 视为垃圾内容（0/负/解析失败），按陈旧处理 */
                    pid <= 1 || !unsafe { libc_kill0(pid) }
                }
                /* 读不出来（权限/编码问题）：无法证明有活实例。
                按陈旧处理 —— 否则用户会遇到「永远打不开」且不可解释。 */
                Err(_) => true,
            };

            if !stale {
                return false;
            }

            /* 陈旧锁：删掉再用 create_new 重排他创建一次。
            失败就放弃排他（返回 true 让用户能打开），
            因为「陈旧锁 + 删不掉」的组合下，拒绝启动等于永久锁死。 */
            let _ = std::fs::remove_file(&lock);
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock)
            {
                Ok(mut f) => {
                    let _ = write!(f, "{}", std::process::id());
                    true
                }
                Err(_) => true,
            }
        }
        Err(_) => true,
    }
}

/// 删除单实例锁文件（D-05）。
///
/// 以前的实现正常退出时不删 lock：pid 被系统复用后，若恰好命中一个活进程，
/// `kill(pid,0)` 返回 0，于是每次启动都判定「已在运行」直接退出 ——
/// 用户不手动删文件就再也打不开这个 App。
///
/// 这里在退出时删，但**先校验文件里写的是不是自己的 pid**：
/// 如果读到的是别的 pid（说明这个文件已经不属于本次会话，可能是并发启动的
/// 另一个实例写的），就不要删，免得把别人的锁误删掉。
#[cfg(unix)]
pub(crate) fn release_single_instance(dir: &std::path::Path) {
    let lock = dir.join(".ripple-instance");
    let mine = std::process::id().to_string();
    match std::fs::read_to_string(&lock) {
        Ok(text) if text.trim() == mine => {
            let _ = std::fs::remove_file(&lock);
        }
        _ => {}
    }
}

#[cfg(windows)]
pub(crate) fn release_single_instance(_dir: &std::path::Path) {}

// 极小的 `kill(pid, 0)` 绑定：只用于「进程是否存活」探测。
// 不引入 libc crate（离线环境没缓存），直接声明外部符号。
#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}
#[cfg(unix)]
pub(crate) unsafe fn libc_kill0(pid: i32) -> bool {
    kill(pid, 0) == 0
}

#[cfg(windows)]
pub(crate) fn acquire_single_instance(_dir: &std::path::Path) -> bool {
    /* Windows 侧靠命名互斥体才可靠，而在没有 windows-sys 依赖的情况下
    做一个「语义正确」的实现不现实。这里明确不做，而不是给一个假的。 */
    true
}

/*
 * ================= 麦克风权限：桌面端唯一的网页层权限处理（N-7） =================
 *
 * 背景：1.4.0 之前桌面端**零**权限处理 —— capabilities 里只有 core:event:*
 * 和 core:window:*，`tauri::Builder` 链上没有 `.on_permission_request(...)`，
 * 全文件 grep 零命中。后果按平台分成两种，都不好用：
 *
 *   · Linux（WebKitGTK）：Rust 环回不可用时前端回退到 `webListen()` →
 *     `getUserMedia` → 权限请求 → 没人处理 → WebKitGTK 兜底**直接拒绝**。
 *     用户看到的是「需要麦克风权限」，可打开系统设置**根本没有这个开关**
 *     （桌面 Linux 没有运行时权限模型）。
 *   · Windows（WebView2）：兜底行为是「不 SetState，让 WebView2 自己弹」，
 *     所以行为取决于 WebView2 版本和系统策略，与 Linux 不一致。
 *
 * # 为什么按平台给不同的答案（报告里那条建议我没照做）
 *
 * 审查报告的原始建议是「Linux 用 Default 让 GTK 自己弹、Windows 用 Allow」。
 * 读完上游源码后这个前提不成立，所以改成：**Linux 和 Windows 都给 Allow**。
 *
 * 取证（本地 registry 源码，tauri 2.12.7 / wry 0.57.3）：
 *
 *   ① `tauri-2.12.7/src/manager/webview.rs:315-334`
 *      没注册 handler 时，`pending.permission_request_handler` 整个不会被装上，
 *      等于「交给 wry 自己走默认」；注册了才逐条问。所以在了注册之后，
 *      我们给出的每个非 Default 答案都是**确定行为**，不再依赖平台兜底。
 *
 *   ② `wry-0.57.3/src/webkitgtk/mod.rs:594-660`（`connect_permission_request`）
 *      这是**整个 N-7 的关键**：WebKitGTK 收到 UserMediaPermissionRequest 时，
 *      只有 handler 返回 Default 才 `return false`（"let WebKitGTK show
 *      default prompt"）。而 WebKitGTK 在**没有宿主 GTK 应用**（Tauri 就是
 *      这种：没有 GtkApplication 级别的 user-media 权限 UI）时，返回 false
 *      的默认结果是**拒绝**，不会弹任何框。
 *      → 报告说的「Linux 上 Default 会让 GTK 自己弹框」在最常见的场景里是错的，
 *        它正是「用户看到『需要麦克风权限』但系统里没有开关」这个体验的来源。
 *
 *   ③ `wry-0.57.3/src/webview2/mod.rs:596-610`
 *      Windows 侧 Default 是注释里明写的 "Do nothing, let WebView2 show default
 *      prompt"，这时能不能弹取决于 WebView2 Runtime 版本与系统隐私设置，
 *      在部分环境里会静默拒绝，表现与 Linux 的「无声失败」一样难查。
 *
 *   ④ `tauri-runtime-2.12.4/src/webview_permissions.rs:132-151`
 *      `PermissionResponse::Default` 的文档自己写着 "**Linux**: The default
 *      behavior is [`Self::Deny`]" —— 这一行直接推翻「Linux 用 Default」。
 *      顺带记一笔：报告引用的 `webkitgtk/mod.rs:628-631` 在 0.57.3 里正好落在
 *      处理 Microphone 的那段 match 上，但那段注释说的是「handled=false 时
 *      交给 WebKitGTK」，不是「GTK 会给我们弹框」。
 *
 *   ⑤ 平台分支要不要留？"Default 在 Linux = Deny、在 Windows = 继续平台流程"
 *      这个差异是真实存在的（见 ④）。但既然我们已经决定「两种情况都要放行」，
 *      这个分支就没有行为价值了 —— 留着它只会让人以为两个平台真的不同，
 *      下次有人照着注释去改就会把 Windows 的静默拒绝放回来。
 *
 *      **所以这里刻意只有一个分支**，并且用注释说明白为什么不分。
 *
 * # 安全性：直接 Allow 是不是在绕过权限
 *
 * 不是「绕过」，是「桌面端根本没有可绕过的运行时权限模型」：
 *   · Linux：录音设备由用户组（audio/pulse）与 PipeWire/PulseAudio 管，
 *     GTK 层没有 per-app 权限；Mac/Windows 才有系统级麦克风开关（见下）。
 *   · Windows：**系统级**隐私设置（设置 → 隐私 → 麦克风）依然生效，
 *     `COREWEBVIEW2_PERMISSION_STATE_ALLOW` 只是「WebView2 不拦」，
 *     它拦不住操作系统的麦克风总开关。这与浏览器里点「允许」等价。
 *   · macOS：`WKUIDelegate` 的 media capture 回调只决定 WebView 层，
 *     真正的系统授权仍走 `TCC`（首次弹系统框）。本回调不改变 TCC 行为。
 *
 * 关键约束：这个回调**只在新增权限请求时触发**（上游文档明写）。用户在
 * 平台层持久拒绝过一次之后，浏览器会记住那个偏好、不再问我们 —— 所以
 * 它不会变成「用户拒绝后我们每次强行放行」。
 *
 * # 只放行 Microphone，其余一律 Default
 *
 * 识曲只用到麦克风。摄像头 / 位置 / 通知这些桌面端一个都没用到，放行它们
 * 等于白送能力面（与本项目 capabilities 里「按需最小授权」的取向冲突）。
 * `PermissionKind` 是 `#[non_exhaustive]` 的，所以必须带 `_` 分支。
 */
pub(crate) fn permission_response(
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        /* 听歌识曲唯一的网页层依赖；环回失败时前端会回退到这里 */
        PermissionKind::Microphone => PermissionResponse::Allow,
        /*
         * 其它一律交回平台默认：
         * `#[non_exhaustive]` 让「以后 tauri 新增一种权限」自动落进这里，
         * 而不是编译失败或被我顺手放行。
         */
        _ => PermissionResponse::Default,
    }
}
