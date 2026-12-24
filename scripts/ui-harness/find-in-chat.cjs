const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52984, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 720, height: 560 } });
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const lines = Array.from({ length: 40 }, (_, i) => i === 39 ? "lastNeedle" : "line " + i);
    const messages = [
      { role: "user", content: "firstNeedle" },
      { role: "assistant", content: ["```text", ...lines, "```"].join("\n") },
    ];
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].messages = ${JSON.stringify(messages)};
        localStorage.setItem("alter.skills", JSON.stringify([
          { id: "hindi", name: "सारांश", description: "", instructions: "Summarize in Hindi" },
        ]));
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "stream_chat") window.sent = JSON.parse(args.body).messages.at(-1).content;
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const sidebar = page.getByLabel("Chat sidebar");
    const origin = sidebar.getByText("Fix the login redirect", { exact: true });
    const button = name => page.getByRole("button", { name, exact: true });
    if (await sidebar.isHidden()) await button("Work").click();
    await origin.click();
    await button("Show more").waitFor();
    await page.keyboard.press("ControlOrMeta+f");
    const find = page.getByLabel("Find in chat", { exact: true });
    await find.fill("firstNeedle");
    await page.locator(".chat-match").waitFor();
    const bar = await page.getByRole("search").boundingBox();
    const top = await page.locator(".chat-match").boundingBox();
    assert(top.y >= bar.y + bar.height);
    await find.fill("lastNeedle");
    await button("Show less").waitFor();
    const visible = await page.locator(".chat-match pre code").evaluate(el => {
      const range = document.createRange();
      range.setStart(el.lastChild, el.lastChild.length - 3);
      range.setEnd(el.lastChild, el.lastChild.length - 2);
      const rect = range.getBoundingClientRect();
      const viewport = el.closest("main > .overflow-y-auto").getBoundingClientRect();
      return rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    });
    assert(visible);
    await find.press("Escape");
    await button("Show less").click();
    await button("Show more").waitFor();
    await page.setViewportSize({ width: 1280, height: 820 });
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("/सार");
    await page.getByText("/सारांश", { exact: true }).waitFor();
    await box.press("Tab");
    assert.equal(await box.inputValue(), "/सारांश ");
    await box.press("Enter");
    await page.waitForFunction(() => window.sent?.includes("Summarize in Hindi"));
    await button(/Chat folder and project$/).click();
    const project = page.getByTitle("Project for this chat");
    assert.match(await project.textContent(), /By folder/);
    await project.click();
    await page.getByRole("option", { name: "No project", exact: true }).click();
    await sidebar.getByRole("combobox", { name: "Project", exact: true }).click();
    await page.getByRole("option", { name: "Demo", exact: true }).click();
    await origin.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("Find visibility, code expansion, Unicode skill dispatch and explicit project removal passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
