// npm run reprocess -- data/meetings/<file>.json
// Re-runs the summary + Google Doc + email for a call that was already recorded.
import { processSaved } from "./pipeline.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run reprocess -- data/meetings/<file>.json");
  process.exit(1);
}
await processSaved(file);
process.exit(0);
