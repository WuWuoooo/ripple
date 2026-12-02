# Ripple Code Review Report · 1.3.8

- **Review target**: `repository root`, git branch `main`, HEAD `79a7a8c` (`release: 1.3.8 —— 状态栏歌词原生控制条 + 卡拉OK 染色对齐 + 收起动画对称`), version 1.3.8 (versionCode 138).
- **Review time**: 2026-11-26
- **Review focus** (specified by the user): **code logic/errors, places that affect user experience, and other broader aspects**; every item must give **reproduction steps + the exact error location and line numbers + a suggested fix**.
- **Comparison baseline**: the successive reports `docs/code_review_record/代码审查_1.3.5.md` (52 items) / `_1.3.3.md` / `_1.3.0.md`, the remediation claimed by the 1.3.8 section of the CHANGELOG, and `git diff 78d1d29..HEAD` (1.3.5 → 1.3.8, 52 files +8528/-744).
- **Review scope**:
  - Frontend `app/`: `app.js` 9304, `store.js` 1035, `player.js` 1012, `i18n.js` 698, `netease.js` 747, `lang/en.js` 764, `qrcode.js` 536, `lyricfill.js` 260, `perf.js` 220, `log.js` 130, `lrc.js` 97, `version.js` 4, `sw.js` 151, `index.html` 940, 4 CSS files totaling 3608
  - Android native `android/app/src/main/java/com/ripple/app/*.java` (17 files), `AndroidManifest.xml`, `build-apk.sh`, `sync-version.sh`, `build.gradle`
  - Desktop `desktop/src-tauri/src/*.rs` (main.rs 1263 / netease.rs 621 / weapi.rs 308 / i18n.rs 155), `bridge.js` 572, `lyric.html` 345, `capabilities/*.json`, `build-frontend.sh`
  - Server `server.js` 1468, `server-security.js` 264
  - Build/CI/tests: `scripts/` (3 files), `tests/` (12 test files), `.github/workflows/*.yml`, `version.json`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`
- **Review method**:
  1. **Team lead self-review** (cross-module threads): adversarial testing of the version-consistency guardrail, artifact drift between `app/` and `desktop/dist/`, and an item-by-item check of what 1.3.8 claims against what the code actually does;
  2. **4 sub-reviewers in independent contexts deep-reading in parallel** (frontend / desktop + server / Android + build-CI / tests + guardrails + documentation), each given the constraint "read the 1.3.5 report first to avoid duplicate reports; every item must give file:line + reproduction steps + mechanism + recommendation";
  3. **Team lead re-checked every item against the source**: all cited line numbers were verified with `sed -n 'Np'` (about 120 references); key conclusions were **actually reproduced** locally (jsdom really running the DOM event semantics and the i18n engine, bare node running the real `netease.js`, headless Chrome measuring CSS, fake repositories under `/tmp` to build adversarial samples, real HTTP requests reproducing the CORS wording, real-device evidence from the Download directory).
- **Local environment limitations**:
  - **No JDK / Android SDK** → the Java layer is **source-level analysis, not compile-verified** (but **measured evidence from the real device's Download directory** was obtained);
  - **`cargo 1.75` < the `rust-version = 1.90` required by `tauri 2.12.7`** → the Rust layer is **source-level analysis, not compile-verified** (conclusions involving Tauri/reqwest behavior were evidenced by reading the upstream sources under `~/.cargo/registry/src/` directly);
  - No browser rendering engine → CSS visual effects are source-level inference (key items were verified with local headless Chrome).

---

## 0. At a glance

The core conclusion of this round: **the feature implementation of 1.3.8 itself is of decent quality (the 15 claims in the CHANGELOG were checked item by item: 13 are fully accurate, 2 are accurate but have no guardrail in CI), but the repository's chronic defects — "one set of criteria copied into several copies", "one concept, two implementations", "guardrails that check but do not block" — were all carried into 1.3.8 unchanged, and recurred in three new places.**

| Severity | Count | Mainly concentrated in |
|---|---|---|
| blocker | 4 | i18n pruning misses the `textContent` path (song names/lyrics translated) / the Windows lyric-window fix exists only in a gitignored build artifact / log fragmentation (32 files on the real device) / the third copy of the version criteria |
| high | 17 | perf event dispatch target mismatched / SW deletes the old cache even after a partial install / the desktop lyric-window position is reset every time / the Rust search fallback criteria disagree with Java/Node / `core:default` permissions too broad / server CORS and security headers missing / the macOS build entry is unusable / the CI desktop branch does not cover main |
| medium | 20 | the progress mini-key overwrites the whole save file / `neId` truthiness check drops tracks / the `万` unit is not translated / SW offline first open throws TypeError / REQ_LOCK global serialization / Activity reclamation stops the playback service / the two artifact paths are not equivalent / the list is a dead declaration / the exemption list has no constraint |
| low | 12 | comments contradict the implementation / dead code / dead dependency / doc drift / regex boundary hardening items |
| **Total** | **53 items** | Frontend 19 · desktop + server 19 · Android + build-CI 19 (53 items after deduplication; most were cross-module duplicates merged together) |

> **The item that hurts users most this round is B-1**: in the English UI, **song names and lyrics get translated into English** — `全部` becomes `All`, `深` becomes `Dark`. This directly violates the promise that `app/js/i18n.js` writes in its own file header ("do not translate the content the user is listening to: song name / artist / album / lyrics / comments"), **and 1.3.5's H-1 only fixed half of it**: 1.3.6 added `inSkip()` and wired it into the characterData + attributes paths, **missing only the text-node early return in `walk()`**.
>
> **The most ironic item this round is B-2**: **all three fixes for the Windows "lyric mini-window will not open + cmd black box" problem are written**, but **they exist only in `desktop/dist/`, a build artifact ignored by `.gitignore`**; not a single line of the sources `desktop/bridge.js` and `app/js/app.js` was changed — the next time anyone runs `build-frontend.sh`, the fixes are wiped on the spot.

---

## 1. Four Blockers

### B-1 [blocker] The `inSkip()` pruning in i18n misses the `textContent =` path — 1.3.5's H-1 was only half fixed, and in 1.3.8 song names/lyrics are still translated into English

**Location**

| File | Lines | Role |
|---|---|---|
| `app/js/i18n.js` | `:436` | `if (node.nodeType === 3) { translateTextNode(node); return; }` ← **root cause**: the text-node branch **never calls `inSkip()` at all** |
| `app/js/i18n.js` | `:519-520` | childList branch → `walk(m.addedNodes[a], true)` |
| `app/js/i18n.js` | `:511` | the characterData branch has `if (inSkip(t)) continue;` ← only this one path is guarded |
| `app/js/app.js` | `:2662`, `:2666`, `:2578-2579`, `:1254`, `:3293-3295` | the affected business write points (song name / artist / album / dock / three lines of lyrics) |

**Reproduction steps (team lead measured with jsdom locally, already reproduced)**

```js
// /tmp/verify_i18n.cjs
const fs=require('fs');
const {JSDOM}=require('/tmp/node_modules/jsdom');
const R='仓库根目录';
const dom=new JSDOM(fs.readFileSync(R+'/app/index.html','utf8'),
  {runScripts:'outside-only',pretendToBeVisual:true,url:'http://localhost/'});
const w=dom.window;
w.eval(fs.readFileSync(R+'/app/js/i18n.js','utf8'));
w.eval(fs.readFileSync(R+'/app/js/lang/en.js','utf8'));
w.I18n.setLang('en',true);
w.document.querySelector('#npTitle').textContent='全部';
w.document.querySelector('#npArtist').textContent='深';
w.document.querySelector('#lyrCur').textContent='全部';
setTimeout(()=>{
  console.log('#npTitle  ->', w.document.querySelector('#npTitle').textContent);
  console.log('#npArtist ->', w.document.querySelector('#npArtist').textContent);
  console.log('#lyrCur   ->', w.document.querySelector('#lyrCur').textContent);
},150);
```

**Measured output**

```
#npTitle  -> "All"    *** BUG
#npArtist -> "Dark"   *** BUG
#lyrCur   -> "All"    *** BUG
对照（#mediaHint，普通元素）-> "All"  ← 正常翻译
```

**Mechanism**

`el.textContent = X` produces a **childList** mutation at the DOM level (remove the old text node + insert a new text node), **not** characterData. The childList branch goes through `walk(addedNode, true)`; and the first thing `walk()` does for `nodeType === 3` is `translateTextNode(node); return;` — **the text-node branch never calls `inSkip()` at all**.

So:

| Path | Entry | Does `inSkip` take effect | Result |
|---|---|---|---|
| `innerHTML = ...` | element node → the `nodeType===1` branch of `walk()` (`:439-440`) | ✅ hits `#npTitle` → the whole subtree is skipped | Correct |
| `setAttribute` | the attributes branch (`:525`) has `inSkip(el)` | ✅ | Correct |
| `characterData` | the characterData branch (`:511`) has `inSkip(t)` | ✅ | Correct |
| **`textContent = ...`** | **childList → `walk()` → early return at `:436`** | ❌ **completely bypassed** | **translated** |

1.3.5's H-1 fixed the characterData path; 1.3.6 added `inSkip()` and wired it into both the characterData and attributes paths — **missing only the text-node early return in `walk()`**.

**Impact visible to users**

In the English UI, any song name / artist name / album name that **happens to be a short word in the dictionary** is replaced with English (`全部`→`All`, `深`→`Dark`, `浅`→`Light`, `自动`→`Auto`, `推荐`→`Recommended`, `本地`→`Local`, `在线`→`Online`, `无损`→`Lossless`, `下载`→`Download`, `未知`→`Unknown`…). `lang/en.js` has hundreds of such short words of ≤4 characters.

**Lyrics are hit the same way**: `#lyrCur` is the current line of the three collapsed lyric lines (`app.js:3295`); if the whole line hits a short word, or its tail hits a fragment like ` 分钟`, it gets rewritten — producing mixed Chinese-English text such as `等 30 分钟` → `等 30 min`.

**What the user sees for the song name/lyrics does not match the file actually playing, with no indication at all.**

**Suggested fix (a one-line change, measured effective by the team lead)**

```js
// app/js/i18n.js:436 —— 文本节点也要过 inSkip
function walk(node, isRoot) {
  if (!node) return;
  if (node.nodeType === 3) {
    if (inSkip(node)) return;          /* ★ 新增：祖先在 SKIP_SEL 里就整段不碰 */
    translateTextNode(node);
    return;
  }
  ...
```

**But this one line is not enough — there is another independent gap (see B-1a).**

**Regression tests that must be added**: the whole of `tests/i18n.test.js` has **zero coverage** of `SKIP_SEL` / `inSkip` / `textContent` (grep: 0 hits), so the misjudgement that 1.3.6 "fixed it" cannot be caught by any test. Suggested addition:

```js
test('英文态下歌名/艺人/歌词不被翻译（inSkip 剪枝必须覆盖 textContent 通路）', () => {
  // 英文态给 #npTitle / #npArtist / #lyrCur 赋词典里的短词，断言 DOM 里仍是中文
});
```

---

### B-1a [blocker] `#dockTitle` / `#dockArtist` are not in the `SKIP_SEL` list at all — even with the B-1 patch applied, the bottom dock's song name is still translated

**Location**

| File | Lines | Role |
|---|---|---|
| `app/js/i18n.js` | `:71-83` | the `SKIP_SEL` list: contains `#npTitle`/`#npArtist`/`#npMeta`, **does not contain `#dockTitle`/`#dockArtist`** |
| `app/js/app.js` | `:2578-2579` | `$('#dockTitle').textContent = t.title;` / `$('#dockArtist').textContent = t.artist + …` ← the bottom dock song name/artist |
| `app/js/store.js` | `:76-77` | `sbX: -1, sbY: -1` (unrelated to this item, but see H-3) |
| `app/index.html` | `:730-731` | `<b id="dockTitle">未在播放</b>` / `<span id="dockArtist">选择一首歌开始</span>` |

**Reproduction steps (team lead measured: still reproduces after the B-1 patch is applied)**

```js
// 同一份 jsdom 脚本，把 i18n.js 换成打了补丁的版本（:436 加 inSkip）
w.document.querySelector('#dockTitle').textContent='全部';
w.document.querySelector('#dockArtist').textContent='深';
// → 实测输出：dockTitle: "全部"->"All"   dockArtist: "深"->"Dark"
```

**Measured output (after the B-1 patch)**

```
[未打补丁(现状)]  dockTitle: "全部"->"All"   dockArtist: "深"->"Dark"
[已打补丁]        dockTitle: "全部"->"All"   dockArtist: "深"->"Dark"   ← 仍然被翻译
```

**Mechanism**

This is a **second root cause, independent of B-1**. `#npTitle` (the playback-page song name) is in `SKIP_SEL`; `#dockTitle` (the bottom dock song name) is **not**. The B-1 patch only makes `inSkip()` take effect — but `inSkip()` cannot find the `#dockTitle` ancestor, so the text is translated all the same.

**Why this gap survived**: when fixing H-1 in 1.3.5, only the three playback-page elements `#npTitle`/`#npArtist`/`#npMeta` were added, **without taking inventory of "all containers that display remote data"**, while the first maintenance rule in the `SKIP_SEL` comment (`:60-69`) says exactly "**only list selectors that really exist**" — the list itself is right, it simply **misses an entry**.

**Impact visible to users**

In the English UI, **the bottom dock's song name/artist** is translated into English. What the user sees for the song name does not match the file actually playing.

**Suggested fix**

```js
// app/js/i18n.js:71-83 —— SKIP_SEL 补两项
'#npTitle', '#npArtist', '#npMeta',          // 播放页歌名/艺人
'#dockTitle', '#dockArtist',                 // ★ 底部 dock 歌名/艺人（1.3.8 漏）
```

**And add a machine check** (to prevent another miss): add an item to `scripts/check-manifest-consistency.js` — scan every write point of the form `$('#xxx').textContent = <remote data variable>` in `app/js/app.js`, and assert that its selector is in `SKIP_SEL`. This is exactly another recurrence of this repository's chronic "one list copied into several copies" problem, this time in i18n.

---

### B-2 [blocker] All three fixes for the Windows "lyric mini-window will not open + cmd black box" **exist only in a gitignored build artifact**, and are wiped by a single build run

**Location**

| File | Lines | Current state |
|---|---|---|
| `desktop/src-tauri/src/main.rs` | — | **does not exist anywhere in the project**: `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]` → the release build is a **console subsystem** = cmd black box |
| `desktop/src-tauri/src/main.rs` | `:790` | `guard.window_ok = ensure_lyric_window(&app, &guard).is_ok();` —— `.is_ok()` **throws away the root cause** inside the `Err(String)` |
| `desktop/src-tauri/src/main.rs` | `:632-712` | the `Err` branch of `ensure_lyric_window` has `i18n::tf("歌词窗口创建失败：{e}")`, but it is **never eprintln'd or written to a log** |
| `desktop/bridge.js` | `:223-235` | the failure branch has **only** `console.warn` → the Windows release build has no console → zero feedback in the UI |
| `app/js/app.js` | — | **does not exist anywhere in the project**: `window.__rippleToast` → the frontend has no way to obtain toast capability |

**Key fact: the fix code is in `desktop/dist/`, but `desktop/dist/` is ignored by `.gitignore`**

```
.gitignore:147  # 由 desktop/build-frontend.sh 从 app/ 复制 + 注入 bridge.js 生成，
.gitignore:148  # 是构建产物而不是源码（改前端只改 app/，不要改这里）
.gitignore:149  desktop/dist/
```

**Reproduction steps (team lead measured: run one build, and every fix disappears)**

```bash
cd /tmp && rm -rf distrebuild && mkdir distrebuild && cd distrebuild
R=仓库根目录
cp -r $R/app ./app && mkdir -p desktop && cp $R/desktop/bridge.js $R/desktop/lyric.html $R/desktop/build-frontend.sh desktop/
cp $R/version.json .
bash desktop/build-frontend.sh 2>&1 | tail -3

echo "=== 组装后 dist/bridge.js 里有 __rippleToast 吗？ ==="
grep -c "__rippleToast" desktop/dist/bridge.js
echo "=== 组装后 dist/js/app.js 里有 __rippleToast 定义吗？ ==="
grep -c "__rippleToast" desktop/dist/js/app.js
```

**Measured output**

```
已注入 bridge.js（在 version.js 之前）
[desktop] 版本 1.3.8 (138)
=== 组装后 dist/bridge.js 里有 __rippleToast 吗？ ===
0                                    ← 修复被抹掉
=== 组装后 dist/js/app.js 里有 __rippleToast 定义吗？ ===
0                                    ← 修复被抹掉
```

**Current contents of `desktop/dist/` (what the complete fix looks like)**

```diff
--- desktop/bridge.js
+++ desktop/dist/bridge.js
-          console.warn('[ripple] 歌词窗口不可用（可能是没有桌面合成器）');
+          console.warn('[ripple] 歌词窗口不可用', lastLyricErr);
+          try {
+            if (typeof window.__rippleToast === 'function') {
+              window.__rippleToast('歌词小窗打不开',
+                '可能是系统缺少 WebView2 运行时，或因缺少桌面合成器；详见日志', 'warn');
+            }
+          } catch (e) { /* 通知失败不该影响主流程 */ }
```

**Mechanism**

`desktop/dist/` is the **output directory** of `build-frontend.sh` (`rm -rf "$DIST"` and then reassemble from `app/` + `desktop/bridge.js`). The developer evidently modified the local build artifact and verified the effect there, but **never wrote the changes back into the source**.

The three missing pieces correspond to the three layers of the symptom:

1. **`main.rs` lacks `windows_subsystem = "windows"`** → the release `.exe` is a console subsystem → the user sees a cmd black box;
2. **`.is_ok()` swallows the Err** → the root cause of "why can't the mini-window be created" **never lands anywhere** (neither in a log nor in the UI);
3. **the frontend never receives a failure signal** → `showLyricOverlay` returns void, so flipping the switch in the frontend does "nothing at all".

**And that fix in `dist/` itself has another new bug**: `desktop/dist/bridge.js:243` references `lastLyricErr`, but this variable **is not declared anywhere in the whole repository** (`grep -rn lastLyricErr` finds only this one occurrence), and `bridge.js` is `'use strict'` (`:17`) → once that branch is reached it is a **`ReferenceError`**. Moreover `main.rs` has **no** `log_line` function either (the comment in `dist/bridge.js` claims "the Rust side writes the failure reason into Ripple-log.txt (see log_line in main.rs)"; that function **does not exist**).

**Impact visible to users**

- A Windows user clicks "Status bar lyrics" → the mini-window does not appear + a cmd black box → **exactly the same symptom as before 1.3.8**;
- When troubleshooting there is **zero on-site evidence**: no failure reason in the logs, no hint in the UI, and the user can only report "I clicked and nothing happened".

**Suggested fix (all three must land in the source)**

1. **`desktop/src-tauri/src/main.rs`** —— at the **very top** of the file (before any item) add:
   ```rust
   #![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
   ```
   `not(debug_assertions)` must be kept, otherwise a local `cargo run` cannot see `eprintln`.
   Also change `:790` to match on the Err and write a log:
   ```rust
   guard.window_ok = match ensure_lyric_window(&app, &guard) {
       Ok(()) => true,
       Err(e) => { eprintln!("[ripple] 歌词窗口创建失败：{e}"); false }
   };
   ```
2. **`desktop/bridge.js:223-235`** —— add a user-visible hint to the failure branch (use the form from `dist`, but **`lastLyricErr` must be declared first**, otherwise strict mode throws ReferenceError directly):
   ```javascript
   }).then(function (ok) {
     if (!ok) {
       try {
         if (typeof window.__rippleToast === 'function') {
           window.__rippleToast('歌词小窗打不开',
             '可能是系统缺少 WebView2 运行时，或因缺少桌面合成器；详见日志', 'warn');
         }
       } catch (e) { /* 通知失败不该影响主流程 */ }
     }
   })
   ```
3. **`app/js/app.js`** —— register the toast entry (in `desktop/bridge.js` before `app.js` sits in an earlier file and cannot reach the `toast` closure):
   ```javascript
   window.__rippleToast = function (title, desc, icon) {
     try { toast(String(title || ''), String(desc || ''), icon || 'warn'); }
     catch (e) { /* 通知失败不该影响主流程 */ }
   };
   ```

**And add one CI assertion**: in `scripts/check-manifest-consistency.js`, check that the contents of `desktop/dist/` are **byte-identical** to the result of reassembling `app/` + `desktop/bridge.js` (to prevent anyone from changing only the build artifact).

---

### B-3 [blocker] 1.3.6's L-15 fix turned "overwrite the log" into "create a new one every time" — the real device has already accumulated **32** `Ripple-log` fragments, and the logs are completely unusable

**Location**

| File | Lines | Role |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/PublicFile.java` | `:79-81` | query condition: `DISPLAY_NAME = ? AND RELATIVE_PATH = ?` |
| same as above | `:87-90` | **`if (who != null && who.equals(owner))`** —— when owner is null, **never reuse** |
| same as above | `:96-102` | `existing == null` → `cr.insert(...)` → MediaStore automatically renames the duplicate to `Ripple-log (1).txt` |

**Reproduction steps (measured on the real device — the files accumulated on the user's vivo V2425A, no SDK needed)**

```bash
ls /sdcard/Download/ | grep -ci Ripple-log        # → 32
ls /sdcard/Download/ | grep -ci Ripple-trace      # → 32
ls /sdcard/Download/ | grep -ci 'Ripple-exit-info' # → 20
ls /sdcard/Download/ | grep -ci 'Ripple-crash'     # → 101
ls -l --time-style=long-iso /sdcard/Download/ | grep 'Ripple-log' | head -3
```

**Measured output**

```
32
32
20
101
-rwxrwx---  1 10000 1023   79 2026-11-17 00:04 Ripple-log.txt
-rwxrwx---  1 10000 1023   78 2026-11-17 00:04 Ripple-log (1).txt
```

**Mechanism**

To fix L-15 of 1.3.5 (overwrite writing hits someone else's file of the same name → `SecurityException` → the log is silently lost), 1.3.6 added a `RELATIVE_PATH` constraint to the query and a rule "if `OWNER_PACKAGE_NAME` is null or not equal to this app → never reuse, go through insert".

The problem is that the `OWNER_PACKAGE_NAME` column **does not exist at all on Android 10 (API 29) and below** (the column was introduced in API 29), and **many ROMs also return null for files their own app created** → `who == null` → `existing` stays null → **every single log write goes through `cr.insert()` and creates a new file**.

MediaStore automatically renames duplicates to `Ripple-log (1).txt`, `(2).txt`… so the semantics of "overwrite writing" **never took effect at all**, and the logs are forever a pile of fragments.

**Impact visible to users**

1. When troubleshooting, opening the "Downloads" directory shows **dozens of fragments of a few dozen bytes each**; `Ripple-log.txt` contains only one line `APP: onCreate start … version=1.2.30(150)` (measured: 79 bytes) —— **the genuinely useful log has been chopped into fragments**;
2. The "log: `Download/Ripple-log.txt`" promised by `CONTRIBUTING.md` and `SECURITY.md` is in practice **misleading**;
3. It keeps piling up on disk (dozens of KB per version, accumulating to the MB level across versions);
4. `LogBridge.cachedPath` (`:210`) is written as `Download/Ripple-log.txt` (while the actual write goes to `Ripple-log (31).txt`) → clicking "View log" on the settings page opens **the wrong file**.

**Relation to 1.3.5's L-15**: 1.3.5 reported "hitting someone else's file of the same name causes a silent failure"; 1.3.6's fix **turned that into "never able to hit its own file → always create a new one"** —— the symptom went from "the log is lost" to "the log is shredded", equally fatal, while **1.3.6's CI was all green** (the checker does not check this path).

**Suggested fix**

```java
// PublicFile.writeMediaStore
Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
        new String[]{ MediaStore.MediaColumns._ID,
                      MediaStore.MediaColumns.RELATIVE_PATH,
                      MediaStore.MediaColumns.OWNER_PACKAGE_NAME },
        MediaStore.MediaColumns.DISPLAY_NAME + "=?",       // ← 不再用 RELATIVE_PATH 过滤
        new String[]{name}, null);
if (c != null) {
  try {
    while (c.moveToNext()) {
      String rp = c.isNull(1) ? null : c.getString(1);
      String who = c.isNull(2) ? null : c.getString(2);
      boolean sameDir = rp != null && (rp.equals(dir) || rp.equals(dir + "/"));
      /* owner 为 null（老系统 / 非本应用写入）时不复用，但也不能因此放弃覆盖：
         「同名 + 同目录」才可能是我们自己上次留下的 */
      if (sameDir && (who == null || who.equals(owner))) {
        existing = ContentUris.withAppendedId(
            MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0));
        break;
      }
    }
  } finally { c.close(); }
}
```

**A more thorough suggestion**: the three **high-frequency** tags `Ripple-log` / `Ripple-trace` / `Ripple-exit-info` should be moved out of MediaStore entirely and go through `getExternalFilesDir` (an app-private directory with no MediaStore renaming mechanism), additionally dropping a copy into Download only on a crash. The root cause is that "**MediaStore is not a filesystem**" was treated as if it were a filesystem.

**One more item along the way (the other half of the same root cause)**: `CrashLog.pruneDownloadFiles(ctx, "Ripple-crash-", 10)` pools by **prefix**, so it wipes all 101 `Ripple-crash-*-exit-info.txt` files from before 1.3.5 (keeping 10) —— including 11 `Ripple-crash-20261124-0629xx-lyric-redraw.txt`, **which are precisely the key evidence for the root cause of the 1.3.3 status-bar lyrics**. The cleanup logic should pool by **semantic tag**, with the old format in its own pool keeping more files.

---

### B-4 [blocker] **The third copy of the version-consistency criteria** —— two CI workflows plus one test file still use the wrong criterion "read the first `version =` in the file", while the fixed `version-facts.js` is never invoked by CI

**Location**

| File | Lines | Criterion |
|---|---|---|
| `.github/workflows/desktop-build.yml` | `:124` | `CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml \| head -1)` ← **the first occurrence** |
| `.github/workflows/build.yml` | `:247` | **the same expression, character for character** ← **the first occurrence** |
| `tests/review-1.3.1.test.js` | `:202` | `const cv = (cargo.match(/^version = "([0-9.]+)"/m) \|\| [])[1];` ← **the third copy** |
| `scripts/version-facts.js` | `:69-78` | `cargoTomlPackageVersion()` —— **the correct in-section lookup** (split the `[package]` section first, then take version) |
| `scripts/version-facts.js` | `:20-21` | the comment claims "`.github/workflows/*.yml` → node scripts/version-facts.js --assert" ← **that behavior does not exist** |
| `android/sync-version.sh` | `:251` | the **write side** is also "change the first occurrence in the file" |
| `android/sync-version.sh` | `:259` | the inline assertion **also reads the first occurrence** → always true |
| `desktop/build-frontend.sh` | `:129-142` | `sync_toml()` uses **the correct in-section lookup** —— **two implementations in the same repository, one right and one wrong** |

**Reproduction steps (team lead measured, adversarial sample constructed)**

```bash
cd /tmp/cargobug2
cat > desktop/src-tauri/Cargo.toml <<'EOF'
version = "1.3.8"

[package]
name = "ripple-desktop"
version = "1.2.0"
EOF

# 复刻 build.yml:247 与 desktop-build.yml:124 的检查逻辑
VN=$(sed -n 's/.*"versionName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' version.json | head -1)
CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml | head -1)
echo "VN=$VN  CV=$CV"
[ "$VN" = "$CV" ] && echo ">>> CI 检查结果: ✅ PASS（绿！）"
```

**Measured output**

```
VN=1.3.8  CV=1.3.8
>>> CI 检查结果: ✅ PASS（绿！）—— 但 [package].version 实际是 1.2.0
```

By contrast: `version-facts.js` correctly reports red for the same file (`[package].version = 1.2.0`).

**Mechanism**

1.3.6 claimed "added `scripts/version-facts.js` as the single version parser (Cargo.toml uses the in-section lookup of `[package]`), and **both the checker and CI call the same parser**" (`CHANGELOG.md:21-24`). **In reality only the checker's `[D]` item calls it** (`scripts/check-manifest-consistency.js:445`). The "version number consistency" block in the two workflows is a hand-written grep/sed/awk **copy** from the 1.3.0 era, never replaced.

`grep -rn "version-facts" .github/` → **empty**.

**Even more dangerous is the write side**: `android/sync-version.sh:251` is still `sed "0,/^version = ..."`, and measurement shows it **writes the version number into the wrong table**:

```
[profile.release]
version = "1.3.8"     ← 写错了表！

[package]
name = "ripple-desktop"
version = "1.3.7"    ← 真正该改的那一处没改
```

For now the closing `version-facts.js --assert` catches it (EXIT=1, the build fails) —— but **this guardrail now depends entirely on one downstream caller**: the condition at `sync-version.sh:297` is `[ -f "$ROOT/scripts/version-facts.js" ] && command -v node`, so **when the file is missing or node is absent the whole re-check is silently skipped**, and the script still `exit 0`.

**Impact visible to users**

As soon as any table with a `version` key appears before `[package]` in `Cargo.toml` (`[profile.release]`, `[workspace.metadata]`, some `[[bin]]`…), the desktop installer package carries the old version number, while **both CI workflows report green**. This is **the third recurrence of the same defect** as 1.3.0's D-02 and 1.3.5's B-1; only the drift point moved from "the Rust upstream path" to "the CI call layer".

**Suggested fix**

1. **Delete the whole version-check block at `build.yml:182-260` and `desktop-build.yml:120-133`**, and replace it with `node scripts/version-facts.js --assert` (the script already supports a CLI mode, with complete 0/1 exit-code semantics);
2. **`tests/review-1.3.1.test.js:202`** —— change it to `require('../scripts/version-facts.js').cargoTomlPackageVersion(cargo)`, or simply delete the assertion (`manifest-consistency.test.js` already covers it);
3. **The Cargo.toml branch at `android/sync-version.sh:249-262`** should use the same in-section lookup as `build-frontend.sh:129-142` (do not copy a third time), and the inline assertion at line 259 should change with it;
4. **`sync-version.sh:297`** —— change the existence check to "file missing ⇒ hard failure";
5. **`version-facts.js:20-21`** —— change the comment to describe reality.

**Suggested additional mechanical protection** (more effective than more assertions): add an item to the checker —— every occurrence of `grep -rn 'version = "' .github/workflows/` must be paired with one `version-facts.js` invocation, so no further copies are made.

---

## 2. Seventeen High

### H-1 [high] `perf.js` dispatches `ripple:perf` on `window`, while `app.js` listens on `document` —— after automatic downgrade the lyric blur layer is never removed

**Location**: `app/js/perf.js:104` (`g.dispatchEvent(new g.CustomEvent('ripple:perf', …))`, `g` = `window`) ↔ `app/js/app.js:6369` (`document.addEventListener('ripple:perf', …)`)

**Reproduction steps (team lead measured)**

```js
// /tmp/verify_perf.cjs —— 裸 DOM 事件语义
w.document.addEventListener('ripple:perf', () => { docFired++; });
w.addEventListener('ripple:perf', () => { winFired++; });
w.dispatchEvent(new w.CustomEvent('ripple:perf'));
console.log('window 派发 -> document 监听 fired=' + docFired + '  window 监听 fired=' + winFired);
```

**Measured output**

```
window.dispatchEvent  -> document 监听 fired=0  window 监听 fired=1
document.dispatchEvent-> document 监听 fired=1  window 监听 fired=1

--- perf.js 真实派发路径 ---
RipplePerf.set("low") 后：html.perf-low = true
  document 监听 fired=0   window 监听 fired=1
  => app.js:6369 的 document.addEventListener 是否被触发: 否 —— 监听器从未触发
```

**Mechanism**: DOM events bubble "from the target upward to window". The target of `window.dispatchEvent()` is window itself, which **only** triggers window's own listeners and never passes the event down to document. 1.3.8 added "broadcast on tier flip" to perf.js (`:82-106`) and added a listener in app.js, but the **target objects on the two sides disagree**, so this path has never taken effect.

**Impact visible to users**: when automatic downgrade takes effect (`perf.js:198-207`, triggered about 5.5 seconds after startup when the measured frame rate is < 45):

1. `html.perf-low` is attached, and the frosted glass / noise / ambient light are all off;
2. but `html.lyr-blur` **is still attached** → in the expanded state every line of lyrics is still an independent `filter:blur` compositing layer (`base.css:1568-1590`, up to 5 tiers), so dozens of lines mean dozens of offscreen layers —— **the whole point of the low-end downgrade is lost, and low-end devices keep dropping frames**;
3. the tier hint on the "Rendering performance" row in the settings page is not refreshed either, so the user does not know they have been downgraded.

This is exactly the case where **the fix itself in 1.3.5's report M-9 fails**.

**Suggested fix (option A recommended)**

```js
// app/js/perf.js:104
g.document.dispatchEvent(new g.CustomEvent('ripple:perf', { detail: { low: low } }));
// 或方案 B：app/js/app.js:6369 改成 window.addEventListener('ripple:perf', …)
```

**And add a machine check**: custom event names across the repository appear in pairs with **matching target objects** (suggest the convention "custom events are always dispatched and listened to on `document`"). The same pattern was copied a second time —— `i18n.js:652`'s `ripple:lang` is also dispatched on window, and it **never had any listener in the first place** (a repo-wide grep finds only the emission, no receiver).

---

### H-2 [high] After `sw.js` was changed to "add one by one", **an install with partial failures is still treated as successful**, and `activate` then deletes the previous complete cache

**Location**: `app/sw.js:40-53` (install: after catching per item it **still** calls `skipWaiting()`) ↔ `app/sw.js:60-65` (activate: **unconditionally deletes all old caches**)

**Mechanism**

| | Old behavior (`addAll`) | New behavior (individual `add`) |
|---|---|---|
| Any URL fails | install rejects → the new SW **does not activate** → the old SW + old cache keep serving | 3 of 20 items failing still counts as "success" → the new SW activates → activate **deletes the old cache entirely** |
| What the user keeps | **complete** offline capability | a **partial** new cache + the old cache is gone |

`caches.open(CACHE)` (`:42`) creates the empty cache **first**, so even if everything fails `install` still resolves → `skipWaiting()` → `activate` deletes as usual.

**Impact visible to users**

- The first time the user goes into airplane mode after upgrading → `js/lyricfill.js` gets 504 → karaoke coloring fails; `js/i18n.js` / `js/lang/en.js` get 504 → **the entire English UI falls back to Chinese**;
- If the network is down on the very first install → `ripple-138` is an **empty cache** while `ripple-137` has been deleted → opening the app offline shows a blank screen directly (`caches.match('./index.html')` at `sw.js:117` returns `undefined` → `respondWith(undefined)` throws a TypeError).

**Suggested fix**

```js
// app/sw.js:40-53
)).then((failed) => {
  const bad = failed.filter(Boolean);
  if (bad.length) {
    console.warn('[sw] 预缓存失败 ' + bad.length + ' 项（其余已缓存）：', bad);
  }
  /* ★ 全部失败时放弃这次安装：让旧 SW 与旧缓存继续服务，
     总比「装上了但缓存是空的」好。 */
  if (bad.length === SHELL.length) throw new Error('[sw] 预缓存全部失败，放弃本次安装');
  return self.skipWaiting();
})
```

And change the deletion in `activate` (`:62`) to **delete only caches older than the current version** (encode the version number in the cache name and compare the sequence numbers).

---

### H-3 [high] On desktop the **lyric-window position is reset to the default every time** —— `want_reset` is always true, so the window "bounces back as soon as the user drags it"

**Location**

| File | Lines | Role |
|---|---|---|
| `desktop/src-tauri/src/main.rs` | `:763-764` | `let want_reset = x.parse::<i32>().map(\|v\| v < 0)… \|\| y…` |
| same as above | `:806-827` | the `want_reset` branch: delete `lyric-pos.json` + `set_position` to the default position + write back |
| `app/js/app.js` | `:7152` | `String(s.sbX == null ? -1 : s.sbX), String(s.sbY == null ? -1 : s.sbY)` ← on desktop **always `"-1"`** |
| `app/js/store.js` | `:76-77` | `sbX: -1, sbY: -1` ← on desktop it stays here forever |
| `app/js/app.js` | `:7504-7523` | `window.__rippleLyricMoved` —— **nothing on desktop ever calls it** |

**Reproduction steps**

```bash
cd 仓库根目录
grep -n "sbX = \|sbY = " app/js/app.js
# → 7517-7518（在 window.__rippleLyricMoved 里）、7682（用户点「恢复默认位置」）
grep -rn "__rippleLyricMoved" desktop/bridge.js desktop/lyric.html desktop/src-tauri/src/*.rs
# → 无匹配
```

→ On desktop `S().sbX` / `S().sbY` **stay at -1 forever** → `app.js:7152` always passes `"-1"` → `"-1".parse()` at `main.rs:763` = `Ok(-1)` → `want_reset` **is always true**.

And `applySbOverlay` has **11 call sites** (`app.js:7393/7457/7467/7521/7632/7641/7655/7673/7683/7688/7951`) —— changing a color, changing the font size, dragging once, or toggling the playback state **triggers a reset every time**.

**Mechanism**: the lyric-window position on desktop **exists only on the Rust side** (`lyric-pos.json` + `LyricState.x/y`) and **never flows back into app.js's `S().sbX/sbY`**. Yet app.js uses `sbX/sbY` to decide "whether to restore the default", so the two sides' understanding of "where the current position is" is **completely disconnected**.

**Impact visible to users**: desktop users **cannot drag the lyric window** —— after a drag ends, `lyric.html` calls `lyric_save_pos` and stores the position, but the next `showLyricOverlay` (even if it only changed a color) bounces it back to the default position. The symptom is "it bounces back as soon as I drag it" and "the position will not save".

**Suggested fix (option 1 recommended)**

```rust
// desktop/src-tauri/src/main.rs:763 —— 只有「x/y 都是负数」且「当前 state 里没有有效位置」才重置
let want_reset = x.trim().parse::<i32>().map(|v| v < 0).unwrap_or(false)
    && y.trim().parse::<i32>().map(|v| v < 0).unwrap_or(false)
    && guard.x < 0 && guard.y < 0;
```

**And add an end-to-end assertion**: drag the lyric window on desktop → wait 2 seconds → trigger `applySbOverlay(true)` once (e.g. change a color) → assert that the window **did not** move.

---

### H-4 [high] Desktop Rust's `search` fallback criteria **disagree** with Java/Node —— the comment claims E-15 is fixed, but the code is missing the `code != 200` half

**Location**: `desktop/src-tauri/src/netease.rs:342-350` (comment + actual criterion) ↔ `server.js:844-846` ↔ `android/.../NeteaseClient.java:519-521`

**All three platforms side by side**

```rust
// netease.rs:345-350 —— 只判断「有没有 result.songs」
let ok = serde_json::from_str::<Value>(&r).ok()
    .and_then(|v| v.get("result").and_then(|x| x.get("songs")).map(|_| ()))
    .is_some();
if ok { return Ok(r); }
```
```js
// server.js:844-846 —— has AND code
const has = !!(j.result && j.result.songs);
const code = typeof j.code === 'number' ? j.code : 200;
if (!has && code !== 200) throw new Error('fallback');
```
```java
// NeteaseClient.java:519-521 —— has AND code
boolean has = j.optJSONObject("result") != null && j.optJSONObject("result").optJSONArray("songs") != null;
if (!has && j.optInt("code", 200) != 200) throw new Exception("fallback");
```

**Mechanism**: the comment on the Rust side says "**and `code != 200`** before falling back to the old endpoint, same wording as Java:331-341" —— but the implementation **only copied the first half**.

When the upstream cloud search is rate-limited it returns `{"result":{},"code":200}` (**this is the most common rate-limit shape upstream** —— code is still 200, only result is empty):

- Java / Node: `has=false` but `code===200` → **no fallback** → returns an empty result (consistent with the APK)
- Rust: `ok=false` → **falls back** → hits the old `search/get` endpoint once → **returns a different batch of data**

**Impact visible to users**: at the same moment, with the same account and the same keyword, **the APK and the web version return empty results while desktop returns a different set of search results**. This is exactly the problem E-15 was meant to eliminate, recurring unchanged on desktop. And desktop makes one extra upstream request on every search (making a second risk-control hit more likely while rate-limited).

**Suggested fix**

```rust
// desktop/src-tauri/src/netease.rs:345
let (has, code) = serde_json::from_str::<Value>(&r).ok().map(|v| {
    let has = v.get("result").and_then(|x| x.get("songs")).is_some();
    let code = v.get("code").and_then(Value::as_i64).unwrap_or(200);
    (has, code)
}).unwrap_or((false, 200));
if has || code == 200 { return Ok(r); }   // 与 server.js:846 / NeteaseClient.java:520 同口径
```

**Suggested additional "three-platform wording consistency" assertion** (extract the three criteria into one truth table) —— this class of defect, "the comment says it changed, the code did not", has appeared at least 3 times.

---

### H-5 [high] On load `store.js` **unconditionally** lets the 12-second-throttled progress mini-key overwrite the whole save file's `lastTrackId` —— a restart resumes the previous track instead of the current one

**Location**: `app/js/store.js:531-537` (`if (typeof prog.lastTrackId === 'string') this.state.settings.lastTrackId = prog.lastTrackId;`) ↔ `app/js/app.js:9021` (`PROGRESS_EVERY = 12000`) ↔ `app/js/app.js:2148` (`Store.set('lastTrackId', track.id)` goes through the rAF-batched **immediate** whole save)

**Mechanism**

The comment at `store.js:531` says "the progress mini-key takes precedence (it is newer than the whole state)" —— that premise **only holds when both keys are produced by the same write**, whereas in reality:

- `Store.set('lastTrackId', X)` (`app.js:2148`) goes through the rAF batching at `store.js:644-675` → writes the **whole** `KEY`, and `settings.lastTrackId` is immediately new;
- `Store.saveProgress()` (`store.js:602-622`) is only called by `rememberProgress()`, which has a **12-second throttle** (`app.js:9035`) **plus** returns directly when `App._restorePending != null` (`app.js:9033`).

So the two are **inconsistent for long stretches**: `KEY` is new, `KEY_PROGRESS` is old. At load time `store.js:533` overwrites unconditionally → **the old value wins**.

**Impact visible to users**

"I was listening to B, but restarting the app takes me back to A" —— and this happens **within the 12-second window after changing tracks**. More insidious: `lastPosition` is overwritten with the old value (A's progress) as well, so "switch to B → kill the process immediately → restart" returns to A with A's position.

Window condition: `App._restorePending != null` (the cold-start restore period) makes `rememberProgress` skip the progress mini-key entirely, so **in every cold-start restore window** the progress mini-key holds the previous round's stale value.

**Suggested fix (let each key mind its own business)**

```js
// app/js/store.js:532-537
if (prog && typeof prog === 'object') {
  /* ★ lastTrackId 由整份存档负责（Store.set 是即时写的），
     进度小键只负责「位置 / 队列 / 下标」这类只有进度才有的字段。
     否则 12 秒节流的旧值会压过即时写入的新值 → 重启回到上一首。 */
  if (Number(prog.lastPosition) >= 0) this.state.settings.lastPosition = Number(prog.lastPosition);
  if (Array.isArray(prog.lastQueue)) this.state.settings.lastQueue = prog.lastQueue.filter((x) => typeof x === 'string');
  if (Number(prog.queueIndex) >= 0) this.state.settings.queueIndex = Number(prog.queueIndex);
}
```

If the progress mini-key must also manage `lastTrackId`, then it must write a **timestamp** and compare old against new instead of overwriting unconditionally.

---

### H-6 [high] `mapSongs()` in `netease.js` uses `t.neId` for a truthiness check —— tracks with `id: 0` are **silently dropped**

**Location**: `app/js/netease.js:387` (`if (t && t.neId) out.push(t);`) ↔ `app/js/netease.js:414` (`neId: s.id`)

**Reproduction steps (team lead measured, loading the real source in bare node)**

```js
const w={}; w.window=w;
w.localStorage={getItem:()=>null,setItem(){},removeItem(){}};
w.navigator={}; w.document={addEventListener(){},querySelector:()=>null}; w.Log={add(){},err(){}};
new Function('window', fs.readFileSync('app/js/netease.js','utf8'))(w);
console.log(JSON.stringify(w.Netease.mapSong({id:0,name:'x'})));
console.log(JSON.stringify(w.Netease.mapSongs([{id:0,name:'x'}])));
```

**Measured output**

```
mapSong({id:0,name:"x"})  -> {"id":"ne_0","source":"online","neId":0,"title":"x",...}
mapSongs([{id:0,name:"x"}]) -> []          ← 被丢掉
```

**Mechanism**: `mapSong()` (`:404`) already has the guard `if (!s || typeof s !== 'object') return null;`, but the filter condition in `mapSongs()` (`:378-390`, the unified mapper added in 1.3.8) uses a **truthiness** test on `t.neId`, and `0` is falsy → tracks with `neId === 0` (and any track whose `id` is missing, giving `neId === undefined`) are dropped wholesale, **with no error and no log**.

Note that `mapSong` returns `id: 'ne_undefined'` for a track with a missing `id` —— that string gets used as a legitimate id, which is more dangerous than `0`.

**Impact visible to users**: when the upstream list contains an entry with `id: 0` or a missing `id` (copyright-restricted placeholders, delisted items), that entry **vanishes into thin air** from search/playlist/recommendations, the list is one item short, and there is no hint at all.

**Suggested fix**

```js
// app/js/netease.js:387
if (t && t.neId !== undefined && t.neId !== null && t.neId !== '') out.push(t);
```

A better approach is to mark missing ids explicitly inside `mapSong()` (`neId: s.id == null ? null : Number(s.id)`), so upper layers can test `t.neId != null`.

---

### H-7 [high] The `万` (ten-thousand) in the i18n dictionary is a Chinese-only unit —— the English UI shows "1.2 `万` likes" and "1.2 `万` comments"

**Location**: `app/js/app.js:4824` (`const fmtN = (n) => (n >= 10000 ? (n / 10000).toFixed(1) + ' 万' : String(n));`) ↔ `:4830` (`TT('{n} 赞', { n: fmtN(c.liked) })`) ↔ `:4840` (`$('#cmtCount').textContent = fmtN(data.total) + ' 条';`)

**Reproduction steps**

```js
const fmtN = (n) => (n >= 10000 ? (n / 10000).toFixed(1) + ' 万' : String(n));
console.log(fmtN(12345));                                    // → "1.2 万"
console.log(w.I18n.T('{n} 赞', { n: fmtN(12345) }));          // → "1.2 万 likes"
```

**Mechanism**: `fmtN` splices `万`, a **Chinese magnitude word**, straight into the number, producing a mixed string. `TT()`'s interpolation happens **after** translation (`i18n.js:205-213`), so `{n}` in the dictionary entry `"{n} 赞": "{n} likes"` is replaced with `"1.2 万"` —— **the magnitude unit itself is never translated**.

`:4840` is even worse: `fmtN(...) + ' 条'` is **string concatenation** that does not go through `TT()`, so the whole string misses the dictionary → falls back to Chinese.

**Impact visible to users**: in the English UI the comment section shows "1.2 `万` likes", "1.2 `万` comments", and "Latest comments · 1.2 `万`". English readers neither understand `万` nor know it means 12000.

**Suggested fix (copy the existing approach in `perf.js` —— `perf.js:125-147` writes a complete sentence pattern for Chinese and English separately, with a comment stating "the numeric unit must change too: Chinese uses `万`, English uses `K px`")**

```js
// app/js/app.js:4824
const isEn = !!(window.I18n && window.I18n.lang === 'en');
const fmtN = (n) => {
  const v = Number(n) || 0;
  if (v >= 10000) return isEn ? (v / 1000).toFixed(1) + 'K' : (v / 10000).toFixed(1) + ' 万';
  return String(v);
};
// app.js:4840 —— 改走 TT 模板，别拼接
$('#cmtCount').textContent = TT('{n} 条', { n: fmtN(data.total) });
// 并在 en.js 补："{n} 条": "{n} comments"
```

While at it, sweep the rest of the repository for other concatenations of the form `+ ' 万'` / `+ ' 条'` / `+ ' 首'`.

---

### H-8 [high] `.c-k` in `SKIP_SEL` holds a **static UI label** rather than remote data —— the home card's "playlist / favorites" tag is always Chinese in the English UI

**Location**: `app/js/i18n.js:77` (`'.gcard', '.c-card', '.c-k',   // 网格卡 / 首页卡片`) ↔ `app/js/app.js:919` (`<div class="c-k">${esc(it.kind || '歌单')}</div>`) ↔ `app/js/netease.js:435` (`kind: p.subscribed ? '收藏' : '歌单'`)

**Reproduction steps (measured)**

```js
const car = w.document.querySelector('#carousel');
car.innerHTML = '<div class="c-card"><div class="c-k">歌单</div></div>';
// → 实测：.c-k inside .c-card = "歌单"    ← 没翻
// 对照：#plKind standalone = "Playlists"  ← 同一个词，单独放就翻了
```

**Mechanism**: the design intent of `SKIP_SEL` is "the whole subtree holds remote data, skip it". `.c-k` holds the `kind` field, whose source is the **two literals** at `netease.js:435`; it is neither a song name nor a playlist name —— it is this app's own UI label. Skipping `.c-card` as a whole is right (it contains remote data such as the cover and title), but listing `.c-k` too protects this static label along with it. And the same label **translates normally** when it appears in `#plKind` (`app.js:5131`, not in SKIP_SEL).

**Impact visible to users**: in the English UI, on the "Recommended playlists" and "Charts" horizontally scrolling card sections of the home page, the category label in the top-left corner of every card still reads the Chinese for playlist or favorites, mixed in with the translated title right next to it. Two languages in two places within the same UI.

**Suggested fix**

```js
// app/js/i18n.js:77 —— 从 SKIP_SEL 里去掉 .c-k
'.gcard', '.c-card',                    // 网格卡 / 首页卡片（.c-k 是静态标签，不该跳）
```

**And add a maintenance rule** (write it into the comment at `i18n.js:60-69`): selectors in `SKIP_SEL` must distinguish between "remote data containers" and "static UI labels"; static labels are never listed.

---

### H-9 [high] Desktop `capabilities/*.json` uses `core:default` —— opening `core:path` / `core:image` / `core:tray` / `core:menu` all at once to **two** windows

**Location**: `desktop/src-tauri/capabilities/default.json:9` and `lyric.json:9` (`"permissions": ["core:default", …]`)

**Mechanism**: upstream `tauri-2.12.7/build.rs:460-466` defines `core:default` = `core:path:default` + `core:event:default` + `core:window:default` + `core:webview:default` + `core:app:default` + `core:image:default` + `core:resources:default` + `core:menu:default` + `core:tray:default`.

Checking each item against what this project **actually uses**:

| Permission | Needed | Explanation |
|---|---|---|
| `core:event:default` | ✅ needed | `lyric.html:259` `TAURI.event.listen('lyric-state')`, `:335` `listen('tauri://move')` |
| `core:window:default` | ⚠️ partial | the getters it needs are already listed explicitly in `default.json:10-15` / `lyric.json:13-14` |
| `core:path:default` | ❌ **not needed** | upstream `tauri-2.12.7/src/path/plugin.rs:87-110`'s `resolve_directory` accepts `BaseDirectory::Home/Document/Desktop/Download/…` and has **no scope restriction** (`grep -rn "scope" src/path/plugin.rs` finds nothing) → a web page can resolve the absolute path of the user's home/document directory |
| `core:image:default` | ❌ not needed | the project enables no `image-png`/`image-ico` feature |
| `core:tray` / `core:menu` / `core:resources` / `core:webview` | ❌ not needed | completely unused by the project |

**Impact visible to users**: today there is **no** direct harm (`csp: null` + remote content goes through `esc()`, and no exploitable XSS was found this round). But this is a **long-term risk surface of overly broad permissions**: any future third-party script, remote image, or content source that can inject into the webview turns `core:path:resolve_directory` into a probe for "read the user's home directory path" immediately, **at no additional configuration cost** (the permission is already there).

**Suggested fix**

```json
// desktop/src-tauri/capabilities/default.json
"permissions": [
  "core:event:allow-listen", "core:event:allow-unlisten",
  "core:event:allow-emit", "core:event:allow-emit-to",
  "core:window:allow-minimize", "core:window:allow-toggle-maximize",
  "core:window:allow-maximize", "core:window:allow-unminimize",
  "core:window:allow-close", "core:window:allow-start-dragging"
]
```
(`lyric.json` likewise: keep only `core:event:allow-listen` / `allow-unlisten` plus the 5 window permissions it really needs.)

After the change, measure: `TAURI.event.listen` at `lyric.html:259/335` still receives events, window control at `bridge.js:525-530` still works, and `win.outerPosition()` at `lyric.html:318` still gets the position.

**And add an assertion to `scripts/check-manifest-consistency.js`**: `core:default` **must not appear** in `capabilities/*.json`.

---

### H-10 [high] The server's `json()` helper unconditionally writes `Access-Control-Allow-Origin: *` —— all three paths 413 / 500 / 400 use it

**Location**: `server.js:998-1007` (the `json()` helper; `:1002` is that `'Access-Control-Allow-Origin': '*'` line) ↔ call sites `server.js:1022` (413), `:1127` (500), `:1277` (400/502)

**Reproduction steps (measured locally)**

```bash
DD=$(mktemp -d); node server.js 18099 --data-dir $DD &
sleep 2
python3 -c "print('x'*300000)" > /tmp/big.txt
curl -s -D- -o /dev/null -X POST -H 'Host: localhost:18099' \
  -H 'Origin: http://localhost:18099' -H "X-Ripple-Token: $TK" \
  -H 'Content-Type: application/json' --data-binary @/tmp/big.txt \
  http://127.0.0.1:18099/ncm/status
```

**Measured output**

```
HTTP/1.1 413 Payload Too Large
Connection: close
Content-Type: application/json; charset=utf-8
Access-Control-Allow-Origin: *      ← ★ 通配符
Cache-Control: no-store
```

By contrast the **normal** 200 path (`server.js:1262`) uses `okH['Access-Control-Allow-Origin'] = req.headers.origin` (echoing the specific origin) —— **two CORS wordings within the same response family**.

**Mechanism**: `json()` is a generic helper for paths that "do not need CORS", but it hard-codes `*`. Three paths go through `json()`: 413 (body too large), 500 (internal exception), and 400/502 (parameter/upstream error).

**Impact visible to users**

1. The response bodies of the 413/500/400 paths can be **read cross-origin by any web page** (`ACAO: *` + no credentials). Measurement shows a 413 request without a token returns 401 (the token check at `server.js:1192` comes first), but **the 500 path at `server.js:1127` sits in the catch outside `handleRequest`** —— it can be triggered by **any** request;
2. The 400/502 `msg` **may contain the raw upstream error** (`server.js:1268` `String(e.message || e)`);
3. The more practical problem: **the CORS semantics of the same endpoint are inconsistent**; if anyone later adds a `Set-Cookie` to `json()`, `ACAO: *` will make the browser refuse to send credentials outright.

**Suggested fix**

```javascript
// server.js:998 —— 把 CORS 头从 json() 里拿掉，改由调用方按需设置
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
```
Change the 413 / 400 / 502 sites to echo `req.headers.origin` (same wording as the 200 path), and add `'Vary': 'Origin'` (the 200 path already has it, `:1260`).

---

### H-11 [high] The server's static asset responses carry **no security response headers at all** (no CSP / X-Content-Type-Options / X-Frame-Options / Referrer-Policy), and the desktop `csp` is `null` too

**Location**: `server.js:1086-1090` (static response header construction) ↔ `desktop/src-tauri/tauri.conf.json:25-27` (`"security": { "csp": null }`)

**Measured output**

```bash
curl -s -D- -o /dev/null -H 'Host: localhost:18099' http://127.0.0.1:18099/index.html
```
```
HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Cache-Control: no-cache
ETag: W/"e2c6-1a20e59c230"
Last-Modified: ...
```
→ **no** `Content-Security-Policy` / `X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy`.

**Measured**: grepping the 1468 lines of `server.js` for `Content-Security-Policy` / `X-Frame-Options` / `nosniff` → **zero hits**.

**Mechanism**: `server.js:1086-1090` only sets `Content-Type` / `Cache-Control` / `ETag` (plus `Last-Modified` at `:1092`). The desktop `csp: null` is the **deliberate tradeoff** already re-checked as 1.3.5's L-4 (update checking depends on cross-origin fetch of the GitHub API), and **this report does not overturn that conclusion**; but the combined effect of the two is that **the web version has no CSP and the desktop version has no CSP either**.

**Impact visible to users**: today **no directly exploitable XSS was found** (the `esc()` coverage and the `safeCoverUrl()` whitelist were checked item by item; 1.3.5's XSS conclusion still holds after re-checking). But the absence of these headers means **any injection point introduced in the future becomes XSS immediately, with no second line of defense**:

- no `X-Content-Type-Options: nosniff` → some old browsers will parse `.js`/`.json` as HTML;
- no `X-Frame-Options` / `frame-ancestors` → any device on the LAN can embed the Ripple page in an iframe for clickjacking (especially worth defending when `--lan` is on).

**Suggested fix (add the three zero-risk ones first, evaluate CSP separately)**

```javascript
// server.js:1086
const headers = {
  'Content-Type': MIME[ext] || 'application/octet-stream',
  'Cache-Control': cache,
  ETag: etag,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};
```

---

### H-12 [high] The Cargo.toml **write path** in `sync-version.sh` is still "change the first occurrence" —— B-1 only fixed the check side

**Location**: `android/sync-version.sh:251` (`sed "0,/^version = \"[0-9.]*\"/s//version = \"$VN\"/"`) ↔ `:259` (the inline assertion also reads the first occurrence → **always true**)

**Relation to B-4**: B-4 is about "the three copies on the check side"; this item is about "**the write side** itself being wrong too". Both need fixing, and **the write side is the more fundamental** —— if the write is correct, no downstream catch is needed.

**Reproduction steps (measured; see the adversarial sample in B-4)**

```
[profile.release]
version = "1.3.8"     ← 写错了表！

[package]
name = "ripple-desktop"
version = "1.3.7"    ← 真正该改的那一处没改
```

**Suggested fix**: change `sync-version.sh:249-262` to the same in-section lookup as `build-frontend.sh:129-142` (suggest calling the same piece of python directly), and change the inline assertion at line 259 at the same time —— otherwise it remains a permanently-true decoration.

---

### H-13 [high] **`main` is missing** from the push trigger of `desktop-build.yml` —— desktop changes on main never run the desktop CI automatically

**Location**: `.github/workflows/desktop-build.yml:14-23`

**Measured output**

```yaml
on:
  push:
    branches:
      - feat/desktop-tauri
      - feat/desktop-*
```

**Mechanism**: the `push` trigger only recognizes `feat/desktop-*`; the `pull_request` trigger runs for **any** branch. So: ① committing directly on `main` (without a PR) → the desktop CI **never runs at all**; ② developing on `feat/desktop-x` → push runs it, but after the merge into main it does not run again.

And the comment at the head of the file (line 10) says "on push to main only run checks and packaging, do not auto-publish a Release" —— **the behavior that sentence describes does not exist in the push trigger at all** (main does not trigger at all). The comment contradicts the matrix/triggers.

**Impact visible to users**: the real cost of "desktop releases rely on manual dispatch" is that **the last change before a release is never verified by the desktop CI**. In 1.3.8 `main.rs` changed 19 lines (covered only by `cargo fmt`).

**Suggested fix**

```yaml
on:
  push:
    branches:
      - main          # ← 补上：main 上的桌面改动也要跑检查与打包（不发 Release）
      - feat/desktop-tauri
      - feat/desktop-*
```
And fix the comment on line 10 to match.

---

### H-14 [high] `build-apk.sh` uses `mapfile` (bash 4.0+), so **the macOS built-in /bin/bash 3.2 cannot run it at all**

**Location**: `android/build-apk.sh:113`, `:118`

```bash
mapfile -d '' JAVA_SRCS < <(find ... -print0)
mapfile -d '' CLASS_FILES < <(find ... -print0)
```

**Mechanism**: 1.3.5's L-8 required "paths containing spaces must not be split"; the fix was to switch to `mapfile -d ''` + `-print0`. **The direction is right, but it introduced a new platform floor**: `mapfile` needs bash ≥ 4.0, while on macOS `/bin/bash` is still 3.2.57 to this day (a Homebrew bash 5 needs an explicit `brew install bash` and a changed shebang). The script shebang is `#!/usr/bin/env bash`, and on macOS `env bash` resolves to `/bin/bash` 3.2.

**Impact visible to users**: `CONTRIBUTING.md` puts "the official build entry is `bash android/build-apk.sh`" at the very top, but **following the docs on macOS fails outright**:

```
build-apk.sh: line 113: mapfile: command not found
```
→ and then `javac` receives an empty argument list → `error: no source files` (**the error message is completely unrelated to the real cause**, exactly the "getting lost in a totally unrelated error" that the L-8 comment worried about).

**Suggested fix (switch to `xargs -0` instead: no version dependency, identical behavior on bash 3.2/4/5)**

```bash
find "$HERE/app/src/main/java" "$OUT/gen" -name '*.java' -print0 \
  | xargs -0 javac -encoding UTF-8 -nowarn -source 17 -target 17 \
      -classpath "$JAR" -d "$OUT/classes"
```

Or at least add a version guard:

```bash
if ! type mapfile >/dev/null 2>&1; then
  echo "❌ 需要 bash 4.0+（macOS 自带 /bin/bash 是 3.2）。请 brew install bash 后用 $HOMEBREW_PREFIX/bin/bash 运行。" >&2
  exit 1
fi
```

---

### H-15 [high] `build-apk.sh` and `android/app/build.gradle` produce **inequivalent artifacts**: the APKs from the two paths are not the same package

**Location**: `android/app/build.gradle:59-61` (`aaptOptions { noCompress 'mp3' }`) ↔ `android/build-apk.sh` (**no `--no-compress` anywhere in the file**)

**Measured output**

```bash
grep -n "noCompress" android/app/build.gradle      # → 60: noCompress 'mp3'
grep -c "no-compress" android/build-apk.sh          # → 0
find app -name '*.mp3' | wc -l                      # → 0（今天是 0，所以不触发）
```

**Mechanism**: `CONTRIBUTING.md` says "the Gradle one is only an optional config, not the official build entry", but the APKs the two produce are not identical: `noCompress 'mp3'` keeps mp3 assets **uncompressed** (avoiding decompression cost and memory spikes in streaming scenarios), and the official build lacks this item → mp3 gets deflated.

Today `app/` happens to contain no mp3 (measured: 0), so **no difference arises today**; but as soon as someone drops an mp3 (a sound effect / preview clip) into `app/`, the official build's APK differs from the Gradle one.

**Suggested fix**

```bash
# build-apk.sh 的 aapt2 link 那行加参数
"$BT/aapt2" link -o "$OUT/base.apk" -I "$JAR" \
  --manifest "$OUT/AndroidManifest.xml" -A "$HERE/app/src/main/assets" \
  --java "$OUT/gen" --min-sdk-version 24 --target-sdk-version 34 \
  --no-compress mp3 \
  --version-code "$VC" --version-name "$VN" "$OUT/res.zip"
```
And add an item to `scripts/check-manifest-consistency.js`: compare `aaptOptions.noCompress` in `build.gradle` with `--no-compress` in `build-apk.sh`, and go red when they differ.

---

### H-16 [high] The 2 most critical karaoke layout tests are **silently skipped** in CI (CI does not install Chrome)

**Location**: `tests/lyric-karaoke-align.test.js:38` (`const CHROME = '/opt/chrome/chrome-linux64/chrome';`) ↔ `:39` (`const SKIP = !fs.existsSync(CHROME);`) ↔ `:186`, `:319`

**Measured output**

```bash
ls -d /opt/chrome/chrome-linux64/chrome   # → 存在（本机有，所以本地跑通）
grep -c "chrome\|playwright\|puppeteer" .github/workflows/build.yml   # → 0（CI 从不装）
```

**Mechanism**: `CHROME` is a **local absolute path**; when `SKIP` is true the whole test is marked `{ skip: … }`. The GitHub Actions ubuntu runner does not have this path ⇒ these 2 tests are **always skipped**. And they are the **only regression defense** for what 1.3.8 claims to fix, "karaoke coloring 'only starts moving one second after the line changes'" (`CHANGELOG.md:20-21`).

Locally the tests pass because Chrome exists (measured 5236ms / 4005ms, a real browser), so **local green, CI green, but that defense does not exist on CI at all**. `tests/run.sh:30` runs everything at once with `exec node --test`, and the number of skips does not enter any summary gate.

**Suggested fix**

(a) add `npx playwright install --with-deps chromium` to the check job of `build.yml` (or use the `google-chrome` apt package);
(b) let `CHROME` support an environment variable override: `const CHROME = process.env.CHROME_PATH || '/opt/chrome/chrome-linux64/chrome';`
(c) if skipping in CI is genuinely required, CI must have an explicit "these 2 were skipped ⇒ warning", not silence.

---

### H-17 [high] **Every single** Tauri command on desktop is a synchronous `#[tauri::command]` → all of them execute on the **main thread**

**Location**: `desktop/src-tauri/src/main.rs:1207-1226` (the `generate_handler!` list: 14 commands, **all** of them `fn xxx(…)`, **not one is `async fn`, and not one is marked `#[tauri::command(async)]`**) ↔ `:259` (`get_or_init_client` runs **before** `pool.execute`) ↔ `:453-483` (`log_write`) ↔ `:790` (`ensure_lyric_window`)

**Mechanism**

1. Upstream `tauri-macros-2.7.6/src/lib.rs:46-52` says of `## async`: "Runs the command on the async runtime instead of blocking the main thread. `async fn` commands are always executed asynchronously, so this option is only needed for **synchronous functions that should not run on the main thread**" → **synchronous commands run on the main thread by default**.
2. `pool.execute(move || {…})` at `main.rs:283` puts **network requests** into the worker pool (that part is right), but `get_or_init_client` at `main.rs:259` runs **before `pool.execute`**, on the main thread —— the first-call Client construction (`reqwest::blocking::Client::builder().build()` at `netease.rs:92-103`) never enters the pool at all. Upstream `reqwest-0.12.28/src/blocking/client.rs:1360-1385` shows it **spawns a thread and inside it builds a tokio current-thread runtime + initializes TLS**.
3. `log_write` (`:453`) does `fs::metadata` + `OpenOptions::open` + `writeln!` on the main thread on every call; **every frontend `Log.add` triggers it** (`app/js/log.js:41` → `bridge.js:140` `invoke('log_write')`), and `app/js/app.js` has 95 `Log.add`/`Log.err` sites, fired by playback state changes, lyric line changes, and style adjustments.
4. `lyric_overlay_show` (`:721`) calls `ensure_lyric_window` (`:790`) → `WebviewWindowBuilder::build()` on the main thread, measured at up to hundreds of ms.
5. `lyric_overlay_text` / `lyric_overlay_progress` / `lyric_overlay_timing` (`:870`/`:897`/`:930`) are **called on every lyric frame**, each time contending for the `state.lyric` lock on the main thread + `push_lyric_state` → `app.emit_to`.

**Impact visible to users**: on Windows, at first login the window "freezes on a white screen" for a fraction of a second up to several seconds; while lyrics are pushed frame by frame the main thread is locked + emit contends, showing up as **dropped frames in the lyric-window animation and sticky window dragging**; `log_write` makes the main UI stutter along with it on a slow disk.

**Suggested fix (`#[tauri::command(async)]` works for synchronous functions too and is the smallest change)**

```rust
#[tauri::command(async)]   // ← 加这一行即可让整个函数体跑在 async runtime 上
fn log_write(app: tauri::AppHandle, line: String) { … }
```

Suggest adding it to `log_write` / `log_path` / `lyric_save_pos` / `lyric_overlay_show` / `lyric_overlay_sync`; because `lyric_overlay_text/progress/timing` are called every frame, they should also be made async, or at least move the `push_lyric_state` emit out of the main thread. At the same time move `get_or_init_client` inside `pool.execute`.

---

## 3. Twenty Medium

| # | Problem | Location | Key points |
|---|---|---|---|
| M-1 | After `install` fails in `sw.js` it still calls `skipWaiting()`, so the offline first-open document request returns `undefined` → `respondWith(undefined)` throws a TypeError | `app/sw.js:106-119` (`:117` `if (isDoc) return caches.match('./index.html');`) | When `CacheStorage.match()` misses it resolves to **`undefined`** (not a reject, not null) → the browser throws `TypeError: The provided value is not of type 'Response'` → the user sees the browser's default error page. **Fix**: change `:117` to `.then(html => html \|\| new Response('<!doctype html>…离线…', {status:503}))` |
| M-2 | `aniDurationMs()` reads the **nominal value** of `--dur-ani`, not the **actual effective duration** in CSS | `app/js/app.js:4452-4465`, `:4499` ↔ `app/css/responsive.css:705-712` | `prefers-reduced-motion:reduce` crushes every `animation-duration` to `.001ms`, but `--dur-ani` is not overridden → `.collapsing` still holds 300ms → users who enabled "remove animations" see "disappear instantly + three lines appear instantly", which is exactly the asymmetry this change set out to fix, reproducing itself for accessibility users. **Fix**: add `if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;` at the start of `aniDurationMs()`, or settle directly on `animationend` |
| M-3 | The return value `{revoked, kept}` of `Store.clearLocal()` is **discarded entirely** by the caller | `app/js/store.js:972-993` (`:984` skips revoke) ↔ `app/js/app.js:6470` (`await Store.clearLocal();`) | The blob URL of the track being played **is never reclaimed** (leaks memory until the page closes), and the "the playing track has been removed from the library" hint promised by the documentation at `store.js:966-971` **is not implemented** (`grep -n "kept\|revoked" app/js/app.js` → 0 hits) |
| M-4 | `mapPlaylist()` is still on the bare `.map` path, with no null defense | `app/js/netease.js:428-439`, `:498-501` | 1.3.8's "unified mapper" only covered songs; one null mixed into an upstream list aborts the whole `.map` → **the entire recommended-playlist / charts block goes empty**, and the exception is swallowed upstream, with no error message either |
| M-5 | The `SHELL` list in `sw.js` and the `<script src>` list in `index.html` are **checked by human eyeballing** | `app/sw.js:2-24` ↔ `app/index.html:912-938` | 1.3.5's M-2 still has no machine check; the comment at `sw.js:5-14` admits "so people can check SHELL line by line against index.html". The next person to add a script forgets to update `sw.js` → that script gets 504 on offline first open → the features depending on it fail silently. **Fix**: add a two-way comparison in the checker |
| M-6 | `translateBySeparator()` in `i18n.js` splits on `' · '` and then **replaces any segment that matches a dictionary entry as a whole string** | `app/js/i18n.js:246-266`, `:237-244` | The dictionary contains **extremely short single-character entries** such as `深`/`浅`/`全部`/`自动`. Measured `"深 · 浅"` → `"Dark · Light"` (remote data translated as if it were UI copy). **Fix**: in `translateSegment`, do not let single-character entries be whole-string replacement candidates (`seg.length >= 2 || /\d/.test(seg)`) |
| M-7 | `setLang()` in `app/js/app.js` **does not clear `_sbApplySig`** when switching language | `app/js/app.js:406-433` (clears `_lyricSig`/`_queueSig`/`_homeSig`/`_libSig`, but **not** `_sbApplySig`) ↔ `:7077`, `:7155-7157` | The `sig` of `applySbOverlay()` **does not include** the language → after switching language the next non-forced `applySbOverlay()` **returns early** because the sig has not changed → the overlay never receives the new parameters. **Fix**: add `_sbApplySig = '';` in `setLang()` |
| M-8 | The transition window `_advancing` of `Player.on('state')` may also swallow one state report when the **user pauses manually** | `app/js/player.js:833` (set), `:531` (cleared), `:764-784` (single-track loop branch) ↔ `app/js/app.js:2422-2426` | The user taps pause inside the async window where an online track is resolving its direct link → `playing=false` is swallowed → the native side does not know "the user paused" → the background notification still shows "playing". **Inferred, needs manual confirmation**. **Fix**: explicitly clear `_advancing` in `pause()` |
| M-9 | `LyricOverlay.hide()` does not clear `styleDirty` and does not remove `stylePusher` | `android/.../LyricOverlay.java:698-752` (`:736-745` only clears the bar/dots lists, **not `styleDirty`**) ↔ `:857-872`, `:1444-1448` | The user drags the hue in the panel and taps ✕ **within 120ms** → 120ms later `stylePusher.run()` still runs → it writes the **already closed overlay's** color into settings and calls `Store.save()` → "the settings changed themselves". **Fix**: add `main.removeCallbacks(stylePusher); styleDirty = false;` in `hide()` |
| M-10 | The whole POST of `NeteaseClient` is serialized by `REQ_LOCK`, and one `status` command means 4 serial POSTs | `android/.../NeteaseClient.java:144-190` (`:155-156` connect 12s / read 18s) ↔ `:484-502` (3 serial `post` calls inside `status()`) ↔ `HttpBridge.java:106-107` (`POOL_SIZE=5`) | Worst case 30s each on a weak network, 4 of them = **120 seconds**, while the frontend `status` timeout is 22s → the user sees "timeout" and the UI wrongly concludes "not logged in"; and while the lock is held, "log out" has to queue for up to 120 seconds; all 5 threads block on one lock → **the pool is decoration** |
| M-11 | `UpdateChecker.download()` does not validate the URL scheme | `android/.../UpdateChecker.java:263-288` (`:265` `new URL(url)`, `:288` validates only the HTTP status code) ↔ `HttpBridge.java:656-666` | Passing `file://` throws a ClassCastException because of the cast to `HttpURLConnection`, and it is swallowed (currently **not** an SSRF, because `cleartextTrafficPermitted=false`); but relying on the implicit behavior "the cast throws" to block input is not explicit validation. Moreover `expectSize` is **supplied by the web page** (pass 0 from the page and the size check is skipped entirely). **Fix**: validate `https` explicitly, and take the size from the upstream `getContentLengthLong()` |
| M-12 | CI's "compile check" uses `--version-code 1 --version-name 0.0.0`, and the `build` job only runs on `workflow_dispatch` | `.github/workflows/build.yml:118-121`, `:336-342` (`dump badging \| head -1` **only prints, never asserts**), `:250` | **Day-to-day PR CI never builds a real APK, let alone verifies the artifact's versionCode** → CI all green ≠ the installed package has the right version number |
| M-13 | `CrashLog.pruneDownloadFiles()` pools by **prefix** and wipes 91 of the 101 `Ripple-crash-*-exit-info.txt` files from before 1.3.5 | `android/.../CrashLog.java:533-575` (the `LIKE ?` at `:543-544`) | Measurement on the real device found 101 `Ripple-crash` files, of which 11 `lyric-redraw.txt` are **the key evidence for the 1.3.3 status-bar lyric root cause**; they are deleted automatically after installing 1.3.6 |
| M-14 | `PlaybackService.idleCheck` kills itself 5 seconds after the Activity is reclaimed by the system, removing the notification of the playing track | `android/.../PlaybackService.java:128-155`, `:80-82` (`WeakReference<MainActivity>`) ↔ `MainActivity.java:1300-1302` | The Activity is reclaimed → `sink()` returns null → judged "no one is controlling" → `stopAndQuit()` → playback continues but **the control entry disappears** |
| M-15 | `MainActivity.onDestroy()` unconditionally calls `stopService(PlaybackService)` | `android/.../MainActivity.java:1513-1530` | `onDestroy` ≠ the user exiting —— Android also calls it when "the process is still alive but the Activity is destroyed" → **when the system reclaims the Activity during background playback, the notification and the control entry disappear** (the half of "background playback killed by the system" that the app causes itself) |
| M-16 | `SYNC_TARGETS` is a **dead declaration** —— no code in the script ever iterates over it | `android/sync-version.sh:46` (`SYNC_TARGETS=(` … `:56`) | **No second reference anywhere in the file**; each file is actually written by eight **hard-coded branches** at `:143`/`:163`/`:167`/`:171`/`:181`/`:216`/`:249`/`:263`. The comment at `:52-55` says "this list must be consistent in three places", but **it does not describe any actual behavior** |
| M-17 | The documentation side of the checker's `[G]` item **only compares one way** —— the documentation can conjure an extra copy out of nothing | `scripts/check-manifest-consistency.js:698` (`const backendMissing = factsCopyPaths.filter((p) => !doc.includes('\`'+p+'\`'));`) | List a file in the documentation table that **does not exist at all** and the checker still reports green. This contradicts the "three-way consistency" title and the wording at `:707` |
| M-18 | The `LOCAL_ONLY` exemption list is an unconstrained loophole | `scripts/check-manifest-consistency.js:333` (`new Set(['logout','comment_add'])`) ↔ `:357`, `:376` | The exemption also skips the **path consistency** check; adding an exemption requires no justification at all. This directly contradicts the standard of `SHELL_EXTRA_ALLOWED` at `:515` of the same file ("every entry must state **why**") |
| M-19 | The native control bar added in 1.3.8 is completely outside the i18n sampling scope | `tests/i18n.test.js:350-353` (`NATIVE_I18N_FILES` has only 2 files) | Measured: 4 unwrapped Chinese strings in `MainActivity.java`, 2 in `PlaybackService.java`, 7 in `ApkProvider.java` (**all log strings, not user-visible**, so currently no actual harm); but `LyricOverlay.java` (11 `L10n.t` calls) being clean today **is luck, not a guardrail** |
| M-20 | The karaoke implementations in desktop `lyric.html` and `app/css/base.css` are **two independent pieces of code** | `desktop/lyric.html:98-106` (`--p`/`--fill`/`--base`) ↔ `app/css/base.css:805-811` (`--kp`/`--k-done`/`--k-base`) | The gradient formulas themselves differ (the hard-edge positions do not match) → desktop and mobile look different; and desktop has **no** "lyric blur" setting (`grep -c "blur\|filter"` in `lyric.html` = **0**), while the app has `lyricBlurActive()` → **the same setting behaves differently on the two ends, with no hint at all** |

---

## 4. Twelve Low

| # | Problem | Location | Key points |
|---|---|---|---|
| L-1 | The `ripple:lang` event in `i18n.js` **has no listener at all** | `app/js/i18n.js:652` (repo-wide grep finds only the emission, no receiver) | Every language switch dispatches a custom event nobody listens to; it is a "reserved interface" but there is no comment saying so |
| L-2 | `#acctSub` has four levels of nested ternaries, and `Lv.N · 已连接网易云账号` is not translated in the English UI | `app/js/app.js:1725-1731` | `p.signature` (remote data) and UI copy are mixed in the same ternary → straight into B-1's hole; the whole string `'Lv.5 · 已连接网易云账号'` is not in the dictionary → falls back to Chinese |
| L-3 | `renderLangSeg()`'s `_sig` does not include the **display name** | `app/js/app.js:377-392` | When the registry is updated but the code is unchanged the control is not rebuilt, and the display name stays at the old value |
| L-4 | `.lyric .ln .tx` uses `inline-block` + `nowrap` + `ellipsis` —— overlong lyrics are **always truncated to one line** in the expanded layer | `app/css/base.css:1407-1408` | To make the gradient cover only the text width, 1.3.8 added `white-space:nowrap`, turning "can wrap" into "must ellipsize" → the user cannot see the second half of the line |
| L-5 | The `TT()` wrapper swallows all exceptions and silently falls back to Chinese | `app/js/app.js:30-34` | When a dictionary entry is missing there is **no trace at all** (nothing printed to the console). 1.3.5's B-2 is exactly this kind of "silently fall back to Chinese" accident |
| L-6 | `rust-version = "1.77"` in `Cargo.toml` is **wrong** —— `tauri 2.12.7` requires 1.90 | `desktop/src-tauri/Cargo.toml:7` | The declaration is looser than reality → building with a 1.77~1.89 toolchain produces a puzzling error from inside the tauri dependency pointing at the tauri source, instead of "your Rust is too old". CI uses `dtolnay/rust-toolchain@stable` (always latest) → **CI never verifies the declared MSRV** |
| L-7 | CI **installs clippy but never runs it**, and there is no `#![deny(warnings)]` | `.github/workflows/desktop-build.yml:63-65` (`components: rustfmt, clippy`) ↔ `:91-93` (only runs `cargo fmt --check`) | clippy is downloaded onto the runner and then nothing happens; desktop Rust has only `cargo fmt` as a static gate |
| L-8 | The server's `ncmPost` judges the response body limit by `data.length` (UTF-16 code units) | `server.js:704-713` ↔ `:655` (`MAX_UPSTREAM_BODY = 16MB`) | The **request side** had this exact pitfall specially fixed in R-20 (`:1230-1236` changed to accumulate real bytes), while **the response side kept the same wrong criterion** → with all-Chinese content the 16MB limit actually allows 48MB |
| L-9 | `/ncm/` unknown commands return HTTP **200**, and the 502 msg echoes the raw upstream error | `server.js:954-955`, `:1265-1277` | An unknown command is a client error yet returns 200; `msg` is `String(e.message || e)` → the raw upstream TLS/DNS error (`getaddrinfo ENOTFOUND music.163.com`) goes straight back to the web page |
| L-10 | `Cargo.toml` depends on `tauri-plugin-shell` but it is **never registered and never used** | `desktop/src-tauri/Cargo.toml:28` ↔ `main.rs:1179-1206` (**no** `.plugin(tauri_plugin_shell::init())`) | It enters the dependency tree and Cargo.lock for nothing (505 packages); the comment at `main.rs:336-339` explicitly says "do not pull in the shell plugin", yet the dependency remains —— the next maintainer seeing it will very likely assume "desktop supports shell execution" |
| L-11 | `data-tauri-drag-region="deep"` in `desktop/lyric.html` is always present, and the `locked` field **has no third occurrence anywhere in the file** | `desktop/lyric.html:115`, `:130`, `:268` | After unlocking, the whole lyric line is a drag region (plus `user-select:none`) → **the lyric text cannot be selected or copied**; `st.locked` is assigned but never used → dead state |
| L-12 | The Windows branch of desktop `open_external` also blocks `%` —— percent-encoding in legitimate URLs is wrongly rejected | `desktop/src-tauri/src/main.rs:367-373` (`u.contains(['&','|','<','>','"','^','%'])`), `:383-394` (`cmd /C start`) | `%` is not a cmd separator but a variable-expansion character; a Release link containing `%20` is rejected wholesale → **silent failure** (the `.catch()` is empty). **Fix**: do not use `cmd /C start`; use `rundll32 url.dll,FileProtocolHandler <url>` instead (no cmd parsing, naturally immune to metacharacters) |

---

## 5. 1.3.8 claims vs actual code, side by side

Checking the 1.3.8 section of `CHANGELOG.md` item by item:

| # | Claim | Actual code | Evidence | Conclusion |
|---|---|---|---|---|
| 1 | The playback-page lyric collapse animation was changed to the **strict reverse** of the expand animation (same curve, same duration, cross-fade between the three lines and the full text) | Accurate | `app/css/base.css:1257-1258` (`.np.expanded .lyric{animation:lyricIn var(--dur-ani) var(--ease-inout) both}`), `:1288-1289` (`.np.collapsing .lyric{…animation:lyricOut …}`), `lyricIn{from{opacity:0}to{opacity:1}}` / `lyricOut{from{opacity:1}to{opacity:0}}` at `:1259`/`:1289` | ✅ Holds |
| 2 | The collapse animation is **not hard-coded to 300ms**; it follows `--dur-ani` | Accurate | `app/js/app.js:4452-4465` `aniDurationMs()`, `:4498-4499` | ✅ Holds (but see the reduced-motion gap in M-2) |
| 3 | The three lines and the full text are a **cross-fade** on the same timeline (no hard cut) | Accurate | `.np.collapsing .np-lyric` in `app/css/base.css` reuses `var(--dur-ani) var(--ease-inout)` + `@keyframes lyricMiniIn` | ✅ Holds |
| 4 | Fixes karaoke coloring "only starts moving one second after the line changes" | Accurate, but **no defense in CI** | `tests/lyric-karaoke-align.test.js:186`; local headless Chrome measured passing (5236ms, a real browser) | ⚠️ The code holds, but that test is **silently skipped** in CI (H-16) |
| 5 | Fixes the song cover "jumping out and twitching larger" | Accurate, but **no defense in CI** | `tests/lyric-karaoke-align.test.js:319`; local measurement passing (4005ms) | ⚠️ Same as above |
| 6 | Status-bar lyrics gain a **native control bar** (no need to switch back to the app) | Accurate | `LyricOverlay.java:1082-1087` (`makeBarBtn(GlyphButton.LOCK/PREV/PLAY/NEXT/GEAR, …)`), `:814` `PANEL_TIMEOUT_MS = 8000L`, comment at `:2619` | ✅ Holds |
| 7 | Control bar: lock / previous / play-pause / next / style + the ✕ in the top-right corner turns off the status-bar lyrics | Accurate | `LyricOverlay.java:957-958` (`closeBtn`), `:1065` `barButtons` | ✅ Holds |
| 8 | Style page: **8 preset colors** + a draggable hue bar + font size T+/T- | Accurate | `LyricOverlay.java:824-827` `SB_COLORS` → **exactly 8**; `:1287` `hueBar = new HueBar(ctx)`; `:1308-1309` | ✅ Holds |
| 9 | Fixes **the card growing wider and wider and being pushed off screen** (the algorithm padding the padding was accumulating) | Accurate | comment at `LyricOverlay.java:835-837` "the padding pixel values —— **always** 12/28/12/10 dp, computed once when the root is built, never changed afterwards"; the real-device log at `:777` was written into the comment as a root-cause record | ✅ Holds |
| 10 | Fixes **the lyrics "popping out from the top-left corner" when closing/locking** | Accurate | `LyricOverlay.java:1544` "⚠️ **do not touch the window geometry** here", `:1601` | ✅ Holds |
| 11 | Release body changed to a **pure summary** (listing only this update) | Accurate | `scripts/release-notes.js:196` (the first line `---` is a `break`); confirmed by an actual local run | ✅ Holds |
| 12 | Release extraction logic moved from the CI awk script into `scripts/release-notes.js`, runnable locally, with tests | Accurate | `scripts/release-notes.js` 394 lines; `tests/release-notes.test.js` 604 lines, 16 cases | ✅ Holds |
| 13 | Version number 1.3.8 | Accurate, but **the guardrail has a hole** | `version.json:4-5` = `1.3.8` / `138`; all 8 copies currently agree (`node scripts/version-facts.js --assert` passes) | ✅ Currently consistent, but **three CI/test paths still use the wrong criterion** (B-4 / H-12) |
| 14 | "Windows / Linux: no changes (this release does not touch desktop code)" | Accurate | `git show --stat 79a7a8c` does not touch `desktop/` | ✅ Holds —— but it also means **B-2's Windows bug was not touched at all** |
| 15 | All native UI copy added in 1.3.8 is i18n-ized | The code is currently correct, **but the guardrail does not exist** | `LyricOverlay.java` has 11 `L10n.t` calls (measured 0 omissions); but `NATIVE_I18N_FILES` at `tests/i18n.test.js:350-353` **does not include it** | ⚠️ See M-19 |

**1.3.6 / 1.3.7 claim checks (sample)**

| Version | Claim | Actual | Conclusion |
|---|---|---|---|
| 1.3.7 | "The installer supports Chinese and English + an optional language on first run" | `desktop/src-tauri/tauri.conf.json` has a `bundle.windows.nsis` config section | ✅ Accurate |
| 1.3.7 | "Native-layer error strings are included in the i18n test, plus a meta-test proving the criterion goes red" | `tests/i18n.test.js:392-397` + the meta-test at `:406-422` | ⚠️ The criterion is effective, **but the sampling scope is only 2 files** (M-19) |
| 1.3.7 | "All native error strings on desktop are wired into i18n: 14 in `netease.rs` + 5 in `main.rs`" | Measured `i18n::t(` → `netease.rs` 6, `main.rs` 1; `i18n::tf(` → `netease.rs` 6, `main.rs` 4; 12 + 5 total | ⚠️ **The numbers do not add up** ("14" vs 12 measured), needs manual confirmation |
| 1.3.6 | "Added `scripts/version-facts.js` as the **single** version parser… **both the checker and CI call the same parser**" | **Only the checker calls it** (`grep -rn "version-facts" .github/` → empty) | ❌ **Not accurate** (B-4) |
| 1.3.6 | "`android/sync-version.sh` calls it at the end for a re-check with an **independent implementation** —— only an independent one counts as external validation" | It really is called at the end (`:279-283`), but **it is the same `collect()`**, not independent; and the write path of one of the re-checked objects still uses the wrong criterion | ❌ **Not accurate** (B-4 / H-12) |

---

## 6. Root causes (mechanical protection for the next round)

Of the 53 items this round, **blockers and highs are strongly concentrated in three patterns**:

**Pattern one: "one set of criteria copied into several copies, each going its own way"**

- `version-facts.js` established a single parser, but **the checker was changed, the two workflows were not, `review-1.3.1.test.js` was not, and the write side of `sync-version.sh` was not either** → B-4 / H-12
- `sync-version.sh` and `build-frontend.sh` each implement their own Cargo.toml version lookup, **one right and one wrong** → H-12
- `tokenValid` in `server-security.js` (with tests) and `tokenValid` in `server.js` (used in production) are **two copies**, and **the bucket data-structure assumptions have already diverged** (`[{t,ip,exp}]` vs `Map<ip,[{t,exp}]>`)

**Pattern two: "one concept, two states / two implementations"**

- Lyric-window position: on Android the native state **is pushed back** to app.js (`__rippleLyricMoved`); on desktop it **is not pushed back** → H-3
- Karaoke coloring algorithm: `app/css/base.css` and `desktop/lyric.html` each write their own, with different formulas → M-20
- APK build: `build.gradle` (has `noCompress`) and `build-apk.sh` (has none), the two paths' artifacts are not equivalent → H-15

**Pattern three: "guardrails that only check and never block / sampling scopes are hand-written lists"**

- `LOCAL_ONLY` exemptions are unconstrained → M-18
- The documentation side of the checker's `[G]` item only compares one way → M-17
- `SYNC_TARGETS` is a dead declaration → M-16
- `NATIVE_I18N_FILES` / the i18n frontend file list are both **hand-written static lists**, so adding a file means forgetting to add it → M-19
- `README`'s "Java shell (12 classes)" is actually **17**, and CI only warns, never fails → see below
- CI never installs Chrome → 2 key tests are silently skipped → H-16
- The push trigger of the desktop CI does not include main → H-13

**Suggested mechanical protection (more effective than more assertions)**

1. **Add grep-level prohibitions**: every version-related read must `require('./version-facts.js')` —— add an item to the checker: every occurrence of `grep -rn 'version = "' .github/workflows/` must be paired with one `version-facts.js` invocation.
2. **Turn "lists" into "automatic discovery"**: change `NATIVE_I18N_FILES`, the i18n frontend file list, and `SYNC_TARGETS` all to directory-scan auto-generation plus one meta-test asserting "the list covers all actual files".
3. **Exemptions must carry a reason**: unify the whole repository on the standard of `SHELL_EXTRA_ALLOWED` (`:515`), "every entry must state **why**".
4. **Cross-session state held by a native layer must have a channel to push it back to app.js** —— suggest writing this into `CONTRIBUTING.md` as a hard constraint, otherwise the same-named settings item in app.js is dead.
5. **Do not write drift-prone numbers in the documentation**: change "Java shell (12 classes)" to "Java shell (see the code structure in CONTRIBUTING.md)".

---

## 7. Items re-checked as "not a problem" (to avoid duplicate investigation)

| Item | Conclusion |
|---|---|
| `AndroidManifest.xml` permissions and export surface | ✅ **No problem**. `PlaybackService`/`ApkProvider` are both `exported="false"`; `REQUEST_INSTALL_PACKAGES` has a `canRequestPackageInstalls()` precondition check (`UpdateChecker.java:380-412`); `POST_NOTIFICATIONS` has a runtime guard (`HttpBridge.java:429-434`) |
| `network_security_config.xml` | ✅ **Correct**. `cleartextTrafficPermitted="false"` is the global default, opened only for `127.0.0.1`/`localhost`; `trust-anchors` trusts only the system CA |
| The `addJavascriptInterface` exposure surface | ✅ **Narrowed appropriately**. Among the 32 methods there is no `httpGet`/`exitApp`/`loggedIn`/`logout`/`raw`; `netease()` has a 22-command whitelist + `assertSafePath` character whitelist + numeric-only validation for `comments` |
| WebView's file/content access | ✅ **Correct**. `setAllowFileAccessFromFileURLs(false)` / `setAllowUniversalAccessFromFileURLs(false)` / `setAllowContentAccess(false)`; `MIXED_CONTENT_NEVER_ALLOW`; `shouldOverrideUrlLoading` blocks `javascript:`/`data:` |
| `PendingIntent` mutability | ✅ **Correct**. `PlaybackService.java:737-739` / `:840-842` all carry `FLAG_IMMUTABLE` |
| Path traversal in `ApkProvider` | ✅ **Solid**. Character whitelist + canonical-path absolute comparison + read-only + insert/delete/update all rejected |
| `HttpBridge.notify` returning true when unauthorized (L-16) | ✅ **Truly fixed** (`HttpBridge.java:207` → `canPostNotifications()`) |
| JSON escaping of unknown commands in `NeteaseClient` (L-17) | ✅ **Truly fixed** (`NeteaseClient.java:455-458` uses `JSONObject`) |
| M-13's U+2028/U+2029 escaping | ✅ **Truly fixed** (`HttpBridge.java:276` + `MainActivity.java:807-808`) |
| `intent://` in `MainActivity.shouldOverrideUrlLoading` (L-13) | ✅ **Truly fixed** (`MainActivity.java:441-450` uses `Intent.parseUri`) |
| `PlaybackService` unlimited cover threads / unbounded decode size (L-14) | ✅ **Truly fixed** (fixed 2-thread pool + `coverGen` generation + `inSampleSize` capping at 1024px) |
| Java 9+ API compatibility (minSdk 24) | ✅ **No violations**. Measured: the whole project has **no** `List.of`/`Map.of`/`String.isBlank`/`String.strip`/`.toList()`/`java.time`; `java.util.Base64` is unused (`Weapi.java:124-125` has its own implementation) |
| Completeness of `Build.VERSION.SDK_INT` guards | ✅ **All 34 checked**. `getCurrentWindowMetrics` (API 30) / `getLongVersionCode` (API 28) / `STOP_FOREGROUND_REMOVE` (API 24) / `getHistoricalProcessExitReasons` (API 30) / `canRequestPackageInstalls` (API 26) / `MediaStore.Downloads` (API 29) all have guards |
| The FGS 5-second write-off in `PlaybackService` (J-01) | ✅ **Logic closes**. First attempt → `retryForeground` 300/300/700ms → `fgGiveUp()` (about 1.3s total) |
| `NeteaseClient` cookie concurrency control | ✅ **Correct**. `REQ_LOCK` + `cookieGen` double protection (M-10 is a **performance/timeout** problem, not a **consistency** problem) |
| Encryption correctness of `Weapi.java` / `weapi.rs` | ✅ **Unchanged**. Modulus 256 hex, IV, RSA_noPadding left zero-padding, AES-CBC+Base64 all match official weapi; **the three platforms' constants agree** (character-by-character comparison across Rust / Node / Java passes) |
| `release-notes.js`'s `## 1.3.1` matching `## 1.3.10` first | ⚠️ **The hypothesis does not hold; the criterion is right**. The criterion at `:116-122` ("look at the character right after the version name") is correct (measured `"## 1.3.10"` vs `1.3.1` → false). Optional hardening: relax it to support pre-release markers such as `1.3.9-beta` |
| Whether the i18n `SKIP_SEL` selectors exist | ✅ **All real**. Checked one by one against `app/index.html` and `app/js/app.js`: `qitem`/`plrow`/`r-tx`/`r-fmt`/`r-du`/`gcard`/`c-card`/`c-k` are all class names created dynamically but genuinely used. **(The only miss is B-1a's `#dockTitle`/`#dockArtist`)** |
| `aniDurationMs()`'s parsing of `--dur-ani` | ✅ **Looks fine**. `app.js:637` writes `(0.3/k).toFixed(2)+'s'` → `parseFloat` yields the correct millisecond count (suggest verifying once on a real device) |
| Command and parameter names between `desktop/bridge.js` ↔ Rust | ✅ **Currently fully consistent**. The 11 `invoke()` command names vs the 15 `generate_handler!` entries at `main.rs:1207-1226`; parameter names (including the camelCased `lineDur`/`fillHex`/`cbId`) compare correctly one by one. **But there is no machine defense** |
| `HttpBridge.notify` overload matching | ✅ **Currently does not hold**. `@JavascriptInterface` matches by argument count, so the frontend passing 3 arguments correctly selects the three-argument version. The only small issue is that the "old bridge only has two parameters" catch fallback at `app.js:8183` **is never triggered** |

---

## 8. Reproducibility and honest disclosure for this round

- **Every cited line number** was verified item by item with `sed -n 'Np' 文件` (about 120 references this round, all within the file bounds).
- **Everything reproducible was actually run locally**:
  - jsdom loading the real `i18n.js` + `en.js` + `index.html` to reproduce B-1 / B-1a / H-1 / H-8;
  - bare DOM event semantics to reproduce H-1 (`window.dispatchEvent` does not bubble downward);
  - bare node loading the real `netease.js` to reproduce H-6;
  - a fake repository under `/tmp` plus adversarial samples to reproduce B-4 / H-12 (**the real repository's `git status` stayed empty throughout**);
  - rebuilding `desktop/dist/` under `/tmp` to reproduce B-2 (the fixes being wiped);
  - real HTTP requests to reproduce H-10 / H-11 / L-8 / L-9;
  - **real-device evidence from the `/sdcard/Download/` directory** to reproduce B-3 (32 fragments + 101 crash files);
  - local headless Chrome measuring 1.3.8's karaoke CSS fix (conclusion: **correct**, no regression).
- **What could not be verified** (marked item by item in the body):
  - **The Java layer**: no JDK/Android SDK locally → source-level analysis, **not compile-verified** (maintainers, please run `bash android/build-apk.sh` on a machine with the SDK);
  - **The Rust layer**: local `cargo 1.75` < the `1.90` required by tauri → source-level analysis, **not compile-verified** (maintainers, please re-check with `cargo clippy --lib --all-targets` and `cargo test --lib`);
  - **M-8** (`_advancing` transition window) and **M-7** (`_sbApplySig` and language switching) are marked "inferred, needs manual confirmation".
- **Withdrawn/disproved hypotheses** (recorded honestly to stop later readers from re-investigating): the regex boundary hypothesis for 1.3.1/1.3.10 in `release-notes.js` **does not hold**; the **character-set difference between `weapi.rs`'s `url_encode` and Node's does not constitute an actual difference** (the base64 output contains none of the differing characters); arbitrary file read via `core:image:allow-from-path` **is not exploitable** (the `image-png` feature is not enabled); the overload mismatch in `HttpBridge.notify` **does not currently hold**.
- **The repository was not modified**: `git status --short` was empty throughout, all adversarial samples and temporary scripts live in `/tmp`, and this report was only written into `docs/code_review_record/`.
