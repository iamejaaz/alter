const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52968, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();
      const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 860, height: 640 } });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const button = name => page.getByRole("button", { name, exact: true });
      const sidebar = page.getByLabel("Chat sidebar");
      const first = sidebar.getByText("Fix the login redirect", { exact: true });
      const box = page.getByLabel("Message Alter", { exact: true });
      const header = "| Project | Environment | Development | Staging | Production | Deployment status | Last build |";
      const rows = Array.from({ length: 18 }, (_, i) =>
        `| App ${i + 1} | North | 18.1 s | 19.6 s | 20.1 s | All tests passed on the latest release | 12.3 s |`
      );
      const tableText = [header, "|---|---|---|---|---|---|---|", ...rows].join("\n");
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.__HARNESS_CHATS__[0].messages = [];
          window.__HARNESS_CHATS__[0].connectionId = "conn-api";
          window.__HARNESS_CHATS__[0].model = "example-model";
          const CHATS =`)
          .replace("text: LONG, delay: 180", "text: " + JSON.stringify([tableText, "\n\nThe comparison is complete."]))
          .replace("await sleep(at.delay ?? 60);", "if (!window.resumed) await new Promise(resolve => window.resume = resolve);");
        await route.fulfill({ response, body });
      });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { value: { writeText: text => { window.copied = text; } } });
      });
      await page.goto(server.resolvedUrls.local[0], { waitUntil: "domcontentloaded", timeout: 60000 });
      await button("Close work").click();
      await first.click();
      await box.fill("demo stream");
      await box.press("Enter");
      const table = page.locator(".prose-alter table");
      await table.waitFor();
      const scroll = page.locator("div.flex-1.overflow-y-auto.overflow-x-hidden").filter({ has: table }).last();
      await scroll.evaluate(el => el.scrollTop -= 240);
      await button("Scroll to bottom").waitFor();
      await table.focus();
      await table.press("ArrowRight");
      await page.waitForFunction(() => document.querySelector(".prose-alter table").scrollLeft > 0);
      await table.evaluate(el => new Promise(resolve => {
        el.addEventListener("scroll", () => resolve(), { once: true });
        el.scrollLeft = el.scrollWidth;
      }));
      const before = await table.evaluate(el => el.scrollLeft);
      assert.ok(before > 0);
      await page.evaluate(() => { window.resumed = true; window.resume(); });
      await page.getByText("The comparison is complete.").waitFor();
      assert.equal(await table.evaluate(el => el.scrollLeft), before);
      await button("Scroll to bottom").click();
      await button("Scroll to bottom").waitFor({ state: "hidden" });
      await button("Copy table").click();
      await button("Copied").waitFor();
      const expected = [header, ...rows].map(line => line.slice(2, -2).split(" | ").join("\t")).join("\n");
      assert.equal(await page.evaluate(() => window.copied), expected);
      if (process.env.ALTER_READING_SHOTS) await page.screenshot({ path: `${process.env.ALTER_READING_SHOTS}/table-copy-${engine.name()}.png` });
      assert.deepEqual(errors, []);
      console.log(engine.name(), "retained horizontal offset", before, "and copied all rows");
      await browser.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
