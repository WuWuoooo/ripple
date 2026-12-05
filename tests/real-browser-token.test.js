/*
 * B-1 / H-1 回归护栏：**真浏览器**必须能从 server.js 签出令牌。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.4.4 的代码审查挖出一个从 1.3.9 起连续 5 版存活的 blocker（B-1）：
 *
 *   server.js 给**所有**静态资源下发 `Referrer-Policy: no-referrer`，
 *   而同源 `<script src="/ripple-token.js">` 的 Sec-Fetch-Mode 是 no-cors
 *   —— **浏览器不会给它加 Origin 头**（Origin 只在 CORS 请求 / POST 这类
 *   场景才发）。Referer 又被 no-referrer 抹掉，于是 server-security.js 里
 *   `sameOriginRef` 两条路都走不通 → 403 → `window.RIPPLE_TOKEN` 永远
 *   undefined → 所有 /ncm/* 401。
 *
 *   后果：**浏览器 / PWA 模式的在线功能全废**（搜索、歌单、每日推荐、评论、
 *   听歌识曲），界面提示却是「令牌按来源 IP 绑定且有有效期，刷新页面即可
 *   重新签发」—— 刷新一百次也没用。Android / 桌面端走原生通道不受影响，
 *   所以这个洞活了五版。
 *
 * ============================ 为什么以前的测试抓不到 ============================
 *
 * 394 条测试里，整条令牌通路的断言**全部**建立在「测试自己构造请求头」上：
 *
 *   · tests/server-http.test.js 的 S-13-e2e 用 Node 的 http.request
 *     **手写** `Referer: 'http://localhost:PORT/'` —— Node 不执行
 *     referrer policy，头是测试自己加的，所以永远「有 Referer」；
 *   · H-11 只断言 `Referrer-Policy` 这个响应头**存在（且等于某字符串）**，
 *     不检查那个值会不会打断后续请求。
 *
 * 两条各自都对，但没有一条把它们**组合**起来。而 B-1 的故障恰恰发生在
 * 「浏览器决定发什么头」这一层 —— 测试的抽象层比 bug 高一层，永远看不到。
 *
 * 所以这个文件的唯一职责：**用真 Chrome 加载真实的 index.html**，
 * 断言 `window.RIPPLE_TOKEN` 是字符串。这条断言是 B-1 的唯一长期防线 ——
 * 只要有人再把 Referrer-Policy 改成 no-referrer、或把 browserSignalOk
 * 收得更紧，它就会红。
 *
 * ============================ 跑法与 skip ============================
 *
 * 跑法：node --test tests/real-browser-token.test.js
 * 依赖：一个 Chrome / Chromium 可执行文件，查找顺序与
 *       tests/lyric-karaoke-align.test.js 完全一致（CHROME_PATH → 本机 → PATH）。
 *       找不到 Chrome 时整体 skip，并打印显式告警（不静默）。
 *
 * CI：build.yml 里已为卡拉OK/封面两条用例装 chromium 并设 CHROME_PATH，
 *     这个文件复用同一套环境变量，所以 CI 上**会真的跑**。
 *     为此 tests/run.sh 的 RIPPLE_MAX_SKIP 从 2 提到 3（见那里的注释）。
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

/**
 * 找 Chrome 可执行文件。顺序与 lyric-karaoke-align.test.js 保持一致 ——
 * 两处不一致会让「CI 上一条跑、另一条 skip」这种最难查的状态出现。
 */
function resolveChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  candidates.push('/opt/chrome/chrome-linux64/chrome');   // 本机既有安装
  candidates.push('/usr/bin/google-chrome');              // CI: google-chrome 包
  candidates.push('/usr/bin/chromium');                   // CI: chromium 包
  candidates.push('/usr/bin/chromium-browser');           // Debian/Ubuntu 旧名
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

/* CHROME_PATH 被显式设置却解析不到 → 硬失败（CI 里那就是 workflow 配错了） */
if (process.env.CHROME_PATH && !CHROME) {
  throw new Error('CHROME_PATH 已设置但指向的不是可执行的 Chrome/Chromium：'
    + process.env.CHROME_PATH);
}
if (SKIP) {
  const msg = '⚠️ 跳过真浏览器令牌测试（B-1 的唯一防线）：找不到 Chrome/Chromium'
    + '（可用 CHROME_PATH 指定）';
  console.error(IN_CI ? '::warning::' + msg : msg);
}

/* ------------------------------------------------------------ 工具 */

/** 找一个空闲端口（先 listen(0) 再关掉） */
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

/** 起真正的 server.js（不是 mock），等它打印出监听端口 */
function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      [path.join(ROOT, 'server.js'), String(port), '--data-dir', dataDir],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = (d) => {
      out += d.toString();
      /* server.js 起来后会打印「http://127.0.0.1:PORT」 */
      if (out.includes(String(port))) resolve({ child, log: () => out });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error('server.js 提前退出 code=' + code
      + ' 输出：' + out.slice(0, 800))));
    setTimeout(() => reject(new Error('server.js 5 秒内没起来：' + out.slice(0, 800))), 5000);
  });
}

/** 起 headless Chrome，连上 CDP，返回 { ev, nav, done } */
async function withChrome(profileDir) {
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=411,914',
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
  const events = [];
  pw.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg);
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
  await send('Network.enable');
  /*
   * 收集这次页面加载里所有对 /ripple-token.js 的请求与响应 ——
   * 断言失败时要能直接看出「是 403 还是没请求」，省掉一轮排查。
   */
  const tokenTraffic = () => events
    /*
     * 正则必须锚定 `$`：不锚定的话 `Network.requestWillBeSent` 会连
     * `Network.requestWillBeSentExtraInfo` 一起命中，而后者只有
     * `params.headers`、没有 `params.request` —— 直接抛 TypeError。
     */
    .filter((e) => /^Network\.(requestWillBeSent|responseReceived)$/.test(e.method))
    .filter((e) => {
      const r = e.params.request || e.params.response || {};
      return String(r.url || '').includes('ripple-token');
    })
    .map((e) => {
      if (e.method === 'responseReceived') {
        const r = e.params.response || {};
        return 'response ' + r.status + ' ' + r.url;
      }
      const q = e.params.request || {};
      const h = q.headers || {};
      return 'request  ' + q.url + ' referer=' + (h.Referer || h.referer || '-')
        + ' origin=' + (h.Origin || h.origin || '-');
    });

  const nav = async (url, waitMs) => {
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, waitMs || 2500));
  };
  const done = () => {
    try { pw.close(); } catch (e) { /* 已关闭 */ }
    try { chrome.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
  };
  return { ev, nav, done, tokenTraffic };
}

/**
 * 起「服务 + 浏览器」并跑 fn。所有资源在 finally 里回收 ——
 * 这个文件的每条用例都会开一个真 Chrome，泄漏一个就会拖垮整个套件。
 */
async function runWithBoth(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-token-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-token-prof-'));
  const port = await freePort();
  let srv = null;
  let br = null;
  try {
    srv = await startServer(port, dataDir);
    br = await withChrome(profileDir);
    return await fn({ port, ev: br.ev, nav: br.nav, tokenTraffic: br.tokenTraffic });
  } finally {
    if (br) br.done();
    if (srv) { try { srv.child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } }
  }
}

/* ------------------------------------------------------------ 用例 */

/**
 * 这条是整个文件的理由。它跑真实的 server.js + 真实的 app/index.html，
 * 断言浏览器真的拿到了令牌。
 */
test('B-1-e2e 真浏览器加载真实 index.html 必须签出 RIPPLE_TOKEN', {
  skip: SKIP ? '本机没有 ' + CHROME : false,
}, async () => {
  const got = await runWithBoth(async ({ port, ev, nav, tokenTraffic }) => {
    await nav('http://127.0.0.1:' + port + '/index.html');
    return {
      type: await ev('typeof window.RIPPLE_TOKEN'),
      value: await ev('window.RIPPLE_TOKEN ? "present" : "absent"'),
      traffic: tokenTraffic(),
    };
  });

  assert.equal(got.type, 'string',
    '真浏览器拿不到令牌 —— 检查 server.js 的 Referrer-Policy 与 '
    + 'server-security.js 的 browserSignalOk 是否对撞（这就是 B-1）。'
    + '\n实际 typeof = ' + got.type
    + '\n/ripple-token.js 流量：\n  ' + (got.traffic.join('\n  ') || '（没有任何请求！）'));
  assert.equal(got.value, 'present', 'typeof 是 string 但值是空的 —— 签发逻辑异常');
});

/**
 * 令牌不只要能拿到，还要能**用**。
 *
 * 单独断言这一步的理由：拿了令牌却仍在 /ncm 401，是另一种故障
 * （令牌表 / IP 绑定 / 轮换窗口），与 B-1 的签发失败不是同一个根因。
 * 分成两条断言，红了就能直接定位到哪一层。
 */
test('B-1-e2e 真浏览器拿到的令牌必须能通过 /ncm 鉴权', {
  skip: SKIP ? '本机没有 ' + CHROME : false,
}, async () => {
  const status = await runWithBoth(async ({ port, ev, nav }) => {
    await nav('http://127.0.0.1:' + port + '/index.html');
    /*
     * 在页面里发一个真的同源 fetch，完全复刻 app/js/netease.js 的写法
     * （带 X-Ripple-Token，body 是 '{}'）。用 /ncm/status 是因为它
     * 不依赖任何参数，鉴权通过后回 200 或 502（上游抖动）都算通过。
     */
    return await ev(`(async () => {
      const tk = window.RIPPLE_TOKEN;
      if (!tk) return 'NO_TOKEN';
      const r = await fetch('/ncm/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Ripple-Token': tk },
        body: '{}',
      });
      return r.status;
    })()`);
  });

  assert.notEqual(status, 'NO_TOKEN',
    '页面里没有令牌，无法验证鉴权 —— 见上一条 B-1-e2e 的失败原因');
  assert.notEqual(status, 401, '令牌拿到了但 /ncm 仍 401 —— 令牌表/轮换窗口/绑定 IP 有问题');
  assert.notEqual(status, 403, '令牌拿到了但 /ncm 仍 403 —— originAllowed 与页面来源不一致');
  assert.ok(status === 200 || status === 502,
    '鉴权通过后只可能是 200（成功）或 502（上游失败），实际 ' + status);
});

/**
 * 元测试：把 Referrer-Policy 改回 no-referrer，上面那条必须真的红。
 *
 * 为什么必须有这条：1.4.4 报告 H-5 的教训 —— 「自检和被测实现用同一个
 * 判据，比没有自检更糟」。如果哪天有人把 B-1-e2e 改成只检查响应头存在，
 * 或者浏览器行为变了导致断言恒真，这条元测试会当场变红。
 *
 * 做法：在临时目录复制一份仓库源码，只把 Referrer-Policy 改回旧值，
 * 用**同一个浏览器 + 同一个断言**跑一遍，要求它失败。
 */
test('元测试：Referrer-Policy 改回 no-referrer 后，B-1-e2e 必须真的变红', {
  skip: SKIP ? '本机没有 ' + CHROME : false,
}, async () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const mutated = src.replace(
    "'Referrer-Policy': 'strict-origin-when-cross-origin',",
    "'Referrer-Policy': 'no-referrer',"
  );
  assert.notEqual(mutated, src,
    '变异没生效 —— server.js 里找不到那行 Referrer-Policy，元测试本身失效了');

  /* 把变异版放进临时目录，连同它依赖的 app/ 与 server-security.js */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-b1-mut-'));
  fs.writeFileSync(path.join(dir, 'server.js'), mutated);
  fs.copyFileSync(path.join(ROOT, 'server-security.js'), path.join(dir, 'server-security.js'));
  fs.cpSync(path.join(ROOT, 'app'), path.join(dir, 'app'), { recursive: true });

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-b1-data-'));
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-b1-prof-'));
  const port = await freePort();
  let srv = null;
  let br = null;
  let type = null;
  try {
    srv = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath,
        [path.join(dir, 'server.js'), String(port), '--data-dir', dataDir],
        { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const onData = (d) => { out += d.toString(); if (out.includes(String(port))) resolve({ child }); };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', (c) => reject(new Error('变异版 server.js 提前退出 code=' + c + '：' + out.slice(0, 400))));
      setTimeout(() => reject(new Error('变异版 server.js 没起来：' + out.slice(0, 400))), 5000);
    });
    br = await withChrome(profileDir);
    await br.nav('http://127.0.0.1:' + port + '/index.html');
    type = await br.ev('typeof window.RIPPLE_TOKEN');
  } finally {
    if (br) br.done();
    if (srv) { try { srv.child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } }
  }

  assert.equal(type, 'undefined',
    '把 Referrer-Policy 改回 no-referrer 之后，真浏览器竟然还能拿到令牌（typeof=' + type + '）——'
    + ' 说明 B-1-e2e 的判据已经失效了，它现在无论怎么改都会绿。'
    + ' 这正是 1.4.4 报告 H-5 说的「自检与被测实现同源」那类假防线。');
});
