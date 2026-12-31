const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53935, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const entry = data => [5, JSON.stringify(data)];
    const replay = { codex_chat: [[
      entry({ type: "alter_thread", thread_id: "new-codex" }),
      entry({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "Codex finished." } }),
      entry({ method: "turn/completed", params: { turn: { status: "completed" } } }),
    ]] };
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id:"cx", baseUrl:"codex://local", name:"Codex (Alter profile)", model:"codex", apiKey:"", alterProfile:true });
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        localStorage.setItem("alter.usage.codex", JSON.stringify({readAt:Date.now(), session:{percent:99}}));
        localStorage.setItem("alter.usage.codex-alter", JSON.stringify({readAt:Date.now(), session:{percent:27}, weekly:{percent:46}}));
        const chat = window.__HARNESS_CHATS__[1];
        chat.claudeSessionId = "existing";
        chat.messages[0].attachments = [{id:"old",kind:"text",name:"earlier.txt",text:"DO NOT FORWARD"}];
        chat.messages[1].localReply = "claude";
        chat.messages.push({role:"user",content:"hidden marker",hidden:true},{role:"user",content:"failed marker",failed:true});
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "codex_chat") window.sent = args.prompt;`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const choose = async name => {
      if (!await page.getByRole("combobox", { name: "Connection", exact: true }).isVisible())
        await button(/Model and reasoning$/).click();
      await page.getByRole("combobox", { name: "Connection", exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
      await dialog.waitFor();
    };
    const selected = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId);
    await page.getByText("Weekly report draft", {exact:true}).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Read the draft");
    await page.locator("input[type=file]").first().setInputFiles({ name:"next.txt", mimeType:"text/plain", buffer:Buffer.from("New evidence") });
    await button("Remove next.txt").waitFor();
    await choose("Codex (Alter profile)");
    const preview = await dialog.textContent();
    for (const item of ["fresh session", "earlier.txt", "next.txt", "27% used", "46% used", "Shipped the export button"])
      assert.ok(preview.includes(item), preview);
    assert.doesNotMatch(preview, /99% used|hidden marker|DO NOT FORWARD/);
    assert.match(preview, /no complete answer\.\]\s*failed marker/);
    assert.equal(await selected(), "conn-cc");
    await button("Cancel").click();
    assert.equal(await selected(), "conn-cc");
    assert.equal(await box.inputValue(), "Read the draft");
    await choose("Codex (Alter profile)");
    const excerpt = await dialog.locator("pre").textContent();
    await button("Switch connection").click();
    assert.equal(await selected(), "cx");
    await box.press("Enter");
    await page.getByText("Codex finished.", {exact:true}).waitFor();
    const prompt = await page.evaluate(() => window.sent);
    assert.ok(prompt.includes(excerpt));
    assert.match(prompt, /New evidence/);
    assert.doesNotMatch(prompt, /DO NOT FORWARD/);
    await choose("Claude Code");
    const back = await dialog.textContent();
    assert.match(back, /Resume the existing session/);
    assert.match(back, /No reading yet/);
    assert.match(back, /Codex finished/);
    assert.doesNotMatch(back, /Shipped the export button|27% used/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.equal(await selected(), "cx");
    assert.deepEqual(errors, []);
    console.log("Provider preview, cancellation, profile limits, attachments and matching transcript passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
