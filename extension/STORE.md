# Chrome Web Store listing

Make the file to upload with `node scripts/pack-extension.mjs`. It writes `dist/alter-extension-<version>.zip`. The store gives the extension its own id at the first upload. Add that id to `OWN` in `src-tauri/src/extension.rs`, or the store copy cannot ask to connect. Uploading it, and the account it needs, is a step for the owner of the store account.

## Listing

**Name:** Alter

**Short description:** the `description` in `manifest.json`.

**Category:** Developer Tools

**Language:** English

**Description:**

> Alter is a desktop app for chatting with AI models and coding agents. This extension connects your browser to the Alter app on the same computer.
>
> With it, a chat in Alter can:
> • open and read a page in your browser, where you are already signed in
> • click, type and take a screenshot there, on the sites you allow
>
> On web pages you can also:
> • fix the grammar of text you wrote
> • get a short description of the page you are on
> • review a pull request on GitHub, if you added the Frappe plugin in Alter
>
> You stay in control. Alter asks before a chat uses a new site, uses only the tabs in the "Alter" tab group, and you can remove a site at any time in the extension settings.
>
> The extension does nothing without the Alter desktop app. It keeps no API keys. It talks only to the app, on 127.0.0.1.

**Screenshots still to make (1280 x 800):** the settings page after connecting, a page being read by a chat with the Alter tab group visible, the "Let Alter use this site?" question. Use example.com pages and placeholder data.

## Single purpose

Connect the browser to the Alter desktop app, so the user's own chats and models can work with the pages the user chooses.

## Why each permission is needed

| Permission | Reason |
| --- | --- |
| `storage` | Keeps the connection to the app, the sites the user allowed and the user's settings on this computer. |
| `activeTab` | Reads the page the user is on when they click "Describe this page". |
| `scripting` | Puts corrected text back in the field the user chose, shows "Alter is using this tab" on a page that was open before the extension was installed, and adds the review buttons on GitHub and on the helpdesk site the user sets. |
| `contextMenus` | Adds "Fix grammar with Alter" and "Let Alter use this tab" to the right click menu. |
| `alarms` | Wakes the extension to look for a request from the app, and checks for review requests if the user turned that on. |
| `notifications` | Tells the user when an automatic review starts and when it is ready. |
| `debugger` | Reads the page as an accessibility tree, clicks, types and takes screenshots when a chat works in a tab. It is attached only to tabs in the "Alter" tab group, on sites the user allowed. The browser shows its own bar while it is attached. |
| `tabs` | Finds, opens and checks the address of the tabs a chat works in, so a tab that moves to a site the user did not allow is not read. |
| `tabGroups` | Keeps the tabs a chat may use together in one visible "Alter" group. |
| `http://*/*` | Talks to the Alter app on this computer, at 127.0.0.1:8765. Shows "Alter is using this tab" with a Stop button on the page a chat works in, also when the page was open before the extension was installed. |
| `https://*/*` | The same sign with the Stop button, the review buttons on GitHub, and the ticket buttons on the helpdesk site the user enters in the settings. |

**Content script on all sites:** shows that sign, and the small grammar button beside a text field. Text is read only when the user clicks it. The user can limit it to GitHub and the helpdesk in the settings.

**Remote code:** no. All scripts are in the package.

## Privacy answers

| Question | Answer |
| --- | --- |
| Data handled | Website content of tabs a chat works in (text, screenshots, and console messages or network requests when the chat asks for them), the address of those tabs, and text the user asks to correct. |
| Why | Only to answer what the user asked in Alter or with a button of the extension. |
| Where it goes | To the Alter app on the same computer. The app sends it to the AI provider the user set up there. The extension sends nothing to its developer. |
| Sign in data | The extension stores one random token that connects it to the app on this computer. It does not collect passwords or cookies. |
| Analytics or ads | None. |
| Sold or shared with others | No. |
| Used for a purpose other than the single purpose | No. |
| Used for credit or lending decisions | No. |

The store also asks for the address of a public privacy policy. It must say the same as the table above.
