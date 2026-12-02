# 构建 / CI / 版本 / 文档审查结果

- **审查对象**：`/sdcard/DSHBox/ripple`，git HEAD `4ef66f3`（`main`），版本 1.3.0，受控文件 101 个
- **审查范围**：`version.json`、`android/{sync-version.sh,build-apk.sh,build.gradle,app/build.gradle,settings.gradle,gradle.properties,app/proguard-rules.pro}`、`.github/workflows/{build.yml,desktop-build.yml}`、README / CHANGELOG / SECURITY / CONTRIBUTING / CODE_OF_CONDUCT + `docs/en/` 5 篇 + `desktop/README.md`、`.eslintrc.json` / `.prettierrc` / `.editorconfig` / `.gitignore` / `.github/ISSUE_TEMPLATE/*` / `pull_request_template.md`
- **审查方式**：全文逐行阅读；`cp -a` 到 `/tmp` 副本实跑同步脚本（含版本变更与格式变更两类压力测试）；`grep` 全仓硬编码版本号逐点判定；`git ls-files` / `git check-ignore` 核对跟踪与忽略；两个 workflow 用 Python `yaml` 解析 + 用 GitHub API 核对真实 run 与 Release 资产；下载真实发布的 `Ripple-1.3.0.apk` 解包核对内置版本
- **结论**：**无 blocker**，但 **6 条 high**。最核心的问题集中在同一个主题上——**CHANGELOG 与 CONTRIBUTING 宣称「版本号唯一来源是 version.json，构建脚本自动同步」，而 1.3.0 新引入的桌面端整条版本链完全在脚本之外**（Cargo.toml 停 1.2.3、CI 的「版本一致」断言因被前置步骤改写而恒真）。此外 `desktop-build.yml` 的 release job 有一处会被静默吞掉的目录缺失缺陷，以及 5 条文档与实际不符（含已发布的 v1.3.0 tag 指向 1.2.3 提交这一事实层面的问题）。

## 摘要

| 严重度 | 条目数 |
|---|---|
| blocker | 0 |
| high | 6 |
| medium | 6 |
| low | 8 |
| info | 7 |
| **合计** | **27** |

**如果只修 5 条（按收益/成本排序）**：

1. **BLD-01 [high]** 把桌面端纳入版本同步链（`Cargo.toml` + `Cargo.lock` 的 `ripple-desktop`），否则「唯一来源」这句话对三端之一不成立
2. **BLD-02 [high]** 把 CI 的「tauri.conf.json 版本一致」断言挪到 `build-frontend.sh` **之前**，现在的顺序让这条断言恒真（实测：手改成 9.9.9 也照样通过）
3. **BLD-03 [high]** `desktop-build.yml:351` 的 `curl -o release/...` 前补 `mkdir -p release`（现在无论 APK 在不在，这行都必然失败并打出误导性 warning）
4. **BLD-04 [high]** `sync-version.sh` 的 `build.gradle` 与 `sw.js` 两处 sed 无锚点断言，格式一变就**静默产出错版本包**（实测复现），而 CI 的对应断言只覆盖了「已同步」这一半
5. **BLD-05/BLD-06 [high]** 修正 README / desktop/README / CHANGELOG 里已与事实相反的「桌面端不进 Release」文案，并把 `v1.3.0` tag 重新指向真正的 1.3.0 提交（现在是 1.2.3 的提交，源码分发拿到的是旧版）

---

## 发现

### BLD-01 [high] 桌面端版本号完全在「唯一来源」链条之外：Cargo.toml / Cargo.lock 停在 1.2.3（实测）

- 位置：`version.json:3-4`（130 / 1.3.0）、`desktop/src-tauri/tauri.conf.json:4`（`"version": "1.3.0"`）、`desktop/src-tauri/Cargo.toml:3`（`version = "1.2.3"`）、`desktop/src-tauri/Cargo.lock:3068-3069`（`name = "ripple-desktop"` / `version = "1.2.3"`）
- 原因：CHANGELOG.md:5-6 与 CONTRIBUTING.md:47-50 都写「版本号唯一来源是根目录 `version.json`，构建脚本会自动同步」。1.3.0 引入桌面端后，桌面端有**两个**独立的版本号副本：

  - `tauri.conf.json` 的 `version` —— 由 `desktop/build-frontend.sh:72-86` 写，**会同步**
  - `Cargo.toml` 的 `[package] version` —— 没有任何脚本写它，**不会同步**

  实测（`/tmp/ripple-synctest` 副本，version.json 改成 131/1.3.1 后跑 `bash android/sync-version.sh`）：

  ```
  [version] 1.3.1 (131)
        build.gradle: 已同步
        CrashLog.java: 已同步
        RippleApp.java: 已同步
        version.js: 已同步
        sw.js: 已同步
  ```

  六个文件全部命中，`desktop/` 下**一个都没动**。再跑 `bash desktop/build-frontend.sh`，`tauri.conf.json` 变成 1.3.1，`Cargo.toml` 仍是 1.2.3。

- 可复现：
  ```bash
  cp -a /sdcard/DSHBox/ripple /tmp/rt && cd /tmp/rt
  sed -i 's/"versionCode": 130/"versionCode": 131/; s/"versionName": "1.3.0"/"versionName": "1.3.1"/' version.json
  bash android/sync-version.sh && bash desktop/build-frontend.sh
  grep -n '^version' desktop/src-tauri/Cargo.toml   # → version = "1.2.3"（未变）
  grep -n '"version"' desktop/src-tauri/tauri.conf.json  # → "1.3.1"
  ```
- 影响：
  1. **信誉层面**：这次审查的题目本身就是「声称版本号唯一来源」，而桌面端有一处硬编码的旧版本号，与 1.3.0 的宣称直接矛盾；下一轮审查还会把它当成「假修复」的证据。
  2. **技术层面**：`Cargo.toml` 的 `version` 会进二进制元数据（cargo 会把它嵌入 crate metadata，也会作为 `CARGO_PKG_VERSION` 供 `env!` 使用）。当前 Rust 源码里没有任何地方读 `CARGO_PKG_VERSION`（`grep -rn "CARGO_PKG_VERSION\|version()" desktop/src-tauri/src/` 零命中），所以**目前用户可见的版本显示是对的**（走 `tauri.conf.json` → version.js）。属于「潜伏漂移」：一旦以后有人按 cargo 惯例加一个 `#[command] get_version() -> env!("CARGO_PKG_VERSION")`，桌面端窗口会显示 1.2.3。
  3. `Cargo.lock` 里同样的 1.2.3 会被 `--locked` 构建校验，但与 Cargo.toml 一致，暂不引发构建失败。
- 建议：两种口径选一，推荐前者。
  1. **纳入同步**：在 `android/sync-version.sh` 末尾加一段（并把脚本注释里的 5 处清单改成 7 处）：
     ```bash
     # ---------- 桌面端 ----------
     # tauri.conf.json 由 desktop/build-frontend.sh 写；Cargo.toml/lock 之前漏了，
     # 导致 crate 元数据永远停在引入桌面端那一版。
     for _f in "$ROOT/desktop/src-tauri/Cargo.toml" "$ROOT/desktop/src-tauri/Cargo.lock"; do
       [ -f "$_f" ] || continue
       if [ "$_f" = "$ROOT/desktop/src-tauri/Cargo.toml" ]; then
         sed_file "$_f" '0,/^version = "[0-9.]*"/s//version = "'"$VN"'"/' 'version = "'"$VN"'"' 'Cargo.toml [package] version'
       else
         # 只改 ripple-desktop 这一段，别碰依赖的版本
         python3 - "$_f" "$VN" <<'PY'
     import re,sys
     p,ver=sys.argv[1],sys.argv[2]
     s=open(p,encoding='utf-8').read()
     new,n=re.subn(r'(\[\[package\]\]\nname = "ripple-desktop"\nversion = ")[^"]*(")', r'\g<1>'+ver+r'\g<2>', s)
     if n!=1: sys.exit('Cargo.lock 里找不到 ripple-desktop 段')
     open(p,'w',encoding='utf-8').write(new)
     PY
       fi
     done
     ```
     注意 `Cargo.toml` 的 `version =` 在 `[dependencies]` 里也大量出现，必须限定到 `[package]` 段（上面用 `0,/.../` 只替换第一处，恰好就是 `[package]` 下那一行）。
  2. **反向对齐**：既然没有任何代码消费它，直接把 `Cargo.toml` 的 `version` 改成 `"1.3.0"` 并在 CONTRIBUTING 的版本同步清单里明确加一行「`desktop/src-tauri/Cargo.toml` 的 `version` 需手工与 version.json 同步」，同时补 CI 断言（见 BLD-02）。
- 备注：Lead 已独立实测确认此条，证据一致。

### BLD-02 [high] CI 的「桌面端版本号一致」断言恒真：它跑在改写该文件的那一步之后（实测）

- 位置：`.github/workflows/desktop-build.yml:109-110`（`bash desktop/build-frontend.sh`）、`:142-147`（「版本号与 version.json 一致」）、`desktop/build-frontend.sh:72-86`（改写 `tauri.conf.json` 的 `version`）
- 原因：frontend job 的步骤顺序是「先跑组装脚本，再校验版本一致」。而组装脚本的第 4 段职责正是**把 `tauri.conf.json` 的 version 改成 version.json 的值**：

  ```python
  # desktop/build-frontend.sh:79-83
  if conf.get('version') != ver:
      conf['version'] = ver
      json.dump(conf, open(path, 'w', ...), ...)
  ```

  所以断言执行时，被检查的文件刚刚被检查者自己写成了期望值。这条断言**在任何输入下都不可能失败**——包括「tauri.conf.json 被人手改成 9.9.9」这种本该被它拦住的场景。

- 可复现（实测）：
  ```bash
  cd /tmp/ripple-synctest && git checkout -- .
  python3 -c "
  import json;p='desktop/src-tauri/tauri.conf.json';d=json.load(open(p));d['version']='9.9.9'
  json.dump(d,open(p,'w'),ensure_ascii=False,indent=2);open(p,'a').write('\n')"
  grep '"version"' desktop/src-tauri/tauri.conf.json      # 9.9.9
  bash desktop/build-frontend.sh                          # tauri.conf.json 版本 → 1.3.0
  V=$(sed -n 's/.*"versionName".*"\([^"]*\)".*/\1/p' version.json|head -1)
  CONF=$(python3 -c "import json;print(json.load(open('desktop/src-tauri/tauri.conf.json'))['version'])")
  [ "$V" = "$CONF" ] && echo CHECK PASSED     # → CHECK PASSED
  ```
- 影响：「桌面端版本号与 version.json 一致」这条 CI 保护实际上不存在。真正需要它兜住的两种情况都漏：
  1. 有人直接手改 `tauri.conf.json` 且忘了改 version.json（脏 diff 会被静默抹平，CI 绿灯）；
  2. 打包出来的文件名（`Ripple_<ver>_amd64.deb`，来自 tauri.conf.json）与 Release tag（来自 version.json）不一致——这条现在靠 step 顺序自洽，但一旦上面的改写逻辑被重构/删除，断言仍会假绿。
- 建议：把校验拆成「改之前验一次」+「改之后验一次」，或者干脆在 checkout 后立刻用 `git diff --exit-code desktop/src-tauri/tauri.conf.json` 断言受控状态：

  ```yaml
  - name: 版本号与 version.json 一致（必须在组装之前）
    run: |
      V=$(sed -n 's/.*"versionName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' version.json | head -1)
      CONF=$(python3 -c "import json;print(json.load(open('desktop/src-tauri/tauri.conf.json'))['version'])")
      CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml | head -1)
      echo "version.json=$V tauri.conf.json=$CONF Cargo.toml=$CV"
      [ "$V" = "$CONF" ] || { echo "::error::tauri.conf.json 版本 $CONF ≠ version.json $V"; exit 1; }
      [ "$V" = "$CV" ]   || { echo "::error::Cargo.toml 版本 $CV ≠ version.json $V"; exit 1; }

  - name: 组装桌面端前端包
    run: bash desktop/build-frontend.sh

  - name: 组装不应产生受控文件 diff
    run: git diff --exit-code -- desktop/src-tauri/tauri.conf.json
  ```

### BLD-03 [high] `desktop-build.yml` release job 缺 `mkdir -p release`：取 APK 那步必然失败并被静默成误导性 warning（实测）

- 位置：`.github/workflows/desktop-build.yml:345-356`（「取同版本 Android APK」，其中 `:351` 是 `curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"`）、`:359-367`（「收拢安装包」，`:362` 才 `mkdir -p release`）
- 原因：`release/` 目录在整个 job 里第一次被创建是在**第 359 步**，而第 345 步就要往 `release/` 里写文件。`curl -o` 不会创建父目录，直接返回 `23`（`Failure writing output to destination`）。脚本结构是：

  ```bash
  if curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"; then
    echo "✅ 拿到 Android APK"
  else
    echo "::warning::没有找到 v${VN} 的 Android APK，本次只发桌面端产物"
  fi
  ```

  `if` 吞掉了退出码，于是**真实原因（目录不存在）被报成「Release 里没有 APK」**，且只是 `::warning` 不是 error。

- 可复现（实测，两种失败都已确认）：
  ```bash
  # 1) 目录不存在时 curl 的行为
  cd /tmp && rm -rf curltest && mkdir curltest && cd curltest
  curl -fsSL -o "release/x.apk" "http://127.0.0.1:1/x"
  # → curl: (23) Failure writing output to destination   （rc=23）
  ls release/   # ls: cannot access 'release/': No such file or directory

  # 2) 目标存在但父目录缺失时同样是 23（不是 404，证明与「APK 不存在」无关）
  ```
- 影响：
  1. **功能上**：按当前 HEAD 的步骤顺序，这一步的 `curl` 必然因「父目录不存在」失败（rc=23），且失败被 `::warning` 吞掉。**它是否已经导致过真实的 APK 缺失，我未能确认**——见下方「补充验证」：一次真实 run 里这一步是 success，说明该 run 对应的 commit 与 HEAD 的脚本可能不同。无论历史如何，**当前代码的步骤顺序是错的**，且失败原因被误报。
  2. **排障上**：维护者看到的是「没有找到 v1.3.0 的 Android APK」，会去查 Release 有没有 APK（其实有），方向完全跑偏。
  3. 顺带：`:375-381` 的 `COUNT < 5` 兜底把「APK 没取到」也算进预期 5 个里，若某次真的漏了 APK，这条 error 的文案指向「上一步的收拢日志」，同样误导。
- 补充验证（重要，与上一条矛盾之处说明）：查真实 run `44999791465`（2026-11-22 07:47 的 desktop workflow_dispatch，main 分支）的 job 步骤，**「取同版本 Android APK」的 conclusion 是 `success`**。结合 v1.3.0 的 Release 资产表（见「已检查且干净的方面」），说明 APK 确实进了 Release。因此这一步「成功」的解释只能是：**`release/` 目录在该步之前已被别的东西创建**——但 job 内并没有这样一步。更可能的是该 run 对应的 commit `4e6d71f`/`e2853a4` 里 `curl` 的写法与当前 HEAD 不同（`e2853a4` 的提交信息正是「修发布时 deb/AppImage/exe 被漏掉的问题」，即这轮改过 release job）。**这一点我无法从 Actions 日志正文确认（无 token，只能读 job/step 状态，读不到 step stdout），标注为「未能确认」**：无论历史如何，当前 HEAD 的脚本顺序有缺陷是确定的。
- 建议：把 `mkdir` 提前到 job 的第一个 shell 步骤，或就地补：
  ```yaml
  - name: 取同版本 Android APK
    run: |
      set -e
      mkdir -p release            # ← 加这一行；后面所有步骤都依赖它
      VN='${{ steps.meta.outputs.version }}'
      URL="https://github.com/${{ github.repository }}/releases/download/v${VN}/Ripple-${VN}.apk"
      if curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"; then
        echo "✅ 拿到 Android APK"
      else
        rc=$?
        echo "::error::下载 APK 失败（curl rc=$rc）。rc=22 是 404（该 tag 还没发 APK），rc=23 是写盘失败（目录/权限），rc=6 是 DNS。URL=$URL"
        exit 1          # 三端一个 Release 的前提是 APK 必须在，缺了就别发
      fi
  ```

### BLD-04 [high] `sync-version.sh` 的 `build.gradle` 与 `sw.js` 两处 sed **没有锚点断言**，格式一变即静默产出错版本包（实测复现）

- 位置：`android/sync-version.sh:97-108`（build.gradle）、`:137-146`（sw.js）
- 原因：同一个脚本里有两类写法。`sed_file()`（`:70-95`）是**带断言**的（先 grep 期望串、替换后再次 grep，失败 `exit 1`），用在 CrashLog.java / RippleApp.java 上。但 `build.gradle` 与 `sw.js` 走的是另一条**手动分支**：只比较 `_old` 与 `_new`，相同就打印「已是最新，未改动」并 `exit 0`。

  ```bash
  # sync-version.sh:100-107
  _new="$(printf '%s\n' "$_old" | sed "s/versionCode [0-9]\+/versionCode $VC/; s/versionName '[^']*'/versionName '$VN'/")"
  if [ "$_old" = "$_new" ]; then
    echo "      build.gradle: 已是最新，未改动"      # ← sed 完全没命中时，也走到这里
  ```

  这与变量：sed 没命中 → 内容没变 → 打印「已是最新」→ 退出码 0 → 构建继续。**与 R-28 注释里承诺的「格式一变就报错退出」正好相反**（R-28 只覆盖了 `sed_file`，没覆盖这两处手写分支）。

- 可复现（两处都已实测）：

  **A. `build.gradle` 换成 Kotlin/Groovy 的 `=` 写法**
  ```bash
  cd /tmp/ripple-synctest && git checkout -- .
  sed -i 's/versionCode 130/versionCode = 130/; s/versionName .1.3.0./versionName = "1.3.0"/' android/app/build.gradle
  sed -i 's/"versionCode": 130/"versionCode": 132/; s/"versionName": "1.3.0"/"versionName": "1.3.2"/' version.json
  bash android/sync-version.sh; echo "EXIT=$?"
  # [version] 1.3.2 (132)
  #       build.gradle: 已是最新，未改动     ← 假的！
  # EXIT=0
  grep -n "versionCode\|versionName" android/app/build.gradle
  # 27:        versionCode = 130     ← 仍是 130
  # 28:        versionName = "1.3.0"  ← 仍是 1.3.0
  ```

  **B. `sw.js` 的 `CACHE` 行用双引号**
  ```bash
  sed -i '1s/.*/const CACHE="ripple-130";/' app/sw.js
  sed -i 's/"versionCode": 130/"versionCode": 133/; s/"versionName": "1.3.0"/"versionName": "1.3.3"/' version.json
  bash android/sync-version.sh; echo "EXIT=$?"
  #       sw.js: 已是最新，未改动        ← 假的
  # EXIT=0
  head -1 app/sw.js
  # const CACHE="ripple-130";            ← 缓存名停在 130
  ```
- 影响：这是本项目**已经被定性为 blocker 级后果**的那类失败（CHANGELOG 1.2.2/1.2.3 反复强调「SW 缓存名不跟 versionCode 变 → 整个应用静默冻在旧版本」）。当前格式恰好对得上所以无害，但：
  1. `build.gradle` 是**可选构建路径**（CONTRIBUTING.md:7-11 明确说「只是可选配置」），维护者随时可能把它改成更地道的写法（`versionCode = 130` 是 AGP 官方推荐写法）；
  2. 一旦命中，`build-apk.sh` 出来的包**不受影响**（它用 aapt2 的 `--version-code` 传参），但用 Gradle 路径出包的人会得到 versionCode 130 + CACHE `ripple-130` 的「1.3.2」包——CI 的 `版本号一致性` 步骤**能**抓到（它有自己的 grep 断言），但只在 CI 里，本地构建静默。
  3. 与 CHANGELOG/CONTRIBUTING 的承诺（「这些替换都带断言：锚点找不到或替换后对不上就直接报错退出」——CONTRIBUTING.md:65-66）直接矛盾。
- 建议：把这两段改成用 `sed_file()`，或就地补断言（最小改动）：

  ```bash
  # build.gradle：补断言 + 允许 `=` 和单双引号
  _old="$(cat "$HERE/app/build.gradle")"
  _new="$(printf '%s\n' "$_old" | sed -E "s/versionCode([[:space:]]*=?[[:space:]]*)[0-9]+/\1$VC/; s/versionName([[:space:]]*=?[[:space:]]*)['\"][^'\"]*['\"]/\1'$VN'/")"
  if [ "$_old" = "$_new" ]; then
    # 没变化只有在「已经是对的」时才合法
    grep -qE "versionCode[[:space:]]*=?[[:space:]]*$VC([^0-9]|$)" "$HERE/app/build.gradle" \
      && grep -qE "versionName[[:space:]]*=?[[:space:]]*'$VN'" "$HERE/app/build.gradle" \
      || { echo "❌ build.gradle 里找不到 versionCode/versionName 的可识别写法（= 号或引号风格变了？）" >&2; exit 1; }
    echo "      build.gradle: 已是最新，未改动"
  else
    printf '%s\n' "$_new" > "$HERE/app/build.gradle"
    grep -qE "versionCode[[:space:]]*=?[[:space:]]*$VC([^0-9]|$)" "$HERE/app/build.gradle" \
      || { echo "❌ build.gradle versionCode 替换后断言失败" >&2; exit 1; }
    echo "      build.gradle: 已同步"
  fi

  # sw.js：同样处理单双引号，并在「没变化」时断言已经是对的
  _old="$(cat "$APP/sw.js")"
  _new="$(printf '%s\n' "$_old" | sed -E "s|^const CACHE = ['\"][^'\"]*['\"];|const CACHE = 'ripple-$VC';|")"
  if [ "$_old" = "$_new" ]; then
    grep -qE "^const CACHE = 'ripple-$VC';" "$APP/sw.js" \
      || { echo "❌ app/sw.js 里找不到 const CACHE = '...' 行（sed 未命中），版本号注入失败" >&2; exit 1; }
    echo "      sw.js: 已是最新，未改动"
  else
    printf '%s\n' "$_new" > "$APP/sw.js"
    echo "      sw.js: 已同步"
  fi
  ```

  同时建议给 `sync-version.sh` 加一条**自测**（放 `tests/`，用 `mktemp -d` 造 fixture 跑两种格式），这样「断言真的会触发」也有回归保护。

### BLD-05 [high] README / desktop/README 仍写「桌面端不进公开 Release / 验证中」，与已发布的 v1.3.0 事实相反

- 位置：`README.md:189`（`desktop/ ← 桌面端（Tauri）—— 验证中`）、`README.md:228`（`**桌面端**（`desktop/`，验证中）`）、`desktop/README.md:6-10`（`⚠️ 当前状态：验证阶段 / 本目录在 feat/desktop-tauri 分支上开发 / 产物只上传为 Artifacts / 不进公开 Release`）、`CHANGELOG.md:10-15`（`## 未发布 · 桌面端（Tauri）验证分支 / 这一节对应 feat/desktop-tauri 分支，不在任何 Release 里`）、`docs/en/README_en.md:200`（`**The desktop client** (`desktop/`, in validation)`）
- 原因：HEAD `4ef66f3` 的提交信息是「docs: 修正 1.3.0 章节里「桌面端不进公开 Release」的过期说法」，但**只改了 CHANGELOG.md:83 与 docs/en/CHANGELOG_en.md:22 两行**（`git show 4ef66f3 --stat` 确认 `2 files changed, 2 insertions(+), 2 deletions(-)`）。README / desktop/README / CHANGELOG 顶部那段「未发布」小节的同类表述全部漏改。
- 证据（真实 Release 资产，GitHub API `repos/WuWuoooo/ripple/releases/tags/v1.3.0`）：

  ```
  Ripple-1.3.0-linux-x86_64.tar.gz      2,628,733
  Ripple-1.3.0-windows-x64.zip         2,533,262
  Ripple-1.3.0.apk                       551,279
  Ripple_1.3.0_amd64.AppImage         81,345,016
  Ripple_1.3.0_amd64.deb               2,757,762
  Ripple_1.3.0_x64-setup.exe           2,286,409
  ```

  六件产物、`draft=false`、`prerelease=false`、`published_at=2026-11-22T07:01:25Z`。桌面端产物**确实在公开 Release 里**。
- 可复现：`curl -s https://api.github.com/repos/WuWuoooo/ripple/releases/tags/v1.3.0 | grep -E '"name"|"draft"'`；再对照 `48-52` 行的 README / desktop/README 原文。
- 影响：用户读到「验证中 / 不进 Release」会得出「桌面端还不能用」的结论，而 Release 里明明有 deb/AppImage/setup.exe；反过来，愿意试的用户被告知去下 Artifacts（需登录、14 天过期），实际能直接下 Release。这是**直接影响用户获取路径**的文档错误。
- 建议：四处统一改成「已随 1.3.0 发布」口径：
  - `README.md:189`：`desktop/ ← 桌面端（Tauri 2）—— 已随 1.3.0 发布，见 desktop/README.md`
  - `README.md:228`：`**桌面端**（`desktop/`）打破了这一条：...`（删「验证中」）
  - `desktop/README.md:6-10`：`> ℹ️ **发布状态**：自 1.3.0 起随 Android 一起发布在同一个 Release（deb / AppImage / tar.gz / NSIS / zip）。包未做代码签名，首次运行需按下面「未签名包怎么打开」处理。`
  - CHANGELOG.md:10-15 整段「未发布 · 桌面端（Tauri）验证分支」应删除（其内容已并入 1.3.0 节，留着只有负面作用）
  - `docs/en/README_en.md:200` 同步去掉 `in validation`

### BLD-06 [high] 已发布的 v1.3.0 源码 tag 指向 1.2.3 的提交（`version.json` = 123/1.2.3，无 `desktop/` 目录）

- 位置：GitHub tag `v1.3.0` → commit `e3f1cd2`（提交信息 `1.2.3`）；本地 `git rev-list -n1 v1.3.0` 不存在（本地无该 tag），远端 `git ls-remote --tags origin` 显示 `v1.2.3` 与 `v1.3.0` **指向同一个 SHA `e3f1cd2`**
- 原因：`repos/.../git/ref/tags/v1.3.0` 的 object 是 `e3f1cd2`（type=commit，非 annotated tag）。而 1.3.0 的正式发布提交是 `ecd1eaa`（`release: 1.3.0`，version.json = 130/1.3.0）。`android/build.yml` 的发布流程是 `gh release create "v$VN"`（`:366-371`），**只按 `version.json` 拼 tag 名，从不校验该 tag 指向哪个 commit**（`grep -n "rev-parse" .github/workflows/build.yml` 零命中）。所以第一次为 1.2.3 发版时创建的 `v1.2.3` 与后续 v1.3.0 的 tag 就撞在了一起——更准确地说，`v1.3.0` 这个 tag 被创建在了 1.2.3 的提交上。
- 可复现：
  ```bash
  git ls-remote --tags origin | grep -E 'v1\.2\.3|v1\.3\.0'
  # e3f1cd2...  refs/tags/v1.2.3
  # e3f1cd2...  refs/tags/v1.3.0      ← 同一个 SHA
  # 远端该 tag 的 version.json：
  curl -s "https://api.github.com/repos/WuWuoooo/ripple/contents/version.json?ref=v1.3.0" | python3 -c "import json,sys,base64;print(base64.b64decode(json.load(sys.stdin)['content']).decode())"
  # → "versionCode": 123, "versionName": "1.2.3"
  # 远端该 tag 的顶层树（GitHub API /contents/?ref=v1.3.0）：无 desktop/
  ```
- 影响：
  1. **「从源码构建 1.3.0」的人会得到 1.2.3**——GitHub 的 `Code → Download ZIP`、`archive/refs/tags/v1.3.0.tar.gz` 全部是 1.2.3 的内容，没有 `desktop/`、没有 `qrcode.js`、没有 1.3.0 的任何改动。而 README 让用户「从源码构建」，CHANGELOG 有完整 1.3.0 说明。
  2. **可追溯性断裂**：v1.3.0 Release 里的 6 个二进制产物不是由 tag 指向的源码产出的（APK 是 `ecd1eaa` 那条线构建的）。任何「凭 tag 复现发布产物」的尝试都会失败。
  3. 与 1.3.0 交付的核心承诺（三端同一份源码）在「源码分发」这条路上不成立。
- 补充说明（**未能确认的部分**）：`v1.3.0` 与 `v1.2.3` 的 Release 对象 `created_at` 完全相同（`2026-11-21T15:05:22Z`），但 `published_at` 分别是 `2026-11-21T15:06:34Z` 与 `2026-11-22T07:01:25Z`。这符合「先创建 Release 对象（连带创建 tag 于当时 HEAD=e3f1cd2），第二天再发布」的模式。我无法读到 Actions 日志正文，因此**不能确认是哪一次操作把 tag 建到了 1.2.3 上**；但**现状**（tag→1.2.3 提交、Release→1.3.0 产物）是已核实的。
- 建议：
  1. 立即修 tag（需要维护者执行，我未改动远端）：
     ```bash
     git tag -f v1.3.0 ecd1eaa          # 指向真正的 1.3.0 发布提交
     git push origin v1.3.0 --force
     ```
     注意 `v1.2.3` 也应指向自己的提交（目前它指 `e3f1cd2`，该提交的 version.json 确实是 123/1.2.3，所以 `v1.2.3` 是**对的**；错的只有 `v1.3.0`）。
  2. 给 `android/build.yml` 的 build job 加一条前置断言，杜绝「tag 名对了但指向旧提交」：
     ```yaml
     - name: tag 与 version.json / HEAD 一致性
       run: |
         VC=$(sed -n 's/.*"versionCode"[^:]*:[^0-9]*\([0-9]\+\).*/\1/p' version.json | head -1)
         VN=$(sed -n 's/.*"versionName"[^:]*:[^"]*"\([^"]*\)".*/\1/p' version.json | head -1)
         REF_TAG="${GITHUB_REF_NAME}"
         if [ -n "$REF_TAG" ] && [ "$REF_TAG" != "v$VN" ]; then
           echo "::error::当前 ref 是 $REF_TAG，但 version.json 是 $VN（应为 v$VN）"; exit 1
         fi
         git fetch --tags --force --depth=1 || true
         if git rev-parse -q --verify "v$VN" >/dev/null; then
           SAME=$(git rev-parse "v$VN^{commit}"); HEAD=$(git rev-parse HEAD)
           [ "$SAME" = "$HEAD" ] || echo "::error::已存在的 tag v$VN 指向 $SAME，不是当前 HEAD $HEAD（发版前先 git tag -f）"
         fi
     ```
  3. 建议用 **annotated tag**（`git tag -a -m "Ripple $VN" v$VN`），便于 `git rev-list -n1` 语义清晰、也便于校验 tag 类型。

### BLD-07 [medium] `desktop-build.yml` 顶部注释、bundle job 的 `⚠️ 不进 Release` 注释、job 摘要全部与已实现的 release job 自相矛盾

- 位置：`.github/workflows/desktop-build.yml:3-13`（`定位：**验证阶段不进公开 Release** ... 合并进 main 之后也不会自动发布，仍需要手动 dispatch`）、`:153-159`（`⚠️ 产物只作为 Artifact 上传，不进 Release。`）、`:281-296`（job 摘要输出 `⚠️ 这是**验证版产物**，只作为 Artifact 保留 14 天，不会进公开 Release`）、`:23`（paths filter 写的是 `'.github/workflows/desktop.yml'`，真实文件名是 `desktop-build.yml`）
- 原因：同一个文件里既有一整套 `release:` job（`:298-414`，`if: github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch'`，用 `softprops/action-gh-release` 上传 `release/*`），又在上面三处断言「不进 Release」。`:23` 的 paths filter 也漏了自己的真实文件名（`desktop/README.md:232` 正好记着「必须改文件名才能让 GitHub 重新解析」这段踩坑史，但改完忘了更新引用）。
- 影响：
  1. **维护者被误导**：读注释会以为 Artifacts 是唯一出口，可能误删/误改 release job 而不自知会造成发布中断。
  2. **CI 自身失效**：`:23` 的 paths 写错意味着「修改 desktop-build.yml 本身」不会触发 desktop workflow（只有 `push` 分支 + paths 命中才跑）。改动这个 workflow 后无法自验证——正是 `desktop/README.md:228-232` 记录的第 3 个坑。
  3. job 摘要（`:287-288`）在已发布时对用户撒谎，若 Artifacts 与 Release 同时存在会让人以为 Release 里没有。
- 建议：
  ```yaml
  # :3-13 改为
  # 定位：分支 push → 只产 Artifacts 供验证；main 上手动 dispatch → 发布进同一 Release。
  # 产物格式：Linux（deb/appimage/tar.gz）、Windows（nsis/zip）。macOS 不做（见 matrix 注释）。
  # :23 改为
        - '.github/workflows/desktop-build.yml'
  # :153-159 改为
    # 分支 push 时产物只进 Artifacts（14 天）；main + workflow_dispatch 由下面 release job 发布。
  # :287-288 改为
    # echo "> 分支构建：仅 Artifact，14 天过期；main 上手动 dispatch 会发布进 Release。"
  ```
  并把 `bundle` job 的摘要与 `release` job 的摘要统一成同一套措辞。

### BLD-08 [medium] CI 的「版本号一致性」检查覆盖不到桌面端，且 `build.yml` 与 `desktop-build.yml` 之间没有交叉校验

- 位置：`.github/workflows/build.yml:160-213`（`版本号一致性`，只校验 `build.gradle` / `version.js` / `CrashLog.java` / `RippleApp.java` / `sw.js` 五处）、`.github/workflows/desktop-build.yml:142-147`（只校验 `tauri.conf.json`）、两处都**不校验 `Cargo.toml` / `Cargo.lock`**（`grep -n "Cargo" .github/workflows/desktop-build.yml` 零命中）
- 原因：1.3.0 新增桌面端后，版本一致性从「一条链」变成了「两条互不相交的链」（Android 链 + 桌面链），且桌面链少一环（Cargo）。此外 `build.yml` 的 `check` job 跑在 `feat/desktop-*` 分支上（`:12`，注释明确写「桌面端分支也要跑 Android 检查」），但**反向不成立**：`desktop-build.yml` 的 `pull_request` 只按 `desktop/**`、`app/**` 过滤（`:24-27`），改 `version.json` 不触发桌面端校验，改 `android/` 也不触发。
- 影响：`version.json` 的变更只被 Android 侧校验，桌面侧的两个版本副本无人看管（正是 BLD-01/BLD-02 能长期存活的原因）。反过来，桌面端 CI 只测桌面，Android 侧的「版本一致性」保护不覆盖桌面产物名的正确性。
- 建议：
  1. 在 `build.yml` 的 `版本号一致性` 步骤末尾（`:213` 前）追加桌面端断言，让**一个 job 覆盖三端**：
     ```bash
     if [ -f desktop/src-tauri/tauri.conf.json ]; then
       CONF=$(python3 -c "import json;print(json.load(open('desktop/src-tauri/tauri.conf.json'))['version'])")
       [ "$CONF" = "$VN" ] || { echo "::error::desktop/src-tauri/tauri.conf.json 版本 $CONF 与 version.json $VN 不一致"; bad=1; }
       CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml | head -1)
       [ "$CV" = "$VN" ] || { echo "::error::desktop/src-tauri/Cargo.toml 版本 $CV 与 version.json $VN 不一致"; bad=1; }
       LOCKV=$(python3 - <<'PY'
     import re
     s=open('desktop/src-tauri/Cargo.lock',encoding='utf-8').read()
     m=re.search(r'\[\[package\]\]\nname = "ripple-desktop"\nversion = "([^"]*)"', s)
     print(m.group(1) if m else '')
     PY
       )
       [ "$LOCKV" = "$VN" ] || { echo "::error::Cargo.lock 里 ripple-desktop 版本 $LOCKV 与 $VN 不一致（改完 Cargo.toml 记得 cargo update -p ripple-desktop 或手改）"; bad=1; }
     fi
     ```
  2. `desktop-build.yml` 的 `push`/`pull_request` paths 补 `'version.json'` 与 `'android/**'`？—— 只补 `version.json` 即可（`:22` 已有，但 `pull_request` 那半没补，加上）。

### BLD-09 [low] `proguard-rules.pro` 对 JS 桥的 keep 规则是**死配置**：唯一官方构建路径不跑任何 shrinker，Gradle 路径 `minifyEnabled false`

- 位置：`android/app/proguard-rules.pro:1-3`（`-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }`）、`android/app/build.gradle:46`（`release { minifyEnabled false }`）、`android/build-apk.sh`（全程无 `r8`/`proguard`/`shrink`，`grep -n "r8\|proguard\|shrink" android/build-apk.sh` 零命中）
- 原因：这两个构建路径都**不会**对字节码做任何裁剪：
  - `build-apk.sh`：`javac` → `d8`，d8 只做 dex 转换，不做 shrinking；
  - Gradle：`release.minifyEnabled false` + `debug` 类型默认也不裁剪。

  所以 `proguard-rules.pro` 里的规则永远不会被执行。项目里也没有 `@Keep`、没有 reflection（`grep -rn "getMethod\|Class.forName\|getDeclaredField" android/app/src/main/java` 零命中），因此**当前没有「proguard 破坏 JS 桥」的实际风险**——这一点是干净的。
- 影响：
  1. 死配置会误导：下一个维护者可能因为看到这条规则而认为「已考虑过 R8 场景」，进而在打开 `minifyEnabled true` 时**只**依赖这一条规则（而它其实只 keep 了方法，`keepclassmembers` 不 keep 类本身——类仍可能被重命名，`addJavascriptInterface` 暴露的对象名 `RippleNative` 来自 `w.addJavascriptInterface(new HttpBridge(...), "RippleNative")` 的字符串参数，不受类名影响，但方法名若被 R8 重命名，`@JavascriptInterface` 本身会让 R8 保留方法名——**这一条规则是冗余的**，R8 对 `@JavascriptInterface` 有内置规则）。
  2. 项目声称「构建不依赖 Gradle、无 AndroidX」，`proguard-rules.pro` 只在 Gradle 路径存在——它属于「可选路径的配件」，与 `build.gradle` 那套「非官方入口」定位一致，但 README/CONTRIBUTING 从未说明这点。
- 建议：二选一，别留着含糊。
  1. **删掉** `proguard-rules.pro` 与 `build.gradle:50` 的 `proguardFiles` 行（同时删 `:47` 的 `minifyEnabled false`——默认就是 false），并在 `build.gradle` 注释里写「本项目不走 R8/ProGuard，两条构建路径都没有 shrinking；若将来开启，`@JavascriptInterface` 由 R8 内置规则保护，无需本文件」。
  2. 或者保留，但在文件头加一行说明：
     ```
     # ⚠️ 当前两条构建路径（build-apk.sh / Gradle minifyEnabled=false）都不跑 R8，
     #    这个文件目前不生效。保留是为将来若开启 shrinking 时兜底；
     #    @JavascriptInterface 的方法名本身已由 R8 内置规则保护。
     ```

### BLD-10 [medium] `desktop/README.md` 与本机实测记录中的数据已随代码变化失真（bridge.js 行数、LOC、CI 状态表）

- 位置：`desktop/README.md:52`（`desktop/bridge.js ← 这 86 行就是全部适配成本`）、`desktop/README.md:300-306`（`## 当前 CI 状态（已验证可用）` 三行表格，正文在 302-306）、`desktop/README.md:347`（`一共编了 9 分 44 秒（ARM + 手机，比 x86 慢得多），产物 4.9 MB`）
- 原因：
  - `desktop/bridge.js` 实测 **287 行**（`wc -l`），其中非空非注释有效行 118 行。文档写 86 行是早期版本的数字，此后加了窗口控制、`platform: 'desktop'`、登录留空说明等大段注释。
  - `grep -n "86 行\|86 lines"` 在 `CHANGELOG.md:23` 与 `desktop/README.md:52` 两处都在用同一个旧数字（CHANGELOG 那条是 1.3.0 正文，属于历史记录，可保留；但 `desktop/README.md` 是**当前有效文档**，应改）。
  - `desktop/README.md:300-306` 的 CI 状态表只有 3 关（Rust 单测 / 前端组装 / 打包），而 workflow 实际有 **4 个 job**（test / frontend / bundle / release），且 release job 是 1.3.0 新增的能力，表里完全没有。
- 可复现：`wc -l desktop/bridge.js`；对照 `desktop/README.md:52`。`python3 -c "import yaml;print(list(yaml.safe_load(open('.github/workflows/desktop-build.yml'))['jobs']))"` → `['test','frontend','bundle','release']`。
- 影响：文档给贡献者一个「适配成本很小（86 行）」的错误预期；CI 状态表漏掉发布环节，会让人以为桌面端仍然「只产 Artifacts」。
- 建议：`desktop/README.md:52` 改 `← 这 287 行（含注释）就是全部适配成本`；`:300-306` 补一行 `| 发布 | main + workflow_dispatch → 与 APK 同一 Release（deb/AppImage/tar.gz/nsis/zip） | ✅ |`。

### BLD-11 [medium] CHANGELOG 与 EN CHANGELOG 声称「用例 60 → 79」，实测只有 63（Lead 已独立确认）

- 位置：`CHANGELOG.md:344`（`- 用例 **60 → 79**（新增 .local 多级拒绝、Host/Origin 一致性、token 有效期与 IP 绑定、上游路径穿越等方向）`）、`docs/en/CHANGELOG_en.md:183`（同内容英文）
- 原因：实测 `bash tests/run.sh` 输出 `ℹ tests 63`、`ℹ pass 63`。逐文件统计：`tests/lrc.test.js` 38 条、`tests/server-security.test.js` 25 条，合计 63。1.2.2 时点是 38 + 22 = 60（`git show 69ffb29:tests/server-security.test.js | grep -c "^test("` → 22）。所以真实增量是 **60 → 63（+3）**，不是 +19。
- 可复现：
  ```bash
  bash tests/run.sh | grep -E '^ℹ (tests|pass|fail)'
  # ℹ tests 63 / ℹ pass 63 / ℹ fail 0
  for f in tests/lrc.test.js tests/server-security.test.js; do echo "$f: $(grep -c '^test(' $f)"; done
  # tests/lrc.test.js: 38
  # tests/server-security.test.js: 25
  git show 69ffb29:tests/server-security.test.js | grep -c '^test('   # 22
  ```
  新增的 3 条（`git diff 69ffb29..HEAD -- tests/server-security.test.js | grep "^+test("`）：
  ```
  +test('Host 白名单：.local（mDNS）单标签放行', ...)
  +test('S-01 回归：多级 .local 一律拒（修前是全后缀通配，这些全放行）', ...)
  +test('S-05 回归：非 http(s) scheme 的 candidate 一律拒（修前只比 host，ftp:// 也过）', ...)
  +test('S-06 现状固化：Sec-Fetch-Mode: cors 放行（它是同源 fetch()，不是「跨域」）', ...)
  ```
  注意这里有 4 条 `+test(`，但「单标签放行」那条是**改写原有 2 条用例合并成 1 条**，所以净增 3。
- 影响：用户/贡献者按 79 条去核对会得到 63；这是本项目连续两轮审查都在追的同一类问题（「说得比做得多」）。而且 `79` 这个数字出现在了**两篇文档**里，属于双语同步的错误——比单篇更难发现。
- 建议：改成 `用例 **60 → 63**`，并把括号里的方向说明保留（那些方向确实补了，只是数量不是 19）。同时建议在 `tests/run.sh` 里输出一行汇总（当前 `node --test` 已经输出 `ℹ tests N`，可以直接引用），并在 CONTRIBUTING 的「提交前自查」里加一句「CHANGELOG 里写的用例数必须与 `bash tests/run.sh` 的 `ℹ tests` 一致」。

### BLD-12 [medium] `docs/en/` 英文文档里有 5 条站内链接全部指向不存在的文件（涉及 3 个文件名）

- 位置与证据：
  - `docs/en/README_en.md:107` → `[SECURITY.md](SECURITY.md)`，目标 `docs/en/SECURITY.md` **不存在**（实际是 `SECURITY_en.md`）
  - `docs/en/README_en.md:144` → `[CONTRIBUTING.md](CONTRIBUTING.md#2-打包-apk)`，目标不存在（且锚点还是中文的）
  - `docs/en/README_en.md:192` → `[SECURITY.md](SECURITY.md)`，同上
  - `docs/en/README_en.md:196` → `[CONTRIBUTING.md](CONTRIBUTING.md)`，同上
  - `docs/en/SECURITY_en.md:22` → `[README.md](README.md#隐私)`，目标不存在
- 原因：`docs/en/` 目录实测只有 `{CHANGELOG_en,CODE_OF_CONDUCT_en,CONTRIBUTING_en,README_en,SECURITY_en}.md`，没有任何不带 `_en` 的文件。中译英时把「指向中文页」改成了「指向同目录」，但文件名没加 `_en` 后缀。校验命令：
  ```bash
  cd docs/en && for f in SECURITY.md CONTRIBUTING.md README.md; do
    [ -f "$f" ] && echo "EXISTS $f" || echo "MISSING $f"; done
  # MISSING SECURITY.md / MISSING CONTRIBUTING.md / MISSING README.md
  ```
- 影响：英文读者点「See SECURITY.md for details」「read CONTRIBUTING.md」，全部 404。安全文档的入口失效尤其糟糕——README 那句是在引导用户读「安装来源很重要 / debug 签名」的告警。
- 建议：改成带后缀的相对路径（都在同目录，不用 `../../`）：
  ```
  :107  [SECURITY_en.md](SECURITY_en.md)
  :144  [CONTRIBUTING_en.md](CONTRIBUTING_en.md#2-build-the-apk)   # 英文章节标题是 "### 2. Build the APK"（:35），锚点为 #2-build-the-apk
  :192  [SECURITY_en.md](SECURITY_en.md)
  :196  [CONTRIBUTING_en.md](CONTRIBUTING_en.md)
  docs/en/SECURITY_en.md:22  [README_en.md](README_en.md#privacy)     # 中文锚点 #隐私 对英文页无意义
  ```
  建议在 CI 里加一条轻量链接检查（纯 bash 就够，不需要第三方 action），防止再次漂移。

### BLD-13 [medium] `.prettierrc` 有一个无效键 `insertFinalNewline`，且配置从未被 CI 或贡献流程执行（实测 11 个文件全部不合规）

- 位置：`.prettierrc:9`（`"insertFinalNewline": true`）、`.eslintrc.json`（全部规则）、`CONTRIBUTING.md:118-132`（「提交前自查」只有 `node --check` + `tests/run.sh`）、`.github/workflows/build.yml:37-44`（只跑 `node --check`）
- 原因（实测）：
  ```
  $ npx prettier@3.10.1 --check "app/js/*.js" app/sw.js server.js server-security.js
  [warn] Ignored unknown option { insertFinalNewline: true }.     ← 每检查一个文件都警告一次
  [warn] app/js/lrc.js ...（共 11 个文件）
  [warn] Code style issues found in 11 files. Run Prettier with --write to fix.
  ```
  `insertFinalNewline` **不是 Prettier 的选项**（那是 `.editorconfig` 的 `insert_final_newline`，两者被混了）。仓库里没有 `package.json`，所以 `.prettierrc` 无法被 `npx prettier` 之外的任何东西消费。
- 影响：
  1. 配置是**死配置**（1.2.2 审查的 U-03 已经报过同类问题，当时建议「CI 加 lint 步骤，或删掉两份配置」——本轮仍然是原样，未整改）。
  2. 现在若有人真跑 `prettier --check`，会得到「11 个文件不合规」——因为没人用 prettier 写过这些文件，风格是手写的。这会让「引入 prettier」变成一次全仓格式化的大 diff。
  3. 无效键会让人以为「Prettier 会补末尾换行」，实际不会（那条由 `.editorconfig` 管，而 `.editorconfig` 的 `insert_final_newline` 是 `true`，两者不等价）。
- 建议：二选一。
  1. **删掉** `.prettierrc` 与 `.eslintrc.json`，在 CONTRIBUTING 里明确「格式靠约定：2 空格缩进、单引号、100 列（见 `.editorconfig`）」，并在 `.editorconfig` 里补齐 prettierrc 想表达的内容（`max_line_length = 100` 是 editorconfig 标准键）。
  2. **让它生效**：建最小 `package.json`（只含 `devDependencies.prettier`），CI 加一步 `npx --no-install prettier --check`，并在 `.prettierrc` 里把 `insertFinalNewline` 删掉（改由 `.editorconfig` 的 `insert_final_newline` 负责）。但这条会引入 npm 依赖，与项目「无 npm 依赖」的取向冲突，**不推荐**。
  - 另外，**无论如何都要修 `.prettierrc:9`**（无效键）。

### BLD-14 [low] `.gitignore:27` 的 `dist/releases/` 是死规则，真正的产物目录用的是别的名字

- 位置：`.gitignore:27`（`dist/releases/`，位于「# 打包产物（放进 Releases，不进仓库）」注释下）、`android/build-apk.sh:32`（`OUT="$HERE/build-manual"`）、`desktop/build-frontend.sh:18`（`DIST="$HERE/dist"`）
- 原因：全仓没有任何脚本往 `dist/releases/` 写东西（`grep -rn "dist/releases" --include="*.sh" --include="*.yml" --include="*.json" .` 只命中 `.github/workflows/build.yml` 里的 `releases/tag/...` URL 拼接，不是目录）。真实产物目录是 `android/build-manual/`（已在 `.gitignore:2`）与 `desktop/dist/`（已在 `.gitignore:63`）。
- 影响：无功能影响（多忽略一个不存在的目录），但它是从早期布局残留的死配置；`*.apk`/`*.aab`/`*.idsig`（`:28-30`）那三条是有效的（`android/build-manual/Ripple-1.3.0-debug.apk.idsig` 确实被 `*.idsig` 覆盖的路径在 build-manual 内已被 `:2` 覆盖，`*.apk` 则兜底任何别处的 apk）。
- 建议：删掉 `.gitignore:27`。若当初想忽略「桌面端 release 收拢目录」，真实名字是 workflow 里临时创建的 `release/`（在 runner 上，不进仓库），不需要忽略。

### BLD-15 [low] `android/app/build.gradle` 的 `syncWebAssets` 未声明 `inputs`/`outputs`：改一行 Java 也要重拷整个 app/

- 位置：`android/app/build.gradle:68-74`（`tasks.register('syncWebAssets', Copy) { ... mustRunAfter 'syncVersion' }`）、`:95-97`（`preBuild` dependsOn 两者）
- 原因：
  ```groovy
  tasks.register('syncWebAssets', Copy) {
      from "${rootDir}/../app"
      into "${projectDir}/src/main/assets/www"
      includeEmptyDirs = false
      mustRunAfter 'syncVersion'   // 只保证「若两者都在任务图里」则 syncVersion 先跑
  }
  ```
  `mustRunAfter` 是正确的机制（`preBuild` 同时 dependsOn 两者，所以同图），这一点没问题。但 `syncWebAssets` 没有声明 `inputs`/`outputs`，Gradle 无法做增量判断——每次都会全量 `Copy`。源码注释里 `sync-version.sh:16` 强调「只在内容真的不同时才写回，避免把 git status 弄脏」，而这里是一个无条件 Copy 到 `assets/www`（该目录也在 `.gitignore`），不弄脏 git，只多花时间。
  更值得注意的是：`syncVersion` 声明了 `inputs.file version.json` + `outputs.upToDateWhen { false }`（即**永远重跑**），这是对的（版本可能变）；但 `syncWebAssets` 在 `syncVersion` 永远重跑的前提下没有 `inputs`，导致「改一行 Java 也要重拷整个 app/」。
- 影响：Gradle 路径（非官方入口）增量构建变慢，与 `R-24` 注释里「增量构建会跳过」的历史问题方向相反但同属「任务输入输出没声明」一类。对官方 `build-apk.sh` 无影响。
- 建议：补声明，让 Gradle 能跳过无变化的 Copy：
  ```groovy
  tasks.register('syncWebAssets', Copy) {
      from "${rootDir}/../app"
      into "${projectDir}/src/main/assets/www"
      includeEmptyDirs = false
      mustRunAfter 'syncVersion'
      inputs.dir "${rootDir}/../app"
      outputs.dir "${projectDir}/src/main/assets/www"
  }
  ```

### BLD-16 [low] `sync-version.sh` 的 `sync_file()` 对 `app/js/version.js` 是整文件覆盖：任何人在 version.js 里加的注释/改动都会被静默抹掉

- 位置：`android/sync-version.sh:59-68`（`sync_file`）、`:127-130`（`sync_file "$APP/js/version.js" "..."`）
- 原因：`sync_file` 直接 `printf '%s\n' "$_new" > "$_f"` 整文件替换。对 `version.js` 这种「构建生成、勿手改」的文件是合理的（文件头注释也这么写），但脚本**不检查**是否有本地改动。若有人在 version.js 里加了一行（例如加个 `g.RIPPLE_BUILD = 'ci'`），下次构建会静默丢失。
- 影响：低。version.js 明确是生成物（`app/js/version.js:1` 注释、CONTRIBUTING.md:62 表格都写了「构建时生成，勿手改」）。属于「防呆」缺失，不是缺陷。
- 建议：可不改。若要加固，在覆盖前用 `git diff --quiet -- "$_f"` 判断，不干净就打印警告（不阻断，因为 CI 全新 checkout 永远干净、本地脏是常态）。

### BLD-17 [low] `CONTRIBUTING.md` 与 `docs/en/CONTRIBUTING_en.md` 都让贡献者跑 `./gradlew assembleDebug`，但仓库**没有 Gradle wrapper**

- 位置：`CONTRIBUTING.md:54-55`（`Gradle 路径（./gradlew assembleDebug）也调同一个脚本`）、`docs/en/CONTRIBUTING_en.md:54`（同）、`android/build-apk.sh:6`（`装了 Gradle 的话用 ./gradlew 也一样`）、`android/app/build.gradle:8`、`android/sync-version.sh:13`
- 原因：`git ls-files | grep -i gradle` 只有四个文件：`android/app/build.gradle`、`android/build.gradle`、`android/gradle.properties`、`android/settings.gradle`。**没有 `gradlew`、没有 `gradle/wrapper/`**。所以这条命令在任何全新 checkout 上都跑不通（除非机器上装了全局 gradle 并手动 `gradle wrapper`）。
  这一条在 1.1.0 审查（`docs/code_review_record/代码审查_1.1.0.md:785`）里已被报过：「仓库里保留了可选的 Gradle 配置；而 build-apk.sh:6 写『装了 Gradle 的话用 ./gradlew 也一样』，仓库里却没有 wrapper。三处口径互相打架」——**1.3.0 仍未整改**。
- 影响：贡献者照 CONTRIBUTING 操作会得到 `./gradlew: No such file or directory`，然后可能误以为环境坏了。属于「文档说错导致用户误操作」。
- 建议：把三处 `./gradlew assembleDebug` 改为 `gradle assembleDebug`（需自装 Gradle）或明确写「先 `cd android && gradle wrapper` 生成 wrapper，再用 `./gradlew`」。至少 `build-apk.sh:6` 那句要改，因为它是**代码注释**，会长期误导读者：
  ```bash
  # 装了 Gradle 的话，在 android/ 下 `gradle wrapper && ./gradlew assembleDebug` 也一样
  # （仓库不提供 wrapper，需自行生成）
  ```

### BLD-18 [low] `.github/ISSUE_TEMPLATE/config.yml` 里两个 URL 是 `OWNER/REPO` 占位符，未替换成真实仓库

- 位置：`.github/ISSUE_TEMPLATE/config.yml:4`（`https://github.com/OWNER/REPO/blob/master/README.md`）、`:7`（`https://github.com/OWNER/REPO/security/advisories/new`）
- 原因：仓库真实地址是 `https://github.com/WuWuoooo/ripple`（`git remote -v` 确认）。两处占位符未替换。
- 影响：用户点 issue 模板里的「使用问题 / 怎么用」或「安全漏洞」链接会跳到 `github.com/OWNER/REPO` → 404。安全漏洞入口失效尤其糟糕（本应引导私密报告）。注意 `desktop/README.md:267` 也有 `OWNER/REPO`，但那里是**示例 curl 命令**，属于合理占位（不过建议也换掉，免得读者直接复制）。
- 建议：
  ```yaml
  contact_links:
    - name: 使用问题 / 怎么用
      url: https://github.com/WuWuoooo/ripple/blob/main/README.md   # 注意分支默认是 main，不是 master
      about: 先看 README，安装、构建、常见问题都在里面
    - name: 安全漏洞
      url: https://github.com/WuWuoooo/ripple/security/advisories/new
      about: 安全问题请走私密报告，不要开公开 issue
  ```
  顺带：`blob/master/` 的分支名也是错的（远端默认分支是 `main`，`git ls-remote origin` 显示 `refs/heads/main`）。

### BLD-19 [low] `.github/pull_request_template.md` 的自查项与现状不符：要求手改 `sw.js` 的 `CACHE`

- 位置：`.github/pull_request_template.md:14`（`- [ ] 改了前端 → app/sw.js 的 CACHE 版本已加一`）
- 原因：CONTRIBUTING.md:68-75 明确写「**不要手改 app/sw.js 的 CACHE**，它由 build-apk.sh 按 versionCode 自动同步」，CHANGELOG 1.2.2/1.2.3 也反复强调这一点。PR 模板却要求贡献者手改 CACHE——两份文档互相矛盾。
- 影响：贡献者按 PR 模板手改 `CACHE`，与脚本写回的值打架（CONTRIBUTING 原话「下次构建就被覆盖」），产生一次无意义的 diff + 一次返工；且掩盖了「真正该做的事是改 version.json 的 versionCode」。
- 建议：改成
  ```
  - [ ] 改了前端 → `version.json` 的 `versionCode` 已加一（`app/sw.js` 的 `CACHE` 由构建脚本自动同步，**不要手改**）
  ```

### BLD-20 [low] `bug_report.yml` 的「问题出现在」下拉缺桌面端选项，`placeholder` 也仍只举 Android 版本

- 位置：`.github/ISSUE_TEMPLATE/bug_report.yml:28-38`（options: `APK（安卓 App）` / `浏览器 / PWA` / `两者都有` / `其他 / 不确定`）、`:13-16`（`label: Ripple 版本` / `description: 「我的 → 关于」里显示的版本号` / `placeholder: 例如 1.0.0 · build 100`，placeholder 在 `:16`）
- 原因：1.3.0 已发布桌面端三件产物（deb/AppImage/nsis/zip），但 bug 模板没有「桌面端（Windows / Linux）」选项。用户报桌面端问题只能选「其他 / 不确定」，而「其他」这个选项对 triage 毫无信息量。`:16` 的 placeholder 停在 `1.0.0 · build 100`。
- 影响：桌面端问题无法按平台筛选/统计；版本号示例过旧可能让用户误以为要填「100 这种 build 号」而不是 130。
- 建议：
  ```yaml
      options:
        - APK（安卓 App）
        - 浏览器 / PWA
        - 桌面端（Windows / Linux）
        - 多个平台都有
        - 其他 / 不确定
  # :16
        placeholder: 例如 1.3.0 · build 130
  ```

### BLD-21 [info] `desktop-build.yml` 有重复注释块与 `if: always()` 的潜在误用

- 位置：`.github/workflows/desktop-build.yml:224-228`（两段几乎相同的「额外产一个 tar.gz / zip」注释）、`:230`（`if: always()`）
- 原因：`:224-225` 是旧注释，`:226-228` 是新补充的，未删旧的，形成重复。`:230` 的 `if: always()` 让「附件打包」步骤即使前面的 `cargo tauri build` 失败也会执行——此时 `$REL/ripple` 不存在，`cp ... || true` 吞掉失败，然后 `tar czf ... ripple README.txt` 会因 `ripple` 不存在而**失败**（`tar` 返回非 0，`set -e` 生效）→ 一个已经失败的 job 再多一条误导性失败。
- 影响：仅影响可读性与失败时的日志噪声（job 本来就失败了）。属于清理项。
- 建议：删掉 `:224-225` 旧注释；把 `if: always()` 改成 `if: success()`（或删掉，默认就是 success），因为附件打包依赖前面步骤的产物。

### BLD-22 [info] `.eslintrc.json` 的 `globals` 里 `RIPPLE_VERSION` 声明与实际访问方式不符（且配置从未执行）

- 位置：`.eslintrc.json:25`（`"RIPPLE_VERSION": "readonly"`）
- 原因：前端访问方式是 `typeof RIPPLE_VERSION !== 'undefined' && RIPPLE_VERSION`（`app/js/app.js:4124`、`:6605`、`:6633`），而 `version.js` 是 `g.RIPPLE_VERSION = {...}`（挂在 window 上）。在 `env.browser` 下 `RIPPLE_VERSION` 作为全局声明是对的（ESLint 不会对 window 上的属性做 no-undef），所以这一条**本身没错**。但因为配置从不执行（见 BLD-13），无法验证是否真的干净。
- 影响：无实际影响，仅在「若将来启用 ESLint」时需要连同 `qrcode.js` 的 `RippleQR`、`bridge.js` 的 `__TAURI__` 等一起补 globals（当前 globals 里没有 `RippleQR`、`__TAURI__`），否则会有一批 no-undef 误报。
- 建议：若启用 ESLint，先跑一次 `npx eslint app/js server.js` 看真实报告再补 globals；若不启用，随 BLD-13 一起删。

### BLD-23 [info] `CODE_OF_CONDUCT.md`（49 行）与 `docs/en/CODE_OF_CONDUCT_en.md`（48 行）行数差 1，属正常（中文段落合并）

- 位置：`CODE_OF_CONDUCT.md`、`docs/en/CODE_OF_CONDUCT_en.md`
- 说明：逐段核对两份的章节结构一致（承诺 / 期望行为 / 不可接受行为 / 关于版权与会员内容 / 执行 / 归属），行数差来自中英文排版差异，**不是内容缺失**。此项记录为「已检查且干净」，列出仅为说明双语一致性核对做过。
- 建议：无需改动。

### BLD-24 [info] `.editorconfig` 的 `# 行尾两个空格是硬换行` 注释会污染 `trim_trailing_whitespace` 的值

- 位置：`.editorconfig:19`（`trim_trailing_whitespace = false   # 行尾两个空格是硬换行`）
- 原因（实测，用 node 的 `editorconfig` 包解析）：
  ```
  # /sdcard/DSHBox/ripple/CHANGELOG.md
  {"trim_trailing_whitespace":"false   # 行尾两个空格是硬换行", ...}
  ```
  EditorConfig 规范**不支持行内注释**，整行等号右边都是值。所以这个值不是 `false`，而是 `"false   # 行尾两个空格是硬换行"` 这一整串。行为上：调用方通常把它当字符串比较 `=== 'false'`，于是**不会**应用 false → 落到上一节的 `trim_trailing_whitespace = true`（`:8`），即 **Markdown 的行尾双空格会被裁剪**——恰好是注释想避免的事。
- 影响：`README.md:240`（`**编码**：Deepseek V4.1 Flash 1017  `）实际就依赖行尾双空格做硬换行（`grep -cE '  $' README.md` → 1 处）。任何遵守 `.editorconfig` 保存该文件的编辑器都会把它裁掉，导致「编码 / 主要审查」两行合并成一行。当前只有 1 处受影响，实际风险低。
- 建议：把注释移到上一行：
  ```ini
  # Markdown：行尾两个空格是硬换行，不要裁剪
  [*.{md,markdown}]
  trim_trailing_whitespace = false
  ```

### BLD-25 [info] `desktop-build.yml` 的 `bundle` job 里 `7z` 依赖 GitHub 预装，未在 README 的 CI 踩坑记录中说明

- 位置：`.github/workflows/desktop-build.yml:257`（`7z a -tzip ... > /dev/null`）
- 原因：Windows runner 自带 7z（`C:\Program Files\7-Zip\7z.exe`），但这是 GitHub 镜像的隐含假设，脚本里没有 `command -v 7z` 检查，也没在 `desktop/README.md` 的「CI 踩坑记录」里列出。若镜像变化（或换到 self-hosted），这一步会静默失败（`set -e` 会让它显式失败，但错误信息会是 `7z: command not found`）。
- 影响：仅可维护性。
- 建议：加一行回退或断言：
  ```bash
  command -v 7z >/dev/null || { echo "::error::7z 不可用"; exit 1; }
  ```
  或改用 `zip`（Windows runner 不预装 zip，所以 7z 是合理选择——建议保留 7z 并补断言）。

### BLD-26 [info] `desktop-build.yml` 的 paths filter 缺 `'version.json'` 在 `pull_request` 分支

- 位置：`.github/workflows/desktop-build.yml:19-27`（`push.paths` 有 `version.json`、`.github/workflows/desktop.yml`；`pull_request.paths` 只有 `desktop/**`、`app/**`）
- 原因：PR 改动 `version.json` 不会触发桌面端 CI。而 `version.json` 是桌面端版本的两个来源之一（另一个是 `tauri.conf.json`）。
- 影响：PR 阶段发现不了「version.json 改了但 tauri.conf.json 没改」（虽然 frontend job 的断言会抹平，见 BLD-02，所以这条的实际收益取决于 BLD-02 是否修）。
- 建议：`pull_request.paths` 补 `'version.json'`。

### BLD-27 [info] `README.md:40` 的真机截图说明「vivo V2425A / Android 17」与 `docs/screenshots/` 的图片 mtime 无法验证

- 位置：`README.md:38-40`（`<img src="docs/screenshots/notification.png" ...>`、`> 真机截图：vivo V2425A / Android 17`）
- 说明：`docs/screenshots/` 下 7 张图都存在（`git ls-files docs/screenshots` → eq/home/lyrics/notification/options/player/sblyric 共 7 个 PNG），README 引用的 7 个路径全部命中，无死链。截图内容是否为 1.3.0 界面（左侧导航栏 / 沉浸标题栏等 1.3.0 改动）**无法用文本手段验证**，标注为「未能确认」。若截图是旧版，会与 README 里「左侧导航栏」等描述不符。
- 建议：1.3.0 大改版后（新增左侧栏、窗口按钮、5 档音质、6 档播放模式），建议重出一套截图并核对是否仍能代表当前 UI。

---

## 版本号同步矩阵（每个位置 × 是否自动同步 × 当前值）

| # | 位置 | 值 | 由谁同步 | 是否自动 | CI 是否断言 | 备注 |
|---|---|---|---|---|---|---|
| 1 | `version.json:3-4` | `130` / `1.3.0` | — （源头） | — | 解析 + 非空校验 | 唯一来源 |
| 2 | `android/app/build.gradle:27-28` | `130` / `'1.3.0'` | `sync-version.sh:97-108` | ✅ 是 | ✅ `build.yml:177-180` | **sed 无锚点断言**（BLD-04），格式变则静默失败 |
| 3 | `.../CrashLog.java:296` | `version: 1.3.0 (" + 130 + ")` | `sync-version.sh:112-115`（`sed_file`） | ✅ 是 | ✅ `build.yml:193-195` | 带断言，稳 |
| 4 | `.../RippleApp.java:28` | `version=1.3.0(130)` | `sync-version.sh:118-121`（`sed_file`） | ✅ 是 | ✅ `build.yml:196-198` | 带断言，稳 |
| 5 | `app/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `sync-version.sh:127-130`（`sync_file` 整文件覆盖） | ✅ 是 | ✅ `build.yml:182-190` | 生成物，勿手改 |
| 6 | `app/sw.js:1` | `'ripple-130'` | `sync-version.sh:137-146` | ✅ 是 | ✅ `build.yml:202-212` | **sed 无锚点断言**（BLD-04），格式变则静默失败 |
| 7 | `android/app/src/main/assets/www/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `build-apk.sh:65-67`（`cp -r app`） | ✅ 是（间接） | ❌ 不检查（构建产物） | 已被 `.gitignore:4` 忽略，未入库 ✅ |
| 8 | `android/app/src/main/assets/www/sw.js:1` | `'ripple-130'` | 同上 | ✅ 是（间接） | ❌ | 同上 |
| 9 | `desktop/src-tauri/tauri.conf.json:4` | `"1.3.0"` | `desktop/build-frontend.sh:72-86` | ✅ 是 | ⚠️ 断言恒真（BLD-02） | 决定 `Ripple_<ver>_amd64.deb` 等产物名 |
| 10 | `desktop/src-tauri/Cargo.toml:3` | **`"1.2.3"`** | **无人同步** | ❌ **否** | ❌ 不检查 | **漂移**（BLD-01） |
| 11 | `desktop/src-tauri/Cargo.lock:3069`（`ripple-desktop`） | **`"1.2.3"`** | **无人同步** | ❌ **否** | ❌ 不检查 | **漂移**（BLD-01） |
| 12 | `desktop/dist/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `build-frontend.sh:27`（`cp -r app/*`） | ✅ 是（间接） | ❌ 不检查（构建产物） | 已被 `.gitignore:63` 忽略，未入库 ✅ |
| 13 | Release 资产名 `Ripple-1.3.0.apk` | `1.3.0` | `build.yml:289-293`（从 `Ripple-$VN-debug.apk` 改名） | ✅ 是 | — | 实测与 version.json 一致 |
| 14 | Release 资产名 `Ripple_1.3.0_amd64.deb` / `.AppImage` / `_x64-setup.exe` | `1.3.0` | tauri 用 `tauri.conf.json` 的 version 命名 | ✅ 是 | — | 实测 6 件产物齐全 |
| 15 | Release 资产名 `Ripple-1.3.0-linux-x86_64.tar.gz` / `-windows-x64.zip` | `1.3.0` | `desktop-build.yml:234`（读 version.json）+ `:253/:257` | ✅ 是 | — | 与 #9/#10 无关，只读 version.json ✅ |
| 16 | Release tag `v1.3.0` | `v1.3.0` | `build.yml:287`（`tag=v$VN`） | ✅ 是 | ❌ **不校验指向哪个 commit** | **指向 1.2.3 提交**（BLD-06） |
| 17 | Git tag `v1.3.0` → commit | `e3f1cd2` | 无脚本创建（`gh release create` 建） | — | ❌ | **该提交 version.json = 123/1.2.3**（BLD-06） |
| 18 | `app/manifest.webmanifest` | 无版本字段 | — | — | — | 干净（PWA 不依赖 manifest 版本） |
| 19 | `app/index.html` | 无版本字段（只 `<script src="js/version.js">`） | — | — | — | 干净 |
| 20 | `android/app/src/main/AndroidManifest.xml` | **无** `versionCode`/`versionName` 属性 | `build-apk.sh:96-97` 用 aapt2 `--version-code/--version-name` 注入 | ✅ 是 | — | 设计正确（AGP 8 + aapt2 双路径都由命令行传） |

**一句话结论**：Android 链（#2-#8）完整且有 CI 断言（但两条 sed 缺锚点保护）；桌面链（#9-#11）只有 `tauri.conf.json` 一环被同步，`Cargo.toml`/`Cargo.lock` 两环无人管，且唯一的 CI 断言恒真。**「版本号唯一来源是 version.json」这句话对 Android 成立，对桌面端不成立。**

---

## 已检查且干净的方面

1. **`sync-version.sh` 幂等性 OK**（实测）：版本不变时重跑，六个文件全部打印「已是最新，未改动」，`git diff --stat` 与 `git status --porcelain` 均为空。Lead 已独立确认。
2. **`sync-version.sh` 的解析失败处理 OK**：`version.json` 缺失 / `versionCode` 非数字 / `versionName` 不符合 `^[0-9]+(\.[0-9]+)*$` 三条路径都 `exit 1`，不再静默回退到写死旧版本（R-27 真实修复）。`sed_file()` 的两条 Java 用法确实带「替换后断言」，锚点缺失会 `exit 1`（R-28 对 Java 部分真实修复）。
3. **`build-apk.sh` 的失败处理与保护到位**：SDK/aapt2/android.jar 缺失时提前 `exit 1`；`package` 注入失败有断言（`:90-93`）且在 `aapt2 link` 后用 `dump packagename` 复核产物（`:100-103`）；`debug.keystore` 缺失时**直接报错而不是生成新密钥**（`:128-137`），并给出正确恢复命令 `git checkout -- android/debug.keystore`；注释明确解释「keystore 必须放 `$OUT` 之外长期保留」的历史教训。
4. **`build-apk.sh` 幂等性 OK**：开头的 `rm -rf "$OUT"` 会清掉中间产物；`versionName` 进产物名（`Ripple-$VN-debug.apk`），同版本重跑得到同名同签名的包，可覆盖安装（签名来自入库 keystore，稳定）。
5. **`build.yml` 的产物 glob 与真实产物名匹配**（实测）：`build-apk.sh:139` 产出 `Ripple-$VN-debug.apk` → `build.yml:263/276` 的 `android/build-manual/Ripple-*.apk` 命中；`:289-293` 改名为 `Ripple-${VN}.apk` 后发布。真实 Release 里 `Ripple-1.3.0.apk`（551,279 B）与本地 `android/build-manual/Ripple-1.3.0-debug.apk`（539K）量级一致；解包核对其内置 `assets/www/js/version.js` 是 `{code:130, name:'1.3.0'}`、`assets/www/sw.js` 是 `const CACHE = 'ripple-130'`——**发布的 APK 内部版本与 version.json 完全一致**，这是整条 Android 链最有说服力的端到端验证。
6. **`build.yml` 的 `check` 层覆盖到位**：`node --check` 全量 JS（`:40-43`）、`bash tests/run.sh`（实测 63/63 通过）、aapt2 编译 + link + `javac` 编译校验（`:69-110`）、敏感文件检查（`:127-145`）、构建产物入库检查（`:147-158`）、版本一致性（`:160-213`）、README Java 类数告警（`:112-125`）。其中**「构建产物没有被误提交」用通配 pathspec**（`*.apk` 实测能匹配嵌套路径，我验证过 `git ls-files "*.apk"` 会命中 `deep/nest/foo.apk`），所以这条是真防护。
7. **`build.yml` 的 Release 逻辑有正确的幂等处理**：同 tag 重跑走 `gh release edit + upload --clobber`（`:361-364`），不会因 tag 已存在而失败；CHANGELOG 缺本版段落时有占位文案**并真的落盘**（`:313-322`，注释记录了以前「只 echo 不落盘导致发布打挂」的坑）；签名指纹从**成品 APK** 读而不是从 keystore 猜（`:327-330`，兼容 keytool 的 `SHA256:`/`SHA-256:` 差异）。这些注释都是有效的踩坑记录。
8. **`.gitignore` 与 `git ls-files` 一致、无敏感文件入库**（实测）：受控 101 文件里与「可疑」相关的只有 `android/debug.keystore` 一个，且 `.gitignore:6-11` 有明确注释说明**必须入库**（签名稳定性）+ 原因（否则 CI 每次生成新密钥 → `INSTALL_FAILED_UPDATE_INCOMPATIBLE`）。`.ripple-cookie` / `.ripple-token` / `.tmp-*` 变体（`:13-20`，1.2.2 审查的 U-02 已修）全部已忽略；`android/build-manual/`（2.5 MB）、`desktop/src-tauri/target/`（9.6 MB）、`desktop/dist/`（886K）、`android/app/src/main/assets/www/`（878K）、`desktop/src-tauri/gen/` 全部 `git check-ignore` 命中。**没有任何构建产物被跟踪。**
9. **`desktop/src-tauri/target/` 未入库**：`git ls-files desktop` 只列出 15 个源码/配置/图标文件，`target/` 9.6 MB 全在忽略里。
10. **两个 workflow 的 YAML 语法合法**（实测 `yaml.safe_load`）：`build.yml` → `['check','build']`，`desktop-build.yml` → `['test','frontend','bundle','release']`；触发条件 `['push','pull_request','workflow_dispatch']` 都正确解析。真实的 53 次 run 记录里最近 10 次全部 `completed success`（含 2026-11-22 07:47 的 desktop `workflow_dispatch`），说明当前语法可用。
11. **`build.yml` 的 concurrency / permissions 设置正确**：全局 `contents: read` + 发布 job 单独 `contents: write`（`:22-23`、`:220-221`），最小权限；`concurrency` 按 workflow+ref 取消旧 run（`:17-19`）。
12. **`desktop-build.yml` 的「下载 artifact 后路径是深目录」这个坑被正确识别并处理**：`:327-336` 的注释完整记录了 `merge-multiple: true` 仍会保留 `desktop/src-tauri/target/release/bundle/` 前缀的问题、以及「第一版 `dist/*.deb` 扫不到 + `fail_on_unmatched_files: false` 静默通过」的教训；`:359-369` 用 `find dist -type f \( -name '*.deb' -o -name '*.AppImage' -o -name '*-setup.exe' \)` 递归收拢。配合 `:375-381` 的 `COUNT < 5` 硬失败，**这个具体缺陷（deb/AppImage/exe 被漏掉）确实修好了**——实测 Release 里三件都在。
13. **`.gitignore` 的 Rust/桌面段完整**：`desktop/src-tauri/target/`、`desktop/dist/`、`desktop/src-tauri/gen/`、`**/*.rs.bk`、`Cargo.lock.orig`（`:58-69`），覆盖了 `cargo` + `tauri` 会产生的所有常见中间物。`Cargo.lock` 本身**入库是对的**（`desktop/src-tauri/Cargo.lock` 在受控列表里，对二进制 crate 而言这是推荐做法）。
14. **`.eslintrc.json` 的 `ignorePatterns` 覆盖正确**：`app/js/version.js`（生成物）、`android/`（Java 不需要）、`node_modules/`。若将来启用 ESLint，这几条是必要的。
15. **中英文 5 对文档的语言互链全部有效**（10 条 0 BAD）：`README.md ↔ docs/en/README_en.md`、`CHANGELOG.md ↔ docs/en/CHANGELOG_en.md`、`SECURITY.md ↔ docs/en/SECURITY_en.md`、`CONTRIBUTING.md ↔ docs/en/CONTRIBUTING_en.md`、`CODE_OF_CONDUCT.md ↔ docs/en/CODE_OF_CONDUCT_en.md`（1.2.2 审查标注的 10 条 0 BAD 至今保持）。
16. **`docs/screenshots/` 7 张图全部存在且被 README 正确引用**（7 个路径 0 死链）。
17. **`proguard` 不会破坏 JS 桥**（这一点明确是干净的，虽然规则本身是死配置，见 BLD-09）：两条构建路径都不跑 shrinker；Java 侧无 reflection（`getMethod`/`Class.forName`/`getDeclaredField` 零命中）；JS 桥通过 `addJavascriptInterface(obj, "RippleNative")` 暴露，对象名字符串不受任何重命名影响；`HttpBridge.java` 里 7 个 `@JavascriptInterface` 方法在 `build-apk.sh` 的 `javac`+`d8` 路径下不会被裁剪。**发布的 `Ripple-1.3.0.apk` 里 `classes.dex` 117,376 B 包含全部 11 个类**（APK 解包确认）。
18. **`gradle.properties` 与项目定位一致**：`android.useAndroidX=false` + `android.enableJetifier=false`（`:2-4`），与「不用 AndroidX」的宣称一致；`org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8` 保证中文源码编译。
19. **`settings.gradle` 正确**：`pluginManagement` + `dependencyResolutionManagement` 都指向 google/mavenCentral，`rootProject.name="Ripple"`、`include ":app"`。与 `build.gradle` 的 AGP 8.4.2 声明配套。
20. **代码命令三端一致性干净**（虽然超出构建范围，但与「三端同源」的构建承诺相关）：前端 `call('...')` 22 个命令、Rust match 22 个、Java case 22 个、server.js case 22 个，四份集合**完全相等**（`comm -23`/`comm -13` 双向为空）。CHANGELOG/README 里「20 个命令」的表述偏保守（实际 22），但不是错误方向。

---

## 未能验证的部分

1. **`desktop-build.yml:345-356` 的 `curl` 失灵是否真的导致过「Release 缺 APK」**：我确认了「当前 HEAD 的脚本顺序有缺陷」，也确认了「真实 run 44999791465 的这一步 conclusion=success」。矛盾点在于我**无法读取 Actions 日志的 step stdout**（GitHub API 只返回 step 名称与 conclusion，读日志正文需要 `actions:read` token 或网页登录）。可能解释：该 run 对应的 commit 与 HEAD 不同（`e2853a4`/`4e6d71f` 都在改 release job，`4e6d71f` 之后 `release/` 的创建时机可能变过）。**结论保留为「当前代码有缺陷」，但不确定它是否已造成过一次真实的产物缺失。**
2. **`v1.3.0` tag 指向 `e3f1cd2` 是哪一步造成的**：我确认了 tag→commit 的映射（API `git/ref/tags/v1.3.0`）、该 commit 的 `version.json`（123/1.2.3）、该 commit 顶层树无 `desktop/`。但无法确认是「`gh release create` 在 1.2.3 的 HEAD 上执行」还是「事后手工 rebase/force-push 导致 tag 错位」——没有 Actions 操作日志权限。
3. **`desktop/README.md` 的「本机实测记录（ARM64 Linux）」数据（9 分 44 秒 / 4.9 MB / 窗口 1180×743）**：本机没有可用 Rust 工具链（`cargo` 未安装、`/sdcard` 是 noexec），无法复现。文档里「`/sdcard` 是 noexec」「cargo 生成的 build script 是 0600」这两条与我已知的 DSHBox 环境事实一致（`/sdcard` 确实 noexec），但没有实测确认。
4. **`docs/screenshots/` 的 7 张截图是否代表 1.3.0 界面**：文本手段无法判断图片内容。若截图是 1.2.x 时期，则与 README 描述的左侧导航栏、沉浸标题窗等 1.3.0 改动不符。
5. **`desktop/src-tauri/Cargo.lock` 是否与 `Cargo.toml` 的依赖声明自洽**：本机无 cargo，无法跑 `cargo metadata`/`cargo verify-project`。只做了文本层面的 `ripple-desktop` 版本号比对。
6. **`Ripple_1.3.0_amd64.AppImage`（81 MB）内部是否自带运行时**：`desktop/README.md:288-290` 声称 tar.gz/zip「不带任何运行时」，但未对 AppImage 的体积异常（81 MB vs deb 2.7 MB）做解释。未下载解包核对，属未验证。
7. **`android/build.gradle` 声明 AGP 8.4.2 但仓库无 wrapper**：无法验证「装好 Gradle 8.x 后 `gradle assembleDebug` 能否真的构建成功」（本机无 JDK/Android SDK/Gradle 三者）。只验证了「仓库里确实没有 wrapper 文件」与「文档让用户跑 `./gradlew`」这两个事实。
8. **Windows 侧 `7z`/NSIS 的实际打包行为**：无 Windows 环境，只能依据真实 run 的 step conclusion 判断（`bundle (Windows-x64)` 那一步 success，产物 `Ripple_1.3.0_x64-setup.exe` 2.29 MB 在 Release 里）。
9. **`android/debug.keystore` 的实际内容与密码**：用 `apksigner verify --print-certs` 验证签名需要 Android SDK（本机无）。只核对了「文件存在、是 DER 编码的 PKCS#12/JKS（`head -c 4` → `3082 0a66`）、已入库、`.gitignore` 有注释说明必须入库」。
