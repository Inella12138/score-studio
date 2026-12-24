"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const crypto = require("node:crypto"), childProcess = require("node:child_process");
const C = require("../core"), { Library } = require("./library"), { createServer } = require("./server");
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "score-artifacts-"));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith("score-artifacts-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  const library = new Library(root, { snapshot() { throw new Error("Remote access forbidden"); } });
  const project = { version: 1, title: "本地曲目", bpm: 120, meter: "4/4", gap: 40, keys: C.DEFAULT_KEYS.slice(),
    tempos: [], lengths: [], voices: [{ id: "lead", name: "旋律", source: "1 2 3 4" }, { id: "bass", name: "低音", source: "19===" }] };
  const saved = await library.save("song.score.json", project);
  return { root, library, project, request: { name: saved.name, expectedSha: saved.sha, project, selected: ["bass", "lead"], mode: "tap", options: { schedule: "", startDelay: 2 } } };
}
test("exports standalone scripts using core ordering and score voice order", async t => {
  const { root, library, project, request } = await fixture(t);
  for (const mode of ["tap", "hold"]) {
    const result = await library.artifacts.export({ ...request, mode, script: "malicious raw script" });
    const expected = "\uFEFF" + C.ahk(project, C.makeEvents(project, C.compile(project), request.selected, mode), request.options);
    assert.equal(result.script, expected);
    assert.deepEqual(result.metadata.voiceNames, ["旋律", "低音"]);
    assert.equal(result.metadata.size, Buffer.byteLength(expected));
    assert.equal(result.metadata.stale, undefined);
    const dir = path.join(root, "scores", "song.exports");
    assert.match(result.metadata.fileName, new RegExp(`^本地曲目-旋律\\+低音-${mode}-${result.metadata.id.slice(0, 8)}\\.ahk$`));
    assert.equal(result.metadata.location, "scores");
    assert.equal(result.metadata.relativePath, `scores/song.exports/${result.metadata.fileName}`);
    assert.equal(result.metadata.absolutePath, path.join(dir, result.metadata.fileName));
    assert.deepEqual((await fs.readFile(path.join(dir, result.metadata.fileName))).subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
    assert.equal(await fs.readFile(path.join(dir, result.metadata.fileName), "utf8"), expected);
    const read = await library.artifacts.read(request.name, result.metadata.id);
    assert.equal(read.script, expected);
  }
  await library.artifacts.export(request);
  const names = await fs.readdir(library.artifacts.directory(request.name));
  assert.equal(names.length, 3);
  assert.ok(names.every(f => f.endsWith(".ahk")));
});
test("desktop saves comments in scores while exporting only musical content", async t => {
  const { root, library, project, request } = await fixture(t);
  const annotated = { ...project, voices: project.voices.map(v => ({
    ...v, source: `// 保存此备注 | [999] &\n${v.source} // 结束 |`
  })) };
  const saved = await library.save(request.name, annotated, request.expectedSha);
  assert.deepEqual((await library.read(saved.name)).project, annotated);
  for (const mode of ["tap", "hold"]) {
    const result = await library.artifacts.export({ ...request, mode, project: annotated, expectedSha: saved.sha });
    const plain = C.ahk(project, C.makeEvents(project, C.compile(project), request.selected, mode), request.options);
    assert.equal(result.script, "\uFEFF" + plain);
    assert.equal(await fs.readFile(path.join(root, result.metadata.relativePath), "utf8"), result.script);
  }
});
test("opening a score library ignores existing exports and preserves all legacy files", async t => {
  const { root, library, project, request } = await fixture(t);
  const legacy = ["scores/song.exports", "artifacts/song", ".local/artifact-trash/item"];
  for (const dir of legacy) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
    for (const file of ["old.ahk", "old.json"]) await fs.writeFile(path.join(root,dir,file), "original");
  }
  const { metadata } = await library.artifacts.export(request);
  await library.save(request.name, { ...project, bpm: 100 }, request.expectedSha);
  const [row] = await library.list();
  assert.deepEqual([row.bpm,row.meter,row.bars,row.valid], [100,"4/4",1,true]);
  for (const key of ["artifacts", "artifactCount", "artifactError"]) assert.equal(key in row, false);
  assert.equal((await library.artifacts.read(request.name,metadata.id)).metadata.stale, undefined);
  for (const dir of legacy) for (const file of ["old.ahk","old.json"])
    assert.equal(await fs.readFile(path.join(root,dir,file), "utf8"), "original");
});
test("long score names and oversized files cannot break other library entries", async t => {
  const { root, library, project } = await fixture(t);
  const name = "曲".repeat(81) + ".score.json";
  const saved = await library.save(name, project);
  assert.ok(Buffer.byteLength(path.basename(library.artifacts.directory(name))) < 240);
  await library.artifacts.export({ name, expectedSha: saved.sha, project, selected: ["lead"], mode: "tap" });
  await fs.writeFile(path.join(root, "scores", "too-big.score.json"), Buffer.alloc(4 * 1024 * 1024 + 1, 32));
  const rows = await library.list();
  assert.equal(rows.length, 3);
  assert.equal(rows.find(r => r.name === name).valid, true);
  assert.equal(rows.find(r => r.name === "song.score.json").valid, true);
  assert.equal(rows.find(r => r.name === "too-big.score.json").valid, false);
});
test("requires saved hash and semantically identical project; rejects malformed export arguments", async t => {
  const { root, library, request, project } = await fixture(t);
  const reordered = Object.fromEntries(Object.entries(project).reverse());
  await library.artifacts.export({ ...request, project: reordered });
  for (const override of [
    { name: "missing.score.json" }, { expectedSha: "0".repeat(40) },
    { expectedSha: undefined }, { project: { ...project, title: "unsaved edit" } },
    { selected: [] }, { selected: ["missing"] }, { selected: ["lead", "lead"] },
    { selected: "lead" }, { mode: "execute" }, { options: { schedule: '"; Run "bad"' } },
    { options: { startDelay: 61 } }, { options: null }, { name: "../song.score.json" }
  ]) await assert.rejects(() => library.artifacts.export({ ...request, ...override }));
  assert.equal((await fs.readdir(path.join(root, "scores", "song.exports"))).length, 1);
  for (const id of ["../secret", "abc", "", null, "0".repeat(36), "00000000-0000-0000-0000-000000000000"])
    await assert.rejects(() => library.artifacts.read(request.name, id));
  const invalid = { ...project, voices: [{ id: "bad", name: "bad", source: "1" }] };
  const saved = await library.save("invalid.score.json", invalid);
  await assert.rejects(() => library.artifacts.export({ ...request, ...saved, expectedSha: saved.sha, project: invalid, selected: ["bad"] }));
});
test("exports recheck the saved source before writing an AHK file", async t => {
  const { root, library, request, project } = await fixture(t), read = library.read.bind(library);
  let reads = 0;
  t.mock.method(library, "read", async name => {
    if (++reads === 2) await fs.writeFile(path.join(root, "scores", name), JSON.stringify({ ...project, bpm: 90 }));
    return read(name);
  });
  await assert.rejects(() => library.artifacts.export(request), /changed during export/);
  assert.deepEqual(await fs.readdir(library.artifacts.directory(request.name)), []);
  assert.equal(library.busy, false);
});
test("exports only selected voices with scheduling options and avoids Windows stem aliases", async t => {
  const { library, project, request } = await fixture(t);
  const options = { schedule: "20261201083000", startDelay: 0 };
  const result = await library.artifacts.export({ ...request, selected: ["bass"], options });
  assert.deepEqual(result.metadata.voiceNames, ["低音"]);
  assert.equal(result.script, "\uFEFF" + C.ahk(project, C.makeEvents(project, C.compile(project), ["bass"], "tap"), options));
  assert.notEqual(library.artifacts.directory("song..score.json"), library.artifacts.directory("song%2E.score.json"));
  assert.notEqual(library.artifacts.directory("song .score.json"), library.artifacts.directory("song%20.score.json"));
  assert.ok(Buffer.byteLength(path.basename(library.artifacts.directory("%".repeat(160) + ".score.json"))) <= 240);
  await assert.rejects(() => library.artifacts.export(null), /Invalid export request/);
});
test("symlink storage and score reads are rejected; damaged scripts cannot be revealed", async t => {
  const { root, library, request } = await fixture(t);
  const { metadata } = await library.artifacts.export(request);
  const dir = path.join(root, "scores", "song.exports");
  await fs.writeFile(path.join(dir, metadata.fileName), "damaged");
  await assert.rejects(() => library.artifacts.read(request.name, metadata.id), /size/i);
  const external = path.join(root, "other");
  await fs.mkdir(external);
  try { await fs.symlink(external, library.artifacts.directory("linked.score.json"), "junction"); }
  catch (e) { if (e.code === "EPERM") { t.diagnostic("Symlink creation unavailable"); return; } throw e; }
  const saved = await library.save("linked.score.json", request.project);
  await assert.rejects(() => library.artifacts.export({ ...request, name: saved.name, expectedSha: saved.sha }), /Symlink/);
  try { await fs.symlink(path.join(root, "scores", request.name), path.join(root, "scores", "link2.score.json"), "file"); }
  catch (e) { if (e.code === "EPERM") { t.diagnostic("File symlink creation unavailable"); return; } throw e; }
  await assert.rejects(() => library.read("link2.score.json"), /Symlink/);
});
test("readable names sanitize Windows characters and bound Unicode titles and score stems", async t => {
  const { library, request, project } = await fixture(t);
  const named = { ...project, title: "CON.<曲目>:\"/\\|?*" + "曲".repeat(100),
    voices: project.voices.map(v => ({ ...v, name: '声部:<>"|?*' + "声".repeat(100) })) };
  const saved = await library.save("names.score.json", named);
  const { metadata } = await library.artifacts.export({ ...request, name: saved.name, expectedSha: saved.sha, project: named });
  assert.ok(Buffer.byteLength(metadata.fileName) <= 240);
  assert.doesNotMatch(metadata.fileName, /[<>:"/\\|?*\x00-\x1f]/);
  assert.match(metadata.fileName, /^score-CON\./);
  assert.equal((await library.artifacts.read(saved.name, metadata.id)).metadata.title, named.title);
  const long = "曲".repeat(80) + ".score.json", folder = path.basename(library.artifacts.directory(long));
  assert.ok(Buffer.byteLength(folder) <= 240);
  assert.match(folder, /\.exports$/);
  assert.notEqual(library.artifacts.directory(long), library.artifacts.directory(folder.slice(0, -8) + ".score.json"));
  assert.notEqual(library.artifacts.directory(long), library.artifacts.directory("曲".repeat(79) + "歌.score.json"));
});
test("export paths support user song punctuation and remain directly readable by Windows", async t => {
  const { library, request, project } = await fixture(t);
  for (const title of ["O Strings, My Strings 琴弦呀，琴弦", "A & B (合奏) #1", "CON. <谱>:\"/\\|?*", "😀" + "琴".repeat(70)]) {
    const name = "path-" + Buffer.from(title).toString("hex").slice(0, 20) + ".score.json";
    const next = { ...project, title };
    const saved = await library.save(name, next);
    const result = await library.artifacts.export({ ...request, name, expectedSha: saved.sha, project: next });
    const full = path.join(library.root, result.metadata.relativePath);
    assert.ok(full.length <= 248, full);
    const handle = await fs.open(full, "r"); await handle.close();
    assert.equal((await library.artifacts.read(name, result.metadata.id)).script, result.script);
    assert.doesNotMatch(result.metadata.fileName, /[<>:"/\\|?*\x00-\x1f]/);
  }
});
test("artifact HTTP routes preserve existing local authorization and expose no execution route", async t => {
  const { root, request } = await fixture(t);
  const { server, token, library } = createServer(root);
  const launches = [];
  let launchError = null;
  t.mock.method(childProcess, "execFile", (executable, args, options, callback) => {
    launches.push({ executable, args, options });
    callback(launchError);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { "X-Score-Token": token, "Content-Type": "application/json" };
  const postTo = (route, body, requestHeaders = headers) => fetch(base + route, { method: "POST", headers: requestHeaders, body: JSON.stringify(body) });
  const post = body => postTo("/api/artifacts/export", body);
  assert.equal((await fetch(base + "/api/artifacts?name=song.score.json")).status, 403);
  const exported = await post(request);
  assert.equal(exported.status, 200);
  const { metadata, script } = await exported.json();
  assert.match(script, /AutoHotkey/);
  for (const route of ["/api/artifacts", "/api/artifact", "/api/artifacts/trash"])
    assert.equal((await fetch(base + route, { headers })).status, 404);
  for (const route of ["/api/artifacts/delete", "/api/artifacts/clean-stale", "/api/artifacts/trash/empty"])
    assert.equal((await postTo(route, { name: request.name, id: metadata.id, confirm: true })).status, 404);
  const body = { name: request.name, id: metadata.id };
  for (const route of ["/api/artifacts/reveal"]) {
    assert.equal((await postTo(route, body, { "Content-Type": "application/json" })).status, 403);
    assert.equal((await postTo(route, body, { ...headers, "X-Score-Token": "wrong" })).status, 403);
    assert.equal((await postTo(route, body, { ...headers, Origin: "https://evil.test" })).status, 403);
    const invalidHost = await new Promise((resolve, reject) => {
      const req = require("node:http").request(base + route, { method: "POST", headers: { ...headers, Host: "evil.test" } }, res => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
    assert.equal(invalidHost, 403);
    assert.equal((await fetch(base + route, { headers })).status, 404);
    for (const invalid of [{ name: "../song.score.json", id: metadata.id }, null, [], {}])
      assert.equal((await postTo(route, invalid)).status, 400);
  }
  assert.equal(launches.length, 0);
  body.absolutePath = "../outside.ahk";
  const reveal = await postTo("/api/artifacts/reveal", body);
  assert.equal(reveal.status, 200);
  const revealed = await reveal.json();
  assert.equal(revealed.relativePath, metadata.relativePath);
  assert.equal(revealed.absolutePath, path.join(root, metadata.relativePath));
  assert.deepEqual(launches, [{ executable: path.join(root, "bin", "ScoreFileReveal.exe"), args: [path.join(root, metadata.relativePath)], options: { windowsHide: true, timeout: 15000 } }]);
  for (const route of ["/api/artifacts/reveal"])
    for (const id of ["../bad", "..\\bad", null, crypto.randomUUID()])
      assert.equal((await postTo(route, { ...body, id })).status, 400);
  assert.equal(launches.length, 1);
  launchError = new Error("failed");
  assert.equal((await postTo("/api/artifacts/reveal", body)).status, 400);
  assert.equal(await fs.readFile(metadata.absolutePath, "utf8"), script);
});
