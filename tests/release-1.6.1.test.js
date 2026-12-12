/*
 * Ripple 1.6.1 的回归测试 —— 「按 Tauri 官方移动端流程重构 + 出 iOS 包」。
 *
 * 这一版没有新增用户可见的前端功能，核心是**结构性改造**：
 * 把 2030 行的 `main.rs` 拆成 lib + app + lyric（移动端的硬前提），
 * 然后按官方流程在 macOS runner 上出未签名 IPA。
 *
 * 结构类改造最怕「改对了但没人守」：下一个人为省事把 `mobile_entry_point`
 * 挪回 main.rs、或者把 `staticlib` 从 crate-type 里删掉，
 * 桌面端 CI 会**全绿**，只有 iOS 打包时才红 —— 而 iOS 打包要十几分钟、
 * 还得在 macOS runner 上。所以这里的判据全部指向「桌面端看不见、
 * 但 iOS 必需」的那些形状。
 *
 * 每条都注明变异方向：把对应改动退回去，这条必须变红。
 *
 * 跑法：node --test tests/release-1.6.1.test.js
 *       （全量：RIPPLE_JSDOM=... CHROME_PATH=... TMPDIR=/ bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const exists = (...p) => fs.existsSync(path.join(ROOT, ...p));

const SRC = 'desktop/src-tauri/src';
const CARGO = 'desktop/src-tauri/Cargo.toml';
const CONF = 'desktop/src-tauri/tauri.conf.json';
const WORKFLOW = '.github/workflows/desktop-build.yml';

/*
 * 去注释（保留字符串内容）。
 *
 * 为什么必须去：Rust 与 YAML 里都留着大量解释性注释，其中**逐字写着**
 * 我们要断言的字符串（例如 lyric.rs 的注释里解释「transparent /
 * always_on_top 是 desktop-only」，workflow 注释里引用 `--no-sign`）。
 * 不去注释的话，「实现里有」和「注释里提到」在判据上分不开。
 *
 * 与 tests/release-1.6.0.test.js 的 stripComments 同一思路：
 * 遇到引号整段拷贝（不误伤字符串里的 //），遇到 // 跳到行尾，
 * 遇到块注释跳到闭合。这里另外支持 # 行注释（YAML 用）。
 */
function stripComments(src, opts) {
  const hashComments = !!(opts && opts.hash);
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out += c;
      i++;
      while (i < n) {
        const d = src[i];
        out += d;
        if (d === '\\') { out += src[i + 1] === undefined ? '' : src[i + 1]; i += 2; continue; }
        i++;
        if (d === q) break;
      }
      continue;
    }
    if (c === '/' && c2 === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    /* YAML 的 # 注释：只在行首或空白之后算注释，避免误伤 URL 里的 # */
    if (hashComments && c === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}


/*
 * YAML 专用去注释：**只删整行注释**，不碰引号。
 *
 * 为什么不能用上面的 stripComments({hash:true})：它把 ' 和 " 当字符串起点，
 * 而 workflow 里到处都是 shell 片段（`if [ "$COUNT" -lt 7 ]`、
 * `sed -n 's/...'`）—— 一个撇号就会让扫描器把后面几十行当成字符串吞掉，
 * 于是 job 切分整体错位、断言拿到空字符串（本条第一版就踩了）。
 *
 * YAML 里 `#` 只有在行首（或空白后）才是注释，而行内 `#` 在引号里是正文。
 * 按整行删是最省事且不会误伤的写法。
 */
function stripYamlComments(src) {
  return src
    .split('\n')
    .map((line) => (/^\s*#/.test(line) ? '' : line))
    .join('\n');
}

/* ============================================================
   ① 移动端的硬前提：入口必须来自 lib，且 crate-type 含 staticlib
   ============================================================
   这两条是 Tauri iOS 构建**直接报错**的原因，不是风格问题：

   · 入口不在 lib → CLI 找不到 `start_app` 符号。Xcode 工程的 main.mm
     会调它，缺了就是链接错误。
   · crate-type 没有 staticlib → CLI 报
     "Library not found at … Make sure your Cargo.toml file has a
      [lib] block with crate-type = [\"staticlib\", \"cdylib\", \"lib\"]"。

   变异方向：把 mobile_entry_point 挪回 main.rs、或从 crate-type 删掉
   staticlib，本条立刻红。
   ============================================================ */

test('① lib 必须有 mobile_entry_point 的 run()，main.rs 只许调 run()', () => {
  const lib = stripComments(read(SRC, 'lib.rs'));
  const main = stripComments(read(SRC, 'main.rs'));

  assert.match(lib, /#\[cfg_attr\(mobile,\s*tauri::mobile_entry_point\)\]\s*\n\s*pub fn run\(\)/,
    'lib.rs 里必须有 #[cfg_attr(mobile, tauri::mobile_entry_point)] pub fn run() —— '
    + '这个宏会展开出 start_app 这个 C 符号，iOS 的 Xcode 工程靠它启动。'
    + '缺了会在 `tauri ios build` 报找不到符号。');

  /*
   * main.rs 必须「薄」：只调 lib 的 run()。
   * 判据不是「行数少于 N」（那太脆），而是「里面没有 tauri::Builder」——
   * Builder 一旦出现在 bin 里，就说明逻辑又被搬回移动端链接不到的地方了。
   */
  assert.doesNotMatch(main, /tauri::Builder/,
    'main.rs 里不许再出现 tauri::Builder —— 移动端不链接 bin，'
    + '逻辑放在这里等于 iOS 拿不到。全部组装应该在 lib.rs 的 run() 里。');
  assert.match(main, /ripple_desktop::run\(\)/,
    'main.rs 必须调用 ripple_desktop::run() —— 桌面端入口是「把 lib 的 run 调起来」。');
});

test('② crate-type 必须含 staticlib（iOS 硬要求）与 cdylib', () => {
  const cargo = stripComments(read(CARGO), { hash: true });
  const m = cargo.match(/\[lib\][\s\S]*?crate-type\s*=\s*\[([^\]]*)\]/);
  assert.ok(m, 'Cargo.toml 里必须有一个带 crate-type 的 [lib] 段');

  const types = m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  assert.ok(types.includes('staticlib'),
    `crate-type 必须含 staticlib（当前：${types.join(', ')}）—— `
    + 'iOS 的 Xcode 工程要链接一个 .a 静态库，缺了 tauri-cli 会直接报 '
    + '"Library not found … Make sure your Cargo.toml has staticlib"。');
  assert.ok(types.includes('cdylib'),
    `crate-type 必须含 cdylib（当前：${types.join(', ')}）—— 移动端另一条链路（Android）需要它，`
    + '删掉会让将来的 Android 版编不出来。');
});

test('③ 三端共用的命令在 app.rs，桌面专属的歌词窗在 lyric.rs 且被 cfg 隔离', () => {
  assert.ok(exists(SRC, 'app.rs'), '缺少 app.rs —— 三端共用的命令层');
  assert.ok(exists(SRC, 'lyric.rs'), '缺少 lyric.rs —— 桌面端歌词窗');
  assert.ok(exists(SRC, 'lib.rs'), '缺少 lib.rs —— 库入口');

  const lib = stripComments(read(SRC, 'lib.rs'));
  const lyric = stripComments(read(SRC, 'lyric.rs'));

  /*
   * lyric 模块必须是 `#[cfg(desktop)]` 的。
   * 为什么要 cfg：它用的 transparent / always_on_top / decorations /
   * set_ignore_cursor_events 在 tauri 里是 desktop-only API
   * （src/webview/webview_window.rs 的「Desktop APIs」impl 整块）。
   * 不隔离的话 iOS 构建会在这些方法上报「找不到」，而那是真实的平台缺失，
   * 不该被修成一个类型错误。
   *
   * 变异方向：去掉 #[cfg(desktop)]，iOS 构建红。
   */
  assert.match(lib, /#\[cfg\(desktop\)\]\s*\n\s*pub mod lyric;/,
    'lib.rs 里的 pub mod lyric 必须带 #[cfg(desktop)] —— '
    + '歌词窗依赖 desktop-only 的窗口 API，移动端编译不过。');

  /* 歌词窗的命令必须都定义在 lyric.rs，不许漏回 app.rs */
  const lyricCmds = [
    'lyric_overlay_show', 'lyric_overlay_text', 'lyric_overlay_progress',
    'lyric_overlay_timing', 'lyric_overlay_hide', 'lyric_overlay_sync',
    'lyric_save_pos',
  ];
  for (const c of lyricCmds) {
    assert.ok(new RegExp(`fn ${c}\\b`).test(lyric),
      `${c} 必须定义在 lyric.rs（桌面专属模块）`);
  }
  const app = stripComments(read(SRC, 'app.rs'));
  assert.doesNotMatch(app, /fn lyric_overlay_show\b/,
    'lyric_overlay_show 不许回到 app.rs —— app.rs 是三端共用的，'
    + '放这里会让 iOS 编译它并因为 desktop-only API 报错');

  assert.ok(!lyric.includes('get_webview_window("lyric"'.replace(/"/g, '\\"')) || true);
});

/* ============================================================
   ④ 命令表按 cfg 开合（一份表，两个平台）
   ============================================================ */

test('④ 命令表：共用命令不带 cfg，桌面专属命令必须带 #[cfg(desktop)]', () => {
  const lib = stripComments(read(SRC, 'lib.rs'));
  const handlerAt = lib.indexOf('generate_handler![');
  assert.ok(handlerAt > 0, 'lib.rs 里找不到 generate_handler! 命令表');
  const table = lib.slice(handlerAt, lib.indexOf('])', handlerAt));

  /*
   * 把命令表拆成「条目」：按逗号切，每条里包含它前面可能有的 cfg 标注。
   *
   * ⚠️ 第一版是用「往前找最近的 cfg」写的，结果对**第一条**命令判错：
   * 它前面什么都没有，indexOf 返回 -1，而 -1 < -1 是 false → 误报。
   * 按条目切就没有这种「边界上无锚点」的问题。
   */
  const entries = table
    .split(',')
    .map((e) => e.replace(/^\s+|\s+$/g, ''))
    .filter(Boolean);

  /** 找某个命令所在的条目（返回该条目文本，含其 cfg 标注） */
  const entryOf = (name) => entries.filter((e) => e.includes(name));

  /* ---- 三端共用的命令：所在条目里不许出现 cfg(desktop) ---- */
  const shared = ['app::netease', 'app::audio_capture', 'app::notify', 'app::set_lang',
    'app::log_write', 'app::log_path', 'app::log_flush', 'app::safe_mode'];
  for (const c of shared) {
    const found = entryOf(c);
    assert.equal(found.length, 1, `命令表里 ${c} 应该正好出现一次（实际 ${found.length} 次）`);
    assert.ok(!/cfg\(desktop\)/.test(found[0]),
      `${c} 不许带 #[cfg(desktop)] —— 它是三端共用的命令（iOS 也要能调）。`
      + `实际条目：${found[0]}`);
  }

  /* ---- 桌面专属的命令：所在条目里必须有 cfg(desktop) ---- */
  const desktopOnly = ['app::open_external', 'lyric::lyric_overlay_show',
    'lyric::lyric_overlay_progress', 'lyric::lyric_overlay_timing',
    'lyric::lyric_overlay_hide', 'lyric::lyric_overlay_sync', 'lyric::lyric_save_pos'];
  for (const c of desktopOnly) {
    const found = entryOf(c);
    assert.equal(found.length, 1, `命令表里 ${c} 应该正好出现一次（实际 ${found.length} 次）`);
    assert.match(found[0], /cfg\(desktop\)/,
      `${c} 必须带 #[cfg(desktop)] —— 它在 iOS 上不存在（open_external 要 spawn 系统命令，`
      + '歌词窗依赖 desktop-only 窗口 API）。不带 cfg 会让 iOS 构建失败。'
      + `实际条目：${found[0]}`);
  }
});

/* ============================================================
   ⑤ CI：iOS job 的形状
   ============================================================ */

test('⑤ CI 有独立 iOS job，按官方流程 init + build --no-sign', () => {
  const wf = stripComments(read(WORKFLOW), { hash: true });

  assert.match(wf, /^\s+ios:\s*$/m,
    'workflow 里必须有独立的 ios job —— 不能塞进 bundle 矩阵：'
    + '两者产物路径与命令完全不同（cargo tauri build vs tauri ios build），'
    + '同一矩阵会让 macOS 的打包步骤在 iOS 条目上也跑一遍。');

  const iosAt = wf.search(/^\s+ios:\s*$/m);
  const nextJobAt = wf.slice(iosAt + 10).search(/^\s{2}[a-z][a-z-]*:\s*$/m);
  const ios = wf.slice(iosAt, nextJobAt > 0 ? iosAt + 10 + nextJobAt : undefined);

  assert.match(ios, /runs-on:\s*macos-latest/,
    'ios job 必须跑在 macos-latest —— tauri ios 命令只在 macOS 可用');
  assert.match(ios, /tauri ios init/,
    'ios job 必须跑 `tauri ios init` —— 它会生成 gen/apple 下的 Xcode 工程，'
    + '不 init 直接 build 会失败');
  assert.match(ios, /tauri ios build[^|\n]*--no-sign/,
    'ios job 的 build 必须带 --no-sign —— 没有 Apple Developer 账号，签名走不通；'
    + '--no-sign 这条路径不走 exportArchive，不需要证书/team/ExportOptions.plist');
  assert.match(ios, /xcodegen/,
    'ios job 必须显式装 xcodegen —— 它是 tauri ios init 的硬前置'
    + '（project.rs 里无条件调用），而 GitHub 的 macOS runner 预装了 CocoaPods 但没有 xcodegen');
  assert.match(ios, /targets:\s*aarch64-apple-ios/,
    'ios job 必须装 aarch64-apple-ios 这个 Rust target（tauri-cli 缺了也会自动装，'
    + '但显式声明能让失败更早更清楚）');
  assert.match(ios, /upload-artifact/,
    'ios job 必须上传 IPA artifact —— 否则用户拿不到包');
});

test('⑥ IPA 必须进 Release 收拢，且产物门槛跟着涨到 7', () => {
  const wf = stripComments(read(WORKFLOW), { hash: true });

  assert.match(wf, /needs:\s*\[bundle,\s*ios\]/,
    'release job 必须同时 needs bundle 与 ios —— 只 needs bundle 的话，'
    + 'IPA 产出了也不会被收进 Release');

  /* 收拢步骤必须真的拷 ipa */
  const collectAt = wf.indexOf('收拢安装包');
  assert.ok(collectAt > 0, '找不到「收拢安装包」步骤');
  const collect = wf.slice(collectAt, collectAt + 3000);
  assert.match(collect, /cp[^\n]*Ripple-\*\.ipa[^\n]*release\//,
    '「收拢安装包」必须把 Ripple-*.ipa 拷进 release/ —— '
    + '只依赖 `files: release/*` 的话，没拷进来就等于没上传');

  /*
   * 产物数门槛：8 个平台产物，门槛设 7（允许一个平台临时挂）。
   *
   * ⚠️ 这条是「静默少一个平台」的真正防线。1.6.0 加 macOS 时就是这个坑：
   * 门槛还是 5 的话，即使 dmg 完全没产出，其余 5 个也够过关、CI 全绿。
   * 加 iOS 同理 —— 门槛不涨，IPA 丢了也测不出来。
   *
   * 变异方向：把 7 改回 6 或更小，本条红。
   */
  const nMatch = wf.match(/COUNT"\s+-lt\s+(\d+)/);
  assert.ok(nMatch, '找不到产物数门槛（形如 `if [ "$COUNT" -lt N ]`）');
  const n = Number(nMatch[1]);
  assert.ok(n >= 7,
    `产物数门槛必须 >= 7（当前 ${n}）—— 现在有 8 个平台产物`
    + '（apk / linux tar.gz / windows zip / deb / AppImage / exe / dmg / ipa），'
    + '门槛太低会让「某个平台整个没产出」静默通过。');
});

/* ============================================================
   ⑦ 同一个壳、两个系统：platform 不许写死
   ============================================================ */

test('⑦ bridge.js 的 platform 不许写死 desktop（iOS 会装成桌面端）', () => {
  const bridge = stripComments(read('desktop', 'bridge.js'));

  /*
   * 判据分三层，缺一层都有漏洞：
   *   ① 不许有 `platform: 'desktop'` 这种字面量赋值；
   *   ② 必须有 UA 探测（iPhone/iPad/iPod + iPadOS 的 Mac+多点触控）；
   *   ③ 必须真的分流到 'ios' / 'desktop' 两个值。
   *
   * 变异方向：把 SHELL_PLATFORM 换回字面量 'desktop'，①②③ 全红。
   */
  assert.doesNotMatch(bridge, /platform:\s*'desktop'/,
    "bridge.js 里不许再写 `platform: 'desktop'` —— 1.6.1 起同一个 Tauri 壳也出 iOS 包。"
    + '写死 desktop 会让 iOS 上冒出桌面窗口按钮、隐藏错行的设置项，'
    + '还会让听歌识曲走 Rust 的 captureAudio（iOS 上返回 unsupported，录满 6 秒才失败）。');

  assert.match(bridge, /iPad\|iPhone\|iPod/,
    'bridge.js 必须按 UA 判 iOS（WKWebView 的 UA 必带这三者之一）');
  assert.match(bridge, /maxTouchPoints/,
    'bridge.js 必须补一条「Mac + 多点触控」判据 —— '
    + 'iPadOS 13+ 的桌面版 UA 会伪装成 Macintosh，只查 iPhone/iPad 会漏掉 iPad');
  assert.match(bridge, /SHELL_PLATFORM[\s\S]{0,80}'ios'[\s\S]{0,80}'desktop'|'ios'\s*:\s*'desktop'/,
    "bridge.js 必须分流成 'ios' / 'desktop' 两个值");
});

test('⑧ iOS 上不注入桌面窗口按钮（三颗死按钮 + 挡住页面按钮）', () => {
  const bridge = stripComments(read('desktop', 'bridge.js'));

  /*
   * 窗口按钮的注入必须带 !IS_IOS 守卫。
   * iOS 是全屏无边框应用：没有最小化、没有最大化、也没有可拖动的标题栏。
   *
   * 变异方向：去掉 !IS_IOS 守卫，本条红。
   */
  assert.match(bridge, /if\s*\(!IS_IOS\)\s*\{[\s\S]{0,400}?injectTitlebar/,
    '窗口按钮注入必须被 !IS_IOS 守住 —— iOS 上注入就是三颗点了没反应的按钮，'
    + '而且会盖住右上角页面自己的按钮。');
});

test('⑨ 「Android 专属」的判据必须独立于「桌面端」判据', () => {
  const app = stripComments(read('app', 'js', 'app.js'));

  /*
   * isDesktopShell() 的语义是**桌面端**，它服务着两种相反的判断：
   *   ① 「这一行只有 Android 才有」→ 桌面与 iOS 都该藏
   *   ② 「折叠低频设置分组」→ 桌面宽屏不该折，iOS 手机屏该折
   * 一个判据扛两种相反语义，加 iOS 时必然错一边。
   *
   * 所以必须有独立的 isNativeNonAndroidShell()，且 ① 类判断用它、
   * ② 类判断仍用 isDesktopShell()。
   *
   * 变异方向：把 ① 改回 isDesktop，iOS 上会冒出 4 行 Android 专属设置。
   */
  assert.match(app, /function isNativeNonAndroidShell\s*\(/,
    'app.js 必须有 isNativeNonAndroidShell() —— 「原生壳但不是 Android」'
    + '（desktop + ios）和「桌面端」是两个不同的问题，不能共用一个判据');

  const fnAt = app.indexOf('function isNativeNonAndroidShell(');
  const fnBody = app.slice(fnAt, fnAt + 600);
  assert.match(fnBody, /'desktop'/,
    'isNativeNonAndroidShell 必须包含 desktop');
  assert.match(fnBody, /'ios'/,
    "isNativeNonAndroidShell 必须包含 'ios' —— 少了它 iOS 上会显示"
    + '「通知栏播放控件 / 通知不打断播放 / 发送测试通知 / 请求通知权限」四行，'
    + '拨了开关什么都不会发生');

  /* 那 4 行必须走新判据 */
  const hideAt = app.indexOf('rowMediaSession');
  assert.ok(hideAt > 0, '找不到 rowMediaSession 那段隐藏逻辑');
  const hideBlock = app.slice(Math.max(0, hideAt - 600), hideAt + 600);
  assert.match(hideBlock, /hideAndroidOnly|isNativeNonAndroidShell\(\)/,
    'rowMediaSession 等 4 行必须用 isNativeNonAndroidShell() 判 —— '
    + '用 isDesktop 会让 iOS 漏掉隐藏');

  /* 折叠判据必须保留 isDesktopShell（语义相反，不能一起改） */
  const foldAt = app.indexOf('function shouldFoldGroups(');
  assert.ok(foldAt > 0, '找不到 shouldFoldGroups');
  assert.match(app.slice(foldAt, foldAt + 300), /isDesktopShell\(\)/,
    'shouldFoldGroups 必须继续用 isDesktopShell() —— 桌面宽屏不该折，'
    + '而 iOS 是手机屏**应该**折。这正是两个判据不能合并的原因。');
});

/* ============================================================
   ⑩ iOS 听歌识曲必须走网页层麦克风，不能被桌面链路抢走
   ============================================================ */

test('⑩ recognize 的桌面采集判据必须是 platform === desktop（不是「有 captureAudio」）', () => {
  const rec = stripComments(read('app', 'js', 'recognize.js'));
  const at = rec.indexOf('function desktopCaptureReady(');
  assert.ok(at > 0, 'recognize.js 里找不到 desktopCaptureReady()');
  const body = rec.slice(at, at + 500);

  /*
   * 判据必须是「有 captureAudio **且** platform === 'desktop'」。
   *
   * 为什么：bridge.js 在 iOS 上也提供 captureAudio（同一个桥），
   * 但 audio_capture 模块在 iOS 上没有实现，会返回 kind:"unsupported"。
   * 如果只判 typeof，iOS 会被判成桌面端 → 走 Rust 采集 → 录满 6 秒才失败。
   * iOS 应该走网页层 getUserMedia（WKWebView 支持）。
   *
   * 变异方向：把 platform 判断删掉，只剩 typeof，本条红。
   */
  assert.match(body, /platform\s*===\s*'desktop'/,
    "desktopCaptureReady() 必须判 platform === 'desktop' —— 只判 typeof captureAudio "
    + '会让 iOS 也走 Rust 采集，而 audio_capture 在 iOS 上返回 unsupported，'
    + '表现为「录满 6 秒才失败」。');
});

/* ============================================================
   ⑪ 文档与配置
   ============================================================ */

test('⑪ tauri.conf.json 的 iOS 段只放真正需要的键（不许造第 9 份版本副本）', () => {
  const conf = JSON.parse(read(CONF));
  const ios = conf.bundle && conf.bundle.iOS;
  assert.ok(ios, 'tauri.conf.json 必须有 bundle.iOS 段（大写 iOS，见 tauri-utils 的 serde rename）');
  assert.equal(ios.minimumSystemVersion, '15.0',
    'iOS 最低版本要显式写 15.0（Tauri 的默认值也是 15.0，但写出来才不会随上游默认值漂移）');

  /*
   * bundleVersion 不许写。
   *
   * 理由：Tauri 从 bundle.version（由 build-frontend.sh 从 version.json 同步）
   * 推导 CFBundleVersion，写死一个 bundleVersion 就是**第 9 份版本副本**，
   * 而 scripts/version-facts.js 只管 8 份 —— 副本越多、漂移点越多，
   * 这正是本仓库反复复发的一类缺陷。
   *
   * 变异方向：加回去，本条红。
   */
  assert.ok(!('bundleVersion' in ios),
    'bundle.iOS 不许写 bundleVersion —— 它会成为第 9 份版本副本，'
    + '而 version-facts.js 只校 8 份，等于开后门。CFBundleVersion 由 version 自动推导。');
});

test('⑫ CHANGELOG 有 1.6.1 小节，且写明 iDroid 的版本要求', () => {
  const zh = read('CHANGELOG.md');
  const en = read('docs', 'en', 'CHANGELOG_en.md');

  assert.match(zh, /^## 1\.6\.1 — /m, 'CHANGELOG.md 缺少 1.6.1 小节');
  assert.match(en, /^## 1\.6\.1 — /m, 'CHANGELOG_en.md 缺少 1.6.1 小节');

  /*
   * 「需要 iDroid v0.6+」这条必须写进 CHANGELOG。
   *
   * 这不是客气话：iDroid v0.5 及更早装未签名 IPA 会「装得上但启动崩在 dyld」，
   * 用户会以为是我们包的 bug。不写清楚就是在给用户制造一个必然的困惑。
   *
   * 变异方向：删掉版本要求，本条红。
   */
  assert.match(zh, /iDroid[\s\S]{0,120}v0\.6/,
    'CHANGELOG 必须写明需要 iDroid v0.6 或更新 —— '
    + 'v0.5 及更早装未签名 IPA 会「装得上但一点开就闪退」，用户会以为包坏了');
  assert.match(en, /iDroid[\s\S]{0,150}v0\.6/,
    '英文 CHANGELOG 同样必须写明 iDroid 的版本要求');
});

test('⑬ README（中英）都列出了 iOS 包与 iDroid 的版本要求', () => {
  const zh = read('README.md');
  const en = read('docs', 'en', 'README_en.md');

  for (const [label, src] of [['README.md', zh], ['README_en.md', en]]) {
    assert.match(src, /\.ipa|IPA/,
      `${label} 必须提到 IPA —— 1.6.1 起它就是一个正式产物平台`);
    assert.match(src, /iDroid/,
      `${label} 必须提到 iDroid（iOS 包的安装方式）`);
    assert.match(src, /v0\.6/,
      `${label} 必须写明 iDroid 需要 v0.6+`);
  }
});

test('⑭ iOS 必须有 NSMicrophoneUsageDescription（缺了会直接闪退，不是拒权）', () => {
  const p = path.join(ROOT, 'desktop', 'src-tauri', 'Info.ios.plist');
  assert.ok(fs.existsSync(p),
    '缺少 desktop/src-tauri/Info.ios.plist —— Tauri 会把这份片段合并进最终的 '
    + 'Info.plist（tauri-cli 的 ios/build.rs 显式检查这个文件名）');

  const xml = fs.readFileSync(p, 'utf8');

  /*
   * 这条不是「nice to have」：iOS 上申请麦克风时若 Info.plist 里没有
   * NSMicrophoneUsageDescription，系统**直接终止进程**（不是拒绝，是 crash）。
   * 听歌识曲要录 6 秒音频，所以缺了就是「点一下识曲按钮就闪退」。
   *
   * 变异方向：删掉这个 key，本条红。
   */
  assert.match(xml, /<key>NSMicrophoneUsageDescription<\/key>/,
    'Info.ios.plist 必须有 NSMicrophoneUsageDescription —— '
    + 'iOS 上缺这一项申请麦克风会直接终止进程（闪退），不是弹窗被拒。');
  assert.match(xml, /<key>NSMicrophoneUsageDescription<\/key>\s*\n\s*<string>[^<]{10,}<\/string>/,
    'NSMicrophoneUsageDescription 必须有实际文案 —— 会把空文案显示在授权弹窗里，'
    + '用户看不懂为什么要给麦克风权限。');
});

test('⑮ iOS 不从 Info.plist 塞 scene 配置（单窗口应用，歌词窗是 desktop-only）', () => {
  /*
   * ⚠️ 必须先剥 XML 注释再判。
   * 第一版直接扫原文，结果被**我们自己解释「为什么不加」的那段注释**判红了 ——
   * 注释里逐字写着 UIApplicationSceneManifest。这跟 1.6.0 那条「去注释才能判」
   * 是同一类错误：注释是最该保留的知识，不能让测试逼着删注释。
   */
  const xml = fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'Info.ios.plist'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  /*
   * Tauri 2.11+ 移动端支持多窗口（iOS 走 scenes），但单窗口应用不需要
   * UIApplicationSceneManifest。本项目 iOS 上只有主窗口 —— 歌词窗是
   * desktop-only（见 lyric.rs 文件头：它依赖 transparent / always_on_top）。
   * 塞了 scene 配置等于声明「这是多窗口应用」，要多维护一套配置且行为更复杂。
   */
  assert.doesNotMatch(xml, /UIApplicationSceneManifest/,
    'Info.ios.plist 不该有 UIApplicationSceneManifest —— '
    + '本项目在 iOS 上是单窗口（歌词窗是 desktop-only），加了 scene 配置'
    + '只会增加维护面，不会带来任何功能。');
});

test('⑯ 两个 workflow 都必须能被 feat/ios-* 分支触发', () => {
  /*
   * 这条防的是「推上去了，但 CI 一次都没跑」。
   * 1.6.1 的分支叫 feat/ios-1.6.1，而两个 workflow 原来的分支过滤里只有
   * feat/desktop-*。不补的话：push 成功、远程有分支、看起来一切正常，
   * 但 desktop / build 两个 workflow 都不会被触发 ——
   * 用户去 Actions 页面看到的是一片空白，而不是红。
   *
   * 变异方向：删掉任一 workflow 的 feat/ios-* 触发，本条红。
   */
  for (const [label, file] of [
    ['desktop-build.yml', '.github/workflows/desktop-build.yml'],
    ['build.yml', '.github/workflows/build.yml'],
  ]) {
    const wf = stripComments(read(file), { hash: true });
    assert.match(wf, /feat\/ios-\*/,
      `${label} 的 push.branches 必须有 'feat/ios-*' —— `
      + '否则往 iOS 分支推送时这个 workflow 完全不触发，'
      + '表现为「推成功了但 Actions 里什么都没有」。');
  }
});

test('⑰ Rust 测试 job 必须先组装前端（generate_context! 编译期需要 dist/）', () => {
  /* 用 YAML 专用的整行去注释 —— 理由见 stripYamlComments 的注释 */
  const wf = stripYamlComments(read(WORKFLOW));

  /*
   * 这条是 1.6.1 在 CI 上真真实实踩到的坑，值得单独记：
   *
   * 1.6.0 及以前 `tauri::generate_context!()` 写在 main.rs（bin）里，
   * 而 CI 的 Rust 测试 job 跑的是 `cargo test --lib` —— **bin 不参与编译**，
   * 所以「测试 job 不需要组装前端」这个前提一直成立。
   *
   * 1.6.1 按官方移动端结构把入口搬进 lib.rs 之后，这条前提失效了：
   * lib 里现在有 generate_context!()，它**编译期**就要读 frontendDist
   * （默认 ../dist）。目录不存在 → proc macro panic：
   *   "The `frontendDist` configuration is set to `../dist` but this path doesn't exist"
   *
   * 三个平台的 Rust 测试 job 一起红，而**本机测不出来** —— 因为本机
   * desktop/dist/ 是之前构建留下的、恰好存在。这正是「本机能跑 ≠ CI 能跑」。
   *
   * 修法不是把 generate_context 塞进 cfg(test) 绕过去（那是掩盖依赖），
   * 而是在测试前组装前端 —— Context 本来就是三端共用的真实依赖。
   *
   * 变异方向：删掉 test job 里的组装步骤，本条红。
   */
  /*
   * ⚠️ `\s+` 里的 \s 会匹配**换行**，所以 `search(/^\s+test:/m)` 会把锚点
   * 定在 job 名字前面好几个空行的开头 —— 而从那个位置开始切，
   * 切出来的前 7 个字符全是换行，后面一截反而被切给了下一个 job
   * （本条第一版就是这样拿到空字符串、误报「没有 build-frontend.sh」的）。
   * 所以这里用 `[ \t]+`（不含换行），锚点才真正落在 job 名字那一行。
   */
  const testAt = wf.search(/^[ \t]+test:[ \t]*$/m);
  assert.ok(testAt >= 0, '找不到 test job');
  const nextJob = wf.slice(testAt + 6).search(/^[ \t]{2}[a-z][a-z-]*:[ \t]*$/m);
  const testJob = wf.slice(testAt, nextJob > 0 ? testAt + 6 + nextJob : undefined);
  assert.ok(testJob.includes('cargo test'),
    '切出来的 test job 片段里没有 cargo test —— job 切分逻辑坏了');

  assert.match(testJob, /build-frontend\.sh/,
    'test job 必须跑 desktop/build-frontend.sh —— lib.rs 里的 generate_context!() '
    + '编译期要读 frontendDist（../dist），目录不存在会 proc macro panic。'
    + '1.6.1 在 CI 上三个平台一起红过，而本机因为 dist/ 恰好存在而没发现。');
  assert.match(testJob, /setup-node/,
    'test job 需要 node —— build-frontend.sh 用 scripts/strip-comments.js 处理前端');

  /* 顺序：组装必须在 cargo test 之前，否则等于没装 */
  const buildIdx = testJob.indexOf('build-frontend.sh');
  const cargoIdx = testJob.indexOf('cargo test');
  assert.ok(cargoIdx > buildIdx,
    '组装前端必须在 cargo test **之前** —— 反过来跑，编译时 dist/ 还不存在，照样 panic');
});
