const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54032, host: "127.0.0.1", hmr: false }, logLevel: "error",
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
        const state = window.__HARNESS_FOLLOW_UP__ = { runs: [], followUps: [], followUp(args) { this.followUps.push(args.text); return true; } };
        const gate = new Promise(resolve => { state.finish = resolve; });
        const line = (event, delay = 5) => [delay, JSON.stringify(event)];
        window.__HARNESS_REPLAY__ = { claude_code: [
          [line({ type: "assistant", message: { content: [{ type: "text", text: "Working on it." }] } }), line({ type: "result", result: "Task done." }, gate)],
          [line({ type: "result", result: "Next done." })],
          [line({ type: "result", result: "Last done." })],
        ] };
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    const box = page.getByLabel("Message Alter", { exact: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const sent = () => page.evaluate(() => window.__HARNESS_FOLLOW_UP__.followUps);
    const queued = text => page.locator(".border-dashed").filter({ hasText: text });
    const weight = name => button(name).evaluate(el => getComputedStyle(el).fontWeight);
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await page.getByText("Weekly report draft", { exact: true }).first().click();
    await box.fill("Start");
    await box.press("Meta+Enter");
    await page.getByText("Working on it.").waitFor();

    await box.fill("Direct one");
    await button("Queue").waitFor();
    assert.ok(await weight("Send while running") > await weight("Queue"));
    if (process.env.ALTER_SEND_SHOTS) for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.ALTER_SEND_SHOTS}/send-or-queue-${colorScheme}.png` });
    }
    await box.press("Enter");
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.followUps.length === 1);
    await box.fill("Queued one");
    await box.press("Meta+Enter");
    await queued("Queued one").waitFor();
    await box.fill("Direct two");
    await button("Send while running").click();
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.followUps.length === 2);
    assert.deepEqual(await sent(), ["Direct one", "Direct two"]);

    await button("Settings").first().click();
    await page.getByRole("combobox", { name: "Messages during a task" }).click();
    await page.getByRole("option", { name: "Queue for after the task" }).click();
    if (process.env.ALTER_SEND_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SEND_SHOTS}/general-settings-dark.png` });
    await page.keyboard.press("Escape");
    await box.fill("Queued two");
    assert.ok(await weight("Queue") > await weight("Send while running"));
    await box.press("Enter");
    await queued("Queued two").waitFor();
    await box.fill("Direct three");
    await box.press("Meta+Enter");
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.followUps.length === 3);
    assert.equal(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.length), 1);
    await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.finish());
    await page.getByText("Last done.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.slice(1).map(run => run.prompt.trim().split("\n").at(-1))), ["Queued one", "Queued two"]);
    assert.equal(await page.locator(".border-dashed").count(), 0);
    assert.deepEqual(errors, []);
    console.log("Passed sending now or queueing during a task, the shortcut, the setting and the order.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
