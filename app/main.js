// Minitely desktop app: window, tray icon, Google sign-in, setup and the control screen.
// The note-taking itself lives in ../engine (calendar watcher, Meet bot, Whisper, notes, delivery).
import { app, BrowserWindow, Tray, Menu, ipcMain, shell, safeStorage, nativeImage, powerSaveBlocker, nativeTheme, Notification } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ffmpegStatic from "ffmpeg-static";
import updaterPkg from "electron-updater";

const { autoUpdater } = updaterPkg;

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const ICON = path.join(ROOT, "assets", "icon-256.png");
const TRAY_ICON = path.join(ROOT, "assets", "icon-32.png");

// During development keep the app's data inside the project folder.
if (!app.isPackaged) app.setPath("userData", path.join(ROOT, ".userdata"));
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
  if (!key && engine.summarize.looksLikeKey(process.env.ANTHROPIC_API_KEY)) {
    key = process.env.ANTHROPIC_API_KEY.trim();
    secret.write(KEY_FILE, key);
  }
  // A placeholder or broken value is ignored (and dropped) rather than used.
  if (key && !engine.summarize.looksLikeKey(key)) {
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
function notify(title, body, page) {
  if (!(prefs().notify ?? true) || !Notification.isSupported()) return;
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
  ev.on("waiting", () => notify("The bot is waiting to be let in", `Click Admit in "${current()}" so it can take notes.`, "live"));
  ev.on("joined", () => notify("Minitely is in the call", `Taking notes in "${current()}".`, "live"));
  ev.on("sent", (e) => notify("Your notes are ready", `"${e.title}" went to ${e.people === 1 ? "you" : `${e.people} people`}.`, "notes"));
  ev.on("failed", (e) => notify(`Minitely couldn't take notes in "${e.title}"`, e.error, "home"));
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#07090f" : "#f4f7f5",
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
  win.show();
  win.focus();
}

function updateTray() {
  const s = watcher?.status() || {};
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
      : { set: false, claudeCode: engine.claudeCli.claudeCliAvailable() },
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

handle("calls", async (fresh) => {
  if (!auth) throw new Error("Not signed in");
  const s = prefs();
  const list = await engine.calendar.upcomingMeetings(auth);
  return list.map((m) => ({
    eventId: m.eventId,
    title: m.title,
    start: m.start,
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
handle("tasks", async () => engine.notes.listTasks(prefs().tasksDone || {}, prefs().tasksHidden || {}, prefs().taskAgeDays ?? 90));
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
  engine.settings.setPrefs({ tasksDone: drop(prefs().tasksDone), tasksHidden: drop(prefs().tasksHidden) });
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
handle("setTaskDone", async ({ key, done } = {}) => {
  key = String(key || "");
  if (!/^[a-z0-9-]+#[a-z0-9]+$/.test(key)) throw new Error("Unknown task");
  const all = { ...(prefs().tasksDone || {}) };
  if (done) all[key] = new Date().toISOString();
  else delete all[key];
  engine.settings.setPrefs({ tasksDone: all });
  return true;
});
handle("note", async (id) => engine.notes.readNote(String(id || ""), liveTitle()));
handle("live", async () => {
  const s = watcher?.status();
  return s?.busy ? engine.notes.liveCall(s.currentTitle) : null;
});

handle("setCall", async ({ eventId, key, value }) => {
  if (typeof eventId !== "string" || !["share", "join"].includes(key) || typeof value !== "boolean") throw new Error("Bad switch");
  engine.settings.setCallSwitch(eventId, key, value);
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
  if (!["autoInvite", "startWithWindows", "keepAwake", "announceInChat", "notify"].includes(key)) throw new Error("Unknown setting");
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
  return true;
});

handle("clearClaudeKey", async () => {
  fs.rmSync(KEY_FILE, { force: true });
  config.anthropicKey = "";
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
  ask: await import("../engine/ask.js"),
  events: await import("../engine/events.js"),
  watcher: await import("../engine/watcher.js"),
  whisper: await import("../engine/whisper.js"),
  summarize: await import("../engine/summarize.js"),
  invite: await import("../engine/invite.js"),
  claudeCli: await import("../engine/claude-cli.js"),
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
setupUpdates();
createWindow();
}
