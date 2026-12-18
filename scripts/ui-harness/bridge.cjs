const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52833, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const codex = delta => [
      [100, JSON.stringify({ method: "item/agentMessage/delta", params: { itemId: "m", delta } })],
      [10, JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } })],
    ];
    const claude = result => [[150, JSON.stringify({ type: "result", result })]];
    const replay = {
      static: { bridge_connector: { command: "node", script: "sample.mjs" } },
      claude_code: [claude("Waiting for proposal."), claude("Review delivered."), claude("Follow-up review delivered."), [[2500, JSON.stringify({ type: "result", result: "Late review" })]]],
      codex_chat: [codex("Waiting for review."), codex("Addressed review."), codex("Addressed follow-up."), codex("Checked unread messages."), [[2500, codex("Late work")[0][1]]]],
    };
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
        Object.defineProperty(window.__HARNESS_REPLAY__.static, "bridge_unread", {
          get() {
            const turns = window.__HARNESS_LOG__.filter(cmd => cmd === "codex_chat" || cmd === "claude_code").length;
            return turns < 4 ? [1, 1] : turns < 7 ? [2, 2] : [null, null];
          },
        });
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" });
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("/bridge Review the sample change");
    await box.press("Enter");
    await page.getByText("Addressed follow-up.", { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
    const log = await page.evaluate(() => window.__HARNESS_LOG__);
    assert.deepEqual(log.filter(x => ["codex_chat", "claude_code"].includes(x)).sort(),
      ["claude_code", "claude_code", "claude_code", "codex_chat", "codex_chat", "codex_chat"]);
    assert.equal(await page.getByText(/Use alter-bridge bridge_read/).count(), 0);
    const retry = page.getByRole("button", { name: "Check bridge", exact: true });
    await retry.click();
    await page.getByText("Checked unread messages.", { exact: true }).first().waitFor();
    await retry.waitFor({ state: "hidden" });
    await box.fill("/bridge Check the second change");
    await box.press("Enter");
    const both = page.getByRole("button", { name: "Stop both", exact: true });
    await page.waitForFunction(() => window.__HARNESS_LOG__.filter(x => ["codex_chat", "claude_code"].includes(x)).length === 9);
    await both.click();
    await both.waitFor({ state: "hidden" });
    await page.getByLabel("Stop generating", { exact: true }).waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("Passed two late reviews, no repeated wake for the same message and hidden routing instructions.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
