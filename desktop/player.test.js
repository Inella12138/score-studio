"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { Player, encodeLoad } = require("./player");
const C = require("../core");
const { JSDOM } = require("../.test-runtime/node_modules/jsdom");
const score = (source, extra = {}) => ({
  version: 1, title: "试奏", bpm: 120, meter: "4/4", keys: C.DEFAULT_KEYS, gap: 40, tempos: [], lengths: [],
  voices: [{ id: "v", name: "旋律", source }], ...extra
});
function plan(p, first, last, speed, mode = "hold") {
  return C.makeEvents(p, C.compile(p), ["v"], mode, { first, last, speed });
}
test("desktop playback hotkeys avoid all 21 piano keys", () => {
  const source = fs.readFileSync(path.join(__dirname, "player.ahk"), "utf8");
  const keys = Array.from(source.matchAll(/^(\^[^\s:]+)::/gm), m => m[1]);
  assert.deepEqual(keys, ["^!SC01B", "^Enter", "^NumpadEnter", "^p", "^SC029", "^SC01B"]);
  const piano = new Set(C.DEFAULT_KEYS.join(""));
  for (const combo of keys) {
    assert.ok(!piano.has(combo.replace(/^[\^!]+/, "").toUpperCase()), combo);
  }
});
test("range uses the tempo map, partial bars and leading rests, retriggers ties and releases at end", () => {
  const p = score("1=== | ~1= | ~1 0 2= | ~2===", {
    lengths: [{ scope: "single", bar: 2, beats: "2" }], tempos: [{ bar: 2, bpm: 60 }]
  });
  const result = plan(p, 2, 3, 2);
  assert.deepEqual(result.errors, []);
  assert.equal(result.totalMs, 3000);
  assert.deepEqual(result.events.map(e => [e.t,e.type]), [[0,"down"],[1500,"up"],[2000,"down"],[3000,"up"]]);
  assert.deepEqual(plan(p, 2, 2, 1, "tap").events.map(e => e.t), [0]);
  assert.deepEqual(plan(score("0=== | 0= 2="), 2, 2, 0.5).events.map(e => e.t), [2000,4000]);
  assert.ok(plan(p, 3, 2, 1).errors.length);
  assert.ok(plan(p, 2, 2, 0).errors.length);
});
test("range respects mode overrides, chord ties, ornaments and physical gaps at speed", () => {
  const p = score("[531];=== | ~1= 1= | 2'===", { modes: [{scope:"single", bar:2, mode:"hold"}] });
  const r = plan(p, 2, 3, 2, "tap");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.events.map(e => e.t), [0,470,500,1000,1000,1040,1080]);
  assert.deepEqual(r.events.slice(0,2).map(e=>e.keys),["a","a"]);
  assert.deepEqual(plan(score("[12]=== | ~[12]==="),2,2,1).events.map(e=>e.keys), ["as","as"]);
  assert.ok(plan(score("1'(90)-- 0-- 0- 0=="),1,1,2,"tap").errors.length);
});
const client = "unit-test";
function prepare(project) {
  return { action:"load", client, project, mode:"hold", selected:["v"], first:1, last:1, speed:1, delay:0, loop:false };
}
test("engine transport never accepts AHK text, raw commands or unselected keys", () => {
  const p = score("1===", { title: "danger \nexit", comment:"shutdown" });
  const req = prepare(p);
  assert.equal(encodeLoad(1, req), "load 1 2000.000000 0 0 0.000000,down,a;2000.000000,up,a");
  for (const bad of [{delay:-1},{loop:"1"},{selected:["bad"]},{delay:"0\nstart"},{project:score("0===")}])
    assert.throws(() => encodeLoad(1, {...req,...bad}));
  const player = new Player();
  player.socket = { write() {} };
  player.command(req);
  assert.throws(() => player.command({...req,client:"another-client"}));
  assert.throws(() => player.command({client, action:"start", revision:0}));
  assert.throws(() => player.command({client, action:"send", revision:1}));
  player.command({client,action:"leave"});
  assert.equal(player.owner,"");
});
const hasAHK = [process.env.SCORE_AHK_V2, path.join(process.env.ProgramFiles || "", "AutoHotkey/v2/AutoHotkey64.exe")].some(p => p && fs.existsSync(p));
test("native AHK dry run: countdown, loop, losing focus, resume, hot swap and stop", {skip:!hasAHK}, async t => {
  const player = new Player();
  t.after(() => player.close());
  player.start(true);
  async function until(check) {
    for (let i=0;i<200;i++) {
      if (check()) return;
      await sleep(15);
    }
    assert.fail(player.state + " " + player.message + " at " + player.position);
  }
  const cmd = action => player.command({client,action,revision:player.revision});
  await until(() => player.state === "idle");
  player.command({...prepare(score("1===", {bpm:300})), delay:.2, loop:true});
  await until(()=>player.state==="ready");
  cmd("start");
  await until(()=>player.state==="countdown");
  await until(()=>player.state==="playing" && player.held===1);
  player.socket.write("blur " + player.revision + "\n");
  await until(()=>player.state==="focus");
  const pos = player.position;
  await sleep(130);
  assert.equal(player.position,pos);
  player.socket.write("focus " + player.revision + "\n");
  cmd("resume");
  await until(()=>player.state==="playing" && player.position>500);
  await until(()=>player.state==="playing" && player.position<350);
  cmd("pause");
  await until(()=>player.state==="paused");
  player.command(prepare(score("2 3 4 5")));
  await until(()=>player.state==="ready" && !player.held);
  cmd("start");
  await until(()=>player.state==="playing");
  cmd("stop");
  await until(()=>player.state==="ready" && !player.held);
  cmd("leave");
  await until(()=>player.state==="idle");
  player.setPhone(client);
  player.command(prepare(score("3===")));
  cmd("start");
  await until(()=>player.state==="target" && !player.held);
  player.socket.write("bind 0\n");
  await until(()=>player.bound);
  cmd("start");
  await until(()=>player.state==="playing" && player.held===1);
  player.socket.write("blur " + player.revision + "\n");
  await until(()=>player.state==="focus");
  assert.equal(player.held,1); // Paused notes are remembered for the next resume.
  cmd("resume");
  await sleep(80);
  assert.equal(player.state,"focus");
  player.socket.write("focus " + player.revision + "\n");
  cmd("resume");
  await until(()=>player.state==="playing");
  cmd("leave");
  player.setPhone("");
  await until(()=>player.state==="idle" && !player.bound);
});
test("native schedule cancels, skips delay at target and disarms on change or bad focus", {skip:!hasAHK}, async t => {
  const player = new Player();
  t.after(() => player.close());
  player.start(true);
  async function wait(state) {
    for (let i=0; i<240 && player.state!==state; i++) await sleep(20);
    assert.equal(player.state,state,player.message);
  }
  const cmd = action => player.command({client,action,revision:player.revision});
  function arm(seconds) {
    const d = new Date(Date.now()+seconds*1000);
    const stamp = [d.getFullYear(),d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds()].map(n=>String(n).padStart(2,"0")).join("");
    player.command({client,action:"schedule",revision:player.revision,at:Math.floor(d.getTime()/1000)*1000});
    return stamp;
  }
  await wait("idle");
  const request = {...prepare(score("1===")), delay:30};
  player.command(request);
  await wait("ready");
  assert.throws(() => cmd("schedule"), /本地时间/);
  const future = arm(60);
  await wait("scheduled");
  assert.equal(cmd("status").scheduled, future);
  cmd("stop");
  await wait("ready");
  arm(60); await wait("scheduled");
  player.command(request);
  await wait("ready");
  assert.equal(cmd("status").scheduled, undefined);
  assert.throws(() => arm(-3), /本地时间/);
  assert.equal(player.state,"ready");
  player.socket.write("blur "+player.revision+"\n");
  arm(2); await wait("scheduled"); await wait("target");
  assert.equal(player.held,0);
  player.socket.write("focus "+player.revision+"\n");
  arm(2); await wait("scheduled"); await wait("playing");
  // The first playing report precedes the note dispatch. Held keys arrive in the next report.
  for (let i=0; i<50 && !player.held; i++) await sleep(15);
  assert.equal(player.held,1);
  assert.throws(()=>arm(60));
  cmd("stop"); await wait("ready");
  player.setPhone(client);
  player.command(request); await wait("ready");
  assert.throws(()=>arm(60));
  await sleep(120);
  assert.equal(player.state,"ready");
});
test("stage selects bars, keeps the draft and range, reuses preview, returns to editor", async t => {
  const read = name => fs.readFileSync(path.join(__dirname,"..",name),"utf8");
  const dom = new JSDOM(read("index.html"), {url:"http://127.0.0.1:18761/#token=test",runScripts:"outside-only",pretendToBeVisual:true});
  const w=dom.window, d=w.document, $=id=>d.getElementById(id);
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
  t.after(()=>w.close());
  const commands=[];
  let revision=0;
  w.fetch=async (route,opt)=>{
    let data = {files:[]};
    if(route==="/api/player"){
      const body=JSON.parse(opt.body);
      commands.push(body);
      if(body.action==="load")revision++;
      data={revision,state:revision?"ready":"idle",position:0};
    }
    return {ok:true,json:async()=>data};
  };
  w.localStorage.setItem("score-studio.project.v1",JSON.stringify(score("// 开头\n1=== |\n// 副歌\n2=== | 3===")));
  for (const name of ["core.js","player.js","app.js"]) w.eval(read(name));
  const draft=d.querySelector(".voice-card textarea");
  draft.value=draft.value.replace("3===","4===");
  draft.dispatchEvent(new w.Event("input"));
  $("playTab").click();
  $("stageMarkers").lastChild.click();
  d.querySelectorAll(".measure")[1].dispatchEvent(new w.MouseEvent("click",{shiftKey:true}));
  await sleep(50);
  const loaded=commands.filter(c=>c.action==="load").at(-1);
  assert.equal(loaded.first,2);assert.equal(loaded.last,2);
  assert.ok(loaded.project.voices[0].source.endsWith("4==="));
  await sleep(400);
  $("stageSchedule").click();
  assert.equal($("scheduleDialog").open, true);
  assert.equal($("scheduleNodes").children.length, 24);
  assert.ok(Math.abs(Date.parse($("scheduleAt").value)-Date.now()) < 2000);
  $("scheduleArm").click();
  assert.match($("scheduleHelp").textContent, /晚于/);
  $("scheduleOffsets").firstElementChild.click();
  assert.ok(Math.abs(Date.parse($("scheduleAt").value)-Date.now()-30000)<2000);
  $("scheduleNodes").children[6].click();
  const when = Date.parse($("scheduleAt").value);
  assert.equal(when%5000,0);
  $("scheduleArm").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(commands.at(-1).action,"schedule");
  assert.equal(commands.at(-1).at,when);
  assert.equal($("scheduleDialog").open, false);
  assert.equal(commands.at(-1).revision,revision);
  $("editTab").click();
  await sleep(20);
  assert.equal(commands.at(-1).action,"leave");
  $("playTab").click();
  assert.equal($("playFrom").value,"2");assert.equal($("playTo").value,"2");
  $("editTab").click();
});
