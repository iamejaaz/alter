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
| `Denied ·` beside a step | You or a rule of Alter did not allow this call, so it did not run | Expand the steps to see it. Tell the model what to do instead |
| `Failed ·` beside a Claude or Codex step | The agent reported that this tool call failed. A Codex command is marked when it ends with a nonzero exit code | Expand the steps to find the command. Check the final reply to see whether the agent recovered. |
| `Claude Code isn't installed` or `Codex isn't installed` while it runs fine in Terminal | Alter could not find it in your login shell's PATH or the usual install folders, for example the shell profile prints a prompt and takes longer than 5 seconds, or the program lives in an unusual folder | Use **Install** on the card in Settings, Connections, or **Locate…** and pick the file `which codex` prints in Terminal (or the app that contains it) |
| `did not answer --version, so it does not look like the codex CLI.` after Locate | The picked file is not the CLI, for example the app's own window program | Pick the app itself and let Alter search inside it, or the file `which codex` prints |
| `This version of Claude Code is too old for Alter.` after **Sign in** | The installed Claude Code has no sign-in command that Alter can use | Run `claude update` in Terminal, then choose **Sign in** again |
| `Sign in required` under Claude Code | `claude auth status` reports logged out | Click Sign in, finish in the browser. If the browser did not open use the link under the button, or Sign in from Terminal instead |
| `Claude Code isn't signed in, or its login expired. Sign in to continue.` in a chat | The CLI refused with an auth error | The Sign in button appears next to the error. Same flow |
| `Claude Code isn't installed.` in a chat | The `claude` program was moved or removed | Settings, Connections, Claude Code, **Install**, or **Locate…** if you still have it |
| `Couldn't start Claude Code (…)` | The program was found but did not start | Run `claude --version` in Terminal. Reinstall if it fails |
| `Can't reach Claude. Trying again, 4 of 10` while a Claude Code chat works | No internet, or a network that blocks Claude | Check the connection. Claude Code tries again by itself and the text goes away when it answers. If it stays away for more than about three minutes, the task stops and Alter continues it when Claude can be reached again. `Claude is not answering` means its servers returned an error |
| `Claude Code could not start.` in a chat | Claude Code closed before it answered, for example because of a connector or a setting it cannot read | Read the Claude Code error output under the message. Alter hides the connection's API key and connector keys in it. Fix what it names, then send again |
| `Claude Code process closed — try again.` | The CLI exited mid turn | Send the message again. The chat resumes its session |
| The page in your browser was closed during a sign in | Alter still waits for it, up to 5 minutes | Click **Open the sign in page**, or **Cancel** and then Sign in again |
| `Sign in timed out after 5 minutes. Try again.` | The browser flow was not completed | Click Sign in again and finish in the browser |
| `Codex isn't installed.` | Neither `codex` in PATH nor `/Applications/Codex.app` | Install the Codex app or `codex` CLI |
| `Codex isn't signed in, or its login expired. Sign in to continue.` in a chat | The saved login no longer works | Click **Sign in** next to the error |
| `This ChatGPT account can't use Codex.` | Free ChatGPT plan | Codex needs Plus, Pro, Team or Enterprise, or sign in with another account |
| `Codex didn't start within a minute.` or `Codex closed unexpectedly.` | The app server did not come up | Read the Codex error output under the message. Run `codex --version` in Terminal. Reinstall if it fails |
| `No models found. Enter a model ID manually.` after **Find models** | The endpoint answered but has no models route | Nothing to fix. Type the model name yourself |
| `The API key was rejected.` in a chat, or 401 or 403 in a test | Wrong key, or the key has no access to the model | Check the key on the provider's site |
| `Nothing answers at the address of this connection (HTTP 404).` or `This address answered with a web page, not with an API.` | The Base URL is not the API root, often because `/v1` is missing | Correct the Base URL, for example `https://api.openai.com/v1`, then choose **Find models** |
| `This provider doesn't have that model.` | The model was retired, or its name is wrong | Choose another model in the model menu, or change the model of the connection in Settings |
| `… is out of credits.` | The API account has no balance left | Top it up on the provider's site |
| `… is rate-limited right now.` | Too many requests or tokens in a short time | Wait a moment. Alter already tried again by itself |
| `Alter couldn't reach …` | No internet, a VPN or proxy, or a wrong Base URL | Check the connection and the Base URL |
| `Could not run Git, because it is not installed on this computer.` | Repositories, plugins and Undo need Git | Install it from [git-scm.com](https://git-scm.com), then try again |
| `EACCES: permission denied` while Codex installs in Terminal | The shared npm folder belongs to the system | Wait. Alter then installs Codex into `~/.npm-global` in your home folder |
| `Installing Codex needs Node.js.` or `needs Node (npm) or Homebrew` | Codex is installed with npm | Install [Node.js](https://nodejs.org), then choose **Install** again |
| Test fails with a connection error | Wrong Base URL, or the host blocks the request | The URL must end at the API root, for example `https://api.deepseek.com`. Alter adds `/chat/completions` |
| `<name> was unavailable — switched to <other>` | Older versions switched automatically when a provider failed | Update Alter. Retries now stay on the selected connection |
| `Claude Code session limit reached.` | Your Claude plan's session, usage or weekly cap | Wait for the reset in the message, or use an HTTP connection meanwhile. All Claude models share the cap |

## Chat

| Message | Cause | Fix |
| --- | --- | --- |
| Alter couldn’t open your chats | The chat folder or its index couldn’t be read. Alter pauses startup before writing anything. An index with damaged text does not stop Alter: it lists the chats from their files, last used first, and keeps the old index as `_order.json.damaged`. | Check the file named in the error and its permissions, then choose **Try again**. Keep the original files when restoring from a backup. |
| Your last changes aren’t saved. Alter’s storage is full | Settings, routines, projects, memories, skills and scheduled messages share about 5 MB with your drafts and the messages you set aside. Chats are kept in files and do not count | Remove long drafts, messages you set aside or skills you don’t use, then choose **Try again** before you quit |
| Chat changes aren’t saved yet | A disk write failed. The latest changes are still in memory. | Keep Alter open, check available space and write access, then choose **Retry save**. Alter also retries automatically. |
| `Folder picker is only available in the desktop app` | You are on the Vite dev page in a browser | Use the Tauri window |
| `The app was quit while you were working. Please continue from where you left off.` appears in a chat | Alter quit or restarted while that chat was running, on Claude Code, Codex or an API connection, so it resumes the turn on the next start, every time this happens. If three resumes in a row end without any answer or step, it stops and waits for you. The dead turn's empty reply is removed first, so only one resume shows | Nothing to do. In development every Rust change restarts the app, so avoid long jobs while editing `src-tauri` |
| `Alter is not allowed to open this folder` | Your user has no right to enter the folder of this chat, or a folder above it | Choose another folder, or change its permissions |
| This chat’s folder was moved or deleted | The folder attached to this chat is no longer at that path | Select **Choose folder** and pick its new place, or put the folder back and select **Check again** |
| A permission or question card appeared and I cannot type | The turn is waiting for the card | Answer, Skip or Deny. Esc interrupts the turn |
| Message says `Will be read after the current step` and nothing happens | The running turn has not reached a step boundary | Press Esc to interrupt it now, or × on the bubble to drop the message |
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
| Update is waiting | A chat, a background task or a program in a terminal of Alter is still running | Let it finish or stop it, or choose **Force update** in **Settings → General**, which stops it. For automatic installation, close the window or quit Alter when your work is done |
| No **Update automatically** switch | This build uses another update method | Use **Check for updates** for downloaded copies. Mac builds from a local checkout use **Update** to rebuild from source |
| Update reports a missing Git checkout or a connection error on a downloaded copy | Earlier downloaded builds expected the source checkout | Install the [latest release](https://github.com/iamejaaz/alter/releases/latest) for your platform. Use **Check for updates** in General |
| `Your local … has commits that are not in …, so it can't be fast forwarded.` | You committed locally, so a fast forward is not possible | `git pull --rebase` by hand in the repo |
| `You have local changes to files the update touches.` | Uncommitted edits clash with incoming ones | Commit or stash them, then Update |
| A page still shows an old button of the extension | The extension reloaded but open tabs keep the old script | Refresh the tab |

## Agent browser

| Message | Cause | Fix |
| --- | --- | --- |
| `No Chromium based browser found` | No Brave, Chrome, Edge, Chromium, Vivaldi, Opera or Arc in Applications | Install one. Safari and Firefox cannot be driven |
| `The agent browser started but did not answer` | The browser refused to be controlled or was too slow to start | Try Open browser again. If it stays, update that browser |
| `An earlier agent browser is still open and did not close` | A browser with the agent profile from an earlier run did not quit | Close its window and try again |
| `Needs Node.js 18 or newer` | No `npx` in PATH, Homebrew, or `~/.nvm` | Install Node 18 or newer |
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
| `Not connected to Alter. Click Connect above.` or the title `Connect to Alter` in the panel | The extension was never connected to this app | Click **Agree and connect** in the panel or in the extension settings, then **Allow** in Alter, then **Connect** on that page |
| `The Alter extension is not connected` in a chat | No browser with the extension is open, the extension is off, or it was never connected | Click **Set up the extension** in the notice above the message box, or **Use Alter’s browser**. If the extension is installed, open that browser |
| `The Alter extension is not connected in Brave.` and names another browser | You named a browser that has no connected extension | Add it to that browser under Settings, Browser extension, or tell the chat to use the other one |
| `You chose not to allow this browser.` | You clicked **Don’t allow** in the last 5 minutes | Settings, Browser extension, **Set up**, or **Go to** your browser if the steps are still open |
| `Only the extension that Alter ships can ask to connect.` | The extension was loaded from a checkout or another folder | Add it from Settings, Browser extension, or connect it with the token |
| `Alter is already asking about another browser.` | Another connection request is open | Answer it in Alter, or wait two minutes |
| `Alter was asked too many times.` | More than 6 connection requests in 5 minutes | Wait five minutes, then click **Connect** again |
| The browser turned the extension off after an update | Developer mode is off in the browser. Browsers turn off extensions loaded from a folder without it | Turn on Developer mode on the extensions page and turn Alter on again |
| `This browser is no longer connected to Alter.` | The token in the extension does not match `bridge.token`, or the answer on port 8765 was not signed with it, for example by another program on that port | Click **Connect**. The token changes if the app data folder was reset |
| `Alter is not open. Open it on this computer.` | Nothing answers on port 8765 | Start Alter. The panel goes on by itself and keeps your text. If Alter is running, check the port, see Start and build |
| `This Alter app is too old. Update Alter in its Settings.` | The extension is newer than the app | Update or rebuild the app |
| `This Alter app is too old. Update Alter in its Settings, then click Connect.` | The extension came from a browser store and the app does not know that copy yet | Update the app, then click **Connect** |
| `Update the Alter extension: Alter, Settings, Browser extension.` | An older extension asked for something that is gone | Set the extension up again there, then refresh open tabs |
| `Alter is still starting. Try again in a moment.` | The window of Alter is still loading | Wait a few seconds |
| `Alter did not answer in time. Try again.` | The window of Alter was busy | Try again. The same message is never sent twice |
| `Alter was updated.` with **Reload** | The extension has newer files | Click **Reload** |
| `Add a connection in Alter to start chatting.` | Alter has no connection | Add one under Settings, Connections |
| A connection is grey in the model menu | The line under it says why | Follow that line |
| `This Codex cannot limit what a panel chat reads. Update Codex to use it here.` | This Codex version has no working file limits | Update Codex, or pick another connection |
| `Codex cannot be used in the panel on Windows yet.` | Codex cannot limit what a chat reads on Windows | Pick another connection, or use Codex in Alter |
| `This chat's connection was removed. Start a new chat.` | The connection was deleted in Alter | Start a new chat |
| `This chat now works in a folder. Go on in Alter.` | You gave the chat a folder | Go on in Alter |
| `This chat is not in Alter any more.` or `This chat was deleted in Alter.` | The chat was deleted, or it did not start in the panel | Start a new chat |
| `Three panel chats are already working. Wait for one to finish.` | Three is the most at the same time | Wait, or stop one |
| `This may not have been read:` and your message | The answer ended before Alter could tell that this message was read | Look at the answer, then send the message again if it is missing |
| `This question was already answered.` | The card was answered in Alter or in another window | Nothing to do |
| `This is too long to show here. Open it in Alter.` | The card has more than 12,000 characters, or a part that the panel cannot show | Click **Open in Alter** and answer there |
| `This can only be allowed once.` | **Allow in this chat** works only for single steps on a known site | Click **Allow once** |
| `Alter cannot read this page. You can still chat.` | Browser pages and extension stores cannot be read | Send without the page |
| `The page changed. Press Send again to send this one.` | The tab went to another page before it was read | Press **Send** again |
| `A panel chat can read only its own folder and skills. The user can give this chat a folder in Alter.` | A chat in the panel wanted a file elsewhere | Open the chat in Alter and give it a folder |
| `This place is private, a panel chat cannot change it.` | The file holds keys or sign ins, or belongs to Alter | Change it yourself |
| A skill does not load in the panel on Claude Code | The skill runs a command while it loads | Ask the chat to read the skill and run the command, or use it in Alter |
| `gh` or another command has no network in the panel | The chat runs on Codex | Use Claude Code or an API connection, or go on in Alter |
| No button of a plugin on a page | The plugin is not installed or too old, or the page is not one it names | **Settings → Plugins** shows the sites. Update the plugin and refresh the page |
| A command says that `gh` is not found or not signed in | `gh` missing or not signed in | `gh auth login` |

## Where to look when nothing above matches

- The app's log: run the dev build with `npm run dev` and watch the terminal, or `Console.app` filtered on `alter` for a release build.
- The steps of a chat: open the folded steps in Alter. Each tool call and its output is there.
- The bridge: `curl -i http://127.0.0.1:8765/connections` answers `401` when Alter runs. Requests must be signed, so more than that needs the extension.

| `Claude Code 2.1.x does not support this model; version … or newer is required` | An older `claude` was used for the run | Alter now uses the newest `claude` it can find: PATH, the usual install folders, and the copy the Claude desktop app keeps in `~/Library/Application Support/Claude/claude-code`. A path set with Locate… still wins. If every copy is old, the error shows **Update Claude Code**, which runs `brew upgrade --cask claude-code` or `claude update`. The same button is there for Codex |
| Dictation shows no text on Windows or Linux | Alter transcribes after recording stops | Check [whisper.cpp setup](setup.md#dictation), allow microphone access for desktop apps, select a connected input and click Stop dictation |
| Dictation shows no text on macOS | The mic streams audio to macOS speech recognition, and words appear in gray while you talk; stopping or Return makes them real text | macOS asks once for Microphone and once for Speech Recognition. If either was refused, the mic shows Open Settings. The ▾ next to the mic picks the input device |

Alter syncs the contents of each temporary chat file to disk before replacing the previous save. A failed write leaves the previous file in place.
