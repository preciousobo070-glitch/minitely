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
  setBotName: (name) => call("setBotName", name),
  botSignIn: () => call("botSignIn"),
  botSignOut: () => call("botSignOut"),
  setClaudeKey: (key) => call("setClaudeKey", key),
  clearClaudeKey: () => call("clearClaudeKey"),
  signOut: () => call("signOut"),
  openDoc: (url) => call("openDoc", url),
  onChanged: (fn) => ipcRenderer.on("minitely:changed", () => fn()),
});
