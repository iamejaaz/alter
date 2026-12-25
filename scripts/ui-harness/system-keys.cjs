const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54410, host: "127.0.0.1", hmr: false },
    logLevel: "error",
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
      const body = (await response.text()).replace("const CHATS =", () => `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connectors) {
          settings.connectors = [
            { id: "docs", name: "docs", kind: "url", url: "https://docs.example.com/mcp", headers: "Authorization: Bearer old-token\\nX-Team: one", enabled: true },
            { id: "local", name: "local", kind: "command", command: "npx", args: "server", env: "# note\\nTOKEN=old=value", enabled: true },
            { id: "none", name: "plain", kind: "command", command: "npx", args: "plain", enabled: false },
          ];
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        }
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (window.full && k === "alter.settings") throw new Error("No space");
          return set.call(this, k, v);
        };
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
    const connector = async id => (await settings()).connectors.find(c => c.id === id || c.name === id);
    const keys = () => page.evaluate(() => window.__HARNESS_KEYS__);
    const set = values => page.evaluate(v => Object.assign(window.__HARNESS_KEYS__, v), values);
    const shot = async name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${theme}.png` });
    const tab = async name => {
      if (!(await page.getByRole("region", { name: "Settings" }).count())) await button("Settings").click();
      await button(name).click();
    };
    const openConnector = id => page.locator(`[data-item="${id}"]`).click();
    const headers = page.getByLabel("Headers", { exact: true });
    const env = page.getByLabel("Environment", { exact: true });
    const toggle = page.getByRole("switch", { name: "Use system credential store" });

    await page.goto(server.resolvedUrls.local[0]);
    await tab("Connectors");
    const before = JSON.stringify((await settings()).connectors);
    await page.getByText("2 connectors keep their values in Alter settings").waitFor();
    await set({ locked: true });
    await button("Move").click();
    await page.getByText(/Nothing was moved\. Cannot access the system credential store/).waitFor();
    await shot("connectors-move-locked");
    assert.equal(JSON.stringify((await settings()).connectors), before);
    await set({ locked: false });
    await page.evaluate(() => { window.full = true; });
    await button("Move").click();
    await page.getByText(/Nothing was moved\. Could not save settings/).waitFor();
    assert.equal(JSON.stringify((await settings()).connectors), before);
    assert.deepEqual((await keys()).stored, {});
    await page.evaluate(() => { window.full = false; });
    await button("Move").click();
    await button("Move").waitFor({ state: "hidden" });
    const docs = await connector("docs");
    const [first, second] = docs.headers.split("\n").map(line => line.split(": ")[1]);
    assert.match(first, /^alter-keyring:/);
    assert.equal(first, second);
    assert.deepEqual((await keys()).stored[first], { url: "https://docs.example.com/mcp", values: { Authorization: "Bearer old-token", "X-Team": "one" } });
    const local = await connector("local");
    assert.match(local.env, /^# note\nTOKEN=alter-keyring:[\w-]+$/);
    assert.deepEqual((await keys()).stored[local.env.split("=")[1]], { url: null, values: { TOKEN: "old=value" } });
    assert.doesNotMatch(JSON.stringify(await settings()), /old-token|old=value/);

    await openConnector("docs");
    assert.equal(await headers.inputValue(), "Authorization: ••••••••\nX-Team: ••••••••");
    await shot("connector-hidden-values");
    await page.getByLabel("URL", { exact: true }).fill("https://other.example.com/mcp");
    await page.getByText("The address changed. Enter the values again.").waitFor();
    assert.ok(await button("Save changes").isDisabled());
    await page.getByLabel("URL", { exact: true }).fill("https://docs.example.com/mcp");
    await headers.fill("X-Auth: ••••••••\nX-Team: ••••••••");
    await page.getByText("Enter the value of X-Auth again.").waitFor();
    await headers.fill("just a token");
    await page.getByText("Write each line as Name: value.").waitFor();
    await headers.fill("Authorization: ••••••••\nX-Team: two");
    await toggle.click();
    await page.getByText("Enter the value of Authorization again.").waitFor();
    await toggle.click();
    await set({ locked: true });
    await button("Save changes").click();
    await page.getByText(/Cannot access the system credential store.*turn off/).waitFor();
    assert.equal((await connector("docs")).headers, docs.headers);
    assert.equal(await headers.inputValue(), "Authorization: ••••••••\nX-Team: two");
    await set({ locked: false });
    await button("Save changes").click();
    await button("Save changes").waitFor({ state: "hidden" });
    const changed = (await connector("docs")).headers.split("\n").map(line => line.split(": ")[1]);
    assert.notEqual(changed[0], first);
    assert.deepEqual((await keys()).stored[changed[0]].values, { Authorization: first, "X-Team": "two" });
    await page.waitForFunction(k => window.__HARNESS_KEYS__.deleted.includes(k), first);

    const slow = () => page.evaluate(() => { window.__HARNESS_KEYS__.answered = new Promise(done => { window.answer = done; }); });
    const closeAndAnswer = async () => {
      await button("Close settings").click();
      await page.evaluate(() => window.answer());
      await page.waitForTimeout(300);
    };
    await openConnector("docs");
    await headers.fill("Authorization: ••••••••\nX-Team: three");
    await slow();
    await button("Save changes").click();
    await button("Saving…").waitFor();
    await closeAndAnswer();
    await tab("Connectors");
    assert.equal(await headers.inputValue(), "Authorization: ••••••••\nX-Team: three");
    await button("Cancel").click();
    await page.getByRole("alertdialog").getByRole("button").last().click();
    await page.getByRole("switch", { name: "plain" }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).connectors.find(c => c.name === "plain").enabled);
    const still = (await connector("docs")).headers.split("\n").map(line => line.split(": ")[1]);
    assert.deepEqual((await keys()).stored[still[0]]?.values, { Authorization: first, "X-Team": "two" });
    assert.equal(still[0], changed[0]);

    await openConnector("local");
    await toggle.click();
    await env.fill("# note\nTOKEN=kept here");
    await button("Save changes").click();
    await button("Save changes").waitFor({ state: "hidden" });
    assert.equal((await connector("local")).env, "# note\nTOKEN=kept here");
    await page.waitForFunction(k => window.__HARNESS_KEYS__.deleted.includes(k), local.env.split("=")[1]);
    await page.getByText("1 connector keeps its values in Alter settings").waitFor();
    await shot("connectors-move");

    await button("Command").click();
    await page.getByLabel("Name", { exact: true }).fill("fresh");
    await page.getByLabel("Command", { exact: true }).fill("npx");
    await env.fill("KEY=new-secret");
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await shot("connector-new");
    await button("Add connector").click();
    await button("Add connector").waitFor({ state: "hidden" });
    assert.match((await connector("fresh")).env, /^KEY=alter-keyring:/);
    await openConnector((await connector("fresh")).id);
    await button("Delete").click();
    await page.getByRole("alertdialog").getByRole("button").last().click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem("alter.settings")).connectors.some(c => c.name === "fresh"));
    await page.waitForFunction(() => !Object.values(window.__HARNESS_KEYS__.stored).some(x => x.values?.KEY));

    await tab("Connections");
    await page.getByText("1 API key is saved in Alter settings").waitFor();
    await shot("connections-move");
    await set({ locked: true });
    await button("Move").click();
    await page.getByText(/Nothing was moved/).waitFor();
    assert.equal((await settings()).apiKey, "sk-harness");
    await set({ locked: false });
    await button("Move").click();
    await button("Move").waitFor({ state: "hidden" });
    const saved = await settings();
    assert.match(saved.apiKey, /^alter-keyring:/);
    assert.equal(saved.connections.find(c => c.id === "conn-api").apiKey, saved.apiKey);
    assert.deepEqual((await keys()).stored[saved.apiKey], { url: "https://api.example.com/v1", key: "sk-harness" });
    assert.doesNotMatch(JSON.stringify(saved), /sk-harness/);
    await page.reload();
    await tab("Connectors");
    await openConnector("docs");
    assert.equal(await headers.inputValue(), "Authorization: ••••••••\nX-Team: ••••••••");
    assert.deepEqual(errors, []);
    console.log("Moving, hiding, replacing and removing saved keys passed, also with a locked store and full settings.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
