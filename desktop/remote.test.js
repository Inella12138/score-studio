"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Remote } = require("./remote");
const { Player } = require("./player");
const C = require("../core");

async function fixture(t) {
  const player = new Player(), log = [];
  player.state = "idle";
  player.socket = { write:line=>log.push(line.trim()) };
  const project = {version:1,title:"练习",bpm:90,meter:"4/4",gap:40,keys:C.DEFAULT_KEYS,
    tempos:[],lengths:[],voices:[{name:"高声部",id:"v",source:"// 主歌\n1=== | 0==="}]};
  const library = {
    root:path.resolve(__dirname,".."),
    list:async()=>[{name:"private.score.json",title:project.title,valid:true,sha:"v1",voiceNames:["高声部"],bars:2,bpm:90}],
    read:async name=>{
      assert.equal(name,"private.score.json");
      return {project,sha:"v1"};
    }
  };
  const address = "127.0.0.1";
  const remote = new Remote(library,player,()=>[{address,name:"test",netmask:"255.0.0.0"}],0);
  t.after(()=>remote.close());
  assert.equal(remote.describe().enabled,false);
  await assert.rejects(remote.manage({action:"open",address:"0.0.0.0"}));
  const {origin,pin,qr} = await remote.manage({action:"open",address});
  assert.match(qr,/^data:image\//);
  async function post(url,body={},ticket="",expected=200,headers={}) {
    const res = await fetch(origin+"/"+url,{method:"POST",body:JSON.stringify(body),
      headers:{"Content-Type":"application/json","X-Remote-Token":ticket,...headers}});
    const json = await res.json();
    assert.equal(res.status,expected,JSON.stringify(json).slice(0,180));
    return json;
  }
  async function connect() {
    const {ticket,number} = await post("pair",{code:remote.describe().pin});
    await post("library",{},ticket,401);
    assert.deepEqual(await post("check",{},ticket),{waiting:true,number});
    assert.equal(remote.describe().pending.number,number);
    await assert.rejects(remote.manage({action:"approve",number:"bad"}));
    await remote.manage({action:"approve",number});
    assert.notEqual(ticket,player.phone);
    return ticket;
  }
  return {post,connect,remote,origin,pin,player,log,library};
}

test("remote only exposes phone assets and requires desktop confirmation",async t=>{
  const {origin,pin,remote,post,connect} = await fixture(t);
  for (const url of ["/","/phone.js","/phone.css","/icon.png"])
    assert.equal((await fetch(origin+url)).status,200);
  for (const url of ["/api/remote","/core.js","/desktop/player.ahk","/scores/private.score.json"])
    assert.equal((await fetch(origin+url)).status,404);
  await post("pair",{code:pin},"",403,{Origin:"http://other.invalid"});
  await post("control",{action:"stop"},"",401);
  const req = await post("pair",{code:pin});
  await remote.manage({action:"reject"});
  await post("check",{},req.ticket,401);
  const ticket = await connect();
  await post("pair",{code:pin},"",403);
  await post("api/save",{},ticket,404);
  await post("disconnect",{},ticket);
  await post("status",{},ticket,401);
  await remote.manage({action:"off"});
  assert.equal(remote.describe().enabled,false);
  assert.equal(remote.server,null);
});

test("pair codes have a retry limit and both pairing steps expire",async t=>{
  const {post,pin,remote} = await fixture(t);
  for(let i=0;i<6;i++) await post("pair",{code:"000000"},"",403);
  await post("pair",{code:pin},"",403);
  await remote.manage({action:"refresh"});
  remote.offer.until = 0;
  await post("pair",{code:remote.offer.pin},"",403);
  const state = await remote.manage({action:"refresh"});
  const req = await post("pair",{code:state.pin});
  remote.pending.until = 0;
  await assert.rejects(remote.manage({action:"approve",number:req.number}));
  await post("check",{},req.ticket,401);
});

test("remote plays only saved revisions, preserves playback on invalid changes and stops on revoke",async t=>{
  const {post,connect,remote,player,log,library} = await fixture(t);
  const ticket = await connect();
  const list = await post("library",{},ticket);
  assert.ok(!JSON.stringify(list).includes("private.score.json"));
  const {id} = list.songs[0];
  await post("score",{id:"private.score.json"},ticket,404);
  const score = await post("score",{id},ticket);
  assert.equal(score.bars[0].section,"主歌");
  assert.equal(score.keys,undefined);
  assert.equal(score.source,undefined);
  const cmd = {id,sha:score.sha,action:"play",revision:0,first:1,last:1,mode:"hold",parts:[0],delay:0,loop:true,speed:1};
  await post("control",{...cmd,project:{}},ticket,400);
  await post("control",{...cmd,parts:[-1]},ticket,400);
  await post("control",{...cmd,sha:"stale"},ticket,409);
  await post("control",{action:"send",revision:0},ticket,409);
  assert.deepEqual(log,["enable 0"]);
  const r = await post("control",cmd,ticket);
  assert.equal(r.current.title,"练习");
  assert.equal(log.at(-1),"phone-start 1");
  await post("control",cmd,ticket,409);
  await post("control",{...cmd,revision:1,first:2,last:2},ticket,400);
  assert.equal(player.revision,1);
  assert.equal(log.at(-1),"phone-start 1");
  for (const action of ["pause","resume","stop"]) await post("control",{action,revision:1},ticket);
  assert.deepEqual(log.slice(-3),["pause 1","phone-resume 1","stop 1"]);
  const read = library.read;
  library.read = async name=>({...await read(name),sha:"newer"});
  await post("control",{...cmd,revision:1},ticket,409);
  await remote.manage({action:"revoke"});
  assert.deepEqual(log.slice(-2),["clear 2","disable 0"]);
  assert.equal(player.owner,"");
  await post("library",{},ticket,401);
});
