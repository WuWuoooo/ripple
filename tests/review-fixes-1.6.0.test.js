/*
 * 1.6.0 代码审查报告的修复护栏。
 *
 * 来源：docs/code_review_record/zh/代码审查_1.6.0.md
 * （31 条：3 blocker / 6 high / 9 medium / 10 low / 3 文档测试）。
 *
 * 这个文件与 release-1.6.0.test.js 的分工：
 *   · release-1.6.0.test.js 守的是 **1.6.0 新增能力本身**（37 条）；
 *   · 本文件守的是 **1.6.0 审查报告暴露出来的病灶** —— 每一条都对应
 *     「报告写了、当时没修」或「修了但没有被判据钉住」的具体形状。
 *
 * 三条判据原则（与整个仓库一致）：
 *   ① 不看注释：一律在 stripComments() 之后的源码上断言，否则
 *      「这条路径已下线」这种说明性注释会把判据骗过去；
 *   ② 不看字面写法：能跑真行为的就跑真行为（见 ③ 的 new Function 沙箱），
 *      因为「源码里有这几个字」证明不了「这段逻辑真的接上了」；
 *   ③ 每条都注明变异方向，把修法退回去必须变红。
 *
 * 跑法：node --test tests/review-fixes-1.6.0.test.js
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

/*
 * 去注释，用**仓库自己的词法器**（scripts/strip-comments.js 的 stripJs）。
 *
 * 为什么不用别处那份手写简化版：文件里有大量含反引号的注释（说明
 * 「开标签漏 >」「类名对不上」这类坑时必然要引用代码）。简化版把行内
 * 反引号当成模板字符串起点，会把后面一大段真代码当成字符串吞掉 ——
 * 于是判据读到的源码缺一段，写出来的断言「看着对、变异后却不变红」。
 * 本轮实测就栽在这里（H-4 第一次没变红）。
 *
 * 用构建时同一个词法器还有个额外好处：判据看到的源码 = 真正打进 APK
 * 里的那份源码，注释剥离一旦出错，这里立刻跟着出问题。
 */
const { stripJs } = require('../scripts/strip-comments.js');

function stripComments(src) {
  return stripJs(src);
}

/**
 * 从源码里按大括号配对抽出一个函数体。
 *
 * 为什么需要：本轮有几条判据必须**真跑**那段逻辑（H-1 的 findTrack、
 * H-6 的排序过滤、H-9 的字段映射），而不是断言「源码里有 xxx 字样」。
 * 后者挡不住「写了但没接到调用点上」——1.6.0 的 H-1 就是这一种：
 * findTrack 里写得好好的，只是漏登记了歌手页那两个容器。
 *
 * 支持三种写法（app.js 与 netease.js 混用）：
 *   function foo(...) { ... }
 *   async function foo(...) { ... }
 *   foo(params) { ... }      /  async _write(cmd, p, zh) { ... }   ← 对象方法
 */
function extractFn(src, name) {
  const esc = name.replace(/[$]/g, '\\$');
  const re = new RegExp(
    '(?:function\\s+' + esc + '\\s*\\('                 // function foo(
    + '|(?:async\\s+)?' + esc + '\\s*[=:]\\s*(?:async\\s*)?function\\s*\\('   // foo: function(
    + '|(?:^|[\\s,{])(?:async\\s+)?' + esc + '\\s*\\([^)]*\\)\\s*\\{)'       // foo(...) {
    , 'm');
  const m = re.exec(src);
  assert.ok(m, '在源码里找不到函数 ' + name);
  let i = src.indexOf('{', m.index + m[0].length - 1);
  assert.ok(i >= 0, name + ' 的函数体大括号没找到');
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

/* ============================================================
   H-1 [blocker] 歌手页的歌行点击必须有反应
   ============================================================
   报告实测：歌手页「热门 / 全部歌曲」两个 tab 的歌行点了没有任何反应。
   根因是 findTrack() 的**手工维护名单**漏了歌手页自己的 _arCur.hot /
   _arCur.songs —— 查找链返回 null，点击处理器的空值早退把点击静默吃掉了。

   变异方向：
     · 删掉 findTrack 里的 _arCur 两行 → 本组 ①② 都红；
     · 删掉 document 委派里的 #arList 分支 → ③ 红（上下文会退化成整库）。
   ============================================================ */

test('H-1① findTrack 的查找链登记了歌手页的 hot / songs', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'findTrack');
  assert.ok(/_arCur\s*&&\s*_arCur\.hot/.test(body),
    'findTrack 没有登记 _arCur.hot —— 歌手页「热门」tab 的歌行点下去会返回 null，'
    + '点击处理器直接 return，用户看到的是「点了没反应」。');
  assert.ok(/_arCur\s*&&\s*_arCur\.songs/.test(body),
    'findTrack 没有登记 _arCur.songs —— 歌手页「全部歌曲」tab 同样点不动。');
});

test('H-1② findTrack 能找到只活在歌手页里的曲目（真跑）', () => {
  /*
   * 行为级判据：把 findTrack 抽出来真跑一遍。
   * 只 grep 「源码里有 _arCur.hot」证明不了它能被调用到（这正是 H-1 的形状）。
   */
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'findTrack');
  const sandbox = {
    Store: { byId: () => null, cached: () => [] },
    App: {},
    Player: { queue: [] },
    _arCur: { hot: [{ id: 'hot-1', title: '热门曲' }], songs: [{ id: 'song-1', title: '全部曲' }] },
  };
  const fn = new Function(
    'Store', 'App', 'Player', '_arCur',
    'return (function findTrack(id) ' + body + ')(arguments[4])'
  );
  assert.equal(fn(sandbox.Store, sandbox.App, sandbox.Player, sandbox._arCur, 'hot-1').title, '热门曲',
    'findTrack 在歌手页的 hot 列表里找不到 id=hot-1 —— 该 tab 的歌行会点不动。');
  assert.equal(fn(sandbox.Store, sandbox.App, sandbox.Player, sandbox._arCur, 'song-1').title, '全部曲',
    'findTrack 在歌手页的 songs 列表里找不到 id=song-1。');
});

test('H-1③ 歌手页的歌行点击走自己的播放上下文（不是整份曲库）', () => {
  const app = stripComments(read('app/js/app.js'));
  assert.ok(/closest\(['"]#arList['"]\)/.test(app),
    'document 级 [data-id] 委派里没有 #arList 分支 —— 歌手页点歌时播放上下文'
    + '会退化成 Store.all()（整份曲库），「播放热门」建立的队列会被摧毁。');
  /* 播放上下文必须来自歌手页自己的列表，且与 renderArTab 取列表的口径一致 */
  const helper = extractFn(app, 'arPlayingList');
  assert.ok(/d\.hot/.test(helper) && /d\.songs/.test(helper),
    'arPlayingList() 必须同时考虑 hot 与 songs（与 renderArTab 的 fallback 口径一致）。');
  const render = extractFn(app, 'renderArTab');
  assert.ok(/d\.hot\.length\s*\?\s*d\.hot\s*:\s*d\.songs/.test(render),
    'renderArTab 的热门 tab 用的是「hot 非空则 hot，否则 songs」的兜底 —— '
    + 'arPlayingList() 必须同口径，否则用户看到的列表与实际队列不是同一份。');
});

/* ============================================================
   H-4 [high] hero 的自动轮播必须有唯一启动点，且挂在「状态变了」上
   ============================================================
   报告实测：三张卡与三个圆点都在，但 7 秒定时器调度次数 = 0。
   根因：startHeroAuto() 只在 boot（那时只有 1 张卡，函数第 3 行直接 return）、
   拖动松手、点圆点时被调；真正让卡片变多的 renderHeroTrack() 没调它。

   变异方向：删掉 renderHeroTrack() 末尾的 startHeroAuto() → 本条红。
   ============================================================ */

test('H-4 hero 自动轮播的启动点挂在 renderHeroTrack 上', () => {
  const app = stripComments(read('app/js/app.js'));
  const render = extractFn(app, 'renderHeroTrack');
  /*
   * 判据必须锚在「轨道重建之后」那一次调用，不能只判「函数体里出现过」。
   * renderHeroTrack 里有两处 startHeroAuto()：单卡早退分支一处（停表）、
   * 末尾一处（多卡时启表）。只判「出现过」的话，把末尾那行删掉、
   * 只留单卡分支那行，判据仍然绿 —— 而那正是真实缺陷的形状。
   */
  /*
   * 必须取**最后一段**：函数里有两处 dots.innerHTML（单卡分支写空串、
   * 正常分支写圆点）。取 [1] 会落在单卡分支与正常分支之间 ——
   * 那里正好有单卡分支自己的 startHeroAuto，于是删掉末尾那行判据仍然绿。
   */
  const parts = render.split(/dots\.innerHTML\s*=/);
  assert.ok(parts.length >= 3, 'renderHeroTrack 里找不到圆点重建（dots.innerHTML）—— 结构变了？请复核这条判据');
  const afterTrack = parts[parts.length - 1];
  assert.ok(/startHeroAuto\s*\(\s*\)/.test(afterTrack),
    'renderHeroTrack() 在重建轨道与圆点之后没有调用 startHeroAuto() —— '
    + '卡片数据回来、圆点画出来之后定时器仍然不会被创建，hero 永远不会自己翻页。'
    + '注意：只保留单卡早退分支里那一次调用是不够的，它只在「只剩一张」时执行。');
  /*
   * 反证：单卡分支也要走到 startHeroAuto()（好让「关掉到只剩一张」时停表），
   * 而不是只在多卡分支里调。
   */
  const single = render.match(/keys\.length\s*<=\s*1[\s\S]{0,600}?return/);
  assert.ok(single, 'renderHeroTrack 里找不到单卡早退分支（结构变了？请复核这条判据）');
  assert.ok(/startHeroAuto\s*\(\s*\)/.test(single),
    '单卡早退分支没有调 startHeroAuto() —— 用户在设置里关掉卡片到只剩一张时，'
    + '定时器会继续空转着去翻一张卡。');
});

/* ============================================================
   H-5 [high] 首页卡片开关打开后必须立刻出现（缓存短路条件）
   ============================================================
   报告实测：短路条件写的是「任意一张卡有数据就短路」，而填充只填当时开着的那张，
   于是「雷达开 / 放松关」加载过的用户再打开放松开关时，新卡最长 10 分钟不出现。

   变异方向：把 ready 判据退回「放松或雷达任一非空」→ 本条红。
   ============================================================ */

test('H-5 hero 缓存短路要求「当前启用的卡都有数据」', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'loadHeroCards');
  assert.ok(!/\(\s*App\._heroRelax\s*\|\|\s*App\._heroRadar\s*\)/.test(body),
    'loadHeroCards 的短路条件又退回成「任意一张卡有数据」了 —— '
    + '这会让「刚打开的卡片」被上一次的缓存短路挡住，最长 10 分钟不出现。');
  assert.ok(/needRelax/.test(body) && /needRadar/.test(body),
    'loadHeroCards 没有按「启用与否」逐张判数据是否就绪。');
  /* 缓存分支也要重建轨道（即 M-3：两条路径行为必须一致） */
  const cacheBranch = body.match(/if\s*\(\s*ready[\s\S]{0,400}?return;/);
  assert.ok(cacheBranch, 'loadHeroCards 里找不到缓存命中分支');
  assert.ok(/renderHeroTrack\s*\(\s*\)/.test(cacheBranch),
    '缓存命中分支没有调 renderHeroTrack() —— 与网络分支行为不一致，'
    + '只靠调用方「恰好也调了」兜住。');
});

/* ============================================================
   H-6 [high] 歌单排序只提交自己创建的歌单
   ============================================================
   报告实测：上游 playlist/order/update 只接受本人创建歌单的全量 id，
   混入「收藏的别人歌单」会失败 —— 而 App._myPl 是两者的全集。

   变异方向：把 filter 去掉（退回 .slice()）→ ①② 都红。
   ============================================================ */

test('H-6① 歌单对象带 subscribed 标记（展示文案不能当判据）', () => {
  const nd = stripComments(read('app/js/netease.js'));
  const body = extractFn(nd, 'mapPlaylist');
  assert.ok(/subscribed\s*:\s*!!?\s*p\.subscribed/.test(body),
    'mapPlaylist 没有映射 subscribed —— 排序时无法区分「我创建的」与「我收藏的」，'
    + '提交给上游必然失败。注意不能用 kind（那是会被翻译的展示文案）。');
  /* 判据必须是布尔，不是文案：退化成 kind 那种字符串就挡不住翻译 */
  assert.ok(!/subscribed\s*:\s*p\.subscribed\s*\?\s*['"]/.test(body),
    'subscribed 被映射成了展示文案（如「收藏」）而不是布尔 —— '
    + 'kind 会被 i18n 翻译，拿它当判据在英文界面就失效。');
});

test('H-6② manageReorder 的显示与提交都用过滤后的自建歌单', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'manageReorder');
  assert.ok(/filter\(\s*\(?p\)?\s*=>\s*!\s*p\.subscribed\s*\)/.test(body),
    'manageReorder 没有过滤掉 subscribed 的歌单 —— 收藏的别人歌单会被一起提交给'
    + 'playlist/order/update，上游只接受本人创建歌单的全量 id，保存必然失败。');
  /* 面板显示与提交必须是同一份 list（不能只过滤提交、面板仍显示收藏歌单） */
  assert.ok(/rows\s*=\s*\(\)\s*=>\s*list\.map/.test(body),
    'manageReorder 的面板渲染（rows）没有用过滤后的 list —— '
    + '用户会看到收藏歌单列在面板里，保存后它却不动。');
});

/* ============================================================
   H-7 [high] 歌手页副行的单位词必须走 TT()
   ============================================================ */

test('H-7 歌手页副行用 TT() 拼单位词，没有裸拼中文', () => {
  const app = stripComments(read('app/js/app.js'));
  assert.ok(!/d\.info\.albumSize\s*\+\s*['"]\s*张专辑['"]/.test(app),
    '歌手页副行又变成裸拼「张专辑」了 —— 英文界面会永远显示「123 张专辑 · 456 首歌」。'
    + '正确写法是 TT(\'{n} 张专辑\', {n: ...})，搜索页歌手卡（arCardHTML）早就是这个写法。');
  assert.ok(!/d\.info\.musicSize\s*\+\s*['"]\s*首歌['"]/.test(app),
    '歌手页副行又变成裸拼「首歌」了。');
  assert.ok(/TT\(\s*['"]\{n\} 张专辑['"]/.test(app) && /TT\(\s*['"]\{n\} 首歌['"]/.test(app),
    'app.js 里找不到 TT(\'{n} 张专辑\') / TT(\'{n} 首歌\') —— 这两条模板 en.js 里已有，直接可用。');
});

/* ============================================================
   H-8 [high] JS 里用的 class 名必须在 CSS 里真实存在
   ============================================================
   报告实测：heroSnapTo 加的是 .no-transition，而 CSS 里只有 .hero-track.dragging
   —— 「瞬时定位」实际一直在播过渡动画。

   变异方向：把 classList.add('dragging') 改回 'no-transition' → 本条红。
   ============================================================ */

test('H-8 heroSnapTo 的瞬时定位类名在 CSS 里存在', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'heroSnapTo');
  const added = [...body.matchAll(/classList\.add\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert.ok(added.length, 'heroSnapTo 里没有 classList.add —— 结构变了？请复核这条判据');
  const css = [
    read('app/css/base.css'),
    read('app/css/components.css'),
    read('app/css/layouts.css'),
    read('app/css/responsive.css'),
  ].join('\n');
  for (const cls of added) {
    assert.ok(css.includes('.' + cls),
      'heroSnapTo 用的 class「' + cls + '」在 app/css/ 下不存在 —— '
      + 'classList 加了也没用，「瞬时定位」会退化成播过渡动画'
      + '（首屏圆点与视觉位置不同步、设置里关卡片时轨道会「飘」一下）。');
  }
});

/* ============================================================
   H-9 [high] 「改描述」读的字段必须真实存在
   ============================================================
   报告实测：Netease.playlist() 映射出的是 desc（还截断到 200 字），
   而 manageDesc 读 cur.description → 恒 undefined → 弹窗初值永远空，
   而且用户直接点保存会用空串覆盖上游已有描述。

   变异方向：删掉 netease.js 的 description 字段 → ①② 都红。
   ============================================================ */

test('H-9① 歌单对象同时有 desc（截断）与 description（完整）', () => {
  const nd = stripComments(read('app/js/netease.js'));
  const body = extractFn(nd, 'playlist');
  assert.ok(/description\s*:/.test(body),
    'Netease.playlist() 没有映射 description —— 管理面板的 cur.description 恒为 undefined，'
    + '弹窗初值永远是空串，用户直接保存会用空串覆盖上游已有描述。');
  assert.ok(/desc\s*:/.test(body),
    'Netease.playlist() 的 desc 字段没了 —— 它是副行展示用的（截断 200 字），不能删。');
  /* 两个字段职责不同：desc 必须仍是截断的，description 必须不截断 */
  assert.ok(/desc\s*:\s*\(?\s*pl\.description[^\n]*slice\(\s*0\s*,\s*200\s*\)/.test(body),
    'desc 不再是「pl.description 截断到 200 字」的那一份了 —— '
    + '副行展示（截断）与编辑面板（完整）必须用两个字段，'
    + '把 desc 直接改成完整的会让副行塞进 1000 字简介，'
    + '把编辑面板改成读 desc 则会截断覆盖上游。');
});

test('H-9② manageDesc 读 description、写回时按码点截断', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'manageDesc');
  assert.ok(/cur\.description/.test(body),
    'manageDesc 没有读 cur.description —— 读 cur.desc 会把 200 字以外的原文'
    + '截断覆盖上游（比原来的空串覆盖好一点，但仍然是数据损坏）。');
  assert.ok(/Array\.from\(/.test(body),
    'manageDesc 的截断没有走 Array.from —— 用 String#slice 会劈开 emoji 的代理对，'
    + '编码成 UTF-8 后变成问号（与后端三端的码点口径不一致）。');
});

/* ============================================================
   M-1 [medium] 歌单管理必须有「移出歌曲」入口
   ============================================================ */

test('M-1 歌单管理面板有「移出歌曲」，且真的调了 del', () => {
  const app = stripComments(read('app/js/app.js'));
  assert.ok(/\[\s*['"]removetracks['"]\s*,/.test(app),
    'showPlaylistManage 的 actions 里没有 removetracks —— CHANGELOG 声称的'
    + '「八个动作」实际只成立七个，而 API 层与三端后端早就支持 op=del。');
  const body = extractFn(app, 'manageRemoveTracks');
  assert.ok(/mutatePlaylistTracks\(\s*pid\s*,\s*['"]del['"]/.test(body),
    'manageRemoveTracks 没有调 mutatePlaylistTracks(pid, \'del\', ...)。');
});

/* ============================================================
   M-2 [medium] 三个自建面板必须登记进模态栈
   ============================================================
   报告实测：APK 上开这三个面板按返回键 → 不关面板，而是走「再按一次退出」，
   再按一次直接退出 App，而 await 的 Promise 永远不 resolve。
   ============================================================ */

test('M-2 三个自建 overlay 都登记进 _modalStack', () => {
  const app = stripComments(read('app/js/app.js'));
  assert.ok(/function registerOverlay\s*\(/.test(app),
    '没有 registerOverlay() —— 自建 overlay 无处登记模态栈，返回键会穿透到「再按一次退出」。');
  for (const fn of ['plManageSheet', 'manageReorder', 'pickTracks']) {
    const body = extractFn(app, fn);
    assert.ok(/registerOverlay\s*\(/.test(body),
      fn + ' 没有调 registerOverlay() —— 该面板开着时按系统返回键会把 App 退掉，'
      + '而面板还挂在屏幕上。');
  }
});

/* ============================================================
   M-5 [medium] 分类页不再发那个「拉回来从不使用」的请求
   ============================================================ */

test('M-5 loadCatChips 不再拉热门分类（那个数据全文无读取）', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'loadCatChips');
  assert.ok(!/playlistHotTags/.test(body),
    'loadCatChips 又在拉 playlistHotTags 了 —— 它的结果以前存进一个模块级变量，'
    + '而那个变量全仓只写不读，等于每进一次分类页白发一个请求。');
  /*
   * 注意：曲库入口条自己有 App._catHotCache / _catHotAt（那是**在用**的，
   * 见 renderHomeCategoryChips 的 30 分钟缓存），不能一起判掉。
   * 这里只判分类页那份死变量。
   */
  assert.ok(!/^\s*(?:let|var|const)\s+_catHot\s*=/m.test(app),
    'app.js 里还有分类页那份 _catHot 死变量 —— 曲库入口条用的是 App._catHotCache，'
    + '两者是不同字段，不要混淆。');
});

/* ============================================================
   M-6 [medium] 评论的模板必须只有一份
   ============================================================
   报告实测：首屏 line() 有点赞/回复/楼层，loadMoreComments 的 line() 没有 ——
   第 2 页起的评论只能看不能用。
   ============================================================ */

test('M-6 首屏与「加载更多」共用同一个评论模板', () => {
  const app = stripComments(read('app/js/app.js'));
  assert.ok(/function cmtLineHTML\s*\(/.test(app),
    '没有 cmtLineHTML() —— 评论模板又分裂成两份了。');
  const more = extractFn(app, 'loadMoreComments');
  assert.ok(/cmtLineHTML/.test(more),
    'loadMoreComments 没有用 cmtLineHTML —— 「加载更多」出来的第 2 页起评论'
    + '会再次变成只能看、不能赞、不能回复、不能看楼层。');
  /* 简化版模板的特征：没有 data-cid / 点赞按钮的 .cmt 行 */
  assert.ok(!/<div class="cmt">\s*\n?\s*<div class="ava">/.test(app),
    'app.js 里又出现了一份没有 data-cid 的简化评论模板。');
});

/* ============================================================
   M-7 [medium] 歌手页的「六路全空」结果不许写进无 TTL 的缓存
   ============================================================ */

test('M-7 loadArtist 不把试探性失败写进缓存', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'loadArtist');
  assert.ok(/allEmpty/.test(body) || /!d\.hot\.length\s*&&\s*!d\.songs\.length/.test(body),
    'loadArtist 没有「全空则不写缓存」的判据 —— 离线时打一次歌手页，'
    + '空对象会被钉进没有 TTL 的 Map，本会话再进这位歌手永远是空态。');
  /* 缓存命中也要能识别空快照并重拉 */
  assert.ok(/_arCache\.delete\(/.test(body),
    'loadArtist 命中缓存时没有对「空快照」作废重拉 —— 升级前已经落进 Map 的'
    + '空对象仍然修不好（读取侧必须兜一层）。');
});

/* ============================================================
   M-9 / H-2 / M-8 由 tests/backend-fixes-1.6.0.test.js 覆盖
   （三端后端修复需要逐端核对 path 与计数口径，独立成文件更清楚）
   ============================================================ */

test('L-6/L-7 写操作的错误不再把上游开发者措辞甩给用户', () => {
  const nd = stripComments(read('app/js/netease.js'));
  const body = extractFn(nd, '_write');
  assert.ok(!(/\/\s*301\|250\|401\s*\//.test(body)),
    '_write 又用 /301|250|401/ 正则匹配错误消息了 —— 它会命中任何含这几个'
    + '子串的消息（如「参数错误 40123」），把普通错误误判成「需要登录」。');
  assert.ok(/err\.detail\s*=/.test(body),
    '_write 没有把上游 message 收进 err.detail —— 现在会把「接口未找到！」'
    + '这类开发者措辞直接显示给用户，而且英文界面必然是中文。');
});

/* ============================================================
   L-3 [low] hero 的「快速轻扫也算翻页」必须真的实现（不只是注释承诺）
   ============================================================
   报告实测：onUp 的判据只看位移阈值，注释却写着「快速轻扫也算翻页」，
   _hero.startT / _hero.moved 除了赋值没有任何读取点（死状态）。

   变异方向：删掉 flick 判据那一支 → 本条红。
   ============================================================ */

test('L-3 hero 快速轻扫真的会翻页（判据读得到手势时长）', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'bindHeroRotator');
  assert.ok(/_hero\.startT/.test(body),
    'bindHeroRotator 里没有读 _hero.startT —— 手势时长没被用上，'
    + '「快速轻扫也算翻页」就只是注释里的一句承诺。');
  assert.ok(/flick/.test(body) && /Date\.now\(\)\s*-\s*_hero\.startT/.test(body),
    'onUp 里没有基于手势时长的 flick 判据 —— 飞快一甩会因为没到 22% 位移阈值'
    + '被判成「没动」，回弹原位。');
});

/* ============================================================
   M-8 [medium] 后端参数校验消息必须有英文译文
   ============================================================
   报告实测：server.js 1.6.0 新增的这批校验消息会以 e.message 原样进
   前端 toast 副标题，而 toast 只 esc 不翻译 → 英文界面中英混排：
     「Couldn't rename」+「playlist_name_update: 歌单名 必须是数字」

   变异方向：删掉 en.js 里任一条完整消息 → 本条红。
   ============================================================ */

test('M-8 后端校验消息在 en.js 里都有完整译文', () => {
  const server = stripComments(read('server.js'));
  const en = read('app/js/lang/en.js');

  /*
   * 两类消息都要覆盖，缺一类就会漏：
   *   ① 纯字面量：badRequest('song_detail: ids 不能为空')
   *   ② 变量拼装：reqText(v, 'playlist_create: 歌单名', 40) 内部抛
   *      what + ' 不能为空' / what + ' 最多 40 字' ——
   *      用户看到的是**拼好的完整串**，只补 ① 的话英文界面照样混排。
   *
   * ② 的展开必须逐个 validator 分开做：MaxIDs 之类变量的 what 与后缀
   * 不能交叉相乘（第一版就是因为交叉相乘拼出了「必须是数字 必须是数字」）。
   */
  const msgs = new Set();

  /* ① 纯字面量 */
  for (const m of server.matchAll(/badRequest\(\s*'([^']*)'\s*\)/g)) {
    if (/[\u4e00-\u9fff]/.test(m[1])) msgs.add(m[1]);
  }

  /* ② reqText / reqNumericId / reqTrackIds 的 what × 各自的后缀 */
  const SUFFIX = {
    reqNumericId: [' 必须是数字'],
    reqText: [' 不能为空', ' 最多 '],
    reqTrackIds: [' 不能为空', ' 里有不合法的歌曲 id', ' 一次最多 1000 首'],
  };
  for (const [fn, suffixes] of Object.entries(SUFFIX)) {
    const re = new RegExp(fn + "\\([^,]+,\\s*'([^']*[\\u4e00-\\u9fff][^']*)'", 'g');
    for (const m of server.matchAll(re)) {
      const what = m[1];
      for (const suf of suffixes) {
        /* 「最多 」要补上实际数字：call site 的第三参 */
        if (suf === ' 最多 ') {
          const full = server.match(new RegExp(fn + "\\([^,]+,\\s*'" + what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'\\s*,\\s*(\\d+)"));
          if (full) msgs.add(what + ' 最多 ' + full[1] + ' 字');
          else msgs.add(what + ' 最多 ');
        } else {
          msgs.add(what + suf);
        }
      }
    }
  }

  assert.ok(msgs.size >= 20, '从 server.js 里只抽到 ' + msgs.size + ' 条中文校验消息 —— 提取方式可能失效了');
  const missing = [...msgs].filter((k) => !en.includes('"' + k + '":'));
  assert.deepEqual(missing, [],
    '以下后端消息在 en.js 里没有译文 —— 英文界面会在 toast 副标题里显示中文'
    + '（toast 对 e.message 走 TT()，词典里没有就原样输出）：\n  '
    + missing.join('\n  '));
});

test('M-8-附带 toast 的副标题会走 TT()，但远程数据不翻', () => {
  const app = stripComments(read('app/js/app.js'));
  const body = extractFn(app, 'toast');
  assert.ok(/TT\(desc\)/.test(body),
    'toast 没有对 desc 做 TT() —— en.js 里补齐的后端消息永远用不上，'
    + '英文界面仍然是中英混排。');
  assert.ok(/!descIsData/.test(body),
    'toast 的 TT() 没有排除 descIsData —— 远程数据（歌名 / 上游原文 / '
    + '用户输入回显）会被当界面词翻译，那正是本仓库复发过 5 次的老 bug。');
});
