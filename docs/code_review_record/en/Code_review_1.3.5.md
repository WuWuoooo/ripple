# Ripple Code Review Report · 1.3.5

- **Review target**: `repository root`, git branch `main`, HEAD `78d1d29` (`fix(ci): Release 正文的 versionCode 标记一直是空的`), version 1.3.5 (versionCode 135).
- **Review time**: 2026-11-25
- **Review focus** (user-specified): **code logic/errors, places that affect the user experience, and other aspects as well**; every item must give **reproduction steps + exact error location and line numbers + suggested fix**.
- **Comparison baseline**: previous reports such as `docs/code_review_record/代码审查_1.3.3.md` / `_1.3.0.md`, the remediation claimed by the CHANGELOG 1.3.5 section, and `git diff f26b78f..HEAD` (1.3.4 → 1.3.5, 31 files +3409/-112).
- **Review scope**:
  - Frontend `app/`: `app.js` 9054 lines, `store.js` 1035, `player.js` 1012, `i18n.js` 500 (new in 1.3.5), `lang/en.js` 725 (new in 1.3.5), `netease.js` 713, `qrcode.js` 536, `lyricfill.js` 260, `perf.js` 202, `lrc.js` 97, `log.js` 130, `sw.js` 115, `index.html` 940, 4 CSS files totaling 3498 lines
  - Android native `android/app/src/main/java/com/ripple/app/*.java` (14 files), `AndroidManifest.xml`, `build-apk.sh`, `sync-version.sh`
  - Desktop `desktop/src-tauri/src/*.rs`, `desktop/bridge.js`, `desktop/lyric.html`
  - Server `server.js` (1360), `server-security.js` (231)
  - Build/CI/tests: `scripts/check-manifest-consistency.js`, `tests/` (9 test files), `.github/workflows/*.yml`, `version.json`, `CONTRIBUTING.md`
- **Review method**:
  1. **Team lead self-review** (cross-module threads): i18n engine, server.js 413 race, Android notification channels, SW precache, glass strength migration;
  2. **4 independent-context sub-reviewers reading in depth in parallel** (frontend / build-CI-tests / desktop-server / Android native), each given the constraint "read the 1.3.3 report first to avoid duplicate findings, and every item must give file:line + reproduction steps + mechanism + recommendation";
  3. **Team lead re-verified every item against the source**: all cited line numbers were checked with `sed -n 'Np'` (160 citations in total, script-verified to be entirely within file bounds); every "reproducible" conclusion was **actually executed** on this machine (jsdom really running the DOM, a temporary repository running the checker, real HTTP requests reproducing the race, `node --test` running the test suite).
- **Local environment limitations**: no JDK / Android SDK / cargo toolchain → **the Java and Rust layers are source-level analysis**; no real browser rendering engine → CSS visual effects are source-level inference (marked as such).

---

## 0. At a glance

The core conclusion of this round is: **the new 1.3.5 feature (UI localization) is of decent quality, but its "test coverage" is an overstated guardrail — the test report says "fully covered", while 3 spots actually leak Chinese in the English state; and the version-number consistency defense that 1.3.3/1.3.4 fixed has relapsed verbatim in 1.3.5 (three checks failed at the same time and endorsed each other).**

| Severity | Count | Mainly concentrated in |
|---|---|---|
| blocker | 2 | version assertion always true (B-1), i18n coverage test false negative (B-2) |
| high | 16 | i18n translating remote data / attribute cache not refreshed / restore-default language not synced / SW precache missing entries / path-check blind spots / checker coverage gaps / LAN unauthorized access / desktop bridge gaps and fake implementation / status-bar lyric unlock broken / update package size validation / crash-log quota isolation |
| medium | 16 | i18n concatenated copy not translated, mixed Chinese and English, count-type copy not going through templates, glass strength fallback value, focus loss, CI glob missing files, artifact version not validated, notification fingerprint excluding language, U+2028 invalid JSON, lyric driver stalling… |
| low | 18 | outdated comments, defensive suggestions, missing doc checklist entries, desktop coordinate and thread details, intent:// protocol, dead code cleanup… |
| **Total** | **52 items** | frontend 14 · build/CI/tests 8 · server 2 · Android 9 · desktop 13 · docs 2 · cross-platform 4 |

> **Both blockers this round are not "runtime crashes" but "guardrail failures"** — entirely consistent with this repository's history: 1.3.0's D-02 (wrong Rust upstream path), S-01 (the signing side and the auth side each writing their own check), and the 803 scan status-code omission all belong to this class. The i18n coverage test introduced in 1.3.5 claims "the dictionary covers every Chinese UI string in the source", yet it is **completely blind** to the 3 real omissions (B-2).

> **The most damaging item for users is H-1**: the i18n engine translates **song titles and lyrics** into English — `全部` becomes `All`, `深` becomes `Dark`. This directly violates the promise written in the header of `app/js/i18n.js` itself ("do not translate what the user is listening to: song title / artist / album / lyrics / comments"), because `SKIP_SEL` pruning only takes effect on the `innerHTML` insertion path, and the `textContent` write path bypasses it entirely.

---

## 1. Two Blockers

### B-1 [blocker] `Cargo.toml`'s `[package] version` can be stale while **all three checks report green** — 1.3.0's D-02 recurs verbatim

**Location**

| File | Line | Role |
|---|---|---|
| `android/sync-version.sh` | `:226` | `sed "0,/^version = \"[0-9.]*\"/s//version = \"$VN\"/"` — rewrites **the first** `^version =` in **the whole file** |
| `android/sync-version.sh` | `:234` | `_cv="$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' "$CT" \| head -1)"` — reads **the first occurrence** |
| `.github/workflows/build.yml` | `:235` | `CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml \| head -1)` — reads **the first occurrence** |
| `scripts/check-manifest-consistency.js` | `:191` | `.match(/^version = "([0-9.]+)"/m)` — reads **the first occurrence** |

**Mechanism**

The `0,` modifier of `sed "0,/^version = .../"` applies the replacement to **the first** `^version = "..."` **in the file**, not to the one inside the `[package]` section. And the `sed -n '.../p' | head -1` used for the assertion also reads **the first occurrence**.

**The same wrong criterion is used in two places ⇒ the assertion is always equal to the replacement result**. What it proves is "the first line was changed", not "`[package].version` was changed".

The current repository does not blow up only because `[package]` in `Cargo.toml` happens to be the first `version = "..."` line in the file. But `Cargo.toml` is a TOML file, and `version` is a **legal key in any table** (`[dependencies.foo]`, `[profile.release]`, `[lib]`…). As soon as someone adds a table with a `version` key above that point (or moves `[package]` further down), the sync **silently writes to the wrong table**, and `[package].version` stays at the old value forever.

**Reproduction steps (measured)**

```bash
cd /tmp && rm -rf cargobug && mkdir cargobug && cd cargobug
R=仓库根目录
mkdir -p scripts app/js app android/app/src/main/java/com/ripple/app desktop/src-tauri/src
cp $R/scripts/check-manifest-consistency.js scripts/
cp $R/version.json $R/server.js .
cp $R/app/js/netease.js $R/app/js/app.js $R/app/js/version.js app/js/
cp $R/app/sw.js app/
cp $R/android/app/src/main/java/com/ripple/app/NeteaseClient.java android/app/src/main/java/com/ripple/app/
cp $R/desktop/src-tauri/src/netease.rs desktop/src-tauri/src/
cp $R/desktop/src-tauri/tauri.conf.json $R/desktop/src-tauri/Cargo.lock desktop/src-tauri/

# [package] 版本陈旧（1.2.0），但文件里另有一行 version = "1.3.5"
cat > desktop/src-tauri/Cargo.toml <<'EOF'
version = "1.3.5"

[package]
name = "ripple-desktop"
version = "1.2.0"
EOF
node scripts/check-manifest-consistency.js; echo "EXIT=$?"
```

**Measured output**:

```
[D] 版本号一致性
  ✓ 版本号 1.3.5 (135) 四处一致
全部通过 ✓ （三端名单一致）
EXIT=0          ← [package].version 停在 1.2.0，checker 完全看不见
```

Then verify that `sync-version.sh` writes the wrong table (measured):

```bash
# 同样构造后执行 bash android/sync-version.sh
#   实测输出：Cargo.toml: 已同步   EXIT=0
#   实测结果：
#     version = "1.3.5"      ← 被改的是【错误的表】
#     [package]
#     name = "ripple-desktop"
#     version = "1.2.0"      ← [package].version 纹丝未动
```

**User-visible consequence**: Tauri packaging uses `[package].version` from `Cargo.toml`, so the desktop installer (deb / AppImage / exe) will carry the **old version number** while `tauri.conf.json` is new. It shows up as "the installer says 1.3.4, but About inside the app says 1.3.5", and the version in crash logs does not match — extremely misleading when troubleshooting. This is **the same defect** as 1.3.0's D-02; only the drift point moved from the Rust upstream path to section targeting inside Cargo.toml.

**Suggested fix**

The correct implementation **already exists** — the python section of `desktop/build-frontend.sh:132-140` uses `re.search(r'^\[package\]([\s\S]*?)(?=^\[)', src, re.M)` to slice the section first. Move the same logic into `sync-version.sh` and have all three checks share it:

```bash
# android/sync-version.sh —— 换成段内定位
_cv="$(python3 -c "
import re,sys
s=open(sys.argv[1],encoding='utf-8').read()
m=re.search(r'^\[package\]([\s\S]*?)(?=^\[)', s, re.M)
if not m: sys.exit(1)
v=re.search(r'^version = \"([^\"]+)\"', m.group(1), re.M)
print(v.group(1) if v else '')
" "$CT")"
```

Change `scripts/check-manifest-consistency.js:191` and `.github/workflows/build.yml:235` to section-scoped reads as well.

> **Root-cause recommendation**: extract a **single version parser** (e.g. `scripts/version-facts.js`) that outputs `{versionName, versionCode, copies: {path: value}}`, and have the CI / checker / sync scripts all call it. When a new copy is added, add one line in the parser and all three follow automatically — this kills the M-1 / M-4 / M-5 class of problem in one stroke.

---

### B-2 [blocker] The i18n coverage test claims it "covers every Chinese UI string in the source", but 3 spots leak Chinese in the English state — **a genuine false negative**

**Location**

| File | Line | Note |
|---|---|---|
| `tests/i18n.test.js` | `:249` | Test name: `'词典覆盖源码里所有中文界面文案（缺一条就会静默回落中文）'` |
| `tests/i18n.test.js` | `:227` | `if (body.includes('${')) continue;` ← **the gap is exactly here** |
| `tests/i18n.test.js` | `:196-199` | The template scan only takes the first string argument of `TT('…')` |
| `app/js/app.js` | `:6836` | `` `<h2>歌单 · ${pls.list.length}</h2>` `` |
| `app/js/app.js` | `:6859` | `` `<h2>本机 · ${res.length} 个结果</h2>` `` |
| `app/js/app.js` | `:4742` | `` `${esc(TT('精彩评论 · {n}', { n: data.hot.length }))}` `` |

**Mechanism**

Line 227 of `extractUiStrings()` **skips every string literal containing `${` wholesale** (the comment says "a string with ${} cannot be a dictionary key"), and only supplements via `TT_RE` collecting "the first string argument of `TT('…')`".

But the 3 Chinese strings above are **not wrapped in `TT()`**; they are written straight into template literals with only the variables interpolated.

What appears in the runtime DOM is the **whole text node** `"歌单 · 12"`. `T()` first tries a whole-string hit (miss), then tries matching fragments at both ends — but a fragment must **start with a non-Chinese character** (`app/js/i18n.js:207` explicitly excludes `if (/[\u4e00-\u9fff]/.test(k.charAt(0))) return;`), so the leading character `歌` of `"歌单 · 12"` immediately rules out every candidate → returned as-is.

**Reproduction steps (measured)**

```bash
cd 仓库根目录 && node -e '
const fs=require("fs");
function fakeDocument(){const html={_classes:new Set(),classList:{toggle(n,o){o?html._classes.add(n):html._classes.delete(n)},contains(n){return html._classes.has(n)}},_attrs:{},setAttribute(k,v){html._attrs[k]=v},getAttribute(k){return html._attrs[k]}};return{body:null,documentElement:html,title:"Ripple 涟漪",addEventListener(){}};}
const win={};win.window=win;win.document=fakeDocument();
win.localStorage={getItem(){return null},setItem(){},removeItem(){}};
win.MutationObserver=undefined;win.CustomEvent=function(){};win.dispatchEvent=function(){};
new Function("window","document","localStorage","MutationObserver","CustomEvent","dispatchEvent",fs.readFileSync("app/js/i18n.js","utf8"))(win,win.document,win.localStorage,win.MutationObserver,win.CustomEvent,win.dispatchEvent);
new Function("window",fs.readFileSync("app/js/lang/en.js","utf8"))(win);
const I=win.I18n; I.setLang("en",true); const dict=I.dict("en");
for(const s of ["歌单 · 12","本机 · 3 个结果","精彩评论 · 5"]){
  const inDict=Object.prototype.hasOwnProperty.call(dict,s);
  console.log((inDict?"in-dict  ":"NOT-dict ")+(I.T(s)===s?"UNTRANSLATED ":"ok         ")+JSON.stringify(s));
}'
```

**Measured output**:

```
NOT-dict UNTRANSLATED "歌单 · 12"
NOT-dict UNTRANSLATED "本机 · 3 个结果"
NOT-dict UNTRANSLATED "精彩评论 · 5"
```

And `bash tests/run.sh` is **197/197 all green** — the tests did not notice at all.

**User-visible consequence**: in the English UI, the search result group headings are still `` `歌单 · 12` ``, `` `本机 · 3 个结果` ``, `` `精彩评论 · 5` ``. This is exactly the "silent fallback to Chinese" that the test claims to prevent. Also, `app/manifest.webmanifest:4`'s `"description": "一个会呼吸的手机音乐播放器 · 液态玻璃单套观感"` is likewise neither in the test's file list nor in the dictionary — so the app description when the PWA is installed to the desktop is inevitably Chinese in the English state.

**Suggested fix**

1. **Add an end-to-end assertion**: not "the string is in the dictionary", but "**the engine really turns this string into different text in the English state**". Using `I.T(s) !== s` as the criterion is the only way to catch cases like `` `精彩评论 · 5` `` where "the key exists but the whole string does not match":

   ```js
   test('英文态下这些动态文案真的被翻译了（不只是"在词典里"）', () => {
     const I = boot();
     I.setLang('en', true);
     const cases = ['歌单 · 12', '本机 · 3 个结果', '精彩评论 · 5'];
     const bad = cases.filter((s) => I.T(s) === s);
     assert.deepEqual(bad, [], '这些串在英文态下没被翻译：' + bad.join(' | '));
   });
   ```

2. **Split template strings containing `${` into static fragments** before checking — i.e. split `歌单 · ${n}` into the `歌单 · ` fragment and require that fragment to be a dictionary key or translatable by fragment matching.

3. Add `app/js/lyricfill.js`, `app/js/i18n.js`, `app/manifest.webmanifest` to the file list of `extractUiStrings()` (the first two currently have no Chinese UI copy, but leaving the list unchanged is a bet that none will ever be added).

---

## 2. Sixteen High

### H-1 [high] The i18n engine translates **remote data** (song title / lyrics / comments) into English — `SKIP_SEL` only takes effect "on insert", while the `textContent` and `characterData` paths bypass it entirely

**Location**

| File | Line | Note |
|---|---|---|
| `app/js/i18n.js` | `:62-73` | `SKIP_SEL` definition (explicitly lists `#npTitle` / `.np-lyric` / `.lyric` / `#cmtBody`) |
| `app/js/i18n.js` | `:350-378` | The three paths of `onMutate()` |
| `app/js/i18n.js` | `:308-322` | `walk()` — **only this one** checks `SKIP_SEL` |
| `app/js/app.js` | `:2653` | `$('#npTitle').textContent = t.title;` ← song title goes through textContent |

**Mechanism**

`SKIP_SEL` only takes effect on the **recursive insertion** path `walk()`. Runtime DOM mutation has three paths, and only the first checks `SKIP_SEL`:

```js
// app/js/i18n.js:358-371
if (m.type === 'characterData') {
  var t = m.target;
  if (t.__i18nLast === t.nodeValue) continue;
  t.__i18nSrc = null;          // 内容被业务代码改过，重新取原文
  translateTextNode(t);        // ← 没有任何 SKIP_SEL / 祖先检查！
} else if (m.type === 'childList') {
  for (var a = 0; a < m.addedNodes.length; a++) walk(m.addedNodes[a], true);  // walk 内会剪枝
} else if (m.type === 'attributes') {
  translateAttr(m.target, m.attributeName);   // ← 也没有 SKIP_SEL 检查
}
```

The `characterData` path calls `translateTextNode(t)` directly, **without checking whether that text node sits inside a SKIP_SEL container such as `#npTitle` / `#lyrCur` / `#cmtBody` / `#npLyric`**. So every `textContent = ` assignment in `app.js` (song title, lyric lines, comment counts) and every `setAttribute` (`aria-label`) gets translated.

**Reproduction steps (measured, jsdom really loading `i18n.js` + `en.js` + `index.html`)**

```js
const dom = new JSDOM(html, {runScripts:'outside-only', pretendToBeVisual:true, url:'http://localhost/'});
dom.window.eval(fs.readFileSync('app/js/i18n.js','utf8'));
dom.window.eval(fs.readFileSync('app/js/lang/en.js','utf8'));
dom.window.I18n.setLang('en', true);
dom.window.document.querySelector('#npTitle').textContent = '全部';
setTimeout(() => console.log(dom.window.document.querySelector('#npTitle').textContent), 80);
```

**Measured output**:

```
#npTitle.textContent AFTER = "All"     ← 歌名「全部」被译成 All
#npTitle.textContent AFTER = "Dark"    ← 歌名「深」被译成 Dark
```

**User-visible consequence**

1. **Song titles get translated**: any song title that happens to be a short word in the dictionary (`全部`/`深`/`浅`/`自动`/`推荐`/`本地`/`在线`/`无损`/`下载`/`未知`/`已刷新`/`登录成功`…, and `lang/en.js` has hundreds of such short words of ≤4 characters) becomes `All` / `Dark` / `Auto` in the English UI. The title the user sees **does not match** the file actually playing.
2. **Lyrics get translated**: any Chinese lyric line that hits a short-word entry as a whole, or hits a fragment at the end/start (` 分钟` → ` min`), gets rewritten into mixed Chinese-English, e.g. `"等 30 分钟"` → `"等 30 min"`.
3. **Comments get translated**: words like `深`, `全部`, `自动` written by users in the comment panel get replaced.

**Suggested fix**

Promote "ancestor pruning" into one shared predicate and call it on all three paths:

```js
// app/js/i18n.js：新增
function inSkip(node) {
  var el = node.nodeType === 1 ? node : node.parentElement;
  while (el) {
    if (el.matches && el.matches(SKIP_SEL)) return true;
    el = el.parentElement;
  }
  return false;
}

// onMutate 的三条通路全部加守卫
if (m.type === 'characterData') {
  var t = m.target;
  if (t.__i18nLast === t.nodeValue) continue;
  if (inSkip(t)) { t.__i18nSrc = null; continue; }   // ← 新增
  t.__i18nSrc = null;
  translateTextNode(t);
} else if (m.type === 'attributes') {
  if (inSkip(m.target)) continue;                    // ← 新增
  translateAttr(m.target, m.attributeName);
}
```

Also recommended: have `walk()` use `inSkip` when recursing into children as well (currently `walk` only checks its own `matches`, and children of `#cmtBody` such as `.cmt` do not hit any rule beyond `.cmt-body`).

---

### H-2 [high] `translateAttr`'s source-text cache **is never refreshed** — any new copy written by `setAttribute` is rewritten by the engine back to the old translation

**Location**

| File | Line | Note |
|---|---|---|
| `app/js/i18n.js` | `:283-301` | `translateAttr()` |
| `app/js/i18n.js` | `:368-370` | The attributes branch of `onMutate()` |
| `app/js/app.js` | `:4916` | `btn.setAttribute('aria-label', open ? '收起导航' : '展开导航');` ← business write point |

**Mechanism**

`translateAttr` caches the "source text" in `el.__i18nAttr[name]`, and writes it **only the first time**:

```js
// app/js/i18n.js:297-300
if (!has(el.__i18nAttr, name)) el.__i18nAttr[name] = core;   // 只在第一次缓存
var next = T(el.__i18nAttr[name]);                          // 永远用缓存的旧原文
var full = parts[0] + next + parts[2];
if (full !== v) el.setAttribute(name, full);                // 把旧译文写回去
```

And the attributes branch of `onMutate` **has no criterion for "this is what we wrote ourselves"** (the `characterData` branch has the `t.__i18nLast === t.nodeValue` self-trigger protection; the attributes branch **has no counterpart**). So:

1. Business code does `el.setAttribute('aria-label', '展开导航')`;
2. The observer receives an attributes record → `translateAttr(el, 'aria-label')`;
3. `el.__i18nAttr['aria-label']` already holds the cached `'收起导航'` → **not refreshed**;
4. `T('收起导航')` → `'Collapse navigation'`;
5. `full !== v` → `el.setAttribute('aria-label', 'Collapse navigation')` — **the new value the business just wrote is overwritten back**.

**Reproduction steps (measured)**

```js
const btn = dom.window.document.createElement('button');
btn.setAttribute('aria-label', '收起导航');
dom.window.document.body.appendChild(btn);
// 等观察器处理完（80ms）后：
//   after set: aria-label = "Collapse navigation"
//   __i18nAttr = {"aria-label":"收起导航"}
btn.setAttribute('aria-label', '展开导航');
// 再等 80ms 后实测输出：
//   after business change to 展开导航: aria-label = "Collapse navigation"
//   __i18nAttr = {"aria-label":"收起导航"}
//   期望 "Expand navigation"（源文本刷新后）→ 实际仍是旧译文
```

**User-visible consequence**: in the English UI, the `aria-label` of the collapse-sidebar button **always reads "Collapse navigation"** whether the navigation is expanded or collapsed. Screen-reader (TalkBack / VoiceOver) users get a wrong state description — this is a real accessibility error, not just a wording problem. The same applies to any dynamic update of `aria-label` / `title` / `placeholder`.

**Suggested fix**

```js
// app/js/i18n.js：translateAttr 增加源文本刷新与自激标记
if (!has(el.__i18nAttr, name) || el.__i18nAttr[name] !== core) {
  el.__i18nAttr[name] = core;      // ★ 当前值与缓存不一致 → 业务改了原文，刷新
}
var next = T(el.__i18nAttr[name]);
var full = parts[0] + next + parts[2];
if (full !== v) {
  el.__i18nAttrLast = el.__i18nAttrLast || {};
  el.__i18nAttrLast[name] = full;   // ★ 记下我们写的值
  el.setAttribute(name, full);
}

// onMutate 的 attributes 分支
} else if (m.type === 'attributes') {
  var el = m.target, nm = m.attributeName;
  if (el.__i18nAttrLast && el.__i18nAttrLast[nm] === el.getAttribute(nm)) continue;  // ★ 自激跳过
  translateAttr(el, nm);
}
```

---

### H-3 [high] "Restore defaults" also resets `lang` to Chinese but **does not notify the i18n engine** → the UI stays English, the saved state is already Chinese, and the next launch silently switches back to Chinese

**Location**

| File | Line | Note |
|---|---|---|
| `app/js/app.js` | `:6345-6387` | The `#rowReset` handler |
| `app/js/app.js` | `:6356` | `Store.state.settings = Object.assign({}, DEFAULTS);` ← `lang` goes back to `'zh'` |
| `app/js/app.js` | `:6359` | `Store.save();` ← **immediately persists `lang:'zh'`** |
| `app/js/app.js` | `:6385-6386` | `syncSettingsUI(); renderAll();` ← neither touches i18n |
| `app/js/store.js` | `:22` | `DEFAULTS.lang = 'zh'` |

**Mechanism**

`#rowReset` replaces the whole settings object with `DEFAULTS`, so `lang` becomes `'zh'`. But along that whole path:
- `applyLangSetting()` (`app.js:361`) is **not** called → `I18n.setLang()` is not called → the UI stays English;
- `renderLangSeg()` (`app.js:374`) is **not** called → the "UI language" segmented control on the settings page still highlights English.

It has been measured and confirmed that `renderLangSeg()` is called only at `app.js:370` (inside `applyLangSetting`) and `app.js:411` (inside `setLang`), and `syncSettingsUI()` **does not** contain it.

**Reproduction steps (measured)**

1. Settings → UI language → English.
2. Settings → Storage → "Restore default settings" → confirm.
3. Symptom: the UI **is still entirely English**, and the "UI language" control still shows English (inconsistent with the actual setting).
4. Kill the app and restart → the UI turns **Chinese** (the language was silently switched back).

**Measured output**:

```
=== After #rowReset: Store.state.settings = DEFAULTS (lang->zh) but I18n.setLang NOT called ===
  DEFAULTS.lang would be: zh
  I18n.lang stays: en   <-- UI still English while setting says zh
  applyLangSetting called in reset block? false
  renderLangSeg called in reset block? false
  renderLangSeg inside syncSettingsUI? false
```

**User-visible consequence**: the user tapped "Restore defaults", and the UI language did get "restored" — but **you cannot tell at that moment**; it only suddenly turns Chinese on the next launch. And the saved state is already Chinese, which confirms the inexplicable phenomenon of "reopening the app turns it Chinese".

**Suggested fix**

Language is not part of "theme and playback options" and should be excluded from the reset:

```js
// app/js/app.js #rowReset：
const keepLang = S().lang;                 // ★ 语言不属于「主题与播放选项」
Store.state.settings = Object.assign({}, DEFAULTS);
S().lang = keepLang;                       // ★
...
applyLangSetting();                        // ★ 同步引擎 + 原生 + 分段控件
```

If the product intent really is "restoring defaults also resets the language", then it should call `applyLangSetting()` (`app.js:361`) instead of only mutating the Store, and add `renderLangSeg()` to `syncSettingsUI()`.

---

### H-4 [high] The `SHELL` list in `sw.js` is missing `./js/lyricfill.js` → a first offline launch gets a 504 for that script, and **`app.js:3342` throws a TypeError without any guard**

**Location**

| File | Line | Note |
|---|---|---|
| `app/index.html` | `:917` | `<script src="js/lyricfill.js"></script>` |
| `app/sw.js` | `:3-15` | `const SHELL = [...]` — **no** `./js/lyricfill.js` |
| `app/sw.js` | `:82` | Offline fallback for code-type assets: `return new Response('', { status: 504, statusText: 'Offline' });` |
| `app/js/app.js` | `:16` | `const LF = window.LyricFill \|\| null;` |
| `app/js/app.js` | `:3342` | `setKaraoke(rows[focus], LF.lineProgress(...))` ← **no `!LF` guard** |
| `app/js/app.js` | `:3116` | `if (!LF) return;` ✅ guarded |
| `app/js/app.js` | `:7085` | `if (!lyricLines \|\| !lyricLines.length \|\| !LF) { _sbDiag.skip++; return; }` ✅ guarded |

**Mechanism**

`lyricfill.js` was added in 1.3.3 (`git log --diff-filter=A` → `f05c93d`); at the time only `index.html` was changed, **`sw.js` was not**. 1.3.5 changed `SHELL` (added `i18n.js` / `lang/en.js`) but **still did not add `lyricfill.js`**.

First offline launch → `index.html` requests `js/lyricfill.js` → the SW hits the `isCode` branch → the network fails → `caches.match(req)` misses (it is not in `SHELL`) → falls through to `sw.js:82` and returns a **504 with an empty body** → the browser treats it as an HTTP error, the `<script>` does not execute → `window.LyricFill` is `undefined` → `LF` = `null`.

Then `Player.on('time', ...)` (`app.js:2448`) calls `syncLyric()` **every 100ms** → reaches `LF.lineProgress(...)` at `app.js:3342` → **`TypeError: Cannot read properties of null (reading 'lineProgress')`**.

**User-visible consequence**: on a first offline launch, **karaoke lyric fill / line-change highlight / lyric blur all break across the board and an exception is thrown every 100ms**, instead of degrading gracefully. The main render path for the three lyric lines (`syncLyric`) is precisely the one that **missed the guard out of the three call sites** — the same "lyric rendering" list was copied three times, each writing its own protection.

**Reproduction steps**

```bash
cd 仓库根目录
grep -n "lyricfill" app/index.html app/sw.js
#   app/index.html:917:<script src="js/lyricfill.js"></script>
#   （sw.js 无输出 ← 就是漏项）
grep -n "const LF = \|!LF" app/js/app.js
#   16:  const LF = window.LyricFill || null;
#   3116:    if (!LF) return;
#   7085:    if (!lyricLines || !lyricLines.length || !LF) { _sbDiag.skip++; return; }
sed -n '3340,3343p' app/js/app.js
#   3342:      setKaraoke(rows[focus], LF.lineProgress(lyricLines, i, t, Player.duration()));
```

Real-device reproduction: launch once with network (so the SW finishes installing) → enable airplane mode → kill the process completely → cold start → lyrics have no fill, and the console emits a `TypeError` every 100ms.

**Suggested fix**

1. Add `'./js/lyricfill.js'` to the `SHELL` in `app/sw.js` (positioned after `lrc.js` and before `store.js`, consistent with `index.html:917`).
2. **Add a `!LF` guard at `app/js/app.js:3342`**, consistent with `:3116` / `:7085` — that is the real defense; the SW list is only the first line:
   ```js
   if (rows[focus]) {
     const prevFocus = _lyricFocusNode;
     if (prevFocus && prevFocus !== rows[focus]) clearKaraoke(prevFocus);
     _lyricFocusNode = rows[focus];
     if (LF) setKaraoke(rows[focus], LF.lineProgress(lyricLines, i, t, Player.duration()));
   }
   ```
3. **Add a machine check** (see M-2): every `<script src="js/...">` in `index.html` must be in the `SHELL` of `sw.js`.

---

### H-5 [high] The version copies in `CrashLog.java` / `RippleApp.java` are **completely outside the checker's coverage**

**Location**

| File | Line | Note |
|---|---|---|
| `scripts/check-manifest-consistency.js` | `:189-198` | The `checks` array of `checkVersions()` has only 4 entries: `tauri.conf.json` / `Cargo.toml` / `Cargo.lock` / `app/js/version.js` — **no `CrashLog.java` / `RippleApp.java` / `build.gradle`** |
| `android/sync-version.sh` | `:132-141` | These two files **are in fact written by the sync script** |

**Mechanism**

The comment on `checkVersions()` says "the version number is consistent in **four places**", and the implementation really checks only four. But `sync-version.sh` actually syncs **8 places** (build.gradle / CrashLog / RippleApp / version.js / sw.js / tauri.conf.json / Cargo.toml / Cargo.lock). **The checker's list and the sync script's list are themselves inconsistent** — exactly this repository's number-one defect pattern, except this time it is "list drift between the checker and the thing being checked".

**Reproduction steps (measured)**

```bash
cd /tmp && rm -rf mut && mkdir -p mut && cd mut
R=仓库根目录
mkdir -p scripts app/js app android/app/src/main/java/com/ripple/app desktop/src-tauri/src
cp $R/scripts/check-manifest-consistency.js scripts/; cp $R/version.json $R/server.js .
cp $R/app/js/netease.js $R/app/js/app.js $R/app/js/version.js app/js/; cp $R/app/sw.js app/
cp $R/android/app/src/main/java/com/ripple/app/NeteaseClient.java $R/android/app/src/main/java/com/ripple/app/CrashLog.java android/app/src/main/java/com/ripple/app/
cp $R/desktop/src-tauri/src/netease.rs desktop/src-tauri/src/
cp $R/desktop/src-tauri/tauri.conf.json $R/desktop/src-tauri/Cargo.toml $R/desktop/src-tauri/Cargo.lock desktop/src-tauri/

# 手工把 CrashLog 的版本改坏
sed -i 's/version: 1.3.5 (" + 135 + ")/version: 1.2.0 (" + 120 + ")/' \
  android/app/src/main/java/com/ripple/app/CrashLog.java
node scripts/check-manifest-consistency.js; echo "EXIT=$?"
```

**Measured output**: `✓ 版本号 1.3.5 (135) 四处一致` → `全部通过 ✓` → **EXIT=0**.

Changing `FALLBACK_VERSION_TAG = "version=1.3.5(135)"` at `RippleApp.java:28` to `"version=1.2.0(120)"` the same way → also EXIT=0.

**User-visible consequence**: the crash report header (`CrashLog.java:310`) and the startup log (`RippleApp.java`) will write the old version number while the checker reports green. These two copies are **the only version identifiers available when troubleshooting** — this is especially fatal when crash reports from an old APK are collected (the user installed the new build, yet the report says an old version number, and the whole troubleshooting direction goes off the rails).

**Suggested fix**

Bring the `checks` array of `checkVersions()` up to 8 entries, one-to-one with the sync targets in `sync-version.sh`; and add a **self-check** to the checker: assert that the length of the `checks` array equals the number of sync targets in the sync script. Better still, have the checker **parse the target file list out of `sync-version.sh`** instead of hand-copying it.

---

### H-6 [high] The upstream path consistency check covers only 13 of the 17 commands, so path drift in 4 commands stays invisible

**Location**

| File | Line | Note |
|---|---|---|
| `scripts/check-manifest-consistency.js` | `:132` | `const allCmds = new Set([...javaPaths.keys(), ...nodePaths.keys(), ...rustPaths.keys()]);` |
| `scripts/check-manifest-consistency.js` | `:138` | `if (paths.length < 2) continue; /* 只有一端实现的命令不求一致 */` |

**Mechanism**

The path-extraction regex requires the command name to be **immediately adjacent** to `post(path)` / `ncmPost(path)` / `self.post(path)`. Three real-world forms are not covered:

- Java's `case "recommend": return recommend(p);` (delegates to a method)
- server.js's `case 'search':` computes the body first and then calls `ncmPost(...)` — anything outside a 240-character window is not captured
- Newline/indentation differences inside Rust match arms

When fewer than 2 sides are hit it `continue`s, so **path drift in these commands never raises an alarm**.

**Reproduction steps (measured)**

```bash
cd 仓库根目录 && cat > /tmp/cov.js <<'JSEOF'
const fs=require("fs");
const read=(p)=>fs.readFileSync(p,"utf8");
function extractMap(src,patterns){const map=new Map();for(const re of patterns){for(const m of src.matchAll(re)){if(m[1]&&m[2])map.set(m[1],m[2]);}}return map;}
const nodePaths=extractMap(read("server.js"),[/case\s+'([a-z_]+)'\s*:\s*(?:[\s\S]{0,240}?)return\s+ncmPost\(\s*'([^']+)'/g]);
const javaPaths=extractMap(read("android/app/src/main/java/com/ripple/app/NeteaseClient.java"),[/case\s+"([a-z_]+)"\s*:\s*(?:[\s\S]{0,240}?)post\(\s*"([^"]+)"/g]);
const rustPaths=extractMap(read("desktop/src-tauri/src/netease.rs"),[/"([a-z_]+)"\s*=>\s*self\.post\(\s*"([^"]+)"/g]);
const all=new Set([...javaPaths.keys(),...nodePaths.keys(),...rustPaths.keys()]);
let compared=0; const blind=[];
for(const c of [...all].sort()){
  const srcs=[javaPaths.has(c)&&"java",nodePaths.has(c)&&"node",rustPaths.has(c)&&"rust"].filter(Boolean);
  if(srcs.length>=2) compared++; else blind.push(c+"  (only "+srcs.join(",")+")");
}
console.log("union:",all.size,"| path-compared:",compared,"| PATH-BLIND:",blind.length);
for(const b of blind) console.log("   -",b);
JSEOF
node /tmp/cov.js
```

**Measured output**:

```
union: 17 | path-compared: 13 | PATH-BLIND: 4
   - logout  (only java)
   - playlist_tracks  (only java)
   - recommend  (only java)
   - song_url  (only node)
```

**User-visible consequence**: `song_url` (fetching the playback URL) and `recommend` (daily recommendations) are core features — a wrong `song_url` path means **no sound at all**, a wrong `recommend` path means **an empty home recommendation feed**. The reason 1.3.0's D-09 "Rust writing personal/fm" could be caught is that `personal_fm` happened to be written in the immediately-adjacent `post(path)` form on all three platforms; when the same class of defect lands on `song_url` / `recommend`, the checker says nothing.

**Suggested fix**

Do not guess with regexes. Read from **each platform's own "command → upstream path" truth table**, or at least loosen the extraction:

- On the Rust side, scan the whole match arm (find `post("path")` inside the `"cmd" => { ... }` block)
- On the Java side, scan the whole case block
- Change the assertion from "compare only when ≥2 sides" to "**every command must appear on all three platforms**", and report explicitly which side is missing

And add a mutation regression case for each of these 4 blind commands (following the `withMutatedCopy` pattern in `tests/manifest-consistency.test.js`).

---

### H-7 [high] The 413 path in `server.js` calls `req.destroy()`, poisoning the next request in the keep-alive connection pool → client gets `ECONNRESET`

**Location**

| File | Line | Note |
|---|---|---|
| `server.js` | `:1156-1162` | Size-exceeded branch: `json(res, 413, {...}); req.destroy();` |
| `server.js` | `:930-938` | The `json()` helper — **only sets `Content-Length`, no `Connection: close`** |

**Mechanism**

When the size limit is exceeded, the server **first writes the 413 response (including `Content-Length`)** and then hard-closes the socket with `req.destroy()`. At that point the client is still writing the request body (300KB) into this socket; the socket is destroyed mid-write → the client side reports `ECONNRESET`.

And because the 413 response itself carries `Content-Length` and `Connection: keep-alive`, **Node's http client believes the connection is reusable** and puts it back into the global agent's idle pool. The next request reuses this already-destroyed socket → `ECONNRESET`.

**Reproduction steps (measured, 4 failures out of 30 iterations)**

```js
// 复现脚本要点：起一个真实 server.js 子进程，先发一个 300KB 的 413 请求，
// 再发一个正常请求；两者都在同一个池化 agent 上
const p413 = request(p, {method:'POST', path:'/ncm/search',
  headers:{..., 'Content-Length': Buffer.byteLength(big)}, body: big});
const pnext = request(p, {method:'POST', path:'/ncm/logout',
  headers:{...}, body:'{}'});
await Promise.all([p413, pnext]);
```

**Measured output**:

```
iter 8:  NEXT FAILED ECONNRESET <<<<
iter 9:  NEXT FAILED ECONNRESET <<<<
iter 12: NEXT FAILED ECONNRESET <<<<
iter 26: NEXT FAILED ECONNRESET <<<<
SUMMARY ok=26 fails=4
```

**User-visible consequence**: in local proxy mode, as soon as the user (or some script on the page) sends one oversized `/ncm/*` request, **the very next request fails at random**, which surfaces in the frontend as "tapped it and nothing happened" or "the API occasionally returns 502". This has also made the `S-13-e2e 退出登录` case in `tests/server-http.test.js` **fail intermittently** when `bash tests/run.sh` runs the full suite (running that file alone 3 times all passed; in the full run it intermittently hit `ECONNRESET`).

**Suggested fix**

Explicitly close the connection when writing the 413 response, so the client does not reuse this socket:

```js
// server.js:1156-1162
try {
  res.setHeader('Connection', 'close');      // ★ 不要复用被销毁的 socket
  json(res, 413, { code: 413, msg: 'body too large' });
} catch (e) {}
try { req.destroy(); } catch (e) {}
```

**Measured verification**: with the same reproduction script, after the change **30/30 all passed** (26/30 before).

---

### H-8 [high] Android notification channel names **never update** after a language switch — it is an early `return` in the code, not an "Android platform limitation"

**Location**

| File | Line | Note |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/HttpBridge.java` | `:266-268` | `NotificationChannel ch = nm.getNotificationChannel(id); if (ch != null) return;` |
| `android/app/src/main/java/com/ripple/app/PlaybackService.java` | `:200-201` | Same as above |
| `android/app/src/main/java/com/ripple/app/HttpBridge.java` | `:61-66` | Comment: "the channel name only takes effect when **first created**… this is Android behavior, not a missed change" |
| `CHANGELOG.md` | 1.3.5 "Known limitations" | "Once an Android notification channel is created, the system will not allow renaming — after switching language, channel names for channels that **already exist** only update after a reinstall/data wipe. This is platform behavior, not a missed change." |

**Mechanism**

This CHANGELOG explanation is **inaccurate**. The Android official documentation for `NotificationManager.createNotificationChannel()` says:

> This can also be used to restore a deleted channel and to update an existing channel's **name, description, group, and/or importance**.

That is: **calling `createNotificationChannel()` again does update an existing channel's name and description** (only the user-modifiable items such as importance / sound / vibration are ignored). What actually prevents the update is not the platform but the `if (ch != null) return;` in the code — if the channel already exists it returns immediately, **never even reaching `createNotificationChannel()`**.

**User-visible consequence**: after the user switches the language to English in settings, the channel names under system settings → notifications → Ripple are still `正在播放`, `Ripple 通知`, `Ripple 提示（有声音）`. Meanwhile the UI, toasts, and notification-bar buttons are all in English — **Chinese and English mixed inside the same app**, and this state **never heals itself** (short of clearing data or reinstalling).

**Reproduction steps**

1. Launch the app for the first time after installing (the channels get created in Chinese at this point).
2. Settings → UI language → English.
3. Open system settings → apps → Ripple → notifications.
4. Observe the three channel names: `正在播放`, `Ripple 通知`, `Ripple 提示（有声音）` — **still Chinese**.
5. Switch back to Chinese and then to English again; the channel names still do not change.

**Suggested fix**

Delete the early `return` so that `createNotificationChannel()` is called every time (it is an idempotent update for an existing channel):

```java
// android/app/src/main/java/com/ripple/app/HttpBridge.java:260-278
private void ensureChannel(boolean quiet) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm =
            (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm == null) return;
    String id = quiet ? CH_QUIET : CH_ALERT;
    /* createNotificationChannel 对已存在的渠道是「更新 name/description」，
       所以这里**不能**因为渠道已存在就 return —— 否则切语言后渠道名永远不变。 */
    NotificationChannel ch;
    if (quiet) {
        ch = new NotificationChannel(id, nameQuiet(), NotificationManager.IMPORTANCE_LOW);
        ch.setDescription(descQuiet());
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
    } else {
        ch = new NotificationChannel(id, nameAlert(), NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription(descAlert());
    }
    nm.createNotificationChannel(ch);   // ← 每次都调用，实现改名
}
```

The same applies to `PlaybackService.createChannel()` (`:196-214`).

> **Supporting change**: after a language switch, creating the channels needs to be **triggered again**. You can append `ensureChannel(true); ensureChannel(false);` at the end of `HttpBridge.setLang()` (`:296`) so channel names update immediately after the switch.

**Also fix the "Known limitations" paragraph in the CHANGELOG** — it recorded a code bug as a platform limitation, which will stop future maintainers from fixing it.

---

### H-9 [high] The local server listens on `0.0.0.0` + tokens can be issued with forged request headers → any device on the same LAN can directly operate the user's NetEase Cloud account

**Location**

| File | Line | Note |
|---|---|---|
| `server.js` | `:1326` | `server.listen(PORT, '0.0.0.0', ...)` — listens on all interfaces |
| `server.js` | `:347-372` | `allowedHosts()` — **adds every local interface IP (including LAN IPs) to the Host whitelist** |
| `server-security.js` | `:118-140` | `browserSignalOk()` — accepts forgeable `Sec-Fetch-*` headers |
| `server-security.js` | `:101-107` | `originAllowed()` — with no `Origin`, passes as long as `Sec-Fetch-Site: same-origin/none` |
| `SECURITY.md` | `:61` | Claims the threat model is "**defending against the LAN** / web pages on the internet attacking your API cross-site" |

**Mechanism**

Three things stack up into a complete unauthorized-access chain:

1. `server.listen(PORT, '0.0.0.0')` → the service is reachable across the whole LAN (README:101 also explicitly teaches users "connect the phone to the same Wi-Fi and visit `http://<your IP>:8080`" — **this is intentional product design**).
2. `allowedHosts()` puts **every non-internal interface IP** from `os.networkInterfaces()` into the whitelist → a LAN device can pass the Host check with `Host: 192.168.x.x:8080` (the 421 defense fails).
3. `browserSignalOk()` only checks `Sec-Fetch-Site` / `Sec-Fetch-Mode` / `Origin` / `Referer`. These headers **can be forged by the client itself** — the comment at `server-security.js:112-117` actually already says so ("anyone who can run a program on the same machine can forge these headers freely").
4. The token is bound to the **source IP** → a token issued by a LAN device from `192.168.x.x` **can be used from exactly `192.168.x.x`**, so the IP binding defense does nothing at all.
5. With that token, `/ncm/*` calls the NetEase Cloud APIs carrying the `MUSIC_U` from `.ripple-cookie`.

**Reproduction steps (measured, end to end)**

```bash
# 1) 起服务（默认监听 0.0.0.0）
DD=$(mktemp -d); node server.js 18077 --data-dir $DD &
sleep 2

# 2) 伪造浏览器头签发令牌（无 Origin / Referer）
TK=$(curl -s -H 'Host: localhost:18077' \
      -H 'Sec-Fetch-Site: same-origin' -H 'Sec-Fetch-Mode: no-cors' \
      http://127.0.0.1:18077/ripple-token.js | grep -oP '"[a-f0-9]{32}"' | tr -d '"')
echo "token = $TK"        # 实测：6b234b7b3cabc5903264d6d29fac5d7a

# 3) 用它调用 /ncm/*
curl -s -o /dev/null -w "HTTP %{http_code}\n" -X POST http://127.0.0.1:18077/ncm/status \
  -H 'Host: localhost:18077' -H "X-Ripple-Token: $TK" \
  -H 'Origin: http://localhost:18077' -H 'Content-Type: application/json' -d '{}'
# 实测：HTTP 200

# 4) 从局域网 IP 签发（模拟同一 Wi-Fi 下的另一台设备）
LANIP=$(node -e "const n=require('os').networkInterfaces();for(const k in n)for(const x of n[k]||[])if(x.family==='IPv4'&&!x.internal)console.log(x.address)" | head -1)
curl -s -H "Host: $LANIP:18078" -H 'Sec-Fetch-Site: same-origin' -H 'Sec-Fetch-Mode: no-cors' \
  http://$LANIP:18078/ripple-token.js
# 实测返回：window.RIPPLE_TOKEN="dcb81e1ae1f816e0db19621f638b7f23";
```

**User-visible consequence**: any device on the same Wi-Fi (a guest phone on the guest Wi-Fi, a colleague on the corporate LAN, even a compromised IoT device) can obtain a token **without any credentials**, and then use the user's NetEase Cloud login state to call `/ncm/likelist` (read favorites), `/ncm/like` (modify favorites), `/ncm/comment_add` (post comments), `/ncm/logout` (log the user out). **This is not a read-only exposure like "reading song titles"; it is a writable account operation.**

**On the wording in `SECURITY.md` (needs fixing as well)**

`SECURITY.md:61` says: "This project's threat model is 'defending against the LAN / web pages on the internet attacking your API cross-site', not 'defending against programs on this machine that already have equivalent privileges'". **These two things have been conflated in the LAN scenario**:

- "A program on the same machine" is indeed outside the threat model (it can already read your cookie file).
- But "another device on the LAN" is **explicitly written into** the threat model, and the current implementation is **completely open** to it — listening on `0.0.0.0` plus forged headers is enough to get a token.

`SECURITY.md:56-60` actually already admits that "`curl -H 'Sec-Fetch-Site: same-origin' ...` can obtain a token", but files it under the "same-machine program" category; **LAN devices can do exactly the same**. There is a gap between the documentation and the implementation.

**Suggested fix** (ordered by effort, lowest first)

1. **Lowest cost**: change the default listen address to `127.0.0.1` and require an explicit flag (e.g. `--lan`) when phone access is needed. That turns "LAN access" into something the **user actively enables** rather than something open by default.
2. **While keeping LAN access**: bind the token to an **HttpOnly session cookie that only a browser page can obtain** (the server issues `Set-Cookie`), which command-line tools cannot fabricate out of thin air. Forging `Sec-Fetch-*` headers no longer yields the cookie → no token.
3. **Require a real Origin/Referer at the issuing endpoint**: i.e. `browserSignalOk()` should reject when there is no `Origin` **and** no `Referer` (currently it allows the "none of the three, but Sec-Fetch present" case).
4. **Add a user-visible confirmation layer to `/ncm/*`**: e.g. print a conspicuous line in the server log the first time a token is issued to a new IP (`[ripple] 新 IP 签发令牌：192.168.x.x`), so the user can notice.

> **Also update `SECURITY.md`** and change the "defending against the LAN" sentence to wording consistent with the implementation (e.g. "by default it only listens on the local machine; after enabling `--lan`, devices on the same subnet can reach it, and the current token mechanism is not sufficient to resist active attacks from the same subnet"), so the docs stop conveying a stronger sense of safety than the implementation provides.

---

### H-10 [high] `mediaState` in the desktop `bridge.js` is a "fake implementation" → the settings page shows "Controllable from notification bar / lock screen / headset buttons", but tapping does nothing

**Location**

| File | Line | Note |
|---|---|---|
| `desktop/bridge.js` | `:75` | `mediaState: function () { return false; }` |
| `desktop/bridge.js` | `:256-260` | Comment: "**deliberately not implementing** those media/notification methods Android has… fabricating one more fake implementation would only make the UI show 'supported' while tapping does nothing — **worse than not supporting it**" |
| `desktop/bridge.js` | `:234-237` | `platform: 'desktop'` — an explicit platform marker is already available |
| `app/js/app.js` | `:5217` | `const hasNativeMedia = !!(window.RippleNative && typeof window.RippleNative.mediaState === 'function');` |
| `app/js/app.js` | `:5218-5220` | `hasNativeMedia ? '通知栏 / 锁屏 / 耳机键可控' : ...` |

**Mechanism**

`app.js:5217` uses `typeof ... === 'function'` to decide "whether media notifications are supported". And `bridge.js:75` happens to provide a **function of the same name that returns `false`** → `hasNativeMedia` is **true** → the settings page shows "Controllable from notification bar / lock screen / headset buttons".

But the desktop build **has no** `PlaybackService`-style foreground service + MediaSession at all; this hint is **fake**.

This **directly contradicts** the warning `bridge.js:256-260` writes itself: that passage says exactly "fabricating one more fake implementation would only make the UI show 'supported' while tapping does nothing". And `mediaState` is precisely such a fake implementation.

**Incidental defect**: Android's signature is `mediaState(String title, String artist, String album, String coverUrl, String durationMs, String positionMs, boolean playing)` (`HttpBridge.java:431`), while `bridge.js:75` is a **0-argument** function. When `app.js:7780` calls `N.mediaState(t.title, ..., !!Player.playing)`, the arguments are silently dropped — although nothing breaks for now because it always returns false, this "shape mismatch" will mask a real implementation later.

**User-visible consequence**: desktop users see the promise "Controllable from notification bar / lock screen / headset buttons" under "Settings → Notifications and background", but headset buttons, lock-screen controls, and notification-bar controls **all do nothing**. Users either assume it is broken or keep trying.

**Reproduction steps**

1. Start Ripple on desktop (Windows / Linux).
2. Settings → Notifications and background → look at the description text in the "Media playback control" row.
3. Symptom: it shows "Controllable from notification bar / lock screen / headset buttons".
4. Press the keyboard media key (Play/Pause) → no response; lock the screen → no media controls.

**Suggested fix**

Either **delete** the fake `mediaState` in `bridge.js` (so the `typeof` test naturally becomes false), or make it match the Android signature but **also** change the check at `app.js:5217` to look at real capability:

```js
// desktop/bridge.js —— 删掉 mediaState 这一行（不要占位实现）
```

```js
// app/js/app.js:5217 —— 改用显式的平台标记（bridge.js:234-237 已经提供了）
const isDesktop = !!(window.RippleNative && window.RippleNative.platform === 'desktop');
const hasNativeMedia = !isDesktop
  && !!(window.RippleNative && typeof window.RippleNative.mediaState === 'function');
```

> The comment at `bridge.js:234-237` explicitly says "an explicit marker does not lie" — the `platform` field exists for exactly this purpose, only the placeholder `mediaState` implementation routes around that mechanism.

---

### H-11 [high] The desktop `bridge.js` is missing 16 Android bridge methods → the entire class of "works on the phone, does not work on the desktop" has no machine guardrail

**Location**: `desktop/bridge.js` (as a whole), `android/app/src/main/java/com/ripple/app/HttpBridge.java` (28 `@JavascriptInterface` methods), `scripts/check-manifest-consistency.js` (**does not check `bridge.js` at all**)

**Measured difference set** (present on Android, missing on desktop):

```bash
cd 仓库根目录
grep -A2 "@JavascriptInterface" android/app/src/main/java/com/ripple/app/HttpBridge.java \
  | grep -oP 'public\s+[\w<>\[\]\.]+\s+\K\w+(?=\()' | sort -u > /tmp/java_m.txt
grep -oP '^\s{4}\K\w+(?=\s*:\s*function)' desktop/bridge.js | sort -u > /tmp/desk_m.txt
comm -23 /tmp/java_m.txt /tmp/desk_m.txt
```

**Measured output (16 missing)**:

```
checkUpdate        clearSafeMode      downloadUpdate     installUpdate
jsError            log                logDump            logFlush
logPath            mediaProgress       notifyGranted      requestNotifyPermission
setPlaying         systemBars          systemDark         updateCurrentVersion
```

**Mechanism and user-visible consequences**

| Missing method | Frontend consumer | User-visible consequence |
|---|---|---|
| `systemDark` | `app/js/app.js:304-305` | Desktop cannot read the system dark-mode switch → the "follow system" theme on desktop **always goes light** (because when it cannot read it, it falls back to a media query, and Tauri's media query does not follow system settings) |
| `log` / `logFlush` / `logDump` / `logPath` | `app/js/log.js:37,72,89,111` | **The desktop build has no native logs at all**. `nativeDump()` in `log.js` falls back to the in-memory `dump()`, so logs only live in page memory → **lost the moment the window closes**, and no log file can be exported for troubleshooting |
| `jsError` | the global error fallback in `app/js/log.js` | Desktop JS exceptions do not enter native logs → no scene data when troubleshooting |
| `mediaProgress` / `setPlaying` | media progress sync | Desktop progress/playback state cannot be pushed to native |
| `systemBars` | status bar / navigation bar immersion | Desktop has no need for this, but **the frontend call is gated on `typeof`**, so its absence actually degrades correctly |
| `checkUpdate` / `downloadUpdate` / `installUpdate` / `updateCurrentVersion` | `app.js:6410+` | Desktop goes through the `openExternal` path, **but the frontend still probes with `typeof` first**, so the missing methods are not fatal by themselves — they only make the "all three platforms capability table" inaccurate |
| `notifyGranted` / `requestNotifyPermission` | `app/js/app.js:6603+` | Desktop has an explicit `platform` marker, so the missing methods degrade correctly |
| `clearSafeMode` | safe mode | Desktop `safeMode` is always false (`bridge.js:257`), so a missing `clearSafeMode` matters little |

**What really matters is the first three**: `systemDark` (theme-follows-system broken), `log*` (no log retention on desktop), `jsError` (no forensic data for exceptions).

**Suggested fix**

1. **Add `systemDark`**: implement it in `desktop/bridge.js` to read the system preference (on the Tauri side, approximate with `window.matchMedia('(prefers-color-scheme: dark)')`, or read gsettings / the Windows registry from Rust), so "follow system" actually works on desktop.
2. **Add `log` / `logFlush` / `logDump`**: at minimum, append logs from the Rust side to `Ripple-log.txt` under `app_log_dir()`, aligned with Android's `LogBridge`. This is the desktop's **only means of forensic evidence**.
3. **Add an item F to `scripts/check-manifest-consistency.js`**: compare the `@JavascriptInterface` method names in `HttpBridge.java` with the method names in `bridge.js`; **the difference set must be inside an explicit whitelist** (and every whitelist entry must state "why the desktop does not need it"). That way, the "works on the phone, does not work on the desktop" class of problem is guarded by CI from then on.

---

### H-12 [high] The desktop lyric window receives no command results → native commands invoked from the lyric window never get a return value

**Location**

| File | Line | Note |
|---|---|---|
| `desktop/src-tauri/src/main.rs` | `:167` | `"window.__rippleNativeResult({}, {});"` — the result is only `eval`'d into the **main window** |
| `desktop/src-tauri/src/main.rs` | `:323` | `app.emit_to(LYRIC_WINDOW, LYRIC_EVENT, payload)` — lyric state is only sent to the lyric window |
| `desktop/src-tauri/src/main.rs` | `:23-25` | Comment: "implemented by actively calling JS with `window.__rippleNativeResult(...)`" |

**Mechanism**

On desktop, the results of native commands (`netease` etc.) are sent back to JS via `win.eval("window.__rippleNativeResult(cbId, text)")`. `win` is the **main window**'s webview. But the lyric window is **a separate, independent webview** (`lyric.html`) with its own JS context.

`emit_to(LYRIC_WINDOW, ...)` at `main.rs:323` only sends **lyric state** (text/progress/color) to the lyric window; **command results** go through `eval` into the main window, so the lyric window never receives them.

**User-visible consequence**: if the lyric window calls any native command that needs a return value (such as `netease`), the callback corresponding to its `cbId` **never fires** → it looks like "tapping a feature in the lyric window does nothing". Combined with H-11 (desktop missing 16 methods), the lyric window's interactive capability is very limited.

**Suggested fix**: deliver results **per originating window**, or also establish a `__rippleNativeResult` channel for the lyric window:

```rust
// main.rs:167 附近 —— 记录每个 cbId 来自哪个窗口，按窗口投递
let target = match pending_window.get(&cb_id) {
    Some(label) => app.get_webview_window(label),
    None => app.get_webview_window("main"),
};
if let Some(w) = target { let _ = w.eval(&format!("window.__rippleNativeResult({}, {});", cb_id, text)); }
```

---

### H-13 [high] On desktop, `acquire_single_instance` also returns true when **a live instance already exists** → single-instance protection is effectively useless

**Location**: `desktop/src-tauri/src/main.rs:705-746` (`:738-743` is the problematic branch), `:774-781` (the hand-written `libc_kill0`)

**Mechanism**

In the `AlreadyExists` branch, the code checks whether the old process is still alive (`kill(pid, 0)`), but **returns `true` regardless of the result** (the comment at `:740-741` admits this itself). So "an instance is already running" and "a stale lock file is left but the process is dead" **return the same value**, and the caller cannot distinguish them.

**User-visible consequence**: the user double-clicks the desktop icon twice → **two instances start at the same time**, the two processes fight over the same cookie file and position file; the windows stack on top of each other; playback state overwrites each other.

**Suggested fix**: make the return value actually distinguish the two cases:

```rust
// 已存在锁文件时：进程还活着 → 返回 false（已有实例，应当退出本进程）
//                    进程已死   → 清理锁文件并返回 true（可以继续启动）
```

And add PID-reuse protection to `libc_kill0` (record the start timestamp and compare it against the start time of `/proc/<pid>`), otherwise it will misjudge.

---

### H-14 [high] The status-bar lyrics "unlock" button **does nothing at all**: the overlay stays permanently locked, so it can neither be dragged nor tapped (a regression introduced in 1.2.3, still unfixed in 1.3.5)

**Location**

| File | Line | Note |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/LyricOverlay.java` | `:443-447` | `show()` **unconditionally** hard-codes `FLAG_NOT_TOUCHABLE` |
| `android/app/src/main/java/com/ripple/app/LyricOverlay.java` | `:293` | The early `return` in `configure()` (`if (!added || view == null || lp == null) return;`) |
| `android/app/src/main/java/com/ripple/app/LyricOverlay.java` | `:302` | `updateLayoutFlags()` comes **after** that `return` |
| `android/app/src/main/java/com/ripple/app/LyricOverlay.java` | `:1158-1176` | `updateLayoutFlags()` — the "not locked → allow touch" branch exists only here |
| `android/app/src/main/java/com/ripple/app/LyricOverlay.java` | `:389-395` | `setLocked()` — **a dead method with zero callers** |
| `android/app/src/main/java/com/ripple/app/MainActivity.java` | `:974-982` | `showLyricOverlay()`: `configure()` first, then `show()` |

**Mechanism**

The flags in `show()` are hard-coded:

```java
// LyricOverlay.java:443-447
lp.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
```

And the **only** place that removes `FLAG_NOT_TOUCHABLE` is the "not locked" branch of `updateLayoutFlags()` (`:1164-1170`):

```java
if (locked) {
    lp.flags = base | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
    view.setAlpha(alpha);
} else {
    lp.flags = base | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
    view.setAlpha(Math.min(1f, alpha + 0.06f));
}
```

`configure()` does call `updateLayoutFlags()` (`:302`), but it is blocked by the early return at `:293`:

```java
applyStyle();
if (!added || view == null || lp == null) return;   // ← :293
if (reposition) { ... }
updateLayoutFlags();                                // ← :302，在 return 之后
```

And the call order in `MainActivity.java:974-982` is **`configure()` first, `show()` second** (both go through `main.post`, so `configure` is queued first). When `configure` runs, the overlay has not been `addView`'d yet (`added == false`) → it returns at `:293` → `updateLayoutFlags()` **is never reached at all**.

So the `FLAG_NOT_TOUCHABLE` hard-coded in `show()` takes effect, and the `OnTouchListener` registered by `bindTouch()` (`:1178-1225`) never receives an event.

**Corroborating evidence**: `grep -rn "setLocked" android/app/src/main/java/com/ripple/app/` yields only one occurrence, `LyricOverlay.java:389` — **a definition with zero callers**. When 1.2.3 (commit `e3f1cd2`) deleted `HttpBridge.lockLyricOverlay` / `MainActivity.lockLyricOverlay`, it deleted the only path for "change the lock state at runtime", but the new `showLyricOverlay` path (with `configure()` taking a `locked` parameter) **never got** the step "apply locked to the window flags".

**User-visible consequence**: the user goes from the playback page "…" → status-bar lyrics panel → taps "Unlock"; the frontend really does set `S().sbLocked` to `false` and re-pushes `locked="false"`, but **the overlay does not move a pixel on screen** — cannot press, cannot drag, cannot bring up the adjustment panel, **and there is no error at all**. The user concludes the button is broken.

**Reproduction steps**

1. App → Settings → Status-bar lyrics → enable (defaults to `sbLocked: true`, see `app/js/store.js:72`).
2. Playback page "…" → status-bar lyrics adjustment panel → tap "Unlock" (`app/js/app.js:7421-7427`, the `act.dataset.sbact === 'lock'` branch).
3. **The overlay does not budge** — cannot drag it, cannot bring up the panel.
4. Capturing logs shows `LYRIC: overlay shown locked=false` (so the parameter arrived), but the window flags did not change.

**Suggested fix**

Set the flags according to `locked` inside `show()` (`this.locked` has already been written by `configure()` at `:260`, so `show()` can just read it):

```java
// LyricOverlay.java:443-447 替换为
lp.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
if (locked) lp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
else        lp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
```

**Also**: restore a caller for `setLocked()`, or delete this dead method (otherwise someone will again assume "changing the lock state at runtime" is supported).

---

### H-15 [high] Update package size validation: `delete()` first, then read `length()` — the byte count in the error text **is always 0**

**Location**: `android/app/src/main/java/com/ripple/app/UpdateChecker.java:318-329`

**Code**

```java
if (expectSize > 0 && dst.length() != expectSize) {
    //noinspection ResultOfMethodCallIgnored
    dst.delete();                                   // ← :320 先删
    /*
     * 1.3.5 多语言：这两句会经 onError 原样显示到前端弹窗，
     */
    throw new java.io.IOException(L10n.t(
            "下载不完整（" + dst.length() + "/" + expectSize + " 字节）",   // ← :327 读的是已删除的文件
            "Download incomplete (" + dst.length() + "/" + expectSize + " bytes)"));
}
```

**Mechanism**: `dst.delete()` executes at `:320`, and the `dst.length()` at `:327` is evaluated **after the deletion** — `File.length()` returns **0** for a deleted file. The user always sees "Download incomplete (**0**/12345678 bytes)", so **the only useful diagnostic datum, how many bytes actually arrived, is erased by the code itself**.

**This is an old bug that already existed in 1.3.4; 1.3.5 wrapped `L10n.t()` around it but did not fix the root cause** (`git show f26b78f:...UpdateChecker.java` confirms the order is exactly the same in 1.3.4). The 1.3.5 diff only wrapped the strings in `L10n.t()`.

**User-visible consequence**: on a weak network the APK download is interrupted, and the prompt the user sees is "Download incomplete (0/12345678 bytes)" — "0" is neither true nor explicable, and the user cannot tell whether the network dropped or a lot is missing. Troubleshooting also yields no useful information.

**Reproduction steps**

1. Settings → Check for updates → manual check (`manual=true`, bypassing throttling).
2. Use a weak network / rate limiting to cut the APK download halfway (or toggle airplane mode mid-way).
3. The frontend receives `__rippleUpdateDownloaded({ok:false, error:"下载不完整（0/12345678 字节）"})` (`app/js/app.js:8451` toasts it out).
4. **The "0" is wrong** — at least several hundred KB were actually downloaded.

**Suggested fix**: take the length first, then delete:

```java
if (expectSize > 0) {
    final long got = dst.length();
    if (got != expectSize) {
        //noinspection ResultOfMethodCallIgnored
        dst.delete();
        throw new java.io.IOException(L10n.t(
                "下载不完整（" + got + "/" + expectSize + " 字节）",
                "Download incomplete (" + got + "/" + expectSize + " bytes)"));
    }
}
```

---

### H-16 [high] Crash-log "error quota isolation" is only half done: **the copy in the Downloads directory still crowds out real crash reports**

**Location**

| File | Line | Note |
|---|---|---|
| `android/app/src/main/java/com/ripple/app/CrashLog.java` | `:271` | `recordAsync` writes to the Downloads directory with the `Ripple-crash-` prefix |
| `android/app/src/main/java/com/ripple/app/CrashLog.java` | `:417-433` | `writeDownloads()` — error logs and real crashes **share** the same prefix |
| `android/app/src/main/java/com/ripple/app/CrashLog.java` | `:496-534` | `pruneDownloadCrashFiles()` — queries with `LIKE "Ripple-crash-%"`, same quota as real crashes |
| `android/app/src/main/java/com/ripple/app/CrashLog.java` | `:66-79` | The `AND-04` comment explicitly wrote down this risk |

**Mechanism**

The `AND-04` comment already pointed out: "during a fault, dozens of error entries can be produced per second → the quota fills within seconds → **the earliest real uncaught- crash report gets deleted**". At the time only the **private directory** copy was fixed (`err-` prefix + an independent `ERR_KEEP_FILES=20`); **the Downloads directory copy was left completely unchanged**:

```java
// CrashLog.java:417-433
private static void writeDownloads(Context ctx, String tag, String text, boolean overwrite) {
    String name = overwrite
            ? "Ripple-" + safe(tag) + ".txt"
            : "Ripple-crash-" + stamp() + "-" + safe(tag) + ".txt";   // ← 错误日志也用这个前缀
    ...
    PublicFile.write(ctx, name, data, overwrite);
    if (!overwrite) {
        prunePrivateCrashFiles(ctx);
        pruneDownloadCrashFiles(ctx);       // ← 真崩溃与错误共用这 10 份配额
    }
}
```

**The Downloads directory copy is the one users and troubleshooters can actually find** (`/sdcard/Download` is directly visible, see the comment in `PublicFile.java:53`), so the impact is more serious than the private directory.

`recordAsync` has **30** call sites in total (10 in `LyricOverlay.java` + 13 in `MainActivity.java` + 7 in `PlaybackService.java`), of which `LyricOverlay.java:866` (`lyric-tick`) and `:822` (`lyric-redraw`) **can fire every second** during a fault.

**User-visible consequence**: a single sporadic network error or a single lyric-overlay exception is enough to **crowd out real crash reports** in `/sdcard/Download/` — and that is exactly the file users dig up when reporting a problem. What troubleshooting finds is a pile of `lyric-tick` error logs, and the real crash scene is gone.

**Reproduction steps**

1. Create a scenario that throws continuously (e.g. the lyric overlay keeps erroring).
2. Watch `/sdcard/Download/`: `Ripple-crash-*.txt` quickly exceeds 10 files.
3. Check the deletion order in `pruneDownloadCrashFiles` (`:518-522`, deleting from the tail in reverse name order, "new → old"): **the earliest `uncaught-<thread name>` real crash report gets deleted**.
4. Compare with the private directory `/data/data/com.ripple.app/files/`: `err-*.txt` and `crash-*.txt` are two separate quotas, and the real crash report is still there — **the retention policy differs between the two pieces of evidence**.

**Suggested fix**: give error logs their own prefix in the Downloads directory too, and split the cleanup logic by prefix:

```java
// CrashLog.java
private static void writeDownloads(Context ctx, String tag, String text,
                                   boolean overwrite, String prefix) {
    String name = overwrite
            ? "Ripple-" + safe(tag) + ".txt"
            : prefix + stamp() + "-" + safe(tag) + ".txt";
    ...
    PublicFile.write(ctx, name, data, overwrite);
    if (!overwrite) {
        prunePrivateCrashFiles(ctx);
        pruneDownloadCrashFiles(ctx, prefix);   // ← 按前缀分别清理
    }
}

// recordAsync → writeDownloads(app, tag, text, false, "Ripple-err-");
// record()   → writeDownloads(ctx, tag, text, false, "Ripple-crash-");
```

And in `pruneDownloadCrashFiles`, use `LIKE prefix + "%"` with the respective quota (10 crash files / 20 error files).

---

## 3. Sixteen Medium

### M-1 [medium] The i18n engine never translates **concatenated strings starting with CJK** such as `主题 · 跟随系统`

**Location**: `app/js/i18n.js:194-207` (fragment candidate filtering rule), `app/js/app.js:6387`

**Mechanism**

`i18n.js:207` explicitly excludes fragments that start with CJK:

```js
/*
 * ⚠️ 片段必须**以非中文开头**（空格、标点）。
 * 这一条是真机上抓到 bug 之后补的：词典里有单字条目
 * 「深」→「Dark」，而 hero 的时段文案是「深夜很长，歌会一首接一首」。
 * 开头片段匹配一旦允许中文打头，「深」就把「深夜很长，」改成了「Dark夜很长，」
 */
if (/[\u4e00-\u9fff]/.test(k.charAt(0))) return;
```

This rule itself is **correct** (it prevents `深` from damaging `深夜`), but it means **every concatenated string shaped "Chinese lead + separator + content" cannot be translated by fragment matching**. `app.js:6387` is exactly that shape:

```js
const THEME_LABEL = { auto: '跟随系统', dark: '深色', light: '浅色' };
toast('已恢复默认', '主题 · ' + (THEME_LABEL[S().theme] || '跟随系统'), 'check');
```

**Reproduction steps (measured)**

```
dict["主题"] = "Theme"
dict["跟随系统"] = "Follow system"
dict["歌单"] = "Playlists"

I.T("主题 · 跟随系统") => "主题 · 跟随系统"     ← 整串未译
I.T("主题 · 深色")     => "主题 · 深色"
I.T("主题 · 浅色")     => "主题 · 浅色"
```

**User-visible consequence**: in the English UI, tapping "Restore default settings" shows a toast whose body reads **`主题 · Follow system`** (first half Chinese, second half English). The same class includes `app.js:966` `12 首 · 3.5 MB`, `app.js:6836` `歌单 · 5`, `app.js:6859` `本机 · 12 个结果`.

**Suggested fix**

For concatenations shaped "Chinese + ` · ` + content" that have **a fixed separator**, split on the separator and translate each segment as a whole string (consistent with the approach of splitting by tag in `deriveHtmlSegments` at `i18n.js:100-117`):

```js
// app/js/i18n.js：T() 里，整串未命中后增加一级「分隔符切分」
function translateBySeparator(core) {
  var d = DICT[CUR]; if (!d) return core;
  var parts = core.split(' · ');
  if (parts.length < 2) return core;
  var changed = false;
  var out = parts.map(function (p) {
    var t = p.trim();
    if (has(d, t)) { changed = true; return d[t]; }
    return p;
  });
  return changed ? out.join(' · ') : core;
}
```

**Measured verification**: with this level added, `"主题 · 跟随系统"` → `"Theme · Follow system"`, `"主题 · 深色"` → `"Theme · Dark"`, `"主题 · 浅色"` → `"Theme · Light"`, all correct.

---

### M-2 [medium] The checker does not check `sw.js`'s `SHELL` list against `index.html`'s script list

**Location**: `scripts/check-manifest-consistency.js:199-200` (only checks the **name** of `const CACHE`), `app/sw.js:3-15`

**Mechanism**: `checkVersions()` treats `const CACHE` as just one string to compare and has no idea that `SHELL` is a second, independent file list. That list has to be maintained by hand (the comment at `app/sw.js:7-8` even reminds "when adding a new language, add another lang/<code>.js next to these two lines" — **using a comment to remind humans to maintain a list** is exactly the pattern this project wants to eliminate).

**Reproduction steps (measured)**

```bash
cd 仓库根目录 && python3 - <<'PY'
import re
html=open('app/index.html',encoding='utf-8').read()
srcs={m.group(1).lstrip('./') for m in re.finditer(r'<script[^>]*src="([^"]+)"', html)}
srcs|={m.group(1).lstrip('./') for m in re.finditer(r'<link[^>]*href="([^"]+\.css)"', html)}
sw=open('app/sw.js',encoding='utf-8').read()
shell=set(re.findall(r"'\./([^']+)'", re.search(r'const SHELL = \[([\s\S]*?)\];', sw).group(1)))
print("index.html 加载但 SW SHELL 缺:", sorted(s for s in srcs if s not in shell))
PY
```

**Measured output**: `index.html 加载但 SW SHELL 缺: ['/ripple-token.js', 'js/lyricfill.js']`

(`/ripple-token.js` is **deliberately** not cached, see the long comment at `app/sw.js:41-53`; `js/lyricfill.js` is a **genuine omission**, i.e. H-4.)

**Suggested fix**: add an item F to the checker — parse the `<script src>` / `<link href>` of `app/index.html`, take the difference against the `SHELL` of `app/sw.js`; the difference set may contain only **explicitly whitelisted entries** (`ripple-token.js`, and it must carry a comment explaining why). Then forgetting to add a new js file to the SW turns CI red directly.

---

### M-3 [medium] `build-apk.sh` never validates the produced APK's versionCode / versionName

**Location**: `android/build-apk.sh:100-103` (only validates `aapt2 dump packagename`, i.e. the **package name**), `:143` (end of script), `.github/workflows/build.yml:330` (`aapt2 dump badging "$APK" | head -1` — **only `head -1` to print for humans, no assertion**)

**Mechanism**: `aapt2 link` is passed `--version-code "$VC" --version-name "$VN"` (`build-apk.sh:97`), so under normal circumstances it is correct. But nowhere does anything **verify that the value in the artifact == the value in version.json**. The line at `build.yml:330` looks like a check but is actually just printing — that line always exists in the log; it never goes green because it never asserts.

Once `aapt2 link` parameters are passed wrong, or obfuscation / multi-ABI split packaging is added later, a wrong artifact version number means **CI is all green**, and after the user installs it they get `INSTALL_FAILED_UPDATE_INCOMPATIBLE` (versionCode went down) or "installed but not updated".

**Suggested fix**

```bash
# android/build-apk.sh 末尾
BADGING="$("$BT/aapt2" dump badging "Ripple-$VN-debug.apk")"
echo "$BADGING" | grep -q "versionCode='$VC'" || { echo "❌ 产物 versionCode ≠ $VC"; exit 1; }
echo "$BADGING" | grep -q "versionName='$VN'" || { echo "❌ 产物 versionName ≠ $VN"; exit 1; }
```

Change `.github/workflows/build.yml:330` to a grep assertion as well, instead of only `head -1`.

---

### M-4 [medium] The three version assertions each hand-copy their own criteria, with no shared source of truth

**Location**: `android/sync-version.sh:113-121` (build.gradle criterion), `:226` / `:234` (Cargo.toml), `:161` (sw.js); `.github/workflows/build.yml:187-190` / `:213` / `:235`; `scripts/check-manifest-consistency.js:191-200`

**Mechanism**: The same question — "where is the `[package] version` in Cargo.toml" — is written out three times with **three mutually different** sed/grep criteria, and they **happen to use the same wrong criterion**, so the errors are identical too and "endorse" each other. The only truly correct implementation exists in the python section of `desktop/build-frontend.sh`.

**Suggested fix**: Extract a **single version parser** (suggest `scripts/version-facts.js` or `scripts/version-facts.py`) that outputs `{versionName, versionCode, copies: {path: value}}`; change all three of CI / checker / sync script to call it. When a copy is added, only one line goes into the parser and all three follow automatically. This solves the root causes of B-1 / H-5 / M-5 in one shot.

---

### M-5 [medium] The sed on `build.gradle` in `sync-version.sh` has no anchor-uniqueness constraint (two anchor occurrences get two silent rewrites)

**Location**: `android/sync-version.sh:111-112`

```bash
sed "s/versionCode [0-9]\+/versionCode $VC/; s/versionName '[^']*'/versionName '$VN'/"
```

**There is no `0,` qualifier** — both seds are global replacements. And the `sed_file()` helper (`:75-95`) has a "fail if the anchor is not found" protection, but `build.gradle` takes **another hand-written branch** (`:98-128`) with no "the anchor must be unique" check. **Two sets of protection strength, inconsistent, in the same file.**

**Reproduction steps (measured)**

```bash
cd /tmp && rm -rf synctest && mkdir -p synctest && cd synctest
# ... 复制 android/sync-version.sh 与相关文件 ...
cat > android/app/build.gradle <<'EOF'
apply plugin: 'com.android.application'
android {
    defaultConfig {
        versionCode 134
        versionName '1.3.4'
        versionName '9.9.9'
    }
}
EOF
bash android/sync-version.sh; echo "EXIT=$?"; cat android/app/build.gradle
```

**Measured output**:

```
      build.gradle: 已同步
EXIT=0
---
        versionCode 135
        versionName '1.3.5'
        versionName '1.3.5'      ← 两处都被改了
```

The assertion (`sync-version.sh:113-121`) only checks "does `versionName '$VN'` exist" — both occurrences do → passes.

**Suggested fix**: Switch `build.gradle` over to `sed_file()` as well, or add an assertion that "the anchor must occur exactly once" (`grep -c "versionCode " "$GB" | head -1` must equal 1).

---

### M-6 [medium] The version copy list in `CONTRIBUTING.md` lists only 5 places; there are actually 8

**Location**: `CONTRIBUTING.md:62-68` — the table lists only `build.gradle` / `CrashLog.java` / `RippleApp.java` / `app/js/version.js` / `app/sw.js`; **missing** `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/Cargo.lock`.

**Mechanism**: The doc lists 3 places too few = whoever changes those 3 places does not know they must run `sync-version.sh`. And those 3 places **are exactly the scene of the 1.3.0 D-02 incident**.

**Suggested fix**: Complete the table; better still, let the table be **generated by a script** (`sync-version.sh` keeps a target list and also emits the Markdown table, with CI verifying that doc and script agree).

---

### M-7 [medium] The `node --check` glob misses `app/js/lang/en.js` and the root-level `server-security.js`

**Location**: `.github/workflows/build.yml:40`

```bash
for f in app/js/*.js app/sw.js server.js; do
  node --check "$f" || fail=1
done
```

**Mechanism**:

- `app/js/*.js` **does not match** `app/js/lang/en.js` (a subdirectory). `en.js` is a 725-line dictionary file newly added in 1.3.5 — **a syntax error there does not turn CI red**, yet at runtime it takes down the entire English UI (dictionary loading throws).
- The root-level `server-security.js` (231 lines) is not in the glob either. It is the **only implementation** of the Host whitelist / same-origin check / token lifetime (the file header comment says outright "1.2.1's S-01 was caused by 'the issuing side and the verifying side each writing their own decision logic'"). It is not in `node --check`, so one syntax error crashes `server.js` entirely at `require` time.

**User-visible consequence**: 1.3.5 has just shipped, and the English dictionary file is **brand new and is the single point on which the English UI depends**. It has no syntax check and no type check; only `tests/i18n.test.js` loads it indirectly — but that test uses `new Function('window', src)`, so a syntax error throws immediately and the test still catches it. **CI's `node --check` is the only line of defense covering the "added in several places" scenario for a new language pack, and right now it is absent.**

**Suggested fix**:

```bash
for f in app/js/*.js app/js/lang/*.js app/sw.js server.js server-security.js; do
  node --check "$f" || fail=1
done
```

---

### M-8 [medium] `tests/heartmode.test.js` is a tautological test: it **copies** the implementation into the test and then tests the copy

**Location**: `tests/heartmode.test.js:30-37` (`function extractList(r)` — a copy written by the test file itself), `:23` (the comment says outright "do not load the whole module, instead **pull out 'parse + mapSong' and run them with the same rules**")

**Mechanism**: `extractList` is a **hand-copied duplicate** of the logic in `netease.js:569-573`. Once the copy and the real implementation diverge, the test stays green while the product is broken — this is precisely the **textbook case** of "one list copied into several, each then going its own way", and it shows up inside a test file.

**Reproduction steps (measured)**

```bash
cd /tmp && rm -rf heartmut && mkdir heartmut && cd heartmut
R=仓库根目录; mkdir -p tests app/js
cp $R/tests/heartmode.test.js tests/; cp $R/app/js/netease.js app/js/
# 把真实实现整个删掉（换成 return [];）
node --test tests/heartmode.test.js 2>&1 | grep -E "^ℹ (pass|fail)"
```

**Measured output**: `ℹ pass 8` / `ℹ fail 1` — **7 of the 8 cases pass**, including every "behavior" case (two-layer structure / one-layer structure / not logged in / bad data / null). They test **the copy inside the test file**; with the real implementation replaced by `return [];` they still go green. The only red light is the `assert.match(SRC, ...)` regex assertion.

**Suggested fix**: Do it like `tests/i18n.test.js:54-68` — use `new Function('window', src)` to **load the real source** and then assert (`tests/review-1.3.1.test.js:119` already has this pattern to reuse). Or at least have `extractList` extracted from the source instead of hand-copied.

---

### M-9 [medium] When `perf.js` auto-downgrades to `perf-low` it **does not notify the frontend** → `html.lyr-blur` is not removed and lyric blur stays active on low-end devices

**Location**: `app/js/perf.js:178-186`, `app/js/app.js:2991-2992` (`lyricBlurActive`), `app/js/app.js:5184` (one of the call sites of `applyLyricBlur()`)

**Mechanism**: `perf.js`'s `measure()` **automatically** downgrades when the measured frame rate is too low:

```js
// perf.js:180-186
if (fps < threshold && !autoLow()) {
  try { g.localStorage.setItem(KEY_AUTO, '1'); } catch (e) {}
  apply();                    // ← 只切 html.perf-low 类，不通知 app.js
  if (g.RipplePerf && ...) g.RippleApp.toast('已自动降低画面效果', ...);
}
```

`applyLyricBlur()` has only two call sites: `:5184` (inside `syncSettingsUI()`) and `:6616` (when a settings item changes). The `perf.js` auto-downgrade **goes through neither**. And `lyricBlurActive()` reads the `html.perf-low` class:

```js
function highQuality() { return !document.documentElement.classList.contains('perf-low'); }
function lyricBlurActive() { return !!S().lyricBlur) && highQuality(); }
```

The `html.lyr-blur` class is still attached → the CSS rule `html.lyr-blur .lyric .ln[data-lbd="N"]{filter:blur(...)}` (`base.css:1474-1488`) **keeps applying**. The CSS rule has **no** `html:not(.perf-low)` guard (compare `base.css:849` / `:870` / `:2000`, where all the glass rules carry one).

**User-visible consequence**: On a low-end device every lyric line is still a separate `filter:blur` compositing layer — exactly what the comment at `app.js:2987-2990` says "costs real money" and should be avoided. And the `data-lbd` attribute is not cleared either (`clearLyricBlurDepth()` does not run). Low-end mode still drops frames, while the whole point of low-end mode is to save that layer.

(The reverse direction is fine: when the user manually picks "high quality", the `perfSeg` handler calls `syncSettingsUI()` and that path works. **Only the auto-downgrade path is missing.**)

**Suggested fix**: Have `perf.js` notify the frontend on downgrade/upgrade:

```js
// app/js/perf.js apply() 里
function apply() {
  ...
  var changed = root.classList.contains('perf-low') !== low;
  root.classList.toggle('perf-low', low);
  root.setAttribute('data-perf', low ? 'low' : 'high');
  if (changed) {
    try { g.dispatchEvent(new g.CustomEvent('ripple:perf', { detail: { low: low } })); } catch (e) {}
  }
  return low;
}

// app/js bindEvents() 里加
document.addEventListener('ripple:perf', () => {
  try { applyLyricBlur(); } catch (e) {}
  try { syncSettingsUI(); } catch (e) {}
});
```

---

### M-10 [medium] 6 count/title strings concatenated at runtime **completely bypass** i18n → pure Chinese in the English UI

**Locations and measured results** (obtained by running `T()` with the real engine):

| File:line | Source | Actually displayed in English |
|---|---|---|
| `app/js/app.js:966` | `Store.localTracks.length + ' 首 · ' + mb + ' MB'` | `12 首 · 3.5 MB` |
| `app/js/app.js:4736` | `<small>${fmtN(c.liked)} 赞</small>` | `1.2 万 赞` |
| `app/js/app.js:6836` | `<h2>歌单 · ${pls.list.length}</h2>` | `歌单 · 5` |
| `app/js/app.js:6859` | `<h2>本机 · ${res.length} 个结果</h2>` | `本机 · 12 个结果` |
| `app/js/app.js:4472` | `queue.length + ' 首 · 按口味生成'` | `30 songs · built from your taste` (**mixed**: first half via fragment, second half via whole-string entry) |
| `app/js/app.js:5493` | `queue.length + ' 首 · 会一直续下去'` | `30 songs · it keeps going` (same as above) |

**Mechanism**: These strings are concatenations of "Chinese fragment + dynamic number". The whole-string dictionary cannot hit; fragment matching only handles prefix and suffix (the design tradeoff of `i18n.js:178-182`), and the `" 首"` fragment sits mid-string → no match → the whole string stays Chinese.

**User-visible consequence**: English mode → the "Mine" page shows `已导入音乐 12 首 · 3.5 MB`; the search page's local-results title reads `本机 · 12 个结果`; under every comment in the comment panel `1.2 万 赞` — **all Chinese**.

**Suggested fix**: Switch them all to a `TT()` template + add `en.js` entries:

```js
// app/js/app.js:966
$('#storageHint').textContent = TT('{n} 首 · {mb} MB', { n: Store.localTracks.length, mb });
// app/js/app.js:4736
<small>${esc(TT('{n} 赞', { n: fmtN(c.liked) }))}</small>
// app/js/app.js:6836 / :6859
`<h2>${esc(TT('歌单 · {n}', { n: pls.list.length }))}</h2>`
`<h2>${esc(TT('本机 · {n} 个结果', { n: res.length }))}</h2>`
```

Add to `en.js`:

```js
"{n} 首 · {mb} MB": "{n} songs · {mb} MB",
"{n} 赞": "{n} likes",
"歌单 · {n}": "Playlists · {n}",
"本机 · {n} 个结果": "Local · {n} results",
```

> Note: the current output of `app.js:4472` / `:5493`, `30 songs · built from your taste`, is the result of **two translation mechanisms each translating half**, and the semantic order is wrong too (English should be `30 songs · picked for your taste`) — the dictionary in fact already has the correct whole-string entry `" 首 · 按口味生成"` → `" songs · picked for your taste"`; app.js just does not go through `TT()`, and switching to `TT()` fixes it.

---

### M-11 [medium] `translateTextNode`'s "source text" is not refreshed in Chinese mode → copy changed while in Chinese mode stays Chinese after switching back to English

**Location**: `app/js/i18n.js:270-273`

```js
if (typeof node.__i18nSrc !== 'string') {
  if (CUR === 'zh') return;          // ← 中文态直接返回，源文本不刷新
  node.__i18nSrc = core;
}
```

In Chinese mode `stopObserve()` has already turned the observer off (`i18n.js:442`), so new copy written while in Chinese mode **can never enter `__i18nSrc`**. And once `__i18nSrc` is recorded in English mode it is never updated again (the `typeof !== 'string'` check nails it down).

**User-visible consequence**: Open the comment panel in English mode → switch back to Chinese → switch to another song (`#cmtCount` updates to the new Chinese text) → switch back to English → `#cmtCount` **still shows Chinese** and is not translated to "Failed". Chinese is embedded in the English UI, and screen-reader users will hear it.

**Suggested fix**: Keep the observer on in Chinese mode too, but in `onMutate` have Chinese mode only update `__i18nSrc` and not write the DOM:

```js
// app/js/i18n.js onMutate 开头
if (CUR === 'zh') {
  for (var i = 0; i < muts.length; i++) {
    var m = muts[i];
    if (m.type === 'characterData' && m.target.nodeValue) {
      m.target.__i18nSrc = splitWs(m.target.nodeValue)[1];
    } else if (m.type === 'attributes') {
      /* 同理刷新属性源 */
    }
  }
  obs.takeRecords(); obs.observe(doc.body, OBS_CFG);
  return;
}
```

That way Chinese mode does not translate (zero cost, zero side effects), but the source text is always fresh.

---

### M-12 [medium] After switching language, the notification "Previous / Pause / Next / Like" button titles do not change (the language is not in the notification fingerprint)

**Location**: `android/app/src/main/java/com/ripple/app/PlaybackService.java:711-715` (`notifKey()`), `:736` (the idempotence check inside `pushNotification()`), `:677-696` (action button titles use `L10n.t()`)

**Mechanism**

`notifKey()` is the notification's idempotence fingerprint:

```java
private String notifKey() {
    return title + "\u0001" + artist + "\u0001" + album
            + "\u0001" + (playing ? "1" : "0")
            + "\u0001" + (coverBmp != null ? System.identityHashCode(coverBmp) : 0);
}
```

**The language is not in the fingerprint.** 1.3.5 changed the four action button titles to `L10n.t("上一首","Previous")` and so on (`:678`/`:682`/`:685`/`:694`), but after a language switch:

1. Frontend `setLang('en')` → `HttpBridge.setLang` (`:296`) → `L10n.setLang` → `english = true`;
2. While the notification is playing, `title`/`artist`/`playing` have not changed → `notifKey()` is identical → `pushNotification()` simply `return`s at `:736` → **the notification is not rebuilt, the titles are still Chinese**;
3. It is only rebuilt on the next song, or when the playback state flips.

**This is the second "UI does not refresh after a language switch" gap, same origin as H-8 (channel name does not update)**, but the mechanism differs (there it is "channel already exists → return", here it is "fingerprint unchanged → do not rebuild"), and so does the fix point.

**User-visible consequence**: After switching to English the user pulls down the notification bar and the button titles **are still the Chinese `上一首 / 暂停 / 下一首 / 喜欢`** — while the UI is already fully English. This state only self-heals on the next song.

**Reproduction steps**

1. Play a song so the playback notification stays resident.
2. Settings → interface language → English.
3. Pull down the notification bar: **the button titles are still Chinese**.
4. They turn English only after the next song switch.

**Suggested fix**: Put the language into the fingerprint:

```java
private String notifKey() {
    return title + "\u0001" + artist + "\u0001" + album
            + "\u0001" + (playing ? "1" : "0")
            + "\u0001" + (coverBmp != null ? System.identityHashCode(coverBmp) : 0)
            + "\u0001" + (L10n.isEnglish() ? "en" : "zh");   // 语言变了就重建通知
}
```

(And incidentally put the dead `L10n.isEnglish()` method mentioned in L-18 to use.)

---

### M-13 [medium] `HttpBridge.netease()` splices the error message straight into JSON; with U+2028 / U+2029 the whole response becomes invalid JSON → the frontend waits until timeout

**Location**: `android/app/src/main/java/com/ripple/app/HttpBridge.java:157-159` (JSON assembly), `:245-256` (`safe()`); `android/app/src/main/java/com/ripple/app/MainActivity.java:794-813` (`quote()`)

**Mechanism**

`safe()` escapes `"`, `\` and control characters, **but does not escape `U+2028` (LINE SEPARATOR) and `U+2029` (PARAGRAPH SEPARATOR)**:

```java
// HttpBridge.java:249-254
if (c == '"') b.append("\\\"");
else if (c == '\\') b.append("\\\\");
else if (c < 0x20 || c == 0x7f) b.append(' ');
else b.append(c);          // ← U+2028 / U+2029 落这里，原样透传
```

The two characters are legal string characters in the JSON spec, but **illegal line terminators inside a JavaScript string literal** (before ES2019). And after `out`, `MainActivity.replyToWeb()` (`:781-792`) assembles a JS literal with `quote()` — `quote()` (`:794-813`) **also misses** these two characters.

So as long as the NetEase Cloud error message contains them, the whole `evaluateJavascript` chunk is a **syntax error** → `window.__rippleNativeResult` is never called → the frontend `nativeCall()` Promise can only wait for the 22–25 second timeout (`app/js/netease.js:89-92`), **and reports "request timed out" instead of the real cause**.

**User-visible consequence**: An error that should return immediately turns into **the UI freezing for 25 seconds**, and the reason is masked by "timeout". Neither the user nor a troubleshooter can see what actually happened.

**Suggested fix**: Add to both `quote()` (the `default:` branch at `MainActivity.java:807`) and `safe()` (the `else b.append(c)` at `HttpBridge.java:252`):

```java
if (c == '\u2028' || c == '\u2029') { b.append("\\u202" + (c == '\u2028' ? "8" : "9")); }
```

> The same problem also exists in the "unknown command" message at `NeteaseClient.java:439-441` (see L-17); switch that to `JSONObject` construction as well.

---

### M-14 [medium] The status-bar lyric driver schedules no frame when `lineDurSec <= 0.01f`, so once the resume-playback push is deduplicated it **stalls forever**

**Location**: `android/app/src/main/java/com/ripple/app/LyricOverlay.java:939-944` (the `scheduleTick` gate), `:720-727` (`pushFrame` pause branch), `:673` (`setTiming` is the only entry point for resuming playback)

**Mechanism**

Two independent "stop the driver" conditions:

1. The pause branch of `pushFrame` returns `false` (`:726`) → `ticker.run()` (`:864`) no longer calls `scheduleTick()` → the driver stops completely;
2. The `lineDurSec <= 0.01f` gate in `scheduleTick()` (`:940`) → **no frame is scheduled at all when the line duration is unknown**.

`lineDurSec` is only ever set in `setTiming` (`:660`). The `lineDur` the frontend pushes comes from `LF.lineSpan(...)` (`app/js/app.js:7125-7127`), which **may be 0 for pure-instrumental passages / when there is no lyric line**.

**Failure path**: ① Pause → the native driver stops (`:726`); ② On resume, the frontend's `pushSbProgressNow()` (`app/js/app.js:2446`) is blocked by the gate (`:7064-7086`: `!lyricLines || !lyricLines.length` → `skip++` return); ③ The `setTiming` dedup signature `_sbTimingSig` (`app/js/app.js:7133`) has not changed → nothing is pushed; ④ **Native stays permanently in the driverless state**, until the next line change (`setText` → `scheduleTick()`, `:365`) revives it.

**User-visible consequence**: The status-bar lyric fill **freezes and does not move**, with no error indication at all. The user has to wait for the next lyric line for it to recover.

**Reproduction steps**

1. Enable the status-bar lyrics + fill-follows-progress.
2. Play into a **pure-instrumental interlude** (no lyric lines) → the frontend `lineDur` is 0.
3. Pause playback → native `pushFrame` takes the pause branch and the driver stops.
4. Resume playback, but the lyric list is now empty / not loaded → the frontend gate hits `skip++` and returns immediately, so `setLyricTiming` **is never called at all**.
5. Watch the overlay: **the fill stays frozen forever**, recovering only on the next line change.

**Suggested fix**: Relax the `scheduleTick` gate, and unconditionally make sure the driver is started in `setTiming`:

```java
// LyricOverlay.java:939-944
private void scheduleTick() {
    if (!fillProgress) return;          // 去掉 lineDurSec 门禁
    if (tickScheduled) return;
    tickScheduled = true;
    main.postDelayed(ticker, TICK_MS);
}
```

Leave `:728` of `pushFrame` (`if (lineDurSec <= 0.01f) return true;`) unchanged — "when the line duration is unknown, let the driver idle and wait for a new reference point" is exactly the intent written in the comment there.

---

### M-15 [medium] On desktop, the landing positions of "restore default position" and "first creation" for the lyric window **differ**

**Location**: `desktop/src-tauri/src/main.rs:382-384` (position at creation), `:449-456` (restore default: delete the position file), `:490-493` (`set_position` when restoring default), `:509-516` (`default_lyric_pos`)

**Mechanism**

The three paths each compute the position independently:

- **Creation** (`:382-384`): `builder.position(x, y)` uses **logical** coordinates, and there **is no** position file at this point → the Tauri/system default window position is used.
- **Restore default** (`:490-493`): after deleting the position file, `default_lyric_pos()` (`:509-516`) computes a "**horizontally centered + vertically at 1/8**" position, then calls `set_position(PhysicalPosition)`.

`default_lyric_pos` uses `monitor.size()` / `win.outer_size()` (**physical** pixels) to compute the centered position, while `read_lyric_pos` stores **logical** coordinates — two coordinate semantics coexist.

**User-visible consequence**: The first time the user opens the lyric window it sits at the system default position; after clicking "restore default position" it jumps to "horizontally centered + 1/8 height" — **two different positions**. The user will conclude that "restore default" is broken.

Also, the restored position is **not written back** to `lyric-pos.json`, so the next drag-and-save overwrites it.

**Suggested fix**: Extract "default position" into **one shared function** used by both creation and restore, and standardize on logical coordinates:

```rust
// main.rs：创建与恢复共用同一份「默认位置」计算，统一返回逻辑坐标
fn default_lyric_pos_logical(win: &tauri::WebviewWindow) -> Result<(i32, i32), ()> {
    let monitor = win.current_monitor().ok().flatten().ok_or(())?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let size = monitor.size();          // 物理
    let win_size = win.outer_size()?;   // 物理
    let x = ((size.width as f32 - win_size.width as f32) / 2.0 / scale).round() as i32;
    let y = ((size.height as f32 / 8.0) / scale).round() as i32;
    Ok((x.max(0), y.max(0)))
}
```

Be explicit about the distinction when calling `builder.position(...)` (logical) and `set_position(...)` (physical, multiply by scale first), and write the position back to `lyric-pos.json` after restoring.

---

### M-16 [medium] The first frame of the desktop lyric window gets no `lineDur` / `baseProgress` / `playing`, so extrapolation is off until the first `setLyricTiming`

**Location**: `desktop/src-tauri/src/main.rs:634-655` (the return payload of `lyric_overlay_sync`), `desktop/src-tauri/src/main.rs:304-324` (the payload of `push_lyric_state`), `desktop/lyric.html:296-301` (the consumer of `invoke('lyric_overlay_sync')`), `desktop/lyric.html:171` (`liveProgress()`), `desktop/lyric.html:195` (`syncTick()`)

**Mechanism (field absence confirmed by measurement)**

The payload emitted by `push_lyric_state` (from `:315`) **includes** `baseProgress` / `lineDur` / `rate` / `playing`; but the payload returned by `lyric_overlay_sync` (`:634-655`) **does not include** these four fields (measured grep hit count is 0).

```rust
// main.rs:640-651（实际代码）
let v = serde_json::json!({
    "locked": guard.locked, "text": guard.text, "progress": guard.progress,
    "color": guard.color, "size": guard.size, "alpha": guard.alpha,
    "bold": guard.bold, "shadow": guard.shadow, "fill": guard.fill,
    "fillHex": guard.fill_hex,
    // ← 这里缺 baseProgress / lineDur / rate / playing
});
```

`lyric.html:296` calls `lyric_overlay_sync` once after loading, and in that payload `lineDur` is undefined → `st.lineDur` keeps its default 0 → `liveProgress()` (`:171`) falls back to `return clamp(st.progress)` → `syncTick()` (`:195`) decides `need === false` → **the extrapolation loop never starts**, until the first `setLyricTiming` arrives from the main window.

**User-visible consequence**: On desktop, **for the first line every time the lyric window is opened**, the karaoke fill is static (or fills straight to full), and only starts moving on the next line change. This is exactly the "fills up all at once" symptom fixed in 1.3.3, recurring on desktop in the form of the first frame.

**Suggested fix**: **Merge the two payloads into one constructor** (the two copies are precisely why they drifted apart):

```rust
// main.rs：抽出唯一的 payload 构造
fn lyric_payload(st: &LyricState) -> serde_json::Value {
    serde_json::json!({
        "locked": st.locked, "text": st.text, "progress": st.progress,
        "color": st.color, "size": st.size, "alpha": st.alpha,
        "bold": st.bold, "shadow": st.shadow, "fill": st.fill,
        "fillHex": st.fill_hex,
        "baseProgress": st.base_progress, "lineDur": st.line_dur,
        "rate": st.rate, "playing": st.playing,
    })
}
// push_lyric_state 与 lyric_overlay_sync 都调用它
```

> **Re-check correction**: A sub-reviewer reported a `fill_hex` / `fillHex` key mismatch here as well (which would lose the user's custom fill color). **The team lead has gone back to the source and verified: the current code at `main.rs:650` is `"fillHex": guard.fill_hex`, the key name is correct**, so that sub-item does not hold and has been withdrawn. But the structural problem of "two payloads each written out once" still exists — the absence of the four fields such as `baseProgress` is exactly how that drift happened, so the merge above is still worth doing.

---

---

## 4. Eighteen Low

### L-1 [low] The CSS first-paint fallback `.65` for `--glass-strength` is a leftover from the old value range

**Location**: `app/css/base.css:1991` (the value), `:1989` (stale comment)

```css
:root{
  /* 0~1，由 JS 按「玻璃强度」滑块的 0~40px 换算过来 */   ← ← 注释也过期了
  --glass-strength:.65;                                   ← ← 旧值域 26/40 = 0.65
}
```

**Mechanism**: The normalization at `app.js:606` has already been correctly changed to `/4` (**re-checked as consistent, no `/40` left anywhere in the project**):

```js
const gs = Math.max(0, Math.min(1, (Number(S().glassBlur) || 0) / 4));
r.setProperty('--glass-strength', gs.toFixed(3));
```

But the CSS `:root` first-paint fallback was not changed along with it: the new default `glassBlur=2` → `gs=0.5`, which is **30% off** from the CSS `.65`. `applyVars()` runs in `boot()` (`app.js:93`) and would override `.65`, but `app.js` is a synchronous script at the end of `<body>` (`index.html:938`), and the stylesheet has already been parsed → **between first paint and app.js execution** `.65` is in effect.

`--glass-strength` drives 4 groups of visual effects (brightness at `base.css:2015/2020`, the highlight gradient at `:2079-2083`, `--dk-s1/s2/s3` at `:461-463`, press brightness at `:2102/2107`) → **the glass look "jumps" once on the first paint relative to afterwards**.

**Suggested fix**:

```css
:root{
  /* 0~1，由 JS 按「玻璃强度」滑块的 0~4px 换算过来（默认 2px → 0.5） */
  --glass-strength:.5;
}
```

---

### L-2 [low] 4 selectors in `i18n.js`'s `SKIP_SEL` **do not exist at all** in the HTML — the safety net has 4 holes

**Location**: `app/js/i18n.js:68-70`

```js
'#plTracks', '#queList', '#queueList',       // 歌单曲目 / 队列
'#cmtBody', '#cmtList',                      // 评论
'#searchRes', '#searchBody',                 // 搜索结果
```

**Measured** (`grep -c 'id="X"' app/index.html`): `searchRes` → **0**, `cmtList` → **0**, `queList` → **0**, `queueList` → **0**. What actually exists is `#plTracks`, `#cmtBody`, `#searchBody`.

**Meaning**: The queue panel's id is `#npQueue` (`index.html:853`), which is **not in SKIP_SEL**. This is the same class of problem as H-1 (the safety net has holes), but because H-1's `textContent` path never consulted `SKIP_SEL` at all, this item only becomes visible after H-1 is fixed.

**Suggested fix**: Add the containers that really exist, and clean out the dead selectors (to avoid "thinking there is protection when there is none"):

```js
'#plTracks', '#npQueue', '#queList', '#queueList',
'#cmtBody', '#cmtList', '.cmt-body',
'#searchBody', '#searchRes',
```

(It is also worth adding containers like `.row` / `.qitem`, where "one row = one remote song".)

---

### L-3 [low] On Windows the desktop `open_external` uses `cmd /C start`, so `&` / `|` in the URL get re-parsed by cmd

**Location**: `desktop/src-tauri/src/main.rs:200-232`

```rust
return std::process::Command::new("cmd")
    .args(["/C", "start", "", u])
    .spawn()
    .is_ok();
```

**Mechanism**: Although `Command::args` passes each argument separately, `cmd /C` **re-assembles and re-parses the whole command line**. `&` / `|` / `>` in the URL are cmd command separators.

**Current risk**: `app/js/app.js:8587` is the only call site and the URL is the hard-coded `https://github.com/WuWuoooo/ripple/releases/latest` → **not exploitable today**. But this is a buried mine: any future change that passes a remote URL in becomes command injection.

**Suggested fix**: Add a layer of shell metacharacter filtering, or switch to an API that does not go through cmd:

```rust
let u = u.trim();
if !(u.starts_with("http://") || u.starts_with("https://")) { return false; }
// cmd /C 会重新解析整条命令行，& | > < 都是命令分隔符
if u.contains(['&', '|', '<', '>', '"', '^', '%']) {
    eprintln!("open_external: 拒绝含 shell 元字符的链接");
    return false;
}
```

---

### L-4 [low] The desktop Tauri config has `csp: null` (CSP fully disabled) — **withdrawn after re-check**

**Location**: `desktop/src-tauri/tauri.conf.json:26`

```json
"security": { "csp": null }
```

**Re-check conclusion: withdraw this item.** The comment at `desktop/bridge.js:185-195` states the reason explicitly:

> ① checkUpdate — the web page itself fetches the GitHub API (**csp is null, so cross-origin is allowed**);
> …
> Note that checkUpdate/downloadUpdate/installUpdate are **not provided** here — app.js detects that they do not exist and automatically takes the desktop-side fetch + browser path.

Desktop update checking **depends** on the web page cross-origin fetching the GitHub API; tightening CSP would kill it outright. It is a **deliberate tradeoff**, and the reason is written into the code. No exploitable XSS was found this round (all remote content goes through `esc()`, avatar URLs go through the `safeCoverUrl()` whitelist), so **tightening CSP without adding an alternative cross-origin route is not advised**.

> This item is recorded only as an "acknowledged" note: if someone tightens CSP later, the desktop update check must be moved to a Rust-side request at the same time, otherwise it will silently stop working.

---

### L-5 [low] `.row` is not in `SKIP_SEL` → the song titles in library list rows only get through by luck via the `.r-tx` rule

**Location**: `app/js/i18n.js:62-73`

**Explanation**: The container class generated by `rowHTML` at `app.js:877` is `.row`, which is **not** in `SKIP_SEL`. Inside the row, `.r-tx` (song title), `.r-fmt` (quality) and `.r-du` (duration) each happen to hit the corresponding `SKIP_SEL` rule, so **nothing goes wrong today by pure luck**; but this is the fragile structure of "one rule added per field" — add an element that displays remote data while forgetting the rule, and it gets translated (same root as H-1).

**Suggested fix**: Handle it together with L-2 — add the "one row = one remote song" containers `.row` / `.qitem` to `SKIP_SEL` as a whole, instead of adding rules field by field.

---

### L-6 [low] `sw.js` uses `caches.addAll(SHELL)` in `install`, so a single 404 on any URL makes **the whole precache fail**

**Location**: `app/sw.js:16`

```js
e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
```

**Mechanism**: `addAll` is all-or-nothing — if any URL fails, **everything rejects**, Service Worker installation fails, and there is no offline capability at all.

**Reproduction**: Change any entry in `SHELL` to a non-existent path → `install`'s `waitUntil` rejects → DevTools Application → Service Workers shows the installation as failed.

**Suggested fix**: `cache.add` each one and tolerate individual failures:

```js
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(SHELL.map((u) => c.add(u).catch((err) => {
        console.warn('[sw] precache failed:', u, err);
      })))
    ).then(() => self.skipWaiting())
  );
});
```

---

### L-7 [low] 3 entries in `en.js` have values that are **untranslated Chinese** (actually intentional, but with no comment saying so)

**Location**: `app/js/lang/en.js`

**Measured**: Of all 697 entries, 4 still contain Han characters in their values: `"周杰伦"`, `"陈粒"`, `"钢琴"` (artist / instrument names among the 3 hot-search suggestion terms) and `"中文"` (the language button's own name, which is **correct**).

**Explanation**: Keeping these 3 in their original form is **correct** (translating to "Jay Chou" would actually make them unsearchable; keeping `"钢琴"` as a style tag is also reasonable). But the code has no comment explaining it, so later maintainers will easily mistake them for missed translations and "fix" them, breaking the semantics.

**Suggested fix**: Add a one-line comment:

```js
/* 以下三条是歌手名与乐器名，英文界面里保留原文更自然（不是漏译） */
"周杰伦": "周杰伦",
"陈粒": "陈粒",
"钢琴": "钢琴",
```

---

### L-8 [low] `build-apk.sh` expands the `javac` / `d8` command substitutions unquoted (paths containing spaces break)

**Location**: `android/build-apk.sh:107`, `:111`

```bash
javac ... $(find "$HERE/app/src/main/java" "$OUT/gen" -name '*.java')
"$D8BT/d8" ... $(find "$OUT/classes" -name '*.class')
```

**Mechanism**: An unquoted `$(...)` undergoes word splitting + glob expansion. Repository paths today contain no spaces so it is not triggered; but `$HERE` comes from `$(dirname "$0")`, and once the repository path contains a space (very common on Windows: `C:\Program Files\...`) it blows up.

**Suggested fix**: Switch to `find ... -print0 | xargs -0`.

---

### L-9 [low] The example `'共 {n} 首'` in the `app.js:22` comment does not exist in `en.js`

**Location**: `app/js/app.js:22`

```js
 *   写成 TT('共 {n} 首', {n: 3}) 才读得下去；
```

**Measured**: There is no `'共 {n} 首'` key in `en.js` (only `'共 {n} 首，查看歌曲'` / `'前 {max} 首（共 {n} 首）'` / `'已经到底了 · 共 {n} 首'`). Following the comment as written falls back to fragment matching → `"共 3 songs"` (mixed Chinese and English).

**Suggested fix**: Change the example in the comment to a key that really exists in the dictionary, e.g. `TT('新增 {n} 首', {n: 3})`.

---

### L-10 [low] On desktop the `netease` command's parameter parsing silently turns into an empty object on failure

**Location**: `desktop/src-tauri/src/main.rs:126-130`

```rust
.unwrap_or_else(|_| json!({}))
```

**Mechanism**: When the `params` JSON fails to parse, no error is raised; it is treated as `{}` and execution continues.

**User-visible consequence**: When the command parameters are wrong, the behavior is "the command ran but the parameters were empty" — for example, `song_url` with a missing id → sends an empty id request upstream → gets back an incomprehensible error, or worse: **the empty parameter happens to hit some "default value" branch** (e.g. `search`'s `p.type || 1`) and silently returns the wrong result set.

**Suggested fix**: On parse failure return an explicit error JSON (semantically aligned with `server.js`'s `badRequest()`), instead of `{}`:

```rust
let params: serde_json::Value = match serde_json::from_str(&params_str) {
    Ok(v) => v,
    Err(e) => {
        let _ = win.eval(&format!(
            "window.__rippleNativeResult({}, {});", cb_id,
            json!({"code":400,"msg":format!("bad params: {}", e)})
        ));
        return;
    }
};
```

---

### L-11 [low] On desktop every `netease` command spawns a new thread, and the client lock is held for the whole HTTP period

**Location**: `desktop/src-tauri/src/main.rs:148` (`std::thread::spawn`), `:152` (the scope in which the `Mutex<Client>` lock is held)

**Mechanism**: The number of commands is unbounded and each one spawns a thread; the `Mutex<Client>` is held for the entire HTTP call, so **one stuck upstream request blocks every netease command** (including logout).

**User-visible consequence**: When the upstream NetEase Cloud response is slow (not hung, just slow), desktop actions **queue up and wait**, showing as the whole app "frozen"; and the thread count grows with the number of commands.

**Suggested fix**:

1. Replace raw `thread::spawn` with a bounded thread pool (or Tokio's `spawn_blocking` + throttling).
2. Move the HTTP call out of the lock's protected scope: the lock protects only "take the client / write the cookie", and network requests happen outside the lock.

---

### L-12 [low] On desktop the extrapolation reference instant is taken on the JS side, so IPC latency is not accounted for

**Location**: `desktop/src-tauri/src/main.rs:64-74` (Rust emits `base_progress` but without a timestamp), `desktop/lyric.html:283` (the JS side uses `performance.now()` as the reference)

**Mechanism**: The `base_progress` emitted by Rust carries no "when was this progress measured", so only after JS receives it does it use the **receive instant** `performance.now()` as the reference. The IPC latency (usually milliseconds, up to hundreds of milliseconds under high load) gets baked into the extrapolation.

**User-visible consequence**: Each push may produce a **slight jump** (a progress deviation of tens to hundreds of milliseconds), more noticeable under high load.

**Suggested fix**: Have Rust include `sentAt` (monotonic clock or Unix milliseconds) when building the payload, and have JS use `sentAt` instead of the receive instant as the reference, eliminating the IPC latency.

---

### L-13 [low] `MainActivity.shouldOverrideUrlLoading` does not parse the `intent://` scheme, nor block the `javascript:` scheme

**Location**: `android/app/src/main/java/com/ripple/app/MainActivity.java:418-439`

**Mechanism**:

1. The `intent://` scheme requires `Intent.parseUri(u, Intent.URI_INTENT_SCHEME)`; a plain `new Intent(ACTION_VIEW, u)` throws `ActivityNotFoundException` on most ROMs → falls through to `:427` → shows "No app can open this link", **failing even when the target app is installed**.
2. The `javascript:` scheme is not blocked. `new Intent(ACTION_VIEW, Uri.parse("javascript:..."))` tries to match a browser → fails → pops an inexplicable Toast. (**This is not a code-execution vulnerability**; ACTION_VIEW does not execute `javascript:`, but the user sees a meaningless prompt.)

**User-visible consequence**: Tapping a NetEase Cloud share `intent://` link fails to open even when the target app is installed.

**Suggested fix**:

```java
Intent it;
if ("intent".equals(scheme)) {
    try { it = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME); }
    catch (Throwable ignored) { return true; }
} else {
    if ("javascript".equals(scheme) || "data".equals(scheme)) return true;  // 直接拦掉
    it = new Intent(Intent.ACTION_VIEW, u);
}
it.addCategory(Intent.CATEGORY_BROWSABLE);
it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
startActivity(it);
```

---

### L-14 [low] `PlaybackService.loadCoverAsync` spawns a raw thread on every song change, with unbounded decode size and no concurrency cap

**Location**: `android/app/src/main/java/com/ripple/app/PlaybackService.java:589-620` (especially `new Thread(...)` at `:594`, `BitmapFactory.decodeStream(in)` at `:603`)

**Mechanism**:

1. `update()` calls `loadCoverAsync` when `coverUrl` changes. **Rapid song switching (continuous play, radio, shuffle) starts several threads in a row**, each doing one HTTPS request plus one full decode.
2. `BitmapFactory.decodeStream` **does not limit the decode size**. NetEase Cloud covers usually carry `?param=500y500` (`app/js/netease.js:382`), but when upstream returns a larger image the memory is allocated at the original size — 2000×2000 = 16MB.
3. **Downloaded and then discarded**: the `if (!want.equals(coverUrl)) return;` at `:613` throws away stale results. Skipping ahead 10 songs = 10 covers decoded at the same time = peak memory 100MB+, most of it wasted.
4. `releaseCover()` (`:357-368`, called from `onTrimMemory`) **only drops the reference, it does not cancel the download thread**.

**User-visible consequence**: Memory peaks rise noticeably during rapid song switching, and low-end devices may be killed by the LMK.

**Suggested fix**: Bounded thread pool + generation tag + bounded decode size:

```java
private final java.util.concurrent.ExecutorService COVER_POOL =
        Executors.newFixedThreadPool(2, r -> {
            Thread t = new Thread(r, "ripple-cover"); t.setDaemon(true); return t; });
private volatile int coverGen = 0;

// 调用处
final int gen = ++coverGen;
COVER_POOL.execute(() -> {
    ...
    BitmapFactory.Options opts = new BitmapFactory.Options();
    opts.inSampleSize = 2;                       // 限制解码尺寸
    bmp = BitmapFactory.decodeStream(in, null, opts);
    ...
    main.post(() -> { if (gen != coverGen || !want.equals(coverUrl)) return; ... });
});
```

---

### L-15 [low] `PublicFile.writeMediaStore` queries globally by `DISPLAY_NAME` on overwrite, may hit someone else's file of the same name, and the failure is silently swallowed

**Location**: `android/app/src/main/java/com/ripple/app/PublicFile.java:54-93` (especially `:58-73`, `:82`)

**Mechanism**: The query **adds no `RELATIVE_PATH` constraint and no `OWNER_PACKAGE_NAME` constraint**. A file of the same name in the public downloads directory is visible (for example a `Ripple-log.txt` the user put there themselves).

If it hits an entry **not created by this app**, the `existing` built at `:66-67` points at someone else's file, and `cr.openOutputStream(existing, "wt")` at `:82` throws `SecurityException` on Android 11+ (cannot write an entry you do not own) → swallowed by the `catch (Throwable)` at `:90` → returns `""`.

**User-visible consequence**: `LogBridge.write()` (`:209`) gets an empty string → `cachedPath` is not updated → **the log write silently fails and the user has no idea**.

**Reproduction steps**

1. Manually place a file named `Ripple-log.txt` in the system "Downloads" directory.
2. Start the app and trigger a log write (any `LogBridge.add` will do).
3. Check the content of `/sdcard/Download/Ripple-log.txt` — is it the app's log, or that manual file (not overwritten)?
4. Nothing appears in `adb logcat` (the `catch (Throwable)` swallows everything).

**Suggested fix**: Add a creator constraint, and fall back to `insert` (the system renames automatically) when hitting an entry you do not own:

```java
Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
        new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.OWNER_PACKAGE_NAME},
        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
        new String[]{name, Environment.DIRECTORY_DOWNLOADS + "/"}, null);
// 只有 OWNER_PACKAGE_NAME == ctx.getPackageName() 时才复用 existing，否则 existing=null 走 insert
```

---

### L-16 [low] `HttpBridge.notify` returns `true` on Android 13+ when notification permission is not granted, and the frontend says "notification sent"

**Location**: `android/app/src/main/java/com/ripple/app/HttpBridge.java:206-237` (especially `:232-236`); frontend `app/js/app.js:7929-7936`

**Mechanism**: `NotificationManager.notify()` **does not throw** when `POST_NOTIFICATIONS` is missing, it just drops the notification silently → `return true` is taken by the frontend as success → it toasts "Notification sent · silent channel", **while the notification bar shows nothing**.

**Reproduction**: Android 13+ without notification permission → Settings → "Send test notification" → the Toast "Notification sent" appears, and the notification bar has **no such notification**.

**Suggested fix**:

```java
if (Build.VERSION.SDK_INT >= 33
        && ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
           != PackageManager.PERMISSION_GRANTED) {
    return false;
}
```

---

### L-17 [low] `NeteaseClient`'s "unknown command" message splices the command name into JSON verbatim, so a quote produces invalid JSON

**Location**: `android/app/src/main/java/com/ripple/app/NeteaseClient.java:439-441`

```java
default:
    return "{\"code\":-2,\"msg\":\"未知命令 " + cmd + "\"}";
```

**Mechanism**: `cmd` comes from the web page (the first parameter at `HttpBridge.java:147`), with **no escaping at all**. When it contains `"` or `\`, the result is not valid JSON → the frontend's `JSON.parse` fails → `app/js/netease.js:249` throws "returned content is not JSON", **masking the real cause (unknown command)**.

**Suggested fix**: `NeteaseClient` already imports `org.json.JSONObject`, so build it directly:

```java
default:
    JSONObject o = new JSONObject();
    o.put("code", -2);
    o.put("msg", "未知命令 " + cmd);
    return o.toString();
```

---

### L-18 [low] Three dead code sites + two stale comments (they will mislead future maintenance)

**Locations and explanation**:

| Location | Problem |
|---|---|
| `android/.../L10n.java:47-49` | `isEnglish()` has **zero callers**. Left as a `public` utility method in a `public final class`, it will easily become "another channel for changing language state" that bypasses `setLang`'s persistence logic. (Suggestion: make it package-private and actually use it — the M-12 fix is exactly where it comes in handy) |
| `android/.../FillTextView.java:256-260` | `resetFillCache()` has **zero callers**. Functionally equivalent to `scrollX = 0f; scrollAt = 0;` in `setText()` (`:160-161`) |
| `android/.../NeteaseClient.java:97` | `setCookie()` has **zero callers** (after 1.3.0 deleted the whole 1.0.0 embedded-WebView login chain, the only call site `MainActivity.harvestLogin` no longer exists), and the "main-thread login-page harvest" path described in its class comment no longer exists either |
| `android/.../LyricOverlay.java:110-111`, `:666-669`, `:770-787` | `fullHoldFrames` is a dead field: it is only ever set to 0 at `:669` and `:785`, is **never incremented and never read**. Meanwhile the comment at `:770-775` says "the real power saving is `stopTick()`'s job — it stops on hiding the overlay, turning off the fill, and **pausing playback**", but **`stopTick()` is not actually called on pause** (the driver stops indirectly via `pushFrame`'s `return false`). This comment makes people believe there is a `stopTick()` fallback, which obscures the real risk in M-14 |
| `android/.../MainActivity.java:1337-1346`, `:1379` | The comment still describes a dual-driver mechanism of "foreground → Choreographer (vsync-aligned, smoothest) / background → Handler.postDelayed", while `LyricOverlay.java:167` says "all Choreographer-related fields have been removed". The comment describes **a mechanism that no longer exists** |

**Why these deserve their own entry**: None of these are "runtime errors", but they **describe mechanisms that no longer match the code** — this is exactly what caused the status-bar lyrics to be investigated seven rounds in a row in 1.3.3 (see A-02 in `代码审查_1.3.3.md`: "the two drivers' flags never check each other"). Comments outlive code, and that is the fuel for this kind of repeated misdiagnosis.

**Suggested fix**: Delete the three zero-caller dead methods; delete the `fullHoldFrames` field and its two assignments and rewrite the comment at `:770-775`; change the dual-driver comment in `MainActivity` to "both foreground and background use the Handler driver (Choreographer was removed in 1.3.3)".

---

## 5. Items re-checked as "not a problem" (to avoid repeated investigation later)

| Item | Re-check conclusion |
|---|---|
| The `/40` normalization leftover at `app.js:606` | ✅ **Does not exist**. A project-wide grep confirms only `/4` remains; in `base.css` it is only the `:root` fallback value and a stale comment (already listed as L-1) |
| Glass migration math (schema 5→6) | ✅ **Correct**. Measured value by value, `0/2/4/6/8/10/26/40/null/''/'abc'` all map correctly; `null`/`''` are explicitly excluded (`store.js:405-412`); the `NUM_RANGE` clamping and the migration are in the right order (clamp first, then migrate, reading the original `saved` value during migration) |
| `LyricOverlay`'s threading problem (1.3.3's A-01) | ✅ **Truly fixed**. All 7 `scheduleTick()` entry points are wrapped in `main.post` (`:279/358/665/899/932/1017/1068`), and no new cross-thread View operation was found |
| Android 1.3.5's L10n wiring | ✅ **Correct**. `L10n.init()` is at the very front of `RippleApp.onCreate` (`:40`), before the crash fallback page and the notification channel paths; `L10n.t()` reads only one `volatile` field and is thread-safe |
| Version bump discipline | ✅ **Held**. From `ecd1eaa`(1.3.0) to HEAD, **every** commit touching `app/` or `android/` also changed `version.json` |
| `.ripple-cookie` / `.ripple-token` | ✅ **No leak**. Already ignored in `.gitignore:13-14`, `git ls-files` is empty, and `git log --all` has no commit records at all; `.agent-teams/` / `.workbuddy/` / `.dsh/` are likewise ignored and were never tracked. `android/debug.keystore` is checked in (keeping signing stable) |
| `sync-version.sh` idempotence | ✅ **Correct**. A second consecutive run prints "already up to date, unchanged" for everything, and `diff` shows no differences |
| `tests/manifest-consistency.test.js` / `tests/review-1.3.1.test.js` | ✅ **Not tautological**. Mutation testing shows that breaking the Rust `personal_fm` path, breaking the Java `personal_fm` path, and deleting the Cargo.toml sync block from `sync-version.sh` are all caught |
| 1.3.3's E-01~E-05 | ✅ **All truly fixed** (`applyTheme` calls `syncSbOverlay`, the `karaokeLyric` branch, the brightness fallback order, `Player.on('state')` calling `pushSbProgressNow`) |
| XSS | ✅ **No exploitable point found this round**. All remote content goes through `esc()`, avatar URLs go through the `safeCoverUrl()` whitelist. The only unescaped `innerHTML` point is `data-pl="${it.plId || ''}"` at `app.js:913` (`plId` is a NetEase Cloud numeric ID and is outside the 1.3.5 change scope) — listed as an info item, not as its own entry |
| `server.js`'s security design | ✅ **Solid**. Host whitelist (against DNS rebinding), tokens bound to the source IP and rotated, the upstream path double gate (`SAFE_PATH_SEG_RE` + `UPSTREAM_PATH_RE`), `/ripple-token.js` not intercepted at all, code-like assets not falling back to `index.html` — these conclusions are consistent with all previous reports |
| `AndroidManifest.xml` | ✅ **No problems**. `PlaybackService` / `ApkProvider` are both `exported="false"`; the permission list matches the actual code call sites item by item (the reasons for removing `ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE` hold) |
| 1.3.3's desktop D-01 ~ D-12 | ✅ **All truly fixed**. Lyric window dragging (`data-tauri-drag-region` at `desktop/lyric.html:115`), `setLyricTiming` (`desktop/bridge.js:175` + `main.rs:579`), the upstream path whitelist (`is_safe_upstream_path` at `netease.rs:56-73`), the capabilities split (`capabilities/default.json` + `capabilities/lyric.json`), and `build-frontend.sh` syncing Cargo.toml/Cargo.lock (`:108-161`) are all in place |
| `server.js`'s static path traversal protection | ✅ **Solid**. `server.js:986-992` uses a separator-aware prefix check (`file === ROOT \|\| file.startsWith(ROOT + sep)`), so sibling directories like `app2/` are not mistakenly allowed |
| The timing of `server.js`'s upstream path validation | ✅ **Correct**. `server.js:589-596` validates the raw path **before** URL normalization, rather than relying on `new URL()` to catch it afterwards |
| `server.js`'s `/ncm/*` method restriction | ✅ **In force**. `server.js:1088-1095` only accepts POST, and GET returns 405 + `Allow: POST` |
| `server-security.js`'s mDNS regex | ✅ **Fixed** (1.2.2's S-01). `server-security.js:30` accepts only the single-label `^[a-z0-9-]+\.local$`; the hole where multi-level names skip mDNS and could be used for DNS rebinding is closed |
| The KAT tests in `desktop/src-tauri/src/weapi.rs` | ✅ **Real tests**. The fixed vectors at `weapi.rs:169-221` are expected values computed independently with openssl / Python, not self-referential assertions; `url_encode` at `weapi.rs:105-117` behaves the same as Java's `URLEncoder` |
| The eval escaping at `desktop/src-tauri/src/main.rs:166-170` | ✅ **Safe**. Uses `serde_json::Value::String(...).to_string()`, so both `cb_id` and the response text are JSON-encoded and there is no injection |
| The upstream path whitelist at `desktop/src-tauri/src/netease.rs:56-73` | ✅ **Correct**. Rejects `..` / `%` / `\` / `#` / `;` / spaces / non-ASCII, while allowing uppercase and query strings |
| `desktop/src-tauri/capabilities/*.json` | ✅ **Correct**. `core:default` already includes `core:event:allow-listen` (verified against `permissions/event/autogenerated/reference.md` in tauri 2.12.7), so `TAURI.event.listen('tauri://move')` at `lyric.html:335` is allowed |
| `desktop/build-frontend.sh` | ✅ **No command injection**. All paths are passed to `python3` as `sys.argv` (never spliced into a shell string), and the `version.json` value is constrained by the sed regex at `:80-81` to numbers / quoted strings |
| `csp: null` at `desktop/src-tauri/tauri.conf.json:26` | ✅ **Deliberate** (see the re-check note under L-4). Desktop update checking depends on the web page cross-origin fetching the GitHub API; tightening CSP would kill it outright |
| `LyricOverlay.java`'s 1.3.3 A-01 threading problem | ✅ **Truly fixed**. The Choreographer branch has been removed entirely (`:167` notes "all Choreographer-related fields have been removed"), and the `ticker` at `:859-869` uses only `main.postDelayed`; all `scheduleTick()` call sites (`:277`, `:365`, `:673`, `:864`, `:982`) are in a main-thread context. **No new threading problems found** |
| `PendingIntent` mutability | ✅ **Correct**. Every PendingIntent at `PlaybackService.java:626-628` / `:721-723` carries `FLAG_IMMUTABLE` |
| `Weapi.java`'s encryption correctness | ✅ **Correct**. Modulus 256 hex = 1024 bit ✓, IV and preset key constants correct, `RSA_noPadding`'s left zero-padding and `BigInteger.toByteArray()`'s leading-zero handling verified line by line as correct, and the AES-CBC + Base64 wrapping matches the official weapi |
| `ApkProvider.java`'s path traversal protection | ✅ **Solid**. `ApkProvider.java:71-92` does a character whitelist (rejecting `/`, `\`, `..`, and a leading `.`) plus an absolute canonical-path comparison: **double** validation |
| `network_security_config.xml` | ✅ **Correct**. Cleartext is disabled by default, with an exception only for local loopback |
| `NeteaseClient.java`'s cookie concurrency control | ✅ **Correct**. `REQ_LOCK` + `cookieGen` double protection, the logic is closed |
| `NeteaseClient.java`'s `assertSafePath` | ✅ **Correct**. Character whitelist + `..` interception |
| `PublicFile.java`'s scoped storage writes | ✅ **Correct**. API 29+ goes through MediaStore (no storage permission needed), below 29 goes through `getExternalFilesDir` |
| The 1.3.3 report's A-01~A-06 / E-01~E-11 / S-01~S-07 / D-01~D-12 | ✅ **None reproduced**. A-05/A-06 were already fixed before 1.3.5 (the `lastText` field exists, `LyricOverlay.java:67`) |

---

## 6. Suggested fix order

| Order | Item | Reason |
|---|---|---|
| 1 | **H-1 + H-2** i18n's `inSkip` guard + `translateAttr` source refresh | Two faces of the same root cause; without the fix **song titles and lyrics get translated**, which is the most user-damaging item |
| 2 | **H-9** LAN unauthorized access: listen on localhost only by default / bind the token to the session cookie | Devices on the same Wi-Fi can **read and write** the user's NetEase Cloud account, and it contradicts the threat model declared in `SECURITY.md` |
| 3 | **H-14** The status-bar lyrics "unlock" button does nothing at all | Feature-level failure, the user taps and nothing happens; a regression introduced in 1.2.3 and still unfixed in 1.3.5 |
| 4 | **B-1** Cargo.toml `[package]` section localization | All three checks are green yet the desktop version drifts — a verbatim recurrence of 1.3.0 D-02; smallest change, largest payoff |
| 5 | **H-3** Language sync on restore-default | A 3-line change that solves "the app language changed after restarting" |
| 6 | **H-4 + M-2** Add `lyricfill.js` to the SW SHELL + add `!LF` at `app.js:3342` + add the assertion to the checker | Offline first open throws a TypeError outright; add M-2's assertion along the way so it is not missed again |
| 7 | **B-2** Change the i18n coverage test to end-to-end assertions | The test reports "full coverage" yet missed 3 places; only `I.T(s) !== s` assertions are meaningful |
| 8 | **H-5 + H-6 + M-4 + M-6** Extract a single version parser / complete the checker list / complete the docs | Solves the root cause of "one list copied into several" in one shot |
| 9 | **H-7** Add `Connection: close` to server.js 413 | A one-line fix that eliminates the `ECONNRESET` race and the test flake |
| 10 | **H-8 + M-12** Rename the notification channel + add the language to the notification fingerprint + correct the CHANGELOG | The two gaps behind mixed Chinese/English in the notification bar after switching language; also correct that wrong "platform limitation" explanation in the docs |
| 11 | **H-15 + H-16** Update package size validation (take the length first, then delete) + allocate crash log quota by prefix | One makes error diagnostics useless, the other lets **real crash reports get squeezed out by error logs** — both are direct troubleshooting losses |
| 12 | **H-10 + H-11 + H-12 + H-13** Desktop bridge: the fake `mediaState` implementation / add the 16 missing methods (including `systemDark`, `log*`) / lyric window result channel / single-instance protection | A whole class of "works on phone, not on desktop" problems; among them, desktop having **no log retention at all** hurts troubleshooting the most |
| 13 | **M-14** The status-bar lyric driver stalls when `lineDurSec <= 0.01f` | Intermittent stall with no indication at all; the user can only wait |
| 14 | **M-1 / M-10 / M-11** Route concatenated strings through `TT()` + split on separators | There are still a dozen-plus places with Chinese exposed in the English UI |
| 15 | **M-3 / M-5 / M-7 / M-8 / M-9** The remaining medium items | Clean them up item by item |
| 16 | All low items (especially the dead code and stale comments in **L-18**) | Dead code and "the mechanism described by the comment no longer exists" are exactly what caused seven rounds of investigation in 1.3.3, and deserve their own cleanup round |

---

## 7. Review method and reproducibility

- **Every item was re-checked**: every line number cited was verified item by item by the team lead with `sed -n 'Np'` / `grep -n`; every "reproducible" conclusion was **actually executed** on this machine.
- **Review orchestration**: 4 sub-reviewers in independent contexts deep-read in parallel (frontend / build-CI-test / desktop-server / Android native), each under the constraint "read the 1.3.3 report first to avoid duplicate reports, and every item must give file:line + reproduction steps + mechanism + recommendation"; the team lead additionally did a cross-module lead review (i18n engine, the server.js 413 race, notification channel, SW precache, glass strength migration) and **re-checked every sub-reviewer conclusion against the source** — 2 of which were **withdrawn** (see below).
- **Runtime verification methods**:
  - i18n-related (H-1 / H-2 / H-3 / M-1 / M-10 / M-11 / B-2): used **jsdom** to really load `app/index.html` + `app/js/i18n.js` + `app/js/lang/en.js` and exercise the real `MutationObserver` / `innerHTML` parsing / `textContent` writes / `setAttribute` / focus semantics.
  - Checker-related (B-1 / H-5 / H-6 / M-2): built a minimal repository copy in `/tmp`, injected errors, then ran `node scripts/check-manifest-consistency.js` and looked at the EXIT code.
  - Server-related (H-7 / H-9): started a real `server.js` child process and reproduced the 4/30 failure rate with real HTTP requests (verifying 30/30 after the fix), and used `curl` with forged browser headers to reproduce "LAN issues a token → call `/ncm/*` with the user's cookie" end to end.
  - Sync scripts (B-1 / M-5 / M-8): built copies in `/tmp`, ran the real scripts and looked at exit codes and output content.
  - Bridge method diff (H-11): diffed the method names from `HttpBridge.java`'s `@JavascriptInterface` against `bridge.js`, yielding 16 missing items.
- **Sub-reviewer conclusions the team lead withdrew during re-check** (to avoid wrong fixes later):
  - Desktop `csp: null` → **withdrawn** (L-4). `bridge.js:185-195` already explains that it is a **necessary** tradeoff for desktop update checking, which depends on cross-origin fetch.
  - Desktop `fill_hex` / `fillHex` key mismatch → **withdrawn**. Going back to the source, `main.rs:650` is indeed `"fillHex": guard.fill_hex`, the key name is correct; but the structural problem of "two payloads each written out once, causing field drift" holds (see M-16).
- **Not covered / limitations**:
  - No JDK / Android SDK on this machine → **the Java layer is entirely source-level analysis**, not reproduced on a real device; for the runtime-related items H-14 (unlock broken), H-15 (update package size) and H-16 (crash quota), confirming each once on a real device per its own reproduction steps is advised.
  - No cargo toolchain on this machine → **the Rust layer is source-level analysis**; the conclusions on `desktop/src-tauri/src/*.rs` are not compile-verified.
  - No real browser rendering engine → CSS visual effects (the actual cost of `filter:blur`, `html.lang-en` typography, the visual jump from `.65 → .5`) were **not measured at the pixel level**.
  - `app/js/qrcode.js` (536 lines, QR encoder, already reviewed in 1.3.0 and verified then with zbarimg), `app/js/log.js` (130 lines, unchanged) and the playback chain in `app/js/player.js` (reviewed in 1.3.3, only regression-checked this round) were not deep-read.
