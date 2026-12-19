// Creates the Google Doc (Summary / Action Points / Full Transcript), shares it,
// and emails the link (plus a PDF copy) from your Gmail.
import { google } from "googleapis";
import { Readable } from "node:stream";
import { config } from "./config.js";
import { fmtOffset } from "./summarize.js";
import { shouldShare } from "./settings.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function fmtDate(iso) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: config.timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Merge consecutive lines from the same speaker so the transcript reads cleanly. */
export function mergeTurns(entries) {
  const out = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.speaker === e.speaker && e.at - last.lastAt < 60000) {
      last.text += " " + e.text;
      last.lastAt = e.at;
    } else out.push({ ...e, lastAt: e.at });
  }
  return out;
}

export function buildDocHtml({ meeting, notes, entries, transcriptNote = "" }) {
  const speakers = [...new Set(entries.map((e) => e.speaker))];
  const actions = notes.action_points.length
    ? `<ul>${notes.action_points
        .map(
          (a) =>
            `<li>${a.owner ? `<b>${esc(a.owner)}</b>: ` : ""}${esc(a.task)}${a.due ? ` <i>(due ${esc(a.due)})</i>` : ""}</li>`
        )
        .join("")}</ul>`
    : "<p>No action points were agreed in this call.</p>";
  const transcript = mergeTurns(entries)
    .map((t) => `<p><b>${esc(t.speaker)}</b> <span style="color:#888">[${fmtOffset(t.at)}]</span><br>${esc(t.text)}</p>`)
    .join("");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(meeting.title)}</title></head><body>
<h1>${esc(meeting.title)}</h1>
<p><b>Date:</b> ${esc(fmtDate(meeting.start || new Date().toISOString()))}<br>
<b>Speakers:</b> ${esc(speakers.join(", ") || "none captured")}<br>
<b>Invited:</b> ${esc((meeting.attendees || []).join(", ") || "-")}</p>
<h2>Summary</h2>
<ul>${notes.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
<h2>Action Points</h2>
${actions}
<h2>Full Transcript</h2>
${transcriptNote ? `<p><i>${esc(transcriptNote)}</i></p>` : ""}${transcript || "<p>No speech was captured.</p>"}
</body></html>`;
}

async function createDoc(drive, name, html) {
  const res = await drive.files.create({
    requestBody: { name, mimeType: "application/vnd.google-apps.document" },
    media: { mimeType: "text/html", body: Readable.from([html]) },
    fields: "id, webViewLink",
  });
  return res.data;
}

async function shareDoc(drive, fileId, emails) {
  const failed = [];
  for (const email of emails) {
    try {
      await drive.permissions.create({
        fileId,
        sendNotificationEmail: false, // our own email goes out instead
        requestBody: { type: "user", role: "reader", emailAddress: email },
      });
    } catch {
      // Non-Google addresses can only be shared with a notification email.
      try {
        await drive.permissions.create({
          fileId,
          sendNotificationEmail: true,
          requestBody: { type: "user", role: "reader", emailAddress: email },
        });
      } catch (e) {
        failed.push(email);
        console.warn(`[deliver] could not share doc with ${email}: ${e.message}`);
      }
    }
  }
  return failed;
}

async function exportPdf(drive, fileId) {
  const res = await drive.files.export({ fileId, mimeType: "application/pdf" }, { responseType: "arraybuffer" });
  return Buffer.from(res.data);
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

function buildEmail({ to, subject, html, pdf, pdfName }) {
  const boundary = "nt_" + Math.random().toString(36).slice(2);
  const lines = [
    `To: ${to.join(", ")}`,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(html).replace(/.{76}/g, "$&\r\n"),
  ];
  if (pdf) {
    lines.push(
      `--${boundary}`,
      `Content-Type: application/pdf; name="${pdfName}"`,
      `Content-Disposition: attachment; filename="${pdfName}"`,
      "Content-Transfer-Encoding: base64",
      "",
      pdf.toString("base64").replace(/.{76}/g, "$&\r\n")
    );
  }
  lines.push(`--${boundary}--`, "");
  return Buffer.from(lines.join("\r\n")).toString("base64url");
}

function emailBody({ meeting, notes, docUrl }) {
  const top = notes.action_points.slice(0, 10);
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
<p>Hi,</p>
<p>Here are the notes from <b>${esc(meeting.title)}</b> (${esc(fmtDate(meeting.start || new Date().toISOString()))}).</p>
<p><a href="${docUrl}" style="font-size:16px"><b>Open the notes in Google Docs</b></a> (summary, action points and full transcript). A PDF copy is attached.</p>
<h3 style="margin-bottom:4px">Summary</h3>
<ul>${notes.summary.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
<h3 style="margin-bottom:4px">Action points</h3>
${
  top.length
    ? `<ul>${top
        .map((a) => `<li>${a.owner ? `<b>${esc(a.owner)}</b>: ` : ""}${esc(a.task)}${a.due ? ` <i>(due ${esc(a.due)})</i>` : ""}</li>`)
        .join("")}</ul>`
    : "<p>None agreed.</p>"
}
<p style="color:#888;font-size:12px">Transcript made from live captions, so some words may be misheard.</p>
</div>`;
}

/** After the call: share the existing Doc with more people and email them the notes. */
export async function sendNotesTo({ auth, meeting, notes, docId, docUrl, emails }) {
  const drive = google.drive({ version: "v3", auth });
  const gmail = google.gmail({ version: "v1", auth });
  const failed = await shareDoc(drive, docId, emails);
  const ok = emails.filter((e) => !failed.includes(e));
  if (!ok.length) throw new Error(`Couldn't share the Doc with ${emails.join(", ")}. Check the address.`);
  let pdf = null;
  try {
    pdf = await exportPdf(drive, docId);
  } catch (e) {
    console.warn("[deliver] PDF export failed, sending link only:", e.message);
  }
  const dateTag = new Date(meeting.start || Date.now()).toISOString().slice(0, 10);
  const raw = buildEmail({
    to: ok,
    subject: `Notes: ${meeting.title}`,
    html: emailBody({ meeting, notes, docUrl }),
    pdf,
    pdfName: `${meeting.title} - Notes (${dateTag})`.replace(/[\\/:*?"<>|]/g, "-") + ".pdf",
  });
  await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
  console.log(`[deliver] sent notes for "${meeting.title}" to: ${ok.join(", ")}`);
  return { sent: ok, failed };
}

/** Full delivery. Returns { docUrl, recipients }. */
/** doc + onDoc: if a first try made the Doc but couldn't email it, the next try uses the same Doc. */
export async function deliver({ auth, meeting, notes, entries, doc, onDoc }) {
  const drive = google.drive({ version: "v3", auth });
  const gmail = google.gmail({ version: "v1", auth });

  const dateTag = new Date(meeting.start || Date.now()).toISOString().slice(0, 10);
  const docName = `${meeting.title} - Notes (${dateTag})`;
  if (doc) await updateDoc({ auth, docId: doc.id, meeting, notes, entries });
  else {
    doc = await createDoc(drive, docName, buildDocHtml({ meeting, notes, entries }));
    onDoc?.(doc);
  }
  console.log(`[deliver] doc ready: ${doc.webViewLink}`);

  const owner = config.ownerEmail.toLowerCase();
  const share = shouldShare(meeting);
  const others = share
    ? (meeting.attendees || []).filter((e) => e !== owner && e !== config.botEmail)
    : [];
  if (others.length) await shareDoc(drive, doc.id, others);
  if (!share) console.log("[deliver] sharing is off for this call: notes go to you only");
  if (config.linkSharing && share) {
    // "Anyone with the link can view", so guests whose company blocks outside shares can still open it.
    try {
      await drive.permissions.create({ fileId: doc.id, requestBody: { type: "anyone", role: "reader" } });
    } catch (e) {
      console.warn("[deliver] could not turn on link sharing:", e.message);
    }
  }

  let pdf = null;
  try {
    pdf = await exportPdf(drive, doc.id);
  } catch (e) {
    console.warn("[deliver] PDF export failed, sending link only:", e.message);
  }

  const recipients = [owner, ...others];
  const raw = buildEmail({
    to: recipients,
    subject: `Notes: ${meeting.title}`,
    html: emailBody({ meeting, notes, docUrl: doc.webViewLink }),
    pdf,
    pdfName: `${docName.replace(/[\\/:*?"<>|]/g, "-")}.pdf`,
  });
  await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
  console.log(`[deliver] emailed to: ${recipients.join(", ")}`);
  return { docUrl: doc.webViewLink, docId: doc.id, recipients };
}

/** Replace the Doc's contents (same link) with improved notes + transcript. */
export async function updateDoc({ auth, docId, meeting, notes, entries, transcriptNote }) {
  const drive = google.drive({ version: "v3", auth });
  await drive.files.update({
    fileId: docId,
    media: { mimeType: "text/html", body: Readable.from([buildDocHtml({ meeting, notes, entries, transcriptNote })]) },
  });
}

/** One person's own tasks, from the user's Gmail, so replies come back to the user. */
export async function emailPerson({ auth, to, subject, html }) {
  const gmail = google.gmail({ version: "v1", auth });
  const raw = buildEmail({ to: [to], subject: subject.replace(/[\r\n]+/g, " "), html });
  await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
}

/** Short email to the owner only, saying the improved version is in the same Doc. */
export async function notifyOwner({ auth, subject, html }) {
  const gmail = google.gmail({ version: "v1", auth });
  const raw = buildEmail({ to: [config.ownerEmail], subject, html });
  await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
}
