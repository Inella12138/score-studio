"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const net = require("node:net"), { spawn } = require("node:child_process");
const core = require("../core");

function executable() {
  const paths = [process.env.SCORE_AHK_V2];
  for (const base of [process.env.ProgramFiles, path.join(process.env.LOCALAPPDATA || "", "Programs")]) {
    if (base) for (const bits of [64, 32]) paths.push(path.join(base, "AutoHotkey", "v2", "AutoHotkey" + bits + ".exe"));
  }
  return paths.find(p => p && path.isAbsolute(p) && fs.existsSync(p));
}

// Only numeric times, event types and piano letters cross the elevation boundary.
function encodeLoad(id, options) {
  const { project, selected, mode, first, last, speed, delay, loop } = options;
  if (!Number.isFinite(delay) || delay < 0 || delay > 60 || typeof loop !== "boolean") throw Error("演奏设置无效");
  let plan;
  if (options.playlist !== undefined) plan = core.makePlaylist(options);
  else {
    core.validateProject(project);
    if (!Array.isArray(selected) || selected.some(k => !project.voices.some(v => v.id === k))) throw Error("演奏设置无效");
    plan = core.makeEvents(project, core.compile(project), selected, mode, { first, last, speed });
  }
  if (plan.errors.length) throw Error(plan.errors[0].message);
  if (!plan.events.length) throw Error("这个区间没有可演奏的音符");
  const lines = plan.events.map(e => [e.t.toFixed(6), e.type, e.keys].join(","));
  const data = ["load", id, plan.duration.toFixed(6), Math.round(delay * 1000), +loop, lines.join(";")].join(" ");
  if (data.length > 16000000) throw Error("演奏数据过长，请缩短区间");
  return data;
}

class Player {
  constructor() {
    this.state = "offline";
    this.message = "演奏引擎未启动";
    this.revision = 0;
    this.owner = "";
    this.position = 0;
  }
  start(dry = false) {
    if (this.listener || this.socket) return;
    const exe = executable();
    if (!exe) { this.message = "未找到 AutoHotkey v2，请安装后重试"; return; }
    const key = crypto.randomBytes(24).toString("hex");
    const pipe = "\\\\.\\pipe\\score-studio-" + key;
    this.state = "connecting";
    this.message = "正在连接演奏引擎";
    const attempt = this.attempt = Symbol();
    const listener = this.listener = net.createServer(socket => {
      socket.on("error", () => socket.destroy());
      if (this.socket || this.listener !== listener) return socket.destroy();
      this.socket = socket;
      listener.close();
      this.listener = null;
      let buffer = "";
      socket.setEncoding("ascii");
      socket.on("data", chunk => {
        buffer += chunk;
        const rows = buffer.split("\n");
        buffer = rows.pop();
        for (const row of rows) {
          if (this.socket !== socket) return;
          if (row === "bound" || row === "unbound") { this.bound = row === "bound"; continue; }
          if (row === "denied") return this.close("已取消管理员授权，可继续编辑或重试");
          const m = /^(\d+) (idle|ready|scheduled|countdown|playing|paused|focus|target|finished|invalid) (-?\d+) (\d+)(?: (\d{14}))?$/.exec(row);
          if (!m || +m[1] !== this.revision || (m[2] === "idle" && this.owner)) continue;
          clearTimeout(this.timeout);
          if (this.state === "connecting" && this.phone) socket.write("enable 0\n");
          this.state = m[2];
          this.position = Number(m[3]);
          this.held = Number(m[4]);
          this.scheduled = m[5];
          this.message = "";
        }
        if (buffer.length > 256) socket.destroy();
      });
      socket.on("close", () => { if (socket === this.socket) this.close("演奏引擎已退出，可重新连接"); });
    });
    const fail = () => {
      if (this.attempt === attempt && this.state === "connecting")
        this.close("演奏引擎未响应，请确认 AutoHotkey v2 已安装并允许启动");
    };
    this.timeout = setTimeout(fail, 45000);
    listener.on("error", fail);
    listener.listen(pipe, () => {
      if (this.listener !== listener) return;
      const args = ["/ErrorStdOut", path.join(__dirname, "player.ahk"), key];
      if (dry) args.push("dry");
      const proc = spawn(exe, args, { windowsHide: true, stdio: "ignore" });
      proc.once("error", fail);
      proc.once("exit", code => { if (code && this.listener === listener) fail(); });
    });
  }
  close(message = "演奏引擎已关闭") {
    clearTimeout(this.timeout);
    this.attempt = null;
    this.listener?.close();
    this.listener = null;
    this.socket?.destroy();
    this.socket = null;
    this.owner = "";
    this.bound = false;
    this.revision = this.position = this.held = 0;
    this.state = "offline";
    this.message = message;
  }
  status(client) {
    return { state: this.state, message: this.message, position: this.position, revision: this.revision,
      ...(this.state === "scheduled" && { scheduled: this.scheduled }),
      phone: !!this.phone && this.owner === this.phone, busy: Boolean(this.owner && this.owner !== client) };
  }
  setPhone(client) {
    this.phone = client;
    this.bound = false;
    this.socket?.write((client ? "enable" : "disable") + " 0\n");
  }
  command(body) {
    const { action, client } = body;
    if (typeof client !== "string" || !/^[\w-]{8,80}$/.test(client)) throw Error("无效演奏会话");
    if (action === "status") return this.status(client);
    if (action === "retry") { this.start(); return this.status(client); }
    if (action === "leave" && this.owner !== client) return this.status(client);
    if (!this.socket || this.state === "connecting") throw Error("请等待引擎就绪");
    if (action === "load" && this.owner && this.owner !== client && body.takeOver !== true)
      throw Error("另一个窗口已接管演奏，请重新进入演奏模式");
    if (action === "load" || action === "leave") {
      const rev = this.revision + 1;
      const payload = action === "load" ? encodeLoad(rev, body) : null;
      this.revision = rev;
      this.owner = "";
      this.position = 0;
      this.state = "loading";
      this.socket.write("clear " + rev + "\n");
      if (action === "load") {
        this.owner = client;
        this.socket.write((this.phone === client ? "phone-" : "") + payload + "\n");
      }
    } else {
      if (!["start", "pause", "resume", "stop", "schedule"].includes(action)) throw Error("未知演奏指令");
      if (this.owner !== client || this.revision !== body.revision) throw Error("曲谱已切换，请重新进入演奏模式");
      if (action === "schedule" && (this.phone === client || !["ready","target","finished","scheduled"].includes(this.state)))
        throw Error("请在电脑上停止演奏后设置定时");
      if (action === "schedule") {
        const time = new Date(body.at);
        if (!Number.isSafeInteger(body.at) || !Number.isFinite(time.valueOf()) || body.at % 1000 ||
            time.getFullYear() > 9999 || body.at <= Date.now()) throw Error("请选择晚于现在的本地时间");
        const stamp = [time.getFullYear(), time.getMonth()+1, time.getDate(), time.getHours(), time.getMinutes(), time.getSeconds()]
          .map(n => String(n).padStart(2,"0")).join("");
        this.socket.write("schedule " + this.revision + " " + stamp + "\n");
        return this.status(client);
      }
      const prefix = this.phone === client && ["start","resume"].includes(action) ? "phone-" : "";
      this.socket.write(prefix + action + " " + this.revision + "\n");
    }
    return this.status(client);
  }
}
module.exports = { Player, encodeLoad };
