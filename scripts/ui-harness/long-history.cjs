const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53294, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1360, height: 820 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[1] = { ...window.__HARNESS_CHATS__[0], id: "chat-2", title: "History check" };
        window.__HARNESS_CHATS__[1].messages = Array.from({ length: 500 }, (_, i) => [
          { role: "user", content: "Inspect file number " + i },
          { role: "assistant", content: "**Review " + i + "**\\n\\n- Found two paths.\\n- Checked both branches.\\n\\n\x60\x60\x60ts\\nconst status = true;\\n\x60\x60\x60" },
        ]).flat();
        window.__HARNESS_CHATS__.push({ ...window.__HARNESS_CHATS__[0], id: "chat-report", title: "Long report", messages: [
          { role: "user", content: "Check everything" + "\\n- one more part to check".repeat(90) },
          ...Array.from({ length: 28 }, (_, i) => [{ role: "assistant", content: "Checked part " + i + ". ".padEnd(160, "word ") }, { role: "tool", content: "Read file " + i }]).flat(),
          { role: "assistant", content: Array.from({ length: 40 }, (_, i) => "### Finding " + i + "\\n\\n- " + "detail ".repeat(30)).join("\\n\\n") + "\\n\\n## Summary\\n\\nAll parts work." },
        ] });
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "stream_chat") window.sentHistory = JSON.parse(args.body).messages;
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const chat = page.getByLabel("Chat sidebar").getByText("History check", { exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const rows = page.locator("[data-chat-message]");
    await chat.waitFor();
    await page.getByLabel("Chat sidebar").getByText("Long report", { exact: true }).click();
    await page.getByText("Checked part 27").waitFor();
    await page.waitForTimeout(400);
    const ending = await page.getByText("All parts work.", { exact: true }).boundingBox();
    assert.ok(ending && ending.y > 0 && ending.y < 820, "the end of a long report is in view");
    const start = Date.now();
    await chat.click();
    await page.getByText("Review 499", { exact: true }).waitFor();
    const open = Date.now() - start;
    assert.equal(await rows.count(), 80);
    await box.focus();
    const initialHeight = (await box.boundingBox()).height;
    for (const prefix of ["Check /tmp/project and ", "@nobody please review "]) {
      await box.fill(prefix);
      await box.evaluate(el => {
        window.heightReads = 0;
        const get = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight").get;
        Object.defineProperty(el, "scrollHeight", { configurable: true, get() {
          window.heightReads++;
          return get.call(this);
        } });
      });
      const phrase = "this example ".repeat(12);
      await page.keyboard.type(phrase);
      assert.equal(await box.inputValue(), prefix + phrase);
      await page.waitForFunction(height => document.querySelector('textarea[aria-label="Message Alter"]').clientHeight > height, initialHeight);
      assert.ok(await page.evaluate(() => window.heightReads < 80));
      await box.evaluate(el => { delete el.scrollHeight; });
    }
    await box.fill("");
    await page.waitForFunction(height => document.querySelector('textarea[aria-label="Message Alter"]').clientHeight <= height, initialHeight);
    const before = Date.now();
    await page.keyboard.type("demo stream");
    assert.equal(await box.inputValue(), "demo stream");
    console.log({ open, typing: Date.now() - before, rows: await rows.count(), nodes: await page.locator(".chat-flow *").count() });
    const link = " https://example.test/tickets/12345?view=review-789";
    const block = "\nनमस्ते 👋  café @Claude /tmp/project";
    await page.keyboard.type(link);
    await page.keyboard.insertText(block);
    await box.evaluate(el => el.setSelectionRange(4, 4));
    await page.keyboard.type(" 123");
    await page.keyboard.press("Backspace");
    const expected = "demo 12 stream" + link + block;
    assert.equal(await box.inputValue(), expected);
    await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
    await chat.click();
    await page.waitForFunction(text => document.querySelector('textarea[aria-label="Message Alter"]')?.value === text, expected);
    await box.evaluate(el => el.setSelectionRange(4, 7));
    await page.keyboard.press("Backspace");
    await box.press("Enter");
    await page.getByText(/Here is a longer answer/).first().waitFor();
    assert.equal(await page.evaluate(() => window.sentHistory.at(-1).content), "demo stream" + link + block);
    assert.ok(await page.evaluate(() => window.sentHistory.some(m => m.content === "Inspect file number 0")));
    const viewport = page.locator("main > .overflow-y-auto").last();
    const scroll = await viewport.evaluate(async el => {
      el.scrollTop -= 700;
      const top = el.scrollTop;
      const start = performance.now();
      let frames = 0;
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        frames++;
      } while (performance.now() - start < 1000);
      return { top, drift: el.scrollTop - top, frames, elapsed: performance.now() - start };
    });
    console.log(scroll);
    await page.getByText(/the mobile layout/).first().waitFor();
    await page.getByRole("button", { name: "Scroll to bottom" }).click();
    await page.getByRole("button", { name: "Scroll to bottom" }).waitFor({ state: "hidden" });
    assert.ok(await rows.count() <= 80);
    assert.ok(scroll.top > 0);
    assert.ok(Math.abs(scroll.drift) < 2);
    await viewport.evaluate(el => el.scrollTop = 0);
    const first = await rows.first().innerText();
    const anchor = rows.filter({ hasText: first.split("\n").find(line => line.trim() && !/^(You|Alter)$/.test(line)) }).first();
    const top = (await anchor.boundingBox()).y;
    await page.getByRole("button", { name: "Show earlier messages" }).click();
    assert.ok(await rows.count() > 80);
    const checkPosition = async label => {
      const delta = (await anchor.boundingBox()).y - top;
      console.log(label, delta);
      assert.ok(Math.abs(delta) < 2);
    };
    await checkPosition("Paging delta");
    await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
    await chat.click();
    await checkPosition("Chat switch delta");
    await page.keyboard.press("ControlOrMeta+f");
    const find = page.getByLabel("Find in chat", { exact: true });
    await find.waitFor();
    assert.ok(await rows.count() <= 160);
    await find.press("Escape");
    await find.waitFor({ state: "hidden" });
    const after = (await anchor.boundingBox()).y;
    console.log("Empty Find scroll delta", after - top);
    assert.ok(Math.abs(after - top) < 2);
    assert.ok(await rows.count() <= 160);
    await page.keyboard.press("ControlOrMeta+f");
    await find.fill("Inspect file number 0");
    await page.locator(".chat-match").waitFor();
    assert.ok(await rows.count() <= 160);
    await find.press("Escape");
    await page.getByText("Inspect file number 0", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Scroll to bottom" }).click();
    await page.waitForFunction(() => document.querySelectorAll("[data-chat-message]").length <= 80);
    await page.getByText(/the mobile layout/).first().waitFor();
    await page.keyboard.press("ControlOrMeta+f");
    await find.fill("Inspect file number 0");
    await page.locator(".chat-match").waitFor();
    await page.getByRole("button", { name: "Scroll to bottom" }).click();
    await page.getByRole("button", { name: "Scroll to bottom" }).waitFor({ state: "hidden" });
    await find.press("Escape");
    await page.waitForFunction(() => document.querySelectorAll("[data-chat-message]").length <= 80);
    assert.deepEqual(errors, []);
    console.log("Earlier pages, chat switching, search and return to latest passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
