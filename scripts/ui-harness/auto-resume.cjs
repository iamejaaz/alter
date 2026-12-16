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
    for (const scenario of ["claude", "codex", "cancel", "switch", "manual", "wake", "expired", "mode", "second-limit"]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const codex = scenario === "codex";
      const cmd = codex ? "codex_chat" : "claude_code";
      const entry = data => [2, JSON.stringify(data)];
      const resetsAt = Math.floor(Date.now() / 1000) + 600;
      const capped = codex ? [
        entry({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex", primary: { windowDurationMins: 300, usedPercent: 100, resetsAt } } } }),
        entry({ method: "turn/completed", params: { turn: { status: "failed", error: { message: "You've hit your usage limit." } } } }),
      ] : [
        entry({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 1, resetsAt } } } }),
        entry({ type: "result", result: "You've hit your 5-hour limit · resets 3:20pm (Asia/Calcutta)" }),
      ];
      const success = codex ? [
        entry({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "Research complete." } }),
        entry({ method: "turn/completed", params: { turn: { status: "completed" } } }),
      ] : [entry({ type: "result", result: "Research complete." })];
      const checkCompaction = scenario === "claude" || codex;
      if (checkCompaction) {
        const phase = start => codex
          ? { method: start ? "item/started" : "item/completed", params: { item: { type: "contextCompaction", id: "summary" } } }
          : start ? { type: "system", subtype: "status", status: "compacting" } : { type: "system", subtype: "compact_boundary" };
        capped.unshift(entry(phase(true)), [1500, JSON.stringify(phase(false))]);
      }
      const replay = { [cmd]: [capped, scenario === "second-limit" ? capped.map(([ms,line]) => [ms,line.replace(String(resetsAt), String(resetsAt+900))]) : success] };
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          localStorage.removeItem("alter.scheduled");
          window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          if (${codex}) Object.assign(window.__HARNESS_CHATS__[1], {connectionId:"cx",model:"codex"});
          const CHATS =`);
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
      const indicator = page.getByRole("status").filter({ hasText: "Compacting context" });
      if (checkCompaction) await indicator.waitFor();
      const planned = page.getByText(/Alter will try once/);
      await planned.waitFor();
      assert.equal(await indicator.count(), 0);
      if (scenario === "cancel") await page.getByLabel("Remove scheduled message").click();
      if (scenario === "manual") await send("Change the task.");
      if (scenario === "switch") {
        await page.getByRole("button", {name:"Model and reasoning"}).click();
        await page.getByRole("combobox", {name:"Connection",exact:true}).click();
        await page.getByRole("option", {name:"Codex",exact:true}).click();
      }
      if (["switch", "manual", "cancel"].includes(scenario)) await planned.waitFor({state:"hidden"});
      await go("Fix the login redirect");
      const changeMode = async name => {
        await page.getByLabel("How Alter uses tools / permissions").click();
        await page.getByRole("option", { name, exact:true }).click();
      };
      if (scenario === "mode") await changeMode("Ask first");
      await box.fill("Keep this draft.");
      await page.evaluate(ms => {
        const now = Date.now;
        Date.now = () => now() + ms;
      }, scenario === "expired" ? 90000000 : scenario === "wake" ? 7200000 : 640000);
      if (scenario === "mode") {
        await go("Weekly report draft");
        await page.getByText(/Resume paused/).waitFor();
        await page.waitForTimeout(5500);
        assert.equal(await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>k==="claude_code").length),1);
        await changeMode("Auto");
        await go("Fix the login redirect");
      }
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.scheduled") || "[]").length === 0);
      const expected = ["cancel","switch","expired"].includes(scenario) ? 1 : 2;
      await page.waitForFunction(([key,n]) => window.__HARNESS_LOG__.filter(k=>k===key).length === n,[cmd,expected]);
      assert.equal(await box.inputValue(),"Keep this draft.");
      await go("Weekly report draft");
      if (["claude","codex","manual","wake","mode"].includes(scenario)) await go("Research complete.");
      if (scenario === "second-limit") await page.getByRole("button",{name:"Resume task",exact:true}).waitFor();
      assert.equal(await planned.count(),0);
      assert.equal(await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>["codex_chat","claude_code"].includes(k)).length),expected);
      assert.deepEqual(errors,[]);
      console.log(scenario, "passed");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
