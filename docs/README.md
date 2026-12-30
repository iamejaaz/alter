# Alter docs

Alter is a Tauri desktop chat app (Rust backend, React front end) with a browser extension. These pages describe every piece of configuration, where its state lives, and what to do when something breaks. They are written so an agent given an error message can find the cause without reading the source.

## Pages

| Page | Covers |
| --- | --- |
| [Development](development.md) | Repo map, how a turn flows, where state lives, run, check, ship, and the rules for changing Alter |
| [Setup](setup.md) | Install, run in dev, build, where data is stored, background service |
| [Connections and sign in](connections.md) | API providers, Claude Code, Codex, sign in flows and their errors |
| [Chat](chat.md) | Modes, permission cards, queued and scheduled messages, memory, skills, projects, routines, sidebar |
| [Remote control](remote-control.md) | Your chats on an Android phone: set up, use, notices, lost phone, what is sent |
| [Bridge and extension](bridge-and-extension.md) | The panel beside a page, what its chats may do, the browser tools, connecting, extension settings and the local bridge |
| [Privacy policy of the extension](extension-privacy.md) | What the browser extension reads, who gets it, what is kept and how to delete it |
| [Agents in the browser panel](agents.md) | Skills, folders and plugin settings for chats beside a page |
| [Troubleshooting](troubleshooting.md) | Every error message Alter shows, with cause and fix |

## If you have an error

In Alter, **Settings → General → Help** and **Open help** in the command palette open these pages.

Search [troubleshooting.md](troubleshooting.md) for the exact text first. The sections there are grouped by where the error appears: in a chat, in Settings, in the extension, or in the terminal when building.

## Facts to check first

1. Is the desktop app running? The bridge, routines and scheduled messages only work while it is.
2. Which connection is the chat on? Claude Code and Codex use a local CLI and your subscription. Every other connection is an OpenAI compatible HTTP endpoint with a key.
3. Is the extension connected? **Settings → Browser extension** names the connected browsers.

## Layout of the repo

```
src/            React front end (App.tsx is the main screen, components/ the panels, lib/ the API and storage code)
src-tauri/src/  Rust backend: lib.rs (commands), bridge.rs (local HTTP bridge), local_cli.rs (claude and codex), peers.rs, browser.rs
extension/      MV3 browser extension: background.js, panel.js (the chat beside a page), buttons.js (buttons of plugins), tabs*.js (browser tools), options
skills/         Skills bundled with the app and installed into ~/.claude/skills at start
scripts/        Background service install and uninstall
docs/           These pages and screenshots
```
