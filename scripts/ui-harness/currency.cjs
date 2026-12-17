const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52978, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();
      const page = await browser.newPage();
      const prices = "Basic costs $5 and Plus costs $12.50. The range is $10–$20.";
      const content = [prices, "Save $3 with $x^2$ or $2 + 2 = 4$. Pay $20.", "$$y=4$$", "`$code$`"].join("\n\n");
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", () => `
          window.__HARNESS_CHATS__[0].messages = [{role: "assistant", content: ${JSON.stringify(content)}}];
          const CHATS =`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      const reply = page.locator(".prose-alter").first();
      await reply.locator(".katex-display").waitFor();
      assert.equal(await reply.locator("p").first().textContent(), prices);
      assert.deepEqual(await reply.locator(".katex annotation").allTextContents(), ["x^2", "2 + 2 = 4", "y=4"]);
      assert.equal(await reply.locator("code").textContent(), "$code$");
      console.log(engine.name(), "kept prices and code literal and rendered inline and display math");
      await browser.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
