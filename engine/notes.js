// Reads the saved meeting files for the app's Notes and "In a call" pages.
import fs from "node:fs";
import path from "node:path";
import { MEETINGS_DIR } from "./config.js";

const ID = /^[a-z0-9-]+$/; // file names are built by pipeline.js from a date and a slug

function load(id) {
  if (!ID.test(id)) throw new Error("Unknown note");
  const file = path.join(MEETINGS_DIR, `${id}.json`);
  if (!fs.existsSync(file)) throw new Error("That note isn't on this PC any more.");
  return { file, data: JSON.parse(fs.readFileSync(file, "utf8")) };
}

/** liveTitle: the call the bot is in right now, if any. Unfinished files from other calls were interrupted. */
function statusOf(d, liveTitle) {
  if (d.recording?.partial || (!d.recording && !d.delivered)) return liveTitle && d.meeting?.title === liveTitle ? "recording" : "interrupted";
  if (d.delivered?.docUrl) return d.whisper?.updatedAt ? "improved" : "sent";
  return "not-sent";
}

/** Every saved call, newest first, for the Notes list. */
export function listNotes(liveTitle = null, limit = 50) {
  if (!fs.existsSync(MEETINGS_DIR)) return [];
  return fs
    .readdirSync(MEETINGS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const id = f.slice(0, -5);
        const d = JSON.parse(fs.readFileSync(path.join(MEETINGS_DIR, f), "utf8"));
        const owner = (d.delivered?.recipients || [])[0];
        return {
          id,
          title: d.meeting?.title,
          start: d.meeting?.start || d.delivered?.at || null,
          status: statusOf(d, liveTitle),
          docUrl: d.delivered?.docUrl || null,
          sentTo: d.delivered?.recipients?.length || 0,
          onlyMe: Boolean(d.delivered) && (d.delivered.recipients || []).length <= 1 && Boolean(owner),
        };
      } catch {
        return null;
      }
    })
    .filter((x) => x && x.title)
    .sort((a, b) => String(b.start).localeCompare(String(a.start)) || b.id.localeCompare(a.id))
    .slice(0, limit);
}

/** One call's notes, the better (Whisper) version when there is one. */
export function readNote(id, liveTitle = null) {
  const { data: d } = load(id);
  const improved = Boolean(d.whisper?.updatedAt);
  const notes = (improved && d.whisper.notes) || d.notes || null;
  const entries = (improved && d.whisper.entries?.length ? d.whisper.entries : d.recording?.entries) || [];
  const speakers = [...new Set(entries.map((e) => e.speaker).filter(Boolean))];
  return {
    id,
    title: d.meeting?.title,
    start: d.meeting?.start,
    status: statusOf(d, liveTitle),
    private: Boolean(d.meeting?.private),
    speakers,
    summary: notes?.summary || [],
    actions: notes?.action_points || [],
    noSummary: Boolean(notes?.noKey),
    transcript: entries.map((e) => ({ speaker: e.speaker, text: e.text, at: e.at })),
    startedAt: d.recording?.joinedAt || null,
    leftAt: d.recording?.leftAt || null,
    endReason: d.recording?.endReason || null,
    delivered: d.delivered ? { docUrl: d.delivered.docUrl, recipients: d.delivered.recipients || [], at: d.delivered.at } : null,
    whisper: improved ? { at: d.whisper.updatedAt, minutes: d.whisper.minutes } : null,
  };
}

/** A steady key for an action point: the note plus the task's wording (survives a Whisper rewrite reordering them). */
function taskKey(id, task) {
  let h = 0;
  for (const c of String(task)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return `${id}#${(h >>> 0).toString(36)}`;
}

/**
 * Every action point from every call, newest call first.
 * done / hidden: { key: isoTime } from settings. maxAgeDays: leave out calls older than this (0 = keep all).
 */
export function listTasks(done = {}, hidden = {}, maxAgeDays = 0) {
  const out = [];
  const cutoff = maxAgeDays > 0 ? Date.now() - maxAgeDays * 86400e3 : 0;
  for (const n of listNotes(null, 500)) {
    if (cutoff && n.start && Date.parse(n.start) < cutoff) continue;
    let d;
    try {
      d = readNote(n.id);
    } catch {
      continue;
    }
    for (const a of d.actions) {
      if (!a?.task) continue;
      const key = taskKey(n.id, a.task);
      if (hidden[key]) continue;
      out.push({ key, task: a.task, owner: a.owner || "", due: a.due || "", noteId: n.id, title: n.title, start: n.start, done: Boolean(done[key]) });
    }
  }
  return out;
}

/** Delete a call's files from this PC: its notes and its audio. Returns what the Google Doc was, if any. */
export function deleteNote(id, liveTitle = null) {
  const { file, data: d } = load(id);
  if (statusOf(d, liveTitle) === "recording") throw new Error("The bot is still recording this call. Delete it after the call ends.");
  for (const f of fs.readdirSync(MEETINGS_DIR)) {
    if (f === `${id}.json` || f.startsWith(`${id}.`)) fs.rmSync(path.join(MEETINGS_DIR, f), { force: true });
  }
  if (fs.existsSync(file)) throw new Error("Couldn't delete the note. Is the file open somewhere?");
  return { docId: d.delivered?.docId || null };
}

/** The call the bot is in right now: the newest file still being recorded. */
export function liveCall(title) {
  if (!fs.existsSync(MEETINGS_DIR)) return null;
  const files = fs
    .readdirSync(MEETINGS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ f, t: fs.statSync(path.join(MEETINGS_DIR, f)).birthtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f, t } of files.slice(0, 5)) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(MEETINGS_DIR, f), "utf8"));
      if (statusOf(d, title) !== "recording") continue;
      const entries = d.recording?.entries || [];
      return {
        title: d.meeting?.title,
        start: d.meeting?.start,
        end: d.meeting?.end,
        startedAt: t,
        guests: (d.meeting?.attendees || []).length,
        lines: entries.length,
        transcript: entries.slice(-40).map((e) => ({ speaker: e.speaker, text: e.text, at: e.at })),
      };
    } catch {}
  }
  return null;
}
