"use strict";
const FILE = "categories.json";
const LIMIT = 1024 * 1024;

function folderName(input) {
  if (typeof input !== "string") throw new Error("请输入分类名");
  const name = input.trim().normalize("NFC");
  if (!name || name.length > 48 || /[\x00-\x1f\\/]/.test(name) ||
      ["全部曲谱", "未分类", ".", ".."].includes(name)) throw new Error("请使用 1 至 48 个字符的分类名，避开系统分类和斜杠");
  return name;
}

const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const join = (parent, name) => parent ? parent + "/" + name : name;

function parse(data, safeName) {
  if (data.length > LIMIT) throw new Error("分类表不能超过 1 MB");
  const doc = JSON.parse(data.toString("utf8"));
  if (![1, 2].includes(doc?.version) || !Array.isArray(doc.folders) || doc.folders.length > 500)
    throw new Error("分类表格式无效或分类超过 500 个");
  const names = new Set(), assigned = new Set();
  const folders = doc.folders.map(folder => {
    const name = doc.version === 2 && typeof folder?.name === "string"
      ? folder.name.split("/").map(folderName).join("/") : folderName(folder?.name);
    const key = name.toLowerCase();
    if (names.has(key) || !Array.isArray(folder.scores)) throw new Error("分类名重复或曲目列表无效");
    names.add(key);
    for (const file of folder.scores) {
      safeName(file);
      if (assigned.has(file)) throw new Error("同一曲谱只能归入一个分类");
      assigned.add(file);
    }
    return { name, scores: folder.scores };
  });
  const paths = new Set(folders.map(f => f.name));
  for (const { name } of folders) {
    const parent = parentOf(name);
    if (parent && !paths.has(parent)) throw new Error("缺少上级分类：" + parent);
  }
  return folders;
}

function change(folders, body, available) {
  const target = folders.find(f => f.name === body.folder);
  function destination(parent) {
    if (parent !== "" && !folders.some(f => f.name === parent)) throw new Error("上级分类不存在");
    return join(parent, folderName(body.name));
  }
  function relocate(from, to) {
    for (const folder of folders) {
      if (folder.name.startsWith(from + "/")) folder.name = join(to, folder.name.slice(from.length + 1));
    }
  }
  if (body.action === "create") {
    const name = destination(body.parent ?? "");
    if (folders.some(f => f.name.toLowerCase() === name.toLowerCase())) throw new Error("同级分类名重复");
    folders.push({ name, scores: [] });
    if (body.files?.length) return change(folders, { action: "move", files: body.files, folder: name }, available);
  } else if (body.action === "move") {
    if (!target && body.folder !== "") throw new Error("目标分类不存在");
    if (!Array.isArray(body.files) || !body.files.length || !body.files.every(f => available.has(f)))
      throw new Error("所选曲谱已变更，请刷新曲库");
    const selected = new Set(body.files);
    for (const folder of folders) folder.scores = folder.scores.filter(f => !selected.has(f));
    if (target) target.scores = target.scores.concat([...selected]).sort();
  } else if (body.action === "rename" && target) {
    const parent = body.parent ?? parentOf(target.name);
    if (parent === target.name || parent.startsWith(target.name + "/")) throw new Error("不能移动到自身或下级分类");
    const name = destination(parent);
    relocate(target.name, name);
    target.name = name;
  } else if (body.action === "remove" && target) {
    const parent = parentOf(target.name);
    if (parent) {
      const above = folders.find(f => f.name === parent);
      above.scores = above.scores.concat(target.scores).sort();
    }
    relocate(target.name, parent);
    folders.splice(folders.indexOf(target), 1);
  } else throw new Error("分类操作无效，请刷新曲库");
  const version = folders.some(f => f.name.includes("/")) ? 2 : 1;
  return Buffer.from(JSON.stringify({ version, folders }, null, 2) + "\n");
}

function summary(changes) {
  const categories = changes.some(f => f.name === FILE);
  const count = changes.length - Number(categories);
  return [count && count + " 首曲谱", categories && "曲库分类"].filter(Boolean).join("及");
}
module.exports = { FILE, LIMIT, parse, change, summary };
