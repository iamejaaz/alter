# Alter browser extension

Reuse your Alter desktop app's models on any page. Talks to Alter's local bridge
(`127.0.0.1:8765`) — **no API keys live in the browser**, and Claude Code works
because Alter drives it. Each action remembers its own model, with a separate
Opus / Sonnet / Haiku picker for the Claude Code ones.

## Install (Brave / Chrome, unpacked)

1. Make sure the Alter desktop app is running.
2. Open `brave://extensions` (or `chrome://extensions`), enable **Developer mode**.
3. **Load unpacked** → select this `extension/` folder.
4. Click the Alter toolbar icon → paste the **pairing token** from
   Alter → Settings → *Browser bridge* → **Save**.
5. Pick a model per action (PR review, grammar, support, page summary) and, for
   Claude Code, a sub-model. Done.

## PR review (GitHub)

The buttons come from the **Frappe** plugin. Install it in Alter → Settings →
*Plugins*. The buttons for issues and tickets come from **Frappe Support**.

Open any pull request → **Review with Alter** (bottom right). It runs the
`frappe-pr-review` skill and shows each step live as it reads code and checks
`gh`: verdict, findings, and comments in your voice. Then:

- **Preview comments** shows the exact text, one card per comment, and you can
  edit it. *Approve*, *Request changes* or *Comment* posts it with your own `gh` login.
- **Verify on bench** runs the pull request on your repro bench.
- **Fix this PR** prepares a commit, and **Push to PR** pushes it after you confirm.
  Both need the Frappe Support plugin too.
- Ask follow-ups; reload the tab and it re-attaches to a review still running.

## Frappe Helpdesk support agent

On a `support.frappe.io` ticket → **Summarize / Diagnose**. Ask for a reply in
the question box to get one you can paste. An agent reads the ticket via `frappectl`, traces the issue in the frappe
code at the customer's version, and checks `gh` — steps stream live. It reads
freely but can't mutate the site; any data change it proposes appears as an
**Approve & run** card. **Continue in… ▾** hands the ticket off to:

- **Alter chat** — a full agentic Alter session (seeded, you hit Enter to run).
- **fr assistant** — a supervised `fr assistant` in a Terminal.
- **Prepare fix** — a scoped agent that branches, applies the fix and commits, then stops for your review; **Push & open PR** is a separate button that pushes to your
  fork, and opens a PR (it stops at the link; it never merges).

Reload the tab mid-run and the panel re-attaches to the job.

## Panels from other plugins

A plugin can add its own buttons on GitHub with a `panel.json` in its skill
folder. The settings page lists what was left out of a panel and why.

## Elsewhere

- **Fix grammar** — right-click any editable text → *Fix grammar with Alter*.
- **Describe this page** — from the settings page, summarize the active tab.

## Notes

- The bridge is token-gated and localhost-only; the extension holds no keys.
- Private repos work: the pull request is read with your own `gh` login.
- Data an agent reads is sent to your model provider (e.g. Anthropic), same as
  any chat. The support agent is network-gated (can't write the site); the
  handoffs are more powerful — Alter chat is autonomous, fr assistant prompts.

## Pairing

Alter → Settings → Browser bridge shows the pairing token. Paste it into the extension's settings page.

![Browser bridge settings](../docs/settings-bridge.png)

## Prerequisites

- The Alter desktop app running, with a **Claude Code** connection (PR review and the support agent need tools).
- `claude` (Claude Code CLI), `gh` (logged in), and `fr` (frappectl) on your PATH for the agent actions.
- In Alter → Settings: set **Agent working folder** to your bench (the agents run there), and the Frappe site + credentials for the support agent.
- Extension settings page: paste the pairing token, pick a model per action, and optionally set your own helpdesk URL (default support.frappe.io) or limit the grammar pill to GitHub + helpdesk.
