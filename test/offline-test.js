// node test/offline-test.js  ->  checks caption scraping, text merging and doc/email building
// without joining a real call or calling any API.
import assert from "node:assert/strict";
import fs from "node:fs";
import { launchBrowser, readCaptionsInPage, readPresenceInPage, isAlone, mergeText } from "../engine/bot.js";
import { buildDocHtml, mergeTurns } from "../engine/deliver.js";
import { speakerAt } from "../engine/transcribe.js";

// 1. mergeText
assert.equal(mergeText("Hello every", "Hello everyone today"), "Hello everyone today");
assert.equal(mergeText("one two three four five six seven eight nine ten eleven", "six seven eight nine ten eleven twelve thirteen"),
  "one two three four five six seven eight nine ten eleven twelve thirteen");
assert.equal(mergeText("", "x"), "x");
assert.equal(mergeText("Think one of the biggest things?", "I think one of the biggest things. Okay, I think"), "I think one of the biggest things. Okay, I think");
console.log("ok  mergeText");

// 2. Caption scraping against a page shaped like Meet's caption region
const ctx = await launchBrowser({ headless: true });
const page = ctx.pages()[0] || (await ctx.newPage());
await page.setContent(`
  <button aria-label="People" ><span>3</span></button>
  <div role="region" aria-label="Captions">
    <div class="blk"><div class="hdr"><img src="data:,"><span>Ada Okafor</span></div><div class="txt">Let's start with the plan</div></div>
    <div class="blk"><div class="hdr"><img src="data:,"><span>Dana Lee</span></div><div class="txt">Sounds good to me</div></div>
    <button>Jump to bottom</button>
  </div>`);
let caps = await page.evaluate(readCaptionsInPage);
assert.deepEqual(caps.map((c) => [c.speaker, c.text]), [["Ada Okafor", "Let's start with the plan"], ["Dana Lee", "Sounds good to me"]]);
const firstIds = caps.map((c) => c.id);
await page.evaluate(() => (document.querySelector(".blk .txt").textContent += " for January"));
caps = await page.evaluate(readCaptionsInPage);
assert.deepEqual(caps.map((c) => c.id), firstIds, "ids stay stable as text grows");
assert.equal(caps[0].text, "Let's start with the plan for January");
assert.equal((await page.evaluate(readPresenceInPage)).badge, 3);
assert.equal(isAlone(await page.evaluate(readPresenceInPage)), false);
await page.setContent('<div data-participant-id="a"></div><div data-participant-id="a"></div>');
assert.equal(isAlone(await page.evaluate(readPresenceInPage)), true, "one tile = alone");
await page.setContent('<div data-participant-id="a"></div><div data-participant-id="b"></div>');
assert.equal(isAlone(await page.evaluate(readPresenceInPage)), false, "two tiles = not alone");
await page.setContent("<div>You're the only one here</div>");
assert.equal(isAlone(await page.evaluate(readPresenceInPage)), true, "alone message");
await page.setContent(`<div>no captions</div>`);
assert.equal(await page.evaluate(readCaptionsInPage), null);
await ctx.close();
console.log("ok  caption scraping (Edge)");

// 3. Doc HTML
const sample = JSON.parse(fs.readFileSync(new URL("../samples/sample-meeting.json", import.meta.url)));
const notes = { summary: ["Planned January content."], action_points: [{ task: "Draft posts", owner: "Dana Lee", due: "Friday" }] };
const html = buildDocHtml({ meeting: sample.meeting, notes, entries: sample.recording.entries });
for (const h of ["<h2>Summary</h2>", "<h2>Action Points</h2>", "<h2>Full Transcript</h2>", "Dana Lee</b>: Draft posts"]) assert.ok(html.includes(h), h);
assert.equal(mergeTurns([{ speaker: "A", text: "hi", at: 0 }, { speaker: "A", text: "there", at: 1000 }]).length, 1);
fs.mkdirSync("data", { recursive: true });
fs.writeFileSync("data/preview-doc.html", html);
console.log("ok  doc layout (preview: data/preview-doc.html)");
const timing = [{ speaker: "Ando", at: 10000, end: 20000 }, { speaker: "Grace", at: 25000, end: 40000 }];
assert.equal(speakerAt(timing, 15000), "Ando");
assert.equal(speakerAt(timing, 23500), "Grace", "caption shows ~2s after speech starts");
assert.equal(speakerAt(timing, 120000), null, "too far from any caption");
console.log("ok  speaker matching");
const { toMeeting } = await import("../engine/calendar.js");
const ev = (summary, description = "") => ({ id: "x", summary, description, start: { dateTime: "2026-12-16T10:00:00Z" }, end: {}, attendees: [] });
assert.equal(toMeeting(ev("Client call #private")).private, true);
assert.equal(toMeeting(ev("Client call #private")).title, "Client call");
assert.equal(toMeeting(ev("[Private] Pitch")).private, true);
assert.equal(toMeeting(ev("Pitch", "notes: #private")).private, true);
assert.equal(toMeeting(ev("Weekly sync")).private, false);
assert.equal(toMeeting(ev("Weekly sync #privateer")).private, false);
console.log("ok  private calls");
const { shouldShare, shouldJoin } = await import("../engine/settings.js");
const S = (defaultShare, calls = {}) => ({ defaultShare, calls });
assert.equal(shouldShare({ eventId: "a" }, S(true)), true, "default on");
assert.equal(shouldShare({ eventId: "a" }, S(false)), false, "default off");
assert.equal(shouldShare({ eventId: "a" }, S(false, { a: { share: true } })), true, "call switch beats default");
assert.equal(shouldShare({ eventId: "a" }, S(true, { a: { share: false } })), false);
assert.equal(shouldShare({ eventId: "a", private: true }, S(true, { a: { share: true } })), false, "#private always wins");
assert.equal(shouldJoin({ eventId: "a" }, S(true)), true);
assert.equal(shouldJoin({ eventId: "a" }, S(true, { a: { join: false } })), false);
assert.equal(shouldJoin({ eventId: null }, S(true)), true);
console.log("ok  switches");
const { chooseModel, hardwareGuess } = await import("../engine/whisper.js");
const thisPc = { threads: 4, ramGb: 15.4 }, fastPc = { threads: 16, ramGb: 32 }, oldPc = { threads: 2, ramGb: 4 };
assert.equal(hardwareGuess(thisPc), "balanced");
assert.equal(hardwareGuess(fastPc), "accurate");
assert.equal(hardwareGuess(oldPc), "fast");
assert.equal(chooseModel("fast", {}, fastPc), "fast", "a manual choice is kept");
assert.equal(chooseModel("auto", {}, thisPc), "balanced");
assert.equal(chooseModel("auto", { balanced: 3.2 }, thisPc), "fast", "too slow -> step down");
assert.equal(chooseModel("auto", { accurate: 5 }, fastPc), "balanced", "measured slow large model -> step down");
assert.equal(chooseModel("auto", { balanced: 0.4 }, thisPc), "accurate", "plenty of room -> try bigger");
assert.equal(chooseModel("auto", { balanced: 0.4, accurate: 5 }, thisPc), "balanced", "but not one already too slow");
assert.equal(chooseModel("auto", { balanced: 1.2 }, thisPc), "balanced");
console.log("ok  whisper model choice");
const { eventsNeedingBot } = await import("../engine/invite.js");
const future = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const evt = (id, extra = {}) => ({ id, summary: id, status: "confirmed", hangoutLink: "https://meet.google.com/abc-defg-hij",
  start: { dateTime: future(2) }, end: { dateTime: future(3) }, organizer: { self: true }, attendees: [{ email: "client@x.com" }], ...extra });
const picked = eventsNeedingBot([
  evt("mine"),
  evt("theirs", { organizer: { self: false, email: "client@x.com" } }),
  evt("already", { attendees: [{ email: "Bot@Gmail.com" }] }),
  evt("no-link", { hangoutLink: undefined }),
  evt("switched-off"),
  evt("over", { start: { dateTime: future(-3) }, end: { dateTime: future(-2) } }),
], "bot@gmail.com", { defaultShare: true, calls: { "switched-off": { join: false } } }).map((e) => e.id);
assert.deepEqual(picked, ["mine"]);
console.log("ok  auto-invite picks only calls you host");
const { summarize, testKey } = await import("../engine/summarize.js");
const { config: cfg } = await import("../engine/config.js");
cfg.anthropicKey = "";
process.env.MINITELY_NO_CLAUDE_CODE = "1";
const noKey = await summarize({ title: "t", entries: [{ speaker: "A", text: "hi", at: 0 }] });
assert.equal(noKey.noKey, true);
assert.equal(noKey.action_points.length, 0);
await assert.rejects(testKey("hello"), /doesn't look like/);
console.log("ok  no Claude key -> transcript-only notes");

// Empty calls: the bot's own "You" lines don't count, and nothing is sent
{
  const { processSaved } = await import("../engine/pipeline.js");
  const { events } = await import("../engine/events.js");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minitely-empty-"));
  cfg.ownerEmail = "owner@example.com";
  const seen = [];
  events.on("empty", (e) => seen.push(e.reason));
  const run = async (recording) => {
    const f = path.join(dir, "call.json");
    fs.writeFileSync(f, JSON.stringify({ meeting: { title: "Empty", attendees: ["a@example.com"] }, recording, notes: null, delivered: null }));
    return processSaved(f);
  };
  const a = await run({ entries: [{ speaker: "You", text: "a TV in the room", at: 0 }], sawOthers: false });
  const b = await run({ entries: [], sawOthers: true });
  assert.deepEqual([a.skipped, b.skipped, a.delivered, b.delivered, a.notes], ["nobody-joined", "nothing-said", null, null, null]);
  assert.deepEqual(seen, ["nobody-joined", "nothing-said"]);
  fs.rmSync(dir, { recursive: true });
  console.log("ok  empty calls send nothing");
}
{
  const { whisperHeard, keepTasks } = await import("../engine/notes.js");
  const talk = [{ text: "we agreed Samuel will write the content this week and David will edit every video before Friday so Sophia can share them with the whole team" }];
  assert.equal(whisperHeard([{ text: "Speakers: Thank you. ".repeat(60) }], talk), false, "made-up filler isn't speech");
  assert.equal(whisperHeard([], talk), false);
  assert.equal(whisperHeard(talk, talk), true);
  const quick = { action_points: [{ task: "Edit" }] };
  assert.equal(keepTasks({ summary: [], action_points: [] }, quick).action_points.length, 1);
  assert.equal(keepTasks({ action_points: [{ task: "A" }, { task: "B" }] }, quick).action_points.length, 2);
  console.log("ok  Whisper can't wipe tasks");
}
console.log("\nAll offline checks passed.");
