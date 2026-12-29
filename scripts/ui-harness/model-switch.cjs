const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54437, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    for (const engine of [webkit, chromium]) {
      browser = await engine.launch();
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text())
          .replace("claude_code: (a) => replay(\"claude_code\", a),", `claude_code: (a) => {
            const ch = callbacks.get(a.onChunk.id);
            let index = 0;
            (window.sent ??= []).push(a.model);
            window.say = event => ch({ message: JSON.stringify(event), index: index++ });
            window.text = text => window.say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
            return new Promise(resolve => window.end = resolve);
          },
          open_external: (a) => { window.opened = a.url; return null; },`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { waitUntil: "domcontentloaded", timeout: 60000 });
      const box = page.getByLabel("Message Alter", { exact: true });
      const answer = page.locator(".chat-flow [data-chat-message=assistant]").last();
      const model = page.getByRole("button", { name: "Model and reasoning" });
      const notice = page.getByText(/^Claude switched this chat from/);
      const send = async (text, count) => {
        await box.fill(text);
        await box.press("Enter");
        await page.waitForFunction(n => window.sent?.length === n, count);
      };
      const finish = () => page.evaluate(() => { say({ type: "result", subtype: "success", result: "" }); window.end(null); });
      const message = (uuid, name, text, extra) => page.evaluate(([uuid, name, text, extra]) =>
        say({ type: "assistant", uuid, message: { model: name, content: [{ type: "text", text }] }, ...extra }), [uuid, name, text, extra]);
      const refusal = (uuid, extra) => page.evaluate(([uuid, extra]) => say({ type: "system", subtype: "model_refusal_fallback", uuid,
        scope: "session", original_model: "claude-opus-5-6", fallback_model: "claude-opus-4-8", api_refusal_category: "cyber", content: "", ...extra }), [uuid, extra]);

      await page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click();
      await model.getByText("Claude Code").waitFor();
      const before = await model.innerText();
      await send("Check the permission rules", 1);
      await page.evaluate(() => text("Half an answer that was withdrawn"));
      await message("old", "claude-opus-5-6", "Half an answer that was withdrawn");
      await page.evaluate(() => text("The rules are fine."));
      await message("new", "claude-opus-4-8", "The rules are fine.");
      await refusal("local", { scope: "local" });
      await page.waitForTimeout(150);
      assert.equal(await notice.count(), 0, "a helper agent's switch shows no notice");
      await refusal("one", { retracted_message_uuids: ["old"] });
      await notice.waitFor();
      await finish();
      await answer.getByText("The rules are fine.").waitFor();
      assert.equal(await page.getByText("Half an answer").count(), 0);
      assert.match(await model.innerText(), /Opus 4\.8/);
      assert.equal(await notice.innerText(), "Claude switched this chat from Opus 5.6 to Opus 4.8");
      if (process.env.SHOTS) for (const scheme of ["dark", "light"]) {
        await page.evaluate(s => { document.documentElement.dataset.theme = s; document.documentElement.classList.toggle("dark", s === "dark"); document.documentElement.classList.toggle("light", s === "light"); }, scheme);
        await page.screenshot({ path: `${process.env.SHOTS}/switch-${engine.name()}-${scheme}.png` });
      }
      await page.getByRole("button", { name: "Get verified for security work" }).click();
      assert.match(await page.evaluate(() => window.opened), /cyber-verification-program$/);

      await send("Go on", 2);
      assert.equal(await page.evaluate(() => sent[1]), "claude-opus-4-8", "the chat stays on the model that answered");
      await page.evaluate(() => text("Going on."));
      await finish();
      await page.getByRole("button", { name: "Go back to Opus 5.6" }).click();
      assert.equal(await notice.count(), 0);
      assert.equal(await model.innerText(), before);
      await send("Once more", 3);
      assert.equal(await page.evaluate(() => sent[2]), await page.evaluate(() => sent[0]), "going back restores the model picked before");
      await refusal("one");
      await page.waitForTimeout(150);
      assert.equal(await notice.count(), 0, "a replayed switch stays closed");
      await page.evaluate(() => text("Second answer."));
      await refusal("two");
      await box.fill("Steer it");
      await page.getByRole("button", { name: "Send while running" }).waitFor();
      await page.getByRole("button", { name: "Go back to Opus 5.6" }).click();
      await page.getByRole("button", { name: "Send while running" }).waitFor({ state: "detached" });
      await box.fill("");
      await refusal("three");
      await page.getByRole("button", { name: "Keep Opus 4.8" }).click();
      assert.equal(await notice.count(), 0);
      assert.match(await model.innerText(), /Opus 4\.8/);
      await finish();
      assert.deepEqual(errors, []);
      await browser.close();
      console.log("ok", engine.name());
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
