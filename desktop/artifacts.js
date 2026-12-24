"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const C = require("../core");
const MAX_SCRIPT = 16 * 1024 * 1024;
const DEVICE_FILE = /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i;
function truncate(text, limit) {
  let result = "";
  for (const character of text) {
    if (Buffer.byteLength(result + character) > limit) break;
    result += character;
  }
  return result;
}
function readable(text, fallback) {
  return truncate(text.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "-").replace(/\s+/g, " ").trim(), 64)
    .replace(/^[. ]+|[. ]+$/g, "") || fallback;
}
async function checkedPath(root, file) {
  root = path.resolve(root); file = path.resolve(file);
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid storage path");
  let current = root;
  for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("Symlink storage is not allowed"); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  return file;
}
async function boundedRead(root, file, limit) {
  await checkedPath(root, file);
  const handle = await fs.open(file, require("node:fs").constants.O_RDONLY | (require("node:fs").constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Stored file is invalid or too large");
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error("Stored file is too large");
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}
class Artifacts {
  constructor(library) { this.library = library; this.root = library.root; }
  stem(name) {
    // Reuse the score namespace validation without a module initialization cycle.
    require("./library").safeName(name);
    const stem = name.slice(0, -".score.json".length);
    // Encode terminal dots/spaces to keep distinct stems distinct on Windows.
    return stem.replace(/%/g, "%25").replace(/[. ]+$/, tail => [...tail].map(c => c === "." ? "%2E" : "%20").join(""));
  }
  directory(name) {
    // Reserve "~" for bounded names so a literal stem cannot alias a hashed one.
    let folder = this.stem(name).replace(/~/g, "%7E");
    if (Buffer.byteLength(folder) > 200) folder = truncate(folder, 160) + "~" + crypto.createHash("sha256").update(name).digest("hex").slice(0, 32);
    return path.join(this.root, "scores", folder + ".exports");
  }
  // Only the current export preview can request a reveal. Never accept a client path.
  async read(name, id) {
    const metadata = this.latest;
    if (!metadata || id !== metadata.id || name !== metadata.scoreName) throw new Error("请从最近一次导出窗口定位文件");
    const data = await boundedRead(this.root, metadata.absolutePath, MAX_SCRIPT);
    if (data.length !== metadata.size) throw new Error("Export size mismatch");
    return { metadata, script: data.toString("utf8") };
  }
  async export(request) {
    return this.library.exclusive(async () => {
      if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("Invalid export request");
      const { name, expectedSha, project, selected, mode, options = {} } = request;
      const dir = this.directory(name), saved = await this.library.read(name);
      if (typeof expectedSha !== "string" || expectedSha !== saved.sha) throw new Error("Saved score changed; reopen before exporting");
      const serialized = JSON.stringify(project);
      if (!serialized || Buffer.byteLength(serialized) > 4 * 1024 * 1024 ||
          !isDeepStrictEqual(JSON.parse(serialized), saved.project)) throw new Error("Save project changes before exporting");
      if (!Array.isArray(selected) || !selected.length || selected.length > saved.project.voices.length ||
          new Set(selected).size !== selected.length || selected.some(id => !saved.project.voices.some(v => v.id === id)))
        throw new Error("Invalid selected voice IDs");
      if (!["tap", "hold"].includes(mode)) throw new Error("Invalid artifact mode");
      if (!options || typeof options !== "object" || Array.isArray(options) ||
          (options.schedule !== undefined && (typeof options.schedule !== "string" || !/^(\d{14})?$/.test(options.schedule))) ||
          (options.startDelay !== undefined && (typeof options.startDelay !== "number" || !Number.isFinite(options.startDelay) || options.startDelay < 0 || options.startDelay > 60)))
        throw new Error("Invalid artifact options");
      const compiled = C.compile(saved.project), plan = C.makeEvents(saved.project, compiled, selected, mode);
      const script = "\uFEFF" + C.ahk(saved.project, plan, { schedule: options.schedule, startDelay: options.startDelay });
      const size = Buffer.byteLength(script), id = crypto.randomUUID();
      if (size > MAX_SCRIPT) throw new Error("Exported script is too large");
      const voiceNames = saved.project.voices.filter(v => selected.includes(v.id)).map(v => v.name);
      let label = readable(saved.project.title, "score") + "-" + readable(voiceNames.join("+"), "voices");
      if (DEVICE_FILE.test(label)) label = "score-" + label;
      const suffix = `-${mode}-${id.slice(0, 8)}.ahk`;
      const available = Math.min(220 - Buffer.byteLength(suffix), 248 - path.resolve(dir).length - 1 - suffix.length);
      if (available < 8)
        throw new Error("应用所在目录过长，Windows 无法可靠定位导出文件。请将完整应用移到较短路径，例如 D:\\ScoreStudio。");
      label = truncate(label, available).replace(/[. ]+$/, "") || "score";
      const metadata = { id, title: saved.project.title, scoreName: name,
        voiceNames,
        mode, modeRuleCount: (saved.project.modes || []).length,
        createdAt: new Date().toISOString(), fileName: `${label}${suffix}`, size };
      await checkedPath(this.root, dir);
      await fs.mkdir(dir, { recursive: true });
      await checkedPath(this.root, dir);
      // Recheck after compilation and directory creation, before writing the script.
      if ((await this.library.read(name)).sha !== saved.sha) throw new Error("Saved score changed during export");
      const scriptPath = path.join(dir, metadata.fileName);
      await fs.writeFile(scriptPath, script, { encoding: "utf8", flag: "wx" });
      const verified = await boundedRead(this.root, scriptPath, MAX_SCRIPT);
      if (!verified.equals(Buffer.from(script, "utf8"))) throw new Error("导出文件读取校验失败");
      this.latest = { ...metadata, location: "scores", relativePath: path.relative(this.root, scriptPath).split(path.sep).join("/"),
        absolutePath: path.resolve(scriptPath) };
      return { script, metadata: this.latest };
    });
  }
}
module.exports = { Artifacts, checkedPath, boundedRead };
