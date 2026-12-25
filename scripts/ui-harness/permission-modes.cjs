const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const shots = process.env.ALTER_MODE_SHOTS;

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54011, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        window.requests = [];
        window.saved = JSON.parse(localStorage.getItem("h.saved") || "{}");
        const done = [[10, JSON.stringify({ type: "result", result: "Done.", session_id: "s1" })]];
        window.__HARNESS_REPLAY__ = { claude_code: [done, done, done, done] };
        window.__HARNESS_CHATS__ = window.__HARNESS_CHATS__.map(c => window.saved[c.id] ?? c);
        const CHATS =`)
        .replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "claude_code") window.requests.push(args.permissionMode);
          if (cmd === "save_conversations") {
            for (const [id, data] of args.changed) window.saved[id] = JSON.parse(data);
            localStorage.setItem("h.saved", JSON.stringify(window.saved));
          }`);
      await route.fulfill({ response, body });
    });
    const open = title => page.getByText(title, { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    const menu = page.getByRole("combobox", { name: "How Alter uses tools / permissions" });
    const choose = async (name, theme) => {
      await menu.click();
      if (theme && shots) await page.screenshot({ path: `${shots}/mode-menu-${theme}.png` });
      await page.getByRole("option", { name: new RegExp("^" + name) }).click();
    };
    const ask = async (title, expected) => {
      const count = await page.evaluate(() => window.requests.length);
      await open(title);
      await box.fill("Go on");
      await box.press("Enter");
      await page.waitForFunction(n => window.requests.length > n, count);
      assert.equal((await page.evaluate(() => window.requests)).at(-1), expected);
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden" });
    };

    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await page.waitForFunction(() => window.saved["chat-1"]?.mode === "auto" && window.saved["chat-2"]?.mode === "auto");
    await open("Weekly report draft");
    await choose("Ask first", "dark");
    assert.match(await menu.innerText(), /Ask first/);
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await ask("Weekly report draft", "default");

    await page.keyboard.press("Meta+n");
    assert.match(await menu.innerText(), /Auto/);
    await choose("Chat only");
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await page.waitForFunction(() => window.saved["chat-2"]?.mode === "ask");

    await page.reload();
    await open("Weekly report draft");
    assert.match(await menu.innerText(), /Ask first/);
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await page.keyboard.press("Meta+n");
    assert.match(await menu.innerText(), /Chat only/);

    assert.deepEqual(errors, []);
    console.log("Each chat keeps its own mode, also after a reload.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
