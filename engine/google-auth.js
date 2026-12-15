// Google sign-in (calendar read, create docs, send mail).
// The app plugs in an encrypted token store and its own way of opening the browser;
// without them it falls back to a plain JSON file and the system browser.
import fs from "node:fs";
import http from "node:http";
import { exec } from "node:child_process";
import { google } from "googleapis";
import { GOOGLE_CREDENTIALS_FILE, GOOGLE_TOKEN_FILE, DATA_DIR } from "./config.js";

export const SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly", // see your meetings + guest list
  "https://www.googleapis.com/auth/drive.file", // create/share the notes docs (only files this app makes)
  "https://www.googleapis.com/auth/gmail.send", // email the notes (send only, can't read your mail)
];

// Only asked for when the user turns on "Add the bot to my Meet invites".
export const INVITE_SCOPE = "https://www.googleapis.com/auth/calendar.events"; // add the bot as a guest on calls you host

let tokenStore = {
  read: () => (fs.existsSync(GOOGLE_TOKEN_FILE) ? JSON.parse(fs.readFileSync(GOOGLE_TOKEN_FILE, "utf8")) : null),
  write: (t) => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(GOOGLE_TOKEN_FILE, JSON.stringify(t, null, 2));
  },
  clear: () => fs.rmSync(GOOGLE_TOKEN_FILE, { force: true }),
};
let opener = (url) => {
  const cmd =
    process.platform === "win32"
      ? `rundll32 url.dll,FileProtocolHandler "${url}"`
      : process.platform === "darwin"
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  exec(cmd, () => {});
};

/** The app calls this once at start: { read(), write(tokens), clear() } and openUrl(url). */
export function configureAuth({ store, openUrl } = {}) {
  if (store) tokenStore = store;
  if (openUrl) opener = openUrl;
}

function loadClientSecrets() {
  if (!fs.existsSync(GOOGLE_CREDENTIALS_FILE)) {
    throw new Error(`Missing Google client file: ${GOOGLE_CREDENTIALS_FILE}`);
  }
  const raw = JSON.parse(fs.readFileSync(GOOGLE_CREDENTIALS_FILE, "utf8"));
  const c = raw.installed || raw.web;
  if (!c) throw new Error("The Google client file is not an OAuth client file");
  return c;
}

function makeClient(redirectUri) {
  const c = loadClientSecrets();
  return new google.auth.OAuth2(c.client_id, c.client_secret, redirectUri);
}

const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f6f7f9;color:#1d2129}
div{text-align:center;max-width:420px}h1{font-size:22px}p{color:#667085}</style></head><body><div><h1>${title}</h1><p>${body}</p></div></body></html>`;

let pendingLogin = null;

/** Opens the browser for Google sign-in and waits up to 10 minutes for it to finish. */
export async function interactiveLogin({ extraScopes = [] } = {}) {
  if (pendingLogin) pendingLogin.cancel();
  const server = http.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const client = makeClient(redirectUri);
  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: [...SCOPES, ...extraScopes],
  });

  let cancel;
  const code = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Sign-in timed out")), 10 * 60e3);
    cancel = () => {
      clearTimeout(timer);
      reject(new Error("Sign-in cancelled"));
    };
    server.on("request", (req, res) => {
      const u = new URL(req.url, redirectUri);
      const c = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      if (!c && !err) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        c
          ? page("You're signed in", "You can close this tab and go back to Minitely.")
          : page("Sign-in didn't finish", "Go back to Minitely and try again.")
      );
      clearTimeout(timer);
      if (c) resolve(c);
      else reject(new Error(err === "access_denied" ? "Sign-in was cancelled" : err));
    });
  });
  pendingLogin = { cancel };
  opener(authUrl);
  try {
    const { tokens } = await client.getToken(await code);
    const missing = [...SCOPES, ...extraScopes].filter((s) => !(tokens.scope || "").includes(s));
    if (missing.length) throw new Error("Please tick all the boxes on Google's permission screen");
    tokenStore.write(tokens);
    client.setCredentials(tokens);
    return client;
  } finally {
    pendingLogin = null;
    server.close();
  }
}

/** Has the user granted this permission? */
export function hasScope(scope) {
  try {
    return (tokenStore.read()?.scope || "").split(/\s+/).includes(scope);
  } catch {
    return false;
  }
}

export function cancelLogin() {
  if (pendingLogin) pendingLogin.cancel();
}

export function isSignedIn() {
  try {
    return Boolean(tokenStore.read()?.refresh_token);
  } catch {
    return false;
  }
}

/** Authorized client for background use. Throws if not signed in. */
export function getAuthClient() {
  const saved = tokenStore.read();
  if (!saved) throw new Error("Not signed in to Google yet");
  const client = makeClient("http://127.0.0.1");
  client.setCredentials(saved);
  // Keep the saved token fresh when Google rotates it.
  client.on("tokens", (t) => tokenStore.write({ ...tokenStore.read(), ...t }));
  return client;
}

/** The signed-in account's email (the primary calendar's id is the account address). */
export async function getAccountEmail(auth) {
  const cal = google.calendar({ version: "v3", auth });
  const res = await cal.calendarList.get({ calendarId: "primary" });
  return (res.data.id || "").toLowerCase();
}

/** The account's display name, e.g. "Precious Obo". Uses the Drive access Minitely already has. */
export async function getDisplayName(auth) {
  const drive = google.drive({ version: "v3", auth });
  const res = await drive.about.get({ fields: "user(displayName)" });
  return (res.data.user?.displayName || "").trim();
}

/** Move a Doc Minitely made to the Drive bin (the owner can restore it there for 30 days). */
export async function trashDriveFile(auth, fileId) {
  const drive = google.drive({ version: "v3", auth });
  await drive.files.update({ fileId, requestBody: { trashed: true } });
}

/** Revoke the app's access at Google and forget the token. */
export async function signOut() {
  const saved = tokenStore.read();
  if (saved?.refresh_token || saved?.access_token) {
    try {
      await makeClient("http://127.0.0.1").revokeToken(saved.refresh_token || saved.access_token);
    } catch {}
  }
  tokenStore.clear();
}
