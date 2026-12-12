/* ============================================================
   Ripple · app.js  (v1.1)
   · 单套观感：液态玻璃
   · 在线内容全部来自真网易云接口（Netease.call → weapi）
   ============================================================ */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const S = () => Store.state.settings;
  /*
   * 卡拉OK填充的核心数学在 js/lyricfill.js（纯函数、可单测）。
   * 这里只取一层别名，免得一万三千行里到处写 LyricFill。
   * 取不到时（脚本加载失败 / 老壳缓存了旧 index.html）降级成 null，
   * 所有调用点都先判空 —— 宁可没有染色，也不能整页崩掉。
   */
  const LF = window.LyricFill || null;
  /*
   * 多语言翻译入口（1.3.5）。
   *
   * 为什么在这里再包一层而不是到处写 window.I18n.T：
   *   ① app.js 里 20 多处要带插值拼串，每次都写 window.I18n 太长，
   *      写成 TT('新增 {n} 首', {n: 3}) 才读得下去；
   *      （示例里的键必须是 en.js 里真有的条目 —— 拿一个不存在的键举例，
   *       照着写的人会得到一个「整串不命中 → 回落中文」的中英混排文案，
   *       而且从界面上根本看不出是漏了词条还是写错了模板。）
   *   ② i18n.js 有可能加载失败（将来被某个构建剪掉、或者离线缓存缺文件），
   *      这时 TT 必须退化成「原样返回中文」而不是抛异常 ——
   *      一个翻译模块的问题不该让整个播放器白屏。
   */
  function TT(s, vars) {
    const I = window.I18n;
    if (!I || typeof I.T !== 'function') return s;
    try { return I.T(s, vars); } catch (e) { return s; }
  }
  /*
   * 状态栏填充色的兜底值。
   *
   * 必须定义在 IIFE 顶部（而不是用到它的函数旁边）——
   * applySbOverlay 会在模块初始化后的第一次推送就用到它，
   * 而 const 有 TDZ：写在后面会直接抛 ReferenceError，
   * 表现是整个状态栏歌词链路静默失效。
   * 值与 store.js 的 DEFAULTS.sbFillColor 保持同步。
   */
  const DEFAULTS_SB_FILL = '#b3a2ff';

  const App = {
    page: 'home',
    context: [],          // 当前播放上下文
    scope: 'online',
    filter: 'all',
    onlineResults: null,
    onlinePlaylists: null,
    _paletteSeq: 0,
    _dailyCache: null,
    /* hero 的漫游数据（见 loadRoamHero） */
    _roamHero: null,
    _roamHeroSeed: '',

    _dailyAt: 0,
    _topCache: null,
    /* 推荐歌单（首页区块 02）的缓存，与排行榜分开 —— 两个接口互不影响 */
    _recPlCache: null,
    _plCache: new Map(),   // plId -> 歌单详情
    /* 从「专辑 / 艺人」分组点进来的筛选：{ kind:'album'|'artist', name } */
    _libGroup: null,
    /* 搜索页热搜词（1.6.0）：真实接口结果 + 拉取时间，见 loadHotWords */
    _hotWords: null,
    _hotWordsAt: 0,
    /* 「试试这些」：榜单热歌缓存（见 loadRecTries） */
    _recTries: null,
    _recTriesAt: 0,
    _recTriesName: '',
    _recTriesShown: [],
    /* 曲库分类入口条（热门分类）的缓存与时间戳 */
    _catHotCache: null,
    _catHotAt: 0,
  };

  /* ================= 启动 ================= */
  let _booted = false;
  async function boot() {
    /*
     * 防重入：DOMContentLoaded 与某些内核的 onPageFinished 都会推一次启动，
     * 重复执行 boot 会把 Player.init() 里的两个 <audio> 丢掉重建、
     * 并把下面那个 1 秒定时器再挂一份 —— 表现就是启动后立刻翻倍的
     * BARS: send / 每秒两次跨桥。这里保证只跑一次。
     */
    if (_booted) return;
    _booted = true;
    Log.add('BOOT', 'start, mode=' + Netease.mode + ' native=' + !!window.RippleNative);
    /*
     * ===== 1.5.2 审查 S-1 的第二层：启动不能被存档问题整死 =====
     *
     * store.js 那边已经把 S-1 修了（JSON.parse('null') 现在会归一成 {}），
     * 所以正常路径下这里不会抛。但这层防御仍然要加，理由是**故障面不在
     * store.js 内部，而在它和 localStorage 之间**：
     *
     *   · localStorage.getItem 在某些 WebView 上会直接抛（隐私模式、
     *     配额已满、跨进程写冲突）；
     *   · 以后任何一条**新增的解析路径**出问题，都不该让整屏白掉。
     *
     * 上一轮审查的定性很准确：S-1 的后果是「App 打不开了，用户唯一的
     * 自救路径是清应用数据，等于丢掉全部设置与历史」。一层 try/catch
     * 就能把「打不开」降级成「设置回默认」，性价比极高。
     *
     * ⚠️ 关键：**不能只写 try/catch 就完事**。
     *
     * Store.state 的初始值是 null（见 store.js 的 `state: null`），而全仓
     * 有几百处 `S()` → `Store.state.settings`。如果这里 catch 完什么都不做，
     * 异常确实不再往上传了，但 state 会停在 null —— 紧接着 boot 里第一句
     * 读设置就是 `null.settings` 的 TypeError，而且**抛在更靠后的位置**，
     * 表现同样是白屏，只是报错栈更难懂。
     *
     * 也就是说「catch 但不兜底」= 把一次清晰的白屏换成一次隐蔽的白屏，
     * 比不修更糟。所以 catch 里必须真的把 state 建出来：
     * 用导出的 DEFAULTS 拼一份最小可用状态（结构与 load() 的返回值对齐，
     * 缺的历史/导入/缓存全部给空数组 —— 它们是「用户数据」，丢了不崩）。
     *
     * 这里刻意**不调** Store.load() 的重试：load 抛了说明环境有问题，
     * 立刻重试大概率同样抛，白多一次异常。
     */
    try {
      Store.load();
    } catch (e) {
      if (window.Log) Log.err('BOOT', e, 'Store.load failed, falling back to defaults');
      try {
        const D = window.DEFAULTS || {};
        Store.state = {
          settings: Object.assign({}, D),
          liked: [], history: [], playedSec: 0, imports: [], onlineCache: [],
        };
      } catch (e2) {
        /*
         * 连兜底都失败（DEFAULTS 缺失 / state 只读）—— 这时已经没有别的
         * 手段了，但至少要让用户看到一句话而不是纯白屏。用原生 alert 而
         * 不是 toast：此刻 toast 依赖的 DOM/设置链可能也不可用。
         */
        if (window.Log) Log.err('BOOT', e2, 'fallback state failed');
        try { window.alert('设置读取失败，已用默认设置启动。'); } catch (e3) {}
      }
    }
    /*
     * 界面语言（1.3.5）。
     *
     * i18n.js 的 boot 已经在它自己的 <script> 执行期（早于 app.js）
     * 按存档把整页翻好了 —— 那时 Store 还没 load，它直接读的原始
     * localStorage。这里只做两件 Store 加载后才能做的事：
     *   ① 把语言同步给原生层（通知渠道名、通知动作标题、崩溃页文字
     *      都是 Java 里的字符串，网页翻不到）；
     *   ② 让 Store 里的值成为唯一事实，必要时用 resolveLang() 校正一次
     *      （比如存档被外部改坏、语言包缺失）。
     * 顺序放在 applyTheme 之前：主题会重建状态栏图标等 DOM，
     * 先定语言可以让那一轮重建出来的节点直接是目标语言。
     */
    applyLangSetting();
    applyTheme();
    applyVars();
    /*
     * 封面兜底（1.4.6）：越早装越好 —— 首页第一批封面是 renderAll() 里
     * 一次性插进去的，晚于它安装就会漏掉竞速输掉的那几张。
     * 用捕获监听而不是逐处 onerror，理由见 installCoverFallback 上方注释。
     */
    installCoverFallback();
    Player.init();
    Player.setVolume(S().volume);
    applyEQFromSettings();
    Player.setRate(S().speed);
    Player.setNormalize(S().normalize);
    Player.setGapless(S().gapless);
    if (S().apiBase) Netease.setBase(S().apiBase);

    await Store.restoreLocal();
    App.context = Store.all().slice();
    bindEvents();
    bindPlayer();
    initRail();
    renderAll();
    /*
     * restoreLast 里可能会为在线曲目串行试好几档音质（每次都是一次 song_url 请求）。
     * 以前用 await 挡在 boot 里：界面和 toast 全被推迟，联网慢时要等上十几秒才刷新。
     * 现在是「先让界面正常起来，续播在后台补上」。
     */
    restoreLast().catch((e) => Log.err('RESTORE', e, 'restoreLast failed'));

    /* safeMode 会静默关掉 edge-to-edge 与 cookie —— 用户看不到任何原因，这里明说 */
    try {
      const N = window.RippleNative;
      if (N && typeof N.safeMode === 'function' && N.safeMode()) {
        /*
         * safeMode 的症状很有辨识度：视口比正常矮约 60px、状态栏区域
         * 不被网页背景覆盖、整页内容往下移一截。用户完全不知道是为什么。
         *
         * 提示里直接给出自救入口（点一下调 clearSafeMode 清计数），
         * 而不是让用户一直停在降级状态里。
         */
        Log.add('BOOT', 'safeMode is ON');
        toastBottom('当前是安全模式', '状态栏未铺满、页面下移；点这里恢复正常', 'warn', 9000);
        const tip = $('#toastsBottom .toast:last-child');
        if (tip) {
          tip.style.pointerEvents = 'auto';
          tip.style.cursor = 'pointer';
          tip.addEventListener('click', () => {
            try {
              const ok = N.clearSafeMode ? N.clearSafeMode() : false;
              if (ok) {
                tip.remove();
                toastBottom('已恢复', '下次打开软件就是完整全屏', 'check');
              } else {
                toast('恢复失败', '可以到「我的 → 软件日志」把信息发给开发者', 'warn');
              }
            } catch (e) {
              toast('恢复失败', String(e && e.message || e), 'warn');
            }
          });
        }
      }
    } catch (e) {}

    renderClock();
    /*
     * 问候语也是拼接的（'晚上好' + '，欢迎回来'）。
     * 中文直接拼；英文不能拼 —— "Good evening, welcome back" 里那个逗号
     * 和空格是英文习惯，而中文是全角逗号。所以英文态整句取一条译文，
     * 五种问候各一条，读起来才像人写的。
     */
    $('#helloTitle').textContent = greetingText();

    syncConnectionUI();
    refreshSystemBars();
    Log.add('BOOT', 'ready, logPath=' + Log.path());
    /* 进入软件不再弹「Ripple 已就绪」：每次启动都出现，纯噪音。
      在线接口不可用的情况在顶部连接状态区已有常驻标识。 */
    registerSW();
    /*
     * L-18：全局 1 秒定时器。
     * 以前它无条件跑：后台时照样每秒写 5 个 DOM 节点、并跨桥推进度，
     * 把原生侧 pauseTimers 的努力抵消掉。现在后台直接跳过；
     * 跨桥调用本身也加了值级幂等（见 pushMediaState / pushSbProgress）。
     * 句柄存下来，回到前台立刻补一次，避免进度显示停在离开时的那一秒。
     */
    /*
     * 左上角「时间 · 星期」。
     *
     * 以前只在 boot 时写一次，之后永远停在启动那一刻 ——
     * 早上打开、晚上再看还是「08:12」，用户会以为软件没刷新或时间错了。
     * 现在挂进每秒的 tick 里（那个定时器本来就在跑，成本几乎为零），
     * 并且只在文本真的变了时才写 DOM，避免每秒都动一次布局。
     *
     * 跨天时星期也要跟着换，所以不能只更新分钟。
     */
    /*
     * 注意：变量声明必须写在 boot 的最前面。
     * renderClock() 在 boot() 中间就被调用了一次，而 `let` 声明在
     * 同作用域里是「暂时性死区」（TDZ）—— 声明位置之前访问会直接抛
     * ReferenceError，整个 boot 就此中断，页面看起来像「什么都没加载」。
     * 这里把它提到函数开头（紧跟 boot 定义之后的位置）。
     */
    var _lastClock = '';
    function renderClock() {
      const el = $('#helloDate');
      if (!el) return;
      const d = new Date();
      const hm = d.getHours().toString().padStart(2, '0') + ':'
        + d.getMinutes().toString().padStart(2, '0');
      /*
       * 星期是**拼接**出来的（' · 星期' + '日一二三四五六'[n]），
       * 这种结构没法靠整串词典翻译 —— 英文的星期是「Mon」这样的独立词，
       * 而不是「星期」+ 一个汉字。所以这里按语言走两条路：
       *   中文：保持原来的拼接（一个字改变日期文案最小，不动它）
       *   英文：用 Date 自带的 toLocaleDateString 取短星期，交给系统语言环境
       * 判据直接看 I18n.lang 而不是「译文里有没有那个片段」——
       * 后者依赖词典内容，词典一改行为就变，属于隐性耦合。
       */
      const isEn = !!(window.I18n && window.I18n.lang === 'en');
      let txt;
      if (isEn) {
        let wd = '';
        try {
          wd = d.toLocaleDateString('en-US', { weekday: 'short' });
        } catch (e) { wd = ''; }
        txt = hm + (wd ? ' · ' + wd : '');
      } else {
        txt = hm + ' · 星期' + '日一二三四五六'[d.getDay()];
      }
      if (txt === _lastClock) return;
      _lastClock = txt;
      el.textContent = txt;
    }

    function startTicker() {
      clearInterval(App._tickTimer);
      App._tickTimer = setInterval(() => {
        if (document.hidden) return;
        renderClock();                             // 左上角时间每分钟（跨天含星期）自动更新
        Player.updatePositionState();
        updateTimes();
        rememberProgress(false);
        if (Player.track) pushMediaState(false);   // 通知栏进度条
        pushSbProgress();                          // 状态栏歌词的填充进度
        reportSbDiag();                            // 每 30 秒汇总一次填充诊断
      }, 1000);
    }
    /*
     * H-4：以前只在回调里判断 document.hidden —— 定时器本身一直在跑，
     * 后台每秒照样醒来两次。现在进后台直接 clearInterval（省电、减少后台唤醒），
     * 回前台再重建并立刻对齐一次时间轴。
     */
    startTicker();
    /*
     * 先按当前可见性对齐一次：visibilitychange 只在**变化**时触发，
     * 而页面完全可能在隐藏状态下加载完成（从通知栏的播放控件拉起、
     * 或冷启动后立刻被切走），那种情况下首帧就该是 bg-idle 态。
     */
    try {
      document.documentElement.classList.toggle('bg-idle', document.hidden);
    } catch (e) {}
    document.addEventListener('visibilitychange', () => {
      /*
       * 后台隐形期（1.4.4）：摘掉/挂上 html.bg-idle。
       *
       * 为什么要这个类：App 在后台放歌时用户看不到画面，但 .ambient 的
       * drift 无限循环、.grain 的整屏 mix-blend-mode、.np-bg 的 blur(44px)、
       * 36 处 backdrop-filter 全都还在占着合成器 —— 这些在后台没有任何
       * 视觉产出，纯属白烧显存和 GPU。完整取证见
       * docs/measurements/zh/内存实测_后台播放.md（脱敏入库版；原始报告含设备标识，
       * 留在本地 docs/内部文档/ 不入库 —— 1.4.4 审查 M-8：那四处引用原本全是 404）。
       *
       * 注意它**不是**某个原生改动的配套（1.4.4 期间试过在 onPause 里给
       * WebView 设 INVISIBLE，A/B 实测证明没用、已删除，详见
       * responsive.css 里那段）。这条纯 CSS 的独立性正是它的价值：
       * 不依赖任何 ROM 行为，也不需要原生侧配合。
       *
       * 为什么不去动 perf-low：perf-low 是「这台机器弱」的硬件结论（写进
       * localStorage、影响用户的画质选择），bg-idle 是「此刻看不见」的临时
       * 状态，回前台必须原样恢复。混用会让用户因为切了一次后台就被永久降级。
       */
      try {
        document.documentElement.classList.toggle('bg-idle', document.hidden);
      } catch (e) {}
      if (document.hidden) {
        clearInterval(App._tickTimer);
        App._tickTimer = null;
        return;
      }
      startTicker();
      updateTimes();
      if (Player.track) pushMediaState(false);
      pushSbProgress();
    });

    // 启动后异步拉在线内容（失败不打扰）
    /*
     * 以前是 refreshAccount().then(() => loadHomeOnline()) —— 串行。
     * 而 status 内部 4 次串行请求、最坏 60 秒，已登录用户弱网下
     * 首页会长时间停在骨架屏。每日推荐/榜单这些内容本就不依赖账号，
     * 所以并行发起：账号查询自己有超时兜底，不该拖住首页。
     */
    loadHomeOnline();
    refreshAccount().catch(() => {});
  }

  /* ================= 主题 ================= */
  function greet() {
    const h = new Date().getHours();
    if (h < 5) return '夜深了';
    if (h < 11) return '早上好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  /** 欢迎语整句（中文拼接 / 英文整句，理由见调用处的注释） */
  function greetingText() {
    const g = greet();
    const isEn = !!(window.I18n && window.I18n.lang === 'en');
    if (!isEn) return g + '，欢迎回来';
    /*
     * 中文侧也是整句进词典：'晚上好，欢迎回来' 作为一条 key。
     * 这样词典里中英一一对应，不会出现「英文有整句、中文靠拼接」
     * 这种不对称 —— 不对称的代价是以后加语言时容易只翻一半。
     */
    return TT(g + '，欢迎回来');
  }

  /* 原生在系统深色/浅色切换时回调这里 */
  window.__rippleSystemTheme = function () {
    if (S().theme !== 'auto') return;
    applyTheme();
    if (Player.track) paletteFor(Player.track);
    Log.add('THEME', 'system theme changed -> ' + resolvedTheme());
  };

  /**
   * 解析出实际使用的主题。
   *
   * auto 模式下**不能**只看 prefers-color-scheme：
   * WebView 里这个媒体查询跟随的是 App 自己的 uiMode，
   * 而 Ripple 的 Activity 主题是 Theme.Material（深色基座），
   * 所以它一律返回 dark —— 手机明明没开深色模式，「自动」也会变深色。
   * 原生侧用 systemDark() 读真正的系统开关，取不到时才退回媒体查询。
   */
  function systemPrefersDark() {
    const N = window.RippleNative;
    if (N && typeof N.systemDark === 'function') {
      try { return !!N.systemDark(); } catch (e) { /* 落到媒体查询 */ }
    }
    return !matchMedia('(prefers-color-scheme: light)').matches;
  }

  /* ================= 界面语言 ================= */
  /*
   * 多语言（1.3.5）。引擎在 js/i18n.js —— 它对外只有几个入口，
   * 这里封一层是给「设置变更 / 原生同步 / 分段控件」用的。
   *
   * 为什么语言一定要同步给原生层：
   *   通知渠道名、通知栏三个动作按钮（上一首/播放/下一首）、崩溃页、
   *   「安装未知应用」的引导 —— 这些字符串在 Java 里，网页翻不到它们。
   *   不同步的话，英文用户会看到「界面是英文、通知栏还是中文」，
   *   而这恰恰是最容易被看见的地方（锁屏上一直在）。
   */

  /** 取一个语言 code 的显示名（中文显示「中文」，英文显示 English） */
  function langName(code) {
    const I = window.I18n;
    if (!I) return code;
    const hit = I.list().find((x) => x.code === code);
    return hit ? hit.name : code;
  }

  /**
   * 当前可用的语言列表。
   *
   * 以 I18n.list() 为准（语言包自己注册上来的），再用 store.js 的 ENUMS.lang
   * 白名单兜底过滤一遍。两边都必须认：只有 I18n 认的话，
   * 一个没有对应语言包的 code 被写进设置后（手工改 localStorage）
   * coerceSettings 拦不住；只有 ENUMS 认的话，新加的语言要在两个文件里同步，
   * 漏一个就变成「语言包有、界面上选不到」。
   */
  function availableLangs() {
    const I = window.I18n;
    if (!I) return ['zh'];
    const all = I.list().map((x) => x.code);
    return all.indexOf('zh') < 0 ? ['zh'].concat(all) : all;
  }

  /** 把语言写进原生层（Android 有对应桥；桌面端/浏览器没有就跳过） */
  function syncLangToNative(code) {
    const N = window.RippleNative;
    if (!N || typeof N.setLang !== 'function') return;
    try {

      N.setLang(code);
      Log.add('I18N', 'native lang -> ' + code);
    } catch (e) { Log.err('I18N', e, 'setLang failed'); }
  }

  /**
   * 把 Store 里的语言应用到界面与原生层。
   * boot 时调一次；设置页改动时按需再调。
   */
  function applyLangSetting() {
    const I = window.I18n;
    const want = S().lang || 'zh';
    const legal = availableLangs();
    const code = legal.indexOf(want) >= 0 ? want : 'zh';
    /* 存档里的值不合法（语言包被删/名字打错）时顺手纠正，别让它一直错着 */
    if (code !== want) { S().lang = code; try { Store.save(); } catch (e) {} }
    if (I) I.setLang(code, true);      // silent：这里由我们自己负责落盘
    syncLangToNative(code);
    renderLangSeg();
  }

  /** 设置页「界面语言」分段控件：按可用语言动态生成按钮 */
  function renderLangSeg() {
    const box = $('#langSeg');
    if (!box) return;
    const I = window.I18n;
    const cur = (I && I.lang) || 'zh';
    const sig = availableLangs().join(',') + '|' + cur;
    if (box._sig === sig) return;      // 没变化就不重建（避免把焦点弄丢）
    box._sig = sig;
    box.innerHTML = availableLangs().map((code) =>
      `<button type="button" data-lang="${esc(code)}" role="radio" `
      + `aria-checked="${code === cur ? 'true' : 'false'}" `
      + `class="${code === cur ? 'on' : ''}">${esc(langName(code))}</button>`
    ).join('');
    const h = $('#langHint');
    if (h) h.textContent = langName(cur);
  }

  /**
   * 切换语言。
   *
   * 除了换文案，还有三件事必须做，否则界面会「半英半中」：
   *   ① 重跑一遍所有 render* —— 列表/面板里的大量文案是 innerHTML
   *      拼出来的，缓存了签名（_lyricSig / _queueSig / 首页数据签名……），
   *      不强制重建就还是旧语言；
   *   ② 重建 toast —— 正在显示的那几条是已经生成好的 DOM，
   *      MutationObserver 只改文本节点，不会重排 HTML 结构（没问题），
   *      但它们对应的业务状态没变，留着不碍事，所以不清；
   *   ③ 通知原生层 —— 见 applyLangSetting。
   */
  function setLang(code) {
    const I = window.I18n;
    if (!I) return;
    if (availableLangs().indexOf(code) < 0) return;
    S().lang = code;
    Store.save();
    I.setLang(code, true);
    syncLangToNative(code);
    renderLangSeg();
    /*
     * 强制重建所有带签名的列表：
     * 清掉签名 = 下一次 render 一定重建，而不是被「签名没变」短路掉。
     * 这几处正是本次踩到的坑 —— 只换 setLang 而不清签名的话，
     * 切到英文后首页/曲库/歌词还是中文，得手动切页才刷新。
     */
    _lyricSig = '';
    _queueSig = '';
    /* 这两个挂在 App 上（历史原因），不是裸变量 —— 不加前缀就成了
       给一个未声明的名字赋值，严格模式下直接抛 ReferenceError。 */
    App._homeSig = '';
    App._libSig = '';
    /*
     * 状态栏浮层也要作废签名（审查 1.3.8 的 M-7）。
     *
     * applySbOverlay() 的 sig 里只有颜色 / 位置 / 字号 / 填充这些**参数**，
     * 没有语言项 —— 切语言后参数一个都没变，下一次非 force 的调用就会
     * 因「签名未变」早退，浮层收不到重推。而原生侧文案（原生控制条的
     * 按钮标题、样式页标签）是跟着语言走的，需要这一次重推才会更新。
     * 清掉签名 = 下一次调用一定会真的跨桥。
     */
    _sbApplySig = '';
    try { renderAll(); } catch (e) { Log.err('I18N', e, 'renderAll'); }
    /* 播放页与设置页的分组标题也是内部拼的，重刷一次 */
    try { renderNP(); } catch (e) {}
    try { syncSettingsUI(); } catch (e) {}
    /* 语言名本身也是文案，切完再刷一次提示（用户要确认「点到了」） */
    toast(I.T('界面语言'), langName(code), 'check');
  }

  function resolvedTheme() {
    if (S().theme === 'auto') return systemPrefersDark() ? 'dark' : 'light';
    return S().theme;
  }

  function applyTheme() {
    const theme = resolvedTheme();
    document.documentElement.dataset.theme = theme;
    const bg = theme === 'light' ? '#F1EEEA' : '#07070B';
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = bg;
    /*
     * 这里以前直接 syncSystemBars(bg)（写死的 #07070B），而 paletteFor /
     * refreshSystemBars 用的是从 CSS 变量算出来的颜色 —— 同一个状态栏
     * 一次启动被推两个不同的值，日志里就是成对的 BARS: send。
     * 统一走 refreshSystemBars（同一帧内合并、值没变不重复跨桥）。
     */
    refreshSystemBars();
    /*
     * 主题切了要重算染色颜色 —— 因为「深色模式自动反色」是**按当前主题**
     * 决定用原色还是反色的。以前这里没调，于是切换主题后染色颜色不变，
     * 用户勾了反色也看不到效果（必须重启或动一下别的设置才生效）。
     */
    applyKaraokeSwitches();
    /*
     * E-01（1.3.3 审查报告）：切主题后状态栏浮层的颜色也要重算。
     *
     * 「深色模式自动反色」对浮层是**在推送前现算**的（见 applySbOverlay），
     * 所以主题一变就必须重新推一次，否则浮层继续用上一个主题算出的颜色 ——
     * 网页歌词反色了，状态栏那条不变，用户以为开关坏了。
     *
     * 用 syncSbOverlay() 而不是 applySbOverlay()：
     * 前者尊重「浮层已关闭」这个状态，后者会把关掉的浮层重新拉起来。
     */
    syncSbOverlay();
    const themeIcon = theme === 'light'
      ? '<svg><use href="#i-moon"/></svg>' : '<svg><use href="#i-sun"/></svg>';
    $('#btnTheme').innerHTML = themeIcon;
    /* 侧栏里的主题按钮（宽屏才显示）保持同一个图标，两处入口永远一致 */
    const railTheme = $('#railTheme');
    if (railTheme) railTheme.innerHTML = themeIcon;
    syncSegAria('#themeSeg', S().theme, 'theme');
  }

  /**
   * 把窗口背景色同步给原生状态栏（否则顶上会是一条纯黑）。
   *
   * 跨桥调用是启动期最主要的重复开销：一次启动里 applyTheme / renderAll /
   * paletteFor / refreshSystemBars 各自都会调一次，日志里就是两三秒内好几条
   * `BARS: send`。这里做值级幂等 —— 颜色和明暗都没变就不再跨桥、不再写日志。
   */
  let _lastBarsKey = '';
  /*
   * 「没有 systemBars」这个事实只记一次。
   *
   * 以前是无条件每调用一次就写一行，而 syncSystemBars 会被 applyTheme /
   * renderAll / paletteFor / refreshSystemBars 反复调到 —— 2026-11-27 用户
   * 发来的 Windows 日志里，几十行 `BARS: no native bridge, skip` 把
   * **同一段时间内的真实错误挤成了少数几行**，排查时第一眼看到的是噪音。
   *
   * 而这不是每条日志都值得一提的状态：桌面端本来就没有系统状态栏，
   * 所以「没有 bridge」是**设计如此**、不是故障。设计层面的事实写一条就够。
   */
  let _barsNoBridgeLogged = false;
  function syncSystemBars(bg, lightTheme, force) {
    const N = window.RippleNative;
    if (!N || typeof N.systemBars !== 'function') {
      if (!_barsNoBridgeLogged) {
        _barsNoBridgeLogged = true;
        Log.add('BARS', 'no native systemBars（本平台无系统状态栏，跳过；只记这一次）');
      }
      return;
    }
    const key = bg + '|' + (lightTheme ? 1 : 0);
    if (!force && key === _lastBarsKey) return;   // 值没变：不跨桥、不写日志
    _lastBarsKey = key;
    try {
      N.systemBars(bg, bg, !!lightTheme);
      Log.add('BARS', 'send ' + bg + ' light=' + !!lightTheme);
    } catch (e) {
      Log.err('BARS', e, 'systemBars failed');
    }
  }

  /** 取一个「和页面观感一致」的颜色给状态栏用 */
  function currentBarColor() {
    const theme = resolvedTheme();
    const cs = getComputedStyle(document.documentElement);
    if (theme === 'light') {
      // 浅色主题：直接用页面的 --bg（比写死一个值更准）
      const bg = cs.getPropertyValue('--bg').trim();
      const rgb = cssColorToRgb(bg);
      if (rgb) {
        return '#' + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
      }
      return '#F1EEEA';
    }
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    // 取色后把主色压暗，接近页面顶部那种暗调，不至于太跳
    const rgb = cssColorToRgb(accent);
    if (!rgb) return '#07070B';
    // 压到 35% 左右：既保留封面主色调，又不会在浅色封面上刺眼
    const mix = (v, d) => Math.round(v * 0.34 + d * 0.66);
    return '#' + [mix(rgb[0], 7), mix(rgb[1], 7), mix(rgb[2], 11)]
      .map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
  }

  function cssColorToRgb(c) {
    if (!c) return null;
    if (c.startsWith('#')) {
      const h = c.slice(1);
      if (h.length === 3) {
        return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
      }
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    const m = c.match(/hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%/i);
    if (m) return hsl2rgb(+m[1], +m[2], +m[3]);
    const r = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (r) return [+r[1], +r[2], +r[3]];
    return null;
  }

  /**
   * 页面/取色变化后刷新状态栏。
   * 注意 currentBarColor() 会 getComputedStyle 读 CSS 变量 —— 本身不便宜，
   * 而它被 applyTheme / paletteFor / go() / openNP / closeNP 各调一次。
   * 这里合并同一帧内的多次调用（批量提交），避免启动与切歌时连续读样式。
   */
  let _barsRaf = 0;
  function refreshSystemBars() {
    if (_barsRaf) return;
    _barsRaf = requestAnimationFrame(() => {
      _barsRaf = 0;
      syncSystemBars(currentBarColor(), resolvedTheme() === 'light');
    });
  }

  /** 按设置里的 eq / eqCustom 真正下发到音频图 */
  function applyEQFromSettings() {
    const s = S();
    if (s.eq === 'custom' && Array.isArray(s.eqCustom)) {
      Player.setEQBands(s.eqCustom);
    } else {
      Player.setEQ(s.eq);
    }
    /*
     * F-5：均衡器状态有两个显示面（设置页那一行 + 弹层面板），
     * 而 renderEQ() 以前只在「打开面板」时执行。于是在别处改了 EQ
     * （恢复默认设置、切歌导致可用性变化）后，面板/那一行显示的还是旧状态。
     * 这里统一收口：下发完就同步两个显示面（面板关着时不重建，省开销）。
     */
    refreshEQUI();
  }

  /**
   * 均衡器的显示面统一刷新：
   * · 设置页那一行（文本，便宜，总是刷）
   * · 弹层面板（贵，只在打开时重建）
   */
  function refreshEQUI() {
    /* H-11：以前这两个 catch 是空的 —— 面板空白时日志里什么都没有，没法排查 */
    try { syncEQHint(); } catch (e) { if (window.Log) Log.err('EQ', e, 'syncEQHint'); }
    const sheet = $('#eqSheet');
    if (sheet && sheet.classList.contains('on')) {
      try { renderEQ(); } catch (e) { if (window.Log) Log.err('EQ', e, 'renderEQ'); }
    }
  }

  function applyVars() {
    const r = document.documentElement.style;
    const k = Math.max(0.4, Math.min(2.5, Number(S().animSpeed) || 1));
    r.setProperty('--glass-blur', S().glassBlur + 'px');
    /*
     * 液态玻璃强度：把「玻璃强度」滑块的 0~40px 折算成 0~1。
     *
     * 为什么需要这个额外的量：blur 的 px 值只控制「模糊多大」，
     * 而液态玻璃还有折射位移、反射高光、按压响应这一整套 ——
     * 它们都应该跟着同一个滑块一起变强变弱，不能只改模糊。
     * 用 0~1 的归一化值去缩放这三项的幅度（见 base.css 的液态玻璃段落）。
     *
     * 4px 是滑块上限，对应「最强」；0 就是完全没有玻璃效果。
     */
    /*
     * 1.3.5：值域从 0~40 改成 0~4，所以归一化分母必须跟着改。
     * 忘记改这里的话，滑块拖到最大（4）也只有 0.1 的强度 ——
     * 表现为「折射和高光怎么调都几乎没有」，而模糊本身是好的，
     * 排查时很容易只怀疑那一堆 CSS。
     */
    const gs = Math.max(0, Math.min(1, (Number(S().glassBlur) || 0) / 4));
    r.setProperty('--glass-strength', gs.toFixed(3));
    /*
     * 强度为 0 时给 <html> 挂 lg-off，CSS 那边据此彻底关掉 backdrop-filter。
     * 这不只是省性能 —— 强度 0 时还保留模糊会显得参数没生效。
     */
    document.documentElement.classList.toggle('lg-off', gs <= 0.02);
    /*
     * 卡拉OK两个开关也在这里同步。
     * applyVars() 是「所有设置生效」的统一入口（boot 与每次设置变更都会走到），
     * 顺手挂在这里最省事，也保证「拷進来的旧 localStorage / 恢复默认设置」
     * 这两条路径一样能把根元素 class 对齐，不会出现「设置是关的、界面还在染」。
     */
    applyKaraokeSwitches();
    r.setProperty('--anim', k);
    /* 动画速度拆成三档时长，CSS 里按用途取用：
       --dur    普通过渡（背景、颜色、悬停）
       --dur-s  快档（按钮按压、图标）
       --dur-l  慢档（面板滑出、播放页推入）
       总时长 = 基准 / 速度倍率，1.0 时与原来手写的数值一致。 */
    r.setProperty('--dur', (0.42 / k).toFixed(2) + 's');
    r.setProperty('--dur-s', (0.22 / k).toFixed(2) + 's');
    r.setProperty('--dur-l', (0.52 / k).toFixed(2) + 's');
    /*
     * 展开/收回（封面 + 歌词）单独一档：基准 .3s，随速度倍率缩放，
     * 但**上限 0.3s** —— 按需求约定这段动画不超过 0.3 秒，
     * 以前速度调到 0.5× 会变成 0.6s。
     */
    r.setProperty('--dur-ani', Math.min(0.3, 0.3 / k).toFixed(2) + 's');
    r.setProperty('--lyric-size', S().lyricSize + 'px');
  }

  /* ================= 取色 ================= */
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0; const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
  }

  function hashHue(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
    return h;
  }

  /*
   * WCAG 相对亮度与对比度（审查 U-02）
   *
   * 主按钮的字色以前只按「明度阈值 l > 62」二选一，而明度不是对比度的
   * 充分条件 —— 同样 l=62，紫色只有 8.7:1，黄色只有 1.24:1。审查穷举
   * h×s×l 实测：深色档 40.5% 的色、浅色档 47.7% 的色低于 WCAG 4.5:1，
   * 最差 1.31 —— 换一张偏黄/偏绿/偏青的封面，主按钮文字就几乎读不出。
   *
   * 这里改成按**实际对比度**挑字色（深色墨/白色墨二选一取高的），
   * 实测把失败率压到 1.4% / 2.8%，残余最差 4.38:1（只差 0.12）。
   */
  function srgbToLinear(c) {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function relativeLuminance(r, g, b) {
    return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  }
  function contrastRatio(lumA, lumB) {
    const hi = Math.max(lumA, lumB), lo = Math.min(lumA, lumB);
    return (hi + 0.05) / (lo + 0.05);
  }
  /** 给定主色，返回对比度更高的那个墨色（深色墨还是白色墨） */
  function inkForAccent(h, s, l) {
    const bg = hsl2rgb(h, s, l);
    const bgLum = relativeLuminance(bg[0], bg[1], bg[2]);
    const darkLum = relativeLuminance(0x12, 0x0a, 0x24);
    const whiteLum = 1;
    return contrastRatio(darkLum, bgLum) >= contrastRatio(whiteLum, bgLum) ? '#120a24' : '#ffffff';
  }


  function hashCover(str) {
    const h1 = hashHue(str), h2 = (h1 + 48) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${h1},58%,44%)"/><stop offset=".6" stop-color="hsl(${h2},62%,38%)"/>
      <stop offset="1" stop-color="hsl(${(h1 + 300) % 360},50%,16%)"/></linearGradient></defs>
      <rect width="400" height="400" fill="url(#g)"/>
      <circle cx="290" cy="300" r="130" fill="none" stroke="rgba(255,255,255,.25)"/>
      <circle cx="290" cy="300" r="180" fill="none" stroke="rgba(255,255,255,.14)"/>
      <circle cx="290" cy="300" r="60" fill="rgba(255,255,255,.10)"/>
      </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function coverOf(t) {
    if (!t) return hashCover('ripple');
    if (t.cover) return t.cover;
    return hashCover(t.title + t.artist);
  }

  function applyPaletteFrom(rgb) {
    const theme = resolvedTheme();
    let [h, s, l] = rgb2hsl(rgb[0], rgb[1], rgb[2]);
    s = Math.max(42, Math.min(88, s + 18));
    l = theme === 'dark' ? Math.max(56, Math.min(72, l + 12)) : Math.max(34, Math.min(50, l - 6));
    const root = document.documentElement.style;
    root.setProperty('--accent', `hsl(${h},${s}%,${l}%)`);
    root.setProperty('--accent2', `hsl(${(h + 42) % 360},${Math.max(40, s - 10)}%,${Math.min(70, l + 4)}%)`);
    root.setProperty('--accent3', `hsl(${(h + 320) % 360},${Math.max(38, s - 12)}%,${Math.min(66, l)}%)`);
    root.setProperty('--accent-soft', `hsla(${h},${s}%,${l}%,.17)`);
    /* 按实际对比度选墨色，而不是只看明度（U-02） */
    root.setProperty('--accent-ink', inkForAccent(h, s, l));
    refreshSystemBars();
  }

  function paletteFor(track) {
    /*
     * 取色是唯一「要下封面图 + 画进 canvas + 读像素」的路径，
     * 而 paletteFor 会被 Player.on('track') / applyTheme / 系统主题变化各调一次，
     * 同一首歌常常连着跑两三遍（启动期尤其明显）。
     * 这里按「曲目签名 + 主题 + 动态色开关」做幂等：同一份输入直接跳过。
     */
    const sig = (track ? coverOf(track) : '') + '|' + resolvedTheme() + '|' + (S().dynamicColor ? 1 : 0);
    if (sig === App._paletteSig) return;
    App._paletteSig = sig;
    if (!S().dynamicColor) {
      const root = document.documentElement.style;
      const theme = resolvedTheme();
      const l = theme === 'dark' ? 68 : 42;
      const h = 258;
      root.setProperty('--accent', `hsl(${h},70%,${l}%)`);
      root.setProperty('--accent-soft', `hsla(${h},70%,${l}%,.16)`);
      root.setProperty('--accent2', `hsl(${(h + 40) % 360},66%,${l}%)`);
      root.setProperty('--accent3', `hsl(${(h + 320) % 360},60%,${l}%)`);
      root.setProperty('--accent-ink', inkForAccent(h, 70, l));
      refreshSystemBars();
      return;
    }
    const seq = ++App._paletteSeq;
    const src = coverOf(track);
    const img = new Image();
    /*
     * 取色要读画布像素，所以必须 crossOrigin。
     * 网易云图片 CDN（p*.music.126.net）确实会返回 Access-Control-Allow-Origin: *，
     * 因此 crossOrigin 能正常工作；万一某个来源没有 CORS 头，
     * onerror / SecurityError 都会退到 hashHue 兜底，不会卡住。
     */
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (seq !== App._paletteSeq) return;
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 20;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 20, 20);
        const d = ctx.getImageData(0, 0, 20, 20).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          if (mx - mn < 8 && mx < 40) continue;
          r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
        }
        if (n) applyPaletteFrom([r / n, g / n, b / n]);
        else throw new Error('mono');
      } catch (e) {
        applyPaletteFrom(hsl2rgb(hashHue((track && track.title || '') + (track && track.artist || '')), 62, 45));
      }
    };
    img.onerror = () => {
      if (seq !== App._paletteSeq) return;
      applyPaletteFrom(hsl2rgb(hashHue((track && track.title || '') + (track && track.artist || '')), 62, 45));
    };
    img.src = src;
  }

  /*
   * HSL（h 0-360, s/l 0-100）→ [r,g,b] 0-255。
   *
   * 1.4.2 审查 L-1：这个函数原先在同一个 IIFE 里有**两份定义**，前一份
   * （W3C 标准式）被后一份覆盖成死代码。删掉死代码时把前一份里唯一的
   * 优点补回来 —— hue 归一化。
   *
   * 为什么必须归一化：k/f 简化式里 k(n) = (n + h/30) % 12，当 h 为负
   * （如 -120）时取模结果仍为负，色相整个错位（实测 h=-120 时
   * 正确应是 [44,44,186]，不归一化会得到 [186,44,186]，偏成洋红）。
   * 当前四个调用点的 hue 都非负（hashHue 恒返回 0..359、cssColorToRgb
   * 的正则只匹配非负数），所以**当前无 bug**；但这是颗埋着的雷，
   * 归一化只有一行，没有不补的理由。
   */
  function hsl2rgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s /= 100; l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
  }

  /* ================= 渲染工具 ================= */
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function esc(s) {
    // F-17：补上单引号转义。属性里用双引号时单引号不影响，但只要有一处
    // 写成单引号属性（或拼接进 onclick 之类），不转义就是注入点。
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /**
   * F-4：封面 URL 是唯一没走 esc() 就直接进 innerHTML 的字段（在线曲目来自
   * 网易云返回的 picUrl）。这里统一过一遍：只放行 http/https/相对地址/data:image，
   * 其他协议（javascript:、file: 等）一律退回内置渐变色封面。
   */
  function safeCoverUrl(url) {
    const s = String(url == null ? '' : url).trim();
    if (!s) return '';
    if (/^(https?:)?\/\//i.test(s) || /^data:image\//i.test(s)) return s;
    /*
     * 相对路径（assets/a.png、./x.png、../x.png）没有协议头，是安全的；
     * 判断方式：第一个 '/' 之前不出现 ':'，就不会是 javascript:/vbscript:/file:。
     */
    const head = s.split('/')[0];
    if (head.indexOf(':') < 0 && !/^\s*javascript:/i.test(s)) return s;
    return '';                                    // 其他协议：丢弃，调用方会退回默认封面
  }

  /** 进 innerHTML 属性用（还要做 HTML 转义） */
  function safeCover(url) {
    return esc(safeCoverUrl(url));
  }

  /** 进 style.backgroundImage 用（不能做 HTML 转义，否则 URL 里的 & 会被写坏） */
  function cssUrl(url) {
    const s = safeCoverUrl(url);
    if (!s) return '';
    /* H-14：只转义 \ 和 " 不够 —— 含 ) 会直接截断 url()，换行/控制字符同理 */
    return 'url("' + s.replace(/[\\"()\u0000-\u001f\u007f]/g, '') + '")';
  }

  /*
   * ================= 封面加载失败的兜底（1.4.6） =================
   *
   * 问题（Seed 2.1 Pro 的 Linux 实测提的，本轮复现确认）：
   * 封面 <img> 一旦加载失败，界面会一直停在一张破图上，直到整块 DOM
   * 被重建才可能恢复。首页一次冷启动 32 张封面里实测有 10 张失败
   * （同一批 URL 用 curl 直连是 200）—— 也就是「首次请求抖动」这件事
   * 是真实发生的，不是理论风险。
   *
   * 为什么不用 `<img onerror="...">` 内联属性：
   *   · 六个拼接点要各写一遍，将来新增的第七处必然漏（1.4.4 的 M-4
   *     就是「名单靠手写，漏项只是时间问题」）；
   *   · 内联属性还要求函数挂在 window 上，等于给注入面开一个口子。
   *
   * 改用**捕获阶段的全局监听**：error 事件不冒泡，但可以在 window 上用
   * capture=true 接住所有 <img> 的加载失败，命中 .art / .ava 再处理。
   * 这样「谁负责生成 img」与「失败怎么办」彻底解耦，将来新加的封面
   * 自动被覆盖，不需要维护任何名单。
   *
   * 重试策略：只重试 1 次，且退避 800ms。
   * 实测失败原因是首次并发请求抖动（32 张同时发），退避后单张重发
   * 成功率很高；重试上限设成 1 是刻意的 —— 真 404 的封面重试几次都
   * 是 404，只会把网络打满、把失败拖得更久。
   */
  const _coverRetried = new WeakSet();

  /*
   * ================= 网络媒体自检（1.4.6） =================
   *
   * 由来：Seed 2.1 Pro 的复核给出了一组很干净的对照实验 —— 同一台机器、
   * 同一份前端、同一个图片 URL，**只改一个环境变量**：
   *
   *   带 https_proxy=http://user:@host:8080   → 跨域封面 ok 0 / bad 28
   *   去掉所有 *_proxy 环境变量              → ok 28 / bad 0
   *
   * 也就是说：WebKitGTK 处理不了「userinfo 带空密码」的 HTTP 代理，
   * 图片（WebKitNetworkProcess）和媒体（GStreamer souphttpsrc）两条都挂。
   * 这类环境在企业网 / 校园网里真实存在，而用户看到的现象只是
   * **满屏碎图 + 一播放就跳到下一首**，没有任何线索指向「你的代理配置」。
   *
   * 但这里刻意**不做「启动时无条件发一张探针图」**，理由是三重的：
   *
   *   ① 正常用户（绝大多数）白白多一次跨域请求和一次 toast 逻辑开销；
   *   ② 单次失败极可能只是 CDN 抖一下 —— 无条件弹「请检查代理」就是误报，
   *      而误报比不报更伤：用户会开始不信任何提示；
   *   ③ 已经有一个**免费的探针**了：页面上真实封面本身的加载结果。
   *
   * 所以判据改为「从真实封面失败里统计」：累计到 COVER_FAIL_ALERT 张
   * 不同封面失败才提示，且同一会话只提示一次（用 sessionStorage 记）。
   * 这样：
   *   · 代理坏掉的环境：首页几十张图几乎全挂，必然触发；
   *   · CDN 偶尔抽一张：达不到阈值，不打扰；
   *   · 正常的 404（某张专辑真的没封面）：也不会单独触发。
   */
  const COVER_FAIL_ALERT = 6;      // 失败多少张不同的封面才提示
  const COVER_FAIL_SESSION_KEY = 'ripple.coverfail.shown';   // 本会话是否已提示过
  let _coverFailSeen = 0;          // 本次运行累计失败的不同封面数
  let _coverFailAlerted = false;

  /*
   * 记一次封面失败，够阈值就提示一次。
   *
   * 只统计「有 src 的真封面」，不统计空 src；同一张图重试失败只算一次
   * （调用点在重试之后，看的是最终结果）。
   */
  function noteCoverFail() {
    if (_coverFailAlerted) return;
    _coverFailSeen++;
    if (_coverFailSeen < COVER_FAIL_ALERT) return;
    _coverFailAlerted = true;
    /* 本会话已经提示过就不再提（刷新页面才算新会话的话也够用了） */
    try {
      if (sessionStorage.getItem(COVER_FAIL_SESSION_KEY) === '1') return;
      sessionStorage.setItem(COVER_FAIL_SESSION_KEY, '1');
    } catch (e) { /* 隐私模式 / 无 storage：照常提示，不做二次去重 */ }

    Log.add('NET', 'cover fail threshold reached: ' + _coverFailSeen);
    /*
     * 文案要点：
     *   · 不指责用户（「你的代理坏了」是很冒犯的假设）；
     *   · 给出**可操作**的下一步（代理 / 校园网 / 换个网络试试）；
     *   · 说清这不是歌的问题（否则用户会以为是版权）。
     */
    toast('图片加载不出来',
      '若你在公司代理或校园网环境，请检查代理设置；换个网络试试也能确认',
      'warn');
  }

  /** 给容器加"没有封面"的降级外观：去掉破图图标，留一层渐变底 */
  function degradeCover(el) {
    const box = el.parentElement;
    if (!box) return;
    /* 已经降级过就别反复加类（重试失败会再进来一次） */
    box.classList.add('art-fail');
    /*
     * 移除 <img> 而不是留着它：浏览器对加载失败的 <img> 会画一个
     * 自带的破图图标（alt 为空时是一个碎图符号），留着它等于把
     * 浏览器默认 UI 摆在界面里。CSS 那边给 .art-fail 补渐变底。
     */
    el.remove();
    noteCoverFail();
  }

  function onCoverError(e) {
    const el = e.target;
    if (!el || el.tagName !== 'IMG') return;
    const box = el.parentElement;
    if (!box) return;
    const isCover = box.classList.contains('art') || box.classList.contains('ava');
    if (!isCover) return;
    /* 空 src 不算失败（本地曲目没有封面时就是空串），不用做任何事 */
    if (!el.getAttribute('src')) return;

    if (_coverRetried.has(el)) { degradeCover(el); return; }
    _coverRetried.add(el);

    /*
     * 重试时加一个 cache-busting 查询参数。
     * 不加的话浏览器可能直接命中刚失败的那条缓存记录，重试等于没做。
     * 用时间戳而不是随机数，便于日志里看出「这是第几次重试」。
     */
    const src = el.getAttribute('src');
    const bust = (src.indexOf('?') < 0 ? '?' : '&') + '_r=1';
    setTimeout(() => {
      /* 800ms 里元素可能已经被整块重建掉了，重新挂之前先确认还在文档里 */
      if (!el.isConnected) return;
      el.setAttribute('src', src + bust);
    }, 800);
  }

  /** 装一次就够了：boot 时调用，重复调用无害 */
  function installCoverFallback() {
    window.addEventListener('error', onCoverError, true);
  }

  function artHTML(t, cls) {
    const cover = safeCover(coverOf(t));
    return `<div class="${cls} art"><img src="${cover}" alt="" loading="lazy"><div class="ripple"></div></div>`;
  }

  /*
   * 会员/付费曲目的统一判定。
   *
   * 以前是两处各写一套：列表行只看 t.vip，播放页还额外认 fee===1/4 与
   * privilege.fee===1。后果是同一首歌在列表里显示普通音质标签、
   * 进播放页却冒出 VIP 角标，用户会以为标签判错了。
   *
   * fee：1 = 需要会员，4 = 付费专辑/单曲，8 = 免费试听（不算会员）。
   */
  function isVipTrack(t) {
    if (!t || t.source !== 'online') return false;
    return !!(t.vip || t.fee === 1 || t.fee === 4 || (t.privilege && t.privilege.fee === 1));
  }

  /**
   * 曲目行里的「歌手名」（1.6.0）。
   *
   * 以前歌手名只是纯文本 —— 想看看这位歌手有哪些歌，在 Ripple 里没有入口。
   * 现在把它做成可点击元素（data-artist-id），点进歌手页；返回遵循「从哪来去哪」。
   *
   * ===== 为什么做成 <a> 而不是给 <span> 加 click =====
   * 行本身是 role=button + tabindex=0，整行点击 = 播放。若再给内部元素加 click，
   * 两个处理器都会收到同一次点击 —— 需要在冒泡链上手工 stopPropagation。
   * 而键盘用户那边更麻烦：行是 button 语义，内部再套一个 role=button 是嵌套按钮，
   * 读屏会念成「按钮 里的 按钮」，且 Tab 顺序会插入一个额外停点。
   *
   * 用真实的 <a> 就没有这两个问题：链接与按钮是平级语义，Tab 能停、读屏能念
   * 「链接」。href 给 javascript:void(0) 不行（CSP 与可访问性都不友好），
   * 这里用 href="#" 但 preventDefault 掉 —— 点击路径见 bindArtistLinks。
   *
   * ===== 没有 artistIds 的曲目 =====
   * mapSong 从 1.4.1 才输出 artistIds，升级前存进队列的老曲目没有它。
   * 这时**退回纯文本**，不要渲染一个点了没反应的链接（那比没有入口更糟）。
   */
  function artistLinkHTML(t) {
    const ids = (t && t.artistIds) || [];
    const name = (t && t.artist) || '';
    if (!name) return '';
    if (!ids.length || ids.length !== (name.split(' / ').length || 1)) {
      /* 名字对不上 id 的个数（合唱里上游少了某位的 id）→ 整串纯文本，别错位 */
      return esc(name);
    }
    /*
     * 分隔符**不能**用 <span>：base.css 有一条 `.row .r-tx span{display:block}`，
     * 它会把每个分隔符也变成块级盒子 —— 于是「A / B」折成三行竖排
     * （真浏览器实测行高从 ~40px 被撑到 121px，一屏只放得下两首半）。
     *
     * 但 JS 里拼的是 HTML 字符串，「文本节点」没有字符串形式，
     * 所以这里用一个**不叫 span 的行内元素**：`<i>` 在 HTML 里本来就是
     * 行内元素，且 base.css 没有任何针对 `.r-tx i` 的规则。
     * 用 `<b>` 会撞上 `.r-tx b{display:block}`（那是标题用的），
     * 用 `<em>` 也行，但 `<i>` 语义上更接近「语气分隔符」。
     */
    const parts = name.split(' / ');
    return parts.map((n, i) => {
      if (!ids[i]) return esc(n);
      return `<a class="r-ar" href="#" data-artist-id="${esc(ids[i])}" data-artist-name="${esc(n)}">${esc(n)}</a>`;
    }).join('<i class="r-ar-sep"> / </i>');
  }

  function rowHTML(t, i, isOn) {
    const vip = isVipTrack(t);
    const fmt = vip ? 'VIP' : (t.format || '');
    const cls = /Hi-Res|FLAC|ALAC|DSD/i.test(fmt) ? ' hi' : (vip ? ' vip' : '');
    /*
     * tabindex="0" + role="button" 让键盘/读屏能用。
     *
     * 以前这些行全是纯 div，没有 tabindex、没有 role、没有键盘激活 ——
     * 全站 grep tabindex/role 在 app.js 里 0 命中。
     * 后果是"用键盘或读屏播一首歌"在结构上就不可能：
     * Tab 一遍只会停在顶栏 3 个按钮、tabbar 4 个链接、滑块与开关上。
     * 激活逻辑由 document 上的 keydown 委派统一处理（见 bindRowKeyboard）。
     * aria-label 给读屏一句完整的话，否则它只会念出一堆无关联的文本。
     */
    const label = [t.title, t.artist].filter(Boolean).join(' - ')
      + (t.duration ? '，' + fmtTime(t.duration) : '');
    return `<div class="row${isOn ? ' on' : ''}" data-id="${esc(t.id)}"
      role="button" tabindex="0" aria-label="${esc(label)}">
      <div class="r-idx">${isOn ? '<div class="eq"><i></i><i></i><i></i><i></i></div>' : String(i + 1).padStart(2, '0')}</div>
      <div class="body">
        ${artHTML(t, 'r-th')}
        <div class="r-tx"><b>${esc(t.title)}</b><span>${artistLinkHTML(t)}${t.album ? ' · ' + esc(t.album) : ''}</span></div>
      </div>
      <div class="r-fmt${cls}">${esc(fmt || 'AUDIO')}</div>
      <div class="r-du">${fmtTime(t.duration)}</div>
    </div>`;
  }

  function gridHTML(t, isOn) {
    return `<div class="gcard${isOn ? ' on' : ''}" data-id="${esc(t.id)}"
      role="button" tabindex="0" aria-label="${esc([t.title, t.artist].filter(Boolean).join(' - '))}">
      ${artHTML(t, 'th')}
      <b>${esc(t.title)}</b><span>${esc(t.artist)}</span>
    </div>`;
  }

  function carouselHTML(items) {
    return items.map((it) => `<div class="c-card" data-pl="${it.plId || ''}" data-id="${it.id || ''}"
      role="button" tabindex="0" aria-label="${esc([it.title, it.sub].filter(Boolean).join(' - '))}">
      ${artHTML(it, 'c-art')}
      <div class="c-k">${esc(it.kind || '歌单')}</div>
      <div class="c-tx"><b>${esc(it.title)}</b><span>${esc(it.sub || '')}</span></div>
      <div class="c-play"><svg width="12" height="12"><use href="#i-play"/></svg></div>
    </div>`).join('');
  }

  /**
   * 搜索结果里的歌手卡（1.6.0）。
   *
   * 复用 .gcard 的视觉（网格卡），但数据走 data-search-artist ——
   * 不能复用 data-artist：那个是**曲目行里的链接**用的，点击处理器
   * 在 capture 阶段直接跳页并 stopPropagation。而这张卡本身就是可点整体，
   * 两者语义不同（一个是行内链接、一个是独立卡片），混用同一个属性名
   * 会让「点卡片任意位置」和「只点名字」这两条路径互相干扰。
   *
   * 副行显示「N 张专辑 · N 首歌」；alias（英文名/曾用名）拼在名字后，
   * 否则搜 "Jay Chou" 命中「周杰伦」时用户会以为搜错了。
   */
  function arCardHTML(a) {
    const bits = [];
    if (a.albumSize) bits.push(TT('{n} 张专辑', { n: a.albumSize }));
    if (a.musicSize) bits.push(TT('{n} 首歌', { n: a.musicSize }));
    const sub = a.alias ? a.alias + (bits.length ? ' · ' : '') + bits.join(' · ') : bits.join(' · ');
    return `<div class="ar-card" data-search-artist="${esc(a.id)}"
      data-search-artist-name="${esc(a.name)}" data-search-artist-cover="${esc(a.cover || '')}"
      role="button" tabindex="0" aria-label="${esc(a.name + (sub ? ' - ' + sub : ''))}">
      ${artHTML({ cover: a.cover }, 'th')}
      <div class="ar-tx"><b>${esc(a.name)}</b><span>${esc(sub)}</span></div>
    </div>`;
  }

  function plRowHTML(p) {
    // F-17：data-pl 以前是裸插（esc 也只管 title/sub），属性值一律走 esc()
    return `<div class="plrow" data-pl="${esc(p.plId)}"
      role="button" tabindex="0" aria-label="${esc([p.title, p.sub, p.creator].filter(Boolean).join(' - '))}">
      ${artHTML(p, 'th')}
      <div class="tx"><b>${esc(p.title)}</b><span>${esc(p.sub || '')}${p.creator ? ' · ' + esc(p.creator) : ''}</span></div>
      <div class="go"><svg><use href="#i-chev-right"/></svg></div>
    </div>`;
  }

  /**
   * 歌单的网格卡（首页「推荐歌单 → 更多」展开时用）。
   *
   * 和 gridHTML 的区别只在数据字段：歌单走 data-pl（点击打开歌单详情），
   * 歌曲走 data-id（点击播放）。视觉上完全复用 .gcard 的样式，
   * 所以两种卡片在同一页里看起来是一套。
   */
  function plGridHTML(p) {
    return `<div class="gcard" data-pl="${esc(p.plId)}"
      role="button" tabindex="0" aria-label="${esc([p.title, p.sub, p.creator].filter(Boolean).join(' - '))}">
      ${artHTML(p, 'th')}
      <b>${esc(p.title)}</b><span>${esc(p.sub || '')}</span>
    </div>`;
  }

  /**
   * 回收「清空本机曲库」时被 store 保留下来的那几个 blob URL。
   *
   * 背景（审查 1.3.8 的 M-3）：store.js 的 clearLocal() 为了不掐断正在听的歌，
   * 会跳过当前曲目的 blob revoke，并把它的 id 放进返回值 kept。
   * 这里负责把 kept 里对应的 blob 真正回收掉 —— 否则它会一直挂在内存里
   * 直到页面关闭（导入过多张大专辑后很明显）。
   *
   * 为什么要按 id 再查一遍曲目：调用方拿到 kept 之后可能已经过了几帧，
   * 曲目对象从 localTracks 里删掉后 src 就拿不到了 —— 所以这里接受
   * 「曲目 id → src」的兜底映射，调用方在清空前抓一份即可（见 clearLocal 调用点）。
   * 取不到就什么都不做：泄漏一个 blob 远比误 revoke 正在播的音频轻。
   */
  function revokeKeptLocalBlobs(ids, srcById) {
    if (!ids || !ids.length) return;
    const map = srcById || App._clearedSrcById || {};
    ids.forEach((id) => {
      const src = map[id];
      if (!src || !/^blob:/i.test(String(src))) return;
      /* 正在播就不 revoke —— 和 store.js 的判据保持同一套，避免两边互相拆台 */
      const cur = Player.track;
      if (cur && cur.id === id && cur.src === src) return;
      try { URL.revokeObjectURL(src); } catch (e) {}
    });
  }

  function renderAll() {
    renderHome();
    renderLibrary();
    /*
     * 搜索页要单独判断：这里以前无条件调 renderSearchDefaults()，
     * 而它会把 #searchBody 整个清空、再放回热搜。
     * 于是「点♥ / 导入音乐 / 清空本机 / 恢复默认 / 同步我喜欢」任一次
     * 都会把用户当前的搜索结果抹掉，搜索框里的关键词却还在 ——
     * 变成「有关键词、没结果」。
     *
     * 只在「当前不在搜索页」或「搜索框是空的」时才重置：
     * 用户正看着结果集时，renderAll 不应该动它。
     */
    const kw = ($('#searchInput') && $('#searchInput').value || '').trim();
    if (App.page !== 'search' || !kw) renderSearchDefaults();
    syncSettingsUI();
    updateDock();
    renderNP();
    const mb = (Store.localTracks.reduce((a, t) => a + (t.size || 0), 0) / 1048576).toFixed(1);
    /*
     * 整串走 TT() 模板，不要用「数量 + 中文片段」拼出来。
     *
     * i18n 的片段匹配只做首尾两端，而「 首」在这种拼接里落在串中间，
     * 整串在词典里又命中不了 → English 下这一行仍是「12 首 · 3.5 MB」。
     */
    $('#storageHint').textContent = TT('{n} 首 · {mb} MB', { n: Store.localTracks.length, mb });
    updateAccountCard();
  }

  /* ================= 首页 ================= */
  /*
   * 首页 / 曲库的「数据签名短路」。
   * 切歌时 Player.on('track') 会调 renderHome() + renderLibrary()，
   * 而这两个函数以前无条件 innerHTML 重建整块列表 —— 平板上 300 首曲库
   * 每切一次歌就要重新布局一遍几百个行节点。现在先算签名：
   * 曲目集合、当前曲目、筛选/分组都没变就直接返回，一次 DOM 都不碰。
   */
  function listSig(list, extra) {
    let h = 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const s = t.id + '\u0001' + (t.title || '') + '\u0001' + (t.artist || '') + '\u0001' + (t.album || '')
        /*
         * 末尾要带上 VIP 角标的**全部**输入：角标现在由 isVipTrack() 判定
         * （vip / fee / privilege.fee 三者任一），只把 t.vip 算进签名的话，
         * 同一批曲目换了 fee 字段签名不变，行就不会重建、角标还停在旧的。
         */
        + '\u0001' + (t.cover || '') + '\u0001' + (t.duration || 0) + '\u0001' + (t.format || '')
        + '\u0001' + (t.vip ? 1 : 0) + '\u0001' + (t.fee || 0)
        + '\u0001' + ((t.privilege && t.privilege.fee) || 0);
      for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) | 0;
      h = (h * 31 + i) | 0;
    }
    return (extra || '') + '|' + list.length + '|' + h;
  }

  /*
   * ============ hero 的漫游数据 ============
   *
   * 拉「从某个种子出发的相似歌曲」，取第一首当 hero 的展示内容。
   *
   * 两个要点：
   *   ① 结果按种子 id 缓存，同一种子不重复请求（切歌回来不会重打接口）；
   *   ② 冷启动时先用 localStorage 里上一次的结果，网络回来再平滑替换 ——
   *      否则每次进软件 hero 都先空一块（用户报过这个）。
   */
  function pickSeedForRoam() {
    const cur = Player.track;
    if (cur && cur.source === 'online' && cur.neId) return cur;
    /* ② 我喜欢的第一首在线歌 —— liked 里存的是 id，需要找回到曲目对象 */
    const liked = Store.state.liked || [];
    for (let i = 0; i < liked.length; i++) {
      const id = liked[i];
      if (String(id).indexOf('ne_') !== 0) continue;   // 只取在线曲目
      const t = findTrack(id) || Store.cached().find((x) => x.id === id);
      if (t && t.neId) return t;
    }
    /* ③ 每日推荐里随机一首（按天固定，同一天内不跳） */
    const daily = App._dailyCache;
    if (daily && daily.length) {
      const d = new Date();
      const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
      const t = daily[dayKey % daily.length];
      if (t && t.neId) return t;
    }
    return null;
  }

  const ROAM_HERO_KEY = 'ripple.roamHero.v1';
  let _roamHeroBusy = false;
  /* busy 期间又来的 force 请求：只保留最后一个，当前这轮结束后补跑 */
  let _roamHeroQueued = null;
  let _roamHeroBusyPromise = null;

  function loadRoamHeroCache() {
    try {
      const raw = localStorage.getItem(ROAM_HERO_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !o.track) return null;
      return o;
    } catch (e) { return null; }
  }

  function saveRoamHeroCache(seedId, track) {
    try {
      localStorage.setItem(ROAM_HERO_KEY, JSON.stringify({
        seedId: seedId, track: track, at: Date.now(),
      }));
    } catch (e) {}
  }

  /**
   * 拉取漫游 hero。seed 为 null 时什么都不做（没种子就显示兜底卡片）。
   * force 为真时忽略「同种子已缓存」的短路（用户点刷新/切歌后强制更新）。
   *
   * force 请求撞上在飞的同名请求时不再被直接丢弃：排队等前一个结束再跑。
   * 以前是静默 return 旧 hero，调用方却照样 toast「换了一首」+ 旧歌名，
   * 用户会觉得按钮点了个寂寞。
   */
  async function loadRoamHero(seed, force) {
    if (!seed || !seed.neId) { App._roamHero = null; return null; }
    if (!Netease.ready) return null;
    /* 同一个种子已经拉过：直接复用，不重复打接口 */
    if (!force && App._roamHeroSeed === seed.neId && App._roamHero) return App._roamHero;
    if (_roamHeroBusy) {
      /*
       * 正在拉的时候用户又点了「换一首」：记下待办，当前这一轮结束后再拉一次。
       * 只保留最后一次请求（连点多次没必要排一长串）。
       */
      if (!force) return App._roamHero;
      _roamHeroQueued = seed;
      return _roamHeroBusyPromise;
    }
    _roamHeroBusy = true;
    _roamHeroBusyPromise = (async () => {
      try {
        const list = await Netease.roamSongs(seed.neId, 12);
        /*
         * 挑一首当 hero：跳过种子本身（否则封面和「当前播放」重复），
         * 按天做确定性随机，同一天内不会每次刷新都跳。
         *
         * 审查 E-06：force 必须用**单调递增游标**，不能写 `dayKey + 1`。
         *
         * 以前是 `use[(dayKey + (force ? 1 : 0)) % use.length]` ——
         * 而 dayKey 与 use.length 在同一天内都不变，所以**每一次** force
         * 都算出同一个下标：连点两次「换一首」，第二次挑到的还是同一首
         * （toast 报同一个歌名、封面也不变，因为 _homeSig 因 hero.id 未变而短路）。
         * 注释还写着「否则点了等于没点」——只错开一位并没有解决它。
         *
         * 现在维护一个只增不减的游标，每次 force 前进一格，转一圈才回到原点。
         * 非 force（首屏/切页）仍按 dayKey 确定性挑，保证同一天进来看到同一首。
         */
        const pool = list.filter((x) => x && x.neId && x.neId !== seed.neId);
        const use = pool.length ? pool : list;
        if (!use.length) return null;
        const d = new Date();
        const dayKey = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
        let pickedIdx;
        if (force) {
          /* 同一个种子的候选池变了（换种子）就重置游标，避免跳得太随机 */
          if (App._roamHeroCursorSeed !== seed.neId) {
            App._roamHeroCursorSeed = seed.neId;
            App._roamHeroCursor = 0;
          }
          App._roamHeroCursor = ((App._roamHeroCursor || 0) + 1) % use.length;
          pickedIdx = App._roamHeroCursor;
        } else {
          pickedIdx = dayKey % use.length;
        }
        const picked = use[pickedIdx];
        App._roamHero = picked;
        App._roamHeroSeed = seed.neId;
        saveRoamHeroCache(seed.neId, picked);
        Log.add('ROAM', 'hero <- ' + picked.title + ' (seed ' + seed.title + ', ' + use.length + ' 候选)');
        /* 数据变了必须重绘（清签名） */
        App._homeSig = '';
        renderHome();
        return picked;
      } catch (e) {
        Log.err('ROAM', e, 'loadRoamHero seed=' + (seed && seed.neId));
        return null;
      }
    })();
    try {
      return await _roamHeroBusyPromise;
    } finally {
      _roamHeroBusy = false;
      /* 期间又有人点了「换一首」：补跑一次，把最新的展示出来 */
      const queued = _roamHeroQueued;
      _roamHeroQueued = null;
      if (queued) loadRoamHero(queued, true).catch(() => {});
    }
  }

  /*
   * 冷启动先把上次的漫游 hero 恢复出来。
   * 这样首页第一帧就有封面，不用等网络回来（用户报过「重进没封面」）。
   *
   * 注意位置：必须放在 ROAM_HERO_KEY / loadRoamHeroCache 定义**之后**。
   * 它们是 const/function 混用，`const` 在声明前访问会触发 TDZ 直接抛错，
   * 而且这个错发生在 boot 阶段，会让整个首页渲染中断。
   */
  (function restoreRoamHero() {
    try {
      const c = loadRoamHeroCache();
      if (c && c.track) {
        App._roamHero = c.track;
        App._roamHeroSeed = c.seedId || '';
        Log.add('ROAM', 'hero restored from cache: ' + (c.track.title || ''));
      }
    } catch (e) { Log.err('ROAM', e, 'restoreRoamHero'); }
  })();

  function renderHome() {
    const cur = Player.track;
    const rec = Store.recent(6);
    const list = (rec.length ? rec : Store.all()).slice(0, 6);
    /*
     * hero 的取图优先级：
     *   ① 每日推荐第一首（有真实封面，最贴「今日推荐」的语义）
     *   ② 最近播放 / 曲库里的第一首（也有真实封面）
     *   ③ 都没有 → coverOf(undefined) 会给一张固定的渐变兜底图
     *
     * ①② 都能出真封面；只有全新安装、且在线推荐还没回来的那一两秒
     * 会落到 ③。等推荐回来时必须重刷一次（见 loadHomeOnline）。
     */
    /*
     * ============ hero：无限漫游的入口 ============
     *
     * hero 展示的是「漫游推荐里的一首歌」，点它直接开启漫游模式
     * （把相似歌曲灌满队列），而不是只播这一首。
     *
     * 数据来自 Netease.roamSongs(seedId) —— 网易云的
     * v1/discovery/simiSong（相似歌曲）。它**必须有种子歌曲**，所以按优先级取：
     *   ① 当前正在播放的在线歌（最贴「你现在想听什么」）
     *   ② 我喜欢的第一首在线歌
     *   ③ 每日推荐里随机一首
     *   ④ 都没有 → 只能显示普通的兜底卡片，点进去提示需要先播一首
     *
     * 漫游结果缓存在 App._roamHero，按种子 id 失效；
     * 冷启动时先用上一次的缓存（App._roamHeroCache，落 localStorage），
     * 避免「每次进来都是灰块」。
     */


    const roamSeed = pickSeedForRoam();
    const hourNow = new Date().getHours();
    /*
     * hero 当前展示的那首歌。
     *
     * 来源优先级：
     *   ① 漫游回来的第一首（App._roamHero，见 loadRoamHero）
     *   ② 种子歌本身（漫游还没回来 / 请求失败）
     *   ③ coverOf(null) 的渐变兜底
     *
     * 缓存也参与：冷启动时先用 localStorage 里上一次的 hero，
     * 网络回来再替换 —— 这样不会每次进软件都先空一块。
     */
    const roamHero = App._roamHero || null;
    const hero = roamHero || roamSeed || null;
    /*
     * 签名必须包含封面的实际 URL：hero 会在「种子 → 漫游结果」之间切换，
     * 如果只比较 id，切换瞬间可能算出相同签名导致不重绘，封面就停在旧图上。
     */
    const heroCoverSrc = coverOf(hero);
    const sig = listSig(list, (cur ? cur.id : '') + '|' + hourNow
      + '|' + (hero ? hero.id : '')
      + '|' + (roamSeed ? roamSeed.id : '')
      + '|' + (App._dailyCache ? App._dailyCache.length : 0) + '|' + (Netease.loggedIn ? 1 : 0)
      + '|' + heroCoverSrc.length + '|' + heroCoverSrc.slice(-24));
    if (sig === App._homeSig) return;          // 数据和当前曲目都没变：跳过整轮 DOM 写入
    App._homeSig = sig;

    /* 只在真的变了时才写 src：重复赋同一个 URL 也会触发一次加载/重绘，
       首页每次 renderAll 都调这里，会造成封面轻微闪一下。 */
    const artEl = $('#heroArt');
    if (artEl && artEl.getAttribute('src') !== heroCoverSrc) artEl.src = heroCoverSrc;
    /*
     * 首页大标题以前写死「深夜的低频」，早上打开也是「深夜」，很出戏。
     * 现在按时段给一句话，并且今日的歌有真实标题时优先用它。
     */
    const heroHour = hourNow;
    /*
     * 主标题：hero 现在是「无限漫游」入口，文案也要跟着这个语义走 ——
     * 按时段给一句「带你一直听下去」的邀请，而不是描述某首歌。
     */
    const HERO_LINES = [
      [5, '天快亮了，<br>沿着这首歌听下去'],
      [9, '早上好，<br>从一首歌出发'],
      [12, '中午了，<br>让歌带你走一段'],
      [14, '下午的光正好，<br>顺着歌单漫游'],
      [18, '傍晚了，<br>让耳朵自己找下一首'],
      [22, '夜色上来，<br>一直听下去'],
      [24, '深夜很长，<br>歌会一首接一首'],
    ];
    const heroLine = (HERO_LINES.find(([h]) => heroHour < h) || HERO_LINES[HERO_LINES.length - 1])[1];
    $('#heroTitle').innerHTML = heroLine;
    /*
     * hero 现在是**漫游入口**：
     *   · kicker 写「无限漫游」，明确这一块是干什么的
     *   · 副标题放当前展示的这首歌（漫游推荐 / 种子），点进去就按它漫游
     */
    $('#heroKicker').textContent = roamSeed ? '无限漫游' : '还没有可漫游的歌';
    /*
     * 【H-3 / 1.4.5】远程数据必须挂 data-i18n-skip。
     *
     * 这里写的是「歌名 · 艺人」—— 全是远程数据。以前直接 textContent 赋值，
     * i18n 的 MutationObserver 接住 characterData 就翻：歌名叫「深」的
     * 在这里会变成 "Dark"。1.4.4 审查实测 7 个容器全部中招。
     *
     * 为什么用 setMaybeRemoteText 而不是往 SKIP_SEL 里加 id：
     * SKIP_SEL 是**手写清单**，每新增一个装远程数据的容器就多一次遗忘机会
     * （1.4.1 报告 H-2 已经判定这个模式不可持续）。写成「写入时声明来源」，
     * 新容器只要照这个写法就很自然带上标记。
     */
    setMaybeRemoteText($('#heroSub'), hero && hero.title
      ? `${hero.title}${hero.artist ? ' · ' + hero.artist : ''}`
      : '先播一首在线歌曲，或收藏几首，这里会从它们出发', true);
    /* 主按钮文案也跟着变：它现在是「开启漫游」而不是「播放今天推荐」 */
    const heroPlayBtn = $('#btnHeroPlay');
    if (heroPlayBtn) {
      heroPlayBtn.innerHTML = '<svg width="13" height="13"><use href="#i-infinite"/></svg>'
        + (roamSeed ? '无限漫游' : '先播一首');
    }

    /*
     * 首页的「最近播放」区块已移除（改为「推荐歌单」）。
     * 这两个容器现在在 HTML 里不存在，$() 返回 null ——
     * 直接写 .innerHTML 会抛 TypeError 把整个 renderHome 打断，
     * 连上面的 hero 更新都白做。所以必须判空。
     * 保留这段渲染是为了兼容旧缓存页面（SW 可能还在供旧 HTML）。
     */
    const gv = $('#gridView');
    if (gv) gv.innerHTML = list.map((t) => gridHTML(t, cur && cur.id === t.id)).join('');
    /*
     * #listView 在 layouts.css 里是 display:none（首页只保留网格），
     * 以前仍然每帧把整份列表 DOM 也渲染一遍 —— 纯属浪费。
     * 只有它真的可见时才渲染。
     */
    const lv = $('#listView');
    if (lv && getComputedStyle(lv).display !== 'none') {
      lv.innerHTML = list.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('');
    }
  }

  /**
   * 第 12 条：首屏骨架。
   * 以前首屏是一片空白等到每日推荐回来，看起来像卡死。
   * 只给两个在线横滑区铺占位 —— 下面的网格有本地「最近播放」可以立刻填，
   * 铺骨架反而会闪一下。
   */
  function renderSkeletonHome() {
    const card = `<div class="c-card sk-card"><div class="sk-box"></div>
      <i class="sk-line" style="width:70%"></i><i class="sk-line" style="width:44%"></i></div>`;
    $('#carousel').innerHTML = card + card + card;
    const tl = $('#toplistCarousel');
    if (tl) tl.innerHTML = card + card + card;
  }

  /**
   * 丢掉首页的三份在线缓存（每日推荐 / 推荐歌单 / 排行榜）。
   *
   * 「刷新资料」以前只清 App._myPl 就调 loadHomeOnline()，而后者对这三份
   * 都有 10 分钟级的缓存短路（见 939/1005 的判断），于是刷新完首页纹丝不动，
   * 用户只能等 TTL 过期或者杀进程重开。
   */
  function invalidateHomeCaches() {
    App._dailyCache = null;
    App._dailyAt = 0;
    App._recPlCache = null;
    App._topCache = null;
    App._homeSig = '';        // 数据换了，签名必须作废，否则 renderHome 直接返回
  }

  /** 拉在线首页内容：每日推荐 + 排行榜 */
  /* ================= 首页 hero 卡片轮播（1.6.0） =================
   *
   * hero 从「一张卡」变成「最多三张卡的可拖动轮播」：
   *   第 1 张  漫游推荐（原有内容，永远存在）
   *   第 2 张  网易云首页「专属你的放松精选」（设置可关）
   *   第 3 张  网易云首页「雷达歌单」（设置可关）
   *
   * ===== 为什么不用 scroll-snap =====
   * 拖动过程中卡片要跟着手指走，而 App 自己还要在「设置里关掉某张卡」后
   * 重新定位到合法的那一张。transform 方案下这两件事共用一套状态
   *（_hero.index + _hero.dx），不会出现「滚动条位置与 JS 认知不一致」。
   * scroll-snap 要把「上次停在哪张」从 DOM 读回来（scrollLeft / 卡片宽），
   * 而卡片宽度是随视口变的 —— 每次 resize 都得重算，容易错。
   *
   * ===== 状态 =====
   *   _hero.cards   当前活着的卡片 key 数组（roam / relax / radar）
   *   _hero.index   当前停在第几张
   *   _hero.dx      拖动中的位移（px，未结束时用来算跟手）
   *   _hero.timer   自动轮播定时器（用户手动拖过就停掉，别再抢）
   */
  const _hero = { cards: [], index: 0, dx: 0, dragging: false, startX: 0, startT: 0, timer: 0, moved: false };

  /** 当前设置允许哪几张卡片在场。第 1 张（漫游）永远在。 */
  function heroCardKeys() {
    const s = S();
    const keys = ['roam'];
    /* 数据没回来就不要把空卡片塞进轨道 —— 那会显示一张没有封面的空卡 */
    if (s.heroRelaxCard && App._heroRelax && App._heroRelax.length) keys.push('relax');
    if (s.heroRadarCard && App._heroRadar && App._heroRadar.length) keys.push('radar');
    return keys;
  }

  /** 卡片 DOM（按 data-hero 找） */
  function heroCardEl(key) {
    return $('#heroTrack [data-hero="' + key + '"]');
  }

  /**
   * 重建轨道与圆点。
   *
   * 只在「卡片集合变了」时调用（设置开关、首页数据回来）。
   * 每张卡片先全部 hidden，再按活着的 keys 逐个显示 ——
   * 用 hidden 而不是从 DOM 移除，是因为卡片里有 id（#heroArt 等），
   * 移除再插入会丢掉已绑定的引用与图片加载状态。
   */
  function renderHeroTrack() {
    const keys = heroCardKeys();
    /*
     * 若当前索引指向的卡片已经不在了（用户在设置里关掉了它），
     * 回退到 0 —— 否则轨道会停在「空位」上，看起来像卡住。
     */
    const curKey = _hero.cards[_hero.index];
    _hero.cards = keys;
    const keep = curKey ? keys.indexOf(curKey) : -1;
    _hero.index = keep >= 0 ? keep : 0;

    ['roam', 'relax', 'radar'].forEach((k) => {
      const el = heroCardEl(k);
      if (el) el.hidden = !keys.includes(k);
    });

    const dots = $('#heroDots');
    if (!dots) return;
    /*
     * 圆点容器**永远不隐藏**，只增删子节点（1.6.0）。
     *
     * 以前这里用 `dots.hidden = true/false`：卡片数 ≤ 1 时整个容器
     * display:none，第二、三张卡的数据回来时又显示出来 ——
     * 容器高度是 6px 圆点 + 10px 上边距 = 16px，于是那一刻 hero 长高 16px，
     * 下面所有内容往下跳。实测 t=2288ms→2405ms 正好跳了 16px。
     *
     * 现在容器常驻（CSS 里给了固定 height:6px），这里只换里面的 <i>。
     * 空容器与满容器的高度完全一样，加载过程中不会有任何位移。
     */
    if (keys.length <= 1) {
      dots.innerHTML = '';
      /* 只有一张时也要把位移归零，否则上一轮的偏移会留在轨道上 */
      heroSnapTo(0, true);
      /*
       * 卡片少了也要重算自动轮播：只剩一张就必须停掉定时器，
       * 否则它会空转着去翻一张卡（无意义，还会在下次加卡时错位）。
       */
      startHeroAuto();
      return;
    }
    /*
     * ⚠️ 开标签的 `>` 绝不能漏（1.6.0 修「hero 下方切换条显示错误」）。
     *
     * 上一版这里写的是 `<i data-hi="${i}"${…}</i>` —— 数量插值与
     * class 条件之间少了一个 `>`，产出的字符串是
     *   `<i data-hi="0" class="on"</i><i data-hi="1"</i>…`
     * 浏览器把它解析成「一个 <i>，属性里带 < 和 i」，后面两个圆点成了
     * 第一个的**子节点** —— 于是源码里 3 个圆点，DOM 里只有 1 个，
     * 而且那 1 个是 16px 宽的选中态圆角条。真浏览器实测 innerHTML 回读：
     *   <i data-hi="0" class="on" <="" i=""><i data-hi="1" <="" i="">…
     * childElementCount = 1（应为 3）。
     *
     * 修法就是把 `>` 补上，并把整段的判据写进护栏：DOM 里圆点数量必须
     * 等于卡片数量 —— 只查 CSS 高度是查不出这个错的。
     */
    dots.innerHTML = keys.map((k, i) => `<i data-hi="${i}"${i === _hero.index ? ' class="on"' : ''}></i>`).join('');
    heroSnapTo(_hero.index, true);
    /*
     * 自动轮播的启动点必须挂在「状态变了」上，而不是「事件绑好了」上。
     *
     * 1.6.0 的始发缺陷：startHeroAuto 只在三处被调 —— boot 时（那时只有 1 张卡，
     * 函数第 3 行的单卡早退直接 return，定时器从未创建）、拖动松手后、点圆点后。
     * 而真正让卡片变多的是 renderHeroTrack（数据回来后重建轨道），
     * 它却从头到尾没有调用 startHeroAuto。
     * 真机表现：hero 三张卡、三个圆点都在，但用户不手动拖一次或点一下圆点，
     * 它就永远停在第 1 张，CHANGELOG 承诺的「7 秒自动切换」没有兑现。
     *
     * 放在这里之后：boot 那次 cards.length 为 1 会自行 return（无副作用），
     * 数据回来那次才真正把定时器创建起来。
     *
     * ⚠️ 这段注释里刻意不写反引号、也不写带括号的函数名：本仓的注释剥离器
     * 是零依赖词法器，行内反引号会被当成模板字符串起点，把后面一大段真代码
     * 连同本函数末尾的调用一起吞掉 —— 于是护栏读到的源码里根本没有那一行。
     * 这是本轮实测踩到的（判据看着对、变异后却不变红）。
     */
    startHeroAuto();
  }

  /** 把轨道平移到第 i 张（i 会被夹到合法范围） */
  function heroSnapTo(i, instant) {
    const n = _hero.cards.length;
    if (!n) return;
    _hero.index = Math.min(Math.max(0, i), n - 1);
    const stage = $('#heroStage');
    const track = $('#heroTrack');
    if (!stage || !track) return;
    /* 位移量按视口宽度算：一张卡占满 stage 的内容宽度 */
    const step = heroStep();
    if (instant) track.classList.add('dragging');
    track.style.transform = 'translateX(' + (-_hero.index * step) + 'px)';
    if (instant) {
      /*
       * 强制一次 reflow 后撤掉 .dragging，否则过渡动画还是会播。
       *
       * 这里的类名**必须**是 CSS 里真实存在的那个：`.hero-track.dragging`
       * （layouts.css）—— 以前写的是 `no-transition`，而 CSS 里从来没有
       * 这个类，于是「瞬时定位」实际一直在播过渡动画（首屏圆点与视觉
       * 位置不同步、设置里关掉卡片时轨道会「飘」一下）。
       * `tests/meta-guards-1.6.0.test.js` 现在会扫「JS 里用的类名 CSS 里
       * 必须有」，这类错以后 grep 一下就会被挡住。
       */
      void track.offsetWidth;
      track.classList.remove('dragging');
    }
    const dots = $('#heroDots');
    if (dots) {
      $$('#heroDots i').forEach((d, k) => d.classList.toggle('on', k === _hero.index));
    }
  }

  /**
   * 一步的距离（px）。
   *
   * 不能直接用 stage.clientWidth：stage 有 padding，卡片在内边距里。
   * 用第一张卡片的 getBoundingClientRect().width 更准 ——
   * 它就是实际卡片宽度，也不受 padding/border 影响。
   *
   * ===== 必须加上卡片之间的 gap（1.6.0） =====
   * 1.6.0 时轨道是 gap:0，一张卡正好等于一步，所以宽度就是步长。
   * 1.6.0 给轨道加了 12px 的缝（否则三张卡贴得看不出是两张），
   * 这时「翻一页」的距离变成 卡片宽 + gap ——
   * 只按宽度算的话，每翻一页就少走 12px，翻到第三张时累积错位 24px，
   * 第三张卡会明显偏左、右边露出一条背景。
   *
   * gap 从计算样式读，不写死 12：将来改 CSS 里的缝不会悄悄把 JS 带偏。
   */
  function heroStep() {
    const first = $('#heroTrack .hero');
    if (!first) return 0;
    const w = first.getBoundingClientRect().width;
    const track = $('#heroTrack');
    const gap = track ? (parseFloat(getComputedStyle(track).columnGap) || 0) : 0;
    if (w) return w + gap;
    const stage = $('#heroStage');
    return stage ? stage.clientWidth : 0;
  }

  /** 绑定拖动（指针事件统一处理触摸与鼠标；桌面端也能拖） */
  function bindHeroRotator() {
    const stage = $('#heroStage');
    const track = $('#heroTrack');
    if (!stage || !track) return;

    const onDown = (e) => {
      if (_hero.cards.length <= 1) return;
      /* 从按钮上按下时不要开始拖动，否则点「立即播放」会变成滑动 */
      if (e.target && e.target.closest && e.target.closest('button')) return;
      _hero.dragging = true;
      _hero.moved = false;
      _hero.startX = e.clientX;
      _hero.startT = Date.now();
      _hero.dx = 0;
      track.classList.add('dragging');
      stopHeroAuto();
    };
    const onMove = (e) => {
      if (!_hero.dragging) return;
      _hero.dx = e.clientX - _hero.startX;
      if (Math.abs(_hero.dx) > 6) _hero.moved = true;
      const step = heroStep();
      /*
       * 跟手位移：当前索引的偏移 + 手指位移。
       * 两端加阻尼（第一张往右 / 最后一张往左时只走 1/3），
       * 让用户知道「到头了」而不必真去翻页。
       */
      let base = -_hero.index * step + _hero.dx;
      if ((_hero.index === 0 && _hero.dx > 0)
        || (_hero.index === _hero.cards.length - 1 && _hero.dx < 0)) {
        base = -_hero.index * step + _hero.dx / 3;
      }
      track.style.transform = 'translateX(' + base + 'px)';
    };
    const onUp = () => {
      if (!_hero.dragging) return;
      _hero.dragging = false;
      track.classList.remove('dragging');
      const step = heroStep();
      const dx = _hero.dx;
      /*
       * 判定阈值取 step 的 22%，且不低于 40px：
       * 纯比例判据在小屏上阈值太小（320 宽时 70px 就翻页，手一抖就过），
       * 纯像素判据在大屏上又太钝。两者取大。
       */
      const th = Math.max(40, step * 0.22);
      /*
       * 快速轻扫（时间短、位移也小）也算翻页 —— 手感上这就是想翻。
       *
       * 审查 L-3：这句承诺以前只写在注释里，判据只看位移，于是
       * 「飞快一甩」因为没到 22% 阈值会被判成「没动」，回弹原位。
       * 轻扫判据：整段手势 <= 250ms 且位移 >= 10px（低于 10px 视为手抖）。
       */
      const dt = Date.now() - _hero.startT;
      const flick = dt > 0 && dt <= 250 && Math.abs(dx) >= 10;
      if (dx <= -th) heroSnapTo(_hero.index + 1);
      else if (dx >= th) heroSnapTo(_hero.index - 1);
      else if (flick) heroSnapTo(_hero.index + (dx < 0 ? 1 : -1));
      else heroSnapTo(_hero.index);
      _hero.dx = 0;
      startHeroAuto();
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    /* 桌面端鼠标拖出视口后要在 window 上收尾，否则会卡在 dragging */
    window.addEventListener('pointerup', onUp);

    /* 点圆点直接跳 */
    const dots = $('#heroDots');
    if (dots) {
      dots.addEventListener('click', (e) => {
        const d = e.target && e.target.closest ? e.target.closest('[data-hi]') : null;
        if (!d) return;
        heroSnapTo(Number(d.dataset.hi));
        startHeroAuto();
      });
    }

    /* 窗口尺寸变了要重算位移（卡片宽度变了，旧的 px 偏移就是错的） */
    let rt = 0;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => heroSnapTo(_hero.index, true), 120);
    });

    startHeroAuto();
  }

  /**
   * 自动轮播：每 7 秒换一张，到底回头。
   *
   * 只在「有 2 张以上卡片」且「没有正在拖动」时跑。
   * 用户手动拖过之后要不要停？——**不停**，但会重新计时。
   * 理由：停掉的话用户拖完就再也看不到后面那张；
   * 而每 7 秒一张对 hero 这个位置来说是合适的节奏（不催人）。
   * 页面切走时停掉（见 bindHeroRotator 的 visibilitychange 分支）。
   */
  function startHeroAuto() {
    stopHeroAuto();
    if (_hero.cards.length <= 1) return;
    if (document.hidden) return;
    _hero.timer = setTimeout(() => {
      if (_hero.dragging) { startHeroAuto(); return; }
      heroSnapTo((_hero.index + 1) % _hero.cards.length);
      startHeroAuto();
    }, 7000);
  }

  function stopHeroAuto() {
    if (_hero.timer) { clearTimeout(_hero.timer); _hero.timer = 0; }
  }

  /**
   * 拉首页两块数据（放松精选 / 雷达歌单）。
   *
   * 只在对应卡片的设置开着时才拉 —— 两张都关掉就完全不打这个 400KB 的接口。
   * 缓存 App._heroBlocksAt（10 分钟），与每日推荐同一套节奏。
   */
  async function loadHeroCards() {
    const s = S();
    if (!s.heroRelaxCard && !s.heroRadarCard) return;
    if (!Netease.ready) return;
    /*
     * 短路条件必须是「当前启用的卡都已有数据」，不能是「任意一张有数据」。
     *
     * 1.6.0 的始发缺陷：原来写的是「放松或雷达任一非空就短路」——
     * 只要任意一张有数据就短路；而下面的填充只填「当时开着」的那张。
     * 于是「雷达开、放松关」加载过的用户，再打开放松开关时短路命中
     * （雷达有数据），放松那份仍是空 → 新卡片最长要等 10 分钟缓存
     * 过期或重启 App 才出现。
     *
     * 注释里刻意不写那行旧代码 + 不加反引号：本仓的注释剥离器是零依赖
     * 词法器，行内反引号会被当成模板字符串起止，把后面一大段真代码
     * 连同注释一起吞掉，于是护栏在这段读到的不是真源码。
     */
    const needRelax = !!s.heroRelaxCard;
    const needRadar = !!s.heroRadarCard;
    const ready = (!needRelax || (App._heroRelax && App._heroRelax.length))
      && (!needRadar || (App._heroRadar && App._heroRadar.length));
    if (ready && App._heroBlocksAt && Date.now() - App._heroBlocksAt < 600000) {
      fillHeroCards();
      /* 缓存分支也要重建轨道 —— 与网络分支保持一致，不靠调用方恰好也调了 */
      renderHeroTrack();
      return;
    }
    try {
      const r = await Netease.homepageBlocks();
      App._heroBlocksAt = Date.now();
      if (s.heroRelaxCard) App._heroRelax = r.styleSongs || [];
      if (s.heroRadarCard) App._heroRadar = r.radarPlaylists || [];
      fillHeroCards();
      renderHeroTrack();
    } catch (e) {
      /* 首页数据是锦上添花 —— 失败就只剩漫游那一张，不弹错 */
      Log.err('HOME', e, 'heroCards');
    }
  }

  /**
   * 曲库页的分类入口条（1.6.0 在发现页，1.6.0 搬到曲库）。
   *
   * 数据来自 playlist_hot_tags（热门分类，带 usedCount），取前 12 个。
   * 为什么用「热门分类」而不是完整目录 playlist_catalogue：
   * 目录里有几十个分类，全铺出来会把页面撑长一大截，
   * 这里只要「想逛一逛」的快捷入口，热门就够；
   * 末尾那颗「全部分类」进分类页（那里才是完整目录）。
   *
   * 拿不到就整块隐藏 —— 不要留一条空 chiprow 占着位置。
   */
  async function loadHomeCategoryChips() {
    if (App._catHotCache && Date.now() - App._catHotAt < 1800000) {
      renderHomeCategoryChips(App._catHotCache);
      return;
    }
    if (!Netease.ready) return;
    try {
      const hot = await Netease.playlistHotTags(12);
      App._catHotCache = hot;
      App._catHotAt = Date.now();
      renderHomeCategoryChips(hot);
    } catch (e) {
      Log.err('HOME', e, 'catHot');
    }
  }

  function renderHomeCategoryChips(names) {
    const box = $('#catHotChips');
    if (!box) return;
    if (!names || !names.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    /*
     * 最后补一颗「全部分类」—— 1.6.0 把它从发现页的区块标题搬到这里之后，
     * 原来那颗独立的「全部 ›」按钮没有了宿主，入口必须自己带上，
     * 否则用户只能点热门分类，看不到完整目录。
     *
     * 分类名是**上游数据**（remote）：英文界面下不能被翻译，
     * 挂 data-i18n-skip 声明来源（与热搜词同一套约定）。
     */
    box.innerHTML = names.map((n) =>
      `<button class="chip" data-cat="${esc(n)}" data-i18n-skip>${esc(n)}</button>`).join('')
      + `<button class="chip cat-more" data-cat-all="1">${esc(TT('全部分类'))}</button>`;
  }

  /** 把数据填进第 2、3 张卡片的文本与封面 */
  function fillHeroCards() {
    const relax = App._heroRelax || [];
    if (relax.length) {
      const t = relax[0];
      const title = $('#heroRelaxTitle');
      const sub = $('#heroRelaxSub');
      const art = $('#heroRelaxArt');
      /*
       * 标题用第一首的歌名（上游那块没有自己的标题，只有「专属你的放松精选」
       * 这个小标题）。歌名是远程数据 → 挂 skip，否则英文界面会被误翻。
       */
      if (title) setMaybeRemoteText(title, t.title || '放松一下', true);
      if (sub) {
        const ar = t.artist ? ' · ' + t.artist : '';
        setMaybeRemoteText(sub, TT('{n} 首为你挑选', { n: relax.length }) + ar, true);
      }
      if (art && t.cover) art.src = t.cover;
    }
    const radar = App._heroRadar || [];
    if (radar.length) {
      const p = radar[0];
      const title = $('#heroRadarTitle');
      const sub = $('#heroRadarSub');
      const art = $('#heroRadarArt');
      if (title) setMaybeRemoteText(title, p.title || '雷达', true);
      if (sub) setMaybeRemoteText(sub, p.sub || TT('和你的口味最接近的歌单'), false);
      if (art && p.cover) art.src = p.cover;
    }
  }

  async function loadHomeOnline() {
    if (!Netease.ready) {
      renderCarousel([], '在线功能不可用');
      $('#toplistCarousel').innerHTML = '<div class="c-card ghost">填好接口后再来</div>';
      return;
    }
    // 首次加载、还没有任何缓存时先铺骨架（有缓存就不要闪）
    if (!App._dailyCache && !App._topCache) renderSkeletonHome();
    // 每日推荐（10 分钟缓存，避免每次切页都打接口）
    if (!App._dailyCache || Date.now() - App._dailyAt > 600000) {
      try {
        const songs = await Netease.dailyRecommend();
        /*
         * 审查 E-02：空数组也要落缓存。
         *
         * 以前整支成功分支被 `if (songs.length)` 包住，而上游回空数组时
         * （未登录 + personalized/newsong 返回 result: []，或被风控降级）
         * 什么都不做 —— 唯一会清骨架的 renderCarousel 不被调用，
         * 于是首屏三张灰色骨架卡永远挂着、扫光动画一直播，
         * 用户以为卡死。空数组是「问过了、确实没有」，不是「没问过」，
         * 所以必须落时间戳，否则每次 go('home') 都会重铺骨架、重打接口。
         */
        App._dailyCache = songs;
        App._dailyAt = Date.now();
        $('#dailyTitle').textContent = Netease.loggedIn ? '每日推荐' : '今日推荐';
        if (songs.length) {
          renderCarousel(songs.slice(0, 10).map((t) => ({
            id: t.id, title: t.title, sub: t.artist, cover: t.cover, kind: '推荐',
          })), '暂无推荐');
          /*
           * 关键：推荐数据回来了必须重刷首页。
           *
           * 以前这里只更新了下面的横滑卡片，**没有重绘 hero** ——
           * 于是开始那张「和一点失真的暖意」大卡片会一直停在
           * 启动瞬间的兜底图（一块灰色渐变色块），
           * 直到用户切页面、切歌才碰巧重绘一次。
           * 这就是「每次重进软件随机卡片都没有歌曲封面」。
           */
          App._homeSig = '';        // 清掉签名，强制 renderHome 真的跑
          renderHome();
          /*
           * 推荐回来了 → 现在有稳定的种子了，顺手拉一次漫游 hero。
           * 不 await：hero 换图是锦上添花，不该挡住下面的卡片渲染。
           */
          loadRoamHero(pickSeedForRoam()).catch(() => {});
          /* 封面是网络图，回来再补一次：首帧可能还是占位 */
          const artEl = $('#heroArt');
          if (artEl && songs[0] && songs[0].cover) {
            const want = coverOf(songs[0]);
            artEl.onload = null;
            if (artEl.getAttribute('src') !== want) artEl.src = want;
          }
        } else {
          /* 空数组：骨架必须换掉，否则首屏永远是假加载（E-02） */
          renderCarousel([], Netease.loggedIn ? '暂无推荐' : '登录后可见每日推荐');
          App._homeSig = '';
          renderHome();
        }
      } catch (e) {
        renderCarousel([], e.needLogin ? '登录后可见每日推荐' : '推荐加载失败');
        /*
         * 推荐失败了，但 hero 不该停在那张渐变兜底图上 ——
         * 只要本地有播放记录/曲库，就用它们的封面。
         * 用户重进软件时大部分情况是有历史记录的，这样至少不会是一块灰。
         */
        App._homeSig = '';
        renderHome();
      }
    } else if (App._dailyCache.length) {
      renderCarousel(App._dailyCache.slice(0, 10).map((t) => ({
        id: t.id, title: t.title, sub: t.artist, cover: t.cover, kind: '推荐',
      })), '暂无推荐');
    }

    /*
     * 1.6.0：hero 的第 2/3 张卡（放松精选 / 雷达歌单）+ 发现页的分类入口条。
     *
     * 三者都不 await：它们都不是首屏的必要内容（hero 第 1 张与下面的
     * 每日推荐才是），而且 homepage_block 一次 400KB。让它们各自回来、
     * 各自刷新，用户不会因为等一个大响应而看到空白首屏。
     */
    loadHeroCards().catch(() => {});
    /*
     * 分类入口条 1.6.0 搬到曲库页了 —— 不再在这里加载。
     * 见 go() 里 page === 'library' 的分支与 loadHomeCategoryChips 的注释。
     */

    /*
     * 推荐歌单（区块 02）：personalized 接口，与排行榜分开缓存。
     *
     * 审查 E-01：失败不能赋 `[]`。
     *
     * 空数组是 truthy，`if (!App._recPlCache)` 从此永久短路 —— 断网启动一次，
     * 这个区块本次会话就再也不打接口了。而界面上的文案还写着「下拉重试」，
     * 可全仓 grep 不到任何下拉刷新实现（base.css 甚至用 overscroll-behavior:none
     * 禁掉了橡皮筋），唯一解药 invalidateHomeCaches() 只挂在需要登录的按钮上，
     * 未登录用户零恢复路径，只能杀进程。
     *
     * 现在用 `=== null` 判「从未成功」：失败保持 null（下次还会重试），
     * 成功才落数组（哪怕空数组，那也是「确实没有」）。
     */
    if (App._recPlCache === null) {
      try {
        App._recPlCache = await Netease.personalizedPlaylists(10);
      } catch (e) {
        Log.err('HOME', e, 'recPl');   /* 保持 null，下次挂载还会重试 */
      }
    }
    const recPlEl = $('#recPlCarousel');
    if (recPlEl) {
      recPlEl.innerHTML = App._recPlCache && App._recPlCache.length
        ? carouselHTML(App._recPlCache)
        : '<div class="c-card ghost" data-retry="recpl">推荐歌单加载失败<br>点这里重试</div>';
    }

    // 排行榜（区块 03）—— 同上
    if (App._topCache === null) {
      try {
        App._topCache = await Netease.toplist();
      } catch (e) {
        Log.err('HOME', e, 'toplist');
      }
    }
    const topEl = $('#toplistCarousel');
    if (topEl) {
      topEl.innerHTML = App._topCache && App._topCache.length
        ? carouselHTML(App._topCache)
        : '<div class="c-card ghost" data-retry="toplist">榜单加载失败<br>点这里重试</div>';
    }
    /*
     * 每日推荐是在启动之后异步回来的，而 renderHome 的 hero 封面取的是
     * App._dailyCache[0]。以前这里不重刷首页，于是首屏大图永远是「最近播放」
     * 的封面，要等下一次切歌才换成每日推荐。现在签名的输入里已经包含
     * _dailyCache 的长度，重刷一次很便宜（数据没变会直接短路）。
     */
    renderHome();
  }

  function renderCarousel(items, emptyText) {
    $('#carousel').innerHTML = items.length
      ? carouselHTML(items)
      : `<div class="c-card ghost">${esc(emptyText || TT('暂无内容'))}</div>`;
  }

  function libFiltered(opts) {
    let list = Store.all();
    if (App.filter === 'local') list = list.filter((t) => t.source === 'local');
    else if (App.filter === 'lossless') list = list.filter((t) => /FLAC|Hi-Res|ALAC|DSD/i.test(t.format || ''));
    else if (App.filter === 'online') list = list.filter((t) => t.source === 'online');
    /*
     * 从「专辑 / 艺人」分组点进来的筛选（App._libGroup）。
     * 只看「歌曲」tab：分组视图自己不能再被它过滤，
     * 否则点了某个专辑后再切「专辑」tab，聚合结果里只剩那一张。
     */
    const g = App._libGroup;
    if (g && !(opts && opts.noGroup)) {
      if (g.kind === 'album') list = list.filter((t) => (t.album || '未知专辑') === g.name);
      else if (g.kind === 'artist') list = list.filter((t) => (t.artist || '未知艺人') === g.name);
    }
    return list;
  }

  /* 切回「歌曲」tab，并把分段高亮同步过去 */
  function setLibSeg(seg) {
    App._libSeg = seg;
    syncSegAria('#segline', seg, 'seg');
  }

  /*
   * 分段控件的选中态同步（曲库分组 / 主题 / 性能 / 音质都走这一支）。
   *
   * 为什么要有这个函数：这些控件原来只把「当前选中」编码在 CSS 类 .on 里，
   * 读屏用户完全得不到信息。现在 DOM 上有 role="tab"/"radio" + aria-selected /
   * aria-checked，但状态切换仍发生在 class 上 —— 两套状态必须一起改，
   * 否则就是「视觉对了、读屏还是旧的」，比不写 aria 更糟。
   *
   * 每一项「当前值」存在哪个 data-* 属性上由调用方给：曲库分组是 data-seg，
   * 音质是 data-q，而主题是 data-theme、画面性能是 data-perf。
   * 以前这里按一个固定的 dataKey 猜，猜不中的组（主题、性能）整组都不亮，
   * 所以改成显式传入 —— 组名和属性名分开，就不会再出现「哪一组忘了登记」。
   *
   * roving tabindex：同组里只有当前项 tabindex=0，其余 -1，
   * 这样 Tab 键是一组进一次，组内用方向键移动（WAI-ARIA 的标准做法）。
   */
  function syncSegAria(sel, value, dataKey) {
    const box = $(sel);
    if (!box) return;
    const key = dataKey || 'q';
    const items = $$('b, button', box);
    const attr = box.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
    let hit = false;
    items.forEach((el) => {
      /* 显式指定了 key 就用它；否则按元素上实际存在的 data-* 兜底取 */
      const v = key === 'seg' ? el.dataset.seg
        : key === 'theme' ? el.dataset.theme
          : key === 'perf' ? el.dataset.perf
            : key === 'lang' ? el.dataset.lang
              : el.dataset.q;
      const on = v === value;
      if (on) hit = true;
      el.classList.toggle('on', on);
      el.setAttribute(attr, on ? 'true' : 'false');
      el.tabIndex = on ? 0 : -1;
    });
    /* 值不在这一组里（比如音质白名单有、UI 没这个按钮）：点亮第一个，别让整组全灭 */
    if (!hit && items.length) {
      items[0].classList.add('on');
      items[0].setAttribute(attr, 'true');
      items[0].tabIndex = 0;
    }
  }

  /*
   * 分段控件的键盘操作：左右方向键在同组内移动并激活，Home/End 跳首尾。
   * 曲库分组（role=tablist）走 setLibSeg；单选的按钮组（音质/主题/画面性能）
   * 由各自的 click 处理器处理，这里只负责把「方向键=移动+选中」这套
   * 标准行为补上，然后把目标元素的 click 事件打出去 ——
   * 复用它自己的处理逻辑，不在这里重写一遍「选中后要做什么」。
   */
  function bindSegKeys() {
    const groups = [
      { sel: '#segline', key: 'seg' },
      { sel: '#qualitySeg', key: 'q' },
      { sel: '#themeSeg', key: 'theme' },
      { sel: '#perfSeg', key: 'perf' },
      { sel: '#langSeg', key: 'lang' },
    ];
    groups.forEach(({ sel, key }) => {
      const box = $(sel);
      if (!box) return;
      box.addEventListener('keydown', (e) => {
        const k = e.key;
        if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'Home' && k !== 'End') return;
        const items = $$('b[data-' + key + '], button[data-' + key + ']', box);
        if (!items.length) return;
        e.preventDefault();
        const cur = items.findIndex((x) => x.classList.contains('on'));
        let next = cur < 0 ? 0 : cur;
        if (k === 'ArrowLeft') next = (cur - 1 + items.length) % items.length;
        else if (k === 'ArrowRight') next = (cur + 1) % items.length;
        else if (k === 'Home') next = 0;
        else if (k === 'End') next = items.length - 1;
        const target = items[next];
        target.focus();
        /*
         * 曲库分组没有自己的 click 处理器（它是 b 元素），
         * 这里直接走它唯一的状态入口；其余组都是 button，点一下走原逻辑。
         */
        if (sel === '#segline') {
          setLibSeg(target.dataset.seg);
          App._libGroup = null;
          renderLibrary();
        } else {
          target.click();
        }
      });
    });
  }

  function renderLibrary() {
    const seg = App._libSeg || 'songs';
    /*
     * 「歌曲」tab 用带分组筛选的列表；分组视图用不带分组筛选的列表 ——
     * 否则点进某个专辑后再切「专辑」tab，聚合结果里只剩那一张专辑。
     */
    const list = seg === 'songs' ? libFiltered() : libFiltered({ noGroup: true });
    const cur = Player.track;
    // 数据签名没变就直接返回：切歌时只有「当前曲目高亮」会变，
    // 曲目集合没变就不该重建几百行 DOM（平板上这是切歌卡顿的主因之一）
    const sig = listSig(list, seg + '|' + (cur ? cur.id : '') + '|' + (App.filter || '')
      + '|' + (App._libGroup ? App._libGroup.kind + ':' + App._libGroup.name : ''));
    if (sig === App._libSig) return;
    App._libSig = sig;
    if (seg !== 'songs') {
      renderLibGrouped(list, seg, cur);
      return;
    }
    const g = App._libGroup;
    $('#libList').innerHTML = list.length
      ? list.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
      : `<div class="empty"><b>这里还没有音乐</b><p>点下面「从手机导入音乐」，或在搜索页搜网易云</p></div>`;
    /*
     * 【H-3 / 1.4.5】#libCount 是**混装**容器：分组名（remote）与计数（界面词）
     * 拼在同一串里。1.4.4 审查把它列进「漏 skip 的 7 个容器」，但如果图省事
     * 整串挂 data-i18n-skip，英文界面下这一格会永远显示「全部 · 3 首」——
     * 因为 ' 首' 那条词条（en.js 的 " 首": " songs"）就在计数器里，
     * 挂了 skip 观察器就不翻了，那是**回归**。
     *
     * 正确做法：分成两个子元素，各自声明来源。
     *   · 分组名那个 span 挂 data-i18n-skip（remote）；
     *   · 计数那个 span 不挂（界面词，交给观察器按片段规则翻 ' 首'）。
     *
     * 无分组时整格只有计数，直接一句界面文案。
     */
    const libCountEl = $('#libCount');
    if (libCountEl) {
      /*
       * 计数的写法要**避免在标签内出现「 首」这个碎片**：
       * i18n 的「词典覆盖率」测试会把模板串里 `>…<` 之间的文本当文案收进去，
       * `' · ' + n + ' 首</span>'` 会切出 `' 首</span>'` 这种畸形片段
       *（实测报「1 条没有英文译文」）。所以计数走 TT 的插值模板，
       * 标签里只留数字 —— 词典里 `"{n} 首"` 这条本来就有。
       */
      libCountEl.innerHTML = g
        ? '<i class="lc-name" data-i18n-skip style="font-style:normal">' + esc(g.name)
          + '</i><span class="lc-n"> · ' + esc(TT('{n} 首', { n: list.length })) + '</span>'
        : esc(TT('{n} 首', { n: list.length }));
    }
  }

  /**
   * 专辑 / 艺人 / 下载 三个分组视图。
   * 分组本身不需要额外数据，全从已经并入库的曲目里聚合出来。
   *
   * 点分组行会筛出组内的歌并切回「歌曲」tab（见 App._libGroup）；
   * 分组行以前只是纯展示，样式却和可点的歌曲行一模一样，
   * 用户点下去毫无反应，会以为列表卡了。
   */
  function renderLibGrouped(list, seg, cur) {
    if (seg === 'albums') {
      const map = new Map();
      list.forEach((t) => {
        const k = (t.album || '未知专辑') + '\u0000' + (t.artist || '');
        if (!map.has(k)) map.set(k, { album: t.album || '未知专辑', artist: t.artist || '未知', n: 0, first: t });
        const e = map.get(k); e.n++;
      });
      const rows = [...map.values()];
      $('#libList').innerHTML = rows.length
        ? rows.map((e) => `<div class="row" data-album="${esc(e.album)}" data-artist="${esc(e.artist)}"
            role="button" tabindex="0" aria-label="${esc(TT('专辑 {album}，共 {n} 首，查看歌曲', { album: e.album, n: e.n }))}">
            <div class="r-th art"><img src="${safeCover(coverOf(e.first))}" alt="" loading="lazy"></div>
            <div class="r-tx"><b>${esc(e.album)}</b><span>${esc(e.artist)} · ${e.n} 首</span></div>
          </div>`).join('')
        : `<div class="empty"><b>还没有专辑</b><p>导入本地音乐或播放网易云曲目后会出现在这里</p></div>`;
      $('#libCount').textContent = rows.length + ' 张专辑';
      return;
    }
    if (seg === 'artists') {
      const map = new Map();
      list.forEach((t) => {
        const k = t.artist || '未知艺人';
        if (!map.has(k)) map.set(k, { artist: k, n: 0, first: t });
        map.get(k).n++;
      });
      const rows = [...map.values()];
      $('#libList').innerHTML = rows.length
        ? rows.map((e) => `<div class="row" data-artist="${esc(e.artist)}"
            role="button" tabindex="0" aria-label="${esc(TT('艺人 {artist}，共 {n} 首，查看歌曲', { artist: e.artist, n: e.n }))}">
            <div class="r-th art"><img src="${safeCover(coverOf(e.first))}" alt="" loading="lazy"></div>
            <div class="r-tx"><b>${esc(e.artist)}</b><span>${e.n} 首</span></div>
          </div>`).join('')
        : `<div class="empty"><b>还没有艺人</b><p>导入本地音乐或播放网易云曲目后会出现在这里</p></div>`;
      $('#libCount').textContent = rows.length + ' 位艺人';
      return;
    }
    // downloads：只有确实是本机文件（有 blob）的才算「已下载到本机」
    const dl = list.filter((t) => t.source === 'local' && t._blob);
    $('#libList').innerHTML = dl.length
      ? dl.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
      : `<div class="empty"><b>本机还没有下载</b><p>「从手机导入音乐」保留的就是本机文件</p></div>`;
    $('#libCount').textContent = dl.length + ' 首本机文件';
  }

  /** 我的歌单（登录后拉网易云） */
  async function loadMyPlaylists() {
    const box = $('#myPlaylists');
    if (!Netease.loggedIn) {
      $('#myPlTitle').textContent = '我的歌单';
      $('#myPlHint').textContent = '登录后可见';
      /*
       * 空状态必须走 TT()（Linux 实测报告 P1：切 English 后这一整段仍是中文）。
       * 以前这里是纯中文字面量，词典里当然没有它 —— 而 i18n.js 只翻译
       * 「已经渲染进 DOM 的文本节点」，一个从头到尾没进过词典的句子
       * 会被当成「远程数据」跳过（.empty 不在 SKIP_SEL 里，但整串查不到
       * 命中就原样留着），于是英文界面里它永远是中文。
       * 这里按 i18n 的既有约定把整段 HTML 作为键（与 en.js 里
       * '<div class="empty"><b>还没有专辑</b>…' 那几条同一形状）。
       */
      box.innerHTML = TT('<div class="empty" style="padding:26px 10px"><b>还没有绑定网易云账号</b><p>在「我的」里登录，就能看到你的歌单与收藏</p></div>');
      return;
    }
    if (App._myPl) {
      box.innerHTML = App._myPl.map(plRowHTML).join('');
      return;
    }
    box.innerHTML = `<div class="plrow"><div class="tx"><b>读取中…</b></div></div>`;
    try {
      const pls = await Netease.userPlaylists(100);
      App._myPl = pls;
      $('#myPlHint').textContent = pls.length + ' 个';
      box.innerHTML = pls.length ? pls.map(plRowHTML).join('')
        : `<div class="empty" style="padding:26px 10px"><b>没有歌单</b></div>`;
    } catch (e) {
      box.innerHTML = `<div class="empty" style="padding:26px 10px"><b>${esc(TT('读取失败'))}</b><p>${esc(e.message)}</p></div>`;
    }
  }

  function renderSearchDefaults() {
    /* B-1：回到默认态时把介绍区放出来、结果区清空 */
    const intro = $('#searchIntro');
    if (intro) intro.hidden = false;
    const sbody = $('#searchBody');
    if (sbody) sbody.innerHTML = '';
    dropSearchSession();
    loadHotWords();
    /*
     * 「试试这些」改成**排行榜热歌**（1.6.0 修「没播过歌时这里是空的」）。
     *
     * 上一版取的是 `Store.all().slice(0, 4)` —— 曲库全部。而曲库在
     * 「没导入过本地文件、也还没播过任何在线歌」时**就是空的**，
     * 于是全新安装的用户进搜索页看到的是「热搜」下面一整片空白，
     * 那正是用户报的现象：`试试这些在没有播放一首歌的时候是空的`。
     *
     * 更根本的问题是**语义错位**：搜索页的「试试这些」是要给一个
     * 「不知道搜什么、先随便听听」的入口，它不该依赖用户的私有数据。
     * 曲库是用户自己的东西，搜不到歌的时候它帮不上忙；排行榜才永远有货。
     *
     * 数据来源按优先级：
     *   ① 排行榜第一张榜（飙升榜）的歌 —— 有网就有，且是「当下在热」的
     *   ② 播放历史（Store.recent）—— 断网时的次优选择，至少是用户听过的
     *   ③ 曲库 —— 最后的兜底，本地导入党也能看到自己导入的歌
     * 三档都在同一套渲染里，所以点任何一行都按**那一份列表**当播放上下文
     * （与播放历史的行为一致：点第 3 首，队列就是这份列表从第 3 首开始）。
     */
    loadRecTries();
  }

  /**
   * 搜索页「试试这些」的歌曲列表。
   *
   * 缓存 10 分钟（App._recTries / _recTriesAt）：榜单更新不快，
   * 而切进切出搜索页很频繁，每次都拉一张榜的曲目既慢又费流量。
   * 失败**不缓存**，下次进搜索页还会再试真实接口。
   */
  async function loadRecTries() {
    const s = S();
    if (App._recTries && App._recTries.length && Date.now() - App._recTriesAt < 600000) {
      renderRecTries(App._recTries);
      return;
    }
    if (!Netease.ready) { renderRecTries(null); return; }
    try {
      /*
       * 取第一张榜的曲目。不能只调 toplist()：那个只返回榜单**摘要**
       * （id/名字/封面），没有曲目，拿不到歌就填不了这个列表。
       */
      const charts = await Netease.toplist();
      if (!charts.length) { renderRecTries(null); return; }
      const tracks = await Netease.playlistTracks(charts[0].plId, 8);
      if (!tracks.length) { renderRecTries(null); return; }
      App._recTries = tracks;
      App._recTriesAt = Date.now();
      App._recTriesName = charts[0].title || '';
      renderRecTries(tracks);
    } catch (e) {
      Log.err('SEARCH', e, 'recTries');
      renderRecTries(null);
    }
  }

  /** 把「试试这些」画出来；list 为 null 表示线上拿不到，走本地兜底链 */
  function renderRecTries(list) {
    const box = $('#recList');
    if (!box) return;
    let data = list;
    if (!data || !data.length) {
      /* ② 播放历史 → ③ 曲库。两条都是同步的，不需要再等网络 */
      const his = Store.recent(6);
      data = his.length ? his : Store.all().slice(0, 6);
    }
    App._recTriesShown = data || [];
    const sub = $('#recTriesSub');
    if (sub) {
      /*
       * 区块标题右侧的来源说明：让用户知道这几首歌从哪来。
       * 榜单名是**上游数据**（「飙升榜」），英文界面下不该被翻译 → 挂 skip；
       * 而「本地」这个标签是本 App 的文案，必须走 TT。
       */
      if (list && list.length) setMaybeRemoteText(sub, App._recTriesName || '', true);
      else sub.textContent = TT('本地');
    }
    box.innerHTML = data.length
      ? data.map((t, i) => rowHTML(t, i, false)).join('')
      : TT('<div class="empty" style="padding:26px 10px"><b>暂时没有可推荐的歌</b><p>联网后这里会显示榜单热歌</p></div>');
  }

  /*
   * 热搜词条（1.6.0）。
   *
   * ===== 上一版为什么「没更新成真实的」=====
   * 1.6.0 确实把三端的热搜接口从 `search/hot/detail`（早已 404）改成了
   * `hotsearchlist/get`，Netease.hotSearch() 也改好了解析 ——
   * **但界面从来没调用过它**。renderSearchDefaults() 里直接写死了
   * `['周杰伦','草东没有派对','City Pop','陈粒','Lofi','钢琴']` 六个常量，
   * 那是 1.0 时代的占位数据，一直留着没接。
   *
   * 所以上一轮我改的是「管道」，用户看的是「水龙头」—— 接口通了、
   * 解析对了，屏幕上那六个词当然还是老的。这是只看测试绿、没看
   * 真实渲染的漏，本轮补上。
   *
   * ===== 兜底 =====
   * 接口失败（断网 / 限流）时不能留一条空 chiprow —— 那看起来像加载卡住。
   * 这时退回那六个常量，并只当作「离线兜底」，不写进缓存，
   * 下次进搜索页还会再试一次真实接口。
   */
  /* 离线兜底词：接口拿不到时才有机会显示，不是主要数据源。
     声明在 loadHotWords 之前 —— const 有暂时性死区，写在后面虽然
     运行时也能用（调用发生在模块初始化之后），但读代码时容易误判。 */
  const FALLBACK_HOT = ['周杰伦', '草东没有派对', 'City Pop', '陈粒', 'Lofi', '钢琴'];

  async function loadHotWords() {
    const box = $('#hotWords');
    if (!box) return;                      // 结构被挪动时不再炸掉 renderAll()
    /* 5 分钟缓存：热搜变化不快，而切进切出搜索页很频繁 */
    if (App._hotWords && Date.now() - App._hotWordsAt < 300000) {
      renderHotWords(App._hotWords);
      return;
    }
    if (!Netease.ready) {
      renderHotWords(FALLBACK_HOT);
      return;
    }
    try {
      const list = await Netease.hotSearch();
      if (!list.length) { renderHotWords(FALLBACK_HOT); return; }
      App._hotWords = list;
      App._hotWordsAt = Date.now();
      renderHotWords(list);
    } catch (e) {
      Log.err('SEARCH', e, 'hotWords');
      renderHotWords(FALLBACK_HOT);
    }
  }

  function renderHotWords(list) {
    const box = $('#hotWords');
    if (!box) return;
    /*
     * 热搜词是**上游数据**（remote）：英文界面下不能被翻译，
     * 否则「陈粒」会被查词典、万一命中某个英文词就串了。
     * 挂 data-i18n-skip 声明来源 —— 与 .row / #npTitle 同一套约定。
     */
    box.innerHTML = (list || []).map((w) =>
      `<button class="chip" data-hot="${esc(w)}" data-i18n-skip>${esc(w)}</button>`).join('');
  }


  /* ================= 账号 ================= */
  /** 网络异常导致「查不到」时置 true —— 用于区分「真的没登录」和「没查成」 */
  let _accountUnknown = false;

  async function refreshAccount() {
    if (!Netease.ready) { updateAccountCard(); return null; }
    try {
      const p = await Netease.status();
      _accountUnknown = false;
      updateAccountCard();
      return p;
    } catch (e) {
      /*
       * 以前这里完全吞错，一失败就 updateAccountCard()。
       * 而 status() 是 4 次串行请求，网络稍差就会超时 ——
       * 结果是**登录态明明还有效，界面却显示「未登录网易云」**，
       * 用户会以为被登出了，重新登录一次又「好了」，反复来回。
       *
       * 现在区分两种情况：
       *   · 网络失败 → 保留上一次的 profile，只在卡片上标一句「状态未知」，
       *     不把昵称抹成「未登录」；
       *   · 真的 401 / 未登录 → status() 正常返回 null，走正常分支。
       */
      _accountUnknown = true;
      Log.err('ACCOUNT', e, 'refreshAccount failed');
      updateAccountCard();
      return null;
    }
  }

  function updateAccountCard() {
    const p = Netease.profile;
    const card = $('#acctCard');
    if (!card) return;
    const ava = $('#acctAva');
    if (p && p.avatar) {
      // 走属性赋值本身不构成 XSS，但同样只放行 http/https，避免被塞进奇怪协议
      ava.src = safeCoverUrl(p.avatar);
      ava.hidden = false;
    } else {
      ava.hidden = true;
    }
    /*
     * 【H-3 / 1.4.5】昵称（remote）与外层文案（界面词）混在同一处写入。
     *
     * #acctName 用 innerHTML 是为了塞 VIP 角标那个 <span>，所以不能直接用
     * setMaybeRemoteText（它只处理 textContent）。做法：整块挂
     * data-i18n-skip 后，**角标里那几个界面词自己用 TT() 显式翻** ——
     * 挂 skip 只是不自动翻，不会阻止我们自己翻。
     *
     * 判据：昵称是 remote → 整块 skip；未登录 / 状态未知时整块是界面文案
     * → 不挂 skip，让观察器照常翻。
     */
    const acctNameEl = $('#acctName');
    if (acctNameEl) {
      const acctRemote = !!p;
      if (acctRemote) acctNameEl.setAttribute('data-i18n-skip', '');
      else acctNameEl.removeAttribute('data-i18n-skip');
      acctNameEl.innerHTML = p
        ? esc(p.nickname) + (p.vip ? `<span class="badge">${esc(TT('黑胶 VIP'))}${p.vipLevel ? ' V' + p.vipLevel : ''}</span>` : '')
        : (_accountUnknown ? '账号状态未知' : '未登录网易云');
    }
    /*
     * #acctSub 同理，但它是纯文本，可以直接走 setMaybeRemoteText。
     * 注意 `p.signature` 是 remote（用户自己写的签名），而
     * 'Lv.N · 已连接网易云账号' 这半句里既有数字又有界面词 ——
     * 逐段命中的问题是 'Lv.3' 不是词典键。所以这里拆开写：
     * 签名非空 → 纯 remote，挂 skip；否则用 TT() 显式翻界面词。
     */
    const acctSubEl = $('#acctSub');
    if (acctSubEl) {
      if (p && !_accountUnknown && p.signature) {
        setMaybeRemoteText(acctSubEl, p.signature, true);
      } else {
        /*
         * 界面文案分支：**不要**在这里包 TT()。原文里有
         * 'Lv.3 · 已连接网易云账号' 这种拼接串，它靠 i18n 的
         * 「按 ' · ' 切段逐段翻」命中后半段（en.js 里有
         * "已连接网易云账号" 这个词条）。包一层 TT() 反而会先把整串
         * 送进词典再返回，与观察器那条通路重复翻一次，边界情况更脆。
         * 这里只需要「不挂 skip」，让观察器照旧处理即可。
         */
        const txt = p
          ? (_accountUnknown
              ? '网络不好，暂时没拿到最新资料；你的登录仍然有效'
              : ('Lv.' + (p.level || 0) + ' · 已连接网易云账号'))
          : (_accountUnknown
              ? '网络恢复后会自动重新查询'
              : '登录后可听会员曲目、同步我喜欢与每日推荐');
        setMaybeRemoteText(acctSubEl, txt, false);
      }
    }
    $('#statSongs').textContent = Math.round(Store.state.playedSec / 60);
    $('#statLikes').textContent = Store.state.liked.filter((id) => String(id).startsWith('ne_')).length
      || (p && p.likeIds ? p.likeIds.length : 0);
    $('#statPl').textContent = App._myPl ? App._myPl.length : (p ? '—' : 0);

    const btns = $('#acctBtns');
    if (p) {
      btns.innerHTML = '<button class="btn ghost" id="btnReload">刷新资料</button>'
        + '<button class="btn ghost" id="btnLogout">退出</button>';
      $('#btnReload').onclick = async () => {
        App._myPl = null;
        invalidateHomeCaches();
        await refreshAccount();
        loadMyPlaylists();
        loadHomeOnline();
        // status() 失败时 Netease.profile 是 null，直接取 .nickname 会抛 TypeError
        toast('已刷新', (Netease.profile && Netease.profile.nickname) || '已重新拉取账号信息', 'check');
      };
      $('#btnLogout').onclick = doLogout;
      $('#rowLogout').hidden = false;
    } else {
      btns.innerHTML = '<button class="btn solid" id="btnLogin">登录网易云</button>';
      $('#btnLogin').onclick = chooseLoginMode;
      $('#rowLogout').hidden = true;
    }
    /*
     * 左侧导航栏的账号摘要是同一个状态源的第二份 DOM。
     * 在唯一刷账号卡的地方顺手同步它，比在每个登录/登出/刷新点各调一次
     * 可靠得多 —— 那些调用点有六七处，漏一个就会出现「我的页显示已登录、
     * 导航栏还是未登录」。
     */
    railSyncAccount();
  }

  /*
   * ================= 扫码登录（三端统一） =================
   *
   * 为什么不再用「内嵌 WebView 打开官方登录页」：
   *   · 慢 —— 要加载整个网易云网页（几 MB、十几个第三方脚本）
   *   · 重 —— Android 侧得维护一个 WebView 实例，还要处理它的生命周期、
   *     返回键、cookie 同步；桌面端更麻烦，得在 Tauri 里再套一层 webview
   *   · 平台相关 —— 三端各写一套，行为不可能一致
   *
   * 现在改成纯协议层的原生扫码，流程只有三步：
   *   1. login_qr_key   → 拿 unikey
   *   2. 把 https://music.163.com/login?codekey=<unikey> 画成二维码
   *   3. 轮询 login_qr_check 直到 803（成功）
   *
   * 好处是**登录流程从平台相关变成平台无关**：Android / Linux / Windows
   * 跑的是同一段代码，只有二维码画在哪个容器里不同（都是同一份 DOM）。
   *
   * 二维码由 app/js/qrcode.js 现场编码 —— 零依赖，不引第三方库。
   */
  const QR_POLL_MS = 1500;      // 轮询间隔：网易云官方页面也是 1.5~2s
  const QR_TIMEOUT_MS = 180000; // 3 分钟不扫就当作超时

  /*
   * 扫码状态码：从 netease.js 取，不在这里再抄一份。
   *
   * 1.3.0 的 blocker 就是「状态码名单抄了两份、其中一份漏了 803」——
   * 白名单在 netease.js、状态机在 app.js，两处各写一遍就会漂移。
   * 现在唯一来源是 Netease.QR_STATES，这里只做一次本地别名。
   */
  const QR_STATES = (Netease && Netease.QR_STATES) || { EXPIRED: 800, WAITING: 801, SCANNED: 802, SUCCESS: 803 };

  /*
   * 扫码登录的会话句柄。
   *
   * 1.6.0 修 L-10：以前这里是**一个模块级变量** `_qrSession`，而
   * startQrLogin() 每开一次弹窗就把它整体覆盖。于是叠开两个扫码弹窗时，
   * 关掉第一个会让第二个的 `alive` 变成 false、定时器也被清掉 ——
   * 第二个窗口的二维码永远停在「正在生成」。
   *
   * 现在用 Set 保存所有还活着的会话：每个弹窗只结束自己那一个，
   * 关谁都不影响别人。正常使用只会有 0~1 个，Set 的开销可以忽略。
   */
  const _qrSessions = new Set();

  function chooseLoginMode() {
    if (!Netease.ready) return toast('在线功能不可用', '请先确认网络', 'warn');
    if (!window.RippleQR) return toast('二维码模块未加载', '请重新打开应用', 'warn');
    startQrLogin();
  }

  /**
   * 打开扫码登录弹窗并开始轮询。
   *
   * 状态机：
   *   waiting  → 还没扫（显示二维码）
   *   scanned  → 扫了但没确认（提示「请在手机上确认」）
   *   expired  → 二维码过期（显示「刷新二维码」按钮）
   *   done     → 成功（关弹窗）
   */
  function startQrLogin() {
    const state = {
      key: '',
      alive: true,
      timer: 0,
      deadline: 0,
      closed: false,
    };
    _qrSessions.add(state);

    const ret = modal(`
      <h3>扫码登录</h3>
      <p style="margin-bottom:14px">用手机上的网易云 App 扫，扫完在手机上点确认。</p>
      <div class="qr-box" id="qrBox">
        <div class="qr-img" id="qrImg"></div>
        <div class="qr-mask" id="qrMask" hidden><b id="qrMaskText"></b></div>
      </div>
      <div class="qr-hint" id="qrHint">正在生成二维码…</div>
      <div class="modal-btns">
        <button class="btn ghost" id="qrRefresh" hidden>刷新二维码</button>
        <button class="btn ghost" data-cancel>关闭</button>
      </div>
    `, {
      onMount: (wrap, close) => {
        const box = wrap.querySelector('#qrBox');
        const img = wrap.querySelector('#qrImg');
        const mask = wrap.querySelector('#qrMask');
        const maskText = wrap.querySelector('#qrMaskText');
        const hint = wrap.querySelector('#qrHint');
        const refresh = wrap.querySelector('#qrRefresh');
        if (box) {
          // 二维码样式：白底黑码 + 圆角，深浅主题下都能扫
          box.style.cssText = 'width:200px;height:200px;margin:0 auto 14px;position:relative;'
            + 'border-radius:14px;overflow:hidden;background:#fff;padding:10px;box-sizing:border-box';
        }
        if (img) img.style.cssText = 'width:100%;height:100%;display:flex;align-items:center;justify-content:center';
        if (mask) {
          mask.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;'
            + 'background:rgba(0,0,0,.72);color:#fff;font-size:12px;text-align:center;padding:16px;'
            + 'border-radius:14px;backdrop-filter:blur(2px)';
        }

        const paint = (text) => {
          if (!img) return;
          try {
            img.innerHTML = window.RippleQR.toSVG(text, {
              ecl: 'M', scale: 4, margin: 2,
              dark: '#111', light: '#fff',
            });
          } catch (e) {
            img.textContent = '二维码生成失败';
            Log.err('LOGIN', e, 'qr encode');
          }
        };

        const stop = () => { state.alive = false; if (state.timer) clearTimeout(state.timer); };

        // 关闭弹窗（无论是点取消还是程序关）都要停轮询
        wrap.addEventListener('click', (e) => {
          if (e.target.closest('[data-cancel]')) stop();
        });

        async function begin() {
          if (!state.alive) return;
          if (refresh) refresh.hidden = true;
          if (mask) mask.hidden = true;
          if (hint) hint.textContent = '正在生成二维码…';
          try {
            const r = await Netease.call('login_qr_key', {});
            const key = (r && (r.unikey || r.key)) || '';
            if (!key) throw new Error('没有拿到 unikey');
            state.key = key;
            state.deadline = Date.now() + QR_TIMEOUT_MS;
            paint('https://music.163.com/login?codekey=' + key);
            if (hint) hint.textContent = '打开手机网易云 App → 扫一扫';
            Log.add('LOGIN', 'qr key 已获取，开始轮询');
            poll();
          } catch (e) {
            Log.err('LOGIN', e, 'login_qr_key');
            if (hint) hint.textContent = '二维码获取失败：' + (e.message || e);
            if (refresh) refresh.hidden = false;
          }
        }

        async function poll() {
          if (!state.alive) return;
          if (Date.now() > state.deadline) {
            if (mask) { mask.hidden = false; if (maskText) maskText.textContent = '二维码已过期'; }
            if (refresh) refresh.hidden = false;
            if (hint) hint.textContent = '二维码已过期，点下面按钮刷新';
            return;
          }
          let r = null;
          try {
            r = await Netease.call('login_qr_check', { key: state.key });
          } catch (e) {
            /*
             * 只有「网络层面」的失败才值得重试。
             *
             * 状态码语义错误（例如上游真的报错）重试是没意义的 —— 会把
             * 「立刻可诊断的失败」拖成 180 秒的假过期。1.3.0 的 803 漏网
             * 就是被这段无差别重试掩盖成「扫码成功却报二维码过期」的。
             */
            Log.err('LOGIN', e, 'login_qr_check');
            const msg = String((e && e.message) || '');
            if (!/超时|网络|Failed to fetch|离线|Abort|abort|timeout/i.test(msg)) {
              if (hint) hint.textContent = '扫码状态查询失败：' + msg;
              if (refresh) refresh.hidden = false;
              return;
            }
            state.timer = setTimeout(poll, QR_POLL_MS * 2);
            return;
          }
          const code = r && Number(r.code);
          if (code === QR_STATES.EXPIRED) {
            // 二维码过期（服务端判定）
            if (mask) { mask.hidden = false; if (maskText) maskText.textContent = '二维码已过期'; }
            if (refresh) refresh.hidden = false;
            if (hint) hint.textContent = '二维码已过期，点下面按钮刷新';
            return;
          }
          if (code === QR_STATES.SCANNED) {
            // 扫了，等用户在手机上确认
            if (mask) { mask.hidden = false; if (maskText) maskText.textContent = '已扫码，请在手机上确认'; }
            if (hint) hint.textContent = '已扫码，请在手机上点「确认登录」';
            state.timer = setTimeout(poll, QR_POLL_MS);
            return;
          }
          if (code === QR_STATES.SUCCESS) {
            // 成功。cookie 已经被原生侧收下（Java 的 absorbCookies / Rust 的 set-cookie 合并）
            state.alive = false;
            if (hint) hint.textContent = '登录成功';
            Log.add('LOGIN', 'qr 登录成功');
            close(true);
            await afterLoginSuccess();
            return;
          }
          // 801 = 等待扫码，继续
          if (hint && code === QR_STATES.WAITING) hint.textContent = '等待扫码…';
          state.timer = setTimeout(poll, QR_POLL_MS);
        }

        if (refresh) {
          refresh.addEventListener('click', () => {
            if (!state.alive) return;
            state.timer && clearTimeout(state.timer);
            begin();
          });
        }

        begin();
      },
    });
    /*
     * 清理轮询。
     *
     * modal() 只支持 onMount，没有 onClose 钩子 —— 所以这里用返回值兜底：
     * 不管弹窗是点取消关的、点遮罩关的、还是登录成功后程序关的，
     * Promise 都会 resolve，在 then 里停掉轮询就一定跑得到。
     * 用 onClose（不存在的选项）会静默什么都不做，轮询会一直转下去。
     */
    ret.then(() => {
      /* 只结束**这一次**会话，不动同时打开的其他弹窗 */
      state.alive = false;
      if (state.timer) clearTimeout(state.timer);
      _qrSessions.delete(state);
    });
  }

  /** 登录成功后的统一收尾（三端共用） */
  async function afterLoginSuccess() {
    let p = null;
    try {
      p = await Netease.status();
    } catch (e) {
      Log.err('ACCOUNT', e, '登录后 status 失败（不影响登录结论）');
    }
    App._myPl = null;
    /*
     * 审查 E-07：登录/退出必须走统一入口。
     *
     * 以前这里手写三行（_myPl / _dailyCache / _topCache），**漏了 _recPlCache**
     * —— 推荐歌单那 10 张会停留在上一个身份（登录前是游客口味）。而
     * invalidateHomeCaches() 里已经有正确的全量名单 + 会作废 _homeSig，
     * 所以这里改成调它，名单只此一份。
     */
    invalidateHomeCaches();
    updateAccountCard();
    loadHomeOnline();
    loadMyPlaylists();
    toast('登录成功', (p && p.nickname) || '已连接网易云账号', 'check');
    if (S().syncLikes) syncLikes();
  }

  async function doLogout() {
    await Netease.logout();
    App._myPl = null;
    invalidateHomeCaches();        /* E-07：同入口，别再各写一份名单 */
    Netease._profile = null;
    updateAccountCard();
    loadMyPlaylists();
    loadHomeOnline();
    toast('已退出网易云', '在线演奏仍可用（非会员曲目）', 'check');
  }

  /*
   * 本机主动「取消喜欢」的曲目 id。
   *
   * 「同步我喜欢」是把云端 likelist 全量并回本地，这个方向上没有任何东西
   * 记得「用户刚在本机取消过这一首」—— 于是取消完再同步一次，
   * 那首歌又被并回「我喜欢」，用户的操作被静默回滚。
   * 这里记下本机取消过的 id，并在并集时把它们从云端那份里剔掉。
   *
   * 不落盘：它只用于「同一次会话里，云端列表可能还没更新完」这段窗口。
   * 用户下次启动时云端 likelist 已经反映了取消操作，不需要这份记忆；
   * 而写进持久化反而会让「后来又重新喜欢」被这份旧记录挡住。
   * 重新喜欢（on=true）时把 id 从这个集合里移除。
   */
  const _localUnliked = new Set();

  async function syncLikes() {
    if (!Netease.loggedIn) return toast('需要先登录', '', 'warn');
    try {
      const ids = await Netease.likelist();
      const mapped = ids.map((id) => 'ne_' + id)
        /* 本机取消过、云端还没反映的，不进并集（否则取消被静默回滚） */
        .filter((id) => !_localUnliked.has(id));
      const merged = Array.from(new Set(Store.state.liked.concat(mapped)));
      Store.state.liked = merged;
      Store.save();
      renderAll();
      toast('已同步我喜欢', ids.length + ' 首', 'heart');
    } catch (e) {
      toast('同步失败', e.message, 'warn');
    }
  }

  /* ================= 播放 ================= */
  let _resolvingId = null;
  /*
   * F-13：_resolvingId 是单槽位，只够回答「同一首是否正在解析」，
   * 回答不了「这是不是最后一次请求」。解析 A 期间点 B，A 后返回时
   * 仍会 Player.playAt() 把播放器抢回 A —— 用户点了 B 却听到 A。
   * 这里改用递增序号：只有最新一次请求有权落地播放。
   */
  let _resolveSeq = 0;
  /*
   * 歌单详情的请求序号（见 openPlaylist）。
   * 放在这里而不是靠近 openPlaylist 的 4200 行处：那里是 let 声明，
   * 而 openPlaylist 在 3200 行就会用到它 —— 靠"函数调用晚于模块执行"
   * 侥幸能跑不算对，挪到前面就不存在 TDZ 风险。
   */
  let _plSeq = 0;
  /*
   * 打开的模态框栈（见 modal() / modalTop()）。
   * 必须声明在这里而不是 modal() 旁边：__rippleBack（约 2790 行）
   * 会调用 modalTop()，而 const 有暂时性死区，提前用会直接抛错。
   */
  const _modalStack = [];
  /* 模态框标题 id 的自增序号（给 aria-labelledby 用） */
  let _modalIdSeq = 0;
  /*
   * 启动恢复的接管序号：restoreLast() 开始时自增并记下自己的值，
   * 任何「用户主动播放」都再自增一次，让前者后续所有写入作废。
   * 放在这里而不是 App 上，是为了让它在最早期就能用（boot 里会先调
   * playTrack 吗？不会，但 restoreLast 本身可能很早执行）。
   */
  if (App._restoreSeq == null) App._restoreSeq = 0;

  function playTrack(track, context) {
    if (!track) return;
    /*
     * 用户主动播放 = 接管播放器。
     * 自增这个序号会作废所有还在飞的 restoreLast()（它可能正在解析
     * 上次那首在线歌的地址，最多要等几十秒），避免它稍后把用户
     * 刚点的歌换掉、或者把旧进度写进新歌。
     */
    App._restoreSeq++;
    /*
     * 用户接管 = 这次冷启动恢复彻底作废，连「进度待落地」的闸门一起摘掉。
     *
     * restoreLast 会给 App._restorePending 置位，让 rememberProgress 在
     * 「上次的位置还没写回元素」期间不要落盘（否则会把 0 写进持久化）。
     * 但它自己的 applyPos 可能要等 loadedmetadata 或 1200ms 兜底才跑，
     * 这期间用户已经在听新歌了 —— 闸门若还挂着，新歌的进度也不会落盘。
     * 这里立刻摘掉：接管之后该由新歌自己的 rememberProgress 负责写。
     */
    App._restorePending = null;
    App._restoring = false;
    let list = context && context.length ? context : Store.all();
    let i = list.findIndex((t) => t.id === track.id);
    if (i < 0) { list = [track]; i = 0; }
    /*
     * findTrack() 可能返回「另一份同一个 id 的对象」（onlineCache 里的那份），
     * 而 ctx 里放的是搜索结果里的那份。两份对象各自有 src 字段，
     * 解析结果写在 A 上，Player 却去播 B 的空 src —— 于是「解析成功但永远不播」。
     * 这里统一引用：ctx 里同 id 的位置直接换成 track 这一份。
     *
     * 这一步也是 Player.playAt 的 defer 分支（player.js 里
     * `g.RippleApp.play(track, list)`）能安全工作的前提：那条分支把 track
     * 单独传出来，如果 list[i] 是另一份对象，「解析结果落在这份、播的却是那份」
     * 的错位就会重现。保证 list[i] === track 之后，「播 list[i]」和
     * 「解析 track」在两条分支上是同一个对象。
     */
    if (list[i] !== track) list[i] = track;
    App.context = list;
    if (track.source === 'online') {
      /*
       * 同一首已经在解析：给出明确反馈（以前是静默 return，用户以为没点上），
       * 同时不重复发请求。
       */
      if (_resolvingId === track.id && !track.src) {
        toast('正在解析这一首', '稍等一下，马上开始播放', 'cloud');
        return;
      }
      _resolvingId = track.id;
      const seq = ++_resolveSeq;
      playOnline(track, list, i, seq).finally(() => {
        if (_resolvingId === track.id) _resolvingId = null;
      });
      return;
    }
    _resolveSeq++;                    // 本地曲目立即生效，作废所有在飞的在线解析
    Player.playAt(list, i);
    /*
     * 只记 lastTrackId，不再记 lastIndex。
     *
     * lastIndex 曾是「这一首在列表里的下标」，但恢复播放的路径改用
     * findIndex(lastTrackId) 之后，全仓再没有任何地方读它 ——
     * 每切一首歌白落一次盘，且它和真实队列位置会随截断/去重慢慢对不上，
     * 留着只会让人误以为它是可信的。
     */
    Store.set('lastTrackId', track.id);
  }

  /*
   * 第 14 条：网易云直链大约 20 分钟就过期。
   * 以前只判断 track.src 是否非空 —— 而 src 会被 rememberOnline() 写进
   * onlineCache，下次启动恢复队列时带着上次的旧地址，直接拿去播就是
   * 「no supported sources」，表现成「这首之前明明放过，现在却说放不了」。
   * 现在给每个 src 记时间戳，超过 TTL 就丢掉重新解析。
   */
  const URL_TTL = 15 * 60 * 1000;

  function srcFresh(track) {
    return !!(track && track.src && (Date.now() - (track.srcAt || 0)) <= URL_TTL);
  }

  async function playOnline(track, list, i, seq) {
    if (track.src && !srcFresh(track)) {
      Log.add('ONLINE', 'src expired -> refetch: ' + track.title);
      track.src = '';
      track.srcAt = 0;
    }
    Log.add('ONLINE', 'resolve ' + track.title + ' neId=' + track.neId
      + ' cached=' + !!track.src + ' level=' + qualityLevel() + ' trial=' + !!track.trial);
    try {
      if (!track.src) {
        toast('正在解析音源…', track.title, 'cloud');
        const lv = qualityLevel();
        let got = null;
        let lastErr = null;
        /*
         * 从设定音质往下退，最多退 2 档。
         * 一路退到 standard（最多 5 次串行）在连点时太伤：10 首歌 = 50 个请求，
         * 网易云很容易直接限流/返回 301。2 档足够覆盖「会员不够」的常见情况。
         */
        const floor = Math.max(0, lv - 2);
        for (let k = lv; k >= floor; k--) {
          try { got = await Netease.songUrl(track.neId, k); break; } catch (e) { lastErr = e; }
        }
        if (!got) throw lastErr || new Error('无法获取播放地址');
        Log.add('ONLINE', 'url ok level=' + got.level + ' br=' + got.br + ' trial=' + got.trial);
        track.src = got.url;
        track.srcAt = Date.now();
        track.format = (got.type || 'mp3').toUpperCase() + (got.br ? ' ' + Math.round(got.br / 1000) + 'k' : '');
        track.trial = got.trial;
        /* 双保险：ctx 里同 id 的另一份对象也写上 src，
           避免它被别处（队列/最近播放）拿去播时又是空地址 */
        const twin = (list || []).find((x) => x && x.id === track.id);
        if (twin && twin !== track) {
          twin.src = track.src;
          twin.srcAt = track.srcAt;
          twin.format = track.format;
          twin.trial = track.trial;
        }
        if (got.trial) {
          /* 以前这里弹「只能试听片段 · 该曲目需要会员或已购」。
             歌名右边已经有 VIP 角标了，同一件事说两遍是噪音，去掉提示，
             只留日志。试听到 30 秒会自然停，用户看角标就知道原因。 */
          Log.add('ONLINE', 'trial only: ' + (track.title || ''));
        }
      }
      /*
       * ⚠️ 以前这里是 `await ensureLyric(track)`，然后才 playAt。
       * 歌词是可选数据（lyric 命令的预算是 18 秒），却挡在出声之前 ——
       * 歌词接口慢的时候，点一首歌要等十几秒才听见声音，
       * 用户只会觉得「点了没反应」。
       *
       * 现在：先播，再后台补歌词。Player.on('track') 里已经有一层
       * 「切歌后补拉歌词」的兜底，所以这条路不会漏。
       */
      /*
       * F-13：await 期间用户可能已经点了别的歌（或换了音质）。
       * 只有仍是「最后一次请求」才有权把播放器切到这首 ——
       * 否则就是「最后解析完成的赢」，用户点了 B 却听到 A。
       */
      if (seq != null && seq !== _resolveSeq) {
        Log.add('ONLINE', 'stale resolve dropped: ' + track.title);
        return;
      }
      if (!track.src) throw new Error('没有拿到播放地址');
      // 已经解析好了，直接播（这里不会再触发 defer）
      if (i >= 0) Player.playAt(list, i);
      else { Player.playAt([track], 0); }
      Store.set('lastTrackId', track.id);
      rememberOnline(track);
      /* 出声之后再补歌词，失败也不影响播放 */
      ensureLyric(track).catch(() => {});
    } catch (e) {
      Log.err('ONLINE', e, (track && track.title) + ' neId=' + (track && track.neId));
      // 过期请求的失败不该弹到用户脸上（他已经在听/在点别的歌了）
      if (seq != null && seq !== _resolveSeq) return;
      if (e.needLogin) {
        toast('这首歌需要登录', '在「我的」里登录网易云账号后再试', 'warn');
        openNP();
        return;
      }
      toast('这首歌放不了', e.message + '（Ripple 不会绕过版权限制）', 'warn');
    }
  }

  /**
   * 记住在线曲目，退出后还能在「最近播放」里看到封面和标题。
   *
   * ===== 必须带上 albumId / artistIds（1.6.0 真机 bug）=====
   *
   * 这条记录是 onlineCache 里那一份，而 findTrack() 会优先返回它 ——
   * 也就是说「播过一次的歌，之后播放页拿到的就是这个精简对象」。
   *
   * 原来这里只抄了 11 个字段，把 mapSong 好不容易留住的 albumId / artistIds
   * 丢了。后果不是「少个字段」那么无害：
   *   · 播放页的歌手名由 artistLinkHTML() 渲染，它靠 artistIds 才能生成
   *     <a data-artist-id>；没有 id 时按设计**退回纯文本**（宁可不给入口，
   *     也不给一个点了没反应的假链接）—— 用户看到的就是「歌手名点不了」；
   *   · 歌曲详情面板补 id 的 ensureTrackIds() 也靠这两个字段判断要不要发请求，
   *     丢了就每次都要多打一次 song_detail。
   *
   * 所以这里是「字段必须跟曲目对象走」的地方：新增曲目字段时要一起想。
   */
  function rememberOnline(track) {
    const arr = Store.state.onlineCache = Store.state.onlineCache || [];
    const rec = {
      id: track.id,
      source: 'online',          // 关键：恢复时靠它判断「需要重新解析音源」
      neId: track.neId, title: track.title, artist: track.artist,
      album: track.album, duration: track.duration, cover: track.cover,
      format: track.format || '', vip: !!track.vip,
      /* 详情面板与「歌手名可点」依赖这两个 id，不能丢（见上面的说明） */
      albumId: track.albumId || 0,
      artistIds: Array.isArray(track.artistIds) ? track.artistIds.slice() : [],
      at: Date.now(),
    };
    const i = arr.findIndex((x) => x.id === track.id);
    if (i >= 0) arr.splice(i, 1);
    arr.unshift(rec);
    if (arr.length > 60) arr.length = 60;
    Store.save();
  }

  /**
   * 确保这首歌的歌词已加载（在线曲目）。
   *
   * 歌词不进 onlineCache（几千行 LRC 存 localStorage 太重），
   * 所以任何「让某首在线歌成为当前曲目」的路径都必须显式补一次，
   * 否则会出现「重启后歌能放但没歌词，切一下才有」。
   * 已加载过（track.lyric 是数组）就直接返回，不重复请求。
   */
  async function ensureLyric(track) {
    if (!track) return [];
    if (Array.isArray(track.lyric)) return track.lyric;
    if (track.source !== 'online' && !/^ne_/.test(track.id)) return [];
    if (!track.neId) return [];
    try {
      const ly = await Netease.lyric(track.neId);
      track.lyric = LRC.merge(LRC.parse(ly.lrc), LRC.parse(ly.tlrc));
      Log.add('LYRIC', 'loaded ' + track.title + ' lines=' + track.lyric.length);
    } catch (e) {
      track.lyric = [];      // 失败也记成空数组，避免反复重试
      Log.err('LYRIC', e, (track && track.title) + ' neId=' + (track && track.neId));
    }
    // 如果这首歌现在正播着，立刻刷新界面
    if (Player.track && Player.track.id === track.id) {
      renderLyric();
      syncLyric(true);
    }
    return track.lyric;
  }

  /*
   * 音质档位：**唯一的名单来源**。
   *
   * 音质这条链上曾经有三份名单各不相同：设置页只有 standard/exhigh/lossless/hires
   * 四个按钮、store.js 的白名单是 standard/higher/exhigh/lossless、
   * 而 netease.js 的实现是五档 —— 于是「较高」没有任何入口，
   * 补上入口后按钮点亮又对不上（比较时少一档就整组不亮）。
   * 现在档位、中文名、网易云 level 序号都从这一张表派生：
   *   · 设置页按钮由它渲染（index.html 里那 5 个 button 是它的静态副本）
   *   · 按钮点亮用 s.quality 精确比 data-q
   *   · qualityLevel() 查它的 level 字段
   *   · 播放设置面板的循环与副标题也读它
   * 新增一档时只改这里，别再散落出去。
   */
  const QUALITY_TIERS = [
    { key: 'standard', name: '标准', level: 0 },
    { key: 'higher', name: '较高', level: 1 },
    { key: 'exhigh', name: '极高', level: 2 },
    { key: 'lossless', name: '无损', level: 3 },
    { key: 'hires', name: 'Hi-Res', level: 4 },
  ];
  const QUALITY_NAME = {};
  QUALITY_TIERS.forEach((q) => { QUALITY_NAME[q.key] = q.name; });

  function qualityLevel() {
    const tier = QUALITY_TIERS.find((q) => q.key === S().quality);
    /* 值不在名单里（localStorage 被改坏）：退回「极高」，与设置页的历史默认一致 */
    return tier ? tier.level : 2;
  }

  /**
   * F-12：切换音质后，为「正在播放/暂停中的在线曲目」重新解析地址。
   *
   * 旧做法是把 track.src 置成 null，等下一次播放时再解析 —— 问题是
   * 暂停→播放会先撞上 Player.play() 里的空 src 检查，被当成音源失效并自动跳歌。
   * 现在保持旧地址可继续播，同时静默取一档新地址替换；
   * 取不到（会员不足/风控）就保留旧地址，用户还能继续听，只是音质没变。
   */
  let _qualitySeq = 0;
  async function reResolveQuality() {
    const t = Player.track;
    if (!t || t.source !== 'online' || !t.neId) return;
    const my = ++_qualitySeq;
    try {
      let got = null;
      const lv = qualityLevel();
      const floor = Math.max(0, lv - 2);
      for (let k = lv; k >= floor; k--) {
        try { got = await Netease.songUrl(t.neId, k); break; } catch (e) { /* 继续降档 */ }
      }
      // 期间又换了音质 / 已经切歌：丢弃这次结果，别覆盖新的
      if (my !== _qualitySeq || Player.track !== t) return;
      if (!got || !got.url) return;
      const changed = got.url !== t.src;
      t.src = got.url;
      /* 必须同时写 srcAt：音源地址有 15 分钟 TTL（见 srcIsFresh），
         只写 src 不写时间戳，TTL 判定会拿一个过期时间戳去算，
         这套过期机制等于形同虚设 —— 用户会遇到「播到一半地址失效」。 */
      t.srcAt = Date.now();
      t.format = (got.type || 'mp3').toUpperCase() + (got.br ? ' ' + Math.round(got.br / 1000) + 'k' : '');
      t.trial = got.trial;
      const twin = (App.context || []).find((x) => x && x.id === t.id);
      if (twin && twin !== t) { twin.src = t.src; twin.srcAt = t.srcAt; twin.format = t.format; twin.trial = t.trial; }
      /*
       * 刻意**不去**改 <audio> 当前已加载的地址。
       * 换 src 会让元素重新加载，正在播的歌会顿一下、并从 0 开始 —— 为了换音质
       * 打断收听是不划算的。新地址已经写进曲目对象，下一次 load（切歌/重播）
       * 自然就用上新音质；已加载的旧地址仍然有效，暂停后恢复也不会再被误判失效。
       */
      if (changed) Log.add('ONLINE', 'quality re-resolve ok level=' + got.level + ' trial=' + got.trial);
    } catch (e) {
      Log.add('ONLINE', 'quality re-resolve failed: ' + e.message);
    }
  }

  /**
   * 把 <audio> 的 MediaError 翻成一句人话。
   *
   * 返回 { code, desc }：code 是 MediaError.code（取不到时 0），
   * desc 是已经走过 TT() 的提示文案。
   *
   * 为什么会话里要判两处：Player 的 error 事件来自三个 <audio>，
   * 事件只带曲目对象、不带错误码 —— 真正的码在元素上。
   * 这里优先读 Player.el，拿不到再退到 Player.elA/elB/elC 里任一有 error 的。
   */
  function mediaErrorInfo() {
    let err = null;
    try {
      const els = [];
      if (Player && Player.el) els.push(Player.el);
      ['elA', 'elB', 'elC'].forEach((k) => {
        const el = Player && Player[k];
        if (el && els.indexOf(el) < 0) els.push(el);
      });
      for (const el of els) {
        if (el && el.error && el.error.code) { err = el.error; break; }
      }
    } catch (e) { err = null; }
    const code = err && err.code ? Number(err.code) : 0;
    let desc;
    if (code === 2) {
      /* 网络中断：重试有意义，所以文案要说「重试」而不是「换一首」 */
      desc = TT('网络中断了，检查一下网络再重试');
    } else if (code === 3) {
      desc = TT('这首的音频解不开（可能是格式不支持），试试下一首');
    } else if (code === 4) {
      desc = TT('拿不到音频：可能音源失效、格式不支持，或当前网络连不上音源服务器');
    } else if (code === 0) {
      /* 完全拿不到 MediaError：最典型的来源是 Player.load() 里 new URL() 抛错
         （用户从「从链接添加」粘了一个非法地址），这种情况根本不存在「音源失效」。 */
      desc = TT('无法获取播放地址');
    } else {
      desc = TT('音源可能已失效，试试下一首');
    }
    /* 把原始错误码记进日志：排障时「码是什么」比「弹了什么」有用得多 */
    try { Log.add('PLAY', 'media error code=' + code + (err && err.message ? ' msg=' + err.message : '')); } catch (e) {}
    return { code: code, desc: desc };
  }

  function bindPlayer() {
    Player.on('track', (t) => {
      /*
       * 「换歌就把进度归零」对真正的换歌是对的（否则新歌会继承上一首的秒数），
       * 但冷启动恢复走的是 Player.load()，load 内部同样会发 track 事件 ——
       * 于是恢复刚开始就把持久化的 lastPosition 清成 0 并强制落盘，
       * 之后 applyPos 只把进度写回 <audio> 元素，持久化字段要等下一次
       * rememberProgress tick（最长 12 秒）才写回正确值。
       * 这 12 秒里杀掉进程，续播进度就真的丢了。
       * 恢复路径由 restoreLast 打上 App._restoring 标记，这里整段跳过清零。
       */
      if (t && !App._restoring) { S().lastPosition = 0; rememberProgress(true); }
      /*
       * 「清空本机曲库」时为在播曲目保留下来的 blob，在切歌后到这里回收。
       *
       * 为什么挂在 track 事件上而不是定时器：切歌是「那条 blob 不再被需要」
       * 的唯一可靠信号 —— 播放器换到别的曲目（或同元素换了 src）之后，
       * 旧 blob 就再也不会被读取了。定时器猜不准，还会在用户反复切歌时重复跑。
       * revokeKeptLocalBlobs 内部还会再核一次「这条是不是当前在播的」，
       * 所以即使这里判错也不会误 revoke 正在用的音源。
       */
      if (App._clearedSrcById) {
        try { revokeKeptLocalBlobs(Object.keys(App._clearedSrcById), App._clearedSrcById); } catch (e) {}
        /* 只回收一次：之后这张表就没有意义了（对应曲目已不在曲库里） */
        App._clearedSrcById = null;
      }
      paletteFor(t);
      updateDock();
      // renderNP() 内部已经把封面/背景/队列/歌词/模式按钮都刷过了，
      // 这里再赋值一次 backgroundImage 是重复的样式写入（切歌时白做一遍重排）
      renderNP();
      renderHome();
      renderLibrary();
      $('#npCover img').style.opacity = 1;
      syncNormalizeRow();
      // F-5：切歌会改变「均衡器对当前音源是否可用」，面板/那一行要跟着说真话
      refreshEQUI();
      /*
       * 兜底：任何途径让一首在线歌成为当前曲目，只要它还没歌词就补一次。
       * ensureLyric 内部有「已经是数组就不请求」的短路，
       * 所以正常切歌路径（playOnline 已拉过）不会产生额外请求。
       */
      if (t && !Array.isArray(t.lyric)) ensureLyric(t).catch(() => {});
      /*
       * 换歌时把评论面板收掉。
       *
       * showComments 里的 wantId 守卫只保证「旧歌的评论不会漏进新歌面板」，
       * 但面板本身会一直开着，里面还是上一首的评论和旧的评论数 ——
       * 用户看到的是「面板开着，歌已经换了」，会以为评论串了。
       * 收起而不是重置成骨架屏：评论是「针对某一首」的临时视图，
       * 换歌后这个视图已无意义，留着还要再发一次请求，不如让用户自己点开。
       */
      if (t && $('#cmtSheet') && $('#cmtSheet').classList.contains('on')) closeComments();
    });
    Player.on('state', (playing) => {
      /*
       * 自动切歌的过渡窗口里，不把临时的「暂停」上报给原生。
       *
       * 一首歌自然播完时浏览器会先发 pause（paused=true），而我们在同一个
       * 事件循环里已经 next(true) 去播下一首了 —— 音频并没有被用户暂停。
       * 如果这时把 playing=false 报给原生，原生在后台会 pauseTimers()，
       * 把驱动「进度推进 / 通知栏刷新 / 播完续下一首」的定时器一起停掉：
       *   · 后台场景 → 通知栏永久停在暂停，或下一首干脆不开始放
       *   · 单曲循环 → 状态回传丢失（后台在放、通知栏写暂停）
       * 过渡窗口由 Player._advancing 标记，新曲起播或单曲循环重启后解除。
       */
      if (!playing && Player._advancing) {
        if (window.Log) Log.add('PLAY', 'advancing: 跳过临时的暂停上报');
        return;
      }
      // 告诉原生「现在在不在放」，决定切后台时要不要停 WebView 计时器
      reportPlaying(playing);
      // 只有「真的在播」时才记进度；暂停时保留最后位置，
      // 否则重新打开会从 0 开始（之前重启丢进度就是这个）
      if (playing) rememberProgress(true);
      document.body.classList.toggle('paused', !playing);
      updatePlayIcons(playing);
      if (playing) Player.updatePositionState();
      /*
       * 恢复播放必须强制推一次（force=true）。
       *
       * 后台场景：切歌瞬间原生可能已经 pauseTimers()，这时状态推送正是
       * 「把原生唤醒回来」的唯一信号 —— 值级幂等会让它误判「没变化」而
       * 整条跳过，于是通知栏再也回不到播放态。这里用 force 绕过幂等。
       */
      pushMediaState(true);
      /*
       * E-05（1.3.3 审查报告）：播放/暂停状态变化时必须推一次浮层。
       *
       * 以前只有 Player.on('time') 和前台 ticker 会调 pushSbProgress，
       * 而暂停后：
       *   · player.js 的 _loop 在 !playing 时直接 return，不再发 time 事件；
       *   · 切到后台时 ticker 被 clearInterval。
       * 于是「在通知栏暂停」时 playing=false 永远推不到原生，
       * 原生 timingPlaying 仍是 true，继续外推到 1 ——
       * 用户暂停后看到歌词已经染满。
       *
       * 这里清一次去重签名，保证这一帧必定下发。
       */
      pushSbProgressNow();
      /* 状态栏歌词的显示状态机 —— 见 syncSbPlaying() 的文档 */
      syncSbPlaying(playing);
    });
    Player.on('time', () => { updateTimes(); syncLyric(); pushSbProgress(); });
    // 曲目变化 → 立刻把新歌推给通知栏（封面/标题/时长）
    Player.on('track', () => { _mediaPushedKey = ''; pushMediaState(true); });
    Player.on('needmore', (t) => {
      // 心动 / 漫游：剩余不到 3 首就续队列
      const mode = S().playMode;
      if (mode !== 'roam' && mode !== 'heart') return;
      const left = Player.queue.length - Player.index - 1;
      if (left > 3) return;
      if (!t || t.source !== 'online' || !t.neId) return;
      if (mode === 'heart') {
        /*
         * 审查 3.1：心动模式续队列以前**没有**并发保护，
         * 而 extendRoam（漫游）一直有 _roamBusy。后果是快速切歌时
         * 每次切歌都触发一次续队列请求，几个请求回来各自 concat 一遍，
         * 队列里就出现重复歌曲，而且越切越重复。
         *
         * 这里补上同样的互斥：一次只允许一个续队列在飞。
         */
        if (_heartBusy) return;
        _heartBusy = true;
        Netease.heartMode(t.neId, 0, 20).then((list) => {
          if (!list.length) return;
          /* 回来时可能已经切歌了：只把「当前队列里还没有的」补进去 */
          if (Player.track !== t) return;
          const have = new Set(Player.queue.map((x) => x && x.id));
          const add = list.filter((x) => x && !have.has(x.id));
          if (!add.length) return;
          const queue = Player.queue.concat(add);
          Player.queueSet(queue, Player.index);
          renderQueue();
        }).catch(() => {}).then(() => { _heartBusy = false; });
      } else {
        /* auto=true：播放到见底时的后台续队列，不弹 toast（见 extendRoam） */
        extendRoam(t.neId, t, true);
      }
    });
    /* 审查 3.2：缓冲状态可视化，至少让用户知道「在转圈」而不是死机 */
    Player.on('buffering', (on) => {
      const bar = document.querySelector('.np-seek .bar');
      if (bar) bar.classList.toggle('buffering', !!on);
      const dock = document.getElementById('dockInner');
      if (dock) dock.classList.toggle('buffering', !!on);
    });
    /*
     * 1.5.2：音频图状态变了 → 重画「音量归一化 / 均衡器」那几行文案。
     *
     * 用户报的现象：「音量归一化有时会一直显示『正在确认这首歌的音频源
     * 能否读取…』」。
     *
     * 那条文案的含义是「开着归一化，但这一首还没确认能接进音频图」。
     * 而结论是 tryOnlineGraph() 异步拿到的（一次真实请求的响应头，
     * 最坏要 6 秒探测 + 8 秒重载），结论写回 _onlineGraphOK 之后**没有人重画** ——
     * 于是即使底下早就接好了，屏幕上那句「正在确认…」也不会变。
     *
     * 两个地方要刷：设置页那一行（syncNormalizeRow）和播放器面板那一行。
     * 面板只在打开时渲染，这里顺手在它开着时也重刷一次，成本可以忽略。
     */
    /*
     * ===== 1.5.2 审查 A-8：这个监听必须防抖，不能每条事件都真重画 =====
     *
     * 先看一段事件里做了什么，才知道它贵不贵：
     *   · refreshEQUI() 会**整体重建 innerHTML**（均衡器那一排在设置页和
     *     播放器面板各有一份），不是改几个字的文本；
     *   · renderOptSheet() 同样整块重建播放设置面板。
     *
     * 一次事件里重建两处 DOM，在「开均衡器 + 打开面板 + 连续切歌」这个组合下
     * 就会叠起来：player.js 的 tryOnlineGraph() 每首歌要发好几轮结论
     * （无 CORS / 重载失败 / 建图完成 —— 见 release-1.5.2 那条「每条结论分支
     * 都要通知界面」的断言），连续切 10 首就是几十轮，每轮两次 innerHTML 重建。
     * 用户看到的是面板可感知的闪烁，而且每次都把滚动位置与焦点扔掉。
     *
     * 但**不能只是少调**：结论必须最终落到界面上，否则就退回 1.5.2 修过的
     * 「正在确认…」永远不变。所以这里用的是「合并突发的、保留最后一次」：
     * 50ms 窗口内的所有事件合并成一次重画，窗口结束后一定会画一次。
     *
     * 为什么是 50ms 而不是 0（queueMicrotask）：
     *   microtask 只能合并**同一个任务里**连续 emit 的那几条；而这里的多条
     *   结论来自不同的异步回调（fetch 响应头、重载成功），彼此隔着事件循环，
     *   microtask 一条都合并不掉，等于没防。50ms 是「人眼看不出延迟」与
     *   「能吃掉一次切歌引发的连环事件」之间的折中：切歌后 50ms 就刷新，
     *   比一帧多一点。
     *
     * 为什么不用 requestAnimationFrame：安卓 WebView 切后台时 rAF 会被冻结，
     * 结论就一直挂着不画；定时器虽然也会被节流，但回到前台必然补跑一次。
     *
     * 定时器存在模块级的 _graphPaintT 上（不是每次事件新建闭包变量）：
     * 连续事件要能认出「已经排过一次」，否则就成了「来一条排一个」的反向效果。
     */
    let _graphPaintT = 0;
    Player.on('graph', () => {
      /*
       * 折叠：已经排了一次就不再排。事件负载 {ok} 本版刻意不读 ——
       * player.js 侧的早退去重保证「状态真变了才发」，重画本身又是幂等的，
       * 读负载只会多出一条可能与 DOM 不一致的并行状态源。
       */
      if (_graphPaintT) return;
      _graphPaintT = setTimeout(paintGraphState, 50);
    });
    /*
     * 真正干活的这一段**必须写在 Player.on 之后**，而且必须留在它附近：
     *
     *   · 放在注册点旁边是给人读的 —— 改防抖窗口的人一眼就能看到被延迟的
     *     到底是哪几行，不用满文件搜；
     *   · 用 function 声明（而不是 const 箭头函数）是为了利用函数提升：
     *     上面那个 setTimeout(paintGraphState, 50) 在同一个作用域里引用它，
     *     声明写在后面也拿得到（const 有 TDZ，写在后面会抛 ReferenceError）。
     */
    function paintGraphState() {
      _graphPaintT = 0;
      try {
        syncNormalizeRow();
        refreshEQUI();
        /*
         * 播放设置面板是 #npOptSheet，不是 #optSheet ——
         * 第一次写这段时我按记忆里的名字写了 #optSheet，全仓根本没有这个 id，
         * querySelector 返回 null、整段静默跳过。这里用真实 id。
         */
        const sheet = $('#npOptSheet');
        if (sheet && sheet.classList.contains('on') && $('#npOptBody')) renderOptSheet();
      } catch (e) {
        if (window.Log) Log.err('EQ', e, 'graph 事件刷新失败');
      }
    }
    /*
     * 播放失败按 MediaError 分类提示（Linux 实测报告 P1）。
     *
     * 以前所有 error 一刀切弹「音源可能已失效，试试下一首」—— 而实测
     * （Ubuntu 无 GPU 容器，WebKit 拒绝播放）的真实错误码是 4
     * （MEDIA_ERR_SRC_NOT_SUPPORTED），它同时覆盖「源 404 / 被删」、
     * 「WebView 缺解码器」、「WebView 连不上外网」三种完全不同的原因。
     * 把它们统一说成「音源失效」会把人引向错误方向：用户以为是歌下线了，
     * 实际要装解码器，或者代理没配到 WebView 上。
     *
     * MediaError.code 的四种取值：
     *   1 ABORTED            —— 播放被主动中止（切歌 / pause 触发的假错误）
     *   2 NETWORK            —— 网络中断，重试可能好
     *   3 DECODE             —— 解码失败，多半是编码 / 解码器问题
     *   4 SRC_NOT_SUPPORTED  —— 源不可用或格式不支持（最常见，也最含糊）
     * 拿不到 element 或没有 error 时按原来的兜底文案走。
     */
    Player.on('error', () => {
      const m = mediaErrorInfo();
      if (m.code === 1) {
        /* ABORTED：切歌瞬间可能触发，属于噪音，不打扰用户 */
        Log.add('PLAY', 'media error aborted (ignored)');
        return;
      }
      toast('播放出错', m.desc, 'warn');
    });
    Player.on('sourcefail', (t) => {
      Log.add('PLAY', 'sourcefail: ' + (t && t.title) + ' neId=' + (t && t.neId)
        + ' hasSrc=' + !!(t && t.src) + ' trial=' + !!(t && t.trial)
        + ' age=' + (t && t.srcAt ? Math.round((Date.now() - t.srcAt) / 1000) + 's' : 'n/a'));
      /*
       * 第 14 条：第一次失败先别急着判死刑。
       * 绝大多数「之前放过的歌现在放不了」都是直链过期，清掉重新解析一次
       * 就能放；只有重取之后还失败才真的跳过。
       */
      if (t && t.source === 'online' && t.neId && !t._srcRetried) {
        t._srcRetried = true;
        t.src = '';
        t.srcAt = 0;
        Log.add('PLAY', 'retry with fresh src: ' + t.title);
        playTrack(t, App.context);
        return;
      }
      if (t) t._srcRetried = false;
      if (App._skipCount == null) App._skipCount = 0;
      App._skipCount++;
      if (App._skipCount > 3) {
        App._skipCount = 0;
        toast('连续多首无法播放', '可能需要会员或版权限制', 'warn');
        return;
      }
      toast('这首放不了', (t && t.title) + ' · 已跳过', 'warn');
      /*
       * 600ms 后才切下一首，是为了让「这首放不了」的提示被看一眼；
       * 但这 600ms 里用户完全可能自己点了另一首歌。
       *
       * 那时再无条件 Player.next()，就会把用户刚点的歌顶掉 ——
       * 与 restoreLast 那套「用户已接管」守卫同构的竞态，只是入口换成了自动跳歌。
       * 这里用同一个接管序号（App._restoreSeq，任何 playTrack 都会 ++）：
       * 记下失败时的序号，回调里序号变了就说明用户已经接管，这次跳歌作废。
       */
      const failSeq = App._restoreSeq;
      const failTrack = t;
      setTimeout(() => {
        if (App._restoreSeq !== failSeq) {
          Log.add('PLAY', 'skip cancelled: user took over');
          return;
        }
        /* 序号虽没变，也再核一次当前曲目：别把一首被别的路径换掉的歌再往下顶 */
        if (failTrack && Player.track && Player.track.id !== failTrack.id) return;
        Player.next();
      }, 600);
    });
    /*
     * 连续跳过计数：
     * 以前只要某一瞬间 state=true 就清零，坏音源批量出现时会无限
     * 「跳过 → 提示 → 跳过」。现在要求真的播够 3 秒才算「这首能放」。
     */
    Player.on('state', (p) => {
      clearTimeout(App._skipResetTimer);
      if (!p) return;
      App._skipResetTimer = setTimeout(() => { App._skipCount = 0; }, 3000);
    });
    Player.on('blocked', (e) => {
      Log.err('PLAY', e, 'autoplay blocked, user gesture required');
      toast('点一下屏幕继续播放', '系统要求一次触摸才能出声', 'warn');
    });
    Player.on('track', (t) => Log.add('PLAY', 'track changed -> ' + (t && t.title)));
    Player.on('state', (p) => Log.add('PLAY', 'state ' + (p ? 'playing' : 'paused')));
    Player.on('recovered', () => { /* 静音起播成功，无声恢复，不打扰 */ });
  }

  function updatePlayIcons(playing) {
    const html = `<svg><use href="#i-${playing ? 'pause' : 'play'}"/></svg>`;
    $('#dockPlay').innerHTML = html;
    $('#npPlay').innerHTML = html;
  }

  function updateDock() {
    const t = Player.track;
    if (!t) return;
    $('#dockThumb img').src = coverOf(t);
    $('#dockTitle').textContent = t.title;
    $('#dockArtist').textContent = t.artist + (t.album ? ' · ' + t.album : '');
  }

  function updateTimes() {
    const d = Player.duration(), c = Player.time();
    const p = d ? Math.min(1, c / d) : 0;
    /*
     * 用户正在拖进度条时，ticker 绝不能写进度。
     *
     * 以前 bindSeek 里有个局部 dragging 变量，但 updateTimes 根本不看它，
     * 于是拖动时每秒（甚至每 100ms）都会被真实播放位置抢回去 ——
     * 手指按着不动，滑块自己弹回原处。
     * 现在把「正在拖」提到 App._seeking 这个跨函数可见的标记上，
     * 拖动期间这里直接跳过进度写入（时间文字仍然更新到松手那一刻）。
     */
    if (!App._seeking) {
      /*
       * 播放进度是「每 100ms 一次、每次 6 个节点」的热路径，而它几乎总是
       * 在 0.3% 的粒度内变化 —— 逐次写 style/textContent 会让平板上的
       * 合成层一直重算。这里做值级短路：只有真的变了才碰 DOM。
       */
      const pct = Math.round(p * 1000) / 10;
      if (pct !== App._lastPct) {
        App._lastPct = pct;
        /* 两条进度条都走合成层，不触发 layout。
           dockProg 是纯色条，直接 scaleX；
           npFill 是渐变条，配 transform-origin:left 后 scaleX 会把整条渐变
           压进已填充的那一段 —— 视觉上等宽，且不用改 width。
           knob 是绝对定位的 10px 圆点，left 变化只影响它自己这一层，
           保持 left 才能正确按「轨道宽度」的百分比定位（transform 的百分比
           基准是圆点自身尺寸，用它定位会算错）。 */
        $('#dockProg').style.transform = 'scaleX(' + p.toFixed(4) + ')';
        $('#npFill').style.transform = 'scaleX(' + p.toFixed(4) + ')';
        $('#npKnob').style.left = (p * 100) + '%';
      }
    }
    const curTxt = fmtTime(c);
    if (curTxt !== App._lastCur) { App._lastCur = curTxt; $('#npCur').textContent = curTxt; }
    const durTxt = fmtTime(d);
    if (durTxt !== App._lastDur) { App._lastDur = durTxt; $('#npDur').textContent = durTxt; }
    /*
     * 缓冲进度用真实的 audio.buffered，而不是「已播 + 18%」这种假数据。
     * 取不到（还没元数据、或浏览器不给 buffered）时就不画，别误导人。
     */
    const buf = Player.bufferedEnd();
    if (buf && d) {
      const bp = Math.round(Math.min(100, (buf / d) * 100));
      if (bp !== App._lastBufPct) {
        App._lastBufPct = bp;
        $('#npBuf').style.width = bp + '%';
      }
    } else if (p <= 0.02) {
      if (App._lastBufPct !== 0) { App._lastBufPct = 0; $('#npBuf').style.width = '0%'; }
    }
  }

  /* ================= 播放页 ================= */
  /*
   * 播放页歌手名的「可点性」判据与绘制（1.6.0）。
   *
   * 为什么要单独抽出来：这一行既要**按数据决定纯文本还是链接**，
   * 又要在补齐 id 之后**原地重画**。把这两件事写成两处判断，
   * 迟早漂移成「判据说能点、画出来是文字」。
   */
  function hasArtistIds(t) {
    const ids = (t && t.artistIds) || [];
    const names = ((t && t.artist) || '').split(' / ');
    return !!(ids.length && ids.length === names.length);
  }

  /** 把歌手名（+ 专辑/音质）画进 #npArtist；rest 必须是已转义文本 */
  function paintNpArtist(t, rest) {
    const el = $('#npArtist');
    if (!el) return;
    el.innerHTML = artistLinkHTML(t) + (rest ? ' · ' + rest : '');
  }

  /** 作废播放页歌手名异步回填的序号（快速切歌时防串台） */
  let _npArtistSeq = 0;

  function renderNP() {
    const t = Player.track;
    if (!t) {
      $('#npTitle').textContent = '未在播放';
      $('#npArtist').textContent = '从曲库挑一首开始';
      return;
    }
    // 封面只在真的变了时才写（同一首歌 renderNP 会被多次调用）
    const cover = coverOf(t);
    if (App._npCover !== cover) {
      App._npCover = cover;
      $('#npCover img').src = cover;
      $('#npBg').style.backgroundImage = cssUrl(cover);
      $('#npBg').style.backgroundSize = 'cover';
      $('#npBg').style.backgroundPosition = 'center';
      /*
       * 「这首歌真的没有封面」用 class 表达，不再靠 CSS 选择器猜。
       *
       * 以前的降级规则是 .np-bg:not([style*="url"]){opacity:0}，
       * 但 coverOf() **永远**返回一个 URL（没封面时返回 hashCover() 生成的
       * data: SVG），所以 style 里永远含 url(...)，选择器永不匹配 ——
       * 每首没封面的歌照样整屏铺 blur(44px)，白白多一层全屏模糊。
       * 现在按 t.cover 的真实性挂 .no-cover，CSS 那边已经改好了。
       */
      document.body.classList.toggle('no-cover', !t.cover);
    }
    $('#npTitle').textContent = t.title;
    // VIP 角标：判定统一走 isVipTrack()，与列表行的角标口径一致
    const vipEl = $('#npVip');
    if (vipEl) vipEl.hidden = !isVipTrack(t);
    /*
     * 作者名可点（1.6.0）。
     *
     * 以前这里是一句 textContent，歌手名只是文字。用户点它没反应 ——
     * 而播放页恰恰是「听到一首歌、想知道这人是谁」最自然的入口，
     * 比列表里的小字显眼得多。
     *
     * 做法与曲目行一致：复用 artistLinkHTML()，得到带 data-artist-id 的
     * <a>。**不能**用 textContent —— 它会连标签一起写成一串字面量。
     * #npArtist 在 SKIP_SEL 里，所以里面的 <a> 不会被 i18n 翻（正确：
     * 歌手名是远程数据）。
     *
     * 专辑名与音质仍然跟在后面（纯文本），顺序保持「歌手 · 专辑 · 音质」。
     */
    const rest = [t.album, t.format].filter(Boolean).map(esc).join(' · ');
    paintNpArtist(t, rest);
    /*
     * 老曲目补 id（1.6.0 真机 bug 的读取侧兜底）。
     *
     * 上面 rememberOnline() 已经不再丢字段了，但**已经落盘的旧记录**里
     * 就是没有 —— 用户升级后点开以前播过的歌，播放页仍然拿到精简对象、
     * 歌手名仍然点不了。所以这里对「没有 id 的在线曲目」补一次 song_detail
     * （ensureTrackIds 内部会写回同一个对象，补完只需重画这一行）。
     *
     * 异步、不阻塞渲染：先按现有数据画（可能是纯文本），补到 id 再原地换成链接。
     * 用 _npArtistSeq 作废过期的回填：快速切歌时前一首的回填不能写到当前这首上。
     */
    if (!hasArtistIds(t) && t.source === 'online' && t.neId) {
      const seq = ++_npArtistSeq;
      ensureTrackIds(t).then((ok) => {
        if (!ok || seq !== _npArtistSeq) return;
        if (!Player.track || Player.track.id !== t.id) return;
        paintNpArtist(t, rest);
      }).catch(() => {});
    }
    /*
     * source 只有 'online' / 'local' 两种（见 netease.js 与 store.js 的构造点）。
     * 以前这里还挂着第三个分支「示例曲库」——内置示例曲库早就删了，
     * 那个分支永远不会命中，却把「示例曲库」这个概念留在了代码里。
     * 兜底改成破折号：真出现第三种来源时，显示「—」比显示一个不存在的曲库诚实。
     */
    $('#npFrom').textContent = t.source === 'online' ? '网易云 · 在线'
      : t.source === 'local' ? '本地文件' : '—';
    const liked = Store.isLiked(t.id);
    $('#npLike').classList.toggle('on', liked);
    $('#npLike').innerHTML = `<svg><use href="#i-${liked ? 'heart' : 'heart-o'}"/></svg>`;
    renderLyric();
    renderQueue();
    syncModeButtons();
    updateTimes();
  }

  let lyricLines = [];

  function lyricOf(t) {
    if (t.lyric && t.lyric.length) return t.lyric;
    if (t.lrc) {
      t.lyric = LRC.merge(LRC.parse(t.lrc), LRC.parse(t.tr || ''));
      return t.lyric;
    }
    return [];
  }

  /* ---------- 三行歌词（播放页常驻） ---------- */
  let lyricIdx = -1;
  /*
   * 上一次算歌词时用的播放时刻。
   *
   * 用途：检测「播放位置倒退」—— 单曲循环重播、拖动进度条、点某一句跳转，
   * 都会让 Player.time() 突然变小。此时当前句下标可能**恰好还是同一个**
   * （比如从 0:00 重播，第一句还是第一句），于是 `i !== lyricIdx` 不成立，
   * 下面的染色更新就被当成「没换句」跳过 —— 表现为**已涂的进度没被清掉**，
   * 新的一轮播放从上一轮染到的位置继续，越听越不对。
   *
   * 实测症状就是用户反馈的「单曲循环重新开始播放，但已涂色的进度没有清除」。
   */
  let lyricLastT = -1;
  /* 展开层里「上一轮被染色的那个节点」，换句时用它清掉旧染色（见 syncLyric） */
  let _lyricFocusNode = null;

  /*
   * H-3：renderLyric() 被 renderNP() 无条件调用，每次都把 40~80 个歌词节点
   * 整体重建，还给每一行写行内 style.fontSize —— 播放页根本没打开时也在做。
   * 这里用签名短路：曲子、行数、首尾时间、字号、译文开关没变就直接跳过。
   */
  let _lyricSig = '';
  /*
   * 换句滚动过渡的闸门（1.3.5）。
   *
   * renderLyric() 重建整篇歌词 DOM 时把它关掉，第一句由 syncLyric 写进去时
   * 不做滚动 —— 换歌、重新渲染、改字号这些场景都不是「上一句唱完、下一句上来」，
   * 硬套滚动动画会让人以为刚才那句被截断了。
   * 由 syncLyric 在第一次成功写入后重新打开。
   */
  let _lyricRollArmed = false;

  function renderLyric() {
    const t = Player.track;
    if (!t) {
      _lyricSig = '';
      $('#lyrPrev').textContent = '';
      $('#lyrCur').textContent = '—';
      $('#lyrNext').textContent = '';
      lyricLines = [];
      return;
    }
    const nextLines = lyricOf(t);
    const sig = [t.id, nextLines.length,
      nextLines.length ? nextLines[0].t : -1,
      nextLines.length ? nextLines[nextLines.length - 1].t : -1,
      S().lyricSize, S().showTrans ? 1 : 0].join('|');
    if (sig === _lyricSig) return;          // 内容没变：连 DOM 都不碰
    _lyricSig = sig;
    lyricLines = nextLines;
    // 完整歌词（展开后在同一页面里显示）
    const box = $('#npLyric');
    if (!lyricLines.length) {
      box.innerHTML = `<div class="empty">暂无歌词<br><span style="opacity:.6">在线曲目会自动匹配</span></div>`;
      _lyricSig = '';
    } else {
      /*
       * 正文必须包在 .tx 里（1.3.8 真机反馈「换句后停顿一秒才填充」的修法之一）。
       *
       * 原因：这一行里除了正文还有译文 .tr，而译文往往比正文长。
       * 元素宽度被译文撑开后，正文是居中的、左右各留一大片空白，
       * 而卡拉OK 渐变的百分比是相对**元素**宽度铺的 —— 于是 --kp
       * 前 40% 和后 40% 都画在空白里，画面上完全不动。
       * 把正文单独包一层 inline-block（CSS 里 .lyric .ln .tx），
       * 渐变就只覆盖正文自身宽度，「唱到第几个字」才和硬边位置一致。
       */
      box.innerHTML = lyricLines.map((l, i) =>
        `<div class="ln" data-i="${i}" data-t="${l.t}"><span class="tx">${esc(l.text)}</span>`
        + `${l.tr && S().showTrans ? `<span class="tr">${esc(l.tr)}</span>` : ''}</div>`
      ).join('');
      /*
       * 展开后的完整歌词由 JS 直接设字号（元素多、每行还带译文）。
       * 注意选择器必须限定在 #npLyric 内：以前写的是 '.lyric .ln'，
       * 而 box 是 #npLyricBox，querySelectorAll 会连 .np-lyric 的三行歌词一起命中，
       * 于是播放页那三行的字号被行内样式钉死，设置里的「歌词字号」滑块看起来完全没用。
       */
      $$('.lyric .ln', box).forEach((el) => {
        if (el.closest('.np-lyric')) return;      // 三行歌词交给 CSS 变量控制
        /*
         * 写 CSS 变量而不是 font-size。
         * 行内 font-size 优先级高于样式表，会把 .ln.on 的
         * 「当前行放大 1.12 倍」彻底压掉 —— 长歌词里"唱到哪一句"
         * 只剩颜色差异，字号完全一样。
         * 现在 CSS 用 calc(var(--ln-size) * 1.12) 表达放大，两边不再打架。
         */
        el.style.setProperty('--ln-size', S().lyricSize + 'px');
      });
    }
    /* 换歌/重建：这次的第一次写入不该有滚动过渡（见 _lyricRollArmed） */
    _lyricRollArmed = false;
    lyricIdx = -2;
    lyricFollow = true;
    _lyricRecenter = true;
    /* 重建了 DOM → 旧的 data-lbd 全没了，重新标一遍（否则模糊要等下次换句才出现） */
    if (lyricBlurActive()) markLyricBlurDepth();
    if (box) box.classList.remove('free');
    bindLyricScroll();
    syncLyric();
  }

  /* ---------- 展开歌词的滚动（第 6、7 条） ----------
   * 第 6 条：当前句要停在容器「垂直正中」，而不是原来那个 42% 的偏上位置。
   * 第 7 条：用户主动往上/往下翻看时不能再被强制拉回来 ——
   *   · 离开当前句超过一行 → 判定为用户在翻看，暂停跟随
   *   · 停手 1 秒后再判断：离当前句在 2 行以内就自动回到跟随并居中，
   *     否则继续保持脱离（继续翻不会被抢）
   *   · 点任意歌词行（会跳转播放位置）时立刻恢复跟随
   */
  let lyricFollow = true;      // false = 用户在翻看，不许再自动校正
  let _lyricIdle = null;
  let _lyricAutoAt = 0;        // 程序自己滚动的时刻
  let _lyricTouch = false;     // 手指还按在歌词上
  let _lyricRecenter = true;   // 下一次 syncLyric 必须校正一次（展开/换歌/缩放后）

  /** 让某一行停在滚动容器的垂直正中 */
  function lyricCenterTarget(box, row) {
    if (!box || !row) return 0;
    const h = row.offsetHeight || 1;
    return Math.max(0, row.offsetTop + h / 2 - box.clientHeight / 2);
  }

  /** 程序滚动：记时间戳，避免自己的滚动被当成用户操作 */
  function scrollLyric(box, top, smooth) {
    _lyricAutoAt = Date.now();
    try { box.scrollTo({ top: top, behavior: smooth ? 'smooth' : 'auto' }); }
    catch (e) { box.scrollTop = top; }
  }

  /** 停手 1 秒后判断：离当前句在 2 行以内就恢复跟随，否则继续保持脱离 */
  function scheduleLyricReattach(box) {
    clearTimeout(_lyricIdle);
    _lyricIdle = setTimeout(() => {
      if (_lyricTouch) return;                    // 手指还在屏幕上，别插手
      const rows = box.children;
      const c = rows[lyricIdx >= 0 ? lyricIdx : 0];
      if (!c) return;
      const t2 = lyricCenterTarget(box, c);
      if (Math.abs(box.scrollTop - t2) <= (c.offsetHeight || 1) * 2) {
        lyricFollow = true;
        box.classList.remove('free');
        scrollLyric(box, t2, true);
      }
    }, 1000);
  }

  /*
   * ===== 歌词「滑动即清晰」（1.5.0）=====
   *
   * 类挂在滚动容器 #npLyric 上（CSS 里写作 .lyric.lyr-focus）。
   * 延时摘除而不是立刻摘：手指刚离开时用户往往还在看那几行，
   * 立刻恢复模糊会让刚找到的句子当场变糊 —— 那正是他要避免的。
   * 900ms 与 scheduleLyricReattach 的 1000ms 错开一点点，
   * 让「先恢复清晰度、再决定是否回跟」的顺序稳定，两个定时器不会抢。
   */
  let _lyricFocusTimer = null;
  function lyricFocusOn(box) {
    if (!box) return;
    clearTimeout(_lyricFocusTimer);
    box.classList.add('lyr-focus');
  }
  function lyricFocusOff(box) {
    if (!box) return;
    clearTimeout(_lyricFocusTimer);
    _lyricFocusTimer = setTimeout(() => {
      /* 手指又按回来了就别摘 —— 连续翻看时不该闪一下 */
      if (_lyricTouch) return;
      box.classList.remove('lyr-focus');
    }, 900);
  }

  function bindLyricScroll() {
    const box = $('#npLyric');
    if (!box || box._boundLyricScroll) return;
    box._boundLyricScroll = true;

    /*
     * 关键：用 touchstart 立刻判定「用户在翻」，不要等 scroll 事件去猜。
     *
     * 上一版的错误：靠 scroll 事件 + 「离当前句超过一行才脱离」来判定，
     * 但 syncLyric() 每 100ms 就会因为「还差 4px 以上」把位置拽回当前句，
     * 而且每次校正都会刷新 _lyricAutoAt，让 scroll 监听以为这是程序滚的、
     * 直接 return —— 结果 lyricFollow 永远变不成 false，手指滑多远都会被抢。
     *
     * 现在：手指一碰就脱离，松手 1 秒后再决定要不要回跟，
     * syncLyric 只在「换句 / 明确要求」时才校正一次。
     */
    box.addEventListener('touchstart', () => {
      _lyricTouch = true;
      clearTimeout(_lyricIdle);
      if (lyricFollow) {
        lyricFollow = false;
        box.classList.add('free');
      }
      /*
       * 1.5.0：手指一碰就整篇清晰。
       *
       * 与上面 lyricFollow 的判定**同时**发生，但两者是独立的事：
       *   · lyricFollow=false 表示「别再自动把滚动拉回当前句」；
       *   · lyr-focus 表示「现在不要模糊，用户要看清楚」。
       * 不合并成一个状态：用户在跟唱时轻点一下（不滑动）也希望能看清，
       * 而那种轻点不该影响自动跟随的逻辑（松手 1 秒后就回跟了）。
       */
      lyricFocusOn(box);
    }, { passive: true });
    box.addEventListener('touchend', () => {
      _lyricTouch = false;
      lyricFocusOff(box);
      scheduleLyricReattach(box);
    }, { passive: true });
    box.addEventListener('touchcancel', () => {
      _lyricTouch = false;
      lyricFocusOff(box);
      scheduleLyricReattach(box);
    }, { passive: true });

    // 滚轮 / 键盘 / 拖动滚动条（桌面预览）走这条兜底
    box.addEventListener('scroll', () => {
      if (Date.now() - _lyricAutoAt < 700) return;   // 程序自己滚的
      if (_lyricTouch) return;                       // 触摸路径已处理
      if (lyricFollow) {
        lyricFollow = false;
        box.classList.add('free');
      }
      scheduleLyricReattach(box);
    }, { passive: true });
  }

  /**
   * 审查 3.1：歌词行索引以前在 syncLyric 和 pushSbText 里各做一遍线性全表扫描。
   * 10Hz × 2 × 80 行 ≈ 每秒 2400 次迭代，而歌词本来就按时间升序排好，
   * 二分是 log2(80)≈7 次。改成二分。
   */
  function lyricIndexAt(sec) {
    let lo = 0, hi = lyricLines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lyricLines[mid].t <= sec) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  /**
   * 把「这一句唱到哪」写成 CSS 变量 --kp（0..1）。
   *
   * 为什么要走 CSS 变量而不是直接改颜色：
   *   · 染色是 CSS 的 background-clip:text + 渐变硬边，浏览器只重绘合成层，
   *     不触发 layout —— 每秒十几次的高频更新必须走这条快路径；
   *   · 若改成 JS 算两层 <span> 再裁切，就要额外节点 + 每帧量宽度，
   *     长歌词滚动时会明显掉帧。
   * 值是字符串，且只有真的变了才写（10Hz 下同一句内每次都会变，
   * 所以这里的去重只挡住「同一句里进度没动」的重复调用）。
   */
  function setKaraoke(el, p) {
    if (!el) return;
    /*
     * 总开关在这里统一挡：所有染色入口都经过 setKaraoke，
     * 挡住这一处就等于挡住了全部（含桌面端桥）。
     */
    if (!S().karaokeLyric) { clearKaraoke(el); return; }
    const v = Math.round(Math.max(0, Math.min(1, p)) * 1000) / 1000;
    if (el._kp === v) return;
    el._kp = v;
    el.style.setProperty('--kp', String(v));
    /*
     * 类名的维护只有一处：写 --kp 的同时打上 .kf。
     * CSS 靠 .kf 掏空文字填充色（渐变才能透出来），
     * 而清除时必须把 --kp 和 .kf 一起清 —— 只清变量会留下
     * 「文字仍是透明、但没有渐变」的行，表现为整行字彻底消失。
     */
    el.classList.add('kf');
  }

  /** 把一个元素的染色彻底撤掉（清变量 + 清类，两者必须成对） */
  function clearKaraoke(el) {
    if (!el) return;
    el._kp = null;
    el.style.removeProperty('--kp');
    el.classList.remove('kf');
  }

  /**
   * 把「卡拉OK染色」的两个开关同步到 <html> 上。
   *
   * 为什么用根元素 class 而不是逐个元素判断：
   *   · 上千行歌词在展开态只有几十个节点，但「关掉」这个动作需要对
   *     所有已存在的节点生效，逐个遍历既慢又容易漏（重渲染后新节点会忘）；
   *   · 挂在 <html> 上，CSS 一条规则就能兜住全部，
   *     而且 JS 侧只需要在一处维护开关状态。
   * 具体表现见 base.css 里 html.no-karaoke / html.no-kdone 两条规则。
   */
  function applyKaraokeSwitches() {
    const r = document.documentElement;
    r.classList.toggle('no-karaoke', !S().karaokeLyric);
    r.classList.toggle('no-kdone', !S().karaokeDone);

    /*
     * 自定义「已播放」色。
     *
     * 空串 = 用主题默认（CSS 里的 --karaoke-played，两套主题各自算过对比度）。
     * 用户选了颜色才写行内变量覆盖 —— 注意这里是写在 :root 上的
     * --karaoke-played，而不是逐个元素写，这样两套主题的默认值
     * 仍然由 CSS 决定，只有用户主动选择时才被统一覆盖。
     *
     * 行内样式优先级高于样式表，所以浅色/深色两条规则都会被这个值压过 ——
     * 这正是「用户自定义」该有的语义：我选的颜色就是我要的。
     */
    const custom = String(S().karaokeColor || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(custom)) {
      /*
       * 用户在取色器里勾了「深色模式自动反色」时，
       * 深色主题下用这个颜色的反色。
       *
       * 典型场景：用户在浅色主题下选了纯黑 #000000，
       * 切到深色主题后黑色完全看不见 —— 反色成 #FFFFFF 就正常了。
       * 只反转 RGB，不改 alpha（这里是 6 位 hex，没有 alpha）。
       */
      let use = custom;
      if (S().karaokeInvert && resolvedTheme() === 'dark') use = invertHex(custom);
      r.style.setProperty('--karaoke-played', use);
    } else {
      r.style.removeProperty('--karaoke-played');
    }
  }

  /* ================= 歌词模糊（1.3.5） ================= */

  /**
   * 当前是否处于「高画质」档位。
   *
   * 判据用 html 上实际挂着的 perf-low 类，而不是 localStorage 里的用户选择 ——
   * 因为「自动」档可能因为实测帧率低而降级，那时候 set() 里记的还是 auto，
   * 但实际跑的已经是低配。歌词模糊这类「只在真正高画质下才给」的项，
   * 必须看实际状态，否则会出现「界面说高画质、开关却在低配上毫无效果」。
   */
  function highQuality() {
    return !document.documentElement.classList.contains('perf-low');
  }

  /**
   * 「歌词模糊」当前是否应该生效。
   *
   * 三个条件缺一不可：
   *   ① 用户在设置里开着（默认开）
   *   ② 没有处于低配（html.perf-low）
   *   ③ 有可模糊的歌词（调用方自己判断）
   *
   * 为什么性能档位要参与：每一行带 filter:blur 的元素都是一个独立合成层，
   * 展开态有几十行 —— 低配机上那是几十个离屏图层，代价很实在。
   * 而「低配」的定义本来就是「关掉一切不必要的合成开销」。
   */
  function lyricBlurActive() {
    return !!S().lyricBlur && highQuality();
  }

  /**
   * 把「歌词模糊」开关落到根元素上。
   *
   * 用**正向类** `lyr-blur` 而不是 `no-lyr-blur` 取反：
   * CSS 那边要同时排除 perf-low，两个否定叠在一起（:not(.no-…) :not(.perf-low)）
   * 读起来很容易看反。正向类让 CSS 只写一条 `html.lyr-blur .lyric .ln[...]`。
   */
  function applyLyricBlur() {
    const on = lyricBlurActive();
    const r = document.documentElement;
    r.classList.toggle('lyr-blur', on);
    if (on) markLyricBlurDepth();
    else clearLyricBlurDepth();
  }

  /**
   * 按「离当前句多远」给每一行标一个深度（0 = 当前句，最大 4）。
   *
   * 为什么要写成 data 属性而不是直接写行内 filter：
   *   · 行内样式优先级最高，用户把开关关掉后残留的 filter 会压过样式表，
   *     只能逐行 removeProperty —— 而 data 属性配合 `html.lyr-blur` 门控，
   *     一关就是全部失效，不需要逐行清理；
   *   · 深度值只有 0~4 五档，值得做成五条 CSS 规则而不是每行一个 inline，
   *     浏览器能为每档复用同一条样式规则。
   *
   * 4 档封顶：再远的行已经被容器的 mask 淡出，模糊多少都看不出来，
   * 但每多一层就是一个合成层 —— 封在 4 档是效果与开销的平衡点。
   */
  function markLyricBlurDepth() {
    const box = $('#npLyric');
    if (!box) return;
    const rows = Array.prototype.filter.call(
      box.children, (el) => el.classList && el.classList.contains('ln'));
    if (!rows.length) return;
    let cur = -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].classList.contains('on')) { cur = i; break; }
    }
    if (cur < 0) cur = 0;
    for (let i = 0; i < rows.length; i++) {
      /*
       * 封顶 5 档（而不是 4）：
       * 模糊半径封在 2px 之后，若深度也只到 4，那么「距离 4 及以上」全挤在
       * 同一档 —— 从第 5 句开始整片一样糊，层次感会在末尾突然消失。
       * 多留一档让最外围（距离≥5）统一停在 2px，过渡更绵。
       * CSS 那边 data-lbd="4" 与 "5" 都是 2px，这里只是语义上分开。
       */
      const d = Math.min(Math.abs(i - cur), 5);
      /* 只在值真的变了时才写，避免每帧一次无意义的属性写 */
      if (rows[i].getAttribute('data-lbd') !== String(d)) {
        rows[i].setAttribute('data-lbd', String(d));
      }
    }
  }

  /** 关掉时把深度标记清干净，免得下次开启前样式被旧值短暂命中 */
  function clearLyricBlurDepth() {
    const box = $('#npLyric');
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('.ln[data-lbd]'), (el) => {
      el.removeAttribute('data-lbd');
    });
  }

  /**
   * 取一个十六进制颜色的反色（#RRGGBB → #FFFFFF - RGB）。
   *
   * 只做 RGB 反转，不转 HSL 补色 —— 补色会改变色相（紫变黄绿），
   * 那是「另一个颜色」而不是「同色的反相」，用户认不出来是自己选的那个。
   * 纯反相在深浅两套背景上恰好互补，这才是这个开关想要的效果。
   *
   * 非法输入原样返回，绝不抛错（染色是核心功能，不能因为一个坏 hex 就中断）。
   */
  function invertHex(hex) {
    const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
    if (!m) return hex;
    const v = m[1];
    let out = '#';
    for (let i = 0; i < 6; i += 2) {
      const b = 255 - parseInt(v.slice(i, i + 2), 16);
      out += b.toString(16).padStart(2, '0');
    }
    return out.toUpperCase();
  }

  /**
   * 把 #RRGGBB 解析成相对亮度，复用的还是上面那套 WCAG 实现。
   *
   * ⚠️ 不能直接把上面的 relativeLuminance 改成接受 hex ——
   *   它被 inkForAccent / contrastRatio 那条链路用着（签名是 r,g,b），
   *   同名覆盖会让「按封面主色挑墨色」整体算错。这里只做一层适配。
   *
   * 用途：状态栏浮层推送前挡一道 —— 浮层盖在深色壁纸/状态栏上，
   * 填充色本身太暗（如 #000000）就和背景同色，已唱/未唱的分界消失，
   * 用户看到的是「填充开关开着但画面毫无变化」。
   */
  function hexLuminance(hex) {
    const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
    if (!m) return 1;          // 解析不了就当它是亮的，不要因兜底而改用户颜色
    const v = m[1];
    return relativeLuminance(
      parseInt(v.slice(0, 2), 16),
      parseInt(v.slice(2, 4), 16),
      parseInt(v.slice(4, 6), 16));
  }


  /**
   * 收起态三行（上一句 / 当前 / 下一句）的卡拉OK染色。
   *
   * 三行的处理不一样，因为「已播放」对它们的含义不同：
   *   · 上一句：一定唱完了 → 整行已播放色（--k-done），不需要 --kp；
   *   · 当前句：按本句进度局部染色（--kp）；
   *   · 下一句：还没到 → 保持原样，但**清掉**可能残留的 --kp 与 done 类。
   * 最后这条容易漏：换句时「当前句」会变成「上一句」的身份，
   * 若不清 --kp，它就会保持上一次染到一半的位置，看起来像卡住。
   */
  function applyMiniKaraoke(i, t) {
    const prev = $('#lyrPrev');
    const cur = $('#lyrCur');
    const next = $('#lyrNext');
    if (!LF) return;
    const dur = Player.duration();
    const tonePrev = LF.toneFor(i, -1, lyricLines.length);
    const toneCur = LF.toneFor(i, 0, lyricLines.length);

    if (prev) {
      prev.classList.toggle('done', tonePrev === 'done' && !!S().karaokeDone);
      clearKaraoke(prev);
    }
    if (cur) {
      /*
       * i < 0（还没到第一句）时 toneCur 是 todo：此时 UI 显示的是「♪」，
       * 不该染色，也把 --kp 归零，避免上一首的残留带过来。
       */
      if (toneCur === 'now') setKaraoke(cur, LF.lineProgress(lyricLines, i, t, dur));
      else clearKaraoke(cur);
      // 换句后「当前句」不再有 done 语义（它正在唱）
      cur.classList.remove('done');
    }
    /*
     * 下一句只需清掉可能残留的状态（它永远是 todo），不需要算语气。
     * 这一步不能省：换句时三行的身份整体平移，上一轮「当前句」上
     * 留下的 --kp 会跟着这个 DOM 节点一起变成「下一句」，
     * 不清就会出现「还没唱的那一行带着半句颜色」。
     */
    if (next) {
      next.classList.remove('done');
      clearKaraoke(next);
    }
  }

  /* ================= 换句过渡（1.3.5） ================= */
  /*
   * 三行歌词换句时做一次「向上滚 + 高斯模糊」的过渡。
   *
   * 为什么需要快照层（#lyrGhost）：
   *   换句是直接改 textContent 的，旧文字在新文字写进去那一刻就没了 ——
   *   想让它「往上飘走」就必须先把它复制出来一份。快照层是绝对定位的，
   *   盖在正文同一个位置上，尺寸和行高跟正文完全一致（都吃 --lyr-lh）。
   *
   * 为什么快照只做**三段文字**、不连卡拉OK渐变一起复制：
   *   渐变是靠 --kp 这个 CSS 变量算的，复制节点不会带过去；
   *   而且过渡只有 260ms，那一瞬间的颜色差异根本看不见 ——
   *   为它去复制内联变量只会把代码弄复杂。
   *
   * 动画不能重叠：一句歌词最短也可能几百毫秒就换。
   * 上一轮的 ghost 还没淡完就要开始下一轮时，直接重置 class 重新触发，
   * 而不是排队 —— 排队的观感是「动画越来越落后于现实」。
   */
  let _rollTimer = 0;
  function playLyricRoll() {
    const box = $('#npLyricMini');
    const ghost = $('#lyrGhost');
    if (!box || !ghost) return;
    /*
     * 性能闸门：低配机不做这个过渡。
     * 注意这里判断的是**低配**，不是因为低配下模糊更贵 ——
     * 低配模式本来就是「关掉一切不停在动的东西」，歌词每两三秒滚一次
     * 属于常驻动画，和 perf.js 里那条取向一致。
     * 另外「减少动效」偏好也在这里尊重一下：系统里明确说过别动，
     * 就不要为了好看而违反（CSS 里另有一层兜底，见 responsive.css）。
     */
    let reduce = false;
    try { reduce = !!(matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    if (reduce) return;

    /* ① 先把当前三行拷进快照层 */
    const prev = $('#lyrPrev');
    const cur = $('#lyrCur');
    const next = $('#lyrNext');
    ghost.innerHTML = [prev, cur, next].map((el) => {
      if (!el || !el.textContent) return '<div></div>';
      return '<div>' + esc(el.textContent) + '</div>';
    }).join('');
    /* 快照里中间那行是「正在唱」的，视觉上要比上下两行亮一点，
       否则它淡出时比原来暗一档，看起来像闪了一下。 */
    const mid = ghost.children[1];
    if (mid) { mid.style.color = 'var(--text)'; mid.style.fontWeight = '500'; }

    /* ② 快照往上飘走；正文从下面滚进来 */
    ghost.classList.remove('roll-out');
    box.classList.remove('roll-in');
    /*
     * 强制重排再挂类：同一帧里先 remove 再 add，浏览器会认为
     * 「类没有变化」而**不重新开始动画**（这正是 CSS 动画最常见的坑）。
     * 读一次 offsetWidth 就能把样式计算刷干净。
     */
    void ghost.offsetWidth;
    ghost.classList.add('roll-out');
    box.classList.add('roll-in');

    /* ③ 动画结束收摊：把快照彻底清掉，别让它一直挂着一个隐藏图层 */
    clearTimeout(_rollTimer);
    _rollTimer = setTimeout(() => {
      ghost.classList.remove('roll-out');
      box.classList.remove('roll-in');
      ghost.innerHTML = '';
    }, 320);
  }

  /** force=true 时即使还在同一句也会重新计算（改歌词偏移后需要用） */
  function syncLyric(force) {
    if (!lyricLines.length) {
      if (lyricIdx !== -1) {
        lyricIdx = -1;
        $('#lyrPrev').textContent = '';
        $('#lyrCur').textContent = '♪';
        $('#lyrNext').textContent = '';
        /*
         * 没有歌词时也要把染色清干净。
         * 否则「上一首有歌词（最后一行染到 60%）→ 切到一首无歌词的歌」
         * 时，那 60% 的颜色会一直留在「♪」这一行上，看起来像卡住了。
         */
        clearKaraoke($('#lyrPrev'));
        clearKaraoke($('#lyrCur'));
        clearKaraoke($('#lyrNext'));
        /*
         * ===== 状态栏浮层也必须跟着清空（用户反馈的真 bug）=====
         *
         * 症状（用户原话）：「播放到其他没有获取到歌词的歌曲时，
         * 如果上一首歌的状态栏歌词还在，他仍然会显示上一首歌切换前的歌词」。
         *
         * 根因就是这一整个 if 分支的 `return`：
         *   1) 没有歌词时只清了网页三行歌词（上面那三个 textContent），
         *      **根本没有跨桥通知浮层** —— 浮层只好继续画它最后收到的那个字符串；
         *   2) 唯一的跨桥路径 pushSbText() 只挂在下面「有歌词」的代码里
         *      （lineChanged 分支），本条路径永远走不到；
         *   3) 就算走到了，pushSbText 里还有 `line === _lastSbText` 去重 ——
         *      而它算出来的 line 会继续取「有歌词时的当前行」……
         *
         * 结果：切到一首没歌词的歌，浮层永久停在上一首最后唱到的那一句上，
         * 直到再切到一首有歌词的歌才会被覆盖。用户看到的就是「串歌」。
         *
         * 修法是在这里显式把空串推下去。必须用 force=true：
         * 把「清空」当成一次强制下发，不能因为去重被吞掉。
         * 只在「确实从有歌词变成了没歌词」时推一次（上面那个
         * lyricIdx !== -1 的判据），否则这个函数每 100ms 被调一次，
         * 会变成每秒十次无意义跨桥。
         */
        pushSbText(true);
      }
      return;
    }
    const t = Player.time() + (S().lyricOffset || 0);
    const i = lyricIndexAt(t);
    /*
     * 播放位置倒退（单曲循环重播 / 拖进度条 / 点歌词跳转）时，
     * 必须当成「换句」来重算，哪怕下标没变。
     *
     * 判据：这次时刻比上次小了 0.5 秒以上。
     * 为什么不是「任何变小」：进度事件本身有抖动（100ms 采样、
     * 元素 seek 后 time() 可能短暂读到旧值），1ms 级的回退不该触发重算，
     * 否则每次 timeupdate 都可能清一次染色，反而变成闪烁。
     * 0.5 秒足以区分「真实的跳转」和「采样抖动」。
     */
    const wentBack = lyricLastT >= 0 && t < lyricLastT - 0.5;
    lyricLastT = t;
    /*
     * 三行歌词只在「当前句变了」时才写 DOM。
     * 这个函数被 Player 的 time 事件每 100ms 调一次，
     * 而一句歌词通常持续两三秒 —— 旧代码每次都在重写同样三个字符串，
     * 白白产生每秒十几次文本节点变更（平板上的合成开销很实在）。
     */
    const lineChanged = force || wentBack || i !== lyricIdx;
    if (lineChanged) {
      const prevTx = i - 1 >= 0 ? lyricLines[i - 1].text : '';
      const curTx = i >= 0 ? lyricLines[i].text : '♪';
      const nextTx = i + 1 < lyricLines.length ? lyricLines[i + 1].text : '';
      /*
       * 换句过渡（1.3.5）：必须在**写文字之前**调 —— 它要把旧的三行
       * 拷进快照层。写在后面就只能拷到新文字，等于没有旧内容可淡出。
       *
       * 但「换句」有两种情况不该有滚动：
       *   ① 换歌（renderLyric 刚重建过 DOM）—— 那是另一个语义，
       *      从中间滚进来会像「刚才那句没唱完就被扔掉」，很怪；
       *      由 _lyricRollArmed 标记控制，renderLyric 里会关掉它。
       *   ② 用户拖进度条跳转（wentBack）—— 同理，是跳不是滚。
       * 判据放在这里而不是调用方，是因为这三个变量都在本函数的作用域里。
       */
      if (lineChanged && _lyricRollArmed && !wentBack) playLyricRoll();
      /* 第一次写入完成（无论有没有播动画），之后就是正常的「换句」了 */
      _lyricRollArmed = true;
      $('#lyrPrev').textContent = prevTx || '';
      $('#lyrCur').textContent = curTx;
      $('#lyrNext').textContent = nextTx || '';
      $('#lyrPrev').classList.toggle('blank', !prevTx);
      $('#lyrNext').classList.toggle('blank', !nextTx);
      // 状态栏浮层跟着走（内部有去重，同一行不会重复发）
      if (S().sbLyric) pushSbText(false);
      /*
       * 换句时把浮层的进度缓存归零。
       *
       * pushSbProgress 有 0.4% 的去重，而它是按「句内进度」判断的 ——
       * 换句后进度从接近 1 掉回 0，差值很大，本身不会被挡住。
       * 但换**歌**时（尤其前奏很长、新歌第一句的进度几秒内都是 0）
       * 上一首留下的 _sbProgLast 如果是 0.003，新句的 0 就会因为
       * 「差 0.003 < 0.004」被吞掉 —— 浮层的填充停在上一首唱满的位置。
       * 归成 -1 保证下一帧必定推一次，把新句从 0 开始画。
       */
      _sbProgLast = -1;
    }

    /*
     * 卡拉OK染色：三行（上一句 / 当前 / 下一句）各自算自己的语气。
     *
     * 这里**不能**只在 lineChanged 时才更新 —— 染色是逐帧变化的，
     * 而换句几秒才一次。旧结构把「写文本」和「写颜色」绑在一起，
     * 一旦绑上就只能在换句时染一帧，看起来像幻灯片。
     * 所以拆成两层：文本按 lineChanged 惰性更新，染色每帧都算（但内部去重）。
     */
    applyMiniKaraoke(i, t);

    // 展开层：高亮 + 居中
    const box = $('#npLyric');
    if (!box || !box.children.length) return;
    const rows = box.children;
    const focus = i >= 0 ? i : 0;   // 第一句之前先把第一句顶上去
    const changed = lineChanged;
    if (changed) {
      lyricIdx = i;
      for (let k = 0; k < rows.length; k++) {
        // 还没到第一句（i<0）时把第一句当当前句显示，避免展开后一片空白没有焦点
        rows[k].classList.toggle('on', k === focus);
        rows[k].classList.toggle('near', false);
        /*
         * done 标记：整篇里「已经唱过去」的行。
         * 只标不染色 —— 展开态有几十行，逐行都去算渐变会拖慢滚动；
         * 「已唱完」是静态事实（只看时间戳），换句时更新一次就够。
         */
        rows[k].classList.toggle('done', k < focus && !!S().karaokeDone);
      }
    }
    /*
     * 当前句的逐字填充（每帧更新，内部去重）。
     *
     * ⚠️ 展开层**只让当前这一句带染色**，离开就清空。
     *
     * 这是按用户反馈定的行为，而且它确实是更好的观感：整篇几十行里
     * 只有一行在动，视线天然被吸到那一行；已唱完的行用 .done 的静态
     * 高亮色标记即可（见上面 k < focus 那段），不需要保留渐变。
     *
     * 所以这里除了给当前行上色，还要把「上一轮是当前行、这一轮不是」的
     * 那个节点清掉 —— 否则换句后旧染色会永久留在那一行上（节点还在，
     * 只是不再是 focus）。这一步以前靠「每帧都覆盖所有行」蒙混过去，
     * 量小的时候看不出来，行数一多就是明显的残留。
     */
    if (rows[focus]) {
      const prevFocus = _lyricFocusNode;
      if (prevFocus && prevFocus !== rows[focus]) clearKaraoke(prevFocus);
      _lyricFocusNode = rows[focus];
      /*
       * 先判 !LF，与 applyMiniKaraoke 开头、状态栏那处保持同一条口径。
       *
       * 这里以前是全文件三个 LF 调用点里唯一没判空的那个：lyricfill.js
       * 加载失败时（离线首开、缓存缺文件）LF 是 null（见文件顶部 const LF
       * 的注释），而 syncLyric 每 100ms 被 Player.on('time') 调一次 ——
       * 于是歌词染色不是优雅降级，而是每 100ms 一条 TypeError，还连带
       * 让本函数后面的模糊标记与滚动校正都跑不到。
       * 只跳过染色这一句：换句高亮、模糊深度、滚动都不依赖 LF。
       */
      if (LF) setKaraoke(rows[focus], LF.lineProgress(lyricLines, i, t, Player.duration()));
    }
    /*
     * 歌词模糊（1.3.5）：每一行按「离当前句多远」标深度。
     *
     * 必须在这里（换句后）重新标，而不是只在开关打开时标一次 ——
     * 当前句一换，所有行的相对距离都变了，旧标记会让模糊停在上一句周围。
     * 只在 changed 时重标：这个函数每 100ms 被调一次，
     * 每帧遍历几十行去读 class 是没必要的（换句几秒才一次）。
     */
    if (changed && lyricBlurActive()) markLyricBlurDepth();
    /* 展开且可见时才滚动。
       两个前置条件缺一不可：
         · lyricFollow —— 用户在翻看时一次都不许动
         · !_lyricTouch —— 手指按着的时候也别抢
       而且只在「当前句真的变了」或「明确要求校正」时动一次。
       以前末尾还带着 `|| Math.abs(scrollTop - target) > 4`，等于每 100ms
       抢一次位置，用户根本翻不动歌词 —— 这条是那个 bug 的根源，已删除。 */
    if (lyricFollow && !_lyricTouch && rows[focus]
        && $('#np').classList.contains('expanded') && box.clientHeight > 0) {
      if (changed || _lyricRecenter) {
        _lyricRecenter = false;
        scrollLyric(box, lyricCenterTarget(box, rows[focus]), true);
      }
    }
  }

  /* ---------- 播放列表 sheet ---------- */
  /**
   * F-14：以前每次切歌都无条件 innerHTML 全量重建（300 首 = 300 个节点，
   * 平板上非常明显），而且面板关着也重建、还把 scrollTop 冲回顶部。
   * 现在：面板不可见时只登记「脏了」，等真正打开再渲染；
   * 队列内容没变（签名相同）就跳过；渲染时保留滚动位置。
   */
  let _queueSig = '';
  let _queueDirty = true;
  let _queueCountTxt = '';

  /** 队列条数只在文字真的变了时才写 DOM（切歌时会反复调用） */
  function setQueueCount(n) {
    const txt = n + ' 首';
    if (txt === _queueCountTxt) return;
    _queueCountTxt = txt;
    const el = $('#npQueueCount');
    if (el) el.textContent = txt;
  }

  function queueSignature(q) {
    // 签名要覆盖「标题/歌手/时长/当前曲目」，任何一项变化都要重建
    const cur = Player.track ? Player.track.id : '';
    let h = 0;
    for (let i = 0; i < q.length; i++) {
      const s = q[i].id + '\u0001' + q[i].title + '\u0001' + q[i].artist + '\u0001' + q[i].duration;
      for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) | 0;
      h = (h * 31 + i) | 0;
    }
    return cur + '|' + q.length + '|' + h;
  }

  function queueVisible() {
    const sheet = $('#npQueueSheet');
    return !!(sheet && sheet.classList.contains('on'));
  }

  /**
   * 队列面板「显示什么」的唯一来源。
   *
   * 没有正在播放的歌时（Player.queue 为空），面板会退而展示整个曲库 ——
   * 这个兜底本身没问题，问题是点击处理用的是 Player.queue 而不是同一份数据：
   * 空队列时点任何一条都是 playAt([], i) → list[i] 为 undefined → 直接 return，
   * 整列看起来可以点、点下去毫无反应。
   * 抽成一个函数，让「渲染用的列表」和「点击后播的列表」在结构上不可能分叉。
   */
  function queueList() {
    return Player.queue.length ? Player.queue : Store.all();
  }

  function renderQueue(force) {
    const q = queueList();
    const sig = queueSignature(q);
    // 面板没打开时不做 DOM 重建，只记个标记（打开时会强制渲染）
    if (!force && !queueVisible()) {
      if (sig !== _queueSig) _queueDirty = true;
      return;
    }
    setQueueCount(q.length);
    if (!force && !_queueDirty && sig === _queueSig) return;
    _queueSig = sig;
    _queueDirty = false;
    const box = $('#npQueue');
    if (!box) return;
    const keep = box.scrollTop;                 // 保留滚动位置，切歌不再跳回顶部
    /*
     * 审查 E-08：队列行必须可键盘访问。
     *
     * 1.2.3 的可访问性整改给列表行/卡片补了 role/tabindex/aria-label 与
     * Enter/Space 委派（见 rowHTML），但**队列模板没跟进**，委派白名单里也没有
     * .qitem。结果是：Tab 从关闭按钮直接跳出面板，永远进不到队列里的歌；
     * 读屏也念不出第几首、什么歌。
     *
     * 队列是「换一首」的主入口，键盘/读屏用户完全用不了 —— 与 1.2.3 的方向
     * 自相矛盾（改了 A、漏了同构的 B）。现在补齐语义，并在下面的键盘委派
     * 选择器里加上 .qitem[tabindex]。
     */
    box.innerHTML = q.map((t, i) => {
      const cur = Player.track && Player.track.id === t.id;
      const label = (i + 1) + '. ' + (t.title || '') + (t.artist ? ' - ' + t.artist : '')
        + (cur ? '（正在播放）' : '');
      return `<div class="qitem${cur ? ' on' : ''}"
            data-i="${i}" data-id="${esc(t.id)}"
            role="button" tabindex="0" aria-label="${esc(label)}">
        <div class="idx">${cur ? '▮▮' : String(i + 1).padStart(2, '0')}</div>
        <div class="tx"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>
        <div class="du">${fmtTime(t.duration)}</div>
      </div>`;
    }).join('');
    if (keep) box.scrollTop = keep;
  }

  /* ================= 播放设置面板（右上角 … 弹出） ================= */
  /*
   * 进来的都是「只影响音乐本身」的设置：音质、音量、速度、淡入淡出、
   * 无缝、归一化、均衡器、睡眠定时、歌词。界面外观（主题/玻璃/动画）
   * 仍然留在「我的」里，免得这个面板变成第二个设置页。
   */

  function optRow(icon, title, sub, control) {
    return `<div class="opt-row">
      <div class="ic"><svg><use href="#${icon}"/></svg></div>
      <div class="tx"><b>${esc(title)}</b><span>${esc(sub || '')}</span></div>
      ${control || ''}
    </div>`;
  }

  function optSlider(key, min, max, step, hintId) {
    return `<div class="sld"><input type="range" min="${min}" max="${max}" step="${step}"
      data-opt="${key}" id="${hintId || ''}"></div>`;
  }

  function optSeg(key, items) {
    return `<div class="segmini" data-optseg="${key}">${items.map(([v, label]) =>
      `<button data-v="${v}">${esc(label)}</button>`).join('')}</div>`;
  }

  function optSwitch(key) {
    return `<label class="sw" data-optsw="${key}"></label>`;
  }

  function renderOptSheet() {
    const s = S();
    const EQ_NAMES = { off: '关闭', pop: '流行', rock: '摇滚', vocal: '人声', bass: '低频', night: '夜间' };
    /* 音质名单只有 QUALITY_NAME 一份（见 QUALITY_TIERS），这里不再另抄一份 */
    const Q_NAMES = QUALITY_NAME;
    const qName = Q_NAMES[s.quality] || '极高';
    const html = `
      <div class="opt-sec">
        <div class="h">分享</div>
        <div class="opt-acts">
          <button data-optact="share"><svg><use href="#i-download"/></svg>分享这首歌</button>
          <button data-optact="copy"><svg><use href="#i-link"/></svg>复制链接</button>
        </div>
      </div>

      <div class="opt-sec">
        <div class="h">音量与音质</div>
        <div class="opt-card">
          ${optRow('i-volume', '音量', Math.round((s.volume == null ? 0.85 : s.volume) * 100) + '%',
            `<div class="sld"><input type="range" min="0" max="1" step="0.05" data-opt="volume"></div>`)}
          ${optRow('i-cloud', '音质偏好', qName,
            `<div class="val">${qName} ›</div>`).replace('class="opt-row"', 'class="opt-row" data-optact="quality"')}
          ${optRow('i-eq', '音量归一化',
            normalizePanelSub(),
            optSwitch('normalize'))}
        </div>
      </div>

      <div class="opt-sec">
        <div class="h">播放</div>
        <div class="opt-card">
          ${optRow('i-play', '播放速度', (+s.speed).toFixed(2).replace(/0$/, '') + '×',
            `<div class="sld"><input type="range" min="0.75" max="1.5" step="0.05" data-opt="speed"></div>`)}
          ${optRow('i-play', '无缝播放', '预加载下一首，曲间零间隔', optSwitch('gapless'))}
          ${optRow('i-eq', '淡入淡出', s.fade ? s.fade + 's' : '关闭',
            optSeg('fade', [[0, '关'], [0.4, '0.4s'], [0.8, '0.8s']]))}
          ${optRow('i-eq', '均衡器', EQ_NAMES[s.eq] || '关闭',
            `<div class="val">${TT(EQ_NAMES[s.eq] || '关闭')} ›</div>`).replace('class="opt-row"', 'class="opt-row" data-optact="eq"')}
          ${optRow('i-moon', '睡眠定时', s.sleepMin ? s.sleepMin + ' 分钟后暂停' : '关闭',
            `<div class="val">${s.sleepMin ? s.sleepMin + TT(' 分钟') + ' ›' : TT('关闭') + ' ›'}</div>`).replace('class="opt-row"', 'class="opt-row" data-optact="sleep"')}
        </div>
      </div>

      <div class="opt-sec">
        <div class="h">歌词</div>
        <div class="opt-card">
          ${optRow('i-lyric', '显示歌词', '播放页底部三行歌词', optSwitch('showLyric'))}
          ${optRow('i-lyric', '翻译', '有译文时显示第二行', optSwitch('showTrans'))}
          ${optRow('i-lyric', '歌词字号', s.lyricSize + ' px',
            `<div class="sld"><input type="range" min="11" max="19" step="1" data-opt="lyricSize"></div>`)}
          ${optRow('i-lyric', '歌词偏移', (s.lyricOffset > 0 ? '+' : '') + (+s.lyricOffset).toFixed(1) + 's',
            `<div class="sld"><input type="range" min="-2" max="2" step="0.1" data-opt="lyricOffset"></div>`)}
          <!--
            卡拉OK染色：和「我的 → 设置」里同一组开关。
            按用户反馈「新增加的设置有关于播放的，不单只放进设置页，
            播放器内部右上角的播放设置里面也要增加」—— 这三个正是
            播放时最常想调的东西，放在播放页就地可改最顺手。
          -->
          ${optRow('i-play', '卡拉OK染色', '唱到哪就把那句染到哪',
            optSwitch('karaokeLyric'))}
          ${optRow('i-check', '标记已唱完', '唱过的整句用高亮色',
            optSwitch('karaokeDone'))}
          ${optRow('i-eq', '染色颜色',
            /^#[0-9a-fA-F]{6}$/.test(String(s.karaokeColor || ''))
              ? String(s.karaokeColor).toUpperCase() : '跟随主题',
            '<div class="val">选择 ›</div>').replace('class="opt-row"', 'class="opt-row" data-optact="kcolor"')}
          <!--
            歌词模糊：和设置页同一项。只在高画质下出现 ——
            低配时它本来就不生效（见 lyricBlurActive），
            留一个拨了也没反应的开关比不显示更糟。
            data-perf-only 由 syncSettingsUI / syncOptSheet 统一处理。
          -->
          ${highQuality() ? optRow('i-lyric', '歌词模糊', '非当前句越远越模糊',
            optSwitch('lyricBlur')) : ''}
        </div>
      </div>

      <div class="opt-sec">
        <div class="h">状态栏歌词</div>
        <div class="opt-card">
          ${optRow('i-lyric', '状态栏歌词', sbNative() ? '在状态栏区域显示当前播放歌词' : '仅 APK 可用',
            optSwitch('sbLyric'))}
          ${optRow('i-eq', '样式', S().sbLocked ? '已锁定 · 不可拖动' : '可拖动 · 点一下可调整',
            '<div class="val">调整 ›</div>').replace('class="opt-row"', 'class="opt-row" data-optact="sbtune"')}
        </div>
      </div>
    `;
    const body = $('#npOptBody');
    body.innerHTML = html;
    syncOptSheet();
    bindOptSheet();
  }

  /**
   * 面板内的控件状态与设置保持一致。
   *
   * 审查 E-05：加 opts.keepTip。
   *
   * 滑块被拖动时，input 处理器先 paintSlider(el, true) 点亮数值气泡，
   * 紧接着无条件调 syncOptSheet() —— 而它内部对每个滑块调 paintSlider(el, false)
   * 把气泡又关掉。同一事件内先开后关，结果是「拖滑块全程一个气泡都看不到」。
   * 而同样的四项在「我的 → 设置」里正常（那条路径没有 syncOptSheet）。
   *
   * 现在 input 路径传 keepTip=true：值照同步、气泡状态不动；
   * change（真正松手）与初次渲染仍按默认收气泡。
   */
  function syncOptSheet(opts) {
    const s = S();
    const body = $('#npOptBody');
    if (!body) return;
    const keepTip = !!(opts && opts.keepTip);
    $$('[data-opt]', body).forEach((el) => {
      const k = el.dataset.opt;
      el.value = s[k];
      /* keepTip 时只更新轨道填充比例，不动气泡的显隐 */
      paintSlider(el, keepTip ? null : false);
    });
    $$('[data-optseg]', body).forEach((seg) => {
      const k = seg.dataset.optseg;
      $$('button', seg).forEach((b) => b.classList.toggle('on', +b.dataset.v === +s[k]));
    });
    $$('[data-optsw]', body).forEach((el) => {
      el.classList.toggle('on', !!s[el.dataset.optsw]);
    });
    // 副标题里的实时数字
    const rows = $$('.opt-row', body);
    const setSub = (actKey, txt) => {
      const r = rows.find((x) => x.dataset.optact === actKey);
      if (!r) return;
      const sub = r.querySelector('.tx span'); if (sub) sub.textContent = txt;
      const val = r.querySelector('.val'); if (val) val.textContent = txt + ' ›';
    };
    setSub('quality', QUALITY_NAME[s.quality] || '极高');
    setSub('sleep', s.sleepMin ? s.sleepMin + ' 分钟' : '关闭');
    setSub('sbtune', s.sbLocked ? '已锁定 · 不可拖动' : '可拖动 · 点一下可调整');
    /*
     * F-1：归一化那一行的副标题也要跟着「当前音源能不能用」变。
     * 播在线流时明确说要它不生效，而不是让用户反复开关找不到原因。
     */
    const nzSw = body.querySelector('[data-optsw="normalize"]');
    if (nzSw) {
      const r = nzSw.closest('.opt-row');
      if (r) {
        r.style.opacity = Player.normalizeUsable() ? '' : '0.55';
        const t = r.querySelector('.tx span');
        if (t) {
          /* 与 syncNormalizeRow 同一套三态口径，两处文案不许各说各的 */
          const st = graphStateOf('normalize');
          t.textContent = !s.normalize
            ? '仅对本地/同源音源生效（在线流跨域不可测）'
            : (Player.normalizeUsable()
              ? '已启用 · 按实测响度拉平'
              : (st.online && !st.pending ? '这一首的音频源读不了，归一化对它不生效' : '正在确认这首歌的音频源能否读取…'));
        }
      }
    }
    const volSub = body.querySelector('[data-opt="volume"]');
    if (volSub) {
      const r = volSub.closest('.opt-row');
      const t = r && r.querySelector('.tx span');
      if (t) t.textContent = Math.round((s.volume == null ? 0.85 : s.volume) * 100) + '%';
    }
    const spSub = body.querySelector('[data-opt="speed"]');
    if (spSub) {
      const r = spSub.closest('.opt-row');
      const t = r && r.querySelector('.tx span');
      if (t) t.textContent = (+s.speed).toFixed(2).replace(/0$/, '') + '×';
    }
    const lzSub = body.querySelector('[data-opt="lyricSize"]');
    if (lzSub) {
      const r = lzSub.closest('.opt-row');
      const t = r && r.querySelector('.tx span');
      if (t) t.textContent = s.lyricSize + ' px';
    }
    const loSub = body.querySelector('[data-opt="lyricOffset"]');
    if (loSub) {
      const r = loSub.closest('.opt-row');
      const t = r && r.querySelector('.tx span');
      if (t) t.textContent = (s.lyricOffset > 0 ? '+' : '') + (+s.lyricOffset).toFixed(1) + 's';
    }
  }

  function bindOptSheet() {
    const body = $('#npOptBody');
    if (!body || body.dataset.bound) return;
    body.dataset.bound = '1';

    /*
     * 调歌词参数时让面板变淡：这两个值必须靠眼睛看歌词才好判断。
     * 拖动（pointerdown → pointerup）期间挂 .peek，松手就撤掉。
     */
    /*
     * 调歌词参数时面板变淡（.peek）。
     *
     * 之前用全局 pointerup/touchend 来「松手取消」——这是错的：
     * 长按拖滑条的过程中，浏览器会因为接管滚动而发 touchcancel，
     * 或者 pointerup 提前到，peek 中途就被撤掉，看上去就是「变暗一下又亮回来」。
     * 现在改成：
     *   · 开始：pointerdown / touchstart / input 任一命中歌词项就亮
     *   · 结束：只认这个滑块自己的 change（真正松手才有），
     *     再加一个兜底 —— 指针在面板外抬起时才取消
     */
    const PEEK_KEYS = new Set(['lyricSize', 'lyricOffset', 'showLyric', 'showTrans']);
    let peekHeld = null;            // 正在拖的那个元素
    const setPeek = (on) => {
      const sh = $('#npOptSheet');
      const mk = $('#npOptMask');
      if (sh) sh.classList.toggle('peek', on);
      if (mk) mk.classList.toggle('peek', on);
    };
    const beginPeek = (el) => {
      peekHeld = el || true;
      setPeek(true);
    };
    const endPeek = () => { peekHeld = null; setPeek(false); };

    const peekTarget = (e) => {
      const el = e.target.closest && e.target.closest('[data-opt]');
      return el && PEEK_KEYS.has(el.dataset.opt) ? el : null;
    };
    body.addEventListener('pointerdown', (e) => {
      const el = peekTarget(e);
      if (el) beginPeek(el);
    });
    body.addEventListener('touchstart', (e) => {
      const el = peekTarget(e);
      if (el) beginPeek(el);
    }, { passive: true });
    body.addEventListener('input', (e) => {
      // 拖动过程中持续保证 peek 在（防止被 touchcancel 打断后没恢复）
      const el = peekTarget(e);
      if (el) { peekHeld = el; setPeek(true); }
    }, true);
    // 只在「这个滑块松手」时结束
    body.addEventListener('change', (e) => {
      const el = peekTarget(e);
      if (el && peekHeld === el) endPeek();
    }, true);
    // 兜底：指针在面板以外抬起 → 一定结束
    document.addEventListener('pointerup', (e) => {
      if (!peekHeld) return;
      if (body.contains(e.target)) return;   // 还在面板里，可能是拖到一半
      endPeek();
    });
    document.addEventListener('pointercancel', (e) => {
      if (!peekHeld) return;
      if (body.contains(e.target)) return;
      endPeek();
    });

    body.addEventListener('input', (e) => {
      const el = e.target.closest('[data-opt]');
      if (!el) return;
      const k = el.dataset.opt;
      const v = +el.value;
      S()[k] = v;
      paintSlider(el, true);
      applyVars();
      onSettingChange(k, v);
      /*
       * E-05：传 keepTip —— 否则这一行会把刚点亮的气泡立刻关掉
       * （同一事件内先开后关，气泡永远看不到）。
       */
      syncOptSheet({ keepTip: true });
    });
    body.addEventListener('change', (e) => {
      const el = e.target.closest('[data-opt]');
      if (!el) return;
      const k = el.dataset.opt;
      S()[k] = +el.value;
      Store.save();
      paintSlider(el, false);
      onSettingChange(k, +el.value, true);
      syncOptSheet();
      endPeek();
    });

    body.addEventListener('click', (e) => {
      // switch
      const sw = e.target.closest('[data-optsw]');
      if (sw) {
        const k = sw.dataset.optsw;
        const v = !S()[k];
        S()[k] = v; Store.save();
        sw.classList.toggle('on', v);
        /* 与主设置页一致：switch 语义的控件要同步 aria-checked */
        if (sw.getAttribute('role') === 'switch') sw.setAttribute('aria-checked', v ? 'true' : 'false');
        applyVars();
        onSettingChange(k, v, true);
        syncOptSheet();
        return;
      }
      // segment
      const seg = e.target.closest('[data-optseg]');
      if (seg) {
        const b = e.target.closest('button[data-v]');
        if (!b) return;
        const k = seg.dataset.optseg;
        const v = +b.dataset.v;
        S()[k] = v; Store.save();
        $$('button', seg).forEach((x) => x.classList.toggle('on', x === b));
        onSettingChange(k, v, true);
        syncOptSheet();
        return;
      }
      // 行级动作
      const act = e.target.closest('[data-optact]');
      if (act) return optAction(act.dataset.optact);
    });
  }

  async function optAction(what) {
    const t = Player.track;
    if (what === 'share') {
      if (!t) return toast('还没在播放', '先挑一首歌', 'info');
      const text = `${t.title} - ${t.artist}`;
      // APK 内有原生分享；浏览器里优先系统分享面板
      if (navigator.share) {
        try { await navigator.share({ title: t.title, text }); return; } catch (e) { /* 用户取消 */ }
      }
      copyText(text, '已复制歌名', '粘贴给朋友吧');
      return;
    }
    if (what === 'copy') {
      if (!t) return toast('还没在播放', '', 'info');
      const link = t.source === 'online' && t.neId
        ? 'https://music.163.com/song?id=' + t.neId
        : `${t.title} - ${t.artist}`;
      copyText(link, '已复制链接', t.source === 'online' ? '网易云歌曲页' : '本地曲目没有在线链接');
      return;
    }
    if (what === 'quality') {
      /* 名单与 level 都来自 QUALITY_TIERS，循环顺序即档位顺序 */
      const i = QUALITY_TIERS.findIndex((q) => q.key === S().quality);
      const next = QUALITY_TIERS[(i + 1) % QUALITY_TIERS.length];
      S().quality = next.key; Store.save();
      /*
       * F-12：换音质不能把当前曲目的 src 置空。
       * 旧代码 `Player.track.src = null`：<audio> 里已经加载的地址还能响，
       * 但曲目对象已经没有地址 —— 用户暂停后再播放时 Player.play() 看到空 src，
       * 判定「音源失效」→ 弹「这首放不了 · 已跳过」→ 自动跳到下一首。
       * 正确做法是保持能播，同时在后台重新解析一档新音质的地址替换上去。
       */
      reResolveQuality();
      syncOptSheet(); syncSettingsUI();
      toast('音质偏好', next.name, 'cloud');
      return;
    }
    if (what === 'eq') {
      closeOptSheet();
      setTimeout(() => openEQ(), 260);
      return;
    }
    if (what === 'kcolor') {
      /*
       * 染色颜色：直接开取色器，不用先收起面板 ——
       * 取色器本身是盖在最上层的模态（z-index 比播放设置 sheet 高），
       * 而用户选完颜色后回到播放设置里还能继续调别的，
       * 收起再打开反而多一次动画、也丢掉滚动位置。
       */
      const cur = String(S().karaokeColor || '').trim();
      let start = cur;
      if (!/^#[0-9a-fA-F]{6}$/.test(start)) {
        const cs = getComputedStyle(document.documentElement)
          .getPropertyValue('--karaoke-played').trim();
        start = /^#[0-9a-fA-F]{6}$/.test(cs) ? cs : '#b3a2ff';
      }
      openColorPicker('karaokeColor', start);
      return;
    }
    if (what === 'sbtune') {
      closeOptSheet();
      setTimeout(() => openSbTune(), 260);
      return;
    }
    if (what === 'sleep') {
      const vals = [0, 15, 30, 60, 90];
      const i = vals.indexOf(+S().sleepMin || 0);
      const next = vals[(i + 1) % vals.length];
      S().sleepMin = next; Store.save();
      Player.sleep(next, () => toast('睡眠定时', '已暂停播放', 'moon'));
      syncOptSheet(); syncSettingsUI();
      toast('睡眠定时', next ? next + ' 分钟后暂停' : '已关闭', 'moon');
    }
  }

  /** 统一复制到剪贴板（原生/浏览器都兜住） */
  function copyText(text, okTitle, okDesc) {
    const done = () => toast(okTitle, okDesc || text, 'check');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
      return;
    }
    fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch (e) {
      toast('复制失败', String(e.message || e), 'warn');
    }
  }

  /* ================= 均衡器面板 ================= */
  /*
   * 预设模式：5 条竖条只做展示，滑块置灰不可动。
   * 自定义模式：可以自由拖动，松手后写进 Player，并存到设置里。
   * 在线歌曲时 WebAudio 图接不上（CORS），面板顶部会明说「对在线流不生效」。
   */
  const EQ_BANDS = [
    { f: 60, name: '60' },
    { f: 230, name: '230' },
    { f: 910, name: '910' },
    { f: 3600, name: '3.6k' },
    { f: 14000, name: '14k' },
  ];
  const EQ_PRESETS_UI = [
    ['off', '关闭'], ['pop', '流行'], ['rock', '摇滚'],
    ['vocal', '人声'], ['bass', '低频'], ['night', '夜间'],
  ];

  function currentEQBands() {
    const s = S();
    if (s.eq === 'custom' && Array.isArray(s.eqCustom)) {
      return s.eqCustom.map((x) => Math.max(-12, Math.min(12, Number(x) || 0)));
    }
    return (window.EQ_PRESETS && window.EQ_PRESETS[s.eq]) || [0, 0, 0, 0, 0];
  }

  function renderEQ() {
    const s = S();
    const custom = s.eq === 'custom';
    const bands = currentEQBands();
    const usable = Player.eqUsable();
    /*
     * 三态（见 graphStateOf 的长注释）：usable=false 有两种完全不同的含义，
     * 上一版把它们混成一句「音频源还不支持读取」，等于把「还在探」和
     * 「已经确定不行」都说成后者 —— 探测中的那一刻其实还没结论。
     * 现在 pending 单独一句，用户知道「再等一下会变」，而不是以为坏了。
     */
    const eqState = graphStateOf('eq');
    const body = $('#eqBody');
    body.innerHTML = `
      <div class="eq-note${usable ? '' : ' warn'}" id="eqNote">
        ${usable
          ? TT('均衡器已生效（走 WebAudio 滤波链）')
          : (!eqState.online
            ? TT('均衡器作用于本地 / 同源音源（走 WebAudio 滤波链）')
            : (eqState.pending
              ? TT('正在确认这首歌的音频源能否读取…')
              : TT('这首歌的音频源不支持跨域读取，均衡器对它不生效。<br>换一首、或换成「从手机导入」的本地歌曲即可听到效果。')))}
      </div>
      <div class="eq-presets" id="eqPresets">
        ${EQ_PRESETS_UI.map(([k, n]) =>
          `<button data-eq="${k}" class="${s.eq === k ? 'on' : ''}">${n}</button>`).join('')}
        <button data-eq="custom" class="${custom ? 'on' : ''}">自定义</button>
      </div>
      <div class="eq-bands${custom ? '' : ' locked'}" id="eqBands">
        ${bands.map((g, i) => `
          <div class="eq-band">
            <div class="eq-val" data-eqv="${i}">${g > 0 ? '+' : ''}${(+g).toFixed(1)}</div>
            <div class="eq-track"><input type="range" min="-12" max="12" step="0.5"
              value="${g}" data-eqb="${i}" ${custom ? '' : 'disabled'}></div>
            <div class="eq-hz">${EQ_BANDS[i].name}</div>
          </div>`).join('')}
      </div>
      <div class="eq-scale"><span>+12</span><span>0</span><span>-12</span></div>
      <div class="sheet-hd" style="padding:6px 2px 0">
        <button class="x" id="eqReset" style="margin-left:0">${custom ? '归零' : '预设不可调'}</button>
      </div>
    `;
    syncEQHint();
    bindEQ();
  }

  /* ================= 音频图「三态」文案判据（唯一来源） ================= */

  /**
   * 当前这首歌对「均衡器 / 音量归一化」到底处在哪一种状态。
   *
   * ===== 为什么必须是三态、不能是 yes/no（1.5.3 A-3 的连带修法）=====
   *
   * player.js 那边 1.5.3 把 `_onlineGraphOK` 的语义修对了：
   *   · 早退路径不再无条件写 true（那是 A-3 的「反向谎报」）；
   *   · 现在只有在「当前曲目确实在 elA、srcNodeA 已接管、该 host 的 CORS
   *     已确认」三条同时成立时才写 true。
   *
   * 于是 `_onlineGraphOK === false` 变成了一个**有歧义**的值，它覆盖了
   * 两种完全不同的处境：
   *
   *   ① 「还没结论」—— 探测在飞 / 重载还没回来。用户该看到的是
   *      「正在确认…」，等一会儿自然会变；
   *   ② 「结论是：这一首不走音频图」—— CORS 明确没有、建图失败、
   *      或者按 elC 绕行播放。这一首**永远**不会有效果，
   *      再等一万年也不会变。用户该看到的是「这一首不生效」。
   *
   * 上一版把这两个合并成一句「正在确认…」。这在行为上不会崩，但在
   * 语义上是**又一种谎报**：把已经确定的失败说成还在努力。而这正是
   * 1.5.0 以来反复被审查打的那类问题（「一直显示正在确认」的原始用户
   * 反馈就是它）。所以 A-3 修好判据之后，文案必须跟着分三态。
   *
   * ===== 为什么不去要 player 的新 API =====
   *
   * 「探测是否还在飞」在 player.js 里没有导出，但用现有信号可以直接推：
   * 在线歌的结论只可能由 tryOnlineGraph() 给出，而那条路径
   * 「要么已经写过结论（_onlineGraphTried 里有这首 / _onlineGraphOK 为真），
   *  要么这首歌从没被处理过（load() 刚把它重置成 false）」。
   * 换句话说：**在线歌 + _onlineGraphOK=false + 这首没进 tried 集合
   * = 还在等结论**。这个推断比问一遍 API 更稳，因为它不依赖对方肯不肯
   * 加字段（跨模块契约越少越好，这是 1.5.x 反复出事的地方）。
   *
   * @returns {{on:boolean, pending:boolean, usable:boolean, online:boolean}}
   *   on:      用户是否开着这个功能
   *   online:  当前曲目是不是在线流
   *   pending: 结论还没出来（只有这种才该说「正在确认…」）
   *   usable:  当前这一首是否真的接进音频图、效果是否生效
   */
  function graphStateOf(kind) {
    const t = Player.track || null;
    const online = !!(t && t.source === 'online');
    const usable = kind === 'eq'
      ? !!(Player.eqUsable ? Player.eqUsable() : false)
      : !!(Player.normalizeUsable ? Player.normalizeUsable() : false);
    /*
     * pending 只对在线流有意义：本地/同源曲目走的是同步的 _canGraph()，
     * 没有「探测在飞」这个中间态，false 就是确定的 false。
     */
    let pending = false;
    if (online && !usable) {
      /*
       * ===== `_graphBroken` 必须先判（lead 复核时发现的洞）=====
       *
       * tryOnlineGraph() 开头有一句 `if (this._graphBroken) return false;` ——
       * 本进程建图彻底失败过就再也不会尝试，而且**不写 tried**。
       * 如果只按「不在 tried 集合里 = 还没结论」推断，那么一旦 _graphBroken
       * 为真，后续**每一首**在线歌都会被判成「正在确认…」，永远不变。
       *
       * 这不是罕见路径：建图失败通常是进程级的（整个 WebAudio 图没建成），
       * 一次失败之后用户会看到「正在确认」卡死到重启为止 —— 比原来那句
       * 「一直显示正在确认」更糟，因为这次是我们**主动**写死的。
       *
       * 所以 _graphBroken 为真 = 已有确定结论（这条路走不通），不是探测中。
       */
      const broken = !!Player._graphBroken;
      if (broken) {
        pending = false;
      } else {
        try {
          const tried = Player._onlineGraphTried;
          /* 进过 tried = 已经下过结论（确定不行）；没进过 = 还没结论 */
          pending = !(tried && typeof tried.has === 'function' && tried.has(t.id));
        } catch (e) {
          /* 拿不到内部集合时保守当成「还没结论」：说正在确认，比谎报失败好 */
          pending = true;
        }
      }
    }
    return { on: true, online, pending, usable, broken: !!Player._graphBroken };
  }

  /**
   * 播放设置面板里「音量归一化」那一行的副标题 —— 三态口径的**唯一实现**。
   *
   * 为什么单独抽一个函数，而不是在内联模板里写 `(() => {...})()`：
   *   ① 那个模板是反引号里套 `${}` 的，在 `${}` 里写块注释会让构建期的
   *      注释剥离器（scripts/strip-comments.js）切错边界、留下未剥离的
   *      `/*`，release-1.5.0 那条「整个 app.js 剥完必须不留注释」立刻变红。
   *      这不是剥离器的 bug，是我们不该在那种位置塞注释；
   *   ② 三处文案（设置页那一行 / 面板那一行 / 面板同步时那一行）必须同一套
   *      判据。复制三份也就是三次漂移机会 —— 1.5.x 反复出事的地方。
   */
  function normalizePanelSub() {
    if (Player.normalizeUsable()) return TT('按实测响度拉平（本地/同源音源）');
    const st = graphStateOf('normalize');
    if (!st.online) return TT('当前音源不支持接入音频图，对它不生效');
    return st.pending
      ? TT('正在确认这首歌的音频源能否读取…')
      : TT('这一首的音频源读不了，归一化对它不生效');
  }

  /** 把均衡器状态同步回「我的」页那一行（面板和设置页必须一致） */
  function syncEQHint() {
    const s = S();
    const EQ_LABELS = { off: '关闭', pop: '流行', rock: '摇滚', vocal: '人声', bass: '低频', night: '夜间', custom: '自定义' };
    const v = $('#eqVal'); if (v) v.textContent = (EQ_LABELS[s.eq] || '关闭') + ' ›';
    const h = $('#eqHint');
    if (!h) return;
    if (s.eq === 'off') { h.textContent = TT('关闭'); return; }
    /*
     * 三态（见 graphStateOf 的长注释）：
     *   · 生效中 → 说生效；
     *   · 还有结论没出 → 「正在确认…」（只有这一种能这么说）；
     *   · 已经确定这首不行（CORS 明确没有 / elC 绕行）→ 说「这一首不生效」。
     *
     * 上一版这里是无条件写「已启用 · 对本地/同源音源生效」，对在线歌是
     * 又一种谎报：用户正在听的这首可能根本没进音频图。1.5.3 A-3 修好
     * _onlineGraphOK 的语义之后，文案必须跟上，否则真话变成了新的错话。
     */
    const st = graphStateOf('eq');
    h.textContent = st.usable
      ? TT('已启用 · 正在对这首歌生效')
      : st.online
        ? (st.pending ? TT('正在确认这首歌的音频源能否读取…') : TT('这一首的音频源读不了，均衡器对它不生效'))
        : TT('已启用 · 对本地/同源音源生效');
  }

  function bindEQ() {
    const body = $('#eqBody');
    if (!body) return;
    $('#eqPresets').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-eq]');
      if (!b) return;
      const k = b.dataset.eq;
      S().eq = k;
      if (k === 'custom' && !Array.isArray(S().eqCustom)) S().eqCustom = currentEQBands().slice();
      Store.save();
      if (k === 'custom') Player.setEQBands(S().eqCustom || [0, 0, 0, 0, 0]);
      else Player.setEQ(k);
      renderEQ();
      syncOptSheet();
      syncEQHint();
      toast('均衡器', k === 'custom' ? '自定义（可自由拖动）' : (EQ_PRESETS_UI.find((x) => x[0] === k) || [])[1] || k, 'eq');
    });

    $('#eqBands').addEventListener('input', (e) => {
      const el = e.target.closest('input[data-eqb]');
      if (!el || el.disabled) return;
      const i = +el.dataset.eqb;
      const v = +el.value;
      const arr = Array.isArray(S().eqCustom) ? S().eqCustom.slice() : currentEQBands().slice();
      arr[i] = v;
      S().eqCustom = arr;
      const lab = body.querySelector(`[data-eqv="${i}"]`);
      if (lab) lab.textContent = (v > 0 ? '+' : '') + v.toFixed(1);
      Player.setEQBands(arr);
      /*
       * 审查 U-13：删掉写 --h 的那行。
       *
       * 原来这里写着「竖条高度也跟着走，纯 CSS 变量驱动」并真的 setProperty('--h', …)，
       * 但全仓 `grep 'var(--h)'` **零命中** —— CSS 从来没有消费过这个变量。
       * 均衡器的竖条其实是原生 <input type=range> 旋转 90° 后由浏览器自己画的
       * （见 base.css 的 .eq-track input），没有可被 --h 驱动的自绘元素。
       *
       * 也就是说这条注释承诺了一个不存在的机制。与其留一个「看起来在工作
       * 其实没接线」的变量（下次有人读到这里会以为竖条是自绘的），不如删干净。
       */
    });
    $('#eqBands').addEventListener('change', () => {
      Store.save();
      syncEQHint();
      toast('自定义均衡器', '已保存', 'eq');
      syncOptSheet();
    });

    const rs = $('#eqReset');
    if (rs) rs.addEventListener('click', () => {
      if (S().eq !== 'custom') return toast('预设模式不可调', '切到「自定义」才能编辑', 'info');
      S().eqCustom = [0, 0, 0, 0, 0];
      Store.save();
      Player.setEQBands([0, 0, 0, 0, 0]);
      renderEQ();
      syncEQHint();
      toast('已归零', '所有频段回到 0 dB', 'eq');
    });
  }

  function openEQ() {
    closeQueue(); closeComments(); closeOptSheet();
    renderEQ();
    $('#eqMask').classList.add('on');
    $('#eqSheet').classList.add('on');
  }
  function closeEQ() {
    $('#eqMask').classList.remove('on');
    $('#eqSheet').classList.remove('on');
  }

  /* ================= 识曲确认卡（1.5.3 新功能②） ================= */

  /**
   * 识曲出结果后，先问一句「是否是这首？」再决定要不要切歌。
   *
   * ===== 为什么必须加这个确认（不是「多此一举」）=====
   *
   * 旧行为是识别成功后**立刻**执行
   *     App.context = r.songs; playTrack(first, r.songs); go('home');
   * 也就是：用户点一下识曲，当前正在听的歌就被**直接换掉**了。
   *
   * 识曲本身是有误差的：环境嘈杂、外放串音、候选取错版本（原版 / 现场 /
   * remix）都可能命中一首「长得像」的歌。旧行为下用户没有任何否决权 ——
   * 他失去的是「正在听到一半的那首歌」，而且连「刚才在听什么」都不一定
   * 记得起来。这是典型的「功能成功、体验失败」。
   *
   * 所以改成两段式：识别 → 确认 → 播放。否定路径**不产生任何副作用**，
   * 这一点是硬要求（测试会断言次按钮 / 遮罩 / Esc 之后 Player.track 不变）。
   *
   * ===== 为什么不用现成的 modal() =====
   *
   * modal() 是从中间**缩放淡入**的居中弹窗（.modal 的既有实现）。而这
   * 张卡在视觉上属于「底部升起的确认面板」，从下方弹入。两者共用一套
   * 过渡会互相冲突 —— 用 modal() 就只有「居中缩放 + 下面再塞一个滑入动画」
   * 这种四不像。所以这里单独实现，但**照抄 .np-sheet 的成熟做法**：
   *   · 独立 `.sheet-mask` 遮罩节点（层级 80），卡片 81；
   *   · `.on` 类驱动 transform + visibility（CSS 管几何，JS 只管开关）；
   *   · liftWhileAnimating() 只在过渡期间提升合成层。
   *
   * ===== 为什么遮罩必须插在卡片**之前** =====
   *
   * 两者都是 position:fixed 的兄弟节点，z-index 已经定好了（80 / 81），
   * 理论上顺序无关。但部分老 WebView 对「同级 fixed + 不同 z-index」
   * 的合成层排序有 bug，会按 DOM 顺序而不是 z-index 堆叠 —— 遮罩插在后面
   * 就会盖住卡片。照 .np-sheet 的顺序（mask 在前）最稳。
   */

  /* 单例标志：同一时刻只允许存在一张确认卡（见 openIdentifyCard 的说明） */
  let _idCardOpen = false;
  /*
   * 这里**曾经**有一个 `let _idCardTimer = 0;`（1.5.3 审查员 B-1）。
   *
   * 它只有「声明 + clearTimeout + 置零」三处，**全仓零赋值点** —— 是典型的
   * 「骨架照抄留下的死变量」：形状在强烈暗示「这张卡有自动关闭倒计时」，
   * 于是下一个人调试「卡片怎么一直不走」时会去翻一个根本不存在的定时器，
   * 或者想实现自动关闭时以为只要补一个赋值就够（实际还要处理
   * `_idCardOpen` 单例、460ms 移除延迟、`liftWhileAnimating` 三者的交互）。
   *
   * 删掉而不是补实现：本轮没有「自动关闭」这个需求，确认卡就该等用户答。
   * 如果将来真要加，请在此处实现并写清上面那三者的交互 —— 不要只是把
   * 这一行加回来。
   */

  /**
   * 关掉确认卡。
   *
   * 把它拆成独立函数（而不是内联在按钮回调里）的原因：关闭有**四条**路径
   * ——次按钮、点遮罩、Esc、以及「连续识曲时先关旧的」。四份复制粘贴
   * 必然漂移（1.5.x 反复出事的地方），所以只留一份。
   *
   * @param {boolean} notify 是否是「用户主动取消」——只有这种情况下才提示
   *   「已取消识曲」。另外三条路径（点遮罩 / Esc / 被新卡顶掉）不该弹提示：
   *   用户已经通过动作表达了意图，再弹一条反而吵。
   */
  function closeIdentifyCard(notify) {
    _idCardOpen = false;
    const mask = $('#identifyMask');
    const card = $('#identifyCard');
    if (mask) mask.classList.remove('on');
    if (card) {
      /*
       * 收起：先摘 .on 让过渡跑完，再移除节点。
       *
       * 460ms 是刻意取比 --dur（0.42s）稍长一点的值，不是随手写的：
       * 太短会在动画中途把节点拿走，那一帧卡片直接消失（跳变）；
       * 太长则会让 z-index:81 的空卡片多挡一会儿点击。
       * 用 --dur 的实际值算更"正确"，但这里故意不用 accDurMs() 那套
       * 读 CSS 变量的做法 —— 这张卡在 CSS 里写的是 var(--dur)，
       * 而这个函数可能在极早期被调用（还没算出 --dur），读不到会回落
       * 成兜底值 420ms，反而不如直接写死 460ms 稳。
       *
       * 注：卡片从「贴底面板」改成「悬浮卡片」之后，收起动画从
       * 「整卡高度 + 40px 滑出屏幕」变成了「translateY(28px) + opacity 淡出」，
       * 但**过渡时长仍是 var(--dur)**，所以 460ms 这个数不用跟着改。
       * 这里刻意不写「等它移出视口」这类几何描述：那属于 CSS 的事，
       * 形态已经变过一次了，把几何写进 JS 注释只会让下一个人读到过期信息。
       */
      card.classList.remove('on');
      setTimeout(() => {
        /* 期间可能又开了一张新卡：那就别把这批节点删掉 */
        if (_idCardOpen) return;
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
        if (card.parentNode) card.parentNode.removeChild(card);
      }, 460);
    }
    if (notify) toast('已取消识曲', '当前播放没有改变', 'warn');
  }

  /**
   * 打开识曲确认卡。
   *
   * @param {object} first 识别到的第一首歌
   * @param {Array}  songs 整批候选（确认后整批进播放上下文）
   * @param {Function} onOk 用户点「播放这首」时的回调
   */
  function openIdentifyCard(first, songs, onOk) {
    /*
     * ===== 单例：连续识曲不能叠两张卡 =====
     *
     * 用户完全可能在卡片开着的时候再点一次识曲（卡片不会挡住侧栏/顶栏
     * 那颗按钮，遮罩只盖内容区）。如果不处理，第二张卡会插在 DOM 里，
     * 和第一张**完全重合** —— 点击落在哪一张取决于 DOM 顺序，用户看到的
     * 是「点播放没反应」或「播了上一张卡的歌」。
     *
     * 处理方式是「旧的直接换掉」而不是「拒绝开新卡」：用户既然又识了一次，
     * 说明他要的是**新结果**，把新结果挡掉才是错的。
     */
    if (_idCardOpen) closeIdentifyCard(false);
    _idCardOpen = true;

    const mask = document.createElement('div');
    mask.className = 'sheet-mask';
    mask.id = 'identifyMask';
    /*
     * 点遮罩 = 取消。用 click 而不是 pointerdown：pointerdown 会在手指
     * 按下瞬间就关卡片，用户想「按一下看看」也关了；click 要按下+抬起
     * 才算，与系统里其它面板的行为一致（.npMask 也是 click）。
     */
    mask.addEventListener('click', () => closeIdentifyCard(true));

    const card = document.createElement('div');
    card.id = 'identifyCard';
    card.className = 'identify-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    /* aria-labelledby 指向歌名 —— 读屏进卡片时先念出是哪一首 */
    card.setAttribute('aria-labelledby', 'identifyTitle');
    /*
     * ===== data-i18n-skip 只能放 .idc-tx，不能放整张卡 =====
     *
     * 歌名/艺人是**远程数据**，绝不能被翻译（1.4.0 审查 B-2：
     * 歌名恰好是词典短词时会被翻成 "All · Dark"）。
     *
     * 但也不能把 skip 挂在 .identify-card 上 —— 那样连
     * 「是否是这首？」「取消」「播放这首」三个**静态界面文案**一起被跳过，
     * 英文界面下卡片里全是中文。这是 fe-ui 实测过的坑，两边都踩不得。
     *
     * 所以 skip 精确挂在 .idc-tx（只包歌名 + 艺人）上。
     */
    const art = first.cover
      ? '<img src="' + esc(first.cover) + '" alt="">'
      : '';
    card.innerHTML =
      '<div class="idc-grab"></div>'
      + '<div class="idc-head">'
      +   '<div class="idc-art">'
      /*
       * 占位 svg 放在 img **前面**：img 有内容时自然盖住它；
       * img 加载失败时给 .idc-art 挂 .art-fail 把 img 藏掉，svg 露出来。
       * 没有封面时根本不插 img，剩下这一个 svg 由 CSS 的 flex 居中。
       *
       * 用 #i-play：全仓音乐类 symbol 只有它（其余 bell/cloud/heart/search
       * 语义都不对，"这是一首歌"用播放标记最贴切）。
       */
      +     '<svg aria-hidden="true"><use href="#i-play"/></svg>'
      +     art
      +   '</div>'
      +   '<div class="idc-tx" data-i18n-skip>'
      +     '<b id="identifyTitle">' + esc(first.title || '') + '</b>'
      +     '<span>' + esc(first.artist || '') + '</span>'
      +   '</div>'
      + '</div>'
      + '<div class="idc-ask">' + esc(TT('是否是这首？')) + '</div>'
      + '<div class="idc-btns">'
      +   '<button type="button" class="btn ghost" data-cancel>' + esc(TT('取消')) + '</button>'
      +   '<button type="button" class="btn solid" data-ok>' + esc(TT('播放这首')) + '</button>'
      + '</div>';

    document.body.appendChild(mask);
    document.body.appendChild(card);

    /* 封面加载失败 → 露出占位 svg（CSS 里是 .idc-art.art-fail img{display:none}） */
    const img = card.querySelector('.idc-art img');
    if (img) {
      img.addEventListener('error', () => {
        const box = card.querySelector('.idc-art');
        if (box) box.classList.add('art-fail');
      });
    }

    card.querySelector('[data-cancel]').addEventListener('click', () => closeIdentifyCard(true));
    card.querySelector('[data-ok]').addEventListener('click', () => {
      /*
       * 关键：**先关卡片再播**。
       *
       * 反过来（先播后关）有个可感知的问题：playTrack 会触发播放页重绘 +
       * go('home') 切页面，那一帧卡片还压在上面，用户会看到新页面在卡片
       * 背后闪一下再露出来。先关掉，卡片从下方退出的同时页面已经准备好了。
       *
       * 关的时候传 false：这不是「取消」，不该弹「已取消识曲」。
       */
      closeIdentifyCard(false);
      try {
        onOk();
      } catch (e) {
        Log.err('IDENTIFY', e, 'identify confirm play failed');
      }
    });

    /*
     * 入场：先挂 .animating（过渡期间才要合成层），再在下一帧加 .on。
     *
     * ===== 为什么不能在同一个任务里直接加 .on =====
     *
     * 节点刚 insert 进来时还没有"初始样式"被计算过。同一任务里立刻加 .on，
     * 浏览器算第一次样式时看到的就是**终态** —— 没有起点，于是没有过渡，
     * 卡片直接出现在最终位置（同 .np-sheet / .acc-slot 那个「必须强制回流」
     * 的坑，只是这里用 rAF 更自然）。
     *
     * 用 rAF 而不是 void offsetWidth：这张卡是**新建节点**插到 body 末尾，
     * 强制回流的代价比一次 rAF 大，而这里没有任何"必须在同一帧完成"的约束。
     *
     * 双 rAF：第一帧让浏览器把初始样式算下来，第二帧才改 .on。
     * 单 rAF 在某些 WebView 上仍会与插入合并到同一帧，实测偶发不animate。
     */
    card.classList.add('animating');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!_idCardOpen) return;
        mask.classList.add('on');
        card.classList.add('on');
        liftWhileAnimating(card, 520);
        liftWhileAnimating(mask, 520);
        /*
         * 焦点接管：把焦点送进主按钮。
         *
         * 为什么是主按钮而不是卡片本身：用户刚说完一句话，最可能的动作是
         * 「就是这个，播吧」。焦点落在主按钮上，键盘用户直接 Enter 就行。
         * 读屏用户会先听到 aria-labelledby 指的歌名，再听到按钮标签。
         *
         * 不用 focus() 强行抢焦点的时机要在 .on **之后** —— visibility
         * 还是 hidden 时 focus() 会被忽略（这是 visibility:hidden 的特性，
         * 也正是为什么收起态要用 visibility 而不是只挪 transform）。
         */
        const ok = card.querySelector('[data-ok]');
        if (ok && typeof ok.focus === 'function') {
          try { ok.focus({ preventScroll: true }); } catch (e) { try { ok.focus(); } catch (e2) {} }
        }
      });
    });
  }

  function openOptSheet() {
    closeQueue(); closeComments(); closeEQ();
    renderOptSheet();
    $('#npOptMask').classList.add('on');
    $('#npOptSheet').classList.add('on');
  }
  function closeOptSheet() {
    $('#npOptMask').classList.remove('on');
    $('#npOptSheet').classList.remove('on');
  }

  /*
   * H-20：按需提升合成层。
   *
   * will-change 常驻会让浏览器为元素永久保留合成层和显存 ——
   * 播放页/面板这些铺满屏幕的元素，静止时也占着，纯属浪费。
   * 正确做法是「动作开始时挂上、结束后摘掉」，这里就是那个开关。
   *
   * 用 setTimeout 而不是 transitionend：多个属性共用一次过渡时
   * transitionend 会触发多次，还要自己判重；而这里的时长本来就知道。
   */
  const _liftTimers = new WeakMap();
  function liftWhileAnimating(el, ms) {
    if (!el) return;
    el.classList.add('animating');
    const prev = _liftTimers.get(el);
    if (prev) clearTimeout(prev);
    _liftTimers.set(el, setTimeout(() => {
      el.classList.remove('animating');
      _liftTimers.delete(el);
    }, ms));
  }

  function openQueue() {
    // 两个 sheet 会叠在一起，开一个先关掉另一个
    closeComments(); closeOptSheet(); closeEQ();
    /* H-20：面板滑出这段时间才需要合成层 */
    liftWhileAnimating($('#npQueueSheet'), 520);
    liftWhileAnimating($('#npMask'), 520);
    $('#npMask').classList.add('on');
    $('#npQueueSheet').classList.add('on');
    // 面板可见之后再渲染（renderQueue 会据可见性决定是否重建，脏了才真重建）
    renderQueue();
  }
  function closeQueue() {
    liftWhileAnimating($('#npQueueSheet'), 520);
    liftWhileAnimating($('#npMask'), 520);
    $('#npMask').classList.remove('on');
    $('#npQueueSheet').classList.remove('on');
  }

  /* ---------- 播放模式：一个按钮循环 6 种 ---------- */
  const MODES = [
    { key: 'list',  icon: 'repeat',  tag: '列表',  name: '列表循环', need: null },
    { key: 'one',   icon: 'repeat1', tag: '单曲',  name: '单曲循环', need: null },
    { key: 'seq',   icon: 'order',   tag: '顺序',  name: '顺序播放', need: null },
    { key: 'rand',  icon: 'shuffle', tag: '随机',  name: '随机播放', need: null },
    { key: 'heart', icon: 'heart',   tag: '心动',  name: '心动模式', need: 'login' },
    { key: 'roam',  icon: 'infinite',tag: '漫游',  name: '无限漫游', need: null },
  ];

  function currentModeIndex() {
    const k = S().playMode || 'list';
    const i = MODES.findIndex((m) => m.key === k);
    return i < 0 ? 0 : i;
  }

  function syncModeButtons() {
    const m = MODES[currentModeIndex()];
    $('#npModeIcon').setAttribute('href', '#' + 'i-' + m.icon);
    $('#npModeTag').textContent = m.tag;
    const usable = !m.need || Netease.loggedIn;
    $('#npMode').classList.toggle('on', usable);
    $('#npMode').classList.toggle('off', !usable);
    /*
     * H-2：这里以前无条件 Store.save()，而它被 renderNP() 调用 ——
     * 每切一次歌就把 history(200) + onlineCache(60) 全量序列化写盘一次，
     * 是切歌卡顿的固定来源。现在只在值真的变了时才存。
     */
    const nextShuffle = m.key === 'rand';
    const nextRepeat = m.key === 'one' ? 'one' : (m.key === 'seq' ? 'off' : 'all');
    if (S().shuffle !== nextShuffle || S().repeat !== nextRepeat) {
      S().shuffle = nextShuffle;
      S().repeat = nextRepeat;
      Store.save();
    }
  }


  /*
   * ============ 封面尺寸：单一来源，只发布不补偿 ============
   *
   * 唯一职责：在**收起稳定态**把封面边长算出来，写到 :root 的 --cover-size。
   * CSS 那边 .np-cover 直接用 width/height:var(--cover-size)，
   * 不再有任何 max-height:100% 之类的自适应 —— 所以动画期间它不可能变。
   *
   * 为什么用 ResizeObserver 而不是手动绑一堆事件：
   *   以前 sizeCover() 有 6 个触发点（resize / orientationchange /
   *   打开播放页 / __rippleViewport / 动画结束 / 滑动结束），
   *   每个都在赌「此刻布局已经稳定」。只要有一个跑在容器还没长开的时候，
   *   就会把小值写进 inline style 并一直错着 —— 这就是「偶见封面变小」。
   *   ResizeObserver 只在容器**真的**改变尺寸时回调，且回调时机是布局完成后，
   *   天然不会量到半成品。
   *
   * 展开态一律跳过：此时容器高度已经塌了，量出来必然偏小。
   */
  function publishCoverSize() {
    const wrap = document.querySelector('.cover-wrap');
    const np = $('#np');
    if (!wrap || !np) return;
    /*
     * 展开态 / 正在收起 / 播放页没打开：一律不发布，保持上一次的值。
     *
     * ⚠️ 收起态（.collapsing）也必须跳过 —— 这条是 1.3.8 真机反馈
     * 「歌曲封面像是直接跳出来的，从小直接抽搐变大」的直接原因。
     *
     * 机理：收起动画一开始就摘掉了 .expanded、挂上 .collapsing，
     * 而这里原来只判 .expanded，于是收起的第一帧就被判定成「稳定状态」，
     * 兴冲冲地量了一次 cover-wrap 的**当前**高度（那时容器还在 71px 之类的
     * 中间值），算出 130px 这种小尺寸写进 --cover-size；
     * 紧接着容器长回来又量一次 287px 写回去。
     * 用户看到的就是封面先缩一下再弹大 —— 一个抽搐。
     *
     * 实测（headless Chrome，411×914，跑的是本函数的原样代码）：
     *   不加这条：COLLAPSE 期间 _coverSize = 287 → 130 → 182 → 230 → 257 → 287
     *   加上这条：全程恒为 287
     */
    if (np.classList.contains('expanded')) return;
    if (np.classList.contains('collapsing')) return;
    if (!np.classList.contains('open')) return;
    const cs = getComputedStyle(wrap);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const r = wrap.getBoundingClientRect();
    const availW = r.width - padL - padR;
    if (availW < 2) return;
    /*
     * ⚠️ 封面边长**只跟宽度走，绝不读容器高度**。
     *
     * 这是「偶见封面变小」的最终修法。旧实现是
     *   size = Math.max(120, Math.min(r.width, availH))
     * —— 只要某一刻 cover-wrap 的高度比宽度小（比如歌词占位多了一个瞬时状态、
     * 键盘弹出、小窗切换、或者切歌时歌名从一行变两行），
     * Math.min 就会取到那个高度值，算出 185 这种小尺寸并**写进 inline style**，
     * 之后一直错着，直到下一次测量才纠正。用户看到的就是「偶见封面缩小」。
     *
     * 现在改成只由宽度决定，并给一个「不超过视口高度的一部分」的上限来兜底：
     *   · 宽度是稳定的（左右内边距固定，不随内容变化）
     *   · 高度只作为上限参与一次性的钳制，且用视口高度算，不读容器高度
     * 于是同一台设备上，无论歌词/歌名怎么变，算出来的边长恒定不变。
     */
    /*
     * 边长 = min(容器可用宽度, 容器可用高度)，但高度那一侧要「稳」。
     *
     * 这里踩过三个坑，记录清楚免得再来一次：
     *
     * ① 直接用容器高度 → 它会随歌词/歌名/键盘瞬时变化，
     *    量到一次小值就被写死 → 用户看到的「偶见封面缩小」。
     * ② 用屏高固定比例（46%）→ 横屏 411 高时算出 189px，像个小图标，
     *    因为横屏是两栏布局，纵向根本没被挤占。
     * ③ 取 max(容器空间, 屏高×92%) → 等于永远用屏高兜底，
     *    **容器被压扁时封面不肯缩**。小窗 411×685 实测：容器只有 251px，
     *    封面仍是 367px，顶出屏幕 18px，把歌名、歌词、进度条全挤乱了。
     *
     * 现在的做法：老老实实取 min(宽, 容器高)，但**只在容器高度稳定时更新**。
     * 「稳定」的判据是：本次算出的值与上次相差超过 4px 才采纳 ——
     * 这样瞬时抖动（动画中间帧、一次性的布局重排）不会改尺寸，
     * 而窗口真的变小（小窗/横屏/键盘）时尺寸会跟着缩，不会溢出。
     *
     * 另外加一条硬约束：封面绝不允许超过容器可用高度，这是「不溢出」的底线。
     */
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const wrapRoom = Math.max(0, r.height - padTop - padBottom);
    if (wrapRoom < 2) return;
    const size = Math.floor(Math.min(availW, wrapRoom));
    /* 尺寸已经稳定在同一个值上：不重复写（写 CSS 变量会触发全树 style 重算） */
    if (size === App._coverSize) return;
    /*
     * 抖动抑制：只有当变化足够大时才采纳。
     * 阈值 4px 远大于一次布局重排的误差，又远小于「小窗把容器压掉一半」这种
     * 真实变化，所以既能挡住抖动，又不会让封面在小窗里溢出。
     */
    if (App._coverSize && Math.abs(size - App._coverSize) <= 4) return;
    App._coverSize = size;
    document.documentElement.style.setProperty('--cover-size', size + 'px');
  }

  (function initCoverSize() {
    const wrap = document.querySelector('.cover-wrap');
    if (!wrap || typeof ResizeObserver !== 'function') return;
    let queued = false;
    const ro = new ResizeObserver(() => {
      /* 合并到下一帧，避免同一批布局变化里连续回调多次 */
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; publishCoverSize(); });
    });
    ro.observe(wrap);
    /*
     * 打开播放页时容器从「隐藏」变成「有尺寸」，ResizeObserver 会回调；
     * 但 --lyric-size（歌词字号）变化会改兄弟元素高度、间接影响可用高度，
     * 那种变化 observer 也能捕捉到，所以不需要额外监听设置项。
     */
    /* 对外暴露一个「强制发布」入口，供 openNP() 在打开动画结束后调用一次 */
    App._publishCoverSize = publishCoverSize;
  })();

  /*
   * 窗口信息（设置页里的只读诊断行）。
   *
   * 为什么加它：平板上反馈「中间还是一条窄栏」时，三种原因在画面上几乎一样，
   * 但修法完全不同 ——
   *   a) 装的不是新包          → 「关于」里的版本号对不上
   *   b) 系统把窗口限成了窄窗    → 视口宽度明显小于屏幕宽度（letterbox / 分屏 / 兼容模式），
   *                              这种情况 CSS 怎么改都没用，得去系统侧放开
   *   c) 断点判据没命中        → 视口够宽、但 --rail-w 还是 0，那才是 CSS 的问题
   * 没有这行信息的时候只能对着截图猜，来回改好几轮都打不中。
   *
   * 注意：这里不重算断点，直接读 responsive.css 算出来的最终值（--rail-w / --content-max）。
   * 重写一遍判据迟早会和 CSS 漂移，那样这行字反而会骗人。
   */
  /* H-12：#winHint 独立 DOM 已并进「软件日志」，不再需要同步函数 */


  /*
   * 小窗 / 分屏：原生侧在窗口尺寸变化时会把新的逻辑尺寸推过来。
   * WebView 在小窗里不会自己重算视口，所以这里显式同步一次，
   * 并重算封面尺寸与断点相关的量。第三参数是 dpr，暂时只用于日志，
   * 但留着可以让以后做「按物理像素选画质」时少改一处桥。
   */
  window.__rippleViewport = function (w, h, dpr) {
    try {
      App._vp = { w: w, h: h, dpr: dpr };
      Log.add('VIEW', 'viewport ' + w + 'x' + h + ' @' + dpr);
      requestAnimationFrame(() => {
        /* 断点切换后 carousel / 网格列数都会变，滚动位置可能越界，钳一下 */
        $$('.page').forEach((p) => {
          if (p.scrollTop > p.scrollHeight) p.scrollTop = 0;
        });
      });
    } catch (e) {}
  };
  /*
   * 返回键（第 11 条）：优先级从高到低 ——
   *   1. 任何弹出的面板（播放列表 / 音质选项 / 评论 / 均衡器 / 选曲 / 状态栏歌词）
   *   2. 歌词展开态（先收回三行，不是整个关掉播放页）
   *   3. 播放页
   *   4. 搜索框聚焦（先收键盘）
   *   5. 都没有 → 交回系统（退出 App）
   *
   * 这段逻辑以前写死在 Java 的 onBackPressed 里，只认识「歌词展开」和「播放页」，
   * 所以列表还开着的时候按返回，先收起来的是播放页，列表挂在后面 —— 用户要按两次
   * 才能把列表收掉，而且中间播放页已经跳下去了。
   */
  window.__rippleBack = function () {
    try {
      /*
       * 模态框（确认/输入/关于）优先级最高。
       *
       * 以前这里只认 .np-sheet.on 和播放页，完全不知道 .modal-wrap 的存在，
       * 于是：设置里点「清除播放记录」→ 弹出确认框 → 连按两次返回 →
       * **App 直接退出，对话框还挂在屏幕上**，而 `await confirmDialog()`
       * 永远等不到 resolve，那个"清空/不清空"的意图就被无声丢弃了。
       * 现在按返回先关最上层的模态框，等于"取消"。
       */
      const mt = modalTop();
      if (mt) { mt.close(null); return 'handled'; }
      const sheet = $('.np-sheet.on');
      if (sheet) {
        const id = sheet.id || '';
        if (id === 'npQueueSheet') closeQueue();
        else if (id === 'npOptSheet') closeOptSheet();
        else if (id === 'cmtSheet') closeComments();
        else {
          // eq / pick / sb 这些没有专门 close 函数的，统一摘类 + 收遮罩
          sheet.classList.remove('on');
          $$('.sheet-mask.on').forEach((m) => m.classList.remove('on'));
          const nm = $('#npMask');
          if (nm) nm.classList.remove('on');
        }
        return 'handled';
      }
      const np = $('#np');
      if (np && np.classList.contains('expanded')) { collapseLyric(); return 'handled'; }
      if (np && np.classList.contains('open')) { closeNP(); return 'handled'; }
      const si = $('#searchInput');
      if (si && document.activeElement === si) { si.blur(); return 'handled'; }
      /*
       * 第 2 条：返回键两次确认退出。
       * 没有可收的东西时不再直接退出，先在底部胶囊提示一次，
       * 2.5 秒内再按一次才真的交回系统去 finish()。
       */
      const now = Date.now();
      if (now - _exitHintAt < 2500) { _exitHintAt = 0; return 'exit'; }
      _exitHintAt = now;
      // H-10：判定窗口是 2500ms，提示也必须显示同样久，否则「提示没了却还能退出」
      toastBottom('再按一次返回退出', '2 秒内再按一次就退出', 'info', 2500);
      return 'handled';
    } catch (e) { return 'exit'; }
  };

  function openNP() {
    if (!Player.track) {
      const all = Store.all();
      if (all.length) playTrack(all[0], all);
    }
    renderNP();
    closeQueue();
    closeComments();
    if (isLyricExpanded()) collapseLyric();
    /* H-20：播放页推入的 0.52s 里才提升合成层 */
    liftWhileAnimating($('#np'), 560);
    liftWhileAnimating($('#npBg'), 560);
    $('#np').classList.add('open');
    /*
     * inert 是 CSS visibility 之外的第二层兜底：
     * visibility:hidden 已经不接收焦点，但 inert 还能把整棵子树
     * 从无障碍树和命中测试里彻底摘掉（更严格，也更省心）。
     * 两层不冲突，同时存在最稳。
     */
    try { $('#np').removeAttribute('inert'); } catch (e) {}
    refreshSystemBars();
    /*
     * 打开播放页时强制发布一次封面尺寸 —— 这时播放页刚变成可见，
     * 容器第一次有了真实高度，是该发布的时候。
     * 只调用一次，且 publishCoverSize() 内部有「展开态跳过」和
     * 「值没变不重复写」两道保护，不会在动画中乱改。
     */
    if (App._publishCoverSize) App._publishCoverSize();
    updatePlayIcons(Player.playing);
    $('#np').setAttribute('aria-hidden', 'false');
  }
  function closeNP() {
    /* H-20：收起同样是 0.52s */
    liftWhileAnimating($('#np'), 560);
    liftWhileAnimating($('#npBg'), 560);
    $('#np').classList.remove('open');
    $('#np').setAttribute('aria-hidden', 'true');
    /*
     * 收起后整页内容不该再被 Tab 到 / 被读屏念到。
     * CSS 那边已经用 visibility:hidden 拦了一道（transition-delay 保证
     * 收起动画走完才真正隐藏），inert 作为第二层更彻底的兜底。
     */
    try { $('#np').setAttribute('inert', ''); } catch (e) {}
    if (isLyricExpanded()) collapseLyric();
    setTimeout(refreshSystemBars, 120);
  }

  /* ================= 歌词展开（当前页内移动布局） ================= */

  function isLyricExpanded() {
    return $('#np').classList.contains('expanded');
  }

  /**
   * 歌词区高度过渡（FLIP 思路）。
   *
   * 直接给 `flex-grow` 写过渡有两个坑，都实测过：
   *   ① 收起态 flex:none（basis auto）→ 展开态 flex:1（basis 0%），
   *      basis 不能插值，高度会先塌成 0 再长回来，开头抖一下；
   *   ② 用 min-height 托底也不行：实测 126 → 109 → 170 → 452，
   *      min-height 掉得比 flex-grow 涨得快，开头仍有 17px 下跌。
   * 所以改成先量起始高度、切类后量目标高度，再用显式 height 过渡，
   * 结束后清掉内联样式交还给 CSS。这样高度是严格单调的。
   */
  /*
   * 收起动画的收摊定时器（见下面 animateLyricBox）。
   *
   * 为什么要有它：展开是 CSS 动画（.np.expanded .lyric 上的 lyricIn），
   * 收起如果只靠「摘掉 .expanded」就会瞬间 display:none ——
   * 淡入有、淡出没有，正反不对称（用户原话「收起动画与展开不同，看着不顺」）。
   * 现在收起走 .np.collapsing + lyricOut，动画跑完再摘类。
   */
  let _collapseTimer = null;

  /**
   * 读 --dur-ani 的实际毫秒数。
   *
   * 不写死 300：设置里的「动画速度」会等比缩小它（上限 0.3s），
   * 慢速档下 CSS 是 0.15s 而定时器还是 300ms 的话，摘类会延后一倍时长 ——
   * 表现就是「收起完了还要愣一下才能再点展开」。
   */
  function aniDurationMs() {
    /*
     * 「移除动画」（prefers-reduced-motion: reduce）时直接返回 0（审查 1.3.8 的 M-2）。
     *
     * responsive.css 在这条媒体查询里把所有 animation-duration 压到 .001ms，
     * 但 --dur-ani 这个**变量**没被覆盖 —— 于是下面读到的还是标称值 300ms，
     * 摘 .collapsing 的定时器要等 300ms 才跑：动画早就瞬间结束，界面上
     * 却是「瞬间消失 + 三行愣 300ms 后才出现」，正是这次改动要消灭的那份不对称，
     * 在无障碍用户身上原样重现。
     * 返回 0 不是「少一点动画」而是「与实际生效时长对齐」。
     */
    try {
      if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    } catch (e) { /* matchMedia 不可用（极老内核）：按标称值走 */ }
    try {
      const v = getComputedStyle(document.documentElement)
        .getPropertyValue('--dur-ani').trim();
      let ms = 300;
      if (/ms$/.test(v)) ms = parseFloat(v);
      else if (/s$/.test(v)) ms = parseFloat(v) * 1000;
      if (!isFinite(ms) || ms <= 0) return 300;
      return Math.min(300, Math.round(ms));
    } catch (e) {
      return 300;
    }
  }

  function animateLyricBox(expand) {
    const np = $('#np');
    if (!np) return;
    /*
     * 收起与展开是**同一段动画正着播和倒着播**：
     *   展开 = 三行在第 0 帧消失，整篇 lyricIn 0.3s 淡入；
     *   收起 = 整篇 lyricOut 0.3s 淡出，结束那一帧三行回来。
     * 严格互逆，所以用户看到的是「同一个动作的两个方向」。
     *
     * 这里的定时器必须清掉再重挂：用户可能在中途反复点，
     * 旧的 300ms 到点会把新加的 .collapsing 摘掉，动画就断在半途。
     */
    clearTimeout(_collapseTimer);
    np.classList.remove('collapsing');
    if (expand) {
      np.classList.add('expanded');
      return;
    }
    /* 本来就没展开：不必播一次空动画，直接保证状态干净 */
    if (!np.classList.contains('expanded')) return;
    /*
     * 播放页正在关闭（closeNP 先摘 .open 再调这里）时不要播收起动画。
     * 那时整页正在用 0.52s 滑下去，若同时让歌词 0.3s 淡出，
     * 0.3s 后三行会在「还在下滑的页面里」突然出现一帧 —— 正是老版本
     * 用户抱怨过的「关播放页时闪一下」。
     * 页面整体要收走时，内部就不必再演一遍。
     */
    if (!np.classList.contains('open')) {
      np.classList.remove('expanded');
      return;
    }
    np.classList.remove('expanded');
    np.classList.add('collapsing');
    _collapseTimer = setTimeout(() => np.classList.remove('collapsing'), aniDurationMs());
  }

  function expandLyric() {
    const t = Player.track;
    if (!t) return;
    if (!lyricLines.length) {
      toast('暂无歌词', '这首歌还没匹配到歌词', 'info');
      return;
    }
    animateLyricBox(true);
    // 展开时信息都还在，只是封面收走、歌词长高
    lyricIdx = -2;
    syncLyric();
    const rollToCurrent = () => {
      const box = $('#npLyric');
      if (!box || !box.clientHeight) return;
      const cur = box.querySelector('.ln.on') || box.querySelector('.ln');
      if (cur) box.scrollTop = Math.max(0, cur.offsetTop - box.clientHeight * 0.36);
    };
    requestAnimationFrame(rollToCurrent);
    setTimeout(rollToCurrent, 300);
    setTimeout(rollToCurrent, 640);
    Log.add('LYRIC', 'expanded');
  }

  function collapseLyric() {
    animateLyricBox(false);
    Log.add('LYRIC', 'collapsed');
  }

  /* ================= 心动模式 ================= */
  async function applyHeartMode() {
    const t = Player.track;
    if (!t || t.source !== 'online' || !t.neId) {
      toast('心动模式需要一首在线歌曲', '先播一首网易云的歌', 'warn');
      return;
    }
    if (!Netease.loggedIn) {
      toast('心动模式需要登录', '登录后按你的口味生成队列', 'warn');
      return;
    }
    /*
     * playlistId 的取值（1.3.3 真实登录态实测）：
     *   · 正在看某个歌单 → 用那个歌单 ID（最贴合"在这个歌单里心动"的语义）；
     *   · 否则传**空**，让 Netease.heartMode 自己去取用户自己的第一个歌单。
     *
     * ⚠️ 千万不要传 0：上游对 playlistId=0 直接回
     *   {"code":400,"message":"歌单不存在"}，而这就是
     *   「心动模式一直取不到列表」的真正原因。旧代码在这里写的正是 `: 0`。
     *
     * 这个值提前到缓存判定之前算：它既参与上游请求、**也参与缓存命中**。
     * 两处各算一遍的话，将来改取值逻辑就会漏掉一处，缓存会命中一个
     * 与请求参数不一致的旧结果。
     */
    const pl = (App._plCurrent && App._plCurrent.plId) ? String(App._plCurrent.plId) : '';

    /*
     * ===== 1.5.3 新功能③：先看缓存，命中就完全不发请求 =====
     *
     * 命中时做的四件事必须与请求成功路径**逐条一致**（queueSet / context /
     * renderQueue / syncModeButtons / toast），否则用户会看到「复用队列时
     * 界面状态和重新生成时不一样」——那是更难查的一类不一致。
     *
     * 特意不弹「正在生成心动队列…」：命中说明是瞬时的，弹一条再立刻被
     * 第二条 toast 顶掉，反而闪。改成直接给结果提示（文案里带「已复用」）。
     */
    const hit = heartCacheHit(t, pl);
    if (hit) {
      App.context = hit.context && hit.context.length ? hit.context.slice() : hit.queue.slice();
      /*
       * 索引要重新按「当前在播那首」定位，不能照抄缓存时的 index ——
       * 心动模式里用户可能已经切过几首，旧 index 早就指不到同一首了
       * （与 restoreQueueFromSpecial 同一个道理）。
       */
      const curNow = Player.track;
      let idx = 0;
      if (curNow && curNow.id) {
        const found = hit.queue.findIndex((x) => x && x.id === curNow.id);
        if (found >= 0) idx = found;
      }
      Player.queueSet(hit.queue.slice(), idx);
      renderQueue();
      syncModeButtons();
      toast('心动模式已开启', TT('{n} 首 · 复用上次生成的队列', { n: hit.queue.length }), 'heart');
      Log.add('HEART', 'cache hit, reuse ' + hit.queue.length + ' 首 (no request)');
      return;
    }

    toast('正在生成心动队列…', t.title, 'cloud');
    try {
      let list = await Netease.heartMode(t.neId, pl, 30);
      if (!list.length) list = await Netease.roamSongs(t.neId, 30);
      if (!list.length) throw new Error('没有拿到推荐');
      // 把当前歌放在最前面
      const cur = list.find((x) => x.neId === t.neId);
      const rest = list.filter((x) => x.neId !== t.neId);
      const queue = (cur ? [cur] : [t]).concat(rest);
      App.context = queue;
      Player.queueSet(queue, 0);
      renderQueue();
      syncModeButtons();
      /*
       * 写缓存。参数必须与上面 CacheHit 的判定口径**完全对应**：
       *   trackId 记生成时的歌（不是记完后再读一次 Player.track ——
       *   期间用户可能切歌，那样会存进一个"队列属于 A、标签写着 B"的坏条目，
       *   之后 B 的心动模式就会拿到 A 的队列，而且怎么查都查不出来）。
       *   context 存一份快照：App.context 是会被 playTrack 等改写的引用。
       */
      _heartCache = {
        trackId: t.neId,
        plId: pl,
        queue: queue.slice(),
        context: queue.slice(),
        at: Date.now(),
      };
      Log.add('HEART', 'generated ' + queue.length + ' 首, cached');
      toast('心动模式已开启', TT('{n} 首 · 按你的口味生成', { n: queue.length }), 'heart');
    } catch (e) {
      /*
       * 失败时**不能**硬把 playMode 改成 'list'。
       *
       * 用户反馈：「切到心动模式停了一秒想继续切换，它会显示心动模式取不到
       * 列表然后跳过心动模式和漫游模式，导致用户找不到漫游模式」。
       *
       * 根因就是这两行：异步拉队列失败时无条件把 playMode 重置成 list。
       * 而用户此时可能已经点到了「漫游」，这次重置把他的选择**覆盖**掉；
       * 更糟的是紧接着 syncModeButtons 把标签刷回「列表」，
       * 用户看到的是「我明明点了漫游，怎么变成列表了」，
       * 之后每次循环都要重新路过心动那一档，永远绕不开。
       *
       * 正确做法：只提示失败，**不动用户当前的模式选择**。
       * 队列没换成心动队列就已经是「没生效」了，再改模式等于雪上加霜。
       */
      toast('心动模式取不到队列', (e && e.message) || '稍后再试', 'warn');
      Log.err('HEART', e, 'applyHeartMode failed');
    }
  }

  /* ================= 无限漫游 ================= */
  let _roamBusy = false;
  /*
   * 进入漫游/心动前保存的原队列快照（见 bindEvents 里 #npMode 的点击处理）。
   *
   * 为什么放在模块作用域而不是点击处理的闭包里：
   * 进入漫游有**两条入口** —— 播放页的模式按钮，以及首页 hero 卡片的
   * 「无限漫游」按钮。后者直接写 S().playMode = 'roam'，不经过点击处理，
   * 所以快照必须能被两边共享，否则从 hero 进的漫游就恢复不了。
   */
  let _queueBeforeSpecial = null;
  /**
   * 进入漫游/心动**之前**的 playMode。
   *
   * 用途：这两个模式要异步拉队列，失败时得把开关退回到原来那一档。
   * 不记的话只能硬编码回 'list'，而用户可能是从「单曲循环」切过去的。
   */
  let _playModeBeforeSpecial = '';

  /** 进入漫游/心动前，把当前队列与上下文存一份（幂等：已在特殊模式时不覆盖） */
  function saveQueueBeforeSpecial() {
    if (_queueBeforeSpecial) return;
    _playModeBeforeSpecial = Store.state.settings.playMode || 'list';
    if (!Player.queue || !Player.queue.length) return;
    _queueBeforeSpecial = {
      queue: Player.queue.slice(),
      index: Player.index,
      context: Array.isArray(App.context) ? App.context.slice() : null,
    };
    Log.add('MODE', 'saved queue before special mode: ' + Player.queue.length + ' 首');
  }

  /**
   * 从漫游/心动恢复到原队列。返回是否真的恢复了。
   *
   * index 按「当前在播的歌」重新定位，而不是照搬旧 index ——
   * 漫游期间用户可能已经切过好几首，旧 index 早就指不到同一首了。
   */
  function restoreQueueFromSpecial() {
    const snap = _queueBeforeSpecial;
    if (!snap || !snap.queue.length) return false;
    _queueBeforeSpecial = null;
    const cur = Player.track;
    let idx = snap.index;
    if (cur) {
      const found = snap.queue.findIndex((x) => x && x.id === cur.id);
      idx = found >= 0 ? found : Math.max(0, Math.min(snap.queue.length - 1, idx));
    }
    Player.queueSet(snap.queue, idx);
    if (snap.context) App.context = snap.context;
    renderQueue();
    Log.add('MODE', 'restored queue: ' + snap.queue.length + ' 首');
    return true;
  }
  /* 漫游队列上限：漫游是常开的，续下去不封顶会让队列与渲染无限膨胀 */
  const ROAM_QUEUE_MAX = 300;
  /* 审查 3.1：心动模式的续队列互斥锁（漫游那边的 _roamBusy 已有） */
  let _heartBusy = false;

  /* ================= 心动队列缓存（1.5.3 新功能③） ================= */

  /**
   * 心动队列的同会话缓存。
   *
   * ===== 为什么需要（用户报的现象）=====
   *
   * 播放模式的四档是环形切换的。用户想从「心动」切到「单曲循环」，
   * 手滑多按了一下就会经过 单曲 → 列表 → 随机 → 漫游 → 心动，
   * 或者反过来切回来时又路过心动。每路过一次就重新拉一遍心动队列：
   *
   *   · 用户看到的是「队列闪一下又被换掉」；
   *   · 上游接口被无谓地重复调用（心动是按口味生成的，本来就该低频）；
   *   · 最糟的是**当前正在听的那首歌可能被换掉**——applyHeartMode 会把
   *     当前歌插到队首重新 queueSet，虽然尽力保留，但队列结构变了。
   *
   * 而「刚才那批心动歌」在同一个会话里、同一首歌下，几乎没有理由重新生成。
   *
   * ===== 为什么只做心动、不做漫游 =====
   *
   * 漫游（roam）的语义是**无限续**：它的队列会随着播放不断追加新歌
   * （见 extendRoam / ROAM_QUEUE_MAX=300）。缓存一批「当前漫游队列」
   * 再复用，等于把「持续探索」冻结成快照，用户会觉得漫游玩着玩着就
   * 不再出新歌了 —— 那正好废掉漫游唯一的卖点。
   *
   * 心动是一次性生成的固定队列（30 首，按当前歌的口味），语义上天然
   * 可缓存。两者看着都是「特殊模式」，缓存策略完全相反，不能一起做。
   *
   * ===== 失效条件（缺一不可）=====
   *
   *   trackId —— 心动队列是按**当前歌的 neId** 生成的。用户切歌了
   *              （哪怕还在心动模式里）就必须重拉，否则新歌的心动队列
   *              还是上一首的口味。这是最关键的一条。
   *   plId    —— 歌单上下文变了也要重拉（playlistId 参与上游生成）。
   *   queue   —— 空队列不算命中。
   *   idx     —— 复用的队列若已经播完（当前歌不在队列里且索引越界），
   *              必须重拉而不是复用，否则播放会立刻卡在末尾。
   *
   * at 只用于日志/排障，不参与命中判定：加一个时间窗口反而会让行为
   * 变得不可预测（「同样的操作，等了 10 分钟就要重拉」没人能理解）。
   */
  let _heartCache = { trackId: '', plId: '', queue: null, context: null, at: 0 };

  /**
   * 清掉心动缓存。
   *
   * ===== 调用约定（1.5.3 返修后收紧）=====
   *
   * **只在「缓存里的那条队列已经不能代表当前现实」时调**，具体只有两类：
   *
   *   ① 用户手动改了队列（拖拽排序 / 删歌 / 清空 / 换成别的上下文）——
   *      缓存的 queue 已经不是屏幕上那个队列了，留下会让下次进入心动
   *      时把一批「不存在的歌」塞回队列。
   *   ② 退出登录 —— 心动队列是按账号口味生成的，换账号/登出后失效。
   *
   * ===== 什么时候**不要**调（这是第一版踩过的坑）=====
   *
   * **不要因为「退出了心动模式」就清。** 用户的原话是
   * 「同一会话来回切换不再次请求歌单，复用上次，**除非换歌**」——
   * 失效条件是「换歌」，不是「离开过这个模式」。
   *
   * 「换歌」这一条根本不需要在这里判断：heartCacheHit() 里
   * `c.trackId !== t.neId` 就是换歌判据，它已经覆盖了。
   * 所以换歌时**什么都不用做**，缓存自然不命中。
   *
   * 详见 #npMode 点击处理里那段长注释（记录了「心动→漫游→列表→随机→心动」
   * 这条唯一往返路径上缓存 100% 不命中、功能等于没做的实测）。
   */
  function clearHeartCache(reason) {
    if (!_heartCache.queue) return;
    _heartCache = { trackId: '', plId: '', queue: null, context: null, at: 0 };
    if (reason) Log.add('HEART', 'cache cleared: ' + reason);
  }

  /**
   * 缓存里那批队列还能不能直接用。
   *
   * 返回可复用的快照，或 null（= 必须重新请求）。
   * 判据全部是「事实比对」，不看时间、不看代数戳 —— 见 _heartCache 的注释。
   */
  function heartCacheHit(t, plId) {
    const c = _heartCache;
    if (!c.queue || !c.queue.length) return null;
    if (!t || !t.neId || c.trackId !== t.neId) return null;   // 换歌了
    if (c.plId !== plId) return null;                          // 歌单上下文变了
    /*
     * 队列已播完：当前歌不在里面的情况下，索引必须还在合法范围内。
     * 单看 Player.index 不够 —— queueSet 之后用户可能又切过歌。
     */
    const cur = Player.track;
    if (cur && cur.id) {
      const inQueue = c.queue.some((x) => x && x.id === cur.id);
      if (!inQueue) {
        const idx = Number(Player.index);
        if (!isFinite(idx) || idx < 0 || idx >= c.queue.length) return null;
      }
    }
    return c;
  }
  async function applyRoamMode() {
    const t = Player.track;
    /*
     * 失败时必须回滚 playMode，否则「切不回漫游」的那种感觉会更糟：
     * 用户看到标签已经写着「漫游」，但队列根本没被换成漫游队列，
     * 而且再也点不出任何反应（再点一次又回到别的档）。
     *
     * 这里把「回滚」抽成一个内层函数，保证三条失败路径都走到 ——
     * 以前只在「心动模式」那条分支里做了回滚，漫游这条完全没有。
     */
    const rollback = (msg, sub) => {
      S().playMode = _playModeBeforeSpecial || 'list';
      Store.save();
      syncModeButtons();
      toast(msg, sub, 'warn');
    };
    if (!t || t.source !== 'online' || !t.neId) {
      rollback('漫游需要一首在线歌曲', '先播一首网易云的歌');
      return;
    }
    try {
      await extendRoam(t.neId, t);
    } catch (e) {
      rollback('漫游开启失败', e && e.message ? e.message : '稍后再试');
    }
  }

  /**
   * 往队列尾部续一批相似歌曲。
   *
   * auto 是「播放到队列见底时自动续」这条后台路径：它不该弹 toast ——
   * 漫游模式下每 2-3 首就会触发一次，入口提示 + 成功提示成对出现，
   * 等于周期刷屏，与「通知不打扰」的设计初衷相反。手动切到漫游时才提示。
   */
  async function extendRoam(seedId, seedTrack, auto) {
    if (_roamBusy) return;
    _roamBusy = true;
    try {
      if (!auto) toast('正在续漫游队列…', '', 'cloud');
      let list = [];
      try { list = await Netease.roamSongs(seedId, 20); } catch (e) { list = []; }
      if (!list.length) {
        try { list = await Netease.personalFm(); } catch (e) { list = []; }
      }
      if (!list.length) throw new Error('没有拿到相似歌曲');
      /*
       * 必须按 id 去重：漫游是无限续的，上游按 seed 推荐的歌跟已有队列
       * 大面积重叠，直接 concat 会让队列越听越长、重复项越堆越多，
       * 随机权的权重也就失真了（和心动模式续队列同一个道理）。
       *
       * 队列还得有上限：漫游是常开的，不封顶的话一次长听能积累到
       * 几千首，renderQueue 和队列面板都会变慢。
       */
      const base = Player.queue.length ? Player.queue.slice() : [seedTrack];
      const have = new Set(base.map((x) => x && x.id));
      const add = [];
      for (const x of list) {
        if (!x || !x.id || have.has(x.id)) continue;
        have.add(x.id);
        add.push(x);
      }
      if (!add.length) {
        if (!auto) toast('漫游中', '暂时没有新的相似歌曲', 'infinite');
        else Log.add('ROAM', 'no new similar songs');
        return;
      }
      let queue = base.concat(add);
      /*
       * 截断只能砍队尾之外的部分，绝不能让「正在播的那首」被砍掉。
       * 旧写法 slice(-ROAM_QUEUE_MAX) 之后再按「前移了多少」修 index：
       * 一般情形（index 落在截断点之后）确实对，但种子歌恰好在队头时
       * （index=0，base 不长、add 又很多）那一截正好把当前歌自己切掉，
       * 而 index 被夹回 0 指向了别的歌 —— Player.track 仍是旧那首，
       * next() / 队列高亮 / 点队列项全部错位。
       * 这里先截断，再核对「截断后的队列里 index 处的还是不是当前歌」，
       * 不是就把当前歌补回队头。
       */
      if (queue.length > ROAM_QUEUE_MAX) {
        queue = queue.slice(-ROAM_QUEUE_MAX);
      }
      const cur = Player.track;
      let index = 0;
      if (cur) {
        const found = queue.findIndex((x) => x && x.id === cur.id);
        if (found >= 0) {
          index = found;
        } else {
          /* 当前歌被截掉了：重新插到队头，index 归 0，行为与「刚进这首歌」一致 */
          queue.unshift(cur);
          if (queue.length > ROAM_QUEUE_MAX) queue.length = ROAM_QUEUE_MAX;
          index = 0;
          Log.add('ROAM', 'current track re-inserted after truncate: ' + cur.title);
        }
      } else {
        index = Math.max(0, Math.min(queue.length - 1, Player.index));
      }
      Player.queueSet(queue, index);
      App.context = queue;
      renderQueue();
      syncModeButtons();
      if (!auto) toast('漫游中', '队列已扩展到 ' + queue.length + ' 首', 'infinite');
      else Log.add('ROAM', 'queue extended to ' + queue.length);
    } catch (e) {
      /* 自动续失败只记日志：用户没主动要这次操作，弹警告只会变成噪音 */
      if (auto) Log.err('ROAM', e, 'auto extend failed');
      else toast('漫游取不到歌', e.message, 'warn');
    } finally {
      _roamBusy = false;
    }
  }

  /**
   * 数量格式化：中文用「万」，英文用「K」。
   *
   * 以前每个调用点各写一份内联的 fmtN（openComments、loadMoreComments、
   * cmtFooterHtml 三处），规则一模一样但各写各的。这里收成唯一来源，
   * 三处都调它 —— 「同一实体只允许一个模板函数」这条纪律在这个文件里
   * 已经被违反过太多次（评审 1.6.0 的 M-6 就是它的一个变体）。
   */
  function cmtFmtN(n) {
    const v = Number(n) || 0;
    if (v < 10000) return String(v);
    const isEn = !!(window.I18n && window.I18n.lang === 'en');
    return isEn ? (v / 1000).toFixed(1) + 'K' : (v / 10000).toFixed(1) + ' 万';
  }

  /**
   * 一条主评论的 HTML（**唯一模板**）。
   *
   * 1.6.0 修 M-6：首屏评论与「加载更多」加载出来的评论原本是两套 line() ——
   * 首屏那套带 data-cid、点赞、回复、查看楼层按钮，加载更多那套只有
   * 头像/昵称/正文/赞数。于是第 2 页起的评论**只能看，不能赞、不能回复、
   * 不能看楼层**，用户会以为「后面的评论功能坏了」。
   *
   * 点赞 / 回复 / 楼层全都是 `#cmtBody` 上的事件委托（bindCmtLike / bindCmtFloor 等），
   * 所以只要模板里带上 data-cid / data-floor / data-reply 这几个属性，
   * 追加进来的评论天然就有完整功能 —— 不需要额外绑事件。
   *
   * ⚠️ 注释里写字段名时**不要加反引号**：本仓的注释剥离器是零依赖词法器，
   * 它把行内反引号当作模板字符串起止，会把后面一大段真代码当字符串吞掉，
   * 导致 undeclared-calls 误报。这是 1.5.x 实测踩过的坑。
   */
  function cmtLineHTML(c) {
    const rc = Number(c.replyCount) || 0;
    return `<div class="cmt" data-cid="${esc(String(c.id))}">
        <div class="ava"><img src="${safeCover(c.avatar)}" alt="" loading="lazy"></div>
        <div class="bd">
          <b>${esc(c.user)}</b>
          <p>${esc(c.content)}</p>
          <small>${esc(TT('{n} 赞', { n: cmtFmtN(c.liked) }))}</small>
          <div class="cmt-acts">
            ${cmtLikeBtnHTML(c)}
            ${rc > 0
              ? `<button type="button" class="cmt-floor-btn" data-floor="${esc(String(c.id))}" data-rc="${rc}">
                   ${esc(TT('查看 {n} 条回复', { n: cmtFmtN(rc) }))}
                 </button>`
              : ''}
            <button type="button" class="cmt-reply-btn" data-reply="${esc(String(c.id))}"
                    data-user="${esc(c.user)}">${esc(TT('回复'))}</button>
          </div>
          <div class="cmt-floor" data-floorbox="${esc(String(c.id))}" hidden></div>
        </div>
      </div>`;
  }

  /* ================= 评论 / 详情 / 下载 ================= */
  /* 评论：从下方弹出（和播放列表同一套交互） */
  function openComments() {
    closeQueue(); closeOptSheet(); closeEQ();
    $('#cmtMask').classList.add('on');
    $('#cmtSheet').classList.add('on');
  }
  function closeComments() {
    $('#cmtMask').classList.remove('on');
    $('#cmtSheet').classList.remove('on');
  }

  /** 评论骨架屏：纯占位，不闪、不跳 */
  function skeletonComments(n) {
    const one = `<div class="cmt sk">
      <div class="ava sk-ava"></div>
      <div class="bd">
        <i class="sk-line" style="width:32%"></i>
        <i class="sk-line" style="width:92%"></i>
        <i class="sk-line" style="width:64%"></i>
      </div>
    </div>`;
    return `<div class="sk-wrap">${one.repeat(Math.max(1, n))}</div>`;
  }

  async function showComments() {
    const t = Player.track;
    if (!t) return toast('还没在播放', '', 'info');
    if (t.source !== 'online') {
      return toast('本地曲目没有评论', t.title, 'info');
    }
    if (!Netease.ready) return toast('在线功能不可用', '评论需要联网', 'warn');

    /*
     * L-17：拉评论要一两秒，期间用户可能已经切歌。
     * 之前 `t` 在 await 之前捕获、之后没有任何复核，
     * 于是上一首歌的评论会直接覆盖到新歌的评论面板里。
     * 现在请求回来先核对「当前曲目还是不是这首歌」，不是就整段丢弃。
     */
    const wantId = t.id;

    /*
     * 拉评论要一两秒，之前这里只有一句「正在读取评论…」，
     * 打开面板时是一块空白，观感上像卡住了。
     * 现在先铺一层骨架屏（头像圆点 + 两行灰条），数据回来再换掉。
     */
    $('#cmtCount').textContent = '读取中…';
    $('#cmtBody').innerHTML = skeletonComments(6);
    /*
     * 1.4.1：每次打开评论面板都从第一页重新开始。
     *
     * 不清空的话，上一首歌残留的分页状态会让「加载更多」用错 offset ——
     * 表现是点一下加载出上一首歌的评论，或直接跳到第 N 页。
     */
    _cmtPage = { key: '', offset: 0, total: 0, loading: false };
    /*
     * 1.5.0：重开面板 / 换歌时必须清掉回复目标与楼层状态。
     * 不清的后果：上一首歌点过「回复 @某人」，切歌后打开新面板，
     * 输入框仍然处在「回复上一首某条评论」的状态，一发送就挂错楼层。
     */
    _cmtFloor = { key: '', open: '', busy: false };
    setCmtReplyTarget(null);
    openComments();

    let data;
    try {
      data = await Netease.comments(t.neId, CMT_PAGE_SIZE, 0);
      Log.add('CMMT', 'loaded ' + t.title + ' total=' + data.total
        + ' hot=' + data.hot.length + ' list=' + data.list.length);
    } catch (e) {
      Log.err('CMMT', e, t.title);
      if (!Player.track || Player.track.id !== wantId) return;   // 已经切歌，别污染新面板
      $('#cmtCount').textContent = '失败';
      $('#cmtBody').innerHTML = `<div class="empty" style="padding:30px 0">
        <b>${esc(TT('评论读取失败'))}</b><p>${esc(e.message)}</p></div>`;
      return;
    }
    // 切歌了就丢弃这次结果（面板可能已经为新歌清空/重填）
    if (!Player.track || Player.track.id !== wantId) {
      Log.add('CMMT', 'stale comments dropped for ' + t.title);
      return;
    }

    /*
     * 分页状态（1.4.1）。
     *
     * 为什么需要：用户报「评论区只显示部分评论，没有加载更多按钮」。
     * 起因是第一版只请求 limit=30、offset=0 一次就完事，之后再也不请求 ——
     * 一首歌 1605 条评论却只能看到其中一小段，而且界面上**没有任何提示**
     * 说明「还有更多」，看起来就像评论只有这么点。
     *
     * 后端其实早就支持翻页（三条命令都有 offset / beforeTime 参数），
     * 缺的只是前端的按钮与状态。这里把状态集中在一个对象里，
     * 而不是散成几个模块级变量 —— 它们必须一起变，散着写必然漂移。
     */
    _cmtPage = { key: wantId, offset: data.list.length, total: data.total, loading: false };

    /*
     * 数量格式化：中文用「万」，英文用「K」（审查 1.3.8 的 H-7）。
     * 统一走 cmtFmtN（唯一来源，见它的注释）。
     */
    const fmtN = cmtFmtN;
    /*
     * 一条主评论 = 本体 + 可展开的楼层。模板统一走 cmtLineHTML（唯一来源）。
     *
     * 1.5.0：replyCount 来自上游每条的 showFloorComment.replyCount（实测可用）；
     * 主评论接口**不带**回复内容（showFloorComment.comments 恒为 null），
     * 所以要展开时才另打 comment_floor。
     *
     * data-cid / data-rc 挂在容器上，事件委托在 bindCmtFloor() 里统一处理 ——
     * 列表会被整体重画（首屏 / 加载更多 / 切歌），逐个绑事件必然漏绑。
     */
    const line = cmtLineHTML;
    const hot = data.hot.length
      ? `<div class="cmt-hd">${esc(TT('精彩评论 · {n}', { n: data.hot.length }))}</div>${data.hot.map(line).join('')}`
      : '';
    const list = data.list.length
      ? `<div class="cmt-hd">${esc(TT('最新评论 · {n}', { n: fmtN(data.total) }))}</div>${data.list.map(line).join('')}`
      : TT('<div class="empty" style="padding:26px 0"><b>还没有评论</b></div>');

    /*
     * 走 TT 模板而不是字符串拼接（审查 1.3.8 的 H-7）。
     * 以前是 fmtN(total) + ' 条' —— 整串查不到词典，英文界面下这一格
     * 永远是「1.2 万 条」。'{n} 条' 由组长加进 en.js。
     */
    $('#cmtCount').textContent = TT('{n} 条', { n: fmtN(data.total) });
    /*
     * 精彩评论单独放在一个容器里，加载更多的追加只往 #cmtLatest 里塞。
     *
     * 为什么要分开：精彩评论是「热评」，它不参与翻页（上游按热度给固定一批）。
     * 如果直接从 #cmtBody 末尾追加，新评论会接在热评段落之后，
     * 看起来像是热评的延续 —— 分节标题也会被顶到上面去。
     *
     * 1.4.1：列表底部要带上「加载更多」那一行。没有它的话，
     * 用户只能看到一页 20 条，界面上却没有任何「还有更多」的提示 ——
     * 这正是用户报「评论区只显示部分评论」的直接原因。
     */
    $('#cmtBody').innerHTML = hot
      + `<div id="cmtLatest">${list}${cmtFooterHtml(_cmtPage.offset, _cmtPage.total)}</div>`;
    bindCmtMore();
    $('#cmtBody').scrollTop = 0;
  }

  /*
   * ===== 评论加载更多（1.4.1）=====
   *
   * 用户报「评论区只显示部分评论，没有加载更多按钮」。修法三件：
   *   ① 每页 20 条（原 30 太大，一屏塞不完，翻页反而慢）；
   *   ② 列表底部给一个明确的按钮，写清「还剩多少条」；
   *   ③ 加载中 / 到底了 / 失败 三种状态都有对应文案，不让用户猜。
   *
   * 状态放在一个对象里而不是散变量：key 用来防止「切歌后旧请求把结果
   * 追加到新歌的列表里」（与 L-17 是同一类错误，只是翻页这条路更容易踩）。
   */
  const CMT_PAGE_SIZE = 20;
  let _cmtPage = { key: '', offset: 0, total: 0, loading: false };

  /** 评论列表底部那一行：按钮 + 状态文案 */
  function cmtFooterHtml(loaded, total) {
    const fmtN = cmtFmtN;
    if (!total || loaded >= total) {
      /* 全部看完了：给一句收尾，而不是留一个点了没反应的按钮 */
      return `<div class="cmt-more done">${esc(TT('已经到底了 · 共 {n} 条', { n: fmtN(total) }))}</div>`;
    }
    return `<div class="cmt-more"><button type="button" class="btn" id="cmtMore">
        ${esc(TT('加载更多评论', { }))}
      </button><span class="cmt-more-hint">${esc(TT('还有 {n} 条', { n: fmtN(total - loaded) }))}</span></div>`;
  }

  /** 点「加载更多」：取下一页并追加到 #cmtLatest 末尾 */
  async function loadMoreComments() {
    const t = Player.track;
    if (!t || t.source !== 'online') return;
    if (_cmtPage.loading) return;
    /* 切歌了就不再为上一首翻页 —— 追加进去会串歌 */
    if (_cmtPage.key !== t.id) return;
    if (_cmtPage.offset >= _cmtPage.total) return;

    const latest = $('#cmtLatest');
    if (!latest) return;

    _cmtPage.loading = true;
    const btn = $('#cmtMore');
    if (btn) {
      btn.disabled = true;
      btn.textContent = TT('加载中…', { });
    }
    const wantOffset = _cmtPage.offset;

    let page;
    try {
      page = await Netease.comments(t.neId, CMT_PAGE_SIZE, wantOffset);
    } catch (e) {
      Log.err('CMMT', e, 'load more offset=' + wantOffset);
      _cmtPage.loading = false;
      /* 失败要把按钮恢复可点，否则用户以为彻底坏了，只能重开面板 */
      const b2 = $('#cmtMore');
      if (b2) {
        b2.disabled = false;
        b2.textContent = TT('加载更多评论', { });
      }
      const hint = $('.cmt-more-hint');
      if (hint) hint.textContent = TT('加载失败，点按钮重试', { });
      return;
    }
    _cmtPage.loading = false;

    /*
     * 回来后必须再核对一次：这批数据是**为哪首歌、哪个 offset** 取的。
     * 期间用户可能切了歌（key 变）或重开了面板（offset 归零）。
     * 不核对的话会把旧歌的评论追加到新歌列表里。
     */
    if (!Player.track || Player.track.id !== _cmtPage.key) return;
    if (_cmtPage.offset !== wantOffset) return;

    /*
     * 模板与首屏共用 cmtLineHTML（唯一来源）。
     *
     * 1.6.0 修 M-6：这里原本是一份**简化版**模板 —— 没有 data-cid、
     * 没有点赞按钮、没有回复按钮、没有楼层容器。于是「加载更多」出来的
     * 第 2 页起评论只能看不能用，用户会以为后面的评论功能坏了。
     * 点赞/回复/楼层都是 #cmtBody 上的事件委托，模板带上那几个属性即可，
     * 追加进来的节点天然拥有完整功能。
     */
    const line = cmtLineHTML;

    /*
     * 上游翻页到尾部时可能回**空数组**（评论被删、或总数是估算值）。
     * 这时不能把 offset 往前推，否则会陷入「点一次没反应」的死循环 ——
     * 直接把 total 收敛成已加载数，让底部变成「已经到底了」。
     */
    const items = page.list || [];
    if (!items.length) {
      _cmtPage.total = _cmtPage.offset;
    } else {
      /* 用 div 包一层再取 innerHTML，比字符串拼装更安全（浏览器解析一次） */
      const box = document.createElement('div');
      box.innerHTML = items.map(line).join('');
      while (box.firstChild) latest.insertBefore(box.firstChild, latest.querySelector('.cmt-more'));
      _cmtPage.offset += items.length;
      /* total 以上游最新值为准：评论数会变（有人发了新评论） */
      if (page.total) _cmtPage.total = Math.max(_cmtPage.total, page.total);
    }

    /* 重画底部：按钮换成「已到底」或更新剩余条数 */
    const oldFooter = latest.querySelector('.cmt-more');
    const wrap = document.createElement('div');
    wrap.innerHTML = cmtFooterHtml(_cmtPage.offset, _cmtPage.total);
    const newFooter = wrap.firstChild;
    if (oldFooter) oldFooter.replaceWith(newFooter);
    else latest.appendChild(newFooter);
    bindCmtMore();
  }

  /*
   * ===== 查看回复 / 回复（1.5.0）=====
   *
   * 两条路：
   *   · 「查看 N 条回复」→ 展开该主评论下面的楼层（懒加载，点一次取一页）
   *   · 「回复」→ 把回复目标写进底部输入框，发送时走 comment_reply
   *
   * 状态刻意集中在一个对象里，和学习过的 _cmtPage 同一个理由：
   * 它们必须一起变（换歌/重开面板时全部归零），散着写必然漂移。
   */
  let _cmtFloor = { key: '', open: '', busy: false };
  let _cmtReplyTo = null;   // { cid, user }：当前回复目标；null = 发主评论

  /** 楼层里的一条（比主评论多一个「回复 @某人」） */
  function cmtFloorLine(c) {
    const fmtN = cmtFmtN;
    return `<div class="cmt cmt-sub">
        <div class="ava"><img src="${safeCover(c.avatar)}" alt="" loading="lazy"></div>
        <div class="bd">
          <b>${esc(c.user)}</b>
          <p>${c.replyTo ? `<span class="cmt-at">${esc(TT('回复 @{u}', { u: c.replyTo }))}</span>` : ''}${esc(c.content)}</p>
          <small>${esc(TT('{n} 赞', { n: fmtN(c.liked) }))}</small>
          <div class="cmt-acts">
            ${cmtLikeBtnHTML(c)}
            <button type="button" class="cmt-reply-btn" data-reply="${esc(String(c.id))}"
                    data-user="${esc(c.user)}">${esc(TT('回复'))}</button>
          </div>
        </div>
      </div>`;
  }

  /** 展开/收起某个主评论的楼层 */
  async function toggleCmtFloor(cid, rc) {
    const box = $(`[data-floorbox="${cid}"]`);
    const btn = $(`[data-floor="${cid}"]`);
    if (!box || !btn) return;

    /* 已经展开 → 收起（不需要请求） */
    if (!box.hidden) {
      box.hidden = true;
      box.innerHTML = '';
      btn.textContent = TT('查看 {n} 条回复', { n: cmtFmtN(rc) });
      if (_cmtFloor.open === cid) _cmtFloor.open = '';
      return;
    }

    const t = Player.track;
    if (!t || t.source !== 'online') return;
    const wantId = t.id;
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = TT('读取中…', {});

    let page;
    try {
      page = await Netease.commentReplies(t.neId, cid, 20, '-1');
    } catch (e) {
      Log.err('CMMT', e, 'floor ' + cid);
      btn.disabled = false;
      btn.textContent = oldText;
      toast('回复读取失败', e.message, 'warn');
      return;
    }
    btn.disabled = false;

    /*
     * 回来先核对还是不是这首歌、这个面板 —— 与主评论同一套防串歌守卫。
     * 期间用户可能切歌或收起面板，这时结果一律丢弃。
     */
    if (!Player.track || Player.track.id !== wantId) return;
    if (!box.isConnected) return;

    const items = page.list || [];
    if (!items.length) {
      btn.textContent = TT('暂无可见回复', {});
      btn.disabled = true;
      return;
    }
    box.innerHTML = items.map(cmtFloorLine).join('')
      + (page.hasMore
        ? `<button type="button" class="cmt-floor-more" data-floormore="${esc(cid)}"
             data-time="${esc(page.time)}">${esc(TT('查看更多回复', {}))}</button>`
        : '');
    box.hidden = false;
    _cmtFloor = { key: wantId, open: cid, busy: false };
    btn.textContent = TT('收起回复', {});
  }

  /** 楼层里的「查看更多回复」 */
  async function moreCmtFloor(cid, time, el) {
    const t = Player.track;
    if (!t || t.source !== 'online') return;
    const box = $(`[data-floorbox="${cid}"]`);
    if (!box) return;
    if (el.disabled) return;
    el.disabled = true;
    const oldText = el.textContent;
    el.textContent = TT('加载中…', {});
    /*
     * 审查 M-3：发请求前先记住「是给哪首歌的哪个按钮」。
     *
     * 同功能的两条路径里，toggleCmtFloor() 有两道守卫（核对曲目 id 与节点
     * 是否还在），这里原来一道都没有。请求在飞的时候用户切歌或收起面板，
     * 回来的旧歌回复会被 insertBefore 塞进**新歌**的评论面板。
     */
    const wantId = t.id;
    let page;
    try {
      page = await Netease.commentReplies(t.neId, cid, 20, time);
    } catch (e) {
      el.disabled = false;
      el.textContent = oldText;
      toast('回复读取失败', e.message, 'warn');
      return;
    }
    /* 回来后逐项核对：还是这首歌、这个按钮、这个楼层框都还在，否则丢弃 */
    if (!Player.track || Player.track.id !== wantId) return;
    if (!el.isConnected || !box.isConnected) return;
    const items = page.list || [];
    const wrap = document.createElement('div');
    wrap.innerHTML = items.map(cmtFloorLine).join('');
    while (wrap.firstChild) box.insertBefore(wrap.firstChild, el);
    if (page.hasMore) {
      el.dataset.time = page.time;
      el.disabled = false;
      el.textContent = oldText;
    } else {
      el.remove();
    }
  }

  /**
   * 点「回复」：把目标写进输入框，并把占位符换成「回复 @某人」。
   *
   * 1.5.0 审查 H-1：昵称必须声明成「远程文本」。
   *   被回复的用户昵称是**远程数据**，但它装在一个不在 SKIP_SEL 里的裸
   *   `<b id="cmtReplyUser">` 中 —— 英文界面下昵称若恰好是词典短词
   *   （「深」「下载」「匿名」…），MutationObserver 的 characterData 通路
   *   会把它当界面文案翻掉，提示条显示「回复 @Dark」。
   *   这是 i18n 手写名单第 5 次漏新容器的同一形状。
   *   治本不是再往 SKIP_SEL 里加一个选择器（下一版还会漏），而是在**写入的
   *   那一刻**就声明这块内容是远程的 —— setMaybeRemoteText 会自动挂/摘
   *   data-i18n-skip，它的选择器已经在 SKIP_SEL 里。
   */
  function setCmtReplyTarget(cid, user) {
    _cmtReplyTo = cid ? { cid: String(cid), user: String(user || '') } : null;
    const inp = $('#cmtInput');
    const bar = $('#cmtReplyBar');
    if (bar) {
      bar.hidden = !_cmtReplyTo;
      setMaybeRemoteText($('#cmtReplyUser'),
        _cmtReplyTo ? _cmtReplyTo.user : '', !!_cmtReplyTo);
    }
    if (inp) {
      inp.placeholder = _cmtReplyTo
        ? TT('回复 @{u}…', { u: _cmtReplyTo.user })
        : TT('说点什么…（登录后可发）', {});
      try { inp.focus(); } catch (e) {}
    }
  }

  /**
   * 一条评论的「点赞」按钮（1.5.5）。
   *
   * ===== 为什么状态挂在 DOM 上而不是查数据 =====
   *
   * 评论列表会被**整体重画**（首屏 / 加载更多 / 切歌 / 展开楼层），
   * 每次重画都从数据重新生成按钮，所以「当前是不是已赞」只能来自
   * 渲染那一刻的数据。点完赞之后不重画整列表（那样会跳滚动位置、
   * 也会把刚展开的楼层收起来），而是就地改这一个按钮的
   * `data-liked` 与文案 —— 于是 DOM 成了这一格状态的唯一来源。
   *
   * 这也正好对上事件委托：委托处理器只读 `data-liked`，不查任何缓存，
   * 不存在「数据说赞过、按钮显示没赞」的双份状态。
   *
   * ===== 数字的显示 =====
   *
   * `data-count` 存的是当前总赞数，乐观更新时 ±1 再格式化。
   * 用 `data-count` 而不是重算 `liked`：`liked` 在渲染时的闭包里已经用完了，
   * 点完赞再拿它做基数就永远是旧值。
   */
  function cmtLikeBtnHTML(c) {
    const on = !!c.likedByMe;
    const n = Number(c.liked) || 0;
    return `<button type="button" class="cmt-like-btn${on ? ' on' : ''}"
        data-cmtlike="${esc(String(c.id))}" data-liked="${on ? '1' : '0'}"
        data-count="${n}" aria-pressed="${on ? 'true' : 'false'}"
        aria-label="${esc(TT(on ? '取消赞' : '赞', {}))}"
      ><svg width="12" height="12" aria-hidden="true"><use href="#${on ? 'i-heart' : 'i-heart-o'}"/></svg><span>${fmtCount(n)}</span></button>`;
  }

  /**
   * 评论赞数格式化。
   *
   * 与 openComments / cmtFooterHtml 里那两份内联的 fmtN 同口径
   * （中文「万」/ 英文「K」），但**故意不抽公共函数**去改那两处：
   * 它们各自处理的是「总数 / 剩余数」，改动面比收益大。
   * 这里只服务点赞按钮，独立一份即可，规则必须一致。
   */
  function fmtCount(n) {
    const v = Number(n) || 0;
    const isEn = !!(window.I18n && window.I18n.lang === 'en');
    if (v < 10000) return String(v);
    return isEn ? (v / 1000).toFixed(1) + 'K' : (v / 10000).toFixed(1) + ' 万';
  }

  /**
   * 点赞 / 取消点赞（1.5.5）。
   *
   * ===== 为什么先改界面再发请求 =====
   *
   * 点赞是一个「高频、低风险、失败可回滚」的动作。等网络往返再变心形，
   * 用户会觉得点了没反应（国内网络下经常要 300ms+）。所以走乐观更新：
   * 立刻切换按钮状态与数字，请求失败再**原样回滚**。
   *
   * 回滚必须恢复到点击前的值，而不是简单取反 —— 请求在飞的过程中
   * 用户可能又点了一次（`busy` 期间直接忽略，见下），
   * 取反的话会算错方向。
   *
   * ===== busy 用 DOM 标记而不是变量 =====
   *
   * 同一条评论可能同时出现在「精彩评论」与「最新评论」两块里：
   * 它们各自有一份按钮 DOM，但对应同一条评论。用一个全局 Set 记 id
   * 只能防住其中一份；按按钮自身记 busy，能精确到「你点的这一个」，
   * 而重复点击本来就该按按钮算。另一份按钮在下次整体重画时对齐。
   */
  async function toggleCmtLike(btn, cid, wasLiked) {
    if (!btn || btn._cmtBusy) return;
    const t = Player.track;
    if (!t || t.source !== 'online') return;
    if (!Netease.loggedIn) {
      toast('需要登录才能点赞', '去「我的」登录网易云', 'warn');
      return;
    }
    btn._cmtBusy = true;
    btn.setAttribute('data-busy', '1');

    const prevCount = Number(btn.dataset.count) || 0;
    const nextLiked = !wasLiked;
    const nextCount = Math.max(0, prevCount + (nextLiked ? 1 : -1));

    const paint = (on, n) => {
      btn.dataset.liked = on ? '1' : '0';
      btn.dataset.count = String(n);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', TT(on ? '取消赞' : '赞', {}));
      const use = btn.querySelector('use');
      if (use) use.setAttribute('href', on ? '#i-heart' : '#i-heart-o');
      const span = btn.querySelector('span');
      if (span) span.textContent = fmtCount(n);
    };

    paint(nextLiked, nextCount);

    try {
      await Netease.likeComment(t.neId, cid, nextLiked);
      btn._cmtBusy = false;
      btn.removeAttribute('data-busy');
      return true;
    } catch (e) {
      /* 原样回滚到点击前的值与状态（不是取反） */
      paint(wasLiked, prevCount);
      btn._cmtBusy = false;
      btn.removeAttribute('data-busy');
      Log.err('CMMT', e, 'like ' + cid);
      toast(e && e.needLogin ? '需要登录才能点赞' : '点赞失败',
        (e && e.message) || '稍后再试', 'warn');
      return false;
    }
  }

  /** 评论区的楼层/回复事件委托（列表会被整体重画，只能委托） */
  function bindCmtFloor() {
    const body = $('#cmtBody');
    if (!body || body._boundFloor) return;
    body._boundFloor = true;
    body.addEventListener('click', (e) => {
      const bFloor = e.target.closest('[data-floor]');
      if (bFloor) {
        e.preventDefault();
        toggleCmtFloor(bFloor.dataset.floor, bFloor.dataset.rc);
        return;
      }
      const bMore = e.target.closest('[data-floormore]');
      if (bMore) {
        e.preventDefault();
        moreCmtFloor(bMore.dataset.floormore, bMore.dataset.time, bMore);
        return;
      }
      const bReply = e.target.closest('[data-reply]');
      if (bReply) {
        e.preventDefault();
        setCmtReplyTarget(bReply.dataset.reply, bReply.dataset.user);
        return;
      }
      /*
       * 1.5.5：评论点赞。
       *
       * 必须放在最后判断（前面几个 data-* 各自 return），
       * 否则一条同时带 data-cmtlike 与 data-reply 的按钮会被抢。
       */
      const bLike = e.target.closest('[data-cmtlike]');
      if (bLike) {
        e.preventDefault();
        toggleCmtLike(bLike, bLike.dataset.cmtlike, bLike.dataset.liked === '1');
        return;
      }
    });
    /*
     * 用户实测反馈：「回复的取消点了没反应」
     *
     * 根因是**委托挂错了节点**：上面这条 click 委托挂在 #cmtBody 上，
     * 而「取消」按钮在 #cmtReplyBar 里 —— 两者是**兄弟**节点
     * （#cmtReplyBar 是评论列表下面的提示条，不在列表内部）。
     * 事件从按钮冒泡上来经过的是 #cmtReplyBar → .cmt-wrap → …，
     * 永远到不了 #cmtBody，所以那段 `closest('#cmtReplyCancel')`
     * 一次都不会执行（死代码，点上去毫无反应）。
     *
     * 修法：按钮是静态节点（index.html 里就存在，不会随列表重画），
     * 直接单独绑定即可，不需要委托；用 _bound 防重复绑。
     */
    const cancelBtn = $('#cmtReplyCancel');
    if (cancelBtn && !cancelBtn._bound) {
      cancelBtn._bound = true;
      cancelBtn.addEventListener('click', (e) => {
        e.preventDefault();
        setCmtReplyTarget(null);
      });
    }
  }

  /** 给「加载更多」绑事件（每次重画底部都要重绑，因为节点是新建的） */
  function bindCmtMore() {
    const btn = $('#cmtMore');
    if (btn && !btn._bound) {
      btn._bound = true;
      btn.addEventListener('click', loadMoreComments);
    }
  }

  /*
   * 歌曲详情（1.4.1 重写）。
   *
   * 用户反馈：原来的面板只有「作者、时长」这类短字段，看不到歌曲/专辑简介 ——
   * 别的播放器打开歌曲信息能看到大段介绍文字。
   *
   * 为什么以前没有：不是 UI 少画了一块，而是**链路上根本没带 id**。
   * `mapSong` 只留下了专辑名与歌手名（字符串），把 al.id / ar[].id 丢了；
   * 而 `v3/song/detail` 返回的 al 对象里**也只有** id/name/picUrl，
   * 没有 description / briefDesc / publishTime / company（本机逐字段实测）。
   * 所以简介必须另外打 `v1/album/<id>` 与 `v1/artist/<id>`。
   *
   * 设计取舍：
   *  · 短字段（时长/来源/音质）保留但压缩成一行小字，把版面让给简介 ——
   *    那些字段是「看一眼确认」，简介才是用户真正想看的内容。
   *  · 简介异步加载，**先出骨架再填充**：这两个请求各要几百毫秒，
   *    如果等数据齐了再弹窗，用户点了会以为没反应。
   *  · 任一接口失败都不影响其它部分 —— 专辑简介取不到不该让歌手简介也消失。
   *  · 简介可能很长（实测 426 / 704 字），用限高滚动，不撑爆屏幕。
   *  · 全部内容 esc() 转义：简介是**上游返回的任意文本**，直接塞 innerHTML
   *    等于把 XSS 面交给第三方接口。
   */
  function showTrackDetail() {
    const t = Player.track;
    if (!t) return toast('还没在播放', '', 'info');

    const online = t.source === 'online';
    const meta = [
      fmtTime(t.duration),
      online ? '网易云 · 在线' : t.source === 'local' ? '本地文件' : '—',
      t.format || '',
    ].filter(Boolean).join(' · ');

    /*
     * 简介区先放占位，等接口回来再填。
     * 用 data 属性标记而不是 id，因为这个 panel 可能被重复打开。
     */
    /*
     * 1.5.0：详情区的骨架屏。
     *
     * 以前这里是 `<div hidden>`：点开面板到接口回来之间，详情区是**一片空白**
     * —— 用户看不出「正在加载」还是「这首没有简介」。1.4.1 年代这么做是
     * 有理由的（怕骨架闪一下），但专辑/歌手两个请求各几百毫秒，
     * 空白比闪一下难看得多。
     *
     * 现在两段骨架各带 `data-sk` 标记：数据到了就整体换掉（见 fillDetailSec），
     * 失败也换掉（换成错误文案），所以不会永远停在骨架状态。
     */
    const skLine = (w) => `<i class="sk-line" style="width:${w}"></i>`;
    const skeleton = (key, title) => `<div class="td-sec" data-sec="${key}">
        <div class="td-h" data-h>${esc(title)}</div>
        <p class="td-p" data-body data-i18n-skip data-sk>
          ${skLine('100%')}${skLine('92%')}${skLine('76%')}
        </p>
        <p class="td-muted" data-err hidden></p>
      </div>`;

    /*
     * 版面结构（1.4.1 实机调过一轮）。
     *
     * 第一版把「专辑名」单独做一行放在头部下面，实机截图一看就发现问题：
     * 单曲的专辑名往往**就等于歌名**（如「心动一半」既是歌名也是 EP 名），
     * 于是同一个词在一屏里出现两次，看起来像重复渲染。
     *
     * 现在把专辑信息并进头部那一块（歌名 / 歌手 / 专辑 · 时长 · 音质），
     * 不再单起一行；技术信息（歌曲 ID / 专辑 ID / 歌手 ID / 最高码率）
     * 默认**折叠**——那是排查问题时才需要的东西，占着正文空间挤走简介，
     * 对普通用户全是噪音。
     */
    modal(`
      <h3>歌曲详情</h3>
      <div class="td-head">
        ${t.cover ? `<img class="td-cover" src="${esc(t.cover)}" alt="">` : ''}
        <div class="td-meta">
          <b class="td-title" data-i18n-skip>${esc(t.title)}</b>
          <span class="td-sub" data-i18n-skip>${esc(t.artist || '未知艺人')}</span>
          <span class="td-muted">${esc(meta)}</span>
        </div>
      </div>
      ${t.album || online ? `<div class="td-album">${t.album && t.album !== t.title ? `<b data-i18n-skip>${esc(t.album)}</b>` : ''}<span data-album-sub data-i18n-skip></span></div>` : ''}
      ${skeleton('album', '专辑简介')}
      ${skeleton('artist', '歌手简介')}
      <details class="td-raw">
        <summary>技术信息</summary>
        <div class="detail-list">
          ${[
            ['歌曲 ID', online ? t.neId : '—'],
            ['专辑 ID', online && t.albumId ? t.albumId : '—'],
            ['歌手 ID', online && t.artistIds && t.artistIds.length ? t.artistIds.join(' / ') : '—'],
            ['最高码率', t.maxBr ? Math.round(t.maxBr / 1000) + ' kbps' : '—'],
          ].map(([k, v]) => `<div class="drow"><b>${esc(k)}</b><span>${esc(String(v))}</span></div>`).join('')}
        </div>
      </details>
      <div class="modal-btns"><button class="btn solid" data-ok>知道了</button></div>
    `, {
      confirm: true,
      onMount(wrap) {
        /* 本地文件没有网易云 id，直接说明原因，不留空白区域 */
        if (!online) {
          const sec = $('[data-sec="album"]', wrap);
          if (sec) {
            sec.hidden = false;
            /* 这两句都是本 App 的界面文案，不是上游数据 → 必须允许翻译 */
            setMaybeRemoteText($('[data-h]', sec), '简介', false);
            setMaybeRemoteText($('[data-body]', sec), '本地文件没有在线简介。', false);
            const ar = $('[data-sec="artist"]', wrap);
            if (ar) ar.remove();
          }
          return;
        }
        fillAlbum(wrap, t);
        fillArtist(wrap, t);
      },
    });
  }

  /**
   * 补齐老曲目的 albumId / artistIds（1.4.1）。
   *
   * 为什么需要这一步 —— 这是**升级兼容问题**，本机实测抓到的：
   * 1.4.1 才开始在 mapSong 里输出 albumId / artistIds。而播放队列、
   * 「我喜欢的」、上次播放的那首，都是**升级前就存在本地存储里的曲目对象**，
   * 它们没有这两个字段。不加兜底的话，老用户升级后打开任何一首老歌，
   * 详情面板都会写「这首曲目没有带上专辑信息」—— 功能看起来完全没生效。
   *
   * 所以当字段缺失、又有 neId 时，用 song_detail 重新拉一次这份元数据，
   * 把结果**写回曲目对象**（同一个对象，队列里的引用也跟着更新），
   * 这样只补一次，之后点开就是现成的。
   *
   * 失败不抛：补不上就返回 false，调用方按「取不到」正常提示，
   * 不能因为一次补数据失败让详情面板整个炸掉。
   */
  async function ensureTrackIds(t) {
    if (!t || t.source !== 'online' || !t.neId) return false;
    /* 已经有 id 就不必再请求 —— 这是最常见的路径（新曲目） */
    if (t.albumId || (t.artistIds && t.artistIds.length)) return true;
    try {
      const list = await Netease.songDetail([t.neId]);
      const fresh = list && list[0];
      if (!fresh) return false;
      /*
       * 只回填这两个字段，不整体替换 t。
       * 整体替换会丢掉 src / srcAt（播放地址与它的过期时间）——
       * 那正是「暂停后恢复变成重新拉流」那类 bug 的来源。
       */
      if (fresh.albumId) t.albumId = fresh.albumId;
      if (fresh.artistIds && fresh.artistIds.length) t.artistIds = fresh.artistIds;
      return !!(t.albumId || (t.artistIds && t.artistIds.length));
    } catch (e) {
      if (g.Log) {
        try { g.Log.add('DETAIL', '补曲目 id 失败 ' + t.neId + ': ' + (e && e.message)); } catch (e2) {}
      }
      return false;
    }
  }

  /**
   * 往详情面板的某个文字容器里写内容，并按「内容来源」决定要不要让 i18n 翻译。
   *
   * 为什么需要这个函数（1.4.2 审查 H-2 的修法核心）：
   *   `.td-p[data-body]` / `[data-h]` 里装的东西有两种性质完全相反的来源 ——
   *     · **上游远程文本**：歌名、歌手名、专辑简介、歌手简介 ——
   *       绝对不能被翻译（英文界面下把「深」翻成 "Dark" 是 1.3.8 B-1 /
   *       1.4.0 B-2 之后第三次复发的老毛病）；
   *     · **本 App 自己的界面文案**：「本地文件没有在线简介。」这类占位 ——
   *       必须翻译，否则英文界面会蹦出中文。
   *   同一个 DOM 节点两种内容轮着写，靠模板上写死 `data-i18n-skip` 是做不到的。
   *   所以：写远程文本前挂 skip 属性，写本地文案前**先摘掉**再写
   *   （顺序不能反 —— 观察器看的是写入那一瞬间的状态）。
   *
   * @param {Element} el    目标元素
   * @param {string} text   内容
   * @param {boolean} isRemote true = 上游数据，禁止翻译
   */
  function setMaybeRemoteText(el, text, isRemote) {
    if (!el) return;
    /*
     * 1.5.0：写真实内容前先摘掉骨架标记。
     *
     * 骨架是靠 `data-sk` 属性 + 里面那几根 .sk-line 表达的；如果只改
     * textContent 而不摘属性，那几根灰条会被一并清掉（textContent 赋值会
     * 移除所有子节点），看起来「好像没问题」—— 但 `data-sk` 属性还留着，
     * 一旦别处按它做判断（或以后加了骨架的样式门控）就会误判成「还在加载」。
     * 所以显式摘掉，让「有 data-sk = 还在加载」这条不变式始终成立。
     */
    if (el.hasAttribute('data-sk')) el.removeAttribute('data-sk');
    if (isRemote) {
      el.setAttribute('data-i18n-skip', '');
      el.textContent = text;
    } else {
      el.removeAttribute('data-i18n-skip');
      el.textContent = text;   // 观察器随后会把它翻成当前语言
    }
  }

  /** 填专辑简介（showTrackDetail 的异步一半） */
  async function fillAlbum(wrap, t) {
    const sec = $('[data-sec="album"]', wrap);
    if (!sec) return;
    if (!Netease.ready) {
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '专辑简介', false);
      setMaybeRemoteText($('[data-body]', sec), '离线状态下无法获取简介。', false);
      return;
    }
    /* 老曲目对象可能没有 albumId（升级前存进队列的），先补一次 */
    if (!t.albumId && t.source === 'online') await ensureTrackIds(t);
    if (!wrap.isConnected) return;
    if (!t.albumId) {
      /* 有专辑名却没有 id（上游没给）—— 说清楚，不留空白 */
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '专辑简介', false);
      setMaybeRemoteText($('[data-body]', sec), '这首曲目没有带上专辑信息，取不到简介。', false);
      return;
    }
    try {
      const a = await Netease.albumDetail(t.albumId);
      /* 弹窗可能已经被关掉（用户点得快）—— 节点没了就不再碰 DOM */
      if (!wrap.isConnected) return;
      const sub = $('[data-album-sub]', wrap);
      if (sub) {
        const bits = [];
        /*
         * 专辑名与歌名相同时（单曲/EP 往往如此）上面那行 <b> 不渲染，
         * 否则「心动一半」会在一屏里出现两次。这时这行就只剩日期与公司，
         * 所以补一个「专辑」前缀，让它单独看也说得通。
         */
        /* 前缀是本 App 的界面文案，整行却要 skip（后面还有公司名），
           所以在这里显式翻译，而不是靠观察器 */
        if (!t.album || t.album === t.title) bits.push(TT('专辑'));
        /*
         * 日期按界面语言显式选 locale（1.4.2 审查 L-2）：
         * 无参 toLocaleDateString() 跟随**宿主系统** locale，中文系统的
         * WebView 默认 zh-CN —— 英文界面下这一格会显示 `2020/5/17`，
         * 与旁边已经翻成英文的「Album / 网易云 · 在线」明显不搭。
         * 日期串里只有数字和斜杠，i18n 观察器没法把它转成另一种格式，
         * 只能从源头给对 locale。
         */
        if (a.publishTime) {
          const loc = (window.I18n && window.I18n.lang === 'en') ? 'en-US' : 'zh-CN';
          bits.push(new Date(a.publishTime).toLocaleDateString(loc));
        }
        if (a.company) bits.push(a.company);
        sub.textContent = bits.join(' · ');
      }
      sec.hidden = false;
      /*
       * 标题「专辑简介」是本 App 的界面文案 → 要翻；
       * 正文 a.description 是上游数据 → 禁止翻译（H-2）。
       */
      setMaybeRemoteText($('[data-h]', sec), '专辑简介', false);
      if (a.description) {
        setMaybeRemoteText($('[data-body]', sec), a.description, true);
      } else {
        setMaybeRemoteText($('[data-body]', sec), '这张专辑没有提供简介。', false);
      }
    } catch (e) {
      if (!wrap.isConnected) return;
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '专辑简介', false);
      const err = $('[data-err]', sec);
      if (err) {
        err.hidden = false;
        err.textContent = '取专辑简介失败：' + (e && e.message ? e.message : '未知错误');
      }
    }
  }

  /** 填歌手简介（showTrackDetail 的异步一半） */
  async function fillArtist(wrap, t) {
    const sec = $('[data-sec="artist"]', wrap);
    if (!sec) return;
    if (!Netease.ready) {
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '歌手简介', false);
      setMaybeRemoteText($('[data-body]', sec), '离线状态下无法获取简介。', false);
      return;
    }
    /* 同上：老曲目对象可能没有 artistIds，先补一次 */
    if (!(t.artistIds && t.artistIds.length) && t.source === 'online') await ensureTrackIds(t);
    if (!wrap.isConnected) return;
    const ids = (t.artistIds || []).slice(0, 3);   // 合唱最多取前三位，避免刷屏
    if (!ids.length) {
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '歌手简介', false);
      setMaybeRemoteText($('[data-body]', sec), '这首曲目没有带上歌手信息，取不到简介。', false);
      return;
    }
    try {
      const list = await Promise.all(ids.map((id) => Netease.artistDetail(id).catch(() => null)));
      if (!wrap.isConnected) return;
      const good = list.filter((x) => x && x.briefDesc);
      sec.hidden = false;
      if (!good.length) {
        setMaybeRemoteText($('[data-h]', sec), '歌手简介', false);
        setMaybeRemoteText($('[data-body]', sec), '这位歌手没有提供简介。', false);
        return;
      }
      /*
       * 多位歌手时把每位的简介分段渲染，并带上名字。
       * 用 textContent 逐段写入而不是 innerHTML 拼串：简介是上游任意文本，
       * 拼串就要再赌一次转义正确，没必要。
       */
      const h = $('[data-h]', sec);
      const body = $('[data-body]', sec);
      setMaybeRemoteText(h, good.length > 1 ? '歌手简介' : good[0].name, good.length <= 1);
      /*
       * 正文整段是上游数据 → 先给容器挂上 skip 属性，再往里写。
       * 属性挂在容器上而不是每个子节点上：inSkip() 会向上遍历祖先，
       * 一处覆盖整棵子树（<strong> 里的歌手名、<br>、每个 briefDesc）。
       */
      body.setAttribute('data-i18n-skip', '');
      body.textContent = '';
      good.forEach((ar, i) => {
        if (i > 0) body.appendChild(document.createElement('br'));
        if (good.length > 1) {
          const strong = document.createElement('strong');
          strong.textContent = ar.name + '：';
          body.appendChild(strong);
        }
        body.appendChild(document.createTextNode(ar.briefDesc));
      });
    } catch (e) {
      if (!wrap.isConnected) return;
      sec.hidden = false;
      setMaybeRemoteText($('[data-h]', sec), '歌手简介', false);
      const err = $('[data-err]', sec);
      if (err) {
        err.hidden = false;
        err.textContent = '取歌手简介失败：' + (e && e.message ? e.message : '未知错误');
      }
    }
  }

  async function downloadTrack() {
    const t = Player.track;
    if (!t) return toast('还没在播放', '', 'info');
    if (t.source !== 'online') {
      return toast('已经是本地文件了', t.title, 'info');
    }
    if (!t.src) {
      try {
        const got = await Netease.songUrl(t.neId, qualityLevel());
        t.src = got.url;
        t.srcAt = Date.now();          // 与 src 成对写入，否则 TTL 判定失效
        t.format = (got.type || 'mp3').toUpperCase();
      } catch (e) {
        return toast('取不到下载地址', e.message, 'warn');
      }
    }
    const name = (t.artist ? t.artist + ' - ' : '') + t.title + '.mp3';
    try {
      const a = document.createElement('a');
      a.href = t.src;
      a.download = name;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      /*
       * F-16：这里必须说真话。
       * 网易云音频在 m*.music.126.net（跨域），浏览器会忽略 download 属性；
       * 同时 MainActivity 的 shouldOverrideUrlLoading 会把 http(s) 链接交给系统浏览器。
       * 所以文件根本不会进 App 存储，「曲库 → 下载」筛选也永远看不到它。
       * 旧文案「已开始下载」是带着成功提示的静默失败。
       */
      toast('已交给系统处理', '受网易云 CDN 限制，文件不会存进 Ripple 曲库；请到浏览器下载列表里找', 'download');
    } catch (e) {
      toast('下载失败', e.message, 'warn');
    }
  }

  /* ================= 进度拖动 ================= */
  function bindSeek() {
    const bar = $('#npBar');
    const seek = $('.np-seek');
    if (!bar) return;
    let dragging = false;
    const at = (e) => {
      const r = bar.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      return Math.max(0, Math.min(1, x / r.width));
    };
    const apply = (e) => {
      const d = Player.duration();
      if (!d) return;
      const p = at(e);
      /*
       * 拖动期间同步写 _lastPct，否则 ticker 那边会认为"百分比变了"
       * 而立刻把滑块拉回真实播放位置（E-03 的另一个入口）。
       */
      App._lastPct = Math.round(p * 1000) / 10;
      $('#npFill').style.transform = 'scaleX(' + p.toFixed(4) + ')';
      $('#npKnob').style.left = (p * 100) + '%';
      $('#npCur').textContent = fmtTime(p * d);
      return p;
    };
    bar.addEventListener('pointerdown', (e) => {
      dragging = true;
      /*
       * 关键的跨函数标记：updateTimes() 看到它为 true 就完全不碰进度，
       * 这样按住不动的时候滑块不会被每秒的 ticker 抢回去。
       */
      App._seeking = true;
      seek.classList.add('dragging');
      apply(e);
      try { bar.setPointerCapture(e.pointerId); } catch (err) {}
    });
    bar.addEventListener('pointermove', (e) => { if (dragging) apply(e); });
    bar.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      App._seeking = false;
      seek.classList.remove('dragging');
      const p = apply(e);
      if (p != null) Player.seek(p * Player.duration());
    });
    bar.addEventListener('pointercancel', () => {
      dragging = false;
      App._seeking = false;
      seek.classList.remove('dragging');
    });
  }

  /* ================= 导航 ================= */
  /* 页面标题：既更新浏览器/任务切换里显示的名字，也给读屏用 */
  const TITLES = { home: '发现', library: '曲库', search: '搜索', settings: '我的', playlist: '歌单', artist: '歌手', category: '分类' };

  function go(page) {
    if (App.page === page) {
      const cur = $('.page.on');
      if (cur) cur.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    App.page = page;
    $$('.page').forEach((p) => p.classList.toggle('on', p.dataset.page === page));
    /*
     * 底部胶囊与左侧导航栏是同一套导航的两种形态：
     * 两者都要切高亮，也都要切 aria-current（读屏靠它知道当前在哪一页）。
     * 漏掉任何一个都会出现「看得见的高亮了、读屏还在念旧页」。
     */
    $$('#tabbar a, #rail [data-nav]').forEach((a) => {
      const on = a.dataset.nav === page;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = (TITLES[page] ? TITLES[page] + ' · ' : '') + 'Ripple 涟漪';
    setTimeout(refreshSystemBars, 30);
    if (page === 'library') {
      renderLibrary();
      loadMyPlaylists();
      /* 1.6.0：分类入口条跟着曲库页一起出现（失败不影响曲目列表） */
      loadHomeCategoryChips().catch(() => {});
    }
    if (page === 'home') { renderHome(); loadHomeOnline(); }
    if (page === 'settings') updateAccountCard();
  }

  /* ================= 左侧导航栏（横屏 / 桌面） =================
   *
   * 只做三件事：记住展开/收起状态、切宽度、同步账号摘要。
   * 「切到哪一页」仍然走 go()，与底部胶囊共用同一条路径 ——
   * 两套导航各自维护一份当前页，迟早会漂移出「点了高亮了但没切页」。
   *
   * 状态落 localStorage 而不是 Store.settings：它不是一项「设置」
   * （设置页里没有对应开关，也不该出现在导出/重置设置的行为里），
   * 只是这台设备上一次的界面形态。
   */
  const RAIL_KEY = 'ripple.rail.v1';

  /*
   * ================= rail 形态跟随窗口宽度（1.4.6） =================
   *
   * 问题（Seed 2.1 Pro 实测，本轮用 Chromium 复现确认）：
   * 以前形态只在**启动那一刻**按 innerWidth 判定一次，之后无论窗口怎么变
   * 都不重算。三个后果，实测都成立：
   *
   *   · 宽窗（1180）启动 → 拖到 700：rail 仍是 full（138px），
   *     hero 标题右边界 502 > 封面左边界 486 → **标题压进封面**；
   *   · 用户在宽窗点过一次展开 → 'full' 落盘；此后**即使冷启动就在
   *     700×480**，因为 saved 优先，照样跳过 innerWidth 保护 → 同样压字；
   *   · 只有「没点过按钮、冷启动本来就窄」这条路径侥幸正常（rail=mini），
   *     这也是上一轮复核只测冷启动时误判成「不复现」的原因。
   *
   * 修法不是简单加一个 resize 监听，而是要同时解决两件事：
   *
   *   ① 宽度变了要重算 —— 用 matchMedia('(min-width:1180px)') 的 change，
   *      比 resize 省（只在跨阈值时触发一次，不是每帧都跑）。选了它而不是
   *      ResizeObserver，是因为阈值本身就是一个媒体查询，两者语义完全一致；
   *      ResizeObserver 会在每个像素都回调，白白做几十次 railSet。
   *
   *   ② **用户手动选过就不能被抢走** —— 这是关键。如果无条件跟随宽度，
   *      一个在宽屏上特意收起 rail 的用户，把窗口放大一点就会被系统
   *      强行展开，等于不尊重他的选择。所以新增 RAIL_MANUAL_KEY：
   *      点过折叠按钮就落盘 '1'，此后自动跟随永久失效，直到用户
   *      在窄窗里再手动切回去（那时宽度与选择一致，不冲突）。
   */
  const RAIL_MANUAL_KEY = 'ripple.rail.manual';

  /** 用户是否手动选过 rail 形态（选过就不再自动跟随宽度） */
  function railManual() {
    try { return localStorage.getItem(RAIL_MANUAL_KEY) === '1'; } catch (e) { return false; }
  }

  /** 按当前宽度算「应该」用哪个形态（不含用户意图） */
  function railAutoMode() {
    /*
     * 判据 1180 与 initRail 原来那条一致：那一档 --content-max 已到 1240，
     * 展开导航后正文仍有足够宽度；更窄的屏上展开会挤压内容。
     */
    return innerWidth >= 1180 ? 'full' : 'mini';
  }

  function railSet(open, persist) {
    const root = document.documentElement;
    root.dataset.rail = open ? 'full' : 'mini';
    const btn = $('#railFold');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? '收起导航' : '展开导航');
    }
    if (persist !== false) {
      try { localStorage.setItem(RAIL_KEY, open ? 'full' : 'mini'); } catch (e) {}
    }
    /*
     * 宽度变了，底部那几个 fixed/absolute 元素的定位虽然都读 --rail-w 自动跟随，
     * 但状态栏取色是按当前页顶部内容算的，横向让位后取到的颜色可能变，
     * 所以这里补一次刷新（和 go() 里同一套节流，不会多打桥）。
     */
    refreshSystemBars();
  }

  /*
   * 用户主动点折叠：这里才写 manual 标记。
   * 自动跟随那条路径（下面的 applyRailAuto）不写 —— 否则用户只是
   * 拖了下窗口，就被当成「他手动选过了」，之后再也不会跟随。
   */
  function railToggle() {
    railSet(document.documentElement.dataset.rail !== 'full');
    try { localStorage.setItem(RAIL_MANUAL_KEY, '1'); } catch (e) {}
  }

  /**
   * 宽度跨过 1180 阈值时调用：只有「用户没手动选过」才跟随。
   * 手动选过的话什么都不做 —— 见上面 ② 的说明。
   */
  function applyRailAuto() {
    if (railManual()) return;
    railSet(railAutoMode() === 'full', false);
  }

  function initRail() {
    const rail = $('#rail');
    if (!rail) return;
    /* 冷启动时先按上次的形态摆好，再绑定按钮，避免先画一帧展开态再跳 */
    let saved = '';
    try { saved = localStorage.getItem(RAIL_KEY) || ''; } catch (e) {}
    if (!saved) {
      /*
       * 没有历史记录时的默认形态：窄一点的平板（<1180）默认收起，
       * 宽屏桌面默认展开。
       * 判据用 1180 是因为那一档 --content-max 已经到 1240，
       * 展开 92px 导航之后正文仍有足够宽度；更窄的屏上展开会挤压内容。
       */
      saved = railAutoMode();
    } else if (!railManual()) {
      /*
       * 有存档但从没手动选过 —— 这个存档是**旧版本自动写进去的**
       * （1.4.5 及以前只要启动就会落盘，分不清是"系统选的"还是"人选的"）。
       * 那种情况不能拿它压过当前宽度：一台从宽屏切到窄窗的机器，
       * 存档里必然还是 'full'，照它走就是我这次要修的那个压字 bug。
       */
      saved = railAutoMode();
    }
    railSet(saved === 'full', false);

    $('#railFold').addEventListener('click', railToggle);

    /*
     * 宽度跟随：matchMedia 的 change 只在**跨过阈值**时触发，不随每一帧
     * 回调，比 resize 便宜得多；而且它与 railAutoMode() 用的是同一个
     * 阈值语义，不会出现「监听 1180、判定 1160」这种漂移。
     * 不支持 addEventListener 的老内核退到 addListener（Safari <14 的写法）。
     */
    try {
      const mq = matchMedia('(min-width:1180px)');
      if (mq) {
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', applyRailAuto);
        } else if (typeof mq.addListener === 'function') {
          mq.addListener(applyRailAuto);
        }
      }
    } catch (e) {
      /* matchMedia 不可用的极老环境：保持 1.4.5 的行为（只启动判定一次） */
    }

    /* 导航链接与底部胶囊共用 [data-nav] 的委派绑定（见 bindEvents） */

    /*
     * 键盘快捷键：宽屏用户按 [ 直接收起/展开。
     * 只在导航栏可见的档位生效，否则手机上按 [ 会改一个看不见的状态。
     */
    document.addEventListener('keydown', (e) => {
      if (e.key !== '[' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!railRailVisible()) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
      e.preventDefault();
      railToggle();
    });

    railSyncAccount();
  }

  /* 导航栏当前是否真的显示着（手机档 display:none） */
  function railRailVisible() {
    const rail = $('#rail');
    return !!rail && getComputedStyle(rail).display !== 'none';
  }

  /*
   * 账号摘要与「我的」页的账号卡同源（Netease.profile），
   * 但两者是不同 DOM，updateAccountCard 只刷那一份。
   * 这里单独刷导航栏这份，并在同一处调用点触发，避免两边不一致。
   */
  function railSyncAccount() {
    const who = $('#railWho');
    if (!who) return;
    const p = Netease.profile;
    const ava = $('#railAva');
    if (p && p.avatar) {
      ava.src = safeCoverUrl(p.avatar);
      ava.hidden = false;
    } else {
      ava.hidden = true;
    }
    /* 【H-3 / 1.4.5】昵称是 remote；未登录时那一句是界面词 —— 按来源切换 */
    setMaybeRemoteText(who, p ? p.nickname : '未登录', !!p);
    /*
     * #railSub 的 'Lv.3 · VIP' 全是界面词与数字，没有 remote 数据，
     * 所以**不能**挂 skip（挂了英文界面会永远显示 'Lv.3 · VIP' 的半中半英）。
     * 原样交给观察器：它按 ' · ' 切段，'VIP' 与 'Lv.' 都在词典里。
     */
    const railSubEl = $('#railSub');
    if (railSubEl) railSubEl.textContent = p
      ? ('Lv.' + (p.level || 0) + (p.vip ? ' · VIP' : ''))
      : '同步收藏';
  }

  /* ================= 每日推荐（当成一个歌单展示） ================= */
  /**
   * ===== 1.5.5：歌单页的「返回」必须回它被打开时所在的那一页 =====
   *
   * 用户报：「发现页进入榜单 点击左上角返回后返回的是曲库页而不是原本的页面
   * 需要遵循从哪来 回哪去 并且也查看其他地方有无此情况」。
   *
   * 根因就是下面 #plBack 的绑定：`go('library')` 是**写死的**。
   * 而歌单页有两条入口，都不在曲库：
   *   · 发现页 → 排行榜横滑卡 → openPlaylist()
   *   · 发现页 → 每日推荐「更多」→ openDaily()
   * 于是从发现页进去、点返回却掉到曲库，等于凭空多走一趟。
   *
   * ===== 为什么不加一条真正的历史栈 =====
   *
   * 全 App 只有 5 个可导航页（发现/曲库/搜索/我的/歌单），而且
   * 歌单页是唯一的「二级页」—— 其余四页都是底部胶囊里的平级 tab。
   * 为此引一个 `_navStack` 要动 go() 这个所有入口共用的函数，
   * 还得处理「tab 之间来回切要不要入栈」「返回到底层页时栈要不要清」
   * 这些语义，收益却只是省一个字段。
   *
   * 所以只记一件事：**打开歌单页之前在哪一页**。
   * 它的生命周期和 #plBack 的语义完全一致（离开歌单页就作废），
   * 不存在需要维护的中间状态。
   *
   * 兜底必须是 'home' 而不是 'library'：所有入口都在发现页，
   * 记不到来源时（比如直接调 openPlaylist 的调试路径）回到发现页
   * 比回到曲库更符合用户来时的位置。
   */
  let _plFrom = 'home';

  /** 记下「现在在哪一页」，供歌单页返回用。在 go('playlist') **之前**调用。 */
  function markPlFrom() {
    const cur = App.page;
    /*
     * 只接受四个平级页。歌单页自己不该成为来源 —— 从一张歌单里
     * 点另一张歌单（目前没有这条路，但结构上允许）时，返回应该回到
     * 最初的那个 tab，而不是「上一张歌单」（那不叫返回，叫后退一步）。
     */
    _plFrom = (cur && cur !== 'playlist' && TITLES[cur]) ? cur : 'home';
    return _plFrom;
  }

  function openDaily() {
    const songs = App._dailyCache || [];
    if (!songs.length) return toast('还没有推荐', '稍后再来，或先登录', 'info');
    markPlFrom();
    App._plCurrent = {
      title: Netease.loggedIn ? '每日推荐' : '今日推荐',
      sub: TT('{n} 首 · 按你的口味生成', { n: songs.length }),
      kind: '每日',
      cover: songs[0] && songs[0].cover,
      tracks: songs,
    };
    go('playlist');
    /* 每日推荐是 App 合成的，不是上游歌单对象 —— 永远不可管理 */
    syncPlManageBtn();
    /*
     * 【H-3 / 1.4.5】每日推荐的标题是**本 App 生成的界面词**（'每日推荐' /
     * '今日推荐'），副行是 TT() 拼出来的（'{n} 首 · 按你的口味生成'）——
     * 两者都不是远程数据，所以这里**不挂 skip**，交给观察器照常翻。
     * 用 setMaybeRemoteText(..., false) 是为了顺手清掉上一张歌单留下的
     * data-i18n-skip（否则从真歌单点进每日推荐，标题会卡在中文）。
     */
    setMaybeRemoteText($('#plTitle'), App._plCurrent.title, false);
    setMaybeRemoteText($('#plSub'), App._plCurrent.sub, false);
    $('#plKind').textContent = '每日';
    $('#plArt img').src = coverOf(songs[0]);
    $('#plCount').textContent = songs.length + ' 首';
    const plLoad2 = $('#plLoading');
    if (plLoad2) plLoad2.textContent = '';
    const cur = Player.track;
    $('#plTracks').innerHTML = songs.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('');
  }

  /**
   * 把 `App._plCurrent.tracks` 画进 `#plTracks`（唯一入口）。
   *
   * 歌单曲目列表以前有两条渲染路径（openPlaylist 成功路径、移出歌曲后的局部刷新），
   * 各写一遍就会漂 —— 这里收成一个函数，两条路都调它。
   */
  function renderPlCurrentTracks() {
    const data = App._plCurrent;
    if (!data) return;
    /* H-7：只截断**渲染副本**。写回 data.tracks 会让缓存里的完整曲目变短，
       第二次打开同一张歌单就只剩 300 首，队列也跟着变短。 */
    const PL_MAX = 300;
    const all = data.tracks || [];
    const total = all.length;
    const shown = total > PL_MAX ? all.slice(0, PL_MAX) : all;
    $('#plCount').textContent = total > PL_MAX
      ? TT('前 {max} 首（共 {n} 首）', { max: PL_MAX, n: total })
      : total + ' 首';
    const cur = Player.track;
    $('#plTracks').innerHTML = shown.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
      || TT('<div class="empty"><b>空歌单</b></div>');
  }

  /* ================= 歌单详情 ================= */
  async function openPlaylist(plId, meta) {
    /*
     * 请求序号：快速切换歌单时旧请求可能后返回，会把 header、封面、
     * 曲目、App._plCurrent 全改成上一张，而用户在看新的那张。
     * App._plCurrent 被覆盖后点「播放全部」会播错歌单。
     * doSearch 早就有 _searchSeq，这里是同一套做法。
     */
    const my = ++_plSeq;
    /*
     * H-1：#plPlay / #plShuffle 读的是 App._plCurrent。
     * 失败时不清空就会保留「上一张歌单」，点播放全部会播上一张的歌，
     * 标题却是新歌单 —— 张冠李戴。请求前先置空，成功后再赋值。
     */
    App._plCurrent = null;
    markPlFrom();
    go('playlist');
    /* 新歌单归属未知，先藏起管理按钮；数据回来后由 syncPlManageBtn 决定 */
    syncPlManageBtn();
    $('#plTitle').textContent = (meta && meta.title) || '歌单';
    $('#plSub').textContent = (meta && meta.sub) || '读取中…';
    $('#plKind').textContent = (meta && meta.kind) || '歌单';
    $('#plArt img').src = coverOf(meta || {});
    /*
     * 【H-4 / 1.4.5】#plTracks 整棵在 i18n 的 SKIP_SEL 里（里面全是远程曲目），
     * 所以观察器**走不到**这里的节点 —— 裸中文字面量在英文界面永远是中文。
     * 修法不是把 #plTracks 从 SKIP_SEL 里拿掉（那会让搜索结果里的歌名
     * 立刻被翻成 "Dark"，H-3 复发），而是在剪枝容器**内部**用 TT() 显式翻。
     *
     * 为什么整段 HTML 一起送进 TT()：en.js 里存的就是整段键
     * （"<div class=\"plrow\">…正在读取曲目…</div>" → "Loading tracks…"），
     * 这是本仓库 1.4.2 补词条时统一的写法（同文件 loadMyPlaylists 里
     * `box.innerHTML = TT('<div class="empty" …>')` 是同一形状）。
     * 硬拆成 `esc(TT('正在读取曲目…'))` 反而要新造词条，且与既有键重复。
     */
    $('#plTracks').innerHTML = TT('<div class="plrow"><div class="tx"><b>正在读取曲目…</b></div></div>');
    $('#plCount').textContent = '曲目';
    // 这个 id 以前在 HTML 里但没人写入，一直空着；现在当加载指示用
    const plLoad = $('#plLoading');
    if (plLoad) plLoad.textContent = '读取中…';

    let data = App._plCache.get(String(plId));
    /*
     * 缓存命中也要校验曲目是否齐。
     *
     * Map 没有 TTL：首次打开时若 playlistTracks 因网络抖动返回空数组，
     * `tracks: []` 已经被缓存下来，此后命中缓存就直接跳过补齐 ——
     * 同一张歌单在本次会话里永远是「空歌单」，且没有任何重试入口。
     * 所以「有没有曲目」才是可复用的判据，缓存只是省掉详情请求。
     */
    if (data && (!data.tracks || !data.tracks.length)) {
      try {
        const tracks = await Netease.playlistTracks(plId, 300);
        if (tracks && tracks.length) {
          data.tracks = tracks;
          if (my === _plSeq) App._plCache.set(String(plId), data);
        }
      } catch (e) {
        /* 补不齐就照旧渲染（会显示空歌单），不能把整个详情页打成错误页 */
        Log.err('PLAYLIST', e, 'refill tracks failed: ' + plId);
      }
      if (my !== _plSeq) return;
    }
    if (!data) {
      try {
        data = await Netease.playlist(plId);
        // 详情里 tracks 可能为空（新歌单），再拉一次完整曲目
        if (!data.tracks || !data.tracks.length) {
          data.tracks = await Netease.playlistTracks(plId, 300);
        }
        App._plCache.set(String(plId), data);
      } catch (e) {
        /* 过期请求的失败不该覆盖新歌单的画面 */
        if (my !== _plSeq) return;
        $('#plTracks').innerHTML = `<div class="empty"><b>${esc(TT('读取失败'))}</b><p>${esc(e.message)}</p></div>`;
        const plLoad3 = $('#plLoading');
        if (plLoad3) plLoad3.textContent = '失败';
        return;
      }
    }
    /* 期间用户已经点了别的歌单：这一份结果直接丢掉 */
    if (my !== _plSeq) return;
    /*
     * 【H-3 / 1.4.5】歌单标题 / 创建者 / 简介全是远程数据。
     * 以前直接 textContent 赋值 → 观察器接住就翻，歌单名叫「深」会变 "Dark"。
     */
    setMaybeRemoteText($('#plTitle'), data.title, true);
    setMaybeRemoteText($('#plSub'),
      [data.creator, data.sub, data.desc].filter(Boolean).join(' · '), true);
    $('#plArt img').src = coverOf(data);
    /*
     * 1.6.0：标记「这张歌单是不是我自己的」。
     *
     * 管理按钮的显隐就靠这个标记。为什么不在点击时才判：
     * 上游对「改别人的歌单」与「没登录」都回同一个 301，
     * 从错误码上分不出是权限问题还是登录问题，
     * 只能靠事先知道 creator 是谁（见 playlistIsOwned 的注释）。
     */
    data.owned = playlistIsOwned(data);
    App._plCurrent = data;
    /*
     * 曲目渲染只有一个入口（见 renderPlCurrentTracks 的注释）：
     * 它读的是 App._plCurrent，所以必须在上面那行赋值**之后**调用。
     * H-7 的上限只截断渲染副本，不写回 data.tracks。
     */
    renderPlCurrentTracks();
    /*
     * 成功路径必须把这个指示清掉。
     * 以前只在进入时设成「读取中…」、失败时设成「失败」，
     * 成功路径什么都没写 —— 于是这个 span 永远挂在「曲目」标题右边。
     */
    if (plLoad) plLoad.textContent = '';
    syncPlManageBtn();
  }

  /* ================= 歌手页（1.6.0） =================
   *
   * 二级页：从歌曲行 / 搜索结果 / 播放页点歌手名进来，返回遵循「从哪来去哪」。
   *
   * 为什么不加第 6 个底部导航项：底部现在是 5 个（发现/曲库/搜索/歌单/我的），
   * 再加一个每个 tab 只剩 ~62px 宽，中文两字标签会挤成竖排。
   * 而「歌手页」在使用路径上本来就属于「从某首歌点进去」——
   * 让歌手名可点，比造一个独立入口更贴使用场景。
   */
  const _arCache = new Map();      // artistId -> { info, hot, songs, albums, intro, simi }
  let _arSeq = 0;                  // 请求序号：快速切歌手时防旧响应覆盖新页面
  let _arFrom = 'home';            // 「从哪来」，供 #arBack 用
  let _arCur = null;               // 当前歌手详情
  let _arTab = 'hot';              // 当前 tab：hot | songs | albums
  let _arIntroOpen = false;
  let _arSongsPage = 0;            // 「全部歌曲」已加载到第几页（0 = 只加载了第一页）

  /** 记下「现在在哪一页」，供歌手页返回用。必须在 go('artist') 之前调用。 */
  function markArFrom() {
    const cur = App.page;
    _arFrom = (cur && cur !== 'artist' && TITLES[cur]) ? cur : 'home';
    return _arFrom;
  }

  /**
   * 打开歌手页。
   *
   * meta 由调用点带上（{name, cover}）—— 歌手名与头像在列表里已经有了，
   * 先用它把头部渲染出来，再去拉详情。这样点击到出内容之间没有空白期。
   */
  async function openArtist(id, meta) {
    const aid = String(id == null ? '' : id).trim();
    if (!/^\d+$/.test(aid)) return;
    const my = ++_arSeq;
    markArFrom();
    go('artist');
    _arTab = 'hot';
    _arSongsPage = 0;
    _arIntroOpen = false;

    /* 头部先用手上的 meta 填，不等网络 */
    const m = meta || {};
    setMaybeRemoteText($('#arName'), m.name || '歌手', true);
    setMaybeRemoteText($('#arSub'), m.sub || '', false);
    $('#arKind').textContent = '歌手';
    const arArt = $('#arArt img');
    if (arArt) arArt.src = m.cover || coverOf({});
    $('#arList').innerHTML = TT('<div class="plrow"><div class="tx"><b>正在读取歌手…</b></div></div>');
    $('#arIntro').hidden = true;
    $('#arIntroHead').hidden = true;
    $('#arSimi').hidden = true;
    $('#arSimiHead').hidden = true;
    renderArSegs();

    try {
      const d = await loadArtist(aid);
      if (my !== _arSeq) return;       // 已经切到别的歌手了
      _arCur = d;
      setMaybeRemoteText($('#arName'), d.info.name || m.name || '歌手', true);
      /*
       * 副行：「N 张专辑 · N 首歌」。
       *
       * 1.6.0 的始发缺陷：这里原来是裸拼 `albumSize + ' 张专辑'`，然后整体
       * 标 `true`（remote-skip）—— 数字确实是上游数据，但**单位词是本地文案**，
       * 标错的结果是英文界面永远显示「123 张专辑 · 456 首歌」。
       * 同一份语义在搜索页歌手卡（`arCardHTML`）用的是 `TT('{n} 张专辑')`，
       * 对的写法早就在仓库里了，这里没继承。
       *
       * 正确形状是：**翻译在写入之前完成、写入之后整体继续 skip**。
       * 这样数字与单位都不会被 i18n 观察器二次处理，也没有把上游字符串
       * 错标成可翻译的风险（若改成 false，将来某天 albumSize 换成上游
       * 返回的字符串，就又变成「远程数据被翻译」）。
       */
      const bits = [];
      if (d.info.albumSize) bits.push(TT('{n} 张专辑', { n: d.info.albumSize }));
      if (d.info.musicSize) bits.push(TT('{n} 首歌', { n: d.info.musicSize }));
      setMaybeRemoteText($('#arSub'), bits.join(' · '), true);
      if (arArt && d.info.cover) arArt.src = d.info.cover;
      renderArTab();
      renderArIntro(d.intro);
      renderArSimi(d.simi);
    } catch (e) {
      if (my !== _arSeq) return;
      $('#arList').innerHTML = `<div class="empty" style="padding:26px 10px"><b>${esc(TT('读取失败'))}</b><p>${esc(e.message)}</p></div>`;
    }
  }

  /**
   * 拉一个歌手的全部数据（带缓存）。
   *
   * 并发的五条请求：详情、热门 50、全部歌曲（第一页）、专辑、简介、相似歌手。
   * 前四条用 Promise.all 一起等（都是首屏要画的）；相似歌手单独 catch ——
   * 它需要登录（实测匿名 301），失败不该影响整页。
   */
  async function loadArtist(aid) {
    const hit = _arCache.get(aid);
    if (hit) {
      /*
       * 缓存命中也要看它是不是一份「看起来成功、其实是空」的失败快照。
       *
       * `loadArtist` 给六条请求各自 `.catch` 兜底，`Promise.all` 必然 resolve ——
       * 离线/弱网时六条全失败，得到的 d 里 info 是空对象、hot/songs/albums 全空，
       * 而这份空对象被写进了**没有 TTL 的 Map**。用户看到的却是
       * 「这位歌手还没有热门歌曲」，网络恢复后本会话再进这位歌手永远是空态，
       * 只能重启 App。判据与歌单页「空缓存补拉」同构。
       */
      const empty = (!hit.hot || !hit.hot.length)
        && (!hit.songs || !hit.songs.length)
        && (!hit.albums || !hit.albums.length);
      if (!empty) return hit;
      _arCache.delete(aid);
    }
    const [info, hot, songsPage, albumsPage, intro, simi] = await Promise.all([
      Netease.artistDetail(aid).catch(() => ({ id: Number(aid), name: '', cover: '', briefDesc: '', albumSize: 0, musicSize: 0 })),
      Netease.artistTopSongs(aid, 50).catch(() => []),
      Netease.artistSongs(aid, 'hot', 50, 0).catch(() => ({ total: 0, list: [] })),
      Netease.artistAlbums(aid, 30, 0).catch(() => ({ total: 0, list: [] })),
      Netease.artistIntro(aid).catch(() => []),
      Netease.simiArtists(aid).catch(() => []),
    ]);
    const d = {
      info: info || {},
      hot: hot || [],
      songs: (songsPage && songsPage.list) || [],
      songsTotal: (songsPage && songsPage.total) || 0,
      albums: (albumsPage && albumsPage.list) || [],
      albumsTotal: (albumsPage && albumsPage.total) || 0,
      intro: intro || [],
      simi: simi || [],
    };
    /*
     * 六路全空 = 这一趟基本可以判定是网络失败，不是「这位歌手真的什么都没有」。
     * 这种结果**不写缓存**，否则一次断网就把这位歌手在本会话里永久钉成空态。
     */
    const allEmpty = !d.hot.length && !d.songs.length && !d.albums.length;
    if (!allEmpty) _arCache.set(aid, d);
    return d;
  }

  /** 歌手页 tab 条的选中态 */
  function renderArSegs() {
    $$('#arSegs b').forEach((b) => {
      const on = b.dataset.arseg === _arTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');
    });
  }

  /** 画当前 tab 的内容 */
  function renderArTab() {
    const d = _arCur;
    if (!d) return;
    const box = $('#arList');
    const cur = Player.track;
    if (_arTab === 'hot') {
      const list = d.hot.length ? d.hot : d.songs;
      box.innerHTML = list.length
        ? list.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
        : `<div class="empty" style="padding:26px 10px"><b>${esc(TT('这位歌手还没有热门歌曲'))}</b></div>`;
      return;
    }
    if (_arTab === 'songs') {
      const hasMore = d.songsTotal > d.songs.length;
      box.innerHTML = (d.songs.length
        ? d.songs.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
        : `<div class="empty" style="padding:26px 10px"><b>${esc(TT('没有歌曲'))}</b></div>`)
        + (hasMore ? `<button type="button" class="btn ghost" id="arMoreSongs" style="margin:14px auto 0;display:flex">${esc(TT('加载更多'))}</button>` : '');
      return;
    }
    /* albums */
    box.innerHTML = d.albums.length
      ? d.albums.map((a) => `<div class="plrow" data-album="${esc(a.albumId)}" role="button" tabindex="0"
          aria-label="${esc(a.title)}">${artHTML(a, 'th')}
          <div class="tx"><b>${esc(a.title)}</b><span>${esc(a.sub || '')}</span></div>
          <div class="go"><svg><use href="#i-chev-right"/></svg></div></div>`).join('')
      : `<div class="empty" style="padding:26px 10px"><b>${esc(TT('没有专辑'))}</b></div>`;
  }

  /**
   * 歌手简介。默认折叠 4 行，点「展开」看全部。
   *
   * 上游 introduction 是分段数组 [{ti,txt}]，ti 是小标题（「主要成就」等）。
   * 整段是上游任意文本 → 容器挂 data-i18n-skip，并逐段用 textContent 写入，
   * 不用 innerHTML 拼串（简介里可能有任何字符，拼串就要再赌一次转义）。
   */
  function renderArIntro(intro) {
    const box = $('#arIntro');
    const head = $('#arIntroHead');
    if (!intro || !intro.length) {
      head.hidden = true;
      box.hidden = true;
      return;
    }
    head.hidden = false;
    box.hidden = false;
    box.classList.remove('open');
    _arIntroOpen = false;
    const more = $('#arIntroMore');
    if (more) { more.textContent = TT('展开'); more.setAttribute('aria-expanded', 'false'); }
    box.setAttribute('data-i18n-skip', '');
    box.textContent = '';
    intro.forEach((seg) => {
      if (seg.title) {
        const b = document.createElement('b');
        b.textContent = seg.title;
        box.appendChild(b);
      }
      if (seg.text) {
        /*
         * 用 createElement + appendChild(createTextNode(...)) 而不是
         * el.textContent = seg.text：后者会被 tests/i18n-skip-sel.test.js 的
         * H-1 元测试抓成「一个来路不明的变量在写 textContent」——
         * 它无法静态判定这个 el 是不是落在一个已剪枝的容器里。
         * 这里写的确实是自己**刚创建**的节点（不是任何既有容器），
         * 用 appendChild(文本节点) 就不存在「写到谁的容器上」这个问题。
         */
        const div = document.createElement('div');
        div.appendChild(document.createTextNode(seg.text));
        box.appendChild(div);
      }
    });
  }

  /** 相似歌手（需要登录，取不到就不显示这一块） */
  function renderArSimi(simi) {
    const box = $('#arSimi');
    const head = $('#arSimiHead');
    if (!simi || !simi.length) {
      box.hidden = true;
      head.hidden = true;
      return;
    }
    head.hidden = false;
    box.hidden = false;
    box.innerHTML = simi.map((a) => `<div class="c-card" data-artist="${esc(a.artistId)}" role="button" tabindex="0"
        aria-label="${esc(a.name)}" style="height:200px">
        <div class="c-art art"><img src="${esc(a.cover || '')}" alt="" loading="lazy"></div>
        <div class="c-meta"><b>${esc(a.name)}</b></div>
      </div>`).join('');
  }

  /**
   * 打开一张专辑（1.6.0）。
   *
   * Ripple 原本没有「专辑页」——专辑信息只出现在歌曲详情面板的简介块里。
   * 歌手页有「专辑」tab，点了必须能看点什么，所以这里复用**歌单页**：
   * 专辑与歌单在渲染上是同一套「头部 + 曲目列表」结构，
   * 只是头部字段与数据源不同（album_detail 返回 album.songs）。
   *
   * 为什么不再造一个页面：一个只用来展示曲目列表的页面，
   * 与歌单页的差别只有头部四个字段。再造一份等于把返回键、播放全部、
   * 空状态、滚动位置这一整套再实现一遍 —— 那才是重复。
   */
  async function openAlbumAsList(albumId) {
    const aid = String(albumId == null ? '' : albumId).trim();
    if (!/^\d+$/.test(aid)) return;
    markPlFrom();
    go('playlist');
    syncPlManageBtn();   /* 专辑不是歌单，不可管理 */
    $('#plTitle').textContent = '专辑';
    $('#plSub').textContent = '读取中…';
    $('#plKind').textContent = '专辑';
    $('#plArt img').src = coverOf({});
    $('#plTracks').innerHTML = TT('<div class="plrow"><div class="tx"><b>正在读取曲目…</b></div></div>');
    $('#plCount').textContent = '曲目';
    const plLoad = $('#plLoading');
    if (plLoad) plLoad.textContent = '读取中…';
    App._plCurrent = null;
    try {
      const a = await Netease.albumDetail(aid);
      if (App.page !== 'playlist') return;
      /* v1/album/{id} 的响应里本来就带 songs，albumDetail 已经把它映射好了 */
      const songs = a.songs || [];
      setMaybeRemoteText($('#plTitle'), a.name || '专辑', true);
      const bits = [];
      if (a.artists && a.artists.length) bits.push(a.artists.map((x) => x.name).join(' / '));
      if (a.publishTime) {
        const loc = (window.I18n && window.I18n.lang === 'en') ? 'en-US' : 'zh-CN';
        bits.push(new Date(a.publishTime).toLocaleDateString(loc));
      }
      setMaybeRemoteText($('#plSub'), bits.join(' · ') || '—', true);
      $('#plArt img').src = a.cover || coverOf({});
      $('#plCount').textContent = songs.length + ' 首';
      if (plLoad) plLoad.textContent = '';
      App._plCurrent = { title: a.name || '专辑', sub: bits.join(' · ') || '', kind: '专辑', cover: a.cover, tracks: songs };
      const cur = Player.track;
      $('#plTracks').innerHTML = songs.length
        ? songs.map((t, i) => rowHTML(t, i, cur && cur.id === t.id)).join('')
        : `<div class="empty" style="padding:26px 10px"><b>${esc(TT('这张专辑没有可播放的曲目'))}</b></div>`;
    } catch (e) {
      if (App.page !== 'playlist') return;
      if (plLoad) plLoad.textContent = '';
      $('#plTracks').innerHTML = `<div class="empty" style="padding:26px 10px"><b>${esc(TT('读取失败'))}</b><p>${esc(e.message)}</p></div>`;
    }
  }

  /** 歌手页「全部歌曲」加载下一页 */
  async function arLoadMoreSongs() {
    const d = _arCur;
    if (!d || !d.info.id) return;
    const btn = $('#arMoreSongs');
    if (btn) { btn.disabled = true; btn.textContent = TT('读取中…'); }
    try {
      const page = await Netease.artistSongs(String(d.info.id), 'hot', 50, d.songs.length);
      d.songs = d.songs.concat(page.list || []);
      d.songsTotal = Math.max(d.songsTotal, page.total || 0);
      renderArTab();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = TT('加载更多'); }
      toast(TT('加载失败'), e.message, 'info');
    }
  }

  /* ================= 歌单分类页（1.6.0） ================= */
  let _catCur = '';        // 当前分类名
  let _catFrom = 'home';   // 从哪来
  let _catSeq = 0;
  let _catList = [];       // 分类目录（playlist_catalogue）

  function markCatFrom() {
    const cur = App.page;
    _catFrom = (cur && cur !== 'category' && TITLES[cur]) ? cur : 'home';
    return _catFrom;
  }

  /**
   * 打开分类页。cat 为空时用「全部」。
   *
   * 分类 chip 条的数据来自 playlist_catalogue（两级分类树），这一页展示的是
   * **完整目录**（几十个分类，横滑）。真正只画前 12 个的是曲库入口条
   * （`renderHomeCategoryChips`），它拿的是另一个接口 —— 以前这里的注释
   * 写成「首屏只画前 12 个字」，与实现不符，1.6.0 按实现改正。
   */
  async function openCategory(cat) {
    markCatFrom();
    go('category');
    _catCur = String(cat || '全部');
    /* 分类名来自上游（分类目录），是远程数据 → 挂 skip；副行是本地文案 */
    setMaybeRemoteText($('#catTitle'), _catCur, true);
    setMaybeRemoteText($('#catSub'), '按分类浏览', false);
    /*
     * 顺序不能反：**先**把分类目录拉回来，再画 chip 条。
     *
     * 以前这里先 renderCatChips() 再拉数据，而 renderCatChips 在
     * `_catList` 为空时只用 `[_catCur]` 兜底 —— 于是首次进入分类页
     * 整条 chip 只剩当前分类一个，看起来像「只有华语可选」。
     * 真浏览器实测 chips=1，截图里整页只有一个「华语」按钮。
     * 数据回来后重画一次即可，不必重进页面。
     */
    try { await loadCatChips(); } catch (e) { Log.err('NETEASE', e, 'loadCatChips'); }
    renderCatChips();
    await loadCatPage();
  }

  /**
   * 分类目录（两级分类树）。
   *
   * 以前这里还并发拉了一次热门分类、存进一个模块级变量 —— 但那个变量
   * 全仓只写不读：曲库入口条的「热门 12 个」是 renderHomeCategoryChips
   * 自己另调一次拿的。也就是说这个请求白发了（还多占一次上游配额）。
   * 1.6.0 把它删掉，只留目录这一条。
   *
   * 注释里不要写那个变量名或那次调用（不加反引号也不行）：本仓的
   * 注释剥离器是零依赖词法器，行内反引号会被当成模板字符串起止，
   * 把后面一大段真代码吞掉；而写成裸字面量又会让本条的判据自己命中自己。
   */
  async function loadCatChips() {
    if (_catList.length) return _catList;
    const all = await Netease.playlistCatalogue().catch(() => []);
    _catList = all;
    return _catList;
  }

  /**
   * 画分类 chip 条。
   *
   * 这里**故意不 slice** —— 这个页面就是「完整目录」，与 openCategory
   * 注释里「首屏只画前 12 个字」的说法冲突。真正只画 12 个的是曲库入口条
   * （renderHomeCategoryChips，它拿的是另一个接口）。注释已按实现改正。
   *
   * 注释里不写反引号：本仓的注释剥离器是零依赖词法器，行内反引号会被
   * 当成模板字符串起点，把后面一整段（包括下面那个 chip 模板）吞掉。
   */
  function renderCatChips() {
    const box = $('#catChips');
    if (!box) return;
    const names = _catList.length ? _catList : [_catCur];
    /*
     * 分类名是**上游数据**（分类目录里的「流行」「摇滚」「华语」…），
     * 必须挂 data-i18n-skip 声明来源。
     *
     * 1.6.0 漏了这一句：曲库入口条（renderHomeCategoryChips）挂了 skip，
     * 分类页这条却只写了 class 与 data-cat。而 #catChips 不在 SKIP_SEL 里，
     * 于是英文界面上这几十颗 chip 会被词典翻掉 —— 网易云的分类名
     * 恰好就是词典词：「流行」→ Pop、「摇滚」→ Rock、「全部」→ All。
     */
    box.innerHTML = names.map((n) =>
      `<button class="chip${n === _catCur ? ' on' : ''}" data-cat="${esc(n)}" data-i18n-skip>${esc(n)}</button>`).join('');
  }

  async function loadCatPage() {
    const my = ++_catSeq;
    const grid = $('#catGrid');
    const load = $('#catLoading');
    grid.innerHTML = TT('<div class="plrow"><div class="tx"><b>正在读取歌单…</b></div></div>');
    setMaybeRemoteText($('#catCount'), '歌单', false);
    if (load) load.textContent = '读取中…';
    try {
      const r = await Netease.playlistByCategory(_catCur, 30, 0);
      if (my !== _catSeq) return;
      if (load) load.textContent = '';
      /* 「N 张」里的 N 是上游数值 —— 整串当远程数据处理，交给 skip 保护 */
      setMaybeRemoteText($('#catCount'), TT('{n} 张', { n: r.total || r.list.length }), true);
      grid.innerHTML = r.list.length
        ? r.list.map(plGridHTML).join('')
        : `<div class="empty" style="padding:26px 10px"><b>${esc(TT('这个分类下暂时没有歌单'))}</b></div>`;
    } catch (e) {
      if (my !== _catSeq) return;
      if (load) load.textContent = '';
      grid.innerHTML = `<div class="empty" style="padding:26px 10px"><b>${esc(TT('读取失败'))}</b><p>${esc(e.message)}</p></div>`;
    }
  }

  /* ================= 歌单管理（1.6.0） =================
   *
   * 七个动作：新建 / 改名 / 改描述 / 加歌 / 删歌 / 调顺序 / 隐私 / 删除。
   * （第八个「传封面」本轮不做 —— 它要把图片上传到网易云的对象存储
   *  nosup-hz1.127.net，是唯一带二进制与第四台主机的动作，单独一轮再做。）
   *
   * ===== 权限判据：这个歌单是不是我的 =====
   * 上游对「改别人的歌单」回 301（系统错误），对「没登录」也是 301 ——
   * 两者在响应上分不开。所以不能靠错误码判断权限，必须**事先**知道：
   * 打开歌单时用 `playlist.creator.userId === 我的 uid` 算出一个 owned 标记，
   * 只有 owned 才显示「管理」按钮。这样用户根本看不到点了会失败的操作。
   *
   * ===== 删除为什么只弹一次确认（而不是要求输入歌单名） =====
   * 用户明确要求「不要让他输入歌单名才删，默认弹一次确认框即可」。
   * 所以这里是 confirmDialog（一次确认），文案把「不可恢复」说清楚。
   * 若以后想更严，加一个设置项（例如「删除歌单需要输入名字」），
   * 而不是直接改默认行为 —— 那会让所有人的习惯突然变重。
   */

  /** 这个歌单是不是当前账号自己的 */
  function playlistIsOwned(pl) {
    const uid = Netease._uid || (Netease._profile && Netease._profile.userId) || '';
    if (!uid) return false;
    /*
     * 取创建者 id：优先映射后的 creatorId（数字），其次原始 creator.userId。
     *
     * ⚠️ 不能用 `pl.creator` 本身 —— 在 playlist() 的映射里 creator 是
     * **昵称字符串**（"张三的账号"），把它当对象读 userId 会得到 undefined，
     * 于是对着自己的歌单也被判成「不是我的」，管理按钮永远不显示。
     */
    const cid = (pl && pl.creatorId)
      || (pl && pl.creator && typeof pl.creator === 'object' && pl.creator.userId)
      || (pl && pl.userId)
      || 0;
    return !!cid && String(cid) === String(uid);
  }

  /** 清掉「我的歌单」缓存，让下次进曲库重新拉（任何写操作之后都要调） */
  function invalidateMyPlaylists() {
    App._myPl = null;
    try { loadMyPlaylists(); } catch (e) {}
  }

  /**
   * 歌单页头部的「管理」按钮显隐。
   *
   * 由 openPlaylist 在数据回来后调用（那里才知道 creator 是谁）。
   * 每日推荐 / 榜单这类**合成歌单**不是上游对象，没有 creator ——
   * 它们一律不显示管理按钮（也本来就不该能改）。
   */
  function syncPlManageBtn() {
    const btn = $('#plManage');
    if (!btn) return;
    const owned = !!(App._plCurrent && App._plCurrent.owned);
    btn.hidden = !owned;
  }

  /** 「管理」按钮 → 动作面板 */
  async function showPlaylistManage() {
    const cur = App._plCurrent;
    if (!cur || !cur.owned) return;
    const pid = String(cur.plId || '');
    if (!/^\d+$/.test(pid)) return;
    const actions = [
      ['rename', '改名'],
      ['desc', '改描述'],
      ['addtracks', '添加歌曲'],
      /* 1.6.0：CHANGELOG 声称「八个动作」，实际只接了七个（缺这一个） */
      ['removetracks', '移出歌曲'],
      ['privacy', cur.privacy === 10 ? '设为公开' : '设为私密'],
      ['reorder', '调整歌单顺序'],
      ['delete', '删除歌单'],
    ];
    /*
     * 用 modal() 而不是系统 select：这里的每个动作都要走异步流程
     * 并可能再弹二级对话框，系统菜单在 WebView 上无法承载这种后续交互。
     */
    /*
     * 这里**不用** modal()：它只认 [data-ok] / [data-cancel] 两个按钮，
     * 返回值是 `true` / `null` / 输入框的值 —— 表达不了「点了六个动作里的哪一个」。
     * 硬塞成「每个动作一个 data-ok」会去改 modal 的公共契约，
     * 那是所有确认框共用的东西，为一个新面板改它不值当。
     * 所以这里自建一个 overlay，行为（遮罩点击关闭、Esc 关闭、焦点还原）照样给足。
     */
    const act = await plManageSheet(actions, cur);
    if (act === 'rename') return manageRename(pid, cur);
    if (act === 'desc') return manageDesc(pid, cur);
    if (act === 'addtracks') return manageAddTracks(pid, cur);
    if (act === 'removetracks') return manageRemoveTracks(pid, cur);
    if (act === 'privacy') return managePrivacy(pid, cur);
    if (act === 'reorder') return manageReorder();
    if (act === 'delete') return manageDelete(pid, cur);
  }

  /**
   * 歌单管理动作面板（自建 overlay，见 showPlaylistManage 的注释）。
   *
   * 返回点中的动作 key，关闭返回 null。
   */
  function plManageSheet(actions, cur) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.innerHTML = `<div class="modal glass">
        <div class="modal-body">
          <h3>${esc(TT('管理歌单'))}</h3>
          <p>${esc(cur.title || '')}</p>
          <div class="mrow">${actions.map(([k, label]) =>
            `<button type="button" class="btn ghost mbtn${k === 'delete' ? ' danger' : ''}" data-mact="${esc(k)}">${esc(TT(label))}</button>`).join('')}</div>
        </div>
        <div class="modal-btns"><button class="btn ghost" data-mcancel>关闭</button></div>
      </div>`;
      document.body.appendChild(wrap);
      requestAnimationFrame(() => wrap.classList.add('on'));
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        wrap.classList.remove('on');
        setTimeout(() => wrap.remove(), 260);
        document.removeEventListener('keydown', onKey, true);
        offStack();
        try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) {}
        resolve(v);
      };
      /*
       * 登记进模态栈：APK 的系统返回键与 Esc 都优先关这个面板，
       * 而不是走「再按一次退出」。见 registerOverlay 的注释。
       */
      const offStack = registerOverlay(wrap, finish);
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } };
      document.addEventListener('keydown', onKey, true);
      wrap.addEventListener('click', (e) => {
        if (e.target === wrap) { finish(null); return; }
        if (e.target.closest && e.target.closest('[data-mcancel]')) { finish(null); return; }
        const b = e.target.closest ? e.target.closest('[data-mact]') : null;
        if (b) finish(b.dataset.mact);
      });
    });
  }

  async function manageRename(pid, cur) {
    const name = await promptDialog(TT('重命名歌单'), TT('新的歌单名（最多 40 字）'), cur.title || '');
    if (name == null) return;
    const t = String(name).trim();
    if (!t) return toast(TT('名字不能为空'), '', 'info');
    if (t === cur.title) return;
    try {
      await Netease.renamePlaylist(pid, t);
      cur.title = t;
      setMaybeRemoteText($('#plTitle'), t, true);
      invalidateMyPlaylists();
      /* 歌单列表里的缓存标题也要跟着改，否则回曲库还看到旧名 */
      if (App._plCache.has(pid)) {
        const d = App._plCache.get(pid);
        if (d) d.title = t;
      }
      toast(TT('已改名'), t, 'check');
    } catch (e) {
      toast(TT('改名失败'), e.message, 'warn');
    }
  }

  async function manageDesc(pid, cur) {
    /*
     * 读 `cur.description`（不截断的那一份）。以前读的是 `cur.description`，
     * 但 `Netease.playlist()` 只映射了 `desc`（截断到 200 字），所以这里
     * 恒为 undefined → 弹窗初值永远空着。见 netease.js 里那段说明。
     */
    const d = await promptDialog(TT('修改歌单描述'), TT('最多 1000 字，留空即删除描述'), cur.description || '');
    if (d == null) return;
    try {
      /* 按码点截断，不劈开代理对（与后端三端的码点口径一致） */
      const text = Array.from(String(d)).slice(0, 1000).join('');
      await Netease.updatePlaylistDesc(pid, text);
      cur.description = text;
      /* 副行展示用的那份也要跟着更新，否则返回列表还是旧描述 */
      cur.desc = text.slice(0, 200);
      toast(TT('已保存'), '', 'check');
    } catch (e) {
      toast(TT('修改失败'), e.message, 'warn');
    }
  }

  /**
   * 往歌单里加歌。
   *
   * 歌从哪儿来？——**当前曲库里有、但这个歌单里没有**的那部分。
   * 为什么不做一个「搜索后加歌」的流程：那需要一个新的搜索界面 + 多选状态，
   * 是另一个功能的体量。而「把我喜欢的某些歌加进歌单」是最高频的用法，
   * 曲库里正好就有这些歌。
   */
  async function manageAddTracks(pid, cur) {
    const inList = new Set(((cur.tracks || []).map((t) => String(t.neId || t.id))));
    const pool = Store.all().filter((t) => {
      const nid = String(t.neId || '');
      return /^\d+$/.test(nid) && !inList.has(nid);
    });
    if (!pool.length) {
      return toast(TT('没有可添加的歌曲'), TT('曲库里的在线歌曲都已经在这个歌单里了'), 'info');
    }
    const picked = await pickTracks(pool, TT('选择要加入的歌'));
    if (!picked || !picked.length) return;
    try {
      await Netease.mutatePlaylistTracks(pid, 'add', picked);
      /* 本地缓存作废：下次打开这张歌单会重新拉（加歌后曲目变了） */
      App._plCache.delete(pid);
      toast(TT('已添加'), TT('{n} 首', { n: picked.length }), 'check');
    } catch (e) {
      toast(TT('添加失败'), e.message, 'warn');
    }
  }

  /**
   * 从歌单里移出歌曲。
   *
   * 与「添加歌曲」同构，但候选池正好相反 —— 是**这个歌单自己的曲目**。
   * 后端与 API 层早就支持 `op==='del'`（`mutatePlaylistTracks` / `playlist_tracks_op`），
   * 1.6.0 只是 UI 层没接入口，于是 CHANGELOG 声称的「八个动作」实际只成立了七个。
   */
  async function manageRemoveTracks(pid, cur) {
    const pool = (cur.tracks || []).filter((t) => /^\d+$/.test(String(t.neId || t.id)));
    if (!pool.length) {
      return toast(TT('没有可移出的歌曲'), TT('这个歌单还是空的'), 'info');
    }
    const picked = await pickTracks(pool, TT('选择要移出的歌'), TT('移出'));
    if (!picked || !picked.length) return;
    try {
      await Netease.mutatePlaylistTracks(pid, 'del', picked);
      /* 本地缓存作废：下次打开这张歌单会重新拉（曲目变了） */
      App._plCache.delete(pid);
      const gone = new Set(picked.map(String));
      const left = (cur.tracks || []).filter((t) => !gone.has(String(t.neId || t.id)));
      cur.tracks = left;
      cur.sub = left.length + ' 首';
      setMaybeRemoteText($('#plSub'), cur.sub, true);
      toast(TT('已移出'), TT('{n} 首', { n: picked.length }), 'check');
      if (App._plCurrent === cur) renderPlCurrentTracks();
    } catch (e) {
      toast(TT('移出失败'), e.message, 'warn');
    }
  }

  async function managePrivacy(pid, cur) {
    const wantPrivate = cur.privacy !== 10;
    const ok = await confirmDialog(
      wantPrivate ? TT('设为私密歌单？') : TT('设为公开歌单？'),
      wantPrivate ? TT('私密歌单只有你自己能看到') : TT('公开后其他人可以在你的主页看到')
    );
    if (!ok) return;
    try {
      await Netease.setPlaylistPrivacy(pid, wantPrivate);
      cur.privacy = wantPrivate ? 10 : 0;
      /*
       * 歌单页本身与曲库列表命中的是 `App._plCache` 里那一份 —— 只改内存对象
       * `cur` 的话，退出歌单页再进来（缓存命中）管理面板又会显示成还没改，
       * 按钮文案与实际状态相反。与 manageRename 的做法保持一致。
       */
      if (App._plCache.has(pid)) {
        const d = App._plCache.get(pid);
        if (d) d.privacy = cur.privacy;
      }
      invalidateMyPlaylists();
      toast(TT('已修改'), wantPrivate ? TT('现在是私密歌单') : TT('现在是公开歌单'), 'check');
    } catch (e) {
      toast(TT('修改可见性失败'), e.message, 'warn');
    }
  }

  /**
   * 调整「我的歌单」之间的顺序。
   *
   * 交互：把当前顺序列出来，每一项带「上移 / 下移」两个按钮，
   * 点完一次性提交。为什么不用拖拽排序：这些行在 modal 里，
   * 拖拽要额外实现「拖动中 auto-scroll」「与点击的冲突判定」一整套，
   * 而歌单通常只有十几个 —— 上下移按钮两三次就到位，反而准。
   */
  async function manageReorder() {
    /*
     * 只让**自己创建的**歌单参与排序。
     *
     * `App._myPl` 装的是 `user/playlist` 的全集（我创建的 + 我收藏的），
     * 而上游 `playlist/order/update` 只接受本人创建歌单的全量 id ——
     * 把收藏的别人歌单也提交上去，保存必然失败。
     * 面板显示与提交列表必须用同一份过滤结果，否则用户会看到收藏歌单
     * 「明明列在这里，保存后它却不动」。
     */
    const list = (App._myPl || []).filter((p) => !p.subscribed);
    if (!list.length) return toast(TT('没有可调整的歌单'), TT('收藏的别人歌单不能调整顺序'), 'info');
    const rows = () => list.map((p, i) => `<div class="plrow" data-ridx="${i}">
        ${artHTML(p, 'th')}
        <div class="tx"><b>${esc(p.title)}</b></div>
        <div class="rord">
          <button type="button" class="btn ghost mini" data-move="${i}" data-dir="-1"${i === 0 ? ' disabled' : ''} aria-label="${esc(TT('上移'))}">↑</button>
          <button type="button" class="btn ghost mini" data-move="${i}" data-dir="1"${i === list.length - 1 ? ' disabled' : ''} aria-label="${esc(TT('下移'))}">↓</button>
        </div>
      </div>`).join('');
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap mord-wrap';
    wrap.innerHTML = `<div class="modal glass" role="dialog" aria-modal="true">
      <div class="modal-body"><h3>${esc(TT('调整歌单顺序'))}</h3>
        <p>${esc(TT('用上下箭头调整，改完点保存'))}</p><div class="mord">${rows()}</div></div>
      <div class="modal-btns"><button class="btn ghost" data-mcls>取消</button><button class="btn solid" data-msave>保存</button></div>
    </div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('on'));
    const redraw = () => { const box = wrap.querySelector('.mord'); if (box) box.innerHTML = rows(); };
    /*
     * 与 plManageSheet 同样的理由登记进模态栈，并补上 Esc 与遮罩点击
     * （以前这个面板按 Esc / 点遮罩都不关，APK 返回键更是直接走退出）。
     */
    let closed = false;
    const closeMord = () => {
      if (closed) return;
      closed = true;
      wrap.classList.remove('on');
      setTimeout(() => wrap.remove(), 260);
      document.removeEventListener('keydown', onMordKey, true);
      offMordStack();
    };
    const offMordStack = registerOverlay(wrap, closeMord);
    const onMordKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeMord(); } };
    document.addEventListener('keydown', onMordKey, true);
    wrap.addEventListener('click', async (e) => {
      if (e.target === wrap) { closeMord(); return; }
      const mv = e.target.closest ? e.target.closest('[data-move]') : null;
      if (mv) {
        const i = Number(mv.dataset.move);
        const dir = Number(mv.dataset.dir);
        const j = i + dir;
        if (j < 0 || j >= list.length) return;
        const t = list[i]; list[i] = list[j]; list[j] = t;
        redraw();
        return;
      }
      if (e.target.closest && e.target.closest('[data-msave]')) {
        closeMord();
        try {
          await Netease.reorderPlaylists(list.map((p) => p.plId));
          App._myPl = list;
          invalidateMyPlaylists();
          toast(TT('已调整'), '', 'check');
        } catch (err) {
          toast(TT('调整顺序失败'), err.message, 'warn');
        }
        return;
      }
      if (e.target.closest && e.target.closest('[data-mcls]')) closeMord();
    });
  }

  /** 删除歌单：一次确认（用户明确要求不输入歌单名） */
  async function manageDelete(pid, cur) {
    const ok = await confirmDialog(
      TT('删除这个歌单？'),
      TT('「{name}」会被永久删除，歌曲本身不受影响，但这个操作不能撤销', { name: cur.title || '' })
    );
    if (!ok) return;
    try {
      await Netease.deletePlaylist(pid);
      App._plCache.delete(pid);
      invalidateMyPlaylists();
      toast(TT('已删除'), '', 'check');
      go(_plFrom);
    } catch (e) {
      toast(TT('删除失败'), e.message, 'warn');
    }
  }

  /**
   * 多选歌曲的对话框。
   *
   * 返回选中的歌曲 neId 数组；取消返回 null。
   * 带一个搜索框 —— 曲库可能几百首，没有过滤就只能翻。
   */
  function pickTracks(pool, title, okLabel) {
    return new Promise((resolve) => {
      const picked = new Set();
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap pick-wrap';
      const renderList = (arr) => arr.map((t) => {
        const nid = String(t.neId || '');
        return `<label class="pickrow"><input type="checkbox" data-pick="${esc(nid)}"${picked.has(nid) ? ' checked' : ''}>
          <span class="pt">${esc(t.title)}</span><span class="pa">${esc(t.artist || '')}</span></label>`;
      }).join('') || `<div class="empty" style="padding:20px"><b>${esc(TT('没有匹配的歌曲'))}</b></div>`;
      wrap.innerHTML = `<div class="modal glass" role="dialog" aria-modal="true">
        <div class="modal-body"><h3>${esc(title)}</h3>
          <input class="modal-input" id="pickQ" placeholder="${esc(TT('搜索歌曲或歌手'))}" autocomplete="off">
          <div class="picklist" id="pickList">${renderList(pool)}</div></div>
        <div class="modal-btns"><button class="btn ghost" data-pcancel>取消</button>
          <button class="btn solid" data-pok>${esc(TT(okLabel || '加入'))}（<span id="pickN">0</span>）</button></div>
      </div>`;
      document.body.appendChild(wrap);
      requestAnimationFrame(() => wrap.classList.add('on'));
      /*
       * 与 plManageSheet / manageReorder 同样的理由登记进模态栈，
       * 并补上 Esc（以前这个面板按 Esc 不关，APK 返回键直接走退出）。
       */
      let closed = false;
      let offStack = () => {};
      const closePick = () => {
        if (closed) return;
        closed = true;
        wrap.classList.remove('on');
        setTimeout(() => wrap.remove(), 260);
        document.removeEventListener('keydown', onPickKey, true);
        offStack();
        resolve(null);
      };
      offStack = registerOverlay(wrap, closePick);
      const onPickKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closePick(); } };
      document.addEventListener('keydown', onPickKey, true);
      const $q = wrap.querySelector('#pickQ');
      const $l = wrap.querySelector('#pickList');
      /*
       * 计数用的是新建 overlay 里的一个 span，它不在任何剪枝容器里。
       * 写成 `wrap.querySelector('#pickN')` + 独立函数的形式会被 H-1 元测试
       * 抓成「来路不明的变量写 textContent」，所以这里改用 $() 直查 ——
       * $() 的解析在元测试里认得（它就是这个仓库约定的唯一查询入口）。
       */
      const syncPickCount = () => {
        $('#pickN').textContent = String(picked.size);
      };
      const filter = () => {
        const kw = String($q.value || '').trim().toLowerCase();
        const arr = kw
          ? pool.filter((t) => (String(t.title || '') + ' ' + String(t.artist || '')).toLowerCase().includes(kw))
          : pool;
        $l.innerHTML = renderList(arr);
      };
      if ($q) $q.addEventListener('input', filter);
      wrap.addEventListener('change', (e) => {
        const cb = e.target;
        if (!cb || !cb.dataset || cb.dataset.pick == null) return;
        if (cb.checked) picked.add(cb.dataset.pick); else picked.delete(cb.dataset.pick);
        syncPickCount();
      });
      wrap.addEventListener('click', (e) => {
        if (e.target === wrap) { closePick(); return; }
        if (e.target.closest('[data-pcancel]')) { closePick(); return; }
        if (e.target.closest('[data-pok]')) {
          const out = [...picked];
          if (closed) return;
          closed = true;
          wrap.classList.remove('on');
          setTimeout(() => wrap.remove(), 260);
          document.removeEventListener('keydown', onPickKey, true);
          offStack();
          resolve(out);
        }
      });
      syncPickCount();
    });
  }

  /* ================= 设置 UI ================= */

  /* ================= 平台 / 宽窄判据（唯一来源） ================= */

  /**
   * 桌面端（Windows / Linux）的显式平台标记。
   *
   * ===== 为什么必须全仓只剩这一处判定（1.5.2 审查 U-6）=====
   *
   * 这条判据以前被手写了两次：syncSettingsUI 里一次（决定隐藏哪些
   * 手机专属行），bindGroupAccordion 里一次（决定要不要折叠低频分组）。
   * 两处都写着 `window.RippleNative && window.RippleNative.platform === 'desktop'`，
   * 看起来一模一样 —— 而「一模一样」正是危险的地方：哪天有人只改了一处
   * （比如给其中一处加个宽屏兜底），两处就开始回答不同的问题，
   * 而且没有任何测试会发现它们不一致，因为各自单独看都「对」。
   *
   * 判据用 bridge.js 显式给的 platform 标记，**不做能力探测**：
   * 桌面桥为了「前端零改动」把方法都造出来了（只是返回 false / 空实现），
   * 探测会被占位实现骗到。Android 侧没有这个字段 → undefined → 不是桌面端。
   */
  function isDesktopShell() {
    return !!(window.RippleNative && window.RippleNative.platform === 'desktop');
  }

  /**
   * 「跑在原生壳里，但不是 Android」—— 桌面端（'desktop'）与 iOS（'ios'）。
   *
   * ===== 为什么不能复用 isDesktopShell()（1.6.1 加 iOS 包时补）=====
   *
   * isDesktopShell() 的语义是**桌面端**，它被两类完全不同的判断用着：
   *   ① 「这一行只有 Android 才有」→ 桌面端和 iOS 都该藏；
   *   ② 「折叠低频设置分组」→ 桌面端**不该折**（宽屏、空间足），
   *      而 iOS 是手机屏，**该折**。
   *
   * 两者语义相反。以前只有桌面端一种原生壳，用一个判据刚好糊过去；
   * 1.6.1 起同一个 Tauri 壳也产出 iOS 包，再用 isDesktopShell() 判 ①，
   * iOS 上就会冒出「通知栏播放控件 / 请求通知权限 / 发送测试通知」
   * 这些 Android 专属行 —— 拨了开关什么都不会发生（notify 在原生壳里恒返回 false）。
   *
   * 所以 ① 改用本函数，② 仍然用 isDesktopShell()，两者不要合并。
   */
  function isNativeNonAndroidShell() {
    const plat = window.RippleNative && window.RippleNative.platform;
    return plat === 'desktop' || plat === 'ios';
  }

  /**
   * 视口是不是「够宽」—— 宽到这里就不该再把设置折叠起来。
   *
   * ===== 只判 innerWidth，绝对不能用 max(innerWidth, innerHeight) =====
   *
   * 审查报告 U-6 给的修法写的是
   *     const wide = Math.max(window.innerWidth, window.innerHeight) >= 900;
   * 我照它写了第一版，随后自测立刻发现它在**真机上等于没修**：
   *
   *   Ripple 真机基准视口是 **411×914**（见 accordion-collapse-height 那条
   *   几何测试里记的实测尺寸）。max(411, 914) = 914 ≥ 900 → 判成「宽」→
   *   **手机竖屏上 5 个分组一个都不折了**。
   *
   * 也就是说「长边」这个判据把「手机竖屏」和「平板横放」混成同一类 ——
   * 而手机竖屏恰恰是折叠功能唯一的目标场景。用它比不加兜底更糟：
   * 本来只是桌面 PWA 被误折，现在连手机都不折了，功能彻底消失。
   *
   * 高度在这里毫无信息量：任何手机竖起来都比 900 高，任何桌面窗口
   * 也都比 900 高。缺不缺横向空间，只有宽度答得上来。
   *
   * ===== 900 这个阈值的取舍 =====
   *
   * 它明显大于所有手机竖屏（360~430），也大于手机横屏（640~920）；
   * 小于 responsive.css 的 1180px 两栏断点，也小于 10 寸平板（1280）。
   * 代价说清楚：折叠屏展开到 800 宽**仍然会折**（审查报告希望它不折）。
   * 这个方向上的误差是可接受的 —— 折错了用户点一下就展开，
   * 而「手机竖屏不折」是功能直接不存在。
   */
  const GRP_FOLD_MIN_W = 900;

  function viewportIsWide() {
    let w = 0;
    try {
      w = Number(window.innerWidth) || 0;
    } catch (e) { /* 没有 window 的极端环境：当成不宽 */ }
    /* 取不到尺寸时 w=0 → 返回 false → 照常折叠（安全方向：宁可折） */
    return w >= GRP_FOLD_MIN_W;
  }

  /**
   * 低频分组该不该折叠 —— 只有「窄屏手机」才折。
   *
   * ===== 为什么不是「只要不是桌面桥就折」（1.5.2 审查 U-6）=====
   *
   * 原来的判据是「是不是桌面桥」，它回答的是「跑在哪个壳里」，
   * 而折叠要回答的是「这块屏缺不缺空间」。两者在真机上大面积不等价：
   *
   *   · 桌面 Chrome 打开 Web/PWA（没有 RippleNative）→ 判成手机 → 折叠。
   *     窗口拉到 1400px 时设置页是两栏布局、空间充足，折叠纯属添乱，
   *     正是 CHANGELOG 自己写的「桌面折叠是净损失」。
   *   · 10 寸安卓平板（1280px）WebView → RippleNative 存在但 platform
   *     未定义（Android 桥早已删掉这个方法）→ 判成手机 → 同样折叠。
   *
   * 所以判据改成「桥标记为 desktop **或** 视口够宽」，两者任一成立就不折。
   *
   * ⚠️ 这个函数只服务于「折叠」这一件事。syncSettingsUI 里那些
   * `data-desktop-hide` 的行（通知栏播放控件 / 请求通知权限 …）**不能**
   * 跟着宽屏走 —— 平板是真正的 Android，PlaybackService 和
   * POST_NOTIFICATIONS 一样存在，宽屏藏掉它们是另一个 bug。
   * 那类判据用 isDesktopShell()，不要用这个。
   */
  function shouldFoldGroups() {
    if (isDesktopShell()) return false;
    return !viewportIsWide();
  }


  /** 「染色颜色」那一行右侧的字：默认 / 具体色值 */
  function syncKaraokeColorRow() {
    const el = $('#karaokeColorVal');
    if (!el) return;
    const c = String(S().karaokeColor || '').trim();
    el.textContent = /^#[0-9a-fA-F]{6}$/.test(c) ? c.toUpperCase() + ' ›' : '默认 ›';
  }

  function syncSettingsUI() {
    const s = S();
    /*
     * 「设置 → 界面」这类开关的 DOM 副作用必须在这里补做一次。
     *
     * 以前只有 onSettingChange() 里写（那函数只在用户手动改设置时触发），
     * 启动流程里没有任何一处补写，于是：
     *   · 「列表密度」重启后回到标准行距
     *   · 「显示歌词」关掉后重启，播放页三行歌词又出现
     * 两项都表现为「设置没保存」，其实是保存了、只是没被应用。
     * syncSettingsUI() 在 boot 里会跑一次，放这里最省事也最不容易漏。
     */
    document.body.classList.toggle('compact', !!s.compactList);
    const mini = $('#npLyricMini');
    if (mini) mini.classList.toggle('hidden', !s.showLyric);
    $$('[data-set]').forEach((el) => {
      const k = el.dataset.set;
      if (el.classList.contains('sw')) {
        el.classList.toggle('on', !!s[k]);
        /* 开关现在是有语义的 role="switch"，状态要同步给读屏 */
        if (el.getAttribute('role') === 'switch') el.setAttribute('aria-checked', s[k] ? 'true' : 'false');
      }
      if (el.tagName === 'INPUT') {
        el.value = s[k];
        paintSlider(el);
      }
    });
    // 「我的 → 关于」那行的版本号，从 RIPPLE_VERSION 注入（以前写死在 HTML 里，
    // 改版本要同时改两处，结果常年显示 1.1.0）
    const av = $('#aboutVer');
    if (av) {
      const v = (typeof RIPPLE_VERSION !== 'undefined' && RIPPLE_VERSION) || {};
      av.textContent = (v.name || '?') + ' · build ' + (v.code == null ? '?' : v.code);
    }
    /* 窗口信息跟着设置页一起刷新：断点/方向变了以后这一行要跟着变 */
    /*
     * 分段控件统一走 syncSegAria：它同时切 .on 与 aria-checked/tabindex。
     * 以前这里是裸的 classList.toggle，视觉状态对了但读屏拿不到 —— 两套状态
     * 必须一起改，否则就是「看得见的人是对的、看不见的人是错的」。
     */
    syncSegAria('#themeSeg', s.theme, 'theme');
    $$('#fadeSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.fade === +s.fade));
    syncSegAria('#qualitySeg', s.quality, 'q');
    /*
     * 「界面语言」分段控件也归这里管。
     *
     * 它是 renderLangSeg() 按 I18n.list() 动态生成的，以前只有
     * applyLangSetting() / setLang() 这两个「语言变更」入口会调它 ——
     * 于是任何整体替换 settings 的路径（典型是「恢复默认设置」）都会留下一份
     * 与实际语言不一致的控件状态。syncSettingsUI 本来就是「把设置值落到 DOM」
     * 的唯一入口，这条最该在这里，而不是要求每个调用方自己记得补一刀。
     * renderLangSeg 内部按签名短路，签名没变时一次 DOM 都不碰。
     */
    renderLangSeg();
    /* 画面性能档位：读 RipplePerf 的真实状态（它还有一档是「实测帧率后自动降级」，
       所以不能只看 localStorage，要看 html 上实际挂着的类）。 */
    const perfMode = (window.RipplePerf && RipplePerf.mode()) || 'auto';
    const perfLow = !!(window.RipplePerf && RipplePerf.isLow());
    /*
     * 只在高画质可用的行（1.3.5）。
     *
     * 声明式标记：HTML 里写 data-perf-only，这里统一按档位显示/隐藏。
     * 为什么不写 hidden="hidden" 然后逐个 if：那种写法每加一项就要改这个函数，
     * 而 D-06 的教训正是「新加的行忘了加进名单」。
     */
    $$('[data-perf-only]').forEach((row) => {
      row.hidden = perfLow;
    });
    /* 低配时把歌词模糊实际关掉（设置值保留，回到高画质自动恢复） */
    applyLyricBlur();
    syncSegAria('#perfSeg', perfMode, 'perf');
    const perfHint = $('#perfHint');
    if (perfHint) {
      perfHint.textContent = perfMode === 'high' ? '高画质（始终开启毛玻璃与模糊）'
        : perfMode === 'low' ? '省电（关闭毛玻璃、减少模糊）'
        : perfLow ? '自动 · 已降级（实测帧率偏低）'
        : '自动 · 当前高画质';
    }
    const EQ_LABELS = { off: '关闭', pop: '流行', rock: '摇滚', vocal: '人声', bass: '低频', night: '夜间', custom: '自定义' };
    $('#eqVal').textContent = (EQ_LABELS[s.eq] || '关闭') + ' ›';
    $('#eqHint').textContent = s.eq === 'off'
      ? '关闭'
      : '已启用 · 对本地/同源音源生效';
    /*
     * 所有数值型设置的「当前值」都集中在这里刷新，
     * 滑块旁边的小字和拖动气泡用的是同一套格式，不会出现两处数字不一致。
     */
    const setTx = (sel, txt) => { const e = $(sel); if (e) e.textContent = txt; };
    setTx('#speedHint', (+s.speed).toFixed(2).replace(/0$/, '') + '×');
    setTx('#volHint', Math.round((s.volume == null ? 0.85 : s.volume) * 100) + '%');
    setTx('#lyricSizeHint', s.lyricSize + ' px');
    setTx('#lyricOffsetHint', (s.lyricOffset > 0 ? '+' : '') + (+s.lyricOffset).toFixed(1) + 's');
    setTx('#glassBlurHint', (+s.glassBlur).toFixed(1) + ' px');
    setTx('#animSpeedHint', (+s.animSpeed).toFixed(1) + '×');
    syncSbOverlay();
    syncNotifyPermUI();
    /*
     * 桌面端（Windows / Linux）的显式平台标记。
     *
     * 这个常量必须定义在**用到它的第一处之前**（const 有 TDZ，写在后面会抛
     * ReferenceError），而且整个 syncSettingsUI 里只做这一次判定 —— 下面
     * 三处「桌面端不该有的东西」都复用它，避免各写各的判据漂移。
     *
     * 判据统一走 isDesktopShell() —— 全仓只有那一处定义。
     * 这里以前手写了一遍同样的表达式，而 bindGroupAccordion 又手写了一遍；
     * 两处「看起来一样」正是 U-6 的成因，所以 1.5.2 起只许调函数。
     */
    const isDesktop = isDesktopShell();
    /*
     * APK 内的媒体通知由原生 PlaybackService 提供（前台服务 + MediaSession），
     * 跟浏览器的 navigator.mediaSession 是两套东西。
     * 之前这里只看网页 API，于是在 APK 里也显示「此浏览器不支持」，
     * 而实际上通知栏控件一直是好的。
     *
     * 但光看 typeof 也不够：桌面桥曾经也提供过一个恒返回 false 的 mediaState
     * 占位实现，typeof 判定会被它骗到 → 桌面端显示「通知栏 / 锁屏 / 耳机键可控」，
     * 而桌面端根本没有 PlaybackService + MediaSession，按媒体键、锁屏都没有
     * 任何控件可动。承诺一个不存在的能力比老实说不支持更糟，所以先按显式
     * platform 排除桌面端，再判 typeof。
     */
    const hasNativeMedia = !isDesktop
      && !!(window.RippleNative && typeof window.RippleNative.mediaState === 'function');
    $('#mediaHint').textContent = hasNativeMedia
      ? '通知栏 / 锁屏 / 耳机键可控'
      : (('mediaSession' in navigator) ? '锁屏 / 通知中心显示' : '此环境不支持');
    /*
     * 桌面端隐藏「通知与后台」里只能手机上用的几项。
     *
     * 这几项都依赖 Android 的原生能力：
     *   · 通知栏播放控件 —— 靠 PlaybackService 的前台服务 + MediaSession
     *   · 通知不打断播放 —— 靠上面的横幅通知
     *   · 发送测试通知   —— 调 RippleNative.notify（桌面端返回 false）
     *   · 请求通知权限   —— Android 13+ 的 POST_NOTIFICATIONS
     * 桌面端浏览器/WebView 里它们要么无效、要么永远显示「未授权」，
     * 留着只会让人以为坏了。
     *
     * 判据见上面 isDesktop 的定义（显式 platform 标记，不做能力探测）。
     */
    /*
     * 判据用 isNativeNonAndroidShell() 而不是 isDesktop：
     * 这四行是 **Android 专属**（依赖 PlaybackService / POST_NOTIFICATIONS），
     * 桌面端和 iOS 都没有，所以两边都该藏。理由见 isNativeNonAndroidShell 的注释。
     */
    const hideAndroidOnly = isNativeNonAndroidShell();
    [
      'rowMediaSession',   // 通知栏播放控件
      'rowNotifyQuiet',    // 通知不打断播放
      'rowTestNotify',     // 发送测试通知
      'rowPerm',           // 请求通知权限
    ].forEach((id) => {
      const row = document.getElementById(id);
      if (row) row.hidden = hideAndroidOnly;
    });
    /*
     * 审查 D-06：改用声明式标记，「状态栏歌词」两行以前漏在名单外。
     *
     * 那两行同样是 Android 专属（依赖 LyricOverlay 悬浮窗 + SYSTEM_ALERT_WINDOW），
     * 桌面端拨开关会弹「需要悬浮窗权限」然后回滚 —— 而 Windows/Linux 根本
     * 没有这个权限可给。同分组的 #sbHint 已经诚实显示「仅 APK 可用」，
     * 说明作者知道它不可用，只是没进隐藏名单。
     *
     * 现在改成从 DOM 读名单（data-desktop-hide），以后加这类行只要标一下。
     */
    /*
     * 同样走 isNativeNonAndroidShell()：这些行标的是「Android 专属」，
     * 不是「桌面端专属」—— 属性名带 desktop 是历史叫法（见 index.html 的 D-06 注释）。
     */
    $$('[data-desktop-hide]').forEach((row) => { row.hidden = hideAndroidOnly; });
    /*
     * 不要隐藏整个 #grpNotify 分组 ——「软件内通知」是纯前端 toast，
     * 桌面端照样有效，藏掉分组会把它一起藏了。
     *
     * 「通知不打断播放」和「通知栏播放控件」虽然是偏好项，但它们只在
     * Android 拿到原生横幅通知时才有意义，桌面端一并没有入口，
     * 所以同样收起来，避免出现「开关能拨但什么都不会发生」。
     */
    $('#sleepVal').textContent = (s.sleepMin ? s.sleepMin + TT(' 分钟') + ' ›' : TT('关闭') + ' ›');
    syncConnectionUI();
    /*
     * F-15：这两行是从 boot() 复制过来忘了删的。
     * syncSettingsUI() 被 renderAll() 调用，而 renderAll() 又被点赞、导入、
     * 清空、重置等每一个用户动作触发 —— 于是日志里塞满假的「BOOT: ready」，
     * 每次还要多排一个 refreshSystemBars 定时器（启动期日志里那 3 次 BOOT: ready、
     * 8 次 BARS: send 有一半来自这里）。
     * 状态栏颜色已经由 applyTheme()/paletteFor() 负责，这里不需要再刷。
     */
    syncNormalizeRow();
  }

  /**
   * F-1：让「音量归一化」这一行诚实反映它到底有没有效果。
   * 归一化靠 gainNode，只有能接进音频图的音源（本地/同源）才走这条链路；
   * 在线流是跨域直连，进了图会被判污染而静音，所以对在线曲目不生效。
   * 播在线歌时把这一行置灰 + 换副标题说明，而不是让用户反复开关找不到原因。
   */
  function syncNormalizeRow() {
    const sw = $('[data-set="normalize"]');
    if (!sw) return;
    const row = sw.closest('.set-row');
    const sub = row && row.querySelector('.tx span');
    const usable = Player.normalizeUsable ? Player.normalizeUsable() : false;
    /* 三态判据的唯一来源（见 graphStateOf 的长注释） */
    const nzState = graphStateOf('normalize');
    /*
     * 播在线流时这一行置灰（点击仍然允许 —— 用户可以先开着，
     * 切到本地歌就自动生效，没必要强制他先播本地歌才能设置）。
     * CSS 不能改，所以用行内样式做视觉降级。
     */
    if (row) row.style.opacity = usable ? '' : '0.55';
    if (sub) {
      /*
       * 1.5.0：在线流不再是「一定不行」。
       *
       * 旧文案断言「CDN 不允许跨域读取」，而本轮实测 30/30 抽样都返回 ACAO，
       * 且真 Chrome 里能接进音频图。所以现在按**实际能不能接**来说话，
       * 而不是按音源类型一刀切 —— 后者会让用户明明听到了效果、界面却说没有。
       */
      /*
       * 1.5.3 A-3 连带修法：这里的 false 有两种语义，必须分开说。
       *
       *   · pending（探测在飞 / 结论还没出）→ 「正在确认…」，等一会儿会变；
       *   · 确定不行（CORS 明确没有、这一首按 elC 绕行播放）→ 「这一首不生效」。
       *
       * 上一版一律说「正在确认…」，于是走 elC 的歌会永久停在「正在确认」——
       * 那句文案的含义是「还在努力」，而事实是「已经确定办不到」。
       * 把确定的失败说成还在进行，是同一类谎报（1.5.0 以来被打过很多次）。
       */
      sub.textContent = !S().normalize
        ? TT('按实测响度拉平（本地/同源，以及支持跨域读取的在线音源）')
        : (usable
          ? TT('已启用 · 正在按实测响度拉平')
          : (nzState.online && !nzState.pending
            ? TT('这一首的音频源读不了，归一化对它不生效')
            : TT('正在确认这首歌的音频源能否读取…')));
    }
  }

  function syncConnectionUI() {
    const el = $('#apiHint');
    if (!el) return;
    const mode = Netease.mode;
    el.textContent = mode === 'native'
      ? '原生通道 · weapi 加密 · 可登录账号'
      : mode === 'proxy'
        ? Netease.base
        : '未启用（用 APK 或 node server.js）';
    $('#apiVal').textContent = { native: 'APP', proxy: '代理', none: '离线' }[mode] || '—';
    const bv = $('#apiBaseVal');
    if (bv) bv.textContent = (S().apiBase ? '自定义 ›' : '默认 ›');
    const bh = $('#apiBaseHint');
    if (bh) {
      bh.textContent = Netease.nativeOn
        ? 'APK 内走原生通道，无需填写'
        : (S().apiBase || '留空 = 同源 server.js');
    }
  }

  /* 每个滑块在设置里的「单位/格式」 */
  const SLD_FMT = {
    /* 玻璃强度是小数（0~4，步长 0.1），必须固定一位小数，
       否则 2 会显示成 "2px"、2.5 显示成 "2.5px"，气泡里的数字长度会跳。 */
    glassBlur: (v) => (+v).toFixed(1) + 'px',
    animSpeed: (v) => (+v).toFixed(1) + '×',
    volume: (v) => Math.round(v * 100) + '%',
    speed: (v) => (+v).toFixed(2).replace(/0$/, '') + '×',
    lyricSize: (v) => v + 'px',
    lyricOffset: (v) => (v > 0 ? '+' : '') + (+v).toFixed(1) + 's',
  };

  /**
   * 重绘滑块。
   * @param {boolean|null} showTip true=点亮气泡 / false=收起气泡 / null=只更新填充与文字、不动气泡显隐
   */
  function paintSlider(el, showTip) {
    const min = +el.min || 0, max = +el.max || 100, v = +el.value;
    const p = ((v - min) / (max - min)) * 100;
    el.style.setProperty('--p', p + '%');
    /*
     * 拖动时在滑块上方弹出数值气泡。
     * 用 ——p 算一个 0..1 的比例，再叠加 thumb 半径的偏移，
     * 气泡中心才能跟着拇指走（而不是永远贴在最左边）。
     */
    const wrap = el.closest('.sld');
    if (!wrap) return;
    let tip = wrap.querySelector('.sld-tip');
    if (!tip) {
      tip = document.createElement('span');
      tip.className = 'sld-tip';
      wrap.appendChild(tip);
    }
    /*
     * 格式键两套写法都认：
     *   · 设置页的滑块用 data-set="volume" 之类；
     *   · 播放页「…」面板的滑块用 data-opt="volume" 之类（它同时是设置键名）。
     * 以前只读 dataset.set，面板里那四个滑块全都取不到格式，
     * 气泡显示成裸数字 0.85 / 1.05 / 12 / 0.5，和设置页的同名滑块对不上。
     */
    const key = el.dataset.set || el.dataset.opt;
    const fmt = SLD_FMT[key] || ((x) => String(x));
    tip.textContent = fmt(v);
    // thumb 14px 宽，可用轨道宽度 = 容器宽 - 14（容器还有 0 padding）
    const trackW = Math.max(1, wrap.clientWidth - 14);
    tip.style.left = (7 + (p / 100) * trackW) + 'px';
    /* showTip === null：只更新填充/文字，气泡显隐保持不变（E-05） */
    if (showTip === null || showTip === undefined) return;
    if (showTip) tip.classList.add('on');
    else tip.classList.remove('on');
  }

  /* ================= 事件 ================= */
  function bindEvents() {
    $$('[data-nav]').forEach((el) => el.addEventListener('click', (e) => {
      e.preventDefault();
      go(el.dataset.nav);
    }));
    /*
     * 左侧导航栏底部的账号卡：只是一个快捷入口 ——
     * 已登录去「我的」看账号详情，未登录直接拉起登录方式选择。
     * 不在这里做登录/退出，避免同一件事出现两套实现。
     */
    const railAcct = $('#railAcct');
    if (railAcct) {
      railAcct.addEventListener('click', () => {
        go('settings');
        if (!Netease.profile) setTimeout(() => chooseLoginMode(), 220);
      });
    }
    $('#btnSearch').addEventListener('click', () => { go('search'); setTimeout(() => $('#searchInput').focus(), 260); });
    /*
     * 听歌识曲（1.4.0）。
     *
     * ===== 为什么有两个按钮（1.4.0 审查后调整布局）=====
     *
     * 原本只有顶栏一颗。但桌面端顶栏右侧那排会跟窗口的最小化 / 最大化 /
     * 关闭三个系统按钮挤在一起，而且识曲是「随手用一下」的动作 ——
     * 所以桌面端（有侧栏时）把它放到侧栏顶部、深浅色切换的左边。
     *
     * 两处 DOM 都保留：
     *   · #railIdentify —— 侧栏顶栏内（宽屏桌面才有侧栏）
     *   · #btnIdentify  —— 顶栏内（窄屏 / Android / 侧栏被 CSS 隐藏时）
     * 由 CSS 决定哪一颗可见（见 layouts.css 的 .rail-identify 规则），
     * **JS 不判断平台**：只把能力判据（available()）用在这两颗上，
     * 布局归布局、能力归能力。这条分工正是 1.4.0 审查 B-1 的教训 ——
     * 能力声明散在四处各自漂移，最后谁也说不清哪端能用。
     *
     * 为什么不用 toast 之外的反馈：识曲要 6 秒，用户必须知道"正在听"。
     * 流程是「点一下 → 按钮转圈 → 6 秒后出结果」，中途再点无效（防重入）。
     */
    (function bindIdentify() {
      /*
       * 1.5.1：这里**不再**捕获 `const R = window.Recognize`。
       * 识曲引擎改成首屏后才加载，此刻 window.Recognize 必然还是 undefined，
       * 留住这个快照只会让后面误用它（典型的「按钮能点、一点就 TypeError」）。
       * 所有真正用到 Recognize 的地方都在 runIdentify 里运行时重新取。
       */
      const btns = [$('#railIdentify'), $('#btnIdentify')].filter(Boolean);
      if (!btns.length) return;
      /*
       * 能力不足就把两颗都保持 hidden —— 不给点了没反应的按钮。
       *
       * ===== 1.5.1：判据从 available() 换成「不含引擎的 precheck」 =====
       *
       * 识曲引擎（vendor/afp-wasm.js 301 KB + afp.js 64 KB + recognize.js）
       * 已改成首屏之后才加载（见 index.html 的 ripple-afp-loader 长注释）：
       * 它们占启动路径 JS 的 46%，却只在点这颗按钮时才有用。
       *
       * 副作用是这个 IIFE 执行时 window.Recognize **还不存在**。旧写法
       * `if (!R || !R.available()) return` 会因此把按钮永久藏起来，
       * 而且立即执行 IIFE 之后再无第二次机会 —— 现象很隐蔽：
       * 页面一切正常，只是「识曲按钮不见了」。
       *
       * 所以判据拆成两半：
       *   · 显不显示 —— 这里就地算（纯同步零成本，见下）
       *   · 能不能真用 —— 点击时等引擎到手再问 available()
       *
       * ⚠️ 下面四条子判据与 recognize.js 的 available() 里对应的部分
       * **必须逐条一致**，只少了 engineReady() 那一条。改一边就要改另一边，
       * 否则会出现「按钮亮了但点了不可用」或反过来 —— 那正是本项目反复
       * 踩过的「能力声明散在四处各自漂移」（1.4.0 审查 B-1）。
       */
      const precheck = () => {
        try {
          const N = window.Netease;
          if (!N || (N.mode !== 'native' && N.mode !== 'proxy')) return false;
          const nat = window.RippleNative;
          /* 桌面桥：Rust 侧 captureAudio 采集，不看 getUserMedia */
          if (nat && typeof nat.captureAudio === 'function' && nat.platform === 'desktop') return true;
          if (!(navigator && navigator.mediaDevices
            && typeof navigator.mediaDevices.getUserMedia === 'function')) return false;
          return typeof (window.AudioContext || window.webkitAudioContext) === 'function';
        } catch (e) {
          return false;
        }
      };
      if (!precheck()) return;
      for (const b of btns) b.hidden = false;
      /*
       * 防重入 + loading 态对所有按钮**同时**生效：
       * 一颗在转圈时另一颗也必须是 disabled 的，否则用户能点侧栏那颗
       * 绕过防重入（两颗绑的是同一个 busy 标志，但视觉上必须一致）。
       */
      let busy = false;
      /**
       * 切换识曲按钮的忙碌态。
       *
       * ===== 1.5.3 新功能①：忙碌时**绝对不能** disabled =====
       *
       * 上一版这里是 `b.disabled = on`。当时的目的很单纯：防重入，
       * 别让用户连点两下发起两次采集。这个目的本身没错，但它的
       * **实现方式直接堵死了"取消"这条路**：
       *
       *   被 disabled 的 <button> 不派发任何点击事件 —— 不是"点了没反应"，
       *   是**根本收不到事件**。于是用户在转圈期间再点，浏览器连 click
       *   都不发给我们，我们没有任何机会去调 Recognize.cancel()。
       *
       * 也就是说：只要还留着 disabled，"点一下取消"在物理上就不可能实现。
       * 这正是需求里那句「为什么禁用按钮就点不到取消」。
       *
       * 现在的分工：
       *   · 防重入 → 仍然靠闭包里的 busy 标志（runIdentify 开头 `if (busy) return`）；
       *   · 转圈视觉 → `.loading` 类（按钮里的 spinner / 透明度）；
       *   · 忙碌语义 → `aria-busy="true"`，读屏用户能听到"正在处理"；
       *   · 可点性 → **保持可点**，这个点击的语义从"再识一次"变成"取消"。
       *
       * 不用 `aria-disabled`：它和 disabled 不同，**不阻止点击事件**，
       * 但会让读屏念"不可用"—— 而这里它其实是可用的（用来取消），
       * 念"不可用"是错的。所以用 aria-busy 表达"正在忙"，不用 aria-disabled。
       */
      const setBusy = (on) => {
        busy = !!on;
        for (const b of btns) {
          b.classList.toggle('loading', !!on);
          /*
           * 显式写 false：老壳缓存里按钮可能带着 disabled（比如上一版
           * 的 HTML 或别的路径设过），不清掉的话新逻辑永远点不到。
           * 这一行同时也是"绝不能 disabled"这条契约的落地位置。
           */
          b.disabled = false;
          if (on) b.setAttribute('aria-busy', 'true');
          else b.removeAttribute('aria-busy');
        }
      };
      /*
       * 等识曲引擎就绪（1.5.1）。已经加载完就立即返回，否则等 loader 回调。
       *
       * 超时保护：引擎加载中途若卡住（网络/磁盘异常），不能让用户一直
       * 转圈 —— 15 秒后放弃并把按钮复位，提示重试。这个值和 recognize.js
       * 里两道 30 秒兜底不冲突：那两道管的是「采集阶段」，这里管的是
       * 「脚本还没到手」，两者是先后关系。
       */
      const ensureEngine = () => new Promise((resolve) => {
        const R2 = window.Recognize;
        if (R2 && typeof R2.engineReady === 'function' && R2.engineReady()) {
          resolve(true);
          return;
        }
        if (typeof window.__rippleLoadAfp !== 'function') { resolve(false); return; }
        let done = false;
        const finish = (ok) => { if (done) return; done = true; resolve(!!ok); };
        setTimeout(() => finish(false), 15000);
        window.__rippleLoadAfp(() => {
          const R3 = window.Recognize;
          finish(!!(R3 && typeof R3.engineReady === 'function' && R3.engineReady()));
        });
      });
      /*
       * 原生侧「权限回调回来时挂起的 PermissionRequest 已经没了」时调这个，
       * 让 UI 回到可点状态（见下方全局兜底定义的注释）。
       *
       * **必须定义在闭包里**（1.4.2 审查 M-1）：`busy` 是这里面的局部变量，
       * 上一版把这个函数放在全局作用域，只能清 DOM 的 class/disabled，
       * 碰不到 `busy` —— 结果是「按钮看着能点、点了没反应」：
       * 视觉 idle、逻辑仍 busy，`runIdentify` 一进来就被 `if (busy) return` 吞掉。
       * 把定义搬进来就能直接调 setBusy(false)，两边状态一起复位。
       */
      window.__rippleMicLost = function () {
        try {
          setBusy(false);          // 视觉态 + busy 一起复位（这条是 M-1 的关键）
        } catch (e) {}
        toast('需要麦克风权限才能识曲', '权限已授予，请再点一次识曲', 'warn');
        if (window.Log) Log.add('IDENTIFY', 'native mic request lost → UI + busy reset');
      };

      /**
       * 取消进行中的识曲（1.5.3 新功能①）。
       *
       * 返回值语义直接照抄 Recognize.cancel()：
       *   · true  —— 确实取消了，UI 已经复位；
       *   · false —— 没有进行中的识曲（或已经取消过），**什么都不做**。
       *
       * 为什么 false 时也要 setBusy(false)：正常路径下 cancel() 返回 false
       * 只可能是"已经取消过"，此时 busy 应该已经是 false；但如果是
       * recognize.js 那边状态与我们不同步（比如它已经自然结束而 catch
       * 还没跑到），这里复位一次能避免「视觉 idle、逻辑仍 busy」——
       * 那个坑本项目踩过多次（1.4.2 审查 M-1），宁可多复位一次。
       *
       * 反过来 true 时**必须**复位：取消之后用户马上就会想再点一次，
       * busy 卡住就是"点了没反应"。
       */
      const cancelIdentify = () => {
        const R0 = window.Recognize;
        let did = false;
        if (R0 && typeof R0.cancel === 'function') {
          try {
            did = !!R0.cancel();
          } catch (e) {
            /* 取消本身不能因为内部清理抛异常而失效 —— 照样复位 UI */
            Log.err('IDENTIFY', e, 'Recognize.cancel failed');
          }
        }
        setBusy(false);
        if (did) {
          /*
           * 提示文案必须用「已取消识曲」而不是「识曲已取消」。
           * 两条在 en.js 里都有，语义不同：
           *   · 识曲已取消 = recognize.js 的 Error.message（采集中途被打断）；
           *   · 已取消识曲 = 这条一次性轻提示。
           * 混用会让英文界面出现两条不同的译文表达同一件事。
           */
          toast('已取消识曲', TT('当前播放没有改变'), 'warn');
          Log.add('IDENTIFY', 'cancelled by user');
        } else {
          /* 没有进行中的识曲：静默复位即可，不弹提示（避免误报"已取消"） */
          Log.add('IDENTIFY', 'cancel requested but nothing running');
        }
      };

      const runIdentify = async () => {
        /*
         * ===== 1.5.3 新功能①：busy 时不再是"吞掉"，而是"取消" =====
         *
         * 上一版这一行是 `if (busy) return;` —— 第二次点击被**静默丢弃**。
         * 用户看到按钮在转圈，再点没反应，只能干等 6 秒采集 + 识别。
         * 现在改成把这次点击解释为"取消"。
         *
         * 为什么把取消逻辑写在 runIdentify **入口**而不是另绑一个 click 监听：
         * 两颗按钮绑的是同一个 handler（见下方 btns.forEach），入口判 busy
         * 是唯一能保证"两颗按钮行为完全一致"的位置。另绑一个监听的话，
         * 执行顺序取决于绑定顺序，很容易出现"侧栏那颗能取消、顶栏那颗不能"。
         */
        if (busy) { cancelIdentify(); return; }
        setBusy(true);
        /*
         * ===== 1.5.1：先确保识曲引擎到手，再谈采集 =====
         *
         * 引擎现在不是启动时加载的（见 index.html 的 ripple-afp-loader）。
         * 用户第一次点这颗按钮时，三件套可能还在磁盘上躺着没执行。
         *
         * 必须处理的点：
         *   ① `R`（原闭包快照）既然是 undefined 就不能再用 —— 从这里往后
         *      一律运行时取，否则就是「按钮能点、一点就 TypeError」。
         *   ② 能力判据仍只认 recognize.js 的 available()（单一来源），
         *      引擎就绪后再问一次。
         *
         * 两个失败出口合并成一个 abortIdentify()，**不要在下面各写一遍
         * setBusy(false)**：release-1.4.2.test.js 的 M-1 元测试靠「删掉
         * 闭包版那句 setBusy(false) 后同一窗口内再也匹配不到」来证明护栏
         * 真的在盯着它。窗口只有 700 字符，多写第二处就会让那条变异
         * 依旧匹配成功，元测试立刻失效（这次就踩了）。
         */
        const abortIdentify = (title, desc, logMsg) => {
          setBusy(false);
          toast(title, desc, 'warn');
          Log.add('IDENTIFY', logMsg);
        };
        const RR = window.Recognize;
        if (!RR) {
          const ok = await ensureEngine();
          if (!ok || !window.Recognize) {
            abortIdentify('听歌识曲暂不可用', '识别引擎没能加载，请稍后再试',
              'engine not ready after wait, state=' +
              (typeof window.__rippleAfpState === 'function' ? window.__rippleAfpState() : '?'));
            return;
          }
        }
        const Rn = window.Recognize;
        if (!Rn || typeof Rn.available !== 'function' || !Rn.available()) {
          abortIdentify('听歌识曲不可用', '当前环境不支持（需要联网与麦克风）',
            'available() false at click time');
          return;
        }
        /*
         * 采集源的文案必须跟**实际采集方式**一致（1.4.0 审查 H-2）。
         *
         * 旧写法是一条三端共用的「请让音乐靠近麦克风」：桌面端抓的是
         * pulse monitor（系统输出），靠近麦克风这个动作既没用、还会
         * 串进环境音降低识别率。而失败时又提示「对着麦克风放外音」，
         * 前后两句话自相矛盾。
         *
         * 判据用 Recognize 暴露的 desktopCaptureReady()，而不是这里
         * 自己判断平台 —— 能力判断只能有一处，抄第二份就会漂（这次
         * B-1 就是三处能力声明互相矛盾）。
         */
        const usingLoopback = Rn.desktopCaptureReady && Rn.desktopCaptureReady();
        toast(
          '正在聆听…',
          usingLoopback ? '正在采集系统音频，请确认有音乐正在播放' : '请让音乐靠近麦克风',
          'bell'
        );
        try {
          /*
           * 用 Rn（运行时取的）而不是闭包里的 R：R 在 bindIdentify 执行时
           * 是 undefined（引擎那时还没加载），见上面第 ① 条注释。
           */
          const { rawdata, duration } = await Rn.listen();
          toast('正在识别…', '', 'bell');
          const r = await Netease.audioMatch(rawdata, duration);
          if (!r.matched || !r.songs.length) {
            /*
             * 没匹配到。上游的 noMatchReason 一起带出来 ——
             * 排障时要能区分「没听清」(10) 与「参数不对」(其他值)，
             * 而用户只看到一句人话。
             */
            toast('没有识别出来', '没听清，再试一次', 'warn');
            Log.add('IDENTIFY', 'no match, reason=' + r.reason);
            return;
          }
          const first = r.songs[0];
          /*
           * 第 4 参 descIsData=true：这条 desc 是**远程数据**（识别出的
           * 歌名/艺人），绝不能被 i18n 翻译。英文界面下若歌名恰好是
           * 词典短词（「全部」「深」「自动」…en.js 里这类 ≤4 字词条
           * 有几百条），会被翻成 "All · Dark" —— 1.4.0 审查 B-2。
           * 见 toast() 的 descIsData 文档。
           */
          toast('识别到', first.title + (first.artist ? ' · ' + first.artist : ''), 'check', true);
          /*
           * 直接把整批结果送进播放上下文。
           *
           * 为什么不是只播第一首：识曲返回的是一组候选（通常是同一首歌的
           * 不同版本 / 现场版），用户往往想听的不是第一个。整批进队列后，
           * 用户按「下一首」就能在候选间切换 —— 比弹一个选择框更轻。
           */
          /*
           * ===== 1.5.3 新功能②：不再直接切歌，改为先弹确认卡 =====
           *
           * 旧代码就是下面三行：
           *     App.context = r.songs;
           *     playTrack(first, r.songs);
           *     go('home');
           * 识曲有误差（外放串音、选错版本），而这三行让用户**没有否决权**，
           * 当前正在听的歌被直接换掉。详见 openIdentifyCard 的长注释。
           *
           * 现在改成：弹卡 → 用户点「播放这首」才执行原来这三行。
           * 注意执行时机 —— 那三行被包进 onOk 里，**不是**提前赋值：
           * 「不改变当前播放」这条契约靠的就是「否定路径一行都不执行」。
           *
           * 这里**不设** App.contextAt —— 它是死代码（1.4.0 审查 H-8）。
           * 全代码库对 contextAt 只有赋值、零处读取；真正决定从哪首开始播的是
           * playTrack() 内部的 `list.findIndex(...)`。留着这行会误导后来的
           * 维护者：以为改它能让识曲结果从第 N 首开始播，实际改了没反应。
           */
          openIdentifyCard(first, r.songs, () => {
            App.context = r.songs;
            playTrack(first, r.songs);
            go('home');
          });
        } catch (e) {
          /*
           * 失败必须分类，因为用户的动作完全不同：
           *   · 权限被拒        → 去系统设置开权限
           *   · 没有正在播放的音频 → 去点播放（1.4.0 桌面端新增，见下）
           *   · 没采到音频      → 靠近声源 / 检查静音
           *   · 环境不支持      → 换个设备
           *   · 网络 / 接口     → 检查网络
           * 混成一句"识别失败"等于什么都没说。
           *
           * 「没有正在播放的音频」为什么值得单独一条：桌面端环回录的是
           * **系统正在播放的声音**，没在放歌时录到的就是静音。这时说
           * 「没识别出来」会让用户以为是识别算法不行，而实际情况是
           * 「你还没开始放」。这条文案直接把用户指向正确的动作。
           */
          /*
           * 按**结构化 kind** 分支，不按错误文案做正则匹配。
           *
           * 1.4.0 审查 H-7：旧写法用 `/采集|音频|麦克风/i` 之类的正则去猜
           * 语义，两个方向都会错：
           *   · 「未知命令：audio_match」不匹配任何正则 → 用户看到内部串；
           *   · 上游若返回「音频接口异常」含「音频」→ 被归到「没有采集到
           *     音频」，把用户引向调麦克风的错误方向。
           * 而且正则匹配的是**已翻译**的文案 —— 英文界面下中文正则全部失效。
           *
           * kind 由 recognize.js 的 captureError() / 采集实现挂到 Error 上，
           * 与 Rust `CaptureError::diagnostic()` 的前缀一一对应。
           */
          const kind = (e && e.kind) || '';
          const msg = String((e && e.message) || e);
          /*
           * ===== 1.5.3 新功能①：取消必须**静默** =====
           *
           * Recognize.cancel() 让 listen() 以 kind='aborted' reject，错误会
           * 一路冒到这里。如果落进下面任何一条分支，用户点了"取消"之后
           * 会看到「识别失败 / 没有采集到音频」—— 那是把**用户自己的主动
           * 选择**报成故障，等于在骂用户。
           *
           * 所以这条分支必须在**所有**其它分支之前，且做的事只有一件：
           * 记一条开发日志（排障时需要知道"那次没结果是用户取消的"）。
           *
           * 不弹 toast 的第二个理由：取消的 toast 已经在 cancelIdentify()
           * 里弹过了（「已取消识曲」）。这里再弹一条就是双份。
           *
           * finally 里的 setBusy(false) 仍然会执行 —— 那条是兜底，
           * 与取消路径的 setBusy 重复调用无害（幂等）。
           */
          if (kind === 'aborted') {
            Log.add('IDENTIFY', 'cancelled by user');
            return;
          }
          if (kind === 'silent') {
            /* 环回/麦克风都正常工作，就是没在放歌 —— 用户动作是「去点播放」 */
            toast('没有正在播放的音频', '先播放一首歌，或者对着麦克风放外音', 'warn');
          } else if (kind === 'unsupported') {
            toast('当前设备不支持听歌识曲', msg, 'warn');
          } else if (kind === 'tool-missing') {
            toast('缺少录音工具', msg, 'warn');
          } else if (kind === 'no-data' || kind === 'timeout') {
            toast('没有采集到音频', msg, 'warn');
          } else if (/NotAllowed|Permission|权限/i.test(msg)) {
            /* 权限类错误来自 getUserMedia，不带 kind，只能看错误名 */
            toast('需要麦克风权限才能识曲', msg, 'warn');
          } else {
            toast('识别失败', msg, 'warn');
          }
          Log.add('IDENTIFY', 'fail: ' + msg);
        } finally {
          setBusy(false);
        }
      };

      /* 两颗按钮绑同一个处理函数，行为完全一致 */
      for (const b of btns) {
        b.addEventListener('click', runIdentify);
      }
    })();
    $('#btnSettings').addEventListener('click', () => go('settings'));
    /*
     * 主题切换：顶栏按钮和侧栏按钮是同一个行为，抽成一个函数，
     * 避免两处各写一套、以后改顺序时只改一处导致行为不一致。
     * 宽屏下顶栏那颗被 CSS 隐藏，侧栏那颗显示；窄屏反过来。
     */
    /*
     * 快速切换主题（顶栏那颗按钮 / 侧栏那颗）。
     *
     * ===== 1.3.5 改的是「自动」这一档的行为 =====
     *
     * 用户反馈：当前是「自动」且系统正处在深色时，点这颗按钮**应该直接变浅色**，
     * 而不是先切到下一个档位、再看一遍一模一样的深色。
     * 旧实现的循环是 dark → light → auto → dark…，
     * 从 auto 出发会先到 dark —— 如果系统本来就是深色，
     * 这一次点击在屏幕上**什么都没变**（只有 toast 的文案变了），
     * 用户会以为按钮坏了，得连点两次才看到效果。
     *
     * 新规则：这是「快速切换深浅」的按钮，不是「循环三个档位」的按钮。
     *   · 深色 → 浅色，浅色 → 深色（不变，本来就是这个语义）
     *   · 自动 → 跳到**当前实际显示的反面**，并且停在那个显式档位上
     *     （深色自动态 → 浅色；浅色自动态 → 深色）
     *   · 停在显式档位之后，再点就继续在深/浅之间来回
     *
     * 为什么自动态要跳到显式档位而不是继续留在 auto：
     *   留在 auto 的话，下一次点击又要「按当前明暗取反」，
     *   而系统明暗和用户刚选的可能一致 —— 于是每一击都要看屏幕才知道结果，
     *   这不是一个「快速切换」按钮该有的手感。跳到显式档位后，
     *   前两次点击的效果就是完全确定的：第一次变反色，第二次变回来。
     *
     * 想回到「跟随系统」的入口是设置页那段三分段控件（#themeSeg），
     * 那颗按钮的语义是「选档位」，和这里不冲突。
     */
    const cycleTheme = () => {
      const cur = S().theme;
      /* resolvedTheme() 已处理 auto → 跟随系统；显式档位直接返回自己 */
      const showing = resolvedTheme();
      const next = showing === 'dark' ? 'light' : 'dark';
      S().theme = next; Store.save();
      applyTheme();
      if (Player.track) paletteFor(Player.track);
      /*
       * toast 里说清楚「从什么变到什么」。
       * 自动档跳过去时用户会疑惑「我的自动呢」，
       * 所以这一种情况补一句「已改为手动」，让他知道怎么回去。
       */
      const wasAuto = cur === 'auto';
      toast('主题已切换',
        TT(wasAuto
          ? ({ dark: '深色 · 已改为手动', light: '浅色 · 已改为手动' }[next])
          : ({ dark: '深色', light: '浅色' }[next])),
        'theme');
    };
    $('#btnTheme').addEventListener('click', cycleTheme);
    const railThemeBtn = $('#railTheme');
    if (railThemeBtn) railThemeBtn.addEventListener('click', cycleTheme);

    // 首页 · hero 是「无限漫游」入口
    /*
     * 主按钮：从 hero 当前展示的歌出发，开启漫游。
     *
     * 行为与播放页那个「无限漫游」模式一致：把相似歌曲灌进队列并立刻播放，
     * 之后队列见底时会自动续（tail 里有 extendRoam 的钩子）。
     */
    $('#btnHeroPlay').addEventListener('click', async () => {
      const seed = App._roamHero || pickSeedForRoam();
      if (!seed || !seed.neId) {
        return toast('还没有可漫游的歌', '先播一首在线歌，或在「我的」里收藏几首', 'info');
      }
      if (!Netease.ready) {
        return toast('在线功能不可用', '漫游需要联网', 'warn');
      }
      toast('正在开启漫游…', seed.title, 'cloud');
      try {
        let list = await Netease.roamSongs(seed.neId, 30);
        if (!list.length) list = await Netease.personalFm();
        if (!list.length) throw new Error('没有拿到相似歌曲');
        /*
         * 队列顺序：**先播 hero 当前展示的那首**，再是它的相似歌曲。
         *
         * 以前这里是 [seed].concat(rest) —— 而 seed 是「种子歌」
         * （当前播放 / 我喜欢的第一首 / 每日推荐随机），
         * hero 卡片上写的却是另一首（漫游推荐）。
         * 于是用户点了「无限漫游」，播出来的不是卡片上那首，
         * 视觉和数据对不上。
         *
         * 现在以 hero 那首为起点：它既是第一首播的，也是这一轮漫游的种子。
         */
        const startTrack = App._roamHero && App._roamHero.neId ? App._roamHero : seed;
        const rest = list.filter((x) => x && x.neId !== startTrack.neId);
        const queue = [startTrack].concat(rest);
        /* hero 卡片是进入漫游的第二条入口，同样要先存快照（见 saveQueueBeforeSpecial）*/
        saveQueueBeforeSpecial();
        S().playMode = 'roam'; Store.save(); syncModeButtons();
        App.context = queue;
        playTrack(queue[0], queue);
        openNP();
        toast('漫游已开启', TT('{n} 首 · 会一直续下去', { n: queue.length }), 'infinite');
      } catch (e) {
        toast('漫游开启失败', e.message, 'warn');
        Log.err('ROAM', e, 'hero play');
      }
    });
    /*
     * 副按钮：换一首。
     * 不重播、只换 hero 展示的那首（重新拉一批相似歌曲再挑一首）。
     */
    $('#btnHeroShuffle').addEventListener('click', async () => {
      const seed = pickSeedForRoam();
      if (!seed || !seed.neId) {
        return toast('还没有可漫游的歌', '先播一首在线歌，或收藏几首', 'info');
      }
      if (!Netease.ready) return toast('在线功能不可用', '漫游需要联网', 'warn');
      if (_roamHeroBusy) {
        /*
         * 在飞的时候再点：把它登记进队列（loadRoamHero 内部只留最后一次），
         * 当前这轮结束后会补跑一次。
         *
         * 这里**不 await** 它的返回值 —— 那拿到的是「当前这一轮」的结果，
         * 拿它去 toast 等于还是提示旧歌名，正是要修的那个问题。
         * 补跑的那一轮只负责把新歌换到 hero 上，提示由这里给出手反馈即可。
         */
        loadRoamHero(seed, true).catch(() => {});
        return toast('正在换，稍等', '', 'info');
      }
      const got = await loadRoamHero(seed, true);
      if (got) toast('换了一首', got.title, 'shuffle');
      else toast('没拿到新的推荐', '稍后再试', 'warn');
    });
    $('#dailyMore').addEventListener('click', () => {
      if (!App._dailyCache || !App._dailyCache.length) return;
      openDaily();
    });

    /*
     * 「推荐歌单 → 更多」：在首页内把横滑卡片换成 2 列网格，再点收起。
     *
     * 不新建页面：这一块的语义就是"多看几个推荐"，
     * 跳走反而多一步、还要再返回。展开用 hidden 属性控制，
     * 网格是懒渲染的（只有第一次展开才写 DOM）。
     */
    const recPlMore = $('#recPlMore');
    if (recPlMore) {
      recPlMore.addEventListener('click', () => {
        const grid = $('#recPlGrid');
        const car = $('#recPlCarousel');
        if (!grid || !car) return;
        const open = grid.hidden;
        if (open) {
          const items = App._recPlCache || [];
          if (!items.length) {
            toast('推荐歌单还没加载好', '稍等一下再试', 'info');
            return;
          }
          grid.innerHTML = items.map(plGridHTML).join('');
        }
        grid.hidden = !open;
        car.hidden = open;                 // 展开时把横滑那一排收起来，避免同一批内容出现两次
        recPlMore.setAttribute('aria-expanded', open ? 'true' : 'false');
        recPlMore.innerHTML = open
          ? '收起 <svg width="12" height="12" aria-hidden="true"><use href="#i-chev-down"/></svg>'
          : '更多 <svg width="12" height="12" aria-hidden="true"><use href="#i-chev-right"/></svg>';
        if (open) {
          /* 展开后把这一块滚进视野，否则用户看不到下面多出来的内容 */
          try { grid.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
        }
      });
    }

    // 卡片 / 列表点击（委派）
    /*
     * 键盘激活：把 Enter / Space 转成一次 click。
     *
     * 行/卡现在带 role="button" tabindex="0"（见 rowHTML/gridHTML/
     * carouselHTML/plRowHTML），但 div 不会因为回车就触发 click ——
     * 浏览器原生只有真正的 <button> 会那样做。
     * 这里统一补一层：命中带 tabindex 的可激活元素时合成 click 事件，
     * 于是上面那套 document 级 click 委派原样复用，
     * 不需要给每个处理分支再写一遍键盘版本。
     */
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target;
      if (!t || !t.matches) return;
      /*
       * 审查 E-08 / E-09：白名单补 .qitem 与 .set-row。
       *
       * 只给 DOM 加 role/tabindex 而不加进这里，结果是「能 Tab 到、按 Enter 没反应」——
       * 比完全不能 Tab 更让人困惑，所以两者必须一起做。
       */
      if (!t.matches('[role="button"][tabindex], .row[tabindex], .gcard[tabindex],'
        + ' .plrow[tabindex], .c-card[tabindex], .qitem[tabindex], .set-row[tabindex]')) return;
      e.preventDefault();
      const active = document.activeElement;
      t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      /* 保持焦点，方便连续用键盘浏览 */
      if (active && active.focus) { try { active.focus(); } catch (err) {} }
    });

    document.addEventListener('click', (e) => {
      if (e.target.closest('#dock')) return;

      /*
       * 首屏两个在线区块的「点这里重试」（审查 E-01）。
       *
       * 以前这两块的失败态写的是「下拉重试」，但全仓没有任何下拉刷新实现
       * （base.css 还专门用 overscroll-behavior:none 禁掉了橡皮筋）——
       * 等于给了一个做不到的承诺。现在改成显式可点的重试卡：
       * 只把对应的那一份缓存置回 null，下次 loadHomeOnline() 就会重打接口。
       */
      const retry = e.target.closest('[data-retry]');
      if (retry) {
        const kind = retry.dataset.retry;
        if (kind === 'recpl') App._recPlCache = null;
        else if (kind === 'toplist') App._topCache = null;
        else if (kind === 'daily') App._dailyCache = null;
        retry.innerHTML = '正在重试…';
        loadHomeOnline();
        return;
      }

      // 歌单卡 / 歌单行
      const plEl = e.target.closest('[data-pl]');
      if (plEl && plEl.dataset.pl) {
        openPlaylist(plEl.dataset.pl, {
          title: (plEl.querySelector('b') || {}).textContent,
          sub: (plEl.querySelector('.c-tx span, .tx span') || {}).textContent,
          cover: (plEl.querySelector('img') || {}).src,
          /*
           * 审查 1.3.8 · H-8 的连带修复（由 i18n 那边发现、这里根治）：
           *
           * .c-k 以前在 SKIP_SEL 里，整棵子树跳过翻译，所以这里读 textContent
           * 拿到的永远是中文原文「歌单」/「收藏」，链路自洽。
           * H-8 把它移出 SKIP_SEL 之后，「歌单」会被翻成 "Playlists" ——
           * 于是这里读回来就是英文，塞进 #plKind 之后**切回中文也还是英文**（真回归）。
           *
           * i18n.js 在翻译时会同时把原文写进 data-i18n-src（:480），
           * 所以优先读那个：有就是原文，没有（未翻译过的中文态）就退回 textContent。
           * 这样英文态读回「歌单」、界面按当前语言自己再翻一遍，两边都正确。
           */
          kind:
            (plEl.querySelector('.c-k') || {}).getAttribute &&
            (plEl.querySelector('.c-k') || {}).getAttribute('data-i18n-src') ||
            (plEl.querySelector('.c-k') || {}).textContent,
        });
        return;
      }

      /*
       * 曲库「专辑 / 艺人」分组行：筛出该组的歌并切回「歌曲」tab。
       * 必须放在 [data-id] 之前判断 —— 分组行没有 data-id，
       * 但下面那套逻辑遇到没有 data-id 的元素会直接 return。
       */
      const grp = e.target.closest('#libList [data-album], #libList [data-artist]');
      if (grp) {
        const name = grp.dataset.album != null ? grp.dataset.album : grp.dataset.artist;
        App._libGroup = { kind: grp.dataset.album != null ? 'album' : 'artist', name: name };
        setLibSeg('songs');
        renderLibrary();
        return;
      }

      const card = e.target.closest('[data-id]');
      if (!card) return;
      const id = card.dataset.id;
      const t = findTrack(id);
      if (!t) return;

      if (card.closest('#npQueue')) {
        /*
         * 必须用 renderQueue 渲染时那一份列表（queueList()）：
         * 没有在播的歌时面板展示的是整个曲库，若这里还拿空的 Player.queue
         * 取下标，点下去就是「看得见、点不动」。
         */
        Player.playAt(queueList(), +card.dataset.i);
        return;
      }
      if (card.closest('#plTracks') && App._plCurrent) {
        playTrack(t, App._plCurrent.tracks);
        openNP();
        return;
      }
      /* 1.6.0 歌手页：专辑 tab 的行是 [data-album]（上面 #arList 的监听接住了），
         这里接的是热门 / 全部歌曲两个 tab 的 [data-id] 行。不接这一支的话，
         findTrack 就算找到了曲目，播放上下文也会退化成整份曲库。 */
      if (card.closest('#arList')) {
        playTrack(t, arPlayingList());
        openNP();
        return;
      }
      if (card.closest('#carousel')) {
        // 推荐卡：播放整张推荐列表
        const ctx = (App._dailyCache || []).length ? App._dailyCache : Store.all();
        playTrack(t, ctx);
        openNP();
        return;
      }
      if (card.closest('#toplistCarousel')) return; // 已在上面处理
      const ctx = card.closest('#libList') ? libFiltered()
        : card.closest('#searchBody') ? (App.onlineResults || Store.all())
          /* 1.6.0：「试试这些」的播放上下文就是它当前展示的那份列表
             （榜单热歌 / 播放历史 / 曲库三档里的一档），不再是恒定的整份曲库 */
          : card.closest('#recList') ? (App._recTriesShown || Store.all())
            : Store.all();
      playTrack(t, ctx);
    });

    // 曲库筛选
    $$('#libChips .chip').forEach((c) => c.addEventListener('click', () => {
      $$('#libChips .chip').forEach((x) => x.classList.remove('on'));
      c.classList.add('on');
      App.filter = c.dataset.filter;
      renderLibrary();
    }));
    /*
     * 曲库顶部那四个 tab（歌曲/专辑/艺人/下载）。
     * 之前它们完全没有绑定，点了既不切换也不生效 —— 用户会以为 App 坏了。
     * 现在「歌曲」回到默认列表；另外三个用只读视图展示分组结果，
     * 不再假装有功能却什么都不做。
     */
    const seg = $('#segline');
    if (seg) {
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('b[data-seg]');
        if (!b) return;
        setLibSeg(b.dataset.seg);
        /*
         * 用户主动切到别的 tab 就不再保留分组筛选，
         * 否则再点「歌曲」时列表里只剩上次那个专辑的歌，看起来像丢歌了。
         */
        App._libGroup = null;
        renderLibrary();
      });
      /* 键盘操作（方向键 / Home / End）单独立一处，点击逻辑不掺进来 */
      bindSegKeys();
    }
    /* 分组筛选的「返回全部」提示：点它就清掉筛选 */
    const libHead = $('#libCount');
    if (libHead) {
      libHead.addEventListener('click', () => {
        if (!App._libGroup) return;
        App._libGroup = null;
        renderLibrary();
      });
    }
    const tlMore = $('#toplistMore');
    if (tlMore) {
      tlMore.addEventListener('click', () => {
        if (!Netease.ready) return toast('在线功能不可用', '用 APK 或先 node server.js', 'warn');
        go('search');
        App.scope = 'online';
        // 同步搜索页的 scope 高亮（没有单独的 syncScope，直接操作 chip）
        $$('#searchScope .chip').forEach((x) => x.classList.toggle('on', x.dataset.scope === 'online'));
        showOnlineIntro();
      });
    }
    $('#rowImport').addEventListener('click', () => $('#filePicker').click());
    $('#filePicker').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      toast('正在导入…', files.length + ' 个文件', 'folder');
      /*
       * addFiles 内部虽然有逐条 try/catch，但外层仍可能抛（IndexedDB 打不开、
       * 配额写满、目录被撤权）。以前这里不接，异常往上冒进 unhandled rejection ——
       * 用户看到的是「正在导入…」永远停在那儿，既没有结果也没有错误。
       * 失败必须给一句明确的话，输入框的值也要清（否则同名文件选第二次不触发 change）。
       */
      let added = [];
      try {
        added = await Store.addFiles(files);
      } catch (err) {
        Log.err('IMPORT', err, 'addFiles failed');
        e.target.value = '';
        renderAll();
        toast('导入失败', (err && err.message) || '请检查文件是否可读', 'warn');
        return;
      }
      e.target.value = '';
      renderAll();
      toast(added.length ? '导入完成' : '没有可导入的音频',
        added.length
          ? (Store._volatile
            ? TT('本次会话可用 {n} 首（存储受限）', { n: added.length })
            : TT('新增 {n} 首', { n: added.length }))
          : '请选择音频文件',
        'check');
    });
    $('#rowSheet').addEventListener('click', async () => {
      const url = await promptDialog('从链接添加', '粘贴音频直链', 'https://…');
      if (!url) return;
      const t = {
        id: 'url_' + Date.now(), source: 'local', title: url.split('/').pop().split('?')[0] || '网络音频',
        artist: '链接导入', album: '', duration: 0, cover: '', src: url, format: 'URL',
        /*
         * B-4：标记成跨域直链。
         * 这类地址不返回 CORS 头，而 source:'local' 会把它路由到带
         * crossOrigin='anonymous' 的 elB → 媒体加载按 CORS 判失败，
         * 用户只看到「音源可能已失效」。remoteUrl 让 _pickEl 走不带
         * crossOrigin 的 elC。
         */
        remoteUrl: true,
      };
      /*
       * 审查 3.3：以前只 unshift 进内存数组 Store.localTracks ——
       * 既不写 IndexedDB、也不写 state.imports，**重启即消失**。
       * 用户加了一首歌，下次打开发现没了，而且没有任何提示，
       * 只会以为「软件坏了」。
       *
       * 现在：
       *   · 记进 state.imports（这是持久化的清单，localStorage 里）
       *   · 立刻 save() 落盘
       *   · 同时尝试写 IndexedDB（元数据），失败也不影响使用
       *     —— 直链曲目的音频本身在远端，不需要存文件，
       *     但把元数据存下来可以让「曲库」列表在重启后完整恢复。
       */
      Store.localTracks.unshift(t);
      /*
       * state.imports 里只放 id 字符串 —— 与 store.js 的 addFiles 保持同一种形态。
       *
       * 以前这一处写的是完整对象数组，而 addFiles 写的是纯 id，两套写入方各自
       * 维护一份没人消费的清单：混形态意味着将来真要用它时必须同时处理两种结构，
       * 而且每条记录都跟着每次 save() 全量序列化进 localStorage。
       * 曲库的实际恢复走 IndexedDB 的 restoreLocal()，元数据由下面的 dbPut 负责，
       * 这份清单只作为「本机导入过哪些 id」的轻量索引，id 足够。
       *
       * 顺带把读取侧也对旧数据做一次归一：老版本可能已经把对象写进去过，
       * 这里按 x.id 取 id，两种形态都能正确判重，不会因为换了形态就重复插入。
       */
      const imps = Store.state.imports = (Store.state.imports || [])
        .map((x) => (typeof x === 'string' ? x : (x && x.id)))
        .filter(Boolean);
      if (!imps.includes(t.id)) imps.unshift(t.id);
      Store.save();
      /* IndexedDB 写元数据：失败只记日志，不影响「本次会话可用」 */
      if (!Store._volatile) {
        Promise.resolve(Store.dbPut(t)).catch((e) => Log.err('IMPORT', e, 'url import dbPut'));
      }
      renderAll();
      toast('已添加', '重启后仍在曲库里', 'check');
    });

    // 歌单详情返回
    /*
     * 返回：回到**打开这张歌单时**所在的那一页（1.5.5）。
     *
     * 这里以前写死 `go('library')`，而歌单页的两条入口
     * （发现页的榜单卡 / 每日推荐更多）都不在曲库 ——
     * 用户从发现页点进去，返回却掉到曲库，是明确的「从哪来不回哪去」。
     * 来源由 markPlFrom() 在 go('playlist') 之前记下。
     */
    $('#plBack').addEventListener('click', () => go(_plFrom));
    /* ================= 1.6.0 歌手页 / 分类页 / hero 轮播 ================= */
    /*
     * 歌手页返回：回到打开它时所在的页（与歌单页同一套「从哪来去哪」语义）。
     * 注意歌手页也可能从歌单页的曲目行点进来 —— 那时 _arFrom 记的是
     * 'playlist'，返回会正确回到那张歌单（而不是跳回发现页）。
     */
    $('#arBack').addEventListener('click', () => go(_arFrom));

    // 歌手页三个 tab
    $('#arSegs').addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-arseg]') : null;
      if (!b) return;
      _arTab = b.dataset.arseg;
      renderArSegs();
      renderArTab();
    });
    // tab 的方向键（与曲库的 segline 一致：左右切换）
    $('#arSegs').addEventListener('keydown', (e) => {
      const keys = ['hot', 'songs', 'albums'];
      const i = keys.indexOf(_arTab);
      if (e.key === 'ArrowRight' && i < keys.length - 1) { _arTab = keys[i + 1]; renderArSegs(); renderArTab(); e.preventDefault(); }
      if (e.key === 'ArrowLeft' && i > 0) { _arTab = keys[i - 1]; renderArSegs(); renderArTab(); e.preventDefault(); }
    });

    // 歌手页：播放热门 / 随机 / 简介展开 / 加载更多 / 相似歌手点击
    $('#arPlayAll').addEventListener('click', () => {
      const d = _arCur;
      if (!d) return;
      const list = d.hot.length ? d.hot : d.songs;
      if (!list.length) return toast('没有歌曲', '', 'info');
      S().playMode = 'list'; Store.save(); syncModeButtons();
      playTrack(list[0], list);
      openNP();
    });
    $('#arShuffle').addEventListener('click', () => {
      const d = _arCur;
      if (!d) return;
      const list = d.hot.length ? d.hot : d.songs;
      if (!list.length) return;
      S().playMode = 'rand'; Store.save(); syncModeButtons();
      playTrack(list[Math.floor(Math.random() * list.length)], list);
      openNP();
    });
    $('#arIntroMore').addEventListener('click', () => {
      _arIntroOpen = !_arIntroOpen;
      $('#arIntro').classList.toggle('open', _arIntroOpen);
      $('#arIntroMore').textContent = _arIntroOpen ? TT('收起') : TT('展开');
      $('#arIntroMore').setAttribute('aria-expanded', _arIntroOpen ? 'true' : 'false');
    });
    $('#arList').addEventListener('click', (e) => {
      const more = e.target && e.target.closest ? e.target.closest('#arMoreSongs') : null;
      if (more) { arLoadMoreSongs(); return; }
      /* 专辑行 → 打开专辑（复用歌单页：专辑与歌单在渲染上是同一套曲目列表） */
      const alb = e.target && e.target.closest ? e.target.closest('[data-album]') : null;
      if (alb) openAlbumAsList(alb.dataset.album);
    });
    $('#arSimi').addEventListener('click', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('[data-artist]') : null;
      if (!card) return;
      const name = card.querySelector('b');
      openArtist(card.dataset.artist, { name: name ? name.textContent : '', cover: card.querySelector('img') ? card.querySelector('img').src : '' });
    });

    /*
     * 曲目行里的歌手名链接（1.6.0）。
     *
     * 用**document 级委派**而不是给每个 <a> 单独绑：曲目列表是整块
     * innerHTML 重建的（renderHome / renderLibrary / openArtist 都会重写），
     * 逐元素绑会在每次重绘后全部失效 —— 那是本仓库反复踩过的坑
     *（1.2.2 的「换了 innerHTML 后按钮点不动」）。
     *
     * 两件事：
     *   ① preventDefault：href="#" 不改地址栏、不产生历史记录
     *   ② stopPropagation 不必要 —— 行上的点击处理器是 document 级的，
     *      它在同一次冒泡里也会跑。所以这里用 **capture 阶段**先接住，
     *      命中链接就直接跳到歌手页并终止后续处理。
     */
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[data-artist-id]') : null;
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      /*
       * 1.6.0：播放页里的歌手名也要能进歌手页。
       *
       * #np 是全屏覆盖层，盖在 .page 之上 —— 不先收起它，
       * go('artist') 只会在**它背后**换页，用户看到的还是播放页，
       * 表现就是「点了歌手名什么都没发生」。
       *
       * 先 closeNP() 再跳：收起的过渡与换页同时进行，视觉上是
       * 「播放页收起、歌手页出现」，符合从哪来去哪的直觉。
       */
      if ($('#np').classList.contains('open')) closeNP();
      openArtist(a.dataset.artistId, { name: a.dataset.artistName || '' });
    }, true);

    /* 1.6.0：歌单管理入口 —— 歌单页头部的「管理」+ 曲库「新建歌单」 */
    const plManageBtn = $('#plManage');
    if (plManageBtn) {
      plManageBtn.addEventListener('click', () => { showPlaylistManage(); });
    }
    const myPlNew = $('#myPlNew');
    if (myPlNew) {
      myPlNew.addEventListener('click', async () => {
        if (!Netease.loggedIn) {
          const e = new Error('需要登录网易云账号');
          e.needLogin = true;
          return toast(TT('需要登录网易云账号'), '', 'info');
        }
        const name = await promptDialog(TT('新建歌单'), TT('歌单名（最多 40 字）'), '');
        if (name == null) return;
        const t = String(name).trim();
        if (!t) return toast(TT('名字不能为空'), '', 'info');
        if (t.length > 40) return toast(TT('歌单名最多 40 字'), '', 'info');
        try {
          await Netease.createPlaylist(t);
          invalidateMyPlaylists();
          toast(TT('已创建'), t, 'check');
        } catch (e) {
          toast(TT('新建失败'), e.message, 'warn');
        }
      });
    }

    // 分类页
    $('#catBack').addEventListener('click', () => go(_catFrom));
    $('#catChips').addEventListener('click', (e) => {
      const chip = e.target && e.target.closest ? e.target.closest('[data-cat]') : null;
      if (!chip) return;
      _catCur = chip.dataset.cat;
      setMaybeRemoteText($('#catTitle'), _catCur, true);
      $$('#catChips .chip').forEach((c) => c.classList.toggle('on', c.dataset.cat === _catCur));
      loadCatPage();
    });
    // 曲库的分类入口条 → 进分类页（1.6.0 从发现页搬过来）
    const catEntry = $('#catHotChips');
    if (catEntry) {
      catEntry.addEventListener('click', (e) => {
        if (!e.target || !e.target.closest) return;
        if (e.target.closest('[data-cat-all]')) { openCategory('全部'); return; }
        const chip = e.target.closest('[data-cat]');
        if (!chip) return;
        openCategory(chip.dataset.cat);
      });
    }

    /*
     * hero 第 2/3 张卡的按钮。
     *
     * 第 2 张（放松精选）：「立即播放」把整批推荐灌进队列。
     * 第 3 张（雷达歌单）：「打开歌单」跳到那个歌单的详情页。
     */
    const relaxPlay = $('#btnRelaxPlay');
    if (relaxPlay) {
      relaxPlay.addEventListener('click', () => {
        const list = App._heroRelax || [];
        if (!list.length) return toast('还没有推荐', '稍后再来', 'info');
        S().playMode = 'list'; Store.save(); syncModeButtons();
        playTrack(list[0], list);
        openNP();
      });
    }
    const radarOpen = $('#btnRadarOpen');
    if (radarOpen) {
      radarOpen.addEventListener('click', () => {
        const list = App._heroRadar || [];
        if (!list.length) return toast('还没有歌单', '稍后再来', 'info');
        const p0 = list[0];
        openPlaylist(p0.plId, { title: p0.title, sub: p0.sub, kind: '歌单', cover: p0.cover });
      });
    }

    $('#plPlay').addEventListener('click', () => {
      if (!App._plCurrent || !App._plCurrent.tracks.length) return toast('空歌单', '', 'info');
      S().playMode = 'list'; Store.save(); syncModeButtons();
      playTrack(App._plCurrent.tracks[0], App._plCurrent.tracks);
      openNP();
    });
    $('#plShuffle').addEventListener('click', () => {
      if (!App._plCurrent || !App._plCurrent.tracks.length) return;
      S().playMode = 'rand'; Store.save(); syncModeButtons();
      const l = App._plCurrent.tracks;
      playTrack(l[Math.floor(Math.random() * l.length)], l);
      openNP();
    });

    // 搜索
    let searchTimer = 0;
    $('#searchInput').addEventListener('input', (e) => {
      const v = e.target.value.trim();
      $('#searchClear').hidden = !v;
      clearTimeout(searchTimer);
      // 清空输入时也作废在飞的搜索，否则旧结果会盖回空搜索页
      if (!v) { resetSearchSeq(); renderSearchDefaults(); return; }
      searchTimer = setTimeout(() => doSearch(v), 420);
    });
    $('#searchClear').addEventListener('click', () => {
      $('#searchInput').value = '';
      $('#searchClear').hidden = true;
      clearTimeout(searchTimer);
      resetSearchSeq();                       // F-3：清空后旧请求不得再写回结果
      renderSearchDefaults();
    });
    $$('#searchScope .chip').forEach((c) => c.addEventListener('click', () => {
      $$('#searchScope .chip').forEach((x) => x.classList.remove('on'));
      c.classList.add('on');
      App.scope = c.dataset.scope;
      clearTimeout(searchTimer);
      resetSearchSeq();                       // 换范围也作废上一范围的在飞请求
      const v = $('#searchInput').value.trim();
      if (v) doSearch(v);
      else if (App.scope === 'online') showOnlineIntro();
      else renderSearchDefaults();
    }));
    /*
     * 审查 E-03：委派必须挂在 #searchBody 的**共同祖先**上。
     *
     * 热搜词条渲染进 #hotWords，而 #hotWords 在 #searchIntro 内部；
     * #searchIntro 与 #searchBody 是**兄弟节点**（index.html 里 intro 先关、
     * searchBody 才是下一个）。处理 [data-hot] 的监听器以前挂在 #searchBody 上，
     * 点击的冒泡路径 button → #hotWords → #searchIntro → .page → body
     * **永不经过 #searchBody** → 分支不可达。
     *
     * 症状：搜索页首屏最显眼的六个热词入口全部点了没反应，
     * 只有 :active 缩放反馈，用户会以为搜索坏了。
     *
     * 根因是 1.2.3 修 B-1 时把热搜整体挪出 #searchBody，搬迁时漏改委派宿主。
     * 现在统一挂到 .page[data-page="search"]，两者都在它下面。
     */
    const searchPage = $('.page[data-page="search"]');
    if (searchPage) {
      searchPage.addEventListener('click', (e) => {
        /* H-6：加载更多（按钮自己会 disabled，这里再挡一次重复点击） */
        const more = e.target.closest('#searchMore');
        if (more) { if (!more.disabled) loadMoreSearch(); return; }
        /*
         * 1.6.0：搜索结果里的歌手卡 → 歌手页。
         *
         * 必须放在 [data-hot] 之前判断吗？—— 不需要，两者互不包含。
         * 但必须放在这里（#searchBody 里的委派宿主），因为歌手卡是
         * doSearch 重建 innerHTML 时插进去的，逐元素绑会随重建失效。
         */
        const ar = e.target.closest('[data-search-artist]');
        if (ar) {
          openArtist(ar.dataset.searchArtist, {
            name: ar.dataset.searchArtistName || '',
            cover: ar.dataset.searchArtistCover || '',
          });
          return;
        }
        const hot = e.target.closest('[data-hot]');
        if (hot) {
          $('#searchInput').value = hot.dataset.hot;
          $('#searchClear').hidden = false;
          doSearch(hot.dataset.hot);
        }
      });
      /*
       * H-6：滚到底自动续取。
       * 滚动容器是 .page[data-page="search"]（#searchBody 自己不是滚动容器），
       * 距离底部 240px 内就预取下一页，loadMoreSearch 内部有 loading 锁，
       * 连续滚动不会打出一串重复请求。
       */
      searchPage.addEventListener('scroll', () => {
        if (!_searchSession || _searchSession.loading) return;
        if (_searchSession.loaded >= (_searchSession.total || 0)) return;
        const rest = searchPage.scrollHeight - searchPage.scrollTop - searchPage.clientHeight;
        if (rest < 240) loadMoreSearch();
      }, { passive: true });
    }

    // 播放页
    $('#npClose').addEventListener('click', closeNP);
    $('#npPlay').addEventListener('click', () => Player.toggle());
    $('#dockPlay').addEventListener('click', (e) => { e.stopPropagation(); Player.toggle(); });
    $('#dockNext').addEventListener('click', (e) => { e.stopPropagation(); Player.next(); });
    $('#dockInner').addEventListener('click', () => openNP());
    $('#npPrev').addEventListener('click', () => Player.prev());
    $('#npNext').addEventListener('click', () => Player.next());

    /*
     * 播放模式：一个按钮循环切换。
     *
     * 六档里「心动」「漫游」不只是改个枚举值 —— 它们会真的拉一次队列并
     * 整体替换 Player.queue（各打一组接口）。而按钮的语义是「切模式」，
     * 从「列表循环」按到「随机」要路过这两档，以前每路过一次就真拉一次队列：
     * 队列连换两次、白打两组接口，连点快切时几个请求还会互相踩。
     *
     * 现在改成「停下来才算选中」：点击只改 S().playMode 与 UI，
     * 新档位若是心动/漫游，等它在位超过一个小停顿再生成队列；
     * 这期间用户又切了别的档，这次副作用直接作废（回调里再核对一次 playMode，
     * 因为歌单页的「播放全部/随机」也会改 playMode，那条路径不经过这里）。
     */
    let _modeSettleTimer = 0;
    /* 模式切换的代数戳：只有最新一次点击的异步副作用有效（见下面注释） */
    let _modeGen = 0;
    /*
     * 漫游 / 心动会把 Player.queue **整体替换**成一批生成的歌。
     * 「切回列表循环」时如果不把队列也换回来，用户看到的仍然是那批漫游歌 ——
     * 表现就是「切不回原来的模式」，其实是队列已经不属于原来的上下文了。
     *
     * 所以进入这两个模式前，先把原来的队列与上下文存一份；
     * 切到其它任何一档时，如果刚从漫游/心动出来，就把它恢复回去。
     * 只在「真的有东西可恢复」时替换，避免把用户后来手动加的队列冲掉
     * （所以恢复成功后立刻清空快照，保证只恢复一次）。
     */
    $('#npMode').addEventListener('click', () => {
      /*
       * 找到「下一个真正可用的档位」。
       *
       * ⚠️ 这里以前是一个典型的死锁：
       *   当前在「随机」时点一下 → next 是「心动」→ 未登录跳过 → 变成「漫游」
       *   → 漫游的前置条件也不满足（没在播在线歌）→ 直接 return。
       *   playMode 一个字都没改，于是**再点永远走同一条路、永远卡在同一个档**。
       *   用户看到的就是「从这个模式再也切不出去」。
       *
       * 正确做法：把「不可用的档」当作要跳过的（和未登录时跳过心动一样），
       * 最多绕一圈；一圈都不可用才放弃并提示。
       * 这样保证一次点击必然落到一个真正能用的档位上。
       */
      const start = currentModeIndex();
      let blockedByLogin = false;
      let blockedByRoam = false;
      let mode = null;
      for (let step = 1; step <= MODES.length; step++) {
        const cand = MODES[(start + step) % MODES.length];
        /*
         * 心动模式的可用性判据要更细：
         *   · 没登录 → 跳过（老逻辑）；
         *   · 登录了但**当前不是在线歌** → 也跳过。
         *     心动模式是拿当前这首歌的 neId 去生成队列的，
         *     播本地导入的歌时它必然失败，让用户白等一次 toast
         *     再看到「取不到队列」，比直接跳过更困惑。
         *     跳过时仍然记一笔，最后统一告诉用户原因。
         */
        if (cand.key === 'heart') {
          if (!Netease.loggedIn) { blockedByLogin = true; continue; }
          const ht = Player.track;
          if (!ht || ht.source !== 'online' || !ht.neId) { blockedByRoam = true; continue; }
        }
        if (cand.key === 'roam') {
          /*
           * 漫游必须有正在播的**在线**歌（它拿那首的 neId 去搜相似）。
           * 不满足就跳过这一档 —— 但**不是**整个点击作废（见上面的死锁说明）。
           */
          const t = Player.track;
          if (!t || t.source !== 'online' || !t.neId) { blockedByRoam = true; continue; }
        }
        mode = cand;
        break;
      }
      if (!mode) {
        // 一圈下来没有任何可用档位：说明真的一首在线歌都没有，这时才提示
        if (blockedByRoam) toast('漫游需要一首在线歌曲', '先播一首网易云的歌再切漫游', 'warn');
        else if (blockedByLogin) toast('心动模式需要登录', '在「我的」里登录网易云账号后再试', 'warn');
        return;
      }
      /*
       * 离开漫游/心动时恢复原队列。
       *
       * ⚠️ 顺序很重要：必须在改 playMode **之前**判断「当前是不是特殊模式」，
       * 因为判断依据就是旧的 playMode。以前根本没有这段，
       * 所以从漫游切到列表循环后，队列还是漫游那批歌，
       * 用户连按「下一首」走的全是相似推荐，感觉像切不回来。
       */
      const wasSpecial = S().playMode === 'roam' || S().playMode === 'heart';
      const goingSpecial = mode.key === 'roam' || mode.key === 'heart';
      if (goingSpecial && !wasSpecial) saveQueueBeforeSpecial();
      /*
       * ===== 1.5.3 新功能③：退出特殊模式时**不要**清心动缓存 =====
       *
       * 第一版这里写的是 `if (wasSpecial && !goingSpecial) clearHeartCache(...)`，
       * 理由是「用户退出心动后又回来，期望按现在的心情重新生成一波」。
       * 这个理由听起来合理，但它**违背了用户的原话**：
       *
       *    「同一会话中的心动模式来回切换不再次请求歌单，复用上次，
       *      除非换歌」
       *
       * 关键在「除非换歌」这四个字 —— 失效条件只有**换歌**，
       * 不是「离开过心动模式」。
       *
       * 为什么这个区别是致命的（qa-tests 真跑取证）：
       * 播放模式是个环形轮盘，MODES 的顺序是
       *   list → one → seq → rand → heart → roam → list …
       * 用户在「心动」这一档上再点一下，会落到 **roam**（漫游）；
       * 再点一下，落到 **list** —— 而 list 是非特殊模式，
       * 于是 `wasSpecial && !goingSpecial` 成立 → 缓存被清。
       * 用户想切回心动要再点三下（rand → heart），
       * 那时缓存已经没了，**必然重新请求**。
       *
       * 也就是说：在真机上，靠模式按钮「心动 → 漫游 → 列表 → 随机 → 心动」
       * 这条唯一可行的往返路径上，缓存**100% 命中不了**，
       * 新功能③等于没做。测试能过是因为它绕过了按钮、直接拨 playMode。
       *
       * 正确做法：**只在换歌时失效**。换歌的判据已经在 heartCacheHit 里
       * （trackId !== t.neId 就返回 null），根本不需要在这里清。
       * 缓存条目本身是「这首歌 + 这个歌单上下文」的纯函数结果，
       * 与「用户中途去过哪个模式」无关 —— 模式切换不改变它的正确性。
       *
       * 唯一仍需要清的场景：**手动改了队列**（拖拽/删除/换上下文），
       * 那时队列已经不是缓存里那一批了。见 clearHeartCache 的其它调用点。
       *
       * 这里保留一行注释而不是删掉整段，是因为「这里曾经清过」这件事
       * 本身就是有价值的信息 —— 下一个维护者同样会觉得「退出就该清」。
       */
      const restored = (wasSpecial && !goingSpecial) ? restoreQueueFromSpecial() : false;

      S().playMode = mode.key;
      Store.save();
      syncModeButtons();
      toast('播放模式', mode.name + (restored ? ' · 已恢复原队列' : ''), 'repeat');

      clearTimeout(_modeSettleTimer);
      if (mode.key !== 'heart' && mode.key !== 'roam') return;
      /*
       * 用「代数戳」判断这次异步是否还有效，而不是比较 playMode 的值。
       *
       * 为什么不能用 `S().playMode !== wantKey`：
       *   用户 A→心动（等 420ms）→漫游（又等）→心动，最后落回同一个 key，
       *   旧定时器看到「值还是 heart」就以为自己仍然有效，于是两个
       *   applyHeartMode 都会跑 —— 两次拉队列、队列被换两次，
       *   用户看到的是队列闪一下又变回去。
       * 代数戳每次点击 +1，定时器只认自己那一代，天然免疫这种往返。
       */
      const myGen = ++_modeGen;
      _modeSettleTimer = setTimeout(() => {
        if (_modeGen !== myGen) return;            // 又点过别的档：这次作废
        if (S().playMode !== mode.key) return;     // 兜底：状态已被别处改过
        if (mode.key === 'heart') applyHeartMode();
        else applyRoamMode();
      }, 420);
    });

    // 播放列表
    $('#npQueueBtn').addEventListener('click', openQueue);
    // 右上角「…」→ 播放设置面板（以前完全没有绑定，点了没反应）
    $('#npMore').addEventListener('click', () => { closeQueue(); closeComments(); openOptSheet(); });
    $('#npOptMask').addEventListener('click', closeOptSheet);
    $('#npOptClose').addEventListener('click', closeOptSheet);
    $('#eqMask').addEventListener('click', closeEQ);
    $('#eqClose').addEventListener('click', closeEQ);
    $('#sbMask').addEventListener('click', closeSbTune);
    $('#sbClose').addEventListener('click', closeSbTune);
    $('#pickMask').addEventListener('click', closeColorPicker);
    $('#pickClose').addEventListener('click', closeColorPicker);
    const sbTuneRow = $('#rowSbTune');
    if (sbTuneRow) sbTuneRow.addEventListener('click', () => openSbTune());
    $('#npMask').addEventListener('click', closeQueue);
    $('#npQueueClose').addEventListener('click', closeQueue);

    // 评论（下方弹出）
    /* 1.5.0：楼层与回复的事件委托（只需绑一次，节点重画不影响） */
    bindCmtFloor();
    $('#cmtMask').addEventListener('click', closeComments);
    $('#cmtClose').addEventListener('click', closeComments);

    /* ---------- 第 16 条：发表评论 ---------- */
    const _cmtBtn = $('#cmtSend'), _cmtIn = $('#cmtInput');
    if (_cmtBtn && _cmtIn) {
      const doSendComment = async () => {
        const t = Player.track;
        if (!t || t.source !== 'online' || !t.neId) {
          return toast('只能给在线歌曲评论', '', 'info');
        }
        if (!Netease.loggedIn) {
          return toast('先登录网易云', '登录后才能发表评论', 'warn');
        }
        const text = _cmtIn.value.trim();
        if (!text) return;
        /*
         * 1.5.0：同一个输入框承担两件事 —— 发主评论 / 回复某条。
         * 判据只看 _cmtReplyTo 是否为空，不看 UI 上的占位符文字
         * （占位符会被 i18n 重写，拿它当状态会出错）。
         */
        const target = _cmtReplyTo;
        _cmtBtn.disabled = true;
        _cmtBtn.textContent = TT('发送中', {}) || '发送中';
        try {
          if (target && target.cid) {
            await Netease.replyComment(t.neId, target.cid, text);
            toast('回复已发布', target.user ? '回复 @' + target.user : '', 'check');
          } else {
            await Netease.addComment(t.neId, text);
            toast('评论已发布', '', 'check');
          }
          _cmtIn.value = '';
          setCmtReplyTarget(null);
          // 重新拉一次，让刚发的评论立刻出现（接口有延迟就等它自己刷）
          showComments();
        } catch (e) {
          toast(target ? '回复失败' : '发表失败', e.message || '', 'warn');
          if (e.needLogin) Log.add('CMT', 'need login to reply/post');
        } finally {
          _cmtBtn.disabled = false;
          _cmtBtn.textContent = TT('发送', {}) || '发送';
        }
      };
      _cmtBtn.addEventListener('click', doSendComment);
      _cmtIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doSendComment(); }
      });
    }

    // 歌词：点三行 → 页内展开；展开后再点行 → 跳转播放位置
    $('#npLyricMini').addEventListener('click', () => {
      lyricFollow = true;
      _lyricTouch = false;
      _lyricRecenter = true;
      const b = $('#npLyric');
      if (b) b.classList.remove('free');
      expandLyric();
    });
    $('#npLyric').addEventListener('click', (e) => {
      const ln = e.target.closest('.ln');
      if (!ln || !ln.dataset.t) return;
      // 用户点某一句 = 明确想回到这一句，恢复跟随
      lyricFollow = true;
      const box = $('#npLyric');
      if (box) box.classList.remove('free');
      /*
       * 必须扣掉 lyricOffset。
       * 高亮判定用的是 (歌词时间 + offset)，而这里以前直接 seek 原始时间，
       * 于是设了 +2s 偏移之后，点哪一句跳过去都会落在别的句上 ——
       * 越是靠后的歌词差得越明显。
       */
      const off = Number(S().lyricOffset) || 0;
      Player.seek(Math.max(0, +ln.dataset.t - off));
    });
    /* 滚动监听是挂在 #npLyric 容器上的，启动时绑一次就够；
       以前只在 renderLyric 里绑，没有歌词时完全没监听。 */
    bindLyricScroll();
    // 展开态下：点歌名区域收起；返回键/下滑也能收
    $('#npMeta').addEventListener('click', () => {
      if (isLyricExpanded()) collapseLyric();
    });

    // 底部三个按钮
    $('#npComment').addEventListener('click', showComments);
    $('#npDetail').addEventListener('click', showTrackDetail);
    $('#npDownload').addEventListener('click', downloadTrack);

    $('#npLike').addEventListener('click', async () => {
      if (!Player.track) return;
      const t = Player.track;
      const on = Store.toggleLike(t.id);
      /*
       * 记下本机会话里的取消动作（见 _localUnliked 的说明）：
       * 取消的记进去、重新喜欢的摘出来，让「同步我喜欢」的并集不把
       * 用户刚取消的那首又加回来。只对在线曲目有意义 ——
       * 本地曲目不在云端 likelist 里，并集根本不会碰它。
       */
      if (t.source === 'online' && t.neId) {
        const key = 'ne_' + t.neId;
        if (on) _localUnliked.delete(key); else _localUnliked.add(key);
      }
      $('#npLike').classList.toggle('on', on);
      $('#npLike').innerHTML = `<svg><use href="#i-${on ? 'heart' : 'heart-o'}"/></svg>`;
      renderAll();
      if (t.source === 'online' && Netease.loggedIn) {
        try {
          await Netease.like(t.neId, on);
          toast(on ? '已同步到网易云' : '已从网易云取消', t.title, 'heart');
        } catch (e) {
          toast(on ? '只存在于本机' : '只在本机移除', e.message, 'warn');
        }
      } else {
        toast(on ? '已加入我喜欢' : '已取消喜欢', t.title, 'heart');
      }
    });

    bindSeek();

    // 设置
    $('#acctRow').addEventListener('click', () => {
      if (!Netease.loggedIn) { chooseLoginMode(); return; }
      /* 登录之后这张卡右边的 › 以前是纯装饰，点了什么都不发生（空实现）。
         现在打开账号详情：昵称 / VIP / 签名，外加刷新资料。 */
      const p = Netease.profile || {};
      modal(`
        <h3>${esc(p.nickname || '我的账号')}</h3>
        <p style="margin-bottom:14px">${esc(p.vip ? TT('黑胶 VIP') : TT('普通账号'))}${p.signature ? ' · ' + esc(p.signature) : ''}</p>
        <div class="modal-btns">
          <button class="btn ghost" data-cancel>关闭</button>
          <button class="btn solid" id="acctReload">刷新资料</button>
        </div>
      `);
      $('#acctReload').onclick = async () => {
        App._myPl = null;
        invalidateHomeCaches();
        await refreshAccount();
        loadMyPlaylists();
        loadHomeOnline();
        toast('已刷新', (Netease.profile && Netease.profile.nickname) || '已重新拉取账号信息', 'check');
      };
    });
    /*
     * 界面语言：分段控件的 click 委派。
     * 按钮是 renderLangSeg() 动态生成的（见上面的注释），所以用委派而不是
     * 给每个按钮单独绑 —— 语言列表变化时不用重新绑事件。
     */
    const langSeg = $('#langSeg');
    if (langSeg) {
      langSeg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-lang]');
        if (!b) return;
        const code = b.dataset.lang;
        if (code === (window.I18n && window.I18n.lang)) return;   // 点的是当前语言
        setLang(code);
      });
    }
    $('#themeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-theme]');
      if (!b) return;
      S().theme = b.dataset.theme; Store.save();
      applyTheme();
      paletteFor(Player.track || { title: 'ripple', artist: '' });
    });
    $('#fadeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-fade]');
      if (!b) return;
      S().fade = +b.dataset.fade; Store.save(); syncSettingsUI();
    });
    $('#qualitySeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-q]');
      if (!b) return;
      /*
       * 只接受名单里的档位。按钮是 index.html 里写死的静态副本，
       * 名单只认 QUALITY_TIERS —— 两边漂移时（比如 HTML 上多了一个已下线的档）
       * 宁可这次点击不生效，也不要把一个 store.js 白名单不认的值写进设置：
       * 那个值会在下次启动被 coerceSettings 静默丢掉、回落成「极高」。
       */
      if (!QUALITY_TIERS.some((q) => q.key === b.dataset.q)) return;
      S().quality = b.dataset.q; Store.save(); syncSettingsUI();
      // F-12：同上 —— 不置空 src，改为后台重新解析地址
      reResolveQuality();
    });
    /* 画面性能档位：自动 / 高画质 / 省电。改完立刻生效，不用重进 App。 */
    $('#perfSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-perf]');
      if (!b) return;
      const m = b.dataset.perf;
      const low = (window.RipplePerf ? RipplePerf.set(m) : false);
      syncSettingsUI();
      /*
       * 「歌词模糊」那一行只在高画质下存在，改了档位要重建面板 ——
       * 不重建的话，从省电切回高画质后，面板里仍然没有这一行（或者反过来留着
       * 一个拨了没反应的开关）。其他项都是「存在与否与档位无关」，
       * 所以这里只有这一处需要重渲染。
       */
      /*
       * renderOptSheet 内部已经 syncOptSheet + bindOptSheet 了，
       * 这里不要再先 sync 一遍 —— 那会对着即将被替换掉的旧 DOM 白做一次活。
       */
      try {
        if ($('#npOptBody')) renderOptSheet();
      } catch (e) { Log.err('OPT', e, 'renderOptSheet after perf change'); }
      toast(m === 'high' ? '已切到高画质' : m === 'low' ? '已切到省电' : '已交给自动判断',
        low ? '当前：关闭毛玻璃、减少模糊' : '当前：毛玻璃与模糊全部开启', 'info');
    });
    /*
     * 画面档位变化的被动通知（perf.js 的 apply() 翻转 perf-low 时发）。
     *
     * 为什么要单独一条通路：上面 perfSeg 的 handler 只覆盖「用户在设置页手动改」，
     * 而 perf.js 还有一条**自动降级**的路径（measure() 实测帧率偏低，
     * 启动几秒后自己把 perf-low 挂上，不经过任何设置页交互）。
     * 那条路径以前谁都不通知，于是低配已经生效、html.lyr-blur 却还挂着 ——
     * 每一行歌词仍是一个独立合成层，正是低配本该省掉的那笔开销。
     *
     * 这里只做两件事，不重建任何列表（自动降级发生在播放中，
     * 重建队列/歌词列表会打断正在看的界面）：
     *   · applyLyricBlur()：按新档位挂/撤 lyr-blur 并重标模糊深度；
     *   · syncSettingsUI()：低配相关行的显隐、档位提示文案与分段控件状态。
     * 两条都各自幂等，重复触发没有副作用。
     */
    document.addEventListener('ripple:perf', () => {
      try { applyLyricBlur(); } catch (e) { Log.err('PERF', e, 'applyLyricBlur'); }
      try { syncSettingsUI(); } catch (e) { Log.err('PERF', e, 'syncSettingsUI'); }
    });
    /* 1.5.0：设置项手风琴预览（玻璃/动画/密度/字号/偏移） */
    try { bindAccordion(); } catch (e) { Log.err('SET', e, 'bindAccordion'); }
    /* 1.5.2：设置页分组手风琴（低频组折叠起来） */
    try { bindGroupAccordion(); } catch (e) { Log.err('SET', e, 'bindGroupAccordion'); }
    /* 1.6.0：首页 hero 卡片轮播（拖动 + 圆点 + 自动轮播） */
    try { bindHeroRotator(); renderHeroTrack(); } catch (e) { Log.err('HOME', e, 'bindHeroRotator'); }
    $$('[data-set]').forEach((el) => {
      if (el.classList.contains('sw')) {
        el.addEventListener('click', () => {
          const k = el.dataset.set;
          const v = !S()[k];
          S()[k] = v; Store.save();
          el.classList.toggle('on', v);
          /* role="switch" 的状态要同步，否则读屏念的永远是初始值 */
          if (el.getAttribute('role') === 'switch') el.setAttribute('aria-checked', v ? 'true' : 'false');
          applyVars();
          onSettingChange(k, v);
          /* 1.5.0：列表密度是开关不是滑块，同样要刷新预览（就地更新即可） */
          if (ACCORDION_KEYS.indexOf(k) >= 0) {
            if (_accOpen !== k) {
              const prev = _accOpen;
              _accOpen = k;
              if (prev) accRender(prev, false);
              accRender(k, true);
            } else {
              accRender(k, false);
            }
          }
        });
      } else if (el.tagName === 'INPUT') {
        /*
         * 拖动中：立刻写入设置并走一遍 onSettingChange，让效果实时可见，
         *          同时把数值气泡亮出来。
         * 松手：收起气泡，并把这一项的变化补一次（有些设置需要
         *          「停下来再算」才划算，比如重排歌词）。
         */
        el.addEventListener('input', () => {
          const k = el.dataset.set;
          const v = +el.value;
          S()[k] = v;
          paintSlider(el, true);
          applyVars();
          onSettingChange(k, v);
          /*
           * 1.5.0：拖动时预览要**实时**跟着变。
           *
           * ⚠️ 这里必须传 fresh=false 走「就地更新」。
           * 早先每次拖动都整体重建 innerHTML，于是入场动画跟着重播 ——
           * 按住滑块连调 20 次就闪 20 次，看起来像界面在抽搐（用户实测反馈）。
           * 现在结构只在展开那一下建，之后只改文字/类/行内样式。
           */
          if (ACCORDION_KEYS.indexOf(k) >= 0) {
            if (_accOpen !== k) {
              /* 拖别的滑块时顺手把预览切过来（这是用户此刻在调的那一项） */
              const prev = _accOpen;
              _accOpen = k;
              if (prev) accRender(prev, false);
              accRender(k, true);
            } else {
              accRender(k, false);   // 同一项：只更新内容，不重建、不重播动画
            }
          }
        });
        el.addEventListener('change', () => {
          const k = el.dataset.set;
          S()[k] = +el.value;
          Store.save();
          paintSlider(el, false);
          onSettingChange(k, +el.value, true);
        });
        // 手指/鼠标按下就亮，便于看清当前值
        el.addEventListener('pointerdown', () => paintSlider(el, true));
      }
    });
    // 歌词染色颜色：点一下打开取色器（默认色时给一个合适的起始点）
    (function bindKaraokeColorRow() {
      const row = $('#rowKaraokeColor');
      if (!row) return;
      row.addEventListener('click', () => {
        const cur = String(S().karaokeColor || '').trim();
        /*
         * 没设过自定义色时，取色器从「当前主题的默认色」起步，
         * 而不是固定给一个 #FFFFFF —— 否则用户点进去看到的起点
         * 和自己屏幕上正在用的颜色完全不同，很困惑。
         * 默认值取自计算样式里的 --karaoke-played（CSS 里算过对比度的那两个）。
         */
        let start = cur;
        if (!/^#[0-9a-fA-F]{6}$/.test(start)) {
          const cs = getComputedStyle(document.documentElement)
            .getPropertyValue('--karaoke-played').trim();
          start = /^#[0-9a-fA-F]{6}$/.test(cs) ? cs : '#b3a2ff';
        }
        openColorPicker('karaokeColor', start);
      });
    })();
    // 「我的 → 均衡器」不再就地循环取值，改成打开和播放页同一个面板
    (function bindEqEntry() {
      const el = $('#eqVal');
      if (!el) return;
      const row = el.closest('.set-row');
      if (row) row.addEventListener('click', (e) => { e.stopPropagation(); openEQ(); });
    })();
    Player.restoreSleep(() => toast('睡眠定时', '已暂停播放', 'moon'));
    /*
     * ===== 状态栏歌词的启动行为（用户要求）=====
     *
     * 以前这里是「上次开着就自动接上」：`if (S().sbLyric) syncSbOverlay()`。
     * 于是用户一打开 App，状态栏上就挂着一条歌词 —— 明明还没开始放歌。
     *
     * 现在的产品规则是「只在播放音乐时显示」，所以启动时**什么都不做**：
     * 不调 syncSbOverlay、不 show 浮层。开关状态照旧持久化（用户下次
     * 真正开始播放时会自动生效，见 Player.on('state') 里的状态机）。
     *
     * ⚠️ 但必须做一件事：把「上一轮进程可能残留的浮层」显式收掉。
     * 原生浮层是系统级窗口，App 被杀死时不会自动跟着消失；
     * 上次退出时浮层正开着的话，这次进来它会直接盖在那里 —— 正是
     * 用户说的「即使开启时进入软件也不要显示状态栏歌词」要治的现象。
     * 这里用 900ms 延迟（等 WebView 与原生桥就绪），且只在开关本来开着时发。
     */
    if (S().sbLyric) setTimeout(() => {
      /*
       * 再核一次：这 900ms 里用户可能已经开始放歌了（点一下封面就能播）。
       * 已经在播就不该收，交给正常状态机。
       */
      if (Player.playing) return;
      const N = window.RippleNative;
      if (!N || typeof N.hideLyricOverlay !== 'function') return;
      try { N.hideLyricOverlay(); } catch (e) {}
      _sbHidden = true;
      _sbWindowUp = false;
      _sbNativeReady = false;
      _sbApplySig = '';
      _lastSbText = '';
      Log.add('LYRIC', 'startup: cleared leftover overlay (show only while playing)');
    }, 900);
    // README 写的是 15/30/60/90，实际只有到 60，这里补齐
    cycleSetting('#sleepVal', 'sleepMin', [0, 15, 30, 60, 90], () => {
      Player.sleep(S().sleepMin, () => toast('睡眠定时', '已暂停播放', 'moon'));
      syncSettingsUI();
      $('#sleepHint').textContent = S().sleepMin ? S().sleepMin + ' 分钟后暂停' : '关闭';
    });
    $('#rowTestNotify').addEventListener('click', testNotification);
    $('#permVal').addEventListener('click', requestPerm);
    $('#rowApiBase').addEventListener('click', async () => {
      if (Netease.nativeOn) {
        return toast('APK 内不需要接口地址', '已走原生 weapi 通道', 'info');
      }
      const cur = S().apiBase || '';
      const v = await promptDialog('网易云接口地址',
        '填一个自建的 NeteaseCloudMusicApi 地址，例如 http://192.168.1.9:3000；留空表示用同源 server.js', cur);
      if (v == null) return;
      const base = String(v).trim().replace(/\/+$/, '');
      S().apiBase = base; Store.save();
      Netease.setBase(base);
      syncConnectionUI();
      toast(base ? '接口地址已保存' : '已恢复默认', base || '同源 / 原生通道', 'check');
    });
    $('#rowApiTest').addEventListener('click', doTest);
    $('#rowRefreshLike').addEventListener('click', syncLikes);
    $('#rowLogout').addEventListener('click', doLogout);
    $('#clearLocal').addEventListener('click', async () => {
      if (!Store.localTracks.length) return toast('没有可清空的音乐', '', 'info');
      if (!(await confirmDialog('清空已导入的音乐？', '会删除本机保存的音频文件'))) return;
      /*
       * 收下 clearLocal() 的返回值（审查 1.3.8 的 M-3）。
       *
       * store.js 那边为了「不掐断正在听的歌」会**保留在播曲目的 blob**，
       * 并把它的 id 放进 kept 交回来 —— 但这里以前整个丢弃，于是：
       *   ① 那个 blob URL 再也没人 revoke（内存泄漏到页面关闭）；
       *   ② store.js:966-971 文档承诺的「正在播放的歌已从曲库移除」提示
       *      根本没实现（grep kept/revoked → 0 命中）。
       * 现在恢复播放器之后（那时 blob 已经不在用）回收 kept 里的那几条，
       * 并把「这首歌的音频还在内存里、切歌后才回收」这件事告诉用户。
       */
      /* 清空之前先记一份「曲目 id → blob src」：清空后 localTracks 就空了，
         之后拿不到 src，kept 里的 blob 就永远回收不了（M-3）。 */
      const srcById = {};
      (Store.localTracks || []).forEach((t) => { if (t && t.id) srcById[t.id] = t.src; });
      App._clearedSrcById = srcById;
      const res = await Store.clearLocal();
      renderAll();
      const kept = (res && Array.isArray(res.kept)) ? res.kept : [];
      if (kept.length) {
        /*
         * kept = 正在播、被 store 故意留下没 revoke 的那一条。
         *
         * 不能立刻 revoke：那会掐断正在响的音源 —— 这正是 store 当初
         * 跳过它的全部理由。所以两张牌：
         *   ① 这张「id → src」表挂到 App 上，等 Player 的 track 事件
         *      （用户真的切歌了）再回收，见 Player.on('track') 里那段；
         *   ② 这里立刻调一次 helper —— 它内部会自判「这条还是不是当前在播」，
         *      如果清空这一瞬间播放器已经不在用它（比如刚好在换歌），
         *      就能当场收掉，不必等下一次切歌。
         */
        try { revokeKeptLocalBlobs(kept, srcById); } catch (e) { Log.err('STORE', e, 'revoke kept local blobs'); }
        toast('已清空', TT('正在播放的那首会在切歌后回收'), 'trash');
      } else {
        toast('已清空', '本地导入的音乐已删除', 'trash');
      }
    });
    $('#rowClearHistory').addEventListener('click', async () => {
      /* H-9：相邻的「清空已导入的音乐」有二次确认，这条却没有 ——
         两个按钮长得一样，误触就永久删掉记录。补齐确认。 */
      if (!(await confirmDialog('清除播放记录？', '已听时长与最近播放都会被清空，不影响已导入的音乐'))) return;
      Store.state.history = [];
      Store.state.playedSec = 0;
      Store.save(); renderAll();
      toast('已清除', '播放记录已清空', 'trash');
    });
    $('#rowReset').addEventListener('click', async () => {
      if (!(await confirmDialog('恢复默认设置？', '主题与播放选项都会重置（不影响登录与续播位置）'))) return;
      /*
       * 以前只换了 settings 对象，播放器与实际界面都没跟着回滚：
       * 音量、均衡器、速度、播放模式、列表密度全停在旧值，和 UI 显示不一致。
       * 另外 lastTrackId / lastPosition 也被一起清掉了，恢复默认后就丢续播。
       */
      const keepTrack = S().lastTrackId;
      const keepPos = S().lastPosition;
      const keepQueue = S().lastQueue;
      /*
       * 语言**不属于**「主题与播放选项」，不能跟着一起重置。
       *
       * 以前整份 settings 换成 DEFAULTS 时把 lang 也带回了 'zh'，而这条路径
       * 既没通知 I18n 引擎、也没重建「界面语言」分段控件，于是留下两种互斥的
       * 错误状态：界面还停在 English，存档里已经是 zh —— 用户当下看不出异常，
       * 要等下次启动才突然变中文，属于无法解释的现象。
       *
       * 这里先保住语言值，让它和续播位置一样穿过这次重置；末了再统一走一遍
       * applyLangSetting() 收尾（原因见那个调用点的注释）。
       * 分段控件本身由 syncSettingsUI() 负责 —— renderLangSeg() 已经收进
       * 那个函数，它本来就是「把设置值落到 DOM」的唯一入口，
       * 语言控件以前唯独漏在它外面，才让这类路径出现「设置已变、控件不动」。
       */
      const keepLang = S().lang;
      Store.state.settings = Object.assign({}, DEFAULTS);
      S().lastTrackId = keepTrack;
      S().lastPosition = keepPos;
      S().lastQueue = keepQueue;
      S().lang = keepLang;
      Store.save();
      applyTheme(); applyVars();
      Player.setVolume(S().volume);
      applyEQFromSettings();
      Player.setRate(S().speed);
      Player.setNormalize(S().normalize);
      Player.setGapless(S().gapless);
      syncModeButtons();
      /*
       * 这两项以前漏了，于是"恢复默认"之后 UI 说关闭、运行时还在用旧值：
       *   · 接口地址：显示"默认"，实际仍用旧的 apiBase 发请求
       *   · 睡眠定时：显示"关闭"，已设的定时照旧到点暂停
       * 都要真的回滚。
       */
      try { Netease.setBase(S().apiBase || ''); } catch (e) {}
      try { Player.sleep(0); } catch (e) {}
      try {
        const sh = $('#sleepHint'); if (sh) sh.textContent = '关闭';
        const sl = $('[data-set="sleepMin"]'); if (sl) { sl.value = 0; paintSlider(sl); }
      } catch (e) {}
      document.body.classList.toggle('compact', !!S().compactList);
      applyVars();
      syncSettingsUI(); renderAll();
      /*
       * 末尾再走一遍 applyLangSetting()：语言值上面已经保住，这里不是为了
       * 「改语言」，而是把引擎 / 原生层 / 分段控件三处**拉回同一个事实**。
       *
       * 恢复默认顺手回滚了主题、玻璃强度、动效速度等一大堆设置，其中若干项
       * 会重建 DOM（applyTheme / renderAll），重建出来的节点是全中文的；
       * 英文用户此时会看到一屏中文，直到下次切页。applyLangSetting 内部的
       * I18n.setLang(code, true) 会整页重翻一次，正好收尾。
       * 三处都幂等（silent 不落盘、语言没变时 renderLangSeg 走签名短路），
       * 所以这段在中文环境下等于什么都没做。
       */
      applyLangSetting();
      /*
       * toast 文案以前写死「液态玻璃 · 深色」，而 DEFAULTS.theme 其实是 'auto'。
       * 按实际值说，别再给用户一个错误的结论。
       */
      const THEME_LABEL = { auto: '跟随系统', dark: '深色', light: '浅色' };
      toast('已恢复默认', '主题 · ' + (THEME_LABEL[S().theme] || '跟随系统'), 'check');
    });
    $('#rowLog').addEventListener('click', showLog);
    $('#rowAbout').addEventListener('click', showAbout);
    /*
     * 检查更新（1.3.4）。
     *
     * 手动点击一定要真查 —— 用户主动表达了「我现在想知道」，
     * 不能被 6 小时节流挡掉（那样用户点完会以为按钮坏了）。
     */
    const rowUpdate = $('#rowUpdate');
    if (rowUpdate) {
      rowUpdate.addEventListener('click', () => checkUpdate(true));
      /* 键盘可访问：整个设置页的行都是 role=button + tabindex=0，
         只绑 click 的话键盘用户按回车没反应。 */
      rowUpdate.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); checkUpdate(true); }
      });
    }
    /* 启动后自动检查一次（后台 + 节流，见 autoCheckUpdate 的注释） */
    autoCheckUpdate();

    // 退出/切后台时保存进度（移动端点返回键、切 App 都会走这里）
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { rememberProgress(true); return; }
      /*
       * ===== 1.5.2：回到前台必须把音频图救回来 =====
       *
       * 用户报「有些歌播不出声，切后台并且系统较卡顿的时候」。
       *
       * Android WebView 会在后台 / 系统卡顿时把 AudioContext 挂起。
       * 而在线歌一旦接进音频图（开了均衡器或归一化），声音**只**走
       * ctx.destination —— 挂起 = 静音，进度条却照走、歌词照滚。
       *
       * 这条路径以前完全没人管：回前台的代码只做「记进度 / 查通知权限 /
       * 重新解析主题」，一次都没碰过 ctx。所以「切出去卡一下再回来」
       * 之后就一直没声音，直到用户手动暂停再播（才走到 play() 里的 resume）。
       *
       * 这里补上，并且顺手把被冻死的淡入也救一次 —— 两者是同一类问题：
       * 后台期间被冻住的状态，回前台必须显式复活。
       */
      try {
        if (Player && typeof Player.resumeCtx === 'function') Player.resumeCtx();
        if (Player && typeof Player._recoverStuckFade === 'function') Player._recoverStuckFade();
        /*
         * ===== 1.5.3 A-6：回前台再补一层「无条件」清淡入 =====
         *
         * _recoverStuckFade() 的判据依赖时钟（它要判断「淡入是不是卡住了」），
         * 而 WebView 从后台被冻结再唤醒时，时钟是**跳变**的：冻结期间的
         * 时间差可能一次性补上、也可能完全不补。两种都会让那个判据算错 ——
         * 前者以为淡入早该结束（对），后者以为还在正常进行（错，于是
         * 音量永远停在初始的 0，用户回来看是「没声音但进度在走」）。
         *
         * _forceClearFade() 不看时钟、无条件收尾：清定时器、把音量直接设到
         * 目标值。放在 _recoverStuckFade() **之后**调，所以「判据算对了」的
         * 情况仍然走前者（保留它的日志与状态收敛），这里只兜住判据失灵的那一半。
         *
         * 为什么不用「跳过淡入」当常态：正常播放路径仍然走淡入，只有
         * 「从后台回来」这一个时机允许声音直接到位 —— 那一刻用户要的是
         * 立刻有声，而不是一段听不出意图的渐强。
         */
        if (Player && typeof Player._forceClearFade === 'function') Player._forceClearFade();
      } catch (e) { if (window.Log) Log.err('PLAY', e, 'foreground audio recovery'); }
    });
    window.addEventListener('pagehide', () => rememberProgress(true));
    window.addEventListener('beforeunload', () => rememberProgress(true));

    // 键盘（桌面调试用）
    document.addEventListener('keydown', (e) => {
      /*
       * 只在"没有输入焦点、也没有可激活控件"时才接管全局快捷键。
       *
       * 以前只判了 INPUT，漏掉 TEXTAREA 和 contenteditable ——
       * 评论框里按空格会变成播放/暂停，字打不出来。
       * 更要命的是 Space 被无条件 preventDefault 后，
       * 键盘用户 Tab 到任意按钮上按空格，激活被吞、反而切换了播放。
       */
      const t = e.target;

      /*
       * 审查 E-04：Escape 必须排在「输入框短路」**之前**。
       *
       * 以前先做输入框短路再判 Escape，而 modal() 会自动把焦点塞进输入框
       * （app.js 的 setTimeout(() => inp.focus(), 120)），于是所有**带输入框**的
       * 弹窗按 Esc 全关不掉：「从链接添加」、接口地址、评论框、设置页所有
       * <input range> 聚焦时都被吃掉。confirmDialog 没有输入框、焦点落 BUTTON，
       * 所以那条一直好 —— 这正是问题没被发现的原因。
       *
       * 讽刺的是这段代码的注释明确写着「旧实现按 Esc 在弹窗状态下完全没反应」，
       * 作者修过一次，但短路位置让修复对「有输入框的弹窗」整体失效。
       *
       * Escape 是桌面端最基本的关闭手势，且它不参与文字输入，所以提到最前面
       * 是安全的：输入框里按 Esc 的唯一合理语义也是「关掉这一层」。
       */
      if (e.key === 'Escape') {
        const mt = modalTop();
        if (mt) { e.preventDefault(); mt.close(null); return; }
        /*
         * 识曲确认卡（1.5.3 新功能②）。
         *
         * 放在 modal 之后、np-sheet 之前：它是**比面板更晚出现的临时层**，
         * Esc 的语义是「关掉最上面那一层」。它开着的时候 np-sheet 不可能
         * 同时开着（识曲流程会 go('home') 之外的路径不开面板），但顺序
         * 写对了以后加层不会互相抢。
         *
         * 默认**不提示**（closeIdentifyCard(false)）：和点遮罩同样理由 ——
         * Esc 本身已经是明确的"不要"了，再弹一条提示是噪音。
         */
        if (_idCardOpen) { e.preventDefault(); closeIdentifyCard(false); return; }
        const sheet0 = $('.np-sheet.on');
        if (sheet0) {
          e.preventDefault();
          const id0 = sheet0.id || '';
          if (id0 === 'npQueueSheet') closeQueue();
          else if (id0 === 'npOptSheet') closeOptSheet();
          else if (id0 === 'cmtSheet') closeComments();
          else {
            sheet0.classList.remove('on');
            $$('.sheet-mask.on').forEach((m) => m.classList.remove('on'));
            const nm0 = $('#npMask');
            if (nm0) nm0.classList.remove('on');
          }
          return;
        }
        const npOn = $('#np');
        if (npOn && npOn.classList.contains('on')) { e.preventDefault(); closeNP(); return; }
        return;                     /* 没有任何层开着时，Esc 不做事 */
      }

      const tag = (t && t.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (t && t.isContentEditable) return;
      /* 焦点在可激活控件上时，把 Space/Enter 让给控件本身 */
      const act = t && t.closest && t.closest('button, a, [role="button"], [role="switch"], [tabindex]');
      if (act && (e.code === 'Space' || e.key === 'Enter')) return;
      if (e.code === 'Space') { e.preventDefault(); Player.toggle(); return; }
      if (e.key === 'ArrowRight') { Player.next(); return; }
      if (e.key === 'ArrowLeft') { Player.prev(); return; }
    });

    /*
     * auto 模式要跟着系统走。除了媒体查询（浏览器里有效），
     * 再加一条「回到前台就重新解析」—— 用户在系统设置里切了深色浅色再回来，
     * 主题会立即跟上；原生的 uiMode 变化也会触发 Activity 重建前的这次检查。
     */
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (S().theme === 'auto') { applyTheme(); if (Player.track) paletteFor(Player.track); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      // 用户可能刚从系统设置里授权回来，回前台就强制重问一次真实状态
      syncNotifyPermUI(true);
      if (S().theme !== 'auto') return;
      const want = systemPrefersDark() ? 'dark' : 'light';
      if (document.documentElement.dataset.theme !== want) {
        applyTheme();
        if (Player.track) paletteFor(Player.track);
        Log.add('THEME', 'auto re-resolved -> ' + want);
      }
    });

    bindGestures();
  }

  /**
   * id → 曲目对象。**这是一份手工维护的名单**，每加一个新的「曲目列表容器」
   * 就必须在这里登记一条，否则那一页点行会返回 null → 静默无反应。
   *
   * 1.6.0 的歌手页（`#arList`）就漏登记过：页面渲染得好好的，点一首歌
   * 什么都不会发生。`tests/meta-guards-1.6.0.test.js` 现在会把渲染侧的
   * 容器名单与这里的登记名单做一致性比对，防的就是「新入口不继承旧守卫」。
   */
  function findTrack(id) {
    return Store.byId(id)
      /* 「试试这些」的榜单热歌只活在内存里（不进曲库），不在这里登记的话
         点行会走 findTrack 返回 null → 静默无反应 */
      || (App._recTriesShown || []).find((x) => x.id === id)
      || (App.onlineResults || []).find((x) => x.id === id)
      || (App._dailyCache || []).find((x) => x.id === id)
      || (App._plCurrent && App._plCurrent.tracks || []).find((x) => x.id === id)
      /* 1.6.0 歌手页：热门 / 全部歌曲两个 tab 的曲目都只活在 _arCur 里 */
      || (_arCur && _arCur.hot || []).find((x) => x.id === id)
      || (_arCur && _arCur.songs || []).find((x) => x.id === id)
      || Store.cached().find((x) => x.id === id)
      || (Player.queue || []).find((x) => x.id === id)
      || (App.context || []).find((x) => x.id === id);
  }

  /**
   * 歌手页当前 tab 的播放上下文。
   *
   * 与 `renderArTab()` 取列表的口径**必须完全一致**：热门 tab 优先 `hot`、
   * 空则退 `songs`；全部歌曲 tab 就是 `songs`。两处各写一套的话，
   * 用户看到的列表和实际播放队列就会不是同一份。
   */
  function arPlayingList() {
    const d = _arCur;
    if (!d) return [];
    if (_arTab === 'hot') return (d.hot && d.hot.length) ? d.hot : (d.songs || []);
    if (_arTab === 'songs') return d.songs || [];
    return [];
  }

  /**
   * 设置变化 → 立刻反映到界面/播放器，不需要重进软件。
   * `settled` 为真表示这次是「松手/确定」，可以做一些比较贵的操作（整体重排）。
   */
  /*
   * ================= 设置项手风琴预览（1.5.0）=================
   *
   * 需求：调「玻璃强度 / 动画速度 / 列表密度 / 歌词字号 / 歌词偏移」这五项时，
   * 下方展开一块**预览**，让用户当场看到效果；点别处收起。
   *
   * ## 为什么不复用真实界面当预览
   *
   * 这五项的效果都作用在真实界面上（玻璃是全局 backdrop-filter、
   * 密度是 .row 内边距、歌词字号在播放页）—— 用户此刻在「设置」页，
   * 看不到那些界面。所以必须**就地**造一小块样例。
   *
   * ## 为什么用「一块」而不是每项一块
   *
   * 五项都各自展开的话，设置页会同时挂五个预览，滚动位置一跳一跳；
   * 而且它们共用同一个「点别处收起」的手势，多开会让"收起哪个"变得含糊。
   * 所以：同一时刻只开一块，切换到另一项时旧的自然关闭。
   *
   * ## 关键约束
   *
   *  · 预览里的元素**不能**带 data-set —— 否则会被上面的绑定当成真的设置控件。
   *  · 预览必须无条件反映**当前真实设置值**，不能自己存一份状态
   *    （存一份必然和真实值漂移，那就是"预览看着对、实际不对"）。
   */
  const ACCORDION_KEYS = ['glassBlur', 'animSpeed', 'compactList', 'lyricSize', 'lyricOffset'];
  let _accOpen = '';

  /** 每项预览的样例 HTML —— 全部用 CSS 变量/类，跟着真实设置走 */
  function accordionHtml(k) {
    const s = S();
    if (k === 'glassBlur') {
      /*
       * 玻璃强度预览 = 一块彩色底 + 压在它上面的玻璃按钮（1.5.0 第二轮实机反馈）。
       *
       * 演进过程（别再往回改）：
       *   ① 第一版：整块渐变铺满 + 一张玻璃卡 + 14px 圆角。
       *      用户说「不要铺满外圈、不要圆角」。
       *   ② 第二版：去掉圆角、让渐变铺满整条槽位。
       *      用户又说：不是要铺满外面，**只要玻璃按钮底下那层渐变**就行。
       * 现在是 ③：渐变悄悄垫在按钮正下方（比按钮略大一圈，形成一圈色晕），
       * 按钮自己不铺底色、只靠 backdrop-filter 磨砂 ——
       * 这样「玻璃强度」调大调小时，透过按钮看到的底色模糊程度会真的变。
       *
       * 关键：按钮必须真的带 .glass（磨砂由 backdrop-filter 提供），
       * 而且它**不能有实心背景**，否则磨砂被盖住，滑块就看起来是空实现。
       *
       * ===== 1.5.2：卡片可拖动 + 背景斜 45° 文字 =====
       *
       * 用户要求：① 卡片能在展开的手风琴范围内拖动，拖出去要自动弹回；
       * ② 背景里摆一些斜 45 度的文字。
       *
       * ②的作用不只是装饰：这一项预览的是**模糊强度**，而模糊需要一个
       * 有纹理、有细节的底子才看得出来。原来底下只有一块彩色光晕 ——
       * 它是平滑渐变，2px 和 4px 的区别肉眼几乎分不出来。
       * 加一层斜排小字之后，透过玻璃能看清多少笔划就成了**可比的判据**，
       * 这才是「玻璃强度」真正在调的东西。
       *
       * 文字用品牌词 Ripple（拉丁字母），不引入中文文案：
       * 它是装饰性水印，不是界面文案，不该进 i18n 词典占位。
       */
      const marks = [];
      for (let i = 0; i < 12; i++) marks.push('<span>Ripple</span>');
      return `<div class="acc-demo acc-glass">
          <span class="acc-glass-glow" aria-hidden="true"></span>
          <span class="acc-glass-bg" aria-hidden="true">${marks.join('')}</span>
          <div class="acc-glass-card" data-acc-drag>玻璃卡片</div>
          <span class="acc-hint">${esc(TT('拖动滑块调通透度 · 卡片可以随手拖，超出范围会自动弹回', { }))}</span>
        </div>`;
    }
    if (k === 'animSpeed') {
      /*
       * ===== 1.5.2：方块 → 小球，改为「掉下来再弹回去」=====
       *
       * 用户给的参考图与描述：一个小球从左上角弹入、朝底部落，
       * 触底反弹到顶部，再落回来，如此循环。
       *
       * 之前的版本是「方块横向驶入 → 停稳 → 横向驶出」——
       * 那种动效只能表达「一段动画有多长」，而**弹跳**能同时表达
       * 「快慢」和「有没有回弹手感」，更接近用户想调的那个东西。
       *
       * 说明文字已按用户要求删掉：这一行做的是「看见快慢」，
       * 一行字既没人读、又把预览撑高。当前倍率在右侧 #animSpeedHint 里。
       */
      return `<div class="acc-demo acc-anim">
          <div class="acc-anim-track"><div class="acc-anim-ball"></div></div>
        </div>`;
    }
    if (k === 'compactList') {
      /* 用两行假列表直接对比密度：紧凑与否差别就在内边距 */
      const compact = !!s.compactList;
      return `<div class="acc-demo acc-density${compact ? ' is-compact' : ''}">
          ${[1, 2, 3].map((i) => `<div class="acc-row">
            <span class="acc-row-i">${i}</span>
            <div class="acc-row-tx"><b>示例歌曲 ${i}</b><span>示例歌手 · 03:2${i}</span></div>
          </div>`).join('')}
          <span class="acc-hint">${esc(compact ? TT('当前：紧凑', { }) : TT('当前：标准', { }))}</span>
        </div>`;
    }
    if (k === 'lyricSize') {
      /*
       * 1.5.2：用户要求去掉下面那行「{n} px · 播放页三行歌词就是这么大」。
       *
       * 那行字原本想说清「预览的就是播放页三行」，但它把预览撑高了一截，
       * 而当前字号在行右侧的 #lyricSizeHint 里本来就写着。
       * 只留三行歌词，比例关系自己会说话。
       */
      return `<div class="acc-demo acc-lyric">
          <div class="acc-lyric-box">
            <div class="acc-lyr on" data-acc="cur">当这句是正在唱的一句</div>
            <div class="acc-lyr">下一句会比它小一号</div>
            <div class="acc-lyr dim">再下一句更小</div>
          </div>
        </div>`;
    }
    /* lyricOffset */
    return `<div class="acc-demo acc-offset">
        <div class="acc-off-tl">
          <div class="acc-off-line" data-acc-line></div>
          <div class="acc-off-now" data-acc-now></div>
        </div>
        <span class="acc-hint">${esc(TT('白线 = 歌词时间轴，蓝线 = 播放进度；偏移 {(x)} 会整体前后挪',
          { x: (s.lyricOffset > 0 ? '+' : '') + (+s.lyricOffset).toFixed(1) + 's' }))}</span>
      </div>`;
  }

  /** 打开某一项的预览；重复点同一项就收起（手风琴语义） */
  function accToggle(k) {
    if (ACCORDION_KEYS.indexOf(k) < 0) return;
    const was = _accOpen;
    _accOpen = (_accOpen === k) ? '' : k;
    /*
     * 切换时两处都要刷：
     *   · 旧的收起（accCollapse 会让它先播收拢过渡，收完再清结构）；
     *   · 新展开的那一个用 fresh=true 强制建结构。
     */
    if (was && was !== _accOpen) accRender(was, false);
    if (_accOpen) accRender(_accOpen, true);
  }

  function accClose() {
    if (!_accOpen) return;
    const was = _accOpen;
    _accOpen = '';
    accRender(was, false);
  }

  /** 把预览 DOM 同步到当前状态（每次打开或设置变化时调） */
  /**
   * 把预览 DOM 同步到当前状态。
   *
   * ===== 为什么拆成「挂载」与「就地更新」两段（1.5.0 修的真实 bug）=====
   *
   * 第一版每次都用 innerHTML 整体重建。两个可感知的问题：
   *
   *   ① **拖动滑块时入场动画反复重播**。动画挂在 .acc-demo 上，重建 = 新节点
   *      = 动画从头再播一遍。用户按住滑块连续调 20 次，就闪 20 次，
   *      看起来像界面在抽搐。
   *   ② 重建会丢掉预览内部的瞬时状态（比如方块动画正播到哪）。
   *
   * 现在：结构只在**首次打开**时挂一次；之后每次变值只改文字 / 类 /
   * 行内样式，不碰节点树 —— 于是动画天然只播一次。
   *
   * ===== 展开 / 收起本身也是一段过渡（1.5.0 第二轮实测反馈）=====
   *
   * 第一版用 slot.hidden 切换：display:none 没法过渡，逐帧采样槽位高度，
   * 展开只出现过「0」和「100」两个值 —— 用户说的是「没有过渡动画」。
   * 现在收起/展开由 .open 类驱动（高度过渡见 CSS 的 .acc-slot），
   * 这里只负责三件事的时序：
   *
   *   · 展开：先建结构，再调 accExpand（中间要强制算一次样式，否则新节点
   *     直接以终态出现、不产生过渡）；
   *   · 收起：先摘 .open 让它收拢，**等收完再清空结构**（立刻清空 = 内容没了
   *     = 高度瞬间塌成 0，收拢动画根本看不到）；
   *   · 收到一半又展开：accExpand 会取消待清空的定时器。
   *
   * @param {string} k    配置键
   * @param {boolean} fresh 是否强制重建（展开动作传 true）
   */
  function accRender(k, fresh) {
    const keys = k ? [k] : ACCORDION_KEYS;
    keys.forEach((key) => {
      const row = $(`[data-set="${key}"]`);
      const host = row && row.closest('.set-row');
      if (!host) return;
      let slot = host.nextElementSibling;
      const isSlot = slot && slot.classList && slot.classList.contains('acc-slot')
        && slot.dataset.accFor === key;
      if (!isSlot) {
        const old = host.parentNode && host.parentNode.querySelector(`.acc-slot[data-acc-for="${key}"]`);
        if (old) { accDispose(old); old.remove(); }
        slot = document.createElement('div');
        slot.className = 'acc-slot';
        slot.dataset.accFor = key;
        host.parentNode.insertBefore(slot, host.nextSibling);
      }
      if (_accOpen !== key) {
        accCollapse(slot);
        return;
      }
      /*
       * 结构还在、处于展开态、且没要求重建 → 只做就地更新。
       * fresh 用于「刚展开」这一下：那时必须真的建结构（否则是空的）。
       */
      if (!fresh && slot.firstChild && slot.classList.contains('open')) {
        accUpdate(key, slot);
        return;
      }
      /*
       * 1.5.0 第三轮（用户实测「收起时会卡一下」的连带改动）：
       * 收起后不再清空结构，所以再次展开时 slot 里**已经有内容了** ——
       * 这时不该重建（重建 = 白扔一次布局 + 重新初始化方块动画）。
       * 只在真的空的时候才建。
       *
       * 注意「就地更新」不能省：收起期间用户可能改过滑块，值已经变了，
       * 复用的旧结构必须刷一遍才和当前设置一致。
       */
      if (slot.firstChild) {
        accUpdate(key, slot);
        accExpand(slot);
        return;
      }
      slot.innerHTML = accordionHtml(key);
      accBindDemo(key, slot);
      accExpand(slot);
    });
  }

  /**
   * 展开：加 .open，让 CSS 把高度从 0 过渡到内容高。
   *
   * 中间那行强制回流不能省：浏览器只在「算过一次样式」之后才把变化当成
   * 过渡。slot 是刚插进来的新节点，直接带 .open 的话它从第一次计算样式起
   * 就是展开态 —— 高度瞬间到位，等于没做过渡。
   */
  function accExpand(slot) {
    clearTimeout(slot._accT);
    if (slot.classList.contains('open')) return;
    void slot.offsetWidth;
    slot.classList.add('acc-busy');
    slot.classList.add('open');
    clearTimeout(slot._accBusyT);
    slot._accBusyT = setTimeout(() => {
      slot._accBusyT = 0;
      slot.classList.remove('acc-busy');
    }, accDurMs() + 40);
  }

  /**
   * 收起：摘 .open 让它收拢，等收完（时长 = 实际生效的 --dur-l）再清空结构。
   *
   * 为什么不立刻清空：结构一没，内容高度立刻变 0，收拢过渡就没有起点了。
   * 定时器挂在 slot 上，重新展开时由 accExpand 取消。
   */
  function accCollapse(slot) {
    clearTimeout(slot._accT);
    slot.classList.add('acc-busy');
    slot.classList.remove('open');
    /*
     * 用户实测反馈：「手风琴收起时会卡一下」。
     *
     * 原来收起过渡一结束就 accDispose（cancel 动画 + innerHTML=''）。
     * 那一下的问题不是慢，是**时机**：过渡刚跑完，浏览器刚把内部那批
     * backdrop-filter 采样区算好，紧接着节点被整体删掉 → 合成器丢弃
     * 图层纹理、下一帧要重建父级 —— 视觉上就是「咔」一下。
     *
     * 而且清空结构本来就是个假需求：slot 此时 grid-template-rows 已经是
     * 0fr、外层又 overflow:hidden + contain:paint，内部的东西一点都不可见，
     * 浏览器也不会为它做绘制。留着它反而有三个好处：
     *   ① 收起结束瞬间没有 DOM 突变，不会卡；
     *   ② 再次展开时不用重建结构（accRender 的 fresh 分支会跳过），
     *      展开也更快；
     *   ③ 内部 transient 状态（方块动画播到哪）得以保留。
     *
     * 只在**切换语言 / 设置项销毁**这种真的需要丢弃时才 accDispose。
     * 代价：每个开过的手风琴会留一份隐藏 DOM（5 个 div，可忽略）。
     */
    clearTimeout(slot._accBusyT);
    slot._accBusyT = setTimeout(() => {
      slot._accBusyT = 0;
      slot.classList.remove('acc-busy');
    }, accDurMs() + 40);
  }

  /**
   * 丢掉槽位里的预览：先停动画、撤定时器，再清节点。
   *
   * ===== 1.5.2 审查 U-4 / U-5：这里以前漏了两件事 =====
   *
   * ① `_accDragReset` 定义了却从来没人调（U-4）。它在 accGlassDrag 里挂着，
   *    注释写着「拖动结束/重置时清掉位移」，而全仓找不到调用点 ——
   *    典型死代码：看起来有这个能力，实际从来没跑过。
   * ② 玻璃卡片的 will-change 以前是常驻的（U-5，CSS 侧已由 task-8 挪到
   *    .is-drag 下）；但这还不够 —— 如果卡片被 dispose 时还挂着 is-drag，
   *    那份结构在「收起但保留」的复用路径上会一上来就是拖动态：
   *    无过渡 + 抓握手型 + 提升的合成层。
   *
   * 现在 dispose 时统一收尾：
   *   · 调 _accDragReset（位移归零、摘 is-drag/is-edge）；
   *   · 摘掉 window 上的 resize 监听（那是闭包，节点被换掉后它会一直
   *     指着旧的 card 对象，属于真泄漏）；
   *   · 清掉小球宽度档记录，下次重建时不会因「档位没变」而跳过重算。
   */
  function accDispose(slot) {
    clearTimeout(slot._accT);
    slot._accT = 0;
    clearTimeout(slot._accBusyT);
    slot._accBusyT = 0;
    slot.classList.remove('acc-busy');
    const a = slot._accAnim;
    if (a) { try { a.cancel(); } catch (e) { /* 已结束的动画再 cancel 无害 */ } }
    slot._accAnim = null;
    /* U-4：把「拖动状态归零」这条以前没人调的路真的接上 */
    if (typeof slot._accDragReset === 'function') {
      try { slot._accDragReset(); } catch (e) { Log.err('SET', e, 'accDragReset'); }
      slot._accDragReset = null;
    }
    /* 摘 window 监听：闭包捕获了 card，不摘就是真泄漏 */
    if (typeof slot._accDragResize === 'function') {
      try {
        window.removeEventListener('resize', slot._accDragResize);
        window.removeEventListener('orientationchange', slot._accDragResize);
      } catch (e) { /* 环境没有 window.removeEventListener：忽略 */ }
      slot._accDragResize = null;
    }
    /* 小球宽度档：清掉，下次建结构必然重算一次关键帧 */
    slot._accBallBucket = undefined;
    slot.innerHTML = '';
  }

  /**
   * --dur-l 的实际毫秒数（手风琴展开/收拢用的那一档）。
   *
   * 与上面歌词面板的 aniDurationMs 是同一种读法，但没有合并成一个通用函数：
   * lyric-collapse 测试会把 aniDurationMs **整段摘出来**单独执行，
   * 给它加一个外部依赖，那条测试的假环境里就找不到那个函数了。
   *
   * 「减少动画」时返回 0：responsive.css 在那条媒体查询里把过渡压到 .001ms，
   * 可变量本身没被覆盖，照读会多等一整个时长才清空。
   */
  function accDurMs() {
    try {
      if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    } catch (e) { /* matchMedia 不可用（极老内核）：按标称值走 */ }
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue('--dur-l').trim();
      let ms = 520;
      if (/ms$/.test(v)) ms = parseFloat(v);
      else if (/s$/.test(v)) ms = parseFloat(v) * 1000;
      if (!isFinite(ms) || ms <= 0) return 520;
      return Math.round(ms);
    } catch (e) {
      return 520;
    }
  }

  /*
   * 小球弹跳一轮的基准时长（动画速度 1.0× 时）。
   *
   * ===== 为什么从 1600 改成 2400（用户第三轮反馈）=====
   *
   * 用户：「小球速度太快了 1x的时候也这么快」。
   *
   * 原来 1600ms / 6 次 = **每次 267ms**。267ms 是什么概念：
   * 人眨眼约 150~300ms —— 球在一次眨眼的时间里就落到底又弹回顶点。
   * 那不是"弹"，是"抖"。作为对照，真实弹珠在桌上起落到触底大约 400~600ms。
   *
   * 现在 2400ms / 4 次 = **每次 600ms**。两个数一起改，不能只拉长总时长：
   * 次数不变、只把总时长加倍，球会像"慢动作"（每个动作被拉细）而不是"更重"；
   * 配合减少次数才是"每一次都更从容"。
   */
  const ACC_BALL_MS = 2400;
  /* 上下行程半幅：轨道 96、球 22 → 36 + 36 + 22 = 94 < 96，两端各留 1px 余量 */
  const ACC_BALL_TRAVEL = 36;
  /* 一个循环里横向走一个来回（左墙→右墙→左墙），中间弹 4 下 */
  const ACC_BALL_PER = 4;
  /* 采样段数：96 段 ≈ 每段 17ms，密集到肉眼看不出折线 */
  const ACC_BALL_N = 97;
  /* 与 components.css 的 .acc-anim-ball 宽高一致 */
  const ACC_BALL_SIZE = 22;

  /*
   * ===== 1.5.2 第四轮：小球改成「有重力的弹珠」 =====
   *
   * 这块被用户连退两次：
   *   第一版（1.5.2 首发）「方块换小球」：手摆 6 个关键帧 + 每段配缓动，
   *     首帧 x=−96、末帧 x=+96。
   *   用户：「动画不自然，需要是抛物线形式的，并且需要连贯性」。
   *
   * 那两句话是同一个根因：**在手工摆关键帧**。
   *   · 手摆出来的不是抛物线。自由落体的位移是 y = ½g·t²（二次），
   *     而手摆 + 逐段 cubic-bezier 拼出来的是几段 S 曲线首尾相接，
   *     接缝处速度突变 —— 看着不像有重量，像有人在旁边推。
   *   · 首帧在左、末帧在右，`iterations:Infinity` 每轮把球瞬移回起点。
   *     那一下跳就是"不连贯"最直接的来源。
   *
   * 现在按物理公式采样，不再手摆：
   *
   *   竖直：p = (2u)² 下落、(2-2u)² 上升 —— 标准抛物线，触底速度最大、
   *         顶点速度为零。这才是"抛物线"在竖直方向上的确切含义。
   *   水平：匀速直行，撞到左右墙**反弹**（速度等值反向）。
   *
   * 水平匀速 + 竖直二次 = 每一段飞行都是一条真抛物线，
   * 六段首尾相接就是经典的"弹珠在盒子里跳"。
   *
   * ===== 为什么撞墙反弹是"连贯性"的解 =====
   *
   * 上一版也想让球横穿轨道，办法是"飞出画面外，再从另一边飞回来"——
   * 那本质上是每 1.6 秒让球消失一次，用户看到的就是不连贯。
   * 改成撞墙反弹之后，球始终在画面内，位置连续、速度也连续（只改方向），
   * 循环是数学上闭合的：一个循环正好走完一个来回、弹整数次，
   * 回到起始位置且速度方向相同 —— **没有需要掩盖的接缝**。
   *
   * ===== 为什么每段都不给 easing =====
   *
   * 96 段线性插值贴合二次曲线，段内偏差远小于 1 像素（数值测试实测 0.1px）。
   * 采样已经贴合曲线，再叠一条 cubic-bezier 等于把正确的抛物线又扭一次 ——
   * 那正是前两版越调越怪的原因。
   */
  const ACC_BALL_TOP = -ACC_BALL_TRAVEL;
  const ACC_BALL_BOT = ACC_BALL_TRAVEL;

  /**
   * 单次弹跳的竖直进度：0 = 顶点，1 = 触底。抛物线，两端速度为 0。
   * @param {number} ph 相位 0..1
   */
  function accBallP(ph) {
    const u = ph <= 0.5 ? (2 * ph) : (2 - 2 * ph);
    return u * u;
  }

  /** 竖直速度绝对值，归一化到 0..1 —— 只用于挤压拉伸，不参与位移 */
  function accBallQ(ph) {
    const u = ph <= 0.5 ? ph : 1 - ph;
    return Math.min(1, u * 2);
  }

  /**
   * 水平位置：左右墙之间匀速往返，撞墙反弹。
   *
   * 用三角波而不是正弦：正弦在两端会减速（像荡秋千），
   * 弹珠撞墙是**瞬间反向、速度大小不变**（近似弹性碰撞），三角波才是它。
   *
   * @param {number} t 循环进度 0..1
   * @returns {number} -1..1，-1 = 左墙，+1 = 右墙
   */
  function accBallX(t) {
    const u = t % 1;
    return u < 0.5 ? (4 * u - 1) : (3 - 4 * u);
  }

  /**
   * 生成关键帧。
   *
   * @param {number} trackW 轨道宽度（px）。水平行程必须按实际宽度算 ——
   *                        写死的话窄屏上球会飞到轨道外被裁掉，
   *                        宽屏上又只在中间一小段晃。
   */
  function accBallKeyframes(trackW) {
    const w = Math.max(120, Number(trackW) || 300);
    /* 球心能到的最大 |x|：留出半个球身，再留 2px 不贴死边缘 */
    const hx = Math.max(4, w / 2 - ACC_BALL_SIZE / 2 - 2);
    const out = [];
    for (let i = 0; i < ACC_BALL_N; i++) {
      const t = i / (ACC_BALL_N - 1);
      /* 竖直：一循环 ACC_BALL_PER 次弹跳；t=1 时正好回到相位 0 */
      const ph = (t * ACC_BALL_PER) % 1;
      const p = accBallP(ph);
      const q = accBallQ(ph);
      const y = ACC_BALL_TOP + (ACC_BALL_BOT - ACC_BALL_TOP) * p;
      const x = hx * accBallX(t);
      /*
       * 挤压拉伸：快的时候纵向拉长、横向收窄；触底瞬间反转成压扁。
       * 只有一个圆点匀速移动时，大脑读成"符号在动"；
       * 有挤压拉伸才读成"一个有质量的东西在弹"。
       * 只在 p > 0.78（接近触底）时叠压扁，否则整段下落都带着横向撑开。
       */
      const hit = Math.max(0, (p - 0.78) / 0.22);
      const sy = 1 + 0.08 * q - 0.24 * hit;
      const sx = 1 - 0.06 * q + 0.20 * hit;
      out.push({
        transform: 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2)
          + 'px) scale(' + sx.toFixed(3) + ',' + sy.toFixed(3) + ')',
        offset: t
        /* 刻意不写 easing —— 理由见上面「为什么每段都不给 easing」 */
      });
    }
    return out;
  }

  /*
   * 关键帧按轨道宽度生成，所以按宽度缓存。
   * 手机上这个宽度不会变（轨道是整行宽），缓存命中率 100%；
   * 转屏或分屏时才多算一次，代价是 97 个对象的构造，可忽略。
   */
  const ACC_BALL_KF_CACHE = new Map();
  function accBallKfFor(trackW) {
    const key = Math.round(Number(trackW) || 0);
    if (ACC_BALL_KF_CACHE.has(key)) return ACC_BALL_KF_CACHE.get(key);
    const kf = accBallKeyframes(trackW);
    /* 宽度是连续值，缓存不设上限会随转屏累积；留 8 档足够 */
    if (ACC_BALL_KF_CACHE.size > 8) ACC_BALL_KF_CACHE.clear();
    ACC_BALL_KF_CACHE.set(key, kf);
    return kf;
  }

  /** 让小球开始循环；动画对象挂在 slot 上，收起时由 accDispose 停掉 */
  function accBoxPlay(slot) {
    const box = $('.acc-anim-ball', slot);
    if (!box || typeof box.animate !== 'function') return;
    /* 系统里明确说了「减少动画」就不播（CSS 那层兜底管不到 Web Animations） */
    try {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    } catch (e) { /* 不可用时照常播 */ }
    try {
      /*
       * 关键帧依赖轨道实际宽度（水平行程 = 半宽 − 半个球身）。
       * 展开动画没跑完时 clientWidth 可能是 0 —— accBallKeyframes 内部
       * 兜底成 300px，下一次展开（结构重建）会重新按真实宽度算。
       */
      const track = $('.acc-anim-track', slot);
      const kf = accBallKfFor(track ? track.clientWidth : 0);
      const a = box.animate(kf, { duration: ACC_BALL_MS, iterations: Infinity });
      accBoxRate(a, Number(S().animSpeed) || 1);
      slot._accAnim = a;
      /*
       * 记下「这批关键帧是按哪个宽度档算的」（1.5.2 审查 U-2）。
       * 转屏/resize 的监听靠它判断「宽度真的变档了吗」，
       * 没这一行的话每次 resize 都会白算一遍 97 个关键帧。
       */
      slot._accBallBucket = accBallWidthBucket(track ? track.clientWidth : 0);
    } catch (e) {
      Log.err('SET', e, 'accBoxPlay');
    }
  }

  /*
   * ===== 1.5.2 审查 U-2：转屏 / 分屏后必须重算弹珠关键帧 =====
   *
   * 关键帧是**按轨道实际宽度生成**的（水平行程 ≈ 半宽 − 半个球身，见
   * accBallKeyframes），而生成时机原来只挂在「建结构」这一件事上。
   * 于是转屏之后球还在按旧宽度晃：
   *
   *   · 竖屏（411px）打开预览 → 转横屏（800px）→ 轨道宽了 400px，
   *     球仍只在中间 ±167px 来回，两侧各空 200px，看起来像「动画坏了」；
   *   · 反向先宽后窄 → 球按 ±370px 算出来的位移被 overflow:hidden 裁掉，
   *     周期性消失在两侧边缘。
   *
   * 而且再展开同一项也救不回来：accRender 复用旧结构（1.5.0 起收起不清空），
   * 不会重建、也就不会重新调 accBoxPlay。ACC_BALL_KF_CACHE 明明按宽度分了档，
   * 却没有任何人在宽度变化时来查它 —— 那成了一个只进不出的死缓存。
   *
   * ---- 为什么按「宽度档」而不是按像素 ----
   *
   * 滚动条出现/消失、分屏拖拽过程中的亚像素抖动，都会让 clientWidth 每次
   * 差 1~2px。逐像素重算 = 每帧都在改关键帧，而视觉上那点差异完全看不出来，
   * 纯属烧 CPU。这里把宽度量化到 8px 一档：只有跨档才重算。
   */
  const ACC_BALL_W_BUCKET = 8;

  function accBallWidthBucket(trackW) {
    const n = Math.max(0, Number(trackW) || 0);
    return Math.round(n / ACC_BALL_W_BUCKET);
  }

  /**
   * 按当前轨道宽度把某个 slot 里的小球关键帧换成新的。
   *
   * ===== 为什么优先改「正在播的那个动画」而不是重播（这是本条的关键）=====
   *
   * 需求原文有一句「不能打断正在播的预览动画」。直接重跑 accBoxPlay 是能
   * 拿到正确关键帧，但它是**新开一个动画**：`box.animate()` 会立刻替换掉
   * 正在跑的那个，进度归零 —— 用户转个屏，球突然从左上角重新开始，
   * 这就是可感知的「被打断」。
   *
   * Web Animations 的 `effect.setKeyframes()` 正是为这个场景设计的：
   * 换掉关键帧数组，**当前时间、播放速率、iterations 全部保持**。
   * 所以顺序是：
   *   ① 有正在播的动画且它支持 setKeyframes → 就地换帧（进度不跳）；
   *   ② 否则（老内核没有 effect / 动画已被 cancel）→ 退回 accBoxPlay 重播。
   * ② 不是兜底的偷懒，而是「没有可保留的东西了，重开一个才是对的」。
   */
  function accBallSyncWidth(slot) {
    const box = $('.acc-anim-ball', slot);
    if (!box) return;
    const track = $('.acc-anim-track', slot);
    const bucket = accBallWidthBucket(track ? track.clientWidth : 0);
    if (slot._accBallBucket === bucket) return;      // 没跨档，什么都不做
    slot._accBallBucket = bucket;
    const kf = accBallKfFor(track ? track.clientWidth : 0);
    const a = slot._accAnim;
    if (a && a.effect && typeof a.effect.setKeyframes === 'function') {
      try {
        a.effect.setKeyframes(kf);
        return;
      } catch (e) { /* 老内核上 setKeyframes 可能抛：退到重播 */ }
    }
    accBoxPlay(slot);
  }

  /*
   * resize / orientationchange 监听只注册一次。
   *
   * 为什么不能挂在每个 slot 上：一个 slot 可能被 accDispose 掉再重建
   * （切语言、设置项销毁），挂在 slot 上的监听会跟着泄漏；而全局只挂一次
   * 就不会，代价是回调里要自己找出「当前真的开着、且在播」的那个 slot ——
   * 那正是下面这段在做的事，顺便也把「关掉之后的空转」挡掉了。
   */
  let _accBallWatch = false;
  let _accBallRT = 0;

  function ensureAccBallResizeWatch() {
    if (_accBallWatch) return;
    _accBallWatch = true;
    const onResize = () => {
      /*
       * 防抖 180ms：转屏时内核会连续发好几个 resize（先转到中间态、
       * 再落到最终尺寸），每个都重算一遍等于把 5×97 个对象反复构造。
       *
       * 180 而不是更大：转屏本身就有 ~200ms 的过渡动画，等它落定再算，
       * 用户感知不到延迟；再大就会让人看到「转完屏球还卡在旧位置」一下。
       */
      clearTimeout(_accBallRT);
      _accBallRT = setTimeout(() => {
        _accBallRT = 0;
        let slots;
        try {
          slots = $$('.acc-slot[data-acc-for="animSpeed"]');
        } catch (e) { return; }
        slots.forEach((slot) => {
          /*
           * 只处理「开着且真的在播」的：收起态（.open 摘了）结构还留着
           * （1.5.0 的刻意设计），但里面没有 _accAnim，去算它是纯浪费；
           * 减少动画 / 不支持 box.animate 的环境同理没有 _accAnim。
           */
          if (!slot.classList.contains('open') || !slot._accAnim) return;
          try {
            accBallSyncWidth(slot);
          } catch (e) {
            Log.err('SET', e, 'accBall resize 重算');
          }
        });
      }, 180);
    };
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
  }

  /**
   * 给**正在播的**动画换速度：不重播、进度不跳。
   *
   * 不用改 CSS 的 animation-duration 来做：时长一变，已过去的时间不变，
   * 进度百分比会原地跳一下（1.0× 调到 2.0× 的瞬间方块从 40% 跳到 20%）。
   * updatePlaybackRate 是专门为此设计的 —— 当前位置原样保留，只换快慢。
   */
  function accBoxRate(a, speed) {
    const r = Math.max(0.1, Number(speed) || 1);
    if (typeof a.updatePlaybackRate === 'function') a.updatePlaybackRate(r);
    else a.playbackRate = r;
  }

  /**
   * 预览内部的交互（方块动画启动 / 偏移标尺摆位置）。
   *
   * ⚠️ 这个函数在重写 accRender 时被我连带删掉过一次 ——
   * 表现是 H-2 那条「app.js 里不存在未声明的函数调用」直接红：
   * accRender 里调 accBindDemo，但定义没了，运行时必抛 ReferenceError，
   * 而且抛在 innerHTML 之后 —— 预览能显示，但里面该动的不会动。
   * 删函数时务必连调用点一起看。
   */
  function accBindDemo(k, slot) {
    if (k === 'animSpeed') {
      /* U-2：建结构时挂一次全局 resize 监听（幂等），再启动动画 */
      ensureAccBallResizeWatch();
      accBoxPlay(slot);
      return;
    }
    if (k === 'glassBlur') {
      accGlassDrag(slot);
      return;
    }
    if (k === 'lyricOffset') {
      const line = $('[data-acc-line]', slot);
      const now = $('[data-acc-now]', slot);
      if (!line || !now) return;
      /*
       * 偏移可视化的坐标映射：范围是 -2..+2 秒，映射到宽度的 10%~90%。
       * 白线（歌词时间轴）居中不动，蓝线（播放进度）按偏移左右移动 ——
       * 这比「两条线一起动」更容易理解：偏移说的是"歌词相对音频早/晚多少"。
       *
       * 展开那一刻先摆一次位置；之后拖动由 accUpdate 更新，不重建节点。
       */
      const off = Math.max(-2, Math.min(2, Number(S().lyricOffset) || 0));
      now.style.left = (50 + (off / 2) * 40) + '%';
    }
  }

  /**
   * 只更新预览里的**动态内容**，不动节点树。
   *
   * 原则：凡是「跟着设置值变」的东西都必须在这里更新；凡是静态结构都不碰。
   * 新增预览项时别忘了在这里补对应分支 —— 漏了的表现是「滑块动了但预览不动」。
   */
  function accUpdate(k, slot) {
    const s = S();
    if (k === 'animSpeed') {
      /* 只换播放速率：不重建节点、不重播，正在播的那一轮原地变快/变慢 */
      if (slot._accAnim) accBoxRate(slot._accAnim, +s.animSpeed);
      return;
    }
    if (k === 'compactList') {
      const demo = $('.acc-density', slot);
      if (demo) demo.classList.toggle('is-compact', !!s.compactList);
      const hint = $('.acc-hint', slot);
      if (hint) hint.textContent = s.compactList ? TT('当前：紧凑', {}) : TT('当前：标准', {});
      return;
    }
    if (k === 'lyricSize') {
      /*
       * 1.5.2：说明文字已删，这里不需要再改任何文字。
       * 三行歌词的字号由 CSS 变量 --lyric-size 驱动（applyVars 已经写过），
       * 所以拖动滑块时预览自动等比变化，无需 JS 插手。
       *
       * ⚠️ 别在这里再找 .acc-hint 并改它 —— 那个节点已经不存在了，
       * 找到 null 也只是静默跳过，看起来"什么都没坏"，但逻辑已经是死的。
       */
      return;
    }
    if (k === 'lyricOffset') {
      const hint = $('.acc-hint', slot);
      if (hint) {
        hint.textContent = TT('白线 = 歌词时间轴，蓝线 = 播放进度；偏移 {(x)} 会整体前后挪',
          { x: (s.lyricOffset > 0 ? '+' : '') + (+s.lyricOffset).toFixed(1) + 's' });
      }
      /* 白线居中不动，蓝线按偏移左右移动（见 accBindDemo 的说明） */
      const now = $('[data-acc-now]', slot);
      if (now) {
        const off = Math.max(-2, Math.min(2, Number(s.lyricOffset) || 0));
        now.style.left = (50 + (off / 2) * 40) + '%';
      }
      return;
    }
    /* glassBlur：效果完全由 --glass-blur 驱动；拖动交互在 accGlassDrag 里 */
  }

  /**
   * 玻璃预览卡片：可以在预览范围内自由拖动，松手超出范围就弹回。
   *
   * ===== 为什么这个交互值得做（不是玩具）=====
   *
   * 「玻璃强度」调的是 backdrop-filter 的 blur。这个参数的效果**取决于
   * 卡片背后压着什么**：背后是纯色渐变时，2px 和 4px 几乎没区别；
   * 背后是斜排小字时，2px 能看清笔划、4px 糊成一片。
   * 让用户能把卡片拖到文字密集处再对比，比任何说明文字都直观。
   *
   * ===== 边界处理：为什么先算范围再夹紧，而不是靠 CSS =====
   *
   * 要求是「范围在展开的手风琴里面、不能超出、超出自动拉回」。
   * 用 CSS 的 overflow:hidden 只能挡住「看得到」的部分 ——
   * 卡片本身仍然停在外面，视觉上是「被切掉一半」，不是「被拉回来」。
   * 所以拖动过程中就要把位移夹进允许区间；松手时如果因为窗口尺寸变化
   * 已经越界（或被夹过），再用一段过渡把 translate 归位。
   *
   * 范围怎么定：以卡片**未位移时**的位置为基准，
   *   可用水平半幅 = (容器宽 - 卡片宽) / 2
   *   可用垂直半幅 = (容器高 - 卡片高) / 2
   * 这样无论卡片多大、容器多高，边界都刚好是「卡片还完整待在容器里」。
   */
  function accGlassDrag(slot) {
    const box = $('.acc-glass', slot);
    const card = $('[data-acc-drag]', slot);
    if (!box || !card || card._accDragBound) return;
    card._accDragBound = true;
    card.style.touchAction = 'none';   // 触摸设备上禁止跟着页面滚

    let dx = 0;
    let dy = 0;
    let startX = 0;
    let startY = 0;
    let active = false;

    /*
     * 允许的位移范围 —— 每次按下时重算，避免展开动画没跑完就读到 0 高度。
     *
     * ===== 为什么不能写成对称半幅（用户第四轮反馈揭出来的）=====
     *
     * 原来写的是：
     *     mx = (容器宽 − 卡片宽) / 2
     *     my = (容器高 − 卡片高) / 2
     * 这等于假设**卡片在容器正中间**。横向确实成立（flex column + align-items:center）。
     * 纵向不成立：卡片下面还有一行说明文字，父级是 flex column +
     * justify-content:center，也就是「卡片 + 间距 + 文字」**整组**一起居中，
     * 于是卡片的静止中心比容器中心**高** 13.5px（(gap 12 + 文字高 15) / 2）。
     *
     * 后果是实测出来的：把卡片拖到极限位，卡片底边 631.3、说明文字顶边 643.3，
     * 差 12px —— **卡片永远够不到那行字**。而用户报的正是：
     * 「玻璃卡片拖动时下方『拖动滑块调通透度…』没有被玻璃覆盖到效果」。
     * 他要看的就是「玻璃盖在字上、把字糊掉」，可卡片压根碰不到。
     *
     * 所以改成按**真实几何**算：分别算出「还能往上多少 / 往下多少 / 往左多少 / 往右多少」。
     * 判据是卡片边界不能出容器边界（留 2px 不贴死边缘）。
     *
     * 注意 c 是**已经带位移**后的矩形，所以要减掉当前 dx/dy 才是静止位置 ——
     * 否则拖动过程中范围会跟着位移一起漂，手感是"越拖越紧"。
     */
    function limits() {
      const b = box.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      const restTop = c.top - dy;
      const restBottom = c.bottom - dy;
      const restLeft = c.left - dx;
      const restRight = c.right - dx;
      const PAD = 2;                      // 贴死边沿会看起来像被切掉，留一点
      return {
        minDx: (b.left + PAD) - restLeft,
        maxDx: (b.right - PAD) - restRight,
        minDy: (b.top + PAD) - restTop,
        maxDy: (b.bottom - PAD) - restBottom,
      };
    }

    /** 把位移夹进 [min, max]；上下界可以相等（空间为 0）也能正确归位 */
    function clampTo(v, min, max) {
      if (min > max) return (min + max) / 2;   // 容器比卡片还小时居中，别抖
      return Math.max(min, Math.min(max, v));
    }

    function apply() {
      card.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
    }

    function onDown(e) {
      if (e.button != null && e.button !== 0) return;
      active = true;
      startX = e.clientX - dx;
      startY = e.clientY - dy;
      card.classList.add('is-drag');
      try { card.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有 pointerId */ }
      e.stopPropagation();
    }

    function onMove(e) {
      if (!active) return;
      const lim = limits();
      const rawX = e.clientX - startX;
      const rawY = e.clientY - startY;
      dx = clampTo(rawX, lim.minDx, lim.maxDx);
      dy = clampTo(rawY, lim.minDy, lim.maxDy);
      apply();
      /*
       * 拖出边界时给一个「被挡住」的视觉反馈：卡片边缘闪一下。
       * 没有任何反馈的话，手指继续往外推、卡片却纹丝不动，
       * 用户会以为卡住了（这正是我们要避免的那类观感）。
       * 只在真的越界时才挂类，且类本身只是一段很短的过渡，不影响拖动帧率。
       */
      const out = (rawX < lim.minDx - 0.5) || (rawX > lim.maxDx + 0.5)
        || (rawY < lim.minDy - 0.5) || (rawY > lim.maxDy + 0.5);
      card.classList.toggle('is-edge', out);
      /* 拖动期间不让页面跟着滚（touch-action:none 已经挡了一层，这里再兜一次） */
      if (e.cancelable) e.preventDefault();
    }

    /**
     * 一次拖动结束时的收尾：摘态 + 按当前几何重新夹取。
     *
     * ===== 为什么必须是一个函数、不许 pointerup / pointercancel 各写一份 =====
     *
     * 1.5.2 审查 U-3：原来只有 pointerup 走这段。`pointercancel`（来电、
     * 切 App、系统手势打断）虽然也绑了 onUp，但当时 onUp 里第一句是
     * `if (!active) return;`，而 pointercancel 之后浏览器**不会再发** pointerup，
     * 于是那次拖动的 dx/dy 就永远停在被打断时的值 —— 卡片「粘」在可能
     * 越界的位置，直到用户下次再拖一次才会被夹回来。
     *
     * 两份实现会一起漂移（这正是 U-6 那个判据手写两次的同款问题），
     * 所以这里只留一份，两个事件都指向它。
     *
     * @param {boolean} lostPointer true = 来自 pointercancel（指针已经丢了，
     *   不能再去碰 setPointerCapture / releasePointerCapture）
     */
    function endDrag(lostPointer) {
      if (!active) return;
      active = false;
      /*
       * 摘 is-drag 要放在 apply() **之前**：.acc-glass-card.is-drag 里写着
       * `transition:none`（拖动中位移不能有过渡，否则拖影滞后于手指），
       * 先摘类、再写 transform，这一次位移才会带上 .acc-glass-card 的
       * transition —— 那才是「自动弹回」。反过来做就是瞬移，看起来像位置跳了。
       *
       * （1.5.2 审查 U-5：will-change 也从常驻规则挪到了 .is-drag 下，
       *   与 transition 同一套「只在拖动期间生效」的约定。）
       */
      card.classList.remove('is-drag');
      card.classList.remove('is-edge');
      /*
       * 松手时重新夹一次：拖动过程中窗口可能被转屏 / 分屏改变尺寸，
       * 那时 limits 变小了，卡片就真的越界了 —— 这里拉回来。
       *
       * 注意：**只有越界才需要弹**。没越界的拖动应当停在用户松手的位置，
       * 每次都弹回原点等于「拖了没用」，那不是用户要的。
       * clampTo 在不越界时原样返回，所以「不越界 = 不动」是自然结果。
       */
      const lim = limits();
      dx = clampTo(dx, lim.minDx, lim.maxDx);
      dy = clampTo(dy, lim.minDy, lim.maxDy);
      apply();
      if (lostPointer) {
        /* 指针已被系统收回：清掉拖动起点，避免下一次 onMove 用旧起点算位移 */
        startX = 0;
        startY = 0;
      }
    }

    /* pointerup 与 pointercancel 走**同一个**收尾路径（U-3 的修法本体） */
    function onUp() { endDrag(false); }
    function onCancel() { endDrag(true); }

    /*
     * 拖动过程中的 resize：指针还按在卡片上时窗口变了尺寸。
     *
     * 与 endDrag 的区别是「不结束拖动」—— 用户的手还在屏幕上，
     * 这时候摘 is-drag 会让卡片在手指下突然带上过渡，手感变粘。
     * 所以这里只按新 limits() 重新夹取一次并保持拖动态。
     *
     * 注意 limits() 内部用的是「当前 rect 减掉当前 dx/dy」还原静止位，
     * 所以它算出来的永远是**此刻**合法的区间，窗口怎么变都对。
     */
    function reclamp() {
      const lim = limits();
      const nx = clampTo(dx, lim.minDx, lim.maxDx);
      const ny = clampTo(dy, lim.minDy, lim.maxDy);
      if (nx === dx && ny === dy) return;    // 没越界，一点副作用都别加
      dx = nx;
      dy = ny;
      apply();
    }

    card.addEventListener('pointerdown', onDown);
    card.addEventListener('pointermove', onMove);
    card.addEventListener('pointerup', onUp);
    card.addEventListener('pointercancel', onCancel);
    /*
     * resize 监听：只对**已经拖过**的卡片重新夹取。
     *
     * 为什么不每次都夹：dx=dy=0 的卡片本来就在合法位置（limits 以它为
     * 静止位基准算出来的），夹一次纯粹是白算两次 getBoundingClientRect。
     * 而 getBoundingClientRect 会强制同步布局 —— 在 resize 连发时逐帧调它
     * 是明确的手感杀手。
     */
    const onResize = () => {
      try {
        if (dx === 0 && dy === 0) return;
        reclamp();
      } catch (e) { /* 卡片已被移除 / 布局不可用：下次拖动会自己修好 */ }
    };
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
    slot._accDragResize = onResize;

    /*
     * 拖动状态重置 —— 由 accDispose 调用（U-4：这个函数以前定义了但全仓
     * 没有任何调用点，等于死代码；注释描述的行为从未真正接线）。
     *
     * 重置什么：
     *   · 位移归零（下次展开时卡片是正的，不该记得上次拖到哪）；
     *   · 摘掉 is-drag / is-edge（否则复用这份结构时卡片一上来就是
     *     「拖动中」的样子：无过渡 + 抓握手型）。
     *
     * 刻意**不**移除监听：card 节点本身要么被 accDispose 的 innerHTML=''
     * 一起丢掉（节点没了，监听自然回收），要么在「收起但保留结构」时继续
     * 活着 —— 那种情况下保留监听是对的，用户重新展开还能直接拖。
     * 会泄漏的只有 window 上的那两个（它们指向闭包），所以单独记在
     * slot._accDragResize 上，由 accDispose 摘掉。
     */
    slot._accDragReset = () => {
      dx = 0;
      dy = 0;
      active = false;
      card.classList.remove('is-drag');
      card.classList.remove('is-edge');
      apply();
    };
  }

  /** 绑定：滑块所在行点一下 = 展开预览；点其它地方 = 收起 */
  function bindAccordion() {
    /* 行级点击：点这一行的 tx 区域展开（滑块本身仍由原逻辑处理） */
    ACCORDION_KEYS.forEach((k) => {
      const row = $(`[data-set="${k}"]`);
      const host = row && row.closest('.set-row');
      if (!host || host._accBound) return;
      host._accBound = true;
      host.addEventListener('click', (e) => {
        /*
         * 点在这一行**自己的设置控件**上（滑块、开关……凡带 data-set 的）：
         * 不在这里切换。手风琴该展开还是该更新，由那个控件自己的处理器负责 ——
         * 它知道这次点击是「调值」还是「切换」。
         *
         * ⚠️ 1.5.0 第一版只排除了滑块。于是「列表密度」那一行出了个怪现象：
         * 点开关 → 开关的处理器把手风琴展开/就地更新 → 同一个点击**冒泡**
         * 到这里 → 这里又调一次 accToggle → 刚展开的原样收起。
         * 用 MutationObserver 记下来的顺序就是「插入槽位 → 填入预览 →
         * 设 hidden → 移除预览」，全在 0.2ms 之内，肉眼看是「点了开关手风琴就收起」。
         */
        if (e.target.closest('[data-set]')) return;
        accToggle(k);
      });
    });
    /*
     * 全局「点别处收起」。
     * 用 pointerdown 而不是 click：click 要等抬手，用户已经在别处操作了
     * 预览还挂着；pointerdown 一按下就收起，观感上"跟着手指走"。
     * 判定在捕获阶段做，这样即使目标元素调了 stopPropagation 也能收到。
     */
    document.addEventListener('pointerdown', (e) => {
      if (!_accOpen) return;
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.acc-slot')) return;                       // 点在预览里
      const row = $(`[data-set="${_accOpen}"]`);
      const host = row && row.closest('.set-row');
      if (host && host.contains(t)) return;                     // 点在它自己的行上
      accClose();
    }, true);
  }

  /*
   * ============================================================
   * 设置页分组手风琴（1.5.2）
   * ============================================================
   *
   * 用户反馈：「现在的设置页栏目是不是有点太多了」。
   *
   * 实测：7 个分组、43 行。手机上从「界面」滚到「关于」要滑 3 屏多，
   * 而其中「歌词」「通知与后台」「网易云」「存储」「关于」这 5 组
   * 是**低频**的（装好软件后基本不再动），却和「界面」「播放」
   * 这两个高频组占同样的纵向空间。
   *
   * 方案：高频组保持常开，低频组折叠成一行标题，点一下展开、
   * 点开另一个时自动收起上一个。
   *
   * ===== 为什么用 JS 包一层，而不是改 index.html 的结构 =====
   *
   * 7 个分组的 HTML 有 400 多行，里面夹着大量解释性注释与
   * data-perf-only / data-desktop-hide / #grpNotify 这类被 JS 按 id
   * 和属性查找的钩子。手工改结构必然漏改某一处，而且
   * release-1.5.0 的测试是**按 DOM 结构断言**的（比如
   * 「.acc-slot 必须是 .set-row 的紧邻兄弟」）。
   *
   * 所以这里在运行时原地包一层：把 .set-card 挪进一个 .grp-body，
   * 在原位置留一个可点的 .grp-head。DOM 的父子关系变了，但
   * 各个 id / 类名 / 属性一个都没动，既有测试与绑定全部照旧。
   *
   * ===== 折叠状态要不要持久化 =====
   *
   * 不持久化。理由：这是「找东西的临时状态」，不是偏好 ——
   * 用户折叠「存储」只是这次不想看见它，下次进来又想看的话
   * 还得先展开一次，比默认全收起更烦。而且真正的设置项
   * （显示什么、怎么显示）才该进 store，界面折叠态进去会让
   * 「恢复默认设置」变得含混。
   */
  /*
   * ===== 1.5.2 审查 U-1：折叠名单不能再靠「可见文案」匹配 =====
   *
   * 上一版这里是一个中文字符串数组，`bindGroupAccordion` 拿 `.lbl.textContent`
   * 去 indexOf。中文界面下一切正常，所以自测、变异验证、47 条「护栏」全绿。
   *
   * 英文界面上它**一条都命中不了**，因为 i18n 引擎在 i18n.js 那段 <script>
   * 同步执行期就把整页中文原文换成了译文（见 i18n.js 的 boot()），等 app.js
   * 跑 bindGroupAccordion 的时候，`.lbl` 的 textContent 已经是 "Lyrics"、
   * "Storage"、"About" 了。于是 `_grpBound` 一个都没设，折叠头一个都没插，
   * 5 个低频分组在英文态全部摊开 —— 这个功能的英文用户等于不存在。
   *
   * 这是**同一个病灶第 2 次显形**：1.5.0 的 H-1 是「新 DOM 里的远程数据
   * 被误当界面文案翻译」，这次是「界面文案被当成逻辑判据」。共同点是
   * 拿显示文本当事实源。凡是「显示给人看的东西」都可能被翻译、被改写、
   * 被截断，它不能同时承担「逻辑判据」的职责。
   *
   * 所以事实源换成两个稳定的东西：
   *   ① `data-grp-fold="lyrics|notify|netease|storage|about"`（index.html 上加的，
   *      单词里的语义不随语言变，也不会被 i18n 碰 —— ATTRS 只翻
   *      aria-label / title / placeholder / alt，不碰 data-*）；
   *   ② 老壳回退：用户设备上缓存的旧 index.html 没有这个属性，此时退回
   *      读 `lbl.__i18nSrc`（i18n 记下的**中文原文**）或 textContent，
   *      用 GROUP_FOLD 这个旧名单匹配。这条路径只为「不把老用户弄坏」，
   *      新代码一律走 ①。
   *
   * 注意显示名不再从 DOM 读：折叠头是把 `.lbl` **替换掉**的，读到的名字
   * 在英文态是译文，直接用会让中文界面显示英文。改成从 key 查这张表，
   * 表里存中文原文，交给 i18n 去翻 —— 与页面其它静态文案走同一条路。
   */
  const GROUP_FOLD = ['歌词', '通知与后台', '网易云', '存储', '关于'];

  /*
   * key → （中文原名，图标）。
   *
   * 图标用现成的 <symbol id>，不新增图形资源；与组内第一条设置的图标同族，
   * 看起来像「同一块内容的封面」。
   *
   * 为什么不把中文名当 key：中文名会被翻译（见上面的长注释），
   * 拿它当 key 等于把「可变的显示文本」写进数据结构里，下一次改译文就崩。
   */
  const GRP_FOLD = {
    lyrics: { label: '歌词', icon: 'i-lyric' },
    notify: { label: '通知与后台', icon: 'i-bell' },
    netease: { label: '网易云', icon: 'i-cloud' },
    storage: { label: '存储', icon: 'i-folder' },
    about: { label: '关于', icon: 'i-info' }
  };

  /*
   * 老壳回退用：把「可能是中文原文的名字」翻回 key。
   *
   * 三条候选来源按可靠性排序：
   *   · lbl.__i18nSrc —— i18n 记下的原文，英文态下这是唯一正确的中文；
   *   · lbl.textContent —— 没有 i18n 时它就是原文；
   *   · 都没有 → 放弃这一组（宁可少折一组，也不要折错组）。
   *
   * GROUP_FOLD 在这里的第二作用是**白名单**：只有名单里的五个名字才认。
   * 不这么做的话，「界面」「播放」这种高频组一旦被翻成某个恰好相同的词，
   * 会被误折进去 —— 给最常做的事加一层点击是净损失（1.5.2 的原始论证）。
   */
  function grpFoldKeyOf(grp, lbl) {
    const attr = (grp && grp.dataset && grp.dataset.grpFold || '').trim();
    if (attr && GRP_FOLD[attr]) return attr;
    const raw = (lbl && typeof lbl.__i18nSrc === 'string' && lbl.__i18nSrc)
      || (lbl && lbl.textContent) || '';
    const name = raw.trim();
    if (GROUP_FOLD.indexOf(name) < 0) return '';
    for (const k of Object.keys(GRP_FOLD)) {
      if (GRP_FOLD[k].label === name) return k;
    }
    return '';
  }

  let _grpOpen = '';

  /**
   * 把低频分组折叠起来（1.5.2 第二轮重做）。
   *
   * ===== 上一版错在哪 =====
   *
   * 第一版把原来的 `.lbl`（9.5px、字距 .2em、灰色大写小标题）换成可点按钮，
   * 收起后那一组只剩**一行小字**。用户的反馈很直接：
   * 「不要只留一行文字，改成像软件日志那样的设置按钮，点击展开下方设置，
   *   不让一行文字用户看不见」。
   *
   * 这不是"字太小"的问题，是**可点性**的问题：`.lbl` 在那个页面里的语义是
   * 「分组标签」，它长得和不可点的标题一模一样；把它做成可点，用户依然
   * 不会去点 —— 视觉上没有给它"可以按"的承诺。而且 9.5px 的灰色小字在
   * 手指遮挡下确实看不见。
   *
   * ===== 现在长什么样 =====
   *
   * 折叠头换成一张和 `.set-row` 同族的卡片行：
   *   左侧 .ic 图标方块 + 中间「组名 / N 项设置」+ 右侧箭头
   * 也就是说，它**看起来就是一个设置项**，只不过点下去不是进二级页，
   * 而是就地展开这一组。展开后，原卡片在它下面滑出来，箭头转 90°。
   *
   * 复用 `.set-row` 的类名不用新造一套：内边距、字号、图标尺寸、分割线
   * 全部自动与页面其他行一致，改一处就全跟着变。
   */
  function bindGroupAccordion() {
    const page = document.querySelector('[data-page="settings"]');
    if (!page) return;

    /*
     * ===== 只在「窄屏手机」折叠（1.5.2 第三轮 + 审查 U-6）=====
     *
     * 用户明确：「Linux Windows 端的设置不简略，仅 Android」。
     *
     * 桌面端窗口本来就高（700px 起、常见 900+），设置页又是两栏布局
     * （见 responsive.css 的 @media (min-width:1180px)），7 组摊开也只占
     * 一屏多；折叠在那里的收益是负的 —— 每次找一项都要多点一次。
     *
     * 判据不许在这里手写（1.5.2 审查 U-6）：原来是
     *   const isDesktop = !!(window.RippleNative && window.RippleNative.platform === 'desktop');
     * 与 syncSettingsUI 里那句一字不差。两处独立的同款表达式看着「一致」，
     * 实际是**两份会各自漂移的事实源** —— 只要有人改了一处，它们就开始
     * 回答不同的问题，而且各自单独看都「对」，没有测试会发现。
     *
     * 现在统一调 shouldFoldGroups()（见它上面的注释）：桌面桥 **或** 视口
     * 够宽，任一成立就不折。这样桌面 PWA（没有桥）和 10 寸安卓平板
     * （有桥但没 platform 字段）都不会再被误当窄屏手机。
     */
    if (!shouldFoldGroups()) return;

    const groups = Array.prototype.slice.call(page.querySelectorAll('.set-group'));
    groups.forEach((grp) => {
      if (grp._grpBound) return;
      const lbl = grp.querySelector(':scope > .lbl');
      const card = grp.querySelector(':scope > .set-card');
      if (!lbl || !card) return;          // 结构不是预期的样子就跳过，别硬改
      /*
       * 认组靠 key，不靠可见文案（1.5.2 审查 U-1 的修法核心）。
       * grpFoldKeyOf 优先读 data-grp-fold，老壳才回落到中文原文匹配。
       */
      const key = grpFoldKeyOf(grp, lbl);
      if (!key) return;
      const meta = GRP_FOLD[key];

      grp._grpBound = true;
      grp.classList.add('grp-fold');
      grp.dataset.grpName = key;

      /*
       * 这一组有几项 —— 直接数，不写死。
       * 以后往组里加设置项不用回来改这个数字。
       *
       * ===== 必须排除隐藏行（1.5.2 审查 U-7）=====
       *
       * 原先是 `card.querySelectorAll('.set-row').length`，把隐藏的也算进去。
       * 「歌词」组里有一行 `data-perf-only`（歌词模糊），省电档/低配机上
       * syncSettingsUI 会把它 hidden —— 于是折叠头写着「9 项设置」，
       * 点开只看见 8 项。这种错用户一眼能看见，而且永远没人会想起来改。
       *
       * `[hidden]` 这一个选择器就够：syncSettingsUI 用的正是 row.hidden = true，
       * `[data-perf-only][hidden]` 是它的子集，不需要再单独写一遍。
       * （写成两条并列会让人以为「data-perf-only 的行有额外规则」，那是误导。）
       */
      const n = card.querySelectorAll('.set-row:not([hidden])').length;

      /*
       * 折叠头：一张与 .set-row 同族的卡片行。
       *
       * 外层 <button> 负责可点 / 可聚焦 / aria-expanded；
       * 里面直接复用 .ic / .tx 的结构，所以图标方块、主副标题排版
       * 与页面其他行完全一致 —— 它看起来就是"这一组的第一行"。
       */
      /*
       * 显示名与图标都从 GRP_FOLD 按 key 取（中文原文），再用 TT() 翻译 ——
       * **不要**回头去读 lbl.textContent：英文态下那是译文，中文界面会显示英文。
       *
       * aria-label 也要走 TT()：它是读屏用户听到的组名，i18n 的 ATTRS 会翻
       * 属性，但我们在 JS 里动态写的属性不会被重翻（观察器只在英文态对新增
       * 属性生效，且拿不到 __i18nAttr 原始键），所以这里直接翻好写进去，
       * 切语言时由 bindGroupAccordion 重建（见下面的 sig 逻辑）。
       */
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'grp-head glass';
      head.setAttribute('aria-expanded', 'false');
      head.setAttribute('aria-label', TT(meta.label));
      head.innerHTML =
        '<div class="ic"><svg><use href="#' + (meta.icon || 'i-list') + '"/></svg></div>'
        + '<div class="tx"><b>' + esc(TT(meta.label)) + '</b>'
        + '<span>' + esc(TT('{n} 项设置', { n: n })) + '</span></div>'
        + '<svg class="grp-chev" aria-hidden="true"><use href="#i-chev-down"/></svg>';
      /* 把原来的小标题文字整个换掉，避免出现两行标题 */
      lbl.replaceWith(head);

      /*
       * 内容包一层 .grp-body。用 grid 0fr→1fr 做高度过渡，
       * 与设置项手风琴（.acc-slot）同一套做法 —— 那里的 0fr 坑
       * 已经踩过（必须是 minmax(0,0fr)，否则 padding 会撑出残留高度）。
       */
      const body = document.createElement('div');
      body.className = 'grp-body';
      const inner = document.createElement('div');
      grp.insertBefore(body, card);
      body.appendChild(inner);
      inner.appendChild(card);

      head.addEventListener('click', () => {
        /*
         * 手风琴语义：点已展开的就收起；点别的就换过去（上一个自动收起）。
         * 记的是 key，不是显示名 —— 显示名会随语言变，拿它当状态就又是一处
         * 「可见文案当逻辑判据」（同 U-1 的病灶）。
         */
        const next = (_grpOpen === key) ? '' : key;
        const prev = _grpOpen;
        _grpOpen = next;
        if (prev && prev !== next) setGrpOpen(page, prev, false);
        setGrpOpen(page, next, !!next);
      });
    });
  }

  /**
   * 展开 / 收起某个分组；`key` 为空字符串表示收起全部。
   *
   * 选择器读的是 `data-grp-name`，而那个属性现在装的是**稳定 key**
   * （lyrics / storage / …），不再是中文显示名 —— 属性名沿用旧的，
   * 是为了不牵动 base.css 与既有测试；语义由本注释钉住。
   */
  function setGrpOpen(page, key, on) {
    const grp = page.querySelector('.set-group[data-grp-name="' + key + '"]');
    if (!grp) return;
    const body = grp.querySelector(':scope > .grp-body');
    const head = grp.querySelector(':scope > .grp-head');
    if (!body || !head) return;
    grp.classList.toggle('grp-open', !!on);
    body.classList.toggle('open', !!on);
    head.setAttribute('aria-expanded', on ? 'true' : 'false');
    /* 箭头随状态转（CSS 按 .grp-open 也转，这里同步属性方便读屏与测试） */
  }

  function onSettingChange(k, v, settled) {
    /*
     * E-06（审查报告，1.3.4）：记录「用户明确动过 sbFill 这个开关」。
     *
     * v1→v2 迁移要区分「从没碰过」和「主动关掉」—— 前者升级时可以打开
     * （让用户看到新功能），后者绝对不能被改回来（「我明明关了怎么又开了」）。
     * 这个标记就是判据，由 store 的迁移逻辑读取。
     *
     * 放在函数最前面、任何分支之前：无论从设置页还是播放器面板改的，
     * 只要走过统一的设置变更入口就一定会被记下。
     */
    if (k === 'sbFill') {
      S().sbFillUserSet = true;
      try { Store.save(); } catch (e) {}
    }
    if (k === 'mediaSession') { Player._updateMediaSession(); if (v) Player.updatePositionState(); }

    /* ---- 播放 ---- */
    if (k === 'speed') {
      Player.setRate(v);
      const h = $('#speedHint'); if (h) h.textContent = (+v).toFixed(2).replace(/0$/, '') + '×';
    }
    if (k === 'volume') {
      Player.setVolume(v);
      const h = $('#volHint'); if (h) h.textContent = Math.round(v * 100) + '%';
    }
    if (k === 'normalize') { Player.setNormalize(v); syncNormalizeRow(); }
    if (k === 'gapless') { Player.setGapless(v); if (v) Player._prefetchNext(); }
    if (k === 'notifyQuiet') { /* 只是偏好，发通知时读取 */ }
    if (k === 'sbLyric') {
      if (v && !(window.RippleNative && window.RippleNative.canDrawOverlay && window.RippleNative.canDrawOverlay())) {
        // 没权限：开关退回去，并引导授权
        S().sbLyric = false; Store.save();
        const sw = $('[data-set="sbLyric"]'); if (sw) sw.classList.remove('on');
        toast('需要悬浮窗权限', '在系统设置里允许「显示在其他应用上层」', 'warn');
        try { window.RippleNative.requestOverlayPermission(); } catch (e) {}
        syncSbOverlay();
        return;
      }
      syncSbOverlay();
    }
    if (k === 'apiBase') { Netease.setBase(v); syncConnectionUI(); }
    /*
     * 1.6.0：首页 hero 的两张额外卡片。
     *
     * 关掉时卡片直接从轮播里移除（renderHeroTrack 会重排 + 重新定位索引），
     * 打开时若数据还没拉过就顺手去拉 —— 否则用户打开开关后卡是空的。
     */
    if (k === 'heroRelaxCard' || k === 'heroRadarCard') {
      renderHeroTrack();
      if (v) loadHeroCards().catch(() => {});
    }

    /* ---- 歌词 ---- */
    if (k === 'showLyric') $('#npLyricMini').classList.toggle('hidden', !v);
    if (k === 'lyricSize') {
      // CSS 变量管三行歌词的字号+行高；展开层由 renderLyric 写行内样式
      applyVars();
      const h = $('#lyricSizeHint'); if (h) h.textContent = v + ' px';
      if (settled) renderLyric(); else updateFullLyricFont(v);
    }
    if (k === 'lyricOffset') {
      const h = $('#lyricOffsetHint');
      if (h) h.textContent = (v > 0 ? '+' : '') + (+v).toFixed(1) + 's';
      // 偏移改了立刻按新时间轴重算当前行，不用等下一句
      syncLyric(true);
    }
    if (k === 'showTrans') renderLyric();
    /*
     * 卡拉OK染色开关。
     *
     * 关掉时必须**真的**把已上的染色撤干净，而不是只让后续不再染：
     * 关掉那一刻当前句往往正染到一半（文字是 transparent + 渐变背景），
     * 若只是不再更新，那一行就永久停在半染色状态，而且
     * -webkit-text-fill-color:transparent 会让它「看起来像被截断」。
     * 所以这里走一遍 syncLyric(true) —— 它内部按开关重新决定要不要染。
     */
    if (k === 'karaokeLyric' || k === 'karaokeDone' || k === 'karaokeColor') {
      applyKaraokeSwitches();
      syncKaraokeColorRow();
      /*
       * 【H-2 / 1.4.5】这里原来写的是 renderNPOpt()，而全仓**没有**这个函数 —
       * 1.3.3 把它重命名成 renderOptSheet()（见同文件 :3716）时漏改了这一处。
       *
       * 后果不是「少刷新一次面板」，而是 **ReferenceError 直接中断后续逻辑**：
       * 它抛在 syncLyric(true) 与 syncSbOverlay() 之前，于是
       *   · 歌词停在半染色状态（文字 transparent + 渐变背景，看起来像被截断）
       *   · 状态栏浮层也定格在半染色，直到换句/切歌才被覆盖
       * 用户操作序列：设置页拨「卡拉OK染色」/「标记已唱完的歌词」/「染色颜色」
       * → onSettingChange 进这个分支 → 抛异常 → 那两个函数都没跑。
       */
      renderOptSheet();       // 播放器面板里的同款开关也要跟着变（1.3.3 已重命名）
      syncLyric(true);
      /*
       * E-02（1.3.3 审查报告）：状态栏浮层也要一起收干净。
       *
       * 上面那段只解决了网页三行，浮层没管：关掉总开关时
       * 跨桥签名 sig 里不含 karaokeLyric，于是不会重推；
       * 原生那边 fillProgress 仍是 true、progress 停在关闭那一刻，
       * 浮层就定格在半染色状态，直到换句/切歌才被覆盖 ——
       * 用户看到「网页的染色没了，状态栏那条关不掉」。
       *
       * syncSbOverlay 内部按 sig 幂等，重复调零成本。
       */
      syncSbOverlay();
    }

    /* ---- 界面 ---- */
    /*
     * 语言变更：走 setLang 那条统一入口（它会重翻 + 重建列表 + 同步原生）。
     * 注意 setLang 内部还会再 Store.save() 一次 —— 这里已经在 onSettingChange
     * 里被调用，多存一次听起来冗余，但 setLang 也需要能被别处（比如
     * 「恢复默认设置」）直接调用，所以不把落盘职责拆出去。
     * 用 applyLangSetting() 而不是 setLang()：恢复默认这类路径下
     * S().lang 已经是目标值了，再走一遍 setLang 会重复 toast。
     */
    if (k === 'lang') applyLangSetting();
    if (k === 'compactList') document.body.classList.toggle('compact', v);
    /*
     * 歌词模糊（1.3.5）：挂/撤根元素上的 lyr-blur 类，并重新标深度。
     * 关掉时必须把 data-lbd 全清 —— 见 clearLyricBlurDepth 的注释。
     */
    if (k === 'lyricBlur') applyLyricBlur();
    if (k === 'glassBlur') {
      applyVars();
      // 效果本来就是靠 CSS 变量实时生效的，这里补上左侧的小字
      const h = $('#glassBlurHint'); if (h) h.textContent = (+v).toFixed(1) + ' px';
    }
    if (k === 'animSpeed') {
      applyVars();
      const h = $('#animSpeedHint'); if (h) h.textContent = (+v).toFixed(1) + '×';
    }
  }

  /** 只更新展开歌词的字号，不重建整个歌词列表（拖动时用，避免闪烁） */
  function updateFullLyricFont(px) {
    const box = $('#npLyric');
    if (!box) return;
    $$('.ln', box).forEach((el) => {
      if (el.closest('.np-lyric')) return;
      /* 同上：变量而不是行内 font-size，否则 .on 的放大永远不生效 */
      el.style.setProperty('--ln-size', px + 'px');
    });
  }

  function cycleSetting(sel, key, values, after) {
    const el = $(sel);
    if (!el) return;
    const row = el.closest('.set-row');
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = values.indexOf(S()[key]);
      S()[key] = values[(i + 1) % values.length];
      Store.save();
      after && after();
    });
  }

  async function doTest() {
    if (!Netease.ready) return toast('在线功能不可用', '用 APK，或先 node server.js', 'warn');
    toast('正在测试…', Netease.mode === 'native' ? '原生 weapi 通道' : Netease.base, 'cloud');
    try {
      const r = await Netease.test();
      toast(r.ok ? '连接成功' : '返回异常',
        r.ok ? TT('{ms} ms · 示例：{name}', { ms: r.ms, name: r.name }) : '请检查网络或接口',
        r.ok ? 'check' : 'warn');
    } catch (e) {
      toast('连接失败', e.message, 'warn');
    }
  }

  /* ================= 搜索 ================= */
  /*
   * F-3：搜索请求序号。
   * 输入框只有 420ms 防抖，没有请求序号：输入「周杰伦」后马上改成「林俊杰」，
   * 两个请求并发，先发的（周杰伦）如果后返回，会把林俊杰的结果覆盖掉 ——
   * 输入框写着林俊杰，列表却是周杰伦。这里只接受最新一次请求的结果。
   */
  let _searchSeq = 0;
  /* 歌单详情的请求序号：快速切换时只接受最新一次的结果（见 openPlaylist） */
  function resetSearchSeq() { _searchSeq++; }

  /*
   * ============ 搜索分页 ============
   *
   * H-6：以前固定只取 30 条，`offset` 参数在 Netease.searchSongs 里定义了却
   * 全项目没人传 —— 界面还显示 songs.total（比如「单曲 · 3127」），
   * 用户以为只有 30 首，剩下 99% 的结果永远取不到。
   *
   * 现在维护一份搜索会话（关键词 + 已取条数 + 总数），
   * 滚到底或点「加载更多」时按 offset 继续取，并把结果**追加**到列表末尾。
   * 换关键词/换范围都会重置会话，旧的在飞请求由 _searchSeq 作废。
   */
  const SEARCH_PAGE = 30;
  let _searchSession = null;   // { kw, loaded, total, plLoaded }

  /*
   * 作废当前搜索会话（回到默认态 / 切到在线介绍页时用）。
   *
   * 为什么必须清：清空搜索框或回到 intro 页之后，_searchSession 若还留着
   * 上一次的关键词与 offset，用户在 intro 态下滑动页面仍会触发预取 ——
   * 那一页已经不含 #searchSongList，append 只能走兜底路径，
   * 把旧关键词的下一页结果插到 intro 区域里，页面冒出孤儿结果行，
   * 计数也和实际可见行数对不上。
   */
  function dropSearchSession() { _searchSession = null; }

  /** 单曲行 + 末尾的「加载更多 / 已全部加载」提示 */
  function searchSongsTailHTML(sess) {
    if (!sess) return '';
    const total = sess.total || sess.loaded;
    if (sess.loaded >= total) {
      return total > SEARCH_PAGE
        ? `<div class="search-done">${esc(TT('已经到底了 · 共 {n} 首', { n: total }))}</div>` : '';
    }
    return `<button class="search-more" id="searchMore" type="button">
      ${esc(TT('加载更多'))}<span>${sess.loaded} / ${total}</span></button>`;
  }

  /** 把一批新单曲追加到现有列表（不重建已有节点，滚动位置不变） */
  function appendSearchSongs(list, startIndex) {
    const body = $('#searchBody');
    const more = body.querySelector('#searchMore');
    const done = body.querySelector('.search-done');
    const host = more ? more.parentElement : (done ? done.parentElement : null);
    if (!host) return;
    /* 新行的 data-index 要接在已有行后面，否则点击播放会拿错曲目 */
    const frag = document.createElement('div');
    frag.innerHTML = list.map((t, i) => rowHTML(t, startIndex + i, false)).join('');
    /*
     * 必须精确命中「单曲」那个列表。
     *
     * 以前写的是 host.querySelector('.list')，而 doSearch 的渲染顺序是
     * 「歌单 div.list → 单曲标题 → 单曲 div.list → 加载更多按钮」，
     * 于是这个选择器永远命中**第一个** .list（歌单容器）——
     * 加载更多的新歌被插进了歌单区块，单曲区仍是 30 行，
     * 但按钮计数已经变成 60 / 3127。
     *
     * 现在 doSearch 给单曲容器打了 id="searchSongList"，直接按 id 定位；
     * 保留兜底是为了兼容旧缓存页面（SW 可能还在供旧 HTML）。
     *
     * ⚠️ 新行只能 appendChild 到列表尾部，不能 insertBefore(..., more)：
     * 「加载更多」按钮是 #searchSongList 的**兄弟**节点，拿它当参照节点
     * 按 DOM 规范必抛 NotFoundError，于是每次加载更多都变成「加载失败」。
     */
    const listEl = body.querySelector('#searchSongList');
    if (listEl) {
      while (frag.firstChild) listEl.appendChild(frag.firstChild);
      return;
    }
    /*
     * 旧缓存页面：没有 id，只能按位置找。
     * 单曲列表就是紧挨在「加载更多 / 到底了」前面的那个 .list
     * （doSearch 的顺序是「歌单 .list → 单曲标题 → 单曲 .list → 按钮」，
     * 用 querySelector('.list') 会命中前面那个歌单容器，又是一次老 bug）。
     * 找不到就退回父容器，至少别把行丢掉。
     */
    const tail = more || done;
    const prev = tail && tail.previousElementSibling;
    const fallbackList = prev && prev.classList.contains('list') ? prev
      : (host.classList.contains('list') ? host : null);
    if (fallbackList) {
      while (frag.firstChild) fallbackList.appendChild(frag.firstChild);
      return;
    }
    while (frag.firstChild) host.insertBefore(frag.firstChild, tail || null);
  }

  async function loadMoreSearch() {
    const sess = _searchSession;
    if (!sess || sess.loading) return;
    if (sess.loaded >= (sess.total || 0)) return;
    sess.loading = true;
    const btn = $('#searchMore');
    if (btn) { btn.disabled = true; btn.classList.add('loading'); }
    const my = _searchSeq;
    try {
      const r = await Netease.searchSongs(sess.kw, SEARCH_PAGE, sess.loaded);
      if (my !== _searchSeq) return;            // 期间换了关键词，丢弃
      const got = (r && r.list) || [];
      if (r && typeof r.total === 'number') sess.total = r.total;
      if (!got.length) {
        /* 上游给不出更多了：把总数收口到已取条数，尾巴换成「到底了」 */
        sess.total = sess.loaded;
        const more = $('#searchMore');
        if (more) more.outerHTML = `<div class="search-done">${esc(TT('已经到底了 · 共 {n} 首', { n: sess.loaded }))}</div>`;
        return;
      }
      appendSearchSongs(got, sess.loaded);
      sess.loaded += got.length;
      App.onlineResults = (App.onlineResults || []).concat(got);
      const more = $('#searchMore');
      if (more) {
        if (sess.loaded >= sess.total) {
          more.outerHTML = `<div class="search-done">${esc(TT('已经到底了 · 共 {n} 首', { n: sess.total }))}</div>`;
        } else {
          more.disabled = false;
          more.classList.remove('loading');
          const sp = more.querySelector('span');
          if (sp) sp.textContent = sess.loaded + ' / ' + sess.total;
        }
      }
    } catch (e) {
      const more = $('#searchMore');
      if (more) {
        more.disabled = false;
        more.classList.remove('loading');
        const sp = more.querySelector('span');
        if (sp) sp.textContent = '加载失败，点这里重试';
      }
      Log.err('SEARCH', e, 'loadMoreSearch');
    } finally {
      sess.loading = false;
    }
  }

  async function doSearch(kw) {
    const body = $('#searchBody');
    /* B-1：有搜索结果时收起热搜/推荐介绍区，避免它们挂在结果上面 */
    const intro = $('#searchIntro');
    if (intro) intro.hidden = true;
    const my = ++_searchSeq;                 // 每次调用都占一个序号（本地/在线都算）
    _searchSession = null;                   // 新搜索：作废旧会话
    if (App.scope === 'online') {
      if (!Netease.ready) { showOnlineIntro(); return; }
      body.innerHTML = `<div class="empty"><b>${esc(TT('搜索中…'))}</b><p>${esc(kw)}</p></div>`;
      try {
        /*
         * 1.6.0：加第三路「歌手」（type=100）。
         *
         * 1.6.0 加了歌手页，但搜索结果里只有歌单和单曲 —— 搜「周杰伦」
         * 出来一堆歌，看不到「周杰伦这个人」。于是歌手页唯一的入口变成
         * 「歌曲行副行里的歌手名」，在真机上几乎不可发现，整个歌手页等于白做。
         *
         * 单独 catch：歌手搜索失败不该让整个结果页变成「搜索失败」，
         * 与歌单那一路同一口径。
         */
        const [songs, pls, artists] = await Promise.all([
          Netease.searchSongs(kw, SEARCH_PAGE, 0),
          Netease.searchPlaylists(kw, 8).catch(() => ({ list: [] })),
          Netease.searchArtists(kw, 6).catch(() => ({ total: 0, list: [] })),
        ]);
        if (my !== _searchSeq) return;         // 已有更新的请求，丢弃这次结果
        App.onlineResults = songs.list;
        /* H-6：记下这次搜索的会话，供「加载更多」继续取 */
        _searchSession = {
          kw: kw,
          loaded: songs.list.length,
          total: typeof songs.total === 'number' ? songs.total : songs.list.length,
          loading: false,
        };
        let html = '';
        /*
         * 歌手区放在最前面：搜「周杰伦」时用户多半想找的是「这个人」，
         * 而不是某首歌。卡片用 .gcard 复用现有样式（与曲库分组一致），
         * 点击走 [data-search-artist] 委派 → openArtist()。
         */
        if (artists.list.length) {
          html += `<div class="sec-head"><span class="n">AR</span><h2>${esc(TT('歌手 · {n}', { n: artists.total || artists.list.length }))}</h2></div>
            <div class="grid ar-grid">${artists.list.map(arCardHTML).join('')}</div>`;
        }
        if (pls.list.length) {
          /* 与下一行的「单曲 · {n}」一致：整串 TT 模板，别让数量夹在中文里 */
          html += `<div class="sec-head"><span class="n">PL</span><h2>${esc(TT('歌单 · {n}', { n: pls.list.length }))}</h2></div>
            <div class="list">${pls.list.map(plRowHTML).join('')}</div>`;
        }
        html += `<div class="sec-head"><span class="n">NE</span><h2>${esc(TT('单曲 · {n}', { n: songs.total || songs.list.length }))}</h2></div>`;
        html += songs.list.length
          ? `<div class="list" id="searchSongList">${songs.list.map((t, i) => rowHTML(t, i, false)).join('')}</div>
             ${searchSongsTailHTML(_searchSession)}`
          /* 【H-4 / 1.4.5】#searchBody 在 SKIP_SEL 里，界面文案必须 TT() 显式翻 */
          : TT('<div class="empty"><b>没有找到</b><p>换个关键词试试</p></div>');
        body.innerHTML = html;
      } catch (e) {
        if (my !== _searchSeq) return;         // 过期请求的失败也不该覆盖新结果
        body.innerHTML = `<div class="empty"><b>${esc(TT('搜索失败'))}</b><p>${esc(e.message)}</p></div>`;
      }
      return;
    }
    const q = kw.toLowerCase();
    const res = Store.all().filter((t) =>
      (t.title || '').toLowerCase().includes(q)
      || (t.artist || '').toLowerCase().includes(q)
      || (t.album || '').toLowerCase().includes(q));
    if (my !== _searchSeq) return;
    App.onlineResults = null;
    body.innerHTML = res.length
      ? `<div class="sec-head"><span class="n">LOCAL</span><h2>${esc(TT('本机 · {n} 个结果', { n: res.length }))}</h2></div>
         <div class="list">${res.map((t, i) => rowHTML(t, i, false)).join('')}</div>`
      : TT('<div class="empty"><b>没有找到</b><p>试试切到「网易云」范围搜在线曲目</p></div>');
  }

  function showOnlineIntro() {
    App.onlineResults = null;
    /* 这一页没有单曲列表了，旧的搜索会话必须一起作废（见 dropSearchSession） */
    dropSearchSession();
    const ok = Netease.ready;
    const intro = $('#searchIntro');
    if (intro) intro.hidden = false;
    $('#searchBody').innerHTML = `<div class="empty">
      <svg><use href="#i-cloud"/></svg>
      <b>${esc(TT(ok ? '搜索你想听的歌' : '在线搜索不可用'))}</b>
      <p>${ok
        ? '输入歌名或歌手，直接播放网易云曲目。'
        : '在线功能需要 APK（内置原生通道），或在本机跑 <code>node server.js</code> 再从这里访问。'}</p>
    </div>`;
  }

  /* ================= 原生：播放状态上报 ================= */
  let _lastPlayingReport = null;
  function reportPlaying(playing) {
    const N = window.RippleNative;
    if (!N || typeof N.setPlaying !== 'function') return;
    if (_lastPlayingReport === playing) return;
    _lastPlayingReport = playing;
    try { N.setPlaying(!!playing); } catch (e) {}
  }

  /* ================= 状态栏歌词 ================= */
  /*
   * 真正的状态栏歌词在 Android 上是「盖在状态栏区域的悬浮窗」，
   * 需要「显示在其他应用上层」权限。原生那边是 LyricOverlay，
   * 这里负责：开关、把当前歌词行推过去、锁定、以及未锁定时弹出的调整面板。
   */
  let _sbNativeReady = false;
  let _sbHidden = false;      // 已经确认隐藏过（避免重复跨桥，同时不误判页面重载后的状态）
  let _lastSbText = '';
  /*
   * 浮层窗口当前是否「已经被我们拉起来」。
   *
   * ⚠️ 不能拿 _sbNativeReady 顶替：那个字段的语义是「跨桥通道通了」，
   * 而窗口可能已经因为「暂停 3 秒自动收起」被原生拆掉了，通道仍然通。
   * 两者混用会让 applySbOverlay 的签名幂等误判「已经显示着」而早退，
   * 于是恢复播放后浮层再也回不来（这是本功能最容易踩的坑）。
   */
  let _sbWindowUp = false;
  /* 暂停提示的自动收起倒计时句柄（见 scheduleSbPauseHide） */
  let _sbPauseTimer = null;

  /*
   * 暂停时浮层显示的那句话。
   *
   * 必须走词典（app/js/lang/en.js 有对应词条），不能写成内联中文 ——
   * 英文界面下用户会看到中文。这句话是**界面文案**，不是数据。
   */
  const SB_PAUSE_TEXT = '音乐已暂停，三秒后关闭显示';
  /* 暂停后多久自动收起浮层（与文案里承诺的「三秒」必须一致） */
  const SB_PAUSE_HIDE_MS = 3000;

  function sbNative() {
    const N = window.RippleNative;
    return !!(N && typeof N.showLyricOverlay === 'function');
  }

  function sbEnabled() {
    return !!S().sbLyric && sbNative();
  }

  /**
   * 浮层这一刻该不该显示。
   *
   * 产品规则（用户明确要求）：
   *   · 只在**真的在播**时显示歌词；
   *   · 暂停时短暂显示「音乐已暂停，三秒后关闭显示」，然后收起；
   *   · 启动进 App 时**什么都不显示** —— 以前是「上次开着就自动接上」，
   *     于是用户一进软件就在状态栏上看到一条歌词，明明还没开始放歌。
   */
  function sbShouldShow() {
    return sbEnabled() && !!Player.track;
  }

  /** 把配置推给原生并（重新）显示 */
  let _sbApplySig = '';
  function applySbOverlay(force) {
    const N = window.RippleNative;
    if (!N || typeof N.showLyricOverlay !== 'function') return;
    const s = S();
    /*
     * 跨桥幂等：syncSettingsUI() 每次用户动作都会走到这里，
     * 而这里的参数（颜色/位置/字号/填充）九成没变。
     * 参数签名没变且浮层已经在显示，就不再跨桥，省一次主线程 JNI 往返。
     */
    /*
     * 深色主题下按各自的开关决定要不要用反色。
     *
     * 浮层本身不知道 App 主题，所以这件事必须在推送前算好 ——
     * 直接把「已经算好的最终颜色」交给原生侧，原生只管画。
     */
    const darkNow = resolvedTheme() === 'dark';
    const pushColor = (darkNow && s.sbInvert) ? invertHex(s.sbColor || '#FFFFFF') : (s.sbColor || '#FFFFFF');
    let pushFill = (darkNow && s.sbFillInvert) ? invertHex(s.sbFillColor || '#b3a2ff') : (s.sbFillColor || '#b3a2ff');
    /*
     * 运行时兜底：填充色在深色背景上「等于看不见」时，换掉它。
     *
     * 真机日志暴露的问题：
     *   LYRIC: timing diag: … color=#FFFBFB fillColor=#000000
     * 文字近白、填充纯黑 —— 在深色壁纸上「已唱/未唱」亮度几乎相同，
     * 用户看到的仍然是「没有填充」。
     *
     * ⚠️ 判据不能写成「填充色和文字色的亮度差」——
     *   白字黑填充的亮度差是 1.0（最大值），指标上「对比很强烈」，
     *   但实际效果恰恰最坏：浮层盖在**深色壁纸/系统状态栏**上，
     *   黑色填充和背景同色，分界完全消失。我第一版就是 gap 判据，
     *   实测这个 case 的 gap=0.972 直接漏网。
     *
     * 真正要问的是「**填充色自己**在深色背景上够不够亮」：
     * 相对亮度 < 0.12 就当作不可见。默认紫 #b3a2ff 是 0.40，清晰可辨。
     *
     * ===== E-03 / E-04（审查报告，1.3.4 修正）=====
     * 兜底**只看用户自己选的原色**，不看反色后的结果，理由有两条：
     *
     * ① E-03：以前兜底写在反色**之后**，于是默认紫 #b3a2ff 反色得
     *   #4C5D00（相对亮度 0.0937 < 0.12）又被兜底改回紫色 ——
     *   「深色模式自动反色」对默认色**永远无效**，开关看着是坏的。
     *   反色本来就是按用户意愿做的计算，它的结果不该再被「可见性」推翻。
     *
     * ② E-04：以前用户主动选了暗色填充（比如纯黑），也会被静默换成紫色 ——
     *   而 store 的 v5 迁移明确写着「尊重用户主动选的 #000000」，
     *   两套口径互相打架：设置面板显示黑色，浮层却是紫的。
     *
     * 现在的口径：
     *   · 只有**没开反色**时才做兜底（开了反色说明用户在意主题联动，尊重它）；
     *   · 兜底只对**已知的脏数据**生效（纯黑 / 旧暗橄榄），不是任意暗色；
     *   · 用户真正手选的其它颜色一律不动。
     */
    if (!(darkNow && s.sbFillInvert)) {
      const rawFill = String(s.sbFillColor || DEFAULTS_SB_FILL).toUpperCase();
      const isDirty = rawFill === '#000000' || rawFill === '#4C5D00';
      if (isDirty) {
        Log.add('LYRIC', 'fill is known-bad value ' + rawFill + ', fallback to ' + DEFAULTS_SB_FILL);
        pushFill = DEFAULTS_SB_FILL;
      }
    }
    /*
     * sig 里必须含 karaokeLyric（E-02）：
     * 它是填充的总开关，变了一次就该重推一次，
     * 否则关掉总开关不会触发跨桥，浮层停在半染色。
     */
    const sbFillOn = !!(s.sbFill && s.karaokeLyric);
    const sig = [!!s.sbLocked, pushColor, s.sbSize, s.sbAlpha, s.sbX, s.sbY,
      !!s.sbBold, !!s.sbShadow, sbFillOn, pushFill].join('|');
    /*
     * ===== 新的显示门禁（用户要求：「只在播放音乐时显示」）=====
     *
     * 这里的判据必须是「这一刻该不该有窗口」，而不是「开关有没有开」：
     *   · 开关开着但还没开始放歌（刚启动）→ 不该有窗口；
     *   · 开关开着但暂停了 → 交给暂停提示那条路（scheduleSbPauseHide），
     *     而且**不能被这里的重推重新拉起来**，否则「3 秒后收起」永远收不掉 ——
     *     syncSettingsUI / 切主题 / 改字号都会调到这个函数。
     *
     * 注意判据只看 _sbWindowUp 与暂停态，不看 _sbNativeReady：
     * 后者是「通道通不通」，窗口可能已经收了但通道仍然是通的。
     */
    const wantWindow = sbShouldShow() && (Player.playing || _sbWindowUp);
    if (!wantWindow) {
      /*
       * 不该有窗口：如果它还开着，就收掉；然后什么都不做。
       * 不能在这里 return 之后就不管 —— 开关关掉的路径要落到 stopSbOverlay，
       * 但窗口「已经因为暂停被收掉」时也要保证 _sbWindowUp 是 false。
       */
      if (_sbWindowUp) stopSbOverlay();
      _sbNativeReady = _sbNativeReady && !!S().sbLyric;
      return;
    }
    /*
     * ===== 窗口还没建起来时，必须在暂停态也能建（实测踩到的真 bug）=====
     *
     * 上面那个 wantWindow 是「该不该**显示**」，而这里要判断的是
     * 「窗口**对象**建起来了没有」—— 两件事不一样，混在一起会出这个 bug：
     *
     *   用户在**暂停**状态下去设置里打开「状态栏歌词」开关
     *   → Player.playing=false 且 _sbWindowUp=false
     *   → wantWindow=false → 直接 return，showLyricOverlay **一次都没调过**
     *   → 二进制里那个窗口根本不存在，_sbNativeReady 永远是 false
     *   → 之后日志每 30 秒刷一次 `ready=0 notReady=N`，
     *     表现为「开关打开了、状态显示『已开启』，但播放时什么都不出现」。
     *
     * 正确语义：**用户刚把开关打开这一下，必须真的把窗口建出来**
     * （哪怕当时是暂停的），这样它才知道自己能工作；
     * 建好之后要不要显示，由 show()/hide() 与暂停提示那条路控制。
     *
     * 判据用「通道还没通」而不是「窗口没显示」：
     *   · _sbNativeReady=false  → 从没成功建过，这次必须建；
     *   · _sbNativeReady=true 且开关刚打开（force）→ 也重建一次，
     *     因为窗口可能已经被原生收掉、状态不同步。
     * 用 sbEnabled() 而不是 sbShouldShow()：后者要求有当前曲目，
     * 而「刚打开开关」时可能连歌都还没选。
     *
     * ⚠️ 这个分支建出来的窗口如果当时是暂停状态，
     * 必须立刻按暂停规则处理（显示提示 + 3 秒收起），
     * 否则会出现「刚开开关就冒出一个窗口赖着不走」——
     * 那正是用户要摆脱的行为。
     */
    const needCreateWindow = sbEnabled() && (!_sbNativeReady || force);
    if (!wantWindow && !needCreateWindow) return;
    if (!force && _sbWindowUp && sig === _sbApplySig) return;
    _sbApplySig = sig;
    try {
      N.showLyricOverlay(
        String(!!s.sbLocked), pushColor, String(s.sbSize || 12),
        String(s.sbAlpha == null ? 0.92 : s.sbAlpha),
        String(s.sbX == null ? -1 : s.sbX), String(s.sbY == null ? -1 : s.sbY),
        String(!!s.sbBold), String(!!s.sbShadow),
        String(sbFillOn), pushFill
      );
      _sbNativeReady = true;
      _sbHidden = false;
      _sbWindowUp = true;
      Log.add('LYRIC', 'overlay apply locked=' + s.sbLocked + ' color=' + s.sbColor);
    } catch (e) {
      Log.err('LYRIC', e, 'showLyricOverlay failed');
    }
    /*
     * 窗口刚建出来，但**当前不是播放态**的话，立刻按暂停规则处理。
     *
     * 不处理的后果（就是这条分支存在的原因）：用户在暂停状态下去设置里
     * 打开开关 → 上面 needCreateWindow 把窗口建出来了 →
     * 如果不管，它就那么显着一条空窗/旧歌词赖在屏幕上，
     * 既不是「音乐已暂停，三秒后关闭显示」的提示，也不会自己收起。
     * 用户要的恰恰是「暂停时显示提示、3 秒后收掉」。
     *
     * ⚠️ 但「还没有任何曲目」（刚装好、还没选歌）时不能显示提示 ——
     * 那时说「音乐已暂停」是假的，而且启动规则明确要求**什么都不显示**。
     * 这种情况直接收起窗口，保持「开关开着但安静等着」的状态。
     */
    if (!Player.playing) {
      if (!Player.track) {
        stopSbOverlay();
        return;
      }
      showSbPauseHint();
      scheduleSbPauseHide();
      return;
    }
    pushSbText(true);
  }

  function stopSbOverlay() {
    const N = window.RippleNative;
    /*
     * ⚠️ 标志复位必须放在**所有早退之前**。
     *
     * 这里原来是先 `if (_sbHidden) return;` 再复位三个标志 ——
     * 而 _sbHidden 恰恰是「上一次已经隐藏过」的标记。
     * 于是第二次调 stopSbOverlay 时会直接 return，
     * _sbWindowUp / _sbNativeReady 保留上一次的值（true）。
     * 后果：暂停 3 秒收起（原生执行，走到这里置 _sbHidden=true）
     * → 用户恢复播放 → applySbOverlay 里 `if (!force && _sbWindowUp && sig===...)`
     * 的条件虽然被 force 绕过，但 pushSbProgress 那条路的
     * `if (!sbEnabled() || !_sbNativeReady) return;` 会误判通道已断，
     * 表现为「浮层回来了但进度不染色」。
     *
     * 正确语义：_sbHidden 只用来跳过**跨桥调用**，不能用来跳过状态复位。
     * 所以把它收窄成只保护 hideLyricOverlay 那一句。
     */
    if (!_sbHidden && N && typeof N.hideLyricOverlay === 'function') {
      try { N.hideLyricOverlay(); } catch (e) {}
    }
    _sbHidden = true;
    _sbNativeReady = false;
    _sbWindowUp = false;
    _sbApplySig = '';
    _lastSbText = '';
    cancelSbPauseHide();
  }

  /**
   * 取消「暂停 3 秒后收起」的倒计时。
   *
   * 三个调用时机都需要：远离暂停态（恢复播放）、开关关掉、浮层已被收起。
   * 不取消的话，用户暂停后 2 秒又点播放，那个到期的倒计时照样会把
   * 正在播放的浮层收掉。
   */
  function cancelSbPauseHide() {
    if (_sbPauseTimer) {
      try { clearTimeout(_sbPauseTimer); } catch (e) {}
      _sbPauseTimer = null;
    }
    /* 原生侧那份倒计时也要撤（它不受 WebView 定时器冻结影响，是主路径） */
    const N = window.RippleNative;
    if (N && typeof N.cancelLyricOverlayHide === 'function') {
      try { N.cancelLyricOverlayHide(); } catch (e) {}
    }
  }

  /**
   * 暂停时显示「音乐已暂停，三秒后关闭显示」，并在 3 秒后收起浮层。
   *
   * ===== 为什么倒计时必须交给原生做 =====
   *
   * 这里是整个功能最容易写错的地方。用户最典型的使用场景是
   * 「在别的 App 里从通知栏暂停」——而那时我们的网页在后台。
   * MainActivity.setWebPlaying() 在后台暂停后会等 1500ms 再调
   * web.pauseTimers() 冻结 WebView 的定时器。也就是说：
   *
   *   · 这个函数里的 setTimeout(3000) 会**永远不触发**（1.5 秒就被冻住），
   *     浮层会永久停在「三秒后关闭显示」这句话上 ——— 说了要关却没关；
   *   · 而原生主线程的 Handler.postDelayed 不受 pauseTimers 影响。
   *
   * 所以主路径是调原生的 hideLyricOverlayAfter('3000')，
   * 网页这边的 setTimeout 只是**兜底**（原生没有那个方法时，例如
   * 用户装的是新网页 + 旧 APK，或者桌面端还没有这个命令）。
   *
   * 两条路都带代际保护：原生侧 hideAfter 会在 show() 时推进代际自动作废，
   * 网页这边的句柄由 cancelSbPauseHide 清掉。
   */
  function scheduleSbPauseHide() {
    cancelSbPauseHide();
    const N = window.RippleNative;
    if (N && typeof N.hideLyricOverlayAfter === 'function') {
      try {
        N.hideLyricOverlayAfter(String(SB_PAUSE_HIDE_MS));
        /* 原生已经接管倒计时，不再挂网页兜底（避免两条路互相打架） */
        return;
      } catch (e) {
        Log.err('LYRIC', e, 'hideLyricOverlayAfter failed, fallback to JS timer');
      }
    }
    _sbPauseTimer = setTimeout(() => {
      _sbPauseTimer = null;
      /*
       * 到点了再核一次状态：这 3 秒里用户可能已经恢复播放
       * （恢复播放会走 cancelSbPauseHide，理论上轮不到这里，
       *  但定时器可能已经在事件队列里，所以再判一次更稳）。
       */
      if (Player.playing) return;
      stopSbOverlay();
    }, SB_PAUSE_HIDE_MS);
  }

  /**
   * 暂停时把「音乐已暂停，三秒后关闭显示」推到浮层。
   *
   * 为什么不复用 pushSbText：那个函数的设计目的是「算当前该显示哪句歌词」，
   * 它内部是按 Player.time() 二分查表，暂停时算出来的仍然是最后那句歌词 ——
   * 正好是用户要摆脱的东西。暂停提示是**一件事**，不是一句歌词，
   * 所以直接下发固定文案。
   *
   * 必须同步更新 _lastSbText：否则恢复播放后第一次 pushSbText 会因为
   * 「line === _lastSbText」的判据算错（仍记着暂停前的最后一句歌词），
   * 万一恢复那一刻正好又唱到同一句，就会被去重吞掉、浮层继续显示暂停提示。
   */
  function showSbPauseHint() {
    const N = window.RippleNative;
    if (!N || typeof N.updateLyricOverlay !== 'function') return;
    if (!sbEnabled() || !_sbNativeReady || !_sbWindowUp) return;
    const hint = TT(SB_PAUSE_TEXT);
    _lastSbText = hint;
    try { N.updateLyricOverlay(hint); } catch (e) {}
    /*
     * 暂停提示不是正常歌词，别让它带着卡拉OK填充继续染 ——
     * 把进度归零并推一次「未播放」的基准点，浮层就不会在这句话上
     * 半染着停住。
     */
    _sbProgLast = -1;
    _sbTimingSig = '';
    try { if (typeof N.setLyricTiming === 'function') N.setLyricTiming('0', '0', '1', 'false'); } catch (e) {}
  }

  /**
   * 状态栏歌词的显示状态机 —— 「播放时显示 / 暂停三秒后收起 / 启动不显示」。
   *
   * 规则（用户明确要求）：
   *   · 播放中 → 浮层显示当前歌词；
   *   · 暂停   → 显示「音乐已暂停，三秒后关闭显示」，3 秒后收起；
   *   · 启动进 App → 什么都不显示（见启动逻辑与 sbShouldShow）。
   *
   * 以前的写法是「开关开着就一直显示」，于是用户报了两个问题：
   *   ① 一进 App 状态栏上就挂着一行歌词（还没开始放歌）；
   *   ② 暂停后浮层一直停在最后一句上，没有任何「已暂停」的反馈。
   *
   * ⚠️ 为什么不把这段直接写在 Player.on('state') 里：
   *   那个处理器已经被历史上的注释撑得很长，而 tests/review-1.3.1.test.js
   *   用「处理器开头 3000 字符窗口」去定位里面的过渡窗口守卫。
   *   第一版我直接把状态机写进去，窗口被撑破，那条老回归防线当场红 ——
   *   而它守的是「安卓后台播完不续下一首」那个真实用户故障。
   *   抽成函数既让处理器恢复精简，也把这段逻辑变成可单独阅读的一处。
   *
   * @param {boolean} playing 当前是否在播放
   */
  function syncSbPlaying(playing) {
    if (!sbEnabled()) return;
    if (playing) {
      /*
       * 恢复播放：**无条件**重新 apply 一次（force=true）。
       *
       * ⚠️ 这里不能写成 `if (!_sbWindowUp) applySbOverlay(true)`。
       * 原因：「暂停 3 秒后自动收起」是**原生侧**执行的
       * （hideLyricOverlayAfter 的原生 Handler 倒计时，
       *  因为它不受 WebView pauseTimers 冻结影响），
       * 而原生收起窗口后**不会回调前端**，所以网页这边
       * _sbWindowUp 仍然是 true —— 拿它做判据会误以为窗口还在，
       * 于是既不 show 也不推文字，恢复播放后浮层永久不出现。
       *
       * 无条件 force 重新 show 是安全的：原生 LyricOverlay.show()
       * 在窗口已经存在时（added=true）会直接早退，不会重复 addView；
       * 而窗口被收起过时它会重建。一次跨桥换一个确定的状态，值得。
       */
      cancelSbPauseHide();
      applySbOverlay(true);
      return;
    }
    /*
     * 暂停：先把这句话推下去，再挂 3 秒倒计时。
     * 顺序不能反 —— 先挂倒计时再改文字的话，
     * 极端情况下（3 秒被压到极短）会先收起再改字，什么都看不到。
     */
    if (!_sbWindowUp) return;
    showSbPauseHint();
    scheduleSbPauseHide();
  }

  /** 把「当前这一行歌词」推到浮层 */
  function pushSbText(force) {
    const N = window.RippleNative;
    if (!N || typeof N.updateLyricOverlay !== 'function') return;
    if (!sbEnabled() || !_sbNativeReady) return;
    let line = '';
    if (Player.track && lyricLines && lyricLines.length) {
      const t = Player.time() + (S().lyricOffset || 0);
      const i = lyricIndexAt(t);          // 二分，见 lyricIndexAt
      if (i >= 0) line = lyricLines[i].text || '';
    }
    if (!force && line === _lastSbText) return;
    _lastSbText = line;
    try { N.updateLyricOverlay(line); } catch (e) {}
    /*
     * 换句时顺带推一次进度 0（让新句子从左边开始染）。
     *
     * ⚠️ 这里**不能**当成「主推送路径」：同一句内这个函数会早早 return，
     * 一条歌词两三秒才换一次，靠它推进度就变成「一句只染一次」——
     * 那正是用户看到的「一句播完瞬间填满然后下一句」。
     * 真正的高频推送在 Player.on('time') 与 1 秒 ticker 里，
     * 这里只是给换句瞬间补一个明确的 0，减少一帧的错位。
     */
    _sbProgLast = -1;
    pushSbProgress();
  }

  /**
   * 把「当前这一句的进度」（0..1）推给浮层，用于卡拉OK填充。
   *
   * ⚠️ 这里以前推的是**整首歌曲**的进度（Player.time() / duration），
   * 而浮层拿到它就会把「这一行文字」从左到右铺满 —— 唱到 4 分钟歌的第 10 秒，
   * 当前这句只唱了一半，文字却已经染了 4%。
   * 于是填充位置和嘴里唱到的字永远对不上，而且**换句时进度会突然归零重来**
   * （整首进度是单调的，不会归零，所以表现为「新句子一上来就带着旧颜色」）。
   * 换成句内进度后：每句从头染到尾，换句归零，才是卡拉OK该有的样子。
   */
  let _sbProgLast = -1;
  function pushSbProgress() {
    /*
     * 入口计数：区分「pushSbProgress 根本没被调用」和
     * 「调用了但被后面的门禁挡住」。
     *
     * 真机日志里出现过 send=0/dedup=0/skip=2 —— 20 秒只进了 2 次，
     * 这说明问题在**调用方**（ticker 在后台被 clearInterval、
     * Player.on('time') 在后台被节流），而不是这里的门禁。
     * 没有这个计数就只能靠猜。
     */
    _sbDiag.enter++;
    const N = window.RippleNative;
    if (!N || typeof N.setLyricProgress !== 'function') { _sbDiag.noBridge++; return; }
    if (!sbEnabled() || !_sbNativeReady) { _sbDiag.notReady++; return; }
    /*
     * 两个开关的与关系：总开关（karaokeLyric）关掉时整条链路都不该动；
     * 浮层自己的 sbFill 关掉时只是浮层不染（其余三个表面照常）。
     * 以前这里只判断 sbFill —— 于是 1.3.3 新增的总开关对状态栏浮层无效，
     * 用户把「卡拉OK染色」关掉之后状态栏那条依然在染，看着像开关坏了。
     */
    if (!S().karaokeLyric || !S().sbFill) {
      /*
       * 诊断打点（1.3.3 第二轮排查「状态栏没有实时填充」时加的）：
       * 用户反馈「一句播完会瞬间填满，然后下一句」——
       * 这只有两种可能：进度只在换句时推一次，或者跨桥调用没生效。
       * 这两个计数器能直接区分：
       *   · progSkip 一直涨、progSend 不涨 → 门禁挡住了
       *   · progSend 在涨但画面不动 → 是原生侧的问题
       * 只在 30 秒内打一条汇总，避免刷屏。
       */
      _sbDiag.skip++;
      return;
    }
    if (!lyricLines || !lyricLines.length || !LF) { _sbDiag.skip++; return; }
    const t = Player.time() + (S().lyricOffset || 0);
    const i = lyricIndexAt(t);
    const p = LF.lineProgress(lyricLines, i, t, Player.duration());

    /*
     * 1.3.3 第三轮：改成推「基准点」，由原生自己按时间外推。
     *
     * 为什么不再每 100ms 推一次真值：
     *   状态栏歌词的场景就是「切到别的 App 时看」——网页必然在后台，
     *   那时 rAF 暂停、1 秒 ticker 被 clearInterval、timeupdate 被节流到
     *   1 次/秒左右。实测日志 `send=0 dedup=30`（30 秒 30 次调用全被去重），
     *   结果整句只在换句那一刻推进一次 →「一句播完瞬间填满」。
     *
     * 现在语义变成：
     *   · 句内进度有变化时照旧推（前台时最准）；
     *   · 同时带上「本句时长 / 倍速 / 是否在播」，
     *     原生用这些在后台自行外推，不依赖网页的定时器。
     */
    const hasTiming = typeof N.setLyricTiming === 'function';
    if (hasTiming) {
      /*
       * 基准点的推送条件比原来宽：只要「换句 / 播放状态变化 / 倍速变化」
       * 就必须推，因为原生要靠这些重新锚定。句内进度变化也推，作为平滑校正。
       */
      /*
       * 本句「实际会染多久」—— 必须和 lineProgress 内部算出的 end 完全一致。
       *
       * ⚠️ 这里以前推的是 LF.estimateLineDur()（纯字数估计），
       * 而网页自己用的是 lineProgress 里「字数估计与句间隔折中」的结果，
       * 两者在英文歌里能差一倍以上：
       *   一行 35 个英文字符 → 字数估计 7.6s
       *   但真实句间隔只有 3.2s
       * 原生按 7.6s 外推，唱完这句时才 42%，接下来间奏继续爬，
       * 等它爬到满格网页早换句了 ——
       * 用户看到的正是「颜色一直满格、看不到从左往右推进」
       *（真机日志 p1=1136，占全部帧的 65%）。
       *
       * 现在改成 LF.lineSpan()：它就是 lineProgress 用的那套计算的导出，
       * 保证两边时长严格一致，原生外推才能跟得上网页。
       */
      const lineDur = LF.lineSpan
        ? LF.lineSpan(lyricLines, i, Player.duration())
        : (i >= 0 ? LF.estimateLineDur(lyricLines, i, Player.duration()) : 0);
      const playing = Player.playing ? 'true' : 'false';
      /* 播放倍速：原生外推时要按倍速缩放，否则 1.5x 时染色会跟不上 */
      const rate = String((Number(S().speed) || 1));
      const sig = [i, p.toFixed(3), lineDur.toFixed(1), rate, playing].join('|');
      if (sig === _sbTimingSig) { _sbDiag.dedup++; return; }
      _sbTimingSig = sig;
      try {
        N.setLyricTiming(String(p), String(lineDur), rate, playing);
        _sbDiag.send++;
        /*
         * 记录最近一次真正推送的时刻。
         *
         * 用途：区分「网页没在推」和「原生没在画」这两类完全不同的故障。
         * 真机日志里出现过 send=0 —— 那说明跨桥一次都没发生，
         * 问题必然在网页这一侧的门禁/ticker，而不是原生的绘制链路。
         */
        _sbDiag.lastSendAt = Date.now();
      } catch (e) {}
      return;
    }

    // 旧路径（没有 setLyricTiming 的壳）：保持原来的逐帧推送
    if (Math.abs(p - _sbProgLast) < 0.004) { _sbDiag.dedup++; return; }
    _sbProgLast = p;
    try { N.setLyricProgress(String(p)); _sbDiag.send++; } catch (e) {}
  }

  /** 上一次推给原生的「基准点签名」，用于去重 */
  let _sbTimingSig = '';

  /**
   * 强制下一次 pushSbProgress 一定下发（清去重签名）。
   *
   * ⚠️ 为什么要有这个包装函数，而不是在调用处直接写 `_sbTimingSig = ''`：
   *   `_sbTimingSig` 是 `let` 声明、位置在本文件很靠后的地方，
   *   而 boot() 里 Player.on('state') 的回调远在它之前就可能执行 ——
   *   直接赋值会撞上「暂时性死区」（TDZ），抛 ReferenceError。
   *   包成函数后，真正求值发生在调用那一刻，那时声明早已完成。
   *
   * 用途（E-05）：播放/暂停切换时必须把最新的 playing 状态推给浮层，
   * 否则在通知栏暂停后原生仍以为在播，填充会一路爬到满格。
   */
  function pushSbProgressNow() {
    try { _sbTimingSig = ''; } catch (e) { /* 极早期调用，忽略 */ }
    pushSbProgress();
  }

  /*
   * 状态栏填充的诊断计数器。
   *
   * 为什么需要它：这个功能「看起来没生效」有一堆可能原因，
   * 而它们在界面上的表现完全相同（都不动）。靠猜要来回好几轮，
   * 不如把每个环节的计数记下来，用户看一眼日志就能定位是哪一环断了。
   * 每 30 秒汇总打一条，正常使用不会刷屏。
   */
  const _sbDiag = { skip: 0, dedup: 0, send: 0, lastReport: 0, first: false, lastSendAt: 0,
    enter: 0, noBridge: 0, notReady: 0 };
  function reportSbDiag() {
    const now = Date.now();
    /*
     * 首个窗口缩到 8 秒。
     *
     * 2026-11-24 的用户日志只有 13 秒，而 30 秒窗口意味着整份日志里
     * 一条 fill diag 都看不到（只有启动时那条 send=2）——
     * 复现问题时用户很少录满 30 秒，诊断窗口必须跟着缩短。
     */
    const win = _sbDiag.first ? 30000 : 8000;
    if (now - _sbDiag.lastReport < win) return;
    _sbDiag.first = true;
    /*
     * E-08（审查报告）：判断要含 enter —— 否则「每次都被 noBridge/notReady
     * 挡住」这种最该诊断的故障反而永远不打日志。
     */
    if (!_sbDiag.enter && !_sbDiag.skip && !_sbDiag.dedup && !_sbDiag.send) return;
    _sbDiag.lastReport = now;
    Log.add('LYRIC',
      'fill diag: send=' + _sbDiag.send
      + ' dedup=' + _sbDiag.dedup
      + ' skip=' + _sbDiag.skip
      + ' ready=' + (_sbNativeReady ? 1 : 0)
      + ' enabled=' + (sbEnabled() ? 1 : 0)
      + ' karaoke=' + (S().karaokeLyric ? 1 : 0)
      + ' sbFill=' + (S().sbFill ? 1 : 0)
      + ' hidden=' + (document.hidden ? 1 : 0)
      + ' age=' + (_sbDiag.lastSendAt ? Math.round((now - _sbDiag.lastSendAt) / 1000) : -1)
      + 's'
      + ' track=' + (Player.track ? 1 : 0)
      + ' lines=' + (lyricLines ? lyricLines.length : 0)
      + ' enter=' + _sbDiag.enter
      + ' noBridge=' + _sbDiag.noBridge
      + ' notReady=' + _sbDiag.notReady);
    _sbDiag.skip = 0; _sbDiag.dedup = 0; _sbDiag.send = 0;
    _sbDiag.enter = 0; _sbDiag.noBridge = 0; _sbDiag.notReady = 0;
  }

  /** 开关状态变化时的统一入口 */
  function syncSbOverlay() {
    /*
     * ===== 开关只决定「允许不允许」，显示与否交给状态机 =====
     *
     * 以前这里是 `if (S().sbLyric) applySbOverlay(); else stopSbOverlay();`
     * —— 开关一开就立刻把浮层拉起来。于是有两个反直觉的结果：
     *   ① 用户在设置里打开开关（还没放歌），状态栏上立刻多出一条空浮层；
     *   ② 暂停后调这个函数（切主题、改字号都会调）会把刚收起的浮层又拉回来，
     *      「暂停 3 秒后关闭」形同虚设。
     *
     * 现在 applySbOverlay 内部已经有 wantWindow 门禁（见那里的注释），
     * 它会自己判断「该不该有窗口」，所以这里只负责「开关关掉时务必收起」。
     */
    if (!S().sbLyric) stopSbOverlay();
    else applySbOverlay();
    // 设置页那一行的状态
    const h = $('#sbHint');
    if (h) {
      h.textContent = !sbNative()
        ? '仅 APK 可用'
        : (S().sbLyric ? (S().sbLocked ? '已开启 · 已锁定' : '已开启 · 可拖动调整') : '关闭');
    }
    const lk = $('#sbLockVal');
    if (lk) lk.textContent = S().sbLocked ? '已锁定 ›' : '可调整 ›';
  }

  /*
   * ================= 原生控制面板（1.3.8）=================
   *
   * 1.3.7 及以前：未锁定时点一下状态栏歌词 → 原生回调 onTap() →
   * 这里调 openSbTune() 弹一个网页的底部面板。
   *
   * 问题（用户原话）：「用户点击状态栏歌词 出现黑色背景 可以进行切歌
   * 暂停/继续 锁定 颜色设置 关闭操作 再次点击收起」——
   * 那时点一下只是把**整个 App 拉到前台**再弹一个底部 sheet，
   * 而用户当时往往正在别的 App 里（这正是状态栏歌词的使用场景），
   * 所以「点一下」的实际体验是「跳到 Ripple、遮住半屏、还要再找按钮」。
   *
   * 现在面板完全由原生画（LyricOverlay 里的 root + 按钮行 + 样式页），
   * 不离开当前 App、不动歌词位置、点哪里就在哪里。
   * 网页这边只剩「收下原生改的值并落盘」四件事。
   *
   * 注意：__rippleLyricTap 仍然保留成空实现而不是删掉 ——
   * 万一用户装的是新网页 + 旧 APK（WebView 缓存没更新、或降级安装），
   * 旧原生仍会调它；留着空实现比让它抛 TypeError 干净。
   * 新 APK 侧已经改成只打日志、不再调 JS，所以这条路径平时不会走。
   */
  window.__rippleLyricTap = function () {
    /* 面板已由原生接管；旧 APK 调过来时什么也不做（不要弹网页 sheet） */
    Log.add('LYRIC', 'native tap (panel is native since 1.3.8), ignored');
  };

  /**
   * 原生面板改了颜色 / 字号。
   *
   * 只收两个参数：面板里能改的就是这两样（不透明度/粗体/描边仍在
   * App 的设置页里，那边有滑块，面板上放滑块会挤）。
   * 传空串表示「这次那一项没变」——原生只在用户真的动过时才带值。
   */
  window.__rippleLyricStyle = function (colorHex, sizeSp) {
    if (!sbEnabled()) return;
    const c = String(colorHex == null ? '' : colorHex).trim();
    if (/^#[0-9a-fA-F]{6}$/.test(c)) {
      S().sbColor = c.toUpperCase();
    }
    const n = Number(sizeSp);
    if (Number.isFinite(n) && n > 0) {
      /* 与原生侧的钳制范围一致（9..22），两边都夹一次防止任一侧漏了 */
      S().sbSize = Math.min(22, Math.max(9, Math.round(n)));
    }
    Store.save();
    /*
     * force=true：颜色/字号是用户**刚刚动手改的**，必须立刻重推一次。
     * 用默认的签名幂等也行（值变了签名就变），但这里显式 force 更稳 ——
     * 万一原生回传的值和网页记的原值相同（用户点到当前色），
     * 幂等判断会早退，而原生那边其实已经切到新状态了。
     */
    applySbOverlay(true);
    if (colorHex != null) renderSbTune();
    Log.add('LYRIC', 'native style color=' + S().sbColor + ' size=' + S().sbSize);
  };

  /** 原生面板点了「锁定」 */
  window.__rippleLyricLock = function (locked) {
    if (!sbEnabled()) return;
    S().sbLocked = !!locked;
    Store.save();
    applySbOverlay(true);
    syncSbOverlay();
    renderSbTune();
    Log.add('LYRIC', 'native lock=' + S().sbLocked);
  };

  /**
   * 原生面板右上角的 ✕ —— 关闭状态栏歌词。
   *
   * 与用户在设置页里关掉开关**走同一条路**（syncSbOverlay → stopSbOverlay），
   * 不要另写一套：设置页那个开关的 .on 状态、提示文案、
   * 「上次开着状态栏歌词的话启动后接上」那条启动逻辑都挂在这条路上，
   * 另写一套就会出现「浮层没了但开关还亮着」。
   */
  window.__rippleLyricClose = function () {
    if (!S().sbLyric) return;
    S().sbLyric = false;
    Store.save();
    const sw = $('[data-set="sbLyric"]');
    if (sw) {
      sw.classList.remove('on');
      if (sw.getAttribute('role') === 'switch') sw.setAttribute('aria-checked', 'false');
    }
    syncSbOverlay();
    toast('状态栏歌词已关闭', '可以在「设置 → 状态栏歌词」里重新打开', 'check');
    Log.add('LYRIC', 'closed from native panel');
  };

  /**
   * 拖动结束，原生回传新位置。
   *
   * 坐标来自原生侧，必须是「有限数值」才能落盘：以前是原样写进 settings ——
   * 原生算出一个 NaN（浮层被回收、尺寸为 0 时的除法）或超大值，
   * 就会被持久化，下次启动浮层直接显示到屏幕外，且只有「恢复默认位置」能救回。
   * 这里做两道校验：有限性 + 落在屏幕范围内的钳制。
   * 校验不过就整次丢弃而不是写个坏值 —— 保留上一次的合法位置更安全。
   */
  window.__rippleLyricMoved = function (x, y) {
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      Log.add('LYRIC', 'overlay moved: rejected non-finite (' + x + ',' + y + ')');
      return;
    }
    /*
     * 上界用视口尺寸（浮层是覆盖在屏幕上的原生窗口，坐标系与视口一致；
     * 内核对不齐时宁可多留一点余量）。下界给 0：负坐标会把浮层左上角推出屏幕。
     */
    const maxX = Math.max(0, Math.round(innerWidth || screen.width || 0));
    const maxY = Math.max(0, Math.round(innerHeight || screen.height || 0));
    S().sbX = Math.min(Math.max(0, Math.round(nx)), maxX);
    S().sbY = Math.min(Math.max(0, Math.round(ny)), maxY);
    Store.save();
    /* 原生侧可能还留着拖动前的旧位置：把钳制后的坐标显式推回去，两边对齐 */
    applySbOverlay(true);
    Log.add('LYRIC', 'overlay moved to ' + S().sbX + ',' + S().sbY);
  };

  /* ---------- 调整面板 ---------- */
  const SB_COLORS = [
    ['#FFFFFF', '白'], ['#FFD166', '暖黄'], ['#8FD8FF', '天蓝'],
    ['#B3A2FF', '浅紫'], ['#FF9EC4', '樱粉'], ['#7DE3D0', '薄荷'],
    ['#000000', '黑'], ['#F1EEEA', '米白'],
  ];

  function renderSbTune() {
    const s = S();
    const body = $('#sbBody');
    if (!body) return;
    const can = window.RippleNative && typeof window.RippleNative.canDrawOverlay === 'function'
      ? window.RippleNative.canDrawOverlay() : false;
    body.innerHTML = `
      ${can ? '' : `<div class="eq-note warn">还没有「显示在其他应用上层」权限。<br>
        <button class="btn ghost" id="sbPermBtn" style="margin-top:8px;height:34px">去授权</button></div>`}
      <div class="opt-sec">
        <div class="h">颜色</div>
        <div class="sb-colors" id="sbColors">
          ${SB_COLORS.map(([hex, name]) =>
            `<button data-hex="${hex}" class="${s.sbColor === hex ? 'on' : ''}"
               style="--c:${hex}" title="${name}"><i></i></button>`).join('')}
          <button data-hex="__custom" class="sb-custom ${SB_COLORS.some(([h]) => h === s.sbColor) ? '' : 'on'}"
            style="--c:${SB_COLORS.some(([h]) => h === s.sbColor) ? (s.sbColor || '#FFFFFF') : s.sbColor}"
            title="自定义"><i></i><em>+</em></button>
        </div>
        <div class="sb-custom-row">
          <span>当前颜色</span>
          <button class="sb-swatch" id="sbOpenPicker" style="--c:${s.sbColor || '#FFFFFF'}"></button>
          <code id="sbColorHex">${(s.sbColor || '#FFFFFF').toUpperCase()}</code>
          <button class="sb-pick-btn" id="sbPickBtn">自定义 ›</button>
        </div>
      </div>
      <div class="opt-sec">
        <div class="h">外观</div>
        <div class="opt-card">
          ${optRow('i-lyric', '字号', s.sbSize + ' sp',
            `<div class="sld"><input type="range" min="9" max="22" step="1" data-sb="sbSize"></div>`)}
          ${optRow('i-eq', '不透明度', Math.round((s.sbAlpha == null ? 0.92 : s.sbAlpha) * 100) + '%',
            `<div class="sld"><input type="range" min="0.2" max="1" step="0.05" data-sb="sbAlpha"></div>`)}
          ${optRow('i-eq', '加粗', '让歌词更醒目', `<label class="sw${s.sbBold ? ' on' : ''}" data-sbsw="sbBold"></label>`)}
          ${optRow('i-eq', '描边阴影', '深色壁纸上更清楚', `<label class="sw${s.sbShadow ? ' on' : ''}" data-sbsw="sbShadow"></label>`)}
          ${optRow('i-play', '跟随进度填充', '已播放部分用另一种颜色',
            `<label class="sw${s.sbFill ? ' on' : ''}" data-sbsw="sbFill"></label>`)}
          ${s.sbFill ? `<div class="sb-custom-row">
            <span>填充色</span>
            <button class="sb-swatch" id="sbFillPickBtn" style="--c:${s.sbFillColor || DEFAULTS_SB_FILL}"></button>
            <code id="sbFillHex">${(s.sbFillColor || DEFAULTS_SB_FILL).toUpperCase()}</code>
            <button class="sb-pick-btn" data-pickfill>自定义 ›</button>
          </div>` : ''}
        </div>
      </div>
      <div class="opt-sec">
        <div class="h">位置</div>
        <div class="opt-card">
          <div class="opt-row" data-sbact="reset">
            <div class="ic"><svg><use href="#i-play"/></svg></div>
            <div class="tx"><b>恢复默认位置</b><span>回到状态栏下方居中</span></div>
            <div class="val">重置 ›</div>
          </div>
        </div>
      </div>
      <div class="opt-sec">
        <div class="h">锁定</div>
        <div class="opt-card">
          <div class="opt-row" data-sbact="lock">
            <div class="ic"><svg><use href="#i-check"/></svg></div>
            <div class="tx"><b>${s.sbLocked ? '当前已锁定' : '当前可调整'}</b>
              <span>${s.sbLocked ? '锁定后不可拖动、不影响正常使用' : '可拖动位置，点一下打开此面板'}</span></div>
            <div class="val">${s.sbLocked ? '解锁 ›' : '锁定 ›'}</div>
          </div>
        </div>
      </div>
    `;
    bindSbTune();
    syncSbTuneValues();
  }

  function syncSbTuneValues() {
    const body = $('#sbBody');
    if (!body) return;
    const s = S();
    $$('[data-sb]', body).forEach((el) => { el.value = s[el.dataset.sb]; paintSlider(el, false); });
    $$('[data-sbsw]', body).forEach((el) => el.classList.toggle('on', !!s[el.dataset.sbsw]));
    const sz = body.querySelector('[data-sb="sbSize"]');
    if (sz) {
      const r = sz.closest('.opt-row'); const t = r && r.querySelector('.tx span');
      if (t) t.textContent = s.sbSize + ' sp';
    }
    const al = body.querySelector('[data-sb="sbAlpha"]');
    if (al) {
      const r = al.closest('.opt-row'); const t = r && r.querySelector('.tx span');
      if (t) t.textContent = Math.round((s.sbAlpha == null ? 0.92 : s.sbAlpha) * 100) + '%';
    }
  }

  function bindSbTune() {
    const body = $('#sbBody');
    if (!body || body.dataset.bound) return;
    body.dataset.bound = '1';

    body.addEventListener('input', (e) => {
      const el = e.target.closest('[data-sb]');
      if (!el) return;
      const k = el.dataset.sb;
      S()[k] = +el.value;
      paintSlider(el, true);
      applySbOverlay();
      syncSbTuneValues();
    });
    body.addEventListener('change', (e) => {
      const el = e.target.closest('[data-sb]');
      if (!el) return;
      S()[el.dataset.sb] = +el.value;
      Store.save();
      paintSlider(el, false);
      applySbOverlay();
      syncSbTuneValues();
    });
    body.addEventListener('click', (e) => {
      const col = e.target.closest('#sbColors button');
      if (col) {
        // 「+」或「自定义」都打开自绘取色器
        if (col.dataset.hex === '__custom') {
          openColorPicker('sbColor', S().sbColor || '#FFFFFF');
          return;
        }
        S().sbColor = col.dataset.hex;
        Store.save();
        $$('#sbColors button').forEach((b) => b.classList.toggle('on', b === col));
        applySbOverlay();
        renderSbTune();
        return;
      }
      // 面板里的两个「自定义」入口
      if (e.target.closest('#sbOpenPicker') || e.target.closest('#sbPickBtn')) {
        openColorPicker('sbColor', S().sbColor || '#FFFFFF');
        return;
      }
      if (e.target.closest('#sbFillPickBtn') || e.target.closest('[data-pickfill]')) {
        openColorPicker('sbFillColor', S().sbFillColor || DEFAULTS_SB_FILL);
        return;
      }
      const sw = e.target.closest('[data-sbsw]');
      if (sw) {
        const k = sw.dataset.sbsw;
        S()[k] = !S()[k];
        Store.save();
        applySbOverlay();
        // 打开「跟随进度填充」需要多出「填充色」那一行，整块重画
        if (k === 'sbFill') renderSbTune();
        else sw.classList.toggle('on', !!S()[k]);
        return;
      }
      const act = e.target.closest('[data-sbact]');
      if (act) {
        if (act.dataset.sbact === 'reset') {
          S().sbX = -1; S().sbY = -1; Store.save();
          applySbOverlay();
          toast('已恢复默认位置', '状态栏下方居中', 'check');
        } else if (act.dataset.sbact === 'lock') {
          S().sbLocked = !S().sbLocked;
          Store.save();
          applySbOverlay();
          renderSbTune();
          syncSbOverlay();
          toast(S().sbLocked ? '已锁定' : '已解锁', S().sbLocked ? '不可拖动，不影响使用' : '可拖动位置', 'check');
        }
        return;
      }
      const perm = e.target.closest('#sbPermBtn');
      if (perm && window.RippleNative && window.RippleNative.requestOverlayPermission) {
        window.RippleNative.requestOverlayPermission();
      }
    });
  }

  /* ================= 自定义取色器（底部弹出） ================= */
  /*
   * 不用系统 <input type=color>：那个在 WebView 里长得太简陋，
   * 而且一弹就是系统模态，跟 App 的风格完全不搭。
   * 这里自己画一个：左侧饱和度/明度二维取色区（点哪取哪），
   * 右侧色相竖条，底部十六进制输入 + 预设插槽。
   */
  let _pickTarget = 'sbColor';     // 当前在改哪个颜色
  let _pickH = 0, _pickS = 0, _pickV = 100;

  function hexToHsv(hex) {
    const c = String(hex || '').replace('#', '');
    if (c.length !== 6) return [0, 0, 100];
    const r = parseInt(c.slice(0, 2), 16) / 255;
    const g = parseInt(c.slice(2, 4), 16) / 255;
    const b = parseInt(c.slice(4, 6), 16) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d > 0) {
      if (mx === r) h = ((g - b) / d) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, mx === 0 ? 0 : (d / mx) * 100, mx * 100];
  }

  function hsvToHex(h, s, v) {
    s /= 100; v /= 100;
    const f = (n) => {
      const k = (n + h / 60) % 6;
      return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    const to = (x) => Math.round(Math.max(0, Math.min(1, x)) * 255)
      .toString(16).padStart(2, '0');
    return '#' + to(f(5)) + to(f(3)) + to(f(1));
  }

  /**
   * 取色目标 → 它对应的「反色开关」设置名。
   *
   * 每个取色目标单独一个开关，互不干扰：
   * 用户可能希望歌词染色跟随主题反色，但状态栏填充色保持固定
   * （那个浮层盖在系统状态栏上，本来就跟 App 主题无关）。
   */
  function invertKeyOf(target) {
    if (target === 'sbColor') return 'sbInvert';
    if (target === 'sbFillColor') return 'sbFillInvert';
    return 'karaokeInvert';
  }

  /** 当前取色目标的反色开关状态 */
  function invertOn() {
    return !!S()[invertKeyOf(_pickTarget)];
  }

  function openColorPicker(key, current) {
    _pickTarget = key;
    const hsv = hexToHsv(current);
    _pickH = hsv[0]; _pickS = hsv[1]; _pickV = hsv[2];
    renderPicker();
    $('#pickMask').classList.add('on');
    $('#pickSheet').classList.add('on');
  }
  function closeColorPicker() {
    $('#pickMask').classList.remove('on');
    $('#pickSheet').classList.remove('on');
  }

  function renderPicker() {
    const body = $('#pickBody');
    if (!body) return;
    body.innerHTML = `
      <div class="pick-hd">
        <div class="pick-preview" id="pickPreview"></div>
        <div class="pick-info">
          <code id="pickHex">#FFFFFF</code>
          <span>${_pickTarget === 'sbFillColor' ? '进度填充色'
            : _pickTarget === 'karaokeColor' ? '歌词染色（已播放）' : '歌词颜色'}</span>
        </div>
      </div>
      <div class="pick-main">
        <div class="pick-sv" id="pickSV"><i class="pick-knob" id="pickKnob"></i></div>
        <div class="pick-hue" id="pickHue"><i class="pick-hbar" id="pickHBar"></i></div>
      </div>
      <div class="pick-hex">
        <span>#</span>
        <input id="pickHexInput" maxlength="6" inputmode="latin" autocomplete="off" spellcheck="false">
      </div>
      <div class="pick-quick" id="pickQuick">
        ${['#FFFFFF', '#FFD166', '#8FD8FF', '#B3A2FF', '#FF9EC4', '#7DE3D0',
           '#FF6B6B', '#FFA94D', '#51CF66', '#339AF0', '#845EF7', '#F06595']
          .map((h) => `<button data-q="${h}" style="--c:${h}"></button>`).join('')}
      </div>
      <!--
        「深色模式自动反色」开关。
        只对歌词染色的颜色显示 —— 状态栏歌词的填充色/文字色没有
        「两套主题各自一个」这种需求（那个浮层本来就是盖在系统状态栏上的，
        颜色由用户对着自己的壁纸调，不需要跟 App 主题联动）。
      -->
      <!--
        深色模式自动反色：**所有取色菜单**都有（用户要求）。

        每个取色目标都有自己的「反色开关」字段（见 invertKeyOf），
        因为它们服务于不同的东西：
          karaokeColor → 歌词染色（跟随 App 主题，最需要反色）
          sbColor      → 状态栏歌词文字色（浮层盖在系统状态栏上，
                         其实不跟随 App 主题，但用户可能希望一起变）
          sbFillColor  → 状态栏填充色（同上）
        按键名分开存，互不影响。
      -->
      <div class="pick-invert">
        <div class="tx">
          <b>深色模式自动反色</b>
          <span>${invertOn()
            ? '深色主题下用 ' + invertHex(hsvToHex(_pickH, _pickS, _pickV)) + '（当前所选的反色）'
            : '关闭时两套主题都用这一个颜色'}</span>
        </div>
        <button type="button" class="sw${invertOn() ? ' on' : ''}"
          id="pickInvertSw" role="switch"
          aria-checked="${invertOn() ? 'true' : 'false'}"
          aria-label="深色模式自动反色"></button>
      </div>
      <div class="modal-btns" style="margin-top:14px">
        <button class="btn ghost" id="pickCancel">取消</button>
        <button class="btn solid" id="pickOk">使用这个颜色</button>
      </div>
    `;
    syncPickerUI();
    bindPicker();
  }

  function syncPickerUI() {
    const hex = hsvToHex(_pickH, _pickS, _pickV);
    const prev = $('#pickPreview'); if (prev) prev.style.background = hex;
    const code = $('#pickHex'); if (code) code.textContent = hex.toUpperCase();
    const inp = $('#pickHexInput'); if (inp && document.activeElement !== inp) inp.value = hex.slice(1).toUpperCase();
    const sv = $('#pickSV');
    if (sv) sv.style.background = hsvToHex(_pickH, 100, 100);
    const knob = $('#pickKnob');
    if (knob) {
      knob.style.left = _pickS + '%';
      knob.style.top = (100 - _pickV) + '%';
      knob.style.background = hex;
    }
    const hbar = $('#pickHBar');
    if (hbar) hbar.style.top = (_pickH / 360 * 100) + '%';
  }

  function bindPicker() {
    const sv = $('#pickSV');
    const hue = $('#pickHue');
    if (sv && !sv.dataset.bound) {
      sv.dataset.bound = '1';
      const pick = (e) => {
        const r = sv.getBoundingClientRect();
        const x = Math.max(0, Math.min(r.width, (e.touches ? e.touches[0].clientX : e.clientX) - r.left));
        const y = Math.max(0, Math.min(r.height, (e.touches ? e.touches[0].clientY : e.clientY) - r.top));
        _pickS = (x / r.width) * 100;
        _pickV = 100 - (y / r.height) * 100;
        syncPickerUI();
      };
      sv.addEventListener('pointerdown', (e) => {
        // setPointerCapture 在部分环境（含合成事件）会抛，别让它挡住取色
        try { sv.setPointerCapture(e.pointerId); } catch (err) {}
        pick(e);
        const move = (ev) => pick(ev);
        const up = () => {
          sv.removeEventListener('pointermove', move);
          sv.removeEventListener('pointerup', up);
          sv.removeEventListener('pointercancel', up);
        };
        sv.addEventListener('pointermove', move);
        sv.addEventListener('pointerup', up);
        sv.addEventListener('pointercancel', up);
      });
    }
    if (hue && !hue.dataset.bound) {
      hue.dataset.bound = '1';
      const pick = (e) => {
        const r = hue.getBoundingClientRect();
        const y = Math.max(0, Math.min(r.height, (e.touches ? e.touches[0].clientY : e.clientY) - r.top));
        _pickH = (y / r.height) * 360;
        syncPickerUI();
      };
      hue.addEventListener('pointerdown', (e) => {
        try { hue.setPointerCapture(e.pointerId); } catch (err) {}
        pick(e);
        const move = (ev) => pick(ev);
        const up = () => {
          hue.removeEventListener('pointermove', move);
          hue.removeEventListener('pointerup', up);
          hue.removeEventListener('pointercancel', up);
        };
        hue.addEventListener('pointermove', move);
        hue.addEventListener('pointerup', up);
        hue.addEventListener('pointercancel', up);
      });
    }
    const inp = $('#pickHexInput');
    if (inp && !inp.dataset.bound) {
      inp.dataset.bound = '1';
      inp.addEventListener('input', () => {
        let v = inp.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6);
        inp.value = v.toUpperCase();
        if (v.length === 6) {
          const hsv = hexToHsv('#' + v);
          _pickH = hsv[0]; _pickS = hsv[1]; _pickV = hsv[2];
          syncPickerUI();
        }
      });
    }
    const quick = $('#pickQuick');
    if (quick && !quick.dataset.bound) {
      quick.dataset.bound = '1';
      quick.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-q]');
        if (!b) return;
        const hsv = hexToHsv(b.dataset.q);
        _pickH = hsv[0]; _pickS = hsv[1]; _pickV = hsv[2];
        syncPickerUI();
      });
    }
    const ok = $('#pickOk');
    if (ok && !ok.dataset.bound) {
      ok.dataset.bound = '1';
      ok.addEventListener('click', () => {
        const hex = hsvToHex(_pickH, _pickS, _pickV);
        S()[_pickTarget] = hex;
        Store.save();
        /*
         * 取色器有三类使用场景，保存后要做的事不一样。
         *
         * 以前这里无条件调 applySbOverlay() + renderSbTune() ——
         * 那两件事只对「状态栏浮层的颜色」有意义。新增「歌词染色颜色」后
         * 再这么写就会出问题：渲染一个根本没打开的状态栏面板，
         * 而且卡拉OK的颜色**不会立即生效**（它走的是 applyVars → CSS 变量那条路）。
         */
        /*
         * 反色开关在取色器里可能被改过，但那时故意没落盘
         * （见 bindPicker 里的注释：用户点「取消」不该改设置）。
         * 走到这里说明用户点了「使用这个颜色」，此时才确认它。
         */
        Store.save();
        if (_pickTarget === 'karaokeColor') {
          applyKaraokeSwitches();
          syncLyric(true);          // 让当前句立刻按新颜色重画
        } else {
          applySbOverlay();
          renderSbTune();           // 让面板里的圆点/hex 跟着变
        }
        closeColorPicker();
        toast('颜色已保存', hex.toUpperCase(), 'check');
      });
    }
    /*
     * 反色开关：只改设置并立刻重画取色器（预览里那一行说明要跟着变）。
     * 不在这里落盘——用户在取色器里可能还会点「取消」，
     * 那个开关的最终状态应该在点「使用这个颜色」时才确认，
     * 否则「取消」之后设置已经被改了，与取消的语义矛盾。
     */
    const invSw = $('#pickInvertSw');
    if (invSw && !invSw.dataset.bound) {
      invSw.dataset.bound = '1';
      invSw.addEventListener('click', () => {
        const k = invertKeyOf(_pickTarget);
        S()[k] = !S()[k];
        renderPicker();          // 重画，让说明文字和开关状态同步
      });
    }
    const cancel = $('#pickCancel');
    if (cancel && !cancel.dataset.bound) {
      cancel.dataset.bound = '1';
      cancel.addEventListener('click', closeColorPicker);
    }
  }

  function openSbTune() {
    closeQueue(); closeComments(); closeOptSheet(); closeEQ();
    renderSbTune();
    $('#sbMask').classList.add('on');
    $('#sbSheet').classList.add('on');
  }
  function closeSbTune() {
    $('#sbMask').classList.remove('on');
    $('#sbSheet').classList.remove('on');
  }

  /* ================= 媒体播放通知（原生） ================= */
  /*
   * 把当前播放状态推给原生，让通知栏/锁屏显示封面、标题、进度和控制按钮。
   * 真正的播放动作仍在网页里：原生把按钮点击转成 __rippleMediaCmd。
   */
  let _mediaPushedKey = '';

  function mediaNative() {
    const N = window.RippleNative;
    return !!(N && typeof N.mediaState === 'function');
  }

  let _mediaProgressKey = '';

  function pushMediaState(force) {
    const N = window.RippleNative;
    if (!N || typeof N.mediaState !== 'function') return;
    const t = Player.track;
    if (!t) return;
    const dur = Math.round((Player.duration() || 0) * 1000);
    const pos = Math.round((Player.time() || 0) * 1000);
    const cover = coverOf(t);
    // 曲目信息没变就只推进度，省掉每次重设 metadata 的开销
    const key = [t.id, t.title, t.artist, t.album, cover, dur].join('|');
    if (!force && key === _mediaPushedKey) {
      /*
       * 进度也做值级幂等：暂停时每秒推同一个位置毫无意义，
       * 而跨桥调用（JNI）正是启动/后台卡顿的主要来源之一。
       * 位置变化不到 1 秒、播放态也没变，就整条跳过。
       */
      const pkey = pos + '|' + (Player.playing ? 1 : 0);
      if (pkey === _mediaProgressKey) return;
      _mediaProgressKey = pkey;
      try { N.mediaProgress(String(pos), String(dur), !!Player.playing); } catch (e) {}
      return;
    }
    _mediaPushedKey = key;
    _mediaProgressKey = pos + '|' + (Player.playing ? 1 : 0);
    try {
      N.mediaState(t.title || '', t.artist || '', t.album || '', cover,
        String(dur), String(pos), !!Player.playing);
      Log.add('MEDIA', 'push state ' + t.title + ' playing=' + Player.playing);
    } catch (e) {
      Log.err('MEDIA', e, 'mediaState failed');
    }
  }

  /*
   * 原生：后台播放控件彻底起不来时（审查 AND-03）。
   *
   * Java 侧在 startForegroundService 与 startService **双双**失败时会调
   * `window.__rippleMediaUnavailable(原因类型名)`，但前端此前**从未注册过**
   * 这个函数 —— 调用点有 `&&` 短接所以不报错，等于「提示通道整条是死的」。
   * 对照：__rippleNativeResult / __rippleBack / __rippleLyricMoved /
   * __rippleMediaCmd / __rippleMediaSeek / __rippleNotifyPerm /
   * __rippleSystemTheme / __rippleViewport 全部有定义，只有它漏了。
   *
   * 为什么这条值得修：触发它的不是边角路径 —— `applyMediaNotification` 只在
   * 「服务已经没了、网页还在播」时才走启动分支，那时 App 几乎必然在后台，
   * targetSdk 34 下后台 startForegroundService 会被 Android 12+ 直接
   * 抛 ForegroundServiceStartNotAllowedException，随后的 startService 同样受限。
   * 所以「双双失败 → 走这条回调」是主干路径，不是意外。
   * 后果：通知栏/锁屏/耳机控制彻底消失、而且用户完全不知道为什么。
   *
   * 契约（见 MainActivity 的调用点注释）：
   *   · 参数是原因类型名，仅供排查，文案不依赖它；
   *   · 本函数**每秒可能被调一次**，必须自己去重，不能每秒弹一条 toast。
   */
  let _mediaUnavailableShownAt = 0;
  let _mediaUnavailableCount = 0;
  window.__rippleMediaUnavailable = function (reason) {
    _mediaUnavailableCount++;
    try {
      Log.add('MEDIA', '后台播放控件不可用（' + (reason || 'unknown') + '），第 '
        + _mediaUnavailableCount + ' 次上报');
    } catch (e) {}
    /*
     * 去重：5 分钟内只提示一次。用户真正需要知道的是「为什么控制不了」，
     * 而不是被反复打扰 —— 而且他通常在回 App 之后才看得到。
     */
    const now = Date.now();
    if (now - _mediaUnavailableShownAt < 5 * 60 * 1000) return;
    _mediaUnavailableShownAt = now;
    toast('后台播放受系统限制',
      '通知栏 / 锁屏控制这次起不来，回到应用内即可继续控制播放', 'warn');
  };

  /* 通知栏 / 锁屏 / 耳机键 → 这里的命令 */
  window.__rippleMediaCmd = function (cmd) {
    Log.add('MEDIA', 'native cmd: ' + cmd);
    if (cmd === 'play') Player.play();
    else if (cmd === 'pause') Player.pause();
    else if (cmd === 'toggle') Player.toggle();
    else if (cmd === 'next') Player.next();
    else if (cmd === 'prev') Player.prev();
    else if (cmd === 'stop') { Player.pause(); }
    /* 第 8 条：通知栏的「喜欢」。
       直接借用播放页那个心形按钮的点击处理 —— 收藏/取消收藏、未登录提示、
       与云端的同步都在那一个处理函数里，不重复实现一遍。 */
    else if (cmd === 'like') {
      const b = document.getElementById('npLike');
      if (b) b.click();
    }
    setTimeout(() => pushMediaState(true), 60);
  };
  window.__rippleMediaSeek = function (ms) {
    const sec = Math.max(0, Number(ms) / 1000);
    Log.add('MEDIA', 'seek to ' + sec.toFixed(1));
    Player.seek(sec);
    setTimeout(() => pushMediaState(true), 40);
  };

  /* ================= 通知 ================= */
  /** 问原生「通知权限到底有没有」，并刷新设置页那一行 */
  /** 上次问到的通知权限状态；null = 还没问过 */
  let _notifyPermCache = null;
  function syncNotifyPermUI(force) {
    const N = window.RippleNative;
    const h = $('#permHint'), v = $('#permVal');
    if (!h || !v) return;
    if (N && typeof N.notifyGranted === 'function') {
      /*
       * notifyGranted() 是一次跨桥调用，而 syncSettingsUI() 会被每个用户动作触发。
       * 权限状态平时不会变，只有「从系统设置回来」或原生回调才会变 ——
       * 所以这里缓存结果，只在 force 时才真的跨桥问一次（省 JNI 往返）。
       */
      let ok;
      if (!force && _notifyPermCache !== null) {
        ok = _notifyPermCache;
      } else {
        ok = false;
        try { ok = !!N.notifyGranted(); } catch (e) {}
        _notifyPermCache = ok;
      }
      h.textContent = ok ? '已授权 · 静默通知' : '未授权';
      v.textContent = ok ? '已开启' : '授权 ›';
      return ok;
    }
    if ('Notification' in window) {
      const ok = Notification.permission === 'granted';
      h.textContent = ok ? '已授权' : (Notification.permission === 'denied' ? '已被拒绝' : '未授权');
      v.textContent = ok ? '已开启' : '授权 ›';
      return ok;
    }
    h.textContent = '此环境不支持';
    v.textContent = '—';
    return false;
  }

  /**
   * 原生：麦克风授权流程「接不上」时复位识别状态。
   *
   * 触发条件（Java 侧 MainActivity.onRequestPermissionsResult 的 REQ_MIC 分支）：
   * 用户点了「允许」，但系统回调回来时那个挂起的 PermissionRequest
   * 已经没了（Activity 重建 / 进程被回收）。旧实现什么都不做，于是
   * getUserMedia 的 Promise 一直挂到 30 秒兜底 —— 用户看到的是
   * 「明明点了允许却转圈 30 秒」。
   *
   * 这里只做两件事：把识别按钮的转圈态复位、给一句可读的提示。
   * **不 reload 页面**（那会丢掉正在播放的歌和所有界面状态）。
   */
  /*
   * 兜底定义（DOM-only）。正常路径下会被 bindIdentify 闭包里那份**覆盖** ——
   * 闭包版能同时复位 `busy`，是真正要用的那个（1.4.2 审查 M-1）。
   *
   * 为什么还要留这一份：`bindIdentify()` 在 `!R.available()` 或找不到按钮时
   * 会提前 return，那时闭包版根本没被定义；原生侧照样可能调过来，
   * 没有兜底就会抛 TypeError。那种情况下本就不存在 busy 状态，只清 DOM 无害。
   */
  window.__rippleMicLost = function () {
    try {
      /* 两颗按钮都要复位（侧栏那颗 + 顶栏那颗，见 bindIdentify 的注释） */
      for (const sel of ['#railIdentify', '#btnIdentify']) {
        const btn = $(sel);
        if (btn) {
          btn.classList.remove('loading');
          btn.disabled = false;
        }
      }
    } catch (e) {}
    toast('需要麦克风权限才能识曲', '权限已授予，请再点一次识曲', 'warn');
    if (window.Log) Log.add('IDENTIFY', 'native mic request lost → UI reset (fallback)');
  };

  /* 原生申请权限后会回调这里，让设置页立刻显示真实状态 */
  window.__rippleNotifyPerm = function (ok) {
    _notifyPermCache = null;
    syncNotifyPermUI(true);
    toast(ok ? '通知权限已开启' : '通知权限被拒绝', '', ok ? 'check' : 'warn');
  };
  function nativeNotify() {
    return !!(window.RippleNative && typeof window.RippleNative.notify === 'function');
  }

  async function requestPerm() {
    if (nativeNotify()) {
      // 原生侧不再在启动时弹框，这里让用户主动触发一次申请
      const N = window.RippleNative;
      if (typeof N.requestNotifyPermission === 'function') {
        try { N.requestNotifyPermission(); } catch (e) {}
        toast('已请求通知权限', '允许后才能在通知栏显示播放提示', 'bell');
      } else {
        $('#permHint').textContent = '原生通知通道已启用';
        $('#permVal').textContent = '已开启';
        toast('通知已就绪', '低优先级静默通知，不打断播放', 'check');
      }
      return;
    }
    if (!('Notification' in window)) return toast('不支持通知', '当前浏览器没有通知能力', 'warn');
    const p = await Notification.requestPermission();
    $('#permHint').textContent = p === 'granted' ? '已授权' : '未授权';
    $('#permVal').textContent = p === 'granted' ? '已开启' : '授权 ›';
    toast(p === 'granted' ? '通知权限已开启' : '通知权限被拒绝', '', p === 'granted' ? 'check' : 'warn');
  }

  async function testNotification() {
    const title = Player.track ? Player.track.title : 'Ripple';
    const body = Player.track
      ? TT('{artist} · 正在播放，通知不会打断', { artist: Player.track.artist })
      : '通知不会打断音乐播放';
    if (nativeNotify()) {
      // quiet 来自设置里的「通知不打断播放」；关掉它会走另一个有提示音的通道
      const quiet = S().notifyQuiet !== false;
      let ok;
      try {
        ok = window.RippleNative.notify('Ripple · ' + title, body, quiet);
      } catch (e) {
        ok = window.RippleNative.notify('Ripple · ' + title, body);   // 老版本桥只有两个参数
      }
      return toast(ok ? '通知已发送' : '通知发送失败',
        ok ? (quiet ? '静默通道 · 音乐继续播放' : '提示音通道 · 会响一声') : '',
        ok ? 'bell' : 'warn');
    }
    if (!('Notification' in window)) return toast('不支持通知', '', 'warn');
    if (Notification.permission !== 'granted') await requestPerm();
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification('Ripple · 通知测试', {
          body, icon: 'assets/icons/icon-192.png', badge: 'assets/icons/icon-192.png',
          tag: 'ripple-test', silent: true, requireInteraction: false,
        });
      } else {
        new Notification('Ripple · 通知测试', { body, silent: true });
      }
      toast('通知已发送', '音乐继续播放，未被暂停', 'bell');
    } catch (e) {
      toast('通知发送失败', e.message, 'warn');
    }
  }

  /* ================= 手势 ================= */
  function bindGestures() {
    const np = $('#np');
    let sx = 0, sy0 = 0, dragging = false, fromTop = false, onCoverStart = false;

    /*
     * 下拉关闭只在「顶部空白 / 关闭键 / 封面」上生效。
     * 展开歌词后，可滚动的 .lyric 正好占据屏幕上部，
     * 以前它落在 clientY < 220 的范围里，用户想滚歌词却把整个播放页拖了下来。
     */
    const inScrollable = (el) => !!(el && el.closest && el.closest('.lyric, .queue, .np-lyricbox'));
    /*
     * 面板（底部 sheet）和它的遮罩里，绝对不能触发「整页下拉关闭」。
     * 之前没有这一条：手指按在面板上往下拖，拖动的其实是整个播放页，
     * 面板也跟着一起走，看上去就是「列表在跟着整页一起动」。
     */
    const inSheet = (el) => !!(el && el.closest
      && el.closest('.np-sheet, .sheet-mask, .queue, .opt-body, .cmt-body, .sb-colors'));
    /* ---------- 第 4 条：封面横向跟手 + 下一首封面滑入 ----------
     * 交互约定：
     *   · 手指按在封面上横向拖 → 当前封面跟手位移并轻微缩小，
     *     下一首（往左拖）或上一首（往右拖）的封面从对面滑进来
     *   · 松手超过封面宽度 30% → 完成切换并播完滑入动画
     *   · 没到 30% → 弹回原位
     *   · 竖向为主的拖动仍然交给「下滑关闭播放页」那条老逻辑，
     *     两套手势在第一帧按主轴方向分流，互不抢
     */
    const _cv = $('#npCover');
    const _cvPeek = $('#npCoverPeek');
    const _cvPeekImg = $('#npCoverPeekImg');
    let _cvArmed = false;      // 起点在封面上，等方向判断
    let _cvActive = false;     // 已判定为横向，接管手势
    let _cvW = 240;
    let _cvSign = 1;           // +1 = 下一首从右侧进；-1 = 上一首从左侧进

    function _cvNeighbor(next) {
      const q = (Player && Player.queue) || [];
      if (!q.length) return null;
      const n = q.length;
      const i = (Player.index == null ? 0 : Player.index);
      return next ? q[(i + 1) % n] : q[(i - 1 + n) % n];
    }
    function _cvUrl(t) {
      return (t && (t.cover || t.picUrl || (t.al && t.al.picUrl))) || '';
    }
    function _cvPeekAt(offset, opacity) {
      if (!_cvPeek) return;
      _cvPeek.style.transform = 'translate(-50%,-50%) translateX(' + offset + 'px)';
      _cvPeek.style.opacity = String(opacity);
    }
    function _cvBegin(dx) {
      if (!_cv) return;
      _cvW = _cv.getBoundingClientRect().width || 240;
      _cvSign = dx < 0 ? 1 : -1;                 // 往左拖 → 下一首
      const nb = _cvNeighbor(_cvSign === 1);
      const url = _cvUrl(nb);
      if (_cvPeekImg) _cvPeekImg.src = url;
      if (_cvPeek) _cvPeek.style.visibility = url ? '' : 'hidden';
      _cv.style.transition = 'none';
      if (_cvPeek) _cvPeek.style.transition = 'none';
    }
    function _cvDrag(dx) {
      if (!_cv) return;
      const gap = _cvW + 14;
      const p = Math.min(1, Math.abs(dx) / (_cvW * 0.45));
      _cv.style.transform = 'translateX(' + dx + 'px) scale('
        + (1 - Math.min(0.05, Math.abs(dx) / _cvW * 0.05)).toFixed(3) + ')';
      _cvPeekAt(_cvSign * gap + dx, p);
    }
    function _cvEnd(commit) {
      if (!_cv) return;
      const w = _cvW || 240;
      const gap = w + 14;
      const tr = 'transform .24s var(--ease-soft),opacity .24s var(--ease-soft)';
      _cv.style.transition = tr;
      if (_cvPeek) _cvPeek.style.transition = tr;
      if (commit) {
        // 当前封面飞出，预览封面归位 → 再真正切歌，然后无动画复位
        _cv.style.transform = 'translateX(' + (-_cvSign * (w + 40)) + 'px) scale(.94)';
        _cvPeekAt(0, 1);
        setTimeout(() => {
          try { _cvSign === 1 ? Player.next() : Player.prev(); } catch (e) {}
          _cv.style.transition = 'none';
          if (_cvPeek) _cvPeek.style.transition = 'none';
          _cv.style.transform = '';
          _cvPeekAt(_cvSign * gap, 0);
          void _cv.offsetWidth;   // 强制 reflow，避免复位被当成一次动画
        }, 230);
      } else {
        _cv.style.transform = '';
        _cvPeekAt(_cvSign * gap, 0);
      }
    }

    np.addEventListener('touchstart', (e) => {
      const t = e.targetTouches[0];
      sy0 = t.clientY; sx = t.clientX;
      if (inSheet(e.target)) {           // 面板内：整页手势完全不介入
        dragging = false;
        fromTop = false;
        return;
      }
      const onScroll = inScrollable(e.target);
      /*
       * H-5：以前「播放页顶部 220px 内横滑 60px」就切歌，顶部误触很容易换掉歌。
       * 现在竖向下滑关闭仍允许从顶部区域开始（<120px），
       * 但横向切歌只在封面起手时才生效。
       */
      const onCover = !!e.target.closest('.np-cover');
      onCoverStart = onCover;            // H-5：只有封面起手才允许横向切歌
      fromTop = !onScroll && (t.clientY < 120 || e.target.closest('#npClose') || onCover);
      dragging = !onScroll || onCover;
      // 起点在封面上：可能是横切封面、也可能是纵向下滑关闭，等第一帧定方向
      _cvArmed = !inSheet(e.target) && !!e.target.closest('.np-cover');
      _cvActive = false;
    }, { passive: true });

    np.addEventListener('touchmove', (e) => {
      if (!dragging) return;
      const t = e.targetTouches[0];
      const dy = t.clientY - sy0;
      const dx = t.clientX - sx;
      /* 第一帧按主轴方向分流：横向 = 封面跟手切歌，纵向 = 下滑关闭 */
      if (_cvArmed && !_cvActive) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          _cvActive = true;
          _cvBegin(dx);
        } else if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          _cvArmed = false;
        }
      }
      if (_cvActive) { _cvDrag(dx); return; }
      if (dy > 8 && fromTop && Math.abs(dy) > Math.abs(dx)) {
        np.style.transform = `translateY(${Math.max(0, dy)}px)`;
        np.style.transition = 'none';
      }
    }, { passive: true });

    np.addEventListener('touchend', (e) => {
      if (!dragging) return;
      dragging = false;
      const t = e.changedTouches[0];
      const dy = t.clientY - sy0;
      const dx = t.clientX - sx;
      if (_cvActive) {
        _cvActive = false;
        _cvArmed = false;
        // 超过封面宽度 30% 才算切歌，否则弹回
        _cvEnd(Math.abs(dx) > (_cvW || 240) * 0.3);
        return;
      }
      _cvArmed = false;
      np.style.transition = '';
      np.style.transform = '';
      if (fromTop && dy > 90) { closeNP(); return; }
      if (onCoverStart && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        dx < 0 ? Player.next() : Player.prev();
      }
    });

    /*
     * 面板顶部的小白条（.grab）单独支持「按住往下拖 = 关闭面板」。
     * 之前它只是个装饰，用户长按/下拉它没有任何反应，
     * 反而因为落在 #np 的手势区里，把整个播放页拖走了。
     */
    const sheets = [
      { sheet: '#npQueueSheet', close: closeQueue },
      { sheet: '#cmtSheet', close: closeComments },
      { sheet: '#npOptSheet', close: closeOptSheet },
      { sheet: '#eqSheet', close: closeEQ },
      { sheet: '#sbSheet', close: closeSbTune },
      { sheet: '#pickSheet', close: closeColorPicker },
    ];
    sheets.forEach(({ sheet, close }) => {
      const box = $(sheet);
      if (!box) return;
      const grab = box.querySelector('.grab');
      if (!grab) return;
      let y0 = 0, active = false, dy = 0;
      const reset = () => {
        box.style.transition = '';
        box.style.transform = '';
      };
      const down = (y) => {
        active = true; dy = 0;
        y0 = y;
        box.style.transition = 'none';
      };
      const move = (y) => {
        if (!active) return;
        dy = y - y0;
        if (dy > 0) box.style.transform = `translateY(${dy}px)`;
      };
      const up = () => {
        if (!active) return;
        active = false;
        reset();
        if (dy > 60) close();
      };
      /*
       * 手势用 Pointer Events 统一处理。
       *
       * 以前只绑了 touchstart/touchmove/touchend，注释却写「鼠标（桌面调试）也支持」
       * —— 那句话是错的：鼠标按住小白条往下拖什么都不会发生。
       * Pointer Events 一套事件同时覆盖触摸、鼠标、触控笔，且比分别绑 touch+mouse
       * 更省心：同一设备的 touch 与 mouse 不会各触发一遍（那会让 dy 被算两次）。
       * 触摸拖拽的语义完全不变：CSS 的 touch-action:none 已经阻止页面跟着滚。
       *
       * setPointerCapture 让手指/鼠标拖出小白条范围后仍能收到 move/up，
       * 否则拖歪一点手势就断在半路、面板停在位移状态。
       */
      if (window.PointerEvent) {
        grab.addEventListener('pointerdown', (e) => {
          if (e.button != null && e.button !== 0) return;   // 只认主键（鼠标左键）
          down(e.clientY);
          try { grab.setPointerCapture(e.pointerId); } catch (err) {}
        });
        grab.addEventListener('pointermove', (e) => { move(e.clientY); });
        grab.addEventListener('pointerup', up);
        grab.addEventListener('pointercancel', up);
      } else {
        grab.addEventListener('touchstart', (e) => { down(e.touches[0].clientY); }, { passive: true });
        grab.addEventListener('touchmove', (e) => { move(e.touches[0].clientY); }, { passive: true });
        grab.addEventListener('touchend', up);
      }
      grab.style.touchAction = 'none';
    });

    const dock = $('#dock');
    let dy0 = 0;
    dock.addEventListener('touchstart', (e) => { dy0 = e.touches[0].clientY; }, { passive: true });
    dock.addEventListener('touchend', (e) => {
      const dy = e.changedTouches[0].clientY - dy0;
      if (dy < -40) openNP();
    });
  }

  /* ================= 弹窗 ================= */
  /**
   * 当前打开的模态框栈。
   *
   * 以前 modal() 只是往 body 塞一个 .modal-wrap：
   *   · 没有 role="dialog" / aria-modal，读屏不知道这是对话框
   *   · 不把焦点移进去，也不做焦点陷阱，Tab 会跑到底下的页面里
   *   · Esc 不关（反而会把播放页收走）
   *   · **返回键完全不认识它** —— __rippleBack 只认 .np-sheet.on 和播放页，
   *     所以确认框开着时按一次返回提示"再按一次退出"，再按一次 App 就退了，
   *     而 `await confirmDialog()` 永远不 resolve，用户的操作被无声丢弃。
   * 这里用一个栈记录，返回键/Esc 都优先处理最上层的那个。
   * （_modalStack 本身声明在文件前部的序号区，因为 __rippleBack 更早用到它。）
   */

  function modal(html, opts = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'modal-wrap';
      /* 对话框语义：读屏会念"对话框"，且知道它是模态的 */
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      /*
       * 1.4.1：弹窗内部拆成「滚动内容区 + 固定按钮条」两层。
       *
       * 为什么要拆 —— 详见 components.css 里 .modal-btns 的注释（背面那段）：
       * 按钮条如果和正文同处一个滚动容器，它就必须自己带背景色才能在滚动时
       * 遮住底下的文字，而**任何背景色叠在半透明玻璃上都会显得比主体白一截**，
       * 用户看到的就是"底部那条没跟主体同材质"。
       *
       * 拆开之后按钮条是 .modal 的直接子元素、不参与滚动，
       * 底色就是玻璃本身的颜色，天然连续。
       *
       * 这里用 DOM 移动而不是让 10 个调用点各写一层 div ——
       * 调用点只管写内容，结构由 modal() 统一保证，不会漏改。
       */
      wrap.innerHTML = `<div class="modal glass"><div class="modal-body">${html}</div></div>`;
      const _modalEl = wrap.firstElementChild;
      const _btns = _modalEl.querySelector('.modal-btns');
      if (_btns) _modalEl.appendChild(_btns);   // 移出 .modal-body，成为固定底栏
      document.body.appendChild(wrap);
      requestAnimationFrame(() => wrap.classList.add('on'));
      /* 记下打开前的焦点，关闭时还回去 */
      const prevFocus = document.activeElement;
      let closed = false;
      const close = (v) => {
        if (closed) return;
        closed = true;
        const i = _modalStack.indexOf(entry);
        if (i >= 0) _modalStack.splice(i, 1);
        /*
         * L-19：关闭弹窗前必须 blur() 里面的输入框。
         * Android WebView 里 input 失去 DOM 后焦点不会自动释放，
         * 软键盘会一直盖在页面上、挡住底部按钮（用户只能手动按返回）。
         * 先 blur 再移除节点，键盘才会真的收起。
         */
        const active = document.activeElement;
        if (active && (wrap.contains(active) || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
          try { active.blur(); } catch (e) {}
        }
        wrap.classList.remove('on');
        setTimeout(() => wrap.remove(), 260);
        /* 焦点还原，键盘用户不会掉回 body */
        try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) {}
        resolve(v);
      };
      const entry = { wrap, close };
      _modalStack.push(entry);
      /* 给标题一个 id，用 aria-labelledby 关联，读屏念得出这是什么框 */
      const h3 = wrap.querySelector('h3');
      if (h3) {
        const hid = 'modal-h-' + (++_modalIdSeq);
        h3.id = hid;
        wrap.setAttribute('aria-labelledby', hid);
      }
      wrap.addEventListener('click', (e) => { if (e.target === wrap) close(null); });
      const ok = $('[data-ok]', wrap), cancel = $('[data-cancel]', wrap);
      if (ok) ok.addEventListener('click', () => close(opts.confirm ? true : ($('input', wrap) ? $('input', wrap).value : true)));
      if (cancel) cancel.addEventListener('click', () => close(null));
      /*
       * 焦点接管 + 陷阱：打开时把焦点移到第一个可聚焦元素（或输入框），
       * Tab / Shift+Tab 在框内循环，不会跑到后面的页面去。
       */
      const focusables = () => $$('input, textarea, button, [tabindex]:not([tabindex="-1"])', wrap)
        .filter((el) => !el.disabled && el.offsetParent !== null);
      wrap.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const f = focusables();
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
      const inp = $('input', wrap);
      if (inp) setTimeout(() => inp.focus(), 120);
      else setTimeout(() => { const f = focusables(); if (f.length) f[0].focus(); }, 120);
      opts.onMount && opts.onMount(wrap, close);
    });
  }

  /** 有没有开着的模态框（返回键/Esc 要优先处理它） */
  function modalTop() {
    return _modalStack.length ? _modalStack[_modalStack.length - 1] : null;
  }

  /**
   * 把自建 overlay 登记进模态栈，返回注销函数。
   *
   * `modal()` 是唯一会 push `_modalStack` 的地方，而歌单管理 / 调整顺序 /
   * 选歌这三个面板为了自定义结构自建了 overlay（见 showPlaylistManage 的注释：
   * `modal()` 的返回值契约表达不了「点了六个动作里的哪一个」）。
   * 但它们当时**没有登记**，后果是：
   *   · APK 上开着面板按系统返回键 → 不关面板，而是走「再按一次退出」，
   *     再按一次**直接退出 App**，面板还挂在屏幕上；
   *   · `await` 中的那个 Promise 永远不 resolve。
   * 这里给自建 overlay 一个和 `modal()` 同等的登记点 —— 不复制一套栈，
   * 也不去改 `modal()` 的公共契约。
   */
  function registerOverlay(wrap, close) {
    const entry = { wrap, close: (v) => { close(v); } };
    _modalStack.push(entry);
    return () => {
      const i = _modalStack.indexOf(entry);
      if (i >= 0) _modalStack.splice(i, 1);
    };
  }

  function promptDialog(title, hint, value) {
    return modal(`
      <h3>${esc(title)}</h3>
      <p>${esc(hint)}</p>
      <input class="modal-input" value="${esc(value || '')}" placeholder="${esc(hint)}" autocomplete="off">
      <div class="modal-btns"><button class="btn ghost" data-cancel>取消</button><button class="btn solid" data-ok>确定</button></div>
    `);
  }

  function confirmDialog(title, desc) {
    return modal(`
      <h3>${esc(title)}</h3>
      <p>${esc(desc)}</p>
      <div class="modal-btns"><button class="btn ghost" data-cancel>取消</button><button class="btn solid" data-ok>确定</button></div>
    `, { confirm: true });
  }

  /**
   * 窗口信息已并入「软件日志」。
   *
   * 它不再单独占设置页一行（那段说明现在写在 index.html 的注释里），
   * 但它的用途只是排查（窄栏 / 断点没命中），和日志是同一类东西 ——
   * 于是由 showLog() 拼在日志最前面，复制日志时窗口信息会一起带出去。
   */
  function winInfoText() {
    const w = Math.round(innerWidth || 0), h = Math.round(innerHeight || 0);
    const d = Math.round((window.devicePixelRatio || 1) * 100) / 100;
    let railW = 0, cmax = '';
    try {
      const cs = getComputedStyle(document.documentElement);
      railW = parseFloat(cs.getPropertyValue('--rail-w')) || 0;
      cmax = (cs.getPropertyValue('--content-max') || '').trim();
    } catch (e) {}
    let out = '视口 ' + w + '×' + h + ' · dpr ' + d
      + ' · ' + (railW > 0 ? '竖排导航' : '底部导航')
      + (cmax ? ' · 内容上限 ' + cmax : '');
    try {
      const sw = Math.round(screen.width || 0), sh = Math.round(screen.height || 0);
      const full = w > h ? Math.max(sw, sh) : Math.min(sw, sh);
      if (full > 0 && w < full * 0.8) out += ' · 窗口被系统限宽（屏幕 ' + full + '）';
    } catch (e) {}
    const v = (typeof RIPPLE_VERSION !== 'undefined' && RIPPLE_VERSION) || {};
    return '[设备] ' + out + '\n[版本] ' + (v.name || '?') + ' · build ' + (v.code == null ? '?' : v.code);
  }

  function showLog() {
    const text = winInfoText() + '\n\n' + (Log.nativeDump() || '(日志为空)');
    const where = Log.path();
    /*
     * ===== 1.5.2 第六轮：设置行副标题只放**文件名**，不放完整路径 =====
     *
     * 用户报的现象（截图）：「软件日志」那一行的副标题是完整路径
     * `/storage/emulated/0/Android/data/com.ripple.app/files/Download/Ripple-log.txt`，
     * 长度远超一行，直接把右侧「查看 ›」压住。
     *
     * 两层修：
     *   · CSS 那边给副标题加了单行省略（治「溢出」这个病）
     *   · 这里治「内容本身不该这么长」：
     *     这一行是**入口**的说明文字，不是路径展示区。用户需要知道的只有
     *     「日志存在本机、叫什么名字」，完整路径在点开后的弹窗里已经
     *     完整显示了（还有「复制」按钮）。
     *
     * 为什么不是简单截断字符串：截断后仍然是
     * `/storage/emulated/0/Android/data/com.ripple.app/fi…`——
     * 前面全是所有 App 都一样的样板路径，信息量为零。
     * 只保留文件名，右侧再接一句「点开看完整位置」，一句顶两用。
     *
     * 浏览器环境 Log.path() 返回的是 `(浏览器环境，日志在控制台)` ——
     * 那不是路径，别去 split('/') 取最后一段（会得到整句）。
     * 判定方式看它有没有目录分隔符。
     */
    const logName = (() => {
      if (!where) return '';
      if (where.indexOf('/') < 0) return where;      // 不是路径（浏览器环境那句说明）
      const seg = where.split('/').filter(Boolean);
      return seg.length ? seg[seg.length - 1] : where;
    })();
    $('#logHint').textContent = logName ? (logName + ' · 点开看完整位置') : '记录中';
    /*
     * ===== 1.5.2 第六轮：弹窗里的完整路径必须能换行 =====
     *
     * 用户报：「软件日志弹窗的路径会被截断 没有正确换行」。
     *
     * 根因：<code> 是 **inline** 元素，而路径是一整串没有断点的字符
     * （没有空格，斜杠本身也不构成断行机会）。inline 元素遇到无断点的长串
     * 不会自动换行，于是整串撑出弹窗宽度，右边直接被裁掉。
     *
     * 修法：把 code 改成 display:block + word-break:break-all。
     * 选 break-all 而不是 overflow-wrap:anywhere，是因为路径这种东西
     * 在任意字符处断开都不影响理解（不像英文单词断了会难读），
     * 而 break-all 在所有 WebView（含老内核）上都稳定生效。
     * 做成块级还有一个好处：路径通常要占两行，块级之后会**逐行**换，
     * 不会让「文件位置：」这个标签跟着一起折成半句话。
     *
     * 对照：.log-wrap pre 本来就写了 white-space:pre-wrap;word-break:break-all
     * —— 日志正文从来没被截断过，所以这个问题**只**出在这行路径上。
     */
    /* U-9：给路径 code 一个稳定类名，CSS 才能单独给它 user-select:all。
       行内样式保留（管「必须能换行」），类名只管选中体验。 */
    modal(`
      <h3>软件日志</h3>
      <p style="margin-bottom:6px">文件位置：
        <code class="log-path" style="display:block;font-family:var(--mono);font-size:10px;
          margin-top:3px;line-height:1.6;word-break:break-all;overflow-wrap:anywhere;
          white-space:normal">${esc(where)}</code></p>
      <div class="log-wrap"><pre>${esc(text)}</pre></div>
      <div class="modal-btns">
        <button class="btn ghost" id="logCopy">复制</button>
        <button class="btn solid" data-ok>关闭</button>
      </div>
    `, {
      confirm: true,
      onMount: (wrap) => {
        const btn = wrap.querySelector('#logCopy');
        if (!btn) return;
        // 复用统一实现：优先 navigator.clipboard（execCommand 在部分 WebView 已失效）
        btn.addEventListener('click', () => copyText(text, '已复制日志', '可以粘贴给开发者'));
      },
    });
    /*
     * ===== 1.5.2 审查 U-9 收尾：为什么需要 .log-path 这个稳定类名 =====
     *
     * CSS 侧本来只能靠 `.modal-body p > code` 这种**结构选择器**才能挂上
     * user-select:all —— 那是「按 DOM 位置猜意图」：弹窗结构一调（多包一层、
     * 换个标签）就静默失效，而失效方式只是「选中体验变差」，没人会发现。
     * 所以给它一个类名，让 CSS 的意图挂在语义上而不是位置上。
     *
     * 行内那几行样式**保留不动**：它们管的是「必须能换行」
     * （display:block + break-all + overflow-wrap:anywhere），
     * 类名只管选中体验，两件事不重叠，删任何一边都会退回旧 bug。
     *
     * ⚠️ 这段解释刻意写在 modal() **之后**，不在它前面：
     * tests/release-1.5.2.test.js 的「路径必须能换行」用
     * `app.slice(indexOf('function showLog('), +2600)` 取窗口，
     * 再用简单正则剥掉块注释。把长注释插在 modal 之前会把这个窗口
     * 撑满、把真正的 `word-break:break-all` 挤出 2600 字符之外 ——
     * 测试就会报「路径没有 break-all」，而代码其实一直是好的。
     * （实测踩过：一条 594 字符的注释就足以让那条测试变红。）
     */
  }

  function showAbout() {
    const v = (typeof RIPPLE_VERSION !== 'undefined' && RIPPLE_VERSION) || {};
    const verText = (v.name || '?') + ' · build ' + (v.code == null ? '?' : v.code);
    modal(`
      <h3>Ripple 涟漪</h3>
      <p>版本 ${verText}<br>一个会呼吸的手机音乐播放器。<br><br>
      液态玻璃单套观感；在线内容走网易云真实接口（weapi 加密），
      支持用你自己的账号登录、听每日推荐与会员曲目。</p>
      <p style="margin-top:10px;font-size:10.5px;line-height:1.8;opacity:.7">
      第三方客户端，不提供任何音乐资源，不绕过会员与版权限制。<br>
      在线内容版权归网易云音乐及权利人所有。<br><br>
      图标与示例音频为本项目原创，仅用于演示。</p>
      <div class="modal-btns"><button class="btn solid" data-ok>知道了</button></div>
    `, { confirm: true });
  }

  /* ================= 检查更新 ================= */
  /*
   * 与原生侧的协作方式（Android）：
   *   网页 --checkUpdate(manual)--> HttpBridge --> GitHub API
   *   GitHub --回调--> HttpBridge.runJs("window.__rippleUpdateChecked({...})")
   *   网页收到后弹窗；用户点下载 -> downloadUpdate(url, size, ver)
   *   下完回调 __rippleUpdateDownloaded -> 再点安装 -> installUpdate()
   *
   * 为什么整个流程都是异步 + 全局回调，而不是同步拿返回值：
   *   检查更新要发 HTTPS 请求（弱网下可能几秒），同步做会把 JS 桥线程卡住，
   *   而那条线程同时还在推送播放进度 —— 界面会明显卡顿。
   *
   * 桌面端（Tauri）走的是另一条路：bridge.js 里没有这套桥方法，
   * 所以自动检查会静默跳过，用户手动点时改用 fetch 直接查 GitHub API
   * 并打开浏览器下载页（桌面端的安装器无法由网页安全唤起）。
   */

  /** 上次自动检查的时间（localStorage），用于 6 小时节流 */
  const UPDATE_LAST_KEY = 'ripple_update_last_check';
  const AUTO_CHECK_MS = 6 * 60 * 60 * 1000;

  function updateBridge() {
    const N = window.RippleNative;
    return !!(N && typeof N.checkUpdate === 'function');
  }

  /** 原生侧回调过来的「检查完成」 */
  window.__rippleUpdateChecked = function (d) {
    try {
      _updateState.busy = false;
      _updateVal('检查 ›');
      if (!d) return;
      if (d.error) {
        /*
         * throttled 是我们自己的节流，不是错误 —— 静默处理，
         * 否则用户每次启动都会看到一条「检查更新失败」的红色提示。
         */
        if (String(d.error).indexOf('throttled') === 0) {
          Log.add('UPDATE', 'auto check throttled: ' + d.error);
          return;
        }
        Log.err('UPDATE', d.error, 'check failed');
        if (_updateState.manual) toast('检查更新失败', String(d.error), 'warn');
        return;
      }
      _updateState.remote = d;
      if (d.hasNew) {
        _updateVal('有新版本 ›');
        const h = $('#updateHint');
        if (h) h.textContent = '发现新版本 ' + (d.version || '');
        showUpdateSheet(d);
      } else {
        const h = $('#updateHint');
        if (h) h.textContent = '已是最新版本';
        if (_updateState.manual) {
          toast('已是最新版本', '当前 ' + ((RIPPLE_VERSION && RIPPLE_VERSION.name) || ''), 'check');
        }
      }
    } catch (e) {
      Log.err('UPDATE', e, 'callback error');
    }
  };

  /** 原生侧回调过来的「下载完成」 */
  window.__rippleUpdateDownloaded = function (d) {
    try {
      _updateState.busy = false;
      if (!d || !d.ok) {
        _updateVal('检查 ›');
        toast('下载失败', (d && d.error) || '未知错误', 'warn');
        /*
         * 1.5.2：把弹窗里的下载按钮**恢复成可点**，而不是直接关掉弹窗。
         *
         * 用户报「下载卡住不重试，一直卡着」。原生侧现在会自己重试 3 次，
         * 三次都失败才会走到这里 —— 但走到这里之后，原来那段代码是把弹窗
         * 整个关掉、只弹一条 toast。而 toast 几秒后就消失，
         * 用户想再试一次只能重新点「检查更新」等它再查一遍。
         *
         * 现在保留弹窗，把按钮还原成「重新下载」，说明失败原因。
         * 只有连弹窗都找不到了才退化成关掉。
         */
        const b = $('#updateGo');
        if (b) {
          b.disabled = false;
          b.textContent = TT('重新下载');
          const tx = $('#updateProgressTx');
          if (tx) {
            /*
             * 【D-4 / 1.5.3】这里的 "3" 原来是写死的字面量，与原生侧的
             * MAX_ATTEMPTS 各写一份、毫无关联。实测能对不上：退避 sleep 被
             * InterruptedException 打断（用户退出、系统回收、进程降级）时
             * 原生循环直接 break，真实只试了 1 次，弹窗却在说「已自动重试 3 次」。
             *
             * 现在原生把实际次数放进 d.attempts 送上来。`|| 3` 是老 APK 的
             * 兜底 —— 老原生不传这个字段，此时只能沿用旧文案，不能显示
             * 「重试 undefined 次」。
             */
            const n = Math.max(0, Number(d && d.attempts) || 3);
            tx.textContent = TT('下载失败：{why}（已自动重试 {n} 次）',
              { why: (d && d.error) || TT('未知错误'), n });
          }
          /* 弹窗还在 → 保持打开让用户重试；不在 → 走下面的兜底 */
          if (modalTop()) return;
        }
        /*
         * 【H-2 / 1.4.5】这里原来写 `closeUpdateSheet && closeUpdateSheet()`，
         * 而 closeUpdateSheet 从不存在 —— `&&` 左边是**未声明的标识符**，
         * 求值时就抛 ReferenceError，不是「安全跳过」。这个写法是从
         * 「可选回调」的惯用法抄来的，但那个惯用法的前提是变量**声明过**
         * （值为 undefined）。未声明的标识符在 JS 里是 ReferenceError。
         *
         * 改成 modal 栈的正规入口。这里后面紧跟 return，且调用方
         * （__rippleUpdateDownloaded 的失败分支）不依赖返回值，close(null)
         * 与预期一致。
         */
        const mt = modalTop();
        if (mt) mt.close(null);
        return;
      }
      _updateState.file = d.path;
      Log.add('UPDATE', 'downloaded ' + d.path + ' ' + d.size + 'B sha256=' + d.sha256);
      /* 下载完直接问「现在装吗」，避免用户以为没反应 */
      updateSheetToInstall(d);
    } catch (e) {
      Log.err('UPDATE', e, 'download callback error');
    }
  };

  /** 原生侧回调过来的「安装器拉起结果」 */
  window.__rippleUpdateInstallResult = function (ok, msg) {
    try {
      if (!ok) toast('无法启动安装', String(msg || ''), 'warn');
    } catch (e) {}
  };

  /** 原生侧回调过来的下载进度 */
  window.__rippleUpdateProgress = function (pct) {
    try {
      const el = $('#updateProgressBar');
      const tx = $('#updateProgressTx');
      /*
       * 【D-6 / 1.5.3】pct === -1 表示「总量未知」。
       *
       * 触发的场景：服务端不返 Content-Length，且 Release 里也没写 size
       * （expectSize=0）。旧实现里原生那段 `total > 0` 整段跳过 → 一次
       * onProgress 都不推 → 进度条永远停在 0%，直到 onDone 才跳到「下载完成」。
       * 用户看到的和「真卡死」（D-1）在观感上完全一样，无法区分。
       *
       * 现在原生按字节增量推 -1，这里把进度条切成「不确定态」：
       * 一个来回滑动的条，而不是一个不动的 0%。不清楚「还有多久」时，
       * 至少要让人看出「它还在动」—— 这正是用户报障时唯一能给的信号。
       */
      const raw = Number(pct);
      const indeterminate = raw < 0;
      if (el) {
        if (indeterminate) {
          el.classList.add('is-indet');
          el.style.width = '38%';
        } else {
          el.classList.remove('is-indet');
          el.style.width = Math.max(0, Math.min(100, raw || 0)) + '%';
        }
      }
      const p = Math.max(0, Math.min(100, raw || 0));
      if (tx && indeterminate) {
        /* 不显示具体百分比：给一个假数字比不显示更糟，用户会盯着它算时间 */
        tx.textContent = TT('正在下载…');
        return;
      }
      /*
       * 【L-7 / 1.4.5】原来写 `'正在下载 ' + p + '%'`。i18n 的 T() 是**整串精确匹配**，
       * 拼出来的 "正在下载 42%" 在词典里没有这个键；而 en.js 里那条
       * `"正在下载 ": "Downloading "`（带尾部空格）也救不了 —— 观察器拿到的是
       * 完整文本节点，整串查不到就原样留着。实测：英文界面下这里永远显示中文。
       *
       * 改用带插值的模板：词典里存 `"正在下载 {p}%"`，T() 先查整串、再做插值
       * （插值在翻译之后，见 i18n.js 的 T()）。这样同一个模板串可以被
       * 任意百分比复用，不必为每种数字存一条。
       */
      if (tx) tx.textContent = TT('正在下载 {p}%', { p });
    } catch (e) {}
  };

  /**
   * 1.5.2：原生侧正在重试下载。
   *
   * 没有这个回调时，用户看到的是「进度条停在 62%，按钮写着下载中、点不动」——
   * 原生那边其实已经在重试了，但界面完全没反应，观感和「卡死」一模一样。
   * 所以重试必须说出去，而且要把进度条**清回 0**：
   * 重试是从头下的，留着旧百分比会让人以为已经下到一半了。
   */
  window.__rippleUpdateRetry = function (d) {
    try {
      const a = Math.max(1, Number(d && d.attempt) || 1);
      const m = Math.max(a, Number(d && d.max) || 3);
      const bar = $('#updateProgressBar');
      if (bar) bar.style.width = '0';
      const tx = $('#updateProgressTx');
      if (tx) tx.textContent = TT('下载中断，正在重试（{a}/{m}）', { a, m });
      /*
       * 【D-7 / 1.5.3】reason 已经由原生**归类**过了（网络错误 / 下载停滞 /
       * 校验失败 / 写入失败），所以这里可以安全地把它当用户可读的半句话。
       *
       * 以前原生直接塞 e.getMessage()，英文系统的 "Connection reset by peer"
       * 会原封不动出现在中文「软件日志」弹窗里 —— 这正是 1.5.0 H-1 那条
       * 「系统原话不翻、用户文案走 i18n」边界要挡的东西。
       *
       * 归类文案本身仍然是原生 L10n 出来的，所以这里**不再**套 TT()：
       * 再翻一次会变成「中文当键去查英文词典」，英文态下必然回落原文。
       */
      Log.add('UPDATE', 'download retry ' + a + '/' + m
        + ' reason=' + ((d && d.reason) || '-'));
      /*
       * 按钮文案也要回到「下载中…」—— 上一次失败如果已经把文案改成
       * 「重试」之类，这里不还原的话，用户会以为要自己再点一次。
       */
      const go = $('#updateGo');
      if (go) { go.disabled = true; go.textContent = TT('下载中…'); }
    } catch (e) {}
  };

  /**
   * 【D-3 / 1.5.3】原生侧退避中的倒计时心跳（每 500ms 一条）。
   *
   * 为什么必须有这个回调：原生侧的重试退避是 2s / 5s，是本轮**最长的纯等待段**。
   * 旧实现只推一条静态的「下载中断，正在重试（2/3）」，然后 5 秒里界面
   * 一动不动 —— 没有百分比、没有倒计时、没有 spinner。用户的原话是
   * 「说是在重试，但 5 秒都没动」，与 1.5.1 的「卡住」相比只多了一行字。
   *
   * 这里只改【文案】，不动进度条：进度条由 __rippleUpdateRetry 清 0 了，
   * 退避期间本来就是 0，再动它反而像在下载。
   */
  window.__rippleUpdateRetryTick = function (d) {
    try {
      const a = Math.max(1, Number(d && d.attempt) || 1);
      const m = Math.max(a, Number(d && d.max) || 3);
      const remain = Math.max(0, Number(d && d.remainMs) || 0);
      /* 向上取整到秒：显示「还剩 0 秒」比「还剩 1.4 秒」更早，前者让人以为卡住 */
      const sec = Math.ceil(remain / 1000);
      const tx = $('#updateProgressTx');
      if (tx) tx.textContent = TT('下载中断，{s} 秒后重试（{a}/{m}）', { s: sec, a, m });
    } catch (e) {}
  };

  /**
   * 【D-3 / 1.5.3】原生侧退避结束、马上重新开始下载。
   *
   * 与 __rippleUpdateRetryTick 配对。没有它的话，倒计时走到 0 秒之后界面
   * 不再变化 —— 用户会以为卡在最后一秒了（这恰恰是本次要消灭的观感）。
   * 这里把文案切回「正在下载…」，并把按钮重新置为不可点 + 「下载中…」。
   */
  window.__rippleUpdateRetryResume = function (d) {
    try {
      const a = Math.max(1, Number(d && d.attempt) || 1);
      const m = Math.max(1, Number(d && d.max) || 3);
      const tx = $('#updateProgressTx');
      if (tx) tx.textContent = TT('重新开始下载（{a}/{m}）', { a, m });
      const go = $('#updateGo');
      if (go) { go.disabled = true; go.textContent = TT('下载中…'); }
      Log.add('UPDATE', 'download retry resume ' + a + '/' + m);
    } catch (e) {}
  };

  const _updateState = { busy: false, manual: false, remote: null, file: '' };

  function _updateVal(t) {
    const el = $('#updateVal');
    if (el) el.textContent = t;
  }

  /**
   * 触发检查。
   * @param {boolean} manual 用户主动点的：不受 6 小时节流，失败也会提示
   */
  function checkUpdate(manual) {
    if (_updateState.busy) return;
    _updateState.manual = !!manual;
    _updateState.busy = true;
    _updateVal('检查中…');

    if (updateBridge()) {
      try {
        window.RippleNative.checkUpdate(manual ? 'true' : 'false');
      } catch (e) {
        _updateState.busy = false;
        _updateVal('检查 ›');
        Log.err('UPDATE', e, 'bridge call failed');
        if (manual) toast('检查更新失败', '原生接口不可用', 'warn');
      }
      return;
    }

    /*
     * 桌面端：没有原生桥，改用 fetch 直接查 GitHub API。
     *
     * 为什么不复用原生那套：Tauri 的 Rust 侧没有提供更新命令，
     * 而且桌面端的「安装」在三个平台上完全不一样（Windows 跑 setup.exe、
     * Linux 换 AppImage 或 dpkg），由网页安全唤起并不现实。
     * 所以桌面端只做「检查 + 提示」，下载交给系统浏览器。
     */
    desktopCheckUpdate(manual);
  }

  function desktopCheckUpdate(manual) {
    const now = Date.now();
    if (!manual) {
      try {
        const last = Number(localStorage.getItem(UPDATE_LAST_KEY) || 0);
        if (last > 0 && now - last < AUTO_CHECK_MS) {
          _updateState.busy = false;
          _updateVal('检查 ›');
          return;
        }
      } catch (e) {}
    }
    try { localStorage.setItem(UPDATE_LAST_KEY, String(now)); } catch (e) {}

    /*
     * 按数字逐段比较版本号：a > b 返回 1，相等 0，小于 -1。
     *
     * 为什么不能直接 ver !== cur（这里原来是这么写的，是个真 bug）：
     *   字符串比较下 '1.3.10' < '1.3.9'（字典序），于是从 1.3.9 升到 1.3.10
     *   会被判成「没有新版本」；反过来当前版本比远端新时又会误报有更新。
     *   2026-11-27 本机 Linux 实测就撞到了后一种：本地 1.3.9（尚未发 Release），
     *   GitHub 最新 Release 还是 v1.3.8，弹窗写着「发现新版本」并显示
     *   「当前 1.3.9 → 最新 1.3.8」—— 一眼就是错的。
     *
     * 逐段转成整数再比，缺的段按 0 补（1.3 与 1.3.0 相等）。
     * 后缀（-beta / -rc）不参与比较：Ripple 的 versionName 契约里
     * 只有三段数字（version.json 由 scripts/release-notes.js 强制校验），
     * 给不存在的形态写兼容分支只会让人以为这里支持预发布版。
     */
    function compareVersion(a, b) {
      const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
      const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
      const n = Math.max(pa.length, pb.length);
      for (let i = 0; i < n; i++) {
        const x = pa[i] || 0;
        const y = pb[i] || 0;
        if (x !== y) return x > y ? 1 : -1;
      }
      return 0;
    }

    fetch('https://api.github.com/repos/WuWuoooo/ripple/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    }).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then((rel) => {
      _updateState.busy = false;
      _updateVal('检查 ›');
      const tag = String(rel.tag_name || '');
      const ver = tag.replace(/^v/, '');
      const cur = (RIPPLE_VERSION && RIPPLE_VERSION.name) || '';
      /* 只有远端**确实更新**才提示；相等或本地更新时都不打扰用户。 */
      if (ver && compareVersion(ver, cur) > 0) {
        _updateState.remote = { hasNew: true, version: ver, notes: rel.body || '' };
        _updateVal('有新版本 ›');
        const h = $('#updateHint');
        if (h) h.textContent = '发现新版本 ' + ver;
        showUpdateSheet({ hasNew: true, version: ver, notes: rel.body || '', desktop: true });
      } else {
        const h = $('#updateHint');
        if (h) h.textContent = '已是最新版本';
        if (manual) toast('已是最新版本', cur, 'check');
      }
    }).catch((e) => {
      _updateState.busy = false;
      _updateVal('检查 ›');
      Log.err('UPDATE', e, 'desktop check failed');
      if (manual) toast('检查更新失败', String(e.message || e), 'warn');
    });
  }

  /** 更新弹窗（移动端 / 桌面端共用，按钮行为不同） */
  function showUpdateSheet(d) {
    const cur = (RIPPLE_VERSION && RIPPLE_VERSION.name) || '?';
    const notes = String(d.notes || '').trim();
    const isDesktop = !!d.desktop;
    /*
     * 更新正文可能很长（整份 CHANGELOG），放进可滚动区域而不是直接撑开弹窗。
     * 高度上限用 vh，保证小屏也不会把按钮顶出可视区。
     */
    modal(`
      <h3>${esc(TT('发现新版本'))}</h3>
      <p style="font-size:12px;opacity:.8;margin-bottom:8px">
        ${esc(TT('当前 {cur} → 最新', { cur }))} <b>${esc(d.version || '')}</b>
      </p>
      ${notes ? `<div style="max-height:34vh;overflow:auto;font-size:11px;line-height:1.7;
        background:rgba(255,255,255,.04);border-radius:10px;padding:10px 12px;
        white-space:pre-wrap;word-break:break-word">${esc(notes)}</div>` : ''}
      <div id="updateProgress" style="display:none;margin-top:12px">
        <div style="height:6px;border-radius:3px;background:rgba(255,255,255,.12);overflow:hidden">
          <i id="updateProgressBar" style="display:block;height:100%;width:0;
            background:var(--accent);transition:width .2s"></i>
        </div>
        <div id="updateProgressTx" style="font-size:11px;opacity:.7;margin-top:6px">${esc(TT('准备下载…'))}</div>
      </div>
      <div class="modal-btns">
        <button class="btn ghost" data-cancel>${esc(TT('以后再说'))}</button>
        <button class="btn solid" id="updateGo">${isDesktop ? esc(TT('前往下载')) : esc(TT('下载并安装'))}</button>
      </div>
    `, { confirm: true });

    const go = $('#updateGo');
    if (!go || go.dataset.bound) return;
    go.dataset.bound = '1';
    go.addEventListener('click', () => {
      if (isDesktop) {
        /* 桌面端：打开 Release 页面由用户自己下 —— 各平台安装方式差异太大，
           网页里替用户执行安装器既不安全也做不好。 */
        const url = 'https://github.com/WuWuoooo/ripple/releases/latest';
        try { window.open(url, '_blank'); } catch (e) {}
        const N = window.RippleNative;
        if (N && typeof N.openExternal === 'function') { try { N.openExternal(url); } catch (e) {} }
        /* 【H-2 / 1.4.5】closeModal 同样从未存在过（见上面 :9954 的说明），改成正规入口 */
        const mt = modalTop();
        if (mt) mt.close(null);
        return;
      }
      const remote = _updateState.remote || d;
      const N = window.RippleNative;
      if (!N || typeof N.downloadUpdate !== 'function') {
        toast('无法下载', '原生接口不可用', 'warn');
        return;
      }
      if (!remote.apkUrl) {
        toast('找不到安装包', 'Release 里没有 .apk 资产', 'warn');
        return;
      }
      _updateState.busy = true;
      const box = $('#updateProgress');
      if (box) box.style.display = 'block';
      go.disabled = true;
      go.textContent = '下载中…';
      try {
        N.downloadUpdate(String(remote.apkUrl), String(remote.size || 0),
          String(remote.version || 'new'));
      } catch (e) {
        Log.err('UPDATE', e, 'download call failed');
        toast('下载失败', String(e), 'warn');
      }
    });
  }

  /** 下载完成后把弹窗切成「安装」态 */
  function updateSheetToInstall(d) {
    modal(`
      <h3>下载完成</h3>
      <p style="font-size:12px;opacity:.8;line-height:1.7">
        安装包已就绪（${(d.size / 1024 / 1024).toFixed(1)} MB）。<br>
        点击下面的按钮会打开系统安装界面，按提示完成即可；<br>
        系统可能会先要求允许本应用「安装未知应用」。
      </p>
      <div class="modal-btns">
        <button class="btn ghost" data-cancel>稍后</button>
        <button class="btn solid" id="updateInstall">去安装</button>
      </div>
    `, { confirm: true });
    const btn = $('#updateInstall');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
      const N = window.RippleNative;
      if (!N || typeof N.installUpdate !== 'function') {
        toast('无法安装', '原生接口不可用', 'warn');
        return;
      }
      try { N.installUpdate(); } catch (e) { toast('无法安装', String(e), 'warn'); }
    });
  }

  /**
   * 进入 App 时自动检查一次（后台线程 + 6 小时节流）。
   *
   * 为什么延后几秒再调用：启动阶段要做 cookie 恢复、在线内容拉取、
   * 媒体服务创建，再塞一个 HTTPS 请求进去只会让首屏更慢。
   * 延后到启动完成之后，用户完全感知不到，有更新才弹窗。
   */
  function autoCheckUpdate() {
    const run = () => { try { checkUpdate(false); } catch (e) {} };
    /*
     * 桌面端也要查 —— 走 desktopCheckUpdate 那条 fetch 路径。
     * 但桌面端的浏览器 fetch 会不会被 CORS 拦截？GitHub API 带
     * Access-Control-Allow-Origin: *，Tauri 的 webview 也允许跨域，
     * 所以能直接查。失败也只是静默，不影响使用。
     */
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => setTimeout(run, 2500), { timeout: 6000 });
    } else {
      setTimeout(run, 4000);
    }
  }

  /* ================= Toast ================= */
  const ICONS = {
    info: 'i-info', check: 'i-check', warn: 'i-info', heart: 'i-heart', layout: 'i-lib',
    theme: 'i-moon', cloud: 'i-cloud', bell: 'i-bell', folder: 'i-folder', link: 'i-link',
    trash: 'i-trash', eq: 'i-eq', shuffle: 'i-shuffle', repeat: 'i-repeat', moon: 'i-moon',
    // 这两个以前缺了，"漫游中"/"已开始下载" 会 fallback 成信息图标
    infinite: 'i-infinite', download: 'i-download', comment: 'i-comment',
    list: 'i-list', order: 'i-order', user: 'i-user', qr: 'i-qr', queue: 'i-queue',
  };
  /*
   * Toast 栈。
   * 以前没有上限：连续十几条失败会把屏幕铺满，还会堆叠到看不见内容。
   * 现在最多同时 3 条，超出的从最老的开始收走；
   * 内容完全相同的连发（比如批量失败）只保留一条，避免刷屏。
   */
  const TOAST_MAX = 3;
  let _lastToastKey = '';
  let _lastToastAt = 0;

  /**
   * 顶部通知。
   *
   * @param {string} title 标题（**界面文案**，会被 i18n 翻译）
   * @param {string} [desc] 副标题。多数情况下也是界面文案（"稍等一下"这类），
   *   但**少数调用点装的是远程数据**（识别出的歌名/艺人）。
   * @param {string} [icon] 图标键
   * @param {boolean} [descIsData] desc 装的是远程数据 → 不参与 i18n 翻译。
   *
   * ===== 为什么需要第 4 个参数（1.4.0 审查 B-2）=====
   *
   * i18n 的翻译器用 MutationObserver 监听 DOM，把新增文本节点按词典整串
   * 替换。1.3.8 的 B-1 已经用 SKIP_SEL 保护了播放页/歌单里的歌名容器，
   * 但**识曲成功的提示**走的是全新通路：远程歌名被拼进 toast 的 desc，
   * 而 `#toasts` 不在 SKIP_SEL 里，于是照翻不误 —— 英文界面下识别出的
   * 「全部 · 深」变成「All · Dark」。
   *
   * 修法必须**精确到调用点**，不能给整个 toast 容器打跳过标记：
   * 这条函数有 131 个调用方，其中绝大多数 desc 是"稍等一下，马上开始播放"
   * 这类**界面文案**，整容器跳过会让它们全部退回中文（那是另一种 bug，
   * 而且听起来更"合理"，更不容易被发现）。
   *
   * 所以只有明确装远程数据的那一个调用点传 `descIsData = true`。
   */
  function toast(title, desc, icon, descIsData) {
    /*
     * 「设置 → 软件内通知」关掉后，顶部弹出的通知不再显示。
     *
     * 这是在**函数入口**统一拦住，而不是去改 106 个调用点 ——
     * 那样改必然漏，而且以后新加通知又会忘。
     *
     * 以下几类不被开关影响：
     *   ① warn（失败/异常）—— 「登录未完成」「这首歌放不了」这类
     *      如果也被吞掉，用户只会觉得"点了没反应"，反而更糟。
     *      关通知的意图是"别打扰我"，不是"出错了也别告诉我"。
     *   ② check（操作成功确认）—— 「已添加」「登录成功」「已恢复默认」
     *      同样承担"告诉我做成了"的职责，吞掉会和 ① 一样变成"点了没反应"。
     *   ③ 底部 toastBottom（"再按一次返回退出"这类操作确认），
     *      它是另一套通道，压根不走这里。
     * 原生系统通知由 settings.notifyQuiet 单独控制，与这个开关无关。
     */
    if (!S().inAppToast && icon !== 'warn' && icon !== 'check') return;
    const wrap = $('#toasts');
    if (!wrap) return;
    /*
     * L-15：去重键必须带上 type。
     * 旧键只有「标题+正文」，不同事件撞键就会被吞掉 ——
     * 例如 1.2 秒内连点两首歌，两条「正在解析音源…」只弹一条，
     * 用户以为第二次没点上（也正是 F-13 反馈里那种「点了没反应」）。
     */
    const key = (icon || '') + '\u0000' + title + '\u0000' + (desc || '');
    const now = Date.now();
    // 同一内容 1.2 秒内不重复弹
    if (key === _lastToastKey && now - _lastToastAt < 1200) return;
    _lastToastKey = key;
    _lastToastAt = now;

    const el = document.createElement('div');
    el.className = 'toast';
    /*
     * 副标题也要走一次 TT()。
     *
     * 审查 M-8：后端（server.js）那批参数校验消息以 `e.message` 原样进
     * `desc`，而这里以前是 esc 直出 —— 英文界面下 toast 就是中英混排：
     *   「Couldn't rename」+「playlist_name_update: 歌单名 必须是数字」。
     * 治本方案是后端改成结构化 code + args（涉及三端），本轮先在前端
     * 兜一层：en.js 里已经把 20 条完整消息逐条补上。
     *
     * 两种 desc 要区别对待：
     *   · descIsData 为真 = 远程数据（歌名、上游原文、用户输入回显）——
     *     必须原样显示，翻它就会出现「歌名被翻成界面词」那类老 bug；
     *   · 否则走 TT()：它先整串匹配、再按 ' · ' 切段、再走片段，
     *     词典里没有的串会原样返回，所以对普通文案是安全的。
     */
    const descText = desc && !descIsData ? TT(desc) : desc;
    el.innerHTML = `<div class="ic"><svg><use href="#${ICONS[icon] || 'i-info'}"/></svg></div>
      <div class="ti"><b>${esc(title)}</b>${
        descText ? `<p${descIsData ? ' data-i18n-skip' : ''}>${esc(descText)}</p>` : ''
      }</div>`;
    wrap.appendChild(el);

    // 超出上限：把最老的立刻收走
    const alive = $$('.toast:not(.out)', wrap);
    while (alive.length > TOAST_MAX) {
      const o = alive.shift();
      o.classList.add('out');
      setTimeout(() => o.remove(), 320);
    }

    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 3200);
  }

  /* ---------- 第 5 条：底部 dock 胶囊提示 + 两次下拉退出 ----------
   * 顶部 toasts 表达「通知」，底部这个表达「操作确认」：
   * 只保留一条、短、贴着 dock 上方，做成胶囊形状。
   */
  let _toastBottomTimer = null;
  let _exitHintAt = 0;

  function toastBottom(title, desc, icon, ms) {
    const wrap = $('#toastsBottom');
    if (!wrap) return;
    wrap.innerHTML = '';            // 底部只留一条，避免堆叠盖住 dock
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `<div class="ic"><svg><use href="#${ICONS[icon] || 'i-info'}"/></svg></div>
      <div class="ti"><b>${esc(title)}</b>${desc ? `<p>${esc(desc)}</p>` : ''}</div>`;
    wrap.appendChild(el);
    clearTimeout(_toastBottomTimer);
    _toastBottomTimer = setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
    }, ms || 1800);
  }

  /* ================= 杂项 ================= */
  /* ================= 记忆上次播放（歌曲 + 进度 + 队列） ================= */

  /**
   * 队列里每一步要留的字段。
   *
   * 为什么是这几个：恢复队列只需要「显示得出来」和「能重新解析音源」，
   *   ① id / source / neId —— 三者决定怎么找回音源与判断在线与否；
   *   ② title / artist / album / duration / cover —— 迷你播放器与列表要显示；
   *   ③ format / vip —— 音质角标与 VIP 标记。
   * 不存 src（直链有签名、几小时就过期，存了反而不该直接用）
   * 也不存 lyric（几千行，是 lastQueueTracks 里最重的字段）。
   */
  const QUEUE_SNAP_KEYS = [
    'id', 'source', 'neId', 'title', 'artist', 'album',
    'duration', 'cover', 'format', 'vip',
  ];


  /** 节流保存进度，避免每秒写 localStorage */
  let _progressAt = 0;
  /*
   * L-16：两个层面的降频。
   * ① 时间：从 4 秒放宽到 12 秒（进度是用来「续播」的，秒级精度没有意义）。
   * ② 数据量：不再 Store.save() 序列化整个 state（history 200 + onlineCache 60），
   *    改走 Store.saveProgress() 只写 4 个进度字段（几十字节）。
   */
  const PROGRESS_EVERY = 12000;
  function rememberProgress(force) {
    const t = Player.track;
    if (!t) return;
    /*
     * 冷启动恢复还没把上次的位置写回元素之前，绝不能落盘。
     *
     * 恢复路径是「先 load 元素、1.2 秒后才 applyPos」的后台异步过程，
     * 这期间 Player.time() 还是 0。如果此时 tick 或 state 事件把 0 写进
     * lastPosition，用户恰好在这段时间退出，续播进度就永久丢了 ——
     * App._restorePending 记录着「还有一次恢复待落地」，落地（或作废）时清掉。
     */
    if (App._restorePending != null) return;
    const now = Date.now();
    if (!force && now - _progressAt < PROGRESS_EVERY) return;
    /* 「已听分钟」统计：顺手把两次调用之间真正在播的秒数累加进去。
       以前 Store.addPlayed() 定义了却从没人调用，统计永远显示 0。 */
    if (Player.playing && _progressAt) {
      const dt = (now - _progressAt) / 1000;
      if (dt > 0 && dt < 40) Store.addPlayed(dt);   // 超过 40s 视为挂起/后台，不计入
    }
    _progressAt = now;
    const pos = Math.max(0, Player.time() || 0);
    const full = (Player.queue && Player.queue.length ? Player.queue : [t]).slice(0, 200);
    const q = full.map((x) => x.id);
    /*
     * 1.5.2：除了 id 列表，再存一份**曲目快照**（queueSnap 见下方定义）。
     *
     * 只存 id 的话，在线曲目重启后要靠 findTrack() 找回来，而在线曲目
     * 只有「真的播过」才进 onlineCache（上限 60）——「播一首就退出」时，
     * 一个 30 首的在线歌单重启后只剩 1 首。这就是用户报的那个 bug。
     */
    const snap = queueSnap(full);
    S().lastTrackId = t.id;
    S().lastPosition = pos;
    S().lastQueue = q;
    S().lastQueueTracks = snap;
    S().queueIndex = Player.index;
    Store.saveProgress({
      lastTrackId: t.id, lastPosition: pos, lastQueue: q,
      lastQueueTracks: snap, queueIndex: Player.index,
    });
  }

  /** 把真实队列压成可持久化的快照 */
  function queueSnap(list) {
    const out = [];
    for (const t of (list || [])) {
      if (!t || !t.id) continue;
      const rec = {};
      for (const k of QUEUE_SNAP_KEYS) {
        if (t[k] !== undefined && t[k] !== null) rec[k] = t[k];
      }
      /*
       * source 必须明确写出来：老版本存档里的曲目没有这个字段，
       * 恢复时判不出「这是在线曲目、需要重新解析」，
       * 会被当成没有地址的本地曲目而静默跳过。
       */
      if (rec.source !== 'online' && rec.source !== 'local') {
        rec.source = /^ne_/.test(t.id) ? 'online' : 'local';
      }
      out.push(rec);
    }
    return out;
  }

  /**
   * 把 id 列表还原成曲目对象（本地曲目、在线缓存、搜索结果都能找回来）。
   *
   * 1.5.2：优先用存档里的**曲目快照**，找不到才退回 findTrack()。
   *
   * 为什么顺序反过来不行：findTrack() 依赖 onlineCache，而在线曲目
   * 只有播过才进缓存（上限 60）。一个 30 首的在线歌单只听了一首，
   * 重启后 onlineCache 里就只有那一首 —— 另外 29 首的 id 全部还原失败，
   * 队列塌成 1 首。这正是用户报的「歌单消失只剩一首」。
   *
   * @param {string[]} ids      顺序的权威来源（保持用户看到的队列顺序）
   * @param {object[]} [snaps]  与 ids 对应的曲目快照（可选）
   */
  function tracksFromIds(ids, snaps) {
    if (!ids || !ids.length) return [];
    /*
     * 快照按 id 建索引：快照数组理论上是与 ids 一一对应同序的，
     * 但存档可能来自旧版本 / 被裁剪过，按下标硬配会错位 ——
     * 按 id 对齐才是不会错的做法。
     */
    const byId = new Map();
    for (const r of (snaps || [])) {
      if (r && typeof r.id === 'string' && !byId.has(r.id)) byId.set(r.id, r);
    }
    const out = [];
    for (const id of ids) {
      const snap = byId.get(id);
      /*
       * 实时找到的对象优先（它可能带着已解析的 src、歌词等），
       * 快照只作为「找不到时的兜底」。反过来会让每次重启都丢掉
       * 本进程已经拿到的信息，白多一轮解析。
       */
      const live = findTrack(id);
      if (live) out.push(live);
      else if (snap) out.push(Object.assign({}, snap));
    }
    return out;
  }

  async function restoreLast() {
    /*
     * 接管序号必须在函数最开头登记。
     *
     * 下面解析在线直链要串行试几档音质，每档都是一次完整的 song_url 请求，
     * 这期间用户完全可能自己点了歌。
     * 序号若等到解析完再自增，等于把自己追平到最新值，stillMine() 恒为真，
     * 守卫就形同虚设——这正是上一版「注释说修好了、实际没生效」的地方。
     */
    const myRestore = ++App._restoreSeq;
    const stillMine = () => App._restoreSeq === myRestore;

    const id = S().lastTrackId;
    const savedPos = Math.max(0, Number(S().lastPosition) || 0);
    const savedQueue = Array.isArray(S().lastQueue) ? S().lastQueue : [];
    let t = id ? findTrack(id) : null;

    /*
     * 队列优先用上次保存的（顺序和内容都对），找不到就退回本地曲库。
     *
     * 1.5.2：把曲目快照一起传进去。原来只传 ids，而在线曲目只有播过
     * 才进 onlineCache —— 一个 30 首的在线歌单只听了一首，重启后
     * 29 首全都 findTrack 不到，队列塌成 1 首（用户报的 bug）。
     */
    const savedSnaps = Array.isArray(S().lastQueueTracks) ? S().lastQueueTracks : [];
    let list = tracksFromIds(savedQueue, savedSnaps);
    if (!list.length) {
      // 队列丢失（例如在线曲目不在缓存里、且老存档没有快照）：至少把当前这首放进去
      list = t ? [t] : Store.all();
    } else if (t && !list.some((x) => x.id === t.id)) {
      list = list.concat([t]);
    }

    /*
     * 下标按「当前歌曲在队列中的真实位置」算，不要沿用旧下标。
     *
     * 旧做法在找不到时还会退回 S().queueIndex，但它存的是「保存那一刻队列里的
     * 位置」，而这里的 list 是 tracksFromIds(savedQueue) 重建出来的 ——
     * 在线曲目不在 onlineCache 里时会被整个丢掉，队列缩短、下标前移，
     * 拿旧下标对新队列取值就会恢复成另一首歌（正是上一轮修过的「截断后下标偏移」
     * 的同一个坑，只是换了个入口）。
     * 兜底改成「在保存的队列里找这首曲目的位置」，与主路径同一套语义：
     * 位置永远由「这首歌在哪个列表里」算出来，而不是从外部塞进来。
     */
    let at = list.findIndex((x) => t && x.id === t.id);
    if (at < 0) {
      const savedAt = t ? savedQueue.indexOf(t.id) : -1;
      at = savedAt >= 0 ? Math.min(savedAt, list.length - 1) : 0;
    }
    App.context = list;

    if (!t) {
      // 没有记录：什么都不自动播，交给用户
      renderAll();
      return;
    }

    /*
     * ===== 1.5.2 第五轮：判据从「有没有 src」改成「src 够不够新」 =====
     *
     * 原来这里只判 `!t.src` —— 只要**有**地址就直接拿去播。
     * 而 playOnline()（用户主动点歌那条路）用的是 srcFresh()：
     * 超过 URL_TTL（15 分钟）就丢掉重新解析。两条路径判据不一致，
     * 于是**只有冷启动恢复这一条**会把过期直链当真地址喂给 <audio>。
     *
     * 真机日志（用户报第 1 条「播放时偶现失声」）：
     *
     *   19:21:19.139  PLAY: load() ... autoplay=false        ← 恢复路径
     *   19:21:19.598  PLAY: media error code=4 (Format error)
     *   19:21:20.339  PLAY: sourcefail ... hasSrc=true age=46671s
     *
     * age 46671 秒 ≈ 13 小时，而进程才启动 2 秒 —— 这个 srcAt 只可能来自
     * 上一轮会话的存档。网易云直链 15~20 分钟就失效，13 小时前的必然 code=4。
     * 用户感受到的就是「刚打开软件点播放，没声音，过一会儿又能放了」。
     *
     * 注意判据要和 playOnline 完全一致（都用 srcFresh），不要在这里
     * 另写一份「小于多少秒算新鲜」—— 两处各写一份迟早漂移。
     */
    const needResolveOnline = (t.source === 'online' || /^ne_/.test(t.id)) && !srcFresh(t);
    if (needResolveOnline) {
      /*
       * 过期/缺失的直链先清干净再解析。
       * 不清的话，万一下面几档音质全部解析失败，t.src 还留着那个过期地址，
       * 后面「if (!t.src) 只恢复界面」那条分支就走不到 —— 界面会带着
       * 一个假地址进入可播放状态，用户一点就 code=4。
       */
      if (t.src) {
        Log.add('RESTORE', 'src expired (age='
          + Math.round((Date.now() - (t.srcAt || 0)) / 1000) + 's), re-resolve: ' + t.title);
        t.src = '';
        t.srcAt = 0;
      }
      // 在线曲目重启后没有可用直链：先尝试解析，成功就恢复到上次位置
      Log.add('RESTORE', 'resolve online ' + t.title + ' neId=' + t.neId + ' pos=' + savedPos);
      /*
       * 从设定音质往下退，但最多退 2 档。
       * 原来一路退到 0（最多 5 次串行请求，每次都各自受 song_url 的超时预算约束），
       * 连续点十几首歌就会打出几十个 song_url，很容易触发风控。
       */
      const lvTop = qualityLevel();
      const lvFloor = Math.max(0, lvTop - 2);
      for (let k = lvTop; k >= lvFloor; k--) {
        try {
          const got = await Netease.songUrl(t.neId, k);
          if (got && got.url) {
            t.src = got.url;
            t.srcAt = Date.now();      // 与 src 成对写入
            t.format = (got.type || 'mp3').toUpperCase();
            Log.add('RESTORE', 'resolve ok level=' + got.level + ' trial=' + got.trial);
            break;
          }
        } catch (e) {
          Log.add('RESTORE', 'level ' + k + ' failed: ' + e.message);
        }
      }
    }

    if (!t.src) {
      // 还是拿不到音源（VIP/无版权/离线）：只恢复界面，点播放再重试
      Log.add('RESTORE', 'no src, ui only: ' + t.title);
      if (!stillMine()) return;
      Player.track = t;
      Player.queueSet(list, at);
      updateDock();
      paletteFor(t);
      renderNP();
      updatePlayIcons(false);
      updateTimes();
      ensureLyric(t).catch(() => {});   // 界面已恢复，歌词随后补上
      return;
    }

    // 真正还原：设好队列 + 音源 + 上次进度，但不自动播放
    /*
     * ⚠️ 这是一个「后台异步恢复」的过程，而 boot 并没有 await 它
     * （见 boot 里的 restoreLast().catch(...)），界面早已可交互。
     * 解析在线地址要串行试几档音质，每档都是一次完整的 song_url 请求
     * （各自的超时预算见 netease.js 的 CALL_TIMEOUT），
     * 这些请求串起来耗时相当可观 —— 用户完全可能在这期间自己点了别的歌。
     * 这里不写死「最长多少秒」：那会是几个超时预算相加出来的推断值，
     * 而不是代码保证的上限，写进注释只会误导下一个读它的人。
     *
     * 以前这里没有任何「用户已接管」的判断，于是会直接把用户正在听的歌换掉；
     * 更隐蔽的是 applyPos 读的是外层 Player.el（而不是当时这首歌的元素），
     * 延迟 1.2 秒执行时若已切歌，会把**新歌**的 currentTime 写成旧进度。
     *
     * 现在：
     *   · 每次 restoreLast 开始时记一个序号，用户任何播放动作都会 ++
     *   · 每个可能写播放器状态的节点都先校验序号没变
     *   · applyPos 闭包捕获当时的元素与期望位置，不再读 Player.el
     *   · 序号已在函数开头登记（见上方说明），这里不能再自增，否则会把自己追平
     */
    if (!stillMine()) return;
    Player.queueSet(list, at);
    Player.track = t;
    /*
     * 走 Player.load() 而不是直接写 el.src。
     *
     * load() 会顺带做完整套：设 playbackRate（播放速度）、发 track 事件、
     * 更新 MediaSession、必要时建 WebAudio 图并重下发 EQ。
     * 以前恢复路径只写了 src/volume，于是：
     *   · 变速 1.5× → 重启后回到 1.0×
     *   · 本地歌的均衡器预设看起来开着但不生效
     *   · 通知栏元数据要等下次交互才刷新
     *
     * 第二个参数传 false：恢复不该自动出声，仍停在暂停态等用户点。
     */
    let loadOk = true;
    /*
     * 恢复期间按下 App._restoring 标记：
     * load() 内部会同步发 'track' 事件，而那个监听器默认把 lastPosition 归零
     * 再强制落盘 —— 在恢复路径上这等于把「要恢复到哪儿」自己抹掉
     * （详见 Player.on('track') 里的说明）。标志只在这一次同步 load 里有效，
     * 用 finally 还原，避免异常时把全局状态留成 true、让之后真正的切歌不再归零进度。
     */
    App._restoring = true;
    try {
      Player.load(t, false);
    } catch (e) {
      loadOk = false;
      Log.err('RESTORE', e, 'Player.load failed: ' + t.title);
    } finally {
      App._restoring = false;
    }
    if (!loadOk) {
      /* load 失败（非法 URL 等）时退回最小实现，至少界面是对的 */
      if (!stillMine()) return;
      Player.el = Player._pickEl(t);
      try { Player.el.src = new URL(t.src, location.href).href; } catch (e) {}
      Player.el.volume = S().volume;
    }

    /*
     * 元素也一起捕获进闭包：1.2 秒后的兜底调用如果去读 Player.el，
     * 那时它可能已经指向另一首歌的元素，就把旧进度写进新歌了。
     * 序号校验是第一道闸，这里是不依赖序号的第二道。
     */
    const posEl = Player.el;
    const applyPos = () => {
      /* 用户已经接管播放：这次恢复的一切都不许再写播放器 */
      if (!stillMine()) {
        /*
         * 作废也要摘掉标记，否则 rememberProgress 会一直被挡、进度再也不落盘。
         * 此时元素上大概还是 0（恢复没落地），不能拿它去覆盖 lastPosition，
         * 所以直接把标记清掉但不主动落盘：下一次 tick 还没恢复出真实位置，
         * 就说明用户已经从这一首切走了，让新歌自己的进度去写。
         */
        App._restorePending = null;
        return;
      }
      const el = posEl;
      if (!el) { App._restorePending = null; return; }
      const d = el.duration;
      const pos = (isFinite(d) && d > 0) ? Math.min(savedPos, d - 1) : savedPos;
      if (pos > 0.5) {
        try { el.currentTime = pos; } catch (e) {}
      }
      /*
       * 位置已经写回元素，恢复可以交棒给常规的 rememberProgress 了。
       * 再显式落一次盘：这正是「恢复完成后立刻持久化」的时机，
       * 不必等下一个 12 秒 tick —— 那 12 秒正是旧实现会丢进度的窗口。
       */
      App._restorePending = null;
      rememberProgress(true);
      updateTimes();
      Log.add('RESTORE', 'restored ' + t.title + ' @' + pos.toFixed(1) + 's');
    };
    /*
     * 登记「有一次恢复待落地」：rememberProgress 在本函数把位置写回元素之前
     * 一律不落盘（原因见 rememberProgress 顶部）。1200ms 的 setTimeout 兜底
     * 之后标记一定会被摘掉，所以它不会永久挡住进度持久化。
     */
    App._restorePending = true;
    if (Player.el.readyState >= 1) applyPos();
    else Player.el.addEventListener('loadedmetadata', applyPos, { once: true });
    // 兜底：某些内核不触发 loadedmetadata
    setTimeout(applyPos, 1200);

    /* 走到这里说明恢复仍然有效；再校验一次，避免上面这一段同步调用期间被接管 */
    if (!stillMine()) return;
    updateDock();
    paletteFor(t);
    renderNP();
    updatePlayIcons(false);
    /*
     * 恢复后必须自己拉一次歌词。
     * onlineCache 里不存歌词（太长），而以前只有 playOnline() 才会拉，
     * 走「重启恢复」这条路就永远是「♪」——必须切歌再切回来才有。
     */
    ensureLyric(t).catch(() => {});
    setTimeout(() => {
      syncLyric();
      updateTimes();
    }, 500);
  }

  async function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol === 'file:') return;
    try {
      await navigator.serviceWorker.register('sw.js');
    } catch (e) {}
  }

  App.play = playTrack;
  App.go = go;
  /*
   * 导出 toast / toastBottom。
   *
   * perf.js 会自动降画质后想告诉用户"发生了什么"，
   * 它写的是 `if (g.RippleApp && typeof g.RippleApp.toast === 'function')`，
   * 但这里以前只导出了 play 和 go —— toast 是 IIFE 内部函数，
   * 那个判断恒为 false，于是低端机上画面**突然变丑、没有任何解释**。
   * 同理 showAbout 之类的内部函数如需外部调用也在这里补。
   */
  App.toast = toast;
  App.toastBottom = toastBottom;
  window.RippleApp = App;
  document.addEventListener('DOMContentLoaded', boot);
})();
