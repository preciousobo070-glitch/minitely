// node test/guests-test.js  ->  the rules for reminding other people, with made-up people and dates.
import assert from "node:assert/strict";
import { EMAIL, isTheirs, guessEmail, dueGuests, sendTime, guestsToSend, composeGuest } from "../engine/guests.js";
import { compose } from "../engine/reminders.js";

const at = (t, day = 16) => new Date(`2026-12-${day}T${t}:00`);
const T = (key, owner, dueDate, extra) => ({ key, task: `Task ${key}`, owner, dueDate, noteId: "n1", title: "Weekly", start: "2026-12-14T10:00:00", ...extra });
assert.equal(isTheirs(T("a", "Jordan Avery"), "Precious"), true);
for (const o of ["Precious Obo", "", "Unknown speaker", "Everyone"]) assert.equal(isTheirs(T("a", o), "Precious"), false, o);

const invite = ["precious@x.com", "jordan.a@x.com", "bot5@x.com"];
assert.equal(guessEmail("Jordan Avery", invite, ["precious@x.com"]), "jordan.a@x.com");
assert.equal(guessEmail("Samuel Idu", invite), "", "joined by link: no guess");
assert.equal(guessEmail("Sam Obi", ["sam.a@x.com", "sam.b@x.com"]), "", "two fit: no guess");
assert.ok(EMAIL.test("a@b.co") && !EMAIL.test("a@b") && !EMAIL.test("a@b.co, c@d.co") && !EMAIL.test("a@b.co\r\nBcc: x@y.co"));

const base = { people: { jordan: "d@x.com", "jordan a": "d@x.com", dana: "dana@x.com" }, allowed: (id) => id === "n1", firstName: "Precious" };
const tasks = [
  T("today", "Jordan", "2026-12-16"), T("tomorrow", "Jordan A", "2026-12-17"),
  T("later", "Jordan", "2026-12-18"), T("past", "Jordan", "2026-12-15"), T("nodate", "Jordan", null),
  T("done", "Dana", "2026-12-16", { done: true }), T("off", "Dana", "2026-12-16", { noteId: "n2" }),
  T("noemail", "Samuel", "2026-12-16"), T("mine", "Precious Obo", "2026-12-16"),
];
const keys = (l) => l.map((g) => g.task.key);
assert.deepEqual(keys(dueGuests({ ...base, now: at("09:00"), tasks })), ["today", "tomorrow"]);
assert.deepEqual(dueGuests({ ...base, now: at("09:00"), tasks, sent: { "d@x.com": "2026-12-16" } }), [], "already emailed today");

assert.equal(+sendTime(at("09:00")), +at("14:00"));
assert.equal(+sendTime(at("13:30")), +at("15:30"), "always 2 hours' warning");
assert.equal(sendTime(at("19:00")), null, "never late at night");
assert.equal(sendTime(at("23:00")), null);

const plan = { day: "2026-12-16", at: at("14:00").toISOString(), keys: ["today", "tomorrow"] };
const send = (t, o = {}, day = 16) => guestsToSend({ ...base, tasks, plan, now: at(t, day), ...o });
assert.deepEqual(send("13:59"), [], "not before the time you were told");
assert.deepEqual(send("14:00").map((g) => [g.email, g.tasks.length]), [["d@x.com", 2]], "one email per person");
assert.deepEqual(send("14:00", { plan: null }), [], "no warning, no email");
assert.deepEqual(send("21:00"), []);
assert.deepEqual(send("14:00", {}, 17), [], "an old plan never carries over");
assert.deepEqual(send("14:00", { tasks: tasks.map((t) => ({ ...t, done: true })) }), [], "ticked off after the warning");
assert.deepEqual(send("14:00", { plan: { ...plan, keys: ["tomorrow"] } })[0].tasks.map((t) => t.key), ["tomorrow"], "'Don't send' is respected");
assert.deepEqual(send("14:00", { allowed: () => false }), [], "switched off after the warning");

const m = composeGuest({ tasks: [T("<x>", "Jordan Avery", "2026-12-15")], from: "Precious", ownerEmail: "p@x.com", now: at("10:00") });
assert.match(m.text, /^Hi Jordan,\n\nA quick reminder from our call "Weekly" on Monday,? 14 December\. You have this to do:\n• Task <x> \(was due Tuesday,? 15 December\)/);
assert.match(m.text, /If you've already done it, thank you, just let me know\./);
assert.ok(m.html.includes("Task &lt;x&gt;") && !m.html.includes("<x>"));
assert.ok(m.html.includes("mailto:p%40x.com?subject=Done%3A%20Task"));
assert.match(composeGuest({ tasks: [T("a", "Sam and Dana")], ownerEmail: "p@x.com" }).text, /^Hi,/);

// The user's own reminder carries the warning, even with no tasks of their own
const g = { at: at("14:00"), list: dueGuests({ ...base, now: at("09:00"), tasks }) };
const w = compose({ tasks: [], guests: g }, { now: at("09:00") });
assert.match(w.title, /^Going out to other people at 2:00\sPM/);
assert.match(w.body, /Jordan: Task today/);
assert.match(w.html, /tick it off in Minitely before 2:00\sPM/);
assert.match(compose({ tasks: [T("z", "Precious")], guests: g }, { now: at("09:00") }).body, /Going out at 2:00\sPM/);
console.log("ok  reminding others: who, when, warning first, wording");
