"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { JSDOM } = require("../.test-runtime/node_modules/jsdom");
const C = require("../core");
const { Library, gitSha } = require("./library");
const { createServer } = require("./server");
const { Player, encodeLoad } = require("./player");

const song = (title, bpm=300) => ({
  version:1, title, bpm, keys:C.DEFAULT_KEYS, meter:"4/4", gap:40, tempos:[], lengths:[],
  voices:[{id:"a", name:"测试", source:"1==="}]
});
function temp(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"ss-list-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}
async function wait(check) {
  for(let i=0;i<200;i++) { if(check()) return; await sleep(20); }
  assert.fail(String(check));
}
test("dotted title survives local save, category assignment and simulated sync, playlists stay local", async t=>{
  const name="打开2.0.score.json", root=temp(t), lib=new Library(root);
  await lib.save(name,song("打开2.0"),null);
  await lib.changeCategories({action:"create",name:"流行",files:[name],expectedSha:null});
  const data=await lib.syncFiles(), blobs=new Map(data.map(f=>[gitSha(f.data), f.data]));
  const other = new Library(temp(t), {
    snapshot:async()=>({files:data.map(f=>({path:"scores/"+f.name,sha:gitSha(f.data)}))}),
    blob:async sha=>blobs.get(sha)
  });
  await other.update();
  assert.equal((await other.read(name)).project.title,"打开2.0");
  assert.deepEqual((await other.categoryFile()).folders[0].scores,[name]);
  const lists=[{name:"我的",files:[name,name],interval:0}];
  await lib.savePlaylists({lists,expectedSha:null});
  assert.deepEqual((await new Library(root).playlists()).lists,lists);
  assert.equal((await lib.syncFiles()).length,2);
  await assert.rejects(lib.savePlaylists({lists:[],expectedSha:null}),/其他窗口/);
  await assert.rejects(lib.savePlaylists({lists:[{...lists[0],files:["../x.score.json"]}],expectedSha:(await lib.playlists()).sha}));
});
test("playlist uses precise track boundaries, releases keys before next song, preserves rests and loops",()=>{
  const a={...song("打开2.0"),modes:[{bar:1,scope:"single",mode:"hold"}]};
  const b=song("第二首",120);
  const opts={playlist:[a,b],speed:2,interval:0,delay:3,loop:false};
  assert.equal(encodeLoad(7,opts),"load 7 1400.000000 3000 0 0.000000,down,a;400.000000,up,a;400.000000,tap,a");
  b.voices[0].source="0= 1=";
  const plan=C.makePlaylist({...opts,interval:2,loop:true});
  assert.equal(plan.tracks[1].start,2400);
  assert.equal(plan.events.at(-1).t,2900);
  assert.equal(plan.duration,5400);
  for(const interval of [-1,61,"3",NaN]) assert.throws(()=>encodeLoad(1,{...opts,interval}));
  b.voices[0].source="0===";
  assert.throws(()=>encodeLoad(1,opts),/第 2 首《第二首》/);
});
const hasAHK = [process.env.SCORE_AHK_V2,path.join(process.env.ProgramFiles || "", "AutoHotkey/v2/AutoHotkey64.exe")].some(p=>p && fs.existsSync(p));
test("native AHK dry run stays pinned during gap, resumes into second song and stops the whole list",{skip:!hasAHK},async t=>{
  const p = new Player(), client = "list-test";
  t.after(()=>p.close());
  p.start(true);
  await wait(()=>p.state==="idle");
  const a={...song("测试"),modes:[{bar:1,scope:"single",mode:"hold"}]};
  p.command({action:"load",client,playlist:[a,a],interval:0.8,delay:0,speed:1,loop:false});
  const cmd=action=>p.command({action,client,revision:p.revision});
  await wait(()=>p.state==="ready");
  cmd("start");
  await wait(()=>p.state==="playing" && p.held===1);
  await wait(()=>p.position>820 && !p.held);
  p.socket.write("blur "+p.revision+"\n");
  await wait(()=>p.state==="focus");
  const locked=p.position;
  await sleep(850);
  assert.equal(p.position,locked);
  p.socket.write("focus "+p.revision+"\n");
  cmd("resume");
  await wait(()=>p.position>=1600 && p.held===1);
  cmd("stop");
  await wait(()=>p.state==="ready" && !p.position && !p.held);
});
test("desktop builds a playlist from saved songs, switches the preview and restores the editing draft",async t=>{
  const {server,token,library,player}=createServer(temp(t));
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const base="http://127.0.0.1:"+server.address().port;
  const read=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");
  const dom=new JSDOM(read("index.html"),{url:base+"/#token="+token,runScripts:"outside-only",pretendToBeVisual:true});
  const w=dom.window,d=w.document,$=id=>d.getElementById(id);
  t.after(()=>{w.close();server.closeAllConnections();server.close();});
  for(const title of ["打开2.0","第二首"]) await library.save(title+".score.json",song(title),null);
  let state="idle",position=0,revision=0,loads=[];
  player.command=body=>{
    if(body.action==="load"){loads.push(body);revision++;state="ready";}
    if(body.action==="leave")state="idle";
    return {state,position,revision};
  };
  w.fetch=(route,opts)=>fetch(base+route,opts);
  w.confirm=()=>true;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event("close"));};
  w.localStorage.setItem("score-studio.project.v1",JSON.stringify(song("草稿")));
  for(const f of ["catalog.js","core.js","playlist.js","player.js","app.js"]) w.eval(read(f));
  $("playTab").click();
  await wait(()=>loads.length);
  $("playlistOpen").click();
  await wait(()=>$("playlistSongs").children.length===2);
  $("playlistSearch").value="2.0";
  $("playlistSearch").dispatchEvent(new w.Event("input"));
  $("playlistSongs").firstChild.click();
  $("playlistSearch").value="";
  $("playlistSearch").dispatchEvent(new w.Event("input"));
  $("playlistBatch").click();
  $("playlistOrder").lastChild.querySelector("button").click();
  $("playlistGap").value="0.5";
  $("playlistLoad").click();
  await wait(()=>loads.at(-1).playlist);
  assert.equal(loads.at(-1).playlist[0].title,"第二首");
  assert.equal($("songHeading").textContent,"第二首");
  state="playing";position=1000;
  await wait(()=>$("engineState").textContent.includes("曲间"));
  position=1400;
  await wait(()=>$("songHeading").textContent==="打开2.0");
  assert.equal($("playClock").textContent,"0:00");
  assert.equal(loads.filter(l=>l.playlist).length,1);
  assert.equal((await library.playlists()).lists[0].files[1],"打开2.0.score.json");
  $("playlistExit").click();
  await wait(()=>loads.at(-1).project?.title==="草稿");
  assert.equal($("songHeading").textContent,"草稿");
  assert.equal($("title").value,"草稿");
  $("editTab").click();
  $("catalogTab").click();
  await wait(()=>$("catalog").open && $("catRows").children.length===2);
  $("catAll").click();
  assert.equal($("catPlaylist").textContent,"连弹所选");
  $("catPlaylist").click();
  await wait(()=>!$("playlistFields").disabled && $("playlistOrder").children.length===2);
  assert.equal($("playlistPick").value,"-1");
  $("playlistLoad").click();
  await wait(()=>loads.filter(l=>l.playlist).length===2);
  assert.equal($("catalog").open,false);
  assert.equal($("playlistDialog").open,false);
  assert.ok(d.body.classList.contains("playing-list"));
  assert.equal($("title").value,"草稿");
});
