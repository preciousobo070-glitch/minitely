// The only bridge between the screens and the app. Each call returns { ok, data | error }.
const { contextBridge, ipcRenderer } = require("electron");

const call = (name, arg) => ipcRenderer.invoke(`minitely:${name}`, arg);

contextBridge.exposeInMainWorld("minitely", {
  state: () => call("state"),
  signIn: () => call("signIn"),
  cancelSignIn: () => call("cancelSignIn"),
  saveSetup: (answers) => call("saveSetup", answers),
  calls: () => call("calls"),
  recent: () => call("recent"),
  setCall: (eventId, key, value) => call("setCall", { eventId, key, value }),
  setDefaultShare: (value) => call("setDefaultShare", value),
  setPref: (key, value) => call("setPref", { key, value }),
  setPaused: (value) => call("setPaused", value),
  installUpdate: () => call("installUpdate"),
  joinNow: (what) => call("joinNow", what),
  notes: () => call("notes"),
  note: (id) => call("note", id),
  live: () => call("live"),
  setBotName: (name) => call("setBotName", name),
  botSignIn: () => call("botSignIn"),
  botSignOut: () => call("botSignOut"),
  setClaudeKey: (key) => call("setClaudeKey", key),
  clearClaudeKey: () => call("clearClaudeKey"),
  signOut: () => call("signOut"),
  openDoc: (url) => call("openDoc", url),
  openHelp: () => call("openHelp"),
  ask: (question) => call("ask", question),
  tasks: () => call("tasks"),
  setTaskDone: (key, done) => call("setTaskDone", { key, done }),
  hideTasks: (keys) => call("hideTasks", keys),
  deleteNote: (id, trashDoc) => call("deleteNote", { id, trashDoc }),
  onChanged: (fn) => ipcRenderer.on("minitely:changed", () => fn()),
  onGoto: (fn) => ipcRenderer.on("minitely:goto", (_e, page) => fn(String(page))),
});
