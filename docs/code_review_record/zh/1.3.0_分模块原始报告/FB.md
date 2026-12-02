# app.js 后半（3200-7034）审查结果

审查对象：`/sdcard/DSHBox/ripple` @ `4ef66f3`（1.3.0）。范围：`app/js/app.js:3200-7034`（逐行通读），交叉 `app/index.html`（841 行全读）、`app/js/store.js`、`app/js/player.js`、`app/css/{base,layouts,responsive}.css`、`desktop/bridge.js`、`android/.../MainActivity.java`。
方法：逐行读 + 脚本比对（HTML 220 个 id × JS 202 处 id 引用、16 个 `data-set` 键 × DEFAULTS × `onSettingChange` 分支、6 个滑块 min/max × `NUM_RANGE` 钳制、`onSettingChange` 覆盖、HSV 往返、SVG symbol × 引用），关键结论全部回源码确认行号；无运行时 DOM（本机无 jsdom/浏览器），涉及运行时行为的条目以源码路径推导并注明。

## 摘要

本段（导航/播放页/搜索/评论/设置绑定/面板/取色器/手势/弹窗/Toast/进度记忆）整体质量明显高于 1.2.x：竞态守卫（`_plSeq`/`_searchSeq`/`_resolveSeq`/`_restoreSeq`/`_roamBusy`/`_heartBusy`）齐备，innerHTML 基本都走 `esc()`/`safeCover()`，面板开关成对、拖动期间 `App._seeking` 短路 DOM 写入都真实现。

但存在 **1 条 high 级「看着能点、点了没反应」**（热搜词条），以及一批**状态机不闭合/三处不一致**：Esc 的输入框短路让所有带输入框的弹窗按 Esc 关不掉、Esc 收播放页跳过「先收歌词」、桌面端漏隐藏两个 Android 专属设置行、设置页 37 个可点击行键盘不可达、封面横滑连滑双切、`touchcancel` 未处理导致播放页残留位移。另确认 1.2.3 声称的部分整改是真落地（见「已检查且干净的方面」）。

严重度分布：high 1、medium 6、low 4、info 2。**无 blocker**。

---

## 发现

### FB-01 [high] 搜索页「热搜」词条点了完全没反应：`[data-hot]` 的委派挂在了兄弟容器 `#searchBody` 上

- 位置：`app/js/app.js:4720-4730`（委派绑定）、`app/js/app.js:1331`（词条渲染）、`app/index.html:328-334`（DOM 结构）
- 原因：
  - 热搜词条由 `renderSearchDefaults()` 渲染进 `#hotWords`（`app.js:1328-1331`），而 `#hotWords` 在 `#searchIntro`（`index.html:328-333`）内部。
  - `#searchIntro` 与 `#searchBody` 是**兄弟节点**（`index.html:333` 关闭 intro、`334` 才是 `<div id="searchBody"></div>`，我用标签栈脚本验证过两者无嵌套）。
  - 处理 `[data-hot]` 的监听器写在 `$('#searchBody').addEventListener('click', ...)`（`app.js:4720`）。点击发生在 `#searchIntro` 内，事件冒泡路径是 `button → #hotWords → #searchIntro → .page → body`，**永远不经过 `#searchBody`**，所以该分支不可达。
  - 全仓唯二出现 `data-hot` 的位置就是渲染（1331）和这条死委派（4724），`grep -rn 'data-hot' app/` 无第三处；`document` 级 click 委派（`app.js:4483`）只认 `[data-pl]`、`#libList [data-album]/[data-artist]`、`[data-id]`，chip 三者都不匹配，最后 `if (!card) return;` 直接返回。
  - 旁证：1.2.3 修 B-1 时把热搜/推荐整体挪出 `#searchBody`（`index.html:321-327` 注释写了理由：`doSearch` 用 `innerHTML` 整体替换会抹掉它们），**搬迁时漏改了这两条委派的宿主**。
- 可复现：打开 App → 底部「搜索」→ 清空输入框回到默认页（热搜：周杰伦 / 草东没有派对 / City Pop / 陈粒 / Lofi / 钢琴）→ 点任一热词。期望：填入搜索框并搜索。实际：输入框不变、结果区不变、无 toast，只有 chip 的 `:active` 缩放反馈，观感是「App 卡住了」。
- 影响：搜索页首屏最显眼的六个入口全部失效，且这是新用户最可能点的第一批元素；`#searchClear`/`#searchScope` 都正常，用户会更倾向于认为「搜索坏了」而不是「这几个按钮坏了」。
- 建议：把委派挂到 `#searchIntro`（或在 `document` 级委派里补一条）。最小改法：

```js
// app.js:4720 起，把宿主从 #searchBody 换成一个同时包含两者的容器
const searchPageEl = $('.page[data-page="search"]');
if (searchPageEl) {
  searchPageEl.addEventListener('click', (e) => {
    const more = e.target.closest('#searchMore');
    if (more) { if (!more.disabled) loadMoreSearch(); return; }
    const hot = e.target.closest('[data-hot]');
    if (hot) {
      $('#searchInput').value = hot.dataset.hot;
      $('#searchClear').hidden = false;
      doSearch(hot.dataset.hot);
    }
  });
}
```

（保留 `#searchBody` 上那条也无害，但两条并存容易再次漂移 —— 建议只留一条，并在注释里写明「热搜在 intro 区、更多在 body 区，两者的共同祖先是 .page」。）

---

### FB-02 [high] 所有带输入框的弹窗按 Esc 关不掉：全局 keydown 的 `INPUT` 短路排在 `Escape` 判断之前

- 位置：`app/js/app.js:5122-5171`（全局 keydown）、`app/js/app.js:6552-6554`（`modal()` 自动聚焦输入框）
- 原因：
  ```js
  // app.js:5131-5134
  const t = e.target;
  const tag = (t && t.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // ← 先返回
  ...
  if (e.key === 'Escape') { const mt = modalTop(); if (mt) { mt.close(null); return; } ... }  // app.js:5152
  ```
  `modal()` 在 `app.js:6552-6553` 会 `setTimeout(() => inp.focus(), 120)` 把焦点塞进弹窗输入框。于是：
  - `promptDialog()`（「从链接添加」`app.js:4623`、「网易云接口地址」`app.js:5039`）—— 弹窗一打开焦点就在 `INPUT` 上，按 Esc 直接被 5133 吃掉，5152 那段永远不执行。
  - 评论框 `#cmtInput`（`app.js:4816`）聚焦时同样按 Esc 无反应。
  - 设置页所有 `<input type="range">`（音量/速度/玻璃强度/歌词字号…）聚焦时同理。
  注释（5142-5150）明确宣称「这里不再另写一套，直接复用 `__rippleBack` 的判定」「按 Esc 在弹窗状态下完全没反应」是**已修的老问题**，但短路位置让它对「有输入框的弹窗」整体失效。
- 可复现（桌面端/接键盘）：曲库 → 「从链接添加」→ 弹窗出现（光标已在输入框）→ 按 Esc。期望关掉弹窗（等于「取消」）。实际：无任何反应，只能点「取消」或用鼠标点遮罩。（`confirmDialog` 没有输入框、焦点落在 `BUTTON` 上，所以那条能关 —— 这正是它一直没被发现的原因。）
- 影响：Esc 是桌面端（1.3.0 的主要交付目标）最基本的关闭手势；现在「一半弹窗能 Esc、一半不能」，比全不能更让人困惑。`__rippleAndroid back` 不受影响（Java 走 `evaluateJavascript` 调用 `__rippleBack`，不走 keydown），所以手机上按返回键是好的 —— 属于**桌面端专属缺陷**。
- 建议：把 `Escape` 的判断提到输入框短路之前（Esc 在任何输入框里都不会被输入法消耗），并在吃掉前先 `preventDefault`：

```js
// app.js:5131 之前插入
if (e.key === 'Escape') {
  const mt = modalTop();
  if (mt) { e.preventDefault(); mt.close(null); return; }
  // 面板/播放页的优先级仍交给下面那段，先把遮罩收掉
  const sheet = $('.np-sheet.on');
  if (sheet) { e.preventDefault(); __rippleBack(); return; }   // 复用同一套判定，见 FB-03
}
const t = e.target;
const tag = (t && t.tagName) || '';
if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
```

---

### FB-03 [medium] Esc 收播放页时跳过「先收歌词」：注释声称「复用 `__rippleBack` 的判定」，实际是第三份实现的复制

- 位置：`app/js/app.js:5152-5170`（Esc 分支）对比 `app/js/app.js:3345-3390`（`__rippleBack`）
- 原因：`__rippleBack` 的优先级是 模态框 → 面板 → **歌词展开（`collapseLyric`）** → 播放页（`closeNP`）→ 搜索框失焦 → 两次退出。Esc 分支只做了 模态框 → 面板 → `closeNP()`，**漏了 `expanded` 这一步，也漏了 `#searchInput` 失焦**。而 5142-5146 的注释写的是「这里不再另写一套，直接复用 `__rippleBack` 的判定」—— 注释与实现不符，且这正是 1.2.3「同一份名单抄三份」的同一类错误（同一套优先级抄了两份，其中一份少一步）。
- 可复现（桌面端）：播放页 → 点三行歌词展开（`#npLyricMini`，`app.js:4851`）→ 按 Esc。期望：先收回三行歌词（与返回键一致）。实际：整个播放页被收走，歌词展开状态被 `closeNP()` 内部顺带 `collapseLyric()` 抹掉，用户失去位置。
- 影响：桌面端 Esc 的语义与 Android 返回键不一致，同一份 UI 两种行为；且「展开歌词看歌词时按 Esc」是最常见操作之一（想退出歌词专注模式的直觉就是 Esc）。
- 建议：删掉这段复制品，直接调 `__rippleBack()` 并只处理「它有没有关掉东西」：

```js
if (e.key === 'Escape') {
  // 返回键与 Esc 共用同一套优先级（模态框 → 面板 → 歌词 → 播放页 → 搜索框）
  const r = window.__rippleBack();
  if (r === 'handled') return;
  // 'exit' 不适用于 Esc：什么都不做，别把「再按一次退出」带到键盘上
}
```
（`__rippleBack` 在「什么都没有」时会弹「再按一次返回退出」并返回 `'handled'`，所以 Esc 落到空态会多一条底部提示。若不想要，给 `__rippleBack` 加一个 `dryRun` 参数，或先判 `modalTop()/  .np-sheet.on / #np.expanded / #np.open` 任一存在才调用。）

---

### FB-04 [medium] 「封面动态取色」开关拨了不即时生效：`onSettingChange` 没有这一项分支，`paletteFor` 也没被重新调用

- 位置：`app/index.html:409`（开关 `data-set="dynamicColor"`）、`app/js/app.js:4978-4989`（开关统一绑定）、`app/js/app.js:5211-5267`（`onSettingChange`）、`app/js/app.js:457-462`（`paletteFor` 的签名短路）
- 原因：
  - 开关点击走 4978 的通用处理：写 `S()`、`applyVars()`、`onSettingChange(k, v)`。
  - `onSettingChange` 的分支只覆盖 `speed/volume/normalize/gapless/notifyQuiet/sbLyric/apiBase/showLyric/lyricSize/lyricOffset/showTrans/compactList/glassBlur/animSpeed/mediaSession`（脚本比对 16 个 `data-set` 键，`dynamicColor` 与 `inAppToast` 无分支；后者由 `toast()` 直接读 `S()`，无害）。
  - 真正决定主色的是 `paletteFor()`，它的调用点只有 7 处：`__rippleSystemTheme`(204)、`Player.on('track')`(2010)、`cycleTheme`(4343)、`#themeSeg`(4947)、auto 主题 change/visibility(5179/5189)、`restoreLast`(6879/6996)。**用户拨 `dynamicColor` 不在这 7 条路径里**。
  - 于是「关掉封面动态取色」后主色仍停在当前封面的颜色，直到切歌/切主题/重启才变；「打开」同理（重启前一直是固定紫调）。
- 可复现：播放一首歌（等主色跟随封面）→ 我的 → 界面 → 关「封面动态取色」。期望主色立刻回到默认紫调。实际：界面主色完全不变，直到下一首。
- 影响：设置项「改了看不出变化」，用户会认为开关是假的；而这项开关的卖点就是视觉差异，反而比无关痛痒的设置更伤信任。
- 建议：

```js
// onSettingChange 里补一条（注意 paletteFor 有 sig 短路，改完 dynamicColor 后 sig 会变，能正常重算）
if (k === 'dynamicColor') { paletteFor(Player.track || { title: 'ripple', artist: '' }); }
```
（若 `Player.track` 为空，传假对象与 4947 的既有写法保持一致，`paletteFor` 内部 `coverOf` 会走兜底。）

---

### FB-05 [medium] 桌面端隐藏手机专属设置项漏了「状态栏歌词」两行：拨开关会弹「需要悬浮窗权限」且无从授权

- 位置：`app/js/app.js:4191-4200`（隐藏名单只有 4 个 rowId）、`app/index.html:466-475`（`data-set="sbLyric"` 与 `#rowSbTune`）、`app/js/app.js:5226-5237`（`sbLyric` 的失败回滚）、`desktop/bridge.js`（全文无 `showLyricOverlay`）
- 原因：
  - 1.3.0 第八条声称「桌面端隐藏手机专属设置项」，实现是 `isDesktop` + 4 个 rowId（`rowMediaSession/rowNotifyQuiet/rowTestNotify/rowPerm`）。判据本身正确（lead 已核实，我不重复）。
  - 但**「状态栏歌词」开关行（`index.html:466-470`）和「状态栏歌词样式」行（`471-475`，`#rowSbTune`）同样是 Android 专属**：`sbNative()` 要求 `RippleNative.showLyricOverlay`（`app.js:5541-5544`），`desktop/bridge.js` 整份文件都没有这个方法（它是 `LyricOverlay` 悬浮窗，需要 `SYSTEM_ALERT_WINDOW`）。
  - 后果链条（桌面端点这个开关）：`S().sbLyric=true` → `onSettingChange('sbLyric')` → 守卫 `!(window.RippleNative && canDrawOverlay && canDrawOverlay())`；桌面桥**有** `canDrawOverlay()` 且恒返回 `false` → 守卫成立 → 回滚 `sbLyric=false` + `toast('需要悬浮窗权限', ...)` + `requestOverlayPermission()`（桥里是空实现返回 false）。用户看到的是「需要悬浮窗权限」，但 Windows/Linux 上根本没有这个权限可以给。
  - 同一分组的 `#sbHint` 已经诚实显示「仅 APK 可用」（`app.js:5637-5639`），说明作者知道它不可用 —— 只是没把它加进隐藏名单。
- 可复现（桌面端）：我的 → 歌词分组 → 拨「状态栏歌词」→ 开关弹回、「需要悬浮窗权限」toast 出现 → 点「状态栏歌词样式」→ 面板能打开但里面所有控件对原生浮层无作用（`applySbOverlay` 因 `showLyricOverlay` 不存在直接 return，`#sbHint` 显示「仅 APK 可用」）。
- 影响：与 CHANGELOG 第八条的整改目标完全同类（「留着只会让人以为坏了」），属于**整改漏项**而非新问题；`#rowSbTune` 更糟 —— 它连提示都不弹，只是打开一个空转面板。
- 建议：把两行并进同一份名单（注意 `#rowSbTune` 在歌词分组里，不在通知分组，所以要按 id 收集，不能按分组隐藏）：

```js
// app.js:4192 的数组补两项
[
  'rowMediaSession', 'rowNotifyQuiet', 'rowTestNotify', 'rowPerm',
  'rowSbLyric',      // ← 需要先在 index.html:466 那行加 id="rowSbLyric"
  'rowSbTune',
].forEach((id) => { const row = document.getElementById(id); if (row) row.hidden = isDesktop; });
```
（`index.html:466` 那行现在没有 id，必须先加。另一个更省事的做法：给这两个元素加 `data-desktop-hide`，循环 `$$('[data-desktop-hide]')` —— 名单从 DOM 上读，以后再加不会又忘一处。）

---

### FB-06 [medium] 设置页 37 个可点击 `.set-row` 全是纯 `div`：没有 `tabindex` / `role`，键盘和读屏都进不去

- 位置：`app/index.html`（`class="set-row"` 共 37 处，全文 `role="button"` 为 **0** 处）；绑定点 `app/js/app.js:4595`(rowImport)、`4622`(rowSheet)、`4677`(plBack 除外)、`4798-4809`(遮罩/关闭)、`4806`(rowSbTune)、`4920`(acctRow)、`5032`(rowTestNotify)、`5033`(permVal)、`5034`(rowApiBase)、`5048`(rowApiTest)、`5049`(rowRefreshLike)、`5050`(rowLogout)、`5058`(rowClearHistory)、`5067`(rowReset)、`5111`(rowLog)、`5112`(rowAbout)、`5017-5022`(eqVal)
- 原因：1.2.3 的可访问性整改给列表行/卡片加了 `role="button" tabindex="0"`（`rowHTML`/`gridHTML`/`carouselHTML`/`plRowHTML`，`app.js:607-608,620-621,628-629,639-640`）并加了 Enter/Space 合成 click 的全局委派（`app.js:4471-4481`），**但那条委派的选择器只认 `.row/.gcard/.plrow/.c-card/[role=button]`**，`.set-row` 不在其中；`index.html` 里 37 个设置行的 DOM 也没有任何 `tabindex`。开关（`<button class="sw">`）和滑块（`<input range>`）本身可聚焦，所以「能 Tab 到的都是控件、点不动的都是行」——恰好把设置页一半的入口排除在无障碍树之外。
  - 脚本核对：`grep -c 'class="set-row"' app/index.html` = 37；`grep -c 'role="button"' app/index.html` = 0。
- 可复现（桌面端/外接键盘）：我的 → 连续按 Tab。焦点只在 `#themeSeg` 三按钮 → 各开关 → 各滑块 → 音质按钮之间跳；「从手机导入音乐」「从链接添加」「接口地址」「测试连接」「同步我喜欢」「退出网易云」「清空已导入」「清除播放记录」「恢复默认」「软件日志」「关于」全部无法到达（鼠标点才有效）。读屏同样读不出这些行是按钮。
- 影响：设置页是功能入口最密集的一页，其中 17 个是**只有行本身可点**的操作（没有子按钮），这些操作对键盘用户等于不存在。与 1.2.3 明确的可访问性主题直接相关，属于整改覆盖不全。
- 建议：两条一起做（只做一条会「能 Tab 但按 Enter 没反应」）：

```html
<!-- index.html：给可点击的设置行加语义 -->
<div class="set-row" id="rowImport" role="button" tabindex="0">
```
```js
// app.js:4475 的选择器补上设置行
if (!t.matches('[role="button"][tabindex], .row[tabindex], .gcard[tabindex], .plrow[tabindex], .c-card[tabindex], .set-row[tabindex]')) return;
```
（37 处手改容易漏，建议脚本化：把 `<div class="set-row" id="rowXxx">` 批量替换为带 `role/tabindex` 的形式，或改成 `<button class="set-row">` + CSS `text-align:left`。注意 `#acctRow` 在 `.acct` 卡片里、`#libCount`/`#plBack` 是另一种形态，需单独确认。）

---

### FB-07 [medium] `#np` 的手势没处理 `touchcancel`：系统打断后播放页残留 `translateY` 位移，`_cvActive` 也会卡住

- 位置：`app/js/app.js:6333-6397`（`#np` 只有 `touchstart`/`touchmove`/`touchend`）、对比 `app/js/app.js:2424-2427`（歌词区是**有** `touchcancel` 的）、`app/js/app.js:6371-6374`（写 inline transform）
- 原因：
  - 下滑关闭把手势位移写成 inline style：`np.style.transform = translateY(dy); np.style.transition='none'`（6372-6373），复位**只**发生在 `touchend`（6391-6392）。
  - 浏览器在「通知栏下拉、边缘返回手势、来电、系统手势接管、多指打断」时发的是 `touchcancel` 而**不是** `touchend`。`#np` 上没有 `touchcancel` 监听 → 位移残留，且 `dragging` 保持 `true`、`_cvActive/_cvArmed` 保持状态。
  - 同一份代码里歌词区（`box.addEventListener('touchcancel', ...)` 2424）和取色器（`pointercancel`）都处理了，说明这是**漏写**而非有意省。
- 可复现（真机）：播放页 → 从顶部往下拖一小段（不松手）→ 顶部下拉系统通知栏/触发边缘返回手势 → 回到 App。期望播放页回位。实际：播放页停在半滑出位置（`translateY(Npx)`），要再点/再滑一次才复位（`touchend` 588-592 才会清）。
- 影响：视觉上像「播放页卡住了」；若 `_cvActive` 卡住，下一次竖向滑动会被当成横向拖动封面（6370 优先分支），出现「滑动不跟手」的错觉。属于偶发但每次都能被用户看到的状态污染。
- 建议：抽一个复位函数给三个入口共用：

```js
const resetNpGesture = () => {
  dragging = false; _cvActive = false; _cvArmed = false; onCoverStart = false; fromTop = false;
  np.style.transition = ''; np.style.transform = '';
};
np.addEventListener('touchcancel', resetNpGesture, { passive: true });
// 顺便：touchend 里也是同一段（6391-6392），改成调它，减少下一次漂移
```

---

### FB-08 [medium] 封面横滑切歌的 230ms 延迟没有序号守卫：连滑两次会连切两首，且第一次的复位覆盖第二次拖动

- 位置：`app/js/app.js:6308-6331`（`_cvEnd` 的 commit 分支）、`app/js/app.js:6383-6388`（`touchend` 调 `_cvEnd`）
- 原因：
  ```js
  if (commit) {
    _cv.style.transform = ...; _cvPeekAt(0, 1);
    setTimeout(() => {                       // ← 230ms 后才真正切歌 + 复位
      try { _cvSign === 1 ? Player.next() : Player.prev(); } catch (e) {}
      _cv.style.transition = 'none';
      if (_cvPeek) _cvPeek.style.transition = 'none';
      _cv.style.transform = '';              // ← 无条件复位
      _cvPeekAt(_cvSign * gap, 0);
      void _cv.offsetWidth;
    }, 230);
  }
  ```
  两次快速滑动（都超过 30% 阈值）会排两个 `setTimeout`：第一个在 T+230 切下一首并复位；第二个在 T+~300 再切一首（用户只滑了两次封面，但 `Player.next()` 被调用两次，中间那次 `_cvBegin` 设置的 `_cvSign`/`_cvW` 也会被第一个回调读到 —— `_cvSign` 是共享变量，不是每次手势的快照）。表现为「一次连滑直接跳过 2 首」，且第二次拖动中的 transform 被第一次的回调清掉（封面瞬间弹回）。
  - 参考同一文件里其它异步路径的写法：`_resolveSeq`（`app.js:1680-1690`）、`_plSeq`、`_restoreSeq` 都做了序号守卫，只有这里没有。
- 可复现（真机/桌面触屏）：播放页快速左右各滑一次（中间不停顿）；观察跳过的曲目数与封面动画是否被打断。或按住封面横滑过阈值松手后立刻再滑一次。
- 影响：连滑是「我要跳过好几首」的自然操作，恰好在这里被放大成双倍跳歌；曲目可能已经换了但封面/歌名还是上一首（第二次 `_cvBegin` 拿到的 `_cvNeighbor` 基于 `Player.index`，若第一首还没真正 next 就已算好预览图 → 预览图与最终播放的歌不一致）。
- 建议：给手势加序号，并让复位只在「还是这次手势」时才做：

```js
let _cvSeq = 0;
function _cvEnd(commit) {
  const my = ++_cvSeq;
  ...
  if (commit) {
    const sign = _cvSign, w0 = _cvW;          // 快照，别在回调里读共享变量
    setTimeout(() => {
      if (my !== _cvSeq) return;              // 已被新手势接管：这次结果作废
      try { sign === 1 ? Player.next() : Player.prev(); } catch (e) {}
      _cv.style.transition = 'none';
      if (_cvPeek) _cvPeek.style.transition = 'none';
      _cv.style.transform = '';
      _cvPeekAt(sign * (w0 + 14), 0);
      void _cv.offsetWidth;
    }, 230);
  }
}
```

---

### FB-09 [medium] 睡眠定时的副标题与真实状态长期矛盾：`#sleepHint` 只有一个写入点，重启/到点都不更新

- 位置：`app/index.html:560`（`<span id="sleepHint">关闭</span>`）、`app/js/app.js:5027-5031`（唯一写入点）、`app/js/app.js:4209`（`syncSettingsUI` 只写 `#sleepVal`）、`app/js/player.js:899-930`（`restoreSleep` 会改 `sleepMin`）
- 原因：
  - 「睡眠定时」这一行有两个显示位：主值 `#sleepVal`（`app.js:4209`，`syncSettingsUI` 每次刷新）和副标题 `#sleepHint`。**`#sleepHint` 只在 `cycleSetting` 的 `after()` 里写一次**（5030）；`syncSettingsUI`、`restoreSleep`、定时到点（`player.js:918-925` 把 `sleepMin` 置 0）都不碰它。
  - 于是两条路径都会出现自相矛盾：① 带定时杀进程再打开 → `restoreSleep` 把 `sleepMin` 改成剩余分钟（player.js:917）、`syncSettingsUI` 让主值显示「42 分钟 ›」，而副标题永远停在 HTML 初始的「关闭」；② 定时到点自动暂停（`sleepMin`→0）→ 主值回到「关闭 ›」，副标题仍写「60 分钟后暂停」。
  - 对照 `#sleepVal` 的注释（`app.js:5026`「README 写的是 15/30/60/90，实际只有到 60，这里补齐」），作者知道这一行的两处文案要一起维护，但只维护了一处。
- 可复现：设置睡眠定时 15 分钟 → 杀掉 App → 重开 → 我的 → 播放。「睡眠定时」主值显示剩余分钟，副标题仍写「关闭」。（或等到点触发后回来看，副标题仍写「N 分钟后暂停」。）
- 影响：同一个设置行同时声称「开着」和「关着」，用户无法判断定时到底有没有生效；这类矛盾比单纯没显示更伤（用户会去重设一遍，把定时改成从当前重新计时）。
- 建议：把这一行的文案收进 `syncSettingsUI`（和 `#sleepVal` 同一个地方写，两处不可能漂移）：

```js
// syncSettingsUI 内，4209 那两行旁边
$('#sleepVal').textContent = (s.sleepMin ? s.sleepMin + ' 分钟 ›' : '关闭 ›');
const sh = $('#sleepHint'); if (sh) sh.textContent = s.sleepMin ? s.sleepMin + ' 分钟后暂停' : '关闭';
// 然后删掉 app.js:5030 那次重复写入
```

---

### FB-10 [low] 取色器二维区每次 `pointerdown` 都往元素上挂一对 `pointermove/up`：`setPointerCapture` 抛错且指针移出时就永久累积

- 位置：`app/js/app.js:5960-5987`（`#pickSV`）、`5996-6008`（`#pickHue` 同构）
- 原因：`pointerdown` 里 `addEventListener('pointermove'|'pointerup'|'pointercancel', ...)`，只在 `up` 里移除。注释自己承认 `setPointerCapture` 会抛（「在部分环境（含合成事件）会抛」）。一旦 capture 失败、且用户在元素外松手，`pointerup` 不会派发到这个元素 → 三个监听器永久留在 `#pickSV` 上；下次按下再挂一组。同一会话里反复调色，`move` 处理器线性增长（每次 move 都跑 N 遍 `pick`）。`#pickSV` 本身不是每次重建（`renderPicker` 换的是 `#pickBody` 的 innerHTML，`#pickSV` 会随之换新 —— 只有「取色器开着时反复操作、且从未成功松手一次」才会累积，所以定 low）。
- 可复现（桌面端）：打开任意取色器 → 在色域区按下并**拖到元素外的窗口边缘**松手 → 再按一次 → 观察（需 DevTools 的 Event Listeners 面板，或无 DevTools 时观察拖动跟随出现重影/迟钝）。
- 影响：取色器拖动逐渐变钝（同一次 move 触发多次重绘），只在异常手势组合下出现。
- 建议：用 pointer capture 的 `lostpointercapture` 兜底清理，或改成挂在 `window` 上、`once` 语义：

```js
const pick = (e) => { ... };
const onMove = (ev) => pick(ev);
const onUp = () => {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
};
sv.addEventListener('pointerdown', (e) => {
  pick(e);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
});
```

---

### FB-11 [low] `renderSbTune` 把 `sbColor`/`sbFillColor` 裸插进 `style` 属性与 `<code>`：localStorage 被污染时可注入属性

- 位置：`app/js/app.js:5694-5754`（模板）、`app/js/app.js:5765-5774`；值来源 `app/js/store.js:120-145`（`sbColor` 没有格式校验，`typeof def === 'string'` 就直接收）
- 原因：`SB_COLORS` 之外的每一处插值都没走 `esc()`：
  ```js
  `<button data-hex="${hex}" class="..." style="--c:${hex}">`      // hex 来自常量，安全
  `style="--c:${s.sbColor || '#FFFFFF'}"`                          // ← 未转义
  `<code id="sbColorHex">${(s.sbColor || '#FFFFFF').toUpperCase()}</code>`  // ← 未转义
  `style="--c:${s.sbFillColor || '#7DE3D0'}"`                       // ← 未转义
  ```
  `coerceSettings`（`store.js:186-204`）对字符串项只做 `typeof v === 'string'` 检查，不校验格式；`sbX/sbY` 有数值钳制、`sbSize/sbAlpha` 有区间，唯独两个颜色串没有。若 localStorage 被写入 `x" onmouseover="..."` 这类值，`renderSbTune`（打开面板时调用）就会把它拼进属性位置。
  **可达性说明**：网络侧到不了这里 —— `sbColor` 的写入点只有 `SB_COLORS` 常量（5808）和自绘取色器产出的 `#RRGGBB`（6038）。所以这是「本地数据污染注入面」，与 `store.js` 注释里列出的威胁模型（手工改、老版本遗留）同级，**不是网银云接口可控的 XSS**。
- 可复现：DevTools 执行 `Store.state.settings.sbColor='x" style="background:red'; Store.save()` → 打开状态栏歌词样式面板 → 颜色块样式被注入。
- 影响：同源脚本本来就能做更多事，实际风险低；但这类「唯一没走 `esc()` 的字符串」正是 F-17/H-14 那一轮清理的主题，留一处会让下一轮再查一遍。
- 建议：颜色串统一过格式白名单 + `esc()`：

```js
const safeHex = (v, dflt) => /^#[0-9a-f]{6}$/i.test(String(v || '')) ? v : dflt;
// 模板里
style="--c:${safeHex(s.sbColor, '#FFFFFF')}"
<code id="sbColorHex">${esc(safeHex(s.sbColor, '#FFFFFF').toUpperCase())}</code>
```
（更省事的做法：在 `store.js` 的 `coerceSettings` 里给 `sbColor`/`sbFillColor` 加一条 `^#[0-9a-fA-F]{6}$` 校验，坏值回落默认 —— 一处收口，所有消费点都安全。）

---

### FB-12 [info] 死代码与过期注释（本段内）

- 位置与证据：
  1. **`mediaNative()` 是死函数**：`app/js/app.js:6072-6075` 只有定义。`grep -rn 'mediaNative' .` 全仓只有 3 份 app.js 副本里的定义行（源码 / `android/.../assets/www` / `desktop/dist`），**没有任何调用**，也没有 `window['media'+'Native']` 这类动态拼接（我按 `media[` / 字符串拼接口径都搜过）。同文件里的 `pushMediaState`(6079) 用的是自己的 `typeof N.mediaState === 'function'` 判断，所以那个函数完全冗余。
  2. **`App._vp` 只写不读**：`app.js:3323` 写入 `{w,h,dpr}`，全仓 `grep '_vp'` 只有这一处写入、零处读取。`__rippleViewport` 的注释（3318-3319）说「留着可以让以后按物理像素选画质时少改一处桥」—— 属于有意预留，但括号里的 `dpr` 目前没有任何消费者，与「别留死代码」的取向冲突（1.2.3 就以「前端零调用就删」为由删过三个桥方法）。
  3. **`winInfoText()` 的档位文案过期**：`app.js:6597-6599` 输出 `railW > 0 ? '竖排导航' : '底部导航'`。1.3.0 已经把宽屏的「竖排胶囊」换成了左侧可折叠导航栏（CHANGELOG 1.3.0 第三节），这里仍叫「竖排导航」。这行字是给用户排障用的（`3298-3311` 的长注释强调它要「按 CSS 算出来的最终值，不许重写判据」），文案错了会让排障者以为还是旧形态。
- 可复现：桌面端 → 我的 → 软件日志 → 首行显示「视口 … · 竖排导航 · 内容上限 1240px」。
- 建议：删 6072-6075；`_vp` 要么用起来要么删（若要留，注释里写明「当前无消费者」）；6598 改成 `railW > 0 ? '左侧导航' : '底部导航'`。

---

## 已检查且干净的方面

1. **id/事件委派一致性**：脚本比对 `app.js` 全部 202 处 id 引用（`$('#x')`/`$$('#x')`/`getElementById`/`querySelector('#x')`）对 `index.html` 220 个静态 id + JS 动态生成的 id，**只有 `gridView`/`listView` 两个不存在**，而它们在 `app.js:956/963` 都有判空且注释写明「兼容旧缓存页面」—— 是有意保留的向后兼容，不是 bug。
2. **`[data-set]` 三处一致性**：`index.html` 的 16 个 `data-set` 键全部存在于 `store.js` 的 `DEFAULTS`（脚本比对，0 缺失）；`applyVars`/`onSettingChange` 覆盖除 `dynamicColor`（见 FB-04）与 `inAppToast`（`toast()` 直接读，无需分支）外的全部。
3. **滑块 min/max 与 `NUM_RANGE` 钳制**：`glassBlur 0~40`、`lyricSize 11~19`、`volume 0~1` 与钳制区间**逐值相同**；`animSpeed`(0.5~1.6 vs 0.4~2.5)、`speed`(0.75~1.5 vs 0.5~2)、`lyricOffset`(-2~2 vs -10~10) 是**钳制区间宽于 UI**（即 UI 是子集，不会出现「UI 能选到、存盘被砍」的丢值），方向正确，不报。
4. **面板开关成对**：`openQueue/closeQueue`、`openComments/closeComments`、`openEQ/closeEQ`、`openOptSheet/closeOptSheet`、`openSbTune/closeSbTune`、`openColorPicker/closeColorPicker` 全部同时管「遮罩 `.on` + 面板 `.on`」；遮罩点击、关闭按钮、`.grab` 下拉（Pointer Events，含 `pointercancel` 与 `setPointerCapture`）、返回键、Esc 五条关闭路径齐全（Esc 的输入框问题见 FB-02）。
5. **竞态守卫**：`_plSeq`（歌单详情，含失败不清空 `App._plCurrent` 的 H-1 修复与缓存 refill 的二次校验）、`_searchSeq`/`_searchSession`（搜索分页，含「换词清空会话」与 stale 结果丢弃）、`_resolveSeq`（在线解析，避免 A/B 乱序）、`_roamBusy`/`_heartBusy`（续队列互斥）、`_restoreSeq`+`_restoring`+`_restorePending`（冷启动恢复与用户接管，`applyPos` 还额外闭包捕获了元素）—— 这些都是真实现且注释与代码一致。
6. **innerHTML 注入**：本段所有来自网易云/用户的数据都过 `esc()` 或 `safeCover()`（评论 `esc(c.user)/esc(c.content)`、头像 `safeCover(c.avatar)`、`e.message` 也 esc、队列/行/卡片 id 全 esc；`safeCoverUrl` 只放行 http/https/相对/`data:image`）。唯一漏的是本地设置串 `sbColor`（FB-11，非网络可达）。
7. **桌面端判据**：`app.js:4191` 用 `RippleNative.platform === 'desktop'` 而非能力探测（这条与 lead 的核实一致，我没有重复推翻）；`desktop/bridge.js:103` 确实提供该字段，Android 侧无此字段 → `undefined` 不隐藏。
8. **1.3.0 三处整改真落地**（按 lead 给的位置复核过一次，不重复报）：`inAppToast: true`（`store.js:37`，注释含日期与理由）、歌词第三行居中、收起态 logo 居中。
9. **Toast 通道**：`inAppToast` 的入口短路正确豁免 `warn`/`check`（`app.js:6684`），去重键含 type（L-15）、栈上限 3 条、底部通道单条且与 dock 提示的 2500ms 窗口与 `_exitHintAt` 判定一致。
10. **`modal()` 状态机**：`_modalStack` 入栈/出栈、`closed` 幂等、`blur()` 先于 `remove()`（L-19）、焦点还原、`role=dialog`/`aria-modal`/`aria-labelledby`、Tab 焦点陷阱、点遮罩关闭、`data-ok`/`data-cancel` 双按钮 —— 全齐。
11. **进度记忆**：`rememberProgress` 的 `_restorePending` 闸门 + `PROGRESS_EVERY=12000` + `saveProgress` 只写 4 字段 + `dt<40` 过滤挂起，与注释一致；`App._seeking` 在拖动期间短路 `updateTimes` 的进度写入（含 `_lastPct` 同步）也正确。
12. **HSV 取色换算**：实测 `#FFFFFF/#7DE3D0/#000000/#FF0000/#808080/#123456/#B3A2FF` 七色 `hexToHsv → hsvToHex` 往返**全部等值**，没有精度丢色。
13. **面板叠层 CSS**：`#pickMask:88 / #pickSheet:89` 高于通用 `80/81`，`html:has(...)` 的玻璃降级规则覆盖了所有 4 层组合 —— 取色器确实能盖在状态栏歌词面板之上。

## 未能验证的部分

1. **运行时行为无法真跑**：本机无 jsdom、无 Chrome/WebView 可用实例（`require('jsdom')` 失败），因此 FB-01/02/04/07/08 的「点击/按键/手势」结论均由「DOM 结构 + 委派宿主 + 事件冒泡路径」静态推导，**没有真实事件回放证据**。其中 FB-01 的 DOM 兄弟关系我用标签栈脚本验证过、并 grep 确认无第三处 `[data-hot]` 处理器，置信度最高；FB-07/08 依赖真机触摸时的 `touchcancel` 时序与滑动速度，属「代码路径确凿、触发频率未知」。
2. **`#np` 手势与 `--dur-ani` 的时序耦合**：`_cvEnd` 的 230ms 是硬编码，而 `--dur-ani` 会被「动画速度」设置缩放（`app.js:395`，`Math.min(0.3, 0.3/k)`）。速度调到 0.5× 时 CSS 过渡变成 0.3s（封顶），JS 仍按 230ms 复位 —— 两者是否错位（复位早于过渡结束导致跳帧）需要实际测量帧时间，我只确认了数值上 230ms < 300ms 会存在重叠，未验证视觉后果。
3. **`#rowTestNotify`/`#permVal`/`requestPerm` 的原生契约**：`requestNotifyPermission`、`notifyGranted`、`notify(...)` 的 Java 实现属 AND 段审查范围，我只按桥签名存在性判断（`typeof === 'function'` 守卫都在），未核对 Java 侧行为是否与前端假设一致。
4. **桌面端 `mediaProgress` 缺失的每帧异常开销**：lead 已确认「有 `mediaState` 守卫 + try/catch → 不崩，仅每秒一次异常」。我复核了 `app.js:6079-6110` 的守卫顺序确实如此（`typeof N.mediaState === 'function'` 在 6081，`mediaProgress` 在 6098 且包在 try 里），同意归 low 且不单独立条 —— 唯一补充是：桌面端 `mediaState` 返回 `false` 而未定义 `mediaProgress`，意味着**每首歌第一次 push 会直接走 6103 的 `mediaState` 占位实现并 `Log.add('MEDIA', ...)` 一次**，切歌频繁时日志会被这条占位调用刷（`Log` 有容量上限，属噪音不属故障）。
5. **`#pickHue` 的 `pointerup` 缺失移除**（FB-10 同构第二处）：结构完全复制，我按代码同构认定同样泄漏，未单独构造复现。
