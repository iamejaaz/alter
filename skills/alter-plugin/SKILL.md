---
name: alter-plugin
description: Make or change an Alter plugin, its settings page or its buttons on web pages. Use when the user asks for a settings page, an Alter plugin, buttons of a plugin on a website, or a place in Alter's Settings to keep a site, a key, a folder or an option for their skills.
---

An Alter plugin is a folder with skills and, if wanted, its own page in Alter's Settings. Alter draws the page. A plugin never runs code inside Alter.

## Files

- `.claude-plugin/plugin.json`: `name`, `description`, `version` and `settings`.
- `skills/<skill name>/SKILL.md`: at least one skill. Scripts go next to it.
- `skills/<skill name>/panel.json` and `prompts.json`: optional buttons on web pages, see Browser panel.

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

The Alter browser extension can show up to 3 buttons of a plugin on pages that the plugin names. A click opens the Alter panel beside the page and starts a new chat with the text that the plugin wrote for this button. The user goes on by typing. Two files next to `SKILL.md` describe the buttons. Alter reads them, no code from the plugin runs in the page.

`skills/review-page/panel.json`:

```json
{
  "panels": [
    {
      "id": "change",
      "title": "Change",
      "sites": ["https://example.com"],
      "path": "/{team}/{project}/changes/{num:digits}",
      "ref": "{team}/{project} {num}",
      "start": ["review"],
      "actions": {
        "review": { "label": "Review", "asked": "Review this change", "prompt": "review" }
      }
    }
  ]
}
```

`skills/review-page/prompts.json`:

```json
{
  "review": "Load the `review-page` skill and review change {ref} at {url}. Start with the worst problem."
}
```

All panel fields above are needed:

- `sites` has 1 to 5 exact names, each written as `https://` and the name. No `*`, path, port or IP address. For an address that differs for each user write `{ "value": "site" }`: Alter takes what the user saved under the key `site` on this plugin's settings page. A secret cannot be used.
- `path` names the parts of the address: `{name}` is one part, `{name:digits}` is a number. It needs at least one fixed part. Longer addresses match too.
- `ref` is the short name of the page, built from the names in `path`.
- `start` lists the buttons, at most 3. Each one is an entry of `actions`.

An action needs `label`, the text of the button, and `prompt`, the name of a text in `prompts.json`, such as `review` or `prompts.review`, or a list of such names. More fields:

- `asked`: the message that the user sees in the chat. Without it the label is shown.
- `chat_title`: the name of the chat.
- `system`: more text from `prompts.json`, put before the prompt.
- `skill`: take the texts from `prompts.json` of another installed skill.
- `values`: up to 10 placeholders of your own, also possible for the whole panel.

Placeholders in a prompt: the names from `path`, `ref`, `url`, `site`, and `skill` for the folder of the skill. `{name|text}` uses the text when the value is empty. A part in `[[ ]]` is left out when a value in it is empty.

Write a prompt that names the skill to load and the page. Do not write the task again there, the skill holds it. The chat is a normal Alter chat with a connection of the user. It gets the text of the page with the first message. It asks before it runs a command, changes a file or acts in the browser, so a script of the skill works after a yes. On Codex a command in the panel has no network and cannot write.

Limits: 5 panels in a file, `panel.json` up to 64 KB, `prompts.json` up to 256 KB, labels up to 80 letters. An id has lowercase letters, digits, `-` and `_`. Alter leaves out what is not valid. The extension settings name each part that was left out, and why.

## When you are done

Check that every JSON file is valid. Then tell the user what to do:

- New plugin: open Settings, Plugins, paste the folder path in Add a plugin and choose Install.
- Changed plugin: open Settings, Plugins and choose Update to see the change.
