#!/usr/bin/env node
// fix-search-users.mjs —— 搜索框支持搜用户
//
// 之前搜索框只能搜作品（SearchMoments），搜不到人。
// 现在加一个「作品 / 用户」切换：
//   - 作品：沿用原来的实时搜索
//   - 用户：调 /api/search/users（后端用 SearchUsers + 拆词合并），
//           结果显示成可点击的作者卡片，点进去就是作者页。
import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");
let n = 0;

function rep(from, to, label) {
  if (!s.includes(from)) {
    console.error("✗ 未找到片段：" + label);
    process.exit(1);
  }
  s = s.replace(from, to);
  n++;
  console.log("✓ " + label);
}

// ── 1) 搜索栏：加「作品 / 用户」切换 ───────────────────────────────
rep(
  `  <div class="searchbar"><span class="mag"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="M16 16l4.5 4.5"/></svg></span><input id="q" placeholder="搜作品、作者、关键词…" autocomplete="off"></div>`,
  `  <div class="searchbar"><span class="mag"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="M16 16l4.5 4.5"/></svg></span><input id="q" placeholder="搜作品、作者、关键词…" autocomplete="off">
    <span class="s-tabs"><button class="on" id="st-work">作品</button><button id="st-user">用户</button></span></div>`,
  "搜索栏：加「作品 / 用户」切换"
);

// ── 2) 搜索状态：加 type / users ────────────────────────────────
rep(
  `var searchState={q:"",items:[],busy:false,timer:null,reqId:0,merged:[]};`,
  `var searchState={q:"",items:[],busy:false,timer:null,reqId:0,merged:[],type:"work",users:[],uReqId:0};`,
  "searchState：加 type / users / uReqId"
);

// ── 3) 渲染：作品模式保持原样；用户模式渲染作者列表 ───────────────
rep(
  `function searchLiveRender(){
  var el=document.getElementById("search-live");
  if(!el)return;
  var q=searchState.q.trim();
  if(!q){el.style.display="none";el.innerHTML="";return;}
  el.style.display="flex";
  if(searchState.busy){el.innerHTML=ICON.clock+" 正在搜索「"+esc(q)+"」…";return;}
  if(!searchState.items.length){el.innerHTML=ICON.info+" 没有搜到「"+esc(q)+"」";return;}
  el.innerHTML=ICON.check+" 实时搜索到 "+searchState.items.length+" 条「"+esc(q)+"」";
}`,
  `function searchLiveRender(){
  var el=document.getElementById("search-live");
  if(!el)return;
  var q=searchState.q.trim();
  if(!q){el.style.display="none";el.innerHTML="";return;}
  el.style.display="flex";
  /* 用户搜索：结果直接列出来，点名字进作者页 */
  if(searchState.type==="user"){
    if(searchState.uBusy){el.innerHTML=ICON.clock+" 正在搜用户「"+esc(q)+"」…";return;}
    if(!searchState.users.length){el.innerHTML=ICON.info+" 没有搜到用户「"+esc(q)+"」";return;}
    var h=ICON.check+" 搜到 "+searchState.users.length+" 位用户「"+esc(q)+"」";
    el.innerHTML=h+'<div class="u-list">';
    searchState.users.slice(0,40).forEach(function(u){
      var av=u.avatar?'<img class="av" src="'+esc(u.avatar)+'" loading="lazy" onerror="this.style.visibility=\\'hidden\\'">':'<span class="av av-none"></span>';
      el.innerHTML+=('<div class="u-item" data-uid="'+esc(u.id)+'">'+av+'<div class="u-info"><div class="u-name">'+esc(u.nick||u.name)+'</div>'+
        '<div class="u-sub">'+esc(u.name)+' · '+fmtN(u.followers)+' 粉丝</div></div></div>');
    });
    el.innerHTML+='</div>';
    el.querySelectorAll(".u-item").forEach(function(n){
      n.onclick=function(){ openAuthor(n.dataset.uid, ""); };
    });
    return;
  }
  if(searchState.busy){el.innerHTML=ICON.clock+" 正在搜索「"+esc(q)+"」…";return;}
  if(!searchState.items.length){el.innerHTML=ICON.info+" 没有搜到「"+esc(q)+"」";return;}
  el.innerHTML=ICON.check+" 实时搜索到 "+searchState.items.length+" 条「"+esc(q)+"」";
}`,
  "searchLiveRender：用户模式渲染作者列表"
);

// ── 4) 搜用户的请求 ────────────────────────────────────────────
rep(
  `function searchLiveQueue(q){`,
  `/* 搜用户：走 /api/search/users */
function searchUsersRun(q){
  var rid=++searchState.uReqId;
  searchState.uBusy=true;searchLiveRender();
  apiCall("/search/users?q="+encodeURIComponent(q)).then(function(j){
    if(rid!==searchState.uReqId)return;
    searchState.uBusy=false;
    searchState.users=(j&&j.ok)?(j.users||[]):[];
    searchLiveRender();
  }).catch(function(e){
    if(rid!==searchState.uReqId)return;
    searchState.uBusy=false;searchState.users=[];searchLiveRender();
  });
}
function searchLiveQueue(q){`,
  "新增 searchUsersRun"
);

// ── 5) 切到用户模式时触发搜索 ───────────────────────────────────
rep(
  `  searchState.q=q;
  if(searchState.timer)clearTimeout(searchState.timer);
  if(!q.trim()){searchState.items=[];searchLiveRender();renderFeed(true);return;}
  searchState.busy=true;searchLiveRender();
  searchState.timer=setTimeout(function(){searchLiveRun(q)},450);
}`,
  `  searchState.q=q;
  if(searchState.timer)clearTimeout(searchState.timer);
  if(!q.trim()){searchState.items=[];searchState.users=[];searchLiveRender();renderFeed(true);return;}
  if(searchState.type==="user"){
    searchState.items=[];searchState.busy=false;
    searchState.timer=setTimeout(function(){searchUsersRun(q)},450);
    searchLiveRender();
    return;
  }
  searchState.users=[];
  searchState.busy=true;searchLiveRender();
  searchState.timer=setTimeout(function(){searchLiveRun(q)},450);
}`,
  "searchLiveQueue：按模式分派"
);

fs.writeFileSync(f, s);
console.log(`\n✓ 搜索支持用户（${n} 处）`);
