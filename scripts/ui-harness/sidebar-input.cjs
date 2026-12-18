const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53752, host: "127.0.0.1", hmr: false },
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
      await page.goto(server.resolvedUrls.local[0]);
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
      const row = side.getByRole("button").filter({ hasText: "Fix the login redirect" }).first();
      assert.ok((await row.innerText()).includes(status), await row.innerText());
      assert.equal(await row.getByTitle("Running").count(), 0);
      await side.getByRole("button", { name: "Demo", exact: true }).click();
      await side.getByText("Needs input", { exact: true }).click();
      await origin.click();
      await page.getByRole("button", { name: scenario === "risky" ? "Deny" : "Stop generating", exact: true }).click();
      await side.getByText(status, { exact: true }).waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Passed sidebar approvals, questions, collapsed projects and clearing");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
