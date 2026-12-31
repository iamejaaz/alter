const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({ configFile: "scripts/ui-harness/vite.config.mjs", server: { port: 54311, host: "127.0.0.1", hmr: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const errors = [];
    const open = async (scenario, colorScheme = "dark") => {
      const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const chat = window.__HARNESS_CHATS__[1];
          const settings = JSON.parse(window.__HARNESS_LS__["alter.settings"]);
          window.__HARNESS_LS__["alter.settings"] = JSON.stringify({ ...settings, theme: ${JSON.stringify(colorScheme)} });
          chat.folder = "/projects/atlas";
          chat.messages = [
            { role: "user", content: "Add a channel column to the report" }, { role: "assistant", content: "Added it.", localReply: "claude", sessionPoint: { session: "old-session", at: "point-1", folder: chat.folder, profile: false } },
            { role: "user", content: "Now group the totals by channel", undo: "two" }, { role: "assistant", content: "The totals are grouped." },
            { role: "user", content: "Rename the helper", undo: "three" }, { role: "assistant", content: "Renamed." },
          ];
          if (sessionStorage.saved) Object.assign(chat, JSON.parse(sessionStorage.saved));
          window.chatId = chat.id;
          window.calls = [];
          const turn = (id, title, files, more = {}) => ({ id, title, at: new Date(2026, 1, 3, 9, 30).getTime(), late: false, restore: false, count: files.length, files, skipped: 0, ...more });
          window.turns = [
            turn("three", "Rename the helper", [{ path: "src/report/helpers.ts", kind: "changed" }], { late: true }),
            turn("two", "Now group the totals by channel", [
              { path: "src/report/channels.ts", kind: "new" }, { path: "src/report/legacy.ts", kind: "deleted" },
              { path: "src/report/totals.ts", kind: "changed" }, { path: "assets/chart.png", kind: "changed" },
            ], { skipped: 1 }),
          ];
          const line = event => [1, JSON.stringify(event)];
          window.__HARNESS_REPLAY__ = { claude_code: Array.from({ length: 4 }, (_, i) => [
            line({ type: "assistant", uuid: "reply-" + i, session_id: "s", message: { content: [{ type: "text", text: "Done." }] } }),
            line({ type: "result", session_id: "s", result: "Done." }),
          ]) };
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_conversations") for (const [id, data] of args.changed) if (id === window.chatId) sessionStorage.saved = data;
          if (cmd === "claude_code") window.calls.push([cmd, args.prompt, args.sessionId, args.rewind]);
          if (cmd === "worktree_branch") { if (${JSON.stringify(scenario)} === "plain") throw "fatal: not a git repository"; return "main"; }
          if (/^checkpoint_/.test(cmd) && cmd !== "checkpoint_list") window.calls.push([cmd, args]);
          if (cmd === "checkpoint_list") return args.chat === window.chatId ? window.turns : [];
          if (cmd === "checkpoint_start") {
            if (${JSON.stringify(scenario)} === "plain") return { id: null, why: "not-git" };
            if (${JSON.stringify(scenario)} === "slow") return { id: null, why: "slow" };
            if (${JSON.stringify(scenario)} === "broken") throw "The disk is full";
            return { id: "new-turn", why: null };
          }
          if (cmd === "checkpoint_review") return args.file.endsWith(".png") ? null : args.file.endsWith("channels.ts")
            ? ["", "export const channels = [];\\nexport const total = 1;"] : ["const total = sum(rows);\\nreturn total;", "const total = sum(rows, channel);\\nreturn total;"];
          if (cmd === "checkpoint_restore") {
            window.turns = [turn("back", "", [{ path: "src/report/totals.ts", kind: "changed" }], { restore: true }), ...window.turns];
            return args.file ? { files: [args.file], left: [] } : { files: ["src/report/totals.ts"], left: [["src/report/legacy.ts", "it changed again"]] };
          }
          if (cmd === "checkpoint_plan") return { files: ["src/report/channels.ts", "src/report/legacy.ts", "src/report/totals.ts"], left: ["src/report/helpers.ts"], busy: ${scenario === "busy"} };
          if (cmd === "checkpoint_rewind") {
            if (${scenario === "refused"}) throw "Another chat is working in this folder.";
            return { files: ["src/report/channels.ts", "src/report/legacy.ts"], left: [["src/report/totals.ts", "it changed again"]] };
          }`);
        await route.fulfill({ response, body });
      });
      await page.goto("http://127.0.0.1:54311", { timeout: 60000 });
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      return { page, context, box: page.getByLabel("Message Alter", { exact: true }), calls: (name) => page.evaluate(n => window.calls.filter(c => c[0] === n).map(c => c[1]), name), saved: () => page.evaluate(() => JSON.parse(sessionStorage.saved)) };
    };
    const shot = async (page, name) => { if (process.env.ALTER_UNDO_SHOTS) await page.screenshot({ path: path.join(process.env.ALTER_UNDO_SHOTS, name + ".png") }); };
    const editSecond = async page => {
      const message = page.locator('[data-chat-message="user"]').filter({ hasText: "Now group the totals" });
      await message.hover();
      await message.getByRole("button", { name: "Edit message", exact: true }).click();
    };

    for (const scheme of ["dark", "light"]) {
      const { page, context, calls } = await open("git", scheme);
      const work = page.getByRole("complementary", { name: "Work", exact: true });
      await work.getByText("Now group the totals by channel").click();
      await work.getByText("New", { exact: true }).waitFor();
      await work.getByText("Deleted", { exact: true }).waitFor();
      await work.getByText("1 file could not be saved and cannot be undone here.").waitFor();
      await work.getByText("src/report/totals.ts", { exact: true }).click();
      await work.getByText("const total = sum(rows, channel);").waitFor();
      await shot(page, "undo-work-" + scheme);
      await work.getByText("assets/chart.png", { exact: true }).click();
      await work.getByText("This file is binary or too large to show.").waitFor();
      await work.getByRole("button", { name: "Undo this turn", exact: true }).first().click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByText("Put 4 files back to how they were before this turn?").waitFor();
      await shot(page, "undo-confirm-" + scheme);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.deepEqual(await calls("checkpoint_restore"), []);
      await work.getByRole("button", { name: "Undo this turn", exact: true }).first().click();
      await dialog.getByRole("button", { name: "Put files back", exact: true }).click();
      await work.getByText("Put back 1 file. Left as it is: src/report/legacy.ts (it changed again).").waitFor();
      await work.getByText("Files put back", { exact: true }).waitFor();
      await shot(page, "undo-done-" + scheme);
      const asked = await calls("checkpoint_restore");
      assert.equal(asked.length, 1);
      assert.equal(asked[0].id, "two");
      assert.equal(asked[0].file, undefined);
      await page.getByRole("button", { name: /Chat folder and project$/ }).click();
      const toggle = page.getByRole("switch", { name: "Keep undo for file changes" });
      assert.equal(await toggle.getAttribute("aria-checked"), "true");
      await shot(page, "undo-switch-" + scheme);
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-checked"), "false");
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.undoFolders"))), { "/projects/atlas": false });
      await context.close();
    }
    console.log("review and undo a whole turn passed");

    {
      const { page, context, box, calls, saved } = await open("git");
      await editSecond(page);
      const check = page.getByRole("checkbox", { name: "Also put back 3 files changed since then" });
      await check.waitFor();
      assert.deepEqual((await calls("checkpoint_plan"))[0].from, ["two", "three"]);
      assert.equal(await check.isChecked(), false);
      await check.check();
      await page.getByText("1 file stays as it is, because you or another chat changed it too.").waitFor();
      await shot(page, "undo-edit-dark");
      await box.fill("Group the totals by region");
      await box.press("Enter");
      await page.getByText("Put back 2 files. Left as it is: src/report/totals.ts (it changed again).").waitFor();
      await page.waitForFunction(() => window.calls.some(c => c[0] === "checkpoint_finish"));
      const order = await page.evaluate(() => window.calls.map(c => c[0]).filter(c => c !== "checkpoint_plan"));
      assert.deepEqual(order, ["checkpoint_rewind", "checkpoint_start", "claude_code", "checkpoint_finish"]);
      await page.waitForFunction(() => !JSON.parse(sessionStorage.saved).activeRun);
      const chat = await saved();
      assert.deepEqual(chat.messages.map(m => m.content), ["Add a channel column to the report", "Added it.", "Group the totals by region", "Done."]);
      assert.equal(chat.messages[2].undo, "two");
      const [, prompt, session, rewind] = await page.evaluate(() => window.calls.find(c => c[0] === "claude_code"));
      assert.equal(session, "old-session");
      assert.equal(rewind.at, "point-1");
      assert(!prompt.includes("Added it."));
      assert(rewind.prompt.includes("Added it.") && rewind.prompt.includes("Group the totals by region"));
      assert(!rewind.prompt.includes("Rename the helper"));
      assert.deepEqual(chat.messages[3].sessionPoint, { session: "s", at: "reply-0", folder: "/projects/atlas", profile: false });
      assert.equal(chat.claudeSessionId, "s");
      await box.fill("Another step");
      await box.press("Enter");
      await page.waitForFunction(() => window.calls.filter(c => c[0] === "checkpoint_finish").length === 2);
      assert.equal((await calls("checkpoint_start"))[1].title, "Another step");
      assert.equal((await calls("checkpoint_rewind")).length, 1);
      const second = await page.evaluate(() => window.calls.filter(c => c[0] === "claude_code")[1]);
      assert.deepEqual(second.slice(2), ["s", null]);
      await context.close();
      console.log("editing a message with its files passed");
    }

    {
      const { page, context, box, calls, saved } = await open("refused");
      await box.fill("My unsent draft");
      await editSecond(page);
      await page.getByRole("checkbox").check();
      await box.fill("Group the totals by region");
      await box.press("Enter");
      await page.getByText("The files were not put back, so this message was not sent.", { exact: false }).first().waitFor();
      assert.deepEqual(await calls("claude_code"), []);
      await page.waitForFunction(() => { const chat = JSON.parse(sessionStorage.saved ?? "{}"); return chat.messages && !chat.activeRun; });
      const kept = await saved();
      assert.deepEqual(kept.messages.map(m => m.content), ["Add a channel column to the report", "Added it.", "Now group the totals by channel", "The totals are grouped.", "Rename the helper", "Renamed."]);
      assert.equal(kept.replaced, undefined);
      assert.equal(await box.inputValue(), "Group the totals by region");
      assert.equal(await page.getByRole("checkbox").isChecked(), true);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(await box.inputValue(), "My unsent draft");
      await context.close();
      const busy = await open("busy");
      await editSecond(busy.page);
      await busy.page.getByText("Another chat is working in this folder, so files cannot be put back now.").waitFor();
      assert.equal(await busy.page.getByRole("checkbox").count(), 0);
      await busy.context.close();
      console.log("a refused restore does not start the agent passed");
    }

    for (const [scenario, note] of [["plain", ""], ["slow", "Undo is now off for this folder"], ["broken", "Could not get ready to undo this turn. The disk is full. This turn continues without it."]]) {
      const { page, context, box, calls } = await open(scenario);
      for (const text of ["First step", "Second step"]) {
        await box.fill(text);
        await box.press("Enter");
        if (note && text === "First step") await page.getByText(note, { exact: false }).waitFor();
        await page.waitForFunction(text => window.calls.some(c => c[0] === "claude_code" && c[1].includes(text)), text);
        await page.waitForFunction(() => !JSON.parse(sessionStorage.saved).activeRun);
      }
      assert.equal((await calls("checkpoint_start")).length, scenario === "slow" ? 1 : 2);
      assert.deepEqual(await calls("checkpoint_finish"), []);
      if (scenario === "plain") {
        await page.getByRole("button", { name: /Chat folder and project$/ }).click();
        const toggle = page.getByRole("switch", { name: "Keep undo for file changes" });
        await page.getByText("Needs Git", { exact: true }).waitFor();
        assert(await toggle.isDisabled());
        await shot(page, "undo-needs-git-dark");
      }
      await context.close();
    }
    assert.deepEqual(errors, []);
    console.log("folders without undo still get their answer passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
