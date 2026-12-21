"use strict";
const http = require("node:http"), os = require("node:os"), path = require("node:path");
const fs = require("node:fs/promises"), crypto = require("node:crypto"), net = require("node:net");
const C = require("../core"), qrcode = require("./vendor/qrcode");
const token = () => crypto.randomBytes(24).toString("base64url");
const digits = () => crypto.randomInt(100000, 1000000).toString();
const ipNumber = addr => addr.split(".").reduce((val, octet) => (val << 8) + Number(octet), 0);
function interfaces() {
  const list = [];
  for (const [name, rows] of Object.entries(os.networkInterfaces())) {
    for (const {address, netmask, family, internal} of rows) {
      if (family !== "IPv4" || internal || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) continue;
      list.push({ name, address, netmask });
    }
  }
  const rank = r => /virtual|vmware|docker|vethernet|vpn|wsl|tun|虚拟/i.test(r.name) ? 2 : /wi-fi|wlan|ethernet|无线|以太网/i.test(r.name) ? 0 : 1;
  return list.sort((a,b) => rank(a) - rank(b));
}
const files = new Map([
  ["/", ["phone.html","text/html"]], ["/phone.js",["phone.js","application/javascript"]],
  ["/phone.css",["phone.css","text/css"]], ["/icon.png",["assets/icon.png","image/png"]]
]);
class RemoteError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireThat(ok, code, msg) { if (!ok) throw new RemoteError(code, msg); }
function scoreView(project) {
  const c = C.compile(project);
  requireThat(!c.errors.length, 409, "曲谱校验未通过，请先在电脑上修正");
  const sections = new Map();
  for (const v of project.voices) {
    let n = 1;
    for (const line of v.source.split("\n")) {
      const [bar, comment] = line.split("//");
      if (!bar.trim() && comment?.trim() && !sections.has(n)) sections.set(n, comment.trim().slice(0,64));
      n += (bar.match(/\|/g) || []).length;
    }
  }
  // Only notation is shared. Keep the key map, original files and script data on the computer.
  return {
    title: project.title, bpm: project.bpm, meter: project.meter, total: c.totalMs,
    voices: project.voices.map(v=>v.name), mode:project.exportMode === "hold" ? "hold" : "tap",
    bars: c.bars.map((bar,i)=>({
      ms:bar.ms, bpm:bar.bpm, beats:bar.duration, section:sections.get(i+1),
      parts:c.voices.map(v=>v.branchBars[i].map(lane=>lane.map(n=>({
        at:n.start-bar.beat, len:n.duration, notes:n.pitches.map(p=>[p.degree,p.octave]), tie:n.tie||undefined,
        lines:C.beamDepth(n), dots:n.dots||undefined, mark:n.ornament==="wave"?"∿":n.ornament==="arp"?"↗":n.tupletPart===1?"3":undefined,
        grace:n.grace?.length?n.grace.map(p=>p.degree).join(""):undefined
      }))))
    }))
  };
}
class Remote {
  constructor(library, player, networks = interfaces, port = 18762) {
    this.library = library;
    this.player = player;
    this.networks = networks;
    this.port = port;
    this.client = "phone-" + token();
    this.songs = new Map();
    this.server = null;
  }
  describe() {
    const state = { networks:this.networks(), enabled:!!this.origin, origin:this.origin,
      online:!!this.session, pending:this.pending && Date.now()<this.pending.until ?
        { number:this.pending.number, address:this.pending.address } : undefined };
    if (this.session) {
      state.address = this.session.address;
      state.active = Date.now() - this.session.last < 6000;
      state.bound = !!this.player.bound;
      state.song = this.player.owner === this.client ? this.current?.title : "";
    } else if (this.origin && this.offer) {
      state.expires = this.offer.until;
      if (Date.now()<this.offer.until) {
        state.pin = this.offer.pin;
        state.qr = this.offer.qr;
      }
    }
    return state;
  }
  renew() {
    this.pending = null;
    const secret = token(), qr = qrcode(0,"M");
    qr.addData(this.origin + "/#pair=" + secret);
    qr.make();
    this.offer = { secret, qr:qr.createDataURL(6), pin:digits(), until:Date.now()+120000, attempts:0 };
  }
  async manage({action, address, number}) {
    switch(action) {
      case "status": break;
      case "off": this.close(); break;
      case "open": {
        if (this.server) throw Error("遥控已开启，请先关闭后再切换网络");
        const nic = this.networks().find(n=>n.address===address);
        if (!nic) throw Error("请选择当前局域网的 IPv4 地址");
        this.nic = nic;
        const server = this.server = http.createServer((req,res)=>this.serve(req,res));
        server.requestTimeout = 10000;
        server.headersTimeout = 8000;
        server.maxConnections = 20;
        await new Promise((ok,fail)=>{
          server.once("error", err=>{
            if (this.server === server) this.close();
            fail(Error(err.code === "EADDRINUSE" ? "遥控端口已被占用" : "无法开启遥控，请检查网卡"));
          });
          server.listen(this.port,address,ok);
        });
        if (server !== this.server) throw Error("连接已取消");
        this.origin = "http://" + address + ":" + server.address().port;
        this.renew();
        break;
      }
      case "approve":
        if (!this.pending || number !== this.pending.number || Date.now() >= this.pending.until)
          throw Error("请求已过期，请重新扫码");
        this.session = { secret:this.pending.secret, address:this.pending.address, last:Date.now() };
        this.pending = this.offer = null;
        this.player.setPhone(this.client);
        break;
      case "reject":
      case "refresh":
        if (!this.origin || this.session) throw Error("请先开启配对");
        this.renew();
        break;
      case "revoke":
        if (!this.origin) throw Error("遥控未开启");
        this.revoke();
        this.renew();
        break;
      default: throw Error("未知配对操作");
    }
    return this.describe();
  }
  revoke() {
    this.session = this.pending = this.offer = this.current = null;
    this.songs.clear();
    if (this.player.owner === this.client) this.player.command({action:"leave",client:this.client});
    if (this.player.phone === this.client) this.player.setPhone("");
  }
  close() {
    this.revoke();
    this.origin = "";
    const old = this.server;
    this.server = null;
    old?.close();
    old?.closeAllConnections();
  }
  status() {
    const p = this.player.status(this.client);
    return { ...p, bound:!!this.player.bound, current:p.phone ? this.current : null };
  }
  async catalog(session) {
    if (!this.catalogJob) {
      this.catalogJob = this.library.list().finally(()=>{ this.catalogJob = null; });
    }
    const rows = await this.catalogJob;
    requireThat(this.session===session,401,"授权已结束");
    const byName = new Map(Array.from(this.songs,([id,s])=>[s.name,id]));
    this.songs.clear();
    return rows.filter(s=>s.valid).map(s=>{
      const id = byName.get(s.name) || token();
      this.songs.set(id,{name:s.name,sha:s.sha});
      return {id,title:s.title,bars:s.bars,bpm:s.bpm,voices:s.voiceNames,invalid:!!s.errorCount};
    });
  }
  async read(id,session) {
    const song = this.songs.get(id);
    requireThat(song,404,"曲库有变化，请刷新");
    const entry = await this.library.read(song.name);
    requireThat(session === this.session,401,"授权已结束");
    requireThat(entry.sha === song.sha,409,"曲谱已更新，请刷新曲库");
    return entry;
  }
  async request(route, b, req) {
    const now = Date.now(), address = req.socket.remoteAddress;
    if (route === "/pair") {
      const o = this.offer;
      requireThat(o && now<o.until && o.attempts<6,403,"配对码已过期，请在电脑上刷新");
      requireThat(!this.pending || now>=this.pending.until,409,"请在电脑上处理待确认的配对");
      o.attempts++;
      requireThat(b.code === o.secret || b.code === o.pin,403,"配对码不正确");
      this.pending = { number:digits(), secret:token(), until:now+60000, address };
      return {number:this.pending.number,ticket:this.pending.secret};
    }
    const auth = req.headers["x-remote-token"];
    if (route === "/check" && this.pending && now<this.pending.until && auth===this.pending.secret)
      return {waiting:true,number:this.pending.number};
    const session = this.session;
    requireThat(session && auth === session.secret,401,"配对已失效，请重新扫码");
    session.last = now;
    if (route === "/check" || route === "/status") return this.status();
    if (route === "/library") return {songs:await this.catalog(session)};
    if (route === "/score") {
      const {project,sha} = await this.read(b.id,session);
      return {...scoreView(project),sha};
    }
    if (route === "/disconnect") { this.revoke(); this.renew(); return {}; }
    requireThat(route === "/control",404,"没有此功能");
    const { action, revision } = b;
    const fields = action === "play" ? ["action","revision","id","sha","mode","first","last","speed","delay","loop","parts"] : ["action","revision"];
    requireThat(Object.keys(b).every(k=>fields.includes(k)),400,"演奏参数无效");
    const check = () => requireThat(revision === this.player.revision,409,"演奏已变更，请重试");
    check();
    if (action === "play") {
      const {project,sha} = await this.read(b.id,session);
      check();
      requireThat(sha === b.sha,409,"曲谱已更新，请重新选曲");
      const { mode, first, last, speed, delay, loop, parts } = b;
      requireThat(Array.isArray(parts) && parts.length>0 && parts.length<=project.voices.length &&
        new Set(parts).size===parts.length && ["hold","tap"].includes(mode) &&
        parts.every(i=>Number.isInteger(i) && i>=0 && i<project.voices.length) &&
        Number.isInteger(first) && Number.isInteger(last) && Number.isFinite(speed),400,"请选择声部和演奏区间");
      const selected = parts.map(i=>project.voices[i].id);
      const params = {mode,first,last,speed,delay,loop};
      let next;
      try {
        next = this.player.command({ action:"load",client:this.client,takeOver:true,project,selected,...params });
      } catch(e) { throw new RemoteError(400,e.message); }
      this.current = { id:b.id,sha,title:project.title,parts,...params };
      this.player.command({ action:"start",client:this.client,revision:next.revision });
    } else {
      requireThat(["stop","pause","resume"].includes(action) && this.player.owner===this.client,409,"请先在手机上选择演奏曲目");
      this.player.command({ action,client:this.client,revision });
    }
    return this.status();
  }
  async serve(req,res) {
    const json = (status, data) => {
      if (!res.destroyed) res.writeHead(status,{"Content-Type":"application/json;charset=utf-8"}).end(JSON.stringify(data));
    };
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const remote = req.socket.remoteAddress;
      requireThat(this.origin && net.isIPv4(remote) && ((ipNumber(remote)^ipNumber(this.nic.address)) & ipNumber(this.nic.netmask))===0,403,"仅允许同一子网");
      requireThat("http://"+req.headers.host===this.origin && (!req.headers.origin || req.headers.origin===this.origin),403,"来源无效");
      if (req.method==="GET" && files.has(req.url)) {
        const [name,mime] = files.get(req.url);
        const content = await fs.readFile(path.join(this.library.root,name));
        res.writeHead(200,{"Content-Type":mime+";charset=utf-8"}).end(content);
        return;
      }
      requireThat(req.method==="POST" && /^\/(pair|check|library|status|score|disconnect|control)$/.test(req.url),404,"没有此功能");
      requireThat(/^application\/json\b/i.test(req.headers["content-type"]||""),415,"请求格式无效");
      const chunks = [];
      let length=0;
      for await (const chunk of req) {
        length+=chunk.length;
        requireThat(length<=8192,413,"请求过大");
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requireThat(body && typeof body==="object" && !Array.isArray(body),400,"请求格式无效");
      const result = await this.request(req.url,body,req);
      json(200,result);
    } catch(e) {
      json(e.status||400,{error:e instanceof RemoteError ? e.message : "操作失败，请检查曲谱、演奏区间和电脑上的引擎状态"});
    }
  }
}
module.exports = { Remote, interfaces, scoreView };
