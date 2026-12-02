# Ripple 1.3.3 桌面端（Tauri 2 + Rust）代码审查 · 草稿

- 审查时间：2026-11-24
- 审查范围：`desktop/src-tauri/src/{main.rs,lib.rs,netease.rs,weapi.rs}`、`capabilities/default.json`、`tauri.conf.json`、`Cargo.toml`、`desktop/bridge.js`、`desktop/build-frontend.sh`、`desktop/lyric.html`、`desktop/README.md` / `README_en.md`
- 方式：逐行静态审查 + 源码对照（tauri 2.12.7 离线 registry）+ 独立复算 weapi KAT 向量；全程只读，未修改任何源码
- 工具链现状：本机 cargo 1.75.0，`cargo check --offline --locked` 因缓存缺 `adler2 v2.0.1` 无法完成，**本次为纯静态审查，未做编译/运行验证**
- 共 12 条：high 2 条、medium 4 条、low 6 条；无 blocker

---

## D-01 [high] 独立歌词窗「未锁定时可拖动」从未实现：页面里根本没有 drag region

**文件/行号**
- `desktop/src-tauri/src/main.rs:209`（注释声称「未锁定 | 可拖动 … data-tauri-drag-region 拖动」）
- `desktop/src-tauri/src/main.rs:286-319`（`ensure_lyric_window` 的 builder 链里没有任何拖动相关设置）
- `desktop/lyric.html:114-115`（body 内容只有 `<div id="wrap"><span id="t" class="idle">Ripple</span></div>`，全文无 `data-tauri-drag-region` 属性）
- `desktop/README.md:124`（功能对照表明确写「未锁定 | 可拖动」）

**问题描述**
Tauri 2.12.7 的拖动完全由 `tauri/src/window/scripts/drag.js` 的 `isDragRegion(composedPath)` 驱动：沿事件路径找 `data-tauri-drag-region` 属性，找不到就返回 false，窗口不会响应该次拖动。本项目的歌词窗既没在 builder 上设任何东西，页面元素上也没写这个属性，因此**鼠标拖动歌词窗和平常一样毫无效果**（只有窗口管理器自带的 Alt+拖动才能移动）。这不是"Linux 无合成器"的环境问题，是代码路径缺失——README 把「可拖动」列为已实现功能，属于功能承诺与实现不符。

**可复现步骤**
1. 桌面端启动，打开状态栏歌词（独立歌词窗出现）。
2. 确认歌词窗处于未锁定状态（Rust 未调用 `set_ignore_cursor_events(true)`）。
3. 用鼠标左键按住歌词文字拖动。
4. 实际：窗口纹丝不动；只有松开后再用 WM 的 Alt+左键才能移动。

**修改建议**
在 `desktop/lyric.html` 的承载元素上加属性，且必须用 `deep` 值（点是 `<span id="t">` 子节点时裸属性会因 `el !== composedPath[0]` 失效，见 tauri 2.12.7 `drag.js:55-70`）：
```html
<div id="wrap" data-tauri-drag-region="deep"><span id="t" class="idle">Ripple</span></div>
```
锁定态不需要额外 JS 判断——`main.rs:315/383` 已用 `set_ignore_cursor_events(true)` 让整个窗口穿透，拖动自然不会发生。改完同步修正 main.rs:209 的注释口径。

---

## D-02 [high] 桌面桥没有 `setLyricTiming`：1.3.3 重点修复的「后台卡拉OK实时填充」在桌面端直接回退到坏路径

**文件/行号**
- `desktop/bridge.js:150-153`（只实现了 `setLyricProgress`；全文件 grep 无 `setLyricTiming`）
- `app/js/app.js:6511-6555`（`hasTiming = typeof N.setLyricTiming === 'function'`，为真才走时间外推路径）
- `app/js/app.js:6557-6560`（else 回退到逐帧 `setLyricProgress`）
- 对照：`android/app/src/main/java/com/ripple/app/HttpBridge.java:440-441`（Android 已实现）

**问题描述**
前端 1.3.3 为修复「切到别的 App 后网页后台节流、进度推送断流 → 一句播完瞬间填满」的问题，新增了 `setLyricTiming(progress, lineDur, rate, playing)` 基准点 + 原生时间外推协议，Android 已实现。桌面端作为独立置顶歌词窗，**最主要的使用场景恰恰就是"切到别的程序时看"（main.rs:200-202 自己的设计说明）**，但 bridge.js 没提供这个方法，前端一律走回退的逐帧推送。切走后主窗口 rAF 暂停、ticker 被 clearInterval，进度推送骤降，用户看到的就是 1.3.3 想消灭的「颜色一下填满、换句才动」。README.md:101 却把「卡拉OK逐句染色」和「独立置顶歌词小窗」都列为"完整可用"。

**可复现步骤**
1. 桌面端开启状态栏歌词 + 「跟随进度填充」。
2. 播放一首有歌词的歌，把主窗口切到后台（最小化或点开其他程序）。
3. 盯住置顶歌词窗的染色：进度不再平滑推进，而是长时间不动后一次跳到满格，下一句才开始。
4. 对照 Android 同版本同歌曲，染色随播放平滑推进。

**修改建议**
在 `bridge.js` 补 `setLyricTiming(progress, lineDur, rate, playing)` 转发到一个新的 Rust command，Rust 侧按 `LyricOverlay.setLyricTiming` 的外推逻辑（用 `lineDur`/`rate`/`playing` 本地插值，收到新基准点时重锚）驱动 `push_lyric_state`；或在 README 明确写「桌面端不支持后台实时外推，切走后染色会断续」，不要再声称与 Android 等效。

---

## D-03 [medium] 歌词窗位置坐标单位错配：保存物理像素、恢复时当逻辑像素用，HiDPI 下越拖越偏

**文件/行号**
- `desktop/src-tauri/src/main.rs:307-309`（`builder.position(x as f64, y as f64)`）
- `desktop/src-tauri/src/main.rs:252-269`（`read_lyric_pos` / `save_lyric_pos` 原样读写整数）
- `desktop/lyric.html:241-250`（`win.outerPosition()` 拿坐标，`Math.round(x/y)` 直接 invoke）

**问题描述**
查 tauri 2.12.7 源码 `webview_window.rs:859-863`：`WebviewWindowBuilder::position(x, y)` 明确是 **logical pixels**；而 `webview_window.rs:1829` 的 `outer_position()` 返回 **PhysicalPosition\<i32\>**（物理像素）。JS 侧 `lyric.html:243` 拿到的就是物理坐标，未经 `scaleFactor()` 换算就写进 `lyric-pos.json`，下次 `ensure_lyric_window` 又把它当逻辑坐标下发。在缩放 150%/200% 的屏幕上，每拖一次窗口坐标就被放大一次，几次之后窗口跑出屏幕。README.md:131 声称「位置持久化 | 配置目录下 lyric-pos.json」，实际上持久化是坏的。

**可复现步骤**
1. Windows 显示缩放设为 150%（或 macOS Retina）。
2. 打开歌词窗，拖到屏幕中间某处。
3. 关闭歌词窗再打开，或重启应用。
4. 实际：窗口出现在约 1.5 倍坐标处；重复几次后完全看不见。

**修改建议**
统一单位：在 `lyric_save_pos`（main.rs:478）收到物理坐标后用 `app.get_webview_window(LYRIC_WINDOW).scale_factor()` 转成逻辑坐标再存；或在 `lyric.html:243` 先 `win.scaleFactor()` 把 `outerPosition()` 的结果换算成逻辑坐标再上报。两条路选一条，并补一条多缩放比例的回归说明。

---

## D-04 [medium] 设置里点「恢复默认位置」对已存在的歌词窗无效，且旧位置文件不删

**文件/行号**
- `app/js/app.js:6815-6819`（reset 分支：`S().sbX = -1; S().sbY = -1; Store.save(); applySbOverlay();`）
- `desktop/src-tauri/src/main.rs:358-363`（把 `"-1"` 当成合法值写进 `guard.x/y`）
- `desktop/src-tauri/src/main.rs:371-385`（只有 `!guard.window_ok || 窗口不存在` 时才创建；窗口已存在时只同步 ignore-cursor-events 并推状态，**从不移动窗口**）
- `desktop/src-tauri/src/main.rs:307-309`（位置只在 `ensure_lyric_window` 创建时读一次）

**问题描述**
前端「恢复默认位置」的语义是把 sbX/sbY 设为 -1 让原生回到默认位置。桌面端收到 -1 后只是把它写进 `LyricState.x/y`，对**已经存在**的歌词窗不做任何 `set_position`，`lyric-pos.json` 也不删。结果：用户点完按钮，提示「已恢复默认位置」，歌词窗却停在原地；重启应用后 `read_lyric_pos` 又读到旧文件，回到旧位置。这是一个「UI 明确反馈成功、实际什么都没发生」的功能性 bug。

**可复现步骤**
1. 把歌词窗拖到屏幕角落（此时写入了 `lyric-pos.json`）。
2. 打开歌词调整面板，点「恢复默认位置」，看到 toast「已恢复默认位置 · 状态栏下方居中」。
3. 实际：窗户仍在角落；退出应用重开，仍在角落。

**修改建议**
在 `lyric_overlay_show` 里检测 x/y 由 ≥0 变为 <0（或前端显式传 force）时：删除 `lyric-pos.json`，并对已存在的窗口 `win.set_position(...)` 到默认位置；同时注意 D-03 的坐标单位换算。

---

## D-05 [medium] 单实例守卫名不副实：没用 O_EXCL、退出不删 lock，pid 复用后永久拒绝启动

**文件/行号**
- `desktop/src-tauri/src/main.rs:506-530`（`acquire_single_instance`）
- `desktop/src-tauri/src/main.rs:532-541`（`kill(pid, 0)` 探测）
- `desktop/src-tauri/src/main.rs:595-616`（`RunEvent::Exit` 分支没有删除 lock 文件）
- `desktop/src-tauri/src/main.rs:501`（注释：「用 O_EXCL 创建而不是文件锁」）

**问题描述**
三处真问题：
1. **注释与实现不符**：代码用的是 `std::fs::File::create(&lock)`（`OpenOptions` 的 write+create+truncate），不是 O_EXCL。两个进程同时读到陈旧 pid（或文件不存在）时都能 create 成功并写入自己的 pid，注释声称的「极端竞态才可能」实际上大门敞开。
2. **正常退出不清理 lock**：`.ripple-instance` 永远留在配置目录。pid 是有限资源，长时间运行的系统上必然复用；一旦文件里的 pid 恰好被分配给另一个活进程，`kill(pid, 0) == 0` 成立，Ripple 每次启动都打印「已在运行」并 `exit(0)`，**用户不手动删文件就再也打不开**。
3. `kill(pid, 0)` 遇到存在但不属于当前用户的进程返回 -1（EPERM），会被当成「已死」放行第二个实例（桌面单用户场景影响较小）。

**可复现步骤**
1. 正常启动并退出一次 Ripple，查看 `~/.config/ripple/.ripple-instance`（Windows 为 `%APPDATA%\ripple`）里的 pid 仍在。
2. 把该文件内容改成当前一定存活的无关进程 pid，例如 `echo $$ > ~/.config/ripple/.ripple-instance`。
3. 再次启动 Ripple。
4. 实际：打印「Ripple 已在运行」并立即退出，无法启动。

**修改建议**
用 `std::fs::OpenOptions::new().write(true).create_new(true).open(&lock)` 真正实现 O_EXCL；在 `RunEvent::Exit` 里校验 lock 内容是自己的 pid 后删除文件；探测存活时附加 `/proc/<pid>/cmdline`（Linux）等身份校验，避免 pid 复用误判。Windows 侧 `main.rs:543-548` 直接 `return true` 等于完全不设防，README 需注明或另用命名互斥体实现。

---

## D-06 [medium] `can_draw_overlay` / `request_overlay_permission` 两条 Rust 命令是死代码，且注释描述与桥的实际行为矛盾

**文件/行号**
- `desktop/src-tauri/src/main.rs:181-191`（两条命令都返回 `false`；注释：「桌面端恒 false（无悬浮窗概念）」「前端据此隐藏「状态栏歌词」相关设置项」）
- `desktop/bridge.js:95-98`（JS 侧硬编码 `canDrawOverlay: return true`、`requestOverlayPermission: return true`，**根本不调用 Rust 命令**）

**问题描述**
前端实际拿到的是 bridge.js 的硬编码 `true`（这是对的：桌面端创建窗口不需要授权），main.rs 里那两条命令从来没被 `invoke` 过（全 `desktop/` 目录 grep 无 `invoke('can_draw_overlay')` / `invoke('request_overlay_permission')`）。危害在于注释强烈误导：将来有人照 `main.rs:182` 的注释「前端据此隐藏状态栏歌词设置项」去修改 JS 让它真调 Rust 命令，返回 `false` 会立刻把整个歌词功能从设置页抹掉。另外 `generate_handler!`（main.rs:579-592）把它们注册为对外命令，等于对外暴露了两个语义与界面行为相反的接口。

**可复现步骤**
1. 在 `bridge.js` 里搜索 `canDrawOverlay` 的实现，看到硬编码 `return true`。
2. 在 `main.rs:182` 读注释「桌面端恒 false，前端据此隐藏…」，两边对照即可发现矛盾。
3. 在 `desktop/` 全目录 grep `invoke('can_draw_overlay'`，结果为 0 —— 命令从未被调用。

**修改建议**
二选一：删除这两条 Rust 命令及其注册项，并把注释改成「JS 桥直接返回 true，无对应 Rust 命令」；或者让 bridge.js 真的转发到 Rust，同时把 Rust 返回值改为 `true` 并同步更新注释。

---

## D-07 [low] 路径白名单测试自己重写了判据，且用例口径与生产完全相反，挡不住真实回归

**文件/行号**
- `desktop/src-tauri/src/netease.rs:108-122`（生产白名单：`is_ascii_alphanumeric` 允许大写，且允许 `. ? = &`）
- `desktop/src-tauri/src/netease.rs:515-544`（测试体内重新写了一份 `is_ascii_lowercase() || ...`，完全不调用 `Client::post`）

**问题描述**
测试函数 `upstream_path_whitelist_rejects_traversal` 里的 `ok` 是测试自己用字面量重算的，生产 `post()` 的白名单即使被改坏（例如删掉 `path.contains("..")`、删掉大写字母支持），这个测试照样全绿。更糟的是测试口径与生产**相反**：它把 `A/uppercase` 和 `a?x=1` 归为"不该通过"，而生产代码明确允许大写和查询串——生产代码里的注释（netease.rs:99-106）恰恰是在修「大写 R_SO 被误拒」的老 bug，测试却还停在老口径。这与 `weapi.rs:144-163` 注释里自我批评过的「测试自己抄自己常量」是同一类问题，说明这类测试改造没覆盖到 netease.rs。

**可复现步骤**
1. 删除 `netease.rs:109` 的 `path.contains("..")` 检查。
2. 运行 `cargo test upstream_path_whitelist_rejects_traversal`。
3. 实际：测试仍通过（它根本没调 `Client::post`）；带 `..` 的路径会进入 `weapi::form` 被发往上游。

**修改建议**
把白名单抽成独立函数 `fn is_safe_upstream_path(path: &str) -> bool`，`post()` 与测试共用；测试期望表按生产口径重写：`../user/level`、`a%2e%2e/b` 为非法，`v1/resource/comments/R_SO_4_123`、`a?x=1` 为合法。

---

## D-08 [low] `netease.rs::post` 里存在纯粹的死代码块

**文件/行号**
- `desktop/src-tauri/src/netease.rs:145-152`

**问题描述**
```rust
if let Some(lines) = res.headers().get_all(reqwest::header::SET_COOKIE).iter().next() {
    let _ = lines;
}
```
这段代码取一次 `get_all(SET_COOKIE)` 的第一个值然后原样丢弃，紧接着 153-159 行又完整取了一遍 `get_all` 用于真正的 cookie 合并。前者对程序行为零影响，只会让读代码的人误以为这里有特殊处理。

**可复现步骤**
静态阅读 145-159 行即可确认；删除 145-152 行后行为不变。

**修改建议**
直接删除 145-152 行（连同 143-144 行那条已经过时的「按行合并」注释里指向这段的表述）。

---

## D-09 [low] capabilities 给了主窗口用不到的高权限，违反最小权限原则

**文件/行号**
- `desktop/src-tauri/capabilities/default.json:5`（`windows: ["main", "lyric"]`）
- `desktop/src-tauri/capabilities/default.json:16-18`（`allow-set-ignore-cursor-events` / `allow-set-position` / `allow-outer-position`）

**问题描述**
`set_ignore_cursor_events` 全部由 Rust 侧直接调用（`main.rs:315/383`），Rust 内部调用不受前端 ACL 约束；`set_position` 前端从未调用；`outer_position` 只在 `lyric.html` 里用到。这些权限不该同时授予 `main` 窗口。虽然不涉及文件/网络特权，但用户明确关注「权限配置过宽」，这条属于可清理项。

**可复现步骤**
1. 在 `desktop/` 全目录 grep `setIgnoreCursorEvents` / `setPosition` / `outerPosition`：只有 `lyric.html:242` 用到 `outerPosition`，其余为零。
2. 对照 default.json:5 把三项权限授予了两个窗口。

**修改建议**
把 `allow-outer-position` 只授权给 `lyric` 窗口（`windows` 按 capability 分组），`allow-set-ignore-cursor-events` / `allow-set-position` 从前端 ACL 中移除。注意：若将来把歌词窗拖动改成 JS `startDragging`（见 D-01），`allow-start-dragging` 已开，无需追加。

---

## D-10 [low] 构建脚本只同步 tauri.conf.json 版本，Cargo.toml/Cargo.lock 会漂移

**文件/行号**
- `desktop/build-frontend.sh:79-98`（只改写 `tauri.conf.json` 的 `version`）
- `desktop/src-tauri/Cargo.toml:3`（当前恰好也是 `1.3.3`）
- `version.json:3-4`（versionCode 133 / versionName 1.3.3，是唯一真源）

**问题描述**
`build-frontend.sh` 从 `version.json` 读版本号，但只同步 `tauri.conf.json`。下次发版改 `version.json` 到 1.3.4 后跑构建，`tauri.conf.json` 变成 1.3.4，而 `Cargo.toml` 仍是 1.3.3、`Cargo.lock` 里的 package 版本也是旧的。编译产物的 `CARGO_PKG_VERSION`、崩溃日志、Windows 文件版本资源会与安装包版本号不一致，排查用户反馈时容易误判版本。

**可复现步骤**
1. 临时把 `version.json` 的 `versionName` 改成 `1.3.4`。
2. 跑 `bash desktop/build-frontend.sh`。
3. 观察：`tauri.conf.json` 变成 1.3.4，`Cargo.toml:3` 仍是 1.3.3。

**修改建议**
在同一个 Python 同步块里同时改写 `Cargo.toml` 的 `version = "<x>"`（只匹配 `[package]` 段），并跑一次 `cargo update -p ripple-desktop` 或 `cargo check` 让 lock 文件同步；或反过来让 `tauri.conf.json` 从 Cargo 版本继承。

---

## D-11 [low] README「未实现：目前没有本该有但没做的项」与文档自身多处描述矛盾

**文件/行号**
- `desktop/README.md:136-138`（「### ❌ 未实现 / 目前没有『本该有但没做』的功能项。」）
- `desktop/README.md:108-110`（同一份文档的功能对照表写「媒体控制 | … | 无（待做系统托盘 / SMTC / MPRIS）」）
- `desktop/README.md:169-178`（`notify` 恒 false，系统通知明确不支持）
- `desktop/README_en.md` 对应段落（`### Not implemented` / `Nothing at present that "should exist but doesn't".`）
- 另外 `README.md:8` / `README_en.md:9` 写「当前状态：已随 1.3.0 正式发布」，但当前版本已是 1.3.3 且歌词窗是 1.3.3 才加的（README.md:109 自己也这么写），首屏状态描述过期。

**问题描述**
「没有未实现项」这句绝对化表述与同文档内至少三处「待做/不支持」直接冲突；加上 D-01、D-02 两项实际缺失的能力，用户会被误导以为桌面端已与 Android 完全对齐。首屏「已随 1.3.0 发布」也应更新到 1.3.3。

**可复现步骤**
并排读 `desktop/README.md:8`、`:108-110`、`:136-138` 即可看到矛盾；`README_en.md` 同样。

**修改建议**
把「未实现」一节改成具体清单（媒体控制/系统托盘、系统通知、Windows 单实例、后台歌词时间外推），首屏状态改为 1.3.3。

---

## D-12 [low] 注释引用了不存在的文件 `lyric.rs`

**文件/行号**
- `desktop/src-tauri/src/main.rs:38`（「歌词窗口的状态（见 lyric.rs）」）
- `desktop/bridge.js:80-81`（「见 src-tauri/src/main.rs 的 lyric.rs 段注释与 desktop/lyric.html」）

**问题描述**
项目里没有 `lyric.rs`，歌词窗全部逻辑都在 `main.rs:199-488`。两处注释把读者指向一个不存在的文件/段落（main.rs 里那段只是以注释块形式存在，并没有独立文件），排查时浪费时间。

**可复现步骤**
在 `desktop/src-tauri/src/` 下 glob `lyric.rs`，结果为 0 个文件。

**修改建议**
把两处引用改成「见 `main.rs` 的『歌词窗』注释块」。

---

## 审查中确认无问题的点（供交叉核对）

- **`AppHandle::eval` 坑未复发**：`main.rs:160-162` 正确地从 `get_webview_window("main")` 拿窗口再调 `win.eval(&js)`，与历史结论一致。
- **camelCase 命令参数映射正确**：`bridge.js:47` 传 `cbId`，`main.rs:104` 收 `cb_id`，符合 Tauri 宏默认 `ArgumentCase::Camel`。
- **weapi KAT 向量真实可靠**：用 openssl 与 Python `pow()` 独立复算 KAT-1 的两次 AES 与 RSA 输出，与 `weapi.rs:176/182/190` 的期望常量逐字符一致，不存在"测试抄自己"的问题。
- **cookie 并发与落盘**：`Arc<Mutex<Client>>` 共享 + `save_cookie` 的 tmp+rename 写法正确；`post()` 收到 Set-Cookie 即合并落盘（`netease.rs:143-196`）。
- **IPC 回调字符串注入安全**：`main.rs:146-150` 的 `cb_id` 与 `text` 都经 `serde_json::Value::String(...).to_string()` 转义后才拼进 `eval` 的 JS 字符串，不存在引号注入。
- **拖动区 "deep" 口径**：`bridge.js:353-357` 给 `.topbar .hello` 设 `data-tauri-drag-region="deep"`，`app/index.html:218` 确有该元素，与 tauri 2.12.7 `drag.js` 的实现一致（D-01 的问题是歌词窗**漏做**了这件事，不是这里做错）。
- **ACL 关键项齐全**：`capabilities/default.json:14-17` 已按历史结论显式开启 `allow-start-dragging` / `allow-set-ignore-cursor-events` / `allow-set-position` / `allow-outer-position`；`tauri://move` 事件名与 tauri 2.12.7 `manager/window.rs:27` 一致。
