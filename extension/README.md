# Alter browser extension

Open Alter beside any page and type what you want: "review this", "explain this", "what changed here". The chat is a normal Alter chat, so you can go on in the desktop app. The extension needs the Alter app on the same computer, and it keeps no API keys.

## Connect

In the Alter app, open **Settings → Browser extension → Set up** and follow the steps there. The extension opens a page that says what it reads and who gets it. Click **Agree and connect**. Check that both show the same code, click **Allow** in Alter, then **Connect** on that page.

To work on the extension, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder. Chrome 140 or newer is needed.

## Use it

- Click the Alter button in the toolbar, or press **Alt+Shift+A** (**Option+Shift+A** on a Mac). The same click or key closes the panel. You can change the key on `chrome://extensions/shortcuts`.
- The line above the message box shows the page that goes with your message. Click its **x** to leave the page out. Alter reads the page when you press Send, not before. That includes what is typed in its fields, but not passwords.
- Selected text on the page goes with the message too.
- Enter sends, Shift+Enter makes a new line, and Esc stops the answer.
- The model name in the message box opens the list of models from your connections in Alter.
- The clock button shows your recent panel chats and **Settings**.

## Questions in the panel

A chat you start in the panel asks before it does something that needs your yes, such as a command, a step on a page or a new site. The question shows above the message box. **Don't allow** never stops the chat, it only refuses that one step.

A yes to a site in the panel ends with that answer. It is not added to the saved list in the settings. A question that the panel cannot show in full opens in Alter.

## Let a chat use a tab

- The page you send is the first tab the chat may use. It stays where it is and gets a border while Alter works in it, with a **Stop** button.
- A chat in the desktop app can use a tab after a right click on the page and **Let Alter use this tab**. Those tabs are in the "Alter" tab group.

## Buttons from plugins

A plugin can add its own buttons on the sites it names, with a `panel.json` in its skill folder. A button opens the panel and starts a chat with the plugin's own instructions. Without a plugin there are no buttons on any page. Turn plugins on and off in Alter under **Settings → Plugins**.

## Files

| File | What it does |
| --- | --- |
| `background.js` | Connects to the app, updates, and passes messages on |
| `open.js` | Opens and closes the panel |
| `panel.html`, `panel.js`, `panel.css` | The panel |
| `talk.js` | Talks to the app and turns answers into text on the page |
| `tabs*.js` | Tabs a chat may use, reading, clicking and typing |
| `tabs-script.js` | Runs a script a chat wrote. Empty in the store copy |
| `buttons.js`, `plugins.js` | Buttons from plugins |
| `options.html`, `link.js` | Settings and connecting |

## Test

`node --test extension/tests/*.test.mjs` runs without a browser. `extension/tests/harness/` has a small stand in for the app, and `browser.mjs` starts a headless Chrome for Testing with the extension in it.

## Store file

`node scripts/pack-extension.mjs` writes `dist/alter-extension-<version>.zip`, to install by hand. With `--store` it writes `dist/alter-extension-<version>-store.zip` for the Chrome Web Store, where `tabs-script.js` is empty, so a chat cannot run a script. The text for the Chrome Web Store is in [STORE.md](STORE.md).

More in [Bridge and extension](../docs/bridge-and-extension.md).
