# Privacy policy of the Alter browser extension

Last changed: 30 December 2026

The Alter extension lets you chat with the Alter desktop app beside a web page. It has no server of its own. Before it connects to the app, it says what it reads and asks you to agree. What it reads goes to the Alter app on your computer, and the app sends it to the AI provider you chose. The extension sends nothing to its developer.

## What it reads, and when

**When you press Send with a page, or click a plugin button on a page:**

- the address of the page, without the part after `?` or `#`
- its title, its text and the text you selected
- what is typed in its fields. Password fields are left out, and so are fields that the page marks as a password, a one time code or card details

The line above the message box shows which page goes with your message. Click × to leave it out. Before you send, the extension uses the title, address and icon of the page only to show that line.

**When a chat works in a tab:**

- the text, links and controls of the page, with the values in its fields. Password fields are left out, and so are fields that the page marks as a password, a one time code or card details
- pictures of the page, with everything you can see on it
- the title and full address of the tabs the chat may use, also the part after `?` and `#`. Keys and tokens in it are hidden where the extension recognises them
- console messages and network requests of that tab, with what was sent and what came back, when the chat asks for them. Keys, cookies, tokens and passwords are hidden where the extension recognises them, but it cannot recognise all of them
- the result of a script the chat runs in the page. Only the copy of the extension that Alter sets up from a folder can run a script a chat wrote. The copy from the Chrome Web Store cannot. A script can read anything on the page, also a password. A chat in the panel asks you before each script. For a chat in the app window it depends on its mode: **Ask first** asks each time, **Auto** does not ask. New chats in the app start in Auto

A chat can use a page you sent, a tab you shared with **Let Alter use this tab**, and tabs on sites you allowed. When you share a tab, chats in the app window may also open other pages of that site, until you remove it in the settings of the extension. A chat can read a page you sent again until you start a new chat, leave the page out, send another page or close the tab. It also ends when you close the panel after the answer is done.

This can include personal, financial or sign in information if it is on the page. Do not send a page, or let a chat use a tab, that you do not want your AI provider to see.

**What you write:** your messages and answers in the panel.

The extension does not read your browser history, your location or your saved passwords. It does not record your own clicks or typing.

## Why

Only to answer what you ask and to do what you ask for in your tabs.

## Who gets it

- **The Alter app on your computer.** The extension talks to it at `127.0.0.1:8765`, an address that does not leave your computer. When you connect, it also sends the name of your browser, a random id for it, the id of the extension and the names of the tools it has.
- **The AI provider you chose in the app.** The app sends it your messages, the page and what the chat read. The privacy policy of that provider applies. With a model that runs on your computer, this step stays there.
- **Tools you let a chat use**, such as a web search or a connector, get what the chat gives them.
- **The websites themselves** get what a chat types or clicks there, and the files a chat puts in a file field. Alter asks before each upload, except when a chat in the app window is in **Auto**. The panel loads the icon of the page from the address the site gives.

Your data is not sold. It is not used for ads, for profiles or to decide about credit or loans. The developer does not receive it and cannot read it.

The [privacy part of the setup page](setup.md#privacy) lists every service the desktop app contacts.

## What is kept, and how to delete it

| Where | What | Until |
| --- | --- | --- |
| Storage of the extension | The token that connects it to the app, a random id for this browser, the sites you allowed, the model you picked, plugin buttons and their sites, your draft, the last chat, the address of a page you left out, and the address and a fingerprint of the last page you sent | You remove the extension. Sites can be removed one by one in its settings |
| Memory of the browser | Which tabs a chat uses, with short labels of what is on the page | The browser closes |
| Memory of the extension | The last 500 requests and console messages of a tab a chat works in | The chat stops using the tab, at most about five minutes after the last step |
| The Alter app | Your chats, with what the chat read | You delete the chat in the app |

Your AI provider may keep what it gets. See its own policy.

## Limited use

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements.

## Changes and questions

Changes to this policy are made on this page, and its history is public in this repository. For questions, open an issue at [github.com/iamejaaz/alter/issues](https://github.com/iamejaaz/alter/issues). Issues are public, so leave private information out.
