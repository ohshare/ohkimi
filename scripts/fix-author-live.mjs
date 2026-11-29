#!/usr/bin/env node
// fix-author-live.mjs —— 修正 openAuthorLive：状态条被 innerHTML 覆盖后消失、标题未更新
import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");

const start = s.indexOf("/* ═══ 实时作者页 ═══ */");
const end = s.indexOf("document.getElementById(\"m-rules\").onclick", start);
if (start < 0 || end < 0) {
  console.error("✗ 未定位到 openAuthorLive 区块");
  process.exit(1);
}

const NEW = `/* ═══ 实时作者页 ═══ */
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
    h+='<div class="ahero"><img class="av" src="'+esc(a.avatar||"")+'" onerror="this.style.visibility=\\'hidden\\'"><div><div class="nm">'+esc(a.name||name||"作者")+'</div><div class="bio">'+esc(a.bio||"这位作者很神秘")+'</div></div></div>';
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

`;

s = s.slice(0, start) + NEW + s.slice(end);
fs.writeFileSync(f, s);
console.log("✓ 已重写 openAuthorLive");
