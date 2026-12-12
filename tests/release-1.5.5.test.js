/*
 * Ripple 1.5.5 的回归测试（六条真机反馈）。
 *
 * ============================ 为什么每条都必须是「行为」测试 ============================
 *
 * 这个文件里的六条全都来自用户真机截图/描述，而且**全部**都是
 * 「代码看着对、视觉结果不对」那一类：
 *
 *   ① 低画质氛围光多叠了一层 → 榜单颜色在 y≈300 之后往青绿漂移
 *   ② .pl-head 的 padding-bottom(18) 小于按钮阴影需求(22) → 阴影被 overflow 切掉
 *   ③ #plBack 写死 go('library') → 从发现页进去也回曲库
 *   ④ 评论只能看赞数、不能点赞（三端都没有命令）
 *   ⑤ 分组折叠时圆角瞬时回弹，高度还在缩 → 「主体先收起」
 *   ⑥ 预览卡片采样到祖先的 backdrop-filter → 高低画质糊字效果不同
 *
 * ①②⑤⑥ 的判据都是**几何/计算样式**，源码里那行字在不在完全说明不了问题
 *   （1.5.4 的玻璃名单测试就吃过这个亏：CSS 写了但被更高优先级的规则覆盖）。
 * ③④ 是**行为**：点了之后到了哪一页、调了哪个命令、失败有没有回滚。
 *
 * 所以本文件全部用真 Chrome（① ② ⑤ ⑥）与真 jsdom/i18n（③ ④），
 * 每条都注明变异方向 —— 「把修法退回去，这条必须变红」。
 *
 * 跑法：node --test tests/release-1.5.5.test.js
 *       （全量：RIPPLE_JSDOM=... CHROME_PATH=... TMPDIR=/ bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

/* ============================================================
   真 Chrome 公共部分
   ============================================================ */

function resolveChrome() {
  const cands = [];
  if (process.env.CHROME_PATH) cands.push(process.env.CHROME_PATH);
  cands.push('/opt/chrome/chrome-linux64/chrome');
  cands.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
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

const CHROME = resolveChrome();
const SKIP_CHROME = !CHROME;
const IN_CI = !!(process.env.CI || process.env.GITHUB_ACTIONS);

if (process.env.CHROME_PATH && !CHROME) {
  throw new Error('CHROME_PATH 已设置但指向的不是可执行的 Chrome/Chromium：'
    + process.env.CHROME_PATH);
}
if (SKIP_CHROME) {
  const msg = '⚠️ 跳过 1.5.5 的几何测试（榜单阴影/低画质配色/折叠圆角/玻璃预览四条防线）：'
    + '找不到 Chrome/Chromium（可用 CHROME_PATH 指定）';
  console.error(IN_CI ? '::warning::' + msg : msg);
} else {
  console.error('1.5.5 几何测试将使用：' + CHROME);
}

const VIEW_W = 411;
const VIEW_H = 914;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

/**
 * 起 server.js + headless Chrome，加载真 index.html。
 *
 * 为什么走 server.js 而不是 file://：app.js 会去签 /ripple-token.js，
 * file:// 下拿不到令牌，走原生通道的分支会报错，噪声淹没真问题。
 */
async function withApp(fn) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-155-'));
  const srv = spawn(process.execPath,
    [path.join(ROOT, 'server.js'), String(port), '--data-dir', path.join(dir, 'data')],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let out = '';
    const onData = (d) => { out += d.toString(); if (out.includes(String(port))) resolve(); };
    srv.stdout.on('data', onData);
    srv.stderr.on('data', onData);
    srv.on('exit', (c) => reject(new Error('server.js 提前退出 code=' + c)));
    setTimeout(() => reject(new Error('server.js 8 秒内没起来：' + out.slice(0, 500))), 8000);
  });

  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=' + VIEW_W + ',' + VIEW_H,
    '--user-data-dir=' + path.join(dir, 'prof'), 'about:blank',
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
    const r = await send('Runtime.evaluate',
      { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error('页面 JS 抛错：' + JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    }
    return r.result.result.value;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',
    { width: VIEW_W, height: VIEW_H, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
  for (let i = 0; i < 200; i += 1) {
    await sleep(100);
    if (await ev('document.readyState').catch(() => '') === 'complete') break;
  }
  await sleep(1500);

  const api = {
    ev, send, sleep,
    async reload(perfMode) {
      if (perfMode) {
        await ev(`try{localStorage.setItem('ripple.perf.v1','${perfMode}')}catch(e){}; 1`);
      }
      await ev('location.reload(); 1');
      for (let i = 0; i < 200; i += 1) {
        await sleep(100);
        if (await ev('document.readyState').catch(() => '') === 'complete') break;
      }
      await sleep(1600);
    },
    async grab() {
      const r = await send('Page.captureScreenshot',
        { format: 'png', clip: { x: 0, y: 0, width: VIEW_W, height: VIEW_H, scale: 1 } });
      return r.result.data;
    },
  };

  try {
    await fn(api);
  } finally {
    try { chrome.kill(); } catch (e) { /* 已经退了 */ }
    try { srv.kill(); } catch (e) { /* 同上 */ }
  }
}

/**
 * 像素采样辅助。
 *
 * ⚠️ 必须按截图尺寸 / 视口尺寸缩放：deviceScaleFactor=2 时截图是 822×1828，
 * 而视口是 411×914。直接拿 CSS 坐标索引会整体偏一半 —— 本轮踩过一次，
 * 所有读数都「合理」但全错，白查了两小时。这个 sx/sy 就是为它留的。
 */
const SAMPLER = `
  window.__D = null;
  window.__load = async function (b64) {
    const img = new Image();
    await new Promise(function (res, rej) {
      img.onload = res; img.onerror = rej;
      img.src = 'data:image/png;base64,' + b64;
    });
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    window.__D = {
      w: c.width, h: c.height,
      sx: c.width / window.innerWidth,
      sy: c.height / window.innerHeight,
      d: g.getImageData(0, 0, c.width, c.height).data,
    };
    return [window.__D.w, window.__D.h, window.__D.sx, window.__D.sy];
  };
  window.__at = function (x, y) {
    const D = window.__D;
    const cx = Math.round(x * D.sx);
    const cy = Math.round(y * D.sy);
    if (cx < 0 || cy < 0 || cx >= D.w || cy >= D.h) return null;
    const i = (cy * D.w + cx) * 4;
    return [D.d[i], D.d[i + 1], D.d[i + 2]];
  };
  /* 逐行横向中位数：对文字免疫，只反映背景底色 */
  window.__rowBg = function (y, x0, x1) {
    const r = [], g = [], b = [];
    for (let x = x0; x <= x1; x += 1) {
      const c = window.__at(x, y);
      if (!c) continue;
      r.push(c[0]); g.push(c[1]); b.push(c[2]);
    }
    if (!r.length) return null;
    const med = function (a) { a.sort(function (p, q) { return p - q; }); return a[a.length >> 1]; };
    return [med(r), med(g), med(b)];
  };
  /* 亮度标准差 + 水平边缘能量：模糊会同时压低这两者 */
  window.__stats = function (x0, y0, x1, y1) {
    const D = window.__D;
    let n = 0, s = 0, s2 = 0;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const c = window.__at(x, y);
        if (!c) continue;
        const l = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
        n += 1; s += l; s2 += l * l;
      }
    }
    if (!n) return null;
    const m = s / n;
    const std = Math.sqrt(Math.max(0, s2 / n - m * m));
    let en = 0, es = 0;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const a = window.__at(x, y), b2 = window.__at(x + 1, y);
        if (!a || !b2) continue;
        es += Math.abs(a[0] - b2[0]) + Math.abs(a[1] - b2[1]) + Math.abs(a[2] - b2[2]);
        en += 1;
      }
    }
    return { std: +std.toFixed(2), edge: en ? +(es / en).toFixed(3) : null };
  };
  1;
`;

/* 一张带纹理的封面：让「颜色割裂」有东西可看（纯色封面看不出渐变差异） */
const COVER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">'
  + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0" stop-color="#7b5cff"/><stop offset=".55" stop-color="#ff6fb5"/>'
  + '<stop offset="1" stop-color="#26d0a8"/></linearGradient></defs>'
  + '<rect width="400" height="400" fill="url(#g)"/></svg>');

/**
 * 把一张假歌单渲染进歌单页。
 *
 * 为什么不调用真正的 openPlaylist：那要真打上游接口，CI 里没网、
 * 本机也只会拿到风控结果。这里直接把 openPlaylist 成功分支写完的
 * 那几处 DOM 铺好 —— 都是同一个模板（rowHTML / coverOf 的结果形状），
 * 测的是**布局**，不是数据通路。
 */
async function paintFakePlaylist(ev) {
  await ev(`(function(){
    var App = window.RippleApp;
    function mk(i){ return { id:'x'+i, title:'示例歌曲 '+i, artist:'示例歌手',
      cover:${JSON.stringify(COVER)}, format:'AAC', duration:200000,
      source:'online', neId:String(1000+i) }; }
    var tracks=[]; for(var i=1;i<=8;i++) tracks.push(mk(i));
    App._plCurrent = { title:'飙升榜',
      sub:'网易云音乐 · 100 首 · 云音乐中每天热度上升最快的100首单曲，每日更新。',
      kind:'榜单', cover:${JSON.stringify(COVER)}, tracks:tracks };
    document.querySelectorAll('.page').forEach(function(p){
      p.classList.toggle('on', p.dataset.page==='playlist'); });
    document.getElementById('plTitle').textContent = App._plCurrent.title;
    document.getElementById('plSub').textContent = App._plCurrent.sub;
    document.getElementById('plKind').textContent = App._plCurrent.kind;
    document.getElementById('plCount').textContent = '100 首';
    document.getElementById('plArt').querySelector('img').src = ${JSON.stringify(COVER)};
    document.getElementById('plTracks').innerHTML = tracks.map(function(t,i){
      return '<div class="row" data-id="'+t.id+'"><div class="i">0'+(i+1)+'</div>'
        +'<div class="th"></div><div class="tx"><b>'+t.title+'</b><span>'+t.artist+'</span></div>'
        +'<div class="tag">AAC</div></div>'; }).join('');
    return 1;
  })()`);
}

/* 切到设置页并展开某一项手风琴 */
async function openAccordion(ev, sleep, key) {
  await ev(`(function(){
    var a=[].slice.call(document.querySelectorAll('[data-nav]'))
      .filter(function(x){ return x.dataset.nav === 'settings'; })[0];
    if (a) a.click();
  })(); 1`);
  await sleep(1100);
  await ev(`document.querySelector('[data-set="${key}"]').closest('.set-row').click(); 1`);
  await sleep(1300);
}

/* ============================================================
   ① 低画质氛围光不能再叠一层父级渐变
   ============================================================ */

test('① 低画质氛围光的层数必须与高画质一致（不然榜单底色会劈成两截）',
  { skip: SKIP_CHROME ? ('本机没有 ' + CHROME) : false }, async () => {
    /*
     * 变异方向：把 responsive.css 的 `html.perf-low .ambient{filter:none}`
     * 改回 1.5.4 那两行 radial-gradient（父层背景），本用例必须红。
     */
    await withApp(async ({ ev, sleep, reload, grab }) => {
      const sample = async (mode) => {
        await reload(mode);
        await ev(SAMPLER);
        await paintFakePlaylist(ev);
        await sleep(800);
        const b64 = await grab();
        await ev(`window.__load(${JSON.stringify(b64)})`);
        const pts = [];
        /* 只取右侧干净竖条（x 330..408），避开文字与封面 */
        for (let y = 60; y <= 620; y += 10) {
          const bg = await ev(`window.__rowBg(${y},330,408)`);
          pts.push([y].concat(bg || [0, 0, 0]));
        }
        return pts;
      };
      const high = await sample('high');
      const low = await sample('low');

      let tot = 0;
      let max = 0;
      for (let i = 0; i < high.length; i += 1) {
        const d = Math.abs(high[i][1] - low[i][1])
          + Math.abs(high[i][2] - low[i][2])
          + Math.abs(high[i][3] - low[i][3]);
        tot += d;
        if (d > max) max = d;
      }
      assert.ok(tot < 120,
        '低画质与高画质的背景逐行色差总和 ' + tot + '（要求 < 120），最大单点 ' + max
        + ' —— 说明低画质多叠了一层氛围光。1.5.4 实测这里是 1006 / 36。');
      assert.ok(max < 20,
        '最大单行色差 ' + max + '（要求 < 20）—— 两档在同一处看到了不同颜色');
    });
  });

/* ============================================================
   ② 播放全部按钮的阴影不能被 .pl-head 的 overflow 切掉
   ============================================================ */

test('② 「播放全部」按钮的阴影要有足够的空间淡出（不能被 overflow 截断）',
  { skip: SKIP_CHROME ? ('本机没有 ' + CHROME) : false }, async () => {
    /*
     * 变异方向：把 components.css 里 .pl-head 的 `padding:0 18px 26px`
     * 改回 18px（或 responsive.css 里那条覆盖规则改回 18px），本用例必须红。
     *
     * 判据是「按钮底边到头部底边的距离」要 ≥ 阴影往下延伸的距离。
     * 不去逐像素量阴影（headless 下抗锯齿会抖动），而是量两个几何值 +
     * 一条竖线上的实际颜色变化：截断的话边界处会出现一次**突变**。
     */
    await withApp(async ({ ev, sleep, reload, grab }) => {
      await reload('high');
      await ev(SAMPLER);
      await paintFakePlaylist(ev);
      await sleep(800);

      const g = await ev(`(function(){
        var head=document.querySelector('.pl-head');
        var btn=document.getElementById('plPlay');
        var hb=head.getBoundingClientRect(), bb=btn.getBoundingClientRect();
        var cs=getComputedStyle(btn), hs=getComputedStyle(head);
        var m=cs.boxShadow.match(/(-?[\\d.]+)px\\s+(-?[\\d.]+)px\\s+(-?[\\d.]+)px(?:\\s+(-?[\\d.]+)px)?/);
        var sh=m?{oy:+m[2],blur:+m[3],spread:+(m[4]||0)}:null;
        return {
          needBelow: sh ? sh.oy + sh.blur + sh.spread : 0,
          availBelow: hb.bottom - bb.bottom,
          overflow: hs.overflow, padBottom: hs.paddingBottom,
          btnBottom: +bb.bottom.toFixed(2), headBottom: +hb.bottom.toFixed(2),
        };
      })()`);

      assert.ok(g.overflow === 'hidden',
        '.pl-head 的 overflow 应该是 hidden（那条 ::after 遮罩靠它裁在头部内），'
        + '实测 ' + g.overflow + ' —— 如果它变成 visible，说明有人用错的方式修这个问题');

      assert.ok(g.needBelow > 0,
        '没读到 .btn.solid 的 box-shadow（高画质下它必须有阴影），实测 ' + JSON.stringify(g));

      assert.ok(g.availBelow >= g.needBelow,
        '按钮底边到 .pl-head 底边只有 ' + g.availBelow.toFixed(1)
        + 'px，而阴影往下要 ' + g.needBelow.toFixed(1)
        + 'px —— 差的那一截会被 overflow:hidden 一刀切掉（用户看到的「阴影被截断」）');

      /*
       * 再验一次实际像素：截断处会有一条突变边。
       * 沿 x=68（按钮中心）从按钮底边往下扫，看最大相邻行差。
       * 阴影正常淡出时每行只变 1~3 个色阶；被切掉时会在头部底边跳 80+。
       */
      const b64 = await grab();
      await ev(`window.__load(${JSON.stringify(b64)})`);
      /*
       * 从按钮**下缘之内**再往下 3px 起扫：按钮自己那一圈从实心色到
       * 阴影的过渡本来就是一次大跳变（179→219，约 120），
       * 把它算进来测的就是「按钮有没有边缘」，不是「阴影有没有被切」。
       * 起点跳过它，剩下的每一行都应该是阴影的柔和淡出。
       */
      const y0 = Math.ceil(g.btnBottom) + 3;
      const y1 = Math.min(VIEW_H - 1, Math.ceil(g.headBottom) + 2);
      assert.ok(y1 - y0 >= 8,
        '按钮下方可用于观察淡出的区间只有 ' + (y1 - y0) + 'px，太短了 —— '
        + '说明 padding-bottom 或按钮尺寸变了，这条断言失去意义');
      const rows = [];
      for (let y = y0; y <= y1; y += 1) {
        rows.push(await ev(`(function(){var c=window.__at(68,${y});return c||[0,0,0];})()`));
      }
      let worst = 0;
      for (let i = 1; i < rows.length; i += 1) {
        const d = Math.abs(rows[i][0] - rows[i - 1][0])
          + Math.abs(rows[i][1] - rows[i - 1][1])
          + Math.abs(rows[i][2] - rows[i - 1][2]);
        if (d > worst) worst = d;
      }
      assert.ok(worst < 40,
        '按钮下方那段竖线上出现了 ' + worst + ' 的色阶突变（要求 < 40）'
        + ' —— 阴影被硬切了，不是淡出');
    });
  });

/* ============================================================
   ③ 歌单页返回必须回到「打开它的那一页」
   ============================================================ */

test('③ 从发现页打开榜单，返回必须回发现页（不是写死的曲库）',
  { skip: SKIP_CHROME ? ('本机没有 ' + CHROME) : false }, async () => {
    /*
     * 变异方向：把 `$('#plBack').addEventListener('click', () => go(_plFrom))`
     * 改回 `go('library')`，本用例必须红。
     *
     * 这条走真 DOM 点击：在发现页点榜单卡 → 歌单页 → 点返回 → 看当前页。
     * 同时覆盖另外三个来源（曲库 / 搜索 / 我的），确保「从哪来」不是
     * 只对发现页生效的特例。
     */
    await withApp(async ({ ev, sleep }) => {
      const goPage = async (p) => {
        await ev(`(function(){
          var a=[].slice.call(document.querySelectorAll('[data-nav]'))
            .filter(function(x){ return x.dataset.nav === '${p}'; })[0];
          if (a) a.click();
        })(); 1`);
        await sleep(450);
        return ev(`(document.querySelector('.page.on')||{}).dataset
          ? document.querySelector('.page.on').dataset.page : ''`);
      };

      /* 直接构造一张歌单卡：走 data-pl 那条委派路径（与真卡片同一套） */
      const openViaCard = async () => {
        await ev(`(function(){
          var host = document.querySelector('.page.on');
          var d = document.createElement('div');
          d.className = 'c-card'; d.setAttribute('data-pl', '999001');
          d.innerHTML = '<div class="c-k">榜单</div><div class="c-tx"><b>飙升榜</b>'
            + '<span>每日更新</span></div>';
          d.id = '__probeCard';
          var old = document.getElementById('__probeCard');
          if (old) old.remove();
          host.appendChild(d);
          d.click();
          return 1;
        })(); 1`);
        /* openPlaylist 会 go('playlist') 并打接口；接口失败不影响「当前页」判据 */
        await sleep(700);
      };

      for (const from of ['home', 'library', 'search', 'settings']) {
        const landed = await goPage(from);
        assert.equal(landed, from, '前置条件不成立：没能切到 ' + from + ' 页');
        await openViaCard();
        const nowOn = await ev(`(document.querySelector('.page.on')||{}).dataset
          ? document.querySelector('.page.on').dataset.page : ''`);
        assert.equal(nowOn, 'playlist', '[' + from + '] 点歌单卡之后应该进歌单页，实测 ' + nowOn);

        await ev(`document.getElementById('plBack').click(); 1`);
        await sleep(450);
        const back = await ev(`(document.querySelector('.page.on')||{}).dataset
          ? document.querySelector('.page.on').dataset.page : ''`);
        assert.equal(back, from,
          '[' + from + ' → 歌单 → 返回] 应该回到 ' + from + '，实测回到了 ' + back
          + ' —— 「从哪来 回哪去」失效');
      }

      /* 每日推荐那条入口也要守同一条规则（它走的是 openDaily 而不是 openPlaylist） */
      await goPage('home');
      const dailyOk = await ev(`(function(){
        var App = window.RippleApp;
        App._dailyCache = [{ id:'d1', title:'示例', artist:'示例', cover:${JSON.stringify(COVER)},
          source:'online', neId:'1', duration:1, format:'MP3' }];
        var b = document.getElementById('dailyMore');
        if (!b) return 'no button';
        b.click();
        return (document.querySelector('.page.on')||{}).dataset.page || '';
      })()`);
      assert.equal(dailyOk, 'playlist', '每日推荐「更多」应该进歌单页，实测 ' + dailyOk);
      await ev(`document.getElementById('plBack').click(); 1`);
      await sleep(450);
      const backDaily = await ev(`(document.querySelector('.page.on')||{}).dataset
        ? document.querySelector('.page.on').dataset.page : ''`);
      assert.equal(backDaily, 'home', '每日推荐 → 返回 应该回发现页，实测 ' + backDaily);
    });
  });

/* ============================================================
   ④ 评论点赞：三端命令 + 乐观更新 + 失败回滚
   ============================================================ */

test('④ 评论点赞：三端都有 comment_like，且前端乐观更新会正确回滚', async () => {
  /*
   * 变异方向（三条，每条都必须让本用例红）：
   *   a. 删掉 server.js / Java / Rust 任一端 comment_like 的 post 调用；
   *   b. 把 netease.js 的 likeComment 改成发布尔（like: !!on）而不是字符串；
   *   c. 把 toggleCmtLike 的失败分支改成「不 paint 回去」。
   */
  const server = read('server.js');
  const java = read('android/app/src/main/java/com/ripple/app/NeteaseClient.java');
  const rust = read('desktop/src-tauri/src/netease.rs');
  const js = read('app/js/netease.js');

  /*
   * a. 三端「comment_like 这一个 case 块」里必须同时有 like 与 unlike 两条路径。
   *
   * 为什么先切 case 块再断言，而不是 `[\s\S]{0,1400}?`：
   * 1.5.5 修「取消取消不了」时给这个 case 写了 30 行注释（记下实测证据），
   * 窗口当场被撑破，用例红成「必须打到 v1/comment/like」——
   * 一条**看起来是产品坏了、其实只是测试窗口太小**的假红。
   * 靠「把窗口调大到 4000」只是把下次复发推后一点，所以改成按块切。
   */
  const sliceCase = (src, startRe, endRes) => {
    const at = src.search(startRe);
    if (at < 0) return '';
    let end = src.length - 1;
    for (const re of endRes) {
      const e = src.indexOf(re, at + 1);
      if (e > at && e < end) end = e;
    }
    return src.slice(at, end);
  };
  /* server.js：case 'comment_like' … 下一个 case 'comments' */
  const nodeCase = sliceCase(server, /case 'comment_like'/, ["case 'comments'", "case 'comment_floor'"]);
  /* Java：case "comment_like" … 下一个 case "personal_fm" */
  const javaCase = sliceCase(java, /case "comment_like"/, ['case "personal_fm"', 'case "audio_match"']);
  /* Rust：match 臂 "comment_like" => … 下一个臂 "personal_fm" => */
  const rustCase = sliceCase(rust, /"comment_like"\s*=>/, ['"personal_fm" =>', '"audio_match" =>']);

  assert.ok(nodeCase.length > 40, 'server.js 里找不到 comment_like 的 case 块');
  assert.ok(javaCase.length > 40, 'NeteaseClient.java 里找不到 comment_like 的 case 块');
  assert.ok(rustCase.length > 40, 'netease.rs 里找不到 comment_like 的 match 臂');

  for (const [name, block] of [['server.js', nodeCase], ['Java', javaCase], ['Rust', rustCase]]) {
    assert.ok(/v1\/comment\/like\b/.test(block),
      name + ' 的 comment_like 必须打到 v1/comment/like');
    assert.ok(/v1\/comment\/unlike\b/.test(block),
      name + ' 的取消赞必须打到 v1/comment/unlike（不是给 like 传 false）');
  }

  /*
   * a3. 三端都不能再把 like 塞进请求体当上游参数（上游不读它，留着只会误导）。
   *
   * 判据是「case 块里不许出现 like 键」而不是「文件里不许出现 like 字样」：
   * 校验函数、注释、likelist 命令里到处都有 like，按字样查必然假红。
   * 实测依据：like:'__garbage__' 与完全不传，上游响应逐字相同（都 301），
   * 说明这个参数没有参与任何分支。
   */
  for (const [name, block, re] of [
    ['server.js', nodeCase, /\blike:\s*v\.like/],
    ['Java', javaCase, /o\.put\(\s*"like"/],
    ['Rust', rustCase, /"like"\s*:/],
  ]) {
    assert.equal(re.test(block), false,
      name + ' 不应再把 like 当上游参数发出去 —— 上游不读它，'
      + '「取消赞」必须靠 v1/comment/unlike 这条独立路径');
  }

  /* b. 前端发的是字符串 "true"/"false"，不是布尔 */
  assert.match(js, /like:\s*on\s*\?\s*'true'\s*:\s*'false'/,
    'likeComment 必须发字符串 true/false —— 三端都按字符串判，'
    + '发布尔会在 server.js 的 validateCommentLike 处 400');

  /* b2. 校验器真的会拒绝非字符串布尔值（行为断言，不是源码断言） */
  const srvMod = require(path.join(ROOT, 'server.js'));
  assert.equal(typeof srvMod.validateCommentLike, 'function',
    'server.js 必须导出 validateCommentLike 供测试直接喂非法入参');
  const cleaned = srvMod.validateCommentLike({ threadId: 'R_SO_4_1', commentId: '2', like: 'true' });
  assert.deepEqual(cleaned, { threadId: 'R_SO_4_1', commentId: '2', like: true },
    '合法入参应当被清洗成 {…, like:true}');
  assert.equal(srvMod.validateCommentLike({ threadId: 'R_SO_4_1', commentId: '2', like: 'false' }).like,
    false, 'like=false 必须清洗成布尔 false（否则「取消点赞」会变成重复点赞）');
  for (const bad of ['1', '0', 'yes', '', true, {}, null]) {
    assert.throws(() => srvMod.validateCommentLike(
      { threadId: 'R_SO_4_1', commentId: '2', like: bad }), /like/,
    'like=' + JSON.stringify(bad) + ' 必须被拒绝 —— 「三端各自的真假规则」正是最容易漂移的地方');
  }
  assert.throws(() => srvMod.validateCommentLike(
    { threadId: 'R_SO_4_1;drop', commentId: '2', like: 'true' }), /threadId/);
  assert.throws(() => srvMod.validateCommentLike(
    { threadId: 'R_SO_4_1', commentId: '2x', like: 'true' }), /commentId/);

  /*
   * c. 乐观更新 + 失败回滚：在 jsdom 里跑真 app.js 里的 toggleCmtLike。
   *
   * 不重新实现一遍逻辑，而是把真函数从 app.js 里抠出来跑
   * （与 i18n-skip-sel.test.js 的 extractFunctionBody 同一套做法）。
   */
  const JSDOM_DIR = process.env.RIPPLE_JSDOM
    || (fs.existsSync('/tmp/jsdom/node_modules/jsdom') ? '/tmp/jsdom/node_modules/jsdom' : '');
  if (!JSDOM_DIR) {
    console.error('⚠️ 跳过 ④ 的乐观更新回滚用例（找不到 jsdom，RIPPLE_JSDOM 未设置）');
    return;
  }
  const { JSDOM } = require(JSDOM_DIR);

  const src = read('app/js/app.js');
  const fnSrc = extractFunction(src, 'toggleCmtLike');
  assert.ok(fnSrc, '没从 app.js 里提取到 toggleCmtLike');
  /*
   * fmtCount 是 toggleCmtLike 的依赖（刷新数字时用它格式化）。
   * 必须一起注入，否则会 ReferenceError —— 这也顺带证明
   * toggleCmtLike **真的**在用它，而不是自己另写一份格式化。
   */
  const fmtSrc = extractFunctionDecl(src, 'fmtCount');
  assert.ok(fmtSrc, '没从 app.js 里提取到 fmtCount（它应当与 toggleCmtLike 相邻定义）');

  const mkBtn = (doc, liked, count) => {
    const b = doc.createElement('button');
    b.className = 'cmt-like-btn' + (liked ? ' on' : '');
    b.setAttribute('data-cmtlike', '555');
    b.setAttribute('data-liked', liked ? '1' : '0');
    b.setAttribute('data-count', String(count));
    b.innerHTML = '<svg><use href="#i-heart-o"/></svg><span>' + count + '</span>';
    doc.body.appendChild(b);
    return b;
  };

  const runCase = async (shouldFail) => {
    const dom = new JSDOM('<!doctype html><body></body>');
    const w = dom.window;
    const btn = mkBtn(w.document, false, 7);

    const calls = [];
    const sandbox = {
      window: w,
      document: w.document,
      Player: { track: { id: 'x1', source: 'online', neId: '186016' } },
      Netease: {
        loggedIn: true,
        likeComment: (...args) => {
          calls.push(args);
          return shouldFail ? Promise.reject(new Error('网络炸了')) : Promise.resolve({ code: 200 });
        },
      },
      TT: (s) => s,
      toast: () => {},
      Log: { err: () => {} },
    };
    /*
     * 必须用 AsyncFunction：toggleCmtLike 本体是 async，里面写了 await。
     * 用普通 Function 包它会在**构造期**就抛
     * 「await is only valid in async functions」（本轮踩过）。
     */
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction('sandbox', 'btn', 'cid', 'wasLiked',
      'with (sandbox) { ' + fmtSrc + '; ' + fnSrc
      + '; return toggleCmtLike(btn, cid, wasLiked); }');
    /* 不 await 它：我们要观察「第一帧就乐观更新、请求还在飞」那一刻的状态 */
    fn(sandbox, btn, '555', false);
    /* 第一帧：乐观更新已经生效（此刻请求还在飞） */
    const optimistic = {
      liked: btn.dataset.liked,
      count: btn.dataset.count,
      on: btn.classList.contains('on'),
    };
    await new Promise((r) => setTimeout(r, 30));
    const settled = {
      liked: btn.dataset.liked,
      count: btn.dataset.count,
      on: btn.classList.contains('on'),
    };
    return { calls, optimistic, settled };
  };

  const passCase = await runCase(false);
  assert.deepEqual(passCase.calls, [['186016', '555', true]],
    '成功路径必须调 likeComment(songId, commentId, true)，实测 ' + JSON.stringify(passCase.calls));
  assert.deepEqual(passCase.optimistic, { liked: '1', count: '8', on: true },
    '点下去就应该立刻变成已赞 + 数字 +1（乐观更新），实测 ' + JSON.stringify(passCase.optimistic));
  assert.deepEqual(passCase.settled, { liked: '1', count: '8', on: true },
    '成功后状态应保持，实测 ' + JSON.stringify(passCase.settled));

  const bad = await runCase(true);
  assert.deepEqual(bad.optimistic, { liked: '1', count: '8', on: true },
    '失败路径同样要先乐观更新（否则用户点下去毫无反馈）');
  assert.deepEqual(bad.settled, { liked: '0', count: '7', on: false },
    '失败后必须**原样回滚**到点击前的状态（未赞 / 7），实测 ' + JSON.stringify(bad.settled));

  /* 再点一次（已赞 → 取消赞）方向必须反过来 */
  const dom2 = new JSDOM('<!doctype html><body></body>');
  const w2 = dom2.window;
  const btn2 = mkBtn(w2.document, true, 8);
  const calls2 = [];
  const sb2 = {
    window: w2, document: w2.document,
    Player: { track: { id: 'x1', source: 'online', neId: '186016' } },
    Netease: { loggedIn: true, likeComment: (...a) => { calls2.push(a); return Promise.resolve({ code: 200 }); } },
    TT: (s) => s, toast: () => {}, Log: { err: () => {} },
  };
  const AsyncFunction2 = Object.getPrototypeOf(async function () {}).constructor;
  new AsyncFunction2('sandbox', 'btn', 'cid', 'wasLiked',
    'with (sandbox) { ' + fmtSrc + '; ' + fnSrc
    + '; return toggleCmtLike(btn, cid, wasLiked); }')(
    sb2, btn2, '555', true);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls2, [['186016', '555', false]],
    '已赞状态下再点必须发 like=false（取消点赞），实测 ' + JSON.stringify(calls2));
  assert.equal(btn2.dataset.count, '7', '取消赞后数字要 -1');
  assert.equal(btn2.dataset.liked, '0', '取消赞后状态要变回未赞');
});

/* ============================================================
   ⑤ 分组折叠：头部与卡片的圆角必须跟着高度一起过渡
   ============================================================ */

test('⑤ 分组折叠收起时，圆角不能在第 1 帧就跳回终值（「主体先收起」的根因）',
  { skip: SKIP_CHROME ? ('本机没有 ' + CHROME) : false }, async () => {
    /*
     * 变异方向：把 base.css 里 .grp-head 的 transition 去掉 border-radius
     * （或删掉 `.grp-body .set-card{transition:border-radius …}`），本用例必须红。
     *
     * 判据：收起过程中**逐帧**读 head 与 card 的 computed border-radius，
     * 要求它们在高度的最后一段（bodyH 还在 20px 以上时）**仍在变化**
     * —— 也就是圆角与高度同步，而不是一帧到位。
     */
    await withApp(async ({ ev, sleep }) => {
      await ev(`(function(){
        var a=[].slice.call(document.querySelectorAll('[data-nav]'))
          .filter(function(x){ return x.dataset.nav === 'settings'; })[0];
        if (a) a.click();
      })(); 1`);
      await sleep(1200);

      const head = await ev(`!!document.querySelector('.set-group[data-grp-name="netease"] > .grp-head')`);
      if (!head) {
        /* 宽视口下不折叠（shouldFoldGroups），此时本功能不参与，跳过而不是误判 */
        console.error('当前视口不折叠分组（视口够宽），跳过 ⑤');
        return;
      }

      /* 先展开 */
      await ev(`document.querySelector('.set-group[data-grp-name="netease"] > .grp-head').click(); 1`);

      /*
       * ===== 等「真的稳定」，不是等一个写死的毫秒数（1.6.0 审查 D-3 二次修）=====
       *
       * 这里原来是 await sleep(1100)。单个跑时够用，但**并发负载下**一次
       * 520ms 的过渡会被拉长到 1s 以上 —— 于是下面那句「展开态折叠头的
       * 下圆角必须是 0」读到的是过渡中间值（实测 0.28px / 3.85px），
       * 报出来的错误信息像产品坏了，其实是采样早了。
       *
       * 改成轮询到「身体高度与头部下圆角连续两次读数不变」，最多等 4 秒。
       * 判据因此不再依赖机器快慢：慢机器只是等得久一点，读到的仍是终态。
       */
      const waitStable = async (maxMs) => {
        /*
         * 先等它**真的开始长出来**：点击是异步的（事件 → class 切换 → 过渡起播），
         * 点完立刻进稳定性轮询，很可能两次都读到「还没开始」的同一个 0px，
         * 于是提前判定稳定（本轮实测踩到的就是这一条：报「展开后高度只有 0px」）。
         *
         * ⚠️ 不能用 grp-open / body.open 当判据：那两个 class 在点击的**同步**
         * 阶段就切好了（setGrpOpen 里 classList.toggle 立刻生效），而过渡还要
         * 等下一次样式重算才开始 —— 等 class 等于没等。
         * 唯一可靠的信号是**高度本身离开 0**。
         */
        const tStart = Date.now();
        while (Date.now() - tStart < 3000) {
          const h = await ev(`(function(){
            var b=document.querySelector('.set-group[data-grp-name="netease"] > .grp-body');
            return b ? +b.getBoundingClientRect().height.toFixed(1) : 0;
          })()`);
          if (h > 5) break;
          await sleep(60);
        }
        /*
         * 稳定性判据必须同时看**高度**与**头部下圆角**：
         * 两段过渡的时长不同（高度用 --dur，圆角用 --dur-l），高度先到终值时
         * 圆角可能还差一点（实测 0.57px）。只看高度会提前返回。
         * 而且「终态」要求下圆角真的是 0 —— 只等「不再变化」仍可能等到
         * 一个中间平台，所以最后再要求 r 里没有非零的下圆角。
         */
        const t0 = Date.now();
        let prev = null;
        let stableCount = 0;
        while (Date.now() - t0 < maxMs) {
          const snap = await ev(`(function(){
            var grp=document.querySelector('.set-group[data-grp-name="netease"]');
            var body=grp.querySelector(':scope > .grp-body');
            var head=grp.querySelector(':scope > .grp-head');
            var cs=getComputedStyle(head);
            return { h:+body.getBoundingClientRect().height.toFixed(1),
              r:cs.borderRadius, open:grp.classList.contains('grp-open') };
          })()`);
          if (snap && prev && snap.h === prev.h && snap.r === prev.r) {
            stableCount++;
            /* 连续 3 次不变（约 360ms 静止）才算真的结束 */
            if (stableCount >= 3) return snap;
          } else {
            stableCount = 0;
          }
          prev = snap;
          await sleep(120);
        }
        return prev;
      };
      await waitStable(4000);
      await sleep(60);

      const expanded = await ev(`(function(){
        var grp=document.querySelector('.set-group[data-grp-name="netease"]');
        var head=grp.querySelector(':scope > .grp-head');
        var card=grp.querySelector(':scope > .grp-body .set-card');
        return { headRadius:getComputedStyle(head).borderRadius,
          cardRadius:getComputedStyle(card).borderRadius,
          bodyH:+grp.querySelector(':scope > .grp-body').getBoundingClientRect().height.toFixed(1) }; })()`);
      assert.ok(expanded.bodyH > 40,
        '前置条件不成立：展开后内容高度只有 ' + expanded.bodyH + 'px，后续逐帧断言没有意义');
      assert.match(expanded.headRadius, /0px$|0px 0px$/,
        '展开态折叠头的下圆角必须是 0（与内容拼成一张卡），实测 ' + expanded.headRadius);

      /*
       * ===== 为什么用「点完之后立刻连续采样」而不是 rAF 循环 =====
       *
       * 第一版挂了 rAF 循环逐帧记。headless 下 rAF 被节流得很厉害，
       * 一次 520ms 的过渡只采到 **1 帧**，断言直接失去意义
       * （本轮实测就在这里红过一次）。而 CDP 的 Runtime.evaluate
       * 往返本身要 3~8ms，一次调用里连续取 N 次反而是最密的可行方式。
       *
       * 所以改成：在**同一次 evaluate 里**点收起，然后同步连采 40 次
       * （每次之间靠 performance.now() 记录时间戳）。同步循环不会让出
       * 主线程，但 getComputedStyle 会强制样式重算 —— 过渡的每一帧
       * 值都能被读到，这正是我们要的。
       */
      /*
       * ===== 采样器（1.6.0 审查 D-3 重写）=====
       *
       * 旧写法纯靠 rAF 循环，判据是「采到的帧数 >= 10」。这条在**负载高时**
       * 会随机红：rAF 在 headless Chrome 里被节流，机器越忙帧越少，
       * 一次 900ms 的过渡可能只拿到 5 帧 —— 报出来的却是「太少无法判断」，
       * 读起来像产品坏了，实际是环境噪声（基线 HEAD 上同样红，非 1.6.0 回归）。
       *
       * 现在两处改：
       *   ① 采样**同时挂 rAF 与 setInterval**。rAF 被节流时定时器还在跑，
       *      getComputedStyle 会强制样式重算，读到的就是该时刻的过渡中间值 ——
       *      过渡值只依赖当前时间，不依赖「在 rAF 回调里读」，所以定时器采样有效。
       *   ② 判据从「帧数 >= 10」改成**时长**：首末帧时间跨度必须 >= 400ms
       *      （过渡本身是 520ms，够采到中间段）。帧数只是采样密度的副产品，
       *      拿它当判据等于把「机器有多快」写进断言。
       */
      const sampleCollapse = () => ev(`new Promise(function(res){
        var grp=document.querySelector('.set-group[data-grp-name="netease"]');
        var body=grp.querySelector(':scope > .grp-body');
        var head=grp.querySelector(':scope > .grp-head');
        var card=body.querySelector('.set-card');
        var out=[]; var started=false; var t0=0; var done=false;
        function sample(){
          if(done) return;
          if(!started){ started=true; t0=performance.now(); head.click(); }
          out.push({
            t:+(performance.now()-t0).toFixed(1),
            open:grp.classList.contains('grp-open'),
            bodyH:+body.getBoundingClientRect().height.toFixed(1),
            headR:getComputedStyle(head).borderRadius,
            cardR:getComputedStyle(card).borderRadius,
          });
        }
        function finish(){
          if(done) return;
          done=true;
          clearInterval(iv);
          res(out);
        }
        function loop(){
          if(done) return;
          sample();
          if(performance.now()-t0 < 900) requestAnimationFrame(loop);
        }
        /*
         * 定时器兜底：rAF 被节流时它是唯一还能持续采样的通路。
         * 它同时也是**收尾**通路 —— 到点就 finish()，所以 rAF 全被节流时
         * 也能在 900ms 交出采样结果，不用等一个额外的超时护栏。
         */
        var iv=setInterval(function(){
          if(done) return;
          sample();
          if(performance.now()-t0 >= 900) finish();
        }, 8);
        /* 硬护栏：万一定时器也被冻住，1.4s 后一定返回，别把整个用例挂死 */
        setTimeout(finish, 1400);
        requestAnimationFrame(loop);
      })`);

      /*
       * 采样不足就重试，最多 2 次（共 3 次机会）。
       *
       * 判「采样不足」用的两个**充分性**条件（不是产品判据）：
       *   · 时间跨度 >= 400ms：过渡 520ms，跨度 400ms 才说明真的横跨了中间段；
       *   · 中间帧 >= 2 帧：没有中间帧就无从判断圆角是否同步。
       *
       * 这两个条件不满足 → 重试；三次都不满足 → 才红，并在报错里写清
       * 「这是采样环境问题，不是产品行为」—— 让下一个人一眼分清该修谁。
       * 不能改成 skip：tests/run.sh 的 skip 闸默认上限 0，skip 会直接把
       * 全量测试判红，只是把随机红挪了个地方。
       */
      let frames = [];
      let span = 0;
      let mid = [];
      let attemptLog = [];
      for (let attempt = 1; attempt <= 3; attempt++) {
        /* 每次重试都先把分组重新展开（上一轮已经把它收起了） */
        await ev(`(function(){
          var grp=document.querySelector('.set-group[data-grp-name="netease"]');
          var head=grp.querySelector(':scope > .grp-head');
          if(!grp.classList.contains('grp-open')) head.click();
          return 1;
        })()`);
        await sleep(1100);
        frames = await sampleCollapse();
        /* 再等一会儿让过渡彻底跑完，确认它真的收起了 */
        await sleep(900);
        span = frames.length ? frames[frames.length - 1].t - frames[0].t : 0;
        mid = frames.filter((f) => f.bodyH > 20 && f.bodyH < expanded.bodyH * 0.9);
        attemptLog.push('第 ' + attempt + ' 次：帧 ' + frames.length
          + ' / 跨度 ' + span.toFixed(0) + 'ms / 中间帧 ' + mid.length);
        if (span >= 400 && mid.length >= 2) break;
        if (attempt < 3) {
          console.error('⑤ 采样不足，重试（' + attemptLog[attemptLog.length - 1] + '）');
        }
      }

      assert.ok(span >= 400,
        '逐帧采样的时间跨度只有 ' + span.toFixed(0) + 'ms（要求 >= 400ms，'
        + '重试 2 次后仍不足）—— 这是**采样环境**问题：headless Chrome 的 '
        + 'rAF 与定时器在机器负载高时被节流，不是产品行为。'
        + '采样记录：' + attemptLog.join('；'));

      /*
       * 找「高度还在明显收缩」的帧（bodyH 在 20 与 展开高度 * 0.9 之间），
       * 那时圆角必须**还没到终值**。终值 = 全 18px（收起后是独立卡片）。
       */
      assert.ok(mid.length >= 2,
        '没采到「高度正在收缩」的中间帧（' + mid.length + ' 帧，重试 2 次后仍不足）'
        + ' —— 采样记录：' + attemptLog.join('；')
        + '。若跨度已经 >= 400ms 而中间帧仍为 0，说明过渡**没有分帧推进**'
        + '（CSS 没生效），这才是产品问题。');

      const jumped = mid.filter((f) => /^18px$/.test(f.headR.replace(/\s+/g, ' ').trim()
        .replace(/(\d+px)( \1)+/g, '$1')) || f.headR === '18px');
      assert.equal(jumped.length, 0,
        '收起过程中有 ' + jumped.length + '/' + mid.length + ' 帧（高度还在 '
        + mid.map((f) => f.bodyH).join('/') + 'px 时）头部圆角已经是 18px —— '
        + '圆角比高度先收完，用户看到的就是「主体先把下方收起了」。'
        + '实测数据：' + JSON.stringify(mid.slice(0, 6)));
    });
  });

/* ============================================================
   ⑥ 玻璃预览：高低画质下卡片看到的效果必须一致
   ============================================================ */

/**
 * 这个浏览器到底会不会**真的合成** backdrop-filter？
 *
 * 为什么要问：本轮 CI（GitHub Actions 上 apt/snap 装的 chromium 158）
 * 在 headless=new 下**完全不合成** backdrop-filter —— 同一段代码、同一条
 * 断言，本机 Chrome 159 的糊字 drop=0.588，CI 是 0.923（≈ 本机删掉台面时的
 * 0.947）。也就是说 CI 上「玻璃」是个透明的框，糊字这件事根本不存在。
 *
 * 这不是回归，是环境能力差异。但如果不区分，CI 会**永久红**，而永久红
 * 会训练所有人忽略它 —— 那正是本仓库最反对的失败模式（见 run.sh 的 skip 闸注释）。
 *
 * 判据不靠 UA/版本号猜：铺一条黑白条纹，上面盖一片 backdrop-filter:blur(6px)，
 * 比较被盖住与没被盖住两段条纹的横向边缘能量。
 *   真的合成了 → 被盖住那段边缘能量大幅下降（本机实测 ratio 0.013）
 *   没合成     → 两段一样锐（ratio ≈ 1）
 * 这条判据同时证明「探针本身会红」：把 blur 去掉，ratio 立刻回到 1。
 */
const BACKDROP_PROBE = `
  (async function(){
    var h=document.createElement('div');
    h.id='__bf_probe__';
    h.style.cssText='position:fixed;left:8px;top:8px;width:200px;height:60px;z-index:2147480000';
    var st=document.createElement('div');
    st.style.cssText='position:absolute;inset:0;'
      +'background:repeating-linear-gradient(90deg,#000 0 4px,#fff 4px 8px)';
    var gl=document.createElement('div');
    gl.style.cssText='position:absolute;left:100px;top:0;width:90px;height:60px;'
      +'background:rgba(255,255,255,0.01);'
      +'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)';
    h.appendChild(st);h.appendChild(gl);document.body.appendChild(h);
    await new Promise(function(r){setTimeout(r,400);});
    return true;
  })()
`;

/**
 * 量两段条纹的边缘能量比。返回 { sharp, blurred, ratio }。
 * ratio 越接近 0 = backdrop-filter 合成得越彻底；≈1 = 完全没生效。
 */
const measureBackdrop = async (ev, sleep, grab, sampler) => {
  await sleep(450);
  const b64 = await grab();
  await ev(sampler);
  await ev(`window.__load(${JSON.stringify(b64)})`);
  return ev(`(function(){
    var edge=function(x0,y0,x1,y1){
      var es=0,n=0;
      for(var y=y0;y<=y1;y++)for(var x=x0;x<=x1;x++){
        var a=window.__at(x,y),b=window.__at(x+1,y);
        if(!a||!b)continue;
        es+=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2]);n++;
      }
      return n?es/n:0;
    };
    var blurred=edge(112,22,183,48);   /* 玻璃盖住的那段条纹 */
    var sharp  =edge(18,22,92,48);     /* 左边的裸条纹 */
    return {sharp:+sharp.toFixed(2),blurred:+blurred.toFixed(2),
            ratio:+(sharp?blurred/sharp:1).toFixed(3)};
  })()`);
};

test('⑥ 手风琴玻璃预览：高低画质下卡片区域与「糊字」效果必须一致',
  { skip: SKIP_CHROME ? ('本机没有 ' + CHROME) : false }, async () => {
    /*
     * 变异方向：删掉 components.css 里 .acc-glass 的
     * `background:color-mix(in srgb,var(--bg) 88%,transparent)` 一行，
     * 本用例必须红（本机实测：删掉后高画质的「糊字」效果直接消失，见下）。
     *
     * ===== 两条判据，以及它们各自为什么这么定 =====
     *
     * a. 卡片区域像素差：同一个矩形，高/低画质各截一张图逐点比。
     *    「看起来一样」这件事只有像素能回答。
     *
     * b. 「玻璃把字糊掉」这件事本身。
     *
     *    第一版我写错了：量「卡片盖住的那段文字」与「整行文字」的边缘能量比，
     *    比 >1 就判成「文字变锐了」。那个比值没有意义 —— 分子分母采样的是
     *    **两块不同的字**（一段 6 个字符、一段整行），边缘密度天然不同。
     *    基于它得出的「高画质下玻璃没起作用」结论是错的。
     *
     *    正确做法：固定**同一个矩形**，量两次 ——
     *      ① 卡片归位时（那里是说明文字本身）；
     *      ② 卡片挪上来盖住它时。
     *    糊字会把边缘能量**压低**，所以 drop = covered / base 应当明显 < 1。
     *
     *    本机实测（411×914，卡片内部左侧 15×24 的窄条，避开边框与「玻璃卡片」四个字）：
     *      有台面：高 0.588 / 低 0.581   ← 两档一致，都真的糊了
     *      删台面：高 0.947 / 低 0.579   ← 高画质几乎不糊（0.947 接近「没变化」）
     *    这正是用户说的「展现的效果不同」。
     */
    await withApp(async ({ ev, sleep, reload, grab }) => {
      const measure = async (mode) => {
        await reload(mode);
        await ev(SAMPLER);
        await openAccordion(ev, sleep, 'glassBlur');

        const g = await ev(`(function(){
          var slot=document.querySelector('.acc-slot[data-acc-for="glassBlur"]');
          if(!slot) return null;
          var card=slot.querySelector('.acc-glass-card');
          var stage=slot.querySelector('.acc-glass');
          var c=card.getBoundingClientRect();
          return { card:{x:+c.left.toFixed(1),y:+c.top.toFixed(1),
                         w:+c.width.toFixed(1),h:+c.height.toFixed(1)},
            stageBg: getComputedStyle(stage).backgroundColor }; })()`);
        assert.ok(g, '没找到玻璃强度的手风琴预览（.acc-slot[data-acc-for="glassBlur"]）');

        /*
         * ===== 铺一块**与字体无关**的高频底纹（1.5.5 第三次修这条判据）=====
         *
         * 前两版都拿「说明文字」当高频源。CI 上实测暴露了它的致命依赖：
         *
         *   |          | base 边缘能量 | cov | drop  |
         *   | 本机高画质 | 44.61        | 26.22 | 0.588 |
         *   | CI  高画质 | 22.12        | 20.41 | 0.923 |
         *
         * CI 的 base 只有本机的一半 —— runner 上**没有中文字体**，
         * 中文走 fallback 渲染，字形更细、边缘能量更少。分母塌了，
         * 比值自然接近 1。也就是说，这条判据把「玻璃糊不糊」和
         * 「这台机器有没有装 CJK 字体」捆在了一起。
         *
         * 现在改成在台面内铺一条黑白条纹当高频源（z-index 在光晕之上、
         * 卡片之下）：条纹是画出来的，边缘能量与字体、语言、字号全都无关，
         * 而且它的频率固定（3px 黑 / 3px 白），正好是模糊最能体现差异的量级。
         *
         * 量法不变：同一个屏幕矩形，卡片移开 vs 卡片盖上来。
         * 这样测的仍然是「玻璃有没有把底下的细节糊掉」这件事本身。
         */
        const stripe = await ev(`(function(){
          var slot=document.querySelector('.acc-slot[data-acc-for="glassBlur"]');
          var stage=slot.querySelector('.acc-glass');
          var hint=slot.querySelector('.acc-hint');
          var sr=stage.getBoundingClientRect(), hr=hint.getBoundingClientRect();
          var d=document.createElement('div');
          d.id='__stripe_base__';
          d.style.cssText='position:absolute;z-index:1;pointer-events:none;'
            +'left:'+(hr.left-sr.left).toFixed(1)+'px;'
            +'top:'+(hr.top-sr.top).toFixed(1)+'px;'
            +'width:'+hr.width.toFixed(1)+'px;'
            +'height:'+Math.max(24, hr.height).toFixed(1)+'px;'
            +'background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 6px)';
          stage.appendChild(d);
          var r=d.getBoundingClientRect();
          return {x0:+r.left.toFixed(1),y0:+r.top.toFixed(1),
                  x1:+r.right.toFixed(1),y1:+r.bottom.toFixed(1)};
        })()`);
        await sleep(150);

        /* ---- ① 卡片归位：截 base 图 ---- */
        await ev(`(function(){
          var slot=document.querySelector('.acc-slot[data-acc-for="glassBlur"]');
          var card=slot.querySelector('.acc-glass-card');
          card.style.transition='none'; card.style.transform='none'; return 1;})()`);
        await sleep(400);
        const baseB64 = await grab();

        /*
         * ---- ② 把卡片挪到**条纹带内部** ----
         * 落点让卡片左边缘压住条纹左侧，采样窗（卡片内部左侧窄条）必然落在条纹里。
         */
        await ev(`(function(){
          var slot=document.querySelector('.acc-slot[data-acc-for="glassBlur"]');
          var card=slot.querySelector('.acc-glass-card');
          var st=document.getElementById('__stripe_base__');
          var c=card.getBoundingClientRect();
          var sb=st.getBoundingClientRect();
          var cx=sb.left+Math.min(34, sb.width*0.2);
          var cy=sb.top+sb.height/2;
          card.style.transition='none';
          card.style.transform='translate('
            +(cx-(c.left+c.width/2)).toFixed(1)+'px,'
            +(cy-(c.top+c.height/2)).toFixed(1)+'px)';
          return 1;})()`);
        await sleep(500);
        const covB64 = await grab();

        const cr = await ev(`(function(){
          var slot=document.querySelector('.acc-slot[data-acc-for="glassBlur"]');
          var c=slot.querySelector('.acc-glass-card').getBoundingClientRect();
          return {x0:+c.left.toFixed(1),x1:+c.right.toFixed(1),
                  y0:+c.top.toFixed(1),y1:+c.bottom.toFixed(1)};})()`);

        /*
         * 采样窗：卡片**内部左侧窄条**，离边框 ≥6px
         * （圆角与 1px 内亮边会制造假的边缘能量）。
         *
         * 现在窗内必然是黑白条纹，不再需要「避开文字」——
         * 那条约束正是把判据绑在字体上的原因（见上面铺条纹那段注释）。
         */
        const wx0 = Math.round(cr.x0 + 7);
        const wx1 = Math.round(cr.x0 + 22);
        const wy0 = Math.round(cr.y0 + 7);
        const wy1 = Math.round(cr.y1 - 7);

        await ev(SAMPLER);
        await ev(`window.__load(${JSON.stringify(baseB64)})`);
        const baseStats = await ev(`window.__stats(${wx0},${wy0},${wx1},${wy1})`);
        const cardPixDark = [];
        await ev(`window.__load(${JSON.stringify(covB64)})`);
        const covStats = await ev(`window.__stats(${wx0},${wy0},${wx1},${wy1})`);

        /*
         * 卡片区域逐像素（用于 a）：取卡片内部 8px 内缩的一块
         */
        const px0 = Math.round(g.card.x + 8);
        const px1 = Math.round(g.card.x + g.card.w - 8);
        const py0 = Math.round(g.card.y + 8);
        const py1 = Math.round(g.card.y + g.card.h - 8);
        for (let y = py0; y <= py1; y += 3) {
          for (let x = px0; x <= px1; x += 3) {
            cardPixDark.push(await ev(`(function(){
              var c=window.__at(${x},${y});return c||[0,0,0];})()`));
          }
        }

        /*
         * 卡片的 computed backdrop-filter：CI 上要看的第一个事实。
         * 如果它算出来是 `none` 或 blur(0px)，那「不糊字」就有了直接解释，
         * 不必再靠像素比值反推。
         */
        const glassFilter = await ev(`(function(){
          var card=document.querySelector('.acc-slot[data-acc-for=\"glassBlur\"] .acc-glass-card');
          if(!card) return null;
          var cs=getComputedStyle(card);
          var bs=getComputedStyle(document.documentElement);
          return {
            bf: cs.backdropFilter || cs.webkitBackdropFilter || '(unset)',
            wbf: cs.webkitBackdropFilter || '(unset)',
            blurVar: (bs.getPropertyValue('--glass-blur')||'(unset)').trim(),
            strengthVar: (bs.getPropertyValue('--glass-strength')||'(unset)').trim(),
            opacity: cs.opacity
          };})()`);

        return {
          stageBg: g.stageBg, cardPix: cardPixDark,
          baseEdge: baseStats && baseStats.edge,
          covEdge: covStats && covStats.edge,
          drop: (baseStats && covStats && baseStats.edge)
            ? +(covStats.edge / baseStats.edge).toFixed(3) : null,
          glassFilter,
          win: { wx0, wy0, wx1, wy1 },
          cardRect: cr,
        };
      };

      /*
       * 先问一句：这个浏览器到底会不会真的合成 backdrop-filter？
       *
       * 顺序放在最前：如果它根本不合成，下面「糊字」那组断言量到的
       * 就只是「一个透明框盖在字上」，测的不是产品而是浏览器。
       * 那种情况下要**明确 skip 并留痕**，而不是让它红成一条永久噪声
       * （run.sh 的 skip 闸会把这件事记进日志，见 BACKDROP_PROBE 的注释）。
       */
      await ev(BACKDROP_PROBE);
      const cap = await measureBackdrop(ev, sleep, grab, SAMPLER);
      /*
       * 本机 Chrome 159：sharp=191.25 blurred=2.49 ratio=0.013（真合成）
       * CI snap chromium 158 headless：ratio 接近 1（不合成）
       * 阈值 0.5：真合成的实测是 0.013，离它两个数量级；不合成的实测 ≈1。
       * 中间地带没有产品意义，取 0.5 足够稳。
       */
      const canComposite = cap.ratio < 0.5;
      if (!canComposite) {
        console.error('::warning::' + '这个浏览器的 headless 模式不合成 backdrop-filter'
          + '（探针 ratio=' + cap.ratio + '，本机实测 0.013）——'
          + ' ⑥ 的「糊字」断言在本次环境里不成立，按环境受限处理');
      }

      /*
       * 探针元素必须清掉，否则它会出现在后面所有截图里（position:fixed、
       * z-index 极大），把 ①②⑤ 的像素判据全污染。
       */
      await ev(`(function(){var h=document.getElementById('__bf_probe__');
        if(h&&h.parentNode)h.parentNode.removeChild(h);return 1;})()`);
      await sleep(300);

      const high = await measure('high');
      const low = await measure('low');
      /*
       * 无论成败都打一行完整读数 —— CI 上要**一轮就拿全**，不能靠反复猜。
       * 这行只在失败排查时需要，量很小，留在日志里不碍事。
       */
      console.error('::notice::⑥ 读数 high=' + JSON.stringify({
        base: high.baseEdge, cov: high.covEdge, drop: high.drop,
        bf: high.glassFilter && high.glassFilter.bf,
        wbf: high.glassFilter && high.glassFilter.wbf,
        blurVar: high.glassFilter && high.glassFilter.blurVar,
        strength: high.glassFilter && high.glassFilter.strengthVar,
        win: high.win, card: high.cardRect, stage: high.stageBg,
      }) + ' low=' + JSON.stringify({
        base: low.baseEdge, cov: low.covEdge, drop: low.drop,
        bf: low.glassFilter && low.glassFilter.bf,
        win: low.win, stage: low.stageBg,
      }) + ' probe=' + JSON.stringify(cap) + ' canComposite=' + canComposite);

      /*
       * 台面必须真的存在。注意**不要求** isolation:isolate ——
       * 那是本轮加过又拿掉的（加了它两档差反而从 3.11 涨到 29.27，
       * 缘由见 components.css 里 .acc-glass 那段注释）。
       * 这里刻意不写「必须是 isolate」，否则会把一条错误修法钉死。
       */
      assert.ok(high.stageBg !== 'rgba(0, 0, 0, 0)' && high.stageBg !== 'transparent',
        '.acc-glass 必须铺一层半透明台面（卡片要在它上面采样），实测 background 是 '
        + high.stageBg + ' —— 1.5.4 这里是 transparent');
      /*
       * getComputedStyle 会把 color-mix() 解析成两种形式：
       *   rgb(241, 238, 234)                 —— 不透明
       *   color(srgb 0.945 0.933 0.917 / .88) —— 带 alpha（本机实测是这种）
       * 两种都要认，只认 rgba() 会得到 alpha=-1 的假失败（本轮踩过）。
       */
      const a = (() => {
        const c = high.stageBg;
        const slash = c.match(/\/\s*([\d.]+)\s*\)/);
        if (slash) return Number(slash[1]);
        const rgba = c.match(/rgba\([^)]*,\s*([\d.]+)\s*\)/);
        if (rgba) return Number(rgba[1]);
        if (/^rgb\(/.test(c)) return 1;
        return -1;
      })();
      assert.ok(a > 0.5 && a < 0.9,
        '台面不透明度应当落在「足以遮住祖先滤镜差异、又不至于把光晕盖没」之间，'
        + '实测 alpha=' + a + '（background ' + high.stageBg + '）');

      /* ---- a. 两档卡片区域逐像素差 ---- */
      assert.equal(high.cardPix.length, low.cardPix.length,
        '两档采样点数不一致（' + high.cardPix.length + ' vs ' + low.cardPix.length + '）');
      assert.ok(high.cardPix.length > 50,
        '卡片区域采样点太少（' + high.cardPix.length + '），断言不可靠');
      let tot = 0;
      let worst = 0;
      for (let i = 0; i < high.cardPix.length; i += 1) {
        const p = high.cardPix[i];
        const q = low.cardPix[i];
        const d = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]);
        tot += d;
        if (d > worst) worst = d;
      }
      const mean = +(tot / high.cardPix.length).toFixed(2);
      assert.ok(mean < 12,
        '高低画质下玻璃卡片区域平均色差 ' + mean + '（要求 < 12），最大 ' + worst
        + ' —— 1.5.4 实测是 41.03');

      /* ---- b. 糊字效果：两档都要真的糊，且程度接近 ---- */
      assert.ok(high.drop != null && low.drop != null,
        '没算出糊字比值（采样失败）：high=' + high.drop + ' low=' + low.drop);

      /*
       * 这一组断言的前提是「这个浏览器会合成 backdrop-filter」。
       * 不合成时量到的 drop 恒 ≈1（本机删掉台面时是 0.947，CI 是 0.923）——
       * 那是浏览器的性质，不是产品的性质。所以在这种环境里**跳过而不是变红**，
       * 并把为什么写进日志，由 run.sh 的 skip 闸把这件事记录下来。
       */
      if (!canComposite) {
        console.error('::notice::' + '⑥ 的「糊字」组提前结束：本次浏览器不合成 backdrop-filter'
          + '（探针 ratio=' + cap.ratio + '；实测 drop 高 ' + high.drop
          + ' / 低 ' + low.drop + '）。两档一致性判据（a）已经通过，'
          + '真正要验的「高低画质看起来一样」不依赖这条浏览器能力');
        return;
      }

      /*
       * 失败时把**判断所需的事实**一起打出来，而不是只报一个比值。
       *
       * 这条在 CI 上连续两轮漏报（探针判成「会合成」，drop 仍是 0.923），
       * 说明我前一个假设（不合成）是错的。按本仓库的规矩，猜错之后不许再猜
       * 第二个 —— 把能定点问题的数字先摆出来：
       *   · 卡片的实际 computed backdrop-filter（是不是真的还在、
       *     有没有被 min()/calc() 算成 0）；
       *   · 两档各自的 base/cov 边缘能量绝对值（比值会掩盖两侧都塌的情况）；
       *   · 采样窗的坐标（有没有整块落在卡片外/文字外）；
       *   · --glass-blur 的实际值（滑块默认值变了会让模糊量变，但不该为 0）。
       */
      if (high.drop >= 0.75) {
        console.error('::error::⑥ 诊断：'
          + 'high=' + JSON.stringify({ base: high.baseEdge, cov: high.covEdge, drop: high.drop })
          + ' low=' + JSON.stringify({ base: low.baseEdge, cov: low.covEdge, drop: low.drop })
          + ' glassFilter=' + JSON.stringify(high.glassFilter)
          + ' win=' + JSON.stringify(high.win)
          + ' card=' + JSON.stringify(high.cardRect));
      }
      assert.ok(high.drop < 0.75,
        '高画质下玻璃**没有**把卡片底下的字糊掉：drop=' + high.drop
        + '（要求 < 0.75；接近 1 表示覆盖前后几乎没差别）'
        + '。删掉台面时本机实测 0.947，有台面时 0.588'
        + '。本次实测 base=' + high.baseEdge + ' cov=' + high.covEdge
        + '；卡片 backdrop-filter=' + JSON.stringify(high.glassFilter));
      assert.ok(low.drop < 0.75,
        '低画质下玻璃没有糊字：drop=' + low.drop);
      const gap = Math.abs(high.drop - low.drop);
      assert.ok(gap < 0.12,
        '高低画质的糊字程度差 ' + gap.toFixed(3) + '（要求 < 0.12）：高 '
        + high.drop + ' / 低 ' + low.drop + ' —— 这正是用户说的「展现的效果不同」');
    });
  });

/* ============================================================
   工具：从 app.js 里抠一个函数体
   ============================================================ */

/**
 * 从源码里取出 `function NAME(...) { ... }` 的**函数体**（不含签名）。
 *
 * 为什么不用正则一路匹配到 `\n  }`：函数体里有嵌套块、模板字符串、
 * 对象字面量里的花括号。这里做真正的大括号配对，并且跳过
 * 字符串 / 模板串 / 注释，避免 `'}'` 或 `// }` 造成误判
 * （与 tests/i18n-skip-sel.test.js 里那套 extractFunctionBody 同一思路）。
 */
function extractFunctionDecl(src, name) {
  const body = extractFunction(src, name);
  if (!body) return '';
  const sigAt = src.indexOf('function ' + name + '(');
  const braceAt = src.indexOf('{', sigAt);
  return src.slice(sigAt, braceAt) + '{' + body + '}';
}

function extractFunction(src, name) {
  const sig = 'function ' + name + '(';
  const at = src.indexOf(sig);
  if (at < 0) return '';
  let i = src.indexOf('{', at);
  if (i < 0) return '';
  const start = i;
  let depth = 0;
  let mode = null;   // null | "'" | '"' | '`' | 'line' | 'block'
  for (; i < src.length; i += 1) {
    const c = src[i];
    const nx = src[i + 1];
    if (mode === 'line') { if (c === '\n') mode = null; continue; }
    if (mode === 'block') { if (c === '*' && nx === '/') { mode = null; i += 1; } continue; }
    if (mode === "'" || mode === '"' || mode === '`') {
      if (c === '\\') { i += 1; continue; }
      if (c === mode) mode = null;
      continue;
    }
    if (c === '/' && nx === '/') { mode = 'line'; i += 1; continue; }
    if (c === '/' && nx === '*') { mode = 'block'; i += 1; continue; }
    if (c === "'" || c === '"' || c === '`') { mode = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return '';
}
