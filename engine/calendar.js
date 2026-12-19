// Finds Google Meet calls on your calendar that are starting now.
import { google } from "googleapis";
import { config } from "./config.js";
import { loadSettings, shouldAttend } from "./settings.js";

/** Pull a Meet link out of an event (conference data, or a link pasted in the description/location). */
export function meetLinkOf(ev) {
  if (ev.hangoutLink) return ev.hangoutLink;
  const ep = ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video");
  if (ep?.uri?.includes("meet.google.com")) return ep.uri;
  const m = `${ev.location || ""} ${ev.description || ""}`.match(
    /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i
  );
  return m ? m[0] : null;
}

/** Real people on the invite (no meeting rooms, no the bot, no declines). */
export function attendeeEmailsOf(ev) {
  const out = new Set();
  for (const a of ev.attendees || []) {
    if (!a.email || a.resource) continue;
    if (a.email.endsWith("resource.calendar.google.com")) continue;
    if (a.responseStatus === "declined") continue;
    const e = a.email.toLowerCase();
    if (config.botEmail && e === config.botEmail) continue;
    out.add(e);
  }
  if (ev.organizer?.email && !ev.organizer.email.endsWith("calendar.google.com")) {
    out.add(ev.organizer.email.toLowerCase());
  }
  return [...out];
}

// Put "#private" in an event's title or description to keep its notes to yourself.
export const PRIVATE_TAG = /(^|\s)#private\b|\[private\]/i;

export function toMeeting(ev) {
  const isPrivate = PRIVATE_TAG.test(ev.summary || "") || PRIVATE_TAG.test(ev.description || "");
  return {
    private: isPrivate,
    eventId: ev.id,
    key: `${ev.id}@${ev.start?.dateTime}`,
    title: (ev.summary || "").replace(PRIVATE_TAG, " ").replace(/\s+/g, " ").trim() || "Untitled call",
    start: ev.start?.dateTime,
    end: ev.end?.dateTime,
    meetUrl: meetLinkOf(ev),
    attendees: attendeeEmailsOf(ev),
    organizer: ev.organizer?.email || "",
  };
}

/** Meet calls that should be joined right now. */
export async function meetingsStartingNow(auth) {
  const cal = google.calendar({ version: "v3", auth });
  const now = Date.now();
  const res = await cal.events.list({
    calendarId: "primary",
    timeMin: new Date(now - 6 * 3600e3).toISOString(), // catches calls already in progress
    timeMax: new Date(now + (config.joinMinutesEarly + 1) * 60e3).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 50,
  });

  const out = [];
  const settings = loadSettings();
  for (const ev of res.data.items || []) {
    if (ev.status === "cancelled" || !ev.start?.dateTime) continue; // skip all-day
    const start = Date.parse(ev.start.dateTime);
    const end = Date.parse(ev.end.dateTime);
    if (start - config.joinMinutesEarly * 60e3 > now || end <= now) continue;
    const me = (ev.attendees || []).find((a) => a.self);
    // You declined: the bot stays out too, unless you asked it to attend for you.
    const attend = shouldAttend({ eventId: ev.id }, settings);
    if (me?.responseStatus === "declined" && !attend) continue;
    if (config.onlyMyMeetings && !ev.organizer?.self && !attend) continue;
    const m = toMeeting(ev);
    if (m.meetUrl) out.push(m);
  }
  return out;
}

/** Upcoming Meet calls for the control page (default: the next 7 days). */
export async function upcomingMeetings(auth, days = 7) {
  const cal = google.calendar({ version: "v3", auth });
  const now = Date.now();
  const res = await cal.events.list({
    calendarId: "primary",
    timeMin: new Date(now - 3 * 3600e3).toISOString(),
    timeMax: new Date(now + days * 86400e3).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    maxResults: 100,
  });
  const out = [];
  for (const ev of res.data.items || []) {
    if (ev.status === "cancelled" || !ev.start?.dateTime) continue;
    if (Date.parse(ev.end.dateTime) <= now) continue;
    const me = (ev.attendees || []).find((a) => a.self);
    const m = toMeeting(ev);
    if (!m.meetUrl) continue;
    m.declined = me?.responseStatus === "declined";
    out.push(m);
  }
  return out;
}
