const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54013, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_SHOT_THEME || "dark";
    const page = await browser.newPage({ viewport: { width: 1060, height: 760 }, colorScheme: theme });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.turns = [];
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        const claude = settings.connections.find(c => c.baseUrl.startsWith("claude-code"));
        localStorage.setItem("alter.settings", JSON.stringify({ ...settings, activeConnectionId: claude.id, defaultConnectionId: claude.id, baseUrl: claude.baseUrl, model: claude.model }));
        Object.assign(window.__HARNESS_CHATS__.find(c => c.title === "Weekly report draft"), { connectionId: claude.id, model: "claude-code", costUsd: 99 });
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "claude_code") {
            const turn = window.turns.shift();
            const send = callbacks.get(args.onChunk.id);
            await new Promise(r => setTimeout(r, 200));
            [
              { type: "system", subtype: "init", session_id: turn.session },
              { type: "assistant", message: { model: "claude-opus", content: [{ type: "text", text: turn.text }], usage: { input_tokens: 0, cache_read_input_tokens: turn.tokens, output_tokens: 0 } } },
              { type: "result", subtype: "success", result: turn.text, session_id: turn.session, total_cost_usd: turn.total, modelUsage: { "claude-opus": { contextWindow: 200000 } } },
              "alter_stream_end",
            ].forEach((e, index) => send({ index, message: typeof e === "string" ? e : JSON.stringify(e) }));
            return true;
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByRole("button", { name: /Weekly report draft/ }).first().click();
    const model = page.getByRole("button", { name: /Model and reasoning$/ });
    const menu = page.getByRole("group", { name: "Model and reasoning" });
    const box = page.getByLabel("Message Alter", { exact: true });
    const row = name => menu.locator(".model-option").filter({ has: page.getByText(name, { exact: true }) });
    const shot = async name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${theme}.png` });
    const check = async (context, cost) => {
      await model.click();
      assert.match(await row("Context").innerText(), context);
      if (cost) assert.match(await row("Cost").innerText(), cost);
      else assert.equal(await row("Cost").count(), 0);
    };
    const close = () => model.click();
    let count = 0;
    const turn = async (session, total, tokens) => {
      const text = `Reply ${++count}.`;
      await page.evaluate(t => window.turns.push(t), { session, total, tokens, text });
      await box.fill("Go on");
      await box.press("Enter");
      await page.getByText(text, { exact: true }).first().waitFor();
      await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
    };
    assert.doesNotMatch(await model.innerText(), /%/);
    await check(/~/, null);
    await close();
    await turn("s1", 0.004, 24000);
    assert.match(await model.innerText(), /12%/);
    assert.match(await model.getAttribute("aria-label") ?? "", /12% of context used/);
    await check(/24\.0k \/ 200k \(12%\)/, /Less than \$0\.01 at API prices/);
    await close();
    await turn("s1", 0.5, 60000);
    await check(/30%/, /\$0\.50 at API prices/);
    await shot("context-cost");
    await close();
    await turn("s2", 0.25, 168000);
    assert.match(await model.innerText(), /84%/);
    const color = await model.getByText("84%", { exact: true }).evaluate(e => [getComputedStyle(e).color, getComputedStyle(document.documentElement).getPropertyValue("--warn").trim()]);
    assert.notEqual(color[0], await model.locator("span").first().evaluate(e => getComputedStyle(e).color));
    await check(/84%/, /\$0\.75 at API prices/);
    await shot("context-full");
    await close();
    await turn("s2", 0.1, 20000);
    await check(/10%/, /\$0\.85 at API prices/);
    await close();
    await page.getByRole("button", { name: /Fix the login redirect/ }).first().click();
    assert.doesNotMatch(await model.innerText(), /%/);
    assert.deepEqual(errors, []);
    console.log("Context percentage and chat cost passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
