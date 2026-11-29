/* ============================================================
   「名单一致性」检查的回归测试（审查 3.1）

   scripts/check-manifest-consistency.js 本身是个 CI 脚本，
   这里只做两件事：
     ① 断言它在**当前仓库**上必须通过（防止有人改坏了名单表）；
     ② 用临时副本注入已知的历史缺陷（1.3.0 的 G-01 / D-09），
        断言它**能抓出来** —— 一个抓不到问题的检查器比没有更糟。
   ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/*
 * 注意：检查脚本把「失败项」打到 stderr、「通过项」打到 stdout
 * （这是脚本的合理设计：CI 里红色的是错误）。断言时必须看合并输出，
 * 否则会出现「确实失败了、但测试说没报出对应文案」的假阴性。
 */
const runCheck = (cwd) => {
  const r = spawnSync(process.execPath,
    [path.join(cwd, 'scripts', 'check-manifest-consistency.js')],
    { cwd: cwd, encoding: 'utf8', timeout: 30000 });
  r.all = (r.stdout || '') + (r.stderr || '');
  return r;
};

test('名单一致性：当前仓库必须通过', () => {
  const r = runCheck(ROOT);
  assert.strictEqual(r.status, 0,
    '名单检查未通过（三端命令/路径/状态码/版本号有不一致）：\n' + r.stdout + r.stderr);
});

/* 工具：把仓库复制到临时目录，改一处，跑检查 */
function withMutatedCopy(mutate, cb) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ripple-manifest-'));
  try {
    /*
     * 只复制检查需要的文件，比全仓 cp -a 快得多。
     *
     * ⚠️ 这份清单必须覆盖 checker **每一段**要读的文件。漏一个的后果不是
     * 「少测一条」，而是整段检查在临时副本里直接崩掉（ENOENT / require 失败），
     * 于是「确实失败了」碰巧成立、而「失败原因是我们注入的那个缺陷」不成立 ——
     * 断言具体报错文案的那一行就会红。1.3.5 加 [D] 的唯一解析器
     * （scripts/version-facts.js）时就是漏了它，导致「能抓出版本漂移」这条
     * 回归测试变成了假失败：报的是「解析器不可用」而不是「Cargo.toml 版本不对」。
     */
    const need = [
      'scripts/check-manifest-consistency.js',
      /* [D]/[G] 的唯一版本解析器 —— 漏了它 D 段直接报「不可用」 */
      'scripts/version-facts.js',
      'version.json',
      'server.js', 'app/js/netease.js', 'app/js/app.js', 'app/js/version.js',
      'app/sw.js', 'android/app/src/main/java/com/ripple/app/NeteaseClient.java',
      'desktop/src-tauri/src/netease.rs', 'desktop/src-tauri/tauri.conf.json',
      'desktop/src-tauri/Cargo.toml', 'desktop/src-tauri/Cargo.lock',
      /* [D] 的其余版本副本（少一个只会多报一条「文件不存在」，但会让
         「Cargo.toml 漂移」这条用例的失败原因变得不干净） */
      'android/app/build.gradle',
      'android/app/src/main/java/com/ripple/app/CrashLog.java',
      'android/app/src/main/java/com/ripple/app/RippleApp.java',
      /* [F] SHELL vs index.html */
      'app/index.html', 'app/manifest.webmanifest',
      /* [G] 同步侧声明 + 文档侧清单 */
      'android/sync-version.sh', 'CONTRIBUTING.md',
      /*
       * [J] 独立上游路径的常量来源（1.4.0 审查 M-12 新增的检查段）。
       * 与上面注释警告的是同一件事：checker 新读一个文件就必须补进这份清单，
       * 否则整段在临时副本里 ENOENT 崩掉，断言会变成假失败。
       */
      'server-security.js',
      /* [A/B] 独立主机端点的 Java 侧常量所在文件已在上面覆盖；
         [H] 需要 capabilities 目录（两份能力文件都要） */
      'desktop/src-tauri/capabilities/default.json',
      'desktop/src-tauri/capabilities/lyric.json',
    ];
    /*
     * [K]（1.4.0-2 审查 N-3）要校验「index.html / sw.js 引用的每一个前端资源
     * 是否真的在磁盘上」，它读的是 **app/ 下几乎所有文件**（js / css / assets /
     * manifest）。这类「读了整棵目录」的检查段没法靠上面的 need 清单逐条追 ——
     * 手写清单迟早点漏，而漏一个的表现是段内报「文件不存在」的假红。
     *
     * 所以 app/ 整棵拷过去，而不是逐文件列。tests/ 同理：run.sh 的
     * `find tests -name '*.test.js'` 是 [K] 的另一路输入。
     *
     * 注意：整棵拷贝必须发生在 mutate() **之前**，否则会把注入的缺陷覆盖掉。
     */
    for (const dir of ['app', 'tests']) {
      const srcDir = path.join(ROOT, dir);
      if (!fs.existsSync(srcDir)) continue;
      fs.cpSync(srcDir, path.join(tmp, dir), { recursive: true });
    }

    for (const rel of need) {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), dst);
    }
    mutate(tmp);
    cb(runCheck(tmp), tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('名单一致性：能抓出「Rust 上游路径漂移」（D-09 同类）', () => {
  withMutatedCopy((tmp) => {
    const f = path.join(tmp, 'desktop/src-tauri/src/netease.rs');
    const s = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, s.replace('"personal_fm" => self.post("v1/radio/get"',
      '"personal_fm" => self.post("personal/fm"'));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, '改错 Rust 的 personal_fm 路径后，检查必须失败');
    assert.match(r.all, /三端路径不一致/, '应报「三端路径不一致」，实际：' + r.stdout);
  });
});

test('名单一致性：能抓出「扫码状态码漏项」（G-01 blocker 同类）', () => {
  withMutatedCopy((tmp) => {
    const f = path.join(tmp, 'app/js/netease.js');
    const s = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, s.replace('SUCCESS: 803', 'SUCCESS: 804'));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, 'QR_STATES 里把 803 改错后，检查必须失败');
    assert.match(r.all, /QR_STATES 缺少 SUCCESS: 803/);
  });
});

test('名单一致性：能抓出「白名单绕过常量」（G-01 的根因形态）', () => {
  withMutatedCopy((tmp) => {
    const f = path.join(tmp, 'app/js/netease.js');
    const s = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, s.replace('QR_STATE_CODES.indexOf(codeNum)', 'codeNum === 200'));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, '白名单不再由 QR_STATE_CODES 驱动时，检查必须失败');
    assert.match(r.all, /QR_STATE_CODES/);
  });
});

test('名单一致性：能抓出「桌面端版本漂移」（D-02 同类）', () => {
  withMutatedCopy((tmp) => {
    const f = path.join(tmp, 'desktop/src-tauri/Cargo.toml');
    const s = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, s.replace(/^version = "[0-9.]+"/m, 'version = "1.2.3"'));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, 'Cargo.toml 版本落后时，检查必须失败');
    assert.match(r.all, /Cargo\.toml/);
  });
});

/* ============================================================
   B-1 的真实场景：Cargo.toml 里 [package] 之前还有别的 version 键

   这是 1.3.5 报告里那一条 blocker 的**原始形态**，比上面那条「直接改
   [package].version」更刁钻：文件里第一处 ^version = 是别的表，
   而 [package].version 是旧的。

   旧实现（sed "0,/^version = .../" + 四处 sed|head -1）会：
     · 同步时改错表（改到第一处），[package].version 纹丝不动；
     · 检查时也读错表（读第一处），于是刚好读到「刚被改对的那个」→ 报绿。
   写与查共用同一个错误判据，断言恒等于改写结果。

   现在 scripts/version-facts.js 先切 [package] 段再取 version，
   所以这条必须能抓出来。
   ============================================================ */
test('名单一致性：能抓出「Cargo.toml [package] 之前有 version 键」的漂移（B-1）', () => {
  withMutatedCopy((tmp) => {
    const f = path.join(tmp, 'desktop/src-tauri/Cargo.toml');
    const s = fs.readFileSync(f, 'utf8');
    /*
     * 构造：在文件最前面插一个带 version 键的表（真实版本号，看起来完全正常），
     * 再把 [package].version 改成旧值。按「读第一处」的旧判据会读到 1.3.6 报绿，
     * 而 Tauri 打包实际用的是 [package].version = 1.2.3。
     */
    const vj = JSON.parse(fs.readFileSync(path.join(tmp, 'version.json'), 'utf8'));
    const mutated = '[patch.crates-io]\nversion = "' + vj.versionName + '"\n\n'
      + s.replace(/^(\[package\][^\n]*\n(?:[^\n]*\n)*?version = ")[0-9.]+(")/m,
        '$11.2.3$2');
    fs.writeFileSync(f, mutated);
  }, (r) => {
    assert.notStrictEqual(r.status, 0,
      '[package].version 是 1.2.3、文件第一处 version 是最新值时，检查必须失败');
    assert.match(r.all, /Cargo\.toml/,
      '失败信息要点名 Cargo.toml（实际输出：\n' + r.all + '）');
  });
});

/* ============================================================
   [K] 被引用的文件必须① 在磁盘存在 ② 在 git index 里（N-3）

   这是 N-3 的**护栏自己的护栏**：一个抓不到问题的检查器比没有更糟。
   两条用例分别打两层判据：
     · 磁盘缺失 —— 引用了一条不存在的资源（删文件/改名忘了改引用）
     · index 缺失 —— 文件在磁盘上、但不被 git 跟踪（N-3 的原始形态）
   ============================================================ */
test('[K]：引用了但磁盘上不存在的文件必须报红（第①层）', () => {
  withMutatedCopy((tmp) => {
    /*
     * 在 sw.js 的 SHELL 里插一条磁盘上根本没有的路径。
     * 注意不能只改 index.html —— [F] 段会先报「index.html 有、SHELL 没有」，
     * 那会让失败原因不纯（我们要断言的是 [K] 第①层，不是 F 段）。
     * 两边都插则 [F] 一致、只有 [K] 会红。
     */
    const sw = path.join(tmp, 'app/sw.js');
    const swSrc = fs.readFileSync(sw, 'utf8');
    fs.writeFileSync(sw, swSrc.replace(
      "const SHELL = [\n  './', './index.html', './manifest.webmanifest',",
      "const SHELL = [\n  './', './index.html', './manifest.webmanifest', './js/zz_k_missing.js',"));

    const html = path.join(tmp, 'app/index.html');
    const htmlSrc = fs.readFileSync(html, 'utf8');
    fs.writeFileSync(html, htmlSrc.replace(
      '<script src="js/recognize.js"></script>',
      '<script src="js/recognize.js"></script>\n<script src="js/zz_k_missing.js"></script>'));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, '引用一条不存在的资源时，检查必须失败');
    assert.match(r.all, /zz_k_missing\.js[\s\S]*磁盘上不存在/,
      '[K] 应报「被引用但磁盘上不存在」并点名该文件（实际输出：\n' + r.all + '）');
  });
});

test('[K]：被引用但不在 git index 里的文件必须报红（第②层，N-3 原形）', (t) => {
  /*
   * 临时副本里**没有 .git**，按设计 [K] 会跳过第②层。
   * 所以这里必须造一个临时 git 仓库，否则这条用例会「因为根本没有 index 而通过」——
   * 那是假绿，正是 N-3 那种「检查器看起来在跑、其实没在查」的形态。
   */
  const { spawnSync } = require('node:child_process');
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('本机没有 git，跳过 index 层用例');
    return;
  }

  withMutatedCopy((tmp) => {
    const git = (args) => spawnSync('git', args, { cwd: tmp, encoding: 'utf8' });

    /* 造 index：把 app/ 整棵加进去（对应「正常状态」），
       然后单独放一个**未 add** 的文件并让 index.html 引用它。 */
    git(['init', '-q']);
    git(['add', '-A']);
    fs.writeFileSync(path.join(tmp, 'app/js/zz_k_untracked.js'), '/* 未 add 的探针 */\n');
    const html = path.join(tmp, 'app/index.html');
    const htmlSrc = fs.readFileSync(html, 'utf8');
    fs.writeFileSync(html, htmlSrc.replace(
      '<script src="js/recognize.js"></script>',
      '<script src="js/recognize.js"></script>\n<script src="js/zz_k_untracked.js"></script>'));
    const sw = path.join(tmp, 'app/sw.js');
    fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace(
      "const SHELL = [\n  './', './index.html', './manifest.webmanifest',",
      "const SHELL = [\n  './', './index.html', './manifest.webmanifest', './js/zz_k_untracked.js',"));
  }, (r) => {
    assert.notStrictEqual(r.status, 0, '引用一个未 git add 的文件时，检查必须失败');
    assert.match(r.all, /zz_k_untracked\.js[\s\S]*不在 git index 里/,
      '[K] 应报「不在 git index 里」并点名该文件（实际输出：\n' + r.all + '）');
  });
});

/* ---------------------------------------------------------------
 * beforeBuildCommand：必须是无 shell 特殊字符的单命令 + 目标脚本存在
 *
 * 这条守的是 1.4.0 发版时连续踩的两次坑（都是同一个位置的两种失败）：
 *
 *   ① 路径依赖 cwd：原来写 `bash ../build-frontend.sh`，
 *      tauri 执行它时的 cwd 是 **desktop/**（CI 日志实测），
 *      于是解析成仓库根的上层 → 127 找不到文件，**两个平台都打不出包**。
 *
 *   ② 命令含 shell 特殊字符：我第二版把探测逻辑写成一条
 *      `bash -c 'for f in ...; do ... $(pwd) ...'`，
 *      Linux 的 `sh -c` 能跑，Windows 的 `cmd /S /C` 直接报
 *      `syntax error near unexpected token '('` —— 只有 window 那次会红。
 *
 * 所以判据是两条形状约束 + 一条存在性约束：
 *   · 不含引号 / $ / ( ) / ; / | / & / 反引号 —— 保证 cmd 与 sh 都能原样透传；
 *   · 指向的脚本在磁盘上真实存在；
 *   · 不该再出现 `../xxx.sh` 这种依赖 cwd 的相对路径。
 * --------------------------------------------------------------- */
test('beforeBuildCommand 必须是无特殊字符的单命令，且目标脚本存在', () => {
  const conf = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/tauri.conf.json'), 'utf8')
  );
  const cmd = conf.build && conf.build.beforeBuildCommand;
  assert.ok(typeof cmd === 'string' && cmd.length > 0,
    'tauri.conf.json 必须有 build.beforeBuildCommand');

  /* ① 不含会让 Windows cmd 解析失败的字符 */
  const nasty = /['"$()`;&|<>{}[\]\\*?#~]/;
  assert.ok(!nasty.test(cmd),
    'beforeBuildCommand 不能含 shell 特殊字符（Windows 用 cmd /S /C 执行，'
    + '实测 `$(pwd)` 和单引号会让它报 syntax error）。当前值：' + cmd);

  /* ② 不能是依赖 cwd 的 ../ 路径 */
  assert.ok(!cmd.includes('../'),
    'beforeBuildCommand 不能用 ../ 相对路径 —— tauri 执行它时的 cwd 是 desktop/，'
    + '`../xxx` 会解析到仓库外。当前值：' + cmd);

  /* ③ 指向的脚本必须真实存在（按命令里的文件名在 desktop/ 下找） */
  const m = /(?:^|\s)(\S+\.sh)$/.exec(cmd);
  assert.ok(m, 'beforeBuildCommand 应当指向一个 .sh 脚本，当前值：' + cmd);
  const target = path.join(ROOT, 'desktop', m[1]);
  assert.ok(fs.existsSync(target),
    'beforeBuildCommand 指向的脚本不存在：desktop/' + m[1]);

  /* ④ 该脚本要被 git 跟踪（否则 CI 全新 checkout 里没有它 —— 同 N-3 那类坑） */
  const tracked = require('node:child_process')
    .execSync('git ls-files -- ' + JSON.stringify('desktop/' + m[1]), { cwd: ROOT })
    .toString().trim();
  assert.ok(tracked !== '', 'desktop/' + m[1] + ' 必须已 git add（同 N-3：文件不在 index 里，'
    + 'CI 全新 checkout 就没有它）');
});
