/* ============================================================
   Ripple · js/recognize.js —— 听歌识曲（1.4.0）
   ============================================================

   用户故事：用户在别处听到一首歌，想直接在这里认出来听，而不是
   打开网易云 App（还得先看广告）。所以入口放在顶栏，和搜索并排。

   ## 链路（四步，每一步都是实测确认过的）

     ① 采集   getUserMedia → AudioContext({sampleRate: 8000})
     ② 转指纹 vendor/afp.js 的 ExtractQueryFP(Float32Array.buffer)
     ③ base64 浏览器内置 btoa（不能自己实现，见下方注释）
     ④ 提交   Netease.audioMatch(rawdata, duration) → /ncm/audio_match

   ## 三个必须记住的实测结论（改之前先读，否则会重踩）

   1. **必须用 8 kHz 的 AudioContext**，让浏览器自己做重采样。
      自己手写降采样（48k → 8k 按步长抽点）实测三组指纹全部
      `noMatchReason: 10`（未匹配）；换 8 kHz 上下文后同一段音频
      四个不同位置全部命中。差别就是重采样有没有正确的抗混叠滤波。

   2. **取样固定 6 秒 = 48000 个采样点**。ExtractQueryFP 吃的就是
      48000 个 8 kHz 点；给多了会 Aborted(OOM)（实测 288000 点直接崩）。

   3. **duration 必须和实际取样秒数一致**（这里 6）。上传 duration=5
      但给 6 秒数据，实测也是 noMatchReason: 10。

   ## 为什么指纹不自己做 base64

   `btoa(String.fromCharCode.apply(null, u8))` 在大数组上会爆栈
   （48000 → 的指纹约 1200~2200 字节，还行；但 10 万级的数组会
   RangeError）。这里分块转，见 _toBase64。

   ## 三端各自的采集方式（1.4.0 收尾状态，已被实机验证）

   | 端 | 采集方式 | 说明 |
   |---|---|---|
   | Android | 麦克风（getUserMedia） | 需 RECORD_AUDIO + onPermissionRequest |
   | 网页版 | 麦克风（getUserMedia） | localhost 属安全上下文 |
   | Linux 桌面 | **系统环回**（Rust 用 parec 抓 pulse monitor） | 实测可用 |
   | Windows 桌面 | 环回未实现 → 回退网页层麦克风 | 见下 |

   ⚠️ 这段以前写的是「桌面端不可用，按钮不出现」——那是 1.4.0 中途的
   过时结论。现在桌面端**真的能用**：Rust 侧 audio_capture.rs 提供采集，
   命令表里也有 audio_match 了。改注释时别照抄旧结论。

   Windows 的特殊之处：WebView2 有麦克风（COREWEBVIEW2_PERMISSION_KIND_MICROPHONE）
   但没有环回 API，所以 Rust 的 capture_loopback() 返回 Unsupported，
   由 listen() 按 kind 回退到 webListen()（网页层 getUserMedia）。
   这条回退链是 1.4.0 审查 B-3 修的 —— 之前它断在两级之间，
   Windows 用户会看到「这台机器不支持系统环回」而麦克风明明可用。
   ============================================================ */
(function (g) {
  const SAMPLE_RATE = 8000;
  const SAMPLE_SECONDS = 6;
  const SAMPLE_COUNT = SAMPLE_RATE * SAMPLE_SECONDS;   // 48000
  /*
   * 给指纹留一点余量：601 毫秒的额外采样在 8kHz 里就是 480 个点，
   * 拼的时候截到 48000。之所以多收一点，是因为 ScriptProcessor 的
   * 回调块大小（4096）不整除 48000 —— 刚好卡着收容易差几百个点，
   * 而差一点点就会让 ExtractQueryFP 拿到的不是完整的 6 秒。
   */
  const CAPTURE_MS = (SAMPLE_SECONDS * 1000) + 601;
  /*
   * 两道兜底，各 30 秒，总上限 60 秒（1.4.0 审查 N-1）。
   *
   * 为什么必须拆成两道、而不是「一道 30 秒管全程」：
   *   · 授权阶段（getUserMedia）慢是**正常**的 —— Android 要等系统权限框，
   *     用户看一眼说明再点「允许」花 10 秒很常见；采集阶段慢则基本等于坏
   *     （设备开了但收不到样本）。两类慢的处置方式不同，混在一起就只能
   *     取最松的那个值。
   *   · 反过来「只上移不拆分」也不行：慢机器上采集刚好用掉 29 秒时，
   *     那唯一的一道 30 秒会把「设备正常但采得慢」误判成「麦克风没授权」。
   *
   * AUTH_TIMEOUT_MS 必须装在 getUserMedia **之前**才有效 —— 它是唯一可能
   * 永久不 settle 的一步，装在后面等于不装（N-1 就是这么来的，详见
   * webListen() 里的注释）。
   */
  const AUTH_TIMEOUT_MS = 30000;
  const GUARD_TIMEOUT_MS = 30000;

  /* ============================================================
   * 取消控制（1.5.3 新功能①：识曲过程中再次点击按钮 = 取消）
   * ============================================================
   *
   * # 为什么需要它（用户视角，不是"看起来高级"）
   *
   * 识曲的固定耗时是「授权 + 6 秒采集」，桌面端还要先过一层 Rust 采集。
   * 以前这条路**从头到尾没有中断点**：用户点错了、或者发现周围根本没在
   * 放歌，只能干等满 6 秒（最坏是两道 30 秒兜底 + 采集）。app.js 的
   * runIdentify 里写的是 `if (busy) return;`，第二次点击被**直接吞掉**，
   * 于是用户的体验是「按钮卡死了」——连点、退出页面、甚至杀进程。
   *
   * # 三条硬约束（改这段之前先读完，它们都是踩出来的）
   *
   * 1. **取消不能留下麦克风占用**。这是用户唯一能直接看见的副作用
   *    （状态栏麦克风图标、耗电、还有"是不是在偷录"的观感）。
   *    所以强制停止必须真的 `track.stop()`、`disconnect()` 音频图、
   *    `close()` AudioContext，并且**幂等** —— 正常路径的 finally 与
   *    取消路径的 _activeStop 会先后碰到同一批对象；`stop()` 二次调用
   *    是安全的，但 `close()` 之后再 `disconnect()` 在部分 WebView 上会
   *    抛，所以每一步都包 try/catch，且用 stop once 标记挡住重入。
   *
   * 2. **取消只影响"当前这一次"**。所以用 token 对象而不是散落的布尔量：
   *    上一轮的 finally 可能**迟到**（它要等自己那层 await 结束），
   *    如果它无脑把模块级句柄清成 null，下一轮的麦克风就再也没人能
   *    强制停了。所有清理都先比对 token 身份（见 _endOp）。
   *
   * 3. **取消是结构化错误，不是静默成功**。cancel() 让 listen() 以
   *    `kind === 'aborted'` reject —— 上层据此**不弹**「识别失败」，
   *    只把按钮复位。如果取消走 resolve（比如返回 null），上层成功分支
   *    会拿到一个空结果，还得反过来猜"这是识别没结果还是被取消了"。
   *    这与 kind 的一贯做法一致：结构化判据，不匹配文案（H-7）。
   *
   * # 三个句柄各管什么
   *
   *   _cancelReject —— listen() 外壳那个可取消 Promise 的 reject。
   *                    cancel() 用它让**外层**立刻返回，UI 不用等采集跑完。
   *   _activeStop   —— 当前采集的强制停止函数。webListen() 挂真的
   *                    （停 track / disconnect / close ctx）；desktopListen()
   *                    挂 null（Rust 的 IPC 无法中断），此时只靠 _cancelReject
   *                    让 UI 立刻返回。undefined 与 null 的区别在这里有语义：
   *                    null = "这次识曲注册过、但没有可用的强制停止手段"。
   *   _activeToken  —— 这一次识曲的取消标记 { aborted, reject }。
   *                    各个 await 之后检查它，一发现取消就抛 kind='aborted'，
   *                    让内层流程**走到 finally**（资源才有人释放）。
   *
   * 句柄的生命周期：listen() / webListen()（直接调用时）调用 _beginOp()
   * 拿 token，finally 里 _endOp() 归还。任何一层都不直接写 `_activeStop = null`
   * 来"清理"——一律走 _endOp，避免把别人的句柄清掉。
   */
  let _cancelReject = null;   // listen() 外壳的 reject 句柄
  /*
   * 当前采集的强制停止函数。三态，别混：
   *   undefined —— 没在跑 / 这次识曲还没走到注册那一步；
   *   null      —— 注册过，但这条通路**无法中断**（桌面端 Rust IPC）；
   *   function  —— 真能停（webListen 注册的那个）。
   * 判"有没有在跑"必须看 _activeToken，不能看这个（null 是有效状态）。
   */
  let _activeStop;
  let _activeToken = null;    // 当前这一次识曲的取消标记

  /**
   * 开一次识曲，返回这一次的取消 token。
   *
   * 为什么不复用上一次的 token：上一轮可能还在后台收尾（取消后内层
   * 流程要等 6 秒采集自然结束才走 finally），它手里的 token 是闭包
   * 捕获的，不受这里影响 —— 这正是"取消只影响当前这一次"的实现方式。
   */
  function _beginOp() {
    _activeToken = { aborted: false, reject: null };
    return _activeToken;
  }

  /**
   * 收尾一次识曲：只有 token 仍是"当前这一次"时才归还模块级句柄。
   *
   * 少了这个身份比对会怎样（真实会踩的坑）：用户取消 → 立刻再点一次 →
   * 旧的那一轮 6 秒后跑完 finally → 把 `_activeStop` 清成 null →
   * 新那一轮的麦克风从此停不掉（取消按钮变成摆设），而且没有任何报错。
   */
  function _endOp(token) {
    if (!token || _activeToken !== token) return;
    _activeToken = null;
    _activeStop = undefined;
    if (_cancelReject === token.reject) _cancelReject = null;
    token.reject = null;
  }

  /** 这一次识曲是否已被取消 */
  function _cancelled(token) {
    return !!(token && token.aborted);
  }

  /**
   * 被取消就抛 kind='aborted'。
   *
   * 在 webListen / desktopListen 的**每个 await 之后**调用一次：取消发生时
   * 内层流程可能正停在任意一步上，只有它主动抛错才会走到 finally ——
   * 而 finally 才是清理定时器、断音频图、停麦克风的地方。
   */
  function _throwIfCancelled(token) {
    if (_cancelled(token)) throw captureError('识曲已取消', 'aborted');
  }

  /**
   * 取消进行中的识曲。
   *
   * # 语义（app.js 必须按这个接，tests 也按这个断言）
   *
   *   · 返回 true  —— 确实有识曲在跑，本次调用已发起取消；
   *   · 返回 false —— 当前没有识曲在跑（idle 态误触 / 重复取消），
   *     **不抛异常**、没有任何副作用。把它做成"抛错"会让按钮连点
   *     两下就冒一个红 toast。
   *   · 可重复调用：第一次之后 token.aborted 已是 true，第二次起直接
   *     返回 false，仍然不抛。
   *   · 被取消的 listen() **一定**以 `kind === 'aborted'` reject，message
   *     是「识曲已取消」。
   *
   * # 为什么 stop 在这里先跑一遍、而不是坐等 finally
   *
   * finally 属于 webListen / desktopListen 内部，它要等**自己那层 await
   * 结束**才执行。取消最常发生在"等授权"这一段：getUserMedia 还悬着、
   * stream 还是 null、而用户已经不想等了。此时唯一能收尾的人就是这里的
   * 强制停止函数。只靠 finally 的话，麦克风灯要等到那层流程走完才灭，
   * 而它可能还要等 30 秒兜底 —— 用户会觉得"取消了个寂寞"。
   */
  function cancel() {
    const token = _activeToken;
    /*
     * 没有 token 也没有外层 reject 句柄 = 真的没在识曲。
     * 注意不能用 `_activeStop` 判空来代替：桌面端注册的就是 null，
     * 那个 null 是"注册过、但无法中断"的有效状态，不是"没在跑"。
     */
    if (!token && !_cancelReject) return false;
    /* 已经取消过：重复调用返回 false，不重复 reject、不重复 close ctx */
    if (token && token.aborted) return false;
    if (token) token.aborted = true;

    const stop = _activeStop;
    if (typeof stop === 'function') {
      /*
       * 强制停止自己内部是幂等的（stop once 标记 + 每步 try/catch），
       * 这里再包一层只是防"停止函数本身写坏了"把 cancel 也带崩 ——
       * 取消按钮不能因为清理代码抛异常就失效。
       */
      try {
        stop();
      } catch (e) {
        if (g.Log) g.Log.add('IDENTIFY', '取消时强制停止采集抛出异常（已忽略）: ' + ((e && e.message) || e));
      }
      if (g.Log) g.Log.add('IDENTIFY', '识曲已取消：已停止采集并释放音频资源');
    } else if (stop === null) {
      /*
       * 桌面端（Rust IPC）无法中断，这是已知代价：原生侧会自然录完 6 秒，
       * 结果回来时因为 token.aborted 已被丢弃。用户视角是"立刻就取消了"，
       * 代价只是那 6 秒的 CPU/内存，不值得为此在 Rust 侧加一层中断协议
       * （IPC 取消需要命令 id + 服务端配合，收益远低于复杂度，并且
       * 采集本身是阻塞的 parec 子进程，强杀还得处理僵尸进程）。
       */
      if (g.Log) g.Log.add('IDENTIFY', '识曲已取消（桌面端原生采集无法中断，其结果将被丢弃）');
    } else if (g.Log) {
      /*
       * undefined = 这次识曲还没走到「注册强制停止」那一步（比如 cancel
       * 打在 listen() 刚建 token、还没进 webListen 的瞬间）。此时没有
       * 资源可释放，只是靠外层 reject 让流程结束 —— 不能把它归到桌面端
       * 那条日志里，否则排障时会误以为用户是在桌面端取消的。
       */
      g.Log.add('IDENTIFY', '识曲已取消（尚未开始采集，无资源需要释放）');
    }

    const rejectOuter = _cancelReject;
    if (typeof rejectOuter === 'function') {
      /*
       * 先清句柄再 reject：reject 会同步触发外层 race 的 catch → listen 的
       * finally → _endOp，那条链上如果还看到 _cancelReject 非空，理论上会
       * 再清一次（无害但容易误读）。这里先清，语义更清楚。
       */
      _cancelReject = null;
      if (token) token.reject = null;
      try {
        rejectOuter(captureError('识曲已取消', 'aborted'));
      } catch (e) {
        /* reject 本身不会同步抛（Promise 语义），包着只是保险 */
      }
    }
    return true;
  }

  /** 有没有可用的指纹引擎（缺 wasm 时整条链路都不可用） */
  function engineReady() {
    return !!(g.RippleAFP && typeof g.RippleAFP.createBuffer === 'function'
      && g.__RIPPLE_AFP_WASM_URL__);
  }

  /** 有没有麦克风（含权限状态判断，但不主动弹权限） */
  function inputReady() {
    return !!(g.navigator && g.navigator.mediaDevices
      && typeof g.navigator.mediaDevices.getUserMedia === 'function');
  }

  /**
   * 整个功能能不能用。
   *
   * 三者缺一不可：引擎（wasm）、麦克风 API、以及**桌面端排除**。
   * 桌面端为什么单独判：WebKitGTK 上 getUserMedia 存在但永远 reject
   * （Tauri capabilities 没配麦），只判 API 存在会给出一个骗人的按钮。
   */
  function available() {
    if (!engineReady()) return false;
    /*
     * 1.4.2（沿袭 1.4.0-2 审查 N-15）：光有「能听」还不够，还得「能交」。
     *
     * 上面三条判据只回答「能不能采到声音」，没管采完之后往哪儿送。
     * 实测过的失败形态很具体：mode 为 'none'（在线功能没启用）时，
     * 按钮照样显示、点了照样录 6 秒、最后还是抛「在线功能未启用」——
     * 用户白等一轮，还以为是识别不准。
     *
     * 判据与 netease.js 的 audioMatch() 保持一致：native / proxy 两个通道
     * 才有提交链路，其余一律判定为不可用。这里再抄一遍是刻意的 ——
     * available() 在 UI 层决定「显不显示按钮」，必须能独立回答这个问题，
     * 不能靠「先显示、等报错」。
     */
    const N = g.Netease;
    if (!N || (N.mode !== 'native' && N.mode !== 'proxy')) return false;
    /*
     * 桌面端（1.4.0 起）：只要桥提供了 captureAudio，就用 Rust 采集。
     *
     * 桌面两款 WebView 的网页层都做不到可靠采集（Linux 的 WebKitGTK 实测
     * 枚举到 0 个设备；Windows 的 WebView2 有麦克风但没有环回 API），
     * 所以桌面端**不依赖** getUserMedia，改由 Rust 录 6 秒 PCM 交回来。
     * 见 desktop/src-tauri/src/audio_capture.rs 模块头。
     */
    if (desktopCaptureReady()) return true;
    /* 网页 / APK：需要麦克风 API 与 AudioContext */
    if (!inputReady()) return false;
    const AC = g.AudioContext || g.webkitAudioContext;
    return typeof AC === 'function';
  }

  /**
   * 桌面端的 Rust 采集通道是否可用。
   *
   * 判据是 `captureAudio` 存在且平台标记为 desktop ——
   * 不用能力探测猜平台（项目一贯做法，见 bridge.js 的 platform 注释）。
   */
  function desktopCaptureReady() {
    const native = g.RippleNative;
    if (!native || typeof native.captureAudio !== 'function') return false;
    return native.platform === 'desktop';
  }

  /**
   * 分块转 base64。
   *
   * 不用 `String.fromCharCode.apply(null, bigArray)`：apply 的参数个数上限
   * 各引擎不同（Chrome 约 65535，Safari 更低），超了直接 RangeError。
   * 指纹本身只有 1~2 KB，但这段代码将来可能被复用到别处，所以按 8192
   * 分块写成不挑长度的版本。
   */
  function _toBase64(u8) {
    const CHUNK = 8192;
    let out = '';
    for (let i = 0; i < u8.length; i += CHUNK) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    }
    return g.btoa(out);
  }

  /**
   * 统一入口：按平台选采集方式，最终都返回 { rawdata, duration }。
   *
   * 这两条通路（webListen / desktopListen）本身都会「采集 + 算指纹」，
   * 所以这里返回的是**指纹 base64 + 取样秒数**，不是裸 PCM。
   * 上一版这里还叠着一段写着「每次调用都新建 AudioContext 并在结束时
   * close()」的旧 doc —— 那是 webListen 独有的实现细节，放在统一入口上
   * 是错的（桌面端走 desktopListen()，根本不建 AudioContext），
   * 已合并到 webListen() 的文档里（1.4.0 审查 N-14）。
   *
   * # 采集顺序（桌面端）
   *
   * **环回优先，麦克风兜底** —— 这个顺序和直觉相反，理由见下：
   *
   *   环回录的是系统正在播放的**原始数字信号**：零损耗、零环境噪音；
   *   麦克风录的是空气里的声音：有噪音、有混响，而且关闭自动增益后
   *   音量常常偏低。对音频指纹这种吃频谱细节的算法，环回识别率明显更高。
   *
   * 更实际的证据：Android 端实测过「手机自己外放、自己识曲」时，
   * 系统会压掉麦克风增益（避免啸叫），识别率很差。环回没有这个问题。
   *
   * # 三端分工
   *
   *   Android / 网页：只有麦克风（webListen），没有系统级环回 API
   *   Linux 桌面    ：Rust 用 parec 抓 pulse monitor（真·系统环回）
   *   Windows 桌面  ：Rust 侧环回尚未实机验证 → 失败后回退网页层 getUserMedia
   */
  async function listen() {
    /*
     * ===== 可取消外壳（1.5.3 新功能①）=====
     *
     * 真正的采集流程在 `_listenOnce(token)` 里，这里只做两件事：
     *
     *   ① 建一个「取消 Promise」，把它的 reject 句柄挂到模块级
     *      `_cancelReject` 上 —— cancel() 通过它让**外层**立刻返回；
     *   ② 用 Promise.race 让「采集完成」和「用户取消」谁先到就认谁。
     *
     * 为什么是 race 而不是在内层到处加 `if (cancelled) return`：
     * 取消最常打在「等授权」这一步上（getUserMedia 还悬着），此时内层
     * 根本没有可执行的下一行代码 —— 只有外层 race 能立刻结束这个
     * async 函数的 Promise，app.js 的 await 才会醒过来去复位按钮。
     * 内层的 `_throwIfCancelled` 负责的则是**另一个**问题：让内层流程
     * 主动抛错走到 finally，那边的定时器/音频图/麦克风才有人释放。
     * 两件事必须都做 —— 只 race 会泄漏麦克风，只内层检查会卡住 UI。
     *
     * finally 里统一 _endOp：把 token 与两个句柄归还。注意必须用 token
     * 身份比对（见 _endOp 的注释），否则取消后立刻重试时，旧的一轮会把
     * 新一轮的句柄清掉。
     */
    const token = _beginOp();
    let cancelReject = null;
    const cancelPromise = new Promise((resolve, reject) => {
      cancelReject = reject;
    });
    token.reject = cancelReject;
    _cancelReject = cancelReject;
    try {
      return await Promise.race([_listenOnce(token), cancelPromise]);
    } finally {
      _endOp(token);
    }
  }

  /**
   * 真正的采集分派（listen() 的旧主体，1.5.3 起由可取消外壳包着跑）。
   *
   * 参数 token 是本次识曲的取消标记，一路透传给 webListen / desktopListen，
   * 它们在手上有 token 时不再自己 _beginOp（一个 op 只有一个 token，
   * 保证 cancel() 取消的确实是"当前这一次"）。
   */
  async function _listenOnce(token) {
    if (!available()) throw new Error('听歌识曲在当前环境不可用');
    if (!desktopCaptureReady()) return webListen(token);
    /*
     * ===== 桌面端：先试 Rust，失败后按 kind 决定要不要回退网页层 =====
     *
     * 为什么必须有这个回退（1.4.0 审查 B-3）：Rust 的 `capture()` 内部
     * 是「环回 → 麦克风」两级，但 **Windows 的麦克风故意返回 Unsupported**
     * （注释说麦克风走网页层 getUserMedia）—— 于是第二级回退的责任
     * 落在前端身上。而这里的旧写法是 `return desktopListen()`：
     * 直接把 webListen() 排除在桌面端之外，两级回退在交接处断掉。
     * 实测（jsdom 模拟 captureAudio 返回 unsupported + getUserMedia 可用）：
     * getUserMedia 调用次数 = 0，用户看到「这台机器不支持系统环回」。
     *
     * 判据一律用结构化 `kind`，**不用错误消息文本做匹配** ——
     * 文案会随 i18n 变形（英文界面下连中文都不在了），
     * 拿它当分支条件必然失效（同 1.4.0 审查 H-7）。
     */
    try {
      return await desktopListen(token);
    } catch (e) {
      /*
       * 只有「这台机器上根本拿不到音频」才值得换一条采集通路：
       *   · unsupported —— 平台不支持 / 环回未实现
       *   · tool-missing —— 缺 parec 之类的外部工具
       * 其余 kind 都是**业务结果**，重试成麦克风只会让用户多等 6 秒：
       *   · no-data / timeout —— 设备开了但录不到东西
       *   · silent —— 环回正常工作，就是没在放歌（换麦克风也白搭）
       *
       * aborted（1.5.3 取消）也在这里被挡掉，而且是**必须**挡：
       * 取消发生在桌面环回阶段时，若按 retryable 的逻辑继续回退到
       * webListen，就等于"用户点了取消，程序反而去开麦克风"—— 最糟的
       * 一种取消失效。aborted 不属于 retryable，这里靠白名单天然挡住，
       * 但下面是显式注释，避免以后有人为了"更宽容"把它加进 retryable。
       */
      const k = (e && e.kind) || '';
      const retryable = k === 'unsupported' || k === 'tool-missing';
      if (!retryable || !inputReady()) throw e;
      if (g.Log) g.Log.add('IDENTIFY', 'desktop capture failed (' + k + ')，回退网页层麦克风');
      /* 回退前再确认一次没被取消（桌面那层可能已经跑了 6 秒） */
      _throwIfCancelled(token);
      try {
        return await webListen(token);
      } catch (e2) {
        /*
         * 网页层也失败时**抛原来那个**：Rust 的错误更能说明环境问题
         * （「不支持系统环回」比「没有麦克风」更值得用户去处理），
         * 而且不会把用户引向"是不是权限没给"的错误方向。
         */
        if (g.Log) g.Log.add('IDENTIFY', 'web fallback also failed: ' + ((e2 && e2.message) || e2));
        throw e;
      }
    }
  }

  /**
   * 抛一个带**结构化 kind** 的采集错误。
   *
   * 为什么不在错误对象上挂属性而用包装函数：`Error` 的 message 一旦
   * 交给 i18n 或日志就只剩字符串，上层再想按类型分支就只能去匹配文案
   * （1.4.0 审查 H-7 就是这么错的：`/采集|音频|麦克风/i` 把
   * 「未知命令：audio_match」归到了「没有采集到音频」）。
   *
   * kind 取值与 Rust 侧 `CaptureError::diagnostic()` 的前缀一一对应：
   *   unsupported / tool-missing / no-data / timeout / silent / unknown
   *
   * 外加一个**只在前端产生**的 kind（1.5.3 新功能①）：
   *   aborted —— 用户主动取消了识曲（Recognize.cancel()）。
   *   它没有对应的 Rust 前缀，因为 Rust 侧根本不知道取消这回事（原生采集
   *   会自然跑完，结果被丢弃，见 desktopListen 的注释）。单独给一个 kind
   *   而不是复用 unknown 的理由很实际：上层要按它**静默**处理 ——
   *   取消是用户的意图，弹「识别失败」既冒犯人又让人以为出错了。
   *   判据必须是 kind，不能匹配 message：文案以后要进 i18n（H-7）。
   */
  function captureError(message, kind) {
    const e = new Error(message);
    e.kind = kind;
    return e;
  }

  /**
   * 桌面端采集：Rust 录 6 秒 8 kHz PCM → 转指纹。
   *
   * 与 webListen 的差别只在「音频从哪来」：这里拿到的是现成的 s16le 字节
   * （Rust 侧已经按 8 kHz / 单声道 / 48000 样本整理好），不需要
   * AudioContext、也不需要 ScriptProcessor —— 少一层重采样就少一个出错点。
   *
   * 失败时按错误类型给不同 message，让上层能分出「这台机器不支持」
   * 和「没在放歌」—— 两者的用户动作完全不同。
   *
   * ⚠️ 这段 doc 以前和 captureError() 的 doc 叠在一起（两段 JSDoc 都挂在
   * captureError 上），IDE 悬停只能看到后一段，等于 desktopListen 没文档。
   * 已各自归位（1.4.0 审查 N-14）。
   *
   * # 取消（1.5.3）：这一路**无法真正中断**，这是已知代价
   *
   * Rust 的 `captureAudio()` 是一个阻塞式 IPC：命令发出去之后，主进程里
   * parec 子进程会按 6 秒采样自然跑完，前端没有任何办法让它提前结束
   * （Tauri 的 invoke 没有取消/abort 语义，也没有请求 id 可以对销）。
   * 所以要做的只有两件事：
   *
   *   · 注册 `_activeStop = null` —— 明确表示"这次识曲注册过、但没有
   *     可用的强制停止手段"。**不能**注册成 undefined，undefined 是
   *     "没在跑"的语义（见模块顶部的句柄说明），两者混用会让 cancel()
   *     要么误报 true、要么在真需要时误报 false。
   *   · 每个 await 之后 `_throwIfCancelled`：IPC 回来时若用户已经取消，
   *     拿着一坨 96000 字节的 PCM 继续算指纹、白白再花几十毫秒，甚至
   *     把结果交给上层 —— 那正是"取消了却还是换了歌"的 bug 形态。
   *
   * UI 侧不会等它：listen() 的 race 已经被 cancel() 的 reject 解开了，
   * 用户看到的是立刻取消。代价只是那 6 秒的 CPU/内存，以及 Rust 侧
   * 一个跑完就被丢弃的结果。要在 Rust 侧加中断协议需要命令 id + 服务端
   * 支持 + 强杀 parec 子进程时处理僵尸，收益远低于复杂度 —— 记在这里，
   * 别以后有人看到 "aborted" 以为桌面端也真停了。
   */
  async function desktopListen(token) {
    /*
     * token 可选：listen() 会把它的 token 透传进来（一个 op 一个 token）；
     * 直接调用（控制台排障 / 测试）时自己开一个，否则 cancel() 认不到它。
     */
    const op = token || _beginOp();
    const ownsOp = !token;
    const native = g.RippleNative;
    let r;
    try {
      /*
       * 注册"不可中断"标记。条件 _activeToken === op 是必须的：
       * 取消之后立刻重试时，旧的一轮迟到到这里不能把新一轮的句柄改写。
       */
      if (_activeToken === op) _activeStop = null;
      try {
        r = await native.captureAudio();
      } catch (e) {
        /*
         * 桥本身抛异常（IPC 断了 / 命令不存在）—— 这属于「这条通路不可用」，
         * 而不是「采到了但没用」，所以归 unsupported 让上层可以回退。
         * 注意不回退到旧版那种把内部串拼进用户文案的做法。
         */
        if (g.Log) g.Log.add('CAPTURE', 'captureAudio threw: ' + ((e && e.message) || e));
        throw captureError('无法采集系统音频', 'unsupported');
      }
      /* IPC 回来的第一件事：用户可能在这 6 秒里已经点了取消 */
      _throwIfCancelled(op);
      if (!r || !r.ok) {
        const kind = (r && r.kind) || 'unknown';
        /*
         * detail 只进日志，不进用户可见文案 —— 里面是 "parec: ..." 这类
         * 诊断串，用户看不懂。这一点与项目一贯的「诊断信息归日志」一致。
         */
        if (g.Log) g.Log.add('CAPTURE', 'desktop capture failed: ' + kind + ' | ' + (r && r.detail));
        if (kind === 'unsupported') {
          throw captureError('这台机器不支持系统环回，且没有可用麦克风', 'unsupported');
        }
        if (kind === 'tool-missing') {
          throw captureError('缺少录音工具（Linux 需要 pulseaudio-utils）', 'tool-missing');
        }
        if (kind === 'timeout') throw captureError('采集超时', 'timeout');
        if (kind === 'no-data') throw captureError('没有采集到音频', 'no-data');
        throw captureError('无法采集系统音频', kind);
      }
      /*
       * silent = 设备打开了但全是静音，通常是「没在放歌」。
       * 这就是用户上一轮遇到的场景：手机/电脑没输出声音，却点了识曲。
       * 单独给文案，比笼统的「没识别出来」有用得多。
       *
       * kind 记成 silent 而不是 no-data：这两者用户的动作不同 ——
       * silent 要「先播放一首歌」，no-data 要「检查设备/权限」。
       * 而且 silent **不该**回退麦克风（见 listen() 里的 retryable 判据）。
       */
      if (r.silent) throw captureError('没有正在播放的音频', 'silent');

      /* s16le base64 → 48000 个 8 kHz 采样点（ExtractQueryFP 要的输入） */
      const bin = g.atob(r.pcm);
      /*
       * 长度契约必须显式校验（1.4.0 审查 M-5 的测试暴露出来的洞）。
       *
       * Rust 侧保证输出 96000 字节 = 48000 个 s16 样本 = 8000Hz × 6s。
       * 万一桥给的比这短（版本不匹配 / IPC 截断），下面的循环会读到
       * 越界位置 —— `charCodeAt` 越界返回 NaN，`(NaN<<8)|NaN` 恰好等于 0，
       * 于是**静默补零**，得到一个「格式合规但内容错误」的指纹，
       * 上游永远回 noMatchReason:10，而日志里一条线索都没有。
       *
       * 宁可在这里明确失败，也不要让用户反复重试一个必然失败的东西。
       * 允许长于契约（多余的截掉，兼容以后 Rust 侧加长采样），
       * 但短了必须报错。
       */
      if (bin.length < SAMPLE_COUNT * 2) {
        if (g.Log) g.Log.add('CAPTURE', 'pcm too short: ' + bin.length + ' < ' + SAMPLE_COUNT * 2);
        throw captureError('采集到的音频为空', 'no-data');
      }
      const f32 = new Float32Array(SAMPLE_COUNT);
      for (let i = 0; i < SAMPLE_COUNT; i++) {
        /*
         * s16 小端：低字节在前。atob 给的是 Latin-1 码点，
         * charCodeAt 取 0..255，正好就是字节值。
         * 除以 32768 归一化 —— ExtractQueryFP 吃的是 [-1,1] 的 Float32。
         */
        const lo = bin.charCodeAt(i * 2);
        const hi = bin.charCodeAt(i * 2 + 1);
        let v = (hi << 8) | lo;
        if (v >= 0x8000) v -= 0x10000;   // 补码转有符号
        f32[i] = v / 32768;
      }

      const mod = g.RippleAFP.createBuffer();
      await _waitRuntime(mod);
      _throwIfCancelled(op);
      const fp = mod.ExtractQueryFP(f32.buffer);
      const i8 = new Int8Array(fp.size());
      for (let k = 0; k < fp.size(); k++) i8[k] = fp.get(k);
      if (i8.length === 0) throw new Error('指纹生成失败（长度 0）');

      return {
        rawdata: _toBase64(new Uint8Array(i8.buffer)),
        duration: SAMPLE_SECONDS,
        source: r.source || 'desktop',
      };
    } finally {
      if (ownsOp) _endOp(op);
    }
  }

  /**
   * 网页 / APK 的麦克风采集路径。
   *
   * 这条路径在 Android 上是主力（Rust 侧没有 captureAudio），
   * 在 Windows 桌面端是环回失败后的兜底。
   *
   * # 取消（1.5.3）：这里必须**真的**能把麦克风放下
   *
   * 这条链路上取消有两种到达时机，处理方式完全不同（两个都要治）：
   *
   *   ① 已经拿到 stream（在采集 / 算指纹阶段取消）—— 直接把 track 全
   *      `stop()`、断音频图、`close()` ctx。用户看到的麦克风图标当场灭。
   *   ② 还卡在等授权（getUserMedia 悬着 / 系统权限框没人点）—— 此刻
   *      stream 还是 null，没什么可停的；但 authGate 这道闸必须有人
   *      reject，否则 `await authGate` 永远不返回，finally 永远不跑，
   *      这一次的定时器和 AudioContext 就永久挂着。用户的感受是
   *      「点了取消，麦克风灯过一会儿自己亮了」—— 因为 getUserMedia
   *      迟到地 resolve 之后没人打扫（这里复用 N-1 的 aborted 标志，
   *      见下面的 forceRelease）。
   *
   * 幂等由 `released` 标记保证：取消路径的 forceRelease 与 finally 里的
   * forceRelease 会先后碰到同一批对象，**只能有一次真正执行**。
   * 为什么要这么严：`track.stop()` 本身重复调用无害，但
   * `ctx.close()` 之后再去 `disconnect()` 在部分 WebView 上会抛；
   * 更重要的是现有测试断言「成功路径上 stop 恰好被调用 1 次」
   * （tests/recognize.test.js 的 `stream.stoppedCount === 1`）——
   * 释放不幂等会同时踩行为断言和平台兼容两个坑。
   */
  async function webListen(token) {
    /*
     * token 可选：listen() 透传自己的 token（一个 op 一个 token）；
     * 直接调用（测试 / 控制台排障）时自己开一个，这样 webListen()
     * 也能被 cancel() 取消 —— 少了它，「排障时手动调 webListen」这条路
     * 会变成不可取消，排障时最难受的恰恰是卡住的场景。
     */
    const op = token || _beginOp();
    const ownsOp = !token;
    const AC = g.AudioContext || g.webkitAudioContext;
    /*
     * ⚠️ 这个 sampleRate 是整个功能的关键，见文件头第 1 条。
     * 传 8000 时浏览器会带抗混叠滤波重采样；换个值（哪怕 44100 再自己抽点）
     * 指纹就对不上，接口会回 noMatchReason: 10。
     */
    const ctx = new AC({ sampleRate: SAMPLE_RATE });
    let stream = null;
    let source = null;
    let proc = null;
    /*
     * 两个定时器句柄提到 try **外面**：finally 里要清它们，
     * 声明在 try 内部虽然 JS 能访问，但一旦 try 前半段抛错
     * （例如 new AC 就失败）它们会处在 TDZ，finally 里判断会抛
     * ReferenceError 把真正的错误盖掉。
     */
    let capTimer = null;
    let guard30 = null;
    let authTimer = null;
    /*
     * 「这一次采集已经被兜底放弃」的标记（1.4.0 审查 N-1）。
     *
     * 只有一种时序用得上它：授权阶段兜底先 reject → `finally` 已经跑完
     * （那一刻 stream 还是 null，没有 track 可停）→ 而 getUserMedia
     * **过几秒才 resolve**。Promise.race 只认第一个结果，后到的 resolve
     * 没有任何人观察，于是没人 stop 它 —— 麦克风会一直开着录到页面关闭，
     * 用户能看到状态栏的麦克风图标不灭、耗电也上去。
     *
     * 所以兜底触发时先置标记，等 getUserMedia 真把 stream 交出来时
     * 立刻 stop 全部 track 并丢弃（下面给它挂的 then 处理）。
     *
     * 1.5.3 起取消也用同一个标记：取消也是一种「这次采集不要了」，
     * 复用它可以少一条重复路径，也保证迟到的 stream 一定被关掉。
     */
    let aborted = false;
    /*
     * 资源释放的幂等闸（1.5.3 取消）。
     *
     * 取消会**抢先**释放一次（cancel() → _activeStop → forceRelease），
     * 随后内层流程走到 finally 还会再来一次。这个标记保证真正动手的
     * 只有第一次，第二次是干净的 no-op —— 理由见 webListen 的文档：
     * 既为了平台兼容（close 之后 disconnect 会抛），也为了现有那条
     * 「stop 恰好 1 次」的行为断言。
     */
    let released = false;
    /*
     * authGate 的 reject 句柄提到外层：取消时要用它把「等授权」这道闸
     * 当场刹掉，否则 `await authGate` 永远悬着、finally 永远不跑。
     * 提到外层而不是让取消自己 new 一个 race，是为了避免两处竞态。
     */
    let authGateReject = null;
    /*
     * 采集阶段那个 Promise 的 reject 句柄，同样提到外层（1.5.3 取消）。
     *
     * 为什么必须给取消留一条"立刻 reject"的路：采集这 6 秒里取消，
     * 若只靠 forceRelease 释放资源、让 `await done` 继续等下去，
     * 内层会一直到 capTimer（6.6 秒）或 guard30（30 秒）才醒来走去
     * finally —— 释放虽然已经做了，但这一整段时间里这个 async 函数
     * 还挂着，句柄、chunks（约 192KB 音频）都还被闭包持有。
     * 直接 reject 掉能让它当场醒过来收尾，是更干净的取消。
     */
    let captureReject = null;

    /**
     * 一次性释放全部音频资源（幂等）。
     *
     * 顺序刻意是「先断图、再停流、最后关 ctx」：
     *   · 先 disconnect 让 ScriptProcessor 不再被喂数据（否则关 ctx 的瞬间
     *     还可能有一次回调进来，往已经被丢弃的 chunks 里 push）；
     *   · 再 stop track —— 麦克风灯灭，这是用户唯一能看见的副作用；
     *   · 最后 close ctx 释放采样线程。
     * 每一步单独 try/catch：任何一步在某个 WebView 上不支持，都不能
     * 让后面的步骤被跳过（最典型的是 close 抛了就没人停 track →
     * 麦克风一直亮，那才是最糟的失败形态）。
     */
    function forceRelease() {
      if (released) return;
      released = true;
      try { proc && proc.disconnect(); } catch (e) {}
      try { source && source.disconnect(); } catch (e) {}
      try { stream && stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
      try { if (ctx.state !== 'closed') ctx.close(); } catch (e) {}
    }

    try {
      /*
       * 注册强制停止函数（1.5.3）。cancel() 会调它，之后：
       *   · 资源当场释放（含「还在等授权」时把 authGate 刹掉）；
       *   · 这里再抛 kind='aborted' 让内层流程走到 finally 收尾。
       * 注册前先比对 token：取消后立刻重试时，旧的一轮迟到到这里不能
       * 把新一轮的 _activeStop 覆盖掉（那会让新一轮无法取消）。
       */
      if (_activeToken === op) {
        _activeStop = () => {
          /*
           * 置 aborted：万一时序是「取消先到、getUserMedia 后 resolve」，
           * then 里看到 aborted 就会把这个迟到的 stream 当场关掉 ——
           * 否则用户点完取消，过几秒麦克风图标自己亮了。
           */
          aborted = true;
          forceRelease();
          /*
           * 把还在悬着的授权闸 reject 掉。注意用 aborted 这个 kind 而不是
           * no-data：取消不是失败，上层要按它静默处理（不弹「识别失败」）。
           * authGateReject 此时可能是 null（还没走到那一步）—— 那就没什么
           * 可刹的，后面的 _throwIfCancelled 会兜住。
           */
          if (typeof authGateReject === 'function') {
            const rej = authGateReject;
            authGateReject = null;
            try { rej(captureError('识曲已取消', 'aborted')); } catch (e) {}
          }
          /*
           * 同理刹掉「等采集够 6 秒」那道闸：不刹的话 `await done` 会一直
           * 等到 capTimer（6.6 秒）或 guard30（30 秒），这期间整个 async
           * 函数挂着、chunks 里的音频也还被闭包持有。资源已经释放了，
           * 但没有对象的流程要及时醒过来收尾。
           */
          if (typeof captureReject === 'function') {
            const rej = captureReject;
            captureReject = null;
            try { rej(captureError('识曲已取消', 'aborted')); } catch (e) {}
          }
          if (g.Log) g.Log.add('CAPTURE', '识曲取消：已停止采集、断开音频图并关闭 AudioContext');
        };
      }
      /*
       * 必须显式 resume()。
       *
       * AudioContext 的默认状态是 'suspended'（浏览器的自动播放策略），
       * 挂起时 createScriptProcessor 的 onaudioprocess **一次都不触发** ——
       * 表现为「采集了 6 秒，一个样本都没收到」，而没有任何报错。
       *
       * 真实浏览器里点击按钮算是用户手势、通常会自动 running，但：
       *   · 某些 WebView（尤其 Android 7/8 的旧内核）不认这个关联；
       *   · 无头环境 / 自动化测试里必然 suspended。
       * 显式 resume 一次没有副作用（已经 running 时是 no-op）。
       */
      if (typeof ctx.resume === 'function' && ctx.state === 'suspended') {
        /*
         * ⚠️ 不能裸 await：没有用户手势时 resume() 的 Promise **永远不会 settle**
         * （实测：无头环境 / 直接调 listen() 时整个识曲流程会永久挂住，
         * 按钮一直转圈）。真实点击按钮算手势、一般会立刻 resolve，
         * 但 WebView 的内核行为不一致，所以统一加一个短超时 ——
         * resume 不成功也继续往下走，让后面的采集超时给出可读的失败原因，
         * 而不是让 UI 无声地卡死。
         */
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise((res) => setTimeout(res, 800)),
        ]);
      }
      /*
       * ===== 授权阶段兜底：必须装在 getUserMedia **之前** =====
       *
       * 这是 1.4.0 审查 N-1 修的 blocker。旧代码只有一道 30 秒兜底，装在
       * `await getUserMedia` **之后** —— 而 getUserMedia 恰恰是整条链路上
       * 唯一可能永久不 settle 的一步：Android 上它要等
       * `onPermissionRequest` → 系统权限框 → `onRequestPermissionsResult`
       * 三方握手，任一环断了（Activity 重建就足以让它断）就永远挂着。
       *
       * 于是「30 秒后报错」的兜底**从来没被执行过**：Promise 永不 settle，
       * `finally` 永不执行，app.js 的 busy 永远是 true —— 用户看到按钮
       * 永远转圈，没有提示、没有报错、没有超时。比上一版想治的
       * 「转 30 秒才报错」更糟。
       *
       * 修法是把兜底**上移到 getUserMedia 之前**，并且拆成两道：
       *   · 这里这道管「等授权」（30 秒，系统权限框通常 3~10 秒就够）
       *   · 下面 Promise 里那道管「采集」（30 秒，保持原值）
       * 总上限 60 秒。为什么不合并成一道 60 秒：慢机器上采集刚好用掉
       * 29 秒时，一道 30 秒会把「设备正常但采得慢」误判成「麦克风没授权」，
       * 提示把用户引向系统设置 —— 方向完全错了。
       *
       * 为什么不用 `Promise.race([gum, timeoutPromise])` 的写法：
       * race 让「谁先赢」变得隐晦，而这里必须同时处理「输掉的那个
       * 后来才完成」的情况（见 aborted 的注释），显式包一层更看得清。
       *
       * 注意两道兜底的**代码位置**也是需求的一部分，不只是行为：
       * `authTimer = setTimeout(...)` 这一行必须物理地写在
       * `mediaDevices.getUserMedia(` 之前 —— 测试里有一条源码级护栏
       * 直接断言这个顺序。理由不是「同步代码有竞态」（没有），而是
       * 「装的顺序」正是 N-1 出错的那个点：后来有人挪动代码时，
       * 只要把这一行挪到 getUserMedia 后面，护栏立刻红，
       * 而不是等 Android 用户反馈「点了永远转圈」才发现。
       */
      let authResolve = null;
      let authReject = null;
      const authGate = new Promise((resolve, reject) => {
        authResolve = resolve;
        authReject = reject;
        /*
         * 把 reject 句柄也交给外层（1.5.3 取消）：取消发生在「还卡在
         * 等授权」这一段时，必须有人把这道闸刹掉，否则 `await authGate`
         * 永远不返回 —— 内层的 _throwIfCancelled 根本执行不到，
         * finally 也就永远不跑，这一次的 AudioContext 与定时器泄漏。
         */
        authGateReject = reject;
        authTimer = setTimeout(() => {
          /*
           * 先置 aborted 再 reject：这个顺序很重要。reject 会让外层 await
           * 抛错、finally 立刻跑（那里 stream 还是 null，没有 track 可停）；
           * 若 getUserMedia 之后才 resolve，只有靠 aborted 才能认出
           * 「这个 stream 已经没人要了」并当场关掉麦克风。
           */
          aborted = true;
          if (g.Log) g.Log.add('CAPTURE', 'getUserMedia 超过 ' + AUTH_TIMEOUT_MS + 'ms 未返回，放弃本次识曲');
          reject(captureError('没有采集到音频（麦克风可能未授权）', 'no-data'));
        }, AUTH_TIMEOUT_MS);
      });
      g.navigator.mediaDevices.getUserMedia({
        audio: {
          /*
           * 三个都关掉：回声消除 / 降噪 / 自动增益都是**为通话优化**的，
           * 它们会改变频谱形状，而指纹就是频谱特征 —— 开了会让识别率变差。
           * 这在安静环境录手机外放时尤其明显（实测开 AGC 时命中率明显下降）。
           */
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      }).then(
        (s) => {
          try { if (authTimer) clearTimeout(authTimer); } catch (e) {}
          authTimer = null;
          /*
           * aborted 现在有两个来源：授权超时兜底（N-1）与用户取消（1.5.3）。
           * 两者对「迟到的 stream」的处置完全一样：当场关掉、丢弃，且
           * 绝不 authResolve（那个 Promise 已经没人要了，resolve 也没人看，
           * 但把 track 留下就是真的泄漏）。
           */
          if (aborted) {
            /*
             * 兜底已经报错 / 用户已经取消，UI 已经复位了。这个迟到的
             * stream 必须立刻关掉：关掉麦克风是用户能**直接看见**的事情
             * （状态栏图标），一直开着既费电又显得像在偷录。
             */
            try { s.getTracks().forEach((t) => t.stop()); } catch (e) {}
            /*
             * 日志文案必须**保留「兜底之后才 resolve」这个短语**：
             * tests/recognize.test.js 有一条行为测试直接按它匹配（N-1 的
             * 回归护栏）—— 真机上这条分支极难复现，唯一的线索就是这一行
             * 日志，所以护栏锁的是文案本身。1.5.3 加取消时把两种来源并进
             * 同一条日志，改措辞时别把那几个字改掉，否则护栏会红。
             */
            if (g.Log) g.Log.add('CAPTURE', 'getUserMedia 在兜底之后才 resolve（用户取消时同样可能迟到），已丢弃并关闭该 stream');
            return;
          }
          /*
           * 把 stream 存进外层变量再 resolve：取消的 forceRelease() 依赖
           * `stream` 这个闭包变量去 stop track。若只 authResolve 而不存，
           * 会出现「取消发生在 stream 刚拿到、还没赋值给外层」的瞬间 →
           * forceRelease 看到的 stream 是 null → 麦克风不停。
           */
          stream = s;
          authResolve(s);
        },
        (err) => {
          try { if (authTimer) clearTimeout(authTimer); } catch (e) {}
          authTimer = null;
          /*
           * 权限被拒这类错误原样往外抛：它带 name（NotAllowedError /
           * PermissionDeniedError），上层按结构化判据分类，不需要我们
           * 在这里翻成中文文案。
           *
           * 但如果拒绝是**取消导致的**（authGateReject 已被取消路径接管），
           * 这里要改成抛 aborted：用户主动取消不该看到「麦克风未授权」。
           * 判据用 _cancelled(op) 而不是比较错误名 —— 错误名不可靠
           * （不同 WebView 用 NotAllowedError / PermissionDeniedError /
           * AbortError，甚至一个自定义 DOMException）。
           */
          authGateReject = null;
          if (aborted || _cancelled(op)) {
            authReject(captureError('识曲已取消', 'aborted'));
            return;
          }
          authReject(err);
        }
      );
      stream = await authGate;
      authGateReject = null;   /* 闸已过，取消不用再刹它 */
      _throwIfCancelled(op);
      source = ctx.createMediaStreamSource(stream);

      /*
       * 用 ScriptProcessor 而不是 AudioWorklet：
       *   · AudioWorklet 需要单独一个文件 + addModule()，而 Android 的
       *     file:// 下 addModule 对相对路径的解析与 HTTP 不一致（实测各种写法
       *     只成功一种，且不同 WebView 版本不稳定）；
       *   · ScriptProcessor 虽然被标记 deprecated，但三端都稳，且这段代码
       *     只在识曲的 6 秒里跑，性能不是瓶颈。
       * 真要换 AudioWorklet，请先在真机 Android 上验证 file:// 路径解析。
       */
      const chunks = [];
      proc = ctx.createScriptProcessor(4096, 1, 1);
      let collected = 0;

      /*
       * 三个定时器都必须能清理（1.4.0 审查 H-9，N-1 又加了一个）。
       *
       * 旧代码只把「采集上限」那个 timer 存进了局部变量并在成功时
       * clearTimeout，而 30 秒兜底 timer 既没存句柄也没清 ——
       * 成功 resolve 之后它仍在事件队列里躺着，闭包持有 chunks
       * （约 192KB 的已废弃音频）直到 30 秒后才被回收。连续识曲 /
       * 失败重试会同时挂多份，放大低端 WebView 的 GC 压力。
       *
       * 现在三个句柄都在外层作用域，由 finally 统一清理；成功路径上
       * 各自提前 clear 一次（早清一秒就早一秒释放 chunks）。
       */
      /*
       * 采集阶段那个 Promise 的 reject 句柄也提到外层（见 captureReject 的
       * 声明），所以这里**不能**再 `let` 一次 —— 内层声明会遮蔽外层变量，
       * 取消路径读到的永远是 null，"取消后还要再等 6 秒才真正停下"就是
       * 这么来的。这是 1.5.3 实现时实测踩过的坑，改这段时别再重复声明。
       */
      const done = await new Promise((resolve, reject) => {
        captureReject = reject;
        capTimer = setTimeout(() => resolve(true), CAPTURE_MS);
        proc.onaudioprocess = (e) => {
          if (collected >= SAMPLE_COUNT) return;
          const chunk = e.inputBuffer.getChannelData(0);
          chunks.push(new Float32Array(chunk));   // 必须拷一份：inputBuffer 会被复用
          collected += chunk.length;
          if (collected >= SAMPLE_COUNT) {
            clearTimeout(capTimer);
            capTimer = null;
            resolve(true);
          }
        };
        /* 挂上就能开始收；连到 destination 是为了让某些 WebView 真的跑回调 */
        source.connect(proc);
        proc.connect(ctx.destination);
        /*
         * 采集阶段兜底：万一 onaudioprocess 一次都不触发（权限被静默拒、
         * 或 AudioContext 一直是 suspended），30 秒后 reject，
         * 不能让 UI 永远转圈。
         *
         * 注意这道只覆盖「采集」这一段 —— 「等授权」那一段由上面
         * getUserMedia 之前的 authTimer 覆盖，两者不重叠（1.4.0 审查 N-1）。
         * 这里改动时间值时同时改 GUARD_TIMEOUT_MS，别再写裸数字，
         * 否则两个超时会各自漂移、总上限就不再是 60 秒。
         */
        guard30 = setTimeout(
          () => reject(captureError('没有采集到音频（麦克风可能未授权）', 'no-data')),
          GUARD_TIMEOUT_MS
        );
      });
      captureReject = null;   /* 采集已结束，取消不用再刹它 */

      /*
       * 醒过来先看取消：取消可能正好落在「采集刚够 6 秒、而用户的手
       * 同时按下去」那一瞬间 —— 此时 done 是真值，但用户的意思很明确。
       * 不检查就会继续算指纹、把 rawdata 交回上层，也就是"取消了却
       * 还是识别成功并换了歌"，这是最伤人的一种取消失效。
       */
      _throwIfCancelled(op);

      if (!done || collected === 0) throw new Error('没有采集到音频');

      /* 拼成恰好 48000 个点（多的截掉，少的补 0） */
      const buf = new Float32Array(SAMPLE_COUNT);
      let off = 0;
      for (const c of chunks) {
        if (off >= SAMPLE_COUNT) break;
        const n = Math.min(c.length, SAMPLE_COUNT - off);
        buf.set(c.subarray(0, n), off);
        off += n;
      }
      if (off === 0) throw new Error('采集到的音频为空');

      /* 算指纹 */
      const mod = g.RippleAFP.createBuffer();
      await _waitRuntime(mod);
      /* _waitRuntime 最长会等 10 秒（引擎初始化），这期间也可能被取消 */
      _throwIfCancelled(op);
      const fp = mod.ExtractQueryFP(buf.buffer);
      const i8 = new Int8Array(fp.size());
      for (let k = 0; k < fp.size(); k++) i8[k] = fp.get(k);
      if (i8.length === 0) throw new Error('指纹生成失败（长度 0）');

      return {
        rawdata: _toBase64(new Uint8Array(i8.buffer)),
        duration: SAMPLE_SECONDS,
      };
    } finally {
      /*
       * 三个定时器都在这里统一清（H-9 + N-1）。
       * 注意 capTimer / guard30 / authTimer 都声明在 try 外层：Promise
       * 一 settle 就立刻清，不等 finally 也来得及，但这里集中处理更不容易漏。
       *
       * authTimer 是 N-1 新增的那道「等授权」兜底。它必须被清掉的理由和
       * 另外两个不同 —— 另外两个没清只是内存多挂一会儿，而它没清会
       * **真的报一次错**：授权 3 秒就成功了、采集也成功了，函数已经正常
       * return，可 30 秒后那个 timer 照样触发，而那时 Promise 早已 settle，
       * reject 是 no-op，看着无害；但若它触发在**下一次识曲**还没结束时，
       * 就会把上一次的 aborted 置成 true，进而误关下一次的麦克风。
       * 这是「句柄必须清理」在 N-1 之后新增的一条真实理由。
       */
      try { if (capTimer) clearTimeout(capTimer); } catch (e) {}
      try { if (guard30) clearTimeout(guard30); } catch (e) {}
      try { if (authTimer) clearTimeout(authTimer); } catch (e) {}
      /*
       * 无论成败都必须释放：麦克风灯不灭、Context 泄漏都是用户能看见的。
       *
       * 1.5.3 起改成走 forceRelease()：取消路径已经用同一个函数释放过
       * 一次，靠 `released` 标记保证真正执行的只有一次。这里依旧要调 ——
       * 正常成功 / 正常失败的路径没有取消，得由 finally 来释放；
       * 而重复调用是干净的 no-op（这也守住了测试里「stop 恰好 1 次」
       * 的行为断言）。
       */
      forceRelease();
      /* 直接调用（无外层 token）时自己归还句柄；listen() 那一层会自己 _endOp */
      if (ownsOp) _endOp(op);
    }
  }

  /**
   * 等 Emscripten runtime 就绪。
   *
   * 为什么要等：createBuffer() 同步返回 Module 对象，但 wasm 实例化是异步的，
   * 就绪前 ExtractQueryFP 不存在（表现为 TypeError: not a function）。
   * 轮询而不是用 onRuntimeInitialized，是因为后者在「已经就绪」之后
   * 再赋值就永远不会触发了 —— 第二次识曲必然卡死（实测）。
   */
  function _waitRuntime(mod, timeoutMs) {
    const limit = timeoutMs || 10000;
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        if (typeof mod.ExtractQueryFP === 'function') return resolve();
        if (Date.now() - t0 > limit) return reject(new Error('指纹引擎初始化超时'));
        setTimeout(tick, 100);
      };
      tick();
    });
  }

  g.Recognize = {
    available,
    listen,
    /*
     * 取消进行中的识曲（1.5.3 新功能①）。语义见 cancel() 的文档：
     *   · 有识曲在跑 → 强制停止采集、让 listen() 以 kind='aborted' reject，返回 true；
     *   · 没在跑 / 已取消过 → 返回 false，不抛、无副作用；
     *   · 可重复调用。
     * 放在 listen 旁边是刻意的：调用方永远成对使用这两个（点一次开始、
     * 再点一次取消），导出位置挨着能提醒这一点。
     */
    cancel,
    /*
     * 两个具体路径也导出去：
     *   · 测试要能单独验；
     *   · 排障时能在控制台直接分别调用，看是哪一路坏
     *     （`Recognize.desktopListen()` / `Recognize.webListen()`）。
     * 注意它们签名多了可选的 token（listen 内部透传用），不传时自己
     * 开一个 —— 也就是说直接在控制台调 webListen() 之后
     * `Recognize.cancel()` 同样能取消它。
     */
    desktopListen,
    webListen,
    engineReady,
    inputReady,
    desktopCaptureReady,
    SAMPLE_SECONDS,
  };
})(typeof window !== 'undefined' ? window : globalThis);
