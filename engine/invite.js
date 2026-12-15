// "Add the bot to my Meet invites": puts the bot's Google account on the guest list of
// upcoming Meet calls you host, so Meet lets it straight in (no Admit button).
// Only calls you organize, only ones the bot is switched on for, and guests aren't emailed.
import { google } from "googleapis";
import { meetLinkOf, toMeeting } from "./calendar.js";
import { shouldJoin } from "./settings.js";

/** Which of these events need the bot added. Pure, so it can be tested offline. */
export function eventsNeedingBot(events, botEmail, settings, now = Date.now()) {
  const bot = botEmail.toLowerCase();
  return events.filter((ev) => {
    if (ev.status === "cancelled" || !ev.start?.dateTime) return false;
    if (Date.parse(ev.end?.dateTime) <= now) return false;
    if (!ev.organizer?.self) return false; // only calls you host
    if (!meetLinkOf(ev)) return false;
    if ((ev.attendees || []).some((a) => (a.email || "").toLowerCase() === bot)) return false;
    return shouldJoin(toMeeting(ev), settings);
  });
}

export async function inviteBot(auth, botEmail, { days = 7, log = console.log } = {}) {
  if (!botEmail) return 0;
  const cal = google.calendar({ version: "v3", auth });
  const now = Date.now();
  const res = await cal.events.list({
    calendarId: "primary",
    timeMin: new Date(now).toISOString(),
    timeMax: new Date(now + days * 86400e3).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 100,
  });
  const todo = eventsNeedingBot(res.data.items || [], botEmail);
  for (const ev of todo) {
    await cal.events.patch({
      calendarId: "primary",
      eventId: ev.id,
      sendUpdates: "none", // don't email the other guests about it
      requestBody: { attendees: [...(ev.attendees || []), { email: botEmail }] },
    });
    log(`[invite] added the bot to "${ev.summary}" (${ev.start.dateTime})`);
  }
  return todo.length;
}
