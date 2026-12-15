// The Meet bot: opens Microsoft Edge (already on every Windows PC), joins the call
// with mic + camera off, switches on Meet's live captions, and records every caption
// line with the speaker's name until the call ends.
import fs from "node:fs";
import { chromium } from "playwright-core";
import { attachAudioRecorder } from "./audio-capture.js";
import path from "node:path";
import { config, BOT_PROFILE_DIR, DATA_DIR } from "./config.js";
import { events } from "./events.js";

const DEBUG_FILE = path.join(DATA_DIR, "meet-debug.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString(), "[bot]", ...a);

export async function launchBrowser({ headless = config.headless } = {}) {
  fs.mkdirSync(BOT_PROFILE_DIR, { recursive: true });
  return chromium.launchPersistentContext(BOT_PROFILE_DIR, {
    channel: process.env.BROWSER_CHANNEL || "msedge",
    headless,
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--disable-blink-features=AutomationControlled",
      "--mute-audio", // don't play the call through your speakers
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
}

/** Click the first visible button whose accessible name matches. Returns true if clicked. */
async function clickButton(page, nameRe, timeout = 1500) {
  const btn = page.getByRole("button", { name: nameRe }).first();
  try {
    await btn.waitFor({ state: "visible", timeout });
    await btn.click({ timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function dismissPopups(page) {
  for (const re of [/^got it$/i, /^dismiss$/i, /^close$/i, /^no thanks$/i, /continue without (microphone|camera|mic)/i]) {
    await clickButton(page, re, 300);
  }
}

async function inCall(page) {
  return page
    .locator('button[aria-label*="Leave call" i], [role="button"][aria-label*="Leave call" i]')
    .first()
    .isVisible()
    .catch(() => false);
}

async function pageSays(page, re) {
  const text = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
  return re.test(text);
}

async function joinMeeting(page, meetUrl) {
  log("opening", meetUrl);
  await page.goto(meetUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await sleep(4000);
  await dismissPopups(page);

  // Guest mode (bot not signed in): type a name.
  const nameBox = page.locator('input[aria-label="Your name" i], input[placeholder="Your name" i]').first();
  if (await nameBox.isVisible().catch(() => false)) {
    await nameBox.fill(config.botName);
    log("joining as guest:", config.botName);
  }

  // Make sure mic and camera are off before joining.
  await clickButton(page, /turn off microphone/i, 800);
  await clickButton(page, /turn off camera/i, 800);
  await dismissPopups(page);

  const joinRe = /^(join now|ask to join|join|join here too|switch here)$/i;
  const deadline = Date.now() + 60000;
  let clicked = false;
  while (!clicked && Date.now() < deadline) {
    clicked = await clickButton(page, joinRe, 2000);
    if (!clicked) {
      await dismissPopups(page);
      if (await pageSays(page, /you can't join this video call|check your meeting code|invalid video call name/i)) {
        throw new Error("Meet refused entry (bad link, or the call doesn't allow guests)");
      }
    }
  }
  if (!clicked) throw new Error("Could not find the Join button");
  log("join clicked, waiting to be let in");

  const clickedAt = Date.now();
  const admitDeadline = clickedAt + config.admitTimeoutMinutes * 60e3;
  let toldWaiting = false;
  while (Date.now() < admitDeadline) {
    if (await inCall(page)) return;
    // Still in the waiting room after 15 s: someone in the call has to click Admit.
    if (!toldWaiting && Date.now() - clickedAt > 15000) {
      toldWaiting = true;
      events.emit("waiting");
    }
    if (await pageSays(page, /denied your request|you can't join this call|removed from the meeting|meeting has ended/i)) {
      throw new Error("Not admitted to the call");
    }
    await dismissPopups(page);
    await sleep(2000);
  }
  throw new Error(`Nobody admitted the bot within ${config.admitTimeoutMinutes} minutes`);
}

async function captionsOn(page) {
  return page.evaluate(() => !!document.querySelector('[role="region"][aria-label*="aption" i]')).catch(() => false);
}

async function turnOnCaptions(page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await captionsOn(page)) return true;
    await dismissPopups(page);
    if (!(await clickButton(page, /turn on captions/i, 1500))) {
      await page.keyboard.press("c").catch(() => {});
    }
    await sleep(2500);
  }
  return captionsOn(page);
}

async function announce(page, message) {
  try {
    if (!(await clickButton(page, /chat with everyone|open chat|^chat$/i, 3000))) return;
    const box = page.locator('textarea[aria-label*="message" i], [contenteditable="true"][aria-label*="message" i]').first();
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.fill(message);
    await box.press("Enter");
    await sleep(1000);
    await clickButton(page, /close|chat with everyone/i, 1500); // close the panel again
    log("posted announcement in chat");
  } catch (e) {
    log("could not post chat announcement:", e.message);
  }
}

/** Reads the caption blocks currently on screen: [{id, speaker, text}]. Runs inside the page. */
export function readCaptionsInPage() {
  const region = document.querySelector('[role="region"][aria-label*="aption" i]');
  if (!region) return null;
  window.__ntSeq = window.__ntSeq || 0;
  const blocks = new Set();
  // Each caption block has the speaker's avatar image; climb from it until we have "name + text".
  for (const img of region.querySelectorAll("img")) {
    let el = img.parentElement;
    while (el && el !== region) {
      const lines = el.innerText.split("\n").map((s) => s.trim()).filter(Boolean);
      if (lines.length >= 2) break;
      el = el.parentElement;
    }
    if (el && el !== region) blocks.add(el);
  }
  // Fallback when avatars aren't rendered: treat each direct child with 2+ lines as a block.
  if (blocks.size === 0) {
    const walk = (node) => {
      for (const c of node.children) {
        const lines = c.innerText.split("\n").map((s) => s.trim()).filter(Boolean);
        if (lines.length >= 2 && !c.querySelector("button")) blocks.add(c);
        else if (c.children.length) walk(c);
      }
    };
    walk(region);
  }
  const out = [];
  for (const el of blocks) {
    if (!el.dataset.ntId) el.dataset.ntId = String(++window.__ntSeq);
    const lines = el.innerText.split("\n").map((s) => s.trim()).filter(Boolean);
    out.push({ id: el.dataset.ntId, speaker: lines[0], text: lines.slice(1).join(" ") });
  }
  return out;
}

/**
 * Several independent signs of who's still in the call (Meet changes its page often,
 * so we don't trust any single one). Runs inside the page.
 */
export function readPresenceInPage() {
  const text = document.body?.innerText || "";
  // 1. Meet's own "you're alone" messages.
  const aloneText = /you'?re the only one here|you are the only one here|no one else is here|nobody else is here/i.test(text);
  // 2. Video tiles: one per person.
  const ids = new Set(
    [...document.querySelectorAll("[data-participant-id]")].map((e) => e.getAttribute("data-participant-id")).filter(Boolean)
  );
  // 3. The number badge on the People button.
  let badge = null;
  for (const b of document.querySelectorAll('button, [role="button"]')) {
    const label = `${b.getAttribute("aria-label") || ""} ${b.getAttribute("data-tooltip") || ""}`;
    if (!/people|participant|everyone/i.test(label)) continue;
    const m = (b.textContent || "").match(/\b(\d{1,3})\b/) || label.match(/\b(\d{1,3})\b/);
    if (m) {
      badge = parseInt(m[1], 10);
      break;
    }
  }
  return { aloneText, tiles: ids.size, badge };
}

export function isAlone(p) {
  if (!p) return false;
  if (p.aloneText) return true;
  if (p.badge !== null) return p.badge <= 1;
  return p.tiles === 1;
}

/** Page details saved to data/meet-debug.json, so leave detection can be tuned to Meet's real page. */
function readDebugInPage() {
  return {
    at: new Date().toISOString(),
    buttons: [...document.querySelectorAll('button, [role="button"]')]
      .map((b) => [b.getAttribute("aria-label") || "", (b.textContent || "").trim().slice(0, 30)])
      .filter(([a, t]) => a || t)
      .slice(0, 150),
    participantIds: [...new Set([...document.querySelectorAll("[data-participant-id]")].map((e) => e.getAttribute("data-participant-id")))],
  };
}

const words = (s) => s.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);

/** Merge a caption block's new text with what we already had (Meet revises and can trim old text). */
export function mergeText(oldText, newText) {
  if (!oldText) return newText;
  if (!newText) return oldText;
  if (newText.startsWith(oldText.slice(0, Math.min(25, oldText.length)))) return newText; // normal growth
  // Meet rewrote the start of the same sentence ("Think one of..." -> "I think one of...").
  const a = words(oldText).slice(0, 8);
  const b = new Set(words(newText).slice(0, 10));
  const shared = a.filter((w) => b.has(w)).length;
  if (a.length && shared >= Math.max(3, Math.ceil(a.length * 0.6)) && newText.length >= oldText.length * 0.7) return newText;
  const probe = newText.slice(0, Math.min(30, newText.length));
  const i = oldText.lastIndexOf(probe);
  if (i >= 0) return oldText.slice(0, i) + newText; // Meet trimmed the front of the block
  if (oldText.includes(newText)) return oldText;
  return `${oldText} ${newText}`;
}

/**
 * Join a call and record it. Resolves with the transcript when the call ends.
 * onProgress(entries) is called every few seconds so a crash doesn't lose everything.
 */
export async function recordMeeting({ meetUrl, scheduledEnd, onProgress, audioFile }) {
  const context = await launchBrowser();
  const page = context.pages()[0] || (await context.newPage());
  const entries = new Map(); // ntId -> {speaker, text, at}
  const order = [];
  let joinedAt = null;
  let endReason = "unknown";
  let recorder = null;

  const snapshot = () =>
    order
      .map((k) => entries.get(k))
      .filter((e) => e && e.text)
      .map((e) => ({ speaker: e.speaker, text: e.text, at: e.at, end: e.end ?? e.at }));

  try {
    if (audioFile) {
      try {
        recorder = await attachAudioRecorder(page, audioFile);
      } catch (e) {
        log("audio recording unavailable:", e.message);
      }
    }
    await joinMeeting(page, meetUrl);
    joinedAt = Date.now();
    log("in the call");
    events.emit("joined");
    await sleep(2000);
    await dismissPopups(page);
    if (!(await turnOnCaptions(page))) log("WARNING: captions not confirmed on yet, will keep trying");
    if (config.announceInChat) await announce(page, config.announcement);

    let aloneSince = null;
    let notInCallSince = null;
    let lastCaptionAt = Date.now();
    let lastCaptionRetry = Date.now();
    let lastSave = Date.now();
    let lastDebug = 0;
    const hardStop = joinedAt + config.maxCallMinutes * 60e3;

    while (true) {
      await sleep(1000);

      const blocks = await page.evaluate(readCaptionsInPage).catch(() => null);
      if (blocks === null && Date.now() - lastCaptionRetry > 30000) {
        lastCaptionRetry = Date.now();
        await turnOnCaptions(page);
      }
      for (const b of blocks || []) {
        if (!b.text) continue;
        // Follow redirects to the entry this DOM block currently feeds.
        let target = b.id;
        while (entries.get(target)?.redirect) target = entries.get(target).redirect;
        let cur = entries.get(target);
        // Meet sometimes reuses a block for a new speaker: start a new entry.
        if (cur && cur.speaker !== b.speaker) {
          const next = `${b.id}:${Date.now()}`;
          cur.redirect = next;
          target = next;
          cur = undefined;
        }
        if (!cur) {
          entries.set(target, { speaker: b.speaker, text: b.text, at: Date.now() - joinedAt, end: Date.now() - joinedAt });
          order.push(target);
        } else if (cur.text !== b.text) {
          cur.text = mergeText(cur.text, b.text);
          cur.end = Date.now() - joinedAt;
        } else continue;
        lastCaptionAt = Date.now();
      }

      if (onProgress && Date.now() - lastSave > 10000) {
        lastSave = Date.now();
        onProgress(snapshot());
      }

      // ---- Has the call ended? ----
      if (!(await inCall(page))) {
        notInCallSince ??= Date.now();
        if (Date.now() - notInCallSince > 8000) {
          endReason = "call ended or bot was removed";
          break;
        }
      } else notInCallSince = null;

      const presence = await page.evaluate(readPresenceInPage).catch(() => null);
      if (isAlone(presence)) {
        if (!aloneSince) log("looks like everyone else left", JSON.stringify(presence));
        aloneSince ??= Date.now();
        // Before the scheduled end, people may just have dropped (bad network): wait longer for them.
        const early = scheduledEnd && Date.now() < Date.parse(scheduledEnd);
        const waitSeconds = early ? Math.max(config.aloneLeaveSeconds, config.aloneLeaveSecondsEarly) : config.aloneLeaveSeconds;
        if (Date.now() - aloneSince > waitSeconds * 1000) {
          endReason = "everyone else left";
          break;
        }
      } else aloneSince = null;

      if (Date.now() - lastDebug > 60000) {
        lastDebug = Date.now();
        const dbg = await page.evaluate(readDebugInPage).catch(() => null);
        if (dbg) fs.writeFileSync(DEBUG_FILE, JSON.stringify({ ...dbg, presence }, null, 2));
      }

      // Safety net: nobody has said anything for a long time.
      if (Date.now() - lastCaptionAt > config.silenceLeaveMinutes * 60e3) {
        endReason = `no speech for ${config.silenceLeaveMinutes} minutes`;
        break;
      }
      const pastEnd = scheduledEnd && Date.now() > Date.parse(scheduledEnd) + 15 * 60e3;
      if (pastEnd && Date.now() - lastCaptionAt > 3 * 60e3) {
        endReason = "past scheduled end and nobody talking";
        break;
      }
      if (Date.now() > hardStop) {
        endReason = `reached ${config.maxCallMinutes} minute limit`;
        break;
      }
    }
  } finally {
    log("leaving:", endReason);
    if (recorder) await recorder.stop().catch(() => {});
    await clickButton(page, /leave call/i, 1000).catch(() => {});
    await sleep(1000);
    await context.close().catch(() => {});
  }

  const audio = recorder && recorder.bytes() > 0
    ? { file: recorder.file, startedAt: recorder.startedAt(), offsetMs: recorder.startedAt() ? recorder.startedAt() - joinedAt : 0, bytes: recorder.bytes() }
    : null;
  if (audio) log(`saved ${Math.round(audio.bytes / 1024)} KB of call audio`);
  return { joinedAt, leftAt: Date.now(), endReason, entries: snapshot(), audio };
}
