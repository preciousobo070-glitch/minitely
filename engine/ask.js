// "Ask your meetings": answers a question from the user's saved notes with Claude.
// Every call's summary and action points go in; full transcripts only for the calls
// that best match the question, so the prompt stays a sensible size.
import { listNotes, readNote } from "./notes.js";
import { askClaude, fmtOffset } from "./summarize.js";

const TRANSCRIPT_BUDGET = 120000; // characters of transcript, across the best-matching calls
const MAX_TRANSCRIPTS = 6;
const STOP = new Set("the and for are was were what who when where which why how did does do about with that this from have has had our you your they them their then than into over just any all can could would should will there here been being also not but out get got make made said says call calls meeting meetings last week".split(" "));

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer", "sources"],
  properties: {
    answer: { type: "string", description: "The answer in plain language, 1-6 short sentences. Say plainly if the notes don't contain it." },
    sources: {
      type: "array",
      description: "The calls the answer comes from, most relevant first. Empty if none.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "quote"],
        properties: {
          id: { type: "string", description: "The call's id attribute, exactly as given." },
          quote: { type: "string", description: "A short phrase from that call's notes or transcript that supports the answer. Empty string if none." },
        },
      },
    },
  },
};

const SYSTEM = `You answer questions about the user's past meetings using only the meeting notes provided. Each <call> has an id, title and date, a summary, action points, and sometimes the transcript (from live captions, so expect misheard words).

Answer directly and briefly, like a helpful colleague who was in every call. Use people's names. Mention which call and when if it helps. If the notes don't answer the question, say so plainly and don't guess. Today is ${new Date().toDateString()}.`;

function words(q) {
  return (q.toLowerCase().match(/[a-z0-9']{3,}/g) || []).filter((w) => !STOP.has(w));
}

function asText(n) {
  const actions = n.actions.map((a) => `- ${a.task}${a.owner ? ` (owner: ${a.owner})` : ""}${a.due ? ` (due: ${a.due})` : ""}`).join("\n");
  return { head: `Summary:\n${n.summary.map((s) => "- " + s).join("\n") || "(none)"}\nAction points:\n${actions || "(none)"}`, transcript: n.transcript.map((t) => `[${fmtOffset(t.at)}] ${t.speaker}: ${t.text}`).join("\n") };
}

/** Pick the calls most likely to hold the answer, by word overlap plus a little recency. */
export function rank(notes, question) {
  const ws = words(question);
  return notes
    .map((n, i) => {
      const hay = `${n.title} ${n.summary.join(" ")} ${n.actions.map((a) => `${a.task} ${a.owner}`).join(" ")} ${n.transcript.map((t) => `${t.speaker} ${t.text}`).join(" ")}`.toLowerCase();
      let score = 0;
      for (const w of ws) score += Math.min(5, hay.split(w).length - 1) + (n.title.toLowerCase().includes(w) ? 3 : 0);
      return { n, score: score + Math.max(0, 1 - i / 20) }; // notes arrive newest first
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.n);
}

export async function askMeetings(question) {
  const q = String(question || "").trim().slice(0, 500);
  if (!q) throw new Error("Type a question first.");
  const notes = listNotes(null, 200)
    .filter((n) => n.status !== "recording")
    .map((n) => {
      try {
        return readNote(n.id);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (!notes.length) throw new Error("You don't have any notes yet. Ask again after your first call.");

  const ranked = rank(notes, q);
  const withTranscript = new Set();
  let budget = TRANSCRIPT_BUDGET;
  for (const n of ranked.slice(0, MAX_TRANSCRIPTS)) {
    const len = asText(n).transcript.length;
    if (len && len <= budget) {
      withTranscript.add(n.id);
      budget -= len;
    }
  }
  const blocks = ranked.slice(0, 60).map((n) => {
    const t = asText(n);
    const date = n.start ? new Date(n.start).toDateString() : "unknown date";
    return `<call id="${n.id}" title="${n.title.replace(/"/g, "'")}" date="${date}">\n${t.head}${withTranscript.has(n.id) ? `\nTranscript:\n${t.transcript}` : ""}\n</call>`;
  });
  const out = await askClaude({ system: SYSTEM, prompt: `${blocks.join("\n\n")}\n\nQuestion: ${q}`, schema: SCHEMA, effort: "low" });

  const byId = new Map(notes.map((n) => [n.id, n]));
  const sources = (out.sources || [])
    .filter((s) => byId.has(s.id))
    .slice(0, 4)
    .map((s) => ({ id: s.id, title: byId.get(s.id).title, start: byId.get(s.id).start, quote: String(s.quote || "").slice(0, 300) }));
  return { question: q, answer: String(out.answer || ""), sources };
}
