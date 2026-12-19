// Switches set from the control page, saved in data/settings.json.
//   defaultShare: send notes to guests unless a call says otherwise
//   calls[eventId] = { share?: boolean, join?: boolean }
// Read fresh every time, so a switch flipped during a call still counts when the notes go out.
import fs from "node:fs";
import path from "node:path";
import { config, DATA_DIR } from "./config.js";

export const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

export function loadSettings() {
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
  } catch {}
  return { ...s, defaultShare: s.defaultShare ?? config.sendToAttendees, calls: s.calls || {} };
}

export function saveSettings(s) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = SETTINGS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, SETTINGS_FILE);
}

export function setCallSwitch(eventId, key, value) {
  const s = loadSettings();
  s.calls[eventId] = { ...(s.calls[eventId] || {}), [key]: value };
  saveSettings(s);
  return s;
}

export function setDefaultShare(value) {
  const s = loadSettings();
  s.defaultShare = value;
  saveSettings(s);
  return s;
}

/** Should guests get this call's notes? #private in the event always wins. */
export function shouldShare(meeting, s = loadSettings()) {
  if (meeting.private) return false;
  const own = meeting.eventId ? s.calls[meeting.eventId]?.share : undefined;
  return own ?? s.defaultShare;
}

/** "Attend for me": the user can't make this call, so the bot sits in for them. */
export function shouldAttend(meeting, s = loadSettings()) {
  return Boolean(meeting.eventId && s.calls[meeting.eventId]?.attend);
}

/** What the bot says in the chat when it attends for the user ("" = say nothing about it). */
export function attendMessage(meeting, s = loadSettings()) {
  return s.calls[meeting.eventId]?.attendMessage ?? defaultAttendMessage(s);
}
export const defaultAttendMessage = (s = loadSettings()) => `${s.firstName || "Someone on the invite"} can't make this call, so Minitely is taking notes for them.`;

/** Should the bot join this call at all? */
export function shouldJoin(meeting, s = loadSettings()) {
  if (shouldAttend(meeting, s)) return true;
  return (meeting.eventId ? s.calls[meeting.eventId]?.join : undefined) ?? true;
}

/** If Claude can't be reached: hold the notes until there's a summary (true), or send the transcript (false). */
export const waitForSummary = (s = loadSettings()) => s.waitForSummary ?? true;

/** App preferences from the setup screens (account, startWithWindows, autoInvite, setupDone...). */
export function setPrefs(patch) {
  const s = loadSettings();
  Object.assign(s, patch);
  saveSettings(s);
  return s;
}
