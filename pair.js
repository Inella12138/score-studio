"use strict";
window.ScorePair = function ({ $, libraryApi }) {
  const dialog = $("phoneDialog"), button = $("phoneButton"), networks = $("phoneNetwork");
  let timer, state = {}, running = false, optionsKey = "";
  const set = (id,value) => { $(id).textContent = value; };
  function paint(s) {
    state = s;
    button.classList.toggle("linked", s.enabled);
    button.querySelector("span").textContent = s.online ? "手机已配对" : s.pending ? "确认配对" : s.enabled ? "等待配对" : "手机遥控";
    $("phoneSetup").hidden = s.enabled;
    $("phonePair").hidden = !s.enabled || !!s.pending || s.online;
    $("phoneConfirm").hidden = !s.pending;
    $("phoneOff").hidden = !s.enabled;
    $("phoneSession").hidden = !s.online;
    if (!s.enabled && optionsKey !== JSON.stringify(s.networks)) {
      optionsKey = JSON.stringify(s.networks);
      const previous = networks.value;
      networks.replaceChildren(...s.networks.map(n=>new Option(n.name + "　" + n.address,n.address)));
      if (s.networks.some(n=>n.address === previous)) networks.value = previous;
      $("phoneOpen").disabled = !networks.value;
    }
    if (!s.enabled) {
      if (!networks.value) set("phoneNotice","当前没有可用的局域网 IPv4 地址，请连接家庭网络再试。");
    } else if (s.pending) {
      set("phoneNumber",s.pending.number);
      set("phonePeer","来自 " + s.pending.address + " 的请求");
    } else if (s.online) {
      set("phoneConnection", (s.active ? "手机已连接" : "已配对 · 等待手机返回") + "　" + s.address);
      set("phoneWindow", s.bound ? "已绑定游戏窗口。切换游戏后可在新窗口按 Ctrl + Alt + ] 重新绑定。" :
        "进入游戏的演奏界面，按 Ctrl + Alt + ] 绑定窗口。原神客户端在前台时可直接用手机开始。");
      set("phoneSong",s.song ? "手机当前曲目　" + s.song : "在手机上选择曲目即可开始");
    } else {
      $("phoneQR").hidden = !s.qr;
      if (s.qr && $("phoneQR").getAttribute("src") !== s.qr) $("phoneQR").src = s.qr;
      set("phoneURL", s.origin);
      set("phoneCode",s.pin || "已过期");
      set("phoneTime",s.qr ? Math.max(0,Math.ceil((s.expires-Date.now())/1000)) + " 秒后失效" : "配对码已过期");
    }
    if (!s.qr) $("phoneQR").removeAttribute("src");
  }
  async function manage(action = "status", number = state.pending?.number) {
    if (running) {
      if (action !== "status") setTimeout(()=>manage(action,number),100);
      return;
    }
    clearTimeout(timer);
    running = true;
    try {
      const result = await libraryApi("remote", { action, address:networks.value, number });
      set("phoneNotice","");
      paint(result);
    } catch(e) { set("phoneNotice",e.message); }
    finally {
      running = false;
      if (state.enabled || dialog.open) timer = setTimeout(manage,dialog.open ? 1100 : 3500);
    }
  }
  button.hidden = false;
  button.onclick = () => { dialog.showModal(); manage(); };
  $("phoneDone").onclick = () => dialog.close();
  for (const [id,action] of Object.entries({Open:"open",Renew:"refresh",Approve:"approve",Reject:"reject",Revoke:"revoke",Off:"off"}))
    $("phone"+id).onclick = () => manage(action);
  manage();
};
