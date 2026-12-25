const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54323, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const scenario of ["restart", "compact", "lateSummary", "handoff", "success"]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.setDefaultTimeout(7000);
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const chat = window.__HARNESS_CHATS__[1];
          chat.messages = [{role:"user",content:"Check the report.",createdAt:123},{role:"assistant",content:"Partial result."}];
          const scenario = "${scenario}";
          const runs = [];
          if (scenario === "restart") {
            localStorage.setItem("alter.inflight",'["chat-2"]');
            chat.activeRun = {id:"r1",start:0,mode:"auto",connection:chat.connectionId,model:chat.model};
            chat.queue = [{text:"Queued request"}];
            runs.push({convId:chat.id,runId:"r1",provider:"claude",canAttach:false,status:"interrupted",alterProfile:false});
          }
          const wait = new Promise(resolve => window.finish = resolve);
          window.__HARNESS_REPLAY__ = {static:{local_runs:runs}, claude_code:[[
            [scenario === "compact" ? wait : 20, JSON.stringify(scenario === "handoff"
              ? {type:"result",is_error:true,result:"Child request failed."}
              : {type:"result",result:"Final reply."})],
          ]]};
          window.prompts = [];
          window.summaries = 0;
          window.saved = {};
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "claude_code") window.prompts.push(args.prompt);
          if (cmd === "save_conversations") for (const [id,data] of args.changed) window.saved[id] = JSON.parse(data);
          if (cmd === "complete_once" && args.system.startsWith("Summarize this conversation")) {
            window.summaries++;
            if (scenario === "lateSummary") await wait;
            return "The compact summary";
          }
        `);
        await route.fulfill({response,body});
      });
      try {
        await page.goto(server.resolvedUrls.local[0], {timeout:60000});
        await page.getByText("Weekly report draft",{exact:true}).first().click();
        const box = page.getByLabel("Message Alter",{exact:true});
        const send = async text => {
          await box.fill(text);
          await box.press("Enter");
        };
        if (scenario === "restart") {
          await page.getByRole("button",{name:"Resume queue"}).waitFor();
          assert.equal(await page.evaluate(()=>window.prompts.length),0);
          await page.getByRole("button",{name:"Resume queue"}).click();
          await page.getByText("Final reply.",{exact:true}).waitFor();
          assert.equal(await page.evaluate(()=>window.prompts.length),1);
        } else if (scenario === "compact") {
          await send("Start the report.");
          await page.waitForFunction(()=>window.prompts.length===1);
          await send("/compact");
          await page.getByText("Run /compact after this turn finishes.").waitFor();
          await page.evaluate(()=>window.finish());
          await page.getByText("Final reply.",{exact:true}).waitFor();
          assert.equal(await page.evaluate(()=>window.summaries),0);
          await send("/compact");
          await page.getByText(/The compact summary/).first().waitFor();
          assert.equal(await page.evaluate(()=>window.summaries),1);
        } else if (scenario === "lateSummary") {
          await send("/compact");
          await page.waitForFunction(()=>window.summaries===1);
          await send("New question.");
          await page.getByText("Final reply.",{exact:true}).waitFor();
          await page.evaluate(()=>window.finish());
          await page.getByText(/The chat changed before/).waitFor();
          assert.equal(await page.getByText(/Context compacted/).count(),0);
        } else if (scenario === "success") {
          await send("/handoff Check the totals");
          await page.getByText(/Handoff finished/).click();
          await page.getByText("Final reply.",{exact:true}).waitFor();
        } else {
          await send("/handoff Check the totals");
          await page.waitForFunction(()=>Object.values(window.saved).some(c=>c.parentId && c.messages.some(m=>m.failed)));
          await page.getByText(/Handoff failed/).click();
          await page.getByText(/Child request failed/).first().waitFor();
        }
        assert.deepEqual(errors,[]);
        console.log(scenario,"passed");
      } catch (e) {
        console.error(scenario,e.message,errors,await page.evaluate(()=>[window.prompts.length,document.querySelector("main")?.innerText.slice(-550)]));
        process.exitCode = 1;
      } finally { await page.close(); }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
