# Changelog: Alter browser extension

## 0.2.111

- **A tab you open yourself stays yours** when the page a chat works on tries to open a window at the same time.
- **Stop on the page works while the page shows a dialog.**
- **The page you send includes the text inside its frames and web components**, and the text you selected there. A page without text, such as a PDF, can be sent too, and the chat looks at it itself.
- **A new tab opens beside the panel of its chat**, never in a private window of another chat, and also when all browser windows are closed.
- **Reload after an update waits** until the chat has answered.
- **A question about a tab goes away** when you close that tab.

## 0.2.105

- **A file goes only to the site named on the card.** When the file field belongs to another site, the message says so.
- **A picture of a page is taken after the page has stopped changing.**
- **The bar that says Alter is using a tab looks the same on every page.**

## 0.2.104

- Same as 0.2.103. Only the Alter app changed.

## 0.2.103

- **It says what it reads and who gets it before it connects.** A browser that is already connected is not asked again.
- **It needs fewer permissions**, and runs no script on pages you do not use it on.
- **Fields a page marks as card details, one time codes or passwords are hidden** when a chat reads the page.
- **It links to the Alter app when the app is missing**, and says when two copies are connected in one browser.
- **The name of the chat stays readable** in a narrow panel with large text.

## 0.2.102

- Same as 0.2.101. Only the Alter app changed.

## 0.2.101

- **Try again asks first** when you are on a different page than before.
- **A plugin button that fails says what to do next.**
- **The notice that Alter works in the browser goes away after Stop.**
- **The panel shows the whole site name**, and Settings shows when the panel connected.

## 0.2.100

- **Links in your own messages can be clicked.**

## 0.2.99

- **Setup in Alter shows one step at a time**, and says what to do when a code ran out or was not allowed.
- **The icon is the Alter logo.**

## 0.2.98

- **One panel for everything**: click the Alter button or press Alt+Shift+A on any page, and type what you want. The same click closes it.
- **You see which page goes with your message** and can leave it out. Alter reads the page when you press Send.
- **It is a normal Alter chat**: go on in the desktop app, or pick an earlier chat from the clock button.
- **Alter asks in the panel** before a command, a step on a page or a new site. A yes to a site in the panel ends with that answer.
- **Close the panel at any time**: the answer goes on, and your draft and place are kept.
- **Plugins can add buttons on the sites they name.** A button starts a chat in the panel.
- **Gone**: the grammar pill and Fix grammar, Describe this page, the popup, the review and ticket panels, automatic reviews and their notifications, and a model for each action. Ask for the same things in the panel, or use a plugin.
- **Refresh open tabs**: an old tab can show the old grammar pill until then.
- **Chrome 140 or newer is needed.**
- **Chats can do more in your browser**: click by point, hover, drag, set lists and dates, upload files, read frames, the console and requests, run several steps in one call, and run a script after you allow it.
- **Two chats can use your browser at the same time**, each in its own tabs.
- **A sign shows when Alter is using a tab**, with **Stop**.
- **Clicks and typing land where the chat meant**: a covered, disabled or changed control is refused with the reason, and a page that moved to another site gets no input.
- **After a click the chat sees what changed**, also on long pages and in dialogs. `find` takes plain phrases and names the row, and links show where they go.
- **The button shows On while a chat works.** Stop is on the page and in the panel.
- **Connect without a token**: the extension comes with the app, and connects after you check a code and click Allow in Alter and Connect in the browser. The token is still there under a fold.
- **It updates itself** when Alter does.

## 0.1.0

- **PR review (GitHub)** — maintainer-lens review with a live tool feed; Draft comment; editable post preview before *Post as comment* / *Request changes*; follow-ups; reconnect after a page reload.
- **Frappe Helpdesk agent** — Summarize / Diagnose / Draft on `support.frappe.io` tickets. Read-only (site writes blocked), uses the `frappe-support-diagnosis` skill; proposed writes appear as Approve & run cards. **Continue in… →** Alter chat / fr assistant / Create PR. Reconnect after reload.
- **Grammar fix** (right-click) and **Describe this page** (popup).
- **Models & bridge** — per-action model + Claude sub-model (Opus/Sonnet/Haiku); no keys in the browser (token-gated localhost bridge); live feed via polling (no timeout); Stop kills the run; session-limit banner.
