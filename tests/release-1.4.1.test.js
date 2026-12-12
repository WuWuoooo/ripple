/*
 * 1.4.1 两项用户反馈的回归测试。
 *
 * 跑法：bash tests/run.sh
 *
 * 守两件事：
 *
 *   ① 【Windows 歌词糊】用户在 Win11 精简版上终于能打开歌词窗了，但字发虚；
 *      手机端没有这个问题。根因是合成方式：透明窗口下 DirectWrite 关闭
 *      ClearType、退回灰度抗锯齿，再叠加比 Android 粗约 40% 的固定模糊描边。
 *      修法是「Windows 优先不透明窗 + 阴影跟字号走 + 不透明窗关掉模糊阴影」。
 *
 *   ② 【歌曲详情没有简介】面板只显示「作者 / 时长」这类短字段。
 *      根因不是 UI 少画一块，而是**链路上没带 id**：mapSong 把 al.id / ar[].id
 *      丢了，而 v3/song/detail 的 al 里本来也没有 description。
 *      修法是曲目对象补 id + 新增 album_detail / artist_detail 两条命令。
 *
 * 为什么是源码级护栏：
 *   Rust 侧的窗口创建需要真实 Windows + DWM 才能跑，本机（Linux）无法行为测试；
 *   app.js 是近万行的 IIFE，内部函数未导出。这与 tests/statusbar-lyric.test.js
 *   的处境相同，沿用它已验证的「源码级元测试 + 语义锚点」做法。
 *
 * 判据尽量锚在语义上（谁必须先被调用、常量必须相等、字段必须存在），
 * 而不是精确空白，避免重排缩进就误报。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const APP_JS = read('app', 'js', 'app.js');
const NET_EASE = read('app', 'js', 'netease.js');
/*
 * 原生层的**全部** Rust 源码（拼接）。
 *
 * ===== 为什么不再只读 main.rs（1.6.1 重构）=====
 *
 * 1.6.1 按 Tauri 官方移动端结构把 2030 行的 main.rs 拆成了四个文件：
 *   lib.rs（组装 + run）、app.rs（三端共用命令）、lyric.rs（桌面歌词窗）、
 *   main.rs（12 行，只调 run）。
 *
 * 本文件下面几条判据查的是「原生层里有没有这段逻辑」（prefer_opaque /
 * linux_has_compositor 的降级），那段逻辑现在住在 lyric.rs。写死 main.rs
 * 会让这些历史护栏在重构时**毫无征兆地变红** —— 而它们要守的事实并没有变。
 *
 * 所以改成读整个原生层：判据仍然有效，且以后再怎么挪文件都不用改这里。
 * ⚠️ 不要退回去写死单个文件名 —— 那正是「判据跟着实现位置漂移」的老毛病。
 */
const NATIVE_RS = ['lib.rs', 'app.rs', 'lyric.rs', 'main.rs']
  .map((f) => {
    try { return read('desktop', 'src-tauri', 'src', f); } catch (e) { return ''; }
  })
  .join('\n');
const MAIN_RS = NATIVE_RS;
const NETEASE_RS = read('desktop', 'src-tauri', 'src', 'netease.rs');
const LYRIC_HTML = read('desktop', 'lyric.html');
const SERVER_JS = read('server.js');
const NETEASE_JAVA = read('android', 'app', 'src', 'main', 'java', 'com', 'ripple', 'app',
  'NeteaseClient.java');
const SYNC_SH = read('android', 'sync-version.sh');
const VERSION_FACTS = read('scripts', 'version-facts.js');

/**
 * 去掉注释，只留代码。
 *
 * 本文件的护栏常常在**注释里引用被禁止的写法**（例如解释「以前写死 6px
 * 为什么不行」时必然出现 "6px"）。不剥注释的话，这些解释性文字会让
 * 断言对着注释误报 —— 这正是 1.4.0 时 statusbar 测试踩过的坑。
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .map((l) => l.replace(/(^|[^:'"\\])\/\/.*$/, '$1'))
    .join('\n');
}

/* ============================================================
 * ① Windows 歌词清晰度
 * ============================================================ */

test('Rust：Windows 上优先进不透明窗（否则 ClearType 被关、字必然发虚）', () => {
  const src = stripComments(MAIN_RS);

  /*
   * 断言 1：必须存在按平台分叉的 prefer_opaque。
   *
   * 这是整条修复的入口。没有它，代码就还是「永远先试透明窗」，
   * 用户在 Windows 上拿到的必然是一块模糊玻璃。
   */
  assert.match(
    src,
    /cfg\(target_os\s*=\s*"windows"\)\s*\]\s*\n\s*let\s+prefer_opaque\s*=\s*true;/,
    'ensure_lyric_window 里必须有 #[cfg(target_os = "windows")] let prefer_opaque = true —— '
    + '透明窗在 Windows 上走 DWM 合成，DirectWrite 会关掉 ClearType，'
    + '症状就是用户报的「能打开但很糊」'
  );

  /*
   * 断言 2：Linux 必须按「有没有合成器」决定，且不许再出现 macOS 分支。
   *
   * 用户实测 Linux 端一直是正常的，不能为了修 Windows 把 Linux 也一律改成实底 ——
   * 那等于用一个平台的问题去破坏另一个平台的正确行为。Linux 只在
   * **确实没有合成器**时才降级（见下一条独立测试）。
   *
   * ⚠️ 这里同时断言**不存在 macOS 分支**：本项目只发三端
   * （Android / Windows / Linux），没有 macOS 包。曾经有一版为了「看起来
   * 平台全覆盖」加了 `target_os = "macos"` 的分支 —— 那是假装支持，
   * 代码里出现一个平台却没有对应产物，只会让后来的人以为它在支持范围内。
   */
  assert.match(
    src,
    /cfg\(target_os\s*=\s*"linux"\)\s*\]\s*\n\s*let\s+prefer_opaque\s*=\s*!linux_has_compositor\(\);/,
    'Linux 必须 prefer_opaque = !linux_has_compositor() —— 有合成器才用透明窗'
  );
  assert.doesNotMatch(
    src,
    /prefer_opaque[^;]*macos|macos[^\n]*prefer_opaque/,
    '不许给 prefer_opaque 加 macOS 分支 —— 本项目只有 Android/Windows/Linux 三端，'
    + '没有 macOS 产物，写它的分支等于假装支持'
  );

  /*
   * 断言 3：两次尝试的透明与否必须由 prefer_opaque 驱动，而不是写死 true/false。
   *
   * 这条防的是「加了个开关但没用上」的半成品：真正的行为分叉必须落到
   * build_lyric_window 的实参上。
   */
  assert.match(
    src,
    /let\s+\(first_transparent,\s*second_transparent\)\s*=\s*if\s+prefer_opaque\s*\{/,
    '两次创建尝试的 transparent 实参必须由 prefer_opaque 决定 —— '
    + '否则开关加了也不会生效'
  );

  /*
   * 断言 4：返回的「是否降级」标记必须跟着实际用的 transparent 走。
   *
   * opaque 字段驱动 lyric.html 铺底与阴影策略。这里写错的话，
   * 窗口是实底、页面却以为自己是透明的（或反过来），表现为
   * 「白底白字」或「实底上还挂着大模糊阴影」—— 两种都很难从代码上看出。
   */
  assert.match(
    src,
    /Ok\(\(\)\)\s*=>\s*Ok\(!first_transparent\)/,
    '第一次创建成功时必须返回 Ok(!first_transparent) —— '
    + 'opaque 标记要和实际窗口形态一致，否则页面会按错的形态铺底/加阴影'
  );
});

test('lyric.html：不透明窗下必须关掉模糊阴影（底色可控就不需要描边）', () => {
  const src = stripComments(LYRIC_HTML);

  /*
   * 断言 1：阴影半径必须跟字号成比例，不能再是写死的 6px。
   *
   * Android 侧的公式是 max(2, sizeSp * 0.28)，15sp ≈ 4.2px；
   * 而桌面端原来写死 6px —— 同样一行字，描边粗约 40%。
   * 这是「糊」的第二半成因，和 ClearType 那半必须一起修。
   */
  /*
   * 判据拆成两条，不去硬啃「Math.max(2, (…)*0.28)」这个带嵌套括号的完整形状 ——
   * 嵌套括号让单条正则极易写错（我第一次就写成了 [^)]*，遇到 isFinite(size)
   * 里的右括号就断掉）。分开断言「用 Math.max(2, …)」和「乘 0.28」
   * 既够严（两件都必须有），又不会因为参数表达式换个写法就误报。
   */
  assert.match(
    src,
    /var\s+shR\s*=\s*Math\.max\(\s*2\s*,/,
    '阴影半径必须用 Math.max(2, 字号…) 的形式 —— 与 Android 的 max(2, sizeSp*0.28) 对齐'
  );
  assert.match(
    src,
    /var\s+shR\s*=[^\n]*\*\s*0\.28/,
    '阴影半径必须乘 0.28 系数（与 Android 同一条公式）—— '
    + '写死平铺值会让桌面端描边比手机端粗约 40%，字就糊了'
  );

  /*
   * 断言 2：必须有不透明窗的专门分支，且该分支不带 blur。
   *
   * 判据是「opaqueWin 为真时不出现 px 半径的模糊阴影」。
   * 用 opaqueWin 变量而不是再判一次 class，是为了让「判断形态」只有一处。
   */
  assert.match(
    src,
    /var\s+opaqueWin\s*=\s*document\.documentElement\.classList\.contains\(\s*'opaque'\s*\)/,
    'lyric.html 必须用一个 opaqueWin 变量统一表达窗口形态 —— '
    + '散落多处 classList.contains 会漂移'
  );
  assert.match(
    src,
    /opaqueWin\s*\?\s*'0 1px 2px rgba\(0,0,0,\.55\)'/,
    '不透明窗的阴影必须是「无高斯模糊」的单层投影 —— '
    + '实底窗口上再叠模糊阴影只会让字更糊'
  );
});

test('lyric.html：opaque 形态变化后必须重画（否则阴影停在旧形态）', () => {
  const src = stripComments(LYRIC_HTML);

  /*
   * applyOpaque 只切 class 不重画的话，render() 里按 html.opaque 算出的
   * 阴影会停留在切换前的值 —— 表现为「窗口已经是实底了，字还是糊的」。
   * 这类 bug 在静态代码里完全看不出，只能靠断言「切换后必须调 render」
   * 来守住。
   */
  const i = src.indexOf('function applyOpaque(');
  assert.ok(i >= 0, 'lyric.html 必须有 applyOpaque()');
  const body = src.slice(i, src.indexOf('\n  }', i));
  assert.match(
    body,
    /render\s*\(\s*\)/,
    'applyOpaque() 里必须调用 render() —— 只 toggle class 不重画的话，'
    + '阴影会停留在旧形态，用户看到「实底窗口 + 模糊字」'
  );
});

/* ============================================================
 * ② 歌曲简介：链路上必须带 id，三端必须有对应命令
 * ============================================================ */

test('mapSong 必须留下 albumId 与 artistIds（否则详情面板无从查起）', () => {
  const src = stripComments(NET_EASE);

  /*
   * 这是 1.4.1 那个 bug 的**真正根因**：以前 mapSong 只保留专辑名和歌手名
   * 两个字符串，id 被丢弃 —— 详情面板即使想查简介也没有 id 可查。
   * 所以这条断言比「面板里有没有简介」更本质。
   */
  assert.match(
    src,
    /albumId:\s*typeof\s+al\.id\s*===\s*'number'\s*\?\s*al\.id\s*:\s*0/,
    'mapSong 必须输出 albumId（缺失时 0，让上层用 falsy 判断，'
    + '而不是拿 undefined 去拼 .../album/undefined 这种脏请求）'
  );
  assert.match(
    src,
    /artistIds:\s*ar\.map\(\s*\(a\)\s*=>\s*a\.id\s*\)/,
    'mapSong 必须输出 artistIds（详情面板要靠它取歌手简介，合唱曲目有多个）'
  );

  /*
   * 断言：id 校验必须是纯数字。
   *
   * id 会被拼进上游 URL 路径（v1/album/<id>），不校验就等于给了路径穿越口子
   * —— 与 comments 当年的问题同型（id="1../../logout" 能跳出白名单）。
   */
  assert.match(
    src,
    /async albumDetail\(id\)\s*\{[\s\S]*?if\s*\(!\s*\/\^\\d\+\$\/\.test\(raw\)\)/,
    'albumDetail 必须先校验 id 是纯数字再发请求（id 会拼进上游 URL 路径）'
  );
  assert.match(
    src,
    /async artistDetail\(id\)\s*\{[\s\S]*?if\s*\(!\s*\/\^\\d\+\$\/\.test\(raw\)\)/,
    'artistDetail 必须先校验 id 是纯数字再发请求（同上）'
  );
});

test('album_detail / artist_detail 三端都有实现且路径一致', () => {
  const paths = {
    'server.js': [/ncmPost\(\s*'v1\/album\/'\s*\+/, /ncmPost\(\s*'v1\/artist\/'\s*\+/],
    'NeteaseClient.java': [/post\(\s*"v1\/album\/"\s*\+/, /post\(\s*"v1\/artist\/"\s*\+/],
    'netease.rs': [/format!\(\s*"v1\/album\/\{/, /format!\(\s*"v1\/artist\/\{/],
  };
  const sources = {
    'server.js': stripComments(SERVER_JS),
    'NeteaseClient.java': stripComments(NETEASE_JAVA),
    'netease.rs': stripComments(NETEASE_RS),
  };

  for (const [name, src] of Object.entries(sources)) {
    for (const re of paths[name]) {
      assert.match(
        src,
        re,
        `${name} 缺一条 1.4.1 新增的上游路径（${re}）—— `
        + '三端命令表必须逐条一致，check-manifest-consistency 的 A/B 段会拦，'
        + '但这里先给出「是哪一端漏了」的具体原因'
      );
    }
    /* 命令名也必须三端都在，否则 A 段会报「缺某端实现」 */
    assert.match(src, /album_detail/, `${name} 必须有 album_detail 命令`);
    assert.match(src, /artist_detail/, `${name} 必须有 artist_detail 命令`);
  }

  /*
   * ===== id 校验的回归守护（1.4.2 审查 M-6）=====
   *
   * 上面那些断言只查「命令名存在、路径形状对」，**不查 id 校验**。
   * 审查员做过的变异测试：把 Java 里 `if (!aid.matches(...))` 改成
   * `if (false)`，本文件 19/19 依旧全绿 —— 也就是说 id 校验被删掉，
   * 测试根本不会红。
   *
   * 为什么这条重要：id 会被拼进上游 URL 路径（`v1/album/<id>`），
   * 不校验就能靠 URL 归一化跳出白名单（`1../../logout` 这类，
   * comments 当年就踩过）。三端各有一道，正是「不依赖单一防线」，
   * 所以每一道都要有回归守护。
   *
   * 写法上刻意容纳等价表述：Rust 用 `is_ascii_digit()`，Java 用正则
   * `matches("^\d+$")`，Node 用 `/^\d+$/` —— 断的是「这一端确实做了
   * 纯数字判定」，不是某一种函数名，重构换成 `isDigitsOnly` 之类不会误报。
   */
  /*
   * 判据用「源码里出现的字面片段」而不是正则套正则：
   * 各端的写法是固定的（三端都是同一批人维护、同一套注释），
   * 用字面片段最不容易因为转义层数写错而假绿。
   */
  /*
   * 判据必须**落在该命令的处理块内**，不能只做「整个文件里有没有这个串」——
   * 变异测试实测：Java 里 comments 等三处都有同样的 `matches("^\d+$")`，
   * 只把 album_detail 那处改成 `if (false)`，整文件搜索依旧命中，
   * 断言假绿。所以先切出命令块（从命令名到下一个 case/arm 起点），
   * 再在块内找校验。
   */
  /*
   * 窗口必须**在下一条 case 之前截断**。
   *
   * 变异测试实测：只给固定 400 字符长度时，server.js 的 album_detail 块
   * （约 150 字符）会把后面的 artist_detail 块一起圈进来 —— 改坏前者的校验，
   * 窗口里仍有后者的 `\d+`，断言假绿。所以窗口上界取「下一个 case/arm 起点」。
   */
  const guardWindow = (src, marker, size) => {
    const i = src.indexOf(marker);
    if (i < 0) return '';
    const rest = src.slice(i + marker.length, i + marker.length + size);
    const cut = rest.search(/\bcase\s+['"]|\n\s*"[a-z_]+"\s*=>/);
    return rest.slice(0, cut < 0 ? rest.length : cut);
  };
  /*
   * 三端写法不同：JS 是 /^\d+$/（源码里就是 `^\\d+$`），Java 在字符串里是
   * `"^\\\\d+$"`（源码层两个反斜杠），Rust 用 is_ascii_digit()。
   * 所以判据只要求「块内出现 \d+ 或 is_ascii_digit」，不锁死反斜杠层数 ——
   * 锁死层数正是刚才第一次写错、变成假红的那个坑。
   */
  const DIGIT_RE = /\\d\+|is_ascii_digit/;
  /*
   * 【M-7 / 1.4.5】范围从 2 条扩到 3 条：补上 comment_add。
   *
   * 1.4.4 审查实测：Android 侧的 comment_add **零校验**（另两端都有三道），
   * 而本守护当时只覆盖 album_detail / artist_detail，所以那个缺口
   * 既没有被测试抓到、也没有被 checker 抓到
   * （comment_add 在 checker 的 LOCAL_ONLY 里，豁免的只是「路径比对」，
   *  参数校验从来没进过任何守护范围）。
   */
  const idGuardChecks = {
    'server.js': [
      [DIGIT_RE.test(guardWindow(sources['server.js'], "case 'album_detail'", 400)), 'album_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['server.js'], "case 'artist_detail'", 400)), 'artist_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['server.js'], "case 'comment_add'", 400)), 'comment_add 块内'],
    ],
    'NeteaseClient.java': [
      [DIGIT_RE.test(guardWindow(sources['NeteaseClient.java'], 'case "album_detail"', 400)), 'album_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['NeteaseClient.java'], 'case "artist_detail"', 400)), 'artist_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['NeteaseClient.java'], 'case "comment_add"', 400)), 'comment_add 块内'],
    ],
    'netease.rs': [
      [DIGIT_RE.test(guardWindow(sources['netease.rs'], '"album_detail" =>', 400)), 'album_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['netease.rs'], '"artist_detail" =>', 400)), 'artist_detail 块内'],
      [DIGIT_RE.test(guardWindow(sources['netease.rs'], '"comment_add" =>', 400)), 'comment_add 块内'],
    ],
  };
  for (const [name, checks] of Object.entries(idGuardChecks)) {
    for (const [ok, label] of checks) {
      assert.ok(
        ok,
        `${name} 的 ${label} 必须做 id 纯数字校验 —— `
        + 'id 会拼进上游 URL 路径，不校验就有路径穿越风险。'
        + '删掉校验后本文件其余用例仍会全绿，所以这里必须单独守一条'
      );
    }
  }
});

test('歌曲详情面板：必须真的调用两条新命令，且长文本要能滚动', () => {
  const src = stripComments(APP_JS);

  /*
   * 断言 1：面板必须真的去取简介。
   *
   * 这是「加了命令却没人用」的防线 —— 后端齐全、前端不调，
   * 用户看到的面板会和改之前完全一样，而所有测试都绿。
   */
  assert.match(src, /Netease\.albumDetail\(/, 'showTrackDetail 必须调用 Netease.albumDetail()');
  assert.match(src, /Netease\.artistDetail\(/, 'showTrackDetail 必须调用 Netease.artistDetail()');

  /*
   * 断言 2：异步回来时弹窗可能已经被关掉，必须判 isConnected。
   *
   * 不判的话，用户在请求飞行的几百毫秒里点了「知道了」，
   * 回调会对已移除的节点写 DOM —— 轻则无效，重则在某些 WebView 上抛异常。
   */
  assert.match(
    src,
    /if\s*\(!\s*wrap\.isConnected\s*\)\s*return;/,
    '简介异步回调里必须判 wrap.isConnected —— 用户可能在请求飞行期间就关掉了弹窗'
  );

  /*
   * 断言 3：简介文本必须走 textContent / createTextNode，不能拼进 innerHTML。
   *
   * 简介是**上游返回的任意文本**（用户可编辑的专辑介绍），
   * 拼 innerHTML 等于把 XSS 面交给第三方接口。
   */
  assert.match(
    src,
    /body\.textContent\s*=|createTextNode\(/,
    '简介正文必须用 textContent / createTextNode 写入 —— '
    + '简介是上游任意文本，拼 innerHTML 会引入 XSS 面'
  );
  assert.doesNotMatch(
    src,
    /\$\('\[data-body\]',\s*sec\)\.innerHTML\s*=/,
    '简介正文不许用 innerHTML 写入（同上，上游文本不可信）'
  );
});

test('长简介的样式必须限高滚动，且保留上游换行', () => {
  const css = read('app', 'css', 'components.css');

  /*
   * 实测简介能到 700 字。没有 max-height 时弹窗会被撑出屏幕，
   * 底部按钮点不到 —— 这是「功能加上了但用不了」的典型形态。
   * 同类的还有 white-space:pre-wrap：网易云专辑简介靠空行分段，
   * 不保留换行会变成一大坨连续文字。
   */
  assert.match(css, /\.td-p\{[^}]*max-height/, '.td-p 必须限高（长简介不能撑爆弹窗）');
  assert.match(css, /\.td-p\{[^}]*overflow-y:\s*auto/, '.td-p 必须可滚动（长简介要能读完）');
  assert.match(
    css,
    /\.td-p\{[^}]*white-space:\s*pre-wrap/,
    '.td-p 必须 white-space:pre-wrap —— 网易云专辑简介靠空行分段，不保留换行会糊成一坨'
  );
  assert.match(css, /\.modal\{[^}]*max-height/, '.modal 必须有高度上限（详情弹窗会超屏）');
});

/* ============================================================
 * ③ 1.4.1 顺手修掉的护栏缺陷：版本号验收拿错字段
 * ============================================================ */

test('sync-version.sh 的逐项验收不能再拿 versionName 一刀切', () => {
  const src = stripComments(SYNC_SH);

  /*
   * 这条守的是一个**真实存在过**的护栏 bug，不是假想：
   *
   * SYNC_TARGETS 遍历原来对每一项都 `grep -qF "$VN"`（VN = versionName）。
   * 但 app/sw.js 只承载 versionCode（`const CACHE = 'ripple-141';`），
   * 文件里根本没有 versionName。它此前一直「通过」纯属侥幸 ——
   * sw.js 里有一句注释写着「听歌识曲（1.4.0）」，而当时 $VN 正好也是 1.4.0。
   * 发 1.4.1 时注释没跟着改，护栏立刻误报成「你没同步 sw.js」。
   *
   * 一个会误报的护栏比没有护栏更糟：它把真正的漏项淹在噪音里，
   * 久而久之所有人都学会「这条红了不用管」。
   *
   * 修法是让每一项按自己声明的字段去验收（字段在 version-facts.js 的
   * COPIES 里，唯一来源），而不是在 bash 里猜。
   */
  assert.match(
    src,
    /--verify-path/,
    'sync-version.sh 必须通过 scripts/version-facts.js --verify-path 逐项验收 —— '
    + '这样才能按各副本自己的字段（sw.js 是 versionCode，其余是 versionName）判断'
  );
  assert.doesNotMatch(
    src,
    /grep -qF -- "\$VN" "\$_abs"/,
    '不许再用 grep "$VN" 一刀切验收所有副本 —— sw.js 承载的是 versionCode，'
    + '这条判据必然误报（1.4.1 发版时真实踩到）'
  );
});

test('version-facts.js 提供 --verify-path，且区分「未登记」与「不一致」', () => {
  const src = stripComments(VERSION_FACTS);

  assert.match(src, /--verify-path/, 'version-facts.js 必须提供 --verify-path 子命令');
  /*
   * 退出码语义必须区分：
   *   2 = 路径不在 COPIES 里（清单加了一项但没登记解析器 —— 另一种缺陷）
   *   1 = 值与真值源不一致（真正的漏同步）
   * 两者提示的修法完全不同，合并成一个码会让 bash 那边没法给出准确指引。
   */
  assert.match(
    src,
    /return\s+2;/,
    '--verify-path 必须用退出码 2 表示「路径未在 COPIES 登记」，'
    + '与「值不一致」(1) 区分开 —— 两种缺陷的修法不同'
  );
});

test('老曲目对象缺 id 时必须自动补齐（升级兼容，否则老用户看不到简介）', () => {
  const src = stripComments(APP_JS);

  /*
   * 这条是**本机实测抓到的**真实问题，不是假想的：
   *
   * 1.4.1 才开始在 mapSong 里输出 albumId / artistIds。而播放队列、
   * 「我喜欢的」、上次播放那首，都是升级前就存进本地存储的曲目对象 ——
   * 它们没有这两个字段。第一次在 Linux 上跑新版点「歌曲详情」，
   * 面板直接写「这首曲目没有带上专辑信息」，看起来像功能没生效。
   *
   * 所以必须有 ensureTrackIds() 这样的兜底：字段缺失时用 neId 重新拉一次
   * song_detail，把 id 写回**同一个曲目对象**（队列里的引用跟着更新），
   * 只补一次。
   */
  assert.match(
    src,
    /async function ensureTrackIds\(t\)/,
    '必须有 ensureTrackIds() 兜底：老曲目对象没有 albumId/artistIds，'
    + '不补的话老用户升级后打开任何老歌都显示「取不到简介」'
  );

  /*
   * 断言：fillAlbum / fillArtist 在缺 id 时必须**先调** ensureTrackIds，
   * 而不是直接报「没有带上信息」。顺序也重要 —— 必须先补再判断，
   * 否则补了也没用（已经走进了报错分支）。
   */
  const albumIdx = src.indexOf('async function fillAlbum(');
  const artistIdx = src.indexOf('async function fillArtist(');
  assert.ok(albumIdx > 0 && artistIdx > 0, 'fillAlbum / fillArtist 必须存在');

  const albumBody = src.slice(albumIdx, artistIdx);
  const ensureCall = albumBody.indexOf('await ensureTrackIds(t)');
  const bailOut = albumBody.indexOf('没有带上专辑信息');
  assert.ok(
    ensureCall > 0,
    'fillAlbum 必须先 await ensureTrackIds(t) —— 老曲目要补 id 才查得到简介'
  );
  assert.ok(
    ensureCall < bailOut,
    'ensureTrackIds 必须在「没有带上专辑信息」这个报错分支**之前**调用，'
    + '否则补了 id 也走不到查询'
  );

  /*
   * 断言：回填只能写这两个字段，不能整体替换曲目对象。
   *
   * 整体替换（如 Object.assign(t, fresh) 或 t = fresh）会丢掉 src / srcAt
   * —— 那是播放地址与它的过期时间。丢了之后暂停再播放会被当成
   * 「音源失效」并自动跳歌，这正是 README 里写过的那个坑。
   */
  assert.match(
    src,
    /if \(fresh\.albumId\) t\.albumId = fresh\.albumId;/,
    '回填必须逐字段写入 —— 整体替换曲目对象会丢掉 src/srcAt，'
    + '导致暂停后恢复被当成音源失效而跳歌'
  );
  assert.doesNotMatch(
    src,
    /Object\.assign\(t,\s*fresh\)/,
    '不许 Object.assign(t, fresh) —— 会覆盖 src/srcAt（播放地址与过期时间）'
  );
});

/* ============================================================
 * ④ 1.4.1：主题覆盖（实色铺在玻璃上）+ 评论分页
 * ============================================================ */

test('玻璃面板里的吸顶/固定条不许用不透明 --bg 铺实色', () => {
  const css = read('app', 'css', 'components.css');

  /*
   * 用户报的**两条**反馈其实是同一个病：
   *   ①「知道了这个按钮下面没有主题覆盖」
   *   ②「评论区『精选评论』『最新评论』下方没有主题覆盖」
   *
   * 根因一样：.modal-btns 与 .cmt-hd 都用
   *   background: color-mix(in srgb, var(--bg) XX%, ...)
   * 而 --bg 是**应用背景的不透明实色**（浅色 #F1EEEA / 深色 #07070b）。
   * 把它铺在一条玻璃面板上，等于在毛玻璃上贴了一条纯色胶带 ——
   * 浅色主题下就是一条明显发白的实心横条。用户描述成「没有被主题覆盖」。
   *
   * 这条断言是「形状」级的机械防护：只要这两个选择器里再出现
   * 拿 --bg 当背景的写法，就变红。用 stripComments 避免被解释性注释误伤
   * （上面的注释里就写着旧写法的原文）。
   */
  const stripped = stripComments(css);
  const offenders = [];
  for (const sel of ['.modal-btns', '.cmt-hd']) {
    /* 取该选择器的规则体（到第一个 } 为止） */
    const i = stripped.indexOf(sel + '{');
    if (i < 0) continue;
    const body = stripped.slice(i, stripped.indexOf('}', i));
    if (/background\s*:[^;]*var\(--bg\)/.test(body)) offenders.push(sel);
  }
  assert.deepEqual(
    offenders,
    [],
    '这些选择器拿不透明的 --bg 当背景铺在玻璃面板上，会显示成一条与主题脱节的实色带：'
    + offenders.join(', ') + '。请改用 var(--panel2) + backdrop-filter'
  );
});

test('弹窗按钮条必须融入玻璃本体：不许自带任何背景/玻璃材质', () => {
  const css = stripComments(read('app', 'css', 'components.css'));
  const appjs = stripComments(APP_JS);

  /*
   * ⚠️ 这条测试是「上一版修错」的产物，记录完整推理，别再退回旧写法。
   *
   * 用户第二次报同一个地方（附了截图）：「歌曲详细页面下面还是没有和这个页面
   * 同液态玻璃」。上一版已经把 --bg 换成 --panel2 + backdrop-filter，
   * 测试也绿了 —— 但真机仍然是**一条明显发白的实心带**。
   *
   * 为什么 --panel2 也不行（这是上一版漏掉的关键）：
   * .modal 本身是 .glass，背景已经是半透明白渐变；按钮条再叠一层
   * rgba(255,255,255,.42)，两层半透明相乘后透光率被压掉一大半，
   * 于是永远比主体亮一截。而给按钮条再加 backdrop-filter 只会更糟：
   * 它采样的是父级玻璃之下的画面，再模糊一次，结果是更白更糊。
   * 实测（无头 Chrome + 真实 index.html 的玻璃折射滤镜）：
   *   底栏与主体色差 ≈ 100/255 RGB，肉眼是两块材质。
   *
   * 真正的病根是**结构**：把按钮条做成"浮在玻璃上的条"，它就必须自带
   * 背景色，自带背景色就必然与玻璃分层。所以 1.4.1 改成：
   *   .modal 变成纵向 flex，滚动交给 .modal-body，
   *   .modal-btns 是**不参与滚动的普通子元素**，且背景必须是 transparent。
   * 实测色差降到 2/255 RGB，肉眼无分层。
   *
   * 所以这里断言两件事，缺一不可：
   *   ① .modal-btns 不许有任何背景色、也不许再挂 backdrop-filter
   *      （它就是玻璃本体的一部分，自己没有材质）；
   *   ② modal() 必须把 .modal-btns 移出滚动区，否则按钮会跟着内容滚走。
   */
  const i = css.indexOf('.modal-btns{');
  assert.ok(i >= 0, '.modal-btns 规则不见了');
  const body = css.slice(i, css.indexOf('}', i));

  assert.match(
    body,
    /background\s*:\s*transparent/,
    '.modal-btns 必须是 background:transparent —— 它是弹窗玻璃本体的一部分，'
    + '不许自带背景色。任何背景色叠在半透明玻璃上都会比主体亮一截'
    + '（--panel2 也救不了，实测差 ≈100 RGB），用户看到的就是'
    + '「底部这条没跟主体同材质」。'
  );
  assert.doesNotMatch(
    body,
    /backdrop-filter\s*:/,
    '.modal-btns 不许再挂 backdrop-filter —— 它已经在 .modal 的玻璃内部，'
    + '再模糊一次只会更白更糊；遮字的需求应该靠「不参与滚动」解决，而不是靠材质叠加。'
  );
  assert.doesNotMatch(
    body,
    /position\s*:\s*sticky/,
    '.modal-btns 不该再用 sticky —— 它现在在滚动容器外面，天然贴底。'
    + '用 sticky 说明结构又退回「和正文同处一个滚动容器」了。'
  );

  /* ② 结构：modal() 必须把按钮条搬出 .modal-body */
  assert.match(
    appjs,
    /appendChild\(_btns\)/,
    'modal() 必须把 .modal-btns 移出 .modal-body 并挂到 .modal 上 —— '
    + '留在滚动区里它就会跟着内容一起滚走'
  );
  assert.match(
    appjs,
    /<div class="modal glass"><div class="modal-body">/,
    'modal() 的模板必须包含 .modal-body 包裹层（滚动容器与玻璃外框分离）'
  );

  /* ③ .modal 自身必须把滚动交给 .modal-body，不能自己再滚 */
  const mi = css.indexOf('.modal{');
  assert.ok(mi >= 0, '.modal 规则不见了');
  const mbody = css.slice(mi, css.indexOf('}', mi));
  assert.match(mbody, /display\s*:\s*flex/, '.modal 必须是纵向 flex 容器');
  assert.match(mbody, /flex-direction\s*:\s*column/, '.modal 必须是纵向 flex 容器');
  assert.doesNotMatch(
    mbody,
    /overflow-y\s*:\s*auto/,
    '.modal 自己不许再 overflow-y:auto —— 滚动必须交给 .modal-body，'
    + '否则按钮条会被一起卷进滚动区'
  );

  /* ④ 滚动区必须有 min-height:0，否则 flex 子项不会收缩，overflow 永远不触发 */
  const bi = css.indexOf('.modal-body{');
  assert.ok(bi >= 0, '.modal-body 规则不见了');
  const bbody = css.slice(bi, css.indexOf('}', bi));
  assert.match(
    bbody,
    /min-height\s*:\s*0/,
    '.modal-body 必须写 min-height:0 —— flex 子项默认 min-height:auto，'
    + '内容再长也不会收缩，弹窗会被撑破而不是滚动'
  );
  assert.match(bbody, /overflow-y\s*:\s*auto/, '.modal-body 必须自己滚动');
});

test('评论区分节标题必须融入玻璃：透明底且不吸顶', () => {
  const css = stripComments(read('app', 'css', 'components.css'));

  /*
   * 用户报了三轮，这一处与 .modal-btns 同源但修法不同，把推理写全，别再退回。
   *
   * ① 最早 `background:color-mix(in srgb,var(--bg) 82%,transparent)`：--bg 是
   *    应用背景实色，铺在玻璃 sheet 上就是一条白横条（用户原话「没有主题覆盖」）。
   * ② 上一版改成 `var(--panel2)` + `backdrop-filter`。**真机仍然发白** ——
   *    用户第二次附截图，两条标题依旧是实心白带。原因同 .modal-btns：
   *    --panel2 是 42% 白，叠在已半透明的 .np-sheet 玻璃上，两层半透明相乘
   *    使透光率被压掉一大半，永远比周围亮一截。
   *
   *    更关键的是：这里的 backdrop-filter **根本不生效**。
   *    祖先 .np-sheet 自带 backdrop-filter，形成了 backdrop root，
   *    子元素采不到 sheet 之下的画面。实测（无头 Chrome 采样 + md5 比对）：
   *    「只加模糊不加背景」与「完全透明」的输出**逐字节完全相同**。
   *    所以「靠模糊遮字」这条在嵌套 backdrop root 里是走不通的。
   * ③ 现在：background:transparent + 去掉 position:sticky。
   *
   * 为什么必须同时去掉 sticky：吸顶元素一定要遮住从下面滚过的东西，
   * 只能靠不透明底（白条来源）或模糊（上面已证无效）。
   * 只去底色、留 sticky 会得到最糟的结果 —— 滚动时两行字直接叠在一起，
   * 已实测截图确认。标题跟着列表滚走则既不用遮也不重叠。
   * 代价是滚动中不再常驻显示分组名，但热评/最新只是分组标签不是导航，
   * 换取一整块连续玻璃符合用户诉求。
   */
  const i = css.indexOf('.cmt-hd{');
  assert.ok(i >= 0, '.cmt-hd 规则不见了');
  const body = css.slice(i, css.indexOf('}', i));

  assert.match(
    body,
    /background\s*:\s*transparent/,
    '.cmt-hd 必须 background:transparent —— 它是玻璃本体的一部分。'
    + '--panel2 叠在 .np-sheet 玻璃上仍会发白（两层半透明相乘，实测差约 100/255）'
  );
  assert.doesNotMatch(
    body,
    /backdrop-filter\s*:/,
    '.cmt-hd 不许挂 backdrop-filter：祖先 .np-sheet 自带 backdrop-filter 形成'
    + 'backdrop root，这里是采不到画面的（实测与完全透明输出逐字节相同），纯属死代码'
  );
  assert.doesNotMatch(
    body,
    /position\s*:\s*sticky|position\s*:\s*fixed/,
    '.cmt-hd 不许吸顶。吸顶就必须遮住滚过的文字：不透明底会变成白条，'
    + '模糊在嵌套 backdrop root 里无效 —— 只剩「两行字叠在一起」这一种结果。'
    + '让它跟着列表滚走，才既能透明又不出重叠'
  );
  assert.doesNotMatch(
    body,
    /var\(--panel2\)|var\(--panel\)/,
    '.cmt-hd 不许再用半透明面板色当背景（上一版就是这么修的，真机仍然发白）'
  );
});

test('评论必须能翻页：有「加载更多」入口，且带上 offset', () => {
  const src = stripComments(APP_JS);

  /*
   * 用户报「评论区只显示部分评论，没有加载更多按钮」。
   * 根因：前端只请求一次 limit=30 / offset=0 就完事，之后再也不请求，
   * 界面也没有任何「还有更多」的提示 —— 1605 条评论看起来只有 30 条。
   * 后端三条命令（server.js / Java / Rust）一直支持 offset，缺的只是前端。
   */
  assert.match(
    src,
    /function loadMoreComments\(/,
    '必须有 loadMoreComments() —— 只请求第一页的话，长评论区看起来像只有一页'
  );
  assert.match(
    src,
    /Netease\.comments\(\s*t\.neId,\s*CMT_PAGE_SIZE,\s*wantOffset\s*\)/,
    '加载更多必须把 offset 一起传给 Netease.comments —— 不传 offset 会重复拉到第一页'
  );
  assert.match(
    src,
    /function cmtFooterHtml\(/,
    '必须有 cmtFooterHtml() 渲染列表底部（按钮 / 已到底 / 剩余条数）'
  );

  /*
   * 初始渲染也必须带上底部那一行。
   *
   * 这是最容易漏的一处：写了 loadMoreComments 和 footer 函数，
   * 但首屏 innerHTML 拼的时候忘了拼 footer —— 用户依然看不到按钮，
   * 而所有「函数存在」的断言都还是绿的。所以这条断言直接锚在首屏拼接上。
   */
  assert.match(
    src,
    /cmtLatest">\$\{list\}\$\{cmtFooterHtml\(/,
    '首屏渲染必须把 cmtFooterHtml() 拼进去 —— 只定义不渲染，用户照样看不到「加载更多」'
  );

  /*
   * 点按钮时必须有 loading 防重入。
   * 没有的话连点两下会用同一个 offset 发两次请求，评论成对重复出现。
   */
  assert.match(
    src,
    /if \(_cmtPage\.loading\) return;/,
    '加载更多必须有 loading 防重入 —— 连点两下会用同一个 offset 拉两次，评论重复'
  );

  /*
   * 请求回来后必须复核「这批数据是为哪首歌/哪个 offset 取的」。
   * 与 L-17（切歌后旧评论覆盖新面板）同一类错误，翻页这条路更容易踩：
   * 用户在翻页途中切歌，旧歌的下一页会被追加到新歌列表里。
   */
  assert.match(
    src,
    /_cmtPage\.key !== t\.id/,
    '翻页前必须核对 _cmtPage.key 与当前曲目 id 一致 —— 切歌后不能再为上一首翻页'
  );
  assert.match(
    src,
    /Player\.track\.id !== _cmtPage\.key/,
    '翻页回来后必须再核对一次歌曲身份 —— 用户在请求飞行期间可能已经切歌，'
    + '不核对会把旧歌的下一页追加到新歌列表里'
  );
  assert.match(
    src,
    /_cmtPage\.offset !== wantOffset/,
    '翻页回来后必须核对 offset 没变 —— 否则并行/重入会重复追加同一页'
  );
});

/* ============================================================
 * ⑤ 1.4.1：桌面端顶栏对齐 + Linux 无合成器降级
 * ============================================================ */

test('窗口按钮容器必须从 --safe-t 起算，与页面顶栏共用同一基准', () => {
  const src = read('desktop', 'bridge.js');

  /*
   * 用户报「播放器右上角那三个点（更多播放设置）没有和右边三个
   * 关闭/全屏/最小化对齐」。
   *
   * 根因：窗口按钮是 bridge.js 用 position:fixed 摆上去的，**不在页面流里**；
   * 旧写法 `top:0; height:56px; align-items:center` 把它摆在距顶 28px 处。
   * 而页面顶栏按钮的位置是 `padding-top: var(--safe-t)` + 按钮高，
   * 桌面端 --safe-t = 18px，中线约 35~36px。两套各算各的，实测差 11.8px。
   *
   * 修法：容器 top 直接用 var(--safe-t)、高度用按钮高，
   * 两边都从同一个变量出发，改一处两边一起动，不可能再分叉。
   */
  assert.match(
    src,
    /top:var\(--safe-t/,
    '窗口按钮容器的 top 必须用 var(--safe-t) 起算 —— 写死 top:0 + 固定高度'
    + '会和页面顶栏按钮错开（实测差 11.8px）'
  );
  assert.doesNotMatch(
    src,
    /height:56px;\s*\/\* 与页面顶栏同一视觉中线/,
    '不许再用「固定 56px 高 + 居中」去模拟顶栏中线 —— --safe-t 是变量，'
    + '写死一个数必然在某个形态（横屏/小窗）下又错开'
  );

  /*
   * 断言：容器高度必须跟着按钮尺寸变量走，而不是另一个魔法数。
   * 页面按钮是 34~36px，容器用 ${TB_BTN}px 才能保证中线真的重合。
   */
  assert.match(
    src,
    /height:\$\{TB_BTN\}px/,
    '窗口按钮容器高度必须用 TB_BTN 变量 —— 与按钮同高，居中后中线才与页面按钮重合'
  );
});

test('Linux 上探测不到合成器时必须降级为不透明歌词窗', () => {
  const rs = stripComments(NATIVE_RS);   /* 1.6.1：原生层已拆成四个文件，见上方 NATIVE_RS 注释 */

  /*
   * 本轮实机测试抓到：Xvfb（没有 compositor）上歌词窗是一块黑板。
   * 透明窗口的 alpha 混合完全依赖合成器（X11 的 _NET_WM_CM_S0）——
   * 没有合成器时 transparent(true) 只能退化成不透明黑底。
   *
   * 这不只是测试环境问题：只跑 WM 不跑合成器的老桌面、精简版发行版、
   * 远程 X 都会遇到，对那些人透明窗不是「不好看」而是**完全不可用**。
   */
  assert.match(
    rs,
    /fn linux_has_compositor\(\)/,
    '必须有 linux_has_compositor() 探测 —— 没合成器时透明窗会变成一块黑板'
  );
  assert.match(
    rs,
    /_NET_WM_CM_S0/,
    '探测判据必须是 X11 的 _NET_WM_CM_S0 —— 那是合成器自己声明的'
    + '「我接管了 0 号屏幕合成」标记（EWMH 标准）'
  );
  assert.match(
    rs,
    /let prefer_opaque = !linux_has_compositor\(\)/,
    'Linux 上必须 prefer_opaque = !linux_has_compositor() —— '
    + '有合成器才用透明窗'
  );

  /*
   * ⚠️ 这条守的是我**真正踩到的一个判据错误**，不是假想：
   *
   * xprop -root <prop> 在属性**不存在**时仍然以 0 退出！
   * 手工验证：查一个不存在的属性，输出 "_NET_WM_CM_S0:  not found."，退出码 0。
   * 第一版写的是 status.success()，于是恒为 true → 探测永远认为「有合成器」，
   * 降级逻辑一次都不触发（本机没有合成器、歌词窗仍是黑板，根因就是这个）。
   *
   * 正确判据必须看**输出内容**：属性存在时输出形如
   * "_NET_WM_CM_S0(CARDINAL) = 1"，不存在时是 "<名字>:  not found."。
   */
  assert.doesNotMatch(
    rs,
    /xprop[\s\S]{0,200}?\.status\(\)/,
    'xprop 探测不许用 status() —— xprop 在属性不存在时也以 0 退出，'
    + 'status.success() 恒为 true，降级永远不会触发（本轮实测踩到）'
  );
  assert.match(
    rs,
    /not found/,
    'xprop 探测必须检查输出里有没有 "not found" —— 那是属性不存在的唯一可靠信号'
  );

  /*
   * ⚠️ 这条守的是我**真正踩到的崩溃**，不是假想：
   *
   * 第一版探测用的是 gtk::Screen::is_composited()，看着更省事
   * （GTK 已替我们核对实现细节），但它在真机上 panic 了：
   *
   *   thread 'tokio-rt-worker' panicked at gtk-0.18.2/src/rt.rs:122:
   *   Attempted to initialize GTK from two different threads.
   *
   * 因为该函数由 tauri 的 worker 线程调用，而 GTK 初始化只能发生在主线程。
   * 所以探测器**不许碰 GTK/gdk** —— 必须保持线程无关。
   */
  assert.doesNotMatch(
    rs,
    /gtk::init\(\)|gdk::Screen|is_composited\(\)/,
    '探测器不许调用 GTK/GDK —— 它跑在 tauri 的 worker 线程上，'
    + '而 GTK 初始化只能在主线程，实测会 panic（Attempted to initialize GTK '
    + 'from two different threads）'
  );
});

test('构建必须做 bridge.js 产物语法自检（模板字符串被提前终止的防线）', () => {
  const sh = read('desktop', 'build-frontend.sh');

  /*
   * 这条守的是我在本轮**真实造成的一次事故**，不是假想：
   *
   * bridge.js 有一大段 CSS 写在模板字符串里（css.textContent = `...`）。
   * 我改写其中一段注释时写出了反引号 —— 模板字符串被提前终止，
   * 整个 bridge.js 语法错误。后果不是「某个样式坏了」，而是
   * **整个适配层一行都不执行**：窗口按钮、RippleNative 桥、歌词转发全消失。
   *
   * 而当时构建一路绿灯：build-frontend.sh 只复制+替换文本、不解析 JS；
   * cargo 只编译 Rust；前端测试集里也没有 bridge.js。
   * 最后是靠跑起来截图、肉眼发现右上角按钮不见了才查到的。
   *
   * 修法是在构建末尾对**产物**做 node --check —— 检查产物而不是源文件，
   * 因为产物才是真正打进包里的那份。
   */
  assert.match(
    sh,
    /node --check/,
    'build-frontend.sh 必须对产物做 node --check —— bridge.js 语法错误时'
    + '整个适配层不执行，而 cargo 与前端的测试都拦不住'
  );
  assert.match(
    sh,
    /\$DIST\/bridge\.js/,
    '语法自检的对象必须是 dist 里的产物（真正被打进包的那份），不是源文件'
  );
});

test('窗口按钮的垂直位置必须由运行时实测决定，不能只靠 CSS 推算', () => {
  const src = read('desktop', 'bridge.js');

  /*
   * 用户报「播放页三个点与窗口按钮没对齐」。
   *
   * 只把 CSS 的 top 从写死的 0 改成 var(--safe-t) 是**不够的** ——
   * 实测改完仍差 7px（换算逻辑像素约 10px）。原因是页面按钮的位置
   * 还受 margin / line-height / 父容器 padding 影响，而且播放页的
   * .np-top 与首页的 .topbar 结构不同、高度也不同，纯 CSS 推不准。
   *
   * 所以必须有一个运行时测量：getBoundingClientRect() 拿页面按钮的
   * 实际中线，反推容器的 top。量出来的值永远对，与 CSS 怎么改无关。
   */
  assert.match(
    src,
    /getBoundingClientRect\(\)/,
    '必须有运行时测量（getBoundingClientRect）—— 纯 CSS 推算实测仍差 7px'
  );
  assert.match(
    src,
    /box\.style\.top\s*=/,
    '必须把实测出来的位置写进容器 top —— 只测量不赋值等于没做'
  );
  /*
   * 断言：候选基准里必须包含 #npMore。
   * 播放页打开时它才是可见的那个按钮，没有它就只能拿首页顶栏去量 ——
   * 而两者的高度并不相同，正好是这条 bug 的成因。
   */
  assert.match(
    src,
    /getElementById\('npMore'\)/,
    '测量基准必须能取到播放页的 #npMore —— 播放页顶栏与首页顶栏高度不同，'
    + '只按首页量会再次错开'
  );
});

test('Release 收拢安装包时必须排除 Tauri 的构建工具目录', () => {
  const yml = read('.github', 'workflows', 'desktop-build.yml');

  /*
   * 用户要求跑三端 Release，结果 v1.4.1 的 Release 上多了 2 个资产：
   *   linuxdeploy-07333c6-x86_64.AppImage（19MB）
   *   linuxdeploy-plugin-appimage.AppImage（16MB）
   * 这是 Tauri 打 AppImage 时自己下载的**构建工具**，不是可安装的产物。
   *
   * 根因：release job 里用
   *   find dist -type f \( -name '*.deb' -o -name '*.AppImage' -o -name '*-setup.exe' \)
   * 递归按扩展名捞安装包，而 Tauri 把这两个工具放在
   *   bundle/appimage/tools/
   * 于是它们被当成产物收进 release/，再随 `files: release/*` 挂上公开 Release。
   *
   * 为什么 1.4.0 没漏：那版 Tauri 没把工具落到这个路径 —— 写法一直是脆的，
   * 只是这次环境变了才暴露。所以修法必须是「按目录排除」，
   * 而不是点名某两个文件（工具名带可变 sha，还会新增插件）。
   */
  assert.match(
    yml,
    /-not -path '\*\/bundle\/appimage\/tools\/\*'/,
    '收拢安装包的 find 必须排除 bundle/appimage/tools/ —— 否则 Tauri 自带的 '
    + 'linuxdeploy 工具会被当成产物挂到公开 Release 上'
  );

  /* 排除条件必须与那条 find 是同一条（写在其它地方等于没生效） */
  const iFind = yml.indexOf('find dist -type f');
  assert.ok(iFind > 0, '找不到收拢安装包的 find');
  const seg = yml.slice(iFind, yml.indexOf('echo "=== release/ ==="', iFind));
  assert.match(seg, /-not -path/, '排除条件必须写在同一条 find 里');
  assert.match(seg, /-name '\*\.deb'/, '仍要收 deb');
  assert.match(seg, /-name '\*\.AppImage'/, '仍要收 AppImage');
});

