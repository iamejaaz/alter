# Browser agents

Runs started from the extension are one shot `claude -p` or `codex exec` processes started by the bridge (the extension's PR review and Support pickers decide which), with the prompts of a plugin as instructions and a tool allowlist that depends on the kind of run. The extension names a panel and an action, Alter reads the prompt and the mode from the plugin. Nothing here uses the app's chat window. Each run shows in the popup and in the app sidebar until 12 hours after it ends, or until you remove it.

## Settings the agents depend on

All in the desktop app, Settings. **Frappe Support** is the page of the [Frappe Support plugin](https://github.com/iamejaaz/alter-frappe-support).

| Setting | Env the agent gets | Used for |
| --- | --- | --- |
| General, Working folder for browser agents | `ALTER_AGENT_WORKDIR` | Where every run starts. Set it to your bench. Empty falls back to the develop repro bench, then home |
| Frappe Support, Repro benches (develop, version-16, version-15) | `ALTER_REPRO_DEVELOP`, `ALTER_REPRO_VERSION_16`, `ALTER_REPRO_VERSION_15` | `repro.sh` runs a reproduction script on these throwaway benches. `ALTER_REPRO_ROOT`, one folder that holds them all, has no setting and works only when Alter's own environment has it |
| Frappe Support, MariaDB root password | `MYSQL_ROOT_PASSWORD` | Lets the agent create a missing repro site |
| Frappe Support, Frappe credentials (site, key, secret) | `FRAPPE_SITE`, `FRAPPE_API_KEY`, `FRAPPE_API_SECRET` | `fr` reads these instead of the macOS keychain, which would prompt on every run. **Import from fr** copies them from the frappectl config |

Also needed on PATH: `claude` or `codex` signed in, `gh` signed in, `fr`.

## Kinds of run

| Kind | Started by | Mode | Budget | May do | May not do |
| --- | --- | --- | --- | --- | --- |
| Summarize, Diagnose, Dig deeper, follow up, draft reply | Ticket panel | read only | See `budgets` in the plugin's `skills/frappe-support-diagnosis/prompts.json` | Read, Grep, Glob, WebFetch for GitHub, the Frappe and ERPNext docs and forum, PyPI, the Python docs and your helpdesk site, Skill, `fr` read verbs, `git` reads, `gh pr view/list/diff/checks`, `gh issue view/list`, `gh search`, the skill scripts `repro.sh`, `across-versions.sh`, `find-code.sh`, `context.py` | `fr` write verbs, every git write (push, commit, checkout, reset, config and the rest) |
| PR review, follow up, draft comment | PR panel, issue panel | read only | | same | same |
| Any action of another plugin's panel | Its panel on GitHub | plugin | | Read, Grep and Glob. On Claude Code these stay in the working folder, and `gh pr view/list/diff/checks` and `gh issue view/list` work for repositories on github.com. On Codex, Alter reads the pull request or issue of the page and adds it to the prompt. Commands there run in the read only sandbox of Codex without network, so a script can start, and files outside the working folder can be read | `git` and every script on Claude Code, `gh` on Codex, Skill, WebFetch, `fr`, every write. Values from plugin pages and Frappe credentials are not passed to it |
| Auto review | Nobody, it starts on its own | auto | | same, without `repro.sh` and `context.py`. The review says the reproduction was not run | same |
| Verify on bench | PR panel | verify | | `git`, `bench`, `gh pr checkout`, the skill scripts, WebFetch for the same sites | push, `git config`, `git -c` |
| Fix this PR, Prepare fix, Fix with Alter | PR panel, ticket panel, issue panel | pr | See `budgets` | Edit, Write, `git` (branch, commit), `bench`, `pre-commit`, `gh issue view`, `gh pr view`, WebFetch for the same sites | `git push`, `git remote`, `git reset --hard`, `git clean`, rebase, merge, `gh pr create`, `gh pr merge` |
| Push to PR, Push & open PR | PR panel, ticket panel, issue panel, after confirmation | pr-push | See `budgets` | `git status/diff/log/show/branch/push/switch`, `gh pr view/list`, `gh repo view`, and `gh pr create` for Push & open PR only. The push must go to the PR's own branch for Push to PR. On Claude Code, Push & open PR may push one branch, to a repository of your own account | everything else. On Claude Code that includes force, delete, `--all` and `--mirror` pushes and pushes to another host, and `gh pr create` options that read a file |

Six guards sit under the allowlists:

- **Push guard.** Every run except the push step gets git config that sends pushes to `blocked://alter-no-push/`, so fetches work and pushes do not. It is a second layer and does not cover a remote with its own `pushurl` or a `pushInsteadOf` rule in your git config. Claude Code verify and fix runs also check each git command before it runs: `push`, `config`, `remote` changes, `-c` options and git aliases are refused, also as `git -C <app> push`. Git started through `timeout`, `nohup`, `xargs` or a similar command is refused too.
- **Reproduction only on your click.** `repro.sh` runs a Python script in a bench console. That script has the same access to this computer as you do, it is not confined to the bench. So only runs you start yourself may call it, and only for the benches `develop`, `version-16` and `version-15`.
- **Private files.** On Claude Code, review, support, verify, fix, push and plugin panel runs may not open key and sign in files such as `~/.ssh`, `~/.aws`, `site_config.json`, `.env` and the app data folder, apart from the skills you added in Alter, with Read.
- **Ticket attachments.** Runs that only read may not call `fr file download`. The ticket context saves up to ten readable attachments (pictures, PDF, text, CSV, JSON) from the helpdesk site into a folder of that ticket, and lists the rest by name, also a file whose download took more than a minute. It accepts only a ticket number. This needs Frappe Support 0.3.1. With an older version only pictures are saved.
- **GitHub.** Review, issue and ticket runs read GitHub with `gh`, and only repositories on github.com. On Codex on macOS and Linux they use Alter's own `--github` command, which runs `gh` with the same limit. Codex on Windows runs `gh` itself, with github.com as its default host. The push runs have the same limit. On Claude Code, and in Alter's own `--github` command, they may use only `gh pr view/list/diff/checks`, `gh issue view/list`, `gh repo view`, `gh search`, `gh pr create`, and the two calls that read your login and make a fork. The subcommand must follow `gh` directly, so `gh pr new` or `gh pr -R owner/repo create` is refused. **Push & open PR** may use `gh pr create` only with `--repo`, `--head`, `--base`, `--title`, `--body` and `--draft`, so the text of the pull request is written in the command and never taken from a file. Codex on Windows does not check these options. `repro.sh` and the verify and fix runs are not covered.
- **Turn budget.** A run that uses up its budget is told to stop calling tools and write its answer from what it has. In the result this shows as parts marked unverified.

## The ticket flow

1. **Summarize** or **Diagnose** on a helpdesk ticket. The bridge gathers the ticket, thread and custom fields through `fr` and passes them as context, so the agent does not fetch them again.
2. The diagnosis follows the `frappe-support-diagnosis` skill: verdict (bug, not a bug, needs a fact), root cause, fix or next step, reproduced or not, related PRs, questions for the customer.
3. **Continue in**:
   - **Alter chat** opens a seeded chat in the app on the Claude Code connection. You press Enter to run it. This chat is a full agent and can run commands.
   - **fr assistant** opens Terminal on a supervised `fr assistant` session.
   - **Prepare fix** runs the `pr` kind: branch, apply the fix, commit, stop. **Push & open PR** is the separate `pr-push` kind and stops at the PR link.
4. Any site write the agent proposes appears as an **Approve & run** card and only runs after you click it (`/fr-write`).
5. Replies to customers use the `plain-writing` skill and are shown to you before anything is sent.

## The PR flow

1. **Review with Alter** on a pull request runs the `frappe-pr-review` skill: gather, pre checks, the rubric, verification, result and comments in the maintainer's voice. The review is saved per PR in the extension and reopens on the next visit with **Run again**.
2. **Preview comments**, then **Post review** as yourself through `gh`.
3. **Fix this PR** prepares one commit on a local branch `pr-<number>` on top of the PR in your checkout and stops. **Push to PR** appears only when a commit exists, asks for confirmation, pushes fast forward only to the PR's own branch, then switches your checkout back.
4. **Verify on bench** checks the PR out on a repro bench and runs it. The run starts inside the first configured repro bench (develop, then v16, then v15), not the agent working folder, and may `cd` into the bench that matches the PR's base branch. With no repro bench set, the button explains where to set one.

## Where the skills come from

The two plugins in **Settings → Plugins** put these skills into `~/.claude/skills`. Update a plugin to get the newest version. Your own edits there are replaced on update.

- `frappe-pr-review`, from [Frappe](https://github.com/iamejaaz/alter-frappe): the review rubric, result format and comment rules. `panel.json` and `prompts.json` hold the pull request panel and its prompts.
- `frappe-support-diagnosis`, from [Frappe Support](https://github.com/iamejaaz/alter-frappe-support): the triage method, the ticket and issue panels (`panel.json`) and their prompts (`prompts.json`). The prompts of Fix this PR and Push to PR are here too.
- `plain-writing`, which comes with Alter: how anything sent under your name is written.

## Related

- [bridge-and-extension.md](bridge-and-extension.md) for the panels and routes
- [troubleshooting.md](troubleshooting.md#browser-agents) for run errors

## Codex runs

A Codex connection runs the same kinds of run with the same allowlists, translated for Codex:

- Each mode gets its own Codex home under `~/Library/Application Support/com.ejaaz.alter/codex/<mode>`. It holds `rules/alter.rules` (the allowlist as `prefix_rule` allow lines, the deny list as forbidden lines), a link to your `auth.json` (a copy on Windows), a copy of your `config.toml` without its MCP servers, plugins, hooks, feature switches and trusted folders, and a `skills` folder with every skill from `~/.claude/skills`, `~/.codex/skills` and the skills added in Alter.
- Review, follow up, support, verify and plugin panel runs use the read only sandbox. A plugin panel run gets no skills, no web search and no allowed commands. Allowed commands run outside it, everything else stays read only with no network, so a review run cannot write files, except through a reproduction script you started. Its git reads stay inside the sandbox.
- Fix this PR runs in the workspace write sandbox, in the working folder.
- The push guard is passed to every command through `shell_environment_policy.set`, with the limits described above. Commands that start with `git push`, `git config` or `git -c` are forbidden. Codex rules match only the start of a command, so in verify and fix runs a git command with another option first, such as `git -C <app> push`, is covered by the push guard alone. Only Push to PR runs without the guard.
- Skill front matter is quoted in the Codex copy, because Codex rejects a description with an unquoted `: ` that Claude Code accepts.
- Sign in refreshes are copied back to `~/.codex/auth.json`, so the Codex app stays signed in.
