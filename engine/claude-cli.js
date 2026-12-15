// No-API-key option: if Claude Code is installed and signed in on this PC, the notes are
// written through it, using the user's Claude subscription instead of an API key.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

/** Find claude.exe: CLAUDE_CLI in .env, the newest copy the Claude desktop app installed, or `claude` on PATH. */
export function findClaudeCli() {
  if (process.env.CLAUDE_CLI && fs.existsSync(process.env.CLAUDE_CLI)) return process.env.CLAUDE_CLI;
  const found = [];
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const roots = [path.join(local, "Claude-Data"), path.join(os.homedir(), ".local", "bin")];
  const exeName = process.platform === "win32" ? /^claude\.exe$/i : /^claude$/;
  const walk = (dir, depth) => {
    if (depth < 0 || !fs.existsSync(dir)) return;
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!/-vm$/i.test(d.name)) walk(p, depth - 1); // skip the Linux copy used by the desktop app's sandbox
      } else if (exeName.test(d.name)) found.push(p);
    }
  };
  for (const r of roots) walk(r, 4);
  if (found.length) return found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  return "claude"; // hope it's on PATH
}

/** Is Claude Code installed here? (Signed in or not is only known when it's used.) */
export function claudeCliAvailable() {
  const cli = findClaudeCli();
  return cli !== "claude" && fs.existsSync(cli);
}

function run(cmd, args, input, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: os.tmpdir(), windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Claude Code timed out"));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Claude Code (${cmd}): ${e.message}`));
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve({ out, err });
    });
    child.stdin.end(input);
  });
}

/** Ask Claude Code for JSON matching `schema`. */
export async function askClaudeCli({ system, prompt, schema }) {
  const cli = findClaudeCli();
  const args = [
    "-p",
    "--output-format", "json",
    "--json-schema", JSON.stringify(schema),
    "--append-system-prompt", system,
    "--tools", "",
    "--strict-mcp-config",
    "--no-session-persistence",
  ];
  const { out, err } = await run(cli, args, prompt, 10 * 60e3);
  let j;
  try {
    j = JSON.parse(out);
  } catch {
    throw new Error(`Claude Code gave no answer: ${(err || out).slice(0, 300)}`);
  }
  if (j.is_error) {
    const msg = String(j.result || j.terminal_reason || "unknown error");
    if (/not logged in|login/i.test(msg)) throw new Error("Claude Code isn't signed in on this PC");
    throw new Error(`Claude Code error: ${msg}`);
  }
  if (j.structured_output && typeof j.structured_output === "object") return j.structured_output;
  const text = String(j.result || "");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Claude Code's answer had no JSON in it");
  return JSON.parse(m[0]);
}
