#!/usr/bin/env node
// fix-author-rank.mjs —— 修「作者详情页的粉丝数和粉丝榜排名更新不过来」
//
// 背景（数据链路）：
//   粉丝榜排名来自 data.json（粉丝榜榜单），由 update.py 生成；
//   社区作品数据 community.json 里的 author.rank / author.followers 也来自这份榜单。
//   榜单本身陈旧 + 尾部作者被永久冻结 → 作者页显示的排名/粉丝数长期不变。
//
// 本脚本做两件事：
//   1) 作者页实时渲染时展示「粉丝榜排名」列 + 名字旁的 #N 徽章，
//      排名来自 /kapi/author 返回的实时名次（结合作者实时粉丝数重算）。
//   2) 粉丝榜列表点作者时，不再要求该作者必须有本地收录作品
//      （否则 1380 位榜单作者里绝大多数点不动，作者页根本打不开）。
import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");
let n = 0;

function rep(from, to, label) {
  if (!s.includes(from)) {
    console.error("✗ 未找到片段：" + label);
    process.exit(1);
  }
  if (s.includes(to) && to.length && s.split(to).length - 1 > 1) {
    console.log("· 已应用过，跳过：" + label);
    return;
  }
  s = s.replace(from, to);
  n++;
  console.log("✓ " + label);
}

// ── 1) 实时作者页：补「粉丝榜排名」列 + #N 徽章 ──────────────────
rep(
  `    var tipTxt=ICON.check+" 已从 Kimi 实时拉取 "+works.length+" 条"+
      (j.total>works.length?"（该作者共 "+j.total+" 条）":"")+"· 合并后 "+rows.length+" 条";
    var h='<div class="authorlive" id="'+TIPID+'">'+tipTxt+'</div>';
    h+='<div class="ahero"><img class="av" src="'+esc(a.avatar||"")+'" onerror="this.style.visibility=\\'hidden\\'"><div><div class="nm">'+esc(a.name||name||"作者")+'</div><div class="bio">'+esc(a.bio||"这位作者很神秘")+'</div></div></div>';
    h+='<div class="astat"><div><b>'+fmtN(a.followers||0)+'</b><span>粉丝</span></div><div><b>'+fmtN(a.likes||0)+'</b><span>获赞</span></div><div><b>'+(j.total||rows.length)+'</b><span>作品总数</span></div></div>';`,
  `    var tipTxt=ICON.check+" 已从 Kimi 实时拉取 "+works.length+" 条"+
      (j.total>works.length?"（该作者共 "+j.total+" 条）":"")+"· 合并后 "+rows.length+" 条";
    var h='<div class="authorlive" id="'+TIPID+'">'+tipTxt+'</div>';
    /* 实时名次：后端用「作者实时粉丝数」在榜单分布里重算，比榜单快照准 */
    var rk=j.rank||0;
    var rankTxt=rk?("#"+rk):"—";
    var rankSub=rk?(j.rankTotal?"共 "+(j.rankTotal||0)+" 位创作者":"粉丝榜排名"):"未上榜";
    var badge=rk?('<span class="badge"># '+rk+'</span>'):"";
    h+='<div class="ahero"><img class="av" src="'+esc(a.avatar||"")+'" onerror="this.style.visibility=\\'hidden\\'"><div><div class="nm">'+esc(a.name||name||"作者")+badge+'</div><div class="bio">'+esc(a.bio||"这位作者很神秘")+'</div></div></div>';
    h+='<div class="astat"><div><b>'+fmtN(a.followers||0)+'</b><span>粉丝</span></div><div><b>'+rankTxt+'</b><span>'+rankSub+'</span></div><div><b>'+fmtN(a.likes||0)+'</b><span>获赞</span></div><div><b>'+(j.total||rows.length)+'</b><span>作品总数</span></div></div>';`,
  "作者页实时渲染：补「粉丝榜排名」列 + #N 徽章"
);

// ── 2) 缓存态作者页：粉丝数没有数据时显示「—」而不是 0 ─────────────
rep(
  `  h+='<div class="astat"><div><b>'+(a.rank?fmtN(a.followers):"—")+'</b><span>粉丝</span></div><div><b>'+(a.rank?'#'+a.rank:'—')+'</b><span>粉丝榜排名</span></div><div><b>'+cached.length+'</b><span>收录作品</span></div></div>';`,
  `  h+='<div class="astat"><div><b>'+(a.followers?fmtN(a.followers):"—")+'</b><span>粉丝</span></div><div><b>'+(a.rank?'#'+a.rank:'—')+'</b><span>粉丝榜排名</span></div><div><b>'+cached.length+'</b><span>收录作品</span></div></div>';`,
  "缓存态作者页：粉丝数无数据时显示「—」而非 0"
);

// ── 3) 粉丝榜点作者：不再要求本地有收录作品 ───────────────────────
rep(
  `  box.querySelectorAll(".rank-row").forEach(function(el){el.onclick=function(){
    var uid=el.dataset.uid;if(!uid||!DATA)return;
    var hit=DATA.works.filter(function(x){return x.author&&x.author.id===uid})[0];
    if(!hit)return;
    switchPage("home");openAuthor(uid);
  }});`,
  `  box.querySelectorAll(".rank-row").forEach(function(el){el.onclick=function(){
    var uid=el.dataset.uid;if(!uid)return;
    /* 榜单有 1380 位作者，但本地只收录了其中一部分；
       以前没有本地作品就直接 return，作者页根本打不开。
       现在一律打开：作者页先显示占位，再由实时接口补齐。 */
    var row=RANK_DATA&&RANK_DATA.bloggers||[];
    var b=row.filter(function(x){return x.userId===uid})[0]||{};
    switchPage("home");openAuthor(uid,b.name||"");
  }});`,
  "粉丝榜点击作者：不再因缺少本地收录作品而失效"
);

// ── 4) openAuthor：接受名字提示 + 从粉丝榜补齐作者资料 ─────────────
rep(
  `function openAuthor(uid){
  if(!uid)return;
  var cached=DATA.works.filter(function(w){return w.author&&w.author.id===uid});
  var a=cached.length?cached[0].author:{id:uid,name:"作者",avatar:"",bio:""};
  document.getElementById("stitle").textContent=a.name;`,
  `function openAuthor(uid,nameHint){
  if(!uid)return;
  var cached=DATA.works.filter(function(w){return w.author&&w.author.id===uid});
  var a=cached.length?cached[0].author:{id:uid,name:"作者",avatar:"",bio:""};
  /* 本地没收录过这位作者时，用粉丝榜里的资料占位，避免整页都是「作者 / —」 */
  if(!cached.length){
    var row=(RANK_DATA&&RANK_DATA.bloggers||[]).filter(function(x){return x.userId===uid})[0];
    if(row)a={id:uid,name:row.name||nameHint||"作者",avatar:row.avatar||"",bio:row.bio||"",rank:row.rank||0,followers:row.followers||0};
    else if(nameHint)a.name=nameHint;
  }
  document.getElementById("stitle").textContent=a.name;`,
  "openAuthor：从粉丝榜补齐未收录作者的资料"
);

fs.writeFileSync(f, s);
console.log(`\n✓ 作者页排名修复完成（${n} 处）`);
