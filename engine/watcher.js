// Watches the calendar and joins each Google Meet call as it starts.
// Used by the app (startWatcher) and by the command-line runner (index.js).
import fs from "node:fs";
import { config, STATE_FILE, DATA_DIR } from "./config.js";
import { meetingsStartingNow } from "./calendar.js";
import { runMeeting } from "./pipeline.js";
import { shouldJoin, shouldAttend } from "./settings.js";
import { events } from "./events.js";

/**
 * The bot can only be in one call at a time. A call it's attending for the user always wins:
 * over calls starting together, and over a call it's already in.
 * current: the call it's in now, or null. Returns { run, skip: [], leaveFor }.
 */
export function pickCalls(meetings, { current = null, attends }) {
  const same = (m) => current && ((m.eventId && m.eventId === current.eventId) || (m.meetUrl && m.meetUrl === current.meetUrl));
  const sorted = [...meetings].sort((a, b) => attends(b) - attends(a));
  if (!current) {
    const [run, ...rest] = sorted;
    // Another call to attend isn't given up on: it's tried again once the bot is free.
    return { run: run || null, skip: rest.filter((m) => !attends(m)), leaveFor: null };
  }
  const waiting = sorted.filter((m) => attends(m) && !same(m));
  return { run: null, skip: sorted.filter((m) => !waiting.includes(m)), leaveFor: !attends(current) && waiting[0] ? waiting[0] : null };
}

export function startWatcher({ auth, log = (...a) => console.log(new Date().toLocaleTimeString(), ...a), onChange = () => {} }) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { handled: {} };
  const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  let busy = false; // the bot's browser profile can only be in one call at a time
  let currentTitle = null;
  let current = null;
  let leaveFor = null; // a call to attend for the user that has started while the bot is in another one
  let stopped = false;
  const skippedLogged = new Set();

  async function tick() {
    if (stopped) return;
    let meetings;
    try {
      meetings = await meetingsStartingNow(auth);
    } catch (e) {
      log("calendar check failed:", e.message);
      return;
    }
    if (stopped) return;
    const ready = [];
    for (const m of meetings) {
      if (state.handled[m.key]) continue;
      if (!shouldJoin(m)) {
        // Switched off on the control page. Not marked as handled, so switching it back on still works.
        if (!skippedLogged.has(m.key)) log(`not joining "${m.title}": switched off`);
        skippedLogged.add(m.key);
        continue;
      }
      ready.push(m);
    }
    const pick = pickCalls(ready, { current: busy ? current : null, attends: (m) => shouldAttend(m) });
    if (pick.leaveFor && !leaveFor) {
      leaveFor = pick.leaveFor;
      log(`leaving "${currentTitle}" to attend "${leaveFor.title}" for you`);
      events.emit("switching", { from: currentTitle, to: leaveFor.title });
    }
    if (pick.run) run(pick.run);
    for (const m of pick.skip) {
      log(`skipping "${m.title}": already in another call`);
      state.handled[m.key] = { status: "skipped-overlap", at: new Date().toISOString() };
      saveState();
    }
  }

  function run(m, how = "joining") {
      state.handled[m.key] = { status: "joining", at: new Date().toISOString() };
      saveState();
      busy = true;
      currentTitle = m.title;
      current = m;
      leaveFor = null;
      onChange();
      log(`${how} "${m.title}" (${m.meetUrl}) with ${m.attendees.length} invited`);
      runMeeting(m, { shouldLeave: () => (leaveFor ? `it had to attend "${leaveFor.title}" for you` : null) })
        .then((r) => (state.handled[m.key] = r.skipped ? { status: r.skipped } : r.waiting ? { status: "waiting-summary" } : { status: "delivered", doc: r.delivered.docUrl }))
        .catch((e) => {
          log(`"${m.title}" failed:`, e.message);
          events.emit("failed", { title: m.title, error: e.message, attend: shouldAttend(m) });
          state.handled[m.key] = { status: "failed", error: e.message };
        })
        .finally(() => {
          busy = false;
          currentTitle = null;
          current = null;
          const next = leaveFor;
          leaveFor = null;
          saveState();
          onChange();
          if (next) tick(); // straight on to the call it left for
        });
  }

  log(`Watching the calendar for ${config.ownerEmail} every ${config.pollSeconds}s.`);
  tick();
  const timer = setInterval(tick, config.pollSeconds * 1000);
  return {
    status: () => ({ busy, currentTitle, attending: Boolean(current && shouldAttend(current)) }),
    /** Send the bot into a call right now (a calendar call, or any Meet link). */
    joinNow(m) {
      if (stopped) throw new Error("The bot is off. Turn it on first.");
      if (busy) throw new Error(`The bot is already in "${currentTitle}".`);
      run(m, "joining now (asked by you)");
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
