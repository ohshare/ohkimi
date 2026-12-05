#!/usr/bin/env bash
# build-spa.sh —— 从原始 SPA 重新生成前端成品（幂等，可重复执行）
#
#   ./build-spa.sh <原始 page.html> <输出 page.html>
#
# 五步：
#   1) patch-spa.mjs        基础改造：账号卡片、实时搜索、实时作者页
#   2) fix-author-live.mjs  作者页状态条修复（innerHTML 覆盖导致状态条消失）
#   3) fix-search-filter.mjs 实时结果不再被本地文本过滤二次筛掉
#   4) fix-live-loop.mjs     修「搜索时无限刷新资源」
#   5) fix-author-rank.mjs   修「作者页粉丝数和粉丝榜排名更新不过来」
#   6) fix-account.mjs       修「注册后无法登录 / 换手机登录报错 / 不能改密码」
#   7) fix-kimi-native.mjs   HTML 作品改为托管到 Kimi 自己的 CDN
#   8) fix-search-users.mjs  搜索框支持搜用户
#   9) fix-ui-polish.mjs     界面观感优化（无封面卡片不再留空白块、字号、作者页统计行）
set -euo pipefail

SRC="${1:?用法: build-spa.sh <原始.html> <输出.html>}"
OUT="${2:?用法: build-spa.sh <原始.html> <输出.html>}"
HERE="$(cd "$(dirname "$0")" && pwd)"

node "$HERE/patch-spa.mjs" "$SRC" "$OUT"
node "$HERE/fix-author-live.mjs" "$OUT"
node "$HERE/fix-search-filter.mjs" "$OUT"
node "$HERE/fix-live-loop.mjs" "$OUT"
node "$HERE/fix-author-rank.mjs" "$OUT"
node "$HERE/fix-account.mjs" "$OUT"
node "$HERE/fix-kimi-native.mjs" "$OUT"
node "$HERE/fix-search-users.mjs" "$OUT"
node "$HERE/fix-ui-polish.mjs" "$OUT"

# 语法自检
node -e '
const fs=require("fs");
const s=fs.readFileSync(process.argv[1],"utf8");
const m=[...s.matchAll(/<script>([\s\S]*?)<\/script>/g)];
if(!m.length){console.error("✗ 未找到 script 块");process.exit(1);}
fs.writeFileSync("/tmp/_spa_check.js",m[0][1]);
' "$OUT"
node --check /tmp/_spa_check.js
echo "✓ 前端构建完成并通过语法检查：$OUT"
