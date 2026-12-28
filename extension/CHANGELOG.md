# Changelog — Alter browser extension

## Unreleased

- **Chats can do more in your browser**: click by point, hover, drag, set lists and dates, upload files, read frames, the console and requests, run several steps in one call, and run a script after you allow it.
- **Two chats can use your browser at the same time**, each in its own tabs.
- **A bar shows when Alter is using a tab**, with **Stop**.
- **Clicks and typing land where the chat meant**: a covered, disabled or changed control is refused with the reason, and a page that moved to another site gets no input.
- **After a click the chat sees what changed**, also on long pages and in dialogs. `find` takes plain phrases and names the row, and links show where they go.
- **The button shows On while a chat works**, with **Stop** in the popup.
- **Connect without a token**: the extension comes with the app, and connects after you check a code and click Allow in Alter and Connect in the browser. The token is still there under a fold.
- **It updates itself** when Alter does.
- **The buttons on pull requests, issues and tickets now come from the Frappe plugins.** Install Frappe and Frappe Support in Settings, Plugins, or update them if you have them. Other plugins can add their own buttons on GitHub.
- **One panel everywhere**: the question box takes several lines and pasted screenshots on pull requests and issues too, and tickets get Retry and the model choice after an error.
- **Stop cancels every run in flight**, not just the newest. Sending a second follow-up before the first finished used to leave the first one running with nothing able to reach it.
- **No dashes in generated text** — grammar fixes and drafted replies never introduce an em dash, en dash or spaced hyphen, which is the clearest tell of machine-written text.
- **Grammar fix shows a “Fixing…” badge** over the selection while it runs, so a slow model no longer looks like a dead click.
- **Only the events that fit the draft are offered** — Approve is hidden while it carries asks, Request changes is hidden when there is nothing to ask, and Comment is disabled only when the draft is empty.
- **The review panel resizes** — drag its top edge, left edge or top-left corner; the size is remembered.
- **Softer bot reviews** — the review skill opens a discussion instead of issuing instructions, varies its opener, and always posts as a comment rather than requesting changes.
- **Conversation pushback is read too** — a comment that @-mentions the bot outside any review thread now gets an answer, posted back into the conversation.
- **Pushback gets investigated** — when the author says a finding is wrong, the review re-checks their claim against the code and retracts when it cannot name a fact their reply misses.
- **Threads close themselves** — a re-review resolves its own threads once the ask is addressed and never restates an ask that is already open.
- Alter now installs the `frappe-pr-review` skill into `~/.claude/skills` on first run, alongside the support skill.
- **Auto-review** (Settings toggle) — a review request or PR assignment in your GitHub notifications starts the review within a minute, notifies you when the draft is ready, and opening the PR shows it. Drafts only, never posts.
- **Inline asks** — the post preview parses `📍 path:line` blocks into inline review comments; unanchored text becomes the review body.
- **PR review** runs the `frappe-pr-review` skill instead of its own prompt, so the extension and the daily digest review the same way; the draft is read from the skill's JSON.
- **Post as frappe-pr-bot** — dispatches the repo's `post-review.yml` workflow so the review lands under the bot, not your account.

## 0.1.0

- **PR review (GitHub)** — maintainer-lens review with a live tool feed; Draft comment; editable post preview before *Post as comment* / *Request changes*; follow-ups; reconnect after a page reload.
- **Frappe Helpdesk agent** — Summarize / Diagnose / Draft on `support.frappe.io` tickets. Read-only (site writes blocked), uses the `frappe-support-diagnosis` skill; proposed writes appear as Approve & run cards. **Continue in… →** Alter chat / fr assistant / Create PR. Reconnect after reload.
- **Grammar fix** (right-click) and **Describe this page** (popup).
- **Models & bridge** — per-action model + Claude sub-model (Opus/Sonnet/Haiku); no keys in the browser (token-gated localhost bridge); live feed via polling (no timeout); Stop kills the run; session-limit banner.
