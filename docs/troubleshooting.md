# Troubleshooting

Find the exact message, read the cause, apply the fix. Messages are grouped by where they appear.

## Start and build

| Message | Cause | Fix |
| --- | --- | --- |
| `bridge: failed to bind 127.0.0.1:8765` in the app log | Another process, usually a second Alter, holds the port | Quit the other Alter (menu bar icon, Quit). `lsof -iTCP:8765` shows the holder |
| App opens on Settings every start | Older builds required an API key to show the chat. Fixed, Claude Code and Codex have no key | Update the app |
| Rust build fails after pulling | Toolchain or crate changes | `rustup update`, then `cargo check` in `src-tauri` |
| `Could not find the Alter binary at` from `install-service.sh` | The app is not in `/Applications` | Build it, copy `Alter.app` there, or pass the path as the first argument |
| Chat area blank after a code change in dev | The window was hidden while React remounted and the fade in animation did not run | Bring the window to front. It repaints |

## Connections and sign in

| Message | Cause | Fix |
| --- | --- | --- |
| `Add a connection in Settings to start chatting.` | No usable connection | Settings, Connections, add one. Claude Code needs no key |
| `Pick a model for this connection in Settings.` | An HTTP connection with an empty model | Fill the Model field |
| `Claude Code could not find this saved session.` | Claude no longer has the session linked to this chat | Choose **Retry** or send a new message. Alter starts a fresh Claude session with the saved chat history. Reattach any files you still need. |
| `Failed ·` beside a Claude or Codex step | The agent reported that this tool call failed. A Codex command is marked when it ends with a nonzero exit code | Expand the steps to find the command. Check the final reply to see whether the agent recovered. |
| `Claude Code isn't installed` or `Codex isn't installed` while it runs fine in Terminal | Alter could not find it in your login shell's PATH or the usual install folders, for example the shell profile prints a prompt and takes longer than 5 seconds, or the program lives in an unusual folder | Use **Install** on the card in Settings, Connections, or **Locate…** and pick the file `which codex` prints in Terminal (or the app that contains it) |
| `did not answer --version, so it does not look like the codex CLI.` after Locate | The picked file is not the CLI, for example the app's own window program | Pick the app itself and let Alter search inside it, or the file `which codex` prints |
| `Not signed in` under Claude Code on this Mac | `claude auth status` reports logged out | Click Sign in, finish in the browser. If the browser did not open use the link under the button, or Sign in from Terminal instead |
| `Claude Code isn't signed in, or its login expired. Sign in to continue.` in a chat | The CLI refused with an auth error | The Sign in button appears next to the error. Same flow |
| `Couldn't start Claude Code — is the claude CLI installed and on your PATH?` | The binary was found but did not start | Run `claude --version` in Terminal. Reinstall if it fails |
| `Can't reach Claude. Trying again, 4 of 10` while a Claude Code chat works | No internet, or a network that blocks Claude | Check the connection. Claude Code tries again by itself and the text goes away when it answers. `Claude is not answering` means its servers returned an error |
| `Claude Code process closed — try again.` | The CLI exited mid turn | Send the message again. The chat resumes its session |
| `Sign in timed out after 5 minutes. Try again.` | The browser flow was not completed | Click Sign in again and finish in the browser |
| `Codex isn't installed.` | Neither `codex` in PATH nor `/Applications/Codex.app` | Install the Codex app or `codex` CLI |
| `Login expired` under Codex | `codex login status` says logged in, but a real request failed | Click Sign in again |
| `This ChatGPT account can't use Codex.` | Free ChatGPT plan | Codex needs Plus, Pro, Team or Enterprise, or sign in with another account |
| `Codex didn't start within a minute.` or `Codex closed unexpectedly.` | The app server did not come up | Read the Codex error output under the message. Run `codex --version` in Terminal. Reinstall if it fails |
| `Connected. (No model list returned.)` after Test | The endpoint answered but has no models route | Nothing to fix. Type the model name yourself |
| Test fails with 401 or 403 | Wrong key, or the key has no access to the model | Check the key on the provider's site |
| Test fails with a connection error | Wrong Base URL, or the host blocks the request | The URL must end at the API root, for example `https://api.deepseek.com`. Alter adds `/chat/completions` |
| `<name> was unavailable — switched to <other>` | Older versions switched automatically when a provider failed | Update Alter. Retries now stay on the selected connection |
| `⏳ Claude session limit reached` | Your Claude plan's session, usage or weekly cap | Wait for the reset in the message, or use an HTTP connection meanwhile. All Claude models share the cap |

## Chat

| Message | Cause | Fix |
| --- | --- | --- |
| Alter couldn’t open your chats | The index or a chat file couldn’t be read. Alter pauses startup before writing anything. | Check the file named in the error and its permissions, then choose **Try again**. Keep the original files when restoring from a backup. |
| Chat changes aren’t saved yet | A disk write failed. The latest changes are still in memory. | Keep Alter open, check available space and write access, then choose **Retry save**. Alter also retries automatically. |
| `Folder picker is only available in the desktop app` | You are on the Vite dev page in a browser | Use the Tauri window |
| `The app was quit while you were working. Please continue from where you left off.` appears in a chat | Alter quit or restarted while that chat was running, on Claude Code, Codex or an API connection, so it resumes the turn on the next start, every time this happens. If three resumes in a row end without any answer or step, it stops and waits for you. The dead turn's empty reply is removed first, so only one resume shows | Nothing to do. In development every Rust change restarts the app, so avoid long jobs while editing `src-tauri` |
| This chat’s folder was moved or deleted | The folder attached to this chat is no longer at that path | Select **Choose folder** and pick its new place, or put the folder back and select **Check again** |
| A permission or question card appeared and I cannot type | The turn is waiting for the card | Answer, Skip or Deny. Esc interrupts the turn |
| Message says `Sending at the next step` and nothing happens | The running turn has not reached a step boundary | Press Esc to interrupt it now, or × on the bubble to drop the message |
| Scheduled message did not send | Alter was closed at that time, or the chat's connection failed | It sends when Alter next opens. Check the chat for an error under it |
| Routine never runs | Alter was not open at the time. Missed daily or weekly runs do not catch up | Keep Alter open or install the background service. Run now does the same as a scheduled run |
| A scheduled run is listed under Failed | The connection returned an error or an empty answer | Open the run to read the error, then choose **Retry** |
| `/skill` command was sent as plain text | The name did not match a saved skill or a Claude Code skill | Check Settings, Skills, and `~/.claude/skills` |
| Memory I added is not in `~/.claude/CLAUDE.md` | Alter stores approved memories separately from Claude instructions | Add the line to CLAUDE.md yourself if Claude Code needs it |

## Media in replies

| Message | Cause | Fix |
| --- | --- | --- |
| A reply names an image but nothing shows | The path does not exist, has a space, or the reply gave a bare file name | Ask the model for the full path. Relative paths only work when the chat has a folder |
| Image box shows broken | The CSP or asset protocol settings in `src-tauri/tauri.conf.json` were changed | Keep `assetProtocol.enable` true and `img-src`/`media-src` allowing `asset:` and `http://asset.localhost` |

## Update

| Message | Cause | Fix |
| --- | --- | --- |
| Update is waiting | A chat or background task is still running | Let it finish. For automatic installation, close the window or quit Alter when your work is done |
| No **Update automatically** switch | This build uses another update method | Use **Check for updates** or **View releases** for downloaded copies. Mac builds from a local checkout use **Update** to rebuild from source |
| Update reports a missing Git checkout or a connection error on a downloaded copy | Earlier downloaded builds expected the source checkout | Install the [latest release](https://github.com/iamejaaz/alter/releases/latest) for your platform. Use **Check for updates** in General or **View releases** on older versions |
| `Your local branch has commits that are not on the remote` | You committed locally, so a fast forward is not possible | `git pull --rebase` by hand in the repo |
| `You have local changes to files the update touches.` | Uncommitted edits clash with incoming ones | Commit or stash them, then Update |
| Updated, but the panels still look old | The extension reloaded but open tabs keep the old script | Refresh the GitHub or helpdesk tab |

## Agent browser

| Message | Cause | Fix |
| --- | --- | --- |
| `No Chromium based browser found` | No Brave, Chrome, Edge, Chromium, Vivaldi, Opera or Arc in Applications | Install one. Safari and Firefox cannot be driven |
| `The agent browser started but did not answer` | The browser refused to be controlled or was too slow to start | Try Open browser again. If it stays, update that browser |
| `An earlier agent browser is still open and did not close` | A browser with the agent profile from an earlier run did not quit | Close its window and try again |
| `Node is not installed, so the browser connector can't start` | No `npx` in PATH, Homebrew, or `~/.nvm` | Install Node 18 or newer |
| Tool result `WebSocket error: read ECONNRESET` | The agent browser was closed while the chat was running | Send the message again. Each message starts the browser when it is not running |
| The agent says it cannot use the browser | The chat's Claude Code process started before the setting was turned on | Send the message again. A changed connector list restarts the process |
| Browser pane says `Could not attach to the agent browser's tab.` | The browser was just started | Wait a second, it retries every refresh. If it stays, press **Try again** |
| Browser pane says `No page is open` | The last tab was closed by you, a page or an agent | Press **New tab** |
| Browser pane picture is frozen | The pane only refreshes while the Alter window is visible, or the tab is hung | Bring Alter forward. Reload from the pane |
| Typing in the pane does nothing | The picture is not focused | Click the page in the pane first. A thin frame shows when it has focus |
| A site keeps asking to sign in | The agent window has its own profile, separate from your normal browser | Open browser, sign in there once |

## Connectors

| Message | Cause | Fix |
| --- | --- | --- |
| `... is off for this message. Cannot access the system credential store` | The store is locked, or Alter was refused | Unlock it, or choose **Always Allow** when your system asks, and send again |
| `Its saved values are missing from the system credential store` | The entry was deleted, or you use another system account | Open the connector and enter the values again |
| `That name is already used.` | Two connectors would get the same key, or the name is `browser` | Pick another name |
| Add connector stays disabled | Name empty, or no command, or the URL is still `https://` | Fill them in |
| The model says it has no such tool | The connector failed to start. Claude Code drops a server that does not answer | Run the command and arguments in Terminal. Check the environment lines. For `npx` or `uvx` make sure the program is installed |
| `The app did not answer.` | No internet, or the app is down | **Try again** checks the app again. An app that was connected keeps its sign in |
| `The sign in was not approved or did not finish.` or `The sign in took too long and was stopped.` | The page in the browser was closed, refused, or left open for more than 5 minutes | Click **Try again** and approve it in the browser |
| `This version of Claude Code cannot sign in to apps.` or the same for Codex | The installed version is too old | Run `claude update` in Terminal. For Codex, update the ChatGPT app, or run `npm install -g @openai/codex@latest` if you installed it with npm |
| `Codex already has its own server named ...` | Its `config.toml` has a server that runs a command under the name of an app in Alter, and Codex cannot load both | Click **Disconnect** for that app and connect it again. It then gets another name |
| A connector works in Claude Code chats but not in API chats | Connectors are only passed to Claude Code and Codex | Use a Claude Code or Codex connection for that chat |

## Extension and bridge

| Message | Cause | Fix |
| --- | --- | --- |
| `Not connected to Alter. Open the Alter extension settings and click Connect.` | The extension was never connected to this app | Open the extension settings, **Connect**, then **Allow** in Alter, then **Connect** on that page |
| `The Alter extension is not connected` in a chat | No browser with the extension is open, the extension is off, or it was never connected | Click **Set up the extension** in the notice above the message box, or **Use Alter’s browser**. If the extension is installed, open that browser |
| `The Alter extension is not connected in Brave.` and names another browser | You named a browser that has no connected extension | Add it to that browser under Settings, Browser extension, or tell the chat to use the other one |
| `You chose not to allow this browser.` | You clicked **Don’t allow** in the last 5 minutes | Settings, Browser extension, **Set up** |
| `Only the extension that Alter ships can ask to connect.` | The extension was loaded from a checkout or another folder | Add it from Settings, Browser extension, or connect it with the token |
| `Alter is already asking about another browser.` | Another connection request is open | Answer it in Alter, or wait two minutes |
| `Alter was asked too many times.` | More than 6 connection requests in 5 minutes | Wait five minutes, then click **Connect** again |
| The browser turned the extension off after an update | Developer mode is off in the browser. Browsers turn off extensions loaded from a folder without it | Turn on Developer mode on the extensions page and turn Alter on again |
| `This browser is no longer connected to Alter. Open the Alter extension settings and click Connect.` | The token in the extension does not match `bridge.token`, or the answer on port 8765 was not signed with it (an app older than the extension, or another program on that port) | Click **Connect** in the extension settings. The token changes if the app data folder was reset. Update or rebuild the app when the extension is newer |
| `Alter is older than this extension. Update Alter.` | The extension asked for something this version of the app does not have | Update or rebuild the app |
| `Couldn't open Alter — is the app running?` or `Bridge error 0` | Nothing listening on 8765 | Start Alter. If it is running, check the port, see Start and build |
| `Lost contact with Alter. Check the app is running, then run this again.` | The bridge stopped answering mid run, usually because the app restarted | Start the run again |
| `Alter restarted and lost this run — run it again.` | The run list is in memory and the app restarted | Run it again |
| `The Alter extension was updated. Refresh this page to keep using it.` | The extension was reloaded under an open tab | Refresh the tab |
| `unknown_connection` | The connection id the extension saved no longer exists in Alter | The extension repairs stale ids to the Claude Code connection on load. Reopen the extension settings and pick again |
| `No response — check the Alter app is running.` | Empty answer from the bridge | Start Alter, run again |
| Popup says `Connected · 0 models` | Paired, but Alter has no connections | Add one in Alter |
| No Review with Alter button on a PR | The Frappe plugin is not installed or is older than 0.3.0, the page is not `github.com/<owner>/<repo>/pull/<n>`, or the extension is not loaded | Install or update **Frappe** in **Settings → Plugins**. Then reload the extension, refresh the page |
| No Fix this PR button under a review | The Frappe Support plugin is not installed. The button is also hidden when the verdict is READY or a fix is already prepared | Install **Frappe Support** in **Settings → Plugins** |
| No Summarize and Diagnose buttons on a ticket, or no Fix with Alter button on a GitHub issue | The Frappe Support plugin is not installed or is older than 0.3.0. On a ticket also: the site is not `support.frappe.io` and no helpdesk site is set, or the URL is not `/helpdesk/tickets/<id>` | Install or update **Frappe Support** in **Settings → Plugins**. Set the helpdesk site in the extension settings and grant the site permission |
| `This page changed. Open the panel again.` | The page moved to another ticket or pull request before the run started | Open the panel again on the page you want |
| `This panel is not installed. Install its plugin in Alter, Settings, Plugins.` | The plugin was removed, or the action needs a second plugin | Install the plugin again and refresh the page |
| `This conversation is too long. Start the action again.` | More than 50 turns, or one text over 100,000 letters | Close the panel and start the action again |
| Panel cannot be moved or resized | Extension older than the grab zone fix | Reload the extension, refresh the page. Drag by the header, resize at any edge or corner, double click the header to reset |

## Browser agents

| Message | Cause | Fix |
| --- | --- | --- |
| `can't run fr: …` | `fr` (frappectl) is not installed or not in PATH for the app | Install frappectl. Alter looks in PATH and the usual bin folders |
| `can't run gh: …` | `gh` missing or not signed in | `gh auth login` |
| `fr` prompts for a keychain password during a run, or the run hangs | Frappe credentials are empty, so `fr` uses the keychain | Settings, Frappe Support, Frappe credentials. Import from fr or fill them in |
| `Profile '<name>' not found in frappectl config.` or `Couldn't parse frappectl config` | Import from fr could not read `~/.frappectl` | Run `fr` once by hand to create the profile, then import again |
| `context script not installed` | `~/.claude/skills/frappe-support-diagnosis/scripts/context.py` is missing | Install or update the Frappe Support plugin in **Settings → Plugins** |
| `Unknown JSON field` from `gh pr view` in a review step | Your `gh` is older than a field the skill asked for | Update the Frappe plugin in **Settings → Plugins**, or `brew upgrade gh` |
| `no bench for '<version>'` from `repro.sh` | That repro bench is not configured | Settings, Frappe Support, Repro benches |
| `The agent stopped without an answer (it may have been stopped or hit the session limit).` | The CLI exited with nothing, often the Claude cap | See the session limit row above |
| `run not found` | Polling a run id the bridge no longer has | The app restarted. Run again |
| `The PR changed after this review was drafted, so its comments may point at old code.` | New commits since the review | Run again before posting |
| `fr assistant handoff is only wired for macOS right now` | Not macOS | Use Continue in Alter chat instead |
| Push to PR refused | Pushes are blocked by the push guard in every step except the explicit push, and that step is fast forward only | Use Push to PR after Fix this PR made a commit. If the PR branch moved, run Fix this PR again |
| Verify on bench says a command was blocked, or `bench` says it is not in a bench folder | Older builds started verify in the agent working folder and did not allow `cd`, so a repro bench elsewhere could not be reached | Update Alter. Verify now starts inside the repro bench and may `cd` between repro benches |
| The run's result says parts are unverified | The turn budget ran out | Ask a follow up for the unverified part, it continues the same session |

## Where to look when nothing above matches

- The app's log: run the dev build with `npm run dev` and watch the terminal, or `Console.app` filtered on `alter` for a release build.
- The run's steps: open the folded steps in the panel. Each tool call and its first line of output is there.
- The bridge directly: `curl -H "Authorization: Bearer $(cat ~/Library/Application\ Support/com.ejaaz.alter/bridge.token)" http://127.0.0.1:8765/runs`

| `Claude Code 2.1.x does not support this model; version … or newer is required` | An older `claude` was used for the run | Alter now uses the newest `claude` it can find: PATH, the usual install folders, and the copy the Claude desktop app keeps in `~/Library/Application Support/Claude/claude-code`. A path set with Locate… still wins. If every copy is old, the error shows **Update Claude Code**, which runs `brew upgrade --cask claude-code` or `claude update`. The same button is there for Codex |
| Dictation shows no text on Windows or Linux | Alter transcribes after recording stops | Check [whisper.cpp setup](setup.md#dictation), allow microphone access for desktop apps, select a connected input and click Stop dictation |
| Dictation shows no text on macOS | The mic streams audio to macOS speech recognition, and words appear in gray while you talk; stopping or Return makes them real text | macOS asks once for Microphone and once for Speech Recognition. If either was refused, the mic shows Open Settings. The ▾ next to the mic picks the input device |

Alter syncs the contents of each temporary chat file to disk before replacing the previous save. A failed write leaves the previous file in place.
