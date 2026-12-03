# 更新记录

**简体中文** | [English](./docs/en/CHANGELOG_en.md)

版本号唯一来源是根目录 `version.json`，构建脚本会自动同步到
Gradle / Java / 网页 / Service Worker 缓存名（`app/sw.js` 的 `CACHE`）几处。

---

## 1.4.2 — 第十九个版本

<!--
  格式约定（与 1.4.0 / 1.4.1 相同）：
  第一个 --- 之前是 Release 正文摘要，只认「### 小节标题」和「- 列表项」；
  --- 之后是技术详情，只留仓库里给人读，不进 Release。
  这里**不写 ### 小节标题**：生成器自己会加 "## 本次更新"，
  再写一个同名小节就重复了。摘要直接列条目即可。
-->
- 修复桌面端播放页收起时，右上角的最小化/最大化/关闭按钮被顶到屏幕外、点不到
- 修复英文界面下歌曲详情面板的歌名/歌手/专辑/简介被当成界面文案翻译（「深」变 Dark）
- 修复「歌曲详情」里「技术信息」「知道了」两句漏英文词条，英文界面蹦中文
- 修复听歌识曲按钮在在线功能未启用时仍显示，点完录 6 秒才报错
- 补齐 30 条从没被翻译过的界面文案（扫码登录 / 播放设置 / 状态栏歌词设置 / 关于页 / 更新安装）
- 修复测试的 skip 豁免是全局开关，一次放行全部 8 条（含 3 条元测试）
- 修复专辑发行日期在英文界面下仍显示中文格式

---

## 1.4.2 详情（技术记录）

> **本次依据**：`docs/code_review_record/zh/代码审查_1.4.1.md`（**Hy4 Flash** 出品，
> 15 条：2 high / 8 medium / 5 low，另有 2 条待确认），逐条复核后全部落地。
> 报告本身也纠正了我上一轮的一处实测结论（顶栏对齐「改完实测完全重合」只量了
> 播放页打开态），下面 ① 记了完整复盘。
>
> **这一版的主线不是「又修了 15 个 bug」，而是三道防线自己漏了** ——
> 报告第 7 节那句总结说得很准：剩下的问题不在「功能写没写」，
> 而在①宣称的效果有没有覆盖默认状态、②新数据容器有没有进远程数据剪枝名单、
> ③护栏自己有没有被豁免口子绕过。这一版的修法就是照着这三条来的。
>
> **先说一处方向性判断**：报告 M-3 只点名了「技术信息」「知道了」两句漏翻，
> 我按它给的建议补了 i18n 抽取逻辑（扫模板串里的 HTML 文本节点），
> 结果一次暴露出 **30 条**从没被扫描过的静态文案 —— 不是 2 条，是 30 条。
> 这说明 M-3 的根因比报告写的更深：不是「漏了两个词条」，
> 是「整类写法从来没进过采样范围」。下面 ③ 展开。

### ① 桌面端窗口按钮被顶出屏幕（H-1 + M-2）

- 现象：桌面端启动后（播放页默认收起），右上角三颗窗口按钮**看不见也点不到**。
  `tauri.conf.json` 是 `"decorations": false`，这三颗是唯一的关闭入口 ——
  用户只能靠任务栏右键或 Alt+F4 关窗口。这不是观感问题，是功能性故障
- 根因：`alignTitlebar()` 的可见性判据写错。它只判了「有尺寸 + `bottom > 0`」，
  而 `visibility:hidden` 和 `transform` **都不影响 `getBoundingClientRect()`**。
  收起态的 `.np` 靠 `translateY(calc(100% + 40px))` 被移到视口下方，
  rect 仍有宽高（34×34）、`bottom > 0` 也成立 —— 于是它被当成基准，
  算出 `top=720px`，而窗口可视高度只有 673px
- **为什么我上一轮没发现**：CHANGELOG 1.4.1 写的是「改完实测两者中线均为 162.5px，
  完全重合」。那个实测是在播放页**打开**状态下做的，而播放页打开时 `#npMore`
  确实在视口内。默认收起态没测 —— 这是本版唯一被实测证伪的「已修」宣称
- 修法：三道判据缺一不可 —— `offsetParent === null`（排除隐藏）、有尺寸、
  **完整落在视口内**（`r.top >= 0 && r.bottom <= innerHeight`）。第三道是 H-1 的真因
- 顺带修 M-2：去掉 `Math.max(0, …)` 钳位。它会把「基准选错」静默变成「贴顶」，
  看起来只是没对齐，排障时看不到真因。同时给 800ms 轮询加 `visibilityState` 门
  （标签页不可见时 rAF 不执行，轮询会持续入队空转），并在 `beforeunload` 里
  `clearInterval` —— 句柄存模块级变量，以前那个定时器永远不停
- **验证**：用无头 Chrome 做了真实布局复现（复刻 `.np` 收起态的 CSS 与 `.topbar`
  结构），断言「选中的基准必须完整落在视口内」且「算出的 boxTop 必须让按钮
  留在窗口里」。变异测试：删掉「视口内」那道判据 → 用例立刻红

### ② 详情面板远程数据被翻译（H-2，老病灶第三次复发）

- 现象：英文界面下打开歌曲详情，歌名「深」变成 "Dark"、歌手「下载」变成
  "Downloads"、专辑「全部」变成 "All"、简介「无损」变成 "Lossless"
- 这是同一根因**第三次**复发：1.3.8 B-1 修了播放页歌名、1.4.0 B-2 修了 toast 歌名、
  1.4.1 新增的详情面板又一次把远程数据交给 i18n 观察器。
  `i18n.js` 文件头明确承诺「不翻译用户在听的内容」，三次打脸
- 根因不是「忘了加某个 selector」，而是**手动维护 SKIP_SEL 这个模式本身不可持续**：
  每新增一个装远程数据的容器，就多一次遗忘机会
- 修法：给四个远程字段（歌名 / 歌手 / 专辑名 / 专辑副行）加 `data-i18n-skip`，
  简介正文改走一个新的 `setMaybeRemoteText(el, text, isRemote)` ——
  写上游文本前挂属性、写本地界面文案前**先摘掉**属性。
  顺序不能反，观察器看的是写入那一瞬间的状态
- **报告 H-2 提示的副作用我照做了**：给 `[data-body]` 无脑挂 skip 会让
  「本地文件没有在线简介。」这类本地占位文案在英文界面下保持中文。
  所以要按来源切换，而不是在模板上写死 —— 那 6 条本地文案的英文词条必须留着
- **验证**：jsdom 复现报告里的双通路（innerHTML 首屏 + textContent 异步），
  逐字段断言属性存在；另有一条元测试守住「`data-i18n-skip` 必须真的在
  SKIP_SEL 里」（挂了属性但名单里没有，等于没挂）

### ③ i18n 覆盖率测试的盲区（M-3，实测扩到 30 条）

- 报告说的是「『技术信息』『知道了』漏英文词条」，并指出根因在抽取逻辑：
  `tests/i18n.test.js` 只认**引号字符串字面量**，而这两句写在反引号模板串的
  HTML 里（`<summary>技术信息</summary>`），两个循环都不命中，
  于是「模板串里写死的中文」这一类**从来没进过采样范围**
- 我按建议补了抽取（先切出反引号模板串 → 把 `${…}` 挖成占位 → 再找 `>中文<`），
  补完之后一次暴露 **30 条**：
  扫码登录弹窗、播放设置面板（分享 / 复制链接 / 音量与音质）、
  状态栏歌词设置（颜色 / 外观 / 位置 / 锁定 / 恢复默认位置 / 使用这个颜色）、
  关于页四段说明、更新安装弹窗（下载完成 / 去安装 / 稍后）、
  通用按钮（取消 / 确定 / 复制）、文件位置提示……
  这些在英文界面下**一直**回落中文，只是没有测试看得见
- 全部补齐英文词条。另外「加载更多」（搜索页那个按钮）是唯一一处真的裸文本，
  顺手包上 `esc(TT(...))`
- **踩到的坑记一下**：第一版抽取直接对整个源码扫 `>…<`，把
  `good.length > 1 ? '歌手简介' : …` 这种比较语句也算成了文案。
  改成只在模板串内部扫才对。反过来，模板串里的 `${…}` 必须先挖掉 ——
  表达式里的尖括号会让边界切错

### ④ 测试护栏自己的豁免口子（M-4）

- 报告 M-4 说得最狠也最对：1.4.0 立了「有 skip 就红」的闸（N-8），
  但豁免写成了 `RIPPLE_ALLOW_SKIP=1` —— 一个**全局布尔开关**。
  一开就把全部 8 条放行，包括 jsdom 缺失导致的 3 条**元测试**。
  而 `build.yml` 的注释自称是「条件豁免……jsdom 那 8 条依旧会判红」，
  与实现直接矛盾。实测：不加开关 exit 1，加开关 exit 0，8 条全过
- 修法：换成**数字阈值** `RIPPLE_MAX_SKIP`（默认 0）。
  CI 只在「chromium 装不上」时设 `RIPPLE_MAX_SKIP=2`，
  只够放行卡拉OK/封面两条真浏览器用例，物理上不可能顺带放过 jsdom 那 8 条
- 同时把两类环境依赖**分开报告**：先按行首 `﹣` 数出 jsdom 段的 skip 条数，
  报错时分别写「i18n 段 N 条：缺 jsdom」与「其余多为缺 Chrome」。
  以前排障要从 327 行日志里自己数
- **验证**：实测三档 —— 无 jsdom（8 条 skip）exit 1；`RIPPLE_MAX_SKIP=2`
  仍是 exit 1（这正是旧开关会放过去的形态）；`RIPPLE_MAX_SKIP=99` exit 0

### ⑤ 听歌识曲的状态分裂（M-1，沿袭 N-4）

- 现象：Android 上点识曲 → 权限弹框期间转屏 / Activity 重建 → 原生侧调
  `__rippleMicLost()` 复位 → 按钮看起来能点了 → **再点没反应**
- 根因：`busy` 是 `bindIdentify()` IIFE 里的闭包局部变量，而
  `window.__rippleMicLost` 定义在全局作用域，只能清 DOM 的 class/disabled，
  碰不到 `busy`。结果是「视觉 idle、逻辑 busy」，`runIdentify` 一进来就被
  `if (busy) return` 吞掉
- 修法：把定义搬进闭包，直接调 `setBusy(false)`（DOM 与 busy 一起复位）。
  全局保留一份 DOM-only 兜底 —— 因为 `bindIdentify` 在 `!R.available()` 时会
  提前 return，那时闭包版根本没被定义，原生侧照样可能调过来
- **验证**：断言闭包版必须调 `setBusy(false)`；变异测试删掉那一行 → 红

### ⑥ 听歌识曲按钮「点了必失败」（N-15，1.4.0-2 就报了，一直没修）

- 现象：在线功能未启用（`mode === 'none'`）时，识曲按钮**照样显示**。
  用户点下去录满 6 秒，最后一步才抛「在线功能未启用」——
  白等一轮，还以为是识别不准
- 根因：`available()` 只回答「能不能采到声音」（引擎 / 麦克风 API / 桌面端排除），
  从来不判「采完之后往哪儿送」。而 `audioMatch()` 里对 mode 有硬判据，
  两处判断各说各的
- 修法：`available()` 补一条 —— mode 必须是 `native` 或 `proxy`。
  判据刻意与 `audioMatch()` 保持一致：UI 层决定「显不显示按钮」时
  必须能独立回答这个问题，不能靠「先显示、等报错」
- **验证**：新增三条用例（none 时不可用 / proxy 可用 / 桌面桥齐全时可用）；
  变异测试删掉这条判据 → 红

### ⑦ 三端 id 校验的守护缺口（M-6）

- 报告做的变异测试很值得记：把 Java 里 `if (!aid.matches("^\d+$"))` 改成
  `if (false)`，`release-1.4.1.test.js` 的 19 条**依旧全绿**
- 为什么这条重要：`album_detail` / `artist_detail` 的 id 会拼进上游 URL 路径
  （`v1/album/<id>`），不校验就能靠 URL 归一化跳出白名单
  （comments 当年就踩过 `1../../logout`）。三端各有一道，
  正是「不依赖单一防线」，那每一道都该有守护
- 修法：在「三端都有实现且路径一致」用例里加三端断言。
  **这里我自己踩了两次坑**：
  ① 第一版对整个文件做 `.includes()` —— Java 里 comments 等三处都有同样的
  `matches("^\d+$")`，只改坏 album_detail 那处，整文件搜索**依旧命中**，假绿；
  ② 第二版切 400 字符窗口，但 server.js 的 album_detail 块只有 150 字符，
  窗口越界圈进了 artist_detail 的校验，同样假绿。
  最终判据是「窗口在下一条 `case` 之前截断」，且只要求块内出现 `\d+` 或
  `is_ascii_digit`，不锁死反斜杠层数（锁死层数就是第一次写错的坑）
- **验证**：三端**逐端**做变异 —— Java / server.js / netease.rs 各改坏一处，
  三次都真的变红

### ⑧ 其余几处（L-1 / L-2 / L-3 / M-7）

- **L-1 `hsl2rgb` 死代码**：同一个 IIFE 里有两处定义，前一处（W3C 标准式）
  被后一处覆盖成死代码。删掉死代码，但把前一处唯一的优点补回来 —— **hue 归一化**
- 报告对用户转述的「hsl2rgb 偏色」做了更正，我复核同意：原报告举的
  `h=-30` 实测两版**等价**，真正偏色的是 `-120`（k/f 简化式在负 hue 下取模仍为负）。
  当前四个调用点 hue 均非负（`hashHue` 恒返回 0..359），所以**当前无 bug**，
  但归一化只有一行，是颗该拆的雷
- 验证：归一化后与 W3C 标准式在 `-720..720` 全区间逐值相等；
  反向锚点确认不归一化时 `-120` 确实偏色（证明归一化不是摆设）
- **L-2 日期 locale**：专辑发行日期用了无参 `toLocaleDateString()`，跟随宿主系统
  locale。中文系统的 WebView 默认 zh-CN，于是英文界面下这一格显示 `2020/5/17`，
  与旁边已翻成英文的标签明显不搭。改成按 `I18n.lang` 显式选 locale。
  日期串里只有数字和斜杠，i18n 观察器没法把它转格式，只能从源头给对
- **L-3 macOS 编译**：`prefer_opaque` 原先只声明了 windows / linux 两份，
  macOS 上是**未定义变量**，`cargo build` 直接报 `cannot find value`。
  当前 CI 不构建 macOS 所以发版不受影响，但 README 写了
  「matrix 补一行 macos-latest 即可」的恢复路径 —— 一照做就会红。
  补上 macos 分支（默认 false，与「有合成器的 Linux」同一档），
  再加一条 `#[cfg(not(any(...)))]` 兜将来任何新平台
- **M-7 jsdom 钉版本**：CI 原先 `npm install jsdom` 不写版本，每次拉最新 major。
  jsdom 改过 `runScripts` / `resources` 的默认行为 —— 一旦 breaking，
  8 条回调层用例会整体变红或假绿，而根因和 Ripple 代码无关。
  钉到 `jsdom@26.1.0`（本机验证过的版本），注释写明升级需本机跑一遍测试

### 测试与护栏

- JS 测试 327 → **377** 条（新增 `tests/release-1.4.2.test.js` 27 条、
  `tests/strip-comments.test.js` 21 条、`recognize.test.js` +2 条；另在
  `release-1.4.1.test.js` 里扩了 id 校验断言但不加用例数，
  `i18n.test.js` 补抽取逻辑后仍是 30 条）
  - 本机带 jsdom 实测：`tests=377 skipped=0 fail=0`
- **9 组变异验证，全部真的变红**（不是摆设）：
  恢复 `Math.max` 钳位 / 删掉「视口内」判据 / 删掉歌名 `data-i18n-skip` /
  删掉闭包版 `setBusy(false)` / 删掉「技术信息」词条 / 删掉 macOS 分支 /
  去掉 jsdom 版本号 / 删掉 `available()` 的提交链路判据 / 加回第二处 `hsl2rgb`
- 另外三端 id 校验各做一次变异（Java / server.js / netease.rs），三次都红
- `node scripts/check-manifest-consistency.js` 全绿
- `node scripts/version-facts.js --assert` 全绿（8 处副本一致）

---

## 1.4.1 — 第十八个版本

<!--
  格式约定（与 1.4.0 相同）：
  第一个 --- 之前是 Release 正文摘要，只认「### 小节标题」和「- 列表项」；
  --- 之后是技术详情，只留仓库里给人读，不进 Release。
  这里**不写 ### 小节标题**：生成器自己会加 "## 本次更新"，
  再写一个同名小节就重复了。摘要直接列条目即可。
-->
- 增加三端歌曲详情：现在能看到专辑简介与歌手简介，不再是只有作者和时长
- 修复 Windows 歌词窗字发虚（1.3.9 之后能打开了，但很糊）
- 修复「歌曲详情」底部按钮条与评论区分节标题没有和主体同一种液态玻璃（以前都是浮在玻璃上的一条浅色实心带）
- 增加评论区「加载更多」：以前只显示第一页，且没有任何提示说还有更多
- 修复桌面端播放页「更多播放设置」按钮与窗口的最小化/最大化/关闭没对齐
- 修复 Linux 上没有合成器时歌词窗变成一块黑板

---

## 1.4.1 详情（技术记录）

> **本次依据**：用户报的问题，分三轮汇总。
> ①「Win11 精简版上可以打开歌词了，但会很糊，手机版没有这个情况」；
> ②「当前歌曲内歌曲信息仅显示作者、时长之类的，但不是具体的歌曲简介」；
> ③「知道了这个按钮下面没有主题覆盖」「评论区『精选评论』『最新评论』下方没有主题覆盖」
>   「评论区只显示部分评论，没有加载更多按钮」；
> ④「播放器右上角那三个点『更多播放设置』没有和右边三个关闭/全屏/最小化对齐」；
> ⑤（本轮追加，附截图）「歌曲详细页面下面还是没有和这个页面同液态玻璃」。
>
> ③ 的第一版修法只解决了一半，⑤ 就是它没修干净的表现；
> 具体复盘见下方 ⑤ —— 那里记了为什么第一次的「半透明 + 模糊」方案是真机上仍然发白的原因。
>
> **① 歌词糊的根因**（不是 CSS，是窗口合成方式）：
> 透明窗口在 Windows 上会让 WebView2/DirectWrite **关闭 ClearType**、退回灰度抗锯齿 ——
> ClearType 需要知道最终背景色才能做次像素渲染，透明窗口没有确定背景，只能放弃。
> 这是 WPF/WebView2 透明窗口的已知行为，不是本项目独有。
> 我们那份文字描边又雪上加霜：桌面端写死 `0 0 6px`，而 Android 侧是
> `max(2, sizeSp * 0.28)`（15sp ≈ 4.2px）—— 同样一行字，桌面端描边粗约 40%。
> 手机端没有 DWM 合成这条路径，所以不受影响。
>
> **② 简介缺失的根因**（不是 UI 少画一块，是链路上没带 id）：
> `mapSong()` 只保留了专辑名与歌手名两个字符串，把 `al.id` / `ar[].id` 丢了；
> 而 `v3/song/detail` 返回的 `al` 对象里**也只有** id/name/picUrl，
> 没有 description / briefText / publishTime / company（本机逐字段实测确认）。
> 所以简介必须另外打 `v1/album/<id>` 与 `v1/artist/<id>` 两条接口。
> 本机实测（未登录）：专辑简介 426 字、歌手简介 704 字，两条都能拿到。

### ① Windows 歌词窗：改成优先不透明

- **Windows 上优先进不透明窗**：有实底后 ClearType 恢复，字立刻清晰。
  代价是失去「文字浮在桌面上」的观感，换取可读性 ——
  与 1.3.9 那句「为了观感让功能不可用是本末倒置」是同一条原则，
  只是这次不可用的是**看清字**这个最基本的要求
- **Linux 不动**：X11 合成没有 ClearType 这个约束（本项目也不产出 macOS 包），
  用户实测一直正常，不该被一个平台的问题改坏
- 两次创建尝试的透明与否改由 `prefer_opaque` 驱动，`opaque` 标记跟着实际形态走

### ② 歌词文字：阴影跟字号走，实底窗不再叠模糊

- **阴影半径改成跟字号成比例**（0.28 系数，与 Android 的同一公式），不再写死 6px
- **不透明窗下直接关掉高斯模糊阴影**，只留一层极淡投影：
  窗口底色已是纯深色，描边「保证任意背景可读」的唯一用途已经不存在，留着只会更糊
- `applyOpaque()` 切换形态后重画一次 —— 只切 class 不重画的话，
  阴影会停留在旧形态，表现为「窗口是实底了，字还是糊的」

### ③ 歌曲详情：从「只有几个字段」到能读简介

- **曲目对象补 `albumId` / `artistIds`**：这是整条链路的断点，
  没有 id 就没有简介可查。纯新增字段，不影响任何既有逻辑
- **新增 `album_detail` / `artist_detail` 两条命令**（三端 + server.js，路径逐字一致）
- **详情面板重写**：封面 + 标题 + 歌手 + 专辑（含发行日期与唱片公司）+ 专辑简介 + 歌手简介
- 简介**异步加载、先出骨架再填充**：两个请求各要几百毫秒，
  等数据齐了再弹窗会让用户以为点了没反应
- 任一接口失败不影响其它部分，失败原因显示在对应区块内
- 长简介限高滚动（实测 426 / 704 字），保留上游换行（网易云靠空行分段）
- 简介文本走 `textContent` / `createTextNode`，不拼 `innerHTML` ——
  简介是**上游返回的任意文本**，拼串等于把 XSS 面交给第三方接口
- 异步回来时判 `wrap.isConnected`：用户可能在请求飞行期间就关掉了弹窗

### ④ 顺手修掉一个护栏自身的 bug

- **`android/sync-version.sh` 的逐项验收拿错了字段**：
  `SYNC_TARGETS` 遍历原来对每一项都 `grep -qF "$VN"`（versionName），
  但 `app/sw.js` 只承载 **versionCode**（`const CACHE = 'ripple-141';`）。
  它此前一直「通过」纯属侥幸 —— sw.js 里有一句注释写着「听歌识曲（1.4.0）」，
  而当时 $VN 正好也是 1.4.0。这次注释没跟着改，护栏立刻误报成「你没同步 sw.js」
- 修法：不再在 bash 里猜字段，改为向唯一解析器 `scripts/version-facts.js`
  要判据。新增 `--verify-path` 子命令，按各副本自己声明的字段验收，
  并用退出码 2 区分「路径未在 COPIES 登记」与「值不一致」——
  两种缺陷的修法完全不同，合并成一个码就没法给出准确指引
- 一个会误报的护栏比没有护栏更糟：它把真正的漏项淹在噪音里，
  久而久之所有人都学会无视红灯

### ⑤ 弹窗按钮条：从「浮在玻璃上的条」改成玻璃本体的一部分

> 用户报了两轮，第一轮是「知道了这个按钮下面没有主题覆盖」，
> 第二轮截图仍是同一个地方：「歌曲详细页面下面还是没有和这个页面同液态玻璃」。

**第一轮修错了，留下的教训比结论更值得记。**

- 第一轮的根因判断是对的：`.modal-btns` 与 `.cmt-hd` 都用
  `background: color-mix(in srgb, var(--bg) XX%, ...)`，而 `--bg` 是
  **应用背景的不透明实色**（浅色 `#F1EEEA` / 深色 `#07070b`），
  铺在玻璃上就是贴了一条纯色胶带
- 但第一轮的修法只对了一半：改成 `var(--panel2)` + `backdrop-filter`，
  测试变绿了，**真机还是白的**。原因是我漏了一步验证 ——
  `.modal` 自己就是 `.glass`，背景已经是半透明白渐变；
  按钮条再叠一层 42% 白，两层半透明相乘后透光率被压掉一大半，
  于是永远比主体亮一截。而给它再加 `backdrop-filter` 只会更糟：
  它采样的是父级玻璃之下的画面，再模糊一次，结果是更白更糊
- **这次用可度量的方式复现，不再靠肉眼判断**：抽 `index.html` 里真实的
  `lg-warp` 滤镜 + 真实 CSS 做复现页，用无头 Chrome 渲染后采样像素。
  修复前底栏与相邻主体色差 ≈ **100/255**；
  修复后 ≈ **2/255**，肉眼无分层
- 真正的病根是**结构**：只要按钮条是「浮在玻璃上的一块」，它就必须自带
  背景色才能遮住滚下去的文字，而自带背景色就必然与玻璃分层。所以改结构：
  `.modal` 变成纵向 flex，滚动交给新加的 `.modal-body`，
  `.modal-btns` 是**不参与滚动的普通子元素**、背景 `transparent`
- 于是不再需要 `sticky`，也不再需要「不透明底色遮字」——
  按钮条根本不在滚动流里。`min-height:0` 必须写上，
  否则 flex 子项默认 `min-height:auto`，内容再长也不收缩，弹窗会被撑破
- 结构由 `modal()` 统一做 DOM 移动（把 `.modal-btns` 挪出 `.modal-body`），
  **10 个调用点一行都不用改**，也就不会漏改
- 护栏升级：上一版的断言只拦「`--bg` 铺实色」，拦不住「`--panel2` 二次叠加」
  这个真问题。新断言直接锁结构 —— 按钮条必须有 `background:transparent`、
  不许挂 `backdrop-filter`、不许用 `sticky`；`modal()` 必须把按钮条移出滚动区；
  `.modal` 必须 flex 纵向且自己不许 `overflow-y:auto`；`.modal-body` 必须
  `min-height:0`。四个变异（加回 `--panel2` / 改回 `sticky` / 删掉移动 /
  `.modal` 自己滚）全部实测变红

### ⑥ 评论区加载更多

> 用户报「评论区只显示部分评论，没有加载更多按钮」。

- 这不是 bug 而是**功能缺失**：前端只请求一次 `limit=30 / offset=0` 就结束，
  之后再也不请求，界面上也没有任何「还有更多」的提示 ——
  一首 1605 条评论的歌看起来只有 30 条
- 后端三条命令（server.js / Java / Rust）**一直支持** offset / beforeTime 翻页，
  缺的只是前端入口
- 每页 20 条（原 30 太大，一屏塞不完，翻页反而慢）
- 列表底部给明确按钮并注明「还有 N 条」；三种状态各有文案：
  加载中 / 已到底（换成「已经到底了 · 共 N 条」）/ 失败（可点重试）
- 精彩评论与最新评论分成两个容器：「加载更多」只往最新评论里追加，
  否则新评论会接在热评段落之后，看起来像热评的延续
- 翻页状态带 `key`（歌曲身份）与 offset 双重复核：用户在请求飞行期间切歌，
  旧歌的下一页不会被追加进新歌列表（与 L-17 同类的串歌风险，翻页这条路更容易踩）
- `loading` 防重入：连点两下不会用同一个 offset 拉两次导致评论重复

### ⑥-b 评论区分节标题同样融入玻璃

> 用户追加：「评论区也需要融为一体」（附截图，两条分节标题仍是白条）。

- 这一处和 ⑤ 的按钮条**同源但修法不同**，不能照搬：
  「精彩评论 · N」「最新评论 · N」在 `#cmtBody` 滚动容器**内部**，
  原本是 `position:sticky` 吸顶
- 上一版把它和按钮条一样改成 `--panel2` + `backdrop-filter`，真机仍是白条。
  两个原因：
  ① `--panel2` 是 42% 白，叠在已经半透明的 `.np-sheet` 玻璃上，
     两层半透明相乘，透光率被压掉一大半，永远比周围亮一截；
  ② **这里的 `backdrop-filter` 根本不生效** —— 祖先 `.np-sheet` 自己就有
     `backdrop-filter`，形成 backdrop root，子元素采不到 sheet 之下的画面
- ② 是这次实测发现的：做「只加模糊不加背景」与「完全透明」两个变体，
  截图 **md5 逐字节相同**，证明模糊什么都没做。
  也就是说，在这个嵌套层级上「靠模糊遮字」是走不通的
- 于是只剩两条路：保留不透明底（白条来源）或去掉吸顶。
  选后者：`background:transparent` + `position:static`，标题跟着列表滚走
- **为什么不能只去底色、保留 sticky**：吸顶元素必须遮住从下面滚过的东西，
  遮不住就会**两行字直接叠在一起**。这个形态我用长列表 + 真实滚动实测过，
  是三种方案里最差的，所以必须一起去掉 sticky
- 代价：滚动中顶部不再常驻显示「当前在哪个分组」。但热评/最新只是分组标签、
  不是导航控件，滚动中丢失它不影响使用，换来一整块连续玻璃
- 护栏同样升级：`.cmt-hd` 必须 `transparent`、不许 `backdrop-filter`、
  不许 `sticky/fixed`、不许再出现 `--panel2`。两个变异（改回 `--panel2`+模糊、
  只去底色留 sticky）实测都变红

### ⑦ 桌面端顶栏按钮对齐

- 现象：播放页右上角「⋯」（更多播放设置）与右侧窗口按钮（最小化/最大化/关闭）不在一条线上
- 根因：两套元素**各自定位、没有共享基准**。窗口按钮是 `bridge.js` 用
  `position:fixed` 摆上去的（旧写法 `top:0; height:56px`，中线在 28px），
  而页面按钮在正常流里（`padding-top: var(--safe-t)` + 按钮高，桌面端中线约 35~36px）。
  实测差 11.8px
- 先改成两者都用 `var(--safe-t)` 起算，**实测仍差 7px** ——
  页面按钮还受 margin / line-height / 父容器 padding 影响，
  且播放页 `.np-top` 与首页 `.topbar` 结构不同、高度不同，纯 CSS 推不准
- 最终改为**运行时实测**：`getBoundingClientRect()` 拿当前可见顶栏按钮的中线，
  反推容器 `top`。改完实测两者中线均为 162.5px，完全重合
- 测量基准优先取 `#npMore`（播放页打开时它才是可见的），
  否则拿首页顶栏去量，会因为两者高度不同而再次错开

### ⑧ Linux 无合成器时歌词窗降级为实底

- 现象：本机 Xvfb 上跑桌面端，歌词窗是一块**黑色方块**盖在画面左上角
- 根因不是代码，是环境：透明窗口的 alpha 混合**完全依赖合成器**
  （X11 的 `_NET_WM_CM_S0`）。没有合成器时 `transparent(true)` 只能退化成不透明黑底
- 这类环境真实存在：只跑窗口管理器不跑 compositor 的老桌面、精简版发行版、
  远程 X、容器里的 Xvfb。对这些人透明窗不是「不好看」而是**完全不可用**
- 修法：Linux 上加一次探测，拿不到合成器就直接走不透明窗（带深色底 `#0b0b12`）
- **踩了两个坑，都记下来**：
  1. 第一版用 `gtk::Screen::is_composited()`，在真机上 panic：
     `Attempted to initialize GTK from two different threads` ——
     该函数由 tauri 的 worker 线程调用，而 GTK 初始化只能在主线程
  2. 第二版改用 `xprop -root _NET_WM_CM_S0`，但判据写成 `status.success()`。
     **xprop 在属性不存在时也以 0 退出**，于是判据恒为 true、降级从不触发。
     正确做法是检查输出里有不有 `not found`
- 现在判据是「输出非空且不含 `not found`」，并把决策结果写进日志
  （`[LYRIC] 窗口形态决策：prefer_opaque=...`）——
  这类「输入来自外部环境」的判断必须在日志里留痕，否则用户报障时只能靠猜

### ⑨ 构建期产物语法自检（本轮真实事故的防线）

- 事故：`bridge.js` 有一大段 CSS 写在模板字符串里。我改注释时写出了反引号，
  模板字符串被提前终止，整个文件语法错误
- 后果不是「某个样式坏了」，而是**整个适配层一行都不执行** ——
  窗口按钮、`RippleNative` 桥、歌词转发全部消失，界面看起来像功能没了
- 当时构建一路绿灯：`build-frontend.sh` 只复制+替换文本、不解析 JS；
  `cargo` 只编译 Rust；前端测试集里也没有 `bridge.js`。
  最后靠跑起来截图、肉眼发现右上角按钮不见了才查到
- 修法：构建末尾对**产物**（`dist/bridge.js`）做 `node --check`。
  检查产物而不是源文件，因为产物才是真正打进包里的那份
- 做过变异验证：故意写坏反引号，构建立即失败并打印原因

### 测试与护栏

- JS 测试 307 → 327 条（新增 `tests/release-1.4.1.test.js` 19 条）
- 新增护栏全部做过**变异验证**（把 `prefer_opaque` 改回 false、去掉 `isConnected`、
  阴影改回写死 6px、`.cmt-hd` 改回 `--bg` 实色、删掉首屏 footer 拼接、
  `bridge.js` 模板字符串里塞反引号）都能真的变红，不是摆设
- `node scripts/check-manifest-consistency.js` 全绿（命令 25 条三端一致）
- `cargo fmt --check` 干净、Rust 单测 38 通过
- 补 20 条英文译文，英文界面下详情面板与评论分页不再半英半中
- **数字更正（1.4.2 修 M-5）**：本节的测试数原文写的是「308 → 324 条（新增 16 条）」
  与「Rust 单测 35 通过」，与仓库实际（`grep -c '^test(' tests/*.test.js` 求和 =
  307 → 327；`grep -c '#[test]' desktop/src-tauri/src/*.rs` 求和 = 38）不符 ——
  开发过程中测试文件从 16 条扩到 19 条，写文档时没回头改。
  同节下方 1.4.0 写「Rust 单测 21 → 38 条」，两处自相矛盾也是这么来的。
  这些数字是回填的**事实值**，不是当时的预期值

---

## 1.4.0 — 第十七个版本

> **本次依据**：用户提的一个真实痛点 ——「软件里没有听歌识曲，每次都得先打开网易云，
> 又不想为了识曲先看一遍广告」。
> 排查过程：先确认官方 Chrome 扩展「云音乐听歌识曲」走的是
> `POST https://interface.music.163.com/api/music/audio/match`（明文 form，
> 不需要 weapi 加密、不需要登录态），指纹由官方扩展里的 `afp.wasm` 生成。
> 本机（headless Chrome 159）实测：把一段真实音频按 8 kHz 采集 6 秒，
> 生成指纹提交后**四个不同位置全部命中**，接口返回 `type:1` + 歌曲详情。
> 三个坑全部实测踩过并解决：① 必须用 `AudioContext({sampleRate:8000})` 让浏览器
> 做正规重采样（自己写的降采样三组全部 `noMatchReason:10`）；② Android 的
> `file:///android_asset/` 下 wasm 加载不出来，最终用 **blob URL** 解决；
> ③ 浏览器直连被 CORS 挡，网页版必须走 `server.js` 代理。
> **实现与文档**：Deepseek V4.1 Flash。


### 新版亮点

- **三端新增听歌识曲**：点一下采集 6 秒音频，自动识别并放进播放队列。宽屏桌面端在侧栏顶部、深浅色切换左边；手机和窄屏在顶栏
- **三端修复识曲在桌面端完全不可用**：Rust 侧整条命令缺席，点一次报一次「未知命令：audio_match」
- **修复 Windows 桌面端识曲不回退麦克风**：系统环回拿不到音频时直接失败，现在按失败类型决定要不要换通路
- **新增状态栏歌词按播放状态显示**：启动不再残留、只在播放时出现、暂停显示提示并在 3 秒后收起
- **修复播放到没有歌词的歌曲时，状态栏仍显示上一首的歌词**
- **修复 Android 麦克风授权被挂起后识曲永久不可用**：权限弹框不再出现，提示还误导说没授权

### 修复

- **修复 Android 识曲可能无限期转圈**：授权超时兜底被装在了它要守护的那一步之后，等于从未生效
- **修复桌面端读上游响应体没有上限**，异常响应可能把正在放歌的进程直接打崩
- **修复 Android 更新包下载只校验第一跳 https**，302 跳转之后不再校验
- **修复切主题、改字号会把已收起的状态栏歌词重新拉起来**
- **修复英文界面下识别出的歌名被当成界面文案翻译**（识别出「全部 · 深」显示成 All · Dark）
- 三端统一识曲参数校验：`duration` 必须为 6，`sessionId` 拒掉纯连字符
- 修复状态栏歌词在无歌词歌曲上残留、以及暂停后定格在最后一句

### 测试与护栏

- JS 测试 260 → 307 条；Rust 单测 21 → 38 条；`cargo fmt --check` 干净
- 新增检查器 [K] 段：被引用的文件必须存在**且已进 git index** —— 防「发布包里少了整个功能，而所有检查全绿」
- 新增 `tests/run.sh` 的 skip 阈值：关键断言被静默跳过时判红，不再假绿
- 新增 `tests/statusbar-lyric.test.js` 16 条、`tests/recognize.test.js` 17 → 28 条

### 鸣谢

- [userZheng686/wyySongIdentify](https://github.com/userZheng686/wyySongIdentify)（MIT）—— `app/vendor/afp.js` 的指纹计算代码
- [MelodyYuuka/NeteaseCloudMusic-Audio-Recognize](https://github.com/MelodyYuuka/NeteaseCloudMusic-Audio-Recognize)（LGPL-2.1）—— `afp.wasm` 的上游出处，按动态加载方式使用，详见 README

---

## 1.4.0 详情（技术记录）

### 三端共同（共用前端 / 构建链）

- **新增听歌识曲**：一颗麦克风按钮。**宽屏桌面端在侧栏顶部、深浅色切换的左边**；
  窄屏 / Android 在顶栏「搜索」右边（那边没有侧栏）。各端采集方式不同，见下。
  点一下采集 6 秒音频 → 生成音频指纹 → 交给网易云识别 → 命中的歌曲直接进播放队列。
  识别不到时给出「没听清，再试一次」，权限 / 采集 / 网络三类失败分别有不同文案
- 新增 `app/js/recognize.js`（采集 + 指纹 + 提交，本次审查修复后 513 行）、
  `app/vendor/afp.js`（指纹引擎）、`app/vendor/afp-wasm.js`（wasm 内联加载器）
- 新增 i18n 词条 13 条（识曲流程全部文案都有英文）

### 鸣谢

本版新增的听歌识曲能力用到了两个开源项目的成果，特此致谢：

- [userZheng686/wyySongIdentify](https://github.com/userZheng686/wyySongIdentify)（MIT）——
  `app/vendor/afp.js` 的指纹计算代码来自这里，本项目只做了三处最小改动
  （blob URL 识别、URL 注入点、显式导出），具体见该文件头注释
- [MelodyYuuka/NeteaseCloudMusic-Audio-Recognize](https://github.com/MelodyYuuka/NeteaseCloudMusic-Audio-Recognize)
  （LGPL-2.1）—— `afp.wasm` 的上游出处。本项目按**动态加载**方式使用：
  wasm 二进制以 base64 内联，运行时解成 blob URL 再交给引擎，不与本项目代码静态链接；
  来源与许可在 README 与源文件头部双重标注

感谢两位作者把网易云官方的识曲能力整理成可复用的形式。

### 服务端

- **新增 `audio_match` 命令**：转发到 `interface.music.163.com/api/music/audio/match`。
  它**不走 weapi**（明文 form、不加密、不带用户 cookie），所以单独有一条
  `audioMatchPost()` 而不是复用 `ncmPost()` —— 后者会把请求体加密成上游看不懂的东西
- 新增 `server-security.js` 的 `assertAudioMatchPath()`：识曲路径是**常量**，
  单独一条只认一个字符串的校验，比套用 `/weapi/` 前缀正则更窄
- 请求体 / 响应体上限、断流处理、超时硬兜底全部复用现有那套（与 ncmPost 同级严格）

### Android

- **新增 `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` 权限**，并补上
  `WebChromeClient.onPermissionRequest` —— WebView 的 `getUserMedia` **不会自己弹
  系统权限框**，不实现这个方法就是默认 deny，表现为「系统里明明有麦克风权限，
  网页却说没权限」。现在走完整的「运行时权限 → 存住 PermissionRequest →
  回调里 grant/deny」三步握手
- 只放行 `RESOURCE_AUDIO_CAPTURE`，摄像头等其它资源一律拒
- **`NeteaseClient.audioMatch()`：Java 侧自己发识曲请求**。首版漏了这一步 ——
  前端判成「只有网页版能用」，真机上点一次报一次「听歌识曲仅支持网页版」。
  Java 侧直接打 `interface.music.163.com`（明文 form、不带 Cookie、
  不进 `REQ_LOCK`、Origin/Referer 用上游自己），不需要服务端代理
- 顶栏图标改成**麦克风 + 声波**（首版的准星样式用户反馈不像识曲）

### 桌面端

- **支持听歌识曲了**（1.4.0 追加）：桌面端两款 WebView 都做不到网页层采集 ——
  Linux 的 WebKitGTK 实测 `getUserMedia` 报「no device was found amongst 0 devices」
  （它走 GStreamer 的 `GstDevice` 枚举，认不到 pulse 的 monitor 源），
  Windows 的 WebView2 有麦克风但没有环回 API。所以改由 Rust 侧采集
- 新增 `desktop/src-tauri/src/audio_capture.rs`：**系统环回优先，麦克风兜底**
  - **Linux**：用 `parec` 抓 pulse 的 monitor 源，直接输出 8 kHz 单声道
    s16le（实测 6 秒精确 48000 个样本、峰值与源信号一致）。
    不引入 `cpal`：它在 Linux 上没有 loopback API，还会给用户的系统
    加 `libasound2-dev` 构建依赖
  - **Windows**：环回尚未实机验证（本机是 Linux），当前明确返回
    `Unsupported` 并**回退网页层麦克风**（这条回退在 1.4.0 收尾时是断的，
    见下方审查修复 B-3），不做「看起来努力但拿不到数据」的实现
- 新增 Tauri 命令 `audio_capture`（`#[tauri::command(async)]`，
  不加 async 会把 UI 冻住 6 秒）
- 为什么**环回优先**而不是麦克风优先：环回录的是系统播放的原始数字信号，
  零损耗零噪音；麦克风录空气里的声音，有环境噪音且关 AGC 后音量偏低。
  实测证据：Android 上「手机自己外放自己识曲」时系统会压麦增益，
  识别率明显变差，环回没有这个问题。麦克风只在识别外部声源时才更合适
- `bridge.js` 新增 `captureAudio()`；`recognize.js` 拆成
  `desktopListen()`（Rust 采集）与 `webListen()`（网页麦克风）两条路径
- 新增文案「没有正在播放的音频」—— 桌面端环回没在放歌时录到静音，
  这条提示直接告诉用户该去点播放，而不是笼统的「没识别出来」

### 构建 / CI / 文档

- 命令表检查器新增 `audio_match` 的三端一致性检查（**不是豁免** ——
  首版加的豁免在收尾审查时被撤销，因为它的理由全被代码推翻了，见 B-1/H-1）
- `sw.js` 的 SHELL 补三个新文件（F 段清单校验会盯着，只改 index.html 会红）
- 版本号唯一来源 `version.json` → 1.4.0 / 140

### 审查记录

> 1.4.0 经历了**两轮**外部审查，两轮合在一起看：第一轮 30 条（发现问题并修），
> 第二轮 24 条（专门复查第一轮的修复，结果发现**修复本身引入了新问题**）。
> 报告原文在 `docs/code_review_record/`（该目录不入库，见 .gitignore）。

### 1.4.0 收尾审查修复（代码审查报告 `docs/code_review_record/代码审查_1.4.0.md`，30 条，来自Hy4 Flash）

> 一句话：**这一版真正的问题不是识曲实现质量（采集、指纹、转发都实测过），
> 而是「同一个能力声明散落在四处，没人核对它们是否一致」**。
> 前端说桌面能用、`netease.js` 注释说桌面按钮已隐藏、Rust 命令表说根本没这条命令、
> checker 豁免说缺两端是设计要求 —— 四处各自自洽，合起来全错，
> 而 CI 260/260 全绿。下面按严重度列修了什么。

#### 三条 blocker

- **B-1 桌面端识曲 100% 失败（`audio_match` 在 Rust 侧整条缺席）**
  - 根因：桌面端 `Netease.mode` 恒为 `'native'`（bridge 造了 `netease` 方法），
    请求落到 Rust，而 Rust 命令表里没有 `audio_match` → 用户等 6 秒采集成功，
    最后看到「识别失败：未知命令：audio_match」这个暴露内部实现的错误串
  - 修复：`desktop/src-tauri/src/netease.rs` 新增 `"audio_match"` 分支 +
    `audio_match_post()`（明文 form、不带 Cookie、独立主机
    `interface.music.163.com`），参数校验逐字段与 Java / server.js 对齐
  - 顺带把 Rust 的识曲上游端点提成 `AUDIO_MATCH_HOST` + `AUDIO_MATCH_PATH` 一对常量，
    并给 Java 也补了 `AUDIO_MATCH_PATH`（原先是在方法里直接拼字面量）——
    三端形状统一后，checker 才能用一条规则提取并比对
- **B-2 英文界面下识别出的歌名被翻译**
  - 根因：1.3.8 修好了播放页歌名的 `SKIP_SEL`，但识曲成功提示走的是**全新的
    toast 通路**：远程歌名被拼进 desc，而 `#toasts` 不在 `SKIP_SEL` 里。
    英文界面下识别出的「全部 · 深」变成「All · Dark」（jsdom 实测复现）
  - 修复：`toast()` 加第 4 个参数 `descIsData`，**只有识曲成功那一个调用点**传 true
  - 为什么不按报告给的「整容器跳过」或「所有 desc 都打跳过标记」：`toast()` 有 131 个
    调用方，其中绝大多数 desc 是「稍等一下，马上开始播放」这类**界面文案**，
    一刀切会让它们全部退回中文（实测确认过这个回归）
- **B-3 Windows 识曲「宣称回退麦克风、代码没回退」**
  - 根因：Rust 的「环回 → 麦克风」两级只覆盖 Rust 自己能提供的麦克风；
    Windows 的 `capture_microphone()` 故意返回 Unsupported（注释说麦克风走网页层），
    于是第二级责任推给前端 —— 而前端 `listen()` 在桌面端**直接 `return desktopListen()`**，
    两级回退在交接处断掉。jsdom 实测：`getUserMedia` 调用次数 = 0
  - 修复：`listen()` 按结构化 `kind` 判断是否回退 ——
    只有 `unsupported` / `tool-missing`（这台机器上拿不到音频）才换通路；
    `silent` / `no-data` / `timeout` 是业务结果，重试只会让用户多等 6 秒

#### high（5 条已修）

- **H-2 桌面端采集源文案错**：「正在聆听… 请让音乐靠近麦克风」在桌面端是错的
  （抓的是系统输出，靠近麦克风没用还会串入环境音）。改为按
  `Recognize.desktopCaptureReady()` 分支
- **H-3 i18n 覆盖率测试漏扫 `recognize.js`**：取样清单是**手写**的，新增文件自动失明，
  3 条错误文案在英文界面蹦中文而 CI 全绿。改成扫 `app/js/*.js` 自动发现 +
  加元测试守住「不许退回手写清单」；自动发现一开立刻报出 **5 条**真缺词条，已补齐
- **H-5 Android 麦克风授权两个缺口**：① `onPermissionRequest` 由 WebView 在
  **非主线程**回调，却在那个线程直接调 `requestPermissions`（本文件注释自己就写了
  「实测部分 ROM 如此」）；② Activity 重建后 `pendingMicRequest` 丢失时
  既不 grant 也不 deny，`getUserMedia` 挂到 30 秒兜底
  - 修复：`MAIN.post(...)` 投递到主线程 + `micPermissionPending` 去重 +
    请求丢失时走 `__rippleMicLost` JS 钩子复位 UI（**不 reload**，那会丢掉正在播的歌）+ `onResume` 补发放行
- **H-6 采集子进程超时成孤儿**：`run_capture()` 超时只返回 Err，`child` 已被 move 进
  读线程闭包，主线程没有句柄可 kill
  - 修复：`Arc<Mutex<Child>>` 共享句柄 + 超时 `kill` + `wait`
  - 实测又发现两层更深的问题：① 第一版在**持锁的临界区里** `read_to_string`，
    读线程握着锁阻塞，主线程超时后拿不到锁 —— 超时判定实际花了 **30 秒**（比原 bug 更糟）；
    ② 只 kill 直接子进程不够，`sh -c 'sleep 30'` 的 `sleep` 还活着。最终方案是
    `process_group(0)` 独立进程组 + `killpg` 收掉整棵子树
- **H-7 错误分类靠中文正则**：`/采集|音频|麦克风/i` 两个方向都会错 ——
  「未知命令：audio_match」落不进任何分支，而上游若返回「音频接口异常」会被误归成
  「没有采集到音频」。且正则匹配的是**已翻译**文案，英文界面下全部失效
  - 修复：`captureError()` 把 `kind` 挂到 Error 上，`app.js` 按 `kind` 分支

#### high / medium 中未修但已确认的（留作技术债）

- **H-4 三端译文漂移**（「下一首」前端 "Next track" / 原生 "Next"）：需要建单一术语表，
  是独立工程量，留待后续版本单独处理（详见 `docs/维护者手册.md` §8 债务 14）
- **H-8 / H-9 已修**：`App.contextAt` 死代码删除；30 秒兜底 timer 改为成功路径
  与 finally 统一 `clearTimeout`
- **M-1 / M-3 / M-7 / M-9 / M-12 / M-5 已修**：Java 响应体 8MB 上限；
  更新地址强制 https；环回「成功但静音」也回退麦克风（这是「手机外放让电脑识曲」
  的典型场景，旧实现直接报「没有正在播放的音频」）；`beforeBuildCommand` 挂上
  `build-frontend.sh`（把隐式依赖变显式）；checker 新增 [J] 段禁止 `server.js`
  出现上游路径字面量；**新增 `tests/recognize.test.js` 17 条**覆盖五条失败分支 +
  回退链 + 长度契约

#### 测试与护栏

- 命令表检查器**删除** `audio_match` 的 `LOCAL_ONLY` 豁免 —— 它的四条理由在收尾时
  **全部被代码推翻**（Java 已实现 / 桌面已有采集 / native 已放行 / 三端都有常量）。
  现在 `audio_match` 回到 A/B 三端一致性检查，且新增独立上游端点的三端比对
  （实测：故意改歪 Rust 路径只报 audio_match 一条；删掉 Rust 分支会报「缺 Rust 端实现」，
  即 **B-1 的原始场景现在会被拦住**）
- checker 新增 [J] 段：`server-security.js` 的 `AUDIO_MATCH_PATH` 是唯一来源，
  `server.js` 不得再写字面量（实测能拦）
- `tests/manifest-consistency.test.js` 的临时副本清单补齐新依赖文件
  （漏一个会让整段检查 ENOENT 崩掉、断言变成假失败 —— 这个测试自己的注释就警告过）
- JS 测试 260 → **278 条全绿**；Rust 单测 21 → **31 条全绿**（新增识曲参数校验、
  无 Cookie 契约、子进程回收）；`cargo fmt --check` 干净

#### 按钮位置调整（用户反馈）

- 识曲按钮原本只放顶栏。实测发现桌面端顶栏右侧那排会跟窗口的最小化 / 最大化 / 关闭
  三个系统按钮挤在一起，且识曲是「随手用一下」的动作 —— 改为
  **宽屏桌面放在侧栏顶部、深浅色切换的左边**，窄屏 / Android 仍在顶栏
- 两处 DOM 都保留（`#railIdentify` 侧栏 / `#btnIdentify` 顶栏），
  **可见性全交给 CSS**（`.rail-identify` 与 `.topbar .tb-btn` 的宽屏规则），
  JS 只负责按能力（`available()`）决定显示与否 —— 布局与能力判据分离，
  这正是 B-1「能力声明散在四处各自漂移」的教训
- 两颗按钮共用同一套防重入与 loading 态（一颗转圈时另一颗也 disabled，
  否则能从另一颗绕过防重入）；`.rail-fold.loading` 单独补了动画规则
  （侧栏那颗带的是 `.rail-fold` 而不是 `.tb-btn`，不补就看不到任何反馈）

#### 文档

- `SECURITY.md` 补 `RECORD_AUDIO` / `MODIFY_AUDIO_SETTINGS` 的用途与「只在点识曲时录 6 秒」
  的事实，并说明桌面端环回不经过权限系统；日志路径描述改成与现状一致
- `README.md` 功能列表补听歌识曲；修正「Java 外壳 12 个类」→ 17
- 数字漂移修正：`recognize.js` 232/245 行 → 实际 513 行

### 第二轮审查（`代码审查_1.4.0-2.md`，24 条，来自 MiniMax M3.1 Flash）

> 这一轮的结论是上一版的**修复本身引入了新问题**：新加的文件没进 git、
> 兜底定时器装在了它要守护的那一步之后、权限标志没有超时语义。
> 三条都是同一类错误 —— 新加的防护装错了位置，或者压根没装进包里。

#### blocker（1 条，已修）

- **N-1 麦克风授权挂起时识曲无限期假死**：30 秒兜底 `guard30` 装在
  `await getUserMedia(...)` **之后**，而 getUserMedia 恰恰是唯一可能永久
  settle 不了的一步（Android 要走「onPermissionRequest → 系统权限框 →
  onRequestPermissionsResult」三方握手，任一环断了就永远挂着）。
  于是「30 秒后报错」的兜底**从未生效**，Promise 永不 settle，
  `finally` 里的清理也永不执行，按钮永远转圈且永远 disabled。
  - 修法：拆成**授权阶段兜底**（物理上写在 getUserMedia 之前，用 `authGate`
    包一层）+ **采集阶段兜底**（保持原位），总上限 60 秒；
    新增 `aborted` 标志 —— 兜底 reject 之后若 getUserMedia **后来**才 resolve，
    立刻 `stop()` 全部 track 并丢弃 stream（否则麦克风会在 reject 之后继续录）。
  - **审查报告给的 `Promise.race` 修法示例本身有 bug**（race 会吞掉输家的后续完成，
    恰好让「停掉迟到的 stream」变成不可能实现），没有照抄。

#### high（5 条，已修）

- **N-2 `micPermissionPending` 静态布尔永久锁死**（上一版 H-5 的修复自己引入的回归）：
  布尔没有超时，唯一正常清零点挂在 `onRequestPermissionsResult` 上 ——
  而 Activity 重建时该回调**不会送达**（Android 文档明确行为，不是 ROM 怪癖）。
  于是标志永久 true → 去重分支提前 return → 系统权限框永不再出现，
  用户看到「需要麦克风权限」，但系统设置里权限明明是「允许」。
  - 修法：布尔换成 `micDialogDeadline` 时间戳 + 60 秒窗口 + `micPermissionPending()` 判定；
    **`onResume` 的门控反过来**（原来是 `if (!micPermissionPending)`，
    而「回调没来」恰好等价于「标志为 true」—— 兜底被它要兜的那个故障本身挡住了）；
    `onDestroy` 改成总是 deny 挂起 request，标志只用于去重不参与 deny 决策。
- **N-3 三个新前端文件从未 `git add` → 发布包里根本没有识曲功能**：
  `git archive HEAD | tar -t` 实测三个文件零命中，而 index.html 与 sw.js 都在引用。
  CI 全新 checkout 后三个 `<script>` 全 404，`app.js` 让按钮**静默保持 hidden**，
  不报错、不报红，所有 checker 全绿。
  - 修法：① `git add` 全部新增文件；② checker 新增 **[K] 段**：
    被引用的文件必须① 在磁盘存在 ② 在 git index 里（`git ls-files --error-unmatch`）。
    扫描三路输入全自动派生（index.html 引用 + sw.js SHELL + tests 目录扫描 + Rust `mod` 声明），
    **零手写路径表**；只对这批文件查 index，不对整仓跑 `git status`（避免误报队友正在改的文件）。
    实测两层各变红一次并点名具体文件，且固化成 2 条回归测试（第②层那条必须 `git init` 造真 index，
    否则会「因为没在查而通过」—— 那正是 N-3 的形态）。
- **N-4 `__rippleMicLost` 复位了按钮 DOM 却复位不了闭包里的 `busy`**：
  按钮看起来能点，点了 `if (busy) return` 静默返回。状态机分裂成
  「视觉 idle / 逻辑 busy」两半。修法：把复位能力用 `_identifyReset` 暴露给全局钩子。
- **N-5 Rust 侧读上游响应体无总量上限**（上一版 M-1 只审了 Java）：
  `res.text()` 是「读到底、一次性分配」，而 `Client::timeout` 限的是单次读超时不是总字节数。
  修法：`MAX_RESPONSE_BYTES = 8 MiB` + 泛型 `read_body_capped<R: Read>`，两处 `res.text()` 全替换。
  - **报告里「两处要改成 `let mut res`」是错的**：按值传参时 `mut` 落在形参上，
    调用点加 `mut` 编译器报 `unused_mut`。按编译器结论做的。
- **N-6 `webListen()` 成功路径零覆盖**：假 AudioContext 的 `onaudioprocess` 永远是 null，
  从不触发。变异测试实测：把 8 kHz 采样率改成 44100，17 条测试**全绿**。
  - 修法：假 AudioContext 能真吐样本（`feed()` 灌 Float32Array，灌够 48000 点立刻 resolve，
    不等 6 秒），指纹引擎记录输入以断言逐点透传；另加源码级护栏守
    8 kHz / `SAMPLE_RATE=8000` / lo-hi 字节序 / `÷32768` / 授权兜底顺序 / `aborted` 分支。
  - 变异实测：改 44100 → fail 2；调换 lo/hi → fail 2；删掉授权兜底 → fail 4。

#### medium / low（已修）

- **N-7 桌面端零麦克风权限处理**：新增 `.on_permission_request(...)`。
  - **报告建议的「Linux 用 Default 让 GTK 自己弹」是错的**：查 tauri-runtime-2.12.4 源码
    `webview_permissions.rs:148`，`PermissionResponse::Default` 在 **Linux 上的行为就是 Deny**。
    那个建议正是「用户看到要麦克风权限但系统里没有开关」的**成因**，不是解法。
    所以两个平台都给 Allow，只写一个分支并在注释里说明为什么不分。
  - 报告示例的 `|_, kind|` 闭包签名也编译不过（真实签名第一个参数是 `Webview`）。
- **N-8 测试可静默 skip（上一版 M-10 完全未修）**：CI 不装 jsdom → 8 条 i18n 关键断言
  每一条都 skip（含 3 条元测试），CI 报 `pass 270 / fail 0`，读起来和全绿一样。
  - 修法：`tests/run.sh` 改成先捕获输出再断言，解析 `ℹ skipped N`，`> 0` 即 exit 1，
    保留 `RIPPLE_ALLOW_SKIP=1` 显式豁免；用 `PIPESTATUS[0]` 保住 node 自己的退出码
    （插了管道后 `$?` 拿到的是 tee 的，永远是 0 —— 这条坏了就等于「测试失败也报绿」）。
    CI 里装不上 chromium 时条件性开豁免（环境受限不是代码问题），但保留 `::warning::`。
- **N-9 duration 未钉死 / sessionId 仍松**：三端统一 `duration` 必须为 6；
  `sessionId` 拒掉纯连字符（原正则 `[0-9a-fA-F-]{8,64}` 允许 `'--------'`）。
  - **纠正审查文档**：它说 fallback sessionId 是「32 位 hex」，实测是 **27 字符**（8-4-4-8），
    差一位会让老设备识曲全 400。所以刻意不改成标准 UUID 正则。
- **N-10 历史日志碎片永久残留**（上一版 M-4 未修）：真机 `/sdcard/Download` 仍有 94 份。
  新增「运行日志」池按 `DATE_MODIFIED` 降序保留 4 份；判据是「带 ` (N)` 后缀 = 历史副本」，
  无后缀的那份正在写、永不进池（改名只发生在 `insert()` 那一刻，所以判据天然不会误删）。
- **N-11 三端译文漂移**（上一版 H-4 未修）：Python/Java 侧 5 处统一成 en.js 口径
  （Previous track / Next track / Playback）。
- **N-12 英文文档三处漏**：en README 补识曲行（8→9 行与中文对齐）、
  en CHANGELOG 数字与按钮位置按实际重写、en SECURITY 补麦克风权限披露三句
  （含「桌面端系统环回不经过权限系统」）。
- **N-13 / N-14 / N-15 / N-16 / N-17**：三处「走 LOCAL_ONLY 豁免」的过期注释改正；
  `recognize.js` 两处叠放 JSDoc 拆分；`available()` 的提交链路判据由 `app.js` 合并
  （保持 recognize.js 只管采集，不引入循环依赖）；`UpdateChecker` 抽 `openHttps(URL)`
  每一跳都校验并关掉自动跟随重定向；`onDestroy` 的 deny 门控随 N-2 一起改。
- **N-18 ~ N-24**：错误 toast 改判 `e.name` 而非中文正则；`noMatchReason` 按码分文案；
  toast 的 `descIsData` 补齐 3 处远程数据调用点；上游请求头差异**取证后确认是刻意的**
  （Java 自己解压所以设 gzip、Rust 由 reqwest 代发、server.js 没有 gunzip 逻辑所以不能设
  —— 统一成三端都发必炸）；`desktop/README.md` 数字；
  `SYNC_TARGETS` 死声明改为驱动验收；文档数字漂移（Rust 单测实测 38 条、recognize.js 643 行、
  网易云命令 23 条）。

#### 用户反馈的两个问题（本轮最重要）

- **状态栏歌词「串歌」**：播放到没有歌词的歌曲时，状态栏仍显示上一首最后那句歌词。
  - 根因：`syncLyric()` 顶部 `if (!lyricLines.length) { ...; return; }` 把「没有歌词」
    这条路径整个短路，而唯一的跨桥调用 `pushSbText()` 挂在下面「有歌词」的代码里 ——
    浮层收不到任何新指令，只好继续画它最后收到的那个字符串。
  - 修法：在该分支显式 `pushSbText(true)` 推空串。必须用 force ——
    `pushSbText` 内部有「同一行不重复推」的去重，清空动作被吞掉就等于没清。
- **状态栏歌词显示规则改造**（用户要求「即使开启时进入软件也不要显示，只在播放时显示；
  暂停时切换成『音乐已暂停，三秒后关闭显示』并三秒后关闭」）：
  - 「启动不显示」：原来 `if (S().sbLyric) syncSbOverlay()` 会让上次开着的人一进 App
    就在状态栏看到歌词。现在启动什么都不显示，但**显式收掉上一轮残留的窗口**
    （原生浮层是系统级窗口，App 被杀时不会自动消失）。
  - 「只在播放时显示」：`applySbOverlay` 新增 `wantWindow` 门禁。
  - 「暂停 3 秒后收起」：**倒计时必须交给原生**。用户最典型的场景是「在别的 App 里
    从通知栏暂停」—— 那时网页在后台，`MainActivity.setWebPlaying()` 会在暂停 1500ms 后
    调 `web.pauseTimers()` 冻结 WebView 定时器，JS 的 `setTimeout(3000)` **永远不触发**，
    浮层会永久停在「三秒后关闭显示」这句话上。所以主路径是原生的
    `hideLyricOverlayAfter(3000)`（主线程 Handler，不受冻结影响），JS 定时器只作兜底。
    原生侧带代际保护：`show()` 开头 `hideGen++`，过期的隐藏动作自动作废。
  - **实测发现并修掉的两个自己的 bug**：
    ① `stopSbOverlay` 的 `if (_sbHidden) return` 早退把三个状态标志的复位一起跳过了
    （第二次隐藏后标志残留 → 「浮层回来了但进度不染色」）；
    ② `wantWindow` 依赖播放态，导致**用户在暂停状态下打开开关时窗口永远建不出来**
    （日志实证 `ready=0 notReady=N` 一直不变，开关显示「已开启」但播放时什么都不出现）。
    修法是把「该不该**显示**」与「窗口**对象**建起来没有」拆成两个判据。
  - **另外查出一个过期的隐藏标记**：`index.html` 里「状态栏歌词」两行带着
    `data-desktop-hide`，理由写的是「依赖 LyricOverlay 悬浮窗 + SYSTEM_ALERT_WINDOW，
    桌面端没有这个权限可给」—— 而桌面端在 1.3.x 就实现了同等能力（bridge.js →
    Rust 独立置顶小窗，创建窗口天然不需要任何权限）。后果是桌面端用户在设置里
    **看不到这个开关**，功能等于不存在。已去掉该标记并加护栏断言。
  - 新增 `tests/statusbar-lyric.test.js` **16 条**，每条都做了变异验证。

#### 本轮的测试哲学教训（写进 `docs/维护者手册.md` §7.9 ④）

- **测试必须覆盖用户真正走的那条路**。`webListen()` 是 Android 与网页版的主路径，
  而 17 条测试对它的成功路径零覆盖 —— 采样率、字节序、时长三个决定成败的量一个都没断言。
- **元测试要守「形状」而不是「行为」**。手写文件清单会漏（H-3）、正则匹配文案会漂（H-7）、
  `if (false && ...)` 会让「字符串还在但这条路永不执行」（N-8 的 skip 闸就是这样被自己的
  变异测试抓出来的）。所以断言要加「这条路真的可达」。
- **变绿不等于能用**。N-3 的三个文件不在 git index 里，本地开发一切正常、
  所有检查全绿，而发布包里整个功能不存在。


---

## 1.3.9 — 第十六个版本

> **本次依据**：三件事。
> ① 用户实测「Windows 11 精简版上状态栏歌词点不开，且弹出一块 cmd 黑框」——
> 排查确认 WebView2 运行时装着（注册表 pv = 157.0.4341.42）、主窗口能正常渲染，
> 所以失败点不在运行时，而在歌词窗自身的创建路径与「错误被吞掉」。
> ② 两份第三方报告：MiniMax M3.1 的 `代码审查_1.3.8.md`（53 条）与
> Seed 2.1 Pro 的 `Ripple_1.3.8_Linux实测锐评.md`（9 项）。**两份都逐条回源码复核过**，
> 可复现项全部本机实测；报告里不成立或已修的（如 B-2 已在上一轮修掉、M-5 已有双向比对）不重复改。
> ③ 用户 2026-11-27 又用两张 Windows 截图报了两处「贴边」：顶栏的时间 + 星期离窗口上沿太近、
> 播放页底部的评论 / 详情 / 下载离窗口下沿太近。当时列为待修，本版一并修掉（见「桌面端」）。
> **验收**：本机 Linux 实机跑通桌面端（Xvfb + 软件渲染），桌面端修复第一次有端到端证据，
> 不再只是「编译通过」。
> **实现与文档**：Deepseek V4.1 Flash。

### 三端共同（共用前端 / 构建链）

- **修英文界面下歌名与歌词被翻译**（审查 B-1 / B-1a）：`i18n.js` 的 `walk()` 对文本节点
  直接 `translateTextNode` 早退，**没走 `inSkip()` 剪枝** —— 而 `el.textContent = X` 在 DOM 层
  产生的是 childList 变更，正好走这一支。于是「全部」→ `All`、「深」→ `Dark`，
  歌名/艺人/歌词在英文界面被替换成英文单词。同时补上漏项的 `#dockTitle` / `#dockArtist`
- **修首页卡片角标不翻译**（审查 H-8）：`SKIP_SEL` 里的 `.c-k` 装的是「歌单/收藏」这种
  **界面标签**而不是远程数据，被整棵子树跳过 → 首页卡片角标在英文界面永远是中文。移出名单
- **修自动降级后歌词模糊层永远不摘**（审查 H-1）：`perf.js` 把 `ripple:perf` 派发到
  `window`，`app.js` 却在 `document` 上监听 —— DOM 事件只向上冒泡，这条通路从未生效，
  低端机降级后几十个 `filter:blur` 合成层照旧，降级白做
- **修 Service Worker 部分安装就删旧缓存**（审查 H-2）：`addAll` 改成逐个 `add` 后，
  20 项失败 3 项也算「安装成功」→ `skipWaiting` → `activate` 把旧缓存整个删掉。
  现在**全部失败才放弃安装**（保留旧完整缓存），`activate` 只删比当前版本旧的
- **修离线首开白屏**（审查 M-1）：`caches.match` 未命中 resolve 成 `undefined`，
  `respondWith(undefined)` 抛 TypeError → 改成自绘离线页 + HTTP 503
- **修重启回到上一首**（审查 H-5）：进度小键有 12 秒节流、整份存档是即时写，两者长期不一致；
  加载时无条件让旧的小键覆盖 `lastTrackId` → 换个歌 12 秒内重启就回上一首
- **修 `id: 0` 曲目被静默丢弃**（审查 H-6）：`mapSongs` 用 `t.neId` 真值判断把 `0` 当假值；
  同时 `mapSong` 对缺失 id 产出 `'ne_undefined'` 这种假 id → 改为显式 `!== undefined/null/''`
- **修英文界面「1.2 万 likes」**（审查 H-7）：`fmtN` 把中文量级词「万」直接拼进数字，
  翻译发生在插值**之后**，单位没被翻。英文改用 K；`fmtN(total) + ' 条'` 的字符串拼接改走词典模板
- **修 reduced-motion 下动画仍等 300ms**（审查 M-2）：`aniDurationMs()` 读的是 CSS 变量标称值，
  而 `prefers-reduced-motion` 把实际 `animation-duration` 压成 0.001ms
- **修清空曲库后 blob URL 永不回收**（审查 M-3）：`clearLocal()` 返回值被调用方整个丢弃
- **修 `mapPlaylist` 遇 null 整块歌单空掉**（审查 M-4）：裸 `.map` 无防御
- **修切语言后浮层不收新参数**（审查 M-7）：`setLang()` 清了四个签名，漏了 `_sbApplySig`

### 桌面端（Windows / Linux 共用）

- **修 Windows 上冒出 cmd 黑框**：补 `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`，
  发布版从此是 GUI 子系统，不再附赠控制台窗口
- **透明窗建不出来时自动降级为不透明窗**：Windows 精简版常裁掉 DWM，
  `transparent(true)` 的窗口直接建失败。现在先试透明窗，失败就退一步用
  不透明窗（深色底）再建一次 —— 观感差一点，但**功能能用**。只有两步都失败才算真失败
- **修歌词小窗创建失败时「一点信息都不留」**：`ensure_lyric_window(...).is_ok()` 会把
  `Err("歌词窗口创建失败：{e}")` 里那份系统真实错误码整个丢弃。改为 `match`：
  失败时写日志（`[LYRIC]` 前缀，带平台名）+ emit `lyric-window-error` 事件
- **失败时给用户可见提示**：`bridge.js` 监听上述事件，弹 `warn` 级 toast 说明原因，
  并指向「我的 → 软件日志」；该提示不受「软件内通知」开关影响（出错必须告知）
- 抽出 `log_line_at()` 让 Rust 内部也能写日志（原本只有 `log_write` 命令能写）
- **修「所有请求超时 + 顶栏最小化/关闭点了没反应」**（用户实测 P0，Windows 11）：
  网络工作池只有 **2 个线程**，配合 `Client` 上的串行锁，网络一差就退化成**整个 IPC 通道堵死** ——
  `netease` 是「立刻返回、结果异步推回」，而回调要由 worker 线程里的 `win.eval` 投递；
  `reqwest` 单请求超时 25 秒、`status` 内部还串行发 4 次要 100 秒，2 个 worker 瞬间占满，
  之后**任何**新任务（包括用户点最小化要走的命令）只能在通道里排队。
  三处一起改：worker 池 2 → 8（资源隔离，一个卡住的长任务不该饿死一次点击）、
  单请求超时 25s → 12s + `connect_timeout` 6s（连不上和连上没响应分开处理）、
  结果投递失败不再 `let _ =` 静默吞掉而是记 `[IPC]` 日志
  （以前「结果没送进页面」和「网络请求超时」在日志里长得一模一样）
- **修「Windows 上一首歌都播不了」的真根因：网络请求被一把全局锁串行化**（本版补测）：
  上一轮只扩了池子、缩短了超时，但**没有解决请求排队** —— `Arc<Mutex<Client>>` 把整条
  `c.call()` 包在锁里，池子再大也只是「更多线程排同一队」。本机实测：单次 `song_url` 0.13s，
  8 条经那把锁串行 = **0.92s**（几乎逐条相加），去掉锁后 8 条并发 = **0.51s**。
  弱网下单条 3~5s，首页十几条命令排队就是 30~50s → 前端 25s 预算必然打出「请求超时（song_url）」，
  而用户看到的是「一首歌都播不了」。改法：`Client` 降成可廉价 `Clone` 的值类型，
  `reqwest::blocking::Client` 本身线程安全可并发；只有 cookie 用单独的 `Arc<Mutex<CookieJar>>`，
  且锁的临界区缩到**纯内存**的「取快照 / 合并 Set-Cookie」，绝不包住网络 IO
- **cookie 合并规则抽成 `CookieJar` 并补 7 条单测**：这段逻辑以前散在 `post()` 里，
  只能靠「跑通整条命令看登录态」间接验证，离线 CI 根本覆盖不到。抽出来立刻抓到一个真 bug ——
  同名键「删掉再追加」会打乱顺序，导致**每个响应都被判成内容有变化**而白写两次盘
  （网易云几乎每个响应都带 Set-Cookie）。改成就地替换后 `merge()` 只在真变化时落盘
- **`BARS: no native bridge` 不再刷屏**：桌面端本来就没有系统状态栏，这是设计而非故障，
  却因为 `applyTheme`/`renderAll`/`paletteFor` 反复调用而每轮写一行 —— 用户 2026-11-27 的
  Windows 日志里几十行噪音把真实错误挤成了少数几行。改成只记一次
- **回调只回给发起命令的那个 webview**（1.3.9 中间形态的收尾）：H-12 第一版把结果
  广播给**所有** webview，当时判断「多投一份是无害 no-op」。实测证伪了这条判断 ——
  本机 30 秒启动日志里有 13 条 `API: 收到无主回调（可能已超时）`，正是广播的产物。
  现在命令签名加 `webview: tauri::Webview`，由框架自动注入「谁调的」，只回给它；
  前端无主回调日志也加了上限（前 5 条逐条记，之后只计数）
- **修歌词窗位置「一拖就弹回去」**（审查 H-3）：桌面端 `sbX/sbY` 恒为 `-1`（位置只存在
  Rust 侧、从不回流到前端），而 `want_reset` 把「收到负数」当成「恢复默认」→
  改个颜色都会重置。改为需同时满足「收到负数」且「当前也没有有效位置」，
  并在判定前先从 `lyric-pos.json` 回填 state（否则 guard 恒为 -1，判据退化成恒真）
- **修搜索回落判据与另两端不一致**（审查 H-4）：`netease.rs` 只判断「有没有 result.songs」，
  少了 Java/Node 都有的 `code != 200` 那一半。上游限流返回 `{"result":{},"code":200}` 时
  桌面端会错误回落老接口 → 同一时刻 APK 给空结果、桌面端给另一批数据
- **收窄窗口权限面**（审查 H-9）：`capabilities/*.json` 用了 `core:default`，把
  `core:path` / `core:image` / `core:tray` / `core:menu` 等全部默认权限开给两个窗口，
  而项目一项都没用到。改成按需显式列举；并在 checker 加断言禁止 `core:default` 复发
- **修 14 个 Tauri 命令全跑在主线程**（审查 H-17）：`log_write` 每次前端 `Log.add` 都触发
  （95 处调用点），歌词逐帧推送也全在主线程抢锁 —— 改为 `#[tauri::command(async)]`，
  并把首次 `Client` 构造移进线程池
- 修 `rust-version` 声明错误（`1.77` → 实际要求更高）、删掉从未注册的
  `tauri-plugin-shell` 死依赖、`open_external` 不再误拦合法 URL 里的 `%`
- **修桌面端顶栏 / 播放页底部「贴着窗沿」**（用户 2026-11-27 的 Windows 截图）：两处根因是
  同一个 —— `.topbar` 的 padding-top 用 `var(--safe-t)`、`.np-actions` 的 padding-bottom
  用 `var(--safe-b)`，而这两个变量的语义是「**系统**状态栏 / 手势条占掉的高度」。手机上有
  真实值（APK 用量出来的 insets 改写），桌面端**两者都是 0** —— 没有状态栏，也没有手势条 ——
  于是本该由系统 chrome 提供的留白整个消失，内容自然贴着窗沿。补偿写在桌面端这一层
  （`bridge.js` 给 `<html>` 加 `data-plat="desktop"`，`:root[data-plat="desktop"]`
  把 `--safe-t` / `--safe-b` 各补 18px），**不在共享 CSS 里直接加 padding**：`app/`
  是三端共用的，在那边加固定值会让 Android 变成「真实状态栏高度 + 新值」的双份留白。
  数值是量出来的：改之前实测顶部 15px、底部 13px，肉眼就是贴边；补 18px 后实测 19px / 19px
- **修「检查更新」把新旧判反**：桌面端走 `fetch` 查 GitHub Release，判据是 `ver !== cur`
  的字符串比较 —— 本机 1.3.9、线上还是 v1.3.8 时也弹「发现新版本」，文案写着
  「当前 1.3.9 → 最新 1.3.8」，一眼就是错的；再往后，1.3.9 升到 1.3.10 会被字典序判成
  「没有新版本」。改成逐段转整数比较（缺段按 0 补），只有远端**确实更新**才提示

### Android

- **修日志碎成几十份**（审查 B-3）：`PublicFile` 用 `OWNER_PACKAGE_NAME` 判断「是不是自己
  上次写的文件」，而该列 API 29 才有、且很多 ROM 对自家文件也返回 null → 每次写日志都
  `insert` → MediaStore 自动改名成 `Ripple-log (1).txt`…**真机上已积 32 份 Ripple-log、
  101 个 Ripple-crash**，排障时打开「下载」看到的全是几十字节的碎片
- **修关闭浮层后设置自己变**（审查 M-9）：用户在样式页拖完色相、120ms 内点 ✕ 关闭，
  已排队的样式推送照样执行，把**已关闭浮层**的颜色写进设置并落盘
- **修后台播放被自己停掉**（审查 M-14 / M-15）：`onDestroy` 无条件 `stopService`、
  空闲检查在 Activity 被回收后 5 秒自杀 —— 而 `onDestroy` 不等于「用户退出」，
  系统回收 Activity 时播放还在继续。现在区分「用户真退出」与「被回收」
- **版图统一到单一解析器**（审查 B-4 / H-12）：两个 workflow + 一个测试 + `sync-version.sh`
  的**写入侧**都在用「读文件第一处 `version =`」的错误判据，而正确的
  `scripts/version-facts.js`（`[package]` 段内定位）**从未被 CI 调用**。
  构造对抗样本实测：`[package]` 前塞一行 `version`，修复前两个 workflow 同时报绿

### Linux

- **deb 补 GStreamer 解码器依赖**（Linux 实测报告 P0）：以前只声明
  `libwebkit2gtk-4.1-0 / libgtk-3-0`，极简发行版装完的表现是「能开、能翻、一放就报
  音源失效」——**而这个提示刚好把人引向错误方向**。改为 `Recommends`
  （而非 `Depends`，不把轻量用户挡在门外）
- **拆开「音源可能已失效」这刀切**（Linux 实测报告 P1）：`MediaError.code` 本来可分
  ——2 网络中断 / 3 解码失败 / 4 源不可用或格式不支持。以前全部说成「音源失效」，
  用户以为歌下线了，实际可能是网络或解码器。现在按 code 给不同提示
- 与 Windows 共用同一份 Rust 与前端，同样受益于桌面端全部修复

### 构建 / CI / 护栏

- **CI 首次真正校验桌面端**：`desktop-build.yml` 的 push 触发补上 `main`
  （以前 main 上的桌面改动**从不自动跑**桌面 CI，发版前最后一次改动完全没验证过）
- **2 条卡拉OK 布局测试不再静默 skip**：它们依赖本机绝对路径 `/opt/chrome/...`，
  CI 上没有就整个 skip —— 而这正是 1.3.8 那两条修复的唯一回归防线。改为支持
  `CHROME_PATH` 环境变量覆盖，CI 里装上浏览器让它们真跑
- **`build-apk.sh` 兼容 macOS**：`mapfile` 需要 bash 4.0+，而 macOS 自带的是 3.2
  → 按文档操作会直接失败，且报错信息（`javac: no source files`）与真实原因完全无关
- **两条构建路径产物对齐**：`build.gradle` 有 `noCompress 'mp3'`、`build-apk.sh` 没有
- **护栏补齐**：`SKIP_SEL` 豁免必须带理由、文档侧版本副本清单改双向比对、
  原生 i18n 取样从手写清单改成扫目录自动发现（并加元测试断言覆盖完整）、
  禁止 `capabilities` 出现 `core:default`

### 服务端

- **修 CORS 口径不一致**（审查 H-10）：`json()` 辅助函数硬编码
  `Access-Control-Allow-Origin: *`，413/500/400 三条路径都在用，
  而正常 200 路径用的是回显 `req.headers.origin`
- **补安全响应头**（审查 H-11）：静态资源以前没有任何
  `X-Content-Type-Options` / `Referrer-Policy` / `X-Frame-Options`。
  （`csp` 仍留 `null` —— 1.3.5 评估过的权衡不推翻）
- 修响应体上限按 UTF-16 码元而非真实字节判定（全中文时 16MB 上限实际能吃 48MB）

---

## 1.3.8 — 第十五个版本

> **本次依据**：用户报的两件事 —— ① 状态栏歌词「点一下只能弹网页面板」，
> 在别的 App 里根本控制不了播放；② 播放页收起歌词的动画和展开不一样。
> 另外指定了 Release 正文只写「本次更新」摘要，不要长篇大论。
> **实现与文档**：Deepseek V4.1 Flash 1017。

### 三端共同（共用前端 / 构建链）

- **播放页歌词收起动画改成展开的严格倒放**（同一条曲线、同一个时长，三行与整篇交叉淡化）
- **修卡拉OK 染色「换句后停顿一秒才动」**：渐变百分比铺在整行宽的元素上，文字却居中，
  前 37% 和后 37% 都画在空白里（三行与展开层都有，展开层还要绕开译文撑宽）
- **修歌曲封面「直接跳出来、抽搐变大」**：收起动画期间误判成稳定态，量到塌陷中的容器高度
- **Release 正文改成纯摘要**：只列本次更新，不再带安装包表格与 SHA-256
- Release 正文的提取逻辑从 CI 的 awk 搬进 `scripts/release-notes.js`，可本地跑、有测试
- 版本号 1.3.8

### Android

- **状态栏歌词新增原生控制条**：点一下就地出现，不用切回 App
- 控制条：锁定 / 上一首 / 播放暂停 / 下一首 / 样式，右上角 ✕ 直接关闭状态栏歌词
- 样式页：8 个预设色 + 可拖动的色相条 + 字号 T+/T-，改动立即生效
- **卡片背景也能拖动**（以前只有歌词本身能拖）
- 修**卡片越开越宽、被推出屏幕**（补齐 padding 的算法在累加）
- 修**关闭/锁定时歌词「从左上角弹出来」**（先清 padding 后挪窗口，中间有一帧错位）

### Windows

- 无改动（本版未触及桌面端代码）

### Linux

- 无改动（与 Windows 共用同一份 Rust 与前端，本次未触及）

---

### 一、状态栏歌词：控制条改到原生（Android）

**症状**（用户原话）：未锁定状态下点状态栏歌词，出现的是网页底部面板 ——
而在真正需要它的场景里（正在别的 App 里听歌），那个面板根本看不见。

**为什么原来不行**：`__rippleLyricTap` 走的是网页 `openSbTune()`，
它是 App 内的一个底部 sheet。用户点状态栏歌词时，WebView 必然在后台，
所以这个「弹面板」的实际效果是「把 Ripple 拉到前台、遮住半屏、
再让用户自己找那一行」。交互路径和需求是反的。

**现在**：面板完全由 `LyricOverlay` 自己画 —— 它本来就是那个悬浮窗，
不需要切前台就能加内容。

- 歌词不动，卡片围着它长出来：root 容器恒定 12/28/12/10dp 的 padding
  （圆角 18dp 半透明底），面板关着时只是把背景与按钮全部藏起来 ——
  **打开/关闭时窗口几何一个像素都不变**，所以不存在任何跳动。
- **卡片背景也能拖动**（以前只有歌词本身能拖）：背景区与歌词区共用同一套
  拖动语义，锚点都是「歌词位置」。
- 按钮行宽度自适应四档（单行 → 压缩边距 → 两行 3+2 → 缩小图标），
  永不靠挪窗口来塞进屏幕。
- 按钮行全部是自绘图标（`GlyphButton`，Canvas + Path），
  不用 emoji 也不用 Unicode 符号：不同 ROM 对这些字符的字体回退不一样，
  同一个「⏸」在有的机器上是彩色 emoji、有的是细线、有的直接豆腐块。
- 色相条也是自绘（`HueBar`）：一条 HSV 渐变 + 当前色小圆点。
- 自动收起：8 秒无操作就收，避免这块窗口一直挡着别的 App。
- 拖动的坐标换算：`onMoved` 回给网页的必须是**歌词位置**而不是窗口原点 ——
  否则每开一次面板再拖一次，存进去的位置就往上/往左漂一格。

**这一版修掉的两个真机 bug**（都是 1.3.8 第一版自己引入的）：

1. **卡片越开越宽、最后被推出屏幕**。第一版为了让卡片向右长出屏幕时的
   按钮不被裁，用「把溢出宽度补进左 padding」来解决 —— 而那段代码在
   `reanchorPanel()` 里，会被布局回调反复触发，于是 `padL` 只增不减。
   真机日志：`padL += 149px` 连加两条 → `pad = 334` → 再 `+19+19` → `410`，
   窗口原点一路被推到 `x = -652`（屏幕宽 1258）。
   **结论：padding 只要会变，就一定会出现可见跳变，这条路不该走。**
   现在 padding 是常量，任何地方写 `padL +=` 或 `padL = 0` 都是 bug。
2. **关闭 / 锁定时歌词「从左上角弹出来」**。第一版 `closePanel()` 里先
   `applyPanelChrome(false)`（清 padding）再 `lp.x = lyricX`（挪窗口），
   中间那一帧是「padding 已归零、窗口还在旧位置」，内容就画在左上角。
   现在关面板只藏内容、**不碰 padding 也不碰 lp**，从结构上不可能出现这一帧。

### 二、收起歌词的动画（三端共同）

**症状**（用户原话）：「收起歌词的动画应该是与展开相同 但相反的动画，
现在的收起动画与展开不同 看着不顺」。

**根因不是曲线调错了，是收起那段动画根本不存在**：

- 展开：`.np.expanded .lyric` 挂着 `lyricIn` 关键帧，0.3s 淡入；
- 收起：`.expanded` 一摘掉，`.lyric` 立刻回到基础态的 `display:none` ——
  **瞬间消失，没有过渡。**

于是同一秒里：封面 0.3s 慢慢落回来、歌名 0.3s 慢慢往下走、
整篇歌词「啪」一下整块没了。两个节奏对不上，主观感受就是「收起是另一个动作」。

**修法**：收起时先挂 `.np.collapsing`，让 `.lyric` 继续 `display:block`
并跑 `lyricOut`（1 → 0，**同一组 `--dur-ani` / `--ease-inout`**），
动画跑完再摘类。正反现在严格互逆：

| | 三行歌词 | 整篇歌词 |
|---|---|---|
| 展开 | 第 0 帧消失 | 0.3s 淡入 |
| 收起 | 结束后出现 | 0.3s 淡出 |

细节两处：

- 收摊定时器读的是 `--dur-ani` 的**实际毫秒数**，不是写死 300。
  设置里的「动画速度」会等比缩小这个值，写死会让摘类比动画晚一倍时长 ——
  收完之后还要愣一下才能再点展开。
- 播放页正在关闭（`closeNP` 已摘掉 `.open`）时不播收起动画：
  整页正用 0.52s 往下滑，内部再演一遍 0.3s 淡出，0.3s 后三行会在
  还在下滑的页面里突然出现一帧。

### 三、Release 正文只写本次更新（构建链）

用户明确要求 Release 正文用这个形状，不要长篇大论、不要重复 README 里的安装说明：

```
## 本次更新
- 增加三端xxx功能
- 修复 Windows 的xxx功能

## This release
- ...
```

**改法**：原来正文由 CI 里一段 160 行的 awk 拼出来（含目录、安装包表格、
SHA-256、签名摘要、中英双 `<details>` 折叠）。现在：

- 提取逻辑搬进 `scripts/release-notes.js`（纯 node、零依赖），
  CI 只负责调用它 —— 因为「正文格式」是一件需要测试的事，
  而写在 YAML 里的 awk 没法测、也没法本地复现。
- 规则：切出版本段落 → **只取第一个 `---` 之前**的摘要块
  （`---` 之后是详细分析，不进正文）→ 只留 `### ` 小标题与 `- ` 列表项。
- 仍然带 `<!-- ripple-version-code: 138 -->`：App 内「检查更新」
  靠它按整数比版本（只比版本名字符串会在 1.3.10 vs 1.3.9 上判错）。
- 5 类硬失败都会让 CI 红：versionCode 非正整数、versionName 缺失、
  中文/英文 CHANGELOG 缺该版本段落、摘要块一条列表项都没有。
  （1.3.5 曾经静默发过一个 versionCode 为空的 Release。）
- `tests/release-notes.test.js` 12 条，全部用临时目录 fixture，
  不依赖真实 CHANGELOG 文案；含一条元测试证明判据不是恒真。

### 四、本版没有做的事

- 桌面端：本版没有改动（前端那份播放页动画改动三端共用，桌面端同样生效）。
- Android 原生面板：**未在真机验证**。本机没有可用设备，
  几何换算（padding / 窗口原点平移 / onMoved 反算）是按代码路径推的，
  只做了编译验证。若面板位置有偏移，先看 `LyricOverlay` 里
  `applyPanelChrome` 与 `applyPosition` 的配合。
- 网页版的 `#sbSheet` 面板仍然保留（设置页「样式 ›」还能打开它），
  只是点浮层不再唤起它。

## 1.3.7 — 第十四个版本

> **本次依据**：用户报的三个真机问题 —— ① 横屏 + 应用小窗下状态栏歌词位置漂移；
> ② Windows 安装向导没有语言切换；③ 原生层错误串没跟界面语言走。
> **实现与文档**：Deepseek V4.1 Flash 1017。

这一版**改的是「三端同步」这句话本身**。1.3.5 宣称三端都上了多语言，但那只覆盖
**过 DOM 的文案**。有两类字符串从来不经过 DOM：一类是原生代码里拼出来、又被前端
`throw` 出去直接 toast 的**错误消息**；另一类是**安装向导**自己画的界面。
前者在英文界面下显示中文，后者在中文用户面前显示英文 —— 方向正好相反，
但根因是同一个：**「界面文案」的取样范围从来只算了网页那一层。**

### 三端共同（共用前端 / 构建链）

- **安装向导支持中英文 + 首次运行可选语言**（Windows NSIS）
- **原生层错误串纳入 i18n 测试**，并新增元测试证明判据会红
- 版本号 1.3.7

### Android

- **修横屏 + 应用小窗下状态栏歌词位置漂移**（本次最影响使用的一条）
- `NeteaseClient` 的用户可见错误串接 `L10n.t`（含测试抓出的「非法接口路径」）

### Windows

- 安装向导语言选择（见下），Tauri 侧新增 `bundle.windows.nsis` 配置段
- **桌面端原生错误串全部接入 i18n**：`netease.rs` 14 处 + `main.rs` 5 处

### Linux

- 与 Windows 共用同一份 Rust 与前端，上述原生错误串修复同样生效
- 安装向导是 Windows 专属（`.deb` / AppImage 无向导），Linux 不受影响

---

### 一、状态栏歌词位置漂移（Android，真机复现）

**症状**（用户原话）：横屏状态下把状态栏歌词位置调好，关掉应用小窗后，
歌词到下一句就会自己跑回「状态栏居中下方」；再打开小窗，播完当前这句，
下一句又回到设置的位置。来回折腾，永远停不住。

**根因是三处叠加**，单看每一处都像是对的：

1. `LyricOverlay` 用的是 `getApplicationContext()`，它的
   `getDisplayMetrics()` 描述的是**设备整屏**，而不是浮层所在的那块区域。
   真机横屏 + OriginOS 小窗下，这两者宽度并不相等 —— 于是「屏幕居中」这个
   默认位置一开始就算偏。
2. `clampX(posX)` 的上限是「当前屏宽 − 当前窗宽」，而窗口是 `WRAP_CONTENT`
   （宽度包住文字）。**每换一句歌词窗宽就变**，上限跟着变，同一个保存值
   在不同时刻被钳成不同的 x —— 这就是「下一句又跑回去」的直接来源。
3. `setText()` 里重算位置的逻辑只写了 `if (posX < 0)`（只有「没拖过」才重居中）。
   拖过的位置换句后**完全不动**，而窗宽已经变了，右半截就出屏被裁掉。

**修法**：

- 屏幕尺寸改从 `WindowManager.getCurrentWindowMetrics().getBounds()` 取（API 30+），
  拿不到才退回 `DisplayMetrics` —— 取的是**本窗口可用区域**，不是设备整屏
- 还原已保存位置用新的 `restoreX()`：判据只看「窗口左边缘是否已在屏幕外」，
  **不再按窗宽卡上限**。合法位置原样还原，坏数据才拉回
- 换句后对「拖过的位置」也做一次重排，但基准永远是 `posX`（用户存的那份），
  不是上一帧的 `lp.x` —— 否则会单向左移、越走越偏

### 二、安装向导没有语言切换（Windows）

`tauri.conf.json` 里根本没有 `bundle.windows` 这一段，于是走 Tauri 的默认值：

```rust
let languages = nsis.languages.clone().unwrap_or_else(|| vec!["English".into()]);
data.insert("display_language_selector", to_json(
    nsis.map(|n| n.display_language_selector && languages.len() > 1).unwrap_or(false)));
```

两个条件都没满足 —— 单语言、无选择器。实测 `strings` 扒 v1.3.6 的 `setup.exe`，
`下一步 / 安装 / 完成 / 取消` 在 UTF-8 与 UTF-16LE 两种编码下**都是 0 命中**，
只有 `Next / Cancel / Browse / Complete` 这些英文向导词。

现在补上：

```json
"windows": { "nsis": {
  "languages": ["SimpChinese", "English"],
  "displayLanguageSelector": true
} }
```

Tauri 自带 `SimpChinese.nsh`（`tauri-bundler` 的 `get_lang_data` 里有这个分支），
所以连翻译文件都不用自己写。

> **未在本机验证**：这台机器是 Android proot，跑不了 NSIS 编译器，也看不到向导界面。
> 配置合法性靠 Tauri 的 schema 与 CI 的 `cargo tauri build` 兜，但**「选择器真的出现了吗」
> 只有等 Windows 用户装一次才知道**。这一条已如实写进 `desktop/README.md` 的已知限制。

### 三、原生层错误串不跟语言走（三端都有，方向相反）

前端 i18n 引擎只管 DOM。但有一类字符串**从不经过 DOM**：

```text
原生代码 Err("song_detail: ids 不能为空")
  → __rippleNativeResult → netease.js 的 throw new Error(msg)
  → app.js 的 toast('这首歌放不了', e.message)
```

Android 1.3.5 就用 `L10n.t(zh, en)` 包了 31 处，**桌面端一处都没有** ——
于是英文界面下桌面端所有网络错误都是中文。这次补齐：

| 位置 | 数量 | 处理 |
|---|---|---|
| `netease.rs` | 14 处调用 | 全部接 `i18n::t` / `i18n::tf` |
| `main.rs` | 5 处调用 | 同上（参数解析、状态锁、歌词窗创建、歌词窗标题） |
| `NeteaseClient.java` | 3 个调用点 | 接 `L10n.t`（「非法接口路径」三处复用同一个串） |

新增 `desktop/src-tauri/src/i18n.rs`：**不引第三方 crate** —— 只有几十条、两种语言，
一个 `AtomicBool` + `match` 足够，还能避免 `--offline --locked` 构建时多拉依赖树。
语言由前端 `setLang` 经 `bridge.js` 推到 Rust 的 `set_lang` 命令。

> **已知边界**：Rust 进程比 WebView 早，启动时读不到前端的 localStorage，
> 所以重启后的**第一条**错误消息可能用中文默认值。前端 boot 完成会立刻补推一次，
> 之后整个会话都正确。这条已写进 `desktop/README.md`。

### 四、这一版最重要的不是修了什么，而是**测试为什么以前没抓到**

1.3.6 的 i18n 覆盖率测试是绿的，判据 `I.T(s) !== s` 也没错 —— 错的是**取样范围**：

```js
const files = [
  'app/js/app.js', 'app/js/store.js', 'app/js/player.js', 'app/js/netease.js',
  'app/js/log.js', 'app/js/perf.js', 'app/js/qrcode.js', 'app/js/lrc.js',
];
```

`L10n.java`、`NeteaseClient.java`、`bridge.js`、`netease.rs` **一个都不在**。
判据再严，看不见那一半代码，结论就比看起来窄。

现在补了两条：

- `原生层：会被用户看到的中文文案都已包 L10n.t` —— 扫 Java，排除注释/日志/内部异常
- `原生层判据有效：未包 L10n.t 的中文串会被抓出` —— **元测试**，证明上一条真的会红

第二条是关键：没有它，「断言通过」可能只是因为它什么都没看见。
这条测试**当场抓出了「非法接口路径」三处漏翻**，已一并修掉。

### 五、顺带修正的一处文档错误

1.3.5 的 CHANGELOG 写「三端同步」时，读者会以为多语言覆盖了全部界面。
实际是：**前端文案三端同步；原生层只有 Android 翻了；安装向导完全没翻。**
这一版把这句话拆开说清楚，而不是继续用一个笼统的「三端同步」覆盖三种不同状态。

### 六、已知限制（如实列出）

1. **安装向导语言未在本机验证** —— 无 NSIS 编译器、无 Windows 环境，见上文。
2. **桌面端重启后第一条错误消息可能是中文** —— Rust 早于 WebView 启动，见上文。

## 1.3.6 — 第十三个版本

> **本次依据**：来自 MiniMax M3.1 Flash 的 1.3.5 代码审查报告
> （`docs/code_review_record/代码审查_1.3.5.md`，52 条：2 blocker / 16 high / 16 medium / 18 low）。
> **实现与文档**：Deepseek V4.1 Flash 1017。

这一版**没有新功能**，是纯整改版。但改的几乎全是「护栏」而不是「功能」——
52 条里最扎眼的那部分，共同特征是**单看每一处都读起来没问题，合起来就失灵**。

### 一、两条 blocker：护栏自己坏了

**B-1 Cargo.toml 的 `[package] version` 可以是陈旧的，而三处检查同时报绿**

`version` 在 TOML 里是**任何表**都合法的键。旧实现对「文件里第一处 `^version =`」做替换
和断言 —— 改的和查的是同一个错误判据，所以断言恒等于改写结果。
只要在 `[package]` 之前多一个带 `version` 的表，同步就静默写到错的表，
而桌面安装包的版本号永远停在旧值。

这是 1.3.0 的 D-02 原样复发。**根治办法是取消「同一判据抄多份」这个结构**：

- 新增 `scripts/version-facts.js` 作为**唯一版本解析器**（Cargo.toml 走 `[package]` 段内定位）
- `android/sync-version.sh` 收尾调它做一次**独立实现**的复核 —— 独立才叫外部校验，
  判据本身错了才查得出来
- checker 与 CI 都调同一个解析器
- 副本清单在三个地方声明（解析器 / 同步脚本 `SYNC_TARGETS` / CONTRIBUTING.md 表格），
  checker 的 `[G]` 项逐一比对，任何一处漂移直接红

**B-2 i18n 覆盖测试宣称「覆盖所有中文界面文案」，实际有 3 处英文态中文裸露**

测试的判据是「这个串在词典里」，而真正的判据应该是「**引擎在英文态下真的把它翻成了不同的文本**」。
两者在「键存在但整串匹配不上」时分离 —— 那正是漏掉的 3 处。
现在改判据为 `I.T(s) !== s`，并把含模板插值的串拆成静态片段一起检查。

### 二、最伤用户的一条：歌名与歌词被翻译了

**H-1 `SKIP_SEL` 只在「插入时」生效，`textContent` 与 `setAttribute` 通路完全绕过它**

i18n 引擎有三条写 DOM 的通路，只有第一条（`walk()` 递归插入）查了跳过名单。
而 `app.js` 里所有 `textContent = ` 赋值（歌名、歌词行、评论计数）走的是第二条，
`setAttribute('aria-label', …)` 走第三条 —— 两者都不查。

实测后果：任何歌名恰好命中词典里的短词（`全部`/`深`/`浅`/`自动`/`推荐`… 有数百条）
就会在英文界面里变成 `All`/`Dark`/`Auto`，**用户看到的歌名与实际播放的文件不一致**；
中文歌词只要结尾命中片段（` 分钟` → ` min`）就会被改成中英混排。

现在抽出共用的 `inSkip(node)`（向上遍历祖先），三条通路全部加守卫。

**H-2 `translateAttr` 的源文本缓存永不刷新**

缓存只在第一次写入，而 attributes 分支又没有「这是我们自己写的」判据 ——
业务代码 `setAttribute('aria-label', '展开导航')` 会被引擎改回旧译文
「Collapse navigation」。英文界面下侧栏折叠按钮的 aria-label **无论展开还是收起，
读屏永远读「收起」**。这是无障碍层面的实际错误，不只是文案问题。

### 三、状态栏歌词「解锁」按钮完全无效（1.2.3 引入，拖了两个版本）

**H-14** 浮层永远锁定，拖不动也点不了，且没有任何报错。

根因是一条被提前 `return` 挡住的调用：

- `show()` 里**无条件**写死 `FLAG_NOT_TOUCHABLE`
- 唯一能去掉它的是 `updateLayoutFlags()`，而它的调用点全在
  `configure()` 的 `if (!added || view == null || lp == null) return;` **之后**
- 前端走的是 `configure()` → `show()` 的顺序，`configure` 执行时浮层还没
  `addView`（`added == false`），当场 return

旁证：`setLocked()` 全仓零调用方 —— 1.2.3 删掉 `lockLyricOverlay` 桥方法时，
把「运行中改锁定」的唯一通路一起删了，而新的通路没补上这一步。

现在统一走 `flagsFor(locked)`，与 `updateLayoutFlags()` 同一个算法，
两边不可能再漂。

### 四、局域网越权：默认监听改成只认本机

**H-9** 三处叠加构成一条完整的越权链：

1. `listen(0.0.0.0)` → 对整个局域网可达（README 还明确教用户这么做）
2. `allowedHosts()` 把本机所有网卡 IP 加进白名单 → Host 校验失效
3. 令牌签发只看 `Sec-Fetch-*` 等**客户端可自行伪造**的头
4. 令牌绑定来源 IP → 局域网设备从自己 IP 签的令牌恰好能用
5. 于是带着 `.ripple-cookie` 里的 `MUSIC_U` 调用 `/ncm/like`、`/ncm/comment_add`、`/ncm/logout`

**这不是「读到歌名」这种只读暴露，是可写的账号操作。**

现在的处理：**默认只监听 `127.0.0.1`**，局域网访问变成用 `--lan` /
`RIPPLE_LAN=1` **主动开启**的行为；签发兜底要求真实 `Origin` / `Referer`；
新 IP 签发令牌时服务端打一行醒目日志。
`SECURITY.md` 里「防局域网」的说法也改成了与实现一致的表述 ——
文档不该给出比实现更强的安全感。

### 五、其余 high / medium / low 摘要

| 条目 | 问题 | 处理 |
|---|---|---|
| H-3 | 「恢复默认设置」把 `lang` 重置为中文但不通知引擎 → 界面仍英文、存档已中文，下次启动静默变回 | 语言不参与重置；末尾调 `applyLangSetting()` 重翻整页 |
| H-4 | `sw.js` 的 `SHELL` 缺 `lyricfill.js` → 离线首开 504，`LF` 为 null 后每 100ms 抛 TypeError | 补进 SHELL + 调用点加 `!LF` 守卫 + checker 加 [F] 项机器比对 |
| H-5 | `CrashLog`/`RippleApp` 的版本副本完全不在 checker 覆盖内 | 副本从 4 处扩到 8 处，且与同步脚本、文档三方比对 |
| H-6 | 上游路径一致性只覆盖 17 个命令里的 13 个 | 放宽提取（按块切、展开委托、支持局部变量路径），改成「每条命令都必须三端齐全」 |
| H-7 | 413 路径 `req.destroy()` 毒化 keep-alive 池 → 下一个请求 ECONNRESET（实测 26/30） | 写 413 时加 `Connection: close`，实测 **30/30** |
| H-8 | 通知渠道名切语言后永不更新 | 删掉「已存在就 return」；切语言后重建渠道（**并连带修正 1.3.5 里那句错误的「平台限制」说明**） |
| H-10 | 桌面端 `mediaState` 是假实现 → 设置页假承诺「通知栏/锁屏/耳机键可控」 | 删掉占位实现，让它自然降级 |
| H-11 | 桌面端缺 16 个桥方法（含 `systemDark`、整套 `log*`） | 补 `systemDark`（桌面端「跟随系统」主题以前永远是浅色）与原生文件日志；其余逐条判明「该不该加」并写进注释 |
| H-12 | 歌词窗收不到命令结果 | 结果投给**所有** webview，不再写死 `main` |
| H-13 | 单实例保护形同虚设（已有活实例也返回 true） | 区分「活实例 → 拒绝」与「陈旧锁 → 接管」 |
| H-15 | 先 `delete()` 再读 `length()` → 错误文案里的字节数永远是 0 | 先取值再删 |
| H-16 | 下载目录里错误日志仍挤掉真崩溃报告 | 错误日志独立前缀 + 独立配额 |
| M-1 | CJK 打头的拼接串永不翻译 | T() 增加「按 ` · ` 切段」一级 |
| M-2 | checker 不查 `sw.js` 的 SHELL vs `index.html` | 新增 [F] 项 |
| M-3 | `build-apk.sh` 从不校验产物里的版本号 | 用 `aapt2 dump badging` 读回产物断言 |
| M-5 | `build.gradle` 的 sed 无锚点唯一性约束 | 收敛到统一写法 |
| M-6 | `CONTRIBUTING.md` 的版本副本清单只列 5 处（实际 8 处） | 补齐，并由 [G] 项守住 |
| M-7 | CI 的 `node --check` glob 漏掉 `app/js/lang/*.js` 与 `server-security.js` | 补齐（语言包是英文界面的单点，以前语法错误 CI 不红） |
| M-8 | `tests/heartmode.test.js` 是**重言式测试**：把实现抄到测试里再测副本 | 改成从源码切出函数体、用 `new Function` 真跑；并加一条**元测试**证明「实现被改坏时测试会红」 |
| M-9 | `perf.js` 自动降级时不通知前端 → 低配下歌词模糊仍在生效 | `perf.js` 在类真的翻转时派发事件，前端接住重算 |
| M-10 | 6 处运行时拼接的计数/标题文案绕过 i18n | 统一走 `TT()` 整串模板 |
| M-11 | 中文态下不刷新「源文本」→ 中文态改过的文案切回英文仍是中文 | 中文态也保持观察器，只刷新源文本不写 DOM |
| M-12 | 切语言后通知栏三个按钮标题不变（通知指纹里没有语言） | 把语言加进 `notifKey` |
| M-13 | 错误消息含 U+2028/U+2029 时整段响应变非法 JSON → 前端干等 25 秒 | 两处转义点都补上 |
| M-14 | 状态栏歌词驱动在句长未知时不排帧，恢复播放后永久停摆 | 去掉该门禁 |
| M-15 | 桌面端歌词窗「首次创建」与「恢复默认位置」落在两个不同地方 | 抽成同一个函数、统一坐标口径，恢复后回写位置 |
| M-16 | 歌词窗首帧拿不到 `lineDur`/`baseProgress` → 第一句填充静止 | 两份 payload 合成唯一的构造函数 |
| L-1 | `--glass-strength` 的 CSS 首屏兜底 `.65` 是旧值域残留（新默认应为 `.5`） | 改值 + 更正过期注释 |
| L-8 | `build-apk.sh` 的 `javac`/`d8` 用未加引号的命令替换（路径含空格会碎） | 改 `mapfile -d` 数组 |

其余 low（桌面端 URL 过滤、`intent://` 协议、封面线程池、MediaStore owner 校验、
通知权限判定、JSON 构造、死代码与过期注释等）一并清理。

### 六、这一版顺手抓到的**真问题**（不是报告里的条目）

修 M-8 把测试改成跑真实源码之后，测试立刻抓出两个真实缺陷 ——
这两个在「测副本」的旧测试下是**永远看不见**的：

1. `netease.js` 的 `mapSong(null)` 直接抛 `TypeError`。上游列表里夹一个 null
   （下架歌曲、版权占位、接口偶发空元素）就会让整个 `.map()` 中断，
   上层表现为「这张歌单整页空」，日志里只有一句读不到上下文的报错。
2. `heartMode` 里的 `pick(x)` 对 null 直接解引用 `x.songInfo`，同样会中断整条链路。

修法：`mapSong` 对非对象返回 null；新增统一的 `mapSongs(arr, pick)` 助手把过滤规则
收在一处（原来十几个调用点各写各的 `.map()`，其中一半忘了过滤空值）。

### 七、测试与验证

| 项 | 结果 |
|---|---|
| 全量单元测试 | **204 / 204** |
| 名单一致性 checker | **全部通过**（A/B/C/D/E/F/G 七段） |
| B-1 mutation | 构造「`[package]` 之前有 version 键」→ checker **报红** |
| H-5 mutation | 改坏 `CrashLog`/`RippleApp` 版本 → 报红 |
| H-6 mutation | 三端路径不一致 → 报红（且新判定抓出了原来漏掉的第 4 个命令 `comments`） |
| M-5 mutation | `build.gradle` 两处锚点 → 脚本报错而不是静默改两处 |
| M-8 mutation | 把真实实现的逐层探测删掉 → 元测试**报红** |
| M-3 产物校验 | `[ok] 产物版本校验通过：versionCode=136 versionName=1.3.6` |
| H-7 实测 | 413 竞态复现脚本：改前 26/30，改后 **30/30** |
| H-9 实测 | 默认启动监听 `127.0.0.1`，启动日志明确提示「手机访问需加 --lan」 |
| Android | `bash android/build-apk.sh` 真编译通过 |
| Rust | `rustfmt --check` 通过（**本机无 cargo，未做完整编译验证**） |

### 八、已知限制

- **桌面端 Rust 未做完整编译验证**。本机 `--offline` 的 crate 缓存里缺 `adler2`，
  `cargo check` 无法完成；改动只经过 `rustfmt` 语法校验 + 逐行人工复核。
  风险最高的三处：`WorkerPool` 手写线程池、单实例返回值语义变更、歌词窗位置口径统一。
  这些在 CI（`.github/workflows/desktop-build.yml`）上会真编译。
- `H-9` 的「把 HTTP 请求移出锁保护范围」这半个建议**本轮未做**：
  `Client::call(&mut self)` 内部会读 cookie 并在收到 Set-Cookie 后就地合并回写，
  拆成两阶段需要一个不能编译验证的新 API。用无法验证的设计去改
  网络与登录态的核心路径，风险远大于「请求偶尔排队」这个可用性瑕疵。
- 桌面端歌词窗结果通道按「投给所有 webview」实现，而不是按 cbId 记录发起窗口。
  两个窗口的规模下前者更简单且无害（没有对应 cbId 的窗口是 no-op）；
  窗口数变多或回调开始有副作用时应改成记账式。
---

## 1.3.5 — 第十二个版本

> **本次依据**：用户提出的六项体验问题（界面多语言 / 歌词换句动画 / 换句高斯模糊 /
> 主题快速切换 / 玻璃强度值域）。
> **实现与文档**：Deepseek V4.1 Flash 1017。

这一版是**体验版**：五项是新功能或观感调整，一项是行为修正。三端（Android / Windows / Linux）同步。

### 一、界面多语言（中文 / English，可继续增加）

**为什么不是常见的 `t('settings.appearance.glass')` 那套**

这个项目有 660 多条界面文案，散在 8600 行 `app.js` 与 890 行 `index.html` 里，
其中绝大多数是 `toast('已刷新', …)` 这种一次性字面量。改成键名意味着要动几百个调用点，
每一处都是一次改错的机会 —— 而改错的表现是「文案消失」或「键名露出来」，比不翻译更糟。

所以采用**以中文原文为 key**：`T('玻璃强度')` → `"Glass intensity"`。好处有两层：

- 没翻译的条目**自动回落中文**，永远不会出现空串或裸键名；
- 词条与代码同形，改代码时一眼能看出这句有没有译文。

**三条翻译通路（缺一条就会漏）**

| 通路 | 覆盖面 | 做法 |
|---|---|---|
| 静态 HTML | 190 条 | 加载时整棵 DOM 走一遍 |
| 运行时插入的 DOM | 500+ 条 | `MutationObserver` 接住，**不用改任何调用点** |
| 带插值的模板 | 20 条 | 源码里显式包一层 `TT('共 {n} 首', {n: 3})` |

**几个必须处理的细节**

- **片段拼接**：`n + ' 首'` 这种拼出来的串整串查不到词典。引擎额外做「首/尾片段替换」，
  所以 `30 分钟` → `30 min`、`3 首本机文件` → `3 local files`（长片段优先，
  否则会被拆成 `3 songs本机文件`）。
- **含 HTML 的词条**：`<div class="empty"><b>这里还没有音乐</b>…` 整串不会命中 ——
  浏览器把 `innerHTML` 解析成一堆文本节点，引擎看到的是单个短句。
  所以注册词典时把这类条目按标签切开，把**内部文本段**也补成词条。
- **单字片段会误伤**：真机上抓到 `深` → `Dark` 把 hero 标题
  「深夜很长，歌会一首接一首」改成了「**Dark**夜很长，」。原因是片段以中文打头就会被
  当成前缀去匹配。现在片段必须**以非中文开头**（空格/标点）才参与匹配。
- **不翻远程数据**：歌名、艺人、专辑、歌词、评论一律不动。除了「词典里本来就没有它们」，
  还显式跳过 `.lyric` / `#npTitle` / `.r-tx` / `#cmtBody` 等容器 ——
  避免「恰好叫『全部』的歌被译成 All」这种极低概率但很难解释的现象。
- **不翻日志**：`Log.add` / `console.*` 里的是给开发者看的，翻了反而不利于检索。

**英文排版单独一套**

只换文案不调排版必然出问题：`"Volume normalization"` 比「音量归一化」宽得多，
而设置页一行左边 30px 图标、右边是开关，中间只剩 200~240px。
所以 `html.lang-en` 下单独调：设置行 `min-height` 52→56px、小字统一抬 0.5px、
行高 1.55、`overflow-wrap:break-word` 兜住超长单词、tabbar 标签单行省略而不是折行。
**中文态一个像素都不变** —— 那边已按对比度和行高调过多轮了。

**原生层也要同步**

通知渠道名、通知栏三个动作按钮、崩溃页、「安装未知应用」引导都在 Java 里，网页翻不到。
新增 `L10n.java`（`t(zh, en)` 两参，不建词典表），31 处包好，由 `RippleNative.setLang()`
在切语言时同步。

> **当时的判断是错的（1.3.6 已修）**：这里原写作「Android 平台不允许给已创建的渠道改名」，
> 实际不是 —— 官方文档明确写着 `createNotificationChannel()` 对已存在的渠道会**更新
> name / description**（只有 importance / sound / vibration 这类用户可改项会被忽略）。
> 真正挡住更新的是代码里那句 `if (ch != null) return;`：渠道已存在就直接返回，
> 根本走不到创建调用。把代码 bug 记成平台限制的直接后果是**后续维护者不会再去修它**，
> 所以 1.3.6 一并改正了这句说明，见 1.3.6 章节。

**以后加第三门语言**：新建 `app/js/lang/xx.js` 调 `I18n.register('xx', '自名', 词典)`，
在 `index.html` 加一行 `<script>`，在 `sw.js` 的 `SHELL` 加一条，再往 `store.js` 的
`ENUMS.lang` 补一个 code。四处都有注释指引；`tests/i18n.test.js` 会检查后两处与前两处一致。

### 二、上一句 / 下一句歌词的平滑过渡

改动前换句是**瞬时**的：直接改 `textContent`，浏览器下一帧就画出新文字，视觉上「啪」地跳一下，
「上一句往上走、下一句从下面来」这个方向感完全丢失。

**为什么不能只给 `.ln` 加 transition**：换句改的是文本内容，不是可过渡的属性。
`opacity` 淡出放出来的会是**新文字**在淡出 —— 看起来像闪了一下，比不动更糟。

所以用两层叠：

1. 换句**前**把当前三行拷进快照层 `#lyrGhost`（绝对定位，尺寸吃同一个 `--lyr-lh`）；
2. 换句后快照层向上 + 模糊淡出，新的三行从下方 + 模糊淡入。

时长单列 `--lyr-roll: .26s`，不复用 `--dur(.42s)` —— 歌词两三秒换一次，.42s 会让整片
歌词一直是糊的、在动；`.22s` 又快到看不出方向。

两种「换句」不做动画：**换歌**（那是另一个语义，滚进来像刚才那句被扔掉）
和**拖进度条跳转**（那是跳不是滚），由 `_lyricRollArmed` / `wentBack` 判断。

### 三、换句时的高斯模糊（高画质）

就是上面过渡里的 `filter:blur(3px)` → `0`。

- **只在 `html:not(.perf-low)` 下启用**：低配机上每帧对文字层做 blur 是纯亏，
  而这个过渡只有 260ms，少了模糊依然是「平滑地滚过去」，语义完整。
- **尊重 `prefers-reduced-motion`**：系统里明确说过别动，就不为了好看去违反（`responsive.css` 有兜底）。

### 四、歌词模糊：非当前句按距离逐级加深（新设置，高画质专属）

展开的整篇歌词里，**离当前句越远越模糊**，而不是「一行清楚、其余一样糊」：

| 离当前句 | 模糊半径 |
|---|---|
| 0（当前句） | 不模糊 |
| 1（上下各一句） | 0.2px |
| 2 | 0.45px |
| 3 | 0.8px |
| 4 及以上 | 1.25px（封顶） |

比「均匀降低不透明度」更能把视线锁在当前句上 —— 人眼对**结构**（笔画能否分辨）
比对亮度敏感得多。参考的是 iOS 音乐那种焦点在中间、越远越虚的层次感。

**新增设置「歌词模糊」，默认开启**，位置：
- 「我的 → 歌词 → 歌词模糊」
- 播放器右上角「…」→ 歌词分组末尾

两处都是**只在高画质下出现**。低配时它本来就不生效
（几十行带 `filter` 的文字 = 几十个离屏合成层），留一个拨了没反应的开关比不显示更糟。

**实现上的三个取舍**：

1. **用逐行 `filter:blur` 而不是容器 mask 渐变**。容器 `.lyric` 已经有一层上下 mask
   做整体淡出，两套叠加时 mask 会让 blur 的边缘算不准，还会把相邻行糊到一起。
   逐行 filter 各算各的，正是「一行一行分出层次」的效果。
2. **深度用 `data-lbd` 属性分档，不写行内 filter**。行内样式优先级最高，
   关掉开关后残留的 filter 会压过样式表，只能逐行 `removeProperty`。
   用属性 + 根元素正向类 `html.lyr-blur` 门控，一关就整体失效。
3. **半径要小，并按「能看清字」这条线来收**。数值经过两轮真机调整：
   初版 `0.5 / 1.2 / 2.4 / 4` 被反馈「太强了、看不清字」（4px 在 14px 的字上
   化成一团），收到 `0.2 / 0.6 / 1.2 / 2` 后仍偏重，最终定为
   `0.2 / 0.45 / 0.8 / 1.25`。
   紧邻那一句保持 0.2px 不动 —— 它已经是「能否感知到」的下限，
   再压就等于把功能关掉，所以只压后三档，并让倍数递减
   （2.25× → 1.78× → 1.56×）：由近及远先快后慢，
   近处区分度够、远处不会突然一刀。等差四档在相邻行之间分辨不出，层次会消失。

换句时按新的当前句重标一遍深度（只在 `changed` 时做，不是每 100ms）；
重建歌词 DOM 后也补标一次，否则模糊要等下次换句才出现。

「减少动效」下**保留模糊本身**、只关掉过渡 —— 模糊是静态层次，不涉及运动，
关掉反而让整篇歌词变成一坨等重的文字，更难读。这一点和换句动画的处理不同。

### 五、主题快速切换：自动模式下不再「切了没变化」

**改动前**：顶栏那颗按钮按 `dark → light → auto` 循环。从 `auto` 出发会先到 `dark` ——
**如果系统本来就是深色，这一次点击屏幕上什么都没变**（只有 toast 文案变了），
用户会以为按钮坏了，得连点两次。

**改动后**：这是「快速切换深浅」的按钮，不是「循环三个档位」的按钮。

- 深色 ⇄ 浅色（不变）
- 自动 → 跳到**当前实际显示的反面**，并停在那个显式档位上
- 停在显式档位后，再点就继续在深/浅之间来回

为什么自动态要跳到显式档位而不是留在 auto：留在 auto 的话每一击都要看屏幕才知道结果，
这不是「快速切换」该有的手感。想回到「跟随系统」的入口是设置页那段三分段控件，语义不冲突。

两个主题模式（`auto` 落在深色 / 落在浅色）都按这套走。

### 六、玻璃强度改成字面小数值

| | 旧 | 新 |
|---|---|---|
| 范围 | 0 ~ 40 px | **0 ~ 4 px** |
| 默认 | 26 px | **2 px** |
| 步长 | 2 | **0.1**（40 档，比原来细 20 倍） |

**为什么改**：26px 模糊早就不是「玻璃」了 —— 隔着它基本看不到底下的东西。
实测 2px 的观感最好，4px 以上就看不见下面，而玻璃要的是通透。
所以按字面执行，不做任何缩放。

**三处必须一起改**（漏一处就会出现「拖到底也只有一点点效果」）：

1. `store.js` 的 `DEFAULTS.glassBlur` 与 `NUM_RANGE`
2. `app.js` 里 `--glass-strength` 的**归一化分母**（`/40` → `/4`）——
   这个最隐蔽：模糊本身是好的，只有折射和高光几乎不动
3. `base.css` 首帧兜底的 `--glass-blur`

**老用户迁移（`schema` 5 → 6）**：老存档里存的是旧值域的数。只改 `DEFAULTS` 的话，
老用户的值会被 `NUM_RANGE` **静默钳成 4** —— 表现为「玻璃突然变成最厚的一档」，
和他自己的选择毫无关系。所以按 `÷10` 换算，保住他在滑块上的相对位置；
但旧默认值 26 直接落到新默认值 2，否则「从没动过设置」的人看到 2.6 而新装的是 2.0。

顺手修掉一个 `Number(null) === 0` 的坑：存档里 `glassBlur: null` 会被换算成 0
（玻璃彻底关掉），而 `coerceSettings` 明明把它当无效值。两套口径现在一致了。

### 七、测试与已知限制

新增 `tests/i18n.test.js`（16 条 + 迁移 11 条），全量 **197 / 197 通过**。
其中最有价值的一条是「词典覆盖源码里所有中文界面文案」—— 缺一条就会静默回落中文，
而没人会一条条去数 660 个文案，只能靠机器比对。

**这一版没做的事**：

- 通知渠道名不随语言变（Android 平台限制，见上）。
- 歌词窗（状态栏浮层 / 桌面独立小窗）里的文字**不翻译** —— 那里显示的是歌词内容本身，
  属于远程数据。
- 歌词模糊只做在**展开的整篇**上。收起态那三行本来就只有三行、且中间那行是当前句，
  逐级模糊看不出层次，反而让上下两句更难读（它们正是「接下来要唱什么」的预告）。
- 桌面端只有窗口按钮做了本地化。Tauri 用的是无边框窗口，标题栏是网页自己画的，
  没有系统菜单可翻。
- `ApkProvider` / `NeteaseClient` 里的中文异常消息没翻 —— 那些走内部异常路径，不露给用户。

---

## 1.3.4 — 第十一个版本

> **本次依据**：来自 Hy4 Flash 的 1.3.3 代码审查报告，
> 把剩余未完成的 18 条全部做完（3 high / 7 medium / 8 low）。
> **实现与文档**：Deepseek V4.1 Flash 1017。

这一版没有新功能，是**纯整改版** —— 上一版把「歌词染色」做对了，
但审查报告指出还有一批遗留问题（含 3 个 high），这一版清完。

### 一、三个 high

**S-01 登出竞态：慢请求会把登录态复活**

`epochAtStart` 原来写在 `https.request` 的**响应回调**里 —— 那是响应头到达的时刻，
用户可能早就点过退出了（`cookieEpoch` 已自增）。于是采到的是新代际、
后面的 `epochAtStart !== cookieEpoch` 永远相等，代际保护完全失效：
一个慢请求（`status` 串发的 vip/level/like、大歌单）的 `Set-Cookie`
会在登出之后把 `MUSIC_U` 合并回 `cookieJar` 并写盘，**下次启动又处于登录态**。

这是 1.2.2 审查 S-03 的不完整修复 —— 机制建对了，采样点放错了。
现在把采样移到 `https.request` 调用**之前**。

**D-01 歌词窗「未锁定可拖动」从未实现**

Tauri 2 的拖动靠 `data-tauri-drag-region` 属性找拖拽区域，而 `lyric.html`
全文没有这个属性 —— 鼠标拖歌词窗纹丝不动，只有 WM 的 Alt+拖动有效。
README 却把「可拖动」列为已实现。

已给 `<div id="wrap">` 加上 `data-tauri-drag-region="deep"`
（必须用 `deep`：点在 `<span id="t">` 子节点时裸属性会因 `el !== composedPath[0]` 失效）。

**D-02 桌面桥缺 `setLyricTiming`，后台填充回退到坏路径**

`app.js` 用 `typeof N.setLyricTiming === 'function'` 判断走「基准点 + 外推」
还是「逐帧推送」。桌面桥没有这个方法 → 永远走后者。
而歌词窗最主要的用法恰恰是**切到别的程序时看**，那时主窗口 rAF 暂停、
ticker 被 clearInterval，逐帧推送断流 → 退化成「一下填满、换句才动」，
正是 1.3.3 在 Android 上花十一轮才修掉的那个症状。

已补全三层：
- `bridge.js` 加 `setLyricTiming(p, lineDur, rate, playing)`
- Rust 加 `lyric_overlay_timing` 命令 + `LyricState` 四个基准字段
- `lyric.html` 用 `performance.now()` 自行外推（不额外开定时器，
  那个窗口自己可见、rAF 照常运行）

### 二、七个 medium

| 编号 | 问题 | 修法 |
|---|---|---|
| E-03 | 亮度兜底写在反色**之后**，默认紫反色得 `#4C5D00`（亮度 0.094）又被改回紫 —— 「深色模式自动反色」对默认色永远无效 | 兜底移到反色之前、只判用户选的原色；开了反色则完全不干预 |
| E-04 | 用户主动选的暗色填充被静默换成紫，与 store v5 迁移「尊重 #000000」冲突 | 兜底只认「已知脏数据」（`#000000` / `#4C5D00`），其余不动 |
| E-06 | v1→v2 迁移无条件重开用户主动关掉的 `sbFill` | 新增 `sbFillUserSet` 标记，由设置变更入口写入；有标记则不迁移 |
| E-07 | `Store.set()` 的 rAF 合帧，排队后立刻锁屏会丢这批设置 | 每次 set 重看可见性；发现已隐藏且挂着 rAF 就 `cancelAnimationFrame` 并改 `setTimeout` 立即补写 |
| S-02 | 「换 IP 后失效」测试名不副实（`host` 写死 127.0.0.1），`tokenValid` 零覆盖 | helper 支持 `localAddress`，用 127.0.0.2 真正换源地址，断言 401 |
| D-03 | 位置坐标单位错配（存物理像素、恢复当逻辑像素），HiDPI 越拖越偏 | `lyric_save_pos` 收到物理坐标后除以 `scale_factor()` 再存 |
| D-04 | 「恢复默认位置」对已存在窗口无效，且不删 `lyric-pos.json` | 检测 x/y 由 ≥0 变 <0 → 删文件、清 state、对已有窗口真的 `set_position` |
| D-05 | 单实例没用真 O_EXCL、退出不删 lock，pid 复用后永久拒绝启动 | 改 `OpenOptions.create_new(true)`（真 `O_CREAT|O_EXCL`）；退出时校验 pid 后删 lock |
| D-06 | `can_draw_overlay` / `request_overlay_permission` 是死命令且语义与桥相反 | 删除两条命令与注册；JS 桥硬编码 `true` 本来就是对的 |

### 三、八个 low

| 编号 | 修法 |
|---|---|
| S-03 | workflow `paths` 里 `desktop.yml` → 实际的 `desktop-build.yml` |
| S-04 | `server.js` 注释「3 个槽位」改为引用 `TOKEN_PER_IP` 常量 |
| S-05 | `sw.js` 注释「3 个」→「每 IP 6 个（新 + 5 旧）」 |
| S-06 | `lyricfill.test.js` 条数 21 → 31 |
| S-07 | README「11 个类」→ 12 个 |
| D-07 | 白名单测试自己重写判据、口径与生产相反 → 抽 `is_safe_upstream_path` 共用 |
| D-08 | 删 `netease.rs` 里取一次即丢的死代码 |
| D-09 | capabilities 拆成 `default.json`（main）+ `lyric.json`（歌词窗），按最小权限原则 |
| D-10 | `build-frontend.sh` 补同步 Cargo.toml / Cargo.lock 版本（否则安装包与崩溃日志版本会对不上） |
| D-11 | 桌面 README「已随 1.3.0 发布」→ 1.3.4；「没有未实现项」→ 如实清单（媒体控制/系统通知/macOS） |
| D-12 | 注释引用的 `lyric.rs` 不存在 → 改为指向 `main.rs` 里的注释块 |

### 四、顺带修正

- 桌面端 workflow 头部与 bundle job 注释写着「macOS 默认参与」，
  而实际 `matrix` 只有 Linux + Windows —— 两处自相矛盾的旧注释已改成与事实一致
  （本项目不产出 macOS 包：未签名会被 Gatekeeper 拦，要能双击打开需要
  Apple Developer + 公证，且本机无法验证）

### 五、回归测试：169 → 170

新增/更新 6 条，都直接对着上面某一条：

| 变化 | 对应 |
|---|---|
| `S-13-e2e 令牌` 标题改名 + 真实换 IP 断言 401 | S-02 |
| `E-06：主动关掉过的老用户（有标记）不会被重新打开`（新增） | E-06 |
| `E-06：老存档（无标记）升级后补成 true`（改名改写） | E-06 |
| `迁移后立刻 save()…` 测试数据改为「不带 sbFill」 | E-06 |
| `R-13 状态栏填充…` 断言改为已知坏值口径 | E-03 / E-04 |
| 清单一致性检查同步到 1.3.4 | 版本 |

### 六、检查更新（用户需求）

> 用户原话：「在设置的底下、软件日志的下方加一个检查更新，点击向 GitHub 发送请求
> 查看是否有新版本，每次进入时也要检查有无新版本，然后点击弹窗弹出来的更新按钮
> 可以直接下载新的安装包，然后可以点击安装。其他两端 Windows 和 Linux 也需要。」

**先说一个被否掉的方案**：用户最初的想法其实更大胆 ——「只更新 HTML/CSS/JS，
运行时重启生效」（热更新）。技术上完全可行（本项目无 Gradle、无打包器，
`assets/www` 天然可替换，`sw.js` 还自带版本缓存）。

但**APK 本体只有 0.6 MB**，用户下载一次就完了；而热更新要引入
「可写目录 + 清单签名 + 原子切换 + 自动回滚」一整套机制，
复杂度和风险远高于它省下的那 0.6 MB。所以改为直接下发安装包。

#### Android

设置页「关于」分组、软件日志下方新增「检查更新」一行：

| 能力 | 实现 |
|---|---|
| 检查 | `UpdateChecker.check()` 在**后台单线程**请求 GitHub Release API |
| 节流 | 自动检查 6 小时一次（SharedPreferences 记时间）；手动点击不受限 |
| 下载 | 下到 `cacheDir/update/`，边下边推进度条 |
| 校验 | 按 GitHub 给的 `size` 比对，不一致直接删包报错 |
| 安装 | 自实现 `ApkProvider`（ContentProvider）+ 拉起系统安装器 |

**为什么自己写 ContentProvider**：本项目硬约束是**不用 AndroidX**，
所以用不了 `androidx.core.content.FileProvider`；而 Android 7.0 起
禁止用 `file://` 跨应用传文件，必须给 `content://` URI。
实现刻意收窄：只服务 `cacheDir/update` 目录、只支持读、
文件名含 `/` `\` `..` 一律拒绝、再用 `getCanonicalPath()` 兜底比对 —— 
ContentProvider 一旦授权出去，任何拿到 URI 的组件都能读，可见面必须压到最小。

**为什么下载完先问再装**：弹安装器会盖住整个屏幕，是很强的打断；
用户可能只想先下好等会儿再装。所以先弹「下载完成 → 去安装」的确认框。

**Android 8.0+ 的「安装未知应用」权限**：这是敏感权限但**不是运行时权限**，
系统不会弹框，由用户在设置列表里单独开关。代码用 `canRequestPackageInstalls()`
检测，没开就跳转设置页并 toast 提示 —— 否则用户会觉得「点了没反应」。

#### Windows / Linux

桌面端**只做检查 + 打开下载页**，不代用户执行安装器：
各平台安装方式差异太大（Windows 跑 `setup.exe`、Linux 换 AppImage 或用
`dpkg` 装 deb），由网页安全唤起固定不现实。

- 检查：`app.js` 检测到桌面桥没有 `checkUpdate` 时自动改走 `fetch` 直连
  GitHub API（`tauri.conf.json` 的 `csp` 是 `null`，允许跨域）
- 打开页面：新增 Rust 命令 `open_external`，按平台分别用
  `xdg-open` / `cmd /C start` / `open`；**只接受 http(s) URL**，其余 scheme 拒绝

#### CI 侧配套

GitHub Release API **不提供 versionCode**（那只存在于 APK 内部），
而「哪个版本更新」必须按整数比 —— 按版本名字符串比会在
`1.3.10` vs `1.3.9` 上判错。所以 workflow 在 Release 正文里埋一行
`<!-- ripple-version-code: 134 -->`，App 端解析它；找不到时退化成版本名比较。

#### 这一块没做的事

- **桌面端没有做「下载并安装」**：三个平台没有统一的可唤起安装机制，
  强行做要么需要提权（Linux `pkexec`），要么体验更差。目前是打开下载页
- **没有做增量更新**：每次都是完整 APK（0.6 MB，不值得做差分）

### 七、这一版没做的事

- **桌面端仍未在真实桌面环境跑过**（本机 aarch64 proot 无显示服务器；
  本机 cargo 1.75 离线缓存缺 `adler2 v2.0.1`，`cargo check --offline --locked` 跑不通）。
  本版桌面端改动只做了 `rustfmt --check` 语法/格式级验证 + 逐行静态核对，
  **编译与运行行为需 CI / 用户实测确认**。这一条必须如实写出来。
- 审查报告里「已修复」的 A-01（线程）与 E-01/E-02/E-05 等条目，本版未再改动。

---

## 未发布 · 桌面端（Tauri）验证分支

> 这一节对应 `feat/desktop-tauri` 分支，**不在任何 Release 里**。
> 产物只上传为 Actions Artifacts 供实测，验证通过后再并入 `main`。
>
> **1.3.0 起，下面这些内容已并进上面的 1.3.0 章节**，此处保留为过程记录。


### 一、新增桌面端（Windows / Linux）

用 Tauri 2 把 `app/` 的前端原样搬到桌面，**前端一行不改**（当时约 13000 行，现 8200 行）。

做法是在页面里把 Android 的 `@JavascriptInterface` 桥照原样造一份：
`bridge.js`（当时 86 行，1.3.3 起 377 行 —— 新增了歌词窗等桥方法）
提供 `window.RippleNative`，内部转发到 Tauri 的 Rust 命令。
前端完全感知不到差别 —— 它以为自己在跟 Java 说话。

- **Rust 侧 weapi 加密**：AES-128-CBC 双层 + textbook RSA，与 Java / Node 两侧
  常量逐字符一致。（注：当时记录的「9 条固定向量测试」不准确 —— 实际 8 条且都是自证式，
  真正的 known-answer 测试在 **1.3.1** 补齐，见那一节的 D-11。）这段代码错一个字节，网易云只回
  `{"code":400}`，界面上完全看不出是填充错了还是 base64 换行不同
- **20 个命令**与 Java / server.js 逐条对齐（前端调用 20 个，一个不漏）
- **纯 bash 组装前端**：`build-frontend.sh` 复制 `app/` 并注入桥接层，
  不需要 npm / 前端构建链

### 二、三条判定与已知差异

- **不给桌面端做代码签名**：Windows 证书要花钱、macOS 要 Apple Developer
  （$99/年）+ 公证。选择「如实告知绕过方法」而不是假装安全
- **桌面端取消 macOS**：本机（aarch64 Ubuntu proot）绝对无法产出 macOS 产物，
  需要 Apple SDK 与签名证书。先出 Windows + Linux，macOS 留待有条件时再做
- **扫码登录暂缺**（⚠️ 此条已过时，1.3.0 起不再成立）：底层命令
  （`login_qr_key` / `login_qr_check`）已备好，但当时 UI 还没接。
  **现状：三端都走扫码登录，点「登录网易云」即可，UI 一行未改**
  （`chooseLoginMode` 统一了登录流程）。手写 `MUSIC_U` cookie 已降级为备用方案，
  见 [desktop/README.md](desktop/README.md)。

### 三、开发中修掉的三个真实缺陷

1. **并发时 cookie 会分裂**：最初写成「取出 Client → 请求 → 放回」，
   请求期间共享状态是 `None`，并发命令会各建一个 Client，两个 jar 互相覆盖，
   登录态随机丢失。前端首页确实会并发（每日推荐 + 推荐歌单 + 排行榜同时拉），
   所以是真实缺陷。改成 `Arc<Mutex<Client>>` 共享实例
2. **`mod` 两边都声明**：`main.rs` 和 `lib.rs` 都写 `mod netease;` 会让同一份代码
   编译两次，变成两个互不相干的类型。改成 lib 里 `pub mod`、main 里 `use`
3. **9 处命令参数口径写错**：`like` 实际走 `song/like` 不是 `radio/like`、
   `heart_mode` 用 `songId` 不是 `id`、`song_detail` 的参数是
   `{c:'[{"id":1}]'}` 不是 `ids` 等，已全部按真实实现改正

### 四、文档

主 README 增加了平台矩阵与「桌面端验证中」的说明，并把三处 Android 专属卖点
（通知栏 / 状态栏歌词 / edge-to-edge）明确标注为 Android 专属，避免误导。
`desktop/README.md` 写了功能对照表、未签名包的绕过方法、三个踩坑记录。

---

## 1.3.3 — 第十个版本

> **本次依据**：用户需求 —— 「给三端都增加歌词滚动的功能（状态栏歌词 / 正常展开 / 收起歌词），
> 能随着播放进度的增加而实时覆盖颜色表示已播放部分」。
> **实现与文档**：Deepseek V4.1 Flash 1017。
>
> 这一版是**功能版**：把「歌词跟着声音染色」这件事在四个歌词表面上真正做对 ——
> 状态栏浮层、播放页展开的整篇、播放页收起的三行、桌面端的独立歌词窗。
>
> 回归测试从 160 条增加到 **169 条**（`lyricfill.test.js` 21 → 31，
> `store-migrate.test.js` 18 → 22），三端清单一致性检查同步通过。

### 一、先说清楚改造前是什么样（不然看不出这一版改了什么）

「随进度覆盖颜色」这个能力**改造前名义上就有**，但三处都是错的：

1. **填充比例用的是整首歌曲的进度**，不是当前这一句的。
   `pushSbProgress()` 推的是 `Player.time() / duration` ——
   一首 4 分钟的歌唱到第 10 秒，浮层把当前这一行染了 4%。
   于是「颜色边缘」和「嘴里唱到的字」永远对不上；
   更糟的是换句时整首进度**不会归零**，新句子一上来就带着上一句的颜色。

2. **长歌词在状态栏浮层里不会滚动。**
   `TruncateAt.MARQUEE` 只有在 TextView 处于 `selected` 状态时才滚，
   而浮层窗口带 `FLAG_NOT_FOCUSABLE`（锁定态还带 `FLAG_NOT_TOUCHABLE`），
   永远拿不到焦点 → 永远不 selected。结果是长句被 `maxWidth` 截断后**停在原地**，
   后半句永远看不到。这是用户看到的「状态栏歌词只显示半句」的真正原因。

3. **展开的整篇歌词完全没有染色**，只有「当前行 / 非当前行」两种静态明暗。

### 二、把「这句唱到哪」抽成纯函数并单测

新增 **`app/js/lyricfill.js`**（260 行）——只做数学，不碰 DOM、不读 Store：

- `lineProgress(lines, idx, now, dur)` —— 当前句唱到 0..1 的哪一段
- `estimateLineDur(...)` —— 尾句自己的时长估计
- `toneFor(cur, rel, count)` —— 三行各自该是 `done` / `now` / `todo`

**为什么单独成模块**：`app.js` 有八千多行且直接摸 DOM，没法在 Node 里单测；
而这段换算恰恰是最该被钉住的部分 —— 边界、换句、尾句、offset 任何一条算错，
观感就是「颜色和声音对不上」。

新增 **`tests/lyricfill.test.js`（31 条）**，钉住的关键行为：

| 用例 | 为什么必须有 |
|---|---|
| 恰好等于开始时刻 → 0 | 差一个等号就会「还没唱就先染一点」 |
| 下一句开始的那一刻 → 上一句正好 1 | 否则两句之间有缝、或上一句永远染不满 |
| 尾句刚起头 → 远小于 1 | 尾句没有下一句当终点，最容易「一开口就满屏」 |
| 尾句过一会儿 → 接近 1 | 也不能「永远染不满」 |
| 估计值取中位数 | 不被十几秒的长间奏拽偏（平均数会） |
| 时间戳是 NaN / 字符串 | 脏数据不能把整页拖崩 |
| 同一句内进度单调不减 | 回退会让颜色边缘来回抖 |

> 写测试时**真抓到一个 bug**：`toneFor` 第一版写成「`abs < c` 就是 done，否则 now」，
> `rel=+1` 时 `abs = c+1` 既不小于 `c` 也不越界，落进了 `now` 分支 ——
> 表现为「下一句和当前句同时按进度染色」，两行一起动。测试当场报红。

### 三、三个表面的具体实现

**① 状态栏浮层（Android）**
- `setLyricProgress(p)` 的语义从「整首进度」改成「**当前这一句**的进度」
- **不需要改 Java 接口** —— 原生侧本来就是按比例裁渐变，喂什么比例就染多宽
- `LyricOverlay.setText()` 换句时把 `progress` 归零：前端是「先推新文字、再推新进度」
  两次跨桥，中间必然隔一帧，不归零会让新歌词顶着上一句的 0.99 先渲染一次
- `hide()` 也归零（重开浮层时不会先闪一下「已经唱了一半」）
- **补 `view.setSelected(true)`** —— 修掉上面第 2 条那个「长句不滚动」的 bug
- `applyProgressFill()` 加 `p <= 0` 的纯色短路：避开 0~soft 之间那条 1~2px 的亮边
  （句子短时像文字左边缘被啃掉一块）

**② 播放页展开的整篇**
- 当前行走逐字染色，已唱完的行给纯色 `.done`（不必每行都算渐变）
- **译文不会被掏空**：`background-clip:text` 要求 `-webkit-text-fill-color:transparent`，
  而这个属性会被 `.tr` 子元素继承 —— 译文自己没有渐变背景，
  不救回来就会**整段译文彻底不可见**。CSS 里显式给 `.tr` 还原填充色与裁剪盒

**③ 播放页收起的三行**
- 当前句逐字染色；上一句整行 `.done`；下一句强制清空
- 三行是**固定 DOM 节点**（`lyrPrev`/`lyrCur`/`lyrNext`），换句时身份整体平移 ——
  上一轮的 `--kp` 会跟着节点变成「下一句」，所以每帧都显式清一遍

**④ 桌面端独立歌词窗**
- 无边框、置顶、不进任务栏、可拖动；锁定时鼠标穿透（不挡别的程序）
- 与 Android 同名同签名的 6 个桥方法，前端零改动即走同一条调用

### 四、染色用的颜色是**算出来的**，不是挑的

「已播放」色不能直接用 `--accent`：它是装饰色，不承载可读文字。
实测（背景 `#F1EEEA`）：

| 颜色 | 对比度 | 判定 |
|---|---|---|
| `--accent #b3a2ff`（浅色主题） | **1.91:1** | ✗ 染色歌词是正文级，要 4.5:1 |
| `#5833ff`（同色相压暗） | **5.45:1** | ✓ 过 AA |

所以新增一对令牌 `--karaoke-played` / `--karaoke-togo`，两套主题各自给值：
深色 `#b3a2ff`（9.13:1）、浅色 `#5833ff`（5.45:1）。
压暗只改明度不改色相（hue 251°），浅色主题里它仍是同一族颜色。

### 五、两个开关（都能真的关干净）

设置 → 歌词：**卡拉OK染色**、**标记已唱完**。

> 关掉时不能只是「不再更新」——那一刻当前句往往正染到一半
> （文字是 `transparent` + 渐变背景），只停更新会让它**永久停在半染色状态**，
> 而且看起来像文字被截断。所以 CSS 用 `html.no-karaoke` 强制还原填充色与裁剪盒。

### 六、修掉一处**假红**测试

`server-http.test.js` 里「令牌可用」那条断言写的是 `=== 200`，
而 `/ncm/status` 会**真的请求网易云上游** —— 夜里网络抖一下就是 502，
重跑又绿。这类假红最难排查（看着像自己改坏了，其实是外网）。

改成断言「**不是 401/403/421**（鉴权没拦住）+ 只可能是 200 或 502」：
这条测试关心的是「令牌对不对」，不该依赖网易云通不通。

### 七、补一个**真**缺口：`tauri.conf.json` 的版本号没人管

新加的 `scripts/check-manifest-consistency.js`（1.3.2 引入）这次直接报红：

```
✗ desktop/src-tauri/tauri.conf.json 版本 1.3.2 ≠ version.json 1.3.3
```

原因：那个文件的版本由 `desktop/build-frontend.sh` 写，而它**只在桌面端构建时运行**。
走「改 version.json → 跑 build-apk.sh → dispatch 两个 workflow」这条发版流程时，
它一直停在上一版，直到有人手动跑一次桌面端构建。

症状很隐蔽：本地 APK 对、网页版对，只有桌面安装包版本号是旧的；
而 CI 的版本断言会在桌面 workflow 里报红 —— 看起来像桌面 workflow 自己坏了。

现在 `android/sync-version.sh` 一并同步它（带读回断言）。

### 八、实测反馈的 6 个问题（同版修掉）

> 这一节记录的是 1.3.3 第一轮 APK 实测后报上来的问题。
> 每条都先定位到**根因**再改，不做「看起来好了」的表面修补。

**① 单曲循环重播时，已涂色的进度没清除**

根因：`syncLyric()` 只在「当前句下标变了」时才重算染色。单曲循环重播时
从 0:00 开始，第一句还是第一句 → 下标没变 → 判定为「没换句」→ 跳过更新，
新的一轮从上一轮染到的位置继续。

修法：记录上一次的播放时刻 `lyricLastT`，位置**倒退 0.5 秒以上**就强制重算。
0.5 秒的阈值是为了区分「真实跳转」和「100ms 采样抖动」——
用「任何回退」会让每次 timeupdate 都清一次染色，反而变成闪烁。
顺带也修好了「拖动进度条后染色不重置」「点歌词跳转后染色不重置」。

**② 展开歌词时只应有当前这一句被染色**

改成：只有当前行带染色，换句时把上一轮的节点显式清空（`_lyricFocusNode`）。
已唱完的行用静态 `.done` 高亮色标记，不保留渐变 —— 整篇几十行里只有一行在动，
视线天然被吸过去。

**③ 状态栏歌词没有播放填充动画**

根因不是代码没生效，而是**老用户的设置里存着旧默认值**：
1.3.2 及以前 `sbFill` 默认是 `false`，1.3.3 把默认值改成 `true` 只对
全新安装的人生效；所有升级上来的用户 localStorage 里还是 `false`。

修法：给设置加 `schema` 版本号 + 一次性迁移（v1 → v2 补 `sbFill=true`）。
这是本次最有价值的一处洞察 —— **改默认值对老用户是无效的**，
以后每次改默认值都必须配套迁移。

> 写迁移时被自己的测试抓到一个 bug：`schema` 写在存档最外层，
> 而 `coerceSettings` 拿到的是 `saved.settings`，写成 `saved.schema` 永远读到
> undefined → 迁移每次启动都跑 → 用户手动关掉的开关一重启又自己打开、
> 而且永远关不掉。已改为显式传整个存档，并补 8 条测试（`tests/store-migrate.test.js`）。

**④ 染色颜色要可自定义，当前设为默认色**

新增设置项 `karaokeColor`（空串 = 跟随主题）+ 取色器入口。
默认值故意留空而不是写死十六进制：主题有两套，同一个颜色在两套背景上
可读性完全不同（实测 `#b3a2ff` 在浅色底只有 1.91:1，必须压暗成 `#5833ff`
才有 5.45:1），写死必然有一套是错的。

**⑤ 新增加的播放设置，播放器内部右上角也要有**

「播放设置」面板（`renderOptSheet`）补了三个：卡拉OK染色、标记已唱完、染色颜色。
和「我的 → 设置」用同一组 `karaoke*` 键，改任一处两边都会同步。

**⑥ 歌词进度偏慢，到后面越差越多**

这是本次最实质的一个 bug，根因在**时间轴换算**：

LRC 的时间戳是「下一句**开始唱**的时刻」，它和「这一句**唱完**的时刻」
之间可能隔着很长的前奏 / 间奏 / 纯乐器段。旧逻辑直接拿「到下一句的时间差」
当本句演唱时长，于是一句本该 3 秒唱完的词被摊到 15 秒里 ——
颜色以 1/5 的速度爬。而间奏越往后越密，所以**越到后面差得越多**。

修法：`estimateLineDur()` 改成**优先按字数估**（中文咬字速度稳定，约 4.6 字/秒），
再用「相邻间隔中位数」和「整首时长 1/12」逐级兜底，最后把区间夹到 [1.0, 9] 秒；
并且给「到下一句的间隔」加一个 1.6 倍估计值的上限，不允许被长间奏无限拉伸。

实测对比（4 句歌词，第三句后面有 15 秒间奏）：

| 时刻 | 旧逻辑染色 | 新逻辑染色 | 实际听到的 |
|---|---|---|---|
| 9s | 20% | **100%** | 第三句已唱完 |
| 21s | 0%（已切下一句） | 0%（正确切换） | 第四句刚开始 |
| 23s | 13% | **100%** | 第四句已唱完 |

补了 5 条针对性测试，包括「同样字数的两行必须估出同样时长」
（这正是「越差越多」的反面）和「间奏不该拖慢染色」的回归用例。

### 九、状态栏歌词「只在换句时填充」：十一轮排查的完整记录

> 这一节单独写，因为它是本项目排查周期最长、误判最多的一次。
> 完整记录判断过程和每一条被证伪的假设，比只写结论对后来者更有用。

**用户的原始描述（始终没变）**：「只在换句的时候填充」/「一句播完瞬间变满，然后到下一句」。

#### 被证伪的五条假设（都是真 bug，但都不是这一个的根因）

| 轮次 | 假设 | 判定 |
|---|---|---|
| 一 | 进度用的是整首进度而非句内进度 | 真 bug，已修，但不是它 |
| 二 | 老用户 `sbFill=false` 存着 | 真 bug，已修（v1→v2 迁移），但不是它 |
| 三 | 网页后台定时器停摆 | 真 bug，已修（基准点+外推），但不是它 |
| 四 | `invalidate()` 被 WMS 合并 | **误判**。加了 drawMode 三档阶梯，无效 |
| 五 | 染色时长与原生外推时长不一致 | 真 bug，已修（导出 `lineSpan`），但不是它 |
| 六 | 后台无 vsync 导致外推停摆 | 真 bug（Choreographer 确实停），但不是它 |
| 七 | 合成器没取走帧 | **误判**。加了 `translationX(0.01px)`，无效 |

#### 真正的根因（两个，必须同时满足才复现）

**① 帧回调绑在了 JavaBridge 线程**（决定性证据：`Ripple-crash-*-lyric-redraw.txt`）

```
CalledFromWrongThreadException: Expected: main  Calling: JavaBridge
    at LyricOverlay.forceRedraw(LyricOverlay.java:643)
    at LyricOverlay.pushFrame(LyricOverlay.java:616)
    at Choreographer$FrameDisplayEventReceiver.run(...)
```

`Choreographer.getInstance()` 是**线程绑定**的。`setTiming` 是 `@JavascriptInterface`，
跑在 WebView 的 JavaBridge 线程，于是回调也绑在那里 ——
`view.requestLayout()` 每帧抛异常，被 `catch (Throwable)` 吞掉。
而计数器 `dTicks++` 在 `forceRedraw` **之前**，所以日志显示
「帧在跑（ticks 涨）、绘制不涨（draws 不涨）」——
这个假象把排查引向「WMS 合并 / 合成器」，白绕了两轮。

**② 这块悬浮窗对「改画法」不生效，只对「改内容」生效**

实测对照（这是最终定位的关键）：

| 绘制方式 | 用到的 API | 用户能否看见 |
|---|---|---|
| `p<=0` 纯色 | `setTextColor` | 能 |
| `0<p<1` 渐变 | `getPaint().setShader` | **看不见** |
| `p>=1` 整行纯色 | `setTextColor` | **能（瞬间变满）** |
| `0<p<1` 裁剪双层 | `canvas.clipRect`（在 TextView 里） | **看不见** |

`TYPE_APPLICATION_OVERLAY` + `FLAG_NOT_FOCUSABLE` 的独立窗口，
在 vivo OriginOS 上其 Canvas 绘制结果会被按「静止窗口」缓存，
只有**内容 / 布局层面的变更**才刷新。

#### 最终修法

`FillTextView` 从 `TextView` 改为**自绘 `View`**，把三件事全部移出布局系统：

| 需求 | 实现 | 是否触发布局 |
|---|---|---|
| 染色 | `canvas.clipRect` + 二次 `drawText` | 否 |
| 长句滚动 | 绘制起点偏移 `offX` | 否 |
| 进度更新 | 只改一个 `float` + `invalidate` | 否 |

三者都是纯绘制参数，**measure/layout 完全不参与**，因此不可能再抖动；
染色边界从「字符」（`ForegroundColorSpan` 的最小粒度）变成**像素**，逐帧连续移动。

同时删掉了两轮误判堆出来的补丁塔：`drawMode` 三档阶梯、
`translationX` 微位移、`probeDrawRate` 探测、`Choreographer` 分支全部移除。
`forceRedraw()` 从三十多行缩到一次 `invalidate()`。

#### 一条给后来者的经验

**先看崩溃日志，再看计数器。** 这次 `draws` 这个「看起来很有信息量」的指标
连续误导了两轮 —— 因为它统计的是「代码执行了几次」，而不是「画面变了几次」。
真正的铁证一直在 `/sdcard/Download/Ripple-crash-*-lyric-redraw.txt` 里躺着。

### 十、Release 说明支持展开 / 收起

更新内容一长（1.3.x 每版 9 个左右的三级小节，中英双版叠加常有 400+ 行），
GitHub Release 页面就得一直往下拉，看完想回头又容易划过头。

现在用 GitHub 原生支持的 `<details>` 做三层结构：

1. **顶部常驻「本版包含」** —— 自动从中文正文抽取全部 `###` 小节标题，
   不折叠。用户一眼就知道这版覆盖了哪几块，不用展开也能扫完；
2. **中文正文** 放进 `<details open>`（默认展开 —— 中文是主要读者）；
3. **英文正文** 放进 `<details>`（默认收起 —— 非中文读者自己点开）。

默认页面高度从 400+ 行压到几十行，「安装包 / SHA-256」在一两屏内就能看到。
内容一个字都不删，想复查细节展开即可。

### 十一、这一版没做的事

- **桌面端的窗口行为只做了代码级验证**，没在真实桌面环境里跑过，没在真实桌面环境里跑过
  （本机是 aarch64 proot，没有可用的显示服务器与合成器；
  `cargo check` / `cargo fmt` 通过，窗口是否真能透明置顶需实测）
- **没做逐字级别的卡拉OK**（那需要 `.lrc` 之外的格式，比如逐字时间轴的 KRC）；
  这一版是**逐句**，句内按时间线性插值
- **没做「唱到哪就自动滚到哪个字」**（横向跟随）。竖屏状态下长句由省略号/跑马灯处理

---

## 1.3.2 — 第九个版本

> **本次依据**：1.3.1 那节「这一版没做的事」的清单 —— 即 1.3.0 审查报告的
> 第三批（下个小版本）+ 第四批（技术债），全部做完。
> **审查与整改执行**：Deepseek V4.1 Flash 1017。
>
> 这一版不新增功能，把上一版如实留下的欠账清干净。

### 一、第三批：交互与可访问性

- **E-05 [medium] 播放设置面板拖滑块看不到数值气泡**
  同一事件内先开后关：`input` 处理器先 `paintSlider(el, true)` 点亮气泡，
  紧接着无条件 `syncOptSheet()` 又把它关掉 —— 1.2.2 专门修过的「气泡显示裸数字
  0.85 / 1.05」因此一次都没被看见，等于修了个不可见的东西。
  修法：`syncOptSheet({ keepTip: true })` + `paintSlider` 支持 `null`（只更新填充与
  文字、不动气泡显隐）；`change`（真正松手）与初次渲染仍按默认收气泡。
- **E-06 [medium] 「换一首」第二次起永远挑到同一首**
  以前是 `use[(dayKey + (force ? 1 : 0)) % use.length]` —— `dayKey` 与 `use.length`
  同日内都不变，所以**每一次** force 都算出同一个下标（连点两次挑到同一首，
  注释还写着「否则点了等于没点」）。改成单调递增游标，换种子时重置。
- **E-08 / E-09 [medium] 队列行与设置行不可键盘访问**
  1.2.3 的可访问性整改给列表行补了语义，但**队列模板没跟进**、**设置页 37 个
  `.set-row` 全是裸 `div`** —— 结果是「能 Tab 到的都是控件、点不动的都是行」，
  恰好把一半入口排除在无障碍树外。
  修法：`.qitem` 补 `role`/`tabindex`/`aria-label`（含「正在播放」与第几首）；
  逐个判定 `.set-row` 的可点性后给 **17 个**补语义（另外 2 个含 `<button role=switch>`
  的行**故意不加** —— 加了会变成「按钮套开关」，读屏念两遍、Enter 行为歧义）；
  键盘委派白名单同步补 `.qitem[tabindex]` / `.set-row[tabindex]`。
  实测：设置页 37 行 → 17 行可 Tab、17 个都有 aria-label。
- **E-16 [medium] `localStorage` 写满后设置永久不落盘且零提示**
  两处 `save()` / `saveProgress()` 的空 `catch` 把 `QuotaExceededError` 静默吞掉：
  「内存里改了、磁盘没改」可以持续整个会话，用户只看到「设了又变回去」，
  而开发者从日志里找不到任何痕迹。
  修法：首次失败先**瘦身重试一次**（history 200→100、onlineCache 60→30，多数情况
  这一下就救回来了）；仍失败则记日志 + 弹一次 toast（`_saveFailed` 防刷屏），
  进度写盘失败只记日志不打扰。

### 二、第三批：布局细节

- **U-14 [low] 平板/挖孔设备的播放页顶部与底部胶囊位置**
  - CSS-06：宽屏档 `.np-inner` 的 top padding 写死 `8px`，而该档**同时覆盖 Android
    平板/折叠屏**（edge-to-edge 下 `--safe-t` 是 24~32px）→ 播放页顶部「收起」按钮
    与歌名被状态栏压住。改成 `calc(var(--safe-t) + 8px)`。
  - CSS-10：手机横屏 + 挖孔设备时 `.tabbar` 用写死的 `left/right:12px`，而 `.dock`
    让开了安全区 → 两者差 **44px**（实测 tabbar left=12 vs dock left=56）。
    统一成 `calc(var(--safe-l/r) + 12px)`。实测修复后两者同为 12。
- **U-17 [low] 其他布局细节**
  - CSS-09：展开歌词时只有 `grid-template-rows` 有过渡、columns 瞬变 →
    实测 1280×800 下 meta 的 left 从 680 一下跳到 44。两轴一起过渡。
  - CSS-13：侧栏三个块的图标左沿不齐（实测 8 / 16 / 17）。按「容器 padding +
    块偏移 + 自身 padding = 同一基准」把三处算式各自写准，**实测校准到 16 / 16 / 16**。
    （刻意不用共享变量：三者算式不同，共享反而对不齐。）
  - CSS-15：两处注释与实现不符 —— `--rail-w` 注释写「取 112」实际 138；
    toast 的 `bottom` 按「dock 在 +78」推 146，而宽屏档 dock 已改成 `safe-b + 13`
    → 实测 toast 底 146 而 dock 顶 73，空出 73px。改用 `--toast-dock-clear` 变量，
    宽屏档覆盖为 81。
- **U-13 [low] 死 CSS / 死配置**
  - `.login-opt` 整块 12 条（登录已改扫码弹窗，HTML/JS 零命中）→ 删除
  - `.row .r-al` 死规则 → 删除
  - `--dock-bg` 两套值**从未生效**（被 `html:not(.perf-low) .dock-inner` 的
    `background` 简写整条覆盖）→ 接进背景栈最底层，深浅两套底色这才真正起作用
  - `--h`：JS 写着 `setProperty('--h', …)` 且注释承诺「竖条高度跟着走」，
    而全仓 `var(--h)` **零消费**（均衡器竖条其实是原生 range 旋转画的）→
    删掉这条没兑现的承诺，并在注释里说清竖条的真实实现。

### 三、第三批：服务端

- **S-06 [medium] IPv6 网卡的 Host 判定与自身文案自相矛盾**
  白名单只存**裸** IPv6，而浏览器发来的 Host **一定带方括号** → `hostKey` 保留方括号，
  与集合里的裸地址永不相等 → 双栈环境下 IPv6 访问一律 421，而 421 正文拼出来的
  替代地址照着点**还是 421**，用户无法自救。
  修法：白名单同时收裸地址与 `[地址]` 两种写法；421 正文做去重展示。
- **S-12 [low] 解码后含 NUL 的路径回 500**
  `decodeURIComponent('/a%00.js')` 不抛（`%00` 是合法转义），带着 `\0` 一路走到
  `fs.statSync` 抛 TypeError → 被兜成 500。语义上应是 400，且一个**不需要令牌**的
  GET 就能无限刷日志。修法：解码后立刻拒空字节。
- **S-13 [medium] `server.js` 的 HTTP 行为零测试**
  根因是 `require('./server.js')` 会直接 listen，测试一加载就占端口。
  修法：导出 `{ server, PORT, allowedHosts, tokenStats }` 且**只在被直接执行时**才
  listen（`require.main === module`），行为与以前完全一致。
  配套新增 `tests/server-http.test.js`，用真实 http 请求打真实实例
  （临时端口 + 隔离 data-dir）覆盖审查点名的 6 个盲区：
  Host 放行/421、令牌签发与 401、`/ncm` 只收 POST、路径穿越 + `%00` + 畸形转义、
  300KB body → 413、logout 后 cookie 落盘为空；另加启动参数非法退出码。

### 四、第三批 / 第四批：Android 原生

- **AND-02 [high] 删掉彻底死掉的 WebView 登录链（350 行）**
  1.3.0 起三端统一走扫码，而内嵌登录页那条链**零调用**：前端 `Netease.login()`
  grep 只命中定义本身，`openLogin` 等 10 个方法、9 个 `login*` 字段、
  3 个 `@JavascriptInterface` 桥方法全都没人用。
  留着的实际代价不只是「多几行」：它在主 Activity 上叠第二个 WebView 加载
  music.163.com 并暴露 JS 接口，是额外攻击面；而两份注释互相矛盾
  （HttpBridge 说在用、NeteaseClient 说不再用），后来人无法判断哪句是真的。
  修法：Java 侧 350 行 + 前端 `login()`/`loginCancel()` + 三个桥方法一并删除，
  原位置留一段说明「为什么删、将来要恢复该连 UI 一起加」。
- **AND-03 [high] 前端补 `__rippleMediaUnavailable` 注册**
  Java 侧在 `startForegroundService` 与 `startService` **双双**失败时会调这个回调，
  而 `app/` 全目录 grep **零命中** —— 调用点有 `&&` 短接所以不报错，等于整条
  「为什么通知栏控制不了」的提示通道是死的。
  而这**不是边角路径**：该分支只在「服务没了、网页还在播」时走，那时 App 几乎必然
  在后台，targetSdk 34 下后台 startForegroundService 会被 Android 12+ 直接拒 ——
  「双双失败」正是主干。
  修法：注册该函数，5 分钟内只提示一次（原契约明确说「每秒可能调一次，前端自己
  去重」），并记一条带计数的日志。
- **AND-04 [medium] 错误日志与真崩溃共用配额**
  `recordAsync` 有 35 个调用点，全部生成 `crash-*.txt` 并与崩溃共用 10 份淘汰配额 ——
  故障期一秒几十条错误，配额几秒被填满，**最早那份真崩溃报告被删掉**。
  修法：错误日志改用 `err-` 前缀 + 独立保留 20 份，两套配额互不侵占。
- **AND-05 [medium] 冷启动在主线程读最多 5 份进程 trace**
  `getTraceInputStream()` 读到 EOF 且**无长度上限**，单份可达 MB 级，全压在
  `Application.onCreate` 上。J-01/J-05 只把**写盘**挪到后台了，读盘留在主线程更重。
  修法：整段挪到后台线程 + 单份限 256KB（超出截断并注明）。

### 五、第四批：构建与仓库卫生

- **「名单一致性」CI 检查（报告点名的「投入产出比最高」项）**
  新增 `scripts/check-manifest-consistency.js` + 5 条回归测试，检查：
  A. 三端命令名集合相等（前端 → server.js → Java → Rust）
  B. 同一命令的三端上游路径逐条相同
  C. 扫码状态码单一来源（803 必须在白名单、白名单必须由常量驱动）
  D. 版本号四处一致（version.json / tauri.conf.json / Cargo.toml / Cargo.lock）
  E. 首页缓存清理只允许一个入口
  已接入 CI（`build.yml` 的 check job）。
  **验证它真能抓问题**：把 1.3.0 的四个历史缺陷分别注入临时副本，
  检查器全部报红 —— 一个抓不到问题的检查器比没有更糟，所以这条也进了测试。
- **U-05 [medium] CI 版本校验覆盖不到桌面端**
  `build.yml` 的版本一致性检查以前只覆盖 Android 侧 5 处；现在追加桌面端三处
  （`tauri.conf.json` / `Cargo.toml` / `Cargo.lock`），两个 workflow 交叉校验。
  同时给 `desktop-build.yml` 的 `pull_request.paths` 补 `version.json`。
- **D-07 [medium] 桌面端退出不保证 cookie 落盘 / 没有单实例**
  - `RunEvent::Exit` 分支以前**只有注释、没有任何代码**（注释说「这里只是兜底」）。
    现在真的拿共享 Client 写一次盘。
  - 单实例：本机 cargo 缓存没有 `tauri-plugin-single-instance`（构建是 `--offline`），
    所以用最小实现 —— 配置目录里持一个 lock 文件并检查 pid 是否存活。
    Windows 侧明确**不做**（没有 windows-sys 依赖做不出语义正确的版本，宁可做真也不做假）。
- **U-11 [medium] eslint / prettier 去留**
  两份配置从未被 CI 或任何脚本执行（项目刻意零依赖、不引前端构建链）。
  决定**删除** —— 留着只会让贡献者以为存在 lint 门禁。
  顺带解决 `.prettierrc` 里那个无效键 `insertFinalNewline`。
- **U-19 其余构建卫生**
  - Gradle wrapper：仓库**确实没有** `gradlew`，而文档让贡献者跑 `./gradlew assembleDebug`
    （1.1.0 审查就报过）。决定**不引入 wrapper**（与「零构建链」取向一致），
    改为在 CONTRIBUTING 里如实写明「没有 wrapper，那条命令跑不了」。
  - `ISSUE_TEMPLATE/config.yml`：`OWNER/REPO` 占位符 → 真实仓库；`master` → `main`
    （安全漏洞入口以前是失效的，尤其糟糕）。
  - `pull_request_template.md` 要求手改 `app/sw.js` 的 `CACHE`，与 CONTRIBUTING
    的「不要手改，由脚本同步」直接矛盾 → 改成「已跑 `sync-version.sh`」。
  - `.editorconfig` 的行内注释污染了值（`trim_trailing_whitespace` 实际等于
    `"false   # 行尾两个空格是硬换行"` 这一整串，导致 Markdown 行尾双空格仍被裁剪）
    → 注释单独占行。
  - `desktop-build.yml` 依赖预装的 `7z` 但无检查 → 加 `command -v` 并给可读的错误。

### 六、回归测试：93 → 105（新增 12 条）

- `tests/server-http.test.js`（7 条）：服务端 HTTP e2e，覆盖 S-13 点名的 6 个盲区。
- `tests/manifest-consistency.test.js`（5 条）：名单检查器自身的回归 ——
  1 条断言「当前仓库必须通过」，4 条注入历史缺陷（D-09 路径漂移 / G-01 状态码漏项 /
  G-01 白名单绕过常量 / D-02 版本漂移）断言**都能被抓出来**。

### 七、这一版没做的事（诚实说明）

- **桌面端托盘 / SMTC / MPRIS 媒体控制**：确实没有，仍需系统级集成。
- **歌词置顶小窗**：确实没有。
- **Windows 真单实例**：如上，缺依赖做不出语义正确的版本，选择不做而非做假。
- **Gradle wrapper**：决定不引入（见上）。
- **`server.js` 拆成可注入的 `createServer({dataDir, upstream})` 工厂**：
  这一版做到了「可测」（require 不抢端口 + 12 条 e2e），但**没有**做成完整工厂 ——
  全局状态（cookie jar / 令牌表 / 数据目录）都还绑在模块作用域上，
  同一进程内只能有一个实例。完整的工厂化改动面覆盖 1300 行，风险大于收益，
  留作后续真正需要「同进程多实例」时再做。

---

## 1.3.1 — 第八个版本

> **本次整改依据**：`docs/code_review_record/代码审查_1.3.0.md`（1.3.0 全量审查，
> 66 条独立问题：1 blocker / 18 high / 35 medium / 12 low）。
> **审查与整改执行**：Deepseek V4.1 Flash 1017。
>
> 这一版不新增功能，只做「审查报告要求发版前必须修的那些」。

### 一、按来自 Deepseek V4.1 Flash 1017 的代码审查报告整改（blocker + high 全覆盖）

报告里的修复路线分了四批，**第一批（发版前必修）+ 第二批（同一版一起发）全部修完**，
外加若干成本极低的第三批项。

#### 1. 扫码登录通路彻底修好（G-01 blocker + G-02 high）

这两条叠在一起，是 1.3.0 核心新功能「三端统一扫码登录」100% 不可用的原因。

- **G-01 [blocker] 成功码 `803` 不在白名单**：`netease.js` 的 `codeOk` 只放行
  `200/800/801/802`，而 `app.js` 的扫码状态机等的是 `code === 803`。于是那个成功分支
  **永不可达**，控制流直接落进 catch 被当成网络抖动继续轮询 —— 用户看到的是
  「手机上点了确认 → 一直转圈 → 最后报二维码过期」，而账号其实已经登录成功
  （cookie 已经被原生侧收下），重启 App 才显示已登录。
  修法：把四个状态码提成 `QR_STATES` 单一常量并从 `netease.js` 导出，`app.js` 的
  状态机与 `codeOk` 白名单共用同一份 —— 这是本仓库头号缺陷模式「同一份名单抄成
  多份然后各走各的」的根治写法。同时把轮询 catch 改成按错误类型分流：网络抖动才重试，
  语义错误立刻给出可诊断的提示，不再把「立刻能诊断的失败」拖成 180 秒的假过期。
- **G-02 [high] 二维码版本 7–10 扫不出来**：`qrcode.js` 的版本信息块只写了 12 个模块的
  **裸版本号**，而规范（ISO/IEC 18004 §7.10）要求 18 位 = 6 位版本号 + 12 位 BCH(18,6)
  校验。更关键的是 `set()` 会把写到的位置标记成「功能图案」，**没写的那 12 个位置就被
  当成数据区填进了数据**。用 `zbarimg` 真解码实测：版本 1–6 全对，版本 7–10 **16/16
  全部解不出**。修法：补上 BCH(18,6)（生成多项式 `0x1F25`）并写满 18 位。
  实测修复后 **版本 1–10 全覆盖 723/723 组全部解码正确**。

#### 2. 播放链路两条

- **P-02 [high] 切走再切回同一首歌从上次中断处续播**：`load()` 只重设 `src`、不重置
  `currentTime`。因为 `_pickEl()` 按音源类型路由到固定元素（在线歌永远走同一个
  `<audio>`），「切到本地歌再点回那首在线歌」会落到同一个元素上，浏览器不清播放位置。
  修法：`load()` 里显式归零。
- **P-01 [high] 「无缝播放」只在在线↔本地交替时生效**：同类型连续曲目会解析到同一个
  元素，而那个元素正在播当前的歌，不能动 —— 所以「一个歌单全是在线歌」这个**绝大多数
  真实形态**下，开关一次都不预取。按报告推荐的方案做**诚实降级**：设置项文案改成
  「预加载下一首（在线与本地交替时生效）」，并在跳过分支补一条日志让原因可诊断。
  一个「能拨但几乎不产生效果」的开关比明确说明限制的更伤人。

#### 3. 首屏与交互四个「点了没反应」

- **E-01 [high] 推荐歌单/排行榜失败一次即永久放弃**：失败时把缓存赋成 `[]`，而空数组是
  truthy，`if (!App._recPlCache)` 从此永久短路 —— 断网启动一次，本次会话再也不打接口。
  更糟的是失败卡文案写着「下拉重试」，而**全仓没有任何下拉刷新实现**（`base.css` 甚至
  用 `overscroll-behavior:none` 主动禁掉了橡皮筋），未登录用户零恢复路径。
  修法：用 `=== null` 判「从未成功」，失败保持 `null` 让下次还能重试；失败卡改成
  可点的「点这里重试」并真正接上重试逻辑。
- **E-02 [high] 每日推荐返回空数组时首屏骨架永驻**：成功分支被 `if (songs.length)` 整体
  包住，空数组时唯一会清骨架的 `renderCarousel` 不被调用 —— 三张灰色骨架卡永远挂着、
  扫光动画一直播，用户以为卡死。修法：空数组也要落缓存（代表「已问过」）并清掉骨架。
- **E-03 [high] 搜索页热搜点了完全没反应**：热搜渲染进 `#hotWords`，它在 `#searchIntro`
  内部，而 `#searchIntro` 与 `#searchBody` 是**兄弟节点**；处理 `[data-hot]` 的委派却挂在
  `#searchBody` 上，冒泡路径永不经过它。首屏最显眼的六个热词入口全部失效。
  修法：委派挂到两者共同祖先 `.page[data-page="search"]`。
- **E-04 [high] 带输入框的弹窗按 Esc 关不掉**：输入框短路排在 Escape 判断之前，而
  `modal()` 会自动把焦点塞进输入框 —— 于是「从链接添加」「接口地址」、评论框、设置页
  所有滑块聚焦时 Esc 全被吃掉。修法：把 Escape 提到输入框短路之前（Esc 不参与文字输入，
  在输入框里它的唯一合理语义也是「关掉这一层」）。

#### 4. 服务端三条

- **S-01 [high] 单台设备无需令牌连刷 6 次就能把其他设备的令牌全部挤出**：令牌表是
  **全局单表**、签发限流却按 IP 计，任一来源在自己配额内连刷 6 次就能独占整张表；
  而签发端点不需要任何令牌（唯一门槛 `Sec-Fetch-*` 伪造零成本）。实测：合法设备先拿到
  令牌 → 另一个来源刷 6 次 → 合法设备变 401，且前端只在页面加载时取一次令牌、不会自动
  续签，攻击者可定时刷使刷新也无效。
  修法：令牌表改成 `Map<来源 IP, 该来源的令牌桶>`，A 刷爆只影响 A 自己；单 IP 再设上限。
  落盘格式保持「扁平数组 + 每条带 ip」与旧版本兼容。
- **S-02 [high] 上游响应中途断流时请求永不 settle**：`req.setTimeout` 是 socket idle
  计时器，而「已收头部后上游半关 TCP」只会在 `res` 上触发 `aborted`/`error`，代码却只挂了
  `data`/`end` —— Promise 既不 resolve 也不 reject。实测 45 秒后客户端自己超时，服务端
  日志一个字都没有，且每个挂起请求把闭包、累积字符串、socket 一起留在内存里。
  修法：补 `aborted`/`error`/`close`（用 `res.complete` 判提前关闭）+ 25 秒硬上限兜底。
- **S-03 [high] 点「退出登录」后被在途请求复活**：`closed` 只在「写响应」分支里被检查，
  而 cookie 的合并/写盘发生在 `ncmPost` 内部闭包，完全看不到 `closed`。时序是
  「慢请求在飞 → 用户登出清空 jar → 慢请求的 Set-Cookie 回来 → 登录态被写回磁盘」。
  实测 2.6 秒后 `.ripple-cookie` 里重新出现 `MUSIC_U`。这与代码里「不让上游的 Set-Cookie
  覆盖用户当前会话」的注释直接矛盾。
  修法：引入 cookie 代际，`logout` 时自增，合并前比对，期间登出过就整个丢弃。

#### 5. 布局与对比度（桌面端主推的那套）

- **U-01 [high] 断点空档 `ar ∈ [1.84, 1.85)`**：宽屏档「≤1.84」、手机横屏档「≥1.85」，
  中间 0.01 两档都不命中，落到基础样式（手机单栏 + 底部胶囊）。这**不是理论边角** ——
  无边框 Tauri 窗口在 1080p 上最大化时工作区恰好 1920×1040（屏高减任务栏），
  `ar = 1.8462`，**正中空档**，桌面端主推的「左侧折叠导航栏」整套失效。
  修法：不是简单把 184 改成 185（那会让两档在同一点同时成立、靠书写顺序决定胜负），
  而是**加宽度主判据**：`(min-width:700px) and (max-aspect-ratio:185/100), (min-width:1180px)`
  —— 宽 ≥1180 一律算桌面、不管宽高比。顺带修好了 1366×728 这类「宽而矮」的桌面窗口。
- **U-03 [medium] 桌面窗口压扁一点就变手机布局**：两个「手机横屏」判据都只看宽高比/绝对
  高度，没有「这是不是手机」的约束。1280×560 时侧栏消失、底部胶囊回归、`--pad-x` 从 34
  掉到 14。修法：两处都加 `max-width:1179px`，与桌面档首尾相接不留缝。
- **U-02 [high] 主色墨色只按明度阈值选，浅色主题默认只有 2.20:1**：`--accent-ink` 用
  `l > 62` 二选一，而明度不是对比度的充分条件 —— 同样 `l=62`，紫色 8.7:1、黄色只有
  1.24:1。浅色主题更直接：`#fff` 配 `--accent:#b3a2ff` 实测 **2.20:1**（WCAG 小字要 4.5），
  而 `:root` 里的 `#17102b` 本来有 **8.32:1**，被浅色块那行改坏了。
  修法：删掉浅色块那行覆盖；JS 改成按 WCAG 实际对比度挑墨色（相对亮度 + 对比度计算）。
  穷举 h×s×l 实测：不达标率从 **40.5% → 1.5%**（深色档）、**48.8% → 3.0%**（浅色档）。
- **U-04 [medium] 曲库分组 tab 从来没有过样式**：`.segline` 四个 `<b>` 从 1.0.0 至今一直
  是 16px 加粗连排、选中态与未选中完全同色（逐版本 `git show` 核对全为 0 命中，不是本轮
  回归）。讽刺的是 1.2.3 的可访问性整改已经给它补了 `role`/`aria-selected`/roving tabindex
  —— 读屏用户能感知选中态，明眼用户反而看不出。修法：照 `.segmini` 的视觉语言补一套。

#### 6. 桌面端五条

- **D-01 [high] `bridge.js` 的 pending 表成功路径永不删除**：前端 `cbId` 严格递增，
  每次成功调用都留一条永不删除的表项，且这张 Map 没有任何消费方。实测 10 万次成功调用后
  还挂着 100000 条。桌面端典型用法就是挂着听一整天，属无界增长。修法：成功路径也删。
- **D-02 [high] 桌面端版本号完全在「唯一来源」链条之外**：`Cargo.toml` 停在 1.2.3
  （`tauri.conf.json` 由 `build-frontend.sh` 同步、会跟上，但 `Cargo.toml` 没人写）。
  修法：`sync-version.sh` 追加桌面端两处（`Cargo.toml` 的 `[package] version` 用
  `0,/re/s//x/` 限定到第一处，避免误改 `[dependencies]`；`Cargo.lock` 用 python 精确匹配
  `[[package]]` 块），并加替换后断言。
- **D-03 [high] CI 的「版本号一致」断言恒真**：frontend job 的顺序是「先跑组装脚本，
  再校验版本」，而组装脚本第 4 段的职责**正是**把 `tauri.conf.json` 的 version 改成
  `version.json` 的值 —— 检查者先把被检查的文件写成期望值，这条断言在任何输入下都不可能
  失败。修法：校验挪到组装**之前**，并加上 `Cargo.toml` / `Cargo.lock` 两条链；同时补一条
  「组装不应产生受控文件 diff」兜底。
- **D-04 [high] release job 缺 `mkdir -p release`**：取 APK 那步要往 `release/` 写文件，
  而目录直到后面「收拢安装包」那步才创建 —— `curl -o` 不建父目录，直接 rc=23，然后被
  else 分支吞成一句误导性的「没有找到 Android APK」（真实原因是目录不存在，排障方向
  完全跑偏）。修法：提前 `mkdir -p`，并按 curl 退出码区分 22/23/6 给不同提示。
- **D-09 [high] `personal_fm` 的上游路径写错**：Rust 写 `personal/fm`，而 Java 与
  `server.js` 都是 `v1/radio/get` → 桌面端漫游兜底链路必然 404。实测对照组：22 个上游
  端点里只有 3 个 404，这是唯一一处「三端路径完整集合差」的真错。修法：改成
  `v1/radio/get`。
- **D-06 [medium] 桌面端漏隐藏「状态栏歌词」两行**：拨开关会弹「需要悬浮窗权限」而
  Windows/Linux 没有这个权限可给。修法：改成声明式 `data-desktop-hide` 标记 + 从 DOM
  读名单，以后加这类行只要标一下，不会再忘一处。

#### 7. 文档与测试的真实性（假修复专项）

- **D-11 [medium] 「9 条固定向量测试」不存在，且没有一条是真正的 known-answer test**：
  实际 8 条，且全是自证式 —— `aes_is_deterministic` 只断言 `f(x)==f(x)`、
  `rsa_output_is_fixed_length` 只查长度、`constants_match_other_implementations` 把常量跟
  同文件里声明一次的字面量再比一遍。实测：把 `PRESET_KEY` 改成任意 16 字节串、同时把测试
  里的字面量一起改，8 条测试**仍然全绿**，而线上网易云只回 `{"code":400}`。
  也就是说这组测试挡不住它自己声称要挡的那类错误。
  修法：用 `openssl` 与 Python 的 `pow()` **独立算出**三组已知答案向量（完整 weapi 链 /
  song_url 形状 / 完整 form 体），补成真正的 KAT。验证有效性：篡改 `PRESET_KEY` 一个字符
  → 4 条 KAT 立刻红，而旧的自证式测试仍然全绿。
- **U-06 [medium] `sync-version.sh` 两处 sed 没有锚点断言**：`build.gradle` 与 `sw.js` 只看
  「内容变了没有」，而 sed 完全没命中时新旧也相等 → 报「已是最新，未改动」并 `exit 0`，
  静默产出错版本包。实测复现：把 `versionCode 130` 改成 AGP 官方推荐的
  `versionCode = 130` 写法 → 旧脚本报「已是最新」且退出码 0。修法：补替换后断言，
  失配直接失败。实测新的断言能正确抓到这种格式变异。
- **U-07 / U-08 / U-09 文档失真**：README 的「桌面端不进公开 Release」（与已发布事实
  相反）、CHANGELOG 的「用例 60 → 79」（实测是 63，本版补到 **89**）、`desktop/README`
  里失真的行数与 CI 状态——全部按实测值改正。
- **U-10 `docs/en/` 的站内死链**：修正 5 条指向不存在文件的链接。

#### 8. 两条用户报障（安卓后台播放）

这两条都不是审查报告发现的，而是实际用出来的问题，根因是同一个时序缺陷。

- **【报障】挂到后台后，一首播完到下一首不会开始播放**
  根因：一首歌自然播完时浏览器的时序是「`ended` → `paused` 变 true（部分内核补发
  `pause`）→ 我们立刻 `next(true)` 去播下一首」。中间那个 `pause` 会让状态变成
  「已暂停」并上报给原生，而原生在后台收到它就 `WebView.pauseTimers()` —— 把驱动
  「进度推进 / 通知栏刷新 / 播完续下一首」的定时器**一起冻死**。而下一首的解析还要走
  异步原生通道 + 跨桥，于是「不开始了」。
  修法两层：① JS 侧加「过渡窗口」（`_advancing`），自动切歌期间不把临时的暂停上报出去
  （音频并没有被用户暂停）；② 原生侧把后台冻结改成**延迟 1500ms 再执行**并复查票号，
  切歌途中状态翻回 playing 时这次冻结自动作废。
- **【报障】单曲循环一首歌，播完后通知栏显示暂停，但后台仍在播放**
  根因：`repeat === 'one'` 的分支只 `seek(0) + play()` 就 `return`，而「播完」已经把
  通知栏刷成暂停；重启那一瞬的 `state true` 又刚好赶上原生 `pauseTimers` 的时序，
  推送整个丢掉 → 状态回传丢失。
  修法：重启后**显式补一次状态推送**（等 `play()` 真的 resolve，不赌浏览器事件到达
  顺序），并解除过渡窗口；同时把恢复播放的 `pushMediaState` 改成强制推送，绕过
  值级幂等 —— 后台场景下它正是「把原生唤醒回来」的唯一信号。

### 二、文档：中英双语彻底分离

- **中英文文档互跳不再串版**：以前英文文档正文里的交叉引用（`SECURITY.md`、
  `CONTRIBUTING.md`、`desktop/README.md`）全都指向**中文版** —— 英文读者点进去看到的是
  中文。现在英文文档一律指向对应的 `_en.md`，只有开头的语言切换行指向中文；中文文档
  同理只指向中文。已用脚本做双向静态校验：**两端交叉指向均为 0 条**。
- **`desktop/README` 补了英文版**：新增 `desktop/README_en.md`（当时 386 行，1.3.3 起 415 行），与中文版逐节
  对应 —— 架构说明、桥接方法对照、功能对照表、三个踩坑、CI 五个坑、产物格式、
  ARM64 实测记录全部翻译。
- **`desktop/README` 的过期说法修正**：
  - 顶部还写着「验证阶段 / 只在 feat 分支 / 等实测通过再决定并入 main」，
    与实际（1.3.0 已正式发布、代码已并入 main）相反，已改。
  - 「❌ 未实现」下的**扫码登录**整条是过期内容 —— 1.3.0 起 `chooseLoginMode`
    三端统一走扫码，`login_qr_key` / `login_qr_check` 在 Rust 侧已实现，
    点界面上的「登录网易云」就能扫，UI 一行都没改。已改为「目前没有未实现项」，
    并把手写 `MUSIC_U` cookie 降级成「备用登录方式」。
  - 桥接表里 `RippleNative.login` 那行从「❌ 待补」改成「不需要（登录走扫码）」。
  - `desktop/bridge.js` 里「UI 留到下一轮」的注释同样过期，一起改掉 ——
    现在写明「不提供 `login` 是有意为之，不是缺项」。
  - 核实保留：媒体控制（托盘 / SMTC / MPRIS）与歌词置顶小窗确实还没有实现，
    那两条「待做」描述准确，不改。

### 三、Release 正文改为中英双版

发布时从 `CHANGELOG.md` 与 `docs/en/CHANGELOG_en.md` **分别**提取同一版本的段落，
中文在上、英文在下，中间用一条水平分隔线（Markdown `---`，GitHub 渲染成真正的 `<hr>`）
隔开，开头加一行双语标识。安装包表格与签名说明放在最末，同时给出中英文各一句。

顺带修了两个提取逻辑的毛病：① 以前 `awk` 用 `next` 跳过标题行，导致正文没有开头；
② 段尾的 `---` 与空行会被一起带进来，与新增的分隔线叠成两三条。

### 四、回归测试：63 → 93（新增 30 条，每条对应一个编号）

新增 `tests/review-1.3.1.test.js`，用例命名直接带审查编号（`G-01` / `S-01` / `U-01`…），
下一轮审查可以直接核对「这条到底修没修」。这些用例的共同特点是：**修之前必然红**。

其中 `G-02` 那条是**真解码**测试（把生成的位图喂给 `zbarimg`），不是结构断言 ——
CHANGELOG 自己记着「结构测试全过但扫不出来」的教训，这个模块就是被那样漏掉的。
`U-01` 那条用与 CSS 相同的判据重算 6 个关键视口，覆盖 `1920×1040` 这个真实空档。

### 三、这一版没做的事（诚实说明）

- 报告里的**第三批、第四批**（技术债）没有动：删死代码、`server.js` 拆工厂函数、
  `localStorage` 写满后的兜底、单实例/托盘、`.segline` 之外的可访问性残留等。
- 报告建议的「名单一致性 CI 检查」是**结构性防护**，收益最高但需要单独设计，留到下一版。
- `v1.3.0` 的源码 tag 指向 1.2.3 提交这件事（报告 D-05）本版已修正（`git tag -f` 重指 +
  加 CI 前置断言），属于仓库状态修复而非代码改动，记录在此备查。

---

## 1.3.0 — 第七个版本

这个版本的主题是**「把桌面端从能跑变成能用」**，以及一批**只有真机跑起来才看得见**
的布局与能力缺陷。用一句话概括：上一版证明了「同一份前端可以搬到桌面」，
这一版解决的是「搬过去之后，每个细节是不是真的对」。

### 一、新增桌面端（Windows / Linux，Tauri 2）

`app/` 的前端原样搬到桌面，**前端逻辑一行不改**（当时约 13000 行，现 8200 行）。

做法是在页面里把 Android 的 `@JavascriptInterface` 桥照原样造一份：桌面端的
`bridge.js` 提供 `window.RippleNative`，内部转发到 Tauri 的 Rust 命令。前端完全
感知不到差别——它以为自己在跟 Java 说话。

- **Rust 侧 weapi 加密**：AES-128-CBC 双层 + textbook RSA，与 Java / Node 两侧
  常量逐字符一致（当时的 8 条测试实际只是自证式，真正的 known-answer 测试在 1.3.1 补齐，见那节的 D-11）。这段代码错一个字节，网易云只回
  `{"code":400}`，界面上完全看不出是填充错了还是 base64 换行不同
- **20 个命令**与 Java / server.js 逐条对齐（前端调用 20 个，一个不漏）
- **纯 bash 组装前端**：`build-frontend.sh` 复制 `app/` 并注入桥接层，
  不需要 npm / 前端构建链
- **产物格式**：Linux 出 `.deb` / `.AppImage` / `.tar.gz`，Windows 出 NSIS
  安装包 / `.zip` 绿色版。三端产物和 APK 一起发布在同一个 Release 里
- **取消 macOS**：本机（aarch64 Ubuntu proot）绝对无法产出 macOS 产物，
  需要 Apple SDK 与签名证书。与其出一个没测过的包，不如明确不做

### 二、三处「看起来对、实际不工作」的缺陷

这一节的共同点是：**代码读起来没问题，只有真跑起来、真点下去才会暴露**。

1. **窗口按钮画得出来，但点了没反应**
   Tauri 2 的权限系统里 `core:default` 只给**查询类**窗口权限，
   不含 `allow-minimize` / `allow-close` / `allow-maximize` / `allow-toggle-maximize`。
   所以三个按钮正常渲染、事件也绑上了，但 IPC 被权限层拒绝——而且**静默失败**，
   控制台没有任何报错。已在 `capabilities/default.json` 补齐。

2. **拖动窗口失效**
   Tauri 的 `data-tauri-drag-region` **裸属性**只在「直接点到该元素本身」时触发
   （见 `tauri/src/window/scripts/drag.js` 的 `isDragRegion`：要求
   `el === composedPath[0]`）。而拖动区里必然有子元素（文字节点），点在文字上
   `target` 就是子节点，裸属性直接失效。必须写成 `"deep"` 才能让整个子树都能拖。

3. **评论报「非法上游路径」**
   Rust 侧的路径白名单只允许小写 `a-z`，而评论接口的路径是
   `v1/resource/comments/R_SO_4_<id>` ——**大写字母是接口名的一部分**。
   逐端核对后确认：Java 允许大写、Node 的正则带 `/i`，**只有 Rust 这一侧有此缺陷**。
   白名单放宽到 `is_ascii_alphanumeric()`（仍拒绝 `..`）。

### 三、桌面端扫码登录（三端统一）

新增**零依赖 QR 编码器** `app/js/qrcode.js`（约 400 行）：ISO/IEC 18004 字节模式，
版本 1–10，ECL L/M/Q/H，8 种掩码按惩罚分择优，GF(256) Reed-Solomon，
BCH 格式信息。

登录流程三端统一为「扫码」：Android / 桌面 / 浏览器都是用手机上的网易云 App
扫一扫。状态机覆盖 801（待扫码）/ 802（已扫待确认）/ 803（成功）/ 800（过期）。

**这段代码的验证方式值得单独说**：结构测试、BCH 校验、模块数量统计全部通过，
但二维码**扫不出来**。最后是用真实的 `zbarimg` 解码才定位到三个 bug：

- 数据填充的蛇形方向用列号判断，应该用**列对序号**——单数列、双数列各错一半
- 格式信息两处副本的位序反了：第一处 bit14→bit0，第二处应该 bit0→bit14
- 暗模块写在 `(size-8, size-8)`，正确位置是 `(size-8, 8)`

第三个尤其说明问题：**只错 1 个像素，整个码就完全扫不出来**。
任何「看起来是对的」自我检查都过不了这一关，必须真解码。

### 四、播放页四处布局问题

- **歌词压住进度条**：网格项的 `min-height` 默认是 `auto`，内容多高就多高，
  会溢出轨道压到下面的进度条上。补 `min-height:0` + `align-self:stretch`
- **展开歌词时控件没居中**：`.np-ctl` 缺 `margin:8px auto 0`，盒子被限制到
  460 宽但仍靠左，于是「上一首/播放/下一首」偏在左边
- **展开/收起没有过渡**：`grid-template-areas` 本身不能插值，但
  `grid-template-rows` 的数值型轨道可以，用它做 0.3s 平滑过渡
- **收起时周围太空**：歌词改垂直居中，宽屏行数 3 → 5

### 五、窗口标题栏不再遮挡页面顶部

上一版用「34px 深色横条 + `html{padding-top:34px}`」，那个 padding 会把整个页面
往下推 34px，**任何页面顶部的内容都被永久压住一块**，而且深色实底横条压在浅色
页面上像贴了块胶布，与「沉浸」正好相反。

改成参考主流桌面客户端的做法：**不存在「标题栏」这个东西**，只有三个零高度的
窗口按钮浮在页面右上角，不占布局。页面自己的顶栏右侧本来就有搜索/主题/设置，
窗口按钮排在它们右边，视觉上是同一排控件。

配套调整：按钮单独浮在最高层，压过播放页全屏层（`z-index:60`）和自定义弹窗
（`z-index:120`）——否则打开播放页就既关不掉也最小化不了窗口。

### 六、宽屏信息架构收敛

侧栏展开后，顶栏的搜索 / 主题 / 设置三个圆形按钮和左侧导航**完全重复**。
宽屏下把它们收起，功能并入侧栏：

- 搜索 → 侧栏「搜索」
- 设置 → 侧栏「我的」
- 主题 → 侧栏折叠行，摆在展开/收起箭头左边

**手机端不受影响**：隐藏规则写在「侧栏真正显示」的媒体查询里，而手机没有侧栏，
顶栏这三颗仍是唯一入口。

### 七、三个小缺陷

- **第三句歌词左对齐**：`.np-lyric .ln` 本来是 `display:block`，靠父级
  `text-align:center` 居中；宽屏那条 `.ln:nth-child(3){display:flex}` 把它改成
  flex 容器后，`text-align` 管不住 flex 项目的行内内容，默认主轴对齐是
  `flex-start`。**只有第 3 行被改成 flex，所以只有它歪**。实测中心：第 1、2 行
  852/870，第 3 行 717。补 `justify-content:center` 后三行统一在 860
- **收起侧栏后 logo 没对齐**：收起态靠一组「只剩图标就居中」的规则维持对齐，
  但漏了 `.rail-brand`。上下图标中心都是 83，只有它和首页是 77
- **软件内通知默认关闭**：顶部 toast 是切歌/收藏/网络失败这些操作的**唯一即时
  反馈**，默认关着会让人不确定操作有没有生效。默认改为开启

### 八、桌面端隐藏手机专属设置项

「通知与后台」里的**通知栏播放控件 / 通知不打断播放 / 发送测试通知 /
请求通知权限**四项都依赖 Android 原生能力（`PlaybackService`、
`POST_NOTIFICATIONS`、`RippleNative.notify`），桌面端要么无效、要么永远显示
「未授权」，留着只会让人以为坏了。

判据用 `bridge.js` 显式给的 `platform: 'desktop'`，**不做能力探测**——桌面桥为了
「前端零改动」把所有方法都照签名造了一遍（只是返回 `false`），探测会被占位实现
骗过去。Android 侧没有这个字段，读到 `undefined` 就保持原样。

「软件内通知」是纯前端 toast，桌面端照样有效，**保留**。

### 九、CI

- Android 与桌面端（Linux-x64 / Windows-x64）矩阵都能跑通
- 期间踩到的两个 GitHub Actions 坑已记入 `desktop/README.md`：
  job 级 `if` **不能引用 `matrix`**（否则整个 workflow 0 job，且不报错）；
  `if: |` 多行字面量非法；workflow 改坏后 GitHub 会缓存错误解析，**必须改文件名**
  才能强制重新解析

---

## 1.2.3 — 第六个版本

### 一、按来自 GLM-5.3 Flash 的代码审查报告整改（71 条全覆盖）

一次针对 1.2.2 的全量审查，报告 665 行、71 条（**0 blocker** / 5 high / 28 medium /
26 low / 12 info）。**全部处理完毕**，其中 65 条实际修改、6 条经核实判定不改并说明理由。

这轮最集中的主题是「**同一份名单被抄成三份，然后各走各的**」—— 上轮把均衡器预设
的名单统一了，但结构完全同构的另外两处漏了网，而它们造成的后果一模一样。

**三处名单断档（本轮 high 的一半）**

- **音质五档只认得四档**：数据模型是 `standard/higher/exhigh/lossless/hires` 五档，
  白名单只有四档且**少了 `hires`**，设置页按钮又是另一套四档且**少了 `higher`**。
  用户选 Hi-Res 当次有效、重启静默回落「极高」；而 `higher` 这一档没有任何 UI 入口，
  五档降级链的第一档成了死档。三处现在统一为五档，设置页补上「较高」按钮。
- **播放模式六档只存下三档**：模式按钮循环 6 档，白名单只有 4 个值，选「单曲循环 /
  顺序播放 / 随机」写盘即被丢弃。更麻烦的是派生的 `shuffle` / `repeat` 都在各自白名单里
  被保留下来 —— 于是重启后**界面显示「列表循环」，实际仍按单曲循环跑**。
  持久化选择被重置的同时界面还在撒谎，比单纯丢设置更难看。
- **`.local` 主机名放行成了任意后缀通配**：上轮把签发与鉴权统一到同一个判定函数是正确的，
  但统一到的那套判定本身写成了 `*.local` 全后缀匹配，`x.y.attacker.local` 照样放行。
  mDNS 只处理单标签名，多级名会落到单播 DNS，即可由攻击者自选一个能被解析到本机的名字，
  同源防线整条被绕回。收紧为 RFC 6762 的单标签形态，并补上拒绝方向的测试用例
  （原有测试只锁了放行方向，所以这个洞不会红）。

**前台服务失败路径会真的闪退**

- `startForegroundService()` 之后 Android 8+ 只给 5 秒，而重试节奏第三次落在
  T+7.5 秒 —— 重试还没跑，系统先按 `ForegroundServiceDidNotStartInTimeException`
  把进程杀了。同时两条退出路径在「前台从未坐实」的情况下直接 `stopSelf()`，
  触发的是同一类系统异常，而且 try-catch 捕不住（系统异步判定）。
  重试收紧到 1 秒内两次、第三次失败即放弃，退出前先把前台坐实。

**令牌窗口与离线回落**

- 令牌表是全局 3 槽，第三台设备一刷新就把第一台的令牌挤掉，30 分钟 TTL 根本用不到。
  窗口扩到 6 槽，并在安全文档里写明多设备共存上限。
- 令牌签发端点原来在方法限制**之前**就进入，`HEAD` / `POST` 也会签发并轮换窗口 ——
  预取、预渲染这类杂散请求都在悄悄消耗它。现在非 GET 直接 405。
- Service Worker 会缓存 `/ripple-token.js`：服务端发的是 `no-store`，但 `Cache.put`
  不看 HTTP 缓存语义照存不误。弱网或服务重启窗口里 fetch 失败 → 回落到旧令牌脚本 →
  令牌早已轮换出窗 → 接口成片 401。更糟的是这个脚本不在预缓存清单里，
  **离线首次打开**时回落的是 `index.html` —— 拿 HTML 当 JS 喂给加载器。
  现在令牌脚本直接放行不入缓存，JS 类请求也去掉了 HTML 兜底。

**「说得比做得多」的几处**

- 注释承诺「手动点『我已登录』重试」，桥方法也写了，但前端没有任何按钮调用它 ——
  B-2 想给用户的控制权从未接上。同一条标准下还留着 5 个前端零调用的桥方法，
  而头注释正是以「前端零调用就删」为由删掉另外三个的。
- Java 调 `window.__rippleMediaUnavailable` 让网页提示「后台播放受限」，
  前端全目录 grep 零命中 —— 提示通道是死的，注释是空头支票。
- `#i-order` 图标曾被报为死代码，经复核**是误报**（它由播放模式名动态拼接消费），
  保留。本轮共证伪 4 条误报。

**可访问性补齐**

- 曲库分组、主题、性能、音质这些分段控件，选中态原来只编码在 CSS 类里，
  读屏完全感知不到；`<b>` 天生不可聚焦，键盘用户进不去那一组。
  现在有 `role="tablist"/"tab"/"radiogroup"` + `aria-selected`/`aria-checked`、
  roving tabindex，以及方向键 / Home / End 操作。底部胶囊与导航栏补 `aria-current="page"`。

**视觉与对比度**

- 歌词翻译行是「`--text3` 再叠 0.7 透明度」，实测两套主题下都低于 WCAG AA
  （浅色约 2.5:1）—— 与上轮修掉的 `.about-note` 是同一种错，漏改了。
- `.eq-note.warn` 硬编码 `#e0a84f`，浅色主题约 1.8:1：悬浮窗权限警告在浅色主题上
  几乎看不见，等于引导流程断掉。
- VIP 金 `#F0C86A` 三处在浅色主题约 1.4:1，8-9px 小字近乎隐形。
- 底部胶囊提示（「再按一次返回退出」）按 96px 定位，而 dock 顶部在 138px ——
  重叠约 42px，那 2.5 秒里迷你播放器被盖住大半。
- `>=600px` 断点把面板收起位移的「+40px 出屏余量」覆盖丢了，矮面板收起时露顶。
- 低配档给氛围光重新挂了 46px 全屏父级模糊，而删掉它的理由正是「父层模糊是帧率
  腰斩的来源」；又因为 accent 注册了颜色过渡，每次切歌取色都要整层重算一遍。

### 二、布局对齐修正（宽屏单栏 / 横屏双栏条）

左侧导航栏上线后，底部这几条（迷你播放器、底部胶囊）的定位基准变了，连着修了三处：

- **桌面端迷你播放器悬空 78px**：`.dock` 的 `bottom` 还留着「给底部胶囊让位」的
  `+78px`，但宽屏档的胶囊已经换成左侧栏、底部不再有胶囊，于是迷你播放器浮在
  离屏幕底 78px 的地方，下面空出一大条。收回成 `+13px` 贴底呼吸间距。
- **横屏 / 宽矮窗口下迷你播放器与底部胶囊宽度不齐**：`.dock` 的左右内边距被
  写成 `padding-left:var(--safe-l)`，把 `layouts.css` 里那份 `14px` 整个抹掉了，
  于是 dock 贴到屏幕两边（全宽），而胶囊仍是 `left/right:12px` —— 两条宽度
  接近、又上下相邻，差 2px 就已经很扎眼。统一为 12px，两行左右边界完全重合。
- **桌面端迷你播放器比内容区两侧各宽 34px**：内容区的左右内边距是
  `max(--pad-x, (100% - --content-max) / 2)`，而 dock 只写了 `max-width` + `margin:auto`，
  居中的是「已扣掉侧栏」的那块区域，两套算法在宽屏下必然对不上。
  改成与 `.page` 逐字相同的公式后，左中右三条对齐线来自同一个来源。

**设置页两栏不再有大段空白**

设置页在大屏上分两栏后，「界面」和「播放」之间总隔着一块空白。量下来是
grid 把同一行左右拉成等高造成的：「播放」8 行（557px）、「界面」6 行（424px），
矮的那侧下方就空出 133px。加 `align-items:start` 只让格子本身不拉伸，
空位仍占着布局位置，所以看着还是「隔了一段」。

改成两个独立的列容器（`.set-cols > .set-col`）各自堆叠，不存在任何对齐约束，
两栏高度只差 8px，空洞消失。手机端列容器退化为 `block`，顺序即 DOM 顺序，
所以 HTML 里已按阅读优先级重排分组（界面 → 播放 → 歌词 → 通知 → 网易云 → 存储）。

顺带试过并否掉的两个方案（注释里都记了原因）：`columns` 在可滚动容器里会把
内容按行内宽度切列、横向排成一长条（实测各分组 left 一直涨到 3918px）；
`grid-auto-flow:dense` 对等宽单元不产生任何回填效果。

### 三、新增左侧可折叠导航栏（横屏 / 桌面）

宽屏上原来用的是「竖排胶囊」：一条 56px 宽的浮起胶囊挂在左上角，只有图标没有文字。
在横屏和桌面上这套不合适 —— 底部胶囊 62px 加 dock 60px 叠起来接近整屏高度的四分之一，
而横向空间反而富余。

现在宽屏档位换成左侧导航栏：

- **展开态**：品牌标识、四个主导航（图标 + 文字）、底部账号摘要卡
- **收起态**：只留图标条，内容区自动让位
- **状态记忆**：展开 / 收起写进 `localStorage`，重启保持上次形态；
  没有历史记录时按屏宽给默认值（`>=1180` 展开，更窄的平板默认收起）
- **键盘**：`[` 键直接收起 / 展开（输入框内不触发）

实现上有三个刻意的取舍：

- **宽度收敛在一个变量**：`--rail-w` 同时驱动导航栏宽度和 `.app` 的 `padding-left`，
  所以「导航变宽」和「内容让位」永远是同一次布局，不会出现两套数字漂移。
  收起态只是把它换成 `--rail-mini`。
- **两种形态共用一份 DOM 与同一个 `go()`**：底部胶囊和左侧栏是同一套导航的
  两种外壳，各自维护一份「当前页」迟早会漂移成「点了高亮了但没切页」。
- **手机上导航栏必须彻底消失**：`data-rail` 属性会跨设备保留，若收起规则不加断点，
  手机端会残留一条空白 —— 这条规则必须写在断点内。

导航的切换按钮、品牌名、账号卡是**分三行**排的。挤在一行时，
图标 30 + 品牌名约 70 + 按钮 28 加三处间距，在 130px 的栏宽里放不下，
品牌名会被截成「Ripp」。

### 四、两条判定不改

- **令牌 TTL 维持 30 分钟**：缩短 TTL 在纸面上更安全，但前端只在页面加载时取一次令牌、
  401 时并不自动续签 —— 缩短它等于把安全焦虑换成可用性 bug（页面开着过一会儿就全 401）。
  而对「同一台机器上的攻击者」这个威胁模型，缩短 TTL 几乎不增加成本。
  这条判断上轮已做过，本轮审查再次提出，结论不变。
- **关闭「软件内通知」时不显示 `info` 类提示**：设计意图如此，`check` / `warn` 是例外。

### 五、回归测试

- 用例 **60 → 63**（新增 `.local` 多级拒绝、Host/Origin 一致性、
  token 有效期与 IP 绑定、上游路径穿越等方向）
- 音质五档、播放模式六档的存取往返都做了实测（点选 → 落盘 → 刷新 → 仍生效）
- 左侧导航栏在 1280×800（展开 / 收起 / 刷新后记忆 / 导航高亮）、
  390×844（必须隐藏）、844×390 手机横屏（必须隐藏）三个视口下逐项验证

---

## 1.2.2 — 第五个版本

### 一、按来自Hy4 Flash的代码审查报告整改（32 条全覆盖）

一次针对 1.2.1 的全量审查，报告 328 行、32 条（0 blocker / 2 high / 9 medium /
14 low / 7 info）。**全部处理完毕**，其中 30 条实际修改、2 条经核实判定不改并说明理由。

这轮最要紧的是**揪出两处上轮整改的「假修复」** —— 注释和 CHANGELOG 都说修好了，
实际逻辑从未生效。它们都没被测试覆盖到，所以一直活着。

**两处假修复**

- 续播「用户已接管」守卫形同虚设：序号自增写在在线音质解析循环**之后**，
  慢网解析期间用户点的歌会被守卫自己"追平"回来，于是旧歌把新歌顶掉、
  旧进度写进新歌元素。现在登记提到函数最开头，并在 5 个改写播放器的节点前校验。
  （E-08 的第二次修复）
- 搜索「加载更多」必然抛 `NotFoundError`：新行用 `insertBefore(row, more)` 插入，
  而 `more` 是列表容器的**兄弟**节点 —— 按 DOM 规范参照节点必须是子节点。
  于是每次点都落进 catch，按钮永久显示「加载失败」，在线搜索只能看首屏 30 条。
  改成 `appendChild`（新行本就该在尾部），旧缓存页面的兜底路径一并重写。
  （E-01 的第二次修复）

**播放器**

- 冷启动自动出声：`Player.load(t, {autoplay:false})` 传的是**对象**，对象恒为真值，
  `if (autoplay)` 必然起播。无用户手势时 WebView 拒播 → 静音起播，
  表现为「进度条在走但没声音」。调用点改传布尔，`load()` 侧同时收口归一化，
  以后再有调用点传对象也不会出声
- 漫游续队列不去重也不封顶：按 id 去重 + 队列上限 300，并修正从队头截断时
  当前曲目的下标偏移（否则截完会指到别的歌）
- 均衡器预设白名单与实现、面板三份名单各不相同：「低频」「夜间」存盘时白名单不认，
  重启回落关闭；反过来 `jazz`/`classical` 在白名单里却没有对应曲线，选中只是静音。
  以实现与面板为准统一，历史上选过这两个值的用户由 `MIGRATE` 显式映射到关闭并记一行日志
  —— 直接删白名单会把老用户设置静默清空
- 歌词点跳转、变速、睡眠定时等既有逻辑未受影响

**界面与交互**

- Esc 关不掉任何弹窗：该分支引用的 `closeAnySheet` 与 `[data-modal-cancel]`
  在仓库里都不存在（前者是死标识符，后者应为 `[data-cancel]`），
  于是「命中弹窗」时既关不掉、又无条件 `return`，连播放页也收不走。
  改为直接复用返回键 `__rippleBack` 的判定顺序：模态框 → 面板/遮罩 → 播放页
- 曲库「专辑」「艺人」分组行长得和可点歌曲行一模一样，点下去毫无反应：
  改为真的可点 —— 点某张专辑/某位艺人就筛出组内歌曲并切回「歌曲」tab，
  计数标题变成「专辑名 · N 首」且可点清除筛选。分组视图用不带筛选的列表，
  否则点进专辑后再切「专辑」tab 只会剩那一张
- hero「换一首」撞上在飞的请求时被静默丢弃，却照样提示旧歌名：
  改为排队（只保留最后一次），按钮在忙时提示「正在换，稍等」。
  顺带修了 force 分支的确定性随机 —— 同一天必然挑同一首，「换一首」等于没点
- 「刷新资料」只清了 `_myPl`：首页的每日推荐/推荐歌单/排行榜缓存都不失效，
  弱网下点了等于没点。现在统一走 `invalidateHomeCaches()`（含 `_homeSig`，
  否则 `renderHome` 直接短路）
- 播放设置面板的滑块气泡显示裸数字：格式表按 `data-set` 取键，
  而面板里四个滑块用的是 `data-opt`，于是「音量」显示 `0.85`（应 `85%`）、
  速度 `1.05`（应 `1.05×`）、字号 `12`（应 `12px`）。两个属性都认
- 打开歌单时把截断结果**写回缓存对象**：首次显示「前 300 首（共 500 首）」，
  再打开同一张就只剩 300 首、提示也消失。改为只截断渲染副本
- 「软件内通知」关闭时连 `check` 成功确认一起吞掉：
  「已添加」「登录成功」「已恢复默认」这类操作确认与 `warn` 一样承担
  「告诉我做成了」的职责，一并吞掉同样变成「点了没反应」。`check` 加入例外
- 浅色主题 `.about-note`（10px 说明正文）对比度 3.56:1 未达 WCAG AA：
  单独改用 `--text2` → **4.87:1**。`--text3` 本身不动，
  它是刻意的层次权衡，整体提上去会和 `--text2` 撞色

**本地服务**

- `.local`（mDNS 主机名）能开页面、能签令牌，但**所有 API 返回 403**：
  签发端放行 `*.local`，鉴权端却走另一套精确集合。把两组判定统一到新模块
  `server-security.js`，签发与鉴权共用同一个 `hostIsAllowed`；
  `hostMatches` 同时要求 Origin 的 host 与请求 Host 完全一致（比原来更严）
- 安全判定此前**零自动化测试**：抽出 `server-security.js` 后新增
  `tests/server-security.test.js` 22 条用例，覆盖 Host 白名单（含伪造后缀、空 Host）、
  同源与跨源、Sec-Fetch 组合、令牌有效期与 IP 绑定、上游路径穿越
  （`../`、`%2e%2e`、`%2F`、`//`、绝对 URL）。用例总数 38 → **60**
- 启动日志在短 TTL 下显示「有效期 0 分钟」：小于一分钟改按秒显示
- Sec-Fetch 头能被伪造：这层挡的是**盲发**的跨站请求（网页 JS 改不了 `Sec-Fetch-*`），
  但拦不住同机能执行程序的伪造。注释里言过其实的表述改准，威胁模型写进
  `SECURITY.md`/README。**TTL 保持 30 分钟不调短** —— 前端只在页面加载时取一次令牌、
  拿到 401 不自动续签，对「开着一只放歌」的播放器来说，降 TTL 会把安全焦虑
  变成成片的接口失效；而对同机攻击者收益≈0（随时能再签一份）

**Android 外壳**

- 冷启动主线程同步写盘：`CrashLog.step()` 与 `recordExitInfo()` 落盘要
  MediaStore 查询 + 跨进程 `openOutputStream`，而首个 step 必然触发（时间窗口初始为 0）。
  改为后台单线程（崩溃路径仍同步 —— 进程马上要死，排队任务可能永不执行），
  并给「真正碰磁盘」的那段加锁，避免后台写与崩溃写互相截断同一份文件
- 崩溃时运行日志丢失：`LogBridge` 顶部注释承诺「崩溃时强制 flush」，
  但全仓 `flush()` 只在网页主动调用时触发。新增同步 `forceWrite()` 并在崩溃处理器里调用
  —— 没有复用异步的 `flush()`，因为崩溃后进程马上被杀，队列里的任务根本没机会跑
- `song_detail` 里裸 `Long.parseLong`：上游给一个坏 id 就抛 `NumberFormatException`，
  冒到桥接层让整批请求返回 `code:-1`，用户看到「歌单打不开」而其实只坏了一条。
  改为逐个 try/catch 跳过
- 崩溃报告的版本号改为运行时从 `PackageManager` 读（读不到才回落常量）。
  以前手改版本或绕开 `build-apk.sh` 构建时，报告里的版本会与真实 APK 不符；
  回落值的字符串形状刻意保持不变，`sync-version.sh` 的 sed 锚点与 CI 的
  `grep -F` 断言都不受影响
- 删除零调用的 `CrashLog.recordRaw()`

**文档**

- `CHANGELOG.md` 顶部 English 链接指向 `/sdcard/CHANGELOG_en.md`（不存在）：
  改为 `./docs/en/CHANGELOG_en.md`。5 个中文文档与 5 个英文文档的语言互链
  现全部有效（10 条 0 BAD）
- README 写「双 `<audio>` 元素架构」，实际是三个：在线流直连、本机 WebAudio（可接均衡器）、
  跨域直链各一个，最后那个刻意不带 `crossOrigin`（第三方音频不返 CORS 头，混用会被判加载失败）
- README/SECURITY 补 `.local` 访问方式与同机威胁模型

**代码清洁**

- `hideSliderTip()` 定义后零调用（气泡收起实际靠 `paintSlider(el,false)`），删除
- `.dock-inner::before` 从液态玻璃反射选择器组移除：它有 `overflow:hidden`，
  负 z-index 的伪元素会被连背景一起裁掉、永不显示；1.2.1 起反射已改走 `background` 多层渐变
- 注释里引用了不存在的版本号（`1.2.22` / `1.2.23` / `1.2.4` / `1.3.x`）：
  本仓库历史是 1.0.0 → 1.1.0 → 1.2.0 → 1.2.1 → 1.2.2，没有这些。改为描述性措辞
- `responsive.css` 注释称「min-width:840 平板断点」，实际断点是 700，改正

### 二、两条判定不改

- **`manifest.webmanifest` 主题色硬编码深色**：PWA 独立窗口标题栏取 manifest 静态值，
  浅色主题下不跟随。按系统深浅色提供两份 manifest 需要 `index.html` 动态注入 `<link>`，
  收益低而牵动面大，作为已知限制保留
- **关闭「软件内通知」时 `info` 类仍被吞**：这是该开关的设计意图（`check`/`warn` 已单独提为例外），
  `info` 多为「正在解析音源…」这类进度提示，正是用户关通知时想挡掉的那一类

### 三、回归测试

- 用例 **38 → 60**（新增 server 安全判定 22 条）
- 两处假修复都用最小实现按 DOM/异步语义复现过「修前失败、修后通过」，
  没有只靠读代码下结论

---

## 1.2.1 — 第四个版本

### 一、首页改为「每日推荐 / 推荐歌单 / 排行榜」

原来的第二块是「排行榜」、第三块是「最近播放」。现在换成：

| 位置 | 原来 | 现在 |
|---|---|---|
| 01 | 每日推荐 | 每日推荐（不变） |
| 02 | 排行榜 | **推荐歌单** |
| 03 | 最近播放 | **排行榜** |

- **推荐歌单**走 `personalized` 接口（`Netease.personalizedPlaylists(10)`），
  和排行榜各自独立缓存 —— 以前是"榜单为空才回落推荐歌单"，
  两个接口互相影响，榜单挂了下面就没内容。现在分开取、分开失败。
- 推荐歌单右侧的「更多」在**首页内展开成 2 列网格**（不跳页），
  再点收起。展开时把横滑那一排隐藏，避免同一批内容出现两次；
  按钮文案跟着变成「收起」，并带 `aria-expanded` 状态。
- 移除了「最近播放」区块（含 `#gridView` / `#listView`）。
  **但保留了渲染代码并加了判空** —— 旧缓存页面（SW 可能还在供旧 HTML）
  里这两个容器还存在，直接 `.innerHTML` 会抛错并打断整个 `renderHome`。

### 二、新增「软件内通知」开关（默认关闭）

设置 → 通知，第一项：

- **默认关闭**。关掉后顶部弹出的 toast 不再出现。
- 拦截点放在 `toast()` **函数入口**，而不是去改 106 个调用点 ——
  后者必然漏，以后新加通知又会忘。
- **两个例外不受影响**：
  - `warn`（失败/异常）类仍显示。「登录未完成」「这首歌放不了」这类
    如果也被吞掉，用户只会觉得"点了没反应"，反而更糟。
    关通知的意图是"别打扰我"，不是"出错了也别告诉我"。
  - 底部 `toastBottom`（"再按一次返回退出"等操作确认）走另一套通道，
    压根不经过这个开关。
- 原生系统通知由「通知不打断播放」(`notifyQuiet`) 单独控制，两者互不干扰。

### 三、迷你播放器补上液态玻璃的反射层

迷你播放器（`.dock-inner`）本来就在液态玻璃名单里，`backdrop-filter`
和上方通知**完全一致**（`blur + saturate + brightness + url(#lg-warp)`）。
但观感上明显更"平"，根因是：

- 上方通知没有 `overflow:hidden`，而 `.dock-inner` **有**
  （用来裁住里面那条 2px 进度条和圆角）
- 反射高光层是 `z-index:-1` 的 `::before`，**负 z-index 的伪元素会被
  父级的 `overflow:hidden` 一起裁掉** —— 高光压根画不出来

修法：**把反射直接叠进 `background` 的多层渐变里**。
`background` 本来就是被裁剪的那一层，不需要额外 DOM 或伪元素。
三层自下而上：底部环境暗部 → 128° 斜向扫光（和 `::before` 同一条曲线，
强度由 `--glass-strength` 缩放）→ 原来的 `--glass` 底色。
另外补了 3 条 inset 边缘（上缘亮线 / 下缘暗线 / 内亮边），做出玻璃厚度感。

低画质（`html.perf-low`）下不生效，保持原来的纯色外观。

### 四、默认歌词字号

沿用 1.2.0 的 11px（滑块范围 11~19px）。

---

## 1.2.0 — 第三个版本

### 一、按来自MimiMax M3.1 Flash的代码审查报告整改（135 条全覆盖）

一次针对 1.1.0 的全量审查，报告 1058 行、135 条（16 high / 62 medium / 56 low / 1 info，
无 blocker）。**全部处理完毕**，其中 132 条实际修改、3 条经核实判定不改并说明理由。

**数据安全与崩溃（最高优先）**

- 「从链接添加」写入无 blob 的记录会污染 IndexedDB，下次启动**整个本机曲库消失**。
  改为逐条 try/catch + 链接曲目单独还原路径，单条坏记录不再拖垮全部
- 崩溃处理器被安装两次：双份崩溃文件，并把 Activity 泄漏进静态字段。改为只装一次 + 幂等
- `onRenderProcessGone` 返回 true 却不销毁/重建 WebView → 返回键永久失效。改为真正重建
- safeMode 计数在 WebView 刚创建成功就清零，对「页面加载期故障」永远失效。清零挪到页面稳定后
- `dbClear` / `dbAll` 缺 `onabort`：事务中止时 Promise 永不 settle，首页起不来

**搜索与列表**

- 搜索「加载更多」把新歌插进了「歌单」列表（容器的第一个 `.list`）
- `renderAll()` 无条件重置搜索页：点一次♥，搜索结果整块消失
- 歌单详情没有请求序号，快速切换时旧请求会覆盖新歌单
- 歌单页头部永远显示「读取中…」（成功路径不清空）
- 漫游续队列不去重，越听越重复

**播放器**

- 拖进度条时每秒 ticker 把滑块抢回播放位置
- 底部 dock 进度条因内联 `width:0` 永远不可见
- `restoreLast()` 没有「用户已接管」守卫 → 抢播、跳进度、失去控制；且绕过
  `Player.load()` 导致变速/MediaSession/均衡器图都不生效
- 淡入淡出的目标音量是常量：淡入期间改音量被曲线吃掉
- 三个 `<audio>` 的事件回调不校验「事件来自当前元素」，`ended` 会无条件推进队列
- `load()` 对非法直链直接 `new URL()` 抛异常，且此时 track 已被改掉
- `seek()` 无有限性校验：MediaSession 可把 NaN 写进 `currentTime`
- `_ensureGraph` 半成功会永久无声且反复重建
- 歌词点击跳转没有扣掉 `lyricOffset`，设了偏移后点哪句都错位

**退出与后台**

- 退出 App 不停前台服务：通知栏留下一条滑不掉、按钮全失效的「正在播放」
- 后台 `startForegroundService` 被系统拒绝后静默放弃媒体通知，改为记录 + 重试 + 通知网页
- WebView 未 detach 就 destroy，退出路径资源回收不完整
- 下载目录里堆一堆 `Ripple-crash-*.txt`：改为固定文件名覆盖写 + 保留最近 10 份

**登录与网络**

- `logout` 先清 cookie 再请求上游（server.js），浏览器模式「退出登录」没有真正注销会话
- cookie「读-改-写」不在锁内，并发请求互相覆盖 `Set-Cookie`
- 登录态有三个副本，logout 只清两个（漏了 `CookieManager`）
- `login()` 把「登录成功」绑在 `status()` 上：status 超时会让整次登录报失败
- 首页在线内容被账号查询串行阻塞，弱网下长时间停在骨架屏
- 点歌时先 `await ensureLyric` 才出声，歌词接口慢时要等十几秒
- `comments` 把 id 直接拼进 URL path；改为 `^\d+$` + 路径字符白名单双层校验
- 删除三个前端零调用的桥方法（`httpGetAsync`/`exitApp`/`platform`），直接消除攻击面

**安全加固**

- `/ripple-token.js` 只信 `Sec-Fetch-Site`：改为**短期令牌**（TTL + 绑定来源 IP +
  每次签发轮换、只保留 2 个灰度），并同时校验 `Sec-Fetch-Mode`/`Origin`/`Referer`。
  前端协议不变，旧版「伪造一个头就能拿到长效令牌」不再成立
- `.ripple-cookie` 非原子写 + 吞异常：改为临时文件 + `rename` 原子替换，失败必告警
- `usesCleartextTraffic="true"` 全应用放开明文：新增 `networkSecurityConfig`，
  只给 `127.0.0.1` / `localhost` 放行
- 删除三条从未使用的权限（`ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE`）
- 静态文件 `createReadStream` 补 `error` 监听；`/ncm` 请求体上限改按**字节**算（原先
  按 UTF-16 码元，中文实际可吃 3 倍）
- `/ncm/*` 限制为 `POST`（`GET` 也能触发 logout/like/comment_add）
- 参数校验错误返回 400 而非 502；`song_detail` 补 ids 校验
- Host 白名单改为实时查询网卡（换 Wi-Fi / IP 变化不再全站 421），421 响应体带允许列表

**性能与画质**

- **低配判定阈值从 200 万物理像素提到 450 万**：原先 1080p 自己就 207 万，
  几乎所有手机被判低配，液态玻璃（主打卖点）永远不出现
- 「减少动效」不再参与低配判定（它是偏好，不是性能信号），避免旗舰机开「移除动画」
  就变成没有玻璃质感的省电外观
- 断网/切后台时测帧率会被误判并永久降级：改为逐帧只统计可见时段
- 播放中每秒重建一次 MediaStyle 通知 → 改为按内容指纹缓存，进度交给系统插值
- `HttpBridge` 每次调用新建线程 → 固定 5 线程池 + 有界队列，拒绝时明确报错
- `LogBridge` 在 UI 线程做 MediaStore 查询 + 200KB 全量重写 → 单线程 executor + 节流
- 播放页进度条改 `transform`（不触发 layout）
- 把设置在 `requestAnimationFrame` 里合并落盘，但页面隐藏时退回 `setTimeout`
  （原先锁屏后 rAF 暂停，睡眠定时永远写不进去）

**状态与设置**

- localStorage 里的 `settings` 不做类型收敛，坏值静默生效：新增 `coerceSettings()`，
  按 `DEFAULTS` 类型逐项校验 + 钳位 + 枚举白名单
- 「列表密度」「显示歌词」两项设置重启后不生效（DOM 副作用只在手动改设置时才写）
- 「恢复默认设置」没有回滚 `Netease.base` 和已设的睡眠定时
- 睡眠定时把 `sleepUntil` 与 `sleepMin` 一起落盘，触发后归零

**无障碍（本轮改动最大的一块）**

- 核心列表/卡片/设置行全是 `div`，键盘和读屏**完全用不了**：
  歌曲行、网格卡、歌单卡、歌单行、轮播卡全部改为 `role="button" tabindex="0"`
  + `aria-label` + Enter/Space 激活；`span.more` 改为真正的 `<button>`
- 自绘对话框没有 `dialog` 语义、不接管焦点、返回键/Esc 关不掉且会把 App 退掉：
  补 `role="dialog"` + `aria-modal` + `aria-labelledby` + 焦点接管/陷阱，
  **返回键现在优先关闭模态框**而不是退出 App
- 15 个纯图标按钮补 `aria-label`；9 个开关改为 `role="switch"` + `aria-checked`
  （点击路径与启动同步都写），6 个滑块补 `aria-label`
- 浅色主题次要文字对比度只有 2.38:1：`--text3` 浅色 .38→.52（3.56:1）、
  深色 .36→.50（5.32:1）、`--lyric-dim` 浅色 .55→.68（5.95:1），
  `.about-note` 去掉多余的 `.8` 透明度
- 收起的播放页与六个 sheet 仍可聚焦：`visibility:hidden`（带 delay 保证动画走完）
  + `inert` 双层拦截
- 触摸目标小于 44px：补 `.gcard .pl`、`.c-card .c-play`、`.chip`、`.sw` 等热区
  （`.sw` 的 `::after` 已被白色圆点占用，热区走 `::before`）
- 完整歌词「当前行放大」被行内 `font-size` 压掉：改用 `--ln-size` 变量 + `calc(×1.12)`
- 底部胶囊提示补 live region；空格键不再劫持按钮的激活

**视觉**

- 歌词展开时**标题会先往下跳 125.6px 再往上飞**：根因是展开第一帧
  `min-height` 归零，腾出的空间被封面容器 `flex-grow:1` 抢走。改为展开态保持
  `min-height`，实测标题位移从「534.9 → 660.5 → 50」变成单调「534.9 → 50」
- 展开/收回缓动曲线换成本人调参定稿的 14 控制点 `linear()`（快起手、后段收缓），
  时长固定 0.3s
- 开发用的动画调参器随生产包发布（长按「关于」弹全屏面板）：**已从生产包移除**
- 「没有封面就不画模糊层」的降级规则永远不会命中（`coverOf()` 永远返回 URL）：
  改用 `body.no-cover` class
- 列表里的格式/VIP 角标被永久 `display:none`：改为正常显示，只在 <360px 隐藏
- `manifest` 锁竖屏导致 `responsive.css` 的横屏布局成为死代码：已放开

**工程质量**

- 新增 `tests/lrc.test.js`：**38 个用例**覆盖 LRC 解析（四种时间戳格式混排）、
  同时间戳去重（0.05s）、原文/译文 300ms 最近邻合并、时间轴不一致按行号兜底
- 新增 `.eslintrc.json` + `.prettierrc`
- CI 版本一致性检查改用精确匹配（`versionCode 11` 不再命中 `110`），
  并新增 `sw.js` 的 `CACHE` 校验
- CI 新增 Java 编译门禁（aapt2 compile → link 生成 R.java → javac）
- CI artifact 只上传成品 `Ripple-*.apk`，不再夹带未签名中间产物
- CI 发布步骤在 CHANGELOG 缺本段时不再失败（原 else 分支不创建文件）
- Gradle 路径补齐 `signingConfigs`（与 `build-apk.sh` 同签名），
  版本同步抽成 `android/sync-version.sh` 供两条路径共用
- `build-apk.sh` 版本解析失败直接 `exit 1`（原静默回退到 14 / 1.3.5）
- `build-apk.sh` 的 manifest package 注入改结构化插入 + 双重断言，格式一变就构建失败
  （`--rename-manifest-package` 在 aapt2 上不可用：它要求输入 manifest 已有 `package`）
- `MediaStore` 落盘逻辑从 `CrashLog`/`LogBridge` 各一份抽成 `PublicFile.write()`
- 通知小图标从系统 `android.R.drawable.ic_media_play` 换成自绘 24dp 单色 vector
  （部分 ROM 上系统图标会被 tint 成白块）
- 死代码/死样式清理：删除 `.brand`/`.tbspacer`/`.navtabs`/`.titleblock` 等约 10 个类、
  4 个只声明不读取的 CSS 变量、5 个零引用 id；`prof()` 空包装删除
- `responsive.css` 里 `.np-inner` 的重复 grid 声明合并

**文档**

- README 7 张截图补齐（`docs/screenshots/`，PNG 压缩后共约 1.6 MB），
  修正「0.67 MB」为 APK 实际大小、Java 类数、「无 Gradle 依赖」的口径
- SECURITY.md 的「跨站、无头请求一律 403」实测不成立，改为准确表述
  （浏览器跨站会被拒；同机其它程序仍可访问，但令牌是短命的）
- SECURITY.md / README 补 `/sdcard` 上 chmod 无效（fuseblk）的实测说明
- 安装说明写明 debug 签名与「只从本仓库 Releases 安装」
- CONTRIBUTING 的 SW 缓存名改法已过时（由脚本自动同步，不要手改）
- 全部「审查 X.Y 已修」式注释改为解释「为什么这样做」，历史收进本文件

### 二、本轮默认值变化

- **默认歌词字号 14px → 11px**（滑块范围 11~19px）。默认更紧凑，把播放页
  更多空间留给封面和三行歌词的呼吸感；字号仍可在设置里随时调整。

---

## 1.1.0 — 第二个版本

### 一、按来自MimiMax M3.1 Flash的代码审查报告整改

一份 751 行的外部审查，列出 91 个问题（9 blocker / 26 high / 32 medium / 24 low）。
分五批整改完毕：

**Blocker（9 个，全部修复）**

- 搜索一次就永久破坏搜索页（热搜/推荐节点被 `innerHTML` 抹掉，后续渲染抛错）
- Service Worker 缓存版本与代码版本脱钩 → 整个应用冻在旧版本
- `server.js` 同源判定可被 Host 头伪造 → 登录态可被窃取
- 「从链接添加」的远程直链必然播不出来（CORS 路由错误）
- 切歌/淡入淡出全程使用可变的 `this.el` → 会把新歌淡掉、暂停掉
- 均衡器预设对第一首本地歌不生效（设置页却显示已启用）
- IndexedDB 事务 abort 时 Promise 永不 settle → 导入永久卡死
- 浅色主题下歌词非当前行对比度只有 1.43:1
- `prefers-reduced-motion` 没有真正降级

**High（26 个，全部修复）**

体验类：搜索结果只能看到 30 条（`offset` 从未传下去）、万人歌单一次性
渲染上万个节点、`status` 超时导致误显示「未登录网易云」、退出确认窗口
与提示时长不一致、「清除播放记录」无二次确认、后台定时器从不清理。

视觉/性能类：`.page` 同时跑 transition 与 animation 导致末尾回抽、
进度条过渡 `width` 触发 layout、`will-change` 常驻占用显存、
玻璃饱和度四档混用、面板叠层 4 层 `backdrop-filter`、14 处触摸目标小于 44px、
动态取色时整屏主色瞬间跳变。

**Medium / Low**：见下方各节，已按影响面挑重点处理。

### 二、液态玻璃（高画质专属）

参考 iOS 26 的 Liquid Glass，四项特征：

- **高斯模糊** —— `backdrop-filter:blur()`
- **折射** —— `backdrop-filter: url(#lg-warp)`，用 SVG 的 `feTurbulence` +
  `feDisplacementMap` 让背后的内容真的被弯曲。
  这是液态玻璃与普通毛玻璃的分界：普通毛玻璃是均匀模糊，看起来像磨砂塑料；
  真实玻璃有厚度，边缘会把背景**弯曲错位**。
  实测确认：横条纹经过玻璃后变成波浪，对照组（只 blur）条纹是直的。
- **反射** —— 顶部亮线 + 底部弱反光 + `::before` 铺 128° 斜向扫光
- **动态响应** —— 按压时模糊 ×1.18、饱和度 ×1.06、亮度抬升

全部由「玻璃强度」滑块统一驱动：0~40px 归一化成 `--glass-strength`（0~1），
同时缩放折射幅度、反射高光、按压强度。拉到 0 时彻底关掉 `backdrop-filter`。

低画质模式保持原样（普通毛玻璃 + 实色底）。

### 三、真机反馈修复

一轮密集的用户实测，每条都是按症状倒查根因：

| 症状 | 根因 |
|---|---|
| 重进软件后歌词拿不到 | 恢复流程里界面先渲染、歌词后回来，时序不匹配 |
| 小窗（411×685）布局被挤爆 | 封面尺寸用了「较大值」兜底，无视容器高度 |
| 411×851 全屏高度不对、状态栏没被覆盖 | safeMode 判定 `streak >= 1`，重启过一次就永久降级 |
| 评论键盘弹出时不跟随 | 原生 `getInsets()` 漏了 `ime()` |
| 曲库最后一行被底部导航挡住 | 页面留白写死 150px，不含 `--safe-b` |
| 底部导航越界到右边 | 液态玻璃的 `position:relative` 覆盖了原本的 `absolute` |
| 页面随便都能拖动 | `html` 未锁 `overflow` |
| 底部莫名多出一条面板 | 面板收起用 `translateY(101%)`，内容少时不够移出 |
| 首页大卡片重进后没封面 | 推荐回来后只更新横滑区，从未重绘 hero |
| 左上角时间停在启动那一刻 | 只在 boot 写一次，没有定时刷新 |

### 四、功能改动

**首页大卡片改成「无限漫游」入口**

- 数据来自 `v1/discovery/simiSong`（相似歌曲），不再是每日推荐第 1 首
  （以前和下面第一张小卡片是同一张图，看起来像重复）
- 种子三级回退：当前播放的在线歌 →「我喜欢」第一首 → 每日推荐随机一首
- 点主按钮：从卡片上那首出发灌满队列并播放，模式切到 `roam`
- 点副按钮：换一首显示，不重播
- 结果落 `localStorage`，冷启动第一帧就有封面

**搜索分页**

以前固定 30 条，`offset` 参数定义了却全项目没人传，界面还显示总数。
现在有「加载更多」+ 滚到底自动续取，新结果追加而不重建列表。

**其他**

- 请求 in-flight 去重（连点同一首歌不再打多次请求）
- 设置滑块合并写盘（拖动时不再每帧全量序列化 localStorage）
- 返回键两次确认退出，判定窗口与提示时长统一为 2500ms
- `:focus-visible` 键盘焦点样式、`aria-live` 提示区
- 封面尺寸改由 CSS 变量单点驱动，删掉整套测量/冻结/补偿逻辑

---

## 1.0.0 — 首个完整版本

### 播放页

- 封面吸收剩余高度、底部按钮固定贴底
- 歌词点一下原地展开（页面布局整体上移，不另开浮层）
- 封面横滑切歌（下一首封面滑入）
- 下拉关闭播放页
- 播放设置面板（右上角 …）、均衡器、播放列表
- 恢复上次播放歌曲与进度（在线曲目重启后重新解析音源）

### 网易云接入

- weapi 协议（双重 AES-128-CBC + RSA）
- 登录（手机号 / 扫码）、每日推荐、搜索、歌单、评论、点赞、心动模式
- 音质档位切换、VIP 角标、试听提示

### 原生外壳

- edge-to-edge：状态栏/导航栏透明，网页自己避让，insets 通过 CSS 变量传递
- 前台服务 + MediaSession：通知栏播放控件、锁屏控件、耳机键
- 状态栏歌词浮层（可调颜色、字号、位置）
- 崩溃日志、软件日志、安全模式

### 适配与性能

- 断点按宽度 + 宽高比判断（手机 / 大屏手机 / 平板竖横 / 折叠屏 / 桌面）
- 平板左侧竖排导航、播放页两栏
- 低配模式自动降级（氛围光、噪点、玻璃模糊、面板 backdrop-filter）
- 封面网格 `content-visibility`、页面 `contain:paint`

### 主题

- 深色 / 浅色 / 跟随系统
- 动态取色（从封面提取主色）
- 液态玻璃外观（1.1.0 起升级为真折射）
