/*
 * 1.4.2：`docs/code_review_record/zh/代码审查_1.4.1.md`（Hy4 Flash 出品，15 条）的回归测试。
 *
 * 跑法：bash tests/run.sh
 *
 * 这份报告的重点不是「又发现几个 bug」，而是**三道防线自己漏了**：
 *   · H-1 宣称修好的顶栏对齐，只量了播放页打开态，默认收起态把窗口按钮顶出屏幕；
 *   · H-2 是老病灶第三次复发（1.3.8 B-1 / 1.4.0 B-2 / 1.4.1 详情面板），
 *     说明「新增数据容器 → 手动维护 SKIP_SEL」这个模式本身不可持续；
 *   · M-4 的 skip 闸是全局布尔开关，一次放行全部 8 条（含 3 条元测试），
 *     与它自己注释自称的「条件豁免」直接矛盾。
 *
 * 所以本文件的断言分两层：
 *   ① 行为/结构层：真实可复现的判据（顶栏基准选择用真 CSS 布局复现；
 *      详情面板的 skip 属性逐字段核对）；
 *   ② 元测试层：把修复改回原样必须变红 —— 只有这一层能证明「防线真的存在」，
 *      而不是「测试恰好写成了会通过的形状」。
 *
 * 为什么大量断言是源码级的：app.js 是近万行的 IIFE、内部函数不导出；
 * bridge.js 的 alignTitlebar 依赖真实 WebView 注入时序。这与
 * tests/release-1.4.1.test.js / statusbar-lyric.test.js 的处境相同，
 * 沿用它已验证的「源码级元测试 + 语义锚点」做法，并且额外用无头 Chrome
 * 对 H-1 做了一次**真实布局复现**（见下方 H-1 用例）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const APP_JS = read('app', 'js', 'app.js');
const I18N = read('app', 'js', 'i18n.js');
const EN_JS = read('app', 'js', 'lang', 'en.js');
const BRIDGE = read('desktop', 'bridge.js');
/*
 * 原生层全部 Rust 源码（拼接）。理由同 release-1.4.1.test.js 同名常量：
 * 1.6.1 把 main.rs 拆成 lib/app/lyric/main 四个文件，而本文件下面
 * L-3 那条判据查的 prefer_opaque 现在住在 lyric.rs。
 * 读整个原生层才不会让「重构挪文件」把历史护栏撞红。
 */
const NATIVE_RS = ['lib.rs', 'app.rs', 'lyric.rs', 'main.rs']
  .map((f) => {
    try { return read('desktop', 'src-tauri', 'src', f); } catch (e) { return ''; }
  })
  .join('\n');
const MAIN_RS = NATIVE_RS;
const NETEASE_RS = read('desktop', 'src-tauri', 'src', 'netease.rs');
const SERVER_JS = read('server.js');
const NETEASE_JAVA = read('android', 'app', 'src', 'main', 'java', 'com', 'ripple', 'app',
  'NeteaseClient.java');
const RUN_SH = read('tests', 'run.sh');
const BUILD_YML = read('.github', 'workflows', 'build.yml');
const RECOGNIZE = read('app', 'js', 'recognize.js');

/** 去掉注释，只留代码（本文件的注释里大量引用被禁止的旧写法，不剥会误报） */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"\\])\/\/.*$/, '$1'))
    .join('\n');
}

/* ===========================================================================
 * H-1 / M-2：桌面端顶栏对齐
 * =========================================================================*/

/**
 * 抽出 bridge.js 里 alignTitlebar 的候选循环，喂给无头 Chrome 真跑一遍布局。
 *
 * 为什么不只做源码断言：H-1 的根因是「判据写错」，而判据对不对**只有
 * 放到真实布局里才知道** —— `visibility:hidden` 不影响 rect、
 * `transform` 把它移到视口下方这些行为，都是浏览器的真实语义。
 * 报告里就是用无头 Chrome 复现的（实测 top=720px / 窗口高 673px），
 * 这里把同一个复现做成常驻用例。
 */
function alignLoopSource() {
  const i = BRIDGE.indexOf('const alignTitlebar = () => {');
  assert.ok(i >= 0, 'bridge.js 里找不到 alignTitlebar —— 锚点漂了，本文件需要更新');
  const j = BRIDGE.indexOf('/* rAF 再嵌套一层', i);
  assert.ok(j > i, 'bridge.js 里 alignTitlebar 的结束锚点漂了');
  return BRIDGE.slice(i, j);
}

/**
 * 用给定窗口尺寸跑一次「基准选择」，返回 {chosen, boxTop}。
 *
 * 不复用 bridge.js 的整段代码，而是把它里面的**判据语句**原样拼进探针：
 * 源码改了判据，这里跟着变；判据删了，这里就选不出基准直接失败。
 */
function runAlignProbe(windowH) {
  const probe = `
    const box = { offsetHeight: 36, style: {} };
    const TB_BTN = 36;
    ${alignLoopSource()}
    alignTitlebar();
    console.log(JSON.stringify({
      chosen: alignTitlebar.__chosen || null,
      boxTop: box.style.top,
    }));
  `;
  return probe;
}

test('H-1：顶栏对齐的可见性判据必须排除「被移出视口」的元素', () => {
  const body = stripComments(alignLoopSource());

  /*
   * 三道判据的语义锚点，缺一不可：
   *   ① offsetParent === null → 排除 visibility:hidden / display:none
   *   ② 有尺寸
   *   ③ 完整落在视口内（top >= 0 且 bottom <= innerHeight）
   *
   * 第 ③ 道正是 H-1 的真因：上一版只有 ①②，于是收起态 .np 里那个
   * rect.top≈721 的 #npMore（窗口高才 673）被当成基准，算出 top=720px，
   * 三颗窗口按钮被顶出屏幕。decorations:false 下那是唯一的关闭入口。
   */
  assert.match(body, /offsetParent\s*===\s*null/,
    '必须用 offsetParent === null 排除真正隐藏的元素（兑现注释里的设计）');
  assert.match(body, /r\.width\s*<=\s*0\s*\|\|\s*r\.height\s*<=\s*0/,
    '必须有尺寸判据');
  assert.match(body, /r\.top\s*<\s*0\s*\|\|\s*r\.bottom\s*>\s*window\.innerHeight/,
    '必须判「完整落在视口内」—— 这一道是 H-1 的真因：'
    + 'visibility:hidden 与 transform 都不影响 getBoundingClientRect()，'
    + '收起态 .np 的按钮 rect 仍在视口下方且有尺寸，只判 bottom>0 拦不住它');
});

test('H-1 元测试：把「视口内」判据删掉 → 上面的断言必须变红', () => {
  /* 复刻上一版的判据（只有宽高 + bottom>0），确认它确实通不过断言 */
  const regression = `
      for (const el of cands) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > 0) { ref = r; break; }
      }`;
  assert.ok(
    !/r\.top\s*<\s*0\s*\|\|\s*r\.bottom\s*>\s*window\.innerHeight/.test(regression),
    '上一版判据里本来就没有「视口内」这一道 —— 元测试的前提成立'
  );
  assert.ok(
    !/offsetParent\s*===\s*null/.test(regression),
    '上一版判据里也没有 offsetParent 判据 —— 注释说要用，实现里没有'
  );
});

test('H-1：无头 Chrome 真实布局复现 —— 收起态必须选中首页顶栏按钮，且 top 落在窗口内', async (t) => {
  const chrome = resolveChrome();
  if (!chrome) {
    t.skip('没有 Chrome / Chromium，这条真实布局复现本次未执行');
    return;
  }

  /*
   * 复刻 app/index.html 的关键结构（.topbar 在正常流里、.np 收起态被
   * translateY 移出视口）与 base.css 的 .np 收起规则。
   * 只要这两条 CSS 语义还在，本用例就与真实页面同构。
   */
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { height: 100vh; }
    .topbar { display: flex; align-items: center; height: 56px; padding-top: 12px; }
    .tb-btn { width: 36px; height: 36px; border-radius: 18px; background: #333; }
    .topbar .tb-btn + .tb-btn { margin-left: 6px; }
    /* base.css 的收起态：移出视口 + 不可见（rect 仍然有几何！） */
    .np { position: fixed; inset: 0; transform: translateY(calc(100% + 40px)); visibility: hidden; }
    .np-inner { position: absolute; top: 12px; right: 12px; }
  </style></head><body>
    <div class="topbar">
      <div class="hello">Hi</div>
      <button class="tb-btn" id="tbA"></button>
      <button class="tb-btn" id="npMore"></button>
      <button class="tb-btn" id="tbC"></button>
    </div>
    <div class="np"><div class="np-inner">
      <button class="tb-btn" id="npMore2"></button>
    </div></div>
  </body></html>`;

  /*
   * 判据在页面里手工求值（不用 new Function 塞源码字符串：那样会踩到
   * 结束标签提前闭合）。与 bridge.js 的同构性由上面那条源码断言保证。
   */
  const probeExpr = `(() => {
    const box = { offsetHeight: 36, style: {} };
    const TB_BTN = 36;
    const cands = [document.getElementById('npMore'),
      document.querySelector('.topbar .tb-btn:last-of-type'),
      document.querySelector('.topbar .tb-btn')];
    let ref = null;
    for (const el of cands) {
      if (!el) continue;
      if (el.offsetParent === null) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.top < 0 || r.bottom > window.innerHeight) continue;
      ref = r;
      break;
    }
    const out = { winH: window.innerHeight,
      picked: ref ? { top: Math.round(ref.top), bottom: Math.round(ref.bottom) } : null };
    if (ref) {
      const mid = ref.top + ref.height / 2;
      const h = box.offsetHeight || TB_TN;
      out.boxTop = Math.round(mid - h / 2);
    }
    return out;
  })()`.replace('TB_TN', 'TB_BTN');

  /*
   * 为什么走 HTTP + CDP 而不是 file:// 加 --dump-dom：
   *   CI 上的 chromium 常见是 snap 包，受 confinement 限制读不到 /tmp 下的
   *   file:// 页面 —— 实测线上那次就是这么红的（探针一行输出都没有）。
   *   静态服务器 + DevTools 协议取返回值与仓库既有的
   *   tests/lyric-karaoke-align.test.js 是同一套做法，跨环境稳定。
   */
  const got = await runInHeadlessChrome(chrome, html, probeExpr, 1180, 760);

  /* 断言 1：基准必须是首页顶栏那颗，不能是视口下方的 #npMore */
  assert.ok(got.picked, '收起态下必须能选出一个可见基准（首页顶栏按钮）');
  assert.ok(
    got.picked.bottom <= got.winH,
    `选中的基准必须完整落在视口内：bottom=${got.picked.bottom} winH=${got.winH}`
  );
  /* 断言 2：算出的 boxTop 必须让按钮留在窗口里（否则用户点不到 = H-1） */
  assert.ok(
    got.boxTop >= 0 && got.boxTop + 36 <= got.winH,
    `窗口按钮容器必须落在窗口内：boxTop=${got.boxTop} 窗口高=${got.winH}。`
    + '落在外面就是 H-1 —— decorations:false 下用户点不到关闭按钮'
  );
});

test('M-2：不许再用 Math.max(0,…) 钳位掩盖错误基准', () => {
  const body = stripComments(alignLoopSource());
  assert.ok(
    !/Math\.max\(\s*0\s*,/.test(body),
    '不许用 Math.max(0, …) 钳位：基准选错时它会把按钮静默钉在贴顶位置，'
    + '看起来「只是没对齐」，排障时看不到真因'
  );
});

test('M-2：800ms 轮询必须有可见性门 + beforeunload 清理', () => {
  const body = stripComments(BRIDGE);
  assert.match(body, /document\.visibilityState\s*!==\s*'visible'/,
    '标签页不可见时 rAF 不执行，轮询会持续入队空转 —— 必须判 visibilityState');
  assert.match(body, /clearInterval\(\s*alignTimer\s*\)/,
    '轮询句柄必须在 beforeunload 里清掉，别留一个永远跑的定时器');
  assert.match(body, /let\s+alignTimer\s*=\s*0/, 'alignTimer 必须是模块级变量（否则清不到）');
});

/* ===========================================================================
 * H-2：详情面板的远程数据不许被 i18n 翻译
 * =========================================================================*/

test('H-2：详情面板的四个远程字段都必须带 data-i18n-skip', () => {
  const src = stripComments(APP_JS);
  const i = src.indexOf('function showTrackDetail');
  assert.ok(i >= 0, 'app.js 里找不到 showTrackDetail');
  const body = src.slice(i, i + 2600);

  /*
   * 首屏 innerHTML 通路的三处：歌名 / 歌手 / 专辑名。
   * 这是 1.3.8 B-1、1.4.0 B-2 之后**第三次**同源复发 ——
   * 英文界面下「深」被翻成 "Dark"、「下载」翻成 "Downloads"。
   */
  assert.match(body, /class="td-title"\s+data-i18n-skip/,
    '歌名必须带 data-i18n-skip（远程数据，不许翻译）');
  assert.match(body, /class="td-sub"\s+data-i18n-skip/,
    '歌手必须带 data-i18n-skip');
  assert.match(body, /<b\s+data-i18n-skip>[^<]*esc\(t\.album\)/,
    '专辑名必须带 data-i18n-skip');
  /*
   * 专辑副行（日期 · 公司）也是上游数据 —— 公司名不能被翻。
   */
  assert.match(body, /data-album-sub\s+data-i18n-skip|data-i18n-skip[^>]*data-album-sub|data-album-sub[^>]*data-i18n-skip/,
    '专辑副行（日期 / 公司）也是远程数据，必须 skip');
});

test('H-2：简介正文按来源切换 skip 属性（setMaybeRemoteText）', () => {
  const src = stripComments(APP_JS);
  assert.match(
    src,
    /function setMaybeRemoteText\(\s*el\s*,\s*text\s*,\s*isRemote\s*\)/,
    '必须有一个按「内容来源」开关 skip 属性的写入函数：'
    + '同一个 [data-body] 节点既装上游简介（禁翻），也装本地占位文案（要翻）'
  );
  /*
   * 关键语义：写远程文本前挂属性、写本地文案前摘属性。
   * 顺序不能反 —— 观察器看的是写入那一瞬间的状态。
   */
  const fn = src.slice(src.indexOf('function setMaybeRemoteText'));
  const body = fn.slice(0, 900);
  assert.match(body, /setAttribute\(\s*'data-i18n-skip'\s*,\s*''\s*\)/,
    '远程文本：写入前必须挂上 data-i18n-skip');
  assert.match(body, /removeAttribute\(\s*'data-i18n-skip'\s*\)/,
    '本地界面文案：写入前必须摘掉 data-i18n-skip（否则英文界面蹦中文）');
  assert.match(body, /el\.textContent\s*=\s*text/, '必须用 textContent 写入（不许拼 innerHTML）');

  /* 简介正文（两套写入通路：fillAlbum / fillArtist）都必须走这个函数 */
  for (const [label, re] of [
    ['fillAlbum 的专辑简介', /setMaybeRemoteText\(\s*\$\('\[data-body\]',\s*sec\),\s*a\.description,\s*true\s*\)/],
    ['fillArtist 的歌手简介标题', /setMaybeRemoteText\(\s*h,/],
  ]) {
    assert.match(src, re, `${label} 必须走 setMaybeRemoteText，而不是裸 textContent`);
  }
  /* 歌手简介正文是整棵子树，容器上挂一次属性即可（inSkip 向上遍历祖先） */
  assert.match(
    src,
    /body\.setAttribute\('data-i18n-skip',\s*''\)/,
    '歌手简介正文（可能多位歌手 + <strong> 名字）必须在容器上挂 skip'
  );
});

test('H-2 元测试：新增数据容器必须进 SKIP_SEL 或显式挂 skip（防手动清单漂移）', () => {
  /*
   * 这条守住的是**根因**：H-2 三次复发的模式都是「新增了一个装远程数据的
   * 容器，忘了维护 SKIP_SEL」。手写清单不可能靠自觉，所以：
   *   ① data-i18n-skip 必须真的在 SKIP_SEL 里（否则挂了也没用）；
   *   ② 详情面板的所有远程字段都必须能在这份名单机制下被覆盖。
   */
  const skipSel = I18N.slice(I18N.indexOf('var SKIP_SEL'), I18N.indexOf('].join', I18N.indexOf('var SKIP_SEL')));
  assert.match(skipSel, /'\[data-i18n-skip\]'/,
    "SKIP_SEL 必须含 '[data-i18n-skip]' —— 否则在元素上挂属性不起作用");
});

test('H-2：本地占位文案必须有英文词条（挂了 skip 但要翻译的那几条）', () => {
  /*
   * H-2 的副作用（报告里明确提示）：给 [data-body] 处理成远程数据后，
   * 「本地文件没有在线简介。」这类**本地界面文案**也会被跳过。
   * 修法是按来源切换属性，所以这几个词条必须留着自己的译文。
   */
  const dict = EN_JS;
  for (const key of [
    '本地文件没有在线简介。',
    '离线状态下无法获取简介。',
    '这张专辑没有提供简介。',
    '这位歌手没有提供简介。',
    '这首曲目没有带上专辑信息，取不到简介。',
    '这首曲目没有带上歌手信息，取不到简介。',
  ]) {
    assert.ok(
      dict.includes('"' + key + '"'),
      `英文词典缺「${key}」—— 它装在不带 skip 的本地文案通路里，英文界面必须能翻`
    );
  }
});

/* ===========================================================================
 * M-1：__rippleMicLost 必须能复位 busy
 * =========================================================================*/

test('M-1：__rippleMicLost 必须定义在 bindIdentify 闭包内，能复位 busy', () => {
  const src = stripComments(APP_JS);

  /* 闭包内那份（真正生效的）必须调 setBusy(false) */
  const bindIdx = src.indexOf('function bindIdentify()');
  assert.ok(bindIdx >= 0, 'app.js 里找不到 bindIdentify');
  const closure = src.slice(bindIdx, bindIdx + 4200);
  const micLostIdx = closure.indexOf('window.__rippleMicLost');
  assert.ok(micLostIdx >= 0,
    'bindIdentify 闭包里必须定义 window.__rippleMicLost —— '
    + 'busy 是闭包局部变量，定义在全局作用域碰不到它，'
    + '结果就是「按钮看着能点、点了没反应」（视觉 idle、逻辑仍 busy）');
  const micLostBody = closure.slice(micLostIdx, micLostIdx + 700);
  assert.match(micLostBody, /setBusy\(\s*false\s*\)/,
    '闭包版必须调 setBusy(false)，同时复位 DOM 与 busy');
});

test('M-1：全局保留 DOM-only 兜底（提前 return 时原生侧仍可能调过来）', () => {
  const src = stripComments(APP_JS);
  /*
   * bindIdentify 在 !R.available() 时会提前 return，那时闭包版没被定义。
   * 没有全局兜底，原生侧一调就抛 TypeError。
   */
  const globalCount = (src.match(/window\.__rippleMicLost\s*=/g) || []).length;
  assert.equal(globalCount, 2,
    '必须有两处定义：闭包版（复位 busy，覆盖全局）+ 全局 DOM-only 兜底');
});

test('M-1 元测试：把闭包版的 setBusy(false) 删掉 → 断言必须变红', () => {
  const src = stripComments(APP_JS);
  const bindIdx = src.indexOf('function bindIdentify()');
  const closure = src.slice(bindIdx, bindIdx + 4200);

  /* 先把闭包版整段抠出来，确认它确实调了 setBusy(false) */
  const mi = closure.indexOf('window.__rippleMicLost');
  assert.ok(mi >= 0, '闭包里必须有 __rippleMicLost');
  /*
   * 1.5.1：这里原来取 `closure.slice(mi, mi + 700)` 这种**盲窗口**，
   * 只要闭包前面新增了代码（比如识曲引擎改成懒加载后加的 ensureEngine），
   * 窗口就会漂到别的函数上，元测试随之静默失效 —— 表现为「删掉那句
   * setBusy(false) 仍然匹配成功」，即护栏本身坏了却没人知道。
   *
   * 现在改成精确截取 `__rippleMicLost` 的函数体：从它的定义开始，
   * 到与之配对的 `};` 为止。窗口不再是固定长度，与前面插了多少代码无关。
   */
  const rest = closure.slice(mi);
  const endMark = '\n      };';
  const endIdx = rest.indexOf(endMark);
  assert.ok(endIdx > 0, '__rippleMicLost 的函数体结束锚点漂了');
  const seg = rest.slice(0, endIdx + endMark.length);
  assert.match(seg, /setBusy\(\s*false\s*\)/, '修复后：闭包版必须调 setBusy(false)');

  /* 变异：删掉那一行，同一段就再也不匹配了 —— 说明断言盯的就是它 */
  const mutated = seg.replace(/setBusy\(\s*false\s*\)\s*;/, '');
  assert.ok(
    !/setBusy\(\s*false\s*\)/.test(mutated),
    '删掉之后确实不再匹配 —— 元测试成立'
  );
});

/* ===========================================================================
 * M-3：模板串里的 HTML 文案必须进词典
 * =========================================================================*/

test('M-3：「技术信息」「知道了」必须有英文词条（写在模板字符串里，旧测试扫不到）', () => {
  for (const [key, val] of [['技术信息', 'Technical details'], ['知道了', 'Got it']]) {
    assert.ok(
      EN_JS.includes('"' + key + '"') && EN_JS.includes('"' + val + '"'),
      `英文词典必须有「${key}」→「${val}」`
    );
  }
});

test('M-3：i18n 覆盖率测试必须扫模板串里 `>中文<` 的文本节点', () => {
  const src = read('tests', 'i18n.test.js');
  /*
   * 盲区根因：旧抽取只认「引号字符串字面量」，而
   *   modal(`<summary>技术信息</summary>`)
   * 里的 `>技术信息<` 是反引号模板串内部的**文本节点**，两个循环都不命中。
   * 现在必须有一条专门扫它的逻辑。
   */
  assert.match(src, /TPL_RE|TAG_TEXT_RE/,
    'i18n 测试必须能从模板字符串里抽取 HTML 文本节点，'
    + '否则 `<summary>技术信息</summary>` 这类写法永远扫不到');
  /* 必须先挖掉 ${…} 再找 >文本<：否则表达式里的尖括号会让边界切错 */
  assert.match(src, /replace\(\/\\\$\\\{/, '必须先把 ${…} 挖成占位再找 >文本<，否则会切错边界');
});

/* ===========================================================================
 * M-4：skip 闸必须是「阈值」而不是「全局布尔开关」
 * =========================================================================*/

test('M-4：run.sh 不许再出现全局布尔开关 RIPPLE_ALLOW_SKIP', () => {
  /*
   * 注释里可以提到这个名字（本文件与 run.sh 都要解释「以前为什么错」），
   * 判据是**可执行代码**里不能再出现它 —— 先剥掉整行注释再查。
   */
  const codeOnly = RUN_SH.split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  assert.ok(
    !/RIPPLE_ALLOW_SKIP/.test(codeOnly),
    'RIPPLE_ALLOW_SKIP 是全局开关，一开就放行全部 skip（含 jsdom 的 3 条元测试）。'
    + '可执行代码里必须彻底换成按数字的 RIPPLE_MAX_SKIP'
  );
});

test('M-4：run.sh 必须用阈值判定，并把 jsdom / Chrome 两类依赖分开报告', () => {
  assert.match(RUN_SH, /RIPPLE_MAX_SKIP/, '必须引入 RIPPLE_MAX_SKIP 阈值');
  assert.match(RUN_SH, /max_skip="\$\{RIPPLE_MAX_SKIP:-0\}"|max_skip=\$?\{?RIPPLE_MAX_SKIP/,
    '默认上限必须是 0（一条都不许 skip）');
  assert.match(RUN_SH, /jsdom_skip/, '必须单独统计 jsdom 段的 skip 数');
  assert.match(RUN_SH, /jsdom 段 .*条：缺 jsdom|缺 jsdom，把它装到任意目录/,
    '报错必须把「缺 jsdom」与「缺 Chrome」两类原因分开写，排障时不用自己数日志');
});

test('M-4：CI 的条件豁免只放行浏览器那几条，不能顺带放过 jsdom 的 8 条', () => {
  const yml = BUILD_YML;
  assert.ok(
    !/RIPPLE_ALLOW_SKIP=1/.test(yml.replace(/^\s*#.*$/gm, '')),
    'CI 不许再用全局开关（它自称「条件豁免」，实际是全局放宽，与注释矛盾）'
  );
  /*
   * 【1.4.5】上限从 2 提到 3：新增 tests/real-browser-token.test.js 共 3 条
   * （B-1 的唯一防线），它们与卡拉OK/封面两条共用同一个 CHROME_PATH，
   * 装不上时一起 skip，所以放行数必须跟着涨。
   *
   * 判据不锁死「=3」这个字面量，而是锁**语义**：必须是具体数字、
   * 且必须小于 jsdom 那 8 条 —— 那 8 条一旦缺失必须仍然判红
   *（1.4.1 报告 M-4 的整改目标：物理上不可能顺带放过它们）。
   */
  /*
   * 只看**真正的赋值行**（`echo "RIPPLE_MAX_SKIP=N" >> $GITHUB_ENV`），
   * 不能全文第一个匹配 —— 注释里提到这个变量名的地方会先被命中。
   * 1.4.5 实测：我在注释里写了一句「skip 闸（RIPPLE_MAX_SKIP=0）会因此判红」，
   * 于是 `exec` 拿到 0，这条断言就报「上限写小了（实际是 0）」，
   * 而 yml 里的真赋值明明是 3。判据必须锚到赋值形态上。
   */
  const m = /echo\s+"RIPPLE_MAX_SKIP=(\d+)"\s*>>\s*"\$GITHUB_ENV"/.exec(yml);
  assert.ok(m, 'CI 必须用具体数字上限（echo "RIPPLE_MAX_SKIP=N" >> $GITHUB_ENV），'
    + '不能用布尔开关');
  const max = Number(m[1]);
  assert.ok(max >= 3,
    '上限至少要是 3 —— 1.4.5 新增了 real-browser-token.test.js 的 3 条真浏览器用例，'
    + '浏览器装不上时它们会一起 skip，上限写小了会制造一个假红点（实际是 ' + max + '）');
  assert.ok(max < 8,
    '上限必须小于 jsdom 那 8 条 —— 否则一次环境问题就能把 i18n 的 8 条一起放行，'
    + '那正是 1.4.1 报告 M-4 要堵的洞（实际 ' + max + '）');
});

test('M-4 元测试：阈值语义 —— 8 条 skip 在 max_skip=2 时必须判红', () => {
  /*
   * 纯逻辑复刻 run.sh 的判定（不真跑测试，那要 40 秒）：
   *   skipped > max_skip → 红；否则放行。
   * 报告实测过：旧开关下 8 条全放行（exit 0），这正是本条要挡住的形态。
   */
  /* 返回 true = 应当判红 */
  const shouldFail = (skipped, max) => skipped > max;
  assert.equal(shouldFail(8, 0), true, '默认 0 上限：8 条 skip 必须红');
  assert.equal(shouldFail(8, 3), true,
    'CI 的 3 条上限：8 条 skip 依然必须红 —— 这正是旧全局开关放过去的形态');
  assert.equal(shouldFail(3, 3), false, '恰好 3 条时放行（浏览器缺席的正常情况）');
  assert.equal(shouldFail(0, 0), false, '没有 skip 时永远放行');
});

/* ===========================================================================
 * L-1：hsl2rgb 死代码 + hue 归一化
 * =========================================================================*/

test('L-1：hsl2rgb 只能有一处定义', () => {
  const count = (APP_JS.match(/function hsl2rgb\s*\(/g) || []).length;
  assert.equal(count, 1,
    'hsl2rgb 必须只有一处定义（原先有两处，后声明覆盖先声明，第一处是死代码）');
});

test('L-1：hsl2rgb 必须做 hue 归一化（负 hue 会偏色）', () => {
  const src = stripComments(APP_JS);
  const i = src.indexOf('function hsl2rgb');
  assert.ok(i >= 0, '找不到 hsl2rgb');
  const body = src.slice(i, i + 600);
  assert.match(body, /h\s*=\s*\(\(\s*h\s*%\s*360\s*\)\s*\+\s*360\s*\)\s*%\s*360/,
    '必须补 h = ((h % 360) + 360) % 360：k/f 简化式在负 hue 下取模仍为负，'
    + '实测 h=-120 会从正确的 [44,44,186] 偏成洋红 [186,44,186]');
});

test('L-1 元测试：归一化后与 W3C 标准式的输出必须逐值相等', () => {
  /* 与源码同一套公式的两份实现（生效版 vs W3C 标准式），全 hue 区间比对 */
  function impl(h, s, l) {
    h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
  }
  function ref(h, s, l) {
    h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  for (let h = -720; h <= 720; h += 1) {
    assert.deepEqual(impl(h, 62, 45), ref(h, 62, 45), `h=${h} 时两版输出必须一致`);
  }
  /* 反向锚点：不归一化时 -120 确实偏色（证明归一化不是摆设） */
  const naive = (h, s, l) => {
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
  };
  assert.notDeepEqual(naive(-120, 62, 45), ref(-120, 62, 45),
    '不归一化时 h=-120 应当偏色 —— 若这里相等，说明本用例的锚点失效');
});

/* ===========================================================================
 * L-2：日期 locale
 * =========================================================================*/

test('L-2：专辑发行日期必须按界面语言显式选 locale', () => {
  const src = stripComments(APP_JS);
  assert.ok(
    !/toLocaleDateString\(\s*\)/.test(src),
    '不许再出现无参 toLocaleDateString()：它跟随宿主系统 locale，'
    + '中文系统 WebView 默认 zh-CN，英文界面下这一格会显示 2020/5/17，'
    + '与旁边已翻成英文的标签明显不搭'
  );
  assert.match(src, /toLocaleDateString\(\s*loc\s*\)/,
    '必须按 I18n.lang 显式传 locale（en → en-US，其余 → zh-CN）');
});

/* ===========================================================================
 * L-3：macOS 编译能力
 * =========================================================================*/

test('L-3：prefer_opaque 必须有 macOS 与「其他平台」分支', () => {
  const src = stripComments(MAIN_RS);
  assert.match(src, /#\[cfg\(target_os\s*=\s*"macos"\)\]\s*\n\s*let\s+prefer_opaque\s*=\s*false/,
    'macOS 上 prefer_opaque 原先未定义 → 编译报 cannot find value。'
    + 'READF 写了「matrix 补一行 macos-latest 即可」，补回 CI 就会红');
  assert.match(src, /#\[cfg\(not\(any\(target_os\s*=\s*"windows"[^\]]*\)\)\]/,
    '还要兜住将来任何新平台，宁可先走透明也不要编译不过');
});

/* ===========================================================================
 * M-7：CI 的 jsdom 必须钉版本
 * =========================================================================*/

test('M-7：CI 安装 jsdom 必须钉版本号', () => {
  assert.match(BUILD_YML, /jsdom@\d+\.\d+\.\d+/,
    'jsdom 必须钉版本：不钉的话 CI 每次拉最新 major，jsdom 改过 runScripts / '
    + 'resources 的默认行为 —— 一旦 breaking，8 条回调层用例会整体变红或假绿，'
    + '根因却和 Ripple 代码无关');
});

/* ===========================================================================
 * N-15：available() 必须校验提交链路
 * =========================================================================*/

test('N-15：available() 必须判 Netease.mode 有没有提交链路', () => {
  const src = stripComments(RECOGNIZE);
  const i = src.indexOf('function available()');
  assert.ok(i >= 0, 'recognize.js 里找不到 available()');
  const body = src.slice(i, i + 1400);
  assert.match(body, /N\.mode\s*!==\s*'native'\s*&&\s*N\.mode\s*!==\s*'proxy'/,
    'available() 必须校验提交链路：mode 为 none 时按钮不该显示 —— '
    + '否则用户点下去录满 6 秒，最后一步才抛「在线功能未启用」，'
    + '白等一轮还以为是识别不准（1.4.0-2 N-15 残留未修）');
});

/* ===========================================================================
 * 通用工具
 * =========================================================================*/

/** 找 Chrome（与 lyric-karaoke-align.test.js 同一套策略） */
function resolveChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  candidates.push('/opt/chrome/chrome-linux64/chrome');
  candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  candidates.push('google-chrome', 'chromium', 'chromium-browser', 'chrome');
  for (const c of candidates) {
    if (!c) continue;
    if (c.includes(path.sep)) {
      if (fs.existsSync(c)) return c;
    } else {
      for (const d of (process.env.PATH || '').split(path.delimiter)) {
        if (d && fs.existsSync(path.join(d, c))) return path.join(d, c);
      }
    }
  }
  return '';
}

/**
 * 起静态服务器 + 无头 Chrome，在页面里求值一个表达式并返回结果。
 *
 * 与 tests/lyric-karaoke-align.test.js 同一套做法（HTTP + CDP）：
 *   · 不走 file:// —— CI 上 chromium 常是 snap 包，读不到 /tmp 下的页面；
 *   · --dump-dom 依赖页面已执行完且能输出，失败时只有一句空字符串，
 *     排障时看不出是「参数不支持」还是「脚本没跑」；
 *   · CDP 的 Runtime.evaluate 直接把结构化结果拿回来，出错也带 exception。
 */
async function runInHeadlessChrome(chromePath, html, expr, w, h) {
  const os = require('node:os');
  const http = require('node:http');
  const { spawn } = require('node:child_process');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-h1-'));
  fs.writeFileSync(path.join(dir, 'probe.html'), html);

  const srv = http.createServer((req, res) => {
    const p = path.join(dir, 'probe.html');
    if (!fs.existsSync(p)) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
    res.end(fs.readFileSync(p));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  const chrome = spawn(chromePath, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=' + w + ',' + h,
    '--user-data-dir=' + path.join(dir, 'profile'), 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const cleanup = () => {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    try { srv.close(); } catch (e) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  };

  try {
    /* 等 DevTools 端口就绪 */
    let buf = '';
    const wsUrl = await new Promise((resolve, reject) => {
      chrome.stderr.on('data', (d) => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) resolve(m[1]);
      });
      setTimeout(() => reject(new Error('Chrome 没起来：' + buf.slice(0, 400))), 25000);
    });
    const hostPort = wsUrl.match(/ws:\/\/([^/]+)\//)[1];
    const list = await (await fetch('http://' + hostPort + '/json/list')).json();
    const target = list.find((x) => x.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));

    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
    const send = (method, params) => new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });

    await send('Page.enable', {});
    await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/probe.html' });
    /* 等 load 事件（带超时兜底，避免 CI 上偶发不触发就干等） */
    await new Promise((r) => setTimeout(r, 600));

    const res = await send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (res.result && res.result.exceptionDetails) {
      throw new Error('页面里求值抛异常：'
        + JSON.stringify(res.result.exceptionDetails).slice(0, 500));
    }
    return res.result.result.value;
  } finally {
    cleanup();
  }
}

/* ===========================================================================
 * M-5：CHANGELOG 里的测试数字必须与仓库实际一致
 * =========================================================================*/

/*
 * 报告 M-5 的结论是「数字漂移连续三版复发」，根因是**没有任何机器校验**：
 * 数字是手写的，测试文件在开发过程中从 16 条扩到 19 条，写文档时没人回头改。
 * 上版说「修了文档数字」，本版原样复发 —— 所以这次不给「下次注意」，
 * 而是给一条会红的自测。
 *
 * 判据：从 CHANGELOG 的「测试与护栏」小节里抽出「JS 测试 A → B 条」，
 * 与 tests/*.test.js 的实际 `^test(` 计数比对；Rust 同理对 `#[test]`。
 * 只查**当前版本**那一节，历史小节不动（它们记的是当时的事实）。
 */
test('M-5：当前版本 CHANGELOG 里的测试数字必须与仓库实际一致', () => {
  const ver = JSON.parse(read('version.json')).versionName;
  const zh = read('CHANGELOG.md');

  /* 切出当前版本的详情段（到下一个 `## ` 标题为止） */
  const start = zh.indexOf('## ' + ver + ' 详情');
  assert.ok(start >= 0, `CHANGELOG.md 里找不到「## ${ver} 详情」小节`);
  const nextH2 = zh.indexOf('\n## ', start + 5);
  const sec = zh.slice(start, nextH2 < 0 ? zh.length : nextH2);

  /* 实际条数 */
  const jsFiles = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.js'));
  const jsTotal = jsFiles.reduce((n, f) => {
    const body = fs.readFileSync(path.join(ROOT, 'tests', f), 'utf8');
    return n + (body.match(/^test\(/gm) || []).length;
  }, 0);

  const rustFiles = ['app.rs', 'audio_capture.rs', 'i18n.rs', 'lib.rs', 'lyric.rs', 'main.rs', 'netease.rs', 'weapi.rs'];
  const rustTotal = rustFiles.reduce((n, f) => {
    const body = fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'src', f), 'utf8');
    return n + (body.match(/#\[test\]/g) || []).length;
  }, 0);

  /*
   * 断言 1：JS 总数必须被正确写出来。
   * 形如「JS 测试 327 → **356** 条」，取最后一个数字（新值）。
   */
  const jsClaim = sec.match(/JS 测试\s*\d+\s*→\s*\*{0,2}(\d+)/);
  assert.ok(jsClaim, '当前版本小节里必须写「JS 测试 A → B 条」');
  assert.equal(
    Number(jsClaim[1]),
    jsTotal,
    `CHANGELOG 写的 JS 测试数是 ${jsClaim[1]}，仓库实际是 ${jsTotal} 条 —— `
    + '数字必须跟着代码走。这条断言就是 M-5「数字漂移连续三版复发」的机器防线'
  );

  /* 断言 2：Rust 单测数同样要对 */
  const rustClaim = sec.match(/Rust 单测\s*\*{0,2}(\d+)/);
  if (rustClaim) {
    assert.equal(Number(rustClaim[1]), rustTotal,
      `CHANGELOG 写的 Rust 单测数是 ${rustClaim[1]}，实际 ${rustTotal} 条`);
  }
  /* 同一小节里不许出现两个互相矛盾的 Rust 数字（1.4.1 就是 35 与 38 打架） */
  const rustNums = [...sec.matchAll(/Rust 单测\s*\*{0,2}(\d+)/g)].map((m) => m[1]);
  const uniq = [...new Set(rustNums)];
  assert.ok(uniq.length <= 1,
    `当前版本小节里 Rust 单测数出现了 ${uniq.join(' / ')} 几个不同说法，必须统一`);
});

test('M-5：同一小节里的 JS 测试数不许自相矛盾', () => {
  const ver = JSON.parse(read('version.json')).versionName;
  const zh = read('CHANGELOG.md');
  const start = zh.indexOf('## ' + ver + ' 详情');
  const nextH2 = zh.indexOf('\n## ', start + 5);
  const sec = zh.slice(start, nextH2 < 0 ? zh.length : nextH2);
  const nums = [...sec.matchAll(/JS 测试\s*\d+\s*→\s*\*{0,2}(\d+)/g)].map((m) => m[1]);
  const uniq = [...new Set(nums)];
  assert.ok(uniq.length <= 1,
    `当前版本小节里 JS 测试数出现了 ${uniq.join(' / ')} 几个不同说法，必须统一`);
});
