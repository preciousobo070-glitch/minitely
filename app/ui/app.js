// Screens: welcome -> signing in -> setup -> the app (Home, In a call, Notes, Settings).
// All data comes from window.minitely (preload.cjs).
const $ = (id) => document.getElementById(id);
const api = window.minitely;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const mmss = (ms) => {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

async function ask(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function show(view) {
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== `v-${view}`;
}

function say(text, good = false) {
  $("home-err").textContent = text || "";
  $("home-err").classList.toggle("good", good);
}

function setToggle(el, on) {
  el.setAttribute("aria-checked", String(Boolean(on)));
}

function makeToggle(on, label, onFlip, disabled) {
  const b = document.createElement("button");
  b.className = "toggle";
  b.setAttribute("role", "switch");
  b.setAttribute("aria-label", label);
  setToggle(b, on);
  b.disabled = Boolean(disabled);
  b.onclick = () => flip(b, onFlip);
  return b;
}

/** Flip a switch right away, save it, and put it back if saving failed. */
async function flip(el, save) {
  const v = el.getAttribute("aria-checked") !== "true";
  setToggle(el, v);
  say("");
  try {
    await save(v);
  } catch (e) {
    setToggle(el, !v);
    say(e.message);
  }
}

// ---- Theme ----
const systemDark = matchMedia("(prefers-color-scheme: dark)");
let currentTheme = "system";
function applyTheme(theme) {
  currentTheme = theme || "system";
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  // Fresh (light) or Midnight (dark): "System" follows Windows.
  document.documentElement.dataset.mode = theme === "light" || theme === "dark" ? theme : systemDark.matches ? "dark" : "light";
  for (const b of document.querySelectorAll("#set-theme button")) b.setAttribute("aria-checked", String(b.dataset.v === (theme || "system")));
}
applyTheme(localStorage.getItem("theme")); // before anything draws, so there's no flash
systemDark.addEventListener("change", () => currentTheme === "system" && applyTheme("system"));
for (const b of document.querySelectorAll("#set-theme button")) {
  b.onclick = async () => {
    applyTheme(b.dataset.v);
    localStorage.setItem("theme", b.dataset.v);
    try {
      await ask(api.setPref, "theme", b.dataset.v);
    } catch (e) {
      say(e.message);
    }
  };
}

// ---- Routing ----
let state = null;
let page = "home";
let calls = []; // last calendar read, for the "next call" line

async function route() {
  state = await ask(api.state);
  applyTheme(state.theme);
  localStorage.setItem("theme", state.theme);
  if (!state.signedIn) return show("welcome");
  if (!state.setupDone) {
    $("setup-account").textContent = state.account || "";
    if (!$("setup-botname").value) $("setup-botname").value = state.botName || "Minitely";
    return show("setup");
  }
  show("app");
  renderShell();
  go(page);
}

function go(to) {
  page = to;
  for (const b of document.querySelectorAll(".nav")) {
    if (b.dataset.page === to) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  for (const p of document.querySelectorAll(".page")) p.hidden = p.id !== `p-${to}`;
  say("");
  if (to === "home") renderHome();
  if (to === "calls") renderCallsPage();
  if (to === "ask") setTimeout(() => $("ask-input").focus(), 50);
  if (to === "tasks") renderTasks();
  if (to === "join") renderJoin();
  if (to === "live") renderLive();
  if (to === "notes") renderNotes();
  if (to === "settings") renderSettings();
}

for (const b of document.querySelectorAll(".nav")) b.onclick = () => go(b.dataset.page);
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-goto]");
  if (t) go(t.dataset.goto);
});

// ---- Welcome / sign in ----
$("btn-signin").onclick = async () => {
  $("welcome-err").textContent = "";
  show("signing");
  try {
    await ask(api.signIn);
    route();
  } catch (e) {
    show("welcome");
    if (!/cancelled/i.test(e.message)) $("welcome-err").textContent = e.message;
  }
};
$("btn-cancel-signin").onclick = () => api.cancelSignIn();

// ---- Setup ----
$("setup-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await ask(api.saveSetup, {
      share: f.get("share") === "all",
      botName: f.get("botname"),
      startWithWindows: f.get("boot") === "yes",
    });
    page = "home";
    route();
  } catch (err) {
    $("setup-err").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

// ---- The frame: status line, menu badge, banners ----
function nextCall() {
  const now = Date.now();
  return calls.find((c) => c.join && !c.declined && Date.parse(c.start) > now);
}

function renderShell() {
  const b = state.bot;
  const u = state.update;
  $("update-banner").hidden = !u?.ready;
  if (u?.ready) $("update-title").textContent = `Minitely ${u.version} is ready to install`;
  $("key-banner").hidden = state.claudeKey.set || state.claudeKey.claudeCode;
  $("about-version").textContent = `Version ${state.version}`;
  $("nav-live").hidden = !b.busy;

  const n = nextCall();
  const next = n ? ` Next: <b>${esc(n.title)}</b>, ${when(n.start)}.` : "";
  $("status").innerHTML = state.paused
    ? `<span class="dot off"></span><b>Paused.</b> The bot won't join calls until you turn it back on.`
    : b.running
    ? b.busy
      ? `<span class="dot live"></span><b>In a call now:</b> ${esc(b.currentTitle)} <button class="link small" data-goto="live">Watch</button>`
      : `<span class="dot"></span><b>Running.</b> Watching your calendar.${next}`
    : `<span class="dot off"></span><b>Starting…</b>`;
}

$("btn-update").onclick = async () => {
  say("");
  try {
    await ask(api.installUpdate);
  } catch (err) {
    say(err.message);
  }
};
$("btn-add-key").onclick = () => {
  go("settings");
  $("key-input").focus();
};
$("btn-help").onclick = () => api.openHelp();

// ---- Home: an overview ----
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** "in 2 days", "in 3 h 20 min", "in 12 min" */
function fromNow(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "now";
  const min = Math.round(ms / 60e3);
  if (min < 60) return `in ${plural(min, "minute", "minutes")}`;
  const h = Math.floor(min / 60);
  if (h < 24) return `in ${h} h ${min % 60} min`;
  const d = Math.round(h / 24);
  return `in ${plural(d, "day", "days")}`;
}

async function loadCalls() {
  calls = await ask(api.calls);
  renderShell();
  return calls;
}

function renderHello() {
  $("hello").textContent = state.firstName ? `${greeting()}, ${state.firstName}` : greeting();
}

async function renderHome() {
  renderHello();
  updateTaskCounts();
  setToggle($("bot-on"), !state.paused);
  $("st-bot").textContent = state.paused ? "Off" : "On";
  $("hello-sub").textContent = state.paused
    ? "The bot is paused. Turn it back on below."
    : state.bot?.busy
    ? `The bot is in "${state.bot.currentTitle}" right now.`
    : "Minitely is watching your calendar and will join your calls by itself.";
  renderRecent();
  try {
    await loadCalls();
  } catch (e) {
    $("next-title").textContent = "Couldn't load your calendar";
    $("next-meta").textContent = e.message;
    return;
  }
  const upcoming = calls.filter((c) => c.join && !c.declined);
  $("st-calls").textContent = upcoming.length;
  renderNextCard(upcoming);
}

function renderNextCard(upcoming) {
  const now = calls.find((c) => c.live && !c.declined);
  const n = now || upcoming.find((c) => Date.parse(c.start) > Date.now());
  const actions = $("next-actions");
  actions.innerHTML = "";
  $("next-card").classList.toggle("is-live", Boolean(now));
  if (!n) {
    $("next-eyebrow").textContent = "Next call";
    $("next-title").textContent = "No calls in the next 7 days";
    $("next-meta").textContent = "Add a Google Meet call to your calendar and it shows up here.";
    $("next-count").textContent = "";
    const b = document.createElement("button");
    b.className = "btn primary";
    b.textContent = "Send the bot into a call";
    b.dataset.goto = "join";
    actions.append(b);
    return;
  }
  const inThis = state.bot?.busy && state.bot.currentTitle === n.title;
  $("next-eyebrow").textContent = now ? "Happening now" : "Next call";
  $("next-title").textContent = n.title;
  $("next-meta").textContent = `${when(n.start)} · ${n.guests} invited · ${n.share ? "everyone gets the notes" : "only you get the notes"}`;
  $("next-count").textContent = now ? (inThis ? "Bot is in" : "Live") : fromNow(n.start);
  const b = document.createElement("button");
  if (inThis) {
    b.className = "btn primary";
    b.textContent = "Watch it";
    b.onclick = () => go("live");
  } else if (now) {
    b.className = "btn primary";
    b.textContent = "Join now";
    b.disabled = Boolean(state.bot?.busy);
    b.onclick = () => joinNow({ eventId: n.eventId }, b);
  } else {
    b.className = "btn";
    b.textContent = "All calls";
    b.dataset.goto = "calls";
  }
  actions.append(b);
}

$("bot-on").onclick = () =>
  flip($("bot-on"), async (v) => {
    await ask(api.setPaused, !v);
    state = await ask(api.state);
    renderShell();
    $("st-bot").textContent = v ? "On" : "Off";
  });

$("home-ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $("home-ask-input").value.trim();
  if (!q) return $("home-ask-input").focus();
  $("home-ask-input").value = "";
  go("ask");
  $("ask-input").value = q;
  runAsk(q);
};

// ---- Ask your meetings ----
let asking = false;
async function runAsk(q) {
  if (asking) return;
  asking = true;
  $("ask-btn").disabled = true;
  const card = document.createElement("article");
  card.className = "card answer";
  card.innerHTML = `<p class="q">${esc(q)}</p><div class="a thinking"><span class="spinner small" aria-hidden="true"></span> Reading your notes…</div>`;
  $("ask-thread").prepend(card);
  try {
    const r = await ask(api.ask, q);
    const a = card.querySelector(".a");
    a.className = "a";
    a.textContent = r.answer;
    if (r.sources.length) {
      const src = document.createElement("div");
      src.className = "sources";
      src.innerHTML = '<span class="tile-label">From</span>';
      for (const s of r.sources) {
        const b = document.createElement("button");
        b.className = "source";
        b.innerHTML = `<b>${esc(s.title)}</b><span class="meta">${s.start ? when(s.start) : ""}${s.quote ? ` · “${esc(s.quote)}”` : ""}</span>`;
        b.onclick = () => openNote(s.id);
        src.append(b);
      }
      card.append(src);
    }
    $("ask-input").value = "";
  } catch (e) {
    const a = card.querySelector(".a");
    a.className = "a err";
    a.textContent = e.message;
  } finally {
    asking = false;
    $("ask-btn").disabled = false;
  }
}
$("ask-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("ask-input").value.trim();
  if (!q) return $("ask-input").focus();
  runAsk(q);
};
for (const c of document.querySelectorAll(".chip")) {
  c.onclick = () => {
    $("ask-input").value = c.dataset.q;
    runAsk(c.dataset.q);
  };
}

// ---- Tasks ----
let taskFilter = "open";
const isMine = (t) => {
  const me = (state.firstName || "").toLowerCase();
  return Boolean(me) && t.owner.toLowerCase().split(/[^\p{L}\p{N}']+/u).includes(me);
};

async function updateTaskCounts(list) {
  try {
    list = list || (await ask(api.tasks));
  } catch {
    return;
  }
  const open = list.filter((t) => !t.done).length;
  $("st-tasks").textContent = open;
  $("nav-tasks").textContent = open;
  $("nav-tasks").hidden = !open;
}

async function renderTasks() {
  const box = $("task-list");
  let list;
  try {
    list = await ask(api.tasks);
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  updateTaskCounts(list);
  for (const b of document.querySelectorAll("#task-filter button")) b.setAttribute("aria-checked", String(b.dataset.v === taskFilter));
  const shown = list.filter((t) => (taskFilter === "open" ? !t.done : taskFilter === "done" ? t.done : taskFilter === "mine" ? !t.done && isMine(t) : true));
  $("task-count").textContent = `${shown.length} of ${list.length}`;
  const doneKeys = list.filter((t) => t.done).map((t) => t.key);
  $("btn-clear-done").hidden = !doneKeys.length;
  $("btn-clear-done").textContent = `Clear ${doneKeys.length} done`;
  $("btn-clear-done").onclick = async () => {
    try {
      await ask(api.hideTasks, doneKeys);
      say(`Cleared ${plural(doneKeys.length, "done task", "done tasks")}.`, true);
      renderTasks();
    } catch (e) {
      say(e.message);
    }
  };
  const age = state.taskAgeDays;
  $("task-age-note").textContent = age ? `Tasks from calls older than ${age === 365 ? "a year" : age + " days"} are hidden.` : "Showing tasks from all calls.";
  box.innerHTML = "";
  if (!shown.length) {
    const msg = !list.length
      ? "No action points yet. They appear here after calls where someone agrees to do something."
      : taskFilter === "mine"
      ? state.firstName ? `Nothing open with ${esc(state.firstName)}'s name on it.` : "Add your name in Settings so Minitely knows which tasks are yours."
      : taskFilter === "done" ? "Nothing ticked off yet." : "All done. Nice.";
    box.innerHTML = `<div class="empty">${msg}</div>`;
    return;
  }
  for (const t of shown) {
    const row = document.createElement("div");
    row.className = "row task-row" + (t.done ? " is-done" : "");
    const check = document.createElement("button");
    check.className = "check";
    check.setAttribute("role", "checkbox");
    check.setAttribute("aria-checked", String(t.done));
    check.setAttribute("aria-label", `Done: ${t.task}`);
    check.onclick = async () => {
      const v = check.getAttribute("aria-checked") !== "true";
      check.setAttribute("aria-checked", String(v));
      row.classList.toggle("is-done", v);
      try {
        await ask(api.setTaskDone, t.key, v);
        t.done = v;
        updateTaskCounts(list);
        if (taskFilter !== "all") setTimeout(renderTasks, 600);
      } catch (e) {
        say(e.message);
        check.setAttribute("aria-checked", String(!v));
        row.classList.toggle("is-done", !v);
      }
    };
    const info = document.createElement("div");
    info.className = "info";
    info.innerHTML = `<div class="title">${esc(t.task)}</div><div class="meta">${t.owner ? `<span class="pill flush${isMine(t) ? " good" : ""}">${esc(t.owner)}</span> ` : ""}${t.due ? `Due ${esc(t.due)} · ` : ""}<button class="link small from">${esc(t.title)}${t.start ? `, ${when(t.start)}` : ""}</button></div>`;
    info.querySelector(".from").onclick = () => openNote(t.noteId);
    const rm = document.createElement("button");
    rm.className = "icon-btn";
    rm.title = "Remove from the list";
    rm.setAttribute("aria-label", `Remove task: ${t.task}`);
    rm.onclick = async () => {
      row.classList.add("leaving");
      try {
        await ask(api.hideTasks, [t.key]);
        setTimeout(renderTasks, 250);
      } catch (e) {
        row.classList.remove("leaving");
        say(e.message);
      }
    };
    row.append(check, info, rm);
    box.append(row);
  }
}
for (const b of document.querySelectorAll("#task-filter button")) {
  b.onclick = () => {
    taskFilter = b.dataset.v;
    renderTasks();
  };
}

// ---- Calls ----
function renderCallsPage() {
  setToggle($("def"), state.defaultShare);
  renderCalls();
}

// ---- Send the bot ----
async function renderJoin() {
  const box = $("join-live");
  try {
    await loadCalls();
  } catch (e) {
    box.innerHTML = `<div class="empty">Couldn't load your calendar: ${esc(e.message)}</div>`;
    return;
  }
  const live = calls.filter((c) => c.live && !c.declined);
  box.innerHTML = "";
  if (!live.length) box.innerHTML = '<div class="empty">Nothing on your calendar is happening right now. Paste a link above instead.</div>';
  for (const c of live) {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<div class="info"><div class="title">${esc(c.title)}<span class="pill live">Happening now</span></div><div class="meta">${when(c.start)} · ${c.guests} invited</div></div>`;
    const inThis = state.bot?.busy && state.bot.currentTitle === c.title;
    const b = document.createElement("button");
    b.className = inThis ? "btn" : "btn primary";
    b.textContent = inThis ? "Watch it" : "Join now";
    b.disabled = !inThis && Boolean(state.bot?.busy);
    b.onclick = () => (inThis ? go("live") : joinNow({ eventId: c.eventId }, b));
    row.append(b);
    box.append(row);
  }
}
$("def").onclick = () => flip($("def"), (v) => ask(api.setDefaultShare, v));

async function renderCalls() {
  const box = $("calls");
  try {
    await loadCalls();
  } catch (e) {
    box.innerHTML = `<div class="empty">Couldn't load your calendar: ${esc(e.message)}</div>`;
    return;
  }
  box.innerHTML = "";
  if (!calls.length) box.innerHTML = '<div class="empty">No Google Meet calls in the next 7 days.</div>';
  for (const c of calls) {
    const row = document.createElement("div");
    row.className = "row" + (c.join && !c.declined ? "" : " dim");
    const tag = c.taggedPrivate ? '<span class="tag">#private</span>' : c.declined ? '<span class="tag">you declined</span>' : "";
    const live = c.live ? '<span class="pill live">Happening now</span>' : "";
    row.innerHTML = `<div class="info"><div class="title">${esc(c.title)}${tag}${live}</div><div class="meta">${when(c.start)} · ${c.guests} invited</div></div>`;
    if (c.live && !c.declined) {
      const b = document.createElement("button");
      const inThis = state.bot?.busy && state.bot.currentTitle === c.title;
      b.className = inThis ? "btn" : "btn primary";
      b.textContent = inThis ? "Watch it" : "Join now";
      b.disabled = !inThis && Boolean(state.bot?.busy);
      b.onclick = () => (inThis ? go("live") : joinNow({ eventId: c.eventId }, b));
      row.append(b);
    }
    const sw = (label, el) => {
      const d = document.createElement("div");
      d.className = "sw";
      d.append(el, label);
      return d;
    };
    row.append(
      sw("Bot joins", makeToggle(c.join, `Bot joins ${c.title}`, (v) => ask(api.setCall, c.eventId, "join", v).then(() => row.classList.toggle("dim", !v)), c.declined)),
      sw("Share notes", makeToggle(c.share, `Share notes for ${c.title}`, (v) => ask(api.setCall, c.eventId, "share", v), c.taggedPrivate))
    );
    box.append(row);
  }
}

async function joinNow(what, btn) {
  say("");
  if (btn) btn.disabled = true;
  try {
    const title = await ask(api.joinNow, what);
    say(`The bot is joining "${title}". Let it in if Meet asks.`, true);
    state = await ask(api.state);
    renderShell();
    refreshPage();
    return true;
  } catch (e) {
    say(e.message);
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

for (const form of document.querySelectorAll(".join-form")) {
  form.onsubmit = (e) => {
    e.preventDefault();
    const input = form.querySelector("input");
    const url = input.value.trim();
    if (!url) return input.focus();
    joinNow({ url }, form.querySelector("button[type=submit]")).then((ok) => ok && (input.value = ""));
  };
}

const BADGES = {
  recording: ["Recording", "live"],
  sent: ["Sent", ""],
  improved: ["Improved with Whisper", "good"],
  "not-sent": ["Not sent", "warn"],
  interrupted: ["Interrupted", "warn"],
};

function noteRow(n, onOpen) {
  const row = document.createElement("button");
  row.className = "row rowbtn";
  const [label, cls] = BADGES[n.status] || ["", ""];
  const who = n.status === "recording" ? "in progress" : n.status === "interrupted" ? "stopped before the end" : n.docUrl ? (n.onlyMe ? "only you" : `sent to ${plural(n.sentTo, "person", "people")}`) : "not sent";
  row.innerHTML = `<span class="info"><span class="title">${esc(n.title)}</span><span class="meta">${n.start ? when(n.start) + " · " : ""}${who}</span><span><span class="pill flush ${cls}">${label}</span></span></span>`;
  row.onclick = onOpen;
  return row;
}

async function renderRecent() {
  const box = $("recent");
  let list = [];
  try {
    list = await ask(api.notes);
  } catch {}
  box.innerHTML = "";
  if (!list.length) box.innerHTML = '<div class="empty">No notes yet. They show up here after your first call.</div>';
  $("st-notes").textContent = list.filter((n) => n.docUrl).length;
  for (const n of list.slice(0, 3)) box.append(noteRow(n, () => openNote(n.id)));
}

// ---- In a call ----
async function renderLive() {
  let live = null;
  try {
    live = await ask(api.live);
  } catch {}
  $("live-empty").hidden = Boolean(live);
  $("live-on").hidden = !live;
  if (!live) {
    const n = nextCall();
    $("live-next").textContent = state.paused
      ? "The bot is paused. Turn it back on from Home."
      : n
      ? `It joins "${n.title}" by itself at ${when(n.start)}.`
      : "It joins your next Google Meet call by itself.";
    return;
  }
  $("live-title").textContent = live.title;
  const mins = Math.max(0, Math.round((Date.now() - live.startedAt) / 60000));
  $("live-meta").textContent = `Google Meet · joined ${clock(live.startedAt)} · ${plural(mins, "minute")} so far · ${live.guests} invited`;
  $("live-count").textContent = live.lines ? `· ${plural(live.lines, "line")}` : "";
  const box = $("live-transcript");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.innerHTML = live.transcript.length
    ? live.transcript.map((l) => `<div class="line"><span class="t">${mmss(l.at)}</span><span><b>${esc(l.speaker || "Someone")}:</b> ${esc(l.text)}</span></div>`).join("")
    : '<div class="empty">Waiting for someone to speak. Captions show up here as people talk.</div>';
  if (atBottom) box.scrollTop = box.scrollHeight;
  const doing = [
    `Joined as “${state.botAccount || state.botName}”`,
    state.announceInChat ? "Posted a note-taking notice in the chat" : "Not announcing in the chat (turned off in Settings)",
    "Saving live captions with speaker names",
    "Recording call audio for an accurate Whisper transcript",
  ];
  $("live-doing").innerHTML = doing.map((d) => `<li>${esc(d)}</li>`).join("");
}

// ---- Notes ----
let openId = null;

async function renderNotes() {
  const box = $("notes-list");
  let list = [];
  try {
    list = await ask(api.notes);
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  box.innerHTML = "";
  if (!list.length) box.innerHTML = '<div class="empty">No notes yet.</div>';
  for (const n of list) {
    const r = noteRow(n, () => showNote(n.id));
    r.dataset.id = n.id;
    box.append(r);
  }
  const pick = openId && list.some((n) => n.id === openId) ? openId : list[0]?.id;
  if (pick) showNote(pick);
}

function openNote(id) {
  openId = id;
  go("notes");
}

async function showNote(id) {
  openId = id;
  for (const r of $("notes-list").querySelectorAll(".rowbtn")) {
    if (r.dataset.id === id) r.setAttribute("aria-current", "true");
    else r.removeAttribute("aria-current");
  }
  const box = $("note-detail");
  let n;
  try {
    n = await ask(api.note, id);
  } catch (e) {
    box.innerHTML = `<div class="card empty-state"><p class="meta">${esc(e.message)}</p></div>`;
    return;
  }
  const date = n.start ? new Date(n.start).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  const summary = n.summary.length
    ? `<ul class="bullets">${n.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`
    : `<p class="meta">${n.status === "recording" ? "The call is still being recorded." : n.status === "interrupted" ? "No summary: the recording stopped early." : n.noSummary ? "No summary: add a Claude API key in Settings, or install Claude Code." : "Nothing to summarise: no speech was captured."}</p>`;
  const actions = n.actions.length
    ? `<div class="table">${n.actions.map((a) => `<div class="tr"><span class="task">${esc(a.task)}</span><span class="own">${esc(a.owner || "")}</span><span class="due">${esc(a.due || "")}</span></div>`).join("")}</div>`
    : '<p class="meta">No action points.</p>';
  const shown = n.transcript.slice(0, 60);
  const more = n.transcript.length - shown.length;
  const transcript = shown.length
    ? `<div class="transcript flat">${shown.map((l) => `<div class="line"><span class="t">${mmss(l.at)}</span><span><b>${esc(l.speaker || "Someone")}:</b> ${esc(l.text)}</span></div>`).join("")}</div>${more > 0 ? `<p class="meta">…and ${plural(more, "more line")} in the Google Doc.</p>` : ""}`
    : '<p class="meta">No transcript.</p>';

  const after = n.delivered?.at && n.leftAt ? ` ${plural(Math.max(1, Math.round((Date.parse(n.delivered.at) - n.leftAt) / 60000)), "minute")} after the call` : "";
  const sent = n.delivered
    ? `<div class="card pad"><div class="title">Sent${after}</div>
        <ul class="mail">${n.delivered.recipients.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
        <p class="meta">${n.delivered.recipients.length > 1 ? "The Doc is shared with each guest, with a PDF copy attached." : "Only you got these notes."}</p>
        <button class="btn primary full" id="btn-open-doc">Open in Google Docs</button></div>`
    : `<div class="card pad"><div class="title">${n.status === "recording" ? "Still recording" : n.status === "interrupted" ? "Interrupted" : "Not sent"}</div><p class="meta">${n.status === "recording" ? "Notes go out a few minutes after the call ends." : n.status === "interrupted" ? "Minitely was closed or the PC went to sleep during this call, so no notes went out." : "Something stopped these notes going out, for example no internet at the time."}</p></div>`;
  const whisper = n.whisper
    ? `<div class="card pad good-card"><div class="title">Improved with Whisper</div><p class="meta">The call audio was transcribed on this PC. Same Doc, same link, now with an accurate transcript.</p></div>`
    : n.status === "sent"
    ? `<div class="card pad"><div class="title">Accurate transcript on its way</div><p class="meta">Minitely is transcribing the audio on this PC. The Doc updates itself when it's done.</p></div>`
    : "";
  const ended = n.endReason ? `<div class="card pad small-print">The bot left because ${esc(n.endReason)}.</div>` : "";

  box.innerHTML = `<div class="split inner">
    <article class="card doc">
      <div class="meta">Google Doc · ${esc(n.title)}</div>
      <h3>${esc(n.title)}</h3>
      <div class="meta">${esc(date)}${n.speakers.length ? " · Speakers: " + esc(n.speakers.join(", ")) : ""}</div>
      <h4>Summary</h4>${summary}
      <h4>Action points</h4>${actions}
      <h4>Transcript</h4>${transcript}
    </article>
    <div class="aside-col">${sent}${whisper}${ended}
      <div class="card pad small-print"><b>Private call?</b> Turn off Share notes on Home, or put #private in the calendar event, and only you get the notes.</div>
      ${n.status === "recording" ? "" : `<div class="card pad danger-zone" id="del-box">
        <button class="btn danger-ghost full" id="btn-del-note">Delete this note</button>
      </div>`}
    </div>
  </div>`;
  const open = $("btn-open-doc");
  if (open) open.onclick = () => api.openDoc(n.delivered.docUrl);
  const del = $("btn-del-note");
  if (del) del.onclick = () => confirmDelete(n);
}

function confirmDelete(n) {
  const box = $("del-box");
  const hasDoc = Boolean(n.delivered?.docUrl);
  box.innerHTML = `<div class="title">Delete "${esc(n.title)}"?</div>
    <p class="meta">This removes its summary, action points, transcript and recording from this PC. You can't undo this.</p>
    ${hasDoc ? `<label class="tick"><input type="checkbox" id="del-doc"> Also move the Google Doc to your Drive bin</label>
    <p class="meta del-hint">You can restore it from the bin for 30 days. People you emailed keep their email and PDF copy.</p>` : ""}
    <div class="del-actions"><button class="btn" id="del-cancel">Cancel</button><button class="btn danger" id="del-yes">Delete</button></div>`;
  $("del-cancel").onclick = () => showNote(n.id);
  $("del-yes").onclick = async () => {
    $("del-yes").disabled = true;
    try {
      const r = await ask(api.deleteNote, n.id, Boolean($("del-doc")?.checked));
      say(r.docTrashed ? `Deleted "${n.title}" and moved its Google Doc to the bin.` : $("del-doc")?.checked ? `Deleted "${n.title}" from this PC. The Google Doc couldn't be moved to the bin; delete it in Drive if you like.` : `Deleted "${n.title}".`, !$("del-doc")?.checked || r.docTrashed);
      openId = null;
      renderNotes();
      updateTaskCounts();
    } catch (e) {
      say(e.message);
      $("del-yes").disabled = false;
    }
  };
}

// ---- Settings ----
function whisperMeta(w) {
  if (w.downloading) return `Downloading the ${esc(w.downloading.file)}: ${w.downloading.pct}%`;
  const which = w.accuracy === "auto" ? `Auto picked <b>${esc(w.label)}</b> for this PC` : `Using <b>${esc(w.label)}</b>`;
  const speed = w.speed ? `, about ${w.speed}× the call length here` : "";
  return `${which}${speed}. ${w.ready ? "Ready." : "Downloads before your next call."}`;
}

function renderWhisper() {
  const w = state.whisper;
  $("set-whisper-meta").innerHTML = whisperMeta(w);
  for (const b of $("set-whisper").querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.v === w.accuracy));
}

function renderKey() {
  const k = state.claudeKey;
  $("key-meta").innerHTML = k.set
    ? `Saved (ends ${esc(k.hint)}). Notes are written with Claude Haiku 5.5, about $0.002 a call, billed to your key.`
    : k.claudeCode
      ? `Not needed: Minitely is using <b>Claude Code</b> on this PC (your Claude subscription) for summaries. Add a key only if you'd rather use the API.`
      : `Needed for the summary and action points. <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Get a key from Anthropic</a>.`;
  $("key-input").placeholder = k.set ? "Paste a new key to replace it" : "sk-ant-…";
  $("key-remove").hidden = !k.set;
}

function renderBot() {
  const acct = state.botAccount;
  $("botname-row").hidden = Boolean(acct);
  if (document.activeElement !== $("botname-input")) $("botname-input").value = state.botName;
  $("botacct-meta").textContent = acct
    ? `Joins as ${acct}. People see this account's name.`
    : "None. The bot joins as a guest. A spare Gmail for the bot lets it skip the Admit button.";
  $("btn-botacct").textContent = acct ? "Remove" : "Sign in a bot account";
  $("set-invite").disabled = !acct;
  $("invite-meta").textContent = acct ? "So nobody has to click Admit on calls you host." : "Needs a bot account first.";
  setToggle($("set-invite"), Boolean(acct) && state.autoInvite);
}

function renderSettings() {
  $("set-account").textContent = `${state.account || ""} · Google Calendar (read), Drive (its own Docs), Gmail (send only)`;
  if (document.activeElement !== $("name-input")) $("name-input").value = state.firstName || "";
  setToggle($("set-boot"), state.startWithWindows);
  setToggle($("set-awake"), state.keepAwake);
  setToggle($("set-chat"), state.announceInChat);
  setToggle($("set-notify"), state.notify);
  for (const b of document.querySelectorAll("#set-task-age button")) b.setAttribute("aria-checked", String(Number(b.dataset.v) === state.taskAgeDays));
  renderKey();
  renderBot();
  renderWhisper();
}

$("set-invite").onclick = () => flip($("set-invite"), (v) => ask(api.setPref, "autoInvite", v));
$("set-boot").onclick = () => flip($("set-boot"), (v) => ask(api.setPref, "startWithWindows", v));
$("set-awake").onclick = () => flip($("set-awake"), (v) => ask(api.setPref, "keepAwake", v));
for (const b of document.querySelectorAll("#set-task-age button")) {
  b.onclick = async () => {
    try {
      await ask(api.setPref, "taskAgeDays", Number(b.dataset.v));
      state.taskAgeDays = Number(b.dataset.v);
      for (const x of document.querySelectorAll("#set-task-age button")) x.setAttribute("aria-checked", String(x === b));
      updateTaskCounts();
    } catch (e) {
      say(e.message);
    }
  };
}
$("set-notify").onclick = () =>
  flip($("set-notify"), async (v) => {
    await ask(api.setPref, "notify", v);
    state.notify = v;
  });
$("set-chat").onclick = () =>
  flip($("set-chat"), async (v) => {
    await ask(api.setPref, "announceInChat", v);
    state.announceInChat = v;
  });
$("key-form").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("key-save");
  say("");
  btn.disabled = true;
  btn.textContent = "Checking…";
  try {
    await ask(api.setClaudeKey, $("key-input").value);
    $("key-input").value = "";
    state = await ask(api.state);
    renderKey();
    renderShell();
  } catch (err) {
    $("key-meta").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Save";
  }
};
$("key-remove").onclick = async () => {
  if (!confirm("Remove your Claude API key? Notes will have the transcript only, with no summary.")) return;
  await ask(api.clearClaudeKey);
  state = await ask(api.state);
  renderKey();
  renderShell();
};
$("botname-form").onsubmit = async (e) => {
  e.preventDefault();
  say("");
  try {
    state.botName = await ask(api.setBotName, $("botname-input").value);
    $("botname-input").blur();
    renderBot();
    say("Saved. The bot uses this name from the next call.", true);
  } catch (err) {
    say(err.message);
  }
};
$("btn-botacct").onclick = async () => {
  const btn = $("btn-botacct");
  say("");
  if (state.botAccount && !confirm("Remove the bot's Google account? It will join as a guest again, and calls need an Admit click.")) return;
  btn.disabled = true;
  if (!state.botAccount) {
    btn.textContent = "Waiting for sign-in…";
    $("botacct-meta").textContent = "Sign the bot's Gmail in, in the window that just opened. Use a spare Gmail, not your own.";
  }
  try {
    await ask(state.botAccount ? api.botSignOut : api.botSignIn);
  } catch (err) {
    say(err.message);
  } finally {
    btn.disabled = false;
    state = await ask(api.state);
    renderBot();
  }
};
for (const b of $("set-whisper").querySelectorAll("button")) {
  b.onclick = async () => {
    say("");
    try {
      state.whisper = await ask(api.setPref, "whisperAccuracy", b.dataset.v);
      renderWhisper();
    } catch (e) {
      say(e.message);
    }
  };
}
$("btn-signout").onclick = async () => {
  if (!confirm("Sign out of Minitely? The bot stops joining your calls until you sign in again.")) return;
  await ask(api.signOut);
  route();
};

$("name-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("name-input").value.trim();
  try {
    await ask(api.setPref, "firstName", name);
    state = await ask(api.state);
    say(name ? `Got it. Minitely will call you ${state.firstName}.` : "Saved. Minitely will just say hello.", true);
  } catch (err) {
    say(err.message);
  }
};

// ---- Keeping it current ----
function refreshPage() {
  if (page === "home") renderHome();
  if (page === "calls") renderCalls();
  if (page === "join") renderJoin();
  if (page === "live") renderLive();
  if (page === "notes") renderNotes();
  if (page === "tasks") renderTasks();
}
api.onGoto((p) => inApp() && go(p));

const inApp = () => !$("v-app").hidden;

api.onChanged(async () => {
  const wasBusy = state?.bot?.busy;
  state = await ask(api.state);
  if (!inApp()) return;
  renderShell();
  if (page === "home") renderHello();
  if (wasBusy !== state.bot?.busy) refreshPage();
});

// Every minute: calendar, notes and status. Every 4 s on the live page: the transcript.
setInterval(async () => {
  if (!inApp()) return;
  state = await ask(api.state);
  renderShell();
  if (["home", "calls", "join"].includes(page)) refreshPage();
}, 60e3);
setInterval(() => {
  if (inApp() && page === "live") renderLive();
}, 4000);
// While Whisper downloads, show its progress every few seconds.
setInterval(async () => {
  if (!inApp() || page !== "settings" || !state?.whisper?.downloading) return;
  state = await ask(api.state);
  renderWhisper();
}, 3000);

route();
