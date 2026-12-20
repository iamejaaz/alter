const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52845, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const errors = [];
    for (const provider of ["claude", "codex"]) for (const mode of ["switch", "accepted", "declined", "uncertain"]) {
      if (mode === "switch" && provider === "codex") continue;
      const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
      page.setDefaultTimeout(6000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          if (location.hash === "#codex" || location.search === "?switch") {
            const settings = JSON.parse(localStorage.getItem("alter.settings"));
            settings.connections.push({ id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" });
            localStorage.setItem("alter.settings", JSON.stringify(settings));
            if (location.hash === "#codex") Object.assign(window.__HARNESS_CHATS__[1], { connectionId: "cx", model: "codex" });
          }
          const state = window.__HARNESS_FOLLOW_UP__ = {
            runs: [], followUps: [],
            followUp(args) {
              this.followUps.push(args);
              if (location.search === "?uncertain") throw new Error("Connection closed before confirmation.");
              return location.search === "?accepted";
            },
          };
          const gate = new Promise(resolve => { state.finish = resolve; });
          const entry = (event, delay = 5) => [delay, JSON.stringify(event)];
          const agent = status => ({ method: "item/completed", params: { item: {
            type: "collabAgentToolCall", tool: "spawnAgent", prompt: "Review navigation",
            agentsStates: { agent: { status } },
          } } });
          const answer = (itemId, delta) => entry({ method: "item/agentMessage/delta", params: { itemId, delta } });
          const done = entry({ method: "turn/completed", params: { turn: { status: "completed" } } });
          window.__HARNESS_REPLAY__ = {
            codex_chat: [[
              answer("a", "The initial scan is complete."),
              entry(agent("running")),
              entry(agent("completed"), gate),
              answer("b", "Finished reviewing navigation."),
              done,
            ], [answer("c", "The sidebar looks good."), done]],
            claude_code: [[
              entry({ type: "control_request", request_id: "profile", request: { subtype: "can_use_tool", tool_name: "Bash",
                input: { command: "rm -f $P/*; node --cpu-prof build.js", description: "Measure the build time" } } }),
              entry({ type: "assistant", message: { content: [{ type: "text", text: "The initial scan is complete." }] } }),
              entry({ type: "system", subtype: "task_started", task_id: "agent", subagent_type: "Reviewer", description: "Review navigation" }),
              entry({ type: "system", subtype: "task_notification", task_id: "agent", status: "completed", summary: "All checks passed" }, gate),
              entry({ type: "result", result: "Finished reviewing navigation." }),
            ], [
              entry({ type: "result", result: "The sidebar looks good." }),
            ]],
          };
          if (location.search === "?switch") {
            window.interrupts = [];
            window.__HARNESS_REPLAY__.claude_code = [[[gate, JSON.stringify({type:"alter_interrupted"})]]];
          }
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "message_worker") {
            window.worker = args;
            return location.search === "?accepted";
          }
          if (window.interrupts && ["cancel_chat","claude_interrupt","codex_interrupt"].includes(cmd)) window.interrupts.push({cmd,args});
        `);
        await route.fulfill({ response, body });
      });
      const box = page.getByLabel("Message Alter", { exact: true });
      const button = name => page.getByRole("button", { name, exact: true });
      const user = page.locator('[data-chat-message="user"]');
      const assistant = page.locator('[data-chat-message="assistant"]');
      const followUp = "Also check the sidebar.";
      const start = provider === "claude" ? "claude_code" : "codex_chat";
      await page.goto(server.resolvedUrls.local[0] + "?" + mode + "#" + provider, { timeout: 60000 });
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      await page.waitForFunction(id => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === id, provider === "claude" ? "conn-cc" : "cx");
      await box.fill("Review navigation.");
      await box.press("Enter");
      if (mode === "switch") {
        await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 1);
        await box.fill(followUp);
        await button("Send while running").click();
        await button("Interrupt and send").waitFor();
        await button("Model and reasoning").click();
        await page.getByRole("combobox", {name:"Connection",exact:true}).click();
        await page.getByRole("option", {name:"Codex",exact:true}).click();
        await page.getByRole("button", { name: "Switch connection", exact: true }).click();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === "cx");
        await button("Interrupt and send").click();
        await page.waitForFunction(() => window.interrupts.length > 0);
        const { interrupts, runId } = await page.evaluate(() => ({interrupts:window.interrupts, runId:window.__HARNESS_FOLLOW_UP__.runs[0].runId}));
        assert.ok(runId);
        assert.deepEqual(interrupts,[{cmd:"claude_interrupt",args:{convId:"chat-2",runId}}]);
        await page.close();
        console.log("Claude interruption after switching to Codex passed");
        continue;
      }
      if (provider === "claude") {
        await page.getByText("Measure the build time", { exact: true }).waitFor();
        await page.getByText(/can select multiple files for deletion/).waitFor();
        await button("Deny").click();
      }
      const tasks = button("Work");
      await tasks.waitFor();
      if (await tasks.getAttribute("aria-expanded") !== "true") await tasks.click();
      await page.getByRole("complementary", { name: "Work" }).getByText("Review navigation").waitFor();
      if (provider === "codex") {
        const panel = page.getByRole("complementary", { name: "Work" });
        await panel.getByText("Review navigation").click();
        const input = panel.getByPlaceholder("Message this worker");
        await input.fill("Check keyboard focus");
        await input.press("Enter");
        if (mode === "accepted") await panel.getByText("You · Check keyboard focus").waitFor();
        else {
          await panel.getByText(/Nothing was sent/).waitFor();
          assert.equal(await input.inputValue(), "Check keyboard focus");
        }
        const sent = await page.evaluate(() => window.worker);
        assert.equal(sent.child, "agent");
        assert.equal(sent.convId, "chat-2");
        assert.equal(sent.runId, await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs[0].runId));
      }
      await box.fill(followUp);
      await button("Send while running").click();
      if (mode === "declined") {
        await button("Remove queued message").waitFor();
        assert.equal(await user.getByText(followUp, { exact: true }).count(), 0);
      } else {
        if (mode === "uncertain") await page.getByText(/Delivery unconfirmed/).first().waitFor();
        else await user.getByText(followUp, { exact: true }).waitFor();
        assert.equal(await page.getByText(followUp, { exact: true }).count(), 1);
        assert.equal(await button("Remove queued message").count(), 0);
      }
      const { runs, followUps } = await page.evaluate(() => {
        const { runs, followUps } = window.__HARNESS_FOLLOW_UP__;
        return { runs, followUps };
      });
      assert.equal(runs.length, 1);
      assert.ok(runs[0].runId);
      assert.ok(followUps[0].followUpId);
      assert.deepEqual(followUps, [{ convId: "chat-2", runId: runs[0].runId, text: followUp, followUpId: followUps[0].followUpId }]);
      await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.finish());
      await assistant.getByText("Finished reviewing navigation.", { exact: true }).waitFor();
      if (mode === "declined") await assistant.getByText("The sidebar looks good.", { exact: true }).waitFor();
      await button("Send message").waitFor();
      const initial = "The initial scan is complete.";
      assert.equal(await assistant.getByText(initial, { exact: true }).count(), 1);
      assert.equal(await page.getByRole("listitem").filter({ hasText: initial }).count(), 0);
      assert.equal(await page.getByText(initial, { exact: true }).count(), 1);
      if (mode !== "uncertain") assert.equal(await user.getByText(followUp, { exact: true }).count(), 1);
      else assert.equal(await page.getByText(followUp, { exact: true }).count(), 1);
      assert.equal(await button("Remove queued message").count(), 0);
      const log = await page.evaluate(() => window.__HARNESS_LOG__);
      assert.deepEqual(log.filter(cmd => /^(claude_code|codex_chat|.*_follow_up|.*_interrupt|cancel_chat)$/.test(cmd)),
        [start, provider + "_follow_up", ...(mode === "declined" ? [start] : [])]);
      if (mode === "declined") {
        assert.ok(await page.evaluate(text => window.__HARNESS_FOLLOW_UP__.runs[1].prompt.includes(text), followUp));
      }
      await page.close();
      console.log(provider, "follow-up:", mode, "passed");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
})();
