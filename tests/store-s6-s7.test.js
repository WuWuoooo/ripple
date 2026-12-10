/*
 * S-6 / S-7 的行为护栏（1.5.4 新增）
 *
 * ============================ 这个文件补的是什么 ============================
 *
 * 1.5.3 审查的 B-4 指出：store.js 的 S-1 / S-6 / S-7 三处修法**全仓零测试**。
 * 其中 S-1（坏存档不白屏）在 1.5.3 已经补了行为测试 + 变异自证，
 * 但 **S-6（读侧封顶 200）** 与 **S-7（两条读取路径共用 coerceSnaps）**
 * 至今没有任何会变红的用例。
 *
 * 实测确认（1.5.4 取证）：
 *   · 删掉 `coerceSnaps` 里的 `.slice(0, 200)` → 105 条测试**全绿**；
 *   · 把 `out[k] = coerceSnaps(v)` 退回手抄 filter → 105 条测试**全绿**。
 * 也就是说这两处修法今天退回去，没有任何机器能发现。
 *
 * ============================ 为什么值得测 ============================
 *
 * 这两条防的都是「静默改坏用户数据」：
 *   · S-6 不封顶 → 一份被外部污染的存档（或旧版本写坏的）能让冷启动
 *     parse 出 5.8MB JSON、逐条 filter，主线程卡住；
 *   · S-7 两处各写一遍 → 两次判据漂移，症状是「小键读得进、整份读不进」
 *     这种只在上游写入时机不同才复现的怪事，1.5.2 第五轮就栽过。
 *
 * 两者界面上都看不见，所以必须靠测试。判据一律是**真跑 store.js 后的结果**，
 * 不查源码字符串（那正是 1.5.2 T-8 的问题）。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const STORE_SRC = fs.readFileSync(path.join(ROOT, 'app', 'js', 'store.js'), 'utf8');

/**
 * 在沙箱里真跑 store.js，并调 load()。
 *
 * 为什么不用 jsdom：store.js 只依赖 `window.localStorage` 和一个 console，
 * 完全不需要 DOM。用一个 8 行的假 localStorage 就够了 ——
 * 而且这样测的是**产品代码本身**，没有被 jsdom 的任何行为干扰。
 * （1.5.2 的 `bootStoreWith` 也是这个思路，这里保持一致。）
 */
function bootStore(seed) {
  const storage = {
    _d: Object.assign({}, seed || {}),
    getItem(k) { return k in this._d ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  const win = { localStorage: storage };
  /* eslint-disable-next-line no-new-func */
  new Function('window', 'localStorage', 'console', STORE_SRC)(win, storage, console);
  win.Store.load();
  return { win, storage };
}

/** 造 n 条合法快照（id 是字符串、带最小字段）。 */
function makeSnaps(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ id: 'ne_' + i, source: 'online', neId: 'ne_' + i, title: 'T' + i, artist: 'A' + i });
  }
  return out;
}

const KEY = (() => {
  const m = /const\s+KEY\s*=\s*['"]([^'"]+)['"]/.exec(STORE_SRC);
  return m ? m[1] : null;
})();
const KEY_PROGRESS = (() => {
  const m = /const\s+KEY_PROGRESS\s*=\s*['"]([^'"]+)['"]/.exec(STORE_SRC);
  return m ? m[1] : null;
})();

/* ============================================================ S-6 */

test('S-6：读侧必须把 lastQueueTracks 封顶到 200（与写入侧对称）', () => {
  assert.ok(KEY, '找不到 store.js 的 KEY 常量 —— 键名改了，请同步本用例');
  assert.ok(KEY_PROGRESS, '找不到 store.js 的 KEY_PROGRESS 常量 —— 同上');

  /*
   * 造一份「被污染」的存档：5000 条快照。
   *
   * 为什么用 5000 而不是 201：这条判据防的是「存档里塞了多少就读多少」，
   * 上限附近的行为（200 / 201）由下面第二段单独测。5000 条的目的是
   * 让「没封顶」这件事表现为**数量级差异**，排障时一眼能看出来。
   */
  const huge = makeSnaps(5000);
  const seed = {};
  seed[KEY] = JSON.stringify({
    schema: 6,
    settings: { lastQueueTracks: huge },
  });

  const { win } = bootStore(seed);
  const got = win.Store.state.settings.lastQueueTracks;

  assert.ok(Array.isArray(got), 'lastQueueTracks 读回来不是数组');
  assert.equal(got.length, 200,
    '读侧没有把 lastQueueTracks 封顶：存档里 5000 条，读回来 ' + got.length + ' 条。\n'
    + '这会让一份被外部污染的存档在冷启动时整份 parse + 逐条 filter，主线程卡住'
    + '（实测 2 万条快照的 JSON 有 5.8MB）。\n'
    + '写入侧 saveProgress 有 slice(0,200)，读侧必须对称 —— 这正是 S-6。');
});

test('S-6：封顶是精确的 200，不是「大概封一下」', () => {
  assert.ok(KEY);
  /*
   * 两端都测才锁死这个数字：
   *   · 200 条必须**原样**读回来（不能 199，那是把上限写小了一位）；
   *   · 201 条必须只剩 200（不能因为「只多一条」就放行）。
   * 只测 201 的话，把 slice(0,200) 改成 slice(0,1000) 也能过。
   */
  const seeds = [
    { n: 200, want: 200 },
    { n: 201, want: 200 },
    { n: 199, want: 199 },
  ];
  for (const c of seeds) {
    const seed = {};
    seed[KEY] = JSON.stringify({ schema: 6, settings: { lastQueueTracks: makeSnaps(c.n) } });
    const { win } = bootStore(seed);
    const got = win.Store.state.settings.lastQueueTracks;
    assert.equal(got.length, c.want,
      '存档里 ' + c.n + ' 条快照，读回来 ' + got.length + ' 条（应为 ' + c.want + '）—— '
      + '读侧封顶的边界不对');
  }
});

test('S-6：lastQueue（纯 id 数组）读侧也必须封顶', () => {
  assert.ok(KEY);
  /*
   * `lastQueue` 是另一条路径（字符串数组），它的封顶写在
   * coerceSettings 的 else 分支里。S-6 的原报告说得很清楚：
   * 「写侧封 200、读侧不封」的不对称会让一份被污染的存档把几万条 id
   * 整个读进内存，随后 restoreLast 的 tracksFromIds 还要逐条 findTrack。
   */
  const ids = [];
  for (let i = 0; i < 5000; i++) ids.push('ne_' + i);
  const seed = {};
  seed[KEY] = JSON.stringify({ schema: 6, settings: { lastQueue: ids } });

  const { win } = bootStore(seed);
  const got = win.Store.state.settings.lastQueue;
  assert.ok(Array.isArray(got), 'lastQueue 读回来不是数组');
  assert.equal(got.length, 200,
    'lastQueue 读侧没封顶：5000 条读回来 ' + got.length + ' 条，应为 200');
});

/* ============================================================ S-7 */

test('S-7：两条读取路径（整份 KEY / 进度小键）必须得到相同结果', () => {
  assert.ok(KEY && KEY_PROGRESS);

  /*
   * 这是 S-7 的核心：快照有**两条同时存在**的读取路径 ——
   *   ① 整份存档 KEY 的 settings.lastQueueTracks（走 coerceSettings）
   *   ② 进度小键 KEY_PROGRESS 的 lastQueueTracks（绕过 coerceSettings）
   *
   * 以前两处各写一遍 filter，注释里自己都写着「加一个字段要改两处」。
   * 现在都调 coerceSnaps()。判据就是最直接的一条：
   * **同一份数据从两条路读进来，结果必须一模一样。**
   *
   * 这条断言能同时抓住：
   *   · 任一处的判据漂移；
   *   · 某一处偷偷加了/少了字段过滤；
   *   · 某一处忘了封顶（那么长度会不同）。
   */
  const snaps = makeSnaps(50);

  /* 路径 ①：只放整份 KEY */
  const seedA = {};
  seedA[KEY] = JSON.stringify({ schema: 6, settings: { lastQueueTracks: snaps } });
  const a = bootStore(seedA).win.Store.state.settings.lastQueueTracks;

  /* 路径 ②：只放进度小键 */
  const seedB = {};
  seedB[KEY_PROGRESS] = JSON.stringify({ lastQueueTracks: snaps });
  const b = bootStore(seedB).win.Store.state.settings.lastQueueTracks;

  assert.equal(a.length, 50, '路径 ① 读回 ' + a.length + ' 条，应为 50');
  assert.equal(b.length, 50, '路径 ② 读回 ' + b.length + ' 条，应为 50');
  assert.deepEqual(b, a,
    '两条读取路径的结果不一致 —— S-7 的两处判据又漂了：\n'
    + '  整份 KEY     → ' + JSON.stringify(a.slice(0, 2)) + ' …(共 ' + a.length + ')\n'
    + '  进度小键     → ' + JSON.stringify(b.slice(0, 2)) + ' …(共 ' + b.length + ')\n'
    + '这条 bug 的症状极刁钻：只在上游某次写入时机不同时才复现，'
    + '1.5.2 第五轮那个「快照被静默清空、在线歌单重启后只剩一首」就是它。');
});

test('S-7：坏条目在两条路径上都必须被同样地滤掉', () => {
  assert.ok(KEY && KEY_PROGRESS);

  /*
   * coerceSnaps 的判据里有一串「坏条目」条件：
   *   null / 数组 / 非对象 / id 不是字符串 / id 是空串
   * 它们必须在两条路径上表现一致 —— 否则会出现「小键能恢复、整份不能」
   * 这种只在一端复现的怪事。
   *
   * 这里把五种坏条目混进合法条目里，断言两条路径都只留下合法的 2 条。
   */
  const mixed = [
    { id: 'ne_ok1', source: 'online', neId: 'ne_ok1', title: 'OK1', artist: 'A' },
    null,                                            // 坏：null
    [],                                              // 坏：数组
    { id: 123, title: 'bad-num-id' },                // 坏：id 不是字符串
    { id: '', title: 'bad-empty-id' },               // 坏：id 是空串（1.5.3 收严）
    { title: 'no-id' },                              // 坏：完全没有 id
    { id: 'ne_ok2', source: 'online', neId: 'ne_ok2', title: 'OK2', artist: 'A' },
  ];

  const seedA = {};
  seedA[KEY] = JSON.stringify({ schema: 6, settings: { lastQueueTracks: mixed } });
  const a = bootStore(seedA).win.Store.state.settings.lastQueueTracks;

  const seedB = {};
  seedB[KEY_PROGRESS] = JSON.stringify({ lastQueueTracks: mixed });
  const b = bootStore(seedB).win.Store.state.settings.lastQueueTracks;

  assert.equal(a.length, 2,
    '整份 KEY 路径读回 ' + a.length + ' 条，应为 2（5 种坏条目都要被滤掉）。'
    + '实际：' + JSON.stringify(a));
  assert.equal(b.length, 2,
    '进度小键路径读回 ' + b.length + ' 条，应为 2。实际：' + JSON.stringify(b));
  assert.deepEqual(b.map((x) => x.id), a.map((x) => x.id),
    '两条路径滤掉的条目不一样 —— 判据漂移了');
  assert.deepEqual(a.map((x) => x.id).sort(), ['ne_ok1', 'ne_ok2'],
    '活下来的不是那两条合法条目');
});

test('S-7：coerceSnaps 必须只有一份（不能在两处各写一遍 filter）', () => {
  /*
   * 上面的行为测试证明「当前结果一致」，但**不能**证明「只有一份实现」——
   * 两处各写一份一模一样的 filter 也能让上面的用例全绿，
   * 而下次加字段时就会漏改一边（那正是 S-7 的原话）。
   *
   * 所以再补一条结构判据：coerceSettings 里的 lastQueueTracks 分支
   * 必须是**调用 coerceSnaps**，不能是内联的 filter。
   *
   * 判据写在「去掉注释」的源码上 —— 注释里大段在讲这件事，
   * 不清掉就会读到注释而假绿（1.5.2 T-1 第 3 处假绿的同一形状）。
   */
  const { stripJs } = require(path.join(ROOT, 'scripts', 'strip-comments.js'));
  const code = stripJs(STORE_SRC);

  assert.match(code, /function\s+coerceSnaps\s*\(/,
    'store.js 里找不到 coerceSnaps 函数定义 —— 单一来源被拆了');

  /*
   * 找 k === 'lastQueueTracks' 那个分支，看它到底做了什么。
   */
  const at = code.indexOf("k === 'lastQueueTracks'");
  assert.ok(at > 0, "找不到 k === 'lastQueueTracks' 分支 —— 字段改名了？");

  /* 取该分支所在的一段（到下一个 } else 或 } 附近，300 字符够覆盖分支体） */
  const seg = code.slice(at, at + 400);
  assert.match(seg, /coerceSnaps\s*\(/,
    'coerceSettings 的 lastQueueTracks 分支没有调用 coerceSnaps —— '
    + '说明它又在内联写一份 filter。两份实现会各自漂移，'
    + '而漂移的症状（小键读得进、整份读不进）只在特定写入时机才复现，'
    + '极难排查（S-7 原话）');

  /*
   * 反向：那段里**不该**再出现内联 filter 的形状。
   * 判据取 `typeof x.id === 'string'` 这种特征 —— 它只该在 coerceSnaps 里出现一次。
   * 全局数一下：正常应该有 1 处（coerceSnaps 内部）。
   */
  const idChecks = (code.match(/typeof\s+x\.id\s*===\s*'string'/g) || []).length;
  assert.equal(idChecks, 1,
    'app/js/store.js 里出现了 ' + idChecks + ' 处 `typeof x.id === \'string\'`，应为 1。\n'
    + '多于 1 处说明 coerceSnaps 的判据被复制到了别处 —— 那正是 S-7 要根治的'
    + '「两处各写一遍、下次加字段漏一边」。\n'
    + '少于 1 处说明 coerceSnaps 的判据被删了。');
});
