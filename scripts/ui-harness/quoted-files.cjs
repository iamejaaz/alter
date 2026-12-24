const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53082, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 920, height: 720 } });
    page.setDefaultTimeout(6000);
    const original = "The login form sends mobile users to the home page.";
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.requests = [];
        localStorage.setItem("alter.skills", JSON.stringify([{ id: "daily", name: "Daily notes", description: "", instructions: "Write three bullets" }]));
        window.__HARNESS_CHATS__[0].messages = [
          { role: "user", content: "Check the redirect." },
          { role: "assistant", content: ${JSON.stringify(original)} },
        ];
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "stream_chat") {
            requests.push(JSON.parse(args.body).messages.at(-1).content);
            if (requests.length === 1 || requests.length === 4) throw "HTTP 401: The request failed.";
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    const button = name => page.getByRole("button", { name, exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    const last = page.locator('[data-chat-message="user"]').last();
    const select = async () => {
      await page.getByText(original, { exact: true }).first().scrollIntoViewIfNeeded();
      await page.locator("[data-role=assistant] p").first().evaluate(el => {
        window.getSelection().selectAllChildren(el);
        el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      await button("Reply").click();
    };
    await select();
    await box.fill("Can you check this?");
    await box.press("Enter");
    await button("Retry").click();
    await button("Send message").waitFor();
    assert.deepEqual(await page.evaluate(() => window.requests), Array(2).fill("> " + original + "\n\nCan you check this?"));
    await last.getByText(original, { exact: true }).waitFor();
    await select();
    const file = page.locator("input[type=file]").first();
    await file.setInputFiles({ name: "log.txt", mimeType: "text/plain", buffer: Buffer.from("a".repeat(200000) + "end") });
    const limit = "First 200,000 characters only";
    await page.getByRole("status").filter({ hasText: limit }).waitFor();
    await button("Send message").click();
    await button("Send message").waitFor();
    await last.getByText(original, { exact: true }).waitFor();
    await last.getByText(limit, { exact: true }).waitFor();
    const sent = await page.evaluate(() => window.requests.at(-1));
    assert.ok(sent.startsWith("> " + original));
    assert.ok(sent.includes(limit));
    assert.ok(sent.endsWith("a".repeat(200000)));
    await select();
    await box.fill("summarize /dai");
    await box.press("Tab");
    await box.press("Enter");
    await button("Retry").click();
    await button("Send message").waitFor();
    const [first, retry] = await page.evaluate(() => window.requests.slice(3));
    assert.equal(first, retry);
    assert.ok(first.startsWith("> " + original + "\n\n"));
    assert.match(first, /Write three bullets\n\nRequest: summarize$/);
    await last.getByText(original, { exact: true }).waitFor();
    assert.ok((await last.textContent()).includes("/daily-notes summarize"));
    await box.fill("Draft to keep");
    await last.getByRole("button", { name: "Edit message" }).click();
    await box.fill("/daily-notes revise");
    await box.press("Enter");
    await button("Send message").waitFor();
    assert.equal(await box.inputValue(), "Draft to keep");
    assert.equal(await button("Cancel").count(), 0);
    assert.equal(await page.evaluate(() => window.requests.at(-1)), first.replace(/summarize$/, "revise"));
    console.log("Passed quoted retry, file-only reply and excerpt notice checks.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
