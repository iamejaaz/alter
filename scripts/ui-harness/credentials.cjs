const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53893, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const api = page.getByLabel("API key", { exact: true });
    const toggle = page.getByRole("switch", { name: "Use system credential store" });
    const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
    const open = async () => {
      await button("Settings").click();
      await button("Connections").click();
    };
    const account = name => page.getByRole("region", { name: "Settings" }).getByText(name, { exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const LS =", `
        window.__HARNESS_CHATS__ = [];
        window.__HARNESS_LS__["alter.routines"] = JSON.stringify([{id:"fixture",name:"Later",enabled:true,connectionId:"conn-api",lastRun:Date.now(),intervalMin:1440}]);
        window.deleted = [];
        window.sequence = 0;
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
          if (window.full && k === "alter.settings") throw new Error("No space");
          return set.call(this,k,v);
        };
        const LS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "save_routine_state") window.snapshot = args.state;
        if (cmd === "store_api_key") {
          if (!window.unlocked) throw "Unlock the system credential store.";
          return "alter-keyring:mock-" + ++window.sequence;
        }
        if (cmd === "delete_api_key") window.deleted.push(args.reference);
        if (cmd === "test_connection") {
          window.testKey = args.apiKey;
          return "Simulated reply";
        }
      `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await open();
    await account("Alter settings").waitFor();
    await account("Example API").click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await button("Save").click();
    await page.getByText("Unlock the system credential store.").waitFor();
    assert.equal((await settings()).apiKey, "sk-harness");
    await page.evaluate(() => { window.unlocked = true; window.full = true; });
    await button("Save").click();
    await page.getByText(/Could not save settings/).waitFor();
    assert.equal((await settings()).apiKey, "sk-harness");
    assert.deepEqual(await page.evaluate(() => window.deleted), ["alter-keyring:mock-1"]);
    await page.evaluate(() => window.full = false);
    await button("Save").click();
    await account("System credential store").waitFor();
    const key = "alter-keyring:mock-2";
    assert.equal((await settings()).apiKey, key);
    assert.ok(!JSON.stringify(await settings()).includes("sk-harness"));
    assert.match(await page.evaluate(() => window.snapshot), /"id":"fixture"/);
    assert.doesNotMatch(await page.evaluate(() => window.snapshot), /apiKey|sk-harness|alter-keyring/);
    await button("Make default").click();
    assert.equal((await settings()).apiKey, "");
    await page.reload();
    await open();
    await account("Example API").click();
    assert.equal(await api.inputValue(), "");
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await page.getByText("Diagnostics", { exact: true }).click();
    await button("Test").click();
    await page.getByText("Simulated reply").waitFor();
    assert.equal(await page.evaluate(() => window.testKey), key);
    await page.getByLabel("Base URL", { exact: true }).fill("https://other.example/v1");
    assert.ok(await button("Test").isDisabled());
    assert.ok(await button("Save").isDisabled());
    await button("Cancel").click();
    await button("Discard").click();
    await button("Make default").click();
    await account("Example API").click();
    await page.waitForFunction(key => JSON.parse(localStorage["alter.settings"]).apiKey === key, key);
    await api.fill("replacement-fixture");
    await page.evaluate(() => { window.unlocked = true; window.sequence = 2; });
    await button("Save").click();
    await account("System credential store").waitFor();
    assert.equal((await settings()).apiKey, "alter-keyring:mock-3");
    assert.deepEqual(await page.evaluate(() => window.deleted), [key]);
    assert.ok(!JSON.stringify(await settings()).includes("replacement-fixture"));
    await account("Example API").click();
    await button("Duplicate").click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Other model");
    await button("Add connection").click();
    await account("Example API").click();
    await api.fill("changed-fixture");
    await button("Save").click();
    await account("Other model").click();
    await page.getByText("Diagnostics", { exact: true }).click();
    await button("Test").click();
    await page.getByText("Simulated reply").waitFor();
    assert.equal(await page.evaluate(() => window.testKey), "alter-keyring:mock-3");
    assert.deepEqual(await page.evaluate(() => window.deleted), [key]);
    assert.ok(!JSON.stringify(await settings()).includes("changed-fixture"));
    assert.deepEqual(errors, []);
    console.log("Credential move, failed writes, routine snapshot, account changes, restart, origin change, replacement and duplicates passed.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
