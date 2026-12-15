// Whisper setup: which model suits this PC, and downloading it when it's first needed.
//   Fast      base.en     ~60 MB   quickest, fine for clear calls
//   Balanced  small.en    ~190 MB  good accuracy, about real time on an average laptop
//   Accurate  large-v3-turbo ~574 MB  best accuracy, needs a fast PC
// "Auto" starts from the PC's cores and memory, then learns from how long real calls take.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TOOLS_DIR } from "./config.js";
import { loadSettings, setPrefs } from "./settings.js";

export const WHISPER_DIR = path.join(TOOLS_DIR, "whisper");
const BIN_URL = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip";
const MODEL_URL = (file) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${file}`;

export const MODELS = {
  fast: { label: "Fast", file: "ggml-base.en-q5_1.bin", mb: 60 },
  balanced: { label: "Balanced", file: "ggml-small.en-q5_1.bin", mb: 190 },
  accurate: { label: "Accurate", file: "ggml-large-v3-turbo-q5_0.bin", mb: 574 },
};
const ORDER = ["fast", "balanced", "accurate"];

// A model that takes longer than this many minutes per minute of call is too slow for this PC.
const TOO_SLOW = 2.5;
// One that takes less than this is fast enough to try the next size up.
const ROOM_TO_GROW = 0.6;

/** Best guess from the hardware alone. */
export function hardwareGuess({ threads = os.cpus().length, ramGb = os.totalmem() / 1024 ** 3 } = {}) {
  if (threads >= 8 && ramGb >= 15) return "accurate";
  if (threads >= 4 && ramGb >= 7) return "balanced";
  return "fast";
}

/**
 * Which model to use. accuracy: "auto" | "fast" | "balanced" | "accurate".
 * speed: { [model]: minutes of work per minute of audio, from real calls }.
 */
export function chooseModel(accuracy = "auto", speed = {}, hw) {
  if (MODELS[accuracy]) return accuracy;
  let i = ORDER.indexOf(hardwareGuess(hw));
  // Step down while the measured speed says this size is too slow here.
  while (i > 0 && speed[ORDER[i]] > TOO_SLOW) i--;
  // Step up if the next size hasn't been tried yet and this one has room to spare.
  const next = ORDER[i + 1];
  if (next && speed[ORDER[i]] !== undefined && speed[ORDER[i]] < ROOM_TO_GROW && !(speed[next] > TOO_SLOW)) i++;
  return ORDER[i];
}

export function currentModel(s = loadSettings()) {
  return chooseModel(s.whisperAccuracy || "auto", s.whisperSpeed || {});
}

/** Remember how long a transcription took, so Auto can pick better next time. */
export function recordSpeed(model, workMs, audioMs) {
  if (!MODELS[model] || !(audioMs > 30e3)) return; // ignore tiny clips
  const s = loadSettings();
  const factor = Math.round((workMs / audioMs) * 100) / 100;
  const old = s.whisperSpeed?.[model];
  // Smooth it a little so one odd call doesn't flip the choice.
  const value = old === undefined ? factor : Math.round(((old + factor) / 2) * 100) / 100;
  setPrefs({ whisperSpeed: { ...(s.whisperSpeed || {}), [model]: value } });
}

function findFile(dir, re, depth = 3) {
  if (depth < 0 || !fs.existsSync(dir)) return null;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isFile() && re.test(d.name)) return p;
    if (d.isDirectory()) {
      const hit = findFile(p, re, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

export const whisperExe = () => process.env.WHISPER_CLI || findFile(path.join(WHISPER_DIR, "bin"), /^whisper-cli(\.exe)?$/i);
export const modelPath = (model) => path.join(WHISPER_DIR, MODELS[model].file);
export const haveModel = (model) => fs.existsSync(modelPath(model));

/** Paths for the model this PC should use, or nulls if it isn't downloaded yet. */
export function whisperPaths(model = currentModel()) {
  const exe = whisperExe();
  return { exe, model: haveModel(model) ? modelPath(model) : null, name: model };
}

// Downloads in progress, so two calls don't fetch the same file at once.
const pending = new Map();
let progress = null; // { file, pct }
export const downloadProgress = () => progress;

async function download(url, dest, label) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
  if (pending.has(dest)) return pending.get(dest);
  const job = (async () => {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}): ${label}`);
    const total = Number(res.headers.get("content-length")) || 0;
    let got = 0;
    progress = { file: label, pct: 0 };
    const counter = new TransformStream({
      transform(chunk, ctl) {
        got += chunk.length;
        if (total) progress = { file: label, pct: Math.floor((got / total) * 100) };
        ctl.enqueue(chunk);
      },
    });
    const tmp = dest + ".part";
    await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), fs.createWriteStream(tmp));
    fs.renameSync(tmp, dest);
  })().finally(() => {
    pending.delete(dest);
    progress = null;
  });
  pending.set(dest, job);
  return job;
}

/** Make sure whisper.cpp and the chosen model are on this PC. Downloads what's missing. */
export async function ensureWhisper(model = currentModel()) {
  fs.mkdirSync(WHISPER_DIR, { recursive: true });
  if (!whisperExe()) {
    const zip = path.join(WHISPER_DIR, "whisper-bin-x64.zip");
    await download(BIN_URL, zip, "Whisper program");
    const out = path.join(WHISPER_DIR, "bin");
    fs.mkdirSync(out, { recursive: true });
    if (process.platform === "win32") {
      // Windows' own unzip (Git Bash's tar mistakes "C:" for a network host).
      execFileSync("powershell.exe", ["-NoProfile", "-Command", "Expand-Archive -LiteralPath $env:NT_ZIP -DestinationPath $env:NT_OUT -Force"], {
        env: { ...process.env, NT_ZIP: zip, NT_OUT: out },
        windowsHide: true,
      });
    } else {
      execFileSync("tar", ["-xf", zip, "-C", out]);
    }
    fs.rmSync(zip, { force: true });
  }
  await download(MODEL_URL(MODELS[model].file), modelPath(model), `${MODELS[model].label} model (${MODELS[model].mb} MB)`);
  const paths = whisperPaths(model);
  if (!paths.exe || !paths.model) throw new Error("Whisper setup is incomplete");
  return paths;
}

/** For the settings screen. */
export function whisperStatus() {
  const s = loadSettings();
  const model = currentModel(s);
  return {
    accuracy: s.whisperAccuracy || "auto",
    model,
    label: MODELS[model].label,
    ready: Boolean(whisperExe()) && haveModel(model),
    downloading: downloadProgress(),
    speed: s.whisperSpeed?.[model] ?? null,
  };
}
