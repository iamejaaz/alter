# Connections and sign in

A connection is where Alter sends a chat. Settings, Connections lists them. The selected one is used for new chats, and each chat remembers its own connection, model and effort.

When the list is empty, choose Claude Code, Codex or Custom API. Choose **Terminal account** to use a terminal login or **Alter profile** for a separate account. If the program is missing, both offer **Install** first. For an available login, check the identity and select **Connect**. If prompted to sign in, completing sign-in saves the connection automatically. The list shows **Connected** and your account. Your first saved connection becomes the default. Click **Make default** on another row to change it. Existing chats keep their own connection.

For **Custom API** or a Claude API key, enter the connection details, choose **Start chat** for your first connection. Alter checks a new API connection first, using the server’s model list. It checks again when you save a changed key or Base URL. A rejected key has to be corrected. When the server’s list does not contain your model, Alter says so and Model shows the ones it has. For any problem except a rejected key you can choose **Save anyway**. If you leave setup early, select **Connect an account or API** in chat. The model selector appears once a connection is available. Select the provider name in the composer to change models.

To connect another account or provider, select **Add connection** below your saved connections. Change a connection’s name under **Settings → Connections** and select **Save**. The name stays after you restart Alter. The connection picker and command palette show your label alongside the local provider.

Open a saved Claude Code or Codex connection to **Switch account** or **Disconnect**. Switching uses an Alter profile and leaves your terminal login alone. If the profile is already connected, you can use that connection instead. Switching keeps chats, scheduled messages and routines linked to the replacement account. It starts a fresh provider session and cancels automatic retries for the old account. Disconnecting removes the connection from Alter, including your last one. It keeps your chats and leaves the provider signed in. After disconnecting, choose another connection to continue an affected chat or routine.

If Claude Code or Codex confirms you are signed out during a chat, the account disappears from the model picker. Select **Sign in** in chat. Once Alter verifies the login, you can send your message again.

To refresh the same login, open the saved connection and select **Account options → Sign in again**. A terminal account shares its login with the terminal. An Alter profile refreshes separately.

## API key storage

A new API key is saved in the credential store of your computer: macOS Keychain, Windows Credential Manager or the Linux Secret Service. Alter settings only hold a reference to it. **Settings → Connections** shows **System credential store** or **Alter settings** beside each connection with a key. Tokens of connectors work the same way, see [chat.md](chat.md#connectors).

Keys from older versions stay in Alter settings until you move them. Click **Move** below the connections to move all of them, or open one connection, turn on **Use system credential store** and click **Save**. Alter writes the entry, reads it back and replaces the saved key only when both are the same and the settings could be saved. If the store is locked, refuses or is missing, nothing changes and you can try again. After a move, an old copy can stay for a while in unused parts of the settings file on disk. Make a new key at your provider if that matters to you.

Alter asks the store once for each key and keeps it in memory until you quit. On macOS you may be asked to allow Alter, also after an update, because the free build has no paid Apple signature. Choose **Always Allow** to be asked once per version. If nobody answers, or the store of that account is locked, the message or routine stops with an error after two minutes. For routines that must run while you are away, you can turn the switch off for that connection and enter the key again.

Protected keys stay in the system account that saved them. After changing system accounts, re-enter the key if Alter cannot find it. Use the provider’s direct URL because protected requests do not follow redirects. Changing the server, port or protocol requires a fresh key.

To replace a protected key, enter the new value and save. To return to local settings, turn the switch off and re-enter the key. Duplicates share a reference until you replace a key. Alter removes the old entry when the last connection using it changes or is deleted.

**Going back to an older version of Alter:** versions from 0.2.47 use moved API keys as before. Moved connector values are not known to 0.2.84 and older. Those versions send the reference instead of the token, so the server refuses it. Open the connector there and enter the value again, or turn off **Use system credential store** and enter the values before you go back. The entries stay in the store, so a newer version finds them again as long as you did not change the connector.

Secrets that you save on the page of a plugin go to the credential store too.

## Separate sign-ins for Alter

Choose **Claude Code** or **Codex**. **Terminal account** shares your command-line sign-in. To keep a separate account just for Alter, choose **Alter profile**, select **Sign in** if needed. An Alter profile keeps its own sign-in but uses your skills, plugins, commands, agents, `CLAUDE.md` and the notes Claude Code remembers for each folder from `~/.claude`. Where Windows does not allow links, Alter keeps a copy of `CLAUDE.md` in the profile up to date and leaves a copy you edited alone. You can keep both connections and switch from the model menu. Check the account shown on the connection before you send a message.

You can add as many accounts as you need. When the first Alter profile is in use, **Add connection** offers **Alter profile 2**, then 3 and so on, each with its own sign-in. Rename a connection to tell them apart, for example "Client". When you disconnect an account, its sign-in stays on this computer, and the next account you add with that number finds it again. Use **Switch account** to change it.

**Going back to an older version of Alter:** 0.2.84 and older know one Alter profile for each agent. Remove connections with Alter profile 2 or higher before you go back, because those versions would run them on the first Alter profile or fail to start them.

Switching profiles in a chat starts a new provider session and sends earlier chat context to the selected account. Start a new chat if you want to keep those conversations separate. Each profile has its own usage readings. Terminal sign-in fallback is available only for the shared profiles.

## Environment settings for one connection

Open a Claude Code or Codex connection and expand **Environment settings** to give it its own variables, one `KEY=value` per line. Examples are a proxy, a longer timeout, or a router for Claude Code with `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`. They apply to every run Alter starts for that connection, also routines, titles and the sign-in check. The next message in an open chat uses the new values.

- The values go into the credential store of your computer unless you turn that off for the connection. If the store is locked, the message stops with an explanation. It never runs without your settings, because that could use another account or server.
- `ANTHROPIC_BASE_URL` needs a token of its own on a connection with a Claude sign-in. Otherwise Claude Code would send your sign-in to that address.
- Alter sets `PATH`, `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and names that start with `GIT_`, `DYLD_` or `LD_` itself, so it refuses them.
- If two saved connections use the same sign in, or both use a Claude API key, Alter refuses the settings, because both would get them. Keep only one of the two.
- Versions 0.2.84 and older ignore these settings.
- **Switch account** keeps them. Remove a token there if you want the new account to be used.

## 1. OpenAI compatible endpoint

**Custom API → Other** uses OpenAI Chat Completions. For example, entering `https://api.example.com/v1` previews `https://api.example.com/v1/chat/completions`. If you paste the full request URL, select the suggested base URL to remove the suffix. The preview and suggestion omit embedded credentials, query parameters and fragments. Put the key in **API key**. OpenAI Responses and Anthropic Messages require different protocols. Ask your provider for a Chat Completions endpoint if it offers one.

Under **Custom API**, the DeepSeek shortcut fills the URL and model. It stays available until you add DeepSeek. **Other** opens a form for any compatible endpoint. For remote servers, enter an HTTP or HTTPS URL, model and API key to save it. For a provider Alter knows, Model suggests that provider’s models. You can also enter your own model ID. Use the arrow keys and Enter to pick a suggestion, or Escape to dismiss the list. Editing connection details clears the previous test result.

Click **Find models** on a new or saved connection to request the server’s model list from `<Base URL>/models`. Open **Model** to browse the results, or type to filter them. Refreshing the list leaves your current model in place. If the server doesn't list models, enter the ID manually. Changing the URL or API key clears the results.

Under **Custom API**, for **Ollama** (`http://localhost:11434/v1`) or **LM Studio** (`http://localhost:1234/v1`), start the local server before choosing **Find models**. The API key is optional on localhost, 127.0.0.1 and ::1 unless your server requires authentication. Routines can run on these connections too.

If you close Settings while editing a connection, return to **Connections** to resume your draft. Unsaved changes stay in memory until you save, cancel or quit Alter. **Cancel**, **All connections** and Escape all ask before they discard your edits.

- Keys are stored only on this device, see [API key storage](#api-key-storage).
- Under **Diagnostics**, **Test** sends a short request without streaming. If the server denies access (HTTP 403), check your API key or use **Find models** to choose another ID. Test the new model before saving, since the server may list models your account can't use.
- **Test stream** sends only `ping` and waits up to 30 seconds for streamed text and a complete response. It sends no chat history, attachments, tools or reasoning effort. A regular reply can pass **Test** while failing **Test stream**. Both tests may use API credits.
- Gemini models run without tools, because the OpenAI format cannot carry the thought signature Gemini needs for tool round trips.
- A temporary failure retries the selected connection. Alter never tries a different saved account on its own.

## 2. Claude Code

A connection with base URL `claude-code://local`. Alter runs the `claude` CLI with your Claude subscription. No key or URL.

Choose **Claude Code → Use a Claude API key** to use API credits instead. This option requires a Claude API key even if the CLI is signed in to your subscription. If checking the installed CLI fails, select **Retry**.

**How Alter finds the CLI:** an app opened from Finder or the Dock only gets the bare system PATH. So at startup Alter asks your login shell (`$SHELL -ilc`, 5 second limit) for the PATH Terminal uses and adds the usual install folders: Homebrew, `~/.local/bin`, `~/.claude/local`, `~/.npm-global/bin`, every Node version under `~/.nvm` and fnm, Volta, Bun, pnpm, Yarn, asdf and mise shims, `~/.cargo/bin`. Every program Alter starts (`claude`, `codex`, `gh`, `fr`, `git`, `npx`) is found through that PATH (`fix_path` and `find` in `src-tauri/src/local_cli.rs`). The answer is kept in `shell-path` in the app data folder, so only the first start waits for the shell. Every later start uses the saved one and asks again in the background. A changed PATH is used right away on macOS and at the next start on Linux.

**Updates:** below the connections, Settings shows the installed version of Claude Code and Codex and says when a newer one is out. Alter looks this up when you open **Connections**, at most once a day, in the public npm or Homebrew list your copy comes from. It never installs anything by itself. **Update** runs the tool that installed it: `claude update`, `brew upgrade` or `npm install -g`. The command is shown while it runs. Keep Alter open until it is done, because quitting stops the update. Alter does not update an agent while it works in one of your chats or browser runs, and a message you send during an update starts when the update is done. Sessions of that agent in a terminal are yours to close first. If the update fails you can run it in Terminal. A copy inside the Codex, ChatGPT or Claude app updates with that app. On Windows the update runs in a PowerShell window. If a chat fails because the agent is too old, the same update is offered there.

**Status:** Settings runs `claude auth status --json` and shows `Connected · <email>` for a saved, authenticated account or `Sign in required` when signed out.

**Sign in:** the button runs `claude auth login --claudeai` in the background, opens the login URL in your browser, and waits up to 5 minutes. If the browser did not open, click **Open the sign in page**. **Cancel sign in** stops the wait, and in a chat the button is called **Cancel**. The sign in of a new connection goes on when you close Settings or open another page there, and Alter adds the connection when it worked. For the shared profile, **Sign in from Terminal instead** opens Terminal on the same command.

**Models:** the composer offers the models that your installed Claude Code offers for this account, plus an effort level per chat. When Claude Code does not answer, it shows a short built in list. When Claude Code replaces a retired model with a newer one, the chat moves to the newer one and Alter says so.

**Permissions:** see [chat.md](chat.md). In Auto mode Claude Code runs with bypassed permissions. In Ask first mode every edit and every command that can change something shows a card you must answer. Claude Code runs simple commands that only read or print, such as `ls` and `echo`, without one, and commands your own Claude Code rules allow. In Accept edits, edits inside the chat folder run too.

**Session continuity:** each chat keeps its Claude session id and resumes it, so follow ups are fast. The session is tied to the folder the chat runs in.

## 3. Codex

A connection with base URL `codex://local`. Alter runs `codex app-server` over stdio with your ChatGPT plan. It stays open between messages, so the next message starts faster, and closes after 30 idle minutes.

**How Alter finds it:** the same PATH as above, then inside any app in `/Applications` or `~/Applications` whose name contains Codex or ChatGPT, looking for a file named exactly `codex` (the app's own `Codex` program is skipped).

**Not found?** The card shows **Install**, which opens Terminal on `npm install -g @openai/codex` (or `brew install codex` without npm), and **Locate…**, which lets you pick the `codex` file or the app that contains it. Alter checks the pick answers `--version` and remembers it in `cli-paths.json` in the app data folder. Claude Code's card has the same two buttons. There, Install runs Anthropic's installer. If the shared npm folder is locked, Codex is installed into `~/.npm-global` instead. The last line in Terminal says whether the install or update finished.

On Windows, **Install** and **Sign in from Terminal instead** open Windows PowerShell. Codex installation requires Node.js with npm. Follow the prompts. An install or update ends with a line that says whether it finished. Then press Enter to close the console. Alter checks the CLI again when you switch back.

**Status:** Settings uses `codex login status` without sending a message. Connected indicates a saved local login. If the provider rejects an expired session when you send a message, select **Sign in** next to the error in the chat, or use **Account options** to sign in again.

**Sign in:** the button runs `codex login` and waits for the browser flow, same as Claude Code.

**Plan requirement:** Codex needs a ChatGPT Plus, Pro, Team or Enterprise plan. A free account shows `This ChatGPT account can't use Codex`.

**Modes:** Auto maps to `approvalPolicy: never` with full access, Ask first and Accept edits to `untrusted` with workspace write, Plan and Chat only to read only. Questions and approvals show as cards.

**Models:** the composer loads the available model list from Codex app-server. Pick **Default** to let Codex choose, or select an available model for this chat. A failed or empty lookup offers **Retry**.

## Switching connection for a chat

Click the model name beside Send, then choose **Connection**. The same menu shows the available models, reasoning effort, context usage and the cost of a Claude Code chat at API prices. It changes that chat only and is remembered on it, also when the chat goes to another connection and comes back. In a new chat, the model you pick also becomes the one that later new chats on this connection start with. A new Claude Code or Codex chat starts with **Medium** reasoning, and so do handoffs and routines. The model button names the reasoning effort. **Max** is the slowest: even a short request can take several minutes. If an API model refuses the chosen reasoning, Alter sends the message without it, sets the chat to **Default** and says so.

**Speed** appears in the same menu when the selected model has a faster option. For Codex it lists what Codex offers for the model, such as **Fast**. For Claude Code it shows **Fast** when the CLI says the model and the account can use it, which on a subscription needs usage credits. Alter looks again after ten minutes when it was not available. Fast costs more, so it is off in every new chat, applies to that chat only and returns to Default when you change the model or connection. While it is on, the model button names the chosen speed. Claude Code connections with an API key do not offer it.

A message scheduled or queued into a chat you are not looking at uses that chat's own connection.

Retries, summaries and suggested replies stay on the selected connection. Codex compacts its own session. Without a session, Alter uses a local transcript excerpt. No backup provider receives the chat automatically.

## Deleting a connection

Open the connection in Settings, Connections and choose **Delete**. For Claude Code and Codex the button is **Disconnect**. The question names the routines that will stop and, for the default connection, the one new chats will use. Chats that used it keep their history. Queued messages wait until you explicitly choose a replacement.

## Related

- Errors from sign in and connections: [troubleshooting.md](troubleshooting.md#connections-and-sign-in)
- The panel of the browser extension uses these connections: [bridge-and-extension.md](bridge-and-extension.md)

## Usage and limits

Click **Usage** above the command palette to see all connected Claude Code and Codex subscriptions together. Terminal and Alter profiles have separate readings. Type `/usage` to see the latest five-hour and weekly limits for the selected Claude Code or Codex subscription. Reset times use your local clock. When a reset time passes, that percentage disappears until the provider sends a new reading. Alter asks Claude Code or Codex for the current limits each time you open the window, unless the last reading is less than a minute old. This starts the CLI for a moment and uses no model call. When the check fails, for example offline or with an older CLI, the last reading stays with its time. **No reading yet** means the provider hasn’t reported that limit yet. Alter keeps the last reading after a restart and shows when it was read. Some accounts only report a weekly limit.

Expand **Tokens used** in the same window for a chart of the last 7 or 30 days and the tokens of each model. Point at a bar to see that day.

- Alter counts them on your computer from the logs that Claude Code and Codex keep, in your own folders and in all Alter profiles. Work outside Alter counts too. Nothing is sent anywhere.
- The first count reads every log of the last 30 days and can take a minute with many long chats. It stops when you close the window and goes on from there next time. After that only new lines are read. The counts, without any chat text, are kept in `usage-history.json` in Alter's data folder.
- A message that is logged more than once counts once. The bars and the total add input and output. Cached input has its own column because it is much larger and much cheaper.
- API connections are not included, and Alter shows no prices. Chats whose logs were deleted are missing.

For an OpenAI-compatible connection, `/usage` shows input, output and cached input tokens reported for the last completed request in this chat. One turn can include several requests when tools run. The counts cover only the latest request and omit values the server did not report.

API connections without token counts and Claude Code with an API key show that limits are unavailable. Opening the dialog makes no model call and adds nothing to chat history.

Opening another connection starts at the top of its form. Typing a model ID keeps your position.

Scheduled routines with a selected **Claude Code (Alter profile)** connection keep using that profile in the background.
