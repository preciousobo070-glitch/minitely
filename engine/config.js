// Central settings. Values come from the .env file (see .env.example).
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
// The app sets MINITELY_DATA_DIR to its own folder in the user's profile.
export const DATA_DIR = process.env.MINITELY_DATA_DIR || path.join(ROOT, "data");
export const MEETINGS_DIR = path.join(DATA_DIR, "meetings");
export const BOT_PROFILE_DIR = path.join(DATA_DIR, "bot-browser-profile");
export const GOOGLE_CREDENTIALS_FILE = process.env.MINITELY_CREDENTIALS || path.join(ROOT, "config", "credentials.json");
export const GOOGLE_TOKEN_FILE = path.join(DATA_DIR, "google-token.json");
export const STATE_FILE = path.join(DATA_DIR, "state.json");
// Downloaded tools (Whisper). The app keeps them in its own folder in the user's profile.
export const TOOLS_DIR = process.env.MINITELY_TOOLS_DIR || path.join(ROOT, "tools");

const bool = (v, d) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v, d) => (v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v));

export const config = {
  // Who you are: notes always go here.
  ownerEmail: process.env.OWNER_EMAIL || "",
  // Name shown in the call for the bot.
  botName: process.env.BOT_NAME || "Minitely",
  // The bot's own Google account email (so it isn't emailed its own notes).
  botEmail: (process.env.BOT_EMAIL || "").toLowerCase(),
  // Also email + share the doc with the other guests on the calendar invite.
  sendToAttendees: bool(process.env.SEND_TO_ATTENDEES, true),
  // Record the call audio and, after the quick notes, redo the transcript with Whisper.
  recordAudio: bool(process.env.RECORD_AUDIO, true),
  // Open the control page in your browser when the note-taker starts.
  openDashboard: bool(process.env.OPEN_DASHBOARD, true),
  // Anyone with the Doc link can view it (needed for guests whose company blocks outside shares).
  linkSharing: bool(process.env.LINK_SHARING, true),
  // Post a message in the Meet chat telling people the call is being transcribed.
  announceInChat: bool(process.env.ANNOUNCE_IN_CHAT, true),
  announcement:
    process.env.ANNOUNCEMENT ||
    "Hi all, I'm Minitely, a note taker. I'm capturing the transcript of this call and will email notes and action points to the attendees afterwards.",
  // Run the browser without a window. Visible is more reliable with Meet.
  headless: bool(process.env.HEADLESS, false),
  // Join this many minutes before the scheduled start (0 = on time).
  joinMinutesEarly: num(process.env.JOIN_MINUTES_EARLY, 1),
  // Give up if nobody lets the bot in within this many minutes.
  admitTimeoutMinutes: num(process.env.ADMIT_TIMEOUT_MINUTES, 15),
  // Leave when the bot has been alone in the call for this many seconds.
  aloneLeaveSeconds: num(process.env.ALONE_LEAVE_SECONDS, 60),
  // ...but before the call's scheduled end, wait this long (someone's network may have dropped).
  aloneLeaveSecondsEarly: num(process.env.ALONE_LEAVE_SECONDS_EARLY, 300),
  // "Attend for me": wait this long for the first person to turn up.
  attendWaitSeconds: num(process.env.ATTEND_WAIT_SECONDS, 900),
  // Leave if nobody has spoken for this many minutes (safety net).
  silenceLeaveMinutes: num(process.env.SILENCE_LEAVE_MINUTES, 10),
  // Hard cap on how long the bot stays in one call.
  maxCallMinutes: num(process.env.MAX_CALL_MINUTES, 240),
  // How often to check the calendar.
  pollSeconds: num(process.env.POLL_SECONDS, 60),
  // Only join calls you're hosting (true) or every Meet call on your calendar (false).
  onlyMyMeetings: bool(process.env.ONLY_MY_MEETINGS, false),
  claudeModel: process.env.CLAUDE_MODEL || "claude-haiku-5-5",
  // The user's own Claude API key (the app loads it from its encrypted store). Without one,
  // notes still go out with the full transcript, just no summary or action points.
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  timeZone: process.env.TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
};

export function requireOwnerEmail() {
  if (!config.ownerEmail) {
    throw new Error("Not signed in yet");
  }
}
