# Ripple 涟漪 1.3.8 · Linux 桌面端实测与锐评

> 被测对象：`Ripple_1.3.8_amd64.deb`（对应仓库 [WuWuoooo/ripple](https://github.com/WuWuoooo/ripple) v1.3.8，CHANGELOG 里写作"第十五个版本"）
> 测试时间：2026-11-27
> 测试环境：Ubuntu 22.04.5 LTS / 无图形界面云容器 / 无 GPU / 无外网直连（出网走认证代理）
> 测试人：非开发方，纯黑盒 + 源码交叉验证

---

## 一句话结论

**壳子（设计与交互）做得比预期好得多，工程收尾（打包、错误处理、媒体链路）比预期差得多。**

它在我的容器里能装、能开、能翻页、能搜歌、能拉歌单，但**封面全裂、一按播放就报"音源可能已失效"**。交叉验证后可以确定：这次播放失败**主要是测试环境的网络限制**（WebView 连不上外网），不是必然崩；但它暴露了一个真实的设计风险——**数据面走 Rust，媒体面走 WebView，两条网络栈行为不一致**，在需要认证代理 / 内网 / 离线的机器上就会出现"数据全对、图全裂、放不了"的诡异状态。

---

## 二、测试方法（可复现）

| 项目 | 做法 |
|---|---|
| 安装 | `sudo dpkg -i Ripple_1.3.8_amd64.deb`，无冲突，`/usr/bin/ripple`，5.8 MB 单文件 |
| 依赖补装 | `libwebkit2gtk-4.1-0`（22.04 源内 2.50.4）、`gstreamer1.0-libav`、`gstreamer1.0-plugins-ugly`、`gstreamer1.0-plugins-bad` |
| 显示 | `Xvfb :99 -screen 0 1440x900x24`（无窗口管理器/无 GPU，纯软件渲染） |
| 音频 | PulseAudio `module-null-sink` 虚拟声卡（容器内 `/dev/snd` 不存在） |
| 交互 | `xdotool` 点击/按键 + `import` 截图 |
| 归因验证 | 自写 Python + WebKit2GTK 探针，用与 App 相同的 WebView 去加载远端图片，判断"到底是 App 的锅还是环境的锅" |

启动耗时约 3 秒，冷启动内存：主进程 38 MB + WebKit 渲染进程 ~280 MB。

---

## 三、分项评分

| 维度 | 分数 | 说明 |
|---|---|---|
| 视觉与交互设计 | ★★★★☆ | 液态玻璃 + 封面动态取色 + 双主题，克制、专业，比多数大厂客户端更像样 |
| 功能完整度 | ★★★★☆ | 发现/搜索/歌单/播放/歌词/均衡器/导入/设置该有的都有 |
| 打包与依赖声明 | ★★☆☆☆ | deb 只声明 webkit + gtk3，缺 GStreamer 解码器；22.04 默认没有 webkit 4.1 |
| 错误处理与可诊断性 | ★★★☆☆ | 有全链路日志（加分），但错误文案把"解码/网络失败"一律说成"音源失效"（扣分） |
| 性能 | ★★★☆☆ | 无 GPU 空转 160% CPU；设置里有降级滑块可救 |
| 文档与工程化 | ★★★★☆ | 233 个测试、双 CI、单一版本源、CHANGELOG 写"为什么"，少见 |
| 合规风险 | ★★☆☆☆ | 第三方网易云客户端 + 私有 weapi + VIP 曲目标记，个人使用风险自担 |

---

## 四、实际跑通了什么

- **首页 / 发现**：每日推荐、"无限漫游"、"随机"，数据是活的（每天推荐内容不同）
- **搜索**：点热搜"周杰伦"，8 个真实歌单；歌单详情拉到 145 首，带 MP3 320k / AAC / WAV 音质标和 VIP 标记，两栏密集列表
- **播放页**：歌词、作词作曲信息、封面联动主题色
- **设置**：中/英切换、深/浅/跟随主题、封面动态取色、玻璃强度、动画速度、列表密度、音质偏好（标准→Hi-Res）、音量、均衡器、淡入淡出、无缝播放、音量归一化
- **持久化**：重启后语言（英文）、主题（暗色）、上次播放曲目都在
- **未登录降级**：账号区显示"未登录网易云"，歌单区提示"还没有绑定网易云账号"，不崩不卡

![首页](https://aka.doubaocdn.com/s/N4PoI9jBku)

![歌单详情](https://aka.doubaocdn.com/s/uRIcL9bXPV)

![搜索](https://aka.doubaocdn.com/s/wU9Orzns6s)

![设置·英文暗色](https://aka.doubaocdn.com/s/Myk7dNhBL3)

![下载与导入](https://aka.doubaocdn.com/s/snAOxloFU5)

![重启后（设置持久化）](https://aka.doubaocdn.com/s/t2w0E8gyht)

---

## 五、跑挂了什么

### 1）封面图全裂（P1，网络相关）

所有卡片封面都是蓝色"破图"占位图标。

### 2）一按播放就报错（P0 感知级，本次为环境所致）

弹窗：**"播放出错 / 音源可能已失效，试试下一首"** + **"正在解析音源…"**，然后自动跳下一首。日志（`~/.local/share/com.ripple.app.desktop/logs/Ripple-log.txt`）写得非常清楚：

```
ONLINE: resolve 无意 neId=3448738711 cached=false level=2 trial=false
ONLINE: url ok level=exhigh br=320000 trial=false
PLAY: state playing
PLAY: source error, give up: The operation is not supported.
```

即：**音源解析成功（exhigh 320k）→ 交给 WebView 的 `<audio>` → WebKit 返回 `MEDIA_ERR_SRC_NOT_SUPPORTED`**。

![播放失败](https://aka.doubaocdn.com/s/8e054cpv4m)

### 3）"从手机导入音乐"面板黑屏且关不掉（P1，疑似真 bug）

点开后是一整块黑色面板，等 10 秒不变，**Esc 和右上角 ✕ 都关不掉**，只能杀进程。

![导入面板黑屏](https://aka.doubaocdn.com/s/oitli3VK4O)

---

## 六、归因：到底是环境的锅还是软件的锅

我做了三层排除：

1. **不是网络本身不通**：`curl` 拉网易云图片 CDN、拉 `music.163.com/song/...` 接口，200 且内容正常。
2. **不是缺解码器**：补装 `avdec_mp3 / mpg123audiodec / mpegaudioparse` 后重开 App，仍然 `The operation is not supported`；容器内也起了 PulseAudio null sink 兜底声卡。
3. **不是 CORS**：源码 `app/js/player.js:100-108` 已经把"在线流走 elA、不给 crossOrigin"这件事处理得很干净（作者显然踩过这个坑）。

最后一击：写了个 **Python + WebKit2GTK 探针**，用与 App 同一套 WebView 加载三张远端图片（网易云 CDN、`baidu.com/favicon.ico`、`example.com/favicon.ico`）：

```json
{"i1":0,"i2":0,"i3":0}
```

**三张全部 `naturalWidth = 0`** —— 这个沙箱里 WebView 完全连不上外网（它没跟着走认证代理；而 Rust 侧的 `reqwest` 走了代理，所以接口数据一切正常）。

**所以结论是：本次播放/封面失败属于环境限制，不能算软件 bug。** 但这不是"与我无关"的结论——它说明架构上有一个真实短板：

> **数据面在 Rust（会走系统代理），媒体面在 WebView（不走代理）。**
> 于是在认证代理、企业内网、离线缓存的机器上，用户看到的就是"歌单全对、封面全裂、一点播放就说音源失效"。这类报障会被误判成"音源失效"。

建议（可选，成本从低到高）：

1. 封面改由 Rust 拉取 → 走 Tauri `asset://` 或本地缓存再喂给 `<img>`（顺带解决防盗链/Referer 问题，还能缓存省流量）；
2. 在线音频提供"本地流中继"兜底：Rust 拉流 → `http://127.0.0.1:<随机端口>/stream` → `elA.src`，WebView 只需连本机；
3. 或在 Linux 启动时给 libsoup / WebContext 显式配置代理（环境变量 `http_proxy` 在 libsoup3 + 自绘 WebView 组合下并不总是生效）。

---

## 七、打包与兼容性（最扎心的部分）

- `dpkg-deb -I` 的依赖只有两行：`Depends: libwebkit2gtk-4.1-0, libgtk-3-0`。
- **GStreamer MP3 解码器没有声明**。在极简发行版（服务器版、docker 桌面、净装 Debian）上，装完的表现就是"能开、能翻、一放就报音源失效"——**而这个提示刚好把人引向错误方向**（以为是歌下线了）。
- Ubuntu 22.04 默认只有 `libwebkit2gtk-4.0`，`4.1` 要额外装；CI 里只装了 `libwebkit2gtk-4.1-dev` 这类**编译期**依赖，等于桌面端的"运行期完整性"没有 CI 覆盖。
- 好消息：`bundle.targets` 里已经配了 `deb / appimage / nsis` 三件套，说明打包流程是认真的，只是依赖清单没跟上。

**建议：**

```text
deb  →  Recommends: gstreamer1.0-plugins-good, gstreamer1.0-libav
        （Recommends 而非 Depends，避免把轻量用户挡在门外）
AppImage → 直接把 gst 插件打进包内（体积换确定性，最推荐）
启动自检 → 检测 mp3 解码能力，缺失时给"如何安装解码器"的明确提示
```

---

## 八、错误处理与 i18n（源码级小问题）

- **错误文案一刀切**：`app/js/app.js:2501` 对所有 `Player.on('error')` 都弹"音源可能已失效"。其实 `MediaError.code` 是可分的：`4`=源不可用/格式不支持、`3`=解码失败、`2`=网络中断。分类提示能少 80% 的误报。
- **i18n 有硬编码漏网**：
  - `app.js:2501` 的 toast 文案是硬编码中文；
  - `app.js:1647` 歌单空状态整段中文（"还没有绑定网易云账号 / 在「我的」里登录…"）；
  - 卡片角标"推荐"也没进词典。
  - 我切到 English 后，这几处全变回中文——`tests/i18n.test.js` 覆盖了词典一致性，但覆盖不到"没走词典的硬编码"。
- **日志噪音**：`BARS: no native bridge, skip #f1eeea` 每次换色一条、`LYRIC: fill diag` 每 30 秒一条，且每条都 `invoke('log_write')` 逐条跨进程写盘。建议默认 INFO 以上、诊断级别开关化。

---

## 九、性能

- 空转（未播放、窗口静止）时 `WebKitWebProcess` 约 **160% CPU / RSS 280 MB**，主进程 38 MB。
- 无 GPU 纯软渲染放大了这个问题，但**大面积模糊 + 玻璃拟态 + 动态取色**本身就是重绘大户。
- 已有"玻璃强度""动画速度"两个滑块可以救场，建议再加一个显式的 **"低配模式 / 省电模式"**（一键关模糊、关动态取色、关背景动画），并在检测到软渲染时默认提示。

---

## 十、值得认真夸的地方（不是客套）

1. **0.5 MB APK、无 `.so`、无 Gradle / 无 AndroidX / 无 npm 前端构建链**——这个取舍在 2026 年极少见，clone 下来就能改，对二次开发者极其友好。
2. **三端共用同一份前端**，桌面端用桥接层把 Android 接口"原样造出来"，而不是另写一套 UI——这是正确且省事的架构决策。
3. **自实现 weapi**（AES-128-CBC 双层 + textbook RSA，`Cargo.toml` 里 aes/cbc/base64/num-bigint 一目了然），**不依赖第三方 API 服务器**：少一个中间人，cookie 和歌单不外流，这点比市面上大多数"第三方网易云客户端"干净。
4. **三缓冲音频元素（elA/elB/elC）按源类型分流**，`player.js` 里那段关于 crossOrigin 与 WebAudio 污染的长注释，是"真的被坑过"才写得出来的。
5. **233 个测试，我在本地跑：`231 pass / 0 fail / 2 skipped`**（跳过的 2 个依赖本机 `/opt/chrome`），CI 有 `build.yml` + `desktop-build.yml`，版本号单一来源 `version.json`。
6. **CHANGELOG 写"为什么"而不只是"改了什么"**，连用户原话都贴进去——这是很少见的工程自省。

---

## 十一、优先级修复清单（可直接开 issue）

| 优先级 | 问题 | 建议动作 |
|---|---|---|
| P0 | 解码器依赖未声明，缺了会伪装成"音源失效" | deb 加 `Recommends`，AppImage 内置 gst 插件，启动自检 + 指引 |
| P0 | 媒体面与数据面网络栈不一致（代理/内网必挂） | 封面走 Rust 缓存、音频加本地流中继兜底 |
| P1 | "从手机导入音乐"面板黑屏且不可关闭 | 加超时兜底 UI / 错误态；或改用系统文件选择器 |
| P1 | `MediaError` 一律报"音源可能已失效" | 按 code 分类提示 |
| P1 | English 模式仍有硬编码中文 | 把 `app.js:2501 / 1647`、"推荐"角标入词典，并加"扫描硬编码中文"的测试 |
| P2 | 日志噪音、逐条 IPC 写盘 | 日志分级 + 批量 flush |
| P2 | `tauri.conf.json` 里 `"csp": null` + `withGlobalTauri: true` | 桌面端补一档 CSP（自绘界面 + 远程 CDN 资源，需白名单） |
| P2 | 无 GPU 空转 160% CPU | 增设"低配/省电模式" |
| P3 | 未导入任何文件时"本机/曲库"已列出本次试听曲目 | 明确口径（缓存 / 历史 / 本地文件三分类） |

---

## 十二、合规提醒

这是第三方网易云客户端：走私有 weapi 解析音源、对 VIP 曲目标注 VIP 状态。按网易云用户协议，这类客户端属于灰区；**自己听没问题，公开分发 / 商用 / 集成到产品里有版权与 ToS 风险**。仓库是 MIT，但 MIT 授的是"你写的代码"，不授"网易云的曲库与接口"。

---

## 十三、如果只修三件事

1. **把解码器依赖补进包，并把"音源失效"的错误提示拆开**——这两个一起，能消掉目前最大的一类误报。
2. **修"导入面板黑屏不可关"**——黑屏点什么都不亮，是唯一会让人直接卸载的体验。
3. **给媒体链路一条兜底路径**（封面 Rust 缓存 + 音频本地中继），顺手就把"代理环境全挂"和"防盗链"一起解决了。

---

## 附录：本次实际执行的命令

```bash
# 安装
sudo dpkg -i Ripple_1.3.8_amd64.deb
sudo apt-get install -y libwebkit2gtk-4.1-0 gstreamer1.0-libav gstreamer1.0-plugins-ugly

# 无桌面环境跑起来
Xvfb :99 -screen 0 1440x900x24 &
DISPLAY=:99 ripple

# 虚拟声卡
pulseaudio -n -D -L "module-null-sink sink_name=nullsink"

# 用同一套 WebKit 做归因探针（结果：三张远端图片 naturalWidth 全为 0）
/usr/bin/python3 wktest2.py

# 跑仓库自带测试
bash tests/run.sh   # 233 tests / 231 pass / 0 fail / 2 skipped
```
