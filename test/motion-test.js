// node test/motion-test.js -> the button movements: a press never delays a click, the ball runs once and then the click does its job.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
const b = await chromium.launch({ channel: "msedge", headless: true });
async function open(reducedMotion) {
  const p = await b.newPage({ viewport: { width: 980, height: 760 }, reducedMotion });
  await p.addInitScript(() => {
    window.calls = [];
    const state = { signedIn: false, theme: "light", bot: {}, whisper: {}, claudeKey: {}, reminders: {} };
    window.minitely = new Proxy({}, { get: (_, k) => (...a) => (k.startsWith("on") ? undefined : k === "state" ? Promise.resolve({ ok: true, data: state }) : (window.calls.push(k), k === "signIn" ? new Promise(() => {}) : Promise.resolve({ ok: true, data: null }))) });
  });
  await p.goto(pathToFileURL(path.resolve("app/ui/index.html")).href);
  await p.waitForSelector("#v-welcome:not([hidden])");
  return p;
}
const signIns = (p) => p.evaluate(() => window.calls.filter((c) => c === "signIn").length);
let p = await open("no-preference");
await p.waitForTimeout(1700); // lights on
assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector("#v-welcome .pic"), "::before").opacity), "0", "the lights finish coming on");
await p.click("#btn-signin");
assert.equal(await p.locator("#btn-signin.ball").count(), 1, "the ball rolls in");
await p.mouse.down(); await p.mouse.up(); // an impatient second click
assert.equal(await signIns(p), 0);
await p.waitForTimeout(1100);
assert.equal(await signIns(p), 1, "one sign-in, after the ball, even when clicked twice");
p = await open("reduce");
await p.click("#btn-signin");
assert.equal(await signIns(p), 1, "no movement, no wait, when Windows animations are off");
await b.close();
console.log("ok  button movements");
