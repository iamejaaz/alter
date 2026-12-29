const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");

const commandStep = (codex, id, command) => codex
  ? [{method:"item/started",params:{item:{type:"commandExecution",id,command}}}]
  : [
      {type:"stream_event",event:{type:"content_block_start",content_block:{type:"tool_use",name:"Bash",id}}},
      {type:"stream_event",event:{type:"content_block_delta",delta:{type:"input_json_delta",partial_json:JSON.stringify({command})}}},
      {type:"stream_event",event:{type:"content_block_stop"}},
    ];

async function reloadDuringCommand(browser, url, provider, change) {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const codex = provider === "codex";
  const starts = [];
  const checkpoints = [];
  const completed = [];
  await page.exposeFunction("beginCheckpoint", cwd => {
    assert.equal(cwd, "/sample");
    assert.equal(checkpoints.length, completed.length);
    const id = "snapshot-" + checkpoints.length;
    checkpoints.push(id);
    return id;
  });
  await page.exposeFunction("completeCheckpoint", id => {
    completed.push(id);
  });
  await page.exposeFunction("savedCheckpoints", mine => mine ? completed.map((id, i) => ({ id, title: "Run " + i, at: i, late: false, restore: false, count: 1, files: [{ path: "src/report.ts", kind: "changed" }], skipped: 0 })).reverse() : []);
  const attachments = [];
  const followUps = [];
  const errors = [];
  let child, finished;
  page.on("pageerror", e => errors.push(e.message));
  await page.exposeFunction("startCommand", async run => {
    starts.push(run);
    if (child) throw new Error("Duplicate command");
    child = require("node:child_process").spawn(process.execPath, ["-e", 'console.log("started"); process.stdin.resume()']);
    finished = new Promise(resolve => child.on("exit", resolve));
    await new Promise(resolve => child.stdout.once("data", resolve));
  });
  await page.exposeFunction("submitFollowUp", args => followUps.push(args));
  await page.exposeFunction("attachCommand", run => {
    attachments.push(run);
    return finished;
  });
  try {
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const chat = window.__HARNESS_CHATS__[1];
        if (${codex}) {
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          if (!settings.connections.some(c => c.id === "cx")) settings.connections.push({id:"cx",baseUrl:"codex://local",model:"codex",name:"Codex",apiKey:""});
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          Object.assign(chat, {connectionId:"cx", model:"codex"});
        }
        chat.folder = "/sample";
        chat.worktree = {source:"/original", branch:"alter/task-test"};
        if (sessionStorage.saved) Object.assign(chat, JSON.parse(sessionStorage.saved), ${JSON.stringify(change ?? {})});
        window.addEventListener("pagehide", e => e.stopImmediatePropagation(), true);
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "checkpoint_start") return window.beginCheckpoint(args.cwd).then(id => ({ id, why: null }));
          if (cmd === "checkpoint_finish") return window.completeCheckpoint(args.id);
          if (cmd === "checkpoint_list") return window.savedCheckpoints(args.chat === chat.id);
          if (cmd === "save_conversations") {
            for (const [id,data] of args.changed) if (id === chat.id) sessionStorage.saved = data;
          }
          if (cmd === "local_runs") return ${JSON.stringify(starts)};
          if (cmd === "claude_follow_up" || cmd === "codex_follow_up") {
            await window.submitFollowUp(args);
            window.submitted = true;
            return true;
          }
          if (cmd === "claude_code" || cmd === "codex_chat" || cmd === "reattach_local_run") {
            const {convId,runId} = args;
            const send = callbacks.get(args.onChunk.id);
            let index = 0;
            const emit = message => send({message,index:index++});
            const step = ${JSON.stringify(commandStep(codex, "cmd", "node check.js"))};
            if (cmd !== "reattach_local_run" && window.runningAgain) {
              emit(JSON.stringify({type:"result",result:"Second turn finished."}));
              emit("alter_stream_end");
              return true;
            }
            if (cmd !== "reattach_local_run") {
              window.savedAtLaunch = JSON.parse(sessionStorage.saved || "{}").activeRun?.checkpointId;
              await window.startCommand({convId,runId,provider:"${provider}",startedAt:Date.now(),status:"running",canAttach:true});
              for (const event of step) emit(JSON.stringify(event));
              window.running = true;
              return new Promise(() => {});
            }
            emit("alter_replay:" + JSON.stringify(step.map(event => JSON.stringify(event))));
            const code = await window.attachCommand({convId,runId});
            if (code !== 0) throw new Error("Command failed");
            emit(JSON.stringify({type:"alter_follow_up",followUpId:${JSON.stringify(followUps[0]?.followUpId)}}));
            if (${codex}) {
              emit(JSON.stringify({method:"item/agentMessage/delta",params:{itemId:"m",delta:"Command finished."}}));
              emit(JSON.stringify({method:"turn/completed",params:{turn:{status:"completed"}}}));
            } else emit(JSON.stringify({type:"result",result:"Command finished."}));
            emit("alter_stream_end");
            return true;
          }
        `);
      await route.fulfill({response,body});
    });
    const open = () => page.getByText("Weekly report draft", {exact:true}).first().click();
    const box = page.getByLabel("Message Alter", {exact:true});
    await page.goto(url, {timeout:60000});
    await open();
    await page.waitForFunction(id => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === id, codex ? "cx" : "conn-cc");
    await box.fill("Run the check.");
    await box.press("Enter");
    await page.waitForFunction(() => window.running);
    assert.deepEqual(checkpoints, ["snapshot-0"]);
    assert.equal(await page.evaluate(() => window.savedAtLaunch), checkpoints[0]);
    await box.fill("Include the result.");
    await page.getByRole("button", {name:"Send while running",exact:true}).click();
    await page.waitForFunction(() => window.submitted);
    await page.reload();
    await open();
    assert.equal(child.exitCode, null);
    const pending = await page.evaluate(() => JSON.parse(sessionStorage.saved).followUps ?? []);
    assert.deepEqual(pending.map(m => m.id), [followUps[0].followUpId], provider + " pending follow-up after reload");
    await page.getByText(/Waiting for .* to read this/).waitFor();
    child.stdin.end();
    await page.getByText("Command finished.", {exact:true}).waitFor();
    await page.waitForFunction(() => window.__HARNESS_LOG__.includes("acknowledge_local_run"));
    const saved = await page.evaluate(() => JSON.parse(sessionStorage.saved));
    assert.equal(starts.length,1);
    assert.deepEqual(attachments,[{convId:starts[0].convId,runId:starts[0].runId}]);
    assert.equal(followUps.length,1);
    assert.equal(followUps[0].runId,starts[0].runId);
    assert.equal(saved.activeRun,undefined);
    assert.equal(saved.followUps.length,0);
    for (const [key, value] of Object.entries(change ?? {})) assert.equal(saved[key], value, key);
    for (const content of ["Run the check.", "Include the result.", "Command finished.", "▸ Bash: node check.js"]) {
      assert.equal(saved.messages.filter(m => m.content === content).length,1,content);
    }
    assert.deepEqual(checkpoints, ["snapshot-0"]);
    assert.deepEqual(completed, checkpoints);
    await page.getByText("Run 0", {exact:true}).click();
    await page.getByText("src/report.ts", {exact:true}).waitFor();
    if (!codex && !change) {
      await page.evaluate(() => { window.runningAgain = true; });
      await box.fill("Run again.");
      await box.press("Enter");
      await page.getByText("Run 1", {exact:true}).waitFor();
      assert.deepEqual(checkpoints, ["snapshot-0", "snapshot-1"]);
      assert.deepEqual(completed, checkpoints);
    }
    assert.deepEqual(errors,[]);
    console.log(provider,"reload during command passed",change ? "after a change of " + Object.keys(change).join(" and ") : "");
  } finally {
    child?.stdin.end();
    await finished;
    await page.close();
  }
}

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
    const url = server.resolvedUrls.local[0];
    for (const provider of ["claude", "codex"]) for (const change of [undefined, { model: "other-model" }, { connectionId: "conn-api", model: "example-model" }, { folder: "/other" }])
      await reloadDuringCommand(browser, url, provider, change);
    const authCases = {
      github: ["GitHub returned 401. Sign in to continue.", "GitHub needs authentication."],
      unknown: ["401 Unauthorized", "Authentication failed."],
      login: ["Not logged in. Please run /login", "Claude Code isn't signed in, or its login expired."],
      codexLogin: ["401 Unauthorized", "Codex isn't signed in, or its login expired."],
      expired: ["OAuth token has expired", "Claude Code isn't signed in, or its login expired."],
      codexExpired: ["Your access token could not be refreshed. Please log out and sign in again.", "Codex isn't signed in, or its login expired."],
    };
    for (const scenario of ["codexTruncated", "claudeTruncated", "claude", "codex", "restart", "retry", "restart-again", "restart-loop", "approval", "finished", "stopped", "stoppedReplay", "profile", "stale", "http", "httpQueue", "httpRun", "httpAskRun", "httpApproval", "httpRunQueue", "httpModel", ...Object.keys(authCases)]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.setDefaultTimeout(9000);
      const auth = authCases[scenario];
      const signedOut = scenario === "login" || scenario === "codexLogin";
      const http = scenario.startsWith("http");
      const codex = scenario.startsWith("codex");
      const truncated = scenario.endsWith("Truncated");
      const stoppedReplay = scenario === "stoppedReplay";
      const checkpointed = truncated || stoppedReplay || !!auth || ["stale", "profile", "finished", "stopped"].includes(scenario);
      const attach = stoppedReplay || truncated || !!auth || ["claude","codex"].includes(scenario);
      const run = {
        convId:"chat-2", runId:scenario === "stale" ? "different" : "r1",
        provider:codex ? "codex" : "claude", startedAt:Date.now()-50000,
        canAttach:attach || ["stale","profile"].includes(scenario), alterProfile:scenario === "profile",
        status:scenario === "stopped" || stoppedReplay ? "stopped" : scenario === "finished" || truncated ? "completed" :
          auth ? "failed" : attach ? "running" : "interrupted",
      };
      const result = codex ? [
        { method:"item/agentMessage/delta", params:{itemId:"m",delta:"Original job finished."}},
        { method:"turn/completed", params:{turn:{status:"completed"}}},
      ] : [{type:"result",result:"Original job finished."}];
      if (stoppedReplay) result.splice(0, result.length, {type:"alter_interrupted"});
      if (auth) result.splice(0, result.length, codex
        ? {method:"turn/completed",params:{turn:{status:"failed",error:{message:auth[0]}}}}
        : {type:"result",is_error:true,result:auth[0]});
      const resumes = ["restart", "retry", "restart-again", "httpRun", "httpAskRun"].includes(scenario);
      const oldHttp = scenario === "http" || scenario === "httpQueue";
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
        const step = (id, command) => commandStep(codex, id, command);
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
          const again = {role:"user",content:"The app was quit while you were working. Please continue from where you left off.",createdAt:125};
          if (${scenario === "restart-again"}) chat.messages.push(again, {role:"assistant",content:"More results."});
          if (${scenario === "restart-loop"}) chat.messages.push(again, again, again, {role:"assistant",content:""});
          chat.activeRun = {id:"r1",start:${scenario === "restart-again" ? 2 : scenario === "restart-loop" ? 4 : 0},mode:"auto",connection:chat.connectionId,model:chat.model,
            retry:${["retry","restart-again","restart-loop"].includes(scenario)},waiting:${scenario === "approval"}};
          if (${checkpointed}) {
            chat.folder = chat.activeRun.folder = "/sample";
            chat.activeRun.checkpointId = "original";
          }
          window.finishedCheckpoints = [];
          if (${http}) {
            Object.assign(chat,{connectionId:"web",model:"test"});
            Object.assign(chat.activeRun,{connection:"web",model:${scenario === "httpModel"} ? "other" : "test",waiting:${scenario === "httpApproval"},mode:${scenario === "httpAskRun"} ? "ask" : "auto"});
            if (${oldHttp}) delete chat.activeRun;
            if (${scenario.endsWith("Queue")}) chat.queue = [{text:"Queued request"}];
          }
          chat.taskSnapshot = {runId:"r1",tasks:[{id:"t1",desc:"Check the totals",status:"running",type:"agent"}]};
          window.__HARNESS_REPLAY__ = {static:{local_runs:${JSON.stringify(http ? [] : [run])},cli_status:{installed:true,signedIn:${!signedOut}}},claude_code:[${JSON.stringify(events)}],stream_chat:[${JSON.stringify([[20, 'data: {"choices":[{"delta":{"content":"Original job finished."},"finish_reason":"stop"}]}'], [20, "data: [DONE]"]])}],reattach_local_run:[${JSON.stringify(events)}]};
          const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "checkpoint_finish") {
            window.finishedCheckpoints.push(args.id);
            return [[],0];
          }
          if (cmd === "save_conversations") {
            for (const [id,data] of args.changed) if (id === "chat-2") window.savedChat = JSON.parse(data);
          }
        `).replace("const answers = {", 'const answers = { reattach_local_run: a => replay("reattach_local_run",a),');
        await route.fulfill({response,body});
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Weekly report draft",{exact:true}).first().click();
      if (oldHttp) {
        await page.getByText(/Work was interrupted/).waitFor();
        await page.getByText("Partial result.",{exact:true}).waitFor();
        if (scenario === "httpQueue") await page.getByRole("button",{name:"Resume queue"}).waitFor();
      } else if (scenario === "httpRunQueue") {
        await page.getByRole("button",{name:"Resume queue"}).waitFor();
      } else if (http && !resumes) {
        await page.getByText(/previous run ended/).waitFor();
      } else if (stoppedReplay) {
        await page.waitForFunction(() => window.savedChat && !window.savedChat.activeRun);
      } else if (auth) {
        await page.getByText(auth[1]).first().waitFor();
        assert.equal(await page.getByRole("button",{name:"Sign in",exact:true}).count(),Number(signedOut || /xpired$/.test(scenario)));
      } else if (attach || resumes) {
        await page.getByText("Original job finished.",{exact:true}).waitFor();
        if (attach) assert.equal(await page.getByText("Partial result.",{exact:true}).count(),0);
      } else {
        if (scenario !== "stopped") await page.getByText(/previous run ended/).waitFor();
        const pane = page.getByRole("complementary", { name: "Work" });
        await pane.getByRole("heading", { name: /Stopped/ }).waitFor();
      }
      if (attach) await page.waitForFunction(() => window.__HARNESS_LOG__.includes("acknowledge_local_run"));
      assert.deepEqual(await page.evaluate(() => window.finishedCheckpoints), checkpointed ? ["original"] : []);
      const commands = await page.evaluate(()=>window.__HARNESS_LOG__.filter(k=>["reattach_local_run","codex_chat","claude_code","stream_chat"].includes(k)));
      assert.deepEqual(commands,attach ? ["reattach_local_run"] : resumes ? [http ? "stream_chat" : "claude_code"] : []);
      if (http && resumes) {
        await page.waitForFunction(() => window.savedChat && !window.savedChat.activeRun && window.savedChat.messages.at(-1)?.content === "Original job finished.");
        const sent = await page.evaluate(() => window.savedChat.messages.filter(m => m.role === "user").at(-1));
        assert.match(sent.content, /^The app was quit/);
        assert.equal(sent.mode, scenario === "httpAskRun" ? "ask" : undefined);
      }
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
