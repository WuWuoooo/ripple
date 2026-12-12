#!/usr/bin/env node
/**
 * Ripple 本地服务器（浏览器 / PWA 模式用）
 *
 * 1. 静态托管 app/ 目录（代码类资源 no-cache + ETag，改了就生效）
 * 2. POST /ncm/<cmd>  —— 真·网易云代理：Node 侧做 weapi 加密 + 带登录 cookie，
 *    和 APK 里 Java 的 NeteaseClient 是同一套协议（见 app/js/netease.js）
 *    鉴权：同源 + X-Ripple-Token，另按 IP 做令牌桶限流
 * 3. /ripple-token.js —— 页面加载时下发短期令牌（签发走 issueToken + 浏览器信号判定）
 *
 * 用法：node server.js [PORT] [--data-dir <目录>]
 * 手机与电脑同一 Wi-Fi 时，用打印出来的局域网地址访问即可。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

/*
 * 安全判定（Host 白名单 / 同源 / 令牌有效性 / 上游路径）都在这个模块里。
 * 它们以前散在本文件：签发端一套、鉴权端另一套，1.2.1 的 S-01
 * （.local 页面签得出令牌但 API 全 403）就是两套逻辑漂移造成的。
 * 拆出去还有个收益：这些纯函数能直接 require，配上了自动化测试。
 */
const sec = require('./server-security');

/*
 * R-30：数据目录（.ripple-cookie / .ripple-token）默认仍是脚本所在目录，
 * 但允许 --data-dir <路径> 指到别处。默认目录在 /sdcard 这类 fuse 挂载上
 * chmod 是空操作（实测 0660），想真正 0600 就得把数据放进私有目录。
 * 解析放在最前面：后面的 COOKIE_FILE / TOKEN_FILE 都依赖它。
 *
 * H-9：同时解析 --lan（局域网开关）。理由见下面 LAN_ENABLED 的注释。
 */
let DATA_DIR = __dirname;
/* 显式开启局域网监听（`--lan` 或 RIPPLE_LAN=1）；默认只监听回环 */
let LAN_ENABLED = process.env.RIPPLE_LAN === '1' || process.env.RIPPLE_LAN === 'true';
const POSITIONAL = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--data-dir') {
    const v = process.argv[++i];
    if (!v) {
      console.error('\n  --data-dir 缺少目录路径，例如：'
        + 'node server.js 8080 --data-dir /data/data/<pkg>/files/ripple\n');
      process.exit(1);
    }
    DATA_DIR = path.resolve(v);
  } else if (a.startsWith('--data-dir=')) {
    DATA_DIR = path.resolve(a.slice('--data-dir='.length));
  } else if (a === '--lan' || a === '--lan=1' || a === '--lan=true') {
    LAN_ENABLED = true;
  } else if (a === '--no-lan' || a === '--lan=0' || a === '--lan=false') {
    /* 显式关掉：RIPPLE_LAN=1 但想临时只监听本机时，命令行能覆盖环境变量 */
    LAN_ENABLED = false;
  } else if (a === '--help' || a === '-h') {
    console.log('\n  用法：node server.js [PORT] [--data-dir <目录>] [--lan]\n'
      + '\n    PORT          监听端口，默认 8080\n'
      + '    --data-dir    数据目录（.ripple-cookie / .ripple-token 放这里）\n'
      + '    --lan         允许同一局域网内的设备访问（默认只监听 127.0.0.1）\n'
      + '                  等价于环境变量 RIPPLE_LAN=1\n'
      + '\n  为什么默认只监听本机：令牌的签发门槛只有可伪造的请求头，\n'
      + '  对同网段的设备不构成防线。详见 SECURITY.md。\n');
    process.exit(0);
  } else {
    POSITIONAL.push(a);
  }
}
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
} catch (e) {
  console.error('\n  数据目录不可用：' + DATA_DIR + '\n  ' + (e && e.message) + '\n');
  process.exit(1);
}

/*
 * H-9：监听地址。
 *
 * 以前无条件 listen(PORT, '0.0.0.0')，配合「Host 白名单包含本机所有网卡 IP」
 * 与「令牌签发只看可伪造的 Sec-Fetch-* 头」，构成一条完整的越权链：
 * 同网段任何设备 → Host 用 192.168.x.x 过白名单 → 伪造 Sec-Fetch 头签令牌
 * → 令牌绑定的是它自己的 IP，恰好能用 → 带着 .ripple-cookie 的 MUSIC_U
 * 调用 /ncm/like、/ncm/comment_add、/ncm/logout。
 *
 * 所以默认收窄到回环（127.0.0.1 + ::1），局域网访问变成**用户主动开启**的行为。
 * 开启后仍然有上述限制，SECURITY.md 的威胁模型按实际能力写。
 */
const LISTEN_HOST = LAN_ENABLED ? '0.0.0.0' : '127.0.0.1';

/*
 * 端口必须是 1-65535 的纯数字。
 * 以前直接 Number() 后丢给 listen()：传 abc 会得到 NaN → listen 抛 RangeError
 * → 被 uncaughtException 兜住 → 进程以退出码 0 结束，用户以为服务已经起来了。
 * 但只判 Number.isInteger 还不够：Number('0x50')=80、Number('8e3')=8000，
 * 与「1-65535 的整数」这句提示不符，所以先用正则限定十进制写法。
 */
const RAW_PORT = String(POSITIONAL[0] || process.env.PORT || '8080');
if (!/^\d+$/.test(RAW_PORT)) {
  console.error('\n  端口参数非法：' + RAW_PORT + '\n'
    + '  需要一个 1-65535 的十进制整数，例如：node server.js 8081\n');
  process.exit(1);
}
const PORT = Number(RAW_PORT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error('\n  端口参数非法：' + RAW_PORT + '\n'
    + '  需要一个 1-65535 的整数，例如：node server.js 8081\n');
  process.exit(1);
}
const ROOT = path.join(__dirname, 'app');
const HOST = 'https://music.163.com';
/*
 * 1.4.0 听歌识曲的上游。
 *
 * 为什么是**另一个主机**：weapi 全部在 music.163.com 下，而识曲
 * （/api/music/audio/match）只在 interface.music.163.com 上提供 ——
 * 打 music.163.com 那个 path 会 404。两者也不能共用一个变量：
 * host 是「这个请求要不要加密」这条不变式的一半（见 assertAudioMatchPath 注释）。
 */
const AUDIO_MATCH_HOST = 'https://interface.music.163.com';

/* ================= weapi 加密 ================= */

const IV = Buffer.from('0102030405060708');
const PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud');
const MODULUS = Buffer.from(
  'e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135' +
  'fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b9' +
  '7ddef52741d546b8e289dc6935b3ece0462db0a22b8e7', 'hex');
const EXPONENT = BigInt(65537);
const B62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function aesCbcB64(text, key) {
  const c = crypto.createCipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]).toString('base64');
}

/** textbook RSA（无 padding），输入左侧补 0 到 128 字节 */
function rsaNoPadding(buf) {
  const block = Buffer.alloc(128);
  buf.copy(block, 128 - Math.min(buf.length, 128));
  let m = BigInt('0x' + block.toString('hex'));
  const n = BigInt('0x' + MODULUS.toString('hex'));
  let c = 1n;
  let e = EXPONENT;
  while (e > 0n) {
    if (e & 1n) c = (c * m) % n;
    m = (m * m) % n;
    e >>= 1n;
  }
  let hex = c.toString(16);
  if (hex.length < 256) hex = '0'.repeat(256 - hex.length) + hex;
  return hex;
}

function weapiForm(obj) {
  const text = JSON.stringify(obj || {});
  let sk = '';
  for (let i = 0; i < 16; i++) sk += B62[crypto.randomInt(62)];
  const first = aesCbcB64(text, PRESET_KEY);
  const params = aesCbcB64(first, Buffer.from(sk, 'utf8'));
  const encSecKey = rsaNoPadding(Buffer.from(sk.split('').reverse().join(''), 'utf8'));
  return 'params=' + encodeURIComponent(params) + '&encSecKey=' + encodeURIComponent(encSecKey);
}

/* ================= 会话 cookie ================= */

/* ================= 访问令牌（R-13：页面加载时轮换的短期令牌） ================= */

/*
 * /ncm/ 会带着你的网易云登录态，绝不能对任意网页敞开。
 *
 * 旧做法有两处问题（R-13）：
 *  · 令牌是一份长期有效的固定值，一旦泄露就永久可用；
 *  · /ripple-token.js 只看 Sec-Fetch-Site，而这个头客户端可以随便伪造，
 *    任何能在同机执行 curl 的程序加一个 -H 就能把令牌拿走（已实测）。
 *
 * 现在改成「页面加载时签发的短期令牌」：
 *  · 令牌 = 16 字节随机数，默认 30 分钟 TTL，并且绑定签发时的客户端 IP；
 *  · 每次页面请求 /ripple-token.js 就轮换一次：新令牌入列，只保留 TOKEN_KEEP_PREV
 *    个旧令牌当灰度窗口（正在飞的在途请求不至于立刻 401），更早的立即失效；
 *    窗口从 2 提到 5 是 S-02 的整改：令牌表是**全局**的，两台以上局域网设备
 *    先后刷新页面时，槽位不够用（见 TOKEN_PER_IP）—— 一台设备一加载，另一台正在听的令牌就被
 *    挤出窗口，成片 401。5 个旧令牌 = 最多约 6 台设备交替刷新还能共存
 *    （见 SECURITY.md「访问令牌」一节的多设备上限），TTL 不变，安全窗口没被拉长；
 *  · 令牌表落在 .ripple-token（0600，JSON），服务重启后已打开的页面还能继续用；
 *  · 签发端保留 Host 白名单 + Sec-Fetch-Site，并追加
 *    「Sec-Fetch-Mode 或 Origin/Referer 必须是本站」这一条（见 browserSignalOk）。
 *    这层挡的是**盲发**的跨站请求：网页 JS 改不了 Sec-Fetch-*，所以别的网站
 *    偷偷 fetch 你的令牌会被挡。但它拦不住同机上能执行程序的伪造 ——
 *    实测同时带头 `Sec-Fetch-Site: same-origin` + `Sec-Fetch-Mode: no-cors`
 *    就能签出令牌。真正的约束是 TTL + IP 绑定 + 轮换（见 SECURITY.md 的威胁模型）。
 *  · 只接受 GET：签发即轮换（会挤掉别人的槽位），HEAD/POST 签发纯属白耗窗口，
 *    预取/预渲染/杂散请求都可能踩到（S-02）。
 *
 * 前端协议保持不变：仍然请求 /ripple-token.js，仍然读 window.RIPPLE_TOKEN。
 */
const TOKEN_FILE = path.join(DATA_DIR, '.ripple-token');
/*
 * 测试/调试时可覆盖（例如 RIPPLE_TOKEN_TTL_MS=20000 观察过期后的 401）。
 *
 * S-02 讨论过「把默认 TTL 再调短」：结论是**不调**。前端只在页面加载时取一次令牌
 * （index.html 的 <script src="/ripple-token.js">），拿到 401 也不会自动续签。
 * 而这是个「打开就一直放着听歌」的播放器 —— TTL 一旦短于用户开着的时长，
 * 到时接口就全 401 并提示「请用最新 server.js 打开本页」，属于把安全焦虑转嫁成可用性 bug。
 * 而且缩短 TTL 对同机攻击者的收益≈0：那种程序随时能再签一份（见 SECURITY.md 的威胁模型）。
 * 真正该收紧的方向是浏览器侧挑战（cookie / nonce 校验），本轮不做。
 */
const TOKEN_TTL_MS = (() => {
  const raw = Number(process.env.RIPPLE_TOKEN_TTL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return 30 * 60 * 1000;
  return Math.min(Math.max(raw, 10 * 1000), 24 * 60 * 60 * 1000);
})();
/*
 * 轮换时保留的旧令牌个数 —— **按来源 IP 分桶，每桶保留这么多个**。
 *
 * S-02（1.2.3）：这里曾经是 2（全局 3 槽），令牌表是全局的、不分设备，
 * 三台设备先后加载页面就把第一台的令牌挤掉了，表现是「谁刷新谁好使、别人全 401」。
 * 当时把数字提到 5，但**没有解决结构问题**。
 *
 * S-01（1.3.0 审查）：全局单表 + 按 IP 限流的组合意味着 —— 任一来源只要在
 * 自己的配额内连刷 6 次，就能把整张表填满成自己的令牌，其他来源的令牌被
 * `slice(0, 6)` 全部挤掉。而签发端点**不需要任何令牌**（唯一的门槛
 * browserSignalOk 只要求 Sec-Fetch-* 头存在，伪造零成本），所以同网段任何
 * 设备/进程都能让正在听歌的设备成片 401，且前端只在页面加载时取一次令牌、
 * 不会自动续签 —— 攻击者可定时刷，使刷新也无效。
 *
 * 现在改成 Map<ip, [{t, exp}]>：每个来源有自己的窗口，互相挤不到。
 * 单 IP 的在用令牌再设上限 TOKEN_PER_IP，避免一台设备开 6 个标签页互挤。
 */
const TOKEN_KEEP_PREV = 5;
/* 单个 IP 最多同时持有几个有效令牌（= KEEP_PREV + 1，与旧语义一致） */
const TOKEN_PER_IP = TOKEN_KEEP_PREV + 1;
const TOKEN_ISSUE_PER_MIN = 30;     // 每个 IP 每分钟最多签发多少个（防刷爆轮换窗口）

/**
 * 当前有效令牌：Map<归一化 IP, [{ t, exp }]>，每桶新的在前。
 *
 * 注意桶里**不存 ip** —— 键就是 ip，避免出现「key 是 A、记录里 ip 是 B」
 * 这种自相矛盾的状态。鉴权时按请求来源 IP 直接查自己的桶。
 */
let tokenMap = new Map();
/** 已经告过警的来源 IP（H-9 的 D 项：每个来源只吵一次，别刷屏） */
const seenIssueIps = new Set();

const normIp = sec.normIp;
const isLoopbackIp = sec.isLoopbackIp;

/**
 * 丢掉所有桶里的过期令牌；只在真的清掉了东西时才重建 Map，
 * 避免每次鉴权都新建对象。整体为空时顺手返回空 Map。
 */
function pruneTokens(now) {
  let changed = false;
  for (const [ip, arr] of tokenMap) {
    const keep = sec.pruneTokens(arr, now);
    if (keep !== arr) {
      changed = true;
      if (keep.length) tokenMap.set(ip, keep);
      else tokenMap.delete(ip);
    }
  }
  if (changed) saveTokenStore();
}

function loadTokenStore() {
  let raw = '';
  try { raw = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (e) { return; }
  if (!raw) return;
  try {
    const j = JSON.parse(raw);
    /*
     * v:2 的旧文件是 { v:2, tokens: [{t, ip, exp}] } —— 全局单表。
     * 读进来时按 ip 字段重新分桶（兼容，不丢已签发的令牌）。
     */
    const arr = (j && Array.isArray(j.tokens)) ? j.tokens : [];
    const map = new Map();
    for (const e of arr) {
      if (!e || typeof e.t !== 'string' || !/^[a-f0-9]{32}$/.test(e.t)) continue;
      const ip = normIp(e.ip);
      const bucket = map.get(ip) || [];
      if (bucket.length >= TOKEN_PER_IP) continue;
      bucket.push({ t: e.t, exp: Number(e.exp) || 0 });
      map.set(ip, bucket);
    }
    tokenMap = map;
    pruneTokens(Date.now());
  } catch (e) {
    /* 旧版本文件里就是一行裸令牌，直接丢弃，按新格式重建（下次签发时写盘） */
    tokenMap = new Map();
  }
}

function saveTokenStore() {
  /* R-14 同款：先写临时文件再 rename，写到一半被杀不会留下半截 JSON */
  const tmp = TOKEN_FILE + '.tmp-' + process.pid;
  try {
    /* 落盘格式保持「扁平数组 + 每条带 ip」，与旧版本兼容（读回时会重新分桶） */
    const flat = [];
    for (const [ip, arr] of tokenMap) for (const e of arr) flat.push({ t: e.t, ip: ip, exp: e.exp });
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, tokens: flat }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, TOKEN_FILE);
    try { fs.chmodSync(TOKEN_FILE, 0o600); } catch (e) {}
  } catch (e) {
    console.warn('[ripple] 令牌表写入失败（' + TOKEN_FILE + '）：' + (e && e.message));
    try { fs.unlinkSync(tmp); } catch (e2) {}
  }
}

/**
 * 签发新令牌并旋转 —— **只旋转该来源自己的桶**。
 *
 * 这是 S-01 的核心修复：以前是全局 unshift + slice，任何来源刷 6 次就能
 * 把别人的令牌全部挤掉。现在每个 IP 有自己的窗口，A 刷爆只影响 A 自己。
 *
 * H-9 的 D 项：**首次见到某个来源 IP 时打一行醒目日志**。
 * 开了 `--lan` 之后，令牌机制对同网段主动攻击不构成防线（见 SECURITY.md），
 * 所以至少要让用户能「看见」有陌生设备来签过令牌，而不是毫无痕迹。
 */
function issueToken(ip) {
  const now = Date.now();
  pruneTokens(now);
  const me = normIp(ip);
  const t = crypto.randomBytes(16).toString('hex');
  const bucket = (tokenMap.get(me) || []).filter((e) => now < e.exp);
  bucket.unshift({ t: t, exp: now + TOKEN_TTL_MS });
  tokenMap.set(me, bucket.slice(0, TOKEN_PER_IP));
  saveTokenStore();
  if (!seenIssueIps.has(me)) {
    seenIssueIps.add(me);
    /* 回环地址是用户自己，不用吵；其余来源都值得看一眼 */
    if (!isLoopbackIp(me)) {
      console.log('\n  ⚠️  有非本机来源签发了访问令牌：' + me
        + (LAN_ENABLED ? '（服务已用 --lan 对外监听）' : '（服务只监听本机，这不该出现）') + '\n'
        + '     如果这不是你自己的设备，请立刻 Ctrl+C 停掉服务，'
        + '并检查 .ripple-cookie 是否已泄露（登录态可能已被使用）。\n');
    }
  }
  return t;
}

/** 令牌是否有效：必须属于该来源 IP 的桶、存在、且未过期 */
function tokenValid(got, ip) {
  pruneTokens(Date.now());
  const bucket = tokenMap.get(normIp(ip));
  if (!bucket || !bucket.length) return false;
  const v = String(got || '');
  if (!v) return false;
  const now = Date.now();
  return bucket.some((e) => e && e.t === v && now < e.exp);
}

/** 诊断用：当前令牌总数与各来源的持有量（不含令牌值本身） */
function tokenStats() {
  const byIp = [];
  let total = 0;
  for (const [ip, arr] of tokenMap) { byIp.push(ip + '×' + arr.length); total += arr.length; }
  return { total: total, byIp: byIp };
}

loadTokenStore();
try { if (fs.existsSync(TOKEN_FILE)) fs.chmodSync(TOKEN_FILE, 0o600); } catch (e) {}
checkSecretMode(TOKEN_FILE);

/*
 * chmod 在 Android 内部存储（/sdcard，fuseblk）上是空操作：写完读回来还是 660。
 * 这里读回实际 mode 核对，不符就大声提醒 —— 不要抛错退出，服务还能正常用，
 * 只是「同机其它 App 读不到」这个承诺不成立，用户得知道。
 */
function checkSecretMode(file) {
  let mode;
  try { mode = fs.statSync(file).mode & 0o777; } catch (e) { return; }
  if (mode === 0o600) return;
  const got = '0' + mode.toString(8);
  console.warn('\n  ⚠️  安全警告：' + path.basename(file) + ' 的实际权限是 ' + got
    + '，不是预期的 0600。\n'
    + '     chmod 在当前文件系统（如 /sdcard 的 fuse 挂载）上是空操作，\n'
    + '     同机其它应用可能读到这个文件里的登录态 / 访问令牌。\n'
    + '     建议用 --data-dir 把数据目录指到应用私有目录再跑，例如：\n'
    + '       node server.js 8080 --data-dir /data/data/<pkg>/files/ripple\n');
}

/*
 * B-3：Host 头是客户端可控的，不能只拿它跟 Origin 互相比对。
 *
 * 攻击方式（已实测可行）：把 evil.example.com 解析到 127.0.0.1:8080，
 * 浏览器发起请求时 Host 与 Origin 都是 evil.example.com → 两者相等 → 同源通过，
 * /ripple-token.js 直接把令牌吐给恶意页面。Sec-Fetch-Site 还必然是 same-origin，
 * 所以它也不能单独当判据。
 *
 * 修法：只接受「本机实际可达的 Host」（localhost / 127.0.0.1 / 本机网卡 IP / .local 主机名），
 * 其余一律 421，连静态文件都不给。
 *
 * R-26：以前是启动时把网卡 IP 拷进 Set，手机切 Wi-Fi 或 IP 变了之后新地址一律 421，
 * 只能重启服务。现在改成**实时查询**网卡，带 5 秒短缓存（同一页面会连发几十个请求，
 * 不缓存的话每个请求都要枚举一次网卡）。
 */
const LOCAL_HOST_NAMES = sec.LOCAL_HOST_NAMES;
const HOST_CACHE_MS = 5 * 1000;

let hostCache = { at: 0, set: new Set(LOCAL_HOST_NAMES) };

/**
 * 当前本机可达的 Host 集合（5 秒缓存）。
 *
 * H-9：**没开 `--lan` 时只放回环地址，不枚举网卡。**
 * 以前无条件把 os.networkInterfaces() 里所有非内部 IP 都加进白名单，
 * 于是局域网设备用 `Host: 192.168.x.x:8080` 就能过这一关 —— 而服务当时
 * 也确实监听 0.0.0.0，于是「Host 白名单」这道 DNS rebinding 防线对同网段
 * 完全失效。现在收窄监听地址的同时，白名单也同步收窄，两边口径一致：
 * 服务听不到的地方，就不该出现在「允许的 Host」名单里。
 */
function allowedHosts() {
  const now = Date.now();
  if (now - hostCache.at < HOST_CACHE_MS) return hostCache.set;
  const set = new Set(LOCAL_HOST_NAMES);
  if (LAN_ENABLED) {
    try {
      const ifs = os.networkInterfaces();
      Object.keys(ifs).forEach((name) => {
        (ifs[name] || []).forEach((i) => {
          if (!i || !i.address) return;
          const a = String(i.address).toLowerCase();
          set.add(a);
          /*
           * 审查 S-06：IPv6 必须同时收**带方括号**的形式。
           *
           * 白名单以前只存裸 IPv6（240e:565:...），而浏览器/客户端发来的 Host
           * **一定带方括号**（[240e:565:...]:18080）。hostKey 对 [..] 保留方括号，
           * 与集合里的裸地址永远不相等 → 双栈环境下 IPv6 访问一律 421，
           * 而 421 正文里拼出来的 URL 用的是带方括号的正确写法、照着点还是 421。
           * 表现就是「地址明明在允许列表里，就是进不去，而且无法自救」。
           */
          if (a.includes(':')) set.add('[' + a + ']');
        });
      });
    } catch (e) {}
  }
  hostCache = { at: now, set: set };
  return set;
}

/** `.local` 只在开了 `--lan` 时才有意义（只监听回环时解析不到本机） */
function mdnsAllowed() {
  return LAN_ENABLED;
}

/**
 * Host 是否被接受（白名单 + `.local`）。
 * 判定本身在 server-security.js：签发令牌和 API 鉴权必须走同一个函数，
 * 否则又会出现「页面能开、令牌能签，但 API 全 403」那种两边口径不一致的问题。
 */
function hostAllowed(req) {
  return sec.hostAllowed(req, allowedHosts(), mdnsAllowed());
}

/** 421 响应体：把当前允许的 Host 列表带上，用户自己就能判断该怎么访问 */
function hostRejectBody(req) {
  const raw = String(req.headers.host || '').toLowerCase().trim();
  const list = [];
  try {
    allowedHosts().forEach((h) => {
      if (h === '0.0.0.0') return;
      /* 当前请求的 Host 已经实际可用，没必要再列一遍（它被拒说明不在白名单里） */
      list.push(h);
    });
  } catch (e) {}
  /* IPv4 / localhost 排在前面；IPv6 裸地址拼 URL 要加方括号，否则出来的链接是废的 */
  const urlFor = (h) => {
    if (h.startsWith('[')) return 'http://' + h + ':' + PORT + '/';
    if (h === '::1') return 'http://[::1]:' + PORT + '/';
    if (h.includes(':')) return 'http://[' + h + ']:' + PORT + '/';
    return 'http://' + h + ':' + PORT + '/';
  };
  /*
   * S-06 配套：白名单现在同时有「裸 IPv6」与「[IPv6]」两种写法，
   * 展示时只保留裸的（urlFor 会自己补方括号），避免 421 页面里同一个地址列两遍。
   */
  const seen = new Set();
  const dedup = list.filter((h) => {
    const key = h.replace(/^\[|\]$/g, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  list.length = 0;
  list.push(...dedup);
  const v4 = list.filter((h) => !h.includes(':') || h === 'localhost').sort();
  const v6 = list.filter((h) => h.includes(':') && h !== 'localhost').sort();
  return 'misdirected request: host not allowed\n'
    + '\n'
    + '  请求的 Host: ' + (raw || '(空)') + '\n'
    + '  当前允许的 Host（每 5 秒自动刷新，换网络/IP 变了不用重启）:\n'
    + v4.concat(v6).map((h) => '    ' + h + '\n      → ' + urlFor(h) + '\n').join('')
    + '    <主机名>.local       （mDNS，同一局域网内可直接用）\n'
    + '\n'
    + '  若确实要用别的域名（如反向代理），请让代理把 Host 改成上面某个值。\n';
}

/** 同源判定：Origin 与本机白名单 + 本次请求的 Host 比对（判定逻辑见 server-security.js） */
function originAllowed(req) {
  return sec.originAllowed(req, allowedHosts(), mdnsAllowed());
}

/*
 * R-13：/ripple-token.js 的门槛。
 *
 *  ① Host 白名单 —— DNS rebinding 挡在这里（Sec-Fetch-Site 在那种场景下必然是
 *     same-origin，所以它只能当辅助，不能当判据）；
 *  ② 浏览器信号 —— **Origin 或 Referer 必须真的对得上本站**（H-9 的 B 项）。
 *     这两个头是浏览器的禁止修改头，同源页面发出去的才有能对上的值；
 *     Sec-Fetch-* 只能当辅助（无头客户端随便填）。改前只要 no-cors 就放行，
 *     更早的版本连来源都不看 —— 那种门槛对 `curl -H` 等于没有。
 *  ③ 令牌本身是短期 + IP 绑定 + 每次加载轮换（见 issueToken）。
 *
 * 最关键的一层其实不在这个函数里，而是「默认只监听 127.0.0.1」：
 * 上面这些头判定对**能执行程序**的客户端永远只是礼貌层，把服务收在回环里
 * 才是真正的边界（见 LISTEN_HOST 与 SECURITY.md 的威胁模型）。
 *
 * 注意：这里不做「只允许一次」——index.html 与 SW 都可能重复取同一个脚本，
 * 一次性会导致页面刷新后立刻失效。用 TTL + 轮换达到同样的目标。
 */
function browserSignalOk(req) {
  return sec.browserSignalOk(req, allowedHosts(), mdnsAllowed());
}

function tokenEndpointAllowed(req) {
  if (!hostAllowed(req)) return false;
  return browserSignalOk(req);
}

/* 每个 IP 的令牌签发限流：轮换窗口只有 3 个槽位，不限制的话别人能把它刷没 */
function issueTokenLimited(req) {
  const waitS = rateLimitTake(normIp(clientIp(req)) + '|tok', TOKEN_ISSUE_PER_MIN);
  return waitS;
}

const COOKIE_FILE = path.join(DATA_DIR, '.ripple-cookie');
let cookieJar = '';
/** 串行化 Set-Cookie 合并，避免并发响应互相覆盖 */
let cookieWriteChain = Promise.resolve();
/**
 * 登录代际（审查 S-03）。
 *
 * logout 时自增。慢请求发出时记下当时的代际，它的 Set-Cookie 回来时若
 * 代际已经变了，说明期间用户登出过 → 直接丢弃，不许把登录态复活。
 *
 * 以前 server.js 的注释明确写着「断开后直接返回：不写响应，也不让上游的
 * Set-Cookie 覆盖用户当前会话」，但 closed 只在「写响应」分支里被检查，
 * 而 cookie 的合并/写盘发生在 ncmPost 内部的 res.on('end') 闭包里 ——
 * 那个闭包完全看不到 closed，于是：
 *   慢请求在飞 → 用户 logout 清空 jar 并落盘 → 慢请求的 Set-Cookie 回来
 *   → 加回 MUSIC_U → 写盘 → 登录态复活（实测 2.6 秒后 .ripple-cookie 被写回）
 */
let cookieEpoch = 0;
try { cookieJar = fs.readFileSync(COOKIE_FILE, 'utf8').trim(); } catch (e) {}
/* 这个文件里是明文的 MUSIC_U 登录态，期望权限 0600（生效与否由 checkSecretMode 核对） */
try { if (fs.existsSync(COOKIE_FILE)) fs.chmodSync(COOKIE_FILE, 0o600); } catch (e) {}
checkSecretMode(COOKIE_FILE);

/* ================= 速率限制（按 IP 的内存令牌桶） ================= */

/*
 * /ncm/* 每命中一次就是一次真实的网易云 weapi 请求，带着用户的 cookie。
 * 不做限流的话，同网段设备（或用户自己写错的循环）能轻易把账号送进风控。
 * 令牌桶：容量 = 每分钟上限，按秒匀速回填；桶表定期清理，不会无限增长。
 */
const RATE_LIMIT_PER_MIN = 60;
const RATE_WINDOW_MS = 60 * 1000;
const BUCKET_IDLE_MS = 10 * 60 * 1000;   // 空闲超过 10 分钟的桶直接回收
const buckets = new Map();               // key: 'ip|bucketName' → { tokens, ts }

function clientIp(req) {
  const ip = (req.socket && req.socket.remoteAddress) || '';
  return String(ip).replace(/^::ffff:/, '') || 'unknown';
}

/** 命中返回 0；限流则返回建议的 Retry-After 秒数 */
function rateLimitTake(key, perMin) {
  const now = Date.now();
  const refillPerMs = perMin / RATE_WINDOW_MS;
  let b = buckets.get(key);
  if (!b) {
    b = { tokens: perMin, ts: now };
    buckets.set(key, b);
  } else {
    b.tokens = Math.min(perMin, b.tokens + (now - b.ts) * refillPerMs);
    b.ts = now;
  }
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return 0;
  }
  return Math.max(1, Math.ceil((1 - b.tokens) / refillPerMs / 1000));
}

const bucketSweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) {
    if (now - b.ts > BUCKET_IDLE_MS) buckets.delete(k);
  }
}, 5 * 60 * 1000);
if (bucketSweeper.unref) bucketSweeper.unref();   // 不阻止进程退出

function cookieMap(raw) {
  const m = {};
  (raw || '').split(';').forEach((p) => {
    const s = p.trim();
    const i = s.indexOf('=');
    if (i > 0) m[s.slice(0, i)] = s.slice(i + 1);
  });
  return m;
}
function cookieStr(m) {
  return Object.entries(m).map(([k, v]) => k + '=' + v).join('; ');
}
/*
 * R-14：以前直接 writeFileSync 原地截断重写。
 * 进程在写一半时被杀 / 磁盘满，会留下半截 cookie，下次启动读到残值 → 「莫名掉登录」，
 * 而且 catch (e) {} 连一行日志都没有。改成「写临时文件 + rename 原子替换」，
 * 失败时明确 warn 一条，用户至少能在控制台看见。
 */
function saveCookie() {
  const tmp = COOKIE_FILE + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(tmp, cookieJar, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, COOKIE_FILE);
    /* rename 不会改权限，重新 align 一次；在某些挂载上（如 /sdcard）这一步是空操作 */
    try { fs.chmodSync(COOKIE_FILE, 0o600); } catch (e) {}
  } catch (e) {
    console.warn('[ripple] 会话 cookie 写入失败（' + COOKIE_FILE + '）：' + (e && e.message));
    try { fs.unlinkSync(tmp); } catch (e2) {}
  }
}
function csrfToken() {
  return cookieMap(cookieJar).__csrf || '';
}

/* ================= 网易云请求 ================= */

const UA = 'Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/124.0.0.0 Mobile Safari/537.36';

/*
 * 上游路径校验（实现在 server-security.js，那里连注释一起搬过去了）。
 * ncmCall 的 switch 是逻辑白名单，但它靠字符串拼出 path，
 * 只要某个命令把用户参数直接拼进路径（comments 就是这样），
 * `x/../../../../user/level` 这种就能靠 WHATWG URL 的 .. 归一化跳出白名单。
 * 真正的关口在**拼 URL 之前**检查原始 path：
 * 只允许 [a-z0-9/_-]，天然排除了 `.`、`..`、`%`、`\`、`?`、`#` 等一切
 * 能改变路径含义的字符。归一化后的 pathname 再校验一次，纯属纵深防御。
 */
function assertUpstreamPath(rawPath, url) {
  sec.assertUpstreamPath(rawPath, url);
}

/*
 * 1.4.0 听歌识曲的路径校验（实现在 server-security.js）。
 * 与上面分开一整条而不是加个分支：这条走的是**另一个上游主机**，
 * 而且 path 是常量、不是 weapi 前缀。理由详见 server-security.js 里的注释。
 */
function assertAudioMatchPath(rawPath, url) {
  sec.assertAudioMatchPath(rawPath, url);
}

/*
 * 上游响应体上限（审查 S-10）。
 * 请求方向已有 256KB 上限，响应方向以前完全没有 —— 实测单请求可累积到 214MB、
 * 两并发 1491MB RSS。这里给一个宽松但有限的上限：正常接口响应最大也就几 MB
 * （歌单 tracks、评论列表），16MB 足够，超出说明上游行为异常。
 */
const MAX_UPSTREAM_BODY = 16 * 1024 * 1024;

/**
 * L-8：按**真实 UTF-8 字节**累计的字节计数器。
 *
 * 为什么单独提出来：请求方向的同一件事（R-20）在 handleRequest 里手写了一份，
 * 响应方向（L-8）原本还按 `data.length` 判 —— 也就是 UTF-16 码元数。
 * `res.setEncoding('utf8')` 之后，一个中文 3 字节只算 1、一个 emoji 4 字节只算 2，
 * 于是 16MB 的上限在全中文响应下实际能吃到约 48MB。
 * 提成唯一实现后，判据只有一份，并由 tests/server-http.test.js 的两条用例盯着：
 * 一条跑「字节 vs 码元」单元对抗，一条用假上游推全中文大响应验真实接线。
 *
 * add(chunk) 的语义：加入本次 chunk 后**总量超限**返回 true，调用方据此中止。
 * 超限的那一块不进入累积的 body（与以前「先判断、再 data += c」的行为一致）。
 */
function makeByteCounter(limit) {
  let bytes = 0;
  return {
    add(chunk) {
      bytes += Buffer.byteLength(chunk, 'utf8');
      return bytes > limit;
    },
    get bytes() { return bytes; },
  };
}

function ncmPost(path, body) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(HOST + '/weapi/' + path);
      assertUpstreamPath(path, url);
    } catch (e) {
      return reject(e);
    }
    const form = weapiForm(body);
    url.searchParams.set('csrf_token', csrfToken());

    /*
     * 审查 S-01（1.3.4）：代际必须在**发出请求之前**采样。
     *
     * 以前这行写在 https.request 的响应回调里 —— 那是响应头到达的时刻，
     * 而那时用户可能早就点过退出了（cookieEpoch 已自增）。
     * 采到的是新代际，后面 `epochAtStart !== cookieEpoch` 永远相等，
     * 保护完全失效：一个慢请求（status 串发的 vip/level/like、大歌单）
     * 的 Set-Cookie 会在登出之后把 MUSIC_U 合并回 cookieJar 并写盘，
     * 下次启动又处于登录态。这是 1.2.2 审查 S-03 的不完整修复 ——
     * 代际机制建对了，采样点放错了。
     */
    const epochAtStart = cookieEpoch;
    const req = https.request({
      host: url.host,
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'User-Agent': UA,
        Referer: 'https://music.163.com/',
        Origin: 'https://music.163.com',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(form),
        Accept: '*/*',
        Cookie: 'os=android; appver=8.9.70; osver=13; ' + cookieJar,
      },
    }, (res) => {
      let data = '';
      /*
       * 代际已在 **发出请求之前** 采样（见 const epochAtStart 的注释）。
       * 响应回来时若代际已变（期间用户登出过），Set-Cookie 一律丢弃。
       */
      let settled = false;
      const done = (fn, arg) => { if (settled) return; settled = true; fn(arg); };

      res.setEncoding('utf8');
      /*
       * L-8：上限必须按**真实字节**判，不能按 data.length。
       *
       * setEncoding('utf8') 之后 chunk 是字符串，.length 数的是 UTF-16 码元：
       * 一个中文字符 3 字节却只算 1、一个 emoji 4 字节只算 2。全中文时
       * 16MB 的上限实际能吃到接近 48MB —— 与请求侧（R-20 已改成按字节）不对称，
       * 「1000 个中文歌名的大响应」这类上游异常会先把内存吃掉。
       */
      const seen = makeByteCounter(MAX_UPSTREAM_BODY);
      res.on('data', (c) => {
        /* S-10 顺带：响应体无上限累积会和 256KB 的请求上限形成单边不对称（实测两并发可到 1.5GB RSS） */
        if (seen.add(c)) {
          /* 超限：主动断开，按上游失败处理，别把进程内存吃光 */
          done(reject, new Error('上游响应体过大（超过 ' + (MAX_UPSTREAM_BODY / 1024 / 1024) + 'MB）'));
          try { req.destroy(); } catch (e) {}
          return;
        }
        data += c;
      });
      res.on('end', () => {
        if (settled) return;
        const sc = res.headers['set-cookie'];
        if (sc && sc.length) {
          /*
           * 并发请求会同时收到 Set-Cookie。以前每个响应各自
           * cookieMap(cookieJar) → 改 → 整体写回，后写的会盖掉先写的，
           * 丢掉刚拿到的会话字段。这里用一个串行队列把「合并」串起来，
           * 保证每次都基于最新值改、且只有一处写盘。
           *
           * S-03：合并前再比一次代际 —— 期间登出过就整个丢掉，
           * 否则慢请求会把用户的登录态「复活」。
           */
          cookieWriteChain = cookieWriteChain.then(() => {
            if (epochAtStart !== cookieEpoch) return;   /* 登出过 → 丢弃 */
            const jar = cookieMap(cookieJar);
            sc.forEach((line) => {
              const pair = line.split(';')[0].trim();
              const i = pair.indexOf('=');
              if (i <= 0) return;
              const k = pair.slice(0, i);
              const v = pair.slice(i + 1);
              if (!v || /^(deleted|null)$/i.test(v)) delete jar[k];
              else jar[k] = v;
            });
            cookieJar = cookieStr(jar);
            saveCookie();
          }).catch(() => {});
        }
        done(resolve, data);
      });

      /*
       * 审查 S-02：上游中途断流必须 settle。
       *
       * req.setTimeout 是 **socket idle** 计时器；响应阶段上游若把 TCP 半关
       * （发完头部 + 部分 body 后 destroy socket），Node 会在 **res** 上发
       * 'aborted' + 'error'，而以前只挂了 res.on('data') 和 res.on('end') ——
       * 两者都不触发，Promise 永远既不 resolve 也不 reject。
       *
       * 实测：45 秒后 curl 自己超时（rc=28），服务端既不回 502 也不回 200，
       * 日志一个字都没有。后果是搜索/打开歌单/解析播放地址都会转圈到前端超时，
       * 且每个挂起请求把闭包、累积字符串、socket 一起留在内存里无回收路径。
       */
      res.on('error', (e) => done(reject, e));
      res.on('aborted', () => done(reject, new Error('上游连接中断')));
      res.on('close', () => { if (!res.complete) done(reject, new Error('上游连接提前关闭')); });
    });
    req.on('error', (e) => reject(e));
    req.setTimeout(18000, () => req.destroy(new Error('上游响应超时')));
    /*
     * 硬上限兜底：socket idle 计时器覆盖不到「已收头部之后断流」，
     * 再压一个绝对时长的守卫，保证任何情况下都会 settle。
     */
    const guard = setTimeout(() => { try { req.destroy(new Error('上游响应超时（硬上限）')); } catch (e) {} }, 25000);
    req.on('close', () => clearTimeout(guard));
    req.write(form);
    req.end();
  });
}

/**
 * 1.4.0：听歌识曲的上游转发（interface.music.163.com/api/music/audio/match）。
 *
 * ===== 为什么必须由服务端转发 =====
 *
 * 实测（本机 headless Chrome，2026-11-29）：浏览器里 `fetch` 这个接口
 * 直接被 CORS 挡掉 —— 响应没有 Access-Control-Allow-Origin，
 * 前端拿到的是 `TypeError: Failed to fetch`。服务端没有同源限制，可以直连。
 *
 * ===== 为什么不复用 ncmPost =====
 *
 * ncmPost 做三件识曲**不需要**的事：weapi 双层 AES 加密、拼 csrf_token、
 * 带用户 cookie。识曲接口三样都不吃（实测裸 form + 空登录态就返回 200），
 * 强行复用会让请求体被加密成上游看不懂的东西。反过来，ncmPost 的
 * 响应处理（Set-Cookie 合并、代际保护）对识曲也无意义 —— 它不下发会话。
 *
 * ===== 安全面 =====
 *
 * 与 ncmPost 同级严格：路径是**常量**（见 assertAudioMatchPath），
 * 请求体上限复用调用方的 256KB，响应体复用 MAX_UPSTREAM_BODY。
 * 不带任何用户凭据出去 —— 这是本函数与 ncmPost 最重要的差别，
 * 所以它也**没有** cookie 泄露面。
 */
function audioMatchPost(formBody) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(AUDIO_MATCH_HOST + sec.AUDIO_MATCH_PATH);
      assertAudioMatchPath(sec.AUDIO_MATCH_PATH.slice(1), url);
    } catch (e) {
      return reject(e);
    }
    const form = String(formBody || '');
    const req = https.request({
      host: url.host,
      path: url.pathname,
      method: 'POST',
      headers: {
        'User-Agent': UA,
        /*
         * 这几个头是照官方「云音乐听歌识曲」Chrome 扩展的真实请求抄的
         * （扩展 id pgphbbekcgpfaekhcbjamjjkegcclhhd）。
         *
         * 实测：不带 Origin / Sec-Fetch-* 也能过（2026-11-29 本机验证
         * 返回 200 + type:1），所以它们**不是**可用性的必要条件。
         * 保留的理由是让这条请求与官方插件在网关侧长得一样 ——
         * 识别服务是按来源做风控的（同一天同一个 IP 大量查询会被降级），
         * 让指纹贴近真实客户端能少一类「莫名其妙没结果」的排查成本。
         *
         * ⚠️ 但不要照抄那个 `origin: chrome-extension://...` ——
         * 谎称自己是扩展没有实际收益（网关不校验），
         * 而一旦将来网易校验它，我们反而变成了「伪造来源」。
         * 这里用中性值：Origin 就是上游自己，等于「同源页面发的请求」。
         */
        'Origin': AUDIO_MATCH_HOST,
        'Referer': AUDIO_MATCH_HOST + '/',
        'Accept': '*/*',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Content-Length': Buffer.byteLength(form),
      },
    }, (res) => {
      let data = '';
      let settled = false;
      const done = (fn, arg) => { if (settled) return; settled = true; fn(arg); };
      res.setEncoding('utf8');
      const seen = makeByteCounter(MAX_UPSTREAM_BODY);
      res.on('data', (c) => {
        if (seen.add(c)) {
          done(reject, new Error('上游响应体过大（超过 ' + (MAX_UPSTREAM_BODY / 1024 / 1024) + 'MB）'));
          try { req.destroy(); } catch (e) {}
          return;
        }
        data += c;
      });
      res.on('end', () => done(resolve, data));
      /* 与 ncmPost 同一套断流处理（审查 S-02 的结论对这条链路同样成立） */
      res.on('error', (e) => done(reject, e));
      res.on('aborted', () => done(reject, new Error('上游连接中断')));
      res.on('close', () => { if (!res.complete) done(reject, new Error('上游连接提前关闭')); });
    });
    req.on('error', (e) => reject(e));
    req.setTimeout(18000, () => req.destroy(new Error('上游响应超时')));
    const guard = setTimeout(() => {
      try { req.destroy(new Error('上游响应超时（硬上限）')); } catch (e) {}
    }, 25000);
    req.on('close', () => clearTimeout(guard));
    req.write(form);
    req.end();
  });
}

/**
 * E-18：参数校验错误统一构造，实现在 server-security.js（测试要能直接 require）。
 * 以前只靠错误信息前缀正则判断「是不是客户端的问题」，漏一条就变成 502（上游失败）。
 * 现在改成带 err.badRequest = true 标记，错误处理优先看这个标记。
 * 正则兜底仍然保留（兼容历史上直接 throw new Error 的路径）。
 */
const badRequest = sec.badRequest;

/** 把可选的分页参数收敛成整数：非法就用默认值，再 clamp 到 [min, max] */
function clampInt(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/*
 * 1.5.0 审查 H-3：把 1.5.0 新加的两条命令的参数校验抠成纯函数。
 *
 * 原来校验直接写在 switch 的 case 里，测试只能比对「发出去的上游 path 对
 * 不对」—— 把校验整段删掉，41 条用例照样全绿（审查员变异实测过）。
 * 纯防御逻辑没有任何行为级守护，等于没有防线。
 *
 * 抠出来 + 导出后，测试可以像调 SDK 一样喂非法入参并断言抛错，
 * 不必真起 HTTP 服务、也不必连网易云。
 */

/** 码点口径长度（emoji 算 1 个字，与 Java codePointCount / Rust chars().count() 一致） */
function codePointLength(str) {
  return Array.from(String(str)).length;
}

/** comment_floor 的参数校验。合法返回清洗后的对象，非法 throw badRequest。 */
function validateCommentFloor(p) {
  const q = p || {};
  const tid = String(q.threadId == null ? '' : q.threadId);
  if (!/^R_SO_4_\d+$/.test(tid)) throw badRequest('comment_floor: threadId 不合法');
  const pcid = String(q.parentCommentId == null ? '' : q.parentCommentId);
  if (!/^\d+$/.test(pcid)) throw badRequest('comment_floor: parentCommentId 必须是数字');
  /*
   * 审查 L-1：time 非法值时三端口径不一 —— Android / Rust 静默回落 -1
   * （当首页拉），server 原本直接 400。统一到**兜底 -1**：
   * 老前端有依赖容错的路径，改成报错会让它们凭空变红，而游标非法本来就
   * 等价于「从头拉」，兜底是更保守的选择。
   */
  const rawT = String(q.time == null ? '-1' : q.time).trim();
  const t = /^-?\d+$/.test(rawT) ? rawT : '-1';
  /* L-5：limit 也做数字校验，别把任意对象直接拼进上游 body */
  const lim = String(q.limit == null ? 20 : q.limit);
  if (!/^\d+$/.test(lim)) throw badRequest('comment_floor: limit 必须是数字');
  const limN = Number(lim);
  if (limN < 1 || limN > 100) throw badRequest('comment_floor: limit 超出范围 1-100');
  return { threadId: tid, parentCommentId: pcid, time: t, limit: String(limN) };
}

/** comment_reply 的参数校验。合法返回清洗后的对象，非法 throw badRequest。 */
function validateCommentReply(p) {
  const q = p || {};
  const tid = String(q.threadId == null ? '' : q.threadId);
  if (!/^R_SO_4_\d+$/.test(tid)) throw badRequest('comment_reply: threadId 不合法');
  const rcid = String(q.commentId == null ? '' : q.commentId);
  if (!/^\d+$/.test(rcid)) throw badRequest('comment_reply: commentId 必须是数字');
  const rtxt = String(q.content == null ? '' : q.content).trim();
  if (!rtxt) throw badRequest('comment_reply: 内容不能为空');
  /* M-1：按码点算，140 个 emoji 算 140 字而不是 280 */
  if (codePointLength(rtxt) > 140) throw badRequest('comment_reply: 最多 140 字');
  return { threadId: tid, commentId: rcid, content: rtxt };
}

/**
 * comment_like 的参数校验（1.5.5 新增）。合法返回清洗后的对象，非法 throw badRequest。
 *
 * `like` 必须是布尔语义的字符串。不能直接把任意值透传：上游拿到的
 * 是 `like=true/false`，若传进来一个对象，`!!p.like` 恒为 true ——
 * 用户点「取消点赞」会变成重复点赞，而且看起来成功了。
 *
 * 这里刻意**不接受**数字 1/0：三端（Node / Java / Rust）的布尔解析
 * 各不相同（Java 是 optBoolean、Rust 是 as_bool、Node 是 !!），
 * 数字在不同语言里的真假规则正好是它们最容易漂移的地方。
 * 只认 'true'/'false' 两个字符串，前端也只发这两个。
 */
function validateCommentLike(p) {
  const q = p || {};
  const tid = String(q.threadId == null ? '' : q.threadId);
  if (!/^R_SO_4_\d+$/.test(tid)) throw badRequest('comment_like: threadId 不合法');
  const cid = String(q.commentId == null ? '' : q.commentId);
  if (!/^\d+$/.test(cid)) throw badRequest('comment_like: commentId 必须是数字');
  /*
   * 只接受**字符串** 'true'/'false'（大小写不敏感）。
   *
   * 为什么连布尔 true 也要拒：三端拿到的入参都是 JSON，网页发过来的是
   * 字符串（见 app/js/netease.js 的 likeComment）。如果这里悄悄接受布尔，
   * 那么「布尔也是合法」就会变成一个口头约定 —— 而 Java 的 optString
   * 会把布尔 true 读成 "true"、Rust 的 Value::as_bool 却对字符串返回 None。
   * 三端各自容错一点，行为就开始不同。宁可在这里 400，让不一致当场暴露。
   */
  const v = q.like;
  if (typeof v !== 'string') throw badRequest('comment_like: like 只能是 true / false');
  const raw = v.trim().toLowerCase();
  if (raw !== 'true' && raw !== 'false') throw badRequest('comment_like: like 只能是 true / false');
  return { threadId: tid, commentId: cid, like: raw === 'true' };
}

/* ---------------------------------------------------------------
 * 1.6.0 歌单管理：参数校验
 *
 * 这七条命令是**写操作**，而且都是「改用户自己的数据」——删歌单、删歌
 * 更是不可逆。所以校验比读接口严一档：
 *   ① 歌单 id / 歌曲 id 必须是纯数字（拼进上游是字符串，但拼错就是别人的歌单）
 *   ② 文本类（歌单名、描述）限长，且拒绝纯空白
 *   ③ op 只认 add / del —— 上游还有个 'del'..'add' 之外的值会被当成什么，
 *      没有实测证据，不猜
 *
 * 校验失败一律 throw badRequest → HTTP 400。前端能靠状态码区分
 * 「参数不对」和「上游挂了」，而不是都显示一句「操作失败」。
 * --------------------------------------------------------------- */

/** 歌单 id：纯数字。返回字符串（上游吃字符串） */
function reqNumericId(v, what) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s))) {
    throw badRequest(what + ' 必须是数字');
  }
  return s;
}

/**
 * 文本：去首尾空白后判长，拒空。
 *
 * ⚠️ 长度按**码点**（Array.from 走迭代器，按 Unicode 码点切）而不是
 * `s.length`（UTF-16 码元）。同一个字符串里 emoji 等增补平面字符
 * 在码元口径下算 2 —— 40 个 emoji 的歌单名会被误判成 80 字而拒绝，
 * 而 Rust 侧用的是 `chars().count()`（码点），三端判定就不一致了。
 * 这是 1.5.0 审查 M-1 已经确立的约定（见 NeteaseClient 的 comment_add 注释），
 * 1.6.0 新增的这批校验没有继承，这里补上。
 */
function reqText(v, what, max) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw badRequest(what + ' 不能为空');
  /* Array.from 走字符串迭代器 → 按码点切（与 codePointLength 同一口径） */
  if (Array.from(s).length > max) throw badRequest(what + ' 最多 ' + max + ' 字');
  return s;
}

/**
 * 歌曲 id 列表：'1,2,3' 或数字数组都收，统一成数字数组。
 *
 * 上游要的是 JSON 数组字符串（`[1,2,3]`）。这里只认数字、去重、保序，
 * 并且**不限制条数上限以外的任何东西** —— 但确实给了个上限：
 * 一次操作 1000 首足够了，再多不可能是人手点的。
 */
function reqTrackIds(v, what) {
  let arr;
  if (Array.isArray(v)) arr = v;
  else {
    const s = String(v == null ? '' : v).trim();
    if (!s) throw badRequest(what + ' 不能为空');
    arr = s.split(',');
  }
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const t = String(raw == null ? '' : raw).trim();
    if (!t) continue;
    if (!/^\d+$/.test(t) || !Number.isSafeInteger(Number(t))) {
      throw badRequest(what + ' 里有不合法的歌曲 id');
    }
    const n = Number(t);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  if (!out.length) throw badRequest(what + ' 不能为空');
  if (out.length > 1000) throw badRequest(what + ' 一次最多 1000 首');
  return out;
}

/** 与 NeteaseClient.call 的命令表一一对应 */
async function ncmCall(cmd, p = {}) {
  switch (cmd) {
    case 'status': {
      const r = await ncmPost('w/nuser/account/get', {});
      if (!/MUSIC_U=/.test(cookieJar)) return r;
      try {
        const acc = JSON.parse(r);
        if (acc.profile) {
          acc._extra = {
            /*
             * 1.6.0：vip/info/v2 这条上游**已经下线**（实测 404「接口未找到」）。
             *
             * 症状是「用户资料里 VIP 徽章、等级、到期时间永远是空的」——
             * 因为 status() 的三条串发里这一条一直失败，JSON.parse 抛错，
             * 被下面的 catch 吞掉，整个 _extra 都不填。
             *
             * 现在的路径取自 NeteaseCloudMusicApi 4.34.1 的 module/vip_info_v2.js：
             *   /api/music-vip-membership/client/vip/info
             * 实测该路径匿名访问回 301「用户未登录」—— 接口存在，只是要登录态。
             * （另有一个 front/vip/info 变体，同样 301；用 client 版是因为它对应
             * App 端口径，字段与原来的 v2 一致：data.redVipLevel 等。）
             */
            vip: JSON.parse(await ncmPost('music-vip-membership/client/vip/info', {})),
            level: JSON.parse(await ncmPost('user/level', {})),
            like: JSON.parse(await ncmPost('song/like/get', { uid: String(acc.profile.userId) })),
          };
          return JSON.stringify(acc);
        }
      } catch (e) {}
      return r;
    }
    case 'login_qr_key':
      return ncmPost('login/qrcode/unikey', { type: 3 });
    case 'login_qr_check':
      return ncmPost('login/qrcode/client/login', { key: p.key, type: 3 });
    case 'logout': {
      /*
       * E-14：顺序不能反（与 NeteaseClient.java:174-184 一致）。
       * 必须**先**带着当前 cookie 请求上游 logout，让服务端会话真正失效，
       * 之后再清本地 jar。反过来的话是「带空 cookie 去注销」：
       * 界面显示已退出，但那个 MUSIC_U 在服务端依然有效。
       */
      let r = '';
      try { r = await ncmPost('logout', {}); } catch (e) { r = ''; }
      /*
       * S-03：代际自增必须**在清空之前**。
       * 这样所有「在飞请求发出时记的是旧代际」的 Set-Cookie 都会在合并前被判定失效。
       */
      cookieEpoch += 1;
      cookieJar = '';
      saveCookie();
      /* 上游失败也照样清本地（用户点了退出，界面必须回到未登录），
         但回一个合法 JSON，别让前端 JSON.parse 炸掉 */
      return r || JSON.stringify({ code: 200 });
    }
    case 'search': {
      const body = { s: p.keywords, type: p.type || 1, limit: p.limit || 30, offset: p.offset || 0, total: true };
      const r = await ncmPost('cloudsearch/pc', body);
      /*
       * E-15：兜底判据与 NeteaseClient.java:331-341 保持一致 ——
       * 只有「拿不到 result.songs」**且**「code != 200」时才回落老接口。
       * 以前是「没有 result.songs 就回落」，于是云搜索被限流但返回
       * {"result":{},"code":200} 时，APK 给空结果、网页版却回落出另一批数据。
       */
      try {
        const j = JSON.parse(r);
        const has = !!(j.result && j.result.songs);
        const code = typeof j.code === 'number' ? j.code : 200;
        if (!has && code !== 200) throw new Error('fallback');
      } catch (e) {
        return ncmPost('search/get', body);
      }
      return r;
    }
    case 'song_detail': {
      /*
       * E-35：ids 必须是非空的「数字逗号串」（Java 侧用 Long.parseLong 也是这个强度）。
       * 以前 ids="abc" 会构造出 [{"id":null}] 发给上游，既查不到也看不出是谁的错。
       * 参数错误带 badRequest 标记，由错误处理回 400 而不是 502。
       */
      const c = [];
      String(p.ids == null ? '' : p.ids).split(',').forEach((part) => {
        const t = part.trim();
        if (!t) return;
        if (!/^\d+$/.test(t) || !Number.isSafeInteger(Number(t))) {
          throw badRequest('song_detail: ids 必须是数字逗号串');
        }
        c.push({ id: Number(t) });
      });
      if (!c.length) throw badRequest('song_detail: ids 不能为空');
      return ncmPost('v3/song/detail', { c: JSON.stringify(c) });
    }
    case 'song_url':
      return ncmPost('song/enhance/player/url/v1', {
        ids: '[' + p.id + ']', level: p.level || 'exhigh', encodeType: 'flac',
      });
    case 'lyric':
      return ncmPost('song/lyric', { id: p.id, tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1 });
    /*
     * 专辑详情 / 歌手详情（1.4.1，歌曲详情面板的数据源）。
     *
     * `v3/song/detail` 返回的 al 对象里只有 id/name/picUrl，**没有**
     * description / publishTime / company —— 简介必须另打这两条接口。
     *
     * id 会被拼进上游 URL 路径，只允许纯数字。与 comments 同一理由：
     * 不校验的话 `x/../../../../user/level` 能靠 URL 归一化跳出白名单。
     */
    case 'album_detail': {
      const aid = String(p.id == null ? '' : p.id).trim();
      if (!/^\d+$/.test(aid)) throw badRequest('album_detail: id 必须是数字');
      return ncmPost('v1/album/' + aid, {});
    }
    case 'artist_detail': {
      const arid = String(p.id == null ? '' : p.id).trim();
      if (!/^\d+$/.test(arid)) throw badRequest('artist_detail: id 必须是数字');
      return ncmPost('v1/artist/' + arid, {});
    }
    case 'playlist':
      /* E-16：与 NeteaseClient.java:194-204 一致，只要 300 首（以前是 100000） */
      return ncmPost('v6/playlist/detail', { id: p.id, n: 300, s: 8 });
    case 'playlist_tracks': {
      /*
       * E-16：与 NeteaseClient.java:366-383 对齐 —— 上游只取 n=300 条 trackIds，
       * 页内按 offset/limit 取窗口（limit 默认 200，收敛到 1..1000，防一次要一万首）。
       * 以前这里是 n=100000、limit 默认 200 且完全忽略 offset：
       * 同一个万人歌单，APK 显示 300 首，网页版把 10 万条 trackIds 全拉下来再截前 N 条，
       * 而且前端传 offset 也无效（翻页永远拿第一页）。
       */
      const detail = JSON.parse(await ncmPost('v6/playlist/detail', { id: p.id, n: 300, s: 8 }));
      const all = (detail.playlist && detail.playlist.trackIds) || [];
      const offset = clampInt(p.offset, 0, 300, 0);
      const limit = clampInt(p.limit, 1, 1000, 200);
      const ids = all.slice(offset, offset + limit)
        .map((t) => (t && t.id != null ? t.id : null))
        .filter((id) => id != null);
      /* 翻到末尾（或上游没给 trackIds）时回 detail 本身，与 Java「trackIds 为空就 return detail」一致 */
      if (!ids.length) return JSON.stringify(detail);
      return ncmCall('song_detail', { ids: ids.join(',') });
    }
    case 'toplist':
      return ncmPost('toplist', {});
    case 'recommend': {
      let r = await ncmPost('v3/discovery/recommend/songs', {});
      if (!/MUSIC_U=/.test(cookieJar) || r.includes('"code":301')) {
        r = await ncmPost('personalized/newsong', { limit: 30 });
      }
      return r;
    }
    case 'likelist':
      return ncmPost('song/like/get', { uid: String(p.uid || '') });
    case 'like':
      return ncmPost('song/like', { trackId: p.id, userid: p.uid, like: !!p.like });
    case 'user_playlist':
      return ncmPost('user/playlist', {
        uid: String(p.uid || ''), limit: p.limit || 100, offset: p.offset || 0, includeVideo: true,
      });
    case 'personalized':
      return ncmPost('personalized/playlist', { limit: p.limit || 12, total: true, n: 1000 });
    case 'hot_search':
      /*
       * 1.6.0：`search/hot/detail` 这条上游**已经下线**（实测 404「接口未找到」）。
       *
       * 症状是「搜索页的热搜永远是空的」。前端 hotSearch() 本来就有 try/catch
       * 并记日志，所以它不会炸界面 —— 用户只会看到「热搜暂时取不到」，
       * 而没人知道是接口没了。
       *
       * 现在的路径取自 NeteaseCloudMusicApi 4.34.1 的 module/search_hot_detail.js：
       *   /api/hotsearchlist/get
       * 实测匿名访问回 200，响应体是 { code:200, trp:{ rules:[...] } }，
       * 每条是 `HOT_SEARCH_SONG#@#::关键词::attribute$...` 这种拼串，
       * 不是原来 data[].searchWord 的形状 —— 所以前端的解析也要跟着改
       * （见 app/js/netease.js 的 hotSearch）。
       */
      return ncmPost('hotsearchlist/get', {});
    case 'heart_mode':
      return ncmPost('playmode/intelligence/list', {
        songId: p.songId, type: 'fromPlayOne', playlistId: p.playlistId || '0',
        startMusicId: p.startMusicId || p.songId, count: p.count || 20,
      });
    case 'simi_song':
      return ncmPost('v1/discovery/simiSong', {
        songid: p.songId, limit: p.limit || 20, offset: p.offset || 0,
      });
    case 'comment_add': {
      /* 第 16 条：发评论，和 Java 侧 NeteaseClient 的 comment_add 保持一致 */
      const cid2 = String(p.id == null ? '' : p.id);
      if (!/^\d+$/.test(cid2)) throw badRequest('comment_add: id 必须是数字');
      const txt = String(p.content == null ? '' : p.content).trim();
      if (!txt) throw badRequest('comment_add: 内容不能为空');
      /*
       * M-9：按**码点**算 140 字，与 Java 的 codePointCount /
       * Rust 的 chars().count() 同口径。用 txt.length（UTF-16 码元）时
       * 140 个 emoji 会算成 280 被拦下，用户只能发 70 个 —— 而另两端能发 140。
       * 本文件里 comment_reply 早就用的是 codePointLength，这条是遗留分叉。
       */
      if (codePointLength(txt) > 140) throw badRequest('comment_add: 最多 140 字');
      return ncmPost('v1/resource/comments/add', {
        threadId: 'R_SO_4_' + cid2, content: txt,
      });
    }
    /*
     * 1.5.0：一条评论的回复列表（楼层）。
     *
     * ⚠️ 上游 path 是 `resource/comment/floor/get` —— **不带 v1 前缀**。
     * 这条与其余命令不同，是实测撞出来的（其余 6 种写法全是 404，
     * 详见 app/js/netease.js 的 commentReplies 注释）。三端必须一致。
     */
    case 'comment_floor': {
      const v = validateCommentFloor(p);
      return ncmPost('resource/comment/floor/get', {
        threadId: v.threadId, parentCommentId: v.parentCommentId,
        limit: v.limit, time: v.time,
      });
    }
    /* 1.5.0：回复某一条评论。与 comment_add 只差一个 commentId。 */
    case 'comment_reply': {
      const v = validateCommentReply(p);
      return ncmPost('v1/resource/comments/reply', {
        threadId: v.threadId, commentId: v.commentId, content: v.content,
      });
    }
    /*
     * 1.5.5：给一条评论点赞 / 取消点赞。
     *
     * ===== 点赞与取消是**两个不同的上游接口** =====
     *
     *   点赞：v1/comment/like
     *   取消：v1/comment/unlike
     *
     * 这条是用户真机反馈「取消赞点了取消不掉」的根因。1.5.5 第一版只打
     * v1/comment/like 并带 like=true/false，以为参数能区分两个动作 ——
     * 但那个参数**上游根本不读**。实测证据（未登录，都是 code 301，
     * 说明 path 存在、只是要登录，参数完全不影响结果）：
     *
     *   v1/comment/like   {threadId, commentId, like: true}        → 301
     *   v1/comment/like   {threadId, commentId, like: false}       → 301
     *   v1/comment/like   {threadId, commentId, like: '__garbage__'} → 301  ← 关键
     *   v1/comment/like   {threadId, commentId}（不传 like）        → 301  ← 同一个结果
     *   v1/comment/unlike {threadId, commentId}                    → 301  ← 独立存在
     *   v1/comment/toggle / v1/comment/like/cancel                  → 404
     *
     * 第四、五条是判据：传一个非法字符串与完全不传，响应一模一样 ——
     * 说明 like 这参数只是被 JSON 收下、没有参与任何分支。而 unlike 的
     * 301 与 like 的 301 同形，才是「两个动作两条路」的正证。
     * 官方参考实现（NeteaseCloudMusicApi 4.34.1 的 module/comment_like.js）
     * 也是这样拆的：`query.t = query.t == 1 ? 'like' : 'unlike'` 之后拼
     * `/api/v1/comment/${query.t}`。
     *
     * ===== 为什么前端还保留 like 参数 =====
     *
     * 前端只表达「我想要赞 / 我不想赞」这个意图（like=true/false），
     * **由后端决定打哪个路径**。这样三端各自只需要一处映射，前端不必知道
     * 上游是两个接口 —— 那种知识一旦散到前端，下次上游改形状就得改两端。
     *
     * `like` 仍然要过 validateCommentLike：它是三端的输入契约，
     * 只认字符串 'true'/'false'，拒绝布尔/数字/任意值（理由见该函数注释）。
     *
     * ===== 一致性检查器会守住这件事 =====
     *
     * check-manifest-consistency.js 的 [B] 段按「命令名 → 上游 path 集合」比对，
     * 这个 case 块里出现两条 ncmPost，所以三端都必须是**同一组两个 path**。
     * 任何一端漏了 unlike，[B] 立刻红 —— 这正是不该靠人记住的地方。
     */
    case 'comment_like': {
      const v = validateCommentLike(p);
      if (!v.like) {
        return ncmPost('v1/comment/unlike', {
          threadId: v.threadId, commentId: v.commentId,
        });
      }
      return ncmPost('v1/comment/like', {
        threadId: v.threadId, commentId: v.commentId,
      });
    }
    case 'comments': {
      /*
       * id 要拼进上游 URL 路径，只允许纯数字。
       * 不做这层的话 `x/../../../../user/level` 能靠 URL 归一化跳出白名单。
       * 抛错而不是返回 {code:-1}，让 /ncm/ 回 4xx，攻击/手误在状态码上就看得见。
       */
      const cid = String(p.id == null ? '' : p.id);
      if (!/^\d+$/.test(cid)) throw badRequest('comments: id 必须是数字');
      return ncmPost('v1/resource/comments/R_SO_4_' + cid, {
        rid: cid, limit: p.limit || 20, offset: p.offset || 0,
        beforeTime: p.before || 0,
      });
    }
    case 'personal_fm':
      return ncmPost('v1/radio/get', {});
    /* ================= 1.6.0 新接的读接口 ================= */
    /*
     * 歌单分类目录。返回 { all:{...}, sub:[{name, category, hot, ...}] }，
     * 是一棵两级的分类树（大类 + 子类）。发现页的分类入口条用它。
     * 上游两种加密都试过：weapi 可用（实测 200、9KB 响应体）。
     */
    case 'playlist_catalogue':
      return ncmPost('playlist/catalogue', {});
    /* 热门歌单分类（带 usedCount，可按热度排序）。实测 200、3KB。 */
    case 'playlist_hot_tags':
      return ncmPost('playlist/hottags', {});
    /*
     * 按分类取歌单。
     *
     * `cat` 是分类名（中文，如「流行」「电子」），来自 playlist_catalogue。
     * 它会被当作表单字段发给上游，不拼进 URL 路径 —— 所以这里不做字符集
     * 白名单，只限长度：分类名不该有 40 字以上。
     *
     * newStyle:true 是上游新版排版开关，实测带与不带都能出数据，
     * 带上是因为参考实现也带（module/playlist_category_list.js）。
     */
    case 'playlist_category_list': {
      const cat = String(p.cat == null ? '全部' : p.cat).trim().slice(0, 40) || '全部';
      return ncmPost('playlist/category/list', {
        cat: cat,
        limit: clampInt(p.limit, 1, 100, 24),
        offset: clampInt(p.offset, 0, 10000, 0),
        newStyle: true,
      });
    }
    /* 网友精选碟。cat 同上；order 只认 hot / new（其余值上游行为未实测，不传）。 */
    case 'top_playlist': {
      const cat = String(p.cat == null ? '全部' : p.cat).trim().slice(0, 40) || '全部';
      const order = p.order === 'new' ? 'new' : 'hot';
      return ncmPost('playlist/list', {
        cat: cat, order: order,
        limit: clampInt(p.limit, 1, 100, 30),
        offset: clampInt(p.offset, 0, 10000, 0),
        total: true,
      });
    }
    /*
     * 所有榜单的摘要（86KB）。与 `toplist` 的区别：
     *   toplist        每个榜单的**完整曲目**，一次几十万字节，只能挑着看
     *   toplist_detail 每个榜单的**封面 + 标题 + 更新频率**，不含曲目
     * 所以「排行榜 → 全部榜单」这个列表页用它，点进某个榜单再用 toplist。
     */
    case 'toplist_detail':
      return ncmPost('toplist/detail', {});
    /*
     * 网易云首页整页数据（400KB，15 个区块）。
     *
     * 1.6.0 只用其中两块（「专属你的放松精选」与「雷达歌单」），
     * 摆在首页 hero 的轮播里 —— 不整页照搬官方版式，见
     * app/js/app.js 的 heroRotator。
     *
     * 为什么整条拉回来再挑：上游没有「只给我某一块」的参数，
     * 分块要客户端自己按 blockCode 过滤。400KB 只发一次、缓存到下次启动。
     */
    case 'homepage_block':
      return ncmPost('homepage/block/page', {});
    /* ================= 1.6.0 歌手页 ================= */
    /* 歌手热门 50 首（110KB）。歌手页的第一个 tab。 */
    case 'artist_top_song': {
      const arid = reqNumericId(p.id, 'artist_top_song: id');
      return ncmPost('artist/top/song', { id: arid });
    }
    /*
     * 歌手全部歌曲，可按 hot/time 排序，分页。
     *
     * order 只认 hot / time —— 上游其余取值的行为没有实测证据，
     * 猜一个「也能用」的值等于把不确定性留给用户，所以非法值一律回落 hot。
     */
    case 'artist_songs': {
      const arid = reqNumericId(p.id, 'artist_songs: id');
      const order = p.order === 'time' ? 'time' : 'hot';
      return ncmPost('v1/artist/songs', {
        id: arid, private_cloud: 'true', work_type: 1, order: order,
        offset: clampInt(p.offset, 0, 100000, 0),
        limit: clampInt(p.limit, 1, 200, 50),
      });
    }
    /* 歌手专辑列表。id 拼进上游 URL 路径 → 必须纯数字（与 album_detail 同理）。 */
    case 'artist_albums': {
      const arid = reqNumericId(p.id, 'artist_albums: id');
      return ncmPost('artist/albums/' + arid, {
        limit: clampInt(p.limit, 1, 100, 30),
        offset: clampInt(p.offset, 0, 10000, 0),
        total: true,
      });
    }
    /* 歌手介绍（分段数组 introduction）。比 artist_detail 的 briefDesc 详细得多。 */
    case 'artist_intro': {
      const arid = reqNumericId(p.id, 'artist_intro: id');
      return ncmPost('artist/introduction', { id: arid });
    }
    /*
     * 相似歌手。
     *
     * ⚠️ 实测匿名访问回 301「未登录」—— 这条**需要登录态**。
     * 前端必须能吃 301 而不炸（歌手页里按「取不到就不显示」处理）。
     */
    case 'simi_artist': {
      const arid = reqNumericId(p.id, 'simi_artist: id');
      return ncmPost('discovery/simiArtist', { artistid: arid });
    }
    /* ================= 1.6.0 歌单管理（写操作） ================= */
    /*
     * 下面这些命令都是**改用户自己的数据**。
     *
     * 上游统一回 { code:301, message:'系统错误' } 表示「未登录」——
     * 实测匿名状态下返回的都是这同一个 87 字节响应体。
     * 所以前端拿到 301 要按「需要登录」提示，而不是「系统错误」。
     *
     * 原先这里还有一条 playlist_subscribe（收藏别人的歌单）。1.6.0 审查 §7
     * 实测它**前端零调用方**（netease.js 的 setPlaylistSubscribed 全目录无
     * 调用点），且参考实现强制走 eapi + checkToken 而 Ripple 只有 weapi，
     * 订阅是否真生效无法验证。按「前端零调用就删」的既有口径（同 1.5.x
     * 删内嵌登录页）三端一起撤掉；将来做收藏 UI 时按 eapi 重新实现。
     */
    case 'playlist_create': {
      const name = reqText(p.name, 'playlist_create: 歌单名', 40);
      const privacy = p.privacy === '10' || p.privacy === 10 ? '10' : '0';
      return ncmPost('playlist/create', { name: name, privacy: privacy, type: 'NORMAL' });
    }
    case 'playlist_delete': {
      const pid = reqNumericId(p.id, 'playlist_delete: id');
      return ncmPost('playlist/remove', { ids: '[' + pid + ']' });
    }
    case 'playlist_name_update': {
      const pid = reqNumericId(p.id, 'playlist_name_update: id');
      const name = reqText(p.name, 'playlist_name_update: 歌单名', 40);
      return ncmPost('playlist/update/name', { id: pid, name: name });
    }
    case 'playlist_desc_update': {
      const pid = reqNumericId(p.id, 'playlist_desc_update: id');
      /*
       * 描述允许清空（空串是合法的「删掉描述」），所以这里不用 reqText。
       *
       * M-9：截断也必须按码点。`String.prototype.slice(0, 1000)` 切的是
       * UTF-16 码元，第 1000 个位置正好落在代理对中间时，会把那个 emoji
       * 劈成孤立代理项 → JSON 序列化后变成替换字符/问号，用户存的简介里
       * 出现乱码。Array.from 先按码点切成数组再 slice，天然不会劈开。
       */
      const desc = Array.from(String(p.desc == null ? '' : p.desc)).slice(0, 1000).join('');
      return ncmPost('playlist/desc/update', { id: pid, desc: desc });
    }
    /*
     * 往歌单里加歌 / 从歌单里删歌。
     *
     * op 只认 add / del。上游 `imme:'true'` 是「立即生效」开关，
     * 参考实现也带（module/playlist_tracks.js），实测该 path 存在。
     *
     * trackIds 传的是 JSON 数组字符串 `[1,2,3]` —— 不是逗号串，
     * 这一点与 REST 直觉不同，写错了上游会静默失败（不报错也不加歌）。
     */
    case 'playlist_tracks_op': {
      const pid = reqNumericId(p.id, 'playlist_tracks_op: id');
      const op = p.op === 'del' ? 'del' : 'add';
      const ids = reqTrackIds(p.ids, 'playlist_tracks_op: 歌曲 id');
      return ncmPost('playlist/manipulate/tracks', {
        op: op, pid: pid, trackIds: JSON.stringify(ids), imme: 'true',
      });
    }
    /* 调整「我的歌单」顺序。ids 是歌单 id 列表，按目标顺序给。 */
    case 'playlist_order_update': {
      const ids = reqTrackIds(p.ids, 'playlist_order_update: 歌单 id');
      return ncmPost('playlist/order/update', { ids: JSON.stringify(ids) });
    }
    /*
     * 改歌单公开/私密。
     *
     * 唯一存在的可见性路径是 `playlist/update/privacy`，**没有**
     * `playlist/update` 这条 —— 后者实测 HTTP 200 + code=404「接口未找到！」。
     * 参考实现 NeteaseCloudMusicApi 的 module/playlist_privacy.js 里
     * 那条 `privacy: 0` 是「只做单向公开」的业务选择，不是「0 是标记、
     * 变私密得换路径」。上游对 privacy 值有校验（传 1 / 999 回 400
     * 「错误的歌单隐私类型」），0 与 10 都通过。
     *
     * 所以两个方向打同一条 path，只靠 privacy 取值区分：
     *   private=true  → privacy: 10
     *   private=false → privacy: 0
     * 三端必须逐字一致（Java / Rust 同改）。
     */
    case 'playlist_privacy': {
      const pid = reqNumericId(p.id, 'playlist_privacy: id');
      const wantPrivate = p.private === true || p.private === 'true' || p.private === 1 || p.private === '1';
      return ncmPost('playlist/update/privacy', { id: pid, privacy: wantPrivate ? 10 : 0 });
    }
    /*
     * 1.4.0 听歌识曲（前端顶栏的识曲按钮 → 录音 → 指纹 → 这里）。
     *
     * 与其余 22 条命令的**本质差别**：它不走 weapi、不需要登录态、
     * 不打 music.163.com，而是打 interface.music.163.com。
     *
     * 所以 checker 对它的处理也与别不同 —— **但绝不是豁免**（N-13：
     * 上一版这里写「走 LOCAL_ONLY 豁免」，那句在 LOCAL_ONLY 被删掉之后
     * 就成了纯粹的假信息；同一个文件下方 20 行处早就有正确描述，
     * 两处并存会让维护者以为这里还在豁免、进而认为桌面端没有实现）。
     *
     * 真实做法：Java / Rust / Node **三端各有独立实现**（三份
     * `AUDIO_MATCH_HOST` + `AUDIO_MATCH_PATH`），
     * `check-manifest-consistency.js` 的 `independentHostEndpoint()` 走
     * 「独立上游端点比对」这条专门通道 —— 既有的三套 ncmPost/.post 正则
     * 认不出这种形状，所以改用一对常量提取，并仍然断言三端端点必须相同。
     * 这正是 1.4.0 审查 B-1 想要的检查：路径漂了会当场变红。
     *
     * 前端仍用同一条 `/ncm/audio_match` 通道，是为了复用令牌 / 同源 /
     * 限流 / 请求体上限这一整套护栏 —— 另开一个端点是重复实现，不是解耦。
     *
     * 参数由前端生成（见 app/js/recognize.js）：
     *   sessionId   前端生成的 UUID（网易云只当请求 ID 用，不校验归属）
     *   algorithmCode 固定 shazam_v2
     *   duration    取样的秒数（前端固定 6，与 48000 个 8kHz 采样对齐）
     *   rawdata     指纹的 base64（由 afp.wasm 的 ExtractQueryFP 产出）
     *   times / decrypt  网易云扩展固定的 2 / 1
     *
     * 这里**逐字段重建**请求体、而不是把前端给的 JSON 原样透传：
     * 透传等于让前端决定上游收到什么，等于绕过了本函数所有的校验。
     */
    case 'audio_match': {
      const b64 = String(p.rawdata == null ? '' : p.rawdata);
      /*
       * 指纹 base64 的实测长度 1000~1700 字符（6 秒取样，随内容浮动）。
       * 上限给到 64KB 是留够冗余的——真实指纹最大也就几 KB，
       * 而这个上限存在的意义只有一个：不让这条通道变成任意大 POST 的中转。
       */
      if (!b64 || b64.length > 65536) throw badRequest('audio_match: rawdata 缺失或过大');
      /* 只允许 base64 字符集（含 padding），挡掉换行 / 空格 / 任何注入尝试 */
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw badRequest('audio_match: rawdata 不是合法 base64');
      /*
       * 【M-3 / 1.4.5】duration 钉死等于 6，不再留 1..15 的松区间。
       *
       * 1.4.0-2 审查的 N-9 建议「钉死前端实测铁律 6」；Java
       * （NeteaseClient.java 的 `if (dur != SAMPLE_SECONDS) throw`）与
       * Rust（netease.rs 的 `if dur != 6 { return Err(...) }`）**都照做了**，
       * 只有本文件沿袭了当时的 clampInt 松判据 —— 于是三端判据从
       * 「一致地松」变成「两严一松」，反而更难被 checker 抓到。
       *
       * 为什么松区间本身也没意义：指纹由 afp.wasm 对**固定 6 秒**取样产出
       * （recognize.js 的 SAMPLE_SECONDS 是唯一事实源），duration 写别的
       * 值上游必然匹配失败，松区间只会让一个明显的客户端 bug 变成
       * 「上游听不懂」的 502 而不是 400。
       */
      const dur = clampInt(p.duration, 6, 6, 6);
      if (dur !== 6) throw badRequest('audio_match: duration 必须是 6 秒（指纹固定取样长度）');
      const sid = String(p.sessionId == null ? '' : p.sessionId);
      /*
       * sessionId 是 UUID 形态。前端用 crypto.randomUUID() 生成；
       * 老 WebView 没有它时前端会退化成一段随机 hex（见 recognize.js），
       * 所以这里只要求「十六进制 + 连字符」，不强求标准 UUID 格式。
       *
       * 【M-3 / 1.4.5】但纯连字符 `--------` 能过旧正则
       * `/^[0-9a-fA-F-]{8,64}$/` —— 它匹配的是「字符集」，不保证至少一个
       * hex。补一条「必须至少含一个 hex 数字」。前端 `_fallbackSessionId()`
       * 的输出必然含 hex，老 WebView 不受影响。
       */
      if (!/^[0-9a-fA-F-]{8,64}$/.test(sid) || !/[0-9a-fA-F]/.test(sid)) {
        throw badRequest('audio_match: sessionId 非法');
      }
      const body = new URLSearchParams({
        sessionId: sid,
        algorithmCode: 'shazam_v2',
        duration: String(dur),
        rawdata: b64,
        times: '2',
        decrypt: '1',
      }).toString();
      return audioMatchPost(body);
    }
    default:
      /*
       * L-9：未知命令是**客户端**错误，必须让状态码说话。
       *
       * 以前这里 `return JSON.stringify({ code: -2, msg: '未知命令 ' + cmd })`，
       * 于是这条响应一路走到 `res.writeHead(200)` —— 一个打错的命令名
       * 在监控 / 日志 / 前端 `fetch` 的 HTTP 层完全看不出来，只有解析 body
       * 才知道失败了。排查时最典型的现象是「接口返回 200 但页面什么都不显示」。
       *
       * 把它改成 badRequest 后，走的是与参数校验失败同一条 400 路径
       * （E-18 的 `err.badRequest` 标记），前端 proxyCall 的
       * `throw new Error('HTTP ' + r.status)` 能立刻报出 400。
       * 命令表本身没变，正常命令不受影响。
       */
      throw badRequest('未知命令 ' + cmd);
  }
}

/* ================= HTTP 服务 ================= */

/*
 * R-25：以前缺 woff2/woff/ttf/gif/webp，实测 .woff2 被当成 application/octet-stream，
 * 而 ASSET_EXT 又会给这些扩展名打「一天」的强缓存 —— 类型错了还会被缓存一整天。
 * 这里补齐常见静态类型；缺了也只会回 octet-stream，不会出错，但浏览器行为不标准。
 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/**
 * 统一的 JSON 响应（错误路径用）。
 *
 * H-10：这里以前**硬编码** `'Access-Control-Allow-Origin': '*'`，
 * 而正常 200 路径（handleRequest 的 /ncm/ 成功分支）用的是回显 `req.headers.origin`。
 * 同一个接口两套 CORS 口径，后果有三：
 *   ① 413 / 400 / 502 / 500 这四条错误路径的响应体可被**任意网页**跨域读取
 *     （ACAO: * + 无凭据时浏览器允许读），而 400/502 的 msg 里可能带上游错误原文；
 *   ② 未来若有人给这些响应加 Set-Cookie / 凭据，`*` 会让浏览器直接拒绝（口径不一致的隐患）；
 *   ③ 排查时无法从响应头判断「这条是错误路径」还是「正常路径」。
 *
 * 所以 CORS 头从本函数里**拿掉**，改由第 4 个参数 req 决定：有 Origin 就回显，
 * 没有就不发（与 200 路径 `if (req.headers.origin) ...` 完全同一套判据）。
 * 并统一补 `Vary: Origin` —— 否则中间层缓存会把「回显了 origin 的那份」复用给别的 origin。
 *
 * @param {import('http').ServerResponse} res
 * @param {number} code   HTTP 状态码
 * @param {*} obj         响应体（JSON.stringify 之）
 * @param {import('http').IncomingMessage} [req] 给了就按请求的 Origin 回显 ACAO
 */
function json(res, code, obj, req) {
  const body = JSON.stringify(obj);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'Content-Length': Buffer.byteLength(body),
  };
  /* 与 200 路径同口径：有 Origin 就原样回显，没有就不发这个头 */
  const org = req && req.headers && req.headers.origin;
  if (org) headers['Access-Control-Allow-Origin'] = org;
  res.writeHead(code, headers);
  res.end(body);
}

/**
 * 体积超限时的 413 响应（H-7）。
 *
 * 以前这里只写 `json(res, 413, …)` 然后 `req.destroy()`：响应头里没有
 * Connection: close，客户端于是认为这条 keep-alive 连接还可以复用，把它放回
 * 全局 agent 的空闲池 —— 而服务端紧接着就把 socket 销毁了。**下一个请求
 * 复用这条已死的 socket → ECONNRESET**，前端表现为「偶发点了没反应」。
 *
 * 修法：先声明 Connection: close（客户端收到后直接把连接标成不可复用），
 * 再写响应，最后才 destroy。顺序不能反 —— 反过来写响应时会撞上已销毁的 socket。
 */
function jsonTooLarge(res, req) {
  res.setHeader('Connection', 'close');
  /* H-10：CORS 口径与 200 路径一致 —— 有 Origin 才回显，不再无条件发 '*' */
  json(res, 413, { code: 413, msg: 'body too large' }, req);
}

/* 代码类资源必须每次回源校验（配 ETag 走 304），否则改了前端 24 小时不生效 */
const CODE_EXT = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.txt']);
/* 图片/字体这类内容基本不变，可以放心长缓存 */
const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav']);

function cacheControlFor(ext) {
  if (CODE_EXT.has(ext)) return 'no-cache';
  if (ASSET_EXT.has(ext)) return 'public, max-age=86400';
  return 'no-cache';
}

/** 弱 ETag：size + mtime 足够定位一次内容变更，且不用读整文件 */
function etagFor(st) {
  return 'W/"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
}

function serveStatic(req, res) {
  /*
   * decodeURIComponent 对畸形转义（/%、/%zz、/%E0%A4%A）会抛 URIError。
   * 之前这行没有任何保护 → 一个畸形 GET 就能让整个 Node 进程退出，
   * 局域网里所有正在用这个服务的手机全部断连。必须自己接住。
   */
  let p;
  try {
    p = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('bad request');
  }
  /*
   * 审查 S-12：解码后含 NUL 的路径必须回 400，不能往下走。
   *
   * `decodeURIComponent('/a%00.js')` 本身**不抛**（%00 是合法转义），
   * 于是带着 '\0' 的字符串一路走到 fs.statSync —— Node 对含空字节的路径
   * 同步抛 TypeError（"...without null bytes"），被外层 catch 兜成 500。
   *
   * 语义上这是客户端畸形输入，应当是 400 不是 500；而且一个**不需要令牌**
   * 的 GET 就能无限刷服务端日志（实测 /a%00.js → 500）。
   */
  if (p.indexOf('\0') >= 0) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('bad request');
  }
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(ROOT, p));
  /* 前缀校验要带分隔符：只判断 startsWith(ROOT) 时，
     `/../app2/x` 归一化后仍以 `.../app` 开头会被误放行 */
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    return res.end('forbidden');
  }

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    const ext = path.extname(file).toLowerCase();
    const etag = etagFor(st);
    const cache = cacheControlFor(ext);
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cache,
      ETag: etag,
      /*
       * H-11：静态资源以前**一个安全响应头都没有**（全仓 grep 'nosniff' 零命中）。
       * 今天没有可直接利用的 XSS（esc() 覆盖与 safeCoverUrl() 白名单都核对过），
       * 但缺这些头等于「将来任何一处注入点都直接变成 XSS，没有第二道防线」。
       *
       * 只上这三条零风险项：
       *   · nosniff —— 禁止浏览器把 .js/.json 按 HTML 猜类型解析（老浏览器行为差异）；
       *   · Referrer-Policy: strict-origin-when-cross-origin —— 见下面那段 B-1 说明；
       *   · X-Frame-Options: SAMEORIGIN —— 挡点击劫持（--lan 开启时尤其相关）。
       *
       * 【B-1 / 1.4.5 修正】这里原来写的是 `no-referrer`，它与下面
       * `/ripple-token.js` 的签发门槛（browserSignalOk 要求 Origin 或 Referer
       * 解析出来就是本站）**直接对撞**：
       *
       *   `<script src="/ripple-token.js">` 是同源子资源加载，浏览器的
       *   Sec-Fetch-Mode 是 `no-cors` —— **不会加 Origin 头**（Origin 只在
       *   CORS 请求 / POST 这类场景才发）；而 Referer 又被 `no-referrer`
       *   抹掉了。于是 sameOriginRef 两条路都走不通 → 403 →
       *   `window.RIPPLE_TOKEN` 永远 undefined → 所有 /ncm/* 请求 401。
       *
       * 后果是**浏览器 / PWA 模式的在线功能全废**（搜索、歌单、每日推荐、
       * 评论、听歌识曲），而界面提示还是「刷新页面即可重新签发」——
       * 刷新一百次也没用。Android / 桌面端走原生通道，不受影响，
       * 所以这个洞从 1.3.9 起连续 5 版没人发现。
       *
       * 真 headless Chrome 实测（唯一变量法，其余一字不动）：
       *   no-referrer                     → RIPPLE_TOKEN=undefined，hot_search 401
       *   strict-origin-when-cross-origin → RIPPLE_TOKEN=string，    hot_search 200
       *
       * 为什么换成 `strict-origin-when-cross-origin` 而不是别的：
       *   · 同源请求带完整 Referer —— 令牌签发需要；
       *   · 跨源请求**只带 origin**（不带 path/query）—— 原来「本站 URL 不必
       *     带 query 泄露给外链」的意图**完全保留**；
       *   · HTTPS→HTTP 降级不带 —— 比原来更细，不引入新的泄露面。
       * 只放宽了「同源」这一档，而同源本来就不存在泄露问题。
       *
       * 护栏：tests/real-browser-token.test.js 用真 headless Chrome 加载
       * 真实 index.html，断言 window.RIPPLE_TOKEN 是字符串。这一条是本项目
       * **唯一**能看见这类故障的测试 —— 394 条测试里其余全部用手写请求头
       * 的 Node http.request，而 Node 不执行 referrer policy。
       *
       * 明确**不加 CSP**：1.3.5 的 L-4 已复核过「检查更新需要跨域 fetch GitHub API」
       * 这条权衡，本轮报告也写明不推翻它。CSP 要单独评估（nonce / connect-src 白名单），
       * 不能顺手塞一条会让更新检查静默失败的策略进来。
       */
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN',
    };
    /* 编辑器改名/覆盖后 mtime+size 通常会变；配合 ETag 让客户端少下一份 */
    if (ext === '.html' || cache === 'no-cache') headers['Last-Modified'] = st.mtime.toUTCString();

    /* 客户端已有同一版本 → 304，别再传一遍 body */
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').some((t) => t.trim() === etag)) {
      res.writeHead(304, headers);
      return res.end();
    }

    headers['Content-Length'] = st.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    /*
     * R-19：stat 到 open 之间文件可能被删 / 权限变了。
     * pipe 不会转发源流的 'error'，没人监听就会走成 uncaughtException，
     * 而这个响应已经写了 200 头 —— 只能销毁连接，否则客户端会挂到超时。
     */
    const stream = fs.createReadStream(file);
    stream.on('error', (err) => {
      console.warn('[ripple] 静态文件读取失败（' + ext + '）：' + (err && err.message));
      try { res.destroy(); } catch (_) {}
    });
    stream.pipe(res);
  });
}

const server = http.createServer((req, res) => {
  /*
   * 整个请求处理包一层：任何一处抛异常都只应该让这一个请求 500，
   * 而不是把进程带走（之前畸形 URL 就是这么打挂服务的）。
   */
  try {
    handleRequest(req, res);
  } catch (e) {
    console.error('[ripple] request failed:', e && e.message);
    /* H-10：500 路径同样按请求回显 Origin（以前走 json() 里的通配符） */
    try { json(res, 500, { code: 500, msg: 'internal error' }, req); } catch (e2) {}
  }
});

function handleRequest(req, res) {
  /* B-3：Host 白名单。DNS rebinding 的请求在这里就被挡掉，连静态文件都拿不到。 */
  if (!hostAllowed(req)) {
    /* R-26：把当前允许的 Host 列表一起回出去，换网络后用户自己就能找到该用哪个地址 */
    const body = Buffer.from(hostRejectBody(req), 'utf8');
    res.writeHead(421, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': body.length,
    });
    return res.end(body);
  }
  /* new URL 对畸形请求目标（如 'http://['）会抛 TypeError，同样要接住 */
  let u;
  try {
    u = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('bad request');
  }

  if (req.method === 'OPTIONS') {
    if (!originAllowed(req)) { res.writeHead(403); return res.end(); }
    const h = {
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Ripple-Token',
      'Vary': 'Origin',
    };
    const org = req.headers.origin;
    if (org) h['Access-Control-Allow-Origin'] = org;
    res.writeHead(204, h);
    return res.end();
  }

  if (u.pathname.startsWith('/ncm/')) {
    /*
     * E-34：/ncm/* 是「POST 命令」接口，必须限定方法。
     * 以前只校验前缀和令牌，没有任何方法检查：带令牌的 GET /ncm/logout
     * 会真的把用户注销、GET /ncm/comment_add 也能发评论（实测均成立）。
     * 预检 OPTIONS 在上面已经放行，这里只允许 POST，其余 405 + Allow。
     */
    if (req.method !== 'POST') {
      res.writeHead(405, {
        'Allow': 'POST, OPTIONS',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end('method not allowed: use POST');
    }
    /*
     * 这个接口用着你的网易云登录态：未登录时是公开搜索，
     * 一旦 .ripple-cookie 里有 MUSIC_U，它就能读你喜欢、改收藏、甚至把你登出。
     * 所以必须「同源 + 令牌」双校验，不能像以前那样对任意 Origin 开 '*'。
     */
    if (!originAllowed(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('origin not allowed');
    }
    const ip = clientIp(req);
    /* R-13：令牌短期 + 绑定 IP；过期/换 IP 都算无效，前端会因 401 提示重新打开页面 */
    const got = String(req.headers['x-ripple-token'] || '');
    if (!tokenValid(got, ip)) {
      res.writeHead(401, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify({
        code: 401,
        msg: 'missing or expired X-Ripple-Token',
        /*
         * S-03：这句话是前端「唯一可行动作」的权威口径 —— 失败原因可能是令牌过期、
         * 被别的设备挤出轮换窗口、或 Service Worker 回落的旧脚本，
         * 三种都只有「刷新页面重新签发」这一个解法。改动时务必同步前端
         * app/js/netease.js 里 401 的提示文案，别让两边说法打架。
         */
        hint: '令牌按来源 IP 绑定且有有效期，刷新页面即可重新签发',
      }));
    }
    /* 限流放在鉴权之后：没令牌的扫描不该消耗用户自己的配额 */
    const waitS = rateLimitTake(ip + '|ncm', RATE_LIMIT_PER_MIN);
    if (waitS > 0) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': String(waitS),
      });
      return res.end(JSON.stringify({ code: 429, msg: 'too many requests', retryAfter: waitS }));
    }
    const cmd = u.pathname.slice(5);
    let body = '';
    let bodyBytes = 0;
    let tooBig = false;
    /* 客户端提前断开（关页面 / 快速连点）后，await 回来的结果不该再写出去 */
    let closed = false;
    res.on('close', () => { closed = true; });
    const MAX_BODY = 256 * 1024;   // 参数都是小对象，256KB 足够，防止有人灌满内存
    req.setEncoding('utf8');
    req.on('data', (c) => {
      if (tooBig) return;
      /*
       * R-20：setEncoding('utf8') 之后 body.length 是 UTF-16 码元数，
       * 一个中文 3 字节、一个 emoji 4 字节 —— 按 length 计数，256KB 的上限
       * 实际能吃到约 700KB。改按真实字节累计。
       */
      bodyBytes += Buffer.byteLength(c, 'utf8');
      body += c;
      if (bodyBytes > MAX_BODY) {
        tooBig = true;
        body = '';
        /*
         * H-7：先 Connection: close 再写 413，最后才 destroy。
         * 少了这一步，客户端会把这条即将被销毁的连接放回空闲池，
         * 紧接着的下一个请求复用它就 ECONNRESET（实测修前 30 次里失败 13 次）。
         */
        try { jsonTooLarge(res, req); } catch (e) {}
        try { req.destroy(); } catch (e) {}
      }
    });
    req.on('end', async () => {
      if (tooBig) return;
      /*
       * 【M-2 / 1.4.5】以前是 `try { params = body ? JSON.parse(body) : {} } catch (e) {}`，
       * 三处缺陷：
       *
       *   ① `catch (e) {}` 把畸形 JSON 静默吞掉，params 留成 {}，
       *      请求照跑 —— 客户端拿到的是「上游 502」而不是「你的 body 不合法」；
       *   ② `JSON.parse('null')` **不抛异常**，返回 null，于是
       *      `ncmCall(cmd, null)` 拿到 null（`:933` 的默认参数只对
       *      undefined 生效），命令体里 `p.keywords` 直接抛 TypeError
       *      → 被归类成 502 并把 V8 原文（"Cannot read properties of
       *      null (reading 'keywords')"）回给客户端；
       *   ③ 数组同理（`p.keywords` 在数组上是 undefined，不报错但行为诡异）。
       *
       * 实测（变异服务绕开令牌后打同一批命令）：
       *   search      null→502 Cannot read properties of null (reading 'keywords')
       *   toplist     null→200 照跑
       *   logout      null→200 照跑
       * 同一种畸形输入三种结果，正是「静默转换」的典型后果。
       *
       * 现在：畸形 JSON / 非对象一律 400 并说明原因。这是**行为变更**
       * （垃圾 body 打 logout 从「照跑登出」变成 400），已写进 CHANGELOG。
       * 正常前端发的是 `params || {}`（netease.js），不受影响。
       */
      let params = {};
      if (body) {
        try {
          params = JSON.parse(body);
        } catch (e) {
          return json(res, 400, { code: 400, msg: '请求体不是合法 JSON' }, req);
        }
        if (params === null || typeof params !== 'object' || Array.isArray(params)) {
          return json(res, 400, { code: 400, msg: '请求体必须是 JSON 对象' }, req);
        }
      }
      try {
        const out = await ncmCall(cmd, params);
        /* 断开后直接返回：不写响应，也不让上游的 Set-Cookie 覆盖用户当前会话 */
        if (closed) return;
        const okH = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Vary': 'Origin',
        };
        if (req.headers.origin) okH['Access-Control-Allow-Origin'] = req.headers.origin;
        res.writeHead(200, okH);
        res.end(out);
      } catch (e) {
        /* 客户端已经走了就别再写，否则又是 write-after-end 噪音 */
        if (closed) return;
        const msg = String(e.message || e);
        /*
         * 参数/路径不合法是 400（客户端的问题），上游失败才是 502。
         * E-18：优先看显式的 err.badRequest 标记（badRequest() 统一打上），
         * 保留原来那两条正则当兜底 —— 万一有路径还在直接 throw new Error。
         */
        const bad = e && e.badRequest === true
          || /^bad upstream path/.test(msg)
          || /^(comments|comment_add|song_detail): /.test(msg);
        /* H-10：400/502 也回显本次请求的 Origin，不再用通配符 */
        json(res, bad ? 400 : 502, { code: bad ? 400 : 502, msg: msg }, req);
      }
    });
    return;
  }

  /*
   * R-13：页面加载时签发一份**新的**短期令牌（30 分钟、绑定来源 IP、每次加载轮换）。
   * 协议不变：前端仍然请求 /ripple-token.js，仍然只读 window.RIPPLE_TOKEN。
   * 旧令牌保留 TOKEN_KEEP_PREV 个在灰度窗口内，正在飞的在途请求不会立刻 401。
   */
  if (u.pathname === '/ripple-token.js') {
    /*
     * S-02：签发即轮换 —— 一次调用就会挤掉窗口里最旧的那一份。
     * 因此只认 GET：浏览器预取/预渲染、某些代理的健康探测会发 HEAD，
     * 一个不该动状态的请求凭空消耗别人的槽位不划算。405 而不是 404，
     * 这样排查的人一眼能看出是方法不对。
     */
    if (req.method !== 'GET') {
      res.writeHead(405, {
        'Allow': 'GET',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end('method not allowed: use GET');
    }
    if (!tokenEndpointAllowed(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      /* 别在 403 文案里承诺「同机一定拿不到」—— 伪造请求头可以过这一层（S-02） */
      return res.end('forbidden: token is only served to browser requests from this page');
    }
    /* 轮换窗口只有 TOKEN_KEEP_PREV+1 个槽位，不对签发做限流的话别人能把它一直刷掉 */
    const waitS = issueTokenLimited(req);
    if (waitS > 0) {
      res.writeHead(429, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': String(waitS),
      });
      return res.end('too many token requests, retry after ' + waitS + 's');
    }
    const token = issueToken(clientIp(req));
    const body = '/* Ripple 临时令牌：绑定来源 IP，有效期 '
      + Math.round(TOKEN_TTL_MS / 1000) + ' 秒，每次页面加载轮换 */\n'
      + 'window.RIPPLE_TOKEN=' + JSON.stringify(token) + ';\n';
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    return res.end(body);
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  return serveStatic(req, res);
}

/* 端口被占时给一句人话，而不是甩一段未捕获的 EADDRINUSE 堆栈 */
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('\n  端口 ' + PORT + ' 已被占用。\n'
      + '  要么换一个端口：node server.js 8081\n'
      + '  要么先结束占用的进程：pkill -f "node server.js"\n');
  } else {
    console.error('[ripple] server error:', e && (e.message || e));
  }
  process.exit(1);
});

/*
 * 兜底：只打印，不退出。
 *
 * 真实边界要说清（U-04）：Node 的 uncaughtException 拿到的是**注册点之后**
 * 逃出事件循环调用栈的一切同步异常 —— 不只是「没人 await 的偶发异常」，
 * 还包括某个请求处理函数自己抛出来、又没被 try-catch 兜住的那种。
 * 后者本该逐个请求 500，现在却会被这里吞成一条日志、那个请求永远不返回
 * （浏览器侧表现为超时）。所以正常路径的 try-catch 不能省，这里只是最后一道网。
 * 端口非法这类「启动参数错」在加载阶段就显式 exit(1)，不靠这里兜。
 */
process.on('uncaughtException', (e) => {
  console.error('[ripple] uncaught:', e && (e.stack || e.message || e));
});

/*
 * O-06：Node ≥15 对未处理的 Promise rejection 默认直接抛（进程退出）。
 * 现在 req.on('end', async …) / ncmPost 的错误都包在 try-catch 或 .catch 里，
 * 但「某个分支漏了 await」就会让服务静默死掉。与上面的策略保持一致：
 * 记录、不退出。
 */
process.on('unhandledRejection', (reason) => {
  console.error('[ripple] unhandled rejection:',
    reason && (reason.stack || reason.message || reason) || reason);
});

/** 启动时打印数据目录与两个状态文件的真实权限（R-30） */
function reportDataDir() {
  console.log('  数据目录   ' + DATA_DIR + (DATA_DIR === __dirname ? '（默认，脚本所在目录）' : ''));
  let bad = false;
  [COOKIE_FILE, TOKEN_FILE].forEach((f) => {
    let mode = null;
    try { mode = fs.statSync(f).mode & 0o777; } catch (e) { mode = null; }
    if (mode === null) {
      console.log('    ' + path.basename(f) + '  尚未创建');
      return;
    }
    const str = '0' + mode.toString(8);
    if (mode === 0o600) {
      console.log('    ' + path.basename(f) + '  ' + str + '  ✓');
    } else {
      bad = true;
      console.log('    ' + path.basename(f) + '  ' + str + '  ✗ 不是 0600');
    }
  });
  if (!bad) return;
  console.warn('\n  ⚠️⚠️  权限告警：数据文件的权限不是 0600。\n'
    + '     这通常是因为数据目录在 /sdcard 这类 fuse 挂载上 —— chmod 在那里是空操作。\n'
    + '     同机的其它应用可能读到你的网易云登录态与访问令牌。\n'
    + '     想真正收紧权限，把数据目录指到应用私有目录：\n'
    + '       node server.js ' + PORT + ' --data-dir /data/data/<pkg>/files/ripple\n'
    + '     （详见 README 的「安全与隐私」一节。）\n'
    + (LAN_ENABLED
      ? '     另外：当前已用 --lan 对外监听，上述权限问题在局域网里同样成立。\n'
      : ''));
}

/*
 * 审查 S-13：server.js 的 HTTP 行为此前**零测试**。
 *
 * 根因是 `require('./server.js')` 会直接 listen —— 测试一加载就占端口，
 * 于是 1148 行里约 200 行 HTTP 逻辑没有任何覆盖，而它恰恰是本项目里
 * 唯一「经手用户网易云登录态」的组件。上一轮 S-01（.local 页面签得出令牌
 * 但 API 全 403）就是「接线」问题，纯函数测试天生测不到。
 *
 * 现在：
 *   · `module.exports = { server, PORT, DATA_DIR, ... }` 让 e2e 测试能 require
 *     后自己选端口 listen（不再由本文件抢占）；
 *   · 只有当本文件是被**直接执行**（`node server.js`）时才自动 listen，
 *     行为与以前完全一致。
 */
const IS_MAIN = require.main === module;

if (IS_MAIN) server.listen(PORT, LISTEN_HOST, () => {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const k of Object.keys(nets)) {
    for (const n of nets[k] || []) {
      if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
    }
  }
  console.log('\n  Ripple 涟漪 · 本地服务已启动\n');
  console.log('  电脑访问   http://localhost:' + PORT);
  if (LAN_ENABLED) {
    ips.forEach((ip) => console.log('  手机访问   http://' + ip + ':' + PORT + '   （需同一 Wi-Fi）'));
    /*
     * H-9：对外监听时**必须**把能力边界说清楚。
     * 用户看到「手机访问 http://192.168.x.x:8080」很容易以为这条通道是有防护的，
     * 而实际上令牌签发门槛只挡得住网页 JS，挡不住同网段能执行程序的设备。
     */
    console.log('\n  ⚠️  --lan 已开启：同网段的其它设备可以访问本服务。'
      + '\n     令牌的签发门槛只防网页跨站，不防同网段主动请求；'
      + '\n     用完请关掉，或用完后 Ctrl+C 停止服务。');
  } else {
    console.log('  监听地址   ' + LISTEN_HOST + ':' + PORT + '（只允许本机访问）');
    console.log('  手机访问   需加 --lan 才会对外监听，例如：node server.js ' + PORT + ' --lan');
  }
  console.log('\n  网易云真接口已就绪：POST /ncm/<cmd>（weapi 加密，可带登录态）');
  console.log('  未登录也能搜索/试听；登录请用 APK，或在 .ripple-cookie 里放 MUSIC_U');
  console.log('  访问令牌  每次页面加载轮换，绑定来源 IP，有效期 '
    + sec.formatTtl(TOKEN_TTL_MS));
  reportDataDir();
  console.log('\n  按 Ctrl+C 停止\n');
  });

/*
 * 导出给测试用。
 *
 * 注意：这里只导出句柄，**不**自动 listen —— 测试自己调 server.listen(0)
 * 拿临时端口，用完 server.close()，互不干扰。
 */
module.exports = {
  server: server,
  PORT: PORT,
  DATA_DIR: DATA_DIR,
  ROOT: ROOT,
  SEC: sec,
  /* H-9：监听地址与局域网开关也是被测对象（默认必须收在回环里） */
  LISTEN_HOST: LISTEN_HOST,
  LAN_ENABLED: LAN_ENABLED,
  /* 几个测试要直接断言的内部函数（纯读，不改变状态） */
  allowedHosts: allowedHosts,
  tokenStats: tokenStats,
  /*
   * L-8：响应体的字节计数器与上限常量。
   * 导出是为了让 tests/server-http.test.js 能直接验证「按字节而非 UTF-16 码元」——
   * 这条判据没法用 e2e 测（要真让上游吐出 16MB 中文），只能做单元级对抗：
   * 同一批 chunk 分别喂给真计数器与朴素的 length 计数器，要求两者结论不同。
   */
  makeByteCounter: makeByteCounter,
  MAX_UPSTREAM_BODY: MAX_UPSTREAM_BODY,
  /* H-3：1.5.0 新命令的参数校验（纯函数，测试可直接喂非法入参断言抛错） */
  validateCommentFloor: validateCommentFloor,
  validateCommentReply: validateCommentReply,
  validateCommentLike: validateCommentLike,
  codePointLength: codePointLength,
};
