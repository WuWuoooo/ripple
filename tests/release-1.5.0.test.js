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
  const body = src.slice(i, i + 2200);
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
  assert.match(body, /done\(\s*!!?\s*acao\s*\)/,
    'done 的参数必须来自 ACAO 头（写成 done(true) 就等于关掉探测）');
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
  assert.match(comp, /\.acc-slot:not\(\[hidden\]\)[^{]*\{[^}]*border-bottom/,
    '展开的预览块要有下边框，否则它和下一行之间看着断开一截');
});

test('1.5.0 设置预览：内容必须左对齐，与上面那行的标题同一条左沿', () => {
  const comp = read('app', 'css', 'components.css');
  const i = comp.indexOf('.acc-lyric-box{');
  assert.ok(i > 0, '找不到 .acc-lyric-box 的样式块');
  const body = comp.slice(i, comp.indexOf('}', i));
  /*
   * 第一版是居中的（唱片页歌词本来就居中，直觉上照做）。
   * 但放进设置页后，同一条预览里「三行歌词」居中、下面那行说明文字靠左，
   * 两者左沿实测差了 170 多像素（19 vs 195），像两个不相干的块。
   *
   * 设置页里所有内容都是左对齐的（标题、副标题、滑块），预览要跟着左对齐，
   * 才能读出「这些都属于上面那一行」。
   */
  assert.match(body, /align-items\s*:\s*flex-start/,
    '.acc-lyric-box 要左对齐（align-items:flex-start），不能居中');
  assert.doesNotMatch(body, /align-items\s*:\s*center/,
    '.acc-lyric-box 不能用 align-items:center —— 会和下面的说明文字错开');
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
  assert.match(comp, /\.acc-glass-bg\s*\{[^}]*background/, '玻璃预览的渐变背景不能一起删掉');
  assert.match(comp, /\.acc-off-tl\s*\{[^}]*background/, '偏移标尺的轨道底色不能一起删掉');
});

test('1.5.0 设置预览：点别处必须收起（捕获阶段，绕过 stopPropagation）', () => {
  const js = read('app', 'js', 'app.js');
  const i = js.indexOf('function bindAccordion(');
  assert.ok(i > 0);
  const body = js.slice(i, i + 2400);
  assert.match(body, /pointerdown/, '要用 pointerdown（立刻响应），不能用 click（等抬手）');
  assert.match(body, /,\s*true\s*\)/, '监听必须在捕获阶段注册，否则子元素的 stopPropagation 会挡住收起');
  assert.match(body, /accClose/, '缺少收起调用');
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
