"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { JSDOM } = require("../.test-runtime/node_modules/jsdom");

test("mini player follows actual bar time, chosen range, tempo, voices, pause and teardown", t => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const dom = new JSDOM(read("index.html"), {url:"http://127.0.0.1:18761/",runScripts:"outside-only"});
  const w=dom.window, $=id=>w.document.getElementById(id);
  t.after(()=>w.close());
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.eval(read("core.js")); w.eval(read("mini.js"));
  assert.equal(w.ScoreMini({}), null);
  const words=[], frames=[], messages=[];
  const ctx=new Proxy({measureText:s=>({width:s.length*7}),fillText:s=>words.push(s)},
    {get:(o,k)=>o[k]||(()=>{})});
  w.HTMLCanvasElement.prototype.getContext=()=>ctx;
  w.HTMLCanvasElement.prototype.toDataURL=function(){
    frames.push([this.width,this.height]); return "data:image/png;base64,frame";
  };
  let pulse, ticks=0;
  w.chrome={webview:{addEventListener:(name,cb)=>{pulse=cb;},postMessage:m=>messages.push(m)}};
  const project={version:1,title:"演奏测试",bpm:120,meter:"4/4",keys:w.ScoreCore.DEFAULT_KEYS,gap:40,
    tempos:[{bar:3,bpm:60}],lengths:[],voices:[
      {id:"a",name:"人声部",source:"0=== | 0=== | [1 3 5] 3 4 5"},
      {id:"b",name:"低声部",source:"19=== | 29=== | 39==="}]};
  const compiled=w.ScoreCore.compile(project);
  assert.equal(compiled.errors.length,0);
  const mini=w.ScoreMini({$,current:()=>({project,compiled}),clock:ms=>String(ms),pulse:()=>ticks++,
    settings:()=>({first:2,last:3,speed:2,selected:["a","b"]})});
  mini.manual();
  mini.update({state:"countdown"});
  assert.equal(messages.at(-1),"mini:1:1:frame");
  assert.deepEqual(frames.at(-1),[500,55]);
  $("miniSettings").click(); $("miniMode").value="score"; $("miniPosition").value="4"; $("miniSize").value="680";
  $("miniSave").click();
  assert.equal(messages.at(-1),"mini:4:0:frame");
  assert.equal(frames.at(-1)[0],680);
  assert.ok(frames.at(-1)[1]>100);
  assert.ok(words.includes("演奏测试  ·  低声部"));
  words.length=0;
  mini.update({state:"playing",position:1250});
  assert.ok(words.includes("第 3 小节"));
  assert.ok(words.includes("1250 / 3000"));
  assert.ok(words.includes("演奏测试  ·  人声部"));
  $("miniSettings").click(); $("miniVoice").value="b"; $("miniSave").click();
  assert.ok(words.includes("演奏测试  ·  低声部"));
  mini.update({state:"paused",position:1250});
  assert.ok(words.includes("已暂停"));
  pulse({data:"mini-pulse"}); assert.equal(ticks,1);
  w.document.hasFocus=()=>true;
  mini.update({state:"paused",position:1250});
  assert.equal(messages.at(-1),"mini-hide");
  mini.update({state:"playing",position:1250});
  assert.equal(messages.at(-1),"mini:4:0:frame");
  mini.update({state:"finished"});
  assert.equal(messages.at(-1),"mini-hide");
  const count=messages.length;
  $("miniSettings").click(); $("miniMode").value="off"; $("miniSave").click();
  mini.manual();mini.update({state:"playing",position:100});
  pulse({data:"mini-pulse"});
  assert.equal(ticks,1);
  assert.equal(messages.length,count);
});
