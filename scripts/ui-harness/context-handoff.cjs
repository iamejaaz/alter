const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52986, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const codex of [false, true]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      const command = codex ? "codex_chat" : "claude_code";
      const event = data => [2, JSON.stringify(data)];
      const response = (id, answer, used) => codex ? [
        event({ type: "alter_thread", thread_id: id }),
        event({ method: "thread/tokenUsage/updated", params: { threadId: id, tokenUsage: { modelContextWindow: 100000, last: {totalTokens: used} } } }),
        event({ method: "item/agentMessage/delta", params: { itemId: id, delta: answer } }),
        event({ method: "turn/completed", params: { turn: { status: "completed" } } }),
      ] : [
        event({ type: "assistant", session_id: id, message: { model: "opus", usage: { input_tokens: used } } }),
        event({ type: "result", result: answer, session_id: id, modelUsage: { opus: { contextWindow: 100000 } } }),
      ];
      const replay = { [command]: [
        response("first", "Context marker.", 95000), response("second", "Context restored.", 1000), response("second", "Session reused.", 1100),
      ] };
      await page.route("**/@harness/boot.js", async route => {
        const res = await route.fetch();
        const body = (await res.text()).replace("const CHATS =", `
          window.calls = [];
          window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          if (${codex}) Object.assign(window.__HARNESS_CHATS__[1], {connectionId:"cx",model:"codex"});
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "${command}") window.calls.push({session:args.sessionId,prompt:args.prompt});`);
        await route.fulfill({ response: res, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.getByText("Weekly report draft", {exact:true}).first().click();
      await page.waitForFunction(() => window.__HARNESS_LOG__.includes("claude_models"));
      await page.getByRole("button", {name:"Model and reasoning"}).filter({hasText:codex ? /codex/i : /claude/i}).waitFor();
      const box = page.getByLabel("Message Alter", {exact:true});
      const send = async (text, answer) => {
        await box.fill(text);
        await box.press("Enter");
        await page.getByText(answer, {exact:true}).waitFor();
      };
      await send("Save the milestone.", "Context marker.");
      await send("Recall the milestone.", "Context restored.");
      await send("Keep working.", "Session reused.");
      const calls = await page.evaluate(() => window.calls);
      assert.equal(calls.length, 3);
      assert.deepEqual(calls[1], { session:"first", prompt:"Recall the milestone." });
      assert.deepEqual(calls[2], { session:"second", prompt:"Keep working." });
      assert.deepEqual(errors, []);
      console.log(command, "kept its nearly full session");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
