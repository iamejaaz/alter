const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53081, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 720, height: 560 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    const url = page.getByLabel("Base URL", { exact: true });
    const api = page.getByLabel("API key", { exact: true });
    const model = page.getByRole("combobox", { name: "Model", exact: true });
    const reopen = async () => {
      await button("Settings").click();
      await button("Connections").click();
    };
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const LS =", "window.__HARNESS_CHATS__=[];window.__HARNESS_LS__={};const LS =");
      await route.fulfill({ response, body: body.replace('account: "user@example.com"', 'account: a.kind === "codex" ? "Logged in using ChatGPT" : "user@example.com"') });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await button("Claude Code").waitFor();
    for (const label of ["Claude Code", "Codex", "Custom API"]) {
      assert.equal(await button(label).getAttribute("aria-expanded"), "false");
    }
    for (const label of ["DeepSeek", "LM Studio", "Ollama", "Alter profile", "Terminal account"]) {
      assert.equal(await button(label).count(), 0);
    }
    const custom = async () => {
      if (await button("Add connection").isVisible()) await button("Add connection").click();
      await button("Custom API").click();
    };
    for (const provider of ["Claude Code", "Codex"]) {
      await button(provider).click();
      await button("Alter profile").waitFor();
      if (provider === "Codex") {
        await button("Terminal account").getByText("Available", { exact: true }).waitFor();
        assert.equal(await button("Use a Claude API key").count(), 0);
      }
      await button("Terminal account").click();
      assert.equal(await name.inputValue(), provider);
      await button("Cancel").click();
    }
    await button("Claude Code").click();
    await button("Use a Claude API key").click();
    assert.equal(await name.inputValue(), "Claude Code (API)");
    await api.waitFor();
    await button("Cancel").click();
    for (const [provider, port] of [["Ollama", 11434], ["LM Studio", 1234]]) {
      await custom();
      await button(provider).click();
      assert.equal(await url.inputValue(), `http://localhost:${port}/v1`);
      assert.equal(await api.inputValue(), "");
      assert.equal(await model.inputValue(), "");
      assert.ok(await button("Start chat").isDisabled());
      await model.click();
      assert.equal(await page.getByRole("option").count(), 0);
      await button("Find models").click();
      await page.getByText("2 models found. Choose one in Model.", { exact: true }).waitFor();
      await model.click();
      assert.deepEqual(await page.getByRole("option").allTextContents(), ["local-a", "local-b"]);
      if (provider === "Ollama") {
        await model.press("ArrowDown");
        await model.press("Enter");
        assert.equal(await model.inputValue(), "local-a");
      } else {
        await page.getByRole("option", { name: "local-b" }).click();
        assert.equal(await model.inputValue(), "local-b");
      }
      assert.ok(await button("Start chat").isEnabled());
      await page.getByText("Diagnostics", { exact: true }).click();
      await button("Test").click();
      await page.getByText("Test passed · 1.2 s").waitFor();
      await api.fill("test-key");
      await model.click();
      assert.equal(await page.getByRole("option").count(), 0);
      await api.fill("");
      await model.fill("");
      await url.fill("http://localhost:9000/v1");
      await button("Find models").click();
      await page.getByText("No models found. Enter a model ID manually.").waitFor();
      await model.fill("manual-id");
      assert.ok(await button("Start chat").isEnabled());
      await url.fill("https://localhost.example.com/v1");
      assert.ok(await button("Find models").isDisabled());
      await page.getByText("Diagnostics", { exact: true }).click();
      assert.ok(await button("Test").isDisabled());
      assert.ok(await button("Start chat").isDisabled());
      await button("Cancel").click();
      await button("Discard").click();
    }
    await custom();
    await button("Other").click();
    assert.equal(await url.inputValue(), "");
    for (const id of ["codex", "claude-code"]) {
      await model.fill(id);
      assert.equal(await page.getByRole("option", { name: id, exact: true }).count(), 0);
    }
    await url.fill("https://api.deepseek.com");
    await model.fill("deepseek");
    await page.getByRole("option").first().click();
    assert.match(await model.inputValue(), /deepseek/i);
    await model.fill("example-model");
    await page.getByText("Name", { exact: true }).click();
    assert.ok(await name.evaluate(el => el === document.activeElement));
    assert.equal(await name.getAttribute("placeholder"), "My connection");
    await name.fill("Sample");
    await api.fill("sample-only");
    const route = page.locator("#connection-route");
    await page.getByText("Diagnostics", { exact: true }).click();
    const base = "https://api.example.com/v1";
    for (const [path, protocol] of [["responses", "OpenAI Responses"], ["messages", "Anthropic Messages"]]) {
      await url.fill(`${base}/${path}/`);
      assert.ok((await route.innerText()).includes(protocol));
      for (const action of ["Find models", "Test", "Test stream", "Start chat"]) {
        assert.ok(await button(action).isDisabled());
      }
    }
    for (const path of ["/v1", "/v1/chat/completions/"]) {
      await url.fill(`https://hidden-user:hidden-pass@api.example.com${path}?key=hidden-token#hidden-section`);
      assert.doesNotMatch(await route.innerText(), /hidden-/);
      assert.ok(await button("Test").isDisabled());
      await button(`Use ${base}`).click();
      assert.equal(await url.inputValue(), base);
    }
    await url.fill(base + "/chat/completions");
    assert.match(await route.innerText(), /automatically/);
    await button(`Use ${base}`).click();
    assert.equal(await route.locator("code").innerText(), base + "/chat/completions");
    await button("Close settings").click();
    await reopen();
    assert.equal(await name.inputValue(), "Sample");
    assert.equal(await url.inputValue(), "https://api.example.com/v1");
    assert.equal(await model.inputValue(), "example-model");
    assert.equal(await api.inputValue(), "sample-only");
    assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes("sample-only")));
    await button("All connections").click();
    await button("Discard").waitFor();
    await page.keyboard.press("Escape");
    await button("Discard").waitFor({ state: "hidden" });
    assert.equal(await name.inputValue(), "Sample");
    await button("Start chat").click();
    await page.getByText("This server does not list example-model. Choose one of its models in Model, or save anyway.").waitFor();
    await button("Save anyway").click();
    await button(/Model and reasoning$/).waitFor();
    await reopen();
    await page.getByRole("region", { name: "Settings" }).getByText("Sample", { exact: true }).click();
    await page.getByText("Diagnostics", { exact: true }).click();
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
    const original = await saved();
    assert.equal(original.defaultConnectionId, original.connections[0].id);
    assert.equal(await button("Make default").count(), 0);
    assert.equal(await button("Save and make default").count(), 0);
    await button("Test").click();
    const failure = page.getByRole("alert").filter({ hasText: "HTTP 403" });
    await failure.waitFor();
    assert.match(await failure.innerText(), /Find models/);
    assert.doesNotMatch(await failure.innerText(), /[{}]/);
    await button("Find models").click();
    await page.getByText("2 models found. Choose one in Model.").waitFor();
    assert.equal(await model.inputValue(), "example-model");
    assert.ok(await button("Save").isDisabled());
    await model.click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["remote-a", "remote-b"]);
    await model.fill("remote-b");
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["remote-b"]);
    await model.press("Escape");
    await button("Find models").click();
    await page.getByText("2 models found. Choose one in Model.").waitFor();
    assert.equal(await model.inputValue(), "remote-b");
    await model.click();
    await page.getByRole("option", { name: "remote-a" }).click();
    await button("Test").click();
    await page.getByText("Test passed · 1.2 s").waitFor();
    await page.evaluate(() => {
      const bridge = window.__TAURI_INTERNALS__;
      const invoke = bridge.invoke;
      window.probes = [];
      window.cancellations = [];
      bridge.invoke = async (cmd, args) => {
        if (cmd === "cancel_chat") {
          window.cancellations.push(args.id);
          window.release?.();
        }
        if (cmd !== "stream_chat") return invoke(cmd, args);
        const { id, body, url } = args;
        window.probes.push({ id, body: JSON.parse(body), url });
        const send = (choice) => window["_" + args.onChunk.id]({ index: 0, message: "data: " + JSON.stringify({ choices: [choice] }) });
        if (window.probes.length === 1) return send({ message: { content: "pong" } });
        if (window.probes.length === 2) return send({ delta: { content: "unfinished" } });
        if ([3, 4].includes(window.probes.length)) return new Promise(resolve => { window.release = resolve; });
        return send({ delta: { content: "pong" }, finish_reason: "stop" });
      };
    });
    await button("Test stream").click();
    await page.getByText(/No streamed text received/).waitFor();
    await button("Test stream").click();
    await page.getByText(/closed the stream before finishing/).waitFor();
    await button("Test stream").click();
    await button("Streaming…").waitFor();
    await model.fill("remote-b");
    await page.waitForFunction(() => window.cancellations.length === 1);
    await model.fill("remote-a");
    await model.press("Escape");
    await page.evaluate(() => {
      const schedule = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => {
        if (ms !== 30_000) return schedule(fn, ms, ...args);
        window.setTimeout = schedule;
        return schedule(fn, 50, ...args);
      };
    });
    await button("Test stream").click();
    await page.getByText(/No complete stream after 30 seconds/).waitFor();
    await button("Test stream").click();
    await page.getByText(/Stream complete/).waitFor();
    const { probes, cancellations } = await page.evaluate(() => ({ probes: window.probes, cancellations: window.cancellations }));
    assert.equal(new Set(probes.map(probe => probe.id)).size, 5);
    assert.deepEqual(cancellations, [probes[2].id, probes[3].id]);
    for (const probe of probes) {
      assert.equal(probe.url, base + "/chat/completions");
      assert.deepEqual(probe.body, { model: "remote-a", messages: [{ role: "user", content: "ping" }], stream: true, stream_options: { include_usage: true } });
    }
    assert.deepEqual((await saved()).connections, original.connections);
    await button("Save").click();
    await page.getByText(/remote-a · api.example.com/).waitFor();
    assert.equal((await saved()).defaultConnectionId, original.defaultConnectionId);
    await custom();
    await button("DeepSeek").click();
    assert.equal(await url.inputValue(), "https://api.deepseek.com");
    assert.match(await model.inputValue(), /deepseek/i);
    await name.fill("Second");
    await api.fill("test-key");
    await button("Add connection").click();
    await button("Add connection").waitFor();
    const second = (await saved()).connections.find(c => c.name === "Second");
    assert.equal((await saved()).defaultConnectionId, original.defaultConnectionId);
    const makeDefault = button("Make default");
    assert.equal(await makeDefault.evaluate(el => getComputedStyle(el).opacity), "1");
    await makeDefault.click();
    assert.equal((await saved()).defaultConnectionId, second.id);
    await page.reload();
    await reopen();
    await button("Make default").waitFor();
    assert.equal((await saved()).defaultConnectionId, second.id);
    await custom();
    assert.equal(await button("DeepSeek").count(), 0);
    await button("Other").click();
    await name.fill("Discard me");
    await button("Back to workspace").click();
    await reopen();
    assert.equal(await name.inputValue(), "Discard me");
    await button("All connections").click();
    await button("Discard").click();
    await custom();
    await button("Other").click();
    assert.equal(await name.inputValue(), "");
    await name.fill("Cancel me");
    await button("Cancel").click();
    await button("Discard").click();
    await button("Close settings").click();
    await reopen();
    await button("Add connection").waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed connection setup, API model choices, field labels, draft retention and discard checks");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
