See [CLAUDE.md](CLAUDE.md) and [docs/development.md](docs/development.md).

After every round of local Alter development or release work, clean Rust build artifacts in each checkout you built, including temporary worktrees. Follow the cleanup steps in the development guide. Before each clean, verify that no Cargo, rustc or Tauri build or dev session is running. If busy or unsure, defer cleanup and recheck. Never stop a build or touch the installed app to clean up.
