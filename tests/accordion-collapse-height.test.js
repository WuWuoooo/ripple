/*
 * 设置项手风琴「收起后高度必须精确归零」的真浏览器护栏（1.5.0 第三轮实测）。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 用户第三次反馈同一个位置的问题：
 *
 *   「手风琴收起还是有问题 收起后下方会比原先多一点空白位置
 *     并且收起到最后时内容会卡一下再收回去」
 *
 * 前两轮我都改了 JS 时序（延后清空 → 保留结构 → visibility:hidden），
 * 每次都以为修好了，因为它「看起来没了」。这一轮用真浏览器逐帧量高度才发现
 * 两个症状是**同一个 CSS 根因**：
 *
 *   .acc-slot 的 `grid-template-rows:0fr` 里，`0fr` 的 flex 轨道最小尺寸是
 *   **auto（min-content）**。而 `.acc-demo` 自己有纵向 padding
 *   （玻璃 6+4、歌词 4+2、其余 6、密度 2）—— padding 不受 `min-height:0`
 *   约束，因为 min-height 压的是内容盒，压不掉 border-box 里的 padding。
 *
 *   于是收起后高度卡在 padding 那一档。真 App（411×914）实测：
 *       glassBlur 10px / animSpeed 6px / compactList 2px / lyricSize 6px / lyricOffset 6px
 *   ← 这就是「下方多出一点空白」。
 *
 *   而这截残留高度顺带制造了第二个症状：高度过渡在 t≈180ms 就撞到 10px 下限，
 *   然后**冻在那里 390ms**（实测 h=10 连 22 帧不变），直到 visibility:hidden
 *   才突然消失 —— 这就是「收起到最后卡一下再收回去」。
 *
 * 修法：`minmax(0,0fr)` ↔ `minmax(0,1fr)`。两端必须都带 minmax(0,...)，
 * 因为 grid-template-rows 只在**两端轨道结构相同**时才逐帧插值；
 * 一端 minmax(0,0fr)、一端裸 1fr 会退化成离散跳变（实测 0 → 76 一帧到位，
 * 等于没有展开动画）。
 *
 * ============================ 为什么源码断言抓不到 ============================
 *
 * tests/release-1.5.0.test.js 里已经有 `assert.match(cssBody, /minmax\(0,0fr\)/)`
 * 这类断言，但它只能防「有人把它改回去」。它防不住的是：
 *
 *   · CSS 写了 minmax(0,0fr)，但被别的规则（优先级更高的选择器、
 *     responsive.css 的断点、或 !important）覆盖掉 → 实际没生效；
 *   · 换了写法（比如改用 height:auto 过渡）而断言没跟着更新 → 假绿。
 *
 * 所以这个文件量的是**用户真正看到的几何结果**：真实 index.html、真实
 * app.js、真 Chrome，点开再点收，断言 `.acc-slot` 的
 * getBoundingClientRect().height 精确等于 0，且它与下一行之间的 gap 也等于 0。
 *
 * 这是一条会比源码断言更早变红的线 —— 也正是这一轮唯一能证明修好了的证据。
 *
 * ============================ 跑法与 skip ============================
 *
 * 跑法：node --test tests/accordion-collapse-height.test.js
 * 依赖：Chrome/Chromium（查找顺序与 real-browser-token.test.js 一致）。
 *       找不到时整体 skip 并打印显式告警（不静默）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/* ------------------------------------------------------------ Chrome 探测 */

function resolveChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  candidates.push('/opt/chrome/chrome-linux64/chrome');
  candidates.push('/usr/bin/google-chrome');
  candidates.push('/usr/bin/chromium');
  candidates.push('/usr/bin/chromium-browser');
  candidates.push('google-chrome', 'chromium', 'chromium-browser', 'chrome');
  for (const c of candidates) {
    if (!c) continue;
    if (c.includes(path.sep)) {
      if (fs.existsSync(c)) return c;
    } else {
      for (const d of (process.env.PATH || '').split(path.delimiter)) {
        if (!d) continue;
        const full = path.join(d, c);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return '';
}

const CHROME = resolveChrome();
const SKIP = !CHROME;
const IN_CI = !!(process.env.CI || process.env.GITHUB_ACTIONS);

if (process.env.CHROME_PATH && !CHROME) {
  throw new Error('CHROME_PATH 已设置但指向的不是可执行的 Chrome/Chromium：'
    + process.env.CHROME_PATH
    + '（CI 里这说明 workflow 装浏览器的步骤与这里不一致；'
    + ' 若确实要跳过，请取消 CHROME_PATH 并接受「跳过」告警）');
}
if (SKIP) {
  const msg = '⚠️ 跳过手风琴收起高度测试（收起留白/卡顿的唯一防线）：'
    + '找不到 Chrome/Chromium（可用 CHROME_PATH 指定）';
  console.error(IN_CI ? '::warning::' + msg : msg);
} else {
  console.error('手风琴几何测试将使用：' + CHROME);
}

/* ------------------------------------------------------------ 起真 App */

/**
 * 起 server.js + headless Chrome，加载真实 index.html，切到设置页。
 *
 * 用 server.js 而不是 file:// ：app.js 会去签 /ripple-token.js，
 * file:// 下拿不到令牌、走原生通道的分支也会报错，噪声太大。
 */
async function withApp(fn) {
  const srv = require(path.join(ROOT, 'server.js'));
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const port = srv.server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-acc-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=411,914',
    '--user-data-dir=' + path.join(dir, 'prof'), 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = '';
  const wsUrl = await new Promise((resolve, reject) => {
    chrome.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    setTimeout(() => reject(new Error('chrome 没起来：' + buf.slice(0, 400))), 25000);
  });
  const host = wsUrl.match(/ws:\/\/([^/]+)\//)[1];
  const list = await (await fetch('http://' + host + '/json/list')).json();
  const target = list.find((t) => t.type === 'page');
  const pw = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => pw.addEventListener('open', r));

  let id = 0;
  const pending = new Map();
  pw.addEventListener('message', (ev2) => {
    const m = JSON.parse(ev2.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    pw.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('页面 JS 抛错：' + JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    }
    return r.result.result.value;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });

  let ready = false;
  for (let i = 0; i < 200; i++) {
    await sleep(100);
    if (await ev('document.readyState').catch(() => '') === 'complete') { ready = true; break; }
  }
  assert.ok(ready, 'App 没加载完（document.readyState 一直是 loading）');
  await sleep(1200);

  /*
   * 装测量辅助。
   *
   * 「下一行」要跳过 slot 自己：slot 是 .set-row 的紧邻兄弟，
   * 所以 nextElementSibling 常常就是 slot 本身，必须一路跳过所有 .acc-slot。
   */
  await ev(`
    window.__ACC = {
      keys: ['glassBlur', 'animSpeed', 'compactList', 'lyricSize', 'lyricOffset'],
      slot(k) { return document.querySelector('.acc-slot[data-acc-for="' + k + '"]'); },
      host(k) { return document.querySelector('[data-set="' + k + '"]').closest('.set-row'); },
      nextRow(k) {
        let n = this.host(k).nextElementSibling;
        while (n && n.classList.contains('acc-slot')) n = n.nextElementSibling;
        return n;
      },
      /** host 底边到下一行顶边的距离 —— 用户嘴里「多出来的空白」就是它 */
      gap(k) {
        const h = this.host(k); const n = this.nextRow(k);
        if (!n) return null;
        return +(n.getBoundingClientRect().top - h.getBoundingClientRect().bottom).toFixed(2);
      },
      measure(k) {
        const s = this.slot(k);
        if (!s) return { noSlot: true };
        const cs = getComputedStyle(s);
        return {
          h: +s.getBoundingClientRect().height.toFixed(2),
          rows: cs.gridTemplateRows,
          open: s.classList.contains('open'),
          gap: this.gap(k),
        };
      },
      isOpen(k) { const s = this.slot(k); return !!(s && s.classList.contains('open')); },

      /*
       * ===== 等「这段过渡真的跑完」（1.6.0 修本文件反复翻红）=====
       *
       * 本文件原来处处是 「await sleep(N)」 猜时长，实测有三个坑，全都不是产品问题：
       *
       *   ① **点击时监听器还没挂上**。「bindEvents()」 在 boot() 里，而 boot 是
       *      DOMContentLoaded 之后跑的 async 函数，前面还 「await Store.restoreLocal()」。
       *      负载高时 readyState=complete 之后再等 1.2s 仍可能没到 bindEvents，
       *      那次 click 打在一个**没有监听器**的 <a> 上，什么都没发生 ——
       *      报错是「没能切到设置页（home !== settings）」。
       *   ② **展开过程有两个平台期**。实测真读数（411×914，glassBlur）：
       *        t=0/150  h=0   busy=true      ← 强制回流那段，高度还没开始长
       *        t=300~750 h=127.81 busy=false  ← 中间平台，持续 600ms
       *        t=900+    h=132                ← 真正的内容高度
       *      所以「连续两帧高度不变」也不够 —— 会停在 127.81 那个平台上。
       *   ③ **收起刚开始时高度还是满值**。点收起后头 100ms 内高度仍 ≈132，
       *      以「高度稳定」为条件会立刻返回 132，于是报「收起后仍占 132px」——
       *      本文件最近两次翻红就是这一条，看起来像严重的布局 bug，其实只是
       *      在过渡的第 0ms 读了数。
       *
       * 正确的等待信号**产品自己就有**：「.acc-busy」。accExpand / accCollapse
       * 都是同步 add('acc-busy')，并在 「accDurMs() + 40」 毫秒后摘掉；CSS 里
       * 「.acc-slot.acc-busy{will-change:grid-template-rows}」 说明它就是这个语义。
       * 「busy 摘掉 + 之后连续若干帧高度不再变」= 这段过渡确实结束了，与机器忙闲无关。
       *
       * 判据本身一个字没放宽：等完之后仍然断言「展开 > 20px」「收起 = 0px」，
       * 所以「预览展不开」「收起留 10px」这两类真缺陷照样红。
       */
      waitIdle(k, opts) {
        const o = opts || {};
        const maxMs = o.timeout || 8000;
        const quiet = o.quiet || 12;   /* ≈200ms 高度不变才算稳 */
        const self = this;
        return new Promise(function (res) {
          const s = self.slot(k);
          if (!s) return res(-1);
          const t0 = performance.now();
          let last = NaN;
          let same = 0;
          function tick() {
            const h = +s.getBoundingClientRect().height.toFixed(2);
            const busy = s.classList.contains('acc-busy');
            if (!busy && Math.abs(h - last) < 0.01) same++; else same = 0;
            last = h;
            /* 超时也返回当前值：让调用方按原判据断言，而不是卡死报「超时」 */
            if (same >= quiet || performance.now() - t0 > maxMs) return res(h);
            requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });
      },
    };
    1
  `);

  /*
   * ===== 1.6.0：固定 sleep 换成「等到条件成立」=====
   *
   * 本文件原来全是 `await sleep(N)` 猜时长。在本机全量并发跑时实测翻红过两次，
   * 两次都不是产品问题，都是**猜的时间不够**：
   *
   *   ① 「没能切到设置页（home !== settings）」—— 点击那一刻导航监听还没挂上。
   *      `bindEvents()` 在 boot() 里，而 boot 是 DOMContentLoaded 后跑的
   *      async 函数，前面还 `await Store.restoreLocal()`。负载高时
   *      readyState=complete 之后再等 1200ms 仍然可能没到 bindEvents，
   *      于是那个 click 打在一个**还没有监听器**的 <a> 上，什么都不发生。
   *   ② 「展开后高度只有 7.89px」—— 展开过渡（--dur-l=520ms）在负载下被拉长，
   *      900ms 后量到的是**过渡中间值**，不是终点。
   *
   * 猜时间必然要么不够（假红）要么浪费（每次都多等）。这里改成轮询真实状态：
   * 条件成立立刻往下走，超时才放弃。**关键是不能把判据也放宽** ——
   * 超时之后仍然走原来的断言，所以「预览真的展不开」「收起真的留 10px」
   * 这两类产品缺陷照样红，只是不再因为机器忙而红。
   *
   * 导航这一处用「点一次、等 200ms、看结果，最多 40 次」而不是单纯轮询：
   * 监听器没挂上时点击是**空操作**，只轮询状态永远不会成立，必须重试点击。
   * go() 在已经处于目标页时会提前 return，重复点击无副作用。
   */
  const pageOf = `(document.querySelector('.page.on') || {}).dataset
    ? document.querySelector('.page.on').dataset.page : ''`;

  let pageOk = false;
  for (let i = 0; i < 40; i++) {
    await ev(`(function () {
      const a = [].slice.call(document.querySelectorAll('[data-nav]'))
        .filter(function (x) { return x.dataset.nav === 'settings'; })[0];
      if (a) a.click();
    })(); 1`);
    await sleep(200);
    if (await ev(pageOf) === 'settings') { pageOk = true; break; }
  }
  assert.equal(await ev(pageOf), 'settings',
    '没能切到设置页（手风琴都在那一页里）—— 已重试点击 40 次，导航监听可能没挂上');
  assert.ok(pageOk, '导航最终到了设置页，但过程与预期不符');

  /*
   * 等到「这一项的过渡真的跑完」为止 —— 判据在页面内的 __ACC.waitIdle 里，
   * 用的是产品自己的 .acc-busy 标记（参见那里的长注释）。
   *
   * 这里只做 Node 侧的超时兜底：页面若因故没返回（Chrome 卡住），
   * 不能让整条用例挂死，超时就返回最后一个读数、让原判据去红/绿。
   */
  const waitSettled = async (k, opts) => {
    const p = ev(`__ACC.waitIdle(${JSON.stringify(k)}, ${JSON.stringify(opts || {})})`);
    const guard = new Promise((r) => setTimeout(() => r('__timeout__'), 15000));
    const v = await Promise.race([p, guard]);
    if (v === '__timeout__') return await ev(`__ACC.H(${JSON.stringify(k)})`).catch(() => -1);
    return v;
  };

  try {
    await fn({ ev, sleep, waitSettled });
  } finally {
    try { chrome.kill(); } catch (e) { /* 已经退了 */ }
    try { srv.server.close(); } catch (e) { /* 同上 */ }
  }
}

/* ------------------------------------------------------------ 断言 */

test('手风琴收起后高度必须精确归零（量真几何，不看源码）',
  { skip: SKIP ? ('本机没有 ' + CHROME) : false }, async () => {
    await withApp(async ({ ev, sleep, waitSettled }) => {
      const keys = await ev('window.__ACC.keys');
      assert.equal(keys.length, 5, '五项手风琴都要覆盖');

      const bad = [];
      for (const k of keys) {
        /*
         * 先归位到收起态（前一项的展开状态会互相干扰 —— 手风琴同一时刻只开一块）。
         * slot 在**第一次展开之前根本不存在**，所以这里先点开一次把结构建出来。
         *
         * 等待交给 __ACC.waitIdle（用产品自己的 .acc-busy 标记），
         * 理由见那里与 withApp 的长注释。判据本身一个字没改。
         */
        const settle = () => waitSettled(k);

        if (!(await ev(`!!__ACC.slot('${k}')`))) {
          await ev(`__ACC.host('${k}').click(); 1`);
          await settle();
        }
        if (await ev(`__ACC.isOpen('${k}')`)) {
          await ev(`__ACC.host('${k}').click(); 1`);
          await settle();
        }

        /* 正式展开 */
        await ev(`__ACC.host('${k}').click(); 1`);
        await settle();
        const opened = await ev(`__ACC.measure('${k}')`);
        assert.ok(opened.h > 20,
          `[${k}] 展开后高度只有 ${opened.h}px —— 预览没真的展开，后面的收起断言就没有意义`);

        /* 收起，等过渡彻底跑完 */
        await ev(`__ACC.host('${k}').click(); 1`);
        await settle();
        const closed = await ev(`__ACC.measure('${k}')`);

        if (Math.abs(closed.h) > 0.5) {
          bad.push(`[${k}] 收起后仍占 ${closed.h}px（下一行被顶下去 ${closed.gap}px）`);
        }
        if (closed.gap !== null && Math.abs(closed.gap) > 0.5) {
          bad.push(`[${k}] 收起后与下一行之间有 ${closed.gap}px 空白`);
        }
      }

      assert.deepEqual(bad, [],
        '手风琴收起后必须精确归零 —— 以下是实测到没归零的项：\n  ' + bad.join('\n  '));
    });
  });

/*
 * 第二条：收拢过程不能中途冻住。
 *
 * 这是用户说的「收起到最后卡一下再收回去」的直接可测形态。
 * 上一轮留下 10px 残留时，逐帧采样会出现「h 连续 20+ 帧完全不变、随后一帧跳到 0」——
 * 也就是 animation 到不了终点、最后靠 visibility:hidden 硬切。
 *
 * 判据：从第一次高度下降算起，**不得出现连续 8 帧（约 130ms）高度不变的平台，
 * 除非那个高度已经是 0**。真的冻结是因为撞到了 min-content 下限，正常缓动
 * 在接近终点时每帧变化虽小，但不会连续 8 帧完全相等。
 */
test('手风琴收拢过程中不能中途冻住（撞 min-content 下限的形态）',
  { skip: SKIP ? ('本机没有 ' + CHROME) : false }, async (t) => {
    await withApp(async ({ ev, sleep, waitSettled }) => {
      const k = 'glassBlur';
      const settle = () => waitSettled(k);
      if (!(await ev(`!!__ACC.slot('${k}')`))) {
        await ev(`__ACC.host('${k}').click(); 1`);
        await settle();
      }
      if (await ev(`__ACC.isOpen('${k}')`)) {
        await ev(`__ACC.host('${k}').click(); 1`);
        await settle();
      }
      await ev(`__ACC.host('${k}').click(); 1`);
      await settle();

      /*
       * 逐帧采样收拢全过程。
       *
       * ⚠️ 点击和采样必须在**同一次 evaluate** 里发起。
       * 分成两次调用的话，从点击到采样开始之间隔着一次 CDP 往返（实测几十 ms），
       * 过渡（--dur-l = 520ms）已经跑掉一截、甚至跑完了 ——
       * 采样到的第一帧就已经是终点，检测「中途冻住」自然无从谈起。
       * 第一次实现就踩了这个坑，报的是「收起后高度根本没变化」。
       */
      const sampleCollapse = () => ev(`new Promise(function (res) {
        var s = __ACC.slot('${k}');
        var out = [];
        var t0 = performance.now();
        function tick() {
          out.push([Math.round(performance.now() - t0),
                    +s.getBoundingClientRect().height.toFixed(2)]);
          if (performance.now() - t0 < 1200) requestAnimationFrame(tick);
          else res(out);
        }
        /* 先起采样，同一帧内再点收起，保证拿到第 0 帧 */
        __ACC.host('${k}').click();
        tick();
      })`);

      /*
       * ===== 1.5.2 审查 T-7：「rAF 没跑」不能一律判产品红 =====
       *
       * 上一版这里只有一句：
       *     assert.ok(tr.length > 5, '收拢过程没采到帧（rAF 没跑？）')
       * 而「没采到帧」有两种完全不同的成因，它们的处置方式相反：
       *
       *   ① **环境**：机器负载高 / headless 被节流 → rAF 根本没怎么触发。
       *      这不是产品问题，判红只是在报「CI 机器忙」。组长实测：独占机器
       *      跑全量 555/0/0 全绿；5 个进程并行读文件时同一命令 exit=1，
       *      唯一失败就是这一条。单跑又 2/2 绿。
       *
       *   ② **产品**：rAF 正常在跑，但 `.acc-slot` 的高度过渡本身没在动
       *      （撞 min-content 下限、或者过渡压根没挂上）。这才是这条用例
       *      真正要抓的东西，必须判红。
       *
       * 两者的区别可以**直接量出来**：另起一个独立的 rAF 计数器，
       * 在同样的时长里数它跑了多少帧。
       *   · 独立计数器也几乎没帧 → 环境问题 → 重试一次，仍不行就 skip
       *     并打显式告警（不静默）；
       *   · 独立计数器跑得很欢、但高度采样没帧 → 产品问题 → 判红。
       *
       * 重试一次是必要的：偶发抖动（GC、一次 Chrome 的 compositor 换档）
       * 不该让整条用例翻成 skip —— 那等于把「本可以跑」退化成「跑不了」。
       */
      const rafAlive = async () => ev(`new Promise(function (res) {
        var n = 0;
        var t0 = performance.now();
        function tick() {
          n++;
          if (performance.now() - t0 < 700) requestAnimationFrame(tick);
          else res(n);
        }
        requestAnimationFrame(tick);
      })`);

      const sample = async () => {
        /* 每次重测都要把槽位收回展开态，否则「收拢」没有可下降的高度 */
        if (!(await ev(`__ACC.isOpen('${k}')`))) {
          await ev(`__ACC.host('${k}').click(); 1`);
          /* 等展开过渡真的跑完再采「收拢」—— 否则采到的是展开过程本身 */
          await settle();
        }
        const out = await sampleCollapse();
        await sleep(200);
        return out;
      };

      let tr = await sampleCollapse();
      await sleep(200);
      let alive = null;
      if (!Array.isArray(tr) || tr.length <= 5) {
        /*
         * 采不到帧：先问「这个环境里 rAF 到底跑不跑」。判据是独立的计数器，
         * 不依赖被测元素 —— 否则「元素没动」和「rAF 没跑」会被混成同一个观测。
         */
        tr = await sample();
        alive = await rafAlive();
        await sleep(100);
      }

      /*
       * 独立计数器在 700ms 里连 6 帧都没有（≈114ms/帧，60fps 本该有 40+ 帧）
       * → 这是环境被节流，不是产品的锅。skip 但必须**显式告警**：
       * 静默 skip 正是 N-8 那道闸要防的失败模式（skip 数会把它拦下来，
       * run.sh 默认 RIPPLE_MAX_SKIP=0，所以 CI 上仍然会红 —— 那是**刻意**的：
       * 环境不可用也要被人看见，只是不该伪装成产品回归）。
       */
      if (!Array.isArray(tr) || tr.length <= 5) {
        if (typeof alive === 'number' && alive < 6) {
          const msg = '⚠️ 跳过「收拢不能中途冻住」：本机 rAF 被节流'
            + '（700ms 仅 ' + alive + ' 帧），无法区分环境抖动与产品冻结';
          console.error((process.env.CI || process.env.GITHUB_ACTIONS) ? '::warning::' + msg : msg);
          t.skip(msg);
          return;
        }
        /*
         * rAF 明明在跑（≥6 帧/700ms），高度却采不到帧 → 过渡真的没动。
         * 这必须是**红**，不是 skip。
         */
        assert.fail('rAF 正常（同机 700ms 跑了 ' + alive + ' 帧），但收拢过程采不到高度帧'
          + '（实得 ' + (Array.isArray(tr) ? tr.length : 'null') + ' 个样本）'
          + ' —— 这不是环境问题：高度过渡真的没在跑。'
          + '检查 .acc-slot 的 grid-template-rows 是否用了 minmax(0,0fr)/minmax(0,1fr)');
      }

      /*
       * 起点 = 采样序列里的最大高度（也就是展开态）。
       * 不用 tr[0]：上面那一次 click 和第一帧之间仍可能有半帧误差。
       */
      const peak = Math.max.apply(null, tr.map((f) => f[1]));
      assert.ok(peak > 20, '采样里的最大高度只有 ' + peak + 'px —— 展开态没建起来，这条测试无效');
      const start = tr.findIndex((f) => f[1] < peak - 0.5);
      assert.ok(start >= 0, '收拢过程中高度从没下降过 —— 过渡没跑，这条测试无效');
      const seg = tr.slice(start);

      let run = 0;
      let worst = { frames: 0, h: 0, t: 0 };
      for (let i = 1; i < seg.length; i++) {
        const dh = Math.abs(seg[i][1] - seg[i - 1][1]);
        /* 停在 0 是正常的（过渡已经结束）；停在非零高度才是「冻住」 */
        if (dh < 0.05 && seg[i][1] > 0.5) {
          run++;
          if (run > worst.frames) worst = { frames: run, h: seg[i][1], t: seg[i][0] };
        } else {
          run = 0;
        }
      }

      assert.ok(worst.frames < 8,
        '收拢到 ' + worst.h + 'px 时冻住了 ' + worst.frames + ' 帧（t≈' + worst.t + 'ms）'
        + ' —— 这就是撞到 min-content 下限、animation 到不了终点、'
        + '最后靠 visibility:hidden 硬切的表现。'
        + '修法是 .acc-slot 用 minmax(0,0fr)/minmax(0,1fr)，别用裸 0fr。'
        + '\n逐帧：' + seg.map((f) => f[1]).join(' '));
    });
  });
