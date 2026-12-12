/* ============================================================
   网易云客户端（真接口）
   · APK 内：window.RippleNative.netease(cmd, params, cbId)
     —— Java 侧做 weapi 加密 + 带登录 cookie
   · 浏览器内：POST 到本地 server.js 的 /ncm/<cmd>
     —— server.js 同样实现 weapi，行为一致
   老接口（/api/search/get 明文）已不再使用。
   ============================================================ */
(function (g) {
  const LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
  /*
   * 扫码登录的四个状态码 —— 「状态码名单」的唯一来源。
   *
   * 800 过期 / 801 待扫码 / 802 待确认 / 803 授权成功
   *
   * 这张表同时被 _callOnce 的白名单和 app.js 的扫码状态机消费（走
   * `Netease.QR_STATES` 导出）。历史上 1.3.0 把 803 漏在白名单外，
   * 导致成功分支永不可达，所以这里刻意做成单一常量而不是各写一遍。
   */
  const QR_STATES = { EXPIRED: 800, WAITING: 801, SCANNED: 802, SUCCESS: 803 };
  const QR_STATE_CODES = [QR_STATES.EXPIRED, QR_STATES.WAITING, QR_STATES.SCANNED, QR_STATES.SUCCESS];
  const _pending = new Map();
  /* 审查 3.1：在飞请求去重表（key = 命令+参数签名，value = Promise） */
  const _inflight = new Map();
  let _seq = 0;
  /*
   * 无主回调的计数器与「逐条记」的上限。
   *
   * 上限取 5：排障时能看到「确实有迟到回调、id 是什么」就够，
   * 再多就只是噪音（正常情况下一条都不该有，见 __rippleNativeResult 的注释）。
   */
  const _noOwner = { count: 0, LIMIT: 5 };

  /* ---- 原生回调入口（Java → JS） ---- */
  g.__rippleNativeResult = function (id, text) {
    const done = _pending.get(id);
    if (!done) {
      /*
       * 无主回调：JS 侧已经超时（pending 被删）之后，原生才把结果送回来。
       *
       * 这类迟到结果的典型场景就是扫码登录 —— 用户在 180 秒末尾扫码成功，
       * 原生侧正常写完 cookie 并回调，而这里直接 return，用户看到的
       * 最后一条信息是「登录超时」。以前这里连日志都没有，排查时完全
       * 看不出「其实成功了，只是没人接」。
       *
       * ===== 为什么现在只记前几条 =====
       *
       * 桌面端 1.3.9 之前把回调**广播给所有 webview**（H-12 的中间形态），
       * 于是每条命令都会在另一个窗口留下一条无主回调 —— 本机实测一份
       * 30 秒的启动日志里有 13 条，而真正的错误只有几行。桌面端现在已经
       * 改成「只回给发起命令的那个 webview」（见 main.rs 的 H-12 注释），
       * 正常路径不会再有这种噪音。
       *
       * 但这条日志仍然要留着：它**唯一的价值**是证明「原生其实成功了、
       * 只是前端等不及了」这个事实。为了既保住这个价值、又不再淹没
       * 真实错误，只在前几次记，之后汇总成一条计数。
       *
       * 记日志而不是抛错：回调入口在原生桥的调用栈里，抛错会污染
       * 原生侧的返回流程，而这个事实只需要可查。
       */
      _noOwner.count++;
      try {
        if (g.Log) {
          if (_noOwner.count <= _noOwner.LIMIT) {
            g.Log.add('API', '收到无主回调（可能已超时）: ' + id);
          } else if (_noOwner.count === _noOwner.LIMIT + 1) {
            /*
             * 这一行刻意写成单条字面量、不在调用处拼数字。
             * 理由不是风格：i18n 测试的「日志调用豁免」是按
             * `Log.xxx(` 与字符串字面量之间的**源码距离**判定的，
             * 中间塞进 `+ _noOwner.LIMIT +` 会让后半句落到豁免窗口之外，
             * 于是它被当成「漏翻的界面文案」抓出来（本轮实测过一次）。
             * 数字本来也不需要精确到日志里 —— 上限是个常量。
             */
            g.Log.add('API', '无主回调超过上限，后续只计数不再逐条记');
          }
        }
      } catch (e) {}
      return;
    }
    _pending.delete(id);
    done(text);
  };

  /*
   * H-8：超时按命令给，不能一刀切 22 秒。
   *
   * 背景：Java 侧 connect 12s + read 18s，单次请求最坏 30 秒；
   * 而 `status` 在原生里是 **4 次串行请求**（profile / vip / level / like）。
   * 于是网络稍差时 `status` 必然撞上 22 秒的 JS 超时，
   * refreshAccount() 又把错误吞掉 → 账号卡片误显示「未登录网易云」，
   * 用户明明登录着却看到没登录。
   *
   * 现在按命令的可预期耗时给预算：串行越多给得越宽。
   * 单请求的（song_url / search 等）反而可以收紧，让失败更快反馈。
   *
   * 覆盖范围要跟着「失败代价」走，不能只挑几个写死：走默认 22 秒的命令一旦
   * 比默认值慢，用户就会看到一次假的「请求超时」，而这类失败又常常被上层
   * 吞掉（静默变成空列表 / 空面板），现场只留下「点开什么都没发生」。
   * 所以凡是耗时明显不同于单请求的命令都单独列出来，理由写在行尾。
   */
  const CALL_TIMEOUT = {
    status: 60000,        // 4 次串行
    login: 45000,
    playlist: 30000,      // 歌单详情连 tracks 一起取，体积大
    playlist_tracks: 30000,
    heart_mode: 30000,    // 服务端要按口味现算一遍推荐，比普通读慢
    comments: 25000,
    song_url: 25000,
    song_detail: 22000,
    search: 20000,
    lyric: 18000,
    hot_search: 15000,
    comment_add: 15000,   // 写操作：失败要尽快反馈，别让「正在发表…」一直转
    comment_reply: 15000, // 同上；回复也是写操作
    comment_floor: 20000, // 楼层列表：一页最多 20 条，但带用户资料，比主评论接口重一点
  };
  const DEFAULT_TIMEOUT = 22000;
  function timeoutOf(cmd) {
    return CALL_TIMEOUT[cmd] || DEFAULT_TIMEOUT;
  }

  function nativeCall(cmd, params) {
    const N = g.RippleNative;
    return new Promise((res, rej) => {
      const id = 'n' + (++_seq);
      const timer = setTimeout(() => {
        _pending.delete(id);
        rej(new Error('请求超时（' + cmd + '）'));
      }, timeoutOf(cmd));
      _pending.set(id, (text) => { clearTimeout(timer); res(text); });
      try {
        N.netease(cmd, JSON.stringify(params || {}), id);
      } catch (e) {
        clearTimeout(timer);
        _pending.delete(id);
        rej(e);
      }
    });
  }

  /*
   * server.js 的 /ncm/ 需要 X-Ripple-Token（同源托管时由服务端注入 index.html）。
   * 拿不到 token 时不带这个头 —— 老版本服务端不认识它，照样能用；
   * 新版本服务端会返回 401，这里再给出可读的提示。
   */
  function proxyCall(cmd, params) {
    return new Promise((res, rej) => {
      const t0 = Date.now();
      const headers = { 'Content-Type': 'application/json' };
      const tk = g.RIPPLE_TOKEN;
      if (tk) headers['X-Ripple-Token'] = tk;
      /* 浏览器模式下接口偶尔挂住会让 UI 一直停在「搜索中…」，加个超时 */
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      /* H-8：与原生侧同一套预算，避免两边不一致导致「一边超时一边还在跑」 */
      const timer = ac ? setTimeout(() => ac.abort(), timeoutOf(cmd)) : 0;
      fetch((Netease.base || '') + '/ncm/' + cmd, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(params || {}),
        signal: ac ? ac.signal : undefined,
      })
        .then((r) => {
          clearTimeout(timer);
          if (r.ok) return r.text();
          if (r.status === 401) throw new Error('接口需要令牌（请用最新 server.js 打开本页）');
          throw new Error('HTTP ' + r.status);
        })
        .then((t) => { clearTimeout(timer); res(t); })
        .catch((e) => {
          clearTimeout(timer);
          /*
           * 离线与「服务端不可达」要能区分开。
           *
           * 浏览器模式下 fetch 失败一律是 TypeError: Failed to fetch ——
           * 断网、server.js 没起、地址填错，三者提示完全一样，用户只能瞎猜。
           * navigator.onLine === false 时直接说是离线：这不是「接口坏了」，
           * 提示的措辞要把用户往「检查网络」而不是「重装 server.js」上带。
           * 注意 onLine 只有明确的 false 才可信（true 也可能实际上不通），
           * 所以只用于离线这一支，其余仍按原样报错。
           */
          const offline = g.navigator && g.navigator.onLine === false;
          const reason = e && e.name === 'AbortError' ? '接口超时' : (offline ? '当前处于离线状态' : e.message);
          rej(new Error(reason + ' · ' + (Date.now() - t0) + 'ms'));
        });
    });
  }

  function cover(url, size) {
    if (!url) return '';
    let u = url.replace(/^http:/, 'https:');
    if (u.includes('126.net')) {
      u = u.split('?')[0] + '?param=' + (size || 500) + 'y' + (size || 500);
    }
    return u;
  }

  const Netease = {
    base: '',
    _profile: null,
    /*
     * 当前登录用户的 uid 与「自己的第一个歌单 ID」缓存。
     *
     * uid 在登录/刷新账号时写入；歌单 ID 由 heartMode 懒加载并缓存 5 分钟
     *（心动模式需要一个**真实**歌单 ID，传 0 上游会回「歌单不存在」）。
     */
    _uid: '',
    _ownPlId: '',
    _ownPlAt: 0,

    get nativeOn() {
      const N = g.RippleNative;
      return !!(N && typeof N.netease === 'function');
    },
    get mode() {
      if (this.nativeOn) return 'native';
      if (this.base) return 'proxy';
      // 浏览器里由 server.js 托管时，同源 /ncm/* 就是代理（不用手填地址）
      if (/^https?:$/.test(location.protocol)) return 'proxy';
      return 'none';
    },
    get ready() {
      return this.mode !== 'none';
    },
    get loggedIn() {
      return !!(this._profile && this._profile.userId);
    },
    get profile() {
      return this._profile;
    },

    setBase(b) {
      this.base = (b || '').trim().replace(/\/+$/, '');
    },

    level(i) {
      return LEVELS[Math.max(0, Math.min(4, i || 0))] || 'exhigh';
    },

    /** 唯一的请求出口：命令名 + 对象参数 → JSON */
    /**
     * 发一条命令。
     *
     * 审查 3.1：以前没有任何 in-flight 去重 —— `_pending` 只是 id→Promise 的
     * 一一映射，同一命令并发 5 次就真的打 5 次请求。
     * 用户连点同一首歌、或者列表快速滚动触发的重复加载，都会成倍放大请求量
     * （网易云对频率敏感，成倍请求容易触发风控）。
     *
     * 现在按「命令 + 参数签名」缓存**在飞**的 Promise：
     * 相同请求在它返回之前再发起，直接复用同一个 Promise，不重复打网络。
     * 请求结束后立刻从缓存里删掉 —— 这是去重，不是缓存，下次调用仍会真的请求。
     *
     * ⚠️ 注释以前写"写操作（点赞、发评论）不经过 call()" —— 那是**错的**，
     * 它们在实现里确实走 call()。去重套在写操作上会带来真实问题：
     * 用户手抖连点两次「赞」，第二次直接复用第一次的 Promise，
     * 看起来正确；但如果两次是「赞 → 取消赞」，签名不同不会合并，
     * 而同一秒内的两次「赞」本来就该只发一次 —— 所以合并其实是对的。
     * 真正需要区分的是「必须逐次送达」的写（如发评论），这里用
     * opts.noDedupe 显式跳过，注释同步改成与实现一致。
     */
    async call(cmd, params, opts) {
      if (this.mode === 'none') throw new Error('在线功能未启用');
      const noDedupe = !!(opts && opts.noDedupe);
      let sig = '';
      if (!noDedupe) {
        try { sig = cmd + '|' + JSON.stringify(params || {}); } catch (e) { sig = ''; }
      }
      if (sig && _inflight.has(sig)) return _inflight.get(sig);
      const task = this._callOnce(cmd, params);
      if (sig) {
        _inflight.set(sig, task);
        /* finally 里删掉：无论成功失败，下一次调用都应重新请求 */
        task.catch(() => {}).then(() => { _inflight.delete(sig); });
      }
      return task;
    },

    async _callOnce(cmd, params) {
      const text = this.mode === 'native'
        ? await nativeCall(cmd, params)
        : await proxyCall(cmd, params);
      if (!text) throw new Error('空响应');
      let json;
      try {
        json = JSON.parse(text);
      } catch (e) {
        if (/^\s*</.test(text)) throw new Error('接口返回了 HTML（可能被风控拦截）');
        throw new Error('返回内容不是 JSON');
      }
      /*
       * 审查 3.3：code 可能是字符串（"301"），严格 !== 会漏判，
       * 于是 301 被当成成功，全 App 继续认为「已登录」。
       * 这里统一转成数字再比。
       *
       * M-02：光有上面的归一化还不够 —— 旧条件是
       *   `if (json && codeNum && codeNum !== 200 && ...)`
       * json 为 null 时整句直接为假 → return null，上层 r.profile / r.data
       * 才炸成 TypeError "Cannot read properties of null"，日志里看不出
       * 是接口出了问题；上游回 {"code":0} 时 codeNum=0 也是假值，
       * 一样被当成功放行。
       * 现在先确认「是对象」、再确认「code 是可识别的成功码」，
       * 两件不同的事分开判，异常响应在源头就变成一句能读懂的错。
       * 上游 weapi 的响应一律带 code，缺失/非数字只可能是风控页、
       * 代理改写或响应被截断，按失败处理比静默放行安全。
       */
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        if (g.Log) {
          try { g.Log.err('API', new Error('响应格式异常'), cmd + ' 非 JSON 对象: ' + String(text).slice(0, 120)); } catch (e) {}
        }
        throw new Error('接口响应格式异常（' + cmd + '）');
      }
      const codeNum = json.code == null ? NaN : Number(json.code);
      /*
       * 200 = 正常；800/801/802/803 是扫码登录的状态码，都不是错误。
       *
       * 800 二维码过期 / 801 待扫码 / 802 待确认 / 803 授权成功
       *
       * 803 必须在这里 —— app.js 的扫码状态机等 `code === 803` 才进成功分支，
       * 漏了它这个分支永不可达，控制流直接落进 catch 被当成网络抖动重试，
       * 表现是「手机上点了确认、界面一直转圈、最后报二维码过期」（登录其实已成功）。
       * 用命名常量而不是散落的字面量，是为了让「状态码名单」只有一份。
       */
      const codeOk = codeNum === 200 || QR_STATE_CODES.indexOf(codeNum) >= 0;
      if (!codeOk) {
        const msg = json.message || json.msg
          || (Number.isFinite(codeNum) ? '错误码 ' + codeNum : '接口未返回 code（' + cmd + '）');
        /*
         * 301 = 未登录。这里必须用上面归一化过的 codeNum，不能再用
         * json.code —— 上游返回字符串 "301" 时严格比较会漏判，
         * 抛出去的就是普通 Error('错误码 301')，没有 needLogin 标记，
         * 上层 e.needLogin 分支不生效，用户看到「错误码 301」
         * 而不是「需要登录网易云账号」。
         */
        if (codeNum === 301) {
          const err = new Error('需要登录网易云账号');
          err.needLogin = true;
          throw err;
        }
        throw new Error(msg);
      }
      return json;
    },

    /* ================= 账号 ================= */

    async status() {
      const r = await this.call('status', {});
      const p = r.profile;
      const extra = r._extra || {};
      const vip = extra.vip && extra.vip.data ? extra.vip.data : null;
      /*
       * 顺手把 uid 缓存下来：心动模式需要一个真实歌单 ID，
       * 而取歌单要 uid。登录态变化时这个值要跟着更新/清空，
       * 所以写在同一个地方（status 是账号状态的唯一刷新入口）。
       */
      this._uid = p && p.userId ? String(p.userId) : '';
      this._profile = p
        ? {
            userId: p.userId,
            nickname: p.nickname,
            avatar: cover(p.avatarUrl, 200),
            background: cover(p.backgroundUrl, 800),
            signature: p.signature || '',
            level: (extra.level && extra.level.data && extra.level.data.level) || 0,
            vip: !!(vip && vip.redVipLevel > 0),
            vipLevel: (vip && vip.redVipLevel) || 0,
            vipIcon: vip && vip.redVipLevelIcon ? String(vip.redVipLevelIcon).replace(/^http:/, 'https:') : '',
            vipUntil: (vip && vip.associator && vip.associator.expireTime) || 0,
            likeIds: (extra.like && extra.like.ids) || [],
          }
        : null;
      return this._profile;
    },

    /**
     * 打开官方登录页
     * @param mode 'phone' 手机号登录 | 'qr' 扫码登录
     */
    /*
     * 审查 AND-02：`login()` / `loginCancel()` 已删除。
     *
     * 这两个方法走的是「内嵌 WebView 登录页」那条链：
     *   login()       → RippleNative.login(mode, cbId)  → MainActivity.openLogin()
     *   loginCancel() → RippleNative.loginClose()       → MainActivity.closeLogin()
     *
     * 1.3.0 起三端统一走扫码登录（见 app.js 的 chooseLoginMode / startQrLogin），
     * 用的是普通命令通道 login_qr_key / login_qr_check，完全不经过这里。
     * 而 `Netease.login()` 全目录 grep **零调用方** —— 删掉后 Java 侧那 350 行
     * 也已同步移除，前后端不会再出现「一边说在用、一边说不用」的矛盾。
     *
     * 如果将来要恢复内嵌登录，正确做法是连 UI 入口一起加回来。
     */

    async logout() {
      try { await this.call('logout', {}); } catch (e) {}
      this._profile = null;
      /* uid 与歌单缓存属于上一个账号，必须一起清掉 */
      this._uid = '';
      this._ownPlId = '';
      this._ownPlAt = 0;
    },

    /* ================= 音乐数据 ================= */

    /**
     * 把上游列表映射成曲目列表，并丢掉无法映射的项。
     *
     * 为什么要有这个助手：mapSong 对 null/非对象返回 null（见它的注释），
     * 而下面十几个调用点原本都是裸 `.map((s) => this.mapSong(s))` ——
     * 那会把 null 留在数组里，上层拿到空对象后表现为「列表里有一行空白」。
     * 统一走这里，过滤规则只有一处，不会有人忘。
     *
     * @param {Array} arr 上游原始数组（可能含 null / 非对象）
     * @param {(x:any)=>any} [pick] 取真正的歌曲对象（如 x.songInfo || x.song || x）
     */
    mapSongs(arr, pick) {
      if (!Array.isArray(arr)) return [];
      const out = [];
      /* 缺 id 的条目数，循环结束后记一条日志（见下面那段说明） */
      let dropped = 0;
      for (const x of arr) {
        /* 先挡掉非对象：pick 回调里会直接写 x.songInfo，
           对 null 调用就是 TypeError（测试用真实源码跑这条路径时抓到了） */
        if (!x || typeof x !== 'object') continue;
        const raw = pick ? pick(x) : x;
        const t = this.mapSong(raw);
        /*
         * ⚠️ 判据必须是「有没有 id」，不能写 if (t && t.neId)（审查 1.3.8 的 H-6）：
         *   · 0 是**假值** —— 上游 id: 0 的条目（版权受限占位项、
         *     下架条目、部分榜单的空壳项）会被整条静默丢掉，
         *     列表少一行且不报错、不打日志，只表现为「搜索结果少一条」；
         *   · null / undefined / 空串 才是「真的映射不出 id」，该丢。
         * 所以显式排除 nullish 与空串，其余（含 0）全部保留。
         * 有项被丢时记一条日志：宁可日志多一点，也不要让「少了一行」无从查起。
         */
        if (t && t.neId !== undefined && t.neId !== null && t.neId !== '') {
          out.push(t);
        } else {
          dropped++;
        }
      }
      if (dropped) {
        try { if (typeof Log !== 'undefined' && Log && Log.add) Log.add('NCM', 'mapSongs dropped ' + dropped + ' item(s) without id'); } catch (e) {}
      }
      return out;
    },

    mapSong(s) {
      /*
       * 防御：上游返回的列表里**可能夹着 null / 非对象**（下架歌曲、
       * 版权受限的占位项、接口偶发的空元素）。而 mapSong 是 30 处调用点
       * 共用的映射器，它一旦在这里抛 TypeError，整个 .map() 就中断 ——
       * 上层表现出来是「这张歌单/这个搜索结果整页空」，
       * 而日志里只有一句读不到上下文的 'Cannot read properties of null'。
       *
       * 测试（tests/heartmode.test.js）用真实源码跑这条路径时抓到了它：
       * data 里混一个 null 就直接崩。这里返回 null 让调用方的
       * .filter(Boolean) 把它丢掉，与 heartMode 现有的过滤约定一致。
       */
      if (!s || typeof s !== 'object') return null;
      /*
       * 没有 id 的条目直接判为「映射不出来」，返回 null 让调用方丢掉。
       *
       * 以前这里不判，于是 s.id 缺失时产出 id: 'ne_undefined' —— 一个
       * 看起来完全合法、实际永远查不到音源的假 id（比返回 null 更危险：
       * 它会让曲目进队列、进喜欢列表，点播放才失败，而且日志里根本
       * 看不出是「上游没给 id」）。判据用 == null 同时挡掉 undefined 与 null；
       * id: 0 是合法值，必须保留（见 mapSongs 里 H-6 的说明）。
       */
      if (s.id === undefined || s.id === null || s.id === '') return null;
      const ar = s.ar || s.artists || [];
      const al = s.al || s.album || {};
      const dt = s.dt || s.duration || 0;
      const priv = s.privilege || {};
      const fee = s.fee;
      const maxBr = priv.maxbr || 0;
      return {
        id: 'ne_' + s.id,
        source: 'online',
        neId: s.id,
        title: s.name || '未知曲目',
        artist: ar.map((a) => a.name).filter(Boolean).join(' / ') || '未知艺人',
        album: al.name || '',
        /*
         * 1.4.1：把专辑 id 与歌手 id 留在曲目对象上，供「歌曲详情」面板取简介。
         *
         * 以前不留这两个 id，于是详情面板只能显示歌名/歌手/专辑/时长 ——
         * 拿不到简介不是「没做 UI」，而是**链路上根本没带 id**，
         * 面板即使想查也无从查起。留着它们不影响任何既有逻辑（纯新增字段），
         * 而且 mapSong 是 30 处调用点共用的映射器，一次补齐就处处可用。
         *
         * al.id / a.id 缺失时留 0，让上层用 falsy 判断「取不到简介」，
         * 而不是拿 undefined 去拼请求（那会打出 .../album/undefined 这种脏请求）。
         */
        albumId: typeof al.id === 'number' ? al.id : 0,
        artistIds: ar.map((a) => a.id).filter((x) => typeof x === 'number'),
        duration: Math.round(dt / 1000),
        cover: cover(al.picUrl || '', 500),
        format: maxBr >= 999000 ? 'Hi-Res' : maxBr >= 320000 ? 'MP3' : 'AAC',
        maxBr: maxBr,
        fee: fee,
        vip: fee === 1 || fee === 4,
        privilege: priv,
      };
    },

    /**
     * 歌单映射。
     *
     * ⚠️ 必须有 null 防御（审查 1.3.8 的 M-4）：这里被 3 处裸 .map 直接调用，
     * 上游列表里混一个 null（下架歌单、占位项、接口偶发空元素）就会抛
     * TypeError，而 .map 一旦中断，整块推荐歌单 / 排行榜 / 我的歌单**全空**，
     * 异常还被上层 catch 吞掉、错误提示也不显示 —— 用户只看到「这里没内容」。
     * 返回 null 让调用方用 mapPlaylists() 过滤掉，与 mapSongs 的约定一致。
     */
    mapPlaylist(p) {
      if (!p || typeof p !== 'object') return null;
      /* 没有 id 的歌单同样映射不出来（'pl_undefined' 是个查不到的假 id） */
      if (p.id === undefined || p.id === null || p.id === '') return null;
      return {
        id: 'pl_' + p.id,
        plId: p.id,
        title: p.name,
        sub: (p.trackCount || p.playCount || 0) + ' 首',
        cover: cover(p.coverImgUrl || p.picUrl, 600),
        /*
         * 1.6.0 修 H-6：上游 `user/playlist` 返回的是「我创建的 + 我收藏的」全集。
         * 歌单排序（`playlist/order/update`）只接受**本人创建歌单的全量 id**，
         * 混入收藏 id 会被上游拒绝 —— 所以排序必须能区分这两类。
         * `kind` 是给人看的展示文案（还会被翻译），不能拿它当判据。
         */
        subscribed: !!p.subscribed,
        kind: p.subscribed ? '收藏' : '歌单',
        playCount: p.playCount,
        tracks: null,
      };
    },

    /**
     * 歌单列表的统一入口：与 mapSongs 同构，过滤掉映射不出来的项。
     *
     * 三个调用点（搜索歌单 / 推荐歌单 / 我的歌单）以前各写一句裸
     * `.map((p) => this.mapPlaylist(p))` —— 上游混一个 null 就整块空掉（M-4）。
     * 统一到这里之后，过滤规则只有一处，谁也不会忘。
     */
    mapPlaylists(arr) {
      if (!Array.isArray(arr)) return [];
      const out = [];
      for (const p of arr) {
        const t = this.mapPlaylist(p);
        if (t) out.push(t);
      }
      return out;
    },

    async searchSongs(kw, limit = 30, offset = 0) {
      const r = await this.call('search', { keywords: kw, type: 1, limit, offset });
      const songs = (r.result && r.result.songs) || [];
      return { total: (r.result && r.result.songCount) || songs.length, list: this.mapSongs(songs) };
    },

    async searchPlaylists(kw, limit = 20, offset = 0) {
      const r = await this.call('search', { keywords: kw, type: 1000, limit, offset });
      const pls = (r.result && r.result.playlists) || [];
      return { total: (r.result && r.result.playlistCount) || pls.length, list: this.mapPlaylists(pls) };
    },

    /**
     * 搜索歌手（type=100）。
     *
     * ===== 为什么必须加这一条（1.6.0）=====
     * 1.6.0 加了歌手页，但**搜索里根本搜不到歌手** —— 搜索结果只有
     * 歌单（type=1000）和单曲（type=1）两块。于是歌手页唯一的入口
     * 只剩「歌曲行副行里的歌手名」，用户搜「周杰伦」看到的是一堆歌，
     * 想要「周杰伦这个人」的页面就得先播一首、或从列表里找。
     * 那条入口在真机上几乎不可发现，等于 1.6.0 加的整个歌手页白做。
     *
     * 实测（本机，2026-12-12）：`search?type=100` 返回
     *   { result: { artistCount: 6, artists: [{ id, name, picUrl,
     *     albumSize, musicSize, alias, ... }] } }
     * 匿名可读，不需要登录。
     *
     * 字段映射只取本 App 用得上的四个：id / 名字 / 头像 / 专辑数歌曲数。
     * alias（英文名、曾用名）拼在名字后面，因为搜「Jay Chou」命中的
     * 歌手如果只显示「周杰伦」，用户会怀疑搜错了。
     */
    async searchArtists(kw, limit = 10, offset = 0) {
      const r = await this.call('search', { keywords: kw, type: 100, limit, offset });
      const arr = (r.result && r.result.artists) || [];
      const list = [];
      for (const a of arr) {
        /* 与 mapSong / mapPlaylist 同一约定：映射不出来的返回 null 并过滤掉 */
        if (!a || typeof a !== 'object') continue;
        if (a.id === undefined || a.id === null || a.id === '') continue;
        const alias = Array.isArray(a.alias) ? a.alias.filter(Boolean) : [];
        list.push({
          id: a.id,
          name: a.name || '',
          /* alias 只取第一个：多的会挤爆副行，而且第二个通常是日文/韩文名 */
          alias: alias[0] || '',
          cover: cover(a.picUrl || a.img1v1Url || '', 300),
          albumSize: a.albumSize || 0,
          musicSize: a.musicSize || 0,
        });
      }
      return {
        total: (r.result && r.result.artistCount) || list.length,
        list,
      };
    },

    async songDetail(ids) {
      if (!ids || !ids.length) return [];
      const r = await this.call('song_detail', { ids: ids.join(',') });
      return this.mapSongs(r.songs);
    },

    /**
     * 专辑详情（1.4.1）。目前只为「歌曲详情」面板取简介与发行信息。
     *
     * 为什么单独一条命令、而不是塞进 song_detail：`v3/song/detail` 返回的
     * al 对象只有 id/name/picUrl，**没有** description/briefDesc/publishTime/company
     * （本机实测确认，见 CHANGELOG 1.4.1 的取证段）。简介必须另打 `v1/album/<id>`。
     * 混进 song_detail 会让「只要歌名列表」的路径（歌单、搜索结果、队列）
     * 平白多打一遍专辑接口 —— 那是几十上百次多余请求。
     *
     * 未登录可读（实测），所以不需要登录态。
     */
    async albumDetail(id) {
      const raw = String(id == null ? '' : id).trim();
      /* 与后端同一强度：id 会拼进上游 URL 路径，只接受纯数字（防路径穿越） */
      if (!/^\d+$/.test(raw)) throw new Error('专辑 id 不合法');
      const r = await this.call('album_detail', { id: raw });
      const a = (r && r.album) || {};
      return {
        id: a.id || Number(raw),
        title: a.name || '',
        cover: cover(a.picUrl || '', 640),
        /* 上游给的是毫秒时间戳；0/undefined 表示没有，交给上层决定不显示 */
        publishTime: typeof a.publishTime === 'number' ? a.publishTime : 0,
        company: a.company || '',
        description: (a.description || '').trim(),
        artists: (a.artists || []).map((x) => ({ id: x.id, name: x.name })).filter((x) => x.name),
        /*
         * 1.6.0：专辑曲目。
         *
         * `v1/album/{id}` 的响应里本来就带 songs（实测 9 首），以前这里
         * 只映射简介字段、把 songs 丢了 —— 所以「歌手页 → 专辑」点进去
         * 没有曲目可显示。加上这一项是纯增量：老调用点读不到也不受影响。
         */
        songs: this.mapSongs((r && r.songs) || []),
      };
    },

    /**
     * 歌手详情（1.4.1）。只为「歌曲详情」面板取艺人简介。
     *
     * 上游有 briefDesc（短简介）与 introduction（分段简介数组），实测 briefDesc
     * 就够用（704 字的中文简介），所以不取 introduction —— 后者体积大且排版
     * 是「段落数组」，塞进手机上的详情面板反而难读。
     * 未登录可读（实测）。
     */
    async artistDetail(id) {
      const raw = String(id == null ? '' : id).trim();
      if (!/^\d+$/.test(raw)) throw new Error('歌手 id 不合法');
      const r = await this.call('artist_detail', { id: raw });
      const a = (r && r.artist) || {};
      return {
        id: a.id || Number(raw),
        name: a.name || '',
        cover: cover(a.picUrl || a.avatar || a.cover || '', 300),
        briefDesc: (a.briefDesc || '').trim(),
        albumSize: a.albumSize || 0,
        musicSize: a.musicSize || 0,
      };
    },

    /** 取播放地址；取不到就抛错（会员/版权限制时明确告知，不做绕过） */
    async songUrl(id, levelIndex) {
      const level = this.level(levelIndex);
      const r = await this.call('song_url', { id: String(id), level });
      const d = (r.data || [])[0];
      if (!d || !d.url) {
        throw new Error(d && d.freeTrialInfo
          ? '只能试听片段（需要会员）'
          : '无版权、需要会员或地区不可用');
      }
      const trial = !!d.freeTrialInfo;
      return {
        url: String(d.url).replace(/^http:/, 'https:'),
        br: d.br,
        size: d.size,
        type: d.type || 'mp3',
        level: d.level || level,
        trial: trial,
      };
    },

    async lyric(id) {
      const r = await this.call('lyric', { id: String(id) });
      return {
        lrc: (r.lrc && r.lrc.lyric) || '',
        tlrc: (r.tlyric && r.tlyric.lyric) || '',
        roma: (r.romalrc && r.romalrc.lyric) || '',
      };
    },

    async playlist(id) {
      const r = await this.call('playlist', { id: String(id) });
      const pl = r.playlist;
      if (!pl) throw new Error(r.message || '歌单读取失败');
      return {
        id: 'pl_' + pl.id,
        plId: pl.id,
        title: pl.name,
        sub: (pl.tracks ? pl.tracks.length : pl.trackCount) + ' 首',
        cover: cover(pl.coverImgUrl, 600),
        desc: (pl.description || '').slice(0, 200),
        /*
         * 1.6.0 修：「改描述」读的字段叫 `description`，但这里以前只映射了
         * `desc`（还截断到 200 字）—— 于是管理面板的 `cur.description` 恒为
         * undefined，弹窗初值永远是空串，而且用户直接点保存会用空串**覆盖掉
         * 上游已有描述**（后端明确允许空串，语义是「删掉描述」）。
         *
         * 为什么另开一个字段而不是把 app.js 改读 `desc`：`desc` 被截到 200 字，
         * 保存上限是 1000 字，用它回填会把 200 字以外的原文截断覆盖上游，
         * 那是更糟的副作用。两份字段职责不同：`desc` 给副行展示用，
         * `description` 给编辑面板用。
         */
        description: pl.description || '',
        creator: (pl.creator && pl.creator.nickname) || '',
        /*
         * 1.6.0：歌单管理需要知道「这张歌单是不是我的」。
         * 上游对「改别人的歌单」与「没登录」回同一个 301，从错误码上分不开，
         * 只能事先判 creator.userId —— 所以这里必须把这两项带出来。
         * privacy 也一并带上，管理面板要按它决定显示「设为公开」还是「设为私密」。
         *
         * 审查 L-5：上游该字段的取值语义（10 = 私密 / 0 = 公开）**本地无法实测** ——
         * 需要登录态才能拿到自己的歌单，而本机只有 android.jar，没有真机账号。
         * 现有取值来自参考实现与上游写接口的契约（playlist/update/privacy 收
         * 10/0 两个值，传 1/999 会回 400「错误的歌单隐私类型」）。
         * 这里只做一件事：**解析要宽**（上游把数字写成字符串的情况也认），
         * 免得因为一个 "10" 让按钮文案永远显示成相反状态。
         * 真机确认语义后如果要改，只改这一处与 managePrivacy 的判据。
         */
        creatorId: (pl.creator && pl.creator.userId) || 0,
        privacy: Number(pl.privacy) === 10 ? 10 : 0,
        userId: pl.userId || 0,
        tracks: this.mapSongs(pl.tracks),
      };
    },

    async playlistTracks(id, limit = 200) {
      const r = await this.call('playlist_tracks', { id: String(id), limit });
      return this.mapSongs(r.songs);
    },

    async toplist() {
      const r = await this.call('toplist', {});
      return (r.list || []).slice(0, 8).map((x) => ({
        id: 'pl_' + x.id,
        plId: x.id,
        title: x.name,
        sub: x.updateFrequency || '',
        cover: cover(x.coverImgUrl, 400),
        kind: '榜单',
      }));
    },

    async dailyRecommend() {
      const r = await this.call('recommend', {});
      // 登录：v3/discovery/recommend/songs → data.dailySongs
      // 未登录：personalized/newsong → result[{song}]
      const daily = (r.data && r.data.dailySongs) || null;
      if (daily) return this.mapSongs(daily);
      return this.mapSongs(r.result, (x) => x.song || x);
    },

    async personalizedPlaylists(limit = 10) {
      const r = await this.call('personalized', { limit });
      return this.mapPlaylists(r.result);
    },

    async likelist() {
      const uid = this._profile ? this._profile.userId : '';
      const r = await this.call('likelist', { uid: String(uid || '') });
      return r.ids || [];
    },

    async like(id, on) {
      const uid = this._profile ? this._profile.userId : '';
      if (!uid) { const e = new Error('需要登录网易云账号'); e.needLogin = true; throw e; }
      return this.call('like', { id: String(id), uid: String(uid), like: !!on });
    },

    async userPlaylists(limit = 100) {
      const uid = this._profile ? this._profile.userId : '';
      if (!uid) return [];
      const r = await this.call('user_playlist', { uid: String(uid), limit });
      return this.mapPlaylists(r.playlist);
    },

    async hotSearch() {
      try {
        const r = await this.call('hot_search', {});
        /*
         * 1.6.0：解析目标换了一条上游，形状也变了。
         *
         * 旧路径 search/hot/detail 已下线（实测 404）；现在打 hotsearchlist/get。
         * 好消息是**返回体里仍然有 data[].searchWord** —— 实测响应同时带
         * `data:[{searchWord,score,iconType,...}]` 和 `trp.rules:[串]`。
         * 所以这里不用改解析逻辑，只需保留原写法；但确实要防一手：
         * 若哪天 data 没了，就从 trp.rules 的 `HOT_SEARCH_SONG#@#::词::...`
         * 里抠关键词 —— 那是同一批热搜的第二份表达。
         */
        const fromData = (r.data || []).map((x) => x && x.searchWord).filter(Boolean);
        if (fromData.length) return fromData.slice(0, 10);
        const rules = (r.trp && r.trp.rules) || [];
        const fromRules = rules.map((s) => {
          const m = /^HOT_SEARCH_SONG#@#::([^:]*?)::/.exec(String(s));
          return m ? m[1].trim() : '';
        }).filter(Boolean);
        return fromRules.slice(0, 10);
      } catch (e) {
        /*
         * 审查 3.3：以前完全不报错、静默返回空数组 ——
         * 用户永远看不到「热门搜索」，也没人知道是接口挂了还是本来就没有。
         * 现在记一条日志（页面顶部不弹 toast，因为热搜是次要内容，
         * 弹窗反而更打扰），界面上会显示「热搜暂时取不到」。
         */
        Log.err('NCM', e, 'hotSearch');
        return [];
      }
    },

    /** 心动模式：以当前歌曲 + 歌单为种子，生成同口味的队列（需登录） */
    /**
     * 心动模式：以当前歌曲 + 一个**真实歌单**为种子，生成同口味的队列。
     *
     * ⚠️ playlistId 不能传 0 / 省略 —— 实测（真实登录态，2026-11-23）：
     *     playlistId='0'    → {"code":400,"message":"歌单不存在"}
     *     不传 playlistId   → {"code":500}
     *     真实歌单 ID       → {"code":200, data:[146 项]}
     * 而旧代码在拿不到当前歌单上下文时传的就是 '0'，
     * 于是**每次都会失败**，前端再退到 simi_song 兜底 ——
     * 用户看到的就是「心动模式一直取不到列表」。
     *
     * 现在：调用方没给歌单时，自动去用户自己的歌单里取第一个
     *（「我喜欢的音乐」通常在列表最前，且一定有内容），
     * 这样在任何入口切心动模式都能真的生成队列。
     *
     * 返回结构实测为 { code:200, data:[ { songInfo:{...} } ] } —— 
     * data 是**一层数组**，每项用 songInfo 包着歌曲。仍保留逐层探测，
     * 因为上游随时可能调整，且这个函数错在结构上的表现极难排查
     *（列表永远为空，异常被外层吞掉）。
     */
    async heartMode(songId, playlistId, count = 20) {
      let plId = String(playlistId || '').trim();
      if (!plId || plId === '0' || plId === 'undefined' || plId === 'null') {
        plId = await this._firstOwnPlaylistId();
      }
      const r = await this.call('heart_mode', {
        songId: String(songId),
        // 拿不到歌单 ID 时也只能传 0（接口会 400），但至少上层会走到兜底
        playlistId: plId || '0',
        startMusicId: String(songId),
        count,
      });
      let list = [];
      if (Array.isArray(r && r.data)) {
        list = r.data;                                   // 实测结构：一层数组
      } else if (r && r.data && Array.isArray(r.data.data)) {
        list = r.data.data;                              // 防御：万一上游改成两层
      } else if (Array.isArray(r && r.songs)) {
        list = r.songs;
      }
      if (!list.length) {
        Log.add('NCM', 'heartMode empty: code=' + (r && r.code)
          + ' msg=' + (r && r.message) + ' plId=' + (plId || '0'));
      }
      /*
       * 先把**上游原始对象**按 id 索引起来。
       *
       * 为什么要留原件：判「这首先不缺元数据」必须看**上游到底给了什么**，
       * 不能反过来拿映射后的兜底字符串去比（`t.title === '未知曲目'`）。
       * 后者是手写名单式判据 —— 兜底文案一改、或上游恰好有一首歌就叫
       * 「未知曲目」，判据立刻失真。这正是 1.4.4 M-4「靠手写名单维护的
       * 机制，漏项是时间问题」那条教训的同一类错误。
       * 按 id 建索引不会重复过滤逻辑：songs 仍然只由 mapSongs 产出。
       */
      const rawById = new Map();
      for (const x of list) {
        if (!x || typeof x !== 'object') continue;
        const s = x.songInfo || x.song || x;
        if (s && typeof s === 'object' && s.id !== undefined && s.id !== null) {
          rawById.set(String(s.id), s);
        }
      }
      const songs = this.mapSongs(list, (x) => x.songInfo || x.song || x);
      /*
       * ===== 1.5.3 补充修复：心动队列里冒出「未知曲目 · 未知艺人 · 0:00」=====
       *
       * 用户真机截图：心动模式的队列里，第 06 / 09 / 12 行是
       * 「未知曲目 · 未知艺人 · 0:00」，同一屏其它歌全部正常。
       * 不是全坏、不是随机坏 —— 哪几首坏取决于上游怎么返回。
       *
       * ## 根因（本机实测确认）
       *
       * `playmode/intelligence/list` 返回的 `data[]` 每项是
       * `{ songInfo: {...} }`，而 **songInfo 是精简对象**：它保证 `id`，
       * 但 `name` / `ar` / `al` / `dt` 这些字段是"可以省略的"。
       * 于是 mapSong 的三条兜底同时命中：
       *     title    = s.name || '未知曲目'
       *     artist   = ar.map(...).join() || '未知艺人'
       *     duration = Math.round((s.dt || 0) / 1000)   → 0:00
       *
       * 三条兜底本身没错（缺字段总得有东西显示），错的是
       * 「拿到缺字段的数据就认了」—— 上游其实有完整元数据，
       * 只是不在**这个**接口里。
       *
       * 实测取证（裸请求 v3/song/detail，不登录也 200）：
       *   neId 2748190341 → name='偏执 Pt.5 - SASIOVERLXRD x BOBBYNOPEACE
       *                     Type Beat', ar=['Eee.T'], dt=168048
       *   neId 3463645013 → name='Gouyose', ar=['@LV','亚哲大大'], dt=142875
       * 这几首**一直都查得到**，只是我们没去查。
       *
       * ## 为什么补在这里、不在 mapSong 里补
       *
       * mapSong 是 30 个调用点共用的纯同步映射器。在里面发请求会让
       * 所有列表路径都变成异步、且每个列表多打一轮接口 —— 用户已经
       * 反馈过卡顿。而「精简 songInfo」只有心动模式这一处会产生，范围最小。
       *
       * ## 判据：只补**上游真的少给了字段**的那些
       *
       * 上游 name / 歌手 / 时长三样都齐的曲目**一个请求都不多发**。
       * 最常见的路径（上游给了完整 songInfo）保持零额外开销。
       *
       * ## 失败必须降级
       *
       * 补详情是锦上添花：接口挂了 / 限流 / 未登录，用户至少还能看到
       * 原来那些兜底值。所以整段 try 包住，失败只记日志、原样返回 ——
       * 绝不能因为补元数据失败而让「心动模式整个取不到列表」，
       * 那正是这个函数历史上最惨的一次故障。
       */
      try {
        const need = songs.filter((t) => {
          if (!t) return false;
          const s = rawById.get(String(t.neId));
          /* 连原始对象都找不到：当作缺字段，交给详情补 */
          if (!s) return true;
          const ar = s.ar || s.artists || [];
          const hasName = !!(s.name && String(s.name).trim());
          const hasAr = Array.isArray(ar) && ar.some((a) => a && a.name);
          const dt = s.dt || s.duration || 0;
          return !hasName || !hasAr || !dt;
        });
        if (need.length) {
          /*
           * 分批：ids 是拼进请求体的。一次塞太多会让 body 过长
           * （Java 侧对 ids 长度无上限校验，服务端可能回 400/414）。
           * 40 是实测安全值；失败只影响这一批，不牵连其它批。
           */
          const BATCH = 40;
          const byId = new Map();
          for (let i = 0; i < need.length; i += BATCH) {
            const chunk = need.slice(i, i + BATCH);
            const ids = chunk.map((t) => t.neId)
              .filter((x) => x !== undefined && x !== null && x !== '')
              .map(String)
              .filter((x) => /^\d+$/.test(x));
            if (!ids.length) continue;
            let detail = [];
            try {
              detail = await this.songDetail(ids);
            } catch (e) {
              /* 单批失败只跳过这一批：网络抖动不该让另外几批也拿不到 */
              try {
                Log.err('NCM', e, 'heartMode 补详情失败(批次 ' + (Math.floor(i / BATCH) + 1) + ')');
              } catch (_) {}
              continue;
            }
            for (const d of detail) {
              if (d && d.neId !== undefined && d.neId !== null) byId.set(String(d.neId), d);
            }
          }
          /*
           * 回填：**逐字段**判断，只补"当前还是兜底值"的那些。
           *
           * ⚠️ 判据必须比对**兜底常量**，不能写成「详情值 != 当前值就覆盖」。
           * 那是我第一版写的，被单测当场抓出来：
           *   `if (d.title && d.title !== t.title) t.title = d.title;`
           * 上游两个接口的歌名口径并不相同（详情可能是 mainTitle 拼的，
           * 心动那份是原始 name），只要字面不一样就会把**本来正确的歌名**
           * 换成另一个 —— 用户看到的是"歌名自己变了"，比"未知曲目"更难理解。
           *
           * 所以只在上游确实没给（被兜底成 '未知曲目' / '未知艺人' / 0）时才补。
           * 兜底常量与 mapSong 里写的是同一组字面量 —— 这里天然耦合，
           * 所以两个位置必须一起改（见 tests/heartmode.test.js 的用例）。
           */
          const TITLE_FALLBACK = '未知曲目';
          const ARTIST_FALLBACK = '未知艺人';
          let filled = 0;
          for (const t of need) {
            const d = byId.get(String(t.neId));
            if (!d) continue;
            let hit = false;
            if (t.title === TITLE_FALLBACK && d.title && d.title !== TITLE_FALLBACK) {
              t.title = d.title; hit = true;
            }
            if (t.artist === ARTIST_FALLBACK && d.artist && d.artist !== ARTIST_FALLBACK) {
              t.artist = d.artist; hit = true;
            }
            if (!t.duration && d.duration) { t.duration = d.duration; hit = true; }
            /* 顺带补封面/专辑/歌手 id：列表不显示，但播放页与详情面板要用 */
            if (!t.cover && d.cover) { t.cover = d.cover; hit = true; }
            if (!t.album && d.album) { t.album = d.album; hit = true; }
            if (!t.albumId && d.albumId) { t.albumId = d.albumId; hit = true; }
            if ((!t.artistIds || !t.artistIds.length) && d.artistIds && d.artistIds.length) {
              t.artistIds = d.artistIds; hit = true;
            }
            if (hit) filled++;
          }
          Log.add('NCM', 'heartMode 补详情: 上游缺字段 ' + need.length
            + ' 首, 补回 ' + filled + ' 首');
        }
      } catch (e) {
        /* 最后兜底：连筛选取详情本身出错也不能让心动模式挂掉 */
        try { Log.err('NCM', e, 'heartMode 补详情'); } catch (_) {}
      }
      return songs;
    },

    /* ================= 1.6.0 新接的接口 ================= */

    /**
     * 歌单分类目录：{ all:{name,...}, sub:[{name,category,hot,usedCount}] }。
     *
     * 返回拍平后的 name 数组（「全部」永远排第一）。
     * 上游 sub 里每一项都有 name，但顺序是按 category 的，热门分类
     * 另外由 playlistHotTags() 给 —— 这里只保证「有个能点的名字列表」。
     */
    async playlistCatalogue() {
      const r = await this.call('playlist_catalogue', {});
      const out = [];
      const all = r && r.all && r.all.name;
      if (all) out.push(String(all));
      else out.push('全部');
      const sub = (r && r.sub) || [];
      for (const s of sub) {
        if (s && s.name && !out.includes(String(s.name))) out.push(String(s.name));
      }
      return out;
    },

    /**
     * 热门歌单分类，按 usedCount 降序。
     *
     * 与 playlistCatalogue() 的差别：这个带使用次数，用来决定
     * 「发现页那条分类入口条」先显示哪几个 —— 目录里几十个分类
     * 全铺出来会把页面撑爆，所以要有个热度依据。
     */
    async playlistHotTags(limit = 12) {
      const r = await this.call('playlist_hot_tags', {});
      const tags = (r && r.tags) || [];
      const rows = [];
      for (const t of tags) {
        const tag = (t && t.playlistTag) || t || {};
        const name = tag.name || tag.tagName;
        if (!name) continue;
        rows.push({ name: String(name), count: Number(tag.usedCount || 0) });
      }
      rows.sort((a, b) => b.count - a.count);
      return rows.slice(0, limit).map((x) => x.name);
    },

    /** 按分类取歌单。返回 { total, list } 与 searchPlaylists 同构。 */
    async playlistByCategory(cat, limit = 24, offset = 0) {
      const r = await this.call('playlist_category_list', {
        cat: String(cat == null ? '全部' : cat), limit, offset,
      });
      const pls = (r && r.playlists) || [];
      if (pls.length) {
        return { total: Number(r.total || r.playlistCount || pls.length), list: this.mapPlaylists(pls) };
      }
      /*
       * 兜底：分类接口偶尔给 banners 而不给 playlists（新品位/活动位）。
       * 这时候退回「网友精选碟」按同一个分类再问一次，而不是回一张空气单。
       */
      const r2 = await this.call('top_playlist', { cat, limit, offset, order: 'hot' });
      const p2 = (r2 && r2.playlists) || [];
      return { total: Number(r2 && (r2.total || r2.playlistCount) || p2.length), list: this.mapPlaylists(p2) };
    },

    /** 网友精选碟 */
    async topPlaylists(cat = '全部', limit = 30, offset = 0, order = 'hot') {
      const r = await this.call('top_playlist', { cat, limit, offset, order });
      const pls = (r && r.playlists) || [];
      return { total: Number((r && (r.total || r.playlistCount)) || pls.length), list: this.mapPlaylists(pls) };
    },

    /**
     * 所有榜单的摘要（不含曲目）。
     *
     * 每项含 id / name / coverImgUrl / updateFrequency / trackCount。
     * 「排行榜 → 全部榜单」列表页用它；点进某个榜再用 toplist。
     */
    async toplistDetail() {
      const r = await this.call('toplist_detail', {});
      const list = (r && r.list) || [];
      return list.map((x) => ({
        plId: x.id,
        title: x.name || '',
        cover: cover(x.coverImgUrl || x.coverImgUrl, 400),
        sub: (x.updateFrequency || '') + (x.trackCount ? ' · ' + x.trackCount + ' 首' : ''),
        desc: x.description || '',
        playCount: x.playCount,
      })).filter((x) => x.plId);
    },

    /**
     * 网易云首页整页数据（15 个区块，400KB）。
     *
     * 1.6.0 只用两块：
     *   HOMEPAGE_BLOCK_STYLE_RCMD  「专属你的放松精选」—— 按口味推的歌曲
     *   HOMEPAGE_BLOCK_MGC_PLAYLIST   「雷达歌单」
     * 其余区块不渲染（官方版式照搬过来会丢掉 Ripple 自己的观感）。
     *
     * 返回 { styleSongs:[曲目], radarPlaylists:[歌单] }，取不到的项就是空数组。
     * 「取不到」与「本来就没有」在前端表现一致（都是不显示那张 hero 卡），
     * 所以这里不抛错 —— 整页 400KB 里少一块太正常了。
     */
    async homepageBlocks() {
      const r = await this.call('homepage_block', {});
      const blocks = (r && r.data && r.data.blocks) || [];
      if (!blocks.length) return { styleSongs: [], radarPlaylists: [] };

      let styleSongs = [];
      let radarPlaylists = [];
      for (const b of blocks) {
        if (!b) continue;
        const code = String(b.blockCode || '');
        /*
         * 一块的结构是固定三层：block.creatives[] → creative.resources[] →
         * resource. 具体字段。歌曲在 resourceExtInfo 里（不是顶层 ar/al），
         * 歌单则是 uiElement.image.imageUrl + resourceId。
         */
        if (code === 'HOMEPAGE_BLOCK_STYLE_RCMD' && !styleSongs.length) {
          styleSongs = this._songFromHomepageCreatives(b.creatives).slice(0, 12);
        } else if (code === 'HOMEPAGE_BLOCK_MGC_PLAYLIST' && !radarPlaylists.length) {
          radarPlaylists = this._playlistFromHomepageCreatives(b.creatives).slice(0, 12);
        }
        if (styleSongs.length && radarPlaylists.length) break;
      }
      return { styleSongs, radarPlaylists };
    },

    /** 首页区块里的歌曲：resourceExtInfo.song 是完整曲目对象 */
    _songFromHomepageCreatives(creatives) {
      const out = [];
      for (const c of creatives || []) {
        for (const res of (c && c.resources) || []) {
          const info = res && res.resourceExtInfo;
          const song = info && info.song;
          if (!song || song.id == null) continue;
          const mapped = this.mapSongs([song])[0];
          if (mapped) out.push(mapped);
        }
      }
      return out;
    },

    /** 首页区块里的歌单：标题在 uiElement.mainTitle.title，封面在 uiElement.image.imageUrl */
    _playlistFromHomepageCreatives(creatives) {
      const out = [];
      const seen = new Set();
      for (const c of creatives || []) {
        for (const res of (c && c.resources) || []) {
          const id = res && res.resourceId;
          if (!id || seen.has(String(id))) continue;
          const ui = (res && res.uiElement) || {};
          const title = (ui.mainTitle && ui.mainTitle.title) || res.name || '';
          if (!title) continue;
          seen.add(String(id));
          const img = (ui.image && (ui.image.imageUrl || ui.image.imageUrl2)) || '';
          const p = res && res.resourceExtInfo && res.resourceExtInfo.playCount;
          out.push({
            id: 'pl_' + id,
            plId: id,
            title: String(title),
            /*
             * 1.6.0 修 L-8：副行不再在 API 层拼成字符串。
             *
             * 以前这里是 _shortCount(p) 拼上「次播放」，而 _shortCount 会把
             * 单位写成中文的「万」/「亿」字面量 —— 拼出来的整串是
             * 「1.2万 次播放」，en.js 里那两条 "万" / "亿" 词条**匹配不上**
             * （词典是整串匹配），于是英文界面显示「1.2万 plays」。
             *
             * 现在只交出**数字**（playCount），由 UI 层的 fmtCount 按语言
             * 决定「万 / K」，再拼 TT(' 次播放')。netease.js 是纯 API 层，
             * 本来就不该做本地化（它连 TT 都调不了）。
             */
            playCount: Number(p) || 0,
            sub: '',
            cover: cover(String(img).replace(/^http:/, 'https:'), 600),
            kind: '歌单',
            tracks: null,
          });
        }
      }
      return out;
    },

    /* ================= 1.6.0 歌手页 ================= */

    /** 歌手热门 50 首 */
    async artistTopSongs(id, limit = 50) {
      const r = await this.call('artist_top_song', { id: String(id) });
      const songs = (r && r.songs) || [];
      return this.mapSongs(songs).slice(0, limit);
    },

    /** 歌手全部歌曲，order: hot | time */
    async artistSongs(id, order = 'hot', limit = 50, offset = 0) {
      const r = await this.call('artist_songs', {
        id: String(id), order, limit, offset,
      });
      const songs = (r && r.songs) || [];
      return {
        total: Number((r && (r.total || r.songCount)) || songs.length),
        list: this.mapSongs(songs),
      };
    },

    /** 歌手专辑 */
    async artistAlbums(id, limit = 30, offset = 0) {
      const r = await this.call('artist_albums', { id: String(id), limit, offset });
      const albums = (r && (r.hotAlbums || r.albums)) || [];
      return {
        total: Number((r && (r.artist && r.artist.albumSize)) || albums.length),
        list: albums.map((a) => ({
          id: 'al_' + a.id,
          albumId: a.id,
          title: a.name || '',
          sub: (a.publishTime ? new Date(a.publishTime).getFullYear() + ' · ' : '')
            + (a.size ? a.size + ' 首' : ''),
          cover: cover(a.picUrl || a.blurPicUrl, 400),
        })).filter((x) => x.albumId),
      };
    },

    /**
     * 歌手介绍（分段）。比 artistDetail() 的 briefDesc 详细得多。
     *
     * 上游 introduction 是 [{ ti: '主要成就', txt: '...' }, ...]。
     * 空段（ti 与 txt 都空）会被过滤 —— 实测确实存在这种占位段。
     */
    async artistIntro(id) {
      const r = await this.call('artist_intro', { id: String(id) });
      const arr = (r && r.introduction) || [];
      const out = [];
      for (const s of arr) {
        const ti = String((s && s.ti) || '').trim();
        const txt = String((s && s.txt) || '').trim();
        if (!ti && !txt) continue;
        out.push({ title: ti, text: txt });
      }
      return out;
    },

    /**
     * 相似歌手。
     *
     * ⚠️ 这条**需要登录**（实测匿名 301）。所以调用方必须能吃失败：
     * 歌手页里「相似歌手」取不到就不显示那一块，不能把整页打成错误页。
     */
    async simiArtists(id, limit = 12) {
      try {
        const r = await this.call('simi_artist', { id: String(id) });
        const arr = (r && (r.artists || r.data)) || [];
        return arr.map((a) => {
          const one = a && a.artist ? a.artist : a;
          return {
            artistId: one && one.id,
            name: (one && one.name) || '',
            cover: cover(one && (one.picUrl || one.img1v1Url), 300),
          };
        }).filter((x) => x.artistId && x.name).slice(0, limit);
      } catch (e) {
        Log.err('NCM', e, 'simiArtists');
        return [];
      }
    },

    /* ================= 1.6.0 歌单管理（写操作） ================= */

    /**
     * 写操作的统一出口。
     *
     * 上游对「未登录」的响应是 `{code:301,message:'系统错误'}` —— 注意
     * message 是误导性的「系统错误」，不是「未登录」。所以这里先看 code：
     * 301 一律翻译成 needLogin 的错，让界面提示「需要登录」而不是
     * 「系统错误」那种让用户完全没法处理的文案。
     *
     * 所有写操作都带 noDedupe：它们不是"读同一份数据多打一次没关系"，
     * 而是每次点击都该真的发生。走 call() 的去重会让「连点两次加歌」
     * 只发一次请求（用户以为加了两首，其实只有一首）。
     */
    async _write(cmd, params, zhFail) {
      if (!this.loggedIn) {
        const e = new Error('需要登录网易云账号');
        e.needLogin = true;
        throw e;
      }
      let r;
      try {
        r = await this.call(cmd, params, { noDedupe: true });
      } catch (e) {
        /*
         * 只信 `needLogin` 标记（call() 里已经按上游 code 正确打过）。
         *
         * 1.6.0 修 L-7：以前这里还有一个 `/301|250|401/.test(e.message)` 兜底 ——
         * 那个正则会命中**任何**含「301」「250」「401」子串的消息，例如
         * 上游回 {"code":400,"message":"参数错误 40123"} 会被误判成「需要登录」，
         * 用户看到的提示与实际原因完全无关。
         * HTTP 401（令牌失效）单独判一次等值即可，不要用子串。
         */
        if (e && (e.needLogin || String(e.message) === 'HTTP 401')) {
          const err = new Error('需要登录后才能修改歌单');
          err.needLogin = true;
          throw err;
        }
        throw e;
      }
      const code = r && (r.code == null ? 200 : Number(r.code));
      if (code === 301 || code === 302 || code === 250) {
        const err = new Error('需要登录后才能修改歌单');
        err.needLogin = true;
        throw err;
      }
      if (code !== 200) {
        /*
         * 1.6.0 修 L-6：上游 message 是**开发者措辞**（「接口未找到！」「系统错误」），
         * 直接甩给用户既看不懂、也不在 en.js 词典里（英文界面必然显示中文）。
         * 现在用户只看本地文案，上游原文塞进 err.detail 只进日志。
         */
        const err = new Error(zhFail || '操作失败，请稍后重试');
        err.detail = (r && (r.message || r.msg)) || '';
        throw err;
      }
      return r;
    },

    async createPlaylist(name, privacy = '0') {
      return this._write('playlist_create', { name: String(name || ''), privacy }, '新建失败');
    },

    async deletePlaylist(id) {
      return this._write('playlist_delete', { id: String(id) }, '删除失败');
    },

    async renamePlaylist(id, name) {
      return this._write('playlist_name_update', { id: String(id), name: String(name || '') }, '改名失败');
    },

    async updatePlaylistDesc(id, desc) {
      return this._write('playlist_desc_update', { id: String(id), desc: String(desc || '') }, '修改失败');
    },

    /** op: 'add' | 'del'；ids 是歌曲 id 数组（数字或字符串都行） */
    async mutatePlaylistTracks(id, op, ids) {
      const arr = (ids || []).map(String).filter((x) => /^\d+$/.test(x));
      if (!arr.length) throw new Error('没有要操作的歌曲');
      return this._write('playlist_tracks_op', {
        id: String(id), op: op === 'del' ? 'del' : 'add', ids: arr.join(','),
      }, op === 'del' ? '移出失败' : '添加失败');
    },

    /** 调整「我的歌单」顺序：ids 按目标顺序 */
    async reorderPlaylists(ids) {
      const arr = (ids || []).map(String).filter((x) => /^\d+$/.test(x));
      if (!arr.length) throw new Error('没有可调整的歌单');
      return this._write('playlist_order_update', { ids: arr.join(',') }, '调整顺序失败');
    },

    async setPlaylistPrivacy(id, wantPrivate) {
      return this._write('playlist_privacy', {
        id: String(id), private: wantPrivate ? 'true' : 'false',
      }, '修改可见性失败');
    },

    /*
     * 1.6.0 审查 §7：playlist_subscribe（收藏 / 取消收藏别人的歌单）已三端撤掉。
     *
     * 撤的理由是两条**同时成立**的事实：
     *   ① 前端零调用方 —— setPlaylistSubscribed 本来就只有定义没有调用点，
     *      也就是说「功能看着在、界面根本没入口」（与 CHANGELOG ⑥ 同型）；
     *   ② 参考实现那条路强制 eapi + checkToken，而 Ripple 只有 weapi 通道 ——
     *      这条命令即使被调用，订阅是否真的生效也无法验证。
     * 按「前端零调用就删」的既有口径（同 1.5.x 删内嵌登录页）一起撤掉。
     * 将来做收藏 UI 时，按 eapi 重新实现三端，别把 weapi 那版捡回来。
     */

    /**
     * 取「当前登录用户自己的第一个歌单 ID」。
     *
     * 用途：心动模式必须带一个真实歌单 ID（见 heartMode 的注释）。
     * 缓存 5 分钟：这个值几乎不变，而心动模式可能被反复切换。
     */
    async _firstOwnPlaylistId() {
      const now = Date.now();
      if (this._ownPlId && now - (this._ownPlAt || 0) < 300000) return this._ownPlId;
      try {
        const uid = this._uid || (await this._myUid());
        if (!uid) return '';
        const r = await this.call('user_playlist', { uid: String(uid), limit: 10, offset: 0 });
        const arr = (r && r.playlist) || (r && r.data && r.data.playlist) || [];
        const first = arr.find((p) => p && p.id);
        if (first) {
          this._ownPlId = String(first.id);
          this._ownPlAt = now;
          Log.add('NCM', 'heartMode 用歌单 ' + first.name + ' (' + first.id + ')');
          return this._ownPlId;
        }
      } catch (e) {
        Log.err('NCM', e, '_firstOwnPlaylistId');
      }
      return '';
    },

    /** 当前登录用户的 uid（登录后由 status/profile 写入，没有就现查一次） */
    async _myUid() {
      if (this._uid) return this._uid;
      try {
        const r = await this.call('status', {});
        const uid = (r && r.profile && r.profile.userId)
          || (r && r.account && r.account.id) || '';
        if (uid) this._uid = String(uid);
        return this._uid || '';
      } catch (e) {
        return '';
      }
    },

    /** 无限漫游：拿相似歌曲不断续队列（未登录也能用） */
    async roamSongs(songId, limit = 20, offset = 0) {
      const r = await this.call('simi_song', { songId: String(songId), limit, offset });
      /* 走 mapSongs 而不是裸 .map(mapSong)：mapSong 现在会对缺 id 的条目返回 null，
         裸 .map 会把 null 留在数组里（列表出现一行空白），这里统一走过滤器。 */
      return this.mapSongs(r.songs);
    },

    /** 私人 FM：兜底无限流 */
    async personalFm() {
      /*
       * noDedupe：私人 FM 是**刷新型读** —— 每次调用都该返回新的一批歌。
       * 它的参数恒为 {}，去重签名永远相同，于是快速连点两次「下一首」时
       * 第二次直接复用第一次还在飞的 Promise，两批完全一样的歌进了队列
       * （上一版刚给漫游队列加了去重，这里又把重复从源头送进来）。
       * 去重的语义只对「同一请求重复发起应当得到同一答案」的读成立，
       * 比如 search / song_url；刷新型读必须显式跳过。
       */
      const r = await this.call('personal_fm', {}, { noDedupe: true });
      /* 同上：统一走 mapSongs，避免 null 混进队列 */
      return this.mapSongs(r.data);
    },

    /** 歌曲评论（热评 + 最新） */
    async comments(songId, limit = 20, offset = 0) {
      const r = await this.call('comments', { id: String(songId), limit, offset });
      const map = (c) => ({
        id: c.commentId,
        user: (c.user && c.user.nickname) || '匿名',
        avatar: cover((c.user && c.user.avatarUrl) || '', 80),
        content: c.content || '',
        liked: c.likedCount || 0,
        /*
         * 1.5.5：「我有没有赞过这条」。
         *
         * `liked` 是**总赞数**（所有人），而 `liked` 字段本身的布尔语义
         * 上游用的是 `liked` —— 名字撞了，所以这里明确叫 `likedByMe`。
         * 未登录时上游不给这个字段，回落 false（按钮显示成未赞，点了会提示登录）。
         */
        likedByMe: !!c.liked,
        time: c.time || 0,
        /*
         * 1.5.0：`replyCount` 是「查看回复」按钮的**唯一依据**。
         *
         * 它藏在 `showFloorComment.replyCount` 里（实测；顶层的 c.replyCount
         * 并不存在 —— 一开始按后者取，导致按钮永远不出现）。
         * 同时把 `showReplyCount` 一起带出来：上游明确给了 false 时
         * 表示「这条没有可显示的回复」，即使 replyCount 看起来非零也不该给按钮。
         */
        replyCount: (c.showFloorComment && Number(c.showFloorComment.replyCount)) || 0,
        showReply: !!(c.showFloorComment && c.showFloorComment.showReplyCount),
      });
      return {
        total: r.total || 0,
        hot: (r.hotComments || []).map(map),
        list: (r.comments || []).map(map),
      };
    },

    /**
     * 1.5.0：一条评论的**回复列表**（楼层）。
     *
     * ## 为什么需要单独一个接口
     *
     * 主评论接口（`v1/resource/comments/R_SO_4_<id>`）返回的每条评论里带
     * `showFloorComment.replyCount`，但**不带回复内容**（实测
     * `showFloorComment.comments` 恒为 null）。所以「查看回复」必须另打一次。
     *
     * ## 接口是实测撞出来的，别「统一」成别的形状
     *
     * 本机 2026-12-06 逐个试过下面这些，只有第一个能用：
     *
     *   resource/comment/floor/get            → code 200，msg「获取成功」，12 条 ✓
     *   v1/resource/comment/floor/get         → code 404「接口未找到！」
     *   v1/resource/comments/<tid>/comments   → 404
     *   v1/resource/comments/hug/list         → 404
     *   v1/resource/comment/floor             → 404
     *   v1/comment/floor                      → 404
     *
     * ⚠️ 注意它**不带 `v1/` 前缀** —— 其余 20 多条命令全都带，
     * 唯独这条（以及 comment_add 的写路径）是 `resource/...`。
     * 一致性检查器里按「命令名 → 上游 path」比对，三端必须写成一样，
     * 所以这个差异是有意保留的，不是笔误。
     *
     * ## 参数
     *
     *   threadId         R_SO_4_<songId>
     *   parentCommentId  主评论的 commentId
     *   time             分页游标，首屏传 '-1'；再用上一页最后一条的 time
     *   limit            每页条数
     *
     * 返回里的 `hasMore` 是布尔，比主评论接口的 total 更好用（没有估算值问题）。
     */
    async commentReplies(songId, parentCommentId, limit = 20, time = '-1') {
      const r = await this.call('comment_floor', {
        threadId: 'R_SO_4_' + String(songId),
        parentCommentId: String(parentCommentId),
        limit: String(limit),
        time: String(time == null ? '-1' : time),
      });
      const map = (c) => ({
        id: c.commentId,
        user: (c.user && c.user.nickname) || '匿名',
        avatar: cover((c.user && c.user.avatarUrl) || '', 80),
        content: c.content || '',
        liked: c.likedCount || 0,
        /* 1.5.5：楼层里的每一条同样可以点赞，判据与主评论一致 */
        likedByMe: !!c.liked,
        time: c.time || 0,
        /* 回复给谁 —— 楼层里的每条都带，界面上要显示「回复 @某人」 */
        replyTo: (c.beRepliedUser && c.beRepliedUser.nickname)
          || (c.beReplied && c.beReplied[0] && c.beReplied[0].user && c.beReplied[0].user.nickname)
          || '',
      });
      const d = r.data || r;
      const list = (d.comments || []).map(map);
      return {
        list: list,
        hasMore: !!d.hasMore,
        total: d.totalCount || list.length,
        /* 下一页游标：最后一条的时间戳（没有就用 0，表示到底） */
        time: list.length ? String(list[list.length - 1].time || 0) : '0',
        /* 主评论本身也一起返回了，界面可以用它做楼层标题 */
        owner: d.ownerComment ? map(d.ownerComment) : null,
        best: (d.bestComments || []).map(map),
      };
    },

    /**
     * 1.5.0：回复某一条评论。
     *
     * 接口实测：`v1/resource/comments/reply`（未登录回 301，说明路径存在且要登录）。
     * 与 comment_add 的区别只多一个 commentId —— 但**不能**省掉它去调 add：
     * add 是「给这首歌发一条新评论」，reply 才会挂到指定楼层下面。
     *
     * 参数与 add 同源：threadId / commentId / content。
     */
    async replyComment(songId, commentId, content) {
      const text = String(content || '').trim();
      if (!text) throw new Error('回复不能为空');
      /* 审查 M-1：按码点算（emoji 算 1 个字），与 Java codePointCount /
       * Rust chars().count() 一致。用 .length 的话一个 emoji 占 2 个码元，
       * 140 个 emoji 会被误判成 280 字拦下。 */
      if (Array.from(text).length > 140) throw new Error('回复最多 140 字');
      let r;
      try {
        r = await this.call('comment_reply', {
          threadId: 'R_SO_4_' + String(songId),
          commentId: String(commentId),
          content: text,
        }, { noDedupe: true });
      } catch (e) {
        /* 与 addComment 同一套：未登录时上游回 301/250 */
        if (e && (e.needLogin || /301|250|401/.test(String(e.message)))) {
          const err = new Error('需要登录后才能回复');
          err.needLogin = true;
          throw err;
        }
        throw e;
      }
      const code = r && (r.code == null ? 200 : Number(r.code));
      if (code !== 200) {
        const e = new Error((r && r.message) || (code === 301 || code === 250 ? '需要登录后才能回复' : '回复失败'));
        if (code === 301 || code === 250 || code === 401) e.needLogin = true;
        throw e;
      }
      return r;
    },

    /**
     * 1.5.5：给一条评论点赞 / 取消点赞。
     *
     * 上游命令是 `comment_like` → `v1/comment/like`（三端对齐，见 server.js
     * 同名 case 的注释：path 形状与 add/reply **不同**，别去「统一」它）。
     *
     * `like` 必须是字符串 "true"/"false"：三端都按字符串判，
     * 传布尔的话 Rust 的 s() 会走 Number 分支、Java 的 optString 会得到 "true"
     * —— 看起来碰巧都能work，但 server.js 的 validateCommentLike 明确只收
     * 两个字符串，传布尔会 400。所以这里统一 String(!!on)。
     *
     * 未登录时上游回 301/250，与 add/reply 一样转成 needLogin，
     * 让界面提示「先登录」而不是弹一句接口错误。
     */
    async likeComment(songId, commentId, on) {
      const cid = String(commentId == null ? '' : commentId);
      if (!/^\d+$/.test(cid)) throw new Error('评论 id 不合法');
      let r;
      try {
        r = await this.call('comment_like', {
          threadId: 'R_SO_4_' + String(songId),
          commentId: cid,
          like: on ? 'true' : 'false',
        }, { noDedupe: true });
      } catch (e) {
        if (e && (e.needLogin || /301|250|401/.test(String(e.message)))) {
          const err = new Error('需要登录后才能点赞');
          err.needLogin = true;
          throw err;
        }
        throw e;
      }
      const code = r && (r.code == null ? 200 : Number(r.code));
      if (code !== 200) {
        const e = new Error((r && r.message)
          || (code === 301 || code === 250 ? '需要登录后才能点赞' : '点赞失败'));
        if (code === 301 || code === 250 || code === 401) e.needLogin = true;
        throw e;
      }
      return r;
    },

    /**
     * 第 16 条：发表评论。
     * 未登录时网易云会回 301/250，这里统一抛一个 needLogin 错误，
     * 让上层提示「先登录」而不是弹一句莫名的接口错误。
     */
    async addComment(songId, content) {
      const text = String(content || '').trim();
      if (!text) throw new Error('评论不能为空');
      /* 审查 M-1：与 replyComment 同一口径（码点），emoji 算 1 个字 */
      if (Array.from(text).length > 140) throw new Error('评论最多 140 字');
      /*
       * noDedupe：发评论是"必须逐次送达"的写操作。
       * 而且 _callOnce 对非 200/800/801/802 已经先抛错了，
       * 所以下面那段 `if (code !== 200)` 其实是**死代码** ——
       * 250/301 的"需要登录后才能评论"文案永远不执行，
       * 用户看到的是 call() 抛出来的通用错误。这里显式处理那个异常。
       */
      let r;
      try {
        r = await this.call('comment_add', { id: String(songId), content: text }, { noDedupe: true });
      } catch (e) {
        /* 未登录时上游回 301/250，语气说清楚点 */
        if (e && (e.needLogin || /301|250|401/.test(String(e.message)))) {
          const err = new Error('需要登录后才能评论');
          err.needLogin = true;
          throw err;
        }
        throw e;
      }
      const code = r && (r.code == null ? 200 : Number(r.code));
      if (code !== 200) {
        const e = new Error((r && r.message) || (code === 301 || code === 250 ? '需要登录后才能评论' : '发表失败'));
        if (code === 301 || code === 250 || code === 401) e.needLogin = true;
        throw e;
      }
      return r;
    },

    /**
     * 1.4.0 听歌识曲：把前端算好的指纹交给网易云识别。
     *
     * ## 这条命令与其余 22 条的五处不同（都是实测确认的，别「统一」掉）
     *
     * | 维度 | 其余命令 | audio_match |
     * |---|---|---|
     * | 上游主机 | music.163.com | **interface.music.163.com** |
     * | 加密 | weapi（AES+RSA） | **明文 form，不加密** |
     * | 登录态 | 大多数要 cookie | **完全不需要，裸请求就 200** |
     * | 三端实现 | Java / Rust / Node 各一份 | **也是三端各一份**（见下面「三端现在都有实现」） |
     * | 名单校验 | 三端路径必须一致 | **同样强制一致**：走独立上游端点逐字比对，不豁免 |
     *
     * 通道上它**两条都走**：APK 里由 Java 自己发明文请求（native 通道），
     * 浏览器 / 桌面端走同源 server.js（proxy 通道）。第一版只放行 proxy，
     * 理由是「识曲不走 weapi，所以只有 Node 侧能实现」—— 这个推理是错的，
     * APK 里根本没有 server.js。下面那段注释记了完整的踩坑过程。
     *
     * ## 三端请求头为什么不完全一样（1.4.0-2 审查 N-21）
     *
     * 三端打的是同一个上游端点，但请求头有差异。**这不是没对齐，是刻意保留** ——
     * 因为「要不要请求压缩」取决于各端 HTTP 栈能不能透明解压，硬凑一致会坏：
     *
     * | 头 | Java | Rust | server.js |
     * |---|---|---|---|
     * | `Origin` / `Referer` | 上游自己 | 上游自己 | 上游自己 |
     * | `Accept` | 通配（任意类型） | 同左 | 同左 |
     * | `Content-Type` | form + charset=UTF-8 | form + charset=UTF-8 | form + charset=UTF-8 |
     * | `Accept-Encoding` | `gzip` | 由 reqwest 的 `.gzip(true)` 代发 | **不发** |
     * | `Sec-Fetch-*` | 无 | 无 | 无 |
     *
     * `Accept-Encoding` 的差异是**技术约束**：Node 的 `http` 模块不自动解压，
     * 而 server.js 自己也没有 gunzip 逻辑，发了 gzip 就是把压缩字节当 JSON 去
     * `JSON.parse` —— 必然抛解析错，表现成「网页版识曲永远失败」。
     * 所以「让三端都发 gzip」是错的修法；反过来「让三端都不发」会让浏览器这条
     * 唯一通路白多传几十 KB。保留差异、写明理由，比强行统一安全。
     *
     * `Sec-Fetch-*` 三端都没有，这一项是**对齐的**：这几个头只由浏览器自己填，
     * 原生 HTTP 客户端手写它们属于「伪造浏览器指纹」，对网关风控不是加分项。
     * 真正影响风控画像的是 `Origin` / `Referer` 与 UA，这三项三端已一致。
     *
     * 改这些头之前请先实测（网关对来源敏感），不要凭「看起来更规范」就动。
     *
     * ## 返回值
     *
     * 上游给的是 `{data:{type, result:[{song:{...}, startTime}], noMatchReason}}`：
     *   · type: 1 = 命中；0 = 未命中（此时看 noMatchReason，10 是「没听清/没匹配」）
     * 这里映射成前端好用的 { matched, songs[], reason }，歌曲直接用 mapSongs，
     * 与搜索结果同一套结构 —— 识曲结果要能直接进播放队列。
     */
    async audioMatch(rawdata, duration) {
      const b64 = String(rawdata || '');
      if (!b64) throw new Error('指纹为空');
      /*
       * 通道检查 —— 这里**曾经判错过一次**，记下来免得再犯。
       *
       * 第一版写的是 `if (this.mode !== 'proxy') throw`，理由是「识曲不走 weapi，
       * 所以只有 Node 侧能实现」。这个推理是错的：APK 里根本没有 server.js，
       * 它必须由 Java 自己发这个明文请求。结果就是真机上点一次报一次
       * 「听歌识曲仅支持网页版」，而网页版反而正常 —— 一个只在真机暴露的 bug。
       *
       * 现在的判据是**能力**而不是模式：native 通道要求该端的原生桥真的
       * 实现了 audio_match，proxy 通道要求同源服务端可用。
       *
       * ===== 三端现在都有实现（1.4.0 审查 B-1 修完后的真实状态）=====
       *
       *   Java  : NeteaseClient.audioMatch()          → native 通道
       *   Rust  : netease.rs 的 "audio_match" 分支     → native 通道
       *   Node  : server.js 的 case 'audio_match'      → proxy  通道
       *
       * 这段注释原先写着「桌面端两者都没有，但它在更上层就把按钮藏起来了」——
       * 那是 1.4.0 中途的过时假设（当时 Rust 确实没实现，前端也确实没藏
       * 按钮，于是桌面端 100% 失败）。现在桌面端是真的能用了，
       * 别再把这句话当成设计依据。
       */
      if (this.mode !== 'native' && this.mode !== 'proxy') {
        throw new Error('在线功能未启用');
      }
      const r = await this.call('audio_match', {
        rawdata: b64,
        duration: Number(duration) || 6,
        /*
         * sessionId 是网易云要求的请求标识，它**不校验归属**（实测任意 UUID
         * 都能过）。用 crypto.randomUUID 为主；老 WebView（Android 7 的
         * WebView 没这个 API）退化成一段随机 hex —— 服务端只校验
         * 「十六进制 + 连字符」，所以两种都能过。
         */
        sessionId: (g.crypto && typeof g.crypto.randomUUID === 'function')
          ? g.crypto.randomUUID()
          : _fallbackSessionId(),
      }, { noDedupe: true });   // 识曲是「每次都该真发」的调用，不能去重

      const data = (r && r.data) || {};
      const list = Array.isArray(data.result) ? data.result : [];
      if (!list.length) {
        return {
          matched: false,
          songs: [],
          /* 把上游的原因码带出来：排障时能区分「没匹配」与「参数不对」 */
          reason: data.noMatchReason == null ? null : data.noMatchReason,
        };
      }
      /*
       * 上游每条是 {song, startTime}，startTime 是识别到的那一句在歌里的位置。
       * 前端只需要歌，但保留 matchAt 给 UI 显示「从 12:01 处认出」这种提示。
       */
      const songs = this.mapSongs(list.map((x) => x && x.song).filter(Boolean));
      return {
        matched: songs.length > 0,
        songs,
        matchAt: list[0] && typeof list[0].startTime === 'number' ? list[0].startTime : null,
      };
    },

    /** 设置页「测试连接」 */
    async test() {
      const t0 = performance.now();
      const r = await this.searchSongs('周杰伦', 1);
      return { ok: r.list.length > 0, ms: Math.round(performance.now() - t0), name: r.list[0] ? r.list[0].title : '' };
    },
  };

  /**
   * 老 WebView 没有 crypto.randomUUID 时的兜底 sessionId。
   *
   * 为什么不用 Math.random().toString(16) 一把梭：那只有 13 位、且重复率
   * 在多设备同时拍照识曲时不可忽略。这里用 4 段拼出 32 位 hex，
   * 熵够用且不需要任何新 API。
   * 注意：**不是**安全用途，只是请求 ID —— 不用 crypto 也能接受。
   */
  function _fallbackSessionId() {
    const hex = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
    return hex() + '-' + hex().slice(0, 4) + '-' + hex().slice(0, 4) + '-' + hex();
  }

  g.Netease = Netease;
  /* 扫码状态码：export 给 app.js 的扫码状态机，保证两边用同一份名单 */
  Netease.QR_STATES = QR_STATES;
  Netease.QR_STATE_CODES = QR_STATE_CODES;
})(window);
