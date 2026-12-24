const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53282, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    for (const reattach of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
      page.setDefaultTimeout(6000);
      const original = "Mobile redirects to home.";
      const evidence = "TW_B_END: one warning in the login redirect.";
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.__HARNESS_CHATS__[0].messages = [
            { role: "user", content: "Check the redirect." },
            { role: "assistant", content: ${JSON.stringify(original)} },
          ];
          window.__HARNESS_FOLLOW_UP__ = { runs: [] };
          window.__HARNESS_REPLAY__ = { claude_code: [[[10, JSON.stringify({type:"result",result:"Ready"})]]] };
          const CHATS =`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      const sidebar = page.getByLabel("Chat sidebar");
      const chat = sidebar.getByText("Fix the login redirect", { exact: true });
      const side = sidebar.getByText(original, { exact: true });
      const button = name => page.getByRole("button", { name, exact: true });
      const box = page.getByLabel("Message Alter", { exact: true });
      await chat.click();
      const startSide = async () => {
        await page.locator("[data-role=assistant] p").first().evaluate(el => {
          window.getSelection().selectAllChildren(el);
          el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
        await button("Start a side chat").click();
        await page.getByTitle("Drop the quote").waitFor();
      };
      if (!reattach) {
        await box.fill("Original draft");
        await startSide();
        await chat.click();
        await side.click();
        await page.getByTitle("Drop the quote").click();
        await chat.click();
        await side.waitFor({ state: "detached" });
        assert.equal(await box.inputValue(), "Original draft");
        await startSide();
        await page.getByTitle("Drop the quote").click();
        await box.fill("Side draft");
        await chat.click();
        await side.click();
        assert.equal(await box.inputValue(), "Side draft");
        await box.press("Enter");
        await page.locator('[data-chat-message="user"]').getByText("Side draft").waitFor();
        await chat.click();
      }
      const file = { name: "log.txt", mimeType: "text/plain", buffer: Buffer.from(evidence) };
      await page.locator("input[type=file]").first().setInputFiles(file);
      await button("Remove log.txt").waitFor();
      await box.fill("Read the log.");
      await box.press("Enter");
      await page.locator('[data-chat-message="user"]').getByText("Read the log.").waitFor();
      await button("Send message").waitFor();
      await button(/Model and reasoning$/).click();
      await page.getByTitle("Connection", { exact: true }).click();
      await page.getByText("Claude Code", { exact: true }).first().click();
      await button("Switch connection").click();
      await page.keyboard.press("Escape");
      await button("Attach again").waitFor();
      if (reattach) {
        const chooser = page.waitForEvent("filechooser");
        await button("Attach again").click();
        await (await chooser).setFiles(file);
        await button("Remove log.txt").waitFor();
      } else {
        await button("Dismiss file reminder").click();
      }
      await button("Attach again").waitFor({ state: "hidden" });
      await box.fill("Which test had a warning?");
      await box.press("Enter");
      await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length);
      const prompt = await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.at(-1).prompt);
      assert.ok(prompt.includes("Which test had a warning?"));
      assert.equal(prompt.includes(evidence), reattach);
      await page.close();
    }
    console.log("Passed empty side chat cleanup, draft retention and explicit file transfer.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
