const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const shots = process.env.ALTER_FOLDER_SHOTS;

const old = "/Users/example/projects/old";
const moved = "/Users/example/projects/moved";
const providers = {
  claude: { id: "conn-cc", command: "claude_code" },
  codex: { id: "conn-codex", command: "codex_chat" },
  api: { id: "conn-api", command: "stream_chat" },
};

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54010, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    for (const [name, provider] of Object.entries(providers)) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      let queue;
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", () => `
          window.requests = [];
          window.gone = [${JSON.stringify(old)}];
          const settings = JSON.parse(LS["alter.settings"]);
          settings.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          LS["alter.settings"] = JSON.stringify(settings);
          localStorage.setItem("alter.settings", LS["alter.settings"]);
          Object.assign(window.__HARNESS_CHATS__[0], { folder: ${JSON.stringify(old)}, connectionId: ${JSON.stringify(provider.id)}, model: undefined, queue: ${JSON.stringify(queue) ?? "undefined"} });
          window.__HARNESS_CHATS__[1].folder = ${JSON.stringify(old)};
          const entry = event => [10, JSON.stringify(event)];
          const twice = turn => [turn, turn];
          window.__HARNESS_REPLAY__ = {
            claude_code: twice([entry({ type: "result", result: "Done.", session_id: "s1" })]),
            codex_chat: twice([entry({ type: "alter_thread", thread_id: "t1" }), entry({ method: "item/completed", params: { threadId: "t1", item: { id: "m1", type: "agentMessage", text: "Done." } } }),
              entry({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed" } } })]),
          };
          const CHATS =`)
          .replace("load_conversations: () => CHATS,", "load_conversations: () => CHATS, folder_gone: a => window.gone.includes(a.path),")
          .replace("log.push(cmd);", `log.push(cmd);
            if (["claude_code", "codex_chat", "stream_chat"].includes(cmd)) window.requests.push({ cmd, cwd: args.cwd, body: args.body });
            if (cmd === "plugin:dialog|open") return ${JSON.stringify(moved)};`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Fix the login redirect", { exact: true }).first().click();
      const notice = page.getByText("This chat’s folder was moved or deleted.", { exact: false }).first();
      const box = page.getByLabel("Message Alter", { exact: true });
      const requests = () => page.evaluate(() => window.requests);

      await notice.waitFor();
      await box.fill("Fix the tests");
      await box.press("Enter");
      await page.getByRole("button", { name: "Check again" }).click();
      await page.getByText("It is still missing.").waitFor();
      assert.deepEqual(await requests(), []);
      assert.equal(await box.inputValue(), "Fix the tests");
      if (shots) for (const theme of ["dark", "light"]) {
        await page.evaluate(t => document.documentElement.setAttribute("data-theme", t), theme);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${shots}/folder-gone-${name}-${theme}.png` });
      }

      await page.getByRole("button", { name: "Choose folder" }).click();
      await page.getByText("1 other chat uses the missing folder", { exact: false }).waitFor();
      if (shots) await page.waitForTimeout(400), await page.screenshot({ path: `${shots}/folder-other-chats-${name}.png` });
      await page.getByRole("button", { name: name === "codex" ? "Cancel" : "Use for all" }).click();
      await notice.waitFor({ state: "hidden" });
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      await page.getByText("Here is a first draft:").waitFor();
      if (name === "codex") await notice.waitFor();
      else {
        await page.waitForTimeout(500);
        assert.equal(await notice.count(), 0);
      }
      await page.getByText("Fix the login redirect", { exact: true }).first().click();
      await notice.waitFor({ state: "hidden" });
      await box.press("Enter");
      await page.waitForFunction(() => window.requests.length === 1);
      const [first] = await requests();
      assert.equal(first.cmd, provider.command);
      if (name === "api") assert.ok(first.body.includes(moved));
      else assert.equal(first.cwd, moved);
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden" });
      await page.getByText("Answer ready", { exact: true }).waitFor({ state: "attached" });

      await page.evaluate(path => { window.gone.push(path); }, moved);
      await box.fill("Run them again");
      await box.press("Enter");
      await page.getByText(/^Failed · This chat’s folder was moved or deleted\./).waitFor();
      await notice.waitFor();
      assert.equal((await requests()).length, 1);
      if (shots) await page.screenshot({ path: `${shots}/folder-lost-${name}.png` });

      await page.evaluate(() => { window.gone = []; });
      await page.getByRole("button", { name: "Check again" }).click();
      await page.getByRole("button", { name: "Check again" }).waitFor({ state: "hidden" });
      await page.getByRole("button", { name: /^Retry/ }).first().click();
      await page.waitForFunction(() => window.requests.length === 2);
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden" });
      await page.evaluate(() => localStorage.removeItem("alter.inflight"));

      queue = [{ text: "First waiting" }, { text: "Second waiting" }];
      await page.reload();
      await page.getByText("Fix the login redirect", { exact: true }).first().click();
      await page.getByText(/^Failed · This chat’s folder was moved or deleted\./).waitFor();
      await page.getByRole("button", { name: "Resume queue" }).waitFor();
      await page.locator(".border-dashed").filter({ hasText: "Second waiting" }).waitFor();
      await page.getByText("First waiting", { exact: true }).last().waitFor();
      assert.deepEqual(await requests(), []);
      assert.deepEqual(errors, []);
      console.log(name, "passed");
      await context.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
