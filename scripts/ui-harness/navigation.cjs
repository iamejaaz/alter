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
        window.__HARNESS_CHATS__[1].unread = true;
        window.__HARNESS_CHATS__[1].title = "Complete MadaniERP Pull Request";
        window.__HARNESS_CHATS__[1].folder = "/projects/ERP v15 with a very long folder name for testing";
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const draft = "Bro while you are fixing security, make sure that nothing should break.";
    const project = button("Demo", sidebar);
    const chat = sidebar.getByText("Fix the login redirect", { exact: true });
    await project.waitFor();
    assert.equal(await sidebar.getByText("PR reviews", { exact: true }).count(), 0);
    const longFolder = button("ERP v15 with a very long folder name for testing", sidebar);
    await longFolder.waitFor();
    assert.ok(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const icon = project.locator("svg").first();
    const expanded = await icon.innerHTML();
    assert.ok(Math.abs((await chat.boundingBox()).x - (await project.getByText("Demo").boundingBox()).x) < 2);
    const search = sidebar.getByPlaceholder("Search chats…");
    const other = button("Other chats", sidebar);
    await other.click();
    await search.fill("Photos session");
    await search.press("Enter");
    await sidebar.getByText("Photos session", { exact: true }).waitFor();
    assert.equal(await other.getAttribute("aria-expanded"), "true");
    const longTitle = sidebar.getByTitle("Complete MadaniERP Pull Request", { exact: true });
    const dimensions = async () => ({
      sidebar: (await sidebar.boundingBox()).width,
      title: await longTitle.boundingBox(),
      row: await longTitle.evaluate((el) => {
        const row = el.closest("button").parentElement;
        return [row.offsetWidth, row.offsetHeight];
      }),
    });
    const checkMore = async (title, singleLine) => {
      const more = button(`More actions for ${title}`, sidebar);
      await more.hover();
      const [top, right, bottom, offset] = await more.evaluate((el) => {
        const row = el.parentElement.getBoundingClientRect();
        const btn = el.getBoundingClientRect();
        const dots = el.querySelector("svg").getBoundingClientRect();
        return [btn.top - row.top, row.right - btn.right, row.bottom - btn.bottom,
          (dots.top + dots.bottom - btn.top - btn.bottom) / 2];
      });
      assert.equal(right, 4);
      assert.ok(Math.abs(top - bottom) < 1);
      if (singleLine) assert.equal(top, right);
      assert.equal(offset, 0);
      await more.click();
      await sidebar.getByRole("group", { name: "Chat actions" }).waitFor();
      await page.keyboard.press("Escape");
    };
    await checkMore("Fix the login redirect", true);
    await checkMore("Complete MadaniERP Pull Request", false);
    await longTitle.hover();
    const before = await dimensions();
    const lineHeight = await longTitle.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(Math.abs(before.title.height - 2 * lineHeight) < 1);
    await longTitle.click();
    await sidebar.locator('button[aria-current="page"]').getByText("Complete MadaniERP Pull Request").waitFor();
    assert.deepEqual(await dimensions(), before);
    await project.click();
    assert.equal(await project.getAttribute("aria-expanded"), "false");
    assert.notEqual(await icon.innerHTML(), expanded);
    assert.ok(await chat.isHidden());
    await search.fill("login redirect");
    await search.press("Enter");
    await chat.waitFor();
    assert.equal(await project.getAttribute("aria-expanded"), "true");
    await box.fill(draft);
    if (process.env.ALTER_PROJECT_SCREENSHOT) await page.screenshot({ path: process.env.ALTER_PROJECT_SCREENSHOT });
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
    await open("Routines");
    assert.equal(await page.getByText("PR review server", { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.__HARNESS_LOG__.some((cmd) =>
      ["review_runs", "review_shots", "review_request", "fr_profiles"].includes(cmd))), false);
    await page.keyboard.press("Escape");
    assert.equal(await box.inputValue(), draft);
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
    console.log("Passed rail access, project folders, removed review server, hidden sidebar, narrow panels and draft retention");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
