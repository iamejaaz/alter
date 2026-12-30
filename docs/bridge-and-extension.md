# Bridge and extension

The browser extension opens an Alter chat beside any page. Type what you want, such as "review this". The chat is a normal Alter chat: it is in the sidebar of the app, and you can go on there. The extension also lets chats use tabs in your own browser.

## The panel

- Click the Alter button in the toolbar, or press `Alt+Shift+A`. The same opens and closes it. Closing it does not stop an answer.
- The line above the message box names the page that goes with your message. Click × to leave the page out. Alter reads the page when you press **Send**, not before. That includes what is typed in its fields, but not passwords.
- The page is sent as text: its address without the part after `?` or `#`, its title, the text you selected and the text of the page, up to 40,000 characters.
- Under the message box you pick the connection and model for a new chat. A chat keeps its connection.
- A message that you send while Alter works reaches the running answer when it can, or waits for its turn. **Stop** puts messages that were not sent back in the box.
- **Recent chats** lists the last 20 chats that started in the panel. Other Alter chats never show there, and the panel cannot open them.
- When you give a panel chat a folder in Alter, it follows the normal rules of Alter from then on and the panel can only show it.

### What a panel chat may do

A panel chat runs in Ask first. It works in a folder of its own, `panel/<chat>` in the app data folder, which is deleted with the chat.

| Step | What happens |
| --- | --- |
| Read the page, look at it, scroll, wait | Runs when the chat may use that tab |
| Load a skill, read files of a skill or of its own folder | Runs |
| Read another file | Refused for reading tools. Give the chat a folder in Alter for that. A command that reads one shows a card |
| Click, type, press keys, open an address | A card. **Allow in this chat** counts for that kind of step on that site, until you send from another site or restart Alter |
| Several steps in one, a script, an upload | A card each time |
| A command, a file change, a web page or search, a connector | A card each time |
| Change a file with keys or sign ins, or a file of Alter | Refused |

The card shows the whole command, script or change. One that is longer than 12,000 characters can be allowed only in Alter. **Always allow** does not exist for panel chats, also not in the Alter window. When you pick another mode for the chat in Alter, the cards follow that mode and the limits on reading stay.

You may answer a card in the panel or in Alter. The first answer counts.

### Known limits

- **Claude Code and API connections:** a command that you allow runs with your own rights, like one you type in a terminal. The limits on reading cover the reading tools, not every program. Read the command before you allow it.
- **Claude Code:** a skill that runs a command while it loads is refused. The chat can still read the skill and ask for each command.
- **Codex:** commands in the panel have no network and cannot write files. A skill that needs `gh` or `git push` works in the panel on Claude Code or an API connection. With Codex, use it in Alter. Reading the page and the tabs work. Web search, connectors and plugins of Codex are off there.
- **Codex:** the panel needs a Codex version that can limit what a chat reads. Alter checks that and shows the reason beside the connection. On Windows, Codex cannot be used in the panel yet.
- Three panel chats can work at the same time.

### Buttons of plugins

A plugin can add up to three buttons to the sites it names. A button opens the panel and starts a normal chat with a text of the plugin, in Ask first. **Settings → Plugins** shows the sites of each plugin. A button shows within a minute after its plugin is installed, and goes away within a minute after it is removed. How to write one is in the `alter-plugin` skill.

## Install the extension

It works in Brave, Chrome, Edge, Arc, Vivaldi, Opera and Chromium. [Watch the setup](https://alter.frappe.page/#browser), or follow the steps:

1. In Alter, open **Settings → Browser extension**, pick your browser and click **Set up**. Alter shows one step at a time. First click **Open** and the name of your browser. Alter copies the extension to `browser-extension/Alter` in the app data folder and opens the browser. On a Mac the extensions page opens too. On Windows and Linux browsers do not let another app open it, so paste `chrome://extensions` in the address bar. Alter has already copied it.
2. On the extensions page turn on Developer mode, and leave it on: browsers turn off an extension loaded from a folder when it is off. If an older Alter is listed, remove it first. Two copies would both answer the same chats.
3. Click **Show the folder** in Alter and drag the folder named Alter onto the extensions page. Or click **Load unpacked** on that page and pick the folder.
4. A page of the extension opens and says what it reads and who gets it. Click **Agree and connect**. It sends nothing before that click. Then it shows a code, and Alter shows the same code. Click **Allow** in Alter, then **Connect** on that page.
5. Click the Alter button in the browser toolbar. The panel opens beside the page.

The setup page ticks each step when Alter sees that it is done, and names the browsers that are connected. It also says when two copies of the extension are connected in one browser, so you can remove one. **If this does not work** under a step says what to try.

When a chat needs your browser and the extension is not connected, the chat gives these steps, and a notice above the message box offers **Set up the extension** and **Use Alter’s browser**. The second one carries on in the [agent browser](chat.md#agent-browser), which does not have your sign ins.

**Connect with a token instead**, on both pages, is the way by hand: copy the token in Alter and paste it in the extension settings.

If you work on the extension itself, load the `extension/` folder of your checkout instead and connect it with the token. That copy has another extension id, so it cannot ask to connect.

### How connecting works

After **Agree and connect** the extension sends `POST /pair` with the name of the browser. Alter answers with an id and a 6 digit code, comes to the front and asks you. The page asks `POST /pair/status` every second and gets the token once, after you click **Allow**. The page keeps it only after you click **Connect** there, so another program on that port cannot connect itself. Allow only the code you see on the Alter page. Alter accepts a request only from the extension it ships: the copy carries a fixed `key`, which gives it the same id on every computer. It keeps one open at a time, drops it after 2 minutes, gives the token only to the extension and id that asked, and takes at most 6 requests in 5 minutes. After **Don’t allow** it asks nothing more for 5 minutes, unless you click **Set up** again. The code is in `src-tauri/src/extension.rs`.

### Updates

Alter ships the extension inside the app. On every start it compares its files with the copy and, when they differ, writes the new files beside the copy and swaps the folders. It never writes in a browser's own profile. The copy has a `version_name` with a mark of its files. The extension reads it from the folder every 30 seconds and reloads itself when it changed, no browser command runs and no connection request is open.

A copy from a browser store gets its updates from that store. The browser installs one only while the extension rests, and it never rests while Alter is open. So the extension reloads itself when an update waits, no browser command runs, no panel is open and no connection request is open. It takes no notice of the version of the app.

An extension loaded from a checkout is the exception: **Update** in its settings runs `git pull --ff-only` in Alter's own repo (`POST /update`) and reloads the extension when files under `extension/` changed. It also asks the bridge for the last commit that touched `extension/` (`GET /ext-version`) and reloads itself when that differs. Then refresh open tabs.

A copy of Alter that is older than the extension cannot show the panel. Update Alter then. An older extension keeps its connection and its tabs, and its old buttons say that the extension must be updated.

## Extension settings page

| Field | Stored as | What it does |
| --- | --- | --- |
| Connect, or a token | `token` | Never sent. Every bridge call is signed with it, and the extension accepts an answer only when the app signs it with the same token. Pages cannot read what the extension stores |
| Sites Alter chats may open and use | `tabOrigins` | For chats in the Alter window. A site is added when you share a tab with **Let Alter use this tab**, or click **Allow this site** in the window that opens the first time a chat asks for it. The chat waits up to 25 seconds for your answer. When you allow the site later, the window says so and you tell the chat to go on. Only http and https pages can be used. When a tab moves to a site that is not on the list, the chat gets no page content until you allow it. **Remove** takes a site off the list. The panel asks each time and does not use this list |
| Browser buttons | `panels` | Shown only when a part of a plugin's buttons was left out, and why |

## Browser tools

Which browser a chat uses depends on what you ask:

| You say | Browser |
| --- | --- |
| "open this", "check it in the browser", a web address, "test this page" | Alter’s [agent browser](chat.md#agent-browser), at once |
| "in Brave", "in Chrome", "in my browser", "where I am signed in", "this tab" | Your own, through the Alter extension |
| The same, but the extension is not connected | The chat gives the setup steps, offers Alter’s browser and waits |

Routines that run while nobody watches never use your own browser.

Claude Code, Codex and API chats get these tools while **Settings → General → Your browser** is on. They work in Brave, Chrome, Edge and other Chromium browsers. API chats reach them through one tool, `user_browser`, and get text only, no pictures.

| Tools | What they do |
| --- | --- |
| `tabs_list`, `tab_open`, `tab_close`, `navigate` | List, open, close and move tabs. With `browser` the chat picks one of several connected browsers by name. A chat can use tabs it opened and tabs you shared, and can only close tabs it opened. To share a tab, right click its page and choose **Let Alter use this tab**. `navigate` and `tab_close` stop when the page holds typed text that is not saved, unless the chat passes `force` |
| `read_page`, `page_text`, `find` | Read the page with a `[ref]` for each control, its plain text, or search it. Frames inside the page are read when their site is allowed. The value of a password field, and of a field that the page marks as a password, card details or a one time code, is not shown. Such a list shows its options, but not which one is selected |
| `click`, `hover`, `drag`, `scroll`, `scroll_to` | Act on a ref, or on a point of the last screenshot. A ref that is covered, disabled or now shows something else is refused with the reason |
| `type`, `press_key`, `set_value` | Type, press key combinations, and set lists, checkboxes, dates and sliders. Copy, cut and paste keys are refused so your clipboard is left alone |
| `upload_file` | Put files into a file field. Only files in the chat folder or attached to a chat, up to 20 MB. In Auto also other files, never ones that hold keys or passwords, hidden files in your home folder, or files that apps keep in `Library` |
| `screenshot`, `resize`, `wait` | A picture of the page, a part of it or all of it, another page size, and a pause |
| `console_messages`, `network_requests` | What the page logged and requested since the chat began to use the tab. Keys, cookies, tokens and passwords in forms are hidden where Alter recognises them. For a site you did not allow, only the method, status, type and site are shown |
| `run_script` | Run JavaScript in the page. Only with a copy of the extension that was added from a folder, by Alter or by hand. The copy for the Chrome Web Store does not have it, so a chat in such a browser is not offered it, and a call is refused without a card |
| `batch` | Several of these in one call. It stops at the first error |

- `run_script` and `upload_file` show a card each time, except in Auto. There is no "always allow" for them. The card names the site, and the step is refused when the tab has moved to another site by then.
- While a chat works in a tab, the page has a grey border and a bar that says **Alter is using this tab**. **Stop** ends the step, and the chat cannot use the browser again until you write to it. A message you send while it still works counts once the chat has read it, if you wrote it after **Stop**. Closing the browser's own debugging bar does the same. The bar is left out of screenshots. It also shows on pages that were open before you installed or updated the extension.
- Two chats can work at the same time. Each has its own last tab and refs, and cannot use a tab the other one opened.
- Every call answers within 50 seconds. When the extension has not been seen for 75 seconds, the chat is told within 5 seconds that the Alter extension is not connected.
- A chat stays in the browser it started in. When that browser is closed, the chat moves to another connected one after about 30 seconds, unless you named the browser.
- Browser pages such as `chrome://` and the extension stores cannot be used.

A panel chat has two more rules. It may use the page you sent with your message, until you send another one, close that tab or start a new chat. For every other site the panel asks, and a yes counts until that answer ends.

## The bridge

The desktop app runs a small HTTP server on `127.0.0.1:8765` (`src-tauri/src/bridge.rs`). The extension signs each request with the pairing token and checks the signature of each answer, so neither side trusts another program on that port.

- **Token:** made on first start and stored in `bridge.token` in the app data folder (`~/Library/Application Support/com.ejaaz.alter/`), readable by you only. The extension gets it when you connect it, see [How connecting works](#how-connecting-works). Settings, Browser extension also shows it under **Connect with a token instead**. The token itself is never accepted in a request. Agents get a key that works for the browser tools of their own chat only.
- **Port:** fixed at 8765. If another process holds it the bridge does not start and the app log shows `bridge: failed to bind 127.0.0.1:8765`.
- **No keys leave the app.** The extension sends a connection id and gets names back, never keys or provider addresses.
- Turning **Settings → General → Your browser** off stops Alter from sending any command to your browser tabs until you turn it on again. The panel still works and reads the page when you send.

| Route | Purpose |
| --- | --- |
| `POST /pair`, `POST /pair/status` | Connect an extension without a token: ask, then wait for the answer. The only routes that need no signature |
| `POST /chat/do` | One action of the panel, named in `do`: `hello`, `home` (recent panel chats and connections), `open`, `send`, `stop`, `answer` a card, or `show` the chat in Alter. Only an extension can call it. The same `id` twice gives the first result, so trying again never sends a message twice |
| `POST /chat/watch` | What is new in one panel chat. It waits up to 20 seconds |
| `GET /panels` | The buttons of the installed plugins, their sites, and what was left out and why |
| `POST /browser/next` | The next browser command for the extension, and the number of cards that wait. It waits up to 20 seconds |
| `POST /browser/result` | `{id, started: true, browser}` when the extension begins, then `{id, ok, result}` or `{id, ok: false, error}` |
| `POST /mcp/<chat>` | The browser tools for Claude Code and Codex. The chat id in the address keeps the tabs of each chat apart |
| `POST /update`, `GET /ext-version` | Update a checkout, and the last commit that touched `extension/` |
| `GET /connections` | An empty list, for older extensions |
| Routes that older extensions still call, such as `/run` and `/panel-run` | 410 with a message to update the extension |

A panel chat is an ordinary chat with a mark. The web page of the app holds it, and Rust passes requests and answers between it and the bridge (`src-tauri/src/panel_chat.rs`, `src/lib/panelChat.ts`, `src/lib/panelRequests.ts`). `/chat/*` accepts only the ids of panel chats.

Run `node --test scripts/panel-chat.test.mjs extension/tests/*.test.mjs` for the panel and access checks, and `node scripts/ui-harness/panel.cjs` for panel chats in the app.

## Related

- [agents.md](agents.md) for skills and settings that panel chats can use
- [troubleshooting.md](troubleshooting.md#extension-and-bridge) for connecting and panel errors
