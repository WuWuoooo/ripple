/* ============================================================
   状态 / 本地库 / 设置持久化
   ============================================================ */
(function (g) {
  const KEY = 'ripple.state.v1';
  /*
   * L-16：播放进度单独存一个小键。
   * 以前每 4 秒把整个 state（history 200 条 + onlineCache 60 条）JSON.stringify
   * 再同步写 localStorage —— 主线程卡顿与耗电的固定来源，而且这些数据 99% 没有变化。
   * 现在进度只写这一个小对象，整份 state 只在真正改设置/曲库时才整体落盘。
   */
  const KEY_PROGRESS = 'ripple.progress.v1';
  const DB_NAME = 'ripple-db';
  const DB_STORE = 'files';

  const DEFAULTS = {
    /*
     * 界面语言（1.3.5）。
     * 以语言 code 存，不存显示名 —— 以后加日语只要注册 'ja'，
     * 这里的白名单跟着加一项即可，不用改存档里的历史值。
     */
    lang: 'zh',
    theme: 'auto',       // 默认跟随系统深浅色
    dynamicColor: true,
    /*
     * 玻璃强度（1.3.5 起语义变了）。
     *
     * 旧版是「backdrop blur 的像素值」，范围 0~40、默认 26 —— 26px 模糊
     * 早已不是「通透的玻璃」，隔着它基本看不到底下的东西，和这软件
     * 主打的其他观感也不一致。用户实测 2px 的效果最好，4px 以上就
     * 看不见玻璃下面的内容了，所以要的是**字面的小数值**，不是缩放。
     *
     * 现在：范围 0~4（px），默认 2，步长 0.1 —— 比原来的 step=2 细 20 倍。
     * 迁移见 migrateSettings 的 fromVersion < 6 段。
     */
    glassBlur: 2,
    animSpeed: 1,
    compactList: false,
    quality: 'exhigh',
    eq: 'off',
    eqCustom: [0, 0, 0, 0, 0],   // 自定义均衡器的 5 段增益（dB）
    fade: 0.4,
    gapless: true,
    normalize: false,
    speed: 1,
    showLyric: true,
    /*
     * 软件内通知：控制顶部弹出的 toast（不是系统通知栏）。
     * 默认**开启** —— 2026-11-22 按用户要求设为默认打开。
     * （原注释说「顶部通知会盖住内容，默认关闭」，但实际用下来
     * 切歌/收藏/网络失败这些即时反馈没有提示反而不确定操作有没有生效。）
     * 注：底部的操作确认（如"再按一次退出"）不受这个开关影响。
     */
    inAppToast: true,
    showTrans: true,
    lyricSize: 11,
    lyricOffset: 0,
    mediaSession: true,
    notifyQuiet: true,
    apiBase: '',
    syncLikes: true,
    volume: 0.85,
    shuffle: false,
    repeat: 'all',
    playMode: 'list',
    lastIndex: 0,
    lastTrackId: '',
    lastPosition: 0,
    lastQueue: [],
    /*
     * 队列的**曲目快照**（1.5.2）。
     *
     * 为什么需要它：lastQueue 里只有 id，重启后靠 findTrack() 一个个找回来。
     * 而在线曲目只有「真的播过」才会进 onlineCache（上限 60），
     * 于是「播一首就退出」时，那个 30 首的在线歌单重启后只能还原出 1 首 ——
     * 这就是用户报的「退出重进时上次播放的歌单会消失，只剩一首歌」。
     *
     * 快照只存展示与重播必需的字段，**但别拿「约 120 字节/首、200 首约 24KB」
     * 这个旧估值当依据** —— 那是审查 1.5.2 的 S-4 揪出来的假数字，实测差了
     * 一倍以上。本机 2026-12-09 用真实字段值与真实封面 URL 造 200 首量过
     * （脚本：按 netease.js 的 mapSong 产物形态 + cover(picUrl, 500) 的
     * `?param=500y500` 产物，再走 app.js 的 queueSnap 挑字段）：
     *
     *   · 典型（中文歌名 / 多艺人 / 真实 86 字节封面）：54600 字节 ≈ 53.3 KiB，273 字节/首
     *   · 最短（单艺人 / 空专辑）：                      51300 字节 ≈ 50.1 KiB，257 字节/首
     *   · 最长（超长中文歌名）：                          64152 字节 ≈ 62.6 KiB，321 字节/首
     *
     * 也就是说量级是 **50~63 KiB**，不是 24KB。旧注释离真实值差了一倍多，
     * 原因是当时按「短名字 + 占位封面」估的：把 cover 当 `https://x/y.jpg`
     * 这种十几字节的串量出来约 37KB，而真实产物是 86 字节的
     * `https://pN.music.126.net/<24 位 hash>/<18 位 id>.jpg?param=500y500`，
     * 单这一项就占掉单条的 1/3。中文按 UTF-8 3 字节/字也比按 ASCII 估的大。
     *
     * 结论仍然成立（对 localStorage 的 5MB 配额来说 60KB 可接受），但
     * 「可接受」的余量比旧注释说的小 2 倍多，写清楚实测值是为了让下一个人
     * 加字段时算得准：QUEUE_SNAP_KEYS 里每多一个 20 字节的字段，200 首就是 +4KB。
     * 超过 200 首的部分本来也不会被保存（写入侧 saveProgress 与读取侧
     * coerceSnaps 都封在 200）。
     * 恢复时**快照优先**，快照里没有的才退回 findTrack()。
     */
    lastQueueTracks: [],
    /* ---------- 状态栏歌词 ---------- */
    sbLyric: false,           // 开关
    sbLocked: true,           // 锁定：不可拖动、不可改
    sbColor: '#FFFFFF',       // 颜色
    sbSize: 12,               // 字号 sp
    sbAlpha: 0.92,            // 不透明度
    sbX: -1,                  // 位置（px，-1 = 默认）
    sbY: -1,
    sbBold: true,
    sbShadow: true,
    sbFill: true,             // 跟随播放进度填充（1.3.3 起默认开：卡拉OK染色是本版主功能）
    /*
     * 用户是否明确动过 sbFill 这个开关（E-06）。
     *
     * 存在的唯一意义就是让 v1→v2 迁移能区分「从没碰过」和「主动关掉」：
     * 后者绝不能被升级逻辑重新打开。由设置项的开关回调写入。
     */
    sbFillUserSet: false,
    /*
     * 填充色默认用**强调紫**而不是原来的浅青 #7DE3D0。
     *
     * 原因：文字默认色是纯白 #FFFFFF，而浅青和白色都是高明度色，
     * 在深色状态栏上「已唱/未唱」两部分亮度几乎一样 ——
     * 用户反馈「打开填充就只是边缘发亮，没有填充效果」，根子就在这。
     * 换成和白色有明显色相差的紫，且明度低于白色，填充边界一眼可见。
     * （这两个值都取自主题的 --accent，和整体观感同族。）
     */
    sbFillColor: '#b3a2ff',   // 填充色：已播放部分的颜色
    /*
     * 状态栏歌词的两个「深色模式自动反色」开关。
     *
     * ⚠️ 默认**关闭**（与 karaokeInvert 的默认值不同，这是有意的）。
     *
     * 曾经一度默认开，结果是一个严重的回归：状态栏浮层盖在**系统状态栏**
     * 上，背景是用户的壁纸，**跟 App 的深/浅色主题毫无关系**。
     * 而用户的壁纸九成是深色 —— 默认反色就把白字变成纯黑
     *（实测日志 `overlay apply color=#000000`），暗橄榄色填充，
     * 在深色背景上完全看不见，用户报的「填充只有边缘发亮/完全没有填充」
     * 就是这个原因。
     *
     * 所以这里保持关闭：浮层颜色该由用户对着自己的壁纸调，
     * 不该被 App 主题的深浅联动。想要联动的用户可以自己打开。
     */
    sbInvert: false,
    sbFillInvert: false,
    /* ---------- 卡拉OK逐句染色（三端通用，与上面的状态栏浮层无关） ----------
     * 和 sbFill 的区别：
     *   sbFill     只管「状态栏浮层那一条」的文字填充，只在 APK 有意义；
     *   karaokeLyric 管四个歌词表面：状态栏浮层、展开的整篇、收起的三行、
     *               桌面端的独立歌词窗。桌面端和浏览器里只有它能生效。
     * 默认开 —— 它本来就是「歌词跟着播放进度染色」这个需求的正面实现，
     * 而不是可选装饰；给开关只是为了照顾「不喜欢花哨效果」的用户和省电模式。
     */
    karaokeLyric: true,
    karaokeDone: true,        // 已唱完的行是否做静态标记（关掉只留当前句染色）
    /*
     * 「歌词模糊」（1.3.5）：非当前句按距离逐级加深的高斯模糊。
     *
     * 默认**开启**。它只在「高画质」下真正生效（见 lyricBlurActive()）——
     * 低配机上每帧对几十行文字做 filter:blur 是实打实的开销，
     * 而且低配模式本来就是「关掉一切不必要的合成层」。
     *
     * 为什么不把「高画质」本身当开关用、还要多一个设置：
     *   高画质是性能档位，用户可能是为了让玻璃通透才选的，
     *   不代表他一定想要歌词变模糊。两件事分开，各自可关。
     */
    lyricBlur: true,
    /*
     * 染色的「已播放」色。空串 = 用主题默认色（深色 #b3a2ff / 浅色 #5833ff）。
     *
     * 为什么默认空串而不是写死一个十六进制：
     *   主题有两套，同一个颜色在两套背景上的可读性完全不同
     *   （实测 #b3a2ff 在浅色底只有 1.91:1，必须压暗成 #5833ff 才有 5.45:1）。
     *   写死就必然有一套主题是错的。空串让 CSS 的 --karaoke-played 接管，
     *   用户主动选了颜色才覆盖。
     */
    karaokeColor: '',
    /*
     * 「跟随主题反色」：开启时，用户选的染色色在深浅两个主题下**互为反色**。
     *
     * 为什么需要：用户选了一个颜色（比如浅色主题下的黑 #000000），
     * 切到深色主题后，同一个黑色在深底上完全看不见。
     * 开着这个开关，深色主题会自动用它的反色（#FFFFFF），
     * 一个颜色选择就能在两套主题下都可用。
     * 默认**开**（用户要求）—— 大多数人只在一种主题下挑颜色，
     * 切到另一套主题后颜色失效是很常见的困惑，反色能自动兜住。
     * 不喜欢的人可以在取色器里关掉（关掉后两套主题都用同一个颜色）。
     */
    karaokeInvert: true,

    /*
     * 首页 hero 的两张「多出来的」卡片（1.6.0）。
     *
     * hero 现在是一个可拖动的卡片轮播，第一张永远是原有的「漫游推荐」，
     * 后两张分别来自网易云首页的「专属你的放松精选」与「雷达歌单」。
     * 这两张**默认开启**，但不一定人人想要 —— 它们的内容是官方推的，
     * 与 Ripple 自己的漫游口味可能不一致，所以在设置里给两个开关。
     *
     * 为什么是两个独立开关而不是一个总开关：
     * 放松精选是**歌曲**、雷达是**歌单**，两者的用法完全不同
     *（一个直接播、一个点进去挑），关掉其中一个是很自然的取舍。
     * 关掉后卡片直接从轮播里移除（不是隐藏），圆点数量跟着变。
     */
    heroRelaxCard: true,
    heroRadarCard: true,

    sleepMin: 0,          // 睡眠定时（分钟）；以前 DEFAULTS 里根本没有这一项
    sleepUntil: 0,        // 睡眠定时的绝对结束时刻，重启后据此恢复
  };

  /* ---------------- 设置项的坏值收敛 ----------------
   *
   * localStorage 里的 settings 是纯字符串，任何字段都可能被写坏：
   * 手工改、老版本遗留、写一半的配额错误、或者别的脚本污染。
   * 以前这里是 Object.assign({}, DEFAULTS, saved.settings) —— 坏值**原样**
   * 进入运行时，然后以各种难以定位的方式表现出来：
   *   theme: 42        → 掉进 else 分支当深色
   *   lyricSize:'abc'  → 生成 "abcpx"，浏览器直接丢弃，字号"调了没反应"
   *   glassBlur: null  → "nullpx" 同样被丢弃
   * 用户没有任何提示，只能逐项重设，而且完全不知道发生了什么。
   *
   * 这里按 DEFAULTS 的类型逐项校验，坏值回落默认。
   * 数值项额外钳到合理区间，避免 "glassBlur: 999999" 这类也不会崩、
   * 但会让每帧模糊计算爆炸的写入。
   */
  const NUM_RANGE = {
    glassBlur: [0, 4],
    animSpeed: [0.4, 2.5],
    fade: [0, 5],
    speed: [0.5, 2],
    lyricSize: [11, 19],
    lyricOffset: [-10, 10],
    volume: [0, 1],
    shuffle: [0, 1],          // 实际是 bool，见下
    sleepMin: [0, 24 * 60],
    sleepUntil: [0, Number.MAX_SAFE_INTEGER],
    sbSize: [8, 30],
    sbAlpha: [0, 1],
    sbX: [-100000, 100000],
    sbY: [-100000, 100000],
    lastIndex: [0, 100000],
    lastPosition: [0, 1e9],
  };
  // 白名单枚举：不在这几个值里的直接回落默认
  const ENUMS = {
    /*
     * 语言白名单（1.3.5）。
     * 只列「内置有词典」的语言；以后加语言时这里是第二处（第一处是
     * app/js/lang/<code>.js 的 register 调用），忘改这里的话用户选完
     * 重启会静默回落中文，而且看不出原因。
     */
    lang: ['zh', 'en'],
    theme: ['auto', 'dark', 'light'],
    /*
     * quality 以 netease.js 的 LEVELS 为准：5 档（standard/higher/exhigh/lossless/hires）。
     * 以前白名单只有 4 档、漏了 hires —— 这是「eq 三处名单统一」整改的姊妹漏网：
     * 播放设置面板能选到 Hi-Res 并落盘，但 coerceSettings 不认这个值，
     * 重启后静默回落 exhigh。表现为「Hi-Res 只在当次会话有效」。
     */
    quality: ['standard', 'higher', 'exhigh', 'lossless', 'hires'],
    /*
     * eq 以 player.js 的 EQ_PRESETS 与均衡器面板的按钮为准。
     * 以前这里是 off/pop/rock/jazz/classical/vocal/custom —— 和实现、UI 三份名单
     * 各不相同：用户选「低频(bass)」「夜间(night)」存盘时白名单不认，重启回落 off，
     * 表现为「预设重启后失效」；反过来 jazz/classical 在白名单里，但
     * EQ_PRESETS 没有对应曲线，选中只会被当成 off 静音，两套都是坏的。
     * custom 保留：它不是预设，走 eqCustom 那一支。
     */
    eq: ['off', 'pop', 'rock', 'vocal', 'bass', 'night', 'custom'],
    repeat: ['off', 'one', 'all'],
    /*
     * playMode 以 app.js 的 MODES 为准：6 档 list/one/seq/rand/heart/roam。
     * 以前白名单只有 list/shuffle/heart/roam 四档，与 MODES 相差 one/seq/rand ——
     * 选「单曲循环 / 顺序播放 / 随机播放」时落盘的值不在白名单里，重启后被
     * 静默回落 list；而派生出来的 shuffle/repeat 各自都在白名单内被保留下来，
     * 于是界面显示「列表循环」、行为却还是单曲循环/随机（播放行为由
     * player.js 的 shuffle/repeat 决定）。白名单与 UI 名单必须同步维护。
     */
    playMode: ['list', 'one', 'seq', 'rand', 'heart', 'roam'],
  };
  /*
   * 已废弃的枚举值 → 现行值（按设置项分组）。
   *
   * jazz/classical 在早期实现里被写进过 eq 白名单，选过它们的用户设置就留在
   * localStorage 里。白名单收紧后如果不迁移，这些值会直接回落 off ——
   * 等于用户设置被静默清空。这两个曲线当时也没有真实实现（EQ_PRESETS 里
   * 根本没有对应频段），最近似的其实是「关闭」，所以统一映射到 off，
   * 并在设置加载时留一行日志，让愿意查日志的人知道自己的旧值被改过。
   */
  const MIGRATE = {
    eq: { jazz: 'off', classical: 'off' },
  };

  /*
   * 设置结构版本。
   *
   * 用途：DEFAULTS 里某一项的默认值改了之后，**老用户不会自动获得新默认值** ——
   * 他们的 localStorage 里存着旧值，coerceSettings 只是把旧值原样读回来。
   * 这对「新增功能」类改动是致命的：1.3.3 把 sbFill（状态栏歌词跟随进度填充）
   * 的默认值从 false 改成 true，结果只有全新安装的用户看得到填充动画，
   * 而所有老用户升级后**依然没有** —— 用户反馈的「状态栏歌词没有播放填充动画」
   * 正是这个原因，不是代码没生效。
   *
   * 这里记一个版本号，加载时若低于当前版本就执行一次「补默认值」迁移，
   * 然后写回新版本号，保证只迁一次、且用户之后手动关掉也不会被重置。
   */
  const SCHEMA_VERSION = 6;

  function migrateSettings(out, saved, fromVersion) {
    /*
     * v1 → v2（1.3.3）：把 sbFill 补成 true。
     *
     * 只在「用户从没碰过这个开关」时迁移才有意义，但我们无法区分
     * 「没碰过」和「主动关掉了」—— 所以用保守策略：只在版本升级的这一次
     * 把它打开，之后用户关了就不会再被改回来（版本号已经记成 2 了）。
     * 优先照顾「升级后能看到新功能」，代价是极少数主动关过它的人要再关一次。
     */
    if (fromVersion < 2) {
      /*
       * E-06（审查报告，1.3.4）：不能再无条件重开。
       *
       * 以前只要 sbFill 是 false 或 undefined 就改成 true ——
       * 1.3.2 里主动关掉填充的用户升级后会被偷偷打开
       *（「我明明关了，怎么又开了」），而且注释自己也承认分不清两种情况。
       *
       * 现在的判据：看存档里有没有 sbFillUserSet 标记。
       *   · 有标记 → 用户明确动过这个开关，绝对尊重，不迁移；
       *   · 无标记 → 老存档（还没这个字段），视为没碰过，升级时开一次。
       *
       * 标记由 UI 层的开关 handler 写入（见 markSbFillUserSet），
       * 所以新版本用户只要点过一次开关，之后任何迁移都不会再动它。
       */
      if (saved.sbFillUserSet !== true && saved.sbFill !== false) {
        out.sbFill = true;
      }
    }
    /*
     * v2 → v3（1.3.3 第二轮）：把状态栏填充色从旧的浅青 #7DE3D0
     * 升级成和文字有明确色差的 #b3a2ff。
     *
     * 为什么要迁移而不是只改默认值：老用户的 localStorage 里存着
     * #7DE3D0。而这个颜色和默认白色文字都属高明度，
     * 在深色状态栏上「已唱/未唱」几乎看不出区别 ——
     * 这正是用户反馈「打开跟随进度填充只是边缘发亮」的根因。
     * 只改 DEFAULTS 对他们无效（同一个坑 1.3.3 已经踩过一次了）。
     *
     * 只改「恰好等于旧默认值」的情况：用户自己调过的颜色要尊重，
     * 不能因为升级就把人家的选择冲掉。
     */
    if (fromVersion < 3) {
      const c = String(out.sbFillColor || '').toUpperCase();
      if (!c || c === '#7DE3D0') {
        out.sbFillColor = DEFAULTS.sbFillColor;
      }
    }
    /*
     * v3 → v4（1.3.3 第三轮）：把状态栏浮层的反色开关关掉。
     *
     * 这两个字段是 v3 才加的、且当时默认值写成了 true —— 那是一次严重回归：
     * 浮层盖在系统状态栏上，背景是用户壁纸（九成深色），
     * 默认反色会把白字变成纯黑、把紫色填充变成暗橄榄色，
     * 在深色壁纸上完全看不见。用户报的「状态栏歌词没有填充」就是它。
     *
     * v3 的用户（包括刚装上试的那些）localStorage 里已经存了 true，
     * 只改 DEFAULTS 对他们无效 —— 所以必须有这条迁移。（同一个坑已踩过三次了。）
     *
     * 只改「确实是 v3 遗留下来的 true」；v4 起用户可以自己再打开。
     */
    if (fromVersion < 4) {
      out.sbInvert = false;
      out.sbFillInvert = false;
      /*
       * 还有一个连带污染：反色开着的时候，用户可能在设置面板里
       * 「看到」了黑色/暗橄榄色，然后**把它当成自己的选择存了下来**。
       * 这时 sbColor 已经是 #000000，光把开关关掉还是黑的。
       * 所以只在「颜色恰好是从白/紫反色而来的那两个值」时还原，
       * 用户真正手选的其他颜色不动。
       */
      const sc = String(out.sbColor || '').toUpperCase();
      const sf = String(out.sbFillColor || '').toUpperCase();
      if (!sc || sc === '#000000') {
        // #000000 只可能是 #FFFFFF 被反色后的结果（深色壁纸上没人会主动选纯黑文字）
        out.sbColor = DEFAULTS.sbColor;
      }
      /*
       * 填充色要还原两种值：
       *   #4C5D00 —— #b3a2ff 被反色后的结果（v3 迁移已知）
       *   #000000 —— 见 v4 → v5 迁移（那条专门处理，因为 v4 用户不会再跑到这里）
       */
      if (sf === '#4C5D00' || sf === '#000000') {
        out.sbFillColor = DEFAULTS.sbFillColor;
      }
    }
    /*
     * v4 → v5（1.3.3 第四轮）：把被存成纯黑的**填充色**还原。
     *
     * 为什么必须单独加一条，不能并进上面的 v3→v4：
     *   用户装上一版（schema=4）时已经跑过 v3→v4 了，存档里现在是 4。
     *   只要不动 SCHEMA_VERSION，`fromVersion < 4` 永远为 false ——
     *   **改迁移逻辑对老用户完全无效**。这个坑在 1.3.3 里已经是第四次了
     *   （改 DEFAULTS / 改迁移 / 改 coerce 各有一次栽在这上面）。
     *
     * 病因（2026-11-24 真机日志）：
     *   `timing diag: … color=#FFFBFB fillColor=#000000`
     *   文字是白的、填充是纯黑 —— 在深色壁纸上「已唱」和「未唱」
     *   亮度完全一样，用户看到的还是「没有填充」。
     *
     * 纯黑的来源有两个，都发生在上一版：
     *   ① 反色开关开着时 sbFillColor 被算成 #4C5D00，用户对着那个面板
     *      在取色器里确认了一次，落盘成反色后的值；
     *   ② HSV 取色器的明度滑块误触到最上边缘（V=0），直接存下 #000000。
     *
     * 只认「恰好是纯黑」这一种：正常人给状态栏填充调色不会主动选纯黑
     *（那等于让填充完全不可见），所以可以放心还原。
     * 用户真正手选的其他颜色一律不动。
     */
    if (fromVersion < 5) {
      const sf5 = String(out.sbFillColor || '').toUpperCase();
      if (sf5 === '#000000' || !sf5) {
        out.sbFillColor = DEFAULTS.sbFillColor;
      }
    }
    /*
     * v5 → v6（1.3.5）：玻璃强度从「0~40px、默认 26」改成「0~4px、默认 2」。
     *
     * 为什么必须在迁移里做，而不是光改 DEFAULTS：
     *   老存档里存的是旧值域的数（绝大多数人是没动过的 26）。
     *   如果只改 DEFAULTS，老用户升级后 glassBlur 还是 26，
     *   而 coerceSettings 的 NUM_RANGE 已经把上限收到 4 ——
     *   于是 26 被**静默钳成 4**，用户看到的是「玻璃突然变成最厚的一档」，
     *   和他自己的选择毫无关系，而且看起来像 bug。这正是 SCHEMA 段开头
     *   说的那类「改默认值对老用户完全无效」的坑的镜像版本。
     *
     * 映射方式：按比例 ÷10。
     *   旧值域 0..40、新值域 0..4，正好十倍关系，所以 ÷10 能保住
     *   「他在那个滑块上的相对位置」—— 原来调到 8（很薄）的人得到 0.8，
     *   调到 40（最厚）的人得到 4。旧步长是 2，÷10 后正好落在 0.2，
     *   仍然对齐新步长 0.1，不会出现 1.7999999 这种脏值。
     *
     * 注意取的是 **saved 里的原值**，不是 out.glassBlur ——
     * coerceSettings 是先钳范围再调 migrateSettings，
     * 此时 out.glassBlur 已经被 26 钳成 4 了，原始信息只剩 saved 里有。
     *
     * 为什么不加「>4 才换」这种条件：
     *   旧值域里 4 表示「很薄」，新值域里 4 表示「最厚」，同名不同义。
     *   拿阈值去猜哪个值属于哪个值域，必然有一批用户被换算错方向。
     *   fromVersion < 6 已经保证这里拿到的**一定是旧值域的数**，
     *   所以在整个旧值域上做同一个换算，才是唯一不会错的做法。
     */
    if (fromVersion < 6) {
      /*
       * ⚠️ 这里不能直接 Number(saved.glassBlur)：`typeof null === 'object'`
       * 而 `Number(null) === 0` —— 存档里那个坏值 null 会被换算成 0，
       * 也就是「玻璃效果被彻底关掉」，而 coerceSettings 的数值分支
       * 明明会把它当成无效值回落默认。两套口径不一致就是这个 bug 的来源。
       * 所以先把 null / undefined / 空串统一成「没设过」。
       */
      const rawSaved = saved ? saved.glassBlur : undefined;
      const rawG = (rawSaved === null || rawSaved === undefined || rawSaved === '')
        ? NaN : Number(rawSaved);
      /*
       * 旧默认值是 26，而绝大多数用户从没动过这个滑块 ——
       * 如果一律 ÷10，他们会得到 2.6，而全新安装的用户是 2.0：
       * 同一批「没改过设置」的人却看到两档不同的玻璃，很难解释。
       * 所以「恰好是旧默认值」这一种直接落到新默认值，其余按比例换算。
       */
      if (rawG === 26) out.glassBlur = DEFAULTS.glassBlur;
      else out.glassBlur = Number.isFinite(rawG)
        ? Math.round(rawG) / 10
        : DEFAULTS.glassBlur;
    }
    return out;
  }

  /*
   * 队列曲目快照（lastQueueTracks）的**统一**收敛函数（审查 1.5.2 的 S-7）。
   *
   * 为什么必须抽出来：快照有两条**同时存在**的读取路径，读的是同一种数据 ——
   *   ① load() 读整份存档 KEY 的 settings.lastQueueTracks，它会经过
   *      coerceSettings 的数组分支；
   *   ② load() 读进度小键 KEY_PROGRESS 的 lastQueueTracks，它**绕过**
   *      coerceSettings，在 load() 里自己写了一段 filter。
   *
   * 以前这两处各写一遍判据，注释里自己都写着「加一个字段就要改两处」。
   * 这不是笔误而是设计缺陷：两处一旦漂移，症状极其刁钻 ——
   * 小键读得进、整份读不进（或反过来），只在上游某次写入时机不同才复现。
   * 1.5.2 第五轮那个「快照被静默清空、在线歌单重启后只剩一首」的 bug
   * 就出在这类「两处各说各话」上（当时是 coerceSettings 一支把对象全滤了）。
   *
   * 现在两条路径都调这里，**单一来源**。改一处就是改两条，不存在漏改的可能。
   *
   * 判据（只许加强，不许削弱）：
   *   · 必须是**对象**且非 null、非数组 —— null 会让 x.id 抛 TypeError，
   *     数组的 id 是 undefined 会被下面的 id 判据滤掉，但显式挡掉更省事；
   *   · id 必须是**非空字符串** —— 恢复端 tracksFromIds 要拿 id 去 findTrack()，
   *     数字 id 或空 id 会造出一行空白曲目，点了还播不了。
   *     空串这一条是 1.5.3 收严的：`typeof '' === 'string'` 为真，旧判据会放它过去，
   *     队列里就多一行「有卡片、没歌名、点不动」的空行，而且看不出是哪来的。
   *     写入侧 queueSnap 第一句就是 `if (!t || !t.id) continue`，空 id 从来不会
   *     被写进快照 —— 所以这条判据收严不会丢任何合法数据。
   *   · 封顶 200，与写入侧 saveProgress 的 slice(0,200) 对称（S-6）。
   *     读侧不封顶 = 存档里塞了多少就读多少：实测 2 万条快照的坏存档
   *     JSON 有 5.8MB，冷启动时整份 parse + 逐条 filter 会直接卡住主线程。
   *     正常写入永远不超过 200，所以这条上限碰不到任何合法数据。
   */
  function coerceSnaps(v) {
    if (!Array.isArray(v)) return [];
    return v
      .filter((x) => x && typeof x === 'object' && !Array.isArray(x)
        && typeof x.id === 'string' && x.id !== '')
      .slice(0, 200);
  }

  /**
   * @param {object} saved 存档里的 settings 对象
   * @param {object} [root] 整个存档（用来读 schema 这类**不属于 settings** 的元数据）
   *
   * 为什么要把 root 单独传进来：schema 写在存档最外层（{schema, settings, ...}），
   * 而这里拿到的是 saved.settings —— 第一版写成 `saved.schema`，
   * 永远读到 undefined，于是 fromVersion 恒为 1，迁移**每次启动都跑一遍**，
   * 用户手动关掉的 sbFill 一重启又被打开。这个 bug 被 store-migrate.test.js 抓到。
   */
  function coerceSettings(saved, root) {
    const out = Object.assign({}, DEFAULTS);
    if (!saved || typeof saved !== 'object') return out;
    Object.keys(DEFAULTS).forEach((k) => {
      const def = DEFAULTS[k];
      const v = saved[k];
      if (v === undefined) return;
      /* 布尔项：只接受真正的布尔，其余按"宁可关掉"处理
         （开着一个用户不认识的开关，比关掉更难排查） */
      if (typeof def === 'boolean') { if (typeof v === 'boolean') out[k] = v; return; }
      /* 数组项（eqCustom / lastQueue / lastQueueTracks）：必须是数组，否则回落默认 */
      if (Array.isArray(def)) {
        if (Array.isArray(v)) {
          if (def.length && k === 'eqCustom') {
            /*
             * eqCustom 必须补齐到 5 段：老版本/手工改过的数据可能只有 2~3 个元素，
             * 而 player.js 的 setEQBands 是按 5 个滤波器索引取值的，越界就是
             * undefined → 那几段静默按 0dB 下发。界面上的自定义曲线是「补齐后」
             * 的样子，实际下发却不是 —— 用户调了没反应，还找不到原因。
             * 只截长不补短就是漏了这一半。
             */
            const out5 = v.slice(0, def.length).map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0));
            while (out5.length < def.length) out5.push(0);
            out[k] = out5;
          } else if (k === 'lastQueueTracks') {
            /*
             * ===== 1.5.2 第五轮：快照是**对象**数组，不能按字符串过滤 =====
             *
             * 这里原来是共用的 `v.filter((x) => typeof x === 'string')`，
             * 而 lastQueueTracks 的每一项是 `{id, source, neId, title, ...}`
             * —— 一个对象，永远不等于 'string'。于是**每一项都被滤掉**，
             * 整个快照变成空数组。
             *
             * 这个 bug 让 1.5.2 上一轮「退出重进歌单不再消失」的修复
             * **实际上没有生效**：写进去是好的（rememberProgress 里 snap
             * 是对象数组，落盘正常），读回来变成 []，restoreLast() 拿到的
             * lastQueueTracks 恒为空，只能退回 findTrack(id) 那套老逻辑 ——
             * 而在线曲目只有播过才进 onlineCache，「播一首就退出」时
             * 29 首全部还原失败，队列塌成 1 首。
             *
             * 这正是用户这一轮报的第 4 条「心动模式退出重进歌单变成新的」：
             * 心动队列是 applyHeartMode 现生成的，队列里绝大多数是没播过的
             * 在线曲目 → 快照被清空 → 重启后只能靠 findTrack 找回正在播的
             * 那一首 → 队列塌成 1 首 → 而 playMode 还记着 'heart'，
             * 切歌时 needmore 一触发，又拉一批新的心动歌进来。
             * 用户看到的不是「上次那个歌单」，就是一个「新歌单」。
             *
             * 过滤规则改成「必须是带字符串 id 的对象」，与 load() 里
             * KEY_PROGRESS 那一路（`typeof x.id === 'string'`）同一判据 ——
             * 两条读取路径必须用同一套规则，否则会变成「小键读得进、
             * 整份读不进」这种只在特定时机复现的鬼问题。
             *
             * ===== 1.5.2 审查的 S-7：上一段说的「同一套规则」当时是**手抄**的 =====
             *
             * 上面那段注释已经把「两条路径必须一致」写成了要求，但实现是
             * 在 coerceSettings 和 load() 里各写了一遍同样的 filter ——
             * 要求靠人力维持，下一轮加字段必然漏一边。
             * 现在两处都调 coerceSnaps()（见本文件上方），判据只有一份。
             * 这里不再内联 filter：内联就等于又开了一条会漂移的分支。
             *
             * S-6 也一并在这里修掉：写入侧 saveProgress 有 slice(0,200)，
             * 读取侧原来没有 —— 存档里塞了多少条就读多少条回来。
             * 上限也挪进 coerceSnaps，读侧不再自己管。
             */
            out[k] = coerceSnaps(v);
          } else {
            /*
             * 其余字符串数组（现在只有 lastQueue：一串 id）。
             *
             * S-6 的同一个边界：写入侧 saveProgress 对 lastQueue 有
             * slice(0, 200)，读取侧也必须封顶，否则「写侧封 200、读侧不封」
             * 这种不对称会让一份被外部污染的存档把几万条 id 整个读进内存
             * （随后 restoreLast 的 tracksFromIds 还要逐条 findTrack，
             * 冷启动直接卡住）。上限与写侧、与 coerceSnaps 一致。
             */
            out[k] = v.filter((x) => typeof x === 'string').slice(0, 200);
          }
          return;
        }
        return;
      }
      if (ENUMS[k]) {
        if (ENUMS[k].indexOf(v) >= 0) { out[k] = v; return; }
        /* 已废弃的旧值先翻译一次（jazz/classical → off），翻译后的值也要在白名单里 */
        const legacy = MIGRATE[k];
        const migrated = legacy && legacy[v];
        if (migrated && ENUMS[k].indexOf(migrated) >= 0) {
          out[k] = migrated;
          try {
            if (g.Log) g.Log.info('STORE', '设置 ' + k + ' 的旧值 ' + v + ' 已迁移为 ' + migrated);
          } catch (e) {}
        }
        return;
      }
      /* 字符串项（apiBase / lastTrackId / sbColor 等） */
      if (typeof def === 'string') { if (typeof v === 'string') out[k] = v; return; }
      /* 数值项 */
      if (typeof def === 'number') {
        /*
         * 注意 typeof null === 'object'，但 Number(null) === 0 —— 会被当成
         * 合法的 0 而把「玻璃强度」静默关掉。null/undefined/空串都按无效处理。
         */
        if (v === null || v === undefined || v === '') return;
        const n = Number(v);
        if (!Number.isFinite(n)) return;
        const r = NUM_RANGE[k];
        out[k] = r ? Math.max(r[0], Math.min(r[1], n)) : n;
      }
    });
    const fromVersion = Number(root && root.schema) || 1;
    return migrateSettings(out, saved, fromVersion);
  }

  const Store = {
    state: null,
    localTracks: [],
    _db: null,
    /** 合帧写盘的句柄（rAF id 或 setTimeout id） */
    _saveRaf: 0,
    /** 上面那个句柄是不是 rAF（决定隐藏时要不要 cancelAnimationFrame） */
    _saveRafIsRaf: false,

    /* ---------- 持久化 ---------- */
    load() {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { saved = {}; }
      /*
       * ===== 审查 1.5.2 的 S-1：JSON.parse('null') 不抛，返回的是 null =====
       *
       * 上面那句 try/catch 只挡「**解析失败**」这一种情况。而 `'null'`
       * 是**合法 JSON**，parse 成功、返回字面 null —— catch 根本不会进。
       * 紧接着 `saved.settings` 就是 `null.settings` → TypeError，
       * 而 app.js 的 boot() 里 `Store.load()` 没有 try/catch，
       * 于是整个启动链在这一行断掉：界面停在 index.html 的初始壳，
       * 白屏，连错误提示都没有（控制台外什么都看不到）。
       *
       * 触发面很窄但后果致命：正常 save() 永远写对象，只有
       * 手工改存档 / 外部脚本污染 / 极少数 WebView 写一半才出现字面 null。
       * 概率低不等于可以不管 —— 用户遇到就是「App 打不开了」，而且没有任何
       * 自救路径（清应用数据是唯一解，等于丢掉全部设置与历史）。
       *
       * 修法与下面进度小键的防护（`if (prog && typeof prog === 'object')`）
       * **同口径**：解析出来不是「真对象」就一律当空存档。
       * 注意三个反例都不能漏：
       *   · null        —— S-1 本体，`typeof null === 'object'` 会骗过类型判断；
       *   · 数组        —— typeof 也是 'object'，`[].settings` 是 undefined，
       *                    虽然不抛，但会让整份 state 全是默认值，语义上等于
       *                    「存档没了」却不留任何痕迹，不如归一成 {} 更好排查；
       *   · 字符串/数字 —— `'x'.settings` 是 undefined（不抛），同理归一。
       * 归一成 {} 之后所有字段都有兜底默认值，最坏结果只是「设置回默认」，
       * 比打不开 App 好得多。
       */
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
      // 进度小对象独立读取；老版本没有这个键就退回整份 state 里的值
      let prog = null;
      try { prog = JSON.parse(localStorage.getItem(KEY_PROGRESS) || 'null'); } catch (e) { prog = null; }
      /*
       * localStorage 可能被写坏（手工改、版本升级、配额写一半）。
       * 以前这里直接用 saved.history，一旦它变成非数组，
       * 后面 h.slice() / for..of 就会抛错 → boot 整个失败、界面白屏。
       * 这里逐项兜底成数组。
       */
      const arr = (v) => (Array.isArray(v) ? v : []);
      this.state = {
        settings: coerceSettings(saved.settings, saved),
        liked: arr(saved.liked).filter((x) => typeof x === 'string'),
        history: arr(saved.history).filter((x) => x && x.id),
        playedSec: Number(saved.playedSec) > 0 ? Number(saved.playedSec) : 0,
        imports: arr(saved.imports),
        onlineCache: arr(saved.onlineCache).filter((x) => x && x.id),
      };
      /*
       * 进度小键只管「只有进度才有」的三样：位置 / 队列 / 下标。
       *
       * ⚠️ lastTrackId **不在这里覆盖**（审查 1.3.8 的 H-5）。
       * 以前这里写着「进度小键优先（它比整份 state 更新）」并无条件覆盖
       * lastTrackId —— 这个前提只在两个键由同一次写入产生时成立，而实际：
       *   · Store.set('lastTrackId', X)（切歌时）走 rAF 合帧，写**整份** KEY，
       *     settings.lastTrackId 立刻是新值；
       *   · saveProgress()（只写 KEY_PROGRESS）有 12 秒节流，
       *     冷启动恢复期（App._restorePending）还完全不写。
       * 于是两者长期不一致：KEY 是新的、KEY_PROGRESS 是旧的 ——
       * 加载时旧的赢，用户「听着 B、重启回到 A」，lastPosition 也一起被
       * 拽回 A 的进度。lastTrackId 交给整份存档负责即可，那里是即时写的。
       */
      /*
       * `typeof prog === 'object'` 挡不住字面 null（typeof null === 'object'），
       * 但这里后面每次取字段都是 `Number(prog.x)` / `Array.isArray(prog.x)`，
       * 对 null 取属性会抛 —— 所以还是补一个 `!prog`。KEY_PROGRESS 的写入方
       * （saveProgress）永远写对象，字面 null 同样只可能来自外部污染，
       * 但这条路径的防护要与上面 S-1 同口径，不能一处严一处松。
       */
      if (prog && typeof prog === 'object' && !Array.isArray(prog)) {
        if (Number(prog.lastPosition) >= 0) this.state.settings.lastPosition = Number(prog.lastPosition);
        /*
         * S-6 同一处：读侧也要 slice(0, 200)，与写入侧 saveProgress 对称。
         * 「写侧封顶、读侧不封顶」= 被污染的存档要塞多少条就读多少条。
         */
        if (Array.isArray(prog.lastQueue)) {
          this.state.settings.lastQueue = prog.lastQueue
            .filter((x) => typeof x === 'string').slice(0, 200);
        }
        /*
         * 1.5.2：曲目快照也读回来。
         *
         * ===== 审查 1.5.2 的 S-7：判据已抽成 coerceSnaps()，别再内联 =====
         * 本段和下面对应的整份存档一支（coerceSettings → coerceSnaps）
         * 读的是同一种数据、必须用同一套判据。以前两处各写一遍 filter，
         * 这里的这句注释当时自己都写着「两层都写死严格规则的话，加一个字段
         * 就要改两处」—— 那就是 S-7 指出的设计缺陷：要求靠注释维持。
         * 现在两处都调 coerceSnaps()，判据与 200 上限都只有一份。
         *
         * 那条「不做字段校验太细的过滤，恢复端 tracksFromIds 会再核一次」
         * 的考虑仍然成立：coerceSnaps 只保证「是对象 + 有字符串 id」，
         * 不校验 title/cover 这类展示字段是否存在（缺了自然显示占位）。
         */
        if (Array.isArray(prog.lastQueueTracks)) {
          this.state.settings.lastQueueTracks = coerceSnaps(prog.lastQueueTracks);
        }
        if (Number(prog.queueIndex) >= 0) this.state.settings.queueIndex = Number(prog.queueIndex);
      }
      return this.state;
    },
    /**
     * 落盘。
     *
     * 审查 E-16：以前 catch 是**空的** —— QuotaExceededError 被静默吞掉，
     * 无日志、无提示、无重试，于是「内存里改了、磁盘没改」可以持续整个会话：
     * 用户只看到「设了又变回去」，而开发者从日志里找不到任何痕迹。
     * 这是「重启丢设置」这一类最难排查的问题。
     *
     * 现在：首次失败时记一条日志 + 弹一次 toast（用 _saveFailed 防刷屏，
     * 免得拖滑块时每秒几十条），并主动瘦身后重试一次 ——
     * history 200→100、onlineCache 60→30 通常就够腾出空间。
     */
    save() {
      const s = this.state;
      const payload = () => JSON.stringify({
        /*
         * schema 必须写进去：它是「DEFAULTS 改过默认值」这类迁移只跑一次的凭据。
         * 不写的话每次启动都 fromVersion=1 → 每次都把 sbFill 强制改回 true，
         * 用户手动关掉状态栏歌词填充后一重启又自己开了，而且永远关不掉。
         */
        schema: SCHEMA_VERSION,
        settings: s.settings, liked: s.liked, history: s.history.slice(0, 200),
        playedSec: s.playedSec, imports: s.imports, onlineCache: (s.onlineCache || []).slice(0, 60),
      });
      try {
        localStorage.setItem(KEY, payload());
        this._saveFailed = false;          /* 成功一次就复位，允许下次再报 */
        return true;
      } catch (e) {
        /* 第一次失败：先瘦身重试，多数情况这样就能救回来 */
        try {
          const slim = JSON.stringify({
            schema: SCHEMA_VERSION,
            settings: s.settings, liked: s.liked, history: s.history.slice(0, 100),
            playedSec: s.playedSec, imports: s.imports, onlineCache: (s.onlineCache || []).slice(0, 30),
          });
          localStorage.setItem(KEY, slim);
          if (!this._saveWarnedSlim) {
            this._saveWarnedSlim = true;
            try { g.Log && g.Log.add('STORE', '存储接近上限，已裁剪 history/onlineCache 后写入'); } catch (e2) {}
          }
          this._saveFailed = false;
          return true;
        } catch (e2) {
          if (!this._saveFailed) {
            this._saveFailed = true;
            try { g.Log && g.Log.err('STORE', e2, '设置写入失败（本机存储已满）'); } catch (e3) {}
            try {
              const A = g.RippleApp;
              if (A && typeof A.toast === 'function') {
                A.toast('设置无法保存', '本机存储已满，请在「我的」里清理已导入的音乐', 'warn');
              }
            } catch (e3) {}
          }
          return false;
        }
      }
    },
    /**
     * L-16：只写进度相关的 4 个字段（几十字节），不碰 history / onlineCache。
     * 每 12 秒调用一次，开销可以忽略。
     */
    saveProgress(prog) {
      try {
        localStorage.setItem(KEY_PROGRESS, JSON.stringify({
          lastTrackId: prog.lastTrackId || '',
          lastPosition: Number(prog.lastPosition) || 0,
          /*
           * 两个数组的上限（200）与**读取侧**必须成对：
           *   · lastQueue      —— load() 里 prog.lastQueue 一路也是 200；
           *   · lastQueueTracks —— 读侧走 coerceSnaps()，同样封 200。
           * 审查 1.5.2 的 S-6 就是这条不对称：写侧有 slice(0,200)、读侧没有，
           * 于是一份被污染的存档能塞几万条进来，冷启动整份读入并逐条
           * findTrack()，界面直接卡在启动画面。以后改这个上限，
           * 记得三处一起（这里两处 + coerceSnaps）。
           */
          lastQueue: Array.isArray(prog.lastQueue) ? prog.lastQueue.slice(0, 200) : [],
          /*
           * 1.5.2：连同曲目快照一起写。只写 id 的后果见 DEFAULTS 里
           * lastQueueTracks 那段说明 —— 在线歌单重启后只剩一首。
           * 每首只留展示与重播必需的字段，不存 lyric / src（直链会过期）。
           * 体积实测值（200 首约 50~63 KiB）见 DEFAULTS 里那段，别用旧估值。
           */
          lastQueueTracks: Array.isArray(prog.lastQueueTracks)
            ? prog.lastQueueTracks.slice(0, 200) : [],
          queueIndex: Number(prog.queueIndex) || 0,
        }));
        this._progFailed = false;
      } catch (e) {
        /*
         * E-16 同源问题：进度写盘以前也是空 catch。
         * 进度写不进去的直接后果是「重启后从 0 开始」，而日志里毫无痕迹。
         * 这里只记一次日志（不弹 toast —— 进度丢失不像设置丢失那样需要立刻打扰）。
         */
        if (!this._progFailed) {
          this._progFailed = true;
          try { g.Log && g.Log.err('STORE', e, '播放进度写入失败'); } catch (e2) {}
        }
      }
    },
    /**
     * 改一个设置项。
     *
     * 审查 3.2：以前每次调用都立刻 save() —— 而 save() 会把
     * settings + liked + history(200) + playedSec + imports + onlineCache(60)
     * **全量序列化**写 localStorage。设置面板里拖滑块是每帧触发一次 input 事件，
     * 于是拖动一次滑块 = 几百次全量写盘，主线程被 JSON.stringify 拖住，
     * 观感就是「拖起来发涩」。
     *
     * 现在合并到下一帧之后再写：同一帧内的多次 set 只落盘一次。
     * 用 requestAnimationFrame 是因为它天然与渲染帧对齐。
     *
     * ⚠️ 但 rAF 在**页面不可见时会被浏览器暂停**，于是"设完就锁屏"
     * 这段写入会永远等不到回调 —— 最典型的就是睡眠定时：
     * 用户设 60 分钟 → 立刻按 Home → sleepUntil 没写进去 → 重启后
     * 定时器不存在，而界面还显示"60 分钟后暂停"。
     * 所以页面隐藏时退回 setTimeout（后台定时器仍会被节流到 ~1s，
     * 但至少一定会执行）。
     *
     * 需要「立刻落盘」的场景（比如切歌前）显式调 Store.save() 即可。
     */
    set(key, val) {
      this.state.settings[key] = val;
      /*
       * E-07（审查报告，1.3.4）：页面转隐藏时，要把**已经排进 rAF** 的那批
       * 改成 setTimeout 立即补写。
       *
       * 以前只在「第一次 set」时判断一次 document.hidden：
       *   · 第一批 set 排进 rAF 后用户立刻锁屏 → rAF 被暂停、回调永不执行；
       *   · 此后再 set，因为 _saveRaf 非空直接 return，也不会改走 setTimeout。
       * 结果这整批设置丢失（进程被回收时更彻底），最典型的是睡眠定时器 ——
       * 用户设完立刻按 Home，重启后定时器不存在。
       *
       * 现在的做法：每次 set 都重新看一次可见性；
       * 一旦发现已经隐藏、而队列里还挂着 rAF，就取消它并立刻用 setTimeout 补写。
       */
      const hidden = typeof document !== 'undefined'
        && (document.hidden || document.visibilityState === 'hidden');
      if (hidden && this._saveRaf && this._saveRafIsRaf) {
        try { cancelAnimationFrame(this._saveRaf); } catch (e) {}
        this._saveRaf = 0;
        this._saveRafIsRaf = false;
      }
      if (this._saveRaf) return;
      const run = () => { this._saveRaf = 0; this._saveRafIsRaf = false; this.save(); };
      if (!hidden && typeof requestAnimationFrame === 'function') {
        this._saveRaf = requestAnimationFrame(run);
        this._saveRafIsRaf = true;
      } else {
        this._saveRaf = setTimeout(run, 0);
        this._saveRafIsRaf = false;
      }
    },

    /* ---------- IndexedDB ---------- */
    async db() {
      if (this._db) return this._db;
      /*
       * 并发首次调用会各自 indexedDB.open 一次，第二个连接打开后
       * 既不被使用也不关闭 —— 而 versionchange 时它还会挡住升级。
       * 这里缓存「打开中的 Promise」，让并发方共享同一次 open。
       */
      if (this._dbPromise) return this._dbPromise;
      // file:// 下（Android 外壳）部分内核禁用 IndexedDB，这里快速失败，
      // 让导入走「仅本次会话可用」的降级路径，而不是整段抛错。
      if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('IndexedDB 不可用');
      this._dbPromise = new Promise((res, rej) => {
        let r;
        try { r = indexedDB.open(DB_NAME, 1); }
        catch (e) { rej(e); return; }
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'id' });
        };
        r.onsuccess = () => {
          const db = r.result;
          /*
           * 别的标签页/窗口要升级这个库时会先发 versionchange，
           * 不关掉自己的连接就会把对方永久卡在 blocked 上。
           */
          db.onversionchange = () => { try { db.close(); } catch (e) {} this._db = null; this._dbPromise = null; };
          res(db);
        };
        r.onerror = () => {
          this._dbPromise = null;
          rej(r.error);
        };
        /*
         * 没有 onblocked：升级被别的连接挡住时 open 的成功/失败回调都不会来，
         * Promise 永远 pending → boot 卡在 await restoreLocal()，首页起不来。
         */
        r.onblocked = () => {
          this._dbPromise = null;
          rej(new Error('IndexedDB 被其它页面占用，无法打开'));
        };
      }).then((db) => { this._db = db; return db; });
      return this._dbPromise;
    },
    async dbPut(rec) {
      const db = await this.db();
      return new Promise((res, rej) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(rec);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
        /*
         * B-7：配额满时事务走的是 abort 而不是 error，onerror 不触发，
         * Promise 永远 pending —— 导入界面就卡在「正在导入…」，只能杀进程。
         */
        tx.onabort = () => rej(tx.error || new Error('IndexedDB 事务被中止（可能是存储配额已满）'));
      });
    },
    async dbAll() {
      const db = await this.db();
      return new Promise((res, rej) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const q = tx.objectStore(DB_STORE).getAll();
        q.onsuccess = () => res(q.result || []);
        q.onerror = () => rej(q.error);
        /* 与 dbPut 一致：配额/中止走 abort，onerror 不触发。
           漏了它 boot 会卡在 await restoreLocal()，首页永远起不来。 */
        tx.onabort = () => rej(tx.error || new Error('IndexedDB 读取被中止'));
      });
    },
    async dbClear() {
      const db = await this.db();
      return new Promise((res, rej) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).clear();
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
        /* 同上：漏了 onabort 时「清空已导入的音乐」按下去毫无反应也没有提示 */
        tx.onabort = () => rej(tx.error || new Error('IndexedDB 清空被中止'));
      });
    },
    /**
     * 按主键删一条记录（restoreLocal 自清理坏条用）。
     * 以前坏记录只能跳过：记录一直留在 IDB 里，于是每次冷启动都要重新解析、
     * 重新告警一次，永远没有尽头；而用户侧也没有「只删坏条」的入口，
     * 唯一能清掉它们的办法是把整个曲库清空。
     */
    async dbDelete(id) {
      if (!id) return;
      const db = await this.db();
      return new Promise((res, rej) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).delete(id);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error || new Error('IndexedDB 删除被中止'));
      });
    },

    /* ---------- 曲库 ---------- */
    /**
     * 完整曲库 = 本机导入 + 播放过的在线曲目。
     *
     * 早年这里还拼过一份内置的演示曲目（DEMO），示例曲库移除后它变成恒空数组，
     * 只在 concat 时白跑一趟，现在一并删掉。
     * 曾经的问题（保留记录，避免再犯）：这里只返回本地导入、在线曲目只存在
     * onlineCache 里 → 曲库页的「在线」筛选永远 0 首、没有本地文件时曲库永远是空的、
     * 播放页在空曲库下打开毫无反应、队列 sheet 也是空列表。
     * 现在把在线缓存一起并进来（它们都排在本地之后，不抢本地文件的位置）。
     */
    all() {
      const local = this.localTracks;
      const seen = new Set(local.map((t) => t.id));
      const online = this.cached().filter((t) => !seen.has(t.id));
      return local.concat(online);
    },
    /** 曾经播放过的在线曲目（无直链，播放时重新解析） */
    cached() {
      /*
       * ===== 1.5.2 第五轮：必须返回**副本**，不能把存档里的对象原样递出去 =====
       *
       * 原来是 `t.source === 'online' ? t : Object.assign(...)` —— 在线项
       * 直接把 state.onlineCache 里的**同一个对象引用**交出去。
       * 调用方拿到它之后会往上写 `src` / `srcAt`（playOnline 就是这么做的，
       * 见 app.js 的 `track.src = got.url; track.srcAt = Date.now()`），
       * 而这个对象就是存档里那一份 —— 下一次 Store.save() 落盘时，
       * 那个**过期直链连同它的 srcAt 一起被写进了 localStorage**。
       *
       * 用户这一轮报的第 1 条「播放时偶现失声 无法播放音乐」，
       * 真机日志里留下了铁证：
       *
       *   19:21:19.139  PLAY: load() Normal no more (sped up) autoplay=false
       *   19:21:19.598  PLAY: media error code=4 msg=...Format error
       *   19:21:20.339  PLAY: sourcefail: ... hasSrc=true trial=false
       *                 **age=46671s**
       *
       * `autoplay=false` + 出现在启动 2 秒内 = 这条是 restoreLast() 走的。
       * 而 age 46671 秒 ≈ 13 小时 —— 进程才刚起来 2 秒，本会话根本不可能
       * 写出这么老的 srcAt。唯一的解释是：它来自**上一轮会话落盘的存档**。
       * 网易云直链大约 15~20 分钟就失效，13 小时前的地址必然 404/格式错误，
       * 元素直接 code=4。日志紧接着出现
       *   「retry with fresh src」→「ONLINE: resolve ...」→ 20 秒后才出声，
       * 就是用户听到的那段「偶现失声」。
       *
       * 为什么以前没暴露：1.4.x 的 restoreLast 直接走 findTrack 拿曲目、
       * 不碰 onlineCache 的引用；1.5.2 上一轮为了修「歌单只剩一首」加了
       * lastQueueTracks 快照，恢复路径变多、拿到缓存对象的机会也变多。
       *
       * 修法：**所有**返回都给一份浅拷贝（不只是非 online 那一支）。
       * 这样调用方无论怎么改它拿到的对象，都碰不到 state.onlineCache 里那份，
       * 也就不会把一次性直链写进长期存档。
       * 浅拷贝足够：src/srcAt/format 都是标量，没有嵌套结构需要深拷。
       */
      return (this.state.onlineCache || []).map((t) => (
        Object.assign({}, t, { source: 'online' })
      ));
    },
    byId(id) {
      return this.all().find((t) => t.id === id);
    },
    async restoreLocal() {
      /*
       * 每次冷启动都会为每个本地曲目 createObjectURL 一批 blob URL，
       * 但从不回收 —— 反复冷启动会持续泄漏。
       * 重建之前先把上一批（同一会话内重入时）回收掉。
       */
      try {
        (this.localTracks || []).forEach((t) => {
          if (t && t.src && /^blob:/.test(t.src)) URL.revokeObjectURL(t.src);
        });
      } catch (e) {}
      /*
       * ⚠️ 这里以前是一个整体 try/catch，catch 里直接 this.localTracks = []。
       *
       * 后果比"少几首歌"严重得多：「从链接添加」会往同一个 ObjectStore
       * 写一条**没有 blob** 的记录（音频在远端，src 是 URL），下次启动
       * recs.map(...) 对那条记录执行 URL.createObjectURL(undefined) 抛
       * TypeError → 被外层吞掉 → localTracks 清空 →
       * **用户所有本机导入的歌在界面上一起消失**。
       * IDB 里的数据其实还在，但没有任何 UI 路径能把它们救回来。
       *
       * 现在：逐条 try/catch，坏记录跳过并记日志，其余正常恢复。
       * 链接导入的记录（有 remoteUrl 或没有 blob）走另一条路单独重建。
       *
       * 坏记录还要**顺手删掉**：只跳过的话它会一直躺在 IDB 里，
       * 每次冷启动都重新解析、重新告警一次，日志被同一句刷满，
       * 而用户没有「只删坏条」的入口，只能整库清空。
       */
      try {
        const recs = await this.dbAll();
        const out = [];
        const badIds = [];
        for (const r of recs) {
          if (!r || !r.id) { continue; }        // 连主键都没有，无法定位，只能跳过
          /* 链接导入的曲目：没有 blob，src 是远端地址。
             注意 source 必须保持 'local' —— 它确实是用户自己加进曲库的本地曲目，
             只是音频在远端。以前这里写成 'online'，连锁出三个问题：
               ① 「下载」视图要求 source==='local' && _blob，两种条件都不满足，
                  链接导入的歌重启后从下载视图里消失；
               ② player.js 的 _pickEl 据此走 elA（在线流元素），而首播走的是
                  elC（跨域直链专用，不带 crossOrigin）—— 同一首歌的播放元素路由
                  自相矛盾，第三方直链不返 CORS 头时 elA 会静音或判失败；
               ③ 它出现在「在线」筛选里，但语义是「我的链接」。
             */
          if (!r.blob) {
            if (r.remoteUrl && r.src) {
              out.push({
                id: r.id, source: 'local', title: r.title || '', artist: r.artist || '',
                album: r.album || '', duration: r.duration || 0,
                cover: r.cover || '', src: r.src, format: r.format || 'ONLINE',
                sampleRate: '', size: r.size || 0, addedAt: r.addedAt || 0,
                remoteUrl: true,
              });
            } else {
              badIds.push(r.id);
            }
            continue;
          }
          try {
            out.push({
              id: r.id, source: 'local', title: r.title, artist: r.artist, album: r.album,
              duration: r.duration || 0, cover: '', src: URL.createObjectURL(r.blob),
              format: (r.type || '').split('/')[1]?.toUpperCase() || 'AUDIO',
              sampleRate: '', size: r.size, addedAt: r.addedAt, _blob: r.blob,
            });
          } catch (e) {
            /* 单条坏掉不影响其它条 */
            badIds.push(r.id);
            try { if (window.Log) Log.err('STORE', e, 'restoreLocal 单条记录失败: ' + r.id); } catch (_) {}
          }
        }
        this.localTracks = out;
        if (badIds.length) {
          try {
            if (window.Log) {
              Log.info('STORE', badIds.length + ' 条本机曲库记录已损坏（缺少音频数据），已从曲库移除');
            }
          } catch (_) {}
          /*
           * 逐条删，且每条都吞掉自己的失败：清理是「顺手做的事」，
           * 删不掉（配额/事务被中止）也不能影响这一轮曲库恢复的结果 ——
           * 下一次启动还会再试一遍。
           */
          await Promise.all(badIds.map((id) => this.dbDelete(id).catch(() => {})));
        }
      } catch (e) {
        /* 读库本身失败（IDB 不可用/被占用）：这才是真的没有本地曲库 */
        this.localTracks = [];
        try { if (window.Log) Log.err('STORE', e, 'restoreLocal 读取失败'); } catch (_) {}
      }
      return this.localTracks;
    },
    async addFiles(files) {
      const added = [];
      /*
       * 候选先筛出来，再并发探测时长。
       * 之前是 for + await 串行：每个无法解析元数据的文件都要等满
       * _probe() 的超时（现在是 1.5 秒，上一版是 4 秒），
       * 导入 20 个不认识的格式就要等半分钟到一分多钟，
       * 期间界面只有一句「正在导入…」。
       */
      const cands = [];
      for (const f of files) {
        if (!/^audio\//.test(f.type) && !/\.(mp3|flac|m4a|wav|ogg|aac|opus)$/i.test(f.name)) continue;
        const id = 'loc_' + f.name + '_' + f.size + '_' + (f.lastModified || 0);
        if (this.localTracks.some((t) => t.id === id)) continue;
        const base = f.name.replace(/\.[^.]+$/, '');
        const dash = base.split(' - ');
        cands.push({
          f, id, base,
          title: dash.length > 1 ? dash[1].trim() : base,
          artist: dash.length > 1 ? dash[0].trim() : '本地文件',
        });
      }
      const durs = await Promise.all(cands.map((c) => this._probe(c.f)));
      for (let k = 0; k < cands.length; k++) {
        const c = cands[k];
        const f = c.f, id = c.id, dur = durs[k];
        const rec = {
          id, title: c.title, artist: c.artist, album: '本地导入', duration: dur, size: f.size,
          type: f.type, blob: f, addedAt: Date.now(),
        };
        try { await this.dbPut(rec); }
        catch (e) { this._volatile = true; }
        const track = {
          id, source: 'local', title: c.title, artist: c.artist, album: '本地导入', duration: dur,
          cover: '', src: URL.createObjectURL(f),
          format: (f.type.split('/')[1] || 'audio').toUpperCase(), sampleRate: '',
          size: f.size, addedAt: rec.addedAt, _blob: f,
        };
        this.localTracks.unshift(track);
        if (!this.state.imports.includes(id)) this.state.imports.push(id);
        added.push(track);
      }
      this.save();
      return added;
    },
    _probe(file) {
      return new Promise((res) => {
        const a = new Audio();
        const u = URL.createObjectURL(file);
        let done = false;
        const finish = (v) => { if (!done) { done = true; URL.revokeObjectURL(u); res(v); } };
        a.preload = 'metadata';
        a.onloadedmetadata = () => finish(isFinite(a.duration) ? Math.round(a.duration) : 0);
        a.onerror = () => finish(0);
        setTimeout(() => finish(0), 1500);
        a.src = u;
      });
    },
    /**
     * 清空本机曲库。
     *
     * ⚠️ 以前这里对所有本地曲目无条件 revokeObjectURL —— 包括**正在播放的那一首**。
     * 在播本地歌时点清空 → 当前音源立刻失效 → 触发 sourcefail → 自动跳歌，
     * 用户被连打断两次（歌断了，还被跳到别的曲目），而确认框文案
     * （「会删除本机保存的音频文件」）完全没提这件事。
     *
     * 现在留一个口子给「正在播的那一条」：不 revoke 它的 blob，
     * 这样正在听的歌不会被掐断；但曲库与 imports 照常清空（清空语义不变）。
     * 判断放在 store 这一层是为了让修复立刻生效 —— 如果要求调用方先做判断，
     * 所有入口（设置页、以后新增的入口）都得各自记住这一步，漏一个就复发。
     * 这里只「读」播放器的当前曲目，不反向驱动它（暂停/切歌的决定权仍在 app.js）。
     *
     * @returns {Promise<{revoked:string[], kept:string[]}>}
     *   revoked：本次被 revoke 掉的曲目 id；kept：为在播曲目保留下来、未 revoke 的 id。
     *   调用方可以据此提示「正在播放的歌已从曲库移除，播放结束后再回收音源」，
     *   或在切歌之后自行 revoke 那一条。
     */
    async clearLocal() {
      /* 找出「正在播放、且音源确实是本次要 revoke 的 blob」的那一条 */
      const cur = (g.Player && g.Player.track) || null;
      const playingSrc = cur && cur.source === 'local'
        && typeof cur.src === 'string' && /^blob:/i.test(cur.src) ? cur.src : '';
      await this.dbClear();
      /* 每个本地曲目的 src 都是 URL.createObjectURL(blob)，
         不 revoke 的话 blob 会一直挂在内存里（导入多张大专辑后很明显）。 */
      const revoked = [];
      const kept = [];
      this.localTracks.forEach((t) => {
        if (!t) return;
        if (playingSrc && t.src === playingSrc) { kept.push(t.id); return; }
        try {
          if (t.src && /^blob:/.test(t.src)) { URL.revokeObjectURL(t.src); revoked.push(t.id); }
        } catch (e) {}
      });
      this.localTracks = [];
      this.state.imports = [];
      this.save();
      return { revoked, kept };
    },

    /* ---------- 喜欢 / 记录 ---------- */
    isLiked(id) { return this.state.liked.includes(id); },
    toggleLike(id) {
      const a = this.state.liked;
      const i = a.indexOf(id);
      if (i >= 0) a.splice(i, 1); else a.push(id);
      this.save();
      return i < 0;
    },
    pushHistory(track) {
      const h = this.state.history;
      const last = h[0];
      if (!last || last.id !== track.id || Date.now() - last.at > 60000) {
        h.unshift({ id: track.id, title: track.title, artist: track.artist, at: Date.now() });
        if (h.length > 200) h.length = 200;
      }
    },
    addPlayed(sec) {
      this.state.playedSec += sec;
    },
    recent(n = 6) {
      const seen = new Set();
      const out = [];
      for (const h of this.state.history) {
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        const t = this.byId(h.id);
        if (t) out.push(t);
        if (out.length >= n) break;
      }
      return out;
    },
  };

  g.Store = Store;
  /*
   * 这里原本还导出过 g.DEMO（内置示例曲库）。示例曲库早已移除，
   * DEMO 恒为空数组、全仓没有任何消费方，留着只会让人以为「里面还有演示歌」。
   */
  g.DEFAULTS = DEFAULTS;
})(window);
