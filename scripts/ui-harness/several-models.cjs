const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54742, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const start = async (hook, options = {}) => {
      const context = await browser.newContext({ viewport: { width: 1200, height: 860 }, colorScheme: "dark", ...options });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", e => { page.failed = e; });
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const LS =", `
          window.calls = [];
          const saved = JSON.parse(window.__HARNESS_LS__["alter.settings"]);
          saved.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          window.__HARNESS_LS__["alter.settings"] = JSON.stringify(saved);
          const projects = JSON.parse(window.__HARNESS_LS__["alter.projects"]);
          projects[0].setup = "npm install";
          window.__HARNESS_LS__["alter.projects"] = JSON.stringify(projects);
          const LS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (/^(new_worktree|worktree_remove|claude_code|codex_chat|stream_chat|terminal_start)$/.test(cmd)) window.calls.push([cmd, JSON.parse(JSON.stringify(args))]);
          ${hook}
          if (cmd === "worktree_state") return { path: args.path, branch: "alter/task", keeps_branch: false, changes: 0, commits: 0, ignored: [], problem: null };
          if (cmd === "worktree_remove") return { branch: null };
          if (cmd === "terminal_start") return "shell";
        `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      const button = name => page.getByRole("button", { name, exact: true });
      const pick = async (title, option) => {
        await page.getByRole("combobox", { name: title, exact: true }).click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };
      const calls = name => page.evaluate(n => window.calls.filter(c => c[0] === n).map(c => c[1]), name);
      const message = page.locator("textarea").first();
      const open = async text => {
        await message.fill(text);
        await button("Attach or schedule").click();
        await button("Send to several models…").click();
        const dialog = page.getByRole("dialog", { name: "Send to several models" });
        await dialog.waitFor();
        return dialog;
      };
      return { page, context, button, pick, calls, message, open };
    };
    const repo = `
      if (cmd === "project_repos") return [{ name: "", folder: args.cwd }];
      if (cmd === "new_worktree") {
        window.made = (window.made || 0) + 1;
        if (window.failAt === window.made) throw "The disk is full.";
        return ["/data/worktrees/alter/task-" + window.made, "alter/task-" + window.made];
      }`;

    {
      const { page, context, button, pick, calls, message, open } = await start(repo);
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      await button("Attach or schedule").click();
      assert.equal(await button("Send to several models…").isDisabled(), true);
      await page.keyboard.press("Escape");
      const dialog = await open("Make the login page faster");
      await dialog.getByText("Each chat works in its own worktree and branch").waitFor();
      await dialog.getByText("Make the login page faster").waitFor();
      await button("Add a model").click();
      await pick("Connection 3", "Codex");
      await pick("Model 3", "GPT-6.1 Astra");
      await pick("Model 2", "Sonnet 5.5");
      if (process.env.ALTER_SHOTS) for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${process.env.ALTER_SHOTS}/several-models-${colorScheme}.png` });
      }
      await page.evaluate(() => { window.failAt = 2; });
      await button("Send to 3 models").click();
      await dialog.getByRole("alert").getByText("Nothing was sent. Could not create a Git worktree. The disk is full.").waitFor();
      assert.deepEqual((await calls("worktree_remove")).map(c => c.path), ["/data/worktrees/alter/task-1"]);
      assert.equal((await calls("claude_code")).length + (await calls("codex_chat")).length + (await calls("stream_chat")).length, 0);
      assert.equal(await message.inputValue(), "Make the login page faster");
      await button("Send to 3 models").click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForFunction(() => ["claude_code", "codex_chat", "stream_chat"].every(cmd => window.calls.some(c => c[0] === cmd)));
      const [claude] = await calls("claude_code"), [codex] = await calls("codex_chat");
      assert.equal(claude.model, "claude-sonnet-5-5");
      assert.equal(claude.cwd, "/data/worktrees/alter/task-4");
      assert.equal(codex.model, "gpt-6.1-astra");
      assert.equal(codex.cwd, "/data/worktrees/alter/task-5");
      assert.match(JSON.stringify(claude), /Make the login page faster/);
      assert.equal((await calls("claude_code")).length, 1);
      assert.equal((await calls("codex_chat")).length, 1);
      const side = page.getByLabel("Chat sidebar");
      for (const name of ["example-model", "Sonnet 5.5", "GPT-6.1 Astra"]) await side.getByText(`${name} · Make the login page faster`).waitFor();
      assert.equal(await message.inputValue(), "");
      await page.waitForFunction(() => window.calls.filter(c => c[0] === "terminal_start").length === 3);
      assert.deepEqual((await calls("terminal_start")).map(c => c.cwd).sort(), [3, 4, 5].map(n => `/data/worktrees/alter/task-${n}`));
      await message.fill("/usage");
      await button("Attach or schedule").click();
      await button("Send to several models…").click();
      await page.getByText("/usage cannot go to several models.").waitFor();
      await message.fill("Again");
      await page.keyboard.press("Meta+k");
      await page.getByRole("option", { name: /Send to several models/ }).or(page.getByText("Send to several models…")).last().click();
      await page.getByRole("dialog", { name: "Send to several models" }).waitFor();
      await button("Send to 3 models").waitFor();
      assert.equal(await page.getByRole("combobox", { name: "Model 3", exact: true }).textContent(), "GPT-6.1 Astra");
      assert.equal(page.failed, undefined);
      await context.close();
    }
    {
      const { page, context, calls, message } = await start(`if (cmd === "codex_chat") await new Promise(r => window.reply = r);`);
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      await message.fill("/handoff @nobody Fix the tests");
      await message.press("Enter");
      await page.getByText("No model is called @nobody.", { exact: false }).waitFor();
      assert.equal(await message.inputValue(), "/handoff @nobody Fix the tests");
      await message.fill("/handoff @codex");
      await message.press("Enter");
      await message.press("Enter");
      await page.getByText("Describe the task after @codex.").waitFor();
      await message.fill("");
      await message.pressSequentially("/handoff @astra");
      const list = page.getByRole("listbox", { name: "Mentions" });
      await list.getByRole("option", { name: /GPT-6.1 Astra/ }).waitFor();
      if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/handoff-model.png` });
      await message.press("Enter");
      assert.equal(await message.inputValue(), "/handoff @codex:gpt-6.1-astra ");
      await message.pressSequentially("Fix the tests");
      await message.press("Enter");
      await page.waitForFunction(() => window.calls.some(c => c[0] === "codex_chat"));
      const [codex] = await calls("codex_chat");
      assert.equal(codex.model, "gpt-6.1-astra");
      assert.equal(codex.cwd, "/Users/example/projects/demo");
      assert.match(JSON.stringify(codex), /Fix the tests/);
      assert.doesNotMatch(JSON.stringify(codex), /@codex/);
      assert.equal((await calls("claude_code")).length + (await calls("stream_chat")).length, 0);
      const handed = page.getByText("Handed off to Codex, GPT-6.1 Astra: Fix the tests", { exact: false });
      await handed.waitFor();
      await page.evaluate(() => window.reply());
      await handed.waitFor({ state: "detached" });
      assert.equal(page.failed, undefined);
      await context.close();
    }
    {
      const { page, context, button, calls, open } = await start(`if (cmd === "project_repos") return [];`);
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      const dialog = await open("Explain this folder");
      await dialog.getByText("This folder does not use Git, so their edits cannot be kept apart. The chats start in Plan mode and only read.").waitFor();
      await button("Send to 2 models").click();
      await page.waitForFunction(() => window.calls.some(c => c[0] === "claude_code"));
      const [claude] = await calls("claude_code");
      assert.equal(claude.mode ?? claude.permissionMode, "plan");
      assert.equal(claude.cwd, "/Users/example/projects/demo");
      assert.equal((await calls("new_worktree")).length, 0);
      assert.equal(page.failed, undefined);
      await context.close();
    }
    {
      const { page, context, button, pick, calls, open } = await start(repo);
      await page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click();
      await pick("How Alter uses tools / permissions", "Chat only");
      const dialog = await open("Name three colours");
      await dialog.getByText("The chats start in Chat only mode.").waitFor();
      await button("Send to 2 models").click();
      await page.waitForFunction(() => window.calls.some(c => c[0] === "claude_code") && window.calls.some(c => c[0] === "stream_chat"));
      assert.equal((await calls("new_worktree")).length, 0);
      assert.equal(page.failed, undefined);
      await context.close();
    }
    console.log("Passed one message to several models: own worktrees, a failed worktree, read only without Git and chat only");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
