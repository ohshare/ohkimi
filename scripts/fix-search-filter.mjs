#!/usr/bin/env node
// fix-search-filter.mjs —— 实时搜索结果不应再被本地文本过滤二次筛掉
//
// 问题：服务端 /kapi/search 返回的是 Kimi 命中的作品（可能标题里没有关键词原文，
//      例如按作者名/话题命中）。前端把结果并进 DATA.works 后，match() 又按
//      title+author+bio+text 做一次本地子串匹配，把这些结果又滤掉了。
// 方案：给实时命中的作品打标记 _live，match() 对标记过的作品跳过本地文本过滤。
import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");
let changed = 0;

function rep(from, to, label) {
  const n = s.split(from).length - 1;
  if (n !== 1) {
    console.error("✗ 锚点匹配 " + n + " 次：" + label);
    process.exit(1);
  }
  s = s.replace(from, to);
  changed++;
  console.log("✓ " + label);
}

// 1) match()：带 _live 标记的作品跳过本地文本匹配（仍受"可试玩/图文/有评论"筛选）
rep(
  `  var q=state.q.trim().toLowerCase();
  if(q&&(w.title+" "+w.author.name+" "+(w.author.bio||"")+" "+(w.text||"")).toLowerCase().indexOf(q)<0)return false;
  return true;`,
  `  var q=state.q.trim().toLowerCase();
  /* 实时搜索命中的作品已由服务端筛选过，不再做本地子串匹配 */
  if(q&&!w._live&&(w.title+" "+w.author.name+" "+(w.author.bio||"")+" "+(w.text||"")).toLowerCase().indexOf(q)<0)return false;
  return true;`,
  "match()：实时结果跳过本地文本过滤"
);

// 2) 合并实时结果时打上 _live 标记
rep(
  `        else DATA.works.push(w);`,
  `        else {w._live=1;DATA.works.push(w);}`,
  "合并实时结果：打 _live 标记"
);

// 3) 清除搜索词时也要清掉旧标记，避免上一轮的实时结果残留
rep(
  `  if(!q.trim()){searchState.items=[];searchLiveRender();return;}`,
  `  if(!q.trim()){searchState.items=[];searchLiveRender();clearLiveMark();return;}`,
  "清空搜索词：调用 clearLiveMark"
);

// 4) 新增 clearLiveMark 函数
rep(
  `/* ═══ 实时作者页 ═══ */`,
  `function clearLiveMark(){
  if(!DATA||!DATA.works)return;
  DATA.works.forEach(function(w){if(w._live)delete w._live;});
}
/* ═══ 实时作者页 ═══ */`,
  "新增 clearLiveMark()"
);

// 5) 换关键词时先清掉上一轮的实时结果，避免旧结果混进来
rep(
  `function searchLiveRun(q){
  var rid=++searchState.reqId;
  searchState.busy=true;searchLiveRender();
  apiCall("/search?q="+encodeURIComponent(q)).then(function(j){`,
  `function searchLiveRun(q){
  var rid=++searchState.reqId;
  searchState.busy=true;searchLiveRender();
  clearLiveMark();   /* 换关键词时清掉上一轮的实时结果，避免旧结果混进来 */
  apiCall("/search?q="+encodeURIComponent(q)).then(function(j){`,
  "searchLiveRun：先清旧实时结果"
);

fs.writeFileSync(f, s);
console.log(`\n✓ 共修改 ${changed} 处`);
