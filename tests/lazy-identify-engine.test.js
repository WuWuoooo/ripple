/* ============================================================================
 * Ripple · 听歌识曲引擎懒加载（1.5.1）
 * ============================================================================
 *
 * ## 这一组测试守的是什么
 *
 * 1.5.0 的冷启动实测（真机日志 + headless 复现）显示：
 *
 *   onCreate → JS 已在跑   864ms   ← 用户看到的「黑屏」
 *   首脚本 → boot() 入口   461ms
 *   boot() → BOOT ready    533ms
 *
 * 而启动路径上的 JS 里，有 **46%（381 KB / 823 KB）** 是只听歌识曲才用的：
 * vendor/afp-wasm.js（301 KB，base64 内联 wasm）+ vendor/afp.js（64 KB）
 * + js/recognize.js。它们却让每次冷启动都付一遍解析 + V8 建代码缓存的成本。
 * 同一浏览器进程里交替 A/B 实测：去掉这三件的 DCL 中位 547ms → 121ms。
 *
 * 所以 1.5.1 把这三件改成「首屏之后才真正执行」。
 *
 * ## 为什么需要这么多条护栏
 *
 * 这个改动有三处**极其容易在不知不觉中失效**，而且每一处的症状都藏在
 * 「页面看起来完全正常」里：
 *
 *   ① 三条 <script> 若被删掉（而不是改成 type="text/plain"），
 *      sw.js 的预缓存清单会对不上，离线首开点识曲直接 504。
 *   ② 若把 type="text/plain" 改回正常 script，懒加载就名存实亡 ——
 *      启动时照样解析 301 KB，改动白做，且没有任何报错。
 *   ③ 若 app.js 的 bindIdentify 仍在启动时判断 window.Recognize，
 *      按钮会**永久消失**（那时 Recognize 还不存在，而它是立即执行 IIFE，
 *      没有第二次机会）。页面一切正常，只是「识曲按钮不见了」。
 *
 * 第 ③ 条是最危险的：它不会抛错、不会留日志、测试不测就完全发现不了。
 * 本文件的重点就是它。
 * ==========================================================================*/
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HTML = read('app/index.html');
const APP_JS = read('app/js/app.js');
const SW_JS = read('app/sw.js');
const AFP_WASM = read('app/vendor/afp-wasm.js');

/* 去掉注释再断言 —— 否则注释里举的反例会被当成真实代码 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"\\])\/\/.*$/g, '$1'))
    .join('\n');
}

/* ===========================================================================
 * ① 三条脚本必须还在 HTML 里（哪怕不执行）—— 否则离线预缓存会缺
 * =========================================================================*/

test('1.5.1：三条识曲脚本必须仍以 <script src> 形式出现在 index.html 里', () => {
  /*
   * sw.js 的 SHELL 预缓存清单与 index.html 的引用清单要对齐
   * （scripts/check-manifest-consistency.js 的 [F] 段会机械比对）。
   *
   * 注意：这里**不能用**「<script src="vendor/afp-wasm.js"></script>」这种
   * 带闭合标签的完整字面去匹配 —— 现在这三条都带 type/data 属性。
   * 只断言 src 存在且文件仍被引用即可。
   */
  for (const p of ['vendor/afp-wasm.js', 'vendor/afp.js', 'js/recognize.js']) {
    assert.match(
      HTML,
      new RegExp(`<script[^>]*\\bsrc="${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`),
      `index.html 里找不到对 ${p} 的引用。\n`
      + '这三条不能删：sw.js 的 SHELL 靠它们对齐，删了会让离线首开点识曲 504，\n'
      + '而且 check-manifest-consistency.js 的 [F] 段会报红。\n'
      + '要改的是「执行时机」，不是「引用本身」。'
    );
  }
});

test('1.5.1：三条识曲脚本必须带 type="text/plain"（浏览器不执行未知 type）', () => {
  /*
   * 这是懒加载**真正生效**的机制：浏览器不会执行 type 既不是空、
   * 也不是 JS MIME 的 <script>。保留标签只是为了 [F]/[K] 能抽到路径。
   *
   * ⚠️ 若把 type 改回正常 script，懒加载就名存实亡：启动时照样解析
   * 301 KB，而页面上不会有任何异常 —— 改动悄悄失效，最难发现。
   */
  for (const k of ['wasm', 'afp', 'recognize']) {
    const re = new RegExp(
      `<script[^>]*type="text/plain"[^>]*data-ripple-afp="${k}"`, 'i');
    assert.match(HTML, re,
      `找不到 type="text/plain" 的 ${k} 占位标签 —— 懒加载失效了。\n`
      + '如果它变回普通 script，启动时会同步解析 301 KB 的 wasm 内联资源，\n'
      + '整个 1.5.1 的启动优化就白做了，而且不会有任何报错提示。');
  }
});

test('1.5.1：loader 必须在那三条标签之后（否则 querySelector 一个都找不到）', () => {
  /*
   * 首版就踩过这个：loader 写在三条标签前面，
   * document.querySelector 拿到 null，于是永远不加载 —— 识曲彻底不可用。
   */
  const loaderIdx = HTML.indexOf('id="ripple-afp-loader"');
  assert.ok(loaderIdx > 0, 'index.html 里找不到 ripple-afp-loader');
  for (const k of ['wasm', 'afp', 'recognize']) {
    const tagIdx = HTML.indexOf(`data-ripple-afp="${k}"`);
    assert.ok(tagIdx > 0, `找不到 data-ripple-afp="${k}" 的标签`);
    assert.ok(loaderIdx > tagIdx,
      `loader 必须出现在 ${k} 占位标签之后。现在 loader 在 ${loaderIdx}，`
      + `标签在 ${tagIdx} —— 这样 querySelector 会拿到 null，识曲永远不加载。`);
  }
});

/* ===========================================================================
 * ② loader 必须提供 app.js 依赖的接口
 * =========================================================================*/

test('1.5.1：loader 必须暴露 __rippleLoadAfp（app.js 点击时靠它等引擎）', () => {
  assert.match(HTML, /window\.__rippleLoadAfp\s*=/,
    'loader 没有暴露 window.__rippleLoadAfp —— '
    + 'app.js 的 ensureEngine() 就无从等待引擎，点击识曲会直接失败');
  assert.match(HTML, /window\.__rippleAfpState\s*=/,
    'loader 没有暴露 window.__rippleAfpState（排障与日志要用）');
});

test('1.5.1：loader 必须有 12 秒兜底（load 事件可能因慢资源迟迟不来）', () => {
  assert.match(HTML, /setTimeout\(\s*load\s*,\s*12000\s*\)/,
    'loader 缺 12 秒兜底定时器。若某个慢资源让 window load 一直不触发，'
    + '识曲就永远停在「没加载」状态，用户点了也没反应。');
});

test('1.5.1：动态注入必须保序（async=false）', () => {
  /*
   * 三个文件有严格依赖：afp-wasm.js 先造 blob URL，afp.js 顶层就读它。
   * 动态创建的 <script> **默认是 async**（会乱序执行），
   * 必须显式 async=false 才能保证按注入顺序执行。
   */
  assert.match(HTML, /\.async\s*=\s*false/,
    '动态注入的 script 必须设 async=false。'
    + '默认是 async，三个文件会乱序执行 —— afp.js 可能在 wasm blob URL '
    + '还没建好时就读取它，表现为识曲功能直接报错。');
});

/* ===========================================================================
 * ③ 最危险的一条：app.js 不能在启动时依赖 Recognize 存在
 * =========================================================================*/

test('1.5.1：bindIdentify 不能在启动时判断 window.Recognize（否则按钮永久消失）', () => {
  /*
   * 这是整个改动里最容易出错、也最难发现的一处。
   *
   * bindIdentify 是**立即执行 IIFE**，在 DOMContentLoaded 后的启动流程里
   * 跑一次就再也不跑。而 1.5.1 之后，那一刻 window.Recognize 必然还是
   * undefined（js/recognize.js 要等 load 之后才注入）。
   *
   * 所以旧写法 `const R = window.Recognize; if (!R || !R.available()) return;`
   * 会让按钮**永久 hidden**。页面不报错、日志不记录、其它功能全都正常 ——
   * 只有识曲按钮不见了，而用户以为「这版就是没这个功能」。
   */
  const src = stripComments(APP_JS);
  const i = src.indexOf('function bindIdentify()');
  assert.ok(i >= 0, 'app.js 里找不到 bindIdentify');
  /* 取到 IIFE 结束（用下一个顶层函数声明做边界，避免窗口写死） */
  const j = src.indexOf('function bindPlayer()', i);
  const body = src.slice(i, j > i ? j : i + 6000);

  assert.ok(!/const\s+R\s*=\s*window\.Recognize/.test(body),
    'bindIdentify 里又出现了 `const R = window.Recognize` 这种启动期快照。\n'
    + '1.5.1 起 Recognize 要等 load 之后才加载，此刻它必然是 undefined ——\n'
    + '留下这个快照只会让后面的代码误用它（表现为「按钮能点、一点就 TypeError」，\n'
    + '或者更隐蔽的「按钮永久不出现」）。\n'
    + '需要 Recognize 时请在 runIdentify() 里运行时重新取。');

  assert.ok(!/if\s*\(\s*!R\s*\|\|\s*!R\.available\(\)\s*\)\s*return/.test(body),
    'bindIdentify 仍在启动时用 R.available() 决定按钮显隐 —— 那会让按钮永久消失，'
    + '因为此刻引擎还没加载。改用不含引擎判据的 precheck()（就地算）。');
});

test('1.5.1：bindIdentify 的显示判据必须独立于引擎（precheck 不含 engineReady）', () => {
  const src = stripComments(APP_JS);
  const i = src.indexOf('const precheck = () =>');
  assert.ok(i >= 0, 'app.js 里找不到 precheck —— 按钮显隐判据丢了');
  const j = src.indexOf('};', i);
  const pre = src.slice(i, j > i ? j : i + 900);

  assert.ok(!/engineReady/.test(pre),
    'precheck 里不能判 engineReady —— 它必须能在引擎尚未加载时就回答'
    + '「按钮该不该显示」。引擎判据留给点击时的 available()。');
  /* 但「能不能交」的判据必须在，否则会显示一颗点了必失败的按钮 */
  assert.match(pre, /mode/,
    'precheck 必须判 Netease.mode（在线功能没启用时不该显示按钮，'
    + '否则用户点下去必然失败）');
});

test('1.5.1：runIdentify 必须等引擎就绪，并在失败时给出人话', () => {
  const src = stripComments(APP_JS);
  assert.match(src, /ensureEngine\s*=/,
    '找不到 ensureEngine —— 点击识曲时无法等待引擎加载');
  assert.match(src, /ensureEngine\(\)/,
    'ensureEngine 定义了却没被调用');
  assert.match(src, /听歌识曲暂不可用/,
    '引擎加载失败时必须给用户一句明确的话，而不是静默失败或让他干等');
});

test('1.5.1：runIdentify 里不能再用闭包快照 R（引擎加载后它才是 undefined 的那个）', () => {
  /*
   * 细节：`R` 在 bindIdentify 执行时被赋值成 window.Recognize（=undefined）。
   * 引擎加载完成后 window.Recognize 有了，但闭包里的 R 仍是 undefined。
   * 所以 R.listen() 一定是 TypeError。
   */
  const src = stripComments(APP_JS);
  const i = src.indexOf('const runIdentify = async');
  assert.ok(i >= 0, '找不到 runIdentify');
  const j = src.indexOf('for (const b of btns)', i);
  const body = src.slice(i, j > i ? j : i + 6000);

  assert.ok(!/\bR\.listen\s*\(/.test(body),
    'runIdentify 里仍在调 R.listen()。R 是启动时的快照（undefined），'
    + '引擎加载完也不会更新 —— 必须改用运行时取的 window.Recognize。');
});

/* ===========================================================================
 * ④ 反向验证：把懒加载改回同步，断言必须真的会红
 * =========================================================================*/

test('1.5.1 元测试：把 type="text/plain" 改回普通 script，断言必须变红', () => {
  /*
   * 只有这一层能证明上面那条断言不是「恰好写成了会通过的形状」。
   * 本仓库反复出现过这种教训（见 release-1.4.2.test.js 文件头）。
   */
  const mutated = HTML.replace(/type="text\/plain"/g, '');
  assert.notEqual(mutated, HTML, '变异没有生效 —— 锚点可能漂了');

  const re = new RegExp(`<script[^>]*type="text/plain"[^>]*data-ripple-afp="wasm"`, 'i');
  assert.equal(re.test(mutated), false,
    '把 type="text/plain" 去掉之后仍然匹配得到 —— 说明那条断言没在查这件事');
  /* 原版必须匹配得到，否则上面的变异毫无意义 */
  assert.equal(re.test(HTML), true, '原版反而匹配不到 —— 断言本身写错了');
});
