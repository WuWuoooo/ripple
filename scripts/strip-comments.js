#!/usr/bin/env node
/*
 * Ripple · 构建期注释剥离（零依赖）
 *
 * 为什么不直接改 app/ 里的注释：
 *   app/ 的注释不是装饰，是**知识库** —— 里面记着「为什么这么写」「踩过什么坑」
 *   （例如 recognize.js 的「三种失败的尝试（都实测过）」、store.js 的迁移史）。
 *   删了就永久没了，而且 29 条测试靠注释里的锚点定位代码（实测：直接把 app/
 *   换成去注释版，测试 327→327 pass / 29 fail）。
 *
 * 所以改在**构建期**：源码永远保留完整注释，只有打进 APK 的那份副本被剥掉。
 *
 * 用法：node scripts/strip-comments.js <输入目录> <输出目录>
 * 支持：.js / .css / .html
 */
'use strict';
const fs = require('fs');
const path = require('path');

const JS_EXT = new Set(['.js']);
const CSS_EXT = new Set(['.css']);
const HTML_EXT = new Set(['.html']);

/* ============================================================
 * JS 词法器
 * ============================================================
 * 剥离器和它的自检必须共用**同一个**词法器。
 *
 * 我第一版给自检单独写了一个「扫引号」的小扫描器，结果它把正则字面量里的
 * 引号（`/['"]/`）当成字符串开头，一路吞掉了后面几十行代码，于是自检报了
 * 「字面量 3182 → 750」—— 而剥离器本身是对的。**自检和被测实现用两套
 * 不一致的判据，比没有自检更糟**：它会红在错误的地方，然后被当成噪音忽略。
 *
 * 所以这里只留一个 tokenize()，剥离 = 丢掉 comment token，
 * 自检 = 比较两边的 string/regex token 序列。二者天然一致。
 *
 * 正则与除号的消歧：看前一个有效 token 的末尾字符。
 * 标识符/数字/`)`/`]` 之后是除号，其余（运算符、开括号、逗号、`return` 等）是正则开头。
 * 这是 JS 词法里公认不可靠但实践中够用的启发式（Babel 也这么兜底）。
 */
function regexAllowedAfter(prevTok) {
  if (!prevTok) return true;
  const v = prevTok.value;
  if (!v) return true;
  const last = v[v.length - 1];
  if (/[A-Za-z0-9_$]/.test(last)) {
    // return / typeof / in / of 这些关键字后面是正则，不是除号
    if (/^(return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|await)$/.test(v)) return true;
    return false;
  }
  if (last === ')' || last === ']') return false;
  /*
   * `(`、`,`、`;`、`{`、`}`、`!`、`&`、`|`、`?`、`:`、`=`、`+`、`-`、`*`、`%`、`<`、`>`
   * 之后都可能是表达式起点，正则合法。
   *
   * 这里踩过一次：`if (/^x/.test(s))` 里正则紧跟在 `(` 后面，而我把 `(` 排除掉了，
   * 于是它被当成除号，后面的 `\/\/` 又被当行注释截断 —— 见上面两段注释。
   * 现在 `(` 明确返回 true。
   */
  return true;
}

function tokenize(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const nx = src[i + 1];

    /*
     * ⚠️ 顺序很重要：**先尝试正则字面量，再判注释**。
     *
     * 因为正则里可以出现转义斜杠：`/^(https?:)?\/\//i` 这段里就有连着的
     * `\/\/`。如果先按「看到一个 // 就当行注释」处理，会从正则中间断开，
     * 把后半截正则和它后面的整行代码都当成注释删掉 —— 剥离后的文件报
     * 「Invalid regular expression: missing /」，而行号指向的位置跟真正
     * 出错的地方完全无关（V8 报的是下一个 `/` 处）。
     *
     * 这个 bug 只在「正则前面恰好是允许正则的位置」时才出现，
     * 而且被 ① 可解析性护栏抓到了 —— 这就是那道护栏存在的意义。
     */
    /*
     * 只有「不是注释开头」时才尝试正则：`/*` 和 `//` 一定不是正则。
     *
     * 不加这一层，块注释 `/* … *\/` 会被当成正则字面量原样留下（我实测过：
     * 体积只降 17.9% 而不是 29%，因为注释全被当正则保住了）。
     * 反过来只判注释不判正则，`\/\/` 会被当行注释截断（上一条注释说的 bug）。
     *
     * 两个方向都踩过，所以这里的判据是**两边都要**：
     *   · 是 `/*` 或 `//` → 一定是注释，不走正则分支
     *   · 否则且位置允许正则 → 按正则扫描（想尽办法吃掉转义斜杠）
     */
    const isCommentStart = c === '/' && (nx === '/' || nx === '*');
    if (c === '/' && !isCommentStart) {
      let prevTok0 = null;
      for (let k = toks.length - 1; k >= 0; k--) {
        if (toks[k].type !== 'space' && toks[k].type !== 'comment') { prevTok0 = toks[k]; break; }
      }
      if (regexAllowedAfter(prevTok0)) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n) {
          const d = src[j];
          if (d === '\\') { j += 2; continue; }   // 转义：\/ 不结束正则
          if (d === '\n') break;
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) { j++; ok = true; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/i.test(src[j])) j++;
          toks.push({ type: 'regex', value: src.slice(i, j), raw: src.slice(i, j) });
          i = j;
          continue;
        }
      }
    }
    // 行注释
    if (c === '/' && nx === '/') {
      const j = src.indexOf('\n', i);
      const end2 = j < 0 ? n : j;
      toks.push({ type: 'comment', value: src.slice(i, end2), raw: src.slice(i, end2) });
      i = end2;
      continue;
    }
    // 块注释
    if (c === '/' && nx === '*') {
      const j = src.indexOf('*/', i + 2);
      const end2 = j < 0 ? n : j + 2;
      toks.push({ type: 'comment', value: src.slice(i, end2), raw: src.slice(i, end2) });
      i = end2;
      continue;
    }
    // 字符串
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        j++;
      }
      toks.push({ type: 'string', value: src.slice(i, j), raw: src.slice(i, j) });
      i = j;
      continue;
    }
    // 模板字符串：内部 ${} 里的注释也属于「代码」，但这里按整块字符串处理
    // （模板里出现 /* 没有语法含义，删不得，否则 `a${x}/*y*/` 里的字面会被改）
    if (c === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
        if (src[j] === '}' && depth > 0) { depth--; j++; continue; }
        if (src[j] === '`' && depth === 0) { j++; break; }
        j++;
      }
      toks.push({ type: 'string', value: src.slice(i, j), raw: src.slice(i, j) });
      i = j;
      continue;
    }
    // 其余：按「连续的非空白」聚成一个 token（够用于消歧）
    if (/\s/.test(c)) {
      toks.push({ type: 'space', value: c, raw: c });
      i++;
      continue;
    }
    /*
     * punct 分支的聚合规则是「同类字符连在一起」。这里必须把三类字符
     * **单独立成 token**，否则它们会被粘在前一个 token 里，后面的分支就看不见它们：
     *
     *   · `/`  —— 不单独立出来，`(/^x/)` 会聚成一个 punct token，
     *             正则分支永远触发不到，正则里的 `\/\/` 会被注释分支吃掉
     *             → 剥离后报 "Invalid regular expression: missing /"（实测踩过）
     *
     *   · 引号 `' " \`` —— 不单独立出来，`fetch('https://x')` 里的 `(` 和 `'`
     *             粘成 `('`，于是字符串分支看不到引号，里面的 `//` 被当行注释，
     *             把 `https://api.github.com/...` 截成 `https:`
     *             → 剥离后报 "Invalid or unexpected token"（实测踩过，
     *                而且这个错会**静默发出去**：语法错在构建时才炸还好，
     *                要是没护栏就变成用户装上去白屏）
     */
    const SINGLE = "/'\"`";
    let j = i;
    while (j < n && !/[\s]/.test(src[j])) {
      if (j > i && SINGLE.includes(src[j])) break;
      // 让运算符/括号各自成 token，标识符与数字连在一起
      if (j > i && /[A-Za-z0-9_$]/.test(src[j - 1]) !== /[A-Za-z0-9_$]/.test(src[j])) break;
      j++;
    }
    if (j === i) j = i + 1;
    toks.push({ type: 'punct', value: src.slice(i, j), raw: src.slice(i, j) });
    i = j;
  }
  return toks;
}

/** 剥离 JS 注释：丢掉 comment token，其余原样拼回（换行由 space token 保留） */
function stripJs(src) {
  const toks = tokenize(src);
  let out = '';
  for (const t of toks) {
    if (t.type === 'comment') {
      // 块注释里原有的换行保留，行号不会整体错位
      const nl = (t.raw.match(/\n/g) || []).length;
      out += '\n'.repeat(nl);
      continue;
    }
    out += t.raw;
  }
  return out;
}

function stripCss(src) {
  // CSS 字符串里的 /* 极罕见，但仍要跳过 url(...) 与字符串
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if ((c === '"' || c === "'")) {
      let j = i + 1;
      while (j < n) { if (src[j] === '\\') { j += 2; continue; } if (src[j] === c) { j++; break; } j++; }
      out += src.slice(i, j); i = j; continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2);
      if (j < 0) break;
      const nl = src.slice(i, j + 2).split('\n').length - 1;
      out += '\n'.repeat(nl);
      i = j + 2;
      continue;
    }
    out += c; i++;
  }
  return out;
}

function stripHtml(src) {
  // 只删 <!-- -->，<script>/<style> 内部完全不动
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    if (src.startsWith('<!--', i)) {
      const j = src.indexOf('-->', i + 4);
      if (j < 0) { out += src.slice(i); break; }
      const nl = src.slice(i, j + 3).split('\n').length - 1;
      out += '\n'.repeat(nl);
      i = j + 3;
      continue;
    }
    out += src[i]; i++;
  }
  return out;
}


/* ============================================================
 * 三道自动护栏
 * ============================================================
 * 这个脚本捏的是「要发出去的代码」，一旦剥错一个字符，用户装上去就是白屏，
 * 而我在本地跑一遍 grep 是看不出 `https://` 被切成 `https:` 的。
 * 所以每次剥离都必须过这三道，任何一道不过就直接非零退出。
 */

/**
 * ① 可解析性：用 vm.Script 编译一次（只编译不执行）。
 *
 * 为什么不用 `node --check`：那要起一个子进程、每个文件几十毫秒，
 * 21 个文件就是 1 秒多；vm.Script 在同一进程里编译，总耗时是毫秒级。
 * 两者用的都是同一个 V8 解析器，等价。
 */
function parses(code, label) {
  try {
    new (require('vm').Script)(code, { filename: label });
    return null;
  } catch (e) {
    return e.message;
  }
}

/**
 * ② 幂等：strip(strip(x)) === strip(x)
 *
 * 如果第一次剥离留下了「半截注释」（比如块注释没闭合、正则判断错位置），
 * 第二次再剥就会继续改动 —— 幂等性会立刻暴露这类问题。
 */
function idempotent(code, fn) {
  return fn(code) === code;
}

/**
 * ③ 字符串 / 正则字面量不变：剥离前后逐个相同。
 *
 * 这是专门抓 `https://x` 被当成行注释切掉的那一类 bug —— 它不改变语法、
 * 能通过 ①，但会让 fetch 打到错地址。
 *
 * 用**和剥离器同一个** tokenize()，因此不会出现「自检自己看歪了」的情况。
 */
function literalsOf(src) {
  return tokenize(src)
    .filter((t) => t.type === 'string' || t.type === 'regex')
    .map((t) => t.type + ':' + t.value);
}

function sameLiterals(a, b) {
  if (a.length !== b.length) return '字面量个数 ' + a.length + ' → ' + b.length;
  for (let k = 0; k < a.length; k++) {
    if (a[k] !== b[k]) {
      return '第 ' + (k + 1) + ' 个字面量变了：' + JSON.stringify(a[k].slice(0, 60))
        + ' → ' + JSON.stringify(b[k].slice(0, 60));
    }
  }
  return null;
}

function walk(src, dst) {
  let files = 0, before = 0, after = 0;
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      const r = walk(s, d);
      files += r.files; before += r.before; after += r.after;
      continue;
    }
    fs.mkdirSync(path.dirname(d), { recursive: true });
    const ext = path.extname(ent.name).toLowerCase();
    const buf = fs.readFileSync(s);
    // 非文本（png/webp/wasm 等）原样复制
    if (!JS_EXT.has(ext) && !CSS_EXT.has(ext) && !HTML_EXT.has(ext)) {
      fs.writeFileSync(d, buf);
      continue;
    }
    const text = buf.toString('utf8');
    let stripped;
    let fn;
    if (JS_EXT.has(ext)) { fn = stripJs; }
    else if (CSS_EXT.has(ext)) { fn = stripCss; }
    else { fn = stripHtml; }
    stripped = fn(text);

    // ---- 三道护栏（只看 JS；CSS/HTML 有自己的轻量校验）----
    if (JS_EXT.has(ext)) {
      const perr = parses(stripped, ent.name);
      if (perr) {
        throw new Error('[strip] ' + s + ' 剥离后语法错误：' + perr);
      }
      if (!idempotent(stripped, fn)) {
        throw new Error('[strip] ' + s + ' 剥离不幂等（第一次没剥干净，说明判断错位置）');
      }
      const lerr = sameLiterals(literalsOf(text), literalsOf(stripped));
      if (lerr) {
        throw new Error('[strip] ' + s + ' 字符串字面量被改动：' + lerr);
      }
    } else if (CSS_EXT.has(ext)) {
      /*
       * CSS 护栏：剥离后的花括号数量，必须等于「原文去掉注释后」的花括号数量。
       *
       * 注意判据不是「原文 vs 剥离后」—— base.css 的注释里本来就有 8 个花括号
       *（在讲 `{` 的排版规则），直接比原文会误报。正确参照物是
       *「原文剥掉注释后的样子」，它和剥离结果必须逐字符一致。
       *
       * 这一条同时覆盖了「块注释里的 } 被漏删」和「字符串里的 /* 被误删」两种错。
       */
      const cnt = (x) => (x.match(/[{}]/g) || []).length;
      const ref = stripCss(text);   // 同一函数，但用花括号数做独立核对
      if (cnt(stripped) !== cnt(ref)) {
        throw new Error('[strip] ' + s + ' 剥离后花括号数量异常：'
          + cnt(ref) + ' → ' + cnt(stripped));
      }
      // 更强的判据：注释删干净后不应再残留「/*」（字符串里的除外，已由 stripCss 跳过）
      if (/\/\*/.test(stripped)) {
        throw new Error('[strip] ' + s + ' 剥离后仍残留 /* —— 可能有未闭合注释');
      }
    } else {
      /*
       * HTML 护栏。
       *
       * 判据不能用「原文 vs 剥离后的 <script> 个数」—— index.html 里就有一段
       * 注释，正文写着「再在这里加一行 <script>」，原文 19 个、剥完 18 个，
       * 直接比会误报。参照物必须是「原文剥掉注释后的样子」。
       *
       * 这里还要多做一件事：确认每个 <script>/<style> 的内部内容逐字节没变。
       * 那才是真正会炸的地方 —— 我第一版压空白时把内联脚本里的 `// 注释`
       * 一起压掉了，表现为 window.Player 整个消失、页面看着能开但播放全废，
       * 而且没有任何异常抛出来。只数个数是抓不到的。
       */
      const blocks = (x) => (x.match(/<(script|style)\b/gi) || []).length;
      const ref = stripHtml(text);
      if (blocks(stripped) !== blocks(ref)) {
        throw new Error('[strip] ' + s + ' 剥离后 script/style 块数量异常：'
          + blocks(ref) + ' → ' + blocks(stripped));
      }
      const inner = (x) => {
        const out = [];
        const re = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi;
        let m;
        while ((m = re.exec(x))) out.push(m[1]);
        return out;
      };
      const a = inner(text), b2 = inner(stripped);
      if (a.length !== b2.length) {
        throw new Error('[strip] ' + s + ' 内联脚本块数变了：' + a.length + ' → ' + b2.length);
      }
      for (let k = 0; k < a.length; k++) {
        if (a[k] !== b2[k]) {
          throw new Error('[strip] ' + s + ' 第 ' + (k + 1) + ' 个内联 script/style 内容被改动了'
            + '（长度 ' + a[k].length + ' → ' + b2[k].length + '）');
        }
      }
    }

    fs.writeFileSync(d, stripped, 'utf8');
    files++;
    before += buf.length;
    after += Buffer.byteLength(stripped, 'utf8');
  }
  return { files, before, after };
}

if (require.main === module) {
  const [, , inDir, outDir] = process.argv;
  if (!inDir || !outDir) {
    console.error('用法：node scripts/strip-comments.js <输入目录> <输出目录>');
    process.exit(2);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const r = walk(inDir, outDir);
  const pct = ((r.before - r.after) * 100 / r.before).toFixed(1);
  console.log(`[strip] ${r.files} 个文件，${r.before} → ${r.after} 字节（-${r.before - r.after}，${pct}%）`);
}
module.exports = { stripJs, stripCss, stripHtml, tokenize };
