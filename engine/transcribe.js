// Turns the bot's audio recording into an accurate transcript with Whisper
// (whisper.cpp, free and running on this PC), then labels each line with who
// was speaking, using the timing of Meet's captions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { ensureWhisper, recordSpeed } from "./whisper.js";

// Which model and where it lives: see whisper.js.
export { WHISPER_DIR, whisperPaths } from "./whisper.js";

/** Whisper can run: it's downloaded the first time it's needed. */
export function whisperReady() {
  return !process.env.MINITELY_NO_WHISPER;
}

function run(cmd, args, { onLine } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let err = "";
    const feed = (d) => {
      const s = d.toString();
      err += s;
      if (err.length > 20000) err = err.slice(-20000);
      if (onLine) s.split(/\r?\n/).forEach((l) => l.trim() && onLine(l));
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (e) => reject(new Error(`Could not start ${path.basename(cmd)}: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} failed (${code}): ${err.slice(-400)}`))));
  });
}

/** Convert the WebM recording into 16 kHz mono WAV, which Whisper expects. */
async function toWav(input, output) {
  const ffmpeg = process.env.FFMPEG || "ffmpeg";
  await run(ffmpeg, ["-y", "-loglevel", "error", "-i", input, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", output]);
}

/** Who was speaking at time t (ms since the bot joined), judged from caption timing. */
export function speakerAt(captions, t) {
  let best = null;
  let bestDist = Infinity;
  for (const c of captions) {
    const start = c.at - 2000; // captions appear a moment after speech starts
    const end = (c.end ?? c.at) + 1000;
    const dist = t < start ? start - t : t > end ? t - end : 0;
    if (dist < bestDist) {
      bestDist = dist;
      best = c.speaker;
    }
  }
  return bestDist <= 15000 ? best : null;
}

/**
 * Transcribe a call. Returns entries [{speaker, text, at}] in the same shape as the caption transcript.
 * captions: the caption entries (for speaker names + timing). offsetMs: audio start minus bot join time.
 */
export async function transcribeCall({ audioFile, captions, offsetMs = 0, title = "", onProgress }) {
  // Downloads whisper.cpp and the model that suits this PC the first time it's needed.
  const { exe, model, name } = await ensureWhisper();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "nt-whisper-"));
  const wav = path.join(work, "call.wav");
  const outBase = path.join(work, "call");
  try {
    await toWav(audioFile, wav);
    // Names help Whisper spell people and the company correctly.
    const names = [...new Set(captions.map((c) => c.speaker))].join(", ");
    const prompt = `${title}. Speakers: ${names}.`.slice(0, 400);
    const threads = String(Math.max(1, os.cpus().length));
    const audioMs = Math.max(0, ((fs.statSync(wav).size - 44) / 32000) * 1000); // 16 kHz, 16-bit mono
    const started = Date.now();
    await run(
      exe,
      ["-m", model, "-f", wav, "-l", "en", "-t", threads, "-oj", "-of", outBase, "--prompt", prompt, "-pp"],
      { onLine: (l) => { const m = l.match(/progress\s*=\s*(\d+)%/); if (m && onProgress) onProgress(Number(m[1])); } }
    );
    recordSpeed(name, Date.now() - started, audioMs);
    const json = JSON.parse(fs.readFileSync(`${outBase}.json`, "utf8"));
    const segs = (json.transcription || [])
      .map((s) => ({ from: s.offsets?.from ?? 0, to: s.offsets?.to ?? 0, text: (s.text || "").trim() }))
      .filter((s) => s.text && !/^\[.*\]$/.test(s.text)); // drop "[BLANK_AUDIO]" etc.

    // Label each segment with a speaker, then join neighbours from the same person.
    const out = [];
    let lastSpeaker = null;
    for (const s of segs) {
      const t = offsetMs + (s.from + s.to) / 2;
      const speaker = speakerAt(captions, t) || lastSpeaker || "Unknown speaker";
      lastSpeaker = speaker;
      const prev = out[out.length - 1];
      if (prev && prev.speaker === speaker) prev.text += " " + s.text;
      else out.push({ speaker, text: s.text, at: offsetMs + s.from });
    }
    return out;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
