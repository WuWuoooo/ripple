# Build / CI / Version / Docs Review Results

- **Review target**: `/sdcard/DSHBox/ripple`, git HEAD `4ef66f3` (`main`), version 1.3.0, 101 tracked files
- **Review scope**: `version.json`, `android/{sync-version.sh,build-apk.sh,build.gradle,app/build.gradle,settings.gradle,gradle.properties,app/proguard-rules.pro}`, `.github/workflows/{build.yml,desktop-build.yml}`, README / CHANGELOG / SECURITY / CONTRIBUTING / CODE_OF_CONDUCT + 5 docs in `docs/en/` + `desktop/README.md`, `.eslintrc.json` / `.prettierrc` / `.editorconfig` / `.gitignore` / `.github/ISSUE_TEMPLATE/*` / `pull_request_template.md`
- **Review method**: read every file line by line; copied with `cp -a` to `/tmp` and actually ran the sync script (including two kinds of stress test: version change and format change); ran `grep` over the whole repo for hard-coded version numbers and judged each site; checked tracking and ignore rules with `git ls-files` / `git check-ignore`; parsed both workflows with Python `yaml` and cross-checked real runs and Release assets against the GitHub API; downloaded the actually published `Ripple-1.3.0.apk`, unpacked it and verified the built-in version
- **Conclusion**: **no blocker**, but **6 high**. The core problems all cluster on one theme — **CHANGELOG and CONTRIBUTING claim "the single source of truth for the version number is version.json, and the build scripts sync it automatically", while the entire desktop version chain newly introduced in 1.3.0 sits completely outside the scripts** (Cargo.toml is stuck at 1.2.3, and CI's "versions match" assertion is always true because a preceding step rewrites the file). On top of that, the release job in `desktop-build.yml` has one missing-directory defect that is silently swallowed, plus 5 cases of docs contradicting reality (including the fact-level problem that the published v1.3.0 tag points at a 1.2.3 commit).

## Summary

| Severity | Items |
|---|---|
| blocker | 0 |
| high | 6 |
| medium | 6 |
| low | 8 |
| info | 7 |
| **Total** | **27** |

**If only 5 get fixed (ordered by benefit/cost)**:

1. **BLD-01 [high]** Bring the desktop into the version sync chain (`Cargo.toml` and `Cargo.lock`'s `ripple-desktop` entry), otherwise the sentence "single source of truth" does not hold for one of the three platforms
2. **BLD-02 [high]** Move CI's "tauri.conf.json version matches" assertion to **before** `build-frontend.sh`; the current order makes that assertion always true (measured: hand-editing it to 9.9.9 still passes)
3. **BLD-03 [high]** `desktop-build.yml:351`: the `curl -o release/...` line needs a preceding `mkdir -p release` (as it stands this line always fails and prints a misleading warning, whether or not the APK exists)
4. **BLD-04 [high]** In `sync-version.sh` the `build.gradle` and `sw.js` sed checks have no anchor assertion: a format change **silently ships a package with the wrong version** (reproduced in measurement), while the matching CI assertion only covers the "already synced" half
5. **BLD-05/BLD-06 [high]** Fix the "the desktop is not part of the Release" wording in README / desktop/README / CHANGELOG that now contradicts reality, and repoint the `v1.3.0` tag at the real 1.3.0 commit (it currently points at a 1.2.3 commit, so source distributions get the old version)

---

## Findings

### BLD-01 [high] The desktop version number sits entirely outside the "single source of truth" chain: Cargo.toml / Cargo.lock are stuck at 1.2.3 (measured)

- Location: `version.json:3-4` (130 / 1.3.0), `desktop/src-tauri/tauri.conf.json:4` (`"version": "1.3.0"`), `desktop/src-tauri/Cargo.toml:3` (`version = "1.2.3"`), `desktop/src-tauri/Cargo.lock:3068-3069` (`name = "ripple-desktop"` / `version = "1.2.3"`)
- Cause: CHANGELOG.md:5-6 and CONTRIBUTING.md:47-50 both say "the single source of truth for the version number is `version.json` in the repository root, and the build scripts sync it automatically". After 1.3.0 introduced the desktop app, the desktop has **two** independent copies of the version number:

  - `tauri.conf.json`'s `version` — written by `desktop/build-frontend.sh:72-86`, **does get synced**
  - the `Cargo.toml` `[package] version` — no script writes it, **never synced**

  Measured (on a `/tmp/ripple-synctest` copy, after changing version.json to 131/1.3.1 and running `bash android/sync-version.sh`):

  ```
  [version] 1.3.1 (131)
        build.gradle: 已同步
        CrashLog.java: 已同步
        RippleApp.java: 已同步
        version.js: 已同步
        sw.js: 已同步
  ```

  All six files were hit, and **not a single file under `desktop/` was touched**. Running `bash desktop/build-frontend.sh` afterwards turns `tauri.conf.json` into 1.3.1, while `Cargo.toml` is still 1.2.3.

- Reproduction:
  ```bash
  cp -a /sdcard/DSHBox/ripple /tmp/rt && cd /tmp/rt
  sed -i 's/"versionCode": 130/"versionCode": 131/; s/"versionName": "1.3.0"/"versionName": "1.3.1"/' version.json
  bash android/sync-version.sh && bash desktop/build-frontend.sh
  grep -n '^version' desktop/src-tauri/Cargo.toml   # → version = "1.2.3"（未变）
  grep -n '"version"' desktop/src-tauri/tauri.conf.json  # → "1.3.1"
  ```
- Impact:
  1. **Credibility**: the very topic of this review is "claims to have a single source of truth for the version number", yet the desktop holds a hard-coded stale version that directly contradicts the 1.3.0 claim; the next review round will cite it as evidence of a "fake fix".
  2. **Technical**: `Cargo.toml`'s `version` goes into the binary metadata (cargo embeds it in the crate metadata and also exposes it as `CARGO_PKG_VERSION` for `env!`). No Rust source currently reads `CARGO_PKG_VERSION` (`grep -rn "CARGO_PKG_VERSION\|version()" desktop/src-tauri/src/` zero hits), so **the version shown to users is correct today** (it goes through `tauri.conf.json` → version.js). This is "latent drift": once someone later follows the cargo convention and adds a `#[command] get_version() -> env!("CARGO_PKG_VERSION")`, the desktop window will show 1.2.3.
  3. The same 1.2.3 in `Cargo.lock` is validated by `--locked` builds, but it matches Cargo.toml, so it does not break the build for now.
- Recommendation: pick one of the two approaches; the first is preferred.
  1. **Bring it into the sync**: append a block at the end of `android/sync-version.sh` (and change the list of 5 in the script comment to 7):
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
     Note that `Cargo.toml`'s `version =` also appears all over `[dependencies]`, so the match must be limited to the `[package]` section (the `0,/.../` above replaces only the first occurrence, which happens to be the line under `[package]`).
  2. **Align in the other direction**: since no code consumes it, `Cargo.toml`'s `version` simply becomes `"1.3.0"`, and CONTRIBUTING's version sync checklist gets an explicit extra line: "`desktop/src-tauri/Cargo.toml`'s `version` must be synced to version.json by hand", and add the matching CI assertion (see BLD-02).
- Note: the Lead independently re-measured and confirmed this item; the evidence agrees.

### BLD-02 [high] CI's "desktop version numbers match" assertion is always true: it runs after the step that rewrites the file (measured)

- Location: `.github/workflows/desktop-build.yml:109-110` (`bash desktop/build-frontend.sh`), `:142-147` ("version number matches version.json"), `desktop/build-frontend.sh:72-86` (rewrites `tauri.conf.json`'s `version`)
- Cause: the steps in the frontend job are ordered "run the assembly script first, then verify the versions match". But the assembly script's fourth duty is precisely **setting `tauri.conf.json`'s version to the value in version.json**:

  ```python
  # desktop/build-frontend.sh:79-83
  if conf.get('version') != ver:
      conf['version'] = ver
      json.dump(conf, open(path, 'w', ...), ...)
  ```

  So by the time the assertion runs, the checked file has just been written to the expected value by the checker itself. That assertion **cannot fail for any input** — including the case it was meant to stop, "someone hand-edited tauri.conf.json to 9.9.9".

- Reproduction (measured):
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
- Impact: this CI protection ("desktop version number matches version.json") effectively does not exist. Both cases it really needs to catch slip through:
  1. Someone hand-edits `tauri.conf.json` directly and forgets version.json (the dirty diff is silently flattened out and CI goes green);
  2. The packaged file name (`Ripple_<ver>_amd64.deb`, taken from tauri.conf.json) disagrees with the Release tag (taken from version.json) — today this only holds because of the step order, but once the rewrite logic above is refactored or deleted, the assertion will still falsely go green.
- Recommendation: split the check into "verify once before the rewrite" plus "verify once after", or simply assert the clean state right after checkout with `git diff --exit-code desktop/src-tauri/tauri.conf.json`:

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

### BLD-03 [high] The `desktop-build.yml` release job is missing `mkdir -p release`: the APK step is bound to fail and gets silently turned into a misleading warning (measured)

- Location: `.github/workflows/desktop-build.yml:345-356` ("fetch the matching Android APK", where `:351` is `curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"`), `:359-367` ("collect the installers", where `:362` is the first `mkdir -p release`)
- Cause: the first time the `release/` directory is created anywhere in the job is **step 359**, yet step 345 already writes into `release/`. `curl -o` does not create parent directories and returns `23` (`Failure writing output to destination`). The script is shaped like this:

  ```bash
  if curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"; then
    echo "✅ 拿到 Android APK"
  else
    echo "::warning::没有找到 v${VN} 的 Android APK，本次只发桌面端产物"
  fi
  ```

  The `if` swallows the exit code, so **the real cause (missing directory) is reported as "there is no APK in the Release"**, and only as a `::warning` rather than an error.

- Reproduction (measured, both failure modes confirmed):
  ```bash
  # 1) 目录不存在时 curl 的行为
  cd /tmp && rm -rf curltest && mkdir curltest && cd curltest
  curl -fsSL -o "release/x.apk" "http://127.0.0.1:1/x"
  # → curl: (23) Failure writing output to destination   （rc=23）
  ls release/   # ls: cannot access 'release/': No such file or directory

  # 2) 目标存在但父目录缺失时同样是 23（不是 404，证明与「APK 不存在」无关）
  ```
- Impact:
  1. **Functionally**: given the step order at the current HEAD, the `curl` in this step necessarily fails on "parent directory does not exist" (rc=23), and the failure is swallowed by `::warning`. **Whether it has already caused a real APK to go missing I could not confirm** — see "Supplementary verification" below: in one real run this step was success, which suggests the commit behind that run had a different script than HEAD. Whatever the history, **the step order in the current code is wrong**, and the failure cause is misreported.
  2. **For troubleshooting**: what the maintainer sees is "no Android APK found for v1.3.0", so they go and check whether the Release has an APK (it does), heading in a completely wrong direction.
  3. Related: `:375-381`'s `COUNT < 5` fallback also counts "the APK was not fetched" into the expected 5, so if an APK really is missing one time, that error's message points at "the collection log in the previous step", which is equally misleading.
- Supplementary verification (important, and it explains the contradiction with the item above): checking the job steps of the real run `44999791465` (desktop workflow_dispatch on the main branch at 2026-11-22 07:47), **the conclusion of "fetch the matching Android APK" is `success`**. Combined with the v1.3.0 Release asset table (see "Areas checked and clean"), this means the APK did make it into the Release. So the only explanation for this step "succeeding" is that **the `release/` directory had already been created by something before that step** — yet there is no such step in the job. More likely, in the commits behind that run (`4e6d71f`/`e2853a4`) the `curl` was written differently from the current HEAD (`e2853a4`'s commit message is exactly "fix deb/AppImage/exe being dropped on release", i.e. the release job was changed that round). **I cannot confirm this from the Actions log body (no token; I can only read job/step status, not step stdout), so I mark it "unconfirmed"**: whatever the history, it is certain that the current HEAD's script order is defective.
- Recommendation: move the `mkdir` up to the job's first shell step, or patch it in place:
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

### BLD-04 [high] In `sync-version.sh` the two sed calls for `build.gradle` and `sw.js` have **no anchor assertions**, so a format change silently ships a package with the wrong version (reproduced in measurement)

- Location: `android/sync-version.sh:97-108` (build.gradle), `:137-146` (sw.js)
- Cause: the same script has two styles. `sed_file()` (`:70-95`) **does assert** (grep the expected string first, grep again after replacing, `exit 1` on failure) and is used for CrashLog.java / RippleApp.java. But `build.gradle` and `sw.js` go through another **manual branch**: it only compares `_old` against `_new`, and if they are equal it prints "already up to date, unchanged" and `exit 0`.

  ```bash
  # sync-version.sh:100-107
  _new="$(printf '%s\n' "$_old" | sed "s/versionCode [0-9]\+/versionCode $VC/; s/versionName '[^']*'/versionName '$VN'/")"
  if [ "$_old" = "$_new" ]; then
    echo "      build.gradle: 已是最新，未改动"      # ← sed 完全没命中时，也走到这里
  ```

  The chain is: sed misses → content unchanged → prints "already up to date" → exit code 0 → the build continues. **This is exactly the opposite of the "exit with an error as soon as the format changes" promised in the R-28 comment** (R-28 only covered `sed_file`, not these two hand-written branches).

- Reproduction (both sites measured):

  **A. `build.gradle` switched to the Kotlin/Groovy `=` form**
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

  **B. The `CACHE` line in `sw.js` uses double quotes**
  ```bash
  sed -i '1s/.*/const CACHE="ripple-130";/' app/sw.js
  sed -i 's/"versionCode": 130/"versionCode": 133/; s/"versionName": "1.3.0"/"versionName": "1.3.3"/' version.json
  bash android/sync-version.sh; echo "EXIT=$?"
  #       sw.js: 已是最新，未改动        ← 假的
  # EXIT=0
  head -1 app/sw.js
  # const CACHE="ripple-130";            ← 缓存名停在 130
  ```
- Impact: this is the class of failure that has **already been classified as blocker-level consequence** in this project (CHANGELOG 1.2.2/1.2.3 repeatedly stress "if the SW cache name does not follow versionCode, the whole app silently freezes at the old version"). The current format happens to line up, so it is harmless today, but:
  1. `build.gradle` is an **optional build path** (CONTRIBUTING.md:7-11 says explicitly "it is only optional configuration"), so the maintainer may switch it to the more idiomatic form at any time (`versionCode = 130` is the form AGP officially recommends);
  2. Once it hits, packages produced by `build-apk.sh` **are not affected** (it passes the value via aapt2's `--version-code`), but anyone building through the Gradle path gets a "1.3.2" package with versionCode 130 + CACHE `ripple-130` — CI's `版本号一致性` step **can** catch it (it has its own grep assertions), but only in CI; local builds stay silent.
  3. It directly contradicts what CHANGELOG/CONTRIBUTING promise ("these replacements all carry assertions: if the anchor is missing or the result does not match after replacement, exit with an error" — CONTRIBUTING.md:65-66).
- Recommendation: change these two blocks to use `sed_file()`, or add assertions in place (smallest change):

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

  It is also worth adding a **self-test** to `sync-version.sh` (under `tests/`, building fixtures with `mktemp -d` and running both formats), so that "the assertion really does fire" has regression protection too.

### BLD-05 [high] README / desktop/README still say "the desktop is not part of the public Release / in validation", which contradicts the published v1.3.0

- Location: `README.md:189` (`desktop/ ← 桌面端（Tauri）—— 验证中`), `README.md:228` (`**桌面端**（`desktop/`，验证中）`), `desktop/README.md:6-10` (`⚠️ 当前状态：验证阶段 / 本目录在 feat/desktop-tauri 分支上开发 / 产物只上传为 Artifacts / 不进公开 Release`), `CHANGELOG.md:10-15` (`## 未发布 · 桌面端（Tauri）验证分支 / 这一节对应 feat/desktop-tauri 分支，不在任何 Release 里`), `docs/en/README_en.md:200` (`**The desktop client** (`desktop/`, in validation)`)
- Cause: the commit message of HEAD `4ef66f3` is "docs: fix the outdated 'the desktop is not part of the public Release' statement in the 1.3.0 section", but **only two lines were changed: CHANGELOG.md:83 and docs/en/CHANGELOG_en.md:22** (`git show 4ef66f3 --stat` confirms `2 files changed, 2 insertions(+), 2 deletions(-)`). The same statements in README / desktop/README / the "unreleased" section at the top of CHANGELOG were all missed.
- Evidence (real Release assets, GitHub API `repos/WuWuoooo/ripple/releases/tags/v1.3.0`):

  ```
  Ripple-1.3.0-linux-x86_64.tar.gz      2,628,733
  Ripple-1.3.0-windows-x64.zip         2,533,262
  Ripple-1.3.0.apk                       551,279
  Ripple_1.3.0_amd64.AppImage         81,345,016
  Ripple_1.3.0_amd64.deb               2,757,762
  Ripple_1.3.0_x64-setup.exe           2,286,409
  ```

  Six artifacts, `draft=false`, `prerelease=false`, `published_at=2026-11-22T07:01:25Z`. The desktop artifacts **really are in the public Release**.
- Reproduction: `curl -s https://api.github.com/repos/WuWuoooo/ripple/releases/tags/v1.3.0 | grep -E '"name"|"draft"'`; then compare the original README / desktop/README text at lines `48-52`.
- Impact: reading "in validation / not part of the Release", users conclude "the desktop is not usable yet", even though the Release plainly contains deb/AppImage/setup.exe; conversely, users willing to try are told to fetch Artifacts (login required, expires in 14 days) when they could download straight from the Release. This is a docs error that **directly affects how users obtain the app**.
- Recommendation: unify all four places on the "published with 1.3.0" wording:
  - `README.md:189`: `desktop/ ← 桌面端（Tauri 2）—— 已随 1.3.0 发布，见 desktop/README.md`
  - `README.md:228`: `**桌面端**（`desktop/`）打破了这一条：...` (drop the qualifier)
  - `desktop/README.md:6-10`: `> ℹ️ **发布状态**：自 1.3.0 起随 Android 一起发布在同一个 Release（deb / AppImage / tar.gz / NSIS / zip）。包未做代码签名，首次运行需按下面「未签名包怎么打开」处理。`
  - The whole "unreleased · desktop (Tauri) validation branch" block at CHANGELOG.md:10-15 should be deleted (its content is already merged into the 1.3.0 section; keeping it only does harm)
  - `docs/en/README_en.md:200`: drop `in validation` as well

### BLD-06 [high] The published v1.3.0 source tag points at a 1.2.3 commit (`version.json` = 123/1.2.3, no `desktop/` directory)

- Location: GitHub tag `v1.3.0` → commit `e3f1cd2` (commit message `1.2.3`); `git rev-list -n1 v1.3.0` locally does not exist (no such tag locally), and the remote `git ls-remote --tags origin` shows `v1.2.3` and `v1.3.0` **pointing at the same SHA `e3f1cd2`**
- Cause: the object of `repos/.../git/ref/tags/v1.3.0` is `e3f1cd2` (type=commit, not an annotated tag). The official 1.3.0 release commit is `ecd1eaa` (`release: 1.3.0`, version.json = 130/1.3.0). The release flow in `android/build.yml` is `gh release create "v$VN"` (`:366-371`), which **only builds the tag name from `version.json` and never checks which commit that tag points at** (`grep -n "rev-parse" .github/workflows/build.yml` zero hits). So the `v1.2.3` created for the first 1.2.3 release and the later v1.3.0 tag collided — more precisely, the `v1.3.0` tag was created on the 1.2.3 commit.
- Reproduction:
  ```bash
  git ls-remote --tags origin | grep -E 'v1\.2\.3|v1\.3\.0'
  # e3f1cd2...  refs/tags/v1.2.3
  # e3f1cd2...  refs/tags/v1.3.0      ← 同一个 SHA
  # 远端该 tag 的 version.json：
  curl -s "https://api.github.com/repos/WuWuoooo/ripple/contents/version.json?ref=v1.3.0" | python3 -c "import json,sys,base64;print(base64.b64decode(json.load(sys.stdin)['content']).decode())"
  # → "versionCode": 123, "versionName": "1.2.3"
  # 远端该 tag 的顶层树（GitHub API /contents/?ref=v1.3.0）：无 desktop/
  ```
- Impact:
  1. **Anyone "building 1.3.0 from source" gets 1.2.3** — GitHub's `Code → Download ZIP` and `archive/refs/tags/v1.3.0.tar.gz` are all 1.2.3 content: no `desktop/`, no `qrcode.js`, none of the 1.3.0 changes. Yet the README tells users to "build from source", and the CHANGELOG has a full 1.3.0 description.
  2. **Traceability breaks**: the 6 binary artifacts in the v1.3.0 Release were not produced from the source the tag points at (the APK was built from the `ecd1eaa` line). Any attempt to "reproduce the release artifacts from the tag" will fail.
  3. The core promise of the 1.3.0 delivery (one source tree for all three platforms) does not hold on the "source distribution" path.
- Supplementary note (**the part I could not confirm**): the `v1.3.0` and `v1.2.3` Release objects share an identical `created_at` (`2026-11-21T15:05:22Z`), but `published_at` is `2026-11-21T15:06:34Z` and `2026-11-22T07:01:25Z` respectively. This fits the pattern "create the Release object first (which also creates the tag at the then-HEAD=e3f1cd2), publish the next day". I cannot read the Actions log body, so **I cannot confirm which operation put the tag on 1.2.3**; but the **current state** (tag → 1.2.3 commit, Release → 1.3.0 artifacts) is verified.
- Recommendation:
  1. Fix the tag immediately (this needs the maintainer; I did not touch the remote):
     ```bash
     git tag -f v1.3.0 ecd1eaa          # 指向真正的 1.3.0 发布提交
     git push origin v1.3.0 --force
     ```
     Note that `v1.2.3` should also point at its own commit (right now it points at `e3f1cd2`, whose version.json really is 123/1.2.3, so `v1.2.3` is **correct**; only `v1.3.0` is wrong).
  2. Add a pre-flight assertion to the build job in `android/build.yml`, so "the tag name is right but points at an old commit" cannot happen again:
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
  3. Prefer an **annotated tag** (`git tag -a -m "Ripple $VN" v$VN`) so that `git rev-list -n1` has clear semantics and the tag type is easy to validate.

### BLD-07 [medium] The top-of-file comment in `desktop-build.yml`, the `⚠️ 不进 Release` comment in the bundle job and the job summary all contradict the release job that does exist

- Location: `.github/workflows/desktop-build.yml:3-13` (`定位：**验证阶段不进公开 Release** ... 合并进 main 之后也不会自动发布，仍需要手动 dispatch`), `:153-159` (`⚠️ 产物只作为 Artifact 上传，不进 Release。`), `:281-296` (job summary prints `⚠️ 这是**验证版产物**，只作为 Artifact 保留 14 天，不会进公开 Release`), `:23` (the paths filter says `'.github/workflows/desktop.yml'`, while the real file name is `desktop-build.yml`)
- Cause: the same file has a complete `release:` job (`:298-414`, `if: github.ref == 'refs/heads/main' && github.event_name == 'workflow_dispatch'`, with `softprops/action-gh-release` uploading `release/*`), and yet three places above assert "not part of the Release". The paths filter at `:23` also omits its own real file name (`desktop/README.md:232` even records the lesson "the file name must be changed for GitHub to re-parse it", but the reference was not updated after the rename).
- Impact:
  1. **Maintainers are misled**: reading the comments, one believes Artifacts are the only outlet, and may delete or edit the release job without realizing it will break publishing.
  2. **CI breaks itself**: the wrong path at `:23` means "modify desktop-build.yml itself" does not trigger the desktop workflow (it only runs on `push` branches with a paths hit). After changing this workflow it cannot self-verify — exactly the third pitfall recorded in `desktop/README.md:228-232`.
  3. The job summary (`:287-288`) lies to users once a release has happened; if Artifacts and the Release both exist, it makes people think the Release has nothing.
- Recommendation:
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
  And unify the wording of the `bundle` job summary and the `release` job summary.

### BLD-08 [medium] CI's "version consistency" check does not cover the desktop, and there is no cross-check between `build.yml` and `desktop-build.yml`

- Location: `.github/workflows/build.yml:160-213` (`版本号一致性`, which only validates the five sites `build.gradle` / `version.js` / `CrashLog.java` / `RippleApp.java` / `sw.js`), `.github/workflows/desktop-build.yml:142-147` (only validates `tauri.conf.json`), and neither place **validates `Cargo.toml` / `Cargo.lock`** (`grep -n "Cargo" .github/workflows/desktop-build.yml` zero hits)
- Cause: after 1.3.0 added the desktop, version consistency went from "one chain" to "two disjoint chains" (the Android chain and the desktop chain), and the desktop chain is missing a link (Cargo). On top of that, the `check` job in `build.yml` does run on `feat/desktop-*` branches (`:12`, whose comment explicitly says "the desktop branch must run the Android checks too"), but **the reverse does not hold**: `desktop-build.yml`'s `pull_request` filter only matches `desktop/**` and `app/**` (`:24-27`), so changing `version.json` does not trigger the desktop check and changing `android/` does not either.
- Impact: changes to `version.json` are only validated by the Android side, and the two desktop version copies are unguarded (which is exactly why BLD-01/BLD-02 could survive so long). Conversely, the desktop CI only tests the desktop, and the Android-side "version consistency" protection does not cover the correctness of desktop artifact names.
- Recommendation:
  1. Append desktop assertions at the end of `build.yml`'s `版本号一致性` step (before `:213`), so that **one job covers all three platforms**:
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
  2. Should `desktop-build.yml`'s `push`/`pull_request` paths add `'version.json'` and `'android/**'`? — adding only `version.json` is enough (`:22` already has it, but the `pull_request` half is missing, so add it there).

### BLD-09 [low] The JS-bridge keep rule in `proguard-rules.pro` is a **dead configuration**: the only official build path runs no shrinker, and the Gradle path has `minifyEnabled false`

- Location: `android/app/proguard-rules.pro:1-3` (`-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }`), `android/app/build.gradle:46` (`release { minifyEnabled false }`), `android/build-apk.sh` (no `r8`/`proguard`/`shrink` anywhere, `grep -n "r8\|proguard\|shrink" android/build-apk.sh` zero hits)
- Cause: neither build path does **any** bytecode trimming:
  - `build-apk.sh`: `javac` → `d8`, and d8 only converts to dex, it does not shrink;
  - Gradle: `release.minifyEnabled false`, and the `debug` type does not trim by default either.

  So the rules in `proguard-rules.pro` never execute. The project also has no `@Keep` and no reflection (`grep -rn "getMethod\|Class.forName\|getDeclaredField" android/app/src/main/java` zero hits), so **there is currently no real risk of "proguard breaking the JS bridge"** — this aspect is clean.
- Impact:
  1. Dead configuration misleads: the next maintainer may see this rule and conclude "the R8 scenario has been considered", then when turning on `minifyEnabled true` rely **only** on this rule (except that it only keeps methods — `keepclassmembers` does not keep the class itself, so the class can still be renamed; the object name `RippleNative` exposed by `addJavascriptInterface` comes from the string argument in `w.addJavascriptInterface(new HttpBridge(...), "RippleNative")` and is unaffected by the class name, but if method names get renamed by R8, `@JavascriptInterface` itself makes R8 keep the method names — **this rule is redundant**, R8 has a built-in rule for `@JavascriptInterface`).
  2. The project claims "the build does not depend on Gradle and has no AndroidX", and `proguard-rules.pro` only exists on the Gradle path — it is an "accessory of the optional path", consistent with the "unofficial entry point" positioning of `build.gradle`, but README/CONTRIBUTING never say so.
- Recommendation: pick one, do not leave it vague.
  1. **Delete** `proguard-rules.pro` and the `proguardFiles` line at `build.gradle:50` (and also delete `minifyEnabled false` at `:47` — the default is already false), then add a comment in `build.gradle`: "this project does not use R8/ProGuard; neither build path shrinks; if it is ever enabled, `@JavascriptInterface` is protected by R8's built-in rule and this file is unnecessary".
  2. Or keep it, but add an explanatory header:
     ```
     # ⚠️ 当前两条构建路径（build-apk.sh / Gradle minifyEnabled=false）都不跑 R8，
     #    这个文件目前不生效。保留是为将来若开启 shrinking 时兜底；
     #    @JavascriptInterface 的方法名本身已由 R8 内置规则保护。
     ```

### BLD-10 [medium] Data in `desktop/README.md` and the local measurement notes has drifted with the code (bridge.js line count, LOC, CI status table)

- Location: `desktop/README.md:52` (`desktop/bridge.js ← 这 86 行就是全部适配成本`), `desktop/README.md:300-306` (`## 当前 CI 状态（已验证可用）`, a three-row table, body at 302-306), `desktop/README.md:347` (`一共编了 9 分 44 秒（ARM + 手机，比 x86 慢得多），产物 4.9 MB`)
- Cause:
  - `desktop/bridge.js` measures **287 lines** (`wc -l`), 118 of them non-blank, non-comment effective lines. The doc's 86 lines is a number from an early version; since then large comment blocks were added for window control, `platform: 'desktop'`, the empty-login note, and so on.
  - `grep -n "86 行\|86 lines"` hits both `CHANGELOG.md:23` and `desktop/README.md:52` with the same stale number (the CHANGELOG one is 1.3.0 body text and counts as a historical record, so it may stay; but `desktop/README.md` is **current documentation** and should be fixed).
  - The CI status table at `desktop/README.md:300-306` lists only 3 gates (Rust unit tests / frontend assembly / packaging), while the workflow actually has **4 jobs** (test / frontend / bundle / release), and the release job is a capability added in 1.3.0 that the table omits entirely.
- Reproduction: `wc -l desktop/bridge.js`; compare with `desktop/README.md:52`. `python3 -c "import yaml;print(list(yaml.safe_load(open('.github/workflows/desktop-build.yml'))['jobs']))"` → `['test','frontend','bundle','release']`.
- Impact: the doc gives contributors a wrong expectation that "the porting cost is tiny (86 lines)"; the CI status table omits the publishing stage, which makes people think the desktop still "only produces Artifacts".
- Recommendation: change `desktop/README.md:52` to `← 这 287 行（含注释）就是全部适配成本`; add a row to `:300-306`: `| 发布 | main + workflow_dispatch → 与 APK 同一 Release（deb/AppImage/tar.gz/nsis/zip） | ✅ |`.

### BLD-11 [medium] CHANGELOG and the EN CHANGELOG claim "tests 60 → 79", the measurement shows only 63 (the Lead has independently confirmed)

- Location: `CHANGELOG.md:344` (`- 用例 **60 → 79**（新增 .local 多级拒绝、Host/Origin 一致性、token 有效期与 IP 绑定、上游路径穿越等方向）`), `docs/en/CHANGELOG_en.md:183` (same content in English)
- Cause: measured, `bash tests/run.sh` prints `ℹ tests 63` and `ℹ pass 63`. Counting per file: `tests/lrc.test.js` 38 cases, `tests/server-security.test.js` 25, 63 total. At the 1.2.2 point it was 38 + 22 = 60 (`git show 69ffb29:tests/server-security.test.js | grep -c "^test("` → 22). So the real delta is **60 → 63 (+3)**, not +19.
- Reproduction:
  ```bash
  bash tests/run.sh | grep -E '^ℹ (tests|pass|fail)'
  # ℹ tests 63 / ℹ pass 63 / ℹ fail 0
  for f in tests/lrc.test.js tests/server-security.test.js; do echo "$f: $(grep -c '^test(' $f)"; done
  # tests/lrc.test.js: 38
  # tests/server-security.test.js: 25
  git show 69ffb29:tests/server-security.test.js | grep -c '^test('   # 22
  ```
  The 3 newly added ones (`git diff 69ffb29..HEAD -- tests/server-security.test.js | grep "^+test("`):
  ```
  +test('Host 白名单：.local（mDNS）单标签放行', ...)
  +test('S-01 回归：多级 .local 一律拒（修前是全后缀通配，这些全放行）', ...)
  +test('S-05 回归：非 http(s) scheme 的 candidate 一律拒（修前只比 host，ftp:// 也过）', ...)
  +test('S-06 现状固化：Sec-Fetch-Mode: cors 放行（它是同源 fetch()，不是「跨域」）', ...)
  ```
  Note that there are 4 `+test(` lines here, but the "single-label allowed" one is a **rewrite of 2 existing cases merged into 1**, hence a net increase of 3.
- Impact: users/contributors who check against 79 will find 63; this is the same class of problem that two consecutive review rounds have been chasing in this project ("claims more than it does"). And the number `79` appears in **two documents**, which is a bilingual sync error — harder to spot than a single one.
- Recommendation: change it to `用例 **60 → 63**`, keeping the parenthetical description of the directions (those directions really were added, only the count is not 19). It is also worth printing a summary line in `tests/run.sh` (the current `node --test` already prints `ℹ tests N`, which can be referenced directly), and adding to CONTRIBUTING's "self-check before committing": "the test count written in the CHANGELOG must match `ℹ tests` from `bash tests/run.sh`".

### BLD-12 [medium] In the `docs/en/` English docs, 5 internal links all point at nonexistent files (involving 3 file names)

- Location and evidence:
  - `docs/en/README_en.md:107` → `[SECURITY.md](SECURITY.md)`, target `docs/en/SECURITY.md` **does not exist** (the real one is `SECURITY_en.md`)
  - `docs/en/README_en.md:144` → `[CONTRIBUTING.md](CONTRIBUTING.md#2-打包-apk)`, target does not exist (and the anchor is still Chinese)
  - `docs/en/README_en.md:192` → `[SECURITY.md](SECURITY.md)`, same as above
  - `docs/en/README_en.md:196` → `[CONTRIBUTING.md](CONTRIBUTING.md)`, same as above
  - `docs/en/SECURITY_en.md:22` → `[README.md](README.md#隐私)`, target does not exist
- Cause: the `docs/en/` directory only contains `{CHANGELOG_en,CODE_OF_CONDUCT_en,CONTRIBUTING_en,README_en,SECURITY_en}.md`, no file without the `_en` suffix. When translating zh → en, "point at the Chinese page" was changed to "point at the same directory", but the `_en` suffix was not added to the file names. Verification command:
  ```bash
  cd docs/en && for f in SECURITY.md CONTRIBUTING.md README.md; do
    [ -f "$f" ] && echo "EXISTS $f" || echo "MISSING $f"; done
  # MISSING SECURITY.md / MISSING CONTRIBUTING.md / MISSING README.md
  ```
- Impact: English readers clicking "See SECURITY.md for details" or "read CONTRIBUTING.md" all get 404. A broken entry point to the security doc is especially bad — that README sentence is what steers users to the "install source matters / debug signing" warning.
- Recommendation: use the suffixed relative paths (they are all in the same directory; no `../../` needed):
  ```
  :107  [SECURITY_en.md](SECURITY_en.md)
  :144  [CONTRIBUTING_en.md](CONTRIBUTING_en.md#2-build-the-apk)   # 英文章节标题是 "### 2. Build the APK"（:35），锚点为 #2-build-the-apk
  :192  [SECURITY_en.md](SECURITY_en.md)
  :196  [CONTRIBUTING_en.md](CONTRIBUTING_en.md)
  docs/en/SECURITY_en.md:22  [README_en.md](README_en.md#privacy)     # 中文锚点 #隐私 对英文页无意义
  ```
  It is worth adding a lightweight link check to CI (plain bash is enough, no third-party action) to prevent another drift.

### BLD-13 [medium] `.prettierrc` has an invalid key `insertFinalNewline`, and the config is never enforced by CI or the contribution flow (measured: all 11 files are non-compliant)

- Location: `.prettierrc:9` (`"insertFinalNewline": true`), `.eslintrc.json` (all rules), `CONTRIBUTING.md:118-132` ("self-check before committing" only has `node --check` + `tests/run.sh`), `.github/workflows/build.yml:37-44` (only runs `node --check`)
- Cause (measured):
  ```
  $ npx prettier@3.10.1 --check "app/js/*.js" app/sw.js server.js server-security.js
  [warn] Ignored unknown option { insertFinalNewline: true }.     ← 每检查一个文件都警告一次
  [warn] app/js/lrc.js ...（共 11 个文件）
  [warn] Code style issues found in 11 files. Run Prettier with --write to fix.
  ```
  `insertFinalNewline` **is not a Prettier option** (that is `.editorconfig`'s `insert_final_newline`; the two got mixed up). The repo has no `package.json`, so nothing except `npx prettier` can ever consume `.prettierrc`.
- Impact:
  1. The config is **dead configuration** (the 1.2.2 review's U-03 already reported the same class of problem and suggested "add a lint step to CI, or delete both configs" — this round it is still unchanged, not remediated).
  2. If someone actually runs `prettier --check` now, they get "11 files non-compliant" — because nobody wrote these files with prettier, the style is hand-written. That turns "adopt prettier" into one giant whole-repo formatting diff.
  3. The invalid key makes people think "Prettier adds the trailing newline", which it does not (that is `.editorconfig`'s job, and `.editorconfig`'s `insert_final_newline` is `true`; the two are not equivalent).
- Recommendation: pick one.
  1. **Delete** `.prettierrc` and `.eslintrc.json`, state clearly in CONTRIBUTING that "formatting follows convention: 2-space indent, single quotes, 100 columns (see `.editorconfig`)", and fill in `.editorconfig` whatever prettierrc meant to express (`max_line_length = 100` is a standard editorconfig key).
  2. **Make it effective**: add a minimal `package.json` (containing only `devDependencies.prettier`), add `npx --no-install prettier --check` as a CI step, and remove `insertFinalNewline` from `.prettierrc` (let `.editorconfig`'s `insert_final_newline` handle it). But this pulls in npm dependencies, which conflicts with the project's "no npm dependencies" stance, **not recommended**.
  - Also, **`.prettierrc:9` must be fixed either way** (invalid key).

### BLD-14 [low] `.gitignore:27`'s `dist/releases/` is a dead rule; the real artifact directories use other names

- Location: `.gitignore:27` (the `dist/releases/` entry, under the comment "packaging artifacts (put into Releases, not into the repo)"), `android/build-apk.sh:32` (`OUT="$HERE/build-manual"`), `desktop/build-frontend.sh:18` (`DIST="$HERE/dist"`)
- Cause: no script in the repo writes to `dist/releases/` (`grep -rn "dist/releases" --include="*.sh" --include="*.yml" --include="*.json" .` only hits the `.github/workflows/build.yml` `releases/tag/...` URL concatenation, not a directory). The real artifact directories are `android/build-manual/` (already at `.gitignore:2`) and `desktop/dist/` (already at `.gitignore:63`).
- Impact: no functional impact (one more ignored directory that does not exist), but it is dead configuration left over from an early layout; the three lines `*.apk`/`*.aab`/`*.idsig` (`:28-30`) are effective (`android/build-manual/Ripple-1.3.0-debug.apk.idsig` is indeed covered by `*.idsig`, a path inside build-manual already covered by `:2`, while `*.apk` catches apk files anywhere else).
- Recommendation: delete `.gitignore:27`. If the intent was to ignore "the desktop release collection directory", its real name is the `release/` created temporarily in the workflow (on the runner, never entering the repo), which needs no ignore rule.

### BLD-15 [low] `syncWebAssets` in `android/app/build.gradle` declares no `inputs`/`outputs`: changing one line of Java recopies the entire app/

- Location: `android/app/build.gradle:68-74` (`tasks.register('syncWebAssets', Copy) { ... mustRunAfter 'syncVersion' }`), `:95-97` (`preBuild` dependsOn both)
- Cause:
  ```groovy
  tasks.register('syncWebAssets', Copy) {
      from "${rootDir}/../app"
      into "${projectDir}/src/main/assets/www"
      includeEmptyDirs = false
      mustRunAfter 'syncVersion'   // 只保证「若两者都在任务图里」则 syncVersion 先跑
  }
  ```
  `mustRunAfter` is the right mechanism here (`preBuild` dependsOn both, so they are in the same graph), and that part is fine. But `syncWebAssets` declares no `inputs`/`outputs`, so Gradle cannot do incremental checks — it runs a full `Copy` every time. The source comment at `sync-version.sh:16` stresses "only write back when the content really differs, to avoid dirtying git status", whereas this is an unconditional Copy into `assets/www` (that directory is also in `.gitignore`), so it does not dirty git, it only costs time.
  More notable: `syncVersion` declares `inputs.file version.json` + `outputs.upToDateWhen { false }` (i.e. **always re-runs**), which is correct (the version may change); but `syncWebAssets` has no `inputs` even though `syncVersion` always re-runs, which results in "changing one line of Java recopies the entire app/".
- Impact: incremental builds on the Gradle path (the unofficial entry point) get slower — the opposite direction from the historical problem noted in `R-24` ("incremental builds would skip"), yet the same class: "task inputs and outputs are not declared". No impact on the official `build-apk.sh`.
- Recommendation: declare them so Gradle can skip an unchanged Copy:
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

### BLD-16 [low] In `sync-version.sh`, `sync_file()` overwrites the whole of `app/js/version.js`: any comment or change someone adds there is silently wiped

- Location: `android/sync-version.sh:59-68` (`sync_file`), `:127-130` (`sync_file "$APP/js/version.js" "..."`)
- Cause: `sync_file` replaces the whole file with `printf '%s\n' "$_new" > "$_f"`. For a file like `version.js` that is "generated at build time, do not edit by hand" this is reasonable (the file header comment says so too), but the script **does not check** whether there are local modifications. If someone adds a line to version.js (for example `g.RIPPLE_BUILD = 'ci'`), the next build silently loses it.
- Impact: low. version.js is explicitly a generated artifact (`app/js/version.js:1` comment and the CONTRIBUTING.md:62 table both say "generated at build time, do not edit by hand"). This is a missing guardrail, not a defect.
- Recommendation: no change needed. To harden it, check with `git diff --quiet -- "$_f"` before overwriting and print a warning when it is not clean (do not block, since a fresh CI checkout is always clean and local dirt is normal).

### BLD-17 [low] Both `CONTRIBUTING.md` and `docs/en/CONTRIBUTING_en.md` tell contributors to run `./gradlew assembleDebug`, but the repo has **no Gradle wrapper**

- Location: `CONTRIBUTING.md:54-55` (`Gradle 路径（./gradlew assembleDebug）也调同一个脚本`), `docs/en/CONTRIBUTING_en.md:54` (same), `android/build-apk.sh:6` (`装了 Gradle 的话用 ./gradlew 也一样`), `android/app/build.gradle:8`, `android/sync-version.sh:13`
- Cause: `git ls-files | grep -i gradle` returns only four files: `android/app/build.gradle`, `android/build.gradle`, `android/gradle.properties`, `android/settings.gradle`. **No `gradlew`, no `gradle/wrapper/`**. So that command cannot work on any fresh checkout (unless the machine has a global gradle installed and someone runs `gradle wrapper` by hand).
  This was already reported in the 1.1.0 review (`docs/code_review_record/代码审查_1.1.0.md:785`): "the repo keeps an optional Gradle configuration; build-apk.sh:6 says 'if Gradle is installed, ./gradlew works the same', yet the repo has no wrapper. Three statements contradict each other" — **still not remediated in 1.3.0**.
- Impact: contributors following CONTRIBUTING get `./gradlew: No such file or directory` and may wrongly conclude their environment is broken. This is a case of "wrong docs causing user missteps".
- Recommendation: change the three `./gradlew assembleDebug` occurrences to `gradle assembleDebug` (requires installing Gradle yourself), or state explicitly "first `cd android && gradle wrapper` to generate the wrapper, then use `./gradlew`". At minimum the sentence in `build-apk.sh:6` must change, because it is a **code comment** that will mislead readers for a long time:
  ```bash
  # 装了 Gradle 的话，在 android/ 下 `gradle wrapper && ./gradlew assembleDebug` 也一样
  # （仓库不提供 wrapper，需自行生成）
  ```

### BLD-18 [low] Two URLs in `.github/ISSUE_TEMPLATE/config.yml` are still `OWNER/REPO` placeholders, never replaced with the real repository

- Location: `.github/ISSUE_TEMPLATE/config.yml:4` (`https://github.com/OWNER/REPO/blob/master/README.md`), `:7` (`https://github.com/OWNER/REPO/security/advisories/new`)
- Cause: the real repository URL is `https://github.com/WuWuoooo/ripple` (confirmed by `git remote -v`). Both placeholders were left unreplaced.
- Impact: users clicking the "usage questions / how to use" or "security vulnerability" link in the issue template land on `github.com/OWNER/REPO` → 404. A broken security entry point is especially bad (it should steer people to a private report). Note that `desktop/README.md:267` also has `OWNER/REPO`, but there it is an **example curl command**, so the placeholder is legitimate (though it is still worth replacing so readers do not copy it verbatim).
- Recommendation:
  ```yaml
  contact_links:
    - name: 使用问题 / 怎么用
      url: https://github.com/WuWuoooo/ripple/blob/main/README.md   # 注意分支默认是 main，不是 master
      about: 先看 README，安装、构建、常见问题都在里面
    - name: 安全漏洞
      url: https://github.com/WuWuoooo/ripple/security/advisories/new
      about: 安全问题请走私密报告，不要开公开 issue
  ```
  Related: the branch name in `blob/master/` is wrong too (the remote default branch is `main`, as `git ls-remote origin` shows `refs/heads/main`).

### BLD-19 [low] The self-check list in `.github/pull_request_template.md` does not match reality: it asks contributors to edit `CACHE` in `sw.js` by hand

- Location: `.github/pull_request_template.md:14` (`- [ ] 改了前端 → app/sw.js 的 CACHE 版本已加一`)
- Cause: CONTRIBUTING.md:68-75 states explicitly "**do not** hand-edit `CACHE` in app/sw.js; it is synced automatically by build-apk.sh from versionCode", and CHANGELOG 1.2.2/1.2.3 stress the same point repeatedly. Yet the PR template asks contributors to edit CACHE by hand — the two documents contradict each other.
- Impact: a contributor hand-edits `CACHE` per the PR template, colliding with the value the script writes back (CONTRIBUTING's words: "it gets overwritten on the next build"), producing a pointless diff and a rework; it also hides the real action, "change versionCode in version.json".
- Recommendation: change it to
  ```
  - [ ] 改了前端 → `version.json` 的 `versionCode` 已加一（`app/sw.js` 的 `CACHE` 由构建脚本自动同步，**不要手改**）
  ```

### BLD-20 [low] The "where the problem occurs" dropdown in `bug_report.yml` has no desktop option, and the `placeholder` still only shows an Android version

- Location: `.github/ISSUE_TEMPLATE/bug_report.yml:28-38` (options: `APK（安卓 App）` / `浏览器 / PWA` / `两者都有` / `其他 / 不确定`), `:13-16` (`label: Ripple 版本` / `description: 「我的 → 关于」里显示的版本号` / `placeholder: 例如 1.0.0 · build 100`, the placeholder is at `:16`)
- Cause: 1.3.0 has published three desktop artifacts (deb/AppImage/nsis/zip), but the bug template has no "desktop (Windows / Linux)" option. A user reporting a desktop problem can only pick "other / unsure", and that option carries no information for triage. The placeholder at `:16` is frozen at `1.0.0 · build 100`.
- Impact: desktop problems cannot be filtered or counted by platform; a stale version example may make users think they must fill in a build number like "100" instead of 130.
- Recommendation:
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

### BLD-21 [info] `desktop-build.yml` has a duplicated comment block and a potentially misused `if: always()`

- Location: `.github/workflows/desktop-build.yml:224-228` (two nearly identical "additionally produce a tar.gz / zip" comments), `:230` (`if: always()`)
- Cause: `:224-225` is the old comment and `:226-228` is the new addition; the old one was never deleted, hence the duplication. At `:230` the `if: always()` makes the "bundle attachments" step run even when the preceding `cargo tauri build` failed — in that case `$REL/ripple` does not exist, `cp ... || true` swallows the failure, and then `tar czf ... ripple README.txt` **fails** because `ripple` does not exist (`tar` returns non-zero and `set -e` takes effect) → one more misleading failure on an already failed job.
- Impact: readability, and log noise on failure only (the job had already failed). A cleanup item.
- Recommendation: delete the old comment at `:224-225`; change `if: always()` to `if: success()` (or delete it, success is the default), because bundling the attachments depends on the artifacts of the previous steps.

### BLD-22 [info] In `.eslintrc.json`'s `globals`, the `RIPPLE_VERSION` declaration does not match how it is actually accessed (and the config never runs)

- Location: `.eslintrc.json:25` (`"RIPPLE_VERSION": "readonly"`)
- Cause: the frontend accesses it as `typeof RIPPLE_VERSION !== 'undefined' && RIPPLE_VERSION` (`app/js/app.js:4124`, `:6605`, `:6633`), while `version.js` does `g.RIPPLE_VERSION = {...}` (attached to window). Under `env.browser`, declaring `RIPPLE_VERSION` as a global is right (ESLint does no-undef checks on window properties), so this entry **is not itself wrong**. But since the config never runs (see BLD-13), there is no way to verify whether it is really clean.
- Impact: no practical impact; only that if ESLint is ever enabled, the globals will also need `qrcode.js`'s `RippleQR` and `bridge.js`'s `__TAURI__`, and so on (the current globals list has neither `RippleQR` nor `__TAURI__`), otherwise there will be a batch of no-undef false positives.
- Recommendation: if enabling ESLint, first run `npx eslint app/js server.js` to see the real report and then add the globals; if not, delete it together with BLD-13.

### BLD-23 [info] `CODE_OF_CONDUCT.md` (49 lines) and `docs/en/CODE_OF_CONDUCT_en.md` (48 lines) differ by one line, which is normal (a Chinese paragraph is merged)

- Location: `CODE_OF_CONDUCT.md`, `docs/en/CODE_OF_CONDUCT_en.md`
- Note: checking section by section, both have the same structure (pledge / expected behavior / unacceptable behavior / about copyright and membership content / enforcement / attribution); the line difference comes from Chinese vs English layout, **not from missing content**. Recorded here as "checked and clean"; listed only to show that the bilingual consistency check was done.
- Recommendation: no change needed.

### BLD-24 [info] `.editorconfig`'s `# 行尾两个空格是硬换行` comment pollutes the `trim_trailing_whitespace` value

- Location: `.editorconfig:19` (`trim_trailing_whitespace = false   # 行尾两个空格是硬换行`)
- Cause (measured, parsed with node's `editorconfig` package):
  ```
  # /sdcard/DSHBox/ripple/CHANGELOG.md
  {"trim_trailing_whitespace":"false   # 行尾两个空格是硬换行", ...}
  ```
  The EditorConfig spec **does not support inline comments**; everything right of the equals sign is the value. So the value is not `false`, it is the whole string `"false   # 行尾两个空格是硬换行"`. Behaviorally: callers usually compare it as a string with `=== 'false'`, so false is **not** applied → it falls back to `trim_trailing_whitespace = true` from the previous section (`:8`), i.e. **trailing double spaces in Markdown get trimmed** — exactly what the comment tried to avoid.
- Impact: `README.md:240` (`**编码**：Deepseek V4.1 Flash 1017  `) actually relies on a trailing double space for a hard line break (`grep -cE '  $' README.md` → 1 hit). Any editor that honors `.editorconfig` when saving that file will trim it, merging the "encoding / main review" lines into one. Only one site is affected today, so the real risk is low.
- Recommendation: move the comment to the previous line:
  ```ini
  # Markdown：行尾两个空格是硬换行，不要裁剪
  [*.{md,markdown}]
  trim_trailing_whitespace = false
  ```

### BLD-25 [info] The `7z` used by the `bundle` job in `desktop-build.yml` relies on GitHub preinstalls, which the README's CI pitfall notes do not mention

- Location: `.github/workflows/desktop-build.yml:257` (`7z a -tzip ... > /dev/null`)
- Cause: the Windows runner ships 7z (`C:\Program Files\7-Zip\7z.exe`), but that is an implicit assumption of the GitHub image; the script has no `command -v 7z` check, and `desktop/README.md`'s "CI pitfall notes" do not list it. If the image changes (or on self-hosted runners), this step fails silently (well, `set -e` makes it fail explicitly, but the message is `7z: command not found`).
- Impact: maintainability only.
- Recommendation: add a fallback or an assertion:
  ```bash
  command -v 7z >/dev/null || { echo "::error::7z 不可用"; exit 1; }
  ```
  Or switch to `zip` (Windows runners do not preinstall zip, so 7z is the reasonable choice — keeping 7z and adding the assertion is preferred).

### BLD-26 [info] The paths filter in `desktop-build.yml` lacks `'version.json'` on the `pull_request` branch

- Location: `.github/workflows/desktop-build.yml:19-27` (`push.paths` has `version.json` and `.github/workflows/desktop.yml`; `pull_request.paths` only has `desktop/**`, `app/**`)
- Cause: a PR that changes `version.json` does not trigger the desktop CI. Yet `version.json` is one of the two sources of the desktop version (the other is `tauri.conf.json`).
- Impact: at the PR stage, "version.json changed but tauri.conf.json did not" goes undetected (the frontend job's assertion would flatten it out, see BLD-02, so the real benefit depends on whether BLD-02 gets fixed).
- Recommendation: `pull_request.paths` gets `'version.json'` added.

### BLD-27 [info] The real-device screenshot note at `README.md:40` ("vivo V2425A / Android 17") and the image mtimes in `docs/screenshots/` cannot be verified

- Location: `README.md:38-40` (`<img src="docs/screenshots/notification.png" ...>`, `> 真机截图：vivo V2425A / Android 17`)
- Note: all 7 images exist under `docs/screenshots/` (`git ls-files docs/screenshots` → eq/home/lyrics/notification/options/player/sblyric, 7 PNGs in total), and all 7 paths referenced by the README resolve, no dead links. Whether the screenshots show the 1.3.0 UI (left nav rail, immersive title bar and other 1.3.0 changes) **cannot be verified by textual means** and is marked "unconfirmed". If they are from an older version, they will disagree with the README's "left nav rail" and similar descriptions.
- Recommendation: after the big 1.3.0 redesign (left rail, window buttons, 5 quality tiers, 6 playback modes), it is worth re-shooting a set of screenshots and checking they still represent the current UI.

---

## Version sync matrix (each site × auto-synced or not × current value)

| # | Location | Value | Synced by | Automatic | CI asserts | Note |
|---|---|---|---|---|---|---|
| 1 | `version.json:3-4` | `130` / `1.3.0` | — (source) | — | parsed + non-empty check | single source of truth |
| 2 | `android/app/build.gradle:27-28` | `130` / `'1.3.0'` | `sync-version.sh:97-108` | ✅ yes | ✅ `build.yml:177-180` | **sed has no anchor assertion** (BLD-04), silently fails on format change |
| 3 | `.../CrashLog.java:296` | `version: 1.3.0 (" + 130 + ")` | `sync-version.sh:112-115` (`sed_file`) | ✅ yes | ✅ `build.yml:193-195` | has assertions, solid |
| 4 | `.../RippleApp.java:28` | `version=1.3.0(130)` | `sync-version.sh:118-121` (`sed_file`) | ✅ yes | ✅ `build.yml:196-198` | has assertions, solid |
| 5 | `app/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `sync-version.sh:127-130` (`sync_file` overwrites the whole file) | ✅ yes | ✅ `build.yml:182-190` | generated, do not hand-edit |
| 6 | `app/sw.js:1` | `'ripple-130'` | `sync-version.sh:137-146` | ✅ yes | ✅ `build.yml:202-212` | **sed has no anchor assertion** (BLD-04), silently fails on format change |
| 7 | `android/app/src/main/assets/www/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `build-apk.sh:65-67` (`cp -r app`) | ✅ yes (indirect) | ❌ not checked (build artifact) | already ignored by `.gitignore:4`, not in the repo ✅ |
| 8 | `android/app/src/main/assets/www/sw.js:1` | `'ripple-130'` | same as above | ✅ yes (indirect) | ❌ | same as above |
| 9 | `desktop/src-tauri/tauri.conf.json:4` | `"1.3.0"` | `desktop/build-frontend.sh:72-86` | ✅ yes | ⚠️ assertion always true (BLD-02) | determines artifact names like `Ripple_<ver>_amd64.deb` |
| 10 | `desktop/src-tauri/Cargo.toml:3` | **`"1.2.3"`** | **nobody syncs it** | ❌ **no** | ❌ not checked | **drift** (BLD-01) |
| 11 | `desktop/src-tauri/Cargo.lock:3069` (`ripple-desktop`) | **`"1.2.3"`** | **nobody syncs it** | ❌ **no** | ❌ not checked | **drift** (BLD-01) |
| 12 | `desktop/dist/js/version.js:3` | `{ code: 130, name: '1.3.0' }` | `build-frontend.sh:27` (`cp -r app/*`) | ✅ yes (indirect) | ❌ not checked (build artifact) | already ignored by `.gitignore:63`, not in the repo ✅ |
| 13 | Release asset name `Ripple-1.3.0.apk` | `1.3.0` | `build.yml:289-293` (renamed from `Ripple-$VN-debug.apk`) | ✅ yes | — | measured, matches version.json |
| 14 | Release asset names `Ripple_1.3.0_amd64.deb` / `.AppImage` / `_x64-setup.exe` | `1.3.0` | tauri names them from the version in `tauri.conf.json` | ✅ yes | — | measured, all 6 artifacts present |
| 15 | Release asset names `Ripple-1.3.0-linux-x86_64.tar.gz` / `-windows-x64.zip` | `1.3.0` | `desktop-build.yml:234` (reads version.json) + `:253/:257` | ✅ yes | — | unrelated to #9/#10, only reads version.json ✅ |
| 16 | Release tag `v1.3.0` | `v1.3.0` | `build.yml:287` (`tag=v$VN`) | ✅ yes | ❌ **does not check which commit it points at** | **points at the 1.2.3 commit** (BLD-06) |
| 17 | Git tag `v1.3.0` → commit | `e3f1cd2` | no script creates it (made by `gh release create`) | — | ❌ | **that commit's version.json = 123/1.2.3** (BLD-06) |
| 18 | `app/manifest.webmanifest` | no version field | — | — | — | clean (the PWA does not depend on a manifest version) |
| 19 | `app/index.html` | no version field (only `<script src="js/version.js">`) | — | — | — | clean |
| 20 | `android/app/src/main/AndroidManifest.xml` | **no** `versionCode`/`versionName` attributes | injected by `build-apk.sh:96-97` via aapt2 `--version-code/--version-name` | ✅ yes | — | correct by design (both the AGP 8 and aapt2 paths pass them on the command line) |

**One-line conclusion**: the Android chain (#2-#8) is complete and has CI assertions (though two sed sites lack anchor protection); in the desktop chain (#9-#11) only the `tauri.conf.json` link is synced, the `Cargo.toml`/`Cargo.lock` links are unmanaged, and the only CI assertion is always true. **The sentence "the single source of truth for the version number is version.json" holds for Android and does not hold for the desktop.**

---

## Areas checked and clean

1. **`sync-version.sh` idempotency is OK** (measured): re-running with an unchanged version prints "already up to date, unchanged" for all six files, and both `git diff --stat` and `git status --porcelain` are empty. The Lead has independently confirmed.
2. **`sync-version.sh` failure handling on parse errors is OK**: all three paths — `version.json` missing / `versionCode` not a number / `versionName` not matching `^[0-9]+(\.[0-9]+)*$` — `exit 1`, instead of silently falling back to a hard-coded old version (a real R-27 fix). Both Java uses of `sed_file()` really do carry "assert after replacing", and a missing anchor `exit 1`s (a real R-28 fix for the Java part).
3. **`build-apk.sh` failure handling and protection are in place**: it `exit 1`s early when SDK/aapt2/android.jar are missing; package injection failure has an assertion (`:90-93`) and the artifact is re-checked after `aapt2 link` with `dump packagename` (`:100-103`); a missing `debug.keystore` **errors out instead of generating a new key** (`:128-137`), with the correct recovery command `git checkout -- android/debug.keystore`; the comments explicitly record the historical lesson "the keystore must live outside `$OUT` and be kept long term".
4. **`build-apk.sh` idempotency is OK**: the `rm -rf "$OUT"` at the start clears intermediates; `versionName` goes into the artifact name (`Ripple-$VN-debug.apk`), so re-running the same version yields a package with the same name and the same signature that can be installed over the previous one (the signature comes from the checked-in keystore and is stable).
5. **The artifact glob in `build.yml` matches the real artifact names** (measured): `build-apk.sh:139` produces `Ripple-$VN-debug.apk` → `build.yml:263/276`'s `android/build-manual/Ripple-*.apk` hits; `:289-293` renames it to `Ripple-${VN}.apk` before publishing. In the real Release, `Ripple-1.3.0.apk` (551,279 B) is in the same order of magnitude as the local `android/build-manual/Ripple-1.3.0-debug.apk` (539K); unpacking it confirms the built-in `assets/www/js/version.js` is `{code:130, name:'1.3.0'}` and `assets/www/sw.js` is `const CACHE = 'ripple-130'` — **the version inside the published APK matches version.json exactly**, which is the most convincing end-to-end verification of the whole Android chain.
6. **The `check` layer of `build.yml` has good coverage**: `node --check` over all JS (`:40-43`), `bash tests/run.sh` (measured 63/63 passing), aapt2 compile + link + `javac` compile verification (`:69-110`), sensitive file checks (`:127-145`), build-artifact-not-committed checks (`:147-158`), version consistency (`:160-213`), and the README Java class count warning (`:112-125`). Among them, **"build artifacts were not accidentally committed" uses a wildcard pathspec** (`*.apk` really does match nested paths; I verified `git ls-files "*.apk"` hits `deep/nest/foo.apk`), so that one is real protection.
7. **The Release logic in `build.yml` handles idempotency correctly**: re-running the same tag goes through `gh release edit + upload --clobber` (`:361-364`), so it does not fail because the tag already exists; when the CHANGELOG lacks a section for this version there is placeholder text that **is really written to disk** (`:313-322`, and the comment records the earlier pitfall "only echoing without writing to disk broke publishing"); the signing fingerprint is read from **the finished APK** rather than guessed from the keystore (`:327-330`, tolerating keytool's `SHA256:`/`SHA-256:` difference). These comments are effective pitfall notes.
8. **`.gitignore` is consistent with `git ls-files`, no sensitive files committed** (measured): among the 101 tracked files, the only "suspicious" one is `android/debug.keystore`, and `.gitignore:6-11` has an explicit comment saying it **must be committed** (signature stability) plus the reason (otherwise CI generates a new key each time → `INSTALL_FAILED_UPDATE_INCOMPATIBLE`). All `.ripple-cookie` / `.ripple-token` / `.tmp-*` variants (`:13-20`, U-02 from the 1.2.2 review, already fixed) are ignored; `android/build-manual/` (2.5 MB), `desktop/src-tauri/target/` (9.6 MB), `desktop/dist/` (886K), `android/app/src/main/assets/www/` (878K), `desktop/src-tauri/gen/` all hit `git check-ignore`. **No build artifact is tracked.**
9. **`desktop/src-tauri/target/` is not committed**: `git ls-files desktop` lists only 15 source/config/icon files; the 9.6 MB `target/` is entirely ignored.
10. **Both workflows have valid YAML syntax** (measured with `yaml.safe_load`): `build.yml` → `['check','build']`, `desktop-build.yml` → `['test','frontend','bundle','release']`; the triggers `['push','pull_request','workflow_dispatch']` all parse correctly. Of the 53 real run records, the most recent 10 are all `completed success` (including the desktop `workflow_dispatch` at 2026-11-22 07:47), showing the current syntax works.
11. **The concurrency / permissions settings in `build.yml` are correct**: global `contents: read` plus a separate `contents: write` on the release job (`:22-23`, `:220-221`), least privilege; `concurrency` cancels old runs per workflow+ref (`:17-19`).
12. **The "downloaded artifacts land in a deep directory" pitfall in `desktop-build.yml` was correctly identified and handled**: the comment at `:327-336` fully records the problem that `merge-multiple: true` still keeps the `desktop/src-tauri/target/release/bundle/` prefix, and the lesson that "the first version's `dist/*.deb` glob matched nothing and `fail_on_unmatched_files: false` let it pass silently"; `:359-369` recursively collects with `find dist -type f \( -name '*.deb' -o -name '*.AppImage' -o -name '*-setup.exe' \)`. Together with the `COUNT < 5` hard failure at `:375-381`, **that specific defect (deb/AppImage/exe being dropped) really is fixed** — measured, all three are in the Release.
13. **The Rust/desktop section of `.gitignore` is complete**: `desktop/src-tauri/target/`, `desktop/dist/`, `desktop/src-tauri/gen/`, `**/*.rs.bk`, `Cargo.lock.orig` (`:58-69`), covering all the usual intermediates produced by `cargo` + `tauri`. Committing `Cargo.lock` itself **is the right call** (`desktop/src-tauri/Cargo.lock` is in the tracked list, which is the recommended practice for a binary crate).
14. **`ignorePatterns` in `.eslintrc.json` covers the right things**: `app/js/version.js` (generated), `android/` (Java does not need it), `node_modules/`. If ESLint is ever enabled, these entries are necessary.
15. **All language cross-links between the 5 zh/en doc pairs are valid** (10 links, 0 BAD): `README.md ↔ docs/en/README_en.md`, `CHANGELOG.md ↔ docs/en/CHANGELOG_en.md`, `SECURITY.md ↔ docs/en/SECURITY_en.md`, `CONTRIBUTING.md ↔ docs/en/CONTRIBUTING_en.md`, `CODE_OF_CONDUCT.md ↔ docs/en/CODE_OF_CONDUCT_en.md` (the 10 links, 0 BAD noted in the 1.2.2 review still hold).
16. **All 7 images in `docs/screenshots/` exist and are referenced correctly by the README** (7 paths, 0 dead links).
17. **`proguard` does not break the JS bridge** (this aspect is explicitly clean, even though the rules themselves are dead configuration, see BLD-09): neither build path runs a shrinker; there is no reflection on the Java side (`getMethod`/`Class.forName`/`getDeclaredField` zero hits); the JS bridge is exposed via `addJavascriptInterface(obj, "RippleNative")`, and the object name string is immune to any renaming; the 7 `@JavascriptInterface` methods in `HttpBridge.java` are not trimmed on the `build-apk.sh` `javac`+`d8` path. **In the published `Ripple-1.3.0.apk`, `classes.dex` is 117,376 B and contains all 11 classes** (confirmed by unpacking the APK).
18. **`gradle.properties` matches the project's positioning**: `android.useAndroidX=false` + `android.enableJetifier=false` (`:2-4`), consistent with the "no AndroidX" claim; `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8` ensures Chinese sources compile.
19. **`settings.gradle` is correct**: both `pluginManagement` and `dependencyResolutionManagement` point at google/mavenCentral, with `rootProject.name="Ripple"` and `include ":app"`. It pairs with the AGP 8.4.2 declaration in `build.gradle`.
20. **Command consistency across all three platforms is clean** (outside the build scope, but related to the build promise of "one source for all three"): the frontend has 22 `call('...')` commands, the Rust match has 22, the Java cases 22, and the server.js cases 22 — the four sets are **exactly equal** (`comm -23`/`comm -13` empty in both directions). The "20 commands" wording in CHANGELOG/README is conservative (the real count is 22), but not wrong in direction.

---

## Parts that could not be verified

1. **Whether the broken `curl` at `desktop-build.yml:345-356` has actually ever caused "the Release is missing the APK"**: I confirmed "the step order at the current HEAD is defective" and also that "this step in the real run 44999791465 has conclusion=success". The contradiction is that **I cannot read the step stdout of the Actions log** (the GitHub API only returns step names and conclusions; reading log bodies needs an `actions:read` token or a web login). A possible explanation: the commit behind that run differs from HEAD (`e2853a4`/`4e6d71f` both touched the release job; the timing of `release/` creation may have changed after `4e6d71f`). **The conclusion stays "the current code is defective", but I am not sure whether it has already caused one real missing artifact.**
2. **Which step caused the `v1.3.0` tag to point at `e3f1cd2`**: I confirmed the tag→commit mapping (API `git/ref/tags/v1.3.0`), that commit's `version.json` (123/1.2.3), and that the commit's top-level tree has no `desktop/`. But I cannot determine whether "`gh release create` ran on the 1.2.3 HEAD" or "a later manual rebase/force-push misplaced the tag" — no Actions operation-log access.
3. **The "local measurement record (ARM64 Linux)" data in `desktop/README.md` (9 min 44 s / 4.9 MB / window 1180×743)**: there is no usable Rust toolchain on this machine (`cargo` is not installed and `/sdcard` is noexec), so it cannot be reproduced. The two statements "`/sdcard` is noexec" and "cargo generates build scripts as 0600" are consistent with the DSHBox environment facts I know (`/sdcard` really is noexec), but were not confirmed by measurement.
4. **Whether the 7 screenshots in `docs/screenshots/` represent the 1.3.0 UI**: textual means cannot judge image content. If they are from the 1.2.x era, they disagree with the 1.3.0 changes described in the README, such as the left nav rail and the immersive title window.
5. **Whether `desktop/src-tauri/Cargo.lock` is self-consistent with the dependency declarations in `Cargo.toml`**: no cargo on this machine, so `cargo metadata`/`cargo verify-project` cannot run. Only a textual comparison of the `ripple-desktop` version number was done.
6. **Whether `Ripple_1.3.0_amd64.AppImage` (81 MB) ships its own runtime**: `desktop/README.md:288-290` claims tar.gz/zip "carry no runtime at all", but never explains the AppImage's unusual size (81 MB vs 2.7 MB for the deb). Not downloaded and unpacked, so unverified.
7. **`android/build.gradle` declares AGP 8.4.2 but the repo has no wrapper**: cannot verify "whether `gradle assembleDebug` really builds after installing Gradle 8.x" (this machine has none of JDK/Android SDK/Gradle). Only two facts were verified: "the repo really has no wrapper file" and "the docs tell users to run `./gradlew`".
8. **The actual packaging behavior of `7z`/NSIS on the Windows side**: no Windows environment; can only judge by the step conclusions of the real run (the `bundle (Windows-x64)` step is success, and the artifact `Ripple_1.3.0_x64-setup.exe` at 2.29 MB is in the Release).
9. **The actual contents and password of `android/debug.keystore`**: verifying the signature with `apksigner verify --print-certs` requires the Android SDK (absent here). Only checked that "the file exists, is DER-encoded PKCS#12/JKS (`head -c 4` → `3082 0a66`), is committed, and `.gitignore` has a comment explaining it must be committed".
