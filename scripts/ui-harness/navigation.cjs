const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52826, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const rail = page.getByRole("navigation", { name: "Workspace" });
    const sidebar = page.getByLabel("Chat sidebar");
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = async (label) => {
      await button(label, rail).click();
      await page.getByRole("heading", { name: label === "Settings" ? "General" : label, exact: true }).waitFor();
      assert.equal(await button(label, rail).getAttribute("aria-current"), "page");
      for (const name of ["Back to workspace", "Routines", "Skills", "Settings", "Switch chat", "Command palette"]) {
        await button(name, rail).click({ trial: true });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
    };
    await page.route("**/@harness/boot.js", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        localStorage.setItem("alter.settings", JSON.stringify({...settings, frappeTools: true, reviewServerProfile: "fixture"}));
        localStorage.setItem("alter.routines", JSON.stringify([{id:"test",name:"Daily checks",enabled:false,lastRun:null,prompt:"Status",everyMinutes:60}]));
        localStorage.setItem("alter.runsWidth", "520");
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const draft = "Bro while you are fixing security, make sure that nothing should break.";
    await box.fill(draft);
    await open("Routines");
    await page.mouse.move(500, 35);
    if (process.env.ALTER_RAIL_SCREENSHOT) await page.screenshot({ path: process.env.ALTER_RAIL_SCREENSHOT });
    await button("New routine").click();
    const name = page.getByPlaceholder("Daily ticket digest");
    await name.fill("Keep this draft");
    await button("Command palette", rail).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor();
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
    assert.equal(await name.inputValue(), "Keep this draft");
    await button("Cancel").click();
    await open("Skills");
    await open("Settings");
    await button("Switch chat", rail).click();
    await page.getByPlaceholder("Switch chat…").waitFor();
    await page.keyboard.press("Escape");
    await button("Close settings").click();
    assert.equal(await box.inputValue(), draft);
    await sidebar.getByTitle("All server reviews").click();
    const review = page.getByPlaceholder("PR number or link, e.g. 43513");
    await review.waitFor();
    await open("Routines");
    await page.keyboard.press("Escape");
    await review.waitFor();
    await page.keyboard.press("Escape");
    await button("Hide sidebar", rail).click();
    await page.setViewportSize({ width: 720, height: 560 });
    await page.keyboard.press("Control+=");
    await page.keyboard.press("Control+=");
    await open("Routines");
    await open("Settings");
    await button("Back to workspace", rail).click();
    await button("Show sidebar", rail).click();
    await button("Daily checks", sidebar).click();
    await button("Close runs").waitFor();
    assert.ok(await sidebar.isHidden());
    assert.ok(await page.locator("main").evaluate((e) => e.clientWidth >= 360));
    await button("Browser").click();
    await button("Close browser pane").waitFor();
    assert.ok(await button("Close runs").isHidden());
    await open("Skills");
    await button("Back to workspace", rail).click();
    await button("Close browser pane").click();
    await sidebar.waitFor();
    assert.equal(await box.inputValue(), draft);
    assert.deepEqual(errors, []);
    console.log("Passed rail access, review return, hidden sidebar, narrow panels and draft retention");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
