/* ============================================================
   Ripple · lang/en.js
   English dictionary. Keys are the Chinese source strings
   used verbatim by js/i18n.js; values are the English copy.
   ============================================================ */
(function (g) {
  'use strict';
  if (!g.I18n) return;

  g.I18n.register('en', 'English', {
    "Ripple 涟漪": "Ripple",
    "涟漪": "Ripple",
    "发现": "Discover",
    "曲库": "Library",
    "搜索": "Search",
    /* 听歌识曲（1.4.0）。i18n 测试会扫 index.html 里的 title/aria-label 与
       正文里的中文，漏一条就静默回落中文，所以这里必须同步。 */
    "听歌识曲": "Identify song",
    "正在聆听…": "Listening…",
    "请让音乐靠近麦克风": "Bring the music closer to the microphone",
    "没听清，再试一次": "Couldn't catch that, try again",
    "识别到": "Found",
    "没有识别出来": "No match found",
    "需要麦克风权限才能识曲": "Microphone permission is required to identify songs",
    "正在识别…": "Identifying…",
    /* 这四条来自 recognize.js / netease.js 的 throw 文案。
       i18n 测试会扫 JS 里的中文字面量，漏了照样红 —— 即使它们
       最终由 toast 拼进提示里，也该有译文（英文界面下不能蹦中文）。 */
    "没有采集到音频": "No audio captured",
    "识别失败": "Identification failed",
    "指纹为空": "Audio fingerprint is empty",
    /* 1.4.0 修正：这条文案已不再产生（识曲现在 APK 也支持），
       改由 "在线功能未启用" 覆盖 —— 但那个键本来就在词典里。 */
    "识别数据异常（原始指纹为空或过大）": "Invalid audio data (fingerprint is empty or too large)",
    "识别数据异常（不是合法的音频指纹）": "Invalid audio data (not a valid audio fingerprint)",
    "识别会话无效": "Invalid identification session",
    /* 桌面端环回采集（1.4.0）新增的文案 */
    "没有正在播放的音频": "Nothing is currently playing",
    "先播放一首歌，或者对着麦克风放外音": "Play a song first, or let the microphone hear an external source",
    "当前设备不支持听歌识曲": "This device does not support song identification",
    "这台机器不支持系统环回，且没有可用麦克风": "System loopback is unavailable on this machine and no microphone was found",
    "缺少录音工具（Linux 需要 pulseaudio-utils）": "Recording tool missing (Linux needs pulseaudio-utils)",
    "无法采集系统音频": "Could not capture system audio",
    "指纹生成失败（长度 0）": "Failed to build the audio fingerprint (length 0)",
    "听歌识曲在当前环境不可用": "Song identification is unavailable in this environment",
    /* 1.5.1：识曲引擎改成首屏后才加载（见 index.html 的 ripple-afp-loader），
       点击时若引擎没能到手，就要给出人话。i18n 测试自动发现这四条。 */
    "听歌识曲暂不可用": "Song identification is temporarily unavailable",
    "识别引擎没能加载，请稍后再试": "The identification engine failed to load, please try again later",
    "听歌识曲不可用": "Song identification is unavailable",
    "当前环境不支持（需要联网与麦克风）": "Not supported in this environment (needs network and microphone)",
    /* 1.4.0 审查 H-3 补：i18n 测试改成自动发现 app/js/*.js 之后立刻报出来的
       五条漏网文案。它们都在 recognize.js 里 —— 旧的手写清单不含那个文件，
       所以一直是"看着有译文、实际没有"。 */
    "正在采集系统音频，请确认有音乐正在播放":
      "Capturing system audio — make sure music is playing",
    "缺少录音工具": "Recording tool missing",
    "采集超时": "Capture timed out",
    "采集到的音频为空": "The captured audio was empty",
    "指纹引擎初始化超时": "The fingerprint engine timed out while initialising",
    /* 原生麦克风授权请求丢失时的提示（见 app.js 的 __rippleMicLost） */
    "权限已授予，请再点一次识曲": "Permission granted — tap to identify again",
    "没有采集到音频（麦克风可能未授权）": "No audio captured (the microphone may be unauthorised)",

    /* ===== 识曲确认卡：取消后的提示（1.5.3 新功能②）=====
       用户点「取消」/ 点遮罩 / 按返回键关掉确认卡时，当前播放**不能变**，
       这条 toast 就是告诉用户「你刚才那个动作什么都没影响」。
       它与「已取消识曲」是两句不同的话：
         · 已取消识曲     = 标题（动作名）；
         · 当前播放没有改变 = 说明（后果）。
       toast(title, desc) 是两段式，两个都要有词条。 */
    "当前播放没有改变": "Current playback unchanged",

    /* ===== 启动兜底（1.5.3 S-1 第二层）=====
       Store.load() 抛错时的最后一道提示。这条文案出现在**启动阶段**，
       所以不能用 toast（那时 toast 依赖的 DOM/设置链可能还没就绪），
       app.js 里是直接 window.alert() 出来的。 */
    "设置读取失败，已用默认设置启动。":
      "Could not read your settings — started with defaults.",

    /* ===== 心动模式队列复用（1.5.3 新功能③）=====
       同一会话里 heart → list → heart 来回切时不再重复请求接口，
       命中缓存就提示「{n} 首 · 复用上次生成的队列」。
       {n} 是队列长度，插值由 i18n 的 {name} 机制处理。
       注意别和已有的「{n} 首」片段词条混淆：那条是纯数量片段，
       这里是完整句子，整串优先匹配。 */
    "{n} 首 · 复用上次生成的队列":
      "{n} songs · reusing the queue generated earlier",

    /* ===== 识曲取消 + 识曲确认卡（1.5.3 新功能①②）=====
       这两条是 1.5.3 新增的、用户能直接看到的文案。i18n 测试会扫
       app/js/*.js 与 index.html 里的中文字面量，漏一条就红，
       所以下面每一句都必须与源码里的字面量**逐字一致**（含标点）。

       · 「识曲已取消」：recognize.js 的 cancel() 抛的 Error.message
         （kind='aborted'）。app.js 收到这个 kind 时是**静默**的 ——
         不弹「识别失败」，只写日志。但这条 message 仍会进
         captureError() 的诊断串，属于会被用户读到的文案
         （比如用户点两次识曲后看到日志、或未来某处把它拼进 toast），
         所以照样要有译文。 */
    "识曲已取消": "Identification cancelled",

    /* · 识曲确认卡（.identify-card）的三段文案。
       结构见 components.css 里 .identify-card 那段长注释与
       app.js 的 showIdentifyCard()。 */
    "是否是这首？": "Is this the one?",
    "播放这首": "Play this",
    /* 「已取消识曲」是用户点「取消」/ 点遮罩后的一次性轻提示。
       与上面的「识曲已取消」不是一回事：
         · 识曲已取消 = 采集中途被打断（还没出结果）；
         · 已取消识曲 = 已经出了结果，但用户选择不播放。
       两句必须分开，否则日志里分不清是哪一步被取消。 */
    "已取消识曲": "Identification dismissed",
    "非法接口路径": "Illegal API path",
    "我的": "Me",
    "未登录": "Not signed in",
    "同步收藏": "Sync favorites",
    "晚上好，欢迎回来": "Good evening, welcome back",
    "深夜的低频，": "Late-night basslines,",
    /* index.html 的 hero 副标题是「前半句 <br> 后半句」—— 整串也要有词条，
       否则带 <br> 的整串查不到词典，两半只各翻一半或者整句留中文 */
    "深夜的低频，<br>和一点失真的暖意": "Late-night basslines,<br>and a little warm distortion",
    "和一点失真的暖意": "and a little warm distortion",
    "正在读取你的口味…": "Reading your taste…",
    "立即播放": "Play now",
    "随机": "Shuffle",
    "冬季刊": "Winter issue",
    "每日推荐": "Daily Picks",
    "全部": "All",
    "推荐歌单": "Featured playlists",
    "更多": "More",
    "排行榜": "Charts",
    "歌曲": "Songs",
    "艺人": "Artists",
    "下载": "Downloads",
    "无损": "Lossless",
    "本地": "Local",
    "在线": "Online",
    "0 首": "0 songs",
    "我的歌单": "My playlists",
    "导入": "Import",
    "从手机导入音乐": "Import music from phone",
    "支持 MP3 / FLAC / M4A / WAV / OGG，保存在本机": "Supports MP3 / FLAC / M4A / WAV / OGG, saved on this device",
    "从链接添加": "Add from link",
    "粘贴音频直链，或网易云歌曲链接": "Paste a direct audio link, or a NetEase Cloud song link",
    "网易云": "NetEase Cloud",
    "本机导入": "Local imports",
    "热搜": "Trending",
    "试试这些": "Try these",
    "歌单": "Playlists",
    "播放全部": "Play all",
    "曲目": "Tracks",
    "未登录网易云": "Not signed in to NetEase Cloud",
    "登录后可听会员曲目、同步我喜欢与每日推荐": "Sign in to play member tracks and sync Liked Songs and Daily Picks",
    "已听分钟": "Minutes listened",
    "我喜欢": "Liked Songs",
    "登录网易云": "Sign in to NetEase Cloud",
    "界面": "Appearance",
    "主题": "Theme",
    "深色 / 浅色 / 跟随系统": "Dark / Light / System",
    "深": "Dark",
    "浅": "Light",
    "自动": "Auto",
    "封面动态取色": "Dynamic cover color",
    "界面主色随专辑封面变化": "Accent color follows the album cover",
    "玻璃强度": "Glass intensity",
    "动画速度": "Animation speed",
    "列表密度": "List density",
    "紧凑 / 标准": "Compact / Standard",
    "画面性能": "Rendering",
    "高画质": "High quality",
    "省电": "Battery saver",
    "歌词": "Lyrics",
    "显示歌词": "Show lyrics",
    "播放页底部歌词面板": "Lyrics panel at the bottom of Now Playing",
    "翻译": "Translation",
    "有译文时显示第二行": "Show a second line when a translation exists",
    "歌词字号": "Lyric size",
    "标准": "Standard",
    "歌词偏移": "Lyric offset",
    "卡拉OK染色": "Karaoke fill",
    "唱到哪就把那句染到哪，随进度覆盖颜色": "Color sweeps each line as it is sung, following progress",
    "标记已唱完": "Mark sung lines",
    "唱过的整句用高亮色，便于扫读": "Highlight finished lines for easier scanning",
    "染色颜色": "Fill color",
    "已播放部分用的颜色": "Color used for the played part",
    "默认 ›": "Default ›",
    "状态栏歌词": "Status bar lyrics",
    "关闭": "Off",
    "状态栏歌词样式": "Status bar lyric style",
    "颜色 / 字号 / 位置 / 锁定": "Color / size / position / lock",
    "已锁定 ›": "Locked ›",
    "接口通道": "API channel",
    "检测中…": "Checking…",
    "接口地址": "API address",
    "留空 = 同源 / 原生通道": "Leave blank for same-origin / native channel",
    "设置 ›": "Set up ›",
    "测试连接": "Test connection",
    "搜索一次「周杰伦」看返回耗时": "Searches for Jay Chou once and times the round trip",
    "测试 ›": "Test ›",
    "同步「我喜欢」": "Sync Liked Songs",
    "把网易云收藏同步到本机列表": "Copy your NetEase Cloud favorites into the local list",
    "同步 ›": "Sync ›",
    "退出网易云账号": "Sign out of NetEase Cloud",
    "只清本地登录态，不改动账号": "Clears the local session only, your account is untouched",
    "退出 ›": "Sign out ›",
    "播放": "Playback",
    "音质偏好": "Audio quality",
    "取不到就自动往下降一档": "Steps down automatically if unavailable",
    "较高": "High",
    "极高": "Very high",
    "音量": "Volume",
    "均衡器": "Equalizer",
    "关闭 ›": "Off ›",
    "淡入淡出": "Crossfade",
    "切歌与暂停时的音量过渡": "Fade volume when skipping or pausing",
    "关": "Off",
    "无缝播放": "Gapless playback",
    "预加载下一首（在线与本地交替时生效）": "Preload the next track (applies when alternating online and local)",
    "音量归一化": "Volume normalization",
    "不同来源音量拉平": "Level volume across sources",
    "播放速度": "Playback speed",
    "睡眠定时": "Sleep timer",
    "通知与后台": "Notifications & background",
    "软件内通知": "In-app notifications",
    "顶部弹出的提示条（失败类提示仍会显示）": "Toasts at the top (error messages still appear)",
    "通知栏播放控件": "Notification playback controls",
    "锁屏 / 通知中心显示": "Show on lock screen and in the notification shade",
    "通知不打断播放": "Notifications don't interrupt playback",
    "横幅只提示，不暂停、不压低音量": "Banners only inform, playback keeps going at full volume",
    "发送测试通知": "Send a test notification",
    "验证音乐是否继续播放": "Check whether music keeps playing",
    "试一试 ›": "Try it ›",
    "请求通知权限": "Request notification permission",
    "未授权": "Not authorized",
    "授权 ›": "Allow ›",
    "存储": "Storage",
    "已导入音乐": "Imported music",
    "0 首 · 0 MB": "0 songs · 0 MB",
    "清空 ›": "Clear ›",
    "清除播放记录": "Clear play history",
    "不影响已导入的音乐": "Imported music is not affected",
    "清除 ›": "Clear ›",
    "恢复默认设置": "Reset to defaults",
    "布局、主题、播放选项全部重置": "Resets layout, theme, and playback options",
    "重置 ›": "Reset ›",
    "关于": "About",
    "软件日志": "App logs",
    "记录播放/接口/状态栏的运行情况": "Records playback, API, and status bar activity",
    "查看 ›": "View ›",
    "检查更新": "Check for updates",
    "看看有没有新版本": "See if a new version is available",
    "检查 ›": "Check ›",
    "第三方播放器，不提供任何音乐资源。在线内容版权归网易云音乐及权利人所有，请仅收听你本身有权访问的内容。": "A third-party player that ships no music of its own. Online content is copyrighted by NetEase Cloud Music and its rights holders — only listen to what you have the right to access.",
    "未在播放": "Nothing playing",
    "选择一首歌开始": "Pick a song to start",
    "正在播放": "Now playing",
    "示例曲库": "Sample library",
    "列表": "List",
    "评论": "Comments",
    "歌曲详情": "Song details",
    "发送": "Send",
    "播放列表": "Up next",
    "5 段": "5 bands",
    "自定义颜色": "Custom color",
    "拖动选色": "Drag to pick a color",
    "调整样式": "Adjust style",
    "播放设置": "Playback settings",
    "只影响音乐本身": "Affects audio only",
    "Ripple 涟漪 · 一个会呼吸的手机音乐播放器": "Ripple · a mobile music player that breathes",
    "主导航": "Main navigation",
    "切换深色 / 浅色主题": "Switch dark / light theme",
    "切换深浅色": "Toggle dark mode",
    "收起导航": "Collapse navigation",
    "设置": "Settings",
    "打开设置": "Open settings",
    "曲库分组": "Library tabs",
    "搜索歌曲、歌手，或粘贴链接": "Search songs, artists, or paste a link",
    "清空搜索": "Clear search",
    "返回": "Back",
    "紧凑列表": "Compact list",
    "显示歌词翻译": "Show lyric translations",
    "歌词字号（像素）": "Lyric size (px)",
    "歌词偏移（秒）": "Lyric offset (seconds)",
    "标记已唱完的歌词": "Mark sung lyrics",
    "歌词染色颜色": "Lyric fill color",
    "播放 / 暂停": "Play / pause",
    "下一首": "Next track",
    "收起播放页": "Collapse Now Playing",
    "收藏到「我喜欢」": "Add to Liked Songs",
    "播放模式": "Play mode",
    "上一首": "Previous track",
    "收起评论": "Hide comments",
    "说点什么…（登录后可发）": "Say something… (sign in to post)",
    "收起播放列表": "Hide queue",
    "收起均衡器": "Hide equalizer",
    "收起取色器": "Hide color picker",
    "收起状态栏歌词设置": "Hide status bar lyric settings",
    "收起播放设置": "Hide playback settings",
    "当前是安全模式": "Safe mode is on",
    "状态栏未铺满、页面下移；点这里恢复正常": "The status bar isn't filling the screen and the page sits too low — tap here to fix it",
    "已恢复": "Restored",
    "下次打开软件就是完整全屏": "Full screen will be back the next time you open the app",
    "恢复失败": "Couldn't restore",
    "可以到「我的 → 软件日志」把信息发给开发者": "Open Me → App logs to send the details to the developer",
    "，欢迎回来": ", welcome back",
    " · 星期": " · ",
    "日一二三四五六": "SunMonTueWedThuFriSat",
    "夜深了": "It's late",
    "早上好": "Good morning",
    "中午好": "Good afternoon",
    "下午好": "Good afternoon",
    "晚上好": "Good evening",
    " 首 · ": " songs · ",
    " 候选)": " candidates)",
    "天快亮了，<br>沿着这首歌听下去": "Nearly dawn,<br>keep following this song",
    "早上好，<br>从一首歌出发": "Good morning,<br>start from one song",
    "中午了，<br>让歌带你走一段": "Midday already,<br>let the music carry you",
    "下午的光正好，<br>顺着歌单漫游": "Perfect afternoon light,<br>wander through a playlist",
    "傍晚了，<br>让耳朵自己找下一首": "Evening now,<br>let your ears pick the next one",
    "夜色上来，<br>一直听下去": "Night is here,<br>just keep listening",
    "深夜很长，<br>歌会一首接一首": "The night is long,<br>the songs will follow one by one",
    "无限漫游": "Endless roam",
    "还没有可漫游的歌": "Nothing to roam from yet",
    "先播一首在线歌曲，或收藏几首，这里会从它们出发": "Play an online song or like a few tracks and this will start from them",
    "先播一首": "Play a song first",
    "在线功能不可用": "Online features unavailable",
    "<div class=\"c-card ghost\">填好接口后再来</div>": "<div class='c-card ghost'>Set up the API channel to see this</div>",
    "今日推荐": "Today's picks",
    "推荐": "For You",
    "暂无推荐": "No recommendations",
    "登录后可见每日推荐": "Sign in to see Daily Picks",
    "推荐加载失败": "Couldn't load recommendations",
    "<div class=\"c-card ghost\" data-retry=\"recpl\">推荐歌单加载失败<br>点这里重试</div>": "<div class='c-card ghost' data-retry='recpl'>Couldn't load featured playlists<br>Tap to retry</div>",
    "<div class=\"c-card ghost\" data-retry=\"toplist\">榜单加载失败<br>点这里重试</div>": "<div class='c-card ghost' data-retry='toplist'>Couldn't load the charts<br>Tap to retry</div>",
    "未知专辑": "Unknown album",
    "未知艺人": "Unknown artist",
    "<div class=\"empty\"><b>这里还没有音乐</b><p>点下面「从手机导入音乐」，或在搜索页搜网易云</p></div>": "<div class='empty'><b>No music here yet</b><p>Tap Import music from phone below, or search NetEase Cloud on the Search page</p></div>",
    " 首": " songs",
    /* 【H-3 / 1.4.5】#libCount 的计数改成插值模板（见 app.js 里那段说明）：
       标签内只留数字，避免 `' 首</span>'` 这种畸形片段被覆盖率测试收进文案。 */
    "{n} 首": "{n} songs",
    "{n} 项设置": "{n} settings",
    "未知": "Unknown",
    "<div class=\"empty\"><b>还没有专辑</b><p>导入本地音乐或播放网易云曲目后会出现在这里</p></div>": "<div class='empty'><b>No albums yet</b><p>Import local music or play a NetEase Cloud track and it will show up here</p></div>",
    "<div class=\"empty\"><b>还没有艺人</b><p>导入本地音乐或播放网易云曲目后会出现在这里</p></div>": "<div class='empty'><b>No artists yet</b><p>Import local music or play a NetEase Cloud track and it will show up here</p></div>",
    " 位艺人": " artists",
    "<div class=\"empty\"><b>本机还没有下载</b><p>「从手机导入音乐」保留的就是本机文件</p></div>": "<div class='empty'><b>No downloads on this device</b><p>Files kept through Import music from phone live here</p></div>",
    " 首本机文件": " local files",
    "登录后可见": "Sign in to see this",
    "<div class=\"plrow\"><div class=\"tx\"><b>读取中…</b></div></div>": "<div class='plrow'><div class='tx'><b>Loading…</b></div></div>",
    " 个": " playlists",
    "<div class=\"empty\" style=\"padding:26px 10px\"><b>没有歌单</b></div>": "<div class='empty' style='padding:26px 10px'><b>No playlists</b></div>",
    /*
     * 以下四条是歌手名 / 乐队名 / 乐器名，**有意保留原文**，不是漏译。
     *
     * 这些是「热搜」里给用户的搜索推荐词：译成 "Jay Chou" 之后用户点不到，
     * 因为它最终会被塞进网易云的搜索框，而那个接口只认中文词。
     * 「钢琴」作为曲风标签留中文同理（英文界面里它也是搜索入口）。
     *
     * 所以看到「值里还有汉字」不要顺手修掉 —— tests/i18n.test.js 的
     * SAME_AS_KEY_OK 允许名单里也写死了这几条，两边必须同步。
     */
    "周杰伦": "周杰伦",
    "草东没有派对": "草东没有派对",
    "陈粒": "陈粒",
    "钢琴": "钢琴",
    "账号状态未知": "Account status unknown",
    "网络不好，暂时没拿到最新资料；你的登录仍然有效": "Poor connection, couldn't fetch the latest details; your sign-in is still valid",
    " · 已连接网易云账号": " · Connected to NetEase Cloud",
    "网络恢复后会自动重新查询": "Will look it up again once the network is back",
    "<button class=\"btn ghost\" id=\"btnReload\">刷新资料</button>": "<button class='btn ghost' id='btnReload'>Refresh</button>",
    "<button class=\"btn ghost\" id=\"btnLogout\">退出</button>": "<button class='btn ghost' id='btnLogout'>Sign out</button>",
    "已刷新": "Refreshed",
    "已重新拉取账号信息": "Account details fetched again",
    "<button class=\"btn solid\" id=\"btnLogin\">登录网易云</button>": "<button class='btn solid' id='btnLogin'>Sign in to NetEase Cloud</button>",
    "请先确认网络": "Check your connection first",
    "二维码模块未加载": "QR code module didn't load",
    "请重新打开应用": "Please reopen the app",
    "二维码生成失败": "Couldn't create QR code",
    "正在生成二维码…": "Creating QR code…",
    "没有拿到 unikey": "Didn't get a unikey",
    "打开手机网易云 App → 扫一扫": "Open the NetEase Cloud app on your phone → Scan",
    "二维码获取失败：": "Couldn't get the QR code: ",
    "二维码已过期": "The QR code has expired",
    "二维码已过期，点下面按钮刷新": "The QR code has expired, tap the button below to refresh",
    "扫码状态查询失败：": "Couldn't check the scan status: ",
    "已扫码，请在手机上确认": "Scanned, confirm on your phone",
    "已扫码，请在手机上点「确认登录」": "Scanned, tap Confirm sign-in on your phone",
    "登录成功": "Signed in",
    "等待扫码…": "Waiting for scan…",
    "已连接网易云账号": "Connected to NetEase Cloud",
    "已退出网易云": "Signed out of NetEase Cloud",
    "在线演奏仍可用（非会员曲目）": "Online tracks still play (non-member songs)",
    "需要先登录": "Sign in first",
    "已同步我喜欢": "Liked Songs synced",
    "同步失败": "Sync failed",
    "正在解析这一首": "Resolving this track",
    "稍等一下，马上开始播放": "One moment, starting playback",
    "正在解析音源…": "Resolving audio source…",
    "无法获取播放地址": "Couldn't get a playback URL",
    "没有拿到播放地址": "No playback URL returned",
    "这首歌需要登录": "This song needs a sign-in",
    "在「我的」里登录网易云账号后再试": "Sign in to NetEase Cloud under Me and try again",
    "这首歌放不了": "Can't play this song",
    "（Ripple 不会绕过版权限制）": "(Ripple doesn't get around copyright limits)",
    "播放出错": "Playback error",
    "音源可能已失效，试试下一首": "The source may have expired, try the next track",
    "连续多首无法播放": "Several tracks in a row won't play",
    "可能需要会员或版权限制": "May need a membership, or blocked by copyright",
    "这首放不了": "Can't play this one",
    " · 已跳过": " · skipped",
    "点一下屏幕继续播放": "Tap the screen to resume",
    "系统要求一次触摸才能出声": "The system requires one tap before audio can start",
    "从曲库挑一首开始": "Pick a song from your library to start",
    "网易云 · 在线": "NetEase Cloud · Online",
    "本地文件": "Local file",
    "<div class=\"empty\">暂无歌词<br><span style=\"opacity:.6\">在线曲目会自动匹配</span></div>": "<div class='empty'>No lyrics yet<br><span style='opacity:.6'>Online tracks match automatically</span></div>",
    "（正在播放）": "(now playing)",
    "流行": "Pop",
    "摇滚": "Rock",
    "人声": "Vocal",
    "低频": "Bass",
    "夜间": "Night",
    "按实测响度拉平（本地/同源音源）": "Leveled to the measured loudness (local / same-origin sources)",
    "当前是在线流，对它不生效（只能在本机音源上用）": "This is an online stream, so it doesn't apply (local sources only)",
    "预加载下一首，曲间零间隔": "Preload the next track for a seamless gap",
    " 分钟后暂停": " min until pause",
    "播放页底部三行歌词": "Three lines of lyrics at the bottom of Now Playing",
    "唱到哪就把那句染到哪": "Colors each line as it is sung",
    "唱过的整句用高亮色": "Highlights finished lines",
    "跟随主题": "Follow theme",
    "<div class=\"val\">选择 ›</div>": "<div class='val'>Choose ›</div>",
    "在状态栏区域显示当前播放歌词": "Show the current lyric line in the status bar area",
    "仅 APK 可用": "APK only",
    "样式": "Style",
    "已锁定 · 不可拖动": "Locked · can't be dragged",
    "可拖动 · 点一下可调整": "Draggable · tap to adjust",
    "<div class=\"val\">调整 ›</div>": "<div class='val'>Adjust ›</div>",
    " 分钟": " min",
    "仅对本地/同源音源生效（在线流跨域不可测）": "Only applies to local / same-origin sources (online streams can't be measured cross-origin)",
    "已启用 · 按实测响度拉平": "On · leveled to the measured loudness",
    "当前是在线流，对它不生效": "This is an online stream, so it doesn't apply",
    "还没在播放": "Nothing playing yet",
    "先挑一首歌": "Pick a song first",
    "已复制歌名": "Song title copied",
    "粘贴给朋友吧": "Paste it to a friend",
    "已复制链接": "Link copied",
    "网易云歌曲页": "NetEase Cloud song page",
    "本地曲目没有在线链接": "Local tracks have no online link",
    "已暂停播放": "Paused",
    "已关闭": "Turned off",
    "复制失败": "Couldn't copy",
    "均衡器作用于本地 / 同源音源（走 WebAudio 滤波链）": "The equalizer works on local / same-origin sources (via the WebAudio filter chain)",
    "当前音源是在线流：音频 CDN 不允许跨域读取，均衡器对它不生效。<br>换成「从手机导入」的本地歌曲即可听到效果。": "This source is an online stream: the audio CDN doesn't allow cross-origin reads, so the equalizer has no effect on it.<br>Switch to a local song imported from your phone to hear it.",
    "归零": "Reset to flat",
    "预设不可调": "Presets can't be adjusted",
    "自定义": "Custom",
    "已启用 · 对本地/同源音源生效": "On · applies to local / same-origin sources",
    "自定义（可自由拖动）": "Custom (drag freely)",
    "自定义均衡器": "Custom equalizer",
    "已保存": "Saved",
    "预设模式不可调": "Presets can't be adjusted",
    "切到「自定义」才能编辑": "Switch to Custom to edit",
    "已归零": "Reset to flat",
    "所有频段回到 0 dB": "All bands back to 0 dB",
    "列表循环": "Repeat all",
    "单曲": "One",
    "单曲循环": "Repeat one",
    "顺序": "Order",
    "顺序播放": "Play in order",
    "随机播放": "Shuffle",
    "心动": "Heartbeat",
    "心动模式": "Heartbeat mode",
    "漫游": "Roam",
    "再按一次返回退出": "Press back again to exit",
    "2 秒内再按一次就退出": "Press back again within 2 seconds to exit",
    "暂无歌词": "No lyrics",
    "这首歌还没匹配到歌词": "No lyrics matched for this song yet",
    "心动模式需要一首在线歌曲": "Heartbeat mode needs an online song",
    "先播一首网易云的歌": "Play a NetEase Cloud song first",
    "心动模式需要登录": "Heartbeat mode needs a sign-in",
    "登录后按你的口味生成队列": "Sign in and we'll build a queue from your taste",
    "正在生成心动队列…": "Building your Heartbeat queue…",
    "没有拿到推荐": "No recommendations returned",
    "心动模式已开启": "Heartbeat mode is on",
    " 首 · 按口味生成": " songs · built from your taste",
    "心动模式取不到队列": "Couldn't get a Heartbeat queue",
    "稍后再试": "Try again later",
    "漫游需要一首在线歌曲": "Roam needs an online song",
    "漫游开启失败": "Couldn't start Roam",
    "正在续漫游队列…": "Extending the Roam queue…",
    "没有拿到相似歌曲": "No similar songs returned",
    "漫游中": "Roaming",
    "暂时没有新的相似歌曲": "No new similar songs for now",
    "队列已扩展到 ": "Queue expanded to ",
    "漫游取不到歌": "Couldn't get songs for Roam",
    "本地曲目没有评论": "Local tracks have no comments",
    "评论需要联网": "Comments need a connection",
    "失败": "Failed",
    " 万": "K",
    "<div class=\"empty\" style=\"padding:26px 0\"><b>还没有评论</b></div>": "<div class='empty' style='padding:26px 0'><b>No comments yet</b></div>",
    " 条": " comments",
    "时长": "Duration",
    "来源": "Source",
    "音质": "Quality",
    "歌曲 ID": "Song ID",
    "最高码率": "Max bitrate",
    "已经是本地文件了": "It's already a local file",
    "取不到下载地址": "Couldn't get a download URL",
    "已交给系统处理": "Handed off to the system",
    "受网易云 CDN 限制，文件不会存进 Ripple 曲库；请到浏览器下载列表里找": "The NetEase CDN won't let the file into your Ripple library; look for it in your browser's downloads",
    "下载失败": "Download failed",
    "展开导航": "Expand navigation",
    "稍后再来，或先登录": "Come back later, or sign in first",
    "每日": "Daily",
    "<div class=\"plrow\"><div class=\"tx\"><b>正在读取曲目…</b></div></div>": "<div class='plrow'><div class='tx'><b>Loading tracks…</b></div></div>",
    "<div class=\"empty\"><b>空歌单</b></div>": "<div class='empty'><b>Empty playlist</b></div>",
    "高画质（始终开启毛玻璃与模糊）": "High quality (frosted glass and blur always on)",
    "省电（关闭毛玻璃、减少模糊）": "Battery saver (no frosted glass, less blur)",
    "自动 · 已降级（实测帧率偏低）": "Auto · reduced (measured frame rate is low)",
    "自动 · 当前高画质": "Auto · high quality",
    "通知栏 / 锁屏 / 耳机键可控": "Controllable from the notification shade / lock screen / headset buttons",
    "此环境不支持": "Not supported in this environment",
    " 分钟 ›": " min ›",
    "已启用 · 正在按实测响度拉平": "On · leveling to the measured loudness",
    "当前是在线流，对它不生效（CDN 不允许跨域读取）": "This is an online stream, so it doesn't apply (the CDN doesn't allow cross-origin reads)",
    "原生通道 · weapi 加密 · 可登录账号": "Native channel · weapi encryption · account sign-in",
    "未启用（用 APK 或 node server.js）": "Off (use the APK or node server.js)",
    "代理": "Proxy",
    "离线": "Offline",
    "自定义 ›": "Custom ›",
    "APK 内走原生通道，无需填写": "The APK uses the native channel, no need to fill this in",
    "留空 = 同源 server.js": "Blank = same-origin server.js",
    "主题已切换": "Theme switched",
    "深色": "Dark",
    "浅色": "Light",
    "跟随系统": "Follow system",
    "先播一首在线歌，或在「我的」里收藏几首": "Play an online song first, or like a few in Me",
    "漫游需要联网": "Roam needs a connection",
    "正在开启漫游…": "Turning on Roam…",
    "漫游已开启": "Roam is on",
    " 首 · 会一直续下去": " songs · it keeps going",
    "先播一首在线歌，或收藏几首": "Play an online song first, or like a few",
    "正在换，稍等": "Switching, one moment",
    "换了一首": "Switched",
    "没拿到新的推荐": "No new recommendations",
    "推荐歌单还没加载好": "Featured playlists haven't loaded yet",
    "稍等一下再试": "Try again in a moment",
    "收起 <svg width=\"12\" height=\"12\" aria-hidden=\"true\"><use href=\"#i-chev-down\"/></svg>": "Collapse <svg width='12' height='12' aria-hidden='true'><use href='#i-chev-down'/></svg>",
    "更多 <svg width=\"12\" height=\"12\" aria-hidden=\"true\"><use href=\"#i-chev-right\"/></svg>": "More <svg width='12' height='12' aria-hidden='true'><use href='#i-chev-right'/></svg>",
    "正在重试…": "Retrying…",
    "用 APK 或先 node server.js": "Use the APK, or run node server.js first",
    "正在导入…": "Importing…",
    " 个文件": " files",
    "导入失败": "Import failed",
    "请检查文件是否可读": "Check that the file is readable",
    "导入完成": "Import complete",
    "没有可导入的音频": "No audio files to import",
    "请选择音频文件": "Choose audio files",
    "粘贴音频直链": "Paste a direct audio link",
    "网络音频": "Web audio",
    "链接导入": "Import from link",
    "已添加": "Added",
    "重启后仍在曲库里": "Still in your library after a restart",
    "空歌单": "Empty playlist",
    "先播一首网易云的歌再切漫游": "Play a NetEase Cloud song before switching to Roam",
    " · 已恢复原队列": " · previous queue restored",
    "只能给在线歌曲评论": "You can only comment on online songs",
    "先登录网易云": "Sign in to NetEase Cloud first",
    "登录后才能发表评论": "Sign in to post a comment",
    "发送中": "Sending",
    "评论已发布": "Comment posted",
    "发表失败": "Couldn't post",
    "已同步到网易云": "Synced to NetEase Cloud",
    "已从网易云取消": "Removed from NetEase Cloud",
    "只存在于本机": "This device only",
    "只在本机移除": "Removed from this device only",
    "已加入我喜欢": "Added to Liked Songs",
    "已取消喜欢": "Removed from Liked Songs",
    "我的账号": "My account",
    "黑胶 VIP": "Vinyl VIP",
    "普通账号": "Standard account",
    "已切到高画质": "Switched to high quality",
    "已切到省电": "Switched to battery saver",
    "已交给自动判断": "Left it on automatic",
    "当前：关闭毛玻璃、减少模糊": "Now: no frosted glass, less blur",
    "当前：毛玻璃与模糊全部开启": "Now: frosted glass and blur fully on",
    "APK 内不需要接口地址": "No API address needed inside the APK",
    "已走原生 weapi 通道": "Using the native weapi channel",
    "网易云接口地址": "NetEase Cloud API address",
    "填一个自建的 NeteaseCloudMusicApi 地址，例如 http://192.168.1.9:3000；留空表示用同源 server.js": "Point this at your own NeteaseCloudMusicApi, e.g. http://192.168.1.9:3000; leave blank to use the same-origin server.js",
    "接口地址已保存": "API address saved",
    "已恢复默认": "Back to defaults",
    "同源 / 原生通道": "Same-origin / native channel",
    "没有可清空的音乐": "No music to clear",
    "清空已导入的音乐？": "Clear imported music?",
    "会删除本机保存的音频文件": "This deletes the audio files saved on this device",
    "已清空": "Cleared",
    "本地导入的音乐已删除": "Imported local music deleted",
    "清除播放记录？": "Clear play history?",
    "已听时长与最近播放都会被清空，不影响已导入的音乐": "Listening time and recently played will be cleared; imported music is not affected",
    "已清除": "Cleared",
    "播放记录已清空": "Play history cleared",
    "恢复默认设置？": "Reset to defaults?",
    "主题与播放选项都会重置（不影响登录与续播位置）": "Theme and playback options will reset (sign-in and resume position are kept)",
    "主题 · ": "Theme · ",
    "需要悬浮窗权限": "Needs overlay permission",
    "在系统设置里允许「显示在其他应用上层」": "Allow Display over other apps in system settings",
    "用 APK，或先 node server.js": "Use the APK, or run node server.js first",
    "正在测试…": "Testing…",
    "原生 weapi 通道": "Native weapi channel",
    "连接成功": "Connected",
    "返回异常": "Unexpected response",
    "请检查网络或接口": "Check the network or the API",
    "连接失败": "Connection failed",
    "加载失败，点这里重试": "Couldn't load, tap to retry",
    "<div class=\"empty\"><b>没有找到</b><p>换个关键词试试</p></div>": "<div class='empty'><b>Nothing found</b><p>Try another keyword</p></div>",
    "<div class=\"empty\"><b>没有找到</b><p>试试切到「网易云」范围搜在线曲目</p></div>": "<div class='empty'><b>Nothing found</b><p>Try switching the scope to NetEase Cloud to search online tracks</p></div>",
    "搜索你想听的歌": "Search for a song you want to hear",
    "在线搜索不可用": "Online search unavailable",
    "输入歌名或歌手，直接播放网易云曲目。": "Type a song or artist to play NetEase Cloud tracks directly.",
    "在线功能需要 APK（内置原生通道），或在本机跑 <code>node server.js</code> 再从这里访问。": "Online features need the APK (it has the native channel), or run <code>node server.js</code> on this machine and open the page from there.",
    "已开启 · 已锁定": "On · locked",
    "已开启 · 可拖动调整": "On · draggable",
    /* 暂停时状态栏歌词浮层显示的那句话（见 app.js 的 SB_PAUSE_TEXT） */
    "音乐已暂停，三秒后关闭显示": "Paused - hiding in 3s",
    "可调整 ›": "Adjust ›",
    "白": "White",
    "暖黄": "Warm yellow",
    "天蓝": "Sky blue",
    "浅紫": "Light purple",
    "樱粉": "Cherry pink",
    "薄荷": "Mint",
    "黑": "Black",
    "米白": "Off-white",
    "字号": "Size",
    "不透明度": "Opacity",
    "加粗": "Bold",
    "让歌词更醒目": "Makes lyrics stand out more",
    "描边阴影": "Outline shadow",
    "深色壁纸上更清楚": "Clearer on dark wallpapers",
    "跟随进度填充": "Fill with progress",
    "已播放部分用另一种颜色": "Uses a different color for the played part",
    "当前已锁定": "Currently locked",
    "当前可调整": "Currently draggable",
    "锁定后不可拖动、不影响正常使用": "When locked it can't be dragged; everything else works the same",
    "可拖动位置，点一下打开此面板": "Drag to reposition; tap to open this panel",
    "解锁 ›": "Unlock ›",
    "锁定 ›": "Lock ›",
    "已恢复默认位置": "Back to the default position",
    "状态栏下方居中": "Centered below the status bar",
    "已锁定": "Locked",
    "已解锁": "Unlocked",
    "不可拖动，不影响使用": "Can't be dragged; everything else works the same",
    "可拖动位置": "Draggable",
    /* 原生控制面板（1.3.8）右上角 ✕ 关闭状态栏歌词后的提示 */
    "状态栏歌词已关闭": "Status bar lyrics turned off",
    "可以在「设置 → 状态栏歌词」里重新打开": "Turn it back on in Settings → Status bar lyrics",
    "进度填充色": "Progress fill color",
    "歌词染色（已播放）": "Lyric fill (sung part)",
    "歌词颜色": "Lyric color",
    "深色主题下用 ": "In dark theme use ",
    "（当前所选的反色）": " (inverse of the current color)",
    "关闭时两套主题都用这一个颜色": "With this off, both themes use the same color",
    "深色模式自动反色": "Auto-inverted in dark mode",
    "颜色已保存": "Color saved",
    "），第 ": "), ",
    " 次上报": " reports so far",
    "后台播放受系统限制": "Background playback is limited by the system",
    "通知栏 / 锁屏控制这次起不来，回到应用内即可继续控制播放": "Notification and lock screen controls couldn't start this time; come back into the app to keep controlling playback",
    "已授权 · 静默通知": "Granted · silent notifications",
    "已开启": "On",
    "已授权": "Granted",
    "已被拒绝": "Denied",
    "通知权限已开启": "Notification permission is on",
    "通知权限被拒绝": "Notification permission denied",
    "已请求通知权限": "Notification permission requested",
    "允许后才能在通知栏显示播放提示": "Allow it to show playback notices in the notification shade",
    "原生通知通道已启用": "Native notification channel is active",
    "通知已就绪": "Notifications ready",
    "低优先级静默通知，不打断播放": "Low-priority silent notification, playback is not interrupted",
    "不支持通知": "Notifications not supported",
    "当前浏览器没有通知能力": "This browser has no notification support",
    "通知不会打断音乐播放": "Notifications don't interrupt playback",
    "通知已发送": "Notification sent",
    "通知发送失败": "Couldn't send the notification",
    "静默通道 · 音乐继续播放": "Silent channel · music keeps playing",
    "提示音通道 · 会响一声": "Alert channel · plays a sound",
    "Ripple · 通知测试": "Ripple · notification test",
    "音乐继续播放，未被暂停": "Music keeps playing, nothing was paused",
    "视口 ": "Viewport ",
    "竖排导航": "Side navigation",
    "底部导航": "Bottom navigation",
    " · 内容上限 ": " · content max ",
    " · 窗口被系统限宽（屏幕 ": " · window width capped by the system (screen ",
    "[设备] ": "[Device] ",
    "\\n[版本] ": "\\n[Version] ",
    "记录中": "Recording",
    " · 点开看完整位置": " · tap to see the full path",
    "已复制日志": "Logs copied",
    "可以粘贴给开发者": "Paste them to the developer",
    "检查更新失败": "Update check failed",
    "有新版本 ›": "New version ›",
    "发现新版本 ": "New version ",
    "已是最新版本": "You're up to date",
    "当前 ": "Current ",
    "未知错误": "Unknown error",
    "无法启动安装": "Couldn't start the installer",
    /*
     * 【L-7 / 1.4.5】原来这条带尾部空格的碎片词条救不了它 ——
     * 拼出来的 "正在下载 42%" 是整串，T() 整串查不到就原样留着。
     * 现在 app.js 改成 TT('正在下载 {p}%', {p})，配下面这条模板词条。
     * （碎片那条已删，见下。）
     */
    "正在下载 {p}%": "Downloading {p}%",
    /* ===== 更新下载的重试与恢复（1.5.2）===== */
    "下载中断，正在重试（{a}/{m}）": "Download interrupted, retrying ({a}/{m})",
    "重新下载": "Download again",
    /*
     * ===== 1.5.3：下载停滞 / 退避倒计时 / 不确定进度（D-3 / D-6 / D-7）=====
     *
     * 1.5.3 给下载重试加了三条新文案：
     *   · 「正在下载…」          —— 不确定进度（服务端没返 Content-Length）时的状态文案；
     *   · 「下载中断，{s} 秒后重试（{a}/{m}）」 —— 退避期间按秒倒计时（D-3：
     *     以前退避 2s/5s 里界面完全静止，用户以为卡死）；
     *   · 「重新开始下载（{a}/{m}）」 —— 退避结束、真正重新发起时的那一下。
     *
     * ⚠️ 上面那条 `"下载中断，正在重试（{a}/{m}）"` **不要删** ——
     * 它是 1.5.2 的旧文案，仍被 app.js 的 `__rippleUpdateRetry` 使用
     * （老 APK 的 HttpBridge 只会推不带剩余秒数的 onRetry，走的就是那条）。
     * 新旧两条并存是刻意的：新 APK 推倒计时走新键，老 APK 走旧键。
     */
    "正在下载…": "Downloading…",
    "下载中断，{s} 秒后重试（{a}/{m}）":
      "Download interrupted — retrying in {s}s ({a}/{m})",
    "重新开始下载（{a}/{m}）": "Restarting download ({a}/{m})",
    "下载失败：{why}（已自动重试 {n} 次）":
      "Download failed: {why} (retried automatically {n} times)",
    /*
     * 【1.4.6】封面加载失败的汇总提示（见 app.js 的 noteCoverFail）。
     * 文案刻意不指责用户 —— 它可能根本不知道自己在代理后面，
     * 所以只说"若你在…环境"，并给一个可以自己动手验证的下一步。
     */
    "图片加载不出来": "Images aren't loading",
    "若你在公司代理或校园网环境，请检查代理设置；换个网络试试也能确认":
      "If you're behind a corporate proxy or campus network, check the proxy settings; "
      + "trying another network will confirm it",
    "检查中…": "Checking…",
    "原生接口不可用": "Native bridge unavailable",
    "前往下载": "Go to download",
    "下载并安装": "Download and install",
    "无法下载": "Couldn't download",
    "找不到安装包": "No installer found",
    "Release 里没有 .apk 资产": "No .apk asset in the release",
    "下载中…": "Downloading…",
    "无法安装": "Couldn't install",
    " 已迁移为 ": " migrated to ",
    "设置无法保存": "Settings can't be saved",
    "本机存储已满，请在「我的」里清理已导入的音乐": "Device storage is full — clear imported music under Me",
    "IndexedDB 不可用": "IndexedDB unavailable",
    "IndexedDB 被其它页面占用，无法打开": "IndexedDB is in use by another page, can't open it",
    "IndexedDB 事务被中止（可能是存储配额已满）": "IndexedDB transaction aborted (storage quota may be full)",
    "IndexedDB 读取被中止": "IndexedDB read aborted",
    "IndexedDB 清空被中止": "IndexedDB clear aborted",
    "IndexedDB 删除被中止": "IndexedDB delete aborted",
    "本地导入": "Local import",
    "请求超时（": "Request timed out (",
    "接口需要令牌（请用最新 server.js 打开本页）": "The API needs a token (open this page with the latest server.js)",
    "接口超时": "API timeout",
    "当前处于离线状态": "You're offline right now",
    "在线功能未启用": "Online features are off",
    "空响应": "Empty response",
    "接口返回了 HTML（可能被风控拦截）": "The API returned HTML (possibly blocked by risk control)",
    "返回内容不是 JSON": "Response wasn't JSON",
    " 非 JSON 对象: ": " not a JSON object: ",
    "接口响应格式异常（": "Unexpected API response format (",
    "错误码 ": "Error code ",
    "接口未返回 code（": "API returned no code (",
    "未知曲目": "Unknown track",
    "收藏": "Favorite",
    "只能试听片段（需要会员）": "Preview only (needs a membership)",
    "无版权、需要会员或地区不可用": "Unavailable: no rights, membership, or region restriction",
    "歌单读取失败": "Couldn't load the playlist",
    "榜单": "Charts",
    "匿名": "Anonymous",
    "评论不能为空": "A comment can't be empty",
    "评论最多 140 字": "Comments are limited to 140 characters",
    "需要登录后才能评论": "Sign in to comment",
    "(浏览器环境，日志在控制台)": "(browser environment, logs are in the console)",
    "手动选择省电": "Battery saver picked manually",
    "手动选择高画质": "High quality picked manually",
    "实测帧率偏低（自动）": "Measured frame rate is low (auto)",
    "屏幕物理像素 ": "Screen physical pixels ",
    " 万，超过 ": " ×10K, over ",
    "CPU 核心数 ": "CPU cores: ",
    "设备内存约 ": "Device memory about ",
    "硬件信息判定为低配": "Hardware looks low-end",
    "当前高画质": "High quality",
    "后台被节流": "Throttled in the background",
    "性能差": "Poor performance",
    "已自动降低画面效果": "Visual effects were lowered automatically",
    "实测 ": "Measured ",
    " 帧，可在「我的 → 画面性能」里改回高画质": " fps — switch back to high quality under Me → Rendering",
    "内容太长（本实现最多版本 10 / ": "Too much data (this build supports up to version 10 / ",
    " 等级）": " level)",
    "不支持的纠错等级：": "Unsupported error correction level: ",

    /* ---------- templates with interpolation ---------- */
    "${Player.track.artist} · 正在播放，通知不会打断": "${Player.track.artist} · Now playing, notifications won't interrupt",
    "${g.name} · ${list.length} 首": "${g.name} · ${list.length} songs",
    "${r.ms} ms · 示例：${r.name}": "${r.ms} ms · example: ${r.name}",
    "${songs.length} 首 · 按你的口味生成": "${songs.length} songs · built from your taste",
    "<div class=\"c-card ghost\">${esc(emptyText || '暂无内容')}</div>": "<div class='c-card ghost'>${esc(emptyText || 'Nothing here yet')}</div>",
    "<div class=\"cmt-hd\">最新评论 · ${fmtN(data.total)}</div>${data.list.map(line).join('')}": "<div class='cmt-hd'>Latest comments · ${fmtN(data.total)}</div>${data.list.map(line).join('')}",
    "<div class=\"cmt-hd\">精彩评论 · ${data.hot.length}</div>${data.hot.map(line).join('')}": "<div class='cmt-hd'>Top comments · ${data.hot.length}</div>${data.hot.map(line).join('')}",
    "<div class=\"empty\" style=\"padding:26px 10px\"><b>读取失败</b><p>${esc(e.message)}</p></div>": "<div class='empty' style='padding:26px 10px'><b>Couldn't load</b><p>${esc(e.message)}</p></div>",
    "<div class=\"empty\"><b>搜索中…</b><p>${esc(kw)}</p></div>": "<div class='empty'><b>Searching…</b><p>${esc(kw)}</p></div>",
    "<div class=\"empty\"><b>搜索失败</b><p>${esc(e.message)}</p></div>": "<div class='empty'><b>Search failed</b><p>${esc(e.message)}</p></div>",
    "<div class=\"empty\"><b>读取失败</b><p>${esc(e.message)}</p></div>": "<div class='empty'><b>Couldn't load</b><p>${esc(e.message)}</p></div>",
    "<div class=\"search-done\">已经到底了 · 共 ${sess.loaded} 首</div>": "<div class='search-done'>You've reached the end · ${sess.loaded} songs</div>",
    "<div class=\"search-done\">已经到底了 · 共 ${sess.total} 首</div>": "<div class='search-done'>You've reached the end · ${sess.total} songs</div>",
    "<div class=\"search-done\">已经到底了 · 共 ${total} 首</div>": "<div class='search-done'>You've reached the end · ${total} songs</div>",
    "<div class=\"sec-head\"><span class=\"n\">NE</span><h2>单曲 · ${songs.total || songs.list.length}</h2></div>": "<div class='sec-head'><span class='n'>NE</span><h2>Songs · ${songs.total || songs.list.length}</h2></div>",
    "<div class=\"val\">${EQ_NAMES[s.eq] || '关闭'} ›</div>": "<div class='val'>${EQ_NAMES[s.eq] || 'Off'} ›</div>",
    "<div class=\"val\">${s.sleepMin ? s.sleepMin + ' 分钟 ›' : '关闭 ›'}</div>": "<div class='val'>${s.sleepMin ? s.sleepMin + ' min ›' : 'Off ›'}</div>",
    "<span class=\"badge\">黑胶 VIP${p.vipLevel ? ' V' + p.vipLevel : ''}</span>": "<span class='badge'>Vinyl VIP${p.vipLevel ? ' V' + p.vipLevel : ''}</span>",
    "专辑 ${esc(e.album)}，共 ${e.n} 首，查看歌曲": "Album ${esc(e.album)}, ${e.n} songs — view songs",
    "前 ${PL_MAX} 首（共 ${total} 首）": "First ${PL_MAX} songs (of ${total})",
    "新增 ${added.length} 首": "Added ${added.length} songs",
    "本次会话可用 ${added.length} 首（存储受限）": "Available this session: ${added.length} songs (storage limited)",
    "艺人 ${esc(e.artist)}，共 ${e.n} 首，查看歌曲": "Artist ${esc(e.artist)}, ${e.n} songs — view songs",

    /*
     * ===== 下面这批是 Lead 在接线阶段新增/改写的词条 =====
     *
     * 为什么单独一段而不是插回上面按字母/原始顺序的位置：
     *   上面那 668 条是从源码自动导出、由翻译帮手逐条填的，顺序与 keys.txt
     *   一一对应 —— 那个对应关系本身就是一次可复核的凭据。
     *   手工新增的条目另起一段、注明来源，将来重新导出时能一眼看出
     *   哪些是「导出之后才加的」，不会被误当成漏导出。
     *
     * 带 {x} 的是插值模板（i18n.js 的 T() 会替换），
     * 不是 ES 模板串，所以这里**不加 ${}**。
     */
    "界面语言": "Interface language",
    "中文": "中文",
    "暂无内容": "Nothing here yet",
    "{name} · {n} 首": "{name} · {n} songs",
    "专辑 {album}，共 {n} 首，查看歌曲": "Album {album}, {n} songs — view songs",
    "艺人 {artist}，共 {n} 首，查看歌曲": "Artist {artist}, {n} songs — view songs",
    "{n} 首 · 按你的口味生成": "{n} songs · picked for you",
    "前 {max} 首（共 {n} 首）": "First {max} songs (of {n})",
    "本次会话可用 {n} 首（存储受限）": "Available this session: {n} songs (storage limited)",
    "新增 {n} 首": "Added {n} songs",
    "{ms} ms · 示例：{name}": "{ms} ms · sample: {name}",
    "已经到底了 · 共 {n} 首": "That's the end · {n} songs",
    "单曲 · {n}": "Songs · {n}",
    "{artist} · 正在播放，通知不会打断": "{artist} · now playing, notification won't interrupt",
    "精彩评论 · {n}": "Top comments · {n}",
    "最新评论 · {n}": "Latest comments · {n}",
    "搜索中…": "Searching…",
    "搜索失败": "Search failed",
    "深色 · 已改为手动": "Dark · now manual",
    "浅色 · 已改为手动": "Light · now manual",
    "夜深了，欢迎回来": "Up late? Welcome back",
    "早上好，欢迎回来": "Good morning, welcome back",
    "中午好，欢迎回来": "Good afternoon, welcome back",
    "下午好，欢迎回来": "Good afternoon, welcome back",
    "欢迎回来": "Welcome back",
    /* 歌词模糊（1.3.5）：非当前句按距离逐级加深 */
    "歌词模糊": "Lyric blur",
    "非当前句越远越模糊": "Lines further from the current one blur more",
    "非当前句越远越模糊（需高画质）": "Lines further from the current one blur more (high quality only)",

    /*
     * ===== 运行时拼接的计数/标题文案（审查 1.3.5 的 M-10） =====
     *
     * 这几条以前是「中文片段 + 动态数字」直接拼在 app.js 里，整串查不到词典：
     *   '12 首 · 3.5 MB'、'歌单 · 5'、'1.2 万 赞'、'30 首 · 会一直续下去'
     * 英文界面下就整句是中文，或者两套机制各翻一半（'30 songs · 按口味生成'）。
     *
     * 现在 app.js 统一走 TT('{n} …', {n}) 整串模板。注意这里写的是**单花括号**
     * {n} 而不是 ${n}：占位符由 i18n.js 的 T(s, vars) 做字符串替换，
     * 这几个 key 不是 ES 模板串。
     */
    "{n} 首 · {mb} MB": "{n} songs · {mb} MB",
    "{n} 赞": "{n} likes",
    "{n} 首 · 会一直续下去": "{n} songs · it keeps going",
    "歌单 · {n}": "Playlists · {n}",
    "本机 · {n} 个结果": "Local · {n} results",
    /* 更新弹层（1.3.5 的 M-10 附近遗漏）：正文 notes 是 CHANGELOG 原文、
       由服务端提供，不翻；但这几处**界面自己的**文案必须翻。 */
    "发现新版本": "Update available",
    "当前 {cur} → 最新": "Current {cur} → latest",
    "准备下载…": "Preparing download…",
    "以后再说": "Not now",

    /* ---- 1.3.9 补：代码审查 1.3.8 的 H-7 / Linux 实测报告的 P1 ----
     *
     * 键必须与 app.js 里的字面量**逐字相同**，否则 TT() 查不到词典、
     * 静默回落中文 —— 那正是 i18n 覆盖率测试要抓的东西。
     * 下面每条后面都标了它在源码里的出处，方便以后核对。 */

    /* [H-7] app.js:4981 —— fmtN(total) + ' 条' 的字符串拼接改走 TT 模板。
       这里只管后缀；数字本身由 fmtN 按语言决定用「万」还是 K。 */
    "{n} 条": "{n} comments",

    /* [Linux P1] app.js:1691 —— 歌单空状态：整段 HTML 一起登记。
       注意 en 版把双引号换成单引号（HTML 属性引号在译文里换掉不影响解析，
       但能避免与外层 JS 双引号打架），这是本文件既有条目的写法惯例。 */
    /* 1.6.0「试试这些」：榜单热歌拿不到、本地也没有可播内容时的占位 */
    "<div class=\"empty\" style=\"padding:26px 10px\"><b>暂时没有可推荐的歌</b><p>联网后这里会显示榜单热歌</p></div>":
      "<div class='empty' style='padding:26px 10px'><b>Nothing to recommend yet</b><p>Chart hits will show up here once you are online</p></div>",
    "<div class=\"empty\" style=\"padding:26px 10px\"><b>还没有绑定网易云账号</b><p>在「我的」里登录，就能看到你的歌单与收藏</p></div>":
      "<div class='empty' style='padding:26px 10px'><b>Not signed in to NetEase Cloud</b><p>Sign in under Me to see your playlists and likes</p></div>",

    /* [Linux P1] app.js:2441/2443/2445 —— MediaError 按 code 分类后的三条提示。
       原来看起来只有「音源可能已失效」一条，把网络中断/解码失败/格式不支持
       全混在一起，用户被引向「歌下线了」这个错误方向。分类后每类都要有独立英文。 */
    "网络中断了，检查一下网络再重试":
      "The connection dropped — check your network and try again",
    "这首的音频解不开（可能是格式不支持），试试下一首":
      "This track's audio can't be decoded (unsupported format?) — try the next one",
    "拿不到音频：可能音源失效、格式不支持，或当前网络连不上音源服务器":
      "Couldn't load the audio: the source may be gone, the format unsupported, or the network can't reach the audio server",

    /* [M-3] app.js:6634 —— store.clearLocal() 返回值终于被调用方处理（以前整个丢弃，
       正在播放那首的 blob URL 永不回收）。清理后要告诉用户「那一首先留着」。 */
    "正在播放的那首会在切歌后回收":
      "The one currently playing will be freed after you switch tracks",

    /* ===== 1.4.1：歌曲详情面板（专辑 / 歌手简介）=====
       这一组来自 app.js 的 showTrackDetail / fillAlbum / fillArtist，以及
       三条后端命令的参数校验（专辑 id / 歌手 id 不合法）。
       i18n 测试会扫 app/js 下所有中文字面量，漏一条就在英文界面回落中文 ——
       面板一共十几行文字，缺几条会变成「半英半中」，比整块没翻更难看。 */
    "专辑 ID": "Album ID",
    "歌手 ID": "Artist ID",
    "简介": "About",
    "本地文件没有在线简介。": "Local files have no online description.",
    "专辑简介": "About the album",
    "这首曲目没有带上专辑信息，取不到简介。":
      "This track carries no album info, so no description can be loaded.",
    "离线状态下无法获取简介。": "Descriptions aren't available offline.",
    "这张专辑没有提供简介。": "No description was provided for this album.",
    "取专辑简介失败：": "Couldn't load the album description: ",
    "这首曲目没有带上歌手信息，取不到简介。":
      "This track carries no artist info, so no description can be loaded.",
    "这位歌手没有提供简介。": "No description was provided for this artist.",
    "取歌手简介失败：": "Couldn't load the artist description: ",
    "专辑 id 不合法": "Invalid album id",
    "歌手 id 不合法": "Invalid artist id",
    /* 1.4.2 审查 M-3：这两句写在 app.js 的**模板字符串**里
       （`<summary>技术信息</summary>` / `<button>知道了</button>`），
       而 i18n 覆盖率测试旧的抽取逻辑见 ${ 就整条跳过，于是它俩一直没被发现。
       现在测试补了模板串内 `>中文<` 的抽取，词条也一并补上。 */
    "技术信息": "Technical details",
    "知道了": "Got it",

    /* ===== 1.4.1：评论分页（加载更多）=====
       用户报「评论区只显示部分评论，没有加载更多按钮」。
       措辞刻意与搜索页已有的「已经到底了 · 共 {n} 首」保持同一句式，
       让两处的结束提示看起来是一套东西。 */
    "加载更多评论": "Load more comments",
    "还有 {n} 条": "{n} more",
    "加载中…": "Loading…",
    "加载失败，点按钮重试": "Failed to load — tap to retry",
    "已经到底了 · 共 {n} 条": "That's all · {n} total",

    /* ===== 1.4.2 审查 M-3 扩大战果：模板串里的 HTML 文案 =====
       上面那条 M-3 只点出「技术信息」「知道了」两句，但把抽取范围补全之后
       （i18n.test.js 现在会扫反引号模板串里 `>中文<` 的文本节点），
       一次暴露出 30 条从没被扫描过的静态文案 —— 扫码登录、播放设置面板、
       状态栏歌词设置、关于页、更新安装弹窗，全都是「模板里写死的中文」。
       它们以前在英文界面下一直回落到中文，只是没被测试看见。
       这一组是补齐，不是新增功能。 */

    /* 扫码登录 */
    "扫码登录": "Scan to sign in",
    "用手机上的网易云 App 扫，扫完在手机上点确认。":
      "Scan it with the NetEase Cloud app on your phone, then confirm there.",
    "刷新二维码": "Refresh QR code",

    /* 播放设置面板（「⋯」） */
    "分享": "Share",
    "分享这首歌": "Share this song",
    "复制链接": "Copy link",
    "音量与音质": "Volume and quality",

    /* 评论区 */
    "评论读取失败": "Couldn't load comments",

    /* 状态栏歌词设置 */
    "颜色": "Color",
    "当前颜色": "Current color",
    "外观": "Appearance",
    "位置": "Position",
    "恢复默认位置": "Reset position",
    "回到状态栏下方居中": "Back to centered under the status bar",
    "锁定": "Lock",
    "使用这个颜色": "Use this color",

    /* 通用弹窗按钮 */
    "取消": "Cancel",
    "确定": "OK",

    /* 日志 / 文件 */
    "文件位置：": "File location: ",
    "复制": "Copy",

    /* 更新安装 */
    "下载完成": "Download complete",
    "点击下面的按钮会打开系统安装界面，按提示完成即可；":
      "Tap the button below to open the system installer and follow the prompts;",
    "系统可能会先要求允许本应用「安装未知应用」。":
      "Your system may first ask you to allow this app to install unknown apps.",
    "稍后": "Later",
    "去安装": "Install",

    /* 关于页（多行段落） */
    "一个会呼吸的手机音乐播放器。": "A breathing music player for your phone.",
    "第三方客户端，不提供任何音乐资源，不绕过会员与版权限制。":
      "A third-party client. It provides no music content and circumvents no membership or copyright restrictions.",
    "在线内容版权归网易云音乐及权利人所有。":
      "Online content is copyrighted by NetEase Cloud Music and its rights holders.",
    "图标与示例音频为本项目原创，仅用于演示。":
      "Icons and sample audio are original to this project and used for demonstration only.",

    /* ===== 评论点赞（1.5.5）=====
     * 「赞」与「取消赞」是按钮的 aria-label（读屏念的那句话），
     * 界面上只显示心形 + 数字，不显示这两个词 —— 但读屏用户只有它。
     * 已有 "{n} 赞" 是「总赞数」那行小字，与本组不是同一处。 */
    "赞": "Like",
    "取消赞": "Unlike",
    "需要登录才能点赞": "Sign in to like comments",
    "需要登录后才能点赞": "Sign in first to like comments",
    "去「我的」登录网易云": "Sign in to NetEase Cloud under Me",
    "评论 id 不合法": "Invalid comment id",
    "点赞失败": "Failed to like",

    /* ===== 评论回复（1.5.0）===== */
    "查看 {n} 条回复": "View {n} replies",
    "回复": "Reply",
    "回复读取失败": "Failed to load replies",
    "暂无可见回复": "No visible replies",
    "查看更多回复": "View more replies",
    "收起回复": "Collapse replies",
    "回复 @{u}…": "Reply to @{u}…",
    "回复已发布": "Reply posted",
    "回复失败": "Failed to reply",
    "取消回复": "Cancel reply",
    "回复不能为空": "Reply cannot be empty",
    "回复最多 140 字": "Reply must be 140 characters or fewer",
    "需要登录后才能回复": "Log in to reply",
    "回复 @": "Reply to @",
    "回复 @{u}": "Reply to @{u}",

    /* ===== 设置项预览（1.5.0，文案 1.5.2 调整过）===== */
    "拖动滑块调通透度 · 卡片可以随手拖，超出范围会自动弹回":
      "Drag the slider for translucency · the card can be dragged around and springs back at the edge",
    "动画速度 {x}×": "Animation speed {x}×",
    "玻璃卡片": "Glass card",
    "当前：紧凑": "Current: compact",
    "当前：标准": "Current: standard",
    "当这句是正在唱的一句": "This line is the one currently playing",
    "下一句会比它小一号": "The next line is one size smaller",
    "再下一句更小": "The line after that is smaller still",
    "白线 = 歌词时间轴，蓝线 = 播放进度；偏移 {(x)} 会整体前后挪":
      "White line = lyric timeline, blue line = playback position; an offset of {(x)} shifts it back or forth",

    /* ===== 均衡器对在线流生效（1.5.0）===== */
    "均衡器已生效（走 WebAudio 滤波链）":
      "Equalizer active (through the WebAudio filter chain)",
    "这首歌的音频源还不支持读取，均衡器暂时对它不生效。<br>换一首、或换成「从手机导入」的本地歌曲即可听到效果。":
      "This song's audio source does not allow reading yet, so the equalizer has no effect on it.<br>Try another song, or a local track imported from your phone.",
    "按实测响度拉平（本地/同源，以及支持跨域读取的在线音源）":
      "Levels by measured loudness (local/same-origin, and online sources that allow cross-origin reads)",
    "正在确认这首歌的音频源能否读取…":
      "Checking whether this song's audio source can be read…",

    /* ===== 音频图三态文案（1.5.3 A-2/A-3/S-2）=====
       1.5.3 把「在线歌到底有没有进音频图」拆成三态（生效 / 还在探 / 已确定不行），
       原来那句「还不支持读取」把三种情况混成一句 —— 探测中的那一刻其实还没结论，
       写成「不行」是谎报。拆开后新增了下面这几句，逐字来自 app.js：

         · normalizePanelSub()（约 :4614-4617）
         · syncEQHint()（约 :4640-4642）
         · 均衡器面板 body（约 :4509）

       注意「这一首的音频源读不了，归一化对它不生效」和
       「这一首的音频源读不了，均衡器对它不生效」是**两句不同的文案**
       （只差「归一化 / 均衡器」），必须各给一条 —— 它们是两个独立面板
       的提示，合并成一条会让 i18n 扫描报缺。 */
    "当前音源不支持接入音频图，对它不生效":
      "This source cannot be routed through the audio graph, so it has no effect",
    "这一首的音频源读不了，归一化对它不生效":
      "This song's audio source can't be read, so normalization has no effect on it",
    "这一首的音频源读不了，均衡器对它不生效":
      "This song's audio source can't be read, so the equalizer has no effect on it",
    "已启用 · 正在对这首歌生效":
      "Enabled · currently active for this song",
    "这首歌的音频源不支持跨域读取，均衡器对它不生效。<br>换一首、或换成「从手机导入」的本地歌曲即可听到效果。":
      "This song's audio source does not allow cross-origin reads, so the equalizer has no effect on it.<br>Try another song, or a local track imported from your phone.",
    /* ---------- 1.6.0：歌单管理面板 ---------- */
    "管理": "Manage",
    "管理歌单": "Manage playlist",
    "新建": "New",
    "新建歌单": "New playlist",
    "改名": "Rename",
    "改描述": "Edit description",
    "添加歌曲": "Add songs",
    "设为公开": "Make public",
    "设为私密": "Make private",
    "调整歌单顺序": "Reorder playlists",
    "删除歌单": "Delete playlist",
    "重命名歌单": "Rename playlist",
    "新的歌单名（最多 40 字）": "New playlist name (max 40 characters)",
    "歌单名（最多 40 字）": "Playlist name (max 40 characters)",
    "歌单名最多 40 字": "Playlist name must be at most 40 characters",
    "名字不能为空": "Name cannot be empty",
    "已改名": "Renamed",
    "修改歌单描述": "Edit playlist description",
    "最多 1000 字，留空即删除描述": "Up to 1000 characters; leave empty to remove the description",
    "没有可添加的歌曲": "Nothing to add",
    "曲库里的在线歌曲都已经在这个歌单里了":
      "Every online track in your library is already in this playlist",
    "选择要加入的歌": "Pick songs to add",
    "搜索歌曲或歌手": "Search songs or artists",
    "没有匹配的歌曲": "No matching songs",
    "设为私密歌单？": "Make this playlist private?",
    "设为公开歌单？": "Make this playlist public?",
    "私密歌单只有你自己能看到": "A private playlist is visible only to you",
    "公开后其他人可以在你的主页看到": "Once public, others can see it on your profile",
    "已修改": "Changed",
    "现在是私密歌单": "It is now a private playlist",
    "现在是公开歌单": "It is now a public playlist",
    "用上下箭头调整，改完点保存": "Use the arrows to reorder, then hit Save",
    "已调整": "Reordered",
    "上移": "Move up",
    "下移": "Move down",
    "删除这个歌单？": "Delete this playlist?",
    "「{name}」会被永久删除，歌曲本身不受影响，但这个操作不能撤销":
      "\u201c{name}\u201d will be permanently deleted. The songs themselves are unaffected, but this cannot be undone.",
    "已删除": "Deleted",
    "已创建": "Created",
    "保存": "Save",
    "加入（": "Add (",
    "{n} 张": "{n} playlists",
    /* 1.6.0：首页 hero 轮播 / 分类页 / 歌手页 / 歌单管理 */
    /* 数字后缀：中文用「N 首歌」「N 张专辑」，英文要变成「N songs」，
       所以把「 首歌」「 张」这类单位单独收进词典（与既有的「N 首」同一形状）。 */
    " 首歌": " songs",
    "张": " albums",
    " 张": " albums",
    "张专辑": " albums",
    /* 1.6.0：搜索结果歌手卡的副行与区块标题。
       这两条是**插值模板**（含 {n}），与上面那批「纯后缀」不是一回事 ——
       后缀只能拼在数字后面，模板要整句替换，两者不能互相替代。 */
    "{n} 张专辑": "{n} albums",
    "{n} 首歌": "{n} songs",
    "歌手 · {n}": "Artists · {n}",
    /* 1.6.0：分类入口条末尾那颗（原来在发现页是独立的「全部 ›」按钮） */
    "全部分类": "All genres",
    "歌手页分组": "Artist sections",
    "首页放松精选卡片": "Home relax picks card",
    "首页雷达歌单卡片": "Home radar playlists card",
    "歌手": "Artist",
    "分类": "Genres",
    "歌手简介": "About the artist",
    "相似歌手": "Similar artists",
    "播放热门": "Play top songs",
    "热门": "Top",
    "全部歌曲": "All songs",
    "专辑": "Albums",
    "展开": "Expand",
    "收起": "Collapse",
    "加载更多": "Load more",
    "加载失败": "Failed to load",
    "读取失败": "Failed to load",
    "读取中…": "Loading…",
    "这位歌手还没有热门歌曲": "This artist has no top songs yet",
    "没有歌曲": "No songs",
    "没有专辑": "No albums",
    "这张专辑没有可播放的曲目": "This album has no playable tracks",
    "正在读取歌手…": "Loading artist…",
    "<div class=\"plrow\"><div class=\"tx\"><b>正在读取歌手…</b></div></div>":
      "<div class=\"plrow\"><div class=\"tx\"><b>Loading artist…</b></div></div>",
    "正在读取歌单…": "Loading playlists…",
    "<div class=\"plrow\"><div class=\"tx\"><b>正在读取歌单…</b></div></div>":
      "<div class=\"plrow\"><div class=\"tx\"><b>Loading playlists…</b></div></div>",
    "按分类浏览": "Browse by genre",
    "歌单分类": "Genres",
    "这个分类下暂时没有歌单": "No playlists in this genre yet",
    "首歌": " songs",
    " 张专辑": " albums",
    /* hero 轮播的第 2、3 张卡片 */
    "为你精选": "Picked for you",
    "放松一下": "Take it easy",
    "按你最近的收听挑的": "Based on what you've been playing",
    "{n} 首为你挑选": "{n} tracks picked for you",
    "雷达歌单": "Radar playlists",
    "雷达": "Radar",
    "和你的口味最接近的歌单": "Playlists that match your taste",
    "打开歌单": "Open playlist",
    "首页": "Home",
    "放松精选卡片": "Relax picks card",
    "首页头部第二张卡，按你口味推的歌": "Second hero card — songs picked for your taste",
    "雷达歌单卡片": "Radar playlists card",
    "首页头部第三张卡，和你口味最接近的歌单": "Third hero card — playlists closest to your taste",
    /* 首页 hero / 分类入口条的次要文案 */
    "稍后再来": "Try again later",
    "还没有歌单": "No playlists yet",
    "还没有推荐": "No recommendations yet",
    /* 统计数字的缩写单位（netease.js 的 _shortCount） */
    "万": "0K",
    "亿": "00M",
    " 次播放": " plays",
    /* 歌单管理（写操作）的失败提示。这些 message 会被前端 toast 出来，
       所以必须与后端抛的文案逐字对应，否则英文界面下还是中文。 */
    "需要登录后才能修改歌单": "Sign in to edit your playlists",
    "需要登录网易云账号": "Sign in to your NetEase account",
    "新建失败": "Couldn't create",
    "删除失败": "Couldn't delete",
    "改名失败": "Couldn't rename",
    "修改失败": "Couldn't save",
    "移出失败": "Couldn't remove",
    "添加失败": "Couldn't add",
    "调整顺序失败": "Couldn't reorder",
    "修改可见性失败": "Couldn't change visibility",
    "收藏失败": "Couldn't subscribe",
    "取消收藏失败": "Couldn't unsubscribe",
    "没有可调整的歌单": "No playlists to reorder",
    "没有要操作的歌曲": "Nothing to act on",
    /* ===== 2026-12-12 · 审查修复（1.6.0）新增 ===== */
    "移出歌曲": "Remove songs",
    "没有可移出的歌曲": "No songs to remove",
    "这个歌单还是空的": "This playlist is still empty",
    "选择要移出的歌": "Pick songs to remove",
    "移出": "Remove",
    "已移出": "Removed",
    "收藏的别人歌单不能调整顺序": "Playlists you saved from others can't be reordered",
    "加入": "Add",
    /*
     * 后端（server.js）的参数校验消息。
     *
     * 这些串会**原样进前端 toast 的副标题**（toast 对 e.message 做 esc 直出，
     * 不翻译），所以英文界面下必然是中文 —— 审查 M-8 记的就是这一条。
     * 治本方案是后端改成结构化 code + args、前端按 code 查词典（涉及三端）；
     * 这里按报告建议的低成本方案先把 20 条完整串补齐。
     *
     * ⚠️ 必须写**完整串**：T() 是整串匹配优先，再按 ' · ' 切段、再走片段，
     * 只写前缀或后缀匹配不上。
     */
    "artist_albums: id 必须是数字": "artist_albums: id must be a number",
    "artist_intro: id 必须是数字": "artist_intro: id must be a number",
    "artist_songs: id 必须是数字": "artist_songs: id must be a number",
    "artist_top_song: id 必须是数字": "artist_top_song: id must be a number",
    "playlist_create: 歌单名 不能为空": "playlist_create: playlist name cannot be empty",
    "playlist_create: 歌单名 最多 40 字": "playlist_create: playlist name is limited to 40 characters",
    "playlist_delete: id 必须是数字": "playlist_delete: id must be a number",
    "playlist_desc_update: id 必须是数字": "playlist_desc_update: id must be a number",
    "playlist_name_update: id 必须是数字": "playlist_name_update: id must be a number",
    "playlist_name_update: 歌单名 不能为空": "playlist_name_update: playlist name cannot be empty",
    "playlist_name_update: 歌单名 最多 40 字": "playlist_name_update: playlist name is limited to 40 characters",
    "playlist_order_update: 歌单 id 一次最多 1000 首": "playlist_order_update: at most 1000 playlist ids at a time",
    "playlist_order_update: 歌单 id 不能为空": "playlist_order_update: playlist ids cannot be empty",
    "playlist_order_update: 歌单 id 里有不合法的歌曲 id": "playlist_order_update: playlist ids contain an invalid song id",
    "playlist_privacy: id 必须是数字": "playlist_privacy: id must be a number",
    "playlist_tracks_op: id 必须是数字": "playlist_tracks_op: id must be a number",
    "playlist_tracks_op: 歌曲 id 一次最多 1000 首": "playlist_tracks_op: at most 1000 songs at a time",
    "playlist_tracks_op: 歌曲 id 不能为空": "playlist_tracks_op: song ids cannot be empty",
    "playlist_tracks_op: 歌曲 id 里有不合法的歌曲 id": "playlist_tracks_op: song ids contain an invalid song id",
    "simi_artist: id 必须是数字": "simi_artist: id must be a number",
    /*
     * 其余读接口 / 识别接口的参数校验消息（1.6.0 之前就有，但同样会进 toast）。
     * 与上面那一批同一个理由：toast 现在对 e.message 走 TT()，词典里没有
     * 就会在英文界面露出中文。
     */
    "comment_floor: threadId 不合法": "comment_floor: invalid threadId",
    "comment_floor: parentCommentId 必须是数字": "comment_floor: parentCommentId must be a number",
    "comment_floor: limit 必须是数字": "comment_floor: limit must be a number",
    "comment_floor: limit 超出范围 1-100": "comment_floor: limit must be between 1 and 100",
    "comment_reply: threadId 不合法": "comment_reply: invalid threadId",
    "comment_reply: commentId 必须是数字": "comment_reply: commentId must be a number",
    "comment_reply: 内容不能为空": "comment_reply: content cannot be empty",
    "comment_reply: 最多 140 字": "comment_reply: limited to 140 characters",
    "comment_like: threadId 不合法": "comment_like: invalid threadId",
    "comment_like: commentId 必须是数字": "comment_like: commentId must be a number",
    "comment_like: like 只能是 true / false": "comment_like: like must be true or false",
    "song_detail: ids 必须是数字逗号串": "song_detail: ids must be a comma-separated list of numbers",
    "song_detail: ids 不能为空": "song_detail: ids cannot be empty",
    "album_detail: id 必须是数字": "album_detail: id must be a number",
    "artist_detail: id 必须是数字": "artist_detail: id must be a number",
    "comment_add: id 必须是数字": "comment_add: id must be a number",
    "comment_add: 内容不能为空": "comment_add: content cannot be empty",
    "comment_add: 最多 140 字": "comment_add: limited to 140 characters",
    "comments: id 必须是数字": "comments: id must be a number",
    "audio_match: rawdata 缺失或过大": "audio_match: rawdata is missing or too large",
    "audio_match: rawdata 不是合法 base64": "audio_match: rawdata is not valid base64",
    "audio_match: duration 必须是 6 秒（指纹固定取样长度）": "audio_match: duration must be 6 seconds (fixed fingerprint window)",
    "audio_match: sessionId 非法": "audio_match: invalid sessionId",
    "操作失败，请稍后重试": "Something went wrong, try again later",
    "歌单名不能为空": "Playlist name cannot be empty",
    "歌曲列表不能为空": "Song list cannot be empty",
    "歌单列表不能为空": "Playlist list cannot be empty",
  });
})(window);
