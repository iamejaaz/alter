# Chat

At the default text size the 40-pixel navigation rail and 272-pixel chat list use 312 pixels together. Drag the right edge of the chat list to resize it between 220 and 440 pixels. Alter remembers the width on this device. On smaller windows, the panels temporarily narrow to keep the message box usable. Focus a divider and press the arrow keys to resize it, or press Enter to reset it. Chat rows keep the same width whether scrollbars float over the list or take up space. Click the folder name with the × in the header to detach it. You can also select the chat title to detach or change its folder or project. Detaching clears the remembered folder for new chats and leaves files on disk. On wider windows the header shows the working folder when it differs from the sidebar project or the sidebar is hidden. The globe button (**Browser**) opens the agent browser alongside the conversation. Drag the left edge of Browser or Preview to change its width. Each panel remembers its width. You can also focus the divider and use the arrow keys. Double-click it or press Enter to reset. A split view below 1,024 pixels folds away the sidebar until you close the panel. Export is in the command palette (⌘K on Mac).

Open **Settings → Connections** to see whether Claude Code and Codex are installed and signed in. Select a provider to install it, locate a different executable or sign in. The status refreshes when you return to Alter. It reflects the local CLI login, which may differ from a desktop account.

The model name opens connection, model, reasoning and context details. After a reply from Claude Code or Codex, the percentage beside the model name shows how full the context is. It changes color from 80%. The menu shows the tokens. On an API connection they come from the last request when the server reports them, and a number with **~** is an estimate. For Claude Code the menu also shows **Cost**: what Claude Code says this chat would cost at API prices. With a Claude plan you do not pay that amount. A chat from an older version of Alter starts to count at its next reply. Subagents are included. Open it with Enter to focus the first selector, or click and use Tab to reach it. The **+** menu contains attachments and scheduling. Type `/` for commands or `@` for files, chats, projects and Claude Code sessions.

When Claude's safety check flags a message, Claude can move the chat to another model by itself. Alter then shows which model stopped and which one answers now, and the model name changes with it. You can go back to the earlier model or keep the new one. Only this chat changes, not the model for new chats. When Codex answers one message with another model, a notice says so and the chat keeps your model.

Wide tables keep their horizontal position as a reply streams. Tab to a table and use the left and right arrow keys to scroll. Timings and percentages stay together while longer descriptions wrap. **Copy table** copies all rows and columns as tab-separated text for spreadsheets.

Prices such as $5 and names such as $HOME stay readable, also in bold or as a link. Write inline equations like `$x^2$` with no space inside either dollar sign. Use `$$` on both sides for display math.

Point at a GitHub pull request or issue link in an answer, or move to it with Tab, to see a small card with its title, state, author and age. Pull requests also show changed lines and the check result. Press Escape, scroll or move away to close it. Alter asks GitHub through your `gh` sign in only when you point at a link, and keeps each answer for five minutes. Other links show their full address when you point at them.

A web image in an answer shows as a link with its description. Click it to open the picture in your browser.

Long chats open at the latest 80 entries. Choose **Show earlier messages** at the top to load another page without losing your place. When Find in chat shows an old part of a long chat, also after you close it or go to another chat and come back, **Show later messages** loads the next page below it. Find in chat searches the full transcript and draws only the messages around the match you are on. In a very long chat, a **+** after the total means it is still counting. Search opens with the chats that need you, then recent ones with their folder and pull request, then a few actions. Press the left and right arrow keys, or choose a tab, to see only chats, projects, routines or actions. It lists matching titles at once and matching messages a moment after you stop typing. A chat also matches when some of your words are in its title and the others in one of its messages, and accents do not matter. The chats you used last come first, archived ones last. Before you type, a routine shows only runs that need your input, or else its newest unread run. Type to find every run, each with its time. A matching message opens the chat with Find in chat filled in: your words when they stand together in the chat, else the longest of them that is there. Screen readers can move from message to message by heading: **You** for yours and **Alter** or the session’s name for answers. Returning to the bottom restores the compact view. Paging only changes what is drawn on screen.

When you scroll up to read an earlier part of a reply, use the down arrow above the message box to return to the latest message.

Switching between Codex and Claude Code in one chat keeps each provider's own session. Alter sends the messages the provider missed and recent tool results, up to 60,000 bytes. When space is tight, Alter keeps the original request, recent exchanges and excerpts that match words in your new question. It leaves your new message intact. The full conversation stays in the chat.

When you switch a chat between Claude Code and Codex, open **Review chat text to include** to see the excerpt for your current draft. It can change if you edit the draft or receive another reply. Alter shows whether the destination will resume a session, which draft files will go with your next message and which earlier files you may need to attach again. When you switch to an API connection, the whole chat goes there, with the text of earlier files and PDFs. The window names them. Pictures are not sent again. Limits come from the last reading for the selected profile. **Cancel** keeps your current connection and retry schedule. **Switch connection** cancels a pending automatic retry. Reaching a limit alone never switches providers.

A nearly full Claude Code or Codex session stays the same session. The provider compacts it when it needs room. Earlier attachments, hidden prompts and private peer messages stay out of the excerpt. Reattach any files a new session needs.

The composer grows as you type, up to 200 pixels. You can keep typing after a file path without opening the command menu.

To continue an older conversation from the Claude Code or Codex app or terminal, open the command palette (Cmd K) and choose **Import Claude Code or Codex chats…**. The start screen shows the same choice while you have no chats. Pick one or more of the 200 newest conversations of each agent. Alter shows the last 200 messages of each, without tool activity, and your next message continues from a copy that keeps the whole session. Alter only reads the original, so you can still use it in its own app. A chat that is already in Alter is marked **In Alter**. If the folder of a conversation is gone, or you have no connection for its agent, the chat continues from its text only. Script runs, subagents and conversations that Codex has compressed (`.jsonl.zst`) are not listed.

Press the up arrow in an empty message box to bring back your last message in this chat, and again for older ones. The down arrow goes back towards the empty box. Once you change the text or move the cursor, the arrows move the cursor as usual.

In a new chat, press `⌘Enter` on Mac or `Ctrl+Enter` on Windows and Linux to start the task in the background. You stay on an empty new chat with the same project, folder and model, so you can start the next task at once. The started chats show in the chat list. In a chat that already has messages, these keys send as usual. While a task runs they do the other one of **Send** and **Queue**.

Unsent text is saved on this device and comes back after a reload or restart, including new chat drafts for each project. A new chat draft also keeps the connection, model, reasoning and speed you chose for it. **New chat** started from a project chat brings along a draft that has no project yet, unless that project already has its own draft. When you delete a project, its draft moves to **New chat** without a project, or to the messages set aside if there is already one. If you were editing an earlier message, the edit opens again, and **Cancel** brings back your original draft. Images, text files, long pastes, copied files and attached folders come back too, with up to 2 million characters of text in all drafts together. If a file could not be kept, Alter names it so you can attach it again. A quote you reply to comes back with the draft. If projects share a name, the project menu and **Move to project** show the folder too. Editing a project's folder updates a new chat started from its **+** button. Existing chats keep their own working folders.

When you send a follow-up during a Claude or Codex run, Alter starts saving it immediately. If the window reloads before the agent confirms receipt, Alter checks the original run for confirmation and avoids sending the same instruction twice.

## Set a message aside

Press `⌘S` (`Ctrl+S` on Windows and Linux) in the message field to put away what you were writing, with its attachments and quote, and ask something else first. Press it again in an empty field to bring the message back, in any chat. When more than one is set aside, a list opens. The command palette has the same two actions. A message set aside stays after a restart, and Alter keeps up to 50. When a message cannot be saved, it stays in the field. Bringing one back while you are writing sets the current text aside first. While you edit an earlier message, send or cancel the edit first.

## Start from a link

On Mac, a link like `alter://new?prompt=Review%20my%20last%20commit` opens Alter with a ready message, for example from a note or a web page. Alter first shows the whole text and says that it came from a link. If another window is open in Alter, the message waits until you close it. **Use as draft** puts it in a new chat with no folder, in your usual mode, and you send it yourself. A link can never send, and it cannot choose a folder, a mode or a model. An optional `source` in the link is shown as a claim, because Alter cannot check it. Hidden characters are removed, and text over 20,000 characters is refused. A message you had started in a new chat is set aside first. Windows and Linux do not open these links yet.

## Mentions

Type `@` at the start of a message or after a space, then part of a name. Use the arrow keys and Enter or Tab to pick, and Escape to close the list. It stays closed while you finish that word.

- **Files** and folders come from the chat's folder. Alter puts the path in your message. In a Git project the list leaves out ignored files. In other folders it leaves out hidden files, `node_modules`, `target`, Python's compiled files and what is inside a virtual environment. The list stops at 100,000 files.
- **Chats** adds the title to your message and attaches the text of that chat, so any model can read it. A long chat is shortened to about 60,000 bytes and the attachment says **Part of this chat**. Tool output, hidden prompts and messages with Claude Code sessions stay out. Remove the attachment to send only the title.
- **Projects** adds the path of the project folder.
- **Claude Code sessions** running on this computer. Inside a message, picking one adds its title and attaches the latest part of its text, the same way as a chat. When `@` is the first character, picking one links this chat to that session instead. See [Handoff and sessions](#handoff-and-sessions).

Chats, sessions and projects whose name starts with what you typed come before the files.

## Charts and diagrams

Ask for a chart, a diagram or a sketch and the answer shows it as a picture in the reply. It follows the light and dark theme. **Show code** opens its source, and **Open large** shows it over the whole window. The model writes the picture as SVG in a code block. Alter draws it as an image, so nothing in it can run, open a link or load from the web. A drawing that is not finished, is longer than 200,000 characters or repeats its parts very many times stays as code. Mermaid blocks stay as code too.

## Text size and navigation

In a confirmation dialog, Tab and Shift+Tab switch between the two buttons. Enter activates the focused button and Escape cancels.

On Windows and Linux, press `Ctrl+N` to start a new chat and `Ctrl+\` to toggle the sidebar. On Mac, use `⌘N` and `⌘\`, and `⌘,` to open Settings.

**Settings → Shortcuts** lists every shortcut. Select the keys of an action and press new ones to change it. Backspace removes a shortcut, Escape cancels, and **Reset** brings the first keys back. Alter refuses keys that another action or typing needs. The changes stay on this device. The command palette has **Keyboard shortcuts** too. `` ⌃` `` (`` Ctrl+` `` on Windows and Linux) opens the terminal of the chat's folder. **Open the Browser pane** has no keys until you choose them. **Cmd K** has both, and the settings page of each plugin.

In **Settings → General → Theme**, choose System, Light or Dark. System follows your computer.

In **Settings → General → Text size**, choose Compact, Default, Large or Extra large. On Mac, press **⌘ +** or **⌘ −** to adjust and **⌘ 0** to reset. Use Ctrl on Windows and Linux. Alter saves the size on this device. At Default, messages and chat titles use 14px type, project labels use 13px and progress details use 12px. The rail keeps the same button targets at every size. Drafts resize as you change the text size or open a split view.

The left rail keeps the sidebar toggle, New chat, chat search, Routines, command palette and Settings available when the chat list is hidden. The rail stays visible in Routines, Skills and Settings. The top arrow or Escape returns to the chat you were reading. Hover or focus an icon for its label. Hiding the list preserves the scroll position. The search icon on the rail finds chats by title, and by the text of their messages, with the matching line shown beside the chat. A chat whose full title you typed comes first, under **Best match**. Use Tab or Shift Tab to move within the command palette. Press Escape to close it. The command palette also opens Usage and memory, creates a project, and pins, renames, archives or deletes the open chat. Pressing the same shortcut again closes either window.

Code is coloured when the block names its language. Long code blocks show the first 15 lines. Use **Show more** to expand the block and **Show less** to collapse it again. Use the **Preview** and **Code** tabs to switch views. The copy icon beside the close button copies the source in either view. Scripts written in the previewed page run inside its own closed frame. They cannot reach Alter or your files. A preview cannot load anything from the network, so files from a web address are left out. What a page saves in the browser is gone when you switch to **Code** or close the preview. Links inside the page work, links to other pages do nothing.

Hover over a message or use Tab to focus a message action to see the local time. Point at the time for the full date. Older messages without a saved time stay blank. Hover over a message to copy its text. The copy icon sits beside the pencil on your messages. Code blocks have their own copy icon for the full snippet, including collapsed lines. A checkmark confirms the copy.

Hover over a sent message or use Tab to reach the pencil button. Choose **Edit message** to bring its text and attachments back into the composer. Sending the edit replaces that message and everything after it. Cancel keeps the conversation intact. Sending or cancelling the edit restores your unsent draft, including its attachments and quote. You can switch chats and return to an edit.

When files changed since that message, tick **Also put back … files changed since then** to return them to how they were before it. The box starts empty and lists the files first. Files that you or another chat changed too stay as they are, and so do files the chat changed in another folder. See [Review and undo a turn](#review-and-undo-a-turn) for what is covered. If the files cannot be put back, Alter does not send the message, and your earlier messages and the edit stay.

After an edit or a retry, Claude Code and Codex continue from their own session as it was before that message, with the files they read and the results they saw. When that point is no longer there, for example because the session was compacted since, or the last turn before it was stopped, Alter starts a new session with the saved conversation.

Hover over the last answer and choose **Retry answer** to ask the same question again. The new answer replaces the old one. If the retry fails or you stop it before it writes any text or reads a follow-up, the old answer comes back, also when Alter was quit in between. Files the old answer changed stay changed. To put them back, edit your message instead, or use **Work → Undo**.

## Navigate chats

Use **Cmd P** to switch chats. Chats waiting for your input appear first. Type to filter, then use the arrow keys and Enter. It lists only a few actions. When nothing matches, **Search all commands** opens **Cmd K** with the same words. Returning to a chat restores your reading position while Alter is open.

Press `Ctrl+Tab` and `Ctrl+Shift+Tab` for the next and previous chat in the sidebar, and `⌘1` to `⌘9` (`Ctrl+1` to `Ctrl+9`) for the first nine. They follow the list as you see it, also when it is hidden, and leave out folded groups.

Press `⌥↑` and `⌥↓` (`Alt+↑` and `Alt+↓`) to go to your previous and next message in a long chat, when the message field is empty or not in use. Older messages load as you go, and after your last message it goes to the end.

Use **Cmd F** to find text in the current chat. Enter moves forward, Shift Enter moves back and Escape closes search. **Cmd K** opens commands, including Export. On Windows and Linux, use Ctrl in place of Cmd.

## Modes

The mode menu sits beside the attachment button below the message field. Each chat keeps its own mode, also after a restart, so one chat can be on Auto while another asks first. A change applies from that chat's next turn and leaves other chats alone. In a new chat, before its first message, the menu also sets the default for later new chats. Handoffs, side chats and worktree chats start with the mode of the chat they came from. Chats from before this setting keep the mode that was in use. On an API connection, choosing any other mode while an Auto turn runs makes that turn ask first from its next step, so the next command waits until you approve it. Any other change waits for the next turn. A routine keeps its own mode.

| Mode | HTTP connections | Claude Code | Codex |
| --- | --- | --- | --- |
| Auto | File, web and browser tools run freely | `--permission-mode bypassPermissions`. Claude can still request approval. Alter shows the command and highlights common file deletion commands. Profiling instructions ask for fresh output folders to avoid unnecessary cleanup | approval `never`, full access |
| Accept edits | Like Ask first, but edits and new files inside the chat folder run without a card | `--permission-mode default`, Alter approves the edit cards for files inside the chat folder | approval `untrusted`, workspace write, Alter approves the same edits |
| Ask first | Reads inside the chat folder run, everything else shows a card | `--permission-mode default`. Every edit shows a card, and so does every command that can change something. Claude Code runs commands it knows only read or print, such as `ls` and `echo`, and commands your own Claude Code rules allow | approval `untrusted`. Codex runs commands it knows only read without a card, workspace write |
| Plan | Reads files and searches inside the chat folder, and may ask you a question. Other files, web searches and web pages show a card, as in Ask first. No commands, no changes. A model without tool support plans from the conversation | `--permission-mode plan` | read only |
| Chat only | No tools | No tools | read only |

Accept edits still shows a card for commands, web and app tools, files outside the chat folder, deleted files on Codex, and files that can run or grant something by themselves, such as `.git`, `.claude`, `.codex`, `.vscode`, `.husky`, `.mcp.json`, `.envrc`, `.github`, `.gitlab-ci.yml`, `.circleci` and shell startup files. A link that leads out of the folder shows a card. A chat without a folder asks for every edit. So does a chat whose folder is your home folder, or a folder inside `.claude`, `.codex` or another one from this list, except worktrees there.

The composer offers Auto, Accept edits, Ask first and Chat only. Choose Plan from the command palette or type `/plan` for a planning session. Plan stays visible while selected. When you select **Start** on Claude Code's plan, the chat leaves Plan and moves to Ask first, or to Accept edits once you choose **Allow all edits** on an edit card. Later turns use that mode. Codex uses a read-only sandbox for both modes. Plan asks it to inspect relevant files and suggest steps. Chat only asks it to answer from the conversation. Both omit Alter’s browser and connector servers for Codex.

Slash commands `/auto`, `/edits`, `/ask`, `/plan`, `/chat` switch the mode of the open chat, or the default when no chat is open.

The first time a Claude Code chat uses a folder that has its own `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`, `.claude/skills`, `.claude/commands`, `.claude/agents`, `.claude/workflows` or `.claude/scheduled_tasks.json`, Alter asks whether to trust that folder. Until you choose **Trust folder**, chats there use only your own Claude Code settings, so the folder's hooks, permission rules, MCP servers, skills, commands and agents stay off in every mode. Its `CLAUDE.md` and rules are left out too. If you choose **Not now**, the chat says that the folder's settings are off. Select **Trust folder** there to be asked again. The slash menu marks that folder's skills as off until then. Trusted folders are remembered. Trust covers subfolders and the worktrees Alter creates from that folder. A message from your phone never waits for this question: until you trust the folder on your computer, it runs with your own settings only. Codex chats ask the same question for a folder with its own `.codex` folder. Without trust, Codex leaves out that folder's settings, rules, MCP servers and `AGENTS.md`.

## Permission and question cards

In Ask first mode a Claude Code or Codex turn pauses and shows a card above the composer:

- **Permission card:** the tool and its input (a file edit shows a red and green diff with long unchanged parts folded, and a new or deleted file is named as such; when a path goes through a link, the card also shows the file that will really change), with Allow once, rule buttons the CLI suggested (for the rest of the session), and Deny. A line above the buttons says what **Always allow** covers. On Codex that is only the exact command or file on the card. **Allow all edits** on a Codex card accepts the same edits as Accept edits does, until you switch that chat to Ask first again. Deny ends that action with a message to the model. **⌘⇧↩** allows once and **⌘⇧⌫** denies the first card (Ctrl on Windows and Linux). Commands that delete files and force pushes need a click. A force push has no **Always allow**. A plan is shown formatted. Its buttons stay in view while you scroll: Start, **Ask for changes** to send notes back, and Reject.
- **Question card:** one question at a time, with the options the model offered and a free text box. You can also type the answer to a single question in the message box. The button there then says **Answer**. Text that was already in the box when the question came is not an answer. It is sent as a normal message, unless you clear it or replace all of it. With more than one question, nothing is sent until you select **Send answers**. Skip skips only that question. Skipping all answers nothing and the model continues. The question and your answer stay in the chat’s steps.

- **A question from Codex while it goes on working:** the choices appear above the message box. Select one to send it, type your own reply, or select **×**. Nothing waits for you. If you are on another chat, the chat is marked in the sidebar and Alter sends a notification.

HTTP models (OpenRouter, DeepSeek and the rest) use the same inline cards above the composer for file writes, and in Ask first for every tool except reading, listing and searching inside the chat folder. A link that leads out of the folder shows a card. A change outside the folder shows it before Alter opens the file. **Always allow in this chat** stops asking for that tool in that chat, also after a restart, until you switch that chat to Ask first again. Risky commands still ask every time and their card has no Always allow. A chat waiting on a card shows as unread and sends a notification when you are looking elsewhere.

Cards appear in any mode when the model asks a question. In Chat only mode Alter omits its browser and connector servers for both local agents. Claude Code starts with built-in tools disabled. Codex retains its read-only sandbox.

If you are on another chat when a card appears, that chat is marked unread and Alter sends a notification. Click a notification to open its chat. **Settings, General, Notification sound** adds a sound; it starts off.

## Reading messages

Questions and replies use the same text size and line spacing. Headings have extra space above them. Hovering shows actions and timestamps without shifting the next message.

## Quoted replies

Select text in an answer to start a side chat. The reply preview fits on one line. Hover over it to read the full quote, or select **×** to remove it. If you remove the quote and leave the side chat empty, it disappears from the sidebar. A side chat with text or files in its draft stays after a restart, with its quote. One with only a quote stays while Alter is open.

## Titles and suggested messages

A new chat gets a short title from its first message. Claude Code chats use Haiku and Codex chats use a small Codex model with no tools and no saved session. When Codex offers no small model, or your Codex config names its own provider, the first words of the message stay as the title.

When a chat has moved on to something else, choose **New title** in its row menu or in the command palette. Alter writes one from your first and latest messages, with one short request on the chat's own connection. **Undo** brings the old title back. A chat with a title you asked for or typed keeps it.

An empty chat offers three first messages. In a folder without Git they are about its files instead of code. **Summarize the folder I attach** starts the summary as soon as you pick the folder.

After a reply that asks or offers something, Alter can suggest your next message in the empty message field. Press **Tab** to accept it. It suggests nothing after you stop an answer. Each suggestion is one short request on the chat's own connection.

## Side questions

Type `/btw` and a question to ask something about this chat without disturbing it. The answer appears in a card above the message box, also while a task runs. The task keeps running and its conversation does not change.

- The answer knows the whole chat. Claude Code and Codex get a copy of the session as it is at that moment. Other connections get the messages.
- A side question can only read. Claude Code can read and search files in the chat's folder. Codex can read the chat's folder, except on Windows and in the home folder. On an API connection it depends on the mode of the chat: in Auto it can read files and the web, in Accept edits and Plan it can read only the chat's folder, and in Ask first it has no tools. In Chat only it uses no tools. It never asks for permission. It cannot open an attached file or folder that the agent reads by its path.
- **Add to chat** puts the answer in the message box as a quote. Nothing is sent until you send it.
- **Open** turns it into its own chat in the sidebar, where you can ask more. It stays read only.
- **×** closes the card and stops an answer that is still being written. The question and answer stay under **Archived**. Deleting the main chat does the same.
- If it fails, **Try again** asks once more with the messages of the chat.

Each side question is a separate request and counts towards your usage.

## Goals

In a Claude Code or Codex chat, type `/goal` and what must be true when the work is done, for example `/goal every test passes`. The agent keeps going, turn after turn, until it reports that the goal is met. **Stop** works at any time.

**Work** shows the goal with **Pause**, **Resume** and **Clear**. The command palette has the same actions, and you can type `/goal pause`, `/goal resume`, `/goal clear`, or `/goal` alone to see the current goal.

- A goal needs **Auto**, **Accept edits** or **Ask first**. It never changes the mode, so permission questions still wait for you.
- A goal can use a lot of your plan, because the agent works without waiting for you between turns.
- Codex: pausing, stopping or an error pauses the goal. Other messages are normal messages, and only **Resume** continues the goal, in **Work** or under the answer that stopped or failed.
- Claude Code: Claude checks the goal after each answer. It has no pause of its own, so Pause stops the turn, and your next message works toward the goal again until you clear it. After several failed checks in a row, or when the check itself fails, Claude Code stops by itself and the goal stays open. Use **Resume** to go on. When Claude finds that the goal cannot be met, Work shows **Cannot be met**. Work shows **Ended** when Alter cannot read how the check ended.
- A goal sent while the agent works waits for the running turn. Goals have up to 4,000 characters.

## Fork a chat

Hover over an answer and select **Fork from here** to continue from that point in a new chat. It has the same folder, connection and model, and the original chat stays as it is. Both chats work on the same files, so a fork does not undo changes.

A fork from the last answer keeps the full Claude Code or Codex session, as long as you send its first message before the original chat goes on. A fork from an earlier answer gets the text of the messages up to there, shortened when they are long.

## Interrupt and queue

- **Send or Queue:** while a task runs, the message field shows both. **Send** gives the message to the agent now. **Queue** keeps it for after the task. **Enter** sends and **⌘ Enter** (Ctrl+Enter on Windows and Linux) queues. To swap them, choose **Settings → General → Messages during a task**. When the agent cannot take the message now, only **Queue** is shown. In a narrow message field, only the one that Enter uses is shown. The other is in the **+** menu and keeps its shortcut. You can still send messages now while others are queued.
- **Enter** or **Send** sends text directly to a running Claude Code or Codex chat without stopping its work. You can send several messages in a row: each one reaches the agent in order during the same task, as soon as it has read the one before. A foreground command may need to finish before the model responds. If delivery is unconfirmed, check the reply before resending. **Edit** moves the text back to the message box. Alter does not repeat it automatically.
- **On an API connection**, a message you send while a task runs waits in the chat and shows **Will be read after the current step**. The model reads it before its next request, in the same task. A message with an image, a skill command or an automatic PR fix waits for the end of the task, and so does every message sent after you changed the connection, model, mode or reasoning. So does every message behind it. A message that arrives while the model writes its last answer starts the next turn.
- **Queue** saves a follow-up when the provider cannot take it yet, including during startup, for attachments, after a change of model, reasoning, speed or mode, or when a message the agent could not take is already queued. The current task keeps running. The queued message goes next, including after a reload. If its connection was removed, choose a replacement in that chat before delivery.
- **Interrupt and send** is unavailable while background tasks run or for an automatic PR fix. Otherwise it interrupts the current task and delivers the first queued message. After an interruption, Alter resumes the same Claude session in a fresh process so late events from stopped agents cannot finish the new message. Remove a queued message with ×.
- **Stop** or **Esc** in the composer stops the turn, dismisses pending questions and pauses the queue. The part already written stays, marked as stopped, with **Resume**. Select **Resume queue** when you're ready or remove individual messages with ×.
- **A task that fails** keeps its queued messages waiting until you select **Resume queue**. It shows the reason after the last part of its answer, with **Resume**. When nothing was written yet, the reason is under your message, with **Retry**. An error from Claude Code is shown once, as the reason, and not as an answer. When Claude Code cannot connect, the reason says to check your internet connection, VPN or proxy.

## Long jobs

A chat keeps running when you switch to another chat or hide the window. Alter tracks individual Claude research agents as well as the background task list so an early answer can arrive before both reports.

A command that Claude Code runs in the background, such as a development server, does not hold the turn. The turn ends with Claude's answer, queued messages go out, and **Work** keeps the command under **Running**, where **Stop** ends it. When the command ends by itself, Claude can go on in the same chat. The command also stops when you stop or interrupt a later turn, when a later turn fails, and when Claude Code has to start again, for example after you change the model, mode or folder of the chat.

Codex commands do not outlive the turn. When Codex leaves one running, such as a development server, Alter stops it as the turn ends and names it above the message box. Start the server in a terminal under **Work** to keep it running.

Claude Code can also start working by itself after its turn ended, for example when a job it scheduled is due. The chat then runs like any other turn: text and steps appear as they arrive, approvals wait for you, Stop works, and the result is saved to that chat even when another chat is open. It uses the mode the chat had in its last turn. Alter closes a quiet Claude Code process after 30 minutes, or earlier when more than four are open, but not while one of its commands still runs. A job scheduled for later than that does not run. If that work fails or reaches a usage limit, the chat says so, Alter notifies you, and a limit continues after its reset like in any other turn.

- The composer shows the current action, step count and elapsed time. It flags a minute without a visible update and distinguishes questions and approvals from active work.
- Reloading the window reconnects to the same Claude Code or Codex run while Alter is open, also when you changed the model, connection or folder for the next turn. When a long run has more events than Alter can replay, Alter keeps the saved steps and follow-ups and merges them with the recent events. Steps that happened while disconnected may still be missing if they were never saved and are too old to replay. Quitting the app ends the process. On restart, Alter can ask the provider to continue, up to three restarts in a row, if it recorded an interruption and the connection, model, folder and mode still match. It skips automatic recovery after Stop or a pending approval. If you see an unconfirmed reply, check the last steps before retrying.
- The panel icon at the top right toggles **Work**. Sending or scheduling the first message keeps Work closed unless you opened it in the draft. Select a section heading to collapse or expand it. Alter remembers each section for this chat. Each chat remembers whether you closed it. Until you choose, Work opens by itself only on a wide window and only for a chat with tasks, pull requests or turns you can undo. Select a command or agent for its latest step or result. An opened agent also lists what it did and said, newest last, up to 150 entries. Stop targets just that running task. Drag the left edge to resize. Use **×** beside a finished task to remove it, or **Clear** beside Completed, Failed or Stopped to clear that group. Running tasks and chat messages stay intact. Each chat keeps its latest task list across restarts until the next turn. Cleared results stay hidden. An interrupted job is marked stopped unless Alter reconnects to it. A command that still runs stays in the list for the next turn.
- A dot marks a running chat in the sidebar. Open the chat to see its current step and time. Opening a chat from anywhere brings its row into view. Press F2 on a chat to rename it. Use arrow keys in the chat menu and Escape to close it.
- Progress messages stay in the chat when the next command runs. Work groups agents by status. Select **Show steps** during a run or the step count after completion to inspect activity, oldest first. During a run the list opens at the newest step and follows new ones unless you scroll up. The live status at the end of the chat tracks the current action. While you read further up, the button that jumps to the end has a dot, and its label shows the current action. Preparing a tool call or receiving output can update that status without adding a step. The list remains available after completion. Select **Show earlier steps** at the top for another 50 entries.
- A step with an arrow opens to show what the command or tool returned, or the changed lines of an edit. Alter keeps the start and end of a long output, up to about 6,000 characters. It saves the output with the chat, on this computer only, and drops the oldest once a chat holds about 120,000 characters. Output of Claude Code and Codex steps is not sent to another provider when you switch.
- **Settings → General → Agent activity** sets how steps and thinking look in every chat: **Folded** (the default), **Always open** or **Answers only**. The live status and approval cards show in every setting.
- **Thinking** above an answer opens the thinking text the model shares. In a longer task the thoughts sit between the steps and are not counted as steps. Alter asks Claude Code for readable summaries. Codex shares them when its own settings allow it, and API models when they send reasoning text or start their answer with it between `<think>` tags. Some models share nothing. Thoughts stay in this chat. Alter never sends them to another model. DeepSeek is the one that gets its own thinking back in chats with tools, because its API asks for it. When such a chat has answers from another model, or from before 0.2.101, DeepSeek answers without thinking there until the chat is compacted.
- Steps from connectors read as `<connector>: <tool>`. Browser steps read as plain actions: open, click, type, screenshot, read the page.
- When it finishes and you are not looking at that chat, the chat is marked unread, and if it ran for 20 seconds or more Alter sends a notification with how long it took. A scheduled message or an automatic continue that fails or reaches a usage limit always sends one. Click the notification to open the chat. Mute a chat from its row menu to stop the notification.

## Image attachments

Send becomes available when the file finishes loading. Other chats remain available while you wait. An attached image travels with its caption, including on a queued send, edit or retry. On an API connection the model sees an image only in the message it came with. Later messages tell it that the image is no longer visible, so attach it again when you ask about it. If Alter cannot load a saved image, it asks you to reattach it. Earlier images remain visible in the chat, but follow-up requests send the earlier message text without resending its image. Attach the image again when you want the model to inspect it in a later turn.

## Long runs

The sidebar shows when a chat needs approval or an answer. Collapsed groups show **Needs input**. A dot on the search icon in the rail means another chat is waiting for you, also when the sidebar is hidden. Open the search to see that chat first. A stopped or failed chat no longer sends a success notification. Stop also works while Alter prepares a Claude or Codex connection.

The task count includes independent jobs. A foreground command inside a Claude agent appears as a step on that agent. If the command checks the system load in a loop before a benchmark, Alter shows what the agent is waiting for.

When Claude Code or Codex stops at a confirmed five-hour limit with a reset time, Alter schedules one attempt to continue the task in the same chat. Claude Code can report the reset time separately from the final limit message. Alter uses that time when Claude confirms a five-hour rejection. If the computer sleeps through the reset, Alter checks again when it wakes. Keep Alter running or reopen it within 24 hours of the reset. You can cancel the scheduled message with **×**. Sending a new request or changing the connection, model or working folder cancels the retry. Changing the permission mode of this chat pauses the retry until you switch back within those 24 hours. Other chats can stay active.

If Claude reaches the five-hour limit before confirming a follow-up, Alter keeps the message visible. The retry continues the last confirmed task without resending that message. If the follow-up changes or stops the original task, cancel the retry and send your revised instructions. Editing or dismissing the unconfirmed message also cancels the pending retry.

Queued work waits while the provider is at its limit, also when only one model, such as Opus, is at its limit. A successful continuation releases it. The chat labels automatic and manual retries. Changing the selected login profile cancels a pending retry. Alter uses the provider’s time zone when it gives one.

If the provider immediately confirms the same five-hour limit and moves its reset by up to two minutes, Alter waits for the corrected time and tries once more. If the task did some work after a retry and then reaches a later limit, Alter plans another retry for the new reset time, so a long task can go on through several limits. If the provider gives no reliable time or the limit comes back without any progress, use **Resume task** or **Retry** once you have capacity. Alter won't automatically retry routines or messages between agents.

When Claude Code loses the connection to Claude, it tries again by itself for about three minutes. If the connection stays away longer, the task stops and Alter continues it by itself. Alter waits one minute, then checks whether Claude can be reached, and sends “Continue from where you stopped.” only when it can. If the connection drops again before the task did any work, Alter waits 5 minutes and then 15 minutes. After three tries like that, the task waits until you continue it yourself. A new message, a change of the connection, model or folder, or **×** cancels it, and so does more than a day without a connection. Changing the permission mode pauses it until you switch back. Messages in the queue wait until the task is done. Auto-fix waits too and goes on after the task. An Auto-fix pass that loses the connection is tried again at its own times. Routines and messages between agents do not continue by themselves.

Settings → General → **Continue after a usage limit** sets which limits continue by themselves: **Off**, **5-hour limit** (the default) or **5-hour and weekly limits**. A weekly retry follows the same rules, waits up to eight days and survives a restart. Turning the setting off cancels retries that are already planned. When a weekly limit does not continue by itself, the chat offers a button with the reset time instead, such as **Continue Mon, 4 Jan at 9:01 AM**. Nothing is sent until you select it.

**Interrupt and send** targets the original running task even if you have selected another provider for the next message. A late interrupt cannot stop a newer Claude task.

When Codex reports a retry, the chat shows **Codex is reconnecting**. A temporary rate limit can interrupt a request even when a subscription still has time left. Only a confirmed subscription limit with a reset time can schedule a continuation.

After 15 minutes without a progress update in the open Claude Code or Codex chat, Alter checks the local run every minute. **Check status** checks again immediately. After 15 minutes of silence, Alter also asks the running Claude Code or Codex process for status without sending a chat message. A response confirms the process can answer, even if the model or a tool is still busy. After 30 seconds without a response, review the last steps before deciding whether to stop. A late response or new progress clears the warning. Alter never stops or repeats work just because it is quiet. While a background task runs or a question needs your answer, its controls stay visible instead.

The live status sits in the chat under the last step. It names the current action, such as the command’s own description or “Reading api.ts”, with moving dots and the elapsed time. While Claude Code thinks, it shows the thought it is on when Claude shares one. Open **Work** to see task details. The timer shows total elapsed time. Alter asks agents to batch file searches. If Claude exits while another process keeps its output open, the chat reports the interruption so you can resume. Expand the activity summary in chat to see the individual steps and command excerpts.

When a task is interrupted by a restart, pending messages wait for **Resume queue**. A scheduled usage retry still releases the queue when it succeeds.

If Alter quits or restarts during a task on an API connection, the task goes on by itself when Alter opens again, as a Claude Code task does. Alter first tells the model to check a step that may already have run. The task waits for you instead when it was waiting for your approval, when messages are queued, when you changed the connection, model or folder, when it was a routine or a retried answer, or after three restarts in a row without any answer or step. Partial replies stay in the chat. Check the last steps before continuing. When a tool needs a login, check that service first. Alter checks the selected local profile before asking you to sign in to the model again.

A turn has no step or time limit, for Claude Code, Codex and HTTP models alike. It runs until the model is done or you press Stop. Long HTTP model runs may take many tool steps, but they are supported; the UI does not require switching to Claude Code. For HTTP models Alter also:

- summarizes the earlier steps when the context fills and goes on with the same task. See [Compact](#compact)
- keeps up to 30,000 characters of each tool result, the start and the end, and tells the model how much was cut
- runs repeated status checks again so changes on a remote server are visible. When the same call gives the same result four times, it asks the model for another approach
- tells the model when it asks for a tool that does not exist, so the task goes on
- continues a response cut off at the output limit up to three times
- retries a request that hits a rate limit, a provider error or a dropped connection. It waits 2, 5, 15 and 30 seconds, then 60 seconds each time, up to ten tries in about six minutes. If the provider asks for a longer wait, Alter waits that long, up to ten minutes for each try. Payment and quota errors without a wait time get three tries. A server on this computer that is not running gets two. When your internet connection comes back, Alter tries again at once. The chat shows the time of the next try, and **Stop** ends the wait at once
- follows up on a promised action up to three times, and on an unfinished plan or an empty reply once. A question or request for permission waits for your answer. **Resume** appears if progress stalls again.
- keeps partial text when a response is interrupted and asks the model to go on from there. Incomplete tool calls are discarded. After a failure, **Resume** keeps the prior steps and results in the chat. **Retry** resends a request that failed before any work appeared.

On a Mac, Alter keeps the computer awake during active work, even if the display turns off or you close the window. It checks every 15 seconds and restores sleep protection if needed. Closing the lid, choosing Sleep or quitting Alter can interrupt work. Waiting for a usage limit to reset, or for your answer to a question or an approval, does not keep the Mac awake. When you use remote control, the Mac stays awake while a chat waits for your answer, so you can answer from your phone. If an agent in the same chat still works while you are asked, the Mac stays awake.

## Send later

Choose **+** and **Send later** to schedule the typed message.

- Presets: In 30 minutes, In 1 hour, Tomorrow morning (9:00). Or pick a day and a time and press the button, which reads "Send today at 3:10 PM".
- The message waits in the chat as a dashed bubble with **Send now**, **Edit** and ×. The sidebar shows a clock on that chat.
- Edit pauses delivery and keeps the original time. Save applies the change. Cancel edit keeps the original. If the scheduled time passes, choose which version to send or remove the message.
- It sends into the same chat with that chat's connection. If a turn is running at that moment it waits for it to finish.
- Alter checks every 5 seconds while open, plus a tick from the backend every 15 seconds for a hidden window. A message whose time passed while Alter was closed sends when Alter next opens.
- In a chat paired with a Claude Code session (picked with `@`), it is delivered to that session at the chosen time.
- When a chat shows a session limit with a reset time ("resets 3pm"), a **Continue today at 3:01 PM** button schedules "Continue from where you stopped." one minute after the reset.
- Text and quotes only. Attachments and built in commands such as `/compact` cannot be scheduled. A skill command uses its saved instructions when it sends.
- Stored under `alter.scheduled`.

## Compact

When Claude Code or Codex reports context compaction, the chat shows “Compacting context” while earlier messages are summarized. This does not count as a tool step.

After each compaction, Alter gives the agent one short note with what could be lost: the original request, the plan steps still open and your messages still waiting. Claude Code keeps its own plan and Codex keeps your messages, so those parts are left out there. Codex reads the note with its next tool step, or in the next turn when the reply needs no tool. The note is not shown in the chat and is not sent after Stop.

Wait for the current turn to finish before using `/compact`. In a chat with a Claude Code or Codex session, `/compact` runs the provider's own compaction and the chat continues in the same session. A message you send meanwhile waits in the queue, also when the session cannot be resumed and Alter writes its own summary instead. **Stop** cancels it. Reloading the window cancels it too, so run it again.

When you come back to a Claude Code chat that is at least half full and was idle for an hour, a line above the message field offers **Compact**. After an hour Claude no longer has the conversation cached, so your next message has to read all of it again. Alter never compacts by itself here, and your typed message stays. Closing the line hides it until the chat is used again.

Without a saved session, or when the provider can no longer open it, Alter starts fresh from its own summary. The chat's connection writes the summary (goal, decisions, facts with paths, what changed, what is open), including recent tool evidence such as test failures. On Codex no summary is written. Alter uses recent messages from the chat and says when older or longer text was left out. In a chat without a saved session, a new message sent while this summary is being prepared goes out at once, and Alter discards the outdated summary.

HTTP chats compact on their own, also in the middle of a task. When the history passes about 70% of the model's context window, the chat shows “Compacting context” and the model writes a summary of the earlier part. The current request, your messages during this task and the newest steps stay word for word. The summary also gets your earlier messages, the open plan steps, the changed files and your waiting messages. Very long messages are shortened there. Then the same task goes on. The full chat stays visible.

Along with each summary, Alter keeps a list of exact facts for the model, such as ports, ids, file lines, error texts, measured numbers and attempts that failed. The list carries over from one summary to the next. When it gets too long, or a long pasted text leaves little room, the longest lines are left out so that the newest steps still fit. Lines left out because of a long pasted text come back when there is room again. In HTTP chats, except in Chat only, the model can also look up a missing detail in the earlier steps of the same chat. The chat then shows “Looking back in this chat”. This needs no approval and also works in Plan mode.

If the provider says the context is too long, Alter learns the smaller size for the rest of the task, compacts and tries again. If the summary request fails, Alter retries it, then uses an excerpt of the chat instead. **Stop** also works during a summary.

## Sidebar groups

The project filter sits at the top of the sidebar. Pinned chats and routines appear above projects. Routines stay folded to one line and open when a run needs input or has a new result. While you filter by a project, routines of other projects are hidden unless they need you or have a new result. Click **Routines** to open or fold them yourself. Chats and projects are ordered by your latest message in them. Drag a pinned chat to put pinned chats in your own order, or press `⌥⇧↑` and `⌥⇧↓` (`Alt+Shift` on Windows and Linux) on it. A chat you pin later goes on top. Long chat titles stay on one line and end with an ellipsis, even when selected. Hover over a shortened title to read it in full. Click a folder to collapse or expand its chats. A dot on a collapsed group means a chat is running, and a number shows how many chats have new replies. Search shows matching chats across collapsed groups.

## Memory

- Alter shows suggested memories for review. Select **Save** to include a fact in future chats and routines, or **Dismiss** to discard it.
- Alter no longer reads or edits `~/.claude/CLAUDE.md` for memory sharing. Claude Code can still load its own instructions. Existing files stay untouched.
- Claude Code keeps its own notes for each folder. An **Alter profile** shares them with the terminal, so both know the same things. Notes the profile already had are moved over and none are lost. Agents with `memory: local` keep their notes apart from the terminal in an Alter profile.
- Settings, Memory lists everything, with edit in place and Forget.
- **Import memory** from another assistant: copy the prompt, paste the answer, review the list, add. When the answer has a bullet list, only the bullets and numbered facts are taken. The next lines of a bullet are taken with it when they are indented deeper, or when a full line goes on in lower case. A number that is the heading of a bullet list is left out. Imported lines stay in Alter and are not written to CLAUDE.md. Duplicates are skipped. Alter asks before it discards a pasted answer. While you review the list, shortcuts for New chat, Search chats and the command palette stay off so you keep your pasted text.

## Skills

Skills live in Settings, under Customize. The command palette (Cmd K, Open skills) also opens that page.

- A skill is a name, a one line description and instructions. The model sees names and descriptions, and the full instructions load when a request matches or when you type `/<name> args`. Claude Code and Codex get the list of your skills with their folder, and read the file when a request matches. Claude Code is not told twice about a skill it already has. In a Claude Code chat, `/<name>` loads Claude Code's own skill when it has the same one, so the newest text and the effort set in the skill apply. Long descriptions are shortened when the whole list is over 8,000 characters. Every name stays. Quoted replies, retries and edits use the saved instructions too. On an API connection, later messages in the chat still include the quote and the instructions. The chat shows your command and any quote.
- The folder button in the message box shows the folder this chat works in. Click it to change, open or detach the folder, start a worktree chat, or set the project. With no folder it says **Choose folder**.
- Type `/` after a space or newline to find a skill inside a draft. Any part of the name finds it, so `/writing` also lists `plain-writing`. In the middle of a line, only the start of a word counts, so a path such as `/etc` stays a path. Selecting it puts the command first and keeps the draft as its arguments. Escape or a click outside closes the menu without changing your text, and it stays closed while you finish that word. Shift+Enter or Option+Enter (Alt+Enter on Windows and Linux) adds a line break even while the menu is open.
- A command with a typo or extra text stays in the box with a message. Send it again to send it as a normal message. On Claude Code, other commands go straight to the CLI.
- Built-in commands keep their names. A saved or imported skill called Usage gets `/usage-skill`, leaving `/usage` available for the usage window. Settings shows the command beside the skill if it differs from the name. If two imported skills share a name, the second includes its folder name.
- Claude Code's own skills in `~/.claude/skills` and `~/.claude/commands` also appear in the slash menu and pass through to the CLI unchanged. In Auto, Accept edits and Ask first, API and Codex chats offer the same skills in the slash menu. API models load them with `use_skill`. For Codex, Alter sends the path of the skill file with your request, and Codex reads it first. Skills and commands in the chat folder's own `.claude` appear in the slash menu for Claude Code only, and HTTP models are not told about them.
- Each skill in Settings, Skills has a switch. **Skills on this computer** lists the skills Claude Code and Codex find on their own, from `~/.claude`, `~/.agents` and `~/.codex`. A skill that is off is hidden from the slash menu, from Claude Code, Codex and API chats, and from routines. Its file is not changed, so tools outside Alter still use it. A running answer finishes with the old choice, and the next message follows the new one.
- **Import skills** in Settings, Skills: from `~/.claude/skills` (copies, originals untouched) or from a SKILL.md file. A skill with the same name is not imported twice. An imported skill starts with a line naming its original folder, so its scripts still resolve. Keep that folder.
- Once a day, and when you open the page, Alter compares imported skills with their original files. When one differs, a dot shows on **Settings** in the rail and on **Skills**. Choose **Update** beside a skill, or **Update all**. Alter asks first when a change you made in Alter could be lost. A skill you edited in Alter is never part of **Update all**.
- Alter ships five skills and installs them into `~/.claude/skills` on start:
  - Kept up to date (refreshed whenever the bundled copy changes, so local edits are overwritten): `plain-writing`, `alter-plugin`.
  - Starters, installed only when that skill is missing, never overwriting your own copy: `fix-issue`, `pr-description`, `demo-video`.
- Every model sees them: Claude Code and Codex natively, HTTP models through `use_skill`.

## Plugins

Settings, Customize, Plugins adds skills on demand from a Git repository or a folder. A plugin can also add its own page to Settings.

- A plugin is a folder or repository with a `skills` folder. Each folder inside it that holds a `SKILL.md` is one skill. An optional `.claude-plugin/plugin.json` gives the name, description and version shown in Settings, so a Claude Code plugin works as it is. The Skills page says how many skills come from plugins.
- Paste the repository link, or the full path of a folder, and choose **Install**. Alter clones the repository, or copies the folder, into `plugins` in the app data folder and copies its skills to `~/.claude/skills`, where Claude Code, Codex and API models all find them. A private repository uses your own Git sign-in. Installing runs no script from the plugin. A `.claude-plugin` folder inside a skill is left out, so nothing from the skill starts by itself. When a skill is used, its own instructions and hooks still apply.
- A skill you already have under the same name is kept and the plugin's copy is skipped. Settings names the skipped skills.
- Two plugins are listed under **Available**: [Frappe](https://github.com/iamejaaz/alter-frappe) (set up a bench, debug, contribute, review pull requests) and [Frappe Support](https://github.com/iamejaaz/alter-frappe-support) (helpdesk tickets). Values you saved before keep working, and move to the new page when you install or update the plugin. Alter takes over the copies of `frappe-debugging`, `frappe-pr-review` and `frappe-support-diagnosis` that it installed itself in earlier versions. It keeps the copy that was there and puts it back when you remove the plugin. Other plugins never replace them.
- **Update** fetches the newest version, replaces the plugin's skills and removes skills the plugin no longer has. **Remove** deletes the plugin, only the skills it installed, and the values and secrets saved on its page.
- **Settings pages.** A plugin describes its page in `plugin.json`: sections with text, secret, folder, switch and choice fields. Alter draws the page under **Plugins** in Settings. No code from a plugin runs inside Alter’s window.
- **Buttons in the browser.** A skill can hold a `panel.json` and a `prompts.json`. They name the sites, up to three buttons and the text each button sends. A button opens the panel beside the page and starts a normal chat in Ask first. Settings, Plugins shows the sites of each plugin. See [Buttons of plugins](bridge-and-extension.md#buttons-of-plugins). The fields are in the `alter-plugin` skill.
- Secrets are kept in the system credential store, everything else in Alter’s settings. Every agent, command and new terminal that Alter starts can read the values as environment variables: `PLUGIN_`, the folder name, `_` and the key, in capitals. In the plugin `my-notes`, the key `site` is `PLUGIN_MY_NOTES_SITE`. An open chat gets a changed value on its next message, an open terminal does not.
- **Create plugin** makes a folder in `~/Alter plugins` with a starter skill and page, and installs it. Choose **Open in a chat** to shape it with an agent, or ask any chat for “a settings page for” something. After a change, choose **Update** in Settings, Plugins.

## Projects and folders

- A project has a name, a working folder and instructions. Only chats assigned to the project use its instructions. When you change them, open chats get the new text with their next message. **New chat** started from a chat shown under a project is assigned to that project. Switching to a chat outside the selected filter clears the filter. After a restart Alter opens the chat, or the new chat, that you had open, with the same filter. Matching folders also appear in the filtered list without inheriting instructions.
- Selecting a project in the sidebar dropdown filters the sidebar to it, sets the working folder and starts new chats inside it. The open chat stays open when it belongs to the project you choose, and always when you choose **All chats**. Select **New chat in this project** in the project’s settings to start its first chat. A new project you leave without a name, folder, instructions, commands or chats is not kept. Deleting a project keeps its chats. Alter asks first and names the routines and connectors that stop until you choose another place for them.
- To start with code from somewhere else, open the command palette and choose **Clone a repository**. Paste a link, or type `owner/name` for GitHub, and choose where the folder goes. **Create a repository** makes an empty one. Alter then adds a project for the folder and opens a new chat in it. It uses your own Git sign-in, never asks for a password, leaves submodules out and never writes into a folder that exists. **Stop** ends a clone and removes what it copied.
- When a chat’s folder was moved or deleted, the chat pauses. A message you send stays in the box, or is marked as failed with **Retry** when the folder went missing after you opened the chat. Select **Choose folder** above the message field, or put the folder back and select **Check again**. When other chats used the same missing folder, Alter asks whether to use the new one there too. Claude Code, Codex and API chats never start in another folder instead. Queued messages wait too.
- Handoffs keep the parent chat’s project and folder. A routine run uses the project or folder set in the routine, never the one of an unrelated chat. Every new chat records the folder it started in. The sidebar groups chats by project, then by folder name, then "Other chats". Clicking a group name folds it, the + on a group starts a chat there.
- To put a chat under another project, use the row menu, **Move to project**.

## Sidebar row menu

Each chat row has a ⋮ menu, also on right click: Pin, Rename, New title, Select, Snooze, Mute notifications, Move to project, Archive, Delete. Delete asks first.

With a chat in the list focused, the up and down arrows, Home and End move to another one without opening it. Enter opens it and F2 renames it.

To act on several chats, hold `⌘` on Mac or `Ctrl` on Windows and Linux and click each one. Hold Shift and click to take all chats in between. **Archive** and **Delete** show at the end of the list. Right click a selected chat to snooze or move them all. Only chats you can see are included, so folding a group leaves its chats out. Escape or a normal click clears the selection.

After Archive, Snooze or Move to project, a message with **Undo** stays for 8 seconds. `⌘Z` or `Ctrl+Z` does the same while it shows, unless you typed something after it. Undo again takes back the one before it, when that one was still showing. A task that was stopped by Archive does not start again. Delete has no undo.

**Archive** takes a finished chat out of the list and keeps everything in it. Archived chats sit behind one **Archived** row at the end of the list, and chat search still finds them. Choose **Unarchive** in the same menu to bring one back. A new reply, a scheduled message or a message you send brings it back too. Archiving a chat that is still working, or whose background command still runs, asks first and stops it. Routine runs have no Archive.

**Settings → General → Archive finished chats** does this by itself for chats without a new message for 7, 30 or 90 days. It is off until you choose a time. Pinned, unread, snoozed and working chats stay. So do the open chat and chats with a running background command, a draft, a waiting or scheduled message, an unfinished goal, a routine or a connected session. Alter does it only while its window is in front, so you see the message with **Undo**. A chat you bring back, wake or unpin stays for the same time again.

Choose **Work** in a routine chat to open its run history. Closing history returns to the chat’s work.

## Local previews

On macOS and Linux, **Work → Previews** shows development servers running under the chat’s local agent, its shell commands or its terminals. It recognizes Vite, Next.js, Nuxt, Astro, SvelteKit, Angular, Create React App, Storybook, webpack-dev-server, Parcel, `serve`, `http-server`, Flask, FastAPI, Uvicorn, Django, `python -m http.server`, `php -S` and Frappe Bench. Other programs that listen on a port, such as `node server.js` or a helper of the agent, are not listed. **Open** shows the server in the Browser pane beside the chat, in its tab if one is open already. The arrow icon opens it in your default browser. If the agent browser is off in Settings, **Open** uses your default browser. Both use the loopback address. **Stop** targets that server only. Closing Work leaves it running. A server that a shell command left running in the background stays listed after the command returns, so you can still stop it here, and it stops when you delete the chat or quit Alter. Servers started outside the chat and servers that detach into their own session are excluded. Alter never changes which network interfaces the server listens on.

When you run `bench start`, Work can show the Frappe web and Socket.IO ports separately. Open the web port for Desk. Stopping a service may cause the Bench supervisor to shut down the rest of the stack.

## Terminal

Choose **Work → Terminal** to open a terminal in the chat's folder. Check the path at the top of the pane before working. **Open in** next to it opens the folder in VS Code, Cursor or Zed, whichever is installed, or in Finder or your file manager. The same menu is under the chat title as **Open folder in…**. The **Open terminal** shortcut also opens it. Press it again in the terminal to go back to the message box.

- **Terminal** starts an interactive shell in the attached folder. Type commands directly or paste one or more lines, up to 500,000 characters, then press Enter. Line breaks at the end of the pasted text are left out, and hidden control characters are removed. When the running program cannot tell a paste from typing, each pasted line runs at once, so Alter asks before it pastes more than one line. **+** opens another terminal, for example to run a server in one and Git in another. **×** next to a terminal’s name ends that one, and closing the last one goes back to Work. Each chat has its own terminals. They keep running while you look at another chat or close Work, and the pane is still open when you come back. **‹** goes back to Work and keeps them running, and the row there says how many are open. The × on the pane ends all of them. Both ask first if a program is running. Changing the attached folder, deleting the chat or quitting Alter ends them too. Ctrl Shift C copies the selected text on Windows and Linux, and on Windows Ctrl C does too while text is selected. Cmd click (Ctrl click on Windows and Linux) a web address to open it in your default browser. Each terminal keeps 3,000 lines of scrollback in memory.
- **Commands** you add to a project in **Settings → Projects** show as buttons above them. A click runs the command in the terminal. It takes the place of anything half typed there. On macOS and Linux, **Ctrl Y** brings that text back. If a program is still running there, the command runs in a new terminal.

### File links

A file name in an answer opens in your editor when it is a link or is written as code, such as `src/login.py:40`. Alter uses the first one it finds of VS Code, Cursor and Zed, and goes to the line. Without one of these editors it shows the file in Finder or your file manager. It never starts the file itself. The file has to be in the chat's folder. When the answer gives only a name or the end of a path, Alter looks for that file in the folder. If several files match, it names them and opens none.

## Review and undo a turn

In a folder that uses Git, Alter remembers the files before each turn. Open **Work → Undo** to see the turns that changed files, newest first. Open a turn to see its files, and open a file to compare it with how it was. **Undo this turn** puts all of them back in one step. **Undo this file** puts back one.

- It covers every change in the attached folder during the turn: edits, new files, deleted files, moved files and binary files, also when a command made the change. Edits you made yourself during the turn are part of it.
- Your work from before the turn stays, also when you had not committed it.
- A file that changed again after the turn stays as it is, and Alter tells you which one and why. The same applies to a file that another chat changed at the same time. **Undo this file** puts that one back too, with the edits of both chats. While another chat works in the same folder, **Undo this turn** waits for it. Use separate worktrees for parallel tasks.
- In a folder with several repositories, undo covers all of them in one step. If one could not be read after the turn, Alter names it.
- Putting files back is a step of its own in the list, so you can undo it too.
- Your commits, branches and staged changes are never touched. If the turn made a commit, the commit stays and the files go back as uncommitted changes.

It cannot undo anything outside the attached folder, files that Git ignores, submodules and other repositories inside a repository, or effects such as an installed package or a sent request. Files over 10 MB are left out, and one turn saves up to 64 MB. Alter shows how many files a turn left out, also when no other file changed. Files that go through a program set up in that repository, such as Git LFS, are left out too. Files come back with the line endings the repository asks for, so a file that mixed them can get one kind.

To switch it off for a folder, open the folder menu in the message box and switch off **Keep undo for file changes**. Alter remembers the choice. Alter does not search your home folder for repositories. Attach a project folder inside it instead. A folder without Git, in it or in the folders below, shows **Needs Git** there, and chats work in it as usual without undo. If a folder takes more than a few seconds to read, or has more than 1,000 new files that Git does not ignore, Alter still sends your message and saves less or switches undo off for that folder, and says so. When you switch it on yourself, Alter takes up to a minute and does not send a message it cannot undo.

Alter keeps this on disk in its own data folder, so it is still there after a restart. It writes nothing into your repository. It keeps the last 30 turns of each chat for up to 30 days, and 1 GB in total. Deleting a chat deletes them. These copies can include uncommitted files from the folder.

## Send one message to several models

Write a message, open the **+** menu and choose **Send to several models…**, or use the command palette. Pick two to four models, from the same or different connections, then send. Each model answers in its own new chat, named after the model. They get this message with its quote and attachments, but not the earlier messages of the open chat. Alter remembers the models for next time. If a connection signs out while the window is open, its row says **Signed out** and you choose another one before you send. Each chat uses its own limits or credit.

In Auto, Accept edits and Ask first, each chat gets its own [Git worktree](#separate-git-worktrees) and branch from the current commit, so the models never change the same files. Your uncommitted changes are not in them. If one worktree cannot be made, nothing is sent and your message stays. In a folder without Git the chats start in Plan mode, where they only read. In Chat only and Plan mode no worktree is made. A project’s setup command can run in each worktree.

## Separate Git worktrees

Attach a folder in a Git checkout, open the folder menu in the message box and choose **New chat in worktree…**. Choose how it starts, then **Create worktree**. Alter opens a new chat in the matching tracked folder on its own branch. Repeat the action for each parallel task. The folder button in the message box shows the branch. Hover over it for the path.

- **Repository** shows in a folder with several repositories. The worktree and the chat are for the one you pick.
- **Start from** is the current commit, the newest main branch of a remote, such as **Newest upstream/develop**, or another branch. Alter fetches a remote branch first, and stops with the reason if that fails. It remembers your choice for the folder.
- **Branch name** can stay empty. Alter then uses `alter/task-…`.
- **Run the setup command** shows when the project has one.

A new worktree has no packages, `.env` or other files that Git ignores. Add a **Setup command** in **Settings → Projects** to prepare each new one, for example `npm install && cp "$ALTER_SOURCE/.env" .`. It runs in the terminal of the new chat, where you can watch it. `ALTER_SOURCE` is the original folder. In PowerShell write `$env:ALTER_SOURCE`. You can start to write while it runs.

Uncommitted changes and untracked files stay in the source folder. Alter keeps the original folder as the default for ordinary new chats. Worktrees share Git history, remotes and references. Tools can still access other folders.

When you delete a chat, Alter offers to remove its worktree too. It also offers this when you archive a chat and nothing in the worktree exists only there. **Settings → General → Worktrees** lists every worktree with its size, its chats and what would be lost, and removes them one by one or all the ones with nothing to lose. Nothing is removed without a question.

- A worktree with uncommitted or new files, an unfinished merge or rebase, commits on no branch, submodules that were set up, or another repository inside is never removed. Alter says why and keeps it.
- If its commits exist only on its own branch, the branch stays in the repository. Otherwise Alter deletes the branch it made too. A branch you made yourself always stays.
- Files that Git ignores, such as `.env`, go with the worktree. The question names them.
- A worktree where a chat is working, or whose repository was moved, cannot be removed there. If the repository is gone, the row offers to show the folder, so you can check it and delete it yourself.

## Routines

Settings, Routines. A routine is a name, a prompt, a schedule and the connection it runs on. Choose a connection under **Run on**. **Fill in** uses that connection to turn your description into a schedule, even when a different chat is open. For a routine on Codex, another connection reads the description. Enter intervals in whole minutes. An unfinished routine, skill or connector is still there when you switch tabs or close and reopen Settings. **Cancel**, the back arrow and Escape go back to the list, and Alter asks before it discards changes.

- Schedule a run every N minutes, daily at a time, or weekly on selected days at a time. Weekly schedules require at least one day.
- Routines with the same name get numbers in Settings and the sidebar. Settings also shows their instructions so you can check which one to run. The last run time updates after a manual or scheduled run.
- Select a routine in the sidebar to see its running, failed, stopped and completed runs. **Details** opens that routine for editing. Use the switch in Settings, Routines to pause a routine. Scheduled runs wait until you turn it back on.
- Scheduled runs work on Claude Code, Codex and API connections, with the same tools as a normal chat. Under **Permissions**, **Ask first** waits for your approval when a step needs it, and **Auto** uses tools without asking. If a saved connection is removed, the routine waits until you choose a replacement. It cannot send its prompt to a different connection automatically.
- Alter checks schedules about once a minute. On Windows, turn on **Settings → General → Background routines** to continue checks in the tray. Each run opens in the background as a new chat titled `⏱ <name>`, or continues one chat if you chose **Keep one**, listed under the routine in the sidebar. A dot marks a routine with results you have not opened. When Alter is not in front, it notifies you about failed runs and about finished daily and weekly runs.
- **Run now** starts one immediately in a new chat. **Fill in** turns a plain sentence into name, prompt and schedule.
- A daily or weekly run can still start later on its scheduled day when Alter opens. Earlier days are skipped.
- See [setup](setup.md#background-service) for login options and [routine scheduling](routines.md) for missed runs after sleep.

## Codex and Claude collaboration

Type `/bridge Review the ListView changes and suggest tests` in the composer. You need Node.js 18 or later, signed-in Codex and Claude Code connections, and Auto or Ask first mode. Both agents use their own provider accounts and can consume usage.

Alter creates two chats in the current folder. Only the task text goes into both prompts. Leave out attachments, quotes and prior chat history. Codex leads and can edit. Claude can only read and search files and exchange Bridge messages in the assigned room. Review requires Claude Code with restricted mode support. Older clients may reject the request. Select **Bridge · Open** above the composer to switch between them. Use **Stop both** to stop Claude and Codex, pause their queues and cancel automatic retries for the pair. The square Stop button only stops the current chat. After both turns finish, Alter checks for unread messages sent through the bridge during this exchange. Each new message can wake its recipient once, including a second proposal or review. Alter stops after four automatic follow-ups per exchange to prevent a loop. If a message remains unread, select **Check bridge** in the receiving chat. These extra turns can use provider credits. Stopping or interrupting a turn ends automatic follow-ups for that exchange. Ordinary chat text stays in its own chat.

The built-in [Alter Bridge](https://github.com/iamejaaz/alter-bridge) gives each pair its own room on this computer. Paired chats use only send and read. They do not queue desktop notifications. The standalone connector can group pending requests and replies into a short notice for a named Codex chat. Only deliberate bridge messages cross the room. The connector stores plaintext under `~/.alter-bridge` and removes expired messages on startup after 24 hours. Anyone with access to that OS account can read those files. Never send secrets. To use the bridge from Codex and Claude outside Alter, follow the standalone installation guide in the linked repository.

## Handoff and sessions

- `/handoff <task>` starts a background chat that does the task and reports back into the current chat with a card. `/handoff-full` includes the recent conversation. To pick who does it, type `@` after the command and choose a connection or one of its models, for example `/handoff @codex Fix the failing tests`. The new chat keeps this chat's folder, project and mode. If the name fits no model or several, Alter lists the names and sends nothing. If the task fails, select **Handoff failed** in the original chat to review the error and retry. The card updates when the retry or an automatic retry after a usage limit finishes.
- `@` at the start of a message lists running Claude Code sessions on this computer. Picking one pairs the chat with it: what you type goes to that session and its replies land here. A pairing belongs to that one session. When it closes, pick a running session with `@` again. **Auto reply** lets this chat's model answer the session on its own, capped at 20 turns. Auto reply uses the chat’s selected connection in Chat only mode. Claude Code replies without tools. Codex can read only the chat's own folder, and its connectors, plugins, skills and memories are off for that reply. Its commands get only basic environment variables, such as `PATH` and `HOME`. A chat without a folder, or on the home folder, gives Codex no files. On Windows Codex replies without reading files. A Codex version that cannot apply this limit sends nothing and asks for an update. Local agents keep their existing session context, so enable it only for a session you trust. Unpairing stops pending replies from going to that session. Direct exchanges stay out of ordinary HTTP model requests and summaries.
- On Windows, choose a session by its name, folder and process ID. Only native sessions with an available messaging pipe and authentication key appear. Messages support text only. **Sent** means Alter wrote to the pipe. **Delivered** or **Read** appears when the selected session confirms it. If that session closes or changes, choose it again with `@`.

## Agent browser

Settings, General, Agent browser (on by default). A real browser window that chats can drive, the way Claude's built in browser works.

- **Which browser:** Playwright's Chromium from `~/Library/Caches/ms-playwright`, so it never runs as a copy of your own browser. When it is missing, Alter installs it in the background (`npx playwright install chromium`) and meanwhile uses your default Chromium based browser (Brave, Chrome, Edge, Chromium, Vivaldi, Opera, Arc). On Windows it looks for Chrome, Edge, Brave, Chromium and Vivaldi in their standard install folders. On Linux the browser starts with its own sandbox on. Only when it cannot start that way (for example where unprivileged user namespaces are blocked) Alter starts it again with `--no-sandbox`.
- **Its own profile:** it runs as a separate instance with the profile in `browser-profile` in the app data folder, so it never touches your normal browser or its logins. Sign in to a site there once and it stays signed in.
- **Control:** Alter talks to the browser over a private pipe, so the browser opens no port of its own. Alter's browser connector reaches it through an address on `127.0.0.1` that changes each time Alter starts and asks for a key. Alter makes a new key at every start and hands it to the connector in its environment, not on the command line. Programs you run under your own account can still read the connector's settings, so this keeps out other accounts, web pages and programs that only look for an open port. The browser closes by itself if Alter stops unexpectedly. With no usable browser on the computer, a Claude Code or Codex chat shows the reason as a step and answers that message without the agent browser. If the browser cannot start, the tool that asked for it gets the reason. Alter starts the browser hidden (headless) when an agent first uses a browser tool or you open the Browser pane, so a chat that never opens a page costs no memory for it, and closes it after 2 minutes with no chat, visible browser pane or extension run active, or 30 minutes after you last clicked or typed in the pane, and when Alter quits. You watch and use it in the Browser pane. **Open browser** in Settings or **Window** in the pane restarts it as a normal window, which then stays visible until you close it. Each new run closes leftover blank tabs.
- **How chats use it:** Claude Code and Codex get the Playwright connector (`@playwright/mcp@0.0.83`, run through `npx` from a folder in Alter’s app data, never from the chat folder) pointed at that address. API connections' own browser tools attach to the same window when it is running. They can read the page again after an interaction without reopening it. A question the page asks during such a step is cancelled, and the model gets its text. A question that comes later is cancelled too, so the page does not stand still, and the model reads its text with its next step. When the agent browser is a normal window, a later question stays open there for you, until you answer it or the model takes its next step. Once Claude Code or Codex uses the same page, its questions are left to that agent and to you. When that browser has closed in the meantime, the tool says that no page is open and the model opens the page again. With the agent browser off, they start a separate hidden browser with an empty profile. Alter closes it and deletes that profile after about 10 minutes without use.
- **When:** a chat uses this browser when you say open this, check it in the browser or test this page. It uses your own browser only when you name it, see [Browser tools](bridge-and-extension.md#browser-tools).
- **Sign in is yours.** The agent is told to stop and ask when a page wants a login, and never to type passwords, codes or payment details.
- Files it saves (screenshots, downloads) go to `media` in the app data folder and stay there until you clear them. **Saved browser files** in Settings, General shows how much space they use and has a **Clear** button. Old chats no longer show the images after that. The page text and console logs it writes there by itself are deleted when Alter starts, once they are 7 days old.
- Closing the window is fine. The next chat or **Open browser** opens a page again.
- Alter starts the browser with `--disable-blink-features=AutomationControlled`, so `navigator.webdriver` stays false, as it was when Alter used a port. The pipe alone would turn it on, and some sites then refuse a sign in.

### Your own browser through Claude in Chrome

Claude Code can also use your everyday Chrome, Brave or Edge through [Claude’s own extension](https://code.claude.com/docs/en/chrome), signed in as you. It can then read and act on the sites you use there, such as mail or a bank. Alter keeps this off. To allow it, open **Settings → Connections**, choose the Claude Code connection and turn on **Claude in Chrome**.

- In Auto, Claude can use the browser without asking you. In Ask first and Accept edits, every step in the browser shows a card, also when your own Claude Code settings allow those tools.
- Routines and their chats, side questions, bridge reviews, auto-fix turns of a pull request, Plan and Chat only never get it.
- The extension must be on and signed in to the same Claude account as the connection. It does not work with an API key, so that connection has no switch.
- With the switch off, Alter starts Claude Code with `--no-chrome`, so Chrome stays off even when Claude Code has it on by default.
- This is separate from **Your browser** in Settings, General. That one uses Alter’s extension and reaches only tabs in the "Alter" group. See [Browser tools](bridge-and-extension.md#browser-tools).

### Browser pane

The globe button (**Browser**) in the chat header shows the agent browser next to the chat, so you can watch and step in without switching windows. It also opens by itself the first time the chat you are looking at starts a browser step, unless you closed it.

- The top row lists open pages as tabs with their site icons, including pages the agent opens. Click a tab to view it, **×** on a tab to close it, or **+** to open a blank tab and start typing an address. The pane follows page changes until you choose a tab or interact with a page or the address bar. It stays on that tab while the agent works elsewhere. If the tab closes, the pane returns to an open page.
- Back, forward, reload and the address bar control the displayed tab. The page is shown live: Alter streams each change as it is painted, at the size of the pane and the sharpness of your screen, so a narrow pane gets the narrow layout of the site. Enter a URL, a local preview such as `localhost:3000` or `site.localhost:8000`, or a Google search. Local names, private IP addresses and a plain name with a port open with http. While a page is loading, the address you typed stays, a thin line shows under the address bar and Reload becomes **Stop loading**. Keys typed in that time are not sent. If a navigation fails, the pane says why in place of the page and **Edit address** restores what you typed so you can correct it. Escape cancels an address edit.
- The mouse works as in a browser: hover, click, double click and drag to select text, and the cursor changes over links and text. Click once, then type: letters, Enter, Backspace, Tab, arrows and Cmd V or Ctrl V (up to 200,000 characters at once) go to the page. Shift, Option and Cmd work with those keys, so Shift Enter adds a line break, Option Backspace deletes a word and Shift with the arrows selects. Cmd Z undoes, Cmd X cuts, Cmd C or Ctrl C copies the selected text and Cmd A or Ctrl A selects the whole page. Anywhere in the pane, Cmd or Ctrl with L goes to the address bar, R reloads, T opens a tab, F finds text in the page and W closes the tab unless it is the only one. In the search, Enter goes to the next match, Shift Enter to the previous one and Escape closes it. Shift Tab moves focus out of the page. Escape in the chat hides the pane and leaves the browser running. Scroll over the page or an inner list with the wheel, also sideways.
- A click on a dropdown list opens its options in a menu of Alter, with search by typing the first letters.
- A file field of a page opens the file window of your computer, and the page gets the files you choose there.
- A download shows its name in the line under the page while it runs and when it is done. The file goes to your Downloads folder, unless an agent uses the browser at that time and takes the files itself.
- When a page asks a question, such as "Are you sure?", the pane shows it with **Cancel** and **OK**. The page waits until you answer. Reload, or going to another page or tab in the pane, answers Cancel. If an API connection opened the page in the hidden browser and you did not click or type in it since then, a question of the page is not shown but cancelled.
- The phone icon (**Phone size**) shows the page at 390 × 844 as an Android phone with touch would see it, scaled down if the pane is smaller. The agent sees the same size while it is on. A site with a separate phone version needs a reload. Click the icon again or close the pane to go back to the normal size.
- To talk about one part of a page, choose the pointer icon next to Reload (**Point at an element**), move over the page until the frame is around the right part, and click it. Alter adds a picture of it and a text file with its address, selector, text, HTML and main styles to your message. The click does not reach the page. Escape stops. Check what you attach: it can include anything the page shows there. Values of password and hidden fields are left out. An element inside an embedded frame is picked as the whole frame.
- The arrow icon at the right of the address bar (**Open in browser**) opens the current page in your default browser, such as Brave. The agent keeps using its own browser. Click × at the top right or the globe button again to close the pane. If a chat is still running, the browser stays until that chat is done. When you only hide the pane or look at another chat, Alter closes the browser after 2 minutes with no chat running, or 30 minutes after you last clicked or typed in a page, and always when you quit.
- When the browser is not running the pane offers **Start browser** to browse directly inside Alter. You can also type an address in the address bar and press Enter, which starts the browser and opens it.
- Under the hood it attaches through `src-tauri/src/browser_link.rs` with the `headless_chrome` crate (`src-tauri/src/browser_pane.rs`) and keeps a connection open, renewed every 4 minutes. A call the page never answers is given up after 5 minutes, and the rest of Alter keeps working meanwhile.

## Connectors

Settings, Connectors. MCP servers that give Claude Code and Codex chats extra tools.

- **Apps** lists Notion, Linear, Supabase, and Jira and Confluence. Click **Connect**, confirm, and approve on the app's own page in your browser. Your next message can then use the app, also in chats that are already open. In Auto mode chats read and change data in a connected app without asking.
  - Claude Code or Codex does the sign in and keeps it. Alter never sees or stores it. Each agent, and each Alter profile, has its own sign in. When your connections use more than one, an app has a **Connect** button for each, and after the first sign in a line for each. Chats with a custom API cannot use apps.
  - A sign in waits up to 5 minutes and goes on when you close Settings. **Cancel** stops it. Quitting Alter stops it too. The connector is added only after the sign in worked.
  - The state is checked when you open the page, only for apps you have added. Until the answer arrives you see the last known state.
  - When Codex already has another server with the same name in its `config.toml`, the new connector gets a number, for example "Linear 2".
  - **Disconnect** signs out in every agent that was signed in and removes the connector. Codex only removes the sign in from this computer, so also remove Codex in the settings of the app to end its access fully. If Claude Code or Codex in Terminal uses the same sign in, it ends there too.
  - A connector you added earlier with the same address counts as that app and keeps its name. Click its name to edit it. A new name or address ends the old sign in, after a confirmation, so you sign in again. One with headers keeps using them and has no sign in button.
- **Browser** is built in, on the same switch as the agent browser above.
- **Add a connector** with one of: a command Alter starts (command, arguments separated by spaces with quotes around one that has a space, and `KEY=value` lines for environment), or a remote URL with optional `Name: value` headers. Put a key under **Headers**, not in the address.
- Header and environment values go into the credential store of your computer, one entry for each connector. After saving, the form shows the names and hides the values. Write a new value over a hidden one to replace it. A new server address needs the values again. Turn off **Use system credential store** to keep the values of a connector in Alter settings, where you can read them. Connectors from older versions keep their values in Alter settings until you click **Move** below the list. If the store is locked or refuses, the message runs without that connector and says so as a step. More in [API key storage](connections.md#api-key-storage).
- Names must be unique and `browser` is reserved. The tools show up to the model under the name.
- When deleting a connector, the confirmation shows its saved name, even if you have typed a new name without saving it.
- If Claude Code reports that a connector failed or needs a sign-in, Alter says so once and marks it in the list. Alter can sign in only to the services under **Apps**. For another server that wants a sign-in, add a token under **Headers** if the server accepts one, or add the server with `claude mcp` in Terminal and sign in there. Codex does not report this.
- Each connector has an on/off switch. The change applies to the next message in any chat, because a changed connector list restarts that chat's Claude Code process (the session resumes).
- How they are passed: Claude Code gets a `--mcp-config` file in `mcp` in the app data folder, which only your user can open and which is removed when that chat's process ends or Alter starts again, Codex gets `-c mcp_servers.<name>...` overrides. Header values and the `KEY=value` lines are handed over in the request that opens the chat, not on the command line. API connections do not use connectors.
- **Already in Claude Code** lists the servers in `~/.claude.json`. Claude Code loads those on its own, so they are shown, not edited. Use `claude mcp` in Terminal for them.
  - **Use in Codex too** opens the connector form with the same address or command. Header and environment values are not copied, so type them again. The copy starts as **Codex only**, because Claude Code already loads its own. The button is not there when Codex or Alter has a server with that name, or for older SSE servers, which Codex cannot use.
- **Projects** in the form of a connector limits it to chats in the projects you pick. Other chats, and chats without a project, run without it. When you delete the last of its projects, it stays off until you choose again. The apps at the top and connectors from Claude Code itself are not limited this way.
- Stored in `alter.settings` under `connectors`, with a reference in place of each value that is in the credential store. The last known state of each app is in `alter.appSignins`, without any key.

## Attachments and artifacts

Alter reads up to 200,000 characters per text file and up to the first 50 pages of a PDF. A PDF can be up to 50 MB. A label on the attachment tells you when Alter will send only part of a file. A text file that is not UTF-8 or UTF-16 is read as Windows-1252, and the label says so. A UTF-8 file with a few damaged characters is still read as UTF-8. For a long log, attach a shorter file containing the lines you want to discuss. A reply keeps its quote even when you attach a file without typing or retry a failed message.

Choose **+** and **Attach images or files**, paste, or drag files from Finder or another app onto the chat. A dashed "Drop to attach" frame shows while you drag. The window setting `dragDropEnabled: false` in `src-tauri/tauri.conf.json` is what lets the page receive those drops; turning it back on breaks drag and drop.

A paste of 32,000 to 200,000 characters becomes a text file above the message box, so the box stays readable. Choose **Put in message** on it to have the text in the message instead. A longer paste goes into the message. So does any paste while you answer a question, write to a Claude Code session or use `/bridge` or `/routine`.

Images can be PNG, JPEG, WebP or GIF, and an SVG is attached as text. Alter turns other photos, such as HEIC, and images over 8 MB into a JPEG of at most 2560 pixels on the long side. HEIC needs a system that can show it, which macOS can. Images are saved to disk under the app data folder, PDFs and text files are read in.

Any other file works too, up to 2 GB: ZIP, Excel, Word, video, a PDF over 50 MB or without readable text, or a photo that cannot be turned into a JPEG. Alter copies it to `attached-files` in the app data folder and gives the agent the path of the copy. Your own file stays as it is. The copy is deleted with the chat, and also when an edit or a removed queued message leaves no message with the file. A copy that was changed, or that has other files saved next to it, stays.

Choose **+** and **Attach a folder** to give the agent the path of another folder. Nothing is copied and the chat keeps its own working folder. A folder you drop or paste cannot be attached, because the window does not get its path.

The agent opens these files and folders with its tools, under the same approval rules as any other path. They cannot be sent in **Chat only**. HTML and SVG the model produces open in the artifact side panel.

## Media in replies

A picture made by Codex shows under its answer. When Codex saves it outside the chat's folder, Alter shows a copy from its own `media` folder.

When a reply mentions the path of an image (`png jpg jpeg gif webp svg`) or a video (`mp4 mov webm m4v`) that exists on disk, it shows inline under the reply: images open full size on click, videos play in place, and **Show in Finder** reveals the file.

- Paths can be absolute, start with `~/`, or be relative (`./shot.png`), which resolves against the chat's folder. Web URLs are left alone. Up to 12 per reply. Paths with spaces are not picked up.
- Files are loaded through Tauri's asset protocol. Its scope starts empty, and each file is allowed one by one only after Alter checks it exists and has a media extension (`media_allow`). Nothing else on disk is readable by the window.
- With the agent browser on, the model is asked to save into the `media` folder in the app data folder and to print each file's full path, so its screenshots and generated images show up here.

## Related

- [connections.md](connections.md) for what each connection can do
- [troubleshooting.md](troubleshooting.md#chat) for errors shown in a chat

## Pull requests

Open the right panel from the chat header to see linked pull requests, agents and tasks. PR links come from this chat’s GitHub CLI commands and their output. For a folder used by one chat, **This branch** also identifies the open branch PR. Alter looks for it when a turn ends and when you come back to the window. In a worktree this also works with several chats. Sharing a folder does not share the list. A dot on the closed Work button means a task is running. Closing the panel leaves monitoring active.

Each row shows the repository, PR number and title. Click the title to open GitHub. Expand the check status to see the full branch name, check counts and automation settings. The rows of open pull requests are read again every 45 seconds while you can see the window, and all rows when you come back to it.

Click **×** to hide a pull request immediately in this chat. The remaining rows and count update even while GitHub is loading. The pull request stays open on GitHub if it was open before. **Show hidden** under the list brings hidden pull requests back.

**Auto-fix CI, comments and conflicts** watches an open PR in the chat where you enabled it. Turning off Auto-fix, hiding the PR or closing it cancels pending fixes. Work that has already started continues. Alter checks again 45 seconds after each poll while the app is running, even if you switch chats. It looks for failed checks, review requests for changes, new discussion comments, replies on unresolved threads and merge conflicts. A conflict is handled once for each new commit on the branch: the agent merges the base branch and never force pushes. When checks that were running or failing all pass, you get a notification, sent after a second look 45 seconds later, unless you are looking at that chat or muted it. It uses no turn. A row with a conflict shows **Conflicts**, and **Resolve conflicts** under the check status starts the same work by hand. It ignores your own comments, and it acts only on comments from owners, members and collaborators of the repository. A pass that fails is tried again after 1, 5, 15 and 60 minutes. If it still fails, you get a notification, and Auto-fix waits for the next new feedback. After 3 fix passes on one PR, not counting failed ones, Auto-fix turns itself off when there is more to fix, and you get a notification. Turn it on again to continue. The closed pull request row also shows **Auto-fix on**, **Auto-merge on** or **Auto-fix stopped**. If GitHub cannot be read, the row says why, for example that the GitHub CLI is signed out, and after 10 failed checks in a row on a PR with Auto-fix you get one notification. Each poll reads up to the latest 100 discussions, reviews and threads per PR. If several chats share an older watch, or the chat with the watch was deleted or hides the PR, select **Use this chat for Auto-fix** to choose where fixes run.

**Auto-merge when ready** asks once before it is turned on. The question names the pull request and the merge method: squash when the repository allows it, otherwise a merge commit or a rebase. If the pull request can already be merged, the question says so, because GitHub then merges it at once. It is refused while optional checks are running or have failed, since GitHub would not wait for them, and while there are merge conflicts.

Pressing **Stop** pauses Auto-fix in that chat even if the queue is empty. Alter still collects feedback. Select **Resume Auto-fix** or, if work is waiting, **Resume queue**. When the chat reaches a usage limit, Auto-fix waits too. The task that was cut off continues first, and Auto-fix goes on after it or when the limit resets. If Alter does not know when that is, it tries again after 5 hours.

New feedback can trigger another pass on the same commit. While the chat is busy, Alter groups pending work for that PR into one queue entry. You can still send a normal follow-up during research. Hide a PR to stop monitoring it in that chat. Remove a pending fix with **×**.

## Tools for HTTP models

When a model or server says that it cannot use tools, Alter sends the message again without them and says “This model cannot use tools. It answers from the chat only.” It leaves the tools out for this model until you restart Alter. Choose a model that supports tools to work with files and the web.

DeepSeek, OpenRouter and other HTTP connections get the same kind of reach as Claude Code, through Alter:

- `run_command` runs a shell command in the chat's working folder (five minutes by default, one hour for `--watch` or `gh run watch`, with `timeout_seconds` available up to one hour). The composer shows output volume during the run. **Stop** or **Interrupt and send** cancels the command. The model is told how to leave a server running with its output in a file. Up to 28,000 characters of output go to the model, from the start and the end. When output is cut, up to 20 MB of it is kept in `command-output` in the app data folder and the model can read the file in pages. Files older than 7 days are removed when Alter starts. In Auto mode it runs without asking, like Claude Code's auto mode, except for risky or outward actions: `rm -r`/`rm -f`, `find … -delete`, `xargs rm`, `sudo`, `git push`, `git reset --hard`, `git clean -f`, `git checkout .`, `git checkout <commit> <file>`, `git switch -f`, `git restore` (not with only `--staged`), `git rebase`, `--force` (not for `npm install`), deleting branches or stashes, `git config` or `git -c` with a setting that runs a program (`core.hooksPath`, `core.sshCommand`, `core.pager`, `core.editor`, `core.fsmonitor`, `alias.*`, but not everyday values such as `core.pager=cat`), `gh pr merge/close/comment/review/create`, `gh issue` and `gh release` writes, `gh api` calls that write (a method other than GET, or fields other than a GraphQL query), dropping tables or sites, `bench reinstall/restore`, `kill -9`/`pkill`, a downloaded script piped or passed to a shell or interpreter (a download piped into your own code, like `python3 -m json.tool`, runs), publishing packages, and commands that write to the files listed under `write_file` below. Quotes, line continuations and git options before the verb do not change this. On Windows the command runs in PowerShell, and the same card covers `Remove-Item`/`del`/`rd` with recurse or force switches, `Stop-Process`, `taskkill`, `Restart-Computer`, `Format-Volume` and a download piped to `iex`. Those, and every command in Ask first, show an inline card: Allow once, Always allow in this chat (remembered across restarts, cleared when you switch the mode to Ask first), Deny. A risky command asks every time, so its card has only Allow once and Deny. A chat that used Always allow for commands like `git push` or `gh pr create`, for example in an unattended run, now waits for a click each time. Switching to Ask first clears the choice in that chat.
- `read_file` reads a text file in pages of up to 28,000 characters. When a file goes on, the page ends with the lines shown, the total and the line to continue from, so the model can read any part of a large file.
- `search_files` takes a regular expression in a Git project and leaves out ignored files. When nothing matches the expression, it searches for the same words as plain text. In other folders it searches for plain text. `list_tree` shows up to 100 files in each folder and says when it was cut.
- `fetch_url` keeps headings, lists, code and link addresses of a web page, and leaves JSON, Markdown and plain text as they are. Up to 28,000 bytes of a page go to the model, also for pages in the agent browser.
- `write_file` and `edit_file` also run without asking in Auto mode; in Ask first they show the diff card first. Files that run later or give access always show the card, in Auto mode too and without Always allow, also when a link leads to them: shell startup files such as `.zshrc`, `.ssh`, `.gitconfig`, Git hooks and config, login items, fish, systemd and autostart folders, Claude Code settings and hooks, Codex settings, hooks and rules, `.mcp.json`, `.envrc`, `.husky`, and PowerShell profiles.
- `edit_file` changes part of a file by exact replacement. The card shows the diff before anything is written. A text that is missing or matches more than once is refused so the model reads the file again. `write_file` is for new files and full rewrites.
- `ask_user` shows a question card with up to four options and a free text answer, and the model waits for it. Plan steps that need you become questions instead of "blocked".
- `use_skill` loads skills added in Alter and every skill in `~/.claude/skills`, with the skill's folder so its scripts resolve.
- **Stop** and **Interrupt and send** also end the wait for a web page, a web search or a file search at once.
- In Auto, web pages and web searches the model asks for in one step load together, up to four at a time.
- The model gets today's date and the project's own rules with every message. Alter reads `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`, or `AGENTS.md` when a folder has none of them, from the chat's folder and each folder above it, below your home folder. For a chat folder outside your home folder it reads only that folder. A line that is only `@AGENTS.md`, or a path to another `.md` file in the same repository, is replaced by the text of that file. A rules file can be a link to a file in the same repository or to another `.md` file. Other links are skipped, and so are files that hold keys, such as `.env`. It sends up to 32,000 characters and cuts the outermost folder first. Your personal `~/.claude/CLAUDE.md` is not sent to API providers.

## Moving between chats

Switching chats closes the previous code preview. A deleted handoff keeps its summary without an active link. Find in chat expands matching code and keeps the selected line below the search bar. Copy chat as Markdown and Export include quoted replies, the names of attached files and the results of handoffs. Select **No project** to opt out of automatic grouping without changing the working folder. Choose **By folder** to restore it. Skill names can include letters and combining marks from any language.

### Message a running Codex worker

Open Work and expand a running Codex agent. Send a short instruction there to target that worker. The panel keeps accepted instructions alongside its result. If Codex has no matching live worker turn, Alter leaves the text in place instead of forwarding it to the main chat. For other providers, send follow-ups in the main chat.

### Open your chats on your phone

On a Mac, **Settings → Remote control** connects an Android phone to Alter. See [remote control](remote-control.md).

### Waiting chats

In a chat menu, choose **Snooze for 1 hour** or **Snooze until…** and pick a future local date and time. It starts at tomorrow, 9:00. The chat moves to **Snoozed** without stopping its work or answering an existing request. Choose **Wake now** to bring it back early. At the time you chose, the chat comes back at the top of its group with a dot, and Alter sends a notification unless the chat is muted or you are looking at it. A new question, approval request or error wakes it immediately, and so does a message you send in it.

When another chat needs a decision, check **Send and next** on the last pending request in the current chat. Answer the question or approve or deny the action as usual. Alter opens the waiting chat shown next to the checkbox and skips snoozed chats. With no other decision waiting, you stay in the current chat.

Interrupts received during startup apply only to the specified chat, provider and run. A later turn can start normally.
