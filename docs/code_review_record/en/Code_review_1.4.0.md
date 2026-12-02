# Ripple Code Review Report · 1.4.0

- **Review target**: `repository root`, git branch `main`, HEAD `822d5ef`, version 1.4.0 (versionCode 140, uncommitted working-tree changes, 29 files, +1129/-12).
- **Review time**: 2026-11-29.
- **Review focus** (specified by the user): **① code logic/errors ② things that affect user experience ③ other additional aspects**; every item gives **reproduction steps + exact error location and line numbers + suggested fix**.
- **Comparison baseline**: `docs/code_review_record/代码审查_1.3.8.md` (53 items), `_1.3.5.md`, `Ripple_1.3.8_Linux实测锐评.md`; the claims in the CHANGELOG 1.4.0 / 1.3.9 sections; the `git diff` working-tree changes; related memories (0d4fea80 desktop unlock fix, 12e9f803 lyric window still to be fixed, 4f62c5d3 release process).
- **Review scope**:
  - Frontend `app/`: `app.js` (9700+), `recognize.js` (381, new in 1.4.0), `netease.js`, `i18n.js`, `store.js`, `player.js`, `lang/en.js`, `vendor/afp.js` (1512), `vendor/afp-wasm.js`, `sw.js`, `index.html`, 4 CSS files
  - Desktop `desktop/src-tauri/src/*.rs` (lib.rs / main.rs / netease.rs / weapi.rs / audio_capture.rs / i18n.rs), `bridge.js`, `lyric.html`, `capabilities/*.json`, `tauri.conf.json`
  - Server `server.js` (1722), `server-security.js` (307)
  - Android `android/app/src/main/java/com/ripple/app/*.java` (17 files, about 9964 lines), `AndroidManifest.xml`, `assets/www/` (synced copy of the frontend)
  - Build/CI/test/docs: `scripts/*.js`, `tests/*.test.js` (12 files), `.github/workflows/*.yml`, `version.json`, README / CHANGELOG / SECURITY / CONTRIBUTING / docs/en/*
- **Review method**:
  1. **Team lead self-review** (cross-module clues): consistency of the version criteria across 5 places, drift among the three frontend artifacts, item-by-item re-check of the four 1.3.8 blockers, and whether the 1.4.0 new feature "song recognition" is wired end to end across all three platforms;
  2. **4 independent-context reviewers reading in parallel** (frontend / desktop + server / Android + build CI / tests + guardrails + docs), each given the constraints "read the 1.3.8 report first to avoid duplicate reports, and every item must give file:line + reproduction steps + mechanism + recommendation"; together the four reported 47 raw issues;
  3. **Team lead re-checking each item against the source**: every cited line number was verified with `sed -n 'Np'` / `grep -n`; key conclusions were **actually reproduced** locally — jsdom really running i18n/toast (B-2, B-1 fixed state), `node --test tests/*.test.js` (260/260 all green), md5 of the three frontend artifacts, zero hits for `audio_match` in the Rust command table, the checker LOCAL_ONLY exemption block, and evidence from log fragments in `/sdcard/Download` on a real device.
- **Local environment limitations**: no JDK / Android SDK → the Java layer is source-level analysis, not compile-verified; `cargo` version is below the tauri 2.12.7 requirement → the Rust layer is source-level analysis (anything involving Tauri/reqwest behavior was verified by reading upstream sources under `~/.cargo/registry/src/`); Windows behavior was not verified on real hardware.

---

## 0. At a glance

**The core conclusion of this round is: 1.4.0 used one "song recognition" feature to thoroughly scramble the capability claims on all three platforms — the frontend button says "works on desktop", the `netease.js` comment says "the desktop button is already hidden", the Rust command table says "there is no such command at all", and the checker exemption says "missing implementations on two platforms is by design". Each of the four is self-consistent; put them together and all four are wrong. The result: desktop recognition fails 100%, the Windows fallback was never implemented, and English-UI recognition results and error text get mistranslated — yet CI is 260/260 all green, because the one cross-platform consistency check that could have caught it happens to be skipped by an exemption whose reasons went stale long ago.**

The four 1.3.8 blockers **are indeed truly fixed** (i18n pruning, dock song title, build artifacts, log-fragment write side, version-criteria copy), and they are not re-reported this round; but three of the old chronic defects among them — "the same criteria copied into several places / the guardrail only checks and never blocks / exemption holes with no constraints" — **recurred verbatim** on this new recognition feature, and this time it was a chain collapse concentrated on a single feature.

| Severity | Items | Mainly concentrated in |
|---|---|---|
| blocker | 3 | desktop recognition submit always fails / recognized song title translated in the English UI / Windows fallback broken (same root as submit, merged and recorded as B-1/B-2/B-3) |
| high | 9 | checker exemption masking / i18n guardrail missing the new file / translation drift across all three platforms / no fallback for loopback / microphone permission handshake gap / orphan processes / error-classification regex / dead code / 30s timer |
| medium | 12 | response body with no size cap / dynamic strings leaking Chinese / leftover historical log fragments / zero end-to-end tests for recognition / doc number drift / stale build artifacts / no microphone fallback on silence, etc. |
| low | 6 | comments contradicting the implementation / inherited doc problems / dead declarations / non-essential permissions, etc. |
| **Total** | **30 items** (after deduplication and merging) | frontend 9 · desktop + server 12 · Android + build CI 13 · tests + docs 13 (cross-module duplicates merged) |

> **The item that hurts users most this round**: a desktop user clicks "song recognition", waits 6 seconds for a successful capture, and finally gets "recognition failed: unknown command: audio_match" — a purely internal error string. Yet the CHANGELOG's desktop section says "song recognition is now supported". This is B-1.
>
> **The most ironic item this round**: the "three-platform command consistency check" the repository just built could have caught B-1 on the spot, but a `LOCAL_ONLY` exemption for `audio_match` in `check-manifest-consistency.js` skips it entirely, and all four reasons for that exemption were **overturned by code changes** as 1.4.0 was wrapped up (Java already implements it, desktop already has capture, and the native channel is already allowed). CI being all green provided false confidence. This is H-1.
>
> **The most concealed item this round**: 1.3.8's B-1 (song title being translated) fixed `#npTitle`, but the 1.4.0 recognition success prompt goes through a **brand-new toast path**, so the same root cause recurred in a different container. Measured with jsdom: in the English UI the recognized `"全部 · 深"` becomes `"All · Dark"`. This is B-2.

---

## 1. Three Blockers

### B-1 [blocker] Desktop song recognition: "capture succeeds, submit always fails" — `audio_match` goes over the native channel, but the Rust command table has no such command at all

**Exact location** (all verified with `sed -n 'Np'`)

| File | Line | Role |
|---|---|---|
| `app/js/recognize.js` | `:83`, `:96-100` | `available()` returns **true** when `desktopCaptureReady()` is true → the recognition button shows on desktop (`app.js:5703-5705`) |
| `desktop/bridge.js` | `:69-72`, `:327-329`, `:397` | unconditionally injects `RippleNative`, providing `netease()` and `captureAudio()`, `platform:'desktop'` |
| `app/js/netease.js` | `:210-214`, `:277` | `get mode(){ if (this.nativeOn) return 'native' }` → always `'native'` on desktop, `_callOnce` goes through `nativeCall()` |
| `app/js/netease.js` | `:871`, `:874` | `if (this.mode !== 'native' && this.mode !== 'proxy') throw` — native is legitimately allowed; `this.call('audio_match', …)` |
| `app/js/netease.js` | `:866-869` | the comment "on desktop neither exists, but it has already hidden the button higher up, so it never gets here" — **an old assumption in complete contradiction with the implementation** |
| `desktop/src-tauri/src/main.rs` | `:1705-1708` | `generate_handler!` only registers `netease` + `audio_capture`, no other submit command |
| `desktop/src-tauri/src/main.rs` | `:420-428` | command Err is wrapped as `{"code":-1,"message":…}` and returned to the frontend |
| `desktop/src-tauri/src/netease.rs` | `:411` (match start), `:738-741` | the command table ends at `personal_fm`, and the very next line is `other => Err("未知命令：{other}")`; **across all 6 files of Rust src, `audio_match` has zero hits** |
| `app/js/netease.js` | `:318-333` | `codeNum = -1` → `codeOk=false` → throw (`未知命令：audio_match`) |
| `app/js/app.js` | `:5717`, `:5767-5768` | `const r = await Netease.audioMatch(...)` → falls into `toast('识别失败', msg)` |
| `scripts/check-manifest-consistency.js` | `:352-363`, `:409`, `:428` | the `LOCAL_ONLY` exemption for `audio_match` makes checks A (command name) and B (path) skip entirely |

**Reproduction steps**

```bash
cd 仓库根目录
# 1) 桌面端按钮会显示：available() 在 desktopCaptureReady() 为真时直接 true
grep -n "if (desktopCaptureReady()) return true" app/js/recognize.js
# 2) 桌面端 Netease.mode 恒为 native（bridge 提供了 netease 方法）
grep -n "if (this.nativeOn) return 'native'" app/js/netease.js
grep -n "netease: function" desktop/bridge.js
# 3) Rust 命令表没有 audio_match（零命中）
grep -rn "audio_match" desktop/src-tauri/src/          # → 只有 main.rs:756 注释提及 base64，实现零处
sed -n '738,741p' desktop/src-tauri/src/netease.rs     # → personal_fm 后直接 other => Err
# 4) 护栏跳过它
node -e "const s=require('fs').readFileSync('scripts/check-manifest-consistency.js','utf8');
console.log((s.match(/isExemptLocalOnly\(cmd\)\) continue/g)||[]).length)"   # → 2（A/B 两处）
```

**User action sequence**: on desktop (Linux, music already playing) click the recognition button in the top bar → Rust loopback capture succeeds (6 seconds) → fingerprint generation succeeds → on submit `mode==='native'` → `invoke('netease', {cmd:'audio_match'})` → Rust `other => Err` → toast "recognition failed: unknown command: audio_match". Retrying repeatedly gives the same result.

**Mechanism**

1. `Netease.mode` is a capability test for "is there a native bridge", not a test for "which channel can do which things"; since the desktop bridge creates a `netease` method, it is always `'native'`.
2. `audio_match` is implemented only in `server.js:1093-1141` (proxy channel) and `NeteaseClient.java:594` (native channel), **and nowhere in Rust**. Desktop has neither the bundled server.js (the proxy channel does not exist) nor a Rust native channel that accepts this command.
3. Three capability claims contradict each other: `recognize.js:83` says desktop works (the button shows); the `netease.js:866-869` comment says the desktop button is hidden; the Rust command table says the command does not exist at all. This is the recurrence, on the three-platform channels, of the 1.3.8 report's chronic defect "the same concept copied into several places, each going its own way".
4. All four reasons for the checker's `LOCAL_ONLY` exemption (desktop has no microphone / Java only handles authorization / the frontend only uses proxy / missing implementations on two platforms is by design) were **fully overturned** as 1.4.0 was wrapped up (Java already implements it, desktop already added capture, native is allowed too), yet `isExemptLocalOnly()` only validates "the reason is non-empty", not "whether the reason still holds" (see H-1 for details).

**Suggested fix** (choose one, A recommended)

- **A (make desktop actually work)**: add an `audio_match` branch to `match cmd` (`:411`) in `desktop/src-tauri/src/netease.rs`, reusing `AUDIO_MATCH_HOST` + a plaintext form POST, with the criteria aligned field by field against `server.js:1115-1141` / `NeteaseClient.java:263-340`; then **delete** the `LOCAL_ONLY` exemption for `audio_match` in `check-manifest-consistency.js`, returning it to the A/B cross-platform consistency checks.
- **B (honest downgrade)**: in `available()` of `recognize.js` (`:74-83`) return false for `platform==='desktop'` and hide the button, and write honestly in the CHANGELOG that "song recognition is not yet supported on desktop"; keep the exemption but change its reasons to the real ones.

Also add one machine check: scan every `call('<cmd>'` in `app/js/netease.js` and cross-check four ways against `case '<cmd>'` in `server.js` + `"<cmd>" =>` in `netease.rs` + `case "<cmd>"` in Java; any command callable from the frontend that lacks an implementation on any platform goes red.

**User-visible consequence**: desktop recognition is 100% unusable; after waiting 6 seconds the user sees an error string that exposes internal implementation; the CHANGELOG claim that "desktop supports recognition" does not hold at all.

---

### B-2 [blocker] In the English UI the recognized song titles/artist names get translated into English — the same-root vulnerability as 1.3.8 B-1 recurs on the toast path

**Exact location**

| File | Line | Role |
|---|---|---|
| `app/js/app.js` | `:5729` | `toast('识别到', first.title + ' · ' + first.artist, 'check')` ← remote song title/artist enters the toast |
| `app/js/app.js` | `:9298-9300` | `toast()` inserts with `el.innerHTML = \`<div class="ti"><b>..</b><p>${esc(desc)}</p></div>\`` → produces a childList mutation |
| `app/js/i18n.js` | `:78-90` | `SKIP_SEL` does **not** include the `#toasts` / `.toast` container |
| `app/js/lang/en.js` | `:62`, `:96` | `"全部":"All"`, `"深":"Dark"`, and hundreds of other short-word entries |

**Reproduction steps (measured by the team lead with jsdom locally, already working)**

```js
// /tmp/verify_140_toast.cjs：加载真实 i18n.js + en.js + index.html
w.I18n.setLang('en', true);
const wrap = w.document.querySelector('#toasts');
const el = w.document.createElement('div');
el.className = 'toast';
el.innerHTML = '<div class="ti"><b>识别到</b><p>全部 · 深</p></div>'; // 复刻 toast() 的插入方式
wrap.appendChild(el);
// 250ms 后读 DOM
```

**Measured output**

```
toast <b>  -> "Found"          ← 界面文案，翻译正确
toast <p>  -> "All · Dark"     ← ★ BUG：识别出的歌名/艺人被翻译
对照 #npTitle（在 SKIP_SEL）-> "全部"  ← 正确，说明 1.3.8 B-1 的修复没覆盖 toast 通路
```

**Mechanism**

1.3.8's B-1/B-1a fixed `i18n.js:533-550` (adding `inSkip` to text nodes in `walk()`) and added `#npTitle`/`#npArtist`/`#dockTitle`/`#dockArtist` to `SKIP_SEL`. But the recognition success prompt goes through a **brand-new data path**: the `innerHTML` of `toast()` → `#toasts` → i18n's childList observer → `walk()` → text node translation. Because `#toasts` / `.toast` is not in `SKIP_SEL`, `inSkip()` finds no "remote data container" ancestor on this path, so it translates as usual.

When the recognition result happens to be a short dictionary word (song titles `"全部"`, `"深"`, `"自动"`, `"浅"`, `"下载"`, `"未知"`, `"无损"` — en.js has hundreds of such entries of ≤4 characters), the song title the user sees is not the song actually recognized. This is the same root cause as 1.3.8 B-1 (the data container was never added to SKIP_SEL); only the container changed.

**Suggested fix** (measured to work)

Add the toast's **data segment** selector to `SKIP_SEL` in `app/js/i18n.js:78-90` (note that the toast title `"识别到"` is UI copy and should be translated; only the desc segment is remote data, so do not skip the whole container):

```js
'#toasts .ti p',   // toast 正文段：可能装识别出的歌名/艺人/错误原文
```

A more robust approach is to add `data-i18n-skip` to the desc `<p>` inside `toast()` (`SKIP_SEL:89` already contains that attribute selector):

```js
// app/js/app.js:9299
${desc ? `<p data-i18n-skip>${esc(desc)}</p>` : ''}
```

Also add a regression to `tests/i18n.test.js`: in the English state, insert a dictionary short-word song title into a toast and assert that the DOM keeps it in Chinese.

**User-visible consequence**: after a successful recognition in the English UI, the top prompt reads `"Found: All · Dark"` instead of the real song title `"全部 · 深"`. This is the only song-title feedback for a successful recognition, and it misleads the user from the start.

---

### B-3 [blocker] Windows recognition "claims to fall back to the microphone, code never falls back" — after `desktopListen()` throws, `listen()` rejects directly and `getUserMedia` is never called

**Exact location**

| File | Line | Role |
|---|---|---|
| `app/js/recognize.js` | `:146-149` | `if (desktopCaptureReady()) return desktopListen();` — **returns directly, no catch, no fallback to `webListen()`** |
| `app/js/recognize.js` | `:170-180` | `desktopListen()` gets `ok:false` and throws by kind (`:177` unsupported → "this machine does not support system loopback and has no usable microphone") |
| `desktop/src-tauri/src/audio_capture.rs` | `:414-423` | Windows `capture_loopback()` is constantly `Err(Unsupported)` (the CHANGELOG admits "not yet verified on real hardware") |
| `desktop/src-tauri/src/audio_capture.rs` | `:427-445` | Windows `capture_microphone()` also returns `Unsupported`, with a comment saying "the microphone goes through the web layer" |
| `desktop/src-tauri/capabilities/*.json` | — | no microphone / audio-capture permission at all (grep 0 hits) |
| `CHANGELOG.md` | `:82-83` | claims Windows "currently explicitly returns `Unsupported` and falls back to the web-layer microphone" |

**Reproduction steps (actually run by the desktop reviewer with jsdom, already passing)**

```js
const fs=require('fs'); const w={}; w.window=w; w.console=console;
let getUserMediaCalled=0;
w.navigator={mediaDevices:{getUserMedia:async()=>{getUserMediaCalled++; throw new Error('should not be called');}}};
w.btoa=(s)=>Buffer.from(s,'binary').toString('base64'); w.atob=(s)=>Buffer.from(s,'base64').toString('binary');
w.AudioContext=function(){throw new Error('不应走到网页采集');};
w.setTimeout=setTimeout; w.clearTimeout=clearTimeout; w.Log={add(){},err(){}};
w.RippleAFP={createBuffer:()=>({})}; w.__RIPPLE_AFP_WASM_URL__='blob:x';
w.RippleNative={platform:'desktop', captureAudio:async()=>({ok:false,kind:'unsupported',detail:'Windows 环回未实现'})};
new Function('window','globalThis', fs.readFileSync('app/js/recognize.js','utf8'))(w,w);
(async()=>{ await w.Recognize.listen().catch(e=>console.log('listen 抛错:',e.message));
  console.log('getUserMedia 调用次数 =',getUserMediaCalled); })();
```

**Measured output**

```
available() = true
desktopCaptureReady() = true
listen 抛错: 这台机器不支持系统环回，且没有可用麦克风
getUserMedia 调用次数 = 0     <<< 回退未发生，BUG 复现
```

**Mechanism**

On the Rust side, `capture()`'s "loopback failed → try the microphone" only covers microphones Rust itself can provide; on Windows `capture_microphone()` deliberately returns Unsupported (the comment says the microphone should go through the web layer `getUserMedia`), so the second-level fallback responsibility is pushed to the frontend. But the frontend `listen()`, when `desktopCaptureReady()` is true, **returns `desktopListen()` directly**, excluding `webListen()` from desktop entirely — the two-level fallback breaks at the handoff: Rust says "go to the web layer", the frontend says "desktop only goes through Rust". Worse, capabilities configure no microphone permission, so even if the fallback were added, Windows' web-layer `getUserMedia` would reject (three-level miss).

**Suggested fix**

Add an explicit fallback at `app/js/recognize.js:146-150`, and use the structured `kind` rather than the error string as the criterion:

```js
async function listen() {
  if (!available()) throw new Error('听歌识曲在当前环境不可用');
  if (desktopCaptureReady()) {
    try { return await desktopListen(); }
    catch (e) {
      /* 只有「平台不支持/缺工具」才回退；「没在放歌/采到静音」是业务结果，不重试成麦克风噪音 */
      if ((e.kind === 'unsupported' || e.kind === 'tool-missing') && inputReady()) return webListen();
      throw e;
    }
  }
  return webListen();
}
```

Also add microphone permission to the Tauri capabilities + WebView permission request handling so that `getUserMedia` on the Windows web layer really works; and fix the comments at `CHANGELOG:82-83` and `recognize.js:129-145` accordingly. Add a jsdom regression: simulate `captureAudio()` returning unsupported + `getUserMedia` available, and assert that `getUserMedia` is called.

**User-visible consequence**: a Windows user clicks recognition and gets "this machine does not support system loopback and has no usable microphone" — yet WebView2 clearly has a microphone; a feature that should work is blocked by one wrong message.

---

## 2. High (9 items)

### H-1 [high] Both reasons for the `LOCAL_ONLY` `audio_match` exemption are stale, so `checker` degraded from "checking" to "blind", which directly let B-1 survive to release

- **Location**: `scripts/check-manifest-consistency.js:352-363` (exemption definition), `:373-377` (`isExemptLocalOnly()` only validates that the reason is non-empty), `:409`, `:428` (the two `continue`s for A/B); `app/js/netease.js:841` (the table still says "only the Node copy exists"); `NeteaseClient.java:594` (Java already implements it); `desktop/bridge.js:341` (desktop already has `captureAudio`); `netease.js:871` (native is allowed too).
- **Reproduction**: `grep -n 'case "audio_match"' android/.../NeteaseClient.java` (present → reason ① is wrong); `grep -n 'captureAudio' desktop/bridge.js` (present → reason ② is wrong); `sed -n '871p' app/js/netease.js` (native is allowed too → reason ③ is wrong); the exemption's four reasons are overturned by the code one by one, yet the checker stays all green.
- **Mechanism**: the exemption reasons were written for "the first-version architecture"; later Java `audioMatch()` was added, then desktop Rust `audio_capture`, and whoever wrote the reasons never synced them; `isExemptLocalOnly()` only checks "the reason is non-empty", not "whether the reason still holds" — exactly the hole left by 1.3.8 M-18 "fixed reason-less exemptions but not wrong-reason exemptions", recurring.
- **Recommendation**: delete/rewrite the exemption per the B-1 recommendation; give every `LOCAL_ONLY` reason a machine-verifiable anchor (e.g. `assert: '!JavaHasCmd:audio_match'`) so that a reason inconsistent with the code goes red; fix the table at `netease.js:841` and the checker comments accordingly.
- **Consequence**: CI all green provides false confidence, and B-1 goes straight into the release.

### H-2 [high] After a successful recognition the toast copy "please bring the music close to the microphone" is wrong on desktop and guides users into a pointless action

- **Location**: `app/js/app.js:5713` (`toast('正在聆听…', '请让音乐靠近麦克风', 'bell')`; note `:5712` is `btn.disabled = true`) ↔ `recognize.js:162-166` (desktop goes through Rust loopback, unrelated to the microphone) ↔ `app.js:5760` (on failure it says "play a song first, or play the sound towards the microphone").
- **Reproduction**: on desktop (Linux, loopback available) click recognition; the subtitle says "please bring the music close to the microphone"; the user puts a phone near the computer microphone, while Rust captures the pulse monitor source, so the action is unrelated to the capture source, and mixing in ambient sound actually lowers recognition accuracy.
- **Mechanism**: this copy was written for the Android/web microphone path; 1.4.0 added another capture path for desktop, but the entry toast is one line shared by all three platforms with no per-platform branch — structurally the same as 1.3.8 H-8 "one piece of UI, two languages in two places".
- **Recommendation**: branch `app.js:5713` on `window.Recognize.desktopCaptureReady()`, and on desktop use "capturing system audio… please make sure music is playing".
- **Consequence**: the user follows the wrong hint, loopback capture gets no valid signal, and on failure the user does not know they "need to press play".

### H-3 [high] The i18n coverage test's sampling list misses the new `recognize.js`, so 3 new error messages leak Chinese in the English UI

- **Location**: `tests/i18n.test.js:193-194` (`FRONTEND_FILES` is a hand-written list: app/store/player/netease/log/perf/qrcode/lrc, **not including recognize.js**); `app/js/recognize.js:321` (`'采集到的音频为空'`), `:358` (`'指纹引擎初始化超时'`), `:168` (`'无法采集系统音频（'+detail+'）'`) → the first two have zero hits in en.js (measured `grep -c` = 0), and the third cannot be scanned at all because of the dynamic parentheses; `app.js:5764` splices msg verbatim into an English toast.
- **Reproduction**: temporarily delete one recognition entry from en.js and run `node --test tests/i18n.test.js` — still all green (because the sampling list does not include `recognize.js`); or trigger an engine-init timeout in the English UI and see `"没有采集到音频：指纹引擎初始化超时"`.
- **Mechanism**: the 1.3.8 M-19 "hand-written list" chronic defect recurs — the sampling range is a static list, so new frontend files are automatically blind. The `en.js:16-47` comment claims "the i18n test scans Chinese literals in JS and goes red if any are missing", but that does not hold for `recognize.js`.
- **Recommendation**: change `tests/i18n.test.js:193-194` to auto-discover by scanning the `app/js/*.js` directory (reusing the Java directory-scan meta-test idea) + add a meta-test asserting the list covers all files; add the 3 entries to `en.js` (`"采集到的音频为空"`, `"指纹引擎初始化超时"`, `"无法采集系统音频"`); turn the dynamic Chinese string at `:168` into a fixed template with `detail` going to the log separately.
- **Consequence**: English users see mixed Chinese-English errors across every recognition failure branch.

### H-4 [high] Real translation drift across the three platforms: the same Chinese word is A in the frontend and B in native, with no consistency test

- **Location**: `app/js/lang/en.js:224` `"下一首"` = "Next track" / `:228` `"上一首"` = "Previous track" / `:142` `"播放"` = "Playback"; while `LyricOverlay.java:1100,1103`, `PlaybackService.java:826,830,833` translate them as "Next" / "Previous" / "Play" respectively.
- **Reproduction**: compare `sed -n '142p;224p;228p' app/js/lang/en.js` with `grep -rn 'L10n.t("下一首"' android/app/src/main/java/` word by word; all three differ.
- **Mechanism**: the three platforms' i18n share no dictionary — the frontend is the en.js key-value table, native Java is `L10n.t(zh,en)` inline pairs scattered across 31 places, and Rust is a few `i18n::t(zh,en)` calls; there is no cross-platform consistency test.
- **Recommendation**: build a single-source-of-truth glossary shared/generated across all three platforms; add a cross-platform entry consistency test asserting that high-frequency words translate identically on all three.
- **Consequence**: inside the same app the lyric overlay shows "Next" while the playback page shows "Next track", which feels disjointed to English users.

### H-5 [high] The Android microphone authorization handshake has two gaps: "calling the Activity API from another thread" and "Activity recreation loses the request"

- **Location**: `MainActivity.java:63-67` (a comment admits the callback may be on another thread), `:635-637` (calls `requestPermissions` directly on that thread), `:163-175` (`onRequestPermissionsResult` neither grants nor denies when it cannot obtain `pendingMicRequest`, `:165`); the frontend's only fallback is `recognize.js:307` (reports "microphone may not be authorized" after 30 seconds).
- **Reproduction**: on weak ROMs `onPermissionRequest` is called back from a WebView-internal thread → `requestPermissions()` is called off the main thread; or rotating the screen while the permission dialog is up → the new Activity instance has `pendingMicRequest` null → the callback neither grants nor denies → the `getUserMedia` Promise hangs for 30 seconds.
- **Recommendation**: use `mainHandler.post(() -> requestPermissions(...))` to guarantee the main thread; when Activity recreation loses the request, actively `web.reload()` or notify the frontend to reset its state, avoiding the 30-second false hang; or store the `PermissionRequest` in a static singleton and re-deliver it in `onResume`.
- **Consequence**: on weak ROMs clicking recognition may do nothing or crash; after rotation the spinner runs for 30 seconds before an error, even though the user clearly tapped allow.

### H-6 [high] `audio_capture.rs::run_capture()` leaves an orphan child process on timeout — when pactl hangs, the thread and pipe leak permanently, one per recognition

- **Location**: `desktop/src-tauri/src/audio_capture.rs:471-496`: `rx.recv_timeout(timeout)` only returns Err on timeout, **without kill/wait on the child process**; `child` is moved into the `std::thread::spawn` closure so the main thread cannot obtain a handle, and the closure is stuck in `read_to_string`. Compare `:307-308` in the same file, where `record_parec()` has `let _ = child.kill(); let status = child.wait();`.
- **Reproduction**: on Linux replace `pactl` in PATH with `sleep 999`, click recognition → a timeout is returned after 5 seconds, but the `sleep 999` child process and the reader thread are still there; repeat 10 times → `ps aux | grep sleep` counts 10 orphans.
- **Recommendation**: put `child` in an `Arc<Mutex<Child>>` and explicitly `kill()` + `wait()` on the timeout branch; add a `#[cfg(test)]` test with `sh -c 'sleep 30'` verifying the process is reaped after timeout.
- **Consequence**: repeated recognition under abnormal pulse environments accumulates zombie processes, and recognition becomes completely unusable once resources are exhausted; child processes may also survive app exit (a privacy hazard where recording continues after the app is closed).

### H-7 [high] The error-classification regex is too broad and swallows the real cause; the structured kind is turned into a Chinese string in `desktopListen()` and lost

- **Location**: `app.js:5756-5767` (the catch branch matches msg with regexes like `/采集|音频|麦克风/i`); `recognize.js:170-180` (turns Rust's structured `unsupported|tool-missing|no-data|timeout` into Chinese strings before throwing).
- **Reproduction**: B-1's "unknown command: audio_match" matches no regex → falls to else → the user sees an internal string; conversely, if the upstream returns `"音频接口异常"` containing `"音频"` → it is classified as "no audio captured", misleading the user into adjusting the microphone.
- **Recommendation**: when `desktopListen()` throws, attach `e.kind = kind`; have the `app.js` catch branch on `e.kind` / `e.code` instead of regex-matching the error message text.
- **Consequence**: the error prompt points users in the wrong troubleshooting direction and exposes internal implementation.

### H-8 [high] `App.contextAt = 0` is dead code, and the queue-position semantics after recognition are inconsistent with the rest of the codebase

- **Location**: `app/js/app.js:5738` (the only `contextAt` reference in the whole project, assignment only, zero reads); the actual playback position is computed by `list.findIndex()` inside `playTrack()` (`:2157`).
- **Reproduction**: `grep -rn "contextAt" app/js/*.js` returns only one place, `app.js:5738`.
- **Recommendation**: delete `app.js:5738`; if "start from candidate number N" is genuinely needed, support a `startIndex` parameter explicitly in `playTrack`.
- **Consequence**: no directly visible consequence today, but it is a maintenance trap — a later maintainer adding logic based on it will find "changed it and nothing happens".

### H-9 [high] The 30-second fallback timer is not cleaned up after the Promise settles, and the closure holds the obsolete audio chunks for 30 seconds

- **Location**: `app/js/recognize.js:291` (the capture-cap timer, cleared at `:297-299` on success), `:307` (the 30-second fallback timer, with **no clearTimeout after a successful resolve and the handle not saved**), `:335-341` (`finally` does not touch these two timers).
- **Reproduction**: on the normal success path `timer` is cleared once collected reaches 48000, but the 30-second timer is still in the event queue; 30 seconds later, in the callback, `collected===0` is false and the reject is silently dropped, but the closure holds `chunks` (about 192KB) until it is reclaimed 30 seconds later. Repeated recognitions/retries hang multiple obsolete audio chunks at the same time.
- **Recommendation**: store the 30-second timer in a `guard30` variable and `clearTimeout` it uniformly on the success path and in `finally`.
- **Consequence**: not directly perceptible to users; on low-end Android WebViews, repeated recognition causes short-term memory redundancy and amplifies GC pressure.

---

## 3. Medium (12 items)

### M-1 [medium] NeteaseClient.audioMatch() reads the response body with no total byte cap
`readBody()` at `NeteaseClient.java:350-362` has no cumulative length check and is reused by `audioMatch()` at `:341`; the entry validates a 64KB request-body cap (`:263-266`) but the exit has no cap, which is inconsistent with `MAX_UPSTREAM_BODY` in server.js. A malicious/abnormal upstream can make the app OOM and interrupt the music being played. **Recommendation**: accumulate bytes in the loop and throw IOException above a threshold (e.g. 2MB).

### M-2 [medium] Dynamic error strings show Chinese in the English UI
The Chinese throw strings at `recognize.js:168` (`'无法采集系统音频（'+e.message+'）'`), `:209`, `:329` are spliced verbatim into the English toast by `app.js:5764`; i18n only does whole-string key matching, so dynamic strings never hit. **Recommendation**: switch to "fixed template + parameters" with the template in the dictionary; write detail only to the log. (Same root as H-3, but this item emphasizes the specific mechanics of dynamic concatenation.)

### M-3 [medium] UpdateChecker.download() does not explicitly validate the URL scheme (inherited from 1.3.8 M-11, not fixed)
`UpdateChecker.java:265-266` only validates the HTTP status code, with no explicit `https` check; passing `file://` forces a cast to `HttpURLConnection` that throws ClassCastException, which is swallowed, so the user only sees "download failed". Today `cleartextTrafficPermitted=false` blocks the input, which is implicit defense. **Recommendation**: `if (!"https".equalsIgnoreCase(u.getProtocol())) throw ...`.

### M-4 [medium] Historical log fragments persist forever after the 1.4.0 upgrade (1.3.8 B-3 only fixed the write side)
`downloadPoolOf()` at `CrashLog.java:656-660` only recognizes the `Ripple-crash-`/`Ripple-err-` prefixes and puts everything else in POOL_NONE; `pruneDownloadFiles()` from `:674` only cleans those two pools. Measured on a real device's `/sdcard/Download`: 32 `Ripple-log*`, 32 `Ripple-trace*`, 30 `Ripple-exit-info*`, 101 `Ripple-crash*`. B-3's fix (`PublicFile.java:88-113`) solved "no new files from now on", but the old fragments match no cleanup pool, and the path shown by `LogBridge.path()` (`:144-146`) may not be the file holding the latest content. **Recommendation**: add bulk cleanup of the historical fragment pools (keep the newest one) or do a one-time migration during the upgrade.

### M-5 [medium] Song recognition has zero end-to-end test coverage, and the checker only checks file names, not behavior
Across all of `tests/`, only `server-security.test.js:453-500` tests the `assertAudioMatchPath` path constant; `recognize.js` (381 lines) / `afp.js` (1512 lines) / the `audioMatch` request body / the failure-copy branches have zero coverage. `node --test tests/*.test.js` is 260/260 all green yet desktop recognition fails 100% — this is precisely why B-1 survived. **Recommendation**: add `tests/recognize.test.js` covering the five failure branches + server/Java parameter validation tests + a meta-test (deleting recognize.js must turn it red).

### M-6 [medium] Root docs not updated for 1.4.0 (permissions/features/log promises)
The feature list at `README.md:1-60` has no "song recognition"; the permission section at `SECURITY.md:82-90` only mentions the floating window, with no `RECORD_AUDIO`/`MODIFY_AUDIO_SETTINGS` (already added at `AndroidManifest.xml:17/23`); `SECURITY.md:13` still says logs are in `Download/Ripple-log.txt`, which does not match the fragment reality in M-4. **Recommendation**: add the feature and permission descriptions, noting that the microphone is requested only during recognition and stopped after 6 seconds.

### M-7 [medium] On desktop "loopback succeeded but silent" does not fall back to the microphone, losing the ability to recognize external sound sources
In `audio_capture.rs:138-158`, `capture()` returns `Ok(c)` (`silent=true`) directly when the loopback is silent, without falling back to the microphone; but the module header at `:26-27` itself says "the microphone is more suitable when recognizing external sound sources". When the user plays sound from a phone and the computer plays no music (the most typical recognition scenario), it directly reports "no audio is currently playing" and never uses the microphone that could capture the sound. **Recommendation**: also treat `Ok(c) if c.silent` as a fallback condition, or return it as a separate kind and let the user choose in the toast.

### M-8 [medium] `server.js`'s `audio_match` validation only blocks character sets, not duration or the actual sample length of rawdata
`server.js:1113`, `:1120-1124` only check that rawdata is non-empty/≤64KB/valid base64 characters; `dur=clampInt(p.duration,1,15,6)` at `:1126` is far wider than the 6 the upstream actually accepts; the sessionId regex `[0-9a-fA-F-]{8,64}` at `:1132` allows an 8-character string made entirely of `-`. The frontend `recognize.js:22-26` lists "duration must match the actual number of sampled seconds" as a measured hard rule, but the server does no cross-validation; when the parameters do not match, the upstream returns `noMatchReason:10` → the user gets the misleading "did not catch that clearly, try again". **Recommendation**: validate `duration===6` strictly; use a standard UUID regex for sessionId.

### M-9 [medium] `desktop/dist/` local artifacts lag the source by two versions (harmless but misleading)
`desktop/dist/js/version.js` is still 1.3.8/code 138 (source is 1.4.0/140), with no `recognize.js`, no `vendor/`, and no `captureAudio` in `bridge.js`; `frontendDist` at `tauri.conf.json:7` points at it and `.gitignore:64` ignores it. It has been verified that CI's `desktop-build.yml:154/253` runs `build-frontend.sh` (`:22 rm -rf` + `:27 cp -r app/*`) before packaging, rebuilding a complete dist that **does not go into the release package**; but running `cargo tauri build` directly on a local machine will produce an old package. **Recommendation**: hook `bash build-frontend.sh` into `beforeBuildCommand` in `tauri.conf.json` to make the implicit dependency explicit.

### M-10 [medium] Two real-browser tests and 8 jsdom tests can be silently skipped, and CI only warns
A guardrail gap of the same kind as 1.3.8 H-16 recurs in the new tests; CI does not treat skips as failures, so key assertions for a new feature can be skipped wholesale while everything stays green. **Recommendation**: add a threshold assertion on the skip count in CI (fail if >0), at the same level as the i18n meta-test.

### M-11 [medium] Doc number drift (inherited from 1.3.8)
`recognize.js` is actually 381 lines vs `CHANGELOG.md` saying 232 / `docs/交接文档.md` saying 245; `README.md:262` says "Java shell (12 classes)" but there are actually 17; `desktop/README.md:10` still says "released with 1.3.4". **Recommendation**: sync the numbers, and upgrade the class-count check from a CI warning to a hard checker assertion.

### M-12 [medium] The `AUDIO_MATCH_PATH` constant is defined in two places with no machine check
`server-security.js:46-49` (the `AUDIO_MATCH_PATH` constant) and `server.js:865` (URL construction) stay consistent via the exported `sec.AUDIO_MATCH_PATH`; the current state is OK, but there is no checker asserting "server.js must not contain the `'/api/music/audio/match'` literal again". **Recommendation**: add one grep prohibition in `check-manifest-consistency.js`.

---

## 4. Low (6 items)

- **L-1 [low] Comments contradict the implementation (multiple places)**: `netease.js:866-869` says "the desktop button is already hidden", `recognize.js:38-40` says "not available on desktop, the button does not appear", `recognize.js:129-145` says "loopback first, microphone fallback" — all three were overturned by the 1.4.0 implementation (see B-1/B-3). **Recommendation**: revise them uniformly with the code as the source of truth, or write the "desktop capability matrix" as a single-source-of-truth constant referenced by both comments and code.
- **L-2 [low] When the lyric window fails to be created, `bridge.js:234` still only does `console.warn`, with no user-visible toast (inherited from 1.3.8 B-2)**: 1.3.9 added the `lyric-window-error` event channel (`bridge.js:483` ↔ `main.rs:1288`), so the user-visible consequence is gone, but the old failure branch is not wired to the same toast helper, and future paths that forget to emit will go back to "clicked and nothing happens". **Recommendation**: also call the toast helper in the failure branch at `bridge.js:234`.
- **L-3 [low] `PS_SCRIPT` at `audio_capture.rs:397-409` is a dead constant**: `let _ = PS_SCRIPT;` at `:420` consumes it, the "PowerShell WasapiLoopbackCapture" the comment claims was never executed, and Windows goes straight to `:421 Err(Unsupported)`. **Recommendation**: delete the dead constant and the misleading comment, or implement it as the comment describes.
- **L-4 [low] README's "Java shell (12 classes)" does not match the actual 17 (inherited from 1.3.8, not fixed)**: `README.md:262`; CI `.github/workflows/build.yml:163-176` only emits a warning.
- **L-5 [low] `SYNC_TARGETS` is still a dead declaration (inherited from 1.3.8 M-16, not fixed)**: `android/sync-version.sh:46-56` defines the array but `grep -c` = 1 (definition only, no iteration); the actual writes go through 8 hard-coded branches. **Recommendation**: actually iterate over the array, or delete it and add a meta-test in the checker.
- **L-6 [low] The `MODIFY_AUDIO_SETTINGS` permission declaration itself admits "it runs without it"**: `AndroidManifest.xml:23`, and the comment (`:19-21`) says "measured: it runs without it, but including it avoids NotReadableError on some ROMs"; back in 1.3.8 three permissions were removed on the grounds of "this only expands the permission list", which is an inconsistent standard. **Recommendation**: verify on a real device whether it is required; delete it if not, and if required, put the evidence into the permission list in SECURITY.md.

---

## 5. Items re-checked as "not a problem" (to avoid re-investigating next time)

| Item | Conclusion | Evidence |
|---|---|---|
| 1.3.8 B-1/B-1a (i18n translating song titles) | ✅ truly fixed | `i18n.js:535-550` text nodes now have `inSkip`; `#dockTitle/#dockArtist` added to SKIP_SEL (`:82`); the team lead's jsdom measurement in the English state shows `#npTitle`/song title/dock all stay Chinese while ordinary elements still translate to All. **But the toast path recurs, see B-2** |
| 1.3.8 B-3 log-fragment write side | ✅ truly fixed | `PublicFile.java:88-113` reuses when owner is null; the historical backlog is not cleaned, see M-4 |
| 1.3.8 B-4 / H-12 version-criteria copy | ✅ truly fixed | all 5 version places are consistent (140/1.4.0); both workflows use `node scripts/version-facts.js --assert`; `sync-version.sh:352-365` hard-fails; the team lead measured the checker all green |
| 1.3.8 H-1 perf event dispatch target | ✅ truly fixed | `perf.js:119` now dispatches on `document`, and `app.js:6645` listens on document |
| 1.3.8 H-2 SW partial install | ✅ truly fixed | `sw.js:46` adds one by one + handles partial failure |
| 1.3.8 H-5 progress mini-key overwriting the archive | ✅ truly fixed | `store.js:534-543` lastTrackId is not overwritten there |
| 1.3.8 H-6 `mapSongs` neId truthiness check | ✅ truly fixed | the criterion is now `!== undefined/null/''`, so `id:0` is no longer lost |
| 1.3.8 H-9 `core:default` permission too broad | ✅ truly fixed | capabilities all changed to explicit `core:event:*`/`core:window:*`, grep zero hits |
| 1.3.8 H-10/H-11 server CORS / security headers | ✅ truly fixed | `server.js:1220-1231` Origin echo + Vary; static assets have nosniff / no-referrer / SAMEORIGIN (measured with real HTTP requests) |
| 1.3.8 H-13/H-14/H-15/H-16 build CI | ✅ truly fixed | desktop CI adds main, build-apk switched to `xargs -0`, the two build paths aligned, CI installs Chrome and skips fail explicitly |
| 1.3.8 M-14/M-15 Activity recycle stops playback | ✅ truly fixed | `MainActivity.java:1643-1672` userExiting criterion; `PlaybackService.java:144-148` does not self-kill while playing |
| `Arc<Mutex<Client>>` serialization (memory 0d4fea80) | ✅ fixed | `main.rs:56` is `Mutex<Option<Client>>`, `:415-424` explicitly says "there is no lock here anymore" |
| `want_reset` always true (1.3.8 H-3) | ✅ truly fixed | `main.rs:949` extracts `want_reset_pos()` with a three-condition test |
| Rust `search` fallback criterion missing `code!=200` (1.3.8 H-4) | ✅ truly fixed | `netease.rs:496-517` both the comment and implementation include `code==200` |
| `audio_match`'s `code:200` validation | ✅ not a false kill | the real endpoint `POST interface.music.163.com/api/music/audio/match` returns `code:200`, and the `_callOnce` validation passes |
| `crypto.randomUUID` fallback sessionId | ✅ matches | `netease.js:919-925` generates hex+hyphens, accepted by the server regex (server.js:1132) |
| Rust audio_capture PCM length contract | ✅ correct | `audio_capture.rs:352-355` truncate+resize guarantees 96000 bytes; measured with node: 96000→128000 base64→round trip 96000, so the hard read at `recognize.js:190-202` is safe |
| The `audio_capture` command is async | ✅ correct | `main.rs:746` has `#[tauri::command(async)]`; the upstream tauri-macros source confirms the main thread is not frozen, so the CHANGELOG is accurate |
| Whether the stale `desktop/dist` artifacts enter the release package | ✅ they do not | CI runs `build-frontend.sh` to rebuild before packaging (see M-9) |
| `app/` ↔ `android assets/www/` artifact drift | ✅ no drift | md5 of the 13 shared files matches one by one; `build-apk.sh:65-67` does rm -rf + cp -r on every sync |
| Recognition button re-entrancy guard | ✅ correct | the busy + disabled + loading at `app.js:5707-5713`, `5771-5774` swallows repeated clicks within 6 seconds |
| Exported components / FileProvider | ✅ no problem | `PlaybackService`/`ApkProvider` are both `exported=false`; the update install uses `content://` + FLAG_GRANT_READ_URI_PERMISSION |

---

## 6. Suggested fix priority

| Priority | Items | Reason |
|---|---|---|
| P0 (blocks the 1.4.0 release) | B-1, B-2, B-3, H-1 | the core desktop recognition path fails 100%, the English UI mistranslates recognition results, the CHANGELOG claim is the exact opposite of reality, and the guardrail that could have caught it was skipped by a stale exemption |
| P1 (must fix before release) | H-2, H-3, H-5, H-6, H-7 | users misled by wrong copy, Chinese leaking into the English UI, microphone permission falsely hanging on weak ROMs, orphan-process privacy hazard |
| P2 (next version) | H-4, H-8, H-9, M-1~M-12 | translation consistency, dead-code cleanup, test coverage, doc and artifact governance |
| P3 (technical debt) | L-1~L-6 | comment sync, inherited doc problems, permission surface reduction |

> **One sentence for the maintainer**: the problem with 1.4.0 is not the implementation quality of the "song recognition" feature itself (capture, fingerprinting and proxy forwarding were all measured), but that **capability claims are scattered across four places and nobody cross-checks whether they agree**. When fixing B-1, the H-1 exemption must be changed along with it; otherwise next time there will again be a new command "only half implemented" across the three platforms while CI stays all green.

---

## 7. Reviewers and evidence notes

- **Reviewers**: 4 independent-context reviewers in parallel (frontend / desktop + server / Android + build CI / tests + guardrails + docs); their detailed reports are stored in `.dsh/review_frontend_140.md`, `.dsh/review_desktop_server_140.md`, `.dsh/review_android_build_140.md`, `.dsh/review_tests_docs_140.md` for item-by-item traceability.
- **Locally measured list**: jsdom running `i18n.js` + `en.js` + `index.html` to verify B-2 and the B-1 fixed state; jsdom simulating `captureAudio()` returning unsupported to verify the missing B-3 fallback; `node --test tests/*.test.js` 260/260 all green; `node scripts/check-manifest-consistency.js` all green; md5 comparison of the three frontend artifacts; zero hits for `audio_match` in the Rust command table; the LOCAL_ONLY exemption block and the count of the two `continue`s; fragment counts of the logs in `/sdcard/Download` on a real device.
- **Not verified**: the Java layer (no JDK/SDK), the Rust layer (cargo version too old), Windows behavior (this machine runs Linux) — all are source-level analysis, and any conclusion involving framework/upstream library behavior was verified by reading source, never guessed.
- **The repository was not modified by this round of review**: all verification scripts are in `/tmp`, and the review reports were only written to `.dsh/` and `docs/code_review_record/`; the changes in `git status` all pre-date the review.
