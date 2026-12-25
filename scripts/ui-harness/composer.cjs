const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const shots = process.env.ALTER_COMPOSER_SHOTS;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54210, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.requests = [];
        window.__HARNESS_CHATS__[0].messages = [
          { role: "user", content: "Check the redirect" },
          { role: "assistant", content: "It is broken." },
          { role: "user", content: "Fix it\\nand add a test" },
          { role: "assistant", content: "Done." },
          { role: "user", content: "Internal note", hidden: true },
          { role: "user", content: "/daily-notes today" },
          { role: "assistant", content: "Written." },
        ];
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "stream_chat") requests.push(JSON.parse(args.body).messages.at(-1).content);
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = title => sidebar.getByText(title, { exact: true }).click();
    const idle = () => button("Send message").waitFor();
    const lastRequest = () => page.evaluate(() => window.requests.at(-1));
    const shot = async name => {
      if (!shots) return;
      for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
      }
      await page.emulateMedia({ colorScheme: "dark" });
    };

    await open("Fix the login redirect");
    const press = async (key, value) => {
      await box.press(key);
      assert.equal(await box.inputValue(), value);
    };
    await box.click();
    await press("ArrowDown", "");
    await press("ArrowUp", "/daily-notes today");
    assert.equal(await page.getByRole("option").count(), 0);
    await press("ArrowUp", "Fix it\nand add a test");
    await press("ArrowUp", "Check the redirect");
    await press("ArrowUp", "Check the redirect");
    await box.pressSequentially("s now");
    assert.equal(await box.inputValue(), "Check the redirects now");
    await press("ArrowUp", "Check the redirects now");
    await box.fill("");
    await press("ArrowUp", "/daily-notes today");
    await press("ArrowUp", "Fix it\nand add a test");
    await press("ArrowDown", "/daily-notes today");
    await press("ArrowDown", "");
    await press("ArrowUp", "/daily-notes today");
    await press("ArrowUp", "Fix it\nand add a test");
    await box.press("Enter");
    await idle();
    assert.equal(await lastRequest(), "Fix it\nand add a test");
    await page.keyboard.press("Meta+n");
    await box.click();
    await press("ArrowUp", "");

    assert.deepEqual(errors, []);
    console.log("Passed recalling prompts.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
