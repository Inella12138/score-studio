"use strict";
window.ScoreCatalog = function ({ $, el, libraryApi, openSong, showLibrary, renderCollection, libraryIssue, issueBadge, current, invalidate }) {
  const panel = $("catalog"), dialog = $("catAction"), sidebar = $("sidebarCategory");
  const paths = {
    folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
    all: "M4 4v16M9 4v16M14 5l6 14M3 7h7",
    music: "M9 18V5l11-2v13M9 9l11-2M9 18a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0M20 16a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0",
    inbox: "M3 14l4-9h10l4 9v5H3zM3 14h5l2 2h4l2-2h5",
    back: "M20 12H4m7-7-7 7 7 7", refresh: "M20 5v5h-5M20 10a8 8 0 1 0 0 5",
    play: "M7 4l12 8-12 8z", search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    upload: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5", download: "M12 3v13m-5-5 5 5 5-5M4 15v5h16v-5"
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", paths[name]); svg.append(path); return svg;
  }
  for (const [id, symbol] of [["catBack","back"],["catRefresh","refresh"],["catUpload","upload"],["catUpdate","download"]])
    $(id).prepend(icon(symbol));
  $("catQuery").parentElement.prepend(icon("search"));
  let files = [], folders = [], sha = null, active = null, index = new Map(), shown = [], pending, busy = false;
  const selected = new Set(), collapsed = new Set();
  let children = new Map(), counts = new Map(), ordered = [];
  const label = key => key === null ? "全部曲谱" : key ? key.replaceAll("/", " › ") : "未分类";
  const leaf = key => key ? key.split("/").at(-1) : label(key);
  const parent = key => key.slice(0, Math.max(0, key.lastIndexOf("/")));
  const inside = (key, base) => key === base || key.startsWith(base + "/");
  const matchesSidebar = file => sidebar.hidden || sidebar.value === "/" || inside(owner(file), sidebar.value);
  const owner = file => index.get(file.name) || "";
  function buildTree() {
    children = new Map(); counts = new Map(); ordered = [];
    for (const { name } of folders) {
      const root = parent(name);
      if (!children.has(root)) children.set(root, []);
      children.get(root).push(name);
    }
    for (const f of files) counts.set(owner(f), (counts.get(owner(f)) || 0) + 1);
    function visit(key) {
      ordered.push(key);
      let count = counts.get(key) || 0;
      for (const sub of children.get(key) || []) count += visit(sub);
      counts.set(key, count);
      return count;
    }
    for (const key of children.get("") || []) visit(key);
  }
  function message(text, problem = false) {
    $("catFeedback").classList.toggle("problem", problem);
    $("catFeedback").textContent = text;
  }
  function options(select, all = false, exclude = null) {
    select.replaceChildren();
    for (const key of [...(all ? [null] : []), "", ...ordered]) {
      if (exclude && key && inside(key, exclude)) continue;
      const option = el("option", "", select.id === "catParent" && !key ? "顶层分类" : label(key));
      option.value = key ?? "/"; select.append(option);
    }
  }
  function refresh(list, info = {}) {
    files = list; folders = info.folders || []; sha = info.sha ?? null;
    index = new Map(folders.flatMap(f => f.scores.map(score => [score, f.name])));
    buildTree();
    const keep = key => !key || folders.some(f => f.name === key);
    if (!keep(active)) active = null;
    const previous = sidebar.value || (sidebar.hidden ? "/" : "");
    options(sidebar, true); sidebar.value = keep(previous) ? previous : "/";
    sidebar.hidden = !folders.length;
    selected.clear(); render();
    message(info.error || "勾选曲谱批量移动，或直接拖到左侧分类", !!info.error);
  }
  function reveal(key) {
    for (; key; key = parent(key)) collapsed.delete(key);
  }
  function choose(key) {
    active = key; selected.clear(); $("catQuery").value = "";
    $("catRecursive").checked = false;
    reveal(key);
    $("catRows").parentNode.parentNode.scrollTop = 0;
    render();
  }
  let dragFiles;
  function entry(key, count, depth = 0) {
    const button = el("button", "cat-folder");
    button.style.setProperty("--level", depth);
    button.title = label(key); button.setAttribute("aria-pressed", String(active === key));
    button.append(icon(key === null ? "all" : key ? "folder" : "inbox"), el("span", "", leaf(key)), el("small", "", count));
    button.onclick = () => choose(key);
    if (key !== null) {
      button.ondragover = event => {
        if (!dragFiles) return;
        event.preventDefault(); event.dataTransfer.dropEffect = "move"; button.classList.add("drop");
      };
      button.ondragleave = () => button.classList.remove("drop");
      button.ondrop = event => {
        event.preventDefault(); button.classList.remove("drop");
        if (dragFiles) save({ action: "move", folder: key, files: dragFiles });
        dragFiles = null;
      };
    }
    return button;
  }
  function renderTree(focusKey) {
    const tree = $("catFolders");
    tree.replaceChildren();
    function append(key, depth) {
      const button = entry(key, counts.get(key), depth);
      const sub = children.get(key);
      if (!sub) { tree.append(button); return; }
      const row = el("div", "cat-branch"), expanded = !collapsed.has(key);
      const toggle = el("button", "cat-toggle", "›");
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.setAttribute("aria-label", (expanded ? "收起" : "展开") + label(key));
      toggle.style.setProperty("--level", depth);
      toggle.onclick = () => {
        if (expanded) collapsed.add(key); else collapsed.delete(key);
        renderTree(key);
      };
      row.append(toggle, button); tree.append(row);
      if (key === focusKey) toggle.focus({ preventScroll: true });
      if (expanded) for (const child of sub) append(child, depth + 1);
    }
    for (const key of children.get("") || []) append(key, 0);
    if (!folders.length) tree.append(el("p", "", "新建分类，按游戏、歌手或演奏场合整理曲谱。"));
  }
  function render() {
    $("catSystem").replaceChildren(entry(null, files.length), entry("", counts.get("") || 0));
    renderTree();
    const sub = active && children.get(active) || [];
    $("catBranches").hidden = !sub.length;
    $("catChildren").replaceChildren(...sub.map(key => entry(key, counts.get(key))));
    $("catTotal").textContent = files.length + " 首曲谱　·　" + folders.length + " 个分类";
    $("catHeading").textContent = label(active);
    $("catHeading").title = label(active);
    $("catChild").hidden = $("catDelete").hidden = $("catRename").hidden = !active;
    rows();
  }
  function selection() {
    $("catBatch").hidden = !selected.size;
    $("catPlaylist").textContent = selected.size ? "连弹所选" : "播放列表";
    $("catSelected").textContent = "已选 " + selected.size + " 首";
    $("catAll").checked = !!shown.length && selected.size === shown.length;
    $("catAll").indeterminate = !!selected.size && selected.size < shown.length;
    $("catAll").disabled = !shown.length;
    for (const row of $("catRows").children) {
      const chosen = selected.has(row.dataset.score);
      row.classList.toggle("chosen", chosen); row.querySelector("input").checked = chosen;
    }
  }
  async function go(file, play) {
    if (busy || !file.valid) return;
    if (await openSong(file)) {
      if (!matchesSidebar(file)) { sidebar.value = "/"; renderCollection(); }
      panel.close();
      $(play ? "playTab" : "editTab").click();
    }
  }
  function rows() {
    const query = $("catQuery").value.trim().toLowerCase(), sort = $("catSort").value;
    const recursive = !!query || $("catRecursive").checked;
    $("catRecursive").disabled = !!query;
    $("catRecursive").indeterminate = !!query && !$("catRecursive").checked;
    shown = files.filter(f => (active === null || active === owner(f) || (recursive && active && inside(owner(f), active))) &&
      [f.title, f.name, label(owner(f)), ...(f.voiceNames || [])].join(" ").toLowerCase().includes(query));
    shown.sort((a, b) => (sort === "recent" ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      : sort === "length" ? (b.bars || 0) - (a.bars || 0) : 0) || a.title.localeCompare(b.title, "zh"));
    const branch = active && children.has(active);
    $("catCount").textContent = (branch && !recursive ? "本级 " : "") + shown.length + " 首";
    const body = $("catRows"); body.replaceChildren();
    $("catEmpty").hidden = !!shown.length;
    $("catEmpty").textContent = query ? "没有匹配的曲谱" : branch && !recursive ? "这里还没有直属曲谱。点选子分类，或勾选「包含子分类曲谱」。" :
      active ? "这个分类还没有曲谱。去「全部曲谱」选择曲目，拖到左侧分类。" :
      active === "" ? "所有曲谱都已分类" : "曲库里还没有曲谱。可以新建曲谱或更新曲库。";
    for (const f of shown) {
      const tr = el("tr"); tr.dataset.score = f.name; tr.draggable = true;
      const cell = () => tr.insertCell();
      const check = el("input"); check.type = "checkbox"; check.setAttribute("aria-label", "选择 " + f.title);
      check.onchange = () => { if (check.checked) selected.add(f.name); else selected.delete(f.name); selection(); };
      cell().append(check);
      const song = el("button", "cat-song");
      const issue = libraryIssue(f);
      song.append(issue ? issueBadge(issue) : icon("music"), el("span", "", f.title));
      if (f.name === current()) song.append(el("small", "", "当前"));
      song.title = issue || f.title; song.disabled = !f.valid; song.onclick = () => go(f, false);
      cell().append(song);
      const folder = el("button", "cat-tag", label(owner(f)));
      folder.title = label(owner(f)) + " · 移动到其他分类"; folder.onclick = () => ask("move", [f.name]);
      cell().append(folder);
      const voices = cell(); voices.textContent = (f.voiceNames || []).map(x => x.replace(/部$/, "")).join(" · ") || "—";
      voices.title = (f.voiceNames || []).join(" / ");
      cell().textContent = f.bpm ? "♩ " + f.bpm : "—"; cell().textContent = f.bars || "—";
      const play = el("button", "cat-play", "演奏"); play.prepend(icon("play"));
      play.disabled = !f.valid || !!issue; play.title = issue || "进入演奏面板，选择起始小节";
      play.onclick = () => go(f, true); cell().append(play);
      tr.ondragstart = event => {
        dragFiles = selected.has(f.name) ? [...selected] : [f.name];
        event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", dragFiles.join("\n"));
      };
      tr.ondragend = () => { dragFiles = null; panel.querySelectorAll(".drop").forEach(el => el.classList.remove("drop")); };
      body.append(tr);
    }
    selection();
  }
  function ask(action, names = [], root = "") {
    pending = { action, folder: active, files: names };
    const title = { move: "移动到", create: root ? "新建子分类" : "新建分类", rename: "编辑分类", remove: "删除分类" };
    $("catActionTitle").textContent = title[action];
    $("catHelp").textContent = action === "remove" ? "删除「" + label(active) + "」后，" +
      (parent(active) ? "直属曲谱和子分类将移到「" + label(parent(active)) + "」。" : "直属曲谱将回到未分类，子分类将移到顶层。") + "曲谱文件都会保留。" :
      action === "rename" ? "可修改名称或上级分类，所有子分类和曲谱会一起移动。" :
      action === "move" ? "选择 " + names.length + " 首曲谱的目标分类" : "上传曲谱时，分类名也会公开。";
    $("catInput").hidden = !["create", "rename"].includes(action);
    $("catInput").value = action === "rename" ? leaf(active) : "";
    options($("catParent"), false, action === "rename" ? active : null);
    $("catParent").value = action === "rename" ? parent(active) : action === "move" ? active || "" : root;
    $("catDest").hidden = action !== "move"; options($("catDest"));
    if (action === "move") {
      const create = el("option", "", "＋ 新建分类…");
      create.value = "/"; $("catDest").append(create);
      if (names.every(n => !index.has(n))) $("catDest").value = folders[0]?.name ?? "/";
      $("catInput").hidden = $("catDest").value !== "/";
    }
    $("catParentLabel").hidden = $("catInput").hidden;
    $("catApply").textContent = action === "remove" ? "删除分类" : "确定";
    $("catError").textContent = ""; dialog.showModal();
    if (!$("catInput").hidden) { $("catInput").focus(); $("catInput").select(); }
  }
  async function save(cmd) {
    if (busy) return;
    busy = $("catApply").disabled = true;
    try {
      const result = await libraryApi("categories", { ...cmd, expectedSha: sha });
      invalidate();
      if (cmd.action === "create" || cmd.action === "rename") {
        active = [cmd.parent, cmd.name.trim().normalize("NFC")].filter(Boolean).join("/");
        $("catQuery").value = ""; $("catRecursive").checked = false;
        reveal(active);
      }
      if (cmd.action === "remove") active = parent(cmd.folder) || null;
      if (cmd.action === "rename" || cmd.action === "remove") {
        if (inside(sidebar.value, cmd.folder)) {
          const suffix = sidebar.value.slice(cmd.folder.length + 1);
          sidebar.selectedOptions[0].value = [active, suffix].filter(Boolean).join("/") || "/";
        }
        for (const key of collapsed) if (inside(key, cmd.folder)) collapsed.delete(key);
      }
      if (dialog.open) dialog.close();
      refresh(files, result); renderCollection();
      message((cmd.action === "move" ? "已移动 " + cmd.files.length + " 首至「" + label(cmd.folder) + "」" : "分类已保存") + "，点击「上传曲谱」可同步到其他电脑。");
    } catch (e) {
      if (dialog.open) $("catError").textContent = e.message;
      else message(e.message, true);
    } finally { busy = $("catApply").disabled = false; }
  }
  function open() {
    if (!panel.open) { selected.clear(); render(); panel.showModal(); }
    $("catQuery").focus();
  }
  $("catAll").onchange = () => { selected.clear(); if ($("catAll").checked) for (const f of shown) selected.add(f.name); selection(); };
  $("catClear").onclick = () => { selected.clear(); selection(); };
  $("catQuery").oninput = () => { selected.clear(); rows(); };
  $("catRecursive").onchange = () => { selected.clear(); rows(); };
  $("catSort").onchange = rows;
  $("catCreate").onclick = () => ask("create");
  $("catChild").onclick = () => ask("create", [], active);
  $("catRename").onclick = () => ask("rename");
  $("catDelete").onclick = () => ask("remove");
  $("catMove").onclick = () => ask("move", [...selected]);
  $("catCancel").onclick = () => dialog.close();
  $("catDest").onchange = () => {
    $("catParentLabel").hidden = $("catInput").hidden = $("catDest").value !== "/";
    if (!$("catInput").hidden) $("catInput").focus();
  };
  $("catForm").onsubmit = e => {
    e.preventDefault();
    const moving = pending.action === "move";
    save({ ...pending, name: $("catInput").value, parent: $("catParent").value, folder: moving ? $("catDest").value : pending.folder,
      action: moving && $("catDest").value === "/" ? "create" : pending.action });
  };
  $("catBack").onclick = () => panel.close();
  $("catNew").onclick = () => { panel.close(); $("editTab").click(); $("newProject").click(); };
  $("catUpdate").onclick = () => $("updateLibrary").click();
  $("catUpload").onclick = () => $("uploadLibrary").click();
  $("catAccount").onclick = () => $("homeLogin").click();
  $("catRefresh").onclick = async () => { try { await showLibrary(); } catch (e) { message(e.message, true); } };
  panel.onkeydown = e => {
    if (e.ctrlKey && e.key.toLowerCase() === "f") { e.preventDefault(); $("catQuery").select(); }
  };
  sidebar.onchange = renderCollection;
  $("catalogTab").hidden = false;
  $("catalogTab").onclick = open;
  return { refresh, open, matchesSidebar,
    error: text => message(text, true) };
};
