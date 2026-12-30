const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54322, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const first = sidebar.getByText("Fix the login redirect", { exact: true });
    const second = sidebar.getByText("Weekly report draft", { exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const remove = button("Remove sample.png");
    const attach = () => page.locator("input[type=file]").first().setInputFiles({
      name: "sample.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
    });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].messages = [
          { role: "user", content: "Check the redirect" },
          { role: "assistant", content: "The redirect should preserve the settings page." },
        ];
        window.__HARNESS_CHATS__[1].connectionId = "conn-api";
        window.__HARNESS_CHATS__[1].model = "example-model";
        if (sessionStorage.testHistory) {
          Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
          window.__HARNESS_CHATS__[0].messages = [
            { role: "user", content: "Is this ready?", quote: "Example quote" },
            { role: "assistant", content: String.fromCharCode(96).repeat(3) + "html\\n<b>Example</b>\\n" + String.fromCharCode(96).repeat(3) },
            { role: "tool", content: "", handoff: { id: "gone", title: "Check title", summary: "Retained" } },
          ];
        }
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_attachment" && window.blockAttachment) await new Promise(r => window.resume = r);
          if (cmd === "save_attachment") return void ((window.pictures ??= {})[args.id] = args.dataUrl);
          if (cmd === "load_attachment") return window.pictures[args.id];
          if (cmd === "save_conversations") {
            for (const [, raw] of args.changed) {
              const chat = JSON.parse(raw);
              if (chat.messages.some(m => m.content === "Queued question")) window.saved = chat.messages;
            }
          }
          if (cmd === "stream_chat") (window.requests ??= []).push(JSON.parse(args.body).messages.at(-1));
        `).replace("await sleep(at.delay ?? 60);", `
          if (key === "stream" && !window.streamReleased) await new Promise(resolve => window.releaseStream = resolve);
          else if (key !== "stream") await sleep(at.delay ?? 60);
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await first.waitFor();
    await page.keyboard.press("Meta+n");
    await box.fill("Temporary reminder");
    await button("Attach or schedule").click();
    await button("Send later").click();
    await page.getByText("Tomorrow morning", { exact: true }).click();
    await sidebar.getByText("Temporary reminder", { exact: true }).waitFor();
    await button("Remove scheduled message").click();
    await sidebar.getByText("Temporary reminder", { exact: true }).waitFor({ state: "hidden" });
    await first.click();
    await box.fill("First");
    await page.keyboard.type(" draft https://example.test/ticket/123");
    assert.equal(await box.inputValue(), "First draft https://example.test/ticket/123");
    await second.click();
    await box.fill("Second draft");
    await button("Edit message").first().click();
    await box.fill("Pending edit");
    await page.reload();
    await second.click();
    assert.equal(await box.inputValue(), "Pending edit");
    await button("Cancel").click();
    assert.equal(await box.inputValue(), "Second draft");
    await box.press("Enter");
    await button("Send message").waitFor();
    await page.reload();
    await second.click();
    assert.equal(await box.inputValue(), "");
    await first.click();
    assert.equal(await box.inputValue(), "First draft https://example.test/ticket/123");
    assert.equal(await page.locator("time[data-message-time]").count(), 0);
    await box.fill("Review the redirect tomorrow");
    await button("Attach or schedule").click();
    await button("Send later").click();
    await page.getByText("Tomorrow morning", { exact: true }).click();
    const scheduledEdit = button("Edit");
    await scheduledEdit.waitFor();
    assert.equal(await scheduledEdit.isEnabled(), true);
    await scheduledEdit.click();
    const edit = page.getByLabel("Scheduled message", { exact: true });
    await edit.fill("Revised reminder");
    await edit.press("Enter");
    await button("Save").click();
    await page.getByText("Revised reminder", { exact: false }).first().waitFor();
    await scheduledEdit.click();
    assert.equal(await edit.inputValue(), "Revised reminder");
    await button("Cancel edit").click();
    const draft = "Draft question about the refund";
    await box.fill(draft);
    assert.equal(await scheduledEdit.isEnabled(), false);
    await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    assert.equal(await box.inputValue(), draft);
    await attach();
    await remove.waitFor();
    await button("Edit message").first().click();
    await button("Attach or schedule").click();
    assert.equal(await button("Send later").isEnabled(), false);
    await box.click();
    await second.click();
    assert.equal(await button("Cancel").count(), 0);
    await first.click();
    assert.equal(await box.inputValue(), "Check the redirect");
    await button("Cancel").click();
    assert.equal(await box.inputValue(), draft);
    await remove.waitFor();
    await page.locator("[data-role=assistant] p").first().evaluate(el => {
      window.getSelection().selectAllChildren(el);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await button("Start a side chat").click();
    const quote = page.getByTitle("Drop the quote");
    await quote.waitFor();
    const bar = quote.locator("..");
    assert.equal((await bar.boundingBox()).height, 28);
    const preview = bar.locator("span[title]");
    assert.equal(await preview.getAttribute("title"), await preview.textContent());
    assert.equal(await preview.evaluate(el => getComputedStyle(el).textOverflow), "ellipsis");
    if (process.env.ALTER_TASK_SHOTS) await page.screenshot({ path: process.env.ALTER_TASK_SHOTS + "/reply.png" });
    await first.click();
    await remove.click();
    assert.equal(await quote.count(), 0);
    await page.evaluate(() => window.blockAttachment = true);
    await attach();
    await page.waitForFunction(() => !!window.resume);
    assert.equal(await button("Send message").isEnabled(), false);
    await second.click();
    await box.fill("An unrelated follow-up");
    assert.equal(await button("Send message").isEnabled(), true);
    await page.evaluate(() => { window.blockAttachment = false; window.resume(); });
    await first.click();
    await remove.waitFor();
    await box.fill("demo stream");
    await box.press("Enter");
    await page.getByTitle("Stop and pause queue (Esc)").waitFor();
    await page.getByRole("status").filter({ hasText: "Writing response" }).waitFor();
    await box.fill("Queued question");
    await attach();
    await remove.waitFor();
    await button("Queue").click();
    await button("Remove queued message").waitFor();
    await second.click();
    await page.evaluate(() => { window.streamReleased = true; window.releaseStream(); });
    await page.waitForFunction(() => window.requests?.length >= 2, null, { timeout: 25000 });
    assert.equal(await box.inputValue(), "An unrelated follow-up");
    const sent = await page.evaluate(() => window.requests.map(r => r.content));
    assert.deepEqual(sent.map(parts => parts[0].text), ["demo stream", "Queued question"]);
    for (const parts of sent) assert.match(parts[1].image_url.url, /^data:image\/png;base64,/);
    await page.waitForFunction(() => window.saved?.at(-1)?.role === "assistant" && window.saved.at(-1).content);
    const stamps = await page.evaluate(() => window.saved.slice(2).filter(m => m.role !== "tool").map(m => m.createdAt));
    assert.ok(stamps.length >= 4 && stamps.every(Number.isFinite));
    await first.click();
    await box.focus();
    await page.mouse.move(0, 0);
    for (const role of ["user", "assistant"]) {
      const message = page.locator(`[data-chat-message="${role}"]`).last();
      const time = message.locator("time[data-message-time]");
      const copy = message.getByRole("button", { name: "Copy message", exact: true });
      await time.waitFor();
      await page.waitForFunction(el => getComputedStyle(el).opacity === "0", await time.elementHandle());
      const before = await copy.boundingBox();
      await message.hover();
      await page.waitForFunction(el => getComputedStyle(el).opacity === "1", await time.elementHandle());
      assert.deepEqual(await copy.boundingBox(), before);
      await page.mouse.move(0, 0);
      await page.waitForFunction(el => getComputedStyle(el).opacity === "0", await time.elementHandle());
      await copy.focus();
      await page.waitForFunction(el => getComputedStyle(el).opacity === "1", await time.elementHandle());
      assert.ok(await time.evaluate(el => el.title && el.textContent === new Date(el.dateTime).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })));
      assert.ok(stamps.includes(Date.parse(await time.getAttribute("datetime"))));
      await box.focus();
    }
    await second.click();
    const confirm = page.getByRole("alertdialog");
    const openDelete = async () => {
      await first.hover();
      await button("More actions for Fix the login redirect").click();
      await button("Delete").click();
      await confirm.waitFor();
    };
    await openDelete();
    for (const key of ["Tab", "Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      assert(await confirm.evaluate(el => el.contains(document.activeElement)));
    }
    await page.keyboard.press("Enter");
    await confirm.waitFor({ state: "hidden" });
    assert(await first.isVisible());
    await first.click();
    await box.fill("Remove this draft");
    await second.click();
    await openDelete();
    await box.focus();
    await page.keyboard.press("Enter");
    assert(await confirm.isVisible());
    await confirm.getByRole("button", { name: "Delete" }).focus();
    await page.keyboard.press("Enter");
    await first.waitFor({ state: "hidden" });
    await page.reload();
    await first.click();
    assert.equal(await box.inputValue(), "");
    await page.evaluate(() => { sessionStorage.testHistory = "yes"; });
    await page.reload();
    await first.click();
    await page.getByRole("button", { name: /Chat deleted/ }).waitFor();
    assert.ok(await page.getByRole("button", { name: /Chat deleted/ }).isDisabled());
    await page.keyboard.press("Meta+k");
    await page.getByPlaceholder("Search chats, models, actions…").fill("Copy chat as Markdown");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.copied?.includes("> Example quote\n\nIs this ready?"));
    await button("Preview html").click();
    await button("Close preview").waitFor();
    await second.click();
    await button("Close preview").waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("Edit, IME, quote, attachment, progress, timestamps and background queue checks passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
