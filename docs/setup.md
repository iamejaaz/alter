# Setup

## Install a release

Download the [latest release](https://github.com/iamejaaz/alter/releases/latest) for your system. Choose a Mac disk image for Apple Silicon (`aarch64`) or Intel (`x64`, when available), a Windows x64 installer, or a Linux amd64 AppImage or Debian package. See [installation instructions](../README.md#install) for first launch. Downloaded copies do not need a Git checkout, Node, or Rust to open the app.

Repositories, plugins and Undo need [Git](https://git-scm.com). Installing Codex needs [Node.js](https://nodejs.org) or Homebrew. The agent browser and connectors that start with `npx` need Node.js 18 or newer.

## Dictation

Click **Dictate** in the composer, or press `⇧⌘D` (`Ctrl+Shift+D` on Windows and Linux) to start and stop. You can change the keys in **Settings → Shortcuts**. Allow microphone access when prompted. Click **Stop dictation**, or press Enter or Escape in the message box, to put the words in your draft. They go in at the cursor and replace any text you have selected. A click on **Send** does the same first. Review the message, then send it. On macOS, allow Speech Recognition too. The Mac shows a live preview as you speak. Click anywhere in the text to move the preview there. If you open another chat while you dictate, the words shown so far stay in the draft of the chat you left. Opening **Settings** stops dictation and adds the words to your draft.

On macOS, dictation uses the language of your Mac. To speak another one, choose it in **Settings → General → Dictation language**.

If Alter mishears a name or a term, add it in **Settings → General → Words for dictation**. Separate up to 100 of them with commas. They help recognition and are never added to the text by themselves.

On Windows and Linux, set up offline transcription once.

1. Install [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and put the folder containing `whisper-cli.exe` or `whisper-cli` on your PATH.
2. Put the multilingual [ggml-base.bin model](https://huggingface.co/ggerganov/whisper.cpp/tree/main) in `%APPDATA%\com.ejaaz.alter` on Windows or `~/.local/share/com.ejaaz.alter` on Linux (under `$XDG_DATA_HOME` if set). Alternatively, set `ALTER_WHISPER_MODEL` to the model’s absolute file path.
3. Restart Alter so it sees the new environment. Try a short sentence. Text appears after you stop. Recording stops automatically at two minutes. Stop before you switch chats, or the recording is discarded. If you switch while it says **Finishing**, the words go to the draft of the chat you left.

Alter holds the recording in memory and pipes it to whisper-cli on this computer.

## Requirements for building from source

- macOS, Linux or Windows.
- Rust stable, Node 20.19 or 22.12+. On macOS, Xcode Command Line Tools (`xcode-select --install`). On Linux, `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`.
- For Claude Code connections: the `claude` CLI on your PATH and signed in. See [connections.md](connections.md).
- For the panel beside a page: the [browser extension](bridge-and-extension.md#install-the-extension). A skill may need more, such as `gh` signed in.

## Run in development

```sh
npm install
npm run dev
```

`npm run dev` starts Vite on port 5173 and the Tauri shell. The front end hot reloads. A change under `src-tauri/src` rebuilds the Rust side and restarts the app.

## Build

```sh
npm run tauri build
```

The `.app` and `.dmg` land in `src-tauri/target/release/bundle/`. A Mac app installed from a local Git checkout can update itself. See Daily use below.

## Updating

Only one copy of Alter can use your data folder at a time. A replacement waits briefly for the previous copy to exit during an update.

When a newer version exists, an **Update** button appears on the left rail, above **Usage**. Click it to choose **Update and restart**. While a chat is working, choose **Update now**, which stops the work after asking, or **Update when work finishes**. Where Alter can't install it for you, the button opens **Settings → General** with the download. If a check or download fails, the button says **Retry update** and a click tries again. If the installation fails, it says **Update failed** and opens **Settings → General**, which shows the reason.

In **Settings → General**, supported macOS, Windows and Linux AppImage builds show the installed version and an **Update automatically** switch. It starts on. Alter verifies the signature of each update before installation. Automatic installation waits until work has finished and you close the window or quit. A minimized window, or one hidden with Cmd H, still counts as open. A program that runs in a terminal of Alter, such as a development server, counts as work until you quit. Turn the switch off to choose when to install. You can always click **Update** to install the latest release and restart Alter once work finishes.

For **Debian and Ubuntu (.deb, amd64)**, choose **Settings → General → Check for updates** and select **Download .deb**. Copy the APT command shown in Settings. Wait for work to finish, quit Alter and run the command in the folder containing the download. Check that the filename matches the package you downloaded from the official release. Review APT’s proposed upgrade before confirming. Reopen Alter with the same Linux account and check the version in Settings. You can also open the downloaded package with your system’s software installer. There is no need to uninstall Alter or remove your chats and preferences.

For other packages and older versions, **Settings → General → Check for updates** compares your installed version with the latest public release. If a newer version is available, select **Get installer** to open that release on GitHub. Download the installer for your system. Wait for your chats to finish, then quit Alter and install the new version. Older versions may show **View releases** or you can [open the download page directly](https://github.com/iamejaaz/alter/releases/latest).

For Mac builds installed from source, **Settings → General → Update** checks the Git checkout and builds the replacement. In development the button updates the checkout and Vite or Tauri reloads changes. **Update** in the settings of an extension that was loaded from a checkout does the same.

## Where state lives

| What | Where |
| --- | --- |
| Chats | One file per chat in `~/Library/Application Support/com.ejaaz.alter/chats/` |
| Settings, memories, routines, skills, projects, scheduled messages | The app's web storage, keys prefixed `alter.` (`alter.settings`, `alter.conversations`, `alter.memories`, `alter.routines`, `alter.skills`, `alter.projects`, `alter.scheduled`, `alter.theme`, `alter.folder`, `alter.activeProject`) |
| Files of panel chats | `~/Library/Application Support/com.ejaaz.alter/panel/<chat>`, deleted with the chat |
| Phones of remote control | `~/Library/Application Support/com.ejaaz.alter/remote.json`, and `remote.log` for what they did, without chat text |
| Bridge pairing token | `~/Library/Application Support/com.ejaaz.alter/bridge.token` (dev builds use the `alter` identifier) |
| Image attachments, snapshots, routine schedules | `~/Library/Application Support/com.ejaaz.alter/attachments`, `snapshots`, `state.json`, `runs.json` |
| Bundled skills | `plain-writing` and `alter-plugin` are installed into `~/.claude/skills` on every start, and refreshed when the bundled copy changed. Other skills come from the plugins in **Settings → Plugins** |
| Approved memories | Saved locally in Alter and included in future chats and scheduled runs |
| Extension settings | The extension's own storage: `token`, `browserId`, `tabOrigins`, `panels` and the open chat and draft of each window |

The dev build and the installed app keep web storage apart (`~/Library/WebKit/alter` and `~/Library/WebKit/com.ejaaz.alter`), so settings changed in one don't show in the other. Chats are files and are shared.

## Privacy

Alter has no telemetry, analytics or crash reports. There is no Alter server. Alter contacts your model providers, GitHub, npm or Homebrew for agent updates, and the sites, tools and connectors that you or an agent use. This is the whole list:

| What | When | What it gets |
| --- | --- | --- |
| Your model providers | When you or a routine send a message. Also for titles, suggestions, summaries and memory | The messages, files and tool results of that chat |
| Claude Code and Codex | They run on your computer and contact their own services. The Usage window asks them for your limits | What they send, including usage data of their own, follows their settings, not Alter's |
| GitHub | For a newer Alter: when it starts and then regularly. For pull requests, link cards and notifications: while you use them, through your `gh` sign-in | The usual request, no chat text |
| npm or Homebrew | When you open Connections in Settings, for the newest version, at most once a day for each | The usual request |
| Your git remotes | When a worktree or a plugin is made or updated | What git sends |
| Playwright on npm | When the agent browser is used and has no Chromium yet | The download request |
| iroh relay servers | Only on a Mac with remote control on. They connect your phone and your Mac | Encrypted data they cannot read, and the internet addresses of both |
| Google | Only when your phone gets a notice from your Mac | An encrypted notice, no chat text |
| Apple | Only while you dictate on a Mac. macOS decides whether it recognizes speech on the Mac or on Apple's servers | Your voice |
| Sites, search, tools and connectors | When you or an agent open or call them. Agents search the web through DuckDuckGo or their own provider | What the page, search or tool needs |

Chats, memories and settings stay in the places above. New API keys and connector tokens go into the credential store of your computer. Older keys that you have not moved stay in Alter's settings in plain text.

## Background service

Closing the window leaves Alter in the tray. Open it again from the tray icon or by starting Alter again. See [routine scheduling](routines.md) for wake and pause behavior.

### Windows

Turn on **Settings → General → Background routines** to run enabled routines while the window is closed. This starts off. Turn on **Launch at login** separately if you want Alter to start in the tray when you sign in. Choosing **Quit** from the tray stops Alter.

### Linux

Use a desktop session that starts the systemd user target `graphical-session.target`. Turn off **Launch at login** first to avoid two startup requests. Wait for work to finish and quit Alter. From this checkout, run the following as your own user. Pass the absolute path to your installed executable or AppImage, or omit it if `alter` is on your PATH.

```sh
./scripts/install-service.sh /usr/bin/alter
systemctl --user status com.ejaaz.alter.service
```

The unit in `$XDG_CONFIG_HOME/systemd/user` (normally `~/.config/systemd/user`) starts Alter hidden now and at desktop login. It restarts Alter even after **Quit**. To stop it and remove the unit, wait for work to finish and run `./scripts/uninstall-service.sh`. Remove it before changing the executable path.

### macOS

To keep Alter running after you quit, install its launch agent.

```sh
npm run tauri build
cp -R src-tauri/target/release/bundle/macos/Alter.app /Applications/
./scripts/install-service.sh
```

This writes `~/Library/LaunchAgents/com.ejaaz.alter.plist` and loads it. Remove it with `./scripts/uninstall-service.sh`. Pass a different app path as the first argument if the app is not in `/Applications`.

## Notifications

A notification carries its chat, so a click shows the window and opens that chat. On Windows and Linux the click works while the notification is on screen. On Linux the desktop decides if a notification can be clicked. An alert about a routine that could not start only shows the window. In a development build on macOS, which has no app bundle, a click does not open the chat.

## Launch at login and tray

Settings, General, Launch at login uses the Tauri autostart plugin. Closing the window hides Alter to the menu bar. Quit from the tray icon or with Cmd Q on macOS.

## Related

- [connections.md](connections.md) for the first connection
- [troubleshooting.md](troubleshooting.md) for build and start errors

## Daily use: Mac app installed from a source checkout

Build once and install, then use `/Applications/Alter.app` day to day instead of `npm run dev`:

```bash
cd ~/projects/frappe/alter && npm run tauri build -- --bundles app && ditto src-tauri/target/release/bundle/macos/Alter.app /Applications/Alter.app
```

The installed app keeps itself current:

- Every 10 minutes (first check a minute after start) it fetches `master` from iamejaaz/alter. When there is a new commit, it fast forwards this checkout and rebuilds the app in the background. The build log is `update.log` in the app data folder.
- When the build is ready, it installs when you quit Alter, or while the window is closed, no chat is working and no program runs in a terminal of Alter. Then it comes back hidden in the menu bar. Automatic updates wait while the window is open, also when it is minimized or hidden with Cmd H.
- **Update** in Settings checks right away and restarts into the new build when no chat is working and no program runs in a terminal. While it waits, **Force update** stops them and restarts at once.
- Run only one Alter at a time: the installed app and `npm run dev` share the bridge port, the peer socket and the data folder.
