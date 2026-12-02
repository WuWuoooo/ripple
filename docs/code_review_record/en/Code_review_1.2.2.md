# Ripple Code Review Report · 1.2.2

- **Review target**: `repository root` (git `69ffb29 1.2.2`, HEAD `387e40e` includes 2 README fixes; 81 git-tracked files, ~32k LOC source)
- **Review time**: 2026-11-21
- **Comparison baseline**: 1.1.0 (`8f32bc2`) and 1.2.1 (`78b49cd`) full review reports and their remediation; the 32 remediation items claimed in CHANGELOG 1.2.2
- **Review scope**:
  - Frontend `app/`: `app.js` (6240 lines, read line by line in two segments), `player.js` (926), `store.js` (559), `netease.js` (589), `lrc.js` (97), `log.js` (130), `perf.js` (188), `sw.js` (81), `index.html` (747), 4 CSS files totaling 2438 lines, `manifest.webmanifest`
  - Local service `server.js` (1107), `server-security.js` (211); tests `tests/` (660); build/CI (`build.yml`, `build-apk.sh`, `sync-version.sh`, gradle config)
  - Native shell `android/`: 11 Java files (~4700 lines), `AndroidManifest.xml`, `network_security_config.xml`, resource files
  - Docs: README / CHANGELOG / SECURITY / CONTRIBUTING / CODE_OF_CONDUCT and `docs/en/` English versions, `version.json`
- **Review method**: 7 independent contexts deep-read each module + team lead read the full text and **re-checked each finding one by one** (returned to source code for every finding to verify evidence, disproving 4 false positives); methods included line-by-line reading, cross-file call-chain grep in both directions, comparison of 209 static HTML ids against JS references, CSS variable definition/use comparison, full `node --check` syntax check, `bash tests/run.sh` (60/60 passed), `node` actual regex/logic assertions, gitignore vs git-tracked manifest comparison. Java layer was only statically analyzed because no JDK/Android SDK was available locally.
- **Conclusion**: **No blockers**. The 1.2.2 remediation of the previous round's 32 items was verified item by item to be **all genuine fixes** (including second-round fixes for two fake fixes); tests 60/60 passed; overall engineering quality continues to improve. However, this round still found **5 high, 28 medium**, among which the most priority-worthy are:
  1. **E-01** [high] `ENUMS.quality` whitelist missing `hires` — the previous round's "unify three lists" only did eq; the isomorphic quality list slipped through; selecting Hi-Res and restarting silently falls back;
  2. **E-02** [high] `ENUMS.playMode` whitelist missing `one`/`seq`/`rand` — half of the 6 playback modes are lost on restart, while derived shuffle/repeat are retained → UI shows "list loop" but actual behavior is still single-track loop/random;
  3. **S-01** [high] mDNS whitelist is a full-suffix wildcard `*.local` (`a-b.c1.local` is also allowed) — the previous round's S-01 remediation unified the issuance/auth checks, but the unified check itself is semantically too broad; the DNS rebinding defense can be bypassed again;
  4. **J-01** [high] The third `startForeground` failure retry lands at T+7.5s (past Android 8+'s 5-second limit), and the failure path calls `stopSelf()` without re-establishing foreground — under ROM restrictions the whole process is abnormally killed by the system;
  5. **E-03** [high] `#qualitySeg` has 4 buttons but the data model has 5 levels; `higher` can never be selected, and if the whitelist is completed, none of the 4 buttons will be lit.

---

## 0. Statistics and the first things to fix

| Severity | Count |
|---|---|
| blocker | 0 |
| high | 5 |
| medium | 28 |
| low | 26 |
| info | 12 |
| **Total** | **71** |

> Numbering rule: E = frontend app.js / storage layer, P = player.js / playback chain, N = netease.js / network layer, S = server.js / local service, SW = Service Worker, J = Android native, U = HTML/CSS/docs/build, G = findings independently re-checked by the team lead. Items marked "measured" were actually run and verified locally; the rest are static analysis.
> The team lead re-checked every finding from every review segment against the source: disproved 4 false positives (`#i-order` dead icon, "window info" diagnostic line disappeared, "add from link" comment contradiction, netease.js load order), and accepted 1 reviewer self-downgrade (playAt defer contract high→info). See Section 9 for the full final statistics.

**If only 10 items are fixed (sorted by benefit/cost):**

1. **E-01/E-03 [high]** Close out the quality whitelist and UI levels together (add `hires` to whitelist + add `higher` button on settings page, or converge the whole chain to 4 levels) — both must be changed together
2. **E-02 [high]** Complete `ENUMS.playMode` with all 6 modes (one-line fix, add tests)
3. **J-01 [high]** FGS foreground failure path: tighten retry cadence to within 5 seconds + on any exit path re-establish `startForeground` before exiting
4. **S-01 [high]** Tighten `MDNS_HOST_RE` to single-label `^[a-z0-9-]+\.local$`, and add a "reject multi-level .local" test case
5. **SW-01 [medium]** SW should directly pass through `/ripple-token.js` without caching (no-store is ignored by SW; offline fallback to old token → widespread 401s)
6. **J-02/J-03 [medium]** First mediaState 260ms loss self-healing + add `__rippleMediaUnavailable` frontend callback (background playback reliability theme)
7. **N-01 [medium]** Call `loginCancel()` on login timeout path, and add a `status()` probe in catch (scan succeeds but reported as timeout)
8. **E-04 [medium]** Verify track consistency before sourcefail auto-skip (600ms window race)
9. **S-03 [medium]** Change 401 copy to "refresh the page to reissue" (current copy leads users toward reinstalling server.js)
10. **E-05/E-06 [medium]** Handle currently playing track before clearing library + queue empty-list dead buttons (both belong to the "unclickable/interrupted" experience group)

---

## 1. Code logic and errors

### E-01 [high] ENUMS.quality whitelist missing `hires`: sibling omission of the 1.2.2 "unify whitelist" remediation (measured)

- Location: `app/js/store.js:111` (ENUMS), `app/js/netease.js:10` (LEVELS), `app/js/app.js:2525-2530` (playback panel write point), `app/js/store.js:133-135` (MIGRATE has no quality entry)
- Cause: 1.2.2 did "unify implementation/panel/whitelist three lists" for `eq` (previous round H-02), but did not do the same verification for the isomorphic `quality`. Data model has 5 levels, whitelist has only 4:

```js
// store.js:111 — whitelist missing hires
quality: ['standard', 'higher', 'exhigh', 'lossless'],
// netease.js:10 — implementation has 5 levels
const LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
// app.js:2525-2530 — playback settings panel can switch to hires and persist directly
const list = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
...
S().quality = next; Store.save();
```

  `coerceSettings()` looks up `MIGRATE` for values not in the whitelist, but `MIGRATE` only has an `eq` entry → `hires` is silently dropped and falls back to `DEFAULTS.quality='exhigh'`.
- Measured: the team lead checked the three source locations and the full write/validation chain; the mechanism is exactly isomorphic to the previous round's eq "low-frequency/night restart fallback".
- Impact: The user selects "Hi-Res" and it takes effect for the session, **but after restart it silently reverts to "Extra High"** — exactly the problem category CHANGELOG claimed this round had eliminated.
- Recommendation: Add `'hires'` to `ENUMS.quality`; if converging to the 4 settings-page levels, use `MIGRATE.quality = { hires: 'lossless' }` explicit mapping (following the eq pattern). Must be fixed **together** with E-03 to avoid the whitelist evolving independently again.

### E-03 [high] `#qualitySeg` 4 buttons vs 5-level data model mismatch: `higher` can never be selected (measured)

- Location: `app/index.html:373-375`, `app/js/app.js:4288-4291` (write point), `app/js/app.js:1624` (`qualityLevel()` 5-level fallback chain), `app.js:2241` (`Q_NAMES.higher='Higher'` becomes dead copy)
- Evidence:

```html
<!-- index.html:374: only standard/exhigh/lossless/hires four buttons -->
<button data-q="standard">Standard</button><button data-q="exhigh">Extra High</button>
<button data-q="lossless">Lossless</button><button data-q="hires">Hi-Res</button>
```

- Cause: Settings page has 4 buttons (missing `higher`, includes `hires`), whitelist has 4 values (missing `hires`, includes `higher`), implementation has 5 values — **three different lists**, exactly the same shape as before the eq remediation. Two consequences: ① `higher` has no UI entry; the first fallback level in the 5-level chain becomes dead; ② If the whitelist is completed per E-01 to 5 values, `b.dataset.q === s.quality` will not match `higher` → all 4 buttons unlit, settings page out of sync with actual state.
- Recommendation: Unify to 5 levels and add the `higher` button (horizontal scroll if space is insufficient), or converge the entire chain to 4 levels.

### E-02 [high] ENUMS.playMode whitelist missing `one`/`seq`/`rand`: half of 6 playback modes lost on restart, UI inconsistent with actual behavior (measured)

- Location: `app/js/store.js:122` (`playMode: ['list','shuffle','heart','roam']`), `app/js/app.js:2774-2781` (MODES 6 levels including `one/seq/rand`), `app.js:4130` (switch write), `app.js:2799-2806` (derive shuffle/repeat)
- Cause: The playback page mode button cycles through 6 modes. When selecting "single-track loop (one)/sequential (seq)/random (rand)", the value persisted to `S().playMode` is not in the whitelist. After restart, `coerceSettings` silently falls back `playMode` to `'list'`; but the derived `shuffle` (rand → true) and `repeat` (one → 'one', seq → 'off') **are both in their own whitelists and are retained** — and playback behavior is actually determined by shuffle/repeat (`player.js:722` single-track loop, `:724` random, `:730` pause at end).
- Measured: team lead checked `store.js:122`, `player.js:722-730`, `app.js:2799-2806`, and `currentModeIndex()` (finds MODES by playMode; `'one'` not in whitelist falls back to `'list'`).
- Impact: User selects "single-track loop" → after restart UI shows "list loop", actual behavior still single-track loop; selects "random" → shows "list loop", actual behavior still random. Persisted choice silently reset + UI lies; same sibling omission as quality in the whitelist remediation.
- Recommendation: Add `'one','seq','rand'` to `ENUMS.playMode` (align with MODES), and add a "6-mode round-trip" test.

### S-01 [high] mDNS whitelist is full-suffix wildcard `*.local`; any attacker-chosen name passes Host/Origin validation (measured)

- Location: `server-security.js:24` (`MDNS_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/`), `:38-46` (hostIsAllowed), `:69-80` (hostMatches), `tests/server-security.test.js:56-63`
- Cause: The second `(\.[a-z0-9-]+)*` in the regex allows arbitrary multi-level labels. Node measured:

```
evil.local → true    a-b.c1.local → true    x.y.attacker.local → true
```

  The comment at `:19-23` in the same file claims "such names **can only be resolved to this machine by devices on the same LAN**" — multi-level `.local` names do not go through mDNS per RFC 6762 (mDNS only handles single-label); they fall to unicast DNS, and whether they resolve depends on resolver forwarding policy, i.e., an attacker **can choose** a name that the victim's resolver points to the Ripple address. `hostMatches` first passes the same whitelist, then requires Origin host === request Host; once `x.y.local` can be pointed to this machine, page Origin=Host passes the whole chain: hostAllowed → browserSignalOk → token issuance → call `/ncm/*` with X-Ripple-Token — the DNS rebinding that the previous round B-3 claimed to block comes back under a different name domain. Tests only lock the allow direction (`:58` asserts `a-b.c1.local` is allowed); no rejection-direction case ends with `.local`, so the hole will not go red.
- Impact: An attacker who can resolve a self-chosen `*.local` name can fully bypass the same-origin defense, obtain a token, and call `/ncm/*` with the user's login state (modify favorites/read data). Exploitability depends on resolver/browser behavior, but **the whitelist semantics are already wrong**: it claims to match mDNS names but actually matches an attacker-nameable namespace.
- Recommendation: Tighten to `/^[a-z0-9-]+\.local$/` (valid RFC 6762 form); more robustly, exactly match the real mDNS name broadcast by `os.hostname()`. Add tests: reject `x.y.attacker.local`, reject multi-level subdomains. If multi-level allowance is insisted upon, SECURITY.md must clearly state the premise "any resolvable `*.local` name is trusted".

### J-01 [high] Both endings of the startForeground failure path trigger system crash exceptions

- Location: `PlaybackService.java:407-424` (retryForeground), `:276-300` (stopAndQuit), `:365-401` (onStartCommand), `MainActivity.java:1562-1575` (onDestroy fallback chain)
- Cause: Android 8+ requires `startForeground()` to succeed within 5 seconds after `startForegroundService()`, otherwise the system throws `ForegroundServiceDidNotStartInTimeException` (12+)/`RemoteServiceException` (8-11) and kills the process. Both failure paths in this service fail to hold the line:
  ① Retry cadence: `:385` first retry 1.5s after first failure, `:422` then increments `2000L * fgRetries` — the third retry lands at T+7.5s, already past the 5-second limit; the system kills the process before the retry runs;
  ② `stopAndQuit` (`:283-298`) and `MainActivity.onDestroy`'s `stopService`, when `foregroundStarted == false`, **do not call startForeground at all and directly stopSelf()** — "user exits within 5 seconds after failure" is the same system exception; try-catch cannot catch it (system asynchronous determination).
- Impact: When `startForeground` fails continuously due to ROM power-saving policy/permission exceptions (not rare after Android 12+ tightened background start restrictions), the process is abnormally killed by the system; user perceives "App crashed".
- Recommendation: ① Tighten retries to "two attempts within 1s", and immediately `stopSelf()` on third failure; ② On any exit path when `foregroundStarted == false`, first call `enterForeground(buildNofitication())` to establish foreground before exiting (even the emptiest notification).

### E-06 [medium] Entire queue list has dead buttons when playback queue is empty (measured)

- Location: `app/js/app.js:2184-2204` (renderQueue), `:3909-3912` (click delegation), `app/js/player.js:693-696` (playAt returns directly for empty list)
- Evidence:

```js
// app.js:2185 — when queue is empty, renders Store.all() (entire library)
const q = Player.queue.length ? Player.queue : Store.all();
// app.js:3910 — click takes index from Player.queue (possibly empty array)
Player.playAt(Player.queue, +card.dataset.i);
// player.js:695 — list[i] is undefined → returns directly; click has no effect
const track = list && list[i];
if (!track) return;
```

- Impact: When not playing (Player.queue empty), opening the queue panel shows a full list of clickable songs (from library), but clicking any of them does nothing — "visible but unclickable".
- Recommendation: On click, use the same `q` used for rendering (`Player.queue.length ? Player.queue : Store.all()`), or directly `playTrack(t, q)` when queue is empty.

### N-01 [medium] Late successful native result silently dropped after JS request timeout (scan login false failure)

- Location: `app/js/netease.js:56-60` (nativeCall timeout), `:276-282` (login 180s timeout), `:17-22` (callback entry), `:321-324` (loginCancel exists but timeout path does not call it)
- Cause: JS timeout only clears its own pending table and does not notify Java to cancel (`NeteaseClient` has no cancel entry; existing `loginCancel()`/`N.loginClose()` not called on timeout path). When scan login succeeds at the end of 180s: Java writes cookie and calls back, JS-side pending already deleted → user is actually logged in, but UI reports "login timeout (3 minutes)", and there is no "actually logged in" self-healing (next status() recovers, but the last message the user sees is failure).
- Impact: False failure "scan succeeded but says timeout" in weak network/slow scan scenarios; data request side sees duplicate traffic.
- Recommendation: ① On login-class timeout call `N.loginCancel()` before reject; ② Log a line in `__rippleNativeResult` for ownerless callbacks; ③ In login timeout catch, add a `status()` probe; if already logged in, report success instead.

### E-04 [medium] sourcefail auto-skip has no takeover guard: 600ms window race

- Location: `app/js/app.js:1780` (`setTimeout(() => Player.next(), 600)`), compare `:6051` (restoreLast takeover sequence mechanism)
- Cause: 600ms after audio source failure, unconditionally `Player.next()`. If the user clicks another song within these 600ms (playTrack increments `App._restoreSeq`), next() still switches the player to the next song in the bad-song queue — isomorphic to the 1.2.2-just-fixed E-08 "user has taken over guard" race, just on the auto-skip path.
- Impact: Low frequency but real: bad source + fast user scenario "the song I clicked gets replaced".
- Recommendation: Before skipping, verify `App._restoreSeq` has not been rewritten since last user action (reuse takeover sequence mechanism), or in callback check `Player.track` is still the failed song.

### E-05 [medium] Clearing library does not stop player: revoking currently playing blob causes instant cut-off

- Location: `app/js/store.js:509-519` (clearLocal revokes all blob src), `app/js/app.js:4379-4385` (clear entry has no playback state check)
- Cause: `clearLocal()` calls `URL.revokeObjectURL` on all `localTracks`, without checking whether `Player.track` is currently playing one of those blobs. Clearing while playing a local song → current audio source immediately invalid (triggers sourcefail → auto-skip), second disruption.
- Impact: There is a confirmation dialog as a backstop, but the dialog copy ("will delete audio files saved on this device") does not mention "the currently playing song will be interrupted".
- Recommendation: Before clearing, if `Player.track` is a local track to be revoked, first `Player.pause()` + switch to next available track (or at least state it in confirmation copy).

### P-01 [medium] Cold-start restoreLast triggers 'track' event and zeroes persisted progress (12-second window)

- Location: `app/js/app.js:1673-1674` (`Player.on('track')` sets `S().lastPosition = 0; rememberProgress(true)`), `app/js/player.js:473/489` (load() emits 'track'), `app.js:6162` (restoreLast goes through `Player.load(t, false)`)
- Cause: restoreLast → `load(t, false)` → `_emit('track', track)` → listener sets `S().lastPosition` to 0 and `rememberProgress(true)` forces persistence (not playing yet, `Player.time()` is 0) → **persisted progress is zeroed**. Afterwards `applyPos` (1.2s fallback) writes progress back to **element**, not persisted field; persisted field only writes back on next rememberProgress tick (≤12s, when `Player.time()` has recovered).
- Impact: If process is killed within ~12 seconds after cold start (between applyPos and tick), resume progress is lost and returns to 0:00. Low probability but real data-loss window.
- Recommendation: In 'track' listener skip zeroing for "restore path" (e.g., set `App._restoring = true` in restoreLast), or rememberProgress does not persist until restore completes.

### SW-01 [medium] Service Worker caches `/ripple-token.js` and falls back to old token script offline (no-store ignored) (measured)

- Location: `app/sw.js:38-51` (isCode regex matches `.js`, network-first + cache fallback), `server.js:1020` (`Cache-Control: no-store`), `app/sw.js:9-13` (SHELL does not include token script)
- Evidence:

```js
// sw.js:38 — /ripple-token.js matches isCode (measured regex)
const isCode = /\.(js|css|webmanifest|json)$/.test(url.pathname);
// sw.js:43-47 — if res.ok, put into cache, ignoring server no-store
if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy))... }
// sw.js:49 — fetch failure falls back to cache → old token script
.catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
```

- Cause: Server sends `no-store` for token script, but SW's `Cache.put` does not inspect HTTP cache semantics and stores it anyway. When online, network-first gets a new token each time and refreshes cache; once fetch fails (weak network, server.js restart window, Wi-Fi jitter), SW falls back to cache → **old token script** → token already rotated out of 3-slot window → all `/ncm` 401. Worse, token script is not in SHELL precache: **first offline open** has no `caches.match(req)` hit → falls back to `./index.html` → token script gets HTML text → `window.RIPPLE_TOKEN` undefined → also widespread 401s.
- Impact: In weak network/restart window/offline first open, page pretends to load successfully but all APIs return 401, and error copy (S-03) leads users in the wrong direction.
- Recommendation: In SW fetch handler, directly pass through `url.pathname === '/ripple-token.js'` without `respondWith` (let it fail per network semantics); or before `c.put`, check response `cache-control` contains `no-store` and skip caching. Also remove `./index.html` fallback for JS when "offline and no cache" (HTML is pure poison for JS loaders).

### S-02 [medium] Global shared 3-slot token rotation window + issuance endpoint does not validate method: multi-device mutual eviction

- Location: `server.js:168` (`TOKEN_KEEP_PREV = 2`), `:213-222` (issuance evicts oldest), `:998-1024` (issuance branch is before the GET/HEAD restriction at `:1026`)
- Cause: ① Token table is global 3 slots (new + 2 old); issuance evicts oldest — when more than two LAN devices refresh pages in succession, the third device load evicts the first device's token; devices currently playing get widespread 401s (30-minute TTL never used); `issueTokenLimited`'s 30/min rate limit is per source IP, and multiple devices behind the same NAT share quota, worsening eviction. ② The issuance branch has no method check on entry (`HEAD`/`POST` also issue and rotate the window); prefetch/prerender/stray requests can consume the window.
- Impact: "Whoever refreshes works, everyone else gets 401"; TTL promise exists in name only under window eviction.
- Recommendation: Explicitly `if (req.method !== 'GET') return 405` at issuance endpoint; change window to per-IP capacity (e.g., keep 2 per IP, relax global cap), or at least raise `TOKEN_KEEP_PREV` to 5 and document multi-device coexistence limit in README.

### S-03 [medium] 401 message misleading: attributes "token invalid" to "server.js version old"

- Location: `app/js/netease.js:96` (`'API requires token (please use latest server.js to open this page)'`), compare `server.js:921` (hint: refresh page to reissue)
- Cause: The most common 401 in 1.2.2 scenarios is SW-01/S-02 (token rotated out of window/old cached token), unrelated to server.js version; server hint also says "refresh page to reissue". Frontend points the only actionable step to "switch to newer server.js".
- Impact: The first troubleshooting action for LAN access failure is misdirected; this is the worst error copy under this version's new validation system.
- Recommendation: Change to "Access token expired (bound to source IP, rotated every 30 minutes), please refresh the page to obtain a new one".

### J-02 [medium] First mediaState silently lost when service startup slower than 260ms, no self-healing → notification bar long-term "not playing"

- Location: `MainActivity.java:1387-1393` (one-time 260ms delay, no retry), `PlaybackService.java:247-274` (updateProgress only updates progress three fields, does not fill title/album/cover)
- Cause: After first service start, only waits fixed 260ms then writes state; if service onCreate not finished, `svc` is null and this state carrying full metadata is lost. Subsequent per-second `mediaProgress → updateProgress` does not touch title/album/coverUrl; pushNotification keeps using empty title.
- Impact: Once lost, for the whole song (3-5 minutes) notification bar/lock screen/headset display stay at "Ripple · Not playing" until track change.
- Recommendation: Retry 260ms until `get() != null` (with attempt cap); or `updateProgress` fills latest full fields before pushing when `title.isEmpty()`.

### J-03 [medium] `window.__rippleMediaUnavailable` not defined in frontend: "background playback restricted" prompt channel is dead (measured grep 0 hits)

- Location: `MainActivity.java:1382-1384` (Java call); grep `__rippleMediaUnavailable` across `app/` 0 hits (the other 9 Java→JS callbacks all really exist; team lead checked each)
- Cause: When both startForegroundService/startService fail, Java calls a frontend-nonexistent callback; comment at `:1379-1381` "let the web page know ... give a 'background playback restricted' prompt" is an empty promise.
- Impact: Combined with real scenario — after service reclaimed by system, WebView song still playing, every second mediaProgress tries to restart service; Android 12+ prohibits background startForegroundService; after two failures reaches dead callback: **notification silently disappears, lock screen/headset controls all gone, and no prompt**.
- Recommendation: Add `window.__rippleMediaUnavailable` in frontend (following `__rippleMediaCmd` registration), prompt "Background playback restricted by system, return to App to resume"; or accept current state but correct the comment.

### J-04 [medium] Paused notification can be swiped away, service still foreground-kept, idle suicide blocked by sink → control entry disappears without self-healing

- Location: `PlaybackService.java:536` (`.setOngoing(playing)`), `:93-114` (idleCheck suicide condition is "no sink and no report for 5 seconds")
- Cause: When paused `setOngoing(false)` makes notification swipeable; after removal service is still foreground, and as long as App has sink non-null, idleCheck never exits. Notification is not rebuilt before playing flips.
- Impact: After pause + swipe away notification (common action), returning to App and pressing play leaves no restored notification entry for a while; process kept alive by FGS for nothing.
- Recommendation: Also `setOngoing(true)` when paused ("playing session" semantics, consistent with mainstream players); or at least ensure first update when playing flips true always rebuilds notification (current logic partially covers).

### J-05 [medium] CrashLog.record synchronously called on main thread in ~20 non-crash paths (MediaStore query + cross-process disk write)

- Location: `CrashLog.java:259-265` (record synchronous write), 20 call sites in `MainActivity.java` (`196/392/401/463/570/850/1275` etc., all non-crash catch branches like cookie-init / edge-to-edge / webview-client / login-open)
- Cause: 1.2.2's J-01 only moved `step()`/`recordExitInfo()` to background; `record()` remains synchronous because "crash path must be synchronous" — design is correct, but MainActivity uses it as ordinary error logging; every trigger is a main-thread MediaStore query + full disk write. In failure scenarios (exactly when record is frequent), main thread stalls tens of ms per call, same problem class as J-01 through a different entry point.
- Recommendation: Add `recordAsync` entry to record, switch the dozen non-crash paths to it; keep two crash handler sites synchronous.

### J-06 [medium] B-2 remediation promised "manual 'I have logged in' retry" path does not exist: finishLoginFromWeb is dead entry (measured grep 0 hits)

- Location: `MainActivity.java:994-1004` (comment promise), `:1078-1087` (finishLoginFromWeb implementation), `HttpBridge.java:149-152` (loginFinish bridge); grep `loginFinish` across `app/` 0 hits
- Cause: Comment says "manually click 'I have logged in' goes through finishLoginFromWeb, clears cooldown and retries immediately", bridge exists, but frontend has no button calling it. Frontend login page only has loginCancel (→ loginClose, really called).
- Impact: When login is rate-limited, user can only wait for exponential cooldown polling (8s→16s→30s cap); B-2's intended "active retry" control not connected — a half-true fix where "logic implemented, claimed entry is empty".
- Recommendation: Add "I have logged in" button in login overlay calling `RippleNative.loginFinish(cbId)`; or delete bridge method + change comment, choose one to keep narrative and implementation consistent.

### J-07 [medium] HttpBridge still has 5 frontend-zero-call bridge methods, contradicting its own "delete zero calls = reduce attack surface" line

- Location: `HttpBridge.java:27-31` (header comment) vs `:130/:150/:155/:402/:446`
- Cause: Header comment deleted httpGet/exitApp/platform on grounds of "frontend zero calls", but under same standard still keeps `loggedIn()` (frontend uses `Netease.loggedIn` property), `loginFinish()` (see J-06), `logout()` (frontend uses `netease('logout')` command), `mediaStop()` (E-06 comment admits never called), `lockLyricOverlay()` (called internally by MainActivity, bridge entry uncalled). Same for `login_qr_key/login_qr_check` in `NeteaseClient` whitelist (frontend login only goes through embedded WebView). Each is "API surface free to abuse once page is injected"; `logout` can silently log user out.
- Recommendation: Handle together with J-06 — delete or complete frontend calls; same for command whitelist.

---

## 2. User experience

### E-07 [medium] `personal_fm` no-arg signature deduped in-flight: rapid "next" clicks get same FM batch

- Location: `app/js/netease.js:170-185` (call dedupes by `cmd + JSON.stringify(params)`), `:520-523` (personalFm always passes `{}`), call sites `app.js:3181/3760`
- Cause: Dedupe is "in-flight" semantics, correct for search/song_url; but `personal_fm` is a refresh-type read that **should return new content every call**. Rapid double-click on roam fallback `personalFm()`, second call reuses first Promise → two identical batches → duplicates in continuation queue (1.2.2 just added dedupe to roam queue; this puts duplicates in from source). Write operations already have `noDedupe` exit (`:561`); refresh-type reads do not.
- Recommendation: Change `personalFm()` to `{ noDedupe: true }`, or mix auto-increment sequence into signature.

### E-08 [medium] Persisted field `lastIndex` is dead data; `queueIndex` fallback branch semantics drift

- Location: `app/js/app.js:1475-1476` (writes lastIndex on every playTrack), no read point in repo (grep only coerceSettings/NUM_RANGE), `:6076-6078` (restoreLast uses findIndex not lastIndex), `store.js:105` (NUM_RANGE still clamps lastIndex)
- Cause: ① `lastIndex` write-only — 1.2.2 fixed queue index offset by switching to `findIndex`; field is residue, writing to disk every track change for nothing; ② `queueIndex` write semantics is "Player.index (position in saved queue)", but on restore queue may be rebuilt via `tracksFromIds` (online tracks not in cache are dropped); using old index on new queue may point to another song — fallback branch isomorphic to "index offset after truncation" that CHANGELOG itself fixed.
- Impact: `lastIndex` pure dead data; `queueIndex` fallback low-probability restores wrong track.
- Recommendation: Delete `lastIndex` (DEFAULTS/NUM_RANGE/write point three places); change `queueIndex` fallback to compute by `lastTrackId` position in `lastQueue`.

### E-09 [medium] "Add from link": `state.imports` has two incompatible shapes, no consumer

- Location: `app/js/app.js:4022-4030` (URL import writes **object array**), `app/js/store.js:491` (addFiles writes **plain id strings**), `:209/:226` (read/write passthrough); no code reads imports content (library restore actually uses IndexedDB `restoreLocal()`)
- Cause: Two writers each maintain a never-consumed list, persisted in full on every save(). Mixed shapes mean future real use must handle both structures.
- Impact: Wastes localStorage; misleading maintenance.
- Recommendation: Choose one — delete all imports read/write; or unify as object array and let `restoreLocal` use it as fallback list when IDB fails (`_volatile`); at least unify shape.

### E-10 [medium] Group/segmented controls lack selected-state accessibility semantics; library groups keyboard-inaccessible

- Location: `app/index.html:217-219` (segline `<b>`), `325-327` (themeSeg), `352-354` (perfSeg), `373-375` (qualitySeg), `574-579` (tabbar `<a href="#">`)
- Cause: Same page switches use standard `role="switch"` + `aria-checked` (`:332`), but all segmented selectors and bottom tabbar selected state only encoded in CSS class `on`; `<b>` not focusable — 1.2.2 just made album/artist groups clickable, but keyboard path still broken (group rows themselves have `role="button" tabindex="0"`, `app.js:1168/1186`).
- Impact: Screen reader users cannot perceive current tab; keyboard users cannot switch library groups. Accessibility broken between control types.
- Recommendation: Change segline/themeSeg etc. to `role="tablist"/"tab"` + `aria-selected`; add `aria-current="page"` to current tabbar page; add keyboard arrow handling to `<b>`.

### E-11 [low] `#npFrom`/song detail "sample library" fallback copy remains: sample library removed, copy still there

- Location: `app/js/app.js:1894` (`$('#npFrom').textContent`), `:3317` (song detail), `app/index.html:590` (initial HTML)
- Cause: Sample library removed earlier (sw.js:8 comment, store.js:69-73 `const DEMO = []`), but three fallback texts "sample library" remain. `source` can only be 'online'/'local' (grep store.js confirms), third branch unreachable — but HTML initial value really displays.
- Impact: Opening playback page when not playing shows a nonexistent concept "sample library" under "Now Playing".
- Recommendation: Change three texts to "—" or "Not playing"; also delete `DEMO` (store.js:73/368/557, `DEMO.concat` in `all()` can be cleaned).

### E-12 [low] restoreLocal only skips bad records without self-cleanup: repeated warnings every cold start

- Location: `app/js/store.js:411-444` (`bad++` then record remains in IndexedDB; `:440-444` same log every startup)
- Impact: Log noise; no "clean bad entries" entry; only clear entire library.
- Recommendation: Record bad ids and `dbDelete` each (needs new delete-by-key wrapper), or change warning to "corrupted, can remove by clearing library in settings".

### E-13 [low] eqCustom short arrays not padded: after old data migration some EQ bands silently zeroed

- Location: `app/js/store.js:148-153` (`v.slice(0, def.length)` truncates long but does not pad short), `player.js:266-274` (setEQBands indexes 5 filters; out-of-bounds undefined → 0)
- Impact: When localStorage has short array, 4th/5th band gains silently lost; UI custom curve inconsistent with actual output.
- Recommendation: Pad during coerce: `while (out[k].length < def.length) out[k].push(0)`.

### J-08 [low] LyricOverlay.applyProgressFill inner lambda reads field view without null recheck: hide race throws NPE recorded as fake crash

- Location: `LyricOverlay.java:334-367` (outer `if (view == null) return;` then post task; inner `:339` reads field `this.view`)
- Cause: hide() also on main thread queue; if executed first and sets view null, inner `view.getMeasuredWidth()` throws NPE — caught by try-catch(Throwable), no crash, but leaves a `lyric-fill` fake crash in crash records, polluting troubleshooting.
- Recommendation: Add null recheck at inner start, or capture local `final TextView v = view;` in closure.

### J-09 [low] WebView timers never pause after background pause

- Location: `MainActivity.java:1513-1534` (onPause decides pauseTimers based on **then-current** webPlaying), `HttpBridge.java:346-352` (setPlaying)
- Cause: Paused via notification after going background (onPause already ran and not paused then); "resume pause timers" timing never occurs again → setInterval keeps running, wasting power — exactly the power this code intends to save.
- Recommendation: `setPlaying(false)` and not foreground → call `web.pauseTimers()`; or JS visibilitychange cooperation.

### J-10 [low] Lyric overlay y-axis no upper clamp: can be dragged off-screen and unrecoverable

- Location: `LyricOverlay.java:514-516` (`lp.y = Math.max(0, ...)` only lower bound; x has clampX symmetric protection), `:260` (FLAG_LAYOUT_NO_LIMITS allows out-of-bounds)
- Impact: When unlocked, drag lyrics below bottom; position persisted; after restart still invisible; only "restore default position" rescues.
- Recommendation: y upper bound `screenH - view.getHeight()`, symmetric with clampX.

### U-01 [low] MainActivity.java:384 comment still references nonexistent "1.3.x": version-number comment cleanup claimed by 1.2.2 slipped through

- Location: `MainActivity.java:384` ("previously hardcoded 1.1.1, several versions behind actual 1.3.x")
- Cause: CHANGELOG 1.2.2 "code cleanup" section (CHANGELOG.md:123-124) claims cleaned nonexistent version numbers in comments (1.2.22/1.2.23/1.2.4/1.3.x), this one unchanged — evidence of "32 items fully covered" omission.
- Recommendation: Change to descriptive wording "several versions behind actual version".

### SW-02 [low] SW offline PWA open has silent online-feature failure, no proactive "currently offline" prompt

- Location: `app/sw.js` (SHELL covers all shell resources, excludes `/ripple-token.js` and `/ncm/*`), `index.html:737` (token script `onerror="void 0"` silent)
- Cause: Offline PWA open loads shell; all online operations fail; no "currently offline" prompt on first screen; user must hit a failure first. Another side of SW-01 theme: SW-01 is "online fetched then offline", this is "first offline open".
- Recommendation: When `navigator.onLine === false`, show status prompt on home page directly (not via toast queue), or distinguish "offline" vs "server unreachable" in proxyCall failure message.

### U-02 [low] `.ripple-cookie/.ripple-token` atomic-write temp files not protected by .gitignore (measured `git check-ignore` exit 1)

- Location: `server.js:202/:435` (`tmp = FILE + '.tmp-' + process.pid`), `.gitignore:13-14` (exact names only)
- Cause: R-14 tmp+rename fix itself correct, but `.tmp-<pid>` files left by "killed mid-write" contain plaintext login state/token, and `git status` exposes them as untracked.
- Recommendation: Add `.ripple-cookie.tmp-*`, `.ripple-token.tmp-*` to .gitignore (or wildcard `.ripple-*tmp*`).

---

## 3. Other aspects (consistency / docs / build / defense in depth)

### S-04 [low] server.js:9 comment references nonexistent `settlePageNonce`, and "one-time" contradicts implementation

- Location: `server.js:9` ("issue one-time short-term token (see settlePageNonce)"); grep repo only this one; `:344-346` explicitly says "here we do not do 'allow only once'"
- Cause: 1.2.2 specifically cleaned false version-number references in comments; same class "comment points to nonexistent thing" slipped through here.
- Recommendation: Change to "issue short-term token on page load (issueToken / browserSignalOk)".

### S-05 [low] `hostMatches` accepts candidate with any scheme (ftp:// also passes)

- Location: `server-security.js:71-79` (only compares host, does not validate protocol)
- Impact: Browsers won't actually send Origins with these schemes; only slight widening when combined with non-browser signals; defense-in-depth deficiency, not exploitable vulnerability.
- Recommendation: `if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;`

### S-06 [low] `browserSignalOk` accepts `Sec-Fetch-Mode: cors`, contradicting same-function comment

- Location: `server-security.js:114-119` (comment lists only no-cors/navigate as valid; code includes `cors`; claim "not in these values = forged junk" does not hold for cors)
- Cause: Browsers do send `mode: cors` for same-origin fetch(); allowing it may be intentional, but comment and tests do not acknowledge it. Currently `:114` already enforces site=same-origin, attack gain ≈0; documentation-code drift.
- Recommendation: Add cors and semantics (same-origin fetch()) to comment, or tighten whitelist and add corresponding test.

### U-03 [info] lint/format configs exist in name only: no package.json, no CI lint step, CONTRIBUTING does not mention

- Location: `.eslintrc.json` (defines no-undef=error etc.), `.prettierrc`, `.github/workflows/build.yml:30-44` (only runs `node --check`)
- Impact: Rules never executed, never fail on violations.
- Recommendation: Add `npx eslint app/js server.js` to CI, or delete both configs and state "format by convention" in CONTRIBUTING.

### U-04 [info] `uncaughtException` swallow-all strategy inconsistent with comment boundary description

- Location: `server.js:1042-1049` (comment says fallback only for "occasional exceptions nobody awaits"; implementation swallows all synchronous exceptions after registration point)
- Recommendation: At least log repeated-response class, or comment true boundary.

### U-05 [info] CALL_TIMEOUT coverage incomplete: 8+ commands fall to 22s one-size-fits-all default

- Location: `app/js/netease.js:36-48` (only 10 commands listed); `heart_mode/song_detail/comment_add/personal_fm/toplist/personalized/user_playlist/simi_song` etc. all use DEFAULT_TIMEOUT
- Cause: 1.2.2 fixed H-8 on rationale "give budget by expected command duration", but only covered named commands.
- Recommendation: At least give separate budgets to `heart_mode`, `song_detail`, `comment_add`.

### U-06 [info] Dead code/dead config three places

- `like_list: 30000` timeout budget (`netease.js:39`): `like_list` command has no caller (real command is `likelist`, `netease.js:466-468`), server.js and NeteaseClient have no such case.
- `DEMO` remnants (`store.js:73/368/557`): comment admits "kept for old code compatibility", grep no consumer (clean up with E-11).
- `#i-order` icon **is not dead code** (team lead disproved one false positive): it is consumed at `app.js:2790` via `'i-' + m.icon` dynamic concatenation (sequential playback mode icon); keep.

### U-07 [info] Other Android small items

- `PlaybackService.java:458-460`: when paused and position=0, PlaybackState uses STATE_NONE; some ROM notifications do not show progress bar; STATE_PAUSED is more stable.
- `themes.xml:11`: `windowLightStatusBar=false` fixes dark icons; light theme first frame may be briefly unreadable (JS auto-corrects, first frame only).
- `NeteaseClient.java:336`: `r.contains("\"code\":301")` string matching to judge not logged in; whitespace/escaping in response causes missed detection; recommend `optInt("code")==301`.
- Two UA concatenation strategies inconsistent (`MainActivity.java:385` concatenates system UA, `PlaybackService.java:490` fixed Mozilla), no functional impact.
- `strings.xml` only app_name; Java hardcodes Chinese; future i18n needs full migration.

### U-08 [info] Window info diagnostic line merged into "software logs" (team lead disproved one false positive)

- `app.js:5855-5876` `winInfoText()` still in use (showLog → software logs modal); `index.html:356-363` comment should be understood as "no longer place separate diagnostic line here"; but the comment literally still describes existence of a "read-only diagnostic line"; recommend adding "merged into software logs" to avoid misleading.

### U-09 [info] Other docs/config verification results (clean)

- Version chain consistent: `version.json`(122/1.2.2) → `build.gradle:27-28` → `app/js/version.js` → `sw.js:1` cache name `ripple-122` → CI grep anchors all hit.
- 10 language cross-links all valid (5 Chinese ↔ 5 English, target files exist).
- `.gitignore` consistent with git-tracked manifest: 81 tracked files no runtime state leakage (`.ripple-cookie/.ripple-token/.dsh/.agent-teams/.workbuddy/docs/code_review_record` not in repo); `debug.keystore` tracked per comment requirement (public-password debug cert, ensures stable signing).
- Tests 60/60 passed (lrc 38 + server-security 22), consistent with CHANGELOG "38 → 60".
- CSS variable definition/use comparison no gaps (previously suspected `--c/--cover-size/--ln-size/--h` are JS `setProperty` injected or inline style local variables, not defects).

---

## 4. 1.2.2 remediation authenticity check (fake-fix special)

The team lead and 7 review segments verified every remediation claimed in CHANGELOG 1.2.2 against source; **all are genuine fixes, no new fake fixes found** (previous round found two fake fixes; this round's second fixes are in place):

| Claimed fix | Verification result |
|---|---|
| Resume guard registered at function start (E-08 second fix) | ✅ True: `app.js:6059` first line `const myRestore = ++App._restoreSeq;`; `stillMine()` checks before `applyPos`/queueSet complete |
| "Load more" appendChild (E-01 second fix) | ✅ True: `app.js:4696-4716`, append to list tail + old-cache fallback rewrite |
| `Player.load(t, false)` cold start no sound | ✅ True: `app.js:6162` passes boolean; `player.js:437` load side normalization closed |
| Esc reuses `__rippleBack` determination | ✅ True: `app.js:4479-4498`, modalTop → sheet classification → closeNP |
| Roam continuation queue dedupe + cap 300 | ✅ True: `app.js:3193-3210`, `have` set + `ROAM_QUEUE_MAX` truncation + index shift correction |
| EQ preset whitelist unified | ✅ True: `store.js:120` = player/UI list + `MIGRATE.eq` jazz/classical→off |
| `.local` access unified into server-security | ✅ Determination function really unified (issuance/auth same `sec.hostAllowed`); but the unified determination itself has S-01 semantic hole |
| Library album/artist groups clickable | ✅ True: `app.js:3894-3903` + group row `role="button" tabindex="0"` (`1168/1186`), group view uses unfiltered list to prevent "after entering album then switching tab only one left" |
| Hero change-song queuing | ✅ True: `app.js:779-826` `_roamHeroQueued` keeps only last + busy toast |
| Refresh profile goes through invalidateHomeCaches | ✅ True: `app.js:986/1304/4269` |
| Slider bubble data-set/data-opt dual recognition | ✅ True: `app.js:3714` `el.dataset.set || el.dataset.opt` |
| Playlist truncation renders copy only | ✅ True: `app.js:3520` |
| check-class notification exception | ✅ True: `app.js:5948` |
| `.about-note` contrast --text2 | ✅ True: `components.css:26` |
| CrashLog background thread + crash path synchronous | ✅ True: `CrashLog.java:93-132/138-151`, IO_LOCK separated, lock order fixed |
| LogBridge.forceWrite called on crash | ✅ True: `LogBridge.java:111-121`, only call site `CrashLog.java:181` |
| song_detail per-item try/catch | ✅ True: `NeteaseClient.java:479-484` |
| Crash report version runtime read | ✅ True: `CrashLog.versionOf` + fallback shape exactly matches sed anchors/CI grep -F |
| Delete recordRaw / hideSliderTip | ✅ True: repo grep zero residue |

**Remediation leftovers** (not fake fixes, but same theme incomplete): whitelist unification only did eq (E-01/E-02/E-03), comment cleanup missed two places (U-01/S-04), "delete zero-call bridge methods" line not fully enforced (J-06/J-07).

---

## 5. Aspects checked and clean (team lead recheck + segment self-reports)

- **DOM and resources**: index.html 209 static ids no duplicates, all correspond to JS references (unreferenced ids are SVG symbols/CSS anchors; `#i-order` consumed via dynamic concatenation); sw.js SHELL lists 15 files all exist; manifest/viewport/inline theme script correctly fallback bad values.
- **XSS**: `esc()` covers full escape and used in 54 interpolations; lyrics/queue/account cards use textContent; no injection point found where user data directly concatenated into innerHTML. Modal stack implementation clean (focus trap, blur keyboard, stack back, aria-labelledby).
- **IndexedDB**: dbPut/dbAll/dbClear onabort fallbacks complete; onversionchange clears connection and promise together; restoreLocal per-item try/catch + link import separate restore path correct.
- **netease.js protocol layer**: code string normalization, needLogin flag, in-flight dedupe finally cleanup, HTML response identification implemented correctly; API names cross-checked with `NeteaseClient.java` 24 cases and server.js case table in both directions consistent (no frontend calls nonexistent backend command).
- **server.js**: port parameter validation (`0x50`/`8e3` rejected), request body byte limit, /ncm method restriction, rate limit after auth, static serving prefix validation + stream error fallback, cookie serial merge queue, token ::ffff: normalization consistent both sides, weapi encryption consistent with prior measured conclusions.
- **Android**: bridge thread entries all converge to runOnUiThread/main.post; render process crash rebuild (detach→destroy + bootToken); onDestroy cleanup chain complete; WebView security switches all off (file/content access/mixed content); PendingIntent all IMMUTABLE; component export surface clean; allowBackup=false protects MUSIC_U; 126.net cover forced https self-consistent; minSdk/targetSdk consistent in three places; FGS type declaration + Android 14 permissions complete.
- **Build chain**: sync-version.sh double s-expression branch-by-branch derivation no false negatives; build-apk.sh package injection three defenses complete, keystore missing fail-fast; CI five grep anchors measured hit.
- **Performance**: renderLibrary/renderNP signature short-circuit, ResizeObserver single publish source, LogBridge 700ms throttle + jsError 3s rate limit, notification fingerprint cache, bridge thread pool bounded queue.
- **app.js second half supplement (segment 6 self-report)**: 127 `$('#id')` compared against index.html all pass; bindSeek `_seeking` cross-function closure correct; `_searchSeq`/`_plSeq` request sequence checked in three places; modal stack no TDZ, focus trap/aria/Esc/back key closure correct; status bar lyric cross-bridge methods and LyricOverlay/MainActivity signatures all exist; toast stack cap/dedupe key correct, ICONS table 37 symbols all exist in index.html; restoreLast applyPos closure capture + double stillMine check; color picker HSV↔RGB round-trip lossless; renderQueue/renderLyric signature short-circuit, bindLyricScroll idempotent prevents duplicate binding; memory leak surfaces (revoke/rAF/timer/rebind prevention flags) item-by-item no new leaks.

---

## 6. app.js second half supplementary findings (3100-6240, segment 6)

> This segment reviewer also verified 11 fixes claimed by 1.2.2 within this range (guard moved earlier/appendChild/autoplay boolean/Esc/roam dedupe cap/group clickable/hero queuing/invalidateHomeCaches/data-opt/playlist truncation/check exception) as genuine, consistent with Section 4; below are newly found issues in this range (team lead rechecked each).

### E-14 [medium] Playback mode cycle button triggers real side effects when passing "heart/roam": queue wholly replaced

- Location: `app/js/app.js:4121-4136` (`#npMode` click cycle), `:4134-4135` (passing heart/roam levels `await applyHeartMode()/applyRoamMode()`)
- Cause: Mode button semantics is "cycle playback modes"; other levels only change state; but cycling through `heart` (logged in) really fetches heart queue and wholly replaces `Player.queue`; passing `roam` really extends roam queue once. User wants to switch from "list loop" to "random", passes two heavy-side-effect levels in between, queue replaced twice, each hitting a group of APIs.
- Impact: Logged-in user clicking mode button once may trigger 1-2 API calls and wholly replace playback queue; rapid clicking behavior unpredictable.
- Recommendation: Mode cycle only changes `S().playMode` and UI; heart/roam queue generation as separate action (or skip during cycle and prompt "click again when in that mode to generate queue").

### E-15 [medium] Link-imported tracks restored as `source:'online'` after restart: never visible in "Downloads" view, playback element routing inconsistent with first play

- Location: `app/js/store.js:415-426` (restoreLocal restores `remoteUrl` records as `source:'online'`), `app/js/app.js:1194-1200` (download branch checks `t.source==='local' && t._blob`), `app/js/player.js:129-134` (`_pickEl` first checks `source==='online'` → elA; `remoteUrl` elC check never reached)
- Cause: "Add from link" stores with `remoteUrl:true`; on restart restore rewrites `source` to 'online'. Three-chain: ① "Downloads" tab satisfies neither condition; link-imported songs disappear from downloads view after restart; ② `_pickEl` check order makes same song first play use elC (cross-origin direct link element without crossOrigin, specially designed by 1.2.2 B-4), after restart use elA (online stream element); element routing self-contradictory; if third-party direct link lacks CORS headers elA mutes/fails; ③ It appears in "Online" filter but semantics is "My Links".
- Recommendation: restoreLocal keeps `source:'local'` for `remoteUrl` records; `_pickEl` move `remoteUrl` check before `source==='online'`.

### E-16 [medium] Search page scroll prefetch does not clear session: intro-state scroll inserts old keyword next page into intro layout

- Location: `app/js/app.js:4101-4108` (scroll listener only checks `_searchSession` exists and loading), `showOnlineIntro()` (`:4821-4833` only clears `App.onlineResults`, not `_searchSession`), `renderSearchDefaults()` (`:1228` same)
- Cause: After clearing search/returning to intro, `_searchSession` still previous search session; user scrolling in intro triggers prefetch → `loadMoreSearch` appends to a container whose innerHTML has been overwritten and no longer contains `#searchSongList` → fallback path inserts result rows into intro area parent, page shows "orphan result rows", count inconsistent with UI.
- Recommendation: Set `_searchSession = null` in `renderSearchDefaults()` and `showOnlineIntro()`.

### E-17 [medium] openPlaylist cache-hit path does not fill tracks: old cache (detail 0 tracks) second open always "empty playlist"

- Location: `app/js/app.js:3493-3510` (fill logic only in `!data` branch)
- Cause: If first open `playlistTracks` returns empty array due to network jitter, `tracks: []` already cached by `App._plCache.set`; subsequent cache hits skip filling, render "empty playlist"; Map has no TTL, no retry entry in session.
- Recommendation: On cache hit also validate empty tracks and refetch/write back; or only cache when tracks non-empty.

### E-18 [medium] Comment panel neither refreshes nor closes on track change: shows comments not belonging to current track

- Location: `app/js/app.js:3282-3286` (wantId guard only drops new request), `openComments/closeComments` (`:3221-3228` manual toggle, no track linkage)
- Cause: When comment panel open and track changes, `showComments` wantId guard drops new request correctly, but panel content still old song's comments, `#cmtCount` also stale — "panel still open, song already changed".
- Recommendation: In `Player.on('track')`, if `#cmtSheet` open call `closeComments()` or reset skeleton.

### E-19 [low] Auto-extend queue pops a pair of toasts every 2-3 songs: roam users with "in-app notifications" enabled get periodic spam

- Location: `app/js/app.js:3177` (`extendRoam` entry unconditionally toast), `:1707-1741` (needmore auto trigger)
- Cause: Auto-extend queue is background behavior; entry toast + success toast appear in pairs every time; contradicts 1.2.1 "notifications not intrusive" design intent.
- Recommendation: Remove entry toast on needmore automatic path (downgrade to Log.add), only prompt on manual `applyRoamMode()`.

### E-20 [low] "Sync My Likes" cloud union rolls back local unlikes: unliked songs added back next sync

- Location: `app/js/app.js:1390-1401` (`merged = new Set(liked.concat(mapped))`), entry `:4376`
- Cause: After locally unliking (`:4239-4245` calls `Netease.like(id,false)`), clicking "Sync My Likes" merges entire cloud list back; unlike silently rolled back.
- Recommendation: Record "locally unliked" set and exclude from merged, or bidirectional diff with cloud as source of truth.

### E-21 [low] `#rowImport` import failure no fallback: catch missing, toast stuck at "Importing…"

- Location: `app/js/app.js:3982-3992` (`await Store.addFiles(files)` no try/catch)
- Impact: On exception path (directory/permission), user stuck at "Importing…" with no result feedback.
- Recommendation: Wrap try/catch, on failure `toast('Import failed', e.message, 'warn')`.

### E-22 [low] `__rippleLyricMoved` returned coordinates unvalidated: native abnormal NaN/huge value permanently corrupts overlay position

- Location: `app/js/app.js:4966-4970` (`S().sbX = x; S().sbY = y;` persisted directly)
- Impact: Bad values take effect silently; next startup overlay displays off-screen ("restore default position" entry exists, can rescue).
- Recommendation: `Number.isFinite` validation + range clamp before persisting.

### E-23 [low] Roam queue truncation can truncate "current song itself": 1.2.2 fix only treated index offset (measured simulation confirms)

- Location: `app/js/app.js:3204-3207` (`slice(-300)` + index shift formula)
- Measured: seed at queue head index=0, base 50 + add 280, `queue[0]` is another song and `index` clamped back to 0 — `Player.track` still points to truncated seed song; next()/queue highlight/click queue item all misaligned. CHANGELOG-claimed "index offset" fix only covers general case index ≥ truncation count; half fix (general case indeed fixed correctly).
- Recommendation: After truncation verify `queue[index].id === Player.track.id`; if not, reinsert current track at queue head then `queueSet(queue, 0)`.

### E-24 [low] toggleLyric defined but never called (dead code)

- Location: `app/js/app.js:3119-3121`; grep repo only this one (direct calls to expandLyric/collapseLyric bypass it)
- Recommendation: Delete (3-line pure derived function, negligible).

### E-25 [info] `Player.playAt` defer branch passes `track` parameter instead of `list[i]`: fragile contract point

- Location: `app/js/player.js:693-702`
- Note: Reviewer initially reported high (hero start misalignment), after full chain recheck (playTrack `list[i]` reference unified replacement, existing callers all satisfy `list[i] === track`) **self-withdrew and downgraded** to medium contract issue; team lead recheck confirmed current repo has no user-visible wrong playback path, set info. Future new call sites where `list[i] !== track` will write resolution result to track but play list[i] as another song.
- Recommendation: Change defer branch to `g.RippleApp.play(list[i], list)` so "play list[i]" semantics consistent in defer/direct branches.

### E-26 [info] `.grab` pull-down close only binds touch, comment says "mouse (desktop debugging) also supported"

- Location: `app/js/app.js:5729-5731` (only `touchAction='none'` CSS line, no pointer listener)
- Recommendation: Add pointer drag or correct comment (same class as "comments overstate" cleaned by 1.2.2).

### E-27 [info] restoreLast comment says "max 25s per level", actual no per-level timeout mechanism

- Location: `app/js/app.js:6132-6134` (comment gives precise number); `6104` loop `await Netease.songUrl(...)` no timeout wrapper (underlying `song_url: 25000` has 25s budget; comment and mechanism roughly match, but "max 75 seconds" is inference from three 25s, not mechanism guarantee)
- Recommendation: Change comment to descriptive wording, or give each level Promise.race timeout.

---

## 7. Java small files and resources (team lead close-read supplement)

> Segment 7 (Java small files + CSS + docs) was finally completed and delivered; its findings merged with this section and Section 9; overlapping items with team lead independent recheck (J-11 = its finding 2, J-05 = its finding 7, U-01 = its finding 8) got second confirmation.

### J-11 [low] Private directory `crash-trace-*.txt` accumulates indefinitely: trace/exit-info writes create new timestamped files each time, crowding out crash forensics retention window

- Location: `CrashLog.java:143-145` (`flushTrace` → `writePrivate(ctx, "trace", text)`, filename `crash-<timestamp>-trace.txt`), `:151-155` (`recordExitInfo` → `writePrivate(app, "exit-info", text)`, filename `crash-<timestamp>-exit-info.txt`), `:340` (prune lists directory condition `n.startsWith("crash-") && n.endsWith(".txt")`)
- Cause: `writePrivate` filename template is `"crash-" + stamp() + "-" + tag + ".txt"` — `trace` and `exit-info`, two high-frequency tags, create a **new timestamped file** every write. `flushTrace` called on every crash, `recordExitInfo` possibly on every startup; these files also match prune's `crash-*` prefix (counted in 10-file quota), but they are not crashes: every crash/startup evicts a **real crash** forensics file; quota filled by trace/exit-info then earliest crash files start being deleted.
- Impact: After long use, real crash forensics in private directory may be pushed out of retention window by high-frequency trace/exit-info files (download directory copy is overwrite, unaffected; private directory copy is pure history accumulation).
- Recommendation: `flushTrace`/`recordExitInfo` private-dir writes also use fixed-name overwrite (e.g., `crash-trace-latest.txt`), or prune counts separately (keep 1 each for trace/exit-info).

### J-12 [info] `Weapi.rsaNoPadding` leading-zero handling comment slightly inconsistent with implementation (no functional impact)

- Location: `Weapi.java:60-66` (`int off = (raw.length > MOD_BYTES && raw[0] == 0) ? raw.length - MOD_BYTES : 0;`)
- Note: BigInteger's toByteArray() adds a leading 0x00 when high numeric byte is 0 (total = 129 bytes); `raw.length > MOD_BYTES && raw[0]==0` handles this case correctly; exactly 128 bytes with highest bit 0 (raw[0]==0 but length==128) outputs as-is — plaintext block already zero-padded on left, RSA math result identical. Consistent with `NeteaseClient`/`server.js` weapi implementations (previously measured). Only comment "remove leading 0 possibly added by BigInteger" does not mention second case; no functional impact.

### Clean confirmation (Java small files)

- `CrashLog`: thread model exactly as comment (step/recordExitInfo background, record/flushTrace synchronous), IO_LOCK wraps all actual disk paths, lock order LOCK→IO_LOCK fixed; crash handler chain restored correctly (prev.uncaughtException not swallowed); `record` takes TRACE snapshot inside lock to avoid concurrent append/toString exceptions; version runtime read + fallback shape exactly matches sync-version.sh sed anchors and CI `grep -F` assertions; prune dual directories, only deletes own naming-rule files and confirms path inside target directory.
- `LogBridge`: add only in memory, single-thread executor + PENDING merge, WRITE_LOCK (outside LOCK, fixed order) prevents background write and forceWrite truncating each other, content unchanged skip, jsError 3s rate limit, daemon thread; `forceWrite` idempotent (returns early if appCtx blank).
- `PublicFile`: MediaStore 29+ / fallback directory two-level placement, Cursor finally close, write failure silent no crash, consistent with comment promise.
- `RippleApp`: crash capture installed only once (idempotent + Application Context), boot_streak threshold 3 + comment fully records evolution from 1 to 3; readPreviousExit only reads non-active exit, fixed-name overwrite; versionTag exceptions all swallowed and shape protected by sed.
- `Weapi`: consistent with NeteaseCloudMusicApi crypto.js (preset key/IV/modulus char-by-char comparison correct), Base64 self-implementation padding correct.
- `StrictModes`: 10 lines, volatile switch, consistent with RippleApp/MainActivity reads/writes.

---

## 8. CSS / docs supplementary findings (segment 7, team lead rechecked)

### C-01 [medium] ≥600px breakpoint overrides panel collapse offset and loses "+40px off-screen margin": short panels expose top when collapsed

- Location: `app/css/responsive.css:196` (`transform:translate(-50%,101%)`) ↔ `app/css/base.css:741` (`translateY(calc(100% + 40px))`, and `:728-740` full reason comment)
- Cause: 1.2.x changed panel collapse offset to "own height + 40px" (101% relative to own height; short panels after padding/border subtraction expose top — base.css comment records "mysterious extra comment bar at bottom" case); ≥600px breakpoint override **not updated**, same file landscape block (responsive.css:311) already uses new form; only this block missed.
- Impact: Width ≥600px (large phone/tablet/landscape), comment/equalizer short panels expose a strip at top when collapsed.
- Recommendation: Change to `transform:translate(-50%,calc(100% + 40px))`.

### C-02 [medium] Expanded lyric translation line still "--text3 with opacity": same class as 1.2.2-just-fixed `.about-note`, missed

- Location: `app/css/base.css:1022` (`.lyric .ln .tr{color:var(--text3);opacity:.7}`) ↔ `components.css:18-26` (about-note fix and "do not stack opacity again" comment), CHANGELOG.md:70-72
- Cause: Light theme `--text3 = rgba(23,19,27,.52)` times 0.7 gives effective alpha ≈0.36, contrast ~2.5:1; dark ~2.9:1 — 11.5px body-level small text both themes below WCAG AA 4.5:1. Repo separately addressed contrast for non-current lyric line (`--lyric-dim` 5.95:1/6.26:1), exactly indicating "lyrics are body-level" is repo's own standard.
- Impact: Users with "lyric translation" on have hard-to-read translations in both themes.
- Recommendation: Same method as `.about-note` — independent token (`--text2` or new `--lyric-tr`), remove opacity stacking.

### C-03 [medium] `.eq-note.warn` hardcodes `#e0a84f`: warning text contrast ~1.8:1 in light theme

- Location: `app/css/base.css:776`; only consumer `app/js/app.js:4986` (status bar lyric panel floating-window permission warning)
- Cause: Light background `#F1EEEA` (luminance ≈0.86) with `#e0a84f` (≈0.44) → ≈1.8:1; dark theme 8.8:1 fine.
- Impact: Light theme users can hardly see this "go authorize" warning; floating-window permission guidance flow effectively broken in light theme.
- Recommendation: Make warning color dual-theme token (light theme darkened to ≥4.5:1).

### C-04 [medium] SECURITY.md (Chinese/English) still claims `usesCleartextTraffic="true"`; actual manifest already changed to networkSecurityConfig default cleartext forbidden

- Location: `SECURITY.md:76`, `docs/en/SECURITY_en.md:74` ↔ `AndroidManifest.xml:30` (comment), `network_security_config.xml:9-22` (`cleartextTrafficPermitted="false"`, only 127.0.0.1/localhost allowed)
- Cause: 1.2.x tightened cleartext but docs not updated — docs say "cleartext open", implementation is actually **stricter than docs claim**.
- Impact: SECURITY.md is external auditors' threat-model baseline; outdated description misleads subsequent trust assessment; both language versions stale.
- Recommendation: Rewrite both SECURITY versions to "cleartext forbidden by default, only loopback debugging exception".

### C-05 [medium] Bottom capsule toast (toastBottom) position overlaps dock by ~40px, covering mini player

- Location: `app/css/base.css:1127` (`bottom:calc(var(--safe-b) + 96px)`) ↔ `layouts.css:45` (dock `bottom:calc(var(--safe-b) + 78px)`) + `base.css:317` (dock-inner height 60px)
- Cause: Dock occupies safe-b+78 → +138; toastBottom bottom at +96, own height 40-47px → occupies +96 → ~140, overlaps dock ~42px, exactly covering song title/control area. Comment says "floating just above dock"; 96px clearly miscalculated (should be ≥138).
- Impact: During 2.5 seconds of "press back again to exit" prompt, mini player visually mostly covered (pointer-events:none does not block clicks but blocks view).
- Recommendation: Change to `bottom:calc(var(--safe-b) + 146px)` (138 + 8px breathing).

### C-06 [low] A batch of zero-consumption CSS tokens (dead variables)

- Location and evidence (grep `var(--X)` repo zero hits): `--r-lg/--r-md/--r-sm` (base.css:60-62), `--radius` (:80), `--shade` (:104/:130 two theme copies), `--np-cover-max` (responsive.css:33/47/55 three definitions, only occurrence is :239 comment), `--anim` (base.css:40 definition — JS writes every frame at `app.js:378`, CSS zero consumption, "writer exists, reader absent" dead chain)
- Impact: Misleading maintenance (especially `--np-cover-max` and `--anim` look used); three breakpoints maintain an ineffective token.
- Recommendation: Delete; `--anim` also delete JS write line (`app.js:378`), or note reason for keeping.

### C-07 [low] `rowHTML()` renders a permanently `display:none` `.r-al` node for every row

- Location: `app/js/app.js:609` (each row outputs `<div class="r-al">…</div>`) ↔ `base.css:412` (`.row .r-al{display:none}`)
- Impact: 300-row playlist × hidden divs with no display/no information, pure DOM weight (repo cleans other dead styles well; this is an orphan that slipped through).
- Recommendation: Remove from rowHTML, or restore as displayable column.

### C-08 [low] `.cmt-go` hardcodes `#062018`, bypassing dynamic color system `--accent-ink`

- Location: `app/css/components.css:174`; similar elements `.btn.solid` (base.css:1093) all use `var(--accent-ink)`
- Impact: Dynamic color to medium-luminance accent makes dark green text contrast uncontrolled on non-green accent; this one does not follow system when theme/cover color changes.
- Recommendation: Change to `color:var(--accent-ink)`.

### C-09 [low] VIP gold `#F0C86A` in three places ~1.4:1 in light theme

- Location: `base.css:409` (`.r-fmt.vip`), `base.css:569` (`.np-vip`), `layouts.css:162` (`.acct .badge`)
- Cause: All three `#F0C86A` (luminance ≈0.61) on light background ≈0.86 → ≈1.4:1, font size 8-9px; dark theme ≈9:1 fine. Same family as C-03 (hardcoded colors not adapted for light theme).
- Impact: VIP badge nearly invisible in light theme.
- Recommendation: Provide darkened gold token for light theme (e.g., #8a6d1f range), shared by three places.

### C-10 [low] Normal exit/background has no log flush: last ≤700ms logs stay in memory and die with process

- Location: `LogBridge.java:86-90` (throttled disk write) + `MainActivity` onDestroy (no flush) + `app/js/log.js:89` (logFlush only when native bridge lacks jsError; real APK does not trigger)
- Cause: Crash path fixed in 1.2.2 (forceWrite ✓); normal exit path is remaining gap — user finishes listening and exits normally, last batch of logs not persisted.
- Impact: Troubleshooting "issues after exit" finds Ripple-log.txt missing tail.
- Recommendation: In onDestroy (or JS pagehide/visibilitychange hidden) add `LogBridge.flush(ctx)` — async is fine, onDestroy still has alive window.

### C-11 [low] `perf-low` re-adds 46px full-screen parent blur to ambient light, contradicting base.css performance rationale for deleting it

- Location: `app/css/responsive.css:456` (`html.perf-low .ambient{filter:blur(46px)}`) ↔ `base.css:177-179` (parent blur defined as "source of frame rate halving" and removed)
- Cause: Low-end stops child animations; static blur seems once-only; but ambient consumes `var(--accent)`, and accent registers 0.5s color transition (base.css:76-78) — **every track change color extraction/theme change, low-end device recomputes full-layer 46px Gaussian blur**.
- Recommendation: Low-end use "wider gradient transition radius + no filter", or comment that this cost is intentionally accepted.

### C-12 [info] RippleApp safeMode comment drifts from implementation (2.6 seconds → actual 5000ms + onPageFinished)

- Location: `RippleApp.java:48-57` ↔ `MainActivity.java:333` (`BOOT_OK_DELAY_MS = 5000`)
- Recommendation: Rewrite comment per 5000ms/onPageFinished wording.

### C-13 [low] `NeteaseClient.post()` request output stream not closed: prevents connection entering keep-alive pool

- Location: `NeteaseClient.java:169-173` (`os.flush()` then no `os.close()`; finally only `conn.disconnect()`)
- Impact: Every weapi request rebuilds TCP+TLS (repo hits APIs multiple times per song), small reconnection overhead.
- Recommendation: Add `os.close()` (or try-with-resources).

---

## 9. Final statistics table (final wording, including segment 7 supplement)

> Team lead rechecked every finding from 7 segments against source: disproved 4 false positives (`#i-order` dead icon, "window info" diagnostic line disappeared, 4010 comment contradiction, "netease.js loaded before log.js causing bare Log"), accepted 1 reviewer self-downgrade (playAt defer contract high→info). Below is post-recheck wording.

| Severity | Items |
|---|---|
| blocker | 0 |
| **high (5)** | E-01 quality whitelist missing hires · E-02 playMode whitelist missing one/seq/rand · E-03 qualitySeg 4 levels vs 5 levels mismatch · S-01 *.local full-suffix wildcard · J-01 FGS foreground failure crash chain |
| **medium (28)** | Frontend: E-04 skip race · E-05 clear library cuts playback · E-06 empty queue dead buttons · E-07 personal_fm dedupe · E-08 lastIndex dead data · E-09 imports dual shape · E-10 segmented control accessibility · E-14 mode cycle side effects · E-15 remoteUrl routing · E-16 search session · E-17 playlist empty cache · E-18 comment panel · P-01 progress zeroed · N-01 login timeout race · SW-01 token script cached · S-02 token window eviction · S-03 401 misleading copy · Android: J-02~J-07 (mediaState loss/dead callback/notification swipe/record main-thread write/dead entry/dead bridge methods, 6 items) · CSS/docs: C-01 breakpoint offset override lost · C-02 translation line contrast · C-03 warning color contrast · C-04 SECURITY cleartext stale · C-05 toastBottom covers dock |
| **low (26)** | E-11~E-13 (copy residue/bad records/eqCustom) · E-19~E-24 (toast spam/sync rollback/import fallback/coordinate validation/roam truncation seed/dead code) · SW-02 offline prompt · S-04~S-06 · U-01/U-02 · J-08~J-11 (NPE race/timer/lyric out-of-bounds/1.3.x comment/trace accumulation, 5 items) · C-06~C-11, C-13 (dead tokens/hidden node/accent-ink/VIP gold/exit flush/perf-low blur/output stream not closed, 7 items) |
| **info (12)** | E-25~E-27 · U-03~U-09 (7 items) · J-12 · C-12 |
| **Total** | **71** |

> Note: U-08/U-09 two info items are actually "disproved false positive + clean verification" record entries, not counted in to-fix list; if counted only by to-fix wording, info is 10, total 69. Segment 7 and team lead independent recheck overlap three items (J-11 = its finding 2, J-05 = its finding 7, U-01 = its finding 8) each counted once; its "fake-fix verification" part consistent with Section 4 conclusion.

**Top 12 to fix first (benefit/cost order):**

1. **E-01/E-03 [high]** Close quality whitelist + UI levels together (both must change together)
2. **E-02 [high]** Complete `ENUMS.playMode` with 6 modes (one line)
3. **S-01 [high]** Tighten `MDNS_HOST_RE` to single-label + add rejection-direction tests
4. **J-01 [high]** FGS failure path: tighten retry within 5 seconds + establish startForeground on exit paths first
5. **SW-01 [medium]** SW passes through `/ripple-token.js` without caching (root of offline 401 chain)
6. **J-02/J-03 [medium]** mediaState 260ms retry + add `__rippleMediaUnavailable` frontend callback
7. **N-01 [medium]** Login timeout calls `loginCancel()` + catch adds status() probe
8. **E-04 [medium]** sourcefail 600ms skip adds track consistency check
9. **E-05/E-06 [medium]** Clearing library stops playback + empty queue dead buttons (same "unclickable/interrupted" experience group)
10. **C-02 [medium]** Lyric translation line contrast (same method as `.about-note`, one CSS place)
11. **C-04 [medium]** Rewrite cleartext section in both SECURITY.md language versions (security doc wording)
12. **S-03 [medium]** Change 401 copy to "refresh page to reissue" (one line)

> P-01 (progress zeroed) and C-01 (breakpoint offset override lost) did not enter top twelve, but are respectively real experience defects of "resume playback data loss" and "wide-screen short panel exposes top"; recommend fixing together with batches 1-2.