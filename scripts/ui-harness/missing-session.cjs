const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52989, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.requests = [];
        const id = "11111111-2222-4333-8444-555555555555";
        const chat = window.__HARNESS_CHATS__[1];
        chat.claudeSessionId = id;
        chat.messages = [{role:"user",content:"Original task."},{role:"assistant",content:"First checkpoint.",localReply:"claude"}];
        const entry = event => [10, JSON.stringify(event)];
        window.__HARNESS_REPLAY__ = {claude_code:[
          [entry({type:"result",subtype:"error_during_execution",session_id:id,is_error:true,errors:["No conversation found with session ID: " + id]})],
          [
            entry({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:"Starting check"}}}),
            entry({type:"assistant",message:{content:[{type:"text",text:"Starting check"}]}}),
            entry({type:"stream_event",event:{type:"content_block_start",content_block:{type:"tool_use",name:"Bash",id:"cmd"}}}),
            entry({type:"stream_event",event:{type:"content_block_delta",delta:{type:"input_json_delta",partial_json:JSON.stringify({command:"false"})}}}),
            entry({type:"stream_event",event:{type:"content_block_stop"}}),
            entry({type:"user",message:{content:[{type:"tool_result",tool_use_id:"cmd",is_error:true}]}}),
            entry({type:"result",result:"Done.",session_id:"fresh"}),
          ],
        ]};
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_conversations") {
            for (const [id, data] of args.changed) if (id === "chat-2") window.saved = JSON.parse(data);
          }
          if (cmd === "claude_code") window.requests.push({sessionId:args.sessionId,prompt:args.prompt});
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Weekly report draft", { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Finish the task.");
    await box.press("Enter");
    await page.getByText(/No conversation found|saved session/i).first().waitFor();
    assert.equal(await page.evaluate(() => window.requests.length), 1);
    await box.fill("What was my original request?");
    await box.press("Enter");
    await page.getByText("Done.", { exact: true }).first().waitFor();
    const calls = await page.evaluate(() => window.requests);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].sessionId);
    assert.equal(calls[1].sessionId, null);
    assert.match(calls[1].prompt, /Original task\./);
    assert.match(calls[1].prompt, /First checkpoint\./);
    await page.waitForFunction(() => window.saved?.claudeSessionId === "fresh" && !window.saved.activeRun);
    const messages = await page.evaluate(() => window.saved.messages);
    assert.deepEqual(messages.filter(m => m.role === "tool").map(m => m.content), ["▸ Failed · Bash: false"]);
    assert.equal(messages.filter(m => m.content === "Starting check").length, 1);
    console.log("Missing Claude session cleared without resending work, next message carries history.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
