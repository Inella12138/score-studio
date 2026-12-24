"use strict";
window.ScorePlayer = function ({ $, el, flush, renderScore, libraryApi, toast, desktopToken, current }) {
  const client = crypto.randomUUID(), title = document.title, memory = new Map();
  const from = $("playFrom"), to = $("playTo"), delay = $("playDelay"), speed = $("playSpeed");
  const voices = $("stageVoices"), mode = $("stageMode"), loop = $("playLoop");
  const dialog = $("exportDialog"), dialogTitle = dialog.querySelector("h2");
  const normalHeading = dialogTitle.textContent;
  const stateLabel = $("engineState"), score = $("score"), scroller = score.parentElement;
  const schedule = $("scheduleDialog"), at = $("scheduleAt"), nodes = $("scheduleNodes");
  let nodeTimer;
  const meta = $("scoreMeta").parentElement;
  const hint = el("span", "stage-hint", "点击小节选起点 · Shift + 点击选终点");
  meta.insertBefore(hint, meta.lastElementChild);
  let active = false, revision = 0, generation = 0, pending = false, pollTimer, scrollTop = 0;
  let measures = [], cursor, lastState = "", queue = Promise.resolve(), summary = "", issue = "";
  const key = () => current().file || current().project;
  const selected = () => Array.from(voices.querySelectorAll("input:checked"), v => v.value);
  const clock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  let polling, setlist, track;
  const visibleSong = () => track || current();
  const mini = window.ScoreMini?.({ $, current: visibleSong, settings, clock, pulse() {
    if (active && !pending && polling !== generation) poll(generation);
  } });
  function send(action, data = {}) {
    const payload = { client, action, revision, ...data };
    const task = queue.then(() => libraryApi("player", payload));
    queue = task.catch(() => {});
    return task;
  }
  function notify(message, warning = false) {
    stateLabel.textContent = message;
    stateLabel.classList.toggle("warning", warning);
  }
  function buttons(state) {
    lastState = state;
    const paused = ["paused", "focus"].includes(state);
    $("stageSchedule").disabled = !["ready", "finished", "target", "scheduled"].includes(state);
    if (schedule.open && $("stageSchedule").disabled) schedule.close();
    $("scheduleCancel").hidden = state !== "scheduled";
    $("stageSchedule").textContent = state === "scheduled" ? "修改定时" : "定时开演";
    $("stageStop").textContent = state === "scheduled" ? "取消定时" : "■ 停止";
    $("stageStart").disabled = !["ready", "finished", "target"].includes(state) || !+delay.value;
    $("stageStart").title = +delay.value ? "倒计时结束后向前台游戏发送按键" : "零延迟请在游戏内按 Ctrl+Enter";
    $("stagePause").textContent = paused ? "▶ 继续" : "Ⅱ 暂停";
    $("stagePause").disabled = !paused && state !== "playing";
    $("stageStop").disabled = !paused && !["playing", "countdown", "scheduled"].includes(state);
    $("engineRetry").hidden = !["offline", "busy", "invalid"].includes(state);
    $("engineRetry").textContent = state === "busy" ? "接管演奏" : state === "invalid" ? "重新载入" : "重连";
  }
  function reveal(n) {
    const target = measures[n - 1];
    if (!target) return;
    if (n === 1) { scroller.scrollTop = 0; scroller.scrollLeft = 0; }
    else target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
  function markPosition(ms, follow) {
    const { bars, totalMs } = visibleSong().compiled;
    if (!bars.length || !totalMs) return;
    const i = Math.max(0, +from.value - 1);
    const base = bars[i]?.ms || 0, end = bars[+to.value]?.ms ?? totalMs;
    const point = Math.min(end, base + ms * +speed.value);
    $("playClock").textContent = clock(point);
    $("playCursor").style.left = 100 * point / totalMs + "%";
    if (cursor && !follow) { cursor.classList.remove("sounding"); cursor = null; }
    $("playingBar").textContent = "";
    if (!follow) return;
    let lo = i, hi = +to.value - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (bars[mid].ms <= point) lo = mid;
      else hi = mid - 1;
    }
    $("playingBar").textContent = "第 " + (lo + 1) + " 小节";
    if (cursor !== measures[lo]) {
      cursor?.classList.remove("sounding");
      cursor = measures[lo];
      cursor?.classList.add("sounding");
      reveal(lo + 1);
    }
  }
  function paint() {
    const { bars, totalMs } = visibleSong().compiled;
    const start = +from.value, end = +to.value;
    const picked = track ? track.project.voices.map(() => true) : Array.from(voices.querySelectorAll("input"), v => v.checked);
    measures.forEach((m, i) => {
      m.classList.toggle("start-bar", i + 1 === start);
      m.classList.toggle("end-bar", i + 1 === end);
      m.classList.toggle("out-bar", i + 1 < start || i + 1 > end);
      m.setAttribute("aria-pressed", String(i + 1 === start));
      m.querySelectorAll(".voice-measure").forEach((row, k) => row.classList.toggle("silent", !picked[k]));
    });
    for (const button of $("stageMarkers").children) {
      button.classList.toggle("chosen", +button.dataset.bar <= start && (!button.nextElementSibling || +button.nextElementSibling.dataset.bar > start));
    }
    const a = bars[start - 1]?.ms || 0, b = bars[end]?.ms ?? totalMs;
    $("playRange").style.left = 100 * a / totalMs + "%";
    $("playRange").style.width = 100 * (b - a) / totalMs + "%";
    $("playTotal").textContent = clock(totalMs || 0);
    markPosition(0, false);
  }
  function scoreRendered() {
    if (!active) return;
    measures = Array.from(score.querySelectorAll(".measure"));
    measures.forEach((m, i) => {
      if (setlist) return;
      m.tabIndex = 0;
      m.setAttribute("role", "button");
      m.setAttribute("aria-label", "第 " + (i + 1) + " 小节");
      m.onclick = event => choose(i + 1, event.shiftKey);
      m.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(i + 1, event.shiftKey); }
      };
    });
    paint();
  }
  function choose(n, end = false) {
    if (end) {
      to.value = n;
      if (+from.value > n) from.value = n;
    } else {
      from.value = n;
      if (+to.value < n) to.value = measures.length;
    }
    refresh();
    reveal(n);
  }
  function markers(project) {
    const list = new Map();
    for (const v of project.voices) {
      let bar = 1;
      for (const line of v.source.split("\n")) {
        const [music, note] = line.split("//");
        if (!music.trim() && note?.trim() && !list.has(bar)) list.set(bar, note.trim());
        bar += (music.match(/\|/g) || []).length;
      }
    }
    const row = $("stageMarkers");
    row.replaceChildren();
    for (const [n, text] of [...list].sort((a, b) => a[0] - b[0])) {
      if (n > measures.length) continue;
      const b = el("button", "", text.replace(/\s*·?\s*\d+:\d+\s*$/, ""));
      b.title = text;
      b.dataset.bar = n;
      b.prepend(el("small", "", n));
      b.onclick = () => choose(n);
      row.append(b);
    }
  }
  function showTrack(index) {
    if (track?.index === index) return;
    const project = setlist.playlist[index], total = setlist.playlist.length;
    const next = setlist.playlist[index + 1] || (loop.checked && setlist.playlist[0]);
    track = { index, project, compiled: window.ScoreCore.compile(project), number: (index + 1) + "/" + total };
    $("songHeading").textContent = project.title;
    document.title = "Score Studio · 演奏 · " + project.title;
    $("playlistNow").textContent = setlist.name + "　·　" + track.number + "　·　共 " + clock(setlist.duration) +
      (next ? "　·　下一首　" + next.title : "　·　最后一首");
    from.value = 1;
    from.max = to.max = to.value = track.compiled.bars.length;
    renderScore();
    reveal(1);
  }
  function resetList() {
    if (!setlist) return;
    track = setlist = null;
    document.body.classList.remove("playing-list");
    $("playlistNow").hidden = $("playlistExit").hidden = true;
    $("loopText").textContent = "循环";
    renderScore();
  }
  function listOptions(list) {
    return { playlist: list.playlist, interval: list.interval, delay: delay.valueAsNumber, speed: +speed.value, loop: loop.checked };
  }
  function prepareList(list) {
    const opts = listOptions(list);
    if (!delay.checkValidity() || !Number.isFinite(opts.delay)) throw Error("请填写 0～60 秒的延迟");
    if (new Blob([JSON.stringify(opts)]).size > 4 * 1024 * 1024) throw Error("曲谱总大小超过 4 MB，请减少曲目");
    const { tracks, duration, warnings } = window.ScoreCore.makePlaylist(opts);
    return { ...list, tracks, duration, warnings };
  }
  window.ScorePlaylist?.({ $, el, libraryApi,
    playing: () => ["scheduled","countdown","playing","paused","focus"].includes(lastState),
    activate(list) {
      if (!active) {
        delay.value = current().project.startDelay ?? 3;
        try { delay.value = localStorage.getItem("score-studio.delay") ?? delay.value; } catch {}
        speed.value = 1;
      }
      const savedLoop = loop.checked;
      if (!setlist) loop.checked = false;
      try { setlist = prepareList(list); }
      catch (e) { loop.checked = savedLoop; throw e; }
      if ($("catalog").open) $("catalog").close();
      switchView(true);
      document.body.classList.add("playing-list");
      $("playlistNow").hidden = $("playlistExit").hidden = false;
      $("loopText").textContent = "循环歌单";
      refresh(false, true);
    }
  });
  $("playlistExit").onclick = () => { resetList(); songChanged(); };
  function display(result) {
    const state = result.busy ? "busy" : result.state;
    let between = false;
    if (setlist && !result.busy && state !== "offline") {
      const pos = Math.max(0, result.position || 0);
      let i = 0;
      while (setlist.tracks[i+1]?.start <= pos) i++;
      showTrack(i);
      const row = setlist.tracks[i], elapsed = pos - row.start;
      between = elapsed >= row.duration && state === "playing";
      result = { ...result, position: Math.min(elapsed, row.duration), between };
    }
    mini?.update(result);
    buttons(state);
    const labels = {
      ready: +delay.value ? "已就绪 · 切到游戏按 Ctrl+Enter，或点击开始后切回游戏" : "零延迟 · 请在游戏里按 Ctrl+Enter 开始",
      target: "未进入游戏窗口，请切到游戏后按 Ctrl+Enter",
      countdown: "倒计时中，请切回游戏窗口",
      scheduled: "已预约 " + (result.scheduled || "").replace(/^\d{4}(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, "$1-$2 $3:$4:$5") + " · 请切回游戏，修改设置会取消定时",
      playing: between ? "曲间停顿 · 即将演奏下一首" : "正在演奏", paused: "已暂停 · 回到游戏按 Ctrl+P 继续",
      focus: "失去焦点，已暂停 · 回到原窗口按 Ctrl+P 继续",
      finished: "本段已结束 · 可重新演奏", invalid: "载入失败，请重新载入",
      busy: result.phone ? "手机正在控制演奏 · 接管后会停止手机演奏" : "另一个窗口正在控制演奏", loading: "正在准备曲谱", idle: "引擎已就绪"
    };
    if (setlist) labels.finished = "歌单已结束 · 可重新演奏";
    notify((result.message || labels[state] || state) + (state === "ready" ? summary : ""),
      ["target", "offline", "invalid", "focus", "busy"].includes(state));
    markPosition(result.position || 0, ["playing", "paused", "focus"].includes(state));
  }
  function fail(error) {
    mini?.hide();
    buttons("offline");
    notify(error.message, true);
  }
  async function poll(g) {
    if (!active || generation !== g || issue || polling === g) return;
    polling = g;
    clearTimeout(pollTimer);
    try {
      const r = await libraryApi("player", { client, action: "status" });
      if (!active || generation !== g) return;
      if (r.busy) { pending = true; display(r); pollTimer = setTimeout(() => poll(g), 800); return; }
      if (r.state === "offline") { display(r); return; }
      if (r.state !== "connecting" && pending) {
        pending = false;
        const loaded = await send("load", setlist ? listOptions(setlist) : settings());
        if (generation !== g) return;
        revision = loaded.revision;
      } else if (!pending && r.revision !== revision) {
        display({ busy: true });
        return;
      } else display(r);
      pollTimer = setTimeout(() => poll(g), ["ready", "finished"].includes(r.state) ? 350 : 130);
    } catch (e) { if (generation === g) fail(e); }
    finally { if (polling === g) polling = undefined; }
  }
  function settings() {
    if (track) return { first: 1, last: track.compiled.bars.length, selected: track.project.voices.map(v => v.id),
      speed: +speed.value, loop: loop.checked, mode: "tap", project: track.project };
    return { project: current().project, first: from.valueAsNumber, last: to.valueAsNumber,
      speed: +speed.value, delay: delay.valueAsNumber, loop: loop.checked, selected: selected(), mode: mode.value };
  }
  function refresh(takeOver = false, prepared = false) {
    mini?.hide();
    const g = ++generation;
    clearTimeout(pollTimer);
    pending = true;
    buttons("loading");
    notify("正在准备曲谱…");
    if (setlist) {
      try {
        if (!prepared) setlist = prepareList(setlist);
        track = null;
        showTrack(0);
        issue = "";
        summary = " · 连弹 " + setlist.playlist.length + " 首";
        stateLabel.title = setlist.warnings.map(w => w.message).join("\n");
      } catch (e) {
        issue = e.message;
        notify(issue, true); send("leave").catch(() => {}); return;
      }
      return loadPlan(listOptions(setlist), takeOver, g);
    }
    const opts = settings(), { compiled } = current();
    const plan = window.ScoreCore.makeEvents(opts.project, compiled, opts.selected, opts.mode, opts);
    const err = plan.errors[0];
    issue = err ? (err.bar === undefined ? "" : "第 " + (err.bar + 1) + " 小节 · ") + err.message :
      !delay.checkValidity() || !Number.isFinite(opts.delay) ? "请填写 0～60 秒的延迟" :
      !plan.events.length ? "所选区间没有可演奏的音符" : "";
    summary = plan.warnings.length ? " · " + plan.warnings.length + " 条提醒" : "";
    stateLabel.title = plan.warnings.map(w => w.message).join("\n");
    paint();
    if (issue) { notify(issue, true); send("leave").catch(() => {}); return; }
    const { project, ...prefs } = opts;
    memory.set(key(), prefs);
    loadPlan(opts, takeOver, g);
  }
  function loadPlan(opts, takeOver, g) {
    try { localStorage.setItem("score-studio.delay", delay.value); } catch {}
    if (takeOver) {
      pending = false;
      send("load", { ...opts, takeOver: true }).then(r => { if (g === generation) { revision = r.revision; poll(g); } }).catch(fail);
    } else {
      send("leave").catch(() => {}).then(() => poll(g));
    }
  }
  function songChanged() {
    if (!active) return;
    resetList();
    const { project, compiled } = current(), prefs = memory.get(key());
    $("songHeading").textContent = project.title || "未命名曲谱";
    document.title = "Score Studio · 演奏 · " + $("songHeading").textContent;
    voices.replaceChildren();
    for (const voice of project.voices) {
      const label = el("label"), input = el("input");
      input.type = "checkbox"; input.value = voice.id;
      input.checked = !prefs || prefs.selected.includes(voice.id);
      label.append(input, document.createTextNode(voice.name));
      voices.append(label);
    }
    if (!selected().length) voices.querySelectorAll("input").forEach(c => c.checked = true);
    from.max = to.max = compiled.bars.length;
    from.value = Math.min(prefs?.first || 1, compiled.bars.length);
    to.value = Math.min(prefs?.last || compiled.bars.length, compiled.bars.length);
    mode.value = prefs?.mode || (project.exportMode === "hold" ? "hold" : "tap");
    speed.value = prefs?.speed || 1;
    loop.checked = prefs?.loop || false;
    delay.value = project.startDelay ?? 3;
    try { delay.value = localStorage.getItem("score-studio.delay") ?? delay.value; } catch {}
    markers(project);
    refresh();
    requestAnimationFrame(() => reveal(+from.value));
  }
  function switchView(next) {
    if (next === active) return;
    if (!next) resetList();
    const main = $("editorMain");
    if (next) { scrollTop = main.scrollTop; flush(); }
    active = next;
    document.body.classList.toggle("performing", next);
    $("stageHead").hidden = $("transport").hidden = !next;
    $("playTab").setAttribute("aria-pressed", String(next));
    $("editTab").setAttribute("aria-pressed", String(!next));
    renderScore();
    if (next) {
      main.scrollTop = 0;
      if (!setlist) songChanged();
    } else {
      ++generation;
      mini?.hide();
      clearTimeout(pollTimer);
      send("leave").catch(() => {});
      document.title = title;
      main.scrollTop = scrollTop;
      measures = [];
      cursor = null;
    }
  }
  $("viewTabs").hidden = false;
  $("editTab").onclick = () => switchView(false);
  $("playTab").onclick = () => switchView(true);
  $("playAll").onclick = () => { to.value = measures.length; choose(1); };
  for (const control of [from, to, speed, delay, loop, mode, voices]) {
    control.onchange = () => {
      refresh();
      if (control === from || control === to) reveal(+control.value);
    };
  }
  $("stageRules").onclick = () => {
    mini?.hide();
    ++generation;
    clearTimeout(pollTimer);
    send("leave").catch(() => {});
    dialog.classList.add("stage-rules");
    dialogTitle.textContent = "演奏设置";
    $("rulesDone").hidden = false;
    $("openExport").click();
    const radio = document.querySelector('input[name="mode"][value="' + mode.value + '"]');
    if (!radio.checked) radio.click();
  };
  $("rulesDone").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    if (dialog.classList.contains("stage-rules")) {
      dialog.classList.remove("stage-rules");
      dialogTitle.textContent = normalHeading;
      $("rulesDone").hidden = true;
      mode.value = document.querySelector('input[name="mode"]:checked').value;
    }
    if (active) refresh();
  });
  $("engineRetry").onclick = async () => {
    if (lastState === "busy") return refresh(true);
    try { await send("retry"); if (active) refresh(); } catch (e) { fail(e); }
  };
  function action(name) {
    if ((name === "start" || name === "resume") && !+delay.value) {
      toast("延迟为 0 秒，请在游戏里用快捷键开始或继续");
      return;
    }
    if (name === "start" || name === "resume") mini?.manual();
    send(name).catch(fail);
  }
  $("stageStart").onclick = () => action("start");
  function localTime(ms) {
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  }
  function highlightTime() {
    const value = Date.parse(at.value);
    for (const button of nodes.children) {
      button.disabled = Number(button.dataset.time) <= Date.now();
      button.setAttribute("aria-pressed", String(Number(button.dataset.time) === value));
    }
  }
  function setTime(ms) {
    at.value = localTime(ms);
    $("scheduleHelp").textContent = "准备后请切回游戏，到点直接开始。双机合奏请先校时。";
    highlightTime();
  }
  function fillNodes() {
    const now = Date.now(), start = (Math.floor(now / 5000) + 1) * 5000;
    nodes.replaceChildren();
    for (let i = 0; i < 24; i++) {
      const ms = start + i * 5000, value = localTime(ms);
      const button = el("button", "", value.slice(11));
      button.title = value.replace("T", " ");
      button.dataset.time = ms;
      button.onclick = () => setTime(ms);
      nodes.append(button);
    }
    highlightTime();
  }
  $("scheduleRefresh").onclick = fillNodes;
  at.oninput = highlightTime;
  for (const button of $("scheduleOffsets").children)
    button.onclick = () => setTime(Date.now() + 1000 * Number(button.dataset.seconds));
  $("stageSchedule").onclick = () => {
    $("scheduleSong").textContent = setlist ? setlist.name + " · 连弹 " + setlist.playlist.length + " 首" :
      current().project.title + " · 第 " + from.value + "–" + to.value + " 小节";
    setTime(Date.now());
    if (lastState === "scheduled") $("scheduleHelp").textContent = stateLabel.textContent.split(" · ")[0] + "，关闭面板会保留原预约。";
    fillNodes();
    schedule.showModal();
    nodeTimer = setInterval(() => {
      if (nodes.lastElementChild && +nodes.lastElementChild.dataset.time <= Date.now()) fillNodes();
      else highlightTime();
    }, 500);
  };
  schedule.addEventListener("close", () => clearInterval(nodeTimer));
  $("scheduleCancel").onclick = () => { action("stop"); schedule.close(); };
  $("scheduleArm").onclick = async () => {
    const ms = Date.parse(at.value);
    if (!at.checkValidity() || !Number.isFinite(ms) || ms <= Date.now()) {
      $("scheduleHelp").textContent = "请选择晚于现在的时间。";
      return;
    }
    $("scheduleArm").disabled = true;
    try {
      await send("schedule", { at: ms });
      schedule.close();
    } catch (e) { $("scheduleHelp").textContent = e.message; }
    finally { $("scheduleArm").disabled = false; }
  };
  $("stagePause").onclick = () => action(lastState === "playing" ? "pause" : "resume");
  $("stageStop").onclick = () => action("stop");
  window.addEventListener("pagehide", () => {
    if (!active) return;
    fetch("/api/player", { method: "POST", keepalive: true, headers: {
      "Content-Type": "application/json", "X-Score-Token": desktopToken
    }, body: JSON.stringify({ client, action: "leave" }) }).catch(() => {});
  });
  function planSettings() {
    const opts = settings();
    return window.ScoreCore.makeEvents(opts.project, current().compiled, opts.selected,
      document.querySelector('input[name="mode"]:checked').value, opts);
  }
  return { client, songChanged, scoreRendered, planSettings, playlistView: () => track };
};
