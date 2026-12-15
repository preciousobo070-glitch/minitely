// Glue: record a call -> save it -> summarize -> deliver -> (later) improve with Whisper.
// Every step saves to data/meetings/<file>.json so a failure can be retried with
// `npm run reprocess -- <file>` (quick notes) or `npm run improve -- <file>` (Whisper).
import fs from "node:fs";
import path from "node:path";
import { config, MEETINGS_DIR, requireOwnerEmail } from "./config.js";
import { recordMeeting } from "./bot.js";
import { summarize } from "./summarize.js";
import { deliver, updateDoc, notifyOwner } from "./deliver.js";
import { getAuthClient } from "./google-auth.js";
import { transcribeCall, whisperReady } from "./transcribe.js";
import { events } from "./events.js";

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "call";

export function meetingFilePath(meeting, { fresh = false } = {}) {
  fs.mkdirSync(MEETINGS_DIR, { recursive: true });
  const stamp = new Date(meeting.start || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const base = path.join(MEETINGS_DIR, `${stamp}-${slug(meeting.title)}`);
  let file = `${base}.json`;
  for (let n = 2; fresh && fs.existsSync(file); n++) file = `${base}-part${n}.json`;
  return file;
}

const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Quick notes from the captions: summarize + deliver a saved meeting file. */
export async function processSaved(file) {
  requireOwnerEmail();
  const data = load(file);
  const entries = data.recording?.entries || [];
  if (!data.notes || data.notes.noKey) {
    console.log(`[pipeline] ${entries.length} caption lines; writing notes with Claude...`);
    data.notes = await summarize({ title: data.meeting.title, entries });
  }
  save(file, data);
  const auth = getAuthClient();
  data.delivered = await deliver({ auth, meeting: data.meeting, notes: data.notes, entries });
  data.delivered.at = new Date().toISOString();
  save(file, data);
  console.log(`[pipeline] done: ${data.delivered.docUrl}`);
  events.emit("sent", { title: data.meeting.title, docUrl: data.delivered.docUrl, people: (data.delivered.recipients || []).length, file });
  return data;
}

/**
 * Accurate version: transcribe the audio with Whisper, rewrite the notes from it,
 * and replace the contents of the same Google Doc (same link everyone already has).
 * Only you get an email about it, so guests aren't emailed twice.
 */
export async function improveWithWhisper(file) {
  const data = load(file);
  const audio = data.recording?.audio;
  if (!audio?.file || !fs.existsSync(audio.file)) throw new Error("No audio recording for this call");
  if (!data.delivered?.docId) throw new Error("Quick notes weren't delivered yet, nothing to update");

  console.log(`[whisper] transcribing "${data.meeting.title}" (this can take a while)...`);
  let lastPct = -10;
  const started = Date.now();
  const entries = await transcribeCall({
    audioFile: audio.file,
    captions: data.recording.entries || [],
    offsetMs: audio.offsetMs || 0,
    title: data.meeting.title,
    onProgress: (p) => {
      if (p >= lastPct + 10) {
        lastPct = p;
        console.log(`[whisper] ${p}%`);
      }
    },
  });
  data.whisper = { entries, minutes: Math.round((Date.now() - started) / 60000) };
  save(file, data);
  console.log(`[whisper] done in ${data.whisper.minutes} min, ${entries.length} turns; rewriting notes...`);

  data.whisper.notes = await summarize({ title: data.meeting.title, entries });
  save(file, data);

  const auth = getAuthClient();
  await updateDoc({
    auth,
    docId: data.delivered.docId,
    meeting: data.meeting,
    notes: data.whisper.notes,
    entries,
    transcriptNote: "Transcript made from the call audio with Whisper. Speaker names come from Meet's captions, so a few lines may be credited to the wrong person.",
  });
  data.whisper.updatedAt = new Date().toISOString();
  save(file, data);
  await notifyOwner({
    auth,
    subject: `Improved notes ready: ${data.meeting.title}`,
    html: `<p>The notes for <b>${data.meeting.title}</b> now use the accurate Whisper transcript.</p><p><a href="${data.delivered.docUrl}">Open the updated Doc</a> (same link the guests already have).</p>`,
  });
  console.log(`[whisper] Doc updated: ${data.delivered.docUrl}`);
  return data;
}

/** Join, record, deliver quick notes, then improve with Whisper in the background. */
export async function runMeeting(meeting) {
  const file = meetingFilePath(meeting, { fresh: true });
  const data = { meeting, recording: null, notes: null, delivered: null };
  save(file, data);
  console.log(`[pipeline] "${meeting.title}" -> ${file}`);
  data.recording = await recordMeeting({
    meetUrl: meeting.meetUrl,
    scheduledEnd: meeting.end,
    audioFile: config.recordAudio ? file.replace(/\.json$/, ".webm") : null,
    onProgress: (entries) => {
      data.recording = { partial: true, entries };
      save(file, data);
    },
  });
  save(file, data);
  if (!data.recording.entries.length) {
    console.log("[pipeline] nothing was said (or captions failed); sending notes anyway so you know.");
  }
  const result = await processSaved(file);

  if (config.recordAudio && data.recording.audio && whisperReady()) {
    // Don't hold up the calendar watcher: the next call can start while this runs.
    result.improving = improveWithWhisper(file).catch((e) => console.log(`[whisper] failed: ${e.message}`));
  }
  return result;
}
