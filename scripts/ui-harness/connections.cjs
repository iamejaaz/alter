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
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    await button("DeepSeek").waitFor();
    for (const [provider, port] of [["Ollama", 11434], ["LM Studio", 1234]]) {
      await button(provider).click();
      assert.equal(await url.inputValue(), `http://localhost:${port}/v1`);
      assert.equal(await api.inputValue(), "");
      assert.equal(await model.inputValue(), "");
      assert.ok(await button("Add connection").isDisabled());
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
      assert.ok(await button("Add connection").isEnabled());
      await button("Test").click();
      await page.getByText("Connected · 1.2 s").waitFor();
      await api.fill("test-key");
      await model.click();
      assert.equal(await page.getByRole("option").count(), 0);
      await api.fill("");
      await model.fill("");
      await url.fill("http://localhost:9000/v1");
      await button("Find models").click();
      await page.getByText("No models found. Enter a model ID manually.").waitFor();
      await model.fill("manual-id");
      assert.ok(await button("Add connection").isEnabled());
      await url.fill("https://localhost.example.com/v1");
      assert.ok(await button("Find models").isDisabled());
      assert.ok(await button("Test").isDisabled());
      assert.ok(await button("Add connection").isDisabled());
      await button("Cancel").click();
    }
    await button("Custom").click();
    for (const id of ["codex", "claude-code"]) {
      await model.fill(id);
      assert.equal(await page.getByRole("option", { name: id, exact: true }).count(), 0);
    }
    await model.fill("deepseek");
    await page.getByRole("option").first().click();
    assert.match(await model.inputValue(), /deepseek/i);
    await model.fill("example-model");
    await page.getByText("Name", { exact: true }).click();
    assert.ok(await name.evaluate(el => el === document.activeElement));
    assert.equal(await name.getAttribute("placeholder"), "My connection");
    await name.fill("Sample");
    await url.fill("https://api.example.com/v1");
    await api.fill("sample-only");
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
    await button("Add connection").click();
    await page.getByText("Sample", { exact: true }).click();
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("alter.settings")));
    const original = await saved();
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
    await page.getByText("Connected · 1.2 s").waitFor();
    assert.deepEqual((await saved()).connections, original.connections);
    await button("Save").click();
    await page.getByText(/remote-a · api.example.com/).waitFor();
    assert.equal((await saved()).defaultConnectionId, original.defaultConnectionId);
    await button("DeepSeek").click();
    assert.equal(await url.inputValue(), "https://api.deepseek.com");
    assert.match(await model.inputValue(), /deepseek/i);
    await name.fill("Second");
    await api.fill("test-key");
    await button("Add connection").click();
    await button("Custom").waitFor();
    assert.equal(await button("DeepSeek").count(), 0);
    await button("Custom").click();
    await name.fill("Discard me");
    await button("Back to workspace").click();
    await reopen();
    assert.equal(await name.inputValue(), "Discard me");
    await button("All connections").click();
    await button("Discard").click();
    await button("Custom").click();
    assert.equal(await name.inputValue(), "");
    await name.fill("Cancel me");
    await button("Cancel").click();
    await button("Close settings").click();
    await reopen();
    await button("Custom").waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed connection setup, API model choices, field labels, draft retention and discard checks");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
