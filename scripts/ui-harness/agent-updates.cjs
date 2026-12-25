const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54017, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_SHOT_THEME || "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 760 }, colorScheme: theme });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const shot = async name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${theme}.png` });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.updates = [];
        window.terminals = [];
        window.outcome = { state: "busy", detail: "Claude Code is working right now. Update it when that finishes." };
        window.versions = {
          claude: { installed: "2.1.331", latest: "2.1.352", outdated: true, command: "'/opt/homebrew/bin/brew' upgrade --cask claude-code", note: null, updating: false },
          codex: { installed: "0.170.0", latest: "0.180.0", outdated: true, command: null, note: "This copy of Codex is part of the ChatGPT app and updates with it.", updating: false },
        };
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
        settings.activeConnectionId = "cx";
        settings.baseUrl = "codex://local";
        settings.model = "codex";
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "cli_version") return { ...window.versions[args.kind] };
          if (cmd === "cli_update") {
            window.updates.push(args.kind);
            await new Promise(r => setTimeout(r, 500));
            if (window.outcome.state === "updated") Object.assign(window.versions[args.kind], { installed: window.outcome.detail, outdated: false });
            return window.outcome;
          }
          if (cmd === "cli_install_terminal") { window.terminals.push(args); return "command"; }
          if (cmd === "codex_chat") await new Promise(r => setTimeout(r, 200));
          if (cmd === "codex_chat") throw "The 'gpt-6.1' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.";
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const says = text => page.getByText(text, { exact: false }).first().waitFor();
    await button("Settings").first().click();
    await button("Connections").click();
    await says("2.1.331 is installed. 2.1.352 is available.");
    await says("part of the ChatGPT app");
    assert.equal(await button("Update Codex").count(), 0);
    await shot("agent-versions");
    await button("Update Claude Code").click();
    await says("brew' upgrade --cask claude-code");
    await shot("agent-updating");
    assert.ok(await button("Update Claude Code").isDisabled());
    await says("Claude Code is working right now");
    assert.equal(await button("Update in Terminal").count(), 0);
    await page.evaluate(() => { window.outcome = { state: "failed", detail: "Permission denied" }; });
    await button("Update Claude Code").click();
    await says("Claude Code was not updated. Permission denied");
    await shot("agent-update-failed");
    await button("Update in Terminal").click();
    assert.deepEqual(await page.evaluate(() => window.terminals), [{ kind: "claude", update: true }]);
    await page.evaluate(() => { window.outcome = { state: "updated", detail: "2.1.352" }; });
    await button("Update Claude Code").click();
    await says("Claude Code is now version 2.1.352.");
    await says("2.1.352 is installed. Up to date.");
    assert.equal(await button("Update Claude Code").count(), 0);

    await button("Back to workspace").click();
    await page.getByRole("button", { name: /^New chat/ }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("hello");
    await box.press("Enter");
    await button("Update Codex").waitFor();
    await shot("agent-update-chat");
    await page.evaluate(() => { window.outcome = { state: "updated", detail: "0.180.0" }; });
    await button("Update Codex").click();
    await says("Codex is now version 0.180.0. Send your message again.");
    assert.equal(await button("Update Codex").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.updates), ["claude", "claude", "claude", "codex"]);
    assert.deepEqual(errors, []);
    console.log("Agent versions, updates, busy and failed updates passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
