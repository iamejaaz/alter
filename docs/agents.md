# Agents in the browser panel

A chat in the browser panel is a normal Alter chat on the connection you pick: Claude Code, Codex or an API model. There are no separate runs and no separate rules per task. What it may do is in [What a panel chat may do](bridge-and-extension.md#what-a-panel-chat-may-do).

## Skills

A panel chat finds the same skills as other chats: the ones you added in Alter, the ones of your plugins, and the ones in `~/.claude/skills`. So "review this" uses a review skill when you have one, and works without one. A skill that is off in **Settings → Skills** is not used.

The chat can read the files of a skill without asking. Each command of a skill shows a card first.

## Your own words, your own skills

- Ask for what you want: "summarize", "is this still true", "fix the grammar of my answer here", "what should I check before I merge this".
- For something you ask often, write a skill, or a plugin with a button for the sites where you need it. The `alter-plugin` skill helps with both.
- To run something on its own, make a [routine](routines.md) that uses the skill.

## Work that needs a folder

A panel chat has no project folder. To change code or run a project, choose **Open in Alter** and give the chat a folder there. From then on it follows the normal rules of Alter, and the panel only shows it.

To post something, such as a comment or a review, ask for it in the chat. Each command that posts shows its whole text in a card first.

## Settings of plugins

A plugin with its own page in Settings gets the values you saved there as environment variables. Alter hands them to the agents that it starts. What they are for is in the README of the plugin. The two official ones are [Frappe](https://github.com/iamejaaz/alter-frappe) and [Frappe Support](https://github.com/iamejaaz/alter-frappe-support).

On Codex a panel chat gets only the basic environment, so commands there do not see these values.

## Related

- [bridge-and-extension.md](bridge-and-extension.md) for the panel, the tabs and the routes
- [troubleshooting.md](troubleshooting.md#extension-and-bridge) for errors
