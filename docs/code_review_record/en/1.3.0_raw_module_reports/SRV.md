# server Layer Review Results

- Review target: `/sdcard/DSHBox/ripple` (git HEAD `4ef66f3`, version 1.3.0)
- Scope: `server.js` (1148 lines, read through line by line in 4 passes), `server-security.js` (231 lines), `tests/server-security.test.js` (405), `tests/lrc.test.js` (319), `tests/run.sh`; cross-checked against README.md / SECURITY.md / CHANGELOG 1.2.3+1.3.0 / `app/js/netease.js`
- Method: line-by-line read through + **actually starting the service and measuring** (non-default ports 18080/18083/18084/18088/18089, `--data-dir` isolation) + a self-built HTTPS mock upstream (replacing `HOST` in a **copy**, **no file in the repo was modified**) + a pure-function assertion script for `server-security.js`
- Baseline: `bash tests/run.sh` = **63/63 passing** (reproduced by measurement)

---

## Summary

The three 1.2.3 remediation items in the server layer (`.local` multi-level tightening, non-http(s) scheme, `cors` semantics) are all verified as **real fixes**, and the pure-function quality of `server-security.js` and its tests are good. But this round still found **3 high, 11 medium, 2 low**, concentrated in three directions:

1. **The token rotation window is wide open to unauthenticated sources** (SRV-01): any LAN device can issue tokens repeatedly without any token, all 6 slots get filled by a single source, and devices holding a login session are pushed out of the window → wholesale 401s. The "about 6 devices can coexist" claim in SECURITY.md does not hold under measurement.
2. **Two unbounded waits and a state mix-up in the request forwarding chain** (SRV-02 `ncmPost` never settles when the upstream truncates; SRV-03 Set-Cookie is still written to disk when the client has already disconnected, resurrecting "log out").
3. **Zero tests for `server.js`'s HTTP behaviour** (SRV-13): 0 of the 63 cases touch server.js, yet the "drift between the issuing endpoint and the auth endpoint" that actually caused an incident only matters end-to-end over HTTP; separately, 3 places have "test input shapes that do not match the real code path", which makes tests green while production is wrong (the IPv6 case in SRV-06 is typical).

**The 7 that should be fixed first**: SRV-01 (unauthenticated crowding of the token window), SRV-02 (upstream stream death hangs), SRV-03 (log out resurrected), SRV-14 (unbounded accumulation of the upstream response body, 1.4GB RSS with two concurrent requests, measured), SRV-04 (first start never reports 0600 permissions, reproduced on the real /sdcard), SRV-06 (IPv6 Host decision contradicts its own copy), SRV-13 (zero tests for HTTP behaviour).

---

## Findings

### SRV-01 [high] The token rotation window is open to unauthenticated sources: a single device without a token can hammer 6 times and push every other device's token out (measured)

- Location: `server.js:184` (`TOKEN_KEEP_PREV = 5`), `:185` (`TOKEN_ISSUE_PER_MIN = 30`, counted per IP), `:230-238` (`issueToken` global `unshift` + `slice`), `:374-377` (`issueTokenLimited` key is `ip|tok`), `server-security.js:150-169` (no bucket isolation in the token table)
- Cause: the token table is **a single global table** (6 slots, 1 new + 5 previous), while issuance rate limiting is **30 per minute per source IP**. Combined, that means: any source, within its own quota of 30, can hammer 6 times and fill the entire table with its own tokens, pushing every other source's tokens out via `slice(0,6)`. The issuing endpoint itself requires no token — the only 403 gate is `browserSignalOk`, and it **only requires that this one header `Sec-Fetch-Mode` exists with a legal value** (see SRV-05), so spoofing costs nothing.
- Reproducible (measured, service on 18080):

```bash
# 1) 合法设备（源地址 127.0.0.9）正常拿令牌
LEGIT=$(curl -s --interface 127.0.0.9 -H 'Host: localhost:18080' \
  -H 'Sec-Fetch-Site: same-origin' -H 'Sec-Fetch-Mode: no-cors' \
  http://127.0.0.1:18080/ripple-token.js | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
# 2) 另一个来源（127.0.0.55）连刷 6 次，不带任何令牌
for i in 1 2 3 4 5 6; do curl -s -o /dev/null --interface 127.0.0.55 \
  -H 'Host: localhost:18080' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: no-cors' http://127.0.0.1:18080/ripple-token.js; done
# 3) 合法设备现在 401
curl -s -o /dev/null -w '%{http_code}\n' --interface 127.0.0.9 \
  -H 'Host: localhost:18080' -H 'Origin: http://localhost:18080' \
  -H "X-Ripple-Token: $LEGIT" -d '{}' http://127.0.0.1:18080/ncm/status
```

  Measured output (`攻击前 legit=200` → 6 rounds of hammering → `攻击后 legit=401`), and the persisted `.ripple-token` content is
  `6 tokens, ips: ['127.0.0.55' ×6]` — the whole table has been monopolised by a single source.
- Impact:
  ① **Availability**: any device/process on the same subnet (no login, no token needed) can make devices that are playing music return wholesale 401s, and the frontend **does not re-issue automatically** on 401 (it only fetches a token once at page load, `app/index.html:825`), so the user must refresh the page by hand. An attacker can hammer on a timer, making even the refresh useless.
  ② **Doc drift**: `SECURITY.md:49-54` and `server.js:177-183` both say "at most about 6 'device + page' pairs refreshing alternately can still coexist", while measurement shows "1 unauthenticated source alone can monopolise all 6 slots" — the two mean the opposite.
  ③ This item is exactly **S-02's remediation not closed**: 1.2.3 moved slots 3 → 6, pushing "the third device evicts the first" out to "the seventh device", but **did not handle "a single source can monopolise the window until no device survives"**.
- Recommendation: bucket the token table by source IP (each IP keeps its own 1..N), or limit "one source instantly filling everything" inside `issueToken`. The minimal change is to make the table a `Map<ip, token[]>`:

```js
const tokenMap = new Map();           // ip -> [{t, exp}]，新的在前
function issueToken(ip) {
  const me = normIp(ip); const now = Date.now();
  const arr = (tokenMap.get(me) || []).filter((e) => now < e.exp);
  const t = crypto.randomBytes(16).toString('hex');
  arr.unshift({ t, ip: me, exp: now + TOKEN_TTL_MS });
  tokenMap.set(me, arr.slice(0, TOKEN_KEEP_PREV + 1));   // 窗口按设备算，不是全局
  saveTokenStore();
  return t;
}
```
  Also cap the **number of live tokens per single IP** (e.g. 2), otherwise one device opening 6 tabs will still evict each other.
  If the global table is kept, at least change the semantics of `TOKEN_ISSUE_PER_MIN` to "at most 1 issuance globally per N seconds", so that 6 hammer hits need at least 6 window periods instead of completing instantly.

### SRV-02 [high] When the upstream response dies mid-stream, `ncmPost` never settles and the request hangs until the client times out; the server has no timeout reclamation (measured)

- Location: `server.js:484-545` (`ncmPost`), `:509-539` (only `res.on('data')` / `res.on('end')` are listened to, **no** `res.on('aborted')` / `res.on('error')` / `res.on('close')`), `:541` (`req.setTimeout(18000, ...)`)
- Cause: `req` from `https.request` only fires `'error'` during the request phase; in the response phase, if the upstream half-closes the TCP connection (`socket.destroy()` after sending the headers and part of the body), Node fires `'aborted'` + `'error'` on **`res`**, but the code only attaches `res.on('data')` and `res.on('end')` — neither fires, so the Promise **never resolves and never rejects**. `req.setTimeout` is a **socket idle** timer and does not fire on the "headers received, stream hard-cut" path (measured: still not fired after 18 seconds).
- Reproducible (measured):

```bash
# mock 上游：先写 {"partial": 再 destroy socket（见 /tmp/srvtest/up3.js 的 abort 模式）
echo abort > /tmp/srvtest/mode
curl -s -m 45 -o /dev/null -w '[%{http_code}] rc=%{exitcode}\n' \
  -H 'Host: 127.0.0.1:18084' -H 'Origin: http://127.0.0.1:18084' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk4)" -d '{}' \
  http://127.0.0.1:18084/ncm/search
```

  Measured: `[000] rc=28` → **curl times out by itself after 45 seconds**, the server returns neither 502 nor 200; the server log has not a single line (`srv4.log` is silent). The same logic replicated in a standalone 30-line script (`/tmp/srvtest/probe3.js`) likewise fails to settle for 25 seconds.
- Impact:
  ① **Users**: on weak networks / upstream jitter / NetEase Cloud edge disconnects, search, opening a playlist, and playback address resolution can all "spin until the frontend timeout (20-30 seconds)" instead of failing fast and retrying; this path is now **longer than the frontend timeout**, so every time you wait out the full frontend budget.
  ② **Server**: every hung request keeps the `<closing>` closure, the accumulated `data` string and the socket in memory, with no reclamation path; long runtime + mobile networks → slow memory and fd leaks (the keep-alive agent for the same `HOST` does not reclaim hung sockets).
  ③ This is the root of the missing "error code mapping": an upstream stream death should map to 502, and right now there is not even an error.
- Recommendation:

```js
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => { /* ...原逻辑... */ });
      /* 上游中途断流：'aborted'/'error' 只会在 res 上出现，且 'end' 不会再触发 */
      res.on('error', (e) => reject(e));
      res.on('aborted', () => reject(new Error('upstream aborted')));
      res.on('close', () => {
        if (!res.complete) reject(new Error('upstream closed early'));
      });
    });
    req.on('error', reject);
    req.setTimeout(18000, () => req.destroy(new Error('timeout')));
    /* 整体兜底：socket idle 计时覆盖不到「已收头部后断流」，这里再压一个硬上限 */
    const guard = setTimeout(() => req.destroy(new Error('upstream timeout')), 25000);
    req.on('close', () => clearTimeout(guard));
```
  Also recommend wrapping `ncmCall` in an outer `Promise.race` hard timeout (e.g. 25s) kept in the same order of magnitude as the frontend `CALL_TIMEOUT` (`app/js/netease.js:55-69`, 20-60s), so that the frontend does not time out first while the server is still running.

### SRV-03 [high] Set-Cookie is still written to disk after the client has disconnected: after the user taps "log out", in-flight requests resurrect the session, directly contradicting the code comment (measured)

- Location: `server.js:514-536` (unconditional cookie write inside `res.on('end')`), `:962` (the `closed` flag), `:988` / `:999` (`closed` is only checked when **writing the response**), `:594-595` (`logout` clears `cookieJar` and writes to disk)
- Cause: the comment at `server.js:987` explicitly says "return directly after disconnection: do not write a response, **and do not let the upstream's Set-Cookie overwrite the user's current session**", but `closed` is only checked in the **response-writing branch** of `req.on('end')`; cookie merging and disk writing happen in the `res.on('end')` callback inside `ncmPost`, and that closure **cannot see `closed` at all**, nor is there any "discard if logged out" protection. So the order becomes: a slow request is in flight → the user logs out, clearing `cookieJar` and writing to disk → the slow request's Set-Cookie comes back → `cookieMap(cookieJar)` (empty) → adds `MUSIC_U=...` back → writes to disk → **the login session is resurrected**.
- Reproducible (measured, with the mock upstream delaying `cloudsearch` 2.5s before returning `Set-Cookie: MUSIC_U=RESURRECTED`):

```bash
# 初始 cookie 文件: MUSIC_U=OLDVAL; __csrf=C1
curl -s -m 15 -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{"keywords":"x"}' \
  http://127.0.0.1:18085/ncm/search > /dev/null &
sleep 0.5
curl -s -H 'Host: 127.0.0.1:18085' -H 'Origin: http://127.0.0.1:18085' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk5)" -d '{}' http://127.0.0.1:18085/ncm/logout
cat /tmp/srvtest/d6/.ripple-cookie     # 立刻读：为空（退出成功）
wait; sleep 2.6
cat /tmp/srvtest/d6/.ripple-cookie     # 2.6s 后：MUSIC_U=RESURRECTED; __csrf=CSRFX
```

  Measured output: `退出后立即: []` → `搜索回来之后: [MUSIC_U=RESURRECTED; __csrf=CSRFX]`, and `ncm/status` subsequently returns `profile:{userId:99}` again (the frontend shows "still logged in").
- Impact: the real trigger is "tapping log out while a request is in flight" — and the home page **does issue requests concurrently** (4 serial requests for daily recommendations + recommended playlists + charts + status), and with the player left open there are background requests constantly. The user sees "logged out" then it pops back into the logged-in state by itself, or someone else who gets the device after logout can still use the login session. This item also makes the security promise "the cookie file is empty after logout" untrue in terms of timing (plaintext `MUSIC_U` gets written back to disk).
- Recommendation: turn "has the user logged out" into a global version number that `ncmPost` can see, and compare it before merging Set-Cookie; have logout increment the version:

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
  if (epochAtStart !== cookieEpoch || closed) return;   // 登出过 / 客户端已走 → 丢弃这次 Set-Cookie
  /* ...原合并逻辑... */
});
```
  Note that `closed` must go into this check as well — right now `closed` blocks the response but not the disk write, which is exactly where this item contradicts the comment.

### SRV-04 [medium] The 0600 permission warning never appears on "first run", and first run is exactly when the hint matters most (measured)

- Location: `server.js:246-248` (at startup, `checkSecretMode(TOKEN_FILE)` right after `loadTokenStore()`), `:379-386` (same for `COOKIE_FILE`), `:1104-1129` (`reportDataDir()` runs in the `listen` callback), `:255-266` (`checkSecretMode` is only called once at startup)
- Cause: both `checkSecretMode` and `reportDataDir` run during **startup**, while these two files are **created only at runtime** (the first token issuance / the first Set-Cookie received). On first start `fs.statSync` throws → `checkSecretMode` returns immediately (no warning), and `reportDataDir` prints "not created yet". Afterwards the files get created and the `chmod` has no effect on fuse, but **nothing ever re-checks the mode again** (`saveTokenStore` / `saveCookie` only warn when the write fails; they do not check the mode). So the promise "if chmod does not take effect, warn loudly" is only honoured on the user's **second start**.
- Reproducible (measured): the output of `node server.js 18080 --data-dir <新建空目录>` contains only

```
    .ripple-cookie  尚未创建
    .ripple-token  尚未创建
```

  After issuing a token, `stat -c '%a' .ripple-token` is `600` (/tmp behaves normally); on `/sdcard` it would be `660`, yet **there is no warning at all** (because `checkSecretMode` has already run and returned early).

  **Fully reproduced through two rounds on this machine's real fuseblk (`/sdcard/DSHBox/.rvtest`)**:

```bash
# 第一轮：全新空目录
node server.js 18091 --data-dir /sdcard/DSHBox/.rvtest
# 输出只有： .ripple-cookie 尚未创建 / .ripple-token 尚未创建   —— 零告警
curl -s -H 'Host: 127.0.0.1:18091' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18091/ripple-token.js > /dev/null
stat -c '%a %n' /sdcard/DSHBox/.rvtest/.ripple-token     # → 660（chmod 果然无效）
# 第二轮：重启同一目录
node server.js 18091 --data-dir /sdcard/DSHBox/.rvtest
# 输出： .ripple-token  0660  ✗ 不是 0600  +  完整的两段权限告警
```

  That is: **the permissions really do not take effect, and the warning really does wait until the second start** — both demonstrated on a real device. The statement at `SECURITY.md:17-22` — "tries chmod on creation and reads the mode back for verification at startup, printing a warning if it does not match" — points, in the first-run scenario, at a check that **necessarily misses**.
- Impact: on the target platform (Android `/sdcard`, fuseblk), a user is in the "session file 660, readable by anything on the device" state from the very first run yet gets no hint, while the docs promise one. The moment the warning is really needed (a new user's first start) is exactly the only moment it does not appear.
- Recommendation: move the `checkSecretMode` call to **after every disk write** (one call each after the `chmodSync` in `saveTokenStore()` / `saveCookie()`, or warn once using an "already warned" flag), and add a runtime warning alongside `reportDataDir`:

```js
let warnedMode = false;
function checkSecretMode(file, force) {
  if (warnedMode && !force) return;
  /* ...原逻辑，mode===0o600 时 return，否则 warn 并 warnedMode = true... */
}
function saveCookie() { /* ...原逻辑... */ try { checkSecretMode(COOKIE_FILE); } catch (e) {} }
function saveTokenStore() { /* ...原逻辑... */ try { checkSecretMode(TOKEN_FILE); } catch (e) {} }
```

### SRV-05 [medium] The minimum bypass cost at the token-issuing endpoint is "one request header": sending only `Sec-Fetch-Mode` is enough to issue a token (measured)

- Location: `server-security.js:118-140` (`browserSignalOk`), `server.js:1020-1059` (the issuing branch)
- Cause: `browserSignalOk`'s decision chain is "reject only if all three are absent" → "site must be same-origin" → "mode must be in the allowlist" → "mode ∈ {no-cors,cors,navigate} returns `true` directly". So **sending only `Sec-Fetch-Mode: no-cors` with no Site / Origin / Referer** is enough to issue a token: `site` is empty so the second gate is skipped, `mode` is legal, and the third gate's `mode === 'no-cors'` lets it straight through; `sameOriginRef` is never used at all.
- Reproducible (measured):

```bash
curl -s -H 'Host: 127.0.0.1:18080' -H 'Sec-Fetch-Mode: no-cors' \
  http://127.0.0.1:18080/ripple-token.js
# → window.RIPPLE_TOKEN="4f97e727874ac0bdce94fbb54f51a6dc";
curl -s -H 'Host: 127.0.0.1:18080' -H 'Sec-Fetch-Mode: navigate' \
  http://127.0.0.1:18080/ripple-token.js
# → 同样签发
```
  Only junk values such as `Sec-Fetch-Mode: websocket`, or "none of the three present", are rejected.
- Impact: `SECURITY.md:56-63` and README:151-153 already honestly admit that "a program on the same machine can forge request headers to get a token", so this does not constitute a **new** threat-model hole (the documented wording is correct). But it makes SRV-01 require no technical skill at all: you do not need two headers, one is enough; and **the tests froze this status quo as "S-02 status-quo freeze", except what was frozen is the site+mode combination**, so the minimal bypass (mode alone) has no case and tightening the `mode` allowlist in future will not turn the suite red.
- Recommendation: since the threat model already admits forgery, **this decision block now has only one use left — blocking blind cross-site requests** — and "mode alone" **does not exist** in a real browser (a browser issuing `<script src>` always sends site together with a no-cors site value). So change that `return true` for `mode === 'no-cors' || 'cors' || 'navigate'` into `return !!site || !!sameOriginRef`, making the decision at least require "a Site, or an Origin/Referer". Real browsers are unaffected and the forgery cost rises from 1 header to 2. Also add two **rejection-direction** cases to the tests ("mode only → reject", "mode=navigate only → reject"); right now there are none.

### SRV-06 [medium] The IPv6 NIC's Host decision contradicts its own copy: the addresses listed on the 421 page still return 421 when followed (measured)

- Location: `server.js:292-300` (`allowedHosts()` puts the **bare address** from `i.address` into the set, e.g. `fe80::...`, `240e:...`), `server-security.js:37-41` (`hostKey` keeps the brackets for `[..]`), `:44-52` (`hostIsAllowed`), `server.js:325-333` (`urlFor` builds `[addr]:port` links), `:1131` (`listen(PORT, '0.0.0.0')`, IPv4 only)
- Cause: the allowlist stores bare IPv6 (`240e:565:...`), while the Host a browser/client sends is always bracketed `[240e:565:...]:18080`. `hostKey` for `[..]` returns the **bracketed** `[240e:...]`, which never equals the bare address in the set → all IPv6 access gets 421. Meanwhile `hostRejectBody` (`urlFor`) splices those addresses into `http://[240e:...]:18080/` and lists them in the 421 body, telling the user "currently allowed Hosts" — **following that line still gives 421**. And `listen('0.0.0.0')` does not listen on IPv6 at all, so `[::1]` cannot connect either.
- Reproducible (measured):

```bash
curl -s -H 'Host: [240e:565:2372:cfd2:a024:c2ff:fe92:a751]:18080' -o /dev/null -w '%{http_code}\n' \
  http://127.0.0.1:18080/            # → 421（该地址就在 allowedHosts() 里）
curl -sv 'http://[::1]:18080/' 2>&1 | head -3
# → connect to ::1 port 18080 failed: Connection refused（服务只监听 0.0.0.0）
curl -s -H 'Host: evil.com' http://127.0.0.1:18080/ | head -20
# → 421 正文里列出 240e:...:18080 / [::1]:18080 的「可用链接」，全部无效
```
  It is equally reproducible at the pure-function level (`/tmp` assertion script output):
  `[fe80::1]:8080 => true` (the bracketed form hand-added in the test) but `fe80::1 => false` (the form the real code adds);
  with a real set constructed by measurement, `[240e:...]:18080 -> false` and `240e:... -> true`.
- Impact: ① on dual-stack setups, a user accessing via "the IPv6 address shown in the network panel" gets 421 forever, and the alternative address the 421 body offers is wrong too, so the user cannot rescue themselves (the very design purpose of the 421 copy at `server.js:314` is "the user can work out how to access it themselves"); ② the allowlist holds a batch of entries that will **never match**, i.e. dead logic; ③ the test's `hostSet('[fe80::1]')` (`tests/server-security.test.js:52`) **constructs an input shape the real code never produces**, so the test is green while production is red — see SRV-13.
- Recommendation: pick one and write it into the docs:
  - **Support IPv6**: `server.listen(PORT)` (do not bind 0.0.0.0; Node goes dual-stack), and add the bracketed form in `allowedHosts()` as well:

```js
if (i && i.address) {
  const a = String(i.address).toLowerCase();
  set.add(a);
  if (a.includes(':')) set.add('[' + a + ']');   // 浏览器 Host 是带方括号的
}
```
  - **Explicitly IPv4 only**: have `allowedHosts()` filter out addresses containing `:`, have `LOCAL_HOST_NAMES` drop `::1`/`[::1]`, stop listing IPv6 in `urlFor`, and state in `SECURITY.md` that "direct IPv6 access is not supported (use a hostname or IPv4)".
  The tests must add two cases based on the **real `allowedHosts()` shape**; hand-built bracketed forms are not acceptable.

### SRV-07 [medium] Two instances on the same `--data-dir` overwrite each other's token table and cookie, and the 421 copy is actively steering users to do exactly that (measured)

- Location: `server.js:158` (`TOKEN_FILE`), `:198-214` (`loadTokenStore` reads only once at startup), `:216-238` (`saveTokenStore` overwrites wholesale), `:379-386` (same for `COOKIE_FILE`), `:1066-1076` (the `EADDRINUSE` copy "or use a different port: `node server.js 8081`")
- Cause: when two processes share the same `.ripple-token` / `.ripple-cookie`, each maintains its own table in memory and `saveTokenStore()` is a **full write** (no lock, no merge). After A writes its token to disk, B does not know; B's next issuance overwrites the disk with its own stale in-memory table → A's token disappears from disk (still in memory, all invalid after a restart). Same for cookies (`saveCookie` overwrites wholesale). And the 421 copy (`server.js:1071`) plus the `EADDRINUSE` handling tell the user exactly "start another one on a different port" — so it is perfectly natural for users to start a second instance on the same data directory.
- Reproducible (measured key points; the full script is in `/tmp/srvtest`): two instances, same `--data-dir`, different ports → A issues token T1 → B issues token T2 (B's in-memory table has only T2) → the disk holds `{tokens:[T2]}` and T1 is gone; then A restarts (simulating the user reopening the service) → T1 is invalid and the pages that are playing get wholesale 401s. Cookie side likewise: B overwrites the `MUSIC_U` A wrote with its own (possibly an empty string) without knowing.
- Impact: with multiple instances the login session and tokens get lost at random depending on write order, showing up as "after restarting the service I have to log in again / pages randomly 401". This is a direct side effect of the official "change the port" advice.
- Recommendation: at minimum put a pid lock file on the data directory at startup, and refuse explicitly with a hint when an instance is already there; or turn `saveCookie`/`saveTokenStore` into "read-merge-write" (read from disk, merge by key, then atomically rename), and fold the mode check in:

```js
function saveTokenStore() {
  const onDisk = readTokenStoreFromDisk();        // 失败返回空数组
  const merged = mergeTokenLists(onDisk, tokenList);  // 按 t 去重，保留 exp 更大者
  tokenList = merged.slice(0, TOKEN_KEEP_PREV + 1);
  /* ...原原子写... */
}
```
  If the decision is "multiple instances are not supported", write `<data-dir>/.server.pid` under `--data-dir` and probe for liveness at startup, and change the advice in the 421 copy to "stop the old instance first; do not run two on the same data directory".

### SRV-08 [medium] Single-label `.local` still allows "any name of your choosing", while the project has no mDNS broadcast at all (measured + repo-wide grep)

- Location: `server-security.js:30` (`MDNS_HOST_RE = /^[a-z0-9-]+\.local$/`), `:44-52`; `README.md:148` ("access via hostname also works… mDNS and the NIC IP are both in the allowlist")
- Cause: 1.2.3 tightened multi-level `.local` to a single label, fixing 1.2.2's S-01 — that **really is a genuine fix**. But the allowed semantics are still "**any** `<单标签>.local`", without checking whether it is really this machine's hostname. And a repo-wide grep (`avahi|bonjour|zeroconf|dns-sd`) gives **zero hits** — the project does not broadcast mDNS itself, so what is allowed is not "this machine's real mDNS name" but "any single-label name the resolver is willing to point at this machine". If an attacker controls local resolution (a malicious router/DHCP-supplied DNS on public Wi-Fi, or a modified hosts file), pointing an attacker-chosen `<x>.local` at 127.0.0.1 still lets them walk the whole chain Host → token → `/ncm/*`.
- Reproducible (measured):

```bash
curl -s -H 'Host: f7a2-random-xyz.local:18080' -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18080/
# → 200（任意编造的单标签名）
T=$(curl -s -H 'Host: f7a2-random-xyz.local:18080' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18080/ripple-token.js \
  | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
curl -s -o /dev/null -w 'ncm=%{http_code}\n' -H 'Host: f7a2-random-xyz.local:18080' \
  -H 'Origin: http://f7a2-random-xyz.local:18080' -H "X-Ripple-Token: $T" \
  -d '{}' http://127.0.0.1:18080/ncm/status    # → ncm=200
```
  This machine's `hostname` is `localhost` (unrelated to `.local`), which shows the allowance has nothing to do with the real hostname.
- Impact: narrower than 1.2.2's whole `*.local` suffix (multi-level names can land on unicast DNS, a much larger attack surface), hence medium; but the root problem "the allowlist semantics = any name of your choosing" remains, and the DNS rebinding defence rests on resolver behaviour rather than on local fact. `README:148`'s "mDNS and the NIC IP are both in the allowlist" is also inaccurate given "the project does not broadcast mDNS".
- Recommendation: bind it exactly to the real hostname (simplest, and matches the documented semantics):

```js
/* server.js 启动时取一次（主机名在进程生命周期内不会变） */
const MDNS_SELF = (() => {
  try { return String(os.hostname()).toLowerCase().split('.')[0] + '.local'; } catch (e) { return ''; }
})();
/* server-security.js 增加可选参数 */
function hostIsAllowed(host, hostSet, mdnsSelf) {
  ...
  return !!mdnsSelf && bare === mdnsSelf;   // 只认本机真正的主机名
}
```
  If you insist on "any `.local` is allowed" (e.g. the user wants to make one up when the hostname is `localhost`), then `SECURITY.md` must state clearly that "allowing `*.local` is equivalent to trusting the local resolver", and you can no longer say "an mDNS name can only be resolved to this machine from the same LAN" (the comment at `server-security.js:21-22` no longer holds).

### SRV-09 [medium] The token window's only "sharing" criterion is not isolated per device, and `SECURITY.md`'s "about 6 devices coexist" does not hold under measurement (same root as SRV-01; listed separately as a doc inconsistency)

- Location: `SECURITY.md:49-54`, `server.js:177-183` (comment), `:142-145`
- Cause / measured: see SRV-01's reproduction output (`6 tokens, ips: ['127.0.0.55' ×6]`). The mental model the docs give is "6 devices each hold one slot and never evict each other"; the implemented behaviour is "one global table, first come first evicted, whoever hammers most fills it". This is not "the cap is 6 devices" but "there are only 6 tokens at a time, owned by anyone".
- Impact: users read the docs and conclude "up to 6 devices is fine", while in practice two devices plus one refresh storm can 401 each other; SECURITY.md's "this is a known cap, not a vulnerability" conceals the layer "the cap can be filled by one party, maliciously or not".
- Recommendation: after fixing SRV-01, rewrite this copy accordingly (once bucketed by IP, "2 slots per device" is the semantics you can promise); before that, at least change it to "the token window is globally capped at 6 by issuance order, and any device's refresh evicts the oldest one, including someone else's".

### SRV-10 [medium] Non-2xx / non-JSON upstream responses are passed through as 200 verbatim, losing the status code information (measured)

- Location: `server.js:509-539` (`ncmPost` never reads `res.statusCode` and does not check `Content-Type`), `:989-996` (always `writeHead(200)`)
- Cause: as long as the upstream does not reject, `ncmPost` resolves the body verbatim and `/ncm` always returns 200. An upstream 500 plus `<html>server error</html>`, or an upstream 200 that returns a login page HTML, both come back locally as `200 + 那段 HTML`.
- Reproducible (measured, with the mock upstream switched via `/tmp/srvtest/mode`):

```bash
echo 500 > /tmp/srvtest/mode
curl -s -w ' [%{http_code}]\n' -H 'Host: 127.0.0.1:18083' -H 'Origin: http://127.0.0.1:18083' \
  -H "X-Ripple-Token: $(cat /tmp/srvtest/tk3)" -d '{}' http://127.0.0.1:18083/ncm/search
# → <html>server error</html> [200]
echo 502html > /tmp/srvtest/mode
# → <html>login page</html> [200]
```
- Impact: the frontend `app/js/netease.js:227-231` only throws "the interface returned HTML (possibly blocked by risk control)" via its `^\s*<` sniffing, while plain text / empty responses fall through to "the returned content is not JSON". With the status code invisible, the frontend cannot distinguish "the upstream is down" from "the upstream is rate-limiting" from "risk control", so there is no differentiated retry or hint; and the server log keeps no trace.
- Recommendation: inside `res.on('end')`, check `res.statusCode >= 500` → `reject(Object.assign(new Error('upstream ' + res.statusCode), { upstream: true }))`, and have `/ncm` map it to 502; when it is `2xx` but `Content-Type` is not JSON, return 502 with a truncated upstream body to help diagnosis:

```js
res.on('end', () => {
  if (res.statusCode >= 400) {
    return reject(new Error('upstream ' + res.statusCode + ': ' + data.slice(0, 200)));
  }
  const ct = String(res.headers['content-type'] || '');
  if (!/json/i.test(ct) && /^\s*</.test(data)) {
    return reject(new Error('upstream returned html'));
  }
  /* ...原逻辑... */
});
```

### SRV-11 [medium] The static server does not support Range, and `If-Modified-Since` is ignored entirely (measured)

- Location: `server.js:793-853` (`serveStatic`, no `Range` / `Accept-Ranges` / `If-Modified-Since` handling), `:832-836` (compares only `if-none-match`)
- Cause / measured:

```bash
curl -s -D- -o /dev/null -H 'Host: 127.0.0.1:18080' -H 'Range: bytes=0-99' \
  http://127.0.0.1:18080/js/app.js | grep -i 'HTTP/\|content-range\|accept-ranges\|content-length'
# → HTTP/1.1 200 OK / Content-Length: 312716（无 206、无 Content-Range、无 Accept-Ranges）
```
- Impact: ① the frontend assets are all JS/CSS/PNG, so the missing Range has limited impact on its own (locally imported audio goes through IndexedDB/Blob and never touches this server); ② but `Last-Modified` is already being sent (`server.js:829`) while only ETag is honoured, so some proxies/old caches that send only `If-Modified-Since` get a full 200 — for `app.js` at 312KB that is one extra full transfer. This is the kind of inconsistency where "the header is sent but not honoured".
- Recommendation: either add `If-Modified-Since` (compare against `st.mtime`, within 10 lines), or simply stop sending `Last-Modified` (it is currently sent only for `html` / `no-cache`, exactly the batch that gets cached). If Range is not implemented, at least state explicitly that "static assets do not support Range", so nobody puts audio in there later.

### SRV-12 [medium] A decoded path containing NUL makes `fs.statSync` throw a TypeError, returns 500, and can be used to spam the log without authentication (measured)

- Location: `server.js:799-805` (`decodeURIComponent` has a try/catch), `:807` (`path.normalize(path.join(...))`), `:815` (`fs.stat(file, ...)` throwing synchronously inside `handleRequest`'s try)
- Cause: `decodeURIComponent('/a%00.js')` yields a string containing `\0`, which itself does not throw; `fs.stat` **throws synchronously** on a path containing NUL — `TypeError: The argument 'path' must be a string... without null bytes` — which the outer catch at `server.js:860-865` turns into `500 {"code":500,"msg":"internal error"}`, plus one `console.error('[ripple] request failed: ...')` line.
- Reproducible (measured):

```bash
curl -s -i -H 'Host: 127.0.0.1:18080' 'http://127.0.0.1:18080/a%00.js' | head -3
# → HTTP/1.1 500 Internal Server Error / {"code":500,"msg":"internal error"}
tail -1 /tmp/rv-data/server.log   # → [ripple] request failed: ... null bytes ...
```
  The process does not exit (which is correct), but a single GET with no token and nothing beyond a Host can spam the log without limit.
- Impact: semantically wrong (malformed client input should be 400, not 500); on the LAN it is a cheap way to spam the log (one multi-line stack prefix per hit). It is not a crash (1.2.2's "malformed URL kills the process" really is fixed).
- Recommendation: reject NUL bytes right after decoding and route it through 400 uniformly:

```js
try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { /* 400 */ }
if (p.includes('\u0000')) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('bad request'); }
```

### SRV-13 [medium] Zero tests for `server.js`'s HTTP behaviour; three test input shapes do not match the real code path (SRV-06 is typical)

- Location: `tests/server-security.test.js` (405 lines, 25 `test(`), `tests/run.sh`, `server.js:868-1063` (200 lines of HTTP logic out of 1148)
- Cause: all 63 cases are **pure functions** of `server-security.js` plus `lrc.js` parsing. `server.js` itself (the wiring of the Host/Origin decision chain, token issuance and rotation, the call sites of upstream path validation, the static server, the body cap, error-code mapping, cookie disk writes) **has not a single case**. And the real 1.2.1→1.2.2 incident was precisely "the same decision copied into two places" (S-01), which is a **wiring** problem that pure-function tests are inherently unable to catch. The specific blind spots:

| # | Blind spot | Consequence |
|---|---|---|
| a | Multi-device crowding of the token window (SRV-01) has zero coverage | S-02's remediation is not closed while the tests are all green |
| b | The IPv6 Host shape (SRV-06): the test hand-builds `hostSet('[fe80::1]')` while the real `allowedHosts()` puts in bare addresses | tests green, production 421 |
| c | The issuing endpoint's minimal bypass (SRV-05): what was frozen is the site+mode combination; there is no case for mode alone | tightening the mode allowlist will not turn red |
| d | Upstream stream death / timeout / non-2xx (SRV-02, SRV-10) | nothing catches the hang or the lost status code |
| e | Cookie concurrency and the logout race (SRV-03) | nothing catches the resurrected login session |
| f | Static-server path traversal — is only the 403 direction tested? No: `server-security` only tests upstream paths; `serveStatic` traversal has not a single case | 403 was measured to be correct, but there is no regression |
| g | `RIPPLE_TOKEN_TTL_MS` boundaries, `--data-dir` (including SRV-16's overlap check), `EADDRINUSE`, the `uncaughtException` path | nothing guards startup-argument regressions |
| i | The upstream response body cap (SRV-14): the request direction has `MAX_BODY` test value, the response direction does not even have an implementation | nothing catches the memory amplification |
| h | The 401 copy chain (SRV-14) spans files, with no tests | the two ends tell different stories |

  Separately, `tests/run.sh` expands via `find tests -type f -name '*.test.js'` with `set -euo pipefail` + `exec node --test`, which is fine in itself (63/63 passing, measured); `tests/lrc.test.js` loading the IIFE with `new Function('window', src)` is also a reasonable technique.
- Impact: the server layer is the only component that "uses the user's NetEase Cloud login session", yet it has the lowest test coverage. Last round's S-01 lesson ("only lock the allow direction, not the reject direction") now recurs in a more structural form: **not even the wiring is tested**.
- Recommendation: split `server.js` into an injectable `createServer({dataDir, ttl, upstream})` factory (`require('./server.js')` currently listens immediately, which is the root cause of its untestability — the comment at `server-security.js:5-6` already identified this problem but only solved half of it: it extracted the **decision**, not the **HTTP behaviour**). At minimum add these e2e cases (using `http.request` against an instance listening on port 0):

1. `Host: evil.com` → 421; `Host: localhost` → 200
2. `GET /ripple-token.js` to get a token → `POST /ncm/status` with the token 200 / without it 401 / from another IP 401
3. Issue 7 times in a row → the 1st token becomes invalid (freeze SRV-01's status quo **as a case first**, and change it to "the 1st is still valid" when fixing)
4. `/a%00.js` → 400 (after SRV-12 is fixed)
5. body 300KB → 413; a `Range` request → record the status quo
6. logout + a slow in-flight request → the cookie file stays empty (after SRV-03 is fixed)

### SRV-14 [medium] The upstream response body accumulates without any cap, one-sidedly asymmetric with the 256KB cap on the request side (measured: 214MB for a single request, 1491MB RSS with two concurrent)

- Location: `server.js:510-513` (`let data = ''; res.on('data', (c) => (data += c))` — no length cap at all, no truncation, no abort), vs `:963-979` (request side `MAX_BODY = 256 * 1024`, 413 plus `req.destroy()` when exceeded)
- Cause: the request side has a 256KB cap (R-20, whose code even changed `length` to `Buffer.byteLength` on purpose), **while the response side has no cap whatsoever**. `data` is a string concatenated continuously, and every chunk produces a new string (V8's cons-string only saves memory before flattening), so it is only released once the upstream `end`s. If the upstream returns an oversized body (an error page / hijacked / replaced by an intermediate device with a download page / a CDN anomaly), this process eats the whole body into memory.
- Reproducible (measured; the mock upstream outputs 1MB × 200 = 200MB):

```bash
# /tmp/srvtest/up5.js：每次 write 1MB，共 200 次
node up5.js &                       # 监听 127.0.0.1:19447
# 副本 s6.js 的 HOST 指向 https://127.0.0.1:19447
node s6.js 18090 --data-dir /tmp/srvtest/dA &
TK=$(curl -s -H 'Host: 127.0.0.1:18090' -H 'Sec-Fetch-Site: same-origin' \
  -H 'Sec-Fetch-Mode: cors' http://127.0.0.1:18090/ripple-token.js \
  | grep -o '"[a-f0-9]\{32\}"' | tr -d '"')
grep VmRSS /proc/<pid>/status       # 起始 47936 kB
curl -s -o /dev/null -H 'Host: 127.0.0.1:18090' -H 'Origin: http://127.0.0.1:18090' \
  -H "X-Ripple-Token: $TK" -d '{}' http://127.0.0.1:18090/ncm/search &
# 每 2 秒采一次 VmRSS
```

  Measured data:

| Scenario | RSS |
|---|---|
| Start | 47.9 MB |
| Single 200MB body request, t=2s | 274.7 MB |
| t=4s | **958.7 MB** (peak) |
| Single-request peak (max of 40 samples) | **219.4 MB** (under a different timing) |
| **Two concurrent** on the same 200MB body, peak | **1491.2 MB** |

  The process was not killed (this machine has enough memory), and after the response ended it fell back to ~467MB (not fully GC'd yet).
- Impact:
  ① **Availability**: any source that can reach `/ncm/*` (per SRV-01/SRV-05, any device on the LAN that forges one `Sec-Fetch-Mode` gets a token) can fire concurrent large-response requests and push the service process's RSS into the GB range; on a phone (Ripple's typical deployment is Android) this directly triggers LMK/OOM and takes away the Node process or even the whole Termux/proot session — what the user perceives is "the web version suddenly disconnected and the service itself is gone".
  ② **Amplification in normal scenarios too**: locally measured real upstream responses are `playlist` 513KB, `playlist_tracks (limit=1000)` 432KB, `search (limit=100)` 160KB. None are large, but the `status` branch (`:565-580`) does another 3 `JSON.parse` passes over the same body (vip / level / like), so peak memory is several times the body; on a weak network, several concurrent `playlist` opens stack up.
  ③ Combined with SRV-02 it is worse: when the response dies mid-stream there is neither a cap nor a timeout, so `data` just sits there waiting for an `end` that never comes.
- Recommendation: give the response a cap symmetric with the request, destroying and returning 502 when exceeded:

```js
const MAX_UPSTREAM_BODY = 8 * 1024 * 1024;   // 真实最大约 0.5MB，8MB 留足余量
let bytes = 0;
res.on('data', (c) => {
  bytes += Buffer.byteLength(c, 'utf8');
  if (bytes > MAX_UPSTREAM_BODY) {
    res.destroy();                            // 停止接收
    return reject(new Error('upstream body too large'));
  }
  data += c;
});
```
  Also recommend changing `status`'s `_extra` three `JSON.parse` passes into on-demand field extraction (or simply passing the upstream text through), reducing repeated residency of the same body.

### SRV-15 [low] After the slot count changed from 3 to 6, two comments still say "3 slots" (doc and implementation drift)

- Location: `server.js:373` (`/* 每个 IP 的令牌签发限流：轮换窗口只有 3 个槽位，不限制的话别人能把它刷没 */`), `server.js:142-145` (`窗口从 2 提到 5 是 S-02 的整改：令牌表是**全局**的，两台以上局域网设备先后刷新页面时，3 个槽位不够用` — this sentence is narrating history, which is acceptable; but the immediately following "5 old tokens = about 6 devices can still coexist refreshing alternately" does not match measurement, see SRV-01/SRV-09)
- Cause: 1.2.3 changed `TOKEN_KEEP_PREV` from 2 to 5 (6 total slots), but the comment at `:373` was not updated and still says "only 3 slots". The "3 slots are not enough" at `:142-145` is historically accurate in itself, but reading it together with `:373` makes later readers think there are still 3 slots today.
- Reproducible: `grep -n "3 个槽位" server.js` → hits `:143`, `:373`; while `grep -n "TOKEN_KEEP_PREV = " server.js` → `5`. Measured: `.ripple-token` steadily keeps 6 entries (`6 tokens`).
- Impact: a maintainer reading the comments infers the wrong capacity (3 slots → thinks the 4th device evicts; actually 6 slots). This is a comment the 1.2.3 "raise the count" remediation forgot to update, and it is a doc problem on the same chain as this round's SRV-09.
- Recommendation: change `:373` to "the rotation window has only `TOKEN_KEEP_PREV + 1` (currently 6) slots"; rewrite "5 old tokens = about 6 devices can still coexist refreshing alternately" at `:142-145` per the measured conclusions in SRV-01/SRV-09.

### SRV-16 [low] When `--data-dir` points into the static root `app/`, `.ripple-cookie` / `.ripple-token` get downloaded directly by the static server

- Location: `server.js:35-58` (`--data-dir` accepts any path, with no "must not overlap ROOT" check), `:79` (`ROOT = path.join(__dirname, 'app')`), `:793-853` (`serveStatic` only validates `startsWith(ROOT + sep)` and does not exclude dotfiles), `:158` / `:379` (both state files live under DATA_DIR)
- Cause: there is no overlap check at all between `DATA_DIR` and `ROOT` (the static root). If the user points `--data-dir` at `app/`, or a subdirectory of `app/`, the two files containing plaintext login state / tokens land where the static server can read them, and `/.ripple-cookie` and `/.ripple-token` are returned with 200 directly.
- Reproducible (measured):

```bash
cd /tmp/srvtest-app            # 仓库的 app/ + server.js + server-security.js 副本
node server.js 18087 --data-dir /tmp/srvtest-app/app &
curl -s -H 'Host: 127.0.0.1:18087' http://127.0.0.1:18087/.ripple-token
# → {"v":2,"tokens":[{"t":"c1755fd86a3c9679d1ee121302d3afe2",...}]}   [200]
printf 'MUSIC_U=SECRETVALUE' > app/.ripple-cookie
curl -s -H 'Host: 127.0.0.1:18087' http://127.0.0.1:18087/.ripple-cookie
# → MUSIC_U=SECRETVALUE   [200]
```
- Impact: the default configuration is unaffected (by default `DATA_DIR = __dirname` and `ROOT = __dirname/app`, no overlap; measured `/.ripple-token` → 404 under the default). But this is a zero-warning self-harm entry point for "the user following README's `--data-dir` advice", and once it hits, the plaintext login state is readable by any script or person within the same page origin.
- Recommendation: validate at startup that `DATA_DIR` and `ROOT` do not overlap, and `exit(1)` with an explanation when they do; also reject path segments starting with a dot in `serveStatic` as defence in depth:

```js
// 启动时
const relToRoot = path.relative(ROOT, DATA_DIR);
if (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot)) {
  console.error('\n  --data-dir 不能放在静态目录 app/ 内（含登录态的文件会被直接下载）。\n');
  process.exit(1);
}
// serveStatic 里，prefix 校验之后
if (p.split('/').some((seg) => seg.startsWith('.'))) { res.writeHead(404); return res.end('404'); }
```
  Note the latter also affects things like `.well-known/`; for this project's purpose (a pure static frontend) rejecting outright is safe.

---

## Test coverage blind-spot analysis

(See SRV-13 for the body. Core conclusion: the 63 cases cover the 8 pure functions of `server-security.js` and `lrc.js`; about 200 lines of HTTP logic out of `server.js`'s 1148 have zero coverage. Three places have "faked input shapes": the IPv6 brackets, the hand-injected `hostSet`, and the unfrozen single-mode bypass.)

**Also checked one doc/number mismatch (the Lead already recorded it; archived here only so it is not lost)**: `CHANGELOG.md:344` and `docs/en/CHANGELOG_en.md:183` claim "cases 60 → 79", while git measurement shows `69ffb29` (=1.2.2) at 60, `e3f1cd2` (=1.2.3) at 63, and `ecd1eaa` (=1.3.0) still at 63; `grep -c '^test('` gives `38+22=60` and `38+25=63` respectively. The same 1.2.3 CHANGELOG paragraph also says "added 22 cases to `tests/server-security.test.js`", whereas that file already had 22 in 1.2.2 (1.2.3 only added 3).

---

## Areas checked and clean

1. **The Host allowlist wiring is unified**: both issuance (`tokenEndpointAllowed`) and authentication (`/ncm`'s `originAllowed`) go through `sec.hostAllowed` / `sec.hostMatches`, so 1.2.1's "two drifted decisions" really is gone (line-by-line check of `server.js:310-347`, `server.js:368-371`, `server.js:369/922/1035`).
2. **Multi-level `.local` rejection is a real fix**: `MDNS_HOST_RE` has been tightened; measured `x.y.attacker.local` / `a-b.c1.local` / `evil.local.attacker.local` are all rejected, `dshgo.local` is allowed, and it is case-insensitive.
3. **Non-http(s) scheme rejection is a real fix**: `hostMatches` checks `u.protocol` first; measured `ftp:// ws:// wss:// file:// chrome-extension://` are all rejected.
4. **The static-directory prefix check includes the separator**: measured `/../server.js`, `/..%2fserver-security.js`, `/%2e%2e%2f%2e%2e%2fserver.js` all return 403; the `file !== ROOT && startsWith(ROOT + sep)` form is correct.
5. **Malformed escapes no longer kill the process**: `/%zz` → 400; raw socket fed `\x00\x01 garbage`, `PRI * HTTP/2.0`, a 20KB URL → 400/431, and the process survives.
6. **`/ncm/*` method restriction is in place**: `GET /ncm/status` → 405 + `Allow: POST, OPTIONS` (1.2.2's E-34 is a real fix).
7. **The issuing endpoint's method restriction is in place**: `HEAD /ripple-token.js` → 405 + `Allow: GET`.
8. **Both upstream path validation gates work**: `x/../../../../user/level`, `x/%2e%2e/...`, `//evil.com/...`, `http://evil.com/...`, `x?y=1`, `x#frag`, `x\y`, `''`, `null`, `123` all return 400 (measured `comments` injection → 400).
9. **`/ncm` parameter validation**: `song_detail` with non-numeric ids → 400 (no longer sends `[{"id":null}]`); `comment_add` returns 400 for bad length / empty content / non-numeric id.
10. **The request-side body cap counts real bytes**: a 300KB body → 413 (`Buffer.byteLength` rather than `length`, R-20 is a real fix). Note that **the response side has no corresponding cap** (see SRV-14).
11. **Rate limiting works per IP**: a 30-request concurrent burst triggers 429 + `Retry-After`; for token issuance at 30/min, the 31st request onward returns 429 in measurement.
12. **Token TTL and IP binding work**: with `RIPPLE_TOKEN_TTL_MS=10000`, measured 401 after 11 seconds; a token issued with `--interface 127.0.0.2` used from `127.0.0.1` → 401.
13. **Startup argument validation is in place**: `abc` / `0` / `65536` / `0x50` / `8e3` / `' 8080'` are all rejected with a Chinese hint; a missing `--data-dir` argument is also rejected.
14. **`EADDRINUSE` has a Chinese hint and exit code 1** (measured), and does not fake a successful start.
15. **Atomic disk writes**: `saveCookie` / `saveTokenStore` both use `tmp + rename`, warn on failure, and clean up the temp file; `.gitignore` already ignores `.ripple-cookie.tmp-*` / `.ripple-token.tmp-*`.
16. **Nested try/catch and process fallbacks**: `uncaughtException` / `unhandledRejection` only log and do not exit (deliberate), and the outer `http.createServer` try ensures a single request's 500 does not take the process down (`/a%00.js` measured, process survives).
17. **The `--data-dir` default is safe**: by default it is `__dirname` (the repo root) and `ROOT` is `__dirname/app`, no overlap — under the default `.ripple-*` cannot be downloaded by the static server (measured `/.ripple-token` → 404).
18. **`sw.js` passes `/ripple-token.js` straight through without intercepting** (`app/sw.js:51`), so 1.2.3's SW-01 is a real fix.
19. **The pure-function style of `server-security.js` is very good**: no side effects, injectable `now`, `hostSet` supplied by the caller, so tests can construct any boundary (this is worth keeping).
20. **All 63 cases pass, no flakiness**: two consecutive runs give the same result, taking ~465ms.

---

## Not verified

1. **The boundary behaviour of the real NetEase Cloud upstream**: this machine can reach `music.163.com` (`/ncm/search` measured, real data comes back), but real faults such as "upstream 5xx / mid-stream truncation / redirect" cannot be constructed — SRV-02 / SRV-10 used a self-built HTTPS mock upstream plus replacing the `HOST` constant in a copy (**no repo file was modified**); the logic is homologous, but upstream implementation details (HTTP/2, keep-alive reuse, CDN behaviour) cannot be confirmed.
2. ~~The real behaviour of chmod on `/sdcard` (fuseblk)~~ — **already demonstrated on this machine's real fuseblk**: zero warnings on first start, the file actually at `660`, warnings only on the second start (see the reproduction block in SRV-04).
3. **The Sec-Fetch-* combinations from a real-device browser**: SRV-05's minimal bypass (only `Sec-Fetch-Mode`) holds under curl measurement; whether real Chrome happens to send exactly this combination in `file://`/`chrome-extension` scenarios was not verified (it does not affect the conclusion on the threat model — the docs already admit forgery is feasible).
4. **The full DNS rebinding attack chain**: SRV-08 only proved "any single-label `.local` is allowed and the project does not broadcast mDNS"; it did not construct an end-to-end attack on a real device/router where "a malicious resolver points `<x>.local` at 127.0.0.1" (that needs a controllable DNS environment).
5. **The full script for multiple instances sharing `--data-dir` (SRV-07)**: the mechanism is confirmed from the source and partial measurement (wholesale overwrite writes, read only once at startup), but the complete two-process choreography of "T1 becomes invalid after A restarts" was not run to the end (limited by this machine's process management), so it is marked "mechanism confirmed, full reproduction not completed".
6. **Quantifying the fd/memory leak over long runs**: for SRV-02 only a mechanism analysis was done (hung requests hold the closure and the `data` string), without a 1-hour soak test to quantify the curve.
7. **Callers other than `app/js/netease.js`**: only the browser-mode `/ncm` call chain was checked; the `RippleNative` native bridge and the desktop bridge do not go through `server.js` and are out of scope this round.
8. **SRV-14's OOM threshold on a real device**: on this machine (proot, plenty of memory) only up to RSS 1.49GB was quantified without being killed, and "the process gets killed by the system" was not reproduced under a real Android LMK threshold; the "phone OOM" impact is inferred from the measured RSS plus the Android deployment scenario.
9. **The peak amplification of the three JSON.parse passes over `status`'s `_extra`**: only source analysis and one real-size measurement were done (body 42B in the logged-out state; much larger when logged in), without quantifying it in the logged-in state.
