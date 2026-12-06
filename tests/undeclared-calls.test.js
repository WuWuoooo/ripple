/*
 * H-2 回归护栏：`app/js/app.js` 里不允许出现「未声明的标识符被当作函数调用」。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.4.4 审查的 H-2 挖出三处调用全仓不存在的函数：
 *
 *   app/js/app.js:7685  renderNPOpt();                      ← 1.3.3 重命名成 renderOptSheet 时漏改
 *   app/js/app.js:9954  closeUpdateSheet && closeUpdateSheet();   ← 这个名字从未存在过
 *   app/js/app.js:10137 closeModal && closeModal();               ← 同上
 *
 * 后两处的写法特别有欺骗性：`xxx && xxx()` 是「可选回调」的常见惯用法，
 * 但那个惯用法的前提是 **xxx 声明过**（值为 undefined）。未声明的标识符
 * 在 JS 里求值即抛 ReferenceError —— 不是「安全跳过」，是「必炸」。
 *
 * 而 `renderNPOpt()` 那一处更糟：它抛在 `syncLyric(true)` 与
 * `syncSbOverlay()` **之前**，于是
 *   · 歌词停在半染色状态（文字 transparent + 渐变背景，看起来像被截断）；
 *   · 状态栏浮层也定格在半染色，直到换句/切歌才被覆盖。
 * 触发路径是设置页拨「卡拉OK染色」/「标记已唱完的歌词」/「染色颜色」——
 * 都是普通用户会点的开关，不是边界操作。
 *
 * ============================ 为什么以前没抓到 ============================
 *
 * 没有任何测试加载过 app.js —— 它是个 10000+ 行的 IIFE，依赖完整 DOM。
 * 裸 `node --check` 只查语法，未声明标识符是**运行时**错误，语法层面完全合法。
 *
 * ============================ 本文件的判据 ============================
 *
 * 用 acorn 做**作用域感知**的静态扫描：
 *   ① 收集所有声明（function / const / let / var / class / 参数 / catch 参数 /
 *      解构模式里的名字）；
 *   ② 收集所有 `Name(...)` 形式的调用（callee 是裸 Identifier）；
 *   ③ 差集里的名字必须都在「JS 全局内建」白名单里。
 *
 * 为什么必须有白名单而不是「差集必须为空」：`setTimeout` / `parseInt` /
 * `fetch` 这些是运行时提供的全局，静态扫描看不见它们的声明。白名单是
 * **显式列出**的（不是 `globalThis` 动态取），这样：
 *   · 新增一个真·全局内建时必须来这里加一行（有意识的决定）；
 *   · 拼错名字（`setTimout`）不在白名单里 → 立刻变红。
 *
 * 白名单里为什么没有 `window` / `document`：它们从不以 `xxx(...)` 形式被调用
 * （`window.foo()` 的 callee 是 MemberExpression，不是 Identifier），
 * 本扫描不收集这种形态，所以它们也不需要出现在白名单里。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/*
 * acorn 从 jsdom 的依赖树里取（本仓库刻意不引 npm 依赖，见 CONTRIBUTING）。
 * 拿不到就 skip 并显式告警 —— 与另外几条依赖 jsdom 的用例同一套约定。
 */
/**
 * 找 acorn。
 *
 * ⚠️ 这里有一个真实踩过的坑（1.4.5 首次推送 CI 变红）：
 * **不能赌 jsdom 的传递依赖**。本机 `/tmp/jsdom/node_modules/acorn` 恰好存在
 * （多半是某个间接依赖带进来的），于是本地一直绿；而 CI 是干净安装，
 * jsdom 26.1.0 的 `dependencies` 里**没有** acorn —— 实际跑起来就是
 * `# SKIP 找不到 acorn`，两条断言在 CI 上等于不存在。
 *
 * 所以 CI 的 workflow 现在**显式**装 acorn 并钉版本（见 build.yml 的
 * 「安装 jsdom + acorn」步骤），不再依赖任何传递依赖。
 * 这里的候选顺序只是为了让本地各种布局都能跑通。
 */
function loadAcorn() {
  const candidates = [];
  /*
   * 最直接的一条：CI 现在显式导出 RIPPLE_ACORN（见 build.yml）。
   * 之前 CI 是靠「把 RIPPLE_JSDOM 的兄弟目录猜出来」拿 acorn —— 那套
   * 推断能work，但一旦 npm 的目录布局变了就会静默回落到 skip。
   * 显式变量优先，推断只当本地兜底。
   */
  if (process.env.RIPPLE_ACORN) candidates.push(process.env.RIPPLE_ACORN);
  /*
   * RIPPLE_JSDOM 指到 .../node_modules/jsdom，acorn 通常是它的兄弟目录
   * （CI 就是这么装的：同一个 --prefix 下同时装 jsdom 与 acorn）。
   */
  if (process.env.RIPPLE_JSDOM) {
    const nm = path.dirname(process.env.RIPPLE_JSDOM);
    candidates.push(path.join(nm, 'acorn'));
    /* 也试一下 jsdom 自己的 node_modules（某些布局会嵌一层） */
    candidates.push(path.join(process.env.RIPPLE_JSDOM, 'node_modules', 'acorn'));
  }
  candidates.push(path.join(ROOT, 'node_modules', 'acorn'));
  candidates.push('/tmp/jsdom/node_modules/acorn');
  for (const c of candidates) {
    try { return require(c); } catch (e) { /* 试下一个 */ }
  }
  return null;
}

const ACORN = loadAcorn();
const SKIP = !ACORN;
if (SKIP) {
  const msg = '⚠️ 跳过 H-2 未声明标识符扫描（2 条）：找不到 acorn。'
    + '本地设 RIPPLE_JSDOM 指向 jsdom 目录；'
    + 'CI 由 build.yml 的「安装 jsdom + acorn」步骤显式装（不要依赖 jsdom 的传递依赖）';
  console.error(IN_CI_SAFE() ? '::warning::' + msg : msg);
}
function IN_CI_SAFE() { return !!(process.env.CI || process.env.GITHUB_ACTIONS); }

/*
 * JS 运行时/宿主提供的全局函数白名单。
 *
 * 维护规则：只放**真·内建**。任何本仓库自己写的函数都必须有声明 ——
 * 哪怕它「肯定是别处定义的」，也说明这个文件用到它却没说明来源，
 * 那正是 H-2 的形状。
 */
const GLOBALS = new Set([
  /* 定时器 / 调度 */
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback',
  'queueMicrotask', 'structuredClone',
  /* 类型转换 / 数值 */
  'Number', 'String', 'Boolean', 'parseInt', 'parseFloat', 'isFinite', 'isNaN',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  /* 对象 / 集合 / 错误 */
  'Object', 'Array', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise',
  'Symbol', 'BigInt', 'JSON', 'Math', 'Date', 'RegExp', 'Error',
  'TypeError', 'RangeError', 'SyntaxError',
  /* 宿主 API */
  'fetch', 'atob', 'btoa', 'getComputedStyle', 'matchMedia',
  'alert', 'confirm', 'prompt',
  'Image', 'Audio', 'Blob', 'File', 'FileReader', 'FormData',
  'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
  'Notification', 'ResizeObserver', 'IntersectionObserver', 'MutationObserver',
  'WebSocket', 'XMLHttpRequest', 'AbortController', 'CustomEvent', 'Event',
  'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'TouchEvent',
  'cancelAnimationFrame', 'reportError',
]);

/* ------------------------------------------------------------ 扫描器 */

/**
 * 收集一个 JS 源码里的「声明名集合」与「裸标识符调用集合」。
 *
 * 抽成函数是为了让元测试能拿它跑变异源码 —— 变异后必须真的报出新问题，
 * 否则扫描器本身就是假的（1.4.4 报告 H-5 的核心教训）。
 */
function scan(src) {
  const acorn = ACORN || require(path.join(path.dirname(process.env.RIPPLE_JSDOM || ''), 'acorn'));
  const ast = acorn.parse(src, { ecmaVersion: 2022, sourceType: 'script' });

  const decl = new Set();
  const calls = new Map();

  const addPattern = (node) => {
    if (!node) return;
    switch (node.type) {
      case 'Identifier': decl.add(node.name); break;
      case 'ObjectPattern':
        for (const p of node.properties) {
          if (p.type === 'RestElement') addPattern(p.argument);
          else addPattern(p.value);
        }
        break;
      case 'ArrayPattern':
        for (const e of node.elements) addPattern(e);
        break;
      case 'AssignmentPattern': addPattern(node.left); break;
      case 'RestElement': addPattern(node.argument); break;
      default: break;
    }
  };

  /* 手写深度遍历：不引 acorn-walk，少一个依赖 */
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (node.id) decl.add(node.id.name);
        for (const p of node.params) addPattern(p);
        break;
      case 'VariableDeclarator': addPattern(node.id); break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (node.id) decl.add(node.id.name);
        break;
      case 'CatchClause': addPattern(node.param); break;
      case 'CallExpression':
        if (node.callee && node.callee.type === 'Identifier') {
          const nm = node.callee.name;
          if (!calls.has(nm)) calls.set(nm, []);
          calls.get(nm).push(src.slice(0, node.start).split('\n').length);
        }
        break;
      default: break;
    }
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
      const v = node[k];
      if (Array.isArray(v)) {
        for (const x of v) if (x && typeof x.type === 'string') walk(x);
      } else if (v && typeof v.type === 'string') {
        walk(v);
      }
    }
  };
  walk(ast);

  const missing = [...calls.keys()]
    .filter((k) => !decl.has(k) && !GLOBALS.has(k))
    .sort()
    .map((k) => ({ name: k, lines: calls.get(k) }));
  return { decl, calls, missing };
}

/* ------------------------------------------------------------ 用例 */

test('H-2 app.js 里不存在未声明的函数调用', {
  skip: SKIP ? '找不到 acorn' : false,
}, () => {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
  const { missing } = scan(src);

  assert.deepEqual(missing, [],
    'app.js 里有「调用了一个从未声明的函数」—— 运行时会抛 ReferenceError，'
    + '并中断该分支后续所有逻辑（1.4.4 报告 H-2 就是这么坏的：'
    + 'renderNPOpt 抛在 syncLyric 之前，歌词永久停在半染色）。\n'
    + '若是拼错，改成正确的名字；若是想调的函数真的不存在，说明漏了实现。\n'
    + '若它是真正的 JS 全局内建，请加进本文件的 GLOBALS 白名单（有意识地加）。\n\n'
    + missing.map((m) => '  ' + m.name + '  → 行 ' + m.lines.slice(0, 6).join(',')).join('\n'));
});

test('H-2 三处具体修复点必须保持修复状态', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
  /*
   * 上面那条扫描已经能覆盖这三处，这条是「指名道姓」的补充：
   * 万一将来有人把扫描做成有白名单漏网，这三条仍会直接拦住。
   * 同时它也钉住了「当时的真名是什么」——免得下次又有人猜。
   *
   * 【为什么要剥注释】修复说明的注释里正好写着 `renderNPOpt()` / `closeModal`
   * 这些名字（解释为什么改成现在这样），直接跑全文正则会误报
   *（1.4.4 报告 L-9 的副作用说的就是这个坑）。
   *
   * 【为什么不依赖 acorn】这条用例原来调 `stripCommentsAndStrings()`，
   * 而它内部用 acorn 解析 —— CI 上没装 jsdom 依赖时 ACORN 为 null，
   * 直接抛 `Cannot read properties of null (reading 'parse')`。
   * 而**这三条断言根本不需要 AST**：只要去掉注释与字符串即可。
   * 现在改用仓库自己的构建期剥离器（scripts/strip-comments.js），
   * 任何有 node 的环境都能跑 —— CI 上这条不该 skip。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const code = stripJs(src);
  assert.equal(/[^.\w$]renderNPOpt\s*\(/.test(code), false,
    'app.js 里又出现了 renderNPOpt(...) —— 它的真名是 renderOptSheet（见 :3716）');
  assert.equal(/[^.\w$]closeUpdateSheet\s*[&(]/.test(code), false,
    'app.js 里又出现了 closeUpdateSheet —— 这个名字从未存在过，用 modalTop().close()');
  assert.equal(/[^.\w$]closeModal\s*[&(]/.test(code), false,
    'app.js 里又出现了 closeModal —— 这个名字从未存在过，用 modalTop().close()');
});

test('元测试：往 app.js 里塞一个未声明调用，扫描器必须真的报出来', {
  skip: SKIP ? '找不到 acorn' : false,
}, () => {
  const src = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
  const baseline = scan(src);
  assert.deepEqual(baseline.missing, [], '基线本身就有未声明调用，元测试无法进行');

  /*
   * 变异：在 IIFE 末尾之前插一个调用。用 IIFE 结尾的 `})();` 定位 ——
   * app.js 的整体结构就是这样包起来的。
   */
  const marker = '})();';
  const at = src.lastIndexOf(marker);
  assert.ok(at > 0, '找不到 app.js 的 IIFE 结尾 `})();`，锚点漂了');
  const mutated = src.slice(0, at) + '  definitelyNotADeclaredName_144(1);\n' + src.slice(at);

  const after = scan(mutated);
  assert.ok(after.missing.some((m) => m.name === 'definitelyNotADeclaredName_144'),
    '塞进去的未声明调用没有被报出来 —— 扫描器本身失效了，'
    + '那么「H-2 已经修好」这个结论也就没有依据');
});

/**
 * 去掉注释与字符串字面量，只留代码。
 *
 * 用途：上面那条「指名道姓」的断言要查代码里有没有真的**调用**，
 * 而修复说明的注释里恰好写着 `renderNPOpt()` 这个名字 —— 不剥掉注释
 * 会误报（1.4.4 报告 L-9 的副作用说的就是这个坑）。
 */
function stripCommentsAndStrings(s) {
  /*
   * 判空守卫：没有 acorn 时直接返回空串会让判据变成「恒真」（空串里什么都
   * 匹配不到），那是**假绿**。宁可抛一个说明清楚的错，也不要静默通过。
   * 这条守卫来自 CI 实测：1.4.5 首次推送时这条用例在 GitHub Actions 上
   * 抛 `Cannot read properties of null (reading 'parse')` —— 因为 CI 没装
   * jsdom 依赖，ACORN 为 null，而这条用例当时漏了 skip 守卫。
   */
  if (!ACORN) {
    throw new Error('stripCommentsAndStrings 需要 acorn —— 本环境没有，'
      + '调用方应当先判 SKIP 再决定是否调它（不要静默返回空串，那是假绿）');
  }
  const acorn = ACORN;
  const out = s.split('');
  const ast = acorn.parse(s, { ecmaVersion: 2022, sourceType: 'script' });
  const blanks = (from, to) => {
    for (let i = from; i < to && i < out.length; i++) {
      if (out[i] !== '\n') out[i] = ' ';
    }
  };
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Literal' && typeof node.value === 'string') blanks(node.start, node.end);
    if ((node.type === 'TemplateElement')) blanks(node.start, node.end);
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') walk(x); }
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  /*
   * 注释不在 AST 里，靠 acorn 的 onComment 收集。
   */
  const comments = [];
  acorn.parse(s, {
    ecmaVersion: 2022, sourceType: 'script',
    onComment: (block, text, start, end) => comments.push([start, end]),
  });
  for (const [a, b] of comments) blanks(a, b);
  return out.join('');
}
