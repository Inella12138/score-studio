"use strict";
window.ScoreMini = function ({ $, current, settings, clock, pulse }) {
  const host = window.chrome?.webview;
  if (!host?.postMessage || !host.addEventListener) return null;
  const storage = "score-studio.overlay.v1", panel = $("miniDialog"), voice = $("miniVoice");
  const frame = document.createElement("canvas");
  let prefs = { mode: "progress", width: 500, position: 1, shrink: true }, chosen = "";
  let visible = false, shrinkUntil = 0, last;
  try {
    const p = JSON.parse(localStorage.getItem(storage));
    if (p && ["off","progress","score"].includes(p.mode) && [360,500,680].includes(p.width) &&
        Number.isInteger(p.position) && p.position >= 0 && p.position < 6) prefs = p;
  } catch {}
  const options = () => ({ mode: $("miniMode").value, width: +$("miniSize").value,
    position: +$("miniPosition").value, shrink: $("miniShrink").checked });
  function rowFor(voices, index, id) {
    const rows = [];
    for (const voice of voices) {
      for (const notes of voice.branchBars[index] || []) rows.push({ name: voice.name, notes, id: voice.id });
    }
    const preferred = rows.filter(r => r.id === id);
    const list = preferred.length ? preferred : rows;
    return list.find(r => r.notes.some(n => n.pitches.some(p => p.degree))) || list[0];
  }
  // Keep the current chord readable even in a dense bar. Paginate within that bar when needed.
  function notation(ctx, row, beat, w, top, scale) {
    const notes = row?.notes || [];
    if (!notes.length) return;
    const now = Math.max(0, notes.findIndex(n => beat < n.end - 1e-7));
    const capacity = Math.floor((w - 52) / (23 * scale));
    const first = Math.floor(now / capacity) * capacity;
    const page = notes.slice(first, first + capacity);
    const len = Math.min((w - 48) / page.length, 84 * scale);
    const left = (w - page.length * len) / 2, mid = top + 41 * scale;
    const circle = (x,y,r) => { ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill(); };
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#819d90"; ctx.font = "16px Segoe UI";
    ctx.fillText(first ? "…" : "│", 13, mid); ctx.fillText(first + capacity < notes.length ? "…" : "│", w-13, mid);
    page.forEach((n, i) => {
      const x = left + len*(i+.5), active = first+i === now;
      const pitches = n.pitches.slice().sort((a,b) => b.octave-a.octave || b.degree-a.degree);
      const size = scale * Math.min(22, 50/pitches.length);
      if (active) {
        ctx.fillStyle = "#f6d79d"; ctx.beginPath();
        const width = Math.min(len-2, 44*scale);
        ctx.roundRect(x-width/2, top+4*scale, width, 75*scale, 7); ctx.fill();
      }
      ctx.fillStyle = active ? "#1d392f" : n.tie ? "#a3b7af" : "#faf9f2";
      ctx.font = "600 " + size + "px Georgia";
      pitches.forEach((p, j) => {
        const y = mid + (j-(pitches.length-1)/2)*size*1.08;
        ctx.fillText(String(p.degree), x, y);
        if (p.degree && p.octave !== 1) circle(x, y+(p.octave===2?-1:1)*size*.54, Math.max(1,size*.07));
      });
      for (let j=0; j<n.dots; j++) circle(x + size*.43+j*3,mid,1.4*scale);
      const bottom = mid + size*(.54*pitches.length+.16);
      for (let j=0;j<Math.min(4,window.ScoreCore.beamDepth(n));j++)
        ctx.fillRect(x-7*scale,bottom+j*3*scale,14*scale,1.4*scale);
      if (n.tie) {
        ctx.strokeStyle = ctx.fillStyle; ctx.beginPath();
        ctx.arc(x-4*scale,top+15*scale,6*scale,Math.PI,2*Math.PI); ctx.stroke();
      }
      ctx.font = "11px Segoe UI";
      if (n.tuplet && n.tupletPart === 1) ctx.fillText("3",x,top+13*scale);
      if (n.extensions) ctx.fillText("–".repeat(Math.min(n.extensions,3)), x,top+68*scale,len-5);
    });
  }
  function paint(canvas, config, id, state, ms, between = false) {
    const { compiled, project } = current(), { first,last,speed,selected,loop } = settings();
    const bars = compiled.bars, start = bars[first-1]?.ms;
    if (start === undefined || !bars[last-1] || last < first) return false;
    const duration = ((bars[last]?.ms ?? compiled.totalMs)-start)/speed;
    const elapsed = Math.max(0, Math.min(ms,duration)), point = start + elapsed*speed;
    let lo=first-1, hi=last-1;
    while (lo<hi) {
      const m=Math.ceil((lo+hi)/2);
      if (bars[m].ms<=point) lo=m; else hi=m-1;
    }
    const bar=bars[lo], w=config.width, scale=w === 360 ? 0.9 : w === 680 ? 1.25 : 1;
    const show = config.mode==="score", top=Math.round(55*scale), h=top + (show ? Math.round(87*scale) : 0);
    if (canvas.width !== w) canvas.width=w;
    if (canvas.height !== h) canvas.height=h;
    const ctx=canvas.getContext("2d",{alpha:false});
    const selectedVoices=compiled.voices.filter(v=>selected.includes(v.id));
    const row=show && rowFor(selectedVoices,lo,id);
    ctx.fillStyle="#19332d"; ctx.fillRect(0,0,w,h);
    const label = { countdown:"准备中",paused:"已暂停",focus:"已失焦",playing:between?"曲间":loop?"循环":"演奏中" }[state];
    ctx.save(); ctx.scale(scale, scale);
    ctx.textBaseline="middle"; ctx.textAlign="left";
    ctx.font="600 12px Microsoft YaHei"; ctx.fillStyle=state==="playing"?"#a0ebbb":"#ffdd9b";
    ctx.fillText(label,16,20);
    ctx.fillStyle="#f7f8ef"; ctx.font="600 14px Microsoft YaHei";
    const right=w/scale-16;
    const title = (current().number ? current().number + "  " : "") + project.title + (row ? "  ·  "+row.name : "");
    let short = title.slice(0,60);
    while (short.length && ctx.measureText(short+"…").width > right-228) short=short.slice(0,-1);
    ctx.fillText(short + (title===short?"":"…"),64,20);
    ctx.textAlign="right"; ctx.fillStyle="#c4dcd0";ctx.font="12px Consolas";
    ctx.fillText(clock(elapsed)+" / "+clock(duration),right,20);
    ctx.font="12px Microsoft YaHei"; ctx.fillText("第 "+(lo+1)+" 小节",right-98,20);
    ctx.lineCap="round";ctx.lineWidth=4;
    ctx.beginPath();ctx.moveTo(18,40);ctx.lineTo(right-2,40);ctx.strokeStyle="#486158";ctx.stroke();
    ctx.beginPath();ctx.moveTo(18,40);ctx.lineTo(18+(right-20)*elapsed/duration,40);ctx.strokeStyle="#93dfb2";ctx.stroke();
    ctx.restore();
    if (show) notation(ctx,row,bar.beat+(point-bar.ms)*bar.bpm/60000,w,top-4,scale);
    return true;
  }
  function preview() {
    const config=options();
    $("miniOptions").hidden=config.mode==="off";
    $("miniVoiceRow").hidden=config.mode!=="score";
    if (config.mode!=="off") paint($("miniPreview"),config,voice.value,"playing",last?.position || 0);
  }
  $("miniSettings").hidden=false;
  $("miniSettings").onclick=()=>{
    $("miniMode").value=prefs.mode; $("miniSize").value=prefs.width;
    $("miniPosition").value=prefs.position; $("miniShrink").checked=prefs.shrink;
    voice.replaceChildren(new Option("自动 · 优先显示有音符的声部",""));
    const ids=settings().selected;
    for (const v of current().compiled.voices) if (ids.includes(v.id)) voice.add(new Option(v.name,v.id));
    voice.value=ids.includes(chosen)?chosen:"";
    preview(); panel.showModal();
  };
  panel.onchange=preview;
  $("miniSave").onclick=()=>{
    prefs=options(); chosen=voice.value;
    try { localStorage.setItem(storage,JSON.stringify(prefs)); } catch {}
    panel.close();
    if (last) update(last);
  };
  function hide() {
    if (visible) host.postMessage("mini-hide");
    visible=false;
    shrinkUntil=0;
    last=null;
  }
  function update(result) {
    const {state,position}=result;
    if (prefs.mode==="off" || result.busy || !["playing","countdown","paused","focus"].includes(state) ||
        (["paused","focus"].includes(state) && document.hasFocus())) {
      if (visible || last) hide();
      return;
    }
    last=result;
    if (!paint(frame,prefs,chosen,state,position||0,result.between)) return hide();
    const minimize=performance.now()<shrinkUntil && prefs.shrink && ["playing","countdown"].includes(state);
    host.postMessage("mini:"+prefs.position+":"+Number(minimize)+":"+frame.toDataURL().split(",")[1]);
    visible=true;
    if (minimize) shrinkUntil=0;
  }
  host.addEventListener("message", e=>{ if (visible && e.data==="mini-pulse") pulse(); });
  window.addEventListener("pagehide",hide);
  return { update,hide,manual:()=>{ shrinkUntil=performance.now()+2200; } };
};
