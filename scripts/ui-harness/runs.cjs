const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54321, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1060, height: 760 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        localStorage.setItem("alter.routines", JSON.stringify(Array.from({ length: 16 }, (_, i) => ({
          id: "routine-" + i, name: "Digest", prompt: "Report " + i,
          schedule: { kind: "daily", time: "09:00" }, enabled: false, connectionId: "conn-api"
        }))));
        ["Done", ""].forEach((content, i) => window.__HARNESS_CHATS__.push({
          id: "run-" + i, routineId: "routine-15", title: "⏱ Digest", createdAt: Date.now() - i * 60000,
          messages: [{ role: "user", content: "Report 15" }, { role: "assistant", content }]
        }));
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 90000 });
    const button = name => page.getByRole("button", { name, exact: true });
    await button("Work").click();
    await page.getByLabel("Chat sidebar").getByRole("button", { name: "Routines", exact: true }).click();
    await page.getByText("Digest (16)", { exact: true }).click();
    const panel = page.locator("aside").filter({ has: button("Details") });
    const remove = panel.getByTitle("Delete run");
    await remove.first().waitFor();
    for (const name of ["Failed", "Completed"]) {
      const group = panel.getByText(name, { exact: true }).locator("..");
      assert.equal(await group.getByTitle("Delete run").count(), 1, name);
    }
    for (const count of [2, 1]) {
      assert.equal(await remove.count(), count);
      await remove.first().click();
      await button("Delete").click();
    }
    await panel.getByText("This routine is paused.", { exact: false }).waitFor();
    await button("Details").click();
    await page.getByText("Edit routine", { exact: true }).waitFor();
    assert.equal(await page.getByPlaceholder(/^Write a short plan/).inputValue(), "Report 15");
    await button("Back to routines").click();
    await button("New routine").waitFor();
    console.log("Routine history, paused message and Details passed");

    const popup = await browser.newPage();
    popup.on("pageerror", e => errors.push(e.message));
    await popup.addInitScript(() => {
      const run = { label: "Report", startedAt: Date.now() - 600000, done: false };
      window.finish = () => { run.done = true; };
      window.chrome ??= {};
      window.chrome.runtime = {
        getManifest: () => ({}),
        sendMessage: ({ type }, reply) => reply({ ok: true, state: "connected", data: type === "runs" ? [run] : [] }),
      };
    });
    await popup.goto(pathToFileURL("extension/popup.html").href);
    assert.deepEqual(errors, []);
    await popup.getByText("Starting · 10m", { exact: true }).waitFor();
    await popup.evaluate(() => window.finish());
    await popup.getByText("Finished · started 10m ago", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Extension start time after completion passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
