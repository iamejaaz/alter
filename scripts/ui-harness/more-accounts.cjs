const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54740, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_LIGHT ? "light" : "dark";
    for (const kind of ["claude", "codex"]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: theme });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          if (!settings.connections.some(c => c.id === "cx")) settings.connections.push(
            { id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" },
            { id: "cx-own", baseUrl: "codex://local", model: "codex", name: "Codex (Alter profile)", apiKey: "", alterProfile: true },
            { id: "cc-own", baseUrl: "claude-code://local", model: "claude-code", name: "Claude Code (Alter profile)", apiKey: "", alterProfile: true });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          Object.assign(window.__HARNESS_CHATS__[1], { claudeSessionId: "shared", codexThreadId: "shared" });
          if (location.hash === "#codex") Object.assign(window.__HARNESS_CHATS__[1], { connectionId: "cx", model: "codex" });
          window.profileCalls = [];
          const event = data => [10, JSON.stringify(data)];
          const ids = ["client", "client", "work"];
          window.__HARNESS_REPLAY__ = {
            claude_code: ids.map((id, i) => [event({ type: "result", session_id: id, result: "Response " + i })]),
            codex_chat: ids.map((id, i) => [
              event({ type: "alter_thread", thread_id: id }),
              event({ method: "item/agentMessage/delta", params: { itemId: "a", delta: "Response " + i } }),
              ...(i < 2 ? [event({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300 } } } })] : []),
              event({ method: "turn/completed", params: { turn: { status: "completed" } } }),
            ]),
          };
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          window.profileCalls.push([cmd, args?.alterProfile, args?.sessionId, args?.kind]);
          if (cmd === "cli_status") return { installed: true, version: "demo", signedIn: args.alterProfile !== 2 || !!window.signedIn, account: args.alterProfile === 2 ? "client@example.test" : args.alterProfile ? "alter@example.test" : "shared@example.test" };
          if (cmd === "cli_login") return window.signedIn = true;
          if (cmd === "codex_check") return "ok";
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0] + "#" + kind);
      const button = name => page.getByRole("button", { name, exact: true });
      const shared = kind === "claude" ? "Claude Code" : "Codex";
      const second = shared + " (Alter profile 2)";
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      await button("Settings").click();
      await button("Connections").click();
      await page.getByText("Connected · shared@example.test", { exact: true }).first().waitFor();
      await button("Add connection").click();
      await button(shared).click();
      assert.equal(await button("Terminal account").isDisabled(), true);
      await button("Alter profile 2").waitFor();
      if (process.env.ALTER_SHOTS && kind === "claude") await page.screenshot({ path: `${process.env.ALTER_SHOTS}/account-choice-${theme}.png` });
      await button("Alter profile 2").click();
      assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), second);
      await button("Sign in").click();
      await page.getByText("Connected · client@example.test", { exact: true }).first().waitFor();
      await page.getByText("Connected · alter@example.test", { exact: true }).first().waitFor();
      if (process.env.ALTER_SHOTS && kind === "claude") await page.screenshot({ path: `${process.env.ALTER_SHOTS}/accounts-${theme}.png` });
      await button("Add connection").click();
      await button(shared).click();
      await button("Alter profile 3").waitFor();
      await button("Close settings").click();
      const select = async name => {
        await button(/Model and reasoning$/).click();
        await page.getByRole("combobox", { name: "Connection", exact: true }).click();
        await page.getByRole("option", { name, exact: true }).click();
        await page.keyboard.press("Escape");
      };
      const send = async i => {
        const box = page.getByLabel("Message Alter", { exact: true });
        await box.fill("Request " + i);
        await box.press("Enter");
        await page.getByText("Response " + i, { exact: true }).first().waitFor();
      };
      await select(second);
      await send(0);
      await send(1);
      await select(shared + " (Alter profile)");
      await send(2);
      const calls = await page.evaluate(() => window.profileCalls);
      assert.deepEqual(calls.filter(([cmd]) => cmd === "cli_login"), [["cli_login", 2, undefined, kind]]);
      assert.ok(calls.some(([cmd, account]) => cmd === kind + "_models" && account === 2));
      const chat = kind === "codex" ? "codex_chat" : "claude_code";
      assert.deepEqual(calls.filter(([cmd]) => cmd === chat).map(c => c.slice(1, 3)), [[2, null], [2, "client"], [true, null]]);
      const readings = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("alter.usage.")).sort());
      assert.deepEqual(readings.filter(key => key.startsWith("alter.usage." + kind)), kind === "codex" ? ["alter.usage.codex-alter-2"] : []);
      assert.deepEqual(errors, []);
      console.log(kind, "a second Alter profile signs in, keeps its own session and reading");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
