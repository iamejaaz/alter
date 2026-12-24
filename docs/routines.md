# Scheduled routines

Each enabled routine runs on its interval or at its daily or weekly local time. Results appear in separate chats. The scheduler checks about once a minute while Alter is running. See [setup](setup.md#background-service) to keep it running in the background.

On Windows, closing the window pauses routine checks unless **Settings → General → Background routines** is on. Turning it off prevents new runs while hidden. A run already in progress can finish. To pause a routine even when the window is open, disable it in **Routines**.

On a Claude Code connection, a scheduled run starts in Ask first mode in a temporary folder with your own Claude Code settings. Tools that your settings allow still work. Anything that would need an approval card is declined, because nobody is there to answer it.

A new routine, a changed schedule and a routine you switch back on all start counting from that moment. A daily routine you create at 15:00 for 09:00 first runs the next day, and an hourly one runs after an hour. Use **Run now** for an immediate run.

If your computer sleeps through several scheduled times while Alter is running, the next check runs each overdue routine once. This includes a daily or weekly time missed before midnight. When Alter starts or resumes checks after a pause, calendar routines only check today. Interval routines use the elapsed time since the last run. Opening another copy uses the same data folder lock, so a second scheduler cannot start.

Alter records each scheduled run before contacting the provider. If Alter quits during the request, it skips that occurrence on restart. Check the results before running the routine manually. If Alter cannot read or save the run history, it pauses scheduled requests to avoid sending duplicates. Alter keeps the 50 newest run chats of each routine. Older runs are removed unless you pinned, renamed or continued the chat, or it has a draft, a scheduled message or work in progress.

When clocks move forward past a scheduled time, a daily or weekly routine runs at the first available minute that day. For example, if clocks jump from 01:59 to 03:00, a 02:30 routine becomes due at 03:00. When clocks move back, the first occurrence counts.

## Check on Windows

1. Enable an interval routine with a short interval. Leave **Background routines** off, close the window and wait past the interval. Check that no new result was written to `%APPDATA%\com.ejaaz.alter\results.json` and the timestamp in `runs.json` did not advance.
2. Reopen Alter from the tray, switch **Background routines** on and close it. Let the computer sleep through two intervals. Wake it and check the new result before another interval elapses.
3. Launch Alter again and check that only one run appeared for the missed intervals. Reopen it from the tray, turn the switch off, close it and repeat the first check.
