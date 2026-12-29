# Chrome Web Store listing

Make the file to upload with `node scripts/pack-extension.mjs`. It writes `dist/alter-extension-<version>.zip`. The store gives the extension its own id at the first upload. Add that id to `OWN` in `src-tauri/src/extension.rs`, or the store copy cannot ask to connect. Uploading it, and the account it needs, is a step for the owner of the store account.

## Listing

**Name:** Alter

**Short description:** the `description` in `manifest.json`.

**Category:** Developer Tools

**Language:** English

**Description:**

> Open Alter beside any page and ask about it: review this, explain this, what changed here. You see which page goes with your message and can leave it out. Alter reads it when you press Send, not before.
>
> The chat is a normal Alter chat, so you can go on in the desktop app. Use the connections you have set up in Alter.
>
> Alter can also click and type in your tabs. It asks before it uses a new site, shows a border on the page, and you can stop it at any time.
>
> Needs the free Alter desktop app.

**Screenshots still to make (1280 x 800):** the panel beside a page with an answer, a question card in the panel, the settings page after connecting. Use example.com pages and placeholder data.

## Single purpose

Chat with the Alter desktop app beside any page, and let those chats work with the pages the user chooses.

## Why each permission is needed

| Permission | Reason |
| --- | --- |
| `sidePanel` | Shows the Alter chat beside the page. |
| `storage` | Keeps the connection to the app, the draft in the panel, the sites the user allowed and the user's settings on this computer. |
| `scripting` | Reads the page when you press Send, and adds a plugin's buttons on the sites that plugin names. |
| `contextMenus` | Adds "Let Alter use this tab" to the right click menu. |
| `alarms` | Wakes the extension to look for a request from the app, and for a new version of the app. |
| `debugger` | Reads the page as an accessibility tree, clicks, types and takes screenshots when a chat works in a tab. It is attached only to the page the user sent and to tabs the user let a chat use. The browser shows its own bar while it is attached. |
| `tabs` | Shows the title and site of the page that goes with a message. Finds, opens and checks the address of the tabs a chat works in, so a tab that moves to a site the user did not allow is not read. |
| `tabGroups` | Keeps the tabs that chats in the desktop app may use together in one visible "Alter" group. |
| `http://*/*` | Talks to the Alter app on this computer, at 127.0.0.1:8765. Reads the page the user sends, and shows "Alter is using this tab" with a Stop button on the page a chat works in. |
| `https://*/*` | The same for secure pages: the page the user sends, the sign with the Stop button, and the buttons of a plugin on the sites it names. |

**Content script on all sites:** shows only that sign while a chat works in the tab. It does not read the page.

**Remote code:** no. All scripts are in the package.

## Privacy

The text of the page and what is typed in its fields go to the Alter app on this computer. Passwords, one time codes and card details in fields marked as such are left out. From there it goes to the AI provider you chose for that chat. With a local model it stays on this computer. Nothing is sent to the makers of Alter.

## Privacy answers

| Question | Answer |
| --- | --- |
| Data handled | The text, selected text, title and address of a page the user sends. Website content of tabs a chat works in: text, screenshots, and console messages or network requests when the chat asks for them. |
| Why | Only to answer what the user asked in the panel or in Alter. |
| Where it goes | To the Alter app on the same computer. The app sends it to the AI provider the user set up there. The extension sends nothing to its developer. |
| Sign in data | The extension stores one random token that connects it to the app on this computer. It does not collect passwords or cookies. |
| Analytics or ads | None. |
| Sold or shared with others | No. |
| Used for a purpose other than the single purpose | No. |
| Used for credit or lending decisions | No. |

The store also asks for the address of a public privacy policy. It must say the same as the table above.
