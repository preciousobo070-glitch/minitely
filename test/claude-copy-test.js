// node test/claude-copy-test.js -> the real app picks up Claude's copied answer.
// Runs with its own empty folder, a pretend clipboard and a pretend browser, so yours aren't touched.
import { _electron } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minitely-copy-"));
fs.mkdirSync(path.join(dir, "data", "meetings"), { recursive: true });
fs.writeFileSync(path.join(dir, "data", "meetings", "call-a.json"), JSON.stringify({ meeting: { title: "Launch planning", start: "2026-12-17T10:00:00Z", attendees: [] }, recording: { entries: [{ speaker: "Sam", text: "I'll send the budget", at: 1 }] }, waiting: { since: "2026-12-17T11:00:00Z", why: "chat" } }));
const app = await _electron.launch({ executablePath: (await import("electron")).default, args: ["."], env: { ...process.env, MINITELY_USER_DIR: dir }, timeout: 30000 });
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".view:not([hidden])");
  await app.evaluate(({ clipboard, shell }) => {
    globalThis.fake = { clip: "", opened: [] };
    clipboard.writeText = (t) => void (fake.clip = t);
    clipboard.readText = () => fake.clip;
    shell.openExternal = async (u) => void fake.opened.push(u);
  });
  await page.evaluate(() => { window.got = []; window.minitely.onAnswer((a) => window.got.push(a)); });
  const r = await page.evaluate(() => window.minitely.copyForClaude("call-a"));
  assert.equal(r.ok, true, r.error);
  const fake = await app.evaluate(() => fake);
  assert.deepEqual(fake.opened, ["https://claude.ai/new"], "nothing from the call is in the link");
  const code = fake.clip.match(/CALL ([0-9A-F]{6})/)[1];
  const copy = async (t) => { await app.evaluate((_e, t) => void (fake.clip = t), t); await page.waitForTimeout(1600); };
  await copy("something private");
  assert.equal(await page.evaluate(() => window.got.length), 0);
  const answer = `CALL ${code}\nSUMMARY\n- Short call.\nACTION POINTS\n- Send the budget | Sam | |`;
  await copy(answer);
  assert.deepEqual(await page.evaluate(() => window.got), [{ id: "call-a", text: answer }]);
  console.log("ok  the real app picks up the copied answer, and nothing else");
} finally {
  await app.close();
}
