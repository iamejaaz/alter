const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54745, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_LIGHT ? "light" : "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 860 }, colorScheme: theme });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.runs = []; window.stops = [];
        window.used = [];
        const day = back => { const d = new Date(); d.setDate(d.getDate() - back); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
        for (let i = 0; i < 30; i++) {
          if (i === 2) continue;
          used.push({ day: day(i), agent: "claude", model: "claude-opus-5-6", input: 1000 * (i + 1), output: 500, cached: 90000 });
          if (i % 3 === 0) used.push({ day: day(i), agent: "codex", model: "gpt-6-example", input: 2000, output: 1000, cached: 7 });
        }
        for (let i = 0; i < 9; i++) used.push({ day: day(20), agent: "claude", model: "small-" + i, input: 1, output: 1, cached: 0 });
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "usage_history_stop") window.stops.push(args.run);
          if (cmd === "usage_history") return new Promise((done, fail) => { window.runs.push({ run: args.run, done: () => done(window.used), fail: () => fail("no") }); });`);
      await route.fulfill({ response, body });
    });
    const dialog = page.getByRole("dialog", { name: "Usage" });
    const toggle = dialog.getByRole("button", { name: "Tokens used", exact: true });
    const runs = () => page.evaluate(() => window.runs.map(r => r.run));
    const open = () => page.getByRole("button", { name: "Usage", exact: true }).first().click();
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await open();
    await toggle.waitFor();
    assert.deepEqual(await runs(), []);
    await toggle.click();
    await dialog.getByText("Counting…").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.stops), await runs());
    await open();
    await toggle.click();
    await dialog.getByText("Counting…").waitFor();
    const all = await runs();
    assert.ok(all[1] > all[0] + 1);
    await page.evaluate(() => window.runs[1].done());
    const label = dialog.locator("p[aria-live]");
    await page.waitForTimeout(600);
    assert.equal(await label.textContent(), "Last 7 days: 37K tokens");
    const table = dialog.getByRole("table", { name: "Tokens by model" });
    assert.deepEqual(await table.getByRole("row").allInnerTexts().then(r => r.map(t => t.replace(/\s+/g, " ").trim())),
      ["Model Input Output Cached", "claude-opus-5-6 25K 3K 540K", "gpt-6-example 6K 3K 21"]);
    assert.equal(await dialog.locator("[data-day]").count(), 7);
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/tokens-week-${theme}.png` });
    await dialog.getByRole("button", { name: "30 days" }).click();
    assert.equal(await dialog.locator("[data-day]").count(), 30);
    assert.equal(await table.getByRole("row").last().innerText().then(t => t.replace(/\s+/g, " ").trim()), "Other models 3 3 0");
    await dialog.locator("[data-day]").last().hover({ position: { x: 2, y: 20 } });
    await dialog.locator("[data-day]").last().hover({ position: { x: 3, y: 30 } });
    assert.match(await label.textContent(), /: 4\.5K tokens$/);
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/tokens-month-${theme}.png` });
    await toggle.click();
    await toggle.click();
    assert.equal((await page.evaluate(() => window.stops)).length, 1);
    await page.evaluate(() => { window.used = []; window.runs[2].done(); });
    await dialog.getByText("Nothing in the last 7 days.").or(dialog.getByText("Nothing in the last 30 days.")).first().waitFor();
    await toggle.click();
    await toggle.click();
    await page.evaluate(() => window.runs[3].fail());
    assert.deepEqual(errors, []);
    console.log("Passed token history: counted on request, stopped with the window, 7 and 30 days, models, and an empty result.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
