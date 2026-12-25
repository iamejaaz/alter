const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54413, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_LIGHT ? "light" : "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 900 }, colorScheme: theme });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connectors) {
          settings.connectors = [{ id: "docs", name: "docs", kind: "command", command: "npx", args: "docs-server", enabled: true }];
          settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          localStorage.setItem("alter.projects", JSON.stringify([{ id: "shop", name: "Shop", folder: "/tmp/shop" }, { id: "blog", name: "Blog", folder: "/tmp/blog" }]));
        }
        const chat = (id, title, projectId, connectionId) => ({ id, title, projectId, connectionId, createdAt: Date.now(), messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] });
        window.__HARNESS_CHATS__ = [
          chat("a", "Shop chat", "shop", "conn-cc"), chat("b", "Blog chat", "blog", "conn-cc"), chat("c", "Loose chat", undefined, "conn-cc"), chat("d", "Shop Codex chat", "shop", "cx"),
        ];
        window.__HARNESS_REPLAY__ = {
          claude_code: Array.from({ length: 5 }, () => [[10, JSON.stringify({ type: "result", session_id: "s", result: "Done" })]]),
          codex_chat: [[[10, JSON.stringify({ type: "item.completed", item: { id: "m", type: "agent_message", text: "Done" } })], [10, JSON.stringify({ type: "turn.completed" })]]],
        };
        window.runs = [];
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "claude_code" || cmd === "codex_chat") window.runs.push({ chat: args.convId, servers: Object.keys(args.mcp ?? {}) });
          if (cmd === "claude_mcp_servers") return [
            { name: "tickets", what: "npx", command: "/usr/local/bin/npx", args: ["-y", "ticket server"], keys: ["TICKET_TOKEN"] },
            { name: "old", what: "https://old.example.com/sse" },
            { name: "taken", what: "https://taken.example.com/mcp", url: "https://taken.example.com/mcp", keys: [] },
          ];
          if (cmd === "codex_config_servers") return [{ name: "taken", url: "https://taken.example.com/mcp" }];`);
      await route.fulfill({ response, body });
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const shot = async name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${theme}.png` });
    const connectors = async () => (await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")))).connectors;
    const openPage = async () => { await button("Settings").first().click(); await button("Connectors").click(); };
    const servers = async (title, id) => {
      const before = await page.evaluate(() => window.runs.length);
      await page.getByText(title, { exact: true }).first().click();
      const box = page.getByLabel("Message Alter", { exact: true });
      await box.fill("Go on");
      await box.press("Enter");
      await page.waitForFunction(n => window.runs.length > n, before);
      const run = await page.evaluate(() => window.runs.at(-1));
      assert.equal(run.chat, id);
      return run.servers.filter(name => name === "docs" || name === "tickets");
    };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await openPage();
    await page.locator('[data-item="docs"]').click();
    await button("Some projects").click();
    assert.equal(await button("Save changes").isDisabled(), true);
    await page.getByRole("checkbox", { name: "Shop" }).check();
    await shot("connector-projects");
    await button("Save changes").click();
    await page.getByText("Only in Shop", { exact: true }).waitFor();
    assert.deepEqual((await connectors())[0].projectIds, ["shop"]);

    assert.equal(await page.getByRole("button", { name: /^Use .* in Codex too$/ }).count(), 1);
    await button("Use tickets in Codex too").click();
    assert.equal(await page.getByLabel("Arguments", { exact: true }).inputValue(), '-y "ticket server"');
    await page.getByText("Enter the value of TICKET_TOKEN.").waitFor();
    assert.equal(await button("Add connector").isDisabled(), true);
    await page.getByLabel("Environment", { exact: true }).fill("TICKET_TOKEN=sample");
    await shot("connector-copy");
    await button("Add connector").click();
    await page.getByText("Codex only", { exact: true }).waitFor();
    await shot("connector-scopes");
    await page.reload();
    await page.getByText("Shop chat", { exact: true }).first().waitFor();
    assert.deepEqual(await servers("Shop chat", "a"), ["docs"]);
    assert.deepEqual(await servers("Blog chat", "b"), []);
    assert.deepEqual(await servers("Loose chat", "c"), []);
    assert.deepEqual(await servers("Shop Codex chat", "d"), ["docs", "tickets"]);

    await page.evaluate(() => localStorage.setItem("alter.projects", JSON.stringify([{ id: "blog", name: "Blog", folder: "/tmp/blog" }])));
    await page.reload();
    await openPage();
    await page.getByText("In no project. Choose one.", { exact: true }).waitFor();
    await page.locator('[data-item="docs"]').click();
    assert.equal(await button("Save changes").isDisabled(), true);
    await button("All chats").click();
    await button("Save changes").click();
    await page.locator('[data-item="docs"]').waitFor();
    assert.equal("projectIds" in (await connectors())[0], false);
    assert.deepEqual(errors, []);
    console.log("Passed connectors for some projects, a copy for Codex, chats in and outside the project, and a deleted project.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
