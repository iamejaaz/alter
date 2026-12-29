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
      for (const [provider, profile] of [["Claude Code", false], ["Claude Code", true], ["Codex", false], ["Codex", true]]) {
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
            window.__HARNESS_LS__ = { "alter.folder": "/projects/sample" };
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
            if (window.signedOut && (cmd === "claude_code" || cmd === "codex_chat")) {
              await new Promise(resolve => setTimeout(resolve, 75));
              throw new Error(cmd === "claude_code" ? "Not logged in. Please run /login" : "401 Unauthorized");
            }
            if (cmd === "cli_status" && window.focusDuringCheck) {
              window.focusDuringCheck = false;
              window.dispatchEvent(new Event("focus"));
            }
            if (cmd === "cli_status") return { installed: true, version: "demo", signedIn: !window.signedOut && (!args.alterProfile || !!localStorage.profileLogin), account: args.kind === "claude" ? "user@example.com" : "Logged in using ChatGPT" };
            if (cmd === "cli_login") {
              window.dispatchEvent(new Event("focus"));
              await new Promise(resolve => setTimeout(resolve, 150));
              window.focusDuringCheck = window.signedOut;
              window.signedOut = false;
              localStorage.profileLogin = "yes";
              return;
            }
          `);
          await route.fulfill({ response, body });
        });
        await page.goto(server.resolvedUrls.local[0]);
        const assertUnconnected = async () => {
          const settings = page.getByRole("region", { name: "Settings" });
          assert.doesNotMatch(await settings.innerText(), /signed in|user@example.com|using ChatGPT/i);
        };
        await button("Claude Code").waitFor();
        assert.equal(await page.getByText("Not connected to chat").count(), 0);
        await assertUnconnected();
        assert.equal(await page.evaluate(() => window.__HARNESS_LOG__.includes("cli_status")), false);
        await button("Claude Code").click();
        await button("Terminal account").getByText("Available").waitFor();
        await assertUnconnected();
        await button("Close settings").click();
        await button("Connect an account or API").waitFor();
        assert.equal(await button(/Model and reasoning$/).count(), 0);
        assert.equal(await page.getByText("deepseek-flash").count(), 0);
        await button("Connect an account or API").click();
        await button(provider).click();
        await button(profile ? "Alter profile" : "Terminal account").click();
        const connect = button("Connect");
        if (profile) {
          await button("Sign in").waitFor();
          assert.equal(await connect.count(), 0);
          await button("Sign in").click();
        }
        if (!profile) await connect.click();
        await page.getByText(codex ? "Connected · ChatGPT" : "Connected · user@example.com", { exact: true }).waitFor();
        await button("Add connection").waitFor();
        assert.equal(await connect.count(), 0);
        assert.equal(await button("Connect and open chat").count(), 0);
        await page.getByText("Default", { exact: true }).first().waitFor();
        assert.equal(await button("Custom API").count(), 0);
        assert.doesNotMatch(await page.getByRole("region", { name: "Settings" }).innerText(), /signed in/i);
        for (const action of ["Make default", "Save and make default", "Sign in again", "Test"]) {
          assert.equal(await button(action).count(), 0);
        }
        assert.doesNotMatch(await page.getByRole("region", { name: "Settings" }).innerText(), /on this Mac|terminal keeps|default for new chats|demo|usr\/local/);
        await button("Close settings").click();
        const menu = button(/Model and reasoning$/);
        await menu.waitFor();
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
        assert.equal(saved.connections.length, 1);
        assert.equal(saved.activeConnectionId, saved.connections[0].id);
        assert.equal(saved.defaultConnectionId, saved.activeConnectionId);
        assert.equal(!!saved.connections[0].alterProfile, profile);
        await button("sample, Chat folder and project").click();
        await button("Detach sample").click();
        assert.equal(await page.evaluate(() => localStorage.getItem("alter.folder")), null);
        assert.equal(await page.evaluate(() => window.__HARNESS_LOG__.includes("codex_check")), false);
        await page.reload();
        await menu.click();
        await button("Choose folder").waitFor();
        await page.getByRole("combobox", { name: provider + " model", exact: true }).click();
        const option = codex ? "GPT-6.1 Sol" : "Opus 5.5";
        await page.getByRole("option", { name: option, exact: true }).click();
        await page.keyboard.press("Escape");
        await menu.getByText(option).waitFor();
        const box = page.getByLabel("Message Alter", { exact: true });
        await box.fill("Hello");
        await box.press("Enter");
        await page.getByText("First reply", { exact: true }).first().waitFor();
        assert.equal(await button("Work").getAttribute("aria-expanded"), "false");
        await page.evaluate(() => { window.signedOut = true; });
        await box.fill("Continue");
        await box.press("Enter");
        await button("Sign in").waitFor();
        assert.equal(await menu.isVisible(), false, provider + " still available after sign-in failure");
        await button("Check sign-in").waitFor();
        await button("Sign in").click();
        await menu.waitFor();
        await page.getByText(provider + " is signed in. Send your message again.", { exact: true }).waitFor();
        await menu.getByText(option).waitFor();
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
        console.log(engine.name(), provider, profile ? "profile" : "terminal", "first setup, model choice, reload, reply, logout, reconnect and incomplete API filtering passed");
        await page.close();
      }
      await browser.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
