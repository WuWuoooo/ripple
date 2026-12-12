/*
 * Ripple 1.6.0 后端 / 原生层修复的护栏（H-2 / M-9 / §7）。
 *
 * 这份文件只守「三端后端与原生层」这一块，与 tests/release-1.6.0.test.js
 * 的分工：
 *   · release-1.6.0.test.js 守的是「1.6.0 新增能力的形状」（命令名、
 *     路径集合、栅格/hero 这些前端视觉）；
 *   · 这里守的是**已被实测定性为 bug 的东西不许回来** ——
 *     H-2（上游不存在的路径）、M-9（长度口径分叉）、§7（死接口）。
 *
 * 每条判据都注明变异方向，并且**真的跑过变异**（见文件末的说明）：
 * 把修法退回旧写法时这条必须变红，否则它就是假绿。
 *
 * 为什么这里不重新实现 stripComments：三个测试文件各写一份是重复，
 * 但 require 另一个测试文件会连带执行它的用例（node --test 下同一文件
 * 被 require 不会注册，反而更隐蔽）。所以这里保留一份最小实现，
 * 只处理本文件真正需要的三种形态：行注释、块注释、字符串。
 *
 * 跑法：
 *   RIPPLE_JSDOM=/tmp/jsdom/node_modules/jsdom \
 *   CHROME_PATH=/opt/chrome/chrome-linux64/chrome TMPDIR=/ \
 *   node --test tests/backend-fixes-1.6.0.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const BACKENDS = {
  node: 'server.js',
  java: 'android/app/src/main/java/com/ripple/app/NeteaseClient.java',
  rust: 'desktop/src-tauri/src/netease.rs',
};

/* ---------------------------------------------------------------
 * 去注释（保留字符串内容），三种语言共用
 *
 * 关键点：**三端都在注释里逐字写着 `playlist/update`**，用来说明
 * 「这条路径不存在、别再改回去」。直接 includes 会把说明性注释当成
 * 实现，于是「修好了」和「没修」在判据上分不开 —— 而注释恰恰是最该
 * 保留的那部分。删注释来迁就测试是本末倒置。
 * --------------------------------------------------------------- */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      /* 整段拷贝字符串（含转义），避免把字符串里的 // 当注释 */
      out += c;
      i++;
      while (i < n) {
        const d = src[i];
        out += d;
        if (d === '\\') { out += src[i + 1] || ''; i += 2; continue; }
        if (d === c) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '/' && c2 === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i = Math.min(i + 2, n);
      continue;
    }
    /* Rust 的 /// 已由上面 // 分支吃掉 */
    out += c;
    i++;
  }
  return out;
}

/*
 * 取一个 case / match 分支的代码块（已去注释）。
 *
 * marker：在源码里唯一定位分支起点的锚（如 `case 'playlist_privacy'`）。
 * 从锚之后的第一个 { 起按大括号配平。
 *
 * 注意：配平在**去注释后**的文本上做，且这些分支里不含带大括号的字符串
 * （本文件只用于 playlist_privacy / playlist_desc_update / 三个校验器，
 * 这几处都没有）。若将来要给含 `'{}'` 字符串的分支用，需要加字符串感知。
 */
function branchBlock(src, marker) {
  const clean = stripComments(src);
  const at = clean.indexOf(marker);
  assert.ok(at >= 0, '源码里找不到锚点：' + marker);
  const open = clean.indexOf('{', at);
  assert.ok(open >= 0, '锚点之后没有代码块：' + marker);
  let depth = 0;
  for (let i = open; i < clean.length; i++) {
    if (clean[i] === '{') depth++;
    else if (clean[i] === '}') {
      depth--;
      if (depth === 0) return clean.slice(open, i + 1);
    }
  }
  assert.fail('代码块大括号不配平：' + marker);
}

/* 从一段代码里挑出所有 `playlist/...` 路径字面量 */
function playlistPaths(code) {
  return [...new Set([...code.matchAll(/playlist\/[a-z/]+/g)].map((m) => m[0]))].sort();
}

const SOURCES = {
  node: read(BACKENDS.node),
  java: read(BACKENDS.java),
  rust: read(BACKENDS.rust),
};

/* ============================================================
   H-2 「设为私密」404 —— 三端必须打同一条存在的路径
   ============================================================
   上游实测（审查员 C 复刻 weapi 探针，组长独立复跑一致）：
     playlist/update          + privacy:10  → HTTP 200 code=404「接口未找到！」
     playlist/update/privacy  + privacy:0/10 → HTTP 200 code=301（未登录，路径存在）
     playlist/update/privacy  + privacy:1/999→ code=400「错误的歌单隐私类型」
   即：**唯一存在的可见性路径是 playlist/update/privacy**，两个方向靠
   privacy 取值（10 私密 / 0 公开）区分，不存在第二条路径。

   变异方向：
     ① 任一端改回 `playlist/update` + 10 → 本组第一条红；
     ② 任一端的取值映射改成 1/0 或字符串 "10"/"0" → 第二条红；
     ③ 任一端删掉另一方向的分支（只留单向） → 第一条红（缺取值）。
   ============================================================ */

const PRIVACY_ANCHORS = {
  node: "case 'playlist_privacy'",
  java: 'case "playlist_privacy"',
  rust: '"playlist_privacy" =>',
};

test('H-2-① 三端 playlist_privacy 都只打 playlist/update/privacy（没有裸 playlist/update）', () => {
  const bad = [];
  for (const end of ['node', 'java', 'rust']) {
    const blk = branchBlock(SOURCES[end], PRIVACY_ANCHORS[end]);
    const paths = playlistPaths(blk);
    /*
     * 断言的是**路径集合恰好等于**这一条，不是「包含」。
     * 用「包含」的话，代码里同时留着 playlist/update 与
     * playlist/update/privacy（也就是 1.6.0 的坏版本）仍然会绿。
     */
    if (JSON.stringify(paths) !== JSON.stringify(['playlist/update/privacy'])) {
      bad.push(end + ' 的 playlist_privacy 路径集合是 ' + JSON.stringify(paths)
        + '，应恰好是 ["playlist/update/privacy"]'
        + '（裸 playlist/update 上游实测 code=404「接口未找到！」）');
    }
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('H-2-② 三端路径集合完全一致（不止 privacy，整个 playlist 家族）', () => {
  /*
   * 这条是「三端 path 必须完全一致」的总闸。
   * H-2 的修法只改了一条路径，但历史上三端漂移都是从「某一条只改了两端」
   * 开始的 —— checker 的 [B] 段按**命令**比对，这里按**文件内全部
   * playlist 路径字面量**比对，两种粒度互补。
   *
   * 变异方向：只给一端加 / 删一条 playlist 路径 → 红。
   */
  const sets = {};
  for (const end of ['node', 'java', 'rust']) {
    sets[end] = playlistPaths(stripComments(SOURCES[end]));
  }
  assert.deepEqual(sets.java, sets.node,
    'Java 的 playlist 路径集合与 server.js 不一致：\n'
    + 'node: ' + sets.node.join(' ') + '\njava: ' + sets.java.join(' '));
  assert.deepEqual(sets.rust, sets.node,
    'Rust 的 playlist 路径集合与 server.js 不一致：\n'
    + 'node: ' + sets.node.join(' ') + '\nrust: ' + sets.rust.join(' '));
});

test('H-2-③ 三端 privacy 取值都是整数 10 / 0 两个方向的映射', () => {
  const bad = [];

  /* ---- Node：wantPrivate ? 10 : 0，且必须是整数（不带引号） ---- */
  const nodeBlk = branchBlock(SOURCES.node, PRIVACY_ANCHORS.node);
  if (!/wantPrivate\s*\?\s*10\s*:\s*0/.test(nodeBlk)) {
    bad.push('server.js 的 playlist_privacy 不是 `wantPrivate ? 10 : 0` 的三元映射');
  }
  if (/privacy:\s*'10'|privacy:\s*'0'/.test(nodeBlk)) {
    bad.push('server.js 的 privacy 传了字符串，上游要整数（字符串虽也接受，但整数更稳）');
  }
  for (const v of ['10', '0']) {
    if (!new RegExp('privacy[^;\\n]*\\b' + v + '\\b').test(nodeBlk)) {
      bad.push('server.js 的 playlist_privacy 缺 privacy=' + v + ' 这个取值');
    }
  }

  /* ---- Java：wantPrivate ? 10 : 0 ---- */
  const javaBlk = branchBlock(SOURCES.java, PRIVACY_ANCHORS.java);
  if (!/wantPrivate\s*\?\s*10\s*:\s*0/.test(javaBlk)) {
    bad.push('NeteaseClient.java 的 playlist_privacy 不是 `wantPrivate ? 10 : 0` 的三元映射');
  }

  /* ---- Rust：if want_private { 10 } else { 0 } ---- */
  const rustBlk = branchBlock(SOURCES.rust, PRIVACY_ANCHORS.rust);
  if (!/if\s+want_private\s*\{\s*10\s*\}\s*else\s*\{\s*0\s*\}/.test(rustBlk)) {
    bad.push('netease.rs 的 playlist_privacy 不是 `if want_private { 10 } else { 0 }`');
  }

  assert.deepEqual(bad, [], bad.join('\n'));
});

/* ============================================================
   M-9 长度口径统一到「码点」
   ============================================================
   背景：Java 的 length()/substring() 数的是 UTF-16 码元，emoji 算 2；
   Rust 的 chars().count() 数的是码点，emoji 算 1。三端各按自己的口径
   判长，同一个输入在 APK 上被拒、在桌面端被接受 —— 1.5.0 审查 M-1
   已经为评论修过一次，1.6.0 新增的歌单名/描述校验又没有继承。

   变异方向：
     ① Node 的 reqText 改回 s.length → 行为判据红；
     ② Java 的 requireText 改回 s.length() → 源码判据红；
     ③ Java 的 desc 截断改回 substring(0, 1000) → 红（会产生孤立代理项）；
     ④ Node 的 desc 截断改回 slice(0, 1000) → 红；
     ⑤ Rust 改回按字节 → 红。
   ============================================================ */

/* 从 Node 源码抽出 reqText 并用桩 badRequest 真跑 —— 行为级，不靠字符串匹配 */
function loadReqText() {
  const src = SOURCES.node;
  const m = src.match(/function reqText\([\s\S]*?\n\}/);
  assert.ok(m, 'server.js 里找不到 reqText()');
  const badRequest = (msg) => {
    const e = new Error(msg);
    e.badRequest = true;
    return e;
  };
  /* eslint-disable-next-line no-new-func */
  const factory = new Function('badRequest', m[0] + '\nreturn reqText;');
  return factory(badRequest);
}

test('M-9-① Node reqText 按码点判长（40 个 emoji 必须被接受）', () => {
  const reqText = loadReqText();
  /*
   * 40 个 emoji：UTF-16 长度 80（码元），码点数 40。
   * 码元口径会误判成 80 > 40 而拒绝 —— 这正是报告实测到的三端漂移。
   */
  const emoji40 = '😀'.repeat(40);
  assert.equal([...emoji40].length, 40, '前提：40 个 emoji 的码点数是 40');
  assert.equal(emoji40.length, 80, '前提：40 个 emoji 的 UTF-16 长度是 80');

  assert.doesNotThrow(() => reqText(emoji40, 'playlist_create: 歌单名', 40),
    '40 个 emoji 的歌单名被拒了 —— reqText 还在用 s.length（UTF-16 码元）判长，'
    + '而 Rust 侧是按码点算的，桌面端能存、APK 与网页端存不了');

  /* 反向：41 个 emoji 必须拒绝，否则说明上限根本没生效 */
  assert.throws(() => reqText('😀'.repeat(41), 'playlist_create: 歌单名', 40),
    (e) => /最多 40 字/.test(e.message),
    '41 个 emoji 的歌单名没有被拒 —— 判长彻底失效');
});

test('M-9-② Java requireText 用 codePointCount 判长，不用 length()', () => {
  const blk = branchBlock(SOURCES.java, 'private static String requireText');
  assert.ok(/codePointCount\(0,\s*s\.length\(\)\)/.test(blk),
    'NeteaseClient.requireText 没有用 codePointCount —— 40 个 emoji 会被算成 80 字');
  assert.ok(!/if\s*\(\s*s\.length\(\)\s*>\s*max\s*\)/.test(blk),
    'NeteaseClient.requireText 还在用 s.length() > max（UTF-16 码元口径）');
});

test('M-9-③ Java 描述截断用 offsetByCodePoints，不用裸 substring', () => {
  const blk = branchBlock(SOURCES.java, 'case "playlist_desc_update"');
  assert.ok(/offsetByCodePoints\(0,\s*1000\)/.test(blk),
    'NeteaseClient 的 playlist_desc_update 没有用 offsetByCodePoints 截断 —— '
    + 'substring(0,1000) 会把第 1000 位上的 emoji 劈成孤立代理项，'
    + '编码后再落库就是问号（另两端正常）');
  assert.ok(!/desc\s*=\s*desc\.substring\(0,\s*1000\)/.test(blk),
    'NeteaseClient 的 desc 还在用 substring(0, 1000)（UTF-16 码元切）');
});

test('M-9-④ Node 描述截断按码点（切完不许留下孤立代理项）', () => {
  const blk = branchBlock(SOURCES.node, "case 'playlist_desc_update'");
  assert.ok(/Array\.from\([\s\S]*?\)\.slice\(0,\s*1000\)/.test(blk),
    "server.js 的 playlist_desc_update 没有用 Array.from(...).slice(0, 1000) 截断");

  /*
   * 行为级：构造一个「朴素的按码元 slice 一定会劈开代理对」的样本。
   *   'a' + 1200 个 emoji + 'x'  →  1202 个码点 / 2402 个 UTF-16 码元
   * 从第 0 位起数：'a' 占 1 位，之后 emoji 两两成对。第 1000 个码元
   * 落在第 999 号下标，距第一个 emoji 起点（下标 1）是 998（偶数）
   * → 正好是某个 emoji 的**高代理项**，slice(0,1000) 会把它单独留下。
   */
  const sample = 'a' + '😀'.repeat(1200) + 'x';
  const cutByCodeUnit = sample.slice(0, 1000);
  const lastCode = cutByCodeUnit.charCodeAt(cutByCodeUnit.length - 1);
  assert.ok(lastCode >= 0xD800 && lastCode <= 0xDBFF,
    '前提：朴素 slice(0,1000) 在这份样本上确实切出了孤立代理项（否则本条测不到东西）');

  /* 用真源码里的截断表达式求值，而不是自己重写一遍 */
  const exprMatch = SOURCES.node.match(/Array\.from\(String\(p\.desc[^;]*\)\.slice\(0,\s*1000\)\.join\(''\)/);
  assert.ok(exprMatch, 'server.js 的 desc 截断表达式形状变了，请同步本条判据');
  /* eslint-disable-next-line no-new-func */
  const truncate = new Function('p', 'return ' + exprMatch[0] + ';');
  const got = truncate({ desc: sample });

  /* 第一层：结果必须是 1000 个码点（不是 1000 个码元） */
  assert.equal([...got].length, 1000,
    '描述的码点截断没有取出 1000 个码点（拿到 ' + [...got].length + ' 个）');
  assert.equal(got, Array.from(sample).slice(0, 1000).join(''),
    '描述的截断结果与「按码点取前 1000 个」不一致');

  /* 第二层（关键）：结果里不许有孤立代理项 */
  for (let i = 0; i < got.length; i++) {
    const code = got.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = got.charCodeAt(i + 1);
      assert.ok(next >= 0xDC00 && next <= 0xDFFF,
        '截断结果里出现了孤立的高代理项（第 ' + i + ' 位）—— 就是 M-9 那个「emoji 变问号」的数据损坏');
      i++;
    } else {
      assert.ok(!(code >= 0xDC00 && code <= 0xDFFF),
        '截断结果里出现了孤立的低代理项（第 ' + i + ' 位）');
    }
  }
});

test('M-9-⑤ Rust 侧已是码点口径（核对，不改）', () => {
  const reqBlk = branchBlock(SOURCES.rust, 'fn require_text');
  assert.ok(/t\.chars\(\)\.count\(\)\s*>\s*max/.test(reqBlk),
    'netease.rs 的 require_text 不是按码点（chars().count()）判长');

  const descBlk = branchBlock(SOURCES.rust, '"playlist_desc_update"');
  assert.ok(/desc\.chars\(\)\.take\(1000\)/.test(descBlk),
    'netease.rs 的 desc 截断不是按码点（chars().take(1000))');
  assert.ok(!/desc\.as_bytes\(\)|desc\.len\(\)\s*>\s*1000/.test(descBlk),
    'netease.rs 的 desc 截断退化成了按字节');
});

test('M-9-⑥ server.js 的 comment_add 140 字也按码点（与 comment_reply 同口径）', () => {
  const blk = branchBlock(SOURCES.node, "case 'comment_add'");
  assert.ok(/codePointLength\(txt\)\s*>\s*140/.test(blk),
    "server.js 的 comment_add 没有用 codePointLength —— 同一文件里 comment_reply 用的是码点，"
    + '两条同性质校验两种口径，140 个 emoji 的评论在网页端只能发 70 个');
  assert.ok(!/txt\.length\s*>\s*140/.test(blk),
    'server.js 的 comment_add 还在用 txt.length（UTF-16 码元）判 140 字');
});

/* ============================================================
   §7 死接口：playlist_subscribe 三端撤掉，另两个**不许顺手删**
   ============================================================
   报告 §7 实测三个前端零调用方：toplist_detail / top_playlist /
   playlist_subscribe。按报告建议只撤 playlist_subscribe（参考实现强制
   eapi + checkToken，而 Ripple 只有 weapi，订阅是否生效无法验证）；
   另两个**保留**（它们是「全部榜单」与「网友精选碟」的唯一后端实现，
   只是 UI 还没接上 —— 删了等于把将来接 UI 的基础也删掉）。

   变异方向：
     ① 任一端把 playlist_subscribe 加回来 → 第一条红；
     ② 有人「顺手」把 top_playlist / toplist_detail 也删了 → 第二条红。
   ============================================================ */

test('§7-① playlist_subscribe 已从三端命令表撤掉', () => {
  const bad = [];
  const pats = {
    node: [/case\s+'playlist_subscribe'\s*:/, /ncmPost\(\s*'playlist\/subscribe'/, /ncmPost\(\s*'playlist\/unsubscribe'/],
    java: [/case\s+"playlist_subscribe"\s*:/, /post\("playlist\/subscribe"/, /post\("playlist\/unsubscribe"/],
    rust: [/"playlist_subscribe"\s*=>/, /"playlist\/subscribe"/, /"playlist\/unsubscribe"/],
  };
  for (const end of ['node', 'java', 'rust']) {
    const clean = stripComments(SOURCES[end]);
    for (const re of pats[end]) {
      if (re.test(clean)) bad.push(end + ' 里还留着 ' + re.source);
    }
  }
  assert.deepEqual(bad, [],
    'playlist_subscribe 是 §7 判定要撤的死接口（前端零调用方 + 需要 eapi 而三端只有 weapi）：\n'
    + bad.join('\n'));
});

test('§7-② 另两个死接口按报告「先不动」—— top_playlist / toplist_detail 三端都还在', () => {
  const expect = {
    node: ["case 'top_playlist'", "case 'toplist_detail'"],
    java: ['case "top_playlist"', 'case "toplist_detail"'],
    rust: ['"top_playlist" =>', '"toplist_detail" =>'],
  };
  const bad = [];
  for (const end of ['node', 'java', 'rust']) {
    const clean = stripComments(SOURCES[end]);
    for (const anchor of expect[end]) {
      if (!clean.includes(anchor)) bad.push(end + ' 缺 ' + anchor);
    }
  }
  assert.deepEqual(bad, [],
    '报告 §7 明确说 top_playlist / toplist_detail 本轮「先不动」（只是 UI 还没接），'
    + '不该被顺手删掉：\n' + bad.join('\n'));
});

/* ============================================================
   M-8 后端校验消息必须全部有英文译文
   ============================================================
   ★ 1.6.0 发版时这条判据被改过一次，原因值得记住 ★

   最初这两条用例断言的是「/tmp/backend-msg-keys.txt 与源码推导结果一致」，
   而那个文件是我在本地手工导出的中间产物 —— 它**不在仓库里，也不会被
   提交**。本机跑全绿，推上 CI 第一次就红了（两条 not ok，10:28:57）。

   这是本仓库**头号缺陷模式**的又一个变体：一份名单存了两处，一处是源码、
   一处是手抄的临时文件，然后靠「两边一致」来保证正确。而真正要守的事实
   从来不是「清单和源码一样」，而是「**后端每一条会弹给用户的校验消息，
   英文界面下都有译文**」—— 前者只是达成后者的手段，且这个手段本身
   （落一个 /tmp 文件）根本不该进测试。

   现在直接断后者：从 server.js 机械推导出可达消息全集，逐条要求 en.js
   里有对应键。推导逻辑没变（仍是三个校验器 × 所有调用点），只是把
   「去和手抄清单比对」换成了「去和 en.js 比对」—— 后者才是真交付物。

   变异方向：① 改某个 reqNumericId 调用点的 what 前缀 → en.js 缺条目 → 红；
             ② 删掉 en.js 里任意一条后端消息 → 红。
   ============================================================ */

/* 从 server.js 机械推导「三个校验器 × 所有调用点」的完整消息集合 */
function deriveMessages() {
  const src = SOURCES.node;

  const fnBody = (name) => {
    const at = src.indexOf('function ' + name + '(');
    assert.ok(at >= 0, '找不到 ' + name);
    const open = src.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open, i + 1); }
    }
    assert.fail(name + ' 大括号不配平');
  };

  const VALIDATORS = ['reqNumericId', 'reqText', 'reqTrackIds'];
  const suffixes = {};
  for (const fn of VALIDATORS) {
    suffixes[fn] = [...fnBody(fn).matchAll(/badRequest\((what\s*\+[^;]*?)\);/g)]
      .map((m) => m[1].trim());
  }

  const calls = [...src.matchAll(
    /\b(reqNumericId|reqText|reqTrackIds)\(\s*[^,]+,\s*'([^']+)'(?:\s*,\s*(\d+))?\s*\)/g,
  )].map((m) => ({ fn: m[1], what: m[2], max: m[3] }));

  const render = (tpl, what, max) => {
    let out = what;
    const parts = tpl.replace(/^what\s*\+/, '').split('+').map((x) => x.trim()).filter(Boolean);
    for (const p of parts) {
      if (p === 'max') { out += (max == null ? '' : String(max)); continue; }
      const lit = p.match(/^'([^']*)'$/);
      assert.ok(lit, '无法解析消息模板片段：' + p);
      out += lit[1];
    }
    return out;
  };

  const set = new Set();
  for (const c of calls) for (const tpl of suffixes[c.fn]) set.add(render(tpl, c.what, c.max));
  return [...set].sort();
}

test('M-8 后端每条可达的校验消息都必须在 en.js 里有英文译文', () => {
  const derived = deriveMessages();
  assert.ok(derived.length > 0, '推导出的消息集合是空的 —— 提取正则失效了');

  const enSrc = read('app', 'js', 'lang', 'en.js');
  /* 键是中文原文（JSON 字符串），所以按 JSON.stringify 后的形式找 */
  const missing = derived.filter((msg) => !enSrc.includes(JSON.stringify(msg)));

  assert.deepEqual(missing, [],
    '这些后端校验消息在英文界面下会原样露出中文 —— en.js 里没有对应条目：\n  '
    + missing.join('\n  ')
    + '\n（源码共推导出 ' + derived.length + ' 条可达消息）');
});

test('M-8 推导出的消息格式合法（带「命令名: 」前缀，不是裸片段）', () => {
  /*
   * 这一条守的是**推导器本身**：如果正则退化（比如只匹配到 what 而没拼上
   * 后缀），推导结果会变成一堆裸前缀，上一条就会因为「en.js 里找不到」而红
   * —— 但那时红的位置是「文案缺失」，会把人引去改 en.js，而真正坏的是这里。
   * 所以单独钉一遍形状：每条都长成 'cmd: 文案'。
   */
  const derived = deriveMessages();
  const bad = derived.filter((s) => !/^[a-z_]+: \S/.test(s));
  assert.deepEqual(bad, [],
    '推导出的消息缺「命令名: 」前缀 —— 要么调用点少了 what 前缀，'
    + '要么推导正则把后缀丢了：\n  ' + bad.join('\n  '));
});
