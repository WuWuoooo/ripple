//! 库入口 —— 三端（Linux / Windows / macOS / iOS）共用的启动点。
//!
//! # 为什么逻辑在 lib 而不在 main（1.6.1 的官方结构重构）
//!
//! Tauri 2 的移动端要求入口符号来自 **lib**：
//! `#[cfg_attr(mobile, tauri::mobile_entry_point)]` 会把 `run()` 展开成一个
//! `start_app` C 符号，iOS 的 `main.mm` 直接调它（Tauri CLI 会校验这个符号，
//! 缺了会在 `tauri ios build` 里报错）。二进制（`main.rs`）在移动端
//! **不会被链接进 Xcode 工程**，所以入口必须在 lib。
//!
//! # 桌面端与移动端的差异怎么处理
//!
//! 不是「两套代码各写一份」，而是**同一份 Builder，按能力开关命令表**：
//!   · `app` 模块  —— 三端都有（网络 / 日志 / 语言 / 权限 / 音频采集 / 单实例）
//!   · `lyric` 模块 —— `#[cfg(desktop)]`。注意：Tauri 2.11+ 移动端**支持**多窗口，
//!     这里挡的是「歌词窗依赖的 transparent/always_on_top/decorations 是
//!     desktop-only API」+「iOS 不允许跨 App 浮窗」这两件事，
//!     理由写在 lyric.rs 文件头，别简化成『移动端没有多窗口』（那是错的）
//!
//! `generate_handler!` 的每个命令臂都带 `#[cfg(...)]`：这是 tauri 官方支持的写法
//! （宏在 `tauri-macros-2.7.6/src/command/handler.rs` 把命令上的属性原样贴到
//! match 臂上）。本机实测：cfg 会在宏解析前把整臂删掉，所以被 cfg 掉的命令
//! 不会因为「那个宏不存在」而报错。
//!
//! # 单实例只在桌面端有意义
//!
//! 移动端本来就只有一个实例（系统保证），锁文件反而会在 App 被杀后残留。
//! 所以 `acquire_single_instance` 的调用点也带 cfg，而不是让它在 iOS 上
//! 空跑一次再返回 true。

pub mod app;
pub mod audio_capture;
pub mod i18n;
pub mod netease;
pub mod weapi;

#[cfg(desktop)]
pub mod lyric;

use std::sync::Mutex;

use tauri::{Manager, RunEvent};

/// 构建并运行应用。桌面端的 `main.rs` 与 iOS 的 `start_app` 都走这里。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        /*
         * 注册到 Builder 链（不是单个 webview 的 builder）：桌面端有两个
         * webview（主窗口 + 歌词窗），而权限请求只可能来自主窗口里的页面。
         * 挂在 app 层一次覆盖全部，避免「歌词窗以后要麦克风时忘了加」。
         *
         * 签名必须与上游一致 —— 逐字核对过 `tauri-2.12.7/src/app.rs:1890-1899`：
         * F: Fn(Webview<R>, PermissionKind) -> PermissionResponse + Send + Sync + 'static
         * 第一个参数是 `Webview`（不是 `&Webview`，也不是 AppHandle）。
         * iOS 上这个回调同样生效（WKUIDelegate 的 requestMediaCapturePermission），
         * 所以识曲回退到麦克风时 iOS 也能拿到授权。
         */
        .on_permission_request(|_webview, kind| app::permission_response(kind))
        .setup(|app| {
            // 数据目录：各平台标准配置目录下的 ripple
            //   Linux:   ~/.config/ripple
            //   Windows: %APPDATA%\\ripple
            //   macOS:   ~/Library/Application Support/ripple
            //   iOS:     <应用沙盒>/Library/Application Support/ripple
            let data_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            std::fs::create_dir_all(&data_dir).ok();

            /*
             * D-07：同一配置目录只允许一个实例 —— 否则两个实例会各持一份
             * cookie / 令牌表，互相覆盖（审查 S-07）。
             *
             * 移动端不加这段：iOS 由系统保证单实例，而锁文件在 App 被
             * 后台杀掉之后会残留（没有 RunEvent::Exit 可依赖），
             * 下次启动就会读到「pid 还活着」的假阳性而直接退出 ——
             * 那会把用户永久锁在 App 外面。所以整段只在桌面端编译。
             */
            #[cfg(desktop)]
            if !app::acquire_single_instance(&data_dir) {
                eprintln!("Ripple 已在运行（{}）", data_dir.display());
                std::process::exit(0);
            }

            app.manage(app::AppState {
                client: Mutex::new(None),
                data_dir,
                /*
                 * 歌词窗状态。移动端没有窗口，但这个字段留着 ——
                 * 理由见 app.rs 里 AppState 的注释：让 AppState 只有一份定义，
                 * 比给它做两份 cfg 定义（后者所有命令签名都得跟着 cfg）省事得多。
                 */
                lyric: Mutex::new(app::LyricState::default()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app::netease,
            /* 听歌识曲的音频采集（1.4.0），见 audio_capture 模块头 */
            app::audio_capture,
            app::notify,
            /* 原生层多语言：前端切语言时推进来，见 i18n 模块注释 */
            app::set_lang,
            /* 运行日志：排障的唯一取证手段，见 app.rs 的注释块 */
            app::log_write,
            app::log_path,
            app::log_flush,
            app::safe_mode,
            /*
             * 只有桌面端有「用系统默认程序打开链接」这件事 —— iOS 上要做得引
             * tauri-plugin-opener 或自己写 objc2 调 UIApplication.openURL，
             * 两样都要新依赖。这条差异写进 README，不静默假装成功。
             */
            #[cfg(desktop)]
            app::open_external,
            /*
             * 歌词窗（状态栏歌词的桌面端对等物）。它依赖的 transparent /
             * always_on_top / decorations 都是 desktop-only API，且 iOS 不允许
             * 跨 App 浮窗，所以这 7 条命令在 iOS 上不存在 —— 前端的调用点都写成
             * `typeof N.xxx === "function"`，缺了会自动走降级文案。
             */
            #[cfg(desktop)]
            lyric::lyric_overlay_show,
            #[cfg(desktop)]
            lyric::lyric_overlay_text,
            #[cfg(desktop)]
            lyric::lyric_overlay_progress,
            #[cfg(desktop)]
            lyric::lyric_overlay_timing,
            #[cfg(desktop)]
            lyric::lyric_overlay_hide,
            #[cfg(desktop)]
            lyric::lyric_overlay_sync,
            #[cfg(desktop)]
            lyric::lyric_save_pos
        ])
        .build(tauri::generate_context!())
        .expect("Tauri 启动失败")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                /*
                 * 审查 D-07：这个分支以前只有注释、没有任何实际代码。
                 *
                 * 注释说「这里只是兜底」，但兜底本身是必要的：cookie 依赖每次
                 * Set-Cookie 后立即 save_cookie()，若最后一条请求刚改完 jar
                 * 就退出（或那次写盘失败），退出后就丢了 —— 用户表现是
                 * 「昨天还登录着，今天打开又要重新登录」。
                 *
                 * 现在真的在这里兜底写一次：拿共享 Client，drop 锁之后写盘，
                 * 避免在持锁状态里做 IO。
                 */
                if let Some(state) = app.try_state::<app::AppState>() {
                    /*
                     * 只克隆出来再落盘：Client 已经是 Clone 的值类型，
                     * save_cookie 内部自己会取 cookie 快照、且不在锁里做文件 IO。
                     */
                    let client = state.client.lock().ok().and_then(|g| g.clone());
                    if let Some(c) = client {
                        c.save_cookie();
                    }
                }
                /*
                 * D-05：退出时删掉单实例锁文件。
                 *
                 * 不删的话，pid 被系统复用后若恰好命中一个活进程，
                 * 下次启动会一直判定「已在运行」直接退出 ——
                 * 用户不手动删文件就再也打不开 App。
                 * release_single_instance 内部会先校验文件里的 pid 是不是自己的。
                 */
                #[cfg(desktop)]
                if let Ok(dir) = app.path().app_config_dir() {
                    app::release_single_instance(&dir);
                }
            }
        });
}
