const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const shots = process.env.ALTER_LIST_SHOTS;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54330, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const errors = [];
    const start = async (setup = "") => {
      const context = await browser.newContext({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const now = Date.now();
          const talk = (id, title, more) => ({ id, title, createdAt: now - 1000, connectionId: "conn-api", model: "example-model",
            messages: [{ role: "user", content: "Question for " + title, createdAt: now - 1000 }, { role: "assistant", content: "Answer." }], ...more });
          if (!localStorage.testReady) {
            localStorage.testReady = "1";
            window.__HARNESS_CHATS__ = ["One", "Two", "Three", "Four", "Five"].map((name, i) => talk("t" + (i + 1), "Task " + name, { createdAt: now - i * 1000, messages: [
              { role: "user", content: "Question " + name, createdAt: now - i * 1000 }, { role: "assistant", content: "Answer." }] }));
            ${setup}
            localStorage.testChats = JSON.stringify(window.__HARNESS_CHATS__);
          } else window.__HARNESS_CHATS__ = JSON.parse(localStorage.testChats);
          const CHATS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (cmd === "quick_complete" || cmd === "complete_once") {
              (window.asked ??= []).push({ cmd, ...args });
              await new Promise(resolve => setTimeout(resolve, 600));
              if (window.noTitle) throw "HTTP 500";
              return '"Export Fix For Reports"';
            }
            if (cmd === "test_link") return emit("alter://link-draft", null);
            if (cmd === "take_link_draft") {
              const waiting = window.waitingLink ?? JSON.parse(sessionStorage.waitingLink ?? "null");
              window.waitingLink = null;
              delete sessionStorage.waitingLink;
              return waiting;
            }
            if (cmd === "plugin:dialog|open") return "/Users/example/code";
            if (cmd === "clone_repo" || cmd === "create_repo") {
              (window.repos ??= []).push({ cmd, ...args, onProgress: undefined });
              if (args.name === "taken") throw "/Users/example/code/taken already exists. Choose another folder name.";
              if (cmd === "clone_repo") {
                args.onProgress.onmessage?.("Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s");
                await new Promise((resolve, reject) => { window.cloned = resolve; window.stopClone = () => reject("Stopped."); });
              }
              return args.parent + "/" + args.name;
            }
            if (cmd === "stop_clone") { setTimeout(() => window.stopClone(), 100); return; }
            if (cmd === "delete_attachments") (window.deleted ??= []).push(...args.ids);
          `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      const side = page.getByLabel("Chat sidebar");
      await side.locator("[data-chat]").first().waitFor();
      return {
        context, page, side,
        box: page.getByLabel("Message Alter", { exact: true }),
        row: id => side.locator(`[data-chat="${id}"]`),
        rows: () => side.locator("[data-chat]").evaluateAll(list => list.map(el => el.dataset.chat)),
        menu: async id => { await side.locator(`[data-chat="${id}"]`).click({ button: "right" }); },
        item: name => side.getByRole("group", { name: "Chat actions" }).getByRole("button", { name, exact: true }),
        shot: async name => {
          if (!shots) return;
          for (const colorScheme of ["dark", "light"]) {
            await page.emulateMedia({ colorScheme });
            await page.waitForTimeout(150);
            await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
          }
          await page.emulateMedia({ colorScheme: "dark" });
        },
      };
    };

    const scenarios = {
      async undo() {
        const { context, page, side, box, row, rows, menu, item, shot } = await start(`window.__HARNESS_CHATS__[2].unread = true;`);
        const undo = side.getByRole("button", { name: "Undo", exact: true });
        await row("t1").click();
        await menu("t3");
        await item("Archive").click();
        await side.getByText('Archived "Task Three".').waitFor();
        assert.deepEqual(await rows(), ["t1", "t2", "t4", "t5"]);
        await shot("archive-undo");
        await undo.click();
        assert.deepEqual(await rows(), ["t1", "t2", "t3", "t4", "t5"]);
        await row("t3").getByTitle("New reply").or(row("t3").locator("[title='New reply']")).first().waitFor();

        await menu("t1");
        await item("Archive").click();
        await page.waitForFunction(() => document.activeElement?.ariaLabel === "Message Alter");
        await box.press("Meta+z");
        assert.deepEqual(await rows(), ["t1", "t2", "t3", "t4", "t5"]);
        assert.equal(await row("t1").getAttribute("aria-current"), "page");

        await menu("t2");
        await item("Snooze for 1 hour").click();
        await side.getByText(/Snoozed "Task Two" until/).waitFor();
        await box.click();
        await box.pressSequentially("abc");
        await box.press("Meta+z");
        await side.getByText("Snoozed", { exact: true }).waitFor();
        await undo.click();
        await side.getByText("Snoozed", { exact: true }).waitFor({ state: "hidden" });
        assert.deepEqual(await rows(), ["t1", "t2", "t3", "t4", "t5"]);

        await page.getByRole("button", { name: "Hide sidebar" }).click();
        await page.keyboard.press("Meta+k");
        await page.getByRole("combobox", { name: "Command palette" }).fill("Archive chat");
        await page.keyboard.press("Enter");
        const floating = page.locator("main").getByRole("button", { name: "Undo", exact: true });
        await floating.waitFor();
        await shot("archive-undo-no-sidebar");
        await floating.click();
        await page.getByRole("button", { name: "Show sidebar" }).click();
        assert.deepEqual(await rows(), ["t1", "t2", "t3", "t4", "t5"]);
        await context.close();
      },
      async select() {
        const { context, page, side, row, rows, menu, item, shot } = await start(`
          const files = [{ id: "shared", kind: "image", name: "a.png", stored: true }];
          window.__HARNESS_CHATS__[1].messages[0].attachments = files;
          window.__HARNESS_CHATS__[2].messages[0].attachments = files;`);
        const bar = side.getByRole("group", { name: "Selected chats" });
        await row("t1").click();
        await row("t2").click({ modifiers: ["Meta"] });
        await bar.getByText("1 selected").waitFor();
        await row("t4").click({ modifiers: ["Shift"] });
        await bar.getByText("3 selected").waitFor();
        assert.equal(await row("t1").getAttribute("aria-current"), "page");
        await shot("select-chats");
        await page.keyboard.press("Escape");
        await bar.waitFor({ state: "detached" });
        await menu("t2");
        await item("Select").click();
        await row("t3").click({ modifiers: ["Meta"] });
        await menu("t3");
        await shot("select-menu");
        await item("Archive 2 chats").click();
        await side.getByText("Archived 2 chats.").waitFor();
        await bar.waitFor({ state: "detached" });
        assert.deepEqual(await rows(), ["t1", "t4", "t5"]);
        await page.keyboard.press("Meta+z");
        assert.deepEqual(await rows(), ["t1", "t2", "t3", "t4", "t5"]);

        await row("t4").click({ modifiers: ["Meta"] });
        await row("t5").click({ modifiers: ["Meta"] });
        await menu("t5");
        await item("Move to project").click();
        await side.getByRole("group", { name: "Move to project" }).getByRole("button", { name: "Demo", exact: true }).click();
        await side.getByRole("button", { name: "Demo", exact: true }).first().waitFor();

        await row("t2").click({ modifiers: ["Meta"] });
        await row("t3").click({ modifiers: ["Meta"] });
        await bar.getByRole("button", { name: "Delete" }).click();
        const ask = page.getByRole("alertdialog");
        await ask.getByText("Delete 2 chats? This can't be undone.").waitFor();
        await ask.getByRole("button", { name: "Cancel" }).click();
        await bar.getByText("2 selected").waitFor();
        await bar.getByRole("button", { name: "Delete" }).click();
        await ask.getByRole("button", { name: "Delete" }).click();
        await bar.waitFor({ state: "detached" });
        assert.deepEqual((await rows()).sort(), ["t1", "t4", "t5"]);
        await page.waitForFunction(() => window.deleted?.includes("shared"));
        await row("t4").click({ modifiers: ["Meta"] });
        await side.getByRole("button", { name: "Demo", exact: true }).first().click();
        await bar.waitFor({ state: "detached" });
        await context.close();
      },
    };
    scenarios.tidy = async () => {
      const { context, page, side, rows, row, menu, item, shot } = await start(`
        const day = 86400000;
        const old = (name, more) => talk(name.replace(/\\W/g, ""), name, { createdAt: now - 40 * day, lastAt: now - 40 * day, messages: [
          { role: "user", content: "Old question", createdAt: now - 40 * day }, { role: "assistant", content: "Answer." }], ...more });
        window.__HARNESS_CHATS__ = [window.__HARNESS_CHATS__[0], old("Finished A"), old("Finished B"), old("Pinned old", { pinned: true }),
          old("Unread old", { unread: true }), old("Draft old"), old("Snoozed old", { snoozedUntil: now + day }), old("Imported old", { keptAt: now }),
          old("Queued old", { queue: [{ text: "Later" }], queueHeld: "stopped" }), old("Paired old", { peer: { pid: 1, name: "Session" } }), old("Recent", { lastAt: now - 20 * day })];
        localStorage.setItem("alter.drafts", JSON.stringify({ Draftold: "Not sent" }));
        localStorage.setItem("alter.scheduled", "[]");`);
      const all = await rows();
      await page.waitForTimeout(6000);
      assert.deepEqual(await rows(), all);
      await page.keyboard.press("Meta+,");
      const settings = page.getByRole("region", { name: "Settings" });
      await settings.getByRole("combobox", { name: "Archive finished chats" }).click();
      await page.getByRole("option", { name: "After 30 days" }).click();
      await settings.getByText("Archive finished chats", { exact: true }).scrollIntoViewIfNeeded();
      await shot("archive-setting");
      await page.keyboard.press("Escape");
      await side.getByText("Archived 2 chats, not used for 30 days.").waitFor({ timeout: 15000 });
      await shot("archive-tidy");
      assert.deepEqual(all.filter(id => ![].concat("FinishedA", "FinishedB").includes(id)), await rows());
      await side.getByRole("button", { name: "Archived", exact: true }).click();
      await menu("FinishedA");
      await item("Unarchive").click();
      await page.waitForFunction(() => document.querySelectorAll("[data-chat]").length === 11);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")).archiveAfter), 30);
      await context.close();
    };
    scenarios.pins = async () => {
      const { context, page, side, rows, row, menu, item, shot } = await start(`
        for (const c of window.__HARNESS_CHATS__.slice(0, 3)) c.pinned = true;
        window.__HARNESS_CHATS__[1].projectId = "proj-1";
        window.__HARNESS_CHATS__[2].projectId = "proj-1";`);
      assert.deepEqual((await rows()).slice(0, 3), ["t1", "t2", "t3"]);
      const at = async id => { const b = await row(id).boundingBox(); return { x: b.x + 60, y: b.y + b.height / 2 }; };
      const from = await at("t3");
      const to = await at("t1");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, from.y - 8, { steps: 4 });
      await page.mouse.move(to.x, to.y - 6, { steps: 6 });
      await shot("pin-drag");
      await page.mouse.up();
      await page.waitForFunction(() => document.querySelector("[data-chat]").dataset.chat === "t3");
      assert.deepEqual((await rows()).slice(0, 3), ["t3", "t1", "t2"]);
      await row("t3").focus();
      await page.keyboard.press("Alt+Shift+ArrowDown");
      assert.deepEqual((await rows()).slice(0, 3), ["t1", "t3", "t2"]);
      assert.equal(await page.evaluate(() => document.activeElement.dataset.chat), "t3");
      await menu("t4");
      await item("Pin").click();
      assert.deepEqual((await rows()).slice(0, 4), ["t4", "t1", "t3", "t2"]);
      await side.getByRole("combobox", { name: "Project" }).click();
      await page.getByRole("option", { name: "Demo" }).click();
      assert.deepEqual(await rows(), ["t3", "t2"]);
      await row("t2").focus();
      await page.keyboard.press("Alt+Shift+ArrowUp");
      assert.deepEqual(await rows(), ["t2", "t3"]);
      await side.getByRole("combobox", { name: "Project" }).click();
      await page.getByRole("option", { name: "All chats" }).click();
      assert.deepEqual((await rows()).slice(0, 4), ["t4", "t1", "t2", "t3"]);
      await context.close();
    };
    scenarios.title = async () => {
      const { context, page, side, row, menu, item, shot } = await start(`
        window.__HARNESS_CHATS__[0].titled = true;
        window.__HARNESS_CHATS__[0].messages.push({ role: "user", content: "Internal", hidden: true }, { role: "user", content: "Now fix the export" }, { role: "assistant", content: "Fixed." });
        window.__HARNESS_CHATS__[1].connectionId = "conn-cc";
        window.__HARNESS_CHATS__[2].connectionId = "conn-codex";
        const stored = JSON.parse(localStorage.getItem("alter.settings"));
        stored.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
        localStorage.setItem("alter.settings", JSON.stringify(stored));`);
      await menu("t1");
      await shot("row-menu");
      await item("New title").click();
      await side.getByText("Making a new title…").waitFor();
      await side.getByText('New title: "Export Fix For Reports".').waitFor();
      assert.equal(await row("t1").innerText(), "Export Fix For Reports");
      const first = await page.evaluate(() => window.asked[0]);
      assert.equal(first.cmd, "quick_complete");
      assert.ok(first.prompt.includes("Question One") && first.prompt.includes("Now fix the export") && !first.prompt.includes("Internal"));
      await side.getByRole("button", { name: "Undo", exact: true }).click();
      assert.equal(await row("t1").innerText(), "Task One");
      await menu("t2");
      await item("New title").click();
      await side.getByText('New title: "Export Fix For Reports".').waitFor();
      assert.deepEqual(await page.evaluate(() => [window.asked[1].cmd, window.asked[1].model]), ["complete_once", "haiku"]);
      await menu("t3");
      await item("New title").click();
      await side.getByText("Could not make a new title on the connection of this chat. Use Rename instead.").waitFor();
      await page.evaluate(() => { window.noTitle = true; });
      await menu("t2");
      await item("New title").click();
      await side.getByText(/Could not make a new title/).waitFor();
      assert.equal(await row("t2").innerText(), "Export Fix For Reports");
      await context.close();
    };
    scenarios.shortcuts = async () => {
      const { context, page, side, row, rows, shot, box } = await start();
      const open = id => page.waitForFunction(id => document.querySelector(`[data-chat="${id}"]`)?.getAttribute("aria-current") === "page", id);
      await page.keyboard.press("Meta+2");
      await open("t2");
      await page.keyboard.press("Control+Tab");
      await open("t3");
      await page.keyboard.press("Control+Shift+Tab");
      await page.keyboard.press("Control+Shift+Tab");
      await open("t1");
      await page.keyboard.press("Control+Shift+Tab");
      await open("t5");
      await page.keyboard.press("Meta+9");
      await open("t5");
      await page.keyboard.press("Meta+\\");
      await page.keyboard.press("Meta+1");
      await open("t1");
      await page.keyboard.press("Meta+\\");
      await page.keyboard.press("Meta+Shift+m");
      await page.getByRole("group", { name: "Model and reasoning" }).waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Meta+k");
      await page.getByRole("combobox", { name: "Command palette" }).fill("Keyboard sh");
      await page.keyboard.press("Enter");
      const settings = page.getByRole("region", { name: "Settings" });
      const key = name => settings.getByRole("button", { name, exact: true });
      await key("New chat: ⌘N. Change").waitFor();
      await shot("shortcuts");
      await key("Archive the open chat: not set. Change").click();
      await key("Press keys for Archive the open chat").waitFor();
      await page.keyboard.press("e");
      await settings.getByText("Add ⌘ or ⌃ so that typing still works.").waitFor();
      await page.keyboard.press("Meta+n");
      await settings.getByText("⌘N is used by “New chat”. Change that one first.").waitFor();
      await shot("shortcuts-taken");
      await page.keyboard.press("Meta+3");
      await settings.getByText("⌘3 is used by “Open chat 1 to 9 in the list”. Change that one first.").waitFor();
      await page.keyboard.press("Meta+c");
      await settings.getByText("⌘C already has a fixed use.").waitFor();
      await page.keyboard.press("Alt+ArrowLeft");
      await settings.getByText("⌥← already has a fixed use.").waitFor();
      await page.keyboard.press("Meta+Shift+e");
      await key("Archive the open chat: ⇧⌘E. Change").waitFor();
      await key("New chat: ⌘N. Change").click();
      await page.keyboard.press("Escape");
      await key("New chat: ⌘N. Change").click();
      await page.keyboard.press("Backspace");
      await key("New chat: not set. Change").waitFor();
      await key("Search chats: ⌘P. Change").click();
      await page.keyboard.press("Meta+n");
      await key("Search chats: ⌘N. Change").waitFor();
      await settings.getByRole("button", { name: "Reset New chat" }).click();
      await settings.getByText("⌘N is used by “Search chats”. Change that one first.").waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Meta+2");
      await open("t2");
      await page.keyboard.press("Meta+Shift+e");
      await side.getByText('Archived "Task Two".').waitFor();
      await page.keyboard.press("Meta+n");
      await page.getByRole("dialog", { name: "Search chats" }).or(page.getByRole("combobox", { name: "Search chats" })).first().waitFor();
      await page.keyboard.press("Meta+n");
      await page.reload();
      await row("t1").waitFor();
      await page.keyboard.press("Meta+,");
      await settings.getByRole("tab", { name: "Shortcuts" }).or(settings.getByRole("button", { name: "Shortcuts", exact: true })).first().click();
      await key("Search chats: ⌘N. Change").waitFor();
      await settings.getByRole("button", { name: "Reset all" }).click();
      await key("New chat: ⌘N. Change").waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("alter.shortcuts")), null);
      await context.close();
    };
    scenarios.clear = async () => {
      const { context, page, row, box } = await start(`localStorage.setItem("alter.drafts", JSON.stringify({ t2: "Not needed" }));`);
      await row("t2").click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Message Alter"]').value === "Not needed");
      await box.press("Meta+a");
      await box.press("Backspace");
      await page.waitForFunction(() => localStorage.getItem("alter.drafts") === "{}");
      await row("t1").click();
      await row("t2").click();
      assert.equal(await box.inputValue(), "");
      await context.close();
    };
    scenarios.aside = async () => {
      const { context, page, side, row, box, menu, item, shot } = await start(`
        window.__HARNESS_CHATS__[1].messages[0].attachments = [{ id: "kept", kind: "image", name: "a.png", stored: true }];`);
      const list = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.stash") ?? "[]"));
      await row("t1").click();
      await box.click();
      await box.press("Meta+s");
      await side.getByText("Nothing is set aside.").waitFor();
      await box.fill("First long message");
      await box.press("Meta+s");
      await side.getByText("Set aside. ⌘S brings it back.").waitFor();
      await shot("aside");
      assert.equal(await box.inputValue(), "");
      await row("t2").click();
      await box.click();
      await box.press("Meta+s");
      assert.equal(await box.inputValue(), "First long message");
      assert.deepEqual(await list(), []);

      await box.press("Meta+s");
      await box.press("Meta+z");
      assert.equal(await box.inputValue(), "First long message");
      await page.locator('input[type="file"]').first().setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
      await page.getByRole("button", { name: "Remove pic.png" }).waitFor();
      await box.click();
      await box.press("Meta+s");
      await page.getByRole("button", { name: "Remove pic.png" }).waitFor({ state: "detached" });
      const [image] = await list();
      assert.equal(image.attachments[0].dataUrl, undefined);
      assert.ok(image.attachments[0].stored);

      await box.fill("Second message");
      await box.press("Meta+s");
      await box.fill("Third one, being typed");
      await page.keyboard.press("Meta+k");
      await page.getByRole("combobox", { name: "Command palette" }).fill("Bring back");
      await page.keyboard.press("Enter");
      const pick = page.getByRole("dialog", { name: "Messages set aside" });
      await pick.getByRole("option", { name: /First long message/ }).waitFor();
      await shot("aside-list");
      await pick.getByRole("option", { name: /First long message/ }).click();
      assert.equal(await box.inputValue(), "First long message");
      await page.getByRole("button", { name: "Remove pic.png" }).waitFor();
      assert.deepEqual((await list()).map(s => s.input), ["Third one, being typed", "Second message"]);
      await page.reload();
      await row("t2").click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Message Alter"]').value === "First long message");
      await page.getByRole("button", { name: "Remove pic.png" }).click();
      await box.fill("");
      await box.press("Meta+s");
      await pick.getByRole("option", { name: /Second message/ }).click();
      assert.equal(await box.inputValue(), "Second message");

      await page.evaluate(() => {
        const list = JSON.parse(localStorage.getItem("alter.stash"));
        list[0].attachments = [{ id: "kept", kind: "image", name: "a.png", stored: true }];
        localStorage.setItem("alter.stash", JSON.stringify(list));
      });
      await menu("t2");
      await item("Delete").click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await row("t2").waitFor({ state: "detached" });
      await page.waitForTimeout(500);
      assert.ok(!(await page.evaluate(() => window.deleted ?? [])).includes("kept"));

      await row("t1").click();
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) { if (key === "alter.stash") throw new Error("full"); set.call(this, key, value); };
      });
      await box.fill("Must stay");
      await box.press("Meta+s");
      await side.getByText("There is no room to set this message aside, so it stays here.").waitFor();
      assert.equal(await box.inputValue(), "Must stay");
      await page.keyboard.press("Meta+k");
      await page.getByRole("combobox", { name: "Command palette" }).fill("Bring back");
      await page.keyboard.press("Enter");
      await pick.getByRole("option").first().click();
      assert.equal(await box.inputValue(), "Must stay");
      assert.equal((await list()).length, 1);
      await context.close();
    };
    scenarios.jump = async () => {
      const { context, page, row, box, shot } = await start(`
        window.__HARNESS_CHATS__[0].messages = Array.from({ length: 130 }, (_, i) => i % 2
          ? { role: "assistant", content: Array(40).fill("Line of answer " + i).join("\\n\\n") }
          : { role: "user", content: "Prompt " + i, createdAt: now - 1000 });`);
      const top = () => page.evaluate(() => {
        const el = document.querySelector('[data-chat-message="user"]').closest(".overflow-y-auto");
        const line = el.getBoundingClientRect().top;
        const hit = [...el.querySelectorAll('[data-chat-message="user"]')].find(row => Math.abs(row.getBoundingClientRect().top - line - 16) < 3);
        return { hit: hit?.textContent.match(/Prompt \d+/)?.[0], end: el.scrollHeight - el.clientHeight - el.scrollTop < 5, top: el.scrollTop };
      });
      const at = text => page.waitForFunction(text => {
        const el = document.querySelector('[data-chat-message="user"]').closest(".overflow-y-auto");
        return [...el.querySelectorAll('[data-chat-message="user"]')].some(row => Math.abs(row.getBoundingClientRect().top - el.getBoundingClientRect().top - 16) < 3 && row.textContent.includes(text));
      }, text);
      await row("t1").click();
      await page.getByText("Prompt 128", { exact: true }).waitFor();
      await page.waitForTimeout(400);
      await box.click();
      await box.press("Alt+ArrowUp");
      await at("Prompt 128");
      await box.press("Alt+ArrowUp");
      await at("Prompt 126");
      await box.press("Alt+ArrowDown");
      await at("Prompt 128");
      await shot("jump");
      await box.press("Alt+ArrowDown");
      assert.ok((await top()).end);
      for (let i = 128; i >= 0; i -= 2) {
        await box.press("Alt+ArrowUp");
        await at(`Prompt ${i}`);
      }
      await box.press("Alt+ArrowUp");
      assert.equal((await top()).top, 0);
      await box.fill("typed");
      const before = await top();
      await box.press("Alt+ArrowDown");
      assert.deepEqual(await top(), before);
      await page.keyboard.press("Meta+k");
      await page.getByRole("combobox", { name: "Command palette" }).fill("your next message");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('[data-chat-message="user"]').closest(".overflow-y-auto").scrollTop > 0);
      assert.deepEqual([(await top()).hit, await box.inputValue()], ["Prompt 2", "typed"]);
      await context.close();
    };
    scenarios.repo = async () => {
      const { context, page, side, row, box, shot } = await start();
      const open = async name => {
        await page.keyboard.press("Meta+k");
        await page.getByRole("combobox", { name: "Command palette" }).fill(name);
        await page.keyboard.press("Enter");
      };
      const calls = () => page.evaluate(() => window.repos ?? []);
      await open("Clone a repo");
      const dialog = page.getByRole("dialog", { name: "Clone a repository" });
      const link = dialog.getByRole("textbox", { name: "Repository link" });
      const name = dialog.getByRole("textbox", { name: "Folder name" });
      const go = dialog.getByRole("button", { name: "Clone", exact: true });
      for (const [typed, folder] of [["example/tools", "tools"], ["git clone git@example.com:team/app.git", "app"], ["https://github.com/example/site/tree/main/src?tab=x", "site"], ["https://example.com/a/b/", "b"]]) {
        await link.fill(typed);
        assert.equal(await name.inputValue(), folder);
      }
      assert.ok(await go.isDisabled());
      await dialog.getByRole("button", { name: "Choose folder" }).click();
      await dialog.getByText("/Users/example/code", { exact: true }).waitFor();
      await name.fill("taken");
      await go.click();
      await dialog.getByRole("alert").getByText("already exists").waitFor();
      await shot("clone-error");
      await link.fill("example/tools");
      await name.fill("tools");
      await go.click();
      await dialog.getByText(/Receiving objects/).waitFor();
      await shot("clone");
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "Stop" }).click();
      await go.waitFor();
      assert.equal(await dialog.getByRole("alert").count(), 0);
      await go.click();
      await dialog.getByText(/Receiving objects/).waitFor();
      await page.evaluate(() => window.cloned());
      await dialog.waitFor({ state: "detached" });
      const last = (await calls()).pop();
      assert.deepEqual([last.url, last.parent, last.name], ["https://github.com/example/tools.git", "/Users/example/code", "tools"]);
      await page.getByRole("heading", { name: "Work in tools" }).waitFor();
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.projects")).pop().folder), "/Users/example/code/tools");
      await box.fill("Look around");
      await box.press("Enter");
      await side.getByText("tools", { exact: true }).first().waitFor();
      await open("Create a repo");
      const create = page.getByRole("dialog", { name: "Create a repository" });
      await create.getByRole("textbox", { name: "Folder name" }).fill("fresh");
      await shot("create-repo");
      await create.getByRole("button", { name: "Create", exact: true }).click();
      await page.getByRole("heading", { name: "Work in fresh" }).waitFor();
      await context.close();
    };
    scenarios.link = async () => {
      const { context, page, side, row, box, shot } = await start(`localStorage.setItem("alter.folder", "/Users/example/projects/demo");
        localStorage.setItem("alter.activeProject", "proj-1");
        for (const c of window.__HARNESS_CHATS__) { c.folder = "/Users/example/projects/demo"; c.projectId = "proj-1"; }
        const stored = JSON.parse(localStorage.getItem("alter.settings")); stored.mode = "plan"; localStorage.setItem("alter.settings", JSON.stringify(stored));`);
      const dialog = page.getByRole("dialog", { name: "Message from a link" });
      const open = link => page.evaluate(link => { window.waitingLink = link; return window.__TAURI_INTERNALS__.invoke("test_link"); }, link);
      const sent = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.stash") ?? "[]").map(s => s.input));
      await row("t1").click();
      await box.fill("Draft of the open chat");
      await open({ text: "Review the <b>last</b> commit\nand list the risks", source: "example.com" });
      await dialog.getByText('It says it is from "example.com", which Alter cannot check.').waitFor();
      await dialog.getByText("It opens as a draft in a new chat with no folder, in Plan mode.").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
      await shot("link-draft");
      await open({ text: "Second link" });
      await page.waitForTimeout(200);
      assert.equal(await dialog.getByText("Second link").count(), 0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await box.inputValue(), "Draft of the open chat");
      const before = await page.evaluate(() => document.querySelectorAll('[data-chat-message]').length);

      await open({ text: "/bridge do things" });
      await dialog.getByRole("button", { name: "Use as draft" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("heading", { name: "What would you like to work on?" }).waitFor();
      assert.equal(await box.inputValue(), "/bridge do things");
      assert.equal(await page.locator('[data-chat][aria-current="page"]').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem("alter.folder")), null);

      await open({ text: "Replaces it" });
      await dialog.getByRole("button", { name: "Use as draft" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await box.inputValue(), "Replaces it");
      assert.deepEqual(await sent(), ["/bridge do things"]);
      await row("t1").click();
      assert.equal(await box.inputValue(), "Draft of the open chat");
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-chat-message]').length), before);

      await open({ text: "", problem: "The text in this link is too long." });
      await dialog.getByRole("alert").waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Use as draft" }).count(), 0);
      await dialog.getByRole("button", { name: "Close" }).click();
      await page.evaluate(() => { sessionStorage.waitingLink = JSON.stringify({ text: "Opened by the link" }); });
      await page.reload();
      await dialog.getByText("Opened by the link").waitFor();
      await context.close();
    };
    scenarios.meet = async () => {
      const { context, page, side, row, rows, box, menu, item } = await start(`
        const day = 86400000;
        const old = (id, title, more) => talk(id, title, { createdAt: now - 40 * day, lastAt: now - 40 * day, messages: [
          { role: "user", content: "Old question", createdAt: now - 40 * day }, { role: "assistant", content: Array(60).fill("Line").join("\\n\\n") }], ...more });
        const tree = { worktree: { source: "/Users/example/projects/demo", branch: "alter/one" }, folder: "/Users/example/data/worktrees/alter/one", lastAt: now, keptAt: now };
        window.__HARNESS_CHATS__ = [window.__HARNESS_CHATS__[0], window.__HARNESS_CHATS__[1], old("done", "Finished"), old("nap", "Napping", { snoozedUntil: now + day }), old("pin", "Was pinned", { pinned: true }),
          old("w1", "Tree one", tree), old("w2", "Tree two", tree)];
        const stored = JSON.parse(localStorage.getItem("alter.settings")); stored.archiveAfter = 7; localStorage.setItem("alter.settings", JSON.stringify(stored));`);
      const step = (name, run) => run().catch(error => { error.message = `${name}: ${error.message}`; throw error; });
      await step("undo keys leave typed text alone after a message that came by itself", async () => {
        await row("t1").click();
        await menu("nap");
        await item("Wake now").click();
        await menu("pin");
        await item("Unpin").click();
        await box.click();
        await box.pressSequentially("typing");
        await side.getByText(/not used for 7 days/).waitFor({ timeout: 20000 });
        await box.press("Meta+z");
        await side.getByText(/not used for 7 days/).waitFor({ timeout: 1000 });
        assert.ok(!(await rows()).includes("done"));
      });
      await step("a chat you woke or unpinned stays", async () => {
        const list = await rows();
        assert.ok(list.includes("nap") && list.includes("pin"), list.join());
      });
      await step("a name typed while a title is made stays", async () => {
        await menu("t2");
        await item("New title").click();
        await menu("t2");
        await item("Rename").click();
        await page.keyboard.press("Meta+a");
        await page.keyboard.type("My own name");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(1500);
        assert.equal(await row("t2").innerText(), "My own name");
      });
      await step("the chat still follows new text after a jump at the end", async () => {
        await row("pin").click();
        await page.waitForTimeout(500);
        await box.click();
        await box.fill("");
        await box.press("Alt+ArrowDown");
        await page.setViewportSize({ width: 1200, height: 600 });
        await page.waitForTimeout(300);
        const gap = await page.evaluate(() => { const el = document.querySelector('[data-chat-message="user"]').closest(".overflow-y-auto"); return el.scrollHeight - el.clientHeight - el.scrollTop; });
        await page.setViewportSize({ width: 1200, height: 800 });
        assert.ok(gap < 5, String(gap));
      });
      await step("a clone does not start next to a worktree", async () => {
        await row("w1").click();
        await page.keyboard.press("Meta+k");
        await page.getByRole("combobox", { name: "Command palette" }).fill("Clone a repo");
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: "Clone a repository" });
        const place = await dialog.locator("span[title]").first().getAttribute("title");
        await dialog.getByRole("button", { name: "Cancel" }).click();
        assert.equal(place, "/Users/example/projects");
      });
      await step("undo does not open a chat that is gone", async () => {
        await row("pin").click();
        await menu("pin");
        await item("Archive").click();
        await side.getByText('Archived "Was pinned".').waitFor();
        await side.getByRole("button", { name: "Archived", exact: true }).click();
        await menu("pin");
        await item("Delete").click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
        await row("pin").waitFor({ state: "detached" });
        const undo = side.getByRole("button", { name: "Undo", exact: true });
        if (await undo.count()) await undo.click();
        await box.fill("Hello");
        await box.press("Enter");
        await page.waitForFunction(() => document.querySelector('[data-chat][aria-current="page"]'), null, { timeout: 3000 });
      });
      await step("messages set aside leave room for settings and drafts", async () => {
        const saved = await page.evaluate(() => {
          localStorage.setItem("alter.stash", JSON.stringify([{ id: "big", at: 1, input: "a".repeat(1900000), attachments: [], quote: null }]));
          return localStorage.getItem("alter.stash").length;
        });
        await box.fill("b".repeat(150000));
        await box.press("Meta+s");
        await side.getByText("There is no room to set this message aside, so it stays here.").waitFor();
        assert.equal((await box.inputValue()).length, 150000);
        assert.equal(await page.evaluate(() => localStorage.getItem("alter.stash").length), saved);
        await box.fill("");
        await page.evaluate(() => localStorage.removeItem("alter.stash"));
      });
      await step("two chats of one worktree ask once", async () => {
        await page.evaluate(() => {
          const real = window.__TAURI_INTERNALS__.invoke;
          window.__TAURI_INTERNALS__.invoke = (cmd, args, options) => {
            if (cmd === "worktree_state") return Promise.resolve({ path: args.path, branch: "alter/one", keeps_branch: false, changes: 0, commits: 0, ignored: [], problem: null });
            if (cmd === "worktree_remove") return (window.removed ??= []).push(args.path) > 1 ? Promise.reject("gone") : Promise.resolve({ branch: null });
            return real(cmd, args, options);
          };
        });
        await row("w1").click({ modifiers: ["Meta"] });
        await row("w2").click({ modifiers: ["Meta"] });
        await side.getByRole("group", { name: "Selected chats" }).getByRole("button", { name: "Delete" }).click();
        const ask = page.getByRole("alertdialog");
        await ask.getByText(/Delete 2 chats/).waitFor();
        await ask.getByRole("button", { name: "Delete" }).click();
        await ask.getByText(/Remove the worktree/).waitFor();
        await ask.getByRole("button", { name: "Remove worktree" }).click();
        await page.waitForTimeout(800);
        assert.equal(await ask.count(), 0);
        assert.equal((await page.evaluate(() => window.removed)).length, 1);
      });
      await context.close();
    };
    const only = process.argv[2];
    for (const [name, run] of Object.entries(scenarios)) {
      if (only && name !== only) continue;
      await run().catch(error => { error.message = `${name}: ${error.message}`; throw error; });
    }
    assert.deepEqual(errors, []);
    console.log("Passed chat list");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
