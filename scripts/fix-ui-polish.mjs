#!/usr/bin/env node
// fix-ui-polish.mjs —— 修「界面优化成这样？」暴露出来的观感问题
//
// 实测（作者页 欧涵分享，131 张卡）：
//   1) 65/131（50%）的作品没有封面图，但每张卡仍固定渲染一个
//      aspect-ratio:16/10（145px 高）的渐变空块 → 整页一半是空白黑砖。
//      参考站的做法是：只有真拿到图才渲染图集块（if(nImg)），
//      纯文字作品直接用正文摘要当卡片内容。
//   2) 标题 -webkit-line-clamp:2 + 12.5px → 长标题被截成「…」。
//   3) 卡片元信息（作者名/点赞数）10~10.5px，作者页统计标签 10.5px，
//      截图上几乎糊成一片。
//   4) 作者页统计行「#259 / 共 1991 位创作者」——「共 1991 位创作者」
//      是榜单规模，不是这条统计的含义，读起来莫名其妙；
//      而且四个块的宽度是 28/82/38/42px，挤在中间歪歪扭扭。
//
// 本脚本做四件事：
//   A) 无图作品不再渲染空封面块，改为「摘要卡片」（显示正文前几行）
//   B) 标题放开到 3 行、字号 12.5→13px
//   C) 元信息字号整体提亮一档
//   D) 作者页统计行改成等宽四栅格 + 含义清晰的标签
import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");
let n = 0;

// rep(from, to, label, marker)：marker 是「已应用」的判定串。
// 有些替换的 to 仍然包含 from（如追加一行 CSS / 追加一行 JS），
// 光靠 from 判断会重复应用，所以先看 marker/to 在不在。
function rep(from, to, label, marker) {
  const done = marker || to;
  if (s.includes(done)) {
    console.log("· 已应用过，跳过：" + label);
    return;
  }
  if (!s.includes(from)) {
    console.error("✗ 未找到片段：" + label);
    process.exit(1);
  }
  s = s.replace(from, to);
  n++;
  console.log("✓ " + label);
}

// ══ A) 无图作品改摘要卡片 ═══════════════════════════════════════════
// cardHTML 里原来无条件渲染 <div class="cw">…</div>，没有图时退化成
// 一个 145px 高的纯渐变空块。改成：只有拿到图才渲染 .cw，
// 没有图就把正文摘要渲染成 .ctext，撑起卡片内容。

rep(
  `  h+='<div class="cw">';
  var img=(w.images&&w.images[0])||w.cover;
  if(img) h+='<img src="'+esc(img)+'" loading="lazy" decoding="async" onerror="this.style.display=\\'none\\'">';
  else h+='<div class="ph">'+lg(ICON.gamepad)+'</div>';
  if(w.html_url)h+='<span class="tag">'+ICON.play+' 可试玩</span>';
  if(showRank&&i<10)h+='<span class="rank">#'+(i+1)+'</span>';
  h+='</div><div class="cbody">';
  h+='<div class="ctitle">'+esc(w.title||"无标题")+'</div>';
  if(w.author.bio)h+='<div class="cbio">'+esc(w.author.bio)+'</div>';`,
  `  var img=(w.images&&w.images[0])||w.cover;
  /* 只有真拿到封面才渲染封面块。之前没图也照样渲染一个
     aspect-ratio:16/10 的渐变空块，作者页一半卡片是空白黑砖。 */
  if(img){
    h+='<div class="cw">';
    h+='<img src="'+esc(img)+'" loading="lazy" decoding="async" onerror="this.style.display=\\'none\\'">';
    if(w.html_url)h+='<span class="tag">'+ICON.play+' 可试玩</span>';
    if(showRank&&i<10)h+='<span class="rank">#'+(i+1)+'</span>';
    h+='</div>';
  }else if(w.html_url){
    h+='<div class="cw"><div class="ph">'+lg(ICON.gamepad)+'</div><span class="tag">'+ICON.play+' 可试玩</span></div>';
  }
  h+='<div class="cbody">';
  h+='<div class="ctitle">'+esc(w.title||"无标题")+'</div>';
  /* 没有封面时用正文摘要当卡片主体，避免整张卡只剩两行标题 */
  if(!img&&w.text)h+='<div class="ctext">'+esc(w.text.replace(/\\s+/g," ").slice(0,110))+'</div>';
  if(w.author.bio)h+='<div class="cbio">'+esc(w.author.bio)+'</div>';`,
  "A1) 无封面作品不再渲染 145px 空块，改渲染正文摘要"
);

// ══ B) 标题放开到 3 行 ════════════════════════════════════════════
rep(
  `.ctitle{font-size:12.5px;line-height:1.45;font-weight:650;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}`,
  `.ctitle{font-size:13px;line-height:1.5;font-weight:650;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.ctext{font-size:11.5px;line-height:1.6;color:var(--sub);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}`,
  "B1) 标题 2 行→3 行、12.5px→13px，并新增 .ctext 摘要样式"
);

// ══ C) 元信息字号提亮 ═══════════════════════════════════════════════
rep(
  `.cbio{font-size:10.5px;color:var(--sub);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}`,
  `.cbio{font-size:11.5px;color:var(--sub);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}`,
  "C1) .cbio 10.5px→11.5px，行数 1→2"
);
rep(
  `.an{font-size:10.5px;color:var(--sub);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `.an{font-size:11.5px;color:var(--sub);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  "C2) 作者名 10.5px→11.5px"
);
rep(
  `.stat{font-size:10px;color:var(--sub);display:flex;gap:7px}`,
  `.stat{font-size:11px;color:var(--sub);display:flex;gap:8px}`,
  "C3) 点赞/评论数 10px→11px"
);

// ══ D) 作者页统计行：等宽四栅格 + 标签语义化 ════════════════════════
rep(
  `.astat{display:flex;justify-content:center;gap:24px;margin-top:14px}
.astat div{text-align:center}
.astat b{display:block;font-size:17px;color:var(--a1)}
.astat span{font-size:10.5px;color:var(--sub)}`,
  `.astat{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:16px auto 0;max-width:420px;text-align:center}
.astat div{text-align:center;min-width:0}
.astat b{display:block;font-size:18px;color:var(--a1);font-variant-numeric:tabular-nums}
.astat span{font-size:11px;color:var(--sub);display:block;line-height:1.5}`,
  "D1) 作者页统计行改等宽四栅格，标签字号 10.5px→11px"
);

// 实时态：把「共 1991 位创作者」从标签里拿掉（那是榜单总人数，
// 不是这一项的含义），改成统一四栏：粉丝 / 粉丝榜排名 / 获赞 / 作品总数
rep(
  `    var rankSub=rk?(j.rankTotal?"共 "+(j.rankTotal||0)+" 位创作者":"粉丝榜排名"):"未上榜";`,
  `    var rankSub=rk?"粉丝榜排名":"未上榜";
    var rankTotalTip=rk&&j.rankTotal?("粉丝榜共 "+(j.rankTotal||0)+" 位创作者"):"";`,
  "D2) 「共 N 位创作者」从排名标签里移出（改为独立提示）"
);
rep(
  `    h+='<div class="astat"><div><b>'+fmtN(a.followers||0)+'</b><span>粉丝</span></div><div><b>'+rankTxt+'</b><span>'+rankSub+'</span></div><div><b>'+fmtN(a.likes||0)+'</b><span>获赞</span></div><div><b>'+(j.total||rows.length)+'</b><span>作品总数</span></div></div>';`,
  `    h+='<div class="astat"><div><b>'+fmtN(a.followers||0)+'</b><span>粉丝</span></div><div><b>'+rankTxt+'</b><span>'+rankSub+'</span></div><div><b>'+fmtN(a.likes||0)+'</b><span>获赞</span></div><div><b>'+(j.total||rows.length)+'</b><span>作品总数</span></div></div>';
    if(rankTotalTip)h+='<div class="atip">'+rankTotalTip+'</div>';`,
  "D3) 实时作者页统计行标签统一，榜单总人数改独立小字",
  `if(rankTotalTip)h+='<div class="atip">'`
);

// 缓存态也统一成四栅格（原来只有三栏 + 「收录作品」）
rep(
  `  h+='<div class="astat"><div><b>'+(a.followers?fmtN(a.followers):"—")+'</b><span>粉丝</span></div><div><b>'+(a.rank?'#'+a.rank:'—')+'</b><span>粉丝榜排名</span></div><div><b>'+cached.length+'</b><span>收录作品</span></div></div>';`,
  `  h+='<div class="astat"><div><b>'+(a.followers?fmtN(a.followers):"—")+'</b><span>粉丝</span></div><div><b>'+(a.rank?'#'+a.rank:'—')+'</b><span>粉丝榜排名</span></div><div><b>'+(a.likes?fmtN(a.likes):"—")+'</b><span>获赞</span></div><div><b>'+cached.length+'</b><span>收录作品</span></div></div>';`,
  "D4) 缓存态作者页统计行补齐四栏（加获赞）"
);

// .atip 样式：榜单总人数提示
rep(
  `.ahero .bio{font-size:12px;color:var(--sub);margin-top:5px;line-height:1.6}`,
  `.ahero .bio{font-size:12px;color:var(--sub);margin-top:5px;line-height:1.6}
.atip{text-align:center;font-size:11px;color:var(--sub);margin-top:7px}`,
  "D5) 新增 .atip 样式（榜单总人数提示）",
  `.atip{text-align:center;font-size:11px`
);

// ══ E) 网格不再把卡片拉成等高，消除卡内大片空档 ═══════════════════
// .grid 默认 align-items:stretch，同一行里最高的卡决定行高，
// 内容少的卡被拉到同样高，而 .cmeta{margin-top:auto} 又把元信息顶到底部，
// 中间就空出一大片（实测行高 176px，内容只有 ~60px → 116px 空档）。
// 改成 align-items:start：每张卡按内容自然高度，空白留在卡外而不是卡内。
rep(
  `.grid{margin-top:13px;display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(230px,1fr))}`,
  `.grid{margin-top:13px;display:grid;gap:12px;align-items:start;grid-template-columns:repeat(auto-fill,minmax(230px,1fr))}`,
  "E1) 网格 align-items:start，卡片不再被拉成等高（消除卡内空档）"
);

// 作者页头像和名字：截图上头像偏小、名字下面的介绍挤在一起
rep(
  `.ahero .av{width:72px;height:72px;margin:0 auto 10px}
.ahero .nm{font-size:17px;font-weight:800}`,
  `.ahero .av{width:84px;height:84px;margin:0 auto 12px}
.ahero .nm{font-size:18px;font-weight:800}`,
  "D6) 作者页头像 72px→84px、名字 17px→18px"
);

fs.writeFileSync(f, s);
console.log(`\n✓ 界面观感优化完成（${n} 处）`);
