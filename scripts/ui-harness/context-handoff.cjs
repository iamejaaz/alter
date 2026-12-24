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
      const plan = codex ? [event({ method: "turn/plan/updated", params: { plan: [{ step: "Check the totals", status: "pending" }] } })] : [];
      const replay = { [command]: [
        response("first", "Context marker.", 95000), response("second", "Context restored.", 1000).toSpliced(1, 0, ...plan), response("second", "Session reused.", 1100),
        codex ? [
          event({ type: "alter_thread", thread_id: "second" }),
          event({ method: "item/started", params: { item: { type: "contextCompaction", id: "c" } } }),
          [1500, JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } })],
        ] : [
          event({ type: "system", subtype: "status", status: "compacting", session_id: "second" }),
          [1500, JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: { post_tokens: 900 } })],
          event({ type: "result", result: "", session_id: "second" }),
        ],
        response("second", "Queue delivered.", 1200),
        response("third", "Fresh session used.", 1300),
      ] };
      await page.route("**/@harness/boot.js", async route => {
        const res = await route.fetch();
        const body = (await res.text()).replace("const CHATS =", `
          window.calls = [];
          window.states = [];
          window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          if (${codex}) Object.assign(window.__HARNESS_CHATS__[1], {connectionId:"cx",model:"codex"});
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_conversations") await new Promise(done => setTimeout(done));
          if (cmd === "complete_once" && window.refused) { await new Promise(done => setTimeout(done, 1500)); return "The report is half done."; }
          if (cmd === "set_task_state") window.states.push(args.text);
          if (cmd === "${command}") window.calls.push({session:args.sessionId,prompt:args.prompt});
          if (cmd === "${command}" && args.prompt === "/compact" && window.calls.length > 5) { window.refused = true; throw "Could not resume this chat."; }`);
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
      await box.fill("/compact");
      await box.press("Enter");
      await page.getByRole("status").filter({ hasText: "Compacting context" }).waitFor();
      await box.fill("Send the report.");
      await box.press("Enter");
      await page.waitForFunction(() => window.states.at(-1).includes("- Send the report."));
      await page.getByText("Queue delivered.", {exact:true}).waitFor();
      if (codex) assert.match(await page.evaluate(() => window.states.findLast(text => text.includes("- Send the report."))), /- pending: Check the totals/);
      const [compact, queued, ...extra] = (await page.evaluate(() => window.calls)).slice(3);
      assert.deepEqual([compact, queued, extra], [{ session:"second", prompt:"/compact" }, { session:"second", prompt:"Send the report." }, []]);
      await page.waitForFunction(() => window.states.at(-1) === "");
      assert.equal(await page.getByText("/compact", {exact:true}).count(), 0);
      assert.equal(await page.getByText(/Task state kept by Alter/).count(), 0);
      if (!codex) {
        await box.fill("/compact");
        await box.press("Enter");
        await page.waitForFunction(() => window.refused);
        await page.getByRole("button", {name:"Stop"}).click();
        await page.getByText("Compacting stopped.", {exact:true}).waitFor({timeout:1000});
        await page.evaluate(() => { window.refused = false; });
      }
      await box.fill("/compact");
      await box.press("Enter");
      await page.waitForFunction(() => window.refused);
      await box.fill("Send it again.");
      await box.press("Enter");
      await page.getByText("Fresh session used.", {exact:true}).waitFor();
      const fresh = (await page.evaluate(() => window.calls)).at(-1);
      assert.equal(fresh.session, null);
      assert.match(fresh.prompt, codex ? /Save the milestone/ : /The report is half done/);
      assert.match(fresh.prompt, /Send it again\.$/);
      assert.equal(await page.getByText("The chat changed before the summary was ready", {exact:false}).count(), 0);
      assert.deepEqual(errors, []);
      console.log(command, "kept its nearly full session, also through /compact, and starts from the summary when it is refused");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
