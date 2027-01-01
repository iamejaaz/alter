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
      await chat.setViewportSize({ width: 720, height: 600 });
      await chat.getByRole("button", { name: "Dictate", exact: true }).waitFor();
      await chat.getByRole("button", { name: "Send message" }).waitFor();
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
        if (cmd === "open_external") window.openedUrl = args.url;
        if (location.search === "?deb") {
          if (cmd === "app_version_info") return {
            version: localStorage.getItem("debVersion") || "0.2.9", debPackage: true, releases: true, autoSupported: false,
          };
          if (cmd === "load_conversations") return localStorage.getItem("debChats") || CHATS;
          if (cmd === "save_conversations") {
            const chats = new Map(JSON.parse(localStorage.getItem("debChats") || CHATS).map(c => [c.id, c]));
            for (const [id, raw] of args.changed) chats.set(id, JSON.parse(raw));
            localStorage.setItem("debChats", JSON.stringify(args.order.map(id => chats.get(id))));
            return;
          }
        }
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
          (window.updateHandlers ??= []).push(args.handler);
          window.statusUpdate = (phase, text, version) => window.updateHandlers.forEach(id => callbacks.get(id)?.({ payload: { phase, text, version } }));
        }
        if (cmd === "update_status" && window.updateBusy !== undefined) return { phase: "idle", text: "", version: "0.2.10", busy: window.updateBusy, phone: window.onlyPhone };
        if (cmd === "force_update" && window.failForce) throw Error("Chats are still saving. Try again in a moment.");
        if (cmd === "force_update") return;
        if (cmd === "update_now") {
          window.statusUpdate("downloading", "Downloading the update.", window.updateBusy === undefined ? "" : "0.2.10");
          return "Checking for a new version.";
        }
      `);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const toggle = page.getByRole("switch", { name: "Update automatically" });
    await page.addInitScript(() => {
      const platform = { "?signed": "Windows NT 10.0", "?manual": "X11; Linux x86_64", "?deb": "X11; Linux x86_64", "?source": "Macintosh" };
      Object.defineProperty(navigator, "userAgent", { value: `Mozilla/5.0 (${platform[location.search]})` });
    });
    const open = async mode => {
      await page.goto(server.resolvedUrls.local[0] + "?" + mode);
      await button("Settings").click();
      await page.getByText("Update Alter", { exact: true }).waitFor();
    };
    await page.goto(server.resolvedUrls.local[0] + "?signed");
    await button("Settings").waitFor();
    const rail = page.locator(".rail-update");
    const ran = cmd => page.evaluate(name => window.__HARNESS_LOG__.filter(c => c === name).length, cmd);
    const choices = () => page.locator(".alter-choice-menu [role=option]").evaluateAll(rows => rows.map(row => row.getAttribute("aria-label") || row.textContent));
    assert.equal(await rail.count(), 0);
    await page.evaluate(() => { window.updateBusy = false; window.statusUpdate("idle", "Alter 0.2.10 is ready.", "0.2.10"); });
    await rail.click();
    assert.deepEqual(await choices(), ["Update and restart", "Update settings"]);
    await page.keyboard.press("Escape");
    await page.evaluate(() => { window.updateBusy = true; });
    await page.waitForTimeout(3200);
    await rail.click();
    assert.deepEqual(await choices(), ["Update now", "Update when work finishes", "Update settings"]);
    if (process.env.ALTER_UPDATE_SHOT) await page.screenshot({ path: process.env.ALTER_UPDATE_SHOT });
    await page.getByRole("option", { name: "Update when work finishes" }).click();
    await page.waitForFunction(() => window.__HARNESS_LOG__.includes("update_now"));
    await page.evaluate(() => window.statusUpdate("ready", "Waiting for work.", "0.2.10"));
    await page.waitForTimeout(200);
    assert.equal(await ran("force_update"), 0);
    await rail.click();
    assert.deepEqual(await choices(), ["Update now", "Waiting for work to finish", "Update settings"]);
    await page.getByRole("option", { name: "Update now" }).click();
    await button("Cancel").click();
    assert.equal(await ran("force_update"), 0);
    await page.evaluate(() => window.statusUpdate("idle", "Alter 0.2.10 is available.", "0.2.10"));
    await rail.click();
    await page.getByRole("option", { name: "Update now" }).click();
    await button("Stop and update").click();
    await button("Downloading…").waitFor();
    assert.equal(await ran("force_update"), 0);
    await page.evaluate(() => window.statusUpdate("ready", "Waiting for work.", "0.2.10"));
    await page.waitForFunction(() => window.__HARNESS_LOG__.includes("force_update"));
    await page.evaluate(() => { window.failForce = true; });
    await rail.click();
    await page.getByRole("option", { name: "Update now" }).click();
    await button("Stop and update").click();
    await page.locator('.rail-update[aria-label="Update did not start"]').waitFor();
    await page.evaluate(() => { window.failForce = false; window.onlyPhone = true; window.statusUpdate("idle", "", "0.2.10"); });
    await page.waitForTimeout(3200);
    await rail.click();
    assert.deepEqual(await choices(), ["Update now", "Update when your phone disconnects", "Update settings"]);
    await page.keyboard.press("Escape");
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
    await open("source");
    await page.evaluate(() => window.statusUpdate("ready", "Waiting for a terminal."));
    await button("Force update").click();
    await button("Stop and update").click();
    await page.waitForFunction(() => window.__HARNESS_LOG__.includes("force_update"));
    await open("manual");
    assert.equal(await toggle.count(), 0);
    await page.route("https://api.github.com/**", route => route.fulfill({ json: { tag_name: "v0.2.10" } }));
    await button("Check for updates").click();
    await button("Get installer").click();
    assert.ok(await page.evaluate(() => window.__HARNESS_LOG__.includes("open_external")));
    await page.route("https://api.github.com/**", route => route.fulfill({ json: {
      tag_name: "v0.2.10", assets: [{ name: "Alter_0.2.10_amd64.deb" }],
    } }));
    await open("deb");
    assert.equal(await toggle.count(), 0);
    await page.getByRole("switch", { name: "Agent browser" }).click();
    await page.waitForFunction(() => localStorage.getItem("debChats"));
    const profile = () => page.evaluate(() => [localStorage.getItem("debChats"), localStorage.getItem("alter.settings")]);
    const before = await profile();
    assert.ok(JSON.parse(before[0])[0].messages.length);
    await button("Check for updates").click();
    await page.getByText("sudo apt install ./Alter_0.2.10_amd64.deb", { exact: true }).waitFor();
    await button("Download .deb").click();
    assert.equal(await page.evaluate(() => window.openedUrl), "https://github.com/iamejaaz/alter/releases/download/v0.2.10/Alter_0.2.10_amd64.deb");
    assert.ok(!await page.evaluate(() => window.__HARNESS_LOG__.some(cmd => ["update_now", "app_update", "run_command"].includes(cmd))));
    await page.evaluate(() => localStorage.setItem("debVersion", "0.2.10"));
    await open("deb");
    await page.getByText(/Installed version 0.2.10 \(.deb\)/).waitFor();
    await button("Check for updates").click();
    await page.getByText("No newer release available.").waitFor();
    assert.deepEqual(await profile(), before);
    await open("source");
    assert.equal(await toggle.count(), 0);
    await button("Update").waitFor();
    await page.getByText("/sample", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Dictation, signed updates, preferences, manual downloads, simulated .deb upgrades and source builds passed.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
