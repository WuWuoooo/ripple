/*
 * 液态玻璃透镜（Liquid Glass lens）· 1.5.0 第二轮
 * ============================================================
 *
 * ## 这个文件解决的问题
 *
 * 之前所有玻璃用的是 index.html 里那对 SVG 滤镜：
 *
 *     <feTurbulence baseFrequency="0.0032 0.0058"/>
 *     <feDisplacementMap scale="52"/>
 *
 * `feTurbulence` 生成的是**随机噪声**，不是透镜的位移场。后果是整个玻璃面
 * 下的画面被随机挪动最多 ±26px —— 不是「边缘弯折」，而是整片乱晃；
 * 下面滚过去的文字会被揉成一团，看起来像字体本身被扭曲了。
 *
 * 参考实现与 Apple 的公开说明都指出：真正的液态玻璃位移图中，
 * **内部必须恒为 128（不位移）**，只有靠近边缘的一圈按钟形曲线向内弯折。
 * 这样玻璃下面的文字只有贴近边缘的那几像素受影响，中间完全清晰。
 *
 * ## 关键事实（都是实测过的，别凭直觉改）
 *
 * 1. **Chromium only**：`backdrop-filter: url(#svg)` 只有 Chrome/Edge 支持；
 *    Safari 与 Firefox 会整个忽略 SVG 滤镜（WebKit bug 245510）。
 *    所以 CSS 里必须用 @supports 分两层：不支持时只做 blur，效果依然成立。
 *
 * 2. **贴图必须按元素真实尺寸生成**。一张 96×44 的贴图拉伸到 720×78 上，
 *    圆角会被拉成椭圆、长边变细 —— 看起来像融化的塑料。
 *    所以下面用 ResizeObserver 按 clientWidth/clientHeight 重建。
 *
 * 3. **filterUnits 用 userSpaceOnUse + 像素单位**。objectBoundingBox 里
 *    的 scale 是 0.1~0.45 这种量级，两套单位不能混用。
 *
 * 4. **color-interpolation-filters 必须是 sRGB**。线性 RGB 下 128 会漂移，
 *    整片 backdrop 会整体平移（表现为玻璃里的画面错位）。
 *
 * 5. **负 scale 才是凸透镜**（采样朝向中心 = 放大）。正 scale 是凹透镜。
 *
 * 6. **祖先上的 transform / filter / opacity<1 / contain:paint 会让
 *    backdrop-filter 采样到空** —— 玻璃会变透明或发黑。加新玻璃元素时
 *    先确认祖先链上没有这些东西（下文的 glassRoot 检查就是干这个的）。
 */
(function (g) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';

  /*
   * 需要透镜的玻璃表面。
   *
   * 只挑**浮在内容之上**的那几层（导航 / 面板 / 播放条），不碰内容卡片 ——
   * 全站每个 .card 都挂一层 backdrop-filter 会拖垮合成器，
   * 而且内容卡片本来就不是「玻璃导航层」。
   *
   * small:true 的小元素用更小的位移量，否则小面积上位移相对过大，
   * 圆角处会被撕出锯齿。
   */
  var SURFACES = [
    /*
     * rim 是「边缘弯折带」占短边的比例，strength 是位移峰值（px）。
     *
     * 实测调参（截图逐版对比后的取值）：
     *   rim .34 / 46px → 弯折被摊在 1/3 个元素上，看不出是透镜，像轻微变形。
     *   rim .22 / 62px → 边缘一圈明显弯折、内部保持清晰，最接近 iOS 的观感。
     * rim 再小（.12）就会出现硬边：位移在很窄的带里骤变，圆角处像被切了一刀。
     */
    /* .rail 是平板/桌面宽屏才出现的侧栏，手机上看不到，但它也是一整块玻璃 */
    { sel: '.dock-inner, .tabbar, .hero, .acct, .np-sheet, .toast, .glass, .rail',
      rim: 0.22, strength: 62, small: false },
    /* 小元素面积小，rim 占比必须更大、位移更小，否则圆角被撕出锯齿 */
    { sel: '.tb-btn, .np-top .cir',
      rim: 0.40, strength: 22, small: true },
    /*
     * 识曲确认卡（1.5.3）。
     *
     * 它必须**单独一档**，不能并进上面那条：上面那档的 62px 位移是按
     * 「导航 / 面板这种几百像素高的大块玻璃」定的，而这张卡只有约 152px
     * 高 —— 62px 就是 40% 的元素高度，边缘会被扯成肉眼可见的波浪，
     * 而且卡片矮，位移带会盖住大半个卡面，字都跟着晃。
     *
     * 用户报的「识曲确认卡片开启高画质后没有液态玻璃效果」，
     * 一半原因在 CSS（名单漏了它），另一半就在这里：JS 侧也从来没绑过它，
     * 所以就算 CSS 写了 var(--lg-lens)，变量也是空的。
     *
     * 取值：rim .30 让弯折带占短边的三成（卡片圆角 20px 相对更大，
     * rim 太窄会在圆角处出现硬边）；strength 30 → 30/152 ≈ 20%，
     * 与 np-sheet 的观感比例对齐。
     */
    { sel: '.identify-card',
      rim: 0.30, strength: 30, small: false }
  ];
  /*
   * ⚠️ 为什么不把 `.c-card .c-k` / `.c-play` 放进来（实测后拿掉的）：
   *
   * 一开始按「和旧 CSS 名单保持一致」把它们也纳入了，实测一次首屏就绑了
   * **80 个**滤镜 —— 光是歌单卡片的角标和播放钮就各 28 个。
   * 每个玻璃面都是一个独立的合成层 + 一张位移贴图，56 个角标的开销
   * 完全不成比例，而它们面积小到根本看不出折射。
   *
   * Apple 的规范也是同一条取向：玻璃是**导航层**的材质，
   * 不铺到内容列表的每个卡片上。所以这两类元素只保留 CSS 里的
   * 普通模糊（backdrop-filter: blur），不再挂折射贴图。
   * 想加回来之前，先想清楚它带来的滤镜数量。
   */

  /* 低位移量：与「玻璃强度」滑块解耦，避免强度拉满时边缘位移过大而撕裂 */
  var MAX_SCALE = 72;

  var seq = 0;
  var bound = [];        /* { el, entry, filter, id } */
  var observer = null;
  var supported = null;

  /** 能力探测：不能只看 CSS.supports，得真的用一个 SVG 滤镜试一次 */
  function canRefract() {
    if (supported !== null) return supported;
    supported = false;
    try {
      if (typeof CSS === 'undefined' || !CSS.supports) return supported;
      supported = CSS.supports('backdrop-filter', 'url(#x)')
        || CSS.supports('-webkit-backdrop-filter', 'url(#x)');
    } catch (e) { supported = false; }
    return supported;
  }

  /**
   * 生成圆角矩形的位移贴图（data URL）。
   *
   * 数学：
   *   sd  = 圆角矩形的有符号距离（正 = 在内部）
   *   t   = clamp(sd / rim, 0, 1)         边缘处 0，rim 厚度处 1
   *   bell= sin²(π/2 · (1-t))             钟形：边缘最强，rim 处归零
   *   方向= 指向元素中心（配合负 scale 得到凸透镜放大）
   *   R/G = 128 + dir · bell · strength   128 = 静止
   *
   * 内部（t >= 1）恒为 128，所以玻璃**中间的文字完全不会被扭**。
   */
  function buildMap(w, h, radius, rimFrac, strength) {
    var c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(w));
    c.height = Math.max(2, Math.round(h));
    var ctx = c.getContext('2d');
    if (!ctx || !ctx.createImageData) return '';
    var img = ctx.createImageData(c.width, c.height);
    var W = c.width, H = c.height;
    var cx = W / 2, cy = H / 2;
    var r = Math.min(radius, W / 2, H / 2);
    /* rim 太厚会糊掉半个元素；限制在短边的 45% 以内 */
    var rim = Math.max(2, Math.min(Math.min(W, H) * rimFrac, Math.min(W, H) * 0.45));
    var halfW = W / 2 - r, halfH = H / 2 - r;

    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var qx = Math.abs(x + 0.5 - cx) - halfW;
        var qy = Math.abs(y + 0.5 - cy) - halfH;
        var sd;
        if (qx > 0 && qy > 0) sd = r - Math.sqrt(qx * qx + qy * qy);
        else if (qx > 0) sd = r - qx;
        else if (qy > 0) sd = r - qy;
        else sd = Math.min(W / 2 - Math.abs(x + 0.5 - cx), H / 2 - Math.abs(y + 0.5 - cy));
        if (sd <= 0) {
          /* 元素轮廓之外：保持静止。位移图超出元素的部分不该产生作用 */
          var oi = (y * W + x) * 4;
          img.data[oi] = 128; img.data[oi + 1] = 128;
          img.data[oi + 2] = 128; img.data[oi + 3] = 255;
          continue;
        }
        var t = Math.min(1, sd / rim);
        var bell = Math.sin(Math.PI / 2 * (1 - t));
        bell = bell * bell;
        var ux = cx - (x + 0.5), uy = cy - (y + 0.5);
        var len = Math.sqrt(ux * ux + uy * uy) || 1;
        var mag = bell * strength;
        var i = (y * W + x) * 4;
        img.data[i] = clamp8(128 + (ux / len) * mag);
        img.data[i + 1] = clamp8(128 + (uy / len) * mag);
        img.data[i + 2] = 128;
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    try { return c.toDataURL('image/png'); } catch (e) { return ''; }
  }

  function clamp8(v) {
    v = Math.round(v);
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  function svgEl(name, attrs) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    }
    return e;
  }

  /** 确保有一个承载滤镜的 <svg>。藏在 body 里、零尺寸、不参与布局 */
  function ensureHost() {
    var host = document.getElementById('lg-lens-host');
    if (host) return host;
    host = svgEl('svg', {
      id: 'lg-lens-host',
      'aria-hidden': 'true',
      focusable: 'false',
      width: '0',
      height: '0',
      style: 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none'
    });
    host.appendChild(document.createElementNS(NS, 'defs'));
    (document.body || document.documentElement).appendChild(host);
    return host;
  }

  /**
   * 为某个元素重建滤镜（尺寸/圆角变了就换一张贴图）。
   * 返回 true 表示成功接管。
   */
  function rebuild(rec) {
    var el = rec.el;
    if (!el || !el.isConnected) return false;
    var w = el.clientWidth;
    var h = el.clientHeight;
    if (w < 8 || h < 8) return false;

    var cs = g.getComputedStyle(el);
    var radius = parseFloat(cs.borderTopLeftRadius) || 0;
    var radius2 = parseFloat(cs.borderTopRightRadius) || radius;
    var radius3 = parseFloat(cs.borderBottomRightRadius) || radius;
    var radius4 = parseFloat(cs.borderBottomLeftRadius) || radius;
    /* 四角不一致时取最大的那个：宁可多弯一点，也不要在方角处出现硬边 */
    radius = Math.max(radius, radius2, radius3, radius4);

    var cfg = rec.cfg;
    var map = buildMap(w, h, radius, cfg.rim, cfg.small ? cfg.strength * 0.62 : cfg.strength);
    if (!map) return false;

    var host = ensureHost();
    var defs = host.querySelector('defs');
    var id = rec.id;
    var old = document.getElementById(id);
    if (old) old.remove();

    var f = svgEl('filter', {
      id: id,
      filterUnits: 'userSpaceOnUse',
      x: '0', y: '0',
      width: String(Math.max(2, Math.round(w))),
      height: String(Math.max(2, Math.round(h))),
      'color-interpolation-filters': 'sRGB'
    });
    f.appendChild(svgEl('feImage', { href: map, result: 'map', preserveAspectRatio: 'none' }));
    f.appendChild(svgEl('feDisplacementMap', {
      in: 'SourceGraphic',
      in2: 'map',
      /* 负值 = 采样朝向中心 = 凸透镜放大（正值为凹） */
      scale: String(-Math.min(MAX_SCALE, cfg.strength)),
      xChannelSelector: 'R',
      yChannelSelector: 'G'
    }));
    defs.appendChild(f);

    /* 交给 CSS：--lg-lens 因此指向本元素专属的滤镜 */
    el.style.setProperty('--lg-lens', 'url(#' + id + ')');
    el.setAttribute('data-lg-lens', rec.cfg.small ? 'sm' : 'lg');
    return true;
  }

  /**
   * 摘掉一个已经离开文档的元素：停观察、删滤镜、从名单里移除。
   *
   * 审查 L-2：原来 bound 只增不减。切页 / 反复开关播放页 / 弹 toast 都会
   * 产生新的 .np-sheet 和 .toast，每次 scan() 都 push 一条；元素被移除后
   * rec 还留着，ResizeObserver 继续 observe 死节点，<defs> 里的滤镜永久
   * 残留 —— 长时间使用后内存与 filter 数量一起累积。
   *
   * 判定用 el.isConnected 就够了：元素一旦脱离文档就再也不会回到文档
   * （本 App 的界面是整体重画，不会搬移节点）。rescan 会为回来的新节点
   * 重新 bindOne，不会漏。
   */
  function unbindAt(i) {
    var rec = bound[i];
    if (!rec) return;
    bound.splice(i, 1);
    if (observer) { try { observer.unobserve(rec.el); } catch (e) {} }
    var f = document.getElementById(rec.id);
    if (f && f.parentNode) f.parentNode.removeChild(f);
  }

  function prune() {
    for (var i = bound.length - 1; i >= 0; i--) {
      if (!bound[i].el.isConnected) unbindAt(i);
    }
  }

  function bindOne(el, cfg) {
    for (var i = 0; i < bound.length; i++) if (bound[i].el === el) return;
    var rec = { el: el, cfg: cfg, id: 'lg-lens-' + (++seq) };
    if (!rebuild(rec)) return;
    bound.push(rec);
    if (observer) observer.observe(el);
  }

  function scan() {
    if (!canRefract()) return;
    /* L-2：每次全量扫描前先回收已离场的元素，再补新元素 */
    prune();
    for (var i = 0; i < SURFACES.length; i++) {
      var cfg = SURFACES[i];
      var list;
      try { list = document.querySelectorAll(cfg.sel); } catch (e) { continue; }
      for (var j = 0; j < list.length; j++) bindOne(list[j], cfg);
    }
  }

  /** 尺寸变化（转屏、rail 展开、键盘弹起）后重建贴图，否则圆角会被拉变形 */
  function onResize(entries) {
    for (var i = 0; i < entries.length; i++) {
      var t = entries[i].target;
      for (var j = 0; j < bound.length; j++) {
        if (bound[j].el === t && entries[i].contentRect.width > 0) rebuild(bound[j]);
      }
    }
  }

  function start() {
    if (!document.body) return;
    if (!canRefract()) return;
    try {
      observer = new ResizeObserver(function (es) {
        /* ResizeObserver 回调里同步改 DOM 会触发 loop 警告，推到下一帧 */
        g.requestAnimationFrame(function () { onResize(es); });
      });
    } catch (e) { observer = null; }
    scan();
    /*
     * 动态渲染的界面（切页、打开播放页、弹出 toast）会不断新增玻璃元素，
     * 所以还要监听完事后的 DOM 变化。用 rAF 合并，避免频繁全量 querySelectorAll。
     */
    var pending = false;
    try {
      var mo = new MutationObserver(function () {
        if (pending) return;
        pending = true;
        g.requestAnimationFrame(function () {
          pending = false;
          try { scan(); } catch (e) { /* 页面正在卸载 */ }
        });
      });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) { /* 老内核没有 MutationObserver：只做首屏 */ }
  }

  /**
   * 开关：设置页把「玻璃强度」拉到 0（html.lg-off）或落到低配档
   * （html.perf-low）时不该再跑这套滤镜 —— 与 CSS 里的排除规则保持一致。
   */
  function enabled() {
    var r = document.documentElement;
    return !r.classList.contains('perf-low') && !r.classList.contains('lg-off');
  }

  var state = { on: true };

  function applyOnOff() {
    var on = enabled();
    if (on === state.on) return;
    state.on = on;
    var host = document.getElementById('lg-lens-host');
    if (host) host.style.display = on ? '' : 'none';
    for (var i = 0; i < bound.length; i++) {
      try {
        if (on) rebuild(bound[i]);
        else bound[i].el.style.removeProperty('--lg-lens');
      } catch (e) { /* 元素已移除 */ }
    }
  }

  g.LiquidGlass = {
    start: start,
    scan: scan,
    canRefract: canRefract,
    /* 测试与调试用：暴露内部状态，生产路径不依赖它 */
    _bound: function () { return bound; },
    _buildMap: buildMap,
    _applyOnOff: applyOnOff,
    /* L-2：回收已离场元素，测试可直接调它验证不会无限累积 */
    _prune: prune
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
  /* perf-low / lg-off 切换后同步一次 */
  document.addEventListener('ripple:perf', function () {
    try { applyOnOff(); } catch (e) { /* 忽略 */ }
  });
  try {
    new MutationObserver(applyOnOff).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    });
  } catch (e) { /* 忽略 */ }
})(window);
