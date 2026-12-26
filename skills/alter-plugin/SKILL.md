---
name: alter-plugin
description: Make or change an Alter plugin or its settings page. Use when the user asks for a settings page, an Alter plugin, or a place in Alter's Settings to keep a site, a key, a folder or an option for their skills.
---

An Alter plugin is a folder with skills and, if wanted, its own page in Alter's Settings. Alter draws the page. A plugin never runs code inside Alter.

## Files

- `.claude-plugin/plugin.json`: `name`, `description`, `version` and `settings`.
- `skills/<skill name>/SKILL.md`: at least one skill. Scripts go next to it.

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

## When you are done

Check that `plugin.json` is valid JSON. Then tell the user what to do:

- New plugin: open Settings, Plugins, paste the folder path in Add a plugin and choose Install.
- Changed plugin: open Settings, Plugins and choose Update to see the change.
