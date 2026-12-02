# Ripple Code Review Report · 1.3.0

- **Review target**: `repository root` (git HEAD `4ef66f3`, `main` before the tag; `version.json` = 1.3.0 / 130; 101 Git-tracked files)
- **Review time**: 2026-11-22
- **Comparison baseline**: the three full review rounds 1.1.0 / 1.2.1 / 1.2.2 (`docs/code_review_record/`) and their remediation; everything claimed by CHANGELOG 1.2.3 (71 remediation items) and 1.3.0 (desktop app + layout/capability fixes)
- **Review scope** (the biggest change versus previous rounds: **the complete Tauri 2 desktop app is in scope for the first time**)

| Module | Files | Lines |
|---|---|---|
| Frontend main logic | `app/js/app.js` (7034), `player.js` (937), `store.js` (657), `netease.js` (665), `qrcode.js` (522, new in 1.3.0), `lrc.js` (97), `log.js` (130), `perf.js` (188), `sw.js` (111) | 10 341 |
| Frontend skeleton/styles | `app/index.html` (841), `base.css` (1629), `responsive.css` (687), `layouts.css` (289), `components.css` (210), `manifest.webmanifest` | 3 656 |
| Local server | `server.js` (1148), `server-security.js` (231), `tests/` (724) | 2 103 |
| Native shell | `android/` 11 Java files (5307), `AndroidManifest.xml`, resources, gradle | 5 307 |
| **Desktop app (new)** | `desktop/bridge.js` (287), `src-tauri/src/{main,lib,netease,weapi}.rs` (964), `build-frontend.sh` (88), `tauri.conf.json`, `capabilities/`, `desktop/README.md` (363) | 1 702 |
| Build / CI / docs | two workflows (803), `build-apk.sh`, `sync-version.sh`, gradle config, README / CHANGELOG / SECURITY / CONTRIBUTING × 5 each in Chinese and English | — |

- **Review method**: 8 independent contexts deep-read one module each → the team lead **went back to the source and re-checked every high/blocker item item by item** (items marked "team-lead re-check" in this report were verified twice; disproved/downgraded items are listed separately in section 9).
  - **Static**: line-by-line read-through (`app.js` 7034 lines in 4 chunks, `server.js` 1148 lines in 4 chunks, Java 5307 lines divided by file); two-way cross-file call-chain verification with grep; script-based comparison of 220 static HTML ids × 202 JS references; two-way diff of CSS variable definitions/usages (59 × 66); CSS class-name diff (220 tokens); full `node --check` syntax check.
  - **Measured**: `bash tests/run.sh` (63/63 passed); `node` stubs for `window/localStorage/Audio/AudioContext/fetch` to exercise the playback/storage/network state machines; **`server.js` actually started (non-default port + isolated data-dir) plus a self-built HTTPS mock upstream** to verify stream interruption/timeout/tampered responses; **the QR encoder verified by real decoding with `zbarimg`** (new module, verified independently); **headless Chrome + CDP on 18 viewports measuring `getComputedStyle` / `getBoundingClientRect`**; contrast measured on both themes by "layer-by-layer alpha compositing + WCAG relative luminance"; breakpoint boundaries scanned at 1 px granularity (1840→1851); `sync-version.sh` / `build-frontend.sh` run for real on a `cp -a` copy under `/tmp` to verify idempotency and coverage; **GitHub API queried to check the real Release assets and where the tag points**.
  - **Not verifiable**: this machine has no JDK / Android SDK / real device, no cargo toolchain, and the Actions log body cannot be read — conclusions that depend on compilation, real-device behavior or CI runtime stdout are marked item by item as "static inference" or "not confirmed".

- **Conclusion**: **1 blocker** (QR login on all three platforms inevitably fails), **15 high**, plus several medium / low / info (deduplicated counts in section 0).
  - The 5 high items from 1.2.2 and the 71 remediation items from 1.2.3, verified item by item, are **mostly true fixes** (including the SW token cache, the `.local` tightening, the foreground-service time limit, the three-place unification of the audio-quality/playback-mode whitelists, accessibility semantics, and so on); this round found no new "fake fix".
  - But the **core new feature** of 1.3.0 (unified QR login across all three platforms) is blocked by a single whitelist check — this is the only blocker this round and also the **most valuable finding**: 4 independent review contexts each hit the same line independently.

---

## 0. Statistics and the first items to fix

### 0.1 Severity distribution

**This report expands 66 independent issues item by item** (all 1 blocker + all 18 high + 35 medium + 12 low). Info-level and pure hygiene items are summarised by group in section 3 (Other areas) and in the notes under individual items.

| Severity | Expanded item by item in this report | Raw total across the 8 sub-reports (including duplicates) |
|---|---|---|
| **blocker** | **1** | 2 (the same issue reported independently by 4 sections → 1 after deduplication) |
| **high** | **18** | 25 |
| medium | 35 | 56 |
| low | 12 | 40 |
| info | (summarised by group) | 22 |
| **Total** | **66** | **150** |

> **Wording note**: the 8 sub-reports count independently per module, 150 items in total (including 2 independent findings by the team lead and 13 added by the core-layer second review); the same issue is often reported once by several modules from different angles (the 803 QR code reported independently by 4 sections, the `pending` leak by 2 sections, proguard by 2 sections, the Cargo version by 2 sections, `mkdir` by 2 sections). **The deduplicated independent issues are given item by item, 66 in this report** (the rest are info-level and pure hygiene items, summarised by group). The reason: high items, and the medium/low items whose impact users can perceive, are only actionable with **measured evidence and reproduction steps**, while merging info/pure-hygiene items makes the report easier to read.

> ID scheme: **G** = cross-layer contract / team-lead independent finding (including `qrcode.js`, which had no dedicated reviewer) · **E** = frontend app.js / storage layer · **P** = player.js / playback chain · **N** = netease.js / network layer · **S** = server.js / local server · **CORE** = store / netease / sw core layer · **J**/**AND** = Android native · **D**/**DES** = desktop app (Tauri / bridge / Rust) · **U** = HTML / CSS / docs / build · **BLD** = build / CI / docs.

### 0.2 If only 10 items are fixed (ranked by benefit / cost)

1. **G-01 [blocker]** The other whitelist outside `ENUMS`: `netease.js:256`'s `codeOk` is missing `803` — **a one-line fix that directly decides whether the core feature of 1.3.0 works at all** (independently confirmed by 4 reviewers)
2. **G-02 [high]** `qrcode.js` does not write the complete version information block for versions 7–10 (the 12 BCH bits are missing) — adding 12 lines completes it (only combined with G-01 does it break the login chain completely)
3. **S-01 [high]** The token rotation window is open to unauthenticated sources: bucket by IP (and fix the "6 devices coexisting" claim in SECURITY.md along the way)
4. **S-02 / S-03 [high]** Upstream stream interruption never settles (add `aborted`/`error`/`close` + a hard timeout) + logout is resurrected by in-flight requests (cookie epoch)
5. **U-01 [high]** Breakpoint gap ar ∈ [1.84, 1.85): maximizing at 1080p drops the whole screen back to the phone layout — fix it once with a width cap (do not just change the numbers)
6. **U-02 [high]** `--accent-ink` computes contrast from hue (the light theme default state is only 2.20:1)
7. **D-01 [high]** The `pending` table in `bridge.js` never `delete`s on the success path (a long-running desktop app is bound to leak)
8. **D-02 / D-03 [high]** Desktop version chain: `Cargo.toml` is stuck at 1.2.3 + the CI assertion is always true
9. **D-04 [high]** The CI release job lacks `mkdir -p release` (fetching the APK always fails and is misreported as "no APK in the Release")
10. **E-01 / E-02 [high]** Two online sections on the home page "give up permanently after one failure" / "skeleton forever" — both are "the user thinks it is stuck and there is no recovery entry"
11. **D-06 / D-07 [high]** Both desktop login paths fail: the config directory is wrong (`com.ripple.app.desktop`) + a newline in the cookie makes the header invalid → **logging in as the README says always fails**

> There is also **D-05 [high]** (the published `v1.3.0` tag points at a 1.2.3 commit), which is a **repository/release state** problem rather than a code problem; it does not take a "code fix" slot but should still be handled as soon as possible — see section 3.6.
---

## 1. Code logic and errors

### G-01 [blocker] QR login success code `803` is not in the `_callOnce` whitelist: the unified three-platform QR login in 1.3.0 is 100% unusable (measured, independently confirmed by 4 reviewers)

- **Location**: `app/js/netease.js:254-257` (the `codeOk` whitelist), `app/js/app.js:1577` (the `if (code === 803)` success branch), `app/js/app.js:1553-1560` (the polling catch treats it as a network hiccup)
- **Cause**: 1.3.0 changed login on all three platforms to QR (`login_qr_key` / `login_qr_check`), the state machine covers 800/801/802/803, and `app.js:1577` explicitly waits for `code === 803`. But **every** command first goes through `Netease.call → _callOnce`, which throws on any code outside the whitelist, and the whitelist only has `200/800/801/802` — **the success code 803 is exactly what is missing**:

```js
// app/js/netease.js:254-257
const codeNum = json.code == null ? NaN : Number(json.code);
/* 200 = 正常；800/801/802 是扫码登录的过程态（过期/待扫/待确认），都不是错误 */
const codeOk = codeNum === 200 || codeNum === 800 || codeNum === 801 || codeNum === 802;
if (!codeOk) { ... throw new Error(msg); }      // ← 803 落进这里
```

  So the `if (code === 803)` at `app.js:1577` becomes a **dead branch that can never be reached**, and control flow goes straight into catch:

```js
// app/js/app.js:1553-1560
try {
  r = await Netease.call('login_qr_check', { key: state.key });
} catch (e) {
  Log.err('LOGIN', e, 'login_qr_check');
  state.timer = setTimeout(poll, QR_POLL_MS * 2);   // ← 803 被当成抖动，继续轮询
  return;
}
const code = r && Number(r.code);
if (code === 803) { ... }   // app.js:1577：永远走不到
```

- **Reproduction (measured, two independent paths)**:

  **Path A — decision layer**: `node -e "const n=803; console.log(n===200||n===800||n===801||n===802)"` → `false`

  **Path B — full chain simulation** (measured by the team lead):

  ```
  收到 801 → 继续轮询
  收到 802 → 继续轮询
  收到 803 → 抛错: 错误码 803 → catch 当抖动继续轮询
  最终 finished = false        ← 永远登不进去
  ```

  **Path C — real `netease.js` + stubbed native bridge** (measured by a reviewer, returning `{"code":803,"message":"授权登陆成功"}`):

  ```
  mode = native  ready = true
  login_qr_key  -> {"code":200,"unikey":"abc123"}
  login_qr_check -> 抛错: 授权登陆成功        ← 期望正常返回 r.code===803
  ```

  **Real-device path**: on any platform tap "Log in to NetEase Cloud" → scan the code → confirm on the phone → the UI stays forever at "QR scanned, please tap 'Confirm login' on your phone" → after about 3 minutes `QR_TIMEOUT_MS` (180s) expires → it reports "QR code expired". Yet on the Java side `NeteaseClient.post()` calls `absorbCookies` after every response, so **`MUSIC_U` has actually been written into the cookie jar**: the account is in fact logged in, but the UI shows expired. Only after restarting the app does it show as logged in.
- **Impact**: **the core new feature of 1.3.0 (CHANGELOG "3. Desktop QR login (unified across the three platforms)") is completely unusable**, and all four platforms share this piece of frontend (Android / desktop / browser). The failure mode is "QR scanned successfully but reports QR expired", so users rescan repeatedly and end up in the confused state of "shows logged out, actually logged in" — the same class of false failure as N-01 fixed in 1.2.3 ("QR scanned successfully but reported as timeout"), except this time it is **guaranteed** rather than a weak-network window. `afterLoginSuccess()` is never triggered by it.
- **Attribution**: `git log -S codeOk` → the whitelist was introduced by 1.2.2 (`69ffb29`); `85a0315`, which added QR login in 1.3.0, did not update this line → **newly introduced this round**.
- **Recommendation**: fold 803 in, and lift the "process-state set" to the same source as the state machine so that a fifth number cannot be missed again:

```js
// app/js/netease.js —— 与 app.js 的扫码状态机同源
const QR_STATE_CODES = [800, 801, 802, 803];   // 800 过期 / 801 待扫 / 802 待确认 / 803 成功
const codeOk = codeNum === 200 || QR_STATE_CODES.includes(codeNum);
```

  At the same time tighten the catch in `app.js` — a semantic error should not be retried as a network hiccup (otherwise it spins for 180s):

```js
} catch (e) {
  Log.err('LOGIN', e, 'login_qr_check');
  if (!/超时|网络|Failed to fetch|离线|AbortError/.test(String(e.message || ''))) {
    if (hint) hint.textContent = '扫码状态查询失败：' + e.message;
    if (refresh) refresh.hidden = false;
    return;                       // 语义错误别重试
  }
  state.timer = setTimeout(poll, QR_POLL_MS * 2);
  return;
}
```

  And add a test (`tests/` currently has **no** `login_qr` case at all, which is why this slipped through).

---

### G-02 [high] `qrcode.js` does not write the complete version information block for versions 7–10: the QR code can never be scanned (measured, team-lead independent finding — new module in 1.3.0, no dedicated reviewer)

- **Location**: `app/js/qrcode.js:293-303` (`// 版本信息（版本 >= 7）`)
- **Cause**: the specification (ISO/IEC 18004 §7.10) requires a QR code with version ≥ 7 to write the **18-bit** version information = 6-bit version number + **12-bit BCH(18,6) check**, in two blocks (bottom-left + top-right) for 36 modules in total. The current implementation writes only 12 modules of the **bare version number** — no BCH encoding, and the remaining 6 bits are never written:

```js
// app/js/qrcode.js:293-303
// 版本信息（版本 >= 7）
if (ver >= 7) {
  let v = ver;
  for (let i = 0; i < 12; i++) {          // ← 只写 12 位，规范要 18 位
    const bit = (v >> i) & 1;             // ← 裸版本号，缺 12 位 BCH(18,6)
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    set(a, b, bit);
    set(b, a, bit);
  }
}
```

  The correct values (BCH generator polynomial `0x1F25`):

  | Version | Currently written (12 modules) | Specification, 18 bits |
  |---|---|---|
  | 7 | `000000000000000111` | `000111110010010100` (0x7c94) |
  | 8 | `000000000000001000` | `001000010110111100` (0x85bc) |
  | 9 | `000000000000001001` | `001001101010011001` (0x9a99) |
  | 10 | `000000000000001010` | `001010010011010011` (0xa4d3) |

  More important is the **causal chain**: `set()` also marks the module as a "function pattern" (`fn[y][x] = true`), so **the 6 unwritten positions × 2 blocks = 12 modules get treated as data area and filled with data**. In the measured version 7 matrix, only **24/36** modules of the version information block are correctly marked as function patterns; the remaining 12 are polluted by data.

  Ironically, **the format information in the same file uses the correct BCH** (the `0x537` polynomial at `qrcode.js:362`); only the version information block missed it — so the author knew about BCH, the version information branch just did not follow suit.
- **Reproduction (measured, the team lead decoded for real with `zbarimg`)**:

  1. Load `app/js/qrcode.js` with node and generate bitmaps for L/M/Q/H × versions 1–10, 40 combinations in total;
  2. Decode with `zbarimg --nodisplay -q --raw <png>` and compare with the input:

  ```
  版本 1–6  ：24/24 组全部解码正确
  版本 7–10 ：16/16 组全部解不出（decoded_len = 0）
  ```

  3. Add only the 12 BCH(18,6) bits (changing 12 lines) and run the same suite again:

  ```
  修复后：OK 40 / BAD 0      （版本 1–10 全覆盖，L/M/Q/H 全等级）
  ```

  Two comparison evidence images (same data `'b'.repeat(123)` + ECL=M, landing on version 8):

  | File | Decode result |
  |---|---|
  | `/tmp/ripple-review-1.3.0/evidence_v8_broken.png` | **empty (cannot decode)** |
  | `/tmp/ripple-review-1.3.0/evidence_v8_fixed.png` | `bbbb…` (all 123 bytes exactly correct) |

  Pixel-by-pixel comparison against an independent reference implementation (the Python `qrcode` library) as well: version 4 differs by 0 pixels; version 8 differs by 926 (concentrated in the version information block + the subsequent data misalignment).
- **Impact**: the login URL `https://music.163.com/login?codekey=<unikey>` measures 68 characters → it lands on **version 5** (within capability, scannable); but a longer unikey (64-hex or more, or if NetEase Cloud changes the format) crosses into version 7+ → the QR code **is not drawn at all yet the UI reports no error** (just an unscannable image inside `img`). Combined with G-01 this means: **the QR login path has two independent faults, and fixing only 803 can still fail because the QR code cannot be drawn**.
- **Side note**: the header comment at `app/js/qrcode.js:17` claims "and self-checks against 'known output' (see selfTest at the end of the file)", but **there is no `selfTest` anywhere in the 522 lines** (`grep -c selfTest` = 1, hitting only that comment line). CHANGELOG 1.3.0 says "structural tests, BCH checks, module count statistics all pass", yet the repository has no QR code test at all.
- **Recommendation**: add BCH(18,6) and mark all 18 bits of the version information block through `set()`:

```js
// 版本信息（版本 >= 7）：18 位 = 6 位版本号 + 12 位 BCH(18,6)，两块
if (ver >= 7) {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
  const vbits = (ver << 12) | (rem & 0xFFF);
  for (let i = 0; i < 18; i++) {           // ← 18 位，不是 12 位
    const bit = (vbits >> i) & 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    set(a, b, bit);
    set(b, a, bit);
  }
}
```

  Also add a **real decoding** test (do not settle for structural assertions — the CHANGELOG itself records the lesson of "structural tests all pass but it cannot be scanned"): feed the generated bitmap to `zbarimg` (`apt install zbar-tools` in CI) and assert a round trip matches for all versions 1–10.

---

### S-01 [high] The token rotation window is open to **unauthenticated sources**: a single device without a token can flush every other device's tokens with 6 refreshes (measured, team-lead re-check)

- **Location**: `server.js:184` (`TOKEN_KEEP_PREV = 5`), `:185` (`TOKEN_ISSUE_PER_MIN = 30`, counted per IP), `:230-238` (`issueToken` global `unshift` + `slice`), `:374-377` (rate-limit key is `ip|tok`); `server-security.js:150-169`
- **Cause**: the token table is a **single global table** (new + 5 old = 6 slots), while issuing is rate-limited **per source IP at 30/min**. Combined, this means any source that refreshes 6 times within its own quota can fill the whole table with its own tokens, and other sources' tokens are all pushed out by `slice(0, 6)`. **The issuing endpoint itself requires no token at all** — the only gate, `browserSignalOk`, merely requires the `Sec-Fetch-*` headers to be present with legal values (free to forge, see S-05).
- **Reproduction (measured, server running on 18080)**:

```bash
# 1) 合法设备正常拿令牌
LEGIT=$(curl -s --interface 127.0.0.9 -H 'Host: localhost:18080' \
  -H 'Sec-Fetch-Site: same-origin' -H 'Sec-Fetch-Mode: no-cors' \
  http://127.0.0.1:18080/ripple-token.js | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
# 2) 另一个来源连刷 6 次（不带任何令牌）
for i in 1 2 3 4 5 6; do curl -s -o /dev/null --interface 127.0.0.55 \
  -H 'Host: localhost:18080' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: no-cors' http://127.0.0.1:18080/ripple-token.js; done
# 3) 合法设备现在 401
curl -s -o /dev/null -w '%{http_code}\n' --interface 127.0.0.9 \
  -H 'Host: localhost:18080' -H 'Origin: http://localhost:18080' \
  -H "X-Ripple-Token: $LEGIT" -d '{}' http://127.0.0.1:18080/ncm/status
```

  Measured: `200` before the attack → 6 refreshes → **`401`** after the attack; the on-disk `.ripple-token` contains `6 tokens, ips: ['127.0.0.55' ×6]` — the whole table has been monopolized by a single source.
- **Impact**: ① **Availability**: any device/process on the same subnet (no login, no token needed) can make the device that is playing music return 401 in bulk, and the frontend does **not** auto-renew (it fetches a token only once at page load), so the user must manually refresh the page — an attacker can refresh on a timer, making refreshes useless too. ② **Doc drift**: `SECURITY.md:49-54` and `server.js:177-183` both say "up to about 6 'device+page' pairs can coexist with alternating refreshes", but the measured behavior is "1 unauthenticated source can monopolize all 6 slots" — the opposite meaning. ③ This is 1.2.3's S-02 **remediation not closed**: going from 3 to 6 slots only postponed "the third device pushes out the first" to "the seventh device", without handling "one source can monopolize".
- **Recommendation**: bucket the token table by source (each IP gets its own window) instead of a global table:

```js
const tokenMap = new Map();           // ip -> [{t, exp}]，新的在前
function issueToken(ip) {
  const me = normIp(ip); const now = Date.now();
  const arr = (tokenMap.get(me) || []).filter((e) => now < e.exp);
  const t = crypto.randomBytes(16).toString('hex');
  arr.unshift({ t, ip: me, exp: now + TOKEN_TTL_MS });
  tokenMap.set(me, arr.slice(0, TOKEN_KEEP_PREV + 1));   // 窗口按设备算
  saveTokenStore();
  return t;
}
```

  And cap the live tokens per single IP as well (say 2), otherwise one device with 6 tabs still pushes itself out. If the global table must stay, at least change `TOKEN_ISSUE_PER_MIN` to "at most 1 issue globally per N seconds", so 6 refresh hits need 6 windows instead of an instant. Rewrite that passage of `SECURITY.md` once fixed.

---

### S-02 [high] When the upstream stream is cut mid-response, `ncmPost` never settles: the request hangs until the client times out, with zero server logs and no reclamation (measured)

- **Location**: `server.js:484-545` (`ncmPost`), `:509-539` (only listens to `res.on('data')` / `res.on('end')`), `:541` (`req.setTimeout(18000, ...)`)
- **Cause**: `req.setTimeout` is a **socket idle** timer; if the upstream half-closes the TCP connection during the response phase (sends the headers + part of the body, then `socket.destroy()`), Node emits `'aborted'` + `'error'` on **`res`**, while the code only attached `res.on('data')` and `res.on('end')` — neither fires, so the Promise never resolves and never rejects. Measured: after 18 seconds the socket idle timer had not fired either (it only watches "no data for a long time", whereas here "the data was cut hard").
- **Reproduction (measured)**:

```bash
# mock 上游：先写 {"partial": 再 destroy socket
echo abort > /tmp/srvtest/mode
curl -s -m 45 -o /dev/null -w '[%{http_code}] rc=%{exitcode}\n' \
  -H 'Host: 127.0.0.1:18084' -H 'Origin: http://127.0.0.1:18084' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk4)" -d '{}' \
  http://127.0.0.1:18084/ncm/search
```

  Measured `[000] rc=28` — curl timed out by itself after 45 seconds; the server returned neither 502 nor 200, and the log had **not a single word**. A standalone 30-line replica of the same logic likewise did not settle for 25 seconds.
- **Impact**: ① On a weak network / upstream hiccup / NetEase Cloud edge disconnect, search, opening a playlist and resolving a playback URL all **spin until the frontend times out (20–60s)** instead of failing fast and retrying; ② every hung request keeps its closure, accumulated string and socket in memory with no reclamation path → long runtime + mobile network = slow leak of memory and fds; ③ this is the root of the missing "error code mapping": an upstream stream cut should map to 502, and right now there is not even an error.
- **Recommendation**:

```js
}, (res) => {
  let data = '';
  res.setEncoding('utf8');
  res.on('data', (c) => (data += c));
  res.on('end', () => { /* ...原逻辑... */ });
  /* 上游中途断流：'aborted'/'error' 只会在 res 上出现，且 'end' 不会再触发 */
  res.on('error', (e) => reject(e));
  res.on('aborted', () => reject(new Error('upstream aborted')));
  res.on('close', () => { if (!res.complete) reject(new Error('upstream closed early')); });
});
req.on('error', reject);
req.setTimeout(18000, () => req.destroy(new Error('timeout')));
/* 整体兜底：socket idle 覆盖不到「已收头部后断流」，再压一个硬上限 */
const guard = setTimeout(() => req.destroy(new Error('upstream timeout')), 25000);
req.on('close', () => clearTimeout(guard));
```

---

### S-03 [high] Set-Cookie is still persisted when the client has disconnected: after the user taps "Log out", in-flight requests resurrect the session, directly contradicting the code comment (measured)

- **Location**: `server.js:514-536` (unconditional cookie write inside `res.on('end')`), `:962` (the `closed` flag), `:988` / `:999` (checks `closed` **only when writing the response**), `:594-595` (`logout` clears `cookieJar` and writes to disk)
- **Cause**: the comment at `server.js:987` explicitly says "return directly after disconnect: do not write a response, **and do not let the upstream's Set-Cookie overwrite the user's current session**", but `closed` is only checked in the **response write** branch of `req.on('end')`; cookie merging and persisting happen in the `res.on('end')` callback inside `ncmPost` — that closure cannot see `closed` at all, and there is no "discard if logged out" protection. Timing: a slow request is in flight → the user logs out, clearing `cookieJar` and persisting → the slow request's `Set-Cookie` comes back → `cookieMap('')` → adds `MUSIC_U=...` back → persists → **the login state is resurrected**.
- **Reproduction (measured, mock upstream delays the search 2.5s before returning with `Set-Cookie: MUSIC_U=RESURRECTED`)**:

```bash
# 初始 cookie: MUSIC_U=OLDVAL; __csrf=C1
curl -s -m 15 -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{"keywords":"x"}' \
  http://127.0.0.1:18085/ncm/search > /dev/null &
sleep 0.5
curl -s -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{}' http://127.0.0.1:18085/ncm/logout
cat .ripple-cookie        # 立刻读：空（退出成功）
wait; sleep 2.6
cat .ripple-cookie        # 2.6s 后：MUSIC_U=RESURRECTED; __csrf=CSRFX   ← 复活了
```

  Measured and confirmed: "empty when read immediately after logout → written back 2.6 seconds later", and afterwards `ncm/status` again returns `profile:{userId:99}` (the frontend shows "still logged in").
- **Impact**: the real trigger condition is "tap logout while a request is in flight" — the home page is concurrent to begin with (daily recommendations + recommended playlists + charts + status), and a long-open player has background requests all the time. The user sees "logged out" and then gets bounced back into the logged-in state; worse, **after logout anyone who gets the device can still use the session**. It also makes the security promise "the cookie file is empty after logout" fail in time-sequence terms (a plaintext `MUSIC_U` on disk is written back).
- **Recommendation**: give "has logged out" a version number, increment it in `logout`, and compare before merging Set-Cookie:

```js
let cookieEpoch = 0;                       // logout 时 ++
// logout 里：
cookieEpoch++;
cookieJar = '';
saveCookie();
// ncmPost 的 res.on('end') 里：
const epochAtStart = cookieEpoch;
...
cookieWriteChain = cookieWriteChain.then(() => {
  if (epochAtStart !== cookieEpoch || closed) return;   // 登出过 / 客户端已走 → 丢弃
  /* ...原合并逻辑... */
});
```

  Note that `closed` must enter this check too — right now `closed` blocks only the response and not the disk write, which is exactly where this item contradicts the comment.

---

### E-01 [high] Recommended playlists/charts give up permanently after one failure: the retry promised by the "pull down to retry" copy does not exist at all

- **Location**: `app/js/app.js:1059-1065`, `:1074-1080` (assigns `[]` on failure), `:1068-1071` / `:1083-1086` (the "pull down to retry" copy), `:990-996` (the only cure, `invalidateHomeCaches`)
- **Cause**: on failure the cache is assigned an **empty array**, and an empty array is truthy, so `if (!App._recPlCache)` shorts out from then on:

```js
if (!App._recPlCache) {
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { App._recPlCache = []; }        // ← 一次失败 = 本次会话永久放弃
}
: '<div class="c-card ghost">推荐歌单加载失败<br>下拉重试</div>';   // ← 重试不存在
```

- **Reproduction**: start once with the network down → it shows "Load failed / pull down to retry"; after the network comes back, switch pages and return home (`go('home')` → `loadHomeOnline()`, `:3869`) → the copy is unchanged and the endpoint is never called again. **`grep "下拉刷新|pullToRefresh|onPull|refresher"` across the repo is empty**, and `base.css:196` even sets `overscroll-behavior:none` to kill the rubber band — that gesture never existed in Ripple (team lead measured: the 8 `touchstart` handlers serve lyrics scrolling/dragging/cover switching/dock gestures, none of them pull-to-refresh).
- **Impact**: the only cure, `invalidateHomeCaches()`, hangs off the "Refresh profile" button (`:1396`, requires login) and the account modal (`:4935`) — **a logged-out user has zero recovery path and can only kill the process**. And the two blocks that are most likely to fail on first screen are exactly these consumables, while the UI explicitly lies that the user can pull to retry.
- **Recommendation**: separate the failure state from the empty state (`null` = not loaded / `[]` = genuinely empty), and do not assign `[]` on failure:

```js
if (App._recPlCache == null) {          // 只在「从未成功」时重试
  try { App._recPlCache = await Netease.personalizedPlaylists(10); }
  catch (e) { Log.err('HOME', e, 'recPl'); }   // 保持 null
}
```

  And make the error card clickable to retry (`data-retry="recpl"`), or at least change the copy to "retry after quitting and re-entering".

---

### E-02 [high] When daily recommendations return an empty array the first-screen skeleton stays forever: the `sk-card` placeholder cards remain on the page

- **Location**: `app/js/app.js:1006` (lays down the skeleton), `:1011` (`if (songs.length)` wraps the entire successful render), `:1052` (`else if` handles only the cached case), `:975-981`
- **Cause**: only `renderCarousel` replaces the skeleton, and the success branch is wrapped **entirely** in `if (songs.length)`:

```js
if (!App._dailyCache && !App._topCache) renderSkeletonHome();   // 铺 3 张 sk-card
const songs = await Netease.dailyRecommend();
if (songs.length) {                      // ← 空数组时整支跳过
  App._dailyCache = songs;
  renderCarousel(...);                   // 唯一会清骨架的调用
}
} else if (App._dailyCache.length) {      // 空数组不走这里
```

- **Reproduction**: not logged in and `personalized/newsong` returns `result: []` (`netease.js:525-526` returns `[]` for an empty result), or the logged-in state is degraded to empty by risk control → 3 grey skeleton cards stay in `#carousel` (`.sk-card{pointer-events:none}`, not clickable) forever, with the shimmer animation running continuously; `_dailyCache` stays null, so every `go('home')` lays the skeleton down again.
- **Impact**: the main block of the home page's first screen permanently shows a fake loading state, so users think it is stuck; the shimmer animation is worse than blank space.
- **Recommendation**: split the "empty/has data" paths, and land a timestamp in the empty case too so the endpoint is not hammered again:

```js
const songs = await Netease.dailyRecommend();
App._dailyCache = songs;                 // 空也要落，代表「已问过」
App._dailyAt = Date.now();
$('#dailyTitle').textContent = Netease.loggedIn ? '每日推荐' : '今日推荐';
renderCarousel(songs.slice(0, 10).map((t) => ({ ... })), '暂无推荐');   // 空 → ghost 卡
if (songs.length) { /* 原有 renderHome / loadRoamHero / heroArt 补图 */ }
```

---

### D-01 [high] The `pending` table in `bridge.js` **never deletes on the success path**: memory on the long-running desktop app grows monotonically (measured)

- **Location**: `desktop/bridge.js:35` (`const pending = new Map()`), `:46` (`pending.set(id, true)`), `:48-51` (**does nothing** in the success callback), `:53` (only `.catch()` calls `pending.delete(id)`)
- **Cause**:

```js
const pending = new Map();
netease: function (cmd, paramsJson, cbId) {
  const id = String(cbId == null ? '' : cbId);
  pending.set(id, true);
  invoke('netease', {...})
    .then(function () {
      // Rust 侧已经负责在完成后调 __rippleNativeResult，这里什么都不用做
      // ← 没有 pending.delete(id)！
    })
    .catch(function (e) {
      pending.delete(id);            // ← 只有失败才删
      ...
    });
},
```

  And the frontend `cbId` is **strictly increasing** (`nativeCall` in `app/js/netease.js`: `const id = 'n' + (++_seq)`), so every successful call leaves behind a table entry that is never deleted. The `Map` has no bound, no eviction, and no consumer at all (`grep 'pending\.'` finds only the set and the delete in catch).
- **Reproduction (measured)**: simulate 100k successful calls →

  ```
  成功 100k 次后 pending.size = 100000   （应为 0 或很小的在飞数）
  heapUsed MB = 15.2
  ```

  A typical desktop scenario: 4 concurrent requests on the home page + `mediaProgress` every second (more when switching songs often) → at 1/s, about 3600 entries per hour, about 86k per day.
- **Impact**: on a long-running desktop app (the typical Tauri usage is leaving it running all day to listen to music) memory grows monotonically; each entry is cheap, but this is **unbounded growth**, and the `pending` map in the bridge layer cannot be reclaimed by any GC.
- **Recommendation**: delete on the success path too, and cap the in-flight table as a fallback:

```js
    .then(function () {
      pending.delete(id);                 // ← 补这一行
    })
    .catch(function (e) {
      pending.delete(id);
      ...
    });
```

  Better still, delete the `pending` table outright — it has no consumer (the Rust side calls back the frontend's own pending table directly through `__rippleNativeResult`); keeping it only "looks like it tracks in-flight requests".

---

### D-02 [high] The desktop version number sits entirely outside the "single source of truth" chain: `Cargo.toml` / `Cargo.lock` are stuck at 1.2.3 (measured)

- **Location**: `version.json:3-4` (130 / 1.3.0), `desktop/src-tauri/tauri.conf.json:4` (`"1.3.0"`), `desktop/src-tauri/Cargo.toml:3` (**`version = "1.2.3"`**), `desktop/src-tauri/Cargo.lock:3068-3069` (`ripple-desktop` / `1.2.3`)
- **Cause**: CHANGELOG.md:5-6 and CONTRIBUTING.md:47-50 both say "the single source of truth for the version number is `version.json` at the repository root, and the build scripts sync it automatically". After 1.3.0 introduced the desktop app, the desktop has **two** copies: the `version` in `tauri.conf.json` (written by `build-frontend.sh:72-86`, so it is synced) and the `[package] version` in `Cargo.toml` (**no script writes it**).
- **Reproduction (measured, team lead verified on a `/tmp` copy)**:

```bash
cp -a 仓库根目录 /tmp/rt && cd /tmp/rt
sed -i 's/"versionCode": 130/"versionCode": 131/; s/"versionName": "1.3.0"/"versionName": "1.3.1"/' version.json
bash android/sync-version.sh
# 输出：build.gradle / CrashLog.java / RippleApp.java / version.js / sw.js 五处「已同步」
#       desktop/ 下一个都没动
bash desktop/build-frontend.sh
# tauri.conf.json → 1.3.1；Cargo.toml 仍是 1.2.3
```

  The team lead re-ran it independently and confirmed: when the version number changes, `sync-version.sh` **only syncs 5 files + version.json itself** and does not touch `desktop/` at all.
- **Impact**: ① **Credibility**: the subject of this review is "single source of truth for the version number", and the desktop has a hard-coded stale version — a direct contradiction of what 1.3.0 claims; ② **Technical**: the `Cargo.toml` version goes into the binary metadata (`CARGO_PKG_VERSION`). The current Rust source does not read it (`grep CARGO_PKG_VERSION` zero hits), so **the user-visible version is correct for now** (it goes through `tauri.conf.json` → `version.js`), and this is latent drift — as soon as somebody later adds `env!("CARGO_PKG_VERSION")` following cargo convention, the desktop window will show 1.2.3.
- **Recommendation**: pick one of the two wordings; the former is recommended (fold it into the sync and change the "5-item list" in the script comment to 7 items):

```bash
# android/sync-version.sh —— 追加桌面端
CT="$ROOT/desktop/src-tauri/Cargo.toml"
[ -f "$CT" ] && sed_file "$CT" \
  '0,/^version = "[0-9.]*"/s//version = "'"$VN"'"/' \
  'version = "'"$VN"'"' 'Cargo.toml [package] version'
# Cargo.lock 里的 ripple-desktop 段同理（用 python 精确匹配 [[package]] 块）
```

  Note that `version =` also appears extensively under `[dependencies]` in `Cargo.toml`, so it must be restricted to the `[package]` section (`0,/.../` replaces only the first occurrence, which happens to be the line under `[package]`).

---

### D-03 [high] The CI assertion that "the desktop version number matches" is **always true**: it runs after the step that rewrites that file (measured)

- **Location**: `.github/workflows/desktop-build.yml:109-110` (`bash desktop/build-frontend.sh`), `:142-147` (asserts "tauri.conf.json matches version.json"), `desktop/build-frontend.sh:72-86` (rewrites `tauri.conf.json`)
- **Cause**: the frontend job's order is "run the assembly script first, then verify the versions match", while the fourth section of the assembly script does **exactly** set the `version` in `tauri.conf.json` to the value from `version.json`:

```python
# desktop/build-frontend.sh:79-83
if conf.get('version') != ver:
    conf['version'] = ver
    json.dump(conf, open(path, 'w', ...), ...)
```

  When the assertion runs, the file under check has just been written to the expected value by the checker itself → this assertion **cannot fail under any input**.
- **Reproduction (measured)**:

```bash
python3 -c "
import json;p='desktop/src-tauri/tauri.conf.json';d=json.load(open(p));d['version']='9.9.9'
json.dump(d,open(p,'w'),ensure_ascii=False,indent=2);open(p,'a').write('\n')"
grep '"version"' desktop/src-tauri/tauri.conf.json    # 9.9.9
bash desktop/build-frontend.sh                         # tauri.conf.json 版本 → 1.3.0
# 再跑 CI 里的那段断言 → CHECK PASSED
```

- **Impact**: the CI protection "the desktop version number matches version.json" **does not actually exist**. Both situations that genuinely need it are missed: ① somebody hand-edits `tauri.conf.json` directly and forgets to change `version.json` (the dirty diff is silently flattened and CI goes green); ② the artifact name (`Ripple_<ver>_amd64.deb` comes from `tauri.conf.json`) does not match the Release tag (which comes from `version.json`).
- **Recommendation**: move the check to **before** assembly, and add "assembly must not produce a diff in tracked files":

```yaml
- name: 版本号与 version.json 一致（必须在组装之前）
  run: |
    V=$(sed -n 's/.*"versionName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' version.json | head -1)
    CONF=$(python3 -c "import json;print(json.load(open('desktop/src-tauri/tauri.conf.json'))['version'])")
    CV=$(sed -n 's/^version = "\([0-9.]*\)"/\1/p' desktop/src-tauri/Cargo.toml | head -1)
    [ "$V" = "$CONF" ] || { echo "::error::tauri.conf.json $CONF ≠ version.json $V"; exit 1; }
    [ "$V" = "$CV" ]   || { echo "::error::Cargo.toml $CV ≠ version.json $V"; exit 1; }
- name: 组装桌面端前端包
  run: bash desktop/build-frontend.sh
- name: 组装不应产生受控文件 diff
  run: git diff --exit-code -- desktop/src-tauri/tauri.conf.json
```

---

### D-04 [high] The `desktop-build.yml` release job lacks `mkdir -p release`: the step that fetches the APK always fails, and is silently turned into a **misleading** warning (measured)

- **Location**: `.github/workflows/desktop-build.yml:345-356` ("fetch the Android APK for the same version", `:351` is `curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"`), `:359-367` ("collect the installers", `:362` is where `mkdir -p release` finally happens)
- **Cause**: the `release/` directory is first created in the job at **step 359**, while step 345 already writes a file into `release/`. `curl -o` does not create parent directories and returns 23 (`Failure writing output to destination`). And the script structure swallows the exit code with `if curl ...; then ... else echo "::warning::no APK found"; fi`:

```bash
mkdir -p release            # ← 缺失
if curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"; then
  echo "✅ 拿到 Android APK"
else
  echo "::warning::没有找到 v${VN} 的 Android APK，本次只发桌面端产物"   # ← 真实原因是目录不存在
fi
```

- **Reproduction (measured)**:

```bash
cd /tmp && rm -rf curltest && mkdir curltest && cd curltest
curl -fsSL -o "release/x.apk" "http://127.0.0.1:1/x"
# → curl: (23) Failure writing output to destination   （rc=23）
ls release/   # ls: cannot access 'release/': No such file or directory
```

  Note: **it is still rc=23 when the target file exists and the server returns 200 normally**, which proves this has nothing to do with "APK missing/404".
- **Impact**: ① under the current HEAD's step order, the curl in this step necessarily fails because the parent directory does not exist, and is swallowed by the `::warning`; ② **misleading troubleshooting**: a maintainer who sees "no Android APK found for v1.3.0" will go and check whether the Release has an APK (it does), heading in a completely wrong direction; ③ the later `COUNT < 5` fallback also counts "APK not fetched" within the expected 5, so if the APK really is missing, the error text points at "the collection log of the previous step", equally misleading.
- **Note (not confirmed)**: the reviewer checked the real run `44999791465` (2026-11-22 07:47 desktop workflow_dispatch) and found this step's `conclusion=success`, and the APK really is in the v1.3.0 Release. A possible explanation is that the run corresponds to a different commit than HEAD (`e2853a4` / `4e6d71f` both touch the release job). **Whatever the history, it is certain that the current HEAD's script order is defective** (rc=23 is reproducible).
- **Recommendation**:

```yaml
- name: 取同版本 Android APK
  run: |
    set -e
    mkdir -p release            # ← 加这一行
    VN='${{ steps.meta.outputs.version }}'
    URL="https://github.com/${{ github.repository }}/releases/download/v${VN}/Ripple-${VN}.apk"
    if curl -fsSL -o "release/Ripple-${VN}.apk" "$URL"; then
      echo "✅ 拿到 Android APK"
    else
      rc=$?
      echo "::error::下载 APK 失败（curl rc=$rc）。rc=22 是 404（该 tag 还没发 APK），rc=23 是写盘失败（目录/权限），rc=6 是 DNS。URL=$URL"
      exit 1
    fi
```

---

### U-01 [high] Breakpoint gap ar ∈ [1.84, 1.85): a maximized 1080p window drops the whole screen back to the phone layout (measured, team-lead re-check)

- **Location**: `app/css/responsive.css:44`, `:58`, `:66`, `:108`, `:200`, `:224`, `:233`, `:288` (all widescreen tiers use `max-aspect-ratio: 184/100`); `responsive.css:407` (phone landscape uses `min-aspect-ratio: 185/100`)
- **Cause**: the widescreen tier uses "≤ 1.84" and phone landscape uses "≥ 1.85", so the 0.01-wide window in between **matches neither tier** and falls through to the base styles (phone single column + bottom capsule).
- **Reproduction (team lead computed independently + reviewer measured with CDP)**:

  | Viewport | Aspect ratio | Matching tier | Result |
  |---|---|---|---|
  | 1920×1080 | 1.7778 | widescreen tier | desktop layout ✓ |
  | **1920×1040** | **1.8462** | **none (gap)** | **falls back to phone layout ✗** |
  | 1840×1000 | 1.8400 | widescreen tier | `#rail` flex, `--content-max` 1360, 5 columns |
  | 1841×1000 | 1.8410 | none | `#rail` none, content 660px, 3 columns |
  | 1366×728 | 1.8764 | phone landscape tier | phone layout ✗ |

  **This is not a theoretical corner**: when a Tauri window with `decorations:false` is maximized on 1080p, the work area is exactly **1920×1040** (screen height minus a 40px taskbar) → ar 1.8462, **right in the gap**.
- **Impact**: the 1.3.0 flagship desktop layout — "converged information architecture for wide screens + collapsible left rail" — **completely fails** at that size with no hint at all; what the user sees is "the desktop app suddenly became the phone version": content squeezed into a 660px strip in the middle, 630px of empty space on each side, and the phone capsule navigation popping up at the bottom.
- **Recommendation**: **do not just change 184 to 185** (then both tiers match at 185/100 and source order decides the winner, a fragile dependency). The right fix is to give the "phone landscape tier" a width cap so the desktop never participates:

```css
/* 宽屏档：5 处 max-aspect-ratio:184/100 统一改 185/100 */
@media (min-width:700px) and (max-aspect-ratio: 185/100){ /* … */ }

/* 手机横屏档：加宽度上限，彻底排除桌面窗口 */
@media (orientation:landscape) and (min-aspect-ratio: 186/100) and (max-width: 1180px){ /* … */ }
```

  Along with it: the `max-height:560px` at `responsive.css:459` (phone landscape playback page) needs `and (max-width: 1180px)` too (see U-03).

---

### U-02 [high] `--accent-ink` picks the text color from a lightness threshold only and ignores hue: the light theme's default state is 2.20:1, and under dynamic color nearly half of all accent buttons fall below AA (measured, team-lead re-check)

- **Location**: `app/css/base.css:79` (`--accent:#b3a2ff`), `:87` (`--accent-ink:#17102b`), **`:173` (the light block's `--accent-ink:#fff`)**; `app/js/app.js:453` (`l > 62 ? '#120a24' : '#ffffff'`), `:476`; consumers `base.css:410`, `:712`, `:1148`, `:1170`, `components.css:180`, `layouts.css:255` (10+ places)
- **Cause**: accent lightness is clamped to 56–72 (dark) / 34–50 (light), and the text color is a binary choice on `l > 62`. **Lightness is not a sufficient condition for contrast** — at the same `l=62`, purple is 8.7:1 while yellow is only 1.24:1. The light theme's static fallback is even more direct: `--accent-ink:#fff` against `--accent:#b3a2ff` measures **2.20:1**, while `#17102b` in `:root` originally has **8.32:1** (the light block broke it).
- **Reproduction (team lead recomputed WCAG contrast independently)**:

  ```
  #fff    on #b3a2ff = 2.20  (需 >= 4.5) FAIL
  #17102b on #b3a2ff = 8.32  PASS          ← :root 的原值本来是对的
  #120a24 on #b3a2ff = 8.71  PASS
  ```

  **Contrast of white text at the same lightness (l=62) across hues** (team lead measured):

  | Hue | White text | Dark text | What JS picks |
  |---|---|---|---|
  | h=60 (yellow) | **1.24** | 15.45 | white (`62 > 62` is false) |
  | h=120 (green) | **1.54** | 12.44 | white |
  | h=180 (cyan) | **1.42** | 13.46 | white |
  | h=330 (pink) | 3.37 | 5.68 | white |

  The reviewer exhaustively enumerated `h ∈ 0..360 step 15 × s 42..88 × l 56..72` (dark), 1080 combinations: **437 (40.5%) are below 4.5:1**; of the 1080 in the light tier, **515 (47.7%)**, with a worst case of 1.31.
- **Impact**: `dynamicColor` is on by default (`store.js:18`), so switching to a yellowish/greenish/cyan cover turns **the primary button text, the active sidebar item and the comment send button** into "white text on a light background" that is nearly unreadable; the light theme is even **below AA in its default state** (before JS runs + the fallback color when there is no cover).
- **Recommendation**: two steps. ① Delete that line in the light block (so `:root`'s `#17102b` takes effect — a one-line fix lifts the static fallback from 2.20 to 8.32):

```css
:root[data-theme="light"]{
  /* --accent-ink:#fff;  ← 删除这行 */
}
```

  ② Change JS to pick the text color by **actual contrast** (not lightness alone):

```js
// app.js applyPaletteFrom() / paletteFor()，替换 l > 62 的判定
function inkFor(h, s, l) {
  const a = toRgb(h, s, l);                       // hsl→rgb
  const lum = (c) => { /* WCAG 相对亮度 */ };
  const cr = (x, y) => { const A = lum(x), B = lum(y);
    return (Math.max(A, B) + .05) / (Math.min(A, B) + .05); };
  const dark = [0x12, 0x0a, 0x24], white = [255, 255, 255];
  return cr(dark, a) >= cr(white, a) ? '#120a24' : '#ffffff';
}
root.setProperty('--accent-ink', inkFor(h, s, l));
```

  Measured, this policy pushes the failure rate from 40.5%/47.7% down to **1.4% (dark) / 2.8% (light)**, with a residual worst case of 4.38:1 (0.12 short). If JS must stay untouched and a single ink must be used, the lightness floor has to rise to `l ≥ 69` for dark text to pass across all hues — **white text has no solution**.

---

### E-03 [high] Tapping a "hot search" entry on the search page does nothing at all: the `[data-hot]` delegation is attached to the sibling container `#searchBody` (team-lead re-check)

- **Location**: `app/js/app.js:4720-4730` (delegation binding), `app/js/app.js:1326-1332` (entries rendered into `#hotWords`), `app/index.html:328-334` (DOM structure)
- **Cause**: hot searches render into `#hotWords`, and `#hotWords` is **inside** `#searchIntro`; `#searchIntro` and `#searchBody` are **siblings** (`index.html:330` opens intro, `:333` closes it, `:334` is searchBody). But the listener handling `[data-hot]` is attached to `$('#searchBody')`. The tap happens inside intro, and the bubble path `button → #hotWords → #searchIntro → .page → body` **never passes through #searchBody**, so the branch is unreachable.
- **Reproduction (team lead simulated the bubble path)**:

```
点击热词时的冒泡路径：
   button[data-hot]
   #hotWords
   #searchIntro
   .page[data-page=search]
   body / html / document
绑定 [data-hot] 委派的宿主: #searchBody
冒泡路径是否包含 #searchBody？ false
→ 结论：永不命中，分支不可达（缺陷成立）
```

  The only two `data-hot` occurrences in the whole repo are the render point (`:1331`) and this dead delegation (`:4724`); the document-level delegation (`:4483`) only recognizes `[data-pl]` / `#libList [data-album], [data-artist]` / `[data-id]`, and the chips match none → `if (!card) return`.
- **Impact**: the six most prominent entries on the search page's first screen (Jay Chou / Sunset Rollercoaster / City Pop / Chen Li / Lofi / Piano) **all stop working**, leaving only the chip's `:active` scale feedback — users will think search is broken. Meanwhile `#searchClear` / `#searchScope` work fine, which makes it harder to pin down.
- **Corroboration**: when B-1 was fixed in 1.2.3, hot searches were moved out of `#searchBody` as a whole (`index.html:321-327` has a comment recording the reason), **and the delegation host was not updated during the move**.
- **Recommendation**: attach the delegation to a common ancestor:

```js
const searchPageEl = $('.page[data-page="search"]');
if (searchPageEl) searchPageEl.addEventListener('click', (e) => {
  const more = e.target.closest('#searchMore');
  if (more) { if (!more.disabled) loadMoreSearch(); return; }
  const hot = e.target.closest('[data-hot]');
  if (hot) {
    $('#searchInput').value = hot.dataset.hot;
    $('#searchClear').hidden = false;
    doSearch(hot.dataset.hot);
  }
});
```

---

### E-04 [high] Every modal **with an input field** cannot be closed with Esc: the `INPUT` short-circuit comes before the `Escape` check (team-lead re-check)

- **Location**: `app/js/app.js:5122-5171` (global keydown), `:5131-5134` (input short-circuit), `:5152` (Escape branch), `:6552-6553` (modal auto-focuses the input)
- **Cause**: the `keydown` handler short-circuits on inputs before checking for Escape:

```js
// app.js:5131-5134 —— 先短路
const tag = (t && t.tagName) || '';
if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // ← 在这里就 return 了
if (t && t.isContentEditable) return;
...
if (e.code === 'Space') { ... }
if (e.key === 'ArrowRight') { ... }
// app.js:5152 —— 永远到不了
if (e.key === 'Escape') { ... }
```

  And `modal()` does `setTimeout(() => inp.focus(), 120)` at `:6553`, pushing focus into the input. So for `promptDialog` ("Add from link" `:4623`, API address `:5039`), the comment box `#cmtInput` (`:4816`), and every `<input range>` in settings, Esc is swallowed while focused. `confirmDialog` has no input and focus lands on BUTTON, so that one always worked — which is exactly why this went unnoticed.
- **Reproduction** (desktop / external keyboard): Library → "Add from link" → the caret is already in the input → press Esc → **nothing happens at all**; you can only click Cancel or the overlay.
- **Impact**: Esc is the most basic close gesture on the desktop app (1.3.0's main delivery target); "half the modals close with Esc, half do not" is more confusing than none working. Android uses the back key (`__rippleBack`) and is unaffected → **desktop-only**.
- **The irony**: the comment at `:5142-5150` explicitly says "the old implementation ... pressing Esc in the modal state did nothing at all" — **the author fixed this once, but the short-circuit position makes the fix fail wholesale for "modals with an input"**.
- **Recommendation**: lift Escape above the input short-circuit:

```js
if (e.key === 'Escape') {
  const mt = modalTop();
  if (mt) { e.preventDefault(); mt.close(null); return; }
  const sheet = $('.np-sheet.on');
  if (sheet) { e.preventDefault(); window.__rippleBack(); return; }
  const npEl = $('#np');
  if (npEl && npEl.classList.contains('on')) { e.preventDefault(); window.__rippleBack(); return; }
}
const t = e.target; const tag = (t && t.tagName) || '';
if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
if (t && t.isContentEditable) return;
```

---

### P-01 [high] "Gapless playback" only works when "online↔local alternates": consecutive tracks of the same type are never prefetched at all (measured, team-lead re-check + second correction)

> **Correction note**: the first draft of this item judged it as "a complete no-op, the prefetch is never consumed"; after re-checking `if (el.src !== resolved)` at `player.js:487`, the team lead found **that judgement was too harsh** — in the alternating case the prefetch **is genuinely consumed implicitly**. The conclusion is now corrected to "it only works in a few cases", with the exact trigger conditions given.

- **Location**: `app/js/player.js:359-390` (`_prefetchNext`), `:368-369` (`const el = this._pickEl(nx); if (el === this.el) return;`), `:129-145` (`_pickEl` picks the element purely by source type), `:487-489` (`if (el.src !== resolved) el.src = track.src` — the implicit consumption point of the prefetch); the UI promise is at `app/index.html:545`
- **Cause**: `_pickEl(next)` has nothing to do with the current element and routes purely by source type → **two tracks of the same type necessarily resolve to the same element** → `el === this.el` returns immediately, so it **never prefetches at all**:

```js
// player.js:368-369
const el = this._pickEl(nx);   // 和 load() 用同一套路由
if (el === this.el) return;    // 同一个元素正在放当前的歌，别动它 —— 同类型连续必走这条
```

  And the rules in `_pickEl` are fixed:

```js
if (track && (track.remoteUrl || track.crossOrigin === false)) return this.elC;
if (track && track.source === 'online') return this.elA;   // ← 所有在线歌都走 elA
return this.elB;                                            // ← 所有本地歌都走 elB
```

  So:
  - **Same type in a row** (a playlist of all online songs, an imported album of all local songs — **the overwhelmingly common real case**) → resolves to the same element → `return` → **not prefetched once**;
  - **Alternating** (online O1 → local L2) → resolves to a different element → the prefetch successfully writes `elB.src` → when switching to L2, `el.src === resolved` inside `load()` (because the prefetch already wrote it) → **src is not reset** → the browser does not reload → **genuinely gapless**.
- **Reproduction (measured, node stub for Audio)**:

```
连续在线两首：预取后 elB.src="" elC.src=""       → 未预取
连续本地两首：elA.src="" elC.src=""               → 未预取
交替 O1(在线)→L2(本地)：预取后 elB.src="blob:..."  → 切到 L2 时 elB 不重设 src → 隐式消费 ✓
```

- **Impact**: the settings page promises "zero gap between tracks" (`index.html:545`), but in practice that holds only in the minority case of **online alternating with local**. Turning the switch on or off makes practically no audible difference — a switch that "flips but barely does anything" is more harmful than one that is explicitly unsupported.
- **Recommendation**: choose one of three, **② is recommended**:
  1. **Do it properly**: switch to a "two-element pool per type" (which requires changing `_pickEl` / `_canGraph` / the EQ delivery path as well), relatively expensive;
  2. **Degrade honestly (recommended)**: keep the switch but relabel it "prefetch the next track (alternating case)", or state in the settings subtitle "only takes effect when online/local alternate"; at minimum add `Log.add('PLAY','gapless skip: same element '+nx.id)` on that branch so the reason is diagnosable;
  3. **Remove the switch**, to avoid "promised but cannot deliver".
- **Side finding**: `if (el.src !== resolved) el.src = track.src;` in `load()` **has no else branch** — this is both why gapless works implicitly and the direct cause of P-02 (replaying in the same element does not reset to zero). The two should be fixed together.

---

### P-02 [high] `load()` does not reset `currentTime` on a reused element: switching away and back to the same online song resumes from where it stopped (measured)

- **Location**: `app/js/player.js:437` onward (`load()`)
- **Cause**: `_pickEl()` routes a track to a fixed element (an online song always goes to `elA`). If `this.el` is already `elA` and the user switches away and back, `load()` only resets `src` and **does not reset `currentTime`**. Re-setting `src` to the same URL on the same element usually does not clear the playback position in browsers (or the old `lastPosition` written by `restoreLast` takes effect), so playback continues from the previous position.
- **Reproduction (measured, node stub for Audio, reproduced independently by the team lead and a reviewer)**:

```
elB 播放中；elA.currentTime 残留 = 95
切回 A：el === elA，src 相同 → 不重设 src
切回 A 后 elA.currentTime = 95   ← 期望 0
点队列里「正在播的那首」后 currentTime = 95   ← 期望 0
```

  Manual paths: ① tap "the one currently playing" in the queue → it does not start from 0; ② play an online song to 1:30 → switch to a local song (goes to elB) → tap back to that online song → it continues from 1:30.
- **Impact**: manual track switching behaves inconsistently; combined with the preload reuse in P-01 it is easier to observe.
- **Recommendation**: reset explicitly to zero in `load()` (except on the restore path):

```js
if (!opts.restore) { try { el.currentTime = 0; } catch (e) {} }
```

---

### D-09 [high] The desktop app's `personal_fm` upstream path is wrong (`personal/fm` should be `v1/radio/get`): the roam fallback chain inevitably 404s (measured, team-lead re-check)

- **Location**: `desktop/src-tauri/src/netease.rs:492`
- **Cause**: Rust writes `self.post("personal/fm", ...)`, while the other two platforms both use `v1/radio/get`:

```rust
// desktop/src-tauri/src/netease.rs:492
"personal_fm" => self.post("personal/fm", Value::Object(Default::default())),
```
```java
// android/.../NeteaseClient.java:437
case "personal_fm": return post("v1/radio/get", "{}");
```
```js
// server.js:719-720
case 'personal_fm': return ncmPost('v1/radio/get', {});
```

  And the file header comment in `netease.rs` claims it is "aligned item by item with the Java / server.js command table and parameter wording" — this one is not aligned.
- **Reproduction (measured)**: the reviewer built a legal form in node with an algorithm **identical** to `weapi.rs` (constants checked character by character and passing), and POSTed to both paths with the same UA/Referer/Cookie:

```
== personal/fm   HTTP 200 => {"code":404,"message":"接口未找到！"}
== v1/radio/get  HTTP 200 => {"code":400,...}    （参数缺失，但路径存在）
```

  Control: of the 22 upstream endpoints only 3 return 404 — `personal/fm` (this item), `vip/info/v2`, and `search/hot/detail` (the latter two are common to all three platforms, see D-08).
- **Impact**: `app.js:3569` (the fallback for extending roam) and `app.js:4368` (the fallback when `roamSongs` is empty while enabling roam) both `await Netease.personalFm()`. Rust's `post()` does not check the business code and returns as-is, so the frontend `_callOnce` sees `code:404` and throws "interface not found!". Both call sites are wrapped in `try/catch { list = [] }` and **will not crash**, but:
  - the roam-extension fallback at `:3569` is broken (it cannot top up songs when roam "similar songs" is empty);
  - `:4368` simply throws "no similar songs obtained" → **enabling roam on the desktop app necessarily fails on the fallback path**.
  - What the user perceives: "tapping extend roam / enabling roam does nothing".
- **Severity note**: the reviewer first judged it a blocker and **the team lead downgraded it to high** after re-check — because the `try/catch` fallback means it does not crash and does not make the whole feature unusable (it fails only on the "similar songs empty" fallback path); it is a **silent functional degradation**. But it is the **only** genuine error in the complete cross-platform path set difference (not a sample), it is a one-line fix, and its priority should be very high.
- **Recommendation**:

```rust
// desktop/src-tauri/src/netease.rs:492
"personal_fm" => self.post("v1/radio/get", Value::Object(Default::default())),
```

  And add a **three-platform path literal comparison** test (this is the cure for the repo's number-one defect pattern, see 3.1).

---

### D-11 [medium] The "9 fixed-vector tests" do not exist: there are actually 8, and **not one** of them is a cross-platform vector (measured, team-lead verified)

- **Location**: `desktop/src-tauri/src/weapi.rs:130-208`, `netease.rs:507-541`; three documents claim otherwise: `CHANGELOG.md:27`, `:78`, `desktop/README.md:185`, `weapi.rs:15`
- **Cause**: the docs repeatedly say "with 9 fixed-vector tests" and "compared character by character with Java and Node". Measured:

```
grep -c '#\[test\]' weapi.rs      → 7
grep -c '#\[test\]' netease.rs    → 1
合计 8 条，不是 9 条
```

  More important, **none of these 8 contains an "expected-value constant"**:

| Test | Actual assertion | Problem |
|---|---|---|
| `aes_is_deterministic` | `f(x) == f(x)` | self-proving, cannot detect whether the encryption is **correct** |
| `rsa_is_deterministic` | same as above | same as above |
| `rsa_output_is_fixed_length` | checks only length 256 | passes even if the content is entirely wrong |
| `form_has_two_fields_and_is_encoded` | checks only the separator and `%2B`/`%2F` | same as above |
| `url_encode_matches_java` | 4 hand-written cases | narrow coverage |
| `constants_match_other_implementations` | **compares the same file's constants against a literal again** | green as long as both are changed together |
| `random_key_shape` | unrelated to encryption correctness | — |

- **Reproduction (measured)**: change `PRESET_KEY` at `weapi.rs:28` to any other 16-byte string and **change the literal at `:138` along with it** → all 8 tests still **pass**, while the live NetEase Cloud only returns `{"code":400}`. In other words this test suite **cannot catch the class of error it claims to catch** (a crate upgrade changing the padding, a wrong IV, base64 with newlines...).
- **Impact**: `desktop-build.yml:44-49` claims this is "the main gate for desktop correctness"; in reality it is nominal. And the symptom of a one-byte error in weapi encryption is precisely "the UI gives no hint whether the padding is wrong or the base64 newlines differ" (CHANGELOG itself says so) — such defects **can only be caught by known-answer tests**, and self-proving tests are inherently unable to catch them.
- **Recommendation**: add real known-answer tests. The reviewer already computed a usable vector independently with `openssl AES-128-CBC` + Python `pow()` (same algorithm as the three platforms):

```
secret  = "abcdefghijklmnop"
json    = {"s":"周杰伦","type":1}
first   = V9Vu+x+fuurEfbP2qyBZjC6rkAvHb1mkgXo5hQ6Bv20=
params  = n2nXn8LzSZtTIMti/1xqFqy5fgWVpTduKbnKYofx58y9iihREQxDVYhuI1MIV3GS
encSecKey = d15a1683c992095d0c234c19966605c5c5964911268bbeda8cb8d08d834913e5
            9d53b32358903a121b5fca784c1f5ae44951fd02524df58ecc98e52cc7cf8689
            b42c2e93ddf05b0592512d87f5960467e2f086c018849d76014d323500e30f13e
            f4cafbb0cf5a66731a3f1776c75ca35d0062dac70a3e33245afabcf47938487
```

  Note that `first` is an intermediate value (before base64), so align it to the implementation's actual intermediate layer when adding the test. **The same vector should go into the Java and Node tests as well**, turning "the three-platform weapi agrees" from "manual constant-by-constant checking" into "machine-verifiable".

---

### D-05 [high] The published `v1.3.0` **source tag points at a 1.2.3 commit**: building 1.3.0 from source gives you 1.2.3 (measured, team lead independently confirmed via the GitHub API)

- **Location**: GitHub tag `v1.3.0` → commit `e3f1cd2` (the commit message is literally "1.2.3"); the actual release commit is `ecd1eaa` ("release: 1.3.0")
- **Cause**: the release flow in `android/build.yml` is `gh release create "v$VN"` (`:366-371`), which **assembles the tag name from `version.json` and never verifies which commit the tag points at** (`grep rev-parse build.yml` zero hits).
- **Reproduction (team lead measured)**:

```bash
curl -s https://api.github.com/repos/WuWuoooo/ripple/git/ref/tags/v1.3.0
# → object.sha = e3f1cd2ecf0ff967ef1fbc8a2e5a02e5164bad6d

cd 仓库根目录
git log -1 --format='%h %s' e3f1cd2
# → e3f1cd2 1.2.3
git show e3f1cd2:version.json | grep versionName
# → "versionName": "1.2.3"
git ls-tree e3f1cd2 --name-only | grep -c '^desktop$'
# → 0   （该 commit 完全没有 desktop/ 目录）
```

  Control: the assets of `curl .../releases/tags/v1.3.0` are all 6 in place (APK + deb + AppImage + tar.gz + NSIS + zip), with `draft=false` and `prerelease=false` — **the binaries are 1.3.0, the source tag is 1.2.3**.
- **Impact**: ① **anyone building from source gets 1.2.3** — GitHub's Code → Download ZIP and `archive/refs/tags/v1.3.0.tar.gz` are all old content, with no `desktop/`, no `qrcode.js`, and none of the 1.3.0 changes, while the README is telling users to "build from source"; ② **traceability is broken**: the 6 Release artifacts were not produced from the source the tag points at (the APK comes from the `ecd1eaa` line), so any attempt to "reproduce the release artifacts from the tag" fails; ③ the core 1.3.0 promise of "one source tree for all three platforms" does not hold on the "source distribution" path.
- **Related finding**: `v1.0.0` and `v1.2.0` also point at the **same** commit `e79c134` — so the tag misalignment is not incidental but a **systemic defect** in the release flow.
- **Recommendation**: ① fix the tag immediately:

```bash
git tag -f v1.3.0 ecd1eaa
git push origin v1.3.0 --force
# 注意：v1.2.3 → e3f1cd2 是对的（该提交 version.json 确实是 123/1.2.3），只有 v1.3.0 错
```

  ② add a precondition assertion to the build job in `build.yml` (tag matches HEAD + when the tag exists it points at the current HEAD):

```yaml
- name: tag / version.json / HEAD 一致性
  run: |
    VN=$(sed -n 's/.*"versionName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' version.json | head -1)
    if git rev-parse -q --verify "v$VN" >/dev/null; then
      SAME=$(git rev-parse "v$VN^{commit}"); HEAD=$(git rev-parse HEAD)
      [ "$SAME" = "$HEAD" ] || { echo "::error::tag v$VN 指向 $SAME，不是 HEAD $HEAD"; exit 1; }
    fi
```

  ③ consider switching to annotated tags (`git tag -a`) for easier distinction and verification.
---

## 2. Impact on user experience

> This section groups items by "how the user feels"; there is slight overlap with the code defects in section 1 (another side of the same problem), but items are not counted twice.

### U-03 [medium] When the desktop window height is < 560px the playback page is forced into the two-column "phone landscape" layout: the side rail disappears, the bottom capsule comes back, and `--pad-x` drops to 14px (measured)

- **Location**: `app/css/responsive.css:407` (`--rail-w:0px` / `.tabbar{display:flex}`), `:459` (`max-height:560px` rewrites `.np-inner` into two columns); `minHeight:480` in `tauri.conf.json` allows dragging down to that height
- **Cause**: neither "phone landscape" criterion (one on aspect ratio, one on absolute height) **constrains "is this a phone"**.
- **Reproduction**: drag the desktop window to 1280×560 → `#rail` disappears, the bottom capsule appears, `--pad-x` drops from 34px to 14px, and the playback page becomes the compressed two-column layout. At 1280×600 it is normal.
- **Impact**: squash the desktop window a little and the whole layout suddenly turns into the phone form; users think the layout is broken.
- **Recommendation**: add `and (max-width: 1180px)` to both (changed together with U-01):

```css
@media (orientation:landscape) and (min-aspect-ratio: 186/100) and (max-width: 1180px){ /* 原内容 */ }
@media (orientation:landscape) and (max-height:560px) and (max-width: 1180px){ /* 原内容 */ }
```

### U-04 [medium] The four library group tabs in `.segline` **never had any styles at all**: 16px bold `<b>` elements running together, with the selected and unselected states in the identical color (measured + history check)

- **Location**: `app/index.html:279-281` (structure); **zero hits** across the four CSS files
- **Cause**: `<div class="segline"><b class="on">Songs</b><b>Albums</b>…`, and `grep -c segline app/css/*.css` is 0 for all. `git show` checked version by version (1.0.0 → 1.3.0) and it is **0 in every one**; `git log -S'.segline'` has no record — **it has never existed since 1.0.0**, so this is not a regression this round. Control: `.segmini` (audio quality/theme/performance/fade-in) has complete styles (`base.css:1161-1165`).
- **Reproduction (measured at 1280×800 / 390×844)**: `#segline` is `display:block`, all four `<b>` are `display:inline`, `font-size:16px`, gap 0; the selected and unselected `color` are **exactly the same**. In the screenshot "Songs Albums Artists Downloads" are four big words running together.
- **Impact**: you cannot tell which group is current, nor that they are clickable; the hit area is about 32px wide with 0 spacing, so mis-taps are likely. The 1.2.3 "accessibility remediation" added ARIA (`role="tablist"` / `aria-selected` / roving tabindex), but **the visual layer never existed** — screen-reader users can perceive the selected state while sighted users cannot.
- **Recommendation** (add a set following the visual language of `.segmini`):

```css
.segline{display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;padding:11px 0;margin:-9px 0 -7px}
.segline::-webkit-scrollbar{display:none}
.segline b{flex:none;height:26px;padding:0 12px;border-radius:14px;display:inline-flex;
  align-items:center;border:1px solid var(--line2);color:var(--text2);
  font-size:11.5px;font-weight:500;cursor:pointer;transition:.2s var(--ease)}
.segline b.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}
.segline b:active{transform:scale(.96)}
.segline b:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
```

### E-05 [medium] Dragging a slider in the playback settings panel shows no value bubble: a single `input` turns it off again

- **Location**: `app/js/app.js:2835-2845` (panel input), `:2844` calls `syncOptSheet()`, `:2697-2705` (calls `paintSlider(el, false)` for every `[data-opt]`)
- **Cause**: within the same event it **turns it on and then off** — `paintSlider(el, true)` lights the bubble, and immediately afterwards an unconditional `syncOptSheet()` turns it off.
- **Reproduction**: playback page → playback settings → drag any of the four sliders (volume/speed/lyric font size/lyric offset) → no bubble at all; the same four items work fine in "Me → Settings" (that path has no `syncOptSheet()`).
- **Impact**: 1.2.2 specifically fixed "the panel bubble shows raw numbers 0.85 / 1.05" (`paintSlider` now recognizes both sets of `data-*`), but the fixed formatting result **is never seen once** — a fix to something invisible.
- **Recommendation**: let `syncOptSheet(opts)` support skipping the bubble, passing `{keepTip:true}` from `input`; the `change` path still collects the bubble.

### E-06 [medium] "Shuffle to another one" always picks the same track from the second tap onward: `force` only offsets by one

- **Location**: `app/js/app.js:805` (`use[(dayKey + (force ? 1 : 0)) % use.length]`), `:4416`, `:795-799` (the comment claims this is fixed)
- **Cause**: `force` only does `+1`, and `dayKey` and `use.length` do not change within a day → every `force` computes **the same index**. The comment says "otherwise the same batch of candidates always picks the same track within a day, so tapping 'shuffle to another one' does nothing" — offsetting by one does not solve it.
- **Reproduction**: tap the hero's "shuffle to another one" twice in a row → the second toast still reports the same song title and the cover does not change (`_homeSig` shorts out because `hero.id` is unchanged).
- **Recommendation**: make `force` a monotonically increasing cursor:

```js
if (force) App._roamHeroCursor = ((App._roamHeroCursor || 0) + 1) % use.length;
const picked = use[force ? App._roamHeroCursor : dayKey % use.length];
```

### E-07 [medium] Login/logout clears only half the home caches: `_recPlCache` is missed, so recommended playlists keep showing the **previous account's** content

- **Location**: `app/js/app.js:1627-1633` (`afterLoginSuccess`), `:1639-1646` (`doLogout`), versus `:990-996` (the correct full version)
- **Cause**: the three cache-clearing lists all differ (another case of "the same list copied three times"):

```js
// :990-996 正确的全量版
App._dailyCache = null; App._dailyAt = 0;
App._recPlCache = null;          // ← 这一项
App._topCache = null; App._homeSig = '';
// :1627-1629 登录 / :1639-1641 退出：都漏 _recPlCache
App._myPl = null; App._dailyCache = null; App._topCache = null;
```

- **Reproduction**: start while logged out (guest taste) → scan and log in successfully → `#recPlCarousel` still shows the same 10 covers as before login, until the process is killed. Logging out is the same in reverse.
- **Impact**: on the same screen "daily recommendations/charts have refreshed for the new account" while "recommended playlists still use the old identity", so users think the recommendations are off.
- **Recommendation**: make both call `invalidateHomeCaches()`, a single entry point.

### E-08 [medium] Every row of the queue panel is **not keyboard accessible**: `rowHTML` got role/tabindex, `renderQueue` did not

- **Location**: `app/js/app.js:2584-2590` (the `.qitem` template), versus `:591-617` (`rowHTML` already has `role`/`tabindex`/`aria-label`), `:4468-4483` (keyboard delegation whitelist)
- **Cause**: the 1.2.3 accessibility remediation added semantics and Enter/Space delegation to list rows/cards, but the queue template was not updated, and `.qitem` is not in the whitelist either.
- **Reproduction**: desktop / tablet with a keyboard → playback page → playback list → press Tab: focus **jumps straight out of the panel** from the close button and never reaches the songs in the queue; screen readers cannot announce which track or its title.
- **Impact**: the queue is the main entry point for "shuffle to another one", and keyboard/screen-reader users cannot use it at all — contradicting the direction of 1.2.3 (fixing A but missing the isomorphic B).
- **Recommendation**: give `.qitem` `role="button" tabindex="0" aria-label`, and append `, .qitem[tabindex]` to the selector at `:4475`.

### E-09 [medium] All 37 clickable `.set-row` items in settings are plain `div`s: no tabindex/role, unreachable by both keyboard and screen reader

- **Location**: `app/index.html` (`class="set-row"` appears 37 times, `role="button"` appears **0** times in the whole file); binding sites `app.js:4595/4622/4677/4806/4920/5032-5067/5111`
- **Cause**: the 1.2.3 accessibility delegation selector only recognizes `.row / .gcard / .plrow / .c-card / [role=button]`, `.set-row` is not among them, and the DOM has no tabindex either. Switches (`<button class="sw">`) and sliders (`<input range>`) are focusable themselves → **"everything Tab reaches is a control, everything clickable is a row"**, which excludes exactly half of the settings entry points from the accessibility tree.
- **Reproduction**: Me → press Tab repeatedly → "Import music from phone", "Add from link", "API address", "Test connection", "Sync my likes", "Log out of NetEase Cloud", "Clear imported", "Clear playback history", "Restore defaults", "App log", "About" are all unreachable (mouse only).
- **Recommendation**: do both together (doing only one gives "Tab works but Enter does nothing"): add `role="button" tabindex="0"` to the 37 places, and add `.set-row[tabindex]` to the selector at `:4475`; hand-editing is error-prone, so a scripted replacement is suggested.

### D-06 [medium] The desktop app fails to hide the two "status bar lyrics" rows: toggling the switch pops "requires overlay permission", and Windows/Linux have no such permission to grant

- **Location**: `app/js/app.js:4191-4200` (the list has only 4 rowIds), `app/index.html:466-475`
- **Cause**: the criterion in item eight of 1.3.0 is itself correct (`platform === 'desktop'`), but the "status bar lyrics" switch row and the "status bar lyrics style" row are **equally Android-only** (they depend on the `LyricOverlay` overlay + `SYSTEM_ALERT_WINDOW`). The desktop bridge has `canDrawOverlay` constantly false → the guard holds → rollback + `toast('overlay permission required')` + `requestOverlayPermission()` (empty implementation). The `#sbHint` in the same group already honestly says "APK only", which shows the author knew it was unavailable, it just never made it into the hide list.
- **Reproduction** (desktop): Me → Lyrics → toggle "status bar lyrics" → it flips back + a permission toast; tap "status bar lyrics style" → the panel opens but none of its controls affect the native overlay.
- **Impact**: exactly the same class as item eight of the CHANGELOG's remediation goal ("keeping it only makes people think it is broken"), so it is a **remediation omission**.
- **Recommendation**: add `data-desktop-hide` to these two elements and hide them by looping `$$('[data-desktop-hide]')` — the list is read from the DOM, so it cannot be forgotten again.

### D-07 [medium] The desktop app has no single instance and no close-to-tray: closing quits immediately and **does not guarantee the cookie is persisted**

- **Location**: `desktop/src-tauri/src/main.rs:171-205` (the `Builder` has no `plugin-single-instance`, no tray, and the `RunEvent::Exit` branch is empty)
- **Cause**: `RunEvent::Exit` contains only a comment ("make sure the cookie is persisted on exit ... this is just a fallback") and **no actual code**. The cookie relies on calling `save_cookie()` immediately after each `Set-Cookie`; if the last request has just modified the jar when the app quits, or the disk write fails, it is lost on exit.
- **Possible impact**: ① repeated launches open multiple windows (same `--data-dir`, see the multi-instance overwrite problem in S-07); ② "minimize to tray and keep playing" is impossible — clicking close quits entirely, which is the ordinary expectation for a music player; ③ the login state is occasionally lost.
- **Recommendation**: add `tauri-plugin-single-instance`; actually call `save_cookie()` once in `RunEvent::Exit`; if a tray is wanted, add the `tray-icon` feature.

### D-08 [medium] The desktop app's `recommend`/`status` upstream paths return 404: VIP/level/hot searches are always empty (measured)

- **Location**: `desktop/src-tauri/src/netease.rs` (the `vip/info/v2`, `search/hot/detail` branches)
- **Reproduction**: the reviewer hit the upstream directly with the same weapi algorithm; both paths return 404, while the paths Java/server.js use do return data.
- **Impact**: the desktop account card does not show VIP/level and the search page's hot searches are empty — users think "the desktop app has fewer features"; in fact the paths are wrong.
- **Additional check (team-lead confirmed)**: `vip/info/v2` and `search/hot/detail` are **exactly the same on all three platforms** (`netease.rs:232`/`:432` = `NeteaseClient.java:475`/`:398` = `server.js:572`/`:685`), so this is **not a copy error but an upstream API change hitting all three platforms equally**. The reviewer measured 22 upstream endpoints and only these 3 return 404 (`personal/fm`, `vip/info/v2`, `search/hot/detail`); the rest all return 200. Control: `search/hot` (without `/detail`) measures 200 and returns `result.hots`.
- **Recommendation**: ① switch to a currently working endpoint (`search/hot`); ② more importantly fix it on **all three platforms** in sync, not just Rust — this is an "upstream change" rather than "one platform wrote it wrong", and fixing only one makes the three platforms behave differently. ③ Add a "three-platform path literal consistency" test (see the suggestion in 3.1).

### N-01 [medium] After the JS request times out, a late success result on the native side is silently dropped (a secondary problem of QR login)

- **Location**: `nativeCall` in `app/js/netease.js` (on timeout it does `_pending.delete(id)`), the `__rippleNativeResult` callback on the Java/Rust side
- **Cause**: after a timeout the frontend removes the `cbId` from the pending table, so when the native side calls back a moment later there is no consumer → the result is dropped with no log. In the QR login scenario this compounds into "the poll timed out but it actually succeeded".
- **Recommendation**: have `__rippleNativeResult` at least `Log.add` a line when it receives an orphaned callback, to make troubleshooting easier.

### S-04 [medium] The first-run 0600 permission warning **never appears**, and the first run is exactly when it is most needed (measured, verified on a real device on fuseblk)

- **Location**: `server.js:246-248` (`checkSecretMode` at startup), `:379-386`, `:1104-1129` (`reportDataDir`), `:255-266`
- **Cause**: both `checkSecretMode` and `reportDataDir` run **at startup**, while these two files are **created only at runtime** (the first token issue / the first Set-Cookie received). On first launch `fs.statSync` throws → it returns directly (no warning) → afterwards the files get created, `chmod` has no effect on fuse, and **nothing ever re-checks the mode again**.
- **Reproduction (measured on a real device with fuseblk)**:

```
第一轮（全新空目录）：只打印「.ripple-cookie 尚未创建 / .ripple-token 尚未创建」—— 零告警
签发令牌后 stat -c '%a' → 660（chmod 果然无效）
第二轮（重启同一目录）：才打印「.ripple-token 0660 ✗ 不是 0600」+ 完整告警
```

- **Impact**: on the target platform (Android `/sdcard`, fuseblk), the user runs it for the first time and sits in a state of "login state 660, readable on the same machine" without receiving any hint, while `SECURITY.md:17-22` explicitly promises "it will attempt chmod at creation and read the mode back for verification at startup, printing a warning if it does not match".
- **Recommendation**: move `checkSecretMode` to after every disk write (call it once after the `chmodSync` in `saveCookie` / `saveTokenStore`), and use an "already warned" flag to warn only once.

### S-05 [medium] The minimum bypass cost for the token issuing endpoint is "one request header" (measured)

- **Location**: `server-security.js:118-140` (`browserSignalOk`)
- **Reproduction**: `curl -H 'Host: …' -H 'Sec-Fetch-Mode: no-cors' /ripple-token.js` → **issues a token directly**. Only odd values like `Sec-Fetch-Mode: websocket` or "none of the three present" are rejected.
- **Impact**: `SECURITY.md:56-63` and `README:151-153` already honestly acknowledge "a same-machine program can forge request headers to get a token", so this is **not a new threat-model hole** (the documented wording is correct). But it makes S-01 completely skill-free: you do not need two headers, one is enough. Also, the tests hard-code the "site+mode, both headers" combination, and **there is no case for the one-mode minimum bypass** — so if someone tightens the mode whitelist later, the tests will not go red.
- **Recommendation**: change the `return true` for `mode ∈ {no-cors,cors,navigate}` to `return !!site || !!sameOriginRef` (real browsers always send Site so they are unaffected; the forge cost goes from 1 header to 2), and add a rejection-direction case for "mode only → reject".

### S-06 [medium] The IPv6 NIC's Host check contradicts its own copy: the addresses listed on the 421 page still return 421 when you click them (measured, team lead re-checked with the real whitelist)

- **Location**: `server.js:292-300` (`allowedHosts()` inserts bare IPv6), `server-security.js:37-41` (`hostKey` **keeps the brackets** for `[..]`), `server.js:325-333` (`urlFor` assembles `[addr]:port` links), `:1131` (`listen(PORT, '0.0.0.0')`, IPv4 only)
- **Cause**: the whitelist stores **bare** IPv6 (`240e:565:...`), while the Host sent by browsers/clients **always has brackets** (`[240e:565:...]:18080`). `hostKey` returns the bracket-preserving form for `[..]`, which is **never equal** to the bare address in the set → IPv6 access always gets 421. Yet `hostRejectBody` assembles these addresses into `http://[240e:...]:18080/` and lists them in the 421 body, telling the user "currently allowed Hosts" — and accessing the line as shown still gives 421.
- **Reproduction (team lead built the whitelist from a real `os.networkInterfaces()`)**:

```
白名单里的 IPv6（裸地址）: ['fe80::6050:44ff:fef5:d7c6', 'fe80::a024:c2ff:fe92:a751', '240e:565:2372:cfd2:a024:c2ff:fe92:a751']
真实浏览器会发的 Host:    [fe80::6050:44ff:fef5:d7c6]:18080
hostIsAllowed => false          ← 地址就在白名单里却拒（421）
```

- **Impact**: ① on a dual-stack setup, users accessing via "the IPv6 address shown in the network panel" always get 421, and the alternative address in the 421 body is wrong too, so **users cannot help themselves** (and the whole point of that 421 copy is "users can work out how to access it by themselves"); ② the whitelist holds a batch of entries that can never match (logically dead code); ③ **tests green, production red** — `tests/server-security.test.js:52` constructs the input shape with a hand-written `hostSet('[fe80::1]')` that the real code would never produce.
- **Recommendation**: pick one of two and write it into the docs — **support IPv6**: `server.listen(PORT)` (do not bind `0.0.0.0`; Node goes dual-stack) plus add the bracketed form to the whitelist as well:

```js
if (i && i.address) {
  const a = String(i.address).toLowerCase();
  set.add(a);
  if (a.includes(':')) set.add('[' + a + ']');   // 浏览器 Host 是带方括号的
}
```

  or **explicitly support IPv4 only**: `allowedHosts()` filters out addresses containing `:`, `LOCAL_HOST_NAMES` drops `::1`, `urlFor` stops listing IPv6, and `SECURITY.md` says so. Tests must use the **real `allowedHosts()` shape**, not hand-built brackets.

### S-07 [medium] Two instances on the same `--data-dir` overwrite each other's token table and cookie, and the 421 copy is telling users to do exactly that

- **Location**: `server.js:198-214` (reads once at startup), `:216-238` (`saveTokenStore` **overwrites wholesale**), `:379-386` (same for the cookie), `:1066-1076` (the EADDRINUSE copy "or use another port: node server.js 8081")
- **Cause**: when two processes share the same `.ripple-token` / `.ripple-cookie`, each maintains its own table in memory, and `saveTokenStore()` writes wholesale (no locking, no merging). After A's issued token is persisted, B knows nothing about it; on its next issue B overwrites the disk with its own stale in-memory table → A's token disappears from disk. The cookie is the same. **And the EADDRINUSE and 421 copy is precisely telling the user "use another port and start another one"** — so users naturally start a second instance on the same data directory.
- **Impact**: when instances coexist, the login state and tokens are randomly lost depending on write order, showing up as "have to log in again after restarting the service / the page mysteriously returns 401". This is a direct side effect of the official "switch ports" advice.
- **Recommendation**: at minimum add a pid lock file and refuse explicitly when an instance is detected; or change `saveCookie`/`saveTokenStore` to "read-merge-write" (merge by key, keep the larger exp, atomic rename).

### S-08 [medium] Single-label `.local` still allows "any self-chosen name", while the project has no mDNS broadcast at all (measured + repo-wide grep)

- **Location**: `server-security.js:30` (`MDNS_HOST_RE = /^[a-z0-9-]+\.local$/`), `README.md:148`
- **Cause**: 1.2.3 tightened multi-level `.local` down to a single label (S-01 **really is a genuine fix**), but the allow semantics are still "any `<single-label>.local`", without checking whether it is actually this machine's hostname. And a repo-wide `grep avahi|bonjour|zeroconf|dns-sd` gives **zero hits** — the project does not broadcast mDNS itself, so what is allowed is "any single-label name the resolver is willing to point at this machine", not "this machine's real mDNS name".
- **Reproduction**: `curl -H 'Host: f7a2-random-xyz.local:18080' …` → **200** (any made-up single-label name passes the whole chain Host → token → `/ncm/*`). The local hostname is `localhost`, so this has nothing to do with the real hostname.
- **Impact**: Far narrower than 1.2.2's whole-suffix `*.local` (multi-level names fall through to unicast DNS, a larger attack surface), hence downgraded to medium; but the root problem "whitelist semantics = any self-chosen name" remains — the DNS rebinding defense relies on **resolver behavior**, not on local facts. `README:148`'s "mDNS and NIC IP are both whitelisted" is also inaccurate given the premise that the project does not broadcast mDNS.
- **Recommendation**: Bind exactly to the real hostname — in `server.js` at startup take `os.hostname()`, append `.local` and pass it to `hostIsAllowed`; or at least state in `SECURITY.md` that "allowing `*.local` is equivalent to trusting the local resolver".

### S-09 [medium] Upstream non-2xx / non-JSON responses are passed through unchanged as 200, status code information lost (measured)

- **Location**: `server.js:509-539` (does not read `res.statusCode`, does not validate `Content-Type`), `:989-996` (always `writeHead(200)`)
- **Reproduction**: mock upstream returns `500 <html>server error</html>` → local `/ncm` returns **200 + that HTML**.
- **Impact**: The frontend `netease.js:227-231` only throws "the API returned HTML (possibly blocked by risk control)" after sniffing `^\s*<`; plain text or empty responses fall through to "returned content is not JSON". With the status code invisible → the frontend cannot tell "upstream is down" from "upstream is rate-limiting" from "risk control", so there is no differentiated retry or message; the server log leaves no trace either.
- **Recommendation**: In `res.on('end')`, check `res.statusCode >= 500` → reject as 502; for 2xx but non-JSON, also return 502 with the truncated upstream body.

### S-10 [medium] The upstream response body **accumulates without any cap**, a one-sided asymmetry with the 256KB cap on the request side (measured: 214MB for a single request, 1491MB RSS with two concurrent)

- **Location**: `server.js:510-513` (`let data = ''; res.on('data', c => data += c)` — no cap, no truncation, no abort); compare `:963-979` (request side `MAX_BODY = 256KB`, 413 and destroy when exceeded)
- **Reproduction (measured, mock upstream with a 200MB body)**:

| Scenario | RSS |
|---|---|
| Start | 47.9 MB |
| Single-request peak | 219.4 MB |
| **Peak with two concurrent requests on the same 200MB body** | **1491.2 MB** |

- **Impact**: Any source that can reach `/ncm/*` (per S-01/S-05, any device on the LAN forging one header gets a token) can fire concurrent large-response requests and push RSS into the GB range — on a phone (Android is Ripple's typical deployment) that directly triggers LMK/OOM, taking down the Node process or even the whole Termux/proot session, and the user perceives "the web UI suddenly disconnected and the service just vanished". Normal traffic is amplified too: a real upstream playlist is 513KB and `playlist_tracks` 432KB, while the `status` branch runs `JSON.parse` 3 more times on the same body.
- **Recommendation**: Add a cap symmetric with the request side; on overflow destroy and return 502:

```js
const MAX_UPSTREAM_BODY = 8 * 1024 * 1024;   // 真实最大约 0.5MB，8MB 留足余量
let bytes = 0;
res.on('data', (c) => {
  bytes += Buffer.byteLength(c, 'utf8');
  if (bytes > MAX_UPSTREAM_BODY) { res.destroy(); return reject(new Error('upstream body too large')); }
  data += c;
});
```

### S-11 [medium] Static serving does not support Range, and the `Last-Modified` it does send is never read (measured)

- **Location**: `server.js:793-853` (no Range / `Accept-Ranges` / `If-Modified-Since`), `:832-836` (only compares `if-none-match`)
- **Reproduction**: `curl -H 'Range: bytes=0-99' /js/app.js` → `HTTP/1.1 200`, `Content-Length: 312716` (no 206, no `Content-Range`, no `Accept-Ranges`).
- **Impact**: Frontend assets are JS/CSS/PNG, so the missing Range matters little; but `Last-Modified` is sent while only ETag is honored — when some proxies or old caches send only `If-Modified-Since`, they get a full 200, an extra full transfer for the 312KB `app.js`. It is a "send the header but do not honor it" case.
- **Recommendation**: Add `If-Modified-Since` (within 10 lines), or simply stop sending `Last-Modified`.

### S-12 [medium] A path containing NUL after decoding makes `fs.statSync` throw a TypeError, returns 500, and allows unauthenticated log flooding (measured, team lead recheck)

- **Location**: `server.js:799-805` (`decodeURIComponent` wrapped in try/catch), `:807` (`path.normalize`), `:815` (`fs.statSync`)
- **Cause**: `decodeURIComponent('/a%00.js')` returns a string containing `\0` and does not itself throw; `fs.statSync` throws `TypeError: ... without null bytes` synchronously, which the outer catch turns into 500.
- **Reproduction (team lead measured)**: `curl -H 'Host: localhost:18099' 'http://127.0.0.1:18099/a%00.js'` → **500** (normal path `/js/app.js` → 200). The process does not exit (that part is right), but a single token-less GET can flood the log indefinitely.
- **Impact**: Semantically wrong (malformed client input should be 400, now 500); log flooding is cheap from the LAN.
- **Recommendation**: Reject null bytes immediately after decoding and route everything to 400.

### S-13 [medium] `server.js`'s HTTP behavior has **zero tests**; three test input shapes do not match the real code paths (S-06 is typical)

- **Location**: `tests/` (all 63 cases are `server-security.js` pure functions + `lrc.js`), `server.js:868-1063` (about 200 of the 1148 lines are HTTP logic)
- **Cause**: The real incident from 1.2.1→1.2.2 was precisely "the same decision logic copied into two places" (S-01), which is a **wiring** problem that pure-function tests are inherently blind to. Specific blind spots: token-window contention across multiple devices (no coverage), IPv6 Host shape (S-06, the test hand-builds a fake shape), minimal bypass at the issuing end (S-05), upstream stream break / timeout / non-2xx (S-02/S-09), cookie concurrency and logout races (S-03), `serveStatic` path traversal (zero cases), startup argument regression.
- **Impact**: The server layer is the only component that "uses the user's NetEase Cloud login state", yet has the lowest test coverage. Last round's S-01 lesson ("lock only the allow direction, not the deny direction") now recurs in a more structured form: **not even the wiring is tested**.
- **Recommendation**: Extract an injectable `createServer({dataDir, ttl, upstream})` factory from `server.js` (`require('./server.js')` listens immediately today, which is the root cause of it being untestable), and add at least 6 e2e cases: Host deny/allow, token issued→used→IP changed, 7 consecutive issuances, `/a%00.js` → 400, body 300KB → 413, logout + an in-flight slow request leaves the cookie file empty.

### U-05 [medium] CI's "version consistency" check does not cover the desktop side, and the two workflows never cross-validate each other

- **Location**: `.github/workflows/build.yml:160-213` (validates only the 5 Android-side places), `desktop-build.yml:142-147` (validates only `tauri.conf.json`); neither validates **Cargo.toml / Cargo.lock**
- **Impact**: Changes to `version.json` are only validated on the Android side; the desktop side's two version copies are unwatched — exactly why D-02/D-03 survived so long. Also, `build.yml` runs on `feat/desktop-*` branches, but not the reverse: `desktop-build.yml`'s `pull_request.paths` only lists `desktop/**` and `app/**`, so **changing `version.json` does not trigger desktop validation**.
- **Recommendation**: Append the three desktop assertions (`tauri.conf.json` / `Cargo.toml` / `Cargo.lock`) to the end of the "version consistency" check in `build.yml`, and add `'version.json'` to `desktop-build.yml`'s `pull_request.paths`.

### U-06 [medium] The two sed calls for `build.gradle` and `sw.js` in `sync-version.sh` have **no anchor assertion**: one format change silently produces a wrong-version package (reproduced)

- **Location**: `android/sync-version.sh:97-108` (build.gradle), `:137-146` (sw.js); compare `sed_file()` (`:70-95`, **with assertions**, used for the two Java files)
- **Cause**: The same script contains two styles. `sed_file()` has assertions (grep re-check after replacement, `exit 1` on failure), but `build.gradle` and `sw.js` go through a **manual branch** that only compares `_old` with `_new` and, when equal, prints "already up to date, unchanged" and `exit 0`. So **when sed matched nothing at all it also lands here** — the exact opposite of the `R-28` comment's promise that "a format change errors out".
- **Reproduction (both measured)**:

```bash
# A. build.gradle 换成 = 写法（AGP 官方推荐写法）
sed -i 's/versionCode 130/versionCode = 130/; s/versionName .1.3.0./versionName = "1.3.0"/' android/app/build.gradle
sed -i 's/"versionCode": 130/"versionCode": 132/; s/"versionName": "1.3.0"/"versionName": "1.3.2"/' version.json
bash android/sync-version.sh; echo "EXIT=$?"
# → build.gradle: 已是最新，未改动     ← 假的！EXIT=0
grep -n "versionCode\|versionName" android/app/build.gradle   # 仍是 130 / 1.3.0
```

- **Impact**: This is the class of failure this project has **already classified as a blocker-level consequence** (CHANGELOG 1.2.2/1.2.3 repeatedly stress "the SW cache name does not follow versionCode → the whole app silently freezes at the old version"). The current format happens to match, so it is harmless today, but build.gradle is an **optional build path** and maintainers may switch to the more idiomatic form at any time.
- **Recommendation**: Switch to `sed_file()`, or add assertions in place (even on "no change" grep-confirm it is already correct, otherwise `exit 1`).

### U-07 [medium] README / desktop/README still say "the desktop build does not go into public Releases / under validation", **the opposite of the facts** of the released v1.3.0

- **Location**: `README.md:189`, `:228`, `desktop/README.md:6-10`, `CHANGELOG.md:10-15`, `docs/en/README_en.md:200`
- **Cause**: The commit message of HEAD `4ef66f3` is "docs: fix the outdated claim in the 1.3.0 chapter that 'the desktop build does not go into public Releases'", but **only two CHANGELOG lines were changed** (`git show 4ef66f3 --stat` = 2 files, 2 insertions, 2 deletions); README / desktop/README / the "unreleased" section at the top of CHANGELOG were all missed.
- **Evidence (real Release assets)**:

```
Ripple-1.3.0-linux-x86_64.tar.gz   2,628,733
Ripple-1.3.0-windows-x64.zip       2,533,262
Ripple-1.3.0.apk                     551,279
Ripple_1.3.0_amd64.AppImage       81,345,016
Ripple_1.3.0_amd64.deb             2,757,762
Ripple_1.3.0_x64-setup.exe         2,286,409
```

  Six artifacts, `draft=false`, `prerelease=false`. The desktop build **really is in the public Release**.
- **Impact**: A user reading "under validation / not in Release" concludes "the desktop build is not usable yet", while the Release plainly contains deb/AppImage/setup.exe; users willing to try are told to download Artifacts (login required, expires in 14 days). This is a documentation error that **directly affects how users obtain the product**.
- **Recommendation**: Fix both README places, the release-status section of desktop/README, delete the "unreleased" section at the top of CHANGELOG, and sync the English version.

### U-08 [medium] CHANGELOG and EN CHANGELOG claim "60 → 79 cases", measured only 63 (team lead independently confirmed)

- **Location**: `CHANGELOG.md:344`, `docs/en/CHANGELOG_en.md:183`
- **Reproduction (team lead measured)**: `bash tests/run.sh | grep '^ℹ tests'` → **63**; at 1.2.3 it was 60 (`git show 69ffb29:tests/server-security.test.js | grep -c "^test("` → 22, plus lrc 38 = 60). Item by item, the additions are 4 `+test(` lines, of which "single-label allow" **rewrote and merged the original 2 cases into 1**, so the **net gain is 3**, not +19.
- **Impact**: Contributors verifying against 79 get 63; this is the same class of problem the last two rounds chased ("talks more than it does"), and it appears in **two documents** (a bilingual-sync error is harder to spot than a single copy).
- **Recommendation**: Change it to "60 → 63", and add a line to CONTRIBUTING: "the case count written in CHANGELOG must match `ℹ tests` from `bash tests/run.sh`".

### U-09 [medium] Data in `desktop/README` and the local measurement record has gone stale (bridge.js line count, CI status table, command count)

- **Location**: `desktop/README.md:52` ("these 86 lines" → measured 287 lines), `:300-306` (the CI status table has only 3 gates → actually 4 jobs: `test/frontend/bundle/release`), `CHANGELOG.md:23` (same 86 lines)
- **Reproduction**: `wc -l desktop/bridge.js` → 287; `python3 -c "import yaml;print(list(yaml.safe_load(open('.github/workflows/desktop-build.yml'))['jobs']))"` → `['test','frontend','bundle','release']`
- **Impact**: The docs give contributors the wrong expectation that "the adaptation cost is small"; the CI status table omits the release stage, which makes people think the desktop build still "only produces Artifacts".
- **Recommendation**: Fix the line count, add a release row.

### U-10 [medium] `docs/en/` has 5 in-site links pointing at **nonexistent files**

- **Location**: `docs/en/README_en.md:107`, `:144`, `:192`, `:196`, `docs/en/SECURITY_en.md:22`
- **Reproduction**: `cd docs/en && for f in SECURITY.md CONTRIBUTING.md README.md; do [ -f "$f" ] && echo EXISTS || echo MISSING; done` → all MISSING (the actual filenames all carry the `_en` suffix).
- **Impact**: English readers clicking "See SECURITY.md for details" all get 404. A dead entry point to the security docs is especially bad — that README line is what steers users to read the warning about "install sources / debug signing".
- **Recommendation**: Change the 5 places to `*_en.md` and the anchors to the English headings; add a pure-bash link check to CI.

### U-11 [medium] `.prettierrc` has an invalid key `insertFinalNewline`, and neither of the two config files has ever been enforced by CI or the contribution flow

- **Location**: `.prettierrc:9`, `.eslintrc.json`, `CONTRIBUTING.md:118-132`, `.github/workflows/build.yml:37-44`
- **Reproduction**: `npx prettier@3 --check` → `[warn] Ignored unknown option { insertFinalNewline: true }` + "all 11 files non-compliant". `insertFinalNewline` **is not a Prettier option** (that is `.editorconfig`'s `insert_final_newline`; the two got mixed up). The repo has no `package.json`, so nothing can consume these two configs.
- **Impact**: The config is **dead config** (1.2.2's U-03 already reported the same class, still not remediated this round); the invalid key makes people believe "Prettier will add the trailing newline", which it will not.
- **Recommendation**: Pick one — delete both configs and spell out the convention in CONTRIBUTING (recommended, consistent with the "no npm dependency" orientation), or add a minimal `package.json` so they take effect (but that introduces npm dependencies, conflicting with the project's orientation). **Either way, fix that invalid key.**

### U-12 [medium] `desktop-build.yml`'s top comment, bundle-job comment, and job summary are all **self-contradictory** against the implemented release job

- **Location**: `.github/workflows/desktop-build.yml:3-13`, `:153-159`, `:281-296`, `:23` (the paths filter says `desktop.yml`, the real filename is `desktop-build.yml`)
- **Cause**: The same file both has a full `release:` job (`:298-414`, uploading `release/*` with `softprops/action-gh-release`) and asserts in those three places that "it does not go into Release".
- **Impact**: ① Maintainers reading the comments think Artifacts is the only output and may wrongly modify or delete the release job; ② the wrong paths at `:23` means **"modifying this workflow itself" does not trigger itself** (so changes cannot self-validate — exactly the 3rd pitfall recorded in `desktop/README.md:228-232`).
- **Recommendation**: Unify the wording of the three comments and fix the paths filter.

### N-02 [low] When `--data-dir` points at the static root `app/`, `.ripple-cookie` / `.ripple-token` are served straight for download (measured)

- **Location**: `server.js:35-58` (`--data-dir` accepts any path, no "must not overlap ROOT" validation), `:793-853` (`serveStatic` only checks `startsWith(ROOT + sep)`, does not exclude hidden files)
- **Reproduction (measured)**: `node server.js 18087 --data-dir /tmp/x/app` → `curl /.ripple-token` → **200 + complete token JSON**; after writing `app/.ripple-cookie`, `curl /.ripple-cookie` → **200 + plaintext MUSIC_U**.
- **Impact**: The default configuration is unaffected (default `DATA_DIR = __dirname`, `ROOT = __dirname/app`, no overlap; measured `/.ripple-token` → 404 under defaults). But this is a **self-harm entry with zero warning** when a user follows the README's `--data-dir` advice, and once hit, the plaintext login state is readable by any same-origin script.
- **Recommendation**: Validate at startup that `DATA_DIR` is not inside `ROOT`, otherwise `exit 1`; in `serveStatic`, reject path segments starting with `.`.

### E-10 [low] `carouselHTML`'s `data-pl`/`data-id` are still raw interpolation: the F-17 class fix missed this one

- **Location**: `app/js/app.js:628`, compare `:639` (`plRowHTML` already applies `esc`), `:655` (`plGridHTML` already applies `esc`)
- **Impact**: **No exploitable surface today** (`plId` comes from an upstream numeric id, `data-id` is `'ne_'+number`). It is a pattern inconsistency: once a card feeds an upstream string into `plId`, this is the only injection point without a guardrail.
- **Recommendation**: Add `esc()` to both attributes, aligning with the other two functions.

### E-11 [low] `cssUrl()` strips the parentheses inside `data:image/svg`: the fallback cover background image is corrupted (currently masked by `.no-cover`)

- **Location**: `app/js/app.js:565-570`, `:2240`, `:2252`, `base.css:494`
- **Cause**: `cssUrl` removes `(` `)` to prevent `url()` truncation; `hashCover()`'s data URL uses `encodeURIComponent`, which **does not encode parentheses**, so the SVG's `hsl(238,58%,44%)` is stripped to `hsl238,58%,44%`.
- **Impact**: **Currently invisible** — when `!t.cover` it attaches `body.no-cover`, which sets `.np-bg`'s `opacity` to 0 and hides it exactly. Latent trap: if `.no-cover` is changed or the fallback gradient is meant to be visible, the playback page background goes completely blank.
- **Recommendation**: Give `data:` URLs their own branch and strip only newlines and quotes.

### U-13 [low] Various dead CSS / dead config

- The whole `.login-opt` set of 9 (`components.css:199-210`): **0 hits** in HTML and JS (login was replaced by the QR modal)
- `.hero-cap` (`layouts.css:83` + `index.html:248`): `display:none` at runtime, the three child elements never display
- `.row .r-al` (`base.css:454`): `rowHTML()` only produces `.r-fmt`
- `--dock-bg` (`base.css:133`/`:172` → `layouts.css:52`): overridden by higher-specificity rules, so **the dark/light values never take effect**
- `--h` (written at `app.js:3075`): **zero consumers** in CSS (`grep 'var(--h)'` = 0); the "the bar height follows along" promised by the comment does not exist
- `.gitignore:27`'s `dist/releases/`: the real output directories are `android/build-manual/` and `desktop/dist/`
- **Recommendation**: Delete or wire up each item; chains like `--h` / `--dock-bg` that "look like they work but are not wired" are the same class as 1.2.3's theme of "talks more than it does".

### U-14 [low] `--safe-t` swallowed inside a breakpoint / punch-hole device: capsule and dock misaligned (measured)

- **CSS-06**: The wide-screen tier's `.np-inner{padding:8px …}` (`responsive.css:316`) hard-codes the top padding, while that tier **also covers Android tablets/foldables** (`--safe-t` = 24–32px under edge-to-edge) → on a landscape tablet playback page, the "collapse" button and title are pressed under the status bar. This is exactly the same class of problem 1.2.2 fixed with "the window title bar no longer covers the top of the page", still present on the playback page. Fix: `padding:calc(var(--safe-t) + 8px) var(--np-pad-x) 0`.
- **CSS-10**: On a landscape phone with a punch-hole, `.tabbar` still uses `left/right:12px` while `.dock` yields via `--safe-l/r` → the two differ by **44px** (measured: `#tabbar` left=12 vs `#dockInner` left=56). Fix: both use `calc(var(--safe-l) + 12px)`.

### U-15 [low] Collapsing/expanding the sidebar means "content jumps instantly, nav bar animates for 0.5s": for half a second text slides out from under the glass bar (measured frame by frame)

- **Location**: `layouts.css:210` (`.rail{transition:width …}`) and `responsive.css:71` (`.app{padding-left} — no transition`)
- **Cause**: `--rail-w` is a custom-property switch (no interpolation), so `.app`/`.dock`'s `padding-left` **immediately** takes the collapsed value, while `.rail`'s own `width` has a transition. The two are not in sync.
- **Reproduction**: Click collapse at 1280×800 and sample frame by frame: at t=49ms `.app` padding has already dropped from 150 to 68 while `#rail` is still 150 wide → about 82px of body text sits under the sidebar for about 0.4s.
- **Impact**: Every collapse/expand of the sidebar produces a flash of "text sliding out from under the nav bar". The 1.2.3 CHANGELOG claims "the nav widening/narrowing and the content yielding are always the same layout pass" — in reality only the **end state** matches; the process does not.
- **Recommendation**: Add the same `transition` to `.app` / `.dock` / `.bottom-scrim`, or just drop the nav bar's width transition (both sides instantaneous).

### U-16 [low] Other accessibility/contrast remnants (measured)

- **CSS-11**: Light-theme `--text3` measures 3.55–3.64:1, below AA 4.5, and carries 9.5–10px small text (`.sec-head .n`, `.set-row .tx span`, `.dock .meta span`, `.segmini button`, `.rail-acct .who i`). The author explicitly documents this in a comment as a **deliberate tradeoff** (noted that 4.57 would collide with `--text2`). Recommendation: switch only the places carrying **sentences** to `--text2`, and keep `--text3` for pure labels.
- **CSS-12**: The composited light-theme VIP gold badge background is **4.41:1**; 9px small text misses AA by 0.09 (1.2.3 computed 5.02 against the solid color, but the badge's own semi-transparent `gold-bg` lightens the text background). Fix: change the light-theme `--gold` to `#7d5206` (measured composited background 5.17:1).
- **CSS-16**: The sidebar's three `:hover` rules have no touch guard (`@media (hover:hover)` gives **zero hits** across four files) → on an Android tablet a tap makes the highlight background "stick". Fix: wrap in `@media (hover:hover) and (pointer:fine)`, and use `:active` on touch devices.
- **CSS-17**: The desktop bridge injects `.topbar{padding-right:…!important}` (`bridge.js:214`), which overrides the top bar's centering formula → measured at 1280×800 the greeting's right edge is **108px narrower** than the content column; at 1920×1080 it flips to 63px wider (swapping with window width). This is the one thread in "wide-screen information architecture" that never converged.

### U-17 [low] Other layout details (measured)

- **CSS-07**: `--dock-bg` dead token (see U-13).
- **CSS-08**: Equalizer `--h` is a no-op (see U-13).
- **CSS-09**: When expanding the lyrics only `grid-template-rows` has a transition; `columns` changes instantly → the track name "jumps" sideways by a column width (measured at 1280×800: meta left goes from 680 to 44 instantly, and only then does the vertical motion smooth out). Fix: add `grid-template-columns` to the `transition`.
- **CSS-13**: In the wide-screen tier the icon left edges of the sidebar's three blocks do not line up (expanded 12/19/17, collapsed 12/8/9) — 1.2.3 only fixed "centering", not "left edges on a common line". Fix: unify with one inset variable.
- **CSS-15**: Two places where comments do not match the implementation (`responsive.css:46-52` says "take 112" while it actually is `--rail-w:138px`; `base.css:1204-1205` derives 146px from `dock bottom = safe-b + 78`, but the wide-screen tier already changed to `safe-b + 13` → measured at wide 1280×800 the toast bottom is 146 while the dock top is 73, leaving 73px of gap).

### P-03 [medium] The progress bar for a 30s trial clip only reaches 13%, and dragging the whole range is ineffective (measured, team lead recheck)

- **Location**: `app/js/player.js:432-435` (`duration()`), `app/js/netease.js:455-476` (`songUrl` only sets the `trial` flag, does not change the duration), `app/js/netease.js:401-423` (`mapSong` takes the full-song duration), `app/js/app.js:2175` (progress rendering)
- **Cause**: `duration()` **unconditionally** prefers the metadata duration:

```js
// player.js:432-435
duration() {
  if (this.track && this.track.duration) return this.track.duration;   // ← 永远走这条
  return (this.el && isFinite(this.el.duration)) ? this.el.duration : 0;
},
```

  Meanwhile what a member-restricted track returns is a **30-second trial clip** (`d.freeTrialInfo` in `songUrl` → `trial: true`); the element's real `duration` is ≈ 30s, but `track.duration` is still the full-song duration from the metadata (e.g. 230s). The `trial` flag is **used only for logging and error copy** (`app.js:1799/1816/1820/1830` are all `Log.add`), and **never participates in the `duration()` computation**.
- **Reproduction (measured)**:

```
track.duration = 230，元素真实 duration = 30 → Player.duration() = 230
播到 30s 自然 ended → 进度显示 30/230 = 13.0%
seek(120) → 目标 120，浏览器钳到 30s → 立刻 ended
```

  Real-device path: a non-member account plays a VIP track → the progress bar reaches **13%** and "finishes", auto-advancing to the next song; dragging to the middle and releasing **immediately skips the song**.
- **Impact**: Progress display and dragging are **broken for every trial track**, and to the user it looks like "the player has a bug". Yet `player.js`'s comment says "trial playback stops naturally at 30 seconds, the user can tell from the badge" — what actually happens is the progress bar and the duration **do not match**, and a badge cannot fix broken dragging either.
- **Recommendation**: For trial, trust the element duration, and also trust the element when "metadata differs from element duration by > 5s":

```js
duration() {
  const elDur = this.el && isFinite(this.el.duration) ? this.el.duration : 0;
  const meta = this.track && this.track.duration;
  if (this.track && this.track.trial && elDur) return elDur;      // 试听：以元素为准
  if (meta && elDur && Math.abs(meta - elDur) > 5) return elDur;  // 元数据明显不对
  return meta || elDur || 0;
}
```

  Also label trial tracks explicitly in the UI (e.g. mark the right end of the progress bar "Trial").

### P-04 [medium] Every track change does a full `Store.save()` serialization (about 42 KB): 1.2.2's H-2 only half fixed

- **Location**: `app/js/player.js:715-718` (`pushHistory` + `save()` inside `playAt`), `app/js/store.js:244-252` (full serialization); compare `app/js/app.js:3182-3192` (the H-2 comment)
- **Cause**: The `save()` in `playAt` exists to persist `pushHistory`, but it reuses the **full** `save()`. 1.2.2's H-2 removed **one** entry point on the track-change chain (`syncModeButtons`), leaving the more inevitable `playAt` — the "runs on every change" entry point — in place:

```js
// player.js:715-718 —— 每次切歌无条件走
this.queueSet(list, i);
this.load(track, autoplay);
g.Store.pushHistory(track);
g.Store.save();          // ← 全量序列化 history(200) + onlineCache(60) + liked(300)
```

  And `pushHistory` itself has **60-second deduplication**, so most consecutive track changes actually change nothing.
- **Measured (typical size: 200 history + 60 cache + 300 liked)**:

```
单次 save() 序列化 43151 B ≈ 42.1 KB
100 次 stringify 36 ms → 单次约 0.36 ms（但 setItem 是同步写盘）
```

- **Impact**: Frame drops and main-thread blocking on track changes/rapid clicks — exactly what H-2 was meant to cure, yet the previous round understood it as "resolved".
- **Recommendation**: Have `pushHistory` return whether it really added an entry, and save only then:

```js
if (g.Store.pushHistory(track)) g.Store.save();
```

### E-15 [medium] The theme / performance segmented controls are "half ARIA": `aria-checked` is written but `role` is missing (measured, team lead recheck)

- **Location**: `app/index.html:402-404` (`#themeSeg`), `:429-431` (`#perfSeg`) — both **have no `role` / `aria-label`**; compare `:279-280` (`#segline` has `role="tablist"`), `:522-523` (`#qualitySeg` has `role="radiogroup"`); `app/js/app.js:1142-1167` (`syncSegAria` writes `aria-checked` uniformly)
- **Cause**: 1.2.3 claims "the theme, performance and quality segmented controls now have their roles", but `git diff 69ffb29..e3f1cd2 -- app/index.html | grep role=` only added `segline` and `qualitySeg`. And `syncSegAria` is **shared by all groups**; it decides between `aria-selected` and `aria-checked` based on `box.getAttribute('role') === 'tablist'`:

```js
const attr = box.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
...
el.setAttribute(attr, on ? 'true' : 'false');    // themeSeg/perfSeg 的按钮隐式角色是 button
```

  `aria-checked` **is not an attribute supported by `<button>`** (it belongs to `radio`/`checkbox`/`switch`/`menuitemcheckbox` etc.). So screen readers ignore it and validators report an ARIA error — **worse than not writing anything**: during acceptance "the aria attributes are present" looks right but is actually invalid.
- **Additional**: `#fadeSeg` (`index.html:539`) does not even go through `syncSegAria` (`app.js:4134` only does `classList.toggle`), and is not in `bindSegKeys` either → the keyboard cannot reach it at all.
- **Reproduction**: Inspect `#themeSeg button` in DevTools — it has `aria-checked="true"` but no `role`; with a screen reader (TalkBack/NVDA) the selected state cannot be perceived on this group.
- **Impact**: The theme/performance groups remain unusable for screen-reader users, while the acceptance checklist has "ARIA completed" ticked. Same shape as the "fake fixes" recurring in 1.2.2/1.2.3 — only this time it is "half added".
- **Recommendation**: Add the roles:

```html
<div class="segmini" id="themeSeg" role="radiogroup" aria-label="主题">
  <button role="radio" data-theme="dark">深</button>...
<div class="segmini" id="perfSeg" role="radiogroup" aria-label="画面性能">
  <button role="radio" data-perf="auto">自动</button>...
```

  Do the same for `fadeSeg` and add it to `bindSegKeys`'s groups (the `syncSegAria` dataKey branch needs `fade` too). **A more robust approach**: add a CI static check "anything with `class="segmini"` must have `role`", keeping this "half added" class out of the merge.

### E-16 [medium] Once `localStorage` is full, settings **never persist**, with zero notice (measured)

- **Location**: `app/js/store.js:244-252` (`save()`), `:257-266` (`saveProgress()`) — both have empty `catch`
- **Cause**: `QuotaExceededError` is swallowed silently: no log, no UI notice, no retry → "`S()` changed in memory, disk unchanged" can last the whole session. Compare the MIGRATE migration at `:184-187`, which **does** `Log.info`, showing the author knew this should be recorded.
- **Reproduction (measured)**:

```
save() 抛错? false | 日志条数: 0
set(volume, 0.9) 后内存 0.9（磁盘仍 0.5）
刷新页面 → 全部回旧值
```

  Manually: fill up localStorage in DevTools → change any setting → the UI looks normal with no notice at all → refresh → everything reverts to the old values.
- **Impact**: Exactly the hardest-to-diagnose experience problem of "settings lost on restart" — the user only sees "I set it and it changed back", while the developer finds no trace whatsoever in the logs.
- **Recommendation**: On first failure, `Log.err` + one toast, and set `_saveFailed` to prevent spamming:

```js
try { localStorage.setItem(KEY, JSON.stringify(state)); }
catch (e) {
  if (!_saveFailed) {
    _saveFailed = true;
    try { g.Log && g.Log.err('STORE', e, '设置写入失败'); } catch (e2) {}
    try { window.RippleApp && RippleApp.toast('设置无法保存', '本机存储已满，请清理', 'warn'); } catch (e2) {}
  }
}
```

  On failure it can also proactively slim down (`history` 200→100, `onlineCache` 60→30) and retry once.

### E-12 [low] The `#np` gesture does not handle `touchcancel`: after a system interruption the playback page keeps a leftover translateY offset (static inference)

- **Location**: `app/js/app.js:6333-6397` (only start/move/end); compare `:2424-2427` (the lyrics area **does** handle `touchcancel`)
- **Cause**: Swipe-down-to-dismiss writes an inline `transform` and resets it **only** on `touchend`. When the browser handles a notification-shade pull, edge back gesture, incoming call, or multi-touch interruption, it fires `touchcancel`, not `touchend`.
- **Reproduction** (real device): playback page → drag a short distance down from the top without releasing → pull down the system notification shade → return to the app → it stays at the half-dismissed position.
- **Recommendation**: Add a `touchcancel` listener and reuse the reset logic.

### E-13 [low] The 230ms delay for cover swipe track change has no sequence guard: two quick swipes switch two tracks (static inference)

- **Location**: `app/js/app.js:6308-6331`, `:6383-6388`
- **Cause**: Only inside the commit branch's `setTimeout(..., 230)` are `Player.next()/prev()` called and the transform **unconditionally** reset; the callback also reads the shared variable `_cvSign` (not a gesture snapshot). Two quick swipes both cross the threshold → two setTimeouts are queued → next is called twice, and the second drag's transform is wiped by the first callback.
- **Impact**: Consecutive swipes are the natural way to "skip several tracks", and they get amplified into double skips.
- **Recommendation**: Add a `_cvSeq` sequence guard + a gesture snapshot (every other async path in the same file has a sequence guard; only this one lacks it).

### E-14 [low] The sleep timer subtitle contradicts the real state for a long time: `#sleepHint` has only one write point

- **Location**: `app/index.html:560`, `app/js/app.js:5027-5031` (the only write point), `:4209` (`syncSettingsUI` only writes `#sleepVal`), `player.js:899-930`
- **Reproduction**: Set 15 minutes → kill the app → reopen: the main value shows the remaining minutes while the subtitle still says "off"; or after it fires, the subtitle still says "paused in N minutes".
- **Impact**: The same settings row simultaneously claims on and off, so the user cannot tell whether it took effect and sets it again, which restarts the countdown from the current time.
- **Recommendation**: Move it into `syncSettingsUI` and write it alongside `#sleepVal`.

### D-10 [low] Other desktop items (see DES.md for details)

- **DES-09**: `post()` does not check upstream business error codes, so 404/400 are returned to the frontend as success (this is how `personal_fm`'s 404 leaks through to the frontend).
- **DES-13**: `tauri.conf.json:26` `"csp": null` disables all content security policy, while the page renders text returned by upstream. The desktop build uses local file loading + lots of innerHTML, so at minimum a `default-src 'self'`-level CSP is recommended.
- **DES-14**: No single instance, no close-to-tray (see D-07).
- **DES-15**: `bridge.js:26` declares `const $$ = ...` and never uses it.
- **DES-17**: `README:18` requires `Rust 1.77+`, but tauri 2.12's actual MSRV is 1.90 (edition 2024).
- **DES-18**: `Cargo.toml` has 4 unused dependencies + `tauri-plugin-shell` not registered.
- **DES-19**: The `expect`/`assert!` in `weapi.rs:54/:64/:69` are potential panic points (unreachable with current inputs; they are "crash if the caller passes something wrong").
- **DES-20**: `netease.rs:141-148` has a piece of dead code that "fetches Set-Cookie once and immediately discards it".
- **DES-21**: `netease.rs:509`'s `use super::*;` is an unused import (`cargo test` warns).
---

## 3. Other aspects (consistency / docs / build / defense in depth)

### 3.1 "One list copied into several copies, then each goes its own way" — this repository's **number-one defect pattern** (still recurring this round)

The most concentrated theme of the 1.2.2 / 1.2.3 rounds is exactly this (5 quality tiers, 6 play modes, equalizer presets, mDNS whitelist). **This round, 1.3.0, adds four new instances of the same type**:

| # | List | Copy 1 | Copy 2 | Copy 3 | Consequence |
|---|---|---|---|---|---|
| 1 | **QR status code** | `app.js:1577` et al. 803 | `netease.js:256` whitelist **lacks 803** | Java/Rust comments say "803 means success" | **blocker: QR login completely broken** |
| 2 | **Upstream command path** | Java `v1/radio/get` | server.js `v1/radio/get` | **Rust `personal/fm`** | Desktop roam fallback fails (D-09) |
| 3 | **Upstream error code check** | Java `codeOf(r)==301` (changed by U-07) | server.js `includes('"code":301')` | **Rust `r.contains("\"code\":301")`** | Logged-out criterion missed (D-08) |
| 4 | **Home cache clearing** | `invalidateHomeCaches()` full | Login path misses `_recPlCache` | Logout path misses `_recPlCache` | After switching accounts, recommended playlists carry the old identity (E-07) |
| 5 | **Version number** | `version.json` single source | `tauri.conf.json` (synced by script) | **`Cargo.toml` / `Cargo.lock` unmanaged** | Desktop version drifts to 1.2.3 (D-02) |

> **Recommendation**: This can no longer be solved by "paying a bit more attention"; add **structural protection** — hoist these cross-platform/cross-location lists into single constants (e.g. `QR_STATE_CODES`, a `COMMANDS` path table) and write a "comparison test": for example, extract the literals for command names/paths/status codes from the three platforms' sources and compare the sets, failing CI when they differ. Such tests cost very little, pay off heavily, and permanently block classes 1/2/3.

### U-19 [medium] Remaining build / repository hygiene

- **BLD-09 / AND-16 [low, merged]**: `proguard-rules.pro`'s JS-bridge keep rule is **dead config** — neither build path runs a shrinker (`build-apk.sh` is javac→d8 with no shrinking; the Gradle path has `minifyEnabled false`), and the Java side uses no reflection (`getMethod`/`Class.forName`/`getDeclaredField` zero hits). **So the "proguard breaks the JS bridge" risk does not actually exist** (this is a clean item); but keeping a rule that never takes effect makes people think "the R8 scenario was considered". Recommendation: delete it, or state "currently not in effect" at the top of the file.
- **BLD-15 [low]**: `android/app/build.gradle`'s `syncWebAssets` declares no `inputs`/`outputs` → on the Gradle path, changing one line of Java re-copies the whole `app/`.
- **BLD-17 [low]**: `CONTRIBUTING.md` and its English version both tell contributors to run `./gradlew assembleDebug`, but the repo **has no Gradle wrapper** (`git ls-files | grep -i gradle` shows only 4 .gradle/config files, no `gradlew`, no `gradle/wrapper/`). This was **already reported in the 1.1.0 review** and still is not remediated.
- **BLD-18 [low]**: Both URLs in `.github/ISSUE_TEMPLATE/config.yml` are still `OWNER/REPO` placeholders, and the branch name says `master` (the default branch is `main`). A dead security-vulnerability entry point is especially bad.
- **BLD-19 [low]**: `pull_request_template.md` tells contributors to "manually edit `CACHE` in `app/sw.js`", which **directly contradicts** `CONTRIBUTING.md:68-75`'s "do not edit by hand, the script syncs it".
- **BLD-20 [low]**: `bug_report.yml`'s "where does the issue appear" dropdown lacks a desktop option, and the `placeholder` still says "1.0.0 · build 100".
- **BLD-24 [info]**: The inline comment at `.editorconfig:19` pollutes the value — `trim_trailing_whitespace` actually equals the whole string `"false   # 行尾两个空格是硬换行"`, so Markdown double-space line endings **are still trimmed** (while README has 1 place relying on it for a hard line break).
- **BLD-25 [info]**: `desktop-build.yml:257` relies on the GitHub-preinstalled `7z` with no `command -v` check.
- **BLD-26 [info]**: `desktop-build.yml`'s `pull_request.paths` lacks `'version.json'`.

### AND [medium] Remaining Android native layer items

- **AND-02 [high, already covered separately outside Section 1]**: **The embedded WebView login chain died completely in 1.3.0 but the whole thing is still there** — about 330 lines of Java (`MainActivity.java:752-1100`) + 3 bridge methods (`HttpBridge.java:152-185`: `login` / `loginClose` / `loginFinish`) with **zero calls**, while the header comment at `HttpBridge.java:26` still claims it is in use and `NeteaseClient.java:34-39` says "no longer opening the official login page in an embedded WebView" — the two comments contradict each other. `login` stacks a **second WebView** on the main Activity to load `music.163.com` and is still an `@JavascriptInterface` exposure point, directly conflicting with `HttpBridge.java:29-32`'s own wording "delete it when the frontend makes zero calls" (the previous round's J-07 deleted 4 methods by exactly that rule). **Recommendation**: Since QR is the only entry point, delete it cleanly (including the matching branches at `onDestroy:1661-1673` and `onBackPressed:1130-1133`).
- **AND-03 [high, J-03 not fixed]**: `window.__rippleMediaUnavailable` is **still undefined in the frontend**. `MainActivity.java:1376-1388` writes a full contract comment (parameters, timing, semantics, dedup advice), `:1389` really calls it, yet a grep across the whole `app/` directory gets **0 hits** (control group: `__rippleNativeResult` / `__rippleBack` / `__rippleLyricMoved` / `__rippleMediaCmd` / `__rippleMediaSeek` / `__rippleNotifyPerm` / `__rippleSystemTheme` / `__rippleViewport` **all have definitions**). The comment at `MainActivity:1376` says "keep the call for now, the frontend will register a function of the same name to receive it" — but the frontend never did. **The number-one improvement**: `applyMediaNotification` (`:1352-1410`) only takes the start branch when `!isRunning()`, and that path only happens when "the service is already gone but the page is still playing" — at which point the app is almost certainly in the background, and under targetSdk 34 a background `startForegroundService()` gets `ForegroundServiceStartNotAllowedException` thrown by Android 12+, and the subsequent `startService()` is restricted too. So "both fail → dead callback" **is not a corner case, it is the main trunk of this path**. Consequence: when background playback is restricted, the notification shade/lock screen/headset controls disappear entirely and **there is no notice at all**. The 1.2.3 CHANGELOG lists this as "part of the remediation", but in reality only the comment changed.
- **AND-04 [medium]**: Non-crash errors and real crashes **share the same 10-file retention quota**. `recordAsync` has **35 real call sites** (`LyricOverlay` 9 + `MainActivity` 19 + `PlaybackService` 7), all producing `crash-<stamp>-*.txt` and competing for `MAX_CRASH_FILES=10` eviction. J-11 only pulled trace/exit-info out into fixed names and **left `recordAsync` alone** → during an incident the quota fills up in seconds and the earliest real `uncaught-*` gets deleted. Recommendation: add a separate `error-` prefix and a separate quota.
- **AND-05 [medium]**: On cold start `readPreviousExit` reads up to 5 process traces on the **main thread** (`RippleApp:43` → `:113-123`, `getTraceInputStream()` reads to EOF with **no length cap**, a single trace can reach MB size). J-01/J-05 moved **disk writes** to the background (and the comments accurately state why), but **left disk reads on the main thread, and those are heavier** — the same class of problem recurring at a different entry point. Recommendation: move the whole block to a thread + cap a single trace at 256KB.
- **AND-06 [medium]**: `stopSelf()` **does not pass startId** (`:331`, `:519`). `onStartCommand` receives `startId` but never stores it. idleCheck/fgGiveUp finish asynchronously on the main thread → a new playback report has just brought the service up, and the old teardown stops it immediately. **Static inference, not reproduced on a real device**.
- **AND-07 [medium]**: After the MediaSession is created (`:146-172`) it **never calls `setSessionActivity`** — only the Notification got a `contentIntent`. Tapping the **body** of the lock-screen/media card cannot return to the app (only the buttons on the notification work). Static inference from official semantics.
- **AND-08 [medium]**: `LyricOverlay`'s long-lyrics comment promises "overflow scrolls as a marquee" (`:240`), but `grep -c setSelected` = **0**, and the window flags always include `FLAG_NOT_FOCUSABLE` (`:258` / `:516`) → it can never be selected/focused → `ELLIPSIZE_MARQUEE` does not scroll, so the actual behavior is a **silent hard clip**. Also, the `reposition` expression at `configure():156` is always true (dead boolean reasoning).
- **AND-09 [medium]**: The main WebView's `shouldOverrideUrlLoading` (`:413-437`) calls `startActivity` for any scheme without a `resolveActivity` probe. **The reviewer honestly downgraded it**: grep confirms `href="http` has zero hits in the page and `javascript:` appears only in comments and whitelist regexes → **there is no actual victim path today**; it is a defense-in-depth gap, not an existing defect.
- **AND-10 [low]**: `quote()` (`MainActivity.java:1104-1122`) does not escape **U+2028 / U+2029** (it only handles `c < 0x20`). These two are JS line terminators; if upstream text contains them, splicing it into a string literal for `evaluateJavascript` yields a `SyntaxError`, which surfaces in the frontend as "request timed out".
- **AND-11 [low]**: `show()` positions before `addView`, so enabling the lyrics overlay costs one extra cross-process `updateViewLayout` (not a functional error).
- **AND-12 [low]**: Various dead methods (`isShowing` / `isLocked` / `setLocked` / `recordMessage` / `netease()` etc., zero calls and no reflection possibility).
- **AND-13 [low]**: The comment at `CrashLog.java:322` still says "1.2.2 (122)"; version-number comment drift.
- **AND-14 [low]**: No adaptive icon (`roundIcon` and `icon` point at the same square image).
- **AND-15 [low]**: `build.gradle`'s `aaptOptions { noCompress 'mp3' }` does not match the actual resources.

### CORE [medium/low] Remaining core layer items

- **CORE-04 [medium]**: `cycleSetting`'s `indexOf(-1)` **directly switches off** the sleep timer from any non-canonical value; after `restoreSleep` restores (`sleepMin` was changed to the remaining minutes) this is inevitably hit.
- **CORE-05 [medium]**: The 401 copy is not in sync — `netease.js` still says "please use the latest server.js", while 1.2.3 already changed the authoritative wording to "refresh the page to re-issue" (1.2.2's S-03 **not remediated**, with git evidence).
- **CORE-06 [medium]**: `_reapplyEQ` does not clamp to ±12 while `setEQBands` does — the same custom curve produces different results on the two delivery paths.
- **CORE-07 [medium]**: `NUM_RANGE`'s convergence ranges do not match the UI slider ranges (`animSpeed` / `speed` / `lyricOffset`) — the wording drifts yet again. **Note**: The reviewer judged this direction to be safe (the clamp range is wider than the UI, the UI is a subset), so "selectable in the UI but cut off when saved" cannot happen.
- **CORE-08 [low]**: `netease.login()` / `loginCancel()` / `CALL_TIMEOUT.login` are **dead code** after the QR redesign (grep shows zero calls) — the frontend side of the same thing as AND-02.
- **CORE-09 [low]**: Persisted dead fields `lastIndex` and `queueIndex` are write-only, never read.
- **CORE-10 [low]**: `state.imports` is still a write-only list with no readers, and every `save()` serializes it in full.
- **CORE-11 [low]**: `index.html`'s `#npFrom` initial copy still says "sample music library" — 1.2.2's E-11 only cleaned the three JS places and **missed the HTML initial value** (the third copy of the same copy).
- **CORE-12 [info]**: `Log.flush()` has zero calls (dead code); there is no JS-side flush in the normal exit path.
- **CORE-13 [info]**: `netease.js:564` uses a bare `Log` while the rest of the file uses `g.Log` — if `log.js` load order changes it becomes a `ReferenceError`.
- **CORE-14 [info]**: `sw.js`'s `activate` deletes **all** non-current-version caches under the same origin (not limited to the `ripple-` prefix) — deploying another app on the same origin would delete its cache too.

### 3.2 Defense-in-depth summary (consistency between threat model and implementation)

**Where implementation and documentation largely agree** (this is the clean part): multi-level `.local` tightened (S-01 genuine fix), non-http(s) scheme rejection (S-05 genuine fix), Sec-Fetch `cors` semantics (S-06 genuine fix that codified the status quo), upstream path traversal (all of `../`, `%2e%2e`, `%2F`, `//`, absolute URLs rejected), static directory prefix check with separator, `/ncm/*` method restriction, body cap by real bytes, rate limiting by IP, token TTL and IP binding, startup argument validation, EADDRINUSE message in Chinese, atomic disk writes.

**3 places where the documentation wording needs fixing**:

1. `SECURITY.md:49-54`'s "about 6 devices coexisting" does not hold under measurement (S-01) — with IP-based bucketing the promiseable semantics is "2 slots per device".
2. `README.md:148`'s "mDNS and NIC IP are both whitelisted" is inaccurate given the premise that the project does not broadcast mDNS (S-08).
3. `SECURITY.md:17-22`'s "tries chmod on creation and reads back the mode for validation at startup" points, in the **first run** scenario, at a check that necessarily misses (S-04).

**Defenses worth adding**:

- For `tauri.conf.json`'s `"csp": null`, use a minimal policy instead (`default-src 'self'; img-src 'self' data: https:; media-src ...`) — the desktop build has lots of innerHTML and upstream text is untrusted.
- `exit 1` directly when `--data-dir` overlaps the static root (N-02).
---

## 4. Verification of 1.2.2 / 1.2.3 remediation authenticity (fake-fix special)

> Each of the previous two rounds found cases of "the comments and CHANGELOG both say it is fixed, while the logic never took effect". This round re-verified each one against source + git history, and **found no new fake fixes**.

### 4.1 1.2.2's 5 high items — all genuine fixes ✅

| Item | How verified | Conclusion |
|---|---|---|
| E-01 quality whitelist missing `hires` | Four-way comparison: `store.js` ENUMS.quality 5 tiers / `netease.js:10` LEVELS 5 tiers / `index.html:523` 5 `data-q` / `app.js:1937` QUALITY_TIERS main table | **Genuine fix** (all four identical) |
| E-02 play-mode whitelist missing one/seq/rand | `store.js` ENUMS.playMode 6 tiers vs `app.js:3159` MODES 6 tiers | **Genuine fix** |
| E-03 `#qualitySeg` 4 tiers vs 5 tiers gap | `index.html:523` now has 5 buttons (including `higher`, "Higher"); `app.js:4957` validates with `QUALITY_TIERS.some()` before writing | **Genuine fix** |
| S-01 mDNS whole-suffix wildcard | `server-security.js:30` tightened to `/^[a-z0-9-]+\.local$/`; measured `x.y.attacker.local` all rejected; new deny-direction cases added | **Genuine fix** |
| J-01 foreground service time limit | `PlaybackService.java:473-492` retries changed to 300ms/700ms (cumulative <1s); `:292-331` calls `settleForegroundBeforeExit` before exiting | **Genuine fix** |

### 4.2 1.2.3's 71 items — 12 sampled, all genuine fixes ✅

- **SW-01 [genuine fix]**: `app/sw.js:51` **completely avoids taking over** `/ripple-token.js` (no caching, no fallback), and the comment fully records why "Cache.put ignores HTTP cache semantics"; code-type requests return 504 offline instead of falling back to `index.html`.
- **J-02 [genuine fix]**: The first `mediaState` metadata now uses exponential backoff (no longer a fixed 260ms).
- **J-05 [genuine fix]**: `grep -c "CrashLog.record("` = 1 (only `showFatal` remains); synchronous main-thread disk writes are gone.
- **J-08 [genuine fix]**: `LyricOverlay.applyProgressFill` now captures `final TextView v` + re-checks the inner `v.getParent()`, leaving no NPE path.
- **J-10 [genuine fix]**: `clampY` added.
- **Permission cleanup [genuine fix]**: `ACCESS_NETWORK_STATE` / `WAKE_LOCK` / `WRITE_EXTERNAL_STORAGE` removed from the Manifest, with a comment arguing "never used in the whole project" (verified as valid).
- **Accessibility [genuine fix]**: `role="tablist"/"tab"/"radiogroup"` + `aria-selected`/`aria-checked` + roving tabindex + arrow keys/Home/End are all present (`syncSegAria` / `bindSegKeys`).
- **Contrast [genuine fix]**: `--text3` 5.32 in dark (3.22 last round), `--gold`/`--warn` 5.02/5.12 in light (1.38/1.84 last round), `--lyric-tr` 5.32/5.20 for both sets (no longer stacking opacity).
- **Fake-fix second fix [genuine fix]**: `restoreLast` takeover guard (sequence number incremented at the start + 5 checks + `try/finally`), search "load more" `appendChild`.
- **Token window 3→6 slots [partially fixed]**: The slots really did expand to 6, but **not closed** (S-01 newly found this round: a single source can monopolize them).
- **`.ripple-cookie.tmp-*` ignore [genuine fix]**: `git check-ignore` measured as a hit (`.gitignore:17-18`).
- **Doc cross-links [genuine fix]**: The 10 language cross-links across 5 doc pairs (zh/en) have 0 BAD.

### 4.3 1.3.0's own claimed remediation — verified item by item

| Claim in the 1.3.0 CHANGELOG | Verification conclusion |
|---|---|
| The desktop build's 20 commands aligned item by item with Java/server.js | **⚠️ Command names 22/22 aligned ✅** (verified by full-set difference), **but 1 real upstream path error**: `personal_fm` used `personal/fm` while the other two platforms use `v1/radio/get` (see D-09); 2 other paths are consistent across the three platforms but already 404 upstream (D-08); `recommend`'s 301 criterion is a form Java already deprecated |
| Rust weapi constants character-identical to Java/Node | **✅ True** (per-constant check passed; but the "9 fixed-vector tests" are actually 8) |
| Tauri permissions completed (window buttons clickable) | **✅ True** (capabilities contain 5 `allow-*`) |
| `data-tauri-drag-region="deep"` | **✅ True** (`bridge.js` uses `"deep"`) |
| Uppercase-letter allowlist on the comment path | **✅ True** (relaxed on the Rust side) |
| Zero-dependency QR encoder | **⚠️ Code is there, but v7–10 are defective and there are no tests at all** (G-02) |
| Unified QR login across all three platforms | **❌ Unusable** (G-01 blocker) |
| Four layout problems on the playback page | **✅ True** (`min-height:0`, `margin:8px auto 0`, `grid-template-rows` transition, vertical centering all present) |
| Window title bar does not cover the top of the page | **✅ True** (changed to a zero-height floating button, no `padding-top`) |
| Wide-screen information architecture converged | **✅ True** (`responsive.css:121` hides the three top-bar buttons; the sidebar really has 4 entries) **but** the ar ∈ [1.84,1.85) gap disables the whole set (U-01) |
| Third lyric line centered | **✅ True** (`responsive.css:358` `display:flex;justify-content:center`) |
| Collapsed-state logo centered | **✅ True** (`layouts.css:286` `justify-content:center`) |
| In-app notifications on by default | **✅ True** (`store.js:37` `inAppToast: true`) |
| Desktop hides phone-only settings rows | **⚠️ Partial**: the 4 rowId criteria are correct, but the two "status bar lyrics" rows are missed (D-06) |
| Cases 60 → 79 | **❌ Actually 60 → 63** (U-08) |
| Desktop artifacts released with the Release | **✅ True** (all 6 artifacts present in the Release) **but** README still says "not in Release" (U-07) |

---

## 5. Areas checked and clean (team lead recheck + segment self-reports)

This section lists the parts that were **verified and confirmed fine** — they are review output too, and they delimit the boundary for future maintenance.

### 5.1 Three-platform consistency (the most commendable part of this round)

- **Command names fully aligned across the three platforms**: The **22 commands** the frontend calls were extracted from `app/js/*.js` and compared one by one against the `match` arms in `desktop/.../netease.rs`, the `case` arms in `android/.../NeteaseClient.java`, and the `case` arms in `server.js` — **all four sets are exactly equal, both difference sets empty**. (Note: command **names** aligned ≠ upstream **paths** aligned; the latter has two problems, D-08/D-09.)
- **`song_url` parameters consistent across the three platforms**: `ids` wrapped in an array, `level` defaults to `exhigh`, `encodeType: flac`.
- **The three CSS copies are file-by-file diff identical** (`app/` / `android assets/www` / `desktop/dist`).
- **The build script correctly syncs `app/` → `android/app/src/main/assets/www`** (`build-apk.sh:65-67` does `rm -rf` then `cp -r`; the current diff is empty).

### 5.2 Frontend

- **id / delegation consistency**: A script compared 220 static HTML ids × 202 JS references; **only `#gridView` / `#listView` do not exist**, and `app.js:956/963` both have null checks plus a comment saying "compatible with SW old cached pages" — intentional backward compatibility, not a defect.
- **`[data-set]` consistent in three places**: All 16 keys exist in `DEFAULTS` (0 missing); `applyVars` / `onSettingChange` cover everything except `dynamicColor` (already reported as E-04) and `inAppToast` (toast reads it directly, no branch needed).
- **Slider min/max × NUM_RANGE**: `glassBlur` / `lyricSize` / `volume` are value-identical; the rest are "clamp range wider than the UI" (the UI is a subset), correct direction.
- **Panel toggles paired**: The six open/close pairs (queue / comments / eq / opt / sbTune / colorPicker) all manage the scrim + the panel's `.on` together; **all five close paths are present** (scrim tap, close button, `.grab` pull-down with `pointercancel` + `setPointerCapture`, back key, Esc).
- **Race guards**: `_plSeq` (including not clearing `_plCurrent` on failure and re-checking on cache refill), `_searchSeq`/`_searchSession` (clearing session on term change, stale dropped), `_resolveSeq` (A/B out-of-order), `_roamBusy`/`_heartBusy`, `_restoreSeq`+`_restoring`+`_restorePending` — all genuinely implemented, with comments matching the code.
- **innerHTML injection**: All data from NetEase Cloud/users goes through `esc()` / `safeCover()` (comment user/content, avatars, `e.message`, queue/row/card ids); `safeCoverUrl` only allows `http/https/relative/data:image`. **The only two omissions**: `carouselHTML`'s `data-pl`/`data-id` (E-10, no exploitable surface today), and `sbColor` (a local setting, not network-reachable).
- **`modal()` state machine**: `_modalStack` push/pop, `closed` idempotence, blur before remove, focus restore, `role=dialog`/`aria-modal`/`aria-labelledby`, Tab focus trap, scrim-tap close — all present (except E-04's Esc short circuit).
- **Toast channel**: The `inAppToast` entry short circuit correctly exempts `warn`/`check`; the dedup key includes type; stack limit 3; a single bottom toast with a 2500ms window consistent with `_exitHintAt`.
- **HSV color-picker conversion**: Round-trip `hexToHsv → hsvToHex` for all seven colors is **exactly equal**, no precision loss.
- **`prefers-reduced-motion`** both blocks present; **perf-low** all 13 element classes degraded; the `.ambient` parent's 76px blur removed; `will-change` on demand.

### 5.3 Styles / layout

- **All three layout fixes 1.3.0 claims really landed** (see 4.3).
- **Width-axis breakpoints are all adjacent with no gap and no overlap** (359/360, 599/600, 699/700, 1179/1180, 1499/1500) — **the only gap is on the aspect-ratio axis at 1.84–1.85** (U-01).
- **The `min-height:auto` grid overflow is thoroughly fixed**: across six viewport tiers, `.np-inner`'s `scrollHeight === clientHeight` before and after expansion (0 overflow), and `.np-lyricbox` and `.np-seek` do not overlap.
- **`.np-ctl` centering works**: at 1280 it spans 657–1117 while the right column is 631–1142, leaving 26/25px on both sides.
- **CSS variable difference set**: 59 definitions × 66 uses; apart from `--anim` (already documented in a comment) and the few listed in U-13, there are no dead definitions; the five "undefined" ones `--c`/`--cover-size`/`--ln-size`/`--lyric-size`/`--p` are all written by JS, so the chain is complete.
- **Class-name difference set**: 220 tokens, only 4 judged dead (U-13); all the rest have a producer — including the easily misjudged `.hi`/`.vip` (dynamic concatenation), `.c-art`/`.th`/`.pl` (parameterized), `.perf-low` (inline + perf.js), `.kb-open` (injected by MainActivity).
- **z-index monotonic with no conflicts**: 0/1/2/3/15/19/20/22/60/80-82/88-89/90/120, with window buttons at 99999 above np and modal.
- **`.np-sheet`'s collapse offset has a 40px absolute margin in both places**, and the `101%` top-peek pitfall is fully fixed.

### 5.4 Server

- **Host whitelist wiring unified**: Issuance (`tokenEndpointAllowed`) and authentication (`/ncm`'s `originAllowed`) both go through `sec.hostAllowed` / `sec.hostMatches` — the 1.2.1 "two decision sets drifting apart" is indeed eliminated.
- **Static directory prefix check with separator**: Measured `/../server.js`, `/..%2fserver-security.js`, `/%2e%2e%2f%2e%2e%2fserver.js` all return 403.
- **Malformed requests no longer kill the process**: `/%zz` → 400; feeding raw sockets `\x00\x01 garbage`, `PRI * HTTP/2.0`, a 20KB URL → 400/431, and **the process survives**.
- **`/ncm/*` method restriction**: `GET /ncm/status` → 405 + `Allow: POST, OPTIONS`. **Issuance endpoint**: `HEAD /ripple-token.js` → 405 + `Allow: GET`.
- **Two gates on upstream paths**: `x/../../../../user/level`, `x/%2e%2e/...`, `//evil.com/...`, `http://evil.com/...`, `x?y=1`, `x#frag`, `x\y`, `''`, `null`, `123` all return 400.
- **Body cap by real bytes**: 300KB body → 413 (`Buffer.byteLength`, not `length`).
- **Rate limiting by IP works**: 30 concurrent burst → 429 + `Retry-After`; token issuance at 30/min returns 429 from the 31st request on.
- **Token TTL and IP binding work**: With `RIPPLE_TOKEN_TTL_MS=10000`, measured 401 after 11 seconds; a token issued with `--interface 127.0.0.2` used from `127.0.0.1` → 401.
- **Startup argument validation**: `abc` / `0` / `65536` / `0x50` / `8e3` / `' 8080'` are all rejected with a Chinese message; `--data-dir` with a missing argument is rejected too; `EADDRINUSE` produces a Chinese message and exit code 1.
- **Atomic disk writes**: `saveCookie` / `saveTokenStore` both use tmp + rename, warn on failure, and the temp file is cleaned up.
- **Default `--data-dir` is safe**: The default is `__dirname`, `ROOT = __dirname/app`, no overlap — measured `/.ripple-token` → 404 under defaults.
- **The pure-function design quality of `server-security.js` is high**: No side effects, injectable `now`, `hostSet` passed in by the caller, tests can construct any boundary (worth keeping).
- **All 63 cases pass with no flakiness**: Two consecutive runs give identical results, about 465ms.

### 5.5 Android native

- **`onDestroy` teardown order, WebView destruction order (`stopLoading → about:blank → removeView → destroy`), and lyrics-overlay singleton cleanup are all correct**.
- **The renderer-crash `discardWeb`/`recreateWeb` handling is compliant** and has a fallback when it cannot proceed.
- **`NeteaseClient`'s JSON parsing is clean**: `status()`'s 4 chained calls wrapped in one try-catch, `search()` fallback uses JSON instead of `contains`, `codeOf()` numeric checks, bad ids skip only that one entry, `playlistTracks` guards against null.
- **`@JavascriptInterface` input validation is clean**: All 10 string parameters are parsed with fallbacks + clamped, `comments` id enforces `^\d+$`, `assertSafePath` blocks path traversal.
- **PendingIntent carries `FLAG_IMMUTABLE` in both places** (`contentIntent` / `cmdIntent`).
- **`network_security_config.xml` is in effect and consistent with the code**; the "loopback cleartext" opening currently has no user.
- **The Manifest's 5 permissions match `SECURITY.md`'s description**, and the arguments for the three permission removals were verified as valid.
- **`proguard-rules.pro` will not break the JS bridge** (neither path runs a shrinker; the JS bridge uses `addJavascriptInterface(obj, "RippleNative")`, and the object name is a string unaffected by renaming; the released APK's `classes.dex` contains all 11 classes — confirmed by unpacking).
- **The judgment not to recycle Bitmaps in `onTrimMemory` is correct**.

### 5.6 Build / repository hygiene

- **`sync-version.sh` idempotence is OK**: Rerunning with the version unchanged leaves all six files "already up to date, unchanged", with `git diff --stat` and `git status --porcelain` both empty (team lead independently reran and confirmed).
- **`sync-version.sh` parse-failure handling is OK**: Missing `version.json` / non-numeric `versionCode` / malformed `versionName` all `exit 1` instead of silently falling back; `sed_file()` really does assert for the two Java files.
- **`build-apk.sh` failure handling is solid**: Missing SDK/aapt2/android.jar exits 1 early; package injection failure is asserted; after linking it re-checks the output with `dump packagename`; **a missing `debug.keystore` errors out instead of generating a new key** (and gives the correct recovery command).
- **`build.yml`'s artifact globs match the real artifact names**, and **downloading the actually released `Ripple-1.3.0.apk` and unpacking it: the bundled `version.js` is `{code:130,name:'1.3.0'}` and `sw.js`'s `CACHE` is `ripple-130`** — fully consistent with `version.json` (the most convincing end-to-end verification on the Android chain).
- **`.gitignore` matches `git ls-files`, no sensitive files committed**: The only "suspicious" entry among the 101 tracked files is `android/debug.keystore`, and `.gitignore:6-11` explicitly comments that it **must** be committed (signing stability); `.ripple-cookie` / `.ripple-token` / `.tmp-*` are all ignored; `android/build-manual/` (2.5MB), `desktop/src-tauri/target/` (9.6MB), `desktop/dist/`, `assets/www/`, `gen/` all `git check-ignore` hits — **no build artifact is tracked**.
- **Both workflow YAMLs are syntactically valid**, trigger conditions parse correctly; of 53 real runs, the latest 10 all succeeded.
- **`build.yml`'s concurrency / permissions are correct**: Global `contents: read`, the release job alone has `contents: write` (least privilege).
- **The "artifacts download as a deep directory" pitfall in `desktop-build.yml` was correctly identified and handled**: The comments fully record the `merge-multiple` still-keeping-the-`bundle/`-prefix problem plus the lesson that "the first version's `dist/*.deb` glob found nothing and `fail_on_unmatched_files:false` let it pass silently"; `find` is used to gather recursively; `COUNT<5` fails hard. **This specific defect really is fixed** — measured deb/AppImage/exe are all in the Release.
- **All 7 images in `docs/screenshots/` exist and are correctly referenced by README (7 paths, 0 dead links)**.
---

## 6. Disproved false positives and downgrades (to avoid repeating next round)

During the review several candidates were **overturned by evidence** or **proactively downgraded**. They are listed separately here so the next round does not report the same things again — this is one of the most valuable legacies of the previous three reports.

| Candidate | Initial judgment | Verification result | Basis |
|---|---|---|---|
| Tapping "refresh QR code" repeatedly starts multiple polling chains | medium | **False positive, withdrawn** | `begin()`'s first line synchronously sets `refresh.hidden = true`, and `hidden = false` only appears in the branch where **every chain has returned (no more timer scheduled)**. Checked branch by branch: at any clickable moment there is no in-flight poll |
| Progress freezes completely when switching to the background | medium | **False positive, withdrawn** (mechanism written wrong) | `visibilitychange→hidden`, `pagehide`, and `beforeunload` **all** call `rememberProgress(true)`; it does not freeze completely. The real defect is something else (every automatic track change clears progress to 0 → E-08/P-02 direction) |
| `#gridView` / `#listView` reference nonexistent elements (would NPE) | medium | **False positive, withdrawn** | `app.js:956/963` both have `if (gv)` / `if (lv)` null checks, with a comment saying "compatible with SW old cached pages". This is **intentional backward compatibility** |
| The `#i-order` icon is dead code | low | **False positive, withdrawn** | Consumed by dynamically concatenating the play-mode name (`'i-' + m.icon`) — disproved last round, reconfirmed this round |
| The "window info" diagnostic row disappeared | info | **False positive, withdrawn** | It was merged into "app logs"; `winInfoText()` is still in use |
| **gapless "completely a no-op, prefetch never consumed"** | high (**team lead's initial judgment**) | **Corrected to "only takes effect in alternating scenarios"** | The team lead's initial judgment was too harsh. Rechecking `player.js:487`'s `if (el.src !== resolved)` showed that **in alternating scenarios (online↔local) the prefetch really is consumed implicitly and gapless genuinely works**; only "consecutive same-type" (the mainstream form) returns without prefetching because `_pickEl` resolves to the same element. core-rev initially also judged "the whole gapless is dead" and self-corrected after node measurement. **This is the most noteworthy self-correction of this round** |
| `personal_fm` path error = **blocker** | blocker (reviewer's initial judgment) | **Downgraded to high** | Both call sites (`app.js:3569`, `:4368`) are wrapped in `try/catch { list = [] }`, so nothing crashes; the real consequence is "the desktop roam fallback chain fails silently". A **silent functional degradation** rather than a crash, so high is more accurate |
| The `max-height:560px` block affects global layout | medium (reviewer's initial judgment) | **Downgraded to low** | The block's contents are **all scoped to `.np-*`** (the playback page) and do not touch the main UI layout. It only applies when the desktop window height is < 560px, and Tauri's `minHeight:480` does make that reachable, so it is kept but downgraded to low (U-03) |
| `TOKEN_KEEP_PREV` comment says 3 slots while there are actually 6 | Standalone item | **Merged into S-01's sibling item** | The comments at `server.js:373` and `:142-145` still say "3 slots" while `TOKEN_KEEP_PREV = 5` (6 slots total). Same origin as S-01, merged as doc drift |
| `proguard` may break the JS bridge | high (historic concern) | **Confirmed not to exist** | Neither build path runs a shrinker; no reflection on the Java side (`getMethod`/`Class.forName`/`getDeclaredField` zero hits); the JS bridge object name is a string |
| `fetch.server` / `curl -o` to a nonexistent directory | — | **Measured as true, kept** | `curl` measured rc=23; the same even if the target URL returns 200 |
| `--data-dir` pointing at `app/` exposes cookies | Considered for omission | **Kept as low (N-02)** | The default configuration is safe (measured 404), but it is a self-harm entry with zero warning |
| `AND-09` (`shouldOverrideUrlLoading` any scheme) | high (initial judgment) | **Downgraded to medium** | grep confirms `href="http` has zero hits in the page and `javascript:` appears only in comments and whitelist regexes → **there is no actual victim path today**; it is a defense-in-depth gap |
| `CORE-07` NUM_RANGE inconsistent with UI slider | medium (reviewer self-downgraded) | **Kept but noted as direction-safe** | The clamp range is **wider than** the UI (the UI is a subset), so "selectable in the UI but cut off when saved" cannot happen |

---

## 7. Graded summary table

### 7.1 Statistics by module (after deduplication)

| Sub-report (review segment) | blocker | high | medium | low | info | Subtotal |
|---|---|---|---|---|---|---|
| app.js first half `FA` | 1 | 2 | 5 | 2 | 1 | 11 |
| app.js second half `FB` | — | 2 | 7 | 2 | 1 | 12 |
| Core layer `CORE` (including second re-review) | 1 | 2 | 8 | 9 | 4 | 24 |
| Local server `SRV` | — | 3 | 11 | 2 | — | 16 |
| Android native `AND` | — | 2 | 6 | 6 | 5 | 19 |
| Styles/layout `CSS` | — | 2 | 4 | 9 | 2 | 17 |
| Desktop `DES` | — | 6 | 8 | 5 | 3 | 22 |
| Build/CI/docs `BLD` | — | 6 | 6 | 8 | 7 | 27 |
| Team lead independent (`qrcode.js` etc.) `G` | — | 2 | — | — | — | 2 |
| **Raw total** | **2** | **27** | **55** | **43** | **23** | **150** |

> **After deduplication**: `FA-01` / `AND-01` / `CORE-01` and the team lead's `G-01` are the same issue (QR 803) → 4 into 1; `DES-04` and the team lead's `D-01` are the same issue (pending leak) → 2 into 1; `DES-10` with `BLD-01` (Cargo version), `DES-11` with `BLD-03` (mkdir), `DES-06` with `G-01`, `AND-16` with `BLD-09` (proguard), `SRV-09` with `SRV-01` (token window), and `DES-01` with `DES-08` (upstream path 404) are each merged. **The final independent issues are given item by item in this report: 66 items — 1 blocker / 18 high / 35 medium / 12 low** (the remaining info-level and pure hygiene items are summarized by group).

### 7.2 By severity, "should this ship now"

- **blocker (1)**: Unified QR login across the three platforms (G-01) — **blocks 1.3.0's core new feature**. Add G-02 (qrcode v7+), and the login path has **two independent failures**: G-01 fixed, but with a longer unikey the QR code can still fail to render.
- **high (18)**, in three categories by nature:
  - **Feature unusable / wrong behavior (8 items)**: G-02 (qrcode v7+), S-01 (tokens contended into a wave of 401s), S-02 (stream break hangs), S-03 (logout gets resurrected), E-01 (failure permanently abandoned), E-02 (skeleton stays forever), E-03 (tapping hot search does nothing), E-04 (Esc cannot close the modal)
  - **Playback chain (3 items)**: P-01 (gapless only works in alternating scenarios), P-02 (replaying the same element does not reset to zero), D-09 (`personal_fm` path error breaks the roam fallback)
  - **Release / build chain (7 items)**: D-01 (pending leak), D-02 (Cargo version drift), D-03 (CI assertion always true), D-04 (missing mkdir), D-05 (tag points wrong), U-01 (breakpoint gap), U-02 (contrast)
- **medium / low (47 items expanded item by item in this report)**: Mostly "experience blemishes / documentation inconsistencies / local silent failures", which can be cleaned up with the next minor version. Among them, the four — **trial-track progress bar only reaches 13%** (P-03), **settings never persist once localStorage is full** (E-16), **half-ARIA** (E-15), **full 42KB serialization on every track change** (P-04) — are classified medium but are all directly perceivable by users, so fixing them in the second batch is recommended.

### 7.3 Defect density trend across three rounds

| Version | Items | blocker | high | Note |
|---|---|---|---|---|
| 1.1.0 | ungraded (about 60+) | — | — | First full round |
| 1.2.1 | 32 | 0 | 2 | First module split |
| 1.2.2 | 71 | 0 | 5 | Introduced "remediation authenticity verification" |
| 1.3.0 | **109** (raw 136) | **1** | **15** | **First round including the desktop build (+1181 lines of Rust/bridge) + first blocker** |

> **Reading the trend**: The main reason the count rose is **a larger review scope** (the desktop build is a brand-new module contributing 23 items on its own; 1.3.0 changed 1048 frontend lines and 477 CSS lines). **Looking purely at pre-existing modules** (frontend core, server, Android), defect density is flat or slightly lower than the previous two rounds, showing that 1.2.3's 71-item remediation was effective. But **the first-ever blocker** deserves attention in itself — it appeared in a "cross-layer contract" (frontend whitelist vs state machine), which is exactly the class that has repeatedly gone wrong in this repository's history.

---

## 8. Suggested fix roadmap

### First batch: must fix before shipping 1.3.1 (about 3 hours)

1. **G-01** Add `803` to the whitelist (1 line) + add a `login_qr` status-code test
2. **G-02** Add BCH(18,6) to the qrcode version information (12 lines) + add a real `zbarimg` decode test
3. **D-09** Change the Rust `personal_fm` path to `v1/radio/get` (1 line)
4. **D-05** `git tag -f v1.3.0 ecd1eaa && git push --force` (fix the already-published tag)
5. **D-01** Add `pending.delete(id)` to `bridge.js`'s success path (1 line)
6. **D-04** Add `mkdir -p release` to `desktop-build.yml` (1 line)
7. **D-02** Align `Cargo.toml` / `Cargo.lock` versions to 1.3.0 (2 places)
8. **E-01 / E-02** Home page "failure permanently abandoned" and "skeleton stays forever" (about 5 lines each)

> These 8 items total **under 60 lines** of change, but cover: core feature usability (1–3), release correctness (4, 6, 7), desktop stability (5), and first-screen experience (8).

### Second batch: ship together with 1.3.1 (about 1 day)

9. **U-01 + U-03** Fix the breakpoint gap in one go (add a `max-width` upper bound, do not just change numbers)
10. **U-02** Compute `--accent-ink` from contrast + delete that light-theme line
11. **E-03 / E-04** Hot-search delegation host, Esc short-circuit order (about 5 lines each; fixes two "tap and nothing happens")
12. **S-01** Bucket the token table by IP + update the `SECURITY.md` wording
13. **S-02 / S-03** Upstream stream-break settle + cookie epoch
14. **P-01 / P-02** Actually wire up gapless (or drop the switch) + reset `currentTime` to zero
15. **D-03** Move the CI assertion before assembly
16. **U-06** Add assertions to the two sed calls in `sync-version.sh`
17. **U-07 / U-08** README release status, case count (pure docs, fastest to change — stop delaying)

### Third batch: next minor version (about 3 days)

18. **AND-02** Delete the dead WebView login chain (about 330 lines of Java + 3 bridge methods)
19. **AND-03** Register `__rippleMediaUnavailable` in the frontend (about 15 lines)
20. **E-05 ~ E-09** Panel bubbles, next track, cache clearing, queue keyboard access, settings-row keyboard access
21. **U-04** Add styles for `.segline` (none in 5 versions; affects the library page's first screen)
22. **S-06 / S-10 / S-12** IPv6 determination, upstream response cap, NUL path 400
23. **S-13** Split `server.js` into a `createServer()` factory + add HTTP e2e
24. **U-13 / U-17** Dead CSS / dead config cleanup

### Fourth batch: technical debt (sustainable)

25. **Introduce a "list consistency" CI check** (see the recommendation in 3.1) — this is the **highest return on investment** structural protection for this repository, and it permanently blocks defect classes 1/2/3
26. **U-11** Decide the fate of eslint/prettier (both configs are dead right now)
27. **Rest of U-19**: Gradle wrapper, issue template placeholders, PR template contradiction, editorconfig comment pollution

---

## 9. Review method and boundary statement

### 9.1 Confidence grading of this report

- **Measured**: Actually run and verified on this machine (node scripts, `zbarimg` decoding, real server + mock upstream, headless Chrome CDP, `git`/GitHub API queries). **Conclusions can be taken directly**.
- **Team lead recheck**: After the reviewer reported it, the team lead went back to the source and re-verified item by item (including recomputing with scripts). All blockers/high in this report are of this class or measured.
- **Unlabeled**: Static analysis (line-by-line reading + cross-file grep in both directions). **Code paths are certain, but not verified on a real device**.
- **Static inference** / **Unconfirmed**: Explicitly labeled in the item.

### 9.2 Parts that could not be verified (honest statement)

1. **The Java layer could not be compiled**: This machine has **no JDK / Android SDK / real device**, so all 5307 lines of Java are static analysis — "does it compile" depends on manually checking that symbols exist, and runtime behavior depends on reasoning from reading. AND-06/07/08 are static inference.
2. **The Rust layer could not be fully compiled**: This machine has `cargo`/`rustc`, but `/sdcard` is `noexec`, so `cargo build`'s build scripts cannot execute (`desktop/README.md` records the same environment fact). weapi encryption was verified indirectly through "reimplementing the same algorithm in node and checking constant by constant"; the full binary was not run.
3. **GitHub Actions log bodies cannot be read**: Only job/step `conclusion` is readable, not step stdout. So D-04's "did this historically really cause a missing APK" is marked unconfirmed (the current code defect is certain).
4. **The qrcode's real-device scan was not verified**: `zbarimg` (a mature decoder) was used instead of a real camera; this is much stronger than a "structural test" but is not equivalent to "the NetEase Cloud app on a phone can scan it".
5. **Old WebViews (minSdk 24 / Android 7)**: `color-mix` (26 places) / `:has` (5) / `linear()` (20) / `@property` (3) are all supported in Chrome 159; how they actually fail visually on old WebViews cannot be confirmed on this machine.
6. **Tauri's real WebView2 / WebKitGTK**: The bridge-injected CSS was only layer-simulated, not verified in a real window.
7. **Foldable `horizontal-viewport-segments:2`**: No real dual-screen environment; only confirmed that the selector exists.
8. **Quantifying animation frame drops**: No GPU / frame-time sampling capability.
9. **Whether the 7 screenshots in `docs/screenshots/` represent the 1.3.0 UI**: Text means cannot judge image content — 1.3.0 heavily changed the layout (left nav bar, immersive title bar), so re-shooting a set is recommended.
10. **The actual contents and password of `android/debug.keystore`**: `apksigner verify --print-certs` requires the Android SDK.

### 9.3 Review discipline

- The repository was **read-only** throughout: `git status --porcelain` was empty at the end of every review segment, and HEAD stayed at `4ef66f3`.
- All verifications requiring a running service used **a copy + a `/tmp` data directory + a non-default port**, and were cleaned up afterwards (including the temporary test directory, which has been deleted).
- All verifications requiring build scripts were `cp -a`'d to a `/tmp` copy and run there, never polluting the workspace.
- Every finding went through the **"reverse grep to find consumers"** step — in this repository's history 4 false positives all stemmed from "judging code dead by grep without checking dynamically concatenated consumers", which this round specifically avoided (see Section 6).

---

## 10. One-sentence summary

> **1.3.0 is a version of decent quality**: The 71 remediation items of 1.2.3 were verified to be essentially all genuine fixes, command names are fully aligned across the three platforms (22/22), the desktop build was built from scratch with weapi encryption byte-identical to the other two platforms, and test coverage is on par with previous rounds.
>
> **But its core new feature (unified QR login across the three platforms) is blocked by one line of whitelist** — `codeOk` in `netease.js:256` misses `803`, and that module has a second independent defect in `qrcode.js` version 7+. The two compound, producing "scan → confirm → spinner forever → QR code expired" (the former is the blocker; the latter only triggers when the unikey is long enough to land on version 7+).
>
> **The most worthwhile thing is not to fix these items one by one, but to add a "list consistency" CI check** — the number-one defect pattern across three consecutive review rounds is "one list copied into several copies, then each goes its own way" (this round added 5 more: QR status code, upstream path, error-code criterion, cache clearing, version number). Hoisting such lists into single constants with a comparison test costs very little and pays off permanently.

---

*Report generated: 2026-11-22 · Review target `4ef66f3` (1.3.0 / 130) · 8 module review contexts + team lead item-by-item recheck*
