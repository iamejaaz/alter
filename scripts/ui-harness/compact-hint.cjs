const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54031, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        window.prompts = [];
        window.__HARNESS_REPLAY__ = { claude_code: [[[400, JSON.stringify({ type: "result", result: "", session_id: "s1", usage: { input_tokens: 9000 } })]]] };
        const base = { connectionId: "conn-cc", model: "claude-code", claudeSessionId: "s1", createdAt: Date.now() - 9e7,
          messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi!" }] };
        const filled = (used, capacity) => ({ lastTokens: used, messages: [base.messages[0], { ...base.messages[1], localUsage: { session: "s1", model: "claude-code", used, capacity } }] });
        window.__HARNESS_CHATS__ = [
          { ...base, ...filled(170000, 1000000), id: "roomy", title: "Roomy idle chat", lastAt: Date.now() - 3 * 3600000 },
          { ...base, ...filled(180000, 200000), id: "big", title: "Large idle chat", lastAt: Date.now() - 3 * 3600000 - 5000 },
          { ...base, id: "small", title: "Small idle chat", lastTokens: 60000, lastAt: Date.now() - 3 * 3600000 },
          { ...base, ...filled(180000, 200000), id: "recent", title: "Large recent chat", lastAt: Date.now() - 600000 },
          { ...base, id: "api", title: "Large API chat", connectionId: "conn-api", model: "example-model", claudeSessionId: undefined, lastTokens: 180000, lastAt: Date.now() - 3 * 3600000 },
        ];
        const CHATS =`)
        .replace("log.push(cmd);", `log.push(cmd); if (cmd === "claude_code") window.prompts.push(args.prompt);`);
      await route.fulfill({ response, body });
    });
    const open = title => page.getByText(title, { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    const hint = page.getByText("Long chat, idle for 3 hours.", { exact: false });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    for (const title of ["Roomy idle chat", "Small idle chat", "Large recent chat", "Large API chat"]) {
      await open(title);
      await page.getByText("Hi!", { exact: true }).waitFor();
      assert.equal(await page.getByText(/^Long chat, idle/).count(), 0, title);
    }
    await open("Large idle chat");
    await hint.waitFor();
    if (process.env.ALTER_COMPACT_SHOTS) for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.ALTER_COMPACT_SHOTS}/compact-hint-${colorScheme}.png` });
    }
    await page.getByRole("button", { name: "Dismiss compact hint" }).click();
    await hint.waitFor({ state: "hidden" });
    await open("Small idle chat");
    await open("Large idle chat");
    await page.getByText("Hi!", { exact: true }).waitFor();
    assert.equal(await hint.count(), 0);

    await page.reload();
    await open("Large idle chat");
    await box.fill("Keep this draft");
    await page.getByRole("button", { name: "Compact", exact: true }).click();
    await page.getByText("Context compacted. This chat continues in the same session.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.prompts), ["/compact"]);
    assert.equal(await box.inputValue(), "Keep this draft");
    assert.equal(await hint.count(), 0);
    assert.deepEqual(errors, []);
    console.log("Passed the compact hint for a large idle Claude Code chat, its dismissal and the kept draft.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
