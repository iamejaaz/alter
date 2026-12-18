const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53891, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const platform of ["Windows NT 10.0", "X11; Linux x86_64", "Macintosh"]) {
      const chat = await browser.newPage({ userAgent: `Mozilla/5.0 (${platform})` });
      chat.setDefaultTimeout(10000);
      await chat.goto(server.resolvedUrls.local[0]);
      if (platform === "Macintosh") {
        await chat.getByRole("button", { name: "Dictate", exact: true }).waitFor();
      } else {
        const mic = chat.getByRole("button", { name: /Dictation.*Mac only for now/ });
        await mic.getByText("Mac only for now").waitFor();
        assert.ok(await mic.isDisabled());
        await chat.setViewportSize({ width: 720, height: 600 });
        await mic.getByText("Mac only for now").waitFor({ state: "hidden" });
        assert.match(await mic.getAttribute("title"), /Mac only for now/);
        await chat.getByRole("button", { name: "Send message" }).waitFor();
      }
      await chat.close();
    }
    const page = await browser.newPage({ viewport: { width: 720, height: 600 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "app_version_info") return {
          version: "0.2.9", autoSupported: location.search === "?signed", releases: location.search === "?manual",
          autoEnabled: localStorage.getItem("updates") !== "false", root: "/sample",
        };
        if (cmd === "set_auto_update") {
          if (window.failToggle) throw Error("Cannot write");
          localStorage.setItem("updates", String(args.enabled));
          return;
        }
        if (cmd === "plugin:event|listen" && args.event === "alter://update") {
          window.statusUpdate = (phase, text) => callbacks.get(args.handler)({ payload: { phase, text } });
        }
        if (cmd === "force_update") return;
        if (cmd === "update_now") {
          window.statusUpdate("downloading", "Downloading the update.");
          return "Checking for a new version.";
        }
      `);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const toggle = page.getByRole("switch", { name: "Update automatically" });
    await page.addInitScript(() => {
      const platform = { "?signed": "Windows NT 10.0", "?manual": "X11; Linux x86_64", "?source": "Macintosh" };
      Object.defineProperty(navigator, "userAgent", { value: `Mozilla/5.0 (${platform[location.search]})` });
    });
    const open = async mode => {
      await page.goto(server.resolvedUrls.local[0] + "?" + mode);
      await button("Settings").click();
      await page.getByText("Update Alter", { exact: true }).waitFor();
    };
    await open("signed");
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.click();
    await page.waitForFunction(() => localStorage.getItem("updates") === "false");
    await page.reload();
    await button("Settings").click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await page.evaluate(() => { window.failToggle = true; });
    await toggle.click();
    await page.getByText("Couldn’t save your preference.", { exact: false }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await button("Update").click();
    await button("Downloading…").waitFor();
    assert.equal(await button("Downloading…").isDisabled(), true);
    await page.evaluate(() => window.statusUpdate("ready", "Waiting for work."));
    await button("Force update").click();
    await button("Cancel").click();
    assert.ok(!await page.evaluate(() => window.__HARNESS_LOG__.includes("force_update")));
    await button("Force update").click();
    await button("Stop and update").click();
    await page.waitForFunction(() => window.__HARNESS_LOG__.includes("force_update"));
    await page.evaluate(() => window.statusUpdate("installing", "Installing the update."));
    await button("Installing…").waitFor();
    await page.evaluate(() => window.statusUpdate("error", "Update failed."));
    await button("Update").waitFor();
    await page.getByText("Update failed.", { exact: true }).waitFor();
    await open("manual");
    assert.equal(await toggle.count(), 0);
    await page.route("https://api.github.com/**", route => route.fulfill({ json: { tag_name: "v0.2.10" } }));
    await button("Check for updates").click();
    await button("Get installer").click();
    assert.ok(await page.evaluate(() => window.__HARNESS_LOG__.includes("open_external")));
    await open("source");
    assert.equal(await toggle.count(), 0);
    await button("Update").waitFor();
    await page.getByText("/sample", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Dictation availability, signed updates, preference persistence and failure, manual downloads and source builds passed.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
