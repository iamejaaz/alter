const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53752, strictPort: false, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const [scenario, status] of [["risky", "Waiting for approval"], ["ask", "Waiting for your answer"]]) {
      const page = await browser.newPage({ viewport: { width: 1140, height: 760 } });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const side = page.getByLabel("Chat sidebar");
      const origin = side.getByText("Fix the login redirect", { exact: true });
      const box = page.getByLabel("Message Alter", { exact: true });
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          if (sessionStorage.expired) window.__HARNESS_CHATS__[0].snoozedUntil = Date.now() - 1;
          Object.assign(window.__HARNESS_CHATS__[1], { connectionId:"conn-api", model:"example-model" });
          const CHATS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (window.failTurn && cmd === "stream_chat") throw "HTTP 403 — test rejection";
          `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await origin.click();
      const actions = side.getByLabel("More actions for Fix the login redirect", { exact: true });
      await actions.click();
      await page.getByText("Snooze for 1 hour", { exact: true }).click();
      await side.getByText("Snoozed", { exact: true }).waitFor();
      await box.fill("demo " + scenario);
      await box.press("Enter");
      await page.locator("main").getByText(status, { exact: true }).waitFor();
      await side.getByText("Snoozed", { exact: true }).waitFor({ state: "hidden" });
      await side.getByText("Weekly report draft", { exact: true }).click();
      const main = page.locator("main");
      const next = main.getByRole("checkbox", { name: /Send and next/ });
      const other = scenario === "ask" ? "risky" : "ask";
      await box.fill("demo " + other);
      await box.press("Enter");
      await next.waitFor();
      await actions.click();
      await side.getByRole("button", { name: "Snooze until…" }).click();
      const until = side.getByLabel("Snooze until", { exact: true });
      await until.fill("2020-01-01T10:00");
      const snooze = side.getByRole("button", { name: "Snooze", exact: true });
      await snooze.click();
      assert.equal(await until.evaluate(el => el.validity.valid), false);
      await until.fill("2099-01-01T10:00");
      await snooze.click();
      await side.getByText("Snoozed", { exact: true }).waitFor();
      await next.waitFor({ state: "hidden" });
      await actions.click();
      await side.getByRole("button", { name: "Wake now" }).click();
      await next.check();
      await main.getByRole("button", { name: other === "ask" ? "develop" : "Deny", exact: true }).click();
      await main.getByText(status, { exact: true }).waitFor();
      assert.equal(await next.count(), 0);
      const row = side.getByRole("button").filter({ hasText: "Fix the login redirect" }).first();
      assert.ok((await row.innerText()).includes(status), await row.innerText());
      assert.equal(await row.getByTitle("Running").count(), 0);
      await side.getByRole("button", { name: "Demo", exact: true }).click();
      await side.getByText("Needs input", { exact: true }).click();
      await origin.click();
      await page.getByRole("button", { name: scenario === "risky" ? "Deny" : "Stop generating", exact: true }).click();
      await side.getByText(status, { exact: true }).waitFor({ state: "hidden" });
      if (scenario === "risky") {
        await main.getByRole("button", { name: "Stop generating", exact: true }).waitFor({ state: "hidden" });
        await page.evaluate(() => { sessionStorage.expired = "yes"; });
        await page.reload({ timeout: 60000 });
        await origin.click();
        await side.getByText("Snoozed", { exact: true }).waitFor({ state: "hidden" });
        await actions.click();
        await side.getByText("Snooze for 1 hour", { exact: true }).click();
        await side.getByText("Snoozed", { exact: true }).waitFor();
        await page.evaluate(() => { window.failTurn = true; });
        await box.fill("demonstrate a provider error");
        await box.press("Enter");
        await side.getByText("Snoozed", { exact: true }).waitFor({ state: "hidden" });
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Passed sidebar approvals, questions, custom snooze, wake, send and next, expired deadlines and errors");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
