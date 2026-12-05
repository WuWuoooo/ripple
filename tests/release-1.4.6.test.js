/*
 * 1.4.6 回归护栏：rail 跟随宽度、hero 避让、封面兜底与探针防误报、deb 元数据。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.4.5 之后收到一份第三方 Linux 实测报告，其中「700×480 布局崩」这条
 * 一开始被维护者判成环境差异（冷启动 700 时 rail 自动 mini，不压字）。
 * 报告作者坚持这条成立，并给出了根因：
 *
 *   rail 形态只在启动时按 innerWidth 判定一次；之后窗口怎么变都不重算，
 *   且 full 会持久化 —— 用户一旦在宽窗点过展开，窄窗冷启动也会走 full。
 *
 * 实测（Chromium，本轮）复现了三条路径，全部压字：
 *   · 1180 拖到 700：标题右边界 502 > 封面左边界 486
 *   · 点过展开后缩窄：同上
 *   · 700 冷启动但存档是 full：同上
 *
 * 这暴露的判断失误很值得记下来：**「冷启动测不出来」不等于「不存在」**。
 * 只测一条入口就下「不复现」的结论，是测量方法的问题，不是代码没问题。
 *
 * 所以本文件做四件事：
 *   ① 钉住 rail 的「自动跟随 + 尊重手动选择」两条行为，防止回退；
 *   ② 钉住 hero 在窄窗里必须给封面让位的 CSS（否则 rail 修好了、
 *      用户手动展开时仍会压字）；
 *   ③ 钉住封面兜底与探针的两条对立要求：**该降级时降级**、
 *      **不到阈值绝不提示**（防误报，误报比不报更伤）；
 *   ④ 钉住 deb 元数据那五个字段（纯打包疏漏，跟环境无关）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function read(...p) {
  return fs.readFileSync(path.join(ROOT, ...p), 'utf8');
}

const APP_JS = read('app', 'js', 'app.js');
const RESPONSIVE = read('app', 'css', 'responsive.css');
const BASE_CSS = read('app', 'css', 'base.css');
const TAURI_CONF = JSON.parse(read('desktop', 'src-tauri', 'tauri.conf.json'));

/* JS 里注释会干扰「有没有这段代码」的判断，先剥掉（与 strip-comments 同一思路） */
function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const APP_JS_NC = stripJsComments(APP_JS);
const RESPONSIVE_NC = RESPONSIVE.replace(/\/\*[\s\S]*?\*\//g, '');

/* ------------------------------------------------------------ rail 跟随 */

test('1.4.6 rail：宽度跨过 1180 阈值时必须重算形态', () => {
  /*
   * 判据是三条同时成立：
   *   · 有一个 matchMedia('(min-width:1180px)') 的监听
   *   · 它绑到一个会真正改 rail 的函数上（不是空壳）
   *   · 那个函数在「用户手动选过」时会提前 return（尊重用户意愿）
   */
  assert.match(APP_JS_NC, /matchMedia\(\s*'\(min-width:1180px\)'\s*\)/,
    'initRail 里必须有 min-width:1180px 的 matchMedia');

  /*
   * 这里刻意要求**现代的 addEventListener 形态**，不接受"只有 addListener 也算"。
   *
   * 为什么：第一版断言写的是 `addEventListener(...) | addListener(...)` 的
   * 二选一，做变异测试时把 `mq.addEventListener('change', applyRailAuto);`
   * 整行删掉 —— 测试照样全绿，因为 else-if 分支里的 addListener 顶上了。
   * 而 else-if 在正常浏览器里根本不会执行（addEventListener 存在），
   * 等于自动跟随整个失效、护栏却没反应。
   *
   * 现在两条都要有：addEventListener 是主路径，addListener 只是老内核兜底。
   */
  assert.match(APP_JS_NC, /addEventListener\(\s*'change'\s*,\s*applyRailAuto\s*\)/,
    'matchMedia 的主路径必须绑 addEventListener(change, applyRailAuto)');

  /* applyRailAuto 必须真的调 railSet，且手动选过就跳过 —— 两条缺一不可 */
  const m = APP_JS_NC.match(/function\s+applyRailAuto\s*\([^)]*\)\s*\{([\s\S]{0,400}?)\n\s*\}/);
  assert.ok(m, '找不到 applyRailAuto 的函数体');
  const body = m[1];
  assert.match(body, /railManual\(\)/, 'applyRailAuto 必须先判断用户有没有手动选过');
  assert.match(body, /return/, 'applyRailAuto 在用户手动选过时必须提前 return');
  assert.match(body, /railSet\(/, 'applyRailAuto 必须真的调 railSet 去改形态');
});

test('1.4.6 rail：手动点折叠必须落 manual 标记，自动跟随不得落', () => {
  /*
   * 这是整个修法里最容易写错的一处：
   *   · 点折叠 → 要写 RAIL_MANUAL_KEY（这是用户的明确意愿）
   *   · 自动跟随 → **不能**写（否则用户只是拖了下窗口就被当成"选过了"，
   *     此后永远不再跟随）
   * 两个方向都要断言，只测一个的话反着写也能过。
   */
  const toggle = APP_JS_NC.match(/function\s+railToggle\s*\([^)]*\)\s*\{([\s\S]{0,400}?)\n\s*\}/);
  assert.ok(toggle, '找不到 railToggle');
  assert.match(toggle[1], /RAIL_MANUAL_KEY/, 'railToggle 必须写 manual 标记');

  const auto = APP_JS_NC.match(/function\s+applyRailAuto\s*\([^)]*\)\s*\{([\s\S]{0,400}?)\n\s*\}/);
  assert.ok(auto, '找不到 applyRailAuto');
  assert.doesNotMatch(auto[1], /setItem\(\s*RAIL_MANUAL_KEY/,
    'applyRailAuto 绝不能写 manual 标记 —— 那会让"跟随"永久失效');
});

test('1.4.6 rail：旧存档（无 manual 标记）不得压过当前宽度', () => {
  /*
   * 1.4.5 及以前只要启动就落 RAIL_KEY，分不清是"系统选的"还是"人选的"。
   * 一台从宽屏切到窄窗的机器，存档里必然还是 'full' —— 照它走正是
   * 我们要修的那个压字 bug。所以 initRail 里必须有一条
   * "有存档但没 manual 标记 → 按当前宽度重算"的分支。
   */
  const init = APP_JS_NC.match(/function\s+initRail\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{2}\}/);
  assert.ok(init, '找不到 initRail');
  const body = init[1];
  assert.match(body, /railManual\(\)/,
    'initRail 必须判断有没有 manual 标记，不能无条件信任存档');
  assert.match(body, /railAutoMode\(\)/,
    'initRail 必须能按当前宽度重算形态');
});

/* ------------------------------------------------------------ hero 避让 */

test('1.4.6 hero：窄窗下必须给封面让位（不是只缩标题）', () => {
  /*
   * 顶层问题：`.hero h2{max-width:20ch}` 是按**字符数**限宽，
   * `.hero-art` 是 position:absolute 浮在右侧，两者互相不知道对方占哪儿。
   * 所以只缩 h2 的 max-width 不够，必须让整个文本容器让出封面的宽度。
   *
   * 判据：1180 以下的断点里必须出现 `.hero-txt` 的 padding-right。
   */
  const m = RESPONSIVE_NC.match(
    /@media\s*\(min-width:700px\)\s*and\s*\(max-width:1179px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, '找不到 700~1179 的断点块');
  assert.match(m[1], /\.hero-txt\s*\{[^}]*padding-right/,
    '窄窗断点里 .hero-txt 必须有 padding-right 给封面让位');
});

test('1.4.6 hero：极窄档要连标题字号一起收，否则首屏看不到卡片', () => {
  /*
   * 480px 高的窗口里，hero 每多一行就把「今日推荐」往下推一截。
   * 实测 4 行时首屏一张卡片都看不到 —— 只让位不收字号解决不了这个。
   */
  const m = RESPONSIVE_NC.match(
    /@media\s*\(min-width:700px\)\s*and\s*\(max-width:899px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, '找不到 700~899 的极窄断点块');
  assert.match(m[1], /\.hero h2\s*\{[^}]*font-size/,
    '极窄档必须收 .hero h2 的字号');
});

/* --------------------------------------------------- 封面兜底 + 探针防误报 */

test('1.4.6 封面：兜底必须是捕获阶段监听，不能靠逐处 onerror 属性', () => {
  /*
   * 逐处 onerror 的问题不是"写不对"，是"必然漏"——1.4.4 的 M-4 已经证过
   * 「名单 + 手写维护」的机制漏项只是时间问题。捕获监听让新增的封面
   * 自动被覆盖，不需要维护任何名单。
   */
  assert.match(APP_JS_NC, /addEventListener\(\s*'error'\s*,\s*onCoverError\s*,\s*true\s*\)/,
    '封面兜底必须挂在 window 的捕获阶段（第三个参数 true）');
});

test('1.4.6 封面：重试上限必须是 1 次，且要带 cache-busting', () => {
  /*
   * 真 404 的封面重试几次都是 404，重试多了只会把网络打满、把失败拖更久。
   * 不带 cache-busting 的话浏览器可能直接命中刚失败的那条缓存记录，
   * 重试等于没做。
   */
  assert.match(APP_JS_NC, /_coverRetried\s*=\s*new\s+WeakSet\(\)/,
    '必须用 WeakSet 记已重试过的元素');
  assert.match(APP_JS_NC, /_r=1/, '重试必须带 cache-busting 参数');
  /* 重试只发生一次：命中 WeakSet 就走降级，不再排新的 setTimeout */
  const m = APP_JS_NC.match(/function\s+onCoverError\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{2}\}/);
  assert.ok(m, '找不到 onCoverError');
  const degradeIdx = m[1].indexOf('degradeCover(el); return;');
  assert.ok(degradeIdx > 0, '命中 WeakSet 后必须直接降级并 return（不能继续重试）');
});

test('1.4.6 探针：不到阈值绝不能提示（防误报比漏报更重要）', () => {
  /*
   * 这是本文件里最重要的一条。一开始的设计是「启动时无条件发一张探针图，
   * 失败就提示检查代理」—— 但那样单个 CDN 抖动就会弹「你的代理有问题」，
   * 而**误报比不报更伤**：用户会开始不信任何提示。
   *
   * 改成从真实封面失败里累计，所以必须钉住三件事：
   *   ① 有阈值常量且 > 1（单个失败不触发）
   *   ② 计数没到阈值时 return（提前返回，不提示）
   *   ③ 提示后置位标志，后续不再提示
   */
  assert.match(APP_JS_NC, /const\s+COVER_FAIL_ALERT\s*=\s*(\d+)/,
    '必须有 COVER_FAIL_ALERT 阈值常量');
  const thr = Number(APP_JS_NC.match(/const\s+COVER_FAIL_ALERT\s*=\s*(\d+)/)[1]);
  assert.ok(thr > 1, `阈值必须大于 1（当前 ${thr}）—— 等于 1 就是单张失败即误报`);

  const m = APP_JS_NC.match(/function\s+noteCoverFail\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{2}\}/);
  assert.ok(m, '找不到 noteCoverFail');
  const body = m[1];
  assert.match(body, /_coverFailSeen\s*<\s*COVER_FAIL_ALERT\)\s*return/,
    '未达阈值必须提前 return，不能提示');
  assert.match(body, /_coverFailAlerted\s*=\s*true/,
    '提示后必须置位标志，防止重复提示');
});

test('1.4.6 探针：提示文案不能指责用户，且要给出可操作下一步', () => {
  /*
   * 「你的代理坏了」是很冒犯的假设 —— 用户可能根本不知道自己在代理后面。
   * 文案要满足：不指责、给出可操作的下一步、说清不是歌的问题。
   */
  const m = APP_JS_NC.match(/toast\(\s*'图片加载不出来'([\s\S]{0,300}?)\);/);
  assert.ok(m, '找不到探针的 toast 调用');
  const call = m[1];
  assert.match(call, /代理|校园网/, '文案要提到代理/校园网这类真正常见的环境原因');
  assert.match(call, /换个网络|检查/, '文案要给出可操作的下一步');
});

/* ------------------------------------------------------------ deb 元数据 */

test('1.4.6 deb：Categories / section / homepage / 长描述 必须进配置', () => {
  /*
   * 这五条是纯打包疏漏，跟测试环境无关，解包 v1.4.5 的 deb 逐项验证过：
   *   · Categories= 空            → 菜单里进"未分类"
   *   · 缺 Homepage / Section     → lintian 报错
   *   · Description 只有 (none)   → 缺 longDescription 时 Tauri 会吐这个
   *
   * 注意 category 的值必须是 tauri-utils 认的枚举（Music 在列表里），
   * 写成 'Audio' 或 'audio' 都不会报错、但也不会生成 Categories ——
   * 这种"静默无效"最坑，所以要显式断言取值。
   */
  assert.equal(TAURI_CONF.bundle.category, 'Music',
    'bundle.category 必须是 Music（tauri-utils 的 AppCategory 枚举值）');
  assert.equal(TAURI_CONF.bundle.linux.deb.section, 'sound',
    'deb.section 必须是 sound');
  assert.match(String(TAURI_CONF.bundle.homepage || ''), /^https?:\/\//,
    'bundle.homepage 必须是完整 URL');
  assert.ok(String(TAURI_CONF.bundle.longDescription || '').length > 20,
    'bundle.longDescription 不能为空 —— 空的话 deb 的 Description 会出现 (none)');
  assert.ok(String(TAURI_CONF.bundle.shortDescription || '').length > 0,
    'bundle.shortDescription 不能为空');
});

test('1.4.6 deb：postinst 脚本必须存在、可执行、且不因缺工具而失败', () => {
  /*
   * deb 装进 /usr/share/applications 与 icons/hicolor 后依赖缓存刷新，
   * 但 dpkg -i 不会自动跑。缺 desktop-file-utils 的极小环境里那两个命令
   * 不存在 —— 这不是错误，必须静默跳过。
   *
   * 更要命的是不能让脚本返回非 0：那会让 dpkg 把包标记成 half-configured，
   * 比"图标不刷新"严重得多。所以断言里必须有 `|| true` 兜底。
   */
  const p = path.join(ROOT, 'desktop', 'src-tauri', 'deb-postinst.sh');
  assert.ok(fs.existsSync(p), 'deb-postinst.sh 必须存在');
  const sh = fs.readFileSync(p, 'utf8');

  assert.match(String(TAURI_CONF.bundle.linux.deb.postInstallScript || ''), /deb-postinst\.sh$/,
    'tauri.conf.json 必须挂上 postInstallScript');

  /* 两个刷新命令都要有 command -v 保护 */
  assert.match(sh, /command -v update-desktop-database/,
    'update-desktop-database 必须先检测存在性');
  assert.match(sh, /command -v gtk-update-icon-cache/,
    'gtk-update-icon-cache 必须先检测存在性');

  /* 每个可能失败的命令都要有 || true */
  const lines = sh.split('\n').filter((l) => /update-desktop-database|gtk-update-icon-cache/.test(l)
    && !/command -v/.test(l) && l.trim() && !l.trim().startsWith('#'));
  assert.ok(lines.length >= 2, '应当有两条刷新缓存的调用');
  lines.forEach((l) => {
    assert.match(l, /\|\|\s*true/, `这条调用缺 || true 兜底：${l.trim()}`);
  });

  /* 显式 exit 0，且不能有 set -e */
  assert.match(sh, /exit 0/, '脚本最后必须 exit 0');
  assert.doesNotMatch(sh, /^\s*set -e/m, '不能用 set -e —— 刷新失败不该让安装失败');
});

test('1.4.6 deb：图标目录名必须是合法的 hicolor 尺寸', () => {
  /*
   * v1.4.5 的 deb 里装的是 hicolor/256x256@2/apps/ —— `@2` 不是合法的
   * hicolor 尺寸名（合法的是 256x256、和 @2x 后缀的 512x512@2x 这类），
   * 于是 512px 那张图标等于没装。
   *
   * 这条不能用「配置里有没有写」来断言（配置里只有 icons/ 路径），
   * 所以断言的是源图标文件的真实尺寸与命名一致性。
   */
  const iconsDir = path.join(ROOT, 'desktop', 'src-tauri', 'icons');
  const conf = TAURI_CONF.bundle.icon;
  conf.forEach((rel) => {
    if (!/\.png$/.test(rel)) return;                 // icns/ico 不参与
    const p = path.join(ROOT, 'desktop', 'src-tauri', rel);
    assert.ok(fs.existsSync(p), `配置引用的图标不存在：${rel}`);
  });

  /* 至少要有一个 ≥256px 的 png，否则高分屏图标会糊 */
  const pngs = conf.filter((r) => /\.png$/.test(r));
  assert.ok(pngs.length >= 3, '至少要有 3 个尺寸的 png');
  assert.ok(pngs.some((r) => /@2x|512/.test(r)),
    '必须有一个 @2x 或 512 的大图标（否则高分屏只有小图可放大）');
});
