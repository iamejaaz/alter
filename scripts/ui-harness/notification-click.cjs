const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54012, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_SHOT_THEME || "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 900 }, colorScheme: theme });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.notes = [];
        window.away = false;
        Object.defineProperty(document, "hasFocus", { value: () => !window.away });
        window.click = (chat) => { window.clicked = chat; for (const run of window.clicks) run({ event: "alter://notice-clicked", id: 1, payload: null }); };
        window.clicks = [];
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        const claude = settings.connections.find(c => c.baseUrl.startsWith("claude-code"));
        localStorage.setItem("alter.settings", JSON.stringify({ ...settings, activeConnectionId: claude.id, defaultConnectionId: claude.id, baseUrl: claude.baseUrl, model: claude.model }));
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "plugin:event|listen" && args.event === "alter://notice-clicked") window.clicks.push(callbacks.get(args.handler));
          if (cmd === "notify") window.notes.push(args);
          if (cmd === "notice_chat") { const chat = window.clicked ?? null; window.clicked = null; return chat; }
          if (cmd === "claude_code") {
            const send = callbacks.get(args.onChunk.id);
            await new Promise(r => setTimeout(r, 200));
            send({ index: 0, message: JSON.stringify({ type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test" } } }) });
            return new Promise(() => {});
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const button = name => page.getByRole("button", { name, exact: true });
    const title = page.locator("header").first();
    await button("Settings").first().click();
    const sound = page.getByRole("switch", { name: "Notification sound", exact: true });
    assert.equal(await sound.getAttribute("aria-checked"), "false");
    await sound.scrollIntoViewIfNeeded();
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/notification-sound-${theme}.png` });
    await sound.click();
    await button("Back to workspace").click();

    await page.getByRole("button", { name: /^New chat/ }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Run the tests");
    await page.evaluate(() => { window.away = true; });
    await box.press("Enter");
    await page.waitForFunction(() => window.notes.length === 1);
    const [note] = await page.evaluate(() => window.notes);
    assert.equal(note.body, "Needs your permission to continue.");
    assert.equal(note.sound, true);
    assert.ok(note.chat);
    await page.evaluate(() => { window.away = false; });

    await page.getByRole("button", { name: /Weekly report draft/ }).first().click();
    assert.equal(await page.getByText("npm test").count(), 0);
    await button("Settings").first().click();
    await sound.waitFor();
    await page.evaluate(() => window.click("gone"));
    await page.waitForTimeout(200);
    assert.equal(await sound.count(), 1);
    await page.evaluate(chat => window.click(chat), note.chat);
    await page.getByText("npm test").first().waitFor();
    assert.equal(await sound.count(), 0);
    assert.deepEqual(errors, []);
    console.log("Notification click and sound passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
