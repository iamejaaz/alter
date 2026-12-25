const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54744, host: "127.0.0.1", hmr: false }, logLevel: "error",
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
        window.setups = [];
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connections.some(c => c.id === "k1")) {
          for (const id of ["k1", "k2"]) settings.connections.push({ id, baseUrl: "claude-code://local", name: id, model: "", apiKey: "sk-" + id });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        }
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "set_agent_env") window.setups.push(args.setups);
          if (cmd === "cli_status") return { installed: true, version: "demo", signedIn: !args.alterProfile || !!setups.at(-1)?.some(s => s.alterProfile), account: "person@example.test" };`);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const env = page.getByLabel("Environment", { exact: true });
    const saved = async () => (await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")))).connections;
    const setups = () => page.evaluate(() => window.setups.at(-1));
    const keys = () => page.evaluate(() => window.__HARNESS_KEYS__);
    const openPage = async () => { await button("Settings").first().click(); await button("Connections").click(); };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await openPage();
    await page.locator('[data-connection="k2"]').click();
    await page.getByText("Environment settings", { exact: true }).click();
    await env.fill("HTTPS_PROXY=http://proxy.example.com:8080");
    await page.getByText('"k1" uses the same sign in', { exact: false }).waitFor();
    assert.equal(await button("Save").isDisabled(), true);
    await env.fill("");
    await button("Cancel").click();
    await page.locator('[data-connection="conn-cc"]').click();
    await page.getByText("Environment settings", { exact: true }).click();
    await env.fill("ANTHROPIC_BASE_URL=https://router.example.com");
    await page.getByText("Add ANTHROPIC_AUTH_TOKEN for this address too.", { exact: false }).waitFor();
    assert.equal(await button("Save").isDisabled(), true);
    await env.fill("CODEX_HOME=/tmp");
    await page.getByText("Alter sets CODEX_HOME itself. Remove that line.").waitFor();
    await env.fill("HTTPS_PROXY=http://proxy.example.com:8080\nAPI_TIMEOUT_MS=90000");
    if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/connection-env-${theme}.png` });
    await page.evaluate(() => { window.__HARNESS_KEYS__.locked = true; });
    await button("Save").click();
    await page.getByRole("alert").filter({ hasText: "Or turn off" }).first().waitFor();
    assert.equal((await saved()).find(c => c.id === "conn-cc").env, undefined);
    await page.evaluate(() => { window.__HARNESS_KEYS__.locked = false; });
    await button("Save").click();
    await button("Add connection").waitFor();
    const text = (await saved()).find(c => c.id === "conn-cc").env;
    assert.match(text, /^HTTPS_PROXY=alter-keyring:\S+\nAPI_TIMEOUT_MS=alter-keyring:\S+$/);
    assert.deepEqual((await setups()).map(s => [s.codex, s.alterProfile, s.apiKey, Object.keys(s.env)]), [[false, false, false, ["HTTPS_PROXY", "API_TIMEOUT_MS"]]]);
    await page.locator('[data-connection="conn-cc"]').click();
    assert.equal(await env.inputValue(), "HTTPS_PROXY=••••••••\nAPI_TIMEOUT_MS=••••••••");
    assert.equal(await button("Save").isVisible(), false);
    await env.fill("API_TIMEOUT_MS=••••••••");
    await button("Save").click();
    await button("Add connection").waitFor();
    assert.equal((await saved()).find(c => c.id === "conn-cc").env, text.split("\n")[1]);

    await button("Add connection").click();
    await button("Claude Code").last().click();
    await button("Alter profile").click();
    await button("Connect").waitFor({ state: "hidden" });
    await page.getByText("Environment settings", { exact: true }).click();
    await env.fill("ANTHROPIC_BASE_URL=https://router.example.com\nANTHROPIC_AUTH_TOKEN=placeholder");
    await button("Connect").click();
    await button("Add connection").waitFor();
    assert.equal(await page.getByText("Sign in required", { exact: true }).count(), 0);
    assert.deepEqual((await setups()).map(s => [s.alterProfile, Object.keys(s.env)]), [[false, ["API_TIMEOUT_MS"]], [true, ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"]]]);
    assert.ok(!JSON.stringify(await saved()).includes("placeholder"));
    await page.reload();
    await page.getByLabel("Message Alter", { exact: true }).waitFor();
    assert.equal((await setups()).length, 2);
    assert.deepEqual(errors, []);
    console.log("Passed environment settings: refused names, a locked store, hidden values, a router account without sign in, and a restart.", Object.keys(await keys()).length);
  } finally {
    await browser?.close();
    await server.close();
  }
})();
