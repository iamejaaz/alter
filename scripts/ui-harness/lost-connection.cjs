const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52983, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  const lost = { type: "result", subtype: "success", is_error: true, result: "API Error: Unable to connect to API (ENOTFOUND)" };
  const init = { type: "system", subtype: "init", session_id: "session-lost" };
  const text = value => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: value } } });
  const done = [init, { type: "result", result: "Research complete." }];
  const scenarios = {
    back: [[init, lost], done],
    queue: [[init, lost], done, [init, { type: "result", result: "Queued task complete." }]],
    reload: [[init, lost], done],
    tries: [[init, lost], [init, lost], [init, lost], [init, lost]],
    progress: [[init, lost], [init, lost], [init, text("Step two is done."), lost], done],
    message: [[init, lost], done],
    limit: [[init, lost], [init, { type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 1, resetsAt: Date.parse("2026-12-16T20:10:00+05:30") / 1000 } } } },
      { type: "result", result: "You've hit your 5-hour limit · resets 8:10pm (Asia/Calcutta)" }]],
    remove: [[init, lost]],
    now: [[init, lost], done, [init, { type: "result", result: "Queued task complete." }]],
    closing: [[init, lost], done, [init, { type: "result", result: "Queued task complete." }]],
    paused: [[init, { type: "result", result: "First." }], [init, lost], done],
    watch: [[init, lost], done, [init, { type: "result", result: "Checks fixed." }]],
    server: [[init, { ...lost, result: "API Error: 500 Internal server error" }]],
  };
  try {
    await server.listen();
    browser = await chromium.launch();
    const run = async scenario => {
      const page = await browser.newPage({ timezoneId: "Asia/Calcutta" });
      const start = Date.parse("2026-12-16T15:10:00+05:30");
      let now = start;
      await page.clock.setFixedTime(start);
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const replay = { claude_code: scenarios[scenario].map(lines => lines.map((line, i) => [i === 2 ? 1200 : 2, JSON.stringify(line)])) };
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.calls = JSON.parse(sessionStorage.calls || "[]");
          window.checks = 0;
          window.online = false;
          if (!window.calls.length) localStorage.setItem("alter.scheduled", "[]");
          window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
          window.__HARNESS_REPLAY__.claude_code.splice(0, window.calls.length);
          if (${["queue", "now", "paused", "closing"].includes(scenario)} && !window.calls.length) window.__HARNESS_REPLAY__.claude_code[0][1][0] = new Promise(resolve => window.release = resolve);
          if (${scenario === "watch"}) {
            window.events = [];
            window.__HARNESS_CHATS__[1].prs = ["sample/app#17"];
            localStorage.setItem("alter.prWatch", JSON.stringify({ "sample/app#17": { chat: window.__HARNESS_CHATS__[1].id, autoFix: true } }));
            const timer = window.setTimeout;
            window.setTimeout = (fn, ms, ...args) => timer(fn, ms === 45000 ? 150 : ms, ...args);
          }
          if (${scenario === "closing"}) window.__HARNESS_CHATS__[1].folder = window.__HARNESS_CHATS__[0].folder ?? "/Users/you/demo";
          if (sessionStorage.savedChat) window.__HARNESS_CHATS__[1] = JSON.parse(sessionStorage.savedChat);
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "checkpoint_start" && ${scenario === "closing"}) return { id: "cp" + Math.random(), folder: args.folder };
          if (cmd === "checkpoint_finish" && ${scenario === "closing"} && !window.turnClosed) await new Promise(resolve => window.close = () => { window.turnClosed = true; resolve(); });
          if (cmd === "claude_reachable") { window.checks++; return window.online; }
          if (cmd === "pr_meta" && window.events) return args.refs.map(key => ({ key, number: 17, repo: "sample/app", branch: "test", headSha: "same",
            state: "OPEN", ci: "passing", ciPassed: 1, ciTotal: 1, additions: 1, deletions: 1, threads: 0, events: window.events }));
          if (cmd === "plugin:event|listen" && args.event === "alter://tick") window.tick = callbacks.get(args.handler);
          if (cmd === "save_conversations") for (const [id, data] of args.changed) if (id === window.__HARNESS_CHATS__[1].id) sessionStorage.savedChat = data;
          if (cmd === "claude_code") {
            window.calls.push({ prompt: args.prompt, sessionId: args.sessionId });
            sessionStorage.calls = JSON.stringify(window.calls);
          }
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      const open = () => page.getByText("Weekly report draft", { exact: true }).first().click();
      await open();
      const box = page.getByLabel("Message Alter", { exact: true });
      const send = async value => { await box.fill(value); await box.press("Enter"); };
      const calls = () => page.evaluate(() => window.calls);
      const plans = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.scheduled") || "[]"));
      const saved = () => page.evaluate(() => JSON.parse(sessionStorage.savedChat));
      const settled = n => page.waitForFunction(count => window.calls.length === count && !JSON.parse(sessionStorage.savedChat || "{\"activeRun\":1}").activeRun, n);
      const later = async (ms, online) => {
        now += ms;
        await page.clock.setFixedTime(now);
        await page.evaluate(value => { window.online = value; window.tick({ event: "alter://tick" }); }, online);
        await page.waitForTimeout(150);
      };
      const card = page.getByText(/Alter will continue when it is back/);
      await page.waitForFunction(() => window.__HARNESS_LOG__.includes("claude_models"));
      await send("Research this.");
      if (["queue", "now", "paused", "closing"].includes(scenario)) {
        await box.fill("Next task.");
        await page.getByRole("button", { name: "Send while running" }).click();
        await page.getByLabel("Remove queued message").waitFor();
        if (scenario === "paused") await page.getByRole("button", { name: "Stop generating" }).click();
        await page.evaluate(() => window.release());
      }
      if (scenario === "closing") {
        await card.waitFor();
        await page.evaluate(() => { for (let i = 0; i < 3; i++) window.tick({ event: "alter://tick" }); });
        await page.waitForTimeout(300);
        assert.ok(await page.evaluate(() => typeof window.close === "function" && !window.turnClosed), "the turn was already closed");
        assert.equal((await plans()).length, 1, "cancelled while the turn was closing");
        await page.evaluate(() => window.close());
      }
      await settled(1);
      if (scenario === "paused") {
        assert.equal((await saved()).queueHeld, "stopped");
        await send("Research this too.");
        await settled(2);
      }
      const before = (await calls()).length;
      if (scenario === "server") {
        await later(3600000, true);
        assert.deepEqual([await plans(), await page.evaluate(() => window.checks), (await calls()).length], [[], 0, 1]);
      } else {
        await card.waitFor();
        const [plan] = await plans();
        assert.equal(plan.at, start + 60000);
        assert.equal(plan.resume.lost, 1);
        if (process.env.ALTER_LOST_SHOT && scenario === "back") await page.waitForTimeout(500).then(() => page.screenshot({ path: process.env.ALTER_LOST_SHOT }));
        await later(59000, true);
        assert.equal(await page.evaluate(() => window.checks), 0);
        assert.equal((await calls()).length, before);
        if (scenario === "watch") {
          await page.evaluate(() => { window.events = ["failed-check"]; });
          await page.waitForFunction(() => JSON.parse(sessionStorage.savedChat).queue?.some(q => q.autoFixPr));
          await page.waitForTimeout(400);
          assert.equal((await calls()).length, 1, "Auto-fix ran before the task");
          await card.waitFor();
        }
        if (scenario === "reload") {
          await page.reload();
          await open();
          await card.waitFor();
        }
        if (scenario === "message") await send("Change the task.");
        if (scenario === "remove") await page.getByLabel("Remove scheduled message").click();
        if (scenario === "now") {
          await page.getByRole("button", { name: "Send now", exact: true }).click();
          await settled(3);
          await page.waitForFunction(() => {
            const chat = JSON.parse(sessionStorage.savedChat);
            return !chat.queueHeld && !chat.queue?.length && chat.messages.at(-1).content === "Queued task complete.";
          });
        } else if (scenario === "message" || scenario === "remove") {
          await card.waitFor({ state: "hidden" });
          await later(3600000, true);
          assert.equal((await calls()).length, scenario === "message" ? 2 : 1);
          assert.deepEqual(await plans(), []);
        } else {
          await later(1000, false);
          await later(7200000, false);
          assert.ok(await page.evaluate(() => window.checks) >= 2);
          assert.equal((await calls()).length, before, "sent while Claude could not be reached");
          await later(61000, true);
          await settled(["queue", "watch", "closing"].includes(scenario) ? 3 : before + 1);
          await later(1000, true);
        }
        if (scenario === "watch") assert.deepEqual((await saved()).messages.filter(m => m.role === "assistant").slice(-2).map(m => m.content), ["Research complete.", "Checks fixed."]);
        if (scenario === "paused") {
          assert.equal((await saved()).queueHeld, "stopped");
          assert.equal((await saved()).queue.length, 1);
        }
        if (scenario === "limit") {
          const [next] = await plans();
          assert.equal(next.at, Date.parse("2026-12-16T20:10:05+05:30"));
          assert.equal(next.resume.lost, undefined);
        }
        if (scenario === "tries" || scenario === "progress") {
          assert.equal((await plans())[0].at - now, 299000);
          await later(299000, true);
          await settled(3);
          if (scenario === "tries") {
            assert.equal((await plans())[0].at - now, 900000);
            await later(900000, true);
            await settled(4);
            await later(86000000, true);
            assert.deepEqual(await plans(), []);
            await page.getByRole("button", { name: /^(Resume|Retry)$/ }).first().waitFor();
          } else {
            assert.equal((await plans())[0].at - now, 60000);
            await later(60000, true);
            await settled(4);
          }
          assert.equal((await calls()).length, 4);
        }
        if (["back", "reload", "queue", "closing", "progress"].includes(scenario)) {
          const chat = await saved();
          assert.deepEqual(await plans(), []);
          assert.ok(!chat.queueHeld && !chat.queue?.length);
          assert.equal((await calls())[1].sessionId, "session-lost");
          assert.ok((await calls())[1].prompt.includes("Continue from where you stopped."));
          assert.equal(chat.messages.filter(m => m.content === "Research this.").length, 1);
          await page.getByText("Continued after the connection came back").first().waitFor();
          assert.equal(chat.messages.at(-1).content, ["queue", "closing"].includes(scenario) ? "Queued task complete." : "Research complete.");
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
      return `${scenario} passed`;
    };
    const names = Object.keys(scenarios).filter(name => !process.env.ALTER_ONLY || process.env.ALTER_ONLY.split(",").includes(name));
    const results = await Promise.allSettled(names.map(run));
    results.forEach((r, i) => console.log(r.status === "fulfilled" ? r.value : `${names[i]} FAILED ${r.reason?.stack}`));
    assert.ok(results.every(r => r.status === "fulfilled"));
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(() => process.exit(1));
