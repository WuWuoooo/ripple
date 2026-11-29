# Ripple 1.3.3 前端代码审查（草稿）

- **审查对象**：`/sdcard/DSHBox/ripple` 的 `app/` 源目录（`version.json` = 1.3.3 / 133，工作区相对 tag `v1.3.2` 有未提交改动，本次审查的就是这批 1.3.3 改动）
- **范围**：`app/js/*.js`（app.js 8137 行、store.js 903、player.js、netease.js、lyricfill.js、lrc.js、perf.js、log.js、qrcode.js、version.js）、`app/css/*.css`、`app/index.html`、`app/sw.js`
- **只读**：未改动任何源码。`android/app/src/main/assets/www/` 为打包副本，按要求未重复审查；原生 Java 层仅用于核对桥接契约，不作为审查对象。
- **重点**：状态栏歌词链路（`pushSbProgress` / `setLyricTiming` / `setLyricProgress` / `sbFill` / `sbColor` / `sbBg` / 深色反色开关 / `store.js` 默认值迁移）。
- **结论**：发现 **11 条**问题（2 high、5 medium、4 low）。**最严重的是「深色主题反色开关在状态栏浮层上不生效」和「总开关关掉后状态栏浮层仍在染色」** —— 都属于用户报的「开关关不掉 / 反色没反应」这一类，且都能指到具体行。

---

## 1. 高优先级（high）

### H-01 [high] 切换主题时状态栏浮层颜色不重算：`sbInvert` / `sbFillInvert` 反色开关在切主题后完全不生效

- **位置**：
  - `app/js/app.js:248-274` `applyTheme()` —— 只调了 `refreshSystemBars()` 和 `applyKaraokeSwitches()`（第 266 行），**没有调 `applySbOverlay()` / `syncSbOverlay()`**。
  - `app/js/app.js:6354-6356` —— 浮层是否反色是在 `applySbOverlay()` 里按 `resolvedTheme() === 'dark'` 现算的：
    ```js
    const darkNow = resolvedTheme() === 'dark';
    const pushColor = (darkNow && s.sbInvert) ? invertHex(s.sbColor || '#FFFFFF') : (s.sbColor || '#FFFFFF');
    let pushFill = (darkNow && s.sbFillInvert) ? invertHex(s.sbFillColor || '#b3a2ff') : (s.sbFillColor || '#b3a2ff');
    ```
  - 三条主题切换入口都只走 `applyTheme()`：`app.js:4964-4968`（顶栏/侧栏 `cycleTheme`）、`app.js:5684-5690`（设置页 `#themeSeg`）、`app.js:219-224` + `app.js:5950-5960`（系统主题变化 / 回前台）。
  - 唯一会调 `syncSbOverlay()` 的通用入口是 `syncSettingsUI()`（`app.js:4767`），而主题切换路径不经过它。

- **问题描述**：`applyTheme()` 第 262-265 行的注释明确写了「主题切了要重算染色颜色……以前这里没调，于是切换主题后染色颜色不变，用户勾了反色也看不到效果」—— 但它只补了**网页歌词染色**（`applyKaraokeSwitches`），把**状态栏浮层**漏掉了。浮层的反色在 `applySbOverlay()` 里算，签名 `sig`（`app.js:6384-6385`）虽然包含 `pushColor`/`pushFill`，但主题切换根本不会触发这个函数，所以跨桥不发生，浮层继续用上一个主题算出的颜色。这正是用户报的「深色模式反色开关点了没反应」。而且 `applyTheme()` 里 `applyKaraokeSwitches()` 修的就是同类问题，说明作者知道这个模式，只是漏了一处。

- **可复现步骤**：
  1. 设置 → 界面 → 主题选「浅色」。
  2. 打开状态栏歌词（`sbLyric=true`），在浮层调整面板的取色器里打开「深色模式自动反色」，选一个文字色（如纯白 #FFFFFF）。
  3. 切到「深色」主题。
  4. 现象：网页歌词染色按预期反色了，但状态栏浮层的文字仍是白色（`sbInvert` 本应在深色主题下反成黑色）。只有再去动一下任意设置（触发 `syncSettingsUI()`）或重启 App，浮层才反色。

- **修改建议**：在 `applyTheme()`（`:266` 附近）里、`applyKaraokeSwitches()` 之后补一行 `syncSbOverlay()`（它会按当前主题重算 `pushColor`/`pushFill` 并靠 `sig` 幂等决定是否跨桥）；或在三处主题切换入口统一调用。不要直接调 `applySbOverlay()` 而不判断 `sbLyric` 开关，否则会把已关闭的浮层重新拉起来 —— 用现成的 `syncSbOverlay()`（`app.js:6611`）即可。

### H-02 [high] 总开关「卡拉OK染色」关掉后，状态栏浮层仍继续显示染色（sig 不含该开关，关闭瞬间不重推）

- **位置**：
  - `app/js/app.js:6036-6041` `onSettingChange()` 里 `karaokeLyric` 分支：只调 `applyKaraokeSwitches()` / `syncKaraokeColorRow()` / `renderNPOpt()` / `syncLyric(true)`，**没有调 `applySbOverlay()` 或 `syncSbOverlay()`**。
  - `app/js/app.js:6479-6491` `pushSbProgress()` 里虽然已经用 `!S().karaokeLyric` 挡住了后续进度推送。
  - `app/js/app.js:6384-6385` 浮层跨桥签名 `sig = [locked, pushColor, sbSize, sbAlpha, sbX, sbY, sbBold, sbShadow, sbFill, pushFill].join('|')` —— **不含 `karaokeLyric`**。

- **问题描述**：代码注释（`:6474-6477`）写「以前只判断 sbFill，1.3.3 新增的总开关对状态栏浮层无效……用户把卡拉OK染色关掉之后状态栏那条依然在染，看着像开关坏了」。这次修复**只堵住了新进度的推送**（`:6479` 直接 return），但没处理**已经画在浮层上的那一帧**：关闭总开关时，`sig` 因为不含 `karaokeLyric` 而不变化，`applySbOverlay()` 不会被触发，原生侧 `fillProgress` 仍为 true、`progress` 停在关闭那一刻（通常是 0.3~0.9），浮层继续显示一半染色的旧状态。用户关掉总开关，网页三行歌词染色消失，状态栏那条却定格在半染色 —— 仍然是「关不掉」的观感。

- **可复现步骤**：
  1. 开启状态栏歌词 + 跟随进度填充 + 卡拉OK染色，播放一首有歌词的歌。
  2. 播放到某句中段，进入设置关掉「卡拉OK染色」总开关。
  3. 现象：播放页展开/收起歌词的染色立刻消失，状态栏浮层仍保持关闭那一刻的染色（且不再变化），直到换句/切歌或手动重开浮层才恢复纯色。

- **修改建议**：在 `onSettingChange()` 的 `k==='karaokeLyric'` 分支（`:6036-6041`）里补调 `syncSbOverlay()`；并把 `karaokeLyric` 纳入 `applySbOverlay()` 的 `sig`（`:6384`）与传给原生的 `fill` 参数（`:6394` 改为 `String(!!(s.sbFill && s.karaokeLyric))`），这样关闭总开关会立即触发一次跨桥、把浮层清成纯色。

---

## 2. 中优先级（medium）

### M-01 [medium] 填充色亮度兜底把 `sbFillInvert` 反色结果覆盖掉：默认紫色在深色主题下开反色等于没开

- **位置**：`app/js/app.js:6356`（先反色）、`:6378-6383`（亮度兜底）：
  ```js
  let pushFill = (darkNow && s.sbFillInvert) ? invertHex(s.sbFillColor || '#b3a2ff') : (s.sbFillColor || '#b3a2ff');
  ...
  const fillLum = hexLuminance(pushFill);
  if (fillLum < 0.12) { ...; pushFill = DEFAULTS_SB_FILL; }   // DEFAULTS_SB_FILL = '#b3a2ff'
  ```
  常量定义在 `app/js/app.js:26`。

- **问题描述**：默认填充色 `#b3a2ff` 的反色是 `#4C5D00`（实测相对亮度 **0.0937**），低于兜底阈值 **0.12**，于是 `pushFill` 被立刻改回 `#b3a2ff`。结果：深色主题下打开 `sbFillInvert`，推给浮层的颜色和没开一模一样 —— 这个开关对默认色**永远无效**。这不是边界情况：默认值就是这个紫，反色必然被兜底吃掉。兜底逻辑的本意（挡住纯黑 `#000000`）没错，但它误伤了反色后的合法暗紫，属于「修一个 bug 引入另一个」。与 H-02 一样命中用户报的「反色开关不生效」。

- **可复现步骤**：
  1. 浅色主题，填充色保持默认紫，打开状态栏歌词 + 跟随进度填充。
  2. 在填充色取色器里打开「深色模式自动反色」，确认保存。
  3. 切到深色主题（注意：因 H-01，还需再动一下任意设置才会真正重推浮层）。
  4. 现象：日志里 `overlay apply` 前后推的 `fillColor` 都是 `#b3a2ff`（可直接看 `app.js:6398` 的日志及原生 `reportTiming()` 的 `fillColor`），反色没有发生。

- **修改建议**：把亮度兜底从「对最终 `pushFill` 无差别判断」改成「只对用户主动选的**原色**判断，且在反色之前做」：先对 `s.sbFillColor` 做 `hexLuminance < 0.12` 判断并决定要不要回退到默认色，再应用反色；或者把反色后的颜色豁免出兜底（例如记录 `inverted` 标志，反色结果不走亮度兜底）。阈值本身也建议重新标定 —— 0.12 会把一批深色但有分辨力的颜色一律误杀。

### M-02 [medium] 用户自选的暗色填充色被静默替换成紫色，且与 store v5 迁移「尊重用户选择」的口径冲突

- **位置**：`app/js/app.js:6378-6383`（运行时兜底）；`app/js/store.js:313-317` + `tests/store-migrate.test.js:334-339`（schema≥5 时明确要求**尊重**用户存的 `#000000`）。

- **问题描述**：`applySbOverlay()` 对任何亮度 < 0.12 的 `pushFill` 一律换成 `#b3a2ff`。而 `SB_COLORS` 预设里就有纯黑 `#000000`（`app.js:6665`），取色器也能选任意暗色。用户选了黑色，面板里显示黑色（`renderSbTune` 用 `s.sbFillColor`），浮层却是紫色 —— 纯粹的「设置不生效」。更矛盾的是 `store.js` 的 v5 迁移和对应测试专门保证了「schema=5 的用户存了 `#000000` 要原样保留」，内存里尊重了，推给浮层时又覆盖掉，两套逻辑口径直接打架，排查时极易误判为迁移失效。

- **可复现步骤**：
  1. 浮层调整面板 → 填充色 → 选预设「黑」`#000000`（或取色器选任意很暗的颜色）。
  2. 面板 hex 显示 `#000000`，但浮层填充是紫色 `#b3a2ff`。
  3. 对照 `tests/store-migrate.test.js:334-339`：schema=5 的 `#000000` 被测试断言为「必须保留」，运行时却把它换了。

- **修改建议**：与 M-01 一起改：亮度兜底只针对「迁移没有清理干净的历史坏值」或仅在 `sbFillColor` 是明确已知的旧值（`#000000`/`#7DE3D0`）时触发，不要把用户当前主动选的颜色一并覆盖；或者至少在兜底时给用户一条日志/toast 说明「该颜色太暗已临时替换为紫色」，避免静默改值。

### M-03 [medium] 后台从通知栏暂停时，`playing=false` 不会推给浮层，填充进度继续外推到满格

- **位置**：
  - `app/js/app.js:2200-2227` `Player.on('state')` 回调：只调 `reportPlaying()` / `pushMediaState()` / `rememberProgress()` 等，**没有 `pushSbProgress()`**。
  - `app/js/app.js:6536-6540`：`playing` 状态是 `sig` 的一部分，只有 `pushSbProgress()` 被调用才会推给原生 `setLyricTiming(..., playing)`。
  - 前台靠每秒 ticker（`app.js:168-177` 第 175 行）兜底；后台 ticker 被 `clearInterval`（`app.js:186-189`），`Player._loop()` 在 `!playing` 时也停止 `emit('time')`（`player.js:842-843`）。

- **问题描述**：暂停事件的回调链不通往 `pushSbProgress()`。前台最多延迟 1 秒（ticker）推 `playing=false`，但切到后台后 ticker 停摆、time 事件也不再发，此时从系统通知栏暂停，`playing=false` **永远推不到原生**。原生 `setTiming` 的 `timingPlaying` 保持 true，继续按 `lineDur` 外推（原生 `LyricOverlay.pushFrame` 的 `!timingPlaying` 冻结分支进不去），进度一路涨到 1 —— 用户暂停后回头看状态栏，歌词填充已经染满，与播放状态不一致。

- **可复现步骤**：
  1. 开启状态栏歌词 + 进度填充，播放并把 App 切到后台。
  2. 从通知栏点「暂停」。
  3. 现象：状态栏浮层的填充仍缓慢推进到满格，且不停止（原生没有收到 `playing=false`）。回到前台约 1 秒后才被 ticker 纠正。

- **修改建议**：在 `Player.on('state')` 回调（`app.js:2200-2227`）里显式调一次 `pushSbProgress()`；由于 `sig` 去重可能吞掉同值推送，建议给 `pushSbProgress` 加一个 `force` 参数（或单独清一次 `_sbTimingSig`）以确保暂停状态必定下推。切到后台前若能主动推一次 `playing=false` 更稳妥。

### M-04 [medium] v1→v2 迁移无条件把用户主动关闭的 `sbFill` 重新打开

- **位置**：`app/js/store.js:228-232`：
  ```js
  if (fromVersion < 2) {
    if (saved.sbFill === false || saved.sbFill === undefined) {
      out.sbFill = true;
    }
  }
  ```

- **问题描述**：注释（`:221-227`）已承认「无法区分『用户没碰过』和『用户主动关掉了』」，选择「升级这一次强制打开」。代价就是：在 1.3.2（`sbFill` 默认 false）主动关掉填充的老用户，升级 1.3.3 后第一次启动会被偷偷打开 —— 用户确实遇到「我明明关了，怎么又开了」。版本号保证只发生一次，但这是一次**真实的用户设置被覆盖**，且与「迁移只改旧默认值、尊重用户选择」的原则（v2→v3/v4→v5 都遵守了）不一致：只有 v1→v2 破了例。

- **可复现步骤**：
  1. 用 1.3.2（schema=1，`sbFill=false`）存档，用户手动确认 `sbFill` 为关闭状态。
  2. 升级到 1.3.3 并启动。
  3. 现象：`Store.load()` 后 `settings.sbFill` 变成 `true`（`tests/store-migrate.test.js:74-89` 正是把这个行为钉成了期望）。

- **修改建议**：腾出一条独立标记（如 `sbFillUserSet`）区分「用户改过」与「未碰过」，迁移时只补后者；若不想加字段，至少在迁移后弹一次说明「新版默认开启歌词填充，如不需要可在设置里关闭」，而不是静默覆盖。修改时同步更新 `tests/store-migrate.test.js:74-89` 的期望。

### M-05 [medium] `Store.set()` 的 rAF 合帧写入：首帧排队后立即锁屏，这一批设置会延迟到回前台才落盘（进程被杀则丢失）

- **位置**：`app/js/store.js:534-543`：
  ```js
  set(key, val) {
    this.state.settings[key] = val;
    if (this._saveRaf) return;
    const run = () => { this._saveRaf = 0; this.save(); };
    const hidden = ... document.hidden ...;
    this._saveRaf = (!hidden && typeof requestAnimationFrame === 'function')
      ? requestAnimationFrame(run) : setTimeout(run, 0);
  }
  ```

- **问题描述**：`hidden` 只在**第一次** `set` 时判断一次，后续 `set` 遇到 `_saveRaf` 非空就直接 `return`。如果第一批 `set` 排进了 `requestAnimationFrame`，用户随即锁屏（WebView 暂停 rAF），回调不会执行；此时若还有新的设置变更（即便当时 `document.hidden` 已为 true），也因为 `_saveRaf` 未清零而被跳过。注释（`:525-532`）声称「页面隐藏时退回 setTimeout（至少一定会执行）」，实际上这条兜底对「已排队的 rAF 批次」无效 —— 写入要等到回前台 rAF 恢复才发生。睡眠定时这种「设完立刻锁屏」的典型场景若在此期间进程被回收，设置就丢了。

- **可复现步骤**：
  1. 在设置里连续改动一个值（触发 `Store.set`，rAF 排队）。
  2. 在下一帧到来前（约 16ms 内，可用自动化或弱机型放大窗口）立刻锁屏 / 切后台。
  3. 现象：这批变更没有即时落盘；`localStorage` 仍是旧值，直到回到前台才写入。若中途被系统杀进程则永久丢失。

- **修改建议**：在 `visibilitychange` 变 hidden 时检查 `_saveRaf`，若有则 `cancelAnimationFrame(_saveRaf)` 并改用 `setTimeout(run,0)` 立即补写；或让 `set()` 每次都根据最新 `document.hidden` 重新选择调度方式，检测到从 rAF 切 setTimeout 时主动 flush 上一批。

---

## 3. 低优先级（low）

### L-01 [low] 状态栏填充诊断盲区：所有调用都因「浮层未就绪」被挡时，`reportSbDiag()` 永远不打日志

- **位置**：`app/js/app.js:6588` `if (!_sbDiag.skip && !_sbDiag.dedup && !_sbDiag.send) return;`；计数在 `:6469-6472`（`enter` / `noBridge` / `notReady`），但清空在 `:6606-6607`。

- **问题描述**：`pushSbProgress()` 被挡在「无桥 / 未就绪」时只涨 `noBridge`/`notReady`，不涨 `skip`/`dedup`/`send`。而 `reportSbDiag()` 只看后三者，全 0 就直接 return。于是「浮层开着但 `_sbNativeReady=false`、进度一次都没推」这种最需要诊断的故障，日志里一条 `fill diag` 都没有 —— 与这个函数「让每个环节的计数都能被看到」的设计目的（`:6566-6572`）相悖，也会误导排查方向。

- **可复现步骤**：权限未授权导致 `showLyricOverlay` 抛错（`:6399-6400`，`_sbNativeReady` 保持 false），但 `sbLyric=true`；播放 8 秒以上。现象：`fill diag` 不出现，尽管 `enter`/`notReady` 一直在涨。

- **修改建议**：把判断改为 `if (!enter && !skip && !dedup && !send) return;`，让 `notReady`/`noBridge` 单独也能触发汇总。

### L-02 [low] 浮层调整面板的填充色回退值写死旧默认 `#7DE3D0`，与当前默认 `#b3a2ff` 不一致

- **位置**：`app/js/app.js:6707-6708`、`app/js/app.js:6801`：`s.sbFillColor || '#7DE3D0'`；对比 `app/js/store.js:73` 的 `DEFAULTS.sbFillColor = '#b3a2ff'`、`app.js:26` 的 `DEFAULTS_SB_FILL`。

- **问题描述**：`#7DE3D0` 是 1.3.2 的旧默认色（浅青，正是注释 `:64-72` 说「明度和白字太接近、填充看不出来」而被换掉的那个）。当 `sbFillColor` 因脏数据成为空串时，面板会显示/打开旧薄荷色，而实际推送用 `#b3a2ff`（`:6356`），面板和浮层颜色对不上。属于典型的「同一份默认值抄成多份、各走各的」。

- **可复现步骤**：手工把存档里 `sbFillColor` 改成 `""`，打开浮层调整面板，填充色圆点显示 `#7DE3D0`，而浮层显示 `#b3a2ff`。

- **修改建议**：统一用 `DEFAULTS_SB_FILL`（或 `DEFAULTS.sbFillColor`）作为这三处回退值；`app.js:6662-6666` 的 `SB_COLORS` 保持枚举即可。

### L-03 [low] `openColorPicker()` 里 `_pickTarget = key` 重复赋值两次

- **位置**：`app/js/app.js:6896-6897`：
  ```js
  _pickTarget = key;
  _pickTarget = key;
  ```

- **问题描述**：无害但明显的复制粘贴残留，增加维护噪声。

- **修改建议**：删掉其中一行。

### L-04 [low] `onSettingChange()` 里播放设置面板的 `karaokeLyric` 开关没有同步到设置页主开关的 aria/显示（两处开关状态维护分散）

- **位置**：`app/js/app.js:3129-3134`（设置页 `karaokeLyric` 开关）、`app.js:6036-6041`（`onSettingChange` 统一入口）、`app.js:3335-3349`（播放设置面板开关点击处理）。

- **问题描述**：`karaokeLyric` 在设置页（`#optSheet` 的 `data-optsw`）与播放设置面板（`renderNPOpt` 的 `optSwitch('karaokeLyric')`）各有一个开关。面板里点开关只更新了面板自己（`syncOptSheet()`，`app.js:3347`），虽然 `onSettingChange` 里调了 `renderNPOpt()` 反向同步播放页，但设置页那一份依赖下一次 `syncSettingsUI()`。快速来回切两个面板时，可能出现一处开关视觉状态滞后于 `S().karaokeLyric`。属于状态一致性隐患，影响很小。

- **可复现步骤**：播放设置面板关掉「卡拉OK染色」，不重进设置页直接观察设置页里的同款开关（若有缓存 DOM），可能仍是上一次状态。

- **修改建议**：让 `onSettingChange()` 的 `karaokeLyric` 分支统一调一次 `syncSettingsUI()`（它已会遍历 `[data-set]` 同步 `.on`/`aria-checked`），避免每个面板各自维护一份显示状态。

---

## 4. 说明与未列入项

- 以下此前 1.2.x/1.3.0 报告中的高优先问题，本次核对确认**已真实修复**，不重复列入：扫码 `803` 白名单（`netease.js` `codeOk`）、`qrcode.js` 版本信息块、搜索热搜委派、Esc 关弹窗、无缝预取、`load()` 不重置 `currentTime`、`restoreLocal` 单条坏记录、`sw.js` 令牌脚本不接管。
- `lyricfill.js` 的 `lineProgress` / `lineSpan` / `estimateLineDur` 三者对「本句时长」的计算口径一致（`lineSpan` 复用 `lineProgress` 的折中算法），此前「网页染色时长与原生外推时长不一致」的根因已修；`lrc.js` 的去重与译文最近邻匹配未见新问题。
- 本次未做真机运行验证，涉及原生浮层最终呈现的结论均以「前端代码路径 + 原生桥接契约静态核对」为依据，已在对应条目的复现步骤里标明可直接观察的日志点（如 `app.js:6398` 的 `overlay apply`、`LyricOverlay.reportTiming()` 的 `fillColor`）。
