"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { crc32, inflateRawSync } = require("node:zlib");
const { createHash } = require("node:crypto");
const exec = promisify(execFile);
const OWNER = "Inella12138", REPO = "score-studio", BRANCH = "main";
const GIT_INSTALL = "https://git-scm.com/install/windows";
async function credential() {
  return new Promise((resolve, reject) => {
    const child = require("node:child_process").spawn("git", ["credential", "fill"], {
      windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let out = "";
    const timeout = setTimeout(() => { child.kill(); reject(new Error("读取 GitHub 凭据超时，请重新登录后重试")); }, 30000);
    child.stdin.on("error", () => {});
    child.stdout.on("data", data => out += data);
    child.stderr.resume();
    child.on("error", () => { clearTimeout(timeout); reject(new Error(`上传需要安装 Git for Windows 并登录 GitHub。官方下载：${GIT_INSTALL}；更新曲库不需要登录。`)); });
    child.on("close", code => {
      clearTimeout(timeout);
      const line = out.split(/\r?\n/).find(s => s.startsWith("password="));
      if (code || !line) return reject(new Error("尚未登录 GitHub，请先点“GitHub 登录”。"));
      resolve(line.slice(9));
    });
    child.stdin.end("protocol=https\nhost=github.com\n\n");
  });
}
async function api(route, { method = "GET", body, token, raw } = {}) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "Score-Studio",
    "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(`https://api.github.com${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(45000)
    });
  } catch (cause) {
    const error = new Error(cause.name === "TimeoutError" || cause.name === "AbortError" ?
      "连接 GitHub 超时，请稍后重试；本地曲谱没有被覆盖。" :
      "本地服务正常，但无法连接 GitHub，请检查网络或代理设置后重试；本地曲谱没有被覆盖。");
    error.cause = cause; throw error;
  }
  if (!response.ok) {
    const limited = response.status === 429 || response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0";
    const error = new Error(limited ? limitMessage(response.headers) :
      `GitHub 请求失败 (${response.status})，请检查网络与仓库权限。`);
    error.status = response.status;
    error.rateLimited = limited;
    throw error;
  }
  if (response.status === 204) return null;
  return raw ? response.text() : response.json();
}
const repoPath = `/repos/${OWNER}/${REPO}`;
function limitMessage(headers) {
  const retry = Number(headers.get("retry-after")), reset = Number(headers.get("x-ratelimit-reset"));
  const now = Date.now();
  const when = Math.max(retry > 0 ? now + retry * 1000 : 0, reset * 1000 || 0);
  const wait = Number.isFinite(when) && when > now && when - now < 86400000
    ? "请在本机时间 " + new Date(when).toLocaleTimeString("zh-CN", { hour12: false }) + " 后重试"
    : "请稍后重试";
  return "GitHub 请求次数已达上限，" + wait + "。本地曲谱仍可正常编辑。";
}

// Public sync uses GitHub's git-archive ZIP. Never extract repository paths to disk.
const archiveUrl = `https://codeload.github.com/${OWNER}/${REPO}/zip/refs/heads/${BRANCH}`;
const maxArchive = 32 * 1024 * 1024, maxScore = 4 * 1024 * 1024;
let cached;
function readArchive(zip) {
  const check = ok => { if (!ok) throw new Error("曲库压缩包校验失败，本地曲谱未被覆盖。"); };
  // git archive includes the 40-byte commit ID as the end-of-directory comment.
  const end = zip.length - 22 - 40;
  check(end >= 0 && zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt16LE(end + 20) === 40);
  const head = zip.toString("utf8", end + 22), count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16), total = 0;
  check(/^[a-f0-9]{40}$/.test(head) && offset + zip.readUInt32LE(end + 12) === end);
  const directory = offset, prefix = `${REPO}-${BRANCH}/`, files = [], blobs = new Map();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    const pos = offset;
    check(pos + 46 <= end && zip.readUInt32LE(pos) === 0x02014b50);
    const length = zip.readUInt16LE(pos + 28);
    offset += 46 + length + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
    check(offset <= end);
    const name = zip.subarray(pos + 46, pos + 46 + length), full = decoder.decode(name);
    if (!full.startsWith(prefix)) continue;
    const path = full.slice(prefix.length);
    if (path !== "scores/categories.json" && !/^scores\/[^/\\]+\.score\.json$/.test(path)) continue;
    const local = zip.readUInt32LE(pos + 42), method = zip.readUInt16LE(pos + 10);
    const packed = zip.readUInt32LE(pos + 20), size = zip.readUInt32LE(pos + 24);
    total += size;
    check(size > 0 && size <= maxScore && total <= maxArchive && (method === 0 || method === 8));
    check(local + 30 <= directory && zip.readUInt32LE(local) === 0x04034b50);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    check(from + packed <= directory && zip.readUInt16LE(local + 8) === method &&
      zip.readUInt16LE(local + 26) === length && zip.subarray(local + 30, local + 30 + length).equals(name));
    const bytes = zip.subarray(from, from + packed);
    const data = method === 8 ? inflateRawSync(bytes, { maxOutputLength: size }) : Buffer.from(bytes);
    check(data.length === size && crc32(data) === zip.readUInt32LE(pos + 16));
    const sha = createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
    blobs.set(sha, data);
    files.push({ type: "blob", path, sha });
  }
  check(offset === end && files.length > 0);
  return { snapshot: { head, files }, blobs };
}
async function publicSnapshot() {
  const headers = { "User-Agent": "Score-Studio" };
  if (cached?.etag) headers["If-None-Match"] = cached.etag;
  const response = await fetch(archiveUrl, { headers, signal: AbortSignal.timeout(45000) });
  if (response.status === 304 && cached) return cached.snapshot;
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("无法下载公开曲库");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxArchive) throw new Error("曲库压缩包过大");
    chunks.push(chunk);
  }
  const archive = readArchive(Buffer.concat(chunks));
  cached = { ...archive, etag: response.headers.get("etag") };
  return cached.snapshot;
}
async function snapshot(token) {
  // Uploads still require authenticated REST tree metadata. Keep REST as a
  // fallback on networks where the public download host is inaccessible.
  if (!token) {
    try { return await publicSnapshot(); }
    catch { /* the existing REST path verifies blobs independently */ }
  }
  const ref = await api(`${repoPath}/git/ref/heads/${BRANCH}`, { token });
  const commit = await api(`${repoPath}/git/commits/${ref.object.sha}`, { token });
  const tree = await api(`${repoPath}/git/trees/${commit.tree.sha}?recursive=1`, { token });
  if (tree.truncated) throw new Error("远程曲库目录过大，未继续同步。");
  return { head: ref.object.sha, tree: commit.tree.sha, files: tree.tree.filter(e => e.type === "blob" &&
    (e.path === "scores/categories.json" || /^scores\/[^/]+\.score\.json$/i.test(e.path))) };
}
async function blob(sha, token) {
  if (!token && cached?.blobs.has(sha)) return Buffer.from(cached.blobs.get(sha));
  const data = await api(`${repoPath}/git/blobs/${sha}`, { token });
  if (data.encoding !== "base64" || data.size > 4 * 1024 * 1024) throw new Error("远程曲谱格式或大小不支持");
  return Buffer.from(data.content.replace(/\s/g, ""), "base64");
}
async function login() {
  // Browser authorization stays in Git Credential Manager; no token reaches the page.
  try { await exec("git", ["credential-manager", "github", "login", "--browser"], { windowsHide: true, timeout: 300000 }); }
  catch { throw new Error(`GitHub 登录未完成；上传需要 Git for Windows 与 Git Credential Manager。官方下载：${GIT_INSTALL}。安装后请重启应用，再重试浏览器授权。`); }
  const token = await credential();
  const user = await api("/user", { token });
  return { login: user.login };
}
module.exports = { credential, api, snapshot, blob, login, OWNER, REPO, BRANCH, repoPath };
