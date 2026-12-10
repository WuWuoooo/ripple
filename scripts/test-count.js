#!/usr/bin/env node
/* ============================================================
   测试条数的**唯一计数器**（1.5.3 起，修审查 T-3 / T-4 / T-5 / T-6）

   为什么要有这个文件：
     这个仓库的「测试条数」被抄了至少四份 ——
       · CHANGELOG.md 的「JS 测试 A → B 条」
       · docs/en/CHANGELOG_en.md 的同名行
       · docs/维护者手册.md §6.2 的测试分工表（每个文件一行）
       · docs/en/MAINTAINER_HANDBOOK.md §6.2 的同名表
     四份各自手写，于是四份各自漂移。1.5.2 的发版前审查抓到的是：

       T-4：CHANGELOG 写「新增 release-1.5.2.test.js 41 条」，
            实际该文件 39 条（净增 41 = 39 + release-1.5.0.test.js 净增 2）
       T-5：中文说起始 514、英文说起始 541，两边差了 27
       T-6：双手册的 release-1.5.0.test.js 都还写 58（实际 60），
            英文手册的总数还停在 1.5.0 的「480 + 38」

     注意 T-6 的形态：**中文手册在另一处（第 802 行）已经是 555+38 了**，
     错的只是上面那张表。同一份文档内自相矛盾 —— 这正是「手抄多份」的
     典型后果，不是谁粗心。

   所以判据只留一份：本文件按 `^test(` 数 tests/*.test.js，其它地方全部
   由它生成或与它比对。这一点和 scripts/version-facts.js 对版本号做的事
   完全同构（C-1 / B-1 那条：同一个判据被抄成多份，本身就是新的漂移点）。

   ⚠️ 为什么是 `^test(` 而不是别的数法：
     · `test.skip(` / `test.todo(` 不算 —— 它们不是会执行的用例。
       本仓库目前这两类都是 0（`grep -rn 'test\.skip\|test\.todo' tests/`
       实测零命中），但数法必须一开始就写对，否则将来加了一条 skip
       就会让所有文档数字悄悄偏 1。
     · 子测试（`t.test(...)`）不算 —— 本仓库的写法是「一个文件 N 条
       顶层 test()」，手册表的「条数」列的也是这个口径。
     · 必须行首匹配、不带缩进。测试文件里出现的 `test(` 也可能在注释里
       （「参考 tests/recognize.test.js 的 test(...)」这种），行首锚点 +
       本仓库统一的零缩进风格已经把这类误命中挡干净；`strip-comments.js`
       能处理更复杂的情况，但这里不需要它把整文件 parse 一遍。

   跑法：
     node scripts/test-count.js                  # 每个文件一行 + 合计（人读）
     node scripts/test-count.js --json           # 机器读（给别的脚本/测试用）
     node scripts/test-count.js --total          # 只打合计（bash 用）
     node scripts/test-count.js --table zh       # 生成中文手册表格行
     node scripts/test-count.js --table en       # 生成英文手册表格行
     node scripts/test-count.js --check          # 校验：表格/CHANGELOG 与实测是否一致

   退出码：0 = 一致（或只是打印）；1 = --check 发现漂移 / 读不到 tests 目录。
   ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TESTS_DIR = path.join(ROOT, 'tests');
const ZH_HANDBOOK = 'docs/维护者手册.md';
const EN_HANDBOOK = 'docs/en/MAINTAINER_HANDBOOK.md';
const ZH_CHANGELOG = 'CHANGELOG.md';
const EN_CHANGELOG = 'docs/en/CHANGELOG_en.md';

/* ---------------------------------------------------------------
 * 1. 数
 * --------------------------------------------------------------- */

/**
 * 数一个测试文件里的顶层 `test(` 条数。
 *
 * 判据：行首（列 0）就是 `test(`。`test.skip(` / `test.todo(` 天然不含
 * `test(` 这个前缀（是 `test.skip(`），所以不会被算进来 —— 这是故意的，
 * 它们不是会跑的用例。
 */
function countFile(file) {
  const src = fs.readFileSync(path.join(TESTS_DIR, file), 'utf8');
  return (src.match(/^test\(/gm) || []).length;
}

/** 返回 [{ file, count }]，按文件名升序（与 run.sh 的 sort 一致） */
function countAll() {
  const files = fs.readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith('.test.js'))
    .sort();
  return files.map((file) => ({ file, count: countFile(file) }));
}

/**
 * Rust 单测条数（`#[test]`）。
 *
 * 为什么也放进来：CHANGELOG 的「测试与护栏」小节同时写 JS 和 Rust 两个数字
 * （「JS 测试 514 → 555 条」「Rust 单测 38 条不变」），T-4/T-5 漂移的正是
 * 这一段。只数 JS 的话，--check 只能守一半；而且 Rust 那半历史上也错过
 * （1.4.1 在同一小节里写了 35 和 38 两个不同说法）。
 *
 * 文件清单与 tests/release-1.4.2.test.js 的 M-5 判据保持一致（那里是
 * 手写的数组，这里按 *.rs 扫 —— 新增 Rust 文件时两边都得跟，已在报告里记过）。
 */
function countRust() {
  const dir = path.join(ROOT, 'desktop', 'src-tauri', 'src');
  let total = 0;
  const per = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.rs')) continue;
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const n = (src.match(/#\[test\]/g) || []).length;
    if (n) per.push({ file: f, count: n });
    total += n;
  }
  return { total, per };
}

/* ---------------------------------------------------------------
 * 2. 手册表：读 / 生成 / 比对
 * --------------------------------------------------------------- */

/**
 * 读出某份手册里的「测试文件分工表」。
 *
 * 返回 { headerLine, rows: [{ line, file, count, rest }] }，行号 1-based。
 * 找不到表头就返回 null —— 调用方必须报错，不能当成「空表所以一致」。
 *
 * ⚠️ 表头判据必须同时钉住**第二列的名字**（条数 / Cases）。
 * 上一版只匹配 `| 文件 |`，结果先命中了 §6.1 那张「文件 | 行数 | 职责」表 ——
 * 于是所有 `.test.js` 都被报成「表里没有」，而 20 个源文件被报成「tests/ 下
 * 不存在」。这正是本文件自己在注释里警告的那类错：判据看着对、实际锚错地方。
 * 用手册里**确实存在两张表**这个事实把它钉死，比加个 `break` 可靠。
 */
function readHandbookTable(relPath) {
  const abs = path.join(ROOT, relPath);
  const lines = fs.readFileSync(abs, 'utf8').split('\n');
  const isHeader = (l) => /^\|\s*(文件|File)\s*\|\s*(条数|Cases)\s*\|/.test(l);
  const hi = lines.findIndex(isHeader);
  if (hi < 0) return null;
  const rows = [];
  let k = hi + 2;                       // 跳过表头 + `|---|` 分隔行
  while (k < lines.length && lines[k].startsWith('|')) {
    const cells = lines[k].replace(/^\|/, '').replace(/\|$/, '').split('|');
    if (cells.length >= 2) {
      rows.push({
        line: k + 1,
        file: cells[0].trim().replace(/`/g, '').replace(/\*/g, '').trim(),
        count: cells[1].trim().replace(/\*/g, '').trim(),
        rest: cells.slice(2).join('|'),
      });
    }
    k++;
  }
  return { headerLine: hi + 1, rows };
}

/**
 * 生成手册表里的一行。
 *
 * `desc` 从当前表里按文件名取 —— 本脚本**只负责数字**，描述文字继续由人维护
 * （描述是「这个文件守什么」，机器生成不出来，硬生成只会把有用的说明冲掉）。
 * 表中查不到该文件时 desc 为空串，`--check` 会同时报「表里缺这一行」。
 *
 * 加粗：真实浏览器用例（heavy 分组）在原表里是加粗的，用来提示「这条要起
 * Chrome，跑得慢」。这里沿用该约定，按文件集合判断而不是硬编码行号。
 */
const HEAVY = new Set(['accordion-collapse-height.test.js', 'desktop-ui-700.test.js']);

function formatRow(lang, file, count, desc) {
  const name = HEAVY.has(file) && lang === 'zh' ? '**' + file + '**'
    : HEAVY.has(file) && lang === 'en' ? '**`' + file + '`**'
      : lang === 'en' ? '`' + file + '`' : file;
  const c = HEAVY.has(file) ? '**' + count + '**' : String(count);
  return '| ' + name + ' | ' + c + ' | ' + (desc || '') + ' |';
}

/** 生成整张表（或只打印行），desc 取自现表 */
function generateTable(lang, table) {
  const known = new Map();
  if (table) for (const r of table.rows) known.set(r.file, r.rest.trim());
  const counts = new Map(countAll().map((x) => [x.file, x.count]));

  /* 顺序：现表里已有的文件按现表顺序（保持「大文件在前」的阅读秩序），
     现表里没有的新文件追加到末尾（并按条数降序，插在合适位置太难维护，
     追加比乱插更好核对）。 */
  const order = [];
  if (table) for (const r of table.rows) if (counts.has(r.file)) order.push(r.file);
  const rest = [...counts.keys()].filter((f) => !order.includes(f));
  rest.sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const all = order.concat(rest);

  return all.map((f) => formatRow(lang, f, counts.get(f), known.get(f)));
}

/* ---------------------------------------------------------------
 * 3. CHANGELOG 的「测试与护栏」小节
 * --------------------------------------------------------------- */

/**
 * 切出 CHANGELOG 里**当前版本**的详情段，返回文本。
 * 找不到就返回 null（调用方报错 —— 别静默通过）。
 */
function currentSection(relPath, versionName) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const zh = relPath === ZH_CHANGELOG;
  const start = src.indexOf(zh ? '## ' + versionName + ' 详情' : '## ' + versionName + ' details');
  if (start < 0) return null;
  const next = src.indexOf('\n## ', start + 5);
  return src.slice(start, next < 0 ? src.length : next);
}

/* ---------------------------------------------------------------
 * 3b. 变异表（T-3 的单一来源）
 * --------------------------------------------------------------- */

/**
 * 读 docs/measurements/mutations-<版本>.json 并生成表格行。
 *
 * 为什么变异表也要有单一来源：1.5.2 的教训比测试数更难看 ——
 *   中文 CHANGELOG 说「47 条新护栏全部变异验证」，同一段文字下面那张表
 *   实测有 59 个数据行；英文 CHANGELOG 也说 47，但它的表只有 11 行。
 *   三处四个数字，没有一个对得上。原因是中英两张表各自手抄，
 *   中文那张在第五/六轮补到 59 行时，没人回头动英文那张。
 *
 * 所以现在：JSON 是唯一来源，两边都由它生成。改变异记录 = 改 JSON，
 * 不要直接改 CHANGELOG 里的表。
 *
 * `--count` 只打「数据行数 / 去重后的用例数」，用来写 CHANGELOG 正文里的
 * 「N 条新护栏」—— 这两个数**必须**从同一份数据算出来，否则又回到老路上。
 */
function mutationFile(version) {
  return path.join('docs', 'measurements', 'mutations-' + version + '.json');
}

function readMutations(version) {
  const rel = mutationFile(version);
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return null;
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

/**
 * 两条计数口径，别再混用：
 *   rows    = 表格数据行数（每一行是一次注入的变异）
 *   distinct = 「同上」以外的行数（= 独立的护栏/用例个数）
 *
 * 1.5.2 的混乱正来自这两个数被当成同一个：中文表 59 行里 11 行写的是
 * 「同上」，所以独立用例是 48，而不是 59，也不是 47。
 */
function mutationStats(data) {
  const rows = data.rows.length;
  const distinct = data.rows.filter((r) => !/^同上/.test(r.zhExpect)).length;
  return { rows, distinct, same: rows - distinct };
}

/* ---------------------------------------------------------------
 * 3c. 已发布版本的测试条数基线（T-4 / T-5 / T-6 的另一半修法）
 * --------------------------------------------------------------- */

/**
 * 读 docs/measurements/test-baselines.json。
 *
 * 为什么要分开：CHANGELOG 是**发布时的快照**。1.5.3 加测试会让仓库实时条数
 * 从 555 涨上去，但 1.5.2 那一节说「514 → 555」是当时的真实陈述，不该跟着变。
 * 所以 --check 对两套数字用两套口径：
 *   · 当前版本（version.json 的 versionName）→ 对**实时计数**
 *   · 历史版本 → 对**冻结基线**
 * 两条都用同一份数据源以外的东西做比较对象，这正是 T-4/T-5 缺的那一层。
 */
function readBaselines() {
  const abs = path.join(ROOT, 'docs', 'measurements', 'test-baselines.json');
  if (!fs.existsSync(abs)) return null;
  return JSON.parse(fs.readFileSync(abs, 'utf8')).baselines || {};
}

/** 版本号比较（"1.5.10" > "1.5.9"，不是字符串比较） */
function cmpVer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

/**
 * 校验某个历史版本的基线本身是否还站得住：基线里的按文件条数之和必须等于
 * 它自己写的合计，且「上一版的合计 → 本版的合计」的差额要能和 CHANGELOG 里
 * 写的净增对上。基线自相矛盾的话，后面所有比对都是在拿错的东西当基准。
 */
function checkBaselines(problems) {
  const b = readBaselines();
  if (!b) {
    problems.push('缺少 docs/measurements/test-baselines.json（历史版本的测试条数冻结基线）');
    return {};
  }
  for (const [ver, v] of Object.entries(b)) {
    const sum = Object.values(v.files || {}).reduce((n, x) => n + x, 0);
    if (sum !== v.js) {
      problems.push('test-baselines.json：' + ver + ' 的按文件条数合计 ' + sum
        + ' ≠ 它自己写的 js ' + v.js + '（基线自相矛盾）');
    }
  }
  return b;
}

/* ---------------------------------------------------------------
 * 4. 输出
 * --------------------------------------------------------------- */

function printHuman() {
  const rows = countAll();
  const width = Math.max(...rows.map((r) => r.file.length));
  for (const r of rows) {
    process.stdout.write(String(r.file).padEnd(width + 2) + String(r.count).padStart(4) + '\n');
  }
  const total = rows.reduce((n, r) => n + r.count, 0);
  const rust = countRust();
  process.stdout.write('\n' + String('共 ' + rows.length + ' 个文件').padEnd(width + 2)
    + String(total).padStart(4) + '  (JS)\n');
  process.stdout.write(String('Rust #[test]').padEnd(width + 2)
    + String(rust.total).padStart(4) + '  (' + rust.per.map((x) => x.file + ' ' + x.count).join(' / ') + ')\n');
}

/* ---------------------------------------------------------------
 * 4b. --fix：按实测重算**手册**里的数字（只动数字，不动顺序与描述）
 * --------------------------------------------------------------- */

/**
 * 重写两份手册的测试表 + 底部总数行。
 *
 * 为什么 --check 之外还要 --fix：手册表里除了数字还有「这条守什么」的人写
 * 说明，机器不该去猜。所以 --fix 的粒度是**逐行替换数字单元**：
 * 文件名匹配不上就报错退出，绝不 append/删除行 —— 那种操作会静默吃掉
 * 一条人工维护的说明。缺行/多行仍然要人自己处理（--check 会指出来）。
 */
function fix() {
  const counts = new Map(countAll().map((x) => [x.file, x.count]));
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const rust = countRust().total;
  const problems = [];
  let touched = 0;

  for (const t of [
    { lang: 'zh', rel: ZH_HANDBOOK },
    { lang: 'en', rel: EN_HANDBOOK },
  ]) {
    const abs = path.join(ROOT, t.rel);
    const lines = fs.readFileSync(abs, 'utf8').split('\n');
    const table = readHandbookTable(t.rel);
    if (!table) { problems.push(t.rel + '：找不到测试表'); continue; }
    let changed = false;
    for (const r of table.rows) {
      if (!counts.has(r.file)) {
        problems.push(t.rel + ':' + r.line + '：' + r.file + ' 在 tests/ 下不存在，--fix 不替你删行');
        continue;
      }
      const want = counts.get(r.file);
      const cells = lines[r.line - 1].replace(/^\|/, '').replace(/\|$/, '').split('|');
      const wantCell = HEAVY.has(r.file) ? '**' + want + '**' : String(want);
      if (cells[1].trim() !== wantCell) {
        cells[1] = ' ' + wantCell + ' ';
        lines[r.line - 1] = '|' + cells.join('|') + '|';
        changed = true;
        touched++;
      }
    }
    for (const f of counts.keys()) {
      if (!table.rows.some((r) => r.file === f)) {
        problems.push(t.rel + '：缺 ' + f + ' 行 —— 描述要人来写，--fix 不替你编');
      }
    }
    /* 底部总数行：`N + M 条测试` / `N + M tests` */
    const re = t.lang === 'zh' ? /(\d+)(\s*\+\s*)(\d+)(\s*条测试)/g : /(\d+)(\s*\+\s*)(\d+)(\s*tests)/g;
    let src = lines.join('\n');
    const all = [...src.matchAll(re)];
    if (all.length) {
      const m = all[all.length - 1];
      const repl = total + m[2] + rust + m[4];
      if (m[0] !== repl) {
        src = src.slice(0, m.index) + repl + src.slice(m.index + m[0].length);
        changed = true;
        touched++;
      }
      fs.writeFileSync(abs, src, 'utf8');
    } else {
      problems.push(t.rel + '：找不到总数行');
    }
    if (changed) process.stdout.write('已更新 ' + t.rel + '\n');
  }

  if (problems.length) {
    process.stdout.write('\n需要人处理（--fix 不会猜）：\n');
    for (const p of problems) process.stdout.write('  · ' + p + '\n');
  }
  if (!touched && !problems.length) process.stdout.write('手册数字已与实测一致，无需改动\n');
  return problems.length ? 1 : 0;
}

/* ---------------------------------------------------------------
 * 5. --check：文档与实测比对
 * --------------------------------------------------------------- */

function check() {
  const problems = [];
  const counts = new Map(countAll().map((x) => [x.file, x.count]));
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const rustTotal = countRust().total;
  /* 当前 version.json 的版本名 + 冻结基线。两样都在最前面拿到，
     因为后面 5.1() / 5.2 / 5.3 / 5.6 全部要按「这一版发没过」选口径。
     1.5.3 开发期的真实状态就是：version.json 还停在 1.5.2，但测试已经在涨。 */
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).versionName;
  const baselines = checkBaselines(problems);

  /* 5.1 双手册：每行的条数 + 有没有漏行/多行 */
  const tables = [
    { lang: 'zh', rel: ZH_HANDBOOK, langName: '中文手册' },
    { lang: 'en', rel: EN_HANDBOOK, langName: '英文手册' },
  ];
  const report = [];
  for (const t of tables) {
    const table = readHandbookTable(t.rel);
    if (!table) {
      problems.push(t.rel + '：找不到「文件 | 条数」表头');
      continue;
    }
    /* 手册表跟**实时计数**，不跟冻结基线。
       区别在哪：CHANGELOG 是「发布时的快照」，1.5.2 那段说 555 条就该永远是
       555；而手册 §6.2 是「现在的代码里每个文件有几条」，读者拿它去数当前
       仓库，写旧数字就是错的。
       所以这里用实时，测出漂移就 `node scripts/test-count.js --fix` 重算数字
       （顺序与描述文字不动）。 */
    const truth = { js: total, files: Object.fromEntries(counts), label: '实时计数' };
    const inTable = new Set();
    for (const r of table.rows) {
      inTable.add(r.file);
      if (!(r.file in truth.files)) {
        problems.push(t.rel + ':' + r.line + '：表里有 ' + r.file + '，但 ' + truth.label + ' 里没有这个文件');
        continue;
      }
      const actual = truth.files[r.file];
      if (String(actual) !== r.count) {
        problems.push(t.rel + ':' + r.line + '：' + r.file + ' 表里写 ' + r.count + '，'
          + truth.label + ' 是 ' + actual + ' 条');
      }
    }
    for (const f of Object.keys(truth.files)) {
      if (!inTable.has(f)) {
        problems.push(t.rel + '：表里缺 ' + f + ' 这一行（' + truth.label + ' ' + truth.files[f] + ' 条）');
      }
    }
    const tableSum = table.rows.reduce((n, r) => {
      const v = Number(r.count);
      return n + (Number.isFinite(v) ? v : 0);
    }, 0);
    report.push({ label: t.langName, rows: table.rows.length, sum: tableSum, truth: truth.label });
    if (tableSum !== truth.js) {
      problems.push(t.rel + '：表里条数合计 ' + tableSum + '，' + truth.label + ' 合计 ' + truth.js
        + '（差 ' + (tableSum - truth.js) + '；若单行都对，说明有多行/漏行）');
    }
  }

  /* 5.2 双手册底部的「N + M 条测试」总数（§7 那条「没有覆盖率量化」） */
  const totalGauntlets = [
    { rel: ZH_HANDBOOK, re: /(\d+)\s*\+\s*(\d+)\s*条测试/, label: '中文手册' },
    { rel: EN_HANDBOOK, re: /(\d+)\s*\+\s*(\d+)\s*tests/, label: '英文手册' },
  ];
  for (const g of totalGauntlets) {
    const src = fs.readFileSync(path.join(ROOT, g.rel), 'utf8');
    const m = src.match(g.re);
    if (!m) {
      problems.push(g.rel + '：找不到「N + M 条测试 / tests」总数行');
      continue;
    }
    /* 取**最后**一个匹配：正文里可能提到历史总数（「1.4.5 时是 422 + 38」），
       那些是当时的事实，不该被本轮改。总数行本身只有一处。 */
    const all = [...src.matchAll(new RegExp(g.re.source, 'g'))];
    const last = all[all.length - 1];
    const jsv = Number(last[1]);
    const rsv = Number(last[2]);
    /* 手册底部的「N + M 条测试」同样是**现在**的总数，用实时 */
    const jsTruth = total;
    const rsTruth = rustTotal;
    if (jsv !== jsTruth) {
      problems.push(g.rel + '：总数写 JS ' + jsv + ' 条，实时 是 ' + jsTruth + ' 条');
    }
    if (rsv !== rsTruth) {
      problems.push(g.rel + '：总数写 Rust ' + rsv + ' 条，实时 是 ' + rsTruth + ' 条');
    }
  }

  /* 5.3 CHANGELOG 中英的「JS 测试 A → B 条」：B 必须等于实测总数，
         A 必须等于上一版的 B（跨版衔接），两边语言之间必须一致。 */
  const changelogs = [
    { rel: ZH_CHANGELOG, re: /JS 测试\s*\*{0,2}(\d+)\*{0,2}\s*→\s*\*{0,2}(\d+)\*{0,2}\s*条/, label: '中文 CHANGELOG' },
    { rel: EN_CHANGELOG, re: /JS tests\s*\*{0,2}(\d+)\*{0,2}\s*→\s*\*{0,2}(\d+)\*{0,2}/, label: '英文 CHANGELOG' },
  ];
  const claims = [];
  for (const c of changelogs) {
    const sec = currentSection(c.rel, version);
    if (!sec) {
      problems.push(c.rel + '：找不到 `## ' + version + ' 详情/details` 小节');
      continue;
    }
    const m = sec.match(c.re);
    if (!m) {
      /* 开发期（qa-tests 还没交最终数字）会先留一个占位符。
         这种情况要说清楚「是占位没回填」，而不是笼统的「找不到」——
         否则发版前看到这条只会在 CHANGELOG 里找格式问题。
         判据：小节里有「测试 514 →」这种半句但没数字，就算占位。 */
      if (/JS 测试\s*514\s*→|JS tests\s*514\s*→/.test(sec)) {
        problems.push(c.rel + '：当前版本的测试条数还是占位符（「514 → …」后面没数字），'
          + '等测试定稿后回填 —— 这是开发期的预期状态');
      } else {
        problems.push(c.rel + '：当前版本小节里找不到「JS 测试 A → B 条」');
      }
      continue;
    }
    claims.push({ label: c.label, from: Number(m[1]), to: Number(m[2]) });
    /* 当前版本这一节该跟谁比，取决于「它是不是已经发布过」：
       · 没基线 = 正在开发的这一版 → 对**实时计数**
       · 有基线 = 已经发布的那一版，但 version.json 还没往上跳
         （1.5.3 开发期就会这样：测试已经在涨，版本号还停在 1.5.2）
         → 对**冻结基线**，并把「实时已经超过它」当作提示而不是错误。
         否则开发期的每一次测试增量都会把 CI 打红，最后所有人学会无视红灯。 */
    const hasBaseline = !!baselines[version];
    if (hasBaseline) {
      if (Number(m[2]) !== baselines[version].js) {
        problems.push(c.rel + '：' + version + ' 段写 JS 测试到 ' + m[2] + ' 条，冻结基线是 '
          + baselines[version].js + ' 条');
      }
    } else if (Number(m[2]) !== total) {
      problems.push(c.rel + '：写 JS 测试到 ' + m[2] + ' 条，实际 ' + total + ' 条');
    }
  }
  if (claims.length === 2) {
    if (claims[0].from !== claims[1].from) {
      problems.push('中英 CHANGELOG 的**起始**测试数不一致：中文 ' + claims[0].from
        + ' / 英文 ' + claims[1].from + '（T-5 就是这个形态：514 vs 541）');
    }
    if (claims[0].to !== claims[1].to) {
      problems.push('中英 CHANGELOG 的**结束**测试数不一致：中文 ' + claims[0].to + ' / 英文 ' + claims[1].to);
    }
  }

  /* 5.4 CHANGELOG 里 Rust 单测数 */
  for (const c of [
    { rel: ZH_CHANGELOG, re: /Rust 单测\s*\*{0,2}(\d+)\*{0,2}\s*条/, label: '中文 CHANGELOG' },
    { rel: EN_CHANGELOG, re: /Rust unit tests[^0-9]{0,40}(\d+)/, label: '英文 CHANGELOG' },
  ]) {
    const sec = currentSection(c.rel, version);
    if (!sec) continue;
    const m = sec.match(c.re);
    if (m && Number(m[1]) !== rustTotal) {
      problems.push(c.rel + '：写 Rust 单测 ' + m[1] + ' 条，实际 ' + rustTotal + ' 条');
    }
  }

  /* 5.5 变异表：CHANGELOG 里的表必须与 mutations-<版本>.json 逐行一致。
         这是 T-3 的核心 —— 「47 条」的形态是表格与正文互相矛盾，
         所以两种检查都要做：① 正文里写的条数 = 数据行数；② 表格数据行 = JSON 行数。 */
  for (const t of [
    { ver: '1.5.2', zhHeader: '| 变异 | 期望 |', enHeader: '| Mutation | Must go red |', rel: [ZH_CHANGELOG, EN_CHANGELOG] },
    /*
     * 1.5.5 起每条发版都补一张变异表（1.5.2 那句「本版 N 条新护栏」
     * 当时只校验了一个版本，于是 1.5.3 / 1.5.4 都漏了这道对账）。
     * 表头用「变异 | 结果」/「mutation | result」—— 与 1.5.2 那张
     * 「变异 | 期望」不同，因为新表的每一格写的是**实测红成什么样**，
     * 而不只是「应当红」。
     */
    { ver: '1.5.5', zhHeader: '| 变异 | 结果 |', enHeader: '| mutation | result |', rel: [ZH_CHANGELOG, EN_CHANGELOG] },
  ]) {
    const data = readMutations(t.ver);
    if (!data) {
      problems.push('缺少 ' + mutationFile(t.ver) + '（变异表的单一来源）');
      continue;
    }
    const stats = mutationStats(data);
    const verSec = (rel) => {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const s = src.indexOf('## ' + t.ver + (rel === ZH_CHANGELOG ? ' 详情' : ' details'));
      if (s < 0) return null;
      const nx = src.indexOf('\n## ', s + 5);
      return src.slice(s, nx < 0 ? src.length : nx);
    };
    for (const rel of t.rel) {
      const sec = verSec(rel);
      if (!sec) {
        problems.push(rel + '：找不到 ' + t.ver + ' 详情段');
        continue;
      }
      const lines = sec.split('\n');
      const hdr = rel === ZH_CHANGELOG ? t.zhHeader : t.enHeader;
      const hi = lines.findIndex((l) => l.startsWith(hdr));
      if (hi < 0) {
        problems.push(rel + '：' + t.ver + ' 段里找不到变异表头 ' + hdr);
        continue;
      }
      let n = 0;
      for (let k = hi + 2; k < lines.length && lines[k].startsWith('|'); k++) n++;
      if (n !== stats.rows) {
        problems.push(rel + '：' + t.ver + ' 变异表有 ' + n + ' 个数据行，'
          + mutationFile(t.ver) + ' 是 ' + stats.rows + ' 行（T-3 就是这个形态）');
      }
      /*
       * 正文里的「N 条新护栏」必须等于独立用例数。
       * 1.5.5 的句子是「本版 8 条新护栏，全部做过变异验证…」，
       * 与 1.5.2 的「本版 47 条新护栏」形状相同，同一条正则能覆盖。
       */
      const claim = sec.match(/本版\s*(\d+)\s*条新护栏|All\s+(\d+)\s+new guards/);
      if (claim) {
        const said = Number(claim[1] || claim[2]);
        if (said !== stats.distinct) {
          problems.push(rel + '：正文写「' + said + ' 条新护栏」，'
            + mutationFile(t.ver) + ' 里独立用例是 ' + stats.distinct
            + ' 条（' + stats.rows + ' 行去重后；' + stats.same + ' 行是「同上」）');
        }
      }
    }
    /* 中英两版表格必须行数相同 —— 英文表只有 11 行而中文 59 行正是 1.5.2 的实况 */
    const counts = t.rel.map((rel) => {
      const sec = verSec(rel);
      if (!sec) return -1;
      const lines = sec.split('\n');
      const hi = lines.findIndex((l) => l.startsWith(rel === ZH_CHANGELOG ? t.zhHeader : t.enHeader));
      if (hi < 0) return -1;
      let n = 0;
      for (let k = hi + 2; k < lines.length && lines[k].startsWith('|'); k++) n++;
      return n;
    });
    if (counts[0] !== counts[1]) {
      problems.push('中英 CHANGELOG 的 ' + t.ver + ' 变异表行数不一致：中文 ' + counts[0]
        + ' / 英文 ' + counts[1] + '（T-3：英文表停在 11~24 行，中文补到 59 行）');
    }
  }

  /* 5.6 历史版本的 CHANGELOG 声称值 vs 冻结基线。
         这一条是 T-4/T-5 真正的修法：1.5.2 那段写「514 → 555」是**发布时**的
         事实，不能拿今天的实时计数去要求它（今天是 1.5.3 开发中的 556+）。
         但它必须和基线对得上，而基线本身要和 git 里的那次提交对得上。
         两套口径分开，才不会出现「为了不然 CI 红去改历史记录」这种反向操作。 */
  const versionNow = version;
  const seen = {};
  for (const src of [ZH_CHANGELOG, EN_CHANGELOG]) {
    const text = fs.readFileSync(path.join(ROOT, src), 'utf8');
    const re = src === ZH_CHANGELOG
      ? /JS 测试\s*\*{0,2}(\d+)\*{0,2}\s*→\s*\*{0,2}(\d+)\*{0,2}\s*条/g
      : /JS tests\s*\*{0,2}(\d+)\*{0,2}\s*→\s*\*{0,2}(\d+)\*{0,2}/g;
    /* 每个 match 归到它前面最近的那个 `## <版本>` 标题 */
    for (const m of text.matchAll(re)) {
      const before = text.slice(0, m.index);
      const hs = [...before.matchAll(/^## (\d+\.\d+\.\d+)/gm)];
      if (!hs.length) continue;
      const ver = hs[hs.length - 1][1];
      if (ver === versionNow) continue;            // 当前版本由 5.3 按实时计数管
      if (!baselines[ver]) continue;               // 更老的版本没冻结基线，跳过（不猜）
      const from = Number(m[1]);
      const to = Number(m[2]);
      if (to !== baselines[ver].js) {
        problems.push(src + '：' + ver + ' 说 JS 测试到 ' + to + ' 条，冻结基线是 '
          + baselines[ver].js + ' 条（' + baselines[ver].js + ' 是那一版发布时的真实计数）');
      }
      /* 起始数必须等于上一版的基线合计（跨版衔接，T-5 的 514 vs 541 就是这里断的） */
      const prev = Object.keys(baselines).filter((v) => cmpVer(v, ver) < 0).pop();
      if (prev && from !== baselines[prev].js) {
        problems.push(src + '：' + ver + ' 说起始 ' + from + ' 条，但上一版 ' + prev
          + ' 的基线是 ' + baselines[prev].js + ' 条（T-5：514 vs 541 就是起始数抄错）');
      }
      seen[ver] = seen[ver] || {};
      seen[ver][src] = { from, to };
    }
  }
  /* 中英两版对历史版本的声称必须完全一致 */
  for (const [ver, o] of Object.entries(seen)) {
    if (o[ZH_CHANGELOG] && o[EN_CHANGELOG]) {
      if (o[ZH_CHANGELOG].from !== o[EN_CHANGELOG].from || o[ZH_CHANGELOG].to !== o[EN_CHANGELOG].to) {
        problems.push('中英 CHANGELOG 对 ' + ver + ' 的测试数不一致：中文 '
          + o[ZH_CHANGELOG].from + ' → ' + o[ZH_CHANGELOG].to
          + ' / 英文 ' + o[EN_CHANGELOG].from + ' → ' + o[EN_CHANGELOG].to);
      }
    }
  }

  /* 输出 */
  process.stdout.write('实际：JS ' + total + ' 条 / Rust ' + rustTotal + ' 条\n');
  for (const r of report) {
    process.stdout.write('  ' + r.label + '表格：' + r.rows + ' 行，条数合计 ' + r.sum + '\n');
  }
  for (const c of claims) {
    process.stdout.write('  ' + c.label + '：' + c.from + ' → ' + c.to + '\n');
  }
  if (baselines[version]) {
    /* 提醒，不是错误：版本号还停在已发布的版本上，但仓库里已经有新测试了。
       这时候正确的动作是让 lead 把 version.json 推到新版本、开一个新段落。 */
    const drift = total - baselines[version].js;
    if (drift > 0) {
      process.stdout.write('  ↳ 注意：实时 JS 测试比 ' + version + ' 的冻结基线多 ' + drift
        + ' 条 —— 说明新版本已经在开发中，但 version.json 还停在 ' + version
        + '。发版前记得开新段落。\n');
    }
  }
  const mutData = readMutations('1.5.2');
  if (mutData) {
    const m = mutationStats(mutData);
    process.stdout.write('  变异表（1.5.2）：' + m.rows + ' 数据行 = ' + m.distinct
      + ' 独立用例 + ' + m.same + ' 行「同上」\n');
  }
  if (problems.length) {
    process.stdout.write('\n✗ 发现 ' + problems.length + ' 处数字漂移：\n');
    for (const p of problems) process.stdout.write('  · ' + p + '\n');
    process.stdout.write('\n修法：node scripts/test-count.js --table zh / --table en 生成正确的行，\n'
      + '      按行手工替换（不要整表粘贴，顺序与描述是人工维护的）。\n');
    return 1;
  }
  process.stdout.write('\n✓ 双手册表格、总数行、中英 CHANGELOG 与实测一致\n');
  return 0;
}

/* ---------------------------------------------------------------
 * main
 * --------------------------------------------------------------- */
function main(argv) {
  const arg = argv.slice(2);
  if (arg.includes('--json')) {
    const rows = countAll();
    const rust = countRust();
    process.stdout.write(JSON.stringify({
      files: rows,
      total: rows.reduce((n, r) => n + r.count, 0),
      rust: { total: rust.total, files: rust.per },
    }, null, 2) + '\n');
    return 0;
  }
  if (arg.includes('--total')) {
    process.stdout.write(String(countAll().reduce((n, r) => n + r.count, 0)) + '\n');
    return 0;
  }
  const ti = arg.indexOf('--table');
  if (ti >= 0) {
    const lang = arg[ti + 1] === 'en' ? 'en' : 'zh';
    const table = readHandbookTable(lang === 'en' ? EN_HANDBOOK : ZH_HANDBOOK);
    for (const line of generateTable(lang, table)) process.stdout.write(line + '\n');
    return 0;
  }

  /* --mutations <ver> --lang zh|en       生成表格行
     --mutations <ver> --count            打「数据行数 / 独立用例数 / 同上行数」 */
  const mi = arg.indexOf('--mutations');
  if (mi >= 0) {
    const version = arg[mi + 1] || '';
    const data = readMutations(version);
    if (!data) {
      process.stderr.write('找不到 ' + mutationFile(version) + '（--mutations 需要带版本号，如 --mutations 1.5.2）\n');
      return 1;
    }
    const stats = mutationStats(data);
    if (arg.includes('--count')) {
      process.stdout.write(JSON.stringify(stats) + '\n');
      return 0;
    }
    const lang = arg[arg.indexOf('--lang') + 1] === 'en' ? 'en' : 'zh';
    const hdr = lang === 'en'
      ? ['| Mutation | Must go red |', '|---|---|']
      : ['| 变异 | 期望 |', '|---|---|'];
    for (const h of hdr) process.stdout.write(h + '\n');
    for (const r of data.rows) {
      process.stdout.write('| ' + (lang === 'en' ? r.en + ' | ' + r.enExpect : r.zh + ' | ' + r.zhExpect) + ' |\n');
    }
    return 0;
  }
  if (arg.includes('--check')) return check();
  if (arg.includes('--fix')) return fix();

  printHuman();
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = { countFile, countAll, countRust, readHandbookTable, generateTable, currentSection };
