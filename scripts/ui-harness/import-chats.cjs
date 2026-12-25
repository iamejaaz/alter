const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54015, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_SHOT_THEME || "dark";
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, colorScheme: theme });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        localStorage.setItem("alter.folderBackfill", "1");
        window.requests = [];
        const stored = JSON.parse(localStorage.getItem("alter.settings"));
        stored.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
        localStorage.setItem("alter.settings", JSON.stringify(stored));
        window.saved = {};
        const id = n => "00000000-0000-4000-8000-00000000000" + n;
        const session = (agent, n, title, folder, folderExists) => ({ agent, id: id(n), title, folder, folderExists, at: Date.now() - n * 86400000 });
        const sessions = [
          session("claude", 1, "Fix the order rate rounding", "/Users/example/projects/shop", true),
          session("codex", 2, "Check the export", "/Users/example/projects/reports", true),
          session("claude", 3, "Clean up the invoice print", "/Users/example/projects/old", false),
          session("claude", 4, "Broken conversation", "/Users/example/projects/shop", true),
          session("claude", 5, "Weekly report draft", "/Users/example/projects/notes", true),
        ];
        window.__HARNESS_CHATS__[1].claudeSessionId = id(5);
        const said = (role, content) => ({ role, content, createdAt: Date.now() - 86400000 });
        const texts = { [id(2)]: [said("user", "Is the export right?"), said("assistant", "The export is right.")],  [id(1)]: [said("user", "The rate rounds wrong."), said("assistant", "Fixed in the shop app.")], [id(3)]: [said("user", "Tidy the print."), said("assistant", "The print is tidy.")] };
        window.__HARNESS_REPLAY__ = { claude_code: [
          [[10, JSON.stringify({ type: "result", subtype: "error_during_execution", session_id: "other", is_error: true, errors: ["No conversation found with session ID: " + id(1)] })]],
          [[10, JSON.stringify({ type: "system", subtype: "init", session_id: "copy-1" })], [20, JSON.stringify({ type: "result", result: "Continued.", session_id: "copy-1" })]],
          [[10, JSON.stringify({ type: "system", subtype: "init", session_id: "copy-2" })], [20, JSON.stringify({ type: "result", result: "Again.", session_id: "copy-2" })]],
        ] };
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "import_sessions") return { sessions, compressed: true };
          if (cmd === "codex_chat") {
            window.requests.push({ codex: args.sessionId, prompt: args.prompt });
            const send = callbacks.get(args.onChunk.id);
            [{ type: "alter_thread", thread_id: "copy-3" }, { method: "turn/completed", params: { threadId: "copy-3", turn: { id: "turn", status: "completed" } } }]
              .forEach((event, index) => send({ index, message: JSON.stringify(event) }));
            return true;
          }
          if (cmd === "import_session") {
            await window.importing;
            if (!texts[args.id]) throw "This conversation has no messages to import.";
            return texts[args.id];
          }
          if (cmd === "save_conversations") for (const [chat, data] of args.changed) window.saved[chat] = JSON.parse(data);
          if (cmd === "claude_code") window.requests.push({ sessionId: args.sessionId, prompt: args.prompt, cwd: args.cwd, mode: args.permissionMode });
        `);
      await route.fulfill({ response, body });
    });
    const shot = async name => { if (process.env.ALTER_SHOT_DIR) await page.screenshot({ path: `${process.env.ALTER_SHOT_DIR}/${name}-${theme}.png` }); };
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Weekly report draft", { exact: true }).first().waitFor();
    assert.ok(!await page.evaluate(() => window.__HARNESS_LOG__.includes("import_sessions")));
    const dialog = page.getByRole("dialog", { name: "Import chats" });
    const open = async () => {
      await page.keyboard.press("Meta+k");
      await page.keyboard.type("Import Claude");
      await page.getByText("Import Claude Code or Codex chats…").click();
      await dialog.getByText("Fix the order rate rounding").waitFor();
    };
    await open();
    assert.ok(await dialog.getByRole("checkbox", { name: /Weekly report draft/ }).isDisabled());
    await dialog.getByText("Older Codex conversations that Codex has compressed are not listed.").waitFor();
    await dialog.getByLabel("Search conversations").fill("reports codex");
    assert.equal(await dialog.getByRole("checkbox").count(), 1);
    await dialog.getByLabel("Search conversations").fill("");
    for (const name of [/order rate/, /invoice print/, /Broken/]) await dialog.getByRole("checkbox", { name }).check();
    await shot("import-chats");
    await dialog.getByRole("button", { name: "Import 3 chats" }).click();
    await dialog.getByRole("alert").getByText("1 chat was not imported. This conversation has no messages to import.").waitFor();
    assert.ok(await dialog.getByRole("checkbox", { name: /order rate/ }).isDisabled());
    await dialog.getByRole("button", { name: "Close import" }).click();
    await page.getByText("Fixed in the shop app.").waitFor();
    await shot("import-chats-done");
    const saved = title => page.waitForFunction(t => Object.values(window.saved).find(c => c.title === t), title).then(v => v.jsonValue());
    const chat = await saved("Fix the order rate rounding");
    assert.equal(chat.claudeSessionId, "fork:00000000-0000-4000-8000-000000000001");
    assert.equal(chat.folder, "/Users/example/projects/shop");
    const gone = await saved("Clean up the invoice print");
    assert.equal(gone.claudeSessionId, undefined);
    assert.equal(gone.folder, undefined);

    const box = page.getByLabel("Message Alter", { exact: true });
    const send = async text => { await box.fill(text); await box.press("Enter"); };
    await send("Go on.");
    await page.getByText(/could not find this saved session/).first().waitFor();
    await send("Try again.");
    await page.getByText("Continued.", { exact: true }).first().waitFor();
    await page.getByText("Clean up the invoice print", { exact: true }).first().click();
    await page.getByText("The print is tidy.").waitFor();
    await send("Continue the print.");
    await page.getByText("Again.", { exact: true }).first().waitFor();
    const calls = await page.evaluate(() => window.requests);
    assert.equal(calls[0].sessionId, "fork:00000000-0000-4000-8000-000000000001");
    assert.equal(calls[0].cwd, "/Users/example/projects/shop");
    assert.ok(!calls[0].prompt.includes("Fixed in the shop app."));
    assert.ok(!calls[1].sessionId && calls[1].prompt.includes("Fixed in the shop app."));
    assert.ok(!calls[2].sessionId && calls[2].prompt.includes("The print is tidy."));
    await page.waitForFunction(() => Object.values(window.saved).some(c => c.claudeSessionId === "copy-1"));
    await open();
    assert.ok(await dialog.getByRole("checkbox", { name: /order rate/ }).isDisabled());

    await page.evaluate(() => { window.importing = new Promise(done => window.importNow = done); });
    await dialog.getByRole("checkbox", { name: /export/ }).check();
    await dialog.getByRole("button", { name: "Import chat", exact: true }).click();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.evaluate(() => { window.importNow(); window.importing = undefined; });
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => Object.values(window.saved).filter(c => c.title === "Check the export").length), 0);
    await open();
    await dialog.getByRole("checkbox", { name: /export/ }).check();
    await dialog.getByRole("button", { name: "Import chat", exact: true }).click();
    await page.getByText("The export is right.").waitFor();
    assert.equal((await saved("Check the export")).codexThreadId, "fork:00000000-0000-4000-8000-000000000002");
    await send("/compact");
    await page.waitForFunction(() => window.requests.at(-1).codex);
    assert.deepEqual(await page.evaluate(() => window.requests.at(-1)), { codex: "fork:00000000-0000-4000-8000-000000000002", prompt: "/compact" });
    await page.waitForFunction(() => Object.values(window.saved).some(c => c.codexThreadId === "copy-3"));
    assert.deepEqual(errors, []);
    console.log("ok");
  } finally {
    await browser?.close();
    await server.close();
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
