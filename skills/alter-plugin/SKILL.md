---
name: alter-plugin
description: Make or change an Alter plugin, its settings page or its browser panel. Use when the user asks for a settings page, an Alter plugin, buttons of a plugin on GitHub pages, or a place in Alter's Settings to keep a site, a key, a folder or an option for their skills.
---

An Alter plugin is a folder with skills and, if wanted, its own page in Alter's Settings. Alter draws the page. A plugin never runs code inside Alter.

## Files

- `.claude-plugin/plugin.json`: `name`, `description`, `version` and `settings`.
- `skills/<skill name>/SKILL.md`: at least one skill. Scripts go next to it.
- `skills/<skill name>/panel.json` and `prompts.json`: optional buttons on GitHub pages, see Browser panel.

New plugins go in `~/Alter plugins/<name>`, with lowercase letters, digits and dashes in the folder name. Look there first, the plugin may already exist.

## Settings page

```json
{
  "name": "Example",
  "description": "What it helps with",
  "version": "0.1.0",
  "settings": {
    "title": "Example",
    "sections": [
      {
        "title": "Account",
        "description": "Optional line",
        "fields": [
          { "key": "site", "label": "Site", "type": "text", "placeholder": "https://example.com" },
          { "key": "token", "label": "Token", "type": "secret" },
          { "key": "folder", "label": "Project", "type": "folder" },
          { "key": "verbose", "label": "Show details", "type": "switch" },
          { "key": "level", "label": "Level", "type": "choice", "options": [{ "value": "low", "label": "Low" }] }
        ]
      }
    ]
  }
}
```

- A `key` starts with a lowercase letter and uses only lowercase letters, digits and `_`.
- Use `secret` for every password, key and token. Never write a real one in a file.

## Reading the values

Each value is an environment variable: `PLUGIN_`, the folder name, `_` and the key, in capitals, with `_` for every other character. In the folder `my-notes`, the key `site` is `PLUGIN_MY_NOTES_SITE`. A switch is `1` when on. An empty value is not set.

Read the values inside a script. Some agents may not use `$NAME` in a command. Every agent that Alter starts can read them, so never print a secret.

## Browser panel

The Alter browser extension can show buttons of a plugin on GitHub pages. The plugin describes them in two files next to `SKILL.md`. Alter reads them, no code from the plugin runs in the page.

`skills/pr-summary/panel.json`:

```json
{
  "panels": [
    {
      "id": "summary",
      "title": "PR summary",
      "sites": ["https://github.com"],
      "path": "/{owner}/{repo}/pull/{num:digits}",
      "ref": "{owner}/{repo}#{num}",
      "connection": "prReview",
      "start": ["summarize"],
      "ask": [{ "action": "question" }],
      "actions": {
        "summarize": { "label": "Summarize PR", "prompt": "summarize" },
        "question": { "label": "Question", "prompt": "question" }
      }
    }
  ]
}
```

`skills/pr-summary/prompts.json`:

```json
{
  "summarize": "Read {ref} with `gh pr view {num} -R {owner}/{repo}` and `gh pr diff {num} -R {owner}/{repo}`. Say in at most five short lines what changes for a user.",
  "question": "We are talking about pull request {ref}.{transcript}\n\nUser: {question}"
}
```

Panel fields:

- `id`, `title`, `path`, `ref`, `sites`, `connection`, `start` and `actions` are needed. `sites` is `["https://github.com"]`. `connection` is `prReview`: the model chosen for reviews in the extension.
- `path` names the parts of the address: `{name}` is one part, `{name:digits}` is a number. It needs at least one fixed part. `ref` is the short name of the page, built from those names.
- `start` lists the buttons, at most 3. `footer` lists the buttons under an answer, at most 8. An entry `{"menu": "More", "items": ["a", "b"]}` is a menu.
- `ask` adds a question box. The first entry with one of its `words` in the question wins. An entry without `words` takes the rest. At most 6 entries.
- `values` adds up to 10 placeholders of your own. `keep: true` keeps the answers in the browser for 3 days. `interrupted` is text that is added to a question that stopped an action with `carry_on: true`.

Action fields. Only `label` and `prompt` are needed:

- `prompt`, `system`, `fresh`: a path in `prompts.json`, such as `prompts.review`, or a list of paths. `fresh` replaces `prompt` when there is no answer yet.
- `hint`, `title`, `say`, `asked`, `run`: other texts for the button, the panel, the question shown, the name of the turn and the run list.
- `model: "fast"` uses Sonnet on Claude Code. `resume` continues the session: `full` sends everything again, `short` sends only the prompt.
- `output: "review"` draws a review with cards. `opens: "preview"` shows comments before they are posted. `replaces: true` puts the answer in the place of the first one.
- `then` runs another action after a good answer, with the line `note` while it starts and the line `offer` when it did not run. `carry_on` is `true` or the action that goes on when a message stopped this one.
- `show` lists what must hold: `answer`, `not-ready`. `confirm` asks before the run.

Placeholders in a prompt: the names from `path`, `ref`, `url`, `site`, `question`, `answer`, `report` (the answer without its JSON block), `turns`, `transcript`, `last`, `author`, `checks`. `{name|text}` uses the text when the value is empty. A part in `[[ ]]` is left out when a value in it is empty.

Limits: 5 panels and 20 actions in a file, `panel.json` up to 64 KB, `prompts.json` up to 256 KB, labels up to 80 letters. An id has lowercase letters, digits, `-` and `_`. Alter leaves out what is not valid. The extension settings name each part that was left out, and why.

A run from a panel can read files in the working folder. On Claude Code it can also use `gh pr view`, `gh pr list`, `gh pr diff`, `gh pr checks`, `gh issue view` and `gh issue list` for repositories on github.com, written as `-R owner/repo`. On Codex it cannot use `gh`: when the page is a pull request or an issue, Alter adds its text, comments, checks and changes to the prompt. A run cannot use the plugin's settings, open web pages or change anything. On Claude Code it also cannot use `git` or run the plugin's scripts. On Codex commands run in a read only sandbox without network, so do not count on a script there. Put work that needs those in the skill, for an Alter chat. The fields for benches, fixes, pushes and tickets work only in the two Frappe plugins of Alter.

## When you are done

Check that every JSON file is valid. Then tell the user what to do:

- New plugin: open Settings, Plugins, paste the folder path in Add a plugin and choose Install.
- Changed plugin: open Settings, Plugins and choose Update to see the change.
