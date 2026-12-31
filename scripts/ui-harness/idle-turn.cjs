const assert = require("node:assert/strict");
const { webkit } = require("playwright-core");

const say = text => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const bash = (id, command) => [
  { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash", id } } },
  { type: "stream_event", event: { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: JSON.stringify({ command }) } } },
  { type: "stream_event", event: { type: "content_block_stop" } },
];

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52987, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const chat = window.__HARNESS_CHATS__[1];
        if (sessionStorage.saved) Object.assign(chat, JSON.parse(sessionStorage.saved), JSON.parse(sessionStorage.changed || "{}"));
        sessionStorage.removeItem("changed");
        window.chatId = chat.id;
        window.calls = [];
        window.notices = [];
        window.woken = JSON.parse(sessionStorage.woken || "[]");
        window.runs = JSON.parse(sessionStorage.runs || "[]");
        window.wake = (fields = {}) => {
          window.woken = [{convId:chat.id,model:"claude-code",effort:"",permissionMode:"bypassPermissions",alterProfile:false,apiKey:false,...fields}];
          for (const handler of window.wakeHandlers) handler({event:"alter://claude-woke",id:1,payload:null});
        };
        window.wakeHandlers = [];
        const CHATS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "plugin:event|listen" && args.event === "alter://claude-woke") window.wakeHandlers.push(callbacks.get(args.handler));
        if (cmd === "save_conversations") for (const [id,data] of args.changed) if (id === window.chatId) sessionStorage.saved = data;
        if (cmd === "notify") window.notices.push(args.body);
        if (cmd === "claude_woken") return window.woken;
        if (cmd === "checkpoint_start") return new Promise((_, fail) => { window.failCheckpoint = () => fail("Folder not found"); });
        if (cmd === "local_runs") return window.runs;
        if (["agent_reply","claude_interrupt","claude_close","claude_follow_up","cancel_chat"].includes(cmd)) window.calls.push([cmd,args]);
        if (cmd === "claude_follow_up") return true;
        if (["claude_code","claude_wake","reattach_local_run"].includes(cmd)) {
          window.calls.push([cmd,{...args,onChunk:undefined}]);
          if (cmd !== "reattach_local_run") window.woken = [];
          const send = callbacks.get(args.onChunk.id);
          let index = 0;
          window.emit = (...events) => events.forEach(e => send({message:typeof e === "string" ? e : JSON.stringify(e),index:index++}));
          return new Promise(resolve => { window.finish = () => { window.emit("alter_stream_end"); resolve(true); }; });
        }
      `);
      await route.fulfill({ response, body });
    });
    const emit = (...events) => page.evaluate(list => window.emit(...list), events);
    const finish = () => page.evaluate(() => window.finish());
    const calls = name => page.evaluate(cmd => window.calls.filter(c => c[0] === cmd).map(c => c[1]), name);
    const called = (name, n = 1) => page.waitForFunction(([cmd, count]) => window.calls.filter(c => c[0] === cmd).length === count, [name, n]);
    const saved = () => page.evaluate(() => JSON.parse(sessionStorage.saved));
    const idle = () => page.waitForFunction(() => { const c = JSON.parse(sessionStorage.saved || "{}"); return c.messages && !c.activeRun; });
    const open = () => page.getByText("Weekly report draft", { exact: true }).first().click();
    const text = value => page.getByText(value, { exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await open();

    await box.fill("Check the build later.");
    await box.press("Enter");
    await called("claude_code");
    await emit(say("Scheduled."), { type: "result", result: "Scheduled." });
    await page.evaluate(() => window.wake());
    await finish();
    await called("claude_wake");
    await page.getByRole("button", { name: "Stop generating", exact: true }).waitFor();
    await emit(...bash("s1", "npm run build"), { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm run build" } } });
    await page.getByRole("button", { name: /^Allow/ }).first().click();
    await called("agent_reply");
    assert.equal((await calls("agent_reply"))[0].message.response.response.behavior, "allow");
    await box.fill("Include the time.");
    await page.getByRole("button", { name: "Send while running", exact: true }).click();
    await called("claude_follow_up");
    const [wake] = await calls("claude_wake");
    const [follow] = await calls("claude_follow_up");
    assert.equal(follow.runId, wake.runId);
    await emit({ type: "alter_follow_up", followUpId: follow.followUpId }, say("The build passed"), say(" in 4 s."));
    await text("The build passed in 4 s.").waitFor();
    await emit({ type: "result", result: "The build passed in 4 s." });
    await finish();
    await idle();
    const shown = (await saved()).messages.slice(-6).map(m => [m.role, m.content, !!m.woke]);
    assert.deepEqual(shown, [
      ["user", "Check the build later.", false], ["assistant", "Scheduled.", false],
      ["user", "Claude continued this chat by itself.", true], ["tool", "▸ Bash: npm run build", false],
      ["user", "Include the time.", false], ["assistant", "The build passed in 4 s.", false],
    ]);
    assert.equal(await text("Claude continued this chat by itself.").count(), 0);
    assert.equal((await calls("claude_code")).length, 1);
    console.log("live turn, approval and follow-up passed");

    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    await page.evaluate(() => { document.hasFocus = () => false; });
    await page.evaluate(() => window.wake());
    await called("claude_wake", 2);
    await emit(say("A half"));
    await page.waitForFunction(() => JSON.parse(sessionStorage.saved).activeRun);
    await page.evaluate(() => {
      const c = JSON.parse(sessionStorage.saved);
      sessionStorage.runs = JSON.stringify([{ convId: c.id, runId: c.activeRun.id, provider: "claude", status: "running", canAttach: true, alterProfile: false, startedAt: Date.now() - 60000 }]);
    });
    await page.reload();
    await called("reattach_local_run");
    await page.evaluate(() => { document.hasFocus = () => false; });
    assert.equal((await calls("claude_wake")).length, 0);
    await emit("alter_replay:" + JSON.stringify([say("A half")].map(e => JSON.stringify(e))), say(" and the rest."), { type: "result", result: "A half and the rest." });
    await finish();
    await page.waitForFunction(() => JSON.parse(sessionStorage.saved).messages.at(-1)?.content === "A half and the rest.");
    await idle();
    assert.equal((await saved()).messages.filter(m => m.content?.startsWith("A half")).length, 1);
    assert.equal((await saved()).unread, true);
    await page.waitForFunction(() => window.notices.some(body => /^Finished/.test(body)));
    console.log("reload during a turn in a closed chat passed");

    const chosen = await saved();
    for (const [connectionId, model] of [["conn-cc", "opus"], ["conn-api", "example-model"]]) {
      const start = (await saved()).messages.length;
      await page.evaluate(() => { sessionStorage.runs = "[]"; });
      await page.reload();
      await page.evaluate(() => window.wake());
      await called("claude_wake");
      await emit(say("Late"));
      await page.waitForFunction(() => JSON.parse(sessionStorage.saved).activeRun);
      await page.evaluate(fields => {
        const c = JSON.parse(sessionStorage.saved);
        sessionStorage.changed = JSON.stringify(fields);
        sessionStorage.runs = JSON.stringify([{ convId: c.id, runId: c.activeRun.id, provider: "claude", status: "running", canAttach: true, alterProfile: false, startedAt: Date.now() - 60000 }]);
      }, { connectionId, model });
      await page.reload();
      await called("reattach_local_run");
      await emit("alter_replay:" + JSON.stringify([JSON.stringify(say("Late"))]), say(" news."), { type: "result", result: "Late news." });
      await finish();
      await idle();
      const late = await saved();
      assert.deepEqual(late.messages.slice(start).map(m => m.content), ["Claude continued this chat by itself.", "Late news."]);
      assert.deepEqual([late.connectionId, late.model], [connectionId, model]);
    }
    await page.evaluate(({ connectionId, model }) => { sessionStorage.changed = JSON.stringify({ connectionId, model: model ?? null }); }, chosen);
    console.log("reload after the chat's model or connection was changed passed");

    await page.evaluate(() => { sessionStorage.runs = "[]"; sessionStorage.woken = JSON.stringify([{ convId: window.chatId, model: "claude-code", effort: "", permissionMode: "chat", alterProfile: false, apiKey: false }]); });
    await page.reload();
    await called("claude_wake");
    assert.equal((await saved()).activeRun?.mode ?? "chat", "chat");
    await emit({ type: "control_request", request_id: "p2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
    await called("agent_reply");
    assert.equal((await calls("agent_reply"))[0].message.response.response.behavior, "deny");
    const before = (await saved()).messages.length;
    await emit({ type: "result", result: "" });
    await finish();
    await idle();
    assert((await saved()).messages.length < before);
    assert(!(await saved()).messages.at(-1).woke);
    assert.equal((await saved()).messages.at(-1).content, "Late news.");
    console.log("woken before the window loaded, chat mode and an empty turn passed");

    await open();
    await box.fill("What is the total?");
    await box.press("Enter");
    await called("claude_code");
    await page.evaluate(() => window.wake());
    await emit(say("The job is done."), { type: "result", result: "The job is done." }, say("The total is 42."), { type: "result", result: "The total is 42." });
    await page.evaluate(() => { window.woken = []; });
    await finish();
    await idle();
    assert.equal((await saved()).messages.at(-1).content, "The job is done.\n\nThe total is 42.");
    assert.equal((await saved()).messages.filter(m => m.content === "What is the total?").length, 1);
    assert.equal((await calls("claude_wake")).length, 1);
    console.log("a message sent at the same moment passed");

    const old = text => ({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text }] } });
    const limit = "You've hit your 5-hour limit · resets 3pm";
    for (const [events, answer] of [
      [[old("API Error: 400"), { type: "result", is_error: true, result: "API Error: 400" }], "The sum is 7."],
      [[old(limit), { type: "result", result: limit }], "The sum is 8."],
      [[say("Checking."), { type: "result", is_error: true, result: "API Error: 400" }], "The sum is 9."],
    ]) {
      const turns = (await calls("claude_code")).length;
      await box.fill("What is the sum?");
      await box.press("Enter");
      await called("claude_code", turns + 1);
      await emit(...events);
      await page.waitForTimeout(100);
      await emit({ type: "user", isReplay: true, message: { role: "user", content: [{ type: "text", text: "What is the sum?" }] } });
      await emit(...bash("s2", "echo sum"), say(answer), { type: "result", result: answer });
      await finish();
      await idle();
      const shown = (await saved()).messages;
      assert.deepEqual(shown.slice(shown.findLastIndex(m => m.role === "user") + 1).map(m => m.content),
        [...(events[0].event ? ["Checking."] : []), "▸ Bash: echo sum", answer]);
      assert(!shown.at(-1).limitMessage);
    }
    console.log("a message sent after a failed turn that was not read yet passed");

    await page.evaluate(() => window.wake());
    await called("claude_wake", 2);
    await emit({ type: "result", is_error: true, result: "Provider unavailable." });
    await finish();
    await idle();
    assert((await saved()).messages.filter(m => m.role === "user" && !m.hidden).at(-1).failed.includes("Provider unavailable."));
    await page.getByText(/Provider unavailable/).first().waitFor();
    const failed = async () => (await saved()).messages.filter(m => m.failed).map(m => m.content);
    const bad = { type: "result", is_error: true, result: "Provider unavailable." };
    const good = [say("The server is ready."), { type: "result", result: "The server is ready." }];
    const wakeAgain = async (n, ...events) => {
      await page.evaluate(() => window.wake());
      await called("claude_wake", n);
      await emit(...events);
      await finish();
      await idle();
    };
    await wakeAgain(3, ...good);
    assert.deepEqual(await failed(), []);
    await box.fill("Write the summary.");
    await box.press("Enter");
    await called("claude_code", 5);
    await emit(bad);
    await finish();
    await idle();
    await wakeAgain(4, bad);
    await wakeAgain(5, ...good);
    assert.equal((await saved()).messages.at(-1).content, "The server is ready.");
    assert.deepEqual(await failed(), ["Write the summary."]);
    await page.evaluate(() => window.wake({ convId: "gone" }));
    await called("claude_close");
    assert.deepEqual(await calls("claude_close"), [{ convId: "gone" }]);
    console.log("a failed turn and a deleted chat passed");

    for (const stop of [false, true]) {
      await page.evaluate(() => {
        sessionStorage.saved = JSON.stringify({ ...JSON.parse(sessionStorage.saved), worktree: { repo: "/tmp/repo", branch: "report" }, folder: "/tmp/report" });
        sessionStorage.woken = "[]";
      });
      await page.reload();
      await open();
      const before = (await saved()).messages;
      await page.evaluate(() => window.wake());
      await page.waitForFunction(() => window.failCheckpoint);
      if (stop) await page.getByRole("button", { name: "Stop generating", exact: true }).click();
      await page.evaluate(() => window.failCheckpoint());
      await called("claude_wake");
      const [run] = await calls("claude_wake");
      if (stop) assert.deepEqual(await calls("cancel_chat"), [{ id: run.convId, runId: run.runId }]);
      else {
        await page.getByText("Could not get ready to undo this turn. Folder not found. This turn continues without it.", { exact: true }).waitFor();
        await emit(say("The folder is gone."), { type: "result", result: "The folder is gone." });
      }
      await finish();
      await idle();
      const added = (await saved()).messages.slice(before.length).map(m => m.content);
      assert.deepEqual(added, stop ? [] : ["Claude continued this chat by itself.", "The folder is gone."]);
      assert.deepEqual(await failed(), ["Write the summary."]);
      assert.equal((await calls("claude_wake")).length, 1);
    }
    assert.deepEqual(errors, []);
    console.log("a checkpoint that cannot start and a stop before the turn is read passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
