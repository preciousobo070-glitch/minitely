// Moments the app tells the user about (desktop notifications): the bot is waiting
// to be let in, it's in the call, the notes went out, or a call failed.
import { EventEmitter } from "node:events";

export const events = new EventEmitter();
