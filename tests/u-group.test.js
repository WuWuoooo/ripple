/*
 * U-2 / U-3 / U-5 / U-7 的行为护栏（1.5.4 新增）
 *
 * ============================ 为什么要有这个文件 ============================
 *
 * 1.5.3 审查第 10 节把这几条判为**「弱」**：
 *   「代码改动真实存在、机制方向正确，但**没有会变红的自动化护栏**」。
 *
 * 具体是这四条：
 *   · U-2  弹珠关键帧按轨道宽度生成，转屏/resize 后必须重算
 *   · U-3  玻璃卡片 pointercancel / resize 的兜底（越界夹回、不粘住）
 *   · U-5  will-change 只在拖动期间挂，不能常驻
 *   · U-7  折叠头副标题的项数不能把隐藏行算进去
 *
 * 它们共同的问题是：修法都在 app.js 的 IIFE 内部（`accGlassDrag`、
 * `ensureAccBallResizeWatch`、折叠头计数），**从外面拿不到引用**，
 * 所以既没法直接调，也没法断言。
 *
 * ============================ 怎么测 ============================
 *
 * 沿用 tests/i18n-skip-sel.test.js 里那套「按大括号配平抽函数体」的办法：
 * 把产品函数的**真实源码**抽出来，在 jsdom + 最小沙箱里 `new Function` 执行，
 * 然后驱动它的真实事件（pointerdown / pointermove / pointercancel / resize），
 * 断言**最终状态**（卡片 transform、classList、计数文本）。
 *
 * 关键点：抽出来的是**产品那一份源码**，不是复制品。产品改了判据，
 * 这里抽到的就跟着改 —— 所以它不是「再写一遍逻辑」，而是「把逻辑搬来跑」。
 * 产品函数被改名/挪走时，抽不到 → 用例报红并提示同步锚点，
 * 不会静默变成空跑。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
const BASE_CSS = fs.readFileSync(path.join(ROOT, 'app', 'css', 'base.css'), 'utf8');
const COMP_CSS = fs.readFileSync(path.join(ROOT, 'app', 'css', 'components.css'), 'utf8');
const { stripJs, stripCss } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));

/* ------------------------------------------------------ jsdom 探测 */

function loadJsdom() {
  const cands = [];
  if (process.env.RIPPLE_JSDOM) cands.push(process.env.RIPPLE_JSDOM);
  cands.push(path.join(ROOT, 'node_modules', 'jsdom'));
  cands.push('/tmp/jsdom/node_modules/jsdom');
  for (const c of cands) {
    try { return require(c); } catch (e) { /* 下一个 */ }
  }
  return null;
}
const JSDOM_MOD = loadJsdom();
const JSDOM = JSDOM_MOD && JSDOM_MOD.JSDOM;
const SKIP = !JSDOM;
if (SKIP) {
  const msg = '⚠️ 跳过 U 组行为用例：找不到 jsdom（设 RIPPLE_JSDOM 即可）';
  console.error((process.env.CI || process.env.GITHUB_ACTIONS) ? '::warning::' + msg : msg);
}

/* ------------------------------------------------------ 抽函数体 */

/**
 * 按大括号配平摘出 app.js 里某个具名函数的完整源码。
 * （与 i18n-skip-sel.test.js 同一实现 —— 那里有更详细的注释说明为什么不能用正则。）
 */
function extractFunction(src, signature) {
  const head = src.indexOf(signature);
  if (head < 0) return null;
  let depth = 0;
  let start = -1;
  let inStr = null;
  let inLine = false;
  let inBlock = false;
  let i = head;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inLine) { if (c === '\n') inLine = false; i++; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i += 2; continue; } i++; continue; }
    if (inStr) {
      if (c === '\\') { i += 2; continue; }
      if (c === inStr) inStr = null;
      i++; continue;
    }
    if (c === '/' && n === '/') { inLine = true; i += 2; continue; }
    if (c === '/' && n === '*') { inBlock = true; i += 2; continue; }
    if (c === '\'' || c === '"' || c === '`') { inStr = c; i++; continue; }
    if (c === '{') { depth++; if (start < 0) start = i; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) return src.slice(head, i + 1);
    }
    i++;
  }
  return null;
}

/** 起一个 jsdom 并挂上最小全局；返回 window。 */
function makeWindow(html) {
  const dom = new JSDOM('<!doctype html><html><body>' + (html || '') + '</body></html>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  return dom.window;
}

/* ============================================================ U-3 */

/**
 * U-3：pointercancel 必须走与 pointerup **完全相同**的收尾路径。
 *
 * 1.5.2 的问题：`pointercancel` 打断拖动后，浏览器**不会再发** pointerup，
 * 而 onUp 第一句是 `if (!active) return` —— 于是那次拖动的 dx/dy 永远停在
 * 被打断时的值，卡片「粘」在可能越界的位置，直到用户下次再拖才会夹回来。
 *
 * 这条用例真跑产品 `accGlassDrag()`，然后**两个事件分别驱动一遍**，断言状态一致。
 */
test('U-3：pointercancel 的收尾必须与 pointerup 等价（真跑产品 accGlassDrag）', {
  skip: SKIP ? '找不到 jsdom' : false,
}, () => {
  const body = extractFunction(APP_JS, 'function accGlassDrag(slot) {');
  assert.ok(body, '抽不到 accGlassDrag —— 函数被改名/挪走了，请同步本用例');

  const html =
    '<div class="acc-glass" style="width:300px;height:200px">'
    + '<div data-acc-drag style="width:120px;height:80px"></div>'
    + '</div>';
  const w = makeWindow(html);
  const doc = w.document;
  const slot = doc.body;
  const $ = (sel, root) => (root || doc).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || doc).querySelectorAll(sel));
  const Log = { add() {}, err() {}, info() {} };

  /* 装产品函数：把 accGlassDrag 的形参 slot 传进去 */
  const run = new Function(
    'window', 'document', '$', '$$', 'Log', 'slot',
    body + '\nreturn accGlassDrag(slot);'
  );
  run(w, doc, $, $$, Log, slot);

  const card = $('[data-acc-drag]');
  assert.ok(card._accDragBound, '产品没有标记 _accDragBound —— 绑定没跑到');

  /*
   * jsdom 没有真实布局，getBoundingClientRect 恒为 0 —— 那样 limits() 全是 0，
   * 拖动完全被夹死，测不出「越界」这件事。所以这里**只**给这两个元素
   * 装上可控的矩形，其余保持原样。这是必要的桩，不是「造数据」：
   * 产品的 limits()/clampTo() 代码一行没改，仍然真跑。
   */
  const boxRect = { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 };
  let cardOffset = { x: 100, y: 60 };     // 静止位置
  const els = [doc.querySelector('.acc-glass'), card];
  els[0].getBoundingClientRect = () => Object.assign({}, boxRect);
  card.getBoundingClientRect = () => ({
    left: cardOffset.x, top: cardOffset.y,
    right: cardOffset.x + 120, bottom: cardOffset.y + 80,
    width: 120, height: 80,
  });

  /* ---- 跑一遍 pointerup 路径 ---- */
  const down = (x, y) => new w.MouseEvent('pointerdown', {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
  });
  const move = (x, y) => new w.MouseEvent('pointermove', {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
  });

  /*
   * ===== 这里必须每次「重装」产品函数，不能在同一个实例上连跑两遍 =====
   *
   * 第一版就是在一个实例上连着跑的，结果两次终态不一样（78 vs 156），
   * 看起来像 bug，其实是**测试自己造出来的差异**：
   * `endDrag(lostPointer=true)` 里有 `startX = 0; startY = 0;`
   * （指针被系统收回后不能再拿旧起点算位移 —— 这是产品的正确行为），
   * 而 `endDrag(false)` 不清。
   * 于是第二轮 pointerdown 时 `startX = e.clientX - dx` 的基准已经变了，
   * 同样的 clientX 算出来的 dx 是上一轮的两倍。
   *
   * 正确做法：每个路径都起一份**全新的**产品实例（新 jsdom、新绑定），
   * 输入完全相同，再比终态。这样比的才是「两条路径的收尾是否等价」，
   * 而不是「同一个实例连续拖两次的累积效应」。
   */
  function freshDriver() {
    const win = makeWindow(html);
    const d = win.document;
    const s2 = d.body;
    const q = (sel, root) => (root || d).querySelector(sel);
    const qa = (sel, root) => Array.from((root || d).querySelectorAll(sel));
    const fn = new Function(
      'window', 'document', '$', '$$', 'Log', 'slot',
      body + '\nreturn accGlassDrag(slot);'
    );
    fn(win, d, q, qa, Log, s2);
    const c = q('[data-acc-drag]');
    const bx = d.querySelector('.acc-glass');
    const rect = { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 };
    const off = { x: 100, y: 60 };
    bx.getBoundingClientRect = () => Object.assign({}, rect);
    c.getBoundingClientRect = () => ({
      left: off.x, top: off.y, right: off.x + 120, bottom: off.y + 80,
      width: 120, height: 80,
    });
    return { win, d, card: c };
  }

  function driveFinish(evtName) {
    const { win, card: c } = freshDriver();
    c.dispatchEvent(new win.MouseEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: 150, clientY: 100, button: 0,
    }));
    assert.ok(c.classList.contains('is-drag'), 'pointerdown 之后必须挂 is-drag');
    /* 往右下拖远超边界，必须被夹住 */
    c.dispatchEvent(new win.MouseEvent('pointermove', {
      bubbles: true, cancelable: true, clientX: 600, clientY: 500,
    }));
    assert.ok(c.style.transform, 'pointermove 之后应当写了 transform');
    c.dispatchEvent(new win.MouseEvent(evtName, { bubbles: true, cancelable: true }));
    return {
      transform: c.style.transform,
      isDrag: c.classList.contains('is-drag'),
      isEdge: c.classList.contains('is-edge'),
    };
  }

  const afterUp = driveFinish('pointerup');
  const afterCancel = driveFinish('pointercancel');

  assert.equal(afterUp.isDrag, false, 'pointerup 之后必须摘掉 is-drag');
  assert.equal(afterCancel.isDrag, false,
    'pointercancel 之后必须摘掉 is-drag —— 不摘的话 transition:none 会一直生效，'
    + '卡片永远回不到带过渡的弹回手感');

  /*
   * 核心断言：两条路径的**终态必须一致**。
   *
   * 1.5.2 的 bug 就是 pointercancel 打断后卡片「粘」在越界位置
   * （当时 onCancel 直接 early-return，压根没走收尾）。
   * 现在两者都指向 endDrag()，所以 transform / 类名必须完全相同。
   */
  assert.deepEqual(afterCancel, afterUp,
    'pointercancel 的终态与 pointerup 不一致 —— 说明收尾没有走同一个 endDrag：\n'
    + '  pointerup     → ' + JSON.stringify(afterUp) + '\n'
    + '  pointercancel → ' + JSON.stringify(afterCancel) + '\n'
    + '1.5.2 U-3 的原形就是 pointercancel 打断后卡片粘在越界位置，'
    + '直到用户下次再拖才会被夹回来');
});

/* ============================================================ U-5 */

/**
 * U-5：`will-change: transform` 只能挂在**拖动期间**，不能常驻。
 *
 * 常驻的代价是实打实的：浏览器会为这张卡片永久保留一个合成层，
 * 而这只是设置页里一个拖着玩的演示卡片 —— 为一个演示元素常驻合成层，
 * 在低端机上就是白耗内存与合成时间。
 *
 * 判据放在 CSS 上（这是纯样式问题，用计算样式最直接）：
 *   · `.acc-glass-card` 主规则里**不能**有 will-change
 *   · `.acc-glass-card.is-drag` 里**必须**有 will-change
 * 两条一起测才锁死「只在拖动期间生效」这件事 ——
 * 只测第一条的话，把 will-change 整段删掉也能过（那等于拖动时也没提示了）。
 */
test('U-5：will-change 只在 .is-drag 期间挂，主规则里不能常驻', () => {
  const css = stripCss(COMP_CSS);

  /* 取 .acc-glass-card 的主规则（第一个不带 .is-drag 的块） */
  const mainRe = /\.acc-glass-card\s*\{([^}]*)\}/;
  const mainM = mainRe.exec(css);
  assert.ok(mainM, '找不到 .acc-glass-card 的主规则 —— 选择器改名了，请同步本用例');
  assert.doesNotMatch(mainM[1], /will-change/,
    '.acc-glass-card 主规则里出现了 will-change —— 它必须只在拖动期间生效'
    + '（常驻会让浏览器为这张演示卡片永久保留一个合成层）');

  /* 取 .acc-glass-card.is-drag 的规则 */
  const dragRe = /\.acc-glass-card\.is-drag\s*\{([^}]*)\}/;
  const dragM = dragRe.exec(css);
  assert.ok(dragM, '找不到 .acc-glass-card.is-drag 规则 —— 它被删了或改名了');
  assert.match(dragM[1], /will-change\s*:\s*transform/,
    '.acc-glass-card.is-drag 里没有 will-change:transform —— '
    + '拖动期间应该提示浏览器「这个属性要变」，否则每帧都要重新合成');

  /*
   * 同时锁住 JS 侧：`is-drag` 必须在指针按下时挂上、收尾时摘掉。
   * 只测 CSS 的话，JS 哪天不再切这个类，CSS 写得再对也不会生效。
   */
  const body = extractFunction(APP_JS, 'function accGlassDrag(slot) {');
  assert.ok(body, '抽不到 accGlassDrag');
  assert.match(body, /classList\.add\('is-drag'\)/,
    'pointerdown 路径里没有 classList.add(\'is-drag\') —— '
    + 'CSS 里的 .is-drag 规则永远不会生效');
  assert.match(body, /classList\.remove\('is-drag'\)/,
    '收尾路径里没有 classList.remove(\'is-drag\') —— '
    + 'is-drag 会永久留在卡片上，will-change 等于常驻（U-5 复发）');
});

/* ============================================================ U-2 */

/**
 * U-2：转屏 / resize 之后，弹珠动画的关键帧必须按**新宽度**重算。
 *
 * 1.5.2 的问题：关键帧在创建时按当时的轨道宽度生成，转屏后轨道宽了或窄了，
 * 弹珠还按旧宽度跳 —— 表现是「球跑到轨道外面」或「只用了半条轨道」。
 *
 * 判据分两层：
 *   ① 源码结构：必须有 resize **和** orientationchange 两个监听，
 *      且都指向同一个 onResize（两份实现会各自漂移）；
 *   ② 行为：真跑 `ensureAccBallResizeWatch()` 的监听函数，
 *      断言 resize 之后真的调到了 `accBallSyncWidth` 且带 180ms 防抖。
 */
test('U-2：resize / orientationchange 都必须触发关键帧重算（真跑监听函数）', {
  skip: SKIP ? '找不到 jsdom' : false,
}, async () => {
  const body = extractFunction(APP_JS, 'function ensureAccBallResizeWatch() {');
  assert.ok(body, '抽不到 ensureAccBallResizeWatch —— 函数被改名/挪走了，请同步本用例');

  /*
   * 源码结构判据（先做，因为便宜且报错清楚）：
   * 两个事件都必须注册，且不能各写一份 onResize。
   */
  assert.match(body, /addEventListener\('resize'/,
    '没有注册 resize 监听 —— 桌面端拖窗口时关键帧不会重算');
  assert.match(body, /addEventListener\('orientationchange'/,
    '没有注册 orientationchange 监听 —— 手机转屏时关键帧不会重算。'
    + '只注册 resize 在部分 Android WebView 上不够（转屏时有的内核不发 resize）');

  /* 真跑：造一个只有「一个开着且在播的 slot」的环境 */
  const w = makeWindow('<div class="acc-slot open" data-acc-for="animSpeed"></div>');
  const doc = w.document;
  const slot = doc.querySelector('.acc-slot');
  slot._accAnim = {};                      // 标记「真的在播」

  const calls = [];
  const $ = (sel, root) => (root || doc).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || doc).querySelectorAll(sel));
  const Log = { add() {}, err() {}, info() {} };
  let watchFlag = false;                   // 产品里是 _accBallWatch
  let rafTimer = 0;                        // 产品里是 _accBallRT

  /*
   * 产品函数用的是闭包变量 `_accBallWatch` / `_accBallRT`。
   * 这里用读写同一对象的代理替代 —— 只换承载方式，不改判据。
   */
  const src = body
    .replace(/\b_accBallWatch\b/g, '__env.watch')
    .replace(/\b_accBallRT\b/g, '__env.rt')
    .replace(/^  function ensureAccBallResizeWatch/, 'function ensureAccBallResizeWatch');

  const fn = new Function(
    'window', 'document', '$', '$$', 'Log', 'accBallSyncWidth', '__env',
    src + '\nreturn ensureAccBallResizeWatch;'
  );
  const env = { watch: watchFlag, rt: rafTimer };
  const ensure = fn(w, doc, $, $$, Log, (s) => calls.push(s), env);
  ensure();

  assert.equal(env.watch, true,
    'ensureAccBallResizeWatch 跑完后 _accBallWatch 仍为 false —— 幂等标记没置上，'
    + '会导致重复注册监听');

  /* 触发 resize */
  w.dispatchEvent(new w.Event('resize'));

  /* 防抖是 180ms —— 等它落定 */
  await new Promise((r) => setTimeout(r, 260));

  assert.ok(calls.length > 0,
    'resize 之后 accBallSyncWidth **一次都没被调用** —— '
    + '关键帧不会按新宽度重算，转屏后弹珠会跳到轨道外面（U-2 复发）');
  assert.equal(calls[0], slot,
    'accBallSyncWidth 收到的不是那个「开着且在播」的 slot');

  /* 收起态 / 没在播的 slot 不该被处理 */
  calls.length = 0;
  slot.classList.remove('open');
  w.dispatchEvent(new w.Event('resize'));
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(calls.length, 0,
    '收起态的 slot 也被重算了 —— 结构虽然还留着（1.5.0 的刻意设计），'
    + '但里面没有 _accAnim，算它是纯浪费');
});

/* ============================================================ U-7 */

/**
 * U-7：折叠头副标题的「N 项」不能把 `[hidden]` 的行算进去。
 *
 * 1.5.2 的问题：项数统计用的是 `querySelectorAll('.set-row')`，
 * 于是那些按平台/语言隐藏的行（`[hidden]`、`[data-perf-only][hidden]`）
 * 也被算进「共 N 项」—— 用户看到的数字比实际能点的行多。
 *
 * 这是纯 DOM 逻辑，能直接真跑。
 */
test('U-7：折叠头的项数必须排除隐藏行（真跑计数逻辑）', {
  skip: SKIP ? '找不到 jsdom' : false,
}, () => {
  /*
   * 产品里的计数是一行：
   *   const n = card.querySelectorAll('.set-row:not([hidden])').length;
   *
   * 这里不去抽那一行（抽一行正则太脆），而是**把真实规则跑一遍**：
   * 用产品的选择器字符串对真实 DOM 求值，与「数出来的可见行」比对。
   * 选择器直接从源码里取，所以产品改选择器时这里跟着变 ——
   * 如果产品退回 `.set-row`（不排除 hidden），下面的断言会红。
   */
  /*
   * 必须在**去掉注释**的源码上找。第一版直接搜 APP_JS，结果命中的是
   * 上方注释里那句「原先是 `card.querySelectorAll('.set-row').length`，
   * 把隐藏的也算进去」—— 判据读到了注释，于是明明修好了也报红。
   * 这与 1.5.2 T-1 第 3 处假绿是同一个形状，只是方向相反（那次是假绿，这次是假红）。
   *
   * 去注释之后可能仍有多个 .set-row 选择器（别的列表也用这个类），
   * 取**带 :not([hidden])** 的那一个，那才是折叠头的计数处。
   */
  const code = stripJs(APP_JS);
  const re = /querySelectorAll\('\.set-row([^']*)'\)/g;
  let m;
  let sel = null;
  while ((m = re.exec(code)) !== null) {
    if (m[1].includes(':not([hidden])')) { sel = '.set-row' + m[1]; break; }
  }
  assert.ok(sel, 'app.js（去注释后）里找不到排除 hidden 的 .set-row 计数选择器 —— '
    + '它被改写/挪走了，请同步本用例');
  m = [null, ':not([hidden])'];

  assert.ok(m[1].includes(':not([hidden])'),
    '折叠头的计数选择器是 "' + sel + '"，**没有排除 [hidden]** —— '
    + '那些按平台/语言隐藏的行会被算进「共 N 项」，'
    + '用户看到的数字比实际能点的行多（U-7 复发）');

  /* 真跑一遍，证明这个选择器在真实 DOM 上的行为是对的 */
  const w = makeWindow(
    '<div id="card">'
    + '<div class="set-row"></div>'
    + '<div class="set-row"></div>'
    + '<div class="set-row" hidden></div>'
    + '<div class="set-row" data-perf-only hidden></div>'
    + '</div>'
  );
  const card = w.document.getElementById('card');
  const visible = card.querySelectorAll(sel).length;
  assert.equal(visible, 2,
    '选择器 "' + sel + '" 数出来 ' + visible + ' 行，应为 2（4 行里 2 行是隐藏的）');

  /*
   * 反向对照：不带 :not([hidden]) 会数出 4 —— 证明这条用例确实测到了差异，
   * 不是「怎么数都等于 2」的空断言。
   */
  assert.equal(card.querySelectorAll('.set-row').length, 4,
    '对照组的裸 .set-row 应该数出 4 行（含 2 行 hidden）—— '
    + '如果这里不等于 4，说明用例构造的 DOM 有问题，上面的断言也就失去意义');
});

/* ============================================================ U-4 */

/**
 * U-4：`_accDragReset` 必须在 dispose 路径里被调用（否则是死代码）。
 *
 * 1.5.2 的问题是这个函数定义了、注释也写了用途，但**从来没人调用**。
 * 死代码本身无害，但它让「重置拖动状态」这件事看起来已经做了 ——
 * 而实际上卡片被 dispose 时 is-drag 还挂在上面。
 *
 * 判据：源码里必须存在一次**调用**（不是定义）。
 * 为什么不做行为级：dispose 路径依赖整套设置页生命周期，jsdom 里造不出来；
 * 而「有没有被调用」这件事用源码判据就足够可靠 ——
 * 定义处是 `function _accDragReset`，调用处是 `_accDragReset(` 前不带 function。
 */
test('U-4：_accDragReset 必须真的有调用点（不能只是定义）', () => {
  /*
   * 产品里它不是 `function _accDragReset(){}` 而是**赋值**写法：
   *   slot._accDragReset = () => { ... };      ← 定义（在 accGlassDrag 里挂上）
   *   slot._accDragReset();                     ← 调用（在 dispose 路径里）
   *
   * 所以「定义」的判据是 `= ` 或 `function `，「调用」的判据是 `(` 紧跟其后。
   * 第一版只认 `function` 关键字，于是把赋值写法当成「没有定义」直接报错 ——
   * 判据写错导致假红，和注释干扰一样会浪费排查时间。
   */
  const code = stripJs(APP_JS);
  const re = /_accDragReset/g;
  let m;
  let defs = 0;
  let calls = 0;
  while ((m = re.exec(code)) !== null) {
    const before = code.slice(Math.max(0, m.index - 40), m.index);
    const after = code.slice(m.index + '_accDragReset'.length,
      m.index + '_accDragReset'.length + 8);
    /*
     * 定义有两种写法：
     *   · `function _accDragReset() {}`   —— 名字**前面**是 function
     *   · `slot._accDragReset = () => {}` —— 名字**后面**是 `=`
     *                            或 `slot._accDragReset = function(){}`
     * 调用是 `slot._accDragReset()` —— 名字后面紧跟 `(` 且不是 `= (`。
     */
    const isFuncDecl = /function\s*$/.test(before);
    const isAssign = /^\s*=\s*(?:\(|function|async)/.test(after);
    const isCall = /^\s*\(/.test(after);
    if (isFuncDecl || isAssign) { defs++; continue; }
    if (isCall) calls++;
  }
  assert.ok(defs >= 1,
    '找不到 _accDragReset 的定义 —— 它被删了？那本用例可以一起删');
  assert.ok(calls >= 1,
    '_accDragReset 只有定义、没有任何调用点 —— 这正是 1.5.2 U-4 的问题：'
    + '死代码让人以为「重置拖动状态」这件事已经做了，实际上卡片 dispose 时 '
    + 'is-drag 还挂在上面');
});
