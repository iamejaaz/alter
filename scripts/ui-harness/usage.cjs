const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52838, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1250, height: 780 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.clock.install({ time: new Date() });
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const entry = event => [5, JSON.stringify(event)];
    const replay = {
      stream_chat: [
        [
          entry({ choices: [{ delta: { content: "Reply with counts." }, finish_reason: "stop" }] }),
          entry({ choices: [], usage: { prompt_tokens: 423, completion_tokens: 19, prompt_tokens_details: { cached_tokens: 0 } } }),
          [5, "data: [DONE]"],
        ],
        [entry({ choices: [{ message: { content: "Partial counts." } }], usage: { prompt_tokens: 27, completion_tokens: -2 } })],
        [entry({ choices: [{ message: { content: "No counts." } }], usage: { prompt_tokens: "unknown" } })],
      ],
      claude_code: [[
        entry({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: {
          five_hour: { utilization: 0.12, resetsAt }, seven_day: { utilization: 0.18, resetsAt: resetsAt + 86400 },
        } } }),
        entry({ type: "result", result: "Claude finished.", total_cost_usd: 1.23 }),
      ]],
      codex_chat: [[
        entry({ method: "account/rateLimits/updated", params: { rateLimits: {
          limitId: "codex", primary: { windowDurationMins: 10080, usedPercent: 37, resetsAt }, secondary: null,
        } } }),
        entry({ method: "item/agentMessage/delta", params: { itemId: "m", delta: "Codex finished." } }),
        entry({ method: "turn/completed", params: { turn: { status: "completed" } } }),
      ]],
    };
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_REPLAY__ = ${JSON.stringify(replay)};
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id: "cx", baseUrl: "codex://local", model: "codex", name: "Codex", apiKey: "" });
        settings.connections.push({ id: "cc-key", baseUrl: "claude-code://local", model: "claude-code", name: "Claude Code (API)", apiKey: "fixture" });
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        window.__HARNESS_CHATS__[0].connectionId = "cx";
        window.__HARNESS_CHATS__[0].model = "codex";
        window.__HARNESS_CHATS__.push(
          { id: "keyed", title: "Keyed chat", connectionId: "cc-key", messages: [], createdAt: Date.now() },
          { id: "api", title: "API chat", connectionId: "conn-api", messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi!" }], createdAt: Date.now() }
        );
        const CHATS =`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const dialog = page.getByRole("dialog", { name: "Usage" });
    const send = async text => {
      const box = page.getByLabel("Message Alter", { exact: true });
      await box.fill(text);
      await page.getByRole("button", { name: "Send message", exact: true }).click();
    };
    const check = async (title, expected, excluded, counts) => {
      await page.getByText(title, { exact: true }).first().click();
      await send("/usage");
      await dialog.waitFor();
      const text = await dialog.innerText();
      if (counts) assert.deepEqual(await dialog.locator("dd").allTextContents(), counts);
      for (const label of expected) assert(text.includes(label), text);
      for (const label of [...excluded, "API-equivalent cost", "context tokens", "$1.23"]) assert(!text.includes(label), text);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    };
    const empty = () => check("Weekly report draft", ["Claude Code", "No reading yet"], ["Codex", "% used"]);
    await empty();
    for (const [title, name] of [["Weekly report draft", "Claude"], ["Fix the login redirect", "Codex"]]) {
      await page.getByText(title, { exact: true }).first().click();
      await send("Please reply.");
      await page.getByText(name + " finished.", { exact: true }).first().waitFor();
    }
    const composer = page.getByLabel("Message Alter", { exact: true });
    await composer.fill("Unsaved draft");
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    await dialog.waitFor();
    assert.equal(await dialog.locator("section").count(), 2);
    for (const [label, percent] of [["Codex", 37], ["Claude Code", 12]]) {
      const section = dialog.locator("section").filter({ hasText: label });
      assert((await section.innerText()).includes(percent + "% used"));
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await composer.inputValue(), "Unsaved draft");
    await page.keyboard.press("ControlOrMeta+=");
    await page.keyboard.press("ControlOrMeta+=");
    await page.getByLabel("Message Alter", { exact: true }).fill("/usage");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await dialog.waitFor();
    const text = await dialog.innerText();
    for (const label of ["Codex", "37% used", "Resets", "Read "]) assert(text.includes(label), text);
    assert.doesNotMatch(text, /Claude Code|12% used|18% used|API-equivalent cost|context tokens/);
    assert.equal(await dialog.getByText("No reading yet").count(), 1);
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width: 720, height: 560 });
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (process.env.ALTER_USAGE_SHOT) await page.screenshot({ path: process.env.ALTER_USAGE_SHOT });
    await page.setViewportSize({ width: 1250, height: 780 });
    await dialog.getByLabel("Close usage").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.locator("[data-chat-message]").getByText(/API-equivalent cost/).count(), 0);
    await check("Weekly report draft", ["Claude Code", "12% used", "18% used", "Resets"], ["Codex", "37% used"]);
    for (const title of ["Keyed chat", "API chat"]) {
      await check(title, ["Usage limits are unavailable for this connection."], ["Claude Code", "Codex", "% used"]);
    }
    const log = await page.evaluate(() => window.__HARNESS_LOG__);
    assert.deepEqual(log.filter(x => ["codex_chat", "claude_code", "stream_chat"].includes(x)), ["claude_code", "codex_chat"]);
    await page.reload();
    await check("Weekly report draft", ["Claude Code", "12% used", "18% used", "Read "], ["Codex", "37% used"]);
    await send("/usage");
    await dialog.getByText(/12% used/).waitFor();
    const expired = "Reset. Waiting for a new reading.";
    await page.clock.fastForward("01:00:00");
    await dialog.getByText(expired, { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /12% used/);
    assert.match(await dialog.innerText(), /18% used/);
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await check("Fix the login redirect", [expired, "No reading yet"], ["37% used", "Resets"]);
    await page.getByText("API chat", { exact: true }).first().click();
    const askApi = async answer => {
      await send("Check " + answer.toLowerCase());
      await page.getByText(answer, { exact: true }).waitFor();
      await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
    };
    await askApi("Reply with counts.");
    await check("API chat", ["Last request in this chat", "Input tokens", "Output tokens", "Cached input tokens"], ["Claude Code", "Codex", "% used"], ["423", "19", "0"]);
    await check("Weekly report draft", ["Claude Code"], ["Last request in this chat", "Input tokens"]);
    await page.getByText("API chat", { exact: true }).first().click();
    await askApi("Partial counts.");
    await check("API chat", ["Input tokens", "27"], ["Output tokens", "Cached input tokens", "423"]);
    await askApi("No counts.");
    await check("API chat", ["Usage limits are unavailable"], ["Input tokens", "Last request in this chat"]);
    const limits = answer => page.evaluate(answer => { window.__HARNESS_REPLAY__.static = { account_limits: answer }; }, answer);
    const checks = () => page.evaluate(() => window.__HARNESS_LOG__.filter(cmd => cmd === "account_limits").length);
    await page.clock.fastForward("00:02:00");
    const later = Date.now() + 9 * 3600000;
    await limits({ five_hour: { utilization: 44, resets_at: new Date(later).toISOString() }, seven_day: { utilization: 55, resets_at: new Date(later).toISOString() } });
    await page.getByText("Weekly report draft", { exact: true }).first().click();
    await send("/usage");
    await dialog.getByText(/44% used/).waitFor();
    await dialog.getByText(/55% used/).waitFor();
    if (process.env.ALTER_USAGE_SHOT) await page.screenshot({ path: process.env.ALTER_USAGE_SHOT.replace(".png", "-checked.png") });
    const before = await checks();
    await page.keyboard.press("Escape");
    await check("Weekly report draft", ["44% used", "55% used"], ["Could not check", "Checking…"]);
    assert.equal(await checks(), before);
    await page.clock.fastForward("00:02:00");
    await limits({ throws: "offline" });
    await send("/usage");
    await dialog.getByText(/^Could not check now\. Read /).waitFor();
    assert.match(await dialog.innerText(), /44% used/);
    if (process.env.ALTER_USAGE_SHOT) await page.screenshot({ path: process.env.ALTER_USAGE_SHOT.replace(".png", "-offline.png") });
    await page.keyboard.press("Escape");
    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    await limits({ limitId: "codex", primary: { windowDurationMins: 300, usedPercent: 21, resetsAt: later / 1000 }, secondary: { windowDurationMins: 10080, usedPercent: 63, resetsAt: later / 1000 } });
    await send("/usage");
    await dialog.getByText(/21% used/).waitFor();
    await dialog.getByText(/63% used/).waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed usage readings, reset times, keyboard dismissal, chat isolation and keeping readings after a restart.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
