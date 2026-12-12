const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52939, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const first = sidebar.getByText("Fix the login redirect", { exact: true });
    const second = sidebar.getByText("Weekly report draft", { exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const remove = button("Remove sample.png");
    const attach = () => page.locator("input[type=file]").first().setInputFiles({
      name: "sample.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
    });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].messages = [
          { role: "user", content: "Check the redirect" },
          { role: "assistant", content: "The redirect should preserve the settings page." },
        ];
        window.__HARNESS_CHATS__[1].connectionId = "conn-api";
        window.__HARNESS_CHATS__[1].model = "example-model";
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_attachment" && window.blockAttachment) await new Promise(r => window.resume = r);
          if (cmd === "stream_chat") (window.requests ??= []).push(JSON.parse(args.body).messages.at(-1));
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await first.click();
    await box.fill("Review the redirect tomorrow");
    await button("Attach or schedule").click();
    await button("Send later").click();
    await page.getByText("Tomorrow morning", { exact: true }).click();
    const scheduledEdit = button("Edit");
    await scheduledEdit.waitFor();
    assert.equal(await scheduledEdit.isEnabled(), true);
    const draft = "Draft question about the refund";
    await box.fill(draft);
    assert.equal(await scheduledEdit.isEnabled(), false);
    await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    assert.equal(await box.inputValue(), draft);
    await attach();
    await remove.waitFor();
    await button("Edit message").first().click();
    await button("Attach or schedule").click();
    assert.equal(await button("Send later").isEnabled(), false);
    await box.click();
    await second.click();
    assert.equal(await button("Cancel").count(), 0);
    await first.click();
    assert.equal(await box.inputValue(), "Check the redirect");
    await button("Cancel").click();
    assert.equal(await box.inputValue(), draft);
    await remove.waitFor();
    await page.locator("[data-role=assistant] p").first().evaluate(el => {
      window.getSelection().selectAllChildren(el);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await button("Start a side chat").click();
    const quote = page.getByTitle("Drop the quote");
    await quote.waitFor();
    await first.click();
    await remove.click();
    assert.equal(await quote.count(), 0);
    await page.evaluate(() => window.blockAttachment = true);
    await attach();
    await page.waitForFunction(() => !!window.resume);
    assert.equal(await button("Send message").isEnabled(), false);
    await second.click();
    await box.fill("An unrelated follow-up");
    assert.equal(await button("Send message").isEnabled(), true);
    await page.evaluate(() => { window.blockAttachment = false; window.resume(); });
    await first.click();
    await remove.waitFor();
    await box.fill("demo stream");
    await box.press("Enter");
    await page.getByTitle("Stop and clear queue (Esc)").waitFor();
    await page.getByRole("status").filter({ hasText: "Writing response" }).waitFor();
    await box.fill("Queued question");
    await attach();
    await remove.waitFor();
    await button("Queue").click();
    await button("Remove queued message").waitFor();
    await second.click();
    await page.waitForFunction(() => window.requests?.length >= 2, null, { timeout: 25000 });
    assert.equal(await box.inputValue(), "An unrelated follow-up");
    const sent = await page.evaluate(() => window.requests.map(r => r.content));
    assert.deepEqual(sent.map(parts => parts[0].text), ["demo stream", "Queued question"]);
    for (const parts of sent) assert.match(parts[1].image_url.url, /^data:image\/png;base64,/);
    assert.deepEqual(errors, []);
    console.log("Edit, IME, quote, attachment, progress and background queue checks passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
