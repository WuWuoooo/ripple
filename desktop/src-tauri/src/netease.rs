//! 网易云 API 客户端 —— 与 `android/.../NeteaseClient.java`、`server.js` 的命令表
//! 和参数口径逐条对齐。
//!
//! # 为什么三端必须有同一个命令表
//!
//! 前端 `app/js/netease.js` 只认 20 个命令名（status / search / song_url / ...），
//! 三端各实现一份。任何一端的参数口径漂了，就表现为「APK 能播、桌面端播不了」
//! 这类难查的差异。所以这里的每个 `match` 分支都标了对应的 Java/server.js 行，
//! 改一处必须三处同改。
//!
//! # 登录态
//!
//! 与 Java 侧一致，用 cookie 字符串持久化（`MUSIC_U` / `__csrf` 等）。
//! 桌面端落在应用配置目录，权限 0600（Windows 上没有 POSIX 权限位，退化到
//! 「用户 profile 目录本身即隔离」）。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

use crate::i18n;
use crate::weapi;

const HOST: &str = "https://music.163.com";

/// 听歌识曲的**另一个**上游主机。
///
/// 它不是 weapi 体系的一部分：明文 form、不加密、不需要登录态。
/// 与 `server.js` 的 `AUDIO_MATCH_HOST`、`NeteaseClient.java` 的同名常量
/// 必须保持一致（1.4.0 审查 B-1 就是因为这一端漏了整条命令）。
const AUDIO_MATCH_HOST: &str = "https://interface.music.163.com";

/// 识曲上游路径。与 `server-security.js` 的 `AUDIO_MATCH_PATH` 同值。
const AUDIO_MATCH_PATH: &str = "/api/music/audio/match";

/// 与 Java `NeteaseClient.java` 和 `server.js` 完全相同的 UA。
///
/// 网易云会按 UA 判断客户端类型；UA 不一致时部分接口（尤其 song_url）
/// 返回的可用音质档位会不同。
const UA: &str =
    "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) \
                  Chrome/124.0.0.0 Mobile Safari/537.36";

/*
 * ================= 为什么 Client 不再需要「一把大锁」=================
 *
 * 1.3.9 之前的形状是 Arc<Mutex<Client>>，调用方 client.lock() 把**整条
 * 网络请求**包在锁里。当时这么写是为了 cookie_jar 不被并发写坏，但它把
 * 「数据竞争」和「并发度」绑在一起了 —— 代价是整个进程只剩一条网络通道。
 *
 * 这个代价有多大，本地实测过（不是推测）：
 *   单次 song_url 0.13s；8 条请求经那把锁串行 = 0.92s（几乎等于逐条相加）。
 *   桌面端一进首页就会并发发起十几条命令（每日推荐 / 推荐歌单 / 排行榜 /
 *   账号 status / 续播解析 …）。**网络正常时**排队几十毫秒，看不出来；
 *   而用户网络稍差、单条要 3~5 秒时，十条排队就是 30~50 秒 ——
 *   前端的 song_url 预算只有 25 秒，于是必然打出「请求超时（song_url）」。
 *
 * 这就是 Windows 用户「一首歌都播不了」的真实原因：**不是请求失败，
 * 是请求根本没机会发出去**。日志里看到的超时是排队超时，不是网络超时，
 * 两者在旧实现下长得一模一样，所以之前几轮都在猜网络。
 *
 * 现在的分法：
 *   · http —— reqwest 的 blocking Client 本身是 Clone 且线程安全的，
 *     多条请求可真正并发（内部单个 runtime 线程多路复用，不是串行）；
 *   · cookie —— 只有它需要互斥，且锁的临界区缩到「读一份快照」
 *     和「合并几条 Set-Cookie」这两段纯内存操作，**绝不包住网络 IO**。
 * 于是 Client 变成廉价可 Clone 的值类型：每个 worker 拿一份自己的副本，
 * 共享同一份 cookie，彼此不再排队。
 */
#[derive(Clone)]
pub struct Client {
    http: reqwest::blocking::Client,
    /// cookie 是**唯一**需要跨线程共享的可变状态。用 Arc<Mutex<..>> 单独锁，
    /// 而不是把整个 Client 塞进 Mutex —— 后者会让网络请求互相排队（见上）。
    cookie: Arc<Mutex<CookieJar>>,
    cookie_path: Arc<PathBuf>,
}

/// cookie 串的唯一持有者。
///
/// 单独成一个结构体而不是裸 String：合并 Set-Cookie 的规则（值的
/// deleted/null 视作删除、同名覆盖）需要专门测，抽出来才能被测到；
/// 裸 String 的话这段逻辑散在 post() 里，只能靠整条命令跑一遍才知道对不对。
#[derive(Default)]
struct CookieJar {
    raw: String,
}

impl CookieJar {
    /// 解析成 (k, v) 对。空 key 丢弃 —— 与 server.js 的口径一致。
    fn pairs(&self) -> Vec<(String, String)> {
        self.raw
            .split(';')
            .filter_map(|p| {
                let p = p.trim();
                let (k, v) = p.split_once('=')?;
                if k.is_empty() {
                    None
                } else {
                    Some((k.to_string(), v.to_string()))
                }
            })
            .collect()
    }

    /// 原始串快照（拼请求头用）。
    fn raw(&self) -> String {
        self.raw.clone()
    }

    /// 把一批 Set-Cookie 行合并进 jar。
    ///
    /// 返回值：合并后内容是否真的有变化（没变就不用落盘）。
    /// 值形如 deleted / null / 空的按「删除」处理 —— 网易云退出登录就是用
    /// Set-Cookie: MUSIC_U=deleted 表达的，当成普通值存下来的话下次启动
    /// 会以为自己还登录着。
    ///
    /// ===== 为什么同名键要**就地替换**而不是「删掉再追加」=====
    ///
    /// 后果不只是顺序难看了：删掉再追加会把那个键挪到末尾，于是
    /// 「同一个值重复下发」也会被判定成内容有变化 → 触发 save_cookie()。
    /// 而网易云**几乎每个响应都带 Set-Cookie**（漏一次就掉登录，所以它很勤快），
    /// 等于每条请求都白做两次文件系统操作：写 tmp + rename。
    ///
    /// 这是 crypto_merge_reports_unchanged 那条单测抓出来的 ——
    /// 重构时这段是从 post() 里原样搬过来的，肉眼看着没毛病。
    fn merge(&mut self, lines: &[String]) -> bool {
        if lines.is_empty() {
            return false;
        }
        let before = self.raw.clone();
        let mut jar = self.pairs();
        for line in lines {
            let pair = line.split(';').next().unwrap_or("").trim();
            let Some((k, v)) = pair.split_once('=') else {
                continue;
            };
            if k.is_empty() {
                continue;
            }
            let deleted =
                v.is_empty() || v.eq_ignore_ascii_case("deleted") || v.eq_ignore_ascii_case("null");
            match jar.iter_mut().find(|(jk, _)| jk == k) {
                Some(slot) if deleted => {
                    /* 就地标成待删，循环结束后统一移除，避免边遍历边删 */
                    slot.0.clear();
                }
                Some(slot) => slot.1 = v.to_string(),
                None if !deleted => jar.push((k.to_string(), v.to_string())),
                None => {}
            }
        }
        jar.retain(|(k, _)| !k.is_empty());
        self.raw = jar
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ");
        self.raw != before
    }
}

/// 上游响应体的读取上限：8 MB。
///
/// 与 `NeteaseClient.java` 的 `MAX_RESPONSE_BYTES` 同量级（那边也是 8 MB）。
/// 比 `server.js` 的 `MAX_UPSTREAM_BODY`（16 MB）小一档不是笔误：
/// Node 那边多开一道是因为它还要接别的转发，而桌面端**只**拉 JSON。
/// 真实响应几十 KB 到几百 KB，8 MB 已经是「正常请求永远撞不到」的水位。
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

/// 有上限地读取响应体 —— 超限返回 Err，而不是先把整份 body 读进内存再说。
///
/// # 为什么不能用 `res.text()`（1.4.0 审查 N-5）
///
/// `reqwest::blocking::Response::text()` 的语义是「读到底、一次性分配 String」，
/// **没有任何字节数上限**。而 `Client::builder().timeout(12s)` 限制的是
/// **单次读操作的超时**，不是总字节数 —— 一个每秒吐 1 MB 但一直不断流的端点，
/// 完全可以在 12 秒内把几十 MB 灌进内存。所以「设了超时」不等于「有了上限」，
/// 这两件事在网络层是正交的。
///
/// 1.4.0 之前 Rust 侧被默认「有 weapi 鉴权所以安全」，恰恰这一年新增的
/// `audio_match` 打的是 `interface.music.163.com` —— 本仓库唯一一个
/// 上游**不受自己控制、且没有 weapi 加密/签名层**的通道，响应体形状
/// 完全由对方决定。Java 侧（`MAX_RESPONSE_BYTES` + 累计检查）和
/// Node 侧（`makeByteCounter`）都补过了，只有 Rust 独缺。
///
/// 崩溃形态很难查：桌面端正在放歌时进程突然被 OOM 杀掉，用户看到的
/// 是「播着播着软件崩了」，和刚才点过一次识曲毫无关联。
///
/// # 调用点要不要 `let mut res`
///
/// **不用**。审查报告的改法建议里写了「`res` 要改成 `let mut`」，
/// 那是基于「在调用处直接 `res.read(...)`」的设想；实际实现把 `res`
/// **按值**交给本函数，`mut` 落在形参 `mut src` 上，所以调用点保持
/// `let res = ...` 即可。实测 `cargo build` 在保留 `mut` 时会报
/// `unused_mut`（两处），已按编译器结论去掉。
///
/// # 为什么是泛型 `R: Read` 而不是直接收 `Response`
///
/// 收 `Response` 的话这个判据**只能靠真实网络去验证**（离线 CI 里等于没有
/// 覆盖），而它恰恰是最该被守住的那类边界。泛型化之后单测可以直接塞一个
/// `std::io::Cursor`，把「刚好 8 MB」「8 MB + 1 字节」两种情况都钉死 ——
/// 实现里那条 `> MAX_RESPONSE_BYTES` 比较一旦被改成 `>=` 或删掉，测试立刻红。
///
/// # 为什么最后用 `String::from_utf8` 而不是管 charset
///
/// `res.text()` 会按 `Content-Type` 的 charset 解码；这里只认 UTF-8。
/// 查过 `post()` / `audio_match_post()` 的**全部**调用点：期望的都是 JSON 文本
/// （各处 `serde_json::from_str`，`song_url` 也是 JSON 里带 URL 字段），
/// 没有二进制响应，网易云也一律回 UTF-8。将来若要接二进制，必须走
/// `res.bytes()` + 按 content-type 解码的独立分支，不要在这个函数里加开关
/// —— 那会让它变成「一半当文本一半当字节」的四不像。
fn read_body_capped<R: std::io::Read>(mut src: R) -> Result<String, String> {
    /*
     * 预分配 64 KB：实测正常响应（status / 歌单 / 评论首页）都在这个量级，
     * 一次分配到位可以省掉 Vec 的若干次翻倍搬迁；同时它远小于上限，
     * 不会因为「先要一块 8 MB」而在小响应上浪费内存。
     */
    let mut out: Vec<u8> = Vec::with_capacity(64 * 1024);
    let mut buf = [0u8; 8192];
    loop {
        let n = src.read(&mut buf).map_err(|e| {
            i18n::tf(
                "读取响应失败：{e}",
                "Failed to read response: {e}",
                &[("e", e.to_string())],
            )
        })?;
        if n == 0 {
            break;
        }
        /*
         * 先判后加：`out.len() + n > MAX` 才是「这次读进来会超」，
         * 用 `>=` 会把「刚好 8 MB」也判成超限（多拒一个合法边界，
         * 且没有任何收益）。这条边界有单测钉着。
         */
        if out.len() + n > MAX_RESPONSE_BYTES {
            return Err(i18n::t(
                "上游响应体过大（超过 8MB）",
                "Upstream response too large (over 8MB)",
            )
            .to_string());
        }
        out.extend_from_slice(&buf[..n]);
    }
    String::from_utf8(out).map_err(|e| {
        i18n::tf(
            "响应不是合法 UTF-8：{e}",
            "Response is not valid UTF-8: {e}",
            &[("e", e.to_string())],
        )
    })
}

/// 上游路径白名单（D-07，1.3.4）。
///
/// 为什么抽成独立函数：
///   以前这段判据是**内联在 Client::post 里**的，而单元测试又自己重写了一遍
///   同样逻辑 —— 两边口径还不一致：测试要求「全部小写、不许 ? = &」，
///   而生产实现允许大写（`R_SO_4_` 这种接口名）和查询串。
///   结果是：删掉生产里的 `..` 检查，测试照样全绿（它测的是自己那份副本），
///   而合法请求在测试语境下反而被判成非法 —— 一个永远抓不到真 bug 的测试。
///
/// 现在两边共用这一份实现，测试才真正覆盖生产逻辑。
///
/// 允许的字符：A-Z a-z 0-9 / _ - . ? = &
///   · 大写字母是刚需（`v1/resource/comments/R_SO_4_<id>`）
///   · `. ? = &` 给带查询串的路径留口子（Java 侧本来就允许）
///   拒绝 `..`：防路径穿越，这是这条白名单存在的真正原因。
fn is_safe_upstream_path(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.contains("..")
        || !path.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || c == '/'
                || c == '_'
                || c == '-'
                || c == '.'
                || c == '?'
                || c == '='
                || c == '&'
        })
    {
        return Err(i18n::tf(
            "非法上游路径：{path}",
            "Invalid upstream path: {path}",
            &[("path", path.to_string())],
        ));
    }
    Ok(())
}

impl Client {
    pub fn new(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir).map_err(|e| {
            i18n::tf(
                "创建配置目录失败：{e}",
                "Failed to create config dir: {e}",
                &[("e", e.to_string())],
            )
        })?;
        let cookie_path = data_dir.join("netease-cookie");
        let cookie_jar = fs::read_to_string(&cookie_path).unwrap_or_default();

        /*
         * 1.3.9：单请求超时从 25s 收紧到 12s，并单独给连接阶段一个更短的超时。
         *
         * 原来「一个超时 25 秒」+「status 内部串行 4 次」= 最坏 100 秒占住
         * 一个 worker。而工作池只有 2 个线程（现已扩到 8），网络差的时候
         * 几条这样的请求就能让整个 IPC 通道排队 —— 用户看到的是
         * 「所有请求都超时」+「顶栏按钮点了没反应」。
         *
         * 12 秒的依据：前端 song_url 的超时是 25 秒、status 是 60 秒，
         * 单次要留出「重试一次」的余量；同时 `connect_timeout` 单独设 6 秒 ——
         * 连不上和连上了没响应是两种故障，前者应该很快失败，
         * 不要把 12 秒耗在等 TCP 握手/代理上。
         */
        let http = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .user_agent(UA)
            .gzip(true)
            .build()
            .map_err(|e| {
                i18n::tf(
                    "HTTP 客户端初始化失败：{e}",
                    "Failed to init HTTP client: {e}",
                    &[("e", e.to_string())],
                )
            })?;

        Ok(Self {
            http,
            cookie: Arc::new(Mutex::new(CookieJar { raw: cookie_jar })),
            cookie_path: Arc::new(cookie_path),
        })
    }

    /// 落盘 cookie。
    ///
    /// 与 `server.js` 的 R-14 整改一致：先写临时文件再 rename，
    /// 避免进程在写一半时被杀留下半截 cookie（下次启动就是「莫名掉登录」）。
    /// 落盘 cookie。
    ///
    /// 审查 D-07：改成 `pub` 以便 main.rs 在 `RunEvent::Exit` 里兜底调一次
    /// （原来那个分支是空的，只有注释说「这里只是兜底」）。
    pub fn save_cookie(&self) {
        /*
         * 先把 cookie 快照出来，**在锁外**做文件 IO。
         *
         * 锁的临界区只该覆盖「读这几百字节字符串」——把 fs::write + rename
         * 包在锁里没有任何正确性收益（写盘的是快照，不是共享状态本体），
         * 却会让一次慢盘（机械盘 / 杀软扫描 / 网络盘）卡住所有请求。
         */
        let snap = match self.cookie.lock() {
            Ok(g) => g.raw(),
            Err(e) => e.into_inner().raw(),
        };
        let path: &std::path::Path = self.cookie_path.as_path();
        let tmp = path.with_extension("tmp");
        let ok = fs::write(&tmp, &snap).is_ok() && fs::rename(&tmp, path).is_ok();
        if !ok {
            let _ = fs::remove_file(&tmp);
        }
        // POSIX 上收紧权限；Windows 会失败，忽略即可
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }

    fn csrf(&self) -> String {
        weapi::csrf(&self.cookie_snapshot())
    }

    /// 取一份 cookie 串快照。
    ///
    /// 锁只包住「克隆一个 String」这一步 —— 调用的地方（拼请求头、算 csrf）
    /// 全都在锁外。这样即使有 8 条请求同时在飞，它们也只在这几百纳秒里
    /// 争一下锁，而不是整条网络请求都在排队。
    fn cookie_snapshot(&self) -> String {
        match self.cookie.lock() {
            Ok(g) => g.raw(),
            /* poison 不该让整个网络层停摆：cookie 是纯数据，没有「一半无效」的中间态，
            取回内部值继续用即可（与 worker 池里 catch_unwind 的取向一致）。 */
            Err(e) => e.into_inner().raw(),
        }
    }

    /// 0 条以外的例外：听歌识曲的上游转发。
    ///
    /// 与 [`Client::post`] 的**本质差别**（三端一致，见 `server.js`
    /// `audioMatchPost()` 与 `NeteaseClient.java` `audioMatch()`）：
    ///
    ///   · 打的是 interface.music.163.com，不在 weapi 路径体系里；
    ///   · 明文 form、不做 AES 加密、不拼 csrf_token；
    ///   · **不带任何 Cookie** —— 这是本方法与 post() 最重要的差别，
    ///     也是最容易被「顺手补上」的地方：加回去会让用户的登录态
    ///     出现在一个完全不需要它的第三方网关上。
    ///
    /// # 为什么要单独一个方法而不是给 post() 加开关
    ///
    /// post() 的三件事（加密、csrf、带 cookie）识曲一样都不吃，
    /// 加开关会让那个函数变成「一半 weapi 一半不是」，以后谁读都得先
    /// 判断现在处于哪一半。分开写，两条链路的契约各自独立、各自可测。
    fn audio_match_post(&self, form: &str) -> Result<String, String> {
        let url = format!("{AUDIO_MATCH_HOST}{AUDIO_MATCH_PATH}");
        let res = self
            .http
            .post(&url)
            .header("Origin", AUDIO_MATCH_HOST)
            .header("Referer", format!("{AUDIO_MATCH_HOST}/"))
            .header("Accept", "*/*")
            .header(
                "Content-Type",
                "application/x-www-form-urlencoded; charset=UTF-8",
            )
            /*
             * 刻意不设 `Cookie` 头 —— 见方法文档。这不是漏写，
             * 是一条有测试守着的契约（见 tests 里的 c2 用例）。
             */
            .body(form.to_string())
            .send()
            .map_err(|e| {
                i18n::tf(
                    "听歌识曲请求失败：{e}",
                    "Audio match request failed: {e}",
                    &[("e", e.to_string())],
                )
            })?;

        if !res.status().is_success() {
            return Err(i18n::tf(
                "识曲上游返回 HTTP {code}",
                "Audio match upstream returned HTTP {code}",
                &[("code", res.status().as_u16().to_string())],
            ));
        }
        read_body_capped(res)
    }

    /// 发一条 weapi 请求，返回原始响应文本。
    ///
    /// 与 Java / Node 两侧完全一致：
    ///   POST https://music.163.com/weapi/<path>?csrf_token=<csrf>
    ///   Header: Referer / Origin 都是 music.163.com，Cookie 带 os=android 前缀。
    /// 那个 `os=android` 不是装饰：不带它时 song_url 给的部分音质档会被降级。
    fn post(&self, path: &str, body: Value) -> Result<String, String> {
        /*
         * 上游路径白名单。
         *
         * 与 Android 的 `NeteaseClient.assertSafePath` 保持**同一套字符集** ——
         * 两端各写一份最容易在这里漂移。这里之前只允许小写字母，
         * 而 comments 的路径是 `v1/resource/comments/R_SO_4_<id>`，
         * 里面有大写的 `R_SO`，于是「评论」在桌面端直接报「非法上游路径」。
         *
         * 允许的字符：A-Z a-z 0-9 / _ - . ? = &
         *   · 大写字母是刚需（R_SO_4_ 这种接口名）
         *   · . ? = & 给带查询串的路径留口子（Java 侧本来就允许）
         * 拒绝 `..`：防路径穿越，这是这条白名单存在的真正原因。
         */
        if let Err(e) = is_safe_upstream_path(path) {
            return Err(e);
        }

        let form = weapi::form(&body.to_string());
        let url = format!(
            "{HOST}/weapi/{path}?csrf_token={}",
            weapi::url_encode(&self.csrf())
        );
        /*
         * ⚠️ 这里必须在 post() 开头取一次快照，**不能在锁里发请求**。
         * 快照点比理想值早了一点点（理论上并发写 cookie 的那一瞬间，这条请求
         * 可能用的是上一份 csrf/cookie），但代价可以忽略：Set-Cookie 只在下单、
         * 登录、退出这类写操作上出现，而这些命令本身就不会和读请求抢同一个
         * 时序窗口；反过来若为了让两者严格同步而把 http.send() 包进锁，
         * 就又回到「全进程一条网络通道」那个要命的形状了。
         */
        let cookie = format!(
            "os=android; appver=8.9.70; osver=13; {}",
            self.cookie_snapshot()
        );

        let res = self
            .http
            .post(&url)
            .header("Referer", "https://music.163.com/")
            .header("Origin", "https://music.163.com")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Accept", "*/*")
            .header("Cookie", cookie)
            .body(form)
            .send()
            .map_err(|e| {
                i18n::tf(
                    "请求失败（{path}）：{e}",
                    "Request failed ({path}): {e}",
                    &[("path", path.to_string()), ("e", e.to_string())],
                )
            })?;

        /*
         * 并发请求会同时收到 Set-Cookie，所以合并这一步必须加锁 ——
         * 但锁的临界区只有上面那几十行纯内存操作，**不含网络 IO**。
         * 机制细节（deleted/null 视作删除、同名覆盖）在 CookieJar::merge 里，
         * 那份实现有独立单测，不再靠「跑通一整条命令」来间接验证。
         */
        let set_cookies: Vec<String> = res
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .collect();
        if !set_cookies.is_empty() {
            let changed = match self.cookie.lock() {
                Ok(mut g) => g.merge(&set_cookies),
                /* 锁被污染：cookie 是纯数据，取回内部值继续用 */
                Err(e) => e.into_inner().merge(&set_cookies),
            };
            /* 内容没变就不写盘 —— 网易云几乎每个响应都带 Set-Cookie，
            无条件 save_cookie() 等于每次请求都做两次文件系统操作。 */
            if changed {
                self.save_cookie();
            }
        }

        if !res.status().is_success() {
            return Err(i18n::tf(
                "上游返回 HTTP {code}",
                "Upstream returned HTTP {code}",
                &[("code", res.status().as_u16().to_string())],
            ));
        }
        read_body_capped(res)
    }

    /// 命令分发 —— 20 个命令与 Java / Node 两侧一一对应。
    ///
    /// `params` 是前端传的 JSON 对象；返回的字符串会被前端 `JSON.parse`，
    /// 所以**必须**是合法 JSON（哪怕出错也要回 `{"code":...}`）。
    pub fn call(&self, cmd: &str, params: &Value) -> Result<String, String> {
        let p = params;
        let s = |k: &str| -> String {
            p.get(k)
                .and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .unwrap_or_default()
        };
        let i = |k: &str, d: i64| -> i64 { p.get(k).and_then(Value::as_i64).unwrap_or(d) };

        match cmd {
            // 与 server.js:case 'status' 一致：先查账号，拿到 profile 再补
            // vip / level / like 三个额外的块（前端 N.status() 依赖 _extra）
            "status" => {
                let r = self.post("w/nuser/account/get", Value::Object(Default::default()))?;
                if !self.cookie_snapshot().contains("MUSIC_U=") {
                    return Ok(r);
                }
                let mut acc: Value = serde_json::from_str(&r).unwrap_or(Value::Null);
                let uid = acc
                    .get("profile")
                    .and_then(|x| x.get("userId"))
                    .and_then(Value::as_i64);
                if let Some(uid) = uid {
                    let mut extra = serde_json::Map::new();
                    /*
                     * 1.6.0：`vip/info/v2` 已下线（实测 404「接口未找到」）。
                     * 症状是「VIP 徽章 / 等级 / 到期时间永远为空」，且下面
                     * 三条各自 if let Ok，所以这一条失败只丢 vip、不丢其余两项 ——
                     * 但前端 status() 拿 extra.vip 为 None 时徽章就是空的。
                     * 新路径取自 NeteaseCloudMusicApi 4.34.1 module/vip_info_v2.js。
                     */
                    if let Ok(v) = self.post(
                        "music-vip-membership/client/vip/info",
                        Value::Object(Default::default()),
                    ) {
                        extra.insert("vip".into(), serde_json::from_str(&v).unwrap_or(Value::Null));
                    }
                    if let Ok(v) = self.post("user/level", Value::Object(Default::default())) {
                        extra.insert("level".into(), serde_json::from_str(&v).unwrap_or(Value::Null));
                    }
                    if let Ok(v) = self.post("song/like/get", serde_json::json!({ "uid": uid.to_string() })) {
                        extra.insert("like".into(), serde_json::from_str(&v).unwrap_or(Value::Null));
                    }
                    if let Value::Object(ref mut m) = acc {
                        m.insert("_extra".into(), Value::Object(extra));
                    }
                }
                Ok(acc.to_string())
            }

            /*
             * 二维码登录（桌面端专属）。
             *
             * 为什么桌面端需要它：手机端的登录是「内嵌 WebView 打开官方页面」，
             * 桌面端如果照搬就要在 Tauri 里再套一个 webview，代价高且体验怪。
             * 网易云的二维码登录是**纯 HTTP 接口**，不需要浏览器参与：
             *   1. login_qr_key   → 拿到一个 unikey
             *   2. 前端把 unikey 画成二维码，用户用手机网易云 App 扫
             *   3. login_qr_check → 轮询状态（801 等待 / 802 待确认 / 803 成功）
             * 成功时上游下发 MUSIC_U，我们像普通请求一样收进 cookie jar 即可。
             *
             * 这两条命令 Java 端也有（登录页内部会用到），但前端 `app/js/netease.js`
             * 目前没有调用它们 —— 桌面端是我们第一个真实消费者。
             */
            "login_qr_key" => self.post(
                "login/qrcode/unikey",
                serde_json::json!({ "type": 3 }),
            ),

            "login_qr_check" => self.post(
                "login/qrcode/client/login",
                serde_json::json!({ "key": s("key"), "type": 3 }),
            ),

            // 与 NeteaseClient.java:174-184 一致：必须先带上当前 cookie 请求上游
            // logout，让服务端会话真正失效，之后再清本地 jar。反过来就是
            // 「界面显示已退出，但那个 MUSIC_U 在服务端依然有效」。
            "logout" => {
                let r = self.post("logout", Value::Object(Default::default())).unwrap_or_default();
                /*
                 * 清空也要走同一把锁：直接改 raw 会和并发的 merge() 打架，
                 * 结果是「刚退出登录，另一个请求的 Set-Cookie 又把 MUSIC_U 写回去」，
                 * 用户看到的是退出后过一会儿又自动登录了。
                 */
                match self.cookie.lock() {
                    Ok(mut g) => g.raw.clear(),
                    Err(e) => e.into_inner().raw.clear(),
                }
                self.save_cookie();
                if r.is_empty() { Ok(r#"{"code":200}"#.to_string()) } else { Ok(r) }
            }

            "search" => {
                let body = serde_json::json!({
                    "s": s("keywords"),
                    "type": i("type", 1),
                    "limit": i("limit", 30),
                    "offset": i("offset", 0),
                    "total": true,
                });
                let r = self.post("cloudsearch/pc", body)?;
                /*
                 * E-15 + H-4（审查报告，1.3.8）：回落老接口的判据必须与
                 * server.js / NeteaseClient.java **完全同口径** ——
                 *   有 result.songs  **或**  code == 200  → 信任这次云搜索的结果，不回落；
                 *   两者都不成立                            → 才回落 search/get。
                 *
                 * 为什么 code == 200 这一半不能少（H-4 的实质）：
                 * 上游最常见的限流形态是 {"result":{},"code":200} ——
                 * 即 HTTP 与业务码都成功、只是结果为空。
                 *   · Java（NeteaseClient.java）与 Node（server.js）：has=false 但
                 *     code==200 → **不回落** → 前端拿到空结果；
                 *   · 本文件以前只判 has → **回落** → 多打一次 search/get，
                 *     返回一批**不一样**的数据。
                 * 后果就是同一时刻、同一账号、同一关键词，APK/网页版给空结果、
                 * 桌面端给另一批搜索结果；而且限流时多打一次请求
                 * 更容易被二次风控。
                 *
                 * 以前这里注释已经写着「且 code != 200」，但代码只抄了前半句 ——
                 * 注释与实现不符比没注释更危险（下一个人会以为已经修好了）。
                 * 现在把两个量一起算出来，判据写在一行里，注释与代码不可能再漂。
                 */
                let (has, code) = serde_json::from_str::<Value>(&r)
                    .ok()
                    .map(|v| {
                        let has = v.get("result").and_then(|x| x.get("songs")).is_some();
                        /* code 缺失按 200 处理：与 Java 的 j.optInt("code", 200)、
                        Node 的 typeof j.code === 'number' ? j.code : 200 一致。 */
                        let code = v.get("code").and_then(Value::as_i64).unwrap_or(200);
                        (has, code)
                    })
                    /*
                     * 响应根本不是合法 JSON —— 与「code 缺失」是两件事，不能混：
                     *   · code 缺失但 JSON 合法 → 按 200（与 Java 的 optInt 默认值、
                     *     Node 的 typeof 判定一致，见上一段）；
                     *   · 整段不是 JSON → 拿不到任何可用结果，按「既不 has 也不是 200」
                     *     处理 → 走回落老接口，多试一条可能还能给用户结果。
                     * 这里刻意**不**照抄 Java：那边 JSON 解析失败会直接抛异常、
                     * 整条命令失败；而桌面端回落到 search/get 仍有机会成功，
                     * 对用户更有用。差异点写在这里，避免以后有人以为是抄漏了。
                     */
                    .unwrap_or((false, 0));
                if has || code == 200 {
                    return Ok(r);
                }
                let old = self.post(
                    "search/get",
                    serde_json::json!({
                        "s": s("keywords"),
                        "type": i("type", 1),
                        "limit": i("limit", 30),
                        "offset": i("offset", 0),
                        "total": true,
                    }),
                )?;
                Ok(old)
            }

            "song_detail" => {
                // 与 server.js:619 和 NeteaseClient 一致：上游参数名是 `c`，
                // 形如 [{"id":1},{"id":2}]（不是 ids）。ids 必须是非空数字逗号串 ——
                // 传 "abc" 会构造出 [{"id":null}]，既查不到也看不出是谁的错。
                let raw = s("ids");
                let mut items = Vec::new();
                for part in raw.split(',') {
                    let t = part.trim();
                    if t.is_empty() {
                        continue;
                    }
                    if !t.bytes().all(|b| b.is_ascii_digit()) {
                        return Err(i18n::t("song_detail: ids 必须是数字逗号串",
                            "song_detail: ids must be a comma-separated list of numbers").into());
                    }
                    items.push(format!("{{\"id\":{t}}}"));
                }
                if items.is_empty() {
                    return Err(i18n::t("song_detail: ids 不能为空",
                            "song_detail: ids must not be empty").into());
                }
                self.post(
                    "v3/song/detail",
                    serde_json::json!({ "c": format!("[{}]", items.join(",")) }),
                )
            }

            "song_url" => {
                self.post(
                    "song/enhance/player/url/v1",
                    serde_json::json!({
                        "ids": format!("[{}]", s("id")),
                        "level": or_default(&s("level"), "exhigh"),
                        "encodeType": "flac",
                    }),
                )
            }

            "lyric" => self.post(
                "song/lyric",
                serde_json::json!({ "id": s("id"), "tv": -1, "lv": -1, "rv": -1, "kv": -1, "_nmclfl": 1 }),
            ),

            /*
             * 专辑详情 / 歌手详情（1.4.1，歌曲详情面板的数据源）。
             *
             * `v3/song/detail` 返回的 al 对象里只有 id/name/picUrl，**没有**
             * description / publishTime / company —— 简介必须另打这两条接口。
             *
             * id 会被拼进上游 URL 路径，只接受纯数字（与 Java / server.js
             * 同一强度）。post() 里另有 is_safe_upstream_path 兜底，
             * 两处都做是不依赖单一防线。
             */
            "album_detail" => {
                let raw = s("id");
                let aid = raw.trim();
                if aid.is_empty() || !aid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("专辑 id 不合法", "Invalid album id").into());
                }
                self.post(&format!("v1/album/{aid}"), Value::Object(Default::default()))
            }

            "artist_detail" => {
                let raw = s("id");
                let arid = raw.trim();
                if arid.is_empty() || !arid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("歌手 id 不合法", "Invalid artist id").into());
                }
                self.post(&format!("v1/artist/{arid}"), Value::Object(Default::default()))
            }

            "playlist" => self.post(
                "v6/playlist/detail",
                serde_json::json!({ "id": s("id"), "n": 300, "s": 8 }),
            ),

            "playlist_tracks" => {
                // E-16：与 Java:366-383 对齐 —— 上游只取 n=300 条 trackIds，
                // 页内按 offset/limit 取窗口（limit 默认 200，收敛到 1..1000）
                let detail: Value = serde_json::from_str(
                    &self.post("v6/playlist/detail", serde_json::json!({ "id": s("id"), "n": 300, "s": 8 }))?,
                )
                .map_err(|e| {
                    i18n::tf(
                        "歌单详情不是 JSON：{e}",
                        "Playlist detail is not JSON: {e}",
                        &[("e", e.to_string())],
                    )
                })?;
                let all: Vec<i64> = detail
                    .get("playlist")
                    .and_then(|x| x.get("trackIds"))
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|x| x.get("id").and_then(Value::as_i64)).collect())
                    .unwrap_or_default();
                let offset = i("offset", 0).max(0) as usize;
                let limit = i("limit", 200).clamp(1, 1000) as usize;
                let window: Vec<i64> = all.iter().skip(offset).take(limit).copied().collect();
                if window.is_empty() {
                    return Ok(r#"{"code":200,"songs":[]}"#.to_string());
                }
                let ids = window.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(",");
                let body = serde_json::json!({
                    "c": format!("[{}]", window.iter().map(|x| format!("{{\"id\":{x}}}")).collect::<Vec<_>>().join(",")),
                    "ids": format!("[{ids}]"),
                });
                self.post("v3/song/detail", body)
            }

            "toplist" => self.post("toplist", Value::Object(Default::default())),

            "recommend" => {
                // 与 server.js:667 和 NeteaseClient.java:345 一致：
                // 先打推荐歌曲，未登录或上游回 301 时回落到 personalized/newsong
                let r = self.post("v3/discovery/recommend/songs", Value::Object(Default::default()))?;
                if !self.cookie_snapshot().contains("MUSIC_U=") || r.contains("\"code\":301") {
                    return self.post(
                        "personalized/newsong",
                        serde_json::json!({ "limit": 30 }),
                    );
                }
                Ok(r)
            }

            "likelist" => self.post(
                "song/like/get",
                serde_json::json!({ "uid": s("uid") }),
            ),

            // 与 server.js:676 和 NeteaseClient.java:368 一致：走 song/like，
            // 参数是 trackId + userid + like（不是 radio/like，也不是 id）
            "like" => self.post(
                "song/like",
                serde_json::json!({
                    "trackId": s("id"),
                    "userid": s("uid"),
                    "like": p.get("like").and_then(Value::as_bool).unwrap_or(true),
                }),
            ),

            "user_playlist" => self.post(
                "user/playlist",
                serde_json::json!({
                    "uid": s("uid"), "limit": i("limit", 100), "offset": i("offset", 0),
                    "includeVideo": true,
                }),
            ),

            "personalized" => self.post(
                "personalized/playlist",
                serde_json::json!({ "limit": i("limit", 12), "total": true, "n": 1000 }),
            ),

            /*
             * 1.6.0：`search/hot/detail` 已下线（实测 404）。改用
             * `hotsearchlist/get`（参考实现 module/search_hot_detail.js 的路径）。
             * 三端必须一致，checker 的 [B] 段守着。
             */
            "hot_search" => self.post("hotsearchlist/get", Value::Object(Default::default())),

            "heart_mode" => self.post(
                "playmode/intelligence/list",
                serde_json::json!({
                    "songId": s("songId"),
                    "type": "fromPlayOne",
                    "playlistId": or_default(&s("playlistId"), "0"),
                    "startMusicId": or_default(&s("startMusicId"), &s("songId")),
                    "count": i("count", 20),
                }),
            ),

            "simi_song" => self.post(
                "v1/discovery/simiSong",
                serde_json::json!({
                    "songid": s("songId"), "limit": i("limit", 20), "offset": i("offset", 0),
                }),
            ),

            "comment_add" => {
                // 与 server.js:695 一致：id 会拼进上游路径，只允许纯数字；
                // 内容去空白、非空、≤140 字。抛错而不是回 code:-1，
                // 让前端能区分「参数不合法」和「上游失败」。
                //
                // 【M-7 / 1.4.5】三端终于对齐：Android 侧原来零校验，
                // 本版补上了同样的三道。这里用 chars().count()（Unicode 标量数，
                // emoji 算 1），Java 侧对应改成 codePointCount(0, length())
                // —— 不能用 Java 的 String.length()，那是 UTF-16 码元数（emoji 算 2），
                // 会让同一条 140 字评论在两端判定差 1~2 字。
                let cid = s("id");
                if cid.is_empty() || !cid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("comment_add: id 必须是数字",
                            "comment_add: id must be numeric").into());
                }
                let txt = s("content").trim().to_string();
                if txt.is_empty() {
                    return Err(i18n::t("comment_add: 内容不能为空",
                            "comment_add: content must not be empty").into());
                }
                if txt.chars().count() > 140 {
                    return Err(i18n::t("comment_add: 最多 140 字",
                            "comment_add: at most 140 characters").into());
                }
                self.post(
                    "v1/resource/comments/add",
                    serde_json::json!({ "threadId": format!("R_SO_4_{cid}"), "content": txt }),
                )
            }

            "comments" => {
                // id 要拼进上游 URL 路径，只允许纯数字 —— 否则
                // `x/../../../../user/level` 能靠 WHATWG URL 的 .. 归一化跳出白名单。
                let cid = s("id");
                if cid.is_empty() || !cid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("comments: id 必须是数字",
                            "comments: id must be numeric").into());
                }
                let path = format!("v1/resource/comments/R_SO_4_{cid}");
                self.post(
                    &path,
                    serde_json::json!({
                        "rid": cid,
                        "limit": i("limit", 20),
                        "offset": i("offset", 0),
                        "beforeTime": i("before", 0),
                    }),
                )
            }

            /*
             * 1.5.0：一条评论的回复列表（楼层）。
             *
             * ⚠️ 上游 path 是 `resource/comment/floor/get` —— **不带 v1 前缀**。
             * 本机实测其余 6 种写法全部 404（详见 app/js/netease.js 的
             * commentReplies 注释）。三端必须写成一样，别「统一」掉。
             */
            "comment_floor" => {
                let tid = s("threadId");
                let pcid = s("parentCommentId");
                // threadId 形如 R_SO_4_<digits>
                let ok_tid = tid.starts_with("R_SO_4_")
                    && tid.len() > 7
                    && tid[7..].bytes().all(|b| b.is_ascii_digit());
                if !ok_tid {
                    return Err(i18n::t("comment_floor: threadId 不合法",
                            "comment_floor: invalid threadId").into());
                }
                if pcid.is_empty() || !pcid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("comment_floor: parentCommentId 必须是数字",
                            "comment_floor: parentCommentId must be numeric").into());
                }
                let tval = {
                    let v = s("time");
                    let v = if v.is_empty() { "-1".to_string() } else { v };
                    // 允许负号 + 数字（网易云的游标是 -1 或时间戳）
                    let body = v.strip_prefix('-').unwrap_or(&v);
                    if body.is_empty() || !body.bytes().all(|b| b.is_ascii_digit()) {
                        "-1".to_string()
                    } else {
                        v
                    }
                };
                /*
                 * 审查 M-2：limit 不能用 i() 解析。
                 *
                 * 三端公共前端（app/js/netease.js:909）把 limit 序列化成
                 * **字符串** "5" 发过来，而 i() 走 Value::as_i64()，对 JSON
                 * 字符串返回 None → 静默回退 20 → 用户设的自定义每页条数
                 * 永远不生效，且没有任何报错。
                 *
                 * 这里先按字符串取，能 parse 成大于 0 的整数就用，否则回落 20。
                 * 数值型入参（旧的调用方）由 s() 的 Number 分支兼容。
                 */
                let lim = {
                    let raw = s("limit");
                    let t = raw.trim();
                    match t.parse::<i64>() {
                        Ok(n) if n > 0 => n.to_string(),
                        _ => "20".to_string(),
                    }
                };
                self.post(
                    "resource/comment/floor/get",
                    serde_json::json!({
                        "threadId": tid,
                        "parentCommentId": pcid,
                        "limit": lim,
                        "time": tval,
                    }),
                )
            }

            /* 1.5.0：回复某一条评论。与 comment_add 只差一个 commentId。 */
            "comment_reply" => {
                let tid = s("threadId");
                let ok_tid = tid.starts_with("R_SO_4_")
                    && tid.len() > 7
                    && tid[7..].bytes().all(|b| b.is_ascii_digit());
                if !ok_tid {
                    return Err(i18n::t("comment_reply: threadId 不合法",
                            "comment_reply: invalid threadId").into());
                }
                let cid = s("commentId");
                if cid.is_empty() || !cid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("comment_reply: commentId 必须是数字",
                            "comment_reply: commentId must be numeric").into());
                }
                let txt = s("content").trim().to_string();
                if txt.is_empty() {
                    return Err(i18n::t("comment_reply: 内容不能为空",
                            "comment_reply: content must not be empty").into());
                }
                if txt.chars().count() > 140 {
                    return Err(i18n::t("comment_reply: 最多 140 字",
                            "comment_reply: at most 140 characters").into());
                }
                self.post(
                    "v1/resource/comments/reply",
                    serde_json::json!({
                        "threadId": tid, "commentId": cid, "content": txt,
                    }),
                )
            }

            /*
             * 1.5.5：给一条评论点赞 / 取消点赞。
             *
             * 上游 path 是 `v1/comment/like`（本机实测撞出来的）——
             * 注意它与上面 comment_reply 的 `v1/resource/comments/reply`
             * 形状**不一样**。三端必须写成一样，
             * 见 scripts/check-manifest-consistency.js 的 [B] 段。
             *
             * like 只认 "true" / "false" 两个字符串。不用 Value::as_bool()
             * 直接取：前端发的是字符串（与 comment_floor 的 limit 同一套序列化），
             * as_bool() 对 JSON 字符串恒为 None → 每次都当 false →
             * 点「点赞」变成取消点赞，且三端行为各不相同。
             * 与 server.js / NeteaseClient 保持同一套判据。
             */
            "comment_like" => {
                let tid = s("threadId");
                let ok_tid = tid.starts_with("R_SO_4_")
                    && tid.len() > 7
                    && tid[7..].bytes().all(|b| b.is_ascii_digit());
                if !ok_tid {
                    return Err(i18n::t("comment_like: threadId 不合法",
                            "comment_like: invalid threadId").into());
                }
                let cid = s("commentId");
                if cid.is_empty() || !cid.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(i18n::t("comment_like: commentId 必须是数字",
                            "comment_like: commentId must be numeric").into());
                }
                let raw = {
                    let v = s("like");
                    let v = if v.is_empty() { "true".to_string() } else { v };
                    v.trim().to_ascii_lowercase()
                };
                if raw != "true" && raw != "false" {
                    return Err(i18n::t("comment_like: like 只能是 true / false",
                            "comment_like: like must be true or false").into());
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
                 * 两条 self.post 都要写成**字面量**：一致性检查器 [B] 段只认
                 * `.post("字面量")` / `format!("字面量")`，拼成一个变量会让它
                 * 提取不到，等于这条命令的路径比对静默失效。
                 */
                if raw == "true" {
                    self.post(
                        "v1/comment/like",
                        serde_json::json!({
                            "threadId": tid, "commentId": cid,
                        }),
                    )
                } else {
                    self.post(
                        "v1/comment/unlike",
                        serde_json::json!({
                            "threadId": tid, "commentId": cid,
                        }),
                    )
                }
            }

            "personal_fm" => self.post("v1/radio/get", Value::Object(Default::default())),

            /* ================= 1.6.0 新接的读接口 ================= */
            "playlist_catalogue" => self.post("playlist/catalogue", Value::Object(Default::default())),
            "playlist_hot_tags" => self.post("playlist/hottags", Value::Object(Default::default())),

            "playlist_category_list" => self.post(
                "playlist/category/list",
                serde_json::json!({
                    "cat": clamp_cat(&s("cat")),
                    "limit": clamp_i(i("limit", 24), 1, 100),
                    "offset": clamp_i(i("offset", 0), 0, 10000),
                    "newStyle": true,
                }),
            ),

            "top_playlist" => self.post(
                "playlist/list",
                serde_json::json!({
                    "cat": clamp_cat(&s("cat")),
                    "order": if s("order") == "new" { "new" } else { "hot" },
                    "limit": clamp_i(i("limit", 30), 1, 100),
                    "offset": clamp_i(i("offset", 0), 0, 10000),
                    "total": true,
                }),
            ),

            "toplist_detail" => self.post("toplist/detail", Value::Object(Default::default())),
            "homepage_block" => self.post("homepage/block/page", Value::Object(Default::default())),

            "artist_top_song" => self.post(
                "artist/top/song",
                serde_json::json!({ "id": require_id(&s("id"))? }),
            ),

            "artist_songs" => self.post(
                "v1/artist/songs",
                serde_json::json!({
                    "id": require_id(&s("id"))?,
                    "private_cloud": "true",
                    "work_type": 1,
                    "order": if s("order") == "time" { "time" } else { "hot" },
                    "offset": clamp_i(i("offset", 0), 0, 100000),
                    "limit": clamp_i(i("limit", 50), 1, 200),
                }),
            ),

            "artist_albums" => {
                let arid = require_id(&s("id"))?;
                self.post(
                    &format!("artist/albums/{arid}"),
                    serde_json::json!({
                        "limit": clamp_i(i("limit", 30), 1, 100),
                        "offset": clamp_i(i("offset", 0), 0, 10000),
                        "total": true,
                    }),
                )
            }

            "artist_intro" => self.post(
                "artist/introduction",
                serde_json::json!({ "id": require_id(&s("id"))? }),
            ),

            "simi_artist" => self.post(
                "discovery/simiArtist",
                serde_json::json!({ "artistid": require_id(&s("id"))? }),
            ),

            /* ================= 1.6.0 歌单管理（写操作） ================= */
            "playlist_create" => {
                let name = require_text(&s("name"), 40)?;
                let privacy = if s("privacy") == "10" { "10" } else { "0" };
                self.post(
                    "playlist/create",
                    serde_json::json!({ "name": name, "privacy": privacy, "type": "NORMAL" }),
                )
            }

            "playlist_delete" => {
                let pid = require_id(&s("id"))?;
                self.post(
                    "playlist/remove",
                    serde_json::json!({ "ids": format!("[{pid}]") }),
                )
            }

            "playlist_name_update" => {
                let pid = require_id(&s("id"))?;
                let name = require_text(&s("name"), 40)?;
                self.post(
                    "playlist/update/name",
                    serde_json::json!({ "id": pid, "name": name }),
                )
            }

            "playlist_desc_update" => {
                let pid = require_id(&s("id"))?;
                let mut desc = s("desc");
                if desc.chars().count() > 1000 {
                    desc = desc.chars().take(1000).collect();
                }
                self.post(
                    "playlist/desc/update",
                    serde_json::json!({ "id": pid, "desc": desc }),
                )
            }

            "playlist_tracks_op" => {
                let pid = require_id(&s("id"))?;
                let op = if s("op") == "del" { "del" } else { "add" };
                let ids = require_id_list(p.get("ids"))?;
                self.post(
                    "playlist/manipulate/tracks",
                    serde_json::json!({
                        "op": op,
                        "pid": pid,
                        "trackIds": serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into()),
                        "imme": "true",
                    }),
                )
            }

            "playlist_order_update" => {
                let ids = require_id_list(p.get("ids"))?;
                self.post(
                    "playlist/order/update",
                    serde_json::json!({
                        "ids": serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into()),
                    }),
                )
            }

            "playlist_privacy" => {
                let pid = require_id(&s("id"))?;
                let raw = s("private");
                let want_private = raw == "true" || raw == "1";
                /*
                 * H-2：唯一存在的可见性路径是 playlist/update/privacy，
                 * 没有 playlist/update（后者实测 code=404「接口未找到！」）。
                 * 两个方向打同一条 path，只靠 privacy 取值区分：10 私密 / 0 公开。
                 * 三端（server.js / NeteaseClient.java / 这里）必须逐字一致。
                 */
                self.post(
                    "playlist/update/privacy",
                    serde_json::json!({
                        "id": pid,
                        "privacy": if want_private { 10 } else { 0 },
                    }),
                )
            }

            /*
             * 1.4.0 听歌识曲。**必须与 server.js 的 `case 'audio_match'`
             * 和 NeteaseClient 的 `case "audio_match"` 逐字段对齐。**
             *
             * 这条命令曾经在桌面端整条缺席（1.4.0 审查 B-1）：
             * 前端在桌面端走 native 通道（bridge 提供了 netease 方法），
             * 而 Rust 命令表没有这一条 —— 采集 6 秒成功后落到
             * 「未知命令：audio_match」，用户看到一个纯内部错误串。
             * 现在三端都在，checker 的 LOCAL_ONLY 豁免也已删除。
             *
             * 参数校验与两端同严格，理由也一样：这条通道不能变成
             * 任意大 POST 的中转。
             */
            "audio_match" => {
                let b64 = s("rawdata");
                if b64.is_empty() || b64.len() > 65536 {
                    return Err(i18n::t(
                        "识别数据异常（原始指纹为空或过大）",
                        "Invalid audio data (fingerprint is empty or too large)",
                    ).to_string());
                }
                if !b64
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/' || c == b'=')
                {
                    return Err(i18n::t(
                        "识别数据异常（不是合法的音频指纹）",
                        "Invalid audio data (not a valid audio fingerprint)",
                    ).to_string());
                }
                /*
                 * ===== duration 必须**恰好** 6，不是「夹到 1..=15」（1.4.0 审查 N-9）
                 *
                 * 上一版这里是 `i("duration", 6).clamp(1, 15)`，与 Java 的
                 * `if (dur<1) dur=1; if (dur>15) dur=15;`、server.js 的
                 * `clampInt(p.duration, 1, 15, 6)` 三端同语义 —— 三端一致，
                 * 但**一致地放行非法值**。
                 *
                 * 为什么这个「宽容」是错的：`app/js/recognize.js` 文件头把它列为
                 * 第一条实测铁律 —— **上传的 duration 必须与实际取样秒数一致**
                 * （那边恒为 6 秒 / 48000 个 8 kHz 采样）。实测上传 5 秒但给 6 秒
                 * 数据，上游必回 `noMatchReason:10`。
                 *
                 * 前端已经保证了这一点（`duration: SAMPLE_SECONDS`），所以
                 * 服务端这道校验拦的不是前端，而是**任何绕过前端直接调这条命令
                 * 的调用方**（脚本、改过的前端、第三方桥）。对它们放行 5 或 7，
                 * 等于允许构造「必然匹配不上」的请求，而那些请求最终会变成
                 * 用户眼前那句误导性的「没听清，再试一次」。
                 *
                 * 不写 `== 6` 而是显式 range + 相等判断的混合形式没有必要：
                 * 取样秒数是协议常量，不是可调参数。将来真要做 10 秒取样，
                 * 这里和 recognize.js 的 SAMPLE_SECONDS 必须同改（它也会立刻
                 * 变红，正好提醒）。
                 */
                let dur = i("duration", 6);
                if dur != 6 {
                    return Err(i18n::tf(
                        "识别参数异常（取样秒数必须是 6，收到 {n}）",
                        "Invalid identification parameters (sample seconds must be 6, got {n})",
                        &[("n", dur.to_string())],
                    ));
                }
                let sid = s("sessionId");
                /*
                 * sessionId 只是请求 ID（实测上游不校验归属），所以这里守的是
                 * 「它不能是任意串 / 不能为空壳」，不是身份或安全。
                 *
                 * 上一版判据是 `[0-9a-fA-F-]{8,64}`，允许**全是连字符** ——
                 * `'--------'` 能通过（1.4.0 审查 N-9 实测复现）。一个纯连字符的
                 * 请求 ID 在排障时是纯噪音：日志里看不出这是哪个调用方。
                 *
                 * **这里刻意不用标准 UUID 正则**（前缀 8-4-4-4-12），虽然那是最
                 * 干净的写法。原因：老 WebView 没有 `crypto.randomUUID()` 时，
                 * 前端退到 `_fallbackSessionId()`（`app/js/netease.js`），它产出的是
                 * `hex8-hex4-hex4-hex8`（共 27 字符，末段 8 位而不是 12 位）。
                 * 换成标准 UUID 正则会让**所有老设备识曲直接 400** —— 而这类
                 * 设备恰恰是最需要保留兜底通路的那批。
                 *
                 * 所以取「至少含一个十六进制字符」这一档：既挡住纯连字符 /
                 * 纯符号的空壳，又对两种真实前端形态（标准 UUID、老 WebView 兜底）
                 * 都放行。字符集与长度继续与另两端同名判据保持同量级
                 * （8..=64、hex + 连字符），三端不会因为这条各自漂移。
                 */
                if sid.len() < 8 || sid.len() > 64 {
                    return Err(i18n::t("识别会话无效", "Invalid identification session").to_string());
                }
                if !sid
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() || c == b'-')
                {
                    return Err(i18n::t("识别会话无效", "Invalid identification session").to_string());
                }
                /* 上一行的字符集放行了纯连字符；这一行才是真正判「有实质内容」 */
                if !sid.bytes().any(|c| c.is_ascii_hexdigit()) {
                    return Err(i18n::t("识别会话无效", "Invalid identification session").to_string());
                }

                let form = format!(
                    "sessionId={}&algorithmCode=shazam_v2&duration={}&rawdata={}&times=2&decrypt=1",
                    weapi::url_encode(&sid),
                    dur,
                    weapi::url_encode(&b64)
                );
                self.audio_match_post(&form)
            }

            other => Err(i18n::tf("未知命令：{other}", "Unknown command: {other}", &[("other", other.to_string())])),
        }
    }
}

fn or_default(v: &str, d: &str) -> String {
    if v.is_empty() {
        d.to_string()
    } else {
        v.to_string()
    }
}

/* ---------------------------------------------------------------
 * 1.6.0 歌单管理 / 歌手页的参数校验
 *
 * 与 server.js 的 reqNumericId / reqText / reqTrackIds、以及
 * NeteaseClient.java 的 requireId / requireText / requireIdArray
 * **一一对应**。三端判据必须一样，否则同一个错误输入在 APK 里是 400、
 * 在桌面端是另一种提示，排查时对不上。
 *
 * 错误文案走 i18n::t（与文件里其余错误一致），不硬编码中文 ——
 * 这几条 message 会被前端 toast 出来，用户看得见。
 * --------------------------------------------------------------- */

/// 纯数字 id；不合法就报错。长度上限 18 是防 long 溢出（网易云 id 远小于此）。
fn require_id(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    let ok = !t.is_empty()
        && t.len() <= 18
        && t.bytes().all(|b| b.is_ascii_digit());
    if !ok {
        return Err(i18n::t("id 不合法", "Invalid id").to_string());
    }
    Ok(t.to_string())
}

/// 文本字段：去首尾空白后判空、判长（按字符数，不是字节数）
fn require_text(raw: &str, max: usize) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err(i18n::t("此项不能为空", "Required field is empty").to_string());
    }
    if t.chars().count() > max {
        return Err(i18n::tf(
            "最多 {n} 字",
            "At most {n} characters",
            &[("n", max.to_string())],
        ));
    }
    Ok(t.to_string())
}

/// id 列表：接受 JSON 数组或逗号串，去重保序，上限 1000。
fn require_id_list(raw: Option<&Value>) -> Result<Vec<u64>, String> {
    let mut out: Vec<u64> = Vec::new();
    let mut push = |s: &str| -> Result<(), String> {
        let t = s.trim();
        if t.is_empty() {
            return Ok(());
        }
        let ok = t.len() <= 18 && t.bytes().all(|b| b.is_ascii_digit());
        if !ok {
            return Err(i18n::t("列表里有不合法的 id", "Invalid id in list").to_string());
        }
        let n: u64 = t
            .parse()
            .map_err(|_| i18n::t("列表里有不合法的 id", "Invalid id in list").to_string())?;
        if !out.contains(&n) {
            out.push(n);
        }
        Ok(())
    };
    match raw {
        Some(Value::Array(a)) => {
            for v in a {
                let t = match v {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                };
                push(&t)?;
            }
        }
        Some(Value::String(s)) => {
            for part in s.split(',') {
                push(part)?;
            }
        }
        Some(Value::Number(n)) => push(&n.to_string())?,
        _ => {}
    }
    if out.is_empty() {
        return Err(i18n::t("此项不能为空", "Required field is empty").to_string());
    }
    if out.len() > 1000 {
        return Err(i18n::t("一次最多 1000 项", "At most 1000 items").to_string());
    }
    Ok(out)
}

/// 分类名：去空白、限长 40；空则回落「全部」
fn clamp_cat(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return "全部".to_string();
    }
    t.chars().take(40).collect()
}

/// 夹取整数到 [min, max]
fn clamp_i(v: i64, min: i64, max: i64) -> i64 {
    v.max(min).min(max)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upstream_path_whitelist_rejects_traversal() {
        /*
         * D-07（审查报告，1.3.4）：这个测试以前**自己重写了一套判据**，
         * 不调用生产实现，而且口径与生产相反 ——
         * 它要求「全部小写、不许 ? = &」，把合法的大写接口名和查询串判成非法。
         * 后果：删掉生产里的 `..` 检查，这个测试照样绿。
         *
         * 现在直接调 `is_safe_upstream_path`（生产用的同一份实现），
         * 这样改坏生产代码测试一定会红。
         */
        let bad = [
            "",
            "../user/level",
            "v1/user/../../etc/passwd",
            "a%2e%2e/b",
            "a\\b",
            "a#frag",
            "a;drop",
            "中文/路径",
            "a b",
        ];
        for b in bad {
            assert!(
                is_safe_upstream_path(b).is_err(),
                "路径 {b:?} 不该通过白名单"
            );
        }

        let good = [
            "w/nuser/account/get",
            "v3/song/detail",
            "song/enhance/player/url/v1",
            /* 大写是刚需：评论接口的路径就是这个形状 */
            "v1/resource/comments/R_SO_4_123456",
            /* 查询串：Java 侧本来就允许 */
            "v1/search/get?type=1&limit=30",
            /* 点、等号、与号单独出现也要放行 */
            "a.b/c=d&e",
        ];
        for g in good {
            assert!(
                is_safe_upstream_path(g).is_ok(),
                "合法路径 {g:?} 应通过白名单"
            );
        }
    }

    /* ================= CookieJar 合并规则 ================= */

    /*
     * 这几条测的是 1.3.9 重构时**从 post() 里抽出来**的那段规则。
     *
     * 抽出来的理由与 D-07 的教训完全一样：这段逻辑以前散在 post() 内部，
     * 只能靠「跑通一整条命令 + 看登录态对不对」去间接验证 ——
     * 而那种验证在离线 CI 里根本跑不了，所以它一直没被测过。
     * 现在它是纯内存函数，可以直接断言每条规则。
     */

    fn jar(raw: &str) -> CookieJar {
        CookieJar {
            raw: raw.to_string(),
        }
    }

    #[test]
    fn cookie_merge_adds_new_pairs() {
        let mut j = jar("a=1");
        let changed = j.merge(&["b=2".to_string()]);
        assert!(
            changed,
            "新增 cookie 必须报告内容有变化（否则不会落盘，重启就掉登录）"
        );
        assert_eq!(j.raw, "a=1; b=2");
    }

    #[test]
    fn cookie_merge_overwrites_same_key() {
        let mut j = jar("MUSIC_U=old; a=1");
        j.merge(&["MUSIC_U=new".to_string()]);
        /*
         * 断言「覆盖」这件事，用**键值对**而不是整串。
         *
         * 整串断言会把「键的顺序」也一起锁死，而顺序不是契约：
         * 就地替换保序、删了重加换到尾，两种实现都能正确表达「覆盖」。
         * 拿整串去断言，等于让测试规定实现细节，改一次实现就红一次
         * —— 那种测试最后只会被改成「跟实现一样」而失去意义。
         */
        let pairs = j.pairs();
        assert_eq!(
            pairs.iter().filter(|(k, _)| k == "MUSIC_U").count(),
            1,
            "同名只能有一份 —— 并存时拼进请求头会带两个值，上游取哪个不确定"
        );
        assert_eq!(
            pairs
                .iter()
                .find(|(k, _)| k == "MUSIC_U")
                .map(|(_, v)| v.as_str()),
            Some("new"),
            "同名必须被新值覆盖"
        );
        assert!(
            pairs.iter().any(|(k, v)| k == "a" && v == "1"),
            "别的键不能丢"
        );
    }

    /*
     * deleted / null / 空值 = 删除。
     *
     * 网易云退出登录就是用 `Set-Cookie: MUSIC_U=deleted` 表达的。
     * 当成普通值存下来的话，下次启动会以为自己还登录着 ——
     * 用户表现是「退出登录后重启又自动登录了」。
     */
    #[test]
    fn cookie_merge_treats_deleted_null_empty_as_removal() {
        for marker in ["deleted", "DELETED", "null", ""] {
            let mut j = jar("MUSIC_U=abc; a=1");
            j.merge(&[format!("MUSIC_U={marker}")]);
            assert!(
                !j.raw.contains("MUSIC_U"),
                "Set-Cookie: MUSIC_U={marker} 应当删除该键，实际得到 {:?}",
                j.raw
            );
            assert!(j.raw.contains("a=1"), "删一个键不能误伤其他键");
        }
    }

    #[test]
    fn cookie_merge_ignores_attributes_and_empty_keys() {
        let mut j = jar("a=1");
        /* 属性段（Path/Domain/HttpOnly）不能当成 cookie 值存进来 */
        j.merge(&["b=2; Path=/; HttpOnly; Secure".to_string()]);
        assert_eq!(j.raw, "a=1; b=2", "只取第一个分号前的 k=v，属性段必须丢弃");

        let mut j2 = jar("a=1");
        let changed = j2.merge(&["=broken".to_string(), "".to_string()]);
        assert!(!changed, "空 key / 空行不该改动 jar");
        assert_eq!(j2.raw, "a=1");
    }

    #[test]
    fn cookie_merge_reports_unchanged() {
        let mut j = jar("a=1; b=2");
        /* 完全相同的值：不该报告变化，否则每个响应都白写两次盘 */
        assert!(!j.merge(&["a=1".to_string()]), "值没变不该触发落盘");
        assert!(!j.merge(&[]), "空批次不该触发落盘");
    }

    #[test]
    fn cookie_pairs_skips_malformed() {
        /*
         * 存档被外部改坏（手工编辑 / 旧版本残留）时不能整段失效。
         * 解析失败的部分丢掉，能认的继续用 —— 与 server.js 的口径一致。
         */
        let j = jar("a=1; garbage; =nokey; b=2");
        assert_eq!(
            j.pairs(),
            vec![
                ("a".to_string(), "1".to_string()),
                ("b".to_string(), "2".to_string()),
            ]
        );
    }

    /*
     * ===== Client 必须是 Clone + Send + Sync =====
     *
     * 这条不是「顺手写写」的断言：整个 1.3.9 的并发修复依赖它。
     * 如果有人以后给 Client 加一个 Rc 字段、或把 cookie 换成 RefCell，
     * 下面这行会直接编译失败 —— 而它失败的位置正好是「能不能跨线程」
     * 这个语义上，比等到 main.rs 里 pool.execute 报一大串 trait bound 好读得多。
     */
    #[test]
    fn client_is_clone_send_sync() {
        fn assert_traits<T: Clone + Send + Sync + 'static>() {}
        assert_traits::<Client>();
    }
}

#[cfg(test)]
mod audio_match_tests {
    use super::*;

    /*
     * 这组测试守的是「识曲通道的契约」，不是真的采集。
     *
     * 为什么默认 #[ignore]：它要打真实上游（interface.music.163.com），
     * CI 里跑等于给网易的网关增加无谓压力，而且断网就红 ——
     * 那会让「红」失去信息量。本地用 `--ignored` 手动跑。
     */

    /// 上游链路必须真的通（假指纹 → 有 code，而不是连不上）。
    ///
    /// 这条是 B-1 的直接回归测试：1.4.0 时 Rust 根本没有 audio_match，
    /// 前端在桌面端必然拿到「未知命令」。现在至少要做到「请求发得出去」。
    #[test]
    #[ignore]
    fn live_audio_match_reaches_upstream() {
        let dir = std::env::temp_dir().join("ripple_am_test");
        std::fs::create_dir_all(&dir).unwrap();
        let c = Client::new(&dir).expect("client");
        /*
         * rawdata=AAAA 是明显的垃圾指纹。上游一定识别不出歌，
         * 但**必须**返回 200 + 一个 noMatchReason —— 那证明链路通。
         * 反过来若这里 panic，说明 host/path/请求形状哪里错了。
         */
        let form = "sessionId=deadbeef-dead-dead-dead-deaddeafbeef\
                    &algorithmCode=shazam_v2&duration=6&rawdata=AAAA&times=2&decrypt=1";
        let body = c.audio_match_post(&form).expect("识曲上游链路必须通");
        let v: Value = serde_json::from_str(&body).expect("上游必须回 JSON");
        assert_eq!(
            v.get("code").and_then(Value::as_i64),
            Some(200),
            "上游 code 应为 200，实际 body={body}"
        );
        println!("upstream ok: {}", &body[..body.len().min(240)]);
    }

    /// 参数校验：与 Java / server.js 同严格（这是三端一致的一部分）。
    #[test]
    fn audio_match_rejects_bad_params() {
        let dir = std::env::temp_dir().join("ripple_am_test2");
        std::fs::create_dir_all(&dir).unwrap();
        let c = Client::new(&dir).expect("client");

        /* 空指纹 */
        let e = c
            .call(
                "audio_match",
                &serde_json::json!({ "rawdata": "", "sessionId": "aabbccdd" }),
            )
            .unwrap_err();
        assert!(e.contains("指纹") || e.contains("audio data"), "实际：{e}");

        /* 非 base64 字符集 */
        let e = c
            .call(
                "audio_match",
                &serde_json::json!({ "rawdata": "abc$def", "sessionId": "aabbccdd" }),
            )
            .unwrap_err();
        assert!(e.contains("指纹") || e.contains("audio data"), "实际：{e}");

        /* sessionId 太短 */
        let e = c
            .call(
                "audio_match",
                &serde_json::json!({ "rawdata": "AAAA", "sessionId": "ab" }),
            )
            .unwrap_err();
        assert!(e.contains("会话") || e.contains("session"), "实际：{e}");

        /* sessionId 含非法字符 */
        let e = c
            .call(
                "audio_match",
                &serde_json::json!({ "rawdata": "AAAA", "sessionId": "zzzzzzzzzz" }),
            )
            .unwrap_err();
        assert!(e.contains("会话") || e.contains("session"), "实际：{e}");

        /*
         * 纯连字符：旧正则 `[0-9a-fA-F-]{8,64}` 会放行（N-9 实测复现）。
         * 它不构成安全风险，但让日志里的请求 ID 完全失去区分度 ——
         * 排障时看到一排 `--------` 等于没有 ID。现在必须被拒。
         */
        let e = c
            .call(
                "audio_match",
                &serde_json::json!({ "rawdata": "AAAA", "sessionId": "--------" }),
            )
            .unwrap_err();
        assert!(e.contains("会话") || e.contains("session"), "实际：{e}");

        /*
         * 但**两种真实前端形态都必须继续放行** —— 收紧判据不能顺手把
         * 老 WebView 的兜底通路打死（那样老设备识曲会直接 400）。
         * 判据只看「格式是否合法」，所以这里断言「不是格式错误」而不是
         * 「成功」：真发请求会打上游，这条用例不联网。
         */
        for ok_sid in [
            /* crypto.randomUUID() 标准形态 */
            "deadbeef-dead-4ead-8ead-deadbeefdead",
            /* _fallbackSessionId() 形态：hex8-hex4-hex4-hex8，共 27 字符 */
            "1a2b3c4d-1a2b-1a2b-1a2b3c4d",
        ] {
            let r = c.call(
                "audio_match",
                &serde_json::json!({ "rawdata": "AAAA", "sessionId": ok_sid, "duration": 6 }),
            );
            /* 只看它有没有被**参数校验**拦下：真实网络错误是另一码事 */
            if let Err(e) = r {
                assert!(
                    !(e.contains("会话") || e.contains("session")),
                    "合法的 sessionId {ok_sid:?} 被误判为非法：{e}"
                );
            }
        }
    }

    /*
     * ===== N-5（1.4.0 审查）：响应体读取上限 =====
     *
     * 这组测试存在的唯一理由：`read_body_capped` 的判据在**真实网络**下
     * 几乎不可能被触发（正常响应几十 KB，撞不到 8 MB），所以它只能靠
     * 喂人造数据来守。泛型 `R: Read` 就是为了这件事才写的 —— 见函数文档。
     */

    /// 刚好 8 MB 必须**通过**，8 MB + 1 字节必须被拒。
    ///
    /// 这条同时钉住两件事：
    ///   ① 上限常量不能被悄悄改大（比如有人嫌「8 MB 太小」调成 64 MB）；
    ///   ② 比较方向不能写成 `>=` 或 `>` 之后又搞错边界 —— 实现里是
    ///      `out.len() + n > MAX`，所以「刚好等于上限」是合法的。
    ///      如果把实现改成 `>=`，本用例会红。
    #[test]
    fn read_body_capped_enforces_8mb_limit() {
        use std::io::Cursor;

        /* ① 刚好 8 MB：必须成功，且长度分毫不差 */
        let exact = vec![b'x'; MAX_RESPONSE_BYTES];
        let got =
            read_body_capped(Cursor::new(exact.clone())).expect("刚好 8 MB 属于合法响应，不该被拒");
        assert_eq!(got.len(), MAX_RESPONSE_BYTES, "边界处的字节数被改了");

        /* ② 8 MB + 1：必须拒，且报的是「过大」而不是别的 */
        let over = vec![b'x'; MAX_RESPONSE_BYTES + 1];
        let e = read_body_capped(Cursor::new(over)).unwrap_err();
        assert!(
            e.contains("过大") || e.contains("too large"),
            "超限应报「响应体过大」，实际：{e}"
        );

        /*
         * ③ 远小于上限的正常响应原样返回 —— 防「为了加限制把正常路径弄坏」。
         * 顺带覆盖一次 UTF-8 解码：中文字符是多字节的，按字节累加容易在
         * 边界上切坏字符。
         */
        let json = r#"{"code":200,"msg":"ok 正常响应"}"#;
        assert_eq!(
            read_body_capped(Cursor::new(json.as_bytes().to_vec())).unwrap(),
            json
        );
    }

    /// 读的过程中出错必须转成 Err，而不是 panic / 静默返回半截。
    #[test]
    fn read_body_capped_propagates_read_error() {
        use std::io::{Error, ErrorKind, Read};

        /// 读三次就报错的假 reader —— 模拟「连到一半连接被重置」。
        struct Flaky {
            left: u8,
        }
        impl Read for Flaky {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.left == 0 {
                    return Err(Error::new(ErrorKind::ConnectionReset, "reset"));
                }
                self.left -= 1;
                let n = buf.len().min(1024);
                for b in &mut buf[..n] {
                    *b = b'a';
                }
                Ok(n)
            }
        }

        let e = read_body_capped(Flaky { left: 3 }).unwrap_err();
        assert!(
            e.contains("读取响应失败") || e.contains("Failed to read response"),
            "读错误应被转成可读的 Err，实际：{e}"
        );
    }

    /// 非法 UTF-8 必须报错 —— 不能因为加了字节上限就顺手放宽编码假设。
    #[test]
    fn read_body_capped_rejects_invalid_utf8() {
        use std::io::Cursor;
        /* 0xFF 在 UTF-8 里是非法起始字节 */
        let e = read_body_capped(Cursor::new(vec![0xFFu8, 0xFE, 0x00])).unwrap_err();
        assert!(
            e.contains("UTF-8") || e.contains("utf"),
            "非法 UTF-8 应被拒，实际：{e}"
        );
    }

    /*
     * ===== N-9（1.4.0 审查）：duration 必须恰好 6 =====
     *
     * 上一版是 `clamp(1, 15)`，于是 5 / 7 / 15 全放行。前端恒发 6，
     * 所以这条判据只能靠直接调 call() 来守 —— 那正是「绕过前端的调用方」
     * 这个真实攻击面的形状。
     */
    #[test]
    fn audio_match_requires_duration_exactly_6() {
        let dir = std::env::temp_dir().join("ripple_am_test_dur");
        std::fs::create_dir_all(&dir).unwrap();
        let c = Client::new(&dir).expect("client");

        /* 5 / 7 / 1 / 15 —— 每一个以前都能穿过 clamp，现在都必须被拒 */
        for bad in [5i64, 7, 1, 15, 0] {
            let e = c
                .call(
                    "audio_match",
                    &serde_json::json!({
                        "rawdata": "AAAA",
                        "sessionId": "aabbccdd",
                        "duration": bad
                    }),
                )
                .unwrap_err();
            assert!(
                e.contains("取样秒数") || e.contains("sample seconds"),
                "duration={bad} 应被判非法，实际：{e}"
            );
        }
    }

    /// 这条通道**不能**带 Cookie —— 与 post() 最重要的差别，也是最容易被
    /// 「顺手补上」的地方。这里断言实现里根本没有设置 Cookie 头。
    #[test]
    fn audio_match_post_sends_no_cookie() {
        let src = include_str!("netease.rs");
        let start = src
            .find("fn audio_match_post")
            .expect("找不到 audio_match_post");
        let end = src[start..]
            .find(
                "
    fn ",
            )
            .map(|i| start + i)
            .unwrap_or(src.len());
        let body = &src[start..end];
        assert!(
            !body.contains(".header(\"Cookie\""),
            "audio_match_post 不得设置 Cookie 头（会把登录态送给第三方网关）"
        );
    }
}
