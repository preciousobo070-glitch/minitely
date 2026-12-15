// node test/ui-preview.js -> renders the setup and home screens with sample data (no Google needed).
import { chromium } from "playwright-core";
import path from "node:path";
import { pathToFileURL } from "node:url";
const url = pathToFileURL(path.resolve("app/ui/index.html")).href;
const browser = await chromium.launch({ channel: "msedge", headless: true });
for (const [name, setupDone] of [["setup", false], ["home", true]]) {
  const page = await browser.newPage({ viewport: { width: 980, height: 760 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((setupDone) => {
    const ok = (data) => Promise.resolve({ ok: true, data });
    const day = (d, h) => { const t = new Date(); t.setDate(t.getDate() + d); t.setHours(h, 0, 0, 0); return t.toISOString(); };
    window.minitely = {
      state: () => ok({ signedIn: true, account: "you@gmail.com", setupDone, defaultShare: true, autoInvite: true, startWithWindows: true, bot: { running: true, busy: false } }),
      calls: () => ok([
        { eventId: "a", title: "Strategy call with Ada", start: day(1, 10), guests: 2, share: true, join: true },
        { eventId: "b", title: "Investor update", start: day(2, 14), guests: 4, share: false, join: true, taggedPrivate: true },
        { eventId: "c", title: "Weekly team sync", start: day(3, 13), guests: 6, share: true, join: false },
      ]),
      recent: () => ok([{ title: "Weekly team meeting", start: day(0, 13), docUrl: "https://docs.google.com/document/d/x", sentTo: 6, improved: true }]),
      setCall: () => ok(true), setDefaultShare: () => ok(true), setPref: () => ok(true), saveSetup: () => ok(true),
      signIn: () => ok({}), cancelSignIn: () => ok(), signOut: () => ok(true), openDoc: () => ok(true), onChanged: () => {},
    };
  }, setupDone);
  await page.goto(url);
  await page.waitForTimeout(800);
  if (name === "home") await page.click("#btn-settings");
  await page.screenshot({ path: `data/ui-${name}.png`, fullPage: true });
  console.log(name, "errors:", errors.length ? errors : "none");
}
await browser.close();
