const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52947, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const first = sidebar.getByText("Fix the login redirect", { exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].prs = [1,2,3,4,5].map(n => "sample/app#" + n);
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "pr_meta") {
            if (args.refs.length < 5) await new Promise(() => {});
            return args.refs.map(key => ({
              key, number: Number(key.split("#")[1]), repo: "sample/app",
              title: key.endsWith("#5") ? "Keep the mapped rate when updating an order" : "Check child permissions on insert",
              branch: "fix/a-very-long-branch-name-for-review-on-a-narrow-screen", state: key.endsWith("#4") ? "MERGED" : "OPEN",
              additions: 36, deletions: 4, ci: "passing", ciPassed: 7, ciTotal: 7
            }));
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await first.click();
    const toggle = button("Work");
    const panel = page.getByRole("complementary", { name: "Work" });
    await panel.waitFor();
    assert.equal(await page.locator("main").getByLabel(/Hide pull request/).count(), 0);
    await toggle.press("Enter");
    await panel.waitFor({ state: "detached" });
    await toggle.press("Enter");
    await panel.getByText("Merged").first().waitFor();
    assert.equal(await panel.getByLabel(/Hide pull request/).count(), 2);
    await panel.getByText("Keep the mapped rate when updating an order").waitFor();
    await button("CI passing").click();
    await panel.getByText("7 of 7 checks passed").waitFor();
    await panel.getByText("fix/a-very-long-branch-name-for-review-on-a-narrow-screen").last().waitFor();
    assert(await panel.evaluate(el => el.scrollWidth === el.clientWidth));
    await button("CI passing").click();
    const hide = n => button("Hide pull request #" + n);
    await hide(5).click();
    await hide(5).waitFor({ state: "detached", timeout: 750 });
    assert(await button("Show 2 more").isVisible());
    await button("Show 2 more").click();
    for (const n of [3, 1, 4, 2]) {
      await hide(n).click();
      await hide(n).waitFor({ state: "detached", timeout: 750 });
    }
    assert.equal(await panel.getByLabel(/Hide pull request/).count(), 0);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    assert.deepEqual(errors, []);
    console.log("PR dismissal passed while GitHub refresh was blocked");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
