# Kimi 社区（kimi.ohdep.us.ci）功能改造说明

本次改造针对 `kimi.ohdep.us.ci/community`（作品广场）落地三项能力：

| 需求 | 实现 |
|---|---|
| 已登录 Kimi 后，再加一个"社区账号"，换手机也能同步 Kimi 登录态 | 新增 `kimi-api` Worker：`/kapi/auth/*` 社区账号体系 + 令牌保险库（Kimi refresh_token 用 AES-GCM 加密后存 KV，只有账号本人能取回） |
| 打开某个作者主页时，直接拉该作者的全部作品 | `GET /kapi/author?uid=…`，服务端直接调 Kimi 官方接口，与本地缓存合并后展示，并显示"已拉取 N 条 / 该作者共 M 条" |
| 搜索时直接搜全量作品（拉 kimi api） | `GET /kapi/search?q=…`，服务端调 Kimi 搜索接口，实时返回；前端把结果并入信息流并显示命中数 |

---

## 一、代码位置

```
worker/kimi-api.mjs     后端 Worker（社区账号 + 令牌保险库 + 实时搜索/作者页）
spa/page.html           前端 SPA（已打过补丁的成品）
spa/page.original.html  改造前的原始 SPA，用于对比/重新打补丁
scripts/patch-spa.mjs   前端补丁脚本（幂等，可重放）
scripts/fix-author-live.mjs  作者页状态条修复（也可由 patch 脚本产出）
scripts/fix-search-filter.mjs 实时结果不再被本地文本过滤二次筛掉
scripts/fix-live-loop.mjs  修「搜索时无限刷新资源」
scripts/build-spa.sh    从原始页面一键重新构建成品
scripts/deploy.mjs      部署脚本（api / community 两个目标）
scripts/set-gh-secret.mjs  通过 GitHub API 写仓库 Actions secret（libsodium sealed box）
fetch_community.py      抓取脚本（已加令牌推送），仓库 ohshare/ohkimi main 分支
```

前端源码权威副本已推送到 `ohshare/ohkimi` 仓库（`spa/` 目录）；线上由 `kimi-community` Worker 的内嵌 `PAGE` base64 提供。

---

## 二、Kimi 接口逆向结论（实测，2026-11-29）

基址 `https://www.kimi.com/apiv2`，请求头需带 `x-msh-platform: web`、`x-msh-version: 2.1.0`；CORS 允许 `*`。

**可用接口**

| 接口 | 请求 | 说明 |
|---|---|---|
| `moment.v1.SearchService/SearchMoments` | `{query, sessionId, pageSize, pageToken}` | 搜社区动态。返回 `{moments:[{moment}], nextPageToken}` |
| `moment.v1.UserService/GetUserProfile` | `{userId}` | 作者资料 + `userStat.{momentNum,followerNum,momentLikesNum}` |
| `moment.v1.UserService/GetMe` | `{}` | 当前登录账号（用于校验令牌归属） |
| `moment.v1.FeedService/GetFeed` | `{feedType:1, feedId:"<momentId>"}` | 单条动态详情（`feedType` 1=MOMENT，2=INTEREST_CARD 不支持） |
| `moment.v1.FeedService/ListFeeds` | `{sessionId, pageSize, pageToken}` | 全局信息流（去重后仅 24 条，参考价值有限） |
| `moment.v1.CommentService/ListComments` | `{momentId, pageSize}` | 评论列表 |
| `moment.v1.SearchService/SearchUsers` | `{query, sessionId}` | 按名字搜用户 |

**关键坑**

1. **翻页参数是 `pageToken`，不是 `nextPageToken`/`_nextPageToken`**。实测把 `nextPageToken` 原样回传会返回同一页（overlap 20/20），传 `pageToken` 才会前进。
2. **没有"按作者列出全部作品"的接口**。穷举了 `moment.v1.*Service` 全部 20+ 方法名 + `community/v1/feed/user/author` 等命名空间，均 404。作者作品只能靠"用作者名做 query 搜 → 再按 `author.userId` 精确过滤"得到，覆盖率约 50%（`流筠工作室` 275 条 → 搜到 135 条）。
3. `GetUserProfile` 返回的 `userStat` 与 `userBase` **是平级的**，取资料时要合并，否则粉丝数/作品数全是 0。
4. `pageSize` 最大 100（给 200 只返回 100）。单次搜索上限约 268 条。
5. `auth.kimi.com` 的 `RefreshToken` 会返回**新的** refresh_token（轮换），旧的 RT 仍可用但应更新。
6. 用 `query` 搜作者名时，`name` 中的装饰字符（𝓛𝓲𝓾 等）会显著影响命中，去掉括号/取首词更好。

---

## 三、架构

```
                        ┌──────────────────────────────────┐
GitHub Actions          │  fetch_community.py（每 15 分钟）   │
（每 15 分钟跑）         │  · 用 KIMI_REFRESH_TOKEN 抓社区动态 │
                        │  · 落 community.json（原有行为）      │
                        │  · bridge_push() 把 AT+RT 推给 Worker│
                        └───────────────┬──────────────────┘
                                        │ POST /kapi/bridge
                                        │ 鉴权：AT 必须属于站点自己
                                        │ 的 Kimi 账号（GetMe 校验 uid）
                                        ▼
┌────────────────────┐        ┌──────────────────────────┐
│ kimi-community     │        │ kimi-api（新增 Worker）    │
│ Worker（原有）      │        │  /kapi/auth/*  社区账号    │
│  · 内嵌 SPA(PAGE)  │◀──────▶  /kapi/author  作者主页    │
│  · data.json       │  前端  │  /kapi/search  全站搜索    │
│  · rank.json       │  调用   │  /kapi/bridge  令牌推送    │
└────────────────────┘        └──────────────────────────┘
                                        │
                                        ▼
                              KV：账号 / 加密令牌 / 结果缓存
                              Secrets：SESSION_SECRET / ENC_KEY /
                                       SITE_UID / BRIDGE_SECRET
```

### 为什么令牌要经 Actions 推送

Kimi 的 refresh_token 只存在 GitHub Actions secret 里，Worker 拿不到。方案是让定时任务每 15 分钟把**当前**的 AT + RT 推给 Worker：

- Worker 收到后先调 `GetMe` 确认这个 AT 属于**站点自己的**账号（`SITE_UID`），不是就拒绝 —— 这样即使有人知道 bridge 地址，也无法把站点令牌换成自己的账号。
- Worker 把 RT 用 `ENC_KEY` 做 AES-GCM 加密后存 KV；AT 过期时 Worker 自己用 RT 续期，无需再次推送。
- 推送请求用浏览器 UA，否则 Cloudflare 会按指纹拦截返回 1010。

### 社区账号与登录态同步

```
设备 A                                     设备 B
──────────────────────────────────────────────────────────────
注册/登录社区账号
本机已有 Kimi 令牌
点「把本机 Kimi 登录态存到账号」
  → 服务端 AES-GCM 加密后存 KV                登录社区账号
                                              点「从账号恢复」
                                              → 解密取回 RT → 写入 localStorage
                                              → 自动续期，登录态恢复
```

- 密码：PBKDF2-SHA256 / 10 万次（Workers 上限 10 万）。
- 会话：HMAC 签名的 `HttpOnly` Cookie，30 天。
- 令牌保险库：服务端只存密文；`ENC_KEY` 在 Worker secret 里，KV 明文里拿不到原始 RT。

---

## 四、部署

```bash
export CF_API_TOKEN=... CF_ACCOUNT_ID=57e72783cab1b419a2bfd43259d8ca39 \
       CF_ZONE_ID=4f839c3e32568cbe51603237cb89c115
export KV_ID_KIMI_API=<kimi-api 的 namespace id>
export SESSION_SECRET=... ENC_KEY=... BRIDGE_SECRET=... SITE_UID=cppa3a1p2k122r79q800

node scripts/deploy.mjs api        # 部署 kimi-api + 写 secrets + 加路由
node scripts/deploy.mjs community   # 重新打前端 PAGE 并部署
```

路由：`kimi.ohdep.us.ci/kapi/*` → `kimi-api`（已加）。

---

## 五、限流与缓存

| 接口 | 限流（每 IP） | 缓存 |
|---|---|---|
| `/kapi/search` | 60 次/分钟 | KV 5 分钟 + 进程内缓存 |
| `/kapi/author` | 60 次/分钟 | KV 15 分钟 + 进程内缓存 |
| `/kapi/bridge` | 30 次/分钟 | — |

作者页/搜索页首次实时拉取约 8–17 秒（Kimi 侧多页查询），之后走缓存。

---

## 六、已知限制

1. **作者作品无法做到 100%**：Kimi 没有按作者列作品的接口，只能用作者名搜索后按 `userId` 过滤，实测覆盖率约 50%。页面会同时显示"已拉取 N 条 / 该作者共 M 条"，不隐瞒缺口。
2. **搜索同样是 Kimi 搜索的召回结果**，单次上限约 268 条，不是 Kimi 全站。
3. 令牌保险库意味着**站点持有你的 Kimi 凭据**（已加密）。这是"跨设备同步登录态"功能的必然代价——服务端必须能重新下发令牌。如果不需要该功能，可只用原有的本地保存 / APP 识别码方案。
4. 社区账号体系独立于 `ohdep.us.ci` 主站的账号（主站用的是 D1 + `u:` 前缀），两套账号不互通。

---

## 七、已知问题修复：搜索时无限刷新资源

**现象**：搜索一个本地几乎没命中的词（如「枪战」，本地缓存只有 1 条）时，
信息流会自动不停拉取 Kimi 资源 —— 实测 12 秒拉了 300+ 条（最多到 1321 条），
而且**永不停**，刷新器一直转。

**根因**（三处叠加）：

1. `loadLiveData()` 用的是 `LIVE_QUERIES` 这组**通用关键词**（游戏 / HTML / AI…），
   跟用户输入的搜索词毫无关系 —— 搜索「枪战」时它去拉「游戏」的动态；
2. 这些动态里没有「枪战」，被 `match()` **全部滤掉** → 可见条数不增长
   → 列表很短 → 哨兵元素 `#feed-sentinel` 一直留在视口内 → 反复触发 `onFeedSentinel()`；
3. 但 `mergeFreshMoments()` 仍把它们 push 进 `feedItems` 并 `added++`，
   而停机判据 `liveEmptyPages` 用的是「**抓到**几条」而不是「**可见增长**几条」
   → `liveEmptyPages` 永远归零 → 停不下来。

**修法**：

| | 内容 |
|---|---|
| A | 搜索模式下实时取数改用**用户自己的搜索词**翻页（真正取到匹配内容）；浏览模式保持原有「轮换关键词枚举」行为 |
| B | 停机判据改为看**可见条数是否增长**——抓到但看不见的不算进展 |
| C | 加硬上限：连续 `LIVE_MAX_STALL`(3) 轮无可见增长就彻底停；列表总条数封顶 `MAX_FEED_ITEMS`(2000) |
| D | 换词/清空时回收上一轮并入的服务端结果，避免列表越搜越臃肿 |

**A/B 实测**（同一 harness，mock 掉 Kimi 接口，20 秒窗口）：

| | Kimi 接口调用 | feedItems | 是否停下 |
|---|---|---|---|
| 修复前 | **40 次**（仍在涨） | 1321 | ❌ 一直转 |
| 修复后 | **3 次** | 581 | ✅ 已停 |

修复后真实站点实测：搜索「枪战」→ 实时命中 200 条并正常渲染；清空搜索词后
信息流回到原始的 521 条（服务端结果被正确回收，不残留）。

补丁已提交到 `ohshare/ohkimi`（`scripts/fix-live-loop.mjs`），
`scripts/build-spa.sh` 可从 `spa/page.original.html` 完整复现成品。

---

## 八、已知问题修复：作者详情页的粉丝数与粉丝榜排名不更新

**现象**：作者详情页的粉丝数、粉丝榜排名长期不变；榜单页整体数据也停在几小时前。

**根因（4 处，互相叠加）**

1. **`update.py` 的 ROOT 解析错误** —— 根因中的根因。
   `update.py` 有两份（仓库根 + `scripts/`），但 `ROOT = dirname(dirname(__file__))`
   对仓库根那份会算到**仓库的上一级**，`data.json` / `state.json` / `token.enc`
   全写到仓库外面 → workflow 里 `git add -A` 什么也看不到 → `main.yml` 每次都
   "success" 却实际什么都没更新。改成从脚本目录向上找含 `.git` 或 `data.json` 的目录。

2. **搜索翻页参数用错** —— 请求回传 `_nextPageToken`，Kimi 只认 `pageToken`，
   服务端每次都返回第 1 页 → 作者发现量长期不涨（修完一轮就多出 55 位新作者）。

3. **尾部作者粉丝数被永久冻结** ——
   `todo = (new_a + old_a)[:MAX_REFRESH]`，而 `old_a` 的顺序来自上一轮榜单
   （按粉丝数降序），于是每轮刷新的永远是同一批头部作者，
   **排名 320 名以后的 1059 位作者粉丝数与排名永远不变**。
   改为用 `refreshCursor` 游标轮转，实测一轮覆盖全部 1380 人。

4. **GitHub 自带的 schedule cron 不可靠** —— 声明 `*/10`，实测每 5~10 小时才跑一次。
   改由 `kimi-cron`（CF cron，每 15 分钟，167 次零失败）派发 `main.yml`，
   带 12 分钟冷却与失败退避。

**修法**

| 层 | 改动 |
|---|---|
| `update.py` | ROOT 定位、翻页参数、轮转刷新 |
| `kimi-api` Worker | `/kapi/author` 拆开缓存：作品缓存 15 分钟，**粉丝数与名次每次实时取**；新增实时名次（结合作者实时粉丝数在榜单分布里重算） |
| 前端 | 作者页补「粉丝榜排名」列 + `#N` 徽章；粉丝数无数据显示「—」而非 0；粉丝榜点作者不再要求有本地收录作品 |
| `kimi-cron` | 新增 `triggerRank()`，按 15 分钟节奏派发榜单更新 |

**顺带修好**：1380 位榜单作者里有 **1183 位本地没有收录作品**，以前在粉丝榜点他们
根本打不开（`if(!hit)return`），现在一律能打开。

**验证**

- 榜单更新节奏：每 6~10 小时 → **每 15 分钟**（13:15 / 13:36 / 后续每轮）
- 榜单人数：1380 → **1492**；尾部作者粉丝数每轮有变化（此前恒为 0）
- 作者页：实时粉丝数 + 实时名次（榜 1 显示 `#1 共 1492 位创作者`，
  尾部作者显示 `#1023 共 1492 位创作者`）
- 回归：搜索无限刷新 harness 仍是 `apiCalls:3, liveStopped:true`；真实搜索「枪战」200 条正常

---

## 九、已知问题修复：社区账号注册/登录/改密码

**现象**：注册账号后无法登录；换手机登录提示错误；无法修改密码。

**根因（3 处）**

1. **注册后无法登录 —— 按钮只登录不注册**
   页面只有一个「登录 / 注册」按钮，但它只按 `accState.registering` 决定调哪个接口，
   而 `registering` 默认是 `false`。新用户直接点这个按钮**只会去登录**，
   于是提示「用户名或密码错误」——看起来就是注册不了。
   （实测：直接点 → 「用户名或密码错误」；先点隐藏的切换按钮 → 注册成功。）

   改为「登录」「注册新账号」两个独立按钮，并按后端返回的 `code` 区分提示：
   用户名不存在 → 引导去注册；密码错 → 提示重置；用户名已占用 → 引导去登录。

2. **换手机登录提示错误 —— 会话校验依赖两次 KV 读**
   `currentUser` 原本要读 `ui:<id>`（拿用户名）和 `u:<name>`（拿账号记录）两次。
   KV 是最终一致的，两份记录到达各 PoP 的时间可能不同步，
   任一次读不到就误判成未登录。现在**用户名直接写进会话 cookie**，只需查一次 KV；
   老格式 cookie 仍兼容（无用户名时回退查 `ui:<id>`）。

   顺带修了一个会**永久锁死账号**的 bug：`handleLink` / `handleUnlink`
   读不到记录时会把 `{}` 当作原记录写回，连带 `pw`/`salt`/`id`/`nick` 一起丢掉，
   该账号从此再也登不上。现在只在读到完整记录时才改写，
   并强制校验 `id`/`pw`/`salt` 齐全才写回。

3. **不能修改密码 —— 功能根本没做**
   新增 `POST /api/auth/password`：校验原密码 → 换新 salt/hash → 下发新 cookie。
   原密码不对返回明确提示；改完密码其它设备需重新登录（签名里含 `pw`）。
   前端「我的」页账号面板新增「修改密码」区域。

**验证**

| 场景 | 结果 |
|---|---|
| 新账号直接点「注册新账号」 | 注册成功，已自动登录 |
| 退出后用「登录」按钮 | 登录成功 |
| 密码错误 | 「密码不正确；如果忘了可以重新注册或联系管理员重置」 |
| 用户名不存在 | 「该用户名还没注册过，请点『注册新账号』」 |
| 修改密码：原密码错 | 「原密码不正确」 |
| 修改密码：成功后用新密码登录 | 登录成功 |
| 修改密码：旧密码登录 | 密码不正确（已失效） |
| 手机 A 注册+绑令牌 → 手机 B 全新会话登录 | 登录成功 → 从账号恢复令牌成功 |
| 手机 C 全新会话登录后刷新页面 | 登录态保持 |

回归：搜索无限刷新 harness 仍 `apiCalls:3, liveStopped:true`；真实搜索「枪战」200 条正常；
主页 / 粉丝榜 / 作者页 / 账号面板均正常。

---

## 十、对齐同类社区实现：搜全作品 + HTML 作品托管到 Kimi CDN

参考了另一个同类社区的实现（同样是 Kimi apiv2 接口）。它比我多用了几个接口，
其中两个正对应「搜不全」和「挂 HTML」，此前我判断这两个做不了，是错的。

**1) 作者页作品拉不全 —— 之前用错了取数方式**

之前只能「按作者名去搜索、再按 userId 过滤」：
- 搜索是短语匹配，同名 / 别名 / 改名都会漏
- 命中上限 400 条就停

正确方式是 `FeedService/ListFeeds` + `FEED_CATEGORY_USER_PUBLISH` + `userId`，
直接按作者维度给全量。

| 作者 | 之前（搜索） | 现在（ListFeeds） |
|---|---|---|
| 流筠工作室 | 135 条 | **293 条** |
| 欧涵分享 | 67 条 | **128 条** |
| SGZJ | 83 条 | **87 条** |

`ListFeeds` 不可用时（如站点令牌只允许匿名读）仍退回原来的搜索方式。

**2) HTML 作品原本托管在第三方**

原来把 HTML 代码交给 `html.ohdep.us.ci`，发布时只把网址写进正文 ——
所以那不是真正的 HTML 作品：别人的客户端看不到卡片，也点不开预览。

改成走 Kimi 官方链路：

```
POST https://www.kimi.com/apiv2-files/file/upload   （multipart，和图片同一端点）
     → { file: { id, blob: { signUrl } } }            产物落 kimi-file.moonshot.cn
POST moment.v1.MomentService/CreateMoment
     body.htmlFile = { fileId, cdnUrl }                动态即带可玩的 HTML 卡片
```

已实测：上传 → 发布 → 拉回确认 `chatShareCard.htmlFile` 存在。

**3) 顺带修：AT 缓存 20 分钟 → 10 分钟**

Kimi 的 access_token 实际只有 15 分钟有效（`exp - iat = 900s`），
缓存 20 分钟会把已过期的 AT 当可用，导致 401。

**还发现但本次未做**：参考站还有二维码登录
（`auth.kimi.com/api/account.gateway.v1.AuthService/CreateLoginQRCode` + `GetLoginQRCodeStatus`，
实测可用），以及通知、关注/取关、话题页等接口。我的账号页目前是「粘贴 refresh_token」，
二维码登录能把这一步省掉，属于下一步可做的事。

---

## 十一、修复：作者页作品无标题 + 搜索框搜不到用户

**1) 所有作品都没标题（正文也空）**

上一版把作者作品换成 `ListFeeds` 拉全量后，
`listAuthorWorks()` 返回的是**原始 moment**，而代码直接把它赋给了 `works`，
漏掉了 `pickWorks()`（= 逐条 `normWork()` 归一化）这一步 ——
于是 `title` / `text` 全空，293 条作品一条标题都没有。

修复：统一再过一次 `pickWorks()`。
修复后 293 条里 **285 条有标题**（剩下 8 条是正文本来就为空）。

**2) 搜索框搜不到用户**

- 后端新增 `GET /api/search/users`：用 `SearchUsers` 拉人，
  返回形状是 `{ userInfo: { userBase, userStat } }`，正好能复用 `normAuthor`；
  关键词命中少时按拆词再搜一遍合并。
- 前端搜索栏加「**作品 / 用户**」切换，用户结果渲染成可点的作者卡片，
  点进去直接进作者页。

**3) 顺带修：AT 缓存 20 分钟 → 10 分钟**

Kimi 的 access_token 实际只有 15 分钟有效（`exp - iat = 900s`），
缓存 20 分钟会把已过期的 AT 当可用，导致 401。

---

## 十二、修复：界面观感（"这界面优化成这样？"）

用户发来两张截图问界面怎么优化成这样。两张都是本站：
截图 2 的「#259 / 175 粉丝 / 1288 获赞 / 131 作品」与线上 DOM
`259 欧涵分享（图图） 175 粉丝` 完全一致。

用 playwright 实测作者页（131 张卡）后定位到 4 个真问题：

**1) 一半卡片是 145px 的空白黑砖（最主要）**

`cardHTML()` 无条件渲染 `<div class="cw">`，而 `.cw` 是
`aspect-ratio:16/10`（≈145px 高）的渐变块。**没拿到封面图时，
这个块就退化成一个纯渐变空砖** —— 作者页 131 张卡里 65 张（50%）如此，
整页看过去一半是黑的。

像素取证：用户截图封面区 384000 个像素全是同一个 RGB `[12,13,18]`，
没有任何渐变或图标，是一整块平涂。

参考站的做法是对的：只有真拿到图才渲染图集块
（`const imgHtml = nImg ? ... : ""`），纯文字作品直接用正文摘要当内容。
本地改成：`img = images[0] || cover`，有图才渲染 `.cw`；
没图就把正文前 110 字渲染成 `.ctext` 摘要。
HTML 作品仍保留 `.cw` + 手柄图标占位（它们都带 cover，100% 有图）。

**2) 标题被截断**

`-webkit-line-clamp:2` + 12.5px，长标题只剩「…」。
改成 3 行、13px、line-height 1.5。

**3) 元信息字号过小**

作者名 10.5px、点赞/评论数 10px、简介 10.5px、统计标签 10.5px，
截图上糊成一片。整体提亮一档（11~11.5px）。

**4) 作者页统计行含义不清 + 歪斜**

`#259` 下面写的是「共 1991 位创作者」—— 那是**榜单总人数**，
不是这一项的含义；而且四个块宽度是 28/82/38/42px，挤在中间歪歪扭扭。

改成等宽四栅格（`repeat(4,1fr)`，max-width 420px）：
**粉丝 / 粉丝榜排名 / 获赞 / 作品总数**，
榜单总人数移到统计行下方的独立小字 `.atip`。
顺带把头像 72px→84px、名字 17px→18px。

**5) 顺带修：卡片被拉成等高，卡内留大片空档**

`.grid` 默认 `align-items:stretch`，同一行里最高的卡决定行高，
内容少的卡被拉到同样高；而 `.cmeta{margin-top:auto}` 又把元信息顶到底部，
中间空出一大片（实测行高 176px，内容只有 ~60px → 116px 空档）。
改成 `align-items:start`，每张卡按内容自然高度（实测 100/137/176/221px 各按内容）。

**验证（线上实测）**

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 作者页空白封面块 | 65 / 131 | **0** |
| 无封面卡改摘要卡 | — | 65 |
| 标题字号 / 行数 | 12.5px / 2 行 | **13px / 3 行** |
| 统计标签 | 「共 1991 位创作者」 | **粉丝榜排名**（总人数另起小字） |
| 统计行四块宽度 | 28/82/38/42px（歪斜） | **101/101/101/101px** |
| 卡片高度 | 全部拉成 176px（卡内 116px 空档） | **按内容 100~221px** |
| 整屏近黑像素占比 | 85.1% | **77.8%** |

新增 `scripts/fix-ui-polish.mjs`（12 处改动，幂等），作为
`build-spa.sh` 的第 9 步；已部署到 `kimi-community`
（version `cfa1b66bcbef`）。
