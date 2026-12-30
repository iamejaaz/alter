# Chrome Web Store listing

Make the file to upload with `node scripts/pack-extension.mjs`. It writes `dist/alter-extension-<version>.zip`. The store gives the extension its own id at the first upload, already as a draft. Add that id to `OWN` in `src-tauri/src/extension.rs` and release the app before you send the extension for review, or the store copy cannot ask to connect. Uploading and submitting are steps for the owner of the store account.

Change this page, the [privacy policy](../docs/extension-privacy.md) and the store fields together. They must say the same.

## Store listing

**Title and summary:** `name` and `description` in `manifest.json`. The summary can have 132 characters.

**Category:** Tools

**Language:** English

**Homepage URL:** https://alter.frappe.page

**Support URL:** https://github.com/iamejaaz/alter/issues

**Description:**

> Chat with Alter about the page you are on. Ask "explain this", "review this" or anything else in a panel beside the page.
>
> You need the free Alter desktop app on the same computer: https://alter.frappe.page. The extension does not work without it. In the app you choose the AI for your chats: your own plan or key, or a model that runs on your computer.
>
> What you can do
> - Open a chat beside any web page. The same chat is in the desktop app, so you can go on there.
> - See which page goes with your message, and leave it out with one click. The text of the page is read when you press Send, not before.
> - Ask a chat to read, click and type in your tabs. It asks before it uses a new site.
> - See "Alter is using this tab" on the page while a chat works there, and press Stop at any time.
> - Use buttons on the sites named by a plugin you installed in the app. Without such a plugin there are no buttons on any page.
>
> What happens with your data
> The page you send, and the tabs you let a chat use, go to the Alter app on your computer. The app sends them to the AI provider you chose for that chat. A chat can read the page you sent again and take pictures of it while it works. The extension sends nothing to its developer. There are no ads and no analytics.
>
> Privacy policy: https://github.com/iamejaaz/alter/blob/master/docs/extension-privacy.md
> Source code: https://github.com/iamejaaz/alter

**Screenshots (1280 x 800):** the panel beside a page with an answer, a question card in the panel, the settings page after connecting. Use example.com pages and placeholder data.

## Privacy

**Privacy policy URL:** https://github.com/iamejaaz/alter/blob/master/docs/extension-privacy.md

**Single purpose:**

> Lets the user chat with the Alter desktop app beside a web page, about that page, and lets that chat read and act on the pages the user chooses. The panel, the tab tools and the plugin buttons all serve this one purpose: they start a chat about a page or carry out what the user asked for in it.

### Why each permission is needed

A reason can have 1,000 characters.

| Permission | Reason |
| --- | --- |
| `storage` | Keeps on this computer: the random token that connects the extension to the Alter app, a random id for this browser, the sites the user allowed, the chosen model, the message draft, the last chat and the plugin buttons. The state of the tabs in use is kept in session storage, which is cleared when the browser closes. |
| `scripting` | Reads the text of the page when the user presses Send or clicks a plugin button. Shows the sign "Alter is using this tab" with a Stop button on a page that was open before the extension was installed. Adds a plugin's buttons on the sites that plugin names. Every script it injects is a file or function in the package. |
| `contextMenus` | Adds one item to the right click menu of a page: "Let Alter use this tab". With it the user gives a tab to chats in the desktop app. |
| `alarms` | Wakes the service worker every 30 seconds to ask the Alter app on this computer whether a chat needs the browser, to refresh the plugin buttons, to let go of tabs that were idle for five minutes and to check whether an update waits. |
| `debugger` | Used only when a chat the user started works in a tab. It reads the page as an accessibility tree with frames, clicks, types, takes screenshots and shows console messages and network requests when the chat asks for them. Content scripts cannot send trusted input or read frames of other sites this way. It is attached only to the page the user sent, to tabs the user shared, and to tabs the chat opened on a site the user allowed. The browser shows its own bar while it is attached. Closing that bar stops the chat. It is let go after five idle minutes. |
| `tabs` | Shows the title, site and icon of the page that goes with a message. Finds and opens the tabs a chat works in, and checks their address before each step, so a tab that moves to a site the user did not allow is not read. |
| `tabGroups` | Puts the tabs that chats in the desktop app may use into one visible tab group named "Alter", so the user sees which tabs are shared and can take one out. |
| `sidePanel` | Shows the chat beside the page. This is the main screen of the extension. |
| Host permissions, `http://*/*` and `https://*/*` | The user can open the chat on any website and ask about it, and the chat can continue in other tabs, so the sites are not known in advance. Access is used only for: the page the user sends, tabs on sites the user allowed one by one, the sign "Alter is using this tab" with its Stop button, and plugin buttons on the sites a plugin names. The content script on all sites shows only that sign. It does not read the page and sends nothing until a chat works in the tab. activeTab is not enough, because a chat goes on in tabs that are not in front and after the page changes. http is also needed to reach the Alter app on this computer at http://127.0.0.1:8765 and to use local development sites. |

### Remote code

**Yes**, because of `run_script`. Reason:

> All code of the extension is in the package. It loads no external scripts and does not use eval. One tool, run_script, runs JavaScript that the user's own chat in the Alter desktop app wrote, for example to read a table from the page. It runs only through the Debugger API (Runtime.evaluate), in a tab the user let the chat use, never in the extension itself. In a chat in the side panel the user sees the script and is asked before each run. In a chat in the desktop app the user picks the mode: Ask first shows each script, Auto runs it without asking. The Debugger API is one of the two APIs that the Manifest V3 requirements allow for this. All other messages from the desktop app are data: the name of a tool in the package and its values.

### Data use

| Data | Collected | Why |
| --- | --- | --- |
| Personally identifiable information | Yes | A page can show a name, address or email. What is typed in ordinary fields goes with the page. |
| Health information | No | The extension has no feature for it. It could only be part of the text of a page the user sends. |
| Financial and payment information | Yes | A chat that reads a tab gets the values in its fields. A card number can be one of them. |
| Authentication information | Yes | A chat that reads a tab can get a one time code from a field. Passwords in password fields are left out. |
| Personal communications | Yes | The messages the user writes in the panel, and mail or chats on a page the user sends. |
| Location | No | The extension does not ask for it and has no feature for it. |
| Web history | Yes | The address and title of the pages the user sends and of the tabs a chat may use. Not the browser history. |
| User activity | Yes | Network requests and console messages of a tab a chat works in. No logging of the user's own clicks or keys. |
| Website content | Yes | Text, links and pictures of the pages the user sends or lets a chat use. |

All three statements are true: the data is not sold, not used for anything but the single purpose, and not used for credit or lending.

## Test instructions

The reviewer needs the desktop app and a connection to an AI provider. The field can have 500 characters. Give a test key with a low spending limit in the Password field of the console, never in this file.

> 1. Install the free app from https://alter.frappe.page and open it.
> 2. In Settings, Connections, add Custom API, Other. Base URL https://openrouter.ai/api/v1. Key: the Password above. Click Find models, pick one, Save.
> 3. On the page this extension opened click Connect. If the codes match, click Allow in Alter, then Connect.
> 4. Open https://example.com, click the Alter icon, send "What is this page?"
> 5. Send "Click the link on this page". Click Allow.
> Username is not used.
