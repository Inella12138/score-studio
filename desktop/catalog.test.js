"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { JSDOM } = require("../.test-runtime/node_modules/jsdom");
const categories = require("./categories");
const { safeName } = require("./library");

test("category paths require explicit parents and valid segments in downloaded files", () => {
  const parse = (version, names) => categories.parse(Buffer.from(JSON.stringify({
    version, folders: names.map(name => ({ name, scores: [] }))
  })), safeName);
  assert.throws(() => parse(1, ["原神/至冬"]), /斜杠/);
  assert.throws(() => parse(2, ["原神/至冬"]), /缺少上级/);
  assert.throws(() => parse(2, ["原神", "原神/../雪国"]), /分类名/);
  assert.throws(() => parse(2, ["原神", "原神//雪国"]), /分类名/);
  assert.throws(() => parse(2, ["原神", "原神/至冬", "原神/ 至冬 "]), /重复/);
  assert.deepEqual(parse(1, ["原神 · 至冬"]), [{ name: "原神 · 至冬", scores: [] }]);
});

test("desktop catalog moves a selection, filters, renames, previews categories only, and opens a score", async t => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const dom = new JSDOM(read("index.html"), { url: "http://127.0.0.1:18761/#token=test&library=1", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window, $ = id => w.document.getElementById(id), tick = () => new Promise(r => setImmediate(r));
  t.after(() => w.close());
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const files = ["春", "夏", "冬"].map(title => ({ name: title + ".score.json", title, valid: true, voiceNames: ["人声部"] }));
  const available = new Set(files.map(f => f.name));
  let folders = [], sha = null, sent, uploaded;
  w.fetch = async (route, options) => {
    assert.equal(options.headers["X-Score-Token"], "test");
    const body = JSON.parse(options.body || "{}");
    let result;
    if (route === "/api/list") result = { files, categories: { folders, sha } };
    else if (route === "/api/categories") {
      assert.equal(body.expectedSha, sha);
      folders = categories.parse(categories.change(folders, body, available), safeName);
      sha = (sha || 0) + 1;
      result = { folders, sha };
    } else if (route === "/api/preview") {
      sent = body;
      const changes = [{ name: "categories.json", action: "新增" }];
      if (!body.categoriesOnly) changes.push({ name: "草稿.score.json", action: "新增" });
      result = { id: body.categoriesOnly ? "only" : "all", changes, folders };
    } else if (route === "/api/upload") { uploaded = body.id; result = { message: "ok" }; }
    else if (route.startsWith("/api/read?")) {
      const name = new URL(route, w.location.href).searchParams.get("name");
      result = { name, sha: "song", project: { version: 1, title: name.split(".")[0], bpm: 72, meter: "4/4", gap: 40,
        keys: ["ZXCVBNM", "ASDFGHJ", "QWERTYU"], tempos: [], lengths: [], voices: [{ id: "a", name: "人声部", source: "1===" }] } };
    } else throw new Error(route);
    return { ok: true, json: async () => result };
  };
  for (const file of ["core.js", "catalog.js", "app.js"]) w.eval(read(file));
  await tick();
  assert.ok($("catalog").open);
  const [one, two] = $("catRows").querySelectorAll("input");
  one.click(); two.click(); $("catMove").click();
  assert.equal($("catInput").hidden, false);
  $("catInput").value = "练习"; $("catApply").click(); await tick();
  assert.equal($("catRows").children.length, 2);
  $("catRename").click(); $("catInput").value = "双人"; $("catApply").click(); await tick();
  assert.equal($("catHeading").textContent, "双人");
  $("catSystem").firstElementChild.click();
  $("catQuery").value = "双人"; $("catQuery").oninput();
  assert.equal($("catRows").children.length, 2);
  $("catUpload").click(); await tick();
  assert.match($("uploadFiles").textContent, /草稿/);
  $("onlyCategories").click(); await tick();
  assert.equal(sent.categoriesOnly, true);
  assert.doesNotMatch($("uploadFiles").textContent, /草稿/);
  assert.match($("uploadFiles").textContent, /双人/);
  assert.equal(uploaded, undefined);
  $("confirmUpload").click(); await tick();
  assert.equal(uploaded, "only");
  $("uploadDialog").close();
  $("catFolders").firstElementChild.click();
  $("catDelete").click(); $("catApply").click(); await tick();
  assert.equal($("catRows").children.length, 3);
  assert.equal($("sidebarCategory").hidden, true);
  const song = $("catRows").querySelector(".cat-song");
  song.click(); await tick();
  assert.equal($("catalog").open, false);
  assert.equal($("title").value, song.title);
});

test("folder tree shows direct songs beside subfolders, searches descendants and preserves sidebar filters", async t => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const dom = new JSDOM(read("index.html"), { runScripts: "outside-only" });
  const w = dom.window, $ = id => w.document.getElementById(id);
  t.after(() => w.close());
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const files = ["单曲", "冰湖", "另一首"].map(title => ({ title, name: title + ".score.json", valid: true }));
  let folders = [{ name: "原神/至冬", scores: [files[1].name] }, { name: "原神", scores: [files[0].name] },
    { name: "原神音乐", scores: [files[2].name] }];
  w.eval(read("catalog.js"));
  const catalog = w.ScoreCatalog({ $, el(tag, cls, text) {
    const node = w.document.createElement(tag); node.className = cls || ""; node.textContent = text ?? ""; return node;
  }, current: () => "", libraryIssue: () => "", renderCollection() {}, invalidate() {},
    async libraryApi(route, body) {
      folders = categories.parse(categories.change(folders, body, new Set(files.map(f => f.name))), safeName);
      return { folders };
    } });
  catalog.refresh(files, { folders });
  const click = name => $("catFolders").querySelector('button[title="' + name + '"]').click();
  const apply = async name => { $("catInput").value = name; $("catApply").click(); await new Promise(r => setImmediate(r)); };
  const visible = () => Array.from($("catRows").children, row => row.dataset.score).sort();
  click("原神");
  assert.deepEqual(visible(), ["单曲.score.json"]);
  assert.match($("catChildren").textContent, /至冬1/);
  $("catRecursive").click();
  assert.equal(visible().length, 2);
  $("catRecursive").click();
  $("catQuery").value = "冰湖"; $("catQuery").oninput();
  assert.deepEqual(visible(), ["冰湖.score.json"]);
  $("catFolders").querySelector(".cat-toggle").click();
  assert.equal($("catFolders").querySelectorAll(".cat-folder").length, 2);
  $("catChildren").firstElementChild.click();
  assert.equal($("catHeading").textContent, "原神 › 至冬");
  $("catChild").click();
  assert.equal($("catParent").value, "原神/至冬");
  await apply("雪原");
  assert.equal($("catHeading").textContent, "原神 › 至冬 › 雪原");
  $("sidebarCategory").value = "原神";
  assert.deepEqual(files.filter(catalog.matchesSidebar), files.slice(0, 2));
  $("sidebarCategory").value = "原神/至冬";
  click("原神"); $("catRename").click(); await apply("提瓦特");
  assert.equal($("sidebarCategory").value, "提瓦特/至冬");
  assert.deepEqual(files.filter(catalog.matchesSidebar), [files[1]]);
});
