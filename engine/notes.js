// Reads the saved meeting files for the app's Notes and "In a call" pages.
import fs from "node:fs";
import path from "node:path";
import { MEETINGS_DIR } from "./config.js";
import { isDay, parseDue } from "./reminders.js";

const ID = /^[a-z0-9-]+$/; // file names are built by pipeline.js from a date and a slug

function load(id) {
  if (!ID.test(id)) throw new Error("Unknown note");
  const file = path.join(MEETINGS_DIR, `${id}.json`);
  if (!fs.existsSync(file)) throw new Error("That note isn't on this PC any more.");
  return { file, data: JSON.parse(fs.readFileSync(file, "utf8")) };
}

const distinctWords = (entries) => new Set((entries || []).flatMap((e) => String(e?.text || "").toLowerCase().match(/[\p{L}\p{N}']+/gu) || [])).size;

/**
 * Did Whisper really hear the call? On silent audio it makes up repeated filler
 * ("Thank you. Thank you."), so compare different words, not the total.
 */
export function whisperHeard(entries, captions) {
  const heard = distinctWords(entries);
  return heard >= 15 && heard >= distinctWords(captions) * 0.4;
}

/** True only when the Whisper pass actually replaced the notes (it heard the call). */
export function whisperUsed(d) {
  return Boolean(d.whisper?.updatedAt && !d.whisper.skipped && d.whisper.notes && whisperHeard(d.whisper.entries, d.recording?.entries));
}

/** The second pass may reword tasks, but it never removes all of them. */
export function keepTasks(better, quick) {
  return better.action_points?.length || !quick?.action_points?.length ? better : { ...better, action_points: quick.action_points };
}

function nameWords(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

/**
 * People who spoke in the call but aren't on the invite (so they got no notes).
 * Meet only gives the bot names, not emails, so a speaker counts as invited when a
 * word of their name appears in one of the invited email addresses (Dana -> dana.lee@...).
 */
export function uninvitedSpeakers(d, botName = "Minitely") {
  const handles = [...(d.meeting?.attendees || []), d.meeting?.organizer, ...(d.delivered?.recipients || [])]
    .filter(Boolean)
    .map((e) => String(e).toLowerCase().split("@")[0].replace(/[^a-z]/g, ""));
  const speakers = [...new Set((d.recording?.entries || []).map((e) => e.speaker).filter(Boolean))];
  return speakers.filter((s) => {
    if (/^(you|someone|unknown|unknown speaker)$/i.test(s.trim())) return false;
    if (s.trim().toLowerCase() === String(botName).toLowerCase() || /note ?taker|minitely/i.test(s)) return false;
    const words = nameWords(s);
    return words.length > 0 && !words.some((w) => handles.some((h) => h.includes(w)));
  });
}

/** What's needed to send a delivered note to more people. */
export function deliveryInfo(id) {
  const { data: d } = load(id);
  if (!d.delivered?.docId) throw new Error("These notes haven't been sent yet, so there's no Doc to share.");
  return {
    meeting: d.meeting,
    notes: (whisperUsed(d) && keepTasks(d.whisper.notes, d.notes)) || d.notes,
    docId: d.delivered.docId,
    docUrl: d.delivered.docUrl,
    recipients: d.delivered.recipients || [],
  };
}

/** Remember extra people the notes were sent to after the call. */
export function addRecipients(id, emails) {
  const { file, data: d } = load(id);
  const all = new Set((d.delivered.recipients || []).map((e) => e.toLowerCase()));
  for (const e of emails) all.add(e.toLowerCase());
  d.delivered.recipients = [...all];
  d.delivered.extra = [...new Set([...(d.delivered.extra || []), ...emails])];
  fs.writeFileSync(file, JSON.stringify(d, null, 2));
  return d.delivered.recipients;
}

/** liveTitle: the call the bot is in right now, if any. Unfinished files from other calls were interrupted. */
function statusOf(d, liveTitle) {
  if (d.recording?.partial || (!d.recording && !d.delivered)) return liveTitle && d.meeting?.title === liveTitle ? "recording" : "interrupted";
  if (d.delivered?.docUrl) return whisperUsed(d) ? "improved" : "sent";
  if (d.skipped) return d.skipped;
  if (d.waiting) return "waiting";
  return "not-sent";
}

/** The saved file for a call, and its parts for writing a summary. */
export function callParts(id) {
  const { file, data: d } = load(id);
  return { file, data: d, title: d.meeting?.title, start: d.meeting?.start, entries: d.recording?.entries || [] };
}

/** Calls whose notes haven't gone out because they have no summary yet. */
export function listWaiting() {
  return listNotes(null, 500).filter((n) => n.status === "waiting").map((n) => ({ id: n.id, title: n.title, start: n.start, ...load(n.id).data.waiting, hasNotes: Boolean(load(n.id).data.notes) }));
}

/** Remember how often the user was reminded about a waiting call. */
export function markReminded(id, reminded) {
  const { file, data: d } = load(id);
  if (!d.waiting) return;
  d.waiting.reminded = reminded;
  fs.writeFileSync(file, JSON.stringify(d, null, 2));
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
  const improved = whisperUsed(d);
  const notes = (improved && keepTasks(d.whisper.notes, d.notes)) || d.notes || null;
  const entries = (improved && d.whisper.entries?.length ? d.whisper.entries : d.recording?.entries) || [];
  const speakers = [...new Set(entries.map((e) => e.speaker).filter(Boolean))];
  return {
    id,
    title: d.meeting?.title,
    start: d.meeting?.start,
    status: statusOf(d, liveTitle),
    private: Boolean(d.meeting?.private),
    eventId: d.meeting?.eventId || null,
    invited: d.meeting?.attendees || [],
    speakers,
    uninvited: d.delivered && !d.meeting?.private ? uninvitedSpeakers(d) : [],
    summary: notes?.summary || [],
    actions: notes?.action_points || [],
    noSummary: Boolean(notes?.noKey),
    waiting: d.waiting && !d.delivered ? { why: d.waiting.why, since: d.waiting.since, error: d.waiting.error || "" } : null,
    transcript: entries.map((e) => ({ speaker: e.speaker, text: e.text, at: e.at })),
    startedAt: d.recording?.joinedAt || null,
    leftAt: d.recording?.leftAt || null,
    endReason: d.recording?.endReason || null,
    catchup: d.catchup || null,
    delivered: d.delivered ? { docUrl: d.delivered.docUrl, recipients: d.delivered.recipients || [], extra: d.delivered.extra || [], at: d.delivered.at } : null,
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
      out.push({ key, task: a.task, owner: a.owner || "", due: a.due || "", dueDate: isDay(a.due_date) ? a.due_date : parseDue(a.due, n.start), docUrl: n.docUrl, noteId: n.id, title: n.title, start: n.start, done: Boolean(done[key]) });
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
