// node test/reminders-test.js  ->  the rules for task reminders, with made-up dates.
import assert from "node:assert/strict";
import { DEFAULTS, parseDue, isMine, bellOf, isStale, baseline, dueNow, nextAt, compose } from "../engine/reminders.js";

// 14 Dec 2026 is a Monday.
const call = "2026-12-14T10:00:00";
const at = (day, time = "09:00") => new Date(`2026-12-${String(day).padStart(2, "0")}T${time}:00`);
const D = (n) => `2026-12-${String(n).padStart(2, "0")}`;
for (const [said, day] of [["Tomorrow", D(15)], ["by Thursday", D(17)], ["Monday", D(21)], ["20 Dec", D(20)], ["December 20th", D(20)], ["5 January", "2027-01-05"], ["end of the week", D(18)], ["in 3 days", D(17)], ["today", D(14)], ["2026-12-19", D(19)], ["soon", null], ["next quarter", null], ["", null], ["31 Feb", null]])
  assert.equal(parseDue(said, call), day, said);
assert.equal(isMine({ owner: "Precious Obo" }, "precious"), true);
assert.equal(isMine({ owner: "" }, "Precious"), false);

const T = (key, dueDate, extra) => ({ key, task: `Task ${key}`, owner: "Precious Obo", dueDate, title: "Call", start: call, ...extra });
const go = (now, last, o = {}) => dueNow({ now, last, cfg: { ...DEFAULTS, ...o.cfg }, tasks: o.tasks || [T("a")], rules: o.rules, firstName: "Precious" });
const keys = (r) => r?.tasks?.map((t) => t.key).join("") ?? r;

// Run the clock minute by minute-ish over several days and collect what's sent.
const simulate = (o, fromDay, toDay, isOn = () => true) => {
  const sent = [];
  let last = D(fromDay - 1);
  for (let d = fromDay; d <= toDay; d++)
    for (let h = 0; h < 24; h++) {
      if (!isOn(d, h)) continue;
      const now = at(d, `${String(h).padStart(2, "0")}:00`);
      const r = go(now, last, o);
      if (!r) continue;
      last = r.day;
      if (r.tasks) sent.push(`${d}@${h}:${keys(r)}${r.late ? " late" : ""}`);
    }
  return sent;
};
const weekly = { every: "weekly", weekday: 1 };
assert.deepEqual(simulate({}, 14, 21), ["14@9:a", "15@9:a", "16@9:a", "17@9:a", "18@9:a", "21@9:a"], "weekdays: skips the weekend");
assert.deepEqual(simulate({ cfg: { every: "daily" } }, 18, 20), ["18@9:a", "19@9:a", "20@9:a"]);
assert.deepEqual(simulate({ cfg: weekly }, 14, 28), ["14@9:a", "21@9:a", "28@9:a"]);
// Weekly, with a Thursday deadline: Wed, Thu, then Fri-Sun overdue, then weekly again. Never two a day.
assert.deepEqual(simulate({ cfg: weekly, tasks: [T("a"), T("p", D(17))] }, 14, 28), ["14@9:ap", "16@9:p", "17@9:p", "18@9:p", "19@9:p", "20@9:p", "21@9:ap", "28@9:ap"]);
// PC off at 9, on at 11: one late reminder. Off three days: one, not three.
assert.deepEqual(simulate({}, 15, 15, (d, h) => h >= 11), ["15@11:a late"]);
assert.deepEqual(simulate({}, 15, 18, (d, h) => d === 18 && h >= 13), ["18@13:a late"]);
// On at 7 after a missed day: today's 9:00 covers it, so still one message.
assert.deepEqual(simulate({}, 15, 16, (d, h) => d === 16 && h >= 7), ["16@9:a"]);
// Missed weekly Monday, PC back on Wednesday morning: sent then, marked late.
assert.deepEqual(simulate({ cfg: weekly }, 14, 18, (d) => d >= 16), ["16@0:a late"]);
// Nothing open at 9:00, then a call adds a task at 15:00: no "late" reminder for it.
assert.deepEqual(go(at(15), D(14), { tasks: [] }), { day: D(15) });
assert.equal(go(at(15, "15:00"), D(15)), null);
// Done, muted, snoozed, not mine, turned on by hand
assert.deepEqual(go(at(15), D(14), { tasks: [T("a", null, { done: true })] }), { day: D(15) });
assert.equal(keys(go(at(15), D(14), { tasks: [T("a"), T("b"), T("c"), T("x", null, { owner: "Dana" }), T("y", null, { owner: "" })], rules: { a: { mute: true }, b: { until: D(16) }, y: { on: true } } })), "cy");
assert.equal(bellOf(T("b"), { until: D(16) }, "Precious", D(16)).state, "on", "snooze ends on its day");
// Switching on at 2 PM doesn't send this morning's
assert.equal(baseline(at(15, "14:00"), DEFAULTS), D(15));
assert.equal(baseline(at(15, "07:00"), DEFAULTS), D(14));
assert.equal(+nextAt({ now: at(18, "12:00"), cfg: DEFAULTS, tasks: [T("a")], firstName: "Precious", last: D(18) }), +at(21));
assert.equal(+nextAt({ now: at(18, "12:00"), cfg: DEFAULTS, tasks: [T("a", D(17))], firstName: "Precious", last: D(18) }), +at(19));
assert.equal(nextAt({ now: at(18), cfg: DEFAULTS, tasks: [], firstName: "Precious", last: D(18) }), null);
// Two weeks old
assert.equal(isStale(T("a"), null, D(27)), false);
assert.equal(isStale(T("a"), null, D(28)), true);
assert.equal(isStale(T("a"), { kept: D(28) }, D(30)), false);
// Words
const r = go(at(17, "11:00"), D(16), { tasks: [T("a"), T("p", D(17)), T("o", D(15))] });
const m = compose(r, { now: at(17, "11:00"), name: "<b>" });
assert.match(m.title, /Your 9:00\sAM reminder: 3 open tasks/);
assert.match(m.body, /^Late because .*Overdue: Task o\. Due today: Task p/);
assert.match(m.subject, /3 open tasks, 1 due today, 1 overdue/);
assert.ok(m.html.includes("&lt;b&gt;") && !m.html.includes("<p>Hi <b>"));
console.log("ok  reminders: schedule, deadlines, late, snooze, wording");
