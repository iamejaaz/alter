const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52976, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const scenario of ["checking", "responsive", "unanswered", "ended", "codex", "unrelated", "quiet", "command", "progress", "task", "approval"]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(5000);
      const start = Date.now();
      await page.clock.setFixedTime(start);
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          window.__HARNESS_FOLLOW_UP__ = { runs: [] };
          const done = new Promise(resolve => window.finish = resolve);
          window.__HARNESS_REPLAY__ = {
            claude_code: [[[done, JSON.stringify({ type: "result", result: "Done" })]]],
            codex_chat: [[[done, JSON.stringify({ method:"turn/completed",params:{turn:{status:"completed"}} })]]],
          };
          if (${scenario === "codex"}) {
            const config = JSON.parse(localStorage.getItem("alter.settings"));
            config.connections.push({ id:"cx",baseUrl:"codex://local",name:"Codex",model:"codex",apiKey:"" });
            localStorage.setItem("alter.settings", JSON.stringify(config));
            Object.assign(window.__HARNESS_CHATS__[1], { connectionId:"cx",model:"codex" });
          }
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "local_runs") {
            const run = window.__HARNESS_FOLLOW_UP__.runs[0];
            return run ? [{convId:run.convId, runId:${scenario === "unrelated"} ? "old" : run.runId, probe:${JSON.stringify(scenario)}, status:${JSON.stringify(["quiet", "command", "checking", "responsive", "unanswered"].includes(scenario) ? "running" : "failed")} }] : [];
          }
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      const box = page.getByLabel("Message Alter", { exact: true });
      await box.fill("Check the draft.");
      await box.press("Enter");
      await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 1);
      const emit = event => page.evaluate(event => window.__HARNESS_FOLLOW_UP__.emit(event), event);
      const calls = () => page.evaluate(() => window.__HARNESS_LOG__.filter(k => k === "local_runs").length);
      const baseline = await calls();
      const thinking = {type:"stream_event",event:{type:"content_block_delta",delta:{type:"thinking_delta",thinking:"Reviewing"}}};
      if (scenario === "command") {
        await emit({type:"stream_event",event:{type:"content_block_start",content_block:{type:"tool_use",name:"Bash"}}});
        await emit({type:"stream_event",event:{type:"content_block_stop"}});
        await page.getByRole("status").filter({hasText:"Running a command"}).first().waitFor();
      }
      if (scenario === "task") await emit({type:"system",subtype:"task_started",task_id:"x",task_type:"local_agent",description:"Research in progress"});
      if (scenario === "approval") await emit({type:"control_request",request_id:"p",request:{subtype:"can_use_tool",tool_name:"Bash",input:{command:"echo test"}}});
      if (scenario === "progress") {
        await page.clock.setFixedTime(start + 14 * 60000);
        await emit(thinking);
      }
      await page.clock.setFixedTime(start + 16 * 60000);
      await page.getByText(/16m 00s/).first().waitFor();
      const problem = page.getByText(/Run ended|Couldn't confirm/).first();
      if (["progress","task","approval"].includes(scenario)) {
        assert.equal(await calls(), baseline);
        assert.equal(await problem.count(), 0);
      } else {
        const checks = { checking: /Checking whether/, responsive: /provider answered/, unanswered: /No response to the status check/ };
        if (checks[scenario]) {
          await page.getByText(checks[scenario]).waitFor();
          await emit(thinking);
          await page.getByText(checks[scenario]).waitFor({state:"detached"});
        } else if (scenario === "quiet" || scenario === "command") {
          assert.equal(await problem.count(), 0);
          await page.getByRole("button", {name:"Check status"}).click();
          await page.getByText(/local run is still open/).waitFor();
        } else {
          await problem.waitFor();
          if (scenario === "unrelated") assert.match(await problem.textContent(), /Couldn't confirm/);
        }
        assert.ok(await calls() > baseline);
        if (scenario === "ended") {
          await emit(thinking);
          await problem.waitFor({state:"detached"});
        }
      }
      assert.equal(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.length), 1);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(scenario, "passed");
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
