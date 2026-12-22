const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53091, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    for (const kind of ["claude", "codex"]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.setDefaultTimeout(30000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          if (!localStorage.getItem("test.account")) {
            const settings = JSON.parse(localStorage.getItem("alter.settings"));
            const kind = location.hash.slice(1);
            const name = kind === "codex" ? "Codex" : "Claude Code";
            settings.connections = [{ id: "old", name, model: kind === "codex" ? kind : "claude-code", apiKey: "", baseUrl: (kind === "codex" ? kind : "claude-code") + "://local" }];
            settings.defaultConnectionId = settings.activeConnectionId = "old";
            localStorage.setItem("alter.settings", JSON.stringify(settings));
            localStorage.setItem("test.account", kind);
          }
          window.__HARNESS_CHATS__[1].connectionId = "old";
          window.profileCalls = [];
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "cli_login") {
            window.profileCalls.push([args.kind, args.alterProfile]);
            return true;
          }
          if (cmd === "cli_status") return { installed: true, signedIn: true, account: args.alterProfile ? "private@example.test" : "shared@example.test" };
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0] + "#" + kind);
      const button = name => page.getByRole("button", { name, exact: true });
      const shared = kind === "claude" ? "Claude Code" : "Codex";
      const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
      const confirm = name => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click();
      const history = page.getByText("Weekly report draft", { exact: true }).first();
      await history.click();
      await button("Settings").click();
      await button("Connections").click();
      for (const account of ["shared", "private"]) {
        const old = (await settings()).defaultConnectionId;
        await page.getByText("Connected · " + account + "@example.test", { exact: true }).first().click();
        await button("Switch account").click();
        await confirm("Switch account");
        await button("Add connection").waitFor();
        const next = await settings();
        assert.equal(next.connections.length, 1);
        assert.equal(next.connections[0].alterProfile, true);
        assert.equal(next.defaultConnectionId, next.connections[0].id);
        assert.notEqual(next.defaultConnectionId, old);
      }
      assert.deepEqual(await page.evaluate(() => window.profileCalls), [[kind, true], [kind, true]]);
      await page.getByText("Connected · private@example.test", { exact: true }).first().click();
      await button("Disconnect").click();
      assert.equal(await button("Duplicate").count(), 0);
      await confirm("Cancel");
      assert.equal((await settings()).connections.length, 1);
      await button("Disconnect").click();
      await confirm("Disconnect");
      await button(shared).waitFor();
      assert.deepEqual((await settings()).connections, []);
      await page.reload();
      await button("Close settings").click();
      await history.click();
      const empty = await settings();
      assert.deepEqual(empty.connections, []);
      assert.ok(!empty.baseUrl && !empty.model && !empty.apiKey && !empty.defaultConnectionId && !empty.activeConnectionId);
      await button("Settings").click();
      await button("Connections").click();
      await button(shared).click();
      await button("Terminal account").click();
      await button("Connect").click();
      await button("Add connection").waitFor();
      assert.equal((await settings()).connections.length, 1);
      assert.deepEqual(await page.evaluate(() => window.profileCalls), []);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(kind, "switch, last disconnect and reconnect passed");
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
