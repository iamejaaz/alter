# Alter

A desktop AI companion that remembers you. Use Claude Code, Codex or your own model.

![Alter showing a Claude Code chat with a code change and a table of search times](docs/screenshot.png)

*These screenshots use fictional project data.*

Alter is a native desktop chat app built on Tauri, so it is a few MB and light on memory. It talks to any OpenAI-compatible endpoint or drives the local `claude` CLI, keeps long-term memory across conversations, works inside a folder you attach, runs saved prompts on a schedule, and ships with a browser extension that reuses your Alter connections on GitHub and Frappe Helpdesk without putting a single API key in the browser.

## Highlights

**Navigation**
- Switch chats with Cmd P, find messages with Cmd F and open commands with Cmd K. Use Ctrl on Windows and Linux. Alter keeps your reading position when you switch chats.

**Models**
- Any OpenAI-compatible endpoint. Presets for DeepSeek, Moonshot/Kimi, Gemini and OpenRouter are quick-fills, not an allowlist. Requests go through the Rust backend, so any host works.
- **Claude Code** as a backend: add one connection and use your `claude` subscription with no key. Each chat keeps a warm `claude` process, so follow-ups are instant and chats never interrupt each other. Pick Opus, Sonnet or Haiku and an effort level per chat.
- Per-chat connection, model and effort. Retries stay on the selected connection. Change it from the model menu.
- Context meter in the composer: tokens used against the model's window, plus session cost.

**Chat**
- Streaming markdown with syntax-highlighted code, KaTeX math, tables and collapsible details, in light and dark themes.
- **Esc interrupts** the current turn at its next step and keeps everything done so far in the chat. Typing while a turn runs queues the message and delivers it at the next step, the same way Claude Code does.
- Attach images (persisted to disk), PDFs and text files. Drag and drop or paste.
- Regenerate replies, edit messages, export to Markdown, search across chats, pin favourites.
- Artifacts: HTML and SVG the assistant produces open in a sandboxed side panel.

**Agent**
- Type `/bridge <task>` to start paired Codex and Claude Code chats. Codex leads and Claude reviews through [Alter Bridge](https://github.com/iamejaaz/alter-bridge). The standalone connector works with Alter closed.
- Modes: **Auto** (acts freely, writes confirm), **Ask first**, **Plan** (no actions) and **Chat only**.
- File tools on an attached folder: tree, grep, read, write. Web search and page reading. Every step shows in the conversation as it happens.
- Tool outputs are carried into later turns, so "now use that to…" works on every provider.
- **Skills**: save reusable instructions in the app, or use your Claude Code skills from `~/.claude/skills` and `~/.claude/commands`. Both appear in the slash menu, so `/fix-issue 123` works inside Alter.
- **Plugins**: add a set of skills on demand from a Git repository in **Settings → Plugins**. Paste the link, install, update or remove. See [plugins](docs/chat.md#plugins).

![Slash menu showing commands to pair Claude and Codex, hand off tasks and check usage](docs/slash.png)

**Memory**
- Review suggested facts before saving them for future chats. Edit or forget saved facts in Settings.
- New Claude Code and Codex sessions receive saved facts. Alter keeps them separate from your Claude instructions.

**Automation**
- **Routines**: a prompt plus a schedule (interval, daily, weekly). Each run lands in its own chat. Runs execute in the Rust backend, so they fire with the window closed, and optionally as a login service.
- **Projects** group chats under a folder and standing instructions.
- ⌘K command palette, ⌘⇧Space global hotkey, menu-bar tray, launch at login.

![Scheduling a weekly project summary in Routines](docs/routines.png)

**Browser extension**
- A token-gated bridge on `127.0.0.1` lets the companion extension use your Alter connections. No keys in the browser.
- GitHub: a maintainer-lens PR review with a plain-English verdict, verify-on-bench, and a draft comment in your own voice. Needs the Frappe plugin. Fixing an issue or a reviewed pull request on a local branch also needs the Frappe Support plugin.
- Frappe Helpdesk: summarize, diagnose and draft replies on a ticket, then hand off to a full Alter chat or prepare a fix on a local branch for your review. Needs the Frappe Support plugin.
- Grammar fix on any editable field, page summaries from the popup.
- Details and setup in [`extension/`](extension/README.md).

![Codex drafting release notes in Alter’s light theme](docs/screenshot-light.png)

## Plugins

Alter ships without anything specific to one framework. Add what you need from **Settings → Plugins**, or give the repository link to your agent and ask it to install the plugin.

| Plugin | What it adds |
| --- | --- |
| [Frappe](https://github.com/iamejaaz/alter-frappe) | Set up a bench, debug a local site, contribute, backport and review pull requests in Frappe apps, plus the `frappectl` command line. |
| [Frappe Support](https://github.com/iamejaaz/alter-frappe-support) | Diagnose helpdesk tickets, reproduce them on a bench and draft the customer reply. Turns on the Support agent page and the helpdesk panel. |

A plugin is a Git repository with a `skills` folder, the same layout as a Claude Code plugin, so your own repository works too.

## Try the prototype

A clickable walkthrough of the whole app, built with frappe-ui: [sketch.netchamp.dev/u/iamejaaz/alter](https://sketch.netchamp.dev/u/iamejaaz/alter). Send a message, press Esc mid-turn, open the slash menu, and click through Routines, Skills, Settings and the browser extension panels. Demo data only.

## Install

Download the installer for your system from [Releases](https://github.com/iamejaaz/alter/releases/latest):

- macOS: choose `aarch64.dmg` for Apple Silicon or `x64.dmg` for Intel. Releases through v0.2.0 only include Apple Silicon.
- Windows (x64): the `.msi` or the `-setup.exe`
- Linux (amd64): the `.AppImage` or the `.deb`

**macOS.** Open the DMG, drag Alter to Applications and open Alter from Applications. Ad hoc builds are signed locally and Apple has not notarized them. If macOS cannot verify Alter, choose **Done**. After confirming the download source and checksum, double-click **Privacy & Security** in the disk image or open **System Settings → Privacy & Security**. Under Security, choose **Open Anyway** beside Alter and confirm. Eject the disk image after setup. See [Apple’s guidance](https://support.apple.com/en-us/102445).

If macOS says the app is **damaged**, stop. The original 0.2.50 Mac installers have a signing defect. Use a corrected build and leave Gatekeeper enabled.

**Windows.** Run the installer. If SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**.

**Linux.** Install the `.deb` with `sudo apt install ./Alter_*.deb`, or make the AppImage runnable with `chmod +x Alter_*.AppImage` and open it.

**Updates.** Supported macOS, Windows and Linux AppImage builds verify signed updates from [GitHub Releases](https://github.com/iamejaaz/alter/releases/latest). Automatic updates are on by default. Go to **Settings → General** to turn off **Update automatically** or choose **Update** to install the latest version once work finishes. For older versions or other packages, use **Check for updates** or **View releases** to find the installer. See [updating Alter](docs/setup.md#updating).

**Platform support.** Dictation uses macOS speech recognition or [local whisper.cpp on Windows and Linux](docs/setup.md#dictation). On Windows, use `@` for text messages to running Claude Code sessions that expose a local messaging pipe.

## Quick start

To run from source. Prerequisites: [Rust](https://rustup.rs) (stable), [Node](https://nodejs.org) 20.19 or 22.12+, and on macOS the Xcode Command Line Tools (`xcode-select --install`). See [CONTRIBUTING.md](CONTRIBUTING.md) for Linux packages.

```sh
npm install
npm run dev
```

On first launch open **Settings**, pick a provider preset and paste a key, or add a **Claude Code** connection (needs the `claude` CLI on your PATH, logged in). **Test connection** checks the endpoint and lists its models.

Build a bundle with `npm run tauri build`. The `.app` and `.dmg` land in `src-tauri/target/release/bundle/`.

## Docs

Setup, every setting, sign in, the bridge, what each browser agent may do, and a troubleshooting page keyed by error message: [docs/README.md](docs/README.md).

## Settings worth knowing

![Codex connection settings showing the signed-in account and a button to test the connection](docs/settings.png)

| Setting | What it does |
| --- | --- |
| Connections | One entry per provider or Claude Code. Keys stay on your device. |
| Agent working folder | Where browser-triggered agents run (PR review, support, prepare fix). Usually your bench or repo. Shown with the Frappe plugins. |
| Frappe credentials | Shown with the Frappe Support plugin. Site URL and API key/secret so the support agent's `fr` reads from the environment instead of the keychain. |
| Repro benches | Shown with the Frappe Support plugin. Per-version bench folders the support agent can reproduce bugs on. |
| Memory | Everything Alter remembers, with delete. |
| Browser bridge | The pairing token for the extension. |
| Theme, launch at login | Under Settings. |

## Slash commands

`/new`, `/clear`, `/usage`, `/compact`, `/auto`, `/ask`, `/plan`, `/chat`, `/folder`, `/attach`, `/routine <description>`, `/routines`, `/settings`, plus every saved skill and every Claude Code skill as `/<name> <args>`.

## Always-on routines

On Windows, enable **Settings → General → Background routines** to run routines in the tray. On Linux, use the [systemd user service](docs/setup.md#linux) to start Alter at desktop login and restart it after quitting.

On macOS, install the background service after building.

```sh
npm run tauri build
cp -R src-tauri/target/release/bundle/macos/Alter.app /Applications/
./scripts/install-service.sh
```

Remove it with `./scripts/uninstall-service.sh`.

## Security notes

- OpenAI-compatible connections get file tools only: read, search and write inside the attached folder, no shell.
- Claude Code connections are full agentic sessions and **can run commands**. Auto mode runs them without prompts. Use Ask or Plan mode when you want to approve each step.
- Browser-triggered agents run under an allowlist: read-only `fr` and `gh`, read-only git (push, config, reset, commit and the like are denied), plus a scoped bench reproduction helper. This is a gate, not a sandbox.
- Everything (chats, memory, settings, attachments) is stored locally. Nothing leaves your machine except requests to the providers you configured.

## Stack

Tauri 2 · Rust · React 18 · TypeScript · Tailwind CSS · Vite

## License

MIT
