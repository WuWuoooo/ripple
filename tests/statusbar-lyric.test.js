/*
 * 状态栏歌词的「显示状态机」回归测试（1.4.0 收尾 · 用户反馈）。
 *
 * 跑法：bash tests/run.sh
 *
 * 这一组守的是两个用户报的 bug：
 *
 *   ① 【串歌】播放到没有歌词的歌曲时，状态栏浮层仍然显示上一首最后那句歌词。
 *      根因：syncLyric() 顶部 `if (!lyricLines.length) { ...; return; }`
 *      把「没有歌词」这条路径整个短路了，而唯一的跨桥调用 pushSbText()
 *      挂在下面「有歌词」的代码里 —— 浮层收不到任何新指令，只好继续画
 *      它最后收到的那个字符串。
 *
 *   ② 【该藏不藏 / 该显不显】产品的显示规则变了：
 *        · 启动进 App 不显示（以前「上次开着就自动接上」）；
 *        · 只在播放时显示；
 *        · 暂停显示「音乐已暂停，三秒后关闭显示」并 3 秒后收起。
 *      这里面每一个「顺手写错」都会让功能看起来完全坏掉，
 *      而它们在 DOM 上都表现成「浮层不出现」或「浮层不消失」，肉眼分不清。
 *
 * 为什么是源码级护栏而不是行为测试：
 *   app.js 是一个 9900 行的 IIFE，内部函数没有导出，也没有为测试留接口。
 *   给它造一个能跑通 syncLyric 的假环境（Player/lyricLines/LF/Store/DOM…）
 *   的成本远高于收益，而且测的会是那个假环境而不是真代码。
 *   本仓库对这种「无法低成本行为测试的关键契约」已有既定做法 ——
 *   见 tests/recognize.test.js 与 tests/i18n.test.js 的源码级元测试。
 *
 *   但源码级护栏有个真实缺点：它锁「形状」，重构写法就会误报。
 *   所以下面每条断言都尽量锚在**语义**上（先后顺序、必须存在的调用、
 *   必须一致的常量），而不是精确的空白/换行 ——
 *   宁可容忍等价写法，也不能因为有人重新排了缩进就变红。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app', 'js', 'app.js'), 'utf8');
const EN = fs.readFileSync(path.join(ROOT, 'app', 'js', 'lang', 'en.js'), 'utf8');

/** 去掉块注释与行注释，只留代码 —— 本文件的护栏常常在注释里引用被守护的写法 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"\\])\/\/.*$/, '$1'))
    .join('\n');
}

/** 取某个函数体的大致范围（从签名开始到下一个顶层 function 声明前） */
function bodyOf(src, signature) {
  const i = src.indexOf(signature);
  assert.ok(i >= 0, `找不到函数：${signature}`);
  const rest = src.slice(i + signature.length);
  /* 顶层 `\n  function ` 是本文件里函数的分界（两空格缩进的 IIFE 内部函数） */
  const m = /\n  (?:async )?function |\n  \/\*\*/.exec(rest);
  return m ? rest.slice(0, m.index) : rest;
}

/* ============================================================
 * ① 串歌：没有歌词时必须主动把浮层清空
 * ============================================================ */

test('没有歌词的分支必须通知浮层清空（串歌 bug 的回归防线）', () => {
  const sync = bodyOf(APP, 'function syncLyric(force) {');
  /*
   * 断言 1：这个分支里必须出现 pushSbText 调用。
   *
   * 这是整条修复的核心 —— 原代码这里是 `return;`，一个跨桥调用都没有。
   * 用宽松匹配（允许传 false 或 true）是因为将来可能会调整 force 语义，
   * 但「必须调」这件事不能变。
   */
  const noLyricBlock = sync.slice(0, sync.indexOf('const t = Player.time()'));
  assert.match(
    noLyricBlock,
    /pushSbText\s*\(/,
    'syncLyric 的「没有歌词」分支必须调 pushSbText() —— 否则切到无歌词的歌时，'
    + '状态栏浮层会一直停在上一首最后那句歌词上（用户报的串歌 bug 就是这样）'
  );
  /*
   * 断言 2：必须是 force（truthy 实参）。
   *
   * pushSbText 内部有 `if (!force && line === _lastSbText) return;` 的去重。
   * 清空这个动作如果被去重吞掉，等于没修 —— 而且在某些时序下
   * （连续切两首都没歌词的歌）会真的被吞。
   */
  assert.match(
    noLyricBlock,
    /pushSbText\s*\(\s*true\s*\)/,
    '清空浮层必须用 force=true：pushSbText 内部有「同一行不重复推」的去重，'
    + '清空动作被去重吞掉就等于没清'
  );
});

test('「没有歌词」分支的清空调用发生在 return 之前', () => {
  const sync = bodyOf(APP, 'function syncLyric(force) {');
  const noLyricBlock = sync.slice(0, sync.indexOf('const t = Player.time()'));
  const callAt = noLyricBlock.indexOf('pushSbText(true)');
  const returnAt = noLyricBlock.indexOf('return;');
  assert.ok(callAt >= 0 && returnAt >= 0, '这个分支里应当既有 pushSbText(true) 也有 return;');
  assert.ok(
    callAt < returnAt,
    'pushSbText(true) 必须写在 return 之前 —— 写在 return 后面是永远执行不到的死代码'
  );
});

/* ============================================================
 * ② 显示规则：启动不显示 / 只在播放时显示 / 暂停 3 秒后收起
 * ============================================================ */

test('启动时不再「上次开着就自动接上」浮层', () => {
  /*
   * 旧代码：`if (S().sbLyric) setTimeout(() => syncSbOverlay(), 900);`
   * 这条会让用户一进 App 就在状态栏上看到一行歌词（还没开始放歌）。
   *
   * 新行为：启动时**不 show**，但要把上一轮进程可能残留的浮层收掉。
   * 所以断言改成：那段延迟里必须是 hideLyricOverlay，不能是 syncSbOverlay。
   */
  const startup = APP.slice(APP.indexOf('状态栏歌词的启动行为'));
  assert.ok(startup.length > 0, '找不到启动行为那段注释，锚点漂了');
  const seg = startup.slice(0, 2000);
  assert.match(
    seg,
    /hideLyricOverlay/,
    '启动时要显式收掉上一轮残留的浮层（系统级窗口不会随 App 退出自动消失）'
  );
  assert.doesNotMatch(
    seg,
    /setTimeout\s*\(\s*\(\s*\)\s*=>\s*syncSbOverlay\s*\(\s*\)/,
    '启动时不得再调 syncSbOverlay 把浮层拉起来 —— 用户要求「即使开启时进入软件也不要显示」'
  );
});

test('applySbOverlay 有「这一刻该不该有窗口」的门禁', () => {
  const apply = bodyOf(APP, 'function applySbOverlay(force) {');
  /*
   * 这条门禁是「只在播放时显示」的落地点。
   * 没有它的话：开关一开就把浮层拉起来（还没放歌），
   * 以及暂停后调 syncSettingsUI（切主题/改字号）会把刚收起的浮层又拉回来，
   * 「暂停 3 秒后关闭」直接失效。
   */
  assert.match(
    apply,
    /sbShouldShow\s*\(\s*\)/,
    'applySbOverlay 必须用 sbShouldShow() 判断该不该有窗口，不能只看开关'
  );
  assert.match(
    apply,
    /wantWindow/,
    'applySbOverlay 必须算出 wantWindow 并在不该显示时收起 —— 否则暂停后会被重新拉起'
  );
});

test('暂停时必须显示固定文案，且文案与倒计时常量绑在一起', () => {
  /*
   * 文案里承诺了「三秒」，倒计时常量必须也是 3000 ——
   * 这两个值分散在两处，很容易改一个忘另一个，
   * 于是变成「说三秒实际五秒」或「说三秒一秒就没了」。
   */
  const m = /const SB_PAUSE_HIDE_MS\s*=\s*(\d+)\s*;/.exec(APP);
  assert.ok(m, '必须存在 SB_PAUSE_HIDE_MS 常量（暂停后多久收起浮层）');
  assert.equal(
    Number(m[1]),
    3000,
    'SB_PAUSE_HIDE_MS 必须是 3000ms —— 文案里对用户承诺的就是「三秒」'
  );
  assert.match(
    APP,
    /音乐已暂停，三秒后关闭显示/,
    '暂停文案丢了：用户要求暂停时显示「音乐已暂停，三秒后关闭显示」'
  );
});

test('暂停文案必须走词典（英文界面不能蹦中文）', () => {
  /*
   * 这句话是**界面文案**，不是数据。以前 review 里已经踩过「动态串蹦中文」
   * （上一版 M-2），这里不能再犯。
   */
  assert.match(
    EN,
    /"音乐已暂停，三秒后关闭显示"\s*:/,
    'app/js/lang/en.js 必须有暂停文案的英文译文，否则英文界面会显示中文'
  );
  /* 源码里必须通过 TT() 取译文，而不是直接用裸中文字符串 */
  const hint = bodyOf(APP, 'function showSbPauseHint() {');
  assert.match(
    hint,
    /TT\s*\(\s*SB_PAUSE_TEXT\s*\)/,
    '暂停文案必须经 TT(SB_PAUSE_TEXT) 取译文，不能直接把中文推给原生'
  );
});

test('「3 秒后收起」的倒计时交给原生，而不是只靠 JS setTimeout', () => {
  /*
   * 这是本功能最隐蔽的一个坑，值得单独一条断言。
   *
   * 用户最典型的使用场景是「在别的 App 里从通知栏暂停」——那时网页在后台。
   * MainActivity.setWebPlaying() 在后台暂停后等 1500ms 会调
   * web.pauseTimers() 冻结 WebView 定时器。
   * 所以如果只用 JS 的 setTimeout(3000) 做收起，它会**永远不触发**，
   * 浮层就永久停在「三秒后关闭显示」这句话上 —— 说了关却不关。
   *
   * 因此必须优先调原生的 hideLyricOverlayAfter（主线程 Handler，不受冻结影响），
   * JS 的 setTimeout 只能作为原生没有该方法时的兜底。
   */
  const sched = stripComments(bodyOf(APP, 'function scheduleSbPauseHide() {'));
  assert.match(
    sched,
    /hideLyricOverlayAfter/,
    '暂停收起必须优先走原生 hideLyricOverlayAfter：网页在后台时 '
    + 'setTimeout 会被 pauseTimers 冻结而不触发，浮层会永久停在暂停文案上'
  );
  /*
   * ⚠️ 只断言「字符串存在」不够 —— 变异测试实测：把门控改成
   * `if (false && typeof N.hideLyricOverlayAfter === 'function')`，
   * 字符串还在，但这条路永远不会走，测试照样绿。
   * 所以必须再断言「这个分支真的可达」：
   *   · 门控存在（typeof ... === 'function'）
   *   · 门控里没有用字面量 false/0 把它短路掉
   */
  assert.match(
    sched,
    /typeof\s+N\.hideLyricOverlayAfter\s*===\s*['"]function['"]/,
    '原生倒计时必须有真实的 typeof 能力判定'
  );
  assert.doesNotMatch(
    sched,
    /if\s*\(\s*(?:false|0)\s*&&/,
    '原生倒计时的门控不能写成 `if (false && ...)` —— 字符串还在但这条路永远不执行，'
    + '浮层会永久停在「三秒后关闭」上。变异测试就是这么漏的'
  );
  /*
   * 原生路径必须在 JS 兜底之前 —— 调用了原生的分支要提前 return，
   * 不能两条路同时挂（那样两个倒计时会互相打架，先到的那条把浮层关掉后
   * 另一条到点时又会去关一次，日志和状态都会乱）。
   */
  const nativeAt = sched.indexOf('hideLyricOverlayAfter');
  const jsTimerAt = sched.indexOf('_sbPauseTimer = setTimeout');
  assert.ok(nativeAt >= 0 && jsTimerAt >= 0, '两条路径都应当存在');
  assert.ok(
    nativeAt < jsTimerAt,
    '原生倒计时要写在 JS 兜底之前：原生可用时应当直接接管并 return'
  );
});

test('恢复播放必须取消挂起的「暂停收起」倒计时', () => {
  /*
   * 不取消的话：暂停后 2 秒又点播放，那个到期的倒计时照样会把
   * 正在播放的浮层收掉 —— 用户看到「刚恢复播放，歌词闪一下就没了」。
   */
  const cancel = bodyOf(APP, 'function cancelSbPauseHide() {');
  assert.match(cancel, /clearTimeout/, 'cancelSbPauseHide 必须清掉 JS 定时器句柄');
  assert.match(
    cancel,
    /cancelLyricOverlayHide/,
    'cancelSbPauseHide 必须同时撤销原生那份倒计时（它才是主路径）'
  );
});

test('恢复播放必须无条件重新 show，不能拿网页侧标志做判据', () => {
  /*
   * 「暂停 3 秒后收起」是原生执行的，而原生收起窗口后**不会回调前端**，
   * 所以网页这边 _sbWindowUp 仍是 true。
   * 如果恢复播放时写成 `if (!_sbWindowUp) applySbOverlay(true)`，
   * 就会误以为窗口还在、既不 show 也不推文字 —— 恢复播放后浮层永久不出现。
   *
   * ⚠️ 状态机已从 Player.on('state') 里抽成独立的 syncSbPlaying(playing)：
   * 直接写进处理器会把 tests/review-1.3.1.test.js 的 3000 字符窗口撑破，
   * 那条老防线守的是「安卓后台播完不续下一首」的真实故障。
   * 这里同时断言「处理器确实转调了它」，否则抽出去没人调等于功能消失。
   */
  const handler = bodyOf(APP, "Player.on('state', (playing) => {");
  assert.match(
    handler,
    /syncSbPlaying\s*\(\s*playing\s*\)/,
    'Player.on(\'state\') 必须转调 syncSbPlaying(playing)，否则状态机永远不会被驱动'
  );

  const sw = stripComments(bodyOf(APP, 'function syncSbPlaying(playing) {'));
  assert.doesNotMatch(
    sw,
    /if\s*\(\s*!\s*_sbWindowUp\s*\)\s*\{/,
    '恢复播放时不能用 `if (!_sbWindowUp)` 门控 —— 原生收起窗口不会回调前端，'
    + '这个标志会一直是 true，导致恢复播放后浮层再也不出现'
  );
  const cancelAt = sw.indexOf('cancelSbPauseHide()');
  const applyAt = sw.indexOf('applySbOverlay(true)');
  assert.ok(cancelAt >= 0, '恢复播放时必须 cancelSbPauseHide()');
  assert.ok(applyAt >= 0, '恢复播放时必须 applySbOverlay(true) 把窗口拉回来');
  assert.ok(cancelAt < applyAt, 'cancelSbPauseHide() 要在 applySbOverlay(true) 之前');
});

test('开关只决定允不允许，显示与否交给状态机', () => {
  /*
   * syncSbOverlay 以前是 `if (S().sbLyric) applySbOverlay(); else stopSbOverlay();`
   * —— 开关一开就立刻拉起浮层。现在它只负责「关掉时务必收起」，
   * 拉起与否由 applySbOverlay 内部的门禁决定。
   */
  const sync = bodyOf(APP, 'function syncSbOverlay() {');
  assert.doesNotMatch(
    sync,
    /if\s*\(\s*S\(\)\.sbLyric\s*\)\s*applySbOverlay\s*\(\s*\)\s*;\s*\n\s*else\s+stopSbOverlay/,
    'syncSbOverlay 不能在开关打开时无条件 applySbOverlay —— '
    + '那会让「暂停后关闭」被切主题/改字号这类无关操作重新拉起来'
  );
});

/* ============================================================
 * ③ 跨桥 API 的存在性与一致性
 * ============================================================ */

test('三个新的跨桥方法在调用处都做了 typeof 判空', () => {
  /*
   * 三端能力不一致是这本仓库的历史常态（桌面端/旧 APK 可能没有新方法）。
   * 所有新增调用点必须判空，否则旧壳上会抛 TypeError 把整条链路打断。
   *
   * 用「每一处真实调用点」而不是「第一次出现的位置」来定位 ——
   * 第一次出现往往在注释里（我们习惯在注释里解释这些 API），
   * 拿注释当成调用点会假红。
   */
  for (const api of ['hideLyricOverlayAfter', 'cancelLyricOverlayHide']) {
    /* 只取后面紧跟左括号的真实调用（`N.hideLyricOverlayAfter(` 这种） */
    const callRe = new RegExp(`\\w+\\.${api}\\s*\\(`, 'g');
    const calls = [...APP.matchAll(callRe)];
    assert.ok(calls.length > 0, `${api} 至少应有一个真实调用点`);
    for (const c of calls) {
      /* 往前找 500 字符，里面应当有 typeof 判空 */
      const around = APP.slice(Math.max(0, c.index - 500), c.index);
      const guarded = new RegExp(
        `typeof\\s+\\w+\\.${api}\\s*===\\s*['"]function['"]`
      ).test(around);
      assert.ok(
        guarded,
        `调用 ${api}（偏移 ${c.index}）前必须做 typeof 判空 —— `
        + '旧 APK / 其它平台可能没有这个方法'
      );
    }
  }
});

test('暂停提示不参与卡拉OK填充（不能半染着停在提示语上）', () => {
  const hint = bodyOf(APP, 'function showSbPauseHint() {');
  assert.match(
    hint,
    /setLyricTiming/,
    '暂停提示必须推一次不播放的 timing 基准点，否则浮层会把「音乐已暂停」'
    + '这句话当成歌词继续染色，停下时是半染状态'
  );
  assert.match(
    hint,
    /_lastSbText\s*=/,
    '暂停提示必须同步更新 _lastSbText，否则恢复播放后第一次推送会被去重吞掉'
  );
});

/* ============================================================
 * ④ stopSbOverlay 的状态复位不能被早退跳过
 * ============================================================ */

test('stopSbOverlay 的状态复位必须在早退之前（否则第二次隐藏后标志残留）', () => {
  /*
   * 这条守的是一个我自己写第一版时踩到的真 bug：
   *
   *   function stopSbOverlay() {
   *     if (_sbHidden) return;     ← 早退
   *     ...
   *     _sbWindowUp = false;       ← 复位被跳过
   *   }
   *
   * _sbHidden 的语义是「上一次已经发过 hide 了」，用来跳过重复的**跨桥调用**。
   * 但它不能用来跳过**状态复位** —— 第二次调用时三个标志会保留上一次的 true 值，
   * 导致「浮层回来了但进度不染色」（pushSbProgress 里
   * `if (!_sbNativeReady) return;` 误判通道已断）。
   *
   * 断言方式：取 stopSbOverlay 剥掉注释后的函数体，
   * 确认三个标志的赋值都出现在第一个 `return` 之前。
   */
  const stop = stripComments(bodyOf(APP, 'function stopSbOverlay() {'));
  const firstReturn = stop.indexOf('return');
  const flags = ['_sbHidden = true', '_sbNativeReady = false', '_sbWindowUp = false'];
  for (const f of flags) {
    const at = stop.indexOf(f);
    assert.ok(at >= 0, `stopSbOverlay 必须复位 ${f}`);
    if (firstReturn >= 0) {
      assert.ok(
        at < firstReturn,
        `${f} 的赋值必须在任何 return 之前 —— 早退会让标志保留上一次的值，`
        + '表现为「浮层回来了但进度不染色」'
      );
    }
  }
});

/* ============================================================
 * ⑤ 桌面端的「状态栏歌词」设置项不能被隐藏
 * ============================================================ */

test('状态栏歌词的设置项不得标 data-desktop-hide（桌面端已实现同等能力）', () => {
  /*
   * 这条守的是一个真实的功能缺失，2026-11-29 在 Linux 桌面上实测发现：
   *
   * index.html 里「状态栏歌词」和「状态栏歌词样式」两行带着 data-desktop-hide，
   * 而那个标记的原始理由是「依赖 LyricOverlay 悬浮窗 + SYSTEM_ALERT_WINDOW，
   * 桌面端没有这个权限可给」。
   *
   * 这个理由**过期了**：桌面端在 1.3.x 就实现了同等能力 ——
   * desktop/bridge.js 的 showLyricOverlay 系列转发到 Rust，
   * 用独立的无边框置顶小窗口承担同一职责（见 src-tauri/src/main.rs 的「歌词窗」注释），
   * 而且创建窗口在桌面端天然允许、根本不需要任何系统权限。
   *
   * 留着 hide 的后果：桌面端用户在设置里看不到这个开关，
   * 功能等于不存在，而代码、bridge、Rust 窗口全都齐全。
   * 这是 1.4.0 审查里反复出现的「能力声明与实际实现不一致」的同型问题，
   * 所以用一条机器断言把它钉住。
   */
  const html = fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8');
  /* 去掉 HTML 注释再判 —— 注释里会提到这个标记名（上面那段解释就是） */
  const live = html.replace(/<!--[\s\S]*?-->/g, '');

  /*
   * 定位这两个设置项所在的 set-row：从「状态栏歌词」这个词往前找到最近的
   * `<div class="set-row"`，检查它和它下面那个「状态栏歌词样式」行有没有该标记。
   */
  const iIdx = live.indexOf('data-set="sbLyric"');
  assert.ok(iIdx >= 0, '找不到状态栏歌词开关（data-set="sbLyric"）');
  const rowStart = live.lastIndexOf('<div class="set-row"', iIdx);
  assert.ok(rowStart >= 0, '找不到状态栏歌词那一行 set-row');
  const rowHtml = live.slice(rowStart, iIdx + 200);
  assert.ok(
    !/data-desktop-hide/.test(rowHtml),
    '「状态栏歌词」这一行不能标 data-desktop-hide —— '
    + '桌面端已经实现了独立的歌词小窗（bridge.js → Rust 置顶窗口），'
    + '标了 hide 会让桌面端用户在设置里根本看不到这个开关'
  );

  /*
   * 滚动条那一行（状态栏歌词样式）同样要能在桌面端点开 ——
   * 它负责颜色/字号/位置/锁定，桌面端小窗同样吃这些参数。
   */
  const tuneIdx = live.indexOf('id="rowSbTune"');
  assert.ok(tuneIdx >= 0, '找不到状态栏歌词样式那一行（id="rowSbTune"）');
  const tuneStart = live.lastIndexOf('<div class="set-row"', tuneIdx);
  const tuneHtml = live.slice(tuneStart, tuneIdx + 200);
  assert.ok(
    !/data-desktop-hide/.test(tuneHtml),
    '「状态栏歌词样式」这一行也不能标 data-desktop-hide —— 同样理由'
  );
});

/* ============================================================
 * ⑥ 暂停态下打开开关，窗口必须真的被建出来
 * ============================================================ */

test('暂停态打开开关时必须创建窗口（否则播放时永远出不来）', () => {
  /*
   * 这条守的是我在 Linux 桌面上实测跑出来的真 bug（不是推演）：
   *
   *   wantWindow 的判据是 `sbShouldShow() && (Player.playing || _sbWindowUp)`。
   *   用户在**暂停**状态下去设置里打开开关时：
   *     Player.playing = false、_sbWindowUp = false
   *     → wantWindow = false → 函数直接 return，showLyricOverlay 一次都没调
   *   → 二进制里那个窗口根本不存在，_sbNativeReady 永远是 false
   *
   * 真机日志的表现（30 秒刷一条，一直不变）：
   *   LYRIC: fill diag: send=0 dedup=0 skip=0 ready=0 enabled=1 ... notReady=27
   * 也就是「开关开着（enabled=1）、设置显示『已开启』，但播放时什么都不出现」。
   *
   * 关键点：`wantWindow`（该不该**显示**）与「窗口**对象**建起来没有」是两件事。
   * 前者依赖播放态，后者不能依赖 —— 用户点开关那一下必须把窗口建出来。
   */
  const apply = stripComments(bodyOf(APP, 'function applySbOverlay(force) {'));
  assert.match(
    apply,
    /needCreateWindow/,
    'applySbOverlay 必须区分「该不该显示」与「窗口建起来没有」——'
    + '混用会导致暂停态打开开关时窗口永远建不出来'
  );
  assert.match(
    apply,
    /!\_sbNativeReady\s*\|\|\s*force/,
    'needCreateWindow 的判据必须含「通道还没通（!_sbNativeReady）」，'
    + '否则暂停态打开开关时不会去创建窗口'
  );
  /*
   * 顺序要求：这条放行必须发生在 wantWindow 的 return **之后**，
   * 否则两者谁是准都不知道。用出现位置断言。
   */
  const wantAt = apply.indexOf('if (!wantWindow)');
  const needAt = apply.indexOf('needCreateWindow');
  assert.ok(wantAt >= 0 && needAt > wantAt,
    'needCreateWindow 必须写在 wantWindow 早退之后（先判该不该显示，再判要不要补建窗口）');
});

test('建好窗口但当时是暂停 / 没曲目时，要按规则收拾干净', () => {
  /*
   * 上一条把窗口建出来了，但如果不管，暂停态下它会赖在屏幕上。
   * 三种收尾都必须有：
   *   · 有曲目且在暂停 → 显示「音乐已暂停，三秒后关闭显示」+ 挂倒计时；
   *   · 没有任何曲目     → 直接收起（那时说「已暂停」是假的，
   *                        而且启动规则要求什么都不显示）。
   */
  const apply = stripComments(bodyOf(APP, 'function applySbOverlay(force) {'));
  assert.match(apply, /showSbPauseHint\s*\(\s*\)/,
    '建完窗口发现是暂停态，必须显示暂停提示');
  assert.match(apply, /scheduleSbPauseHide\s*\(\s*\)/,
    '暂停提示必须挂上 3 秒自动收起');
  assert.match(apply, /if\s*\(\s*!\s*Player\.track\s*\)\s*\{[\s\S]{0,120}?stopSbOverlay\s*\(\s*\)/,
    '没有任何曲目时必须直接收起窗口，不能显示「音乐已暂停」这种假提示');
});
