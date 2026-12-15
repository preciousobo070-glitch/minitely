// Command-line runner (for testing the engine without the app):
//   node --env-file=.env engine/index.js
import { config, requireOwnerEmail } from "./config.js";
import { getAuthClient } from "./google-auth.js";
import { startWatcher } from "./watcher.js";
import { startDashboard } from "./dashboard.js";

requireOwnerEmail();
const auth = getAuthClient();
const w = startWatcher({ auth });
startDashboard({ auth, status: w.status });
console.log(`Minitely engine running for ${config.ownerEmail}. Ctrl+C to stop.`);
