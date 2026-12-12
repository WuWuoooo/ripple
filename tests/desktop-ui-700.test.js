/*
 * 桌面 UI 冒烟测试：在真 Chrome 里量 700×480 的几何关系。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.4.5 之后收到第三方报告，指出「窗口拖到 700×480 时 hero 标题压进封面」。
 * 维护者第一次复核时只测了「冷启动就在 700」，rail 自动走 mini，不压字，
 * 于是判成「不复现」。报告作者反过来指出根因：**rail 形态只在启动时
 * 按宽度判定一次，之后窗口缩放不重算；且 full 会持久化。**
 *
 * 这一轮用 Chromium 实测复现了三条路径（1180→700 / 点过展开后缩窄 /
 * 700 冷启动但存档 full），三条全部压字。也就是说：
 *
 *   **「冷启动测不出来」从来不等于「问题不存在」。**
 *
 * 之前的 422 个用例全部在协议层，桌面 UI 层零覆盖 —— 所以这类问题
 * 只能靠人肉装包发现。本文件补的正是这个洞：
 *
 *   ① 真浏览器、真 index.html、真 server.js；
 *   ② 用 CDP 改视口宽度，量 `.hero` 里标题与封面的**几何关系**；
 *   ③ 断言「不重叠」，而不是断言「某个 CSS 规则存在」。
 *
 * 为什么是几何断言而不是源码断言：
 * 源码断言（tests/release-1.4.6.test.js 那套）能防「有人删了这行代码」，
 * 但防不住「CSS 写了却因为优先级/断点没生效」。几何断言量的是**用户
 * 真正看到的结果**，两者互补。
 *
 * ============================ 跑法与 skip ============================
 *
 * 跑法：node --test tests/desktop-ui-700.test.js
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
    + process.env.CHROME_PATH);
}
if (SKIP) {
  const msg = '⚠️ 跳过桌面 UI 几何测试（700×480 压字的唯一防线）：找不到 Chrome/Chromium'
    + '（可用 CHROME_PATH 指定）';
  console.error(IN_CI ? '::warning::' + msg : msg);
}

/* ------------------------------------------------------------ 工具 */

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      [path.join(ROOT, 'server.js'), String(port), '--data-dir', dataDir],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = (d) => {
      out += d.toString();
      if (out.includes(String(port))) resolve({ child });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error('server.js 提前退出 code=' + code
      + ' 输出：' + out.slice(0, 600))));
    setTimeout(() => reject(new Error('server.js 8 秒内没起来：' + out.slice(0, 600))), 8000);
  });
}

/** 起 headless Chrome 并连 CDP，返回一堆操作句柄 */
async function openChrome(profileDir) {
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=1180,760',
    '--user-data-dir=' + profileDir, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = '';
  const wsUrl = await new Promise((resolve, reject) => {
    chrome.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    chrome.on('exit', (c) => reject(new Error('chrome 提前退出 code=' + c)));
    setTimeout(() => reject(new Error('chrome 没起来：' + buf.slice(0, 400))), 25000);
  });

  const host = wsUrl.match(/ws:\/\/([^/]+)\//)[1];
  const list = await (await fetch('http://' + host + '/json/list')).json();
  const target = list.find((t) => t.type === 'page');
  const pw = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => pw.addEventListener('open', r));

  let id = 0;
  const pending = new Map();
  pw.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  const send = (method, params) => new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    pw.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr, awaitPromise: true, returnByValue: true,
    });
    if (r.result && r.result.exceptionDetails) {
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    }
    return r.result.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');

  return {
    chrome, send, ev,
    async setSize(w, h) {
      await send('Emulation.setDeviceMetricsOverride',
        { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 900));
    },
    /**
     * 等到「界面真的就绪」而不是死等一个毫秒数。
     *
     * 审查 L-3：原来三处都是 `setTimeout(4500)` 之后直接断言。
     * 并发跑全量时 Chrome 抢不到 CPU，4.5s 过去了页面可能还没把
     * data-rail 算出来 → rail 读到 '(unset)' → 偶发红。单跑永远绿，
     * 因为资源充足。死等时长是治不住的（机器越慢越久），必须改判据。
     *
     * 就绪判据取三件事同时成立：
     *   ① document.readyState === 'complete'
     *   ② data-rail 已经有值（启动判定跑过了）
     *   ③ .rail 的实际宽度 > 0（CSS 变量已生效，不是 0 宽）
     * 轮询而不是 sleep；超时后返回最后一次结果，让断言自己去报。
     */
    async waitReady(maxMs, until) {
      const limit = maxMs || 20000;
      const t0 = Date.now();
      let last = null;
      let lastError = null;
      while (Date.now() - t0 < limit) {
        /*
         * 探测脚本必须对「还没有文档」这种中间态免疫（CI 实测踩到的真 bug）。
         *
         * Page.navigate 之后旧文档已卸载、新文档还没提交的那段时间里，
         * document.documentElement 是 **null** —— 直接读 .dataset 会抛
         * TypeError，而 ev() 把页面异常转成 throw，于是整个 waitReady
         * 在第一轮就炸掉，20 秒轮询形同虚设。
         *
         * 本地从没复现：本机导航毫秒级完成，轮询第一下已经拿到新文档；
         * CI runner 上首帧要慢得多，正好撞进这个窗口。这也是「本地绿、CI 红」
         * 的典型形态 —— 判据本身没错，是它没考虑自己会在导航中途被调用。
         */
        last = await ev(`(function(){
          var r = document.documentElement;
          if (!r) return { readyState: 'no-document', rail: '', railW: 0, hasHero: false };
          var rail = document.querySelector('.rail');
          var w = rail ? Math.round(rail.getBoundingClientRect().width) : 0;
          return {
            readyState: document.readyState,
            rail: r.dataset.rail || '',
            railW: w,
            hasHero: !!document.querySelector('.hero'),
          };
        })()`).catch((e) => {
          /*
           * 第二层保险：导航换文档的瞬间还可能遇到「执行上下文已被销毁」
           * （Execution context was destroyed），这同样是中间态而不是失败。
           * 轮询的本意就是「等到能问出结果为止」，所以这里吞掉继续轮询；
           * 真正 20 秒都问不出来，最后返回的 last 会让调用方的断言报出
           * 完整原因（见下面那条 assert 的提示语）。
           */
          lastError = e;
          return { readyState: 'eval-failed', rail: '', railW: 0, hasHero: false };
        });
        if (last && last.readyState === 'complete' && last.rail && last.railW > 0
            && last.hasHero && (!until || until(last))) {
          return last;
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      /* 超时：把最后一次的页面异常带上，否则只看到 railW=0 无从判断是「慢」还是「炸了」 */
      if (lastError) last.lastError = String(lastError.message || lastError).slice(0, 300);
      return last;
    },
    close() {
      try { chrome.kill('SIGKILL'); } catch (e) {}
    },
  };
}

/**
 * 量 hero 里「标题」与「封面」的几何关系。
 *
 * 判据选的是**矩形是否相交**，而不是比较左右边界数值 —— 因为标题可能是
 * 多行的，比 right 会漏掉「最后一行比第一行短」这种情况。用交错判断
 * （水平有交叠 且 垂直也有交叠）才是「视觉上真的压住了」。
 */
const MEASURE = `(function(){
  var hero = document.querySelector('.hero');
  if (!hero) return { error: 'no .hero' };
  var title = hero.querySelector('h2');
  var art = hero.querySelector('.hero-art') || hero.querySelector('.art');
  if (!title || !art) return { error: 'no title or art', hasTitle: !!title, hasArt: !!art };

  var t = title.getBoundingClientRect();
  var a = art.getBoundingClientRect();

  /* 两个矩形是否相交（留 1px 容差，避免边界刚好贴合被判成重叠） */
  var overlapX = t.right > a.left + 1 && t.left < a.right - 1;
  var overlapY = t.bottom > a.top + 1 && t.top < a.bottom - 1;

  return {
    vw: window.innerWidth,
    vh: window.innerHeight,
    rail: document.documentElement.dataset.rail || '(unset)',
    railW: Math.round((document.querySelector('.rail') || { getBoundingClientRect: function(){return {width:0};} }).getBoundingClientRect().width),
    title: { l: Math.round(t.left), r: Math.round(t.right), t: Math.round(t.top), b: Math.round(t.bottom) },
    art:   { l: Math.round(a.left), r: Math.round(a.right), t: Math.round(a.top), b: Math.round(a.bottom) },
    overlaps: overlapX && overlapY,
    /* 标题是否超出 hero 自身的可视区（被裁掉） */
    titleClipedByHero: (function(){
      var h = hero.getBoundingClientRect();
      return t.right > h.right - 1 || t.bottom > h.bottom - 1;
    })(),
  };
})()`;

/* ------------------------------------------------------------ 测试 */

test('700×480：从宽窗拖窄后，hero 标题不得压住封面', { skip: SKIP }, async () => {
  /*
   * 这是 1.4.5 报告里的主场景，也是维护者第一次复核漏掉的那条。
   * 修法：rail 跟随宽度（matchMedia 1180）+ hero 文本容器让位（padding-right）。
   */
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui-c-'));
  const srv = await startServer(port, dataDir);
  const br = await openChrome(profile);
  try {
    await br.setSize(1180, 760);
    await br.send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    /* L-3：轮询到界面真的就绪，不再死等 4500ms */
    const rdy = await br.waitReady(20000);
    assert.ok(rdy && rdy.rail && rdy.railW > 0,
      '界面 20 秒内没就绪（rail 仍是 unset 或 0 宽）：' + JSON.stringify(rdy));

    /* 先确认宽窗下是 full（否则后面「拖窄」这一步就没有意义了） */
    const wide = await br.ev(MEASURE);
    assert.equal(wide.error, undefined, '宽窗下量不到 hero：' + JSON.stringify(wide));
    assert.equal(wide.rail, 'full', '1180 宽窗启动时 rail 应当是 full');
    assert.equal(wide.overlaps, false, '宽窗下不该重叠（基准）：' + JSON.stringify(wide));

    /* 拖到 700 */
    await br.setSize(700, 480);
    const narrow = await br.ev(MEASURE);

    assert.equal(narrow.vw, 700, '视口宽度应当是 700');
    /*
     * 核心断言：不重叠。
     * 失败信息里带上两块的坐标，让人一眼看出差了多少像素 ——
     * 只写 "expected false actual true" 对排查毫无帮助。
     */
    assert.equal(narrow.overlaps, false,
      '700×480 下标题压住了封面：'
      + `标题 right=${narrow.title.r} bottom=${narrow.title.b}，`
      + `封面 left=${narrow.art.l} top=${narrow.art.t}，rail=${narrow.rail}(${narrow.railW}px)`);
    assert.equal(narrow.titleClipedByHero, false,
      '700×480 下标题被 hero 自身裁掉了：' + JSON.stringify(narrow));
  } finally {
    br.close();
    try { srv.child.kill('SIGKILL'); } catch (e) {}
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('700×480：用户手动展开 rail 后，标题仍不得压住封面', { skip: SKIP }, async () => {
  /*
   * 这条是「只靠 rail 自动跟随」修不干净的部分：
   * 用户在宽屏主动展开过导航后，manual 标记落盘，窄窗里 rail 保持 full
   * 是**他的意愿**，不该被系统抢走。但标题压字跟"导航宽不宽"无关，
   * 是 hero 内部两个元素的几何问题 —— 所以必须由 CSS 让位来兜底。
   *
   * 如果这条红了、上一条绿了，说明 padding-right 让位没生效
   * （或者被别的断点覆盖了）。
   */
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui2-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui2-c-'));
  const srv = await startServer(port, dataDir);
  const br = await openChrome(profile);
  try {
    await br.setSize(700, 480);
    await br.send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    /* L-3：轮询到界面真的就绪，不再死等 4500ms */
    const rdy = await br.waitReady(20000);
    assert.ok(rdy && rdy.rail && rdy.railW > 0,
      '界面 20 秒内没就绪（rail 仍是 unset 或 0 宽）：' + JSON.stringify(rdy));

    /* 强制 full：模拟「用户在宽屏展开过、标记已落盘」的状态 */
    const forced = await br.ev(`(function(){
      document.documentElement.dataset.rail = 'full';
      localStorage.setItem('ripple.rail.v1', 'full');
      localStorage.setItem('ripple.rail.manual', '1');
      /* 触发一次重排，让 CSS 按 data-rail 重新算 */
      void document.documentElement.offsetWidth;
      return document.documentElement.dataset.rail;
    })()`);
    assert.equal(forced, 'full', '应当能强制成 full');
    /*
     * 改 data-rail 只改了 CSS 自定义属性，.rail 的 width:var(--rail-w)
     * 要等下一次样式重算才生效。所以**轮询等宽度真的到位**，而不是
     * 死等一个固定毫秒数：首跑时 700ms 曾不够（冷启动 + 字体加载拖慢了
     * 重排），断言拿到 68px 报红 —— 那是测试的时序问题，不是产品问题。
     * 超时后用最后测到的值去断言，真实的失败仍然会被报出来。
     */
    let railW = 0;
    for (let i = 0; i < 20; i++) {
      railW = await br.ev(`Math.round((document.querySelector('.rail')||{getBoundingClientRect:function(){return{width:0};}}).getBoundingClientRect().width)`);
      if (railW > 100) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(railW > 100, 'full 形态下 rail 宽度应当明显大于 mini（等了约 3s）：' + railW);

    const m = await br.ev(MEASURE);
    assert.equal(m.rail, 'full', 'rail 应当仍是 full（模拟用户手动选择）');
    assert.equal(m.overlaps, false,
      '手动 full + 700×480 下标题压住了封面（说明 CSS 让位没兜住）：'
      + `标题 right=${m.title.r}，封面 left=${m.art.l}`);

    /*
     * 只断言「不重叠」不够 —— 做变异测试时把两条 .hero-txt{padding-right}
     * 全删掉，测试依然全绿：因为 rail 跟随已经让 hero 整体变宽，
     * 光靠布局就躲开了。也就是说「不重叠」这条断言当时是被 rail 修复
     * 顺带满足的，**没真正测到 padding-right 这道第二防线**。
     *
     * 所以这里显式断言：文本容器确实保留了给封面的留白。
     * 这才是「用户手动选 full 之后、窄窗里仍然不压字」的那道墙。
     */
    const pad = await br.ev(`(function(){
      var t = document.querySelector('.hero-txt');
      return t ? getComputedStyle(t).paddingRight : '';
    })()`);
    const padPx = parseFloat(pad);
    assert.ok(padPx >= 100,
      '700 宽下 .hero-txt 必须给封面留出至少 100px（实测应为 120~150px），'
      + `当前是 ${pad}`);
  } finally {
    br.close();
    try { srv.child.kill('SIGKILL'); } catch (e) {}
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('rail 跟随：没手动选过时，拖宽拖窄必须真的改变形态', { skip: SKIP }, async () => {
  /*
   * 这条防的是「监听装上了但没生效」——源码断言只能证明那行代码在，
   * 证明不了 matchMedia 的回调真的被浏览器调到了。
   */
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui3-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-ui3-c-'));
  const srv = await startServer(port, dataDir);
  const br = await openChrome(profile);
  try {
    await br.setSize(1180, 760);
    await br.send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    /* L-3：轮询到界面真的就绪，不再死等 4500ms */
    const rdy = await br.waitReady(20000);
    assert.ok(rdy && rdy.rail && rdy.railW > 0,
      '界面 20 秒内没就绪（rail 仍是 unset 或 0 宽）：' + JSON.stringify(rdy));

    const mode = () => br.ev(`(document.documentElement.dataset.rail || '(unset)')`);

    /*
     * ===== 1.6.0：固定等待改成「等到形态真的变」=====
     *
     * 本用例原来在 setSize 之后再 `setTimeout(400)` 就断言 —— 而 setSize
     * 自己内部已经固定等 900ms。全量并发跑时（本机实测 20:02 那轮）仍然红过：
     * `Emulation.setDeviceMetricsOverride` 之后，matchMedia 的回调要等浏览器
     * 重新算一趟布局才触发，负载高时 1300ms 加起来也不够，读到的是旧形态。
     *
     * 判据本身没错（它要测的正是「形态有没有跟着变」），错的是**用时间猜**。
     * 所以改成轮询到目标形态为止；超时后返回最后一次读数，让下面原来的
     * 断言去红 —— 这样「监听真的没生效」依然会被抓出来，
     * 只是不再因为机器慢而误报。
     *
     * 注意断言一个字没放宽：仍然是 `assert.equal(mode, 'mini')`。
     */
    const waitMode = async (want, ms) => {
      const limit = ms || 8000;
      const t0 = Date.now();
      let last = await mode();
      while (Date.now() - t0 < limit) {
        if (last === want) return last;
        await new Promise((r) => setTimeout(r, 100));
        last = await mode();
      }
      return last;
    };

    assert.equal(await mode(), 'full', '宽窗启动应为 full');

    await br.setSize(700, 480);
    assert.equal(await waitMode('mini'),
      'mini',
      '拖窄到 700 后必须自动变 mini —— 没变说明 matchMedia 监听没生效');

    await br.setSize(1180, 760);
    assert.equal(await waitMode('full'),
      'full',
      '拖宽回 1180 后必须自动变 full');
  } finally {
    br.close();
    try { srv.child.kill('SIGKILL'); } catch (e) {}
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
