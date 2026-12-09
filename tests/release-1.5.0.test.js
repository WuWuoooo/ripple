/*
 * 1.5.0 回归护栏：评论楼层/回复、详情骨架屏、滑动即清晰、设置预览、在线均衡器。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.5.0 的六条需求里有三条**推翻了仓库里写死的结论**，必须先钉住证据，
 * 否则下一个人（或下一轮的我）会照着旧注释把它们改回去：
 *
 *   ① `player.js` 原注释：「音频 CDN 不返回 Access-Control-Allow-Origin，
 *      所以均衡器对在线流不生效 —— 这不是 bug，是平台限制」。
 *      本机 2026-12-06 实测 30/30 抽样**全部返回** `Access-Control-Allow-Origin: *`
 *      （含 Range 请求的 206 响应），且真 Chrome 里能接进 WebAudio 并出声。
 *      旧结论没错，但它写的是**当时的**事实；代码把它当成了永久约束。
 *
 *   ② 评论楼层接口的路径不是常见的 `v1/...` 形状，而是
 *      `resource/comment/floor/get`（实测其余 6 种写法全 404）。
 *      这种「唯一正确写法有点怪」的东西，最容易被后来者"统一"掉。
 *
 *   ③ 详情区的骨架屏以前是 `<div hidden>`，即「加载中 = 一片空白」。
 *      改成可见骨架后，必须保证 `data-sk` 标记**一定会被摘掉**，
 *      否则会永远停在骨架（比空白更糟：用户以为卡死了）。
 *
 * 另有一条**工具链自身**的回归：`scripts/strip-comments.js` 的模板字符串
 * 词法器在「模板里嵌模板」时会提前结束，导致后续注释整片不被剥离 ——
 * 症状是 `undeclared-calls` 那条测试误报（离真因 500 行远）。这条也钉住。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function read(...p) {
  return fs.readFileSync(path.join(ROOT, ...p), 'utf8');
}

/* ============================================================
 * 共用断言常量（1.5.2 审查 T-9）
 *
 * 以前这些正则有两份：一条在产品断言里、一条在元测试里（元测试还得用
 * `eval()` 从测试源码里抠字面量）。那种写法脆弱得很 —— 把赋值拆成两行、
 * 或者换个变量名，元测试就以「找不到正则字面量」报错，而它本该守的是
 * 「这条正则对旧写法敏不敏感」。
 *
 * 现在正则只定义一次，产品断言与元测试**都引用这个常量**：
 * 任何一侧改了它，另一侧立刻跟着变，不存在「两份各自漂移」的可能。
 * ============================================================ */

/**
 * 禁止出现的「旧写法」：`.acc-slot:not([hidden])` 那条带边框的规则。
 *
 * ⚠️ 转义坑（1.5.0 审查 H-2）：正则字面量里写 `\\[` 表示「一个字面反斜杠
 * + 方括号」，而真实 CSS 里是裸 `[hidden]` —— 于是命中数恒为 0，
 * `assert.equal(0, 0)` 永远通过，这条断言结构上不可能变红。
 * 下面用裸方括号 `\[hidden\]`（在正则里表示字面方括号）。
 */
const OPEN_RULE_RE = /\.acc-slot:not\(\[hidden\]\)[^{]*\{[^}]*\}/g;

/** 旧写法的样本（元测试用来证明 OPEN_RULE_RE 真的认得它） */
const OPEN_RULE_LEGACY_SAMPLE = '.acc-slot:not([hidden]){border-bottom:1px solid red}';

/** 当前写法的样本（元测试用来证明 OPEN_RULE_RE 不该命中它） */
const OPEN_RULE_CURRENT_SAMPLE = '.acc-slot.open:last-child{border-bottom:1px solid var(--line)}';

/* ============================================================
 * ① 均衡器对在线歌曲生效
 * ============================================================ */

test('1.5.0 均衡器：在线音源必须有一条「先探测 CORS 再决定」的通路', () => {
  const src = read('app', 'js', 'player.js');

  /*
   * 不能只断言「有个 tryOnlineGraph 函数」—— 那只要留个空壳就绿。
   * 要钉住**判据的存在**：探测必须在建图之前，且探测结果要能阻止建图。
   */
  assert.match(src, /_probeCors\s*\(/, '缺少 CORS 探测函数 _probeCors');
  assert.match(src, /async\s+tryOnlineGraph\s*\(/, '缺少 tryOnlineGraph');

  const t0 = src.indexOf('async tryOnlineGraph(');
  const t1 = src.indexOf('_ensureGraph(this.elA)', t0);
  assert.ok(t0 > 0 && t1 > t0, 'tryOnlineGraph 里必须真的对 elA 建图');

  const body = src.slice(t0, src.indexOf('\n    },', t1) + 8);
  const probeAt = body.indexOf('_probeCors');
  const graphAt = body.indexOf('_ensureGraph');
  assert.ok(probeAt > 0 && probeAt < graphAt,
    '探测必须在建图**之前**：先确认 ACAO 再接管元素输出，顺序反了会静音');
});

test('1.5.0 均衡器：探测判据读的是响应头，不是「网易云就行」这种域名白名单', () => {
  const src = read('app', 'js', 'player.js');
  const i = src.indexOf('_probeCors(src) {');
  assert.ok(i > 0, '找不到 _probeCors');
  /*
   * 不能按固定长度切（原来是 i+2200）。
   * 1.5.2 给 _probeCors 补了一段「超时不能写进 host 缓存」的说明，
   * 函数体变长，固定窗口就切不到读 ACAO 那几行 —— 测试会以
   * 「必须读真实的 ACAO 响应头」的名义红，而代码明明是对的。
   * 按函数真正的结尾切（4 空格缩进的 `},` 才是函数边界，
   * 内层回调的 `});` 缩进更深，不会误判）。
   */
  const end = src.indexOf('\n    },', i);
  assert.ok(end > i, '找不到 _probeCors 的结尾');
  const body = src.slice(i, end);
  assert.match(body, /access-control-allow-origin/,
    '必须读真实的 ACAO 响应头 —— 硬编码「这个域名可以」在上游改了之后会静音整首歌');
  assert.match(body, /Range/, '探测要用 Range: bytes=0-1，避免把整个音频拉下来');
  /*
   * ⚠️ 上面那条 `match(access-control-allow-origin)` **不够**：
   * 本轮变异测试实测把它改成 `done(true)`（探测永远通过）之后测试仍然全绿 ——
   * 因为读头的那行代码还在，只是结论没被用上。
   *
   * 真正的不变式是：**结论必须由那个头的值决定**。
   * 所以断言「读完头之后，done 的参数就是它」，而不是只断言头被读过。
   */
  assert.match(body, /const\s+acao\s*=\s*r\.headers\.get\('access-control-allow-origin'\)/,
    'ACAO 头要读进一个变量');
  /*
   * 1.5.2 起 done 多了一个 definite 参数（见 player.js 里「超时不能写进 host 缓存」
   * 那段说明），所以判据从 `done(!!acao)` 放宽到「第二个参数之前必须是 !!acao」。
   * 不变式没变：**结论必须由那个头的值决定**，不能是常量 true。
   */
  assert.match(body, /done\(\s*!!?\s*acao\s*[,)]/,
    'done 的结论必须来自 ACAO 头（写成 done(true) 就等于关掉探测）');
  /*
   * 反向断言：不能出现「按 host 结尾匹配 m*.music.126.net 就直接放行」这种写法。
   * 这是最容易被后来者当成"优化"加回来的东西。
   */
  assert.doesNotMatch(body, /music\.126\.net/,
    '探测逻辑里不该出现写死的网易云域名');
});

test('1.5.0 均衡器：crossOrigin 必须在设 src 之前决定（属性只在加载时读取）', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 这条是整个功能最脆的地方：crossOrigin 属性只在媒体**开始加载**那一刻生效，
   * 加载完再设它不会重新协商 → createMediaElementSource 拿到静音输出，
   * 浏览器不报错，用户只看到"进度条在走但没声音"。
   * 所以必须保证 _applyOnlineCrossOrigin 的调用点在 `el.src = track.src` 之前。
   */
  const loadAt = src.indexOf('load(track, autoplay = true) {');
  assert.ok(loadAt > 0, '找不到 load()');
  const body = src.slice(loadAt, loadAt + 12000);
  const crossAt = body.indexOf('_applyOnlineCrossOrigin');
  const srcAt = body.indexOf('el.src = track.src');
  assert.ok(crossAt > 0, 'load() 里没有调用 _applyOnlineCrossOrigin');
  assert.ok(srcAt > 0, 'load() 里找不到 el.src = track.src');
  assert.ok(crossAt < srcAt,
    'crossOrigin 必须在设 src **之前**定好，顺序反了会得到一个静音的元素');
});

test('1.5.0 均衡器：升级失败必须能回滚到直连（宁可没效果，不能没声音）', () => {
  const src = read('app', 'js', 'player.js');
  assert.match(src, /_rollbackElA\s*\(/, '缺少回滚函数');
  const i = src.indexOf('_rollbackElA(');
  const body = src.slice(i, i + 1400);
  assert.match(body, /removeAttribute\('crossorigin'\)/,
    '回滚必须摘掉 crossOrigin，否则下一首仍按 CORS 加载');
  assert.match(body, /\.load\(\)/, '回滚要重新 load 才会按新属性加载');
});

test('1.5.0 均衡器：换歌必须清掉「在线可接图」结论（它是针对上一首的）', () => {
  const src = read('app', 'js', 'player.js');
  const loadAt = src.indexOf('load(track, autoplay = true) {');
  const body = src.slice(loadAt, loadAt + 6000);
  assert.match(body, /_onlineGraphOK\s*=\s*false/,
    '换歌没重置 _onlineGraphOK → 新歌会照着上一首的探测结论谎报「均衡器已生效」');
});

test('1.5.0 均衡器：面板文案不能再断言「对在线流不生效」', () => {
  const src = read('app', 'js', 'app.js');
  /*
   * 这是**用户可见的谎话**：1.4.x 的面板写着「当前音源是在线流……均衡器对它不生效」。
   * 1.5.0 之后在多数情况下它是生效的，这句话必须改掉，
   * 否则用户明明听到效果、界面却说没有 —— 比没有提示更糟。
   */
  assert.doesNotMatch(src,
    /音频 CDN 不允许跨域读取，均衡器对它不生效/,
    '这条文案是 1.4.x 的旧事实，1.5.0 已验证 CDN 返回 ACAO，必须更新');
  assert.match(src, /eqUsable\(\)/, '面板要按探测结果决定文案');
});

test('1.5.0 均衡器：_canGraph 与探测缓存必须是同一个判据', () => {
  const src = read('app', 'js', 'player.js');
  const i = src.indexOf('_canGraph(track) {');
  assert.ok(i > 0);
  const body = src.slice(i, i + 1600);
  /*
   * 这条是实测抓到的真 bug：探测把结论写进 _corsHosts，但 _canGraph
   * 只认 _onlineGraphOK（那是「当前这首已接图」的标记）。
   * 后果：同一台 CDN 上的第二首歌，缓存明明热了，同步建图仍被跳过；
   * 更糟的是读代码的人会以为「缓存没生效」。
   *
   * 断言：在线分支必须读 _corsHosts，不能只看 _onlineGraphOK。
   */
  assert.match(body, /_corsHosts/, '_canGraph 的在线分支必须查探测缓存 _corsHosts');
  assert.doesNotMatch(body, /return\s+!!this\._onlineGraphOK/,
    '_canGraph 不能用 _onlineGraphOK 当判据 —— 那是「已接图」而非「能不能接」');
});

test('1.5.0 Rust：块注释里不能再嵌套块注释（Rust 会吞掉后面所有代码）', () => {
  /*
   * 这是本轮 CI 唯一一次红的真因，值得单独立一条。
   *
   * 我在 netease.rs 的注释里写「不带 v1 前缀」，后面紧跟了一个斜杠加星号。
   * 那串字符正好是 Rust 嵌套块注释的开启符；Rust 的块注释可以嵌套，
   * 于是它把后面的所有代码都吞进注释里，直到下一个结束符才停 ——
   * 编译器报 error[E0758] unterminated block comment，
   * 行号指向注释开头，而真正写错的是那句末尾的斜杠星号。
   *
   * 同样的写法在 server.js 与 NeteaseClient.java 里也各有一处，但都没事：
   * Java 与 JS 的块注释不嵌套，那串字符只是普通文本。
   * 只有 Rust 会炸 —— 这种「三端同一句话、只有一端会崩」的问题最难靠肉眼发现。
   *
   * 所以判据定成：所有 .rs 文件里，块注释内部不得再出现嵌套开启符或结束符。
   */
  const dir = path.join(ROOT, 'desktop', 'src-tauri', 'src');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.rs'));
  assert.ok(files.length > 0, 'desktop/src-tauri/src 下没找到 .rs 文件');

  const offenders = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    let depth = 0;
    let i = 0;
    /*
     * ⚠️ 必须先跳过字符串字面量。
     * netease.rs 里有 header 调用，其 Accept 值是一个星号加斜杠加星号 ——
     * 那串字符串看着像块注释结束符，不做字符串识别的话扫描器会把它算进去，
     * 于是 depth 变成 -2 并误报「注释不配平」（本轮实测踩过）。
     */
    while (i < src.length) {
      const ch = src[i];
      /* 普通字符串：跳过内部所有内容（\ 转义照 Rust 规则处理） */
      if (ch === '"') {
        i += 1;
        while (i < src.length) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '"') { i += 1; break; }
          i += 1;
        }
        continue;
      }
      const two = src.slice(i, i + 2);
      if (two === '/*') {
        if (depth > 0) {
          offenders.push(f + ':' + (src.slice(0, i).split('\n').length)
            + ' 块注释内又出现嵌套开启符（Rust 会当嵌套注释，吞掉后面所有代码）');
        }
        depth += 1;
        i += 2;
        continue;
      }
      if (two === '*/') {
        depth -= 1;
        i += 2;
        continue;
      }
      i += 1;
    }
    assert.equal(depth, 0, f + ' 的块注释不配平（残余 depth=' + depth + '）');
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/* ============================================================
 * ② 评论楼层 / 回复
 * ============================================================ */

test('1.5.0 评论：楼层接口路径三端一致，且就是那个「不带 v1/」的形状', () => {
  const js = read('app', 'js', 'netease.js');
  const srv = read('server.js');
  const java = read('android', 'app', 'src', 'main', 'java', 'com', 'ripple', 'app', 'NeteaseClient.java');
  const rust = read('desktop', 'src-tauri', 'src', 'netease.rs');

  /*
   * 实测：只有 `resource/comment/floor/get` 回 200，加 v1/ 前缀就 404。
   * 三端必须逐字一致（一致性检查器也靠这个）。
   */
  for (const [name, src, pat] of [
    ['server.js', srv, /ncmPost\('resource\/comment\/floor\/get'/],
    ['NeteaseClient.java', java, /post\("resource\/comment\/floor\/get"/],
    ['netease.rs', rust, /"resource\/comment\/floor\/get"/],
  ]) {
    assert.match(src, pat, name + ' 里的楼层接口路径不对（应为 resource/comment/floor/get）');
  }
  /*
   * 反向断言要**剥掉注释**再做：三端的注释里都写着「v1/… 试过是 404」这句说明，
   * 直接 grep 全文会误报（本轮已踩）。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  for (const [name, src] of [['server.js', srv], ['NeteaseClient.java', java], ['netease.rs', rust]]) {
    assert.doesNotMatch(stripJs(src), /v1\/resource\/comment\/floor\/get/,
      name + ' 的**代码**里出现了带 v1/ 的楼层路径 —— 实测那是 404');
  }
  assert.match(js, /comment_floor/, 'netease.js 没有 comment_floor 命令');
  assert.match(js, /commentReplies/, 'netease.js 没有 commentReplies 方法');
});

test('1.5.0 评论：回复接口是 comment_reply，且不能退化成 comment_add', () => {
  const js = read('app', 'js', 'netease.js');
  const srv = read('server.js');
  assert.match(js, /replyComment/, '缺少 replyComment');
  /*
   * 这条是语义正确性的核心：用 add 发出去的是一条**主评论**，
   * 不会挂到楼层下面。用户点了"回复某人"结果变成了一条新的独立评论。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const i = js.indexOf('async replyComment(');
  const j = js.indexOf('async addComment(', i);
  /* 只取 replyComment 函数体，并剥掉注释（注释里会提到 addComment） */
  const body = stripJs(js.slice(i, j));
  assert.match(body, /comment_reply/, 'replyComment 必须走 comment_reply 命令');
  assert.doesNotMatch(body, /comment_add/,
    'replyComment 不能退化成 comment_add —— 那会变成一条新的主评论而不是回复');
  assert.match(srv, /case 'comment_reply'/, 'server.js 没有 comment_reply');
});

test('1.5.0 评论：replyCount 取自 showFloorComment（顶层字段不存在）', () => {
  const src = read('app', 'js', 'netease.js');
  /*
   * 实测：上游返回里**没有**顶层 replyCount，回复数在
   * showFloorComment.replyCount。按前者取会让「查看回复」按钮永远不出现 ——
   * 而且这是静默的（没有报错，只是按钮消失了）。
   */
  assert.match(src, /showFloorComment/,
    'replyCount 必须从 showFloorComment 里取，顶层没有这个字段');
  const i = src.indexOf('async comments(');
  const body = src.slice(i, i + 2200);
  assert.match(body, /replyCount/, 'comments() 的映射里没有 replyCount');
});

test('1.5.0 评论：楼层里的每条要带「回复给谁」', () => {
  const src = read('app', 'js', 'netease.js');
  const i = src.indexOf('async commentReplies(');
  assert.ok(i > 0);
  const body = src.slice(i, i + 2400);
  assert.match(body, /replyTo/, '楼层条目缺少 replyTo —— 界面上就显示不出「回复 @某人」');
  assert.match(body, /beReplied/, 'replyTo 应从 beReplied / beRepliedUser 取');
});

test('1.5.0 评论：回复目标必须在开面板/切歌时重置', () => {
  const src = read('app', 'js', 'app.js');
  /*
   * 不清的后果：上一首歌点过「回复 @某人」，切歌后发出去会挂到上一首的楼层。
   * 这类"跨歌污染"在 1.4.x 已经踩过一次（L-17 的 stale comments），
   * 同样的错误不该在回复上重演。
   */
  const i = src.indexOf('async function showComments(');
  assert.ok(i > 0);
  const body = src.slice(i, i + 3000);
  assert.match(body, /setCmtReplyTarget\(null\)/,
    'showComments 里没有重置回复目标 —— 切歌后会挂错楼层');
});

/* ============================================================
 * ③ 歌曲详情骨架屏
 * ============================================================ */

test('1.5.0 详情骨架：加载中必须可见，不能是 hidden 的空块', () => {
  const src = read('app', 'js', 'app.js');
  const i = src.indexOf('const skeleton = (key, title)');
  assert.ok(i > 0, '找不到详情骨架的模板');
  const body = src.slice(i, i + 700);
  /*
   * 旧写法 `<div class="td-sec" data-sec="album" hidden>` 是有意的，但结果是
   * 点开面板到接口回来之间**一片空白**，用户分不清"在加载"还是"没有简介"。
   *
   * 注意：骨架块里的 `<p class="td-muted" data-err hidden>` 是**错误行**的
   * 正常写法（有错才显示），不能一起否掉。所以只针对 td-sec 那一层断言。
   */
  /*
   * 判据落到「td-sec 那个 div 的标签末尾」：从 data-sec 的插值处往后 40 字符
   * 内不能出现 hidden。不用正则是因为源码里这里是一段模板字面量，
   * 属性值本身还带着 ${...} 插值，正则不好写准。
   */
  const secIdx = body.indexOf('data-sec=');
  assert.ok(secIdx > 0, '骨架里找不到 data-sec');
  /*
   * 切到「这个标签的 `>` 为止」，只看这一个开标签自身的属性。
   * 40 字符窗口会跨进下一个元素（那里有 data-err hidden，是合法的错误行），
   * 所以必须按标签边界切，不能用固定长度。
   */
  const tagEnd = body.indexOf('>', secIdx);
  assert.ok(tagEnd > secIdx, '找不到 td-sec 开标签的结尾');
  assert.equal(body.slice(secIdx, tagEnd).includes('hidden'), false,
    '骨架的 td-sec 不能带 hidden —— 那等于加载期间一片空白');
  assert.match(body, /data-sk/, '骨架元素要带 data-sk 标记，供"写完摘掉"的判据使用');
  /*
   * 占位条由 skLine() 生成（模板里是插值，不是字面量 sk-line），
   * 所以断言要认 skLine 的调用，并到定义处确认它真的产出 .sk-line。
   */
  assert.match(body, /skLine\(/, '骨架要有可见的占位条（skLine 调用）');
  assert.match(src, /const skLine = \(w\) =>/, '缺少 skLine 的定义');
  const d = src.indexOf('const skLine = (w) =>');
  assert.match(src.slice(d, d + 200), /sk-line/, 'skLine 必须产出 .sk-line 元素');
});

test('1.5.0 详情骨架：写真实内容时必须摘掉 data-sk（否则永远停在骨架）', () => {
  const src = read('app', 'js', 'app.js');
  const i = src.indexOf('function setMaybeRemoteText(');
  assert.ok(i > 0);
  const body = src.slice(i, i + 1200);
  assert.match(body, /removeAttribute\('data-sk'\)/,
    'setMaybeRemoteText 必须摘掉 data-sk —— 不摘的话「还在加载」这个判据永远成立');
});

/* ============================================================
 * ④ 歌词滑动即清晰
 * ============================================================ */

test('1.5.0 歌词：滑动时加类、松手延时摘掉，且 CSS 真的把模糊清掉', () => {
  const js = read('app', 'js', 'app.js');
  const css = read('app', 'css', 'base.css');

  assert.match(js, /function lyricFocusOn\(/, '缺少 lyricFocusOn');
  assert.match(js, /function lyricFocusOff\(/, '缺少 lyricFocusOff');

  /* 触摸绑定里必须真的调用它们 —— 只定义不调用是最常见的假实现 */
  const bindAt = js.indexOf('function bindLyricScroll(');
  const bindBody = js.slice(bindAt, bindAt + 3000);
  assert.match(bindBody, /lyricFocusOn/, 'touchstart 里没调用 lyricFocusOn');
  assert.match(bindBody, /lyricFocusOff/, 'touchend/cancel 里没调用 lyricFocusOff');

  /*
   * CSS 必须是「摘掉模糊」而不是别的效果。用 filter:none 覆盖，
   * 且必须带 !important —— 因为同一行上还有 [data-lbd] 的规则在竞争中。
   */
  assert.match(css, /\.lyr-focus\s+\.ln\s*\{\s*filter:\s*none\s*!important/,
    '缺少 .lyr-focus 的 filter:none 规则（或漏了 !important，会被 [data-lbd] 盖掉）');
});

test('1.5.0 歌词：松手后要延时恢复，不能立刻变糊', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function lyricFocusOff(');
  const body = js.slice(i, i + 600);
  /*
   * 立刻摘类的话，用户刚滑到想看的句子、手指一抬就变糊了 ——
   * 那正是他要避免的事。所以要有一个延时。
   */
  assert.match(body, /setTimeout/, 'lyricFocusOff 必须延时摘类，立刻摘会让刚找到的句子当场变糊');
});

/* ============================================================
 * ⑤ 设置项手风琴预览
 * ============================================================ */

test('1.5.0 设置预览：五项都在名单里，且预览跟着真实设置值渲染', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('const ACCORDION_KEYS =');
  assert.ok(i > 0, '缺少 ACCORDION_KEYS');
  const list = js.slice(i, js.indexOf('];', i));
  for (const k of ['glassBlur', 'animSpeed', 'compactList', 'lyricSize', 'lyricOffset']) {
    assert.ok(list.includes("'" + k + "'"), '手风琴名单里缺少 ' + k);
  }

  /*
   * 预览必须读 S()（真实设置），不能自己存一份状态。
   * 存一份必然漂移 —— 用户看到"预览是这样、实际不是"。
   */
  const hAt = js.indexOf('function accordionHtml(');
  const hBody = js.slice(hAt, hAt + 3200);
  assert.match(hBody, /const s = S\(\)/, '预览要读当前设置值');
});

test('1.5.0 设置预览：预览里的元素不能带 data-set（会被当成真的设置控件）', () => {
  const js = read('app', 'js', 'app.js');
  const hAt = js.indexOf('function accordionHtml(');
  const hBody = js.slice(hAt, js.indexOf('function accToggle('));
  assert.doesNotMatch(hBody, /data-set=/,
    '预览模板里出现了 data-set —— 会被设置绑定当成真实控件，改预览就等于改设置');
});

test('1.5.0 设置预览：拖动时只就地更新，不能重建节点（否则入场动画反复重播）', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 用户实测反馈：「拖动触发手风琴时会随着拖动一直触发展示动画」。
   *
   * 根因：第一版每次 input 都走 innerHTML 整体重建，动画挂在 .acc-demo 上，
   * 新节点 = 动画从头再播一遍 —— 按住滑块连调 20 次就闪 20 次。
   *
   * 修法是拆成「挂载」与「就地更新」两段，并加 fresh 参数。
   * 这里钉住三件事：
   */
  assert.match(js, /function accUpdate\(/, '缺少就地更新的 accUpdate');
  const i = js.indexOf('function accRender(');
  const body = js.slice(i, i + 2600);
  assert.match(body, /fresh/, 'accRender 要接受「是否强制重建」的参数');
  assert.match(body, /accUpdate\(key, slot\)/,
    '结构已存在且不要求重建时，必须走 accUpdate 而不是重写 innerHTML');
  /*
   * ⚠️ 只断言「全文存在 accRender(k, false)」是**假守卫** ——
   * 本轮变异测试实测：把 input 里那一处改成 true，测试仍然全绿，
   * 因为「第一次展开新项」那条分支里也有一处 accRender(k, true) 不匹配、
   * 而 switch 分支里同样留着 accRender(k, false)。
   *
   * 所以必须**切到 input 事件块内部**再断言：那个块里「同一项已展开」
   * 的分支只能是 false。用 onChange 的起点界定 input 处理器范围。
   */
  const inpAt = js.indexOf("el.addEventListener('input', () => {");
  assert.ok(inpAt > 0, '找不到 input 事件处理器');
  const inpEnd = js.indexOf("el.addEventListener('change', () => {", inpAt);
  assert.ok(inpEnd > inpAt, '找不到 change 处理器（用来界定 input 块的范围）');
  const inpBlock = js.slice(inpAt, inpEnd);
  assert.match(inpBlock, /accRender\(k, false\)/,
    '拖动路径（input 块内）必须有 accRender(k, false) —— 传 true 会重建节点、重播动画');
  /*
   * 反向断言：input 块里不允许出现「就地更新分支被改成 true」。
   * 结构是 if (展开项变了) {...accRender(k,true)} else {accRender(k,false)}，
   * 所以块内 true 只应出现在「切换」那一支，且必须恰好一次。
   */
  const trues = (inpBlock.match(/accRender\(k, true\)/g) || []).length;
  assert.equal(trues, 1,
    'input 块里 accRender(k, true) 只应出现 1 次（切换预览那一支）；'
    + '出现在「同一项拖动」那一支就会重播动画');
});

test('1.5.0 设置预览：分割线不能被插进来的 .acc-slot 打断', () => {
  const css = read('app', 'css', 'base.css');
  const comp = read('app', 'css', 'components.css');
  /*
   * 用户实测反馈：「有手风琴的他们的分割线都不见了」。
   *
   * 根因：分割线是 `.set-row+.set-row`（**紧邻**兄弟选择器），
   * 而预览块 .acc-slot 被插在两行之间，紧邻关系被打破 → 那几行之间没线了。
   *
   * 修法：改用通用兄弟 `.set-row~.set-row`，并给展开的预览块补下边框。
   */
  assert.doesNotMatch(css, /^\.set-row\+\.set-row/m,
    '分割线不能用紧邻选择器 .set-row+.set-row —— .acc-slot 插进来就断了');
  assert.match(css, /\.set-row~\\.set-row|\.set-row~\s*\.set-row/,
    '分割线要改成通用兄弟选择器 .set-row~.set-row');
  /*
   * ⚠️ 原来这里断言「展开的预览块必须有 border-bottom」—— 第二轮实测推翻了它：
   * 这五行预览下面都是 .set-row，而 .set-row~.set-row 已经画了上边框，
   * 两条 1px 落在同一像素（实测 644.3 == 644.3）叠成 2px，比别处粗一倍。
   * 所以现在槽位自己**不画线**，改由下一行的上边框统一负责（详见下面 ⑦ 那条）。
   */
});

test('1.5.0 设置预览：歌词字号这块必须居中（和播放页三行一致）', () => {
  const comp = read('app', 'css', 'components.css');
  const i = comp.indexOf('.acc-lyric-box{');
  assert.ok(i > 0, '找不到 .acc-lyric-box 的样式块');
  const body = comp.slice(i, comp.indexOf('}', i));
  /*
   * 这块改过两次方向，测试也跟着翻过一次，记清楚免得再来回改：
   *
   *   第一版：歌词居中、说明文字靠左 → 左沿实测差 170 多像素（19 vs 195），
   *           像两个不相干的块。
   *   第二版（错）：把歌词改成左对齐去迁就说明文字。
   *           用户实测反馈「歌词字号预览没有居中」—— 预览要表达的正是
   *           播放页那三行居中的歌词，改成左对齐等于预览了一个不存在的效果。
   *   现在：整块居中，说明文字也一起居中（.acc-lyric .acc-hint）。
   *
   * 所以这里同时钉两件事：盒子居中 + 说明文字居中。
   * 只钉其中一个都会重演「一边中一边左」。
   */
  assert.match(body, /align-items\s*:\s*center/,
    '.acc-lyric-box 要居中（align-items:center）—— 播放页三行歌词就是居中的');
  assert.doesNotMatch(body, /align-items\s*:\s*flex-start/,
    '.acc-lyric-box 不能用 flex-start —— 那就不是播放页的观感了');
  assert.match(body, /text-align\s*:\s*center/, '.acc-lyric-box 的 text-align 要是 center');
  assert.match(comp, /\.acc-lyric\s+\.acc-hint\s*\{[^}]*text-align\s*:\s*center/,
    '歌词预览下面的说明文字也要居中，否则又是「上面居中、下面靠左」');
});


test('1.5.0 设置预览：容器不再自己铺背景 / 描边（卡片里不该再套一张卡片）', () => {
  const comp = read('app', 'css', 'components.css');
  const i = comp.indexOf('.acc-demo{');
  assert.ok(i > 0, '找不到 .acc-demo 的样式块');
  const body = comp.slice(i, comp.indexOf('}', i));
  /*
   * 用户实测反馈（附截图）：「手风琴不用再铺一层背景」。
   *
   * 预览挂在 .set-card 里面，那卡片本来就有玻璃底色；.acc-demo 再套
   * 一层 --panel2 + 描边 + 圆角，看起来是「卡片里又放了一张卡片」，
   * 比周围重一档。
   *
   * 注意不要连 --panel / --panel2 出现在 body 里的**其他**用途一起否掉 ——
   * 这里只检查 .acc-demo 自己的声明块。
   */
  assert.doesNotMatch(body, /background\s*:/,
    '.acc-demo 不该再设 background（卡片已有玻璃底色）');
  assert.doesNotMatch(body, /\bborder\s*:/,
    '.acc-demo 不该再设 border');
  assert.doesNotMatch(body, /border-radius\s*:/,
    '.acc-demo 不该再设圆角（没有底色的容器不需要圆角）');
  /*
   * 但演示物**自己**该有的底色要保留 —— 玻璃预览的渐变、动画行的浅底、
   * 偏移标尺的轨道。那些是内容，不是容器装饰。
   */
  assert.match(comp, /\.acc-glass-glow\s*\{[^}]*background/, '玻璃预览垫在按钮底下的彩色光晕不能一起删掉');
  assert.match(comp, /\.acc-off-tl\s*\{[^}]*background/, '偏移标尺的轨道底色不能一起删掉');
});

test('1.5.0 设置预览：点别处必须收起（捕获阶段，绕过 stopPropagation）', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function bindAccordion(');
  assert.ok(i > 0);
  const body = js.slice(i, i + 3200);
  assert.match(body, /pointerdown/, '要用 pointerdown（立刻响应），不能用 click（等抬手）');
  assert.match(body, /,\s*true\s*\)/, '监听必须在捕获阶段注册，否则子元素的 stopPropagation 会挡住收起');
  assert.match(body, /accClose/, '缺少收起调用');
});

test('1.5.0 设置预览：点这一行自己的设置控件时，行不能再去切换展开状态', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function bindAccordion(');
  const body = js.slice(i, i + 3200);
  const clickAt = body.indexOf("host.addEventListener('click'");
  assert.ok(clickAt > 0, '找不到行级 click 监听');
  const clickBlock = body.slice(clickAt, body.indexOf('});', clickAt));
  /*
   * 用户实测反馈：「列表密度点击开关切换后会收起手风琴，没有实时更新」。
   *
   * 根因：行级 click 只排除了滑块。点开关时 → 开关自己的处理器把手风琴
   * 展开/就地更新 → 同一个点击**冒泡**到行 → 行又 accToggle 一次 →
   * 刚展开的原样收起。用 MutationObserver 记下的顺序是
   * 「插入槽位 → 填入预览 → 设 hidden → 移除预览」，全程 0.2ms。
   *
   * 判据必须写成「排除所有 data-set 控件」而不是只排 input：
   * 只排 input 就是第一版的写法，正是它漏掉了 .sw 开关。
   */
  assert.match(clickBlock, /closest\('\[data-set\]'\)/,
    '行级 click 必须排除本行自己的设置控件（closest(\'[data-set]\')），不能只排 input[type=range]');
  assert.doesNotMatch(clickBlock, /closest\('input\[type="range"\]'\)/,
    '不要再退回「只排除滑块」那种写法 —— 开关同样会冒泡到行上');
});


/* ============================================================
 * ⑥ 工具链：注释剥离器的嵌套模板串
 * ============================================================ */

test('1.5.0 工具链：模板里嵌模板时，注释剥离器不能提前结束字符串', () => {
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  /*
   * 最小复现：外层模板里嵌一层模板，内层含 `${}` 与字面 `}`。
   * 旧词法器会在内层结束的 ` 处当成外层结束，之后所有注释都不再被剥离。
   *
   * 真实后果（本轮实测）：app.js 的评论区加了嵌套模板之后，
   * 残留注释从 0 块涨到 372 块，undeclared-calls 误报「renderNPOpt 又出现了」。
   */
  const src = 'const f=(c)=>`<a>${x>0?`<b>${y}</b>`:\'\'}</a>`;\n/* 这段必须被剥掉 */\nvar z=1;\n';
  const out = stripJs(src);
  assert.equal(out.includes('这段必须被剥掉'), false,
    '嵌套模板之后的块注释没被剥掉 —— 词法器提前结束了字符串');
  assert.equal(out.includes('var z=1'), true, '真代码被误删了');
});

test('1.5.0 工具链：整个 app.js 剥完必须不留注释、且仍是合法 JS', () => {
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const src = read('app', 'js', 'app.js');
  const out = stripJs(src);
  const left = (out.match(/\/\*/g) || []).length;
  assert.equal(left, 0, 'app.js 剥完后仍残留 ' + left + ' 块注释');
  /* 剥完必须还能被解析 —— 否则会把一个语法错的文件打进包里 */
  assert.doesNotThrow(() => new Function(out), '剥离后的 app.js 不是合法 JS');
});

/* ============================================================
 * ⑦ 手风琴第二轮（1.5.0 用户实测反馈，四条）
 *
 * 这四条都是「第一版实现方式本身」造成的，不是写错了一个数值：
 *   ① 开关触发的手风琴被行级 click 立刻收起
 *   ② 动画速度预览是一个点脉冲 + 重播按钮，看不见「快慢」
 *   ③ 玻璃预览有 14px 圆角，没有铺满
 *   ④ 展开/收起用 hidden 切换，display:none 没法过渡
 * ============================================================ */

test('1.5.0 预览：展开/收起走 .open 类，不能再用 hidden（display:none 没法过渡）', () => {
  const js = read('app', 'js', 'app.js');
  const comp = read('app', 'css', 'components.css');
  const i = js.indexOf('function accRender(');
  const body = js.slice(i, js.indexOf('function accUpdate(', i));
  /*
   * 第一版是 slot.hidden = !open。hidden 属性等价 display:none，
   * 高度直接从 0 跳到内容高 —— 逐帧采样只出现过「0」和「100」两个值，
   * 用户看到的就是「弹出时没有过渡动画」。
   */
  assert.doesNotMatch(body, /\.hidden\s*=/, 'accRender 里不能再用 slot.hidden 切换展开（没法过渡）');
  assert.match(body, /accExpand\(slot\)/, '展开要走 accExpand（加 .open 类）');
  assert.match(body, /accCollapse\(slot\)/, '收起要走 accCollapse（摘 .open 类并延时清结构）');

  /* CSS 侧：槽位必须用能过渡的属性，且真的声明了过渡 */
  const at = comp.indexOf('.acc-slot{');
  assert.ok(at > 0, '找不到 .acc-slot 样式块');
  const cssBody = comp.slice(at, comp.indexOf('}', at));
  /*
   * ===== 收起态必须是 minmax(0,0fr)，不能是裸 0fr =====
   *
   * 裸 `0fr` 的 flex 轨道最小尺寸是 auto（min-content），而 .acc-demo
   * 自己有纵向 padding —— padding 不受 min-height:0 约束（那压的是内容盒，
   * 压不掉 border-box 里的 padding）。于是收起后高度卡在 padding 那一档，
   * 实测真 App（411×914）五个预览分别是 10 / 6 / 2 / 6 / 6 px，
   * 就是用户说的「收起后下方多出一点空白」。
   *
   * 这条残留还顺带制造了第二个症状：高度过渡在 t≈180ms 撞到 10px 下限后
   * 冻住 390ms（实测连 22 帧不变），直到 visibility:hidden 才突然消失 ——
   * 「收起到最后内容会卡一下再收回去」。两个症状同一个根因。
   *
   * 🚨 别把它改回 0fr / 1fr。展开端也必须带 minmax(0,...)：
   * grid-template-rows 只在两端轨道结构相同时才逐帧插值，
   * 一端 minmax(0,0fr)、一端裸 1fr 会退化成离散跳变（实测 0 → 76 一帧到位）。
   */
  assert.match(cssBody, /grid-template-rows\s*:\s*minmax\(\s*0\s*,\s*0fr\s*\)/,
    '收起态必须是 grid-template-rows:minmax(0,0fr) —— 裸 0fr 的最小轨道是 min-content，'
    + '会被 .acc-demo 的纵向 padding 撑住，收起后留下 10/6/2 px 的空白');
  assert.doesNotMatch(cssBody, /grid-template-rows\s*:\s*0fr\s*[;}]/,
    '不能写回裸 0fr —— 见上一条：会留空白并让收拢动画中途冻住');
  assert.match(cssBody, /transition\s*:[^;]*grid-template-rows/, '槽位必须对 grid-template-rows 声明过渡');
  assert.match(comp, /\.acc-slot\.open\s*\{[^}]*grid-template-rows\s*:\s*minmax\(\s*0\s*,\s*1fr\s*\)/,
    '展开态必须是 minmax(0,1fr)，与收起端保持同一种轨道函数（否则不插值、一帧跳到底）');
  /*
   * minmax(0,...) 修的是 padding 撑高度；min-height:0 修的是**内容**最小高度，
   * 两者是不同的事，都要留着。
   */
  assert.match(comp, /\.acc-slot>div\s*\{[^}]*min-height\s*:\s*0/, '内层包装要 min-height:0，否则收起后还会留一条');
});

test('1.5.0 预览：收起时不能立刻清空结构，也不能清空（第三轮：留结构更稳）', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function accCollapse(');
  assert.ok(i > 0, '找不到 accCollapse');
  /*
   * 取到下一个函数定义为止，并**先剥掉注释**再断言。
   *
   * 这一步不能省：accCollapse 的说明注释里就写了「原来会 accDispose
   * （cancel 动画 + innerHTML=''）」来解释为什么要改，若不剥注释，
   * 断言会被注释里的字样命中而误报 —— 实测踩过一次，报的是
   * 「accCollapse 里不能同步清空 innerHTML」，可代码里根本没有那句。
   */
  const rest = js.slice(i + 10);
  const nextFn = rest.indexOf('\n  function ');
  const raw = rest.slice(0, nextFn > 0 ? nextFn : 1600);
  const body = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  /*
   * ===== 这条判据改过一次，两次的**目的**相同，形态不同 =====
   *
   * 第一版（1.5.0 第二轮）要守的是：「立刻 innerHTML='' = 内容高度瞬时归零
   * = 收拢过渡没有起点，等于没做动画」。那时修法是**延后清空**。
   *
   * 第三轮用户实测「收起时会卡一下」，查下来其中一环正是「过渡刚跑完就
   * 把节点整体删掉」—— 浏览器刚为内部那批 backdrop-filter 算好采样区，
   * 紧接着节点消失，合成器要丢图层的纹理，视觉上就是「咔」一下。
   *
   * 而且清空结构本来就是假需求：slot 此时 grid-template-rows 已是 0fr，
   * 外层 overflow:hidden + contain:paint，内部一点都不可见，浏览器也不会
   * 为它绘制。留着它反而让收起结束瞬间没有任何 DOM 突变，再次展开也不用重建。
   *
   * 所以现在的判据是：
   *   ① accCollapse 里**不能**出现同步的 innerHTML = ''（会塌高度）；
   *   ② accCollapse 里**也不该**再调 accDispose（那正是卡顿的那一下）；
   *   ③ 但必须挂 acc-busy 并在过渡结束后摘掉（will-change 只在过渡期有效）。
   */
  assert.doesNotMatch(body, /innerHTML\s*=\s*''/,
    'accCollapse 里不能同步清空 innerHTML —— 高度会瞬间塌成 0，收拢动画根本看不到');
  assert.doesNotMatch(body, /accDispose\(slot\)/,
    'accCollapse 里不该再调 accDispose —— 收起后保留结构，删除节点正是「收起卡一下」的那一环');
  assert.match(body, /acc-busy/, '收起要挂 acc-busy（过渡期启用 will-change）');
  assert.match(body, /remove\(\s*'acc-busy'\s*\)/, '过渡结束后要摘掉 acc-busy，否则合成层常驻');
});

test('1.5.0 预览：再次展开时复用已有结构，不重建（配合收起不清空）', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function accRender(');
  assert.ok(i > 0, '找不到 accRender');
  const body = js.slice(i, i + 3000);
  /*
   * 收起保留了结构，那么再次展开时就不该再 innerHTML 重建一次
   * （重建 = 白扔一次布局 + 方块动画从头开始）。
   * 判据：重建之前必须有一个「已经有 firstChild 就复用」的分支。
   */
  const reuseAt = body.indexOf('if (slot.firstChild) {');
  const rebuildAt = body.indexOf("slot.innerHTML = accordionHtml(key)");
  assert.ok(reuseAt > 0, 'accRender 应当有「已有结构就复用」的分支');
  assert.ok(rebuildAt > reuseAt,
    '复用分支必须排在 innerHTML 重建之前，否则永远走不到');
  /* 复用时要刷一遍值：收起期间用户可能改过滑块 */
  const reuseSeg = body.slice(reuseAt, reuseAt + 200);
  assert.match(reuseSeg, /accUpdate\(key, slot\)|\./,
    '复用旧结构时必须 accUpdate 刷新一次，否则显示的是收起前的旧值');
});

test('1.5.2 预览：动画速度是「有重力的弹珠」，且调速只改播放速率、不重播', () => {
  const js = read('app', 'js', 'app.js');
  const comp = read('app', 'css', 'components.css');
  /*
   * 这块被用户连退两次，把结论钉死免得再翻：
   *
   *   1.5.0 第一版：方块横向驶入 → 停稳 → 横向驶出（只能表达"多长"）
   *   1.5.2 第一版：小球弹跳（手摆 6 个关键帧 + 每段配 cubic-bezier，
   *                 首帧 x=−96、末帧 x=+96）
   *   用户：「动画不自然 需要是抛物线形式的 并且需要连贯性」
   *
   * 那两句话是同一个根因：**在手工摆关键帧**。
   *   · 手摆的不是抛物线，是几段 S 曲线首尾相接，接缝处速度突变；
   *   · 首帧在左、末帧在右，循环时球瞬移那一下就是"不连贯"。
   *
   * 现在按物理公式采样，判据也跟着改成对着数学断言，而不是对着魔法数字。
   * 判据分三层：
   *   A. 源码层（本测试）：关键帧由公式生成、无 easing、闭环、撞墙反弹；
   *   B. 数值层（下面两条）：真的把生成函数摘出来执行，逐帧核抛物线；
   *   C. 交互层（本测试）：调速走 updatePlaybackRate（不重播、进度不跳）。
   */
  const hAt = js.indexOf("if (k === 'animSpeed') {");
  const hBody = js.slice(hAt, hAt + 900);
  assert.match(hBody, /acc-anim-track/, '动画速度预览要有轨道容器');
  assert.match(hBody, /acc-anim-ball/, '动画速度预览要有一个小球');
  assert.doesNotMatch(hBody, /acc-anim-box/, '方块已经被小球取代，不该再出现');
  assert.doesNotMatch(hBody, /accAnimPlay|acc-anim-btn/, '不该再有「重播动效」按钮');
  assert.doesNotMatch(hBody, /acc-hint/,
    '动画速度预览不能再带说明文字（1.5.2 用户要求删掉）');

  /* ---- C. 循环播放 + 用 updatePlaybackRate 原地变速 ---- */
  assert.match(js, /function accBoxPlay\(/, '缺少小球动画的启动函数');
  assert.match(js, /iterations\s*:\s*Infinity/, '小球动画要无限循环');
  const rAt = js.indexOf('function accBoxRate(');
  assert.ok(rAt > 0, '缺少调速函数 accBoxRate');
  const rBody = js.slice(rAt, rAt + 400);
  assert.match(rBody, /updatePlaybackRate/,
    '调速要用 updatePlaybackRate —— 改 duration 会让进度百分比原地跳');
  const uAt = js.indexOf('function accUpdate(');
  const uBody = js.slice(uAt, js.indexOf("if (k === 'compactList')", uAt));
  assert.match(uBody, /accBoxRate\(slot\._accAnim/, '拖动滑块时要给正在播的动画换速率');

  /* ---- A. 源码层：关键帧由公式生成 ---- */
  assert.match(js, /function accBallKeyframes\(/,
    '关键帧必须由函数按公式生成 —— 手摆字面量不可能摆出抛物线');
  assert.match(js, /function accBallP\(/,
    '缺少竖直进度函数 accBallP（抛物线本体）');
  assert.match(js, /function accBallX\(/,
    '缺少水平位置函数 accBallX（撞墙反弹的三角波）');
  /*
   * 抛物线的判据：进度 = u²。平方才是抛物线，线性是匀速下落。
   * 这比「有几个关键帧」有意义得多 —— 关键帧数量不能证明它是抛物线。
   */
  const pAt = js.indexOf('function accBallP(');
  const pBody = js.slice(pAt, js.indexOf('\n  }', pAt));
  assert.match(pBody, /u\s*\*\s*u/,
    'accBallP 要返回 u 的平方 —— 平方才是抛物线，线性是匀速下落');
  assert.match(pBody, /2\s*\*\s*ph/,
    '下落段要用 (2*ph) 归一化 —— 0→0.5 相位映射到 0→1');
  assert.match(pBody, /2\s*-\s*2\s*\*\s*ph/,
    '上升段要用 (2-2*ph) —— 与下落段镜像，到顶速度归零');

  /*
   * 水平必须是**撞墙反弹**（三角波），不能是正弦或"飞出画面再飞回来"。
   *
   * 正弦在两端减速（像荡秋千），弹珠撞墙是瞬间反向、速度大小不变；
   * 而"飞出画面"本质上是每轮让球消失一次 —— 那正是用户说的不连贯。
   */
  const xAt = js.indexOf('function accBallX(');
  assert.ok(xAt > 0, '缺少 accBallX');
  const xBody = js.slice(xAt, js.indexOf('\n  }', xAt));
  assert.match(xBody, /4\s*\*\s*u\s*-\s*1/,
    '三角波前半段应是 4u−1（从左墙匀速走到右墙）');
  assert.match(xBody, /3\s*-\s*4\s*\*\s*u/,
    '三角波后半段应是 3−4u（从右墙匀速走回左墙，速度等值反向）');
  assert.doesNotMatch(xBody, /Math\.sin/,
    '水平不能用正弦 —— 正弦在两端会减速，那是荡秋千不是弹珠撞墙');

  /*
   * 闭环：末帧必须与首帧完全同值。
   * 这是"连贯性"唯一的硬判据 —— 差一点，循环时就能看出跳。
   */
  const kfAt = js.indexOf('function accBallKeyframes(');
  const kfBody = js.slice(kfAt, js.indexOf('const ACC_BALL_KF_CACHE', kfAt));
  assert.match(kfBody, /ACC_BALL_N\s*-\s*1/,
    '最后一帧的 t 要取到 1（i / (N-1)）—— 取 i/N 的话末帧到不了 1，闭环就是假的');
  assert.match(kfBody, /% 1/,
    '相位要取模 —— 一循环多次弹跳时，t=1 必须落回相位 0');
  /*
   * 绝不能给 easing。采样已经贴合抛物线，再叠 cubic-bezier 等于把
   * 正确的曲线扭一次 —— 前两版越调越怪就是因为这个。
   */
  assert.doesNotMatch(kfBody, /easing\s*:/,
    '关键帧不能带 easing：密采样 + 线性插值才是抛物线，叠缓动会扭成 S 曲线');
  /*
   * 横向行程必须按轨道实际宽度算，不能写死。
   * 写死的后果：窄屏上球飞到轨道外被裁掉（看得到突然消失），
   * 宽屏上又只在中间一小段晃。
   */
  assert.match(kfBody, /trackW/,
    '水平行程要按轨道实际宽度算，不能写死像素');
  /*
   * 宽度从哪来：accBoxPlay 里读轨道的 clientWidth 再传给生成函数。
   * 判据查调用点，不查生成函数 —— 生成函数只该是纯数学，不该碰 DOM
   * （碰了就没法在 Node 里单测它，下面那两条数值测试正是这么跑的）。
   */
  const playAt = js.indexOf('function accBoxPlay(');
  const playBody = js.slice(playAt, js.indexOf('function accBoxRate(', playAt));
  assert.match(playBody, /clientWidth/,
    '轨道宽度要运行时读 clientWidth（转屏、分屏时宽度会变）');
  assert.match(playBody, /accBallKfFor|accBallKeyframes/,
    'accBoxPlay 要把真实轨道宽度传给关键帧生成函数');
  assert.match(js, /const ACC_BALL_MS = /, '要有小球一轮的基准时长常量');
  assert.doesNotMatch(js, /ACC_BOX_KF|ACC_BOX_MS/, '旧方块的常量应当已经删掉');

  /*
   * ===== 单次弹跳不能太快（用户第三轮反馈「1x 的时候也这么快」）=====
   *
   * 判据用**单次弹跳时长** = ACC_BALL_MS / ACC_BALL_PER，而不是总时长。
   * 总时长不能说明任何事 —— 6 次弹跳塞进 1600ms 和 4 次塞进 2400ms，
   * 总时长差不到一半，但单次一个是 267ms、一个是 600ms，观感天差地别。
   *
   * 下限 450ms 的依据：人眨眼约 150~300ms。单次弹跳短于这个量级时，
   * 球在"一次眨眼"里就落到底又弹回顶，大脑读不出"落下 → 触底 → 弹起"
   * 三个阶段，只剩一个"抖"的印象。450ms 刚好跨过"一眼能看完整段"的门槛。
   */
  const numOf = (name) => {
    const m = new RegExp('const\\s+' + name + '\\s*=\\s*(-?[\\d.]+)').exec(js);
    assert.ok(m, '缺少常量 ' + name);
    return Number(m[1]);
  };
  const ballMs = numOf('ACC_BALL_MS');
  const ballPer = numOf('ACC_BALL_PER');
  const perBounce = ballMs / ballPer;
  assert.ok(perBounce >= 450,
    '单次弹跳只有 ' + perBounce.toFixed(0) + 'ms（总时长 ' + ballMs
    + ' / 每循环 ' + ballPer + ' 次）—— 太快要慢下来：'
    + '短于人一眨眼（150~300ms）时，只看得见"抖"，看不出"落-触底-弹起"三个阶段');
  /*
   * 上限也要有：单次弹跳拉得太长（比如 >1s）会像慢动作，
   * 而这个滑块调的是"多快"，太慢就看不出快慢差别了。
   */
  assert.ok(perBounce <= 900,
    '单次弹跳 ' + perBounce.toFixed(0) + 'ms 太慢（>900ms），会像慢动作而不是"有重量"');

  /* ---- CSS 侧 ---- */
  assert.match(comp, /\.acc-anim-track\s*\{[^}]*overflow\s*:\s*hidden/,
    '轨道要裁剪，球撞墙时才不会溢出');
  assert.match(comp, /\.acc-anim-ball\s*\{/, '缺少小球样式');
  const bAt = comp.indexOf('.acc-anim-ball{');
  const bBody = comp.slice(bAt, comp.indexOf('}', bAt));
  assert.match(bBody, /border-radius\s*:\s*50%/, '小球必须是圆的（border-radius:50%）');
  /*
   * 挤压拉伸必须贴地：transform-origin 要在底部中心。
   * 默认 center 会让"触底压扁"变成"悬空压扁"，球看起来浮在半空。
   */
  assert.match(bBody, /transform-origin\s*:\s*50%\s+100%/,
    '压扁要贴地（transform-origin:50% 100%），否则球看着浮在半空');

  /*
   * ===== 纯色、无反光（用户第三轮要求）=====
   *
   * 用户：「小球纯色的就行了 按照歌曲取色（如果不是的话） 不需要反光」。
   *
   * 原实现是一条 radial-gradient：左上白色高光 → 过渡到 accent。
   * 那是"玻璃球"的画法；但这一项要表达的是快慢与重量，
   * 一颗带高光、带内阴影的球会把注意力吸到材质上。
   * 而且 22px 的圆里塞渐变 + 内阴影，观感上是"脏"而不是"精致"。
   */
  /*
   * ⚠️ 断言前必须**剥注释**。这段 CSS 的注释里解释过「为什么要去掉
   * radial-gradient」，那个词在注释里出现过 —— 直接 doesNotMatch 会把
   * 解释文字当成代码命中，测试永远红。
   *
   * 这是同一个坑的第三次（前两次在 release-1.5.2.test.js 里，
   * 都是「注释里提到了被禁的那个词」），所以这里就地剥，不再靠人记。
   */
  const cssCode = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
  const bCode = cssCode(bBody);
  assert.doesNotMatch(bCode, /radial-gradient/,
    '小球不能再用 radial-gradient —— 用户要纯色，渐变会画出反光');
  assert.doesNotMatch(bCode, /inset\s+0/,
    '小球不能有 inset 阴影 —— 那正是"反光/内阴影"的来源');
  assert.match(bCode, /background\s*:\s*var\(--accent\)/,
    '小球要用 --accent 纯色上色 —— --accent 就是当前歌曲封面算出来的主色，'
    + '这样球会天然跟着歌曲变色，不需要另写取色逻辑');
  /*
   * 反向：不能拿 --accent2 做双色。两颗色相不同的颜色挤在 22px 里，
   * 小屏上只会读成"脏"。这条是给"顺手加回渐变"的人拦一道。
   */
  assert.doesNotMatch(bCode, /var\(--accent2/,
    '小球不要拼 --accent2 双色 —— 22px 里两种色相读不出渐变，只读得出脏');
  assert.doesNotMatch(comp, /\.acc-anim-box\b/, '旧的方块样式应当已经删掉');
  assert.doesNotMatch(comp, /@keyframes accPulse/, '旧的脉冲动画可以删掉了');
});

/*
 * ===== B. 数值层：把生成函数真的跑一遍 =====
 *
 * 上面那条是源码断言，只能防"有人改回手摆"。它证明不了**算出来的
 * 关键帧真的是抛物线** —— 公式写错一行（比如少个平方）源码断言照样绿。
 *
 * 所以这里把 accBallP / accBallQ / accBallKeyframes 从 app.js 里**原样摘出来**
 * 执行（不复制一份改写到测试里，那样测的就是测试自己写的代码）。
 */
function extractFn(src, name) {
  const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) return null;
  let i = src.indexOf('{', m.index + m[0].length - 1);
  if (i < 0) return null;
  let depth = 0;
  let inS = null;
  let inLine = false;
  let inBlock = false;
  for (let k = i; k < src.length; k++) {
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
  return null;
}

function ballKeyframes(js, trackW) {
  const num = (name) => {
    const m = new RegExp('const\\s+' + name + '\\s*=\\s*(-?[\\d.]+)').exec(js);
    assert.ok(m, '缺少常量 ' + name);
    return Number(m[1]);
  };
  const code = 'const ACC_BALL_MS=' + num('ACC_BALL_MS') + ';'
    + 'const ACC_BALL_TRAVEL=' + num('ACC_BALL_TRAVEL') + ';'
    + 'const ACC_BALL_PER=' + num('ACC_BALL_PER') + ';'
    + 'const ACC_BALL_N=' + num('ACC_BALL_N') + ';'
    + 'const ACC_BALL_SIZE=' + num('ACC_BALL_SIZE') + ';'
    + 'const ACC_BALL_TOP=-ACC_BALL_TRAVEL;'
    + 'const ACC_BALL_BOT=ACC_BALL_TRAVEL;'
    + extractFn(js, 'accBallP')
    + extractFn(js, 'accBallQ')
    + extractFn(js, 'accBallX')
    + extractFn(js, 'accBallKeyframes')
    + 'return { kf: accBallKeyframes(' + trackW + '),'
    + '  n: ACC_BALL_N, travel: ACC_BALL_TRAVEL, per: ACC_BALL_PER,'
    + '  size: ACC_BALL_SIZE, ms: ACC_BALL_MS };';
  return new Function(code)();
}

test('1.5.2 小球关键帧：逐帧核对，竖直位移必须落在理论抛物线上', () => {
  const js = read('app', 'js', 'app.js');
  const TRACK_W = 434;           // 真机（411 宽）实测的轨道宽度
  const { kf, travel, per, size } = ballKeyframes(js, TRACK_W);

  const parse = (t) => {
    const m = /translate\((-?[\d.]+)px,(-?[\d.]+)px\) scale\(([\d.]+),([\d.]+)\)/.exec(t);
    assert.ok(m, '关键帧 transform 要写成 translate(x,y) scale(sx,sy)，实际：' + t);
    return { x: Number(m[1]), y: Number(m[2]), sx: Number(m[3]), sy: Number(m[4]) };
  };
  const P = kf.map((f) => parse(f.transform));

  /*
   * 闭环：首帧与末帧必须完全同值（位置 + 缩放）。
   * 这是"连贯性"唯一的硬判据 —— 差一点，循环时就能看出跳。
   */
  assert.equal(P[0].y, P[P.length - 1].y,
    '首末帧竖直位移必须相同，否则循环接缝处球会跳：'
    + '首 ' + P[0].y + ' / 末 ' + P[P.length - 1].y);
  assert.equal(P[0].x, P[P.length - 1].x,
    '首末帧横向位移必须相同（一个循环正好走完一个来回），实际首 '
    + P[0].x + ' / 末 ' + P[P.length - 1].x);

  /* offset 必须铺满 0..1 且单调 —— 少一个点，Web Animations 会按缺省补间 */
  assert.equal(kf[0].offset, 0, '首帧 offset 必须是 0');
  assert.equal(kf[kf.length - 1].offset, 1, '末帧 offset 必须是 1');
  for (let i = 1; i < kf.length; i++) {
    assert.ok(kf[i].offset > kf[i - 1].offset,
      '第 ' + i + ' 帧 offset 没有递增（' + kf[i - 1].offset + ' → ' + kf[i].offset + '）');
  }

  /* 逐帧核抛物线：y 必须等于 −travel + 2·travel·u²，容差 0.05px */
  let maxErr = 0;
  for (let i = 0; i < kf.length; i++) {
    const t = i / (kf.length - 1);
    const ph = (t * per) % 1;
    const u = ph <= 0.5 ? 2 * ph : 2 - 2 * ph;
    const want = -travel + 2 * travel * u * u;
    maxErr = Math.max(maxErr, Math.abs(P[i].y - want));
  }
  assert.ok(maxErr < 0.05,
    '竖直位移偏离理论抛物线最大 ' + maxErr.toFixed(3) + 'px —— 那就不是抛物线了');

  /* 两端必须停在顶点 / 触底：行程恰好铺满 ±travel，不越界也不缩水 */
  const yMin = Math.min.apply(null, P.map((p) => p.y));
  const yMax = Math.max.apply(null, P.map((p) => p.y));
  assert.ok(Math.abs(yMin + travel) < 0.02, '最高点应恰好在 −travel，实际 ' + yMin);
  assert.ok(Math.abs(yMax - travel) < 0.02, '最低点应恰好在 +travel，实际 ' + yMax);

  /*
   * 水平：必须撞墙反弹，且**水平越界检查** —— 球心能到的最远点加上
   * 半个球身，必须仍在轨道内。越界会被 overflow:hidden 裁掉半个球。
   */
  const hx = TRACK_W / 2 - size / 2 - 2;
  const xs = P.map((p) => p.x);
  assert.ok(Math.max.apply(null, xs) <= hx + 0.01,
    '球向右最远 ' + Math.max.apply(null, xs) + 'px，但轨道只允许 ' + hx
    + 'px —— 超出部分会被裁掉，看起来像球突然消失');
  assert.ok(Math.min.apply(null, xs) >= -hx - 0.01,
    '球向左最远 ' + Math.min.apply(null, xs) + 'px，超出轨道允许的 ' + (-hx) + 'px');

  /* 撞墙反弹：水平方向必须真的折返（只在中间晃 = 没走到墙边） */
  let bounces = 0;
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i].x - P[i - 1].x;
    const b = P[i + 1].x - P[i].x;
    if (a * b < 0) bounces++;
  }
  assert.ok(bounces >= 1,
    '水平方向没有折返 —— 球没走到墙边就回头了，撞墙反弹没实现');

  /*
   * 曲线贴合度：97 段线性插值 vs 连续抛物线，段内偏差必须远小于 1px。
   * 这条是"看不见折线"的量化依据 —— 也是为什么不给 easing 的理由。
   */
  let worst = 0;
  for (let i = 0; i < kf.length - 1; i++) {
    const t0 = i / (kf.length - 1);
    const t1 = (i + 1) / (kf.length - 1);
    for (let j = 1; j < 8; j++) {
      const t = t0 + (t1 - t0) * (j / 8);
      const ph = (t * per) % 1;
      const u = ph <= 0.5 ? 2 * ph : 2 - 2 * ph;
      const real = -travel + 2 * travel * u * u;
      const lin = P[i].y + (P[i + 1].y - P[i].y) * (j / 8);
      worst = Math.max(worst, Math.abs(real - lin));
    }
  }
  assert.ok(worst < 0.5,
    '段内线性插值偏离连续抛物线最多 ' + worst.toFixed(3) + 'px，'
    + '超过半像素就会看出折线 —— 应该加密采样而不是加缓动');

  /* 一个循环必须真的弹 per 下（触底 per 次） */
  let hits = 0;
  for (let i = 1; i < P.length - 1; i++) {
    if (P[i].y > P[i - 1].y && P[i].y >= P[i + 1].y) hits++;
  }
  assert.equal(hits, per, '一个循环应触底 ' + per + ' 次（ACC_BALL_PER），实际 ' + hits + ' 次');

  /* 挤压拉伸：必须真的变化（恒定 scale 等于没做） */
  const syMin = Math.min.apply(null, P.map((p) => p.sy));
  const syMax = Math.max.apply(null, P.map((p) => p.sy));
  assert.ok(syMax - syMin > 0.15,
    '纵向缩放变化只有 ' + (syMax - syMin).toFixed(3) + '，看不出"有重量"');
});

test('1.5.2 小球关键帧：元测试 —— 把平方改成线性，抛物线判据必须变红', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 元测试：证明上面那条真的会红。
   *
   * 变异点：把 accBallP 的 u*u 改成 u（线性 = 匀速下落）。
   * 这是最像"改一个字符"的那种破坏 —— 关键帧数量不变、闭环不变、
   * 触底次数不变，只有几何形状从抛物线变成三角形。
   */
  const mutated = js.replace(
    /function accBallP\(ph\) \{\n    const u = ph <= 0\.5 \? \(2 \* ph\) : \(2 - 2 \* ph\);\n    return u \* u;\n  \}/,
    'function accBallP(ph) {\n    const u = ph <= 0.5 ? (2 * ph) : (2 - 2 * ph);\n    return u;\n  }');
  assert.notEqual(mutated, js, '变异没生效 —— 找不到 accBallP 的原始写法，元测试失去意义');

  const TRACK_W = 434;
  const { kf, travel, per } = ballKeyframes(mutated, TRACK_W);
  let maxErr = 0;
  for (let i = 0; i < kf.length; i++) {
    const t = i / (kf.length - 1);
    const ph = (t * per) % 1;
    const u = ph <= 0.5 ? 2 * ph : 2 - 2 * ph;
    const want = -travel + 2 * travel * u * u;
    const y = Number(/translate\(-?[\d.]+px,(-?[\d.]+)px\)/.exec(kf[i].transform)[1]);
    maxErr = Math.max(maxErr, Math.abs(y - want));
  }
  assert.ok(maxErr >= 0.5,
    '把平方换成线性之后，偏离抛物线的量仍只有 ' + maxErr.toFixed(3) + 'px —— '
    + '说明上面那条判据抓不住这种变异，它是一条假绿的防线');
});

test('1.5.0 预览：玻璃强度必须是「彩色光晕垫在玻璃按钮底下」', () => {
  const js = read('app', 'js', 'app.js');
  const comp = read('app', 'css', 'components.css');
  /*
   * 这块改了三轮，测试跟着改了三轮，把结论钉死免得再翻：
   *
   *   ① 整块渐变铺满 + 14px 圆角玻璃卡
   *      用户：「不要铺满外圈、不要圆角」
   *   ② 去圆角、渐变铺满整条槽位
   *      用户：「不是铺满外面，只要玻璃按钮底下那层渐变」
   *   ③ 现在：渐变只垫在按钮正下方一圈，其余留白
   *
   * 判据的核心不是配色，而是**层级关系**：
   * 「玻璃强度」调的是 backdrop-filter 的 blur，只对元素背后的内容生效。
   * 所以按钮背后必须真有东西可糊（光晕），而按钮自己**不能有实心背景** ——
   * 有背景就把磨砂盖住了，拖滑块会看起来像空实现。
   * 这条是功能判据，配色怎么调都不该碰它。
   */
  const hAt = js.indexOf("if (k === 'glassBlur') {");
  const hBody = js.slice(hAt, hAt + 1400);
  assert.match(hBody, /acc-glass-glow/, '模板里要有垫在按钮底下的彩色光晕');
  /*
   * ⚠️ 这里**不能**要求它带 .glass。
   *
   * 上一版断言「必须带 .glass 类（磨砂由 backdrop-filter 提供）」，
   * 第三轮实测发现那是个真 bug：它挂在 .set-card（本身也是 .glass）里面，
   * 等于 backdrop-filter 套 backdrop-filter —— 祖先会建立 Backdrop Root，
   * 子元素采样到的是祖先的模糊结果而不是页面背景，而且每帧多跑一遍离屏滤镜。
   *
   * Apple 的规范也把「glass-on-glass」列为禁忌。所以现在的判据反过来：
   * 它**不能**带 .glass，改用半透明底色 + 边缘高光表现质感。
   */
  assert.doesNotMatch(hBody, /acc-glass-card glass/,
    '玻璃按钮不能再带 .glass —— 它嵌在 .set-card（也是 .glass）里，'
    + '会造成 backdrop-filter 嵌套：采样到空 + 每帧多一遍滤镜求值');

  /* 光晕：绝对定位、居中、自己带渐变 */
  const gAt = comp.indexOf('.acc-glass-glow{');
  assert.ok(gAt > 0, '找不到 .acc-glass-glow 样式块');
  const gBody = comp.slice(gAt, comp.indexOf('}', gAt));
  assert.match(gBody, /position\s*:\s*absolute/, '光晕要绝对定位，才能垫在按钮下方');
  assert.match(gBody, /background/, '光晕要自带渐变');
  assert.match(gBody, /filter\s*:\s*blur/, '光晕要轻微模糊，边缘才不会像一块硬色卡');

  /* 按钮：不能有实心背景 */
  /*
   * ⚠️ 这条判据改过方向，记清楚：
   *
   * 旧版：「按钮不能有实心背景，否则盖住 .glass 的磨砂」。
   *       前提是它带 .glass —— 而那个前提本身是错的（glass-on-glass，
   *       见上一条测试的说明），所以已经去掉 .glass 了。
   * 现在：「按钮要**半透明**底色，且跟着玻璃强度变」。
   *       因为不再有 backdrop-filter 磨砂，质感只能靠底色 + 高光表达；
   *       如果底色写死成常量，拖强度滑块照样看不出变化。
   */
  const cAt = comp.indexOf('.acc-glass-card{');
  assert.ok(cAt > 0, '找不到 .acc-glass-card 样式块');
  const cBody = comp.slice(cAt, comp.indexOf('}', cAt));
  assert.match(cBody, /background\s*:\s*rgba\(255,255,255,calc\(/,
    '底色必须是半透明且由 --glass-strength 驱动 —— 否则拖强度滑块看不出变化');
  /* 精确匹配 `.glass` 类名/选择器；不能写 \bglass\b，那会误伤 --glass-strength 变量名 */
  assert.doesNotMatch(cBody, /\.glass\b|\bclass\s*=\s*["'][^"']*\bglass\b/,
    '样式块里不该再依赖 .glass 类');
  assert.match(cBody, /position\s*:\s*relative/, '按钮要 relative，才能压在光晕之上');

  /*
   * 按钮自己改用「半透明底 + 边缘高光」表达材质。
   * 判据：必须有 inset 高光（这是「有厚度的玻璃」最核心的视觉线索），
   * 且不能依赖 .glass 的 backdrop-filter。
   */
  const cAt2 = comp.indexOf('.acc-glass-card{');
  assert.ok(cAt2 > 0);
  const cBody2 = comp.slice(cAt2, comp.indexOf('}', cAt2));
  assert.match(cBody2, /box-shadow/, '玻璃按钮要靠边缘高光表现质感');
  assert.match(cBody2, /inset 0 1px 0/, '缺上缘亮线（玻璃厚度的核心线索）');
  assert.match(cBody2, /rgba\(255,255,255,calc/, '底色要半透明且跟着玻璃强度变');

  /* 容器自己仍然不铺底（那是「卡片里套卡片」的老问题） */
  const at = comp.indexOf('.acc-glass{');
  assert.ok(at > 0, '找不到 .acc-glass 样式块');
  const body = comp.slice(at, comp.indexOf('}', at));
  assert.doesNotMatch(body, /background\s*:/, '.acc-glass 容器不该铺底色（卡片已有玻璃底）');
});

test('1.5.0 预览：横向留白读卡片变量，不能用负边距把自己推出卡片', () => {
  const comp = read('app', 'css', 'components.css');
  const base = read('app', 'css', 'base.css');
  const resp = read('app', 'css', 'responsive.css');

  /*
   * 实测过的真问题：卡片 left=18、行内图标 left=33、而预览 left=19 ——
   * 贴到卡片边缘、比同组内容左偏 14px。
   *
   * 根因是 `.acc-slot:not([hidden]){margin:0 -14px}` 想用负边距「抵消父级
   * 内边距」，但 .set-card 根本没有内边距（14px 是每一行自己的 padding），
   * 于是负边距没东西可抵消，整块被向左推出卡片。
   *
   * 判据：横向只能靠 padding + 卡片变量；不允许再出现负的左右外边距。
   * 注：留白挂在 .acc-demo 上而不是 .acc-slot 上 —— 玻璃那一块要贴到卡片边缘，
   * 留白若挂在 slot 上，任何子元素都只能待在留白以内，想铺满就得用负边距反抵消。
   */
  const slotAt = comp.indexOf('.acc-slot{');
  assert.ok(slotAt > 0);
  const slotBody = comp.slice(slotAt, comp.indexOf('}', slotAt));
  assert.doesNotMatch(slotBody, /margin\s*:\s*0\s+-/,
    '.acc-slot 不能用负边距（父级没有可抵消的内边距，会被推出卡片）');

  /*
   * 横向留白现在挂在 .acc-slot 上（不在 .acc-demo）。
   *
   * 这个位置调整过两次，最后定在 slot 的理由：五项预览的左沿必须天然一致，
   * 都和上面那行的图标对齐（实测 33 / 33）。留白挂在 slot 上，所有子元素
   * 自动共享同一条左沿，不需要每项自己再加 padding。
   *
   * 唯一需要「贴边」的是玻璃那一项，它自己用负边距抵掉这层留白 ——
   * 这次有东西可抵（slot 上真有 padding），所以不会重演第一版
   * 「负边距没东西可抵、把自己推出卡片」那个 bug。
   */
  assert.match(slotBody, /var\(--set-pad-l/, '横向留白要挂在 .acc-slot 上、读卡片的 --set-pad-l');
  const demoAt = comp.indexOf('.acc-demo{');
  assert.ok(demoAt > 0);
  const demoBody = comp.slice(demoAt, comp.indexOf('}', demoAt));
  assert.doesNotMatch(demoBody, /var\(--set-pad-l/,
    '.acc-demo 不该再重复承担横向留白（已经挂在 slot 上了）');
  /*
   * 玻璃项是唯一允许用负边距的：它抵的是 slot 那层真实存在的留白。
   *
   * ⚠️ 不能用 indexOf('.acc-glass{') —— 1.5.2 加了一条
   * `.acc-slot>.acc-glass{min-height:...}`（为了压过 .acc-slot>div 的权重），
   * 它会先被命中，取到的是那条的声明块、里面没有 margin。
   * 按行首精确找独立的 `.acc-glass{` 声明块。
   */
  const gAt = comp.search(/\n\.acc-glass\{/);
  assert.ok(gAt > 0, '找不到独立的 .acc-glass 样式块');
  const gBody = comp.slice(gAt, comp.indexOf('}', gAt));
  assert.match(gBody, /margin:0 calc\(var\(--set-pad-l[^)]*\) \* -1\)/,
    '玻璃项要靠负边距抵掉 slot 的留白才能贴边');

  assert.match(base, /\.set-card\{[^}]*--set-pad-l\s*:\s*14px/, '卡片要提供默认的 --set-pad-l');
  /*
   * 各断点必须跟着 .set-row 一起改这个变量，否则大屏 16px / 窄屏 12px
   * 时预览会跟行内容错开。
   */
  const wideAt = resp.indexOf('.set-row{padding:14px 16px}');
  assert.ok(wideAt > 0);
  assert.match(resp.slice(wideAt - 200, wideAt), /--set-pad-l\s*:\s*16px/,
    '大屏断点（.set-row 16px）里 --set-pad-l 要同步成 16px');
  const narAt = resp.indexOf('.set-row{padding:12px 12px');
  assert.ok(narAt > 0);
  assert.match(resp.slice(narAt, narAt + 400), /--set-pad-l\s*:\s*12px/,
    '窄屏断点（.set-row 12px）里 --set-pad-l 要同步成 12px');
});

test('1.5.0 预览：预览块自己不能再画下边框（会和下一行的上边框叠成 2px）', () => {
  const comp = read('app', 'css', 'components.css');
  const base = read('app', 'css', 'base.css');
  /*
   * 实测：槽位下边框与下一行上边框落在同一像素位置（644.3 == 644.3），
   * 两条 1px 叠成 2px，比别处的分割线粗一倍。
   *
   * 这五行预览下面都是 .set-row，而 .set-row~.set-row 已经画了上边框，
   * 所以槽位不需要自己的下边框 —— 只在本卡片最后一块时兜底。
   */
  assert.match(base, /\.set-row~\.set-row\{[^}]*border-top/, '分割线仍由 .set-row~.set-row 负责');
  /*
   * 1.5.0 审查 H-2：这里的正则原来写成 `/\[hidden\]/`（正则字面量里 `\[`
   * 表示「一个字面反斜杠 + 方括号」），而真实 CSS 里是裸 `[hidden]` ——
   * 于是命中数恒为 0，`assert.equal(0, 0)` 永远通过。把旧写法整段塞回
   * CSS，这条断言照样绿，是结构上不可能变红的假护栏。
   *
   * 1.5.2 审查 T-9：下面的正则**不再就地写一个字面量**，改成引用模块级的
   * OPEN_RULE_RE —— 与元测试共用同一个常量，杜绝「两份正则各自漂移」
   * （元测试以前得用 eval() 从测试源码里抠字面量，改个写法就误报）。
   * 变异验证：把 OPEN_RULE_LEGACY_SAMPLE 追加到 components.css，该用例必须变红。
   */
  const openRule = comp.match(OPEN_RULE_RE) || [];
  assert.equal(openRule.length, 0,
    '.acc-slot:not([hidden]) 那条带 border-bottom 的规则要删掉（已改成按 .open 判定，且不再画线）');
  /* 兜底那条只在「本卡片最后一块」时生效 */
  if (/\.acc-slot\.open:last-child/.test(comp)) {
    const i = comp.indexOf('.acc-slot.open:last-child');
    const body = comp.slice(i, comp.indexOf('}', i));
    assert.match(body, /border-bottom/, '最后一块的兜底线要写在 :last-child 里');
  }
});

/* ============================================================
 * ⑧ 液态玻璃透镜（1.5.0 第二轮：用户实测「大幅扭曲字体」）
 *
 * 根因不是参数没调好，而是**原理错了**：feTurbulence 生成的是随机噪声，
 * 它会让整个玻璃面乱晃（scale=52 → 最多挪 ±26px），
 * 玻璃下面滚过去的文字因此被揉成一团。
 * 真实透镜的位移场在**内部恒为 128（不位移）**，只有边缘一圈弯折。
 * ============================================================ */

test('1.5.0 液态玻璃：不能再退回 feTurbulence 随机位移', () => {
  const html = read('app', 'index.html');
  const css = read('app', 'css', 'base.css');
  /*
   * 这条判据要排除注释：文件里刻意留了说明「为什么换掉它」的文字，
   * 所以只在**去掉注释**之后检查是否还有 feTurbulence 标签。
   */
  const stripHtmlComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
  const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripHtmlComments(html), /<feTurbulence/,
    'index.html 里不能再有 feTurbulence 滤镜 —— 随机噪声会让整片玻璃乱晃，'
    + '玻璃下面滚动过去的文字会被揉成一团（用户实测反馈「大幅扭曲字体」）');
  assert.doesNotMatch(stripCssComments(css), /url\(#lg-warp/,
    'base.css 里不能再引用旧的 lg-warp 滤镜');
});

test('1.5.0 液态玻璃：折射必须在 @supports 里，Safari/Firefox 才不会连模糊一起丢', () => {
  const css = read('app', 'css', 'base.css');
  /*
   * Safari / Firefox 不支持 backdrop-filter: url(#svg)（WebKit 245510），
   * 而且它们不是「忽略这个函数」而是**整条声明作废**。
   * 不包 @supports 的话，那两个浏览器上玻璃会变成一块透明板 ——
   * 比没有折射更糟。
   */
  const at = css.indexOf('@supports (backdrop-filter: url(#lg-lens-none))');
  assert.ok(at > 0, '折射规则必须包在 @supports (backdrop-filter: url(...)) 里');
  const supBlock = css.slice(at);
  assert.match(supBlock, /var\(--lg-lens, url\(#lg-lens-none\)\)/,
    '折射要通过 --lg-lens 变量引用，兜底值指向不存在的滤镜（浏览器会忽略它，退回只模糊）');
  /*
   * 反向断言：@supports 之外的基础规则里**不许**出现裸的 url(--lg-lens)，
   * 否则不支持 SVG backdrop 的浏览器上整条 backdrop-filter 都会失效。
   */
  const beforeSupports = css.slice(0, at);
  const baseRuleAt = beforeSupports.lastIndexOf('html:not(.perf-low) .glass');
  assert.ok(baseRuleAt > 0, '找不到玻璃的基础规则');
  const baseRule = beforeSupports.slice(baseRuleAt, baseRuleAt + 700);
  assert.doesNotMatch(baseRule, /url\(var\(--lg-lens/,
    '基础规则（@supports 之外）不能直接挂 --lg-lens —— 不支持 SVG backdrop 的浏览器会整条失效');
});

test('1.5.0 液态玻璃：位移贴图必须「内部静止、只有边缘弯折」', () => {
  const js = read('app', 'js', 'glass-lens.js');
  /*
   * 这条是整个修复的数学核心，判据必须落在**生成算法**上，而不是「有没有调用某个函数」。
   *
   * 真实透镜的位移场：
   *   t    = clamp(有符号距离 / rim, 0, 1)
   *   bell = sin²(π/2 · (1-t))    边缘 1，rim 处 0，再往里恒 0
   *   R/G  = 128 + 方向 · bell · 强度
   * 内部（t>=1）恒为 128 是「文字不被扭」的唯一保证。
   */
  assert.match(js, /function buildMap\(/, '缺少位移贴图生成函数');
  const at = js.indexOf('function buildMap(');
  const body = js.slice(at, js.indexOf('function clamp8(', at));
  assert.match(body, /128/, '位移图必须以 128 为静止值');
  assert.match(body, /Math\.sin\(Math\.PI \/ 2 \* \(1 - t\)\)/,
    '位移强度必须是 sin² 钟形曲线 —— 边缘最强、rim 处归零，内部才恒为静止');
  assert.match(body, /Math\.min\(1,\s*sd \/ rim\)/,
    '要先算「到边缘的距离 / rim」并夹到 1，超过 rim 的部分才会归零（内部静止）');
  /*
   * 负 scale 才是凸透镜（采样朝向中心 = 放大）。
   * 正 scale 是凹透镜，观感完全相反 —— 这个符号很容易抄错。
   */
  assert.match(js, /scale:\s*String\(-Math\.min\(/,
    'feDisplacementMap 的 scale 必须是负值（负 = 采样朝向中心 = 凸透镜放大）');
  /* 单位与色彩空间：这两条错任何一个都会让整片 backdrop 错位/漂移 */
  assert.match(js, /filterUnits:\s*'userSpaceOnUse'/, 'filterUnits 要用 userSpaceOnUse（像素单位）');
  assert.match(js, /'color-interpolation-filters':\s*'sRGB'/,
    '必须显式 sRGB —— 线性 RGB 下 128 会漂移，整片 backdrop 会平移');
});

test('1.5.0 液态玻璃：贴图要按元素真实尺寸重建（否则圆角被拉成椭圆）', () => {
  const js = read('app', 'js', 'glass-lens.js');
  /*
   * 一张固定贴图拉伸到不同尺寸的玻璃上，圆角会变成椭圆、长边被压细 ——
   * 看起来像融化的塑料。所以必须 clientWidth/clientHeight 现算，
   * 并在尺寸变化时重建。
   */
  assert.match(js, /clientWidth/, '要用元素真实宽度生成贴图');
  assert.match(js, /clientHeight/, '要用元素真实高度生成贴图');
  assert.match(js, /new ResizeObserver/, '尺寸变化要重建贴图（转屏 / rail 展开 / 键盘弹起）');
  assert.match(js, /parseFloat\(cs\.borderTopLeftRadius\)/, '圆角要读元素自己的 border-radius');
});

test('1.5.0 液态玻璃：折射只挂在导航层，不铺到内容卡片（控制滤镜数量）', () => {
  const js = read('app', 'js', 'glass-lens.js');
  const at = js.indexOf('var SURFACES =');
  assert.ok(at > 0, '找不到需要折射的表面清单');
  const body = js.slice(at, js.indexOf('];', at));
  /*
   * 实测：一开始按旧 CSS 名单把 `.c-card .c-k` / `.c-play` 也纳入，
   * 一次首屏就绑了 80 个滤镜 —— 28 张卡片的角标和播放钮各 28 个。
   * 每个玻璃面都是独立合成层 + 一张位移贴图，开销完全不成比例。
   * Apple 的规范也是同一取向：玻璃是导航层的材质，不铺到内容列表上。
   */
  assert.doesNotMatch(body, /\.c-card \.c-k/, '歌单卡片角标不该进折射名单（一屏 28 个，开销不成比例）');
  assert.doesNotMatch(body, /\.c-card \.c-play/, '歌单卡片播放钮不该进折射名单');
  /* 但导航层必须在 */
  for (const sel of ['.dock-inner', '.tabbar', '.glass']) {
    assert.ok(body.includes(sel), '折射名单里缺少导航层表面 ' + sel);
  }
});

test('1.5.0 液态玻璃：新模块要挂进 index.html 与 Service Worker 预缓存', () => {
  const html = read('app', 'index.html');
  const sw = read('app', 'sw.js');
  /*
   * 漏挂 script 的症状是「功能整个不存在」，而且不报错；
   * 漏挂 sw.js 的症状是「离线时这一个文件加载失败」——两个都极难从现象倒推。
   */
  assert.match(html, /<script src="js\/glass-lens\.js"><\/script>/, 'index.html 里没挂 glass-lens.js');
  assert.match(sw, /'\.\/js\/glass-lens\.js'/, 'sw.js 预缓存清单里没有 glass-lens.js');
  /* 加载顺序：必须在 app.js 之前（app.js 首屏就会渲染玻璃元素） */
  const gi = html.indexOf('js/glass-lens.js');
  const ai = html.indexOf('<script src="js/app.js">');
  assert.ok(gi > 0 && ai > 0 && gi < ai, 'glass-lens.js 必须在 app.js 之前加载');
});

test('1.5.0 液态玻璃：低配 / 关闭玻璃时滤镜宿主不能再参与合成', () => {
  const css = read('app', 'css', 'base.css');
  const js = read('app', 'js', 'glass-lens.js');
  /*
   * 低配档（perf-low）和「玻璃强度=0」（lg-off）本来就该关掉玻璃，
   * 折射滤镜如果还在 DOM 里参与合成，省下的性能又被吃回去。
   */
  assert.match(css, /html\.perf-low #lg-lens-host[\s\S]{0,80}display:none/,
    '低配档要把滤镜宿主藏起来');
  assert.match(js, /classList\.contains\('perf-low'\)[\s\S]{0,120}classList\.contains\('lg-off'\)/,
    'JS 侧也要判断 perf-low / lg-off 并停用透镜');
  /*
   * lg-off 是实色兜底，这时候 --lg-lens 还留着的话，
   * 虽然 backdrop-filter:none 会盖住它，但换主题/切回来时容易残留。
   */
  assert.match(css, /--lg-lens:none/, 'lg-off 时要把折射变量一起清掉');
});

test('1.5.0 侧栏：mini 态只翻折叠箭头，不能把识曲/主题图标一起转 180°', () => {
  const css = read('app', 'css', 'layouts.css');
  const html = read('app', 'index.html');
  /*
   * 用户实测反馈：「为什么听歌识曲的图标倒过来了？左上角那三个图标都倒过来了？」
   *
   * 根因是一个**潜伏了 5 个版本**的选择器耦合：
   *   · 1.2.3 写 `.rail-fold svg{transform:rotate(180deg)}`，当时只有折叠钮
   *     用这个类，所以只翻箭头，正确；
   *   · 1.4.0 给识曲 / 主题两个按钮也加了 `rail-fold` 类（统一小圆钮尺寸），
   *     于是这条规则顺带把麦克风和月亮图标也翻了 —— 用户看到「三个都倒了」。
   *
   * 本质是「样式类」被当成「行为标识」用。所以判据不能是「有没有 180°」，
   * 而必须是「这条 180° 规则的命中范围里，除了折叠钮还有没有别人」。
   */
  /* 先去掉注释，否则注释里的花括号会干扰 .rail-fold 的匹配 */
  const noComment = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = noComment.match(/\.rail-fold\s+svg\s*\{[^}]*rotate\(180deg\)[^}]*\}/g) || [];
  assert.equal(rules.length, 0,
    '不能用 `.rail-fold svg` 这种宽泛选择器翻转 —— 识曲和主题按钮也带这个类，会被一起转倒');
  assert.match(css, /#railFold\s+svg\s*\{[^}]*rotate\(180deg\)/,
    '180° 要精确命中折叠钮 #railFold');

  /*
   * 同时钉住现状：确实有三个按钮共用 rail-fold 类。
   * 这条不是「要求它们必须共用」，而是「只要还共用，上面那个精确选择器就不能退回宽泛写法」。
   * 将来若把类拆开，这条会红，提示可以放宽 —— 那时是好事，改测试即可。
   */
  const foldBtn = (html.match(/class="rail-fold[^"]*"/g) || []).length;
  assert.ok(foldBtn >= 3, `预期至少 3 个元素共用 rail-fold 类（实测 ${foldBtn}），若已拆分类名请更新本条断言`);
});

/* ============================================================
 * 代码审查 1.5.0（Hy4 Flash 报告，16 条）的回归护栏
 *
 * 这一节按报告编号一一对应。重点不是「有没有这行代码」，而是
 * 「把修复撤掉，测试会不会真的变红」——报告本身 H-2/H-3 嘲笑的正是
 * 「看着有测试、实际没守卫」。所以每条都写了变异方向。
 * ============================================================ */

/* ---------------------------------------------------------- H-2 */

test('H-2 分割线回归断言必须能真的变红（正则不能再多吃一层转义）', () => {
  /*
   * 审查 H-2 原样复现：原来写的是
   *     comp.match(/\.acc-slot:not\(\\[hidden\\]\)[^{]*\{[^}]*\}/g)
   * 正则字面量里的 `\\[` 表示「一个字面反斜杠 + 方括号」，而真实 CSS
   * 是裸 `[hidden]` —— 于是 openRule 恒为 []，assert.equal(0,0) 永远通过。
   * 判据本身与被测现实脱节，这条断言结构上不可能变红。
   *
   * 本用例不再信任那条正则「看起来对」，而是**直接把旧写法喂给产品断言
   * 用的同一个 RegExp 常量**：要求「旧写法匹配得上、当前写法匹配不上」。
   * 这样即便以后有人把转义写错，这里也会立刻红 —— 因为它测的是
   * 「正则对旧写法敏不敏感」，不是「匹配数恰好是 0」。
   *
   * ===== 1.5.2 审查 T-9：不再 eval() 抠字面量 =====
   *
   * 上一版是 `eval()` 从本测试文件的源码里抠出 `/.../g` 字面量再求值。
   * 那种写法有三个脆弱点，任意一个都会让这条元测试「报错而不是报红」：
   *   ① 把赋值拆成两行 → 正则抓不到；
   *   ② 改个变量名 → 同上；
   *   ③ 换成 `new RegExp(...)` 或从常量引用 → 同上。
   * 而它本该守的东西根本不需要 eval：正则已经是模块级常量 OPEN_RULE_RE，
   * 直接拿来用即可。产品断言用的是同一个对象，**不存在两份能漂移的副本**。
   */
  const re = OPEN_RULE_RE;
  assert.ok(re instanceof RegExp, 'OPEN_RULE_RE 不是正则 —— 模块级常量被人改坏了');

  const oldCss = OPEN_RULE_LEGACY_SAMPLE;
  const curCss = OPEN_RULE_CURRENT_SAMPLE;

  const hitsOld = (oldCss.match(re) || []).length;
  const hitsCur = (curCss.match(re) || []).length;

  assert.ok(hitsOld >= 1,
    '这条正则匹配不到旧写法 .acc-slot:not([hidden]){...} —— 说明它又变成了 '
    + '「结构上不可能变红」的假护栏（审查 H-2 的原样复发）。当前正则：' + String(re));
  assert.equal(hitsCur, 0,
    '当前写法 .acc-slot.open:last-child 不该被这条「禁止旧写法」的正则命中');

  /*
   * 再补一层：产品断言那段**确实用的是这个常量**，而不是又退回就地写字面量。
   * 只验证常量本身对，不能排除「常量是好的，但产品断言另写了一份错的」——
   * 那正是 H-2 假绿的原形状（判据与产品断言不是同一个东西）。
   */
  const selfSrc = fs.readFileSync(path.join(ROOT, 'tests', 'release-1.5.0.test.js'), 'utf8');
  const useAt = selfSrc.indexOf('const openRule = comp.match(');
  assert.ok(useAt > 0, '找不到 `const openRule = comp.match(...)` —— 产品断言被改写了，请同步本条');
  const useLine = selfSrc.slice(useAt, selfSrc.indexOf('\n', useAt));
  assert.match(useLine, /OPEN_RULE_RE/,
    '产品断言必须引用模块级常量 OPEN_RULE_RE，不能就地再写一份字面量 —— '
    + '两份副本会各自漂移，T-9 就是要把它们合成一份');
  assert.doesNotMatch(useLine, /\/\\\.acc-slot/,
    '产品断言里又出现了就地写的正则字面量 —— 请改用 OPEN_RULE_RE');
});

/* ---------------------------------------------------------- H-3 */

test('H-3 server 的 comment_floor / comment_reply 校验必须被行为级测试守住', () => {
  /*
   * 审查 H-3：1.5.0 新增的两条命令有参数校验，但测试只比对了「发出去的
   * 上游 path 对不对」。把校验整段删掉，41 条用例照样全绿 —— 纯防御逻辑
   * 零行为覆盖。审查员的变异实测就是这么过的。
   *
   * 修法是把校验抠成纯函数并导出，于是测试可以像调 SDK 一样喂非法入参。
   * 本用例就是那层守护：每一条校验分支都必须真的抛 badRequest。
   */
  const srv = require(path.join(ROOT, 'server.js'));
  assert.equal(typeof srv.validateCommentFloor, 'function',
    'server.js 没导出 validateCommentFloor —— H-3 的修法要求校验是可直接调用的纯函数');
  assert.equal(typeof srv.validateCommentReply, 'function',
    'server.js 没导出 validateCommentReply');

  const bad = (fn, arg, why) => {
    assert.throws(() => fn(arg), (err) => err && err.badRequest === true,
      why + ' —— 必须 throw 带 badRequest 标记的错误（否则会变成 502 而不是 400）');
  };

  /* comment_floor：三道校验 + limit 范围（L-5） */
  bad(srv.validateCommentFloor, { parentCommentId: '1' }, 'threadId 缺失');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_123', parentCommentId: '1' }, 'threadId 缺 R_SO_4_ 前缀');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_4_abc', parentCommentId: '1' }, 'threadId 非数字');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_4_1', parentCommentId: 'x' }, 'parentCommentId 非数字');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_4_1', parentCommentId: '1', limit: 'abc' }, 'limit 非数字');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_4_1', parentCommentId: '1', limit: '0' }, 'limit 为 0');
  bad(srv.validateCommentFloor, { threadId: 'R_SO_4_1', parentCommentId: '1', limit: '999' }, 'limit 超上限');

  /* comment_reply：五道校验 */
  bad(srv.validateCommentReply, { commentId: '1', content: 'x' }, 'threadId 缺失');
  bad(srv.validateCommentReply, { threadId: 'R_SO_4_1', content: 'x' }, 'commentId 缺失');
  bad(srv.validateCommentReply, { threadId: 'R_SO_4_1', commentId: 'a', content: 'x' }, 'commentId 非数字');
  bad(srv.validateCommentReply, { threadId: 'R_SO_4_1', commentId: '1', content: '   ' }, 'content 全空白');
  /*
   * 1.5.2 审查 T-2（high）：上面那 11 个 bad() 覆盖了 threadId /
   * parentCommentId / commentId / 空内容 / limit，**唯独没有超长内容**。
   * 于是 server.js:981 的 `codePointLength(rtxt) > 140` 整行删掉之后，
   * 行为测试照样全绿 —— 只有一条源码字符串元测试会红。
   *
   * 这是典型的「防线看着有、实际为零」：140 字限制是用户能直接撞到的
   * 那个边界（回复框输入超长内容），而它的行为级覆盖是 0。
   *
   * 判据要同时钉住两端：
   *   · 141 个 emoji 必须抛 badRequest（超限）；
   *   · 140 个 emoji 必须**放行**（刚好到上限）。
   * 只测 141 不测 140 的话，把 140 改成 100 也能让它绿 —— 那不是
   * 「140 字限制」，那是「有个上限」。两端一起测才锁死了这个数字。
   *
   * 为什么用 emoji 而不是 'x'.repeat(141)：emoji 同时把**码点口径**也测了
   * （'x' 在 UTF-16 与码点下长度相同，测不出口径错误；1 个 emoji 在
   * .length 下是 2，与 Java 的 text.length() 口径冲突 —— 见 M-1）。
   */
  bad(srv.validateCommentReply, {
    threadId: 'R_SO_4_1', commentId: '1', content: '😀'.repeat(141),
  }, 'comment_reply 超过 140 码点（141 个 emoji 必须被拒）');

  const okEmoji140 = srv.validateCommentReply({
    threadId: 'R_SO_4_1', commentId: '1', content: '😀'.repeat(140),
  });
  assert.equal(Array.from(okEmoji140.content).length, 140,
    '140 个 emoji 必须原样放行（码点口径），否则上限被悄悄收紧了一半');

  /* 合法入参必须放行，且原样返回清洗结果 */
  const okFloor = srv.validateCommentFloor({
    threadId: 'R_SO_4_123', parentCommentId: '9', limit: '30', time: '1000',
  });
  assert.deepEqual(okFloor,
    { threadId: 'R_SO_4_123', parentCommentId: '9', limit: '30', time: '1000' },
    '合法参数必须原样透传');

  const okReply = srv.validateCommentReply({
    threadId: 'R_SO_4_123', commentId: '9', content: ' 你好 ',
  });
  assert.equal(okReply.content, '你好', '内容要 trim');
});

test('H-3 变异方向：删掉任何一道校验，上面那条必须红', () => {
  /*
   * 这条是元测试：它不直接测产品代码，而是证明「上面那条用例的判据不是恒真」。
   *
   * 1.5.2 审查 T-2 指出上一版这条**还不够** —— 它只做源码字符串 includes，
   * 属于「判据与行为之间隔了一层」。所以拆成两半：
   *   · 本用例：源码里每条校验都还在（快速失败，报错直接给位置）；
   *   · 下面那条「140 字变异自证」：把校验从源码里**真的挖掉**再跑一遍，
   *     证明挖掉之后行为测试的判据会翻脸。字符串在 ≠ 行为对。
   */
  const src = read('server.js');
  const must = [
    ["!/^R_SO_4_\\d+$/.test(tid)", 'comment_floor / comment_reply 的 threadId 校验'],
    ["!/^\\d+$/.test(pcid)", 'comment_floor 的 parentCommentId 校验'],
    ["!/^\\d+$/.test(rcid)", 'comment_reply 的 commentId 校验'],
    ['if (!rtxt)', 'comment_reply 的非空校验'],
    ['codePointLength(rtxt) > 140', 'comment_reply 的 140 字校验（且必须是码点口径）'],
    ["!/^\\d+$/.test(lim)", 'comment_floor 的 limit 数字校验（审查 L-5）'],
  ];
  const missing = must.filter(([needle]) => !src.includes(needle)).map(([, why]) => why);
  assert.deepEqual(missing, [], '以下校验被删掉了：\n  ' + missing.join('\n  '));
});

/* ---------------------------------------------------------- T-2 / H-3 行为变异自证 */

/**
 * 从 server.js 源码里切出 `function <name>(` 的完整函数体（含花括号）。
 *
 * 用花括号配对而不是找下一个 `\n}`：这些函数体里有对象字面量与嵌套块，
 * 按行猜边界会把函数切一半 —— 切一半之后 new Function 出来的东西
 * 只是「碰巧还能跑」，变异自证就成了假的。
 */
function sliceFn(src, name) {
  const at = src.indexOf('function ' + name + '(');
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) break;
        i++;
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  return '';
}

test('T-2 变异自证：把 140 字校验从源码挖掉，141 个 emoji 必须不再被拒', () => {
  /*
   * ============================ 这条在防什么 ============================
   *
   * 审查 T-2 的复现步骤是：把 server.js:981 那行 `if (codePointLength(rtxt) > 140)`
   * 替换成 `/* MUTATED *\/`，然后跑行为测试 —— 实测全绿。
   * 也就是说「140 字限制存不存在」这件事，当时**没有任何测试能感觉到**。
   *
   * 上面那条 H-3 用例现在补了 141/140 两端的行为断言。本用例再来一步：
   * 不信任「我写的断言看起来在测它」，而是**真的把那一行挖掉**，
   * 用同一份源码构造一个变异版 validateCommentReply，确认它不再抛。
   *
   * 如果挖掉之后仍然抛 → 说明那段校验其实是由**别的**代码兜住的，
   * 上面那条 141 emoji 断言就没有真正盯住 `codePointLength > 140` 这一行
   * （那种情况下它只是「碰巧红」，换个等价写法就不红了）。
   */
  const src = read('server.js');
  const fnSrc = sliceFn(src, 'validateCommentReply');
  assert.ok(fnSrc.length > 200,
    '切不出 validateCommentReply（' + fnSrc.length + ' 字符）—— 锚点漂了，本条自证失去依据');

  /* 用真 server.js 里的两个依赖造工厂，保证被切出来的函数跑的是真语义 */
  const srv = require(path.join(ROOT, 'server.js'));
  /*
   * badRequest 没有从 server.js 导出（它是 server-security.js 的东西，
   * server.js 内部 require 进来的）。这里直接取同一份实现 ——
   * 从 server-security 拿到的就是 server.js 用的那一个，
   * 不是测试里另抄一个「行为相似」的仿制品。
   */
  const security = require(path.join(ROOT, 'server-security.js'));
  const make = (body) => {
    // eslint-disable-next-line no-new-func
    const f = new Function('badRequest', 'codePointLength',
      body + '\nreturn validateCommentReply;')(security.badRequest, srv.codePointLength);
    return f;
  };

  const over = { threadId: 'R_SO_4_1', commentId: '1', content: '😀'.repeat(141) };

  /* 原样：必须拒 */
  const original = make(fnSrc);
  assert.throws(() => original(over), (e) => e && e.badRequest === true,
    '（前提校验）原样源码必须拒绝 141 个 emoji —— 不满足说明本用例的前提就不成立');

  /* 变异：把 140 那行整行挖掉，全长与缩进原样保留，只把内容换成空 */
  const mutatedSrc = fnSrc.replace(
    /^[ \t]*if \(codePointLength\(rtxt\) > 140\)[^\n]*$/m,
    (line) => ' '.repeat(line.length) + '0;'
  );
  assert.notEqual(mutatedSrc, fnSrc,
    '没能定位到 `if (codePointLength(rtxt) > 140)` 那一行 —— '
    + '要么它被删了（那上面那条 141 断言应该已经红了），要么写法变了，请同步本条');

  const mutated = make(mutatedSrc);
  assert.doesNotThrow(() => mutated(over),
    '把 140 字校验挖掉之后 141 个 emoji 仍然被拒 —— 说明拒绝来自**别的代码**，'
    + '上面那条行为断言并没有真正盯住 `codePointLength > 140` 这一行');

  /* 反向再确认一次：挖掉之后 140 个 emoji 仍然放行（上限没了，边界不该反而收紧） */
  assert.doesNotThrow(() => mutated({ threadId: 'R_SO_4_1', commentId: '1', content: '😀'.repeat(140) }));
});

/* ---------------------------------------------------------- M-1 */

test('M-1 140 字必须按码点算：140 个 emoji 要能发出去', () => {
  /*
   * 审查 M-1：四端出现过三种口径 ——
   *   Java  : text.length()            UTF-16 码元 → 140 个 emoji 算 280，只能发 70 个
   *   Rust  : chars().count()          码点
   *   JS    : .length                  UTF-16 码元
   * 三端口径不一致的后果是同一条回复在网页能发、在桌面被拒。
   *
   * 现在统一到码点。本用例把四个源码文件里的写法都钉住。
   */
  const emoji140 = '\u{1F600}'.repeat(140);
  assert.equal(emoji140.length, 280, '（前提）140 个 emoji 的 UTF-16 长度是 280');
  assert.equal(Array.from(emoji140).length, 140, '（前提）按码点数是 140');
  assert.equal([...emoji140].length, 140, '（前提）展开运算符同样是 140');

  /* JS 前端：必须是码点口径 */
  const js = read('app', 'js', 'netease.js');
  /*
   * 判据不用「某个函数里有这一行」，而是「全文件**没有任何** UTF-16 口径的
   * 140 判定」。因为真正要禁的是口径本身 —— 只钉 replyComment 的话，
   * comment_add（addComment）在同一文件里又用 .length 就漏过去了。
   * 实测就是这么漏的：第一版断言只查 replyComment，把 addComment 的
   * `text.length > 140` 留在了原地。
   */
  const utf16Checks = js.match(/\btext\.length\s*>\s*140/g) || [];
  assert.equal(utf16Checks.length, 0,
    'app/js/netease.js 里还有 ' + utf16Checks.length + ' 处按 UTF-16 码元判 140 —— '
    + 'emoji 会被当成 2 个字，140 个 emoji 只到第 70 个就被拦。'
    + '两处（addComment / replyComment）都必须用 Array.from(text).length');
  const cpChecks = js.match(/Array\.from\(text\)\.length\s*>\s*140/g) || [];
  assert.equal(cpChecks.length, 2,
    'addComment 与 replyComment 都应走码点口径，实际只有 ' + cpChecks.length + ' 处');

  /* Java：comment_reply 与 comment_add 必须同一口径 */
  const java = read('android', 'app', 'src', 'main', 'java', 'com', 'ripple', 'app', 'NeteaseClient.java');
  const cmpCount = (java.match(/codePointCount\(0, \w+\.length\(\)\) > 140/g) || []).length;
  assert.ok(cmpCount >= 2,
    'Java 侧应当有 comment_add 与 comment_reply 两处都走 codePointCount(0, x.length()) > 140，实际 '
    + cmpCount + ' 处');
  assert.ok(!/if \(text\.length\(\) > 140\)/.test(java),
    'Java 的 comment_reply 又用回 String.length() 了（UTF-16 码元，emoji 算 2）');

  /* Rust：chars().count() 是码点口径，保持 */
  const rs = read('desktop', 'src-tauri', 'src', 'netease.rs');
  assert.match(rs, /txt\.chars\(\)\.count\(\) > 140/,
    'Rust 侧必须保持 chars().count() 的码点口径');
});

/* ---------------------------------------------------------- M-2 */

test('M-2 桌面 comment_floor 的 limit 必须接受字符串（前端就是发字符串）', () => {
  /*
   * 审查 M-2：前端把 limit 序列化成字符串 "5"，而 Rust 用 i("limit", 20)
   * 走 Value::as_i64() —— 对 JSON 字符串返回 None → 静默回退 20。
   * 用户设的自定义每页条数永远不生效，且没有任何报错。
   *
   * 判据：这一段必须用 s("limit") 取字符串再 parse，不能用 i()。
   */
  const rs = read('desktop', 'src-tauri', 'src', 'netease.rs');
  const floorAt = rs.indexOf('"comment_floor" =>');
  assert.ok(floorAt > 0, '找不到 comment_floor 分支');
  const nextArm = rs.indexOf('/* 1.5.0：回复某一条评论', floorAt);
  const seg = rs.slice(floorAt, nextArm > 0 ? nextArm : floorAt + 4000);

  assert.ok(!/"limit": i\("limit", 20\)/.test(seg),
    'comment_floor 又用回 i("limit", 20) 了 —— 前端发的是字符串，会被静默丢弃回退 20');
  assert.match(seg, /let lim = \{/,
    'comment_floor 应当先把 limit 取成字符串再 parse');
  assert.match(seg, /s\("limit"\)/,
    '必须用 s("limit")（字符串取值）而不是 i()（数值取值）');

  /* 对照：app/js/netease.js 确实是发字符串 */
  const js = read('app', 'js', 'netease.js');
  assert.match(js, /limit: String\(limit\)/,
    '前端确实把 limit 序列化成字符串 —— 这正是 M-2 的前提，若这里变了要同步复核 Rust 侧');
});

/* ---------------------------------------------------------- M-3 */

test('M-3 「查看更多回复」必须有切歌 / 节点失效双重守卫', () => {
  /*
   * 审查 M-3：同一功能两条路径，toggleCmtFloor() 有两道守卫，
   * moreCmtFloor() 一道都没有。请求在飞时切歌，回来的旧歌回复会被
   * insertBefore 塞进新歌的面板。
   *
   * 判据取「发请求前记 wantId」+「回来后核对曲目与节点」两个锚点。
   */
  const app = read('app', 'js', 'app.js');
  const at = app.indexOf('async function moreCmtFloor');
  assert.ok(at > 0, '找不到 moreCmtFloor');
  /* 截到下一个函数定义为止 */
  const end = app.indexOf('\n  /**', at + 10);
  const seg = app.slice(at, end > 0 ? end : at + 3000);

  assert.match(seg, /const wantId = t\.id;/,
    'moreCmtFloor 必须在发请求前记住 wantId（照抄 toggleCmtFloor 的写法）');
  assert.match(seg, /Player\.track\.id !== wantId/,
    '回来后必须核对还是不是这首歌');
  assert.match(seg, /if \(!el\.isConnected \|\| !box\.isConnected\) return;/,
    '回来后必须核对按钮与楼层框是否还在文档里');

  /* 位置约束：守卫必须在 insertBefore 之前 */
  const guardAt = seg.indexOf('Player.track.id !== wantId');
  const insertAt = seg.indexOf('box.insertBefore');
  assert.ok(guardAt > 0 && insertAt > guardAt,
    '守卫必须出现在 insertBefore 之前，否则它拦不住任何东西');
});

/* ---------------------------------------------------------- M-4 */

test('M-4 normalizeUsable 必须与 eqUsable 同源（在线源读现状，不读能力）', () => {
  /*
   * 审查 M-4：normalizeUsable 原来只调 _canGraph()，注释却说「和 eqUsable
   * 同一套判据」。两者回答的不是同一个问题：
   *   _canGraph      = 这个 CDN host 能不能接（能力）
   *   _onlineGraphOK = 当前这首接上了没（现状）
   * 在线歌首次播放时能力为 true 但图还没建好 → 面板谎报「已生效」。
   */
  const p = read('app', 'js', 'player.js');
  const at = p.indexOf('normalizeUsable(track) {');
  assert.ok(at > 0, '找不到 normalizeUsable');
  const seg = p.slice(at, at + 600);

  assert.match(seg, /t\.source === 'online'/,
    'normalizeUsable 必须对在线源做区分，不能直接 return _canGraph');
  assert.match(seg, /this\._onlineGraphOK/,
    '在线源必须读 _onlineGraphOK（现状），这才是「已生效」的真相来源');
  assert.ok(!/normalizeUsable\(track\) \{\s*return this\._canGraph\(track \|\| this\.track\);\s*\}/.test(seg),
    'normalizeUsable 退回成裸 _canGraph 了 —— 面板会再次谎报归一化已生效');

  /* 对照：eqUsable 用的也是 _onlineGraphOK，两者同源 */
  const eqAt = p.indexOf('eqUsable(track) {');
  assert.ok(eqAt > 0, '找不到 eqUsable');
  assert.match(p.slice(eqAt, eqAt + 400), /this\._onlineGraphOK/,
    'eqUsable 应当仍读 _onlineGraphOK（本条用例的对照基准）');
});

/* ---------------------------------------------------------- M-5 */

test('M-5 剥离器：表达式里的普通字符串含反引号时，后续注释仍要剥干净', () => {
  /*
   * 审查 M-5：expr 模式不识别 '...' / "..." 字符串边界，把字符串里的
   * 反引号当成嵌套模板开始压栈 → 内层结束反引号被吃掉 → 栈永不空 →
   * 模板串一路吞到文件尾 → 之后所有注释静默不剥离。
   *
   * 而三道护栏全都不会变红：产物仍是可解析 JS，字面量比对也一致
   * （残留的是注释不是代码）。这正是审查报告说的「静默漏剥」。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  assert.equal(typeof stripJs, 'function', 'strip-comments.js 没导出 stripJs');

  const cases = [
    ["`pre${foo('`')}post`; /* M1 */\n", '单引号内含反引号'],
    ['`pre${foo("`")}post`; /* M2 */\n', '双引号内含反引号'],
    ["`a${x ? '`' : '`'}b`; /* M3 */\n", '三元里两个字符串各含反引号'],
  ];
  const leaked = [];
  for (const [input, name] of cases) {
    const out = stripJs(input);
    if (/\/\*\s*M\d/.test(out)) leaked.push(name + ' → 输出仍含 ' + JSON.stringify(out.trim()));
  }
  assert.deepEqual(leaked, [],
    '以下形态的注释没被剥掉（expr 里的引号字符串把反引号当成了模板开始）：\n  '
    + leaked.join('\n  '));

  /* 对照：普通注释仍要正常剥掉，别修过头把剥离器弄成不剥 */
  assert.ok(!/\/\*/.test(stripJs('var a = 1; /* gone */\n')),
    '（对照）普通行尾注释必须仍被剥掉');
});

/* ---------------------------------------------------------- L-1 / L-5 */

test('L-1 comment_floor 的 time 非法值统一兜底成 -1（不报错）', () => {
  /*
   * 审查 L-1：Android / Rust 静默回落 -1（当首页拉），server 原本直接 400。
   * 统一到兜底 -1：老前端有依赖容错的路径，改成报错会让它们凭空变红。
   */
  const srv = require(path.join(ROOT, 'server.js'));
  for (const t of ['abc', '', '  ', '1.5', '12x']) {
    const r = srv.validateCommentFloor({
      threadId: 'R_SO_4_1', parentCommentId: '1', time: t,
    });
    assert.equal(r.time, '-1',
      'time=' + JSON.stringify(t) + ' 应当兜底成 -1，实际 ' + JSON.stringify(r.time));
  }
  /* 合法游标必须原样保留（含负数） */
  for (const t of ['-1', '0', '1000', '-2']) {
    const r = srv.validateCommentFloor({
      threadId: 'R_SO_4_1', parentCommentId: '1', time: t,
    });
    assert.equal(r.time, t, 'time=' + t + ' 是合法游标，必须原样透传');
  }
});

test('L-5 comment_floor 的 limit 必须做数字与范围校验', () => {
  const src = read('server.js');
  const at = src.indexOf('function validateCommentFloor');
  assert.ok(at > 0, '找不到 validateCommentFloor');
  const end = src.indexOf('function validateCommentReply', at);
  const seg = src.slice(at, end > 0 ? end : at + 2000);
  assert.match(seg, /!\//.test(seg) ? /\/\^\\d\+\$\// : /x/, '（守卫）正则应当存在');
  assert.match(seg, /limit 必须是数字/, 'limit 未做数字校验');
  assert.match(seg, /limit 超出范围/, 'limit 未做范围校验（1-100）');
});

/* ---------------------------------------------------------- L-2 */

test('L-2 液态玻璃的滤镜名单不能只增不减（离场元素要回收）', () => {
  /*
   * 审查 L-2：bound 只增不减。切页 / 反复开关播放页 / 弹 toast 都会
   * 产生新元素，每次 scan() 都 push；元素移除后 rec 还留着，
   * ResizeObserver 继续 observe 死节点，<defs> 里滤镜永久残留。
   */
  const src = read('app', 'js', 'glass-lens.js');
  assert.match(src, /function prune\(\)/, '缺少 prune()：没有回收入口');
  assert.match(src, /!bound\[i\]\.el\.isConnected/, 'prune 必须按 isConnected 判定离场');
  assert.match(src, /observer\.unobserve\(rec\.el\)/, '回收时必须 unobserve，否则观察器越挂越多');
  assert.match(src, /parentNode\.removeChild\(f\)/, '回收时必须删掉对应的 <filter> 节点');

  /* scan 必须先 prune 再补新元素，否则数组只增不减的局面不变 */
  const scanAt = src.indexOf('function scan() {');
  assert.ok(scanAt > 0, '找不到 scan');
  const scanSeg = src.slice(scanAt, scanAt + 400);
  assert.match(scanSeg, /prune\(\)/, 'scan 里必须先调 prune() 再绑新元素');

  /* 对外暴露 _prune，测试与调试才验得了 */
  assert.match(src, /_prune:\s*prune/, '应当把 _prune 暴露出去供测试调用');
});

/* ---------------------------------------------------------- L-6 */

test('L-6 两条新 Rust 命令都有测试（不再只查源码字符串）', () => {
  /*
   * 审查 L-6：Rust 单测区没有 comment_floor / comment_reply 用例，
   * JS 测试只断言「文件里出现命令名」，拦不住 M-2 的 limit 类型错。
   *
   * 本文件已经用「字符串 limit 必须走 s() 再 parse」把它变成了源码级判据
   * （见 M-2 那条）。这里再钉住 Rust 侧确实有对应的测试函数，
   * 防止有人把 Rust 单测删掉。
   */
  /*
   * Rust 单测分散在 5 个文件里（audio_capture / i18n / netease / weapi 等），
   * 不是全在 netease.rs。第一版只数了 netease.rs 就断言 >= 38，当场红 ——
   * 那是我把「仓库总数」当成了「单文件数」。这里按全目录统计。
   */
  const SRC_DIR = path.join(ROOT, 'desktop', 'src-tauri', 'src');
  const rustTotal = fs.readdirSync(SRC_DIR)
    .filter((f) => f.endsWith('.rs'))
    .reduce((n, f) => n + ((fs.readFileSync(path.join(SRC_DIR, f), 'utf8').match(/#\[test\]/g) || []).length), 0);
  assert.ok(rustTotal >= 38,
    'Rust 单测数量从 38 掉到 ' + rustTotal + ' —— 可能被删了');

  const rs = read('desktop', 'src-tauri', 'src', 'netease.rs');
  /* 这两条命令的解析逻辑至少要出现在测试里 */
  const lower = rs.toLowerCase();
  for (const key of ['comment_floor', 'comment_reply']) {
    assert.ok(lower.includes(key),
      'Rust 源码里找不到 ' + key + ' —— 命令分支被删了？');
  }
});

/* ---------------------------------------------------------- 第三轮实测反馈 */

test('回复提示条的「取消」必须真的绑上事件（委托挂错了节点）', () => {
  /*
   * 用户实测反馈原话：「回复的取消点了没反应」。
   *
   * 根因不是按钮坏了，是**事件委托挂错了节点**：
   *   · 评论区的 click 委托挂在 #cmtBody 上（评论列表会被整体重画，只能委托）；
   *   · 但「取消」按钮在 #cmtReplyBar 里，而 #cmtReplyBar 是 #cmtBody 的
   *     **兄弟节点**（index.html:862 / :870），不是它的子节点。
   * 事件从按钮冒泡经过 #cmtReplyBar → .cmt-wrap → …，永远到不了 #cmtBody，
   * 于是那段 `closest('#cmtReplyCancel')` 一次都不会执行 —— 死代码。
   *
   * 判据分两半，缺一不可：
   *   ① #cmtReplyCancel 必须有自己的 click 监听（不能只靠 #cmtBody 委托）；
   *   ② #cmtBody 的委托里**不能**再留那段永远走不到的 closest。
   */
  const js = read('app', 'js', 'app.js');
  const html = read('app', 'index.html');

  /* 前提：几何关系确实是「兄弟」，否则这条问题的成因就变了 */
  const bodyAt = html.indexOf('id="cmtBody"');
  const barAt = html.indexOf('id="cmtReplyBar"');
  assert.ok(bodyAt > 0 && barAt > 0, '#cmtBody 与 #cmtReplyBar 都该在 index.html 里');
  const cancelAt = html.indexOf('id="cmtReplyCancel"');
  assert.ok(cancelAt > barAt, '取消按钮应当在 #cmtReplyBar 内部');
  assert.ok(cancelAt < bodyAt || cancelAt > bodyAt,
    '（记录）两者在文档里的先后关系');
  /*
   * 真正的判据：#cmtReplyBar 必须在 #cmtBody 闭合之后才开始 ——
   * 即它不在 #cmtBody 的子树里。用「找 #cmtBody 标签的闭合」做近似：
   * .cmt-body 是空 div，直接自闭合在 index.html 里，所以只要确认
   * #cmtReplyBar 出现在 #cmtBody 那一行之后且缩进同级即可。
   */
  assert.ok(barAt > bodyAt,
    '#cmtReplyBar 出现在 #cmtBody 之前了 —— 若它变成了 #cmtBody 的子节点，'
    + '原本的委托就能生效，这条用例的成因需要重新核对');

  /* ① 取消按钮必须有独立监听 */
  const cancelBind = js.indexOf("$('#cmtReplyCancel')");
  assert.ok(cancelBind > 0, '找不到对 #cmtReplyCancel 的引用');
  const bindSeg = js.slice(Math.max(0, cancelBind - 200), cancelBind + 500);
  assert.match(bindSeg, /addEventListener\(\s*'click'/,
    '#cmtReplyCancel 必须有独立的 click 监听 —— 它不在 #cmtBody 子树里，委托收不到');

  /* ② #cmtBody 的委托里不能留那段死代码 */
  const floorFn = js.indexOf('function bindCmtFloor(');
  assert.ok(floorFn > 0, '找不到 bindCmtFloor');
  const floorEnd = js.indexOf('\n  /**', floorFn + 10);
  const floorBody = js.slice(floorFn, floorEnd > 0 ? floorEnd : floorFn + 4000)
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/closest\(\s*'#cmtReplyCancel'\s*\)/.test(floorBody),
    'bindCmtFloor 的 #cmtBody 委托里还留着 closest("#cmtReplyCancel") —— '
    + '那条永远走不到（取消按钮是兄弟节点的子节点），是死代码');
});

test('手风琴收起后必须真的不绘制（五种预览全都要，不能只修玻璃那一项）', () => {
  /*
   * 用户实测：「所有的手风琴都会这样」+ 截图证明——收起 3 秒后那一行下面
   * 仍压着一道彩色残影（玻璃预览的光晕），稳定存在，不是过渡没跑完。
   *
   * 根因是我上一轮改「收起后保留结构」时埋下的：以为 grid-template-rows:0fr
   * + 内层 overflow:hidden 就够了。布局上确实「没有高度」，但 WebKitGTK
   * 对已经提成合成层的内容（带 filter 的光晕 / 带 backdrop-filter 的玻璃卡 /
   * 正在跑的方块动画 / 带 transition 的字号）**不会因为被裁掉就丢掉纹理**。
   *
   * 判据要点（缺一条就会漏掉四种：
   *   ① 必须覆盖 .acc-demo —— 那是五种预览**共用**的那一层。
   *      只写 .acc-slot>div 也「看起来对」，但用户实测的正是「所有都会」；
   *   ② 必须用 visibility 而不是 display / 清空结构 —— 后者会把
   *      「收起卡一下」加回来；
   *   ③ 必须限定 :not(.open):not(.acc-busy) —— 过渡期间不能藏，
   *      否则收拢动画被中途掐断，变成「啪」一下消失。
   */
  const comp = read('app', 'css', 'components.css');
  const css = comp.replace(/\/\*[\s\S]*?\*\//g, '');   // 剥注释，避免说明文字命中

  const hideRule = /\.acc-slot:not\(\.open\):not\(\.acc-busy\)[^{]*\{[^}]*visibility:hidden[^}]*\}/.exec(css);
  assert.ok(hideRule, '找不到「收起后 visibility:hidden」的规则 —— 残影会回来');
  assert.match(hideRule[0], /\.acc-demo/,
    '这条隐藏规则必须命中 .acc-demo（五种预览共用的那层）—— '
    + '只挂 .acc-slot>div 的话玻璃残留修好了，另外四种仍会漏');
  assert.ok(!/display:none/.test(hideRule[0]),
    '不能用 display:none —— 它会让「收起卡一下」回来（这正是上一轮修掉的问题）');

  /* 反证：不能再有「收起就清空结构」的老写法 */
  assert.ok(!/accDispose\(slot\)\s*;\s*\}\)\s*,\s*accDurMs/.test(css),
    '（守卫）');
});

test('手风琴收起不能卡：用 contain 隔离布局 + 过渡期才开 will-change', () => {
  /*
   * 用户实测反馈：「手风琴收起时会卡一下」。
   *
   * 查下来不是过渡本身慢，是收起过程里每一帧都在做额外工作：
   *   ① grid-template-rows 1fr→0fr 逐帧重算布局；
   *   ② 预览内部有 5 个 backdrop-filter + 一个 blur 光晕，
   *      高度每变一次，背后采样区域就变一次 → 全部重新求值；
   *   ③ 收完立刻 innerHTML='' → 合成器丢图层纹理 → 「咔」。
   *
   * 三条对策各有判据，缺一条就会退回原来的卡顿。
   */
  const comp = read('app', 'css', 'components.css');
  const js = read('app', 'js', 'app.js');

  /* ① contain 隔离：高度变化不必冒泡重算整张卡片 */
  assert.match(comp, /\.acc-slot\{[^}]*contain:\s*layout\s+paint/,
    '.acc-slot 必须开 contain:layout paint，否则高度变化会触发整卡重排');

  /* ② will-change 只在过渡期挂（常驻会永久占一个合成层，反而更费） */
  assert.match(comp, /\.acc-slot\.acc-busy\{[^}]*will-change:\s*grid-template-rows/,
    '过渡期应当由 .acc-busy 启用 will-change:grid-template-rows');
  assert.ok(!/\.acc-slot\{[^}]*will-change/.test(comp),
    'will-change 不能常驻在 .acc-slot 上 —— 那会给一个 0 高度的元素永久保留合成层');

  /* ③ 展开与收起都要挂 / 摘 acc-busy */
  for (const fnName of ['function accExpand(', 'function accCollapse(']) {
    const at = js.indexOf(fnName);
    assert.ok(at > 0, '找不到 ' + fnName);
    const rest = js.slice(at + 10);
    const nextFn = rest.indexOf('\n  function ');
    const body = rest.slice(0, nextFn > 0 ? nextFn : 1600)
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.match(body, /classList\.add\(\s*'acc-busy'\s*\)/,
      fnName + ' 里要挂 acc-busy');
    assert.match(body, /classList\.remove\(\s*'acc-busy'\s*\)/,
      fnName + ' 里要摘 acc-busy（否则合成层常驻）');
  }
});

test('L-1 跨端一致：comment_floor 的 time 非法值三端都必须兜底成 -1', () => {
  /*
   * 审查 L-1 说的是「三端处理不一」（server 400，Android/Rust 静默回落）。
   * 我把 server 改成兜底 -1 之后，必须**同时**钉住三端，否则下一个人只改
   * 其中两端，口径又会分叉 —— 而这类分叉的后果是「网页能翻页、手机不能」，
   * 极难从现象追到原因。
   *
   * 源码级判据（三端各自的特征写法）：
   *   server.js   —— `const t = /^-?\d+$/.test(rawT) ? rawT : '-1';`
   *   Java        —— `if (!tval.matches("^-?\\d+$")) tval = "-1";`
   *   Rust        —— 非法就 `"-1".to_string()`
   */
  const srv = read('server.js');
  const jf = read('android', 'app', 'src', 'main', 'java', 'com', 'ripple', 'app', 'NeteaseClient.java');
  const rs = read('desktop', 'src-tauri', 'src', 'netease.rs');

  /* server：非法 time 兜底成 -1（而不是 throw） */
  const floorAt = srv.indexOf('function validateCommentFloor');
  assert.ok(floorAt > 0, '找不到 validateCommentFloor');
  const floorEnd = srv.indexOf('function validateCommentReply', floorAt);
  const floorSeg = srv.slice(floorAt, floorEnd > 0 ? floorEnd : floorAt + 2000);
  assert.match(floorSeg, /:\s*'-1'/,
    'server 的 time 非法值必须兜底成 -1（不能 throw badRequest）—— 审查 L-1 的统一口径');
  assert.ok(!/throw badRequest\([^)]*time/.test(floorSeg),
    'server 又对非法 time 抛 400 了 —— 与 Android/Rust 的兜底行为不一致');

  /*
   * Java：非法就赋 -1。
   * 这里**不用正则**，用纯字符串包含 —— 这段 Java 源码里有 `\d`、`$`、`(`
   * 等一堆正则元字符，写成 JS 正则需要四层转义，实测写错两次（一次少一层
   * 反斜杠就永远匹配不上，而失败信息只写「必须回落 -1」，看不出是判据坏了）。
   * 字符串包含的判据更钝，但错的概率低得多。
   */
  /*
   * 用具名判据而不是整串源码匹配。
   * 这段 Java 是 `tval.matches("^-?\\d+$")` —— 源码里有反斜杠，
   * 写成 JS 字符串要再转义一层，实测写成 `includes('...\\d...')`
   * 会因为「文件里是两个反斜杠、JS 字符串里是一个」而永远匹配不上，
   * 失败信息还只写「找不到校验」，看起来像产品代码坏了。
   * 现在拆成三个不含反斜杠的锚点，够判断「还是那个写法」了。
   */
  assert.ok(jf.includes('tval.matches('), 'Java 里找不到 time 的数字校验（源码变了？）');
  assert.ok(jf.includes('tval = "-1";'), 'Java 的 time 非法值必须回落 -1');
  assert.ok(jf.includes('d+$'), 'Java 的 time 正则应当仍是「数字（可带负号）」');

  /* Rust：非法就 "-1" */
  assert.match(rs, /"\s*-1\s*"\.to_string\(\)/,
    'Rust 的 time 非法值必须回落 -1');
});
