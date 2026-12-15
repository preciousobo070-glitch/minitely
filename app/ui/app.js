// Screens: welcome -> signing in -> setup -> home. All data comes from window.minitely (preload.cjs).
const $ = (id) => document.getElementById(id);
const api = window.minitely;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function ask(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function show(view) {
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== `v-${view}`;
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
  $("home-err").textContent = "";
  try {
    await save(v);
  } catch (e) {
    setToggle(el, !v);
    $("home-err").textContent = e.message;
  }
}

// ---- Routing ----
let state = null;

async function route() {
  state = await ask(api.state);
  if (!state.signedIn) return show("welcome");
  if (!state.setupDone) {
    $("setup-account").textContent = state.account || "";
    if (!$("setup-botname").value) $("setup-botname").value = state.botName || "Minitely";
    return show("setup");
  }
  show("home");
  renderHome();
}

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
    route();
  } catch (err) {
    $("setup-err").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};

// ---- Home ----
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
  $("key-banner").hidden = k.set || k.claudeCode;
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

function renderUpdate() {
  const u = state.update;
  $("update-banner").hidden = !u?.ready;
  if (u?.ready) $("update-title").textContent = `Minitely ${u.version} is ready to install`;
}

function renderStatus() {
  const b = state.bot;
  renderUpdate();
  renderKey();
  renderBot();
  setToggle($("bot-on"), !state.paused);
  renderWhisper();
  $("status").innerHTML = state.paused
    ? `<span class="dot off"></span><b>Paused.</b> The bot won't join calls until you turn it back on.`
    : b.running
    ? b.busy
      ? `<span class="dot live"></span><b>In a call now:</b> ${esc(b.currentTitle)}`
      : `<span class="dot"></span><b>Running.</b> Watching your calendar.`
    : `<span class="dot off"></span><b>Starting…</b>`;
}

async function renderHome() {
  renderStatus();
  setToggle($("def"), state.defaultShare);
  $("set-account").textContent = `${state.account || ""} · Minitely ${state.version}`;
  setToggle($("set-boot"), state.startWithWindows);
  setToggle($("set-awake"), state.keepAwake);
  renderCalls();
  renderRecent();
}

async function renderCalls() {
  const box = $("calls");
  let calls;
  try {
    calls = await ask(api.calls);
  } catch (e) {
    box.innerHTML = `<div class="empty">Couldn't load your calendar: ${esc(e.message)}</div>`;
    return;
  }
  box.innerHTML = "";
  if (!calls.length) box.innerHTML = '<div class="empty">No Google Meet calls in the next 7 days.</div>';
  for (const c of calls) {
    const row = document.createElement("div");
    row.className = "row" + (c.join && !c.declined ? "" : " dim");
    const tag = c.taggedPrivate ? '<span class="tag">#private in event</span>' : c.declined ? '<span class="tag">you declined</span>' : "";
    row.innerHTML = `<div class="info"><div class="title">${esc(c.title)}${tag}</div><div class="meta">${when(c.start)} · ${c.guests} invited</div></div>`;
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

async function renderRecent() {
  const box = $("recent");
  let notes = [];
  try {
    notes = await ask(api.recent);
  } catch {}
  box.innerHTML = "";
  if (!notes.length) box.innerHTML = '<div class="empty">No notes yet. They show up here after your first call.</div>';
  for (const n of notes) {
    const row = document.createElement("div");
    row.className = "row";
    const info = document.createElement("div");
    info.className = "info";
    const title = document.createElement(n.docUrl ? "button" : "div");
    title.className = n.docUrl ? "link title" : "title";
    title.textContent = n.title;
    if (n.docUrl) title.onclick = () => api.openDoc(n.docUrl);
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent =
      (n.start ? when(n.start) + " · " : "") +
      (n.docUrl ? `sent to ${n.sentTo} ${n.sentTo === 1 ? "person" : "people"}${n.improved ? " · improved with Whisper" : ""}` : "not sent yet");
    info.append(title, meta);
    row.append(info);
    box.append(row);
  }
}

$("def").onclick = () => flip($("def"), (v) => ask(api.setDefaultShare, v));
$("set-invite").onclick = () => flip($("set-invite"), (v) => ask(api.setPref, "autoInvite", v));
$("set-boot").onclick = () => flip($("set-boot"), (v) => ask(api.setPref, "startWithWindows", v));
$("key-form").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("key-save");
  $("home-err").textContent = "";
  btn.disabled = true;
  btn.textContent = "Checking…";
  try {
    await ask(api.setClaudeKey, $("key-input").value);
    $("key-input").value = "";
    state = await ask(api.state);
    renderKey();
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
};
$("btn-add-key").onclick = () => {
  $("settings").hidden = false;
  $("btn-settings").setAttribute("aria-expanded", "true");
  $("key-input").focus();
};
$("botname-form").onsubmit = async (e) => {
  e.preventDefault();
  $("home-err").textContent = "";
  try {
    state.botName = await ask(api.setBotName, $("botname-input").value);
    $("botname-input").blur();
    renderBot();
  } catch (err) {
    $("home-err").textContent = err.message;
  }
};
$("btn-botacct").onclick = async () => {
  const btn = $("btn-botacct");
  $("home-err").textContent = "";
  if (state.botAccount && !confirm("Remove the bot's Google account? It will join as a guest again, and calls need an Admit click.")) return;
  btn.disabled = true;
  if (!state.botAccount) {
    btn.textContent = "Waiting for sign-in…";
    $("botacct-meta").textContent = "Sign the bot's Gmail in, in the window that just opened. Use a spare Gmail, not your own.";
  }
  try {
    await ask(state.botAccount ? api.botSignOut : api.botSignIn);
  } catch (err) {
    $("home-err").textContent = err.message;
  } finally {
    btn.disabled = false;
    state = await ask(api.state);
    renderBot();
  }
};
$("btn-update").onclick = async () => {
  $("home-err").textContent = "";
  try {
    await ask(api.installUpdate);
  } catch (err) {
    $("home-err").textContent = err.message;
  }
};
$("set-awake").onclick = () => flip($("set-awake"), (v) => ask(api.setPref, "keepAwake", v));
$("bot-on").onclick = () =>
  flip($("bot-on"), async (v) => {
    await ask(api.setPaused, !v);
    state = await ask(api.state);
    renderStatus();
  });
for (const b of $("set-whisper").querySelectorAll("button")) {
  b.onclick = async () => {
    $("home-err").textContent = "";
    try {
      state.whisper = await ask(api.setPref, "whisperAccuracy", b.dataset.v);
      renderWhisper();
    } catch (e) {
      $("home-err").textContent = e.message;
    }
  };
}
$("btn-settings").onclick = () => {
  const open = $("settings").hidden;
  $("settings").hidden = !open;
  $("btn-settings").setAttribute("aria-expanded", String(open));
};
$("btn-signout").onclick = async () => {
  if (!confirm("Sign out of Minitely? The bot stops joining your calls until you sign in again.")) return;
  await ask(api.signOut);
  route();
};

api.onChanged(async () => {
  state = await ask(api.state);
  if (!$("v-home").hidden) renderStatus();
});
setInterval(async () => {
  if ($("v-home").hidden) return;
  state = await ask(api.state);
  renderStatus();
  renderCalls();
  renderRecent();
}, 60e3);

route();

// While Whisper downloads, show its progress every few seconds.
setInterval(async () => {
  if ($("v-home").hidden || !state?.whisper?.downloading) return;
  state = await ask(api.state);
  renderWhisper();
}, 3000);
