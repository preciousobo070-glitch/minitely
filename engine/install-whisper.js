// npm run install-whisper  ->  downloads whisper.cpp and the model that suits this PC.
// The app does the same thing by itself the first time a call needs transcribing.
import { ensureWhisper, currentModel, MODELS } from "./whisper.js";

const model = process.argv[2] || currentModel();
if (!MODELS[model]) throw new Error(`Unknown model "${model}". Use: ${Object.keys(MODELS).join(", ")}`);
console.log(`Getting Whisper (${MODELS[model].label}, about ${MODELS[model].mb} MB)...`);
const { exe, model: file } = await ensureWhisper(model);
console.log(`Whisper ready:\n  ${exe}\n  ${file}`);
