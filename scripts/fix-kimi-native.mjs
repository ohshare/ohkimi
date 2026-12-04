#!/usr/bin/env node
// fix-kimi-native.mjs —— 让「发布 HTML 作品」直接托管到 Kimi 自己的 CDN
//
// 原来：HTML 代码交给第三方托管站 html.ohdep.us.ci，发布时只把网址写进正文。
//       → 作品不是真正的 HTML 作品，别人的客户端看不到卡片，也点不开预览。
//
// 现在：走 Kimi 官方上传链路，产物挂在 kimi-file.moonshot.cn，
//       动态带 htmlFile 卡片，其它设备打开就是可玩的 HTML 作品。
//
//   1) 上传：POST https://www.kimi.com/apiv2-files/file/upload（multipart）
//            → { file: { id, blob: { signUrl } } }
//   2) 发布：POST moment.v1.MomentService/CreateMoment
//            body.htmlFile = { fileId, cdnUrl }
//
// 上传需要登录态（Bearer token），所以和图片上传一样在 ensureAT() 之后做。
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

// ── 1) 上传 HTML 到 Kimi 自己的存储 ────────────────────────────────
rep(
  `/* 把 HTML 代码托管成公开网址 */
function publishHTML(code,title){
  return fetch("https://html.ohdep.us.ci/api/publish",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:code,title:title||""})})
    .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
    .then(function(x){if(!x.ok||!x.j.ok)throw new Error(x.j.error||"HTML 托管失败");return x.j.url;});
}`,
  `/* 把 HTML 代码上传到 Kimi 自己的文件存储。
   走 /apiv2-files/file/upload（和图片上传同一个端点），
   产物落在 kimi-file.moonshot.cn，发布后带 htmlFile 卡片，别人打开即可玩。 */
function uploadHTML(code,token,name){
  var fd=new FormData();
  fd.append("file",new Blob([code],{type:"text/html;charset=utf-8"}),(name||"kimi_html.html"));
  return fetch("https://www.kimi.com/apiv2-files/file/upload",{method:"POST",headers:{Authorization:"Bearer "+token},body:fd})
    .then(parseAPI)
    .then(function(x){
      var j=x.j||{},d=j.file||(j.data&&j.data.file)||j.data||{};
      var fid=d.id||d.fileId||d.file_id||j.fileId||j.file_id;
      if(!x.ok||!fid)throw new Error(d.message||j.message||("HTTP "+x.status));
      var blob=d.blob||{},sign=blob.signUrl||blob.originUrl||blob.origin_url||"";
      /* signUrl 是带签名的直链，放进 cdnUrl；fileId 也要带 */
      return {fileId:String(fid),cdnUrl:String(sign)};
    });
}`,
  "新增 uploadHTML：上传到 Kimi 自己的文件存储"
);

// ── 2) 发布：把 htmlFile 带进 CreateMoment ─────────────────────────
rep(
  `  /* 先托管 HTML（不需要 token），拿到公开 URL 后再走 Kimi 发布 */
  var pre=htmlOn?publishHTML(htmlCode,title||"HTML 作品").then(function(u){htmlUrl=u;setPostStatus("HTML 已托管，正在获取授权…");return u;}):Promise.resolve("");
  pre.catch(function(e){toast("HTML 托管失败："+e.message,false);btn.disabled=false;btn.innerHTML=old;throw e;})
  .then(function(){return ensureAT();}).then(function(token){
    access=token;
    if(htmlUrl)text+=(text?"\\n\\n":"")+"HTML 作品："+htmlUrl;`,
  `  /* 先拿 token：上传 HTML 和发布动态都需要登录态 */
  var pre=ensureAT().then(function(token){
    access=token;
    if(!htmlOn)return null;
    setPostStatus("正在上传 HTML 到 Kimi…");
    return uploadHTML(htmlCode,token,(title||"html").replace(/[\\r\\n\\t]+/g," ").slice(0,60)+".html");
  });
  pre.catch(function(e){toast("HTML 上传失败："+e.message,false);btn.disabled=false;btn.innerHTML=old;throw e;})
  .then(function(htmlInfo){
    if(htmlInfo)htmlFile=htmlInfo;`,
  "发布流程：先取 token 再上传 HTML"
);

rep(
  `    var body={text:text,title:title,visibility:"MOMENT_VISIBILITY_PUBLIC",images:images,hashtagIds:[],chatShareId:"",artifactShareId:""};`,
  `    var body={text:text,title:title,visibility:"MOMENT_VISIBILITY_PUBLIC",images:images,hashtagIds:[],chatShareId:"",artifactShareId:""};
    /* HTML 作品：带上 htmlFile，客户端就能渲染成可玩的卡片 */
    if(htmlFile)body.htmlFile={fileId:htmlFile.fileId,cdnUrl:htmlFile.cdnUrl};`,
  "发布 body：带上 htmlFile"
);

rep(
  `  var htmlCode=(document.getElementById("post-html-code").value||"").trim();`,
  `  var htmlCode=(document.getElementById("post-html-code").value||"").trim();
  var htmlFile=null;`,
  "新增 htmlFile 变量"
);

// 标题为空时给个默认（Kimi 卡片需要标题才好认）
rep(
  `  var title=(document.getElementById("post-title").value||"").trim();`,
  `  var title=(document.getElementById("post-title").value||"").trim();
  if(htmlOn&&!title)title="HTML 作品";`,
  "HTML 作品缺标题时给默认值"
);

fs.writeFileSync(f, s);
console.log(`\n✓ HTML 作品改为托管到 Kimi 自己的 CDN（${n} 处）`);
