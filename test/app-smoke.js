// node test/app-smoke.js -> starts the real app with a debug port, checks the first screen, saves a screenshot.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
// Its own empty folder, so it can run next to your real Minitely and never touches your account.
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "minitely-smoke-"));
const electronExe = (await import("electron")).default;
const proc = spawn(electronExe, [".", "--remote-debugging-port=9333"], { stdio: "ignore", env: { ...process.env, MINITELY_USER_DIR: userDir } });
const quit = () => { try { process.kill(proc.pid); } catch {} };
try {
  let browser;
  for (let i = 0; i < 40 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await chromium.connectOverCDP("http://127.0.0.1:9333").catch(() => null);
  }
  if (!browser) throw new Error("app didn't start");
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("index.html"));
    if (!page) await new Promise((r) => setTimeout(r, 500));
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.waitForSelector(".view:not([hidden])", { timeout: 20000 });
  const view = await page.evaluate(() => document.querySelector(".view:not([hidden])").id);
  fs.mkdirSync("data", { recursive: true });
  await page.screenshot({ path: path.join("data", `smoke-${view}.png`) });
  const state = await page.evaluate(() => window.minitely.state());
  const claude = await page.evaluate(() => window.minitely.claudeStatus());
  const bad = await page.evaluate(() => window.minitely.openClaude("https://example.com"));
  const parsed = await page.evaluate(() => window.minitely.checkSummary("SUMMARY\n- a\nACTION POINTS\n- b | c | d | 2026-12-18"));
  console.log("claude:", JSON.stringify(claude), "| other pages refused:", !bad.ok, "| reads an answer:", JSON.stringify(parsed));
  console.log("visible view:", view);
  console.log("state:", JSON.stringify(state));
  console.log("page errors:", errors.length ? errors : "none");
  await browser.close().catch(() => {});
} finally {
  quit();
}
process.exit(0);
