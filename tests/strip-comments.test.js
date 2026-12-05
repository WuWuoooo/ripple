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

/* ============================================================
 * H-5（1.4.4 审查）：三道护栏的「假防线」修复 + 元测试
 * ============================================================
 *
 * 1.4.4 审查用变异实测挖出三道护栏都是**结构上不可能变红**的：
 *
 *   ① CSS 护栏：`const ref = stripCss(text)` —— 参照物与被测实现
 *      同一个函数、同一份输入、同一个模式。默认 collapse 下
 *      `stripped === ref` 恒为 true，判据恒假。变异实测：让 stripCss
 *      吞掉一个收尾花括号（产物 `a{color:red  b{color:blue}`，2 个 { 对
 *      1 个 }，CSS 已经坏了），护栏照样 exit 0。
 *
 *   ② HTML 护栏：`while ((m = re.exec(x))) out.push(m[1])` —— m[1] 是
 *      **标签名**（script/style），m[2] 才是内容。于是比较的是标签名序列，
 *      内容一个字节都没比。紧挨着的注释却宣称「逐字节确认内联脚本内容没变」。
 *
 *   ③ JS 护栏：sameLiterals 用的 literalsOf() 内部就是 tokenize()，
 *      而被变异的正是 tokenize()。让 tokenize 把注释当正则字面量时，
 *      两边都把注释当字面量 → 恒真；产物仍可解析 → 可解析护栏过；
 *      第二遍仍不动 → 幂等护栏过。三道全绿、exit 0，
 *      而产物里剩 233 个块注释 + 118 个行注释。
 *
 * 下面三条元测试分别证明修好之后**真的会红**。
 * 现有 3 条元测试只覆盖 JS 的三道护栏，CSS / HTML 的一道都没测
 * （实测：把 CSS 的 `/*` 残留检查改成 `if (false && ...)`，21 条全绿）。
 */

/** 跑变异版剥离器，喂一份指定类型的 fixture，返回错误输出或 null */
function runMutatedStripFor(mutateSrc, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strip-mut2-'));
  const inDir = path.join(dir, 'in');
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(inDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  const script = path.join(dir, 'mut.js');
  fs.writeFileSync(script, mutateSrc);
  try {
    execFileSync('node', [script, inDir, path.join(dir, 'out')], {
      encoding: 'utf8', stdio: 'pipe',
    });
    return null;
  } catch (e) {
    return (e.stderr || '') + (e.stdout || '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('H-5① 元测试：CSS 护栏能抓住「吞掉一个收尾花括号」', () => {
  /*
   * 变异打在 stripCss 的返回处 —— 这是判据真正读取的位置
   *（教训见上面「元测试：字符串护栏」那条：变异要打在判据读取的地方）。
   *
   * 吞掉最后一个 `}` 之后：原文 2 个 { / 2 个 }，产物 2 个 { / 1 个 }。
   * 修好后的两条判据（独立参照物的花括号计数、以及配平检查）都会红。
   */
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace(
      "function stripCss(src, blankMode) {",
      "function stripCss(src, blankMode) {\n  return stripCssReal(src, blankMode).replace(/\\}(?!\\s*$)/, '');\n}\nfunction stripCssReal(src, blankMode) {",
    );
  const fixture = 'a{color:red}\nb{color:blue}\n';
  const err = runMutatedStripFor(src, { 'css/a.css': fixture });
  assert.ok(err, 'stripCss 吞掉收尾花括号（CSS 已坏）时护栏没报错 —— '
    + '这正是 1.4.4 审查变异实测的结果：exit 0');
  assert.match(err, /花括号/, '报的错不是花括号相关，说明拦住它的不是预期的判据：' + err.slice(0, 300));
});

test('H-5② 元测试：HTML 护栏能抓住「内联 script 内容被清空」', () => {
  /*
   * 变异：让 stripHtml 在返回前把内联 <script> 的内容清空。
   *
   * 这是 1.4.3 注释里亲口描述过的真事故形状：
   * 「window.Player 整个消失、页面看着能开但播放全废，而且没有任何异常抛出来」。
   * 修好之前（inner 推 m[1]）这种变异 exit 0；修好之后必须红。
   */
  /*
   * 变异打在 **walk() 里写盘之前**：把产物中内联 <script> 的内容清空。
   *
   * 必须在 walk 里、在 `fs.writeFileSync(d, stripped)` 之前 —— 护栏读的
   * 是 `stripped` 这个变量。打在 stripHtml 的函数体内有两个坑：
   *   ① 在函数开头包一层会变成自递归（stripHtmlReal 里又调 stripHtml）；
   *   ② 它的 return 是个多行 map().join()，替换后正则容易落错位置。
   * 直接改 stripped 最直白，也最贴近「产物真的坏了」这件事本身。
   */
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace(
      "    stripped = fn(text, blankMode);",
      "    stripped = fn(text, blankMode);\n"
      + "    if (HTML_EXT_H5.has(ext)) {\n"
      + "      stripped = stripped.replace(/(<script\\b[^>]*>)[\\s\\S]*?(<\\/script>)/gi, '$1$2');\n"
      + "    }",
    )
    .replace(
      "function walk(src, dst, opts) {",
      "const HTML_EXT_H5 = new Set(['.html', '.htm']);\nfunction walk(src, dst, opts) {",
    );
  const fixture = '<script>var Player=function(){};\nwindow.Player=Player;</script>\n<p>x</p>\n';
  const err = runMutatedStripFor(src, { 'index.html': fixture });
  assert.ok(err, '内联 <script> 内容被清空（播放会全废）时护栏没报错 —— '
    + '这正是 1.4.4 审查变异实测的结果：exit 0');
  assert.match(err, /内联 script|内容被改动/,
    '报的错不是「内联脚本内容被改动」，说明拦住它的不是预期的判据：' + err.slice(0, 300));
});

test('H-5③ 元测试：JS 护栏能抓住「注释被当正则字面量留下」', () => {
  /*
   * 变异：让 tokenize 的 isCommentStart 恒为 false —— 于是 `/* … *\/`
   * 和 `// …` 都走进正则分支，被当成正则字面量原样保留。
   *
   * 这样 sameLiterals / 可解析 / 幂等三道全过（1.4.4 审查实测），
   * 只有新加的「不经过 tokenize() 的残留注释扫描」能抓住它。
   */
  const src = fs.readFileSync(STRIP, 'utf8')
    .replace(
      "const isCommentStart = c === '/' && (nx === '/' || nx === '*');",
      "const isCommentStart = false;   // 变异：注释不再被识别",
    );
  assert.notEqual(src, fs.readFileSync(STRIP, 'utf8'),
    '变异没生效 —— 锚点漂了，元测试本身失效');
  /*
   * fixture 要同时含块注释与行注释，且结构让「当正则」也能解析成功
   * （否则会被可解析护栏先拦下，测不到新判据）。
   */
  const fixture = '/* 块注释 */\nvar a = 1;\n// 行注释\nvar b = 2;\n';
  const err = runMutatedStripFor(src, { 'js/a.js': fixture });
  assert.ok(err, '注释被当正则字面量留下时护栏没报错 —— '
    + '1.4.4 审查实测这里是三道全绿、exit 0');
  assert.match(err, /残留行首|注释没删干净/,
    '报的错不是残留注释相关，说明拦住它的不是新判据：' + err.slice(0, 300));
});

test('H-5③ 残留注释判据不得误报模板字符串里的行首 //', () => {
  /*
   * 新判据的已知误报面：模板字符串里的多行文本可能恰好含行首 `//`
   * （比如一段 CSS/JS 片段被写进模板串）。
   *
   * 1.4.2 补 i18n 抽取时踩过同一个坑，所以这里必须有反例钉住：
   * 下面这段**是合法且干净的代码**，剥离后不该报错。
   */
  const ok = 'var css = `\n// 这不是 JS 注释，是字符串内容\na{color:red}\n`;\n';
  const out = stripJs(ok);
  assert.ok(out.includes('这不是 JS 注释'), '模板字符串内容被删了');
  /* 直接跑真剥离器：没有变异时不该抛 */
  const err = runMutatedStripFor(fs.readFileSync(STRIP, 'utf8'), { 'js/tpl.js': ok });
  assert.equal(err, null, '模板字符串里的行首 // 被误报成残留注释了：'
    + String(err).slice(0, 400));
});

test('H-5 CSS 护栏的参照物不能与被测实现同源', () => {
  /*
   * 源码级判据（不跑变异，直接读实现）：这道护栏的参照物必须**不调用**
   * stripCss —— 否则就是自己跟自己比，判据恒真。
   *
   * 这条防的是「将来有人为了省事把参照物改回去」。
   */
  const src = fs.readFileSync(STRIP, 'utf8');
  const block = src.slice(src.indexOf('CSS 护栏'), src.indexOf('HTML 护栏'));
  assert.ok(block.length > 0, '找不到 CSS 护栏段落，锚点漂了');
  /*
   * 只查**代码行**，不查注释 —— 修复说明的注释里正好写着
   * `const ref = stripCss(text)` 这句旧写法，全文正则会把注释当成代码误报
   * （1.4.4 报告 L-9 的副作用说的就是这个坑）。
   */
  const codeLines = block.split('\n')
    .filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l))
    .join('\n');
  assert.equal(/const ref\s*=\s*stripCss\(/.test(codeLines), false,
    'CSS 护栏的参照物又写成 stripCss(text) 了 —— 那就是同一函数比两次，'
    + '判据恒真、永远不可能红（1.4.4 审查用变异实测证明过）');
  assert.match(codeLines, /花括号不配平/,
    'CSS 护栏里没有「花括号配平」这条独立判据 —— 它是不依赖任何剥离函数的兜底');
});

test('H-5 HTML 护栏必须比较内容而不是标签名', () => {
  const src = fs.readFileSync(STRIP, 'utf8');
  const i = src.indexOf('const inner = (x) =>');
  assert.ok(i > 0, '找不到 inner 定义，锚点漂了');
  const block = src.slice(i, i + 400);
  assert.match(block, /out\.push\(m\[2\]\)/,
    'HTML 护栏的 inner() 又推 m[1]（标签名）了 —— 那样比的是 script/style 标签名序列，'
    + '内联脚本内容一个字节都没比（1.4.4 审查 H-5②）');
  assert.equal(/out\.push\(m\[1\]\)/.test(block), false,
    'inner() 里还有 m[1] —— 它是标签名，不是内容');
});
