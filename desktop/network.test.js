"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const github = require("./github"), fs = require("node:fs"), { JSDOM } = require("../.test-runtime/node_modules/jsdom");
test("GitHub transport failures and anonymous rate limits have distinct useful messages", async t => {
  const previous = global.fetch; t.after(() => { global.fetch = previous; });
  global.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(() => github.api("/test"), /本地服务正常.*无法连接 GitHub/);
  global.fetch = async () => ({ ok: false, status: 403, headers: new Headers({ "x-ratelimit-remaining": "0" }) });
  await assert.rejects(() => github.api("/test"), e => e.rateLimited && /请求次数已达上限/.test(e.message));
  global.fetch = async () => new Response(null, { status: 429, headers: { "retry-after": "120" } });
  await assert.rejects(() => github.api("/test"), /本机时间 .* 后重试/);
  global.fetch = async () => { const error = new Error("timeout"); error.name = "TimeoutError"; throw error; };
  await assert.rejects(() => github.api("/test"), /连接 GitHub 超时/);
});
test("public downloads read only top-level scores, reuse validated data on 304 and reject bad CRC", async t => {
  const { crc32, deflateRawSync } = require("node:zlib");
  const { gitSha } = require("./library");
  const old = global.fetch; t.after(() => { global.fetch = old; });
  const name = Buffer.from("score-studio-main/scores/琴谱.score.json");
  const data = Buffer.from('{"title":"琴谱"}'), packed = deflateRawSync(data);
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + packed.length, 16);
  end.writeUInt16LE(40, 20);
  let requests = 0;
  global.fetch = async (url, options) => {
    if (url.startsWith("https://api.github.com/")) return new Response(null, { status: 429 });
    assert.equal(new URL(url).hostname, "codeload.github.com");
    assert.ok(!options.headers.Authorization);
    if (++requests === 2) {
      assert.equal(options.headers["If-None-Match"], '"one"');
      return new Response(null, { status: 304 });
    }
    const bytes = Buffer.concat([local, name, packed, central, name, end, Buffer.from("a".repeat(40))]);
    return new Response(bytes, { headers: { etag: '"one"' } });
  };
  const snap = await github.snapshot();
  assert.equal(snap.files[0].path, "scores/琴谱.score.json");
  assert.equal(snap.files[0].sha, gitSha(data));
  assert.deepEqual(await github.blob(snap.files[0].sha), data);
  assert.deepEqual(await github.snapshot(), snap);
  central.writeUInt32LE(0, 16);
  await assert.rejects(github.snapshot(), /请求次数已达上限/);
  assert.equal(requests, 3);
});
test("desktop explains that the local service disconnected instead of displaying Failed to fetch", async t => {
  const dom = new JSDOM(fs.readFileSync(`${__dirname}/../index.html`, "utf8"), { url: "http://127.0.0.1:18761/#token=test", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.fetch = async () => { throw new TypeError("Failed to fetch"); };
  w.eval(fs.readFileSync(`${__dirname}/../core.js`, "utf8")); w.eval(fs.readFileSync(`${__dirname}/../app.js`, "utf8"));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(d.getElementById("homeStatus").textContent, /无法连接本地曲库服务/);
  d.getElementById("updateLibrary").click(); await new Promise(resolve => setImmediate(resolve));
  assert.match(d.getElementById("libraryStatus").textContent, /重新运行 ScoreStudio.exe/);
  assert.ok(!d.getElementById("libraryStatus").textContent.includes("Failed to fetch"));
});
