// Watches the calendar and joins each Google Meet call as it starts.
// Used by the app (startWatcher) and by the command-line runner (index.js).
import fs from "node:fs";
import { config, STATE_FILE, DATA_DIR } from "./config.js";
import { meetingsStartingNow } from "./calendar.js";
import { runMeeting } from "./pipeline.js";
import { shouldJoin } from "./settings.js";
import { events } from "./events.js";

export function startWatcher({ auth, log = (...a) => console.log(new Date().toLocaleTimeString(), ...a), onChange = () => {} }) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { handled: {} };
  const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  let busy = false; // the bot's browser profile can only be in one call at a time
  let currentTitle = null;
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
    for (const m of meetings) {
      if (state.handled[m.key]) continue;
      if (!shouldJoin(m)) {
        // Switched off on the control page. Not marked as handled, so switching it back on still works.
        if (!skippedLogged.has(m.key)) log(`not joining "${m.title}": switched off`);
        skippedLogged.add(m.key);
        continue;
      }
      if (busy) {
        log(`skipping "${m.title}": already in another call`);
        state.handled[m.key] = { status: "skipped-overlap", at: new Date().toISOString() };
        saveState();
        continue;
      }
      run(m);
    }
  }

  function run(m, how = "joining") {
      state.handled[m.key] = { status: "joining", at: new Date().toISOString() };
      saveState();
      busy = true;
      currentTitle = m.title;
      onChange();
      log(`${how} "${m.title}" (${m.meetUrl}) with ${m.attendees.length} invited`);
      runMeeting(m)
        .then((r) => (state.handled[m.key] = { status: "delivered", doc: r.delivered.docUrl }))
        .catch((e) => {
          log(`"${m.title}" failed:`, e.message);
          events.emit("failed", { title: m.title, error: e.message });
          state.handled[m.key] = { status: "failed", error: e.message };
        })
        .finally(() => {
          busy = false;
          currentTitle = null;
          saveState();
          onChange();
        });
  }

  log(`Watching the calendar for ${config.ownerEmail} every ${config.pollSeconds}s.`);
  tick();
  const timer = setInterval(tick, config.pollSeconds * 1000);
  return {
    status: () => ({ busy, currentTitle }),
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
