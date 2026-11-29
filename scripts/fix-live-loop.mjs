#!/usr/bin/env node
// fix-live-loop.mjs —— 修复「搜索时无限刷新资源」的 bug
//
// 现象：搜索一个本地几乎没命中的词（如"枪战"，本地仅 1 条），
//       信息流会自动不停拉取 Kimi 资源（实测 12 秒拉了 720 条）且永不停。
//
// 根因（三处叠加）：
//   ① loadLiveData 用的是 LIVE_QUERIES 这组"通用关键词"（游戏/HTML/AI…），
//      跟用户输入的搜索词毫无关系 → 拉回来的东西一条都命中不了当前搜索词；
//   ② match() 把它们全部滤掉 → 可见条数不增长 → 哨兵元素一直留在视口内；
//   ③ 但 mergeFreshMoments 仍把它们 push 进 feedItems 并 added++，
//      而"连续空页就停"的判据用的是 added（抓到几条）而不是"可见增长几条"
//      → liveEmptyPages 永远归零 → 停不下来。
//
// 修法：
//   A. 搜索模式下，实时取数改用「用户自己的搜索词」翻页（真正取到匹配内容）；
//      浏览模式保持原有的"轮换关键词枚举"行为。
//   B. 停止判据改成看「可见条数是否增长」，抓到但看不见的不算进展。
//   C. 加硬上限：连续若干轮无可见增长就彻底停；列表总条数封顶。
//      —— 保证任何情况下都不会再出现无限刷新。

import fs from "node:fs";

const f = process.argv[2];
let s = fs.readFileSync(f, "utf8");
let n = 0;

function rep(from, to, label) {
  const c = s.split(from).length - 1;
  if (c !== 1) {
    console.error("✗ 锚点匹配 " + c + " 次：" + label);
    process.exit(1);
  }
  s = s.replace(from, to);
  n++;
  console.log("✓ " + label);
}

// ── 1) 换词时清掉 _live 标记，并同步 feedIds（避免服务端结果被重复收进列表）──
rep(
  `function clearLiveMark(){
  if(!DATA||!DATA.works)return;
  DATA.works.forEach(function(w){if(w._live)delete w._live;});
}`,
  `function clearLiveMark(){
  if(!DATA||!DATA.works)return;
  DATA.works.forEach(function(w){if(w._live)delete w._live;});
}
/* 丢弃上一次搜索并入的服务端结果（换词/清空时调用），
   否则这些条目会一直留在信息流里，把「N 条作品」的数量越撑越大 */
function dropServerWorks(){
  if(!searchState.merged||!searchState.merged.length)return;
  var drop={};
  searchState.merged.forEach(function(id){drop[id]=1;});
  if(state.feedItems)state.feedItems=state.feedItems.filter(function(w){return !drop[String(w.id)];});
  if(DATA){DATA.works=state.feedItems;DATA.total=state.feedItems.length;
    DATA.html_count=state.feedItems.filter(function(w){return !!w.html_url}).length;}
  searchState.merged=[];
}
/* 服务端搜索结果并入列表：统一走 state.feedItems，并登记 feedIds 防止重复 */
function mergeServerWorks(list){
  if(!list||!list.length)return 0;
  if(!state.feedItems)state.feedItems=[];
  if(!searchState.merged)searchState.merged=[];
  var existing={};
  state.feedItems.forEach(function(w){existing[String(w.id)]=w;});
  var added=0;
  list.forEach(function(w){
    if(!w||!w.id)return;
    w._live=1;
    var k=String(w.id);
    var old=existing[k];
    if(old){
      if(w.html_url&&!old.html_url)old.html_url=w.html_url;
      if(w.cover&&!old.cover)old.cover=w.cover;
      if(w.images&&w.images.length&&!old.images.length)old.images=w.images;
      if(w.likes>old.likes)old.likes=w.likes;
      if(w.comment_num>old.comment_num)old.comment_num=w.comment_num;
      old.author=w.author||old.author;
      old._live=1;
      return;   /* 本来就在缓存里的条目不登记，撤换词时不该把它一起删掉 */
    }
    state.feedItems.push(w);
    state.feedIds[k]=true;
    existing[k]=w;
    searchState.merged.push(k);
    added++;
  });
  DATA.works=state.feedItems;
  DATA.total=state.feedItems.length;
  DATA.html_count=state.feedItems.filter(function(w){return !!w.html_url}).length;
  return added;
}`,
  "新增 dropServerWorks()/mergeServerWorks()：服务端结果可回收"
);

// ── 2) searchLiveRun 改用 mergeServerWorks ──
rep(
  `      /* 合并进本地数据集，让筛选/渲染逻辑照常工作 */
      if(DATA){(j.works||[]).forEach(function(w){
        var exist=DATA.works.filter(function(x){return x.id===w.id})[0];
        if(exist){if(w.html_url&&!exist.html_url)exist.html_url=w.html_url;if(w.cover&&!exist.cover)exist.cover=w.cover;if(w.images&&w.images.length&&!exist.images.length)exist.images=w.images;if(w.likes>exist.likes)exist.likes=w.likes;if(w.comment_num>exist.comment_num)exist.comment_num=w.comment_num;exist.author=w.author||exist.author;}
        else {w._live=1;DATA.works.push(w);}
      });}`,
  `      /* 合并进本地数据集，让筛选/渲染逻辑照常工作 */
      mergeServerWorks(j.works||[]);`,
  "searchLiveRun：改用 mergeServerWorks"
);

// ── 3) 换搜索词时重置实时取数状态 + 回收上一轮的服务端结果 ──
rep(
  `function searchLiveQueue(q){
  searchState.q=q;
  if(searchState.timer)clearTimeout(searchState.timer);
  if(!q.trim()){searchState.items=[];searchLiveRender();clearLiveMark();return;}`,
  `function searchLiveQueue(q){
  var nq=(q||"").trim();
  /* 换了搜索词：之前的实时取数状态作废重来，避免拿旧关键词的结果接着刷 */
  if(nq!==searchState.q){
    liveQuery="";liveCursor="";liveSession="";liveStopped=false;liveEmptyPages=0;liveQueryIdx=0;
    /* 上一轮并进来的服务端结果一并撤掉，别让列表越搜越臃肿 */
    dropServerWorks();
    clearLiveMark();
  }
  searchState.q=q;
  if(searchState.timer)clearTimeout(searchState.timer);
  if(!q.trim()){searchState.items=[];searchLiveRender();renderFeed(true);return;}`,
  "searchLiveQueue：换词时重置状态并回收旧结果"
);

// ── 4) mergeFreshMoments：不再自己动 liveEmptyPages（交给调用方按「可见增长」判断），
//      并给列表总条数封顶 ──
rep(
  `  var after=filteredFeedRows().length;
  if(added>0||after>rowsBefore)liveEmptyPages=0;else liveEmptyPages++;
  return added;
}`,
  `  return added;
}`,
  "mergeFreshMoments：移除内部 liveEmptyPages 记账"
);

rep(
  `    if(feedSeen(w.id))return;
    state.feedItems.push(w);added++;
  });`,
  `    if(feedSeen(w.id))return;
    if(state.feedItems.length>=MAX_FEED_ITEMS)return;   /* 列表总条数封顶 */
    state.feedItems.push(w);added++;
  });`,
  "mergeFreshMoments：列表总条数封顶"
);

// ── 5) 新增常量 ──
rep(
  `var LIVE_MAX_EMPTY=5;           /* 连续空页停止，防止无意义翻页 */`,
  `var LIVE_MAX_EMPTY=5;           /* 连续空页停止，防止无意义翻页 */
var LIVE_MAX_STALL=3;            /* 连续若干轮「抓到了但一条都看不见」就彻底停 */
var MAX_FEED_ITEMS=2000;         /* 信息流总条数上限 */`,
  "新增常量 LIVE_MAX_STALL / MAX_FEED_ITEMS"
);

// ── 6) loadLiveData：搜索模式用自己的搜索词翻页；停止判据改为「可见增长」 ──
function replaceFunction(src, funcName, newText, label) {
  const start = src.indexOf("function " + funcName + "(");
  if (start < 0) { console.error("✗ 找不到函数 " + funcName); process.exit(1); }
  let i = src.indexOf("{", start), depth = 0, end = -1;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) { console.error("✗ 函数边界解析失败 " + funcName); process.exit(1); }
  console.log("✓ " + label + "（替换 " + (end - start) + " 字节）");
  n++;
  return src.slice(0, start) + newText + src.slice(end);
}

s = replaceFunction(s, "loadLiveData", `function loadLiveData(opts){
  opts=opts||{};
  var silent=!!opts.silent;
  if(!(ls(LS.token,"")||"").trim()){
    if(silent)setSentinelText("已翻完缓存 · 登录可加载更多实时动态",true);
    else needToken();
    return Promise.resolve(0);
  }
  if(liveLoading){if(!silent)toast("正在拉取中，请稍候",null);return Promise.resolve(0)}
  if(liveStopped){
    if(silent&&!opts.reset)return Promise.resolve(0);
    liveFails=0;liveEmptyPages=0;liveStopped=false;
  }
  var btn=document.getElementById("live-btn");
  liveLoading=true;
  if(btn){btn.disabled=true;btn.classList.add("busy");btn.title="正在加载更多实时动态…"}
  updateFeedSentinel();
  if(!silent)toast("正在加载更多实时动态…",null);
  return liveGap().then(function(){return ensureAT()}).then(function(token){
    var liveQ=(state.q||"").trim();
    var body;
    if(liveQ){
      /* 搜索模式：就用自己的搜索词往下翻，保证取回来的内容真的匹配当前搜索词 */
      if(liveQuery!==liveQ||!liveSession){
        liveQuery=liveQ;
        liveSession="live-"+Date.now()+"-"+Math.floor(Math.random()*1000000);
        liveCursor="";
      }
      body={query:liveQuery,sessionId:liveSession};
      if(liveCursor)body.pageToken=liveCursor;
    }else{
      /* 浏览模式：轮换关键词枚举（沿用原有行为） */
      liveSession="live-"+Date.now()+"-"+Math.floor(Math.random()*1000000);
      liveQuery=LIVE_QUERIES[liveQueryIdx%LIVE_QUERIES.length];
      liveQueryIdx++;
      body={query:liveQuery,sessionId:liveSession};
    }
    liveLastAt=Date.now();
    return apiPost(LIVE_API,body,token).then(function(x){
      if(x.status===401){AT="";save(LS.at,"");save(LS.atExp,0);throw new Error("登录已过期")}
      if(!x.ok||!x.j)throw new Error(apiMsg(x));
      var arr=x.j.moments||x.j.relatedMoments||[];
      if(!Array.isArray(arr))arr=[];
      var rowsBefore=filteredFeedRows().length;
      var added=mergeFreshMoments(arr,rowsBefore);
      /* 关键：只看「可见条数有没有变多」。抓到但被当前搜索词滤掉的，不算进展。 */
      var visibleAdded=filteredFeedRows().length-rowsBefore;
      liveFails=0;
      var tok=x.j.nextPageToken||"";
      /* 搜索模式：判据是「可见条数有没有变多」。抓到但被当前搜索词滤掉的，不算进展。
         浏览模式：沿用原判据（抓到新 id 即算进展），只换关键词。 */
      if(liveQ){
        if(visibleAdded>0)liveEmptyPages=0;
        else liveEmptyPages++;
      }else{
        if(added>0)liveEmptyPages=0;
        else liveEmptyPages++;
      }
      liveCursor=tok||"";
      /* 搜索模式：连续几轮都取不到新的匹配内容 → 认定到底，彻底停（不再刷新）。
         浏览模式：换关键词继续枚举（原有行为）。 */
      if(liveQ){
        if(liveEmptyPages>=LIVE_MAX_STALL){
          liveEmptyPages=0;liveStopped=true;liveCursor="";
        }
      }else if(liveEmptyPages>=LIVE_MAX_EMPTY){
        liveEmptyPages=0;liveCursor="";liveQueryIdx++;
      }
      renderRank();renderMine();renderSyncBar(false);
      var fbox=document.getElementById("filters");
      if(fbox)fbox.querySelectorAll(".f").forEach(function(el){el.classList.toggle("on",el.dataset.v===state.filter)});
      if(btn)btn.classList.add("live-on");
      updateFeedSentinel();
      if(!silent)toast(liveStopped?"已到最新":(visibleAdded?("已加载 "+visibleAdded+" 条新动态"):"本页无新增，继续下滑加载更多"),!!visibleAdded||liveStopped);
      scheduleFeedCheck();
      return added;
    });
  }).catch(function(e){
    liveFails++;
    var wait=Math.min(8000,500*Math.pow(2,liveFails-1));
    if(liveFails>=LIVE_MAX_FAIL){
      liveStopped=true;
      toast("已到最新",null);
      updateFeedSentinel();
    }else{
      toast("加载实时动态失败（"+liveFails+"/"+LIVE_MAX_FAIL+"），"+Math.ceil(wait/1000)+" 秒后重试",false);
      setTimeout(function(){if(!liveLoading&&!liveStopped)loadLiveData({silent:true,retry:true})},wait);
    }
    return 0;
  }).then(function(n){
    liveLoading=false;
    if(btn){btn.disabled=false;btn.classList.remove("busy");btn.title="手动加载更多实时动态"}
    return n;
  });
}`, "loadLiveData：搜索模式用自己的词翻页 + 按可见增长判停");

fs.writeFileSync(f, s);
console.log(`\n✓ 共修改 ${n} 处`);
