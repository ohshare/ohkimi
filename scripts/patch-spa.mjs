#!/usr/bin/env node
// patch-spa.mjs —— 对 kimi 社区前端（kimi-community worker 内嵌的 PAGE）打补丁：
//   1) 社区账号（注册/登录/退出）+ Kimi 登录态云端同步（换手机可恢复）
//   2) 作者主页改为实时拉取该作者全部作品（走 /kapi/author）
//   3) 搜索框改为走 /kapi/search（搜全量作品，不再只搜本地缓存）
import fs from "node:fs";

const src = process.argv[2];
const out = process.argv[3];
let s = fs.readFileSync(src, "utf8");
const orig = s;

function must(needle, replacement, label) {
  const n = s.split(needle).length - 1;
  if (n !== 1) {
    console.error("✗ 锚点匹配到 " + n + " 次：" + label);
    process.exit(1);
  }
  s = s.replace(needle, replacement);
  console.log("✓ " + label);
}

// ── 1) CSS：账号卡片 ──────────────────────────────────────────────
must(
  `.tokenbox textarea{width:100%;min-height:64px;background:var(--bg);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:9px;font-size:11px;font-family:monospace;resize:vertical;outline:none}`,
  `.tokenbox textarea{width:100%;min-height:64px;background:var(--bg);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:9px;font-size:11px;font-family:monospace;resize:vertical;outline:none}
.accbox input[type=text],.accbox input[type=password]{width:100%;height:38px;background:var(--bg);border:1px solid var(--line);border-radius:9px;color:var(--txt);padding:0 10px;font-size:13px;font-family:inherit;outline:none;margin-bottom:8px}
.accbox input:focus{border-color:var(--a1)}
.accbox .row{display:flex;gap:8px;margin-top:8px}
.accbox button.pri{background:var(--a1);color:#04150d;border:none;font-weight:750}
.accbox .hd{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--sub);line-height:1.6}
.accbox .dot{width:7px;height:7px;border-radius:50%;background:var(--sub);flex:0 0 auto}
.accbox .dot.on{background:#34d399}
.accbox .note{font-size:10.5px;color:var(--sub);margin-top:8px;line-height:1.6}
.accbox .mini{font-size:11px;color:var(--sub);margin-top:6px}
.searchlive{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--sub);margin-top:6px}
/* 搜索栏的「作品 / 用户」切换 */
.searchbar .s-tabs{position:absolute;right:8px;top:50%;transform:translateY(-50%);display:flex;gap:2px;background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:2px}
.searchbar .s-tabs button{border:0;background:transparent;color:var(--sub);font-size:11px;padding:3px 9px;border-radius:6px;cursor:pointer;line-height:1.4}
.searchbar .s-tabs button.on{background:var(--a1);color:#fff}
.searchbar input{padding-right:104px}
/* 搜到的用户列表 */
.searchlive.u-mode{flex-direction:column;align-items:stretch;gap:7px}
.u-list{display:flex;flex-direction:column;gap:6px;margin-top:2px;max-height:320px;overflow:auto}
.u-item{display:flex;align-items:center;gap:9px;padding:7px 9px;border:1px solid var(--line);border-radius:10px;background:var(--panel2);cursor:pointer}
.u-item:hover{border-color:var(--a1)}
.u-item .av{width:30px;height:30px;border-radius:50%;object-fit:cover;flex:0 0 auto;background:var(--line)}
.u-item .av-none{display:inline-block}
.u-info{min-width:0;flex:1}
.u-name{font-size:12.5px;color:var(--txt);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.u-sub{font-size:10.5px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.authorlive{display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--sub);margin-bottom:8px}`,
  "CSS：账号卡片 + 实时状态"
);

// ── 2) 我的页：插入社区账号卡片 ──────────────────────────────────
must(
  `  <div class="mcard tokenbox"><h3>`,
  `  <div class="mcard accbox" id="acc-card"><h3><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></svg> 社区账号（换手机同步登录态）</h3>
    <div class="hd"><span class="dot" id="acc-dot"></span><span id="acc-hint">未登录社区账号</span></div>
    <div id="acc-form" style="display:none;margin-top:12px">
      <input type="text" id="acc-user" placeholder="用户名（3-16 位字母/数字/下划线）" autocomplete="username">
      <input type="password" id="acc-pass" placeholder="密码（至少 6 位）" autocomplete="current-password">
      <div class="row"><button class="pri" id="acc-do">登录 / 注册</button><button id="acc-toggle">注册新账号</button></div>
      <div class="mini" id="acc-msg"></div>
    </div>
    <div id="acc-panel" style="display:none;margin-top:12px">
      <div class="row"><button class="pri" id="acc-sync">把本机 Kimi 登录态存到账号</button><button id="acc-restore">从账号恢复</button></div>
      <div class="mini" id="acc-sync-msg"></div>
      <div class="row"><button id="acc-unbind">解绑账号中的令牌</button><button id="acc-logout">退出登录</button></div>
    </div>
    <div class="note">社区账号只用来同步你自己的 Kimi 登录态（令牌加密存放）。换手机后登录社区账号即可恢复登录状态，不用再抓一次令牌。</div>
  </div>
  <div class="mcard tokenbox"><h3>`,
  "我的页：社区账号卡片"
);

// ── 3) 搜索框：加实时状态行 ──────────────────────────────────────
must(
  `<div class="searchbar"><span class="mag"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="M16 16l4.5 4.5"/></svg></span><input id="q" placeholder="搜作品、作者、关键词…" autocomplete="off"></div>`,
  `<div class="searchbar"><span class="mag"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="M16 16l4.5 4.5"/></svg></span><input id="q" placeholder="搜作品、作者、关键词…" autocomplete="off"></div>
    <div class="searchlive" id="search-live" style="display:none"></div>`,
  "搜索框：实时状态行"
);

// ── 4) JS：社区账号 + 实时搜索 + 实时作者页 ───────────────────────
must(
  `document.getElementById("m-rules").onclick=function(){showInfo("社区公约",`,
  `/* ═══ 社区账号 ═══ */
var API_BASE="https://kimi.ohdep.us.ci/kapi";
var accState={user:null,registering:false,busy:false};
function apiCall(path,opt){
  opt=opt||{};
  return fetch(API_BASE+path,{
    method:opt.method||"GET",
    credentials:"include",
    headers:opt.body?{"Content-Type":"application/json"}:{},
    body:opt.body?JSON.stringify(opt.body):undefined,
    cache:"no-store"
  }).then(function(r){return r.json().catch(function(){return {ok:false,msg:"HTTP "+r.status}})});
}
function accRender(){
  var dot=document.getElementById("acc-dot"),hint=document.getElementById("acc-hint");
  var form=document.getElementById("acc-form"),panel=document.getElementById("acc-panel");
  if(!dot)return;
  if(accState.user){
    dot.classList.add("on");
    hint.textContent="已登录："+(accState.user.nick||accState.user.name)+"（"+accState.user.name+"）· 可跨设备同步 Kimi 登录态";
    form.style.display="none";panel.style.display="";
  }else{
    dot.classList.remove("on");
    hint.textContent="未登录社区账号";
    form.style.display="";panel.style.display="none";
  }
}
function accMsg(t,ok){var el=document.getElementById("acc-msg");if(el){el.innerHTML=esc(t);el.style.color=ok?"#34d399":"#f87171";}}
function accSyncMsg(t,ok){var el=document.getElementById("acc-sync-msg");if(el){el.innerHTML=esc(t);el.style.color=ok?"#34d399":"#f87171";}}
function accRefresh(){
  return apiCall("/auth/me").then(function(j){
    if(j&&j.ok){accState.user=j.user;accState.hasToken=!!j.hasToken;}
    else{accState.user=null;}
    accRender();
    return accState.user;
  }).catch(function(){accState.user=null;accRender();return null;});
}
function accDo(){
  if(accState.busy)return;
  var u=(document.getElementById("acc-user").value||"").trim();
  var p=document.getElementById("acc-pass").value||"";
  if(!u||!p){accMsg("请填写用户名和密码");return;}
  accState.busy=true;
  var path=accState.registering?"/auth/register":"/auth/login";
  apiCall(path,{method:"POST",body:{u:u,p:p}}).then(function(j){
    accState.busy=false;
    if(!j||!j.ok){accMsg((j&&j.msg)||"失败");return;}
    accState.user=j.user;
    document.getElementById("acc-pass").value="";
    accRender();
    accMsg(accState.registering?"注册成功，已自动登录":"登录成功",true);
    accState.registering=false;
    document.getElementById("acc-toggle").textContent="注册新账号";
  }).catch(function(e){accState.busy=false;accMsg(String(e));});
}
function accLogout(){
  apiCall("/auth/logout",{method:"POST"}).catch(function(){}).then(function(){accState.user=null;accRender();accMsg("已退出",true);});
}
/* 把本机 Kimi 令牌加密后存到账号（服务端只存密文） */
function accSync(){
  var t=(ls(LS.token,"")||"").trim();
  if(!t){accSyncMsg("本机还没有 Kimi 令牌，先用 APP 一键登录或手动粘贴",false);return;}
  accSyncMsg("正在上传…");
  apiCall("/auth/link",{method:"POST",body:{rt:t}}).then(function(j){
    if(j&&j.ok){accSyncMsg("已保存到账号，换设备登录社区账号即可恢复登录态",true);}
    else accSyncMsg((j&&j.msg)||"保存失败",false);
  }).catch(function(e){accSyncMsg(String(e),false);});
}
/* 从账号取回 Kimi 令牌，续期并写入本机 */
function accRestore(){
  accSyncMsg("正在从账号恢复…");
  apiCall("/auth/token").then(function(j){
    if(!j||!j.ok||!j.rt){accSyncMsg((j&&j.msg)||"账号里没有令牌",false);return;}
    save(LS.token,j.rt);save(LS.at,"");save(LS.atExp,0);AT="";
    accSyncMsg("已恢复本机 Kimi 登录态",true);
    renderTokenState();getMyProfile(false);
  }).catch(function(e){accSyncMsg(String(e),false);});
}
function accUnbind(){
  apiCall("/auth/unlink",{method:"POST"}).then(function(j){
    if(j&&j.ok){accSyncMsg("已解绑账号中的令牌",true);}else accSyncMsg((j&&j.msg)||"解绑失败",false);
  }).catch(function(e){accSyncMsg(String(e),false);});
}
document.getElementById("acc-do").onclick=accDo;
document.getElementById("acc-toggle").onclick=function(){
  accState.registering=!accState.registering;
  this.textContent=accState.registering?"已有账号，去登录":"注册新账号";
  accMsg(accState.registering?"填新账号，将自动注册并登录":"用已有账号登录");
};
document.getElementById("acc-logout").onclick=accLogout;
document.getElementById("acc-sync").onclick=accSync;
document.getElementById("acc-restore").onclick=accRestore;
document.getElementById("acc-unbind").onclick=accUnbind;
accRefresh();

/* ═══ 实时搜索（走服务端，搜的是 Kimi 全量作品） ═══ */
var searchState={q:"",items:[],busy:false,timer:null,reqId:0,merged:[]};
function searchLiveRender(){
  var el=document.getElementById("search-live");
  if(!el)return;
  var q=searchState.q.trim();
  if(!q){el.style.display="none";el.innerHTML="";return;}
  el.style.display="flex";
  if(searchState.busy){el.innerHTML=ICON.clock+" 正在搜索「"+esc(q)+"」…";return;}
  if(!searchState.items.length){el.innerHTML=ICON.info+" 没有搜到「"+esc(q)+"」";return;}
  el.innerHTML=ICON.check+" 实时搜索到 "+searchState.items.length+" 条「"+esc(q)+"」";
}
function searchLiveRun(q){
  var rid=++searchState.reqId;
  searchState.busy=true;searchLiveRender();
  apiCall("/search?q="+encodeURIComponent(q)).then(function(j){
    if(rid!==searchState.reqId)return;
    searchState.busy=false;
    if(j&&j.ok){
      searchState.items=j.works||[];
      /* 合并进本地数据集，让筛选/渲染逻辑照常工作 */
      if(DATA){(j.works||[]).forEach(function(w){
        var exist=DATA.works.filter(function(x){return x.id===w.id})[0];
        if(exist){if(w.html_url&&!exist.html_url)exist.html_url=w.html_url;if(w.cover&&!exist.cover)exist.cover=w.cover;if(w.images&&w.images.length&&!exist.images.length)exist.images=w.images;if(w.likes>exist.likes)exist.likes=w.likes;if(w.comment_num>exist.comment_num)exist.comment_num=w.comment_num;exist.author=w.author||exist.author;}
        else DATA.works.push(w);
      });}
    }else{
      searchState.items=[];
    }
    searchLiveRender();
    renderFeed(true);renderRank();
  }).catch(function(e){
    if(rid!==searchState.reqId)return;
    searchState.busy=false;searchState.items=[];searchLiveRender();
  });
}
function searchLiveQueue(q){
  searchState.q=q;
  if(searchState.timer)clearTimeout(searchState.timer);
  if(!q.trim()){searchState.items=[];searchLiveRender();return;}
  searchState.busy=true;searchLiveRender();
  searchState.timer=setTimeout(function(){searchLiveRun(q)},450);
}

/* ═══ 实时作者页 ═══ */
function openAuthorLive(uid,name){
  var box=document.getElementById("sin");
  if(!box)return;
  var TIPID="author-live-tip";
  function setTip(html){
    var el=document.getElementById(TIPID);
    if(el)el.innerHTML=html;
  }
  setTip(ICON.clock+" 正在从 Kimi 拉取该作者的全部作品…");
  apiCall("/author?uid="+encodeURIComponent(uid)).then(function(j){
    if(!j||!j.ok){
      var n=((DATA&&DATA.works)||[]).filter(function(w){return w.author&&w.author.id===uid}).length;
      setTip(ICON.alert+" 实时拉取失败，显示已收录的 "+n+" 条");
      return;
    }
    var works=j.works||[];
    var a=j.author||{};
    var merged={};
    /* 实时结果 + 本地缓存里该作者的作品，合并去重 */
    (DATA&&DATA.works||[]).forEach(function(w){if(w.author&&w.author.id===uid)merged[w.id]=w;});
    works.forEach(function(w){merged[w.id]=w;});
    var rows=Object.keys(merged).map(function(k){return merged[k];});
    rows.sort(function(x,y){return String(y.create_time||"").localeCompare(String(x.create_time||""));});
    var ttl=document.getElementById("stitle");
    if(ttl&&a.name)ttl.textContent=a.name;
    var tipTxt=ICON.check+" 已从 Kimi 实时拉取 "+works.length+" 条"+
      (j.total>works.length?"（该作者共 "+j.total+" 条）":"")+"· 合并后 "+rows.length+" 条";
    var h='<div class="authorlive" id="'+TIPID+'">'+tipTxt+'</div>';
    h+='<div class="ahero"><img class="av" src="'+esc(a.avatar||"")+'" onerror="this.style.visibility=\'hidden\'"><div><div class="nm">'+esc(a.name||name||"作者")+'</div><div class="bio">'+esc(a.bio||"这位作者很神秘")+'</div></div></div>';
    h+='<div class="astat"><div><b>'+fmtN(a.followers||0)+'</b><span>粉丝</span></div><div><b>'+fmtN(a.likes||0)+'</b><span>获赞</span></div><div><b>'+(j.total||rows.length)+'</b><span>作品总数</span></div></div>';
    h+='<div class="sec">TA 的作品 <span class="n">'+rows.length+'</span></div><div class="grid">';
    rows.forEach(function(w,i){h+=cardHTML(w,i,false)});
    h+='</div>';
    box.innerHTML=h;
    bindCards(document.getElementById("sin"),rows);
  }).catch(function(e){
    setTip(ICON.alert+" 实时拉取失败："+esc(String(e)));
  });
}

document.getElementById("m-rules").onclick=function(){showInfo("社区公约",`,
  "JS：社区账号 + 实时搜索 + 实时作者页"
);

// ── 5) 搜索输入：改为实时搜索 ────────────────────────────────────
must(
  `var qi=document.getElementById("q");qi.addEventListener("input",function(){state.q=qi.value;renderFeed(true)});`,
  `var qi=document.getElementById("q");qi.addEventListener("input",function(){state.q=qi.value;renderFeed(true);searchLiveQueue(qi.value)});`,
  "搜索输入：接实时搜索"
);

// ── 5b) 搜索栏的「作品 / 用户」切换 ───────────────────────────────
must(
  `document.getElementById("rank-q").addEventListener("input",function(){if(RANK_DATA)renderRankBoard()});`,
  `document.getElementById("rank-q").addEventListener("input",function(){if(RANK_DATA)renderRankBoard()});
  /* 搜索栏：作品 / 用户 切换 */
  document.getElementById("st-work").onclick=function(){searchTypeSet("work");};
  document.getElementById("st-user").onclick=function(){searchTypeSet("user");};
  function searchTypeSet(t){
    if(searchState.type===t)return;
    searchState.type=t;
    document.getElementById("st-work").classList.toggle("on",t==="work");
    document.getElementById("st-user").classList.toggle("on",t==="user");
    searchState.items=[];searchState.users=[];
    searchLiveQueue(searchState.q);
  }`,
  "搜索栏：加「作品 / 用户」切换"
);

// ── 6) 作者页：改为实时拉取 ──────────────────────────────────────
// 用函数边界定位，避免手抄长片段时因转义差异匹配不上
function replaceFunction(srcText, funcName, newText, label) {
  const start = srcText.indexOf("function " + funcName + "(");
  if (start < 0) {
    console.error("✗ 找不到函数：" + funcName);
    process.exit(1);
  }
  let i = srcText.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (; i < srcText.length; i++) {
    const ch = srcText[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) {
    console.error("✗ 函数边界解析失败：" + funcName);
    process.exit(1);
  }
  const removed = srcText.slice(start, end);
  s = srcText.slice(0, start) + newText + srcText.slice(end);
  console.log("✓ " + label + "（替换 " + removed.length + " 字节）");
}

replaceFunction(
  s,
  "openAuthor",
  `function openAuthor(uid){
  if(!uid)return;
  var cached=DATA.works.filter(function(w){return w.author&&w.author.id===uid});
  var a=cached.length?cached[0].author:{id:uid,name:"作者",avatar:"",bio:""};
  document.getElementById("stitle").textContent=a.name;
  /* 先渲染本地缓存，再异步换成实时全量 */
  var h='<div class="ahero"><img class="av" src="'+esc(a.avatar)+'" onerror="this.style.visibility=\\'hidden\\'"><div class="nm">'+esc(a.name)+(a.rank?'<span class="badge"># '+a.rank+'</span>':'')+'</div><div class="bio">'+esc(a.bio||"这位作者很神秘")+'</div></div>';
  h+='<div class="astat"><div><b>'+(a.rank?fmtN(a.followers):"—")+'</b><span>粉丝</span></div><div><b>'+(a.rank?'#'+a.rank:'—')+'</b><span>粉丝榜排名</span></div><div><b>'+cached.length+'</b><span>收录作品</span></div></div>';
  h+='<div class="sec">TA 的作品 <span class="n">'+cached.length+'</span></div><div class="grid">';
  cached.forEach(function(w,i){h+=cardHTML(w,i,false)});
  h+='</div>';
  document.getElementById("sin").innerHTML=h;
  bindCards(document.getElementById("sin"),cached);
  sheet.classList.add("open");
  openAuthorLive(uid,a.name);
}`,
  "openAuthor：接实时拉取"
);

// ── 7) 切到我的页时刷新账号状态 ──────────────────────────────────
must(
  `  if(p==="mine")renderMine();`,
  `  if(p==="mine"){renderMine();accRefresh();}`,
  "switchPage：刷新账号状态"
);

// ── 8) 关于文案：说明数据来源 ────────────────────────────────────
must(
  `数据每 15 分钟自动更新一次。<br>内容版权归原作者所有。`,
  `数据每 15 分钟自动更新一次，搜索与作者主页可实时拉取。<br>内容版权归原作者所有。`,
  "关于文案"
);

fs.writeFileSync(out, s);
console.log(`\n✓ 已写出 ${out}（${orig.length} → ${s.length} 字节）`);
