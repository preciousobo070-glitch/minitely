// Turns the raw transcript into a summary + action points with Claude.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import { askClaudeCli } from "./claude-cli.js";
import { summaryRoute, looksLikeKey, chatRequest } from "./route.js";

export { looksLikeKey };

/** Check a key works before saving it (a free call: it only looks up the model). */
export async function testKey(key) {
  if (!looksLikeKey(key)) throw new Error("That doesn't look like a Claude API key (it starts with sk-ant-)");
  try {
    await new Anthropic({ apiKey: key.trim(), maxRetries: 1 }).models.retrieve(config.claudeModel);
  } catch (e) {
    if (e.status === 401) throw new Error("Claude didn't accept that key. Check you copied all of it.");
    if (e.status === 403) throw new Error("That key isn't allowed to use Claude Haiku 5.5. Check the key's workspace.");
    throw new Error(`Couldn't check the key: ${e.message}`);
  }
}

/** For notes that go out without a summary. Guests read this too, so it doesn't talk about settings. */
export const NO_KEY_NOTES = {
  summary: ["No summary was written for this call. The full transcript is below."],
  action_points: [],
  noKey: true,
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "action_points"],
  properties: {
    summary: {
      type: "array",
      description: "The summary as short paragraphs or bullet-style sentences, in order of importance.",
      items: { type: "string" },
    },
    action_points: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["task", "owner", "due", "due_date"],
        properties: {
          task: { type: "string", description: "What needs to be done, as a clear instruction." },
          owner: { type: "string", description: "Who agreed to do it, by name as spoken in the call. Empty string if nobody was named." },
          due: { type: "string", description: "Deadline if one was mentioned (e.g. 'Friday', '20 Dec'). Empty string otherwise." },
          due_date: { type: "string", description: "That deadline as a date, YYYY-MM-DD, worked out from the call date. Empty string if there's no deadline or it's too vague to be one day." },
        },
      },
    },
  },
};

const SYSTEM = `You write meeting notes from call transcripts. The transcript comes from live captions, so expect misheard words and broken sentences; read through them for meaning and never quote obvious caption errors.

Write the summary for someone who missed the call: what it was about, what was discussed, what was decided, and any open questions. Use 3-8 items, plain language, no filler. Use the speakers' names.

Action points are only concrete next steps someone committed to or was asked to do. Don't invent owners or deadlines that weren't said. If there are none, return an empty list.`;

export function transcriptAsText(entries) {
  return entries.map((e) => `[${fmtOffset(e.at)}] ${e.speaker}: ${e.text}`).join("\n");
}

export function fmtOffset(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`;
}

/** The text a free Claude user pastes into Claude for this call. */
export const requestFor = ({ code, title, start, entries }) => chatRequest({ code, title, start, rules: SYSTEM, transcript: transcriptAsText(entries) });

/** Ask Claude for JSON matching schema, through Claude Code or the user's API key, whichever they chose. */
export async function askClaude({ system, prompt, schema, effort = "medium" }) {
  const route = summaryRoute();
  if (route === "code") return askClaudeCli({ system, prompt, schema });
  if (route === "chat") throw new Error("This needs Claude Pro or Max, because Minitely has to ask Claude by itself. On Free Claude, you can ask Claude about your notes yourself.");
  if (route === "none") throw new Error("Connect Claude in Settings first.");
  if (!looksLikeKey(config.anthropicKey)) throw new Error("Add your Claude API key in Settings.");
  const client = new Anthropic({ apiKey: config.anthropicKey });
  const stream = client.messages.stream({
    model: config.claudeModel,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: { effort, format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content: prompt }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to answer that");
  if (msg.stop_reason === "max_tokens") throw new Error("The answer was cut off");
  return JSON.parse(msg.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
}

/** Writes the notes. Throws if Claude can't be reached, so the notes can wait instead of going out without a summary. */
export async function summarize({ title, entries, start }) {
  if (!entries.length) {
    return { summary: ["No speech was captured during this call."], action_points: [] };
  }
  const when = start ? `Call date: ${new Date(start).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}\n` : "";
  const prompt = `Call title: ${title}\n${when}\n<transcript>\n${transcriptAsText(entries)}\n</transcript>`;
  const route = summaryRoute();
  if (route === "none") return NO_KEY_NOTES; // Claude isn't connected: the Doc still goes out with the full transcript.
  if (route === "code") return askClaudeCli({ system: SYSTEM, prompt, schema: SCHEMA });
  if (route === "chat") throw new Error("Free Claude summaries are added by you");
  if (!looksLikeKey(config.anthropicKey)) throw new Error("Your Claude API key is missing");
  const client = new Anthropic({ apiKey: config.anthropicKey });
  const stream = client.messages.stream({
    model: config.claudeModel,
    max_tokens: 64000,
    thinking: { type: "adaptive" },
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: SCHEMA },
    },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: prompt,
      },
    ],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to summarize this call");
  if (msg.stop_reason === "max_tokens") throw new Error("Summary was cut off (max_tokens)");
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}
