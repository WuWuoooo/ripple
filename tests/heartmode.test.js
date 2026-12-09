/*
 * app/js/netease.js 里 heartMode() 的返回结构解析。
 *
 * 为什么单独测：这个接口的返回结构和别处**不一样**（多嵌一层 data），
 * 而错在解析层的表现极其难查 —— 列表永远是空的，外层 try 把
 * `list.map is not a function` 吞掉，用户只看到「心动模式取不到列表」。
 * 这类「结构假设错误」只能靠单测钉住。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC_PATH = path.join(__dirname, '..', 'app', 'js', 'netease.js');

/*
 * ============================================================
 * ⚠️ 这里**不能**手抄一份解析逻辑再测它（审查 1.3.5 的 M-8）
 * ============================================================
 *
 * 旧版是这么写的：测试文件里自己实现一个 extractList()，把 netease.js 里
 * 那段 if/else 链「按同样的规则跑一遍」，然后断言它返回什么。
 *
 * 那种测试是**重言式**：它测的是测试文件里的副本，不是产品代码。
 * 实测证据（报告给的）—— 把 netease.js 里 heartMode 的真实实现整个删掉
 * 换成 `return [];`，8 个用例里 **7 个仍然通过**，只有那条
 * `assert.match(SRC, ...)` 的正则断言会红。也就是说：产品坏了，测试几乎全绿。
 *
 * 现在改成**从源码里真的跑那段逻辑**：
 *   1. 从 netease.js 里切出 heartMode 函数体（用花括号配对，不靠缩进猜）；
 *   2. 用 new Function 把它包起来，注入一个假的 this（call / mapSong 都是桩）；
 *   3. 喂不同的返回结构，断言真实的解析结果。
 * 这样「源码里的 if/else 链改了」会立刻反映到测试结果上。
 */
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

/** 从 openIdx 处的 '{' 找到配对的 '}'（跳过字符串与模板串） */
function matchBrace(src, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

/**
 * 取出 netease.js 里 heartMode 的**函数体源码**。
 *
 * 找不到就抛错（而不是静默降级）—— 找不到意味着函数被改名/被移走，
 * 那测试必须红，否则它又会变成一个「测空气」的假测试。
 */
function heartModeBody() {
  const m = SRC.match(/async\s+heartMode\s*\(([^)]*)\)\s*\{/);
  if (!m) throw new Error('netease.js 里找不到 heartMode 函数 —— 测试需要更新');
  const open = m.index + m[0].length - 1;
  const close = matchBrace(SRC, open);
  if (close < 0) throw new Error('heartMode 函数体花括号不配对');
  return { params: m[1], body: SRC.slice(open + 1, close) };
}

/**
 * 用真实函数体构造一个可调用的 heartMode。
 *
 * 注入的 this 提供两样东西：
 *   · call(cmd, params) —— 返回测试指定的响应，不碰网络；
 *   · mapSong(x)       —— 忠实还原「取 songInfo/song/x 里的 neId」这一步，
 *                          返回 null 模拟无法映射的项。
 *   · Log              —— 空实现（真实代码里会记日志）。
 *   · _firstOwnPlaylistId —— 返回一个固定歌单 ID，避免走网络分支。
 */
async function makeHeartMode(response) {
  const { params, body } = heartModeBody();
  /*
   * 桩要**跟真实实现的调用面**对齐：heartMode 现在走 this.mapSongs(...)，
   * 而 mapSongs 内部再到 this.mapSong。这里照真实的两层结构桩，
   * 而不是只桩 mapSong —— 否则「测试替身与产品接口不一致」会以
   * 一堆 TypeError 的形式冒出来（这次就冒了）。
   * mapSongs / mapSong 的语义与 netease.js 里的实现保持一致：
   * 非对象返回 null，没有 id 的项被丢掉。
   */
  const mapSong = (x) => {
    if (!x || typeof x !== 'object') return null;
    const neId = x.id || x.songId || x.neId;
    return neId ? { neId } : null;
  };
  const stub = {
    call: async () => response,
    mapSong,
    mapSongs(arr, pick) {
      if (!Array.isArray(arr)) return [];
      const out = [];
      for (const x of arr) {
        if (!x || typeof x !== 'object') continue;
        const t = mapSong(pick ? pick(x) : x);
        if (t && t.neId) out.push(t);
      }
      return out;
    },
    _firstOwnPlaylistId: async () => '123456',
  };
  /*
   * new Function('Log', 'return (async function (...) {...})') 会**返回**
   * 那个内层函数 —— 所以 fn(Log) 的结果就是函数本身，直接 .call(stub)。
   * （第一版写成了 raw.bind(...)，而 raw 才是函数、fn(...) 已经返回它了。）
   */
  const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
  /*
   * ⚠️ 两个容易踩的点：
   *   ① new AsyncFn(...) 造出来的是 **async 函数**，调用它返回 Promise，
   *      所以要 await 才能拿到内层那个函数（第一版没 await，
   *      拿到的是 Promise，报 'raw.bind is not a function'）。
   *   ② factory(Log) 的返回值才是 heartMode 本身，bind 它。
   */
  const factory = new AsyncFn('Log', 'return (async function (' + params + ') {' + body + '});');
  const raw = await factory({ add() {}, err() {} });
  return raw.bind(stub);
}

/** 跑一次并拿到「映射后的列表长度 + neId」 */
async function run(response, args) {
  const hm = await makeHeartMode(response);
  const list = await hm(1, 0, 20);
  return list;
}

test('源码里确实是逐层探测，不是写死 r.data 或 r.data.data', () => {
  assert.match(SRC, /Array\.isArray\(r && r\.data\)/,
    '必须能处理一层结构');
  assert.match(SRC, /Array\.isArray\(r\.data\.data\)/,
    '必须能处理两层结构（上游可能改成 data.data）');
  assert.doesNotMatch(SRC, /const list = r\.data \|\| \[\];/,
    '不能退回旧的单层假设 —— 那正是「取不到列表」的根因');
});

/* ===== 以下用例都跑**真实源码**（见文件头的 M-8 说明） ===== */

test('两层结构：能正确取到并映射', async () => {
  const list = await run({ code: 200, data: { data: [{ songInfo: { id: 1 } }, { songInfo: { id: 2 } }] } });
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((t) => t.neId), [1, 2]);
});

test('一层结构（实测结构）：能正确取到并映射', async () => {
  const list = await run({ code: 200, data: [{ songInfo: { id: 1 } }] });
  assert.equal(list.length, 1);
  assert.equal(list[0].neId, 1);
});

test('未登录（code 301，没有 data）：返回空数组，不抛异常', async () => {
  const list = await run({ code: 301, message: null });
  assert.deepEqual(list, []);
});

test('data 是空对象：返回空数组，不抛异常', async () => {
  assert.deepEqual(await run({ code: 200, data: {} }), []);
});

test('data.data 不是数组（坏数据）：返回空数组', async () => {
  assert.deepEqual(await run({ code: 200, data: { data: null } }), []);
  assert.deepEqual(await run({ code: 200, data: { data: 'oops' } }), []);
});

test('songs 兜底结构：也能取到', async () => {
  const list = await run({ code: 200, songs: [{ id: 7 }] });
  assert.equal(list.length, 1);
  assert.equal(list[0].neId, 7);
});

test('空数组：正常返回空，不误判成结构不对', async () => {
  assert.deepEqual(await run({ code: 200, data: { data: [] } }), []);
  assert.deepEqual(await run({ code: 200, data: [] }), []);
});

test('无法映射的项被过滤掉（filter 生效）', async () => {
  /* mapSong 返回 null 的项必须被 filter 掉，否则上层会拿到空对象 */
  const list = await run({ code: 200, data: [{ songInfo: { id: 3 } }, { songInfo: {} }, null] });
  assert.equal(list.length, 1);
  assert.equal(list[0].neId, 3);
});

/* ============================================================
   M-8 的**元测试**：证明这套测试真的能抓到产品代码被改坏。

   这条用例的意义比上面所有断言加起来还大：
   它验证「测试与产品代码之间存在真实的因果关系」。
   旧版用副本时，把实现删空仍然 7/8 通过 —— 那就是没有因果关系。
   ============================================================ */
test('元测试：把真实实现的逐层探测删掉后，上面的用例会红', async () => {
  const { body } = heartModeBody();
  /* 模拟「实现被改坏」：把三层探测整段换成一个错误的单层假设 */
  const broken = body.replace(
    /if \(Array\.isArray\(r && r\.data\)\)[\s\S]*?\}\s*else if \(Array\.isArray\(r && r\.songs\)\)\s*\{[\s\S]*?\}/,
    'if (Array.isArray(r && r.songs)) { list = r.songs; }'
  );
  assert.notEqual(broken, body, '替换必须真的改动了函数体（否则元测试自己就是假的）');

  /* 用改坏后的函数体跑同一条断言：两层结构必须取不到 → 说明断言有效 */
  const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
  const factory = new AsyncFn('Log', 'return (async function (songId, playlistId, count) {' + broken + '});');
  const fn = await factory({ add() {} });
  const stub = {
    call: async () => ({ code: 200, data: { data: [{ songInfo: { id: 1 } }] } }),
    mapSong: (x) => ({ neId: x && x.songInfo && x.songInfo.id }),
    mapSongs(arr, pick) {
      if (!Array.isArray(arr)) return [];
      return arr.map((x) => ({ neId: x && x.songInfo && x.songInfo.id }))
        .filter((t) => t && t.neId);
    },
    _firstOwnPlaylistId: async () => '123456',
  };
  const got = await fn.call(stub, 1, 0, 20);
  assert.deepEqual(got, [],
    '改坏后「两层结构」应当取不到数据 —— 如果还能取到，说明上面的用例测不出这种破坏');
});

/* ============================================================
 * 1.5.3 真机反馈：心动队列里的「未知曲目 · 未知艺人 · 0:00」
 *
 * ============================ 这条测的是「缺字段回填」 ============================
 *
 * 用户真机截图：心动模式的队列里，第 06 / 09 / 12 行是
 * 「未知曲目 · 未知艺人 · 0:00」，同一屏其它歌全部正常。
 *
 * 根因：`playmode/intelligence/list` 返回的 `data[].songInfo` 是**精简对象**，
 * 只保证有 id；`name` / `ar` / `al` / `dt` 都可能缺。mapSong 的三条兜底
 * 于是同时命中，产出「未知曲目 / 未知艺人 / 0:00」。
 *
 * 本机实测（裸请求 v3/song/detail，不登录也 200）证明这些歌**一直查得到**：
 *   neId 2748190341 → '偏执 Pt.5 - SASIOVERLXRD x BOBBYNOPEACE Type Beat',
 *                     ar=['Eee.T'], dt=168048
 *   neId 3463645013 → 'Gouyose', ar=['@LV','亚哲大大'], dt=142875
 *
 * 修法是在 heartMode 里对「上游少给了字段」的那些补一次 song_detail。
 *
 * ============================ 为什么这些用例必须跑真实源码 ============================
 *
 * 本文件前面已经立过这条规矩（M-8）：手抄一份逻辑再测它是重言式，
 * 把真实实现删空仍然全绿。所以这里同样切出 heartMode 的真实函数体来跑。
 *
 * ============================ 变异方向 ============================
 *
 *   · 把补详情整段删掉 → 「缺字段的歌被补齐」红，其余绿；
 *   · 把 `need` 的判据改成 `() => false` → 同上红；
 *   · 把补详情改成失败也抛（去掉 try）→ 「详情失败时列表照常返回」红。
 * ============================================================ */

/**
 * 造一个「带 songDetail」的 heartMode。
 *
 * 与上面的 makeHeartMode 分开：那个刻意不提供 songDetail（它测的是结构解析），
 * 这里专门测补详情，所以必须让 this.songDetail 存在且可断言调用次数。
 *
 * @param {object} opt
 * @param {Array}  opt.list     上游 heart_mode 的 data（含精简 songInfo）
 * @param {Array}  opt.detail   song_detail 返回的完整曲目（mapSong 形状）
 * @param {boolean}[opt.detailFails] true = songDetail 抛错（测降级）
 * @param {boolean}[opt.noSongDetail] true = 根本不提供 songDetail（模拟旧调用面）
 * @returns {{fn: function, calls: {detail: number, ids: Array}}}
 */
async function makeHeartModeWithDetail(opt) {
  const o = opt || {};
  const { params, body } = heartModeBody();

  /*
   * mapSong / mapSongs 用真实现的那套语义（缺字段给兜底值），
   * 这样「兜底值出现」本身就是被测现象，不是测试自己造出来的。
   */
  const mapSong = (x) => {
    if (!x || typeof x !== 'object') return null;
    if (x.id === undefined || x.id === null || x.id === '') return null;
    const ar = x.ar || x.artists || [];
    const al = x.al || x.album || {};
    const dt = x.dt || x.duration || 0;
    const priv = x.privilege || {};
    const maxBr = priv.maxbr || 0;
    const fee = x.fee;
    return {
      id: 'ne_' + x.id,
      source: 'online',
      neId: x.id,
      title: x.name || '未知曲目',
      artist: ar.map((a) => a.name).filter(Boolean).join(' / ') || '未知艺人',
      album: al.name || '',
      albumId: typeof al.id === 'number' ? al.id : 0,
      artistIds: ar.map((a) => a.id).filter((v) => typeof v === 'number'),
      duration: Math.round(dt / 1000),
      cover: al.picUrl || '',
      format: maxBr >= 999000 ? 'Hi-Res' : maxBr >= 320000 ? 'MP3' : 'AAC',
      maxBr, fee,
      vip: fee === 1 || fee === 4,
      privilege: priv,
    };
  };
  const mapSongs = (arr, pick) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const x of arr) {
      if (!x || typeof x !== 'object') continue;
      const t = mapSong(pick ? pick(x) : x);
      if (t && t.neId !== undefined && t.neId !== null && t.neId !== '') out.push(t);
    }
    return out;
  };

  const calls = { detail: 0, ids: [] };
  const stub = {
    call: async () => ({ code: 200, data: o.list || [] }),
    mapSong,
    mapSongs,
    _firstOwnPlaylistId: async () => '123456',
  };
  if (!o.noSongDetail) {
    stub.songDetail = async (ids) => {
      calls.detail++;
      calls.ids.push(ids.slice());
      if (o.detailFails) throw new Error('模拟 song_detail 挂了');
      /* 只返回本次问到的那几首（与真实接口一致：问谁给谁） */
      const want = new Set(ids.map(String));
      return (o.detail || []).filter((d) => want.has(String(d.neId)));
    };
  }

  const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
  const factory = new AsyncFn('Log', 'return (async function (' + params + ') {' + body + '});');
  const raw = await factory({ add() {}, err() {} });
  return { fn: raw.bind(stub), calls };
}

test('心动补详情：上游缺 name/ar/dt 的歌必须被 song_detail 补回来', async () => {
  const h = await makeHeartModeWithDetail({
    /* 精简 songInfo：只有 id（真实返回就是这样） */
    list: [
      { songInfo: { id: 2748190341 } },
      { songInfo: { id: 3463645013 } },
    ],
    /* 实测的真实元数据 */
    detail: [
      {
        id: 'ne_2748190341', neId: 2748190341, source: 'online',
        title: '偏执 Pt.5 - SASIOVERLXRD x BOBBYNOPEACE Type Beat',
        artist: 'Eee.T', album: '偏执Beat Pt.5', duration: 168,
        cover: 'https://p1.music.126.net/x.jpg', albumId: 285739676,
        artistIds: [14587823],
      },
      {
        id: 'ne_3463645013', neId: 3463645013, source: 'online',
        title: 'Gouyose', artist: '@LV / 亚哲大大', duration: 143,
        cover: 'https://p1.music.126.net/y.jpg', albumId: 1, artistIds: [2, 3],
      },
    ],
  });

  const list = await h.fn(2737195967, '7015670905', 30);
  assert.equal(list.length, 2, '（前提）两首都要在结果里');
  assert.equal(h.calls.detail, 1,
    '缺字段的歌必须触发一次 song_detail，实得 ' + h.calls.detail + ' 次');

  const [a, b] = list;
  /*
   * 断言的是**用户看到的东西**：歌名 / 艺人 / 时长。
   * 这三样正是真机截图里坏掉的三列，也是用户报障时唯一看得见的症状。
   */
  assert.equal(a.title, '偏执 Pt.5 - SASIOVERLXRD x BOBBYNOPEACE Type Beat',
    '歌名没补回来，仍是「' + a.title + '」');
  assert.equal(a.artist, 'Eee.T', '艺人没补回来，仍是「' + a.artist + '」');
  assert.equal(a.duration, 168, '时长没补回来，仍是 ' + a.duration + '（0 秒 = 0:00）');
  assert.equal(b.title, 'Gouyose', '第二首歌名没补回来：' + b.title);
  assert.equal(b.artist, '@LV / 亚哲大大', '第二首艺人没补回来：' + b.artist);
  assert.equal(b.duration, 143, '第二首时长没补回来：' + b.duration);

  /* 封面/专辑 id 也顺手补了 —— 播放页与详情面板要用，不补就是空白 */
  assert.ok(a.cover, '封面没补回来（播放页会是大片空白）');
  assert.equal(a.albumId, 285739676, '专辑 id 没补回来（详情面板取不到简介）');
  assert.deepEqual(a.artistIds, [14587823], '歌手 id 没补回来（详情面板取不到艺人简介）');
});

test('心动补详情：元数据齐全的歌**一个请求都不多发**（不拖慢正常路径）', async () => {
  /*
   * 这条防的是「为了修一个边界情况，把最常走的路径也拖慢」。
   * 上游给了完整 name/ar/dt 时，heartMode 必须**完全不碰** song_detail ——
   * 否则每次进心动模式都多一轮几百毫秒的请求，用户会觉得"心动模式变卡了"。
   */
  const h = await makeHeartModeWithDetail({
    list: [
      {
        songInfo: {
          id: 1, name: '完整的歌', dt: 200000,
          ar: [{ id: 10, name: '艺人A' }],
          al: { id: 20, name: '专辑', picUrl: 'https://p1.music.126.net/z.jpg' },
          privilege: { maxbr: 320000 }, fee: 0,
        },
      },
    ],
  });
  const list = await h.fn(1, '99', 30);
  assert.equal(list.length, 1);
  assert.equal(h.calls.detail, 0,
    '元数据齐全的歌不该触发 song_detail，实得 ' + h.calls.detail + ' 次 —— '
    + '否则每次进心动都多一轮请求，心动会变卡');
  assert.equal(list[0].title, '完整的歌');
  assert.equal(list[0].duration, 200);
});

test('心动补详情：song_detail 失败时必须降级返回原列表，不能连累心动模式', async () => {
  /*
   * 这是本次修复**最要紧的一条**。
   *
   * heartMode 历史上最惨的一次故障就是「整个取不到列表」——外层 catch 吞掉
   * 异常、用户只看到「心动模式取不到列表」且找不到漫游。补详情是锦上添花，
   * 绝不能因为详情接口挂了/限流/未登录，就把已经拿到的队列也弄丢。
   *
   * 变异方向：把补详情那段外面的 try/catch 去掉（或让 catch 重新抛），
   * 这条必须红。
   */
  const h = await makeHeartModeWithDetail({
    list: [{ songInfo: { id: 42 } }],
    detailFails: true,
  });
  const list = await h.fn(1, '99', 30);
  assert.equal(list.length, 1,
    '详情失败但队列必须还在 —— 实得 ' + list.length + ' 首（心动模式整个丢了）');
  assert.equal(list[0].neId, 42, '歌曲 id 不能丢');
  /* 补不上就保持兜底值：难看但可用，比整个列表消失好得多 */
  assert.equal(list[0].title, '未知曲目', '（预期）补不上时保留兜底值');
  assert.equal(h.calls.detail, 1, '（前提）确实尝试过补详情');
});

test('心动补详情：旧调用面没有 songDetail 时也不能崩', async () => {
  /*
   * 防御性用例：heartMode 是挂在 Netease 对象上的方法，
   * 别的地方（测试、或将来某个精简版实例）可能没有 songDetail。
   * 那种情况下 this.songDetail is not a function 会被外层 try 吞掉 ——
   * 但必须确认它真的被吞掉了，而不是冒到调用方。
   */
  const h = await makeHeartModeWithDetail({
    list: [{ songInfo: { id: 7 } }],
    noSongDetail: true,
  });
  const list = await h.fn(1, '99', 30);
  assert.equal(list.length, 1, '没有 songDetail 时也必须正常返回列表');
  assert.equal(list[0].neId, 7);
  assert.equal(list[0].title, '未知曲目', '（预期）补不了就保留兜底值');
});

test('心动补详情：只补真正缺的字段，不覆盖已有的正确值', async () => {
  /*
   * 上游可能只少给一部分：比如 name 有、dt 缺。
   * 这时只补 dt，**不能**用 detail 的数据把已有的 name 也换掉 ——
   * 两个接口的字段口径可能不同（detail 可能给的是 mainTitle 拼出来的，
   * 而心动那份是原始 name）。已有值优先，这是回填的基本原则。
   */
  const h = await makeHeartModeWithDetail({
    list: [{
      songInfo: {
        id: 5, name: '心动里的歌名', dt: 0,
        ar: [{ id: 1, name: '已有艺人' }],
      },
    }],
    detail: [{
      id: 'ne_5', neId: 5, title: '详情里的另一个歌名',
      artist: '详情里的另一个艺人', duration: 180,
    }],
  });
  const list = await h.fn(1, '99', 30);
  assert.equal(list[0].title, '心动里的歌名',
    '已有的歌名被 detail 覆盖了 —— 两个接口口径可能不同，不该覆盖');
  assert.equal(list[0].artist, '已有艺人', '已有的艺人被覆盖了');
  assert.equal(list[0].duration, 180, '缺的时长必须补上');
});
