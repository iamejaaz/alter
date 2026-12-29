# Bridge and extension

## The bridge

The desktop app runs a small HTTP server on `127.0.0.1:8765` (`src-tauri/src/bridge.rs`). Any local client holding the pairing token can use the bridge. The extension worker checks the sending page before making authenticated requests and rejects redirects.

Ordinary web pages have the grammar action. GitHub and the configured helpdesk have their respective panel actions. Panel buttons and keyboard shortcuts ignore synthetic events dispatched by page scripts. Page summaries and grammar checks keep page text literal, with no expansion of local paths or review feedback. Claude Code and Codex run those actions without tools, skills or configured MCP servers. A Codex version that cannot run without its shell tool is refused for them, with a message to update Codex or pick another model.

On Unix, Alter creates the token, pasted screenshots and Terminal handoff scripts with owner-only permissions. Existing token permissions are repaired on startup. Pasted screenshots are deleted when their run finishes with an answer. Those from a stopped or failed run stay so a follow-up can still read them. Once they are an hour old, they are deleted at the next pasted screenshot or when Alter next starts. The Terminal script removes itself before it exports the repro environment. Alter removes a failed handoff or a script that has not started after one minute.

Run `node --test extension/tests/access.test.mjs extension/tests/panel.test.mjs` and `cargo test --offline --manifest-path src-tauri/Cargo.toml --lib bridge_file_tests` for the offline access, panel and file checks.

- **Token:** minted on first start and stored in `bridge.token` in the app data folder (`~/Library/Application Support/com.ejaaz.alter/`). The extension gets it when you connect it, see [How connecting works](#how-connecting-works). Settings, Browser extension also shows it under **Connect with a token instead**, and says whether the extension is connected. If the extension is not connected, **Settings → General → Your browser → Set up the extension** opens the same page. Turning **Your browser** off stops Alter from sending any command to your browser tabs until you turn it on again.
- **Port:** fixed at 8765. If another process holds it the bridge does not start and the app log shows `bridge: failed to bind 127.0.0.1:8765`.
- **No keys leave the app.** The extension sends a connection id, the bridge looks up the key or runs the CLI.
- The run list the bridge keeps is in memory. Restarting the app empties it, which is why a panel can say `Alter restarted and lost this run`.

### Routes

| Route | Purpose |
| --- | --- |
| `POST /pair`, `POST /pair/status` | Connect an extension without a token: ask, then wait for the answer. The only routes that need no token |
| `GET /connections` | The connections the extension may pick, with an `isClaudeCode` flag |
| `GET /runs`, `POST /dismiss`, `POST /cancel` | The run list shown in the popup and the app sidebar, remove one or all, stop one |
| `GET /panels` | The browser panels of the installed plugins, the official plugins that are missing or too old, and what was left out of a panel and why |
| `POST /panel-run` | Run one action of a panel: `{key, action, ref, url, connectionId, ...}`. The app fills the plugin's prompt, picks the tools and refuses a run when the page changed. The extension worker sets `url` from the tab |
| `POST /ticket-context` | The gathered ticket bundle |
| `POST /agent-poll` | The steps and the text of a run |
| `POST /pr-reviewed` | Whether you already reviewed a PR, its newest commit and who opened it |
| `POST /gh` | Post a review as you |
| `GET /review-requests` | PRs waiting for your review |
| `POST /fr-write` | A site write the agent proposed, run only after you approve it in the panel |
| `POST /update` | `git pull --ff-only` in Alter's repo, returns the new commits and which parts changed |
| `POST /browser/next` | The next browser command for the extension, `{browser}`. It waits up to 20 seconds |
| `POST /browser/result` | `{id, started: true, browser}` when the extension begins, then `{id, ok, result}` or `{id, ok: false, error}` |
| `POST /mcp/<chat>` | The browser tools for Claude Code and Codex. The chat id in the address keeps the tabs of each chat apart |
| `GET /repro-info`, `POST /agent-start` with mode `auto` | Only an older extension calls them. They answer in the old shape, so it shows that it must be updated |
| `POST /support`, `POST /agent-start`, `POST /open-chat`, `POST /assistant`, `POST /gh-checks` | Gone. An older extension still calls them, so they answer 410 with a message to update the extension |

## Install the extension

It works in Brave, Chrome, Edge, Arc, Vivaldi, Opera and Chromium.

1. In Alter, open **Settings → Browser extension**, pick your browser and click **Set up**. Alter copies the extension to `browser-extension/Alter` in the app data folder, shows that folder and opens the browser. On a Mac the extensions page opens too. On Windows and Linux browsers do not let another app open it, so go to `chrome://extensions`.
2. On the extensions page turn on Developer mode, and leave it on: browsers turn off an extension loaded from a folder when it is off. If an older Alter is listed, remove it first. Two copies would both answer the same chats.
3. Click **Load unpacked** and pick the folder.
4. A page of the extension opens and shows a code. Alter shows the same code. Click **Allow** in Alter, then **Connect** on that page.
5. Pick a connection per action, and a Claude Code model for the ones that use Claude Code.

The setup page ticks each step when Alter sees that it is done, and names the browsers that are connected. **If this does not work** under a step says what to try.

When a chat needs your browser and the extension is not connected, the chat gives these steps, and a notice above the message box offers **Set up the extension** and **Use Alter’s browser**. The second one carries on in the [agent browser](chat.md#agent-browser), which does not have your sign ins.

**Connect with a token instead**, on both pages, is the way by hand: copy the token in Alter and paste it in the extension settings.

If you work on the extension itself, load the `extension/` folder of your checkout instead and connect it with the token. That copy has another extension id, so it cannot ask to connect.

### How connecting works

The extension sends `POST /pair` with the name of the browser. Alter answers with an id and a 6 digit code, comes to the front and asks you. The page asks `POST /pair/status` every second and gets the token once, after you click **Allow**. The page keeps it only after you click **Connect** there, so another program on that port cannot connect itself. Allow only the code you see on the Alter page. Alter accepts a request only from the extension it ships: the copy carries a fixed `key`, which gives it the same id on every computer. It keeps one open at a time, drops it after 2 minutes, gives the token only to the extension and id that asked, and takes at most 6 requests in 5 minutes. After **Don’t allow** it asks nothing more for 5 minutes, unless you click **Set up** again. The code is in `src-tauri/src/extension.rs`.

### Updates

Alter ships the extension inside the app. On every start it compares its files with the copy and, when they differ, writes the new files beside the copy and swaps the folders. It never writes in a browser's own profile. The copy has a `version_name` with a mark of its files. The extension reads it from the folder every 30 seconds and reloads itself when it changed, no browser command runs and no connection request is open.

In **Recently finished**, the time beside each result tells you how long ago the run started.

After pulling new extension code in a checkout: reload it on the extensions page, then refresh any GitHub or helpdesk tab. A tab opened before the reload shows `The Alter extension was updated. Refresh this page to keep using it.`

## Extension settings page

| Field | Stored as | What it does |
| --- | --- | --- |
| Token | `token` | Set by **Connect**. Never sent. Every bridge call is signed with it, and the extension accepts an answer only when the app signs it with the same token |
| Model per action (PR review, grammar, support, page summary) | `models` | Connection id per action. Grammar and page summary start with Claude Code, else with your first connection. **Not set** is kept only when you pick it. A connection that is gone is replaced by the Claude Code connection. When a model or the connection to Alter is missing, the grammar button says so and opens this page |
| Claude Code model | `claudeModel` | Opus, Sonnet or Haiku for the Claude Code actions |
| Helpdesk site | `helpdeskSite` | Your own helpdesk origin. `support.frappe.io` is built in. A custom origin registers the support panel on it |
| Grammar everywhere | `grammarEverywhere` | Show the grammar pill on every editable field, not only GitHub and helpdesk |
| Auto review | `autoReview` | Every minute, review PRs where you were requested as reviewer. It needs the Frappe plugin, and a notification says so when it is missing. When a review is ready you get a notification, and you post it from the PR page. A PR page that is already open shows the automatic review as it runs, and **Review with Alter** opens a review that is running or waiting instead of starting a second one |
| Browser buttons | `panels` | Shown only when something needs your attention: a plugin to install or update to get the buttons back or to use auto review, or a part of a panel that was left out and why. The page itself also names the plugin where its buttons would be. The last list from the app is kept, so the buttons stay while Alter is closed |
| Your browser | `tabOrigins` | Sites that Claude and Codex chats may open and use in your own browser. A site is added when you share a tab (**Let Alter use this tab**) or click **Allow this site** in the window that opens the first time a chat asks for it. The chat waits up to 25 seconds for your answer. When you allow the site later, the window says so and you tell the chat to go on. Only http and https pages can be used. When a tab moves to a site that is not on the list, the chat gets no page content until you allow it. **Remove** takes a site off the list |

## Panels

The buttons come from plugins. The Frappe plugin adds **Review with Alter** to GitHub pull requests. The Frappe Support plugin adds **Fix with Alter** to GitHub issues, and **Summarize** and **Diagnose** to helpdesk tickets. Install or update them in Alter, Settings, Plugins. A button shows within a minute after its plugin is installed and goes away within a minute after it is removed.

Another plugin can add its own buttons on GitHub with a `panel.json` in its skill folder. Its runs can read files and pull requests, and cannot change anything. When two panels fit one page, both get buttons and one panel is open at a time.

Every button opens a panel that:

- streams the agent's steps, folded away once the run finishes, with a toggle to open them
- can be dragged by its header and resized from any edge or corner, the size and position are remembered per site, double click the header to reset
- keeps its run going when you open another PR or ticket, and comes back to it when you return
- takes follow up questions while a run is going: the message queues, **Send now** interrupts the run and continues it after answering. Enter sends and Shift+Enter starts a new line. The Frappe panels also take pasted screenshots, 6 at most
- offers **Retry** after an error, and **Update Claude Code** or another Claude model when that is the reason. Actions that always run on Sonnet offer only **Retry**
- shows **Copy** (the comments while you preview them, else the review, else the newest answer), **Report a mistake** (thumbs down), minimise and close in the header. A mistake you report is saved in `feedback/pr.json` or `feedback/support.json` in the app data folder, and the last 20 go into every later PR review or ticket diagnosis as corrections to learn the general lesson from. **Undo** right after saving removes it, and you can edit the file by hand. If an edit leaves it unreadable, Alter says so and saves nothing until you fix it

PR panel extras: **Preview comments** and posting (the preview is the confirmation: one click on Comment, Request changes or Approve posts what the cards show, and the note under the buttons names the PR; what you edit or drop stays that way after **Back**, until a new review; after a good post the button says Posted and the same text cannot be sent twice, also after you close the panel or reload the page), **Fix this PR** (hidden when the verdict is READY) and **Push to PR** (both need the Frappe Support plugin too), **Verify on bench** (with no repro bench set it says where to set one), **Continue in Alter** (opens an Alter chat carrying the review and the follow-ups; when Alter is set to Auto, this first turn runs in Ask first mode, so edits and commands wait for your approval, also when you retry it). A follow-up that asks to verify, reproduce, or run something on the bench or console runs on the repro bench with the Verify on bench permissions.

Ticket panel extras: the last answers of **Summarize** and **Diagnose** on a ticket, with the follow ups, stay in the browser for 3 days (20 newest). The buttons open them with **Run again**. **Diagnose** gives a first take, then checks it on the bench. Reloading the page during either step keeps both answers and carries on. If the first take finished while the page was closed, the panel says it is not checked yet and offers **Confirm on bench**. **Continue in** Alter chat, fr assistant, or Prepare fix. **Push & open PR** shows only when the newest **Prepare fix** finished, also after you reload the page or come back to the ticket, and asks before it pushes. **Approve & run** cards for any site write the agent proposes.

Issue panel extras: **Fix with Alter** prepares a fix on a local branch. **Push & open PR** then shows until a pull request is open, and asks before it pushes.

What the agents behind these panels are allowed to do is in [agents.md](agents.md).

## Runs in the app sidebar

Runs started from the extension also show at the top of Alter's sidebar. Clicking one opens a panel beside the chat, not the browser:

- **Status:** running with its time, finished with how long it took, or stopped with the reason. **Stop** ends a running one.
- **Result:** the review or the diagnosis as written, refreshed every 2 seconds while it runs. The JSON block of review comments is hidden; post those from the PR panel.
- **What it did:** the steps, folded.
- **Open PR on GitHub**, **Open ticket** or **Open page** opens the link only when you click it. **Copy** copies the result.

The panel reads `bridge_run` from the bridge's in memory list, so a run is gone after Alter restarts or 12 hours after it ends.

## Popup

The popup says **Connected**, that Alter is not open, or offers **Connect**. While a chat works in the browser the extension button shows **On**, and the popup has **Stop**.

**Update** shows only for an extension loaded from a checkout. It runs `git pull --ff-only` in Alter's own repo through the bridge (`POST /update`), lists the new commits, and reloads the extension when files under `extension/` changed. Refresh open GitHub and helpdesk tabs after that. The same button is in the app, Settings, General, Update Alter. A copy of Alter installed from a release has no repo, so the button tells you to download the newest extension instead.

It also shows runs in progress with Stop, and runs finished in the last 12 hours with × and Clear. **Describe this page** summarises the active tab.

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
| `tabs_list`, `tab_open`, `tab_close`, `navigate` | List, open, close and move tabs. With `browser` the chat picks one of several connected browsers by name. A chat can use tabs it opened and tabs you shared, and can only close tabs it opened. `navigate` and `tab_close` stop when the page holds typed text that is not saved, unless the chat passes `force` |
| `read_page`, `page_text`, `find` | Read the page with a `[ref]` for each control, its plain text, or search it. Frames inside the page are read when their site is allowed |
| `click`, `hover`, `drag`, `scroll`, `scroll_to` | Act on a ref, or on a point of the last screenshot. A ref that is covered, disabled or now shows something else is refused with the reason |
| `type`, `press_key`, `set_value` | Type, press key combinations, and set lists, checkboxes, dates and sliders. Copy, cut and paste keys are refused so your clipboard is left alone |
| `upload_file` | Put files into a file field. Only files in the chat folder or attached to a chat, up to 20 MB. In Auto also other files, never ones that hold keys or passwords, hidden files in your home folder, or files that apps keep in `Library` |
| `screenshot`, `resize`, `wait` | A picture of the page, a part of it or all of it, another page size, and a pause |
| `console_messages`, `network_requests` | What the page logged and requested since the chat began to use the tab. Keys, cookies, tokens and passwords in forms are hidden where Alter recognises them. For a site you did not allow, only the method, status, type and site are shown |
| `run_script` | Run JavaScript in the page |
| `batch` | Several of these in one call. It stops at the first error |

- `run_script` and `upload_file` show a card each time, except in Auto. There is no "always allow" for them. The card names the site, and the step is refused when the tab has moved to another site by then.
- While a chat works in a tab, the page has a grey border and a bar that says **Alter is using this tab**. **Stop** ends the step, and the chat cannot use the browser again until you write to it. A message you send while it still works counts once the chat has read it, if you wrote it after **Stop**. Closing the browser's own debugging bar does the same. The bar is left out of screenshots. It also shows on pages that were open before you installed or updated the extension.
- Two chats can work at the same time. Each has its own last tab and refs, and cannot use a tab the other one opened.
- Every call answers within 50 seconds. When the extension has not been seen for 75 seconds, the chat is told within 5 seconds that the Alter extension is not connected.
- A chat stays in the browser it started in. When that browser is closed, the chat moves to another connected one after about 30 seconds, unless you named the browser.
- Browser pages such as `chrome://` and the extension stores cannot be used.

## Related

- [troubleshooting.md](troubleshooting.md#extension-and-bridge) for pairing and panel errors

## Staying current

A copy that Alter installed follows [Updates](#updates). An extension loaded from a checkout asks the bridge for the last commit that touched `extension/` (`GET /ext-version`) when you start something, at most every 15 seconds. When that differs from the version it loaded with, it reloads itself and asks you to refresh the page. A run that is already polling is never interrupted. You only reload it by hand once, to get this check.
