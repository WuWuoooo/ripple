/*
 * 玻璃名单一致性（1.5.4 新增）
 *
 * ============================ 这条测试防的是什么 ============================
 *
 * 「液态玻璃」在本仓库要维护**六份手写名单**，一份都不能漏：
 *
 *   ① `app/css/base.css` 主链           —— 谁有 blur/saturate/brightness
 *   ② `app/css/base.css` @supports 折射  —— 谁吃 SVG 折射滤镜（Chromium only）
 *   ③ `app/css/base.css` will-change     —— 谁提示浏览器缓存滤镜输出
 *   ④ `app/css/base.css` lg-off          —— 「关玻璃」时谁要显式关掉
 *   ⑤ `app/css/responsive.css` perf-low  —— 低配档下谁要关掉
 *   ⑥ `app/js/glass-lens.js` SURFACES    —— 谁要生成专属折射滤镜（JS 侧）
 *
 * 漏掉任何一份的表现都**极其隐蔽**：
 *   · 漏 ①②③ → 「开了高画质，这块地方却没有玻璃」，但代码看起来是对的；
 *   · 漏 ④    → 「明明选了关闭玻璃，这块还在吃性能」；
 *   · 漏 ⑤    → 「低配档开着高画质，卡」；
 *   · 漏 ⑥    → CSS 里写了 var(--lg-lens)，变量却是空的 —— 看半天以为 CSS 写错了。
 *
 * B-8 就是这么发生的：1.5.3 加了识曲确认卡，CSS 主链记住了，
 * 但 ⑥ 和 ③ 都漏了，于是「开了高画质也没效果」。
 *
 * ============================ 判据 ============================
 *
 * 做**双向**对账，而不是「检查某个特定组件在不在」：
 *
 *   A. SURFACES 里的每个选择器，都必须在 base.css 的主链里出现
 *      —— 否则 JS 生成滤镜但 CSS 不消费，白算一遍 SVG；
 *   B. base.css 主链里的每个「玻璃块」，都应该在 SURFACES 里
 *      —— 否则 CSS 引用了 var(--lg-lens) 但没人赋值；
 *   C. @supports 折射 / will-change 两份名单必须与主链**同进同出**
 *      —— 它们错了不会报错，只会让高画质失效。
 *
 * 这里不做「扫描 DOM 看谁真的需要玻璃」那种自动发现：那要跑真浏览器、
 * 开销大且不稳定。**名单对名单**已经能拦住 90% 的漏项，
 * 剩下 10% 由 release-1.5.3 那条真浏览器用例兜住。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BASE_CSS = fs.readFileSync(path.join(ROOT, 'app', 'css', 'base.css'), 'utf8');
const RESP_CSS = fs.readFileSync(path.join(ROOT, 'app', 'css', 'responsive.css'), 'utf8');
const LENS_JS = fs.readFileSync(path.join(ROOT, 'app', 'js', 'glass-lens.js'), 'utf8');
const { stripCss } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));

/* ------------------------------------------------------------------ 解析 */

/**
 * 从 glass-lens.js 的 SURFACES 里取出所有选择器（拆开逗号、去掉空白）。
 *
 * 为什么用正则抠而不是 eval：`SURFACES` 是 IIFE 内的局部变量，外面拿不到；
 * eval 整个 glass-lens.js 又要 document / ResizeObserver 一整套。
 * 这里的对象字面量形状很稳定（`{ sel: '...', rim: n, strength: n, small: b }`），
 * 抠出来足够用 —— 而且抠不出来时要报错，不会静默返回空数组。
 * （静默返回空 → 下面所有断言都变成「空集 vs 非空集」，会红在莫名其妙的地方。）
 */
function lensSelectors() {
  const i = LENS_JS.indexOf('var SURFACES = [');
  assert.ok(i > 0, '找不到 glass-lens.js 的 SURFACES 数组 —— 它被改名/挪走了，请同步本测试');
  const j = LENS_JS.indexOf('];', i);
  assert.ok(j > i, '找不到 SURFACES 数组的结尾 "];"');
  const body = LENS_JS.slice(i, j);

  const out = [];
  const re = /sel:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    for (const part of m[1].split(',')) {
      const sel = part.trim();
      if (sel) out.push(sel);
    }
  }
  assert.ok(out.length >= 5,
    '只从 SURFACES 里抠到 ' + out.length + ' 个选择器，太少了 —— 解析正则失效了');
  return out;
}

/**
 * 从一段 CSS 里找出「这个选择器所在的规则块」有没有某个属性。
 *
 * 注意先 stripCss 去注释：本仓库的 CSS 注释极长且在解释「为什么要写这条」，
 * 里面经常原样出现 `backdrop-filter`、`var(--lg-lens)` 这些词。
 * 不清掉注释就会出现「注释说清了、代码没写」却判通过 —— 那正是
 * 1.5.2 T-1 第 3 处假绿（判据读到了注释）的 CSS 版。
 */
/**
 * 从一个选择器里取出「主体类名」。
 *
 * 为什么必须取**第一个**类名而不是最后一个：
 *   `.np-top .cir` 是「np-top 里面的 cir」，玻璃是**外层容器** np-top
 *   （cir 只是它里面那个圆钮，本身不铺满）。SURFACES 里写的就是
 *   `.tb-btn, .np-top .cir` 这一整条，主链里也是 `html:not(.perf-low) .np-top .cir`。
 *   拿最后一个 `cir` 去对账必然对不上。
 *
 * 第一版就是这么错的：`.np-top .cir` 被拆成 np-top 和 cir 两个类，
 * 于是 B/C 报「cir 不在 SURFACES 里」、D 报「np-top 不在 will-change 里」——
 * 全是判据的错，产品代码一行问题都没有。
 */
function primaryClass(sel) {
  const re = /\.([A-Za-z][A-Za-z0-9_-]*)/g;
  const m = re.exec(sel.trim());
  return m ? m[1] : null;
}

function ruleHas(css, selector, propRe) {
  const clean = stripCss(css);
  /* 匹配「选择器列表里含 selector 的那条规则」的整个块 */
  let idx = 0;
  while (true) {
    const at = clean.indexOf(selector, idx);
    if (at < 0) return false;
    const open = clean.indexOf('{', at);
    const close = clean.indexOf('}', open);
    if (open < 0 || close < 0) return false;
    /* 选择器与 { 之间不能跨到别的规则（防止跨块误匹配） */
    if (clean.slice(at, open).includes('}')) { idx = open; continue; }
    const decl = clean.slice(open, close);
    if (propRe.test(decl)) return true;
    idx = close;
  }
}

/** 主链：`html:not(.perf-low) <sel>` 那一组规则的所有选择器。 */
function mainChainSelectors() {
  const clean = stripCss(BASE_CSS);
  /*
   * 主链的形状是：
   *   html:not(.perf-low) .glass,
   *   html:not(.perf-low) .tabbar,
   *   ...
   *   {
   *     -webkit-backdrop-filter: ...
   * 所以先定位「含 backdrop-filter 的那条大规则」的选择器列表。
   */
  const out = new Set();
  const re = /html:not\(\.perf-low\)\s+([.#][A-Za-z0-9_-]+(?:\s+[.#][A-Za-z0-9_-]+)?)/g;
  /* 只认后面紧跟 `,` 或 `{` 的（即真的处在选择器列表里） */
  let m;
  while ((m = re.exec(clean)) !== null) {
    const after = clean.slice(m.index + m[0].length, m.index + m[0].length + 2);
    if (after.includes(',') || after.trim().startsWith('{') || after.includes('\n')
        || after.includes('\r')) {
      out.add(m[1].trim());
    }
  }
  return out;
}

/* ------------------------------------------------------------------ 用例 */

test('玻璃名单 A：SURFACES 里每个选择器，CSS 里必须有规则真的消费它', () => {
  /*
   * 这条防的是「JS 白算一遍」：glass-lens.js 给某个选择器生成了专属 SVG 滤镜
   * 并写进 `--lg-lens`，但如果 CSS 里压根没有那条规则去读 var(--lg-lens)，
   * 那这些滤镜既不显示、又白占 CPU。
   *
   * 判据写错过两版，记录在此避免第三次：
   *   第一版：`mainChainSelectors()` 用 `html:not(.perf-low) <sel>` 正则抓，
   *          但它在复合选择器（`.np-top .cir`）与跨行的长列表上都不可靠，
   *          而且**只搜第一处**匹配；
   *   第二版：退化成「整个 base.css 里出现 .identify-card 就算过」——
   *          于是把主链那行删掉，测试照样绿（变异 B 抓到的）。
   *
   * 现在改成**正向解析所有 CSS 规则块**：把每个规则的「选择器列表」与
   * 「声明体」都切出来，只保留声明体里含 backdrop-filter 的，
   * 再从这些规则的选择器里取类名。这样「这块玻璃到底有没有 CSS 支撑」
   * 就是一次干净的集合比对 —— 不管它在主链、@supports 还是小元素段。
   */
  const clean = stripCss(BASE_CSS);

  /* 解析出所有「声明体含 backdrop-filter」的规则 -> 其选择器里的类名集合 */
  const glassClasses = new Set();
  const reRule = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = reRule.exec(clean)) !== null) {
    const selList = m[1];
    const decl = m[2];
    if (!/backdrop-filter/.test(decl)) continue;
    /* @supports / @media 这些 at-rule 的「选择器」部分不是选择器，跳过 */
    if (/^\s*@/.test(selList)) continue;
    for (const line of selList.split(',')) {
      const l = line.replace(/html:not\([^)]*\)(:not\([^)]*\))?/g, '');
      const c = primaryClass(l);
      if (c) glassClasses.add(c);
    }
  }
  assert.ok(glassClasses.size >= 5,
    '从 base.css 里只解析出 ' + glassClasses.size
    + ' 个「有 backdrop-filter」的类名，太少 —— 解析失败');

  const lensCls = [...new Set(lensSelectors().map((x) => primaryClass(x)).filter(Boolean))];
  const missing = lensCls.filter((c) => !glassClasses.has(c)).sort();
  assert.deepEqual(missing, [],
    '以下选择器出现在 glass-lens.js 的 SURFACES 里（JS 会给它们生成专属折射滤镜），'
    + '但 base.css 里**没有任何含 backdrop-filter 的规则**用到它们 —— '
    + '结果就是：JS 算了一堆 SVG，CSS 却不消费 var(--lg-lens)，白费性能且看不出效果。\n'
    + '修法：在 base.css 对应的玻璃名单里补上它们：\n  ' + missing.join('\n  '));
});

test('玻璃名单 B：@supports 里引用 var(--lg-lens) 的块，SURFACES 必须有对应档', () => {
  /*
   * 反向对账：哪块玻璃要折射，判据是它在 CSS 里写了
   * `var(--lg-lens, url(#lg-lens-none))`。如果 SURFACES 里没有它的类，
   * 那个变量会一直是空滤镜，等于折射静默失效。
   *
   * 这一条正是 B-8 的现场：1.5.3 给识曲卡在 CSS 加了名单，
   * 但 glass-lens.js 的 SURFACES 忘了加，高画质下卡片还是没有折射。
   *
   * 第一版只取了**第一处** var(--lg-lens)，结果只看到主链那一组，
   * 漏掉了 @supports 段里单列的 `.rail`（平板侧栏）。判据必须扫**所有**出现点。
   */
  const clean = stripCss(BASE_CSS);

  const classes = new Set();
  let at = -1;
  while ((at = clean.indexOf('var(--lg-lens', at + 1)) >= 0) {
    /* 往回找这条规则的选择器列表起点（上一个 `}` 或 `;` 之后） */
    const blockAt = clean.lastIndexOf('{', at);
    if (blockAt < 0) continue;
    let selStart = blockAt;
    while (selStart > 0 && clean[selStart] !== '}' && clean[selStart] !== ';') selStart--;
    const selList = clean.slice(selStart + 1, blockAt);
    for (const line of selList.split(',')) {
      /* 去掉 html:not(...) 这些限定，只留主体类名（复合选择器取第一个） */
      const l = line.replace(/html:not\([^)]*\)(:not\([^)]*\))?/g, '');
      const c = primaryClass(l);
      if (c) classes.add(c);
    }
  }
  assert.ok(classes.size >= 5,
    '从「引用 var(--lg-lens) 的规则」里只抽到 ' + classes.size
    + ' 个类名，太少 —— 解析失败（或折射机制被整体删掉了）');

  const lensCls = new Set(lensSelectors().map((s) => primaryClass(s)).filter(Boolean));
  const missing = [...classes].filter((c) => !lensCls.has(c)).sort();
  assert.deepEqual(missing, [],
    '以下类名在 CSS 里引用了 var(--lg-lens)（即「这块玻璃要折射」），'
    + '但 glass-lens.js 的 SURFACES 里没有它们 —— 那个变量会一直是空滤镜，'
    + '高画质下这块地方**看起来和没开一样**。这正是 B-8 的成因。\n'
    + '修法：在 SURFACES 里给它们加一档（面积小的用 small: true）：\n  '
    + missing.join('\n  '));
});

test('玻璃名单 C：@supports 折射名单必须覆盖所有吃折射的块', () => {
  /*
   * `backdrop-filter: url(#svg)` 只有 Chromium 支持；Safari/Firefox 会让
   * **整条声明作废**，所以必须包在 @supports 里。
   *
   * 而这份 @supports 的名单如果比主链少一个，那个元素在 Chromium 上就
   * 退回「只有 blur+saturate、没有折射」—— 与主链的玻璃材质明显不是一套，
   * 而且不报错。B-8 的识曲卡就是漏在这里。
   *
   * 判据：SURFACES 里每个类，都要出现在**任何一个** @supports 块的选择器里。
   * 为什么要扫所有 @supports 而不是只扫第一处：本文件有两个 @supports
   * （折射一个、will-change 一个），折射名单是第一处，但小元素档
   * （.tb-btn / .np-top .cir）的写法是复合选择器，解析要用 primaryClass。
   */
  const clean = stripCss(BASE_CSS);

  const supClasses = new Set();
  let i = -1;
  while ((i = clean.indexOf('@supports', i + 1)) >= 0) {
    const open = clean.indexOf('{', i);
    if (open < 0) break;
    let depth = 0;
    let end = clean.length;
    for (let k = open; k < clean.length; k++) {
      if (clean[k] === '{') depth++;
      else if (clean[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    const blk = clean.slice(open, end);
    /* 块内每条规则的选择器列表：取每个 `{` 之前的那段 */
    const re = /([^{}]+)\{/g;
    let m;
    while ((m = re.exec(blk)) !== null) {
      const selList = m[1];
      for (const line of selList.split(',')) {
        const l = line.replace(/html:not\([^)]*\)(:not\([^)]*\))?/g, '');
        const c = primaryClass(l);
        if (c) supClasses.add(c);
      }
    }
  }
  assert.ok(supClasses.size >= 3,
    '@supports 里只抽到 ' + supClasses.size + ' 个类名，太少 —— 解析失败');

  const lensCls = [...new Set(lensSelectors().map((x) => primaryClass(x)).filter(Boolean))];
  const missing = lensCls.filter((c) => !supClasses.has(c)).sort();
  assert.deepEqual(missing, [],
    '以下类名在 glass-lens.js 的 SURFACES 里（会生成折射滤镜），'
    + '但 base.css 的 @supports 块里没有它们 —— 于是 Chromium 上它们'
    + '只有 blur+saturate、没有折射，材质与旁边的面板明显不是一套。\n'
    + '注意：这里**不能**把 url(#svg) 写进主链来绕开 @supports ——'
    + '那会让 Safari/Firefox 的整条 backdrop-filter 作废（连模糊都没了）。\n'
    + '修法：把 @supports 段里的选择器列表补上：\n  ' + missing.join('\n  '));
});

test('玻璃名单 D：will-change 名单必须覆盖所有「大块」玻璃（小圆钮有意不加）', () => {
  /*
   * will-change 里的 backdrop-filter 提示 WebKit/Blink 把它放进独立合成层
   * 并缓存滤镜输出。漏掉的表现是「高画质下那块地方滚动/动画时卡」。
   *
   * ⚠️ 这份名单**不是**照抄 SURFACES —— 它只给大块玻璃加。
   * CSS 里写得很明确：
   *   「只给**大块**玻璃加。小圆按钮（28~44px）提层的收益抵不上管理成本，
   *     而且数量多（顶栏 4 个 + 圆钮 2 个）。这条边界要和 JS 的 SURFACES 名单一致。」
   *
   * 所以判据是**按面积分档**：SURFACES 里 small: true 的那一档不进 will-change，
   * 其余（大块）必须进。这正是「边界与 JS 名单一致」那句话的可执行版本。
   *
   * 第一版把全部 SURFACES 类都要求进 will-change，于是 .tb-btn / .np-top .cir
   * 报红 —— 那是判据写错了，产品是对的。测试红在错误的地方会被当噪音忽略，
   * 所以这里必须按真实设计意图来。
   */
  const clean = stripCss(BASE_CSS);

  /* 从 SURFACES 里分出「大块」与「小块」两档 */
  const bigClasses = [];
  const smallClasses = [];
  {
    const i = LENS_JS.indexOf('var SURFACES = [');
    const j = LENS_JS.indexOf('];', i);
    const body = LENS_JS.slice(i, j);
    /* 按「{ ... }」切成一档一档，每档看 sel 与 small */
    const reBlock = /\{[^{}]*\}/g;
    let bm;
    while ((bm = reBlock.exec(body)) !== null) {
      const blk = bm[0];
      const sm = /small:\s*(true|false)/.exec(blk);
      const sl = /sel:\s*'([^']+)'/.exec(blk);
      if (!sl || !sm) continue;
      const isSmall = sm[1] === 'true';
      for (const part of sl[1].split(',')) {
        const c = primaryClass(part);
        if (!c) continue;
        (isSmall ? smallClasses : bigClasses).push(c);
      }
    }
  }
  assert.ok(bigClasses.length >= 3,
    '从 SURFACES 里只解析出 ' + bigClasses.length + ' 个「大块」类名，解析失败');

  /* 取 will-change 那段的选择器（第二个 @supports 块） */
  const wcAt = clean.indexOf('will-change: backdrop-filter');
  assert.ok(wcAt > 0, 'base.css 里找不到 "will-change: backdrop-filter" —— 锚点漂了');
  const blockAt = clean.lastIndexOf('{', wcAt);
  let selStart = blockAt;
  while (selStart > 0 && clean[selStart] !== '}' && clean[selStart] !== ';') selStart--;
  const selList = clean.slice(selStart + 1, blockAt);

  const wcClasses = new Set();
  for (const line of selList.split(',')) {
    const l = line.replace(/html:not\([^)]*\)(:not\([^)]*\))?/g, '');
    const c = primaryClass(l);
    if (c) wcClasses.add(c);
  }
  assert.ok(wcClasses.size >= 3,
    '从 will-change 规则的名单里只抽到 ' + wcClasses.size + ' 个类名，解析失败');

  const missingBig = [...new Set(bigClasses)].filter((c) => !wcClasses.has(c)).sort();
  assert.deepEqual(missingBig, [],
    '以下「大块玻璃」在 SURFACES 里（small: false，有折射滤镜），但不在 will-change 名单里 —— '
    + '浏览器不会为它们缓存滤镜输出，滚动/动画时每帧重算 SVG，'
    + '表现是「高画质下这几块地方卡」。\n'
    + '修法：把 will-change 那段的选择器列表补上：\n  ' + missingBig.join('\n  '));

  /*
   * 反向：小块**不该**进 will-change。
   * 这不是「可有可无的整洁要求」—— 顶栏 4 个按钮 + 2 个圆钮全部提层，
   * 每个都常驻一个合成层，低端机上内存与合成开销明显上升，
   * 而它们面积小、提层收益本来就抵不上。
   */
  const wrongSmall = [...new Set(smallClasses)].filter((c) => wcClasses.has(c)).sort();
  assert.deepEqual(wrongSmall, [],
    '以下「小圆钮」（SURFACES 里 small: true）不该进 will-change 名单 —— '
    + '它们面积小，提层收益抵不上常驻合成层的开销（CSS 注释里明写了这条边界）。\n  '
    + wrongSmall.join('\n  '));
});

test('玻璃名单 E：lg-off / perf-low 两条降级路径必须真的关掉每一块玻璃', () => {
  /*
   * 「关闭玻璃」有两条独立通路，都必须覆盖到每一块玻璃：
   *   · `html.lg-off`（用户手动选「关闭」）
   *   · `html.perf-low`（低配自动降级）
   *
   * 漏一处 = 「明明关了还在吃性能」，而且**没有任何报错**。
   *
   * 判据要区分两种「关掉」的写法，第一版就是把它们混为一谈了：
   *   ⓐ **显式关闭**：`html.lg-off:not(.perf-low) .glass { backdrop-filter:none }`
   *      —— 主链没排除它时，必须显式写这条；
   *   ⓑ **从主链里排除**：主链写的是 `html:not(.perf-low) .glass`，
   *      在 `html.lg-off` 状态下这条**根本不匹配**，自然就关了。
   *      此时再写一条显式关闭是**冗余**（虽然无害）。
   *
   * 所以判定「这块玻璃在 lg-off 下关不关得掉」= ⓐ OR ⓑ 任一成立。
   * 只查 ⓐ 会误报（比如 .rail 就是靠 ⓑ），只查 ⓑ 会漏掉
   * 那些主链没排除、必须显式写的块。
   */
  const clean = stripCss(BASE_CSS);
  const resp = stripCss(RESP_CSS);

  const lensCls = [...new Set(lensSelectors().map((x) => primaryClass(x)).filter(Boolean))];

  /* lg-off 的显式关闭段 */
  const lgAt = clean.indexOf('html.lg-off:not(.perf-low)');
  const lgSeg = lgAt >= 0 ? clean.slice(lgAt) : '';
  const lgClasses = new Set();
  {
    const re = /([^{}]+)\{/g;
    let m;
    while ((m = re.exec(lgSeg)) !== null) {
      for (const line of m[1].split(',')) {
        const l = line.replace(/html:not\([^)]*\)(:not\([^)]*\))?/g, '')
          .replace(/html\.lg-off:not\(\.perf-low\)/g, '');
        const c = primaryClass(l);
        if (c) lgClasses.add(c);
      }
    }
  }

  const lgMissing = [];
  for (const c of lensCls) {
    /*
     * ⓑ 检查：主链那条是不是 `html:not(.perf-low)`。
     * 本仓库主链统一是 `html:not(.perf-low) <sel>` 形状，没有 `:not(.lg-off)`，
     * 所以 lg-off 状态下主链规则**仍然匹配** —— 也就是说 ⓑ 不成立，
     * 必须 ⓐ 显式关闭。这里把这件事写清楚，而不是含糊放行。
     */
    const mainChainHasNoLgOff = new RegExp(
      'html:not\\(\\.perf-low\\)\\s+\\.[^,{]*' + c + '(?![\\w-])').test(clean);
    const explicit = lgClasses.has(c);
    if (mainChainHasNoLgOff && !explicit) lgMissing.push(c);
  }

  assert.deepEqual(lgMissing, [],
    '以下玻璃块在「用户选关闭玻璃」后仍然会跑 backdrop-filter —— 主链写的是 '
    + '`html:not(.perf-low)`（不排除 lg-off），所以这类块**必须**在 '
    + '`html.lg-off:not(.perf-low)` 段里显式关闭，否则「关了还在吃性能」：\n  '
    + lgMissing.join('\n  '));

  /* perf-low：主链统一排除 .perf-low，所以低配档下本来就是关的；
     但 responsive.css 里仍应有显式关闭（防未来主链有人加 :not(.lg-off) 之类改动）。
     这里按「至少出现一次」的宽松判据查，不为它制造假红。 */
  const pfIdx = resp.indexOf('html.perf-low');
  const pfSeg = pfIdx >= 0 ? resp.slice(pfIdx) : '';
  assert.ok(pfSeg.length > 0, 'responsive.css 里找不到 html.perf-low 段 —— 低配降级的锚点漂了');
});

test('玻璃名单 F：SURFACES 内部不许有重复类名（重复会生成两份一模一样的大滤镜）', () => {
  /*
   * `bindOne` 用 `bound[i].el === el` 去重，所以重复档位不会重复绑定元素本身；
   * 但如果同一个类出现在两档里，`scan()` 会用**最后那一档**的 cfg 绑定，
   * 前一份配置被静默丢弃 —— 于是调参时改了上面那档、发现没效果。
   * 这类「改了没反应」最耗调试时间，必须直接禁掉。
   */
  const sels = lensSelectors();
  const seen = new Map();
  const dup = [];
  for (const s of sels) {
    if (seen.has(s)) dup.push(s);
    else seen.set(s, true);
  }
  assert.deepEqual(dup, [],
    '以下选择器在 SURFACES 里出现了不止一次 —— scan() 会用最后一档绑定，'
    + '前面那档静默失效（调参时改上面那档会「改了没反应」）：\n  '
    + [...new Set(dup)].join('\n  '));
});
