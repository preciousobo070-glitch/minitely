// npm run join -- https://meet.google.com/abc-defg-hij [optional title]
// Sends the bot into a call right now (not from the calendar). Notes go only to you.
import { runMeeting } from "./pipeline.js";
import { requireOwnerEmail } from "./config.js";

requireOwnerEmail();
const [url, ...titleParts] = process.argv.slice(2);
if (!url || !url.includes("meet.google.com")) {
  console.error("Usage: npm run join -- https://meet.google.com/abc-defg-hij \"Call title\"");
  process.exit(1);
}
const result = await runMeeting({
  eventId: null,
  key: url,
  title: titleParts.join(" ") || "Google Meet call",
  start: new Date().toISOString(),
  end: null,
  meetUrl: url,
  attendees: [],
  organizer: "",
});
if (result.improving) await result.improving;
process.exit(0);
