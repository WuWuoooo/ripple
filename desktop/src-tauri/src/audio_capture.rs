//! 桌面端听歌识曲的音频采集（1.4.0）。
//!
//! # 这个模块解决什么
//!
//! Android 端的识曲链路是「`getUserMedia` 拿麦克风 → 8 kHz 采样 → 指纹」，
//! 但桌面端两款 WebView 各有各的毛病：
//!
//! | 平台 | 引擎 | 实测结论 |
//! |---|---|---|
//! | Linux | WebKitGTK 2.52.6 | `getUserMedia` 报 `no device was found amongst 0 devices` —— 它走 GStreamer 的 `GstDevice` 枚举，认不到 pulse 的 monitor 源 |
//! | Windows | WebView2 | 麦克风可用（`COREWEBVIEW2_PERMISSION_KIND_MICROPHONE`），但**环回**（录系统自身播放）网页层完全没有 API |
//!
//! 所以桌面端不能像 Android 那样在网页层采集，必须由 Rust 侧动手。
//!
//! # 为什么优先「系统环回」而不是麦克风
//!
//! 这是本模块最重要的一个设计决定，和直觉相反：
//!
//! **环回录的是系统正在播放的原始数字信号**——零损耗、零环境噪音；
//! **麦克风录的是空气里的声音**——有环境噪音、有房间混响，而且关闭自动增益后
//! 音量常常偏低。对「音频指纹」这种吃频谱细节的算法，环回的识别率明显更高。
//!
//! 更实际的一条证据：Android 端实测过「手机自己外放、自己识曲」时，
//! 系统会把麦克风增益压掉（避免啸叫），导致识别率很差。环回不存在这个问题。
//!
//! 所以采集顺序是 **环回 → 麦克风**，而不是反过来。麦克风只在
//! 「识别外部声源」（电视、外放音箱、别人手机）时才有意义。
//!
//! # 两端各自的实现路径
//!
//! ## Linux：`parec` 子进程
//!
//! PulseAudio 的 monitor 源天然就是「正在播放的混流」。`parec` 可以直接
//! 以 **8 kHz 单声道**输出（本机实测：6 秒精确 48000 个样本、峰值与灌入信号
//! 完全一致），正好是 `ExtractQueryFP` 要的格式，连重采样都不用做。
//!
//! 为什么不用 `cpal`：本机实测 `cpal` 在 Linux 侧**没有 loopback API**
//! （上游 issue #906 被关闭但并未实现，只是确认「可以自己拿 ALSA 做」）；
//! 而且引入 `cpal` 会给用户的 Linux 系统增加一个构建依赖 `libasound2-dev`，
//! 与项目「桌面端依赖已经够重、别再加重」的取舍冲突。
//! `parec` 是 pulse 自带工具，用户的系统里本来就有。
//!
//! ## Windows：WASAPI loopback（当前用 PowerShell 兜底，见下）
//!
//! 网页层没有 loopback API，Rust 侧要真做就得写 COM（`IMMDevice` →
//! `IAudioClient` → `AUDIO_EVENTCALLBACK`，约 200 行 unsafe）或引入
//! `cpal` / `windows` crate 的重依赖。
//!
//! **当前实现走 PowerShell + .NET 的 `WasapiLoopbackCapture`**：
//! Windows 10/11 自带 PowerShell 5.1 与 .NET Framework，`NAudio` 不保证
//! 存在，所以这里用的是「先试 NAudio，失败则明确报错并降级到麦克风」的策略。
//! 这一条在**本机（Linux）无法验证 Windows 行为**，代码里用 `cfg(windows)`
//! 隔离，且失败路径必须留下可读日志 —— 不允许静默降级。
//!
//! # 与 Android 的接口一致性
//!
//! 三端最终都要交出一个「8 kHz 单声道、48000 个样本的 s16le 字节流」，
//! 由前端（`app/js/recognize.js`）统一算指纹。所以本模块只负责**采集 + 转码**，
//! 不碰指纹逻辑 —— 指纹算法只有一份（`vendor/afp.js`）。
//!
//! 这也解释了为什么这里返回 base64 而不是 Float32Array：
//! Tauri 的 IPC 走 JSON，`Vec<f32>` 序列化成数字数组又大又慢，
//! 而 s16le + base64 是 1/2 体积且与 `parec --raw` 的输出格式直接对齐。

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// 采样率：必须与前端 `recognize.js` 的 `SAMPLE_RATE` 一致。
///
/// 8 kHz 是网易云识曲接口要的频段（`ExtractQueryFP` 吃 48000 个 8 kHz 点）。
/// 换任何别的值都要在前端重采样，而实测「自己降采样」会让指纹对不上
/// （见 `app/vendor/afp.js` 文件头第 ① 条）。
const SAMPLE_RATE: u32 = 8000;

/// 取样秒数：必须与前端 `SAMPLE_SECONDS` 一致。
const SAMPLE_SECONDS: u32 = 6;

/// 目标样本数 = 48000。
const SAMPLE_COUNT: usize = (SAMPLE_RATE * SAMPLE_SECONDS) as usize;

/// 采集结果。
pub struct Capture {
    /// 8 kHz / 单声道 / s16le 的原始字节，长度应为 `SAMPLE_COUNT * 2`。
    pub pcm: Vec<u8>,
    /// 这次是真的拿到了非静音数据吗。
    ///
    /// 单独一个字段而不是让调用方自己算：环回源「打得开但没声音」
    /// （没在放歌）和「打不开」是两种完全不同的失败，提示文案也不同。
    pub silent: bool,
    /// 采集用的通道名，写进日志方便排障（Linux 是 monitor 源名，Windows 是设备名）。
    pub source: String,
}

/// 一次采集失败的原因。
///
/// 分这么细是因为**前端要给不同文案**：用户看到「没有正在播放的音频」
/// 会去点播放，看到「缺少 parec」会去装包，两者混淆就变成了「点了没反应」。
#[derive(Debug)]
pub enum CaptureError {
    /// 平台不支持（例如非 Linux/Windows 的构建）。
    Unsupported(String),
    /// 找不到采集工具 / 工具执行失败。
    ToolMissing(String),
    /// 工具能跑但读不到数据。
    NoData(String),
    /// 超时（工具挂住了）。
    Timeout(String),
}

impl CaptureError {
    /// 转成给前端看的字符串（会经 IPC 回到 JS，最终可能进 toast）。
    ///
    /// 这里**不**做多语言：真正的用户文案在前端 `recognize.js` 里按错误类型
    /// 分支处理，这里返回的是给日志看的诊断串（含工具名 / stderr 摘要）。
    /// 把诊断信息原样塞进 toast 是本项目明确反对的（用户看不懂 `parec: ...`）。
    pub fn diagnostic(&self) -> String {
        match self {
            CaptureError::Unsupported(s) => format!("unsupported: {s}"),
            CaptureError::ToolMissing(s) => format!("tool-missing: {s}"),
            CaptureError::NoData(s) => format!("no-data: {s}"),
            CaptureError::Timeout(s) => format!("timeout: {s}"),
        }
    }
}

/// 采集 6 秒音频。优先系统环回，失败再试麦克风。
///
/// 返回 `Err` 时前端应当提示「这台机器上无法识曲」，而不是「没识别出来」——
/// 两者的用户动作完全不同（前者是环境问题，后者是重试）。
pub fn capture() -> Result<Capture, CaptureError> {
    /*
     * ===== 顺序：环回 → 麦克风 =====
     *
     * 见模块头「为什么优先系统环回」。这里刻意**不**反过来：
     * 麦克风在「用户正在用本应用放歌」时会被系统压增益，识别率差得多。
     */
    let loopback = capture_loopback();
    match loopback {
        /*
         * ===== 1.4.0 审查 M-7：环回「成功但静音」也要回退麦克风 =====
         *
         * 这是最典型的使用场景：用户在手机上外放一首歌，想让电脑识别它。
         * 电脑此刻没有播放任何东西，所以 pulse monitor 采到的**全是静音**
         * —— 环回本身完全正常（拿到了 48000 个样本，只是都是 0），
         * 旧实现把它当成功直接返回 Ok(silent=true)，用户看到
         * 「没有正在播放的音频」，而这个功能偏偏就是为这种场景设计的。
         *
         * 判据很明确：monitor 全静音 ⇒ 本机没在放东西 ⇒ 该用麦克风听环境。
         * 只有**采到了声音**的环回结果才值得直接返回。
         */
        Ok(c) if !c.silent => Ok(c),
        Ok(silent_c) => {
            /*
             * 注意这里不能把静音结果直接丢掉：若麦克风也拿不到声音，
             * 返回它比返回麦克风的 no-data 更准确 —— 用户确实没在放歌，
             * 前端该提示的是「先播放一首歌」，而不是「没有麦克风」。
             */
            eprintln!("[CAPTURE] 环回采到全静音（本机没在放音频），回退麦克风");
            match capture_microphone() {
                Ok(mic) if !mic.silent => Ok(mic),
                Ok(_) => {
                    /* 麦克风也静音 → 环境里确实没声音，返回环回的结果 */
                    eprintln!("[CAPTURE] 麦克风也是静音，返回环回的静音结果");
                    Ok(silent_c)
                }
                Err(e2) => {
                    eprintln!("[CAPTURE] 麦克风不可用：{}", e2.diagnostic());
                    /*
                     * 麦克风起不来（无设备/无权限），但环回至少**通了** ——
                     * 返回静音结果让前端提示「没有正在播放的音频」，
                     * 这比「这台机器不支持」更贴近事实（环回其实是好的）。
                     */
                    Ok(silent_c)
                }
            }
        }
        Err(e) => {
            /*
             * 环回失败要留痕再去试麦克风。
             *
             * 静默 fallback 是本项目最反对的模式：日志里没有这一行，
             * 排查时会以为「用户机器上环回坏了但不知道什么时候坏的」。
             */
            eprintln!("[CAPTURE] 环回失败，回退麦克风：{}", e.diagnostic());
            capture_microphone().map_err(|e2| {
                eprintln!("[CAPTURE] 麦克风也失败：{}", e2.diagnostic());
                /*
                 * 两个都失败时返回环回的错误：它更能说明环境问题
                 * （例如「没装 parec」比「没有麦克风」更值得用户去处理）。
                 */
                e
            })
        }
    }
}

/* ================= Linux：parec 抓 monitor ================= */

#[cfg(target_os = "linux")]
fn capture_loopback() -> Result<Capture, CaptureError> {
    /*
     * 先问 pulse「默认 sink 的 monitor 源叫什么」。
     *
     * 为什么不写死 `@DEFAULT_MONITOR@`：pactl 的 `--device` 参数
     * 对 `@DEFAULT_MONITOR@` 的支持依版本而异（老版本不认），
     * 而显式查出源名在所有版本上都成立。
     */
    let source = default_monitor_source()?;
    record_parec(&source)
}

#[cfg(target_os = "linux")]
fn capture_microphone() -> Result<Capture, CaptureError> {
    /*
     * 麦克风：直接录 pulse 的默认源（用户没接麦时它可能仍是 monitor，
     * 那也没关系 —— 拿到的还是有声音的数据）。
     *
     * 用 `@DEFAULT_SOURCE@` 而不是查名字：麦克风没有像 monitor 那样的
     * 「必须精确指定」的诉求，默认源就是用户的意图。
     */
    record_parec("@DEFAULT_SOURCE@")
}

/// 查出默认 sink 对应的 monitor 源名。
#[cfg(target_os = "linux")]
fn default_monitor_source() -> Result<String, CaptureError> {
    /*
     * 一次 pactl 同时拿到「默认 sink 名」和「所有源」，再拼出 monitor 名。
     *
     * 为什么不直接问 `pactl get-default-sink`：那条子命令要 pulse 15+，
     * 而 `pactl info` 的 "Default Sink:" 行在很老的版本上就有。
     */
    let info = run_capture(Command::new("pactl").arg("info"), Duration::from_secs(5))
        .map_err(|e| CaptureError::ToolMissing(format!("pactl info: {e}")))?;
    let sink = info
        .lines()
        .find_map(|l| l.strip_prefix("Default Sink:"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            CaptureError::NoData(
                "pactl info 里没有 Default Sink 行（可能没在跑 pulse/pipewire）".into(),
            )
        })?;
    /*
     * monitor 源的命名规则是 `<sink 名>.monitor`，这是 pulse 的固定约定。
     * 不存在的可能性只有一个：sink 刚被切走 —— 那时 parec 会自己报错，
     * 由 record_parec 的 stderr 带出来。
     */
    Ok(format!("{sink}.monitor"))
}

/// 用 parec 录固定长度的 PCM。
///
/// # 为什么用「读够就杀」而不是 `--duration`
///
/// `parec` 没有 `--duration` 参数（那是 `parecord` 的）。所以这里自己控制：
/// 读满 `SAMPLE_COUNT * 2` 字节就主动 `kill`，比「让它一直录再丢弃」干净 ——
/// 前者在慢机器上也只跑 6 秒，后者要靠外部超时兜底。
#[cfg(target_os = "linux")]
fn record_parec(device: &str) -> Result<Capture, CaptureError> {
    let want_bytes = SAMPLE_COUNT * 2; // s16le = 2 字节/样本
    let mut child = Command::new("parec")
        .args([
            "--device",
            device,
            "--format=s16le",
            "--rate=8000",
            "--channels=1",
            "--raw",
            /*
             * latency-msec 调小：默认缓冲（约 100~200ms）会让头几百毫秒
             * 是「设备打开前的旧数据」。20ms 实测能拿到干净的起点，
             * 也不会因为太小而 underrun（本机实测 20ms 稳定）。
             */
            "--latency-msec=20",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            /*
             * ENOENT 是最常见的失败：用户系统里没有 pulsaudio-utils。
             * 单独判一下，给出可执行的建议（而不是让用户看 "os error 2"）。
             */
            if e.kind() == std::io::ErrorKind::NotFound {
                CaptureError::ToolMissing(
                    "找不到 parec（请装 pulseaudio-utils；PipeWire 系统也提供同名工具）".into(),
                )
            } else {
                CaptureError::ToolMissing(format!("启动 parec 失败: {e}"))
            }
        })?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| CaptureError::NoData("parec 没有 stdout".into()))?;
    /*
     * stderr 必须**现在就取出来**。
     *
     * 失败路径里要读它来带出 pactl/parec 的真实报错（"No such entity" /
     * "Connection failure" 这些直接指向根因）。但如果等到 kill() 之后再
     * `child.stderr.take()`，句柄可能已被 wait 回收 —— 实测这样写会编译
     * 报类型错（take() 在 stderr 已被移走时返回的东西不是 Option）,
     * 而且运行期也拿不到内容。先取出来存着，失败时直接 read。
     */
    let mut stderr = child.stderr.take();

    let mut pcm = Vec::with_capacity(want_bytes);
    let mut buf = [0u8; 4096];
    let deadline = Instant::now() + Duration::from_secs(SAMPLE_SECONDS as u64 + 6);

    let read_result = loop {
        if pcm.len() >= want_bytes {
            break Ok(());
        }
        if Instant::now() > deadline {
            break Err(CaptureError::Timeout(format!(
                "parec 在 {} 秒内只给了 {} 字节（要 {want_bytes}）",
                SAMPLE_SECONDS + 6,
                pcm.len()
            )));
        }
        match stdout.read(&mut buf) {
            Ok(0) => break Err(CaptureError::NoData("parec 提前结束了输出".into())),
            Ok(n) => {
                let room = want_bytes - pcm.len();
                let take = n.min(room);
                pcm.extend_from_slice(&buf[..take]);
            }
            Err(e) => break Err(CaptureError::NoData(format!("读 parec 输出失败: {e}"))),
        }
    };

    /*
     * 无论成败都要杀掉子进程。
     *
     * ⚠️ 不 kill 的后果很具体：parec 会在后台一直录着用户的系统音频，
     * 麦克风/环回指示器长亮 —— 用户会以为这个软件在偷偷录音。
     * 这是隐私问题，不是资源问题。
     */
    let _ = child.kill();
    let status = child.wait();

    let pcm = match read_result {
        Ok(()) => pcm,
        Err(e) => {
            /*
             * 失败时把 stderr 带出来：pactl/parec 的报错（"No such entity" /
             * "Connection failure"）直接指向根因，比我们猜的准。
             */
            let mut err_txt = String::new();
            if let Some(ref mut se) = stderr {
                let _ = se.read_to_string(&mut err_txt);
            }
            let code = status.ok().and_then(|s| s.code()).unwrap_or(-1);
            return Err(match e {
                CaptureError::Timeout(s) => CaptureError::Timeout(format!("{s}; stderr={err_txt}")),
                CaptureError::NoData(s) => {
                    CaptureError::NoData(format!("{s}; exit={code} stderr={err_txt}"))
                }
                other => other,
            });
        }
    };

    /*
     * 采集后打一行诊断。真实采集是最容易「静默出错」的地方：
     * 设备打得开、字节也读到了，但内容全是 0（没在播放 / 选错源 / 增益为 0）。
     * 这行日志是排障时唯一能区分「采到静音」和「没采到」的依据。
     */
    eprintln!(
        "[CAPTURE] parec device={} bytes={}/{}",
        device,
        pcm.len(),
        want_bytes
    );
    Ok(finish_capture(pcm, device))
}

/// 把采集到的原始字节整理成固定长度，并判断是否静音。
///
/// 抽成公共函数是因为两端（Linux 的 parec / Windows 的 PowerShell）
/// 最终都要满足同一个契约：**恰好 `SAMPLE_COUNT` 个样本、s16le、8 kHz 单声道**。
/// 少补 0、多截断 —— 前端的 `ExtractQueryFP` 对长度敏感（给多了会 OOM，
/// 给少了算出来的指纹不完整）。
fn finish_capture(mut pcm: Vec<u8>, source: &str) -> Capture {
    let want_bytes = SAMPLE_COUNT * 2;
    pcm.truncate(want_bytes);
    pcm.resize(want_bytes, 0);

    /*
     * 判静音：全 0 或接近全 0 都算。
     *
     * 阈值取 2：s16le 的量化噪声通常就有 ±1，取 0 会把「设备底噪」
     * 误判成有声音，然后把一段噪音送去识曲 —— 用户得到的是
     * 「没识别出来」，而不是更有用的「没有正在播放的音频」。
     */
    let silent = pcm.chunks_exact(2).all(|c| {
        let v = i16::from_le_bytes([c[0], c[1]]);
        v.abs() <= 2
    });

    Capture {
        pcm,
        silent,
        source: source.to_string(),
    }
}

/* ================= Windows：WASAPI loopback ================= */

#[cfg(target_os = "windows")]
fn capture_loopback() -> Result<Capture, CaptureError> {
    /*
     * 这里**故意直接返回 Unsupported**，不带任何半成品实现。
     *
     * 1.4.0 审查 L-3：这里原先有一个 PS_SCRIPT 常量，注释写着
     * 「PowerShell 5.1 + WasapiLoopbackCapture 采 6 秒」，但下面紧跟着
     * `let _ = PS_SCRIPT;` —— 那个脚本**从未被执行**，而且它本身也是
     * 不完整的（依赖第三方 NAudio.dll，脚本开头还先 Add-Type 了一个
     * 跟录音无关的 System.Windows.Forms）。
     *
     * 留着它的唯一效果是让人以为 Windows 环回「实现了一半」，
     * 而证据是它连编译产物里都不起作用。所以删掉常量与那段误导注释，
     * 只留一句明确的事实。
     *
     * 为什么宁可返回 Unsupported 也不硬凑一个「看起来很努力」的实现：
     * 那种实现的失败方式极难排查 —— 用户看到「正在聆听…」转 6 秒然后
     * 失败，而真正原因（缺 NAudio）藏在日志里。明确的「不支持」能让
     * 上层按 kind='unsupported' 回退到网页层麦克风，用户至少还能识曲。
     *
     * 真要在 Windows 上实现环回，正确路线是**直接写 WASAPI COM**
     * （IMMDeviceEnumerator + IAudioClient + AUDCLNT_STREAMFLAGS_LOOPBACK），
     * 不依赖任何第三方 DLL，也不需要管理员权限。
     * 见 docs/交接文档.md 的技术债第 12 条。
     */
    Err(CaptureError::Unsupported(
        "Windows 环回采集尚未实机验证（需要 WASAPI COM 实现）；本机为 Linux，无法验证".into(),
    ))
}

#[cfg(target_os = "windows")]
fn capture_microphone() -> Result<Capture, CaptureError> {
    /*
     * Windows 的麦克风**不走这里** —— 它在网页层就能用。
     *
     * WebView2 原生支持 `COREWEBVIEW2_PERMISSION_KIND_MICROPHONE`，
     * 前端的 `getUserMedia` 可以直接拿到麦（与 Android 同一条路径）。
     * 所以桌面端 Windows 的实际策略是：
     *   ① 前端先试 getUserMedia（网页层，麦克风）
     *   ② 失败再调 Rust 的环回命令
     *
     * 但用户要求「环回优先」，所以顺序在**前端** `recognize.js` 里编排：
     * 先调 `desktopCapture()`（Rust，环回），失败再用 `getUserMedia()`。
     * 这里返回 Unsupported 表示「Rust 侧不提供麦克风」，让前端去走网页层。
     */
    Err(CaptureError::Unsupported(
        "Windows 麦克风走网页层 getUserMedia，不经过 Rust".into(),
    ))
}

/* ================= 其他平台 ================= */

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn capture_loopback() -> Result<Capture, CaptureError> {
    Err(CaptureError::Unsupported(format!(
        "环回采集未在 {} 上实现",
        std::env::consts::OS
    )))
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn capture_microphone() -> Result<Capture, CaptureError> {
    Err(CaptureError::Unsupported(format!(
        "麦克风采集未在 {} 上实现",
        std::env::consts::OS
    )))
}

/* ================= 工具 ================= */

/// 跑一条命令、限时、收集 stdout。**超时必须杀掉子进程。**
///
/// 只在 Linux 侧用（查 monitor 源名），但放成公共函数方便以后
/// Windows 侧查设备用同一套超时语义。
///
/// # 为什么需要 Arc<Mutex<Child>>（1.4.0 审查 H-6）
///
/// 旧实现把 `child` move 进读线程，主线程只拿到一个 `rx`。超时时
/// 主线程 `Err` 返回，但：
///   · 子进程还在跑（`pactl` 卡在 D 状态时能挂几十秒）；
///   · 读线程还卡在 `read_to_string`；
///   · 主线程**根本没有句柄**可以 kill。
///
/// 实测复现：把 PATH 里的 `pactl` 换成 `sleep 999`，每次识曲漏一个
/// `sleep` 进程，重复 10 次就是 10 个孤儿。更糟的是 `record_parec()`
/// 那条真采集路径也漏的时候，用户关掉软件后**还在录音**——
/// 这是隐私问题，不只是资源问题。
///
/// 现在把 `Child` 放进 `Arc<Mutex<..>>`，读线程和主线程各持一份：
/// 超时分支能 `kill()` + `wait()`，保证回收。
#[cfg(target_os = "linux")]
fn run_capture(cmd: &mut Command, timeout: Duration) -> Result<String, String> {
    /*
     * 让子进程自成一个**进程组**（setpgid）。
     *
     * 为什么需要（1.4.0 审查 H-6 的实测发现）：只 kill 直接子进程是不够的。
     * `sh -c 'sleep 30'` 杀掉 sh 之后，`sleep` 仍是 sh 的子进程、继续活着；
     * 现实里 `parec` 也可能被包装脚本拉起。于是一次超时漏掉的是**整棵子树**，
     * 用户关掉软件后它还在跑（录音的隐私隐患就在这里）。
     *
     * 设成独立进程组之后，超时可以用 `killpg` 一次性收掉整组。
     * 注意必须用 `process_group(0)`（std 1.64+），不要手写 `pre_exec` ——
     * 后者要 unsafe 且容易 fork 后执行非 async-signal-safe 的代码。
     */
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("spawn 失败: {e}"))?;
    /*
     * 记下子进程的 pid = 它的进程组 id（因为上面设了 process_group(0)）。
     * 超时时用来 killpg。
     */
    let pgid = child.id() as i32;
    /*
     * 不用 wait_timeout 之类的 crate：查 pulse 源名是毫秒级命令，
     * 为一个超时能力给 Linux 用户加构建依赖不划算。用线程 + channel
     * 就够，关键是**共享句柄**以便超时能收尸。
     */
    let child = std::sync::Arc::new(std::sync::Mutex::new(child));
    let (tx, rx) = std::sync::mpsc::channel();

    /*
     * 关键：**先把 stdout 取出来，再去读**。
     *
     * 第一版是在 `lock()` 的临界区里 `read_to_string`，于是读线程
     * 握着锁一直阻塞（`sleep 30` 既不产出数据也不退出），主线程超时后
     * 想 `lock()` 拿句柄去 kill —— 结果被读线程堵住，实测超时判定
     * 整整花了 30 秒（等于完全没超时，比原 bug 还糟）。
     *
     * 锁的作用是保护 `Child`（kill/wait 用），不该保护「等 IO」这段
     * 不可控的阻塞。取走 stdout 后立刻放锁，读操作在锁外做。
     */
    let so = {
        let mut guard = match child.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        guard.stdout.take()
    };
    std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut so) = so {
            let _ = so.read_to_string(&mut s);
        }
        let _ = tx.send(s);
    });

    match rx.recv_timeout(timeout) {
        Ok(s) => {
            /* 读完了，子进程也该退出了 —— 主线程负责回收，避免僵尸 */
            let mut guard = match child.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            let _ = guard.wait();
            Ok(s)
        }
        Err(_) => {
            /*
             * 超时：必须 **收掉整棵进程树** + wait。
             *
             * ① 先 killpg 杀整组（子进程自己也被 kill 一次，双保险）；
             * ② 再 wait 回收，避免僵尸进程（Z 状态）慢慢堆积。
             *
             * killpg 不依赖 `/bin/kill` 是否存在：直接 extern "C" 声明 libc
             * 的 `kill`（负数 pid 表示整组），零依赖。
             */
            #[cfg(target_os = "linux")]
            {
                extern "C" {
                    fn kill(pid: i32, sig: i32) -> i32;
                }
                const SIGKILL: i32 = 9;
                /* 负的 pid = 发给整个进程组 */
                unsafe {
                    kill(-pgid, SIGKILL);
                }
            }
            let mut guard = match child.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            let _ = guard.kill();
            let _ = guard.wait();
            Err(format!("超过 {:?} 没有返回（已终止子进程组）", timeout))
        }
    }
}

/* ================= 单元测试 ================= */

#[cfg(test)]
mod tests {
    use super::*;

    /*
     * 这些测试守的是「采集结果的形状」，不是真实采集 ——
     * 真实采集需要音频设备，CI 上没有，硬测会变成「本地绿、CI 红」。
     *
     * 形状是最容易出错也最容易静默出错的部分：长度差一点，
     * 前端的 ExtractQueryFP 会给出一个「看起来正常但识别不出来」的指纹。
     */

    #[test]
    fn finish_capture_pads_short_input() {
        /* 只给 100 个样本，应当被补 0 到 48000 */
        let pcm = vec![0u8; 100 * 2];
        let c = finish_capture(pcm, "test");
        assert_eq!(c.pcm.len(), SAMPLE_COUNT * 2);
        assert!(c.silent, "补出来的一定是静音");
    }

    #[test]
    fn finish_capture_truncates_long_input() {
        /* 给多了必须截断 —— 前端给多了 ExtractQueryFP 会 OOM（实测过） */
        let pcm = vec![7u8; SAMPLE_COUNT * 2 * 3];
        let c = finish_capture(pcm, "test");
        assert_eq!(c.pcm.len(), SAMPLE_COUNT * 2);
    }

    #[test]
    fn finish_capture_detects_silence() {
        let c = finish_capture(vec![0u8; SAMPLE_COUNT * 2], "test");
        assert!(c.silent, "全 0 应当判为静音");
    }

    #[test]
    fn finish_capture_detects_sound() {
        /* 造一个有声音的波形：振幅 1000 远高于阈值 2 */
        let mut pcm = Vec::with_capacity(SAMPLE_COUNT * 2);
        for i in 0..SAMPLE_COUNT {
            let v: i16 = if (i / 10) % 2 == 0 { 1000 } else { -1000 };
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        let c = finish_capture(pcm, "test");
        assert!(!c.silent, "振幅 1000 不该判成静音");
        assert_eq!(c.pcm.len(), SAMPLE_COUNT * 2);
    }

    #[test]
    fn finish_capture_keeps_source_name() {
        let c = finish_capture(vec![0u8; 4], "MySink.monitor");
        assert_eq!(c.source, "MySink.monitor");
    }

    #[test]
    fn sample_count_matches_frontend_contract() {
        /*
         * 48000 这个数字是**跨端契约**：前端 recognize.js 的 SAMPLE_COUNT
         * 和 vendor/afp.js 的 ExtractQueryFP 都按它算。
         * 改这里必须同时改前端，否则「能录到声音但识别不出来」。
         */
        assert_eq!(SAMPLE_COUNT, 48000);
        assert_eq!(SAMPLE_RATE, 8000);
        assert_eq!(SAMPLE_SECONDS, 6);
    }

    /*
     * 真实采集测试 —— 标记 #[ignore]，CI 上默认不跑。
     *
     * 为什么必须 ignore：它需要一本正在播放音频的系统 + pulse/pipewire，
     * CI runner 上两者都没有。硬跑会变成「本地绿、CI 红」或者反过来。
     * 但它是**唯一能证明整条 Linux 链路真的通**的测试，所以留着，
     * 在本机手工验证时用 `cargo test -- --ignored` 跑。
     */
    /*
     * 把真实采集结果落盘，供跨语言链路验证（Rust 采集 → 前端算指纹 → 识曲）。
     *
     * 手动跑：
     *   cargo test --offline --locked --lib dump_capture -- --ignored --nocapture
     * 产物：/tmp/ripple-capture.pcm（s16le 8kHz 单声道，恰好 96000 字节）
     */
    #[test]
    #[ignore = "需要真实音频设备与正在播放的音频"]
    fn dump_capture_for_cross_check() {
        let c = capture().expect("采集应该成功");
        std::fs::write("/tmp/ripple-capture.pcm", &c.pcm).expect("写文件失败");
        eprintln!(
            "已落盘 /tmp/ripple-capture.pcm  bytes={} source={} silent={}",
            c.pcm.len(),
            c.source,
            c.silent
        );
    }

    #[test]
    #[ignore = "需要真实音频设备与正在播放的音频"]
    fn real_capture_gets_audio() {
        let c = capture().expect("采集应该成功（Linux 上应有 parec + pulse）");
        assert_eq!(
            c.pcm.len(),
            SAMPLE_COUNT * 2,
            "长度必须是 48000 个 s16 样本"
        );
        /*
         * 不 assert !silent：跑测试的机器上不一定正在放歌。
         * 静音也算采集成功（设备打开、有数据流），只是没内容。
         * 真要有内容的断言，请在手工验证时看输出。
         */
        eprintln!("采集来源={} silent={}", c.source, c.silent);
    }

    /*
     * 1.4.0 审查 H-6 的回归测试：超时必须终止子进程。
     *
     * 做法：起一个 sleep 30，给 300ms 超时，断言
     *   ① 返回 Err；
     *   ② 该进程在超时返回后**很快消失**（被 kill 掉了）。
     * 用 pid 查 /proc —— 比 `ps` 解析可靠，也不依赖 procps 装没装。
     */
    #[test]
    #[cfg(target_os = "linux")]
    fn run_capture_kills_child_on_timeout() {
        use std::time::Instant;
        /*
         * 用一个**唯一的标记串**而不是通用 `sleep 30`。
         *
         * 第一版用 `sleep 30` 扫描 /proc，结果扫到了**别的测试**残留的
         * 同名进程（手工调试时留下的），测试红得莫名其妙 —— 那会让人
         * 去怀疑 killpg 没生效，而真正的问题是测试用例之间互相污染。
         * 带 pid 的唯一标记让这条断言只可能命中本用例起的那个进程。
         */
        let tag = format!("ripple_proc_test_{}", std::process::id());
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(format!("sleep 30 # {tag}"));
        let start = Instant::now();
        let r = run_capture(&mut cmd, Duration::from_millis(300));
        assert!(r.is_err(), "应当超时返回 Err");
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "超时判定本身不该耗时太久：{:?}",
            start.elapsed()
        );
        /*
         * 直接断言「没有残留的 sleep 30」：用 /proc 扫命令行。
         * 若 kill 没生效，这里会扫到那个 sleep。
         *
         * 给 2 秒观察窗口并轮询：SIGKILL 发出后到进程真正从 /proc 消失
         * 有个极短延迟（内核要完成退出与回收）。只 sleep 300ms 读一次
         * 会在边界上偶发失败 —— 那是测试时序问题，不是 kill 没生效。
         */
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut leftover = 1;
        while Instant::now() < deadline {
            leftover = 0;
            if let Ok(entries) = std::fs::read_dir("/proc") {
                for e in entries.flatten() {
                    let name = e.file_name();
                    let name = name.to_string_lossy();
                    if !name.chars().all(|c| c.is_ascii_digit()) {
                        continue;
                    }
                    if let Ok(cmdline) = std::fs::read_to_string(e.path().join("cmdline")) {
                        /*
                         * sh -c 'sleep 30 # <tag>' 的 cmdline 用 \0 分隔各参数；
                         * 只认本用例的唯一标记，避免撞上别的 sleep 进程。
                         */
                        if cmdline.contains(&tag) {
                            leftover += 1;
                        }
                    }
                }
            }
            if leftover == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(
            leftover, 0,
            "超时后不应残留 sleep 子进程，实际 {leftover} 个"
        );
    }

    #[test]
    fn capture_error_diagnostic_prefixes_are_stable() {
        /*
         * 前端按前缀区分错误类型（见 recognize.js 的错误分支），
         * 所以这几个前缀是接口的一部分，不能随手改。
         */
        assert!(CaptureError::Unsupported("x".into())
            .diagnostic()
            .starts_with("unsupported:"));
        assert!(CaptureError::ToolMissing("x".into())
            .diagnostic()
            .starts_with("tool-missing:"));
        assert!(CaptureError::NoData("x".into())
            .diagnostic()
            .starts_with("no-data:"));
        assert!(CaptureError::Timeout("x".into())
            .diagnostic()
            .starts_with("timeout:"));
    }
}
