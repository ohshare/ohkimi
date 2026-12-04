// kimi-api —— Kimi 社区后端（作品广场，kimi.ohdep.us.ci/community）
//
// 三块能力：
//   1) 社区账号：注册 / 登录 / 登出 / 账号信息。
//      登录后可把本机的 Kimi refresh_token 加密存进账号，换手机登录社区账号即可恢复 Kimi 登录态。
//   2) 实时数据：作者主页拉该作者作品、全站搜索（都走 Kimi 官方 apiv2 接口）。
//   3) 桥接：GitHub Actions 抓取任务把站点自己的 Kimi 令牌推过来，
//      这样匿名访客也能用实时搜索 / 作者主页（Worker 只做只读查询）。
//
// 存储：KV（账号 / 加密后的令牌 / 结果缓存）
// 密钥：SESSION_SECRET（会话签名）、ENC_KEY（令牌加密）、SITE_UID（站点账号 userId）

const KIMI_BASE = "https://www.kimi.com/apiv2";
const KIMI_AUTH = "https://auth.kimi.com/api/account.gateway.v1.AuthService/RefreshToken";

const KIMI_HEADERS = {
  "Content-Type": "application/json",
  "Accept": "application/json",
  "x-msh-platform": "web",
  "x-msh-version": "2.1.0",
  "R-Timezone": "Asia/Shanghai",
  "X-Language": "zh-CN",
  "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
};

const PBKDF2_ITER = 100000;   // Workers 的 PBKDF2 上限是 100000
const SESSION_TTL = 30 * 24 * 3600;   // 会话 30 天
const CACHE_TTL_AUTHOR = 900;           // 作者作品缓存 15 分钟
const CACHE_TTL_SEARCH = 300;           // 搜索结果缓存 5 分钟
// Kimi 的 access_token 实际只有 15 分钟有效期（exp-iat=900s），
// 这里必须留出余量，否则会把已过期的 AT 当成可用，导致 401。
const AT_MAX_AGE = 10 * 60;             // access_token 最多缓存 10 分钟（实际有效期 15 分钟）
const RT_MAX_AGE = 30 * 24 * 3600;      // refresh_token 兜底 30 天

const CORS = {
  "Access-Control-Allow-Origin": "https://kimi.ohdep.us.ci",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(obj, status, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS, extraHeaders || {}),
  });
}

function b64e(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

function b64d(str) {
  const bin = atob(String(str || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toB64(buf) {
  return b64e(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return b64d(s);
}

function hex(buf) {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return hex(a);
}

const enc = () => new TextEncoder();

async function hmacHex(keyBytes, msg) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc().encode(msg)));
}

async function pwHash(pw, saltB64) {
  const key = await crypto.subtle.importKey("raw", enc().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: fromB64(saltB64), iterations: PBKDF2_ITER, hash: "SHA-256" }, key, 256);
  return toB64(bits);
}

async function aesKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", enc().encode(String(secret || "")));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function aesEncrypt(key, plain) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc().encode(plain));
  return { iv: toB64(iv), ct: toB64(ct) };
}

async function aesDecrypt(key, ivB64, ctB64) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(ivB64) }, key, fromB64(ctB64));
  return new TextDecoder().decode(pt);
}

function getCookie(req, name) {
  const ck = req.headers.get("Cookie") || "";
  for (const part of ck.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

const SESSION_COOKIE = "kac_sess";

// 会话 cookie：<uid>.<用户名>.<签名>
// 用户名放进 cookie 是为了「换设备登录」时只查一次 KV：
// KV 是最终一致的，注册时写的 u:<name> 和 ui:<id> 两份记录到达各 PoP 的时间
// 可能不同步，两次读任一次读不到就会误判为未登录。
// 老格式 <uid>.<签名> 仍然兼容（没有用户名时回退查 ui:<id>）。
function sessionCookie(uid, name, sig, maxAge) {
  const v = uid + "." + (name || "") + "." + sig;
  return SESSION_COOKIE + "=" + v + "; HttpOnly; Path=/; Max-Age=" + maxAge + "; SameSite=Lax; Secure";
}

// 计算会话签名（带用户名的新格式）
async function signSession(env, uid, name, pwHashVal) {
  return hmacHex(enc().encode(env.SESSION_SECRET), uid + "|" + name + "|" + pwHashVal.slice(0, 12));
}

// 老格式签名（不含用户名）
async function signSessionLegacy(env, uid, pwHashVal) {
  return hmacHex(enc().encode(env.SESSION_SECRET), uid + "|" + pwHashVal.slice(0, 12));
}

// 账号索引：uid -> 用户名。注册时同时写两份（KV 是最终一致的，
// 两份一起写、一起读，任一份缺失都会导致登录态失效）。
async function lookupName(env, uid) {
  const v = await env.KV.get("ui:" + uid);
  return v || "";
}

async function currentUser(env, req) {
  const raw = getCookie(req, SESSION_COOKIE);
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length < 2) return null;
  const uid = parts[0];
  let name = "";
  let sig = "";
  if (parts.length >= 3) { name = parts[1]; sig = parts.slice(2).join("."); }
  else { sig = parts[1]; }
  if (!uid || !sig) return null;
  // 新格式自带用户名；老格式回退到 ui:<id> 反查表
  if (!name) {
    name = await lookupName(env, uid);
    if (!name) return null;
  }
  const u = await readUser(env, name);
  if (!u) return null;
  const want = (parts.length >= 3)
    ? await signSession(env, uid, name, u.pw)
    : await signSessionLegacy(env, uid, u.pw);
  if (want !== sig) return null;
  u.name = name;
  return u;
}

// 读账号记录并解析；读不到或坏了返回 null（绝不凭空造一个空记录）
async function readUser(env, name) {
  const rec = await env.KV.get("u:" + name);
  if (!rec) return null;
  try {
    const u = JSON.parse(rec);
    return (u && u.id && u.pw) ? u : null;
  } catch (e) { return null; }
}

// 写回账号记录：只允许改指定字段，且必须保留 id/pw/salt，
// 否则一次误写就会让用户彻底登不上账号。
async function updateUser(env, name, patch) {
  const u = await readUser(env, name);
  if (!u) return null;
  const next = Object.assign({}, u, patch);
  if (!next.id || !next.pw || !next.salt) return null;   // 关键字段缺一不可
  await env.KV.put("u:" + name, JSON.stringify(next));
  return next;
}

// ---------------- Kimi 令牌（站点自己的） ----------------

async function readSiteTokens(env) {
  const raw = await env.KV.get("site:tok");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

async function storeSiteTokens(env, at, rt) {
  const key = await aesKey(env.ENC_KEY);
  const rec = { at: at, atTs: Date.now() };
  if (rt) {
    const e = await aesEncrypt(key, rt);
    rec.rt = e;
    rec.rtTs = Date.now();
  }
  await env.KV.put("site:tok", JSON.stringify(rec), { expirationTtl: 35 * 24 * 3600 });
  return rec;
}

async function kimiAuth(rt) {
  const r = await fetch(KIMI_AUTH, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify({ refreshToken: rt }),
  });
  if (!r.ok) return null;
  let j = null;
  try { j = await r.json(); } catch (e) { return null; }
  const at = j && (j.accessToken || (j.data && j.data.accessToken));
  if (!at) return null;
  const nrt = (j && (j.refreshToken || (j.data && j.data.refreshToken))) || rt;
  return { at, rt: nrt };
}

// 取一个可用的 access_token：优先用缓存的，过期或 401 时用 refresh_token 换新的
async function siteAccessToken(env) {
  const rec = await readSiteTokens(env);
  if (!rec) return null;
  if (rec.at && Date.now() - (rec.atTs || 0) < AT_MAX_AGE * 1000) return rec.at;
  if (!rec.rt) return null;
  let rt;
  try {
    const key = await aesKey(env.ENC_KEY);
    rt = await aesDecrypt(key, rec.rt.iv, rec.rt.ct);
  } catch (e) { return null; }
  if (Date.now() - (rec.rtTs || 0) > RT_MAX_AGE * 1000) return null;
  const got = await kimiAuth(rt);
  if (!got) return null;
  await storeSiteTokens(env, got.at, got.rt);
  return got.at;
}

async function kimiPost(env, path, body) {
  const at = await siteAccessToken(env);
  if (!at) return { ok: false, status: 503, err: "no_site_token" };
  const r = await fetch(KIMI_BASE + "/" + path, {
    method: "POST",
    headers: Object.assign({}, KIMI_HEADERS, { Authorization: "Bearer " + at }),
    body: JSON.stringify(body),
  });
  if (r.status === 401) {
    // 令牌失效：丢掉缓存的 AT，下次用 refresh_token 换
    const rec = await readSiteTokens(env);
    if (rec) { rec.at = ""; await env.KV.put("site:tok", JSON.stringify(rec), { expirationTtl: 35 * 24 * 3600 }); }
    return { ok: false, status: 401, err: "token_expired" };
  }
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { ok: r.ok, status: r.status, j: j };
}

// ---------------- 数据归一化 ----------------

function nameVariants(name) {
  const out = [];
  const push = (s) => {
    const t = String(s || "").trim();
    if (t && out.indexOf(t) < 0) out.push(t);
  };
  push(name);
  push(String(name || "").replace(/[（(【\[].*?[）)】\]]/g, "").trim());
  push(String(name || "").replace(/[（(【\[].*?[）)】\]]/g, "").trim().split(/\s+/)[0]);
  return out;
}

function normAuthor(raw) {
  // GetUserProfile 返回 { userBase:{...}, userStat:{...} }，资料与统计要合并
  const ub = (raw && (raw.userBase || raw)) || {};
  const st = (raw && raw.userStat) || {};
  const av = (ub.avatarImage && ub.avatarImage.url) || ub.avatar || "";
  return {
    id: String(ub.userId || ub.id || ""),
    name: ub.name || "匿名",
    avatar: av,
    bio: ub.bio || "",
    followers: st.followerNum || 0,
    following: st.followingNum || 0,
    likes: st.momentLikesNum || 0,
    works: st.momentNum || 0,
  };
}

function normWork(m) {
  if (!m || typeof m !== "object") return null;
  const c = m.content || {};
  const card = m.chatShareCard || {};
  const hf = card.htmlFile || {};
  const cover = hf.coverImage || {};
  let coverUrl = cover.originUrl || cover.thumbnailUrl || "";
  if (coverUrl && coverUrl.indexOf("x-tos-process") >= 0) coverUrl = coverUrl.split("?")[0];
  const st = m.stat || {};
  const id = String(m.id || "");
  if (!id) return null;
  const images = [];
  const media = c.media || {};
  for (const im of media.images || []) {
    const u = im.thumbnailUrl || im.originUrl || "";
    if (u) images.push(u);
  }
  let title = c.title || "";
  const segs = (c.chatInfo || {}).segments || [];
  if (!title) {
    for (const s of segs) {
      if (s && s.role === "CHAT_ROLE_USER" && s.text) { title = String(s.text).slice(0, 80); break; }
    }
  }
  const body = String(c.text || c.excerpt || "").slice(0, 600);
  if (!title && body) title = body.split("\n")[0].slice(0, 60);   // 没有标题就用正文首行
  return {
    id: id,
    title: title,
    text: body,
    images: images.slice(0, 9),
    author: normAuthor(m.author),
    create_time: m.createTime || m.publishTime || "",
    likes: Number(st.likeNum) || 0,
    comment_num: Number(st.commentNum) || 0,
    html_url: hf.cdnUrl || "",
    cover: coverUrl,
    comments: [],
  };
}

function pickWorks(list) {
  const out = [];
  const seen = {};
  for (const x of list || []) {
    const m = x && x.moment ? x.moment : x;
    const w = normWork(m);
    if (!w || seen[w.id]) continue;
    seen[w.id] = 1;
    out.push(w);
  }
  return out;
}

// 拉某作者发布的全部作品：ListFeeds + FEED_CATEGORY_USER_PUBLISH + userId。
// 之前只能「按作者名去搜索、再按 userId 过滤」，同名/别名/改名都会漏，
// 而且搜索是短语匹配，命不全（实测一个作者 278 条只搜到 135 条）。
// 这个接口直接按作者维度给全量，是唯一能拿全的办法。
async function listAuthorWorks(env, uid, maxPages) {
  const cap = maxPages || 40;
  const out = [];
  const seen = {};
  let token = "";
  for (let i = 0; i < cap; i++) {
    const body = { category: "FEED_CATEGORY_USER_PUBLISH", userId: String(uid), pageSize: 50 };
    if (token) body.pageToken = token;
    const r = await kimiPost(env, "moment.v1.FeedService/ListFeeds", body);
    if (!r.ok || !r.j) break;
    const feeds = Array.isArray(r.j.feeds) ? r.j.feeds : [];
    if (!feeds.length && !r.j.nextPageToken) break;
    for (const f of feeds) {
      const m = f && f.moment ? f.moment : f;
      const id = String((m && m.id) || "");
      if (!id || seen[id]) continue;
      seen[id] = 1;
      out.push(m);
    }
    const next = String(r.j.nextPageToken || "");
    if (!next || next === token || r.j.isLastPage === true) break;
    token = next;
    if (out.length > 2000) break;
  }
  return out;
}

// 翻页参数是 pageToken（实测 nextPageToken 回传不生效，pageToken 才翻得动）
async function searchWorks(env, query, maxPages, pageSize) {
  const pages = maxPages || 4;
  const ps = pageSize || 50;
  let token = null;
  const out = [];
  const seen = {};
  for (let i = 0; i < pages; i++) {
    const body = { query: query, sessionId: "kc-" + Date.now() + "-" + i, pageSize: ps };
    if (token) body.pageToken = token;
    const r = await kimiPost(env, "moment.v1.SearchService/SearchMoments", body);
    if (!r.ok || !r.j) break;
    const arr = r.j.moments || r.j.relatedMoments || [];
    if (!Array.isArray(arr) || !arr.length) break;
    for (const x of arr) {
      const m = x && x.moment ? x.moment : x;
      const id = String((m && m.id) || "");
      if (id && seen[id]) continue;
      if (id) seen[id] = 1;
      out.push(x);
    }
    token = r.j.nextPageToken || r.j._nextPageToken || null;
    if (!token) break;
  }
  return out;
}

// 拉粉丝榜分布（站点自己的 rank.json 端点 → GitHub data.json）
// 用于结合「作者实时粉丝数」实时重算名次：榜上其余人的粉丝数变化慢，
// 而作者本人的粉丝数是实时的，所以实时名次 = 1 + 榜上粉丝数比自己多的人数。
// 粉丝榜数据源：GitHub 上的 data.json（粉丝榜榜单）。
// 不能拉本站域名（Worker 回源到自己会 522），jsdelivr 镜像又有几小时延迟，
// 所以直接读 GitHub contents API（带 token，匿名访问会被限流/403）。
const RANK_URL = "https://api.github.com/repos/ohshare/ohkimi/contents/data.json";
const CACHE_TTL_BOARD = 300;           // 榜单分布缓存 5 分钟

async function loadBoard(env) {
  const RANK_HDR = {
    "Accept": "application/vnd.github.raw",
    "User-Agent": "kimi-api",
    "Authorization": "Bearer " + (env.GH_TOKEN || ""),
  };
  const ck = "c:board";
  const mem = memGet(ck);
  if (mem) return mem;
  const cached = await env.KV.get(ck);
  if (cached) {
    try {
      const v = JSON.parse(cached);
      // KV 里的条目带抓取时间，超过 TTL 就不再用（否则榜单会比流水线还旧）
      if (v && v.fetchedAt && Date.now() - v.fetchedAt < CACHE_TTL_BOARD * 1000) {
        memSet(ck, v, CACHE_TTL_BOARD);
        return v;
      }
    } catch (e) { /* ignore */ }
  }
  try {
    const r = await fetch(RANK_URL, { headers: RANK_HDR, cf: { cacheTtl: 60 } });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || !Array.isArray(j.bloggers)) return null;
    const list = j.bloggers.map((b) => ({
      uid: String(b.userId || ""),
      name: b.name || "",
      followers: Number(b.followers) || 0,
    }));
    if (!list.length) return null;
    const v = { at: j.updated_at || "", list, fetchedAt: Date.now() };
    await env.KV.put(ck, JSON.stringify(v), { expirationTtl: 3600 });
    memSet(ck, v, CACHE_TTL_BOARD);
    return v;
  } catch (e) {
    return null;
  }
}

// 用作者实时粉丝数，在榜单分布里实时重算名次
function liveRank(board, uid, followers) {
  if (!board || !board.list || !board.list.length) return null;
  const f = Number(followers) || 0;
  let higher = 0;
  let listed = false;
  for (const b of board.list) {
    if (b.uid === uid) { listed = true; continue; }   // 自己用实时粉丝数，不看榜上旧值
    if (b.followers > f) higher++;
  }
  return { rank: higher + 1, total: board.list.length, listed: listed, at: board.at };
}

async function handleAuthor(env, url, req) {
  const uid = (url.searchParams.get("uid") || "").trim();
  if (!uid) return json({ ok: false, msg: "缺少 uid" }, 400);

  const ip = reqIp(req);
  const rl = await rateLimit(env, "rl:author:" + ip, 60, 60);
  if (!rl.ok) return json({ ok: false, msg: "请求过于频繁，请稍后再试" }, 429);

  // 作品列表较稳定、且抓取代价高（多次搜索），单独缓存 15 分钟；
  // 粉丝数与粉丝榜排名则每次实时取，否则作者页会一直显示旧数据。
  const ck = "c:aw:" + uid;
  let works = memGet(ck);
  if (!works) {
    const raw = await env.KV.get(ck);
    if (raw) {
      try { works = JSON.parse(raw); memSet(ck, works, CACHE_TTL_AUTHOR); } catch (e) { works = null; }
    }
  }
  if (!works) {
    // 优先用 ListFeeds 直接按作者维度取全量；
    // 该接口不可用时（比如站点令牌只允许匿名读）再退回「按作者名搜索 + 按 id 过滤」。
    let list = await listAuthorWorks(env, uid);
    if (!list.length) {
      const prof0 = await kimiPost(env, "moment.v1.UserService/GetUserProfile", { userId: uid });
      const a0 = prof0.ok && prof0.j ? normAuthor(prof0.j) : null;
      if (!a0 || !a0.id) return json({ ok: false, msg: "获取作者资料失败" }, prof0.status || 502);
      const raw = [];
      for (const q of nameVariants(a0.name)) {
        const hits = await searchWorks(env, q, 4, 50);
        for (const h of hits) raw.push(h);
        if (raw.length > 400) break;
      }
      list = pickWorks(raw.filter((x) => {
        const m = x && x.moment ? x.moment : x;
        const a = (m && m.author) || {};
        const ub = a.userBase || a;
        return String(ub.userId || ub.id || "") === uid;
      }));
    }
    // list 来自 listAuthorWorks（原始 moment）或 pickWorks（已归一化），
    // 这里统一再过一次 pickWorks，保证 title/text 等字段都归一化过。
    works = pickWorks(list);
    works.sort((a, b) => String(b.create_time || "").localeCompare(String(a.create_time || "")));
    await env.KV.put(ck, JSON.stringify(works), { expirationTtl: CACHE_TTL_AUTHOR });
    memSet(ck, works, CACHE_TTL_AUTHOR);
  }

  const prof = await kimiPost(env, "moment.v1.UserService/GetUserProfile", { userId: uid });
  const author = prof.ok && prof.j ? normAuthor(prof.j) : null;
  if (!author || !author.id) return json({ ok: false, msg: "获取作者资料失败" }, prof.status || 502);

  const board = await loadBoard(env);
  const rk = liveRank(board, uid, author.followers);

  const payload = {
    ok: true,
    author: author,
    rank: rk ? rk.rank : null,          // 实时名次（结合作者实时粉丝数重算）
    rankTotal: rk ? rk.total : null,     // 榜单总人数
    rankListed: rk ? rk.listed : null,   // 该作者是否在榜单内
    rankAt: rk ? rk.at : "",             // 榜单快照时间
    works: works,
    found: works.length,
    total: author.works || works.length,
    at: Date.now(),
  };
  return json(payload, 200, { "Cache-Control": "public, max-age=60" });
}

// 搜用户：SearchUsers。返回的形状是 { userInfo: { userBase, userStat } }，
// 正好和 normAuthor 期望的一致，直接复用。
async function searchUsers(env, query, maxPages) {
  const pages = maxPages || 2;
  const out = [];
  const seen = {};
  let token = "";
  for (let i = 0; i < pages; i++) {
    const body = { query: query, pageSize: 20 };
    if (token) body.pageToken = token;
    const r = await kimiPost(env, "moment.v1.SearchService/SearchUsers", body);
    if (!r.ok || !r.j) break;
    const rows = Array.isArray(r.j.users) ? r.j.users : [];
    for (const u of rows) {
      const info = u.userInfo || u;
      const a = normAuthor(info);
      if (!a || !a.id || seen[a.id]) continue;
      seen[a.id] = 1;
      out.push(a);
    }
    const next = String(r.j.nextPageToken || "");
    if (!next || next === token) break;
    token = next;
  }
  return out;
}

async function handleSearchUsers(env, url, req) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) return json({ ok: false, msg: "缺少关键词" }, 400);
  if (q.length > 40) return json({ ok: false, msg: "关键词过长" }, 400);

  const ip = reqIp(req);
  const rl = await rateLimit(env, "rl:su:" + ip, 60, 60);
  if (!rl.ok) return json({ ok: false, msg: "请求过于频繁，请稍后再试" }, 429);

  const ck = "c:su:" + toB64(enc().encode(q));
  const mem = memGet(ck);
  if (mem) return json(mem, 200, { "Cache-Control": "public, max-age=60" });
  const cached = await env.KV.get(ck);
  if (cached) {
    try {
      const v = JSON.parse(cached);
      memSet(ck, v, CACHE_TTL_SEARCH);
      return json(v, 200, { "Cache-Control": "public, max-age=60" });
    } catch (e) { /* ignore */ }
  }

  let list = await searchUsers(env, q, 2);
  // 结果太少时按拆词再搜一遍（搜用户时关键词往往是作品名）
  if (list.length < 8) {
    const terms = q.split(/[\s,，、。;；]+/).filter((t) => t.length > 0);
    if (terms.length > 1) {
      for (const t of terms) {
        const hit = await searchUsers(env, t, 1);
        for (const u of hit) {
          if (!list.some((x) => x.id === u.id)) list.push(u);
        }
        if (list.length > 60) break;
      }
    }
  }
  const payload = { ok: true, query: q, users: list, found: list.length, at: Date.now() };
  await env.KV.put(ck, JSON.stringify(payload), { expirationTtl: CACHE_TTL_SEARCH });
  memSet(ck, payload, CACHE_TTL_SEARCH);
  return json(payload, 200, { "Cache-Control": "public, max-age=60" });
}

async function handleSearch(env, url, req) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) return json({ ok: false, msg: "缺少关键词" }, 400);
  if (q.length > 40) return json({ ok: false, msg: "关键词过长" }, 400);

  const ip = reqIp(req);
  const rl = await rateLimit(env, "rl:search:" + ip, 60, 60);
  if (!rl.ok) return json({ ok: false, msg: "请求过于频繁，请稍后再试" }, 429);

  const ck = "c:search:" + toB64(enc().encode(q));
  const mem = memGet(ck);
  if (mem) return json(mem, 200, { "Cache-Control": "public, max-age=60" });
  const cached = await env.KV.get(ck);
  if (cached) {
    try {
      const v = JSON.parse(cached);
      memSet(ck, v, CACHE_TTL_SEARCH);
      return json(v, 200, { "Cache-Control": "public, max-age=60" });
    } catch (e) { /* ignore */ }
  }

  // Kimi 的搜索是短语匹配，多词组合常常搜不到东西：
  // 先按原样搜一次，结果太少再拆成词分别搜并合并
  let raw = await searchWorks(env, q, 4, 50);
  let works = pickWorks(raw);
  if (works.length < 10) {
    const terms = q.split(/[\s,，、。;；]+/).filter((t) => t.length > 0);
    if (terms.length > 1) {
      for (const t of terms) {
        const hit = await searchWorks(env, t, 2, 50);
        for (const h of hit) raw.push(h);
        if (raw.length > 400) break;
      }
      works = pickWorks(raw);
    }
  }
  works.sort((a, b) => (b.likes + b.comment_num * 3) - (a.likes + a.comment_num * 3));
  const payload = { ok: true, query: q, works: works, found: works.length, at: Date.now() };
  await env.KV.put(ck, JSON.stringify(payload), { expirationTtl: CACHE_TTL_SEARCH });
  memSet(ck, payload, CACHE_TTL_SEARCH);
  return json(payload, 200, { "Cache-Control": "public, max-age=60" });
}

// 取访客 IP（限流用）
function reqIp(req) {
  return (req && req.headers && req.headers.get("CF-Connecting-IP")) || "anon";
}

// ---------------- 社区账号 ----------------

async function handleRegister(env, req) {
  const d = await req.json().catch(() => ({}));
  const name = String(d.u || "").trim().toLowerCase();
  const pw = String(d.p || "");
  const nick = String(d.n || "").trim().slice(0, 20) || name;
  if (!/^[a-z0-9_-]{3,16}$/.test(name)) return json({ ok: false, msg: "用户名需 3-16 位，仅支持字母、数字、下划线、连字符" }, 400);
  if (pw.length < 6) return json({ ok: false, msg: "密码至少 6 位" }, 400);
  if (await env.KV.get("u:" + name)) return json({ ok: false, msg: "该用户名已被占用，换一个或直接登录", code: "taken" }, 409);
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await pwHash(pw, salt);
  const id = randomHex(12);
  await env.KV.put("u:" + name, JSON.stringify({ id, pw: hash, salt, nick, at: Date.now(), rt: null }));
  await env.KV.put("ui:" + id, name);
  const sig = await signSession(env, id, name, hash);
  return json({ ok: true, user: { id, name, nick } }, 200, { "Set-Cookie": sessionCookie(id, name, sig, SESSION_TTL) });
}

async function handleLogin(env, req) {
  const d = await req.json().catch(() => ({}));
  const name = String(d.u || "").trim().toLowerCase();
  const pw = String(d.p || "");
  const u = await readUser(env, name);
  if (!u) return json({ ok: false, msg: "该用户名不存在，请先注册", code: "no_user" }, 401);
  const hash = await pwHash(pw, u.salt);
  if (hash !== u.pw) return json({ ok: false, msg: "密码不正确", code: "bad_pw" }, 401);
  const sig = await signSession(env, u.id, name, u.pw);
  return json({ ok: true, user: { id: u.id, name: name, nick: u.nick || name }, hasToken: !!u.rt }, 200, { "Set-Cookie": sessionCookie(u.id, name, sig, SESSION_TTL) });
}

async function handleLogout(env, req) {
  const raw = getCookie(req, SESSION_COOKIE);
  if (raw) {
    const uid = raw.split(".")[0];
    await env.KV.delete("sess:" + uid + ":" + raw.slice(raw.indexOf(".") + 1));
  }
  return json({ ok: true }, 200, { "Set-Cookie": SESSION_COOKIE + "=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax; Secure" });
}

async function handleMe(env, req) {
  const u = await currentUser(env, req);
  // 「当前是否登录」是状态查询，用 200 + ok:false，避免浏览器控制台报 401
  if (!u) return json({ ok: false, user: null });
  const name = u.name || "";
  return json({ ok: true, user: { id: u.id, name: name, nick: u.nick || name }, hasToken: !!u.rt });
}

// 把本机的 Kimi 令牌加密后存进账号（服务端只存密文）
async function handleLink(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json({ ok: false, msg: "未登录" }, 401);
  const d = await req.json().catch(() => ({}));
  const rt = String(d.rt || "").trim();
  if (rt.length < 20) return json({ ok: false, msg: "令牌无效" }, 400);
  const key = await aesKey(env.ENC_KEY);
  const e = await aesEncrypt(key, rt);
  // 只在读到了完整记录时才改写：读不到就报错，
  // 否则会把 pw/salt 一起写没，账号从此再也登不上。
  const ok = await updateUser(env, u.name, { rt: e, rtAt: Date.now() });
  if (!ok) return json({ ok: false, msg: "账号记录读取失败，请稍后重试" }, 500);
  return json({ ok: true });
}

async function handleUnlink(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json({ ok: false, msg: "未登录" }, 401);
  const ok = await updateUser(env, u.name, { rt: null });
  if (!ok) return json({ ok: false, msg: "账号记录读取失败，请稍后重试" }, 500);
  return json({ ok: true });
}

// 修改密码：校验旧密码 → 换新 salt/hash → 旧会话失效（签名里含 pw）
async function handlePassword(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json({ ok: false, msg: "未登录" }, 401);
  const d = await req.json().catch(() => ({}));
  const oldPw = String(d.old || "");
  const newPw = String(d.p || "");
  if (!oldPw || !newPw) return json({ ok: false, msg: "请填写原密码和新密码" }, 400);
  if (newPw.length < 6) return json({ ok: false, msg: "新密码至少 6 位" }, 400);
  if (newPw.length > 128) return json({ ok: false, msg: "新密码太长" }, 400);
  if (oldPw === newPw) return json({ ok: false, msg: "新密码不能与原密码相同" }, 400);
  const oldHash = await pwHash(oldPw, u.salt);
  if (oldHash !== u.pw) return json({ ok: false, msg: "原密码不正确" }, 401);
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await pwHash(newPw, salt);
  const ok = await updateUser(env, u.name, { pw: hash, salt: salt, pwAt: Date.now() });
  if (!ok) return json({ ok: false, msg: "账号记录读取失败，请稍后重试" }, 500);
  // 密码变了 → 旧 cookie 的签名不再匹配，这里下发新 cookie 让本机继续登录
  const sig = await signSession(env, u.id, u.name, hash);
  return json({ ok: true, user: { id: u.id, name: u.name, nick: u.nick || u.name }, hasToken: !!u.rt }, 200, { "Set-Cookie": sessionCookie(u.id, u.name, sig, SESSION_TTL) });
}

// 取回绑定的 Kimi 令牌（换设备同步登录态用）
async function handlePullToken(env, req) {
  const u = await currentUser(env, req);
  if (!u) return json({ ok: false, msg: "未登录" }, 401);
  if (!u.rt) return json({ ok: false, msg: "账号未绑定 Kimi 令牌" }, 404);
  try {
    const key = await aesKey(env.ENC_KEY);
    const rt = await aesDecrypt(key, u.rt.iv, u.rt.ct);
    return json({ ok: true, rt: rt });
  } catch (e) {
    return json({ ok: false, msg: "令牌解密失败" }, 500);
  }
}

// ---------------- 桥接：Actions 把站点令牌推过来 ----------------
// 鉴权：推送的 access_token 必须属于站点自己的 Kimi 账号（GetMe 校验 uid），
//       别人的令牌一律拒绝；另外按 IP 限流，防止被刷。
async function handleBridge(env, req) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const rl = await rateLimit(env, "rl:bridge:" + ip, 30, 60);
  if (!rl.ok) return json({ ok: false, msg: "too many requests" }, 429);

  const d = await req.json().catch(() => ({}));
  const at = String(d.at || "").trim();
  const rt = String(d.rt || "").trim();
  if (!at || at.length < 20) return json({ ok: false, msg: "缺少 at" }, 400);
  if (!rt || rt.length < 20) return json({ ok: false, msg: "缺少 rt" }, 400);

  // 校验这个 AT 属于站点自己的 Kimi 账号
  let uid = "";
  try {
    const r = await fetch(KIMI_BASE + "/moment.v1.UserService/GetMe", {
      method: "POST",
      headers: Object.assign({}, KIMI_HEADERS, { Authorization: "Bearer " + at }),
      body: "{}",
    });
    const j = await r.json();
    const ub = (j && (j.userBase || (j.userInfo && j.userInfo.userBase))) || {};
    uid = String(ub.userId || "");
  } catch (e) { uid = ""; }
  const expect = String(env.SITE_UID || "");
  if (!uid) return json({ ok: false, msg: "at 无效" }, 401);
  if (expect && uid !== expect) return json({ ok: false, msg: "uid 不匹配: " + uid }, 403);

  await storeSiteTokens(env, at, rt);
  return json({ ok: true, uid: uid });
}

// 固定窗口限流（KV 计数）
async function rateLimit(env, key, limit, windowSec) {
  const w = Math.floor(Date.now() / (windowSec * 1000));
  const k = key + ":" + w;
  const cur = Number((await env.KV.get(k)) || "0") + 1;
  await env.KV.put(k, String(cur), { expirationTtl: windowSec * 2 });
  return { ok: cur <= limit };
}

// 进程内缓存：同一 isolate 内重复请求直接命中，省一次 KV + 一次上游调用
const MEM = new Map();
const MEM_MAX = 200;

function memGet(key) {
  const hit = MEM.get(key);
  if (!hit) return null;
  if (Date.now() > hit.exp) { MEM.delete(key); return null; }
  return hit.val;
}

function memSet(key, val, ttlSec) {
  if (MEM.size >= MEM_MAX) MEM.clear();
  MEM.set(key, { val: val, exp: Date.now() + ttlSec * 1000 });
}

// ---------------- 路由 ----------------

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    try {
      if (p === "/kapi/health") {
        const at = await siteAccessToken(env);
        return json({ ok: true, live: !!at });
      }
      if (p === "/kapi/auth/register" && req.method === "POST") return await handleRegister(env, req);
      if (p === "/kapi/auth/login" && req.method === "POST") return await handleLogin(env, req);
      if (p === "/kapi/auth/logout" && req.method === "POST") return await handleLogout(env, req);
      if (p === "/kapi/auth/password" && req.method === "POST") return await handlePassword(env, req);
      if (p === "/kapi/auth/me" && req.method === "GET") return await handleMe(env, req);
      if (p === "/kapi/auth/link" && req.method === "POST") return await handleLink(env, req);
      if (p === "/kapi/auth/unlink" && req.method === "POST") return await handleUnlink(env, req);
      if (p === "/kapi/auth/token" && req.method === "GET") return await handlePullToken(env, req);
      if (p === "/kapi/bridge" && req.method === "POST") return await handleBridge(env, req);
      if (p === "/kapi/author" && req.method === "GET") return await handleAuthor(env, url, req);
      if (p === "/kapi/search" && req.method === "GET") return await handleSearch(env, url, req);
      if (p === "/kapi/search/users" && req.method === "GET") return await handleSearchUsers(env, url, req);
      return json({ ok: false, msg: "not found" }, 404);
    } catch (e) {
      return json({ ok: false, msg: "server error: " + String((e && e.message) || e) }, 500);
    }
  },
};
