const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54034, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connections.some(c => c.id === "cx")) {
          settings.connections.push({ id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" });
          settings.defaultConnectionId = settings.activeConnectionId = "cx";
          settings.model = "codex";
          settings.baseUrl = "codex://local";
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        }
        window.asked = [];
        const turn = [[5, JSON.stringify({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "The page is fixed. Should I add a test?" } })],
          [5, JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } })]];
        window.__HARNESS_REPLAY__ = { codex_chat: Array(9).fill(turn), static: {
          codex_models: [{ id: "gpt-6.1-sol", isDefault: true }, { id: "gpt-6.1-luna" }],
        } };
        const CHATS =`)
        .replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "complete_once") {
            window.asked.push([args.baseUrl, args.model, args.system ? "suggestion" : "title"]);
            return args.system ? "Yes, add a test" : "Login Page Fix";
          }`);
      await route.fulfill({ response, body });
    });
    const box = page.getByLabel("Message Alter", { exact: true });
    const asked = () => page.evaluate(() => window.asked);
    const send = async text => {
      await box.fill(text);
      await box.press("Enter");
      await page.getByText("The page is fixed. Should I add a test?").last().waitFor();
      await page.getByRole("button", { name: "Stop generating" }).waitFor({ state: "hidden" });
    };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await box.waitFor();
    await page.keyboard.press("Meta+n");
    await page.getByRole("button", { name: /Model and reasoning$/ }).filter({ hasText: "Codex" }).waitFor();
    await send("Please fix the page where people sign in");
    await page.getByText("Login Page Fix", { exact: true }).first().waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(await asked(), [["codex://local", "gpt-6.1-luna", "title"]]);

    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    await page.getByRole("combobox", { name: "Suggest the next message" }).click();
    await page.getByRole("option", { name: "All chats" }).click();
    if (process.env.ALTER_SMALL_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SMALL_SHOTS}/general-settings-light.png` });
    await page.keyboard.press("Escape");
    await send("Go on");
    await page.getByText("Yes, add a test").waitFor();
    if (process.env.ALTER_SMALL_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SMALL_SHOTS}/codex-suggestion-light.png` });
    await box.press("Tab");
    assert.equal(await box.inputValue(), "Yes, add a test");
    assert.deepEqual((await asked()).slice(1), [["codex://local", "gpt-6.1-luna", "suggestion"]]);
    assert.deepEqual(errors, []);
    console.log("Passed Codex chat titles and the opt in for Codex suggestions, both on the small model.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
