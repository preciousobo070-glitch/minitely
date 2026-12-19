// node test/finished-test.js  ->  "Is this done?" with a made-up Claude answer.
import assert from "node:assert/strict";
import { earlierTasks, findFinished } from "../engine/finished.js";

const T = (key, noteId, start, done = false) => ({ key, task: `Task ${key}`, owner: "Sam", noteId, title: "Weekly", start, done });
const now = { id: "n2", start: "2026-12-18T10:00:00" };
const all = [T("old", "n1", "2026-12-16T10:00:00"), T("done", "n1", "2026-12-16T10:00:00", true), T("same", "n2", now.start), T("future", "n3", "2026-12-19T10:00:00")];
const tasks = earlierTasks(all, now);
assert.deepEqual(tasks.map((t) => t.key), ["old"], "only open tasks from earlier calls");

const entries = [{ speaker: "Dana", text: "Hello" }, { speaker: "x", text: "  " }, { speaker: "Sam", text: `I sent it\nyesterday ${"a".repeat(300)}` }];
const say = (finished) => async () => ({ finished });
const run = (f, o = {}) => findFinished({ ...now, title: "New", entries, tasks, ask: say(f), ...o });
const [hit] = await run([{ task: 1, line: 2 }]);
assert.equal(hit.key, "old");
assert.equal(hit.who, "Sam");
assert.ok(hit.quote.startsWith("I sent it yesterday") && hit.quote.length <= 220, "the real words, shortened");
assert.deepEqual(await run([{ task: 9, line: 1 }, { task: 1, line: 99 }, { task: 0, line: 0 }]), [], "made-up numbers are ignored");
assert.equal((await run([{ task: 1, line: 1 }, { task: 1, line: 2 }])).length, 1, "asked once per task");
const never = () => assert.fail("no need to ask Claude");
assert.deepEqual(await run([], { tasks: [], ask: never }), []);
assert.deepEqual(await run([], { entries: [], ask: never }), []);
console.log("ok  is this done?: earlier open tasks only, real quotes");
