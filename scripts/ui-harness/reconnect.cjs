const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52972, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const scenario of ["claude", "codex", "restart", "retry", "approval", "finished", "stopped", "profile", "stale"]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.setDefaultTimeout(9000);
      const codex = scenario === "codex";
      const attach = ["claude","codex"].includes(scenario);
      const run = {
        convId:"chat-2", runId:scenario === "stale" ? "different" : "r1",
        provider:codex ? "codex" : "claude", startedAt:Date.now()-50000,
        canAttach:attach || ["stale","profile"].includes(scenario), alterProfile:scenario === "profile",
        status:scenario === "stopped" ? "stopped" : scenario === "finished" ? "completed" : attach ? "running" : "interrupted",
      };
      const result = codex ? [
        { method:"item/agentMessage/delta", params:{itemId:"m",delta:"Original job finished."}},
        { method:"turn/completed", params:{turn:{status:"completed"}}},
      ] : [{type:"result",result:"Original job finished."}];
      const events = result.map(line => [20, JSON.stringify(line)]);
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const config = JSON.parse(localStorage.getItem("alter.settings"));
          config.connections.push({id:"cx",baseUrl:"codex://local",name:"Codex",model:"codex",apiKey:""});
          config.mode = ${codex ? '"chat"' : '"auto"'};
          localStorage.setItem("alter.settings",JSON.stringify(config));
          localStorage.setItem("alter.inflight",'["chat-2"]');
          const chat = window.__HARNESS_CHATS__[1];
          if (${codex}) Object.assign(chat,{connectionId:"cx",model:"codex"});
          chat.messages = [{role:"user",content:"Check the report.",createdAt:123},{role:"assistant",content:"Partial result."}];
          chat.activeRun = {id:"r1",start:0,mode:"auto",connection:chat.connectionId,model:chat.model,
            retry:${scenario === "retry"},waiting:${scenario === "approval"}};
          chat.taskSnapshot = {runId:"r1",tasks:[{id:"t1",desc:"Check the totals",status:"running",type:"agent"}]};
          window.__HARNESS_REPLAY__ = {static:{local_runs:[${JSON.stringify(run)}]},claude_code:[${JSON.stringify(events)}],reattach_local_run:[${JSON.stringify(events)}]};
          const CHATS =`).replace("const answers = {", 'const answers = { reattach_local_run: a => replay("reattach_local_run",a),');
        await route.fulfill({response,body});
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Weekly report draft",{exact:true}).first().click();
      if (attach || scenario === "restart") {
        await page.getByText("Original job finished.",{exact:true}).waitFor();
        if (attach) assert.equal(await page.getByText("Partial result.",{exact:true}).count(),0);
      } else {
        if (scenario !== "stopped") await page.getByText(/previous run ended/).waitFor();
        await page.getByRole("button",{name:"Background tasks",exact:true}).click();
        await page.getByRole("heading",{name:/Stopped/}).waitFor();
      }
      const commands = await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>["reattach_local_run","codex_chat","claude_code"].includes(k)));
      assert.deepEqual(commands,attach ? ["reattach_local_run"] : scenario === "restart" ? ["claude_code"] : []);
      assert.deepEqual(errors,[]);
      console.log(scenario,"passed");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
