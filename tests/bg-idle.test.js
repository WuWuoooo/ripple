/*
 * 1.4.4：后台隐形期降开销（html.bg-idle）。
 *
 * ## 这个文件为什么这么写
 *
 * 起因是一份外部内存实测报告（脱敏入库版：docs/measurements/zh/内存实测_后台播放.md，
 * 英文版在同目录 en/；原始报告含设备标识，留在本地 docs/内部文档/ 不入库）。报告给了两个方案，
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
 *      「懒解码」是 729 KB。**懒解码比立即解码多占 295 KB**。
 *      （另有一组「只放 308 KB 的 base64 字面量、完全不解码」的分级实验是
 *        728 KB，与懒解码的 729 KB 是两个不同实验 —— 1.4.4 审查 L-4 指出
 *        本行曾把这两个数字混成一个，见 CHANGELOG 1.4.4 ④。）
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

/**
 * 去掉 Java 源码里的注释（只留代码）。
 *
 * 【L-9 / 1.4.5】为什么需要它：把「不许出现 setVisibility(INVISIBLE)」的判据
 * 从「查两个方法体之间」改成「查整个文件」之后，注释里那 4 处
 * `setVisibility(INVISIBLE)`（说明为什么不用它）会立刻误报 ——
 * 这正是 1.4.4 报告 L-9 的「副作用」预告的坑。
 *
 * 写法刻意保持极简（也不是完整的 Java 词法器）：只处理 /* *\/ 与 //，
 * 外加跳过字符串字面量，防 `"//"` 被当成注释开头。对本项目的
 * MainActivity.java 足够；它不做的事写在这里，免得后人以为是通用实现。
 */
function stripJavaComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let inStr = null;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (inStr) {
      /* 字符串内的内容原样保留 —— 它是代码，不是注释 */
      out += c;
      if (c === '\\') { out += d || ''; i += 2; continue; }
      if (c === inStr) inStr = null;
      i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';   // 保住行号
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '"' || c === "'") { inStr = c; out += c; i++; continue; }
    out += c;
    i++;
  }
  return out;
}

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

/*
 * 【M-10 / 1.4.5】第三条前提断言：APK 里不能有 .so。
 *
 * 1.4.4 的 CHANGELOG 与 tests/bg-idle.test.js 的文件头都写着
 * 「3 条前提断言：APK 无 .so、PlaybackService 不做解码、播放器是三个 <audio>」，
 * 但**实际只有 2 条 test(** —— 「APK 无 .so」这条被写进了文档和注释，
 * 从来没有实现过。审查实测 grep -c "^test('前提" = 2、
 * grep -rn "\.so\b" tests/*.test.js 零命中。
 *
 * 为什么它重要：这三条前提是「推翻报告方案 1（后台销毁 WebView）」的
 * 唯一依据。若哪天项目真的引入原生播放（ExoPlayer 之类），APK 里会先
 * 多出 .so 或 native 依赖 —— 那时这条会红，提示「bg-idle 的前提需要重新评估」。
 *
 * 两路都查（审查建议的「两种都做」）：
 *   · 文本检查：build.gradle 里没有 ndk / externalNativeBuild / jniLibs —— 进 CI，不依赖 APK；
 *   · APK 检查：APK 存在时才跑（本地发版前有产物，CI 不出包就自动跳过）。
 *     APK 检查能抓到「第三方 aar 顺带塞进来的 .so」，那是文本检查看不见的。
 */
test('前提：构建脚本里没有 native 依赖（ndk / externalNativeBuild / jniLibs）', () => {
  const gradle = read('android/app/build.gradle');
  const code = gradle.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const kw of ['externalNativeBuild', 'ndk {', 'ndk{', 'jniLibs']) {
    assert.equal(code.includes(kw), false,
      'android/app/build.gradle 里出现了 `' + kw + '` —— 项目开始引入原生代码了。'
      + ' bg-idle 的前提（「WebView 不能销毁，因为播放器在网页里」）需要重新评估，'
      + '见本文件头部的 3 条前提。');
  }
});

test('前提：APK 里没有 .so（APK 存在时才检查）', () => {
  /*
   * 找一份本地打出来的 APK：优先当前版本，其次 1.4.4（1.4.4 的实测报告
   * 就是用那个包做的，保留它可以继续验证那条结论）。
   */
  const manual = path.join(ROOT, 'android', 'build-manual');
  let apk = '';
  try {
    const cands = fs.readdirSync(manual).filter((f) => f.endsWith('.apk'));
    /* 优先与 version.json 同名的那份 */
    const vn = JSON.parse(read('version.json')).versionName;
    apk = (cands.find((f) => f.includes(vn)) ? path.join(manual, cands.find((f) => f.includes(vn)))
      : (cands.length ? path.join(manual, cands[0]) : ''));
  } catch (e) { apk = ''; }
  if (!apk || !fs.existsSync(apk)) {
    /*
     * 没有 APK 就跳过 —— 但**不是静默跳过**：打印一行说明，
     * 因为「这条断言没跑」本身是有信息量的（CI 上永远不跑，
     * 本地发版前才跑）。
     */
    console.error('ℹ️  跳过「APK 无 .so」检查：' + manual + ' 下没有 .apk'
      + '（本地打过包后会自动生效）');
    return;
  }
  /*
   * 用 python3 读 zip 目录（仓库已用 python3 做 build-frontend.sh 的注入，
   * 不引入新依赖）。只列文件名，不解压。
   */
  const out = require('node:child_process').execFileSync('python3', ['-c',
    'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);'
    + 'print(sum(1 for n in z.namelist() if n.endswith(".so")))', apk],
  { encoding: 'utf8' });
  const n = Number(String(out).trim());
  assert.equal(n, 0,
    'APK（' + path.basename(apk) + '）里出现了 ' + n + ' 个 .so —— '
    + '播放可能搬到原生层了，bg-idle 的前提需要重新评估（见本文件开头的 3 条前提）');
});

/* ===========================================================================
 * ① 已证伪：WebView INVISIBLE 不许再加回来
 * =========================================================================*/

test('证伪①：onPause 里不许再出现 setVisibility(INVISIBLE)', () => {
  /*
   * 【L-9 / 1.4.5】从「只查两个方法体之间」改成「查整个文件」。
   *
   * 原判据的两个洞（与上一条同源）：
   *   · 锚点漂了就 slice 到空串，断言假绿；
   *   · 写进 onStop / onDestroy / 抽出的 helper 时查不到（审查员实测两种形态均漏检）。
   *
   * 改查整个文件必须先**剥掉 Java 注释** —— MainActivity 里有 4 处注释
   * 正文正好写着 `setVisibility(INVISIBLE)`（说明为什么不用它），
   * 不剥注释会误报。这正是 1.4.4 报告 L-9 的「副作用」预告的坑。
   */
  const code = stripJavaComments(MAIN_JAVA);
  assert.equal(/web\.setVisibility\(\s*View\.INVISIBLE\s*\)/.test(code), false,
    'MainActivity 里又出现了 setVisibility(INVISIBLE)。这条被 A/B 对照证伪过：'
    + '后台窗口已是 mWindowVisibility=8，Chromium 早停了合成器；'
    + '实测只降 112 KB（0.6%，噪声内）。数据见 CHANGELOG 1.4.4 ① 节');
});

test('证伪①：onResume 里不许有配套的 setVisibility(VISIBLE)（那是空操作）', () => {
  /*
   * 【L-9 / 1.4.5】这条判据原来有两个洞，都被 1.4.4 审查的变异测试打穿：
   *
   *   ① **没有锚点守卫**：`const i = indexOf('protected void onResume()')`
   *      之后直接 slice，没有 assert.ok(i > 0)。把方法签名从 `protected`
   *      改成 `public`，indexOf 返回 -1 → `slice(-1, 3999)` 拿到的是从
   *      倒数第一个字符开始的**空串** → 正则测空串恒 false → **断言假绿**。
   *      （onPause 那条有守卫，onResume 这条当时漏了。）
   *
   *   ② **只查一个方法体**：写进 onStop / onDestroy / 抽出的 helper 都查不到。
   *      审查员实测这两种形态均漏检。
   *
   * 现在改成**查整个文件**（剥掉注释后），一处写法都躲不过。
   */
  const code = stripJavaComments(MAIN_JAVA);
  assert.equal(/web\.setVisibility\(\s*View\.VISIBLE\s*\)/.test(code), false,
    'MainActivity 里出现了 setVisibility(VISIBLE) —— 后台没设过 INVISIBLE，'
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
   *
   * 【M-5 / 1.4.5】这条判据原来查的是**注释里的一句话**
   * （`/visibilitychange 只在\*\*变化\*\*时触发/`），不是代码 ——
   * 审查的变异实测：把启动那一处 `classList.toggle('bg-idle', document.hidden)`
   * 删掉（保留回调里那处，即全文件只剩 1 处），17/17 仍然全绿。
   *
   * 现在改成真的查代码，并且锁定**位置**：必须在 `startTicker();` 之后、
   * `addEventListener('visibilitychange'` 之前。那个区间正是「启动时对齐一次」
   * 应该待的地方 —— 早了没有 ticker 语义、晚了就是回调里的那一处（另一件事）。
   */
  const a = APP_JS.indexOf('startTicker();');
  assert.ok(a > 0, '找不到 startTicker(); 锚点，请更新本测试');
  const b = APP_JS.indexOf("addEventListener('visibilitychange'", a);
  assert.ok(b > a, '找不到 visibilitychange 注册处（或它在 startTicker 之前），锚点漂了');
  const seg = APP_JS.slice(a, b);
  assert.match(seg, /classList\.toggle\('bg-idle',\s*document\.hidden\)/,
    '「启动时对齐一次」那次 toggle 被删了 —— 隐藏态加载的会话不会进入 bg-idle。'
    + '（1.4.4 审查 M-5：删掉它之后 17 条测试仍然全绿，因为原判据查的是注释文字。）');
});

test('元测试：删掉启动那次 toggle，上面那条必须真的红', () => {
  /*
   * M-5 的教训是「判据要能被变异打红」。这条元测试拿 APP_JS 的文本做变异，
   * 在同一个区间断言里跑一遍，要求它失败 —— 证明判据不是恒真的。
   */
  const a = APP_JS.indexOf('startTicker();');
  const b = APP_JS.indexOf("addEventListener('visibilitychange'", a);
  assert.ok(a > 0 && b > a, '锚点漂了');
  /* 把区间内唯一那处 toggle 删掉 */
  const before = APP_JS.slice(0, a) + APP_JS.slice(a, b).replace(
    /classList\.toggle\('bg-idle',\s*document\.hidden\)/g, '/* 变异：删掉 */'
  ) + APP_JS.slice(b);
  assert.notEqual(before.length, APP_JS.length, '变异没生效 —— 区间内没有那处 toggle');
  const seg2 = before.slice(
    before.indexOf('startTicker();'),
    before.indexOf("addEventListener('visibilitychange'", before.indexOf('startTicker();'))
  );
  assert.doesNotMatch(seg2, /classList\.toggle\('bg-idle',\s*document\.hidden\)/,
    '删掉启动 toggle 之后判据仍然匹配 —— 这条判据是恒真的，等于没有');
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
