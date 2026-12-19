// node test/look-test.js -> opens every screen with made-up data, day and night, at four window sizes.
// Checks: no errors, nothing sticks out, no words over the picture, and words are easy to read. Saves pictures in data/look-shots.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SHOTS = "data/look-shots";
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: "msedge", headless: true });
const SIZES = [[980, 760], [1280, 800], [720, 560], [1600, 900]];
const PAGES = ["home", "ask", "calls", "join", "live", "notes", "tasks", "settings"];
const problems = [];

function mock({ theme, signedIn, setupDone, live }) {
  const ok = (data) => Promise.resolve({ ok: true, data });
  const day = (d, h) => { const t = new Date(); t.setDate(t.getDate() + d); t.setHours(h, 0, 0, 0); return t.toISOString(); };
  const iso = (d) => day(d, 12).slice(0, 10);
  localStorage.setItem("theme", theme);
  const call = (o) => ({ guests: 6, share: true, join: true, attend: false, live: false, declined: false, taggedPrivate: false, end: o.start, ...o });
  const calls = [
    call({ eventId: "a", title: "Weekly team sync with the whole launch group", start: day(1, 15), live }),
    call({ eventId: "b", title: "Strategy call with Ada", start: day(2, 10), attend: true }),
    call({ eventId: "c", title: "Investor update", start: day(3, 14), taggedPrivate: true, share: false }),
  ];
  const tasks = [
    { id: "1", bell: { state: "on" }, task: "Book the venue walkthrough", owner: "Ada", dueDate: iso(-1), title: "Launch planning", start: day(-2, 14), note: "n1" },
    { id: "2", bell: { state: "on" }, task: "Share the revised homepage copy with everyone who was on the call", owner: "Tobi", dueDate: iso(3), title: "Launch planning", start: day(-2, 14), note: "n1" },
    { id: "3", bell: { state: "off" }, task: "Confirm the budget with finance", owner: "", title: "Design review", start: day(-3, 11), note: "n2" },
  ];
  const notes = [
    { id: "n1", title: "Launch planning", start: day(-2, 14), status: "sent", docUrl: "x", sentTo: 5, onlyMe: false },
    { id: "n2", title: "Design review", start: day(-3, 11), status: "improved", docUrl: "x", sentTo: 3, onlyMe: false },
    { id: "n3", title: "Client check-in", start: day(-4, 16), status: "waiting", sentTo: 0, onlyMe: true },
  ];
  const talk = [{ speaker: "Ada", text: "Can everyone see the plan? Let's start with the launch date.", at: 4000 }, { speaker: "Tobi", text: "The homepage copy is nearly there.", at: 19000 }];
  const note = { ...notes[0], private: false, eventId: "e", invited: ["sam@example.com"], speakers: ["Ada", "Tobi"], uninvited: [], summary: ["The launch moves to 14 January.", "Finance still has to approve the photography budget."], actions: [{ task: "Book the venue walkthrough", owner: "Ada", due: "Tuesday" }, { task: "Share the copy", owner: "Tobi", due: "" }], noSummary: false, transcript: talk, waiting: null, delivered: { docUrl: "https://docs.google.com/x", recipients: ["you@example.com", "sam@example.com"], extra: [] }, catchup: null };
  const api = {
    state: () => ok({ signedIn, account: "you@example.com", firstName: "Ada", setupDone, defaultShare: true, startWithWindows: true, keepAwake: true, notify: true, taskAgeDays: 90, theme, paused: false, announceInChat: true, botName: "Ada's Minitely", version: "0.1.2", update: null, reminders: { on: true, every: "weekdays", via: "both", time: "09:00", weekday: 1, next: null }, bot: { running: true, busy: live, currentTitle: live ? calls[0].title : null }, whisper: { accuracy: "auto", label: "Balanced", ready: true }, claudeKey: { set: false }, summaryBy: "code", waitForSummary: true }),
    claudeStatus: () => ok({ installed: true, signedIn: true, plan: "pro" }),
    signIn: () => new Promise(() => {}),
    calls: () => ok(calls), tasks: () => ok(tasks), notes: () => ok(notes), note: () => ok(note),
    live: () => ok(live ? { title: calls[0].title, startedAt: Date.now() - 65000, transcript: talk, lines: 2, guests: 6 } : null),
    guestAuto: () => ok({ people: [], allowed: true }),
    onChanged() {}, onNotes() {}, onGoto() {}, onAnswer() {},
  };
  window.minitely = new Proxy(api, { get: (o, k) => o[k] || (() => ok(true)) });
}

/** Runs in the page: what a careful person would notice. */
function look() {
  const bad = [];
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.opacity !== "0" && !e.closest(".sr") && e.checkVisibility(); };
  const name = (e) => `${e.tagName.toLowerCase()}${e.id ? "#" + e.id : ""}${typeof e.className === "string" && e.className ? "." + e.className.trim().replace(/\s+/g, ".") : ""} "${(e.innerText || "").slice(0, 30)}"`;
  const scroller = document.querySelector("#v-app:not([hidden]) .main") || document.documentElement;
  if (scroller.scrollWidth > scroller.clientWidth + 1) bad.push(`sideways scrolling: ${scroller.scrollWidth} in ${scroller.clientWidth}`);
  for (const e of document.querySelectorAll("body *")) {
    if (!seen(e)) continue;
    const s = getComputedStyle(e);
    if (e.scrollWidth > e.clientWidth + 2 && e.clientWidth && s.overflowX === "visible" && s.display !== "inline") bad.push(`sticks out: ${name(e)}`);
  }
  // Where the big "m" and its paper stand in each picture: words must stay left of it.
  const words = (root) => [...root.querySelectorAll("*")].filter((e) => seen(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
  const right = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right; };
  const pic = [...document.querySelectorAll(".pic")].find(seen);
  if (pic) {
    const w = Math.min(innerWidth * 0.9, innerHeight * 1.5);
    const edge = innerWidth - w * 0.5156; // the paper's left corner
    for (const e of document.querySelectorAll(".view:not([hidden]) .pitch, .view:not([hidden]) .sheet")) {
      const r = Math.max(e.matches(".sheet") ? e.getBoundingClientRect().right : 0, ...words(e).map(right));
      if (r > edge + 14) bad.push(`words reach the picture by ${Math.round(r - edge)}px: ${e.className}`);
    }
  }
  const next = document.querySelector("#next-card");
  if (next && seen(next)) {
    const r = next.getBoundingClientRect();
    for (const e of words(next)) if (right(e) > r.left + r.width / 2) bad.push(`words past the middle of the next-call card: ${name(e)}`);
  }
  // Contrast, where the background is a plain colour.
  const rgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return c.startsWith("color(") ? [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1] : [m[0], m[1], m[2], m[3] ?? 1]; };
  const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3]));
  const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  for (const e of words(document.body)) {
    if (e.closest("#next-card, .pitch, .lock, .dim, :disabled")) continue; // on a picture, or meant to be faint
    const chain = [];
    for (let p = e; p; p = p.parentElement) { const c = rgb(getComputedStyle(p).backgroundColor); if (c[3]) chain.push(c); if (c[3] === 1) break; }
    let base = [255, 255, 255];
    for (const c of chain.reverse()) base = over(c, base);
    const s = getComputedStyle(e), t = lum(over(rgb(s.color), base)), b = lum(base);
    if (s.fontSize === "0px") continue;
    const ratio = (Math.max(t, b) + 0.05) / (Math.min(t, b) + 0.05);
    if (ratio < 4.5) bad.push(`hard to read (${ratio.toFixed(1)}): ${name(e)}`);
  }
  return [...new Set(bad)];
}

async function visit(opts, size, shots, steps) {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, reducedMotion: "reduce" });
  page.on("pageerror", (e) => problems.push(`${opts.theme} ${size}: error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${opts.theme} ${size}: ${m.text()}`));
  await page.addInitScript(mock, opts);
  await page.goto(pathToFileURL(path.resolve("app/ui/index.html")).href);
  await page.evaluate(() => document.fonts.ready);
  const check = async (name) => {
    await page.waitForTimeout(150);
    for (const p of await page.evaluate(look)) problems.push(`${opts.theme} ${size.join("x")} ${name}: ${p}`);
    if (shots) await page.screenshot({ path: `${SHOTS}/${size[0]}-${opts.theme}-${name}.png` });
  };
  await steps(page, check);
  await page.close();
}

await Promise.all(["light", "dark"].flatMap((theme) => SIZES.map(async (size) => {
  {
    const shots = size[0] === 980 || size[0] === 1280 || size[0] === 720;
    await visit({ theme, signedIn: false, setupDone: false, live: false }, size, shots, async (page, check) => {
      await check("start");
      assert.ok(await page.evaluate(() => document.fonts.check('16px "Funnel Sans"') && [...document.fonts].some((f) => f.status === "loaded" && f.family.includes("Funnel Display"))), "the app's own fonts load");
      await page.click("#btn-signin");
      await page.waitForSelector("#v-signing:not([hidden])");
      await check("signing");
    });
    await visit({ theme, signedIn: true, setupDone: false, live: false }, size, shots, async (page, check) => {
      await page.waitForSelector("#v-setup:not([hidden])");
      await check("setup");
      await page.click("#setup-form [type=submit]");
      await page.waitForSelector("#claude-how [type=submit]");
      await check("claude");
      await page.check("input[value=chat]");
      await check("claude-free");
    });
    await visit({ theme, signedIn: true, setupDone: true, live: false }, size, shots, async (page, check) => {
      await page.waitForSelector("#v-app:not([hidden])");
      for (const p of PAGES) {
        await page.click(`.nav[data-page=${p}]`);
        if (p === "notes") await page.locator("#notes-list .rowbtn").first().click();
        await check(p);
      }
    });
    await visit({ theme, signedIn: true, setupDone: true, live: true }, size, shots, async (page, check) => {
      await page.waitForSelector("#v-app:not([hidden])");
      await check("oncall");
      await page.click(".nav[data-page=live]");
      await check("live-on");
    });
  }
})));
await browser.close();
if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`\n${problems.length} to fix`);
  process.exit(1);
}
console.log("ok  every screen, day and night, at four window sizes");
