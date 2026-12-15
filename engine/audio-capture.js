// Records the call's audio from inside the bot's browser.
// Meet plays everyone's voice through WebRTC audio tracks; we tap those tracks,
// mix them, and stream the mix to Node in small chunks (WebM/Opus), saved to disk.
import fs from "node:fs";

/** Runs in the page before Meet loads. Wraps RTCPeerConnection to catch incoming audio. */
function pageAudioTap() {
  if (window.__ntTap) return;
  window.__ntTap = true;
  let ctx, dest, recorder;
  const seen = new Set();

  const ensure = () => {
    if (ctx) return;
    ctx = new AudioContext({ sampleRate: 48000 });
    dest = ctx.createMediaStreamDestination();
    // A silent source keeps the recording clock running when nobody talks.
    const osc = ctx.createConstantSource();
    osc.offset.value = 0;
    osc.connect(dest);
    osc.start();
    const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
    recorder = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 48000 });
    recorder.ondataavailable = async (e) => {
      if (!e.data || !e.data.size) return;
      const buf = new Uint8Array(await e.data.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      try {
        window.__ntAudioChunk(btoa(bin));
      } catch {}
    };
    recorder.start(5000);
    try {
      window.__ntAudioStarted(Date.now());
    } catch {}
  };

  const addTrack = (track) => {
    if (track.kind !== "audio" || seen.has(track.id)) return;
    seen.add(track.id);
    ensure();
    if (ctx.state === "suspended") ctx.resume();
    const stream = new MediaStream([track]);
    // Chrome/Edge only deliver a remote WebRTC track's sound to Web Audio while the
    // track is also attached to a media element, so attach it to a muted one.
    const el = new Audio();
    el.muted = true;
    el.srcObject = stream;
    el.play().catch(() => {});
    (window.__ntEls = window.__ntEls || []).push(el);
    const src = ctx.createMediaStreamSource(stream);
    src.connect(dest);
  };

  const Orig = window.RTCPeerConnection;
  if (!Orig) return;
  window.RTCPeerConnection = function (...args) {
    const pc = new Orig(...args);
    pc.addEventListener("track", (ev) => addTrack(ev.track));
    return pc;
  };
  window.RTCPeerConnection.prototype = Orig.prototype;
  Object.setPrototypeOf(window.RTCPeerConnection, Orig);

  window.__ntStopAudio = () =>
    new Promise((resolve) => {
      if (!recorder || recorder.state === "inactive") return resolve(false);
      recorder.onstop = () => setTimeout(() => resolve(true), 1500);
      recorder.requestData();
      recorder.stop();
    });
}

/**
 * Hook audio recording into a page. Call before page.goto().
 * Returns { file, startedAt(), stop() }.
 */
export async function attachAudioRecorder(page, file) {
  let startedAt = null;
  let bytes = 0;
  const out = fs.createWriteStream(file);
  await page.exposeFunction("__ntAudioChunk", (b64) => {
    const buf = Buffer.from(b64, "base64");
    bytes += buf.length;
    out.write(buf);
  });
  await page.exposeFunction("__ntAudioStarted", (t) => {
    startedAt ??= t;
  });
  await page.addInitScript(pageAudioTap);
  return {
    file,
    startedAt: () => startedAt,
    bytes: () => bytes,
    async stop() {
      await page.evaluate(() => window.__ntStopAudio && window.__ntStopAudio()).catch(() => {});
      await new Promise((r) => out.end(r));
    },
  };
}
