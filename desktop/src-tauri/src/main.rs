// 桌面端的可执行入口。移动端不会走到这里 —— iOS 由 lib.rs 的
// #[cfg_attr(mobile, tauri::mobile_entry_point)] 展开出的 start_app 符号启动，
// 那个符号由 Tauri CLI 写进 Xcode 工程的 main.mm。
//
// 1.6.1 起所有逻辑都在 lib.rs / app.rs / lyric.rs —— 这个文件只负责
// 「在桌面端把 lib 的 run() 调起来」。这是 Tauri 2 官方移动端结构的要求：
// 移动端链接的是 lib，bin 不在 Xcode 工程里。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ripple_desktop::run();
}
