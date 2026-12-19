// Minitely desktop app: window, tray icon, Google sign-in, setup and the control screen.
// The note-taking itself lives in ../engine (calendar watcher, Meet bot, Whisper, notes, delivery).
import { app, BrowserWindow, Tray, Menu, ipcMain, shell, safeStorage, nativeImage, powerSaveBlocker, nativeTheme, Notification, powerMonitor, clipboard } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffmpegStatic from "ffmpeg-static";
import updaterPkg from "electron-updater";

const { autoUpdater } = updaterPkg;

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const ICON = path.join(ROOT, "assets", "icon-256.png");
const LIVE_DOT = path.join(ROOT, "assets", "live-dot.png"); // on the taskbar icon while the bot is in a call
const TRAY_ICON = path.join(ROOT, "assets", "icon-32.png");

// During development keep the app's data inside the project folder.
if (!app.isPackaged) app.setPath("userData", process.env.MINITELY_USER_DIR || path.join(ROOT, ".userdata"));
if (!app.requestSingleInstanceLock()) app.quit();

// During development, settings like BOT_EMAIL can come from .env (never shipped).
if (!app.isPackaged && fs.existsSync(path.join(ROOT, ".env"))) process.loadEnvFile(path.join(ROOT, ".env"));

// The engine reads these when it loads, so set them before importing it.
const DATA = path.join(app.getPath("userData"), "data");
process.env.MINITELY_DATA_DIR = DATA;
process.env.MINITELY_TOOLS_DIR = path.join(app.getPath("userData"), "tools");
// ffmpeg (turns the call recording into audio Whisper can read) ships inside Minitely.
// In the installed app it's unpacked next to the app archive so Windows can run it.
if (!process.env.FFMPEG && ffmpegStatic) process.env.FFMPEG = ffmpegStatic.replace("app.asar", "app.asar.unpacked");

// Everything the app and bot print also goes to a log file, for when something goes wrong.
fs.mkdirSync(DATA, { recursive: true });
const LOG_FILE = path.join(DATA, "minitely.log");
try {
  if (fs.statSync(LOG_FILE).size > 5e6) fs.renameSync(LOG_FILE, LOG_FILE + ".old");
} catch {}
for (const level of ["log", "warn", "error"]) {
  const original = console[level].bind(console);
  console[level] = (...a) => {
    original(...a);
    const line = a.map((x) => (x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))).join(" ");
    fs.appendFile(LOG_FILE, `${new Date().toISOString()} ${line}\n`, () => {});
  };
}
process.env.MINITELY_CREDENTIALS = app.isPackaged
  ? path.join(process.resourcesPath, "credentials.json")
  : path.join(ROOT, "config", "credentials.json");

// Loaded in init() once Electron is ready (a top-level await here stalls Electron's startup).
const engine = {};
let config;

// Google tokens are encrypted with Windows' own protection for this user account.
const TOKEN_FILE = path.join(DATA, "google-token.bin");
const configureEngineAuth = () => engine.auth.configureAuth({
  openUrl: (url) => shell.openExternal(url),
  store: {
    read() {
      if (!fs.existsSync(TOKEN_FILE)) return null;
      const buf = fs.readFileSync(TOKEN_FILE);
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString("utf8");
      return JSON.parse(text);
    },
    write(tokens) {
      fs.mkdirSync(DATA, { recursive: true });
      const text = JSON.stringify(tokens);
      fs.writeFileSync(TOKEN_FILE, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text);
    },
    clear: () => fs.rmSync(TOKEN_FILE, { force: true }),
  },
});

// The user's Claude API key, encrypted the same way as the Google sign-in.
const KEY_FILE = path.join(DATA, "claude-key.bin");
const secret = {
  read(file) {
    if (!fs.existsSync(file)) return "";
    const buf = fs.readFileSync(file);
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString("utf8");
  },
  write(file, text) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text);
  },
};
function loadClaudeKey() {
  let key = secret.read(KEY_FILE);
  // Development: a key in .env is moved into the encrypted store once.
  if (!key && engine.route.looksLikeKey(process.env.ANTHROPIC_API_KEY)) {
    key = process.env.ANTHROPIC_API_KEY.trim();
    secret.write(KEY_FILE, key);
  }
  // A placeholder or broken value is ignored (and dropped) rather than used.
  if (key && !engine.route.looksLikeKey(key)) {
    fs.rmSync(KEY_FILE, { force: true });
    key = "";
  }
  config.anthropicKey = key;
}

let win = null;
let tray = null;
let quitting = false;
let watcher = null;
let auth = null;

function prefs() {
  return engine.settings.loadSettings();
}

/** First name for the greeting, from the Google account. Never blocks start-up; the user can change it in Settings. */
async function learnFirstName() {
  try {
    const name = await engine.auth.getDisplayName(auth);
    engine.settings.setPrefs({ firstName: cleanName(name.split(/\s+/)[0]) });
    win?.webContents.send("minitely:changed");
  } catch (e) {
    console.log("[name] couldn't read it from Google:", e.message);
  }
}
const cleanName = (s) => String(s || "").replace(/[<>]/g, "").trim().slice(0, 30);

/** Desktop notifications for the moments that matter. Clicking one opens the right page. */
function notify(title, body, page, always = false) {
  if (!(always || (prefs().notify ?? true)) || !Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON, silent: false });
  n.on("click", () => {
    showWindow();
    if (page) win?.webContents.send("minitely:goto", page);
  });
  n.on("show", () => console.log("[notify] shown:", title));
  n.on("failed", (_e, err) => console.log("[notify] Windows refused it:", err));
  n.show();
}

function listenForMoments() {
  const ev = engine.events.events;
  if (!app.isPackaged) globalThis.minitelyDev = { events: ev }; // lets the developer fire test notifications
  const current = () => watcher?.status().currentTitle || "your call";
  for (const name of ["sent", "empty", "improved", "needs-summary"]) ev.on(name, () => win?.webContents.send("minitely:notes"));
  const attending = () => Boolean(watcher?.status().attending);
  ev.on("waiting", () => notify("The bot is waiting to be let in", attending() ? `It's attending "${current()}" for you. Ask someone in the call to click Admit.` : `Click Admit in "${current()}" so it can take notes.`, "live"));
  ev.on("joined", () => notify(attending() ? "Minitely is attending for you" : "Minitely is in the call", `Taking notes in "${current()}".`, "live"));
  ev.on("switching", (e) => notify(`Leaving "${e.from}"`, `Minitely is going to attend "${e.to}" for you. You'll get the notes from "${e.from}" up to here.`, "home"));
  // You're not there to notice, so these also go to your own email.
  const tellByEmail = (subject, text) =>
    engine.deliver.notifyOwner({ auth, subject, html: `<p>${text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</p>` }).catch((e) => console.log("[attend] couldn't email you:", e.message));
  ev.on("sent", (e) => {
    if (e.id) engine.settings.setPrefs({ finishedQueue: { ...(prefs().finishedQueue || {}), [e.id]: 0 } });
    setTimeout(runFinished, 2e3);
  });
  ev.on("sent", (e) => {
    const went = `"${e.title}" went to ${e.people === 1 ? "you" : `${e.people} people`}.`;
    const missed = e.uninvited || [];
    if (e.attend) return notify("Your catch-up is ready", `What you missed in "${e.title}".`, `note:${e.id}`);
    if (!missed.length) return notify("Your notes are ready", went, e.id ? `note:${e.id}` : "notes");
    const who = missed.length === 1 ? missed[0] : missed.length === 2 ? missed.join(" and ") : `${missed[0]} and ${missed.length - 1} others`;
    notify("Your notes are ready", `${went} ${who} wasn't on the invite, so didn't get them. Click to send.`, `note:${e.id}`);
  });
  ev.on("empty", (e) => e.attend && tellByEmail(`${e.reason === "nobody-joined" ? "Nobody joined" : "Nothing was said in"} "${e.title}"`, `Minitely attended "${e.title}" for you. ${e.reason === "nobody-joined" ? "Nobody else joined while it waited" : "People joined, but nothing was said"}, so there are no notes.`));
  ev.on("failed", (e) => e.attend && tellByEmail(`Minitely couldn't attend "${e.title}" for you`, `Minitely couldn't attend "${e.title}" for you: ${e.error}. You may want to ask someone in the call for notes.`));
  ev.on("needs-summary", (e) =>
    notify(
      e.why === "chat" ? "Your call needs its summary" : "Your notes are waiting for Claude",
      e.why === "chat" ? `Click to add the summary for "${e.title}" from Claude. Nobody gets the notes until you do.` : `Claude couldn't write the summary for "${e.title}" yet. Minitely keeps trying.`,
      `note:${e.id}`
    )
  );
  ev.on("empty", (e) => notify(e.reason === "nobody-joined" ? "Nobody joined the call" : "Nothing was said in the call", `No notes were made or sent for "${e.title}".`, `note:${e.id}`));
  ev.on("failed", (e) => notify(`Minitely couldn't ${e.attend ? "attend" : "take notes in"} "${e.title}"`, e.error, "home"));
}

/** Load the signed-in account into the engine and start the bot. */
async function activate() {
  if (!engine.auth.isSignedIn()) return false;
  auth = engine.auth.getAuthClient();
  const p = prefs();
  if (!p.account) engine.settings.setPrefs({ account: await engine.auth.getAccountEmail(auth) });
  config.ownerEmail = prefs().account;
  if (prefs().firstName === undefined) learnFirstName();
  config.botEmail = (prefs().botEmail || "").toLowerCase();
  config.botName = prefs().botName || "Minitely";
  config.announceInChat = prefs().announceInChat ?? true;
  nativeTheme.themeSource = prefs().theme || "system";
  startBot();
  return true;
}

let awakeBlocker = null;

/** Called whenever the bot starts or ends a call. */
function botChanged() {
  const busy = Boolean(watcher?.status().busy);
  // Keep the PC from sleeping while the bot is in a call (sleep would cut the recording short).
  if (busy && awakeBlocker === null && (prefs().keepAwake ?? true)) awakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  if (!busy && awakeBlocker !== null) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = null;
  }
  updateTray();
  win?.webContents.send("minitely:changed");
}

function startBot() {
  const p = prefs();
  if (watcher || !auth || !p.setupDone || p.paused) return;
  watcher = engine.watcher.startWatcher({ auth, onChange: botChanged });
  botChanged();
  // Fetch Whisper now (in the background) so the first call doesn't have to wait for it.
  if (!process.env.MINITELY_NO_WHISPER) {
    engine.whisper.ensureWhisper().catch((e) => console.log("[whisper] download failed, will retry after the next call:", e.message));
  }
}

function stopBot() {
  watcher?.stop();
  watcher = null;
  botChanged();
}

/** Put the bot's account on upcoming calls you host (when that's switched on). */
async function runInvites() {
  const p = prefs();
  if (!auth || !p.autoInvite || !p.botEmail || p.paused) return;
  if (!engine.auth.hasScope(engine.auth.INVITE_SCOPE)) return;
  try {
    await engine.invite.inviteBot(auth, p.botEmail);
  } catch (e) {
    console.log("[invite] failed:", e.message);
  }
}

// ---- Task reminders (the rules are in engine/reminders.js) ----
const reminderCfg = () => ({ ...engine.reminders.DEFAULTS, ...(prefs().reminders || {}) });
const allTasks = () => engine.notes.listTasks(prefs().tasksDone || {}, prefs().tasksHidden || {}, prefs().taskAgeDays ?? 90);
const reminderInput = (last) => ({ now: new Date(), cfg: reminderCfg(), tasks: allTasks(), rules: prefs().taskReminders || {}, firstName: prefs().firstName, last });

async function sendReminder(channel, r) {
  const { title, body, subject, html } = engine.reminders.compose(r, { rules: prefs().taskReminders || {}, name: prefs().firstName });
  if (channel === "desktop") notify(title, body, "tasks", true);
  else await engine.deliver.notifyOwner({ auth, subject, html });
  console.log(`[reminder] ${channel}: ${title}`);
}

let reminding = false;
let emailRetryAt = 0;
/** Every minute, and when the PC wakes: send whatever is due. Each channel keeps its own place, so an email waits for the internet. */
async function runReminders() {
  if (reminding || !auth || !prefs().setupDone) return;
  reminding = true;
  try {
    for (const channel of ["desktop", "email"]) {
      const cfg = reminderCfg();
      const saved = prefs().reminderLast || {};
      const mark = (day) => engine.settings.setPrefs({ reminderLast: { ...(prefs().reminderLast || {}), [channel]: day } });
      if (!saved[channel]) {
        mark(engine.reminders.baseline(new Date(), cfg));
        continue;
      }
      const input = reminderInput(saved[channel]);
      if (!cfg.on) input.tasks = []; // still warn about emails going to other people
      const r = engine.reminders.dueNow(input);
      if (!r) continue;
      const plan = r.day === engine.reminders.ymd(new Date()) ? guestPlan() : null;
      if (plan) r.guests = plan;
      if ((!r.tasks && !plan) || (cfg.via !== "both" && cfg.via !== channel)) {
        mark(r.day);
        continue;
      }
      if (channel === "email" && Date.now() < emailRetryAt) continue;
      try {
        await sendReminder(channel, r);
        mark(r.day);
        // Only what you've been warned about can go out.
        if (plan) engine.settings.setPrefs({ guestPlan: { day: r.day, at: plan.at, keys: plan.list.map((g) => g.task.key) } });
      } catch (e) {
        emailRetryAt = Date.now() + 5 * 60e3;
        console.log("[reminder] email didn't go out, trying again in 5 minutes:", e.message);
      }
    }
    await runGuests();
  } catch (e) {
    console.log("[reminder] failed:", e.message);
  } finally {
    reminding = false;
  }
}

// ---- "Is this done?": did this call mention a finished task? (engine/finished.js) ----
let checkingFinished = false;
let finishedRetryAt = 0;
/** Goes through calls waiting to be checked. Kept in settings, so closing the app doesn't lose one. */
async function runFinished() {
  if (checkingFinished || Date.now() < finishedRetryAt) return;
  checkingFinished = true;
  const queue = () => prefs().finishedQueue || {};
  const drop = (id) => {
    const { [id]: _gone, ...left } = queue();
    engine.settings.setPrefs({ finishedQueue: left });
  };
  try {
    for (const id of Object.keys(queue())) {
      let note;
      try {
        note = engine.notes.readNote(id);
      } catch {
        drop(id); // deleted since
        continue;
      }
      if (note.noSummary || !engine.route.automatic()) {
        drop(id); // Minitely can't ask Claude by itself
        continue;
      }
      try {
        const tasks = engine.finished.earlierTasks(allTasks(), note);
        const found = await engine.finished.findFinished({ title: note.title, start: note.start, entries: note.transcript, tasks });
        // You may have ticked some off while Claude was reading.
        const open = new Set(allTasks().filter((t) => !t.done).map((t) => t.key));
        const ask = found.filter((f) => open.has(f.key));
        if (ask.length) {
          const add = Object.fromEntries(ask.map(({ key, who, quote }) => [key, { who, quote, noteId: id, title: note.title, start: note.start }]));
          engine.settings.setPrefs({ maybeDone: { ...(prefs().maybeDone || {}), ...add } });
          const first = tasks.find((t) => t.key === ask[0].key);
          notify(ask.length === 1 ? "Is this done?" : `Are these ${ask.length} tasks done?`, `${first.task}. ${ask[0].who} mentioned it on "${note.title}".`.slice(0, 220), "tasks");
          win?.webContents.send("minitely:notes");
        }
        console.log(`[finished] "${note.title}": checked ${tasks.length} open task(s), asking about ${ask.length}`);
        drop(id);
      } catch (e) {
        const tries = (queue()[id] || 0) + 1;
        if (tries >= 5) drop(id);
        else engine.settings.setPrefs({ finishedQueue: { ...queue(), [id]: tries } });
        finishedRetryAt = Date.now() + 10 * 60e3;
        console.log(`[finished] couldn't check "${note.title}" (try ${tries} of 5): ${e.message}`);
        return;
      }
    }
  } finally {
    checkingFinished = false;
  }
}

// ---- Reminding other people (the rules are in engine/guests.js) ----
const guestInput = () => {
  const p = prefs();
  const ok = new Map();
  return {
    now: new Date(),
    tasks: allTasks().filter((t) => !p.maybeDone?.[t.key]), // waiting for your "Is this done?" answer
    people: p.people || {},
    sent: p.guestSent || {},
    firstName: p.firstName,
    allowed: (id) => {
      if (!ok.has(id)) ok.set(id, Boolean(p.remindGuests?.[id]) && canAutoRemind(engine.notes.readNote(id)));
      return ok.get(id);
    },
  };
};
const canAutoRemind = (n) => !n.private && engine.settings.shouldShare({ private: n.private, eventId: n.eventId });

/** Today's emails to other people, to put in your own reminder. Keeps the time you were first told. */
function guestPlan() {
  const list = engine.guests.dueGuests(guestInput());
  const now = new Date();
  const old = prefs().guestPlan;
  if (old?.day === engine.reminders.ymd(now)) {
    const left = list.filter((g) => old.keys.includes(g.task.key));
    return left.length && new Date(old.at) > now ? { at: old.at, list: left } : null;
  }
  const at = engine.guests.sendTime(now);
  return at && list.length ? { at: at.toISOString(), list } : null;
}

const guestBusy = new Set();
async function emailGuest(email, tasks) {
  const today = engine.reminders.ymd(new Date());
  if (guestBusy.has(email) || prefs().guestSent?.[email] === today) throw new Error("You've already reminded this person today. One a day is the limit, so it doesn't annoy them.");
  guestBusy.add(email);
  const { subject, html } = engine.guests.composeGuest({ tasks, from: prefs().firstName, ownerEmail: config.ownerEmail });
  const before = { guestSent: prefs().guestSent || {}, guestLog: prefs().guestLog || {} };
  // Written down first: if the answer from Google gets lost, better no second email than two.
  engine.settings.setPrefs({
    guestSent: { ...before.guestSent, [email]: today },
    guestLog: { ...before.guestLog, ...Object.fromEntries(tasks.map((t) => [t.key, today])) },
  });
  try {
    await engine.deliver.emailPerson({ auth, to: email, subject, html });
    console.log(`[guests] reminded ${email} about ${tasks.length} task(s)`);
  } catch (e) {
    const neverSent = Boolean(e.response) || ["ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH"].includes(e.code) || /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH/.test(e.message);
    if (neverSent) engine.settings.setPrefs(before);
    throw neverSent ? e : new Error("Lost the connection while sending. It may have gone out, so check your Sent mail.");
  } finally {
    guestBusy.delete(email);
  }
}

let guestRetryAt = 0;
async function runGuests() {
  if (Date.now() < guestRetryAt) return;
  const out = engine.guests.guestsToSend({ plan: prefs().guestPlan, ...guestInput() });
  for (const { email, tasks } of out) {
    try {
      await emailGuest(email, tasks);
      notify(`Reminded ${tasks[0].owner}`, tasks.map((t) => t.task).join(". ").slice(0, 200), "tasks", true);
    } catch (e) {
      guestRetryAt = Date.now() + 5 * 60e3;
      console.log("[guests] didn't send, trying again in 5 minutes:", e.message);
    }
  }
  if (out.length) win?.webContents.send("minitely:notes");
}

/** One person's open tasks, their address, and the email as it would go out. */
function guestDraft({ key, keys, email } = {}) {
  const p = prefs();
  const open = allTasks().filter((t) => !t.done);
  const task = open.find((t) => t.key === String(key));
  if (!task || !engine.guests.isTheirs(task, p.firstName)) throw new Error("That task isn't there any more.");
  const who = engine.guests.personKey(task.owner);
  const all = open.filter((t) => engine.guests.personKey(t.owner) === who);
  const want = Array.isArray(keys) ? keys.map(String) : [task.key];
  const tasks = all.filter((t) => want.includes(t.key));
  const known = p.people?.[who] || "";
  const to = email === undefined ? known || engine.guests.guessEmail(task.owner, engine.notes.readNote(task.noteId).invited, [config.ownerEmail, p.botEmail]) : String(email).trim().toLowerCase();
  const mail = tasks.length ? engine.guests.composeGuest({ tasks, from: p.firstName, ownerEmail: config.ownerEmail }) : null;
  return { who, owner: task.owner, email: to, known: Boolean(known), all: all.map((t) => ({ key: t.key, task: t.task })), tasks, subject: mail?.subject || "", text: mail?.text || "" };
}

/** What Settings shows: the choices, and when the next one goes out. */
function reminderState() {
  const cfg = reminderCfg();
  const saved = prefs().reminderLast || {};
  const last = saved[cfg.via === "email" ? "email" : "desktop"] || engine.reminders.baseline(new Date(), cfg);
  const next = cfg.on ? engine.reminders.nextAt(reminderInput(last)) : null;
  return { ...cfg, next: next ? next.toISOString() : null };
}

// ---- Calls waiting for a summary (engine/route.js says who writes it) ----
let finishingWaiting = false;
const RETRY_AFTER = [5, 10, 30, 60, 120, 240]; // minutes between tries when Claude can't be reached
const REMIND_AFTER = [2, 20]; // hours, when the summary is yours to add
async function runWaiting() {
  if (finishingWaiting || !auth || !prefs().setupDone) return;
  finishingWaiting = true;
  try {
    for (const w of engine.notes.listWaiting()) {
      const gaveUp = w.why === "failed" && (w.tries || 0) > RETRY_AFTER.length;
      const mine = !engine.route.automatic() || w.hasNotes || gaveUp;
      if (mine) {
        const hours = (Date.now() - Date.parse(w.since)) / 3600e3;
        const due = REMIND_AFTER.filter((h) => hours >= h).length;
        if (due > (w.reminded || 0)) {
          engine.notes.markReminded(w.id, due);
          notify(`"${w.title}" hasn't been sent yet`, w.hasNotes ? "The summary is in, but the notes didn't go out. Click to send them." : "It's waiting for its summary. Click to add it, or to send the transcript alone.", `note:${w.id}`);
        }
        continue;
      }
      const wait = RETRY_AFTER[Math.min(w.tries || 0, RETRY_AFTER.length) - 1] || 0;
      if (w.why === "failed" && Date.now() - Date.parse(w.at) < wait * 60e3) continue;
      try {
        await engine.pipeline.finishWaiting(engine.notes.callParts(w.id).file);
      } catch (e) {
        console.log(`[waiting] "${w.title}" still couldn't be sent:`, e.message);
      }
    }
  } finally {
    finishingWaiting = false;
  }
}

// ---- Automatic updates (installed app only), from the GitHub releases ----
let update = null; // { version, ready }

function setupUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.logger = { info: (m) => console.log("[update]", m), warn: (m) => console.log("[update]", m), error: (m) => console.log("[update] error:", m), debug: () => {} };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", (i) => (update = { version: i.version, ready: false }));
  autoUpdater.on("update-downloaded", (i) => {
    update = { version: i.version, ready: true };
    updateTray();
    win?.webContents.send("minitely:changed");
  });
  autoUpdater.on("error", (e) => console.log("[update] check failed:", e.message));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 60e3);
  setInterval(check, 6 * 3600e3);
  // Install by itself in the small hours, never during a call.
  setInterval(() => {
    const h = new Date().getHours();
    if (update?.ready && !watcher?.status().busy && h >= 2 && h < 5 && !win?.isVisible()) installUpdate();
  }, 10 * 60e3);
}

function installUpdate() {
  if (!update?.ready) return false;
  if (watcher?.status().busy) throw new Error("The bot is in a call. Minitely will update after it.");
  quitting = true;
  stopBot();
  autoUpdater.quitAndInstall(true, true); // silent, then reopen Minitely
  return true;
}

function setPaused(paused) {
  engine.settings.setPrefs({ paused });
  if (paused) stopBot();
  else startBot();
  updateTray();
}

function applyStartWithWindows(on) {
  // Starts hidden in the tray. During development Windows runs Electron with this project folder.
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] });
  else app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: [ROOT, "--hidden"] });
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 720,
    minHeight: 560,
    title: "Minitely",
    icon: ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#101b17" : "#dfe8dd",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(here, "ui", "index.html"));
  win.once("ready-to-show", () => {
    if (!process.argv.includes("--hidden")) win.show();
  });
  // Closing the window keeps Minitely running by the clock, so it can still join calls.
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  // Links (Docs, Google pages) open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // If the screen ever crashes or fails to load, log why and load it again instead of staying blank.
  win.webContents.on("render-process-gone", (_e, d) => {
    console.log("[minitely] screen crashed:", d.reason);
    if (!quitting) setTimeout(() => win?.loadFile(path.join(here, "ui", "index.html")), 500);
  });
  win.webContents.on("did-fail-load", (_e, code, desc) => console.log("[minitely] screen failed to load:", code, desc));
  win.webContents.on("console-message", (e) => {
    if (e.level === "error") console.log("[minitely] screen error:", e.message);
  });
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  const s = watcher?.status() || {};
  if (process.platform === "win32") win?.setOverlayIcon(s.busy ? nativeImage.createFromPath(LIVE_DOT) : null, s.busy ? "Minitely is in a call" : "");
  const paused = Boolean(auth && prefs().paused);
  const status = !auth ? "Not signed in" : s.busy ? `In a call: ${s.currentTitle}` : watcher ? "Watching your calendar" : "Bot paused";
  tray.setToolTip(`Minitely: ${status}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Minitely", click: showWindow },
      { label: status, enabled: false },
      ...(auth && prefs().setupDone ? [{ label: paused ? "Resume the bot" : "Pause the bot", click: () => setPaused(!paused) }] : []),
      ...(update?.ready ? [{ label: `Restart to update (v${update.version})`, click: () => { try { installUpdate(); } catch {} } }] : []),
      { type: "separator" },
      {
        label: "Quit Minitely",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
}

// ---- What the screens can ask for ----
const handle = (name, fn) =>
  ipcMain.handle(`minitely:${name}`, async (_e, arg) => {
    try {
      return { ok: true, data: await fn(arg) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

handle("state", async () => {
  const p = prefs();
  return {
    signedIn: Boolean(auth),
    account: p.account || null,
    firstName: p.firstName || "",
    setupDone: Boolean(p.setupDone),
    defaultShare: p.defaultShare,
    autoInvite: Boolean(p.autoInvite && p.botEmail && engine.auth.hasScope(engine.auth.INVITE_SCOPE)),
    startWithWindows: p.startWithWindows ?? true,
    keepAwake: p.keepAwake ?? true,
    notify: p.notify ?? true,
    taskAgeDays: p.taskAgeDays ?? 90,
    reminders: reminderState(),
    announceInChat: p.announceInChat ?? true,
    theme: p.theme || "system",
    paused: Boolean(p.paused),
    bot: watcher ? { running: true, ...watcher.status() } : { running: false },
    whisper: engine.whisper.whisperStatus(),
    botName: p.botName || "Minitely",
    botAccount: p.botEmail || null,
    version: app.getVersion(),
    update,
    claudeKey: config.anthropicKey
      ? { set: true, hint: "…" + config.anthropicKey.slice(-4) }
      : { set: false },
    summaryBy: engine.route.summaryRoute(p),
    waitForSummary: engine.settings.waitForSummary(p),
  };
});

handle("signIn", async () => {
  await engine.auth.interactiveLogin();
  engine.settings.setPrefs({ account: undefined, firstName: undefined });
  await activate();
  updateTray();
  showWindow();
  return { account: prefs().account };
});

handle("cancelSignIn", async () => engine.auth.cancelLogin());

handle("saveSetup", async ({ share, botName, startWithWindows }) => {
  const name = String(botName || "").replace(/\s+/g, " ").trim().slice(0, 40) || "Minitely";
  config.botName = name;
  engine.settings.setPrefs({
    defaultShare: Boolean(share),
    botName: name,
    startWithWindows: Boolean(startWithWindows),
    setupDone: true,
  });
  applyStartWithWindows(Boolean(startWithWindows));
  startBot();
  updateTray();
  return true;
});

// Connect Claude. People sign in inside Claude or Claude Code, never in Minitely.
const CLAUDE_PAGES = { chat: "https://claude.ai/new", signup: "https://claude.ai", install: "https://code.claude.com/docs/en/setup" };
handle("claudeStatus", async () => engine.claudeCli.claudeCliStatus());
handle("openClaude", async (what) => {
  if (!CLAUDE_PAGES[what]) throw new Error("Unknown page");
  await shell.openExternal(CLAUDE_PAGES[what]);
  return true;
});
handle("setSummaryBy", async (by) => {
  if (!engine.route.ROUTES.includes(by)) throw new Error("Unknown choice");
  engine.settings.setPrefs({ summaryBy: by });
  setTimeout(runWaiting, 1000);
  return true;
});
const waitingNote = (id) => {
  const n = engine.notes.callParts(String(id || ""));
  if (!n.data.waiting || n.data.delivered) throw new Error("These notes have already been sent.");
  return n;
};
let stopWatching = () => {};
/** Claude's answer was copied: bring Minitely to the front with it filled in. Sending is still the user's click. */
function answerCopied(id, text) {
  console.log("[claude] picked up the copied answer");
  showWindow();
  // Windows often won't let an app take the front by itself; this does it without staying on top.
  win.setAlwaysOnTop(true);
  win.focus();
  win.setAlwaysOnTop(false);
  win.webContents.send("minitely:answer", { id, text });
  setTimeout(() => {
    if (win && !win.isFocused()) notify("Claude's summary is ready", "Click to check it and send the notes.", `note:${id}`);
  }, 800);
}
/** Copies the request and the transcript, then opens Claude. The user pastes and presses send. */
handle("copyForClaude", async (id) => {
  id = String(id || "");
  clipboard.writeText(engine.pipeline.requestText(waitingNote(id).file));
  stopWatching();
  stopWatching = engine.route.watchForAnswer({ id, read: () => clipboard.readText(), found: (text) => answerCopied(id, text) });
  await shell.openExternal(CLAUDE_PAGES.chat);
  return true;
});
handle("checkSummary", async ({ id, text } = {}) => engine.route.parseAnswer(text, id));
handle("addSummary", async ({ id, text } = {}) => {
  if (!auth) throw new Error("Sign in with Google first.");
  const r = await engine.pipeline.finishWaiting(waitingNote(id).file, engine.route.parseAnswer(text, id));
  stopWatching();
  return { people: (r.delivered?.recipients || []).length };
});
/** "none": the transcript alone. Otherwise try again: ask Claude, or just send if the summary is already in. */
handle("sendWaiting", async ({ id, without } = {}) => {
  if (!auth) throw new Error("Sign in with Google first.");
  const r = await engine.pipeline.finishWaiting(waitingNote(id).file, without ? "no-summary" : undefined);
  if (!r.delivered) throw new Error(`Claude still couldn't write it${r.waiting?.error ? `: ${r.waiting.error}` : "."}`);
  stopWatching();
  return { people: r.delivered.recipients.length };
});

handle("calls", async (fresh) => {
  if (!auth) throw new Error("Not signed in");
  const s = prefs();
  const list = await engine.calendar.upcomingMeetings(auth);
  return list.map((m) => ({
    eventId: m.eventId,
    title: m.title,
    start: m.start,
    end: m.end,
    attend: engine.settings.shouldAttend(m, s),
    attendMessage: engine.settings.attendMessage(m, s),
    guests: m.attendees.length,
    declined: m.declined,
    taggedPrivate: m.private,
    share: engine.settings.shouldShare(m, s),
    join: engine.settings.shouldJoin(m, s),
    live: Date.parse(m.start) - 5 * 60e3 <= Date.now() && Date.now() < Date.parse(m.end),
  }));
});

const MEET_LINK = /^(?:https?:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#].*)?$/i;

handle("joinNow", async ({ eventId, url } = {}) => {
  if (!auth) throw new Error("Not signed in");
  if (!watcher) throw new Error(prefs().paused ? "The bot is paused. Resume it first." : "The bot isn't running yet.");
  const list = await engine.calendar.upcomingMeetings(auth, 1);
  let m;
  if (eventId) {
    m = list.find((c) => c.eventId === eventId);
    if (!m) throw new Error("That call isn't on your calendar any more.");
  } else {
    const code = MEET_LINK.exec(String(url || "").trim())?.[1]?.toLowerCase();
    if (!code) throw new Error("That doesn't look like a Google Meet link (meet.google.com/abc-defg-hij).");
    const meetUrl = `https://meet.google.com/${code}`;
    // If it's a call on your calendar, use its title and guest list; otherwise notes go to you only.
    m = list.find((c) => (c.meetUrl || "").toLowerCase().includes(code)) || {
      eventId: null, key: meetUrl, title: "Google Meet call", start: new Date().toISOString(), end: null, meetUrl, attendees: [], organizer: "",
    };
  }
  watcher.joinNow({ ...m, key: `${m.key}#manual-${Date.now()}` });
  return m.title;
});

handle("recent", async () => engine.dashboard.recentNotes());
const liveTitle = () => (watcher?.status().busy ? watcher.status().currentTitle : null);
handle("notes", async () => engine.notes.listNotes(liveTitle()));
handle("ask", async (question) => engine.ask.askMeetings(String(question || "")));
handle("tasks", async () => {
  const p = prefs();
  const rules = p.taskReminders || {};
  const plan = p.guestPlan?.day === engine.reminders.ymd(new Date()) && new Date(p.guestPlan.at) > new Date() ? p.guestPlan : null;
  const going = plan ? engine.guests.dueGuests(guestInput()).map((g) => g.task.key).filter((k) => plan.keys.includes(k)) : [];
  return allTasks().map((t) => ({ ...t, maybe: (!t.done && p.maybeDone?.[t.key]) || null, theirs: engine.guests.isTheirs(t, p.firstName), reminded: p.guestLog?.[t.key] || null, goingAt: going.includes(t.key) ? plan.at : null, bell: engine.reminders.bellOf(t, rules[t.key], p.firstName), stale: engine.reminders.isStale(t, rules[t.key]) }));
});
handle("guestDraft", async (arg) => {
  const { tasks, ...d } = guestDraft(arg);
  return d;
});
handle("remindGuest", async (arg = {}) => {
  if (!auth) throw new Error("Sign in with Google first.");
  const d = guestDraft(arg);
  if (!engine.guests.EMAIL.test(d.email)) throw new Error(`Check ${d.owner}'s email address.`);
  if (d.email === config.ownerEmail.toLowerCase()) throw new Error("That's your own address.");
  if (!d.tasks.length) throw new Error("Pick at least one task.");
  await emailGuest(d.email, d.tasks);
  engine.settings.setPrefs({ people: { ...(prefs().people || {}), [d.who]: d.email } });
  return { owner: d.owner, email: d.email };
});
handle("notDone", async (key) => {
  const { [String(key)]: _gone, ...left } = prefs().maybeDone || {};
  engine.settings.setPrefs({ maybeDone: left });
  return true;
});
handle("dontSend", async (key) => {
  const plan = prefs().guestPlan;
  if (plan) engine.settings.setPrefs({ guestPlan: { ...plan, keys: plan.keys.filter((k) => k !== String(key)) } });
  return true;
});
/** The people with tasks in one call, for its "Remind them automatically" card. */
function guestAuto(id) {
  const p = prefs();
  const n = engine.notes.readNote(String(id || ""));
  const theirs = allTasks().filter((t) => t.noteId === n.id && !t.done && engine.guests.isTheirs(t, p.firstName));
  const people = [...new Map(theirs.map((t) => [engine.guests.personKey(t.owner), t.owner])).entries()].map(([who, name]) => {
    const mine = theirs.filter((t) => engine.guests.personKey(t.owner) === who);
    return { who, name, email: p.people?.[who] || engine.guests.guessEmail(name, n.invited, [config.ownerEmail, p.botEmail]), known: Boolean(p.people?.[who]), tasks: mine.length, dated: mine.filter((t) => t.dueDate).length };
  });
  return { on: Boolean(p.remindGuests?.[n.id]), allowed: canAutoRemind(n), people, late: reminderCfg().time >= "18:00" };
}
handle("guestAuto", async (id) => guestAuto(id));
handle("setGuestAuto", async ({ id, on, people } = {}) => {
  const now = guestAuto(id);
  if (on) {
    if (!now.allowed) throw new Error("Sharing is off for this call, so nobody else is emailed about it.");
    const add = {};
    for (const x of now.people) {
      const e = String(people?.[x.who] ?? "").trim().toLowerCase();
      if (!e) continue;
      if (!engine.guests.EMAIL.test(e)) throw new Error(`Check ${x.name}'s email address.`);
      if (e === config.ownerEmail.toLowerCase()) throw new Error(`That's your own address, not ${x.name}'s.`);
      add[x.who] = e;
    }
    if (!Object.keys(add).length) throw new Error("Add at least one person's email address first.");
    engine.settings.setPrefs({ people: { ...(prefs().people || {}), ...add } });
  }
  const all = { ...(prefs().remindGuests || {}) };
  if (on) all[String(id)] = true;
  else delete all[String(id)];
  engine.settings.setPrefs({ remindGuests: all });
  return guestAuto(id);
});
handle("setTaskReminder", async ({ key, action } = {}) => {
  key = String(key || "");
  if (!/^[a-z0-9-]+#[a-z0-9]+$/.test(key)) throw new Error("Unknown task");
  const { ymd, addDays } = engine.reminders;
  const today = ymd(new Date());
  const all = { ...(prefs().taskReminders || {}) };
  const { mute, until, on, ...keep } = all[key] || {};
  if (action === "on") all[key] = { ...keep, on: true };
  else if (action === "off") all[key] = { ...keep, mute: true };
  else if (action === "tomorrow") all[key] = { ...keep, on: true, until: addDays(today, 1) };
  else if (action === "nextweek") all[key] = { ...keep, on: true, until: addDays(today, (8 - new Date().getDay()) % 7 || 7) };
  else if (action === "keep") all[key] = { ...all[key], kept: today };
  else throw new Error("Unknown choice");
  engine.settings.setPrefs({ taskReminders: all });
  return true;
});
handle("setReminders", async (patch = {}) => {
  const was = reminderCfg();
  const cfg = { ...was };
  if ("on" in patch) cfg.on = Boolean(patch.on);
  if ("every" in patch) cfg.every = ["daily", "weekdays", "weekly"].includes(patch.every) ? patch.every : was.every;
  if ("via" in patch) cfg.via = ["both", "desktop", "email"].includes(patch.via) ? patch.via : was.via;
  if ("weekday" in patch) cfg.weekday = [0, 1, 2, 3, 4, 5, 6].includes(Number(patch.weekday)) ? Number(patch.weekday) : was.weekday;
  if ("time" in patch) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(patch.time))) throw new Error("Pick a time, like 09:00.");
    cfg.time = String(patch.time);
  }
  engine.settings.setPrefs({ reminders: cfg });
  // Switched back on: start from now, don't catch up on the time it was off.
  if (cfg.on && !was.on) {
    const day = engine.reminders.baseline(new Date(), cfg);
    engine.settings.setPrefs({ reminderLast: { desktop: day, email: day } });
  }
  return reminderState();
});
handle("remindNow", async () => {
  if (!auth) throw new Error("Sign in with Google first.");
  const cfg = reminderCfg();
  const rules = prefs().taskReminders || {};
  const tasks = allTasks().filter((t) => !t.done && engine.reminders.bellOf(t, rules[t.key], prefs().firstName).state === "on");
  if (!tasks.length) throw new Error("You have no open tasks to be reminded about.");
  for (const channel of ["desktop", "email"]) if (cfg.via === "both" || cfg.via === channel) await sendReminder(channel, { tasks });
  return { count: tasks.length, via: cfg.via };
});
handle("hideTasks", async (keys) => {
  const ok = (Array.isArray(keys) ? keys : []).map(String).filter((k) => /^[a-z0-9-]+#[a-z0-9]+$/.test(k));
  const hidden = { ...(prefs().tasksHidden || {}) };
  for (const k of ok) hidden[k] = new Date().toISOString();
  engine.settings.setPrefs({ tasksHidden: hidden });
  return ok.length;
});
handle("deleteNote", async ({ id, trashDoc } = {}) => {
  id = String(id || "");
  const { docId } = engine.notes.deleteNote(id, liveTitle());
  // Forget its ticked and removed tasks too.
  const drop = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !k.startsWith(`${id}#`)));
  engine.settings.setPrefs({ tasksDone: drop(prefs().tasksDone), tasksHidden: drop(prefs().tasksHidden), taskReminders: drop(prefs().taskReminders), guestLog: drop(prefs().guestLog), maybeDone: Object.fromEntries(Object.entries(drop(prefs().maybeDone) || {}).filter(([, m]) => m.noteId !== id)) });
  const { [id]: _gone, ...autos } = prefs().remindGuests || {};
  engine.settings.setPrefs({ remindGuests: autos });
  let docTrashed = false;
  if (trashDoc && docId && auth) {
    try {
      await engine.auth.trashDriveFile(auth, docId);
      docTrashed = true;
    } catch (e) {
      console.log("[notes] couldn't move the Doc to the bin:", e.message);
    }
  }
  return { docTrashed, hadDoc: Boolean(docId) };
});
handle("sendNoteTo", async ({ id, emails } = {}) => {
  id = String(id || "");
  const list = [...new Set(String(emails || "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!list.length) throw new Error("Type an email address first.");
  if (list.length > 10) throw new Error("Send to 10 people or fewer at a time.");
  const bad = list.filter((e) => !/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(e));
  if (bad.length) throw new Error(`That doesn't look like an email address: ${bad.join(", ")}`);
  if (!auth) throw new Error("Sign in with Google first.");
  const info = engine.notes.deliveryInfo(id);
  const { sent, failed } = await engine.deliver.sendNotesTo({ auth, ...info, emails: list });
  const recipients = engine.notes.addRecipients(id, sent);
  return { sent, failed, recipients };
});
handle("setTaskDone", async ({ key, done } = {}) => {
  key = String(key || "");
  if (!/^[a-z0-9-]+#[a-z0-9]+$/.test(key)) throw new Error("Unknown task");
  const all = { ...(prefs().tasksDone || {}) };
  if (done) all[key] = new Date().toISOString();
  else delete all[key];
  const { [key]: _asked, ...maybeDone } = prefs().maybeDone || {};
  engine.settings.setPrefs({ tasksDone: all, maybeDone });
  return true;
});
handle("note", async (id) => {
  const n = engine.notes.readNote(String(id || ""), liveTitle());
  const me = [config.ownerEmail.toLowerCase(), config.botEmail];
  // Who it will go to once it has a summary, with today's sharing choice for that call.
  if (n.waiting) n.willGoTo = [config.ownerEmail, ...(engine.settings.shouldShare({ private: n.private, eventId: n.eventId }) ? n.invited.filter((e) => !me.includes(e)) : [])];
  return n;
});
handle("live", async () => {
  const s = watcher?.status();
  return s?.busy ? engine.notes.liveCall(s.currentTitle) : null;
});

handle("setCall", async ({ eventId, key, value }) => {
  if (typeof eventId !== "string" || !["share", "join"].includes(key) || typeof value !== "boolean") throw new Error("Bad switch");
  engine.settings.setCallSwitch(eventId, key, value);
  if (key === "join" && !value) engine.settings.setCallSwitch(eventId, "attend", false);
  return true;
});

/** "Attend for me" on one call. message: what the bot says in the chat ("" = nothing). */
handle("setAttend", async ({ eventId, on, message } = {}) => {
  if (typeof eventId !== "string" || !eventId || typeof on !== "boolean") throw new Error("Bad switch");
  if (on && !watcher) throw new Error(prefs().paused ? "The bot is paused. Turn it back on first, or it can't attend." : "The bot isn't running yet.");
  if (on) {
    const text = String(message ?? "").replace(/\s+/g, " ").trim();
    if (text.length > 400) throw new Error("Keep the chat message under 400 characters.");
    engine.settings.setCallSwitch(eventId, "attendMessage", text);
    engine.settings.setCallSwitch(eventId, "join", true);
  }
  engine.settings.setCallSwitch(eventId, "attend", on);
  return true;
});
handle("retryCatchup", async (id) => {
  id = String(id || "");
  const note = engine.notes.readNote(id, liveTitle());
  if (!note.catchup || note.status === "recording") throw new Error("There's no catch-up for this call.");
  const c = await engine.pipeline.makeCatchup(path.join(DATA, "meetings", `${note.id}.json`));
  if (c.failed) throw new Error(`Still couldn't write it: ${c.failed}`);
  return true;
});

handle("setDefaultShare", async (value) => engine.settings.setDefaultShare(Boolean(value)) && true);

handle("setPref", async ({ key, value }) => {
  if (key === "whisperAccuracy") {
    if (!["auto", ...Object.keys(engine.whisper.MODELS)].includes(value)) throw new Error("Unknown accuracy");
    engine.settings.setPrefs({ whisperAccuracy: value });
    // Get the newly chosen model ready in the background.
    engine.whisper.ensureWhisper().catch((e) => console.log("[whisper] download failed:", e.message));
    return engine.whisper.whisperStatus();
  }
  if (key === "autoInvite" && value) {
    if (!prefs().botEmail) throw new Error("Sign in a bot account first");
    // Needs permission to edit your calendar events, asked for only now.
    if (!engine.auth.hasScope(engine.auth.INVITE_SCOPE)) {
      await engine.auth.interactiveLogin({ extraScopes: [engine.auth.INVITE_SCOPE] });
      auth = engine.auth.getAuthClient();
      stopBot();
      startBot();
      showWindow();
    }
    engine.settings.setPrefs({ autoInvite: true });
    runInvites();
    return true;
  }
  if (key === "taskAgeDays") {
    const days = Number(value);
    if (![0, 30, 90, 365].includes(days)) throw new Error("Unknown choice");
    engine.settings.setPrefs({ taskAgeDays: days });
    return true;
  }
  if (key === "firstName") {
    engine.settings.setPrefs({ firstName: cleanName(value) });
    return true;
  }
  if (key === "theme") {
    if (!["light", "dark", "system"].includes(value)) throw new Error("Unknown theme");
    engine.settings.setPrefs({ theme: value });
    nativeTheme.themeSource = value;
    return true;
  }
  if (!["autoInvite", "startWithWindows", "keepAwake", "announceInChat", "notify", "waitForSummary"].includes(key)) throw new Error("Unknown setting");
  engine.settings.setPrefs({ [key]: Boolean(value) });
  if (key === "announceInChat") config.announceInChat = Boolean(value);
  if (key === "startWithWindows") applyStartWithWindows(Boolean(value));
  return true;
});

handle("setClaudeKey", async (key) => {
  key = String(key || "").trim();
  await engine.summarize.testKey(key);
  secret.write(KEY_FILE, key);
  config.anthropicKey = key;
  engine.settings.setPrefs({ summaryBy: "key" });
  return true;
});

handle("clearClaudeKey", async () => {
  fs.rmSync(KEY_FILE, { force: true });
  config.anthropicKey = "";
  if (prefs().summaryBy === "key") engine.settings.setPrefs({ summaryBy: undefined });
  return true;
});

handle("setBotName", async (name) => {
  name = String(name || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (!name) throw new Error("Give the bot a name");
  engine.settings.setPrefs({ botName: name });
  config.botName = name;
  return name;
});

// Signing the bot's browser in or out needs its profile, so the bot pauses meanwhile.
async function withBotStopped(fn) {
  if (watcher?.status().busy) throw new Error("The bot is in a call right now. Try again after it ends.");
  const wasRunning = Boolean(watcher);
  stopBot();
  try {
    return await fn();
  } finally {
    if (wasRunning) startBot();
  }
}

handle("botSignIn", async () =>
  withBotStopped(async () => {
    const { signInBot } = await import("../engine/bot-account.js");
    const email = await signInBot();
    if (email === (prefs().account || "").toLowerCase()) {
      const { signOutBot } = await import("../engine/bot-account.js");
      await signOutBot();
      throw new Error("That's your own account. The bot needs a separate Gmail, so it can join your calls as a guest of yours.");
    }
    engine.settings.setPrefs({ botEmail: email });
    config.botEmail = email;
    setTimeout(runInvites, 1000);
    showWindow();
    return email;
  })
);

handle("botSignOut", async () =>
  withBotStopped(async () => {
    const { signOutBot } = await import("../engine/bot-account.js");
    await signOutBot();
    engine.settings.setPrefs({ botEmail: undefined, autoInvite: false });
    config.botEmail = "";
    return true;
  })
);

handle("installUpdate", async () => installUpdate());

handle("setPaused", async (value) => {
  setPaused(Boolean(value));
  return true;
});

handle("signOut", async () => {
  stopBot();
  await engine.auth.signOut();
  engine.settings.setPrefs({ account: undefined, firstName: undefined, setupDone: false });
  auth = null;
  config.ownerEmail = "";
  updateTray();
  return true;
});

handle("openHelp", async () => shell.openExternal("https://github.com/preciousobo070-glitch/minitely/issues"));

handle("openDoc", async (url) => {
  if (!/^https:\/\/docs\.google\.com\//.test(url)) throw new Error("Not a Google Docs link");
  await shell.openExternal(url);
  return true;
});

// ---- Start ----
app.on("second-instance", showWindow);
app.on("before-quit", () => {
  quitting = true;
  stopBot();
});
app.on("window-all-closed", () => {}); // stay running in the tray

app.whenReady().then(init);

async function init() {
Object.assign(engine, {
  config: await import("../engine/config.js"),
  auth: await import("../engine/google-auth.js"),
  calendar: await import("../engine/calendar.js"),
  settings: await import("../engine/settings.js"),
  dashboard: await import("../engine/dashboard.js"),
  notes: await import("../engine/notes.js"),
  deliver: await import("../engine/deliver.js"),
  ask: await import("../engine/ask.js"),
  events: await import("../engine/events.js"),
  watcher: await import("../engine/watcher.js"),
  pipeline: await import("../engine/pipeline.js"),
  whisper: await import("../engine/whisper.js"),
  summarize: await import("../engine/summarize.js"),
  invite: await import("../engine/invite.js"),
  reminders: await import("../engine/reminders.js"),
  guests: await import("../engine/guests.js"),
  finished: await import("../engine/finished.js"),
  claudeCli: await import("../engine/claude-cli.js"),
  route: await import("../engine/route.js"),
});
config = engine.config.config;
nativeTheme.themeSource = prefs().theme || "system";
configureEngineAuth();
loadClaudeKey();
app.setAppUserModelId("com.minitely.app");
listenForMoments();
tray = new Tray(nativeImage.createFromPath(TRAY_ICON));
tray.on("click", showWindow);
// Keep the Windows start-up entry in step with the setting (it may point at an old location).
if (prefs().setupDone) applyStartWithWindows(prefs().startWithWindows ?? true);
try {
  await activate();
} catch (e) {
  console.log("[minitely] could not load the saved sign-in:", e.message);
  auth = null;
}
updateTray();
setInterval(updateTray, 30e3);
runInvites();
setInterval(runInvites, 15 * 60e3);
setTimeout(runReminders, 5e3);
setInterval(runReminders, 60e3);
setTimeout(runFinished, 20e3);
setInterval(runFinished, 60e3);
setTimeout(runWaiting, 25e3);
setInterval(runWaiting, 60e3);
powerMonitor.on("resume", () => setTimeout(runReminders, 10e3));
setupUpdates();
createWindow();
}
