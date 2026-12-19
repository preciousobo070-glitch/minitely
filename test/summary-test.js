// node test/summary-test.js  ->  who writes the summary, notes that wait for one, and reading Claude's pasted answer.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minitely-summary-"));
process.env.MINITELY_DATA_DIR = dir;
process.env.MINITELY_NO_CLAUDE_CODE = "1";
process.env.ANTHROPIC_API_KEY = "";
const { config } = await import("../engine/config.js");
const { setPrefs } = await import("../engine/settings.js");
const { summaryRoute, automatic, parseAnswer, callCode, watchForAnswer } = await import("../engine/route.js");
const { processSaved, finishWaiting, requestText } = await import("../engine/pipeline.js");
const { summarize } = await import("../engine/summarize.js");
const { events } = await import("../engine/events.js");
const { listWaiting, readNote, listNotes, markReminded } = await import("../engine/notes.js");
config.ownerEmail = "owner@example.com";

const KEY = "sk-ant-" + "x".repeat(30);
assert.equal(summaryRoute({}), "none");
config.anthropicKey = KEY;
assert.equal(summaryRoute({}), "key", "someone who already has a key keeps using it");
assert.equal(summaryRoute({ summaryBy: "chat" }), "chat", "their own choice wins");
assert.deepEqual([automatic({ summaryBy: "code" }), automatic({ summaryBy: "key" }), automatic({ summaryBy: "chat" })], [true, true, false]);
config.anthropicKey = "";
console.log("ok  who writes the summary");

const good = "SUMMARY\n- Launch moves to 14 January.\n- Budget still open.\nACTION POINTS\n- Send the budget | Sam | Friday | 2026-12-18\n- Pick a support owner | | | ";
const want = { summary: ["Launch moves to 14 January.", "Budget still open."], action_points: [{ task: "Send the budget", owner: "Sam", due: "Friday", due_date: "2026-12-18" }, { task: "Pick a support owner", owner: "", due: "", due_date: "" }] };
assert.deepEqual(parseAnswer(good), want);
assert.deepEqual(parseAnswer("Here are your notes:\n```\n" + good + "\n```\nLet me know if you want changes!"), want, "a code block with chat around it");
assert.deepEqual(parseAnswer(good + "\n\nLet me know if you want changes!"), want, "chat after it isn't a task");
assert.deepEqual(parseAnswer(good.replace("SUMMARY", "## **Summary:**").replace("ACTION POINTS", "**Action items**").replace(/^- /gm, "• ")), want, "other headings and bullets");
assert.deepEqual(parseAnswer(good.replace(/^- /gm, "").replace(/\n/g, "\r\n")), want, "bullets lost in copying");
assert.deepEqual(parseAnswer("# Summary\n1. Launch moves to 14 January.\n2. Budget still open.\n# Action points\n| Task | Who | Deadline | Date |\n|---|---|---|---|\n| Send the budget | Sam | Friday | 2026-12-18 |\n| Pick a support owner | - | not said | N/A |"), want, "a table");
assert.deepEqual(parseAnswer("SUMMARY\n- Just a chat.\nACTION POINTS\n- none").action_points, []);
assert.deepEqual(parseAnswer("```\nSUMMARY\n- Just a chat.\nACTION POINTS\n- none\n```\nAnything else?").action_points, []);
assert.equal(parseAnswer("SUMMARY\n- a\nACTION POINTS\n- t | Sam | soon | 2026-02-31").action_points[0].due_date, "", "impossible dates are dropped");
assert.throws(() => parseAnswer("  "), /Paste Claude's answer/);
assert.throws(() => parseAnswer("I can't help with that"), /couldn't find the summary/);
console.log("ok  reads Claude's pasted answer");

// Picking up the copied answer: only this call's, only once each, and nothing else the user copies.
const code = callCode("call-a");
assert.match(code, /^[0-9A-F]{6}$/);
const mine = `CALL ${code}\n${good}`;
assert.deepEqual(parseAnswer(mine, "call-a"), want);
assert.deepEqual(parseAnswer(good, "call-a"), want, "pasted by hand without the code is fine");
assert.throws(() => parseAnswer(mine, "call-b"), /different call/);
let clip = "";
const got = [];
const stop = watchForAnswer({ id: "call-a", every: 5, read: () => { if (clip === "busy") throw new Error("locked"); return clip; }, found: (t) => got.push(t) });
const copy = async (t) => { clip = t; await new Promise((r) => setTimeout(r, 60)); };
for (const other of ["a private password", good, `CALL ${callCode("call-b")}\n${good}`, `CALL ${code} and nothing else`, "busy"]) await copy(other);
assert.deepEqual(got, [], "anything else you copy is ignored");
await copy("```\n" + mine + "\n```");
await copy(mine.replace("14 January", "15 January"));
assert.equal(got.length, 2, "once each, and a corrected answer too");
stop();
await copy(mine);
assert.equal(got.length, 2, "stopped");
console.log("ok  picks up Claude's copied answer, and nothing else");

const meetings = path.join(dir, "meetings");
fs.mkdirSync(meetings);
const make = (id) => {
  const f = path.join(meetings, `${id}.json`);
  fs.writeFileSync(f, JSON.stringify({ meeting: { title: "Launch planning", start: "2026-12-17T10:00:00Z", attendees: ["sam@example.com"], eventId: id }, recording: { entries: [{ speaker: "You", text: "bot chatter", at: 0 }, { speaker: "Sam", text: "I'll send the budget on Friday", at: 4000 }], sawOthers: true }, notes: null, delivered: null }));
  return f;
};
const seen = [];
events.on("needs-summary", (e) => seen.push(`${e.id}:${e.why}`));
events.on("sent", () => assert.fail("nothing may be sent in this test"));

setPrefs({ summaryBy: "chat" });
const a = make("call-a");
const ra = await processSaved(a);
assert.deepEqual([ra.waiting.why, ra.notes, ra.delivered], ["chat", null, null]);
assert.equal(readNote("call-a").status, "waiting");
assert.equal(listNotes()[0].status, "waiting");
await processSaved(a);
assert.deepEqual(seen, ["call-a:chat"], "you're told once, not every time");
markReminded("call-a", 1);
assert.deepEqual(listWaiting().map((w) => [w.id, w.reminded, w.hasNotes]), [["call-a", 1, false]]);
const req = requestText(a);
assert.match(req, new RegExp(`CALL ${code}\\nSUMMARY`));
assert.match(req, /Sam: I'll send the budget on Friday/);
assert.match(req, /Thursday, 17 December 2026/);
assert.doesNotMatch(req, /bot chatter|sam@example\.com/, "no bot lines, no email addresses");
assert.throws(() => parseAnswer(req), /request, not Claude's answer/);
await assert.rejects(summarize({ title: "t", entries: [{ speaker: "A", text: "hi", at: 0 }] }));
console.log("ok  free Claude: nothing goes out until you add the summary");

// Claude can't be reached (a key was chosen but is missing): hold, count the tries, never send a bare transcript.
setPrefs({ summaryBy: "key" });
const b = make("call-b");
await processSaved(b);
const rb = await processSaved(b);
assert.deepEqual([rb.waiting.why, rb.waiting.tries, rb.delivered], ["failed", 2, null]);
console.log("ok  Claude out of reach: the notes wait");

// Sending fails here (no Google sign-in): the summary you added must not be lost.
await assert.rejects(finishWaiting(a, want));
assert.deepEqual(JSON.parse(fs.readFileSync(a, "utf8")).notes, want);
assert.deepEqual([readNote("call-a").status, listWaiting().find((w) => w.id === "call-a").hasNotes], ["waiting", true]);
fs.writeFileSync(b, JSON.stringify({ ...JSON.parse(fs.readFileSync(b, "utf8")), delivered: { docUrl: "x" } }));
await assert.rejects(finishWaiting(b, want), /already been sent/);
const [x, y] = await Promise.allSettled([finishWaiting(a), finishWaiting(a)]);
assert.ok([x, y].some((r) => /already working/.test(r.reason?.message)), "two clicks can't send twice");
console.log("ok  nothing lost, nothing sent twice");

// The whole way through with a pretend Google: the Doc is made, the first email fails, the second works.
const { google } = await import("googleapis");
const { configureAuth } = await import("../engine/google-auth.js");
const did = [];
let mailDown = true;
const body = async (r) => { let t = ""; for await (const c of r) t += c; return t; };
google.drive = () => ({
  files: {
    create: async ({ media }) => (did.push(["doc", await body(media.body)]), { data: { id: "doc1", webViewLink: "https://docs.google.com/document/d/doc1" } }),
    update: async ({ fileId, media }) => (did.push([`update ${fileId}`, await body(media.body)]), {}),
    export: async () => ({ data: new ArrayBuffer(8) }),
  },
  permissions: { create: async ({ requestBody: r }) => void did.push([`share ${r.emailAddress || r.type}`]) },
});
google.gmail = () => ({ users: { messages: { send: async ({ requestBody }) => {
  if (mailDown) throw new Error("no internet");
  did.push(["email", Buffer.from(requestBody.raw, "base64url").toString()]);
} } } });
events.removeAllListeners("sent");
const sent = [];
events.on("sent", (e) => sent.push(e.id));
configureAuth({ store: { read: () => ({ refresh_token: "pretend" }), write() {}, clear() {} } });

setPrefs({ summaryBy: "chat", defaultShare: true });
const c = make("call-c");
await processSaved(c);
assert.deepEqual(did, [], "no Doc, no sharing, no email before the summary");
await assert.rejects(finishWaiting(c, want), /no internet/);
assert.equal(readNote("call-c").status, "waiting");
mailDown = false;
const rc = await finishWaiting(c);
assert.deepEqual(rc.delivered.recipients, ["owner@example.com", "sam@example.com"]);
assert.deepEqual([did.filter((d) => d[0] === "doc").length, did.filter((d) => d[0] === "email").length, sent], [1, 1, ["call-c"]], "one Doc and one email, even after a failed try");
assert.match(did.find((d) => d[0] === "doc")[1], /Launch moves to 14 January/);
assert.equal(readNote("call-c").status, "sent");
assert.equal(listWaiting().some((w) => w.id === "call-c"), false);
await assert.rejects(finishWaiting(c, "no-summary"), /already been sent/);

did.length = 0;
const d = make("call-d");
await processSaved(d);
await finishWaiting(d, "no-summary");
assert.equal(did.filter((x) => x[0] === "email").length, 1);
assert.equal(readNote("call-d").noSummary, true);
assert.doesNotMatch(did.find((x) => x[0] === "doc")[1], /API key|Settings/, "guests don't read about your settings");
console.log("ok  sent once the summary is in, or without one when you choose that");
fs.rmSync(dir, { recursive: true });
process.exit(0);
