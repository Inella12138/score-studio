"use strict";
window.ScorePlaylist = function ({ $, el, libraryApi, activate, playing }) {
  const panel = $("playlistDialog"), fields = $("playlistFields"), status = $("playlistStatus");
  const pick = $("playlistPick"), name = $("playlistName"), gap = $("playlistGap");
  const order = $("playlistOrder"), songs = $("playlistSongs"), search = $("playlistSearch");
  let lists, sha, index, entries, catalog, filtered, selectedName, dirty = false, opening = 0;
  const title = key => catalog.get(key)?.title || key.replace(/\.score\.json$/, "");
  const usable = file => file?.valid && !file.errorCount;
  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("warning", error);
  }
  function button(label, hint, fn, disabled = false) {
    const b = el("button", "", label);
    b.type = "button"; b.title = hint; b.setAttribute("aria-label", hint);
    b.onclick = fn; b.disabled = disabled;
    return b;
  }
  function changed() { dirty = true; message("尚未保存"); }
  function renderOrder() {
    order.replaceChildren();
    $("playlistCount").textContent = "连弹顺序 · " + entries.length + " 首";
    $("playlistSave").disabled = !entries.length;
    $("playlistLoad").disabled = !entries.length || entries.some(k => !usable(catalog.get(k)));
    if (!entries.length) order.append(el("p", "muted", "从曲库添加曲目，按这里的顺序连弹。"));
    entries.forEach((key, i) => {
      const row = el("div", "playlist-item"), f = catalog.get(key), text = title(key);
      const label = el("span", "", text);
      if (!usable(f)) {
        label.append(el("small", "warning", f ? "曲谱校验失败" : "曲谱已移走或改名"));
      }
      const edit = delta => {
        entries.splice(i, 1);
        if (delta) entries.splice(i + delta, 0, key);
        changed(); renderOrder();
        order.children[i + delta]?.scrollIntoView?.({ block: "nearest" });
      };
      row.append(el("small", "", String(i + 1).padStart(2,"0")), label,
        button("↑", "上移 " + text, () => edit(-1), !i),
        button("↓", "下移 " + text, () => edit(1), i === entries.length - 1),
        button("×", "移除 " + text, () => edit(0)));
      order.append(row);
    });
  }
  function add(keys) {
    if (entries.length + keys.length > 100) return message("每个列表最多 100 首，请减少所选曲目", true);
    entries.push(...keys); changed(); renderOrder();
    order.scrollTop = order.scrollHeight;
  }
  function renderSongs() {
    const q = search.value.trim().toLowerCase();
    filtered = [...catalog.values()].filter(f => (f.title + " " + f.folder + " " + f.name).toLowerCase().includes(q));
    songs.replaceChildren();
    for (const f of filtered) {
      const row = button("", "加入 " + title(f.name), () => add([f.name]), !usable(f));
      row.className = "playlist-item";
      const label = el("span", "", title(f.name));
      label.append(el("small", "", usable(f) ? f.folder + " · " + f.bars + " 小节" : "曲谱校验失败"));
      row.append(label, el("b", "", "+"));
      songs.append(row);
    }
    if (!filtered.length) songs.append(el("p", "muted", "没有匹配的曲谱"));
    $("playlistBatch").disabled = !filtered.some(usable);
  }
  function choose(i) {
    index = i; dirty = false;
    pick.replaceChildren(new Option("＋ 新建歌单", "-1"));
    lists.forEach((l, j) => pick.add(new Option(l.name, String(j))));
    pick.value = String(i);
    const list = lists[i];
    entries = list ? list.files.slice() : [];
    let n = lists.length + 1;
    while (lists.some(l => l.name === "我的歌单 " + n)) n++;
    name.value = list?.name || "我的歌单 " + n;
    gap.value = list?.interval ?? 2;
    $("playlistDelete").disabled = !list;
    renderOrder(); message("只在第一首开始前倒计时");
  }
  function discard() { return !dirty || confirm("放弃尚未保存的歌单修改？"); }
  pick.onchange = () => { if (discard()) choose(+pick.value); else pick.value = index; };
  search.oninput = renderSongs;
  name.oninput = gap.oninput = changed;
  $("playlistBatch").onclick = () => {
    const keys = filtered.filter(f => usable(f) && !entries.includes(f.name)).map(f => f.name);
    if (keys.length) add(keys); else message("匹配曲目都已在歌单中");
  };
  $("playlistOpen").onclick = () => open([]);
  $("catPlaylist").onclick = () => open(Array.from($("catRows").querySelectorAll("tr.chosen"), row => row.dataset.score));
  async function open(selection) {
    const request = ++opening;
    fields.disabled = true;
    panel.showModal(); message("正在读取本机曲库…");
    try {
      const [data, saved] = await Promise.all([libraryApi("list"), libraryApi("playlists")]);
      if (request !== opening || !panel.open) return;
      ({ lists, sha } = saved);
      const folders = new Map();
      for (const f of data.categories?.folders || []) for (const key of f.scores) folders.set(key,f.name);
      catalog = new Map(data.files.map(f => [f.name, { ...f, folder: folders.get(f.name) || "未分类" }]));
      search.value = ""; renderSongs();
      const recent = lists.findIndex(l => l.name === selectedName);
      choose(selection.length || !lists.length ? -1 : Math.max(0, recent));
      if (selection.length) add(selection);
      fields.disabled = false;
      search.focus();
    } catch (e) { message(e.message, true); }
  }
  function canClose() { return !$("playlistClose").disabled && (fields.disabled || discard()); }
  panel.oncancel = e => { if (!canClose()) e.preventDefault(); };
  $("playlistClose").onclick = () => { if (canClose()) panel.close(); };
  async function commit(start, remove = false) {
    if (fields.disabled) return;
    if (remove && !confirm("删除这个本机歌单？曲库中的曲谱会保留。")) return;
    if (!remove && (!name.value.trim() || !gap.checkValidity() || !Number.isFinite(gap.valueAsNumber)))
      return message("请填写歌单名称和 0～60 秒的曲间停顿", true);
    const next = lists.slice(), pos = index < 0 ? next.length : index;
    if (remove) next.splice(pos, 1);
    else next[pos] = { name: name.value.trim(), files: entries.slice(), interval: +gap.value };
    fields.disabled = $("playlistClose").disabled = true;
    try {
      ({lists, sha} = await libraryApi("playlists", { lists: next, expectedSha: sha }));
      choose(Math.min(pos, lists.length - 1));
      selectedName = lists[index]?.name;
      if (!start) return message(remove ? "已删除歌单" : "已保存到本机");
      if (playing() && !confirm("载入歌单会停止当前演奏或定时，继续吗？")) return;
      const list = lists[index], loaded = new Map(), playlist = [];
      for (const file of list.files) {
        message("正在准备 " + (playlist.length+1) + " / " + list.files.length + " · " + title(file));
        try {
          if (!loaded.has(file)) loaded.set(file, (await libraryApi("read?name=" + encodeURIComponent(file))).project);
          playlist.push(loaded.get(file));
        } catch (e) { throw Error("《" + title(file) + "》" + e.message); }
      }
      activate({ playlist, name: list.name, interval: list.interval });
      panel.close();
    } catch (e) { message(e.message, true); }
    finally { fields.disabled = $("playlistClose").disabled = false; }
  }
  $("playlistSave").onclick = () => commit(false);
  $("playlistDelete").onclick = () => commit(false,true);
  $("playlistLoad").onclick = () => commit(true);
};
