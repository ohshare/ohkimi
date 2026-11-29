# kimi.ohdep.us.ci 社区前端源码

线上 `kimi.ohdep.us.ci/community` 的页面源码原本只以 base64 形式内嵌在
`kimi-community` Worker 里（`const PAGE = "..."`），没有版本管理。
这里保存一份可读、可 diff、可重新构建的源码。

| 文件 | 说明 |
|---|---|
| `page.original.html` | 改造前的原始页面（从线上 Worker 里解出来的） |
| `page.html` | 改造后的成品（线上正在跑的就是这一份） |
| `../scripts/build-spa.sh` | 从原始页面重新生成成品：`build-spa.sh page.original.html page.html` |
| `../scripts/patch-spa.mjs` | 补丁 1：社区账号卡片、实时搜索、实时作者页 |
| `../scripts/fix-author-live.mjs` | 补丁 2：作者页状态条（innerHTML 覆盖后状态条会消失） |
| `../scripts/fix-search-filter.mjs` | 补丁 3：实时结果不再被本地文本过滤二次筛掉 |
| `../worker/kimi-api.mjs` | 后端 Worker：社区账号 + 令牌保险库 + 实时搜索/作者页 |

## 重新部署

```bash
export CF_API_TOKEN=... CF_ACCOUNT_ID=... CF_ZONE_ID=...
node scripts/deploy.mjs community   # 重新打包 PAGE 并推送到 kimi-community
```

## 注意事项

- `kimi-community` Worker 里除了 `PAGE`，还有 `FALLBACK` / `APK` / `HELP` 三个
  base64 常量。部署脚本只替换 `PAGE`，其余原样保留。
- 线上有 CDN 缓存（`max-age=120`），改完可能要等 1~2 分钟才生效。
