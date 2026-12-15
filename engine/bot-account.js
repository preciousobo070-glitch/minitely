// Optional: give the bot its own Google account (a spare Gmail the user creates).
// Signed in, the bot joins under that account's name and can be added to invites,
// so nobody has to click Admit. Without one it joins as a guest with the name from Settings.
import { launchBrowser } from "./bot.js";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function emailOnAccountPage(page) {
  if (!/^https:\/\/myaccount\.google\.com\//.test(page.url())) return null;
  const text = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
  return text.match(EMAIL)?.[0]?.toLowerCase() || null;
}

/**
 * Opens the bot's browser on Google's sign-in page for the user to sign in themselves.
 * Resolves with the account's email once signed in; rejects if the window is closed or after 10 minutes.
 */
export async function signInBot() {
  const ctx = await launchBrowser({ headless: false });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto("https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com/", { waitUntil: "domcontentloaded" });
    const deadline = Date.now() + 10 * 60e3;
    let closed = false;
    ctx.on("close", () => (closed = true));
    while (Date.now() < deadline) {
      if (closed || page.isClosed()) throw new Error("The sign-in window was closed before signing in");
      const email = await emailOnAccountPage(page);
      if (email) return email;
      await sleep(2000);
    }
    throw new Error("Sign-in timed out");
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Which account the bot's browser is signed in to, or null. */
export async function botAccountEmail() {
  const ctx = await launchBrowser({ headless: true });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto("https://myaccount.google.com/", { waitUntil: "domcontentloaded" });
    await sleep(3000);
    return await emailOnAccountPage(page);
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Sign the bot's browser out of Google (it goes back to joining as a guest). */
export async function signOutBot() {
  const ctx = await launchBrowser({ headless: true });
  try {
    await ctx.clearCookies();
  } finally {
    await ctx.close().catch(() => {});
  }
}
