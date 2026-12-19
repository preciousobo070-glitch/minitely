// The control page: http://localhost:4545 (only reachable from this PC).
// Lists upcoming Meet calls with two switches each, plus the default for new calls.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { MEETINGS_DIR } from "./config.js";
import { upcomingMeetings } from "./calendar.js";
import { whisperUsed } from "./notes.js";
import { loadSettings, setCallSwitch, setDefaultShare, shouldShare, shouldJoin } from "./settings.js";

export const DASHBOARD_PORT = Number(process.env.DASHBOARD_PORT) || 4545;

export function recentNotes(limit = 8) {
  if (!fs.existsSync(MEETINGS_DIR)) return [];
  return fs
    .readdirSync(MEETINGS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const d = JSON.parse(fs.readFileSync(path.join(MEETINGS_DIR, f), "utf8"));
        return {
          title: d.meeting?.title,
          start: d.meeting?.start,
          docUrl: d.delivered?.docUrl || null,
          sentTo: d.delivered?.recipients?.length || 0,
          improved: whisperUsed(d),
        };
      } catch {
        return null;
      }
    })
    .filter((x) => x && x.title)
    .sort((a, b) => String(b.start).localeCompare(String(a.start)))
    .slice(0, limit);
}

const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = "";
    req.on("data", (d) => {
      b += d;
      if (b.length > 10000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(b || "{}"));
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** status(): { busy, currentTitle } from the watcher. */
export function startDashboard({ auth, status }) {
  let cache = { at: 0, calls: [] };
  const calls = async (fresh) => {
    if (fresh || Date.now() - cache.at > 60e3) cache = { at: Date.now(), calls: await upcomingMeetings(auth) };
    return cache.calls;
  };

  const server = http.createServer(async (req, res) => {
    // Only this PC, and only requests from the page itself (blocks other websites posting here).
    const host = (req.headers.host || "").split(":")[0];
    if (!["localhost", "127.0.0.1"].includes(host)) return json(res, 403, { error: "forbidden" });
    try {
      if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(PAGE);
      }
      if (req.method === "GET" && req.url.startsWith("/api/state")) {
        const s = loadSettings();
        const list = await calls(req.url.includes("fresh=1"));
        return json(res, 200, {
          ...status(),
          defaultShare: s.defaultShare,
          calls: list.map((m) => ({
            eventId: m.eventId,
            title: m.title,
            start: m.start,
            end: m.end,
            guests: m.attendees.length,
            declined: m.declined,
            taggedPrivate: m.private,
            share: shouldShare(m, s),
            join: shouldJoin(m, s),
            custom: Boolean(s.calls[m.eventId] && "share" in s.calls[m.eventId]),
          })),
          recent: recentNotes(),
        });
      }
      if (req.method === "POST" && req.headers["x-notetaker"] === "1") {
        const body = await readBody(req);
        if (req.url === "/api/default" && typeof body.share === "boolean") {
          setDefaultShare(body.share);
          return json(res, 200, { ok: true });
        }
        if (req.url === "/api/call" && typeof body.eventId === "string" && ["share", "join"].includes(body.key) && typeof body.value === "boolean") {
          setCallSwitch(body.eventId, body.key, body.value);
          return json(res, 200, { ok: true });
        }
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  });
  server.on("error", (e) => console.log(`[dashboard] could not start on port ${DASHBOARD_PORT}: ${e.message}`));
  server.listen(DASHBOARD_PORT, "127.0.0.1", () =>
    console.log(`[dashboard] control page: http://localhost:${DASHBOARD_PORT}`)
  );
  return server;
}

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Notetaker controls</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#1d2129; --muted:#667085; --line:#e4e7ec; --on:#1f7a4d; --off:#c4c9d2; --warn:#b54708; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111317; --card:#1a1d23; --text:#e8eaed; --muted:#98a2b3; --line:#2a2f37; --on:#3fb27f; --off:#4a515c; --warn:#f79009; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width: 760px; margin: 32px auto; padding: 0 16px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 15px; margin: 28px 0 10px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
  .status { color: var(--muted); margin-bottom: 18px; } .status b { color: var(--text); }
  .dot { display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--on); margin-right:6px; vertical-align:middle; }
  .dot.live { background:#d92d20; animation: pulse 1.2s infinite; } @keyframes pulse { 50% { opacity:.35; } }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; }
  .row { display:flex; align-items:center; gap:16px; padding:14px 16px; border-top:1px solid var(--line); }
  .row:first-child { border-top:0; }
  .info { flex:1; min-width:0; } .title { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .meta { color:var(--muted); font-size:13px; } .tag { color:var(--warn); font-size:12px; margin-left:6px; }
  .sw { display:flex; flex-direction:column; align-items:center; gap:3px; font-size:12px; color:var(--muted); width:86px; }
  .toggle { position:relative; width:44px; height:24px; border:0; border-radius:12px; background:var(--off); cursor:pointer; transition:background .15s; padding:0; }
  .toggle::after { content:""; position:absolute; top:3px; left:3px; width:18px; height:18px; border-radius:50%; background:#fff; transition:left .15s; }
  .toggle[aria-checked="true"] { background:var(--on); } .toggle[aria-checked="true"]::after { left:23px; }
  .toggle:disabled { opacity:.45; cursor:not-allowed; } .toggle:focus-visible { outline:2px solid var(--on); outline-offset:2px; }
  .muted-row { opacity:.55; } .empty { padding:18px 16px; color:var(--muted); }
  a { color:inherit; } .note a { font-weight:600; }
  .err { color:#d92d20; margin-top:10px; min-height:1em; font-size:13px; }
</style></head>
<body><main>
  <h1>Notetaker controls</h1>
  <div class="status" id="status">Loading…</div>

  <div class="card"><div class="row">
    <div class="info"><div class="title">Send notes to guests by default</div>
      <div class="meta">For any call you haven't switched yourself. Off means only you get the notes.</div></div>
    <div class="sw"><button class="toggle" id="def" role="switch" aria-checked="false" aria-label="Send notes to guests by default"></button></div>
  </div></div>

  <h2>Upcoming Meet calls (next 7 days)</h2>
  <div class="card" id="calls"><div class="empty">Loading…</div></div>
  <div class="err" id="err"></div>

  <h2>Recent notes</h2>
  <div class="card" id="recent"><div class="empty">Loading…</div></div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const when = (iso) => new Date(iso).toLocaleString([], { weekday:"short", day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" });
const post = (url, body) => fetch(url, { method:"POST", headers:{ "content-type":"application/json", "x-notetaker":"1" }, body: JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error("Couldn't save the switch"); });

function toggle(checked, label, onChange, disabled) {
  const b = document.createElement("button");
  b.className = "toggle"; b.setAttribute("role","switch"); b.setAttribute("aria-checked", String(checked));
  b.setAttribute("aria-label", label); b.disabled = !!disabled;
  b.onclick = async () => {
    const v = b.getAttribute("aria-checked") !== "true";
    b.setAttribute("aria-checked", String(v)); $("err").textContent = "";
    try { await onChange(v); load(); } catch (e) { b.setAttribute("aria-checked", String(!v)); $("err").textContent = e.message; }
  };
  return b;
}

function sw(label, el) { const d = document.createElement("div"); d.className = "sw"; d.append(el, label); return d; }

async function load(fresh) {
  let s;
  try { s = await (await fetch("/api/state" + (fresh ? "?fresh=1" : ""))).json(); }
  catch { $("status").innerHTML = "<b>The note-taker isn't running.</b> Start it, then refresh this page."; return; }
  if (s.error) { $("err").textContent = s.error; return; }
  $("status").innerHTML = s.busy
    ? '<span class="dot live"></span><b>In a call now:</b> ' + esc(s.currentTitle)
    : '<span class="dot"></span><b>Running.</b> Watching your calendar.';
  $("def").setAttribute("aria-checked", String(s.defaultShare));

  const box = $("calls"); box.innerHTML = "";
  if (!s.calls.length) box.innerHTML = '<div class="empty">No Google Meet calls in the next 7 days.</div>';
  for (const c of s.calls) {
    const row = document.createElement("div"); row.className = "row" + (c.join && !c.declined ? "" : " muted-row");
    const tag = c.taggedPrivate ? '<span class="tag">#private in event</span>' : c.declined ? '<span class="tag">you declined</span>' : "";
    row.innerHTML = '<div class="info"><div class="title">' + esc(c.title) + tag + '</div><div class="meta">' + when(c.start) + " · " + c.guests + " invited</div></div>";
    row.append(
      sw("Bot joins", toggle(c.join, "Bot joins " + c.title, (v) => post("/api/call", { eventId:c.eventId, key:"join", value:v }), c.declined)),
      sw("Share notes", toggle(c.share, "Share notes for " + c.title, (v) => post("/api/call", { eventId:c.eventId, key:"share", value:v }), c.taggedPrivate))
    );
    box.append(row);
  }

  const rec = $("recent"); rec.innerHTML = "";
  if (!s.recent.length) rec.innerHTML = '<div class="empty">No notes yet.</div>';
  for (const n of s.recent) {
    const row = document.createElement("div"); row.className = "row note";
    row.innerHTML = '<div class="info"><div class="title">' + (n.docUrl ? '<a href="' + esc(n.docUrl) + '" target="_blank" rel="noopener">' + esc(n.title) + "</a>" : esc(n.title)) + '</div><div class="meta">' + (n.start ? when(n.start) + " · " : "") +
      (n.docUrl ? "sent to " + n.sentTo + (n.sentTo === 1 ? " person" : " people") + (n.improved ? " · improved with Whisper" : "") : "not sent yet") + "</div></div>";
    rec.append(row);
  }
}
$("def").onclick = async () => {
  const v = $("def").getAttribute("aria-checked") !== "true";
  $("def").setAttribute("aria-checked", String(v));
  try { await post("/api/default", { share: v }); load(); } catch (e) { $("err").textContent = e.message; load(); }
};
load(true);
setInterval(load, 30000);
</script></body></html>`;
