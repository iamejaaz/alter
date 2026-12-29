const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54033, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    let off = false;
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connections.some(c => c.id === "cx")) {
          settings.connections.push({ id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
        }
        Object.assign(window.__HARNESS_CHATS__[0], { connectionId: "cx", model: "codex" });
        window.requests = [];
        window.fastChecks = 0;
        const claude = [[5, JSON.stringify({ type: "result", result: "Done." })]];
        const codex = [[5, JSON.stringify({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "Done." } })],
          [5, JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } })]];
        window.__HARNESS_REPLAY__ = { claude_code: Array(9).fill(claude), codex_chat: Array(9).fill(codex), static: {
          claude_models: { models: ["claude-opus-5-5", "claude-sonnet-5-5"], fast: ${off ? "[]" : '["claude-opus-5-5", "default"]'} },
          codex_models: [
            { id: "gpt-6.1-sol", displayName: "GPT-6.1 Sol", isDefault: true, serviceTiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }] },
            { id: "gpt-6.1-astra", displayName: "GPT-6.1 Astra", serviceTiers: [] },
          ],
        } };
        const CHATS =`)
        .replace("log.push(cmd);", `log.push(cmd); if (cmd === "claude_models") window.fastChecks++; if (cmd === "claude_code" || cmd === "codex_chat") window.requests.push([cmd, args.model, args.speed]);`);
      await route.fulfill({ response, body });
    });
    const open = title => page.getByText(title, { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    const menu = page.getByRole("button", { name: /Model and reasoning$/ });
    const speed = page.getByRole("combobox", { name: "Speed", exact: true });
    const pick = async (field, option) => {
      await page.getByRole("combobox", { name: field, exact: true }).click();
      await page.getByRole("option", { name: option }).click();
    };
    const send = async expected => {
      const count = await page.evaluate(() => window.requests.length);
      await box.fill("Go on");
      await box.press("Enter");
      await page.waitForFunction(n => window.requests.length > n, count);
      assert.deepEqual((await page.evaluate(() => window.requests)).at(-1), expected);
      await page.getByRole("button", { name: "Stop generating" }).waitFor({ state: "hidden" });
    };
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    for (const [title, cmd, model, tier, plain, plainModel, field] of [
      ["Fix the login redirect", "codex_chat", "codex", "priority", "GPT-6.1 Astra", "gpt-6.1-astra", "Codex model"],
      ["Weekly report draft", "claude_code", "claude-code", "fast", "Sonnet 5.5", "claude-sonnet-5-5", "Claude Code model"],
    ]) {
      await open(title);
      await send([cmd, model, null]);
      await menu.click();
      await speed.waitFor();
      await pick("Speed", /^Fast/);
      if (process.env.ALTER_SPEED_SHOTS) for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await speed.click();
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${process.env.ALTER_SPEED_SHOTS}/speed-${tier}-${colorScheme}.png` });
        await page.keyboard.press("Escape");
        if (!await speed.isVisible()) await menu.click();
      }
      await page.keyboard.press("Escape");
      assert.match(await menu.innerText(), /Fast/);
      await send([cmd, model, tier]);
      await page.keyboard.press("Meta+n");
      assert.doesNotMatch(await menu.innerText(), /Fast/);
      await open(title);
      assert.match(await menu.innerText(), /Fast/);
      await menu.click();
      await pick(field, plain);
      await speed.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await send([cmd, plainModel, ""]);
    }
    off = true;
    await page.reload();
    await open("Weekly report draft");
    for (let i = 0; i < 3; i++) {
      await menu.click();
      await page.getByRole("combobox", { name: "Claude Code model" }).waitFor();
      await page.waitForTimeout(200);
      assert.equal(await speed.count(), 0);
      await page.keyboard.press("Escape");
    }
    assert.equal(await page.evaluate(() => window.fastChecks), 1);
    assert.deepEqual(errors, []);
    console.log("Passed the speed choice for Codex and Claude Code, models without it, new chats and model changes.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
