const { webkit, chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54412, host: "127.0.0.1", hmr: false }, logLevel: "error",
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
        const body = (await response.text()).replace("claude_code: (a) => replay(\"claude_code\", a),", `claude_code: (a) => {
          const ch = callbacks.get(a.onChunk.id);
          let index = 0;
          const say = window.say = event => ch({ message: JSON.stringify(event), index: index++ });
          const own = text => say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
          window.mainText ??= own;
          window.text = own;
          return new Promise(resolve => (window.ends ??= {})[a.convId] = resolve);
        },
        save_conversations: async (a) => { window.saved = a; await sleep(5); return null; },`).replace("save_conversations: () => null,", "").replace("cancelled.add(a.id);", "window.ends?.[a.id]?.(null);");
        await route.fulfill({ response, body });
      });
      await page.addInitScript(() => {
        window.renders = 0;
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (...args) => { if (args[0] === "field-sizing") window.renders++; return supports(...args); };
      });
      await page.goto(server.resolvedUrls.local[0], { waitUntil: "domcontentloaded", timeout: 60000 });
      const sidebar = page.getByLabel("Chat sidebar");
      const box = page.getByLabel("Message Alter", { exact: true });
      const chat = sidebar.getByText("Weekly report draft", { exact: true });
      const other = sidebar.getByText("Fix the login redirect", { exact: true });
      const start = async text => {
        await box.fill(text);
        await box.press("Enter");
        await page.waitForFunction(() => window.text);
      };
      const answer = page.locator(".chat-flow [data-chat-message=assistant]").last();
      const saved = () => page.evaluate(() => {
        const texts = [...(window.saved?.changed ?? []), ...(window.saved?.tails ?? [])].map(([, text]) => text);
        return texts.join("\n");
      });

      await chat.click();
      await start("Write the report");
      await page.evaluate(() => text("First words"));
      await answer.getByText("First words").waitFor();
      await page.evaluate(() => text(" and the second part."));
      await answer.getByText("First words and the second part.").waitFor();
      await page.evaluate(() => {
        text(" Last bit before closing.");
        return new Promise(resolve => {
          const seen = setInterval(() => {
            if (!document.querySelector(".chat-flow").textContent.includes("Last bit before closing.")) return;
            clearInterval(seen);
            window.saved = undefined;
            window.dispatchEvent(new Event("pagehide"));
            resolve();
          }, 1);
        });
      });
      await page.waitForFunction(() => window.saved);
      assert.match(await saved(), /second part\. Last bit before closing\./, "closing keeps the newest text");

      await other.click();
      await page.evaluate(() => text(" Written while away."));
      await page.waitForTimeout(60);
      await chat.click();
      await answer.getByText("Last bit before closing. Written while away.").waitFor();

      await page.evaluate(() => {
        text(" Before the step.");
        say({ type: "stream_event", event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Bash", input: {} } } });
        say({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":"npm test"}' } } });
        say({ type: "stream_event", event: { type: "content_block_stop", index: 1 } });
        text("After the step.");
      });
      await page.getByText("Written while away. Before the step.").waitFor();
      await page.locator(".chat-flow [data-chat-message=assistant]").last().getByText("After the step.", { exact: true }).waitFor();
      assert.equal(await page.getByText("Before the step.").count(), 1);

      const pieces = await page.evaluate(async () => {
        const before = window.renders;
        let frames = 0;
        for (const until = performance.now() + 1500; performance.now() < until; frames++) {
          text(" word");
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return { frames, renders: window.renders - before };
      });
      assert.ok(pieces.frames > 20 && pieces.renders > 0 && pieces.renders <= 16, JSON.stringify(pieces));

      await page.evaluate(() => { window.text = undefined; });
      await start("/btw What is left?");
      const card = page.getByRole("region", { name: "Side question" });
      await page.evaluate(() => text("Side words"));
      await card.getByText("Side words").waitFor();
      const side = await page.evaluate(async () => {
        const shown = new Set();
        const before = window.renders;
        const answer = document.querySelector('[aria-label="Side question"] .prose-alter');
        for (const until = performance.now() + 1500; performance.now() < until;) {
          text(" more");
          await new Promise(resolve => requestAnimationFrame(resolve));
          shown.add(answer.textContent);
        }
        return { shown: shown.size, renders: window.renders - before };
      });
      assert.ok(side.shown > 16 && side.renders < side.shown / 2, "a side answer grows smoothly " + JSON.stringify(side));
      await page.waitForFunction(() => window.saved);
      await card.getByRole("button", { name: "Stop" }).click();
      await card.getByRole("button", { name: "Stop" }).waitFor({ state: "detached" });

      await page.evaluate(() => mainText(" The very end."));
      await answer.getByText("The very end.").waitFor();
      await page.getByRole("button", { name: "Stop generating" }).click();
      await page.locator(".live-dots").waitFor({ state: "detached" });
      await answer.getByText("The very end.").waitFor();
      assert.deepEqual(errors, []);
      console.log(engine.name(), "live text", pieces, side);
      await browser.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
