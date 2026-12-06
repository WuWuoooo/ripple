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
  const misses = [];
  for (const c of cases) {
    /*
     * 判据：目标名附近（2000 字符窗口内）出现声明通路。
     * 窗口不能太小 —— 这些调用点前面都有大段说明注释。
     * 也不能靠「全文有就算过」—— 那会把别处的调用误当成本处的。
     */
    const at = APP_JS.indexOf(c.target);
    if (at < 0) { misses.push(c.target + '：源码里找不到这个名字'); continue; }
    const win = APP_JS.slice(Math.max(0, at - 400), at + 2000);
    if (!win.includes(c.via)) {
      misses.push(c.target + '（' + c.why + '）：附近没有 ' + c.via);
    }
  }
  /*
   * #libCount 的 remote 半段：必须有一个挂了 data-i18n-skip 的子元素，
   * 且它的计数半段**不能**跟着挂 —— 否则英文界面下 ' 首' 不会被翻（回归）。
   */
  const lcAt = APP_JS.indexOf('lc-name');
  if (lcAt < 0) {
    misses.push('libCount：找不到 lc-name —— 分组名（remote）没有拆成单独子元素');
  } else {
    const win = APP_JS.slice(lcAt - 400, lcAt + 600);
    if (!win.includes('data-i18n-skip')) {
      misses.push('libCount：分组名那段没有挂 data-i18n-skip');
    }
    if (!/lc-n[\s\S]{0,120}首/.test(APP_JS.slice(lcAt, lcAt + 800))) {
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

test('H-1-e2e 回复提示条里的昵称不能被翻译（第 5 次复发的那条）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 1.5.0 审查 H-1 的**行为级**复现，用真实的 index.html 片段形状：
   *
   *   <div class="cmt-replybar" id="cmtReplyBar">
   *     <span class="cmt-replybar-tx">回复 <b id="cmtReplyUser"></b></span>
   *   </div>
   *
   * 关键几何关系：`#cmtReplyBar` 是 `#cmtBody` 的**兄弟**节点，
   * 所以它不在那条剪枝子树里 —— 昵称只能靠自己的 data-i18n-skip 保护。
   *
   * 对照两组：
   *   ① 走 setMaybeRemoteText(el, '深', true)  → 必须保持「深」
   *   ② 直接 el.textContent = '深'（修前的写法）→ 会被翻成「Dark」
   * 第二组是反证：如果它也不再被翻，说明这条测试根本没测到东西。
   */
  const dom = makeI18nDom(
    '<div class="cmt-body" id="cmtBody"></div>'
    + '<div class="cmt-replybar" id="cmtReplyBar">'
    + '<span class="cmt-replybar-tx">回复 <b id="cmtReplyUser"></b></span>'
    + '</div>'
    + '<b id="probeBare"></b>'
  );
  const w = dom.window;
  const I = w.I18n;
  assert.ok(I && typeof I.setLang === 'function', 'i18n.js 没装成');
  I.setLang('en', true);

  /* 先确认词典里真的有这个短词，否则整条测试是空的 */
  assert.equal(I.T('深'), 'Dark', 'en.js 里没有「深 → Dark」这条，用例前提不成立');

  /* ① 修复后的写法：写入时声明远程 */
  const who = w.document.querySelector('#cmtReplyUser');
  who.setAttribute('data-i18n-skip', '');
  who.textContent = '深';

  /* ② 对照：修前的裸写法 */
  const bare = w.document.querySelector('#probeBare');
  bare.textContent = '深';

  await new Promise((r) => setTimeout(r, 80));

  assert.equal(who.textContent, '深',
    '回复提示条里的昵称被翻译了 —— #cmtReplyBar 是 #cmtBody 的兄弟，'
    + '不在剪枝子树内，昵称必须自己挂 data-i18n-skip（或走 setMaybeRemoteText）');
  assert.equal(bare.textContent, 'Dark',
    '对照组的裸 <b> 竟然没被翻译 —— 说明这条用例没有真的走到 characterData 通路，'
    + '它已经不能证明任何事了');

  /* ③ 界面文案那一半必须照常翻：不能把整条 #cmtReplyBar 挂 skip */
  const cancel = w.document.querySelector('#cmtReplyBar .cmt-replybar-tx');
  cancel.firstChild.textContent = '回复';
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(cancel.firstChild.textContent, 'Reply',
    '「回复」这两个字是界面文案，必须仍能被翻 —— 所以 skip 只能挂在 <b> 上，'
    + '不能挂整条提示条');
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
  ]);

  /*
   * 从 app.js 捞出所有会写文本的容器，**两种写法都要**：
   *
   *   ① `$('#foo').textContent = <变量>`   —— 直接查的容器
   *   ② `el.textContent = <变量>` / `const sub = ...; sub.textContent = ...`
   *      —— 先拿到变量再写
   *
   * 只扫 ① 是本元测试的第一版，做完变异验证才发现它有大洞：
   * 把 H-1 的修法退回 `if (who) who.textContent = ...`（写法 ②）之后，
   * 源码级那条红了，**元测试却绿着** —— 因为正则只认 `$('#id')` 字面量。
   * 一个只在「别人刚好用某种写法」时才有效的防线，等于没有防线。
   */
  const ids = new Set();          // ① 的容器 id
  const varTargets = new Set();   // ② 的变量名（无法静态映射到 id，只做存在性登记）
  let m;

  const reId = /\$\('#([A-Za-z0-9_-]+)'\)\.textContent\s*=\s*([^\n]+)/g;
  while ((m = reId.exec(APP_SRC)) !== null) {
    const rhs = m[2].trim();
    /* 纯字面量 / 数字 / 布尔不需要登记（写的是常量，翻不翻都无所谓） */
    if (/^('.*'|`[^$`]*`|\d+|true|false|null)\s*;?$/.test(rhs)) continue;
    ids.add(m[1]);
  }

  const reVar = /([A-Za-z_$][\w$.\[\]'"#]*?)\.textContent\s*=\s*([^\n;]+)/g;
  while ((m = reVar.exec(APP_SRC)) !== null) {
    const tgt = m[1];
    const rhs = m[2].trim();
    if (tgt.startsWith("$('")) continue;         // ① 已覆盖
    if (/^('.*'|`[^$`]*`|\d+|true|false|null)$/.test(rhs)) continue;
    varTargets.add(tgt);
  }

  assert.ok(ids.size >= 25,
    '只捞到 ' + ids.size + ' 个容器，太少了 —— 说明这段扫描正则已经匹配不上 app.js 了，'
    + '元测试失去意义');
  assert.ok(varTargets.size >= 15,
    '只捞到 ' + varTargets.size + ' 个变量形式的写入目标，太少了 —— 同上，'
    + '扫描正则已经失效');

  const unregistered = [];
  const remoteLeaks = [];
  const localOverProtected = [];
  for (const id of [...ids].sort()) {
    const el = w.document.getElementById(id);
    if (!el) {
      /* 元素不在 index.html 里 = 动态创建，无法静态判定，单独报出来让人确认 */
      unregistered.push(id + '（index.html 里没有这个 id，可能是动态创建）');
      continue;
    }
    const willTranslate = I._wouldTranslate(el);
    const isRemote = REMOTE_CONTAINERS.has(id);
    const isLocal = LOCAL_CONTAINERS.has(id);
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

  assert.deepEqual(remoteLeaks, [],
    '以下容器装的是远程数据，但 i18n 会翻译它 —— 远程昵称/歌名会被当成界面文案：\n  '
    + remoteLeaks.join('\n  '));

  assert.deepEqual(localOverProtected, [],
    '以下容器装的是本 App 界面文案，却被剪枝规则挡住了 —— 英文界面下它们会一直是中文：\n  '
    + localOverProtected.join('\n  '));
});
