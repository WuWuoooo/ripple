/*
 * Ripple 1.6.0 的回归测试。
 *
 * 这一版的性质与 1.5.5 不同：1.5.5 六条全是「代码看着对、视觉不对」，
 * 而 1.6.0 是**新增能力**（歌手页 / 歌单管理 / 歌单分类 / 首页轮播）
 * 加**两条已经失效的接口**。所以判据也分两类：
 *
 *   · 「三端必须一致」—— 新增的 18 条命令名与上游路径（见下面 NEW_CMDS 的注），
 *     任何一端漏一条，checker 的 [B] 段会红；这里再加一层针对性断言，
 *     让失败信息直接说清楚是哪个命令、哪一端。
 *   · 「已经发生的回归」—— 热搜与 VIP 两条失效接口（①②），
 *     它们的判据不是「代码里写了新路径」，而是**旧路径必须彻底消失**：
 *     留着旧路径等于留着一条静默失败的通路。
 *   · 「行为」—— owned 判据（③）、删除只弹一次确认（④）、
 *     hero 卡片集合随设置变化（⑤⑥）、歌手名可点（⑦）、
 *     轮播位移计算（⑧）、分类入口条随数据显隐（⑨）。
 *   · 「参数校验三端同强度」——（⑩⑪⑫）。
 *
 * 每条都注明变异方向：把修法退回去，这条必须变红。
 *
 * 跑法：node --test tests/release-1.6.0.test.js
 *       （全量：RIPPLE_JSDOM=... CHROME_PATH=... TMPDIR=/ bash tests/run.sh）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

/* ============================================================
   ① 已失效的接口：旧路径必须彻底消失
   ============================================================
   这两条不是「改了个新路径就行」—— 旧路径**必须一个都不剩**。

   变异方向：把任一端改回 search/hot/detail 或 vip/info/v2，本条立刻红。
   为什么值得一条独立护栏：这两条接口失效时**不会报错**。
   热搜那端前端有 try/catch，VIP 那端 was 被外层 catch 吞掉 ——
   界面上只是「没有热搜」「没有徽章」，没有任何人会觉得是接口没了。
   ============================================================ */

const BACKENDS = {
  node: 'server.js',
  java: 'android/app/src/main/java/com/ripple/app/NeteaseClient.java',
  rust: 'desktop/src-tauri/src/netease.rs',
};

/*
 * 去注释（保留字符串内容）。
 *
 * 为什么必须去：三端都留着「这条路径已下线」的说明性注释，
 * 里面**逐字写着旧路径**。直接 includes 旧路径会把注释也当成实现，
 * 于是「修好了」和「没修」在判据上分不开 —— 而注释恰恰是最该保留的，
 * 删注释来迁就测试是本末倒置。
 *
 * 与 scripts/check-manifest-consistency.js 的 stripComments 同一思路：
 * 遇到引号就整段拷贝（不误伤字符串里的 //），遇到 // 跳到行尾、
 * 遇到 block comment 跳到闭合。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out += c;
      i++;
      while (i < n) {
        const d = src[i];
        out += d;
        if (d === '\\') { out += src[i + 1] === undefined ? '' : src[i + 1]; i += 2; continue; }
        i++;
        if (d === q) break;
      }
      continue;
    }
    if (c === '/' && c2 === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

test('① 热搜：三端都不许再打已下线的 search/hot/detail', () => {
  for (const [name, rel] of Object.entries(BACKENDS)) {
    const src = stripComments(read(rel));
    assert.ok(!src.includes('search/hot/detail'),
      `${name} 端还在打 search/hot/detail —— 该路径实测返回 404「接口未找到」，`
      + '界面上表现为「热搜永远是空的」，且不会报错。');
    assert.ok(src.includes('hotsearchlist/get'),
      `${name} 端没有打 hotsearchlist/get —— 这是参考实现（NeteaseCloudMusicApi '
      + '4.34.1 的 module/search_hot_detail.js）里的正确路径，实测匿名可读。`);
  }
});

test('② VIP：三端都不许再打已下线的 vip/info/v2', () => {
  for (const [name, rel] of Object.entries(BACKENDS)) {
    const src = stripComments(read(rel));
    assert.ok(!src.includes('vip/info/v2'),
      `${name} 端还在打 vip/info/v2 —— 该路径实测 404。`
      + '它挂在 status() 的串发里，失败会被外层 catch 吞掉，'
      + '症状是「用户资料里的 VIP 徽章 / 等级 / 到期时间永远为空」。');
    assert.ok(src.includes('music-vip-membership/client/vip/info'),
      `${name} 端没有打 music-vip-membership/client/vip/info`
      + '（参考实现 module/vip_info_v2.js 的路径，实测匿名回 301 = 存在但要登录）。');
  }
});

test('②-附带：VIP 失败不许把整个 _extra 拖死', () => {
  /*
   * 三条串发（vip / level / like）里，只有一条失败不该让另外两条也拿不到。
   *
   * Rust 侧本来就是各自 `if let Ok`，所以这条针对 Node 与 Java：
   * Node 的 status() 是一个 try 包住三行 —— 第一条抛错后面两条全跳过；
   * Java 同理。这一版没改这个结构（改动风险大于收益），但至少保证
   * 现在打的是**存在的那条路径**，所以正常情况下不会再抛。
   * 这个测试的存在意义是：以后若有人把三条改成串行依赖，这里要能提醒他。
   */
  const nodeSrc = read('server.js');
  const m = nodeSrc.match(/case 'status':[\s\S]{0,1200}/);
  assert.ok(m, 'server.js 里找不到 status 命令');
  assert.ok(/vip/.test(m[0]) && /level/.test(m[0]) && /like/.test(m[0]),
    'status 的串发里应同时出现 vip / level / like 三项');
});

/* ============================================================
   ③ 歌单管理的权限判据：owned 必须来自 creator，不能来自错误码
   ============================================================
   上游对「改别人的歌单」与「没登录」返回同一个 301，两者从响应上分不开。
   所以权限只能事先算：creator.userId === 我的 uid。

   变异方向：把 owned 改成「点击后再看错误码」或「恒为 true」，
   本条会红 —— 后者会让所有人的歌单都出现「管理」按钮，点了必然失败。
   ============================================================ */

test('③ 歌单管理按钮只对自己的歌单显示（owned 由 creator 判定）', () => {
  const app = stripComments(read('app/js/app.js'));

  /* playlistIsOwned 必须比较 creatorId 与当前 uid */
  assert.ok(/function playlistIsOwned/.test(app),
    '缺少 playlistIsOwned() —— 权限判据没有单一来源');
  const fn = app.match(/function playlistIsOwned[\s\S]*?\n  \}/)[0];
  assert.ok(/creatorId/.test(fn),
    'playlistIsOwned 里没有读 creatorId —— 只能靠 creator 对象的 userId 不够稳'
    + '（playlist() 映射后 creator 是昵称字符串，读它的 userId 会得到 undefined）');
  assert.ok(/Netease\._uid|_profile/.test(fn),
    'playlistIsOwned 里没有取当前登录用户的 uid —— 无从比较');

  /*
   * creator 在 playlist() 映射后是**昵称字符串**，只有在原始形态下才是对象。
   * 所以若代码要读 creator.userId，必须先判 `typeof ... === 'object'` ——
   * 少了这层判断，对着自己的歌单也会判成「不是我的」，管理按钮永远不显示。
   *
   * （不能简单地禁用 pl.creator.userId：兼容原始形态时它是对的。
   *  这条判据要的是「读之前先确认它真是对象」。）
   */
  const readsCreatorObj = /pl\.creator\.userId|creator\s*&&\s*typeof\s+pl\.creator\s*===\s*'object'/.test(fn);
  if (readsCreatorObj) {
    assert.ok(/typeof\s+pl\.creator\s*===\s*'object'|typeof c\s*===\s*'object'/.test(fn),
      'playlistIsOwned 读了 creator.userId 却没有先判 typeof === \'object\' —— '
      + 'playlist() 映射后 creator 是昵称字符串，对着自己的歌单也会判成「不是我的」');
  }
  /* creatorId（映射后的数字）必须优先 */
  assert.ok(/pl\.creatorId/.test(fn),
    'playlistIsOwned 没有优先读 creatorId（映射后的数字）—— 那是唯一稳定的来源');

  /*
   * 管理入口必须受 owned 控制 —— 而且 owned **必须真的从 _plCurrent 取**。
   *
   * 只检查 `btn.hidden = !owned` 是不够的：把 owned 硬写成 true，
   * 那一行原样存在，判据照样绿（本条实测过这个漏洞，见下面的变异记录）。
   * 所以这里同时钉住赋值来源。
   *
   * 变异方向：把 `const owned = !!(App._plCurrent && App._plCurrent.owned)`
   * 改成 `const owned = true` → 本条红（已实测）。
   */
  const sync = app.match(/function syncPlManageBtn[\s\S]*?\n  \}/);
  assert.ok(sync, '找不到 syncPlManageBtn()');
  assert.ok(/btn\.hidden\s*=\s*!owned/.test(sync[0]),
    '「管理」按钮的显隐没有接 owned 判据 —— 别人的歌单上会挂一颗点了必然失败的按钮');
  assert.ok(/const owned = !!\(App\._plCurrent && App\._plCurrent\.owned\);/.test(sync[0]),
    'syncPlManageBtn 里的 owned 不是从 App._plCurrent.owned 取的 —— '
    + '硬写成常量会让所有歌单（包括别人的）都出现管理按钮');

  /* 三个「合成的歌单」入口必须显式把按钮藏掉 */
  const daily = app.match(/function openDaily[\s\S]*?\n  \}/);
  assert.ok(daily && /syncPlManageBtn/.test(daily[0]),
    'openDaily 没有调 syncPlManageBtn —— 从自己的歌单点进每日推荐后，'
    + '「管理」按钮会留在那里，点了会去改刚才那张歌单');
  const album = app.match(/async function openAlbumAsList[\s\S]*?\n  \}/);
  assert.ok(album && /syncPlManageBtn/.test(album[0]),
    'openAlbumAsList 没有调 syncPlManageBtn —— 专辑不是歌单，不该出现管理入口');
});

/* ============================================================
   ④ 删除歌单只弹一次确认（不要求输入歌单名）
   ============================================================
   这是一条**产品决策**护栏，不是技术判据。

   变异方向：改成「输入歌单名才能删」→ 本条红。若哪天确实想加严，
   应该是**新增一个设置项**去开启它，而不是改默认行为 ——
   那会让所有人的习惯突然变重，而默认值属于产品语义。
   ============================================================ */

test('④ 删除歌单走一次确认，不要求输入歌单名', () => {
  const app = read('app/js/app.js');
  const fn = app.match(/async function manageDelete[\s\S]*?\n  \}/);
  assert.ok(fn, '找不到 manageDelete()');
  assert.ok(/confirmDialog/.test(fn[0]),
    'manageDelete 没有走 confirmDialog —— 删除是不可逆操作，至少要有一次确认');
  assert.ok(!/promptDialog/.test(fn[0]),
    'manageDelete 里出现了 promptDialog —— 当前的产品决策是「删歌单只弹一次确认」，'
    + '不要求用户输入歌单名。要改成输入式请在设置里加开关，不要改默认行为。');
  /* 确认文案必须把「不可撤销」说出来 */
  assert.ok(/不能撤销|不可撤销/.test(fn[0]),
    '删除确认的文案没有说明这个操作不可撤销');
});

/* ============================================================
   ⑤ hero 卡片集合随设置变化（关闭的卡片必须真的不在轨道里）
   ============================================================
   判据不是「CSS 里 hidden 了」，而是 heroCardKeys() 的输出 ——
   因为轮播的位移、圆点数量、自动切换的边界全都由它决定。
   卡片「hidden 但还在 keys 里」会让圆点数与卡片数对不上。

   变异方向：让 heroCardKeys 忽略设置项（永远返回三张）→ 本条红。
   ============================================================ */

test('⑤ hero 卡片集合由设置项决定（不是恒三张）', () => {
  const app = read('app/js/app.js');
  const fn = app.match(/function heroCardKeys[\s\S]*?\n  \}/);
  assert.ok(fn, '找不到 heroCardKeys()');
  assert.ok(/heroRelaxCard/.test(fn[0]) && /heroRadarCard/.test(fn[0]),
    'heroCardKeys 没有读 heroRelaxCard / heroRadarCard 两个设置项');
  assert.ok(/_heroRelax/.test(fn[0]) && /_heroRadar/.test(fn[0]),
    'heroCardKeys 没有判数据是否已回来 —— 数据为空时会把一张没有封面的空卡塞进轨道');

  /* 第一张必须是漫游，且无条件在场 */
  const keys = fn[0];
  assert.ok(/const keys = \['roam'\]/.test(keys),
    '第一张卡片必须恒为 roam（漫游推荐），它不该受任何设置项控制');

  /* 关掉卡片后必须重新定位索引，否则轨道会停在空位上 */
  const rt = app.match(/function renderHeroTrack[\s\S]*?\n  \}/);
  assert.ok(rt && /keep >= 0 \? keep : 0/.test(rt[0]),
    'renderHeroTrack 没有处理「当前索引指向的卡片已被关掉」——'
    + '轨道会停在一个空位上，看起来像卡住');

  /* 设置项默认值必须在 store 里登记为 true */
  const store = read('app/js/store.js');
  assert.ok(/heroRelaxCard: true/.test(store),
    'store 的 DEFAULTS 里没有 heroRelaxCard: true —— 默认应开启');
  assert.ok(/heroRadarCard: true/.test(store),
    'store 的 DEFAULTS 里没有 heroRadarCard: true —— 默认应开启');
});

/* ============================================================
   ⑥ hero 轮播的位移计算与拖动阈值
   ============================================================
   这两条是「手感」判据，全是几何。

   变异方向：
     · heroStep 改成用 stage.clientWidth → 本条红（stage 有 padding，会多算一截）
     · 拖动阈值改成固定 px（不随卡片宽变）→ 本条红
   ============================================================ */

test('⑥ 轮播位移按卡片实际宽度算，且阈值随宽度自适应', () => {
  const app = read('app/js/app.js');
  const step = app.match(/function heroStep[\s\S]*?\n  \}/);
  assert.ok(step, '找不到 heroStep()');
  assert.ok(/getBoundingClientRect\(\)\.width/.test(step[0]),
    'heroStep 没有用卡片的 getBoundingClientRect().width —— '
    + 'stage 有 padding，用它自己的 clientWidth 会把位移算多一截');

  const rot = app.match(/function bindHeroRotator[\s\S]*?\n  \}/);
  assert.ok(rot, '找不到 bindHeroRotator()');
  assert.ok(/Math\.max\(40,\s*step \* 0\.22\)/.test(rot[0]),
    '拖动阈值不是 max(40px, 卡片宽 × 22%) —— 纯比例在小屏上太敏感，'
    + '纯像素在大屏上太钝，两者必须取大');

  /* 从按钮上按下时不能开始拖动（否则点「立即播放」会变成滑动） */
  assert.ok(/closest\('button'\)/.test(rot[0]),
    '拖动没有排除按钮 —— 在「立即播放」上按下会变成滑动，点击失效');

  /* 窗口尺寸变化要重算位移（卡片宽度变了，旧 px 偏移就是错的） */
  assert.ok(/addEventListener\('resize'/.test(rot[0]),
    '没有监听 resize —— 转屏 / 改窗口大小后轨道会停错位置');

  /* 拖动过程中要关掉 transition，否则每帧和过渡动画抢控制权 */
  assert.ok(/classList\.add\('dragging'\)/.test(rot[0]),
    '拖动时没有加 .dragging —— transition 会和手指争控制权，手感发飘');
});

/* ============================================================
   ⑦ 歌手名可点进歌手页（且是真的链接，不是 nested button）
   ============================================================

   变异方向：把 artistLinkHTML 换成给 span 加 click → 本条红；
   把 document 级委派换成逐元素绑定 → 本条红（innerHTML 重建后全失效）。
   ============================================================ */

test('⑦ 歌手名是可点链接，点击走 document 级 capture 委派', () => {
  const app = read('app/js/app.js');
  const fn = app.match(/function artistLinkHTML[\s\S]*?\n  \}/);
  assert.ok(fn, '找不到 artistLinkHTML()');
  assert.ok(/<a class="r-ar"/.test(fn[0]),
    '歌手名没有渲染成 <a> —— 曲目行本身是 role=button，内部再套一个 '
    + 'role=button 是嵌套按钮，读屏会念「按钮里的按钮」');
  assert.ok(/data-artist-id=/.test(fn[0]),
    '歌手链接上没有 data-artist-id —— 点了不知道进谁的页面');

  /* 没有 artistIds 的老曲目必须退回纯文本，不能渲染一个点了没反应的链接 */
  assert.ok(/!ids\.length/.test(fn[0]),
    'artistLinkHTML 没有处理「没有 artistIds」的老曲目 —— '
    + '会渲染出一个点了没反应的链接，比没有入口更糟');

  /* 名单长度与 id 个数不一致时也要退回纯文本，否则会错位 */
  assert.ok(/ids\.length !==/.test(fn[0]),
    'artistLinkHTML 没有校验「名字段数 vs id 个数」—— 合唱里上游少给某位的 id 时，'
    + '会把 A 的 id 配到 B 的名字上，点下去进错人');

  /*
   * 委派必须在 capture 阶段，且带 stopPropagation。
   *
   * 判据必须**锚在那条具体的监听器上**，不能只搜 `}, true);` ——
   * 全仓有几十处 addEventListener，那个模式到处都是，改成 false
   * 也照样能 grep 到别处的 true（这条实测过：只搜 `}, true);` 时
   * 把 capture 改成 false，判据仍是绿的）。
   */
  const delegBlock = app.match(/document\.addEventListener\('click',[\s\S]{0,600}?\}, true\);\n/);
  assert.ok(delegBlock,
    '没有找到 document 级的 capture 监听 —— 逐元素绑在 innerHTML 重建后会全部失效');
  assert.ok(/a\[data-artist-id\]/.test(delegBlock[0]),
    'capture 监听里没有处理 a[data-artist-id]');
  assert.ok(/stopPropagation/.test(delegBlock[0]),
    '歌手链接的点击没有 stopPropagation —— 行上的「点击播放」会在同一次冒泡里也跑，'
    + '结果是点歌手名既跳页面又开始播歌');
});

/* ============================================================
   ⑧ 歌单分类入口条：有数据才显示，没有就整块隐藏
   ============================================================

   变异方向：把 hidden 逻辑去掉 → 本条红。空 chiprow 会占着位置，
   用户看到一条空白横条，以为加载卡住了。
   ============================================================ */

test('⑧ 分类入口条按数据显隐（不留空占位）', () => {
  const app = read('app/js/app.js');
  const fn = app.match(/function renderHomeCategoryChips[\s\S]*?\n  \}/);
  assert.ok(fn, '找不到 renderHomeCategoryChips()');
  assert.ok(/box\.hidden = true/.test(fn[0]),
    '没有数据时没有把 chiprow 隐藏 —— 会留一条空白横条');
  assert.ok(/box\.hidden = false/.test(fn[0]),
    '有数据时没有把 chiprow 显示出来');

  /* 数据来自热门分类（带 usedCount），不是完整目录 */
  const load = app.match(/async function loadHomeCategoryChips[\s\S]*?\n  \}/);
  assert.ok(load && /playlistHotTags/.test(load[0]),
    '分类入口条没有用 playlistHotTags（热门分类）—— 完整目录有几十个，'
    + '全铺出来会把页面撑长一大截');
});

/* ============================================================
   ⑧-2 分类入口条的位置：必须在曲库页的筛选 chip 下面（1.6.0）
   ============================================================

   变异方向：把它搬回发现页 → 本条红。

   为什么值得钉：这条是用户明确指出的位置错误。发现页里它夹在
   「推荐歌单」和「排行榜」两块横滑卡片中间，看起来像第三个内容区块，
   而它其实是**筛选语义**（跟「全部/无损/本地/在线」是同一类），
   放在那四个 chip 下面用户才认得出来。
   ============================================================ */

test('⑧-2 分类入口条在曲库页筛选条下方，且不在发现页', () => {
  const html = read('app/index.html');
  const libStart = html.indexOf('data-page="library"');
  const homeStart = html.indexOf('data-page="home"');
  const searchStart = html.indexOf('data-page="search"');
  assert.ok(libStart > 0 && homeStart > 0 && searchStart > 0,
    'index.html 里找不到 home / library / search 三个页面锚点');
  assert.ok(libStart < searchStart,
    '页面顺序变了：library 应当在 search 之前（本判据依赖这个顺序）');

  const libBlock = html.slice(libStart, searchStart);
  const homeBlock = html.slice(homeStart, libStart);

  /* 1) 在曲库页里 */
  assert.ok(libBlock.indexOf('id="catHotChips"') >= 0,
    '曲库页里找不到 #catHotChips —— 分类入口条没有搬过来');
  /* 2) 必须在 libChips 之后（视觉上在筛选条下方） */
  const chipsAt = libBlock.indexOf('id="libChips"');
  const catAt = libBlock.indexOf('id="catHotChips"');
  assert.ok(chipsAt >= 0 && catAt > chipsAt,
    '分类入口条不在「全部/无损/本地/在线」那条 chip 的下方 —— '
    + '它属于筛选语义，必须紧跟在那四个 chip 后面');
  /* 3) 发现页里不许再有 */
  assert.equal(homeBlock.indexOf('id="catHotChips"'), -1,
    '发现页里还有 #catHotChips —— 搬走时没有删干净，会出现两个同 id 节点');

  /* 4) 加载时机也必须在曲库页，而不是发现页 */
  const app = read('app/js/app.js');
  const goFn = app.match(/function go\(page\)[\s\S]*?\n  \}/);
  assert.ok(goFn, '找不到 go()');
  assert.ok(/loadHomeCategoryChips/.test(goFn[0]),
    'go() 里没有加载分类入口条 —— 进了曲库页它永远不出现');
  const libBranch = goFn[0].match(/page === 'library'\)[\s\S]{0,400}/);
  assert.ok(libBranch && /loadHomeCategoryChips/.test(libBranch[0]),
    '分类入口条的加载没有挂在 page === "library" 分支里');
});

/* ============================================================
   ⑨ 三端新增命令的路径集合必须逐条相同
   ============================================================
   checker 的 [B] 段已经守「命令名 → path 集合」，但它的失败信息只说
   「某个命令不一致」。这里针对 1.6.0 的新命令再断一层，
   让失败时直接看得见是哪一条、缺在谁身上。

   数量口径（实测，脚本按 case 表逐端提取）：
     · 1.5.5 三端各 **28** 条命令（报告 §7 写「27 旧」，实际数错了）；
     · 1.6.0 最初新增 **19** 条（报告写「20 新」，也多算了一条）；
     · playlist_subscribe 经代码审查 §7 三端撤掉 →
       现存 **46 条 = 28 旧 + 18 新**。
   所以报告 D-1 记的「20 vs 19 自相矛盾」的正确答案是 **18**，
   而报告 §7 的「47 = 27 + 20」两处数字都错。
   数字以本清单为准，`scripts/check-manifest-consistency.js` 会守住三端一致。

   变异方向：任一端漏一条 / 打错一个 path → 本条红。
   ============================================================ */

const NEW_CMDS = [
  'playlist_catalogue', 'playlist_hot_tags', 'playlist_category_list',
  'top_playlist', 'toplist_detail', 'homepage_block',
  'artist_top_song', 'artist_songs', 'artist_albums', 'artist_intro', 'simi_artist',
  'playlist_create', 'playlist_delete', 'playlist_name_update',
  'playlist_desc_update', 'playlist_tracks_op', 'playlist_order_update',
  'playlist_privacy',
];

test('⑨ 1.6.0 的 18 条新命令三端都有实现', () => {
  const src = {
    node: read('server.js'),
    java: read(BACKENDS.java),
    rust: read(BACKENDS.rust),
  };
  const miss = [];
  for (const cmd of NEW_CMDS) {
    if (!new RegExp(`case '${cmd}'\\s*:`).test(src.node)) miss.push(`node 缺 ${cmd}`);
    if (!new RegExp(`case "${cmd}"\\s*:`).test(src.java)) miss.push(`java 缺 ${cmd}`);
    if (!new RegExp(`"${cmd}"\\s*=>`).test(src.rust)) miss.push(`rust 缺 ${cmd}`);
  }
  assert.deepEqual(miss, [],
    '以下命令没有三端齐全（三端名单必须逐条相同，否则同一个操作在 APK 里能用、'
    + '在网页版里就报「未知命令」）：\n' + miss.join('\n'));
});

test('⑨-附带：collect 命令用的是上游的新路径（不是旧路径的别名）', () => {
  const node = read('server.js');
  const pairs = [
    ['playlist_catalogue', 'playlist/catalogue'],
    ['playlist_hot_tags', 'playlist/hottags'],
    ['top_playlist', 'playlist/list'],
    ['toplist_detail', 'toplist/detail'],
    ['homepage_block', 'homepage/block/page'],
    ['artist_top_song', 'artist/top/song'],
    ['artist_songs', 'v1/artist/songs'],
    ['artist_intro', 'artist/introduction'],
    ['simi_artist', 'discovery/simiArtist'],
  ];
  const bad = [];
  for (const [cmd, want] of pairs) {
    const blk = node.match(new RegExp(`case '${cmd}'[\\s\\S]{0,900}`));
    if (!blk) { bad.push(`${cmd}: 找不到 case`); continue; }
    const head = blk[0].slice(0, 900);
    if (!head.includes(`ncmPost('${want}'`)) bad.push(`${cmd}: 没有打 ${want}`);
  }
  assert.deepEqual(bad, [], '以下命令打的上游路径与预期不符：\n' + bad.join('\n'));
});

/* ============================================================
   ⑩ 写操作的参数校验：三端同强度
   ============================================================
   这条是本仓库反复踩的坑：同一份判据在三端各写一遍，然后各走各的。
   判据必须同构：
     · id 只认纯数字
     · 文本判空 + 判长
     · 歌曲 id 列表去重保序、上限 1000

   变异方向：把任一端的数字校验去掉 → 本条红。
   ============================================================ */

test('⑩ 写操作的 id 校验三端同强度（只认纯数字）', () => {
  const node = read('server.js');
  const java = read(BACKENDS.java);
  const rust = read(BACKENDS.rust);

  /* Node：reqNumericId 必须用正则与 SafeInteger 双判 */
  const rn = node.match(/function reqNumericId[\s\S]*?\n\}/);
  assert.ok(rn, 'server.js 缺 reqNumericId()');
  assert.ok(/\^\\d\+\$/.test(rn[0]), 'reqNumericId 没有用 ^\\d+$ 校验纯数字');
  assert.ok(/Number\.isSafeInteger/.test(rn[0]),
    'reqNumericId 没有判 SafeInteger —— 超过 2^53 的 id 会被静默截断成别人的 id');

  /* Java：requireId 必须逐字符判范围（不用正则，避免 aarch64 上的差异） */
  const rj = java.match(/private static String requireId[\s\S]*?\n    \}/);
  assert.ok(rj, 'NeteaseClient.java 缺 requireId()');
  assert.ok(/c < '0' \|\| c > '9'/.test(rj[0]),
    'Java 的 requireId 没有逐字符判数字');

  /* Rust：require_id 必须用 is_ascii_digit */
  const rr = rust.match(/fn require_id[\s\S]*?\n\}/);
  assert.ok(rr, 'netease.rs 缺 require_id()');
  assert.ok(/is_ascii_digit/.test(rr[0]),
    'Rust 的 require_id 没有用 is_ascii_digit');
});

test('⑪ 歌单名 / 描述的长度上限三端一致', () => {
  const node = read('server.js');
  const java = read(BACKENDS.java);
  const rust = read(BACKENDS.rust);

  /* 歌单名 40 —— 三端都必须出现这个数字 */
  assert.ok(/reqText\(p\.name, 'playlist_create: 歌单名', 40\)/.test(node)
    || /'playlist_create: 歌单名', 40/.test(node),
    'server.js 的 playlist_create 没有把歌单名限到 40 字');
  assert.ok(/requireText\(p\.optString\("name"\), "name", 40\)/.test(java),
    'Java 的 requireText 没有把歌单名限到 40 字');
  assert.ok(/require_text\(&s\("name"\), 40\)/.test(rust),
    'Rust 的 require_text 没有把歌单名限到 40 字');

  /* 描述 1000 —— 三端都必须出现 */
  assert.ok(/slice\(0, 1000\)/.test(node), 'server.js 的描述没有限到 1000 字');
  assert.ok(/substring\(0, 1000\)/.test(java), 'Java 的描述没有限到 1000 字');
  assert.ok(/take\(1000\)/.test(rust), 'Rust 的描述没有限到 1000 字');
});

test('⑫ 歌曲 id 列表：三端都要去重、保序、上限 1000', () => {
  const node = read('server.js');
  const java = read(BACKENDS.java);
  const rust = read(BACKENDS.rust);

  const rn = node.match(/function reqTrackIds[\s\S]*?\n\}/);
  assert.ok(rn, 'server.js 缺 reqTrackIds()');
  assert.ok(/seen\.has/.test(rn[0]), 'reqTrackIds 没有去重');
  assert.ok(/out\.length > 1000/.test(rn[0]), 'reqTrackIds 没有上限 1000');

  const rj = java.match(/private static JSONArray requireIdArray[\s\S]*?\n    \}/);
  assert.ok(rj, 'Java 缺 requireIdArray()');
  assert.ok(/LinkedHashSet/.test(rj[0]),
    'Java 的 requireIdArray 没有用 LinkedHashSet —— 既要去重又要保序');

  const rr = rust.match(/fn require_id_list[\s\S]*?\n\}/);
  assert.ok(rr, 'Rust 缺 require_id_list()');
  assert.ok(/!out\.contains/.test(rr[0]), 'Rust 的 require_id_list 没有去重');
  assert.ok(/out\.len\(\) > 1000/.test(rr[0]), 'Rust 的 require_id_list 没有上限 1000');
});

/* ============================================================
   ⑬ 新增页面必须在 TITLES 里（否则返回来源判定会退化）
   ============================================================
   markPlFrom / markArFrom / markCatFrom 三个函数都用 `TITLES[cur]`
   判「当前页是不是合法的来源页」。新页面若不登记，从它里面点进歌单时
   来源会被判成非法、回退到 home —— 用户从歌手页点一张歌单，返回却回到发现页。
   ============================================================ */

test('⑬ 新增的二级页必须登记进 TITLES', () => {
  const app = read('app/js/app.js');
  const m = app.match(/const TITLES = \{[\s\S]*?\};/);
  assert.ok(m, '找不到 TITLES');
  assert.ok(/artist:\s*'歌手'/.test(m[0]), 'TITLES 里没有 artist');
  assert.ok(/category:\s*'分类'/.test(m[0]), 'TITLES 里没有 category');

  /* 三个「从哪来去哪」函数都必须用 TITLES 判来源 */
  for (const fn of ['markPlFrom', 'markArFrom', 'markCatFrom']) {
    const blk = app.match(new RegExp(`function ${fn}\\([\\s\\S]*?\\n  \\}`));
    assert.ok(blk, `找不到 ${fn}()`);
    assert.ok(/TITLES\[cur\]/.test(blk[0]),
      `${fn} 没有用 TITLES 判来源页 —— 新页面没登记时会被静默回退到 home`);
  }
});

/* ============================================================
   ⑭ 以下 14 条来自「1.6.0 装到真机后用户报的问题」（同日修复）
   ============================================================
   这些不是新功能，而是 1.6.0 上线后暴露的**界面缺陷**。它们的失败模式
   与上面 13 条不同：上面守的是「新能力在不在」，这里守的是
   「新能力接上去之后有没有把界面弄坏」—— 前者是功能缺失，
   后者是功能都在、但看起来是坏的。混在一起时，后一类很容易被
   前一类的大量绿盖过去，所以单独一段。

   每条的判据都带「反证」断言（不许出现某个写法），因此在**去注释后**的
   源码上跑 —— 注释里必然会引用那个写法来讲根因（「以前这里是
   overflow:hidden」），直接 grep 会把注释里的反例当成真代码命中。

   变异方向：每条都已实测把修法退回去会变红（见各条注释）。
   ============================================================ */

const { stripJs, stripCss, stripHtml } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
const readJs = (...p) => stripJs(read(...p));
const readCss = (...p) => stripCss(read(...p));
const readHtml = (...p) => stripHtml(read(...p));

test('①-a hero 轨道有卡片间距（不是 gap:0）', () => {
  const css = readCss('app/css/layouts.css');
  const blk = css.match(/\.hero-track\{[\s\S]*?\n\}/);
  assert.ok(blk, '找不到 .hero-track 规则');
  const gap = blk[0].match(/gap:\s*(\d+)px/);
  assert.ok(gap, '.hero-track 没有设置 gap —— 三张卡会贴在一起，圆角咬成一团');
  assert.ok(Number(gap[1]) >= 8,
    `.hero-track 的 gap 只有 ${gap[1]}px —— 小于 8px 时两张卡的圆角仍会咬在一起，`
    + '看不出是两张卡');
});

test('①-b heroStep 把 gap 算进位移量（否则每翻一页累积错位）', () => {
  const app = readJs('app/js/app.js');
  const step = app.match(/function heroStep[\s\S]*?\n  \}/);
  assert.ok(step, '找不到 heroStep()');
  /*
   * 判据必须锚在「读 columnGap 并加到宽度上」这两件事同时成立上。
   * 只查 `gap` 这个词太松 —— 注释里就有。只查 `+` 也太松。
   */
  assert.ok(/getComputedStyle\([^)]*\)\.columnGap/.test(step[0]),
    'heroStep 没有从计算样式读 columnGap —— '
    + 'gap 写死在 CSS 里、JS 不知道，翻页会少走一个 gap 的距离');
  assert.ok(/return\s+w\s*\+\s*gap/.test(step[0]),
    'heroStep 没有把 gap 加进步长 —— 加了卡片间距之后，'
    + '每翻一页就少走一个 gap，翻到第三张时累积错位会明显偏左');

  /* 兜底分支（拿不到卡片宽度）也要能用：stage.clientWidth 是含 padding 的，
     所以这条只要求它存在，不要求它等于正确值 */
  assert.ok(/stage\.clientWidth/.test(step[0]),
    'heroStep 缺少拿不到卡片宽度时的兜底');
});

/* ============================================================
   ② hero 下方多出一条阴影带 → stage 的裁剪不能切到投影
   ============================================================
   症状：卡片下面横着一条灰带，边缘是**直的**。

   根因：`.hero-stage{overflow:hidden}` 本来是为了横向挡掉下一张卡，
   但它把纵向也一起裁了。卡片投影 `0 20px 40px -26px` 下沿伸出约 34px，
   而 stage 下边界只比卡片低 16px —— 投影在 stage 下沿被一刀切成直角。

   真浏览器逐像素实测（500×644 视口，卡片底 270.9、stage 底 286.9）：
     overflow:visible → y271 起由 209 平滑淡到 y305 的 241（背景色）
     overflow:hidden  → y287 处由 226 **直接跳到** 241，屏幕上就是一条灰带

   变异方向：把 clip-path 去掉、改回 overflow:hidden → 本条红。
   ============================================================ */

test('② hero-stage 的横向裁剪不能把卡片投影切出直边', () => {
  const css = readCss('app/css/layouts.css');
  const blk = css.match(/\.hero-stage\{[\s\S]*?\n\}/);
  assert.ok(blk, '找不到 .hero-stage 规则');

  /*
   * 判据一：不许再用 overflow:hidden。
   * 它同时管两个方向，横向是对的、纵向是错的 —— 这正是 bug 的来源。
   */
  assert.ok(!/overflow:\s*hidden/.test(blk[0]),
    '.hero-stage 又用回 overflow:hidden 了 —— 它会把卡片投影沿 stage 下沿'
    + '切成一条直边，屏幕上就是「卡片下方多出一条阴影带」');

  /*
   * 判据二：必须用 clip-path 的 inset 做「只裁左右」。
   * inset 的四个值是 上 右 下 左；上下给负值 = 把裁剪区向下扩，
   * 让投影能自然淡完。只查 clip-path 存在不够 —— 写成 inset(0) 等于没改。
   */
  const cp = blk[0].match(/clip-path:\s*inset\(([^)]*)\)/);
  assert.ok(cp, '.hero-stage 没有用 clip-path:inset() 做定向裁剪');
  const parts = cp[1].trim().split(/\s+/);
  assert.equal(parts.length, 4,
    'clip-path:inset() 不是四个值（上 右 下 左）—— 上下必须能单独给负值');
  assert.ok(/^-/.test(parts[2]),
    'clip-path:inset() 的下边界不是负值 —— 投影仍会在 stage 下沿被切断');
  assert.ok(/^-/.test(parts[0]),
    'clip-path:inset() 的上边界不是负值 —— 上方的 inset 亮线会被切掉');
  assert.equal(parts[1], '0', 'clip-path 的右边界应当为 0（横向仍要挡住下一张卡）');
  assert.equal(parts[3], '0', 'clip-path 的左边界应当为 0（横向仍要挡住上一张卡）');
});

/* ============================================================
   ③ VIP 角标黄色底过长 → .acct .who 的后代选择器不许吃掉 badge
   ============================================================
   症状：「我的」页账号卡里，「黑胶 VIP V3」那枚角标的金色底铺满整行。

   根因：`.acct .who span{display:block;...}` 是**后代**选择器，
   它命中了昵称后面那枚 `<span class="badge">`。特异性上
   `.acct .who span`（0-2-1）压过 `.acct .badge`（0-2-0），
   于是角标被撑成块级盒子。

   真浏览器实测（390 宽）：角标盒子宽 326px，而里面
   「黑胶 VIP V3」的文字盒只有 56.6px —— 多出的 270px 全是金色底。

   变异方向：把 `>` 去掉 → 本条红。
   ============================================================ */

test('③ 账号卡副行的选择器必须锚成直接子元素（别吃掉 VIP 角标）', () => {
  const css = readCss('app/css/layouts.css');

  const sub = css.match(/\.acct \.who\s*>\s*span\{[\s\S]*?\}/);
  assert.ok(sub,
    '找不到 `.acct .who > span` —— 副行规则必须用 `>` 锚成直接子元素。'
    + '用后代选择器会命中 <b> 里的 <span class="badge">，'
    + '把 VIP 角标撑成占满整行的块，金色底就铺满一行');

  /*
   * 反证：不许同时存在 `.acct .who span`（不带 >）这样的规则。
   * 只删掉 > 就会变成它 —— 而那种写法正是 bug 本身。
   */
  const loose = css.match(/\.acct \.who\s+span\{/);
  assert.equal(loose, null,
    'CSS 里还有 `.acct .who span`（不带 >）—— 它会命中 VIP 角标的 <span>，'
    + '把 display:block 压上去，金色底又铺满一行');

  /* badge 自己的 inline-flex 必须还在，否则改成 > 之后角标会变成行内文字流 */
  const badge = css.match(/\.acct \.badge\{[\s\S]*?\}/);
  assert.ok(badge && /display:inline-flex/.test(badge[0]),
    '.acct .badge 没有 display:inline-flex —— 角标的圆角与内边距会失效');
});

/* ============================================================
   ④ 播放页作者名点了不跳 → renderNP 要用 artistLinkHTML
   ============================================================
   症状：播放页歌名下面的作者名只是文字，点了没反应。

   根因：renderNP 里 `$('#npArtist').textContent = [t.artist, ...].join(' · ')`
   —— 纯文本，没有链接。

   变异方向：改回 textContent → 本条红。
   ============================================================ */

test('④ 播放页作者名渲染成可点链接（不是纯文本）', () => {
  const app = readJs('app/js/app.js');

  /* 定位到 renderNP 函数体（反证只在函数内做 —— 「未在播放」分支里
     仍然该用 textContent 写纯文本兜底，那不是 bug） */
  const rnp = app.match(/function renderNP\(\)[\s\S]*?\n  \}/);
  assert.ok(rnp, '找不到 renderNP()');

  /*
   * 1.6.0 第二轮：写入被抽成了 paintNpArtist(t, rest)。
   *
   * 抽出来的原因见 app.js 里的注释：这一行要在「补齐歌手 id 之后原地重画」，
   * 判据与绘制分成两处写迟早漂移成「判据说能点、画出来是文字」。
   * 所以这里不再直接找 `$('#npArtist').innerHTML`，而是：
   *   ① renderNP 必须调 paintNpArtist
   *   ② paintNpArtist 里必须用 artistLinkHTML（单一实现）
   */
  assert.ok(/paintNpArtist\(t,\s*rest\)/.test(rnp[0]),
    'renderNP 没有调用 paintNpArtist() —— 作者名又退回纯文本了，'
    + '播放页点它不会有任何反应');

  const paint = app.match(/function paintNpArtist\([\s\S]*?\n  \}/);
  assert.ok(paint, '找不到 paintNpArtist() —— 播放页作者名的唯一写入点没了');
  /*
   * 判据落在「往 #npArtist 写 innerHTML」这件事上，不锚死写法：
   * 实现里用的是 `const el = $('#npArtist'); el.innerHTML = ...`
   * （先取引用再写，避免同一路径查两次 DOM）。
   */
  assert.ok(/\$\('#npArtist'\)/.test(paint[0]) && /\.innerHTML\s*=/.test(paint[0]),
    'paintNpArtist 没有往 #npArtist 写 innerHTML —— 作者名又退回纯文本了');
  assert.ok(/artistLinkHTML\(t\)/.test(paint[0]),
    '#npArtist 的写入没有用 artistLinkHTML(t) —— '
    + '自己在播放页拼一份链接，等于同一件事有两份实现，迟早漂移');

  /*
   * 反证：**有曲目那条分支**里不许再用 textContent 写 #npArtist。
   * 两种写法并存时，后跑的那一条会赢，而顺序不固定。
   * （无曲目分支里的 textContent 是合法的兜底，所以只看有曲目那段。）
   */
  const playing = rnp[0].split("$('#npTitle').textContent = t.title")[1] || '';
  assert.equal(/\$\('#npArtist'\)\.textContent\s*=/.test(playing), false,
    'renderNP 的有曲目分支里还有 `$(\'#npArtist\').textContent =` —— '
    + '它与 innerHTML 那条并存，谁后跑谁生效，作者名会时有时无链接');
});

test('④-2 播放页里的歌手链接要先收起播放页再跳（否则页面在背后换）', () => {
  const app = readJs('app/js/app.js');
  const deleg = app.match(/document\.addEventListener\('click',[\s\S]{0,1600}?\}, true\);\n/);
  assert.ok(deleg, '找不到 document 级的 capture 点击委派');
  assert.ok(/classList\.contains\('open'\)/.test(deleg[0]),
    '歌手链接的委派没有判断播放页是否打开 —— '
    + '播放页是全屏覆盖层，不先收起它，go("artist") 只会在它背后换页，'
    + '用户看到的是「点了歌手名什么都没发生」');
  assert.ok(/closeNP\(\)/.test(deleg[0]),
    '歌手链接的委派没有调用 closeNP() —— 从播放页点歌手名会留在播放页');
});

/* ============================================================
   ⑤ 搜索搜不到歌手 → doSearch 要加 type=100 那一路
   ============================================================
   症状：搜「周杰伦」只出歌和歌单，出不来「周杰伦这个人」。
   于是 1.6.0 新加的歌手页唯一入口只剩「歌曲行副行里的小字」，
   在真机上几乎不可发现 —— 整个歌手页等于白做。

   变异方向：把 searchArtists 那一路去掉 → 本条红。
   ============================================================ */

test('⑤ 搜索接入了歌手（type=100），且结果页有歌手区', () => {
  const ncm = readJs('app/js/netease.js');
  const fn = ncm.match(/async searchArtists\([\s\S]*?\n    \},/);
  assert.ok(fn, 'Netease 里没有 searchArtists() —— 搜索搜不到歌手，歌手页没有入口');
  assert.ok(/type:\s*100/.test(fn[0]),
    'searchArtists 没有用 type:100 —— 那是网易云的「搜索歌手」类型；'
    + 'type 不对时上游照样回 200，只是 artists 为空，静默失败');
  assert.ok(/result\.artists/.test(fn[0]),
    'searchArtists 没有读 result.artists');
  /* 与 mapSong / mapPlaylist 同一约定：坏条目跳过，不能让 .map 中断 */
  assert.ok(/typeof a !== 'object'/.test(fn[0]) && /a\.id === undefined/.test(fn[0]),
    'searchArtists 没有对坏条目做防御 —— 上游混一个 null 就会让整个结果页空掉');

  const app = readJs('app/js/app.js');
  const ds = app.match(/async function doSearch\(kw\)[\s\S]*?\n  \}/);
  assert.ok(ds, '找不到 doSearch()');
  assert.ok(/Netease\.searchArtists/.test(ds[0]),
    'doSearch 没有调 searchArtists —— 歌手那一路没接上界面');
  assert.ok(/arCardHTML/.test(ds[0]),
    'doSearch 没有渲染歌手卡（arCardHTML）');
  /*
   * 必须单独 catch：歌手搜索失败不该让整个结果页变成「搜索失败」。
   * 判据锚在「searchArtists(...).catch(」这个形状上。
   */
  assert.ok(/Netease\.searchArtists\([^)]*\)\.catch\(/.test(ds[0]),
    'searchArtists 没有单独 catch —— 它一失败整个搜索结果页会变成「搜索失败」，'
    + '与歌单那一路的口径不一致');

  /* 点击委派：卡片 → openArtist */
  const page = app.match(/searchPage\.addEventListener\('click',[\s\S]*?\n      \}\);/);
  assert.ok(page, '找不到搜索页的点击委派');
  assert.ok(/data-search-artist/.test(page[0]),
    '搜索页委派里没有处理 [data-search-artist] —— 歌手卡点了没反应');
  assert.ok(/openArtist\(/.test(page[0]),
    '搜索页委派里没有调用 openArtist()');
});

/* ============================================================
   ⑥ 歌单分类在发现页 → 搬到曲库筛选条下方
   ============================================================
   （结构判据在 release-1.6.0.test.js 的 ⑧-2 里，这里只守行为侧：
     入口条末尾那颗「全部分类」必须存在，否则搬走区块标题后
     完整目录的入口就丢了。）
   ============================================================ */

test('⑥ 分类入口条末尾有「全部分类」，完整目录不会失去入口', () => {
  const app = readJs('app/js/app.js');
  const fn = app.match(/function renderHomeCategoryChips[\s\S]*?\n  \}/);
  assert.ok(fn, '找不到 renderHomeCategoryChips()');
  assert.ok(/data-cat-all/.test(fn[0]),
    '分类入口条里没有 data-cat-all —— 1.6.0 搬走了发现页那颗独立的'
    + '「全部 ›」按钮，入口条自己不带上它，用户就只能点热门分类、看不到完整目录');

  const deleg = app.match(/const catEntry = \$\('#catHotChips'\)[\s\S]*?\n    \}/);
  assert.ok(deleg, '找不到分类入口条的点击委派');
  assert.ok(/data-cat-all/.test(deleg[0]) && /openCategory\('全部'\)/.test(deleg[0]),
    '分类入口条的委派没有处理 [data-cat-all] → openCategory("全部")');
});

/* ============================================================
   ⑦ 新建歌单按钮与右侧文字没对齐 → 行内混排必须居中
   ============================================================
   症状：「＋ 新建」比右边的「登录后可见」高出一截。

   根因不是 margin，而是 `.sec-head{align-items:baseline}` 遇上
   **基线来源不同**的两个元素：
     · 「＋ 新建」是 <button>，内含 svg(12×12) + 文本。button 的基线
       取最后一行行盒的基线，而 svg 是 replaced 元素、默认按 bottom 对齐，
       把行盒撑高 → 文本基线下移 → 整颗按钮跟着往下。
     · 「登录后可见」是纯文字 <span>，基线就是文字基线。

   实测（390 宽）：按钮盒子 y=442.9 h=17、文字盒 y=445.4 h=13.5；
                   提示盒子 y=444.4 h=17、文字盒 y=449.4 h=11。

   变异方向：把 .sec-head-ctr 的 align-items:center 去掉 → 本条红。
   ============================================================ */

test('⑦ 「新建」与右侧计数按盒子中线对齐（不参与基线对齐）', () => {
  const html = readHtml('app/index.html');
  const row = html.match(/<div class="sec-head sec-head-ctr">[\s\S]{0,400}?id="myPlHint"[\s\S]{0,40}?<\/div>/);
  assert.ok(row,
    '「我的歌单」那一行没有 sec-head-ctr 类 —— 它会退回基线对齐，'
    + '「＋ 新建」里的 svg 把行盒撑高，按钮比右边文字高一截');
  assert.ok(/id="myPlNew"/.test(row[0]), '这一行里找不到 #myPlNew');
  assert.ok(/id="myPlHint"/.test(row[0]), '这一行里找不到 #myPlHint');

  const css = readCss('app/css/layouts.css');
  const ctr = css.match(/\.sec-head-ctr\{[^}]*\}/);
  assert.ok(ctr, '找不到 .sec-head-ctr 规则');
  assert.ok(/align-items:\s*center/.test(ctr[0]),
    '.sec-head-ctr 没有 align-items:center —— 基线对齐会让按钮下移');

  /* svg 必须是 block，否则它作为 replaced 元素仍会把行盒撑高 */
  const svgRule = css.match(/\.sec-head \.pl-new svg\{[^}]*\}/);
  assert.ok(svgRule, '找不到 .sec-head .pl-new svg 规则');
  assert.ok(/display:\s*block/.test(svgRule[0]),
    '.pl-new 里的 svg 不是 display:block —— replaced 元素按 bottom 对齐，'
    + '会把行盒撑高、文本基线跟着下移');

  /*
   * 不许用 :has() —— 它要 Chrome 105+，而 minSdk 是 24，
   * 老 WebView 上整条选择器静默失效，症状原样回来且没有任何报错。
   */
  assert.equal(/:has\(/.test(css), false,
    'layouts.css 里用了 :has() —— 老 WebView（Chrome < 105）不支持，'
    + '整条规则静默失效，对齐问题会原样回来且不报错');
});

/* ============================================================
   ⑧ 热搜没变成真实的 → renderSearchDefaults 必须走接口
   ============================================================
   症状：1.6.0 说修好了热搜，但界面上那六个词一个字都没变。

   根因：1.6.0 确实把三端接口从 `search/hot/detail`（404）改成了
   `hotsearchlist/get`，Netease.hotSearch() 也改好了解析 ——
   **但界面从来没调用过它**。renderSearchDefaults() 里直接写死了
   六个常量。改的是管道，用户看的是水龙头。

   变异方向：把 loadHotWords 换回写死的常量 → 本条红。
   ============================================================ */

test('⑧ 搜索页热搜走真实接口（不再是写死的六个常量）', () => {
  const app = readJs('app/js/app.js');

  const rd = app.match(/function renderSearchDefaults\(\)[\s\S]*?\n  \}/);
  assert.ok(rd, '找不到 renderSearchDefaults()');
  assert.ok(/loadHotWords\(\)/.test(rd[0]),
    'renderSearchDefaults 没有调 loadHotWords() —— 热搜又退回写死的常量了，'
    + '接口改得再对，屏幕上那六个词也永远不会变');

  /*
   * 反证：renderSearchDefaults 里不许再出现 `$('#hotWords').innerHTML =`
   * 这种直写。写死的常量就是这么进来的。
   */
  assert.equal(/\$\('#hotWords'\)\.innerHTML\s*=/.test(rd[0]), false,
    'renderSearchDefaults 里还在直写 #hotWords.innerHTML —— '
    + '那正是「热搜写死」的写法，与 loadHotWords 并存会互相覆盖');

  const lh = app.match(/async function loadHotWords\(\)[\s\S]*?\n  \}/);
  assert.ok(lh, '找不到 loadHotWords()');
  assert.ok(/Netease\.hotSearch\(\)/.test(lh[0]),
    'loadHotWords 没有调 Netease.hotSearch() —— 接口写好了但没人用');
  assert.ok(/renderHotWords\(/.test(lh[0]),
    'loadHotWords 没有把结果渲染出去');

  /*
   * 兜底必须存在，但**不能写进缓存**：
   * 断网时退回占位词是对的，但如果把它当成成功结果缓存 5 分钟，
   * 网络恢复后用户要等 5 分钟才能看到真实热搜。
   */
  assert.ok(/FALLBACK_HOT/.test(lh[0]), 'loadHotWords 没有离线兜底词');
  const cacheWrite = lh[0].match(/_hotWords\s*=\s*([^\n;]+)/);
  assert.ok(cacheWrite, 'loadHotWords 没有写缓存');
  assert.ok(!/FALLBACK_HOT/.test(cacheWrite[1]),
    '兜底词被写进了 _hotWords 缓存 —— 断网一次之后，'
    + '网络恢复了也要等缓存过期才看到真实热搜');

  /* 热搜词是上游数据，必须挂 data-i18n-skip（否则英文界面会被当界面词翻） */
  const rh = app.match(/function renderHotWords\(list\)[\s\S]*?\n  \}/);
  assert.ok(rh, '找不到 renderHotWords()');
  assert.ok(/data-i18n-skip/.test(rh[0]),
    '热搜词条没有挂 data-i18n-skip —— 它们是上游数据，'
    + '英文界面下被当界面文案去查词典，命中就会串成别的词');
});

/* ============================================================
   ⑨ 三端一致性：这一轮没有新增命令，但要保证没有新增路径分叉
   ============================================================
   1.6.0 是纯前端修复，三端一行都没动。这条的作用是**守住这个事实**：
   如果哪天有人为了修界面顺手改了某一端的接口，这条会提醒他
   「另外两端也要改」。
   ============================================================ */

test('⑨ 1.6.0 没有改动任何一端的接口层（纯前端修复）', () => {
  /*
   * 判据：hot_search 三端仍然指向 hotsearchlist/get。
   * 这是 1.6.0 修好的，1.6.0 只是接上了界面 —— 不许为了「让热搜好看」
   * 再换一条上游路径。
   */
  const node = read('server.js');
  const java = read('android/app/src/main/java/com/ripple/app/NeteaseClient.java');
  const rust = read('desktop/src-tauri/src/netease.rs');
  assert.ok(/ncmPost\('hotsearchlist\/get'/.test(node), 'server.js 的热搜路径变了');
  assert.ok(/post\("hotsearchlist\/get"/.test(java), 'Java 的热搜路径变了');
  assert.ok(/post\("hotsearchlist\/get"/.test(rust), 'Rust 的热搜路径变了');
});

/* ============================================================
   ⑩ 首屏 hero 高度在加载过程中不许变（1.6.0）
   ============================================================
   症状：打开 App 时 hero 高度会被改几次，下方内容跟着上下弹，整体很怪。

   真浏览器逐帧实测（390×844，`Page.addScriptToEvaluateOnNewDocument`
   注入采样器，每 8ms 读一次 getBoundingClientRect）：

     t= 551ms  stageH=205.5  kicker="Daily Mix"   sub="正在读取你的口味…"
     t=1314ms  stageH=227.0  kicker="无限漫游"     sub="先播一首在线歌曲，…"（两行）
     t=2059ms  stageH=207.5  kicker="无限漫游"     sub="幻恋 · 极品贵女彐"（一行）
     t=2405ms  stageH=223.5  kicker="无限漫游"     sub 同上，圆点出现

   **三处独立成因**，各自贡献一段跳变：
     ① 副标题 19.5px ↔ 39.1px（占位文案一行、兜底文案两行、歌名一行）
     ② 圆点容器 `hidden` 切换 → 0 ↔ 16px（6px 圆点 + 10px 上边距）
     ③ kicker 的 `line-height:normal`：拉丁 "Daily Mix" 11px、
        中文「无限漫游」13px —— 换文案时行盒高度跟着字体度量变

   三处都必须固定占位。只修其中一两条时，实测仍会看到 2px 级跳动，
   所以判据要逐条钉，不能只写一句「高度不变」。
   ============================================================ */

test('⑩-① hero 副标题固定两行高（占位文案与兜底文案不能改变高度）', () => {
  const css = readCss('app/css/layouts.css');
  const p = css.match(/\.hero p\{[^}]*\}/);
  assert.ok(p, '找不到 .hero p 规则');
  /*
   * min-height 必须 ≥ 两行。11.5px × 1.7 = 19.55px/行，两行 = 39.1px。
   * 判据取「有 min-height 且 ≥ 39px」，不写死 39.1 —— 字号微调时
   * 不该逼着人同步改一个两位小数。
   */
  const mh = p[0].match(/min-height:\s*([\d.]+)px/);
  assert.ok(mh,
    '.hero p 没有 min-height —— 副标题会从一行（占位/歌名）跳到两行（兜底文案），'
    + 'hero 高度跟着 19.5 ↔ 39.1 来回变');
  assert.ok(Number(mh[1]) >= 39,
    `.hero p 的 min-height 只有 ${mh[1]}px，不足两行（约 39.1px）—— `
    + '兜底文案「先播一首在线歌曲，或收藏几首，这里会从它们出发」仍会撑高 hero');
});

test('⑩-② 圆点容器常驻占位（不许用 hidden 切换显隐）', () => {
  const css = readCss('app/css/layouts.css');
  const d = css.match(/\.hero-dots\{[^}]*\}/);
  assert.ok(d, '找不到 .hero-dots 规则');
  assert.ok(/height:\s*\d+px/.test(d[0]),
    '.hero-dots 没有固定 height —— 圆点从无到有时容器长高 16px，'
    + 'hero 下方内容会往下跳一次');

  const html = readHtml('app/index.html');
  const tag = html.match(/<div class="hero-dots" id="heroDots"[^>]*>/);
  assert.ok(tag, 'index.html 里找不到 #heroDots');
  assert.equal(/\bhidden\b/.test(tag[0]), false,
    '#heroDots 在 HTML 里带着 hidden —— 首帧它是隐藏的，'
    + '卡片数据回来后显示，hero 长高 16px');

  /*
   * JS 侧：renderHeroTrack 里不许再碰 dots.hidden。
   * 判据锚在函数体上，只改 CSS 不改 JS 时这条仍会红 —— 那正是 ② 的成因。
   */
  const app = readJs('app/js/app.js');
  const rt = app.match(/function renderHeroTrack\(\)[\s\S]*?\n  \}/);
  assert.ok(rt, '找不到 renderHeroTrack()');
  assert.equal(/dots\.hidden\s*=/.test(rt[0]), false,
    'renderHeroTrack 里还在写 dots.hidden —— 容器显隐切换会让 hero 高度跳变；'
    + '应当只增删里面的 <i>，容器本身常驻（CSS 已给固定 height）');
});

test('⑩-③ kicker 固定行高（拉丁与中文的行盒高度必须一致）', () => {
  const css = readCss('app/css/layouts.css');
  const k = css.match(/\.hero \.kicker\{[^}]*\}/);
  assert.ok(k, '找不到 .hero .kicker 规则');
  assert.ok(/line-height:\s*\d+px/.test(k[0]),
    '.hero .kicker 的 line-height 不是固定像素值 —— 用 normal 时行盒高度由字体度量决定，'
    + '实测拉丁 "Daily Mix" 是 11px、中文「无限漫游」是 13px，'
    + '运行时换文案会让 hero 长高 2px。必须写死成两者中较大的那一档');
});

/* ============================================================
   ⑪ 六条真机缺陷（1.6.0 第四轮）
   ============================================================
   每一条都注明变异方向 —— 把修法退回去，这条必须变红。
   ============================================================ */

test('⑪-① 分类 chip 条不能有纵向可滚内容（44px 热区必须被 padding 收进容器）', () => {
  const css = readCss('app/css/layouts.css');
  /*
   * 判据不是「有没有 overflow-x」，而是**纵向有没有可滚余量**。
   * 成因是 `.chip::after` 的 44px 热区（base.css）在 26px chip 上
   * 上下各溢出 9px；容器只要没把这 9px 用 padding 收进去，
   * overflow-x:auto 就会把 overflow-y 隐式变成 auto，手指上下滑就能拖动整条。
   * 真浏览器实测：clientHeight 30 / scrollHeight 35，差 5px。
   *
   * 变异方向：把 padding 改回 `0 18px 4px`（纵向 0），本条立刻红。
   */
  ['#catChips', '#catHotChips'].forEach((sel) => {
    const re = new RegExp(sel.replace('#', '\\#') + '\\{[^}]*\\}');
    const m = css.match(re);
    assert.ok(m, `找不到 ${sel} 规则`);
    const block = m[0];
    const pad = block.match(/padding:\s*([^;]+);/);
    assert.ok(pad, `${sel} 没有 padding —— 44px 热区的纵向溢出没被收回容器内`);
    const parts = pad[1].trim().split(/\s+/);
    /*
     * padding 简写：1 值 = 四边；2 值 = 上下/左右；3 值 = 上/左右/下；
     * 4 值 = 上/右/下/左。不能只看第一个数字 —— `0 18px 4px` 的第一段
     * 是 0，而它是上下值，会被误判成「有纵向 padding」。
     */
    const top = parseFloat(parts[0]);
    const bottom = parts.length >= 3 ? parseFloat(parts[2]) : top;
    assert.ok(top >= 9 && bottom >= 9,
      `${sel} 的纵向 padding 是 ${top}px/${bottom}px，不足 9px —— `
      + 'chip 的 44px 热区会溢出容器，纵向变成可滚动，手指能上下拖动这一行');
  });
});

test('⑪-② 「试试这些」不能只取曲库（没播过歌时曲库为空）', () => {
  const app = readJs('app/js/app.js');
  /*
   * 上一版的写法是 `$('#recList').innerHTML = Store.all().slice(0,4)…`
   * —— 全新安装、没导入也没播过任何歌时曲库为空，这一块就是一片空白，
   * 正是用户报的现象。现在必须走 loadRecTries()（榜单热歌 + 本地兜底链）。
   *
   * 变异方向：把 renderSearchDefaults 里的 loadRecTries() 换回
   * Store.all().slice(...) 直写 innerHTML，本条立刻红。
   */
  const rsd = app.match(/function renderSearchDefaults\(\)[\s\S]*?\n  \}/);
  assert.ok(rsd, '找不到 renderSearchDefaults()');
  assert.match(rsd[0], /loadRecTries\(\)/,
    'renderSearchDefaults 没有调 loadRecTries() —— 「试试这些」又变回只取曲库，'
    + '没播过歌的用户会看到一片空白');
  assert.equal(/\$\('#recList'\)\.innerHTML\s*=/.test(rsd[0]), false,
    'renderSearchDefaults 里还在直写 #recList.innerHTML —— 那条路径只取 Store.all()，'
    + '曲库为空时整块空白');

  /*
   * 数据源必须是榜单曲目。toplist() 只返回榜单摘要（无曲目），
   * 所以必须再调一次 playlistTracks —— 少了这一步渲染出来的是空列表。
   */
  const lrt = app.match(/async function loadRecTries\(\)[\s\S]*?\n  \}/);
  assert.ok(lrt, '找不到 loadRecTries()');
  assert.match(lrt[0], /playlistTracks\(/,
    'loadRecTries 没有调 playlistTracks —— toplist() 只给榜单摘要，拿不到歌');

  /* 播放上下文与播放历史同构：点行就用当前展示的那份列表 */
  assert.match(app, /closest\('#recList'\)\s*\?\s*\(App\._recTriesShown/,
    '点「试试这些」的行时播放上下文不是它展示的那份列表 —— '
    + '会退回整份曲库，与「功能与播放历史类似」的要求不符');
  assert.match(app, /_recTriesShown \|\| \[\]\)\.find\(/,
    'findTrack 没有登记 _recTriesShown —— 榜单曲目只活在内存里，'
    + '不登记会让点行时 findTrack 返回 null、静默无反应');
});

test('⑪-③ 网格列必须 minmax(0,1fr)，否则 min-content 撑破容器', () => {
  const cssLayout = readCss('app/css/layouts.css');
  const cssResp = readCss('app/css/responsive.css');
  const grab = (src, file) => {
    const m = src.match(/^\.grid\{[^}]*\}/m);
    assert.ok(m, `${file} 里找不到 .grid 规则`);
    return m[0];
  };
  /*
   * `1fr` 的隐含下限是 min-content：列内有不可断行的内容（歌手卡的
   * 56px 圆头像 + 单行省略号副行）时列宽被撑到超过容器，整个网格溢出。
   * 真浏览器实测（内容宽 462）：列宽被算成 231.016 / 237.922，
   * 第二列右边缘 499 —— 越过 481 的容器边界，右边那列被裁到屏幕外。
   *
   * 变异方向：改回 `repeat(2,1fr)` / `repeat(var(--grid-cols),1fr)`，
   * 本条立刻红。
   */
  [['layouts.css', cssLayout], ['responsive.css', cssResp]].forEach(([file, src]) => {
    const rule = grab(src, file);
    assert.match(rule, /minmax\(0\s*,\s*1fr\)/,
      `${file} 的 .grid 列定义没有 minmax(0,1fr) —— `
      + '1fr 的 min-content 下限会被歌手卡的头像顶开，网格溢出到屏幕右侧');
    assert.equal(/grid-template-columns:[^;]*\b1fr\b[^;]*minmax/.test(rule), false,
      `${file} 的 .grid 同时写了裸 1fr 与 minmax，写法互相冲突`);
  });
});

test('⑪-④ 圆点条目必须是完整闭合的 <i>（开标签不能漏掉 >）', () => {
  const app = readJs('app/js/app.js');
  /*
   * 上一版的模板是 `<i data-hi="${i}"${…}</i>` —— 数量插值与 class 条件
   * 之间漏了一个 `>`。产出的字符串是
   *   `<i data-hi="0" class="on"</i><i data-hi="1"</i>…`
   * 浏览器把它解析成「一个 <i>，属性里带 < 和 i」，后两个圆点成了第一个的
   * 子节点。源码里 3 个圆点、DOM 里只有 1 个，而且那 1 个是 16px 宽的
   * 选中态圆角条 —— 这就是用户看到的「切换条显示错误」。
   *
   * 判据不能只看 CSS 高度（⑩-② 那条查的是高度，它对这个错是绿的）。
   * 这里直接量模板字符串本身的形状：每个 `<i ...>` 都要以 `>` 收尾。
   *
   * 变异方向：把 `></i>` 改回 `</i>`，本条立刻红。
   */
  const line = app.match(/dots\.innerHTML = keys\.map\([\s\S]*?\n/);
  assert.ok(line, '找不到圆点条渲染那一行');
  assert.match(line[0], /\}\s*>\s*<\/i>/,
    '圆点模板的开标签没有 `>` 收尾 —— 浏览器会把后续 <i> 全塞进第一个里，'
    + 'DOM 里只剩一个圆点（而且是 16px 选中态），正是「切换条显示错误」');
  assert.equal(/data-hi="\$\{i\}"\$\{[^}]*\}\s*<\/i>/.test(line[0]), false,
    '圆点模板仍写成 `data-hi="${i}"${…}</i>`（缺 `>`）');
});

test('⑪-⑤ 三张 hero 的主标题高度必须一致（按钮不许上下跳）', () => {
  const css = readCss('app/css/layouts.css');
  /*
   * 三张卡的主标题行数不同（第 1 张有 <br> 恒两行、第 3 张「雷达」一行），
   * 而 hero 高度按内容撑开 → 标题少一行，副标题和按钮就一起上移一行。
   * 真浏览器实测按钮 y：roam 219.3 / relax 190.3 / radar 219.3，差 29px。
   *
   * 修法给 .hero h2 钉两行高度（em 单位，随响应式的字号变化）。
   *
   * 变异方向：删掉 min-height，本条立刻红。
   */
  const h2 = css.match(/\.hero h2\{[^}]*\}/);
  assert.ok(h2, '找不到 .hero h2 规则');
  assert.match(h2[0], /min-height:\s*calc\(\s*[\d.]*em\s*\*\s*2\s*\)/,
    '.hero h2 没有「两行高」的 min-height —— 一行标题的卡片会把按钮拖高一行'
    + '（实测差 29px），左右滑动时按钮上下窜');
});

test('⑪-⑥ 扫码登录：「使用客户端登录」不展示（真机实测该路由走不通）', () => {
  const app = readJs('app/js/app.js');
  const bridge = fs.readFileSync(path.join(ROOT,
    'android/app/src/main/java/com/ripple/app/HttpBridge.java'), 'utf8');
  const act = fs.readFileSync(path.join(ROOT,
    'android/app/src/main/java/com/ripple/app/MainActivity.java'), 'utf8');

  /*
   * 这条护栏在 1.6.0 里翻过一次面，必须写清楚为什么。
   *
   * ===== 上一版（已作废）：装了客户端就显示按钮 =====
   * 原实现假设「网易云 Android 客户端接受外部塞进来的
   * https://music.163.com/login?codekey=<unikey>」，于是用
   * queryIntentActivities 判有没有客户端，有就显示一颗按钮把链接交给它。
   *
   * ===== 真机实测（2026-12-12，本机 Android，已装最新版网易云）=====
   * 这个假设是错的，三条独立证据：
   *   ① `cmd package query-activities -a VIEW -c BROWSABLE
   *      -d "https://music.163.com/login?codekey=..."` 只匹配到 **浏览器**，
   *      网易云 0 条 —— 它的 https intent-filter 只声明了 audio/* 等 MIME，
   *      普通 https 链接匹配不上；
   *   ② 即使 am start -n RedirectActivity 硬塞给它，它也**转手打开浏览器**
   *      （落到 c.163.com/m/login?codekey=），自己不进确认页；
   *   ③ `orpheus://login?codekey=` 能匹配到客户端、也能拉起，但只停在
   *      开屏广告 → 主界面，**没有登录确认页**。
   *
   * 结论：客户端只认自己「扫一扫」出来的码，不接受外部 app 递进来的链接。
   * 那条按钮承诺的是客户端做不到的事，所以整条功能先不展示。
   *
   * ===== 这条护栏现在守什么 =====
   * 守「不要再把这条走不通的路重新加回来」—— 三段都要空：
   * 前端按钮 / 桥方法 / 原生实现。任何一段回来，本条红。
   *
   * 变异方向（已实测能红）：把 <button id="qrClient"> 加回 app.js，
   * 或把 hasNeteaseClient() 加回 HttpBridge/MainActivity。
   */
  assert.equal(/id="qrClient"/.test(app), false,
    '扫码登录弹窗里又出现了「使用客户端登录」按钮 —— 真机实测这条路由走不通'
    + '（客户端不接受外部传入的 codekey 链接），点了只会打开浏览器');
  assert.equal(/hasClient\s*\(\s*\)/.test(app), false,
    '前端又有了 hasClient() 判据 —— 说明那条按钮正在被接回来');
  assert.equal(/openNeteaseLogin/.test(app), false,
    '前端又在调用 openNeteaseLogin() —— 这条路径实测拉不起登录页');
  assert.equal(/hasNeteaseClient|openNeteaseLogin/.test(bridge), false,
    'HttpBridge 又把网易云客户端登录两个方法加回来了');
  assert.equal(/hasNeteaseClient|openNeteaseLogin|NCM_LOGIN_HOST/.test(act), false,
    'MainActivity 又把网易云客户端登录实现加回来了 —— 加回来之前请先看本条'
    + '注释里的三条真机证据，别在没有新证据的情况下重开这条路');

  /*
   * 反面确认：扫码登录本身还在（不能因为撤一条出口把整个登录搞没了）。
   */
  assert.match(app, /login_qr_key/, '扫码登录的取 key 步骤不见了');
  assert.match(app, /login_qr_check/, '扫码登录的轮询步骤不见了');
  assert.match(app, /id="qrRefresh"/, '「刷新二维码」按钮不见了 —— 扫码登录不该被这次改动殃及');
});

/* ============================================================
   ⑪-⑦ 播放页的歌手名必须可点（rememberOnline 不能丢 artistIds）
   ============================================================
   真机反馈：「播放器里面的歌手名字点不了」。

   根因不是 binder 没绑，而是**数据在缓存里被削掉了**：
   rememberOnline() 只抄 11 个字段写进 onlineCache，丢掉了
   albumId / artistIds；而 findTrack() 优先返回 onlineCache 里那份 ——
   所以一首歌唱过一遍之后，播放页拿到的就是没有 artistIds 的对象，
   artistLinkHTML() 按设计退回纯文本（宁可不给入口也不给死链），
   用户看到的就是「点了没反应」。

   这一条是**行为级**：真把两个函数抽出来、真喂一份曲目对象，
   验「写进缓存的那份能不能渲染出可点的 <a>」。只 grep 源码证明不了
   字段真的被抄进去了 —— 那正是上一版「看起来有这段代码」的盲区。

   变异方向：把 rememberOnline 里的 albumId / artistIds 两行删掉，本条红。
   ============================================================ */

test('⑪-⑦ 播放页歌手名可点：onlineCache 记录必须留住 artistIds', () => {
  const src = read('app/js/app.js');

  /* 从源码里抽出函数声明（按大括号配对，避免正则截断嵌套） */
  const extractFn = (name) => {
    const i = src.indexOf('function ' + name + '(');
    assert.ok(i >= 0, 'app.js 里找不到 function ' + name + '()');
    let depth = 0, started = false;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (c === '{') { depth++; started = true; }
      else if (c === '}') { depth--; if (started && depth === 0) return src.slice(i, j + 1); }
    }
    assert.fail('function ' + name + '() 的大括号不配对');
  };

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const artistLinkHTML = new Function('esc',
    extractFn('artistLinkHTML') + '\nreturn artistLinkHTML;')(esc);
  const hasArtistIds = new Function(
    extractFn('hasArtistIds') + '\nreturn hasArtistIds;')();

  const track = {
    id: 'ne_1', source: 'online', neId: 1, title: 'T', artist: '周杰伦 / 李硕',
    album: 'A', duration: 100, cover: 'c', format: 'MP3 320k', vip: false,
    albumId: 555, artistIds: [6452, 12010120],
  };

  /* 真跑 rememberOnline，拿它真正写进 onlineCache 的那份记录 */
  const Store = { state: { onlineCache: [] }, save() {} };
  const rememberOnline = new Function('Store',
    extractFn('rememberOnline') + '\nreturn rememberOnline;')(Store);
  rememberOnline(track);
  const rec = Store.state.onlineCache[0];

  assert.ok(rec, 'rememberOnline 没有往 onlineCache 写记录');
  assert.deepEqual(rec.artistIds, [6452, 12010120],
    'onlineCache 里的记录丢了 artistIds —— 播过一次的歌，播放页歌手名会退回纯文本，'
    + '用户点它没有任何反应（真机 bug 的原根因）');
  assert.equal(rec.albumId, 555,
    'onlineCache 里的记录丢了 albumId —— 歌曲详情面板会每次多打一次 song_detail');

  /* 端到端：这份记录必须能渲染出可点的链接 */
  assert.equal(hasArtistIds(rec), true,
    '缓存记录被判成「没有歌手 id」—— 播放页不会生成 <a>');
  const html = artistLinkHTML(rec);
  assert.match(html, /<a class="r-ar" href="#" data-artist-id="6452"/,
    '缓存记录渲染出的歌手名不是可点链接 —— 这正是「播放器里面歌手名字点不了」的现象');

  /*
   * 反面：真的没有 id 的老曲目必须退回纯文本，绝不能渲染死链。
   * 这条防「为了让歌手名可点，干脆无脑输出 <a>」的错误修法 ——
   * 那会生成点了没反应的假链接，比没有入口更糟。
   */
  const legacy = { id: 'ne_2', source: 'online', neId: 2, title: 'T',
    artist: 'A / B', album: '', duration: 1, cover: '', format: '', vip: false };
  assert.equal(hasArtistIds(legacy), false, '没有 id 的老曲目不该被判成可点');
  assert.equal(/<a class="r-ar"/.test(artistLinkHTML(legacy)), false,
    '没有 id 的老曲目被渲染成了链接 —— 点了不会有任何反应');

  /*
   * 读取侧兜底：播放页对「没有 id 的在线曲目」要补一次 song_detail，
   * 否则升级前就已经落盘的老缓存永远修不好。
   */
  const renderNp = extractFn('renderNP');
  assert.match(renderNp, /!hasArtistIds\(t\)[\s\S]{0,200}ensureTrackIds\(t\)/,
    'renderNP 没有对「缺 id 的老曲目」补 song_detail —— 升级前落盘的旧缓存'
    + '会永远点不了（写入侧修好只对以后新播的歌生效）');
});

/* ===========================================================================
 * ⑬ macOS 包：从「不出」到「出」
 * ===========================================================================
 *
 * 1.3.x～1.5.x 一直是「能编但不发」，理由写在 desktop/README.md 里：
 * 未签名包会被 Gatekeeper 拦、没人能验证、不发没验证过的东西。
 *
 * 1.6.0 改了另一半前提（有人能测了），于是 macOS 进打包矩阵。
 * 但这带来一组**很容易在下次改动里静默丢失**的东西：
 *
 *   · 矩阵里有 macos，但打包装的是 conf 里的 targets（deb/appimage/nsis）
 *     → macOS 那趟跑完一个 .dmg 都没有；
 *   · dmg/app 被写进 tauri.conf.json → Linux / Windows 的 bundler 直接红
 *     （tauri 对不支持的 target 是硬失败，不是跳过）；
 *   · release job 的 find 只捞 deb/AppImage/exe → dmg 永远挂不上 Release，
 *     而「产物数 >= 5」的门槛照样能满足，于是**静默少一个平台**。
 *
 * 第三条尤其值得单独钉：它与 1.4.1 那次「linuxdeploy 工具被当成产物」
 * 是同一个 find 的两种错法 —— 一次是多收了不该收的，一次是少收了该收的。
 * 所以这里不只断言「有 dmg」，还断言**乐观门槛跟着涨**，否则缺一个平台
 * 也发现不了。
 *
 * 变异方向：
 *   ① 删掉 matrix 里的 macos-latest → 红；
 *   ② 把 dmg/app 写进 tauri.conf.json 的 targets → 红；
 *   ③ 从收拢 find 里删掉 -name '*.dmg' → 红；
 *   ④ 把产物数门槛改回 5 → 红。
 */
test('⑬ macOS 包：矩阵有 macos、targets 不写进共用 conf、dmg 被收拢且门槛跟着涨', () => {
  const yml = read('.github', 'workflows', 'desktop-build.yml');
  const conf = JSON.parse(read('desktop', 'src-tauri', 'tauri.conf.json'));

  /* ① 打包矩阵里必须有 macos-latest */
  assert.match(yml, /-\s*os:\s*macos-latest/,
    'bundle 的 matrix.include 里没有 macos-latest —— macOS 包不会产出');

  /* ② dmg / app 不能出现在共用的 tauri.conf.json 的 targets 里。
   *
   * 理由：conf 是三平台共用的，而 tauri 对「本平台不支持的 target」是
   * 硬失败。写进去 Linux/Windows 就会红在 bundler 阶段 —— 一个「想让 macOS
   * 出包」的改动，代价是三端全都编不出来。
   */
  const targets = (conf.bundle && conf.bundle.targets) || [];
  assert.ok(!targets.includes('dmg'),
    'dmg 被写进了 tauri.conf.json 的 bundle.targets —— 那是三平台共用的配置，'
    + 'tauri 对不支持的 target 是硬失败，Linux/Windows 会在 bundler 阶段直接红。'
    + 'macOS 的 target 必须在 CLI 上用 --bundles 传');
  assert.ok(!targets.includes('app'),
    'app 同上：不能进共用 conf');
  assert.match(yml, /--bundles app,dmg/,
    'macOS 那一步必须用 --bundles app,dmg 显式指定（conf 里不能写）');

  /* ③ release job 收拢产物时必须捞 .dmg */
  const iFind = yml.indexOf('find dist -type f');
  assert.ok(iFind > 0, '找不到收拢安装包的 find');
  const seg = yml.slice(iFind, yml.indexOf('echo "=== release/ ==="', iFind));
  assert.match(seg, /-name '\*\.dmg'/,
    '收拢安装包的 find 没有 -name \'*.dmg\' —— macOS 的 DMG 装不进 Release。'
    + '注意这与 1.4.1「多收了 linuxdeploy 工具」是同一个 find 的相反错法');
  /* 原有的三类不能因此被挤掉（回归保护） */
  assert.match(seg, /-name '\*\.deb'/, '仍要收 deb');
  assert.match(seg, /-name '\*\.AppImage'/, '仍要收 AppImage');
  assert.match(seg, /-name '\*-setup\.exe'/, '仍要收 setup.exe');
  /* 工具目录的排除不能丢（1.4.1 的老护栏，这里复查一遍） */
  assert.match(seg, /-not -path '\*\/bundle\/appimage\/tools\/\*'/,
    '1.4.1 的排除条件丢了 —— Tauri 的 linuxdeploy 工具会被当成产物挂上去');

  /* ④ 产物数门槛必须跟着涨。
   *
   * 这条是「静默少一个平台」的真正防线：门槛还是 5 的话，即使 dmg 完全
   * 没产出，release job 也照样通过（apk + 2 个 linux + 2 个 windows = 5）。
   * 抬头看 count 的注释就知道预期是 7，这里钉住「不低于 6」。
   */
  const m = /if \[ "\$COUNT" -lt (\d+) \]/.exec(yml);
  assert.ok(m, '找不到产物数门槛的断言');
  assert.ok(Number(m[1]) >= 6,
    '产物数门槛还是 ' + m[1] + ' —— macOS 的 dmg 缺失时这条检查无法发现'
    + '（apk + linux tar.gz + windows zip + deb + AppImage + exe 正好 5 个就能过）');
});

/* ===========================================================================
 * ⑭ 变量名后面不许直接跟多字节字符（macOS 的 bash 3.2 会把它并进变量名）
 * ===========================================================================
 *
 * 首次 macОS 打包就红在这条上，日志只有一行：
 *
 *     run-before-build.sh: line 42: f?: unbound variable
 *
 * 出事的写法是：
 *
 *     echo "[before-build] 找到 $f（cwd=$(pwd)）"
 *
 * 在 bash 4/5（Linux、Windows 上的 Git Bash）里完全正常。但在 **macOS 自带的
 * bash 3.2**（2007 年的版本，Apple 因为 GPLv3 一直不升级）里，全角括号「（」
 * 的首字节 0xEF 属于高位字节，3.2 的变量名扫描会把它当成变量名的一部分，
 * 于是变量名变成 `f` + 0xEF —— 而 `set -u` 下这个变量不存在，直接
 * `unbound variable` 退出。
 *
 * 也就是说：**一句中文提示语里的全角括号，让整个 macOS 打包挂掉**，
 * 而且报错信息里那个 `f?` 看起来完全不像与其后的中文有关。
 *
 * 这个坑所有桌面端脚本都踩得到（它们是同一套中文提示语风格），所以这条
 * 判据扫的是仓库里**全部 .sh**，不只出事的那个文件。
 *
 * 修法是最朴素的一种：给变量名加花括号 —— `${f}（` 在哪个 bash 版本上都无歧义。
 *
 * 变异方向：把任意一处 `${VAR}` 还原成 `$VAR` 且后面紧跟全角标点 → 红。
 */
test('⑭ shell 脚本里变量名后紧跟多字节字符必须写成 ${VAR}（macOS bash 3.2）', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (name === 'node_modules' || name === '.git' || name === 'target') continue;
      const rel = dir ? dir + '/' + name : name;
      const st = fs.statSync(path.join(ROOT, rel));
      if (st.isDirectory()) walk(rel);
      else if (name.endsWith('.sh')) files.push(rel);
    }
  };
  walk('');
  assert.ok(files.length >= 5, '没扫到几个 .sh —— 遍历逻辑可能失效了，实际 ' + files.length);

  /* 变量名后面紧跟「多字节字符」：这里只点名本仓库实际会用到的那些全角标点与汉字。
   * 不写成「所有非 ASCII」是刻意的：`$f中` 这种写法本来就极少见，而
   * 把判据放宽到全部非 ASCII 会让「$_ 后面跟中文」这类正常代码误报。 */
  const MB = '（），、：；！？「」【】《》·…—';
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const lines = src.split(/\r?\n/);
    lines.forEach((line, i) => {
      /*
       * 只看**未加花括号**的变量引用：`$NAME` 后面紧接一个多字节字符。
       * `\$\{` 天然不匹配（花括号在变量名之后、多字节字符之前）。
       * 跳过整行注释：注释不会被 shell 执行，写 `$x（` 也无害 ——
       * 这条判据要抓的是**真的会被展开**的地方，不是文档。
       */
      if (/^\s*#/.test(line)) return;
      const re = new RegExp('\\$([A-Za-z_][A-Za-z0-9_]*)(?=[' + MB + '])');
      const m = re.exec(line);
      if (m) bad.push(f + ':' + (i + 1) + '  $' + m[1] + '（应为 ${' + m[1] + '}）');
    });
  }

  assert.deepEqual(bad, [],
    '这些地方在 macOS 自带的 bash 3.2 上会把全角字符的首字节并进变量名，'
    + '在 set -u 下直接 unbound variable（首次 macOS 打包就是这样红的）：\n  '
    + bad.join('\n  '));
});

/* ===========================================================================
 * ⑮ beforeBuildCommand 的入口脚本不许用只有 bash 4+ 才有的语法
 * ===========================================================================
 *
 * ⑭ 是「某个具体写法被 bash 3.2 解析坏」；这一条守的是**同一个文件**里
 * 更要紧的一类：macOS runner 上 `bash run-before-build.sh` 用的是系统
 * bash 3.2，所以这个脚本（以及它 exec 的 build-frontend.sh）不能用
 * bash 4 才有的东西 —— 用了的话报错发生在打包**之前**，
 * 表现为「找不到 .app」，而真因藏在几十行之上。
 *
 * 明确禁掉三样（都是 bash 4+）：
 *   · 关联数组 declare -A / typeset -A
 *   · ${var,,} / ${var^^} 大小写转换
 *   · mapfile / readarray
 */
test('⑮ macOS 会用 bash 3.2 执行 beforeBuildCommand —— 入口脚本不许用 bash 4+ 语法', () => {
  const entry = read('desktop', 'run-before-build.sh');
  const front = read('desktop', 'build-frontend.sh');

  const banned = [
    { re: /\bdeclare\s+-A\b|\btypeset\s+-A\b/, why: '关联数组是 bash 4+（bash 3.2 没有）' },
    { re: /\$\{[A-Za-z_][A-Za-z0-9_]*(\^\^|,,)\}/, why: '大小写转换 ${x^^}/${x,,} 是 bash 4+' },
    { re: /\b(mapfile|readarray)\b/, why: 'mapfile / readarray 是 bash 4+' },
  ];
  const bad = [];
  for (const [name, src] of [['desktop/run-before-build.sh', entry], ['desktop/build-frontend.sh', front]]) {
    for (const b of banned) {
      if (b.re.test(src)) bad.push(name + ' 用了 ' + b.why);
    }
  }
  assert.deepEqual(bad, [],
    'macOS 的 beforeBuildCommand 由**系统 bash 3.2** 执行（Apple 因 GPLv3 一直没升级）：\n  '
    + bad.join('\n  '));
});
