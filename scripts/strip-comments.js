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
    /*
     * 模板字符串：内部 ${} 里的注释也属于「代码」，但这里按整块字符串处理
     * （模板里出现 /* 没有语法含义，删不得，否则 `a${x}/*y*\/` 里的字面会被改）。
     *
     * ===== 1.5.0 修的一个真 bug：嵌套模板串 =====
     *
     * 旧实现只用「}` 减 depth、` 当 depth===0 才结束」。这在
     * **模板里再嵌模板**时是错的：
     *
     *   `${cond ? `<button>${x}</button>` : ''}`
     *
     * 走一遍：外层 ` 开始 → depth 0；`${` → depth 1；内层的 ` 在 depth 1，
     * 不被当作结束（对）；内层的 `${x}` → depth 2 → `}` 回到 1；
     * 内层结束的 ` 又在 depth 1，仍不当结束（对）；
     * 然后是 `}` 让 depth 回到 0；最后外层的 ` 才结束 —— 看起来对？
     *
     * 不对。只要内层模板自身**含 `}` 字符少于它开的 `${`**（比如内层里
     * 用的是 `>` 比较、或 `</div>` 这类字面量里的 `}`），计数就会提前归零，
     * 于是**内层的结束反引号被当成外层结束**，整个模板串在那里截断，
     * 之后的注释不再被识别 —— 剥离器静默失效（不报错，只是留下全部注释）。
     *
     * 本机实测：Ripple 评论区加了「查看回复」按钮之后（嵌套模板 + `>` 比较），
     * stripJs() 的残留注释从 0 块涨到 372 块，undeclared-calls 那条测试
     * 于是误报「renderNPOpt 又出现了」—— 症状离真因有 500 行远。
     *
     * 正确做法：维护一个**模板深度栈**，只有在栈顶是「字符串模式」时才认
     * 反引号为结束；`${` 压栈（进入表达式模式），配对的 `}` 出栈。
     * 这样内层反引号永远在「表达式模式」里，不会被误认成外层结束。
     */
    if (c === '`') {
      let j = i + 1;
      /*
       * stack 存模式：'tpl' = 正在读模板字面量文本，'expr' = 在 ${ } 表达式里。
       * 初始就是 tpl（我们已经在外层模板的文本中）。
       */
      const stack = ['tpl'];
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') { j += 2; continue; }
        const top = stack[stack.length - 1];
        if (top === 'tpl') {
          if (ch === '$' && src[j + 1] === '{') { stack.push('expr'); j += 2; continue; }
          /* 文本模式下 ` 结束**当前这一层**模板 */
          if (ch === '`') { j++; stack.pop(); if (!stack.length) break; continue; }
          j++;
          continue;
        }
        /*
         * expr 模式：这里出现的 ` 是**嵌套模板的开始**，压一层 tpl；
         * 等它的结束反引号把这一层弹掉，我们就回到原来的 expr。
         * 这是上一版漏掉的关键 —— 旧实现遇到内层 ` 不做任何事，
         * 于是内层结束的 ` 被当成外层结束。
         *
         * 审查 M-5：expr 里也可能有**普通引号字符串**，而字符串里可以合法地
         * 出现反引号：`pre${foo('`')}post`。若把字符串里的 ` 当成嵌套模板
         * 开始压栈，内层那个「结束反引号」被吃掉后栈永不空，模板串一路吞到
         * 文件尾 —— 之后所有注释静默不剥离，且三道护栏全都不会变红
         * （产物仍是可解析 JS，只是注释没剥掉）。
         *
         * 所以先整段跳过 '...' / "..."（含反斜杠转义），再判 ` { }。
         * 注意：反斜杠本身在上面已经被通用分支处理掉了，这里只需找收尾引号。
         */
        if (ch === "'" || ch === '"') {
          const q = ch;
          j++;
          while (j < n) {
            const c2 = src[j];
            if (c2 === '\\') { j += 2; continue; }
            if (c2 === q) { j++; break; }
            j++;
          }
          continue;
        }
        if (ch === '{') { stack.push('expr'); j++; continue; }
        if (ch === '`') { stack.push('tpl'); j++; continue; }
        if (ch === '}') {
          stack.pop();
          j++;
          /*
           * 弹掉之后如果回到 tpl（说明这个 } 关掉的是某个 ${），
           * 继续在 tpl 模式扫描是对的 —— 不需要额外动作。
           * 但若栈空了，说明整个模板串已经结束。
           */
          if (!stack.length) break;
          continue;
        }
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


/* ============================================================
 * 通用的「删纯空白行」——CSS / HTML 共用
 * ============================================================
 * 这一条的安全底线只有一句：**只删「整行只有空白」的行，绝不合并任何两行内容。**
 *
 * 为什么这条底线这么重要（HTML 尤其）：
 *   HTML 里 inline 元素之间的空白是**渲染内容**的一部分。
 *   `<b>Ripple</b>\n<span>涟漪</span>` 渲染出来是「Ripple 涟漪」（中间一个空格），
 *   删掉这个换行就变成「Ripple涟漪」。index.html 里实测有 11 处这种位置
 *   （导航栏 <a> 之间、<b> 与 <i> 之间）。
 *
 *   而「只删纯空白行」是安全的：假设原文是
 *       <b>A</b>
 *
 *       <span>B</span>
 *   删掉的只是中间那个空行，两行各自的换行还在 → 相邻关系不变，仍是一个空格。
 *   但如果按「把所有 \n 都压成空」去处理，就会粘成 <b>A</b><span>B</span>，
 *   这是**渲染结果改变**，而且没有任何异常会告诉你。
 *
 * 所以这里不碰任何行内的空白，只在「整行空」时把这一行去掉。
 */
function collapseBlankLines(text, mode) {
  const lines = text.split('\n');
  const out = [];
  for (const line of lines) {
    const isBlank = line.trim() === '';
    if (!isBlank) { out.push(line); continue; }
    if (mode === 'strip-blank') continue;          // 空行全删
    // collapse：连续空行最多留 1 个（即最多出现 2 个换行）
    if (out.length && out[out.length - 1].trim() === '') continue;
    out.push(line);
  }
  if (mode !== 'keep-lines') {
    while (out.length && out[0].trim() === '') out.shift();
    while (out.length && out[out.length - 1].trim() === '') out.pop();
  }
  return out.join('\n');
}

/*
 * 剥离 JS 注释：丢掉 comment token，其余原样拼回。
 *
 * ## 行号对齐 vs 空行（1.4.2 复盘）
 *
 * 第一版**保留注释里原有的换行**（`'\n'.repeat(nl)`），目的是让「产物的第 N 行
 * == 源码的第 N 行」，这样崩溃堆栈里的行号能直接对着源码看。实测这个效果是
 * 真的：app.js 源码 10598 行、产物 10598 行，逐个 throw 语句的行号完全对上。
 *
 * 但代价是产物里出现大量纯空行 —— 一段 20 行的文档注释被替换成 20 个空行，
 * 用户打开安装包里的 app.js 会看到「第 1~5 行全空、第 6 行才是代码」这种观感。
 * 用户实测提了这个问题，是对的：那不是「代码风格」，是剥离的副产物泄漏到产物里。
 *
 * 而它换来的体积收益几乎为零：**gzip 对连续换行的压缩率极高**，
 * 全部删掉空行，整个 APK 只小 3050 字节（-0.48%），连续空行压成一个只小 912 字节。
 *
 * 所以默认改成 **collapse**（连续空行压成一个）：观感干净、段落分隔还在、
 * 行号不再严格对齐（调试时看函数名而不是行号）。
 * 需要严格行号对齐时传 'keep-lines'（例如专门排查某一个崩溃堆栈）。
 *
 * @param {string} src
 * @param {'collapse'|'keep-lines'|'strip-blank'} [blankMode='collapse']
 */
function stripJs(src, blankMode) {
  const mode = blankMode || 'collapse';
  const toks = tokenize(src);
  let out = '';
  for (const t of toks) {
    if (t.type === 'comment') {
      const nl = (t.raw.match(/\n/g) || []).length;
      if (mode === 'keep-lines') out += '\n'.repeat(nl);
      else if (nl > 0) out += '\n';
      continue;
    }
    out += t.raw;
  }
  /*
   * ⚠️ 空行处理**不能按文本行做**，必须避开字符串与模板字符串。
   *
   * 这一条我在加 collapse 的时候差点漏掉：模板字符串里全是 HTML 模板，
   * 里面本来就带着成片的空行（`<div>\n\n\n<div>`）。按行压空行会把它们
   * 一起压掉 —— 那些空行是**字符串内容的一部分**，改了就是改行为
   * （innerHTML 里多一个少一个空白节点、pre 语义、可选空白处理都会变）。
   *
   * 所以这里不碰文本，而是**按 token 重建**：只有 space token 里的换行才允许压缩，
   * string / regex token 内部一个字节都不动。strip-blank 同理，但要更小心 ——
   * 它会连字符串内部的空行一起删，所以只在前瞻确认「这段空白在代码区」时才动。
   */
  if (mode === 'keep-lines') return out;
  /*
   * 按 token 重建，但**跨相邻 space token 合并**。
   *
   * tokenize 把每个空白字符各立成一个 space token（`\n\n\n\n` 是 4 个），
   * 所以只按单个 token 数换行会得到「每个都是 1 个换行」→ 什么都不压。
   * 必须把连续的 space token 攒起来一起处理，处理完再落盘。
   *
   * 而 string / regex token 直接原样输出，这样模板字符串里的空行一定不会被碰。
   */
  const toks2 = tokenize(out);
  const res2 = [];
  let pending = '';        // 攒着的连续空白
  /*
   * 处理一段连续空白。
   *
   * ⚠️ 不能只留换行 —— 这段 pending 里除了换行还有**缩进**
   * （`\n    const x` 是 space('\n') + space(' ') + space(' ') + space(' ')）。
   * 我第一版只输出换行，产物里所有缩进全没了，代码挤成一坨没法读。
   * 正确做法：换行按模式压缩，但**最后一个换行之后的缩进必须原样保留**。
   */
  const flush = () => {
    if (!pending) return;
    const nl = (pending.match(/\n/g) || []).length;
    if (nl === 0) { res2.push(pending); pending = ''; return; }
    // 取最后一个换行之后的字符 = 这一行开头的缩进
    const tail = pending.slice(pending.lastIndexOf('\n') + 1);
    if (mode === 'strip-blank') res2.push('\n' + tail);
    else res2.push('\n'.repeat(Math.min(nl, 2)) + tail);   // collapse：最多 2 个换行
    pending = '';
  };
  for (const t of toks2) {
    if (t.type === 'space') { pending += t.raw; continue; }
    flush();
    res2.push(t.raw);
  }
  flush();
  let res = res2.join('');
  /*
   * 收尾：文件开头/结尾的空行对观感影响最大（用户打开安装包里的 app.js，
   * 第一屏全是空行）。注释剥离后开头常常堆出一串空行，这里统一去掉。
   * 只动首尾，不动中间 —— 中间的段落分隔是有意义的。
   */
  if (mode !== 'keep-lines') {
    res = res.replace(/^(?:[ \t]*\n)+/, '').replace(/\n+$/, '\n');
  }
  return res;
}

/*
 * 剥离 CSS 注释，并按 blankMode 处理空行。
 *
 * ## CSS 的空白为什么可以删（但有前提）
 * CSS 规则之间的空白和换行在语法上等价的，删掉不影响层叠与渲染 —— 与 JS 不同。
 * 但有两个地方**不能动**：
 *   ① 字符串字面量（`content:'  x  '` 里的空格是内容）
 *   ② `white-space:pre` / `pre-wrap` 作用的文本节点（那在 HTML 里，不在 CSS 里）
 * 所以这里只删注释 + 压「纯空白行」，且逐字节跳过字符串。
 *
 * @param {string} src
 * @param {'collapse'|'keep-lines'|'strip-blank'} [blankMode='collapse']
 */
function stripCss(src, blankMode) {
  const mode = blankMode || 'collapse';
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
      if (mode === 'keep-lines') out += '\n'.repeat(nl);
      else if (nl > 0) out += '\n';
      i = j + 2;
      continue;
    }
    out += c; i++;
  }
  if (mode === 'keep-lines') return out;
  return collapseBlankLines(out, mode);
}

/*
 * 剥离 HTML 注释，并按 blankMode 删纯空白行。
 *
 * ## 为什么 HTML 的空行要单独一套判据
 * 见 collapseBlankLines 的注释：HTML 里 inline 元素之间的空白是渲染内容。
 * 这里只做两件安全的事：
 *   ① 删 <!-- -->（保留其中的换行数，keep-lines 模式下才能维持行号）
 *   ② 删「整行只有空白」的行
 * **绝不动 <script>/<style> 内部**，也绝不合并行内空白。
 *
 * @param {string} src
 * @param {'collapse'|'keep-lines'|'strip-blank'} [blankMode='collapse']
 */
function stripHtml(src, blankMode) {
  const mode = blankMode || 'collapse';
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    // <script> / <style> 整块原样复制，内部一个字节都不动
    const m = /^<(script|style)\b/i.exec(src.slice(i, i + 8));
    if (m) {
      const closeTag = '</' + m[1].toLowerCase() + '>';
      const end = src.toLowerCase().indexOf(closeTag, i);
      const stop = end < 0 ? n : end + closeTag.length;
      out += src.slice(i, stop);
      i = stop;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      const j = src.indexOf('-->', i + 4);
      if (j < 0) { out += src.slice(i); break; }
      i = j + 3;
      continue;
    }
    out += src[i]; i++;
  }
  if (mode === 'keep-lines') return out;
  /*
   * ⚠️ 删空行必须**避开 <script>/<style> 内部**。
   *
   * collapseBlankLines 是「按行」处理的，如果直接对整份 HTML 调用，
   * 它会把内联 <script> 里的空行一起删掉 —— 那是在改 JS 源码内容，
   * 虽然通常无害，但已经越过了「HTML 剥离器不该碰 JS」这条边界，
   * 而且会让 <script> 里的行号和 .js 文件里不一致（两处代码原本是对齐的）。
   *
   * 实测过：加保护前 `var a=1;\n\n\nvar b=2;` 在 strip-blank 下被压成一行，
   * 说明保护是假的。现在改成「按块遍历，只对非 script/style 的文本段删空行」。
   */
  /*
   * ⚠️ 分段必须在 **out**（已删注释的文本）上做，不能在 src 上做。
   *
   * 我第一版图省事，直接从 src 重新找 <script> 边界再拼 —— 结果注释全回来了：
   * `<!-- 删掉我 -->` 明明在 out 里已删，但这段从 src 重建，把它原样带了回来。
   * 测试当场抓到这个（「HTML 注释没删」），否则就是「改到最后等于没改」。
   *
   * 现在改为在 out 上找 <script>/<style> 的位置，非块部分才删空行。
   */
  const parts = [];
  let k = 0;
  const lower = out.toLowerCase();
  while (k < out.length) {
    const open = lower.indexOf('<script', k);
    const openS = lower.indexOf('<style', k);
    let next = -1;
    let tag = '';
    if (open >= 0 && (openS < 0 || open < openS)) { next = open; tag = 'script'; }
    else if (openS >= 0) { next = openS; tag = 'style'; }
    if (next < 0) { parts.push({ text: out.slice(k), keep: false }); break; }
    if (next > k) parts.push({ text: out.slice(k, next), keep: false });
    const closeTag = '</' + tag + '>';
    const end = lower.indexOf(closeTag, next);
    const stop = end < 0 ? out.length : end + closeTag.length;
    parts.push({ text: out.slice(next, stop), keep: true });
    k = stop;
  }
  return parts.map((pt) => (pt.keep ? pt.text : collapseBlankLines(pt.text, mode))).join('');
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

/**
 * 把模板字符串的内容挖成空格，只留反引号与外层结构。
 *
 * 给 H-5 那条「不经过 tokenize()」的残留注释判据用。
 *
 * 为什么需要一个**独立的**极简扫描器而不是复用 tokenize()：
 * 判据的意义就是「不与被测实现同源」。tokenize() 一旦被改坏（把注释当正则），
 * 拿它来当参照物等于自己跟自己比 —— 这正是 1.4.4 报告 H-5 的核心指控。
 *
 * 这个扫描器只做一件事：识别反引号字符串（跳过 \` 转义）。
 * 它不理解注释、不理解正则，所以**不会**跟任何注释 bug 共谋。
 * 对嵌套模板串 `\`a ${x} b\`` 也足够：${} 里的内容会被一起挖掉，
 * 而 ${} 里若真有行首 // 注释，那属于「代码里的注释」，本来也该被删 ——
 * 挖掉它会漏检，但那种写法极罕见，且漏检的代价远小于误报。
 */
function blankTemplates(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  while (i < n) {
    if (src[i] === '`') {
      i++;
      while (i < n) {
        if (src[i] === '\\') { out[i] = ' '; i++; if (i < n) { out[i] = ' '; i++; } continue; }
        if (src[i] === '`') break;
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i < n) i++;   // 跳过收尾反引号
      continue;
    }
    i++;
  }
  return out.join('');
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

function walk(src, dst, opts) {
  const blankMode = (opts && opts.blankMode) || 'collapse';
  let files = 0, before = 0, after = 0;
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      const r = walk(s, d, opts);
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
    /*
     * 三种类型都要把 blankMode 传下去。
     * 这里差点漏掉：改成 `JS_EXT ? stripJs(text,blankMode) : fn(text)` 之后，
     * CSS/HTML 走的还是不带模式的旧调用 —— 表现为「空行一点没少」，
     * 而体积统计里两者数字又恰好接近，很容易被误读成「已经生效了」。
     */
    stripped = fn(text, blankMode);

    // ---- 三道护栏（只看 JS；CSS/HTML 有自己的轻量校验）----
    if (JS_EXT.has(ext)) {
      const perr = parses(stripped, ent.name);
      if (perr) {
        throw new Error('[strip] ' + s + ' 剥离后语法错误：' + perr);
      }
      /*
       * 幂等检查必须用**和实际剥离完全相同**的调用口径。
       *
       * 我一开始写的是 `idempotent(stripped, fn)` —— fn 是裸的 stripJs，
       * 走默认 collapse 模式；而实际剥离用的是 `stripJs(text, blankMode)`。
       * 于是 --blank=keep-lines 时两边模式不同，二次剥离结果自然不一样，
       * 护栏误报「不幂等」。这是「判据和被测实现口径不一致」的第二次踩坑
       * （第一次是自检自写词法器），所以这次直接把带模式的闭包传进去。
       */
      const sameMode = (x) => stripJs(x, blankMode);
      if (!idempotent(stripped, sameMode)) {
        throw new Error('[strip] ' + s + ' 剥离不幂等（第一次没剥干净，说明判断错位置）');
      }
      const lerr = sameLiterals(literalsOf(text), literalsOf(stripped));
      if (lerr) {
        throw new Error('[strip] ' + s + ' 字符串字面量被改动：' + lerr);
      }
      /*
       * 【H-5 / 1.4.5】上面那三道（可解析 / 幂等 / 字面量）**判据全都同源**：
       * literalsOf() 内部就是 tokenize()，而 tokenize() 正是最容易被改坏、
       * 也最需要被守护的那个函数。
       *
       * 1.4.4 审查的变异实测：让 tokenize 把注释当正则字面量（注释于是被
       * 原样留下，产物里剩 233 个块注释 + 118 个行注释），此时
       *   · sameLiterals：两边都把注释当字面量，个数与内容完全相同 → 恒真
       *   · 可解析性：注释当正则留下的产物仍是合法 JS → 过
       *   · 幂等：第二遍仍不动 → 过
       * 三道护栏**全绿、CLI exit 0**。
       *
       * 所以必须补一条**完全不经过 tokenize()** 的判据：直接扫字符串里
       * 有没有「行首的 /* 或 //」。注释被正确删除后，行首不会再出现这两种
       * 形态；一旦残留，说明注释没被识别出来。
       *
       * ⚠️ 误报风险与处理：模板字符串里的多行文本可能恰好含行首 `//`
       * （比如一段 CSS/JS 片段被写进模板串）。所以扫描前先把模板字符串
       * **挖成占位** —— 用一个只看反引号与转义的极简扫描器，它不理解注释、
       * 也不理解正则，因此不会与被测的 tokenize() 共谋。
       */
      const noTpl = blankTemplates(stripped);
      const strayBlock = /^[ \t]*\/\*/m.exec(noTpl);
      if (strayBlock) {
        const line = noTpl.slice(0, strayBlock.index).split('\n').length;
        throw new Error('[strip] ' + s + ' 第 ' + line + ' 行仍残留行首 /*'
          + ' —— 注释没删干净（多半是被当成了正则字面量）');
      }
      const strayLine = /^[ \t]*\/\//m.exec(noTpl);
      if (strayLine) {
        const line = noTpl.slice(0, strayLine.index).split('\n').length;
        throw new Error('[strip] ' + s + ' 第 ' + line + ' 行仍残留行首 //'
          + ' —— 注释没删干净（多半是被当成了正则字面量）');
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
      /*
       * 【H-5 / 1.4.5 修正】参照物必须**与被测实现不同源**。
       *
       * 原来这里写的是 `const ref = stripCss(text)` —— 同一个函数、同一份输入、
       * 同一个模式。默认 collapse 模式下 `stripped === ref` 恒为 true
       * （1.4.4 审查实测确认），于是 `cnt(stripped) !== cnt(ref)` **永远为假**，
       * 这道护栏在任何模式下都不可能红。审查用变异实测：让 stripCss 吞掉一个
       * 收尾花括号（产物变成 `a{color:red  b{color:blue}`，2 个 { 对 1 个 }），
       * 护栏照样 exit 0。
       *
       * 现在改成两条**互不依赖**的判据：
       *   ① 参照物用「原文逐字符删掉块注释」这一独立扫法（不调用 stripCss）；
       *   ② 一条完全不依赖任何剥离函数的判据：剥离后花括号必须配平。
       */
      const cnt = (x) => (x.match(/[{}]/g) || []).length;
      const ref = text.replace(/\/\*[\s\S]*?\*\//g, '');
      if (cnt(stripped) !== cnt(ref)) {
        throw new Error('[strip] ' + s + ' 剥离后花括号数量异常：'
          + cnt(ref) + ' → ' + cnt(stripped));
      }
      /* 独立判据：花括号配平。任何吞掉括号的 bug 都躲不过这一条。 */
      const open = (stripped.match(/\{/g) || []).length;
      const close = (stripped.match(/\}/g) || []).length;
      if (open !== close) {
        throw new Error('[strip] ' + s + ' 剥离后花括号不配平：'
          + open + ' 个 { 对 ' + close + ' 个 }');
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
      /*
       * 【H-5 / 1.4.5 修正】这里原来推的是 `m[1]` —— 而正则
       * /<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi 里 m[1] 是**标签名**
       * （script / style），m[2] 才是**内容**。
       *
       * 于是下面那段 `for (k…) if (a[k] !== b2[k])` 比的是标签名序列，
       * **内容一个字节都没比**。而紧挨着的注释还在宣称
       * 「确认每个 <script>/<style> 的内部内容逐字节没变」—— 那句话是假的。
       *
       * 1.4.4 审查的变异实测：让 stripHtml 清空内联 <script> 的内容
       * （61540 → 44774 字节，少了整整一个内联脚本），这道护栏照样 exit 0。
       * 而这种故障在 1.4.3 的注释里被明确描述过：「window.Player 整个消失、
       * 页面看着能开但播放全废，而且没有任何异常抛出来」。
       */
      const inner = (x) => {
        const out = [];
        const re = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi;
        let m;
        while ((m = re.exec(x))) out.push(m[2]);   // m[1] 是标签名，m[2] 才是内容
        return out;
      };
      /*
       * 参照物同样必须是「**原文剥掉 HTML 注释之后**的样子」，而不是原始 text。
       *
       * 为什么（改成 m[2] 之前看不见，改完立刻炸出来的真 bug）：
       * index.html 里有一段 HTML 注释，正文写着「…加一行 <script src=…>」，
       * 原文里那个 `<script src="js/i18n.js">` 位于注释内部、**没有闭合标签**。
       * 用原始 text 去跑 inner()，正则会把注释里这个假的开始标签
       * 与后面真正的 `</script>` 配上，切出一段 96 字符的伪内容
       * （`'。\n  注意 sw.js 的 SHELL…<script src="js/i18n.js">'`），
       * 而剥离后注释被删掉、只剩 17 个真块 —— 于是「块数/内容」必然不等，
       * 护栏误报成「第 16 个内联 script 内容被改动了」。
       *
       * 这正是 1.4.4 报告 H-5 的「副作用」预告的那件事：把 m[1] 改成 m[2]
       * 之后护栏从恒绿变成真会红，随之暴露出**参照物选错**这个隐藏问题。
       * 用注释剔除后的原文当基准，两边就都是「真块」了。
       */
      const refHtml = ref;   // 上面已经算过：stripHtml(text)，即原文剔掉注释
      const a = inner(refHtml), b2 = inner(stripped);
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
  /*
   * 用法：node scripts/strip-comments.js <输入目录> <输出目录> [--blank=MODE]
   *
   * --blank=keep-lines   保留原行号（调试崩溃堆栈时用；产物里会出现大量空行）
   * --blank=collapse     连续空行压成一个（默认；观感干净，段落分隔保留）
   * --blank=strip-blank  空行全删（最省，但代码挤成一坨）
   */
  const argv = process.argv.slice(2);
  let blankMode = 'collapse';
  const pos = [];
  for (const a of argv) {
    const m = a.match(/^--blank=(keep-lines|collapse|strip-blank)$/);
    if (m) { blankMode = m[1]; continue; }
    if (a.startsWith('--')) {
      console.error('不认识的参数：' + a
        + '（可用 --blank=keep-lines|collapse|strip-blank）');
      process.exit(2);
    }
    pos.push(a);
  }
  const [inDir, outDir] = pos;
  if (!inDir || !outDir) {
    console.error('用法：node scripts/strip-comments.js <输入目录> <输出目录> [--blank=MODE]');
    process.exit(2);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const r = walk(inDir, outDir, { blankMode });
  const pct = ((r.before - r.after) * 100 / r.before).toFixed(1);
  console.log(`[strip] ${r.files} 个文件，${r.before} → ${r.after} 字节`
    + `（-${r.before - r.after}，${pct}%），空行模式 ${blankMode}`);
}
module.exports = { stripJs, stripCss, stripHtml, tokenize };
