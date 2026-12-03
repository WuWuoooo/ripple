/*
 * 构建期注释剥离器（scripts/strip-comments.js）的回归测试。
 *
 * 为什么这个脚本值得一整套测试：
 *   它捏的是**要发到用户手机上的代码**。剥错一个字符的后果不是 CI 变红，
 *   而是用户装上去白屏 —— 而白屏用户在 README 里只会说「打不开」。
 *   我在开发它的时候就已经踩到 4 个真 bug：
 *     ① `(v / 1000)` 的除号被当正则开头，一路吞掉整段代码
 *     ② 正则里的 `\/\/`（转义斜杠）被当行注释，正则从中间断掉
 *     ③ `fetch('https://x')` 里的 `('` 粘成一个 token，URL 被切成 `https:`
 *     ④ 块注释 `/* … *\/` 被当正则字面量，注释一个都没删掉（体积只降 17.9%）
 *   ①②③ 都会让产物语法错误（好在有护栏），④ 是静默的、只表现为「怎么没变小」。
 *
 * 这四条现在每一条都有用例钉住。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const STRIP = path.join(ROOT, 'scripts', 'strip-comments.js');
const { stripJs, stripCss, stripHtml } = require(STRIP);

/** 剥离结果必须仍是可解析的 JS（① 可解析性） */
function parses(code) {
  try {
    new vm.Script(code);
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------------------------------------------- ④ 块注释必须真的被删 */

test('块注释被删除（不是被当成正则字面量留着）', () => {
  const out = stripJs('/* hello */ var a = 1;');
  assert.equal(out.includes('hello'), false,
    '块注释没删掉 —— 这在实测里表现为「体积只降 17.9% 而不是 36.6%」，'
    + '因为 `/*` 在允许正则的位置会被误判成正则字面量');
  assert.equal(parses(out), true);
});

test('行注释被删除，换行保留（行号不整体错位）', () => {
  const out = stripJs('var a = 1; // hello\nvar b = 2;');
  assert.equal(out.includes('hello'), false);
  assert.equal(out.split('\n').length, 2, '行注释的换行被一起吃掉了，行号会整体错位');
});

/* ------------------------------------------- ① 除号 vs 正则的消歧 */

test('除号不被当正则开头：(v / 1000) 必须原样保留', () => {
  const src = 'var k = (v / 1000).toFixed(1);';
  assert.equal(stripJs(src), src,
    '除号被当成了正则开头 —— 会一路吞到下一个斜杠，整段代码变成字符串');
});

test('除号后跟注释：除号保留、注释删除', () => {
  const out = stripJs('var k = v / 2; // half');
  assert.ok(out.includes('v / 2'), '除号被当成了正则或注释起点');
  assert.equal(out.includes('half'), false);
});

/* ---------------------------------------- ② 正则里的转义斜杠 */

test('正则里的 \\/\\/ 不被当行注释（^(https?:)? origin 判断）', () => {
  const src = 'if (/^(https?:)?\\/\\//i.test(s)) x();';
  const out = stripJs(src);
  assert.equal(out, src,
    '正则里的 \\/\\/ 被当成行注释，正则从中间断掉 → 剥离后报 "Invalid regular expression: missing /"');
  assert.equal(parses(out), true, '剥离后语法必须有效');
});

test('正则后跟行注释：正则完整、注释删掉', () => {
  const out = stripJs('var r = /ab+/g; // tail');
  assert.ok(out.includes('/ab+/g'), '正则字面量被破坏');
  assert.equal(out.includes('tail'), false);
});

/* ---------------------------------- ③ 字符串里的 // 不能被当注释 */

test('字符串里的 https:// 完整保留（最常见的截断点）', () => {
  const src = "fetch('https://api.github.com/x', {})";
  const out = stripJs(src);
  assert.ok(out.includes('https://api.github.com/x'),
    'URL 被切成 https: —— 语法仍然合法，所以只靠语法检查抓不到，'
    + '必须靠「字面量逐条比对」那道护栏');
  assert.equal(out, src);
});

test('模板字符串里的 // 同样保留', () => {
  const src = 'var u = `https://a.b/c`;';
  assert.equal(stripJs(src), src);
});

/* -------------------------------------------------- CSS / HTML */

test('CSS 块注释删除，字符串里的 /* 保留', () => {
  const css = "body{color:red} /* note(含{花括号}) */ a{content:'/*x*/'}";
  const out = stripCss(css);
  assert.equal(out.includes('note'), false, 'CSS 注释没删');
  assert.ok(out.includes("'/*x*/'"), 'CSS 字符串里的 /* 被误删');
});

test('HTML 注释删除，<script> 与 <style> 内部一个字节都不动', () => {
  const html = [
    '<!DOCTYPE html><html><head>',
    '<script>var a = 1; // 行注释必须保留</script>',
    '<style>a{color:red}/* 保留 */</style>',
    '</head><body><!-- 删掉我 --><p>x</p></body></html>',
  ].join('');
  const out = stripHtml(html);
  assert.equal(out.includes('删掉我'), false, 'HTML 注释没删');
  assert.ok(out.includes('// 行注释必须保留'),
    '内联 <script> 里的内容被改动了 —— 实测这个错会让 window.Player 整个消失，'
    + '页面看着能开但播放全废，而且不抛任何异常');
  assert.ok(out.includes('/* 保留 */'), '内联 <style> 里的内容被改动了');
});

/* ------------------------------------------------ 真仓库端到端 */

test('对真 app/ 跑一遍：产物可解析、体积确实变小', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-e2e-'));
  try {
    const r = execFileSync('node', [STRIP, path.join(ROOT, 'app'), outDir], {
      encoding: 'utf8',
    });
    const m = r.match(/(\d+) → (\d+)/);
    assert.ok(m, '脚本没有输出体积对比，输出是：' + r.slice(0, 200));
    const before = +m[1];
    const after = +m[2];
    assert.ok(after < before * 0.75,
      `只降了 ${((before - after) * 100 / before).toFixed(1)}%，`
      + '预期 ≥25% —— 降幅过小通常意味着注释没被删干净（例如被当成正则字面量）');

    // 每个剥离后的 JS 都必须仍可解析（这是 ① 护栏在做的事，这里独立复核一次）
    const jsDir = path.join(outDir, 'js');
    for (const f of fs.readdirSync(jsDir)) {
      if (!f.endsWith('.js')) continue;
      const code = fs.readFileSync(path.join(jsDir, f), 'utf8');
      assert.equal(parses(code), true, `${f} 剥离后语法错误`);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

/*
 * ---------------------------------------------------------------
 * 三道护栏的「元测试」：证明它们真的会红
 *
 * 只测「正常输入不报错」是不够的 —— 一个恒返回 null 的护栏也是绿的。
 * 这里直接造三种「语法合法但语义错了」的变异剥离器，确认对应护栏能抓到。
 * 这几条不跑真仓库（太慢），改用一份最小 fixture。
 * ---------------------------------------------------------------
 */
function runMutatedStrip(mutateSrc, fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-mut-'));
  const inDir = path.join(dir, 'in');
  fs.mkdirSync(path.join(inDir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(inDir, 'js', 'a.js'), fixture);
  const script = path.join(dir, 'mut.js');
  fs.writeFileSync(script, mutateSrc);
  try {
    execFileSync('node', [script, inDir, path.join(dir, 'out')], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return null;              // 没抛 = 没拦住
  } catch (e) {
    return (e.stderr || '') + (e.stdout || '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('元测试：字符串护栏能抓住「URL 被静默改写」', () => {
  /*
   * 变异位置必须在「拼回之后」。
   *
   * 我先在 stripJs 开头改 src（src.replace(/http:\/\//g,'http:')），结果没用 ——
   * 因为 tokenize 是拿改过的 src 扫的，token.raw 里存的就是改过的内容，
   * 自检再扫一遍原文 vs 产物，两边都被改了，自然一样。
   * 这个坑本身很说明问题：**变异要打在判据真正读取的那个位置上**，
   * 打在别的环节会得到「护栏失效」的假结论。
   */
  // 注入口在 stripJs 的最终返回处（它现在返回 res 而不是 out）
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace("  let res = res2.join('');",
      "  let res = res2.join('').replace(/https:\\/\\//g, 'http:');");
  const err = runMutatedStrip(src, "var u = 'https://a.b/c';\n");
  assert.ok(err && /字符串字面量被改动/.test(err),
    '把 https:// 改写掉（语法完全合法）时护栏没报错 —— 这类 bug 会静默发到用户手上');
});

test('元测试：幂等护栏能抓住「剥离不彻底」', () => {
  /*
   * 变异：让压缩阈值随**调用次数**变化（第 1 次留 2 个换行，之后留 1 个）。
   *
   * 这是唯一一个真正不幂等的构造：strip(strip(x)) !== strip(x) 由构造保证，
   * 不依赖样本数据、也不依赖运气。
   *
   * 我在这里耗了六轮，试过 4 个**看起来对、其实幂等**的变体，全记下来：
   *   ① `res.replace(/\n\n+/g,'\n')`：第一遍就压干净，第二遍不变
   *   ② `res + ' '.repeat(res.length % 3)`：取模两轮恰好相同，偶然收敛
   *   ③ `res + String.fromCharCode(10)`：第二次的「去尾部空行」会把它清掉再补回
   *   ④ 在输出里插固定空行：第二遍 tokenize 后又按阈值压回原样
   * 共同点：它们都在**同一套规则**上加扰动，而规则会把扰动吃掉。
   * 另外第 5 次失败是我把替换锚点写成了不含行尾注释的短串 ——
   * 真实那行末尾有 `// collapse：最多 2 个换行`，replace 因此静默不命中。
   * 那次「变异没生效」也被我误读成「护栏失效」。
   */
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace(
      'function stripJs(src, blankMode) {',
      'let __n = 0;\nfunction stripJs(src, blankMode) { __n++;',
    )
    .replace(
      'Math.min(nl, 2)) + tail);',
      'Math.min(nl, __n === 1 ? 2 : 1)) + tail);',
    );
  const err = runMutatedStrip(src, 'var a=1;\n\n\n\nvar b=2;\n');
  assert.ok(err && /不幂等/.test(err), '剥离不幂等时护栏没报错');
});

test('元测试：可解析护栏能抓住「正则被截断」', () => {
  // 禁掉正则分支 → \/\/ 会被当行注释 → 产物语法错误
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace("if (c === '/' && !isCommentStart) {", 'if (false) {');
  const err = runMutatedStrip(src, 'if (/^(https?:)?\\/\\//i.test(s)) x();\n');
  assert.ok(err, '正则分支被禁用后产物有语法错误，但护栏没红');
});

/* ============================================================
 * CSS / HTML 的空行处理（用户第二轮的反馈）
 * ============================================================
 * 用户看到安装包里 JS 已经没空行了，但 CSS 和 HTML 里还有 —— 拉出来量了一下：
 *   base.css 55.8% 空行、components.css 59.3%、index.html 29.8%。
 * 这些是「删注释留换行」在另外两种文件上留下的同一份副产物。
 *
 * 但 CSS / HTML 的空白规则和 JS 完全不同，所以这一组测试的重点不是「变小了」，
 * 而是「删对了」—— 尤其是 HTML 里 inline 元素之间的空白是**渲染内容**。
 */

test('CSS：删注释后空行被压掉（这是用户报的第三个文件类型）', () => {
  const css = 'a{color:red}\n\n\n\n\nb{color:blue}\n';
  const out = stripCss(css);
  assert.equal(out.includes('\n\n\n'), false, 'CSS 连续空行没被压');
  assert.ok(out.includes('a{color:red}') && out.includes('b{color:blue}'), 'CSS 规则被破坏了');
});

test('CSS：字符串里的内容一个字节都不能动', () => {
  const css = "a::after{content:'  两个空格  '}\n\n\nb{margin:0}";
  const out = stripCss(css);
  assert.ok(out.includes("content:'  两个空格  '"),
    'CSS 字符串里的空格被动了 —— 那是渲染出来的内容，不是格式');
});

test('CSS：white-space 声明必须原样保留', () => {
  // app/css/components.css 里有 3 处 white-space:pre-wrap
  const css = 'a{white-space:pre-wrap}\n\n\nb{color:red}';
  const out = stripCss(css);
  assert.ok(out.includes('white-space:pre-wrap'), 'white-space 声明被破坏');
});

test('HTML：inline 元素之间的空白必须保留（否则文字会粘连）', () => {
  /*
   * 这是本轮最关键的一条。index.html 里实测有 11 处这种结构
   * （导航栏 <a> 之间、<b> 与 <i> 之间）。
   * `<b>Ripple</b>\n<span>涟漪</span>` 渲染成「Ripple 涟漪」；
   * 如果把中间的换行也删掉就变成「Ripple涟漪」—— 而且不会有任何报错。
   */
  const html = '<b>Ripple</b>\n\n<span>涟漪</span>';
  const out = stripHtml(html);
  assert.ok(out.includes('</b>\n') || out.includes('</b> '),
    'inline 元素之间的换行被删了，文字会粘连成「Ripple涟漪」');
  assert.equal(out.includes('Ripple涟漪'), false);
});

test('HTML：<script>/<style> 内部空行不动（它们的内容由各自剥离器管）', () => {
  const html = '<script>var a=1;\n\n\nvar b=2;</script><p>x</p>';
  const out = stripHtml(html, 'strip-blank');
  assert.ok(out.includes('var a=1;\n\n\nvar b=2;'),
    '<script> 内部的空行被 HTML 剥离器动了 —— 越界了，那属于 JS 的内容');
});

test('HTML：删注释的结果不能被后续分段覆盖回去', () => {
  /*
   * 元测试级别的坑：我第一版在「按块分段删空行」时，从**原始 src** 重新找
   * <script> 边界再拼回去，于是刚删掉的注释又原样回来了。
   * 这条断言就是钉住「分段必须基于已删注释的文本」。
   */
  const html = '<body><!-- 删掉我 --><p>x</p></body>';
  assert.equal(stripHtml(html).includes('删掉我'), false,
    '注释被分段逻辑重新带回来了');
  assert.equal(stripHtml(html, 'strip-blank').includes('删掉我'), false);
});

test('三种文件都用同一个 blank 模式（防止只改了 JS 忘了 CSS/HTML）', () => {
  /*
   * 这个坑我实际踩了：改成 `JS_EXT ? stripJs(text,blankMode) : fn(text)` 之后，
   * CSS/HTML 走的还是不带模式的调用，表现为「空行一点没少」，
   * 而体积数字又接近，很容易误读成「已经生效了」。
   */
  const js = 'var a=1;\n\n\nvar b=2;';
  const css = 'a{}\n\n\nb{}';
  const html = '<p>a</p>\n\n\n<p>b</p>';
  for (const [name, out] of [['js', stripJs(js, 'strip-blank')],
                             ['css', stripCss(css, 'strip-blank')],
                             ['html', stripHtml(html, 'strip-blank')]]) {
    assert.equal(out.includes('\n\n'), false, name + ' 在 strip-blank 下仍有多余空行');
  }
});
