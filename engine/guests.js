// Reminding other people about tasks they took on in a call. Rules and wording only; nothing is sent here.
//
//   - By hand: "Remind them" on a task. You see the email first.
//   - Automatic: off unless you switch it on for a call. Only tasks with a deadline, the day before and
//     on the day, only to addresses you've confirmed, and never without telling you at least 2 hours ahead.
//   - One email a day per person at most, with only their own tasks in it.
import { addDays, isMine, ymd } from "./reminders.js";

export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;
const SEND_HOUR = 14;
const LAST_HOUR = 20; // nobody gets one of these late at night
const WARNING_MS = 2 * 3600e3;

/** People are remembered by the name in their tasks. */
export const personKey = (name) => String(name || "").toLowerCase().replace(/\s+/g, " ").trim();

/** Is this someone else's task, with a name on it? */
export const isTheirs = (task, firstName) => Boolean(personKey(task.owner)) && !/^(you|someone|unknown|unknown speaker|everyone|all|team)$/i.test(task.owner.trim()) && !isMine(task, firstName);

/** Best guess at someone's address from the invite: only when exactly one guest fits the name. */
export function guessEmail(name, attendees = [], exclude = []) {
  const not = new Set(exclude.filter(Boolean).map((e) => e.toLowerCase()));
  const words = personKey(name).normalize("NFKD").replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
  const fits = attendees.filter((e) => !not.has(e.toLowerCase()) && words.some((w) => e.toLowerCase().split("@")[0].replace(/[^a-z]/g, "").includes(w)));
  return fits.length === 1 ? fits[0].toLowerCase() : "";
}

/**
 * Automatic emails to warn the user about today: [{ task, email }].
 * allowed(noteId): switched on for that call, and the call isn't private.
 */
export function dueGuests({ now, tasks, people, sent = {}, allowed, firstName }) {
  const today = ymd(now);
  return tasks
    .filter((t) => !t.done && isTheirs(t, firstName) && (t.dueDate === today || t.dueDate === addDays(today, 1)) && allowed(t.noteId))
    .map((task) => ({ task, email: people[personKey(task.owner)] }))
    .filter((g) => g.email && sent[g.email] !== today);
}

/** When today's would go out: 2 PM, or 2 hours after the warning if that's later. null = too late today. */
export function sendTime(now) {
  const at = new Date(now);
  at.setHours(SEND_HOUR, 0, 0, 0);
  const t = new Date(Math.max(at.getTime(), now.getTime() + WARNING_MS));
  return ymd(t) === ymd(now) && t.getHours() < LAST_HOUR ? t : null;
}

/** Of the ones the user was warned about, what to send now: [{ email, tasks }], one per person. */
export function guestsToSend({ now, plan, ...rest }) {
  if (!plan || plan.day !== ymd(now) || now < new Date(plan.at) || now.getHours() >= LAST_HOUR) return [];
  const byEmail = new Map();
  for (const { task, email } of dueGuests({ now, ...rest })) {
    if (!plan.keys.includes(task.key)) continue;
    byEmail.set(email, [...(byEmail.get(email) || []), task]);
  }
  return [...byEmail].map(([email, tasks]) => ({ email, tasks }));
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const long = (d) => new Date(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

/** The email to one person: { subject, text (for the preview), html }. */
export function composeGuest({ tasks, from, ownerEmail, now = new Date() }) {
  const today = ymd(now);
  const due = (t) => {
    if (!t.dueDate) return "";
    if (t.dueDate === today) return "due today";
    if (t.dueDate === addDays(today, 1)) return "due tomorrow";
    return `${t.dueDate < today ? "was due" : "due"} ${long(`${t.dueDate}T12:00:00`)}`;
  };
  const name = /\b(and)\b|[,&/]/i.test(tasks[0].owner) ? "" : tasks[0].owner.trim().split(/\s+/)[0];
  const calls = [...new Set(tasks.map((t) => `"${t.title}"${t.start ? ` on ${long(t.start)}` : ""}`))];
  const one = tasks.length === 1;
  const hello = `Hi${name ? ` ${name}` : ""},`;
  const intro = `A quick reminder from our call${calls.length > 1 ? "s" : ""} ${calls.join(" and ")}. You have ${one ? "this" : "these"} to do:`;
  const soft = `If you've already done ${one ? "it" : "any of them"}, thank you, just let me know.`;
  const done = (t) =>
    `mailto:${encodeURIComponent(ownerEmail)}?subject=${encodeURIComponent(`Done: ${t.task}`.slice(0, 120))}&body=${encodeURIComponent(`Hi${from ? ` ${from}` : ""},\n\nI've done this: ${t.task}\n`)}`;
  return {
    subject: one ? `Reminder: ${tasks[0].task}`.slice(0, 120) : `Reminder: ${tasks.length} tasks from our call${calls.length > 1 ? "s" : ""}`,
    text: [hello, "", intro, ...tasks.map((t) => `• ${t.task}${due(t) ? ` (${due(t)})` : ""}  [I've done this]`), "", soft, "", from || ""].join("\n").trim(),
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5"><p>${esc(hello)}</p><p>${esc(intro)}</p>
<ul>${tasks.map((t) => `<li style="margin-bottom:10px"><b>${esc(t.task)}</b>${due(t) ? ` (${esc(due(t))})` : ""}<br><a href="${esc(done(t))}">I've done this</a></li>`).join("")}</ul>
<p>${esc(soft)}</p>${from ? `<p>${esc(from)}</p>` : ""}</div>`,
  };
}
