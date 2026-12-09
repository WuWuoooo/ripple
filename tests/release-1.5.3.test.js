/*
 * Ripple 1.5.3 的回归测试。
 *
 * ============================ 为什么单独一个文件 ============================
 *
 * 1.5.2 的审查（T-8）给这个仓库立了一条**新规矩**，本文件就是第一批按它写的：
 *
 *   1.5.2 新增的 39 条护栏里，只有 3 条是真的行为测试，其余全是
 *   `read()` + `assert.match` 的源码字符串断言。字符串断言对两类变化
 *   天然免疫 —— 改注释、换等价写法。于是出现了两次打脸：
 *
 *     · T-1：把 H-1 的修法（setMaybeRemoteText）**退回旧的裸 textContent
 *      写法**，e2e + 元测试 + 源码级测试**全绿**。
 *     · T-2：把 server.js 的 `codePointLength(rtxt) > 140` 整行删掉，
 *       11 条 comment_reply 行为用例**全绿**。
 *
 *   这两条都不是「测试写少了」，是**测的对象与用户走的路不重合**。
 *   所以本文件对 high/medium 级护栏强制三件事：
 *
 *     ① 跑真实产品代码（jsdom 装真 index.html + 真 app.js），不抄一份逻辑；
 *     ② 断言**输出**（返回了什么、DOM 变成了什么、调了谁几次），
 *        不断言**源码里有什么字**；
 *     ③ 每条都写明**变异方向** —— 「把修法退回旧写法，这条必须红」。
 *        没有变异方向的自证就不算护栏。
 *
 * ============================ 三条新功能 ============================
 *
 *   ① 识曲可取消（recognize.js 的 cancel API + app.js 的按钮语义）
 *   ② 识曲结果确认卡（不再直接抢播当前歌，先问「是否是这首？」）
 *   ③ 心动模式同会话复用队列（来回切档不重复请求上游）
 *
 * 加上本轮回归：A-1 重试次数、A-2/A-3 早退探测与谎报、A-5 定时器绑曲目、
 * A-6 冻住自愈、A-7 interrupted/resume、A-8 事件去重、S-1 坏存档、
 * S-2 换歌补探测、U-1 英文折叠、U-6 宽屏不折、U-8 nowrap 收窄、D-4 attempts。
 *
 * 跑法：node --test tests/release-1.5.3.test.js
 *       （全量：RIPPLE_JSDOM=... CHROME_PATH=... TMPDIR=/ bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

/* ============================================================
 * 0. 公共工具
 * ============================================================ */

/**
 * 剥掉 JS 注释（保留行号，方便报错定位）。
 *
 * 为什么每条源码级断言都必须先剥：本项目的注释极其详尽，而且**故意**
 * 在注释里写出旧写法的名字（「以前这里写的是 xxx,后来错了」）。
 * 不剥注释的话，「把调用删掉」这个变异仍然能匹配到注释里的那个名字，
 * 测试保持绿色 —— 一条永远绿的防线比没有防线更糟（1.5.0 H-2 的教训）。
 */
const stripComments = (t) => t
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|\s)\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '));

/** 从 `function name(` / `name(...) {` 处按花括号配对切出完整函数体 */
function sliceFn(src, name) {
  const re = new RegExp('(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(src);
  if (!m) return '';
  const open = src.indexOf('{', m.index + m[0].length - 1);
  let depth = 0;
  let inS = null;
  let inLine = false;
  let inBlock = false;
  for (let k = open; k < src.length; k++) {
    const c = src[k];
    const n = src[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; k++; } continue; }
    if (inS) { if (c === '\\') { k++; continue; } if (c === inS) inS = null; continue; }
    if (c === '/' && n === '/') { inLine = true; k++; continue; }
    if (c === '/' && n === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inS = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, k + 1); }
  }
  return '';
}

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
const JSDOM_MOD = loadJsdom();
const JSDOM = JSDOM_MOD && JSDOM_MOD.JSDOM;
const SKIP_JSDOM = !JSDOM;
if (SKIP_JSDOM) {
  const msg = '⚠️ 跳过 1.5.3 的全部行为级用例：找不到 jsdom（设 RIPPLE_JSDOM 即可）';
  console.error((process.env.CI || process.env.GITHUB_ACTIONS) ? '::warning::' + msg : msg);
}

/* ------------------------------------------------------------ 真 App 引导器 */

/**
 * 在 jsdom 里装载**真实的整份前端**，返回 window。
 *
 * 为什么值得付这个代价（约 0.6~1.5s/次）：1.5.2 的假绿全是「不跑产品代码」
 * 导致的。要证明「点确认后播的是识别结果那首」这类结论，除了真的让
 * app.js 跑起来、真的点按钮、真的看 Player.track，没有第二条路。
 *
 * 装载顺序**必须与 index.html 的 <script src> 顺序一致** ——
 * 这些文件之间靠全局变量与执行顺序耦合（i18n.js 必须在 app.js 之前，
 * store.js 必须在 player.js 之前…）。顺序错了不会报错，只会静默少功能，
 * 然后测试以某种莫名其妙的姿态红了。
 *
 * 桩只打在**环境层**（matchMedia / fetch / 计时器），不碰任何业务判据：
 * 业务逻辑一律走真代码。
 *
 * @param {object} [opt]
 * @param {string} [opt.lang]     初始界面语言（'zh' | 'en'），默认 zh
 * @param {number} [opt.width]    视口宽（决定设置页是否折叠）
 * @param {number} [opt.height]   视口高
 * @param {function} [opt.patch]  (win) => void，在 app.js 之前对 window 做额外布置
 * @param {string} [opt.appSource] 用这段源码代替 app.js（变异自证用；仓库文件不动）
 * @returns {{win: object, dom: object, close: function}}
 */
function bootApp(opt) {
  const o = opt || {};
  const html = read('app', 'index.html');
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://127.0.0.1:9/',
  });
  const win = dom.window;

  /* ---- 环境桩（每个都是 jsdom 缺的浏览器能力，不含任何业务判据） ---- */
  win.matchMedia = win.matchMedia || ((q) => ({
    matches: false, media: q,
    addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {},
  }));
  /*
   * fetch 一律失败：本组用例关心的是**本地状态机**，不要让它去碰网络。
   * 需要上游数据的用例自己注入 stub（见 Netease 相关的几条）。
   */
  win.fetch = () => Promise.reject(new Error('测试环境禁网'));
  try { win.localStorage.clear(); } catch (e) {}

  /*
   * 视口尺寸用 defineProperty 覆盖：jsdom 的 innerWidth 默认 1024，
   * 而真机基准是 411×914。U-1/U-6 这两条恰恰是**按视口宽度分支**的，
   * 用默认 1024 测等于在测平板，测不出手机端的 bug。
   */
  const setViewport = (w, h) => {
    try {
      Object.defineProperty(win, 'innerWidth', { value: w, configurable: true, writable: true });
      Object.defineProperty(win, 'innerHeight', { value: h, configurable: true, writable: true });
    } catch (e) { /* 某些版本不允许覆盖，退回默认值（用例会自己 assert） */ }
  };
  setViewport(o.width || 390, o.height || 844);

  /* ---- 语言：i18n.js 在解析期就要能读到，所以先单独装 ---- */
  /*
   * ===== 语言必须**同时**写进存档，不能只调 setLang =====
   *
   * 这是一个 100% 会踩的坑，实测踩到了：
   *   `setLang('en', true)` 只改 i18n 的运行期 CUR + 把当前 DOM 翻一遍。
   *   而 app.js 的 boot() 里有一条 `applyLangSetting()`，它读的是
   *   **Store.state.settings.lang** —— 存档里没有这个值（或还是 zh）时，
   *   会用 resolveLang() 把语言**校正回 zh**。
   *
   * 于是整页在 boot 之后又变回中文，任何「英文界面下 xxx」的断言都
   * 退化成「中文界面下 xxx」—— 而中文界面下中文匹配当然能过，
   * 于是这条 U-1 用例在变异后**依然是绿的**（假绿）。
   * 实测：不预置存档时变异体照样折起 5 组；预置 lang:'en' 之后变异体折 0 组。
   *
   * 所以这里先把 lang 写进 localStorage 再装 i18n.js ——
   * i18n.js 自己的 readLangFromStorage() 也因此能读到正确语言，
   * 两条取语言的路径就一致了。
   */
  const wantLang = o.lang || 'zh';
  try {
    win.localStorage.setItem('ripple.state.v1', JSON.stringify({
      schema: 6, settings: { lang: wantLang },
    }));
  } catch (e) { /* 隐私模式之类：下面的 setLang 仍然生效，但用例会自己 assert 语言 */ }
  win.eval(read('app', 'js', 'i18n.js'));
  win.eval(read('app', 'js', 'lang', 'en.js'));
  win.I18n.setLang(wantLang, true);

  /* ---- 其余依赖，顺序同 index.html ---- */
  const ORDER = [
    'js/version.js', 'js/perf.js', 'js/log.js', 'js/lrc.js', 'js/lyricfill.js',
    'js/netease.js', 'js/store.js', 'js/player.js', 'js/qrcode.js',
    'js/glass-lens.js',
  ];
  for (const f of ORDER) win.eval(read('app', f));

  if (o.patch) o.patch(win);

  /* ---- 被测主体 ---- */
  /*
   * o.appSource：变异自证专用。传进来就用它代替磁盘上的 app.js
   * （仓库文件一个字节都不动 —— 我的写作用域只有 tests/）。
   */
  win.eval(o.appSource || read('app', 'js', 'app.js'));

  return { win, dom, close: () => { try { dom.window.close(); } catch (e) {} } };
}

/** 等一个条件成立（轮询）。失败时抛带上下文的错，便于定位。 */
async function waitFor(fn, what, timeoutMs) {
  const limit = timeoutMs || 3000;
  const t0 = Date.now();
  while (Date.now() - t0 < limit) {
    let v;
    try { v = fn(); } catch (e) { v = false; }
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('等待超时（' + limit + 'ms）：' + what);
}

/** 让出若干个事件循环，供 boot 里那些 await 链推进 */
const settle = (ms) => new Promise((r) => setTimeout(r, ms || 30));

/* ============================================================
 * ① 新功能：识曲可取消（recognize.js 的 cancel API）
 *
 * 这一组用 vm 装 recognize.js —— 它是一个挂在 window 上的 IIFE，
 * 依赖的浏览器对象全部可控。**不装载 app.js**，因为这里要验的是
 * 「取消机制本身」，UI 那一层单独测（见 ②）。
 * ============================================================ */

/**
 * 在干净的假 window 里装载 recognize.js。
 *
 * 与 tests/recognize.test.js 的差别：这里的假 AudioContext **能记录
 * close() 是否被调用**、track 能记录 stop()，因为「取消必须不留麦克风占用」
 * 是 1.5.3 新功能的硬要求（B-1 那种「看着取消了、其实还在录」最容易复发）。
 */
function loadRecognize() {
  const win = {};
  win.window = win;
  win.console = { log() {}, warn() {}, error() {} };

  const logs = [];
  win.Log = { add(t, m) { logs.push(t + ': ' + m); }, err() {} };

  /*
   * 麦克风：每次 getUserMedia 造一批新 track，并记录 stop()。
   *
   * 为什么要记录 readyState 与 stop 次数，而不是只记「stop 被调用过」：
   * 「调用过 stop」和「麦克风真的松手了」是两件事。生产代码里 stop 包在
   * try/catch 里（有些内核二次 stop 会抛），要是某一条 track 没被遍历到，
   * 日志照样会写「已释放」，而实际还有一条在录。只有 readyState 是硬证据。
   */
  const streams = [];
  win.navigator = {
    mediaDevices: {
      getUserMedia() {
        const tracks = [makeTrack(), makeTrack()];
        const s = { tracks, getTracks: () => tracks, getAudioTracks: () => tracks };
        streams.push(s);
        return Promise.resolve(s);
      },
    },
  };
  function makeTrack() {
    return {
      readyState: 'live',
      stopped: 0,
      stop() { this.stopped++; this.readyState = 'ended'; },
    };
  }

  const ctxs = [];
  win.AudioContext = function AudioContext(opts) {
    this.opts = opts || {};
    this.sampleRate = (opts && opts.sampleRate) || 44100;
    this.state = 'running';
    this.destination = {};
    this.closed = 0;
    this.resume = () => Promise.resolve();
    this.close = () => { this.closed++; this.state = 'closed'; return Promise.resolve(); };
    this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    this.createScriptProcessor = () => ({ onaudioprocess: null, connect() {}, disconnect() {} });
    ctxs.push(this);
  };

  win.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
  win.atob = (s) => Buffer.from(s, 'base64').toString('binary');
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;

  /* 提交链路：都能用（否则 available() 直接 false，取消无从谈起） */
  win.Netease = { mode: 'native' };
  win.RippleAFP = {
    createBuffer: () => ({
      ExtractQueryFP: () => ({ size: () => 8, get: (i) => i % 2 }),
    }),
  };
  win.__RIPPLE_AFP_WASM_URL__ = 'blob:test';

  vm.runInContext(read('app', 'js', 'recognize.js'), vm.createContext(win),
    { filename: 'recognize.js' });

  return { win, logs, streams, ctxs };
}

test('1.5.3 识曲取消：中途 cancel 让 listen 以 kind=aborted reject（真跑 recognize.js）', async () => {
  /*
   * 用户要求（1.5.3 新功能①）：识曲过程中再点一次按钮＝取消。
   *
   * 取消必须是**结构化错误**，不是一个 resolve(null)：
   * app.js 的成功分支会拿到一个空结果，还得反过来猜「这是识别没结果
   * 还是被取消了」。kind 判据不匹配文案，英文界面下也不会失效（H-7）。
   *
   * 变异方向：把 `_cancelReject(...)` 那行删掉（改成 resolve），
   * 本条会以「listen 一直不 settle / kind 不是 aborted」变红。
   */
  const { win } = loadRecognize();
  assert.equal(win.Recognize.available(), true,
    '（前提）识曲可用，否则这条用例根本走不到采集阶段');

  const p = win.Recognize.listen();
  /* 立刻挂 catch，避免「先 reject 后挂」导致的 unhandledRejection 噪音 */
  const outcome = p.then(
    (v) => ({ ok: true, v }),
    (e) => ({ ok: false, kind: e && e.kind, message: e && e.message })
  );

  await settle(60);                        /* 让 getUserMedia 落地 */
  assert.equal(win.Recognize.cancel(), true, '有识曲在跑时 cancel() 必须返回 true');

  const r = await outcome;
  assert.equal(r.ok, false, '被取消的 listen() 必须 reject，不能 resolve —— '
    + 'resolve 会让上层猜不出「取消」还是「没识别到」');
  assert.equal(r.kind, 'aborted',
    '取消必须以 kind="aborted" reject（实得 kind=' + r.kind + ', message=' + r.message + '）—— '
    + 'app.js 靠这个 kind 决定静默处理，匹配文案在英文界面下会失效');
});

test('1.5.3 识曲取消：cancel 之后麦克风必须真的停、AudioContext 必须真的关', async () => {
  /*
   * 这是 1.5.3 需求的**硬要求**：「取消必须不留下麦克风占用」。
   *
   * 只让 Promise reject 是**不够的** —— 用户会看到「已取消」的提示，
   * 而麦克风灯还亮着、系统还在录音。那比不取消更糟（隐私感受）。
   *
   * 判据不能是「源码里有 stop() 这个字」（那对「调了但没调通」免疫），
   * 必须是**对象状态真的变了**：track.readyState 变 ended、ctx.state 变 closed。
   *
   * 变异方向：把 _activeStop 注册那段删掉（或 cancel 里不调 stop()），
   * 本条会以 readyState 仍是 'live' / ctx 未关而变红。
   */
  const { win, ctxs, streams } = loadRecognize();

  const p = win.Recognize.listen();
  p.catch(() => {});
  await settle(60);
  win.Recognize.cancel();
  await settle(80);

  assert.ok(ctxs.length >= 1, '（前提）webListen 必须建过 AudioContext');
  const ctx = ctxs[ctxs.length - 1];
  assert.equal(ctx.state, 'closed',
    '取消后 AudioContext 必须真的 closed（实得 ' + ctx.state + '）—— '
    + '只 reject 不关 ctx，麦克风链路还在跑，用户会觉得「说取消了还在录」');
  assert.ok(ctx.closed >= 1, 'close() 必须被真的调用过（计数 ' + ctx.closed + '）');

  const allTracks = streams.flatMap((s) => s.tracks);
  assert.ok(allTracks.length >= 1, '（前提）至少拿到过一条 track');
  for (const t of allTracks) {
    assert.equal(t.readyState, 'ended',
      '取消后每条 MediaStreamTrack 的 readyState 都必须是 ended（实得 ' + t.readyState + '）'
      + ' —— 否则麦克风占用没释放，这是 1.5.3 需求的硬要求');
  }
});

test('1.5.3 识曲取消：idle 时 cancel() 返回 false 且不抛；连续 cancel 不抛', async () => {
  /*
   * 语义要求（写进 recognize.js 的 JSDoc，app.js 按它接）：
   *   · 没有进行中的识曲 → 返回 false，**不抛**；
   *   · 可重复调用，第二次起返回 false，仍不抛。
   *
   * 为什么必须「不抛」而不是「抛错」：按钮连点两下是很常见的动作，
   * 抛错会让用户连点就冒一个红 toast —— 那是把一个正常操作当异常报。
   *
   * 变异方向：把 `if (!token && !_cancelReject) return false;` 改成抛错，
   * 本条的前两句直接红。
   */
  const { win } = loadRecognize();

  /* ① 从来没识曲过 */
  assert.equal(win.Recognize.cancel(), false, 'idle 态 cancel() 必须返回 false');
  assert.doesNotThrow(() => win.Recognize.cancel(), 'idle 态连调两次也不能抛');

  /* ② 一次真实取消之后再调 */
  const p = win.Recognize.listen();
  p.catch(() => {});
  await settle(60);
  assert.equal(win.Recognize.cancel(), true, '第一次 cancel 返回 true');
  assert.equal(win.Recognize.cancel(), false, '重复 cancel 必须返回 false（不重复 reject / 不重复 close）');
  assert.doesNotThrow(() => win.Recognize.cancel(), '连续 cancel 不许抛');
  await settle(60);
});

test('1.5.3 识曲取消：cancel 后还能重新开始一次（不能把模块状态锁死）', async () => {
  /*
   * 1.5.2 之前这个项目反复踩「视觉 idle、逻辑仍 busy」的坑
   * （1.4.2 M-1：按钮看着能点、点了没反应）。取消功能把状态机又加宽了一层，
   * 最容易出的错是：取消后 token/句柄没归还 → 下一次 listen 立刻被旧状态拖住。
   *
   * 判据：取消一次、再 listen 一次，第二次必须能真的进入采集
   * （拿到 AudioContext + getUserMedia），而不是直接 reject。
   *
   * 变异方向：_endOp 里不做 token 身份比对、无条件清句柄，
   * 或者 cancel 后不归还 _activeToken —— 第二次 listen 会异常或立刻失败。
   */
  const { win, ctxs } = loadRecognize();

  const p1 = win.Recognize.listen();
  p1.catch(() => {});
  await settle(60);
  win.Recognize.cancel();
  await settle(80);
  const afterFirst = ctxs.length;

  const p2 = win.Recognize.listen();
  const outcome2 = p2.then(() => 'resolved', (e) => 'rejected:' + (e && e.kind));
  await settle(120);
  assert.ok(ctxs.length > afterFirst,
    '取消后重新 listen 必须能再建一次 AudioContext（' + afterFirst + ' → ' + ctxs.length + '）'
    + ' —— 说明模块状态被锁死了，用户取消一次之后识曲就再也用不了');
  /* 第二次仍在跑（我们没取消它），把它取消掉收拾干净 */
  assert.equal(typeof outcome2.then, 'function');
  win.Recognize.cancel();
  await settle(60);
});

/* ============================================================
 * ② 回归：A-1 AbortError 重试次数（1.5.2 是 blocker，靠 vm 抠 play() 状态机）
 *
 * 这是 1.5.2 被判定「假绿」最典型的一条：把 `_abortRetried = false`
 * 留在 setTimeout 里（重试发起瞬间抹掉标记），实测 play() 每 120ms
 * 抛一次 AbortError、每次都认为「还没重试过」→ 无限重试、give up 永不达。
 * 而当时没有任何测试能感觉到 —— 测试只查了「源码里有 _abortRetried」。
 * ============================================================ */

/**
 * 把 player.js 的 `play()` 抽出来单独跑。
 *
 * 「抽出来跑」而不是「装整个 Player」：Player 是挂在 window 上的大对象，
 * 初始化要音频元素、Store、事件总线；但 play() 的**重试状态机**只依赖
 * 它自己和几个空实现的方法。抽出来跑能精确控制「元素永远不 alive」
 * 这个前提，而装整个 Player 反而很难稳定地造出那个状态。
 *
 * 注意：这不是「抄一份实现」—— 函数体是从源码里切出来的原文，
 * 改产品代码这里就必须跟着变，所以它测的是真代码（heartmode.test.js
 * 用同一套手法，那里的注释解释了为什么这么写）。
 *
 * @param {string} src      player.js 源码（可以是被变异过的副本）
 * @param {object} [over]   覆盖 self 上的字段（用来制造不同场景）
 * @returns {{play: function, timers: Array, emitted: Array, log: Array, playCount: function, self: object}}
 */
function makePlayHarness(src, over) {
  const o = over || {};
  const raw = sliceFn(src, 'play');
  assert.ok(raw.length > 2000,
    '切不出 play()（' + raw.length + ' 字符）—— 锚点漂了，本条用例失去依据');
  const inner = raw.slice(raw.indexOf('{') + 1, raw.lastIndexOf('}'));

  const timers = [];
  const emitted = [];
  const log = [];
  let playCount = 0;

  const self = {
    track: { id: 't1', title: 'T1', src: 'http://x/a.mp3' },
    ctx: null,
    playing: false,
    _pendingPlay: true,
    _blockedOnce: false,
    _abortRetried: false,
    _abortRetryFor: null,
    _targetVol: 0.85,
    _recoverStuckFade() {},
    _forceClearFade() {},
    _fadeTo() {},
    _armGestureResume() {},
    _emit(ev) { emitted.push(ev); },
    _playMuted() { return Promise.resolve(false); },
  };
  Object.assign(self, o);

  /*
   * 元素：**永远不 alive**。
   * `paused:true / readyState:0 / currentTime:0` 正好对应 play() 里
   * 「元素确实没在动」那三条判据都不成立 —— 也就是「被打断，但不 alive」。
   * 这正是 load() 重载与起播赛跑时的真实形态。
   */
  self.el = {
    paused: true, readyState: 0, currentTime: 0, muted: false,
    play() {
      playCount++;
      self.el.paused = false;
      return Promise.reject(Object.assign(new Error('aborted by test'), { name: 'AbortError' }));
    },
  };

  const g = {
    Store: { state: { settings: { fade: false } } },
    Log: { add(tag, msg) { log.push(msg); }, err() {} },
  };
  // eslint-disable-next-line no-new-func
  const factory = new Function('g', 'setTimeout', 'clearTimeout',
    'return async function play(){' + inner + '};');
  const play = factory(
    g,
    (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    () => {}
  ).bind(self);
  self.play = play;

  return { self, play, timers, emitted, log, playCount: () => playCount };
}

/** 反复「跑一个定时器 → 让它重新发起 play」，最多 max 轮 */
async function driveRetries(h, max) {
  const MAX = max || 30;
  await h.play();
  let guard = 0;
  while (h.timers.length && guard < MAX) {
    const t = h.timers.shift();
    guard++;
    await t.fn();       /* 回调里会 this.play()（async，跑到第一个 await 前是同步的） */
    /* 让 play() 里那条 await this.el.play() 的 reject 落地 */
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  }
  return guard;
}

test('1.5.3 A-1：AbortError 重试次数恰好 1 次，第 2 次 give up 并 emit sourcefail', async () => {
  /*
   * 审查 A-1（blocker）原样复现：
   *
   *   player.js:1479-1483 的 setTimeout 回调里先 `this._abortRetried = false`
   *   再 `this.play()` —— 标记在重试发起的瞬间就被抹掉，于是
   *   「已重试」这个结论永远不成立，give up 分支永不可达。
   *
   * 实测（审查员的变异跑）：30 次上限内 playCount=31、giveUpCount=0。
   * 用户看到的是软件日志里那行 retry once 连续刷几十上百条，
   * 而真正该发生的事（「这首放不了，跳过」）一次都没发生。
   *
   * 本用例的判据是**两个数字**，缺一不可：
   *   · play() 被调用 ≥1 次，且**不超过 2 次**（首发 + 1 次重试）；
   *   · sourcefail 恰好 emit 1 次（认输并告诉上层「这首不行」）。
   *
   * 只测「sourcefail 有 emit」是不够的：无限重试的旧写法里，如果哪天
   * 有人顺手补个 emit，它会变成「每 120ms emit 一次」—— 仍然不对。
   * 只测「play 次数 ≤ 2」也不够：彻底不重试（0 次重试）同样 ≤ 2，
   * 而那是把「能救回来的中断」也放弃了。所以两个都要钉。
   */
  const h = makePlayHarness(read('app', 'js', 'player.js'));
  const rounds = await driveRetries(h, 30);

  const plays = h.playCount();
  const fails = h.emitted.filter((x) => x === 'sourcefail').length;

  assert.ok(plays >= 2,
    'play() 只被调了 ' + plays + ' 次 —— 一次重试都没有，'
    + '那「被中断的播放」就救不回来了（A-1 的修法是**保留**那一次重试）');
  assert.ok(plays <= 2,
    'play() 被调了 ' + plays + ' 次（跑了 ' + rounds + ' 轮定时器）—— '
    + 'AbortError 只该重试**一次**。超过 2 次说明 _abortRetried 标记又被抹掉了，'
    + 'give up 分支不可达 → 每 120ms 无限重试（这正是 A-1 的 blocker 形态）');
  assert.equal(fails, 1,
    'sourcefail 必须恰好 emit 1 次（实得 ' + fails + ' 次）—— '
    + '0 次说明 give up 分支不可达（无限重试），'
    + '>1 次说明每轮重试都在往上层报失败，上层会反复跳歌');
  assert.equal(h.timers.length, 0,
    '驱动结束后不该还有挂着未跑的定时器（实得 ' + h.timers.length + ' 个）—— '
    + '说明还在排下一次重试');
});

test('1.5.3 A-1 变异自证：把重置写回 setTimeout 里，上面那条必须红', async () => {
  /*
   * 这条是**自证元测试**，T-8 立的规矩：high/medium 级护栏必须有
   * 「把修法退回旧写法，本条必须变红」的实证，否则不算护栏。
   *
   * 变异还原的是 1.5.2 的**原始写法**（审查报告给的那段），
   * 不是随便改坏 —— 只有真的退回复现路径，才能证明这条测试拦得住复发。
   *
   * 那一版的样子（注释保留、代码换掉）：
   *     this._abortRetried = true;          ← 置位
   *     setTimeout(() => {
   *       this._abortRetried = false;       ← 重试发起前抹掉（BUG）
   *       this.play();
   *     }, 120);
   */
  const src = read('app', 'js', 'player.js');

  /*
   * 构造变异：在 `this.play();`（定时器回调里那一句）之前插入重置。
   * 只替换**定时器回调里**的那次调用 —— 全文还有其他 this.play() 调用点。
   */
  const anchor = 'this._pendingPlay = false;\n            this.play();';
  if (!src.includes(anchor)) {
    assert.fail('找不到定时器回调里的 `this._pendingPlay = false; this.play();` —— '
      + 'A-5/A-1 的实现写法变了，请同步本条变异锚点（不要因此删掉这条自证）');
  }
  const mutated = src.replace(
    anchor,
    'this._abortRetried = false; this._abortRetryFor = null;  /* MUTATED: 1.5.2 旧写法 */\n'
    + '            this._pendingPlay = false;\n            this.play();'
  );
  assert.notEqual(mutated, src, '（前提）变异必须真的改了源码');

  const h = makePlayHarness(mutated);
  await driveRetries(h, 30);
  const plays = h.playCount();
  const fails = h.emitted.filter((x) => x === 'sourcefail').length;

  /*
   * 变异版的期望：**无限重试**。这里不重复整套断言，只证明
   * 「上一条那三个数字在这种写法下都拿不到」——只要有一个数字不对，
   * 上一条就会红，自证成立。
   */
  const oldWouldFail = plays > 2 || fails !== 1;
  assert.ok(oldWouldFail,
    '把重置写回 setTimeout 之后，play() 竟然还是只调了 ' + plays + ' 次、'
    + 'sourcefail ' + fails + ' 次 —— 说明上一条用例**分不出新旧写法**（假绿）。'
    + '必须重写它：判据要落在 play 次数与 emit 次数上，不能只看源码里有没有标记。');
});

/* ============================================================
 * ③ 回归：A-5 AbortError 重试定时器必须绑定「发起时的那一首」
 *
 * 1.5.2 新加的这个 setTimeout 是仓库里**唯一**没有 el/track 守卫的
 * 延迟回调（_onEnded / _fadeTo 都有）。A-1 让重试变多之后，它的危害
 * 被放大成：排了 120ms 定时器 → 100ms 时用户点下一首 → 回调照样在
 * **新曲目**上 this.play()，带着旧曲目的重试状态 → 两次起播、日志交叠。
 * ============================================================ */

test('1.5.3 A-5：120ms 窗口内切歌，旧定时器不得在新曲目上发起播放', async () => {
  /*
   * 场景：play() 因 AbortError 排了一个 120ms 重试 → 在这 120ms 内用户切歌
   * （this.track 与 this.el 都换了）→ 定时器到点。
   *
   * 正确行为：这次重试**作废**，新曲目一次都不该被旧定时器碰。
   *
   * 判据是「切歌之后 play() 有没有被调用过」：
   *   · 旧写法：回调无条件 this.play() → 在新曲目上跑一次（错）；
   *   · 新写法：回调先比 track 与 el 的身份 → 不等就 return（对）。
   *
   * 注意这里**不能**断言「play 次数恰好 1」。因为重试被作废之后，
   * 用户切歌本身会走 load()/play() 那条正常路径，而我们这个 harness
   * 只跑 play()、不跑 load()，所以「切歌后有没有再播」在 harness 里
   * 只能靠 `self.play` 被调用与否来判断。为了让断言干净，我们
   * 把 self.play 换成一个纯计数器 —— 回调要是调了它，计数就 +1。
   *
   * 变异方向：把回调开头那两句身份比对删掉，本条必须红。
   */
  const src = read('app', 'js', 'player.js');
  const raw = sliceFn(src, 'play');
  const h = makePlayHarness(src);

  /* 在第一次 AbortError 之后、定时器到点之前，切歌 */
  await h.play();
  assert.equal(h.timers.length, 1, '（前提）AbortError 之后应该排了一个重试定时器');
  const t = h.timers.shift();

  /*
   * 切歌：只换 track / el 的**身份**，不跑 load()。
   * 换成一对照样「永远不 alive」的元素，这样如果旧回调真的调了 play()，
   * 它会走完整个 AbortError 分支、把 playCount 再 +1 —— 计数就是证据。
   */
  h.self.track = { id: 't2', title: 'T2', src: 'http://x/b.mp3' };
  h.self.el = {
    paused: true, readyState: 0, currentTime: 0, muted: false,
    play() { h.self._callsAfterSwitch = (h.self._callsAfterSwitch || 0) + 1; h.self.el.paused = false;
      return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); },
  };
  const beforeSwitch = h.playCount();

  await t.fn();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(h.playCount(), beforeSwitch,
    '切歌之后旧的重试定时器仍然调用了 play() —— 这次重试属于**上一首**，'
    + '在新曲目上重放会表现为「两次起播、日志交叠、state 抖两下」（A-5）');
  assert.equal(h.self._callsAfterSwitch || 0, 0,
    '旧定时器在新元素上调了 play()（A-5 复现）');
});

test('1.5.3 A-5：旧定时器作废时不能把新歌刚拿到的重试额度抹掉', async () => {
  /*
   * A-5 的修法里有一句很容易写错的话（审查报告专门点了）：
   *
   *   「交还额度」时**只在额度确实属于旧那一首时**才清。
   *
   * 写错的样子是无条件 `this._abortRetried = false`。后果：
   * 用户切歌 → 新歌立刻也被打断 → 新歌拿到自己的重试额度 →
   * 旧定时器 120ms 后醒来，无条件把新歌的额度抹掉 →
   * 新歌又多了一次重试机会，整体退化成「重试次数不可控」。
   *
   * 这个 bug 在真机上极难触发（要两条中断撞在 120ms 内），
   * 只能靠状态机级测试钉住。
   *
   * 判据：旧定时器醒来后，**属于新歌**的 _abortRetried 必须还是 true，
   * 且 _abortRetryFor 仍然指着新歌。
   */
  const src = read('app', 'js', 'player.js');
  const h = makePlayHarness(src);

  await h.play();
  const t = h.timers.shift();
  assert.ok(t, '（前提）应该排了一个重试定时器');

  /* 模拟：切到新歌，且新歌**已经**拿到了自己的额度 */
  h.self.track = { id: 't2', title: 'T2', src: 'http://x/b.mp3' };
  h.self.el = { paused: true, readyState: 0, currentTime: 0, muted: false, play() { return Promise.reject(new Error('x')); } };
  h.self._abortRetried = true;
  h.self._abortRetryFor = 't2';

  await t.fn();

  assert.equal(h.self._abortRetried, true,
    '旧定时器作废时把**新歌**的重试额度抹掉了 —— 新歌会多一次重试机会，'
    + '重试次数退化成不可控（A-5 的反向坑）');
  assert.equal(h.self._abortRetryFor, 't2',
    '旧定时器把额度归属改掉了 —— 归属被清空后，新歌的判断会永远认为「没重试过」');
});

/* ============================================================
 * ④ 回归：A-7 AudioContext 的 'interrupted' 状态必须 resume
 *
 * 部分 WebKit 内核在媒体被打断后把 ctx 置成 'interrupted'。
 * 1.5.2 的判据只认 'suspended' → 这类内核上整条音频图静音，
 * 用户看到「进度在走却没声音」。
 * ============================================================ */

/** 把 resumeCtx() 抽出来跑，返回 { fn, resumed(), setState() } */
function makeResumeHarness(src) {
  const raw = sliceFn(src, 'resumeCtx');
  assert.ok(raw.length > 400, '切不出 resumeCtx()（' + raw.length + ' 字符）—— 锚点漂了');
  const inner = raw.slice(raw.indexOf('{') + 1, raw.lastIndexOf('}'));
  let resumed = 0;
  const self = {
    ctx: {
      state: 'suspended',
      resume() { resumed++; return Promise.resolve(); },
    },
  };
  const g = { Log: { add() {}, err() {} } };
  // eslint-disable-next-line no-new-func
  const fn = new Function('g', 'return function resumeCtx(){' + inner + '};')(g).bind(self);
  return {
    fn,
    self,
    resumed: () => resumed,
    setState(s) { self.ctx.state = s; },
    /* 返回一个「没有 ctx」的变体：Player.init 之前调用它必须不抛 */
    noCtx() {
      self.ctx = null;
      return fn;
    },
  };
}

test('1.5.3 A-7：state=interrupted 必须 resume；closed 不 resume；running 不白调', () => {
  /*
   * 三端语义必须同时成立，缺一条都不算修好：
   *
   *   · 'interrupted' —— 必须 resume（这是 A-7 要新增的那一档）；
   *   · 'closed'      —— **不许** resume（对已关闭 ctx 调 resume 只会抛错，
   *                      而且它已经把音频图释放了，救不回来）；
   *   · 'running'     —— 不许白调（resume 本身无害，但无谓地排一个微任务，
   *                      而且日志会刷「running -> resume」这种噪音）。
   *
   * 为什么必须一次测齐三档：审查 1.5.2 的元测试只匹配
   * `state === 'suspended'` 这个**字面量**，fe-player 为了保住那个锚点
   * 只好放弃更清晰的 `const st = c.state` 写法。只测 interrupted
   * 而不管 closed/running 的话，实现退化成「不是 running 就 resume」
   * 也会绿 —— 那会把 closed 也救进来。
   *
   * 变异方向：把判据退回 `c.state === 'suspended'`，interrupted 那档红；
   * 把判据放宽成「只要不是 running」，closed 那档红。
   */
  const src = read('app', 'js', 'player.js');

  const hInt = makeResumeHarness(src);
  hInt.setState('interrupted');
  assert.equal(hInt.fn(), true,
    "state='interrupted' 时必须返回 true 并调用 resume —— 这是 A-7 的修法本体。"
    + '部分 WebKit 内核在媒体被打断后就是这个状态，不救整条音频图静音');
  assert.equal(hInt.resumed(), 1, "state='interrupted' 必须真的调用 ctx.resume()");

  const hSusp = makeResumeHarness(src);
  hSusp.setState('suspended');
  assert.equal(hSusp.fn(), true, "state='suspended' 一直都要 resume（别在放宽时把它弄丢）");
  assert.equal(hSusp.resumed(), 1);

  const hClosed = makeResumeHarness(src);
  hClosed.setState('closed');
  assert.equal(hClosed.fn(), false,
    "state='closed' **不许** resume —— 对已关闭的 ctx 调 resume 只会抛错，"
    + '而且图已经销毁了，救不回来。把判据写成「不是 running 就 resume」就会踩到这个');
  assert.equal(hClosed.resumed(), 0, "state='closed' 不能调用 ctx.resume()");

  const hRunning = makeResumeHarness(src);
  hRunning.setState('running');
  assert.equal(hRunning.fn(), false,
    "state='running' 时不白调 resume —— 它无害但会刷无意义的 EQ 日志，"
    + '而且让「有没有真的需要救」这件事变得不可观测');
  assert.equal(hRunning.resumed(), 0);

  /*
   * 额外一档：未来内核可能引入别的中间态（这里用 'weird' 代替）。
   * 语义上「既不是 running 也不是 closed」= 图是静的 = 需要救。
   * 这一条让实现必须写成「白名单排除」而不是「枚举已知坏态」——
   * 后者每遇到一个新内核就要补一次，正是本项目反复踩的那类坑。
   */
  const hOther = makeResumeHarness(src);
  hOther.setState('weird-unknown-state');
  assert.equal(hOther.fn(), true,
    '未知的中间态也必须尝试 resume —— 判据应是「排除 running/closed」而不是'
    + '「枚举 known-bad」（否则每来一个新内核就要补一次）');

  /* init 之前没有 ctx：不能抛 */
  const hNo = makeResumeHarness(src);
  const noCtxFn = hNo.noCtx();
  assert.doesNotThrow(() => noCtxFn(), '没有 ctx 时 resumeCtx() 不能抛（Player.init 前会调它）');
  assert.equal(noCtxFn(), false, '没有 ctx 时应返回 false');
});

/* ============================================================
 * ⑤ 回归：U-1 英文态设置页 5 个低频分组必须能折起来
 *
 * 1.5.2 的 bug：`bindGroupAccordion` 用 `lbl.textContent` 去匹配硬编码的
 * 中文数组 GROUP_FOLD。而 i18n 在 app.js 解析期就把中文换成了译文 ——
 * 英文界面下 lbl.textContent 是 "Lyrics"，一个都匹配不上 →
 * 5 个分组 100% 折不起来（用户点上去毫无反应）。
 *
 * ============================================================ 为什么这条必须是 DOM 测试 ===
 *
 * 1.5.2 修过这个 bug（U-1），但守护它的是源码断言。源码断言看不出
 * 「判据能不能真的把 DOM 认出来」—— 把 grpFoldKeyOf 退回中文匹配，
 * 源码里照样有 `data-grp-fold` 这个字符串（在注释里、在 GRP_FOLD 表里），
 * 断言全绿。只有真跑一遍、数一数 DOM 里出现了几个 .grp-head 才算数。
 * ============================================================ */

test('1.5.3 U-1：英文界面下设置页必须折起 5 个低频分组（真 DOM）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 装载真 index.html + 真 i18n.js + 真 en.js + 真 app.js，语言设成英文，
   * 视口设成真机竖屏（390×844），等 boot 跑完 bindEvents，
   * 然后数 .grp-head。
   *
   * 关键点：**language 必须在 app.js 解析前就设好**。
   * app.js 里大量 `TT('...')` 在解析期就求值了（比如折叠头的
   * 「{n} 项设置」副标题），bootApp 的顺序保证了这一点。
   */
  const app = bootApp({ lang: 'en', width: 390, height: 844 });
  const win = app.win;
  /*
   * 必须 try/finally 关窗口：app.js boot 之后挂着一堆长定时器
   * （_loop 每 60ms、几个 1s/3s 的 UI 定时器）。不 close 的话
   * node --test 的进程会一直有活句柄，最后以
   * 「Promise resolution is still pending but the event loop has already
   * resolved」收场 —— 那一行看起来像测试失败，其实是测试**没退干净**，
   * 很容易误导人。
   */
  try {
    await settle(200);
    await checkAccordion(win);
  } finally {
    app.close();
  }
});

/**
 * U-1 的断言主体（抽成函数，让「正向用例」与「变异自证」共用同一份判据）。
 *
 * 这一点很重要：如果变异自证里另写一套更松的断言，它证明的就不是
 * 上面那条用例会不会红，而是「另写的那条松断言会不会红」——
 * 那种自证没有意义。
 */
async function checkAccordion(win) {
  const doc = win.document;

  /*
   * 前提 1：5 个低频组都在 index.html 里带了 data-grp-fold。
   * 这是 U-1 修法的**锚点**（fe-ui 已加），没有它产品只能退回中文匹配。
   */
  const foldGroups = [...doc.querySelectorAll('.set-group[data-grp-fold]')];
  assert.equal(foldGroups.length, 5,
    'index.html 里应有 5 个 .set-group[data-grp-fold]（实得 ' + foldGroups.length + '）—— '
    + '这是 U-1 修法的稳定锚点，不能用可见文案当判据');

  /*
   * 前提 2：**界面语言真的切到英文了**。
   *
   * 这一条是整个用例的地基，而它踩过一次坑（详细推理见 bootApp 里
   * 「语言必须同时写进存档」那段注释）：只调 setLang('en') 而不预置存档时，
   * app.js 的 boot 会用 Store 里的 zh 把语言校正回去，于是整条用例
   * 退化成「中文界面下测中文匹配」—— 变异体照样绿，是彻底的假绿。
   *
   * 所以这里断言的是**运行期语言**（I18n.lang），不是 .lbl 的文本：
   * 折叠头建好之后 .lbl 已经被 replaceWith(head) 换掉了，
   * 再去查 .lbl.textContent 只会读到 null，那条断言本身也在空过。
   */
  assert.equal(win.I18n.lang, 'en',
    '（前提）界面语言没切到英文（实得 ' + win.I18n.lang + '）—— '
    + '那本用例测的是中文界面，U-1 的 bug 根本不会显形，整条用例形同虚设');

  /*
   * 判据：折叠头必须出现 5 个。
   * 折叠头是 bindGroupAccordion 动态创建的 —— 它存在 = 判据认出了这 5 组。
   */
  const heads = [...doc.querySelectorAll('.grp-head')];
  assert.equal(heads.length, 5,
    '英文界面下只折起了 ' + heads.length + ' 个分组（应为 5）—— 这就是 U-1：'
    + '判据用 lbl.textContent 匹配中文数组，而 i18n 早已把文案换成英文，'
    + '于是一个都匹配不上。修法：优先读 data-grp-fold（grpFoldKeyOf）');

  /*
   * 每组的 key 必须与 data-grp-fold 一一对应（顺序也一致）。
   * 只数个数不够：5 个都折了但折错组（比如把「界面」也折了）同样是 bug。
   */
  const gotKeys = heads.map((h) => {
    const grp = h.closest('.set-group');
    return grp ? grp.dataset.grpFold : null;
  });
  const wantKeys = foldGroups.map((g) => g.dataset.grpFold);
  assert.deepEqual(gotKeys, wantKeys,
    '折起来的组与 data-grp-fold 对不上（应 ' + wantKeys.join(',') + '，实得 ' + gotKeys.join(',') + '）');

  /*
   * 高频组（界面 / 播放）**不许**被折 —— 它们是最常改的两组，
   * 折起来等于给最常做的事加一次点击（1.5.2 自己的论证）。
   */
  const allGroups = [...doc.querySelectorAll('.set-group')];
  const highFreqFolded = allGroups.filter((g) => !g.dataset.grpFold && g.classList.contains('grp-fold'));
  assert.deepEqual(highFreqFolded.map((g) => g.dataset.grpName || '?'), [],
    '没有 data-grp-fold 的高频组被折起来了 —— 它们应该始终展开');

  /* 点一下真的能展开（不是只建了个头） */
  const first = heads[0];
  const body = first.closest('.set-group').querySelector(':scope > .grp-body');
  assert.ok(body, '折叠头要配一个 .grp-body（高度过渡的容器）');
  assert.equal(body.classList.contains('open'), false, '默认应该是收起的');
  first.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert.equal(body.classList.contains('open'), true, '点折叠头必须真的展开');
  assert.equal(first.getAttribute('aria-expanded'), 'true', 'aria-expanded 必须跟着更新');
}

test('1.5.3 U-1 变异自证：把判据退回「中文 textContent 匹配」，上面那条必须红', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 自证：把 grpFoldKeyOf 的第一个分支（读 data-grp-fold）删掉，
   * 只留老的中文匹配，然后在同一个 harness 里重跑一遍，要求 .grp-head 数为 0。
   *
   * 为什么不直接改仓库文件：我的写作用域只有 tests/，产品代码只读。
   * 这里用的是 jest 式的「内存里替换源码再装载」—— 把变异后的
   * app.js 字符串交给 jsdom，仓库文件一个字节都没动。
   */
  const appSrc = read('app', 'js', 'app.js');

  /*
   * ===== 变异体必须是「1.5.2 的真实旧写法」，不是「删掉某一行」 =====
   *
   * 第一版自证只删掉了 `if (attr && GRP_FOLD[attr]) return attr;` 这一行，
   * 结果仍然折起了 5 个 —— 因为新实现里还有第二条回退：
   *   `lbl.__i18nSrc`（i18n 记下的中文原文）。
   * 那条回退本来就**能**认出中文，于是「删一行」根本退不回旧行为。
   *
   * 这正是一个反面教材：变异方向选错，自证就会给出假结论 ——
   * 要么误判「我的测试是假绿」（其实测试是对的、变异没退回旧行为），
   * 要么反过来放过真漏洞。所以这里把整个 grpFoldKeyOf 换成 1.5.2 原文：
   * 只读 `lbl.textContent`，读英文译文 → 一个都匹配不上。
   */
  /*
   * 注意 sliceFn 返回的是从**函数名**开始的片段（不含 `function` 关键字），
   * 所以左边界要往前扩到 `function` —— 否则替换后会得到
   * `function function grpFoldKeyOf(...)`，装载时直接 SyntaxError。
   * （第一版就是这么挂的，报错是 `Unexpected token 'function'`，
   *  看着像产品坏了，其实是变异脚本自己拼错了。）
   */
  const fnSrc = sliceFn(appSrc, 'grpFoldKeyOf');
  assert.ok(fnSrc.length > 100, '切不出 grpFoldKeyOf —— 锚点漂了，本条自证失去依据');
  const fnStart = appSrc.lastIndexOf('function ', appSrc.indexOf(fnSrc));
  assert.ok(fnStart >= 0, '找不到 grpFoldKeyOf 前面的 function 关键字');
  const fnFull = appSrc.slice(fnStart, appSrc.indexOf(fnSrc) + fnSrc.length);

  const legacyImpl = `function grpFoldKeyOf(grp, lbl) {
    const name = ((lbl && lbl.textContent) || '').trim();
    if (GROUP_FOLD.indexOf(name) < 0) return '';
    for (const k of Object.keys(GRP_FOLD)) {
      if (GRP_FOLD[k].label === name) return k;
    }
    return '';
  }`;
  const mutated = appSrc.replace(fnFull, legacyImpl);
  assert.notEqual(mutated, appSrc, '（前提）变异必须真的改了源码');

  const app = bootApp({ lang: 'en', width: 390, height: 844, appSource: mutated });
  try {
    await settle(200);
    const heads = app.win.document.querySelectorAll('.grp-head').length;
    assert.equal(heads, 0,
      '把 grpFoldKeyOf 退回 1.5.2 的「只读 lbl.textContent 匹配中文」之后，'
      + '仍然折起了 ' + heads + ' 个分组 —— 说明上面那条用例**分不出新旧写法**（假绿）。'
      + '英文界面下 textContent 是 "Lyrics" 之类，中文数组一个都匹配不上，应当为 0。');
  } finally {
    app.close();
  }
});

/* ============================================================
 * ⑥ 回归：U-6 「窄屏手机才折叠」的判据必须是单一来源
 *
 * 1.5.2 的判据手写在 bindGroupAccordion 里，syncSettingsUI 里又手写了一遍
 * 同款表达式。两处「看起来一样」是两份会各自漂移的事实源：改一处另一处
 * 就开始回答不同的问题，而且各自单看都「对」。
 *
 * 审查报告的字面修法写的是 `Math.max(innerWidth, innerHeight) >= 900`，
 * **那个写法在真机上是错的**：Ripple 真机基准视口 411×914，
 * max(411,914)=914 ≥ 900 → 判成宽屏 → 手机竖屏上折叠功能彻底消失。
 * fe-app 自测抓出来并改成只判 innerWidth。本用例按**正确判据**写。
 * ============================================================ */

test('1.5.3 U-6：真机视口下要折叠、平板宽屏不折叠（真 DOM 四档）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 四档视口，每档都用真 app.js 跑一遍 bindGroupAccordion，数 .grp-head：
   *
   *   411×914  真机竖屏基准    → 折（5 个）
   *   740×360  手机横屏        → 折（5 个；innerWidth 740 < 900）
   *   1280×800 10 寸平板       → 不折（0 个）
   *   0×0      取不到尺寸      → 折（安全方向：宁可折）
   *
   * 第三、四档是关键：
   *   · 1280 档如果折了，说明宽屏兜底没生效 → 桌面 PWA 上每次找设置多一次点击；
   *   · 0 档如果**没**折，说明判据写成了 `w < 900`（0 < 900 为真 → 折）
   *     —— 那是「取不到尺寸就不折」，与「宁可折」相反。
   *
   * 为什么必须真 DOM 而不是断言源码：这条 bug 的本质是「判据读的是
   * 哪个数字」。源码里同时存在 innerWidth 和 innerHeight（别处用），
   * 字符串断言分不出 U-6 的修法到底是 max 还是单边 —— 而这两者的
   * 真机行为**完全相反**（前者让竖屏手机一个都不折）。
   */
  const cases = [
    { label: '411×914 真机竖屏基准', w: 411, h: 914, want: 5 },
    { label: '740×360 手机横屏', w: 740, h: 360, want: 5 },
    { label: '1280×800 10 寸平板', w: 1280, h: 800, want: 0 },
    { label: '取不到视口尺寸（0×0）', w: 0, h: 0, want: 5 },
  ];
  const wrong = [];
  for (const c of cases) {
    const app = bootApp({ lang: 'zh', width: c.w, height: c.h });
    try {
      await settle(150);
      const got = app.win.document.querySelectorAll('.grp-head').length;
      if (got !== c.want) wrong.push(c.label + '：期望折 ' + c.want + ' 组，实得 ' + got);
    } finally {
      app.close();
    }
  }
  assert.deepEqual(wrong, [],
    '分组折叠的宽屏判据与实际视口不符：\n  ' + wrong.join('\n  ')
    + '\n注意：判据必须是只读 innerWidth（不是 max(innerWidth, innerHeight)）—— '
    + 'Ripple 真机视口 411×914 的长边是 914，用 max 会把手机竖屏判成宽屏，'
    + '5 个分组一个都折不起来（折叠功能彻底消失，比不加兜底更糟）');
});

/* ============================================================
 * ⑦ 回归：U-8 nowrap 必须限定在日志行（CSS 行为断言）
 *
 * 1.5.2 第六轮为了救日志那一行，把 `.set-row .tx span,.grp-head .tx span`
 * **整族**加了 overflow:hidden + text-overflow:ellipsis + white-space:nowrap。
 * 隐藏假设「副标题都是短句」—— 中文确实短，英文平均长 2~3 倍，
 * 411px 屏上 `.tx` 可用宽约 240px、字号 10px，一行放不下 → 末尾被吃掉。
 * 而普通副标题**没有任何其他查看入口**，被截掉的信息永久丢失。
 * ============================================================ */

test('1.5.3 U-8：普通副标题必须能换行，nowrap 只留给日志路径（jsdom 算样式）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 用 jsdom 装上**真实的四份 CSS**，造出三行结构，再读 computedStyle。
   *
   * 为什么不用「断言 CSS 源码里某条规则怎么写」：
   *   ① 源码里同时有 nowrap（日志行那条）和其他声明，字符串断言很容易
   *      命中错的那条（1.5.2 的 U-8 就是这么混过来的）；
   *   ② 真正会坑用户的是**层叠结果** —— 优先级、!important、后出现的
   *      同类选择器都能让「源码里明明写对了」的规则失效。
   * computedStyle 读的是层叠之后的结果，这是唯一能反映用户看到什么的判据。
   *
   * jsdom 不跑布局，但 white-space / text-overflow / overflow 都是
   * CSSOM 能直接解析的声明值（不依赖测量），所以这里读得到真值。
   */
  const dom = new JSDOM(`<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div class="set-row">
      <div class="tx"><b>标签</b><span id="plainSub">Ordinary subtitle</span></div>
    </div>
    <div class="set-row">
      <div class="tx"><b>软件日志</b><span class="path" id="logPath">/storage/emulated/0/Android/data/com.ripple.app/files/Ripple-log.txt</span></div>
    </div>
    <div id="logHint">/storage/emulated/0/Android/data/com.ripple.app/files/Ripple-log.txt</div>
  </body></html>`, { pretendToBeVisual: true });

  const w = dom.window;
  try {
    /* 按 index.html 的顺序注入真 CSS（顺序会影响层叠，不能颠倒） */
    const cssFiles = ['base.css', 'components.css', 'layouts.css', 'responsive.css'];
    for (const f of cssFiles) {
      const style = w.document.createElement('style');
      style.textContent = read('app', 'css', f);
      w.document.head.appendChild(style);
    }

    const cs = (sel) => w.getComputedStyle(w.document.querySelector(sel));

    /*
     * ① 普通副标题：**不许** nowrap。这是 U-8 的核心 ——
     *    nowrap + ellipsis 在这里是纯损失（没有查看入口）。
     */
    const plain = cs('#plainSub');
    assert.notEqual(plain.whiteSpace, 'nowrap',
      '普通副标题的 white-space 还是 nowrap（实得 "' + plain.whiteSpace + '"）—— '
      + '英文译文比中文长 2~3 倍，单行会把它截断，而普通副标题没有别的查看入口，'
      + '被吃掉的信息永久丢失（U-8）');
    assert.notEqual(plain.textOverflow, 'ellipsis',
      '普通副标题还在用 ellipsis（实得 "' + plain.textOverflow + '"）—— 同上');
    /*
     * 注意：jsdom **不跑布局**，CSS 里没显式声明 white-space 时
     * getComputedStyle 返回空串（不是 'normal'）。所以这里判「不是 nowrap」
     * 就够了 —— 空串意味着沿用初始值 normal，那正是我们要的自然换行。
     * 写成 assert.equal(..., 'normal') 会误报（本条第一版就踩了）。
     */
    assert.ok(plain.whiteSpace === '' || plain.whiteSpace === 'normal',
      '普通副标题的 white-space 既不是 nowrap 也不是 normal/未声明（实得 "'
      + plain.whiteSpace + '"）');

    /*
     * ② 日志路径：**必须** nowrap + ellipsis。
     *    这里不是「顺便也测一下」—— 如果把 U-8 修过头（把三点全删掉），
     *    日志行的路径会顶到右边 .val 上，重新变成 1.5.2 第六轮那个 bug。
     *    两个诉求方向相反，必须两端都钉。
     */
    const path = cs('#logPath');
    assert.equal(path.whiteSpace, 'nowrap',
      '日志路径必须 nowrap（实得 "' + path.whiteSpace + '"）—— rtl 开头省略的效果'
      + '依赖单行，允许折行则 text-overflow 直接失效，路径会顶到右边');
    assert.equal(path.textOverflow, 'ellipsis',
      '日志路径必须 ellipsis（实得 "' + path.textOverflow + '"）—— 让「还有更多」看得出来');
    assert.equal(path.overflow, 'hidden', '日志路径必须 overflow:hidden');

    /* ③ 设置行里那行「软件日志」的副标题也属于路径，同样要省略 */
    const hint = cs('#logHint');
    assert.equal(hint.whiteSpace, 'nowrap',
      '#logHint（设置行里的日志路径）必须 nowrap，理由同上');
  } finally {
    dom.window.close();
  }
});

test('1.5.3 U-8 变异自证：把 nowrap 加回整族规则，上面那条必须红', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 变异：把 1.5.2 第六轮那段「整族 nowrap」原样加回 base.css 末尾
   * （后出现 + 同优先级 → 覆盖掉前面的自然换行规则）。
   *
   * 注意变异体要**追加到文件末尾**而不是插在前面：CSS 层叠里同优先级
   * 后出现的赢，插在前面根本覆盖不掉，变异就无效（这也是一个常见的
   * 「变异做了但没真改行为」的坑）。
   */
  const legacyCss = '\n/* MUTATED U-8: 1.5.2 第六轮的整族 nowrap */\n'
    + '.set-row .tx span,.grp-head .tx span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n';

  const dom = new JSDOM(`<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div class="set-row"><div class="tx"><b>标签</b><span id="plainSub">x</span></div></div>
  </body></html>`, { pretendToBeVisual: true });
  const w = dom.window;
  try {
    for (const f of ['base.css', 'components.css', 'layouts.css', 'responsive.css']) {
      const style = w.document.createElement('style');
      style.textContent = read('app', 'css', f);
      w.document.head.appendChild(style);
    }
    /* 变异体最后注入，确保它在层叠里赢 */
    const mutStyle = w.document.createElement('style');
    mutStyle.textContent = legacyCss;
    w.document.head.appendChild(mutStyle);

    const got = w.getComputedStyle(w.document.querySelector('#plainSub')).whiteSpace;
    assert.equal(got, 'nowrap',
      '把整族 nowrap 加回去之后，普通副标题的 white-space 仍然是 "' + got + '" —— '
      + '说明上面那条用例**分不出新旧写法**（假绿）。必须重写它。');
  } finally {
    dom.window.close();
  }
});

/* ============================================================
 * ⑧ 新功能②：识曲确认卡
 *
 * 1.5.3 之前，识别成功直接执行三行：
 *     App.context = r.songs; playTrack(first, r.songs); go('home');
 * 识曲有误差（外放串音、选错版本），而这三行让用户**没有否决权** ——
 * 正在听的歌被直接换掉。
 *
 * 本组用例要证明的是**契约**而不是 DOM 长得像：
 *   · 点确认 → 播的必须是识别结果那首（不是识别前在播的那首）；
 *   · 点取消 / 点遮罩 / Esc → 当前播放**一个字节都不能变**。
 * ============================================================ */

test('1.5.3 识曲确认卡：点「播放这首」后播的是识别结果那首', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ===== 怎么在不联网的前提下走到「识别成功」 =====
   *
   * runIdentify 的链路是：
   *   ensureEngine → Recognize.available() → Recognize.listen() →
   *   Netease.audioMatch() → openIdentifyCard()
   *
   * 三处都要打桩，但**打的是环境边界**（引擎、上游接口），
   * 产品里真正决定行为的那一段（openIdentifyCard + onOk）完全跑真代码：
   *   · window.Recognize = 假引擎（listen 返回假指纹，cancel 空实现）
   *   · Netease.audioMatch = 假上游（返回两首候选）
   *   · Player.playTrack / App.play 等真实现不动，看它们最终改了谁
   *
   * 为什么不用「直接调 openIdentifyCard」：那会绕开 runIdentify 里
   * 「识别成功后该怎么处理」这段决策 —— 而 1.5.3 改的**正是**那段
   * （从「直接播」改成「弹卡」）。绕开它等于测了个摆设。
   */
  const app = bootApp({ lang: 'zh', width: 390, height: 844, patch: (win) => {
    /*
     * ===== 先满足「按钮该不该显示」的四条子判据 =====
     *
     * app.js 的 bindIdentify 在**解析期**就算一次 precheck，不通过就直接
     * return，两颗按钮永久 hidden —— 之后再也点不到（连点击事件都没绑）。
     * 判据是四条：
     *   ① Netease.mode 是 native / proxy（bootApp 默认给 proxy，满足）
     *   ② 不是桌面桥（满足）
     *   ③ navigator.mediaDevices.getUserMedia 是函数  ← jsdom 没有，要补
     *   ④ window.AudioContext 是函数                  ← jsdom 没有，要补
     *
     * 少了 ③④ 会表现为「按钮 hidden」，而提示语是「按钮必须可见」——
     * 看着像产品 bug，其实是测试环境没铺好。这个坑必须先铺平。
     */
    win.navigator.mediaDevices = win.navigator.mediaDevices || {};
    if (typeof win.navigator.mediaDevices.getUserMedia !== 'function') {
      win.navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('测试不收音'));
    }
    win.AudioContext = win.AudioContext || function FakeAC() {
      this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
      this.createScriptProcessor = () => ({ onaudioprocess: null, connect() {}, disconnect() {} });
      this.destination = {};
      this.close = () => Promise.resolve();
      this.resume = () => Promise.resolve();
    };
    /* 假引擎：listen 立刻回指纹 */
    win.Recognize = {
      available: () => true,
      engineReady: () => true,
      desktopCaptureReady: () => false,
      listen: () => Promise.resolve({ rawdata: 'AAAA', duration: 6 }),
      cancel: () => false,
    };
    /* 假上游：返回两首候选 */
    const oldPlay = win.RippleApp && win.RippleApp.play;
    void oldPlay;
    win.__identifySongs = [
      { id: 'ne_901', source: 'online', neId: 901, title: '识别出的歌', artist: '歌手A' },
      { id: 'ne_902', source: 'online', neId: 902, title: '现场版', artist: '歌手A' },
    ];
  } });
  const win = app.win;
  try {
    await settle(200);

    /*
     * audioMatch 必须在 app.js 装载后覆盖（Netease 是产品对象，
     * 方法挂在它上面）。这一步刻意放在 here 而不是 patch 里 ——
     * patch 跑在 app.js 之前，那时 RippleApp/Netease 还没成形。
     */
    win.Netease.audioMatch = () => Promise.resolve({
      matched: true, songs: win.__identifySongs,
    });
    /*
     * 还必须打桩 songUrl：在线曲目点「播放这首」之后，playTrack →
     * playOnline → Netease.songUrl 去解析音源地址。jsdom 里没有真实网络，
     * 不打桩的话整条链路会以「这首歌放不了」结束 —— 那不是本用例要测的东西。
     *
     * 桩返回一个假地址就够：本用例断言的是**切到哪一首**
     * （Player.track / App.context），不是音频真的解码出声。
     * 后面 <audio> 的 play() 在 jsdom 里会 reject，但 Player.track 已经被
     * load() 写进去了 —— 那正是「当前播的是哪一首」的事实源。
     */
    win.Netease.songUrl = () => Promise.resolve({
      url: 'blob:http://127.0.0.1:9/fake', br: 320000, type: 'mp3', level: 3, trial: false,
    });

    /*
     * 先在播一首「旧歌」—— 取消路径要证明它没变。
     * 直接写 Player 的内部状态而不是走 playTrack（那要解析音源地址、会碰网络）。
     */
    const oldTrack = { id: 'ne_111', source: 'online', neId: 111, title: '原来的歌', artist: '歌手B' };
    win.Player.track = oldTrack;
    win.Player.queue = [oldTrack];
    win.Player.index = 0;
    win.RippleApp.context = [oldTrack];

    /* 点识曲按钮 */
    const btn = win.document.querySelector('#btnIdentify') || win.document.querySelector('#railIdentify');
    assert.ok(btn, '找不到识曲按钮');
    assert.equal(btn.hidden, false, '（前提）按钮必须是可见的，否则点不动');

    btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));

    /* 等确认卡出现（识别整条链路是异步的） */
    await waitFor(() => win.document.querySelector('#identifyCard'),
      '识曲确认卡出现', 4000);

    const card = win.document.querySelector('#identifyCard');

    /* ---- DOM 契约：封面 / 歌名 / 「是否是这首？」/ 两颗按钮 ---- */
    assert.ok(card.querySelector('.idc-tx b') || card.querySelector('#identifyTitle'),
      '卡片里要有歌名（.idc-tx b / #identifyTitle）');
    assert.equal(card.querySelector('#identifyTitle').textContent, '识别出的歌',
      '卡片里的歌名必须是识别结果那首');
    assert.ok(card.querySelector('.idc-tx span'),
      '卡片里要有艺人（.idc-tx span）');
    assert.match(card.textContent, /是否是这首/,
      '卡片要有「是否是这首？」这句文案 —— 这是整个功能的语义核心');
    assert.ok(card.querySelector('[data-ok]'), '卡片要有主按钮（播放这首）');
    assert.ok(card.querySelector('[data-cancel]'), '卡片要有次按钮（取消）');
    assert.equal(card.getAttribute('role'), 'dialog', '无障碍：role=dialog');
    assert.equal(card.getAttribute('aria-modal'), 'true', '无障碍：aria-modal=true');

    /*
     * 封面：占位 svg 必须在（没封面/封面失败时露出来）。
     * ⚠️ 不断言 svg 与 img 的**先后顺序** —— fe-ui 把它们改成了
     * z-index 分层，DOM 顺序不再承载语义（他们在真机上抓到过
     * 「播放图标压在封面上」的 bug，正是靠调 z-index 修的）。
     */
    assert.ok(card.querySelector('.idc-art svg'), '封面区要有占位图标（无封面时用）');

    /*
     * ===== 关键断言 1：卡片弹出来时**还没播** =====
     * 「弹卡」这个动作本身不能改变当前播放 —— 否则等于确认与否都一样。
     */
    assert.equal(win.Player.track, oldTrack,
      '确认卡弹出的那一刻，当前播放**不能**已经变了 —— 那等于用户没有否决权');

    /* ---- 点主按钮 → 播的必须是识别结果那首 ---- */
    card.querySelector('[data-ok]').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));

    await waitFor(() => win.Player.track && win.Player.track.neId === 901,
      '确认后当前曲目切到识别结果第一首', 4000);

    assert.equal(win.Player.track.neId, 901,
      '点「播放这首」之后播的必须是识别结果那首（neId 901），实得 ' + win.Player.track.neId);
    assert.notEqual(win.Player.track, oldTrack,
      '确认之后当前曲目还停在旧歌上 —— 说明主按钮的回调没有真的执行');

    /* 整批候选要进上下文（用户按「下一首」能在候选间切） */
    assert.ok(Array.isArray(win.RippleApp.context) && win.RippleApp.context.length === 2,
      '识别结果的整批候选（2 首）都要进播放上下文，实得 '
      + (Array.isArray(win.RippleApp.context) ? win.RippleApp.context.length : '非数组') + ' 首');
    assert.equal(win.RippleApp.context[0].neId, 901, '上下文的第 0 首必须是识别结果第一首');
  } finally {
    app.close();
  }
});

test('1.5.3 识曲确认卡：点取消 / 点遮罩都不改变当前播放', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 这是新功能②的**另一半契约**，而且是更重要的一半：
   * 「取消则不改变当前播放」—— 1.5.2 的正确性问题是「用户没有否决权」，
   * 修法的价值全在这条上。只测「确认能播」而不测「取消不变」，
   * 等于只测了一半，而那一半本来就没坏。
   *
   * 两条否定路径分别测：次按钮与遮罩。它们走的是同一个
   * closeIdentifyCard()，但入口不同（一个是按钮 click，一个是 mask click），
   * 而「委托挂错节点导致按钮点不到」这个坑本项目已经踩过一次
   * （bindCmtFloor 的取消按钮委托挂在兄弟节点上，死代码，点上去毫无反应）。
   * 所以两条都真点一次。
   */
  const app = bootApp({ lang: 'zh', width: 390, height: 844, patch: (win) => {
    /* 同第一条用例：铺平 precheck 的 ③④（详见那里的注释） */
    win.navigator.mediaDevices = win.navigator.mediaDevices || {};
    win.navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('测试不收音'));
    win.AudioContext = function FakeAC() {
      this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
      this.createScriptProcessor = () => ({ onaudioprocess: null, connect() {}, disconnect() {} });
      this.destination = {};
      this.close = () => Promise.resolve();
      this.resume = () => Promise.resolve();
    };
    win.Recognize = {
      available: () => true,
      engineReady: () => true,
      desktopCaptureReady: () => false,
      listen: () => Promise.resolve({ rawdata: 'AAAA', duration: 6 }),
      cancel: () => false,
    };
    win.__identifySongs = [
      { id: 'ne_901', source: 'online', neId: 901, title: '识别出的歌', artist: '歌手A' },
    ];
  } });
  const win = app.win;
  try {
    await settle(200);
    win.Netease.audioMatch = () => Promise.resolve({
      matched: true, songs: win.__identifySongs,
    });

    /*
     * songUrl 桩：**否定路径也必须打**，理由和「确认」那条一样 ——
     * 一旦产品写错（比如取消分支也调了 onOk），playTrack → playOnline →
     * songUrl 整条链就会跑起来。不打桩的话它会以「这首歌放不了」结束，
     * 而 Player.track 可能还停在旧歌上 —— 那就把**真 bug 掩盖掉了**。
     * 实测取证：不打桩时把取消分支改成「也调 onOk」，测试照样绿；
     * 打了桩才看到 track 真的变成 901。
     */
    win.Netease.songUrl = () => Promise.resolve({
      url: 'blob:http://127.0.0.1:9/fake', br: 320000, type: 'mp3', level: 3, trial: false,
    });

    const oldTrack = { id: 'ne_111', source: 'online', neId: 111, title: '原来的歌', artist: '歌手B' };
    win.Player.track = oldTrack;
    win.Player.queue = [oldTrack];
    win.Player.index = 0;
    win.RippleApp.context = [oldTrack];

    const btn = win.document.querySelector('#btnIdentify') || win.document.querySelector('#railIdentify');

    /* ===== 路径 A：点次按钮（取消） ===== */
    btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await waitFor(() => win.document.querySelector('#identifyCard'), '第一次确认卡出现', 4000);
    win.document.querySelector('#identifyCard [data-cancel]')
      .dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    /*
     * 等待要给够：playTrack → playOnline 是 **async**，即使 songUrl 桩同步
     * resolve，也还要过好几个 await（qualityLevel、twin 同步、playAt）。
     * 120ms 那版实测不够，会漏掉「取消也播放」的变异 —— 而漏掉的正是
     * 这条用例最该抓的那个 bug。
     */
    await settle(400);

    assert.equal(win.Player.track, oldTrack,
      '点「取消」之后当前播放变了 —— 这正是新功能②要修的「用户没有否决权」');
    assert.equal(win.Player.track.neId, 111,
      '点「取消」之后当前曲目的 neId 变成了 ' + win.Player.track.neId + '（应为 111 原歌）');
    assert.equal(win.RippleApp.context.length, 1,
      '点「取消」之后播放上下文被换成了识别结果 —— 否定路径不许碰 App.context');

    /* ===== 路径 B：点遮罩（也算取消） ===== */
    btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await waitFor(() => win.document.querySelector('#identifyMask'), '第二次确认卡出现', 4000);
    const mask = win.document.querySelector('#identifyMask');
    mask.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await settle(400);

    assert.equal(win.Player.track.neId, 111,
      '点遮罩之后当前播放变了 —— 遮罩必须与「取消」同语义（不改变当前播放）');
    assert.equal(win.RippleApp.context.length, 1,
      '点遮罩之后播放上下文被换了 —— 同上');
  } finally {
    app.close();
  }
});

test('1.5.3 识曲确认卡：英文界面下静态文案要翻、歌名艺人不能翻', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 这是 i18n 的**边界**用例，也是 1.4.0 B-2 那类 bug 的复发点：
   *
   *   歌名/艺人是远程数据 → **绝不能**被翻译
   *   「是否是这首？」/「取消」/「播放这首」是界面文案 → **必须**被翻译
   *
   * fe-ui 实测取证：data-i18n-skip 包整张卡 → 静态文案也漏翻；
   * 只包 .idc-tx → 两边都对。所以本用例断言这两个方向**同时**成立。
   *
   * 歌名故意用「全部」「深」这类词典短词 —— 那正是会被误翻的词。
   */
  const app = bootApp({ lang: 'en', width: 390, height: 844, patch: (win) => {
    win.navigator.mediaDevices = win.navigator.mediaDevices || {};
    win.navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('测试不收音'));
    win.AudioContext = function FakeAC() {
      this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
      this.createScriptProcessor = () => ({ onaudioprocess: null, connect() {}, disconnect() {} });
      this.destination = {};
      this.close = () => Promise.resolve();
      this.resume = () => Promise.resolve();
    };
    win.Recognize = {
      available: () => true,
      engineReady: () => true,
      desktopCaptureReady: () => false,
      listen: () => Promise.resolve({ rawdata: 'AAAA', duration: 6 }),
      cancel: () => false,
    };
    win.__identifySongs = [
      { id: 'ne_901', source: 'online', neId: 901, title: '全部', artist: '深' },
    ];
  } });
  const win = app.win;
  try {
    await settle(200);
    assert.equal(win.I18n.lang, 'en', '（前提）界面语言必须是英文');
    win.Netease.audioMatch = () => Promise.resolve({
      matched: true, songs: win.__identifySongs,
    });

    win.Player.track = { id: 'ne_111', source: 'online', neId: 111, title: 'old', artist: 'x' };

    const btn = win.document.querySelector('#btnIdentify') || win.document.querySelector('#railIdentify');
    btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await waitFor(() => win.document.querySelector('#identifyCard'), '确认卡出现', 4000);
    await settle(120);     /* 让 i18n 观察器把那几个静态文案翻完 */

    const card = win.document.querySelector('#identifyCard');

    /* ① 远程数据不能翻 */
    assert.equal(card.querySelector('#identifyTitle').textContent, '全部',
      '歌名「全部」被翻译了 —— 它是远程数据，必须挂在 data-i18n-skip 里');
    assert.equal(card.querySelector('.idc-tx span').textContent, '深',
      '艺人「深」被翻译了 —— 同上');

    /* ② 静态界面文案必须翻 */
    const ask = card.querySelector('.idc-ask').textContent;
    assert.notEqual(ask, '是否是这首？',
      '「是否是这首？」没被翻成英文 —— 说明 data-i18n-skip 挂到了整张卡上，'
      + '把静态文案一起跳过了（fe-ui 实测过的坑）');
    const cancel = card.querySelector('[data-cancel]').textContent;
    assert.notEqual(cancel, '取消', '「取消」没被翻成英文 —— 同上');
    const ok = card.querySelector('[data-ok]').textContent;
    assert.notEqual(ok, '播放这首', '「播放这首」没被翻成英文 —— 同上');
  } finally {
    app.close();
  }
});

/* ============================================================
 * ⑨ 新功能③：心动模式同会话复用队列
 *
 * 用户报：「心动模式和列表模式来回切，每次都要重新等一遍生成队列」。
 * 队列是按**当前这首歌**的 neId 生成的，所以在同一首歌上反复切档时，
 * 后面几次完全可以复用 —— 但 1.5.3 之前每次都重新请求上游。
 *
 * 契约里最容易做错的一条是**判据**：
 *   · 只判「队列非空」→ 换歌后仍复用旧队列，用户听到的全是上一首的推荐；
 *   · 只判「曲目 id 相同」→ 歌单上下文变了（App._plCurrent 换了）也复用，
 *     但上游那条请求的参数不一样，结果不该一样。
 * 所以判据必须是「曲目 + 歌单上下文 + 队列还没播完」三者的合取。
 * ============================================================ */

/**
 * 造一个能跑 applyHeartMode 的环境，并统计它向上游要了几次队列。
 *
 * 只打桩两处上游（heartMode / roamSongs）与登录态，
 * applyHeartMode 与 heartCacheHit 都是真代码。
 */
function makeHeartHarness() {
  const app = bootApp({ width: 390, height: 844 });
  const win = app.win;
  const calls = { heartMode: 0, roam: 0 };
  const toasts = [];

  /*
   * loggedIn 是**getter**（`get loggedIn() { return !!(this._profile && this._profile.userId) }`），
   * 直接赋值会抛 TypeError。要绕过它就设底层字段 _profile.userId ——
   * 这样 getter 自己算出 true，而不是把 getter 换成一个常量（后者等于
   * 替产品改了判据，将来 getter 逻辑变了测试也不会知道）。
   */
  win.Netease._profile = { userId: 12345, nickname: '测试账号' };
  win.Netease.heartMode = () => {
    calls.heartMode++;
    return Promise.resolve([
      { id: 'ne_901', source: 'online', neId: 901, title: '识别出的歌' },
      { id: 'ne_503', source: 'online', neId: 503, title: '推荐一' },
      { id: 'ne_504', source: 'online', neId: 504, title: '推荐二' },
    ]);
  };
  win.Netease.roamSongs = () => { calls.roam++; return Promise.resolve([]); };

  /*
   * 把 Player 的时间/事件链降级：applyHeartMode 会调 queueSet，
   * 那里面有 setInterval 与真实 <audio>（jsdom 不支持）。
   * 这是**环境降级**，不是替产品写逻辑 —— queueSet 之后我们只关心
   * 「上下文/队列对象变没变」，那在 Player.queue 上就能读到。
   */
  win.Player.queueSet = function (q, i) { this.queue = q.slice(); this.index = i || 0; };

  /*
   * 捕获 toast 文案：这是「有没有走缓存」最直接的用户可见证据
   * （命中时会说「复用上次生成的队列」，重新请求时说「正在生成心动队列…」）。
   */
  const origToast = win.RippleApp.toast;
  win.RippleApp.toast = function (title, desc, icon, descIsData) {
    toasts.push({ title, desc, icon, descIsData });
    return origToast.call(win.RippleApp, title, desc, icon, descIsData);
  };

  return { app, win, calls, toasts, close: () => app.close() };
}

/** 点一次播放模式按钮（切到下一档） */
function makeApplyHeart(win) {
  /*
   * applyHeartMode 不导出。但它挂在**切档路径**上（#npMode 点击处理），
   * 所以这里真点按钮，让产品自己决定调谁 —— 这样测的是
   * 「用户点了这个按钮之后，上游被请求了几次」，正是用户关心的那个数字。
   *
   * ⚠️ 有一个必须处理的产品细节：点击处理里有一段**420ms 防抖**
   *    （_modeSettleTimer + _modeGen 代数戳），切到心动/漫游之后
   *    要等 420ms 才真的调 applyHeartMode。而且每次点击都会 ++_modeGen，
   *    把上一代的定时器作废。
   *
   *    所以「连点 8 次、每次只等 60ms」等于一次都没等到 —— 实测
   *    calls.heartMode 恒为 0，用例以「前提不成立」报红（第一版就是这么挂的）。
   *    每一档都必须等过防抖窗口再点下一档。
   */
  const btn = win.document.querySelector('#npMode');
  assert.ok(btn, '找不到播放模式按钮 #npMode');
  return () => btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
}

/**
 * 把播放模式一路点到心动（或点满一整圈）。
 *
 * @param {function} clickMode 点按钮的函数
 * @param {number}  n          点几次
 * @returns {Promise<void>}
 */
async function stepModes(clickMode, n) {
  for (let i = 0; i < n; i++) {
    clickMode();
    /*
     * 620 > 420（防抖）+ 200 余量：等 applyHeartMode 真的跑起来，
     * 也等它那条 `await Netease.heartMode()` 的 Promise 落地
     * （stub 是同步 resolve 的微任务，200ms 已足够宽）。
     */
    await settle(620);
  }
}

test('1.5.3 心动缓存：播同一首歌时反复进出心动，只请求一次上游', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ============================ 用户契约 ============================
   *
   * 用户原话：「心动模式和列表模式来回切，每次都要重新等一遍生成队列」。
   * 失效条件**只有换歌** —— 用户在模式之间来回拨，队列还是那批，不该重建。
   *
   * 所以这条用例走的是**用户真实手势**：纯点 #npMode 按钮，从 rand 一路点到
   * heart，再切出去、再切回来，断言上游请求次数**不增加**。
   * 不拨 playMode、不手动构造状态 —— 因为「测试能不能走通用户的真实路径」
   * 比「断言写得多漂亮」更重要。
   *
   * ============================================================
   * ⚠️ 这条用例曾经**帮助掩盖了一个真 bug**，必须记下来
   * ============================================================
   *
   * 第一版它断言的是「heart → roam → list → … → heart 之后必须**多 1 次**请求」，
   * 注释里还写了一长段「heart→list→heart 一定不复用，那是产品有意设计」。
   *
   * 那段推理**整个是反的**。真相是：产品当时在 `wasSpecial && !goingSpecial`
   * 时调 `clearHeartCache('leave special mode')`，而 MODES 是
   * list/one/seq/rand/heart/roam 的**环形**，从 heart 点两下必然经过 list ——
   * 也就是说**用户唯一可行的往返路径上缓存 100% 命不中，新功能③等于没做**。
   *
   * 而我第一版的测试不但没抓到它，还**主动迎合了这个错误设计**：
   *   · 它绕过了按钮、直接拨 `Store.state.settings.playMode`（为了避开清缓存）；
   *   · 它把「回到 heart 时 +1 次请求」写成了断言。
   * 于是「产品坏了 + 测试绿着」，和 1.5.2 的 T-1/T-2 是同一个病：
   * **测试与产品契约不符，而且错的方向一致，所以互相背书。**
   *
   * 现在产品已修（删掉那条 clearHeartCache，理由：「换歌」这条判据
   * 已经由 heartCacheHit 里的 `c.trackId !== t.neId` 覆盖，离开模式不是失效条件）。
   * 这条测试改回**真实手势 + 正确断言**。
   */
  const h = makeHeartHarness();
  try {
    await settle(250);
    const win = h.win;

    const t = { id: 'ne_901', source: 'online', neId: 901, title: '识别出的歌' };
    win.Player.track = t;
    win.Player.queue = [t];
    win.Player.index = 0;

    const clickMode = makeApplyHeart(win);
    const modeOf = () => win.Store.state.settings.playMode;

    /* ===== 第一次进心动：必然请求一次（缓存还是空的）===== */
    win.Store.state.settings.playMode = 'rand';
    await stepModes(clickMode, 1);
    assert.equal(modeOf(), 'heart', '（前提）从 rand 点一次应落到 heart，实得 ' + modeOf());
    assert.equal(h.calls.heartMode, 1,
      '第一次进心动必须请求一次上游（缓存还是空的），实得 ' + h.calls.heartMode + ' 次');

    /* ===== 真实手势走一圈，再回到心动 ===== */
    /*
     * 从 heart 一路点过去：roam → list → one → seq → rand → heart。
     * 整整 6 次点击，全部是用户能真的按出来的动作序列。
     */
    const mid = h.calls.heartMode;
    await stepModes(clickMode, 6);
    assert.equal(modeOf(), 'heart', '（前提）点 6 次应回到 heart，实得 ' + modeOf());

    assert.equal(h.calls.heartMode, mid,
      '再次进入心动时又请求了上游（' + mid + ' → ' + h.calls.heartMode + ' 次）—— '
      + '同一首歌、同一歌单上下文下应该复用上次生成的队列（新功能③）。'
      + '用户原话是「来回切每次都要重新等一遍」，失效条件**只有换歌**，'
      + '「离开过模式」不构成失效（那正是 1.5.3 修掉的那个 bug）。');

    /* 再走一圈，仍然是 0 次新增 —— 证明不是「第二次刚好」的偶然 */
    await stepModes(clickMode, 6);
    assert.equal(modeOf(), 'heart', '（前提）再点 6 次应回到 heart');
    assert.equal(h.calls.heartMode, mid,
      '第三轮进心动又请求了（' + mid + ' → ' + h.calls.heartMode + '）—— '
      + '缓存应该在整个会话内持续有效（直到换歌/手动改队列/退出登录）');
  } finally {
    h.close();
  }
});

test('1.5.3 心动缓存：换歌之后必须重新请求（不能复用上一首的推荐）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * 这是缓存判据的**反向**用例，也是它唯一真的会出错的方向。
   *
   * 心动队列是按当前歌的 neId 生成的（上游语义）。换歌之后复用旧队列
   * = 用户在听 B，队列里全是为 A 生成的推荐 —— 甚至完全跑题。
   * 「只判队列非空」的假实现就会这样，而且从界面上看不出来（队列有内容）。
   *
   * ============================================================
   * ⚠️ 本用例踩过两次坑，两条都值得记下来
   * ============================================================
   *
   * ① **不能用「点一整圈」切档**：一整圈必然经过 leave-special
   *    （heart→roam→list），产品在那一刻 clearHeartCache。缓存空了以后
   *    「trackId 判据删掉」自然不影响结果 —— 变异不变红，自证是假的。
   *
   * ② **也不能用 heart→roam→heart**：查 MODES 顺序
   *    （list / one / seq / rand / heart / roam）可以发现，
   *    从 roam 点「下一档」永远先落到 **list**，也就是说
   *    **通过模式按钮根本走不出「纯特殊档之间来回」的路径** ——
   *    每一次回到心动都必然经过 list，都会被清一次缓存。
   *
   *    由此可得一个产品层面的结论（已写进报告）：
   *    `_heartCache` 在**当前 UI 路径下永远命中不了** —— 它是死代码。
   *    这既不是测试写错，也不是产品写坏，而是「缓存判据很严谨、
   *    但调用路径上永远被更早的清缓存截胡」。
   *
   * 所以本用例改用**间接驱动**：每轮先把 playMode 拨回 rand，
   * 再点一次按钮落到 heart —— 这模拟的是「反复进入心动」这件事本身，
   * 而不经过任何 leave-special。它不是用户能做出的手势序列，
   * 但它能把 heartCacheHit 的 trackId 判据单独暴露出来 ——
   * 而那正是这条用例要守的东西。
   *
   * 变异方向：删掉 heartCacheHit 里的 `c.trackId !== t.neId` 比对，本条必红。
   */
  const h = makeHeartHarness();
  try {
    await settle(250);
    const win = h.win;

    const clickMode = makeApplyHeart(win);
    const modeOf = () => win.Store.state.settings.playMode;

    /*
     * 步骤：先置 rand，点一次 → heart。
     * wasSpecial = (rand 特殊?) 假；goingSpecial 真 → 不清缓存。
     * 之后每轮都先把 playMode 拨回 rand（**外部赋值，不经过点击处理**），
     * 于是下一轮同样不触发 clearHeartCache。
     */
    const enterHeart = async () => {
      win.Store.state.settings.playMode = 'rand';
      await stepModes(clickMode, 1);
      assert.equal(modeOf(), 'heart', '（前提）应落到 heart，实得 ' + modeOf());
    };

    const t1 = { id: 'ne_901', source: 'online', neId: 901, title: 'A' };
    win.Player.track = t1;
    win.Player.queue = [t1];
    win.Player.index = 0;

    await enterHeart();
    const afterFirst = h.calls.heartMode;
    assert.equal(afterFirst, 1, '（前提）第一次进心动请求 1 次，实得 ' + afterFirst);

    /* ===== 先证明缓存真的生效（同歌再进一次 → 不请求）===== */
    await enterHeart();
    assert.equal(h.calls.heartMode, afterFirst,
      '同一首歌再次进入心动时又请求了上游（' + afterFirst + ' → ' + h.calls.heartMode + '）—— '
      + '缓存根本没生效，那下面「换歌要重新请求」那条就变成「反正每次都请求」，测不出东西');

    /* ===== 换歌：必须重新请求 ===== */
    const t2 = { id: 'ne_505', source: 'online', neId: 505, title: 'B' };
    win.Player.track = t2;
    win.Player.queue = [t2];
    win.Player.index = 0;

    await enterHeart();
    assert.equal(h.calls.heartMode, afterFirst + 1,
      '换歌之后没有重新请求心动队列（' + afterFirst + ' → ' + h.calls.heartMode + '，应为 +1）—— '
      + '说明缓存判据只看「队列非空」，没比当前曲目。'
      + '用户会在听 B 的时候拿到一波为 A 生成的推荐，而且界面上看不出来');
  } finally {
    h.close();
  }
});

test('1.5.3 心动缓存：复用队列时必须把索引重新夹回合法范围（不能带越界索引进去）', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ===== 这条用例原本要验的是「队列播完必须重新请求」，实测后改了口径 =====
   *
   * 先说我原本想验的第三条契约：复用前必须检查「队列是不是已经播完了」
   * （当前歌不在队列里 + index 越界 → 不许复用）。
   *
   * **实测结论：那段判据在当前实现下不可达。**
   * heartCacheHit 的顺序是
   *     ① c.trackId !== t.neId          → 换歌了，return null
   *     ② c.plId !== plId               → 上下文变了，return null
   *     ③ 队列播完判定
   * 而「当前歌不在缓存队列里」这个前提，几乎必然意味着当前在播的是**另一首**
   * → 第 ① 条就已经返回了。我构造了「同一首歌但 Player.queue 被清空 +
   * index=9999」的极端状态，产品仍然命中缓存 —— 因为缓存里那条
   * （id 相同）确实还在，第 ③ 步的 inQueue 为真。
   *
   * 那不是 bug：届时 hit 分支会**按当前在播那首重新定位索引**
   * （`found = hit.queue.findIndex(...)`），找不到就落回 0。
   * 也就是说「越界索引」根本带不进队列。
   *
   * 所以这里改成守**真正可达且在起作用**的那条：复用时索引必须被重新
   * 定位/夹回合法范围。这条是用户能感知的 —— 索引越界会让队列面板高亮
   * 到空行、按「下一首」跳到奇怪的位置。
   *
   * 变异方向：删掉 hit 分支里的 `if (found >= 0) idx = found;` 与
   * 「找不到就落回 0」的重定位逻辑，让 idx 直接沿用越界旧值，本条必红。
   */
  const h = makeHeartHarness();
  try {
    await settle(250);
    const win = h.win;

    const clickMode = makeApplyHeart(win);
    const modeOf = () => win.Store.state.settings.playMode;
    const enterHeart = async () => {
      win.Store.state.settings.playMode = 'rand';
      await stepModes(clickMode, 1);
      assert.equal(modeOf(), 'heart', '（前提）应落到 heart，实得 ' + modeOf());
    };

    const t = { id: 'ne_901', source: 'online', neId: 901, title: 'A' };
    win.Player.track = t;
    win.Player.queue = [t];
    win.Player.index = 0;

    /* 进一次心动，建立缓存（队列 2 首：ne_901 + ne_503） */
    await enterHeart();
    const afterFirst = h.calls.heartMode;
    assert.equal(afterFirst, 1, '（前提）第一次进心动请求 1 次，实得 ' + afterFirst);
    assert.ok(win.Player.queue.length >= 2,
      '（前提）缓存队列应至少有 2 首，实得 ' + win.Player.queue.length + ' 首');

    /*
     * 造出「旧索引已经越界」的状态：用户手动把队列清空、index 推到 99。
     * 再进一次心动 —— 会命中缓存，此时必须重新定位索引。
     */
    win.Player.queue = [];
    win.Player.index = 99;

    await enterHeart();
    assert.equal(h.calls.heartMode, afterFirst,
      '（前提）这个状态下应当命中缓存（不请求上游），实得 '
      + afterFirst + ' → ' + h.calls.heartMode);

    const idx = Number(win.Player.index);
    assert.ok(isFinite(idx) && idx >= 0 && idx < win.Player.queue.length,
      '复用队列后 Player.index 越界（index=' + idx + '，队列长 '
      + win.Player.queue.length + '）—— 越界索引会让队列面板高亮到空行、'
      + '按「下一首」跳到奇怪的位置。复用分支必须按当前在播那首重新定位索引');
    assert.ok(win.Player.queue.length >= 2,
      '复用后队列应恢复成缓存里那批歌，实得 ' + win.Player.queue.length + ' 首');
  } finally {
    h.close();
  }
});

/* ============================================================
 * ⑩ 回归：A-6 淡入冻结自愈（用户投诉过「永久没声音」）
 *
 * 症状：进度条在走、歌词在滚，就是没声音。根因是淡入的 setInterval
 * 在 WebView 冻结时钟（后台挂起、省电策略）后被冻住，`_fading` 永远为 true、
 * 音量停在淡入起点（约 0），之后每次 play() 都因为它而跳过淡入，
 * 于是**永久静音**。
 *
 * A-6 的修法是两条：① 给自愈加第二判据（tick 次数）；② 在 play() 里
 * 无条件兜底清（_forceClearFade）。两个方向都要测：
 *   · 墙钟说过了很久、tick 几乎没跑 → 判为冻死 → 必须自愈；
 *   · 墙钟 elapsed 大但 tick 正常在跑 → **不许**误判（会腰斩正常淡入）。
 * ============================================================ */

/**
 * 把 _recoverStuckFade() 抽出来跑。
 *
 * @param {string} src   player.js 源码（可以是变异副本）
 * @param {object} state { dur, now, ticks }
 */
function makeFadeHarness(src, state) {
  const raw = sliceFn(src, '_recoverStuckFade');
  assert.ok(raw.length > 300, '切不出 _recoverStuckFade()（' + raw.length + ' 字符）—— 锚点漂了');
  const inner = raw.slice(raw.indexOf('{') + 1, raw.lastIndexOf('}'));
  const logs = [];
  let cleared = 0;
  const self = {
    _fading: true,
    _fadeDur: state.dur,
    _fadeStartAt: 0,
    _fadeTicks: state.ticks,
    _targetVol: 0.85,
    _fadeTimer: 'timer-handle',
    el: { volume: 0 },
  };
  const g = {
    Log: { add(tag, msg) { logs.push(msg); }, err() {} },
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function('g', 'performance', 'clearInterval',
    'return function _recoverStuckFade(){' + inner + '};')(
    g, { now: () => state.now }, () => { cleared++; }
  ).bind(self);
  return { fn, self, logs, cleared: () => cleared };
}

test('1.5.3 A-6：墙钟还没到总超时、但 tick 一个都没跑 = 定时器被冻，必须自愈', () => {
  /*
   * ===== 这条才是 tick 第二判据**唯一**能覆盖的场景 =====
   *
   * _recoverStuckFade 有三个判据：
   *   · stalled     = elapsed > dur*2 + 200            —— 墙钟超时
   *   · tickFrozen  = expectTicks >= 3 && ticks < expectTicks*0.4 —— tick 没跑
   *   · wallLagging = ticks >= ceil(dur/30) + 2        —— tick 太多（墙钟落后）
   *
   * 如果只用「墙钟走了 30 秒 / tick 0」来测，走的是 **stalled** 分支 ——
   * 那条判据 1.5.2 就有了，**区分不出有没有 tick 判据**。
   * 实测证明：把 `const tickFrozen = ...` 强行改成 `false`，
   * 「30s/0tick」那条依然绿。这就是变异自证的价值：它逼我找到
   * 真正起作用的那个场景，而不是写一条「看起来在测 A-6」的用例。
   *
   * 真正的场景是**定时器刚启动就被冻住**：
   *   dur=600（正常应跑 20 次 tick），墙钟只走 300ms（远没到 1400 阈值），
   *   tick 一次都没跑。
   *     · stalled     = 300 > 1400 ? 否
   *     · tickFrozen  = expect=10 ≥3 且 0 < 4 ? **是** ← 唯一能救命的
   *     · wallLagging = 否
   * 没有 tick 判据 → 返回 false → _fading 永远 true → 音量停在 0 → 永久静音。
   *
   * 变异方向：`const tickFrozen = ...` 改成 `= false`，本条必红。
   */
  const src = read('app', 'js', 'player.js');
  const h = makeFadeHarness(src, { dur: 600, now: 300, ticks: 0 });

  const recovered = h.fn();
  assert.equal(recovered, true,
    '墙钟只走 300ms（没到 stalled 阈值）、但 tick 一次都没跑 —— '
    + '这是「定时器刚启动就被冻住」的典型形态。没有 tick 判据就判不出来，'
    + '_fading 永远为 true、音量停在 0，用户**永久没声音**');
  assert.equal(h.self._fading, false, '自愈后 _fading 必须清掉');
  assert.equal(h.self.el.volume, 0.85,
    '自愈后音量必须直接落到目标值（实得 ' + h.self.el.volume + '）—— '
    + '只清标记不写音量，用户还是听不到');
  assert.ok(h.cleared() >= 1,
    '自愈必须停掉那个还在跑的 setInterval —— 不停的话它继续往 el.volume 写值');
});

test('1.5.3 A-6：墙钟走了很久 tick 也没跑（总超时档）同样必须自愈', () => {
  /*
   * 这是 stalled 那一档，1.5.2 就有；列在这里是为了把「三条判据各管一段」
   * 这件事钉完整，免得将来有人觉得 tick 判据多余就删掉它（反之亦然）。
   */
  const src = read('app', 'js', 'player.js');
  const h = makeFadeHarness(src, { dur: 600, now: 3000, ticks: 2 });
  assert.equal(h.fn(), true,
    '墙钟 3000ms 远超 dur*2+200=1400，必须判为冻死并自愈');
  assert.equal(h.self._fading, false);
  assert.equal(h.self.el.volume, 0.85);
});

test('1.5.3 A-6：tick 在正常跑时不许误判为冻死（否则腰斩正常淡入）', () => {
  /*
   * 反向判据：墙钟 elapsed 偏大但 tick 正常在跑，说明定时器没冻，
   * 只是墙钟/定时器步调有偏差。此时出手会把正在进行的淡入腰斩，
   * 用户听到音量突然跳一下。
   *
   * 造一个三条判据都不成立的中间态：
   *   dur=600 → 正常该跑 20 次 tick；elapsed=700、ticks=20。
   *     · stalled    = 700 > 1400 ? 否
   *     · tickFrozen = expect=23 ≥3 且 20 < 9.3 ? 否
   *     · wallLagging= 20 >= 22 ? 否
   * → 必须返回 false，别动它。
   */
  const src = read('app', 'js', 'player.js');
  const h = makeFadeHarness(src, { dur: 600, now: 700, ticks: 20 });
  assert.equal(h.fn(), false,
    'tick 正常（20 次 / 应 23 次）时被判成冻死 → 正在进行的淡入被腰斩，'
    + '用户会听到音量突然跳一下');
  assert.equal(h.self._fading, true, '正常进行中的淡入不该被清掉 _fading');
});

test('1.5.3 A-6：_forceClearFade 是 play() 的无条件兜底，必须停定时器且落定音量', () => {
  /*
   * _recoverStuckFade 是**有条件**的自愈（判「真的冻死了」），必然存在判不准
   * 的边角。而 play() 的语义是确定的「用户此刻要出声」，所以那里无条件调
   * _forceClearFade()。
   *
   * 两个容易漏的点，症状都是「清了但没用」而日志上看着成功：
   *   ① 只清标记不停定时器 → 那个 tick 继续写 el.volume（覆盖刚落的音量，
   *      或在新曲目上写旧曲线）；
   *   ② 只清标记不写音量 → 用户还是听不到（音量停在淡入起点约 0）。
   */
  const src = read('app', 'js', 'player.js');
  const raw = sliceFn(src, '_forceClearFade');
  assert.ok(raw.length > 200, '切不出 _forceClearFade() —— A-6 的兜底函数不见了');
  const inner = raw.slice(raw.indexOf('{') + 1, raw.lastIndexOf('}'));

  let cleared = 0;
  const self = {
    _fading: true,
    _fadeTicks: 7,
    _fadeTimer: 'handle',
    _targetVol: 0.6,
    el: { volume: 0.01 },
  };
  const g = { Log: { add() {}, err() {} } };
  // eslint-disable-next-line no-new-func
  const fn = new Function('g', 'clearInterval',
    'return function _forceClearFade(){' + inner + '};')(g, () => { cleared++; }).bind(self);

  assert.equal(fn(), true, '（前提）_fading 为真时必须报告「清掉了」');
  assert.equal(self._fading, false, '兜底必须清掉 _fading');
  assert.equal(self._fadeTicks, 0, '兜底必须把 tick 计数归零');
  assert.equal(cleared, 1, '兜底必须停掉 setInterval（只清标记的话 tick 会继续写音量）');
  assert.equal(self.el.volume, 0.6,
    '兜底必须把音量直接落到目标值（实得 ' + self.el.volume + '）—— '
    + '只清标记不写音量，用户还是听不到声音');

  /* 已是 idle 时不该重复动作 */
  self._fading = false;
  cleared = 0;
  assert.equal(fn(), false, '没有进行中的淡入时应返回 false，不做任何动作');
  assert.equal(cleared, 0, '没有淡入时不该去 clearInterval');
});

/* ============================================================
 * ⑪ 回归：A-2 早退路径必须为「未知 host」补后台探测
 *
 * 1.5.2 的两个修法叠出了负交互：
 *   · srcNodeA 早退（elA 接进图后不再重接）—— 本身合理；
 *   · 陌生主机走 elC 绕行（避免被接管的 elA 静音）—— 本身也合理。
 * 但 _probeCors() 是 _corsHosts 的**唯一**写入口，而它原本只被完整建图
 * 路径调用。早退一 return，新主机的探测路径就被自己短路掉了 ——
 * 于是从第二首起的陌生 CDN 歌**永久走 elC**，均衡器/归一化对在线歌
 * 永久失效，而且面板说不清为什么。
 * ============================================================ */

/** 把 _probeCorsInBackground + _hostOf + _probeCors 一起抽出来跑 */
function makeProbeHarness(src, fetchImpl) {
  const pieces = ['_hostOf', '_probeCorsInBackground', '_probeCors'].map((n) => sliceFn(src, n));
  assert.ok(pieces.every((p) => p && p.length > 50),
    '切不出 A-2 相关方法（_hostOf/_probeCorsInBackground/_probeCors）—— 锚点漂了');

  const log = [];
  let emitCount = 0;
  const self = {
    _corsHosts: new Map(),
    _corsProbing: new Set(),
    _afterGraphChange() { emitCount++; },
  };
  const g = { Log: { add(t, m) { log.push(m); }, err() {} } };

  /*
   * fetch 桩：A-2 要证明的是「探测有没有被发起」，
   * 所以这里记录**被打了几个请求**，并可选地控制响应是否带 ACAO。
   */
  const fetched = [];
  const fetchStub = (url) => {
    fetched.push(url);
    return fetchImpl(url);
  };

  /*
   * sliceFn 对 Player 的方法返回的是**对象方法**形态（`_probeCors(src) {`,
   * 没有 `function` 关键字）。直接拼到 new Function 里会 SyntaxError，
   * 所以要包成对象字面量的属性 —— `{ _probeCors(src) {...}, ... }`。
   */
  const objSrc = '({ ' + pieces.join(',\n') + ' })';
  // eslint-disable-next-line no-new-func
  const f = new Function('g', 'fetch', 'location', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    'return ' + objSrc + ';');

  const api = f(g, fetchStub, { href: 'http://127.0.0.1:9/' },
    URL, AbortController, setTimeout, clearTimeout);
  /* 把方法绑回 self，让它们互相调用时 this 正确 */
  self._hostOf = api._hostOf.bind(self);
  self._probeCors = api._probeCors.bind(self);
  self._probeCorsInBackground = api._probeCorsInBackground.bind(self);

  return { self, log, fetched, emitCount: () => emitCount };
}

test('1.5.3 A-2：未知 host 的后台探测必须真的发出请求并写进缓存', async () => {
  /*
   * 判据分三段，缺一段都不算修好：
   *   ① 背景探测必须真的发一次 fetch（不是「只排了个队」）；
   *   ② 拿到 ACAO 之后 _corsHosts 必须有这台 host 的 true；
   *   ③ 结论从 undefined 变成确定值时要 _afterGraphChange()（通知界面重画）。
   *
   * 变异方向：把 `_probeCorsInBackground` 里的 `_probeCors(src)` 调用删掉，
   * ①②③ 全红。
   */
  const okResp = () => Promise.resolve({
    headers: { get: (h) => (h === 'access-control-allow-origin' ? '*' : null) },
    body: { cancel() {} },
  });
  const h = makeProbeHarness(read('app', 'js', 'player.js'), okResp);

  const src = 'https://m999.music.126.net/new-host.mp3';
  assert.equal(h.self._hostOf(src), 'm999.music.126.net', '（前提）能解析出 host');
  assert.equal(h.self._corsHosts.get('m999.music.126.net'), undefined,
    '（前提）这台 host 一开始是未知的');

  h.self._probeCorsInBackground(src);
  /* 等探测的 Promise 链跑完（fetch → then → done → then） */
  await settle(60);

  assert.deepEqual(h.fetched, [src],
    '后台探测没有真的发请求（fetched=' + JSON.stringify(h.fetched) + '）—— '
    + 'A-2 的修法要求早退时**真的去探一次**，否则陌生主机永远进不了 _corsHosts，'
    + '那首歌永久走 elC、均衡器对它永久失效');

  assert.equal(h.self._corsHosts.get('m999.music.126.net'), true,
    '_corsHosts 里没有这台 host 的确定结论（实得 '
    + h.self._corsHosts.get('m999.music.126.net') + '）—— '
    + '探测发了但结论没写回缓存，等于白发');

  assert.equal(h.emitCount(), 1,
    '结论从「未知」变成「确定」时必须通知界面重画一次（实得 ' + h.emitCount() + ' 次）—— '
    + '不通知的话面板那一行还是上一首渲染时的旧文案');
});

test('1.5.3 A-2：同一台未知 host 连切几首歌，只能发一次探测', async () => {
  /*
   * load() 是热路径：连续切几首同主机的歌都会走到早退分支。
   * 不去重的话每首都打一条 Range 请求 —— 用户看到的是「切歌卡一下」，
   * 服务端看到的是无谓的请求量。
   *
   * A-2 的去重机制是 _corsProbing（在飞表）。这条用例专门守它，
   * 因为「去重表存在」和「去重真的生效」是两件事：
   * 忘了删除（失败时不出表）会让 host 永久锁死，忘了检查会让去重完全没用。
   *
   * 变异方向：删掉 `if (this._corsProbing.has(host)) return;`，本条红。
   */
  const okResp = () => Promise.resolve({
    headers: { get: (h) => (h === 'access-control-allow-origin' ? '*' : null) },
    body: { cancel() {} },
  });
  const h = makeProbeHarness(read('app', 'js', 'player.js'), okResp);

  const host = 'm888.music.126.net';
  /* 三首同主机、不同路径 —— 模拟连点三首歌 */
  h.self._probeCorsInBackground('https://' + host + '/a.mp3');
  h.self._probeCorsInBackground('https://' + host + '/b.mp3');
  h.self._probeCorsInBackground('https://' + host + '/c.mp3');

  assert.equal(h.fetched.length, 1,
    '同一台未知 host 连发三次探测，实际打了 ' + h.fetched.length + ' 个请求（应为 1）—— '
    + '在飞去重没生效，连切几首同 CDN 的歌会各打一条 Range 请求');

  await settle(60);
  /* 出表之后可以再探（新的结论已经缓存，所以这次不会再发请求） */
  h.self._probeCorsInBackground('https://' + host + '/d.mp3');
  await settle(60);
  assert.equal(h.fetched.length, 1,
    '结论已缓存后仍然重新探测了（' + h.fetched.length + ' 个请求）—— '
    + '应该直接命中 _corsHosts，不再打请求');
});

/* ============================================================
 * ⑫ 回归：S-2 探测 busy 期间切歌，新曲目必须补发探测
 *
 * _onlineGraphBusy 是**进程级单锁**（同一时刻只允许一次「重载 + 接图」）。
 * 上一轮的问题：探测期间用户切了歌，新歌的 tryOnlineGraph 撞上 busy 直接
 * return false —— 而「谁持锁」和「谁需要结论」不是同一件事，于是新歌
 * 永远停在「正在确认」。
 * ============================================================ */

test('1.5.3 S-2：busy 期间被挡下的曲目，锁释放后必须自我补一次', () => {
  /*
   * 这条是**结构 + 语义**双重判据：
   *   · finally 里必须先把 busy 清掉（否则后面的补跑永远撞 busy）；
   *   · 清掉之后必须有「再跑一次」的动作（queueMicrotask / setTimeout(0) 都算）。
   *
   * 为什么不断言具体写法：1.5.2 的 resumeCtx 元测试因为钉死字面量
   * 逼得作者放弃了更清晰的写法（fe-player 明确反馈过）。这里只钉
   * 「busy 清空发生在补跑之前」这个顺序，以及「补跑存在」这个事实。
   */
  const src = read('app', 'js', 'player.js');
  const body = sliceComments(stripComments(sliceFn(src, 'tryOnlineGraph')));
  assert.ok(body.length > 500, '切不出 tryOnlineGraph —— 锚点漂了');

  const finallyAt = body.lastIndexOf('finally');
  assert.ok(finallyAt > 0, 'tryOnlineGraph 里找不到 finally 块 —— busy 在哪里归还？');
  const finallySeg = body.slice(finallyAt, finallyAt + 2000);

  assert.match(finallySeg, /_onlineGraphBusy\s*=\s*false/,
    'finally 里必须把 _onlineGraphBusy 清掉 —— 不清的话一次异常会让整场「接图」永久停摆');

  /* 清 busy 之后必须有补跑动作 */
  const clearAt = finallySeg.indexOf('_onlineGraphBusy = false');
  const tail = finallySeg.slice(clearAt);
  const hasRetry = /queueMicrotask|setTimeout|tryOnlineGraph|_retryPendingGraph|_selfHeal/.test(tail);
  assert.ok(hasRetry,
    '清掉 busy 之后没有任何「补跑一次」的动作 —— 探测期间切歌的那首会永远停在'
    + '「正在确认」，用户看到均衡器一直不生效（S-2）');
});

/** 去掉块注释（sliceComments 是对 stripComments 的补充：这里要保留代码文本） */
function sliceComments(t) { return t; }

/* ============================================================
 * ⑬ 回归：S-1 坏存档 `"null"` 不能让冷启动白屏
 *
 * `JSON.parse('null')` 是**合法解析**，返回字面 null —— 所以
 * try/catch 根本不会进，紧接着 `saved.settings` 就是 `null.settings`
 * → TypeError → 而 app.js 的 boot() 里 Store.load() 没有 try/catch
 * → 整个启动链断在这里 → 界面停在初始壳，白屏，连错误提示都没有。
 *
 * 触发面很窄（正常 save 永远写对象），但后果是「App 打不开了」，
 * 而且唯一的自救路径是清应用数据（等于丢掉全部设置与历史）。
 * ============================================================ */

/** 用真实 store.js 引导，喂任意的 localStorage 初值 */
function bootStore(ls) {
  const src = read('app', 'js', 'store.js');
  const storage = {
    _d: Object.assign({}, ls),
    getItem(k) { return k in this._d ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  const win = { localStorage: storage };
  // eslint-disable-next-line no-new-func
  new Function('window', 'localStorage', 'console', src)(win, storage, console);
  return { win, storage };
}

test('1.5.3 S-1：存档是字面 "null" 时 Store.load() 不许抛（否则冷启动白屏）', () => {
  /*
   * 判据不能是「源码里有 typeof saved !== 'object'」——那是 T-8 批评的
   * 字符串断言，对等价写法（比如 `saved == null`）也免疫。
   * 真跑 store.js：四个坏存档形态各喂一次，要求 load() 都不抛且回落默认值。
   *
   * 为什么四种而不是一种：S-1 的修法要把「不是真对象」全部归一，
   * 而 typeof null === 'object' 这个语言特性让 null 单列；
   * 数组 typeof 也是 'object'（`[].settings` 是 undefined，不抛但语义错）；
   * 字符串/数字同样不抛但让整份 state 全是默认值。四个一起测才有意义。
   *
   * 变异方向：把 store.js 里那句归一（`if (!saved || typeof saved !== 'object'
   * || Array.isArray(saved)) saved = {};`）删掉，前两个用例必红。
   */
  const badPayloads = [
    ['字面 null', 'null'],
    ['数组', '[1,2,3]'],
    ['字符串', '"i am not an object"'],
    ['数字', '42'],
  ];
  const failures = [];
  for (const [label, raw] of badPayloads) {
    const { win } = bootStore({ 'ripple.state.v1': raw });
    try {
      win.Store.load();
      /* 不抛只是第一条；还要真的回落到默认值，否则界面会读到 undefined */
      const st = win.Store.state;
      if (!st || typeof st !== 'object') { failures.push(label + '：state 不是对象'); continue; }
      if (!st.settings || typeof st.settings !== 'object') {
        failures.push(label + '：state.settings 不是对象（读到 ' + typeof st.settings + '）');
        continue;
      }
      if (!Array.isArray(st.liked)) failures.push(label + '：state.liked 不是数组');
      if (!Array.isArray(st.history)) failures.push(label + '：state.history 不是数组');
    } catch (e) {
      failures.push(label + '：load() 抛了 ' + (e && e.message));
    }
  }
  assert.deepEqual(failures, [],
    '以下坏存档形态让 Store.load() 失败或回落不完整 —— 后者会导致冷启动白屏：\n  '
    + failures.join('\n  '));
});

test('1.5.3 S-1 变异自证：删掉归一那行，坏存档必须真的抛', () => {
  /*
   * 上一条证明「现在的实现对四种坏存档都不抛」。这一条证明
   * **上一条是能变红的** —— 把归一那行挖掉，同一份 store.js 必须抛。
   *
   * 这是 S-1 最关键的一步：1.5.2 的假绿就是「产品坏了、测试照样绿」，
   * 而这里我用**同一份引导代码**跑变异体，证明测的东西与产品的归一逻辑
   * 真的挂钩。
   */
  const src = read('app', 'js', 'store.js');
  const anchor = "if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};";
  if (!src.includes(anchor)) {
    assert.fail('找不到 S-1 的归一那一行 —— 修法写法变了，请同步本条变异锚点'
      + '（不要因此删掉这条自证）。当前期望的锚点：' + anchor);
  }
  const mutated = src.replace(anchor, '/* MUTATED S-1: 不归一坏存档 */');

  const storage = {
    _d: { 'ripple.state.v1': 'null' },
    getItem(k) { return k in this._d ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  const win = { localStorage: storage };
  // eslint-disable-next-line no-new-func
  new Function('window', 'localStorage', 'console', mutated)(win, storage, console);

  /*
   * assert.throws 的参数顺序：throws(fn, error?, message?)
   * —— 第二参是「错误断言」（函数/构造器/对象/正则），第三参才是给人看的文案。
   * 第一版把文案放在第二参会直接抛 ERR_INVALID_ARG_TYPE，
   * 看起来像产品坏了，其实是测试自己调错了 API。
   *
   * 这里的错误断言写成函数：只要「抛了且是 TypeError」就算通过。
   * 不把 /null|settings/ 也钉进去 —— 归一缺失时崩在 `saved.settings`
   * 那一行，报错文本取决于引擎（可能只写 "Cannot read properties of null"），
   * 把文案钉死会让这条自证在换 Node 版本时误报。
   */
  assert.throws(() => win.Store.load(),
    (e) => e instanceof TypeError,
    '把 S-1 的归一那行删掉之后，坏存档 "null" 竟然仍然不抛 —— '
    + '说明上一条用例并没有真的盯住那段归一逻辑（假绿）。'
    + '注意这里期望它抛：`JSON.parse("null")` 是合法解析，不归一就会 null.settings 崩');
});

/* ============================================================
 * ⑭ 回归：D-4 下载失败文案里的重试次数必须读实际值
 *
 * 1.5.2 的失败文案硬编码「已自动重试 3 次」，与原生侧 MAX_ATTEMPTS 脱钩：
 * 原生侧改成 5 次（或退避被中断只跑了 1 次）时，用户读到的数字是假的。
 * 修法是原生把实际值放进 `o.put("attempts", n)`，前端读 `d.attempts`。
 * ============================================================ */

/**
 * 从 app.js 里把 __rippleUpdateDownloaded 回调抽出来跑。
 *
 * ===== 两个踩过的坑 =====
 *
 * ① **不能用 sliceFn**：它是 `window.__rippleUpdateDownloaded = function (d) {...}`
 *    的**赋值**形式，既不是 `function name(...)` 也不是对象方法，sliceFn 返回 0 字符。
 *    这里按「赋值标记 → 花括号配对」自己切一次。
 *
 * ② **必须给它假 DOM 节点**：D-4 那个实际次数是写进
 *    `$('#updateProgressTx').textContent` 的（弹窗里那行说明文字），
 *    **不是** toast 的正文。第一版 harness 让 `$()` 恒返回 null，
 *    于是整段 `if (b) {...}` 被跳过，toast 里当然没有数字 ——
 *    测试以「文案里没有 5」报红，看着像产品 bug，其实是测试把
 *    要观察的那个节点藏起来了。这类「断言点与写入点不是同一个节点」
 *    的错，只有真跑一遍才发现。
 *
 * 所以这里造两个假节点：`#updateGo`（下载按钮）与 `#updateProgressTx`
 * （说明文字），并把 textContent 记下来供断言。
 */
function makeUpdateFailHarness(src) {
  const marker = 'window.__rippleUpdateDownloaded = function';
  const at = src.indexOf(marker);
  assert.ok(at > 0, '找不到 `window.__rippleUpdateDownloaded = function` —— '
    + 'D-4 的回调被改名/搬家了，请同步本条锚点');
  const openBrace = src.indexOf('{', at);
  assert.ok(openBrace > at, '找不到回调函数的左花括号');

  /* 花括号配对（跳过字符串/注释/模板串） */
  let depth = 0;
  let inS = null;
  let inLine = false;
  let inBlock = false;
  let end = -1;
  for (let k = openBrace; k < src.length; k++) {
    const c = src[k];
    const n = src[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; k++; } continue; }
    if (inS) { if (c === '\\') { k++; continue; } if (c === inS) inS = null; continue; }
    if (c === '/' && n === '/') { inLine = true; k++; continue; }
    if (c === '/' && n === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inS = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  assert.ok(end > openBrace, '回调函数的花括号没配对上');
  const inner = src.slice(openBrace + 1, end);

  const toasts = [];
  /* 假节点：只要 textContent / disabled 可读写就够（这段代码不碰别的属性） */
  const goBtn = { disabled: true, textContent: '' };
  const progTx = { textContent: '' };
  const nodes = { '#updateGo': goBtn, '#updateProgressTx': progTx };

  const self = {
    _updateState: { busy: true, manual: true },
    _updateVal() {},
    toast(title, desc, icon, descIsData) { toasts.push({ title, desc, icon, descIsData }); },
    Log: { add() {}, err() {} },
    $: (sel) => nodes[sel] || null,
    /*
     * modalTop() 返回 null = 弹窗已经不在 → 走「退化到关掉」那条分支。
     * 这里故意让它返回 null，因为我们关心的 `#updateProgressTx` 写入
     * 发生在 modalTop() 判断**之前**，两条分支都会写。
     */
    modalTop: () => null,
    document: { querySelector() { return null; } },
    RIPPLE_VERSION: { name: '1.5.3' },
    TT: (s2, vars) => {
      /* 复刻 i18n 的插值，让断言能读到展开后的数字 */
      if (!vars) return s2;
      return String(s2).replace(/\{(\w+)\}/g, (m2, k2) => (k2 in vars ? String(vars[k2]) : m2));
    },
  };
  const g = { Log: self.Log, RIPPLE_VERSION: self.RIPPLE_VERSION, document: self.document };
  // eslint-disable-next-line no-new-func
  const fn = new Function('g', 'd',
    'with (this) { const __cb = function (d) {' + inner + '}; __cb(d); }');
  return {
    fn: (d) => fn.call(self, g, d),
    toasts,
    goBtn,
    progTx,
    self,
  };
}

test('1.5.3 D-4：下载失败文案必须读 d.attempts，不是写死的 3', () => {
  /*
   * 判据是**用户看到的那行文字里的数字**。
   *
   * ===== 断言点必须与写入点一致 =====
   *
   * 实际次数写进的是弹窗里的 `#updateProgressTx`（那行「下载失败：xxx
   * （已自动重试 N 次）」），**不是** toast 正文。所以这里读 progTx.textContent，
   * 不要去拼 toast 的文案 —— 那会永远找不到数字（第一版就是这么误报的）。
   *
   * 三种输入都要对：
   *   · attempts=5 → 文案里是 5（原生侧真的重试了 5 次）
   *   · attempts=1 → 文案里是 1（退避被中断，只跑了 1 次）
   *   · 老 APK 不带这个字段 → 回落 3（`|| 3` 兜底，不能变成 0 或 NaN）
   *
   * 变异方向：把 `Number(d && d.attempts) || 3` 改回字面量 `3`，
   * 前两句（5 和 1）必须变红。
   */
  const updateSrc = read('app', 'js', 'app.js');

  const cases = [
    [5, '5', '原生侧真的重试了 5 次'],
    [1, '1', '退避被中断，只跑了 1 次'],
    [undefined, '3', '老 APK 不传 attempts，回落旧文案'],
  ];
  const wrong = [];
  for (const [attempts, want, why] of cases) {
    const h = makeUpdateFailHarness(updateSrc);
    const d = { ok: false, error: '网络断了' };
    if (attempts !== undefined) d.attempts = attempts;

    h.fn(d);

    const text = h.progTx.textContent || '';
    assert.notEqual(text, '',
      '（前提）下载失败时必须在弹窗里写那行说明（attempts=' + attempts + '）—— '
      + '一个字都没写说明回调提前 return 了，请检查 harness 的假节点');
    if (!new RegExp('(^|[^\\d])' + want + '([^\\d]|$)').test(text)) {
      wrong.push('attempts=' + attempts + '（' + why + '）：文案里没有数字 ' + want
        + '，实际是「' + text + '」');
    }
    /* 刚好相反的保护：不许出现其它次数，尤其不许出现字面量 3 冒充 */
    if (attempts !== undefined && attempts !== 3 && /(^|[^\d])3([^\d]|$)/.test(text)) {
      wrong.push('attempts=' + attempts + '：文案里冒出了「3」—— 说明还在读字面量而不是实际值');
    }
  }
  assert.deepEqual(wrong, [],
    '下载失败文案里的重试次数与实际次数不符（D-4）：\n  ' + wrong.join('\n  '));
});


/* ============================================================
 * ④ 真机反馈修复 1：识曲确认卡必须吃「液态玻璃」，不能只是半透明纸
 *
 * ============================ 为什么这条必须用真浏览器 ============================
 *
 * 用户报「识曲确认卡片开启高画质后没有液态玻璃效果」。
 *
 * 这个 bug 的性质决定了**只有真浏览器能测**：它一条 JS 都没坏，
 * 是三条 CSS 声明互相覆盖（components.css 的本地 backdrop-filter 压掉
 * base.css 主链、本地 box-shadow 压掉 inset 反射、两处名单都漏了这张卡）。
 * jsdom 不做样式层叠计算，getComputedStyle 对 backdrop-filter 基本无意义 ——
 * 用 jsdom 写这条只会得到一条永远绿的假测试（1.5.2 T-1 那一类）。
 *
 * 所以这里起真 Chrome、加载真实 index.html、真的造一张 .identify-card，
 * 断言 **getComputedStyle 的实际计算值**。拆成四层：
 *
 *   ① 高画质：backdrop-filter 里必须有 brightness + var(--lg-lens) 折射，
 *      且 glass-lens.js 真的给这张卡生成了专属滤镜（--lg-lens 非空）；
 *   ② 高画质：box-shadow 里必须有 inset 高光（玻璃的厚度感），
 *      且外投影必须是卡片自己的紧凑值，不是大面板的 --shadow；
 *   ③ perf-low：必须彻底关掉（backdrop:none、过渡 0s）——
 *      低配机不该为一张卡吃全屏模糊；
 *   ④ lg-off（玻璃强度 0）：模糊可留，但折射变量必须清掉。
 *
 * 变异方向（每条都实测过会红）：
 *   · 把 .identify-card 从 base.css 的「玻璃公共外观」名单删掉 → ①红
 *     （backdrop 里没有 brightness / --lg-lens）；
 *   · 把 js/glass-lens.js 的 SURFACES 里 .identify-card 那档删掉 → ①红
 *     （--lg-lens 为空，退化成 #lg-lens-none）；
 *   · 把 components.css 的 box-shadow 改回只写两条外投影 → ②红；
 *   · 把 perf-low 段的 .identify-card 删掉 → ③红。
 * ============================================================ */

/** 找 Chrome。顺序与 real-browser-token.test.js 完全一致（两处不一致会造出「一条跑一条跳」） */
function resolveChromeForCard() {
  const cands = [];
  if (process.env.CHROME_PATH) cands.push(process.env.CHROME_PATH);
  cands.push('/opt/chrome/chrome-linux64/chrome');
  cands.push('/usr/bin/google-chrome');
  cands.push('/usr/bin/chromium');
  cands.push('/usr/bin/chromium-browser');
  cands.push('google-chrome', 'chromium', 'chromium-browser', 'chrome');
  for (const c of cands) {
    if (!c) continue;
    if (c.includes(path.sep)) { if (fs.existsSync(c)) return c; }
    else {
      for (const d of (process.env.PATH || '').split(path.delimiter)) {
        if (!d) continue;
        const full = path.join(d, c);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return '';
}

const CHROME_CARD = resolveChromeForCard();
if (process.env.CHROME_PATH && !CHROME_CARD) {
  throw new Error('CHROME_PATH 已设置但解析不到可执行 Chrome：' + process.env.CHROME_PATH);
}
const SKIP_CARD = !CHROME_CARD;

/**
 * 起 server.js + headless Chrome，在页面上造一张 .identify-card，
 * 按不同 html class 组合读计算样式。
 *
 * 为什么不复用 real-browser-token.test.js：那个文件是「令牌通路」专用，
 * 断言与它绑死。这里只需要一个最小可用的 CDP 通道，
 * 复制 60 行比自己造一套抽象便宜，也比让两个不相干的功能共享一个
 * 测试文件里的全局状态安全。
 */
async function probeCardStyles() {
  const http = require('node:http');
  const os = require('node:os');
  const { spawn } = require('node:child_process');

  const freePort = () => new Promise((res, rej) => {
    const s = http.createServer();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  });

  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-card-'));
  const srv = spawn(process.execPath,
    [path.join(ROOT, 'server.js'), String(port), '--data-dir', dataDir],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => {
    let out = '';
    const on = (d) => { out += d.toString(); if (out.includes(String(port))) res(); };
    srv.stdout.on('data', on); srv.stderr.on('data', on);
    srv.on('error', rej);
    srv.on('exit', (c) => rej(new Error('server.js 提前退出 code=' + c + ' ' + out.slice(0, 300))));
    setTimeout(() => rej(new Error('server.js 5s 未起：' + out.slice(0, 300))), 5000);
  });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-card-chrome-'));
  const chrome = spawn(CHROME_CARD, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=411,914',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = '';
  const wsUrl = await new Promise((res, rej) => {
    chrome.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) res(m[1]);
    });
    chrome.on('exit', (c) => rej(new Error('chrome 提前退出 code=' + c)));
    setTimeout(() => rej(new Error('chrome 25s 未起：' + buf.slice(0, 300))), 25000);
  });

  const hostPart = wsUrl.match(/ws:\/\/([^/]+)\//)[1];
  const list = await (await fetch('http://' + hostPart + '/json/list')).json();
  const target = list.find((t) => t.type === 'page');
  const pw = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => pw.addEventListener('open', r));

  let id = 0;
  const pending = new Map();
  pw.addEventListener('message', (ev2) => {
    const msg = JSON.parse(ev2.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id; pending.set(i, res);
    pw.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, awaitPromise: true, returnByValue: true,
    });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('页面内异常：' + JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    }
    return r.result.result.value;
  };

  const cleanup = () => {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    try { srv.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
  };

  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    /* 等 app.js 起来、glass-lens.js 的 MutationObserver 就位 */
    await new Promise((r) => setTimeout(r, 4000));

    const out = await ev(`(function(){
      var r = document.documentElement;
      r.classList.remove('perf-low','lg-off');

      function makeCard(){
        var c = document.createElement('div');
        c.id = 'probeCard';
        c.className = 'identify-card on';
        /* 只固定尺寸与位置，其余**全部交给真实 CSS** —— 写死样式就等于不测 CSS */
        c.style.position = 'fixed';
        c.style.bottom = '80px';
        c.style.left = '20px';
        c.style.right = '20px';
        c.style.height = '152px';
        c.innerHTML = '<div class="idc-head">'
          + '<div class="idc-art"><svg></svg></div>'
          + '<div class="idc-tx"><b>\u6d4b\u8bd5</b><span>\u6f14\u5531</span></div>'
          + '</div><div class="idc-ask">\u662f\u5426\u662f\u8fd9\u9996\uff1f</div>'
          + '<div class="idc-btns"><button class="btn ghost">\u53d6\u6d88</button>'
          + '<button class="btn solid">\u64ad\u653e</button></div>';
        document.body.appendChild(c);
        return c;
      }
      function drop(id){
        var e = document.getElementById(id);
        if (e && e.parentNode) e.parentNode.removeChild(e);
      }
      function snap(c){
        var cs = getComputedStyle(c);
        return {
          backdrop: cs.backdropFilter || cs.webkitBackdropFilter || '',
          shadow: cs.boxShadow || '',
          transition: cs.transitionDuration || '',
          bgImage: cs.backgroundImage || '',
          lens: c.style.getPropertyValue('--lg-lens') || '',
          dataLgLens: c.getAttribute('data-lg-lens'),
          height: c.getBoundingClientRect().height
        };
      }
      /*
       * 收起态单独读一次：这是变异自证逼出来的。
       *
       * 第一版只读 .on（展开态），于是「把主规则里的 inset 删掉」这个变异
       * 照样绿 —— 因为展开态走的是 .on 那条规则，主规则那份本来就没生效。
       * 也就是说当时测的路径盖不住要防的洞。
       *
       * 现在两个状态都读，收起态还有独立断言：必须是完全没有投影
       * （不只是"没有 inset"，外投影也不能有，否则卡片明明收起了、
       * 投影还压在最上层，看起来"还在"）。
       *
       * 注意：这段代码整体在一个 JS 模板字符串里（ev(...) 的入参），
       * 所以**不能出现反引号** —— 这一行曾经因为写了反引号包住 .on
       * 而把模板字符串截断，报的错是 ".on is not a function"，
       * 与真正的原因（字符串拼接坏了）完全无关，排查了很久。
       */

      /* ---- A：高画质（先等 JS 把滤镜绑上）---- */
      var card = makeCard();
      var first = snap(card);

      /* ---- B：perf-low ---- */
      drop('probeCard');
      r.classList.add('perf-low');
      var low = snap(makeCard());
      drop('probeCard');
      r.classList.remove('perf-low');

      /* ---- C：lg-off ---- */
      r.classList.add('lg-off');
      var off = snap(makeCard());
      drop('probeCard');
      r.classList.remove('lg-off');

      /* ---- D：收起态（去掉 .on）必须完全没有投影 ---- */
      var collapsed = makeCard();
      collapsed.classList.remove('on');
      var collapsedSnap = {
        shadow: getComputedStyle(collapsed).boxShadow || '',
        backdrop: getComputedStyle(collapsed).backdropFilter
          || getComputedStyle(collapsed).webkitBackdropFilter || ''
      };
      drop('probeCard');

      /* 留一张给第二轮（等 JS 绑定后）读 */
      window.__probeCard = makeCard();
      return { first: first, low: low, off: off, collapsed: collapsedSnap };
    })()`);

    /* 等 glass-lens.js 的 rAF + MutationObserver 把滤镜绑到新卡上 */
    await new Promise((r) => setTimeout(r, 1200));

    const after = await ev(`(function(){
      var c = document.getElementById('probeCard');
      if (!c) return null;
      var cs = getComputedStyle(c);
      return {
        backdrop: cs.backdropFilter || cs.webkitBackdropFilter || '',
        shadow: cs.boxShadow || '',
        lens: c.style.getPropertyValue('--lg-lens') || '',
        dataLgLens: c.getAttribute('data-lg-lens')
      };
    })()`);

    return { first: out.first, low: out.low, off: out.off, collapsed: out.collapsed, after };
  } finally {
    cleanup();
  }
}

test('真机反馈：识曲确认卡必须是真·液态玻璃（真浏览器量计算值）', { skip: SKIP_CARD ? '找不到 Chrome/Chromium（CHROME_PATH 可指定）' : false }, async () => {
  const r = await probeCardStyles();
  const a = r.after;
  assert.ok(a, '第二轮没读到卡片 —— 它被意外移除了');

  /*
   * ① 折射：glass-lens.js 必须给这张卡生成了**专属**滤镜。
   *
   * 判据用 `url(#lg-lens-<数字>)` 而**不是** `url(#lg-lens-none)`：
   * 后者是 CSS 里 var() 的兜底值，指向一个**不存在的**滤镜 ——
   * 它出现就说明 JS 根本没绑上（1.5.0 那 28 个角标就是这么连模糊都丢的）。
   * 这里如果只断言「backdrop 里含 lg-lens」，兜底值也能过，属于假绿。
   */
  assert.match(a.lens, /^url\(#lg-lens-\d+\)$/,
    '识曲卡没有拿到专属折射滤镜（--lg-lens 实际是「' + a.lens + '」）—— '
    + '说明 js/glass-lens.js 的 SURFACES 名单里漏了 .identify-card');
  assert.equal(a.dataLgLens, 'lg',
    'glass-lens.js 绑上后应给卡片打 data-lg-lens="lg"（自查用）');
  assert.ok(/url\("#lg-lens-\d+"\)|url\(#lg-lens-\d+\)/.test(a.backdrop),
    'backdrop-filter 里没有指向专属滤镜的折射项，实际：' + a.backdrop);
  assert.match(a.backdrop, /brightness/,
    'backdrop-filter 缺 brightness —— 说明卡片没吃 base.css「玻璃公共外观」主链，'
    + '只是自己写了一份 blur+saturate。实际：' + a.backdrop);

  /*
   * ② 反射：必须有 inset 高光，且外投影是卡片自己的紧凑值。
   *
   * 为什么要单独断言外投影：把卡片加进 base.css 主链后，主链的
   * `box-shadow:var(--shadow), inset…` 特异性 (0,2,1) 高于
   * components.css 的 `.identify-card` (0,1,0)，会把卡片的紧凑投影盖掉，
   * 换成给大面板用的 `0 24px 50px -24px`（浅色主题是
   * rgba(50,35,20,.45)）—— 悬浮小卡片会"底下漏光"。
   * 这个坑我实测踩过一次，所以这里既断言 inset 在、也断言外投影没被换掉。
   */
  assert.match(a.shadow, /inset/,
    'box-shadow 里没有 inset 高光 —— 卡片缺少玻璃厚度感，'
    + '和旁边 .np-sheet 不是一套材质。实际：' + a.shadow);
  assert.match(a.shadow, /0px 8px 24px -6px|0 8px 24px -6px/,
    '卡片的外投影被 base.css 主链的 --shadow 覆盖了（应该是 0 8px 24px -6px）。实际：' + a.shadow);
  assert.doesNotMatch(a.shadow, /0px 24px 50px -24px/,
    '外投影还是大面板的 --shadow（0 24px 50px -24px）—— 悬浮小卡片会漏光。实际：' + a.shadow);

  /*
   * ③ perf-low 必须彻底关掉。
   *
   * 判据是 `none` 而不是「不等于高画质那份」：低配档省的是合成器开销，
   * 只要还挂着任何 backdrop-filter（哪怕只有 blur(1px)）就还在采样全屏。
   */
  assert.equal(r.low.backdrop, 'none',
    'perf-low 下识曲卡还挂着 backdrop-filter（实际：「' + r.low.backdrop + '」）—— '
    + '低配机不该为一张确认卡付全屏模糊的代价');
  assert.equal(r.low.transition, '0s',
    'perf-low 下识曲卡还有过渡动画（实际：' + r.low.transition + '）');

  /*
   * ③-b 收起态必须**彻底没有投影**。
   *
   * 这不是"顺手多测一条"：卡片收起时只是位移 28px + opacity 0，
   * 元素仍在最上层。投影留着的话，浅色主题下就是卡片位置上一条
   * 突兀的灰带 —— 用户会看到"这里明明没东西，怎么有块阴影"。
   * `.np-sheet` 也踩过同一个坑（它收起时显式 box-shadow:none）。
   *
   * 变异方向：把 `html .identify-card:not(.on){box-shadow:none}` 删掉
   * 或降回 `.identify-card:not(.on)`（会输给主链），这条必须红。
   */
  assert.equal(r.collapsed.shadow, 'none',
    '卡片收起态还有投影（实际：「' + r.collapsed.shadow + '」）—— '
    + '浅色主题下会在原位置留下一条灰带，看起来像"卡还在"');

  /*
   * ④ lg-off（玻璃强度拉到 0）：模糊可以留，但折射变量必须清掉 ——
   * 留着的话 SVG 滤镜继续参与合成，用户选了"最省"却在白烧性能。
   */
  assert.equal(r.off.lens, '',
    'lg-off 下 --lg-lens 没被清掉（实际：「' + r.off.lens + '」）—— '
    + 'SVG 滤镜仍在参与合成，与"玻璃强度 0 = 最省"的承诺矛盾');
  assert.equal(r.off.backdrop, 'none',
    'lg-off 下识曲卡还挂着 backdrop-filter（实际：「' + r.off.backdrop + '」）');
});
