# Minitely

**Meeting minutes, mini effort.** A free, open-source Windows app that joins your Google Meet calls and, when each call ends, emails everyone a Google Doc with a summary, the action points and the full transcript.

- Runs on your own PC. No Minitely server, no account to create, nothing to pay Minitely.
- Transcribes the call audio with [Whisper](https://github.com/ggml-org/whisper.cpp) on your PC, for free.
- Writes the summary with your own Claude: by itself with **Claude Pro or Max** (through Claude Code on your PC) or a **Claude API key**, or in a few clicks with a **free Claude account**. The notes wait for the summary before they're sent.

## Download

1. Go to [Releases](https://github.com/preciousobo070-glitch/minitely/releases/latest) and download **Minitely-Setup-x.y.z.exe**.
2. Run it. Windows may say **"Windows protected your PC"** because the installer isn't signed yet: click **More info**, then **Run anyway**.
3. Open Minitely, click **Sign in with Google**, and answer three quick questions. Google shows **"Google hasn't verified this app"** while the app is in review: click **Advanced**, then **Go to Minitely**.

Minitely updates itself when a new version comes out (overnight, or when you click **Restart now**, never during a call).

## How it works

1. You sign in with Google once. Minitely asks to see your calendar, create its own Docs in your Drive, and send email from your Gmail. It never reads your inbox or your other files.
2. When a Meet call on your calendar starts, the bot joins it. It posts a note in the chat saying notes are being taken, saves the live captions with speaker names, and records the audio.
3. It leaves about a minute after everyone else does.
4. Within a minute or two, you and your guests get the Doc by email.
5. Later, Whisper transcribes the audio and the same Doc is updated with a more accurate transcript. Only you get an email about that.

### Your controls

- **Bot joins** and **Share notes** switches for each upcoming call, plus a default for sharing.
- Put **#private** in a calendar event and only you get its notes.
- **Bot joins my calls** pauses the bot for everything.
- **Transcript accuracy:** Auto picks the Whisper size that suits your PC (Fast, Balanced or Accurate) and learns from real calls.

### Tasks, reminders and calls you miss

- **Reminders:** at most one a day about your own open tasks, as a desktop notification and an email. Choose the days and time, or turn them off, in Settings.
- **Remind them:** email someone from a call about a task they took on. It can also do this automatically, but only for calls where you switch that on, and you're warned first.
- **Is this done?** When a later call suggests an open task is finished, Minitely asks you. It never ticks a task by itself.
- **Attend for me:** can't make a call? The bot goes anyway, says so in the chat if you like, and writes a catch-up only you see: what was decided, what you were asked to do, and questions waiting for you. It can't speak in the call.

### How the bot gets into calls

- **Guest (default):** the bot asks to join under the name you choose, and you click **Admit** once per call.
- **Its own Google account (optional):** create a spare Gmail for the bot and sign it in from Settings. Turn on **Add the bot to my Meet invites** and Minitely adds it as a guest on calls you host (without emailing the other guests), so it walks straight in.

## Summaries: three ways to use Claude

Pick one when you set Minitely up, or later in **Settings > Summaries**.

- **Claude Pro or Max:** install [Claude Code](https://claude.com/claude-code) and sign in with your plan. Summaries then happen by themselves and use a little of your plan's limit.
- **Free Claude:** after a call, click once to copy the request and open Claude, paste it and press send, then copy Claude's answer. Minitely picks the answer up by itself; you check it and click **Send**.
- **Claude API key:** summaries happen by themselves, with Claude Haiku 5.5. Anthropic charges your key a small amount per call.

Until the summary is ready, nobody is sent the notes. To send the transcript on its own instead, turn off **Wait for the summary before sending**.

To get an API key:

1. Create an account at [console.anthropic.com](https://console.anthropic.com/) and add a little credit.
2. Go to **Settings > API keys**, create a key, and copy it.
3. In Minitely, open **Settings**, paste it into **Claude API key** and click **Save**. Minitely checks it works, then stores it encrypted on your PC.

## Build it yourself

Only needed if you want to change the code. To build the installer: `npm run dist` (output in `dist/`).


You need Windows 10 or 11, [Node.js](https://nodejs.org/) 22 or later, Microsoft Edge (already on Windows) and [ffmpeg](https://ffmpeg.org/) on your PATH (`winget install Gyan.FFmpeg`).

1. **Google OAuth client.** In the [Google Cloud console](https://console.cloud.google.com/), create a project, enable the **Google Calendar**, **Google Drive** and **Gmail** APIs, set up the OAuth consent screen, and create an OAuth client of type **Desktop app**. Download its JSON as `config/credentials.json`. That file is ignored by git: never commit it.
2. Install and run:
   ```
   npm install
   npm start
   ```
3. While developing, the app keeps its data in `.userdata/` in this folder (ignored by git). Your Google sign-in and Claude key are encrypted there with Windows' protection for your user account.

Whisper downloads itself the first time it's needed (the program is about 9 MB; the model is 60 to 574 MB depending on the accuracy setting). To get it in advance: `npm run install-whisper`.

### Project layout

- `app/`: the desktop app (Electron). `main.js` runs the window, tray icon, sign-in and settings; `ui/` holds the screens.
- `engine/`: the note-taker: calendar watcher (`watcher.js`), Meet bot (`bot.js`, `audio-capture.js`), Whisper (`whisper.js`, `transcribe.js`), Claude notes (`summarize.js`), Google Doc and email (`deliver.js`), bot account and invites (`bot-account.js`, `invite.js`).
- `test/`: `npm test` runs the offline checks. `node test/ui-preview.js` renders the screens with sample data. `node test/app-smoke.js` starts the real app and checks the first screen.

## Privacy

- Everything runs on your PC. Call audio is transcribed locally and stays on your PC.
- The transcript is sent to Claude with your own account to write the summary: through Claude Code, the API, or claude.ai if you paste it there yourself. If you connect none of them, nothing is sent anywhere except Google.
- Everyone in the call sees the bot and its note-taking message. Tell people you're using a note-taker, and follow the recording laws where you and they are.

## Status

Early and in testing (beta). Next: Google's app verification (removes the warning and the 100-user limit) and a signed installer.

Known limits: Windows only, Google Meet only, English only. The PC must be on and awake when calls start. Meet's layout changes can break the bot until it's updated.

## Licence

[MIT](LICENSE). Free to use, change and share.
