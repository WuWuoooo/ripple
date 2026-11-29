# CSS / 布局审查结果（Ripple 1.3.0）

- **审查对象**：`/sdcard/DSHBox/ripple`（git HEAD `4ef66f3`，版本 1.3.0）
- **范围**：`app/css/base.css`（1629）、`components.css`（210）、`layouts.css`（289）、`responsive.css`（687）、`app/index.html`（841）结构、`app/manifest.webmanifest`；交叉 `app/js/app.js` 的类切换/内联样式写入、`desktop/src-tauri/tauri.conf.json` 窗口尺寸、`android/.../MainActivity.java` 的 edge-to-edge / insets 注入
- **方法**：四个 CSS 文件逐行通读；`node` 脚本做「变量定义/使用」与「CSS 类名/HTML+JS 类名」双向差集；用本机无头 Chrome（`/opt/chrome/chrome-linux64/chrome --headless=new` + CDP）在 390×844 / 360×780 / 359×700 / 844×390 / 700×480 / 1024×556 / 1024×600 / 1024×768 / 1180×760 / 1280×800 / 1366×728 / 1400×760 / 1500×860 / 1600×866 / 1600×900 / 1920×1040 / 1920×1080 / 2560×1440 等 18 个视口实测 `getComputedStyle` / `getBoundingClientRect`；对比度用「逐层 alpha 合成后再算 WCAG」的脚本实测两套主题；断点边界做 1840×1000 → 1851×1000 的 1px 级扫描。报告内标「实测」的条目均可复现，标「未能确认」的为静态推断。
- **结论**：**无 blocker**。1.3.0 声称的三处布局修复（第三句歌词 `justify-content:center`、收起态 `.rail-brand` 居中、播放页 `min-height:0`）经组长与本轮独立复核**确实落地**。但发现 **2 条 high、5 条 medium、8 条 low、2 条 info**，最值得先处理的是两条同根的问题：**桌面端布局只在 ar ≤ 1.84 的窗口里存在** —— 16:9 屏最大化会掉进 1.84–1.85 的空档或被「手机横屏」判据吃掉（CSS-01 + CSS-03，合起来等于桌面端主推布局在最常见的窗口尺寸下失效）；以及 `--accent-ink` 只看明度不看色相（CSS-02，浅色主题默认状态就不达 AA）。

## 摘要

| 严重度 | 条目数 |
|---|---|
| blocker | 0 |
| high | 2 |
| medium | 5 |
| low | 8 |
| info | 2 |
| **合计** | **17** |

**如果只修 5 条：**

1. **CSS-01 [high]** 断点空档 1.84 ≤ ar < 1.85 —— 1920×1040（1080p 屏最大化去任务栏，正是 Tauri `decorations:false` 窗口的默认结局）整屏掉回手机布局；配合 CSS-03，1366×728（768p 笔记本最大化）也丢桌面布局
2. **CSS-02 [high]** `--accent-ink` 只看明度不看色相：浅色主题静态兜底 2.20:1，动态取色下 40%~48% 的色相组合低于 AA
3. **CSS-03 [medium]** 桌面窗口高度 < 560px 时 `max-height:560px`（本意给手机横屏）把桌面套成手机横屏布局
4. **CSS-04 [medium]** `.segline` 四个曲库 tab **四个 CSS 文件里一条规则都没有**（1.0.0 至今如此），选中态 `.on` 无任何视觉差异
5. **CSS-05 [medium]** 收起侧栏时「内容让位瞬间跳、导航栏宽度动画 0.5s」—— 内容在半秒内钻到侧栏底下

## 发现

### CSS-01 [high] 断点空档：`max-aspect-ratio:184/100` 与 `min-aspect-ratio:185/100` 之间是无人区，桌面 16:9 最大化窗口整屏掉回手机布局（实测）

- 位置：`app/css/responsive.css:44`、`:58`、`:66`、`:108`、`:200`、`:224`、`:233`、`:288`（宽屏侧全部用 `max-aspect-ratio: 184/100`）；`app/css/responsive.css:407`（手机横屏用 `min-aspect-ratio: 185/100`）；相邻两档之间 ar ∈ [1.84, 1.85) **两个块都不命中**
- 原因：宽屏档用「≤ 1.84」、手机横屏用「≥ 1.85」，中间 0.01 的窗口既不是宽屏也不是手机横屏，于是落到基础样式（手机单栏 + 底部胶囊）。
- 可复现（实测，CDP 设置视口后读 `getComputedStyle`）：

  | 视口 | ar | `#rail` display | `#tabbar` display | `--pad-x` | `--content-max` | `--grid-cols` | 内容列宽 |
  |---|---|---|---|---|---|---|---|
  | 1840×1000 | 1.8400 | flex | none | 34px | 1360px | 5 | 1360 |
  | 1841×1000 | 1.8410 | **none** | **flex** | **22px** | **660px** | 3 | 660 |
  | 1920×1040（1920×1080 去 40px 任务栏） | 1.8462 | **none** | **flex** | **22px** | **660px** | 3 | **660**，`page.padding-left = 630px` |
  | 1600×860 | 1.8605 | none | flex | 14px | 100% | 2 | 1572 |
  | 1920×1080 | 1.7778 | flex | none | 34px | 1360px | 5 | 1360 |

  即：在 1920 宽的窗口里，内容被压成中间 660px 一条、两侧各留 630px 空、底部还冒出手机胶囊导航（现场截图见下）。**这不是理论边角**：`decorations:false` 的 Tauri 窗口在 1080p 上最大化时，工作区恰好是 1920×1040（屏高减任务栏 40px）→ ar 1.8462，**正中这个空档**。
- 影响：桌面端「宽屏信息架构收敛」「左侧折叠导航栏」整套 1.3.0 主推布局在该窗口尺寸下**全部失效**，且没有任何提示 —— 用户看到的是「桌面端突然变成手机版」。更完整的对照（三个常见桌面窗口尺寸，全部实测）：

  | 场景 | 视口 | ar | 结果 |
  |---|---|---|---|
  | 1080p 全屏（无任务栏） | 1920×1080 | 1.778 | 桌面布局 ✓ |
  | 1080p 最大化（去 40px 任务栏，Tauri 默认场景） | 1920×1040 | 1.846 | **断点空档 → 手机布局 ✗** |
  | 768p 笔记本最大化（1366×768 去 40px 任务栏） | 1366×728 | 1.876 | **手机横屏档 → 手机布局 ✗** |
  | 1440p 最大化（2560×1440 去 40px） | 2560×1400 | 1.829 | 桌面布局 ✓ |

  也就是说「桌面端布局只在 ar ≤ 1.84 的窗口里存在」，16:9 屏一旦最大化就丢 —— 与 CSS-03 是同一根因的两个分支（一个掉进空档、一个被手机横屏判据吃掉），必须一起修。
- 建议：把两档的判据改成同一个数，宽屏侧统一放到 `185/100`（手机横屏块在文件末尾、同特异性下后者胜，恰好接住边界）：

```css
/* responsive.css：把 5 处 max-aspect-ratio: 184/100 全部改成 185/100 */
@media (min-width:700px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:1180px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:1500px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:700px) and (max-width:1179px) and (max-aspect-ratio: 185/100){ /* … */ }
@media (min-width:700px) and (max-aspect-ratio: 185/100){ /* 播放页两栏 */ }
/* 同时把 responsive.css:407 的 185/100 去掉，改为只判高度更稳妥：
   @media (orientation:landscape) and (min-aspect-ratio: 186/100) */
```

  更稳的做法是给「手机横屏」加宽度上限（`max-width:1180px`），让 1180 以上的任何宽高比都保持桌面布局 —— 桌面窗口再扁也不该退化成手机横屏（见 CSS-03）。

  注意：仅把 184 改成 185 **不够**，因为两档判据在 185/100 处会同时成立，靠「文件末尾同特异性后者胜」才能让手机横屏赢 —— 这在响应式里是脆弱依赖。推荐直接改成「宽屏档 ≥ 700px 且 ar ≤ 185/100 **且 min-width 不设**」+「手机横屏档 ar ≥ 186/100 且 max-width:1180px」，两档留 0.01 的重叠区靠宽度区分，逻辑上不再依赖书写顺序。

### CSS-02 [high] `--accent-ink` 只按明度阈值选字色，不看色相：浅色主题静态兜底 2.20:1，动态取色下近半数主色按钮/分段标签低于 WCAG AA（实测）

- 位置：`app/css/base.css:79`（`--accent:#b3a2ff`）、`:87`（`--accent-ink:#17102b`）、`:173`（浅色块 `--accent-ink:#fff`）；`app/js/app.js:453`（`root.setProperty('--accent-ink', l > 62 ? '#120a24' : '#ffffff')`）、`app/js/app.js:476`（`theme === 'dark' ? '#120a24' : '#fff'`）；消费点 `base.css:1170`（`.btn.solid`）、`base.css:410`（`.dock .play`）、`base.css:712`（`.np-ctl .main`）、`layouts.css:255`（`.rail-nav a.on`）、`components.css:180`（`.cmt-go`）
- 原因：`applyPaletteFrom()` 把主色明度夹到 56–72（深色）/ 34–50（浅色），字色只按 `l > 62` 二选一。**明度不是对比度的充分条件** —— 同样是 l=62，紫色 8.7:1、黄色只有 1.24:1。浅色主题的静态兜底更直接：`--accent-ink:#fff` 配 `--accent:#b3a2ff` 实测 2.20:1，而 `:root` 里的 `#17102b` 本来有 8.71:1（浅色块把它改坏了）。
- 可复现（实测，写入 `--accent`/`--accent-ink` 后读 `getComputedStyle` 并合成算对比度）：

  | 主题 | 主色 | 字色 | 实测 |
  |---|---|---|---|
  | dark | `#b3a2ff`（静态） | `#120a24` | 8.71 PASS |
  | **light** | `#b3a2ff`（静态兜底） | `#fff` | **2.20 FAIL** |
  | dark | `hsl(60,82%,62%)` | `#fff` | **1.24 FAIL** |
  | dark | `hsl(60,82%,63%)` | `#120a24` | 15.52 PASS（阈值两侧断层） |
  | dark | `hsl(0,88%,56%)` | `#fff` | 4.06 FAIL |
  | **light** | `hsl(60,82%,50%)` | `#fff` | **1.31 FAIL** |
  | light | `hsl(45,82%,50%)` | `#fff` | 1.91 FAIL |
  | light | `hsl(258,88%,34%)` | `#fff` | 12.07 PASS |

  穷举 `h ∈ 0..360 step15 / s ∈ 42..88 / l ∈ 56..72`（深色）共 1080 组：**437 组（40.5%）** 低于 4.5:1；浅色档 1080 组里 **515 组（47.7%）** 低于 4.5:1。命中的元素是 `.btn.solid`（12–13px）、`.cmt-go`（12px 发送按钮）、`.rail-nav a.on`（13px 当前页）、`.dock .play`。
- 影响：换一张偏黄/偏绿/偏青的封面（动态取色默认开启，`store.js:18 dynamicColor:true`），主按钮文字、侧栏当前项、发送按钮就变成「浅底白字」几乎读不出；浅色主题更是**默认状态即不达标**（JS 跑起来之前 + 无封面时的兜底色）。
- 建议：两步。① CSS 侧修静态兜底（浅色主题别把 ink 改成白）：

```css
/* base.css:173 浅色主题块：删掉这行，让 :root 的 #17102b(对 #b3a2ff 8.71:1) 生效 */
:root[data-theme="light"]{
  /* --accent-ink:#fff;  ← 删除 */
}
```

  ② JS 侧改成按实际对比度选字色（并留 4.5:1 兜底）：

```js
// app.js applyPaletteFrom() / paletteFor() 里替换 l > 62 的判定
function inkFor(h, s, l) {
  const toRgb = (hh, ss, ll) => { /* hsl→rgb，或直接用 color-mix + canvas 取色 */ };
  const lum = (c) => { /* WCAG 相对亮度 */ };
  const cr = (a, b) => { const x = lum(a), y = lum(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const accent = toRgb(h, s, l);
  const dark = [0x12, 0x0a, 0x24], light = [0xff, 0xff, 0xff];
  return cr(dark, accent) >= cr(light, accent) ? '#120a24' : '#ffffff';
}
root.setProperty('--accent-ink', inkFor(h, s, l));
```

  上面这个 `inkFor()` 是「两个候选里挑对比度高的那个」——实测这个口径把失败率从 40.5%/47.7% 压到 **1.4%（深色）/ 2.8%（浅色）**，残余最差 4.38:1（h=220/s=70/l=56 与 h=10/s=70/l=50，都只差 0.12）。若坚持不动 JS、只靠单一 ink，则**必须同时收窄明度夹取区间**：实测深色档把 `l` 下限从 56 提到 **69** 时，全部色相才都能用 `#120a24` 过关（最低 4.59:1）；白字则无论怎么调都过不了（白字在 30–60 全区间都有 ≥1 个色相 < 4.5:1）。也就是说「单一 ink + 现有 56–72 夹取」这条路不存在，必须按色相算。

### CSS-03 [medium] 桌面窗口高度 < 560px 时套上「手机横屏」布局：侧栏消失、底部胶囊回归、`--pad-x` 掉到 14px（实测）

- 位置：`app/css/responsive.css:407`（`@media (orientation:landscape) and (min-aspect-ratio: 185/100)` 里 `--rail-w:0px` / `.tabbar{display:flex}`）、`:459`（`@media (orientation:landscape) and (max-height:560px)` 把 `.np-inner` 改成两栏、安全区只留 `--safe-t`）；`desktop/src-tauri/tauri.conf.json` 的 `minHeight:480`
- 原因：两个「手机横屏」判据一个看宽高比、一个看绝对高度，都没有「这是不是手机」的约束。桌面窗口拖到 1280×540（合法，最小高度 480）就同时命中两条。
- 可复现（实测）：

  | 视口 | ar | `#rail` | `#tabbar` | `--rail-w` | `--pad-x` | `.np-inner` |
  |---|---|---|---|---|---|---|
  | 1280×600 | 2.133 | flex | none | 138px | 34px | flex（单栏） |
  | **1280×560** | 2.286 | **none** | **flex(54px)** | **0px** | **14px** | **grid 两栏** |
  | **1280×540** | 2.370 | **none** | **flex** | 0px | 14px | grid 两栏 |
  | 1180×500 | 2.360 | none | flex | 0px | 14px | grid 两栏 |

  （1280×800 正常：rail flex、tabbar none）
- 影响：桌面端把窗口压扁一点就整套变成手机横屏形态：左侧导航消失、底部冒出手指用的胶囊、页面左右内边距从 34 掉到 14、播放页变两栏小封面。用户会以为是布局坏了。
- 建议：给手机横屏两档都加宽度上限，桌面永远不参与：

```css
/* responsive.css:407 */
@media (orientation:landscape) and (min-aspect-ratio: 186/100) and (max-width: 900px){
  /* 原内容 */
}
/* responsive.css:459 */
@media (orientation:landscape) and (max-height:560px) and (max-width: 900px){
  /* 原内容 */
}
```

  若希望 700–900px 的横屏平板仍走平板布局，把上限改成 `max-width: 900px` 并同步放宽 CSS-01 的宽屏档判据即可。

### CSS-04 [medium] `.segline` 的四个曲库分组 tab 没有任何样式：`<b>` 默认 16px 加粗挤成一行，选中态 `.on` 与未选中完全同色（实测 + 历史核对）

- 位置：`app/index.html:279-281`（`.segline` / `data-seg` 结构）；四个 CSS 文件**零命中**（`grep -c segline app/css/*.css` 全 0；`git show 889c8d2/8f32bc2/e79c134/78b49cd/69ffb29/e3f1cd2:app/css/*.css` 逐版本核对亦全 0；`git log -S'.segline'` 无记录）；对比 `base.css:1161` 那套 `.segmini`（分段控件）本可复用
- 原因：1.0.0 起 HTML 里就写死 `<div class="segline"><b class="on">歌曲</b><b>专辑</b>…`，但样式表从头到尾没有 `.segline` / `.on` / `[data-seg]` 的规则。1.2.3 补的是 `role="tablist"/"tab"`、`aria-selected`、roving tabindex（可访问性），视觉那半层从未存在。
- 可复现（实测 1280×800 与 390×844）：`#segline` 计算样式 `display:block`、`height:25px`、四个 `<b>` 都是 `display:inline`、`font-size:16px`、无 gap；选中项与未选中项的 `color` 完全相同（浅色主题下都是 `rgb(23,19,27)`）。截图 `/tmp/shots/lib-only-1280.png` 上方可见「歌曲专辑艺人下载」四字连排。
- 影响：曲库页最顶上的分组切换看起来像一行无间隔的标题文字，**看不出哪一档是当前分组**、也看不出可点；四个 tab 的命中区紧贴（32px 宽、间距 0），误触概率高。
- 建议：补一套与 `.segmini` 同族的 pills 样式（保留原有 DOM/ARIA 不动）：

```css
/* base.css 追加 */
.segline{display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;
  padding:11px 0;margin:-9px 0 -7px}
.segline::-webkit-scrollbar{display:none}
.segline b{flex:none;height:26px;padding:0 12px;border-radius:14px;
  display:inline-flex;align-items:center;
  border:1px solid var(--line2);color:var(--text2);
  font-size:11.5px;font-weight:500;cursor:pointer;
  transition:.2s var(--ease)}
.segline b.on{background:var(--accent-soft);border-color:var(--accent);
  color:var(--accent);font-weight:600}
.segline b:active{transform:scale(.96)}
.segline b:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
```

### CSS-05 [medium] 收起/展开侧栏：内容让位是「瞬间跳变」、导航栏宽度是 0.5s 动画 —— 半秒内内容钻到侧栏底下（实测逐帧）

- 位置：`app/css/layouts.css:210`（`.rail{transition:width var(--dur) var(--ease)}`）与 `app/css/responsive.css:71`（`.app{padding-left:calc(var(--safe-l) + var(--rail-w))}` —— 无 transition）、`:134`（`html[data-rail="mini"]{--rail-w:var(--rail-mini)}` 变量切换）、`:164-169`（`.dock` 的 padding 也读 `--rail-w`）
- 原因：`--rail-w` 是自定义属性切换（无插值），`.app`/`.dock` 的 `padding-left` 立刻变成收起后的值；而 `.rail` 自己的 `width` 有 `transition`。两者不同步，且方向相反：内容先让位、导航栏慢慢缩。
- 可复现（实测 1280×800，点 `#railFold` 收起后逐帧采样）：

  | t(ms) | `.app` padding-left | `#rail` 实际宽度 | `#rail` 右边缘 | dock padding-left |
  |---|---|---|---|---|
  | 0 | 150px | 150px | 150 | 184px |
  | 49 | **68px** | **150px** | **150** | **102px** |
  | 168 | 68px | 102.1px | 102 | 102px |
  | 320 | 68px | 71.2px | 71 | 102px |
  | 570 | 68px | 68px | 68 | 102px |

  即 t=49~139ms 之间内容起点在 68px，而侧栏仍宽 124~150px → 正文/顶栏文字有最长 **≈82px、约 0.4s** 压在侧栏（半透明玻璃）底下。
- 影响：每次收/展侧栏都是「文字从导航栏底下穿出来」的一下，观感像重排闪烁；1.2.3 CHANGELOG 声称「导航变宽变窄与内容让位永远是同一次布局」，实际只有结束态一致、过程不一致。
- 建议：让 `.app`/`.dock`/`.bottom-scrim` 的让位也走同一条过渡（或反过来让 `.rail` 不做宽度动画）：

```css
/* responsive.css 宽屏档内 */
.app{transition:padding-left var(--dur) var(--ease)}
.dock{transition:padding-left var(--dur) var(--ease)}
.bottom-scrim{transition:left var(--dur) var(--ease)}
/* 更省事：把导航栏宽度过渡去掉，两边都瞬时切换 —— 一致性优先于平滑 */
.rail{transition:none}
```

### CSS-06 [medium] 宽屏档 `.np-inner{padding:8px …}` 吞掉了 `--safe-t`：Android 平板/折叠屏横屏下播放页顶部被状态栏压住（实测）

- 位置：`app/css/responsive.css:316`（`padding:8px var(--np-pad-x) 0`，属 `min-width:700px and max-aspect-ratio:184/100` 的播放页两栏档）；对比手机档 `base.css:507`（`padding:var(--safe-t) 22px 0`）与手机横屏 `responsive.css:479`（`padding:var(--safe-t) …`）
- 原因：宽屏档把 top padding 写成常量 8px，注释理由是「桌面上 --safe-t 通常是 0」。但该档同时覆盖 **Android 平板（1024×768、ar 1.33）与折叠屏展开（ar 1.1~1.3）**，而这些设备 edge-to-edge 下 `--safe-t` = 状态栏真实高度（24~32 CSS px）。
- 可复现（实测：把 `--safe-t` 设为 32px 后打开播放页读 `.np-inner` 的 `padding-top` 与 `.np-top` 位置）：

  | 视口 | 生效档位 | `--safe-t` | `.np-inner` padding-top | `.np-top` 距顶 |
  |---|---|---|---|---|
  | 1024×768 | 平板两栏 | 32px | **8px** | 8（被状态栏压住） |
  | 1180×800 | 桌面两栏 | 32px | **8px** | 8 |
  | 390×844 | 手机单栏 | 32px | 32px | 32（正常） |

- 影响：平板横屏看播放页时，左上「收起」按钮和「正在播放」标题压在状态栏/挖孔下面，点不到也看不清；这恰是 1.2.2 那轮「窗口标题栏不再遮挡页面顶部」修掉的同一类问题，在播放页里还留着。
- 建议：

```css
/* responsive.css:316 */
.np-inner{
  padding:calc(var(--safe-t) + 8px) var(--np-pad-x) 0;
}
```

  （桌面上 `--safe-t` 为 0，视觉完全不变。）

### CSS-07 [low] `--dock-bg` 是死令牌：两种模式下都被更高特异性的规则覆盖，深/浅两套值从未生效（实测）

- 位置：定义 `app/css/base.css:133`（dark `rgba(24,21,34,.66)`）、`:172`（light `rgba(255,253,250,.78)`）；唯一消费点 `app/css/layouts.css:52`（`.dock-inner{background:var(--dock-bg)}`）；压制它的规则 `base.css:379`（`html:not(.perf-low) .dock-inner{background:<三层渐变…var(--glass)>}`，特异性 0,2,1 > 0,1,0）与 `responsive.css:645`（`html.perf-low .dock-inner{background:color-mix(...)}`）
- 原因：`.dock-inner` 的特异性低于 `html:not(.perf-low) .dock-inner`，与加载顺序无关，普通模式下永远是渐变生效；低配模式又被 perf-low 规则接管。`--dock-bg` 两套值都是死数据。
- 可复现（实测 390×844）：普通模式 `background-image` = `linear-gradient(128deg, rgba(255,255,255,0.196)…`、`background-color` = `rgba(0,0,0,0)`；`html.perf-low` 下 `background-image:none`、`background-color:color(srgb 0.945 0.933 0.917 / 0.92)`。两次都不是 `rgba(255,253,250,.78)`。
- 影响：无视觉 bug；但维护者调 `--dock-bg` 会发现「改了没反应」，是下一轮误判的诱因。
- 建议：二选一 —— 删掉 `layouts.css:52` 与两处 `--dock-bg` 定义；或让普通模式真正用它：

```css
/* 若想保留令牌：把 base.css:379 的多层渐变改成「渐变叠加 --dock-bg」 */
html:not(.perf-low) .dock-inner{
  background:
    linear-gradient(128deg, /* 扫光 */),
    linear-gradient(180deg, rgba(255,255,255,.06) 0%, transparent 34%, rgba(0,0,0,.05) 100%),
    var(--dock-bg);
}
```

### CSS-08 [low] 均衡器 `--h` 由 JS 每帧写入但 CSS 零消费：注释承诺的「竖条高度跟着走」并不存在（实测 + 差集）

- 位置：写入 `app/js/app.js:3075`（`el.parentElement.parentElement.style.setProperty('--h', ((v + 12) / 24 * 100) + '%')`）；注释 `app/css/base.css:825`（「竖排 5 条：--h 由 JS 按 dB 换算」）；`grep -c 'var(--h)' app/css/*.css` = 0/0/0/0
- 原因：只有 JS 写、没有 CSS 读。`.eq-track input` 是 `transform:rotate(-90deg)` 的原生 range，视觉本来就跟值走，所以功能没坏，但 `--h` 这条链和注释都是空头承诺。
- 可复现：打开均衡器 → 自定义 → 拖动任一竖条；读该 `.eq-band` 的行内 `--h` 有值（如 `--h:62.5%`），但 `getComputedStyle` 里没有任何属性引用它；全局 `grep 'var(--h' app/css` 0 命中。
- 影响：无功能影响；一处「看起来在工作其实没接线」的死链，与 1.2.3 主题「说得比做得多」同类。
- 建议：删 JS 那行与 `base.css:825` 的注释；或真接上：

```css
/* base.css .eq-band 附近：想让竖条高度跟随 dB，需要一根真柱子，range 本身不行 */
.eq-band .bar{height:112px;display:flex;align-items:flex-end}
.eq-band .bar i{width:6px;border-radius:3px;background:var(--accent);
  height:calc(var(--h, 50%) * 1)}
```

### CSS-09 [low] 展开歌词时只有行高在动、两栏→单栏是瞬变：歌名横向「跳」一个栏宽（实测逐帧）

- 位置：`app/css/responsive.css:318`（`transition:grid-template-rows var(--dur-ani) var(--ease-inout)`）、`:385-389`（`.np.expanded .np-inner{grid-template-columns:1fr; …}`，columns 无过渡）
- 原因：grid 的行轨道能插值、列轨道同样能插值，但只给 `grid-template-rows` 写了 transition。
- 可复现（实测 1280×800，给 `#np` 加 `.expanded` 后逐帧读 `.np-meta` 的 left 与行轨道）：

  | 帧 | meta left | grid-template-rows |
  |---|---|---|
  | 加类前 | 680 | `38px 243.391px 328.609px 33px 72px 77px 0px` |
  | 第 0 帧 | **44**（瞬间左移 636px） | 同上（还没开始插值） |
  | 第 4 帧 | 44 | `38px 249.688px 322.312px …` |
  | 第 5 帧 | 44 | `38px 255.812px 316.188px …` |

- 影响：进入展开歌词时，标题/歌手/收藏按钮在一个合成帧里从右栏跳到左栏，然后才纵向平滑；观感是「先闪一下再动」。
- 建议：

```css
.np-inner{transition:grid-template-rows var(--dur-ani) var(--ease-inout),
                     grid-template-columns var(--dur-ani) var(--ease-inout)}
```

  （`grid-template-columns:1fr` 与 `minmax(0,1.08fr) minmax(0,1fr)` 之间可插值，Chrome 实测支持。）

### CSS-10 [low] 手机横屏挖孔设备：底部胶囊仍按 `left/right:12px`，而迷你播放器按 `--safe-l/r` 让位，两条差 44px（实测）

- 位置：`app/css/responsive.css:417-422`（手机横屏档 `.tabbar{left:12px;right:12px}`，未加 `--safe-l/r`）与 `:439`（`.dock{padding-left:calc(var(--safe-l) + 12px); …}`）
- 原因：1.2.3 修「dock 与胶囊宽度对齐」时统一了 12px，但只给了 dock 安全区偏移，胶囊仍是绝对 12px。
- 可复现（实测 844×390，注入 `--safe-l:44px; --safe-r:44px; --safe-b:21px`）：

  | 元素 | left | right |
  |---|---|---|
  | `#tabbar` | 12 | 832 |
  | `#dockInner` | **56** | **788** |
  | `.bottom-scrim` | 0 | 844 |

- 影响：刘海/挖孔机横屏时，胶囊压进挖孔区 32px（左上角第一个图标可能被切），且与迷你播放器左右边界明显不齐 —— 正是 1.2.3 宣称已修掉的那类错位，只是漏了安全区这一维。
- 建议：

```css
/* responsive.css 手机横屏档 */
.tabbar{left:calc(var(--safe-l) + 12px);right:calc(var(--safe-r) + 12px)}
.bottom-scrim{left:var(--safe-l);right:var(--safe-r)}
```

### CSS-11 [low] 浅色主题 `--text3` 实测 3.55~3.64:1，低于 AA 4.5:1；承载的是 9.5~10px 小字（实测，属已知权衡）

- 位置：`app/css/base.css:147`（light `--text3:rgba(23,19,27,.52)`）；注释 `:142-146` 明确写了「.52 是 3.56:1（小字里能接受的那一档）」；消费点 `base.css:292/309/313/431/452/517/695/812/840/846/950/962/980/986/1113/1120/1121/1163/1194` 等
- 原因：作者已知这是权衡（再提会和 `--text2` 撞色），但 WGAC AA 对小字就是 4.5:1，实测未达标。
- 可复现（实测，逐层 alpha 合成）：

  | 元素 | 字号 | 实测 | 结论 |
  |---|---|---|---|
  | `.sec-head .n`（`01`/`LIB`） | 9.5px | 3.55 | FAIL |
  | `.set-row .tx span`（说明文字） | 10px | 3.60 | FAIL |
  | `.sheet-hd span` | 10px | 3.56 | FAIL |
  | `.dock .meta span`（歌手名） | 10px | 3.55 | FAIL |
  | `.segmini button` | 10.5px | 3.64 | FAIL |
  | `.rail-acct .who i`（侧栏账号卡副标题） | 9.5px | 3.65 | FAIL |
  | `.about-note`（用 `--text2`） | 10px | 4.86 | PASS（对照） |

- 影响：浅色主题下所有「标签级」小字偏灰，弱光环境读不清；深色主题同位置 5.08~5.34:1 全部 PASS。
- 建议：只把承载**句子**的那几处（`.set-row .tx span`、`.dock .meta span`、`.rail-acct .who i`）提到 `--text2`，`--text3` 保留给纯标签（序号、分组标题）：

```css
/* 方案 A（最小改动、不动令牌值）：把这几处「读成句子」的小字改用 --text2（实测 4.87:1） */
.set-row .tx span,.dock .meta span,.rail-acct .who i,.opt-row .tx span{
  color:var(--text2)}
/* 方案 B（若要全局提 --text3）：实测 alpha 与对比度对照
   .52 → 3.56 | .56 → 4.02 | .58 → 4.28 | .60 → 4.57 | .62 → 4.87 | .64 → 5.20
   要过 4.5 至少要 .60；但 .60 与 --text2(.62→4.87) 只差 0.02，层次几乎消失 ——
   所以推荐方案 A，让「标签」和「句子」用两种令牌分开，层次反而更清楚。 */
```

### CSS-12 [low] 浅色主题 VIP 金角标底色合成后 4.41:1：9px 小字差 0.09 没到 AA（实测）

- 位置：`app/css/base.css:162-163`（light `--gold:#8a5c08`、`--gold-bg:rgba(138,92,8,.10)`）；消费 `base.css:609-612`（`.np-vip`，9px）、`layouts.css:168-170`（`.acct .badge`，9px）、`base.css:451`（`.row .r-fmt.vip`，8px）
- 原因：1.2.3 按「纯色底 #F1EEEA」算到 5.02:1 达标，但角标自带 `background:var(--gold-bg)` —— 金字压在半透明金底上，底被抬亮，实测降到 4.41:1。
- 可复现（实测 1280×800，浅色主题，读 `.np-vip` 的 color 与合成底色）：`--gold` on `gold-bg over --bg` = **4.41:1**（9px 需 4.5）。
- 影响：浅色主题下 VIP 角标仍差一点点，属「修到位了 99%」；深色主题 10.13:1 无问题。
- 建议：把浅色 `--gold` 再压一档（不影响深色）：

```css
:root[data-theme="light"]{ --gold:#7d5206; } /* #7D5206 对 gold-bg 合成底实测 5.17:1、对纯底 5.89:1 */
```

### CSS-13 [low] 宽屏档侧栏三个块的图标左边缘不齐（展开 12/19/17、收起 12/8/9），1.2.3 只修了「居中」没修「左沿共线」（实测 1920×1080 / 1280×800）

- 位置：`app/css/layouts.css:236-237`（`.rail-brand{padding:0 4px}`）、`:248-250`（`.rail-nav a{padding:0 11px}`）、`:262-264`（`.rail-acct{padding:8px}`）
- 原因：三块各自的左右 padding 不同，而内部图标尺寸也不同（logo 30 / nav svg 19 / ava 30），左边缘自然错开；1.2.3 的修复只处理了 `data-rail="mini"` 的居中分支。
- 可复现（实测，读三者的 `getBoundingClientRect().left`）：

  | 状态 | 视口 | rail 宽 | `.rail-logo` | `.rail-nav a svg` | `.rail-acct .ava` |
  |---|---|---|---|---|---|
  | 展开 full | 1920×1080 | 150px | 12 | **19** | **17** |
  | 收起 mini | 1280×800 | 68px | 12 | **8** | **9** |

  展开态三者左沿 12/19/17 差 7px；收起态 12/8/9 差 4px —— 两种形态下图标列都不是一条竖线（1.2.3 只在 mini 态把「块」居中了，块内图标左沿仍各偏各的）。
- 影响：展开侧栏时左侧图标列视觉上呈锯齿状，属观感问题。
- 建议：统一用一个内缩变量：

```css
.rail{--rail-in:12px}
.rail-brand{padding:0 4px}
.rail-brand .rail-logo{margin-left:calc(var(--rail-in) - 4px)      /* 让 logo 左沿落在 12 */ }
.rail-nav a{padding-left:calc(var(--rail-in) - 3px)}                /* svg 左沿 12 */
.rail-acct{padding-left:calc(var(--rail-in) - 5px)}
```

  或最省事：把三块的 `padding-left` 都设成让图标左沿 = 12px（logo 30 宽时 padding 4 → svg 前 9 → …），并在注释里写死这个 12 的来源。

### CSS-14 [info] 死 CSS 三处（JS/HTML 双向 grep 已判死）

- 位置与证据：
  1. `.login-opt` 全套 9 条规则（`components.css:199-210`）：`grep -rn "login-opt" app/` 仅命中 CSS 自身，`app/index.html` 与 `app/js/app.js` 0 命中；运行时 `document.querySelectorAll('.login-opt').length === 0`。
  2. `.hero-cap`（`layouts.css:83` `display:none` + `index.html:248` 存在但 JS 从不写入、也无其它规则打开它）：运行时 `getComputedStyle` = `display:none`，三个子元素永不显示。
  3. `.row .r-al`（`base.css:454` `display:none`）：HTML/JS 均不产生该类（`rowHTML()` 只产出 `.r-fmt`），运行时 `querySelectorAll('.r-al').length === 0`。
  4. `#listView{display:none}`（`layouts.css:147`）：`app/index.html` 无 `#listView` 元素（1.2.3 起首页只留网格）；`app.js:963` 有 `if (lv && …)` 判空并注明「兼容旧缓存页面」，属有意保留，可不动。
  5. `.np-flexspacer`（`base.css:718` + `responsive.css:367/:512` 三处 `display:none`）：`index.html:732` 有该节点，但三处 CSS 全是 `display:none`，等于纯占位死节点。
- 影响：样式表可读性下降；`.login-opt` 尤其可惜 —— 它是登录方式选择的一套完整样式，而当前登录已改扫码弹窗（`app.js` 的 `modal()`），留着会被误认为还在用。
- 建议：删 `.login-opt` 9 条与 `.hero-cap`；`.r-al` 与 `.np-flexspacer` 一并清。`#listView` 那条保留（有注释说明是给旧缓存兜底）。

### CSS-15 [info] 注释与实现不符两处

- 位置与证据：
  1. `responsive.css:46-52` 注释「以前这里写 84…… 取 112 是为了给三字以内的二级入口也留余量」，但代码是 `--rail-w:138px`（`:52`）。注释里的 112 与实现不符（实测展开态 rail 宽 150px@≥1180、138px@700–1179）。
  2. `base.css:1204-1205` 底部胶囊提示的注释按「dock bottom = safe-b + 78」推算 146px，但宽屏档 `.dock` 的 bottom 已被改成 `safe-b + 13`（`responsive.css:145`），注释未同步。实测（toast 动画走完后量真实 rect）：手机档 390×844 / 360×780 / 844×390 的 dock 顶分别为 138/138/138px、toast 底 146px → 间隙 8px（注释口径成立）；**宽屏档 1280×800 / 1024×768 的 dock 顶只有 73px，toast 底仍是 146px → 空出 73px**，既不是注释说的「138+8」，也不是「有意留白」写明的值。
- 影响：文档性偏差，影响下一轮维护判断。
- 建议：按断点给两套值，让宽屏也贴住 dock：

```css
/* responsive.css 宽屏档内（dock bottom = safe-b + 13、高 60 → 顶边 safe-b + 73） */
.toasts.bottom{bottom:calc(var(--safe-b) + 81px)}   /* 73 + 8，与手机档同一套「+8 呼吸」 */
```

  注释同步改成「手机档 dock 顶 138 → 146；宽屏档 dock 顶 73 → 81」。

### CSS-16 [low] 侧栏三条 `:hover` 规则没有触摸守卫：Android 平板上点一下就「粘住」高亮背景（静态推断，真机未验）

- 位置：`app/css/layouts.css:217`（`.rail-fold:hover`）、`:254`（`.rail-nav a:hover{background:var(--panel);color:var(--text)}`）、`:265`（`.rail-acct:hover`）；四个 CSS 文件里 `@media (hover:hover)` / `(pointer:fine)` / `any-hover` **零命中**
- 原因：`.rail` 只在 `min-width:700px and max-aspect-ratio:184/100` 出现（`responsive.css:108-109`），这一档同时覆盖 **Android 平板 / 折叠屏展开**（触摸设备）。触摸设备上 `:hover` 在 tap 后不会自动解除（Chrome/WebView 的「sticky hover」），要等下一次 tap 到别处才消失。
- 可复现（真机需复验；本机 Chrome 触摸模拟不做 sticky hover，故标静态推断）：平板 1024×768 打开 → 点侧栏任一导航项 → 该项同时带 `.on`（accent 实底）与 `:hover`（`var(--panel)` 半透明白）两层背景；再点别处才恢复。
- 影响：侧栏当前项在点击后叠加一层 `--panel`，视觉上比设计的 accent 实底更亮/更灰一点；`.rail-acct` 的边框同样会粘住 `--accent-soft`。属观感瑕疵，不影响功能。
- 建议：给 hover 加能力守卫（桌面的鼠标行为不变，触摸设备直接跳过）：

```css
@media (hover:hover) and (pointer:fine){
  .rail-fold:hover{background:var(--panel);color:var(--text)}
  .rail-nav a:hover{background:var(--panel);color:var(--text)}
  .rail-acct:hover{border-color:var(--accent-soft)}
}
/* 触摸设备改用 :active 给即时反馈 */
@media (hover:none){
  .rail-nav a:active{background:var(--panel)}
  .rail-fold:active{background:var(--panel);color:var(--text)}
}
```

### CSS-17 [low] 桌面桥注入的 `.topbar{padding-right:…!important}` 覆盖了顶栏的居中公式，问候语右边界比内容列窄 108px（实测，跨端交叉）

- 位置：`desktop/bridge.js:214`（注入 `.topbar{padding-right:calc(142px)!important}`）与 `:219`（`.np-inner{padding-right:calc(138px)!important}`）与 `app/css/responsive.css:94-97`（`.topbar{padding-left/right:max(var(--pad-x), calc((100% - var(--content-max))/2))}`）
- 原因：桥用 `!important` 把顶栏右侧内边距钉成常量 142px（给窗口按钮让位），而页面内容列用的是「多余宽度减半」的居中公式。宽屏下两者算出的右边界不同。
- 可复现（实测 1280×800，注入桥的同等规则后读 rect）：

  | 元素 | left | right |
  |---|---|---|
  | `.topbar` | 68 | 1280（`padding-left:34px`、`padding-right:142px`） |
  | `.hello`（问候语块） | 102 | **1138** |
  | `.page` 内容列 | 102 | **1246** |

  即「晚上好，欢迎回来」这一块的右边界比下方所有内容窄 108px，标题的省略号会比内容列提前触发。1920×1080 同样（hello 右 1778 vs 内容右 1715 —— 方向反过来，宽 63px，因为此时窗口按钮完全在内容列之外、142px 反而成了多余的缩进）。
- 影响：桌面端顶栏与正文左右不对齐，且随窗口宽度**方向互换**（窄时内缩、宽时外扩），属「宽屏信息架构」这套本来要收敛的东西里唯一没收敛的一条线。
- 建议：桥里改成「在居中公式基础上再叠按钮宽度」，而不是替换：

```js
/* desktop/bridge.js 注入的 CSS 改成 */
.topbar{
  padding-right:calc(
    max(var(--pad-x, 34px), (100% - var(--content-max, 1240px)) / 2)
    + ${TB_EDGE + TB_BTN * 3 + TB_GAP * 2 + 10}px
  )!important;
}
```

  （`.np-inner` 那条同理：改用 `var(--np-pad-x)` 叠加，不要写死 138px，否则 CSS-06 修好 `--safe-t` 之后这里仍会错位。）

> 说明：CSS-17 的最终判定在 desk-rev 的 DES.md（桥/桌面端归他），此处只记录 CSS 侧的度量证据。

## 断点矩阵（每个宽度区间生效的关键规则与已知风险）

> 判据组合：`min-width` × `aspect-ratio`（`184/100` 与 `185/100`）× `orientation` × `max-height:560px` × `horizontal-viewport-segments`。以下 ar = 视口宽/高。

| 区间（宽度） | 同时要求的条件 | `--rail-w` | `--pad-x` | `--content-max` | `--grid-cols` | `--sheet-max` | 导航形态 | 已知风险 |
|---|---|---|---|---|---|---|---|---|
| < 360 | — | 0 | 14px | 100% | 2 | 100% | 底部胶囊 56px | `.row .r-fmt` 隐藏（有意） |
| 360–599 | — | 0 | 18px | 100% | 2 | 640px | 底部胶囊 62px | 手机主档；`.toasts.bottom` 底 146px / dock 顶 138px → 间隙 8px（实测足够，动画结束态无遮挡） |
| 600–699 | — | 0 | 22px | 660px | 3 | 560px | 底部胶囊 | `.np-sheet` 改居中限宽（`:264`）；`#rail` display:none → `data-rail` 遗留值无害 |
| ≥700 且 ar ≤ 1.84 | `max-aspect-ratio:184/100` | 138px（mini 时 68） | 26px | 1100px | 3 | 720px | **左侧栏** | 顶栏三颗按钮隐藏（`:121`）；dock 改贴底 13px；播放页两栏 |
| ≥1180 且 ar ≤ 1.84 | 同上 | 150px（mini 68） | 34px | 1240px | 4 | 820px | 左侧栏 | 设置页两栏（`.set-cols` grid）；`data-rail` 默认按 ≥1180 展开（JS `:3883` 起） |
| ≥1500 且 ar ≤ 1.84 | 同上 | 150px | 34px | 1360px | 5 | 820px | 左侧栏 | 1920×1080 实测内容列 1360、左右各 205px 留白（正常） |
| 700–1179 且 ar ≤ 1.84 | `+max-width:1179` | 138/68 | 26px | 1100px | 3 | 720px | 左侧栏 | 设置页单栏限宽 820px（`:224`） |
| **ar ∈ [1.84, 1.85)** | **无任何档命中** | **0** | **22px** | **660px** | 3 | 640px | **底部胶囊** | **CSS-01：桌面 16:9 窗口掉回手机布局（1920×1040 实测）** |
| ar ≥ 1.85（任意宽） | `orientation:landscape and min-aspect-ratio:185/100` | 0 | 14px | 100% | 2 | 100% | 底部胶囊 54px | **CSS-03：桌面矮窗口（1280×540）也被吃进这一档**；CSS-10 挖孔错位 |
| ar ≥ 1.85 且 height ≤ 560 | `+max-height:560` | 沿用上档 | 14px | 100% | 2 | 100% | 底部胶囊 | 播放页两栏、封面按高度反推；桌面 1280×540 误命中 |
| `horizontal-viewport-segments:2` | 折叠屏分段 | 不变 | 不变 | 不变 | 不变 | 不变 | 不变 | `.np-inner` column-gap 最大 36px；`.page` 左右各 +12px（只有这条，`padding` 覆盖了 `.page` 的居中公式） |
| `prefers-reduced-motion:reduce` | — | — | — | — | — | — | — | 全局 `transition-duration:.001ms`；液态玻璃折射 `url(#lg-warp)` 被 `!important` 降级 |

**断点空档/重叠结论**：宽度轴（359/360、599/600、699/700、1179/1180、1499/1500）全部首尾相接、无空档无重叠；**唯一的空档在宽高比轴 1.84–1.85**（CSS-01）。另有一处**逻辑重叠**：`ar ≥ 1.85` 与 `min-width:700` 的平板档互斥（正确），但 `ar ≥ 1.85` 与 `max-height:560px` 是交叉判据、可同时命中（有意，但会连桌面一起收，见 CSS-03）。

## 对比度实测表

> 方法：CDP 注入脚本，先对前景色/背景色逐层 `alpha` 合成（含 `--panel`/`--accent-soft`/`--gold-bg` 等半透明层与渐变取末色），再按 WCAG 2.1 相对亮度公式算比值。阈值：正文 4.5:1，≥18.66px 粗体或 ≥24px 4.5:1 可用 3:1。表中「实测」列来自真实渲染，不是手算。

| 元素 | 字号 | 深色主题 | 浅色主题 | 浅色结论 |
|---|---|---|---|---|
| `--text` 正文 | 12–15px | 20.11 | 15.85 | PASS |
| `--text2` 次要正文 | 10–11.5px | 7.77 | 4.87 | PASS |
| `--text3` 标签 | 8–10.5px | 5.32 | **3.56** | **FAIL**（CSS-11） |
| `--lyric-dim` 歌词非当前行 | 11–19px | 6.26 | 5.95 | PASS |
| `--lyric-tr` 歌词译文 | 11.5px | 5.32 | 5.20 | PASS |
| `--gold` VIP 金（纯底） | 8–9px | 12.62 | 5.02 | PASS |
| `--gold` on `--gold-bg` 角标 | 8–9px | 10.13 | **4.41** | **FAIL**（CSS-12） |
| `--warn` 警告文案 | 10.5px | 9.46 | 5.12 | PASS |
| `.about-note`（`--text2`） | 10px | 7.72 | 4.86 | PASS |
| `.rail-nav a:not(.on)`（`--text2`） | 13px | 7.05 | 4.91 | PASS |
| `.rail-acct .who i`（`--text3`） | 9.5px | 4.57 | **3.65** | **FAIL**（CSS-11） |
| `.segmini button`（`--text3`） | 10.5px | 4.81 | **3.64** | **FAIL**（CSS-11） |
| `.dock .meta span`（`--text3`） | 10px | 5.34 | **3.55** | **FAIL**（CSS-11） |
| `.btn.solid` 文字 on `--accent` | 12–13px | 8.71 | **2.20** | **FAIL**（CSS-02） |
| `.cmt-go`「发送」 on `--accent` | 12px | 8.71 | **2.20** | **FAIL**（CSS-02） |
| `.rail-nav a.on` on `--accent` | 13px | 8.71 | **2.20** | **FAIL**（CSS-02） |
| `.np-ctl .main` 播放钮（渐变） | 13px | 12.27 | **1.56** | **FAIL**（CSS-02） |
| `.np-ctl .c.mode .tag`（7.5px） | 7.5px | 9.13 | **1.91** | **FAIL**（CSS-02） |
| `.chip.on` 选中 chip | 11px | 6.85 | **1.72** | **FAIL**（CSS-02） |
| `.np-vip` 角标 | 9px | 10.13 | 4.41 | 见 CSS-12 |
| `.tabbar a`（9px） | 9px | 19.52 | 15.71 | PASS |

**动态取色（`applyPaletteFrom`）实测扫描**：`h` 每 15°、`s` 42–88%、`l` 56–72%（深色）/ 34–50%（浅色）共 1080 组/主题，`--accent-ink` 与 `--accent` 的对比度：**深色 437 组（40.5%）< 4.5:1，最差 1.24:1（h=60,l=62,白字）；浅色 515 组（47.7%）< 4.5:1，最差 1.31:1（h=60,l=50）**。根因是 `app.js:453` 的 `l > 62` 阈值与色相无关。

## 已检查且干净的方面

- **1.3.0 声称的三处布局修复全部真实落地**（与组长结论一致，独立复核）：`responsive.css:358` `.np-lyric .ln:nth-child(3){display:flex;justify-content:center}`（实测 1024/1180/1280/1500/1600 宽下第 1/2/3 行 `textCenter === lineCenter`，如 1280 下 958/958）；`layouts.css:286` `html[data-rail="mini"] .rail-brand{justify-content:center;padding:0}`（实测 mini 态 brand/nav/acct 中心全为 34px@700–1024、75px@1280）；`min-height:0` 全套（`.app:284`、`.view:297`、`.np-inner:506`、`.np-lyricbox` 的 `calc()` 版本、`.np`:648、`responsive.css:330/505`）。
- **`min-height:auto` 网格溢出**：宽屏播放页 `.np-lyricbox{align-self:stretch;min-height:0}` 已修；实测 700×480 / 844×390 / 1024×600 / 1280×800 / 1600×900 / 1920×1080 六档展开前后 `.np-inner` `scrollHeight === clientHeight`（溢出 0），`.np-lyricbox` 与 `.np-seek` 无重叠（`overlap_lyric_seek = 0`）。
- **`.np-ctl` 居中**：`responsive.css:365` `margin:8px auto 0` 生效，实测宽屏 `.np-ctl` 在右栏内居中（1280：657~1117，右栏 631~1142，两侧对称 26/25px）。
- **宽屏隐藏顶栏三颗按钮**：`responsive.css:121` `.topbar .tb-btn{display:none}` 实测在 700/1024/1180/1280/1500/1600/1920 全部 `display:none`，手机 390/360/600 全部 `display:grid`（无泄漏）。
- **`html[data-rail="mini"]{--rail-w:var(--rail-mini)}` 确实写在断点内**（`responsive.css:134`，在 `min-width:700 and max-aspect-ratio:184/100` 块里）：实测 390×844 手机会话保留 `data-rail="mini"` 时 `--rail-w` 仍为 `0px`、`#rail` `display:none`（无空白残留）。
- **`--rail-w` 单变量驱动**：`.app` padding-left、`.dock` 左右 padding、`.bottom-scrim` left 三处都读同一变量，实测结束态完全同步（1280 展开：rail 150、`app.padding-left` 150、`dock.padding-left` 184；收起：68 / 68 / 102）。
- **CSS 变量差集**：59 个定义 × 66 个使用，除 `--anim`（`base.css:51`，注释已明确记录是「有写入无读取」的刻意保留）外**无死定义**；`--c`/`--cover-size`/`--ln-size`/`--lyric-size`/`--p` 五个「使用但未定义」全部由 JS 在 `app.js:5702/3275/2340/398/4282` 写入，链路完整。
- **类名差集**：CSS 里 220 个类 token，经「HTML `class=` 字面量 + JS `classList.*` + JS 模板字符串 + JS 动态拼接（`rowHTML`/`gridHTML`/`artHTML`/`c-card` 等）」双向核对，只有 `.login-opt`/`.hero-cap`/`.r-al` 三处判死（CSS-14），其余全部有产出方 —— 包括容易误判的 `.hi`/`.vip`（`app.js:594` 动态拼接）、`.c-art`/`.th`/`.pl`（`artHTML(t,'c-art')` 等参数化传入）、`.perf-low`（`index.html:69` 内联脚本 + `perf.js:86`）、`.kb-open`（`MainActivity.java:220` 注入）。
- **z-index 层叠**：`ambient 0 / grain 1 / app 2 / topbar 3 / scrim 15 / tabbar 19 / dock 20 / rail 22 / np 60 / sheet-mask 80（cmtMask 81）/ np-sheet 81（cmt 82）/ pickMask 88 / pickSheet 89 / toasts 90 / modal 120` —— 单调无冲突；桌面窗口按钮 99999（`desktop/bridge.js:169`）压过 np(60) 与 modal(120)，与 1.3.0 声称一致。
- **`prefers-reduced-motion`**：`responsive.css:662-687` 两段齐全 —— 折射 `url(#lg-warp)` 用 `!important` 降级、`animation-duration/transition-duration` 全局 `.001ms`、`.ambient i` 动画与 `.grain` 关闭。
- **低配模式（`html.perf-low`）**：`responsive.css:607-649` 覆盖 13 类元素的 `backdrop-filter:none!important`、氛围光换成纯 radial-gradient（不再挂 46px 滤镜，与 1.2.3 声称一致）、`.np*` 的 `will-change:auto!important` 压过 base.css 的按需提升。
- **动画性能要点**：`.ambient` 已去掉父层 76px 模糊（`base.css:218-226` 注释与实现一致）、`.grain` 普通模式降 opacity 且无 `will-change`、`.np`/`.np-sheet` 的 `will-change` 由 `liftWhileAnimating()` 按需挂（`app.js:3129`，实测 9 个调用点覆盖 np/npBg/npMask/npQueueSheet）、`dock-prog`/`np-seek fill` 用 `scaleX` 而非 `width`。
- **`.np-sheet` 收起位移**：`base.css:783` `translateY(calc(100% + 40px))` 与 `responsive.css:275` 的 `translate(-50%, calc(100% + 40px))` 都带 40px 绝对余量，`101%` 露顶那个坑两处都已修。
- **安全区变量**：`MainActivity.java:215-218` 把真实 insets 写成 `--safe-t/b/l/r`（px），CSS 侧 `base.css:35-38` 用 `env()` 兜底；实测注入 32/44/21px 后，`.topbar`、`.dock`、`.np-actions` 按变量让位（手机档正常，宽屏档见 CSS-06）。
- **`app/index.html` 结构**：`<section class="np">` 上有 `inert` + `aria-hidden="true"`（`:671`），`app.js:3411/3434` 开合时正确移除/补回；5 个 `.sheet-mask` 与 6 个 `.np-sheet` 的 id 与 CSS 一一对应，无孤儿。
- **`manifest.webmanifest`**：`display_override`、`start_url`、`scope`、三个 icon（192/512/512-maskable）全部指向存在的文件（`app/assets/icons/` 实测存在）；`theme_color:#07070b` 与 `index.html` 内联脚本首帧设的值一致。
- **仓库内三份 CSS 副本一致**：`app/css/*` 与 `android/app/src/main/assets/www/css/*`、`desktop/dist/css/*` 逐文件 `diff` 完全相同（`index.html` 在 `desktop/dist` 有桥接注入差异，属构建产物预期）。

## 未能验证的部分

- **真机 Android WebView 的渲染差异**：本机用 Chrome 159 headless 实测，`color-mix()`（26 处）、`:has()`（5 处）、`linear()` 缓动（`--ease-inout`，20 处引用）、`@property`（3 处）在 Chrome 全部支持；但 `minSdk 24` 的老 WebView（Android 7）对这些特性支持参差 —— 静态推导：`@property` 不支持时 `--accent` 退回字符串替换（丢过渡，注释已说明），`color-mix`/`:has` 不支持时相应规则整条失效（`.np-sheet::before` 底色、四层面板降玻璃成本、`.eq-bands` 底色会没有），但这些设备上的实际观感无法在本环境确认。标「未能确认」。
- **iOS WKWebView**：项目未出 iOS 包，未评估。
- **折叠屏 `horizontal-viewport-segments:2`**：本机 Chrome 无真实双屏分段环境，只做了选择器存在性核对（`responsive.css:535-538`），未实测分段下 `.np-inner` 的 `column-gap` 与 `.page` 的 +12px 是否会与 `--content-max` 居中公式打架。标「未能确认」。
- **桌面端真实窗口（Tauri WebView2 / WebKitGTK）**：窗口按钮注入（`bridge.js` 的 `!important` padding-right）在真实 WebView 里的表现只做了 CSS 层模拟（注入同等规则），实测 1280×800 下 `.np-inner` 内容右边界从 1236 收到 1142、`.np-actions` 右边界 1186（比内容区多 44px），推断桌面端播放页「评论/详情/下载」三按钮会右溢 44px；真实 WebView 未跑，标「未能确认」。
- **`--glass-strength:0`（`html.lg-off`）路径**：静态核对 `base.css:1611-1621` 规则存在、`app.js:382` 会挂类，但未逐个元素验证退化后是否露出透明底（需真机看玻璃层）。标「未能确认」。
- **动画掉帧量化**：本环境无 GPU/帧时间采样，`backdrop-filter` 层数与 `.ambient`/`.grain` 的实际 fps 影响只能引用代码注释里的历史实测（平板 30 帧），未重新测量。
