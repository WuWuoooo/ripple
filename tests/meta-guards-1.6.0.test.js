/*
 * 1.6.0 的两条**元护栏**——它们不测某个具体功能，而是测「上一个 bug 的
 * 形状会不会再回来」。
 *
 * ============================ 为什么需要这个文件 ============================
 *
 * 1.6.0 的代码审查（docs/code_review_record/zh/代码审查_1.6.0.md）在
 * §8「变异实验表」里给出 23 个变异，其中 2 条是**假绿**：
 *
 *   · M22 扫码登录：判据只查 `app.js` 里的 `id="qrClient"`，不查 index.html
 *     → 把按钮加回 HTML，判据照样绿，而按钮真的会出现在界面上。
 *   · M23 远程容器：判据只认「X.textContent = 变量」，而 1.6.0 新增的
 *     9~14 个远程容器全走 setMaybeRemoteText（形参被静默免检）
 *     → 把 true 改成 false，三套测试 75 条全绿。
 *
 * 两条假绿指向**同一个形状**：「判据只覆盖了一种改回来的方式」。
 * 所以报告 §9 建议立一条与「不许拿可见文案做判据」同级的硬规矩：
 *
 *   > 同一渲染目标只允许一个入口函数；同一实体只允许一个模板函数；
 *   > 新容器必须登记进 findTrack 的查找链。
 *
 * 并配元护栏。本文件就是那两条元护栏：
 *
 *   ① JS 里切了的 class 名，CSS/HTML 里必须有
 *      —— 挡 H-8 那类病（`heroSnapTo` 切 `.no-transition`，而 CSS 里
 *      从来没有这个类 → 「瞬时定位」实际一直在播过渡动画，
 *      而且这个缺陷在仓库里躺了整整一版没人发现）。
 *
 *   ② 渲染「曲目列表」的容器，必须登记进 findTrack 的查找链
 *      —— 挡 H-1 那类病（1.6.0 歌手页 #arList 渲染得好好的，点歌
 *      却静默无反应，因为 findTrack 没登记 _arCur）。
 *
 * ============================ 判据取向 ============================
 *
 * 两条都**不做模糊扫描**。报告 §9 明确说「这条护栏本身需要维护名单，
 * 但名单漂移正是它要抓的东西」—— 所以名单是显式声明，
 * 每条都必须写清「为什么这一条这样处理」。宁可让人来加一行，
 * 也不要用正则猜（猜出来的误报会把人训练成「看到红就加白名单」，
 * 判据很快被掏空）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/*
 * 剥注释必须用**构建期同一个词法器**。
 *
 * ⚠️ 这一条是本轮的实战教训（组长实测踩到）：tests/release-1.6.0.test.js
 * 里那份手写的简化 stripComments 是**坏的** —— 它把行内反引号当成模板串
 * 起点，遇到注释里写 `` `foo()` `` 这种行内代码，就会把后面一大段
 * 真代码当字符串吞掉。表现是最阴险的一种：判据**看着对、变异后却不变红**。
 *
 * scripts/strip-comments.js 的 tokenize() 正是打包时用来剥注释的那份，
 * 它同时处理引号、模板串、正则字面量与除号的消歧。判据与构建同源，
 * 才能保证「测试看到的代码 = 打包进去的代码」。
 */
const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

/* ============================================================
   ① class 名：JS 里切的，CSS/HTML 里必须有
   ============================================================ */

test('JS 里 classList.add/remove/toggle 的字面类名，必须在 CSS 或 index.html 里存在', () => {
  /*
   * 变异方向（H-8 原样复刻）：把 `heroSnapTo` 里的
   *   track.classList.add('dragging')  /  remove('dragging')
   * 改成 `'no-transition'`（CSS 里不存在的类）→ 本用例必须红。
   * 1.6.0 之前的真实代码就是这样，而它下一行还要靠 `void track.offsetWidth`
   * 强制 reflow —— 类不生效时那段 reflow 完全白做，用户看到的是
   * 「圆点已经跳过去了，轨道还在慢慢飘」，很难归因。
   */

  /*
   * 扫描范围：app/js/ 下**每一个** .js 文件，不只 app.js。
   *
   * 为什么必须全扫：H-8 的病根是「切类」与「定义类」分居两个文件，
   * 只扫 app.js 就会漏掉 player.js / recognize.js 里同样的错。
   * 忽略 node_modules 与 lang/（语言包里没有 classList 调用，
   * 但万一有也没关系 —— 它同样该被这条判据覆盖）。
   */
  const jsDir = path.join(ROOT, 'app', 'js');
  const jsFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js')).sort();
  assert.ok(jsFiles.length >= 8,
    'app/js 下只找到 ' + jsFiles.length + ' 个 .js —— 取样范围不对');

  /*
   * 「CSS 或 index.html 里有」的判据：
   *
   *   · CSS：出现 `.类名` 形式的**选择器**。后面不能紧跟标识符字符，
   *     否则 `.on` 会命中 `.once`（本仓库真有 `.once` 这种类）。
   *     转义正则元字符（类名里可能带 `-`，虽然 `-` 在字符类外不算元字符，
   *     但统一转义更稳）。
   *
   *   · index.html：出现在某个 class="…" 属性值里。同样要做前后边界判断
   *     —— `class="row on"` 里 `on` 要能命中，`class="row once"` 里
   *     `on` 不能命中。
   *
   * 为什么不查 `.js` 里的 `className = '…'` 动态拼接：那类写法里的类名
   * 是运行时算出来的，静态判不了。它们自然也不会被这条判据扫到
   * （我们只收 classList.add/remove/toggle 的**字面量**实参），
   * 所以不存在「因为判不了就误报」的问题。
   */
  const cssFiles = fs.readdirSync(path.join(ROOT, 'app', 'css'))
    .filter((f) => f.endsWith('.css')).sort();
  assert.ok(cssFiles.length >= 3, 'app/css 下的 .css 少于 3 个 —— 取样范围不对');
  const CSS_ALL = cssFiles
    .map((f) => stripJs(read('app', 'css', f), 'keep-lines')).join('\n');
  const HTML = read('app', 'index.html');

  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inCss = (name) => new RegExp('\\.' + escRe(name) + '(?![\\w-])').test(CSS_ALL);
  const inHtml = (name) =>
    new RegExp('class="[^"]*(?:^|\\s)' + escRe(name) + '(?=[\\s"])').test(HTML);

  /*
   * 已知欠债白名单：**没有 CSS 规则是有意的**。
   *
   * 每一条都必须写清「为什么这里没有 CSS 是对的」—— 不能写「待补」。
   * 写「待补」等于把判据变成一张待办清单，而待办清单会慢慢变成
   * 「反正它一直在那里」的背景噪声（那正是本仓库最反对的失败模式）。
   *
   * 这三条都由组长（Lead）亲自核查并确认是存量、非本轮引入：
   */
  const NO_CSS_BY_DESIGN = new Map([
    [
      'free',
      '歌词面板「手指一碰就脱离自动跟随」的**状态锚点**。实际行为由 JS 变量 '
      + '_lyricTouch / lyricFollow 决定，class 只是给外部（测试/调试）一个可读的'
      + '状态标记，没有视觉规则是有意的 —— 脱离跟随时不该改变任何外观。'
      + '全仓 CSS 对 free 零命中，且 1.6.0 之前就是这样。',
    ],
    [
      'grp-fold',
      '设置分组的「已被 JS 接管折叠」标记，配合 grp.dataset.grpName 使用。'
      + '真正的样式锚是 `.grp-open`（base.css 里的圆角/箭头/高度过渡规则），'
      + 'grp-fold 本身不需要任何 CSS —— 加了反而会让人以为折叠样式挂在它上面。'
      + '同样是 1.6.0 之前的存量。',
    ],
  ]);

  /* 收集字面类名：只认 add/remove/toggle 的第一个实参是引号字面量 */
  const found = new Map();   // 类名 -> { file, line }
  for (const file of jsFiles) {
    const code = stripJs(read('app', 'js', file), 'keep-lines');
    /*
     * 用行号对齐的剥离版扫，报错才能给出可点的位置。
     * `classList.add('a b')` 这种一次传多个类的写法按空白拆开。
     */
    const re = /classList\.(?:add|remove|toggle)\(\s*(['"])([^'"]*)\1/g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const line = code.slice(0, m.index).split('\n').length;
      for (const name of m[2].split(/\s+/)) {
        if (!name) continue;
        if (!found.has(name)) found.set(name, { file, line });
      }
    }
  }

  /* 反向自证：一个都没扫到说明正则跟代码脱节了，这条判据会永远绿 */
  assert.ok(found.size >= 20,
    '只扫到 ' + found.size + ' 个 classList 字面类名（预期 ≥20）—— '
    + '扫描正则已经匹配不上 app/js 的写法了，本判据失去意义');

  const missing = [];
  for (const [name, at] of [...found.entries()].sort()) {
    if (NO_CSS_BY_DESIGN.has(name)) continue;
    if (inCss(name) || inHtml(name)) continue;
    missing.push(name + '（' + at.file + ':' + at.line + '）');
  }

  assert.deepEqual(missing, [],
    '以下 class 名在 JS 里被切换，但 app/css/ 与 app/index.html 里**都不存在**：\n  '
    + missing.join('\n  ')
    + '\n\n这就是 1.6.0 的 H-8：`heroSnapTo` 切 `.no-transition` 而 CSS 里'
    + '从来没有这个类 —— 「瞬时定位」实际一直在播过渡动画，且没人发现。'
    + '\n修法二选一：① 把类名改成 CSS 里真实存在的那个；'
    + '② 如果这个类**本来就只当状态锚点、不需要样式**，'
    + '在 NO_CSS_BY_DESIGN 里登记它并写清「为什么没有 CSS 是对的」'
    + '（不许写「待补」）。');

  /*
   * 白名单自身也要被守住：登记了却**没人用**的条目会被当成
   * 「这里本来就允许」，慢慢变成第二轮误报的挡箭牌。
   */
  const stale = [...NO_CSS_BY_DESIGN.keys()].filter((n) => !found.has(n));
  assert.deepEqual(stale, [],
    'NO_CSS_BY_DESIGN 里登记的 ' + stale.join(' / ')
    + ' 在 app/js/ 里已经没有任何 classList 调用 —— '
    + '这条欠债已经还掉了（或用例漂了），请从白名单里删掉。'
    + '留着它只会让判据看起来比实际宽松。');
});

/* ============================================================
   ② 渲染曲目列表的容器，必须登记进 findTrack 的查找链
   ============================================================ */

test('渲染「可点击曲目行」的容器，必须能在 findTrack 的查找链里找到对应数据源', () => {
  /*
   * 变异方向（H-1 原样复刻）：把 findTrack 里
   *   `|| (_arCur && _arCur.hot || []).find(…)`
   * 两行删掉 → 本用例必须红。
   * 1.6.0 就是这样：歌手页把歌渲染得漂漂亮亮，点下去 findTrack 返回 null，
   * 于是「不播放、不弹 toast、不进播放页、没有日志」—— 主路径是死的。
   *
   * ============ 为什么这条不能靠「grep 源码里有 _arCur」 ============
   *
   * 报告 H-1 明确写：这条护栏必须**行为级**。但行为级需要一个能跑的
   * 歌手页 + 网络桩，成本高且脆。这里的折中是**结构级**：
   *
   *   把「渲染侧」的容器名单与「查找侧」的数据源名单都显式声明出来，
   *   做一致性比对 —— 渲染侧出现一个新容器、查找侧没登记 → 红。
   *
   * 它挡的是「新增了一个曲目列表页、忘了登记 findTrack」这一个**形状**
   * （1.3.8 的「试试这些」、1.6.0 的歌手页，同一个坑踩了两次）。
   * 它挡不住「登记了但接错数据源」—— 那交给行为级用例，
   * 两条并存，谁也不是谁的子集。
   */

  const APP = stripJs(read('app', 'js', 'app.js'), 'keep-lines');

  /*
   * ---- 渲染侧：会产出「可点击曲目行（data-id）」的容器 ----
   *
   * 名单怎么来的：扫 app.js 里所有 `X.innerHTML = …rowHTML(…)` /
   * `…gridHTML(…)` / 含 `data-id=` 模板的写入点，逐个解析出容器 id。
   * 这份显式名单是**声明**，新容器必须往这里加一行 —— 加的那一下
   * 就是提醒自己去 findTrack 补一条。
   *
   * 每条写明数据源，方便对照查找侧。
   */
  const RENDER_CONTAINERS = new Map([
    ['libList', '曲库列表（Store.all / 分组筛选）→ Store.byId + Store.cached'],
    ['recList', '「试试这些」榜单热歌 → App._recTriesShown'],
    ['plTracks', '歌单页曲目 → App._plCurrent.tracks'],
    ['arList', '歌手页热门 / 全部歌曲两个 tab → _arCur.hot / _arCur.songs'],
    ['npQueue', '播放队列面板 → Player.queue'],
    ['searchBody', '搜索结果（动态插入 #searchSongList）→ App.onlineResults + Store.all'],
    ['listView', '首页列表视图（兼容旧缓存页）→ Store.recent / Store.all'],
  ]);

  /*
   * 不参与比对的容器，每条都必须写清理由。
   *
   * 判据取向：**只有「它其实是另一个已登记容器的子节点 / 临时载体」才放行**，
   * 不能因为「这个不好判」就放行。
   */
  const NOT_A_TRACK_LIST = new Map([
    ['gridView', '首页网格视图：renderHome 用 gridHTML 渲染，'
      + '与 listView 同一份数据（Store.recent / Store.all），'
      + '实际查找链由 Store.byId / Store.cached 覆盖 —— 它不是独立的容器'],
    ['frag', 'appendSearchSongs 里的临时 div：行最终 appendChild 进 '
      + '#searchSongList（在 searchBody 内），本身不落地，'
      + '所以查找侧由 searchBody 一条覆盖'],
  ]);

  /* ---- 查找侧：把 findTrack 的 || 链解析成数据源列表 ---- */
  const ftMatch = /function findTrack\(id\)\s*\{([\s\S]*?)\n  \}/.exec(APP);
  assert.ok(ftMatch, '找不到 findTrack(id) —— 函数被改名/挪走了，请同步本用例');
  const FT_BODY = ftMatch[1];

  /*
   * 数据源识别：只看 `||` 后面的那段（`Store.byId(id)` 是第一段）。
   *
   * 每个数据源在源码里的**特征串**（按出现次数匹配，不要求唯一）：
   * 这样组长把写法从 `(App._x || [])` 改成 `App._x ?? []` 之类的重构
   * 不会误红 —— 判据钉的是「这个数据源有没有被登记」，不是它的语法形态。
   */
  const SOURCE_MARKERS = [
    ['App._recTriesShown', '「试试这些」榜单热歌'],
    ['App.onlineResults', '搜索结果'],
    ['App._dailyCache', '每日推荐'],
    ['App._plCurrent', '歌单页曲目'],
    ['_arCur', '歌手页曲目（hot / songs）'],
    ['Store.cached()', '本机曲库缓存'],
    ['Player.queue', '播放队列'],
    ['App.context', '当前播放上下文'],
    ['Store.byId(id)', '曲库按 id 直查（第一段）'],
  ];

  /* 渲染侧 -> 必须依赖的数据源标记（可以有多个，命中任一即可） */
  const CONTAINER_NEEDS = new Map([
    ['libList', ['Store.byId(id)']],
    ['recList', ['App._recTriesShown']],
    ['plTracks', ['App._plCurrent']],
    ['arList', ['_arCur']],
    ['npQueue', ['Player.queue']],
    ['searchBody', ['App.onlineResults', 'Store.byId(id)']],
    ['listView', ['Store.byId(id)']],
  ]);

  /* ---- 反向自证①：findTrack 的链真的被解析出来了 ---- */
  const present = SOURCE_MARKERS.filter(([m]) => FT_BODY.includes(m)).map(([m]) => m);
  assert.ok(present.length >= 8,
    'findTrack 里只认出 ' + present.length + ' 个数据源（预期 ≥8）—— '
    + '解析跟源码脱节了，本判据会永远绿。认出来的：' + present.join(', '));

  /* ---- 反向自证②：渲染侧名单里的容器必须真的还在渲染 ---- */
  for (const id of [...RENDER_CONTAINERS.keys(), ...NOT_A_TRACK_LIST.keys()]) {
    const alive = new RegExp('(?:\\$\\(\\\'#' + id + '\\\'|' + id + '\\b)')
      .test(APP);
    assert.ok(alive, '名单里的容器「' + id + '」在 app.js 里找不到了 —— '
      + '要么改名了、要么删了。请同步这份名单（登记一个不存在的容器'
      + '等于留一道空气防线）');
  }

  /* ---- 主判据：每个渲染容器，查找侧必须有对应数据源 ---- */
  const broken = [];
  for (const [container, why] of RENDER_CONTAINERS) {
    const need = CONTAINER_NEEDS.get(container);
    assert.ok(need, 'RENDER_CONTAINERS 里有「' + container + '」，'
      + '但 CONTAINER_NEEDS 里没写它依赖哪个数据源 —— 名单不自洽');
    const hit = need.find((marker) => FT_BODY.includes(marker));
    if (!hit) {
      broken.push(container + '（' + why + '）需要 ' + need.join(' 或 ')
        + '，但 findTrack 里没有');
    }
  }

  assert.deepEqual(broken, [],
    '以下容器渲染了可点击的曲目行，但 findTrack 的查找链里没有对应数据源：\n  '
    + broken.join('\n  ')
    + '\n\n后果就是 1.6.0 的 H-1：行渲染得好好的，点下去 findTrack 返回 null '
    + '→ 不播放、不弹 toast、不进播放页、没有日志（静默无反应）。'
    + '\n修法：在 findTrack 的 || 链里补一条，然后把容器加进本用例的 '
    + 'RENDER_CONTAINERS / CONTAINER_NEEDS —— 加的那一步就是提醒。');

  /*
   * 反向自证③：查找侧的每个数据源都必须**至少被一个容器用到**。
   *
   * 这条防的是另一个方向的漂移：容器删了、findTrack 里的分支留着 ——
   * 那种残留会让人以为「这条链在保护某个页面」，实际那个页面已经没了。
   * 它同时保证 SOURCE_MARKERS 这份名单不会变成一堆无人使用的死条目。
   */
  const usedMarkers = new Set();
  for (const need of CONTAINER_NEEDS.values()) need.forEach((x) => usedMarkers.add(x));
  /* Store.byId 是链首、App._dailyCache 等由 hero 首页用到，不在这份名单里命名 */
  const SOURCES_ALLOWED_UNUSED = new Set([
    'App._dailyCache', 'App.context', 'Store.cached()',
  ]);
  const orphan = present.filter((m) => !usedMarkers.has(m) && !SOURCES_ALLOWED_UNUSED.has(m));
  assert.deepEqual(orphan, [],
    'findTrack 里的这些数据源没有被任何已登记的渲染容器用到：' + orphan.join(', ')
    + ' —— 要么是某个容器从名单里漏了（请补进 RENDER_CONTAINERS），'
    + '要么是那段查找已经是死代码。');
});
