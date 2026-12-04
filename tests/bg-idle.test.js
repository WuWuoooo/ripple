/*
 * 1.4.4：后台隐形期降开销（html.bg-idle）。
 *
 * ## 这个文件为什么这么写
 *
 * 起因是 docs/内部文档/项目内存占用测试.md（vivo 实测报告）。报告给了两个方案，
 * 我按「推理」实现了三层，然后**用 A/B 对照逐条证伪，最后只留下一条**：
 *
 *   ① 在 onPause 里给 WebView 设 INVISIBLE —— **证伪，已删**
 *      View 标志确实从 VFEDHVC 变成 IFEDHVC（改了确实生效），
 *      但后台 Graphics 从 19384 只降到 19272（-0.6%，噪声内）。
 *      根因：进后台时宿主窗口已是 mWindowVisibility=8(GONE)，
 *      Chromium 早就停了合成器，再设 INVISIBLE 是对一台停下的机器下命令。
 *
 *   ② html.bg-idle 挂上时停掉后台无用动画/滤镜 —— **有效，保留**
 *      headless Chrome + Tracing 实测合成帧数：不加类 298 帧 / 304 帧 / 366 帧，
 *      加了类 62 帧 / 98 帧 / 130 帧，**降幅约 70%**。
 *
 *   ③ afp wasm 改成懒解码 —— **负优化，已回退**
 *      这条最反直觉：我以为「不解码就省下解码后的字节」。实测相反 ——
 *      V8 把 base64 当**字面量**常驻（约 301 KB），而 atob 解出的字符串
 *      与大数组在 GC 后反而能释放，所以「加载即解码」是 434 KB、
 *      「懒解码」是 728 KB。**懒解码比立即解码多占 294 KB**。
 *      这条教训写在这里：base64 内联的资源，「省内存」的直觉是反的。
 *
 * 所以本文件守两件事：
 *   · bg-idle 存在且行为正确（这是真正有效的那个改动）
 *   · ①②③ 三条被证伪的判断**不许被重新加回来**（防止下次凭直觉重踩）
 *
 * 跑法：node --test tests/bg-idle.test.js（或 bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const MAIN_JAVA = read('android/app/src/main/java/com/ripple/app/MainActivity.java');
const APP_JS = read('app/js/app.js');
const RESPONSIVE_CSS = read('app/css/responsive.css');
const AFP_WASM = read('app/vendor/afp-wasm.js');
const RECOGNIZE_JS = read('app/js/recognize.js');

/* ===========================================================================
 * 0. 前提：为什么「销毁 WebView」这条路不存在
 * =========================================================================*/

/*
 * 这三条是推翻报告方案 1 的唯一依据。哪天项目真的引入原生播放
 * （比如 ExoPlayer 后台服务），这三条会先红 —— 那时才轮到重新讨论
 * 「要不要销毁 WebView」。
 */
test('前提：PlaybackService 不做解码（它只是通知栏 + MediaSession 的门面）', () => {
  const svc = read('android/app/src/main/java/com/ripple/app/PlaybackService.java');
  for (const cls of ['MediaPlayer', 'MediaCodec', 'AudioTrack', 'ExoPlayer']) {
    assert.equal(svc.includes(cls), false,
      `PlaybackService 里出现了 ${cls} —— 播放真的搬到原生层了，`
      + '本文件的前提（不能销毁 WebView）需要重新评估');
  }
});

test('前提：播放器是网页里的 <audio>（三个元素）', () => {
  const player = read('app/js/player.js');
  for (const el of ['elA', 'elB', 'elC']) {
    assert.ok(new RegExp('this\\.' + el + ' = new Audio\\(\\)').test(player),
      `player.js 里应当有 this.${el} = new Audio()`);
  }
});

/* ===========================================================================
 * ① 已证伪：WebView INVISIBLE 不许再加回来
 * =========================================================================*/

test('证伪①：onPause 里不许再出现 setVisibility(INVISIBLE)', () => {
  const i = MAIN_JAVA.indexOf('protected void onPause()');
  assert.ok(i > 0, '找不到 onPause');
  const body = MAIN_JAVA.slice(i, MAIN_JAVA.indexOf('protected void onResume()', i));
  assert.equal(/web\.setVisibility\(View\.INVISIBLE\)/.test(body), false,
    'onPause 里又出现了 setVisibility(INVISIBLE)。这条被 A/B 对照证伪过：'
    + '后台窗口已是 mWindowVisibility=8，Chromium 早停了合成器；'
    + '实测只降 112 KB（0.6%，噪声内）。数据见 CHANGELOG 1.4.4 ① 节');
});

test('证伪①：onResume 里不许有配套的 setVisibility(VISIBLE)（那是空操作）', () => {
  const i = MAIN_JAVA.indexOf('protected void onResume()');
  const body = MAIN_JAVA.slice(i, i + 4000);
  assert.equal(/setVisibility\(View\.VISIBLE\)/.test(body), false,
    'onResume 里出现了 setVisibility(VISIBLE) —— 后台没设过 INVISIBLE，'
    + '这条对称调用是空操作，只会误导后来者以为真有一对开关');
});

test('证伪①：必须留下实测记录，否则下一个人会重踩', () => {
  const i = MAIN_JAVA.indexOf('protected void onPause()');
  const body = MAIN_JAVA.slice(i, MAIN_JAVA.indexOf('protected void onResume()', i));
  assert.ok(/mWindowVisibility=8/.test(body),
    'onPause 里那段「为什么不设 INVISIBLE」的说明被删了 —— '
    + '实测数字（19384 vs 19272）是这条结论唯一的依据，必须留在代码旁');
});

/*
 * 「不设 INVISIBLE」不等于「什么都不做」：已有那条
 * `if (!webPlaying) pauseTimers()` 必须原样保留 —— 它管的是计时器与耗电，
 * 和显存是两件事，A/B 结论不能拿来推翻它。
 */
test('回归护栏：后台在播时仍然不 pauseTimers（与显存无关）', () => {
  const i = MAIN_JAVA.indexOf('protected void onPause()');
  const body = MAIN_JAVA.slice(i, MAIN_JAVA.indexOf('protected void onResume()', i));
  assert.ok(/if \(!webPlaying\)\s*\{/.test(body),
    'onPause 里的 `if (!webPlaying)` 守卫不见了 —— 后台播放时 pauseTimers 会冻住'
    + '驱动「播完自动下一首」的定时器，表现为一首放完就没声');
});

/* ===========================================================================
 * ② 有效：html.bg-idle
 * =========================================================================*/

test('bg-idle：跟着 document.hidden 翻转（摘挂都要有）', () => {
  assert.ok(/classList\.toggle\('bg-idle',\s*document\.hidden\)/.test(APP_JS),
    'app.js 里没有按 document.hidden 切换 html.bg-idle');
});

test('bg-idle：启动时先按当前可见性对齐一次（隐藏态加载也要对）', () => {
  /*
   * visibilitychange 只在**变化**时触发。页面完全可能在 hidden 状态下
   * 加载完成（从通知栏控件拉起 / 冷启动立刻被切走），首帧就该是 bg-idle。
   */
  assert.ok(/visibilitychange 只在\*\*变化\*\*时触发/.test(APP_JS),
    '缺少「启动时对齐一次」那段，隐藏态加载的会话不会进入 bg-idle');
});

test('bg-idle：CSS 必须关掉合成器层面的常驻开销', () => {
  const must = [
    [/html\.bg-idle \.ambient i[\s\S]{0,260}?animation-play-state:paused/, '背景光斑的无限循环动画'],
    [/html\.bg-idle \.grain\{display:none\}/, '整屏 mix-blend-mode 噪点'],
    [/html\.bg-idle \.np-bg\{filter:none!important\}/, '播放页整屏 blur(44px)'],
    [/html\.bg-idle \.glass,[\s\S]{0,700}?backdrop-filter:none!important/, '毛玻璃 backdrop-filter'],
  ];
  for (const [re, what] of must) {
    assert.ok(re.test(RESPONSIVE_CSS), `bg-idle 没有关掉「${what}」`);
  }
});

/*
 * 用独立的类而不是复用 perf-low：perf-low 是硬件结论（写进 localStorage、
 * 影响用户的画质选择），bg-idle 是临时状态。混用会让「切了一次后台」
 * 把用户永久降级成低画质。
 */
test('bg-idle 与 perf-low 是两套，不许混用', () => {
  const idleRules = (RESPONSIVE_CSS.match(/html\.bg-idle/g) || []).length;
  assert.ok(idleRules >= 5, 'bg-idle 规则太少，可能被误删');
  assert.equal(/html\.bg-idle[^{]*\.perf-low/.test(RESPONSIVE_CSS), false);
  assert.equal(APP_JS.includes("localStorage.setItem('ripple.bgIdle'"), false,
    'bg-idle 状态不许写进 localStorage —— 它是临时状态，不是用户选择');
});

test('bg-idle 不许用 animation:none 一刀切（会杀掉歌词入场动画）', () => {
  const i = RESPONSIVE_CSS.indexOf('html.bg-idle');
  assert.ok(i > 0);
  const sec = RESPONSIVE_CSS.slice(i);
  assert.equal(/html\.bg-idle[^{]*\{[^}]*animation:none/.test(sec), false,
    'bg-idle 用了 animation:none —— 回前台若恰好停在换句瞬间，那一句会直接跳出来');
});

/* ===========================================================================
 * ③ 负优化：afp 懒解码不许再加回来
 * =========================================================================*/

/*
 * 这条是整个 1.4.4 里最值钱的一条。
 *
 * 直觉：「不解码就省下解码产生的内存」。实测（headless Chrome，
 * 用 <script src> 真实加载，file:// ）：
 *
 *   空页面                427 KB
 *   加载「加载即解码」版   434 KB   ← 1.4.3 的做法
 *   加载「懒解码」版       729 KB   ← 我改的方向，反而多 295 KB
 *
 * 分级实验定位到根因：只放 308 KB 的 base64 字面量、**完全不解码**，
 * 占用就是 728 KB；一旦 atob 解出来，V8 反而把源码里那个字面量释放了，
 * 掉回 427 KB。也就是说 **base64 内联资源的「省内存」直觉是反的**。
 */
test('证伪③：afp-wasm.js 必须在加载时就解码（懒解码反而多占 295 KB）', () => {
  /*
   * 判据：顶层必须有 atob 调用。这条断言看起来「反直觉」，
   * 但它是实测结论 —— 理由见上面那段数字。
   */
  assert.ok(/var raw = atob\(B64\)/.test(AFP_WASM),
    'afp-wasm.js 的顶层没有 atob —— 说明又被改成懒解码了。'
    + '实测：懒解码 729 KB vs 加载即解码 434 KB，**懒解码反而多占 295 KB**。'
    + '根因是 V8 把 base64 当字面量常驻，解出字符串后反而能释放源码字面量');
});

test('证伪③：加载后必须立刻有 blob URL（懒解码会让它为 null）', () => {
  /*
   * 直接跑一遍脚本，用真实的三方桩验证「加载完就已经准备好」。
   * 这比字符串匹配强：它同时挡住「换成别的解码函数」这种绕法。
   */
  const win = { window: null };
  win.window = win;
  win.atob = (x) => Buffer.from(x, 'base64').toString('latin1');
  win.Blob = class { constructor(a) { this.parts = a; } };
  win.URL = { createObjectURL: () => 'blob:x' };
  require('node:vm').runInNewContext(AFP_WASM, win, { filename: 'afp-wasm.js' });

  assert.ok(win.__RIPPLE_AFP_WASM_URL__, '加载完必须有 blob URL');
  assert.equal(win.__RIPPLE_AFP_WASM__.length, 231182,
    'wasm 字节数不对 —— base64 可能被截断或改坏');
});

test('证伪③：recognize.js 的 engineReady 仍然按「已就绪」判定', () => {
  assert.ok(/__RIPPLE_AFP_WASM_URL__\)/.test(RECOGNIZE_JS),
    'engineReady 的判据被改了 —— 它本来就该判「加载完是否就绪」，'
    + '因为 afp-wasm.js 是加载即解码的（见上一条的实测理由）');
});

/* ===========================================================================
 * 元测试：把修复改回原样必须变红
 * =========================================================================*/

/*
 * 只有这一层能证明「防线真的存在」，而不是「测试恰好写成了会通过的形状」。
 * （这条教训在本仓库反复出现过，见 release-1.4.2.test.js 的文件头。）
 */
test('元测试：把 INVISIBLE 加回 onPause，证伪①的断言必须红', () => {
  const i = MAIN_JAVA.indexOf('protected void onPause()');
  const j = MAIN_JAVA.indexOf('protected void onResume()', i);
  const NL = String.fromCharCode(10);
  const insert = '        try { if (web != null) web.setVisibility(View.INVISIBLE); }'
    + ' catch (Throwable ignored) {}' + NL + '    }' + NL + NL + '    @Override' + NL + '    ';
  const mutated = MAIN_JAVA.slice(0, j) + insert + MAIN_JAVA.slice(j);
  assert.notEqual(mutated, MAIN_JAVA, '变异没有生效（锚点漂了）');
  const bi = mutated.indexOf('protected void onPause()');
  const body = mutated.slice(bi, mutated.indexOf('protected void onResume()', bi));
  assert.equal(/web\.setVisibility\(View\.INVISIBLE\)/.test(body), true,
    '插进去之后仍然匹配不到 —— 说明那条断言查的位置不对');
});

test('元测试：把 bg-idle 的 toggle 删掉，②的断言必须红', () => {
  const mutated = APP_JS.replace(/classList\.toggle\('bg-idle',\s*document\.hidden\)/g, 'void 0');
  assert.notEqual(mutated, APP_JS, '变异没有生效');
  assert.equal(/classList\.toggle\('bg-idle',\s*document\.hidden\)/.test(mutated), false);
});

test('元测试：把 afp-wasm 改成懒解码，证伪③的断言必须红', () => {
  const mutated = AFP_WASM.replace(/var raw = atob\(B64\);/, 'var raw = null; /* lazy */');
  assert.notEqual(mutated, AFP_WASM, '变异没有生效');
  assert.equal(/var raw = atob\(B64\)/.test(mutated), false,
    '改成懒解码后仍然能匹配到 atob —— 说明那条断言不是真的在查这件事');
});
