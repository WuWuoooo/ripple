/*
 * M-4 / L-1 / L-2 / L-6 回归护栏：bg-idle 的降级覆盖面必须与 CSS 现实一致。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.4.4 引入了 `html.bg-idle`（后台挂起装饰动画与全屏滤镜），它靠一份
 * **手写选择器清单**决定要关掉哪些 backdrop-filter。审查的 M-4 实测出
 * 三处漏项，其中两处是常驻 DOM：
 *
 *   · .tb-btn        顶栏 4 个圆按钮（带 url(#lg-warp-sm) 折射滤镜）
 *   · .rail         平板/桌面侧栏（min-width:700px 档）
 *   · .modal-wrap   弹窗遮罩 blur(6px)
 *
 * 漏的根因很典型：base.css 把 `.tb-btn` / `.np-top .cir` / `.c-card .c-k`
 * 写在**同一个规则**里，抄名单时只抄了后两个。
 *
 * 1.4.5 的修法除了补三项，还加了一条兜底 `html.bg-idle *` —— 但兜底不等于
 * 可以不维护清单（老 WebView 兼容、可读性）。所以本文件做两件事：
 *
 *   ① **结构判据**：扫全部 CSS 里真正生效的 `backdrop-filter:<非 none>`，
 *      把选择器拆成「部件」，断言每个部件要么在 bg-idle 清单里、要么被
 *      `html.bg-idle *` 那条兜底覆盖。新增滤镜却忘了改降级名单 → 当场红。
 *   ② 钉住 L-1（空操作规则）、L-2（假注释）、L-6（死 CSS）三处修复。
 *
 * 这条测试防的正是 MET-4 结论里那句话：
 *   「凡是『名单 + 手写维护』的机制，都需要配一条『名单与现实一致性』的
 *    元测试 —— 否则漏项是时间问题，不是概率问题。」
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CSS_FILES = ['base.css', 'layouts.css', 'components.css', 'responsive.css'];

function read(f) {
  return fs.readFileSync(path.join(ROOT, 'app', 'css', f), 'utf8');
}
/** 去掉块注释，避免注释里的 `backdrop-filter:` 被当真 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * 从一份 CSS 里抽出所有「真正生效」的 backdrop-filter 声明。
 *
 * 只收非 `none` 的值 —— `backdrop-filter:none` 本身是关闭声明，
 * 它们的存在恰恰说明这一处已经被处理过。
 */
function activeBackdropRules(css) {
  const out = [];
  const src = stripComments(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    const body = m[2];
    /* 只看非 -webkit- 的那一条（两条成对出现，避免重复计数） */
    const dm = /(?:^|;)\s*backdrop-filter\s*:\s*([^;]+)/.exec(';' + body);
    if (!dm) continue;
    const val = dm[1].trim();
    if (/^none\b/.test(val)) continue;
    out.push({ sel, val });
  }
  return out;
}

/**
 * 把一个选择器列表拆成「部件」—— 每个具体选择器的**最后一个简单选择器**。
 *
 * `html:not(.perf-low) .tb-btn, html:not(.perf-low) .np-top .cir` 拆成
 * ['tb-btn', 'np-top .cir']；用来判断「这个部件有没有被 bg-idle 覆盖」。
 */
function partsOf(sel) {
  return sel.split(',').map((s) => s.trim()).filter(Boolean);
}

/* ------------------------------------------------------------ ① M-4 覆盖一致性 */

test('M-4 bg-idle 必须覆盖所有真正生效的 backdrop-filter 部件', () => {
  /*
   * 先收集「全部生效声明」。
   */
  const all = [];
  for (const f of CSS_FILES) {
    for (const r of activeBackdropRules(read(f))) all.push({ file: f, ...r });
  }
  assert.ok(all.length > 0, '一条 backdrop-filter 都没扫到 —— 扫描器失效了');

  /*
   * bg-idle 清单里的部件 + 兜底规则是否存在。
   */
  const resp = stripComments(read('responsive.css'));
  const hasWildcard = /html\.bg-idle\s*\*\s*\{[^}]*backdrop-filter\s*:\s*none/.test(resp);

  /*
   * 收集 bg-idle 显式清单覆盖的部件。
   * 只统计 `html.bg-idle …{ backdrop-filter:none }` 这种规则里的选择器。
   */
  const covered = new Set();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(resp))) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    const body = m[2];
    if (!/backdrop-filter\s*:\s*none/.test(body)) continue;
    if (!/html\.bg-idle/.test(sel)) continue;
    for (const p of partsOf(sel)) {
      /* 'html.bg-idle .tb-btn' → 'tb-btn' */
      const tail = p.replace(/^html\.bg-idle\s*/, '').trim();
      if (tail) covered.add(tail);
    }
  }

  /*
   * 逐条判断：这条声明的每个部件，要么在显式清单里，要么被 `*` 兜底。
   */
  const uncovered = [];
  for (const r of all) {
    for (const part of partsOf(r.sel)) {
      /* 去掉 html:not(.perf-low) 这种前置条件，取真正的部件路径 */
      const tail = part.replace(/^html(?::not\([^)]*\))?\s*/, '').trim();
      if (!tail) continue;
      /*
       * 已经写成 `backdrop-filter:none` 的声明不算「需要覆盖」——
       * 它们本来就不产生模糊（例如 base.css 里 perf-low 段与 .sheet-mask）。
       */
      if (/:\s*none/.test(r.val)) continue;
      if (covered.has(tail)) continue;
      if (hasWildcard) continue;   // 有兜底规则就不算漏
      uncovered.push(r.file + '  ' + tail + '  =>  ' + r.val);
    }
  }

  assert.deepEqual(uncovered, [],
    '以下 backdrop-filter 在后台（html.bg-idle）时仍然开着 —— 用户看不见却有 '
    + 'GPU/显存代价，而且 1.4.4 的 CHANGELOG 宣称「全部挂起」：\n  '
    + [...new Set(uncovered)].join('\n  ')
    + '\n\n修法：把对应选择器加进 responsive.css 的 bg-idle 清单；'
    + '或者保留 `html.bg-idle *` 那条兜底（现在就有）。');
});

test('M-4 bg-idle 的兜底规则必须在（它是不漏项的最终保险）', () => {
  const resp = stripComments(read('responsive.css'));
  assert.match(resp, /html\.bg-idle\s*\*\s*\{[^}]*backdrop-filter\s*:\s*none/,
    '`html.bg-idle *` 兜底规则不见了 —— 那样下次新增滤镜必须记得改名单，'
    + '而这个机制在 1.4.4 已经证明过「人会忘」（漏了 .tb-btn / .rail / .modal-wrap）');
});

test('M-4 三处具体漏项必须有显式条目（不只靠 * 兜底）', () => {
  /*
   * 为什么要单列：`*` 是新加的保险，但老 WebView 不一定支持
   * `:where()`/复杂选择器组合，显式清单是兼容层。而且显式写出来，
   * 下一个人读代码就知道「这三处曾经漏过」。
   */
  const resp = stripComments(read('responsive.css'));
  for (const cls of ['.tb-btn', '.rail', '.modal-wrap']) {
    assert.ok(resp.includes('html.bg-idle ' + cls),
      'bg-idle 清单里没有 ' + cls + ' —— 它在 1.4.4 审查里被实测漏过'
      + '（常驻 DOM 的模糊一直在后台跑）');
  }
});

/* ------------------------------------------------------------ ② L-1 空操作 */

test('L-1 bg-idle 里不允许再出现空操作规则', () => {
  const resp = stripComments(read('responsive.css'));
  const base = stripComments(read('base.css'));
  const layouts = stripComments(read('layouts.css'));
  const comps = stripComments(read('components.css'));
  const allButResp = base + layouts + comps;

  /*
   * 空操作 ①：给 .grain 暂停动画 —— .grain 根本没有 animation。
   */
  const grainPaused = /html\.bg-idle[^{]*\.grain[^{]*\{[^}]*animation-play-state/.test(resp);
  assert.equal(grainPaused, false,
    '.grain 又被加进 animation-play-state 名单了 —— 它没有 animation'
    + '（base.css 里只有 mix-blend-mode + 静态噪点图），这条规则是空操作。'
    + '它真正需要的是 display:none，那条已经有了。');

  /*
   * 空操作 ②：给 .ambient 写 filter:none —— .ambient 从未被设过 filter。
   * 判据是「除 bg-idle 外没有任何规则给 .ambient 设 filter」。
   */
  const ambientHasFilter = /\.ambient\s*\{[^}]*filter\s*:/.test(allButResp);
  const bgIdleAmbientFilter = /html\.bg-idle[^{]*\.ambient[^{]*\{[^}]*filter\s*:\s*none/.test(resp);
  if (bgIdleAmbientFilter) {
    assert.ok(ambientHasFilter,
      'bg-idle 里给 .ambient 写了 filter:none，但没有任何规则给 .ambient 设过 filter ——'
      + ' 这是空操作，会让读代码的人以为「.ambient 的模糊被关掉了」'
      + '（那层 76px 模糊在 1.x 就删了）。要么删掉这条 filter:none，要么先给 .ambient 真的加上 filter。');
  }
});

/* ------------------------------------------------------------ ③ L-2 假注释 */

test('L-2 bg-idle 注释不得再宣称「实色兜底」（它从没实现）', () => {
  const resp = read('responsive.css');
  /*
   * 这条规则的完整性检查：如果注释里说「用 background 实色兜底」，
   * 那对应规则体里就必须真的有 background 声明。
   */
  const i = resp.indexOf('bg-idle');
  assert.ok(i >= 0, '找不到 bg-idle 段');
  const seg = resp.slice(i, i + 4000);
  const claimsFallback = /实色兜底/.test(seg) && !/没有(实色)?兜底|那句是假的|无实色兜底/.test(seg);
  if (claimsFallback) {
    /* 真的宣称了 → 必须真的实现 */
    const glassRule = /html\.bg-idle \.glass[\s\S]{0,400}?\{([^}]*)\}/.exec(seg);
    assert.ok(glassRule && /background\s*:/.test(glassRule[1]),
      '注释宣称「用 background 实色兜底」，但 bg-idle 的 .glass 规则里没有 background ——'
      + ' 这就是 1.4.4 审查实测出来的假注释（前后 background-image 逐字段相同）。'
      + '要么真的补上 background，要么把注释改成「无兜底」。');
  }
});

/* ------------------------------------------------------------ ④ L-6 死 CSS */

test('L-6 .gcard .pl 是死 CSS，不允许再以规则形式出现', () => {
  /*
   * 判据只查**规则**，不查注释 —— 删除处留了说明注释，那是有意保留的。
   * 做法：去掉注释后搜 `.gcard .pl` / `.gcard.on .pl` 后面跟 `{` 或 `,`。
   */
  for (const f of CSS_FILES) {
    const src = stripComments(read(f));
    assert.equal(/\.gcard(?:\.on)?\s+\.pl\s*[,{]/.test(src), false,
      f + ' 里又出现了 .gcard .pl 的规则 —— 它是死 CSS：'
      + 'app.js 的 gridHTML / plGridHTML 两个模板都不产出 class="pl" 的元素。'
      + '若真要恢复这个按钮，先让模板产出元素，再改三份降级名单。');
  }
});

test('L-6 删除处必须留说明注释（否则后人会当成不小心删的）', () => {
  const layouts = read('layouts.css');
  assert.match(layouts, /【L-6[\s\S]{0,600}?gridHTML/,
    'layouts.css 里 .gcard .pl 的删除处没有留说明注释 —— '
    + '下次有人看到「卡片右下角没按钮」会以为是 bug 而加回来');
});
