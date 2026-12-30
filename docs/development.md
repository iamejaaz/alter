# Developing Alter

Read this before changing Alter, whether you are a person or an agent. It covers how the app is built, how a chat turn flows, where state lives, how to run and ship a change, and the rules that keep the app from breaking in ways that were already hit once.

## What Alter is

A macOS desktop chat app built with Tauri 2: a Rust backend (`src-tauri/`) and a React + Tailwind front end (`src/`). It talks to three kinds of model backends, runs agents with tools on this Mac, and ships a browser extension (`extension/`) that talks to the app over a local bridge. It is used daily from `/Applications/Alter.app`, which uses signed updates from GitHub Releases for downloaded builds and rebuilds from `master` for local source installs.

## Repo map

| Path | What it does |
| --- | --- |
| `src/App.tsx` | The main screen and most front end logic: chat list, the send loop for every backend, the tool loop for API models, permission cards, sidebar wiring. Large on purpose; search it before adding a new file. |
| `src/lib/api.ts` | Calls into Rust: `streamChat` for API models, `claudeCodeChat` for Claude Code, Codex, `testConnection`. |
| `src/lib/store.ts` | Types (`Settings`, `Connection`, `Conversation`), `PROVIDER_PRESETS`, and storage helpers (`storage.loadSettings` and friends). |
| `src/lib/tools.ts` | Tool definitions and execution for API models (`run_command`, `edit_file`, `browser_*`, `use_skill` ...), and the `RISKY` command list that decides what Auto mode still asks about. |
| `src/components/` | Panels: `SettingsPanel`, `Sidebar`, `Markdown` (all message rendering), `RoutinesPage`, `SkillsPage`, `BrowserPane`, and small shared pieces (`SelectField`, `SettingsRow`, `Switch`). |
| `src-tauri/src/lib.rs` | Tauri commands (everything `invoke(...)` calls), the Claude Code and Codex process handling, chat file storage, tray, global shortcut, `setup` and the exit handler. Every new command must be added to `generate_handler!`. |
| `src-tauri/src/bridge.rs` | The HTTP bridge on `127.0.0.1:8765` used by the extension and the browser tools of agents, `self_update`. Routes are listed in [bridge-and-extension.md](bridge-and-extension.md). |
| `src-tauri/src/panel_chat.rs` | Passes requests of the browser panel to the web page and its answers back, and keeps the list of panel chats. |
| `src-tauri/src/extension.rs` | Copies the extension out of the app and keeps the copy current, finds the browsers, and connects an extension with a code. |
| `src-tauri/src/local_cli.rs` | Finds and signs in the `claude` and `codex` CLIs. |
| `src-tauri/src/notices.rs` | Desktop notifications with their chat and sound, and what happens on a click. |
| `src-tauri/src/cli_updates.rs` | Reads the installed and newest version of the `claude` and `codex` CLIs and updates them with the tool that installed them. |
| `src-tauri/src/app_signin.rs` | Signs in to the apps in Settings, Connectors through the `claude` and `codex` CLIs. The page side is `src/lib/apps.ts`. |
| `src-tauri/src/agent_browser.rs` | The browser agents drive: Playwright's Chromium on a debugging pipe, its own profile, closed after 2 idle minutes and on quit. |
| `src-tauri/src/browser_link.rs` | Shares the agent browser's one pipe between Alter, the Browser pane and the Playwright connectors, over a local WebSocket that needs a key. |
| `src-tauri/src/browser.rs`, `browser_pane.rs` | Browser tools for API models and the in app Browser pane, both attached to the agent browser. |
| `src-tauri/src/peers.rs` | Registers Alter as a peer of Claude Code sessions so they can message each other. |
| `src-tauri/src/repos.rs` | Finds the Git repositories in a folder, within limits on depth, folders and time, and remembers them for 30 seconds. |
| `src-tauri/src/worktree_cleanup.rs` | Lists the worktrees Alter made and removes one after checking that no work would be lost. |
| `src-tauri/src/updater.rs` | Auto update of the installed app (see Shipping). |
| `src-tauri/src/children.rs` | Tracks every long lived process Alter starts so they die with it. |
| `src-tauri/src/main.rs` | Entry point. Handles the `--alter-run-disclaimed` relaunch so macOS privacy prompts name the tool that asked, not Alter. |
| `src-tauri/build.rs` | Stamps the git commit into the binary (`ALTER_BUILD_COMMIT`). |
| `extension/` | MV3 extension. `panel.js` is the chat beside the page, `buttons.js` the buttons of plugins, `tabs*.js` and `acting.js` the browser tools, `bridge.js` the signed calls to the app and `base.js` the parts they share. |
| `skills/` | Skills shipped with the app. `install_bundled_skills` in `lib.rs` copies them into `~/.claude/skills` on start; a new skill file must be added to its list. |
| `scripts/pack-extension.mjs` | Makes a zip of the extension from the same files the app ships. With `--store` it makes the one for the Chrome Web Store, without `run_script`. The listing text is in `extension/STORE.md`. |
| `docs/` | User and agent docs. Update the page that covers your change in the same commit. |
| `scripts/` | Build cache guard (`trim-build-cache.sh`, runs before `npm run dev`) and the optional background service. |

## How a chat turn flows

Every connection is one of three backends. `isClaudeCodeUrl` and `isCodexUrl` in `store.ts` tell them apart.

1. **API models** (any OpenAI compatible URL: baseten, OpenRouter, Anthropic's endpoint). `App.tsx` runs the agent loop itself: it calls `streamChat`, Rust `stream_chat` streams the HTTP response back over a Tauri channel, tool calls run through `tools.ts`, results go back into the next request. Long runs have no step limit; old tool output is trimmed past 60% of the context, and there are retry, "continue" and no-progress checkpoints.
2. **Claude Code.** Rust starts `claude -p --input-format stream-json --output-format stream-json` per chat and keeps it warm between messages (`ClaudeState` in `lib.rs`). It is restarted only when the model, folder, effort, permission mode, MCP config or API key changes. Two connections can point at it: **Claude Code** (your subscription sign in) and **Claude Code (API)** (has an `apiKey`, passed as `ANTHROPIC_API_KEY`). Background jobs (routines) must pick the one without a key. An idle process can start a turn by itself, for example when a job it scheduled is due. `watch_claude` waits for its output without holding the slot lock and emits `alter://claude-woke`. The window asks `claude_woken` which chats have output nobody has read and starts a normal run there with `claude_wake`. It asks again after a reload and after every turn. If your message starts first, its run reads that output instead. A process with unread output counts as busy for updates and is never closed as idle.
3. **Codex.** Rust runs one `codex app-server` per chat, speaks its JSON protocol and keeps it warm between messages in the same slots as Claude Code. It is restarted when the model, folder, effort, permission mode, instructions, MCP config, sign in file, Codex `config.toml`, `AGENTS.md` or Codex itself changes, or when the thread was continued outside Alter. It is closed after a stopped or failed turn, and when a turn ends with a command or worker still running or a goal still active, because Codex starts the next turn of an active goal by itself. An idle process whose thread gets a new turn is closed within 15 seconds.

For a direct follow-up, Codex confirms the active turn through `turn/steer`. Claude confirms delivery by replaying the user message UUID. If a top-level shell command or agent has run for three seconds and Claude still hasn't read the follow-up, Alter asks Claude to move just that tool into the background. A negative registration reply allows up to five retries one second apart. Alter never resends the message during those retries. Pending approvals, completed tools and child commands are excluded.

Reject the entire response before dispatch if any tool is missing from the advertised list or the mode disables tools. Media previews resolve paths inside the attached folder or Alter media directory. Scheduled state includes only enabled jobs and the provider fields they use.

HTTP streams must end with `[DONE]`, a finish reason, or a complete chat message. A broken stream, provider error, or incomplete tool call fails the step before any tools run. HTTP comments and keepalives do not reset the three-minute wait for data. An unsupported reasoning effort is omitted for the rest of that turn. Claude Code tracks background tasks and approval requests by ID. Codex matches turn completions and interrupts to the active turn. Claude Code and Codex must report the turn result unless the user stopped it. Keep streamed text on errors and flush pending text when the command returns, since hidden windows can suspend animation frames indefinitely.

The text of a running reply lives in `src/lib/liveText.ts`, and only `LiveAnswer`, in the chat and in a side answer, redraws for each piece of it. `conversations` gets the text when an answer starts, then at most every half second, before any other change to that chat, and when the window closes. Write streamed text with `writeAnswer`, change a chat with `updateConversation`, and never put work that runs for every piece in `App`. `lexBlocks` in `src/lib/markdownBlocks.ts` splits only the last three blocks again when a reply grows, and `scripts/markdown-blocks.test.mjs` checks it against a full split.

The agent browser starts when the browser connector or a browser tool first connects (`agent_browser::started`), never at the start of a turn. A turn only checks that a browser is installed.

## Where state lives

| What | Where |
| --- | --- |
| Chats | One file per chat in `~/Library/Application Support/com.ejaaz.alter/chats/<id>.json`, plus `_order.json`. Read and written by `chat_store.rs`, only the chats that changed. While a turn runs, `<id>.tail.json` holds just the messages and fields that changed since the last full save. |
| Settings, connections, projects, routines, skills, memories | WebKit local storage, keys starting with `alter.` (`alter.settings`, ...). |
| Working folder | Each chat's own `folder`. It is the cwd for its tools, Claude Code and Codex, and the folder button in the message box shows it. `alter.folder` is only the default for the next new chat, and follows the last chat opened. |
| Size and place of the window | `window.json` in the app data folder. Without it the window fills the screen. |
| Browser extension that Set up copies | `browser-extension/Alter` in the app data folder. Written again when the app ships newer files. |
| Bridge token, update log, installed version, tracked processes | `bridge.token`, `update.log`, `installed-commit`, `children.txt` in the same app data folder. `instance.lock` and `sweep.lock` sit there too. |
| Files attached by path | `attached-files/<id>/` in the app data folder, one copy each. `delete_attachments` keeps a copy that was changed or has new files next to it. |
| Undo points | `undo/<chat>/<point>/` in the app data folder: `point.json` with the files before and after a turn, and `objects/` with their contents. `checkpoint.rs` runs Git in the user's folder with its own index and object folder, so nothing is written to the user's `.git`. A turn in a folder with several repositories has one point for each, joined by `turn`. |
| Worktrees | `worktrees/alter/` in the app data folder. `alter.json` in the Git folder of each worktree keeps its branch and where it started. |
| Agent browser profile and media | `browser-profile/` and `media/` in the app data folder. |

The app data folder is shared by the dev build and the installed app. **WebKit local storage is not**: the dev build stores it under `~/Library/WebKit/alter`, the installed app under `~/Library/WebKit/com.ejaaz.alter`. Settings changed in one do not show in the other. Never change the bundle identifier `com.ejaaz.alter`; it would orphan every user's data.

## Run it

```sh
npm install
npm run dev
```

- Vite serves the front end with hot reload. A change under `src-tauri/src` rebuilds Rust and **restarts the app, which kills any running chat turn**. Do Rust changes when no long run is going.
- Run only one Alter at a time. Dev and the installed app share port 8765, the peer socket and the data folder. Quit `/Applications/Alter.app` before `npm run dev`.
- Stop dev with Ctrl+C. Alter cleans up its child processes on Ctrl+C, quit, `kill` and hangup. On macOS and Linux a second `alter --alter-reap <pid>` process waits for Alter to go away, so after a crash or `kill -9` it stops what was left within about a second. It does nothing when another Alter already holds `instance.lock`, because that one sweeps at its own start. It only tests that lock and sweeps under `sweep.lock`, so a new launch is never kept waiting or turned away by the sweep. The next start still kills leftovers as a fallback. On Windows the job object does this.
- `predev` trims `src-tauri/target` when it passes 15 GB. Debug info is `line-tables-only` to keep it small.

### After local builds

At the end of development or release work, clean each Alter checkout you built, including temporary worktrees, even below 15 GB. Finish tests and packaging first. Keep any installers you need outside the build directory.

1. From each checkout root, verify that Cargo’s target directory is that checkout’s own `src-tauri/target`. Skip shared or redirected targets.
2. Immediately before each cleanup, check for running Cargo, rustc and Tauri builds or dev sessions and processes using the target directory. If anything is active or you cannot verify it is idle, wait and check again. Leave the installed app and running processes alone.
3. Run `cargo clean --manifest-path src-tauri/Cargo.toml` and verify the result. The next local build will take longer.

## Check before you commit

```sh
npx tsc --noEmit -p .              # front end types
node --test scripts/*.test.mjs extension/tests/*.test.mjs # streams, peers, routines and the extension
(cd src-tauri && cargo check)      # Rust
npx vite build                     # when you touched Tailwind classes or imports
node scripts/start-size.mjs        # after the build: fails when the code loaded at start grows past its limit
```

`node scripts/three-tasks.mjs` starts a six step task through the Rust chat commands, sends three follow-ups while it runs, and prints for Claude Code and Codex how many were read inside the running turn, how many new turns and processes started, the seconds from send to read, whether the first task finished, where the time of the next message went, and whether the session and the note about waiting messages survive a compaction. It uses stand-ins for both CLIs, needs no account, and also runs as part of `cargo test`. With `--real` it uses your installed CLIs and your own sign in, so it spends usage. Add `claude` or `codex` to run one, `--keep` to keep the event log, and set `ALTER_CHECK_MODEL` to pick a model.

The stream checks run the TypeScript provider code against simulated Tauri channels with animation frames paused. They need no API keys or local CLI sessions.

Then check the change itself in the running app when it is something a user sees or a regression someone reported. Say plainly what you did not check.

### Phone app

`android/` holds the phone app in plain Kotlin. `src-tauri/src/remote.rs` and `src-tauri/src/remote/` hold the Mac side. It needs JDK 17 or newer and the Android SDK.

```sh
cd android
./gradlew assembleDebug     # own app id, no fingerprint, for the emulator
./gradlew assembleRelease   # signed when a key folder exists, otherwise unsigned
```

The release build reads `keystore.properties` from the folder in `ALTER_ANDROID_KEYS`, or from `~/.alter-android-release`. Never commit the key or put it in CI. When `android/` changes, `.github/workflows/android.yml` builds the app unsigned and fails above 7 MB. Every library is checked against `gradle/verification-metadata.xml`. After a version change, run `./gradlew --write-verification-metadata sha256 assembleRelease` and add the Linux hash of `aapt2`.

To try both sides, build Alter with `--features remote-test`, an own identifier in `TAURI_CONFIG` and an own home folder. That feature replaces Touch ID by a stand in and does not compile in a release build. `node scripts/ui-harness/remote.cjs` checks the Remote control page.

### UI harness

To see and click through a UI change without building the app, run the real front end in a browser with the Rust backend replaced by a stand-in (`scripts/ui-harness/mock.js`):

```sh
npm run ui-harness         # example chats and settings from scripts/ui-harness/sample
npm run ui-harness:mine    # your own chats and settings, API keys replaced and other saved secrets removed (exported to scripts/ui-harness/data, git ignored)
```

Run `node scripts/ui-harness/credentials.cjs` for simulated system key migration, failed writes, account switches, routine snapshots, duplicate connections and replacement. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib credentials::tests` for mock credential origin checks. The `apiKey` field holds an opaque `alter-keyring:` reference for protected keys. Resolve it only in Rust at the point of use. Header and environment values of a connector share one entry, and `fill_connectors` puts them in just before the agent starts. Unit tests use the stand in store in `credentials::stand_in`, never the real one. `node scripts/ui-harness/system-keys.cjs` checks moving, hiding, replacing and removing them in WebKit. Set `ALTER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/provider-switch.cjs` to compare the switch preview with the prompt sent to a simulated provider and check profile limits, attachments and cancellation.

Run `node scripts/ui-harness/app-list.cjs` in WebKit and Chromium to check the app list in Settings, Connectors with a simulated sign in: cancel, refusal, reopening Settings during a wait, several agents, disconnect, rename, a check after an error, names Codex already uses, keyboard use and a narrow window. Set `ALTER_APPS_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/reconnect.cjs` to test a reload with a pending follow-up and no pagehide event. The harness uses a Node subprocess and simulates provider and Tauri events.

Run `node scripts/ui-harness/idle-turn.cjs` with Playwright WebKit to check a turn that Claude starts by itself: an approval, a follow-up, a reload, a closed chat and a message sent at the same moment.

Run `node scripts/ui-harness/undo.cjs` with Playwright WebKit to check undo of a turn, putting files back while editing a message, continuing the agent session from before that message, and folders without undo.

Run `node scripts/ui-harness/repositories.cjs` with Playwright WebKit to check a turn in several repositories, project commands, and worktrees from creation to removal. Set `ALTER_REPO_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/api-chat.cjs` with Playwright Chromium to check API chats: a mode switch during a turn, routines with nobody there, project rules, Plan mode, web reads together, Stop and a restart. Add a scenario name to run only that one.

Run `node scripts/ui-harness/missing-folder.cjs` with Playwright WebKit to check a chat whose folder is gone on Claude Code, Codex and an API connection.

Run `node scripts/ui-harness/permission-modes.cjs` with Playwright WebKit to check that each chat keeps its own mode and that Accept edits only approves edits inside the chat folder.

Run `node scripts/ui-harness/compact-hint.cjs` with Playwright WebKit to check when a large idle Claude Code chat offers Compact.

Run `node scripts/ui-harness/send-choice.cjs` with Playwright WebKit to check Send and Queue during a running task.

Run `node scripts/ui-harness/speed.cjs` with Playwright WebKit to check when Speed is offered and what Codex and Claude Code receive.

Run `node scripts/ui-harness/codex-small.cjs` with Playwright WebKit to check chat titles and suggested messages on Codex.

Run `node scripts/ui-harness/bridge.cjs` with Playwright Chromium to replay a delayed paired review. The connector comes from the `alter-bridge` package, installed from GitHub at the commit pinned in `package.json`. The app extracts bridge.mjs, notify.mjs and inbox.mjs for paired chats. Bridge 1.8.10 checks longer Codex transcripts for idle status. Direct Desktop delivery uses the standalone installation with its own WebSocket dependency. Keep the extraction directory version in `bridge_connector` in sync with the pinned package. Named contacts in the standalone connector check the destination before storing the first message. Missing or expired named routes reject follow-ups before storage. Reconnect by verified chat name only when the send explicitly reports that nothing was stored. To update the bridge, change the commit in `package.json` and run `npm install`. To try local bridge changes in dev mode, run `npm link` in your alter-bridge folder and `npm link alter-bridge` here.

Run `node scripts/ui-harness/reading.cjs` to measure the transcript at normal and enlarged text sizes. Check both Chromium and WebKit when changing sidebar or message sizing. The sidebar measures the border box so that adjusting its own padding does not trigger another resize notification.

Run `node scripts/ui-harness/extension-setup.cjs` in WebKit to check the notice for a missing extension, Settings, Browser extension and the question to connect a browser, in both themes and a narrow window. Set `ALTER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/browser-tools.cjs` in WebKit to check phone size and find in page in the Browser pane. Set `ALTER_SHOTS` to a folder for screenshots, and `ALTER_LIGHT=1` for the light theme.

Run `node scripts/ui-harness/drawings.cjs` in WebKit and Chromium to check SVG drawings in a reply: both themes, their code, and drawings that must not run anything or must stay code. `lib/drawing.ts` shows them only as `<img>`, never as live SVG in the page. Set `ALTER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/several-models.cjs` to check one message sent to several models: a worktree for each, a worktree that fails, a folder without Git and Chat only. Set `ALTER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/own-browser.cjs` to check the Claude in Chrome switch: off at first, saved per connection, never passed for a routine chat, and the approval card in Ask first. The Rust test `the_own_browser_stays_off_where_nobody_decides` checks the modes. Set `ALTER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/link-preview.cjs` to check the GitHub card on links in WebKit at 720 × 560: placement, one request per link, plain text, Escape, scroll and keyboard focus.

Run `node scripts/ui-harness/composer.cjs` in WebKit to check the message box: recalling earlier prompts, `@` mentions, skills on Codex, long pastes, starting chats in the background and attaching files and folders. Set `ALTER_COMPOSER_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/activity.cjs` in WebKit to check what a chat shows about the agent's work: the output of a step, its size limit, the model's thinking, the work of agents and the activity setting. Set `ALTER_ACTIVITY_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/side-question.cjs` in WebKit to check side questions with `/btw` during a task, their read only modes, retry and reopening, and forks of a chat on Claude Code, Codex and API connections. Set `ALTER_SIDE_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/tables.cjs` to check scrolling during a streamed reply, keyboard navigation, return to latest and copying a table in WebKit and Chromium.

Run `node scripts/ui-harness/routine-place.cjs` in WebKit to check routines that run in a project or folder, a removed project and a missing folder.

Run `node scripts/ui-harness/agent-updates.cjs` in WebKit to check the versions of Claude Code and Codex in Settings, Connections: an update, a busy agent, a failed update and the offer in a chat.

Run `node scripts/ui-harness/notification-click.cjs` to check that a clicked notification opens its chat, also from Settings, and the sound switch.

Run `node scripts/ui-harness/context-cost.cjs` to check the context percentage beside the model name and the cost of a Claude Code chat over several replies. `total_cost_usd` is a running total for the session, also after a resume, so only the increase is added.

Run `node scripts/ui-harness/start-and-save.cjs` to check the start: the last chat before the others, text typed while chats load, a chat file that cannot be read, a failed load, and what a crash during a turn leaves on disk.

Run `node scripts/ui-harness/import-chats.cjs` to check importing Claude Code and Codex conversations. `session_import.rs` only reads their folders. An imported chat keeps its session as `fork:<id>` until the first reply, and Alter then starts Claude Code with `--fork-session` or Codex with `thread/fork`, so the original file is never written.

Run `node scripts/ui-harness/panel.cjs` in Chromium to check chats of the browser panel with a stand in for the Rust side: page text, follow ups, Stop, cards, limits, what the panel gets to see, and side questions. Name parts to run only those, for example `panel.cjs cards api`. `node --test scripts/panel-chat.test.mjs` checks the cards and answers one by one.

Panel chats use the normal `send` in `src/App.tsx`. `src/lib/panelRequests.ts` handles requests and publishes what changed, `src/lib/panelChat.ts` holds the page text, the cards, the automatic answers and the view. Both load only when a panel is used. `src/lib/askText.ts` holds the titles that the app and the panel share.

Run `node scripts/ui-harness/runs.cjs` to check routine history and the link to the selected routine’s editor in Chromium.

Run `node scripts/ui-harness/work-pane.cjs` with Chromium to verify two chats sharing one folder, worker and preview controls, CI, file isolation and pane visibility across reloads. Set `ALTER_WORK_SHOT` to a PNG path for a sample screenshot.

Run `node scripts/ui-harness/project-pane.cjs` for opening the folder in an editor, terminal input and folder switching, and `node scripts/ui-harness/terminals.cjs` in Chromium for pasting into the terminal and several terminals in one chat. Set `ALTER_TERMINAL_SHOTS` to a folder for screenshots. Run `node scripts/ui-harness/files.cjs` to check file links and saved state of older versions. Set `ALTER_SHOTS` to a folder for screenshots, and `ALTER_LIGHT=1` for the light theme. Run `node scripts/ui-harness/browser-pick.cjs` for pointing at an element in the Browser pane. Run `node scripts/ui-harness/windows-peers.cjs` to check session selection and receipts with sample data. The project terminal uses portable-pty to create a separate terminal session and registers the shell with `children::track`. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib project_` to test Unix shell interaction in disposable folders.

Run `node scripts/ui-harness/chat-drafts.cjs` to check chat switching, edit cancellation, queued attachments and scheduled messages. The test holds the sample reply open until the queued attachment is visible and the user has switched chats.

Run `node scripts/ui-harness/long-history.cjs` in WebKit for a 1,000-message sample with code blocks. It measures opening and typing, checks scrolling during a streamed answer, then checks paging and full-history search.

Run `node scripts/ui-harness/live-text.cjs` in WebKit and Chromium to check that streamed text is complete after a step, a chat switch, Stop and a closed window, and that the app does not redraw for each piece.

Run `npm run bench` to measure speed on a fixed sample of 302 chats with a production build in WebKit and Chromium: first paint, chat switch, typing in a long chat and while a reply streams, screen updates and main thread time per second of streaming, a very fast reply from Claude Code and from an API connection, scrolling and memory after 60 chats. Every number is the median of five runs, with the lowest and highest. Pass the folder of another checkout to compare both with alternating runs, for example `npm run bench -- ../alter-before`. Set `RUNS` to change the number of runs, `ONLY` to pick parts (`start,switch,typing,stream,fast,scroll,memory`) and `ALTER_BENCH_OUT` to save every run as JSON. Main thread time is processor time, so other work on the computer changes it less than the waiting times.

Run `node scripts/ui-harness/long-session.cjs` with `playwright-core` and WebKit installed to simulate 125 file reads, an interrupted reply and repeated provider failures. It verifies that recovery keeps the partial answer, avoids extra reads, opens the browser pane on an API browser call and shows an error after ten tries, with a simulated clock for the waits. The test uses disposable sample data.

Run `node scripts/ui-harness/long-context.cjs` in WebKit after a change to the loop that runs API chats. It runs a 300 step task and checks that every tool call has one result, that early findings survive each summary and that little text is sent again uncached. It also covers a server with a smaller window, a failed summary, repeated call ids, long requests and an interrupt during a retry.

Run `node scripts/ui-harness/chat-list.cjs` in WebKit to check the chat list: undo, acting on several chats and the other list actions. Add a scenario name to run only that one. Set `ALTER_LIST_SHOTS` to a folder for screenshots.

Run `node scripts/ui-harness/navigation.cjs` with `playwright-core` and its WebKit browser installed to check rail navigation, routine drafts, project folders, chat menu alignment, retired review settings and narrow split views. It checks keyboard project filtering, custom model names, disabled options and nested menu dismissal. It also measures dropdown arrow insets, composer button heights, sidebar columns, tab and switch alignment, weekday widths, interval fields and panel controls. It checks code block height, copy feedback and slash suggestions as well. The narrow pass uses the minimum 720 × 560 window at Extra large text size. It uses disposable sample data and closes its own Vite server and browser.

Open http://localhost:5174. Everything that renders from chats and settings works: the sidebar, messages, code blocks, the composer, Settings and its forms, dialogs and keyboard handling. The sample data also has a chat with a Claude Code session (peer messages, a scheduled message, auto reply) and a finished handoff.

Sending a message on an API connection talks to a scripted model in `mock.js`. Type one of these to play a scenario through Alter's real code:

| Message | What you see |
| --- | --- |
| `demo stream` | A long reply streamed slowly: the running state, Stop, code block, table |
| `demo plan` | The plan banner updating, then a reply |
| `demo ask` | A question card with options |
| `demo risky` | A permission card for a risky command (Auto mode still asks) |
| `demo tools` | Four tool steps, then a reply |
| `demo offer` | Show a suggested follow-up. Press Tab to accept it. The fallback hint lists every scenario automatically. |
| `demo error` | A provider outage (HTTP 502) |
| `demo empty` | An empty model reply |

Claude Code and Codex connections don't go through the scripted model. To play real output instead, point `ALTER_HARNESS_DIR` at a folder with `chats.json`, `storage.json` and a `replay.json`. In `replay.json`, `claude_code`, `codex_chat` and `stream_chat` each hold a list of turns, and each turn is a list of `[delayMs, line]` pairs recorded from the real CLI or API; `static` maps any command to a fixed answer. Editing code while a question or permission card is open hot reloads the page and drops the pending answer, so the turn hangs; reload and start again. When a screen calls a command the stand-in doesn't know, it gets `null`; add an answer to `answers` in `mock.js` if the screen needs one. It runs in Chromium, so check WebKit-only behaviour (text selection painting, for example) in the real app.

Testing the `claude` CLI from a shell inside the Claude desktop app is misleading: that shell carries the desktop app's own auth variables. Use a clean environment, the way Alter launches it:

```sh
env -i HOME=$HOME PATH=$PATH USER=$USER claude -p "say hi" --output-format json
```

## Linux and Windows

The same code builds for Linux and Windows. These are off there, on purpose:

| Off | Where |
| --- | --- |
| Automatic installation | Linux deb packages |
| Claude Code session attachments | Windows |
| `fr assistant` handoff | Linux, Windows |

Run `node scripts/ui-harness/dictation.cjs` to check simulated microphone permissions, PCM capture, draft edits and chat switching in Chromium. On each desktop, follow [dictation setup](setup.md#dictation). Deny microphone access once and check the guidance, then enable it. Start with a typed draft, dictate a phrase and stop with Enter. Verify the mic turns off, the phrase appears after the draft and the message stays unsent.

Windows session messaging uses authenticated local named pipes in `peers_windows.rs`. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib peer` for registry checks and native transport tests.

On Windows, CLI installation, updates and shared-profile terminal sign-in open a new Windows PowerShell console. The launcher passes the executable path in the child environment. Test the command selection with `cargo test --manifest-path src-tauri/Cargo.toml --lib local_cli::powershell`. On Windows, check both providers from Settings → Connections and confirm that returning to Alter refreshes their status.

The app data folder is `~/.local/share/com.ejaaz.alter` on Linux and `%APPDATA%\com.ejaaz.alter` on Windows (`data_dir` in `lib.rs`). On Windows, every tracked process is put in a job object that dies with Alter (`children_windows.rs`). `run_command` uses `bash` on Linux and PowerShell on Windows.

Alter requests that the system stay awake during chats and scheduled completions. The display can still turn off. The last job or chat to finish releases the request. macOS uses `caffeinate -i`, Windows uses `PowerRequestSystemRequired`, and Linux uses the logind `sleep` inhibitor over the system bus. Without logind or permission to inhibit sleep, chats still run but normal sleep policy applies. Alter retries failed requests every 15 seconds while busy.

To check this on a desktop, start two chats that take longer than the idle sleep timeout. Check `powercfg /requests` in an elevated Windows terminal for Alter under SYSTEM or `systemd-inhibit --list` on Linux for Alter blocking sleep. Let the display turn off and verify both chats continue. Stop one chat and verify the request remains. Finish or cancel the last chat and check that the request disappears.

On pull requests and pushes to `master`, `.github/workflows/checks.yml` runs the Node tests, TypeScript and Vite build, and locked Rust check on Linux. Pull requests do not package installers.

A `v*` tag or manual run starts `.github/workflows/release.yml`. It reuses successful Checks from a push to `master` only for the exact release commit. For a simultaneous push and tag it waits up to ten minutes for Checks. If that result is unavailable or unsuccessful, the release runs Checks once before packaging. Each runner rebuilds the frontend assets with Vite and compiles the native app. The idle sleep and messaging tests and the Windows startup check still run. A tag builds Windows and Linux only, because the Mac versions come from an Apple Silicon Mac, where `scripts/macos/release-local.sh build` runs the macOS idle sleep and messaging tests. A manual run on master with the `mac` input signs and tests Mac installers without creating a release or signing updater archives. A release tag must point to a commit on `master` and match the app version. Windows SmartScreen may still warn because updater signatures are separate from Windows code signing.

## macOS installer verification

The default `MAC_SIGNING_MODE` is `adhoc`. Tauri signs the complete application with the local identity `-` before creating updater archives. No paid certificate is needed. Do not change Finder attributes on the app after signing. In particular, setting the extension-hidden bit can break strict signature verification.

For notarized builds only, set the repository variable `MAC_SIGNING_MODE` to `developer-id`. Use the repository [Actions secrets](https://github.com/iamejaaz/alter/settings/secrets/actions) for these values. Keep them out of the checkout, command output and chat.

- `APPLE_CERTIFICATE` holds a base64 `.p12` export of a Developer ID Application certificate with its private key. Set `APPLE_CERTIFICATE_PASSWORD` to the export password.
- `APPLE_SIGNING_IDENTITY` is the complete name from `security find-identity -v -p codesigning`, including the team in parentheses. Set `APPLE_TEAM_ID` to that team ID.
- `APPLE_ID` and `APPLE_PASSWORD` are the Apple Account email and an app-specific password for notarization. The Tauri updater uses its own key.

To test the Mac installers on GitHub, run `gh workflow run release.yml --ref master -f mac=true`. A fresh Mac runner downloads the artifacts, checks the image and Finder metadata, copies Alter into Applications, ejects the image, verifies the app signature, starts Alter and requires its own bridge to respond before quitting. Developer ID builds additionally require notarization tickets and Gatekeeper acceptance. The tag run also verifies that the updater archive contains the same app.

CI downloads do not reproduce browser quarantine. For each Mac architecture, download the candidate artifact in a browser on a clean test Mac, compare the DMG digest with the verified build and check the quarantine attribute. Open it in Finder, drag Alter into Applications. Verify the installed bundle with `codesign --verify --deep --strict /Applications/Alter.app`. Confirm quarantine is intact. For ad hoc signing, verify that first launch offers Done, then use the Privacy & Security shortcut on the disk image to check for Open Anyway. Confirm locally, check that the app opens, eject the disk image and relaunch it. A damage warning, a missing approval option or a failed launch blocks publication. Never remove quarantine for this test.

For a local layout check, install `dmgbuild==1.6.7 ds-store==1.3.4 mac-alias==2.2.4` in an isolated Python 3.12 environment. From the repo root run `bash scripts/macos/build-dmg.sh /path/to/Alter.app /tmp/Alter-layout.dmg`. Open the image in Finder. Check the two icons and arrow, run `python scripts/macos/check-layout.py /Volumes/Alter` using the actual mount point, then eject. Use an already signed app. This step creates the disk image only. Use a clean GitHub-hosted Mac for the installed launch check.

## Signed update test

On Apple Silicon, run `cargo test --manifest-path src-tauri/Cargo.toml --features updater-test --test update_probe` after npm ci. This uses a loopback server, a temporary signing key and a disposable test bundle.

## Debian upgrade test

Run `node scripts/ui-harness/updates.cjs` with Playwright Chromium to check the download URL, APT command and saved profile across a simulated version change. For a real upgrade, install the previous amd64 package in a disposable Debian or Ubuntu desktop. Save a chat with a unique message and change Text size. Quit and reopen Alter to verify both, then follow the [APT upgrade steps](setup.md) using the newer package. Reopen as the same user, check the installed version, open the saved chat and verify the message and Text size. The package manager handles installation outside Alter.

## Shipping

Commit to `master` and push right away. After every fix, publish a new GitHub release so people using downloaded installers get the fix too.

1. Bump the patch version in package.json, package-lock.json, src-tauri/Cargo.toml, src-tauri/Cargo.lock, src-tauri/tauri.conf.json and extension/manifest.json. `scripts/pack-extension.test.mjs` fails when the extension has another version. Run the checks above.
2. Commit the version change and push the matching `vX.Y.Z` tag with `master`.
3. As soon as the tag is on GitHub, build both Mac versions on an Apple Silicon Mac while GitHub builds Windows and Linux. Alter can stay open.

   ```bash
   scripts/macos/release-local.sh build vX.Y.Z
   ```

   It fetches exactly the tagged commit, builds, signs ad hoc, makes both disk images, runs the macOS idle sleep and messaging tests and prints the SHA-256 of the four files. It needs Node, rustup, Python 3 and the macOS 15.5 SDK of the Command Line Tools, the SDK the GitHub Mac builds use. A newer SDK can change how the window looks. Like GitHub, it builds with the newest stable Rust, in a copy of its own, so the Rust of your other work does not change. Compiled packages stay in `~/Library/Caches/alter-release` for the next release. The first build after a new Rust version compiles everything again. The script starts that cache again when it passes 6 GB and deletes the files of other tags after two days. Only one build can run at a time. You can delete the folder when no release is under way.
4. When Alter can close, test both versions. The script asks before it quits Alter.

   ```bash
   scripts/macos/release-local.sh test vX.Y.Z
   ```

   It installs, starts and quits the Intel version through Rosetta and then the Apple Silicon version, with the same checks as CI (layout, signature, updater archive, launch and quit). The Apple Silicon version stays installed. The script prints where it keeps the previous copy. If a check fails, it puts the previous copy back.
5. Upload the tested files and publish.

   ```bash
   scripts/macos/release-local.sh upload vX.Y.Z
   ```

   This puts the four files in the draft prerelease `mac-vX.Y.Z-<first 12 characters of the commit>`. Publishing looks only for the draft of the commit it runs on, so files built before a tag moved are not used. Only people with write access see a draft, and neither the updater nor the download links look at it. If an upload stops halfway, run the command again. It prints the `gh workflow run publish.yml` command with the Build run ID and the digests. Run that once the Build run has succeeded.
6. **Publish tested installers** checks the tag, commit and run status, accepts only Mac files with the given SHA-256 digests, signs both updater archives with the key that exists only on GitHub, verifies every updater signature, creates the release and deletes the draft. If you give up on a version, delete its draft with `gh release delete <draft name> --yes`. Check the public download links. For a release approved for website testing, record which Open Anyway checks were performed on a prior candidate and which remain for the public download.

### Phone app release

The phone app has its own version and its own fixed release with the tag `android`. A normal Alter release does not touch it, and it is never marked as the latest release. The code in **Settings → Remote control** opens `releases/download/android/Alter.apk`, and the app reads `releases/download/android/android.json` to see if there is a newer version. Do not rename the tag or the files.

1. Raise `versionCode` and `versionName` in `android/app/build.gradle`, commit and push `master`.
2. Build on the Mac that has the key in `~/.alter-android-release`.

   ```bash
   scripts/android/release.sh build
   ```

   It builds the current commit from a clean clone and stops when the app is 7 MB or more, is not signed with the release key, is a test build, or is not newer than the published version. `Alter.apk` and `android.json` go to `~/Library/Caches/alter-release/android`. It needs JDK 21, the Android SDK, Node and `gh`.
3. Install that `Alter.apk` over the published version on a phone and open a chat.
4. Publish it.

   ```bash
   scripts/android/release.sh upload
   ```

   The commit must be on `master`. The first upload makes the release, later ones replace its two files and its text. `Alter.apk` goes first, so the app never announces a version that is not there yet. If an upload stops halfway, run the command again. The tag stays on the commit of the first upload.

Keep a second copy of the key in a safe place. Without it, everyone has to remove the app and pair again.

### Mac builds on GitHub

This is the backup for when no Apple Silicon Mac is free. Notarized builds always use it.

1. Before pushing the tag, run `gh variable set MAC_BUILD --body github`. The tag then builds and signs both Mac versions on Intel runners and tests the Intel one. Run `gh variable delete MAC_BUILD` after the release.
2. A tag build reuses the compiled dependencies that the last **Build** run on `master` saved. Run `gh workflow run release.yml --ref master -f mac=true` after a dependency or Rust update, or when a tag build compiles everything. Without `mac` it saves the Windows and Linux ones only.
3. GitHub cancels a job that waits 15 minutes for a runner. If that happens, run `gh run rerun <Build run ID> --failed`, which starts only that job and the Intel Mac verification again.
4. Run `scripts/macos/release-local.sh test <Build run ID>` on an Apple Silicon Mac. It downloads the Apple Silicon artifact, tests it the same way and prints the publish command. The digests of the Intel files come from the Build run.

### Downloaded builds

When a manually requested signed update is waiting for work, **Force update** offers **Stop and update**. Cancel keeps waiting. Confirmation saves pending chats and restarts with the verified download, interrupting unfinished work. Automatic installs still wait for idle.

Set the GitHub Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` for the updater key whose public half is in `src-tauri/tauri.conf.json`. Keep a secure backup. Existing installs only accept updates signed with the matching private key. Keep it out of source control, logs and release assets.

Tagged packaging enables [Tauri updater artifacts](https://v2.tauri.app/plugin/updater/) and the two Mac archives have distinct architecture names. The Mac script needs a key to make the archives, so it uses a new one that it deletes, and drops those signatures. The draft job runs `scripts/update-manifest.mjs` to check the six installers and verify each signed update with Minisign before writing `latest.json`. The signature also holds the file name, and Alter installs an update only when that name starts with `Alter_<version>_` for the offered version. So sign a file under its final name. The script stops when the names differ. It points Apple Silicon and Intel Macs to separate archives, AppImage users to the AppImage and Windows users to the matching MSI or NSIS installer. Linux deb users update manually. Older builds without the signed updater need one manual upgrade.

### Local macOS source builds

- The installed app checks GitHub every 10 minutes. When `master` is ahead of `installed-commit`, it fast forwards this checkout, runs `npm run tauri build -- --bundles app` in the background (log in `update.log`), and installs the new build **only** when you quit Alter or while its window is closed and no chat is working. It never restarts under an open window. After a background install it comes back hidden in the menu bar.
- A push that only changes files under `skills/` is not rebuilt. The updater pulls it and copies the skills into `~/.claude/skills` from the checkout, with no restart. The app always installs skills from the checkout on disk, falling back to the copy built into it.
- Settings, General, **Update** installs a ready build at once or checks now.
- So every push becomes an update for the user. Group small fixes when you can.
- On macOS the source updater unregisters the generated app while the build path still exists, then moves it to `Alter.pending.noindex` to keep it out of Spotlight. For local checks that need no installer, use `npm run tauri build -- --no-bundle` to avoid creating an extra app. The next build replaces this cached copy.
- To install by hand: `npm run tauri build -- --bundles app`, quit Alter, `ditto src-tauri/target/release/bundle/macos/Alter.app /Applications/Alter.app`, write the commit into `installed-commit`, open it.

Commit style: Conventional Commits (`feat:`, `fix:`, `chore:`, `refactor:`), one line, no body, no AI attribution. One fix per commit. Never force push or rewrite history.

## Rules

Each of these comes from a bug that already happened.

**Processes**
- Every long lived process goes through `own_group(...)` and `children::track(pid)`. Without it, quitting Alter leaves it running (a hidden browser kept running for days and blocked a Brave update).
- A one-shot command (`gh`, `git`, `npx`, a CLI check) needs a time limit. From a thread use `run_within`, which gives it its own group, tracks it and stops the whole group when the limit passes. In async code spawn it with `own_group` and `children::track`, then wait with `output_within`. A hung command must not outlive Alter or hold a bridge thread forever. All three return at most one second after the command exits, even when a process in another session still holds its output open.
- Use `stop_group` to shut down an Alter-owned CLI, the helpers in its process group and every command it started in another session. It also signals the group of each of those commands, and on macOS every process the CLI is responsible for, so a job whose own shell already exited stops too. On Linux a job whose shell and session leader both exited is not found. A helper can keep a chat's output pipe open after its parent exits. `close_claude` also stops the helpers of a CLI that already exited. Keep warm Claude Code and Codex sessions alive between turns and use `close_claude` when discarding a session. At most four stay warm in total. A warm session that sat idle for 30 minutes is closed, and the next message resumes it.
- Anything started on demand must also stop on its own when idle (see `agent_browser::start_reaper`).
- Don't start agents with the user's own browser. The agent browser is Playwright's Chromium.

**Updates and restarts**
- Never restart or relaunch the app while its window is open. Never bring the window to the front unless the user asked.
- Compare versions against `installed-commit` on disk, not only the compile time stamp; a stale stamp once caused a restart every 10 minutes.
- Working from a chat inside Alter: never quit, restart, rebuild into or swap `/Applications/Alter.app`, and never kill Alter processes. Your own turn runs inside that app, so stopping it kills you mid task and the user sees a loop. Commit, push, and tell the user to click Settings, General, Update.
- Update in Settings installs right after the build, waiting only for running chats; the 10 minute check waits for the window to close.

**Chats and storage**
- Never save an empty chat list over real chats (a hot reload once did). Keep the "skip the first empty save" guard and the fallback to the legacy `conversations.json`.
- `index.html` with `public/boot.js` and `public/boot.css` paints the frame before the app code loads. Keep inline `<style>` out of `index.html`: Tauri then adds a nonce to the style policy, and the browser stops allowing other inline styles.
- `bootChats` gets the order and the newest open chat first (`chat_index`), shows it in `BootScreen`, then reads the rest in batches of about 4 MB (`load_chats`). `App` mounts only when every chat was read, so nothing can save a partial list. `BootScreen` only writes the typed text to `alter.drafts`.
- A chat file that cannot be read is listed in a notice. Its file stays as it is and its place in `_order.json` is kept (`withUnread`).
- A tail is used only when its `rev` and message count match the full file, so a crash between two writes cannot mix two versions. A turn end writes the full file and removes the tail. The first session on the old `conversations.json` writes full files only.
- Write files atomically (write `.tmp`, then rename), as `save_conversations` does.
- Don't put large data in local storage; it caps at about 5 MB.

**Permissions**
- Auto mode acts like Claude Code: commands, edits and writes run without asking, except what the `RISKY` list in `tools.ts` matches. "Always allow", and "Allow all edits" on a Codex card, persist in `alter.localAllowed`. "Always allow" never covers a `RISKY` command. Both are cleared for a chat when its mode changes to Ask first. The mode lives in `Conversation.mode`; `Settings.mode` is only the default for new chats. Read it through `settingsFor`. Accept edits runs both CLIs in their asking mode. `editsInside` in `lib/acceptEdits.ts` and `edit_targets` in Rust decide which edit cards Alter answers, the same way for every backend.
- The extension never holds API keys. It sends a connection id and the app looks up the key.

**UI**
- Render every message through `components/Markdown.tsx`. Code blocks have a fixed header with Copy, wrap long lines and collapse past about 20 lines; keep it that way.
- One reply per turn. While running, show a single live status line; no step rows after the turn.
- Use `SelectField` for desktop choices. It shares the menu implementation and styling in `extension/choice.js` and `extension/choice.css` with the browser extension.
- Chat typography and spacing scale with the text size using the shared rem values in `src/index.css`. Check both themes and narrow split views when changing these values.
- Use the CSS tokens (`var(--txt)`, `var(--panel)`, `var(--bd)`, ...) and existing components (`SelectField`, `SettingsRow`, `Switch`). No new colors, no inline styles.
- Settings that write as you type save on change. There is no Save button to forget.

**Connections**
- A new provider is an entry in `PROVIDER_PRESETS`. If it is only a different URL for an OpenAI compatible endpoint, don't add a quick add button; list it in `QUICK_ADD_HIDDEN` so **Custom** covers it.
- Code that needs "the" Claude Code connection must prefer the one without an `apiKey` (subscription) and fall back to any.

**Code**
- No explanatory comments. Reuse what exists before writing a new helper; `App.tsx` and `lib.rs` already have most utilities.
- Smallest correct fix. When a fix creates a new problem, revert and rethink instead of stacking fixes.
- Update the matching page in `docs/` in the same commit.

## When something breaks

1. Search [troubleshooting.md](troubleshooting.md) for the exact error text.
2. Update problems: read `update.log` in the app data folder.
3. Processes left behind: `ps -axo pid,ppid,command | grep -E "remote-debugging-pipe|claude -p|codex app-server"`, and `children.txt`.
4. A chat lost: the files in `chats/`, then the legacy `conversations.json` in the same folder.
5. Settings look reset in the installed app: you are looking at the other WebKit store (see Where state lives).

## Other docs

[setup.md](setup.md), [connections.md](connections.md), [chat.md](chat.md), [bridge-and-extension.md](bridge-and-extension.md), [agents.md](agents.md), [troubleshooting.md](troubleshooting.md).
