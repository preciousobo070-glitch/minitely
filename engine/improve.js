// npm run improve -- data/meetings/<file>.json
// Re-runs the Whisper transcript + improved notes for a recorded call and updates its Doc.
import { improveWithWhisper } from "./pipeline.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run improve -- data/meetings/<file>.json");
  process.exit(1);
}
await improveWithWhisper(file);
process.exit(0);
