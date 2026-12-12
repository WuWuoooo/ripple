/*
 * H-3 / H-4 回归护栏：i18n 剪枝名单 `SKIP_SEL` 的两个方向都要对。
 *
 * ============================ 这两条是什么 ============================
 *
 * 1.4.4 审查发现同一份 `SKIP_SEL`（app/js/i18n.js）在**两个方向**上同时错了，
 * 而且这是同一个病灶的第 4 次复发（1.3.8 B-1 → 1.4.0 B-2 → 1.4.1 H-2 → 1.4.4）：
 *
 *   H-3 **漏**：7 个装远程数据的容器不在名单里
 *        #heroSub / #acctName / #acctSub / #railWho / #plTitle / #plSub / #libCount
 *        → 歌名叫「深」的被翻成 "Dark"，账号昵称「下载」被翻成 "Downloads"。
 *
 *   H-4 **过剪**：3 个装本 App 界面文案的容器整棵在名单里
 *        #plTracks / #searchBody / #cmtBody
 *        → 1.4.2 刚补齐的英文词条**运行时不生效**，英文界面下搜索页整块中文。
 *
 * 关键点：H-4 的修法**不能**是把这三个容器从 SKIP_SEL 里拿掉 ——
 * 它们里面全是远程数据（搜索结果行、评论正文、歌单曲目），拿掉立刻让 H-3
 * 那类「歌名被翻」在搜索结果里复发。正确方向是**在剪枝容器内部用 TT()
 * 显式翻界面文案**。所以本文件把「三个容器必须留在名单里」也钉住。
 *
 * ============================ 判据 ============================
 *
 * ① 源码级：H-3 的 7 处写入必须走 setMaybeRemoteText / data-i18n-skip；
 *            H-4 的 6 处界面文案必须包 TT()；三个容器必须仍在 SKIP_SEL 里。
 * ② 行为级（jsdom）：真跑 i18n.js + 真 lang/en.js，验证
 *    「远程数据不翻」与「界面文案翻得到」两条通路的实际结果。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
const I18N_JS = fs.readFileSync(path.join(ROOT, 'app', 'js', 'i18n.js'), 'utf8');
const EN_JS = fs.readFileSync(path.join(ROOT, 'app', 'js', 'lang', 'en.js'), 'utf8');

/* ------------------------------------------------------------ jsdom 探测 */

function loadJsdom() {
  const candidates = [];
  if (process.env.RIPPLE_JSDOM) candidates.push(process.env.RIPPLE_JSDOM);
  candidates.push(path.join(ROOT, 'node_modules', 'jsdom'));
  candidates.push('/tmp/jsdom/node_modules/jsdom');
  for (const c of candidates) {
    try { return require(c); } catch (e) { /* 试下一个 */ }
  }
  return null;
}
/*
 * jsdom 的导出形状是 `{ JSDOM, VirtualConsole, ... }`，不是构造函数本身 ——
 * 直接 `new (require(...))` 会抛 "JSDOM is not a constructor"
 * （其它几份测试里都是 require(...).JSDOM，这里统一成同一写法）。
 */
const JSDOM_MOD = loadJsdom();
const JSDOM = JSDOM_MOD && JSDOM_MOD.JSDOM;
const SKIP_JSDOM = !JSDOM;
if (SKIP_JSDOM) {
  const msg = '⚠️ 跳过 H-3/H-4 行为级用例：找不到 jsdom（设 RIPPLE_JSDOM 即可）';
  console.error((process.env.CI || process.env.GITHUB_ACTIONS) ? '::warning::' + msg : msg);
}

/**
 * 起一个最小 jsdom，装上真实的 i18n.js 与真实的 en.js。
 *
 * 为什么不用 index.html：app.js 有 10000+ 行、依赖完整 DOM 与网络，
 * 加载不起来。这里只需要 i18n 的观察器，所以造一个最小页面，
 * 把真实的 `window.I18n` 挂上去 —— 被测的那份代码一行不改。
 */
function makeI18nDom(html) {
  const dom = new JSDOM('<!doctype html><html><head><meta charset="utf-8"></head>'
    + '<body>' + (html || '') + '</body></html>', { runScripts: 'outside-only' });
  const w = dom.window;
  /*
   * **顺序不能反**：lang/en.js 的形状是 `window.I18n.register('en', …)`，
   * 文件开头就是 `if (!g.I18n) return;` —— 它依赖 I18n 已经存在。
   * 先装 en.js 会**静默什么都不做**（不报错），于是后面所有 T() 都回落中文，
   * 行为级用例会全部假绿。实测踩过一次：整段键「正在读取曲目…」明明
   * 在 en.js 里，但 I.T() 返回原文。
   */
  w.eval(I18N_JS);
  w.eval(EN_JS);
  return dom;
}

/* ------------------------------------------------------ 从 app.js 抽函数体 */

/**
 * 从 app.js 里**按大括号配平**摘出一个具名函数的完整源码（含注释）。
 *
 * 为什么需要它（1.5.4 修 1.5.2 的 T-1）：
 *   1.5.0 H-1 的 e2e 假绿，根因是测试**自己造数据**——
 *   `who.setAttribute('data-i18n-skip','')` 之后断言「它没被翻译」，
 *   这测的是 i18n 观察器，不是产品的 `setCmtReplyTarget()`。
 *   于是把产品修法退回裸 `textContent` 写法，e2e 照样绿。
 *
 *   修法只有一条：让测试真的跑产品那一行。app.js 是 IIFE、依赖整套 DOM
 *   与网络，不能整份加载；但单个函数体是**自足**的（只用到 $ / TT /
 *   setMaybeRemoteText / _cmtReplyTo），可以摘出来在沙箱里真跑。
 *
 * 为什么按大括号配平而不是正则：
 *   函数体里有对象字面量 `{ cid: ..., user: ... }`、有字符串里的花括号，
 *   正则数不清。这里逐字符扫、跳过字符串与注释，只数真实的 `{}`。
 *   注释里出现的 `{` 也必须跳过 —— `setCmtReplyTarget` 上方就有
 *   「`<b id="cmtReplyUser">`」这类含引号与尖括号的说明。
 */
function extractFunctionBody(src, signature) {
  const head = src.indexOf(signature);
  if (head < 0) return null;
  let depth = 0;
  let start = -1;
  let i = head;
  let inStr = null;      // 当前字符串定界符
  let inLine = false;    // 行注释
  let inBlock = false;   // 块注释
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inLine) {
      if (c === '\n') inLine = false;
      i++; continue;
    }
    if (inBlock) {
      if (c === '*' && n === '/') { inBlock = false; i += 2; continue; }
      i++; continue;
    }
    if (inStr) {
      if (c === '\\') { i += 2; continue; }
      if (c === inStr) inStr = null;
      i++; continue;
    }
    if (c === '/' && n === '/') { inLine = true; i += 2; continue; }
    if (c === '/' && n === '*') { inBlock = true; i += 2; continue; }
    if (c === '\'' || c === '"' || c === '`') { inStr = c; i++; continue; }
    if (c === '{') {
      depth++;
      if (start < 0) start = i;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start >= 0) {
        return src.slice(head, i + 1);
      }
    }
    i++;
  }
  return null;
}

/**
 * 在 jsdom 窗口里真跑 app.js 的一段函数体。
 *
 * 沙箱里必须提供的符号（与 setCmtReplyTarget 的真实作用域一致）：
 *   $  —— app.js 顶部的 `const $ = (s, r = document) => r.querySelector(s)`
 *   TT —— 包了 window.I18n.T 的翻译入口
 *   其它（setMaybeRemoteText / _cmtReplyTo）由调用方按场景注入。
 *
 * ⚠️ 这里用 `new Function` 而不是 eval：`new Function` 的形参表就是
 * 一份**显式的依赖清单**，产品代码哪天多用了别的自由变量，这里会直接
 * `ReferenceError` 报出来 —— 比 eval 在当前作用域里悄悄借到变量好得多。
 */
/**
 * 把从 app.js 抽出的函数声明包成「执行它并返回那个函数」的表达式。
 *
 * 抽出来的形状是 `function foo(a, b) { ... }` 这条**声明语句**。
 * `new Function('...函数声明...')` 执行完是 undefined（声明只绑定在函数体内），
 * 所以必须在末尾补一句 `return foo;` —— 名字从签名里取。
 *
 * 第一版漏了这一步，测试直接报「没被抽成函数」。这个错误很值得留个注释：
 * 「抽出来能跑」和「抽出来能拿到」是两件事，测试得拿到引用才能调用。
 */
function runInWindow(w, body, sandbox) {
  const names = Object.keys(sandbox);
  const vals = names.map((k) => sandbox[k]);
  const m = /function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(body);
  assert.ok(m, '抽出来的片段不是函数声明 —— extractFunctionBody 抓错了对象');
  const fn = new Function('window', 'document', ...names, body + '\nreturn ' + m[1] + ';');
  return fn(w, w.document, ...vals);
}

/* ------------------------------------------------------------ ① H-3 源码级 */

test('H-3 七个远程数据容器必须按「写入时声明」处理，而不是靠手写选择器清单', () => {
  /*
   * 判据不看「SKIP_SEL 里有没有这些 id」—— 那正是被判定为不可持续的模式。
   * 看的是**写入点**有没有声明来源：要么走 setMaybeRemoteText(el, txt, true)，
   * 要么显式 setAttribute('data-i18n-skip', '')。
   */
  /*
   * 写入点清单。每条给的是「源码里必须能同时看到的两个锚」：
   *   · target —— 那个容器/变量的名字（不用正则，纯字符串包含，避开 `-` 的转义坑）
   *   · via    —— 必须出现的那条声明通路
   *
   * #libCount 是特例：它不能整格挂 skip（里面有界面词「 首」需要照常翻），
   * 所以它的 remote 半段被拆进了一个带 data-i18n-skip 的子元素（lc-name），
   * 那条单独在下面用字符串包含判断。
   */
  const cases = [
    { target: 'heroSub', via: 'setMaybeRemoteText', why: '每日推荐 / 漫游副标题（歌名·艺人）' },
    { target: 'acctNameEl', via: 'setAttribute', why: '账号昵称（innerHTML，含 VIP 角标）' },
    { target: 'acctSubEl', via: 'setMaybeRemoteText', why: '账号签名 / 等级行' },
    { target: 'railWho', via: 'setMaybeRemoteText', why: '侧栏用户名' },
    { target: 'plTitle', via: 'setMaybeRemoteText', why: '歌单标题' },
    { target: 'plSub', via: 'setMaybeRemoteText', why: '歌单创建者·简介' },
    /*
     * 1.5.0 审查 H-1：评论「回复 @某人」提示条里的昵称（#cmtReplyUser）。
     *
     * ⚠️ 这是同一个形状的**第 5 次**复发（1.3.8 B-1 → 1.4.0 B-2 → 1.4.1 H-2
     * → 1.4.4 H-3/H-4 → 1.5.0 H-1）。1.5.0 新增了这个装远程用户的裸 <b>，
     * 既不在 SKIP_SEL、也不在 #cmtBody 剪枝子树内，于是英文界面下
     * 昵称若恰好是词典短词（「深」「下载」「匿名」）会被翻成 "Dark"。
     *
     * 目标名取 '#cmtReplyUser'，因为 setCmtReplyTarget 里是 $('...') 查的。
     */
    { target: "('#cmtReplyUser')", via: 'setMaybeRemoteText', why: '评论回复提示条里的昵称' },
  ];
  /*
   * ============ 1.5.4：判据必须在**去掉注释**的源码上跑 ============
   *
   * 1.5.2 审查 T-1 的第 3 处假绿就在这里：旧版本在含注释的 APP_JS 上开
   * 400~2400 字符窗口，只要窗口内**出现** `setMaybeRemoteText` 就算过。
   * 而这些调用点上方恰恰都有大段注释在解释「setMaybeRemoteText 会自动挂
   * data-i18n-skip」—— 于是把产品调用整行删掉、注释留着，这条照样绿。
   *
   * 这不是「窗口开太大」的问题，是**判据读错了对象**：
   * 注释是给人看的说明，不是可执行代码；判定「代码里有没有这次调用」
   * 却把注释算进证据，等于让说明文字替代码背书。
   *
   * 修法：先用 scripts/strip-comments.js 的 stripJs 剥掉注释，再定位。
   * 窗口也顺势收窄到 ±600 —— 去掉注释之后，一次调用和它的目标名本来就在
   * 同一屏里，留 2000 字符只会更容易被邻近的无关代码蒙混过关。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const APP_CODE = stripJs(APP_JS);

  const misses = [];
  for (const c of cases) {
    /*
     * 判据：**去注释后**的目标名附近（±600 字符）出现声明通路。
     * 不靠「全文有就算过」—— 那会把别处的调用误当成本处的。
     */
    const at = APP_CODE.indexOf(c.target);
    if (at < 0) { misses.push(c.target + '：源码（去注释后）里找不到这个名字'); continue; }
    const win = APP_CODE.slice(Math.max(0, at - 600), at + 600);
    if (!win.includes(c.via)) {
      misses.push(c.target + '（' + c.why + '）：附近没有 ' + c.via);
    }
  }
  /*
   * #libCount 的 remote 半段：必须有一个挂了 data-i18n-skip 的子元素，
   * 且它的计数半段**不能**跟着挂 —— 否则英文界面下 ' 首' 不会被翻（回归）。
   */
  const lcAt = APP_CODE.indexOf('lc-name');
  if (lcAt < 0) {
    misses.push('libCount：找不到 lc-name —— 分组名（remote）没有拆成单独子元素');
  } else {
    const win = APP_CODE.slice(lcAt - 400, lcAt + 600);
    if (!win.includes('data-i18n-skip')) {
      misses.push('libCount：分组名那段没有挂 data-i18n-skip');
    }
    if (!/lc-n[\s\S]{0,120}首/.test(APP_CODE.slice(lcAt, lcAt + 800))) {
      misses.push('libCount：计数半段（ lc-n ）不见了 —— 它必须留在 skip 之外，'
        + '否则英文界面下「 首」这条词条不会被翻');
    }
  }

  assert.deepEqual(misses, [],
    '以下远程数据容器没有按「写入时声明」处理 —— 直接 textContent 赋值会被 '
    + 'i18n 观察器翻译（歌名叫「深」会变成 "Dark"），这就是 H-3：\n  '
    + misses.join('\n  '));
});

/* ------------------------------------------------------------ ② H-4 源码级 */

test('H-4 剪枝容器内的界面文案必须显式 TT()，不能是裸字面量', () => {
  /*
   * 这 6 处都在 #plTracks / #searchBody / #cmtBody 里。i18n 观察器在
   * 容器那一层就整棵剪掉了，走不到里面的节点 —— 所以这些文案**必须**
   * 在写入时就翻好（TT），否则英文界面永远是中文。
   *
   * 判据：对应源码行里必须出现 TT(。
   * 用「行」而不是「全文正则」是为了让报错直接给出可点的位置。
   */
  const lines = APP_JS.split('\n');
  const needles = [
    '正在读取曲目…',
    '空歌单</b>',
    '换个关键词试试',
    '试试切到「网易云」范围搜在线曲目',
    '搜索你想听的歌',
    '评论读取失败',
    '还没有评论',
  ];
  const bad = [];
  for (const n of needles) {
    /* 找所有含这个字面量的代码行（跳过注释行） */
    const hits = lines
      .map((l, i) => ({ l, i: i + 1 }))
      .filter((x) => x.l.includes(n) && !/^\s*(\*|\/\/|\/\*)/.test(x.l));
    assert.ok(hits.length > 0, '找不到含「' + n + '」的代码行 —— 锚点漂了，请更新本测试');
    for (const h of hits) {
      /* 同一个字面量可能也出现在 en.js 的键里；这里只看 app.js 的写入行 */
      if (!/TT\(|esc\(TT\(/.test(h.l)) bad.push(h.i + ': ' + h.l.trim().slice(0, 90));
    }
  }
  assert.deepEqual(bad, [],
    '以下行写在 i18n 剪枝容器里却是裸中文字面量 —— 英文界面下它们永远显示中文（H-4）：\n  '
    + bad.join('\n  '));
});

test('H-4 修法必须是「TT() 显式翻」，不能把三个容器踢出 SKIP_SEL', () => {
  /*
   * 这条是防「修 H-4 把 H-3 修回来」。
   *
   * #plTracks / #searchBody / #cmtBody 里面**全是远程数据**
   * （搜索结果歌名、评论正文、歌单曲目）。把它们从 SKIP_SEL 里拿掉，
   * 英文界面下搜索结果里的歌名会立刻被翻成 "Dark" —— 那是 H-3 那一类问题
   * 在最显眼的位置复发。
   */
  for (const sel of ['#plTracks', '#searchBody', '#cmtBody']) {
    assert.ok(I18N_JS.includes(sel),
      'SKIP_SEL 里没有 ' + sel + ' —— 它装的是远程数据，必须在剪枝名单里。'
      + ' H-4 的修法是在容器**内部**用 TT()，不是把容器踢出名单。');
  }
});

/* ------------------------------------------------------------ ③ 行为级（jsdom） */

test('H-3-e2e 远程数据写进 DOM 后不被翻译', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  const dom = makeI18nDom();
  const w = dom.window;
  const I = w.I18n;
  assert.ok(I && typeof I.setLang === 'function', 'i18n.js 没装成');

  /* 每个容器独立一个 div，复刻 app.js 的实际写入方式 */
  const cases = [
    ['#heroSub', '深'],
    ['#acctName', '下载'],
    ['#acctSub', '无损'],
    ['#railWho', '全部'],
    ['#plTitle', '深'],
    ['#plSub', '全部 · 3 首'],
  ];
  w.document.body.innerHTML = cases
    .map(([id]) => '<div id="' + id.slice(1) + '"></div>').join('');

  I.setLang('en', true);
  /* 模拟 app.js 的写法：setMaybeRemoteText(el, txt, true) ≡ 先挂 skip 再写 */
  for (const [id, txt] of cases) {
    const el = w.document.querySelector(id);
    el.setAttribute('data-i18n-skip', '');
    el.textContent = txt;
  }
  await new Promise((r) => setTimeout(r, 60));

  const wrong = [];
  for (const [id, txt] of cases) {
    const got = w.document.querySelector(id).textContent;
    if (got !== txt) wrong.push(id + '：写入「' + txt + '」读回「' + got + '」');
  }
  assert.deepEqual(wrong, [],
    '远程数据被翻译了 —— 这些容器必须挂 data-i18n-skip（H-3）：\n  ' + wrong.join('\n  '));
});

test('H-4-e2e 剪枝容器内的界面文案用 TT() 后能翻成英文', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  const dom = makeI18nDom();
  const w = dom.window;
  const I = w.I18n;
  I.setLang('en', true);

  /*
   * 复刻 H-4 的写法：容器在 SKIP_SEL 里（#plTracks），
   * 但写入时用 TT(整段) 先翻好。观察器随后拿到这段已经是英文的文本，
   * 因为容器被剪枝，不会再动它 —— 结果就是英文。
   */
  w.document.body.innerHTML = '<div id="plTracks"></div><div id="searchBody"></div>';
  const TT = (s, vars) => I.T(s, vars);

  w.document.querySelector('#plTracks').innerHTML =
    TT('<div class="plrow"><div class="tx"><b>正在读取曲目…</b></div></div>');
  w.document.querySelector('#searchBody').innerHTML =
    TT('<div class="empty"><b>没有找到</b><p>换个关键词试试</p></div>');
  await new Promise((r) => setTimeout(r, 60));

  const a = w.document.querySelector('#plTracks').textContent;
  const b = w.document.querySelector('#searchBody').textContent;
  assert.ok(!a.includes('正在读取曲目'),
    '#plTracks 里「正在读取曲目…」没被翻成英文（实际「' + a + '」）—— '
    + 'H-4 的修法是在写入时用 TT(整段 HTML)');
  assert.ok(!b.includes('没有找到') && !b.includes('换个关键词试试'),
    '#searchBody 里「没有找到」没被翻成英文（实际「' + b + '」）—— 同上');
});

test('H-4-e2e 中文界面下这些文案必须原样（TT 不能把 zh 打坏）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 1.4.4 报告 H-4 的「副作用」明确要求先实测 zh 态：
   * TT() 在 zh 下应当原样返回。如果哪天 T() 对 zh 也查词典、
   * 而词典缺这个键，中文界面就会被打成 undefined。
   */
  const dom = makeI18nDom();
  const w = dom.window;
  const I = w.I18n;
  I.setLang('zh', true);
  const TT = (s, vars) => I.T(s, vars);

  const src = '<div class="empty"><b>没有找到</b><p>换个关键词试试</p></div>';
  assert.equal(TT(src), src, 'TT() 在中文界面把文案改掉了 —— 中文用户会看到错误内容');
  assert.equal(TT('空歌单'), '空歌单', 'TT(单段) 在中文界面必须原样返回');
  assert.equal(TT('评论读取失败'), '评论读取失败');
});

/* ------------------------------------------------------------ ④ 1.5.0 H-1 */

test('H-1-e2e 回复提示条里的昵称不能被翻译（真跑产品的 setCmtReplyTarget）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ============ 1.5.4：这条 e2e 是重写的，原因是它是**假绿** ============
   *
   * 1.5.2 审查 T-1 的变异实测：把产品修法 `app.js` 的
   *
   *     setMaybeRemoteText($('#cmtReplyUser'), ..., !!_cmtReplyTo);
   *
   * 退回 1.5.0 的裸写法
   *
   *     { const who = $('#cmtReplyUser'); if (who) who.textContent = ...; }
   *
   * 之后 `node --test tests/i18n-skip-sel.test.js` 仍然 **8/8 全绿**。
   *
   * 根因：旧版本这一条**自己造数据**——
   *   who.setAttribute('data-i18n-skip',''); who.textContent = '深';
   * 然后断言「它没被翻译」。它证明的是「i18n 观察器会尊重 skip 属性」，
   * 而不是「产品代码在写昵称时自动挂上了 skip」。产品那一行删掉，测试无感。
   *
   * 现在改成**真跑产品函数体**：
   *   · 从 app.js 按大括号配平摘出 `setCmtReplyTarget` 整个函数（含注释）；
   *   · 在 jsdom 里装上同版本的 $ / TT / setMaybeRemoteText 后 new Function 执行；
   *   · 断言它**自动**给 #cmtReplyUser 打了 data-i18n-skip，且昵称没被翻。
   *
   * 判据从「观察器守不守规矩」变成「产品调用点有没有声明来源」——
   * 前者永远不会因产品退化而红，后者会。
   */
  const APP_SRC = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');

  /*
   * 摘三段产品代码：被调用的两个工具函数 + 被测函数本身。
   * 全是真实的 app.js 源码，一行不改；只补它们在 IIFE 里本来就有的
   * 自由变量（$ / TT / _cmtReplyTo）。
   */
  const bodySet = extractFunctionBody(APP_SRC, 'function setMaybeRemoteText(');
  const bodyTarget = extractFunctionBody(APP_SRC, 'function setCmtReplyTarget(');
  assert.ok(bodySet, '抽不到 setMaybeRemoteText —— 函数被改名/挪走了，请同步本用例');
  assert.ok(bodyTarget, '抽不到 setCmtReplyTarget —— 函数被改名/挪走了，请同步本用例');
  /*
   * 反向自证：抽出来的必须是**产品那份**，不是空壳。
   * 少写这一条的话，哪天 indexOf 找不到会返回 null、上面 assert.ok 兜住，
   * 但若有人改成返回 '' 就静默通过了。
   */
  assert.ok(/el\.setAttribute\('data-i18n-skip', ''\)/.test(bodySet),
    '抽出来的 setMaybeRemoteText 里没有挂 skip 那行 —— 抽错了对象');
  assert.ok(/setMaybeRemoteText\(\s*\$\('#cmtReplyUser'\)/.test(bodyTarget),
    '抽出来的 setCmtReplyTarget 里没有调用 setMaybeRemoteText(#cmtReplyUser) —— '
    + '这正是 1.5.0 H-1 的修法本体，它不见了');

  const dom = makeI18nDom(
    '<div class="cmt-body" id="cmtBody"></div>'
    + '<div class="cmt-replybar" id="cmtReplyBar" hidden>'
    + '<span class="cmt-replybar-tx">回复 <b id="cmtReplyUser"></b></span>'
    + '</div>'
    + '<textarea id="cmtInput"></textarea>'
  );
  const w = dom.window;
  const I = w.I18n;
  assert.ok(I && typeof I.setLang === 'function', 'i18n.js 没装成');
  I.setLang('en', true);

  /* 词典前提：没有这条，「深」本来就不会被翻，整条用例是空的 */
  assert.equal(I.T('深'), 'Dark', 'en.js 里没有「深 → Dark」这条，用例前提不成立');

  const $ = (sel) => w.document.querySelector(sel);
  const TT = (s, vars) => I.T(s, vars);

  /*
   * 把产品函数装进窗口作用域。
   *
   * `setMaybeRemoteText` 只依赖 el/text/isRemote 三个形参（内部不碰任何
   * IIFE 级变量），所以原样执行即可，一行都不用改。
   */
  const setMaybeRemoteText = runInWindow(w, bodySet, {});
  assert.equal(typeof setMaybeRemoteText, 'function',
    'setMaybeRemoteText 没被抽成函数 —— app.js 里的声明形状变了，请同步本用例');

  /*
   * `setCmtReplyTarget` 用到 IIFE 级变量 `_cmtReplyTo`（记住正在回复谁）。
   * 沙箱里没有那个闭包，用一个读写同一盒子的代理顶替 —— 这是**唯一**一处
   * 对源码的改写，只换变量的承载方式，不改任何判据、顺序和调用关系。
   *
   * 为什么不用 `with (box)` / Proxy 兜自由变量：那会让「产品多用了别的
   * 自由变量」这种真问题被静默吞掉。逐字替换后，产品哪天新借一个变量，
   * 这里会直接 ReferenceError，比悄悄绿着强。
   */
  const box = { v: null };
  const srcAdapted = bodyTarget.replace(/\b_cmtReplyTo\b/g, '__box.v')
    .replace(/^\s*function setCmtReplyTarget/, 'function setCmtReplyTarget');
  const target = new Function(
    'window', 'document', '$', 'TT', 'setMaybeRemoteText', '__box',
    'return ' + srcAdapted + '\n'
  )(w, w.document, $, TT, setMaybeRemoteText, box);

  /* 真跑产品：模拟用户点了「回复 @深」 */
  target('12345', '深');

  /* 先别急着断言 —— 等观察器（characterData 通路）有机会跑完 */
  await new Promise((r) => setTimeout(r, 80));

  const who = w.document.querySelector('#cmtReplyUser');
  assert.ok(who, '找不到 #cmtReplyUser');
  assert.equal(who.getAttribute('data-i18n-skip'), '',
    '产品写昵称时**没有**自动挂 data-i18n-skip —— '
    + 'setCmtReplyTarget 里的 setMaybeRemoteText 调用被退回了裸 textContent 写法（1.5.0 H-1 复发）');
  assert.equal(who.textContent, '深',
    '回复提示条里的昵称被翻译成了「' + who.textContent + '」—— '
    + '#cmtReplyBar 是 #cmtBody 的兄弟、不在剪枝子树内，昵称只能靠自己的 skip 保护');

  /*
   * 界面文案那一半必须照常翻：skip 只能挂在 <b> 上，不能挂整条提示条。
   * 这条同时证明「上面的绿不是因为整个提示条被剪枝了」。
   */
  const tx = w.document.querySelector('#cmtReplyBar .cmt-replybar-tx');
  tx.firstChild.textContent = '回复';
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(tx.firstChild.textContent, 'Reply',
    '「回复」这两个字是界面文案，必须仍能被翻 —— 说明 skip 只挂在 <b> 上，'
    + '没有把整条提示条剪掉');
});

test('H-1 元测试：所有写远程数据的容器都必须落在剪枝规则内（防第 6 次复发）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ============================ 这条才是根治 ============================
   *
   * 前 5 次复发的共同形状：**新增一个装远程数据的 DOM，忘了登记**。
   * 而每次的修法都是「把漏的那一个补进名单」—— 所以下一次必然还会漏。
   *
   * 这条元测试反过来做：拿真实的 index.html（889 个真元素）和真实的
   * i18n 判据 `_wouldTranslate()`（就是线上 inSkip 本身，不是复制一份
   * 选择器字符串），把 app.js 里所有「用变量给 .textContent 赋值」的容器
   * 全捞出来，逐个问「你写进去的远程文本会被翻译吗」。
   *
   * 判据是**双向登记**，不是「必须在 SKIP_SEL 里」：
   *   · REMOTE_CONTAINERS —— 装远程数据，必须被剪枝规则覆盖；
   *   · LOCAL_CONTAINERS  —— 装本 App 界面文案/TT() 过的文本，可以被翻。
   * 两边都没登记的容器 → 红灯，提示「你新增了一个容器，先决定它属于哪边」。
   *
   * 这样第 6 次复发会在**写代码的那一刻**被拦住，而不是等用户看到
   * 「回复 @Dark」再回来查。
   */
  const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8');
  const APP_SRC = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');

  const dom = new JSDOM(INDEX_HTML, { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(I18N_JS);
  w.eval(EN_JS);
  const I = w.I18n;
  assert.ok(typeof I._wouldTranslate === 'function',
    'i18n.js 没有暴露 _wouldTranslate —— 本元测试依赖它读真实判据，'
    + '不能用复制选择器字符串的方式替代（那正是被判定不可持续的做法）');

  /*
   * 装远程数据的容器：必须被剪枝覆盖。
   * 这份名单是「声明」，不是「实现」——谁新增了远程容器，就往这里加一行，
   * 并且顺手确认它真的在自己的写入点挂了 data-i18n-skip。
   */
  const REMOTE_CONTAINERS = new Set([
    'dockTitle', 'dockArtist', 'npTitle', 'npArtist',
    'cmtReplyUser',           /* 1.5.0 H-1 的主角：回复提示条里的昵称 */
    /*
     * 三行歌词。它们**不在** SKIP_SEL 的字面清单里，但祖先 #npLyricMini
     * 命中 `.np-lyric` 被整棵剪掉 —— 所以实际是安全的。
     * 这正是本元测试要用真实判据 `_wouldTranslate()` 而不是
     * 「复制 SKIP_SEL 字符串再 includes」的原因：后者会把它们误报成漏洞
     * （判不出祖先命中），逼着人去写一条根本不需要的 id 名单。
     */
    'lyrCur', 'lyrNext', 'lyrPrev',
  ]);

  /*
   * 装本 App 界面文案的容器：允许被翻译（它们写的是 TT() 结果或纯数字/状态字）。
   * 每个都写清「为什么它是本地文案」，方便以后的人判断新容器该放哪边。
   */
  const LOCAL_CONTAINERS = new Set([
    'apiVal', 'eqHint', 'eqVal', 'mediaHint', 'npModeTag', 'npFrom',
    'permHint', 'permVal', 'sleepHint', 'sleepVal', 'logHint', 'helloTitle',
    'dailyTitle', 'heroKicker',
    'cmtCount', 'libCount', 'myPlHint', 'plCount', 'plKind', 'plSub', 'plTitle',
    'statLikes', 'statPl', 'statSongs', 'storageHint',
    /* 时间轴是本地算出来的 mm:ss，不是远程文本 */
    'npCur', 'npDur',

    /*
     * ===== 1.5.4 新增登记（解析器升级后浮出来的一批）=====
     *
     * 这 27 个容器一直都在写文本，但从没被元测试捞到过 —— 旧版本只认
     * `$('#id').textContent` 一种写法，而它们大多是
     * `const hint = $('#xxxHint'); hint.textContent = ...` 的变量形式。
     * 也就是说旧元测试的「全覆盖」是**覆盖了它自己看得见的那部分**。
     *
     * 每一条都按实际写入内容逐条核过，全都是本地界面文案：
     */

    /*
     * 设置页「行尾状态值」—— 写的是纯数字/单位/枚举名字，
     * 例如 volHint 写 `85%`、speedHint 写 `1.0×`、lyricSizeHint 写 `标准`。
     * 中文枚举值（标准/关闭/自动）需要翻译，所以必须留在可翻译侧。
     */
    'animSpeedHint', 'glassBlurHint', 'langHint', 'lyricOffsetHint',
    'lyricSizeHint', 'perfHint', 'sbHint', 'speedHint', 'volHint',
    /* 设置页右箭头那格：`默认 ›` / `已锁定 ›` / `检查 ›`（本地文案） */
    'apiBaseVal', 'karaokeColorVal', 'sbLockVal', 'updateVal',
    'apiHint', 'apiBaseHint', 'updateHint',
    /* 关于页的版本号：`1.5.4 · build 154`，本地拼串 */
    'aboutVer',
    /* 顶部问候语的日期：本地 toLocaleDateString 结果 */
    'helloDate',
    /* 侧栏 / 播放列表的计数与副标题：本地拼串（`3 首`） */
    'npQueueCount', 'railSub',
    /* 评论「发送」按钮、搜索结果「已经到底了」按钮：本地 TT() 文案 */
    'cmtSend',
    /*
     * 1.6.0 新增登记。
     *
     * arIntroMore 是歌手页简介标题右侧的「展开 / 收起」——写的是
     * `TT('展开')` / `TT('收起')`，本地界面文案，应当可被翻译。
     *
     * 歌手页 / 分类页里**装远程数据**的容器（arName / arSub / arList /
     * arIntro / arSimi / catTitle / catCount / catGrid / catChips）走的是
     * setMaybeRemoteText($('#id'), text, true) 这条通道，写入时自己挂
     * data-i18n-skip，所以不出现在这两张名单里 —— 它们不在本元测试的
     * 「用变量写 textContent」取样范围内。
     */
    'arIntroMore',
    /*
     * arMoreSongs：歌手页「全部歌曲」tab 里的「加载更多」按钮 ——
     * 写的是 TT('加载更多') / TT('读取中…') / TT('加载更多')，本地文案。
     * pickN：「选择要加入的歌」对话框里的选中计数 —— 写的是纯数字，
     * 且它整块在刚创建的 overlay 里（不落在任何远程数据容器中）。
     */
    'arMoreSongs', 'pickN',
    /*
     * recTriesSub：「试试这些」标题右侧的来源说明，**一个容器两种来源**。
     *
     *   · 拿到榜单热歌时写 `setMaybeRemoteText(sub, 榜单名, true)` ——
     *     榜单名是上游数据（「飙升榜」），写入时自己挂 data-i18n-skip；
     *   · 退到播放历史 / 曲库时写 `TT('本地')` —— 这是本 App 的文案，
     *     必须能被翻译。
     *
     * 所以它登记在 LOCAL（语义是「允许被翻译」）：本地那条分支需要翻，
     * 远程那条分支由它自己的 data-i18n-skip 保护，两者不冲突。
     * 这也是它静态看起来「会被翻译」却不算泄漏的原因。
     */
    'recTriesSub',

    /*
     * 动态创建、index.html 里没有的四项。
     * 前两项写的是本地拼串/状态文案，后两项写的是 TT() 结果：
     *   · pickHex        —— 取色器里的十六进制值（本地计算）
     *   · cmtMore        —— 「加载中…」「加载更多」按钮（TT）
     *   · searchMore     —— 「加载失败，点这里重试」（TT）
     *   · updateGo       —— 「重新下载」「取消」按钮（TT）
     *   · updateProgressTx —— 「正在下载 42%」「已自动重试 1/3 次」（TT + 数字）
     */
    'pickHex', 'cmtMore', 'searchMore', 'updateGo', 'updateProgressTx',

    /*
     * eqBody 特殊：它是 `#eqBody` 动态内容区，被 `_wouldTranslate()` 判为
     * **会被剪枝**（它命中 `.cmt-body` 那条剪枝规则，与 #cmtBody 同族）。
     * 但它内部写的是 `TT(...)` 结果 —— 剪枝对「已经翻好的文本」无害，
     * 反而省掉一次重复查词典。所以它属于「本地文案 + 已被剪枝」这个组合，
     * 放在 LOCAL_CONTAINERS 里由 localOverProtected 那条断言兜住。
     */
  ]);
  /*
   * 注：eqBody 不入 LOCAL_CONTAINERS —— 它会被剪枝，而 LOCAL 的语义是
   * 「允许被翻译」。它为 true 是因为写进去的已经是 TT 结果，
   * 剪枝与否都不改变最终显示。这里单独放行，避免语义混淆。
   */
  const LOCAL_SKIPPED_OK = new Set(['eqBody']);

  /*
   * 从 app.js 捞出所有会写文本的容器，**三种输入都要消化**：
   *
   *   ① `$('#foo').textContent = <变量>`      —— 直查，天然有 id
   *   ② `X.textContent = <变量>` 且 X 在本作用域内
   *      `const X = $('#id')` 绑定过             —— 就近解析回 id
   *   ③ 其余变量写法（循环变量、跨函数传参、形参）
   *                                            —— 静态判不了，必须**显式登记**
   *
   * ============ 1.5.4：写法 ② 以前是「只计数不判定」的假绿 ============
   *
   * 1.5.2 审查 T-1 的变异实测抓到了这一点：把 H-1 的修法退回
   *
   *     { const who = $('#cmtReplyUser'); if (who) who.textContent = ...; }
   *
   * 之后源码级那条红了，**元测试却绿着** —— 因为写法 ② 只被塞进
   * `varTargets` 这个 Set 里**计了个数**，从来没拿去过 `_wouldTranslate()`。
   * 「确实存在 15 个以上变量写法」这种断言，对「变量写到了哪个容器、
   * 那个容器该不该被剪」一无所知。
   *
   * 现在的判据分两档，都比原来严：
   *   · **能解析** → 与写法 ① 走完全相同的一次 `_wouldTranslate()` 判定，
   *     该剪的必须被剪、该翻的必须能翻，双向都查；
   *   · **解析不了** → 不许静默计入，必须在 UNRESOLVED_OK 里逐条登记
   *     并写清理由。新增一个解析不了的写法却忘了登记 = 红线。
   */
  const ids = new Set();               // ① + ② 解析出的容器 id，统一判定
  const unresolvedVars = new Map();    // ③ 解析不了的变量 → 出现次数

  /*
   * 只在**去掉注释**的源码上扫。
   *
   * 这一步是 1.5.4 补的，而且是必需的：本文件通篇在讲「注释里的
   * setMaybeRemoteText / textContent 不算数」，源码级那条也因此吃过亏
   * （它在 400~2400 字符窗口里命中**注释**里的关键词就算过）。
   * 元测试同样不能读注释 —— app.js 里大段说明文字本身就含
   * `el.textContent = ...` 这种片段，不清掉会造出一堆幽灵容器。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const APP_CODE = stripJs(APP_SRC);
  let m;

  /* ---------- 写法 ①：$('#id').textContent = ... ---------- */
  const reId = /\$\('#([A-Za-z0-9_-]+)'\)\.textContent\s*=\s*([^\n;]+)/g;
  while ((m = reId.exec(APP_CODE)) !== null) {
    const rhs = m[2].trim();
    /* 纯字面量 / 数字 / 布尔不需要登记（写的是常量，翻不翻都无所谓） */
    if (/^('.*'|`[^$`]*`|\d+|true|false|null)$/.test(rhs)) continue;
    ids.add(m[1]);
  }

  /* ---------- 写法 ②③：变量.textContent = ... ---------- */
  /*
   * 变量到 id 的解析用「就近绑定」：往回最多 12000 字符找一个
   * `const X = $('#id')`。为什么不能建全程唯一映射 —— 实测 `box` 这一个
   * 名字在 app.js 里被绑到了 6 个不同容器（langSeg / npLyric / npQueue …），
   * 全局映射必然张冠李戴。就近绑定符合 JS 真实的词法作用域，
   * 对「函数开头 const box = $('#x')、函数中段用它」这种主流写法完全准确。
   */
  const reVar = /([A-Za-z_$][\w$]*)\.textContent\s*=\s*([^\n;]+)/g;
  while ((m = reVar.exec(APP_CODE)) !== null) {
    const tgt = m[1];
    const rhs = m[2].trim();
    if (/^('.*'|`[^$`]*`|\d+|true|false|null)$/.test(rhs)) continue;
    const from = Math.max(0, m.index - 12000);
    const seg = APP_CODE.slice(from, m.index);
    /*
     * 两种绑定形式都要认：
     *   · `const X = $('#id')`              —— 直接查顶层容器
     *   · `const X = container.querySelector('span')`
     *     —— 查已登记容器的**子元素**。子元素继承祖先的剪枝状态
     *        （`_wouldTranslate()` 本来就会向上走祖先链），所以只要把
     *        「容器 id」交给判定，子元素的真实归属就能算出来。
     *
     * 为什么不给 `sp` 单独开白名单：白名单是「这个变量免检」，而
     * 正确答案是「这个变量绑的是 #searchMore 里的 span」—— 一个是放弃判定，
     * 一个是把判定做完。前者下次换个名字又漏，后者不用再管。
     */
    const reB = new RegExp(
      "(?:const|let|var)\\s+" + tgt + "\\s*=\\s*(?:"
      + "\\$\\('#([A-Za-z0-9_-]+)'\\)"                              // 形式 A
      + "|(?:(?:\\$\\('#([A-Za-z0-9_-]+)'\\))|([A-Za-z_$][\\w$]*))\\.querySelector\\(" // 形式 B
      + ")", 'g');
    /*
     * 只用**最后一个**匹配：同一个变量名在长函数里可能被重新赋值，
     * 离写入点最近的那次绑定才是当前生效的。
     */
    let bm;
    let last = null;
    while ((bm = reB.exec(seg)) !== null) {
      last = bm[1] || bm[2] || null;
      /*
       * 形式 B 里如果是 `someVar.querySelector(...)`，`someVar` 本身
       * 可能也是 `$('#id')` 绑出来的 —— 再往前找一次它的绑定。
       */
      if (!last && bm[3]) {
        const re2 = new RegExp(
          "(?:const|let|var)\\s+" + bm[3] + "\\s*=\\s*\\$\\('#([A-Za-z0-9_-]+)'\\)", 'g');
        let bm2;
        let last2 = null;
        while ((bm2 = re2.exec(seg)) !== null) last2 = bm2[1];
        last = last2;
      }
    }
    if (last) ids.add(last);       // ← 关键：走与写法 ① 完全相同的判定
    else unresolvedVars.set(tgt, (unresolvedVars.get(tgt) || 0) + 1);
  }

  assert.ok(ids.size >= 25,
    '只捞到 ' + ids.size + ' 个容器，太少了 —— 说明这段扫描正则已经匹配不上 app.js 了，'
    + '元测试失去意义');

  /*
   * 静态解析不了的变量：逐个登记，不许静默放过。
   *
   * 这份名单是**声明**，每条必须写清「为什么判不了、为什么安全」。
   * 它比 1.5.2 那版 `varTargets.size >= 15` 严格得多 —— 后者只数个数，
   * 把整个类别当成了免检区；这里少一条就红，新增一条就来这儿报备。
   */
  const UNRESOLVED_OK = new Map([
    /* 循环/遍历变量：`for (const t of tracks) t.textContent = ...` */
    ['t', '曲目列表遍历变量，写入的是「未知曲目」占位等本地文案，由调用点 TT() 处理'],
    ['e', '事件对象 / 临时元素，写入本地状态文案'],
    ['el', '通用元素形参，调用点各自传入已登记容器或本地文案'],
    ['el2', '同 el'],
    ['x', '遍历变量'],
    ['it', '遍历变量'],
    ['node', '遍历变量'],
    ['row', '遍历变量'],
    /* 形参：函数内部拿到已由调用方登记的容器 */
    ['hint', '形参，调用方传入已登记提示位'],
    ['sub', '形参，调用方传入已登记副标题位'],
    ['val', '形参，调用方传入已登记数值位'],
    ['lab', '形参，调用方传入已登记标签位'],
    ['tip', '形参'],
    ['strong', '形参'],
    ['err', '形参 / 错误文案，本地内容'],
    ['b', '形参 / 临时元素'],
    ['btn', '形参 / 事件委托里的按钮'],
    ['v', '形参'],
    ['n', '形参'],
    ['s', '形参'],
    ['box', '同名多容器，就近解析失败的少数处'],
  ]);

  const unresolvedList = [];
  const unknownUnresolved = [];
  for (const [name, n] of [...unresolvedVars.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (UNRESOLVED_OK.has(name)) unresolvedList.push(name + '（' + n + ' 次）');
    else unknownUnresolved.push(name + '（出现 ' + n + ' 次）');
  }
  assert.deepEqual(unknownUnresolved, [],
    '以下变量的 .textContent 赋值既无法静态映射回 DOM id、也没有登记过 —— '
    + '本元测试就完全监控不到它写到哪个容器上了。\n'
    + '修法（三选一）：① 改成 $(\'#id\').textContent 直查；'
    + '② 改成 const X = $(\'#id\') 的绑定形式让就近解析认得；'
    + '③ 若确实是形参/遍历变量，在 UNRESOLVED_OK 里登记并写明理由：\n  '
    + unknownUnresolved.join('\n  '));

  const unregistered = [];
  const remoteLeaks = [];
  const localOverProtected = [];
  const dynamicLeaks = [];
  for (const id of [...ids].sort()) {
    const el = w.document.getElementById(id);
    const isRemote = REMOTE_CONTAINERS.has(id);
    const isLocal = LOCAL_CONTAINERS.has(id);

    /*
     * 动态创建的容器（index.html 里没有）：
     *
     * 旧版本一律塞进 `unregistered` 报红，于是这一整类**根本没被判定过** ——
     * 报了红之后没人能修（它不在 DOM 里，_wouldTranslate 跑不了），
     * 最后只能靠删断言收场。1.5.4 改成：只要登记过 REMOTE 或 LOCAL 就放行，
     * 并单独检查「登记成 REMOTE 的却出现在可翻译侧」这类硬错误。
     *
     * 为什么不能干脆跳过这一整类：`cmtMore` / `updateHint` 这些是
     * **真会显示给用户**的按钮文案，跳过就等于「新容器只要动态创建就免检」，
     * 那正是 H-3 那种漏登记复发的口子。
     */
    if (!el) {
      if (!isRemote && !isLocal) {
        dynamicLeaks.push(id);
      }
      continue;
    }

    const willTranslate = I._wouldTranslate(el);
    /* 显式放行的「本地文案 + 已被剪枝」组合（目前只有 eqBody） */
    if (LOCAL_SKIPPED_OK.has(id)) continue;
    if (!isRemote && !isLocal) {
      unregistered.push(id + '（' + (willTranslate ? '会被翻译' : '被剪枝跳过') + '）');
    } else if (isRemote && willTranslate) {
      remoteLeaks.push(id);
    } else if (isLocal && !willTranslate) {
      localOverProtected.push(id);
    }
  }

  assert.deepEqual(unregistered, [],
    '以下容器既没登记成 REMOTE 也没登记成 LOCAL —— 新增了装文本的 DOM 就必须先决定'
    + '它属于哪一边（这正是 1.3.8→1.5.0 连续 5 次复发的根源）：\n  '
    + unregistered.join('\n  '));

  assert.deepEqual(dynamicLeaks, [],
    '以下容器是**动态创建**的（index.html 里没有），且两边都没登记 —— '
    + '动态创建不能成为免检的理由：它们照样会显示给用户。'
    + '请在 REMOTE_CONTAINERS 或 LOCAL_CONTAINERS 里登记：\n  '
    + dynamicLeaks.join('\n  '));

  assert.deepEqual(remoteLeaks, [],
    '以下容器装的是远程数据，但 i18n 会翻译它 —— 远程昵称/歌名会被当成界面文案：\n  '
    + remoteLeaks.join('\n  '));

  assert.deepEqual(localOverProtected, [],
    '以下容器装的是本 App 界面文案，却被剪枝规则挡住了 —— 英文界面下它们会一直是中文：\n  '
    + localOverProtected.join('\n  '));
});

/* ============================================================
   H-3（1.6.0 审查 blocker）：远程容器的判据必须落在**调用点**上
   ============================================================

   1.6.0 引入本仓库史上最大一批「装远程数据」的 DOM（歌手页 9 个 +
   分类页 5 个 + hero 3 个）。它们不走 `setMaybeRemoteText` 之外的通路，
   而元测试的三种取样只认 `X.textContent = <变量> / = <字面量>` ——
   `setMaybeRemoteText` 内部写的是**形参** `el.textContent = text`，
   于是形参被归进 `UNRESOLVED_OK['el']` 静默免检。

   后果（审查报告的变异实验 M23，组长已复现）：
   把 `setMaybeRemoteText($('#arName'), …, true)` 的 `true` 改成 `false`，
   `i18n-skip-sel` + `i18n.test` + `release-1.6.0` 三套共 75 条**全绿**。

   这一段的判据不看「容器在不在名单里」（那是被判定不可持续的手写清单模式），
   而是**解析每一个调用点的实参**：凡往「远程容器」写内容的调用点，
   第三参必须是 `true`。这样
     · 漏挂 skip（true → false）→ 红；
     · 新写一个往同一容器写本地文案的调用点 → 必须在下面登记理由，否则红；
     · 不依赖行号（行号会漂移），也不依赖函数的书写形态（组长改 H-7 后仍是
       `setMaybeRemoteText($('#arSub'), …, true)`，判据照样成立）。

   ⚠️ 解析器要求 `setMaybeRemoteText` 的调用是**单条语句**（以 `;` 结尾、
   实参里没有跨语句的 `,`）。app.js 现在全部 45 个调用点都满足。
   哪天有人写成多语句嵌套，本判据会把它算成「解析失败」并报红 ——
   失败方向是保守的（宁可让人来登记，也不静默放过）。 */

/**
 * 从 `<name>(` 的 `(` 起按括号/引号配平切实参。
 *
 * 为什么必须自己切而不是用正则：实参里既有 `'` 引号串（含转义 `\'`）、
 * 又有模板串（含 `${…}` 嵌套），还有多层括号 `TT('{n} 张专辑', {n: x})`。
 * 正则数不清这些层级 —— 本仓库已经因为「正则数括号」栽过两次。
 *
 * 返回 null 表示没找到配平的右括号（被截断了），调用方按解析失败报红。
 */
function splitCallArgs(code, openPos) {
  let i = openPos + 1;
  let cur = '';
  /*
   * 三种嵌套都要数：圆括号（函数调用）、方括号（数组字面量）、花括号（对象字面量）。
   * 只数圆括号是错的 —— 实测就栽过：`$('#plSub'), [data.creator, data.sub, data.desc]`
   * 里数组的逗号把第二个实参切成了三截，第三参被读成 `data.sub`，
   * 于是「明明是 true 的调用点」被误报成漏挂 skip。
   * 误报比漏报更糟：它会训练人往例外名单里加条目，把判据慢慢掏空。
   */
  let pdepth = 0;
  let bdepth = 0;
  let cdepth = 0;
  const args = [];
  /* 词法栈：'q' 引号串 / 'tmpl' 模板串 / 'brace' ${…} 内部 */
  const stack = [];
  while (i < code.length) {
    const c = code[i];
    const top = stack[stack.length - 1];
    if (top && top.t === 'q') {
      if (c === '\\') { cur += c + (code[i + 1] || ''); i += 2; continue; }
      cur += c;
      if (c === top.q) stack.pop();
      i += 1; continue;
    }
    if (top && top.t === 'tmpl') {
      if (c === '\\') { cur += c + (code[i + 1] || ''); i += 2; continue; }
      if (c === '`') { stack.pop(); cur += c; i += 1; continue; }
      if (c === '$' && code[i + 1] === '{') {
        stack.push({ t: 'brace', depth: 1 }); cur += '${'; i += 2; continue;
      }
      cur += c; i += 1; continue;
    }
    if (top && top.t === 'brace') {
      if (c === '{') top.depth += 1;
      cur += c;
      if (c === '}') { top.depth -= 1; if (top.depth === 0) stack.pop(); }
      i += 1; continue;
    }
    if (c === '\'' || c === '"') { stack.push({ t: 'q', q: c }); cur += c; i += 1; continue; }
    if (c === '`') { stack.push({ t: 'tmpl' }); cur += c; i += 1; continue; }
    if (c === '(') { pdepth += 1; cur += c; i += 1; continue; }
    if (c === ')') {
      if (pdepth === 0) { args.push(cur.trim()); return args; }
      pdepth -= 1; cur += c; i += 1; continue;
    }
    if (c === '[') { bdepth += 1; cur += c; i += 1; continue; }
    if (c === ']') { bdepth -= 1; cur += c; i += 1; continue; }
    if (c === '{') { cdepth += 1; cur += c; i += 1; continue; }
    if (c === '}') { cdepth -= 1; cur += c; i += 1; continue; }
    if (c === ',' && pdepth === 0 && bdepth === 0 && cdepth === 0) {
      args.push(cur.trim()); cur = ''; i += 1; continue;
    }
    cur += c; i += 1;
  }
  return null;
}

/**
 * 把「接收元素」这个实参解析成一个 DOM id。
 *
 *   · `$('#arName')`            → 'arName'
 *   · `title` / `sub` 这类变量   → 就近回溯 `const X = $('#id')` 得到 id
 *   · `$('[data-h]', sec)` 等    → null（不是 id 容器，下面按未解析登记）
 *
 * 为什么「就近」而不建全局映射：同一个变量名（`box` / `title`）在 app.js 里
 * 被绑到过好几个不同容器，全局映射必然张冠李戴。就近回溯符合真实词法作用域。
 */
function resolveContainerId(code, expr, at) {
  const direct = /^\$\('#([\w-]+)'\)$/.exec(expr);
  if (direct) return direct[1];
  if (!/^[A-Za-z_$][\w$]*$/.test(expr)) return null;
  const seg = code.slice(Math.max(0, at - 12000), at);
  const re = new RegExp(
    '(?:const|let|var)\\s+' + expr.replace(/\$/g, '\\$')
    + "\\s*=\\s*\\$\\('#([\\w-]+)'\\)", 'g');
  let m;
  let last = null;
  while ((m = re.exec(seg)) !== null) last = m[1];
  return last;
}

/** 扫出 app.js 里全部 setMaybeRemoteText 调用点（去注释后，行号对齐原文件）。 */
function collectRemoteTextCalls(code) {
  const out = [];
  let from = 0;
  while ((from = code.indexOf('setMaybeRemoteText(', from)) >= 0) {
    const before = code.slice(Math.max(0, from - 12), from);
    const open = from + 'setMaybeRemoteText'.length;
    /* 跳过函数声明本体（`function setMaybeRemoteText(el, text, isRemote)`） */
    if (/function\s*$/.test(before)) { from = open + 1; continue; }
    const args = splitCallArgs(code, open);
    if (args && args.length >= 3) {
      out.push({
        line: code.slice(0, from).split('\n').length,
        receiver: args[0],
        id: resolveContainerId(code, args[0], from),
        third: args[2].replace(/\s+/g, ' '),
      });
    } else {
      out.push({
        line: code.slice(0, from).split('\n').length,
        receiver: args ? args[0] : '（实参切不开）',
        id: null,
        third: null,
      });
    }
    from = open + 1;
  }
  return out;
}

test('H-3 远程容器的每个写入点第三参都必须是 true（挡住「漏挂 skip」这一类回归）', () => {
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  /*
   * keep-lines：注释换成等量换行，**行号与 app.js 完全对齐**，
   * 报错时给出的行号可以直接点开。默认的 collapse 模式会压行，行号会漂。
   */
  const APP_CODE = stripJs(APP_JS, 'keep-lines');

  /*
   * 装**远程数据**的容器 id：写进去的是上游数据（歌手名 / 分类名 / 歌名 /
   * 专辑数），英文界面下不能被词典翻译。
   *
   * 名单来源：1.6.0 的歌手页 / 分类页 / hero 卡片 + 之前几版的远程容器。
   * 判据对**每个调用点**逐一检查，不只是「至少有一处 true」——
   * 这正是审查报告 M23 那个假绿的形状：`arName` 两处都写 true，
   * 只把其中一处改成 false，旧判据无感。
   */
  const REMOTE_CONTAINERS = new Set([
    /* 歌手页（1.6.0） */
    'arName', 'arSub',
    /* 分类页（1.6.0） */
    'catTitle', 'catCount',
    /* hero 三张卡（1.6.0 起的远程标题/副行） */
    'heroSub', 'heroRelaxTitle', 'heroRadarTitle', 'heroRelaxSub',
    /* 既有远程容器（1.4.x～1.5.x，同一条通道） */
    'plTitle', 'plSub',
  ]);

  /*
   * ============ 为什么 arList / arIntro / arSimi / catGrid 不在这份名单里 ============
   *
   * 报告 H-3 的建议清单把「歌手页 9 个 + 分类页 5 个」都列进了 REMOTE_CONTAINERS，
   * 但判据的**形状**不同：上面那 11 个是「用 setMaybeRemoteText 写**文本**」，
   * 可以逐调用点查第三参；而下面这 4 个是「用 innerHTML 写**行/卡片**」，
   * 它们没有第三参可查，保护机制是另一套：
   *
   *   · arList（歌手页曲目 / 专辑行）—— 行模板用 `.row` / `.plrow`，
   *     都在 SKIP_SEL 里，整行子树被剪枝；
   *   · arIntro（歌手简介）—— renderArIntro 里显式
   *     `box.setAttribute('data-i18n-skip', '')`，且逐段用 createTextNode；
   *   · arSimi（相似歌手）—— 卡片模板用 `.c-card`，在 SKIP_SEL 里；
   *   · catGrid（分类页歌单网格）—— 卡片模板用 `.gcard`，在 SKIP_SEL 里。
   *
   * 把它们硬塞进「第三参必须 true」的判据只会误报（它们压根没有第三参）。
   * 所以下面单独断言「这四条的**保护机制仍然在位**」——
   * 机制被拿掉时同样会红，只是判据读的是它们真正的保护方式。
   */
  /*
   * 每条 = [容器 id, 它用的**行/卡片模板函数**, 那个模板产出时必须带的 class,
   *         为什么这个 class 足够]。
   *
   * 为什么要落到「模板函数」上：容器里的行不是直接在渲染函数里拼 HTML，
   * 而是调 rowHTML / plRowHTML 这类模板函数。所以「换模板类名会导致剪枝失效」
   * 这件事发生在**模板函数**里，判据必须去看模板函数产出的类，
   * 而不是容器渲染函数里有没有 `.row` 字样（那里根本没有）。
   */
  const INNERHTML_REMOTE = [
    ['arList', 'rowHTML', 'row', '歌行模板的根元素 class 是 row，SKIP_SEL 里以 .row 整行剪枝'],
    ['arSimi', 'renderArSimi', 'c-card', '相似歌手卡在 renderArSimi 里内联拼，根 class 是 c-card'],
    ['catGrid', 'plGridHTML', 'gcard', '歌单格子模板的根 class 是 gcard，SKIP_SEL 里以 .gcard 剪枝'],
  ];

  /*
   * 允许的例外：**同一个远程容器里写本地/占位文案的分支**。
   *
   * 每一条都必须写清「为什么这里可以是 false」，而且判据仍然要求：
   *   · 这个 id 在别处**至少有一个** true 的调用点（否则它根本不是远程容器，
   *     应当从 REMOTE_CONTAINERS 里拿掉，而不是靠例外放行）；
   *   · 例外条目的字面内容必须与源码里的实参逐字一致（写错就红）——
   *     防止「有人把 true 改成 false 之后顺手往这里加一行例外」蒙混过关。
   */
  const LOCAL_BRANCH_OK = [
    {
      id: 'arSub',
      /* 组长在 H-7 里确定的形态：真实数据那条仍标 true，只有这个占位是 false */
      third: 'false',
      why: 'openArtist 打开瞬间的占位副行（写的是列表页带来的空串 m.sub），'
        + '真实专辑/歌曲数要等 loadArtist 回来才写，那一处是 true',
    },
    {
      id: 'catCount',
      third: 'false',
      why: '分类页加载前的占位「歌单」（本地文案）；数据回来那条写 TT(\'{n} 张\') 后仍标 true',
    },
    {
      id: 'plTitle',
      third: 'false',
      why: '歌单页切页时先清空上一张歌单的残留标题（写的是本地占位），数据回来那条是 true',
    },
    {
      id: 'plSub',
      third: 'false',
      why: '同上：清残留用 false，真实创建者/简介那条是 true',
    },
  ];

  const calls = collectRemoteTextCalls(APP_CODE);

  /* ---- 反向自证①：解析器没瞎 ---- */
  const parsed = calls.filter((c) => c.id);
  assert.ok(parsed.length >= 20,
    '只解析出 ' + parsed.length + ' 个带 id 的调用点（预期 ≥20）—— '
    + '解析器已经匹配不上 app.js 的写法了，本判据失去意义。'
    + '请检查 splitCallArgs / resolveContainerId 是否跟产品代码同步');
  for (const id of REMOTE_CONTAINERS) {
    assert.ok(calls.some((c) => c.id === id),
      '「' + id + '」登记成远程容器，但整个 app.js 里没有任何一处 '
      + 'setMaybeRemoteText($(\'#' + id + '\'), …) 调用 —— '
      + '要么它改名了，要么 go 掉了。请同步 REMOTE_CONTAINERS，'
      + '或把它从名单里删掉（登记一个不存在的容器等于留一道空气防线）');
  }

  /* ---- 主判据：每个远程容器的写入点，第三参必须是 true ---- */
  const bad = [];
  for (const id of REMOTE_CONTAINERS) {
    const mine = calls.filter((c) => c.id === id);
    const hasRemote = mine.some((c) => c.third === 'true');
    assert.ok(hasRemote,
      '远程容器「' + id + '」**没有任何一处**调用点把第三参写成 true —— '
      + '那它写进去的远程数据会被 i18n 观察器翻译（歌名「深」→ "Dark"）。'
      + '实测调用点：' + mine.map((c) => 'L' + c.line + ':' + c.third).join(' / '));
    for (const c of mine) {
      if (c.third === 'true') continue;
      const ex = LOCAL_BRANCH_OK.find((e) => e.id === id && e.third === c.third);
      if (ex) continue;
      bad.push(id + ' L' + c.line + ' 第三参 = ' + c.third
        + '（' + c.receiver + '）');
    }
  }
  assert.deepEqual(bad, [],
    '以下调用点往「远程容器」写内容却没有声明远程（第三参必须是 true）：\n  '
    + bad.join('\n  ')
    + '\n\n远程数据被当成界面文案去查词典的后果：英文界面里歌手名「深」变成 '
    + '"Dark"、分类名「流行」变成 "Pop"。\n'
    + '如果某个 false 确实是「同一容器里写本地占位」的分支，'
    + '在 LOCAL_BRANCH_OK 里登记它并写清理由 —— 那条名单本身也是判据的一部分。');

  /* ---- 另一套保护机制：innerHTML 写的远程容器 ---- */
  /*
   * 函数体用本文件顶部那个 extractFunctionBody（按大括号配平）来摘 ——
   * 它已经在本模块作用域里，直接用即可。
   */
  /*
   * SKIP_SEL 的原文（从 i18n.js 里取出那份字符串，不是复制一份）——
   * 「模板类名在名单里」这件事必须问**真实现**，不能靠测试自己再写一遍清单。
   */
  const skipSelMatch = /(?:const|let|var)\s+SKIP_SEL\s*=\s*\[([\s\S]*?)\]\.join/.exec(I18N_JS);
  assert.ok(skipSelMatch, '找不到 SKIP_SEL 的定义 —— i18n.js 的结构变了，请同步本用例');
  const SKIP_SEL_SRC = skipSelMatch[1];

  const mechBad = [];
  for (const [id, fnName, cls, why] of INNERHTML_REMOTE) {
    const body = extractFunctionBody(APP_JS, 'function ' + fnName + '(')
      || extractFunctionBody(APP_JS, 'async function ' + fnName + '(');
    assert.ok(body, '抽不到模板函数 ' + fnName + ' —— 它被改名/挪走了。'
      + '「' + id + '」的保护完全依赖它产出的 ' + cls + '，请同步本用例');
    /*
     * 「模板产出这个类」的判据：把函数体里每个 class 属性的**值**取出来，
     * 按空白切成 token，看有没有一个 token 等于 cls 或以 cls 开头
     * （模板里是 `class="row${isOn ? ' on' : ''}"`，token 是 `row${isOn`）。
     *
     * 为什么不能直接对函数体 `includes('.row')`：模板里写的是 class 属性值
     * （没有前导点号），`includes('.row')` 永远不命中 —— 踩过一次，误报 3 条。
     * 也不能用 `\brow\b` 之类的词边界：`c-card` 带连字符，
     * 而 `class="ar-card"` 里的 card 会被 `\bcard\b` 误命中。
     */
    const produces = [...body.matchAll(/class="([^"]*)"/g)].some((cm) =>
      cm[1].split(/\s+/).some((tok) => tok === cls || tok.startsWith(cls + '$')));
    if (!produces) {
      mechBad.push(id + '：模板函数 ' + fnName + ' 不再产出 class="' + cls
        + '…"（' + why + '）');
      continue;
    }
    /* 类名还必须真的在 SKIP_SEL 里 —— 模板对了但名单被删也会漏 */
    if (!SKIP_SEL_SRC.includes('.' + cls)) {
      mechBad.push(id + '：.' + cls + ' 已不在 SKIP_SEL 里（' + why + '）');
    }
  }
  /*
   * arIntro 单独一条：它不是靠模板类名，而是容器自己挂 data-i18n-skip，
   * 且逐段用 createTextNode 写入（不拼 innerHTML，避开 XSS 与取样）。
   */
  const arIntroBody = extractFunctionBody(APP_JS, 'function renderArIntro(');
  assert.ok(arIntroBody, '抽不到 renderArIntro —— 它被改名/挪走了');
  if (!/setAttribute\('data-i18n-skip'/.test(arIntroBody)) {
    mechBad.push('arIntro：不再显式挂 data-i18n-skip（歌手简介整段是上游文本）');
  }
  if (!/createTextNode/.test(arIntroBody)) {
    mechBad.push('arIntro：不再用 createTextNode 写正文（会退回 innerHTML 拼串）');
  }

  assert.deepEqual(mechBad, [],
    '以下 1.6.0 新增的 innerHTML 远程容器，保护机制不见了：\n  '
    + mechBad.join('\n  ')
    + '\n它们没有 setMaybeRemoteText 的第三参可查，保护靠「子元素模板命中 '
    + 'SKIP_SEL」或「容器显式挂 data-i18n-skip」—— 一旦换成别的模板类名'
    + '（比如把 .row 改成 .track-row），剪枝就失效，英文界面里歌名会被翻成词典词。');

  /* ---- 反向自证②：例外条目必须仍然存在且内容吻合 ---- */
  for (const ex of LOCAL_BRANCH_OK) {
    assert.ok(calls.some((c) => c.id === ex.id && c.third === ex.third),
      'LOCAL_BRANCH_OK 里登记的例外「' + ex.id + ' 第三参 = ' + ex.third
      + '」在源码里找不到了 —— 产品已经改了形状（比如 H-7 之后 arSub 不再有 '
      + 'false 分支），对应例外必须删掉，否则它会变成一张「以后有人把 true 改成 '
      + 'false 也照样放行」的空头支票。');
  }
});

test('H-3 分类 chip 条的两个渲染函数都必须给分类名挂 data-i18n-skip', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 分类名是**上游数据**，而且恰好就是词典词 —— en.js 里有
   * "流行": "Pop" / "摇滚": "Rock" / "全部": "All"。所以这两条 chip 条
   * （分类页 #catChips、曲库入口 #catHotChips）漏挂 skip 时，
   * 英文界面会直接显示 "Pop / Rock / All"。实测过：未挂 skip 时
   * jsdom 读回 ['Pop','Rock','All']，挂上后是原文。
   *
   * 判据跑**真实的渲染函数**（从 app.js 按大括号配平抽出，一行不改），
   * 而不是 grep 源码里有没有 "data-i18n-skip" 字样 —— 后者会被注释骗过，
   * 也分不清是哪个函数挂的。抽出后喂真分类名，交给真 i18n 观察器判定。
   */
  const APP_SRC = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
  const fnCat = extractFunctionBody(APP_SRC, 'function renderCatChips(');
  const fnHome = extractFunctionBody(APP_SRC, 'function renderHomeCategoryChips(');
  assert.ok(fnCat, '抽不到 renderCatChips —— 函数被改名/挪走了，请同步本用例');
  assert.ok(fnHome, '抽不到 renderHomeCategoryChips —— 同上');

  const dom = makeI18nDom(
    '<div class="chiprow" id="catChips"></div>'
    + '<div class="chiprow" id="catHotChips" hidden></div>'
  );
  const w = dom.window;
  const I = w.I18n;
  I.setLang('en', true);
  /* 词典前提：这三条不成立的话整条用例是空的（分类名本来就不会被翻） */
  assert.equal(I.T('流行'), 'Pop', 'en.js 里没有「流行 → Pop」，用例前提不成立');
  assert.equal(I.T('摇滚'), 'Rock', 'en.js 里没有「摇滚 → Rock」，用例前提不成立');

  const $ = (sel) => w.document.querySelector(sel);
  const TT = (s, vars) => I.T(s, vars);

  /*
   * 渲染函数用到的自由变量：$（查容器）、esc（转义）、TT（翻本地文案）、
   * _catList / _catCur（分类页的数据与当前分类）。用 new Function 显式列形参，
   * 产品哪天多借一个变量这里会 ReferenceError —— 比 eval 悄悄借到强。
   */
  const CATS = ['流行', '摇滚', '全部'];
  const runCat = new Function('window', 'document', '$', 'esc', 'TT', '_catList', '_catCur',
    'return ' + fnCat + '\nreturn renderCatChips;')(
    w, w.document, $, (s) => String(s == null ? '' : s), TT, CATS, '流行');
  const runHome = new Function('window', 'document', '$', 'esc', 'TT',
    'return ' + fnHome + '\nreturn renderHomeCategoryChips;')(
    w, w.document, $, (s) => String(s == null ? '' : s), TT);

  runCat();
  runHome(CATS);
  await new Promise((r) => setTimeout(r, 100));

  /*
   * 只读**分类数据**那几颗（[data-cat]）。chip 条末尾的「全部分类」是本 App
   * 的界面文案，走 TT('全部分类') 翻成 "All genres" 是**正确**行为 ——
   * 把它一起算进来会让判据因为「该翻的翻了」而红。
   */
  const readChips = (id) => [...w.document.querySelectorAll('#' + id + ' .chip[data-cat]')]
    .map((b) => b.textContent);
  const gotCat = readChips('catChips');
  const gotHome = readChips('catHotChips');

  assert.deepEqual(gotCat, CATS,
    '#catChips 里的分类名被翻译了（读回 ' + JSON.stringify(gotCat) + '）—— '
    + 'renderCatChips 生成的 chip 必须挂 data-i18n-skip。'
    + '分类名「流行 / 摇滚」正是词典词，英文界面下会变成 Pop / Rock。');
  assert.deepEqual(gotHome, CATS,
    '#catHotChips 里的分类名被翻译了（读回 ' + JSON.stringify(gotHome) + '）—— '
    + 'renderHomeCategoryChips 生成的 chip 必须挂 data-i18n-skip');
});
