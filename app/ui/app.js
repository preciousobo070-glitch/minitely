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
  // The day or night look. "System" follows Windows.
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
  $("waiting-banner").hidden = true;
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
    state = await ask(api.state);
    openClaudeStep(true);
  } catch (err) {
    $("setup-err").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

// ---- Connect Claude: the last step of setup, and from the app later ----
let claudeStatus = null; // { installed, signedIn, plan }, as Claude Code itself says
const pickedBy = () => $("claude-form").querySelector("input[name=by]:checked").value;
const codeReady = (s) => s?.installed && s.signedIn !== false && s.plan !== "free";

function openClaudeStep(first = false) {
  $("claude-step").hidden = !first;
  $("claude-later").textContent = first ? "Do this later" : "Cancel";
  $("claude-err").textContent = "";
  $("claude-form").querySelector(`input[value=${state.summaryBy === "chat" ? "chat" : "code"}]`).checked = true;
  show("claude");
  renderClaudeHow(true);
}

async function renderClaudeHow(check) {
  const box = $("claude-how");
  const steps = (list) => `<ol class="steps">${list.map(([a, b]) => `<li><b>${a}</b><small>${b}</small></li>`).join("")}</ol>`;
  const open = (what, label) => `<button type="button" class="btn full" data-open="${what}">${label}</button>`;
  if (pickedBy() === "chat") {
    box.innerHTML = `${steps([["After a call, Minitely tells you it needs its summary", "One click copies the request and opens Claude."], ["Paste it into Claude and press send", "Then copy Claude's answer. Minitely picks it up by itself."], ["Check it and click Send", "Nobody gets anything until you do."]])}
      <button type="submit" class="btn primary big">Use Free Claude</button>
      <p class="meta">No Claude account yet? <button type="button" class="link small" data-open="signup">Get one free</button></p>`;
  } else {
    if (check) {
      box.innerHTML = '<p class="meta">Looking for Claude Code on this PC…</p>';
      try {
        claudeStatus = await ask(api.claudeStatus);
      } catch {
        claudeStatus = { installed: false };
      }
      if (pickedBy() !== "code") return; // changed while it was looking
    }
    const s = claudeStatus;
    if (codeReady(s))
      box.innerHTML = `<p class="found"><span class="dot"></span><span><b>Claude Code is ready on this PC.</b> Minitely uses it with your own account${s.plan ? ` (${esc(s.plan[0].toUpperCase() + s.plan.slice(1))} plan)` : ""}. Each summary uses a little of your plan's limit.</span></p><button type="submit" class="btn primary big">Use my Claude</button>`;
    else
      box.innerHTML = `${s.installed ? (s.signedIn && s.plan === "free" ? '<p class="meta">Claude Code is signed in to a free account. It needs Claude Pro or Max, so sign in with that account, or pick Free Claude above.</p>' : steps([["Open Claude Code and sign in", "Use the account with your Pro or Max plan. Minitely never sees your password."], ["Come back here", "Click Check again."]])) : steps([["Install Claude Code", "It's Anthropic's own app. Minitely asks it to write your summaries."], ["Sign in to it once", "Use the account with your Pro or Max plan. Minitely never sees your password."]]) + open("install", "Show me how to install it")}
        <button type="button" class="btn primary big" id="claude-check">Check again</button>`;
  }
  for (const b of box.querySelectorAll("[data-open]")) b.onclick = () => ask(api.openClaude, b.dataset.open).catch((e) => ($("claude-err").textContent = e.message));
  const again = $("claude-check");
  if (again) again.onclick = () => renderClaudeHow(true);
}
for (const r of $("claude-form").querySelectorAll("input[name=by]")) r.onchange = () => renderClaudeHow(true);
$("claude-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await ask(api.setSummaryBy, pickedBy());
    route();
  } catch (err) {
    $("claude-err").textContent = err.message;
  }
};
$("claude-later").onclick = () => route();

// ---- The frame: status line, menu badge, banners ----
function nextCall() {
  const now = Date.now();
  return calls.find((c) => c.join && (!c.declined || c.attend) && Date.parse(c.start) > now);
}

function renderShell() {
  const b = state.bot;
  const u = state.update;
  $("update-banner").hidden = !u?.ready;
  if (u?.ready) $("update-title").textContent = `Minitely ${u.version} is ready to install`;
  $("key-banner").hidden = state.summaryBy !== "none";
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
$("btn-add-key").onclick = () => openClaudeStep();

/** Calls whose notes haven't gone out yet. Not shown on the Notes page, which already says it. */
function renderWaiting(list) {
  const w = list.filter((n) => n.status === "waiting");
  $("waiting-banner").hidden = !w.length || page === "notes";
  if (!w.length) return;
  $("waiting-title").textContent = w.length === 1 ? `"${w[0].title}" is waiting for its summary` : `${w.length} calls are waiting for a summary`;
  $("waiting-meta").textContent = "Nobody has been sent these notes yet.";
  $("btn-waiting").onclick = () => openNote(w[0].id);
}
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
  $("next-eyebrow").textContent = now ? "Happening now" : "Next call,";
  $("next-title").textContent = n.title;
  $("next-meta").textContent = `${when(n.start)} · ${n.guests} invited · ${n.share ? "everyone gets the notes" : "only you get the notes"}`;
  $("next-count").textContent = now ? (inThis ? "· the bot is in" : "") : fromNow(n.start);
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
  if (!now || n.attend) {
    const a = document.createElement("button");
    a.className = "btn" + (n.attend ? " attending" : "");
    a.textContent = n.attend ? "Attending for you" : "Attend for me";
    a.onclick = () => {
      attendOpen = n.eventId;
      go("calls");
    };
    actions.append(a);
  }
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

const dayLeft = (d) => Math.round((new Date(`${d}T12:00:00`) - new Date().setHours(12, 0, 0, 0)) / 86400e3);
const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

/** The bell on a task: says whether you're reminded about it, and opens the choices. */
function bellButton(t, row) {
  const b = document.createElement("button");
  b.className = `bell ${t.bell.state}`;
  const text = t.bell.state === "on" ? "You're reminded about this" : t.bell.state === "snoozed" ? `Snoozed until ${dayName(t.bell.until)}` : "No reminders for this";
  b.title = text;
  b.setAttribute("aria-label", `${text}: ${t.task}`);
  b.setAttribute("aria-expanded", "false");
  b.onclick = () => {
    const open = row.querySelector(".bell-menu");
    for (const m of document.querySelectorAll(".bell-menu")) m.remove();
    for (const x of document.querySelectorAll(".bell")) x.setAttribute("aria-expanded", "false");
    if (open) return;
    b.setAttribute("aria-expanded", "true");
    const menu = document.createElement("div");
    menu.className = "bell-menu";
    const choices = t.bell.state === "on" ? [["tomorrow", "Snooze until tomorrow"], ["nextweek", "Snooze until Monday"], ["off", "Don't remind me"]] : t.bell.state === "snoozed" ? [["on", "Remind me again now"], ["off", "Don't remind me"]] : [["on", "Remind me about this"]];
    for (const [action, label] of choices) {
      const c = document.createElement("button");
      c.className = "btn small-btn";
      c.textContent = label;
      c.onclick = () => setReminder(t, action);
      menu.append(c);
    }
    row.querySelector(".info").append(menu);
    menu.firstChild.focus();
  };
  return b;
}
/** "Remind them": whose address, which of their tasks, and the exact email, before anything is sent. */
async function guestPanel(t, row) {
  const open = row.querySelector(".guest-panel");
  for (const m of document.querySelectorAll(".guest-panel, .bell-menu")) m.remove();
  if (open) return;
  let d;
  try {
    d = await ask(api.guestDraft, { key: t.key });
  } catch (e) {
    return say(e.message);
  }
  const first = d.owner.split(/\s+/)[0];
  const box = document.createElement("form");
  box.className = "guest-panel";
  box.innerHTML = `<label>${esc(d.owner)}'s email<input class="text" type="text" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@example.com" value="${esc(d.email)}"></label>
    <p class="meta">${d.known ? "The address you used last time." : d.email ? "Matched from the invite. Check it's right; Minitely remembers it after this." : "They weren't on the invite. Type it once and Minitely remembers it."}</p>
    ${d.all.length > 1 ? `<div class="guest-tasks">${d.all.map((x) => `<label class="tick"><input type="checkbox" value="${esc(x.key)}"${x.key === t.key ? " checked" : ""}> ${esc(x.task)}</label>`).join("")}</div>` : ""}
    <div class="guest-mail"><b></b><pre></pre></div>
    <div class="del-actions"><button class="btn" type="button">Cancel</button><button class="btn primary" type="submit">Send to ${esc(first)}</button></div>`;
  const keys = () => (d.all.length > 1 ? [...box.querySelectorAll(".guest-tasks input:checked")].map((x) => x.value) : [t.key]);
  const send = box.querySelector("[type=submit]");
  const show = (m) => {
    box.querySelector(".guest-mail b").textContent = m.subject || "Pick at least one task";
    box.querySelector("pre").textContent = m.text;
    send.disabled = !m.text;
  };
  show(d);
  for (const c of box.querySelectorAll(".guest-tasks input")) c.onchange = async () => show(await ask(api.guestDraft, { key: t.key, keys: keys() }).catch(() => d));
  box.querySelector("[type=button]").onclick = () => box.remove();
  box.onsubmit = async (ev) => {
    ev.preventDefault();
    send.disabled = true;
    try {
      const r = await ask(api.remindGuest, { key: t.key, keys: keys(), email: box.querySelector(".text").value });
      say(`Reminded ${r.owner} at ${r.email}.`, true);
      renderTasks();
    } catch (e) {
      say(e.message);
      send.disabled = false;
    }
  };
  row.querySelector(".info").append(box);
  box.querySelector(".text").focus();
}

async function setReminder(t, action) {
  try {
    await ask(api.setTaskReminder, t.key, action);
    renderTasks();
  } catch (e) {
    say(e.message);
  }
}

async function renderTasks(auto) {
  if (auto === "auto" && document.querySelector("#task-list .guest-panel")) return;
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
  shown.sort((a, b) => Boolean(b.maybe) - Boolean(a.maybe)); // questions for you come first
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
  $("task-age-note").textContent = (state.bot?.busy ? `The bot is in "${state.bot.currentTitle}". Its tasks appear here once the notes are written. ` : "") + (age ? `Tasks from calls older than ${age === 365 ? "a year" : age + " days"} are hidden.` : "Showing tasks from all calls.");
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
    info.innerHTML = `<div class="title">${esc(t.task)}</div><div class="meta">${t.owner ? `<span class="pill flush${isMine(t) ? " good" : ""}">${esc(t.owner)}</span> ` : ""}${t.dueDate ? `<span class="${!t.done && dayLeft(t.dueDate) < 0 ? "overdue" : ""}">${!t.done && dayLeft(t.dueDate) < 0 ? "Overdue, was due" : "Due"} ${dayName(t.dueDate)}</span> · ` : t.due ? `Due ${esc(t.due)} · ` : ""}<button class="link small from">${esc(t.title)}${t.start ? `, ${when(t.start)}` : ""}</button></div>`;
    info.querySelector(".from").onclick = () => openNote(t.noteId);
    if (t.theirs && !t.done) {
      const line = document.createElement("div");
      line.className = "meta";
      if (t.goingAt) {
        line.innerHTML = `<b>Reminder goes to ${esc(t.owner)} at ${clock(t.goingAt)}</b> <button class="link small">Don't send</button>`;
        line.querySelector("button").onclick = async () => {
          try {
            await ask(api.dontSend, t.key);
            renderTasks();
          } catch (e) {
            say(e.message);
          }
        };
      } else {
        const b = document.createElement("button");
        b.className = "btn small-btn";
        b.textContent = "Remind them";
        b.setAttribute("aria-label", `Remind ${t.owner}: ${t.task}`);
        b.onclick = () => guestPanel(t, row);
        line.append(b);
        if (t.reminded) line.append(`Reminded ${dayName(t.reminded)}`);
      }
      info.append(line);
    }
    if (t.maybe) {
      const q = document.createElement("div");
      q.className = "maybe";
      q.innerHTML = `<div><b>Is this done?</b> On <button class="link small">${esc(t.maybe.title)}</button>, ${t.maybe.start ? new Date(t.maybe.start).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }) : "an earlier day"}, ${esc(t.maybe.who || "someone")} said:</div>
        <blockquote>${esc(t.maybe.quote)}</blockquote>
        <div class="maybe-actions"><button class="btn small-btn primary">Yes, it's done</button><button class="btn small-btn">Not yet</button></div>`;
      const [from, yes, no] = q.querySelectorAll("button");
      from.onclick = () => openNote(t.maybe.noteId);
      const answer = (fn, ...args) => async () => {
        yes.disabled = no.disabled = true;
        try {
          await ask(fn, ...args);
          renderTasks();
        } catch (e) {
          say(e.message);
          yes.disabled = no.disabled = false;
        }
      };
      yes.onclick = answer(api.setTaskDone, t.key, true);
      no.onclick = answer(api.notDone, t.key);
      info.append(q);
    }
    if (t.stale && !t.maybe) {
      const ask2 = document.createElement("div");
      ask2.className = "meta stale";
      ask2.innerHTML = '<b>Still need to do this?</b> <button class="link small">Yes, keep it</button>';
      ask2.querySelector("button").onclick = () => setReminder(t, "keep");
      info.append(ask2);
    }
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
    row.append(...[check, info, !t.done && bellButton(t, row), rm].filter(Boolean));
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

let attendOpen = null; // the call whose "Attend for me" panel is open

/** What will happen, and what the bot says in the chat, before it's switched on. */
function attendPanel(c, row) {
  document.querySelector(".attend-panel")?.remove();
  attendOpen = c.eventId;
  const overlap = calls.filter((o) => o !== c && (o.attend || (o.join && !o.declined)) && Date.parse(o.start) < Date.parse(c.end) && Date.parse(c.start) < Date.parse(o.end));
  const other = overlap.find((o) => o.attend);
  const clash = other
    ? `<p class="meta"><b>"${esc(other.title)}" is at the same time</b>, and the bot is attending that one for you too. It can only be in one call at a time, so it finishes one before it goes to the other.</p>`
    : overlap.length
    ? `<p class="meta"><b>"${esc(overlap[0].title)}" is at the same time.</b> The bot can only be in one call, so it will be in this one.</p>`
    : "";
  const p = document.createElement("form");
  p.className = "attend-panel";
  p.innerHTML = `<div class="title">${c.attend ? "Minitely is attending this for you" : "Can't make this call?"}</div>
    <p class="meta">Minitely joins, waits up to 15 minutes for people to turn up, and writes you a private catch-up: what was decided, what you were asked to do, and questions waiting for you. It can't speak or answer for you.</p>
    <label class="tick"><input type="checkbox"${c.attend && !c.attendMessage ? "" : " checked"}> Tell people in the chat</label>
    <textarea class="text" rows="2" maxlength="400" aria-label="What to say in the chat"></textarea>
    ${clash}
    ${state.summaryBy === "chat" ? '<p class="meta"><b>On Free Claude there is no private catch-up.</b> You still get the notes, once you add their summary.</p>' : ""}
    <p class="meta">${c.share ? "Guests still get the normal notes. Only you see the catch-up." : "Only you get the notes."} Keep this PC on and awake, and someone may need to click Admit.</p>
    <div class="del-actions"><button class="btn" type="button" data-a="close">${c.attend ? "Close" : "Cancel"}</button>${c.attend ? '<button class="btn" type="button" data-a="off">Stop attending</button>' : ""}<button class="btn primary" type="submit">${c.attend ? "Save message" : "Attend for me"}</button></div>`;
  const tick = p.querySelector("input");
  const text = p.querySelector("textarea");
  text.value = c.attendMessage || `${state.firstName || "Someone on the invite"} can't make this call, so Minitely is taking notes for them.`;
  text.hidden = !tick.checked;
  tick.onchange = () => (text.hidden = !tick.checked);
  const close = () => {
    attendOpen = null;
    p.remove();
  };
  const set = async (on) => {
    try {
      await ask(api.setAttend, { eventId: c.eventId, on, message: tick.checked ? text.value : "" });
      close();
      await renderCalls();
      say(on ? `Minitely will attend "${c.title}" for you.` : `Minitely won't attend "${c.title}" for you. It still joins as usual, unless you turn off Bot joins.`, true);
    } catch (e) {
      say(e.message);
    }
  };
  p.querySelector("[data-a=close]").onclick = close;
  const off = p.querySelector("[data-a=off]");
  if (off) off.onclick = () => set(false);
  p.onsubmit = (ev) => {
    ev.preventDefault();
    set(true);
  };
  row.after(p);
  p.scrollIntoView({ block: "nearest" });
  p.querySelector("[type=submit]").focus({ preventScroll: true });
}

async function renderCalls(auto) {
  if (auto === "auto" && document.querySelector(".attend-panel")) return; // don't wipe a message being typed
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
    row.className = "row" + (c.join && (!c.declined || c.attend) ? "" : " dim");
    const tag = c.taggedPrivate ? '<span class="tag">#private</span>' : c.declined ? '<span class="tag">you declined</span>' : "";
    const live = c.live ? '<span class="pill live">Happening now</span>' : "";
    const at = new Date(c.start);
    const today = at.toDateString() === new Date().toDateString();
    row.innerHTML = `<div class="date">${today ? "Today" : at.toLocaleDateString([], { weekday: "short" })}<b>${at.getDate()}</b></div><div class="info"><div class="title">${esc(c.title)}${tag}${live}</div><div class="meta">${clock(c.start)} · ${c.guests} invited</div></div>`;
    const att = document.createElement("button");
    att.className = "btn small-btn" + (c.attend ? " attending" : "");
    att.textContent = c.attend ? "Attending for you" : "Attend for me";
    att.setAttribute("aria-label", `${att.textContent}: ${c.title}`);
    att.onclick = () => (attendOpen === c.eventId && document.querySelector(".attend-panel") ? (document.querySelector(".attend-panel").remove(), (attendOpen = null)) : attendPanel(c, row));
    row.append(att);
    if (c.live && (!c.declined || c.attend)) {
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
      sw("Bot joins", makeToggle(c.join, `Bot joins ${c.title}`, (v) => ask(api.setCall, c.eventId, "join", v).then(() => (c.attend ? renderCalls() : row.classList.toggle("dim", !v))), c.declined && !c.attend)),
      sw("Share notes", makeToggle(c.share, `Share notes for ${c.title}`, (v) => ask(api.setCall, c.eventId, "share", v), c.taggedPrivate))
    );
    box.append(row);
    if (attendOpen === c.eventId) attendPanel(c, row);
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
  waiting: ["Needs a summary", "warn"],
  interrupted: ["Interrupted", "warn"],
  "nobody-joined": ["Nobody joined", ""],
  "nothing-said": ["Nothing said", ""],
};
const EMPTY_WHY = {
  "nobody-joined": "Nobody joined this call, so no notes were made and nobody was emailed.",
  "nothing-said": "Minitely didn't pick up any speech in this call, so no notes were made and nobody was emailed.",
};

function noteRow(n, onOpen) {
  const row = document.createElement("button");
  row.className = "row rowbtn";
  const [label, cls] = BADGES[n.status] || ["", ""];
  const who = n.status === "recording" ? "in progress" : n.status === "waiting" ? "not sent yet" : n.status === "interrupted" ? "stopped before the end" : n.docUrl ? (n.onlyMe ? "only you" : `sent to ${plural(n.sentTo, "person", "people")}`) : "not sent";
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
  renderWaiting(list);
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
    : `<p class="meta">${EMPTY_WHY[n.status] ? EMPTY_WHY[n.status] : n.status === "recording" ? "The call is still being recorded." : n.status === "interrupted" ? "No summary: the recording stopped early." : n.status === "waiting" ? "Not written yet." : "Nothing to summarise: no speech was captured."}</p>`;
  const keep = openId === id ? $("sum-text")?.value : ""; // don't lose an answer that's already pasted
  const actions = n.actions.length
    ? `<div class="table">${n.actions.map((a) => `<div class="tr"><span class="task">${esc(a.task)}</span><span class="own">${esc(a.owner || "")}</span><span class="due">${esc(a.due || "")}</span></div>`).join("")}</div>`
    : `<p class="meta">${n.waiting ? "Not written yet." : "No action points."}</p>`;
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
        <button class="btn primary full" id="btn-open-doc">Open in Google Docs</button></div>
      <div class="card pad" id="send-box">
        <div class="title">Send to someone else</div>
        ${n.uninvited?.length ? `<p class="meta heads-up"><b>${esc(n.uninvited.join(", "))}</b> ${n.uninvited.length === 1 ? "was" : "were"} in the call but not on the invite, so ${n.uninvited.length === 1 ? "didn't" : "didn't"} get these notes.</p>` : `<p class="meta">Someone joined with the link, or missed the call? Send them the notes.</p>`}
        <form id="send-form" class="send-form">
          <input id="send-emails" type="text" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@example.com" aria-label="Email addresses to send the notes to">
          <button class="btn primary" id="send-go" type="submit">Send</button>
        </form>
        <p class="meta fine-print">They get the same email and PDF the guests got, and can open the Doc. Separate several addresses with commas.</p>
      </div>`
    : n.waiting
    ? `<div class="card pad"><div class="title">Not sent yet</div><p class="meta">${n.willGoTo?.length > 1 ? `Goes to ${plural(n.willGoTo.length, "person", "people")} once the summary is in:` : "Goes to you only, once the summary is in:"}</p><ul class="mail">${(n.willGoTo || []).map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>`
    : EMPTY_WHY[n.status]
    ? `<div class="card pad"><div class="title">${BADGES[n.status][0]}</div><p class="meta">${EMPTY_WHY[n.status]}</p></div>`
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
      ${catchupHtml(n)}
      <div id="add-summary"></div>
      <h4>Summary</h4>${summary}
      <h4>Action points</h4>${actions}
      <h4>Transcript</h4>${transcript}
    </article>
    <div class="aside-col">${sent}<div id="guest-auto"></div>${whisper}${ended}
      <div class="card pad small-print"><b>Private call?</b> Turn off Share notes on Home, or put #private in the calendar event, and only you get the notes.</div>
      ${n.status === "recording" ? "" : `<div class="card pad danger-zone" id="del-box">
        <button class="btn danger-ghost full" id="btn-del-note">Delete this note</button>
      </div>`}
    </div>
  </div>`;
  const open = $("btn-open-doc");
  if (open) open.onclick = () => api.openDoc(n.delivered.docUrl);
  renderGuestAuto(n.id);
  if (n.waiting) renderAddSummary(n, keep);
  const again = $("btn-catchup");
  if (again)
    again.onclick = async () => {
      again.disabled = true;
      again.textContent = "Writing it…";
      try {
        await ask(api.retryCatchup, n.id);
        if (openId === n.id) showNote(n.id);
      } catch (e) {
        say(e.message);
        again.disabled = false;
        again.textContent = "Try again";
      }
    };
  const del = $("btn-del-note");
  if (del) del.onclick = () => confirmDelete(n);
  const form = $("send-form");
  if (form)
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const emails = $("send-emails").value.trim();
      if (!emails) return $("send-emails").focus();
      $("send-go").disabled = true;
      $("send-go").textContent = "Sending…";
      try {
        const r = await ask(api.sendNoteTo, n.id, emails);
        say(`Sent the notes to ${r.sent.join(", ")}.${r.failed.length ? ` Couldn't send to ${r.failed.join(", ")}.` : ""}`, !r.failed.length);
        showNote(n.id);
      } catch (e) {
        say(e.message);
        $("send-go").disabled = false;
        $("send-go").textContent = "Send";
      }
    };
}

let gotAnswer = null; // { id, text }: Claude's answer, picked up when it was copied
/** The steps for a call that has no summary yet. */
function renderAddSummary(n, text = "") {
  const box = $("add-summary");
  const picked = gotAnswer?.id === n.id;
  if (picked) text = gotAnswer.text;
  const people = n.willGoTo?.length > 1 ? `${n.willGoTo.length} people` : "you";
  const chat = state.summaryBy === "chat" || state.summaryBy === "none";
  const ready = n.summary.length > 0;
  box.innerHTML = `<div class="catchup waiting">${
    ready
      ? `<div class="title">These notes are ready, but they didn't go out</div><p class="meta">Check your internet, then send them.</p>
         <div class="sum-acts"><button class="btn primary" id="sum-send">Send to ${people}</button></div>`
      : chat
      ? `<div class="title">1. Get the summary from Claude</div>
         <p class="meta">This copies the request and the transcript, and opens Claude. Click in Claude's message box, press <b>Ctrl+V</b>, then press send.</p>
         <div class="sum-acts"><button class="btn${text ? "" : " primary"}" id="sum-copy">Copy and open Claude</button></div>
         <div class="title">2. ${picked ? "Claude's answer is in" : "Copy Claude's answer"}</div>
         <p class="meta">${picked ? "Check it below, then send. Nobody has been sent anything yet." : "Click the copy button on Claude's answer. Minitely comes back by itself with the summary filled in. You can also paste it here."}</p>
         <textarea class="text" id="sum-text" rows="5" aria-label="Claude's answer" placeholder="SUMMARY&#10;- ..."></textarea>
         <div id="sum-check"></div>
         <div class="sum-acts"><button class="btn" id="sum-add">Check it</button><button class="link small" id="sum-without">Send without a summary</button></div>`
      : `<div class="title">Claude hasn't written the summary yet</div><p class="meta">${n.waiting.error ? `The last try failed: ${esc(n.waiting.error)}. ` : ""}Minitely tries again by itself, and sends the notes when it works.</p>
         <div class="sum-acts"><button class="btn primary" id="sum-send">Try now</button><button class="link small" id="sum-without">Send without a summary</button></div>`
  }</div>`;
  const sent = (r) => {
    gotAnswer = null;
    $("sum-text") && ($("sum-text").value = "");
    say(`Sent the notes to ${r.people === 1 ? "you" : `${r.people} people`}.`, true);
    renderNotes();
    updateTaskCounts();
  };
  const run = async (btn, label, fn) => {
    const was = btn.textContent;
    say("");
    btn.disabled = true;
    btn.textContent = label;
    try {
      await fn();
    } catch (e) {
      say(e.message);
      if (/already been sent|didn't go out/.test(e.message)) renderNotes();
    } finally {
      btn.disabled = false;
      btn.textContent = was;
    }
  };
  const on = (id, fn) => $(id) && ($(id).onclick = (ev) => fn(ev.currentTarget));
  on("sum-send", (b) => run(b, ready ? "Sending…" : "Asking Claude…", async () => sent(await ask(api.sendWaiting, n.id, false))));
  on("sum-without", (b) => {
    if (confirm(`Send only the full transcript to ${people}? They won't get a summary or action points.`)) run(b, "Sending…", async () => sent(await ask(api.sendWaiting, n.id, true)));
  });
  on("sum-copy", (b) =>
    run(b, "Opening…", async () => {
      await ask(api.copyForClaude, n.id);
      say("Copied. Press Ctrl+V in Claude, then send. When you copy the answer, Minitely picks it up. It only looks for that answer, for the next 20 minutes.", true);
    })
  );
  const field = $("sum-text");
  if (!field) return;
  field.value = text || "";
  field.oninput = () => {
    if (picked) gotAnswer = null; // it's the user's text now
    $("sum-check").innerHTML = "";
  };
  on("sum-add", (b) =>
    run(b, "Checking…", async () => {
      const pasted = field.value;
      const r = await ask(api.checkSummary, n.id, pasted);
      $("sum-check").innerHTML = `<div class="sum-preview"><h4>Summary</h4><ul>${r.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul><h4>Action points</h4>${r.action_points.length ? `<ul>${r.action_points.map((a) => `<li>${a.owner ? `<b>${esc(a.owner)}:</b> ` : ""}${esc(a.task)}${a.due ? ` (${esc(a.due)})` : ""}</li>`).join("")}</ul>` : '<p class="meta">None.</p>'}<button class="btn primary" id="sum-go">Looks right, send to ${people}</button></div>`;
      on("sum-go", (g) => run(g, "Sending…", async () => sent(await ask(api.addSummary, n.id, pasted))));
      $("sum-go").scrollIntoView({ block: "nearest" });
      if (picked) $("sum-go").focus({ preventScroll: true });
    })
  );
  if (picked) $("sum-add").click();
}

/** "Remind them automatically" on a call's note: off unless you switch it on, with addresses you've checked. */
async function renderGuestAuto(id, data) {
  let g;
  try {
    g = data || (await ask(api.guestAuto, id));
  } catch {
    return;
  }
  const box = $("guest-auto");
  if (!box || openId !== id || !g.people.length || !g.allowed) return;
  const dated = g.people.reduce((n, p) => n + p.dated, 0);
  const undated = g.people.reduce((n, p) => n + p.tasks - p.dated, 0);
  box.innerHTML = `<form class="card pad">
    <div class="title">Remind them automatically <span class="pill flush${g.on ? " good" : ""}">${g.on ? "On" : "Off"}</span></div>
    <p class="meta">Emails each person their own tasks the day before the deadline and on the day, around 2 PM. You're told first, at least 2 hours before, so you can stop it.</p>
    ${g.people.map((p) => `<label class="guest-row">${esc(p.name)} <span class="meta">${p.dated ? plural(p.dated, "task", "tasks") + " with a deadline" : "no deadlines"}</span><input class="text" data-who="${esc(p.who)}" type="text" inputmode="email" autocomplete="off" spellcheck="false" placeholder="name@example.com" value="${esc(p.email)}"${g.on ? " disabled" : ""}></label>`).join("")}
    ${undated ? `<p class="meta">${plural(undated, "task has", "tasks have")} no deadline, so ${undated === 1 ? "it's" : "they're"} never sent automatically. Use Remind them on the Tasks page.</p>` : ""}
    ${g.late ? '<p class="meta"><b>Your own reminder time is too late in the day</b> to warn you first. Set it before 6 PM in Settings for these to go out.</p>' : ""}
    <button class="btn full${g.on ? "" : " primary"}" type="submit"${!g.on && !dated ? " disabled" : ""}>${g.on ? "Turn off" : "These are right, turn on"}</button></form>`;
  box.querySelector("form").onsubmit = async (ev) => {
    ev.preventDefault();
    const people = Object.fromEntries([...box.querySelectorAll("input")].map((i) => [i.dataset.who, i.value]));
    try {
      renderGuestAuto(id, await ask(api.setGuestAuto, { id, on: !g.on, people }));
      say(g.on ? "Off. Nobody will be emailed automatically about this call." : "On. You'll be told before anything is sent.", true);
    } catch (e) {
      say(e.message);
    }
  };
}

/** The private catch-up for a call the bot attended for you. Only ever shown here. */
function catchupHtml(n) {
  const c = n.catchup;
  if (!c) return "";
  const top = '<div class="catchup"><div class="title">Your catch-up <span class="pill flush">Only you see this</span></div>';
  if (c.unavailable) return `${top}<p class="meta">A private catch-up needs Claude Pro or Max, because Minitely asks Claude for it by itself. The notes for this call are below.</p></div>`;
  if (c.failed) return `${top}<p class="meta">Minitely attended for you, but couldn't write the catch-up. The notes below are complete.</p><button class="btn small-btn" id="btn-catchup">Try again</button></div>`;
  const said = (x) => `<blockquote>${esc(x.quote)}<cite>${esc(x.who || "Someone")}, ${mmss(x.at)}</cite></blockquote>`;
  const part = (title, list, line) => (list.length ? `<h4>${title}</h4><ul>${list.map((x) => `<li>${line ? esc(x.text) : ""}${said(x)}</li>`).join("")}</ul>` : "");
  const none = !c.asked.length && !c.questions.length && !c.mentions.length;
  return `${top}${none ? '<p class="meta">Nobody asked you for anything or mentioned you by name.</p>' : ""}${part("Waiting for your answer", c.questions, true)}${part("What you were asked to do", c.asked, true)}${part("What was decided", c.decided, true)}${part("Where you came up", c.mentions, false)}</div>`;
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

const BY_META = {
  code: "Claude Code on this PC, with your own Claude Pro or Max plan. Nothing extra to pay.",
  chat: "Your free Claude account. You add each summary with a few clicks, and notes wait until you do. Ask, catch-ups and \"Is this done?\" need a paid Claude.",
  key: "Your own Claude API key. You pay Anthropic for what you use.",
  none: "Not connected yet. Notes go out with the transcript only.",
};
let keyPicked = false; // "Claude key" clicked, but no key saved yet
function renderBy() {
  const by = keyPicked ? "key" : state.summaryBy;
  $("by-meta").textContent = BY_META[by];
  for (const b of $("set-by").querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.v === by));
  $("key-row").hidden = by !== "key";
  $("code-row").hidden = by !== "code";
  $("wait-row").hidden = !["code", "key"].includes(by);
  setToggle($("set-wait"), state.waitForSummary);
  renderKey();
  if (by === "code") checkCode();
}
async function checkCode() {
  $("btn-code").textContent = "Check again";
  $("btn-code").onclick = checkCode;
  if (!claudeStatus) $("code-meta").textContent = "Checking…";
  try {
    claudeStatus = await ask(api.claudeStatus);
  } catch {}
  const s = claudeStatus || {};
  $("code-meta").textContent = codeReady(s) ? "Found and signed in. Ready." : !s.installed ? "Not found on this PC." : s.plan === "free" ? "Signed in to a free account. It needs Claude Pro or Max." : "Not signed in. Open Claude Code and sign in again.";
  if (!codeReady(s)) {
    $("btn-code").textContent = "Fix this";
    $("btn-code").onclick = () => openClaudeStep();
  }
}
for (const b of $("set-by").querySelectorAll("button"))
  b.onclick = async () => {
    say("");
    const by = b.dataset.v;
    keyPicked = by === "key" && !state.claudeKey.set;
    try {
      if (!keyPicked) await ask(api.setSummaryBy, by);
      state = await ask(api.state);
      renderBy();
      renderShell();
      if (keyPicked) $("key-input").focus();
    } catch (e) {
      say(e.message);
    }
  };
$("set-wait").onclick = () =>
  flip($("set-wait"), async (v) => {
    await ask(api.setPref, "waitForSummary", v);
    state.waitForSummary = v;
  });

function renderKey() {
  const k = state.claudeKey;
  $("key-meta").innerHTML = k.set
    ? `Saved (ends ${esc(k.hint)}). Notes are written with Claude Haiku 5.5, about $0.002 a call, billed to your key.`
    : `Paste your key to use it. <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Get a key from Anthropic</a>.`;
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
  renderReminders();
  for (const b of document.querySelectorAll("#set-task-age button")) b.setAttribute("aria-checked", String(Number(b.dataset.v) === state.taskAgeDays));
  renderBy();
  renderBot();
  renderWhisper();
}

function renderReminders() {
  const r = state.reminders;
  setToggle($("rem-on"), r.on);
  for (const el of document.querySelectorAll(".rem-opt")) el.hidden = !r.on;
  for (const id of ["every", "via"]) for (const b of document.querySelectorAll(`#rem-${id} button`)) b.setAttribute("aria-checked", String(b.dataset.v === r[id]));
  $("rem-day").hidden = r.every !== "weekly";
  $("rem-day").value = String(r.weekday);
  if (document.activeElement !== $("rem-time")) $("rem-time").value = r.time;
  $("rem-next").textContent = !r.on
    ? "Off. Your tasks still show on the Tasks page."
    : !state.firstName
    ? "Add your name above, so Minitely knows which tasks are yours."
    : r.next
    ? `Next one: ${when(r.next)}. Tick a task off to stop its reminders.`
    : "Nothing to remind you about right now.";
}
async function saveReminders(patch) {
  try {
    state.reminders = await ask(api.setReminders, patch);
    say("");
  } catch (e) {
    say(e.message);
  }
  renderReminders();
}
$("rem-on").onclick = () => saveReminders({ on: !state.reminders.on });
for (const id of ["every", "via"]) for (const b of document.querySelectorAll(`#rem-${id} button`)) b.onclick = () => saveReminders({ [id]: b.dataset.v });
$("rem-day").onchange = () => saveReminders({ weekday: Number($("rem-day").value) });
$("rem-time").onchange = () => $("rem-time").value && saveReminders({ time: $("rem-time").value });
$("rem-now").onclick = async () => {
  $("rem-now").disabled = true;
  try {
    const r = await ask(api.remindNow);
    say(`Sent a reminder about ${plural(r.count, "task", "tasks")}${r.via === "desktop" ? "" : " to your email"}${r.via === "both" ? " and desktop" : ""}.`, true);
  } catch (e) {
    say(e.message);
  }
  $("rem-now").disabled = false;
};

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
    keyPicked = false;
    state = await ask(api.state);
    renderBy();
    renderShell();
  } catch (err) {
    $("key-meta").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Save";
  }
};
$("key-remove").onclick = async () => {
  if (!confirm("Remove your Claude API key? Summaries then come from Claude Code if it's on this PC. Otherwise, pick Free Claude.")) return;
  await ask(api.clearClaudeKey);
  state = await ask(api.state);
  renderBy();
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
  if (page === "calls") renderCalls("auto");
  if (page === "join") renderJoin();
  if (page === "live") renderLive();
  if (page === "notes") renderNotes();
  if (page === "tasks") renderTasks("auto");
}
// A call's notes were just saved or improved: show its tasks straight away, whatever page is open.
api.onNotes(() => {
  if (!inApp()) return;
  updateTaskCounts();
  if (page === "notes" && ($("send-emails")?.value || $("sum-text")?.value)) return; // don't wipe an address being typed
  if (["home", "notes", "tasks"].includes(page)) refreshPage();
});
api.onAnswer((a) => {
  if (!inApp()) return;
  gotAnswer = a;
  openNote(a.id);
});
api.onGoto((p) => {
  if (!inApp()) return;
  if (p.startsWith("note:")) return openNote(p.slice(5));
  go(p);
});

const inApp = () => !$("v-app").hidden;

api.onChanged(async () => {
  const wasBusy = state?.bot?.busy;
  state = await ask(api.state);
  if (!inApp()) return;
  renderShell();
  if (page === "home") renderHello();
  if (page === "tasks") renderTasks("auto");
  if (wasBusy !== state.bot?.busy) refreshPage();
});

// Every minute: calendar, notes and status. Every 4 s on the live page: the transcript.
setInterval(async () => {
  if (!inApp()) return;
  state = await ask(api.state);
  renderShell();
  updateTaskCounts();
  if (["home", "calls", "join", "tasks"].includes(page)) refreshPage();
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
