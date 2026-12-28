const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54741, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    for (const colorScheme of ["dark", "light"]) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      const shot = async name => {
        if (!process.env.ALTER_SHOTS) return;
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${colorScheme}.png` });
      };
      const missing = "The Alter extension is not connected. Ask the user to open Alter > Settings > Browser extension.";
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const steps = [
          { type: "stream_event", event: { type: "message_start", message: { id: "m1" } } },
          { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "mcp__tabs__tabs_list", input: {} } } },
          { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
          { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: missing }] } },
          { type: "result", result: "I could not reach your browser.", session_id: "s1" },
        ];
        const body = (await response.text()).replace("const CHATS =", () => `
          window.__HARNESS_REPLAY__ = { claude_code: [${Array(2).fill(JSON.stringify(steps.map((step, i) => [i ? 60 : 300, JSON.stringify(step)])))}] };
          window.__HARNESS_CHATS__ = ["Use my browser", "Another chat"].map((title, i) => ({ id: "c" + i, title, connectionId: "conn-cc", model: "claude-code", claudeSessionId: "s" + i, createdAt: 1, lastAt: Date.now() - i * 1000,
            messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi from " + i }] }));
          window.linked = null;
          window.calls = [];
          const CHATS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (cmd.startsWith("extension_") || cmd === "claude_code") window.calls.push([cmd, args]);
            if (cmd === "tab_control_status") return { connected: !!window.linked, browsers: window.linked || [], asked: !!window.askedPair, paired: !!window.paired };
            if (cmd === "extension_set_up" && window.failing) throw "The extension could not be copied: disk full";
            if (cmd === "extension_pair_pending") return window.pending ?? null;
            if (cmd === "extension_pair_answer") { window.pending = null; return true; }`)
          .replace("const signins = new Map();", "window.emitHarness = emit; const signins = new Map();");
        await route.fulfill({ response, body });
      });
      const button = name => page.getByRole("button", { name, exact: true });
      const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Nothing is wider than the window");
      const last = cmd => page.evaluate(cmd => window.calls.filter(c => c[0] === cmd).at(-1)?.[1], cmd);
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });

      const notice = page.getByText("The Alter extension is not connected, so chats cannot use your browser.", { exact: true });
      await page.getByText("Use my browser", { exact: true }).first().click();
      await page.getByText("Hi from 0", { exact: true }).waitFor();
      assert.equal(await notice.count(), 0);
      await page.getByLabel("Message Alter", { exact: true }).fill("Open my order list");
      await page.keyboard.press("Enter");
      await notice.waitFor();
      await page.getByText("I could not reach your browser.", { exact: true }).waitFor();
      assert.equal(await notice.count(), 1);
      await shot("notice");
      await page.getByText("Another chat", { exact: true }).first().click();
      await page.getByText("Hi from 1", { exact: true }).waitFor();
      assert.equal(await notice.count(), 0, "Only the chat that needs the browser shows it");
      await page.getByText("Use my browser", { exact: true }).first().click();
      await notice.waitFor();
      await page.setViewportSize({ width: 720, height: 560 });
      await fits();
      await shot("notice-narrow");
      await page.setViewportSize({ width: 1200, height: 800 });

      const before = await page.evaluate(() => calls.filter(c => c[0] === "claude_code").length);
      await button("Use Alter’s browser").click();
      await notice.waitFor({ state: "hidden" });
      await page.getByText("Use Alter’s browser for this instead.", { exact: true }).waitFor();
      await page.waitForFunction(n => calls.filter(c => c[0] === "claude_code").length === n + 1, before);
      await notice.waitFor();
      await button("Set up the extension").click();
      await page.getByRole("heading", { name: "Browser extension", exact: true }).waitFor();
      await page.getByText("Extension not connected.", { exact: false }).waitFor();
      await shot("extension");
      const settings = page.getByRole("region", { name: "Settings", exact: true });
      await settings.getByLabel("Browser to set up", { exact: true }).click();
      await page.getByRole("option", { name: "Chrome", exact: true }).click();
      await page.evaluate(() => { window.failing = true; });
      await settings.getByRole("button", { name: "Set up", exact: true }).click();
      await page.getByRole("alert").getByText("disk full", { exact: false }).waitFor();
      await page.evaluate(() => { window.failing = false; });
      await settings.getByRole("button", { name: "Set up", exact: true }).click();
      await page.getByText("Load unpacked", { exact: true }).waitFor();
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.deepEqual(await last("extension_set_up"), { browser: "com.google.chrome" });
      await page.getByText("A page opens in Chrome", { exact: false }).waitFor();
      const step = n => page.getByText(`Step ${n} is done`, { exact: true });
      await step(1).waitFor({ state: "attached" });
      assert.equal(await step(2).count(), 0);
      assert.equal(await page.getByText("If this does not work", { exact: true }).count(), 4);
      await page.getByText("If this does not work", { exact: true }).nth(2).click();
      await page.getByText("Pick the folder named Alter itself", { exact: false }).waitFor();
      assert.equal(await page.getByText("mock-token", { exact: true }).isVisible(), false);
      await shot("extension-steps");
      await page.setViewportSize({ width: 720, height: 560 });
      await fits();
      await shot("extension-steps-narrow");
      await page.setViewportSize({ width: 1200, height: 800 });

      const ask = (id, code, seconds = 120, name = "Chrome") => page.evaluate(([id, code, seconds, browser]) => {
        window.pending = { id, code, seconds, browser };
        window.emitHarness("alter://extension-pair", null);
      }, [id, code, seconds, name]);
      const dialog = page.getByRole("dialog");
      await ask("r1", "482 913");
      await dialog.getByText("482 913", { exact: true }).waitFor();
      await dialog.getByRole("heading", { name: "Connect Chrome to Alter?", exact: true }).waitFor();
      await shot("pair");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await last("extension_pair_answer"), { id: "r1", allow: false });
      await ask("r2", "482 914", 120, null);
      await dialog.getByRole("heading", { name: "Connect your browser to Alter?", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await last("extension_pair_answer"), { id: "r2", allow: false });
      await ask("r3", "482 915", 1);
      await dialog.waitFor();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await last("extension_pair_answer")).id, "r2", "A request that ran out is not answered");
      await page.setViewportSize({ width: 720, height: 560 });
      await ask("r4", "482 916");
      await fits();
      await button("Allow").click();
      assert.deepEqual(await last("extension_pair_answer"), { id: "r4", allow: true });
      await page.setViewportSize({ width: 1200, height: 800 });

      await page.evaluate(() => { window.askedPair = true; });
      await step(3).waitFor({ state: "attached" });
      assert.equal(await step(4).count(), 0);
      await shot("extension-asked");
      await page.evaluate(() => { window.linked = ["Brave", "Chrome"]; });
      await page.getByText("Extension connected in Brave and Chrome.", { exact: true }).waitFor();
      await page.getByText("Add to another browser", { exact: true }).waitFor();
      await step(4).waitFor({ state: "attached" });
      await page.getByText("Done. Chats can now use Chrome.", { exact: true }).waitFor();
      await page.getByText("Connect with a token instead", { exact: true }).click();
      await page.getByText("mock-token", { exact: true }).waitFor();
      await shot("extension-connected");
      await page.keyboard.press("Escape");
      await page.getByText("Use my browser", { exact: true }).first().click();
      await notice.waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Passed the extension notice, the setup page and the pairing question, dark and light, wide and narrow");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
