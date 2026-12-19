// node test/attend-test.js  ->  "Attend for me": which call wins, how long the bot waits, and the private catch-up.
import assert from "node:assert/strict";
import { pickCalls } from "../engine/watcher.js";
import { aloneWaitSeconds, silenceLimitMs } from "../engine/bot.js";
import { shouldJoin, shouldAttend, attendMessage } from "../engine/settings.js";
import { writeCatchup } from "../engine/catchup.js";
import { buildDocHtml } from "../engine/deliver.js";

const M = (id, attend = false) => ({ eventId: id, meetUrl: `u/${id}`, key: id, title: id, attend });
const attends = (m) => m.attend;
const ids = (l) => l.map((m) => m.key);
const pick = (list, current) => {
  const p = pickCalls(list, { current, attends });
  return [p.run?.key ?? null, ids(p.skip), p.leaveFor?.key ?? null];
};
assert.deepEqual(pick([M("a"), M("b")]), ["a", ["b"], null], "as before: first one wins");
assert.deepEqual(pick([M("a"), M("b", true)]), ["b", ["a"], null], "the one to attend wins");
assert.deepEqual(pick([M("a", true), M("b", true)]), ["a", [], null], "the second one to attend is tried later");
assert.deepEqual(pick([M("b")], M("a")), [null, ["b"], null]);
assert.deepEqual(pick([M("b", true)], M("a")), [null, [], "b"], "leaves an ordinary call for it");
assert.deepEqual(pick([M("b", true)], M("a", true)), [null, [], null], "never leaves a call it's attending");
assert.deepEqual(pick([M("a", true)], M("a", true)), [null, ["a"], null], "never rejoins the call it's in");
assert.deepEqual(pick([]), [null, [], null]);

const wait = (o) => aloneWaitSeconds({ attend: false, sawOthers: false, early: true, scheduledEnd: "x", ...o });
assert.equal(wait({}), 300);
assert.equal(wait({ attend: true }), 900, "15 minutes for people to turn up");
assert.equal(wait({ attend: true, sawOthers: true }), 300, "everyone left: as usual");
assert.equal(wait({ attend: true, early: false }), 60, "past the end: as usual");
assert.ok(silenceLimitMs({ attend: true, sawOthers: false }) > 900e3, "the silence rule can't cut the wait short");
assert.equal(silenceLimitMs({ attend: true, sawOthers: true }), 600e3);

const s = { firstName: "Precious", defaultShare: true, calls: { a: { attend: true, join: false }, b: { attend: true, attendMessage: "" }, c: { join: false } } };
assert.equal(shouldJoin({ eventId: "a" }, s), true);
assert.equal(shouldJoin({ eventId: "c" }, s), false);
assert.equal(shouldAttend({ eventId: null }, s), false);
assert.equal(attendMessage({ eventId: "a" }, s), "Precious can't make this call, so Minitely is taking notes for them.");
assert.equal(attendMessage({ eventId: "b" }, s), "", "can be switched off");

const entries = [{ speaker: "Dana", text: "Hello", at: 0 }, { speaker: "Dana", text: "Precious should send the file", at: 5000 }, { speaker: "Sam", text: "Precious is great", at: 9000 }];
const answer = { decided: [], asked: [{ text: "Send the file", line: 2 }, { text: "Made up", line: 99 }], questions: [], mentions: [2, 3, 3, 50] };
const c = await writeCatchup({ title: "T", entries, name: "Precious", ask: async () => answer });
assert.deepEqual(c.asked, [{ text: "Send the file", who: "Dana", quote: "Precious should send the file", at: 5000 }], "real words only");
assert.deepEqual(c.mentions, [{ who: "Sam", quote: "Precious is great", at: 9000 }], "no repeats");

const doc = buildDocHtml({ meeting: { title: "T", start: "2026-12-18T10:00:00Z", attendees: [] }, notes: { summary: ["S"], action_points: [], catchup: c }, entries: [], catchup: c });
assert.ok(!doc.includes("Send the file"), "the catch-up never reaches the Doc");
console.log("ok  attend for me: which call wins, waiting, private catch-up");
