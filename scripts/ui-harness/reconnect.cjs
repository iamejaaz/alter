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
    const authCases = {
      github: ["GitHub returned 401. Sign in to continue.", "GitHub needs authentication."],
      unknown: ["401 Unauthorized", "Authentication failed."],
      login: ["Not logged in. Please run /login", "Claude Code isn't signed in."],
      codexLogin: ["401 Unauthorized", "Codex isn't signed in."],
    };
    for (const scenario of ["codexTruncated", "claudeTruncated", "claude", "codex", "restart", "retry", "approval", "finished", "stopped", "profile", "stale", "http", "httpQueue", ...Object.keys(authCases)]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.setDefaultTimeout(9000);
      const auth = authCases[scenario];
      const signedOut = scenario === "login" || scenario === "codexLogin";
      const http = scenario.startsWith("http");
      const codex = scenario.startsWith("codex");
      const truncated = scenario.endsWith("Truncated");
      const attach = truncated || !!auth || ["claude","codex"].includes(scenario);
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
      if (auth) result.splice(0, result.length, codex
        ? {method:"turn/completed",params:{turn:{status:"failed",error:{message:auth[0]}}}}
        : {type:"result",is_error:true,result:auth[0]});
      const events = result.map(line => [20, JSON.stringify(line)]);
      const stepId = id => codex ? id + "/0" : id;
      const saved = [
        {role:"user",content:"Check the report.",createdAt:123},
        {role:"tool",content:"▸ Bash: echo first"},
        {role:"assistant",content:"The totals match.",createdAt:124},
        {role:"user",content:"Compare last year.",followUpId:"u1",createdAt:125},
        {role:"tool",content:"▸ Bash: echo compare",localStepId:stepId("earlier")},
        {role:"tool",content:"▸ Bash: echo compare",localStepId:stepId("old")},
        {role:"assistant",content:""},
      ];
      if (truncated) {
        const step = (id, command) => codex
          ? [{method:"item/started",params:{item:{type:"commandExecution",id,command}}}]
          : [
              {type:"stream_event",event:{type:"content_block_start",content_block:{type:"tool_use",name:"Bash",id}}},
              {type:"stream_event",event:{type:"content_block_delta",delta:{type:"input_json_delta",partial_json:JSON.stringify({command})}}},
              {type:"stream_event",event:{type:"content_block_stop"}},
            ];
        const replay = [{type:"alter_follow_up",followUpId:"u1"}, ...step("old","echo compare"), ...step("again","echo compare"), ...step("new","echo finish")];
        if (!codex) events.unshift([20,"alter_replay_end"]);
        events.unshift([20,"alter_stream_truncated"], [20,"alter_replay:" + JSON.stringify(replay.map(e => JSON.stringify(e)))]);
      }
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const config = JSON.parse(localStorage.getItem("alter.settings"));
          config.connections.push({id:"cx",baseUrl:"codex://local",name:"Codex",model:"codex",apiKey:""});
          config.connections.push({id:"web",baseUrl:"https://example.test/v1",name:"API",model:"test",apiKey:"sample"});
          config.mode = ${codex ? '"chat"' : '"auto"'};
          localStorage.setItem("alter.settings",JSON.stringify(config));
          localStorage.setItem("alter.inflight",'["chat-2"]');
          const chat = window.__HARNESS_CHATS__[1];
          if (${codex}) Object.assign(chat,{connectionId:"cx",model:"codex"});
          chat.messages = [{role:"user",content:"Check the report.",createdAt:123},{role:"assistant",content:"Partial result."}];
          if (${truncated}) chat.messages = ${JSON.stringify(saved)};
          chat.activeRun = {id:"r1",start:0,mode:"auto",connection:chat.connectionId,model:chat.model,
            retry:${scenario === "retry"},waiting:${scenario === "approval"}};
          if (${http}) {
            delete chat.activeRun;
            Object.assign(chat,{connectionId:"web",model:"test"});
            if (${scenario === "httpQueue"}) chat.queue = [{text:"Queued request"}];
          }
          chat.taskSnapshot = {runId:"r1",tasks:[{id:"t1",desc:"Check the totals",status:"running",type:"agent"}]};
          window.__HARNESS_REPLAY__ = {static:{local_runs:${JSON.stringify(http ? [] : [run])},cli_status:{installed:true,signedIn:${!signedOut}}},claude_code:[${JSON.stringify(events)}],reattach_local_run:[${JSON.stringify(events)}]};
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_conversations") {
            for (const [id,data] of args.changed) if (id === "chat-2") window.savedChat = JSON.parse(data);
          }
        `).replace("const answers = {", 'const answers = { reattach_local_run: a => replay("reattach_local_run",a),');
        await route.fulfill({response,body});
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Weekly report draft",{exact:true}).first().click();
      if (http) {
        await page.getByText(/Work was interrupted/).waitFor();
        await page.getByText("Partial result.",{exact:true}).waitFor();
        if (scenario === "httpQueue") await page.getByRole("button",{name:"Resume queue"}).waitFor();
      } else if (auth) {
        await page.getByText(auth[1]).first().waitFor();
        assert.equal(await page.getByRole("button",{name:"Sign in",exact:true}).count(),Number(signedOut));
      } else if (attach || scenario === "restart") {
        await page.getByText("Original job finished.",{exact:true}).waitFor();
        if (attach) assert.equal(await page.getByText("Partial result.",{exact:true}).count(),0);
      } else {
        if (scenario !== "stopped") await page.getByText(/previous run ended/).waitFor();
        await page.getByRole("button",{name:"Background tasks",exact:true}).click();
        await page.getByRole("heading",{name:/Stopped/}).waitFor();
      }
      const commands = await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>["reattach_local_run","codex_chat","claude_code","stream_chat"].includes(k)));
      assert.deepEqual(commands,attach ? ["reattach_local_run"] : scenario === "restart" ? ["claude_code"] : []);
      if (truncated) {
        await page.waitForFunction(() => window.savedChat?.messages.at(-1)?.content === "Original job finished." && !window.savedChat.activeRun);
        const messages = await page.evaluate(() => window.savedChat.messages);
        assert.deepEqual(messages.map(m => m.content), [
          ...saved.slice(0,-1).map(m => m.content), "▸ Bash: echo compare", "▸ Bash: echo finish", "Original job finished.",
        ]);
        assert.deepEqual(messages.filter(m => m.localStepId).map(m => m.localStepId), ["earlier","old","again","new"].map(stepId));
        assert.deepEqual(messages.filter(m => m.followUpId).map(m => m.followUpId), ["u1"]);
        await page.getByText("The totals match.",{exact:true}).waitFor();
      }
      assert.deepEqual(errors,[]);
      console.log(scenario,"passed");
      await page.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})();
