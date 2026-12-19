// Task reminders: which open tasks to remind you about, and when. No sending here, so it can be tested offline.
//
// One message a day at most, at the time you picked:
//   - the regular one (daily, weekdays or weekly) lists every open task that's yours
//   - a task with a deadline also comes up the day before, on the day, and for 3 days after
// A reminder that couldn't go out (PC off, asleep or offline) waits and goes out late, once.

export const DEFAULTS = { on: true, every: "weekdays", weekday: 1, time: "09:00", via: "both" };
const OVERDUE_DAYS = 3;
const STALE_DAYS = 14;
const LATE_AFTER_MS = 15 * 60e3;

const two = (n) => String(n).padStart(2, "0");
/** A local calendar day as YYYY-MM-DD (these compare correctly as text). */
export const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const toDate = (day) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
export const addDays = (day, n) => {
  const d = toDate(day);
  d.setDate(d.getDate() + n);
  return ymd(d);
};
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400e3);
const slotAt = (day, time) => {
  const d = toDate(day);
  d.setHours(Number(time.slice(0, 2)), Number(time.slice(3, 5)), 0, 0);
  return d;
};

export function isDay(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && ymd(toDate(s)) === s;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Tomorrow", "by Friday", "20 Dec" -> a day, counted from the day of the call. Vague ones -> null. */
export function parseDue(text, callStart) {
  const t = String(text || "").toLowerCase();
  const from = new Date(callStart || NaN);
  if (!t.trim() || Number.isNaN(from.getTime())) return null;
  const base = ymd(from);
  const iso = t.match(/\b\d{4}-\d{2}-\d{2}\b/);
  if (iso) return isDay(iso[0]) ? iso[0] : null;
  const month = `(${MONTHS.join("|")})[a-z]*`;
  const m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${month}\\b`)) || t.match(new RegExp(`\\b${month}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (m) {
    const [d, mon] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    const make = (y) => `${y}-${two(MONTHS.indexOf(mon) + 1)}-${two(Number(d))}`;
    let day = make(from.getFullYear());
    if (isDay(day) && daysBetween(day, base) > 60) day = make(from.getFullYear() + 1); // "5 Jan" said in December
    return isDay(day) ? day : null;
  }
  if (/day after tomorrow/.test(t)) return addDays(base, 2);
  if (/tomorrow/.test(t)) return addDays(base, 1);
  if (/\b(today|tonight|end of (the )?day|eod)\b/.test(t)) return base;
  const inDays = t.match(/\bin (\d{1,2}) days?\b/);
  if (inDays) return addDays(base, Number(inDays[1]));
  const wd = /\bend of (the |this )?week\b/.test(t) ? 5 : WEEKDAYS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
  if (wd >= 0) return addDays(base, (wd - from.getDay() + 7) % 7 || 7);
  return null;
}

/** A task is yours when your first name is one of the words in its owner. */
export function isMine(task, firstName) {
  const me = String(firstName || "").trim().toLowerCase();
  return Boolean(me) && String(task.owner || "").toLowerCase().split(/[^\p{L}\p{N}']+/u).includes(me);
}

/** What the bell on a task shows: on, off, or snoozed until a day. */
export function bellOf(task, rule, firstName, today = ymd(new Date())) {
  if (rule?.mute) return { state: "off" };
  if (rule?.until && rule.until > today) return { state: "snoozed", until: rule.until };
  return { state: rule?.on || isMine(task, firstName) ? "on" : "off" };
}

/** An old task nobody has ticked: ask whether it still matters. */
export function isStale(task, rule, today = ymd(new Date())) {
  if (task.done || !task.start || (task.dueDate && task.dueDate >= today)) return false;
  const since = rule?.kept && rule.kept > ymd(new Date(task.start)) ? rule.kept : ymd(new Date(task.start));
  return daysBetween(since, today) >= STALE_DAYS;
}

function scheduled(day, cfg) {
  const wd = toDate(day).getDay();
  return cfg.every === "daily" || (cfg.every === "weekly" ? wd === cfg.weekday : wd >= 1 && wd <= 5);
}

const nearDeadline = (task, day) => {
  if (!task.dueDate) return false;
  const left = daysBetween(day, task.dueDate);
  return left <= 1 && left >= -OVERDUE_DAYS;
};

/** Where to start counting from when reminders are first switched on: never send one for a time already gone. */
export function baseline(now, cfg) {
  const today = ymd(now);
  return now >= slotAt(today, cfg.time) ? today : addDays(today, -1);
}

/**
 * What to send right now, if anything.
 * last: the last day already dealt with. Returns null (nothing yet), { day } (that day had nothing
 * to say, mark it done) or { day, tasks, slot, late }.
 */
export function dueNow({ now, cfg, tasks, rules = {}, firstName, last }) {
  const today = ymd(now);
  const open = tasks.filter((t) => !t.done && bellOf(t, rules[t.key], firstName, today).state === "on");
  const on = (day) => (scheduled(day, cfg) ? open : open.filter((t) => nearDeadline(t, day)));
  const passed = now >= slotAt(today, cfg.time);
  const day = passed ? today : addDays(today, -1);
  if (last >= day) return null;
  // Started before today's time with an old one still waiting: today's will cover it.
  if (!passed && on(today).length) return null;
  const from = daysBetween(last, day) > 31 ? addDays(day, -31) : addDays(last, 1);
  const pick = new Set();
  let slotDay = null;
  for (let d = from; d <= day; d = addDays(d, 1)) {
    const list = on(d);
    if (!list.length) continue;
    slotDay = d;
    for (const t of list) pick.add(t);
  }
  if (!pick.size) return { day };
  const slot = slotAt(slotDay, cfg.time);
  return { day, tasks: open.filter((t) => pick.has(t)), slot, late: now - slot > LATE_AFTER_MS };
}

/** The next time a reminder will go out, for Settings. */
export function nextAt({ now, cfg, tasks, rules = {}, firstName, last }) {
  for (let d = last >= ymd(now) ? addDays(last, 1) : ymd(now), i = 0; i < 15; i++, d = addDays(d, 1)) {
    const open = tasks.filter((t) => !t.done && bellOf(t, rules[t.key], firstName, d).state === "on");
    if (scheduled(d, cfg) ? open.length : open.some((t) => nearDeadline(t, d))) return slotAt(d, cfg.time);
  }
  return null;
}

const clock = (d) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const niceDay = (day) => toDate(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** The words of a reminder: { title, body } for the notification and { subject, html } for the email. */
export function compose({ tasks = [], slot, late, guests }, { now = new Date(), rules = {}, name = "" } = {}) {
  const today = ymd(now);
  const left = (t) => (t.dueDate ? daysBetween(today, t.dueDate) : null);
  const groups = [
    ["Overdue", tasks.filter((t) => left(t) !== null && left(t) < 0)],
    ["Due today", tasks.filter((t) => left(t) === 0)],
    ["Due tomorrow", tasks.filter((t) => left(t) === 1)],
  ];
  const urgent = new Set(groups.flatMap(([, l]) => l));
  const rest = tasks.filter((t) => !urgent.has(t)).sort((a, b) => (a.dueDate || "9").localeCompare(b.dueDate || "9"));
  groups.push([urgent.size ? "Also open" : "Open", rest]);
  const count = `${tasks.length} open task${tasks.length === 1 ? "" : "s"}`;
  const old = tasks.filter((t) => isStale(t, rules[t.key], today));
  const slotDay = slot && ymd(slot) !== today ? slot.toLocaleDateString("en-US", { weekday: "long" }) + "'s" : "Your";
  const lateLine = late ? `${slotDay} ${clock(slot)} reminder. It's late because your PC was off, asleep or offline.` : "";
  const first = groups.filter(([, l]) => l.length).slice(0, 2).map(([g, l]) => `${g}: ${l[0].task}${l.length > 1 ? ` (+${l.length - 1} more)` : ""}`);
  // Emails about to go to other people: the user can still stop them.
  const going = guests?.list.length ? guests : null;
  const goingAt = going && clock(new Date(going.at));
  const goingText = going && `${going.list[0].task.owner.split(/\s+/)[0]}: ${going.list[0].task.task}${going.list.length > 1 ? ` (+${going.list.length - 1} more)` : ""}`;
  const goingHtml = going
    ? `<h3 style="margin-bottom:4px">Going out to other people at ${goingAt}</h3><ul>${going.list.map((g) => `<li style="margin-bottom:8px"><b>${esc(g.task.owner)}</b> (${esc(g.email)}): ${esc(g.task.task)} <i>(due ${esc(niceDay(g.task.dueDate))})</i></li>`).join("")}</ul>
<p><b>Already done?</b> Then tick it off in Minitely before ${goingAt}, and that reminder won't be sent. You can also click "Don't send" next to it.</p>`
    : "";
  const item = (t) =>
    `<li style="margin-bottom:8px">${esc(t.task)}${t.dueDate && !urgent.has(t) ? ` <i>(due ${esc(niceDay(t.dueDate))})</i>` : ""}${old.includes(t) ? ` <b>Still need to do this?</b>` : ""}<br><span style="color:#777;font-size:12px">From ${t.docUrl ? `<a href="${esc(t.docUrl)}">${esc(t.title)}</a>` : esc(t.title)}</span></li>`;
  if (!tasks.length && going)
    return {
      title: `Going out to other people at ${goingAt}`,
      body: `${goingText}. Already done? Tick it off and it won't be sent.`.slice(0, 240),
      subject: `Reminders going out to other people at ${goingAt}`,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5"><p>Hi${name ? ` ${esc(name)}` : ""},</p>${goingHtml}</div>`,
    };
  return {
    title: late ? `${slotDay} ${clock(slot)} reminder: ${count}` : `You have ${count}`,
    body: `${late ? "Late because your PC was off, asleep or offline. " : ""}${going ? `Going out at ${goingAt} to ${goingText}. Already done? Tick it off. ` : ""}${first.join(". ")}`.slice(0, 240),
    subject: `Reminder: ${count}${groups[1][1].length ? `, ${groups[1][1].length} due today` : ""}${groups[0][1].length ? `, ${groups[0][1].length} overdue` : ""}`,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5"><p>Hi${name ? ` ${esc(name)}` : ""},</p>
${lateLine ? `<p><i>${esc(lateLine)}</i></p>` : ""}<p>You have <b>${count}</b> from your calls.</p>
${groups.filter(([, l]) => l.length).map(([g, l]) => `<h3 style="margin-bottom:4px">${g}</h3><ul>${l.map(item).join("")}</ul>`).join("")}
${goingHtml}${old.length ? `<p>${old.length === 1 ? "One of these is" : "Some of these are"} over two weeks old. On Minitely's Tasks page you can tick it, remove it or keep it.</p>` : ""}
<p style="color:#888;font-size:12px">Tick tasks off in Minitely to stop their reminders. Change how often these come in Settings, under Reminders.</p></div>`,
  };
}
