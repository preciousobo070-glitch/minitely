// node test/claude-ui-test.js -> clicks through Connect Claude and a call waiting for its summary, with made-up data.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseAnswer } from "../engine/route.js";

const SHOTS = "data/claude-shots";
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const ANSWER = "SUMMARY\n- The launch moves to 14 January.\nACTION POINTS\n- Send the budget | Sam | Friday | 2026-12-18";

async function open({ by, setupDone = true, code = { installed: true, signedIn: true, plan: "pro" }, theme = "light", error = "", width = 980 }) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.exposeFunction("parseIt", (t) => { try { return { ok: true, data: parseAnswer(t) }; } catch (e) { return { ok: false, error: e.message }; } });
  await page.addInitScript(({ by, setupDone, code, theme, error }) => {
    const ok = (data) => Promise.resolve({ ok: true, data });
    const t = { by, setupDone, code, log: [], sent: false };
    window.T = t;
    const note = () => ({
      id: "call-a", title: "Launch planning", start: "2026-12-17T10:00:00Z", status: t.sent ? "sent" : "waiting", private: false, eventId: "e", invited: ["sam@example.com"], speakers: ["Sam"], uninvited: [],
      summary: t.sent ? ["The launch moves to 14 January."] : [], actions: [], noSummary: false, transcript: [{ speaker: "Sam", text: "I'll send the budget on Friday", at: 4000 }],
      waiting: t.sent ? null : { why: t.by === "chat" ? "chat" : "failed", error }, willGoTo: ["you@example.com", "sam@example.com"], delivered: t.sent ? { docUrl: "https://docs.google.com/x", recipients: ["you@example.com", "sam@example.com"], extra: [] } : null, catchup: null,
    });
    const api = {
      state: () => ok({ signedIn: true, account: "you@example.com", firstName: "Ada", setupDone: t.setupDone, defaultShare: true, startWithWindows: true, keepAwake: true, notify: true, taskAgeDays: 90, theme, paused: false, announceInChat: true, botName: "Ada's Minitely", version: "0.0.0", update: null, reminders: { on: true, every: "weekdays", via: "both", time: "09:00", weekday: 1, next: null }, bot: { running: true, busy: false }, whisper: { accuracy: "auto", label: "Balanced", ready: true }, claudeKey: { set: false }, summaryBy: t.by, waitForSummary: true }),
      saveSetup: () => { t.setupDone = true; return ok(true); },
      claudeStatus: () => ok(t.code),
      setSummaryBy: (b) => { t.by = b; t.log.push("by:" + b); return ok(true); },
      openClaude: (w) => { t.log.push("open:" + w); return ok(true); },
      copyForClaude: (id) => { t.log.push("copy:" + id); return ok(true); },
      checkSummary: (_id, x) => window.parseIt(x),
      addSummary: (id) => { t.log.push("add:" + id); t.sent = true; return ok({ people: 2 }); },
      sendWaiting: (id, without) => { t.log.push(`send:${id}:${without}`); if (!without) return Promise.resolve({ ok: false, error: "Claude still couldn't write it." }); t.sent = true; return ok({ people: 2 }); },
      calls: () => ok([]), tasks: () => ok([]), notes: () => ok([{ id: "call-a", title: "Launch planning", start: "2026-12-17T10:00:00Z", status: t.sent ? "sent" : "waiting", docUrl: t.sent ? "x" : null, sentTo: 2, onlyMe: false }]),
      note: () => ok(note()), guestAuto: () => ok({ people: [], allowed: true }), setPref: (k, v) => { t.log.push(`pref:${k}:${v}`); return ok(true); },
      onChanged() {}, onNotes: (f) => (t.notes = f), onAnswer: (f) => (t.answer = f), onGoto() {},
    };
    window.minitely = new Proxy(api, { get: (o, k) => o[k] || (() => ok(null)) });
  }, { by, setupDone, code, theme, error });
  await page.goto(pathToFileURL(path.resolve("app/ui/index.html")).href);
  await page.waitForTimeout(400);
  const text = (s) => page.locator(s).innerText();
  const done = async (name) => { assert.deepEqual(errors, [], name); await page.close(); };
  const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });
  return { page, text, done, shot, log: () => page.evaluate(() => window.T.log), set: (p) => page.evaluate((p) => Object.assign(window.T, p), p) };
}

await Promise.all([
  (async () => {
    const { page, text, done, shot, log, set } = await open({ by: "none", setupDone: false, code: { installed: false, signedIn: false, plan: "" } });
    await page.click("#setup-form [type=submit]");
    await page.waitForSelector("#claude-check");
    assert.match(await text("#claude-how"), /Install Claude Code/);
    await shot("setup-missing");
    await page.click("[data-open=install]");
    await set({ code: { installed: true, signedIn: false, plan: "" } });
    await page.click("#claude-check");
    await page.waitForFunction(() => /Open Claude Code and sign in/.test(document.querySelector("#claude-how").innerText));
    await set({ code: { installed: true, signedIn: true, plan: "free" } });
    await page.click("#claude-check");
    await page.waitForFunction(() => /free account/.test(document.querySelector("#claude-how").innerText));
    await set({ code: { installed: true, signedIn: true, plan: "pro" } });
    await page.click("#claude-check");
    await page.waitForSelector("#claude-how [type=submit]");
    await shot("setup-ready");
    await page.check("input[value=chat]");
    await page.waitForFunction(() => /Paste it into Claude/.test(document.querySelector("#claude-how").innerText));
    await shot("setup-free");
    await page.click("#claude-how [type=submit]");
    await page.waitForSelector("#v-app:not([hidden])");
    assert.deepEqual(await log(), ["open:install", "by:chat"]);
    await page.waitForSelector("#waiting-banner:not([hidden])");
    assert.equal(await page.isVisible("#key-banner"), false);
    await shot("home-waiting");
    await done("setup");
  })(),
  (async () => {
    const { page, text, done, shot, log } = await open({ by: "none", setupDone: false });
    await page.click("#setup-form [type=submit]");
    await page.click("#claude-later");
    await page.waitForSelector("#key-banner:not([hidden])");
    assert.deepEqual(await log(), []);
    await page.click("#btn-add-key");
    assert.equal(await text("#claude-later"), "Cancel");
    await done("later");
  })(),
  ...["light", "dark"].map(async (theme) => {
    const { page, text, done, shot, log } = await open({ by: "chat", theme });
    await page.click("#btn-waiting");
    await page.waitForSelector("#sum-copy");
    await shot(`note-${theme}`);
    await page.click("#sum-copy");
    await page.click("#sum-add");
    await page.waitForFunction(() => /Paste Claude's answer first/.test(document.querySelector("#home-err").innerText));
    await page.fill("#sum-text", ANSWER);
    await page.evaluate(() => window.T.notes()); // another call's notes arrive meanwhile
    assert.equal(await page.inputValue("#sum-text"), ANSWER, "a pasted answer is kept");
    await page.click("#sum-add");
    await page.waitForSelector("#sum-go");
    assert.match(await text("#sum-check"), /Sam: Send the budget \(Friday\)/);
    assert.equal((await log()).some((l) => l.startsWith("add")), false, "nothing is sent before you say so");
    await shot(`note-check-${theme}`);
    await page.click("#sum-go");
    await page.waitForSelector("#btn-open-doc");
    assert.match(await text("#home-err"), /Sent the notes to 2 people/);
    assert.deepEqual(await log(), ["copy:call-a", "add:call-a"]);
    await done("free");
  }),
  (async () => {
    // Claude's answer is copied while you're on another page: it opens filled in, and one click sends it.
    const { page, text, done, shot, log } = await open({ by: "chat" });
    await page.evaluate((x) => window.T.answer({ id: "call-a", text: x }), ANSWER);
    await page.waitForSelector("#sum-go");
    await page.waitForFunction(() => document.activeElement?.id === "sum-go");
    assert.match(await text("#add-summary"), /Claude's answer is in/);
    assert.deepEqual(await log(), [], "nothing is sent by itself");
    await shot("note-picked");
    await page.evaluate((x) => window.T.answer({ id: "call-a", text: x }), ANSWER.replace("14 January", "15 January"));
    await page.waitForFunction(() => /15 January/.test(document.querySelector("#sum-check")?.innerText));
    await page.click("#sum-go");
    await page.waitForSelector("#btn-open-doc");
    assert.deepEqual(await log(), ["add:call-a"]);
    await done("picked");
  })(),
  (async () => {
    const { page, text, done, shot, log } = await open({ by: "code", error: "Claude Code isn't signed in on this PC" });
    await page.click("#btn-waiting");
    await page.waitForSelector("#sum-send");
    assert.match(await text("#add-summary"), /isn't signed in/);
    await shot("note-retry");
    await page.click("#sum-send");
    await page.waitForFunction(() => /couldn't write it/.test(document.querySelector("#home-err").innerText));
    await page.click("#sum-without");
    await page.waitForSelector("#btn-open-doc");
    assert.deepEqual(await log(), ["send:call-a:false", "send:call-a:true"]);
    await page.click(".nav[data-page=settings]");
    await page.waitForFunction(() => /Ready/.test(document.querySelector("#code-meta").innerText));
    await page.locator("#set-by").scrollIntoViewIfNeeded();
    await shot("settings");
    await page.click("#set-wait");
    await page.click("#set-by [data-v=key]");
    assert.equal(await page.isVisible("#key-row"), true);
    assert.equal((await log()).includes("by:key"), false, "a key isn't chosen until one is saved");
    await page.click("#set-by [data-v=chat]");
    assert.equal(await page.isVisible("#key-row"), false);
    assert.deepEqual((await log()).slice(2), ["pref:waitForSummary:false", "by:chat"]);
    await done("paid");
  })(),
  (async () => {
    const { page, done, shot } = await open({ by: "chat", width: 720 });
    await page.click("#btn-waiting");
    await page.waitForSelector("#sum-copy");
    const over = await page.evaluate(() => [...document.querySelectorAll("#p-notes *")].filter((e) => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === "visible" && e.clientWidth).map((e) => e.className || e.tagName));
    assert.deepEqual(over, [], "nothing sticks out in the smallest window");
    await shot("note-narrow");
    await done("narrow");
  })(),
]);
await browser.close();
console.log("ok  Connect Claude and waiting notes, clicked through");
