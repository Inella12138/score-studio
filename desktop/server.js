"use strict";
const http = require("node:http"), fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { Library } = require("./library"), github = require("./github");
const childProcess = require("node:child_process");
const { checkedPath } = require("./artifacts");
const { Player } = require("./player");
const { Remote } = require("./remote");
const ROOT = path.resolve(__dirname, "..");
function createServer(root = ROOT) {
  const library = new Library(root), token = crypto.randomBytes(32).toString("hex");
  const player = new Player();
  const remote = new Remote(library, player);
  const editorConnections = new Set();
  let shuttingDown = false;
  function notifyShutdown() {
    shuttingDown = true;
    remote.close();
    player.close();
    for (const response of editorConnections) response.end('{"shutdown":true}');
    editorConnections.clear();
  }
  const assets = { "/": ["index.html", "text/html"], "/index.html": ["index.html", "text/html"],
    "/catalog.js": ["catalog.js", "application/javascript"], "/catalog.css": ["catalog.css", "text/css"],
    "/pair.js": ["pair.js", "application/javascript"], "/pair.css": ["pair.css", "text/css"],
    "/player.js": ["player.js", "application/javascript"], "/player.css": ["player.css", "text/css"],
    "/mini.js": ["mini.js", "application/javascript"], "/playlist.js": ["playlist.js", "application/javascript"],
    "/app.js": ["app.js", "application/javascript"], "/core.js": ["core.js", "application/javascript"], "/style.css": ["style.css", "text/css"],
    "/assets/icon.png": ["assets/icon.png", "image/png"], "/explorer.css": ["explorer.css", "text/css"] };
  const server = http.createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json;charset=utf-8" }); res.end(JSON.stringify(body)); };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (req.headers.host !== `127.0.0.1:${server.address().port}`) return json(403, { error: "非法来源" });
    if (req.headers.origin && req.headers.origin !== origin) return json(403, { error: "非法来源" });
    try {
      const url = new URL(req.url, origin);
      if (assets[url.pathname] && req.method === "GET") {
        const [file, type] = assets[url.pathname]; res.setHeader("Content-Type", type + ";charset=utf-8");
        res.end(await fs.readFile(path.join(root, file))); return;
      }
      if (req.headers["x-score-token"] !== token) return json(403, { error: "请通过桌面应用重新打开编辑器" });
      if (url.pathname === "/api/lifecycle" && req.method === "GET") {
        if (shuttingDown) return json(200, { shutdown: true });
        res.writeHead(200, { "Content-Type": "application/json;charset=utf-8" });
        res.flushHeaders();
        editorConnections.add(res);
        const client = url.searchParams.get("client");
        res.on("close", () => {
          editorConnections.delete(res);
          // Closing an embedded WebView may skip pagehide. Disarm its own playback on disconnect.
          if (!shuttingDown && client && player.owner === client && player.phone !== client) {
            try { player.command({ action: "leave", client }); } catch { /* engine already disconnected */ }
          }
        });
        return;
      }
      let body = {};
      if (req.method === "POST") {
        let size = 0; const chunks = [];
        for await (const chunk of req) { size += chunk.length; if (size > 4 * 1024 * 1024 + 2000) throw new Error("请求过大"); chunks.push(chunk); }
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      }
      if (url.pathname === "/api/remote" && req.method === "POST" && !shuttingDown) return json(200, await remote.manage(body));
      if (url.pathname === "/api/player" && req.method === "POST" && !shuttingDown) return json(200, player.command(body));
      if (url.pathname === "/api/list" && req.method === "GET") {
        const { folders, sha, error } = await library.categoryFile().catch(e => ({ folders: [], error: e.message }));
        return json(200, { files: await library.list(), categories: { folders, sha, error }, repository: `${github.OWNER}/${github.REPO}` });
      }
      if (url.pathname === "/api/playlists" && req.method === "GET") return json(200, await library.playlists());
      if (url.pathname === "/api/playlists" && req.method === "POST") return json(200, await library.savePlaylists(body));
      if (url.pathname === "/api/categories" && req.method === "POST") return json(200, await library.changeCategories(body));
      if (url.pathname === "/api/read" && req.method === "GET") return json(200, await library.read(url.searchParams.get("name")));
      if (url.pathname === "/api/artifacts/export" && req.method === "POST") return json(200, await library.artifacts.export(body));
      if (url.pathname === "/api/artifacts/reveal" && req.method === "POST") {
        const { metadata } = await library.artifacts.read(body.name, body.id);
        const file = await checkedPath(root, path.join(root, metadata.relativePath));
        const helper = path.join(root, "bin", "ScoreFileReveal.exe");
        await new Promise((resolve, reject) => childProcess.execFile(helper, [file],
          { windowsHide: true, timeout: 15000 }, error => error ? reject(new Error(
            error.code === "ENOENT" ? "缺少文件定位组件，请使用完整桌面包；脚本仍在曲库中。" :
              `Windows 无法定位此文件，可复制完整路径到文件管理器中打开：${file}`)) : resolve()));
        return json(200, { revealed: true, id: metadata.id, fileName: metadata.fileName, relativePath: metadata.relativePath, absolutePath: file });
      }
      if (url.pathname === "/api/save" && req.method === "POST") return json(200, await library.save(body.name, body.project, body.expectedSha));
      if (url.pathname === "/api/update" && req.method === "POST") return json(200, await library.update(body.resolution));
      if (url.pathname === "/api/preview" && req.method === "POST") return json(200, await library.prepare(body.categoriesOnly === true));
      if (url.pathname === "/api/upload" && req.method === "POST") return json(200, await library.upload(body.id));
      if (url.pathname === "/api/login" && req.method === "POST") return json(200, await github.login());
      return json(404, { error: "未找到" });
    } catch (error) {
      json(400, { error: error.name === "TimeoutError" ? "网络超时，本地曲谱未被覆盖，请稍后重试" : error.message });
    }
  });
  server.requestTimeout = 300000;
  server.on("close", () => { remote.close(); player.close(); });
  return { server, library, token, notifyShutdown, player, remote };
}
if (require.main === module) {
  const { server, token, notifyShutdown, player } = createServer();
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    notifyShutdown();
    // Allow an editor that is still loading to receive the exit notification.
    setTimeout(() => {
      server.close(() => process.exit(0));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 500).unref();
    }, 1000);
  }
  process.stdin.setEncoding("utf8");
  let input = "";
  process.stdin.on("data", chunk => {
    input = (input + chunk).slice(-1024);
    if (input.split(/\r?\n/).includes("SHUTDOWN")) shutdown();
  });
  process.on("SIGTERM", shutdown);
  // Never start a second writable service on a random origin.
  server.on("error", () => { console.error("本地端口被占用，请关闭已启动的简谱工坊后重试。"); process.exitCode = 1; });
  server.listen(18761, "127.0.0.1", () => {
    player.start();
    console.log(`READY http://127.0.0.1:${server.address().port}/#token=${token}`);
  });
}
module.exports = { createServer };
