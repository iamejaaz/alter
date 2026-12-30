const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54791, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 860 }, colorScheme: "dark" });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const shot = async name => {
      if (process.env.ALTER_SHOTS) for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${colorScheme}.png` });
      }
    };
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.turns = [];
        window.answers = [];
        const settings = JSON.parse(LS["alter.settings"]);
        settings.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
        if (!localStorage.getItem("test.kept")) {
          localStorage.setItem("test.kept", "1");
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        }
        localStorage.setItem("alter.routines", JSON.stringify([{ id: "r1", name: "Daily", prompt: "Check", everyMinutes: 60, connectionId: "conn-cc", mode: "ask", enabled: false, lastRun: null }]));
        Object.assign(window.__HARNESS_CHATS__[0], { connectionId: "conn-cc", model: "claude-code", mode: "auto" });
        const last = window.__HARNESS_CHATS__.find(c => c.title === "Weekly report draft");
        Object.assign(last, { connectionId: "conn-cc", model: "claude-code", mode: "auto", routineId: "r1", titled: true });
        const cut = sessionStorage.getItem("cut");
        if (cut) Object.assign(window.__HARNESS_CHATS__[0], {
          messages: [{ role: "user", content: "Fix the review", autoFixPr: cut === "fix" ? "sample/app#17" : undefined }, { role: "assistant", content: "Looking" }],
          activeRun: { id: "old", start: 0, mode: "auto", retry: false, connection: "conn-cc", model: "claude-code", folder: window.__HARNESS_CHATS__[0].folder },
        });
        const CHATS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "claude_code") {
          window.turns.push({ mode: args.permissionMode, ownBrowser: args.ownBrowser, chat: args.convId });
          const send = callbacks.get(args.onChunk.id);
          send({ index: 0, message: JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }) });
          if (window.askBrowser) {
            send({ index: 1, message: JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "mcp__claude-in-chrome__navigate", input: { url: "https://example.com/orders", tabId: 4 }, ...window.askBrowser } }) });
            await new Promise(resolve => { window.answered = resolve; });
          }
          await new Promise(resolve => setTimeout(resolve, 100));
          send({ index: window.askBrowser ? 2 : 1, message: JSON.stringify({ type: "result", subtype: "success", result: "Done.", session_id: "s1" }) });
          return null;
        }
        if (cmd === "tab_refusal") return args.input.tab === 9 ? "This browser does not have it." : null;
        if (cmd === "tab_site") return { site: args.input.tab === 7 ? "https://mail.example.com" : null, target: null };
        if (cmd === "local_runs" && sessionStorage.getItem("cut")) return [{ convId: window.__HARNESS_CHATS__[0].id, runId: "old", provider: "claude", status: "interrupted", canAttach: false, alterProfile: false, startedAt: Date.now() }];
        if (cmd === "agent_reply") { window.answers.push(args); window.answered?.(); return null; }
      `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const button = name => page.getByRole("button", { name, exact: true });
    const message = page.locator("textarea").first();
    const turns = () => page.evaluate(() => window.turns);
    const open = title => page.getByLabel("Chat sidebar").getByText(title, { exact: true }).click();
    const say = async (text, title) => {
      if (title) await open(title);
      const before = (await turns()).length;
      await message.fill(text);
      await message.press("Enter");
      await page.waitForFunction(n => window.turns.length > n, before);
      return (await turns()).at(-1);
    };
    const connection = async id => {
      await button("Settings").click();
      await button("Connections").click();
      await page.locator(`[data-connection="${id}"]`).click();
    };
    const toggle = page.getByRole("switch", { name: "Claude in Chrome" });

    assert.equal((await say("Before", "Fix the login redirect")).ownBrowser, false);
    await connection("conn-codex");
    await button("All connections").waitFor();
    assert.equal(await toggle.count(), 0);
    await button("All connections").click();
    await page.locator('[data-connection="conn-api"]').click();
    assert.equal(await toggle.count(), 0);
    await button("All connections").click();
    await page.locator('[data-connection="conn-cc"]').click();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.scrollIntoViewIfNeeded();
    await shot("claude-in-chrome");
    await button("Save").click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).connections.find(c => c.id === "conn-cc").claudeInChrome === true);
    await page.reload();

    assert.deepEqual((({ mode, ownBrowser }) => ({ mode, ownBrowser }))(await say("In auto", "Fix the login redirect")), { mode: "bypassPermissions", ownBrowser: true });
    await page.keyboard.press("Meta+p");
    await page.keyboard.type("Weekly report");
    await page.getByRole("dialog").getByText("Weekly report draft").first().waitFor();
    await page.keyboard.press("Enter");
    await page.getByText("Here is a first draft:").waitFor();
    assert.equal((await say("In a routine chat")).ownBrowser, false);
    await open("Fix the login redirect");
    await message.fill("/ask");
    await message.press("Enter");
    await page.evaluate(() => { window.askBrowser = true; });
    const asked = await say("Open the orders");
    assert.deepEqual([asked.mode, asked.ownBrowser], ["default", true]);
    await page.getByText("Use your signed in browser?", { exact: true }).waitFor();
    await page.getByText("Claude in Chrome: navigate").waitFor();
    await page.getByText("https://example.com/orders").waitFor();
    await shot("claude-in-chrome-ask");
    assert.equal(await page.getByRole("button", { name: /Always allow/ }).count(), 0);
    assert.equal((await page.evaluate(() => window.answers)).length, 0);
    await button("Deny").click();
    await page.waitForFunction(() => window.answers.length === 1);
    assert.match(JSON.stringify(await page.evaluate(() => window.answers[0])), /deny/);

    for (const [tool_name, input, title, caption] of [
      ["mcp__tabs__run_script", { code: "document.title", tab: 7 }, "Run this script on mail.example.com?", "It can do anything you can do on that page."],
      ["mcp__tabs__run_script", { code: "document.title", tab: 8 }, "Run this script in your browser?", "Alter could not check which site this is for. It is tab 8."],
      ["mcp__tabs__upload_file", { paths: ["/sample/demo/report.csv"], ref: 1, tab: 7 }, "Upload these files to mail.example.com?", "/sample/demo/report.csv"],
    ]) {
      const n = await page.evaluate(ask => { window.askBrowser = ask; return window.answers.length; }, { tool_name, input });
      await say("Go on");
      await page.getByText(title, { exact: true }).waitFor();
      await page.getByText(caption, { exact: false }).first().waitFor();
      await shot("ask-" + input.tab + tool_name.slice(11));
      await button("Deny").click();
      await page.waitForFunction(n => window.answers.length === n + 1, n);
    }
    const refusedAt = await page.evaluate(() => { window.askBrowser = { tool_name: "mcp__tabs__run_script", input: { code: "1", tab: 9 } }; return window.answers.length; });
    await say("Go on");
    await page.waitForFunction(n => window.answers.length === n + 1, refusedAt);
    assert.match(JSON.stringify(await page.evaluate(() => window.answers.at(-1))), /deny.*This browser does not have it/);
    assert.equal(await page.getByText(/Run this script/).count(), 0);
    await page.evaluate(() => { window.askBrowser = true; });

    for (const [cut, own] of [["own", true], ["fix", false]]) {
      await page.evaluate(kind => sessionStorage.setItem("cut", kind), cut);
      await page.reload();
      await page.waitForFunction(() => window.turns?.length);
      assert.equal((await turns())[0].ownBrowser, own, `Work of kind ${cut} that goes on after a restart`);
    }
    await page.evaluate(() => sessionStorage.removeItem("cut"));
    await page.reload();

    await connection("conn-cc");
    await toggle.click();
    await button("Save").click();
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem("alter.settings")).connections.find(c => c.id === "conn-cc").claudeInChrome);
    assert.deepEqual(errors, []);
    console.log("Passed Claude in Chrome: off at first, only on the chosen connection, never in a routine chat, and asked for in Ask first");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
