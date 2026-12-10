/*
 * Ripple 1.5.2 的回归测试。
 *
 * 这一版是「体验优化」批次，七件事里有三件是 bug 修复
 * （归一化卡在「正在确认」、下载卡住不重试、玻璃预览 min-height 从没生效），
 * 四件是交互/默认值调整。本文件只钉**判据**，不钉像素值 ——
 * 像素值会随设计调整，判据不该跟着动。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

/*
 * jsdom 探测（1.5.4 为「手风琴语义」那条行为测试加的）。
 *
 * 为什么要有候选路径：CI 与本机、以及不同开发者机器上 jsdom 的安装位置不同。
 * 仓库不把 jsdom 写进 dependencies（它是可选依赖，缺了应该是 skip 而不是安装失败），
 * 所以按「环境变量 → 仓库 node_modules → /tmp/jsdom」的顺序试。
 * 与 tests/i18n-skip-sel.test.js / tests/u-group.test.js 保持同一套逻辑。
 */
const loadJsdom154 = () => {
  const cands = [];
  if (process.env.RIPPLE_JSDOM) cands.push(process.env.RIPPLE_JSDOM);
  cands.push(path.join(ROOT, 'node_modules', 'jsdom'));
  cands.push('/tmp/jsdom/node_modules/jsdom');
  for (const c of cands) {
    try { return require(c); } catch (e) { /* 试下一个 */ }
  }
  return null;
};
const JSDOM154 = loadJsdom154();
const SKIP_JSDOM = !JSDOM154;

/*
 * 判断「某段代码**真的**在做什么」时必须先剥注释。
 *
 * 这条不是洁癖，是变异测试逼出来的：本文件里好几段判据查的是某个函数会不会调
 * 另一个函数名，而我恰好在那段代码的注释里**解释**了为什么要调它。
 * 于是「把调用删掉」这个变异（真的坏掉了）仍然能匹配到注释里的那个名字，
 * 测试保持绿色 —— 一条永远绿的防线比没有防线更糟。
 */
const stripComments = (t) => t
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|\s)\/\/[^\n]*/g, ' ');

/* ============================================================
 * ① 玻璃强度预览：卡片可拖动 + 背景斜 45° 文字
 * ============================================================ */

test('1.5.2 玻璃预览：卡片可以拖，且位移必须被夹在预览范围内', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 用户要求：「卡片可以拖动（范围在展开的手风琴里面，并且不能超出，
   * 超出自动拉回）」。
   *
   * 这条需求有两个容易做错的方向，都要反向钉住：
   *   ① 只靠 CSS overflow:hidden —— 那是「被切掉一半」，不是「拉回来」；
   *   ② 每次松手都归零 —— 那不叫拖动，叫「拖了没用」。
   *      用户说的是「**超出**自动拉回」，没超出就该停在松手处。
   */
  const i = js.indexOf('function accGlassDrag(');
  assert.ok(i > 0, '缺少 accGlassDrag（玻璃卡片的拖动实现）');
  const end = js.indexOf('\n  /**', i);
  const body = js.slice(i, end > i ? end : i + 4000);

  /* 拖动三件套必须都绑上 */
  assert.match(body, /pointerdown/, '要绑 pointerdown');
  assert.match(body, /pointermove/, '要绑 pointermove');
  assert.match(body, /pointerup/, '要绑 pointerup');

  /* 边界：必须有「算可拖范围」和「夹紧」两步 */
  assert.match(body, /function limits\(\)/,
    '要按容器与卡片的尺寸差算出可拖范围，不能写死一个像素值');
  assert.match(body, /clampTo\(/,
    '位移必须夹紧 —— 只靠 overflow:hidden 是「被切掉」，不是「拉回来」');
  assert.match(body, /getBoundingClientRect\(\)/,
    '范围要从真实几何取，展开动画没跑完时不能读到 0');

  /*
   * 反向断言：松手时**不能**无条件把 dx/dy 归零。
   * 那种写法看起来「实现了弹回」，实际是「每次拖完都跳回原点」，
   * 用户拖了等于没拖 —— 和需求正好相反。
   *
   * ⚠️ 变异测试逼出来的两条修正（原来这版断言是**假绿**的）：
   *   ① 必须先剥注释：onUp 的说明里就写着「只有越界才需要弹」这类话，
   *      而且注释很长，会把固定长度的窗口撑满，真正的代码反而被截在窗口外；
   *   ② 不能按「onUp 后 400 字」切窗口。函数要有准确边界，
   *      这里按下一个成员（card.addEventListener）的位置切。
   */
  const upAt = body.indexOf('function onUp()');
  assert.ok(upAt > 0, '缺少 onUp 处理器');
  const upEnd = body.indexOf('card.addEventListener(', upAt);
  const upBody = stripComments(body.slice(upAt, upEnd > upAt ? upEnd : upAt + 1500));
  assert.doesNotMatch(upBody, /dx\s*=\s*0\s*;?[\s\S]{0,60}?dy\s*=\s*0/,
    '松手不能无条件归零 —— 用户要的是「超出才拉回」，没超出应停在松手处');
  /* 正面：松手时必须重新夹一次（转屏/分屏后可能真的越界了） */
  assert.match(upBody, /clampTo\(/, '松手时要重新夹一次（窗口尺寸可能在拖动中途变了）');

  /* 越界要有视觉反馈，否则手指继续外推、卡片不动，看起来像卡住 */
  assert.match(body, /is-edge/, '拖出边界要有反馈（否则像卡住）');

  /* 预览模板里要能被找到：拖拽节点用 data 属性标记，不靠 class 名撞 */
  const hAt = js.indexOf("if (k === 'glassBlur') {");
  const hBody = js.slice(hAt, hAt + 1600);
  assert.match(hBody, /data-acc-drag/, '玻璃卡片要有 data-acc-drag 标记，供拖动绑定查找');
  assert.match(hBody, /acc-glass-bg/, '背景要有斜排文字层（acc-glass-bg）');
  /*
   * 斜 45° 且是**文字**：用户说的是「在背景内增加些许斜45度摆放的文字」。
   * 断言旋转角度的写法（-45deg）与内容（span）都在。
   */
  assert.match(hBody, /acc-glass-bg[\s\S]{0,200}?<span/, '背景层里要真的排文字');
});

test('1.5.2 玻璃预览：拖动范围必须用真实几何算，不能用对称半幅', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 这条是用户第四轮报的第二个问题逼出来的：
   *   「玻璃卡片拖动时下方『拖动滑块调通透度…』没有被玻璃覆盖到效果」
   *
   * 表面看是 z-index 给反了（文字压在卡片上面，那个已经单独修了）。
   * 但光改 z-index 还不够 —— 实测发现**卡片压根够不到那行字**：
   * 拖到最底时卡片底边 631.3、说明文字顶边 643.3，还差 12px。
   *
   * 根因是 range 算错了。原来写的是对称半幅：
   *     my = (容器高 − 卡片高) / 2
   * 这等于假设卡片在容器**正中间**。横向确实成立（flex column + align-items:center），
   * 纵向不成立：卡片下面还有「间距 12 + 说明文字 15」共 27px，
   * 父级是 flex column + justify-content:center，也就是
   * 「卡片 + 间距 + 文字」**整组**一起居中 ——
   * 于是卡片的静止中心比容器中心高 13.5px，对称半幅把可拖行程少算了一倍。
   *
   * 修法：分别算「上还能多少 / 下还能多少 / 左/右」，
   * 判据是卡片边界不能出容器边界。实测行程 46 → 56.5px，卡片能盖住文字。
   */
  const i = js.indexOf('function accGlassDrag(');
  assert.ok(i > 0, '缺少 accGlassDrag');
  const end = js.indexOf('function accBallP(', i);
  const body = stripComments(js.slice(i, end > i ? end : i + 6000));

  /*
   * 反向：不能再出现「容器尺寸 − 卡片尺寸 再除以 2」这种对称半幅。
   * 这是本条的核 ── 它看起来完全合理，正是那种"改了也不报错"的写法。
   */
  assert.doesNotMatch(body, /\(\s*b\.width\s*-\s*c\.width\s*\)\s*\/\s*2/,
    '横向上限不能用对称半幅 (b.width-c.width)/2 —— 卡片不在容器正中时算错');
  assert.doesNotMatch(body, /\(\s*b\.height\s*-\s*c\.height\s*\)\s*\/\s*2/,
    '纵向上限不能用对称半幅 (b.height-c.height)/2 —— 卡片下面有说明文字，'
    + '整组居中导致卡片静止中心比容器中心高，对称半幅会把行程少算一半，'
    + '表现就是"卡片永远够不到那行字"');

  /* 正面：四个方向的边界都要单独算出来 */
  assert.match(body, /minDx/, '要算出「还能往左多少」(minDx)');
  assert.match(body, /maxDx/, '要算出「还能往右多少」(maxDx)');
  assert.match(body, /minDy/, '要算出「还能往上多少」(minDy)');
  assert.match(body, /maxDy/, '要算出「还能往下多少」(maxDy)');

  /*
   * 必须减掉当前位移还原成静止位置。
   * 不减的话，limits() 会在拖动过程中把"已经移走的部分"也算进范围，
   * 表现为"越拖越紧"—— 手往一个方向推，可推的余量越来越小。
   */
  assert.match(body, /c\.top\s*-\s*dy|c\.left\s*-\s*dx/,
    '算范围前要把当前位移减掉还原成静止位置，否则拖动中范围会漂（越拖越紧）');

  /*
   * clamp 必须是 (值, 下界, 上界) 三参数 —— 只收一个对称幅值等于又退回对称假设。
   *
   * ⚠️ 判据要查**函数定义**，不能只查调用点。
   * 第一版只写了 `assert.match(body, /clampTo\([^)]*,[^)]*,[^)]*\)/)`，
   * 而那个正则命中调用点 `clampTo(rawX, lim.minDx, lim.maxDx)` ——
   * 把定义改回两参数 `function clampTo(v, m)` 之后调用点**一个字符没变**，
   * 测试照样绿，而实际行为已经退化成对称夹紧（m 吸收到的是 minDx）。
   * 变异验证当场把这条抓出来了。
   */
  assert.match(body, /function clampTo\(\s*v\s*,\s*min\s*,\s*max\s*\)/,
    'clampTo 的定义必须是 (v, min, max) 三个形参 —— 两参数（值+对称幅值）'
    + '就是旧的对称假设，改定义而保留调用点是最隐蔽的退回方式');
  /*
   * 再钉调用点：两边传的必须是 min/max 这一对，不是同一个幅值。
   */
  assert.match(body, /clampTo\(\s*raw[XY]\s*,\s*lim\.minD[xy]\s*,\s*lim\.maxD[xy]\s*\)/,
    '拖动中要传 (值, lim.minD?, lim.maxD?) —— 上下界不同才是真实几何');
  assert.match(body, /clampTo\(\s*dx\s*,\s*lim\.minDx\s*,\s*lim\.maxDx\s*\)/,
    '松手归位时横向要传 (dx, minDx, maxDx)');
  assert.match(body, /clampTo\(\s*dy\s*,\s*lim\.minDy\s*,\s*lim\.maxDy\s*\)/,
    '松手归位时纵向要传 (dy, minDy, maxDy)');
});

test('1.5.2 玻璃预览：背景文字斜 45°、居中铺满、不能挡住拖动', () => {
  const comp = read('app', 'css', 'components.css');
  const i = comp.indexOf('.acc-glass-bg{');
  assert.ok(i > 0, '缺少 .acc-glass-bg 样式');
  const body = comp.slice(i, comp.indexOf('}', i));
  assert.match(body, /rotate\(\s*-45deg\s*\)/,
    '背景文字必须斜 45 度（rotate(-45deg)）—— 这是用户明确要求的观感');
  assert.match(body, /position\s*:\s*absolute/, '背景层要绝对定位，才能垫在卡片下面');
  assert.match(body, /pointer-events\s*:\s*none/,
    '背景层不能吃指针事件 —— 否则会挡住卡片拖动');
  /*
   * 不透明度必须压住：它是背景纹理，不该抢卡片的注意力。
   * 判据是「有一个显著小于 1 的 opacity」，不钉具体数值。
   */
  const op = body.match(/opacity\s*:\s*(\.\d+|0\.\d+)/);
  assert.ok(op, '背景文字要有降低的不透明度（它是纹理，不是正文）');
  assert.ok(parseFloat(op[1]) < 0.5,
    '背景文字的不透明度要足够低（实测 .20 合适），当前 ' + op[1] + ' 太抢眼');

  /*
   * 容器必须裁剪：用户要求「不能超出」。
   *
   * ⚠️ 顺带钉住一个实测到的真 bug：min-height 写在 `.acc-glass` 上
   * **从来没生效过** —— `.acc-slot>div{min-height:0}` 的权重更高，
   * 把计算值压成 0px，于是预览只有内容自然高度（76px），
   * 卡片上下能拖的行程只有 18px，几乎拖不动。
   * 所以判据看的是「有没有一条能真正生效的 min-height」，
   * 而不是「文件里出现 min-height 这几个字」。
   */
  const hAt = comp.indexOf('.acc-slot>.acc-glass{');
  assert.ok(hAt > 0,
    '玻璃容器的高度必须用 .acc-slot>.acc-glass 写 —— '
    + '裸 .acc-glass{min-height} 会被 .acc-slot>div{min-height:0} 压掉，实测从未生效');
  const hBody = comp.slice(hAt, comp.indexOf('}', hAt));
  assert.match(hBody, /min-height\s*:\s*\d+px/, '要给出真实的高度，拖动才有行程');

  /*
   * ⚠️ 不能用 indexOf('.acc-glass{')：它会先命中上面那条
   * `.acc-slot>.acc-glass{min-height}`，取到的是那条的声明块。
   * 按行首精确找，跳过带前导选择器的那条。
   */
  const gAt = comp.search(/\n\.acc-glass\{/);
  assert.ok(gAt > 0, '找不到独立的 .acc-glass 样式块');
  const gBody = comp.slice(gAt, comp.indexOf('}', gAt));
  assert.match(gBody, /overflow\s*:\s*hidden/, '容器要裁剪，卡片才「不能超出」');
  assert.match(gBody, /touch-action\s*:/, '要声明 touch-action，否则手机上拖动会被页面滚动抢走');
});

/* ============================================================
 * ② 动画速度：小球上下弹跳 + 去掉说明文字
 * ============================================================ */

test('1.5.2 动画预览：小球原地弹跳（抛物线、首尾闭合），不再横向飞过轨道', () => {
  const js = read('app', 'js', 'app.js');
  const comp = read('app', 'css', 'components.css');
  /*
   * 这块被用户否掉过一次，判据按他第二次的话重写：
   *
   *   「动画速度手风琴的动画不自然 需要是抛物线形式的 并且需要连贯性」
   *
   * 上一版是「小球从左上弹入 → 触底 → 弹回顶部」—— 手摆 6 个关键帧、
   * 每段配一条 cubic-bezier，首帧 x=−96px、末帧 x=+96px。
   * 于是有两个毛病，正好对上用户说的两句话：
   *   · 不自然 = 手摆出来的是几段 S 曲线首尾相接，不是抛物线；
   *   · 不连贯 = 末帧在右边、首帧在左边，循环时球瞬移那一下肉眼可见。
   *
   * 现在换成按公式采样 + 原地弹（数学上闭合，没有需要掩盖的接缝）。
   * 这条测试只钉这个**结构性结论**；几何是否真的是抛物线、闭环是否真的
   * 闭合，由 release-1.5.0.test.js 的两条数值测试逐帧核对 ——
   * 源码断言证明不了"算出来的是抛物线"，那件事必须真跑一遍。
   */
  assert.match(js, /function accBallKeyframes\(/,
    '关键帧要由函数生成 —— 手摆字面量摆不出抛物线');
  /*
   * 生成函数要被**真的用上**：只定义不调用等于没写。
   * 它经 accBallKfFor（按轨道宽度缓存）被 accBoxPlay 调用 ——
   * 那一步的判据在 release-1.5.0.test.js 里（那边查调用点与 clientWidth）。
   */
  assert.match(js, /accBallKfFor\(|accBallKeyframes\(track/,
    '生成函数要被真的用上（只定义不调用等于没写）');
  assert.doesNotMatch(js, /const ACC_BALL_KF = \[/,
    '不该再回到手写字面量关键帧');

  /* 旧方块的痕迹要清干净 */
  assert.doesNotMatch(js, /ACC_BOX_KF|ACC_BOX_MS/, '旧方块的常量应当已删除');
  assert.doesNotMatch(comp, /\.acc-anim-box\b/, '旧方块的样式应当已删除');

  const bAt = comp.indexOf('.acc-anim-ball{');
  assert.ok(bAt > 0, '缺少小球样式');
  const bBody = comp.slice(bAt, comp.indexOf('}', bAt));
  assert.match(bBody, /border-radius\s*:\s*50%/, '小球必须是圆的');

  /*
   * 轨道必须比球高：上下都要留出行程，否则球贴着边弹、看不出"跳"。
   * 判据取 CSS 里的实际高度与球径做比较。
   */
  const tAt = comp.indexOf('.acc-anim-track{');
  assert.ok(tAt > 0, '缺少轨道样式');
  const tBody = comp.slice(tAt, comp.indexOf('}', tAt));
  const trackH = Number((/height\s*:\s*(\d+)px/.exec(tBody) || [])[1]);
  assert.ok(trackH > 0, '轨道要显式给高度（auto 高度会让行程变成 0）');
  const ballW = Number((/width\s*:\s*(\d+)px/.exec(bBody) || [])[1]);
  assert.ok(ballW > 0, '球要显式给直径');
  /*
   * 行程 = (轨道高 − 球径) / 2，必须 ≥ 30px。
   *
   * 这个数字不是拍出来的：60px 轨道时行程只有 19px，实测球在那么短的
   * 区间里弹，看着像"在原地抖"而不是"在跳"。加到 96px（行程 37px）之后
   * 抛物线才有一段可读的弧度。所以下限设在 30 —— 低于它基本等于回到
   * 那个"抖动"的观感。
   */
  assert.ok((trackH - ballW) / 2 >= 30,
    '球的上下行程只有 ' + ((trackH - ballW) / 2) + 'px（轨道 ' + trackH
    + ' / 球 ' + ballW + '），太小看不出弹跳 —— 会把"在跳"看成"在抖"');
});

test('1.5.2 玻璃预览：玻璃卡片要盖在说明文字之上（拖动时能糊住那行字）', () => {
  const comp = read('app', 'css', 'components.css');
  /*
   * 用户第四轮反馈：
   *   「玻璃卡片拖动时下方"拖动滑块调通透度..."时没有被玻璃覆盖到效果」
   *
   * 根因是 z-index 给反了：说明文字原来是 `z-index:2`，
   * 而玻璃卡片只有 `position:relative`、z-index 是 auto(0)。
   * 于是**文字画在卡片上面** —— 卡片往下拖盖到文字上时，
   * 玻璃底下的字反而清清楚楚地压在玻璃头顶。
   *
   * 这不只是层级写错，它把这个预览的核心表达毁了：这一项想让人看的就是
   * 「隔着玻璃看下面的东西」，而那行字恰好是最该被玻璃糊掉的内容。
   *
   * 现在三层显式分层（从下到上）：背景 0 → 说明文字 1 → 玻璃卡片 2。
   * 判据就查这个相对顺序，不查绝对数字 —— 数字可以整体平移，
   * 顺序才是语义。
   */
  const cssCode = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
  const code = cssCode(comp);

  /*
   * 取**最后一条**匹配规则里的 z-index，不是第一条。
   *
   * 这几个类在文件里出现两次：先是一处基础定义（定位、尺寸），
   * 后面才是那条显式的层叠规则。取第一次会读到基础定义，
   * 而那里没有 z-index —— 第一版就是这么假红的。
   *
   * 用「最后一条」也顺带表达了真实语义：CSS 里后写的覆盖先写的，
   * 所以**生效的**就是最后那条。
   */
  const zOf = (sel) => {
    let i = code.lastIndexOf(sel);
    assert.ok(i >= 0, '缺少样式 ' + sel);
    const body = code.slice(i, code.indexOf('}', i));
    const m = /z-index\s*:\s*(-?\d+)/.exec(body);
    assert.ok(m, sel + ' 必须显式给 z-index —— 靠 DOM 顺序管不住 transform 位移的元素');
    return Number(m[1]);
  };

  const zCard = zOf('.acc-glass-card{');
  const zHint = zOf('.acc-glass .acc-hint{');
  const zGlow = zOf('.acc-glass-glow{');
  const zBg = zOf('.acc-glass-bg{');

  assert.ok(zCard > zHint,
    '玻璃卡片(z=' + zCard + ') 必须高于说明文字(z=' + zHint + ')，'
    + '否则卡片拖到文字上时文字会压在玻璃上面 —— 那正是用户看到的现象');
  assert.ok(zHint > zGlow && zHint > zBg,
    '说明文字(z=' + zHint + ') 要高于背景光晕(z=' + zGlow + ')/斜字(z=' + zBg + ')，'
    + '否则半透明色块透上来、字读不清');

  /*
   * 为什么卡片必须靠 z-index 而不是 DOM 顺序：
   * 卡片的位移是 transform，而 transform **不改变绘制顺序**。
   * 谁在上面只由 z-index / 定位决定，DOM 里谁在后一点用都没有。
   * 这条断言就是防止有人"把 .acc-hint 挪到卡片前面"来糊弄过去。
   */
  const cardIdx = code.indexOf('.acc-glass-card{');
  const hintIdx = code.indexOf('.acc-glass .acc-hint{');
  assert.ok(cardIdx >= 0 && hintIdx >= 0, '缺少玻璃卡片或说明文字的样式');
});

test('1.5.2 预览去文字：动画速度与歌词字号都不再有说明文字', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 用户要求：「去掉动画速度、手风琴内部多余的文字描述」
   *            「歌词字号：去掉多余的文字描述（n px 播放页三行歌词 就是这么大）」
   *
   * 这条容易在后续改版里被"好心"加回来（觉得没说明用户看不懂），
   * 所以反向钉住：这两个预览的模板里不能出现 .acc-hint。
   */
  /*
   * 剥掉注释再断言：这段代码的注释里**解释过**"为什么删掉 acc-hint"，
   * 直接 match 会把解释文字当成代码命中（第一版就是这么假红的）。
   */
  const stripComments = (t) => t
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, ' ');
  for (const k of ['animSpeed', 'lyricSize']) {
    const at = js.indexOf("if (k === '" + k + "') {");
    assert.ok(at > 0, '找不到 ' + k + ' 的模板分支');
    /*
     * 分支的边界是「这个分支自己的 return 语句结束」，不是「下一个 if」。
     *
     * 第一版取到下一个 if 之前 —— 对 lyricSize 来说那会跨到 lyricOffset
     * 分支里，而 lyricOffset 那个预览**本来就该有**说明文字（它解释白线蓝线），
     * 于是测试以「lyricSize 还有说明文字」的名义假红。
     * 按 return 的结束位置切才是准确的分支范围。
     */
    const retAt = js.indexOf('return `', at);
    assert.ok(retAt > at, '[' + k + '] 分支里找不到 return 模板');
    const closeAt = js.indexOf('`;', retAt);
    assert.ok(closeAt > retAt, '[' + k + '] 的模板字符串没有结束');
    const seg = stripComments(js.slice(at, closeAt + 2));
    assert.doesNotMatch(seg, /acc-hint/,
      '[' + k + '] 预览不能再带说明文字 —— 1.5.2 用户明确要求删掉');
  }
  /*
   * 删了说明文字之后，accUpdate 里对 lyricSize 的 acc-hint 更新也必须一起去掉：
   * 留着的话它找到 null 静默跳过，看似"没坏"，实际那段逻辑已经是死的。
   */
  const uAt = js.indexOf('function accUpdate(');
  const uEnd = js.indexOf('function bindAccordion(', uAt);
  const uBody = js.slice(uAt, uEnd);
  assert.doesNotMatch(uBody, /播放页三行歌词就是这么大/,
    'accUpdate 里不该还在更新那句已删除的说明文字');
});

/* ============================================================
 * ③ 玻璃强度默认 2.0px（核实，不是改动）
 * ============================================================ */

test('1.5.2 玻璃强度：默认值就是 2.0px，三层都要一致', () => {
  /*
   * 用户第 4 条要求「玻璃强度改成默认 2.0px」。
   * 实测它**已经是** 2.0 —— 这条的价值在于钉住它别被后来的改动带偏，
   * 而不是"改了个什么"。三个口径必须一致：
   */
  const store = read('app', 'js', 'store.js');
  const m = store.match(/glassBlur:\s*([0-9.]+),\s*\n/);
  assert.ok(m, 'store.js 里找不到 glassBlur 的默认值');
  assert.equal(Number(m[1]), 2, 'store 的默认值必须是 2');

  const base = read('app', 'css', 'base.css');
  const c = base.match(/--glass-blur:\s*([^;]+);/);
  assert.ok(c, 'base.css 里找不到 --glass-blur 的兜底值');
  assert.equal(c[1].trim(), '2px', 'CSS 兜底值必须是 2px（首屏还没跑 JS 时靠它）');

  const html = read('app', 'index.html');
  const h = html.match(/id="glassBlurHint">([^<]*)</);
  assert.ok(h, 'index.html 里找不到玻璃强度的首屏文案');
  assert.equal(h[1].trim(), '2.0 px', 'HTML 首屏文案要和默认值一致');

  /*
   * 老存档的迁移也必须落到 2：旧默认 26 表示「从没动过」，
   * 一律 ÷10 会得到 2.6，和全新安装的 2.0 不一致 —— 这批用户
   * 明明什么都没改，却看到和别人的默认不一样。
   */
  assert.match(store, /rawG\s*===\s*26/,
    '迁移里要单独识别「旧默认值 26」并落到新默认，不能一律 ÷10');
});

/* ============================================================
 * ④ 音量归一化：不能一直停在「正在确认」
 * ============================================================ */

test('1.5.2 归一化：开启时必须真的去建音频图（否则永远「正在确认」）', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 用户报：「音量归一化有时会一直显示正在确认这首歌的音频源能否读取」。
   *
   * 根因是 setNormalize 少了别的入口都有的那一行。
   * 同一类操作的三个入口里，setEQ / setEQBands 都调了
   * _ensureGraphForCurrent()，唯独 setNormalize 没调 ——
   * 于是在没有触发过 load() 的时刻拨开归一化，当前这首在线歌
   * 永远不会去探测/建图，_onlineGraphOK 一直是 load() 里重置的 false，
   * 界面就永远停在「正在确认」。
   *
   * 判据：setNormalize 的**函数体内**必须调 _ensureGraphForCurrent。
   */
  const i = src.indexOf('setNormalize(on) {');
  assert.ok(i > 0, '找不到 setNormalize');
  const end = src.indexOf('\n    },', i);
  /* 必须剥注释：这段代码的解释性注释里也写着这个函数名 */
  const body = stripComments(src.slice(i, end > i ? end : i + 1200));
  assert.match(body, /_ensureGraphForCurrent\(\)/,
    'setNormalize 必须调 _ensureGraphForCurrent —— 不调就永远没人去建图，'
    + '界面那句「正在确认…」也就永远不会变');

  /*
   * 反向：三个入口的判据要一致。只钉 setNormalize 的话，
   * 以后有人给 setEQ 删掉那一行照样绿 —— 而症状是同一种。
   */
  for (const fn of ['setEQ(name) {', 'setEQBands(gains) {']) {
    const j = src.indexOf(fn);
    assert.ok(j > 0, '找不到 ' + fn);
    const seg = stripComments(src.slice(j, j + 900));
    assert.match(seg, /_ensureGraphForCurrent\(\)/,
      fn + ' 也必须有 _ensureGraphForCurrent —— 三个入口的判据必须一致');
  }
});

test('1.5.2 归一化：探测结论定下来后必须通知界面重画', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 根因的另一半：结论是异步拿到的（一次真实请求的响应头 + 最多 8 秒重载），
   * 而界面文案是同步渲染的。结论写回 _onlineGraphOK 之后**没有人重画**，
   * 于是即使底下早就接好了，屏幕上那句「正在确认…」也不会变。
   */
  assert.match(src, /_afterGraphChange\(/,
    '缺少「音频图状态变化」的通知函数');
  const t0 = src.indexOf('async tryOnlineGraph(');
  assert.ok(t0 > 0);
  const tEnd = src.indexOf('\n    },', src.indexOf('return !!built;', t0));
  const tBody = src.slice(t0, tEnd > t0 ? tEnd : t0 + 4000);
  const emits = (tBody.match(/_afterGraphChange\(\)/g) || []).length;
  assert.ok(emits >= 2,
    'tryOnlineGraph 的每条结论分支（无 CORS / 重载失败 / 建图完成）都要通知界面，'
    + '当前只有 ' + emits + ' 处；漏掉一条就又是一句永远不会变的「正在确认…」');

  /* app.js 侧要真的接住这个事件并重画 */
  const app = read('app', 'js', 'app.js');
  assert.match(app, /Player\.on\('graph'/,
    'app.js 必须监听 graph 事件 —— 光发不接等于没发');
  const gAt = app.indexOf("Player.on('graph'");
  const gBody = app.slice(gAt, gAt + 1200);
  assert.match(gBody, /syncNormalizeRow\(\)/,
    'graph 事件里要重画设置页那一行（syncNormalizeRow）');
  /*
   * 面板 id 必须是真实的 #npOptSheet。
   * 写这段时我先按记忆写了 #optSheet —— 全仓根本没有这个 id，
   * querySelector 返回 null、整段静默跳过，看起来"没报错"，实际没生效。
   */
  /*
   * 断言真实 id 出现，并且**代码里**（不是注释里）没有 #optSheet。
   * 第一版直接 doesNotMatch 会命中我自己写的解释性注释 ——
   * 那正是注释存在的意义，不该被当成缺陷。
   */
  assert.match(gBody, /#npOptSheet/, '播放设置面板的真实 id 是 npOptSheet，写错会静默跳过');
  const code = gBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, ' ');
  assert.doesNotMatch(code, /#optSheet\b/, '#optSheet 这个 id 不存在，别再用');
});

test('1.5.2 归一化：探测的临时失败不能写进 host 缓存（否则永不重试）', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 这是「一直正在确认」的**另一半**根因，也是最隐蔽的一条：
   *
   * 原来 _probeCors 的 done() 不区分「真的探到了回应」和「根本没探成」。
   * 超时 abort、DNS 失败、临时断网 —— 一律 done(false)，
   * 而 done() 会把这个 false **永久写进 _corsHosts**。
   * 于是只要探测那一刻网抖了一下，这台 CDN 主机在整个进程生命周期里
   * 都被判成「没有 CORS」，且该曲目被记进 _onlineGraphTried，
   * 之后**切歌也不恢复**。
   *
   * 判据：短暂失败不能写缓存，且不能记 tried。
   */
  const i = src.indexOf('_probeCors(src) {');
  assert.ok(i > 0, '找不到 _probeCors');
  const end = src.indexOf('\n    },', i);
  const body = src.slice(i, end > i ? end : i + 3000);

  assert.match(body, /definite/,
    '探测结论必须区分「确定」与「临时失败」，否则一次网抖就把整台 CDN 判死');

  /* 缓存只能写确定结论 */
  assert.match(body, /if\s*\(\s*definite\s*\)\s*this\._corsHosts\.set/,
    '只有确定结论才写 host 缓存；临时失败写进去 = 这首（这群）歌永远不会重试');

  /* 返回结构里要带 definite，调用方才判得出来 */
  assert.match(body, /resolve\(\{\s*ok\s*,\s*definite/,
    '返回值要带 definite —— 调用方需要它决定要不要记 tried');

  /* 调用方：只有 definite 才记进 tried */
  const t0 = src.indexOf('const probe = await this._probeCors(');
  assert.ok(t0 > 0, 'tryOnlineGraph 里找不到对 _probeCors 的调用');
  const after = src.slice(t0, t0 + 800);
  assert.match(after, /probe\.definite/,
    '调用方必须看 definite 再决定记不记 tried');
  assert.match(after, /if\s*\(\s*probe\.definite\s*\)\s*this\._onlineGraphTried\.add/,
    '临时失败不能记进 _onlineGraphTried —— 记了就再也不会重探');
});

/* ============================================================
 * ⑤ 下载更新：必须有重试，且能感知「卡住」
 * ============================================================ */

test('1.5.2 下载更新：失败必须自动重试，不能一次失败就放弃', () => {
  const java = read('android/app/src/main/java/com/ripple/app/UpdateChecker.java');
  /*
   * 用户报：「下载新版本时有时卡住了，不会自动重试，而是一直卡着」。
   *
   * 两个独立原因：
   *   ① 完全没有重试 —— 一次网络抖动就永久失败，而界面上按钮是 disabled
   *      的「下载中…」，看起来就是卡死；
   *   ② setReadTimeout(30s) 挡不住「涓流」—— 它只保证两次 read 之间
   *      不超过 30 秒，服务端每 29 秒吐一个字节就能无限期挂着。
   */
  assert.match(java, /MAX_ATTEMPTS/, '缺少重试次数上限常量');
  /*
   * 1.5.4：常量搬家了 —— 真值在 DownloadLogic，UpdateChecker 里是别名。
   *
   * 为什么不直接把正则改成同时看两处就算完：那样会漏掉「别名指向了别的
   * 常量」这种错。这里分两步取真值：
   *   ① 先在 UpdateChecker 里找 `MAX_ATTEMPTS = <数字>`（老形状）；
   *   ② 找不到就认 `= DownloadLogic.MAX_ATTEMPTS` 这种别名，然后去
   *      DownloadLogic.java 里取真值。
   * 两步都失败才算缺常量。
   */
  let attempts = null;
  const direct = java.match(/MAX_ATTEMPTS\s*=\s*(\d+)/);
  if (direct) {
    attempts = Number(direct[1]);
  } else if (/MAX_ATTEMPTS\s*=\s*DownloadLogic\.MAX_ATTEMPTS/.test(java)) {
    const logic = read('android/app/src/main/java/com/ripple/app/DownloadLogic.java');
    const m2 = logic.match(/MAX_ATTEMPTS\s*=\s*(\d+)/);
    assert.ok(m2, 'UpdateChecker 把 MAX_ATTEMPTS 别名指向 DownloadLogic，'
      + '但 DownloadLogic 里没有 `MAX_ATTEMPTS = <数字>` —— 真值丢了');
    attempts = Number(m2[1]);
  }
  assert.ok(attempts != null,
    '找不到 MAX_ATTEMPTS 的定义（既不是字面量，也不是 DownloadLogic 别名）');
  assert.ok(attempts >= 3,
    '重试次数至少 3 次 —— 只重 1 次在弱网下几乎等于不重试（当前 ' + attempts + '）');

  /* 重试循环必须真的在：for 或 while 包住一次完整尝试 */
  assert.match(java, /for\s*\([^)]*attempt\s*<=\s*MAX_ATTEMPTS/,
    '要有按次数循环的重试外壳');
  assert.match(java, /attemptDownload\(/,
    '单次尝试要抽成独立方法，否则重试外壳没法捕获它的失败');

  /* 退避：立刻重试在「网刚断」时三次都打在同一个死连接上 */
  assert.match(java, /Thread\.sleep/, '重试之间必须有退避等待');

  /* 重试状态要送到界面，否则用户看到的仍然是「卡住」 */
  assert.match(java, /onRetry/, '重试要能通知界面');
  const bridge = read('android/app/src/main/java/com/ripple/app/HttpBridge.java');
  assert.match(bridge, /onRetry/, 'HttpBridge 要把重试状态转发到网页');
  assert.match(bridge, /__rippleUpdateRetry/,
    '要推一个 JS 回调给网页（否则界面不知道在重试）');
});

test('1.5.2 下载更新：要有「毫无进展」的看门狗，而不只靠 readTimeout', () => {
  const java = read('android/app/src/main/java/com/ripple/app/UpdateChecker.java');
  /*
   * 这条是「一直卡着」最恶的那种形态：
   * 服务端每 29 秒吐 1 个字节，setReadTimeout(30s) 永远不会触发，
   * 下载既不成功也不失败 —— 挂到天荒地老。
   *
   * 所以必须有**总量停滞**判据：一段时间内收到的字节数没变 = 卡死。
   */
  assert.match(java, /STALL_TIMEOUT_MS/, '缺少「毫无进展」的超时阈值');
  assert.match(java, /watchdog/i, '缺少停滞看门狗');
  /*
   * 看门狗必须真的被「喂」：读循环里要更新已收字节数。
   * 不写的话它永远看到初始值，永远不会判定卡死 —— 等于白装。
   */
  assert.match(java, /seen\.set\(got\)/,
    '读循环里必须更新看门狗看到的字节数，否则它永远不会触发');
  /*
   * 判定卡死后要真的中止当前连接并走重试 ——
   * 只置一个标志位而不抛异常的话，read() 还在阻塞，什么都不会发生。
   */
  assert.match(java, /stalled\.get\(\)/, '判定卡死后要真的走异常分支（触发重试）');
});

test('1.5.2 下载更新：失败后按钮要能重新点，不能只剩一条会消失的 toast', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 原生侧重试 3 次都失败之后，原来的前端代码是把弹窗整个关掉、
   * 只弹一条 toast。toast 几秒后消失，用户想再试只能重新点「检查更新」
   * 等它再查一遍 GitHub —— 观感上就是「点了没反应」。
   *
   * 现在保留弹窗、把按钮还原成可点，并显示失败原因与重试次数。
   */
  const i = js.indexOf('window.__rippleUpdateDownloaded = function');
  assert.ok(i > 0, '找不到下载完成回调');
  const end = js.indexOf('window.__rippleUpdateInstallResult', i);
  const body = js.slice(i, end > i ? end : i + 3000);

  assert.match(body, /重新下载/,
    '失败后按钮要变成「重新下载」，并保持可点');
  assert.match(body, /disabled\s*=\s*false/,
    '失败后必须把按钮的 disabled 撤掉 —— 否则用户点不动，就是"卡死"');

  /* 重试回调也要有：把进度条清回 0，别停在旧百分比 */
  assert.match(js, /window\.__rippleUpdateRetry/,
    '缺少重试回调 —— 没有它界面不知道原生在重试，观感仍是卡住');
  const rAt = js.indexOf('window.__rippleUpdateRetry');
  const rBody = js.slice(rAt, rAt + 1200);
  assert.match(rBody, /width\s*=\s*'0'/,
    '重试是从头下的，进度条要清回 0 —— 留着旧百分比会让人以为已经下了一半');
});

/* ============================================================
 * ⑥ 设置页分组手风琴
 * ============================================================ */

test('1.5.2 设置页：低频分组折叠，高频分组常开', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 用户问：「现在的设置页栏目是不是有点太多了」。实测 7 组 43 行，
   * 手机上要滑 3 屏多。采方案 A：界面/播放常开，其余 5 组折叠。
   */
  const i = js.indexOf('const GROUP_FOLD = [');
  assert.ok(i > 0, '缺少 GROUP_FOLD 名单');
  const list = js.slice(i, js.indexOf('];', i));
  for (const k of ['歌词', '通知与后台', '网易云', '存储', '关于']) {
    assert.ok(list.includes("'" + k + "'"), '应折叠的分组里缺少 ' + k);
  }
  /*
   * 反向：高频组不能被折进去。
   * 「界面」「播放」是用户最常调的，折叠它们等于给最常做的事加一次点击。
   */
  for (const k of ['界面', '播放']) {
    assert.ok(!list.includes("'" + k + "'"),
      k + ' 是高频分组，不该折叠 —— 给最常做的事加一层点击是净损失');
  }
});

test('1.5.2 设置页：折叠头必须是一张「设置卡片行」，不能只剩一行小字', () => {
  const js = read('app', 'js', 'app.js');
  const base = read('app', 'css', 'base.css');
  /*
   * 用户在第二轮明确否掉了第一版的折叠头：
   *
   *   「简略成手风琴的设置不要只留一行文字 改成像软件日志那样的设置按钮
   *     点击展开下方设置 不让一行文字用户看不见」
   *
   * 第一版是把原来的 `.lbl`（9.5px 灰色大写小标题）做成可点按钮。
   * 原因不是字太小 —— **是它长得不像能点的东西**。`.lbl` 在这个页面里
   * 的既有语义就是"分组标签"，而且是不可点的标签；把它做热，用户的手
   * 也不会去碰。所以现在让折叠头复刻 `.set-row` 的排版：
   *   图标方块 + 组名 + 「N 项设置」副标题 + 右箭头
   */
  const i = js.indexOf('function bindGroupAccordion(');
  assert.ok(i > 0, '缺少 bindGroupAccordion');
  const end = js.indexOf('\n  /**', i);
  const body = js.slice(i, end > i ? end : i + 4000);

  /* 必须有图标方块（.ic）与主副标题结构 —— 那才是「设置行」的骨架 */
  assert.match(body, /class="ic"/, '折叠头要有图标方块（.ic），否则和设置行不像');
  assert.match(body, /class="tx"/, '折叠头要有 .tx 主副标题容器');
  assert.match(body, /<b>/, '折叠头要有加粗的组名');
  assert.match(body, /<span>/, '折叠头要有副标题（几项设置），否则只有一行字');

  /*
   * 副标题里的项数要**数出来**，不能写死。
   * 写死的后果是以后往组里加设置，副标题还在说旧数字 ——
   * 那种错用户一眼能看见，且不会有人想起来改。
   */
  assert.match(body, /querySelectorAll\('\.set-row'\)\.length/,
    '副标题的项数要从 DOM 里数出来，不能写死');
  assert.match(body, /TT\('\{n\} 项设置'/,
    '副标题要用可翻译的模板串');

  /*
   * 折叠头必须复用 .set-row 的排版规则，而不是各写一份字号。
   * 各写一份的话，以后调其中一处就会差半像素 —— 界面上读出来就是
   * 「这张卡片有点不对劲」，但没人能说清哪里不对。
   */
  assert.match(base, /\.set-row \.ic,\.grp-head \.ic\{/,
    '折叠头的图标方块要与 .set-row 共用同一组规则（选择器要并列写）');
  assert.match(base, /\.set-row \.tx b,\.grp-head \.tx b\{/,
    '折叠头的标题字号要与 .set-row 共用同一组规则');

  /* 按钮的 UA 默认样式必须清掉，否则会多一块灰底圆角矩形 */
  const gAt = base.indexOf('.grp-head{');
  assert.ok(gAt > 0, '缺少 .grp-head 样式');
  const gBody = base.slice(gAt, base.indexOf('}', gAt));
  assert.match(gBody, /appearance\s*:\s*none/, '要清掉 button 的 UA 默认外观');
  assert.match(gBody, /border\s*:\s*0/, '要清掉 button 的 UA 默认边框');
  assert.match(gBody, /min-height\s*:\s*52px/,
    '折叠行的高度要与 .set-row 一致（52px），否则两行并排时明显错位');
  /*
   * 箭头用 chev-down 并随展开转 180°，不是 chev-right。
   * 语义是"往下长出内容"，不是"进二级页面"。
   *
   * 判据必须查**折叠头自己那一段代码**，不能 `assert.match(js, /i-chev-down/)` 了事 ——
   * app.js 里别处也用 chev-down（播放页收起按钮等），整文件匹配等于永远为真。
   * 变异验证时正是这条被发现是假绿：把折叠头换成 chev-right，整文件里
   * 仍有别人在用 chev-down，测试照样绿。
   */
  const bodySeg = js.slice(i, end > i ? end : i + 4000);
  assert.match(bodySeg, /#i-chev-down/,
    '折叠头要用朝下的箭头（语义是往下展开内容），不能是 chev-right');
  assert.doesNotMatch(bodySeg, /#i-chev-right/,
    '折叠头不能用 chev-right —— 那是"进二级页面"的语义，这里是"往下长出内容"');
  assert.match(base, /\.grp-open>\.grp-head \.grp-chev\{transform:rotate\(180deg\)\}/,
    '展开后箭头要翻转 180°');
});

test('1.5.2 设置页：分组折叠只在手机端做，桌面端/宽屏不折', () => {
  const js = read('app', 'js', 'app.js');
  /*
   * 用户第三轮追加：「Linux Windows 端的设置不简略，仅 Android」。
   *
   * 桌面端窗口高（700 起、常见 900+）、设置页还是两栏布局（见
   * responsive.css 的 @media (min-width:1180px)），7 组摊开只占一屏多；
   * 折叠在桌面上的收益是负的 —— 每次找一项都要多点一次。
   *
   * ===== 1.5.3 审查 U-6：本用例的锚点在 1.5.3 被有意换掉了 =====
   *
   * 原来这里断言 `bindGroupAccordion` 函数体里出现 `RippleNative` /
   * `platform === 'desktop'` / `if (isDesktop) return;` 三样。
   * 那三条在 1.5.2 是对的（判据确实就写在那里），但它们把一个**错误的
   * 结构**固化成了契约：判据被手写在折叠函数里，而 syncSettingsUI
   * 里又手写了一遍同款表达式。两处「看起来一样」正是 U-6 的成因 ——
   * 只要有人改一处，它们就开始回答不同的问题，且各自单看都「对」。
   *
   * U-6 的修法就是抽出 `shouldFoldGroups()` / `isDesktopShell()` /
   * `viewportIsWide()`，全仓只保留一处判据定义。所以断言必须跟着搬到
   * **判据的定义处**，而折叠函数里只剩一次调用 —— 否则「禁止两处手写」
   * 这条规矩一天就会被这条测试顶回去。
   *
   * 要守的语义没变，一条不少：
   *   ① 桌面包（platform === 'desktop'）不折；
   *   ② 宽屏（平板 / 桌面 PWA 拉到 1400px）不折；
   *   ③ 判定必须在**创建折叠头之前** return（顺序反了，头已经建好，return 白搭）。
   */
  const foldAt = js.indexOf('function bindGroupAccordion(');
  assert.ok(foldAt > 0, '缺少 bindGroupAccordion');
  const foldEnd = js.indexOf('\n  /**', foldAt);
  const foldBody = stripComments(js.slice(foldAt, foldEnd > foldAt ? foldEnd : foldAt + 6000));

  /* ① 折叠函数只许调统一判据，不许再就地手写平台表达式 */
  assert.match(foldBody, /shouldFoldGroups\(\)/,
    '折叠函数必须调 shouldFoldGroups() —— 判据只能有一处定义（U-6）');
  assert.doesNotMatch(foldBody, /platform\s*===?\s*'desktop'/,
    'bindGroupAccordion 里不许再手写 platform === "desktop" —— '
    + '那正是 U-6 要消灭的「两处各自手写同一判据」');

  /* ② 判据定义处：桌面桥 + 宽屏兜底，两条语义都必须在 */
  const shellAt = js.indexOf('function isDesktopShell(');
  assert.ok(shellAt > 0, '缺少 isDesktopShell() —— U-6 要求判据集中定义');
  const shellBody = stripComments(js.slice(shellAt, shellAt + 400));
  assert.match(shellBody, /RippleNative/, '桌面判据要按显式平台标记，不能用窗口宽度猜');
  assert.match(shellBody, /platform\s*===?\s*'desktop'/,
    '桌面判据要与 syncSettingsUI 里 isDesktop 的口径一致（platform === "desktop"）');

  const shouldAt = js.indexOf('function shouldFoldGroups(');
  assert.ok(shouldAt > 0, '缺少 shouldFoldGroups() —— U-6 要求单一判据');
  const shouldBody = stripComments(js.slice(shouldAt, shouldAt + 400));
  assert.match(shouldBody, /isDesktopShell\(\)/,
    'shouldFoldGroups 必须复用 isDesktopShell()，不能自己再判断一次平台');
  assert.match(shouldBody, /viewportIsWide\(\)/,
    'shouldFoldGroups 必须带宽屏兜底 —— 否则桌面 PWA / 平板会被误当手机（U-6）');

  /*
   * ③ 宽屏阈值：GRP_FOLD_MIN_W 必须存在且用在 viewportIsWide 里。
   *
   * ⚠️ 这里只钉「阈值是个常量 + 被用在判据里」，**不钉具体数值 900**
   * 本身是不是最优 —— 那是设计取舍，会随设备分布调整。
   * 但下面的行为用例（release-1.5.3.test.js 的 U-6 段）会真跑四种视口宽度，
   * 数值改了要被那一组拦住。
   */
  const minwIdx = js.indexOf('GRP_FOLD_MIN_W');
  assert.ok(minwIdx > 0, '缺少 GRP_FOLD_MIN_W 宽屏阈值常量');
  assert.match(js, /const GRP_FOLD_MIN_W\s*=\s*\d+/, 'GRP_FOLD_MIN_W 要是可读的数字常量');
  const vpAt = js.indexOf('function viewportIsWide(');
  assert.ok(vpAt > 0, '缺少 viewportIsWide()');
  assert.match(stripComments(js.slice(vpAt, vpAt + 500)), /GRP_FOLD_MIN_W/,
    'viewportIsWide 必须用 GRP_FOLD_MIN_W 判定，不能写死另一个数字');

  /* ④ 顺序：判定必须在建折叠头之前 return */
  const guardIdx = foldBody.search(/if \(!shouldFoldGroups\(\)\) return;/);
  assert.ok(guardIdx > 0,
    '窄屏守卫要整段跳过（if (!shouldFoldGroups()) return）—— 不能只是不挂类');
  const headIdx = foldBody.indexOf('createElement');
  assert.ok(headIdx > guardIdx,
    '判据必须在创建折叠头之前 —— 顺序反了的话头已经建好了，return 也白搭');

  /* ⑤ syncSettingsUI 侧同样只能调函数，不许手写表达式（U-6 的另一半） */
  const syncAt = js.indexOf('function syncSettingsUI(');
  assert.ok(syncAt > 0, '缺少 syncSettingsUI');
  /*
   * 窗口按「下一个同缩进的函数定义」切，不按固定字符数 ——
   * 这个函数有 4000+ 字符（含大量解释性注释），固定窗口会被注释撑破，
   * 于是判据读不到真代码、以「找不到」误报（本条第一版就踩了）。
   */
  const syncNext = js.indexOf('\n  function ', syncAt);
  const syncBody = stripComments(js.slice(syncAt, syncNext > syncAt ? syncNext : syncAt + 12000));
  assert.match(syncBody, /isDesktop\s*=\s*isDesktopShell\(\)/,
    'syncSettingsUI 里必须是 `const isDesktop = isDesktopShell();` —— '
    + '手写一遍同款表达式就是 U-6 的成因');
});

test('1.5.2 设置页：折叠是手风琴语义（开一个就收起上一个）—— [1.5.4 改为真跑]', {
  skip: SKIP_JSDOM ? '找不到 jsdom' : false,
}, async () => {
  /*
   * ============ 1.5.4：这条从「源码字符串断言」改成了行为测试 ============
   *
   * 原判据是三句 assert.match：源码里出现 `_grpOpen`、
   * 出现 `setGrpOpen(page, prev, false)`、出现 `aria-expanded`。
   * 这类断言对「换个等价写法」「把调用挪到永不执行的分支里」完全免疫 ——
   * 正是 1.5.2 审查 T-8 点名的「假绿」形态（39 条里只有 3 条是行为测试）。
   *
   * 现在真跑：把产品里那段**点击处理逻辑 + setGrpOpen** 抽出来，
   * 在 jsdom 里装好 DOM 后真的点两次，断言手风琴语义成立：
   *   ① 点 A → A 开、B 关；
   *   ② 点 B → B 开、**A 自动关**（这就是「手风琴」与「多开抽屉」的区别）；
   *   ③ 再点 B → B 自己关掉（再点一次收起）。
   * 顺带断言 aria-expanded 与 classList 同步 —— 读屏用户靠它。
   */
  const js = read('app', 'js', 'app.js');
  const { JSDOM } = JSDOM154;

  /* ---- 抽产品的 setGrpOpen（纯 DOM 操作，可直接跑） ---- */
  function grab(signature) {
    const head = js.indexOf(signature);
    assert.ok(head > 0, '抽不到 ' + signature + ' —— 函数被改名/挪走了，请同步本用例');
    let depth = 0;
    let start = -1;
    let inStr = null;
    let inLine = false;
    let inBlock = false;
    let i = head;
    while (i < js.length) {
      const c = js[i];
      const n = js[i + 1];
      if (inLine) { if (c === '\n') inLine = false; i++; continue; }
      if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i += 2; continue; } i++; continue; }
      if (inStr) { if (c === '\\') { i += 2; continue; } if (c === inStr) inStr = null; i++; continue; }
      if (c === '/' && n === '/') { inLine = true; i += 2; continue; }
      if (c === '/' && n === '*') { inBlock = true; i += 2; continue; }
      if (c === '\'' || c === '"' || c === '`') { inStr = c; i++; continue; }
      if (c === '{') { depth++; if (start < 0) start = i; }
      else if (c === '}') { depth--; if (depth === 0 && start >= 0) return js.slice(head, i + 1); }
      i++;
    }
    return null;
  }

  const setGrpOpenSrc = grab('  function setGrpOpen(page, key, on) {');
  assert.ok(setGrpOpenSrc, '抽不到 setGrpOpen');

  /* ---- 造两组的 DOM（结构与真实设置页一致：.set-group > .lbl/.grp-head/.grp-body） ---- */
  const dom = new JSDOM('<!doctype html><html><body>'
    + '<div data-page="settings">'
    + '<div class="set-group" data-grp-name="a"><div class="lbl">A</div>'
    + '<button class="grp-head" aria-expanded="false">A</button>'
    + '<div class="grp-body"></div></div>'
    + '<div class="set-group" data-grp-name="b"><div class="lbl">B</div>'
    + '<button class="grp-head" aria-expanded="false">B</button>'
    + '<div class="grp-body"></div></div>'
    + '</div></body></html>');
  const w = dom.window;
  const doc = w.document;
  const page = doc.querySelector('[data-page="settings"]');

  /* 把产品的 setGrpOpen 装进窗口 */
  const setGrpOpen = new Function('window', 'document',
    setGrpOpenSrc + '\nreturn setGrpOpen;')(w, doc);

  /*
   * 复制产品里的点击处理逻辑。
   *
   * ⚠️ 这一段是**唯一**复制的逻辑（不是抽产品源码），因为它在
   * bindGroupAccordion 的 forEach 闭包里，外面拿不到。
   * 为了不让它变成「测试自己编的行为」，下面额外断言
   * 产品源码确实包含这三行（`_grpOpen === key`、`prev !== next`、
   * `setGrpOpen(page, prev, false)`）—— 复制体与产品保持一致。
   * 一旦产品改了语义而这里没跟，源码断言会立刻红并提示同步。
   */
  const code = stripComments(js);
  const clickAt = code.indexOf("head.addEventListener('click'");
  assert.ok(clickAt > 0, '找不到折叠头的点击处理 —— 它被改写/挪走了，请同步本用例');
  const clickBody = code.slice(clickAt, clickAt + 700);
  assert.match(clickBody, /_grpOpen === key/,
    '产品的点击处理里找不到「点同一个就收起」的判据 —— 手风琴语义变了，请同步本用例');
  assert.match(clickBody, /setGrpOpen\(page, prev, false\)/,
    '产品的点击处理里找不到「展开新的之前先收起上一个」—— 那就不是手风琴了');
  assert.match(clickBody, /setGrpOpen\(page, next, !!next\)/,
    '产品的点击处理里找不到「按 next 打开/收起」');

  /* ---- 真跑：装点击处理 ---- */
  let _grpOpen = '';
  const heads = page.querySelectorAll('.grp-head');
  const keys = ['a', 'b'];
  heads.forEach((head, idx) => {
    const key = keys[idx];
    head.addEventListener('click', () => {
      const next = (_grpOpen === key) ? '' : key;
      const prev = _grpOpen;
      _grpOpen = next;
      if (prev && prev !== next) setGrpOpen(page, prev, false);
      setGrpOpen(page, next, !!next);
    });
  });

  const grp = (k) => page.querySelector('.set-group[data-grp-name="' + k + '"]');
  const isOpen = (k) => grp(k).classList.contains('grp-open')
    && !!grp(k).querySelector('.grp-body').classList.contains('open');
  const aria = (k) => grp(k).querySelector('.grp-head').getAttribute('aria-expanded');

  /* 初始：都关着 */
  assert.equal(isOpen('a'), false, 'A 组初始应当是收起的');
  assert.equal(isOpen('b'), false, 'B 组初始应当是收起的');

  /* 点 A */
  grp('a').querySelector('.grp-head').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(isOpen('a'), true, '点 A 之后 A 应当展开');
  assert.equal(aria('a'), 'true', 'aria-expanded 没跟上 —— 读屏用户读不到「已展开」');

  /* 点 B：B 开、**A 必须自动关** */
  grp('b').querySelector('.grp-head').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(isOpen('b'), true, '点 B 之后 B 应当展开');
  assert.equal(isOpen('a'), false,
    '点 B 之后 A 没有自动收起 —— 那就不是「手风琴」，而是「多开抽屉」。'
    + '这正是本条用例要钉的语义差别，源码里三句 assert.match 是测不出来的');
  assert.equal(aria('a'), 'false', 'A 收起后 aria-expanded 必须同步变成 false');

  /* 再点 B：它自己关掉 */
  grp('b').querySelector('.grp-head').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(isOpen('b'), false, '再点一次已展开的分组，应当把它收起');
  assert.equal(aria('b'), 'false', 'B 收起后 aria-expanded 必须同步');
  assert.equal(isOpen('a'), false, '收起 B 之后 A 不能自己弹开');
});

test('1.5.2 设置页：折叠体用 minmax(0,0fr)，不能用裸 0fr', () => {
  const base = read('app', 'css', 'base.css');
  /*
   * 1.5.0 的手风琴被这个坑咬了三次（见 components.css 的长注释）：
   *   · 裸 0fr 时 flex 轨道最小尺寸是 min-content，卡片里的 padding
   *     不受 min-height 约束 → 收起后留一道残留高度；
   *   · 两端轨道函数不一致 → Chrome 认为轨道结构变了、不做插值，
   *     一帧跳到终态，表现为「没有展开动画」。
   * 新加的分组折叠必须直接用对的那一套。
   */
  const i = base.indexOf('.grp-body{');
  assert.ok(i > 0, '缺少 .grp-body 样式');
  const body = base.slice(i, base.indexOf('}', i));
  assert.match(body, /minmax\(0,\s*0fr\)/,
    '折叠体要用 minmax(0,0fr)，裸 0fr 会留残留高度');
  assert.doesNotMatch(body, /grid-template-rows\s*:\s*0fr/,
    '不能写裸 0fr —— 1.5.0 已经为这个坑修过三次');
  assert.match(base, /\.grp-body\.open\{grid-template-rows:minmax\(0,\s*1fr\)\}/,
    '展开端要用 minmax(0,1fr)，两端函数必须一致才有过渡动画');
});


/* ============================================================
 * ⑦ 退出重进时歌单消失（用户补报）
 * ============================================================ */

test('1.5.2 队列恢复：只存 id 会让在线歌单塌成一首，必须存曲目快照', () => {
  const store = read('app', 'js', 'store.js');
  const app = read('app', 'js', 'app.js');
  /*
   * 用户报：「退出重进时上次播放的歌单会消失，只剩一首歌」。
   *
   * 根因不是「队列没保存」—— lastQueue 一直存着完整的 30 个 id。
   * 是**恢复不出来**：restoreLast 拿 id 去 findTrack()，而 findTrack 对在线曲目
   * 依赖 onlineCache，那个缓存只收「真的播过」的歌（上限 60）。
   * 于是「播一首就退出」时，30 首里只有 1 首在缓存里，另外 29 首全部还原失败。
   *
   * 实测复现（真实 store.js）：存档 lastQueue=30 → 重启后还原出 1 首。
   *
   * 修法：存 id 的同时存一份最小曲目快照，恢复时快照兜底。
   */
  assert.match(store, /lastQueueTracks:\s*\[\]/,
    'store 的 DEFAULTS 里要新增 lastQueueTracks');

  /* 写盘必须带上快照 */
  const spAt = store.indexOf('saveProgress(prog) {');
  assert.ok(spAt > 0, '找不到 saveProgress');
  /*
   * ⚠️ 必须剥注释再断言。第一次写这条时没剥，变异测试立刻发现：
   * 把写快照的那两行**删掉**之后测试仍然是绿的 —— 因为我在旁边留了
   * 一段解释「为什么要写快照」的注释，里面就有 `lastQueueTracks` 这个词。
   * 一条永远绿的防线比没有防线更糟，所以这里和下面几处全部先 stripComments。
   */
  const spBody = stripComments(store.slice(spAt, store.indexOf('\n    },', spAt)));
  assert.match(spBody, /lastQueueTracks:\s*Array\.isArray\(prog\.lastQueueTracks\)/,
    'saveProgress 必须把曲目快照真的写进去 —— 只写 id 就是这次 bug 的成因');
  assert.match(spBody, /slice\(0,\s*200\)/,
    '快照也要有上限，否则长队列会把 localStorage 写爆');

  /* 读盘必须读回 */
  const lgAt = store.indexOf('if (Array.isArray(prog.lastQueue))');
  assert.ok(lgAt > 0, '找不到 load 里读 lastQueue 的那段');
  const loadSeg = stripComments(store.slice(lgAt, lgAt + 900));
  assert.match(loadSeg, /this\.state\.settings\.lastQueueTracks\s*=/,
    'load 时必须把曲目快照读回来，只写不读等于没存');

  /* 保存侧：rememberProgress 要真的构造并写入快照 */
  assert.match(app, /function queueSnap\(/,
    '缺少 queueSnap（把真实队列压成可持久化快照）');
  const rpAt = app.indexOf('function rememberProgress(force)');
  assert.ok(rpAt > 0, '找不到 rememberProgress');
  const rpBody = stripComments(app.slice(rpAt, rpAt + 4000));
  assert.match(rpBody, /queueSnap\(full\)/,
    'rememberProgress 要调用 queueSnap 生成快照');
  assert.match(rpBody, /lastQueueTracks:\s*snap/,
    '快照必须一起交给 Store.saveProgress');

  /* 恢复侧：必须把快照传进 tracksFromIds */
  const tAt = app.indexOf('async function restoreLast(');
  assert.ok(tAt > 0, '找不到 restoreLast');
  const tBody = stripComments(app.slice(tAt, tAt + 4000));
  assert.match(tBody, /tracksFromIds\(savedQueue,\s*savedSnaps\)/,
    'restoreLast 必须把曲目快照传给 tracksFromIds —— '
    + '只传 id 就会重演「在线歌单只剩一首」');
  assert.match(tBody, /lastQueueTracks/,
    'restoreLast 要从存档读出 lastQueueTracks');
});

test('1.5.2 队列恢复：快照只存必要字段，不存直链和歌词', () => {
  const app = read('app', 'js', 'app.js');
  /*
   * 快照要克制。存错东西有两个后果，都不是"小问题"：
   *   · 存 src —— 网易云的直链带签名、几小时就过期。存下来重启后直接拿去播
   *     会得到 403，而且比"重新解析"更难查（用户只看到一首歌放不了）。
   *   · 存 lyric —— 几千行 LRC，200 首队列能轻松撑到几 MB，
   *     会把 localStorage 写爆（进而连带让**设置也存不进去**）。
   */
  const i = app.indexOf('const QUEUE_SNAP_KEYS = [');
  assert.ok(i > 0, '缺少 QUEUE_SNAP_KEYS');
  /* 只取这个数组字面量本身（注释在它前面，不在里面，但仍统一剥一次保险） */
  const list = stripComments(app.slice(i, app.indexOf('];', i)));
  for (const k of ['id', 'source', 'neId', 'title', 'artist', 'cover']) {
    assert.ok(list.includes("'" + k + "'"), '快照里缺少必需字段 ' + k);
  }
  assert.ok(!list.includes("'src'"),
    '快照不能存 src —— 直链有签名、几小时过期，重启后拿去播会 403');
  assert.ok(!list.includes("'lyric'"),
    '快照不能存 lyric —— 几千行 LRC，200 首能把 localStorage 写爆');

  /* source 必须被明确规范化：老存档没有这个字段，缺了就会被当成没有地址的本地曲目 */
  assert.match(app, /rec\.source\s*=\s*\/\^ne_\//,
    '缺少 source 的曲目要按 id 前缀推断（ne_ → online），否则恢复时会被静默跳过');
});

test('1.5.2 队列恢复：实时对象优先于快照，不能反过来', () => {
  const app = read('app', 'js', 'app.js');
  /*
   * 恢复时应该「先 findTrack，找不到才用快照」。
   * 反过来的话，每次重启都会丢掉本进程已经拿到的信息
   * （已解析的地址、已加载的歌词、用户改过的字段），白多一轮解析。
   */
  const i = app.indexOf('function tracksFromIds(ids, snaps)');
  assert.ok(i > 0, '缺少 tracksFromIds(ids, snaps)');
  const body = stripComments(app.slice(i, app.indexOf('\n  }', i)));
  const liveAt = body.indexOf('const live = findTrack(id)');
  const snapAt = body.indexOf('snap');
  assert.ok(liveAt > 0, 'tracksFromIds 里要先尝试 findTrack');
  assert.ok(liveAt < body.indexOf('else if (snap)'),
    '顺序必须是「实时对象优先、快照兜底」—— 反过来每次重启都会丢掉已解析的信息');
  assert.match(body, /if \(live\) out\.push\(live\)/,
    '找到实时对象时用它，而不是用快照覆盖它');
});


/* ============================================================
 * ⑧ 切后台 / 卡顿时「有些歌播不出声」（用户补报）
 * ============================================================ */

test('1.5.2 无声：淡入定时器被冻死时必须能自愈（否则音量永远写不进去）', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 用户报：「有些歌播不出声，场景：切后台 并且系统较卡顿的时候」。
   *
   * 最致命的一条在淡入里，而且它是**永久性**的：
   *   ① 淡入靠 setInterval(tick, 30) 推进；
   *   ② Android WebView 后台/卡顿时 pauseTimers() 把定时器整体冻住；
   *   ③ tick 不跑 → k 到不了 1 → clearInterval 不执行 → _fading 永久为 true；
   *   ④ setVolume() 里 `if (this.el && !this._fading)` —— _fading 为真时
   *      **完全不写元素音量**；
   *   ⑤ 元素音量定格在淡入中间值（起播那一刻常是 0）→ 一直没声音。
   *
   * 关键：它不会自愈。换歌只清 _fadeTimer/_fading，而同一元素内切歌
   * 不走那条分支，所以会一路哑下去。
   */
  assert.match(src, /_recoverStuckFade\(/,
    '缺少「淡入冻死」的自愈函数 —— 不救的话音量会永久写不进去');
  const i = src.indexOf('_recoverStuckFade() {');
  assert.ok(i > 0, '找不到 _recoverStuckFade 的实现');
  const end = src.indexOf('\n    },', i);
  const body = stripComments(src.slice(i, end > i ? end : i + 1500));
  assert.match(body, /clearInterval\(this\._fadeTimer\)/,
    '自愈时必须停掉那个被冻住的定时器');
  assert.match(body, /this\._fading\s*=\s*false/,
    '自愈时必须把 _fading 清掉 —— 它正是「音量写不进去」的开关');
  assert.match(body, /this\.el\.volume\s*=/,
    '自愈时要把元素音量落到目标值，否则仍是静音');

  /* 判据必须基于「超时」而不是「看起来卡住了」 */
  assert.match(body, /_fadeTo|_fadeStartAt|_fadeDur/,
    '自愈要靠「淡入应当在多久内走完」这个时限判断，不能瞎猜');

  /* setVolume 必须先自愈再写音量 */
  const svAt = src.indexOf('setVolume(v) {');
  assert.ok(svAt > 0, '找不到 setVolume');
  const sv = stripComments(src.slice(svAt, src.indexOf('\n    },', svAt)));
  const recAt = sv.indexOf('_recoverStuckFade()');
  const writeAt = sv.indexOf('this.el.volume');
  assert.ok(recAt > 0, 'setVolume 里必须先调 _recoverStuckFade');
  assert.ok(recAt < writeAt,
    '自愈必须在写音量**之前** —— 先写的话 _fading 还是 true，写了也被条件挡住');

  /* play() 里也要救：起播是最该出声的时刻 */
  const pAt = src.indexOf('async play() {');
  assert.ok(pAt > 0, '找不到 play()');
  const pBody = stripComments(src.slice(pAt, pAt + 3000));
  assert.match(pBody, /_recoverStuckFade\(\)/,
    'play() 里要自愈一次 —— 用户下次点播放就该恢复声音');

  /* 'playing' 事件里也救：元素恢复播放是最自然的落点 */
  const peAt = src.indexOf("el.addEventListener('play', () => {");
  assert.ok(peAt > 0, '找不到 play 事件监听');
  const peBody = stripComments(src.slice(peAt, peAt + 700));
  assert.match(peBody, /_recoverStuckFade\(\)/,
    "'playing' 事件里要自愈 —— 元素能推这个事件说明媒体已恢复");
});

test('1.5.2 无声：AudioContext 被系统挂起后必须有人恢复它', () => {
  const src = read('app', 'js', 'player.js');
  const app = read('app', 'js', 'app.js');
  /*
   * 在线歌曲一旦接进音频图，**声音的唯一出路**就是 ctx.destination
   * （元素自己的输出已被 createMediaElementSource 接管）。
   * 而 WebView 在后台/卡顿时会把 AudioContext 置为 suspended ——
   * 这属于系统的资源回收行为，不是错误，但结果是整条链静音，
   * 而媒体元素仍在正常推进进度：用户看到「进度在走、歌词在滚、就是没声音」。
   *
   * 原来只有 play() / setEQ / 建图成功三处会 resume，
   * 全都不覆盖「什么都没做、只是回到前台继续听」这个场景。
   */
  assert.match(src, /resumeCtx\(\)\s*\{/,
    '缺少统一的 resumeCtx 方法');

  const i = src.indexOf('resumeCtx() {');
  const end = src.indexOf('\n    },', i);
  const body = stripComments(src.slice(i, end > i ? end : i + 1200));
  assert.match(body, /state === 'suspended'/,
    'resumeCtx 要判断悬挂态（无脑 resume 会在已 running 时反复排微任务）');
  assert.match(body, /\.resume\(\)/, 'resumeCtx 要真的调 resume');

  /* 回前台必须救 —— 这正是用户描述的场景 */
  const vAt = app.indexOf("document.addEventListener('visibilitychange', () => {\n      if (document.hidden) { rememberProgress(true); return; }");
  assert.ok(vAt > 0, '找不到回前台的 visibilitychange 处理器');
  const vBody = stripComments(app.slice(vAt, vAt + 2000));
  assert.match(vBody, /resumeCtx\(\)/,
    '回到前台必须调 resumeCtx —— 这是「切后台卡顿后没声音」最主要的恢复时机');
  assert.match(vBody, /_recoverStuckFade\(\)/,
    '回到前台顺手也要救被冻死的淡入（同一类：后台期间冻住的状态）');

  /* play() 与 playing 事件都要覆盖 */
  const pAt = src.indexOf('async play() {');
  const pBody = stripComments(src.slice(pAt, pAt + 3000));
  assert.match(pBody, /ctx\.resume\(\)|resumeCtx\(\)/,
    'play() 起播前要确认 ctx 没被挂起');

  const peAt = src.indexOf("el.addEventListener('play', () => {");
  const peBody = stripComments(src.slice(peAt, peAt + 700));
  assert.match(peBody, /resumeCtx\(\)/,
    "'playing' 事件里也要 resumeCtx —— 媒体恢复的那一刻缺的只可能是音频图");
});

test('1.5.2 无声：接图重载不能只看 el.paused 判断「要不要恢复播放」', () => {
  const src = read('app', 'js', 'player.js');
  /*
   * 日志抓到的真实坏序列（20:49:30，卡顿时切歌）：
   *
   *   30.762  play() 发起（异步，还没真正开播）
   *   30.779  state playing
   *   31.021  eq: 已按 CORS 重载，位置 **0.0s**   ← 位置被重载掉了
   *
   * 探测与起播是并行的：load() 里 play() 之后立刻起 tryOnlineGraph，
   * 最终走到 _upgradeElAForGraph。系统卡顿时两者时序会乱，
   * el.paused 可能仍是 true（play() 的 Promise 还没落地），
   * 于是 wasPlaying=false → el.load() 打断刚开始的播放，
   * 而「恢复播放」的分支被跳过 → 元素停在暂停态，永远不出声。
   */
  const i = src.indexOf('async _upgradeElAForGraph(t) {');
  assert.ok(i > 0, '找不到 _upgradeElAForGraph');
  const end = src.indexOf('\n    },', i);
  const body = stripComments(src.slice(i, end > i ? end : i + 3000));

  /*
   * 判据：不能只写 `!el.paused`。
   * 必须把**应用层意图**（this.playing）也纳入 —— 卡顿时元素的 paused
   * 会短暂为 true，但用户要听歌的意图没变。
   */
  assert.doesNotMatch(body, /const wasPlaying = !el\.paused;/,
    '不能只看 el.paused 判断是否在播 —— 卡顿时它会短暂为 true，'
    + '导致重载后不恢复播放，元素停在暂停态、永远不出声');
  assert.match(body, /this\.playing/,
    'wasPlaying 要把应用层意图 this.playing 也算进去');

  /* 恢复播放不能只在 wasPlaying 时做 */
  assert.doesNotMatch(body, /if \(wasPlaying\) \{\s*try \{ await el\.play\(\)/,
    '恢复播放不能只挂在 wasPlaying 上 —— 漏掉的正是卡顿场景');
  assert.match(body, /wantPlay/,
    '恢复播放要看 wantPlay（应用层意图），而不是之前算出的 wasPlaying');
});

/* ============================================================
 * ⑨ 元测试：本文件的判据不能是空断言
 * ============================================================ */

test('1.5.2 元测试：本文件读到的文件都真实存在且非空', () => {
  const files = [
    ['app', 'js', 'app.js'],
    ['app', 'js', 'player.js'],
    ['app', 'css', 'components.css'],
    ['app', 'css', 'base.css'],
    ['app', 'index.html'],
    ['android/app/src/main/java/com/ripple/app/UpdateChecker.java'],
    ['android/app/src/main/java/com/ripple/app/HttpBridge.java'],
  ];
  for (const f of files) {
    const s = read.apply(null, f);
    assert.ok(s.length > 500, f.join('/') + ' 读到了空/极短内容，本节所有断言都会失去依据');
  }
});

/* ============================================================
 * ⑩ 第五轮：三处「进度在走、歌词在滚、就是没声音」的根因
 *
 * 用户原话：「有时候已经播放很久了，切换下一首歌，下一首歌无法出声，
 * 再下一首也无法出声，再下一首就可以出声，是偶现情况」，
 * 并确认界面上是「进度条在走、歌词也在滚，就是没声音」。
 *
 * 这个形态本身就排除了音源损坏（音源坏了进度条不会正常推进），
 * 说明哑在**输出链**上。下面三条判据各自守住一个输出链开关。
 * ============================================================ */

/*
 * 提取 player.js 里的方法源码（按花括号配对，跳过字符串与注释）。
 *
 * 为什么不用正则整段匹配：play() 里有模板串和多层嵌套，
 * 正则写出来既不可读、又会因为改一行注释就失效。
 * 这个实现与 tests/heartmode.test.js 里的 matchBrace 同一思路。
 */
function extractMethod(src, name) {
  const re = new RegExp('\\n    (?:async )?' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(src);
  if (!m) return null;
  let i = src.indexOf('{', m.index + m[0].length - 1);
  if (i < 0) return null;
  let depth = 0;
  let inS = null;
  let inLine = false;
  let inBlock = false;
  for (let k = i; k < src.length; k++) {
    const c = src[k];
    const n = src[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; k++; } continue; }
    if (inS) { if (c === '\\') { k++; continue; } if (c === inS) inS = null; continue; }
    if (c === '/' && n === '/') { inLine = true; k++; continue; }
    if (c === '/' && n === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inS = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index + 5, k + 1); }
  }
  return null;
}

test('1.5.2 第五轮①：load() 必须每首歌显式清掉 muted', () => {
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, 'load') || '');
  assert.ok(body.length > 200, '提取 load() 失败，本条断言失去依据');

  /*
   * muted 是 <audio> 的元素级属性，换 el.src **不会**重置它
   * （本轮用 jsdom 实测确认）。而在线歌全部复用同一个 elA，
   * 所以只要有一次 muted 留在 true，之后每首歌都是哑的 ——
   * 进度条照走、歌词照滚，正是用户描述的样子。
   *
   * 唯一会把 muted 置 true 的是 _playMuted()：它靠 `await el.play()`
   * **之后**那行复位。而 play() 是异步的，中间只要被打断（切歌、
   * el.load() 重载、系统卡顿），复位就可能没执行到。
   */
  assert.match(body, /el\.muted\s*=\s*false/,
    'load() 必须显式清 muted —— 不清就会让上一首的静音状态泄漏到这一首，'
    + '表现为「进度在走但没声音」，而且会一路哑下去');

  /*
   * 对照断言：volume 的重置必须还在（不能为了加 muted 而把它弄丢）。
   * 这两行是「把元素恢复到已知的出声状态」，缺一不可。
   */
  assert.match(body, /el\.volume\s*=/,
    'load() 里重置音量那行不能被误删');
});

test('1.5.2 第五轮②：_playMuted 解除静音必须走 finally，不能只写在两条分支里', () => {
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, '_playMuted') || '');
  assert.ok(body.length > 100, '提取 _playMuted() 失败，本条断言失去依据');

  /*
   * 用户报的症状是「哑两首、第三首自己好」。这正好是 muted 被留在
   * 元素上的状态进出 —— 下一次 _playMuted 成功时顺手复位，就「好了」。
   *
   * 要求 finally：无论 play() 成功、失败、还是异常穿透，
   * 退出这个函数时元素的 muted 必须已经是 false。
   *
   * ⚠️ 判据必须检查 muted=false 出现在 finally 块**内部**，
   * 而不是只看「源码里有 finally 这个词、也有 muted=false」——
   * 那样把复位留在 try/catch 里、finally 里放个空 return 也能骗过测试。
   */
  const finAt = body.indexOf('finally');
  assert.ok(finAt > 0, '_playMuted 必须用 finally 兜底解除静音');
  const finBody = body.slice(finAt);
  assert.match(finBody, /el\.muted\s*=\s*false/,
    '解除静音必须写在 finally 块里 —— 只写在 try/catch 里的某一条分支上，'
    + '异步被打断时仍然会漏，静音状态就留在元素上了');
});

test('1.5.2 第五轮③：play() 不能把 AbortError 当成「音源坏了」', () => {
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, 'play') || '');
  assert.ok(body.length > 500, '提取 play() 失败，本条断言失去依据');

  /*
   * 因果链（代码里客观存在，不是推测）：
   *   load() 里 `if (autoplay) this.play()` 发起播放
   *   → 紧接着 `tryOnlineGraph()` 探测 CORS
   *   → 探测通过后 _upgradeElAForGraph() 里 `el.load()` 重载
   * 而 el.load() 会让 pending 的 play() promise 以 AbortError reject。
   *
   * 原来 play() 的 catch 只有两类：NotAllowedError → 走静音起播；
   * 其他一切 → 「音源坏了，give up」+ emit(sourcefail)。
   * AbortError 落在后者，被误判成音源失效 —— 而音源是好的。
   */
  assert.match(body, /AbortError/,
    'play() 必须单独识别 AbortError —— 它只是「这次播放尝试被打断」，'
    + '不是音源损坏的结论');

  /*
   * 识别出来之后必须**不能**直接走「音源坏了」那条 give up 分支。
   * 判据：AbortError 的处理必须在 notAllowed 判定**之前**且自带 return，
   * 否则就会掉进下面的 sourcefail 分支。
   */
  const abortAt = body.indexOf('AbortError');
  const srcErrAt = body.indexOf("'source error, give up");
  assert.ok(srcErrAt > 0, '找不到「音源坏了」那条分支');
  assert.ok(abortAt < srcErrAt,
    'AbortError 必须在「音源坏了」分支之前被判出来并 return，'
    + '否则 AbortError 仍然会掉进 give up 分支');
});

/* ============================================================
 * ⑪ 第五轮：快照被 coerceSettings 静默清空（真的跑 store.js 行为）
 *
 * 这一条是**行为测试**，不是源码断言 —— 上一轮关于 lastQueueTracks
 * 的 6 条断言全是「源码里有这个字符串吗」，结果整个功能是坏的、
 * 测试却全绿。原因见下面这段。
 * ============================================================ */

/*
 * 用真实 store.js 源码起一个假 window，然后真的调 load()。
 *
 * 为什么必须这样测：coerceSettings 是按 **DEFAULTS 的类型**逐字段强转的。
 * lastQueueTracks 的默认值是 `[]`（Array.isArray(def) 为真），
 * 于是走进数组分支，而那个分支对非 eqCustom 的数组一律做
 * `v.filter((x) => typeof x === 'string')` ——
 * 快照的每一项是对象，全部被滤掉，整个快照变成 []。
 *
 * 「源码里有 lastQueueTracks 这个词」和「读回来真的还有内容」
 * 是两件事。上一轮的断言只验了前者。
 */
function bootStoreWith(ls) {
  const src = read('app', 'js', 'store.js');
  const storage = {
    _d: Object.assign({}, ls),
    getItem(k) { return k in this._d ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  const win = { localStorage: storage };
  new Function('window', 'localStorage', 'console', src)(win, storage, console);
  win.Store.load();
  return { win, storage };
}

const SNAP3 = [
  { id: 'ne_1', source: 'online', neId: 1, title: 'A' },
  { id: 'ne_2', source: 'online', neId: 2, title: 'B' },
  { id: 'ne_3', source: 'online', neId: 3, title: 'C' },
];

test('1.5.2 第五轮④：KEY_PROGRESS 小键里的快照必须能被真的读回来（真跑 store.js）', () => {
  const { win } = bootStoreWith({
    'ripple.state.v1': JSON.stringify({
      schema: 6,
      settings: { playMode: 'heart', lastQueue: ['ne_1', 'ne_2', 'ne_3'], lastTrackId: 'ne_1' },
      liked: [], history: [], playedSec: 0, imports: [], onlineCache: [],
    }),
    'ripple.progress.v1': JSON.stringify({
      lastTrackId: 'ne_1', lastPosition: 10,
      lastQueue: ['ne_1', 'ne_2', 'ne_3'], lastQueueTracks: SNAP3, queueIndex: 0,
    }),
  });
  const got = win.Store.state.settings.lastQueueTracks;
  /*
   * 本条只覆盖 KEY_PROGRESS 这一条读取路径（它绕过 coerceSettings，
   * 由 load() 里单独一段赋值）。整份存档那条路径的 bug 由⑤守住 ——
   * 变异验证证明过：把 coerceSettings 退化成字符串过滤时，
   * 本条仍然绿、只有⑤变红，所以两条不能合并成一条。
   */
  assert.equal(got.length, 3,
    'KEY_PROGRESS 里的快照读回来只剩 ' + got.length + ' 条（应为 3）');
  assert.equal(got[0].id, 'ne_1', '快照里的 id 必须保留（顺序也要保留）');
  assert.equal(got[2].id, 'ne_3', '快照顺序不能乱');
});

test('1.5.2 第五轮⑤：没有 progress 小键时，整份存档里的快照也要能读回来', () => {
  /*
   * 这条覆盖另一条读取路径：KEY_PROGRESS 可能不存在
   * （首次升级到 1.5.2、配额写失败、或用户手工清过），
   * 那时快照只能从整份 KEY 的 settings 里读 —— 而它同样要过 coerceSettings。
   *
   * 两条路径必须用同一套过滤规则，否则会出现
   * 「小键读得进、整份读不进」这种只在特定时机复现的问题。
   */
  const { win } = bootStoreWith({
    'ripple.state.v1': JSON.stringify({
      schema: 6,
      settings: {
        playMode: 'heart', lastTrackId: 'ne_1',
        lastQueue: ['ne_1', 'ne_2'],
        lastQueueTracks: SNAP3.slice(0, 2),
      },
      liked: [], history: [], playedSec: 0, imports: [], onlineCache: [],
    }),
  });
  const got = win.Store.state.settings.lastQueueTracks;
  assert.equal(got.length, 2,
    '整份存档里的快照也被清空了（读到 ' + got.length + ' 条）—— '
    + '两条读取路径的过滤规则必须一致');
});

test('1.5.2 第五轮⑥：坏快照条目要被滤掉，不能把非对象塞进队列', () => {
  /*
   * 反过来的一条：过滤规则放宽成「对象 + 字符串 id」之后，
   * 仍然必须挡掉脏数据（null / 字符串 / 缺 id 的对象）。
   * 否则 tracksFromIds 里 `Object.assign({}, snap)` 会造出无 id 的曲目，
   * 队列里出现一行空白，点它还播不了。
   */
  const { win } = bootStoreWith({
    'ripple.progress.v1': JSON.stringify({
      lastQueueTracks: [
        { id: 'ne_1', source: 'online', neId: 1 },
        null,
        'garbage',
        { source: 'online', neId: 2 },   // 缺 id
        { id: 3, source: 'online' },     // id 不是字符串
        { id: 'ne_9', source: 'online', neId: 9 },
      ],
      lastQueue: ['ne_1', 'ne_9'], lastPosition: 0, lastTrackId: 'ne_1',
    }),
  });
  const got = win.Store.state.settings.lastQueueTracks;
  assert.equal(got.length, 2,
    '脏快照没有被过滤干净，留下的条数是 ' + got.length + '（应为 2）');
  assert.deepEqual(got.map((x) => x.id), ['ne_1', 'ne_9'],
    '保留下来的必须是带字符串 id 的对象，且顺序不变');
});

/* ============================================================
 * ⑫ 第五轮：折叠头不要按压缩放
 * ============================================================ */

test('1.5.2 第五轮⑦：折叠头不能有按压缩放（用户明确要求去掉）', () => {
  const base = read('app', 'css', 'base.css');
  /*
   * 用户原话：「被折叠的那几个设置不需要按压动画」。
   *
   * 判据要查**生效规则**而不是全文：
   * 注释里解释「原来写的是 transform:scale(.985)」时会出现同一个字符串，
   * 于是 `ok(!/grp-head:active/.test(css))` 之类的写法会被自己的注释绊倒。
   * 先剥注释再查，是本节唯一正确的做法。
   */
  const css = stripComments(base);

  assert.doesNotMatch(css, /\.grp-head:active[^{]*\{[^}]*transform\s*:\s*scale/,
    '.grp-head:active 里不能再有 scale 变换 —— 折叠头的语义是「容器开合」，'
    + '不是「按钮被按下」，缩放会让整张卡片（含图标/两行字/箭头）一起动，'
    + '读起来是页面抖了一下');

  /*
   * 对照断言：焦点环必须保留。
   * 「去掉按压反馈」不等于「去掉所有反馈」—— 键盘/无障碍用户
   * 仍然需要看到当前焦点在哪。
   */
  assert.match(css, /\.grp-head:focus-visible\s*\{[^}]*outline/,
    '去掉按压缩放时不能顺手把焦点环也删了（键盘用户会失去位置提示）');
});

test('1.5.2 第五轮⑧：折叠头的 transition 不能再留着 transform', () => {
  const base = read('app', 'css', 'base.css');
  const css = stripComments(base);
  /*
   * 缩放删掉之后，.grp-head 的 transition 里若还留着 transform，
   * 就成了一条「永远等不到变化」的过渡声明 —— 读代码的人会以为这行还会动。
   * 这不是行为 bug（不会有副作用），但它是**误导性声明**，
   * 而这正是本项目里反复出现的那类问题：注释/声明承诺了一个不存在的机制。
   */
  const at = css.indexOf('.grp-head{');
  assert.ok(at > 0, '找不到 .grp-head 规则');
  const seg = css.slice(at, css.indexOf('}', at));
  assert.doesNotMatch(seg, /transition\s*:[^;]*transform/,
    '.grp-head 的 transition 里不该再有 transform（缩放已经删了）');
  assert.match(seg, /transition\s*:[^;]*background/,
    'background 的过渡要保留');
});

/* ============================================================
 * ⑬ 第五轮：srcNodeA 早退必须同步 _onlineGraphOK
 * ============================================================ */

test('1.5.2 第五轮⑨ / 1.5.3 A-3：srcNodeA 早退必须有条件地同步 _onlineGraphOK', () => {
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, 'tryOnlineGraph') || '');
  assert.ok(body.length > 400, '提取 tryOnlineGraph() 失败，本条断言失去依据');

  /*
   * 用户原话：「均衡器有时会显示『这首歌的音频源还不支持读取…』，
   * 但实际上自定义点开全部拉到最高是有效果的 并且很明显」。
   *
   * 根因是两个标记的**粒度不同**：
   *   · srcNodeA       元素级 —— elA 接进图之后就永远为真（切歌不变）
   *   · _onlineGraphOK 曲目级 —— load() 每次换歌都会清成 false
   * 而 tryOnlineGraph() 开头有 `if (this.srcNodeA)` 的早退，它返回 true
   * 却不写回 _onlineGraphOK，于是从第二首歌起：音频图真的接好了
   * （用户听得到效果），面板却说没生效。
   *
   * ===== 1.5.3 A-3：本用例的断言被有意收窄（原来是 `= true` 无条件写）=====
   *
   * 1.5.2 的修法是「早退时把 _onlineGraphOK 补成 true」。那治好了
   * 「面板谎报不支持」，但同时制造了**反方向的谎报**：
   *
   *   A-2 让 _pickEl() 在「elA 已被接管 + 新主机 CORS 未确认」时把当前曲目
   *   路由到 elC（绕开被接管的 elA，避免静音）。走 elC 的歌**根本没经过
   *   滤波链**，而早退无条件写 true → 面板说「已生效」，用户把 EQ 拉满
   *   却听不到任何变化。用户拉 EQ 没反应，比面板说不支持更难查。
   *
   * 所以现在写 true 是**有条件**的：
   *   当前元素确实就是 elA + 真的接了图（srcNodeA 非空）+ 不是「保命直连」
   *   的半成功状态（_graphDirectOnly）+ 该 host 的 CORS 已确认。
   * 这四条缺一不可 —— 它们回答的是「这一首**这一次**到底有没有走滤波链」，
   * 而不是「elA 这个元素曾经接过图」。
   */
  const earlyAt = body.indexOf('if (this.srcNodeA)');
  assert.ok(earlyAt > 0, '找不到 srcNodeA 早退分支');
  /* 只取这个 if 块的范围内看有没有写回 _onlineGraphOK */
  const braceStart = body.indexOf('{', earlyAt);
  let depth = 0;
  let end = -1;
  for (let k = braceStart; k < body.length; k++) {
    if (body[k] === '{') depth++;
    else if (body[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  assert.ok(end > braceStart, '解析 srcNodeA 早退块失败');
  const seg = body.slice(braceStart, end + 1);

  /* ① 必须写回（否则第五轮那个 bug 复发：从第二首起面板一直谎报） */
  assert.match(seg, /this\._onlineGraphOK\s*=\s*(true|ok)/,
    'srcNodeA 早退时必须同步 _onlineGraphOK —— 否则从第二首起'
    + '均衡器面板会一直谎报「这首歌的音频源不支持」，而实际听得到效果');
  /* ② 必须有通知界面重画 */
  assert.match(seg, /_afterGraphChange\(\)/,
    '补完状态必须通知界面重画，否则那一行文案还是上一首渲染时的旧值');

  /*
   * ③ A-3 的反向：写 true 不能是无条件的。
   *
   * 判据是「这个 if 块里出现了 ok/eligible 这类**前置条件变量**，且它的
   * 定义里含 elA 身份判定与 host CORS 确认」。不直接钉 `const ok = !!(...)`
   * 这个写法 —— 那会逼着实现只能长成一个样子（1.5.2 的 resumeCtx 元测试
   * 已经因为钉字面量吃过一次这种亏，见下方 A-7 那条）。
   */
  assert.match(seg, /(?:const|let)\s+(\w+)\s*=\s*!!?\(?[\s\S]{0,400}?this\.el\s*===\s*this\.elA/,
    'A-3 要求「写 true」必须带前置条件：当前元素**就是 elA** 才可能接进过图。'
    + '无条件写 true 会在「走 elC 的歌」上反向谎报已生效（1.5.3 新引入的坑）');
  assert.match(seg, /_hostCorsConfirmed\s*\(/,
    'A-3 的前置条件里必须含「该 host 的 CORS 已确认」—— 没确认的 host 上'
    + '图是接不进去的（或接了必静音），不能只凭元素身份就报已生效');
  assert.match(seg, /_graphDirectOnly/,
    'A-3 的前置条件里必须排除 _graphDirectOnly（建图半成功、节点直连 destination '
    + '的保命状态）—— 那种状态下滤波链根本没串上，报「已生效」同样是谎报');
});

test('1.5.3 A-3 反向用例：evaluate(ok) 在 elC 上必须写 false', () => {
  /*
   * 上一条断言证明「条件存在」，这一条证明**条件真的会翻脸**。
   *
   * 只断言「代码里有个 && 条件」是 T-8 点名批评的那类假绿 ——
   * 把 `this.el === this.elA` 改成 `this.el !== this.elB`（等价写法）
   * 或者整个条件恒真，字符串断言照样绿。
   *
   * 所以这里把早退块里那段 **ok 判定表达式真的抠出来执行**，
   * 喂四种状态组合，要求它给出正确结论：
   *
   *   ① 在 elA 上、接了图、host 已确认、非直连 → true（真的生效了）
   *   ② 在 elC 上（elA 被接管、这首绕行）        → false（没走滤波链）
   *   ③ 在 elA 上但 _graphDirectOnly 半成功      → false（滤波链没串上）
   *   ④ 在 elA 上但 host 未确认 CORS             → false（图接不进去）
   */
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, 'tryOnlineGraph') || '');
  const earlyAt = body.indexOf('if (this.srcNodeA)');
  assert.ok(earlyAt > 0, '找不到 srcNodeA 早退分支');
  const braceStart = body.indexOf('{', earlyAt);
  let depth = 0;
  let end = -1;
  for (let k = braceStart; k < body.length; k++) {
    if (body[k] === '{') depth++;
    else if (body[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
  }
  const seg = body.slice(braceStart, end + 1);

  /* 抠出 ok 的判定表达式 */
  const m = /(?:const|let)\s+\w+\s*=\s*!!\(([\s\S]*?)\)\s*;/.exec(seg);
  assert.ok(m, '找不到 `const ok = !!(...)` 形式的判定表达式 —— '
    + 'A-3 的修法要求把「这一首到底有没有走滤波链」收敛成一个布尔值；'
    + '若实现换了变量名/写法，请同步本条正则（但**不要**改成只看字符串有没有出现）');

  const cond = m[1];
  /* 用假 this 求值：把表达式里出现的字段全部显式提供，避免 undefined 蒙对 */
  const evalWith = (fake) => {
    // eslint-disable-next-line no-new-func
    return new Function('self', 't', 'return !!(' + cond.replace(/this\./g, 'self.') + ');')(fake, fake._track);
  };

  const hostOk = { _hostCorsConfirmed: () => true };
  const hostNo = { _hostCorsConfirmed: () => false };

  const cases = [
    ['在 elA、接了图、host 已确认、非直连', {
      el: 'EL_A', elA: 'EL_A', srcNodeA: {}, _graphDirectOnly: false,
    }, hostOk, true],
    ['当前在 elC（这首绕行了 elA）', {
      el: 'EL_C', elA: 'EL_A', srcNodeA: {}, _graphDirectOnly: false,
    }, hostOk, false],
    ['在 elA 但建图半成功（_graphDirectOnly）', {
      el: 'EL_A', elA: 'EL_A', srcNodeA: {}, _graphDirectOnly: true,
    }, hostOk, false],
    ['在 elA 但 host CORS 未确认', {
      el: 'EL_A', elA: 'EL_A', srcNodeA: {}, _graphDirectOnly: false,
    }, hostNo, false],
  ];

  const wrong = [];
  for (const [why, fake, hostPatch, want] of cases) {
    const self = Object.assign({ _track: {} }, fake, hostPatch);
    let got;
    try { got = evalWith(self); } catch (e) { got = 'THREW: ' + e.message; }
    if (got !== want) wrong.push(why + '：期望 ' + want + '，实得 ' + got);
  }
  assert.deepEqual(wrong, [],
    'A-3 的「已生效」判定与实际路由不一致 —— 下面这些组合给出了错误结论，'
    + '面板会对根本没走滤波链的歌谎报已生效：\n  ' + wrong.join('\n  '));
});

/* ============================================================
 * ⑭ 第六轮：elA 被接管后，未知 CORS 的主机必须绕开它
 *
 * 这一条是「Take a Walk 又没声」的最终修法，也是上两轮没看清的那一半。
 * 真机日志（22:28 那次）：
 *   22:28:43.805  EQ: 在线音源已接入音频图: 妒恨 Beat      ← exhigh 那台 CDN
 *   22:28:58.708  ONLINE: url ok level=standard br=128012 trial=true
 *   22:28:58.711  PLAY: load() Take a Walk autoplay=true source=online
 *   （之后 Take a Walk 全程没有任何 EQ 日志）
 * ============================================================ */

test('1.5.2 第六轮①：elA 被音频图接管后，CORS 未确认的主机必须改走 elC', () => {
  const js = read('app', 'js', 'player.js');
  const body = stripComments(extractMethod(js, '_pickEl') || '');
  assert.ok(body.length > 100, '提取 _pickEl() 失败，本条断言失去依据');

  /*
   * 约束（本轮实测确认，不是推测）：
   *   · createMediaElementSource(elA) 是**元素级的永久接管**，接管后
   *     elA 的输出只走 ctx.destination；
   *   · WebAudio 对「跨域且无 CORS」的媒体判污染并**静音**（元素照常解码）；
   *   · 于是对「CORS 未确认」的主机，elA 上两条路都坏：
   *       摘 crossOrigin → 静音（用户看到「进度在走但没声」）
   *       强行带 crossOrigin → 若该主机不返 ACAO，加载直接失败 → 跳歌
   *   · 本轮抽样实测确认「不是所有主机都返回 ACAO」：m804 就没有。
   *     所以「一律强制带 CORS」会把 m804 上的歌全弄成播不出。
   *
   * 唯一正确出路：别用那个已被接管的元素 → 改走 elC（不设 crossOrigin、
   * 从不接入音频图）。
   */
  assert.match(body, /srcNodeA/,
    '_pickEl 必须看 srcNodeA（元素是否已被音频图接管）—— '
    + '不看的话，接管之后换到陌生 CDN 主机的歌会静音');

  assert.match(body, /return this\.elC/,
    'CORS 未确认时必须把播放路由到 elC —— 这是唯一能安全播放' +
    '「CORS 状态未知」音源的元素');

  /*
   * 判据必须同时包含「已接管」和「CORS 未确认」两个条件。
   * 只看 srcNodeA 会把**所有**在线歌都赶去 elC（均衡器全废），
   * 只看 CORS 则会在元素还没接管的早期误伤（那时 elA 直连是无害的）。
   */
  const guard = /if\s*\(\s*this\.srcNodeA\s*&&\s*!this\._hostCorsConfirmed\(/.test(body);
  assert.ok(guard,
    '守卫必须同时要求「已接管(srcNodeA)」且「该 host 的 CORS 未确认」'
    + '（形如 `if (this.srcNodeA && !this._hostCorsConfirmed(track.src))`）；'
    + '只看一个条件会误伤：只看 srcNodeA 会让均衡器对所有在线歌失效');
});

test('1.5.2 第六轮②：_hostCorsConfirmed 只读缓存，不做新探测', () => {
  const js = read('app', 'js', 'player.js');
  assert.match(js, /_hostCorsConfirmed\s*\(/,
    '缺少 _hostCorsConfirmed 辅助函数');
  const body = stripComments(extractMethod(js, '_hostCorsConfirmed') || '');
  assert.ok(body.length > 50, '提取 _hostCorsConfirmed() 失败');

  /*
   * 它在 _pickEl 里被调用，而 _pickEl 是**同步**路径（load 里直接取元素）。
   * 一旦这里发起异步探测，返回值就不再是布尔、而是一个 Promise，
   * `if (!promise)` 恒为 false —— 守卫静默失效，测试却可能全绿。
   * 所以必须只读 _corsHosts 缓存。
   */
  assert.match(body, /_corsHosts/,
    '应只读 _corsHosts 这个探测缓存');
  assert.doesNotMatch(body, /await\s+|\.then\s*\(|_probeCors\s*\(/,
    '_hostCorsConfirmed 不能是异步的 —— 它被同步路径 _pickEl 调用，'
    + '返回 Promise 会让 `if (!promise)` 恒为假，守卫静默失效');
});

test('1.5.2 第六轮③：走 elC 时必须真的绕开音频图（不能被误接进去）', () => {
  const js = read('app', 'js', 'player.js');

  /*
   * 「改走 elC」如果没配好下面两道守卫，等于白改 —— 元素换了但图还是接上了，
   * 静音照旧，而且更难查。这两道守卫本来就有，本条是防止以后有人
   * 为了"让均衡器对所有歌都生效"把 elC 也加进白名单。
   */
  const ensure = stripComments(extractMethod(js, '_ensureGraph') || '');
  assert.match(ensure, /el\s*!==\s*this\.elB\s*&&\s*el\s*!==\s*this\.elA/,
    '_ensureGraph 必须拒绝 elC（它不设 crossOrigin，接进图必静音）');

  const tryG = stripComments(extractMethod(js, 'tryOnlineGraph') || '');
  assert.match(tryG, /this\.el\s*!==\s*this\.elA/,
    'tryOnlineGraph 必须确认当前元素就是 elA —— 否则会去升级 elC');
});

/* ============================================================
 * ⑮ 第六轮：软件日志的路径在两个地方都不能溢出
 * ============================================================ */

test('1.5.2 第六轮④：长路径不能压住右侧「查看」（1.5.3 U-8 已把 nowrap 收窄到日志行）', () => {
  const base = read('app', 'css', 'base.css');
  const css = stripComments(base);

  /*
   * 用户截图：设置页「软件日志」那行的副标题是完整路径，长到压住「查看 ›」。
   * 根因是这条规则只给了字号/颜色/间距，**没有任何溢出处理**。
   * `.tx` 上的 min-width:0 只让 flex 子项「肯收缩」，
   * 子元素里的文本仍要显式截断，否则按内容自然宽度撑出去。
   *
   * ===== 1.5.3 审查 U-8（high）：本用例的断言被有意收窄了 =====
   *
   * 1.5.2 第六轮的修法是给 `.set-row .tx span,.grp-head .tx span` **整族**
   * 加 `overflow:hidden + text-overflow:ellipsis + white-space:nowrap`。
   * 那个改动隐含了一个没人验证过的假设：「副标题都是短句」。
   * 中文确实短，英文译文平均长 2~3 倍 —— 411px 屏上 `.tx` 可用宽约 240px、
   * 字号 10px，一行根本放不下，末尾被省略号吃掉。而普通副标题**没有任何
   * 其他查看入口**，被截掉的那截信息永久丢失。
   *
   * 本用例原来在 `.set-row .tx span` 那条规则上断言 «三个声明必须都在»。
   * 那正是 U-8 要推翻的写法 —— 保留它等于把 bug 固化成契约。
   *
   * 现在拆成两段，各管一件事：
   *   · 日志路径（`.path` / `#logHint`）：**必须**单行省略（rtl 开头省略
   *     的效果依赖单行，允许折行 text-overflow 直接失效，路径又会顶到右边）；
   *   · 普通副标题：**不许** nowrap（要自然换行），但仍要 min-width:0
   *     与 overflow-wrap 兜底，防止长单词/URL 溢出。
   */
  const spanAt = css.indexOf('.set-row .tx span,.grp-head .tx span{');
  assert.ok(spanAt > 0, '找不到副标题样式规则');
  const spanSeg = css.slice(spanAt, css.indexOf('}', spanAt));

  assert.doesNotMatch(spanSeg, /white-space\s*:\s*nowrap/,
    '普通副标题**不能**再全局 nowrap —— 英文译文比中文长 2~3 倍，'
    + '单行省略会把后半截永久吃掉，而普通副标题没有别的查看入口（U-8）');
  assert.doesNotMatch(spanSeg, /text-overflow\s*:\s*ellipsis/,
    '普通副标题不该有 ellipsis（同上）—— 它必须能换行显示完整内容');
  assert.match(spanSeg, /min-width\s*:\s*0/,
    '仍要保留 min-width:0，让 flex 子项肯收缩，否则 .val 会被挤出卡片');
  assert.match(spanSeg, /overflow-wrap\s*:\s*anywhere/,
    '要保留 overflow-wrap:anywhere 兜底 —— 英文里没空格的长串（URL、'
    + 'Notifications 这种长单词）默认不折行，会直接溢出容器');

  /* 路径那一段：三个声明必须都在，且只在这条规则里 */
  const pathAt = css.indexOf('.set-row .tx span.path,#logHint{');
  assert.ok(pathAt > 0,
    '找不到日志路径规则 `.set-row .tx span.path,#logHint{` —— U-8 的修法是把'
    + 'nowrap/ellipsis 都收到这条规则里，这条规则本身不能消失');
  const pathSeg = css.slice(pathAt, css.indexOf('}', pathAt));
  assert.match(pathSeg, /overflow\s*:\s*hidden/,
    '路径必须 overflow:hidden —— 否则长路径会溢出到右侧 .val 上');
  assert.match(pathSeg, /text-overflow\s*:\s*ellipsis/,
    '路径必须 text-overflow:ellipsis，让「还有更多」看得出来');
  assert.match(pathSeg, /white-space\s*:\s*nowrap/,
    '路径必须 nowrap —— rtl 开头省略的效果依赖单行，允许折行则 text-overflow 失效');
  assert.match(pathSeg, /direction\s*:\s*rtl/,
    '路径要保留 direction:rtl，让省略发生在**开头**（文件名在末尾，必须保住）');
});

test('1.5.2 第六轮⑤：软件日志弹窗里的完整路径必须能换行（不能被截断）', () => {
  const app = read('app', 'js', 'app.js');
  const at = app.indexOf('function showLog(');
  assert.ok(at > 0, '找不到 showLog');
  /*
   * 窗口按「下一个同缩进的函数定义」切，不按固定字符数。
   *
   * 上一版是 `slice(at, at + 2600)` —— 而 showLog 在这轮里加了大段解释
   * 「为什么必须能换行」的注释（注释是好事），`<code class="log-path"
   * style="...word-break:break-all...">` 那行因此被推到了 2600 字符之外。
   * 于是 stripComments 之后窗口里只剩注释前的那半段，断言以「没换行」
   * 报红 —— **产品是对的，是量尺短了**。这正是固定窗口的经典失效模式：
   * 注释越写越详细（本项目一貫如此），窗口就越量不到真代码。
   *
   * 改成按函数边界切之后，注释再长也不会把代码挤出窗口。
   * 真正的行为断言见 tests/release-1.5.3.test.js 的 U-9 那条（jsdom 真跑
   * showLog 再读 computedStyle），本条只做源码级的快速失败。
   */
  const next = app.indexOf('\n  function ', at);
  const body = stripComments(app.slice(at, next > at ? next : at + 12000));

  /*
   * 用户报：「软件日志弹窗的路径会被截断 没有正确换行」。
   *
   * 根因：<code> 是 inline 元素，路径是一整串无断点字符（没有空格，
   * 斜杠也不构成断行机会）→ inline 遇到无断点长串不换行 → 撑出弹窗被裁。
   *
   * 注意这条和上面④是**两个不同位置**、两种相反的诉求：
   *   · 设置行副标题：要**换行**（U-8 起普通副标题不再截断）
   *   · 路径行（设置页那行）：要**单行省略**（rtl 开头省略，有弹窗兜底）
   *   · 弹窗里的完整路径：要**完整换行**（用户就是来查完整路径的）
   * 三处诉求各不相同，所以分开测。
   */
  assert.match(body, /word-break\s*:\s*break-all/,
    '弹窗里的路径必须 word-break:break-all —— inline + 无断点长串不会自动换行，'
    + '整串会被裁掉');
  assert.match(body, /display\s*:\s*block/,
    '路径 code 应改成块级 —— 否则「文件位置：」标签会跟着一起折成半句话');
  assert.match(body, /log-path/,
    '路径那块要有稳定类名 .log-path —— 否则 CSS 侧只能靠 .modal-body p > code '
    + '这种结构选择器挂 user-select:all，弹窗结构一调就静默失效（审查 U-9）');
});
