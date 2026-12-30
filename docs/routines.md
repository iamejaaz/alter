# Scheduled routines

Each enabled routine runs on its interval or at its daily or weekly local time. Each run opens a new chat, unless you choose to keep one. The scheduler checks about once a minute while Alter is running. See [setup](setup.md#background-service) to keep it running in the background.

On Windows, closing the window pauses routine checks unless **Settings → General → Background routines** is on. Turning it off prevents new runs while hidden. A run already in progress can finish. To pause a routine even when the window is open, disable it in **Routines**.

A scheduled run is a normal chat that starts by itself. It works on Claude Code, Codex and API connections, with the same tools and memories as a chat you start. It opens in the background, so the chat you are reading stays in front.

Codex cannot turn a sentence into a schedule itself. With `/routine` in a Codex chat, or **Fill in** for a routine that runs on Codex, Alter lets Claude Code read the sentence, or an API connection if you have no Claude Code. The routine still runs on Codex.

A message in a Claude Code or API chat can become a routine too. When it starts with “remind me”, “schedule” or “every” and names a time, or says “every”, “daily” or “weekly” with a clock time, Alter offers to create the routine. It checks for at most three seconds, never while a task runs in the chat, and then sends the message as usual.

Set **Project or folder** when the task works with files. Each run then starts in that folder. With a project, the run also gets the project's instructions and uses the folder the project has at that moment. If the project was removed or the folder cannot be opened, the routine does not run. It shows the reason in **Routines** and notifies you once. A routine you create from a chat uses that chat's project or folder.

A scheduled run never stops to ask if you trust a folder. In a folder with its own settings, skills, commands or agents that you have not trusted yet, it runs with your own settings only. Open the run to trust the folder.

A run that fails or reaches a usage limit notifies you. When an interval routine keeps failing in the same way, only the first run notifies you, until a run works again. Each failed run still shows as unread.

Set **Chat** to **Keep one** to continue the same chat on every run, for example for a daily check that should remember what it found yesterday. That chat keeps its own connection and model. Alter starts a new one if you deleted it, or after you change the connection, project or folder. If that chat is busy at the scheduled time, the run is skipped. The clean up of old runs never removes it.

Choose **Permissions** in the routine. **Ask first** waits for your approval when a step needs it and notifies you. **Auto** uses tools without asking, even when you are away. On an API connection, a scheduled Auto run does not wait for a risky command such as `git push`, or for an answer to a question. Alter refuses the command, and the run goes on and reports it. **Run now** still shows a card. Existing routines use Ask first until you change them. While a run is still working or waiting for you, the next scheduled run of that routine is skipped. A message you send yourself in an old run does not hold back the next one, unless the routine keeps one chat.

A new routine, a changed schedule and a routine you switch back on all start counting from that moment. A daily routine you create at 15:00 for 09:00 first runs the next day, and an hourly one runs after an hour. Use **Run now** for an immediate run.

If your computer sleeps through several scheduled times while Alter is running, the next check runs each overdue routine once. This includes a daily or weekly time missed before midnight. When Alter starts or resumes checks after a pause, calendar routines only check today. Interval routines use the elapsed time since the last run. Opening another copy uses the same data folder lock, so a second scheduler cannot start.

If the computer clock was more than an hour ahead when a routine ran and is then put right, Alter counts that run from the corrected time. The routine goes on with its schedule.

Alter records each scheduled run before it starts. If Alter quits during the run, it does not repeat it on restart. Check the results before running the routine manually. If Alter cannot read or save the run history, it pauses scheduled requests to avoid sending duplicates. **Routines** then names the damaged file, so you can delete it and go on. Alter keeps the 50 newest run chats of each routine. Older runs are removed unless you pinned, renamed or continued the chat, or it has a draft, a scheduled message or work in progress.

When clocks move forward past a scheduled time, a daily or weekly routine runs at the first available minute that day. For example, if clocks jump from 01:59 to 03:00, a 02:30 routine becomes due at 03:00. When clocks move back, the first occurrence counts.

## Check on Windows

1. Enable an interval routine with a short interval. Leave **Background routines** off, close the window and wait past the interval. Check that no new run appeared and the timestamp in `%APPDATA%\com.ejaaz.alter\runs.json` did not advance.
2. Reopen Alter from the tray, switch **Background routines** on and close it. Let the computer sleep through two intervals. Wake it and check the new run before another interval elapses.
3. Launch Alter again and check that only one run appeared for the missed intervals. Reopen it from the tray, turn the switch off, close it and repeat the first check.
