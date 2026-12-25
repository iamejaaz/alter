const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52971, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const scenario of [
      "follow-reload", "follow-change-reload", "follow",
      "claude-delay", "codex-delay", "claude-delay-again",
      "claude-rejected", "claude", "codex", "claude-reload", "codex-reload", "claude-text", "claude-partial", "claude-weekly", "codex-no-reset",
      "cancel", "switch", "manual", "send-now", "wake", "expired", "mode", "second-limit", "nearby",
      "queue-reload", "stop-reload", "profile-reload", "codex-profile-reload",
      "claude-weekly-reload", "codex-weekly", "claude-weekly-ends", "claude-off",
    ].filter(name => !process.env.ALTER_ONLY || process.env.ALTER_ONLY.split(",").includes(name))) {
      const page = await browser.newPage({ timezoneId: "Asia/Calcutta" });
      const start = Date.parse("2026-12-16T15:10:00+05:30");
      await page.clock.setFixedTime(start);
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const codex = scenario.startsWith("codex");
      const reload = scenario.endsWith("-reload");
      const follow = scenario.startsWith("follow");
      const queued = scenario === "queue-reload" || scenario === "stop-reload";
      const changeProfile = scenario.endsWith("profile-reload");
      const cmd = codex ? "codex_chat" : "claude_code";
      const entry = data => [2, JSON.stringify(data)];
      const weekly = scenario.includes("-weekly-") || scenario === "codex-weekly";
      const resetsAt = start / 1000 + (weekly ? 3 * 86400 : 600);
      const reminder = { id: "nearby", convId: "chat-2", text: "Unrelated reminder", at: resetsAt * 1000 + 65000 };
      const sessionId = "session-" + scenario;
      const capped = codex ? [
        entry({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex", primary: { windowDurationMins: 300, usedPercent: 100, resetsAt } } } }),
        entry({ method: "turn/completed", params: { turn: { status: "failed", error: { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded" } } } }),
      ] : [
        entry({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 1, resetsAt } } } }),
        entry({ type: "result", result: "You've hit your 5-hour limit · resets 3:20pm (Asia/Calcutta)" }),
      ];
      if (scenario === "claude-rejected") capped.splice(0, 2,
        entry({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt } }),
        entry({ type: "result", result: "You've hit your usage limit." }));
      if (scenario === "claude-text") capped.splice(0, 2,
        entry({ type: "result", subtype: "error_during_execution", is_error: true,
          result: "You've hit your 5-hour limit • resets 3:20pm (Asia/Calcutta)" }));
      if (scenario === "claude-partial") capped.unshift(
        entry({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Checkpoint reached." } } }));
      if (scenario.startsWith("claude-weekly")) capped.splice(0, 2,
        entry({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt,
          unifiedWindows: { five_hour: { utilization: 1, resetsAt } } } }),
        entry({ type: "result", is_error: true, result: "You've hit your usage limit." }));
      if (scenario === "codex-weekly") capped[0] = entry({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex", primary: { windowDurationMins: 10080, usedPercent: 100, resetsAt } } } });
      if (scenario === "codex-no-reset") capped.shift();
      if (reload) capped.unshift(entry(codex ? { type: "alter_thread", thread_id: sessionId }
        : { type: "system", subtype: "init", session_id: sessionId }));
      const success = codex ? [
        entry({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "Research complete." } }),
        entry({ method: "turn/completed", params: { turn: { status: "completed" } } }),
      ] : [entry({ type: "result", result: "Research complete." })];
      const checkCompaction = scenario === "claude" || scenario === "codex";
      if (checkCompaction) {
        const phase = start => codex
          ? { method: start ? "item/started" : "item/completed", params: { item: { type: "contextCompaction", id: "summary" } } }
          : start ? { type: "system", subtype: "status", status: "compacting" } : { type: "system", subtype: "compact_boundary" };
        capped.unshift(entry(phase(true)), [1500, JSON.stringify(phase(false))]);
      }
      const replay = { [cmd]: [capped, scenario === "second-limit" ? capped.map(([ms,line]) => [ms,line.replace(String(resetsAt), String(resetsAt+900))]) : success] };
      if (scenario.includes("-delay")) {
        const delayed = seconds => capped.map(([ms, line]) => [ms, line.replace(String(resetsAt), String(resetsAt + seconds))]);
        replay[cmd] = [capped, delayed(90), scenario.endsWith("-again") ? delayed(175) : success];
      }
      if (queued) replay[cmd].push([entry({ type: "result", result: "Queued task complete." })]);
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.calls = JSON.parse(sessionStorage.calls || "[]");
          if (!window.calls.length) localStorage.setItem("alter.scheduled", JSON.stringify(${scenario === "nearby" ? JSON.stringify([reminder]) : "[]"}));
          window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
          window.__HARNESS_REPLAY__["${cmd}"].splice(0, window.calls.length);
          if (${queued || follow} && !window.calls.length) {
            window.__HARNESS_REPLAY__["${cmd}"][0][1][0] = new Promise(resolve => window.release = resolve);
          }
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          if (!settings.connections.some(c => c.id === "cx")) settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
          if (${changeProfile} && sessionStorage.savedChat) {
            const { connectionId } = JSON.parse(sessionStorage.savedChat);
            settings.connections.find(c => c.id === connectionId).alterProfile = true;
          }
          if (!window.calls.length) settings.resumeAfterLimit = ${weekly ? `"all"` : scenario === "claude-off" ? `"off"` : "undefined"};
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          if (${codex}) Object.assign(window.__HARNESS_CHATS__[1], {connectionId:"cx",model:"codex"});
          if (sessionStorage.savedChat) window.__HARNESS_CHATS__[1] = JSON.parse(sessionStorage.savedChat);
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "claude_follow_up" && ${follow}) return true;
          if (cmd === "plugin:event|listen" && args.event === "alter://tick") window.tick = callbacks.get(args.handler);
          if (cmd === "save_conversations") {
            for (const [id, data] of args.changed) if (id === window.__HARNESS_CHATS__[1].id) sessionStorage.savedChat = data;
          }
          if (cmd === "claude_code" || cmd === "codex_chat") {
            const { convId, runId, prompt, sessionId, model, permissionMode } = args;
            window.calls.push({ cmd, convId, runId, prompt, sessionId, model, permissionMode, at: Date.now() });
            sessionStorage.calls = JSON.stringify(window.calls);
          }
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      const go = title => page.getByText(title, {exact:true}).first().click();
      await go("Weekly report draft");
      const box = page.getByLabel("Message Alter", {exact:true});
      const send = async text => { await box.fill(text); await box.press("Enter"); };
      await page.waitForFunction(() => window.__HARNESS_LOG__.includes("claude_models"));
      await page.getByRole("button", {name:"Model and reasoning"}).filter({hasText:codex ? /codex/i : /claude/i}).waitFor();
      await send("Research this.");
      const instruction = "Check navigation too.";
      if (follow) {
        await box.fill(instruction);
        await page.getByRole("button", { name: "Send while running" }).click();
        await page.getByText(/Waiting for Claude to read/).waitFor();
        await page.evaluate(() => window.release());
        await page.getByText(/Delivery unconfirmed/).first().waitFor();
      }
      if (queued) {
        await box.fill("Next task.");
        await page.getByRole("button", { name: "Send while running" }).click();
        await page.getByLabel("Remove queued message").waitFor();
        if (scenario === "stop-reload") await page.getByRole("button", { name: "Stop generating" }).click();
        await page.evaluate(() => window.release());
      }
      const indicator = page.getByRole("status").filter({ hasText: "Compacting context" });
      if (checkCompaction) await indicator.waitFor();
      const planned = page.getByText(/Alter will try once/);
      const saved = () => page.evaluate(() => JSON.parse(sessionStorage.savedChat));
      const scheduled = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.scheduled") || "[]"));
      const requests = () => page.evaluate(() => window.calls);
      const tickAt = async (at, times = 1) => {
        await page.clock.setFixedTime(at);
        await page.evaluate(n => {
          for (let i = 0; i < n; i++) window.tick({ event: "alter://tick" });
        }, times);
      };
      await page.waitForFunction(() => {
        const chat = JSON.parse(sessionStorage.savedChat || "null");
        return chat && !chat.activeRun && chat.messages.some(m => m.content === "Research this.");
      });
      if (queued) {
        assert.equal((await saved()).queueHeld, scenario === "stop-reload" ? "stopped" : "limit");
        assert.deepEqual((await saved()).queue.map(q => q.text), ["Next task."]);
      }
      if (scenario === "stop-reload") {
        await page.reload();
        await go("Weekly report draft");
        await tickAt(start + 21600000);
        const resumeQueue = page.getByRole("button", { name: "Resume queue" });
        await resumeQueue.waitFor();
        assert.equal((await requests()).length, 1);
        assert.deepEqual(await scheduled(), []);
        await resumeQueue.click();
        await go("Research complete.");
        const calls = await requests();
        assert.equal(calls.length, 2);
        assert.ok(calls[1].prompt.includes("Next task."));
        assert.deepEqual(errors, []);
        await page.close();
        console.log(scenario, "passed");
        continue;
      }
      if (scenario === "codex-no-reset" || scenario === "claude-weekly" || scenario === "claude-off") {
        assert.deepEqual(await scheduled(), []);
        await page.getByRole("button", { name: /^Continue / }).waitFor({ state: scenario === "codex-no-reset" ? "detached" : "visible" });
        await tickAt(start + 21600000);
        assert.equal((await requests()).length, 1);
        assert.equal(await planned.count(), 0);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(scenario, "passed");
        continue;
      }
      await planned.waitFor();
      if (scenario === "claude-partial") assert.match((await saved()).messages.at(-1).content, /Checkpoint reached\.[\s\S]+5-hour limit/);
      const [plan] = await scheduled();
      if (scenario === "nearby") {
        assert.equal(plan.convId, reminder.convId);
        assert.equal(plan.at, reminder.at - 60000);
      }
      const original = (await saved()).messages.find(m => m.content === "Research this.");
      assert.equal(plan.resume.userAt, original.createdAt);
      assert.equal(plan.convId, (await requests())[0].convId);
      assert.ok(plan.at >= resetsAt * 1000 && plan.at <= resetsAt * 1000 + 60000);
      if (scenario === "claude-weekly-ends") {
        if (process.env.ALTER_RESUME_SHOT) await page.waitForTimeout(500).then(() => page.screenshot({ path: process.env.ALTER_RESUME_SHOT }));
        await page.getByRole("button", { name: "Settings", exact: true }).first().click();
        await page.getByRole("combobox", { name: "Continue after a usage limit" }).click();
        await page.getByRole("option", { name: "5-hour limit", exact: true }).click();
        await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).resumeAfterLimit === "session");
        await page.waitForTimeout(500);
        await tickAt(plan.at);
        await page.waitForFunction(() => localStorage.getItem("alter.scheduled") === "[]");
        assert.equal((await requests()).length, 1);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(scenario, "passed");
        continue;
      }
      if (scenario === "follow-change-reload") {
        await page.evaluate(() => {
          const chat = JSON.parse(sessionStorage.savedChat);
          chat.followUps[0].id = "different";
          sessionStorage.savedChat = JSON.stringify(chat);
        });
        await page.reload();
        await go("Weekly report draft");
        await tickAt(plan.at);
        await page.getByText(/Automatic retry cancelled/).first().waitFor();
        assert.equal((await requests()).length, 1);
        assert.deepEqual(await scheduled(), []);
        assert.deepEqual(errors, []);
        await page.close();
        console.log(scenario, "passed");
        continue;
      }
      if (reload) {
        await page.reload();
        await go("Weekly report draft");
        if (!changeProfile) await planned.waitFor();
        if (queued) await page.getByText(/Paused at usage limit/).waitFor();
      }
      await tickAt(plan.at - 1);
      assert.equal((await requests()).length, 1);
      if (follow) {
        await planned.or(page.getByText(/Automatic retry cancelled/)).first().waitFor();
        assert.equal((await scheduled()).length, 1, "pending follow-up cancelled retry");
      }
      assert.equal(await indicator.count(), 0);
      if (scenario === "cancel") await page.getByLabel("Remove scheduled message").click();
      if (scenario === "manual") await send("Change the task.");
      if (scenario === "send-now") await page.getByRole("button", {name:"Send now",exact:true}).click();
      if (scenario === "switch") {
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId), "conn-cc");
        await page.getByRole("button", {name:"Model and reasoning"}).click();
        await page.getByRole("combobox", {name:"Connection",exact:true}).click();
        await page.getByRole("option", {name:"Codex",exact:true}).click();
        await page.getByText(/Switching cancels this chat/).waitFor();
        assert.equal((await scheduled()).length, 1);
        await page.getByRole("button", { name: "Switch connection", exact: true }).click();
      }
      if (["switch", "manual", "cancel"].includes(scenario)) await planned.waitFor({state:"hidden"});
      await go("Fix the login redirect");
      const changeMode = async name => {
        await page.getByLabel("How Alter uses tools / permissions").click();
        await page.getByRole("option", { name, exact:true }).click();
      };
      if (scenario === "mode") {
        await go("Weekly report draft");
        await changeMode("Ask first");
        await go("Fix the login redirect");
      }
      await box.fill("Keep this draft.");
      const due = scenario === "expired" ? start + 90000000 : scenario === "wake" ? start + 7200000 : plan.at;
      await tickAt(due, reload ? 2 : 1);
      if (scenario.includes("-delay")) {
        await page.waitForFunction(at => JSON.parse(localStorage.getItem("alter.scheduled") || "[]").some(x => x.resume && x.at > at), plan.at, { timeout: 4000 });
        const [changed] = await scheduled();
        assert.equal(changed.at, (resetsAt + 90) * 1000 + 5000);
        await tickAt(changed.at - 1);
        assert.equal((await requests()).length, 2);
        await tickAt(changed.at, 2);
        await go("Weekly report draft");
        if (scenario.endsWith("-again")) await page.getByRole("button", { name: "Resume task", exact: true }).waitFor();
        else await go("Research complete.");
        assert.deepEqual(await scheduled(), []);
        assert.equal((await requests()).length, 3);
        assert.deepEqual(errors, []);
        console.log(scenario, "passed");
        await page.close();
        continue;
      }
      if (scenario === "mode") {
        await go("Weekly report draft");
        await page.getByText(/Resume paused/).waitFor();
        await tickAt(plan.at + 5000);
        assert.equal(await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>k==="claude_code").length),1);
        await changeMode("Auto");
        await tickAt(plan.at + 10000);
        await go("Fix the login redirect");
      }
      await page.waitForFunction(() => !JSON.parse(localStorage.getItem("alter.scheduled") || "[]").some(item => item.resume));
      const expected = changeProfile || ["cancel","switch","expired"].includes(scenario) ? 1 : queued ? 3 : 2;
      await page.waitForFunction(n => window.calls.length >= n, expected);
      assert.equal(await box.inputValue(),"Keep this draft.");
      await go("Weekly report draft");
      if (changeProfile || scenario === "expired" || scenario === "switch") await page.getByText(/Automatic retry cancelled/).first().waitFor();
      if (expected > 1 && scenario !== "second-limit") {
        const last = queued ? "Queued task complete." : "Research complete.";
        await go(last);
        await page.waitForFunction(text => JSON.parse(sessionStorage.savedChat).messages.at(-1)?.content === text, last);
        if (queued) {
          const chat = await saved();
          assert.ok(!chat.queueHeld && !chat.queue?.length);
          assert.deepEqual(chat.messages.slice(-3).map(m => m.content), ["Research complete.", "Next task.", last]);
        }
      }
      if (scenario === "second-limit") await page.getByRole("button",{name:"Resume task",exact:true}).waitFor();
      assert.equal(await planned.count(),0);
      if (reload && !changeProfile) {
        await page.reload();
        await go("Weekly report draft");
        await page.getByText("Research complete.", { exact: true }).waitFor();
      }
      await tickAt(scenario === "nearby" ? plan.at + 15000 : due + 9000000);
      assert.deepEqual(await scheduled(), scenario === "nearby" ? [reminder] : []);
      const calls = await requests();
      assert.equal(calls.length, expected);
      if (scenario === "manual") assert.ok(!(await saved()).messages.some(m => m.resume));
      if (expected > 1 && scenario !== "manual") {
        const [first, retry] = calls;
        assert.equal(retry.cmd, cmd);
        assert.equal(retry.convId, first.convId);
        assert.notEqual(retry.runId, first.runId);
        assert.equal(retry.model, first.model);
        assert.equal(retry.permissionMode, first.permissionMode);
        if (scenario === "send-now") assert.equal(retry.at, plan.at - 1);
        else assert.ok(retry.at >= plan.at);
        assert.ok(retry.prompt.includes(plan.text));
        if (follow) {
          assert.ok(!retry.prompt.includes(instruction));
          assert.deepEqual((await saved()).followUps.map(m => m.text), [instruction]);
          await page.getByText(instruction, { exact: true }).waitFor();
        }
        if (reload) assert.equal(retry.sessionId, sessionId);
        else assert.ok(retry.prompt.includes("Research this."), scenario + " lost the original request");
        if (scenario !== "second-limit") {
          const resumes = (await saved()).messages.filter(m => m.role === "user" && m.resume);
          const source = scenario === "send-now" ? "manual" : "automatic";
          assert.deepEqual(resumes.map(m => m.resume), [{ source, scheduledAt: plan.at, userAt: original.createdAt }]);
        }
      }
      assert.deepEqual(errors,[]);
      console.log(scenario, "passed");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
