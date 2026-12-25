const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53601, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].folder = "/projects/first test";
        window.__HARNESS_CHATS__[1].folder = "/projects/second";
        window.projectLog = [];
        window.typed = "";
        const CHATS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "project_diff") {
          if (window.projectLog.at(-1) !== args.cwd) window.projectLog.push(args.cwd);
          if (window.committed) return { files: [], file: null, patch: "" };
          return { files: ["app.js"], file: "app.js", patch: "@@ -10,2 +20,2 @@\\n-a\\n+b\\n tail\\n" };
        }
        if (cmd === "terminal_start") {
          window.projectLog.push(args.cwd);
          return "first-shell";
        }
        if (cmd === "stream_chat") (window.sent ??= []).push(JSON.stringify(args.body));
        if (cmd === "open_in") {
          window.openedIn = args;
          if (args.editor === "zed") throw "Zed did not open.";
          return null;
        }
        if (cmd === "terminal_busy") return !!window.programRuns;
        if (cmd === "terminal_close") window.projectLog.push(args.id);
        if (cmd === "terminal_io") {
          window.typed += args.input || "";
          return args.input ? Array.from(new TextEncoder().encode(args.input)) : [];
        }`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const sidebar = page.getByLabel("Chat sidebar");
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    await box.fill("Existing draft");
    await button("Work").click();
    await button("Project changes, files and terminal").click();
    const row = kind => page.locator(`[data-changes="app.js"] .code-line.${kind}`);
    await row("del").click({ position: { x: 100, y: 8 } });
    await page.getByLabel("Comment on app.js:10 (removed)").press("Enter");
    await row("add").click({ position: { x: 100, y: 8 } });
    await page.getByLabel("Comment on app.js:20").fill("Why b?");
    await button("Add to message").click();
    assert.equal(await box.inputValue(), "Existing draft");
    const chip = page.locator(".chat-composer [title]").filter({ hasText: "Why b?" });
    await chip.waitFor();
    await button("Remove app.js:10 (removed)").click();
    assert.equal(await page.getByRole("button", { name: /^Remove app/ }).count(), 1);
    assert.deepEqual(await page.evaluate(() => window.projectLog), ["/projects/first test"]);
    const menu = (label, choice) => page.getByRole("combobox", { name: label, exact: true }).click()
      .then(() => page.getByRole("option", { name: choice, exact: true }).click());
    await menu("Open this file in", "VS Code");
    assert.deepEqual(await page.evaluate(() => JSON.parse(JSON.stringify(window.openedIn))), { cwd: "/projects/first test", file: "app.js", line: 20, editor: "vscode" });
    await menu("Open folder in", "Zed");
    await page.getByRole("alert").getByText("Zed did not open.").waitFor();
    await button("Fix the login redirect, Chat folder and project").click();
    await page.getByRole("group", { name: "Chat folder and project" }).getByText("Open folder in…").click();
    await page.getByRole("option").last().click();
    assert.deepEqual(await page.evaluate(() => JSON.parse(JSON.stringify(window.openedIn))), { cwd: "/projects/first test" });
    await page.getByRole("group", { name: "Chat folder and project" }).waitFor({ state: "detached" });
    await button("Terminal").click();
    await page.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
    await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
      key: "x", keyCode: 88, bubbles: true,
    })));
    await page.keyboard.type("pwd");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.typed === "pwd\r");
    await button("Changes").click();
    await page.locator('[data-changes="app.js"] .code-line.add').waitFor();
    await button("Terminal").click();
    await sidebar.getByText("Weekly report draft", { exact: true }).click();
    await button("Work").click();
    await button("Project changes, files and terminal").click();
    await page.locator('[data-changes="app.js"] .code-line.add').waitFor();
    assert.deepEqual(await page.evaluate(() => window.projectLog), ["/projects/first test", "/projects/first test", "/projects/second"]);
    assert.equal(await box.inputValue(), "");
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    assert.equal(await button("Terminal").getAttribute("aria-pressed"), "true");
    await page.locator(".xterm-rows").getByText("pwd").waitFor();
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("ls");
    await page.waitForFunction(() => window.typed === "pwd\rls");
    await page.evaluate(() => { window.programRuns = true; });
    await button("Close project pane").click();
    await button("Cancel").click();
    assert.ok(!await page.evaluate(() => window.projectLog.includes("first-shell")));
    await button("Close project pane").click();
    await button("Stop and close").click();
    await page.waitForFunction(() => window.projectLog.includes("first-shell"));
    await button("Project changes, files and terminal").waitFor();
    await button("Project changes, files and terminal").click();
    await box.press("Enter");
    await page.waitForFunction(() => window.sent?.length === 1);
    assert.match(await page.evaluate(() => { let body = window.sent.shift(); while (typeof body === "string") body = JSON.parse(body); return body.messages.filter(m => m.role === "user").at(-1).content; }), /^Existing draft\n\n--- Comment on app\.js:20 ---\n\+b\n\nComment: Why b\?$/);
    await page.locator('[data-chat-message="user"]').getByText("Why b?").waitFor();
    await button("Stop generating").waitFor({ state: "detached" });
    await box.fill("Half a thought");
    await page.getByRole("combobox", { name: "Commit and share" }).click();
    assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Commit", "Commit and push", "Commit and open a pull request"]);
    await page.getByRole("option", { name: "Commit and open a pull request" }).click();
    await page.locator('[data-chat-message="user"]').getByText("Commit and open a pull request", { exact: true }).waitFor();
    await page.waitForFunction(() => window.sent?.length === 1);
    const prompt = await page.evaluate(() => window.sent[0]);
    assert.match(prompt, /create a new branch/);
    assert.match(prompt, /gh pr create/);
    assert.match(prompt, /Never force push/);
    assert.equal(await box.inputValue(), "Half a thought");
    await button("Stop generating").waitFor({ state: "detached" });
    await page.evaluate(() => { window.committed = true; });
    await button("Refresh changes").click();
    await page.getByText("No local changes").waitFor();
    await page.getByRole("combobox", { name: "Commit and share" }).click();
    assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Push", "Open a pull request"]);
    await page.keyboard.press("Escape");
    await box.fill("/chat");
    await box.press("Enter");
    await page.getByText("Chat only", { exact: true }).first().waitFor();
    await page.getByRole("combobox", { name: "Commit and share" }).click();
    await page.getByRole("option", { name: "Push" }).click();
    await page.getByText("This chat cannot change files or run Git in its current mode.").waitFor();
    assert.equal(await page.evaluate(() => window.sent.length), 1);
    assert.deepEqual(errors, []);
    console.log("Passed Git feedback, commit and share requests, opening in an editor, terminal input, tab switching, one kept terminal per chat and project isolation");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
