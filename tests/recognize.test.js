/*
 * 听歌识曲（app/js/recognize.js）的前端测试。
 *
 * ===== 为什么要有这个文件（1.4.0 审查 M-5）=====
 *
 * 1.4.0 全 tests/ 里只有 server-security.test.js 测了 `assertAudioMatchPath`
 * 一个路径常量；recognize.js（381 行）、afp.js（1512 行）、audioMatch 请求体、
 * 五条失败文案分支**零覆盖**。于是：
 *
 *   桌面端识曲 100% 失败（Rust 缺 audio_match）—— 260/260 全绿；
 *   英文界面识别出的歌名被翻译 —— 260/260 全绿。
 *
 * 测试全绿而功能全坏，不是测试少写了几条，是**测的东西和用户走的路
 * 不重合**。这个文件只做一件事：把用户点「识曲」按钮后真正会走的那条
 * 分支链，用可断言的方式走一遍。
 *
 * 跑法：node --test tests/recognize.test.js（或 bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'app/js/recognize.js'), 'utf8');

/**
 * 在一个干净的假 window 里装载 recognize.js。
 *
 * 为什么用 vm 而不是 require：recognize.js 是挂到 window 上的 IIFE
 * （浏览器脚本，不是 CommonJS 模块），直接用 Function 求值最贴近真实加载方式，
 * 也不需要为测试给生产代码加 module.exports。
 *
 * @param {object} opt
 * @param {object|null} opt.native  RippleNative 桥（null = 没有桌面桥）
 * @param {boolean} opt.engine     指纹引擎是否就绪
 * @param {boolean} opt.mic        getUserMedia 是否存在
 * @param {function} opt.captureAudio  覆盖桥的 captureAudio 行为
 * @param {function} opt.getUserMedia  覆盖 getUserMedia 行为
 * @param {Array} opt.srcReplace   对源码做就地替换（见 loadReplaced）
 */
function load(opt) {
  const o = opt || {};
  const win = {};
  win.window = win;
  win.console = { log() {}, warn() {}, error() {} };

  const logs = [];
  win.Log = {
    add(tag, msg) {
      logs.push({ tag, msg });
    },
    err() {},
  };

  let gumCalls = 0;
  const gumImpl = o.getUserMedia || (() => Promise.reject(new Error('no mic in test')));
  win.navigator = o.mic === false
    ? {}
    : {
        mediaDevices: {
          getUserMedia: (...a) => {
            gumCalls++;
            return gumImpl(...a);
          },
        },
      };

  /* ===== 假 AudioContext：能真的吐样本（1.4.0 审查 N-6）=====
   *
   * 旧写法里 `createScriptProcessor()` 返回一个 `onaudioprocess` **恒为
   * null** 的对象 —— 生产代码挂上去的处理器永远不会被调用，于是
   * `webListen()` 的成功路径（拼 48000 点 → 算指纹 → 返回 rawdata）
   * 在测试里**一次都没跑过**。实测后果：把 8 kHz 改成 44100、
   * 把桌面端 s16 的 lo/hi 调换，17 条测试照样全绿。
   *
   * 现在这个假 AudioContext 干三件事：
   *   · 记住构造参数（测试要断言 sampleRate 是 8000，而不是相信注释）；
   *   · 把 createScriptProcessor 的返回值登记到 `audio.procs`，
   *     测试通过 `audio.feed(Float32Array)` 手动灌一块样本；
   *   · 指纹引擎把收到的 Float32Array 留一份，测试可断言「进去的
   *     就是喂进去的」（守住 48000 点、截断、不乱补零）。
   *
   * 为什么不给生产代码加测试专用钩子（比如 `if (window.__TEST__)`）：
   * 生产代码里每多一个测试分支，就多一条「测试跑的和用户跑的不是
   * 同一份代码」的路。这里反过来 —— 假对象在测试侧，生产代码零改动。
   */
  const audio = {
    ctxs: [],
    procs: [],
    fpInputs: [],
    opts: [],
    /**
     * 往当前 ScriptProcessor 灌一块样本。
     *
     * 顺序是**同步**的：生产代码的 onaudioprocess 里只做 push 和计数，
     * 没有 await，所以灌完就能立刻检查 collected。
     * @param {Float32Array|number[]} samples
     * @returns {boolean} 有没有真的喂进处理器（没挂上处理器时返回 false）
     */
    feed(samples) {
      const proc = audio.procs[audio.procs.length - 1];
      if (!proc || typeof proc.onaudioprocess !== 'function') return false;
      proc.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
      return true;
    },
  };
  win.AudioContext = function AudioContext(opts) {
    this.opts = opts || {};
    audio.opts.push(this.opts);
    audio.ctxs.push(this);
    this.state = 'running';
    this.sampleRate = (opts && opts.sampleRate) || 44100;
    this.destination = {};
    this.resume = () => Promise.resolve();
    this.close = () => Promise.resolve();
    this.createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    this.createScriptProcessor = () => {
      const proc = { onaudioprocess: null, connect() {}, disconnect() {} };
      audio.procs.push(proc);
      return proc;
    };
  };

  win.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
  win.atob = (s) => Buffer.from(s, 'base64').toString('binary');
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;

  /*
   * 提交链路的桩（1.4.2 / 沿袭 N-15）。
   *
   * `available()` 现在除了「能听」还要判「能交」——mode 必须是 native 或
   * proxy，否则按钮不该显示（以前会显示出来、点完转 6 秒再报「在线功能未启用」）。
   * 测试默认给 native（这是桌面端 / APK 的常态），需要验证「不可用」的用例
   * 传 `neteaseMode: 'none'` 显式覆盖。
   */
  win.Netease = { mode: o.neteaseMode === undefined ? 'native' : o.neteaseMode };

  /* 指纹引擎：createBuffer 返回一个「已就绪」的假 Module，并记录输入 */
  win.RippleAFP = {
    createBuffer: () => ({
      ExtractQueryFP: (buf) => {
        /* 留一份输入：webListen 必须把恰好 48000 个点交进来 */
        audio.fpInputs.push(Float32Array.from(new Float32Array(buf)));
        return {
          size: () => 8,
          get: (i) => (i % 2 === 0 ? 1 : -1),
        };
      },
    }),
  };
  win.__RIPPLE_AFP_WASM_URL__ = 'blob:test';

  if (o.engine === false) win.RippleAFP = undefined;

  if (o.native !== null) {
    win.RippleNative = Object.assign(
      {
        platform: 'desktop',
        captureAudio: () => Promise.resolve({ ok: false, kind: 'unsupported', detail: 'stub' }),
      },
      o.native || {}
    );
    if (o.captureAudio) win.RippleNative.captureAudio = o.captureAudio;
  }

  let src = SRC;
  if (o.srcReplace) {
    for (const [re, to] of o.srcReplace) {
      const before = src;
      src = src.replace(re, to);
      /*
       * 锚点漂了要**当场报错**，不能安静地打空补丁 —— 否则「超时测试」
       * 会因为源码里已经找不到那个常量而退化成「跑生产代码的真实 30 秒」，
       * 测试要么超时要么用错的超时值，看起来还在跑。
       * 这与 tests/i18n.test.js 里 breakEngine 的做法是同一个原则。
       */
      if (src === before) {
        throw new Error(
          '源码替换锚点漂了：' + re + ' 在 app/js/recognize.js 里已经匹配不到。' +
          '改常量名/写法时请同步更新 tests/recognize.test.js 里的替换规则。'
        );
      }
    }
  }

  /*
   * 在独立的 vm context 里跑，避免测试之间互相污染 window 上的状态
   * （recognize.js 有模块级变量：运行时的 promise 缓存等）。
   */
  const ctx = vm.createContext(win);
  vm.runInContext(src, ctx, { filename: 'recognize.js' });
  return { win, logs, audio, gumCalls: () => gumCalls };
}

/**
 * 把 recognize.js 的**超时时间**改短之后再装载。
 *
 * 为什么不在生产代码里开一个「测试可调超时」的口子：
 * 那会让生产代码多一条只有测试才走的分支（同 N-6 的注释）。
 * 这里改的是**内存里的源码副本**，仓库文件零改动 —— 而且替换锚点
 * 找不到时 load() 会抛错，不会静默放过。
 *
 * @param {object} opt 同 load()，额外可传 authMs / guardMs
 */
function loadFastTimeouts(opt) {
  const o = opt || {};
  return load(Object.assign({}, o, {
    srcReplace: [
      [/const AUTH_TIMEOUT_MS = \d+;/, 'const AUTH_TIMEOUT_MS = ' + (o.authMs || 60) + ';'],
      [/const GUARD_TIMEOUT_MS = \d+;/, 'const GUARD_TIMEOUT_MS = ' + (o.guardMs || 60) + ';'],
    ],
  }));
}

/** 等一个条件成立（用于等生产代码挂上 ScriptProcessor 之后再灌样本） */
async function waitFor(fn, what, timeoutMs) {
  const limit = timeoutMs || 2000;
  const t0 = Date.now();
  while (Date.now() - t0 < limit) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('等待超时：' + what);
}


/** 造一个「合法」的 6 秒 PCM：96000 字节 s16le，全 0 也算合法（非 silent 由桥决定） */
function fakePcm() {
  const buf = Buffer.alloc(96000);
  /* 填一点非零值，避免下游误判 */
  for (let i = 0; i < buf.length; i += 2) buf.writeInt16LE(1000, i);
  return buf.toString('base64');
}

/* =============================================================
 * 1. available() —— 按钮该不该出现
 * ============================================================= */

test('available：桌面桥齐全时返回 true（这是 B-1 的前提：按钮会显示）', () => {
  const { win } = load({ native: { captureAudio: () => Promise.resolve({ ok: true, pcm: fakePcm(), silent: false }) } });
  assert.equal(win.Recognize.available(), true);
  assert.equal(win.Recognize.desktopCaptureReady(), true);
});

/*
 * N-15（1.4.0-2 报出、1.4.2 修）：光能听不够，还得能交。
 *
 * 以前 available() 只判「引擎 + 麦克风 + 桌面端排除」三件事，不判提交链路。
 * mode 为 'none'（在线功能没启用）时按钮照样显示，用户点下去录满 6 秒，
 * 最后一步才抛「在线功能未启用」—— 白等一轮还以为是识别不准。
 */
test('available：在线功能未启用（mode=none）时返回 false，不给点了必失败的按钮', () => {
  const { win } = load({
    neteaseMode: 'none',
    native: { captureAudio: () => Promise.resolve({ ok: true, pcm: fakePcm(), silent: false }) },
  });
  assert.equal(win.Recognize.available(), false);
});

test('available：proxy 通道（网页版 / 桌面端走 server.js）也算可用', () => {
  const { win } = load({ neteaseMode: 'proxy', mic: true });
  assert.equal(win.Recognize.available(), true);
});

test('available：没有指纹引擎时返回 false（引擎都没起来，按钮不该出现）', () => {
  const { win } = load({ engine: false, native: { platform: 'desktop' } });
  assert.equal(win.Recognize.available(), false);
});

test('available：既无桌面桥也无麦克风时返回 false', () => {
  const { win } = load({ native: null, mic: false });
  assert.equal(win.Recognize.available(), false);
});

test('desktopCaptureReady：桥存在但 platform 不是 desktop 时为 false（不被误判成桌面）', () => {
  const { win } = load({ native: { platform: 'android' } });
  assert.equal(win.Recognize.desktopCaptureReady(), false);
});

/* =============================================================
 * 2. listen() 的分派与回退 —— B-3 的直接回归
 * ============================================================= */

test('listen：桌面环回 unsupported 时必须回退网页层麦克风（B-3）', async () => {
  /*
   * 这是 Windows 的真实形状：WebView2 有麦克风（getUserMedia 可用），
   * 但 Rust 侧环回返回 Unsupported。旧实现直接抛错、getUserMedia 零调用，
   * 用户看到「这台机器不支持系统环回」——而麦克风明明是好的。
   */
  const { win, gumCalls } = load({
    native: { platform: 'desktop' },
    captureAudio: () => Promise.resolve({ ok: false, kind: 'unsupported', detail: 'Windows 未实现' }),
  });
  await assert.rejects(() => win.Recognize.listen());
  assert.ok(gumCalls() > 0, 'unsupported 时必须回退到 webListen（getUserMedia 应被调用）');
});

test('listen：tool-missing 也回退（缺 parec 但网页层麦克风可能可用）', async () => {
  const { win, gumCalls } = load({
    captureAudio: () => Promise.resolve({ ok: false, kind: 'tool-missing', detail: '缺 parec' }),
  });
  await assert.rejects(() => win.Recognize.listen());
  assert.ok(gumCalls() > 0, 'tool-missing 时必须回退');
});

test('listen：silent 不回退（没在放歌时换麦克风只会让用户多等 6 秒）', async () => {
  const { win, gumCalls } = load({
    captureAudio: () => Promise.resolve({ ok: true, silent: true, pcm: fakePcm() }),
  });
  await assert.rejects(
    () => win.Recognize.listen(),
    (e) => {
      assert.equal(e.kind, 'silent');
      assert.match(e.message, /没有正在播放的音频/);
      return true;
    }
  );
  assert.equal(gumCalls(), 0, 'silent 属于业务结果，不该回退麦克风');
});

test('listen：no-data 不回退', async () => {
  const { win, gumCalls } = load({
    captureAudio: () => Promise.resolve({ ok: false, kind: 'no-data', detail: 'x' }),
  });
  await assert.rejects(() => win.Recognize.listen());
  assert.equal(gumCalls(), 0);
});

test('listen：timeout 不回退', async () => {
  const { win, gumCalls } = load({
    captureAudio: () => Promise.resolve({ ok: false, kind: 'timeout', detail: 'x' }),
  });
  await assert.rejects(() => win.Recognize.listen());
  assert.equal(gumCalls(), 0);
});

/* =============================================================
 * 3. 错误必须带结构化 kind —— H-7 的直接回归
 * ============================================================= */

test('错误对象带 kind，上层不必去匹配中文文案（H-7）', async () => {
  const cases = [
    [{ ok: false, kind: 'unsupported' }, 'unsupported'],
    [{ ok: false, kind: 'tool-missing' }, 'tool-missing'],
    [{ ok: false, kind: 'no-data' }, 'no-data'],
    [{ ok: false, kind: 'timeout' }, 'timeout'],
    [{ ok: true, silent: true }, 'silent'],
  ];
  for (const [result, expectKind] of cases) {
    const { win } = load({ captureAudio: () => Promise.resolve(result) });
    /* 只调 desktopListen，避开 listen 的回退逻辑干扰 */
    await assert.rejects(
      () => win.Recognize.desktopListen(),
      (e) => {
        assert.equal(e.kind, expectKind, `kind 应为 ${expectKind}，实际 ${e.kind}`);
        return true;
      }
    );
  }
});

test('未知 kind 也带 kind（不吞成笼统错误）', async () => {
  const { win } = load({
    captureAudio: () => Promise.resolve({ ok: false, kind: 'something-new', detail: '?' }),
  });
  await assert.rejects(
    () => win.Recognize.desktopListen(),
    (e) => {
      assert.equal(e.kind, 'something-new');
      return true;
    }
  );
});

test('桥本身抛异常时当作 unsupported（这条通路不可用，可回退）', async () => {
  const { win } = load({
    captureAudio: () => Promise.reject(new Error('IPC broken')),
  });
  await assert.rejects(
    () => win.Recognize.desktopListen(),
    (e) => {
      assert.equal(e.kind, 'unsupported');
      return true;
    }
  );
});

test('内部细节只进日志，不进用户文案（诊断信息归日志）', async () => {
  const { win, logs } = load({
    captureAudio: () =>
      Promise.resolve({ ok: false, kind: 'tool-missing', detail: 'parec: command not found' }),
  });
  await assert.rejects(
    () => win.Recognize.desktopListen(),
    (e) => {
      assert.ok(!e.message.includes('parec'), '用户文案里不该出现 parec 这类诊断串');
      return true;
    }
  );
  assert.ok(
    logs.some((l) => String(l.msg).includes('parec')),
    'detail 必须写进日志（否则排查时看不到真正原因）'
  );
});

/* =============================================================
 * 4. 成功路径的形状：Rust 的 s16le base64 → Float32 → 指纹 → 请求体
 * ============================================================= */

test('desktopListen 成功时返回 {rawdata, duration}，且 rawdata 是合法 base64', async () => {
  const { win } = load({
    captureAudio: () => Promise.resolve({ ok: true, silent: false, pcm: fakePcm() }),
  });
  const r = await win.Recognize.desktopListen();
  assert.ok(r && typeof r.rawdata === 'string' && r.rawdata.length > 0, 'rawdata 不能为空');
  assert.match(r.rawdata, /^[A-Za-z0-9+/]+={0,2}$/, 'rawdata 必须是合法 base64');
  assert.equal(r.duration, 6, 'duration 必须等于实际取样秒数（否则上游回 noMatchReason:10）');
});

test('desktopListen 拒绝过短 PCM（长度契约不能默默放过）', async () => {
  /*
   * Rust 侧保证 96000 字节 = 48000 个 8kHz 样本。若桥给的比这短，
   * 旧实现会读到 NaN/undefined 继续算指纹 → 得到一个垃圾指纹 →
   * 上游永远 noMatchReason:10，而日志里什么线索都没有。
   */
  const { win } = load({
    captureAudio: () => Promise.resolve({ ok: true, silent: false, pcm: 'AAAA' }),
  });
  await assert.rejects(
    () => win.Recognize.desktopListen(),
    (e) => {
      assert.ok(/采集|音频|长度|空/.test(e.message), `应给出可理解的错误，实际：${e.message}`);
      return true;
    }
  );
});

/* =============================================================
 * 4b. webListen() 成功路径 —— 1.4.0 审查 N-6 的直接回归
 *
 * 这一节以前**完全不存在**：假 AudioContext 的 onaudioprocess 恒为 null，
 * 生产代码挂上去的处理器一次都不会被调用，于是 webListen() 的成功路径
 * （灌样本 → 拼 48000 点 → 算指纹 → 返回 rawdata）在任何测试里都没跑过。
 * 实测代价：把 8 kHz 改成 44100、把桌面端 s16 的 lo/hi 调换，17 条测试
 * 照样全绿 —— Android 与网页版是 1.4.0 的主战场，而它们的主路径无防线。
 * ============================================================= */

/** 造一个假的 MediaStream：只关心「track 有没有被 stop」 */
function fakeStream() {
  const tracks = [{ stop() { stopped++; } }];
  let stopped = 0;
  return {
    tracks,
    get stoppedCount() { return stopped; },
    getTracks: () => tracks,
  };
}

/** 造一块有辨识度的样本：值和下标绑定，方便断言「喂进去的就是收进来的」 */
function ramp(n, from) {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = ((from || 0) + i) / 1000;
  return a;
}

test('webListen 成功路径：灌 48000 点后返回 {rawdata, duration:6}（N-6 的核心缺口）', async () => {
  const stream = fakeStream();
  const { win, audio } = load({
    native: null,
    getUserMedia: () => Promise.resolve(stream),
  });

  const p = win.Recognize.webListen();
  /* 等生产代码挂上 ScriptProcessor（它是在 await getUserMedia 之后才建的） */
  await waitFor(() => audio.procs.length > 0 && typeof audio.procs[0].onaudioprocess === 'function',
    'webListen 挂上 onaudioprocess');

  /*
   * 按生产代码真实的块大小（createScriptProcessor(4096,1,1)）灌。
   * 48000 / 4096 = 11.72，所以第 12 块灌完就越过 48000 —— 生产代码应当
   * 在那一刻立刻 resolve（不等 CAPTURE_MS 的 6.6 秒），这正是「不要真等
   * 6 秒」的短路。
   */
  const fed = [];
  for (let i = 0; i < 12; i++) {
    const chunk = ramp(4096, i * 4096);
    fed.push(chunk);
    assert.equal(audio.feed(chunk), true, '第 ' + (i + 1) + ' 块应喂进 onaudioprocess');
  }

  const r = await p;
  assert.ok(r && typeof r.rawdata === 'string' && r.rawdata.length > 0, 'rawdata 不能为空');
  assert.match(r.rawdata, /^[A-Za-z0-9+/]+={0,2}$/, 'rawdata 必须是合法 base64');
  assert.equal(r.duration, 6, 'duration 必须等于实际取样秒数（否则上游回 noMatchReason:10）');
  assert.equal(stream.stoppedCount, 1, '成功返回后也必须停掉麦克风 track（否则麦克风灯不灭）');

  /* 进指纹的必须恰好是 48000 个点，而且是喂进去的前 48000 个（多了截掉） */
  assert.equal(audio.fpInputs.length, 1, '应当只算一次指纹');
  assert.equal(audio.fpInputs[0].length, 48000, 'ExtractQueryFP 必须收到恰好 48000 个点');
  const flat = new Float32Array(48000);
  let off = 0;
  for (const c of fed) {
    const n = Math.min(c.length, 48000 - off);
    flat.set(c.subarray(0, n), off);
    off += n;
    if (off >= 48000) break;
  }
  for (let i = 0; i < 48000; i += 997) {
    assert.ok(Math.abs(audio.fpInputs[0][i] - flat[i]) < 1e-6,
      `第 ${i} 个点必须原样透传（实际 ${audio.fpInputs[0][i]}，期望 ${flat[i]}）`);
  }
});

test('webListen 必须用 8 kHz 的 AudioContext（文件头第 1 条实测铁律，N-6）', async () => {
  /*
   * 这条是 N-6 里「变异测试全绿」那两个突变点的运行时防线。
   * 注意断言的是**构造参数**，不是生产代码里的常量 —— 有人把
   * `new AC({ sampleRate: SAMPLE_RATE })` 改成 44100 时这里立刻红，
   * 而注释和常量都还写着 8000，靠读代码是看不出来的。
   */
  const stream = fakeStream();
  const { win, audio } = load({
    native: null,
    getUserMedia: () => Promise.resolve(stream),
  });
  const p = win.Recognize.webListen();
  await waitFor(() => audio.procs.length > 0, 'webListen 建好 ScriptProcessor');
  for (let i = 0; i < 12; i++) audio.feed(ramp(4096, i * 4096));
  await p.catch(() => {});
  assert.equal(audio.opts.length, 1, 'webListen 应当只建一个 AudioContext');
  assert.equal(audio.opts[0].sampleRate, 8000,
    'AudioContext 必须用 8000 Hz：换别的值（哪怕之后自己抽点）实测指纹全部对不上');
});

test('desktopListen 的 s16le 解出的是正确数值（lo 在前，N-6 的第二个突变点）', async () => {
  /*
   * 变异测试实测过：把 `(hi << 8) | lo` 颠倒成 `(lo << 8) | hi`，旧测试
   * 17 条全绿。原因是成功路径只断言了「rawdata 是合法 base64」——
   * 字节序颠倒之后指纹当然还是合法的 base64，只是内容全错、上游必回
   * noMatchReason:10。所以这里反过来钉死**数值**：
   * 造已知的 s16 序列，断言进指纹的 Float32 逐个对得上（除以 32768 归一化）。
   */
  const N = 48000;
  const buf = Buffer.alloc(N * 2);
  const expect = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    /* 取有正有负、且高低字节都不为零的值，交换字节序一定露馅 */
    const v = ((i * 7) % 20000) - 10000;
    buf.writeInt16LE(v, i * 2);
    expect[i] = v / 32768;
  }
  const { win, audio } = load({
    captureAudio: () => Promise.resolve({ ok: true, silent: false, pcm: buf.toString('base64') }),
  });
  await win.Recognize.desktopListen();

  assert.equal(audio.fpInputs.length, 1, '应当只算一次指纹');
  const got = audio.fpInputs[0];
  assert.equal(got.length, N, '进指纹的点数必须等于 SAMPLE_COUNT');
  for (let i = 0; i < N; i += 331) {
    assert.ok(Math.abs(got[i] - expect[i]) < 1e-6,
      `第 ${i} 个样本解错了：实际 ${got[i]}，期望 ${expect[i]}（s16 是小端，低字节在前）`);
  }
});

/* =============================================================
 * 4c. N-1：授权阶段兜底必须装在 getUserMedia 之前 + 迟到的 stream 必须关掉
 * ============================================================= */

test('getUserMedia 永久不 settle 时，webListen 必须在授权阶段超时（N-1 blocker）', async () => {
  /*
   * 这是 N-1 的原始复现：旧代码唯一的那道 30 秒兜底装在
   * `await getUserMedia` **之后**，而 getUserMedia 是整条链路上唯一可能
   * 永久不 settle 的一步（Android 的 onPermissionRequest → 系统权限框
   * → onRequestPermissionsResult 三方握手，任一环断了就永远挂着）。
   * 结果：Promise 永不 settle、finally 永不执行、app.js 的 busy 永远 true，
   * 按钮永远转圈且没有任何提示。
   *
   * 这里把超时改成 60ms（改的是内存里的源码副本），用一个永不 resolve
   * 的 getUserMedia 复现「授权挂起」。外层再加一道 2 秒硬截止：
   * 万一有人把兜底又挪回 getUserMedia 之后，这条会**明确报错**，
   * 而不是把整个测试进程挂死。
   */
  const { win } = loadFastTimeouts({
    native: null,
    getUserMedia: () => new Promise(() => {}),
    authMs: 60,
  });

  const deadline = new Promise((_, rej) =>
    setTimeout(() => rej(new Error('webListen 在授权阶段没有超时：兜底又装到 getUserMedia 之后了（N-1 回归）')), 2000));

  await assert.rejects(
    () => Promise.race([win.Recognize.webListen(), deadline]),
    (e) => {
      assert.equal(e.kind, 'no-data', '授权超时应当带结构化 kind（上层按 kind 给用户文案）');
      return true;
    }
  );
});

test('兜底 reject 之后 getUserMedia 才 resolve 时，必须立刻 stop 掉那个迟到的 stream（N-1）', async () => {
  /*
   * 时序：authTimer(60ms) 先 reject，finally 跑完（那一刻 stream 还是 null，
   * 没有 track 可停）→ 150ms 时 getUserMedia 才 resolve。
   *
   * Promise.race 只认第一个结果，后到的 resolve 没人观察 —— 如果不补
   * 「aborted 标志 + resolve 后立刻 stop」，麦克风就会一直开着录到页面关闭
   * （状态栏图标不灭、还费电）。这条断言的就是「迟到的 stream 也被关掉」。
   */
  const stream = fakeStream();
  const { win, logs } = loadFastTimeouts({
    native: null,
    getUserMedia: () => new Promise((res) => setTimeout(() => res(stream), 150)),
    authMs: 60,
  });

  await assert.rejects(() => win.Recognize.webListen(), (e) => {
    assert.equal(e.kind, 'no-data');
    return true;
  });
  assert.equal(stream.stoppedCount, 0, 'reject 那一刻还没有 stream，不可能已经停过');

  /* 等迟到的 resolve 到达并走完 then 里的清理 */
  await waitFor(() => stream.stoppedCount > 0, '迟到的 stream 被 stop()', 1000);
  assert.equal(stream.stoppedCount, 1, '迟到的 stream 必须被停掉，且只停一次');
  /*
   * 顺带守日志：这条分支在真机上**极难复现**（要权限框卡住 + 用户不管它），
   * 出事时唯一的线索就是日志里这一行。不写日志的清理等于不可排障。
   */
  assert.ok(
    logs.some((l) => /兜底之后才 resolve/.test(String(l.msg))),
    '迟到的 stream 被丢弃时必须留一条日志（否则真机上无法判断麦克风为什么自己关了）'
  );
});

test('采集阶段一次样本都收不到时，采集兜底 reject（与授权兜底分开的两道之一）', async () => {
  /*
   * 这一支覆盖「麦克风已授权、但 onaudioprocess 一次都不触发」：
   * 旧代码只有这一道兜底，且装错了位置；现在它与授权兜底是两道独立计时器。
   * 这里 authMs 给得很宽、guardMs 给 80ms，断言超时来自**采集阶段**
   * （日志能区分：授权阶段那条会写 getUserMedia 未返回）。
   */
  const stream = fakeStream();
  const { win, logs } = loadFastTimeouts({
    native: null,
    getUserMedia: () => Promise.resolve(stream),
    authMs: 5000,
    guardMs: 80,
  });

  await assert.rejects(() => win.Recognize.webListen(), (e) => {
    assert.equal(e.kind, 'no-data');
    assert.match(e.message, /没有采集到音频/);
    return true;
  });
  assert.ok(
    !logs.some((l) => /getUserMedia 超过/.test(String(l.msg))),
    '这条不该是「授权阶段超时」：getUserMedia 明明立刻 resolve 了'
  );
  assert.equal(stream.stoppedCount, 1, '采集失败也必须停掉麦克风 track');
});

/* =============================================================
 * 5. 源码级护栏：这两个坑不能再回来
 * ============================================================= */

test('recognize.js 不得再按中文文案正则判断错误类型（H-7 的源码级防线）', () => {
  /*
   * 上面那些用例守的是当前行为；这条守的是「不许退回按文案猜」的形状。
   * 允许出现中文（用户文案本来就要有），但不允许对 e.message 做正则分支。
   */
  const src = SRC;
  assert.ok(
    !/\.test\(\s*msg\s*\)/.test(src),
    'recognize.js 里出现了对 msg 的正则匹配 —— 错误分类必须走 kind'
  );
});

test('桌面采集失败时，desktopListen 抛的错必须带 kind 属性', () => {
  /* 结构检查：源码里必须有 captureError 这个挂 kind 的工厂，且被真正使用 */
  assert.ok(/function captureError/.test(SRC), '缺少 captureError 包装函数');
  assert.ok((SRC.match(/captureError\(/g) || []).length >= 5, 'captureError 应覆盖各失败分支');
  assert.ok(/\.kind\s*=\s*kind/.test(SRC), 'captureError 必须真的把 kind 挂到错误对象上');
});

/* =============================================================
 * 6. 源码级元测试（1.4.0 审查 N-6 要求的第二层）
 *
 * 上面 4b 那几条守的是**当前行为**（跑真的代码、断言输出）。这一节守的是
 * **形状** —— 因为行为测试有一个致命弱点是「可能被一起改绿」：
 * 有人把 sampleRate 改成 44100、同时把断言里的 8000 也改掉，行为测试照样全绿。
 * 形状测试则要求「这个关键锚点必须还在源码里」，改动成本高得多。
 *
 * 断言刻意写**宽松**：只要求语义等价，不锁死空格和写法（比如
 * `new AC({sampleRate: SAMPLE_RATE})` 与 `new AC({ sampleRate: SAMPLE_RATE })`
 * 都通过）。但**找不到锚点时必须报错**——参照 tests/i18n.test.js 的
 * breakEngine 原则：锚点漂了就当场失败，绝不安静地打一个空补丁。
 * ——空补丁比没有测试更糟：它会让人误以为这里还有防线。
 * ============================================================= */

/**
 * 去掉注释后的 recognize.js 源码，供源码级护栏用。
 *
 * 为什么必须去注释：这份源码的注释里**大量引用实现本身**（"`authTimer =
 * setTimeout(...)` 这一行必须物理地写在 ... 之前"），直接对 SRC 做正则
 * 会命中注释里的示例文本 —— 实测过：把授权阶段兜底整段删掉、只留注释，
 * 「兜底必须装在 getUserMedia 之前」的护栏依然通过。护栏被自己的注释喂饱，
 * 等于没有护栏。
 *
 * 剥法：先整块删 `/* ... *\/`（含块注释里的 * 行），再删行尾 `// ...`。
 * 本文件里没有字符串包含 `//` 或 `/*`（实测 grep），所以这个粗剥法是安全的；
 * 如果以后 recognize.js 里出现 URL 之类含 `//` 的字符串字面量，
 * 这条剥法会误删 —— 那时改成真正的词法扫描，别在这里打补丁。
 */
function codeOnly() {
  return SRC.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"\\])\/\/.*$/, '$1'))
    .join('\n');
}

/* 剥掉注释的源码，下面所有源码护栏都只认它（见 codeOnly 的注释） */
const CODE = codeOnly();

test('源码护栏：AudioContext 必须以 SAMPLE_RATE 构造（N-6 突变点 1）', () => {
  /*
   * 允许的写法（都算等价）：
   *   new AC({ sampleRate: SAMPLE_RATE })
   *   new AudioContext({ sampleRate: SAMPLE_RATE })
   *   new g.AudioContext({ sampleRate: SAMPLE_RATE })
   * 不允许：直接写字面量（8000 / 44100 都不行）—— 字面量一旦被改，
   * 明面上「常量是 8000」的注释还在，看不出问题。
   */
  const m = CODE.match(/new\s+(?:[\w.]*?)(?:AC|AudioContext)\s*\(\s*\{[^}]*sampleRate\s*:\s*([^,}\s]+)/);
  assert.ok(m, '找不到 AudioContext 的构造参数 —— 锚点漂了，请同步更新这条元测试（别注释掉它）');
  assert.equal(m[1].trim(), 'SAMPLE_RATE',
    'AudioContext 的 sampleRate 必须引用 SAMPLE_RATE 常量，不能写字面量（N-6：写死值被改动时没有任何防线）');
});

test('源码护栏：SAMPLE_RATE 必须还是 8000（N-6 突变点 1 的另一半）', () => {
  /*
   * 上一条只保证「引用常量」，这条保证「常量本身没被调包」。
   * 两条都绿才说明 8 kHz 这个实测铁律真的还在。
   */
  const m = CODE.match(/\bSAMPLE_RATE\s*=\s*(\d+)\b/);
  assert.ok(m, '找不到 SAMPLE_RATE 的定义 —— 锚点漂了');
  assert.equal(m[1], '8000',
    'SAMPLE_RATE 必须是 8000（文件头第 1 条：自己降采样实测三组全部 noMatchReason:10）');
});

test('源码护栏：桌面端 s16 解码必须低字节在前（N-6 突变点 2）', () => {
  /*
   * 断言 `const lo = charCodeAt(i*2)` 出现在 `const hi = charCodeAt(i*2+1)`
  * 之前，且合成式是 `(hi << 8) | lo` 的形状。
   *
   * 为什么锁顺序而不是只锁合成式：变异测试实测过，把 `(hi << 8) | lo`
   * 变成 `(lo << 8) | hi`（等价于「大端」）旧测试 17 条全绿 ——
   * 因为成功路径只断言了 rawdata 是合法 base64，字节序错了也还是 base64。
   */
  const lo = CODE.indexOf('const lo = bin.charCodeAt(i * 2);');
  const hi = CODE.indexOf('const hi = bin.charCodeAt(i * 2 + 1);');
  assert.ok(lo >= 0, '找不到 `const lo = bin.charCodeAt(i * 2);` —— 锚点漂了');
  assert.ok(hi >= 0, '找不到 `const hi = bin.charCodeAt(i * 2 + 1);` —— 锚点漂了');
  assert.ok(lo < hi, 'lo 必须先于 hi 读取（s16le 低字节在前）');
  assert.ok(/\(hi\s*<<\s*8\)\s*\|\s*lo/.test(CODE),
    '合成必须是 (hi << 8) | lo —— 反过来就是大端，指纹内容全错而格式仍“合法”');

  /*
   * 顺带守归一化：除以 32768 而不是 32767。ExtractQueryFP 吃 [-1,1]，
   * 用 32767 会让 -32768 归一化成 -1.00003，越界值是另一类静默错误。
   */
  assert.ok(/\/\s*32768\b/.test(CODE), '归一化必须除以 32768（s16 满量程）');
});

test('源码护栏：授权阶段兜底必须装在 getUserMedia 之前（N-1 的形状防线）', () => {
  /*
   * N-1 的根因就是「兜底装在了它要守护的那一步之后」—— 这条断言把
   * 顺序钉进测试里：`authTimer = setTimeout` 的源码位置必须早于
   * `mediaDevices.getUserMedia(` 的位置。
   *
   * 为什么不只靠行为测试：行为测试里如果我们把 authMs 改成很小，
   * 那么「兜底装在 getUserMedia 之后」时它依然会在 getUserMedia
   * resolve 之后才触发 —— 对「永不 settle」的用例同样能报错，
   * 但对「getUserMedia 慢 500ms、兜底 60ms」的用例就会表现成
   * 「授权超时错误在授权成功之后才抛」，很难从结果上区分。
   * 顺序在源码里是明确的，直接断言顺序最可靠。
   */
  const guard = CODE.search(/authTimer\s*=\s*setTimeout\(/);
  const gum = CODE.search(/mediaDevices\.getUserMedia\(/);
  assert.ok(guard >= 0, '找不到 `authTimer = setTimeout(...)` —— 授权阶段兜底被删了？N-1 会复发');
  assert.ok(gum >= 0, '找不到 `mediaDevices.getUserMedia(` —— 锚点漂了');
  assert.ok(guard < gum,
    '授权阶段兜底必须写在 getUserMedia 调用**之前**：getUserMedia 是唯一可能永久不 settle 的一步，' +
    '兜底装在它之后等于不存在（这正是 1.4.0 审查 N-1 的 blocker）');
});

test('源码护栏：授权兜底触发后必须把迟到的 stream 停掉（N-1 的 aborted 标志）', () => {
  /*
   * 顺序断言只保证「兜底装对位置」，还差一半：兜底 reject 之后
   * getUserMedia 若是**后来**才 resolve，那个 stream 没有人观察 ——
   * 不显式 stop 的话麦克风会一直录到页面关闭。
   * 这里要求源码里同时存在 aborted 标记、置位点、以及 resolve 分支里的 stop。
   */
  assert.ok(/\baborted\s*=\s*true\b/.test(CODE), '兜底触发时必须置 aborted = true');
  const stopIdx = CODE.search(/if\s*\(\s*aborted\s*\)/);
  assert.ok(stopIdx >= 0, '找不到 `if (aborted)` 分支 —— 迟到的 stream 没人清理');
  assert.ok(/if\s*\(\s*aborted\s*\)[\s\S]{0,400}?getTracks\(\)\.forEach/.test(CODE),
    'aborted 分支里必须 stop() 全部 track（否则麦克风会一直开着）');
});
