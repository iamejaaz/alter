const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53211, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();
      for (const provider of ["Claude Code", "Codex"]) {
        const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, colorScheme: "dark" });
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        const button = name => page.getByRole("button", { name, exact: true });
        const codex = provider === "Codex";
        await page.route("**/@harness/boot.js", async route => {
          const response = await route.fetch();
          const body = (await response.text()).replace("const LS =", `
            window.__HARNESS_CHATS__ = [];
            window.__HARNESS_LS__ = {};
            const event = data => [10, JSON.stringify(data)];
            window.__HARNESS_REPLAY__ = {
              claude_code: [[event({ type: "result", session_id: "sample", result: "First reply" })]],
              codex_chat: [[
                event({ type: "alter_thread", thread_id: "sample" }),
                event({ method: "item/agentMessage/delta", params: { itemId: "a", delta: "First reply" } }),
                event({ method: "turn/completed", params: { turn: { status: "completed" } } }),
              ]],
            };
            const LS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (cmd === "cli_status") return { installed: true, version: "demo", signedIn: !window.signedOut && (args.kind === "claude" && !args.alterProfile || !!localStorage.profileLogin), account: args.kind === "claude" ? "user@example.com" : "Logged in using ChatGPT" };
            if (cmd === "cli_login") { localStorage.profileLogin = "yes"; return; }
          `);
          await route.fulfill({ response, body });
        });
        await page.goto(server.resolvedUrls.local[0]);
        const assertUnconnected = async () => {
          const settings = page.getByRole("region", { name: "Settings" });
          assert.doesNotMatch(await settings.innerText(), /signed in|user@example.com|ChatGPT/i);
        };
        await button("Claude Code").getByText(/Not connected to chat/).waitFor();
        await button("Codex").getByText(/Sign in required/).waitFor();
        await assertUnconnected();
        await button("Claude Code").click();
        await button("Terminal account").getByText("Not connected to chat").waitFor();
        await assertUnconnected();
        await button("Close settings").click();
        await button("Connect an account or API").waitFor();
        assert.equal(await button("Model and reasoning").count(), 0);
        assert.equal(await page.getByText("deepseek-chat").count(), 0);
        await button("Connect an account or API").click();
        await button(provider).click();
        await button(codex ? "Alter profile" : "Terminal account").click();
        const connect = button("Connect and open chat");
        if (codex) {
          await button("Sign in").waitFor();
          assert.ok(await connect.isDisabled());
          await button("Sign in").click();
        }
        await page.getByText(/Ready to connect/).first().waitFor();
        assert.doesNotMatch(await page.getByRole("region", { name: "Settings" }).innerText(), /signed in/i);
        await connect.click();
        const menu = button("Model and reasoning");
        await menu.waitFor();
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
        assert.equal(saved.connections.length, 1);
        assert.equal(saved.activeConnectionId, saved.connections[0].id);
        assert.equal(saved.defaultConnectionId, saved.activeConnectionId);
        assert.equal(!!saved.connections[0].alterProfile, codex);
        await page.reload();
        await menu.click();
        await page.getByRole("combobox", { name: provider + " model", exact: true }).click();
        const option = codex ? "GPT-6.1 Sol" : "Opus 5.5";
        await page.getByRole("option", { name: option, exact: true }).click();
        await page.keyboard.press("Escape");
        await menu.getByText(option).waitFor();
        const box = page.getByLabel("Message Alter", { exact: true });
        await box.fill("Hello");
        await box.press("Enter");
        await page.getByText("First reply", { exact: true }).first().waitFor();
        await page.evaluate(() => { window.signedOut = true; window.dispatchEvent(new Event("focus")); });
        await menu.waitFor({ state: "hidden" });
        await button("Check sign-in").waitFor();
        await page.evaluate(() => { window.signedOut = false; window.dispatchEvent(new Event("focus")); });
        await menu.waitFor();
        await page.evaluate(() => {
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          settings.connections.push({ id: "incomplete", name: "Missing key", baseUrl: "https://example.test", apiKey: "", model: "pending" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        });
        await page.reload();
        await menu.click();
        await page.getByRole("combobox", { name: "Connection", exact: true }).click();
        assert.deepEqual(await page.getByRole("option").allTextContents(), [saved.connections[0].name]);
        assert.deepEqual(errors, []);
        console.log(engine.name(), provider, "first setup, model choice, reload, reply, logout, reconnect and incomplete API filtering passed");
        await page.close();
      }
      await browser.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
