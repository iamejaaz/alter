# Contributing to Alter

Alter is a small Tauri 2 desktop app: Rust in `src-tauri/`, React and Tailwind in `src/`, and a browser extension in `extension/`.

## Where to start

- Issues labelled [good first issue](https://github.com/iamejaaz/alter/labels/good%20first%20issue) are small and name the files involved.
- The pinned roadmap issue lists the bigger pieces, like signed installers and the features that are Mac only for now.
- Comment on an issue before you start, so two people don't do the same work.

## Set up

You need Rust (stable) and Node 18 or newer, on macOS, Linux or Windows.

- macOS: the Xcode Command Line Tools (`xcode-select --install`).
- Debian or Ubuntu: `sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`.

```sh
npm install
npm run dev
```

Quit any installed Alter first. The dev build and the installed app share a port and a data folder. A change under `src-tauri/src` rebuilds Rust and restarts the app.

To work on the UI without building the app, run the front end in a browser with a stand-in backend:

```sh
npm run ui-harness
```

Open http://localhost:5174 and type `demo stream`, `demo ask` or `demo tools` to play a scenario.

Read [docs/development.md](docs/development.md) before a bigger change. It covers how a chat turn flows, where state lives, what is off on Linux and Windows, and the rules that keep the app stable.

## Before you open a pull request

```sh
npx tsc --noEmit -p .
(cd src-tauri && cargo check)
npx vite build    # if you touched Tailwind classes or imports
```

- Fork, branch from `master`, and open a pull request against `master`. GitHub Actions builds the macOS, Linux and Windows bundles on every pull request, and all three need to pass.
- One change per pull request.
- Commit messages follow Conventional Commits on one line, like `fix: keep scroll position after regenerate`.
- A feature that only works on one OS stays on that OS, and the app says so where it is missing.
- Reuse existing helpers and components, use the CSS tokens (`var(--txt)`, `var(--panel)`), and don't add explanatory comments in code.
- If your change affects something a user sees, update the matching page in `docs/` in the same pull request. Say in the description what you checked and on which OS.
- Every long lived process goes through `own_group` and `children::track`.

## Reporting bugs

Open an issue with your OS and version, the connection type (Claude Code, Codex or an API provider), what you did, what you expected and the exact error text. [docs/troubleshooting.md](docs/troubleshooting.md) lists known errors and fixes.

## License

By contributing, you agree your work is released under the MIT license.
