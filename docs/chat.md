# Chat

Select the chat title to change its folder or project. On wider windows the header shows the working folder when it differs from the sidebar project or the sidebar is hidden. **Browser** opens the agent browser alongside the conversation. A narrow split view folds away the sidebar until you close the panel. Export is in the command palette (⌘K on Mac).

The model name opens connection, model, reasoning and context details. Open it with Enter to focus the first selector, or click and use Tab to reach it. The **+** menu contains attachments and scheduling. Type `/` for commands or `@` for a Claude Code session.

Switching between Codex and Claude Code in one chat keeps each provider's own session. On your next send, Alter includes an excerpt of the dialogue that provider missed (up to 16,000 characters). A new session or an older chat without a saved reply marker starts with the available chat history. The excerpt excludes tool results, hidden prompts, private peer messages and attachment data. Reattach images if the new provider needs to inspect them.

## Text size and navigation

In **Settings → General → Text size**, choose Compact, Default, Large or Extra large. On Mac, press **⌘ +** or **⌘ −** to adjust and **⌘ 0** to reset. Use Ctrl on Windows and Linux. Alter saves the size on this device. At Default, messages and chat titles use 14px type, project labels use 13px and progress details use 12px. The rail keeps the same button targets at every size. Drafts resize as you change the text size or open a split view.

The left rail keeps the sidebar toggle, chat switcher, Routines, command palette and Settings available when the chat list is hidden. The rail stays visible in Routines, Skills and Settings. The top arrow or Escape returns to the chat you were reading. Hover or focus an icon for its label. Hiding the list preserves the search and scroll position. Use Tab or Shift Tab to move within the command palette. Press Escape to close it.

Long code blocks show the first 15 lines. Use **Show more** to expand the block and **Show less** to collapse it again. Use the **Preview** and **Code** tabs to switch views. The copy icon beside the close button copies the source in either view.

Hover over a message to copy its text. The copy icon sits beside the pencil on your messages. Code blocks have their own copy icon for the full snippet, including collapsed lines. A checkmark confirms the copy.

Hover over a sent message or use Tab to reach the pencil button. Choose **Edit message** to bring its text and attachments back into the composer. Sending the edit replaces that message and everything after it. Cancel keeps the conversation intact. Sending or cancelling the edit restores your unsent draft, including its attachments and quote. You can switch chats and return to an edit.

## Navigate chats

Use **Cmd P** to switch chats. Chats waiting for your input appear first. Type to filter, then use the arrow keys and Enter. Returning to a chat restores your reading position while Alter is open.

Use **Cmd F** to find text in the current chat. Enter moves forward, Shift Enter moves back and Escape closes search. **Cmd K** opens commands, including Export. On Windows and Linux, use Ctrl in place of Cmd.

## Modes

The composer has a mode menu. It is a global setting and applies to the next turn of any chat.

| Mode | HTTP connections | Claude Code | Codex |
| --- | --- | --- | --- |
| Auto | File, web and browser tools run freely | `--permission-mode bypassPermissions`, no cards | approval `never`, full access |
| Ask first | Tools run, writes confirm | `--permission-mode default`, every command or edit shows a permission card | approval `untrusted`, workspace write |
| Plan | No actions | `--permission-mode plan` | read only |
| Chat only | No tools | No tools | read only |

Slash commands `/auto`, `/ask`, `/plan`, `/chat` switch the mode.

## Permission and question cards

In Ask first mode a Claude Code or Codex turn pauses and shows a card above the composer:

- **Permission card:** the tool and its input (a file edit shows a red and green diff), with Allow once, rule buttons the CLI suggested (for the rest of the session), and Deny. Deny ends that action with a message to the model.
- **Question card:** one question at a time, with the options the model offered and a free text box. Skip skips only that question. Skipping all answers nothing and the model continues.

HTTP models (OpenRouter, DeepSeek and the rest) use the same inline cards above the composer for file writes, and in Ask first for every tool. **Always allow in this chat** stops asking for that tool until Alter restarts. A chat waiting on a card shows as unread and sends a notification when you are looking elsewhere.

Cards appear in any mode when the model asks a question. In Chat only mode Alter omits its browser and connector servers for both local agents. Claude Code starts with built-in tools disabled. Codex retains its read-only sandbox.

If you are on another chat when a card appears, that chat is marked unread and Alter sends a notification.

## Interrupt and queue

- **Enter** or **Queue** during a turn saves the follow-up and its attachments with the chat. The current task keeps running. The queued message goes next, including after a reload. If its connection was removed, choose a replacement in that chat before delivery.
- **Send now** interrupts the current task and delivers the first queued message. Remove a queued message with ×.
- **Stop** or **Esc** in the composer stops the turn, dismisses pending questions and clears that chat's queue.

## Long jobs

A chat keeps running when you switch to another chat or hide the window.

- The composer shows the current action, step count and elapsed time. It flags a minute without a visible update and distinguishes questions and approvals from active work.
- Choose **Tasks** in the chat header to show or hide background commands and agents on the right. The panel opens automatically on wide windows when work starts, unless another panel is open. Select a task for its latest step or result. Drag the left edge to resize. Each chat keeps its own list until the next task.
- The sidebar shows the current step and elapsed time as soon as a chat starts. Press Enter in search to open the first match. Press F2 on a chat to rename it. Use arrow keys in the chat menu and Escape to close it.
- Select **Show steps** during a run or the step count after completion to inspect activity, newest first. The live status above the composer tracks the current action. Preparing a tool call or receiving output can update that status without adding a step. The list remains available after completion. Select **Show earlier steps** for another 50 entries.
- Steps from connectors read as `<connector>: <tool>`. Browser steps read as plain actions: open, click, type, screenshot, read the page.
- When it finishes and you are not looking at that chat, the chat is marked unread, and if it ran for 20 seconds or more Alter sends a notification with how long it took. Mute a chat from its row menu to stop the notification.

## Image attachments

Send becomes available when the file finishes loading. Other chats remain available while you wait. An attached image travels with its caption, including on a queued send, edit or retry. If Alter cannot load a saved image, it asks you to reattach it. Earlier images remain visible in the chat, but follow-up requests send the earlier message text without resending its image. Attach the image again when you want the model to inspect it in a later turn.

## Long runs

A turn has no step or time limit, for Claude Code, Codex and HTTP models alike. It runs until the model is done or you press Stop. Long HTTP model runs may take many tool steps, but they are supported; the UI does not require switching to Claude Code. For HTTP models Alter also:

- shortens older tool outputs and removes older call/result groups when needed, keeping at least the latest eight outputs
- runs repeated status checks again so changes on a remote server are visible. Periodic checkpoints ask for progress and a next action
- continues a response cut off at the output limit up to three times
- retries a request that hits a rate limit or a provider hiccup up to 4 times (2s, 5s, 15s, 30s) before giving up
- follows up on a promised action or an unfinished plan up to three times, and retries an empty reply once. A question or request for permission waits for your answer. **Resume** appears if progress stalls again.
- keeps partial text and retries an interrupted response up to twice, including when a provider aborts the connection. Incomplete tool calls are discarded. After a failure, **Resume** keeps the prior steps and results in the chat. **Retry** resends a request that failed before any work appeared.

While any chat is running, Alter keeps the Mac from idle sleeping (`caffeinate -i`), and lets it sleep again when every chat is done.

## Send later

Choose **+** and **Send later** to schedule the typed message.

- Presets: In 30 minutes, In 1 hour, Tomorrow morning (9:00). Or pick a day and a time and press the button, which reads "Send today at 3:10 PM".
- The message waits in the chat as a dashed bubble with **Send now**, **Edit** and ×. The sidebar shows a clock on that chat.
- It sends into the same chat with that chat's connection. If a turn is running at that moment it waits for it to finish.
- Alter checks every 5 seconds while open, plus a tick from the backend every 15 seconds for a hidden window. A message whose time passed while Alter was closed sends when Alter next opens.
- In a chat paired with a Claude Code session (picked with `@`), it is delivered to that session at the chosen time.
- When a chat shows a session limit with a reset time ("resets 3pm"), a **Continue today at 3:01 PM** button schedules "Continue from where you stopped." one minute after the reset.
- Text only. Attachments cannot be scheduled.
- Stored under `alter.scheduled`.

## Compact

`/compact` asks a model to summarize the chat (goal, decisions, facts with paths, what changed, what is open), adds the summary to the chat, and starts a fresh Claude Code or Codex session. The next turn starts from that summary. Summaries on the same connection include recent tool evidence, such as test failures and plan updates. When a different connection writes the summary, Alter leaves out tool excerpts. The summary is written by the chat's own connection, or by Claude Code (Sonnet) when the chat runs on Codex.

HTTP chats compact on their own: when the history passes 70% of the model's context window, Alter summarizes the earlier part before sending, and only the summary and the newer messages go to the model.

## Sidebar groups

Pinned chats and routines appear above projects. Long chat titles stay on one line and end with an ellipsis, even when selected. Hover over a shortened title to read it in full. Click a folder to collapse or expand its chats. A dot on a collapsed group means a chat is running. Search shows matching chats across collapsed groups.

## Memory

- Alter shows suggested memories for review. Select **Save** to include a fact in future chats and routines, or **Dismiss** to discard it.
- Alter no longer reads or edits `~/.claude/CLAUDE.md` for memory sharing. Claude Code can still load its own instructions. Existing files stay untouched.
- Settings, Memory lists everything, with edit in place and Forget.
- **Import memory** from another assistant: copy the prompt, paste the answer, review the list, add. Imported lines stay in Alter and are not written to CLAUDE.md. Duplicates are skipped.

## Skills

Skills live in Settings, under Customize. The command palette (Cmd K, Open skills) also opens that page.

- A skill is a name, a one line description and instructions. The model sees names and descriptions, and the full instructions load when a request matches or when you type `/<name> args`.
- Claude Code's own skills in `~/.claude/skills` and `~/.claude/commands` also appear in the slash menu and pass through to the CLI unchanged.
- **Import skills** in Settings, Skills: from `~/.claude/skills` (copies, originals untouched) or from a SKILL.md file. A skill with the same name is not imported twice.
- Alter ships nine skills and installs them into `~/.claude/skills` on start:
  - Kept up to date (refreshed whenever the bundled copy changes, so local edits are overwritten): `frappe-debugging`, `frappe-pr-review`, `frappe-support-diagnosis`, `plain-writing`.
  - Starters, installed only when that skill is missing, never overwriting your own copy: `frappectl`, `frappe-pr-deep-review`, `fix-issue`, `pr-description`, `demo-video`.
- Every model sees them: Claude Code and Codex natively, HTTP models through `use_skill`.

## Projects and folders

- A project has a name, a working folder and instructions. Only chats assigned to the project use its instructions. Switching to a chat outside the selected filter clears the filter. Matching folders also appear in the filtered list without inheriting instructions.
- Selecting a project in the sidebar dropdown filters the sidebar to it, sets the working folder and starts new chats inside it.
- Handoffs keep the parent chat’s project and folder. Manual routine runs start without inheriting an unrelated chat’s folder or project. Every new chat records the folder it started in. The sidebar groups chats by project, then by folder name, then "Other chats". Clicking a group name folds it, the + on a group starts a chat there.
- Old chats were sorted once by the first project folder path mentioned inside them (`alter.folderBackfill`). Use the row menu, Move to project, to correct one.

## Sidebar row menu

Each chat row has a ⋮ menu: Pin, Rename, Mute notifications, Move to project, Delete. Delete asks first.

## Routines

Settings, Routines. A routine is a name, a prompt, a schedule and the connection it runs on. Enter intervals in whole minutes. Routine, skill and connector drafts survive tab switches until you close Settings.

- Schedule a run every N minutes, daily at a time, or weekly on selected days at a time. Weekly schedules require at least one day.
- Scheduled runs use Claude Code or a configured API. Codex is available for manual runs only. If a saved connection is removed, the routine waits until you choose a replacement. It cannot send its prompt to a different connection automatically.
- Runs happen in the Rust backend once a minute while Alter is open, including in the menu bar. Results are written to `results.json` in the app data folder and picked up by the window within 20 seconds as a new chat titled `⏱ <name>`, listed under the routine in the sidebar.
- **Run now** starts one immediately in a new chat. **Fill in** turns a plain sentence into name, prompt and schedule.
- A daily or weekly run can still start later on its scheduled day when Alter opens. Earlier days are skipped.
- To run with Alter quit, install the background service, see [setup.md](setup.md#background-service).

## Codex and Claude collaboration

Type `/bridge Review the ListView changes and suggest tests` in the composer. You need Node.js 18 or later, signed-in Codex and Claude Code connections, and Auto or Ask first mode. Both agents use their own provider accounts and can consume usage.

Alter creates two chats in the current folder. Only the task text goes into both prompts. Leave out attachments, quotes and prior chat history. Codex leads and can edit. Claude is asked to review without editing. Both retain the selected mode’s permissions. Select **Bridge · Open** above the composer to switch between them. The two chats run independently, so stop each one if you want to cancel both. The initial prompt requests a bounded exchange. Later messages in one chat do not automatically wake the other.

The built-in [Alter Bridge](https://github.com/iamejaaz/alter-bridge) gives each pair its own room on this computer. Only deliberate bridge messages cross the room. The connector stores plaintext under `~/.alter-bridge` and removes expired messages on startup after 24 hours. Anyone with access to that OS account can read those files. Never send secrets. To use the bridge from Codex and Claude outside Alter, follow the standalone installation guide in the linked repository.

## Handoff and sessions

- `/handoff <task>` starts a background chat that does the task and reports back into the current chat with a card. `/handoff-full` includes the recent conversation.
- `@` lists running Claude Code sessions on this Mac. Picking one pairs the chat with it: what you type goes to that session and its replies land here. **Auto reply** lets this chat's model answer the session on its own, capped at 20 turns. Auto reply uses the chat’s selected connection in Chat only mode. Local agents keep their existing session context, so enable it only for a session you trust. Unpairing stops pending replies from going to that session. Direct exchanges stay out of ordinary HTTP model requests and summaries.

## Agent browser

Settings, General, Agent browser (on by default). A real browser window that chats can drive, the way Claude's built in browser works.

- **Which browser:** Playwright's Chromium from `~/Library/Caches/ms-playwright`, so it never runs as a copy of your own browser. When it is missing, Alter installs it in the background (`npx playwright install chromium`) and meanwhile uses your default Chromium based browser (Brave, Chrome, Edge, Chromium, Vivaldi, Opera, Arc).
- **Its own profile:** it runs as a separate instance with the profile in `browser-profile` in the app data folder, so it never touches your normal browser or its logins. Sign in to a site there once and it stays signed in.
- **Control port:** `127.0.0.1:9333`. Alter starts the browser hidden (headless) when a chat that uses it starts, and closes it after 5 minutes with no chat, visible browser pane or extension run active, and when Alter quits. You watch and use it in the Browser pane. **Open browser** in Settings or **Window** in the pane restarts it as a normal window, which then stays visible until you close it. Each new run closes leftover blank tabs.
- **How chats use it:** Claude Code and Codex get the Playwright connector (`@playwright/mcp@0.0.83`, run through `npx`) pointed at that port. API connections' own browser tools attach to the same window when it is running. They can read the page again after an interaction without reopening it.
- **Sign in is yours.** The agent is told to stop and ask when a page wants a login, and never to type passwords, codes or payment details.
- Files it saves (screenshots, downloads) go to `media` in the app data folder.
- Closing the window is fine. The next chat starts it again.

### Browser pane

The **Browser** button in the chat header shows the agent browser next to the chat, so you can watch and step in without switching windows. It also opens by itself the first time the chat you are looking at starts a browser step, unless you closed it.

- It is a live picture of the browser's front tab, refreshed every second, with back, forward, reload and an address bar. Enter a URL, a local preview such as `localhost:3000`, or a Google search. Escape cancels an address edit.
- Click the picture to click the page. Click once, then type: letters, Enter, Backspace, Tab, arrows and Cmd V or Ctrl V go to the page. Shift Tab moves focus out of the page. Scroll over the page or an inner list with the wheel.
- **Window** restarts a hidden browser in a separate window for tasks like signing in. Finish any edits first.
- When the browser is not running the pane offers **Start browser** to browse directly inside Alter.
- Under the hood it attaches to `127.0.0.1:9333` with the `headless_chrome` crate (`src-tauri/src/browser_pane.rs`) and keeps that connection open.

## Connectors

Settings, Connectors. MCP servers that give Claude Code and Codex chats extra tools.

- **Browser** is built in, on the same switch as the agent browser above.
- **Add a connector** with one of: a command Alter starts (command, arguments separated by spaces with quotes around one that has a space, and `KEY=value` lines for environment), or a remote URL.
- Names must be unique and `browser` is reserved. The tools show up to the model under the name.
- Each connector has an on/off switch. The change applies to the next message in any chat, because a changed connector list restarts that chat's Claude Code process (the session resumes).
- How they are passed: Claude Code gets a temporary `--mcp-config` file in the system temp folder, Codex gets `-c mcp_servers.<name>...` overrides. API connections do not use connectors.
- **Already in Claude Code** lists the servers in `~/.claude.json`. Claude Code loads those on its own, so they are shown, not edited. Use `claude mcp` in Terminal for them.
- Stored in `alter.settings` under `connectors`, environment values included.

## Attachments and artifacts

Choose **+** and **Attach images or files**, paste, or drag files from Finder or another app onto the chat. A dashed "Drop to attach" frame shows while you drag. The window setting `dragDropEnabled: false` in `src-tauri/tauri.conf.json` is what lets the page receive those drops; turning it back on breaks drag and drop.

Images are saved to disk under the app data folder, PDFs and text files are read in. HTML and SVG the model produces open in the artifact side panel.

## Media in replies

When a reply mentions the path of an image (`png jpg jpeg gif webp svg`) or a video (`mp4 mov webm m4v`) that exists on disk, it shows inline under the reply: images open full size on click, videos play in place, and **Show in Finder** reveals the file.

- Paths can be absolute, start with `~/`, or be relative (`./shot.png`), which resolves against the chat's folder. Web URLs are left alone. Up to 12 per reply. Paths with spaces are not picked up.
- Files are loaded through Tauri's asset protocol. Its scope starts empty, and each file is allowed one by one only after Alter checks it exists and has a media extension (`media_allow`). Nothing else on disk is readable by the window.
- With the agent browser on, the model is asked to save into the `media` folder in the app data folder and to print each file's full path, so its screenshots and generated images show up here.

## Related

- [connections.md](connections.md) for what each connection can do
- [troubleshooting.md](troubleshooting.md#chat) for errors shown in a chat

## PR chips

A PR a chat opened shows as a chip above the composer with its checks and open review threads. **Auto-fix CI & address comments** sends the fix request into that same chat, so the agent keeps everything it knew when it made the PR. If the chat is busy, the request waits in its queue. It runs once per head commit, so its own push does not trigger it again. The chips are checked every 45 seconds while that chat is open.

## Tools for HTTP models

DeepSeek, OpenRouter and other HTTP connections get the same kind of reach as Claude Code, through Alter:

- `run_command` runs a shell command in the chat's working folder (five minutes by default, one hour for `--watch` or `gh run watch`, with `timeout_seconds` available up to one hour). The composer shows output volume during the run. **Stop** or **Send now** cancels the command. Alter keeps the last 12,000 characters of each output stream. In Auto mode it runs without asking, like Claude Code's auto mode, except for risky or outward actions: `rm -r`/`rm -f`, `sudo`, `git push`, `git reset --hard`, `git clean -f`, `git rebase`, `--force`, deleting branches or stashes, `gh pr merge/close/comment/review/create`, `gh issue` writes, `gh api -X POST/PUT/PATCH/DELETE`, dropping tables or sites, `bench reinstall/restore`, `kill -9`/`pkill`, `curl … | sh`, publishing packages. Those, and every command in Ask first, show an inline card: Allow once, Always allow in this chat (remembered across restarts), Deny.
- `write_file` and `edit_file` also run without asking in Auto mode; in Ask first they show the diff card first.
- `edit_file` changes part of a file by exact replacement. The card shows the diff before anything is written, and a text that is missing or matches more than once is refused so the model reads the file again. `write_file` is for new files and full rewrites.
- `ask_user` shows a question card with up to four options and a free text answer, and the model waits for it. Plan steps that need you become questions instead of "blocked".
- `use_skill` loads skills added in Alter and every skill in `~/.claude/skills` (frappe-debugging, frappe-pr-review and the rest), with the skill's folder so its scripts resolve.
- The system prompt says the work is Frappe, to load frappe-debugging for anything on a local bench, and to log in with `bench browse --sid` rather than asking for a password.
