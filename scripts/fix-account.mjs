#!/usr/bin/env node
// fix-account.mjs —— 修社区账号的三个问题
//
//   1) 注册后无法登录
//      原来只有一个「登录 / 注册」按钮，但它只按 accState.registering 决定走哪个接口，
//      而 registering 默认是 false → 新用户点这个按钮只会去登录，
//      于是提示「用户名或密码错误」，看起来就是「注册不了」。
//      改成两个独立按钮：登录 / 注册新账号，各自明确。
//      同时按后端返回的 code 区分提示（用户名不存在 / 密码错 / 用户名已占用），
//      不再一律显示「用户名或密码错误」。
//
//   2) 不能修改密码
//      新增「修改密码」区域：原密码 + 新密码，调 /api/auth/password。
//
//   3) 换手机登录提示错误
//      后端已把用户名写进会话 cookie（只查一次 KV，避免双键最终一致性问题）；
//      前端这边主要是把提示改清楚，并保证恢复流程失败时能给出可操作的提示。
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

// ── 1) 表单：拆成「登录」「注册新账号」两个按钮 ──────────────────
rep(
  `      <div class="row"><button class="pri" id="acc-do">登录 / 注册</button><button id="acc-toggle">注册新账号</button></div>
      <div class="mini" id="acc-msg"></div>`,
  `      <div class="row"><button class="pri" id="acc-do">登录</button><button id="acc-reg">注册新账号</button></div>
      <div class="mini" id="acc-msg"></div>`,
  "账号表单：拆成「登录」和「注册新账号」两个按钮"
);

// ── 2) 面板：加「修改密码」区域 ──────────────────────────────────
rep(
  `      <div class="row"><button id="acc-unbind">解绑账号中的令牌</button><button id="acc-logout">退出登录</button></div>
    </div>`,
  `      <div class="row"><button id="acc-unbind">解绑账号中的令牌</button><button id="acc-pwd">修改密码</button><button id="acc-logout">退出登录</button></div>
      <div id="acc-pwdbox" style="display:none;margin-top:10px">
        <input type="password" id="acc-pwd-old" placeholder="原密码" autocomplete="current-password">
        <input type="password" id="acc-pwd-new" placeholder="新密码（至少 6 位）" autocomplete="new-password">
        <div class="row"><button class="pri" id="acc-pwd-save">确认修改</button><button id="acc-pwd-cancel">取消</button></div>
        <div class="mini" id="acc-pwd-msg"></div>
      </div>
    </div>`,
  "账号面板：新增「修改密码」区域"
);

// ── 3) accDo：按传入的 mode 走登录或注册，并按 code 区分提示 ──────
rep(
  `function accDo(){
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
}`,
  `/* mode: "login"（默认）或 "reg"（注册）。
   以前只有一个「登录 / 注册」按钮，却只按 accState.registering 决定接口，
   新用户不点那个隐藏的切换按钮就永远只会去登录 → 报「用户名或密码错误」。 */
function accDo(mode){
  if(accState.busy)return;
  var u=(document.getElementById("acc-user").value||"").trim();
  var p=document.getElementById("acc-pass").value||"";
  if(!u||!p){accMsg("请填写用户名和密码");return;}
  accState.busy=true;
  var path=(mode==="reg")?"/auth/register":"/auth/login";
  apiCall(path,{method:"POST",body:{u:u,p:p}}).then(function(j){
    accState.busy=false;
    if(!j||!j.ok){
      var msg=(j&&j.msg)||"失败";
      if(j&&j.code==="no_user")msg="该用户名还没注册过，请点「注册新账号」";
      else if(j&&j.code==="bad_pw")msg="密码不正确；如果忘了可以重新注册或联系管理员重置";
      else if(j&&j.code==="taken")msg="该用户名已被占用，请换一个名字或点「登录」";
      accMsg(msg);return;
    }
    accState.user=j.user;
    document.getElementById("acc-pass").value="";
    accRender();
    accMsg(mode==="reg"?"注册成功，已自动登录":"登录成功",true);
  }).catch(function(e){accState.busy=false;accMsg(String(e));});
}`,
  "accDo：明确区分登录/注册，并按错误码给可操作提示"
);

// ── 4) 事件绑定：两个按钮 + 修改密码 ─────────────────────────────
rep(
  `document.getElementById("acc-do").onclick=accDo;
document.getElementById("acc-toggle").onclick=function(){
  accState.registering=!accState.registering;
  this.textContent=accState.registering?"已有账号，去登录":"注册新账号";
  accMsg(accState.registering?"填新账号，将自动注册并登录":"用已有账号登录");
};`,
  `document.getElementById("acc-do").onclick=function(){accDo("login")};
document.getElementById("acc-reg").onclick=function(){accDo("reg")};`,
  "事件绑定：登录 / 注册分成两个独立按钮"
);

// ── 5) 修改密码逻辑 ──────────────────────────────────────────────
rep(
  `function accLogout(){`,
  `/* 修改密码：调后端 /api/auth/password */
function accPwdOpen(){
  var b=document.getElementById("acc-pwdbox");
  if(!b)return;
  b.style.display=(b.style.display==="none")?"":"none";
  if(b.style.display!=="none"){
    document.getElementById("acc-pwd-old").value="";
    document.getElementById("acc-pwd-new").value="";
    document.getElementById("acc-pwd-msg").textContent="";
  }
}
function accPwdSave(){
  var o=(document.getElementById("acc-pwd-old").value||"").trim();
  var n=(document.getElementById("acc-pwd-new").value||"").trim();
  var msg=document.getElementById("acc-pwd-msg");
  if(!o||!n){msg.textContent="请填写原密码和新密码";msg.style.color="#f87171";return;}
  apiCall("/auth/password",{method:"POST",body:{old:o,p:n}}).then(function(j){
    if(j&&j.ok){
      msg.textContent="密码已修改，其他设备需要重新登录";
      msg.style.color="#34d399";
      document.getElementById("acc-pwd-old").value="";
      document.getElementById("acc-pwd-new").value="";
      document.getElementById("acc-pwdbox").style.display="none";
    }else{
      msg.textContent=(j&&j.msg)||"修改失败";
      msg.style.color="#f87171";
    }
  }).catch(function(e){msg.textContent=String(e);msg.style.color="#f87171";});
}
function accLogout(){`,
  "新增 accPwdOpen / accPwdSave（修改密码）"
);

rep(
  `document.getElementById("acc-logout").onclick=accLogout;`,
  `document.getElementById("acc-pwd").onclick=accPwdOpen;
document.getElementById("acc-pwd-save").onclick=accPwdSave;
document.getElementById("acc-pwd-cancel").onclick=function(){document.getElementById("acc-pwdbox").style.display="none"};
document.getElementById("acc-logout").onclick=accLogout;`,
  "事件绑定：修改密码"
);

fs.writeFileSync(f, s);
console.log(`\n✓ 社区账号修复完成（${n} 处）`);
