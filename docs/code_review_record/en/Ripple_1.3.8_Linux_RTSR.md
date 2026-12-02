# Ripple 1.3.8 · Linux Desktop Hands-on Test and Critical Review

> Object under test: `Ripple_1.3.8_amd64.deb` (corresponding to repository [WuWuoooo/ripple](https://github.com/WuWuoooo/ripple) v1.3.8; the CHANGELOG calls it "the fifteenth version")
> Test date: 2026-11-27
> Test environment: Ubuntu 22.04.5 LTS / headless cloud container / no GPU / no direct external network (outbound traffic goes through an authenticated proxy)
> Tester: not the developer; pure black-box testing + source cross-verification

---

## One-sentence conclusion

**The shell (design and interaction) is much better than expected; the engineering polish (packaging, error handling, media pipeline) is much worse than expected.**

It can install, launch, page through, search for songs, and pull playlists in my container, but **all cover images are broken, and pressing play immediately reports "the audio source may be invalid"**. After cross-verification, it is clear that this playback failure was **mainly caused by the test environment's network restrictions** (WebView could not reach the external network), not an inevitable crash. But it exposes a real design risk: **the data plane runs in Rust, while the media plane runs in WebView; the two network stacks behave inconsistently**. On machines that require an authenticated proxy / intranet / offline operation, this produces the bizarre state of "all data is correct, all images are broken, and nothing can play."

---

## II. Test method (reproducible)

| Item | Approach |
|---|---|
| Installation | `sudo dpkg -i Ripple_1.3.8_amd64.deb`; no conflicts; `/usr/bin/ripple`; single 5.8 MB file |
| Dependency installation | `libwebkit2gtk-4.1-0` (2.50.4 in the 22.04 repo), `gstreamer1.0-libav`, `gstreamer1.0-plugins-ugly`, `gstreamer1.0-plugins-bad` |
| Display | `Xvfb :99 -screen 0 1440x900x24` (no window manager / no GPU, pure software rendering) |
| Audio | PulseAudio `module-null-sink` virtual sound card (`/dev/snd` does not exist in the container) |
| Interaction | `xdotool` clicks/keystrokes + `import` screenshots |
| Attribution verification | Self-written Python + WebKit2GTK probe using the same WebView as the app to load remote images, determining "whether this is the app's fault or the environment's fault" |

Startup takes about 3 seconds. Cold-start memory: main process 38 MB + WebKit renderer process ~280 MB.

---

## III. Itemized scoring

| Dimension | Score | Notes |
|---|---|---|
| Visual and interaction design | ★★★★☆ | Liquid glass + dynamic cover-based color extraction + dual themes; restrained and professional, more polished than most big-vendor clients |
| Feature completeness | ★★★★☆ | Discover/search/playlists/playback/lyrics/equalizer/import/settings: everything expected is present |
| Packaging and dependency declaration | ★★☆☆☆ | The deb only declares webkit + gtk3 and lacks GStreamer decoders; 22.04 does not have webkit 4.1 by default |
| Error handling and diagnosability | ★★★☆☆ | Full-chain logging is a plus, but error text lumps "decoding/network failure" together as "invalid audio source" (minus) |
| Performance | ★★★☆☆ | 160% CPU idle without GPU; a degradation slider in settings can mitigate this |
| Documentation and engineering | ★★★★☆ | 233 tests, dual CI, single version source, CHANGELOG explains "why"—rare |
| Compliance risk | ★★☆☆☆ | Third-party NetEase Cloud client + private weapi + VIP track markers; personal use at your own risk |

---

## IV. What actually worked

- **Home / Discover**: daily recommendations, "Infinite Roam", "Random"; data is live (daily recommendations differ each day)
- **Search**: clicked the hot search "Jay Chou" and got 8 real playlists; playlist details pulled 145 tracks, with MP3 320k / AAC / WAV quality labels and VIP markers, in a dense two-column list
- **Playback page**: lyrics, lyricist/composer information, cover-linked theme color
- **Settings**: Chinese/English switching, dark/light/follow-system theme, dynamic cover color extraction, glass strength, animation speed, list density, audio quality preference (Standard→Hi-Res), volume, equalizer, fade in/out, gapless playback, volume normalization
- **Persistence**: after restart, language (English), theme (dark), and the last played track are all retained
- **Unauthenticated degradation**: the account area shows "Not logged in to NetEase Cloud"; the playlist area shows "No NetEase Cloud account bound yet"; no crash, no freeze

![Home](https://aka.doubaocdn.com/s/N4PoI9jBku)

![Playlist details](https://aka.doubaocdn.com/s/uRIcL9bXPV)

![Search](https://aka.doubaocdn.com/s/wU9Orzns6s)

![Settings · English dark mode](https://aka.doubaocdn.com/s/Myk7dNhBL3)

![Download and import](https://aka.doubaocdn.com/s/snAOxloFU5)

![After restart (settings persisted)](https://aka.doubaocdn.com/s/t2w0E8gyht)

---

## V. What failed

### 1) All cover images broken (P1, network-related)

All card covers are blue "broken image" placeholder icons.

### 2) Pressing play immediately reports an error (P0 perceptual level; environment-caused this time)

Popup: **"Playback error / The audio source may be invalid, try the next track"** + **"Resolving audio source…"**, then it automatically skips to the next track. The log (`~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt`) is very clear:

```
ONLINE: resolve 无意 neId=3448738711 cached=false level=2 trial=false
ONLINE: url ok level=exhigh br=320000 trial=false
PLAY: state playing
PLAY: source error, give up: The operation is not supported.
```

That is: **audio source resolution succeeds (exhigh 320k) → handed to WebView's `<audio>` → WebKit returns `MEDIA_ERR_SRC_NOT_SUPPORTED`**.

![Playback failure](https://aka.doubaocdn.com/s/8e054cpv4m)

### 3) "Import music from phone" panel is black and cannot be closed (P1, suspected real bug)

After opening it, the whole panel is black; it remains unchanged after 10 seconds, and **neither Esc nor the ✕ in the top-right corner can close it**; the process must be killed.

![Import panel black screen](https://aka.doubaocdn.com/s/oitli3VK4O)

---

## VI. Attribution: is it the environment's fault or the software's fault?

I performed three layers of elimination:

1. **It is not that the network itself is unreachable**: `curl` fetched NetEase Cloud image CDN and `music.163.com/song/...` APIs; both returned 200 with normal content.
2. **It is not missing decoders**: after installing `avdec_mp3 / mpg123audiodec / mpegaudioparse` and restarting the app, it still returned `The operation is not supported`; a PulseAudio null sink was also started in the container as a fallback sound card.
3. **It is not CORS**: source code `app/js/player.js:100-108` already cleanly handles "online streams go through elA, no crossOrigin is set" (the author has clearly been bitten by this before).

The final blow: I wrote a **Python + WebKit2GTK probe** using the same WebView as the app to load three remote images (NetEase Cloud CDN, `baidu.com/favicon.ico`, `example.com/favicon.ico`):

```json
{"i1":0,"i2":0,"i3":0}
```

**All three had `naturalWidth = 0`** — in this sandbox, WebView completely cannot reach the external network (it does not follow the authenticated proxy; while Rust-side `reqwest` does use the proxy, so API data is all normal).

**So the conclusion is: this playback/cover failure is an environment limitation and cannot be counted as a software bug.** But this is not a "not my problem" conclusion—it shows a real architectural weakness:

> **The data plane is in Rust (uses the system proxy), while the media plane is in WebView (does not use the proxy).**
> Therefore, on machines with authenticated proxies, corporate intranets, or offline caches, what users see is "playlists all correct, covers all broken, and pressing play says the audio source is invalid." Such reports will be misdiagnosed as "invalid audio source."

Recommendations (optional; cost from low to high):

1. Fetch covers via Rust → feed them to `<img>` through Tauri `asset://` or a local cache (also solves hotlink protection/Referer issues and enables caching to save bandwidth);
2. Provide a "local stream relay" fallback for online audio: Rust fetches the stream → `http://127.0.0.1:<random port>/stream` → `elA.src`; WebView only needs to connect to localhost;
3. Or explicitly configure a proxy for libsoup / WebContext on Linux startup (environment variable `http_proxy` does not always take effect with libsoup3 + custom-drawn WebView combinations).

---

## VII. Packaging and compatibility (the most painful part)

- `dpkg-deb -I` shows only two dependency lines: `Depends: libwebkit2gtk-4.1-0, libgtk-3-0`.
- **GStreamer MP3 decoders are not declared**. On minimal distributions (server editions, Docker desktops, clean Debian), the post-install behavior is "it opens, it pages, but playback immediately says the audio source is invalid"—**and this message leads people in exactly the wrong direction** (thinking the song was taken offline).
- Ubuntu 22.04 by default only has `libwebkit2gtk-4.0`; `4.1` must be installed separately. CI only installs **compile-time** dependencies such as `libwebkit2gtk-4.1-dev`, meaning desktop "runtime completeness" is not covered by CI.
- Good news: `bundle.targets` already configures the `deb / appimage / nsis` trio, showing that the packaging process is serious; only the dependency list has not kept up.

**Recommendations:**

```text
deb  →  Recommends: gstreamer1.0-plugins-good, gstreamer1.0-libav
        (Recommends rather than Depends, to avoid shutting out lightweight users)
AppImage → bundle gst plugins directly into the package (trade size for determinism; most recommended)
Startup self-check → detect mp3 decoding capability and give clear "how to install decoders" guidance when missing
```

---

## VIII. Error handling and i18n (source-level minor issues)

- **One-size-fits-all error text**: `app/js/app.js:2501` pops "The audio source may be invalid" for all `Player.on('error')`. In fact `MediaError.code` is distinguishable: `4` = source unavailable/format unsupported, `3` = decoding failure, `2` = network interruption. Categorized messages could eliminate 80% of false reports.
- **Hardcoded i18n leaks**:
  - The toast text at `app.js:2501` is hardcoded Chinese;
  - The entire playlist empty-state block at `app.js:1647` is Chinese ("No NetEase Cloud account bound yet / Log in under 'Mine'…");
  - The card badge "Recommended" is also not in the dictionary.
  - After switching to English, these places all revert to Chinese—`tests/i18n.test.js` covers dictionary consistency but cannot cover "hardcoded text that bypasses the dictionary."
- **Log noise**: `BARS: no native bridge, skip #f1eeea` is emitted on every color change; `LYRIC: fill diag` every 30 seconds; and each line calls `invoke('log_write')` to write to disk cross-process one by one. Recommend defaulting to INFO and above, and making diagnostic levels switchable.

---

## IX. Performance

- Idle (not playing, window static): `WebKitWebProcess` uses about **160% CPU / RSS 280 MB**; main process 38 MB.
- Pure software rendering without GPU amplifies this, but **large-area blur + glassmorphism + dynamic color extraction** are inherently heavy repaint operations.
- There are already two sliders, "Glass strength" and "Animation speed", that can mitigate this. Recommend adding an explicit **"Low-spec mode / Power-saving mode"** (one-click disable blur, dynamic color extraction, and background animation), and prompting by default when software rendering is detected.

---

## X. What genuinely deserves praise (not courtesy)

1. **0.5 MB APK, no `.so`, no Gradle / no AndroidX / no npm frontend build chain**—this tradeoff is extremely rare in 2026; clone it and you can modify it, extremely friendly to second-party developers.
2. **Three platforms share the same frontend**; the desktop side recreates the Android interfaces "as-is" through a bridge layer instead of writing another UI—this is a correct and labor-saving architectural decision.
3. **Self-implemented weapi** (AES-128-CBC double layer + textbook RSA; aes/cbc/base64/num-bigint are obvious in `Cargo.toml`), **without relying on third-party API servers**: one fewer middleman; cookies and playlists do not leak. This is cleaner than most "third-party NetEase Cloud clients" on the market.
4. **Three-buffer audio elements (elA/elB/elC) split by source type**; the long comment in `player.js` about crossOrigin and WebAudio contamination is something only someone who has "really been burned" would write.
5. **233 tests; I ran them locally: `231 pass / 0 fail / 2 skipped`** (the 2 skipped depend on local `/opt/chrome`); CI has `build.yml` + `desktop-build.yml`; version number has a single source `version.json`.
6. **The CHANGELOG explains "why", not just "what changed"**, even quoting users' exact words—this kind of engineering self-reflection is rare.

---

## XI. Priority fix list (can be filed directly as issues)

| Priority | Problem | Suggested action |
|---|---|---|
| P0 | Decoder dependencies undeclared; when missing, it masquerades as "invalid audio source" | Add `Recommends` to deb, bundle gst plugins in AppImage, startup self-check + guidance |
| P0 | Media plane and data plane use inconsistent network stacks (proxy/intranet will always fail) | Fetch covers via Rust cache; add local stream relay fallback for audio |
| P1 | "Import music from phone" panel is black and cannot be closed | Add timeout fallback UI / error state; or use the system file picker |
| P1 | `MediaError` always reports "The audio source may be invalid" | Categorize messages by code |
| P1 | English mode still has hardcoded Chinese | Add `app.js:2501 / 1647` and the "Recommended" badge to the dictionary, and add a test that "scans for hardcoded Chinese" |
| P2 | Log noise, per-line IPC disk writes | Log levels + batched flush |
| P2 | `"csp": null` + `withGlobalTauri: true` in `tauri.conf.json` | Add a CSP tier for desktop (custom-drawn UI + remote CDN resources require an allowlist) |
| P2 | 160% CPU idle without GPU | Add "low-spec/power-saving mode" |
| P3 | "Local/library" already lists tracks auditioned this time when no files have been imported | Clarify semantics (cache / history / local files as three categories) |

---

## XII. Compliance reminder

This is a third-party NetEase Cloud client: it resolves audio sources through private weapi and marks VIP tracks with VIP status. Under NetEase Cloud's user agreement, such clients are in a gray area; **listening yourself is fine, but public distribution / commercial use / integration into products carries copyright and ToS risks**. The repository is MIT, but MIT licenses "the code you wrote", not "NetEase Cloud's music library and APIs".

---

## XIII. If only three things are fixed

1. **Add decoder dependencies to the package and split the "invalid audio source" error message**—together these two can eliminate the largest class of false reports.
2. **Fix "import panel black screen and cannot be closed"**—a black screen where clicking anything does nothing is the only experience that will make people uninstall immediately.
3. **Give the media pipeline a fallback path** (Rust cover cache + local audio relay), which also solves "everything fails in proxy environments" and "hotlink protection" at the same time.

---

## Appendix: Commands actually executed in this test

```bash
# Install
sudo dpkg -i Ripple_1.3.8_amd64.deb
sudo apt-get install -y libwebkit2gtk-4.1-0 gstreamer1.0-libav gstreamer1.0-plugins-ugly

# Run without a desktop environment
Xvfb :99 -screen 0 1440x900x24 &
DISPLAY=:99 ripple

# Virtual sound card
pulseaudio -n -D -L "module-null-sink sink_name=nullsink"

# Use the same WebKit for an attribution probe (result: all three remote images had naturalWidth = 0)
/usr/bin/python3 wktest2.py

# Run the repository's bundled tests
bash tests/run.sh   # 233 tests / 231 pass / 0 fail / 2 skipped
```