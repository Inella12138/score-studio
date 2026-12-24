"use strict";
(() => {
  const $ = id => document.getElementById(id), label = (id,t) => { $(id).textContent = t; };
  function make(tag,cls,text) {
    const out = document.createElement(tag);
    if (cls) out.className=cls;
    if (text!==undefined) out.textContent=text;
    return out;
  }
  const key="ss-phone", states = {
    offline:"引擎离线", connecting:"引擎连接中", idle:"等待选曲", ready:"已就绪", loading:"准备中",
    scheduled:"已定时",countdown:"倒计时",playing:"演奏中",paused:"已暂停",focus:"已失焦",finished:"已结束",target:"等待游戏窗口",invalid:"引擎数据错误"
  };
  let secret="", paired=false, online=false, waiting=false, timer, catalog=[], score, id, view="pair";
  let status={}, sending=false, pollNumber=0, pickingEnd=false, rows=[], lastBar=-1, requestId=0, savedSearch=0;
  const pairCode=new URLSearchParams(location.hash.slice(1)).get("pair");
  if (location.hash) history.replaceState(null,"",location.pathname);
  function storeSecret(next) {
    secret=next;
    try { if (next) localStorage.setItem(key,next); else localStorage.removeItem(key); } catch {}
  }
  function notice(message="") { label("notice",message); $("notice").hidden=!message; }
  function connection(text,connected=false) {
    label("connection",text);
    $("connection").classList.toggle("ok",connected);
  }
  function reset(msg) {
    clearTimeout(timer);
    pollNumber++; requestId++;
    storeSecret("");
    paired=online=waiting=false;
    score=id=null; status={}; catalog=[]; rows=[];
    for (const node of ["songs","bars","voices","sections"]) $(node).replaceChildren();
    $("pairForm").hidden=false; $("verify").hidden=true;
    $("pin").value="";
    show("pair");
    connection("未配对"); notice(msg);
  }
  async function api(route,data={}) {
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),7000);
    const auth=secret;
    try {
      const r=await fetch("/"+route,{method:"POST",signal:controller.signal,cache:"no-store",
        headers:{"Content-Type":"application/json","X-Remote-Token":auth},body:JSON.stringify(data)});
      const body=await r.json();
      if (auth!==secret) throw Error("连接已变化");
      if (r.status===401) reset(body.error);
      if (!r.ok) throw Error(body.error||"请求失败");
      return body;
    } catch(e) {
      if (e.name==="AbortError" || e instanceof TypeError) throw Error("电脑连接中断，请检查 Wi-Fi 和电脑上的手机遥控开关");
      throw e;
    } finally { clearTimeout(timeout); }
  }
  async function pair(code) {
    if (waiting) return;
    notice();
    $("pairForm").querySelector("button").disabled=true;
    try {
      const r=await api("pair",{code});
      storeSecret(r.ticket); waiting=true;
      label("number",r.number);
      $("pairForm").hidden=true; $("verify").hidden=false;
      connection("等待确认"); poll();
    } catch(e) {notice(e.message);}
    finally { $("pairForm").querySelector("button").disabled=false; }
  }
  $("pairForm").onsubmit=e=>{e.preventDefault();pair($("pin").value.trim());};
  $("cancel").onclick=()=>reset("请在电脑端拒绝上次请求后重新扫码");
  $("disconnect").onclick=async()=>{
    if (!confirm("断开会停止手机控制的演奏，确定断开吗？")) return;
    try { await api("disconnect"); reset("已断开连接"); } catch(e){ notice(e.message); }
  };
  function show(name) {
    if ((name==="play"||name==="sheet") && !score) { name="library"; notice("请先选择一首曲目"); }
    if (view==="library") savedSearch=scrollY;
    view=name;
    document.querySelectorAll("main>section").forEach(s=>s.hidden=s.id!==name);
    $("dock").hidden=name==="pair";
    document.querySelectorAll("nav button").forEach(b=>b.classList.toggle("active",b.dataset.view===(name==="sheet"?"play":name)));
    if (name==="sheet") drawSheet();
    window.scrollTo(0,name==="library"?savedSearch:0);
    render();
  }
  document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>{notice();show(b.dataset.view);});
  function filter() {
    const q=$("search").value.trim().toLowerCase();
    const list=catalog.filter(s=>(s.title+" "+s.voices.join(" ")).toLowerCase().includes(q));
    label("count",list.length+" 首曲目");
    $("songs").replaceChildren(...list.map(s=>{
      const button=make("button","song"), info=make("span","",s.title||"未命名曲谱");
      button.disabled=s.invalid;
      info.append(make("small","",s.invalid?"请在电脑端修正曲谱":"♩ "+s.bpm+"　·　"+s.bars+" 小节　·　"+s.voices.length+" 声部"));
      button.append(make("i","",status.current?.id===s.id?"▶":"♩"),info);
      button.onclick=()=>select(s.id);
      return button;
    }));
  }
  async function reload() {
    $("reload").disabled=true;
    try { catalog=(await api("library")).songs; filter(); notice(); }
    catch(e) { notice(e.message); }
    finally { $("reload").disabled=false; }
  }
  $("reload").onclick=reload;
  $("search").oninput=filter;
  async function select(next) {
    const serial=++requestId;
    try {
      const item=await api("score",{id:next});
      if (serial!==requestId) return;
      id=next; score=item; notice();
      rows=[]; lastBar=-1;
      const cur=status.current?.id===id && status.current.sha===item.sha ? status.current : null;
      label("song",item.title||"未命名曲谱");
      label("meta",item.meter+"　·　♩ "+item.bpm+"　·　"+item.bars.length+" 小节");
      label("total",time(item.total));
      $("first").max=$("last").max=item.bars.length;
      $("first").value=cur?.first||1; $("last").value=cur?.last||item.bars.length;
      $("mode").value=cur?.mode||item.mode;
      $("speed").value=String(cur?.speed||1).replace(/^0\./,".");
      $("delay").value=cur?.delay??0; $("loop").checked=cur?.loop||false;
      $("voices").replaceChildren(...item.voices.map((name,i)=>{
        const l=make("label"),c=make("input");
        c.type="checkbox";c.value=i;c.checked=!cur||cur.parts.includes(i);
        l.append(c,document.createTextNode(name));return l;
      }));
      show("play");
    } catch(e) { notice(e.message); }
  }
  function options() {
    return {id,sha:score.sha,parts:Array.from($("voices").querySelectorAll(":checked"),n=>+n.value),
      first:$("first").valueAsNumber,last:$("last").valueAsNumber,speed:+$("speed").value,
      mode:$("mode").value,loop:$("loop").checked,delay:$("delay").valueAsNumber};
  }
  function time(ms) {
    const s=Math.floor(ms/1000);
    return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");
  }
  const busy=()=>["scheduled","countdown","playing","paused","focus","loading"].includes(status.state);
  function render() {
    if (!paired) return;
    const r=status, cur=r.current;
    const mine=cur && cur.id===id && cur.sha===score?.sha;
    const blocked=!online||sending||["offline","connecting","loading"].includes(r.state);
    label("address",location.host);
    label("engine",r.message||"电脑演奏引擎 · "+(states[r.state]||"准备中"));
    label("bound",r.bound?"已绑定游戏窗口":"尚未绑定游戏窗口");
    $("live").hidden=!cur||!busy()||(mine&&view==="play");
    label("now",cur ? states[r.state]+" · "+cur.title : "");
    $("quickStop").disabled=!online||sending;
    if (!score) return;
    const state=mine?r.state:"idle", active=mine&&busy();
    const paused=state==="paused"||state==="focus";
    label("playInfo",active?states[state]:"SCORE  /  "+(state==="finished"?"已结束":"演奏"));
    label("pause",paused?"▶ 继续":"Ⅱ 暂停");
    $("pause").disabled=blocked||(!paused&&state!=="playing");
    $("stop").disabled=!online||sending||!active;
    $("start").disabled=blocked;
    label("start",active?"↻ 重新演奏":"▶ 开始演奏");
    const start=mine && (active||state==="finished") ? cur.first : +$("first").value;
    const ms=Math.min(score.total,(score.bars[start-1]?.ms||0)+(mine?r.position*cur.speed:0));
    let n=0;
    while (n+1<score.bars.length && score.bars[n+1].ms<=ms) n++;
    if (mine && (active||state==="finished")) n=Math.min(n,cur.last-1);
    if (n!==lastBar) {
      rows[lastBar]?.classList.remove("playing");
      lastBar=n;
    }
    rows[n]?.classList.toggle("playing",!!active);
    label("time",time(ms));label("barNow","第 "+(n+1)+" 小节");
    $("track").firstChild.style.width=100*ms/score.total+"%";
    const tips={
      playing:"正在演奏 · 修改设置后点重新演奏生效",focus:"请回到原游戏窗口，再点继续",
      paused:"演奏已暂停",countdown:"准备中，请保持游戏窗口在前台",finished:"本段演奏结束",
      target:"请切回游戏，在游戏里按 Ctrl + Alt + ] 绑定窗口后再开始",invalid:"演奏数据有误，请在电脑上重新连接引擎"
    };
    label("hint",!online?"连接中断，正在重连…":r.message||tips[state]||
      (r.busy?"开始后将接管电脑上的演奏":r.bound?"已绑定 · 请保持游戏窗口在前台":"在游戏按 Ctrl + Alt + ] 绑定窗口，原神可直接开始"));
    label("rules","按电脑上保存的小节模式例外演奏。手机调整只用于本次演奏。");
  }
  async function poll() {
    clearTimeout(timer);
    if (!secret || sending) return;
    const serial=++pollNumber;
    try {
      const r=await api(paired?"status":"check");
      if (serial!==pollNumber) return;
      if (r.waiting) {
        waiting=true;
        label("number",r.number);
        $("pairForm").hidden=true; $("verify").hidden=false;
        connection("等待确认");
      } else {
        const was=paired;
        waiting=false; paired=online=true; status=r;
        connection("已连接",true);
        if (!was) {
          show("library"); await reload();
          if (status.current && catalog.some(s=>s.id===status.current.id)) await select(status.current.id);
        }
        render();
      }
    } catch(e) {
      if (serial!==pollNumber || !secret) return;
      online=false;connection("重连中");render();
    } finally {
      if (secret && serial===pollNumber) timer=setTimeout(poll,!online?1200:busy()?380:1200);
    }
  }
  async function control(action) {
    if (sending||!online) return;
    const params={action,revision:status.revision};
    if (action==="play") {
      const o=options();
      if (!o.parts.length) return notice("请至少选择一个声部");
      if (!["first","last","delay"].every(id=>$(id).checkValidity())||o.first>o.last)
        return notice("请检查小节区间和延迟时间");
      if (status.busy && busy() && !confirm("电脑正在演奏，停止当前曲目并切换到手机控制吗？")) return;
      Object.assign(params,o);
    }
    pollNumber++; sending=true; notice(); render();
    try { status=await api("control",params); }
    catch(e) {notice(e.message);}
    finally {sending=false;render();poll();}
  }
  $("start").onclick=()=>control("play");
  $("pause").onclick=()=>control(status.state==="playing"?"pause":"resume");
  $("stop").onclick=$("quickStop").onclick=()=>control("stop");
  $("now").onclick=()=>select(status.current.id);
  $("all").onclick=()=>{ $("first").value=1;$("last").value=score.bars.length;render(); };
  $("first").onchange=render;
  $("openSheet").onclick=()=>{pickingEnd=false;show("sheet");jump(+$("first").value);};
  $("done").onclick=()=>show("play");
  $("locate").onclick=()=>jump(lastBar+1);
  $("setFirst").onclick=()=>{pickingEnd=false; color();};
  $("setLast").onclick=()=>{pickingEnd=true; color();};
  function jump(n) {
    rows[n-1]?.scrollIntoView({block:"start"});
  }
  function color() {
    const a=+$("first").value,b=+$("last").value;
    label("sheetRange","第 "+a+" – "+b+" 小节");
    $("setFirst").classList.toggle("active",!pickingEnd);
    $("setLast").classList.toggle("active",pickingEnd);
    rows.forEach((row,i)=>{
      row.classList.toggle("selected",i+1===a||i+1===b);
      row.classList.toggle("dim",i+1<a||i+1>b);
    });
  }
  function choose(n) {
    const a=$("first"),b=$("last");
    if (pickingEnd) { b.value=n;if (+a.value>n) a.value=n; }
    else {a.value=n;if (+b.value<n) b.value=score.bars.length;}
    color(); render();
  }
  function digit(n) {
    const b=make("b",n.tie?"tie":"");
    b.style.flexGrow=n.len;
    const mark=n.grace||n.mark||(n.tie?"⌒":"");
    if (mark) b.append(make("sup","",mark));
    for (const [i,p] of n.notes.slice().sort((a,b)=>b[1]-a[1]||b[0]-a[0]).entries()) {
      if (i) b.append(make("br"));
      b.append(make("em",p[0]===0?"":p[1]===2?"h":p[1]===0?"l":"",p[0]));
    }
    if(n.dots) b.append(make("span","dots","·".repeat(n.dots)));
    if(n.len>=2) b.append(document.createTextNode(" −".repeat(Math.min(6,Math.floor(n.len)-1))));
    if(n.lines) {
      const u=make("u",n.notes.some(p=>p[1]===0)?"low":"");
      for(let i=0;i<n.lines;i++) u.append(make("i"));
      b.append(u);
    }
    return b;
  }
  function drawSheet() {
    $("sections").replaceChildren();
    rows=score.bars.map((bar,i)=>{
      const n=i+1, btn=make("button","measure"), head=make("div","row");
      if (bar.section) {
        const section=make("button","",bar.section);
        section.onclick=()=>{choose(n);jump(n);};$("sections").append(section);
      }
      head.append(make("strong","","第 "+n+" 小节"),make("span","","♩ "+bar.bpm+" · "+time(bar.ms)));
      btn.append(head);
      bar.parts.forEach((parts,k)=>parts.forEach((notes,j)=>{
        const row=make("div","part"), lane=make("div","lane");
        lane.append(...notes.map(digit));
        row.append(make("span","",score.voices[k]+(parts.length>1?j+1:"")),lane);
        btn.append(row);
      }));
      btn.onclick=()=>choose(n);
      return btn;
    });
    $("bars").replaceChildren(...rows);color();
  }
  window.addEventListener("online",poll);
  document.addEventListener("visibilitychange",()=>{ if (!document.hidden) poll(); });
  try {secret=localStorage.getItem(key)||"";} catch {}
  if (secret) {
    connection("正在连接");
    poll().then(()=>{ if (!secret && pairCode) pair(pairCode); });
  } else if (pairCode) pair(pairCode);
})();
