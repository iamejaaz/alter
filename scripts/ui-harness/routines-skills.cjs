const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53083, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1060, height: 760 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.sent = [];
        window.scheduled = [];
        window.bodies = [];
        window.turns = [];
        const original = window.setInterval.bind(window);
        window.setInterval = (fn, ms, ...args) => original(fn, ms === 5000 ? 150 : ms, ...args);
        localStorage.setItem("alter.skills", JSON.stringify([
          { id: "legacy", name: "Usage", description: "", instructions: "Legacy instructions" },
          { id: "saved", name: "Daily notes", description: "", instructions: "Keep me" },
        ]));
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        localStorage.setItem("alter.routines", JSON.stringify([
          { id: "one", name: "Digest", prompt: "Check bugs", everyMinutes: 60, connectionId: "conn-api", enabled: true },
          { id: "two", name: "Digest", prompt: "Check sales", everyMinutes: 60, connectionId: "conn-api", enabled: true },
          { id: "codex", name: "Review", prompt: "Check my pull requests", everyMinutes: 60, connectionId: "cx", enabled: true },
          { id: "claude", name: "Tidy", prompt: "Tidy the notes", everyMinutes: 60, connectionId: "conn-cc", mode: "auto", enabled: true },
          { id: "paused", name: "Paused", prompt: "Never", everyMinutes: 60, connectionId: "conn-api", enabled: false },
        ]));
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "stream_chat") window.bodies.push(JSON.parse(args.body));
          if (cmd === "claude_code" || cmd === "codex_chat") window.turns.push({ cmd, prompt: args.prompt, mode: args.permissionMode });
          if (cmd === "stream_chat") sent.push(JSON.parse(args.body).messages.at(-1).content);
          if (cmd === "take_due_routines") return JSON.stringify(scheduled.splice(0));
          if (cmd === "plugin:path|resolve_directory") return "/sample";
          if (cmd === "plugin:path|join") return args.paths.join("/");
          if (cmd === "plugin:dialog|open") return "/sample/file/SKILL.md";
          if (cmd === "list_dir") return ["first/", "second/"];
          if (cmd === "read_file") {
            const folder = args.path.split("/").at(-2);
            return "---\\nname: " + (folder === "file" ? "plan" : "chat") + "\\n---\\n" + folder + " instructions";
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const rail = page.getByRole("navigation", { name: "Workspace" });
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = label => button(label, rail).click();
    const exact = text => page.getByText(text, { exact: true });
    const run = async (command, expected) => {
      const count = await page.evaluate(() => window.sent.length);
      await box.fill(command);
      await page.getByRole("option").getByText(command, { exact: true }).click();
      await box.press("Enter");
      await page.waitForFunction(n => window.sent.length === n + 1, count);
      assert.ok((await page.evaluate(() => window.sent.at(-1))).includes(expected));
      await button("Send message").waitFor();
    };
    await open("Routines");
    await exact("Check bugs").waitFor();
    await exact("Check sales").waitFor();
    await button("New routine").click();
    await page.getByPlaceholder("Morning plan").fill("DIGEST");
    await page.getByText("Another routine has this name", { exact: false }).waitFor();
    await button("Back to routines").click();
    await button("Discard").click();
    await button("Run now").nth(1).click();
    await page.waitForFunction(() => window.sent.length === 1);
    assert.equal(await page.evaluate(() => window.sent[0]), "Check sales");
    await button("Send message").waitFor();
    await open("Routines");
    const row = name => page.getByRole("button").filter({hasText: name});
    await row("Check sales").filter({hasText:"last run"}).first().waitFor();
    await row("Check bugs").filter({hasText:"not run yet"}).first().waitFor();
    await page.evaluate(() => window.scheduled.push("one", "codex", "claude", "paused"));
    await row("Check bugs").filter({hasText:"last run"}).first().waitFor();
    await page.waitForFunction(() => window.sent.length === 2 && window.turns.length === 2);
    assert.equal(await page.evaluate(() => window.sent[1]), "Check bugs");
    assert.ok(await page.evaluate(() => window.bodies[1].tools.some(t => t.function.name === "run_command")));
    assert.deepEqual(await page.evaluate(() => window.turns.sort((a, b) => a.cmd.localeCompare(b.cmd))), [
      { cmd: "claude_code", prompt: "Tidy the notes", mode: "bypassPermissions" },
      { cmd: "codex_chat", prompt: "Check my pull requests", mode: "ask" },
    ]);
    await button("New routine").waitFor();
    console.log("Duplicate routines, manual and scheduled runs with tools passed");
    await open("Settings");
    await button("Skills").click();
    await button("New skill").click();
    await page.locator("#skill-name").fill("daily-notes");
    await page.locator("#skill-instructions").fill("Do something");
    assert.ok(await button("Add skill").isDisabled());
    await page.locator("#skill-name").fill("Bridge");
    await page.getByText("Run this skill with /bridge-skill.", {exact:false}).waitFor();
    await button("Add skill").click();
    await button("From Claude Code").click();
    await button("Import 2").click();
    await button("From a file").click();
    await exact("/plan-skill").waitFor();
    await open("Back to workspace");
    await box.fill("/usage");
    await page.getByRole("option").getByText("/usage", { exact: true }).click();
    await page.getByRole("dialog", { name: "Usage" }).waitFor();
    await page.keyboard.press("Escape");
    await run("/usage-skill", "Legacy instructions");
    await run("/bridge-skill", "Do something");
    await run("/chat-skill", "first instructions");
    await run("/chat-second", "second instructions");
    await run("/plan-skill", "file instructions");
    await box.fill("asas /d");
    await exact("/daily-notes").waitFor();
    await box.press("Tab");
    assert.equal(await box.inputValue(), "/daily-notes asas ");
    const count = await page.evaluate(() => window.sent.length);
    await box.press("Enter");
    await page.waitForFunction(n => window.sent.length === n + 1, count);
    assert.match(await page.evaluate(() => window.sent.at(-1)), /Keep me[\s\S]*Request: asas/);
    await button("Send message").waitFor();
    await box.fill("first line\n/d");
    await exact("/daily-notes").click();
    assert.equal(await box.inputValue(), "/daily-notes first line\n");
    await box.fill("draft /d more");
    for (let i = 0; i < 5; i++) await box.press("ArrowLeft");
    assert.equal(await box.evaluate(el => el.selectionStart), 8);
    await exact("/daily-notes").waitFor();
    await box.press("Escape");
    assert.equal(await box.inputValue(), "draft /d more");
    assert.equal(await box.evaluate(el => el.selectionStart), 8);
    assert.equal(await exact("/daily-notes").count(), 0);
    await box.fill("/usage");
    await page.getByRole("option", {name: /^\/usage /}).waitFor();
    await box.press("Shift+Enter");
    assert.equal(await box.inputValue(), "/usage\n");
    await box.fill("@team");
    await box.press("Escape");
    assert.equal(await box.inputValue(), "@team");
    for (const text of ["see https://example.com/d", "see /tmp/d", "draft /clear"]) {
      await box.fill(text);
      assert.equal(await exact("/daily-notes").count(), 0);
      assert.equal(await exact("/clear").count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log("Built-in commands, imported names, duplicate slugs and existing skills passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
