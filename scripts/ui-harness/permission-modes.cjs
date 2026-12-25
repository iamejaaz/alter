const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const shots = process.env.ALTER_MODE_SHOTS;
const folder = "/Users/example/projects/demo";

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54011, host: "127.0.0.1", hmr: false }, logLevel: "error",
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
        window.requests = [];
        window.saved = JSON.parse(localStorage.getItem("h.saved") || "{}");
        const done = [[10, JSON.stringify({ type: "result", result: "Done.", session_id: "s1" })]];
        window.__HARNESS_REPLAY__ = { claude_code: [done, done, done, done] };
        window.__HARNESS_CHATS__ = window.__HARNESS_CHATS__.map(c => window.saved[c.id] ?? c);
        const CHATS =`)
        .replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "claude_code") window.requests.push(args.permissionMode);
          if (cmd === "save_conversations") {
            for (const [id, data] of args.changed) window.saved[id] = JSON.parse(data);
            localStorage.setItem("h.saved", JSON.stringify(window.saved));
          }`);
      await route.fulfill({ response, body });
    });
    const open = title => page.getByText(title, { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    const menu = page.getByRole("combobox", { name: "How Alter uses tools / permissions" });
    const choose = async name => {
      await menu.click();
      await page.getByRole("option", { name: new RegExp("^" + name) }).click();
    };
    const ask = async (title, expected) => {
      const count = await page.evaluate(() => window.requests.length);
      await open(title);
      await box.fill("Go on");
      await box.press("Enter");
      await page.waitForFunction(n => window.requests.length > n, count);
      assert.equal((await page.evaluate(() => window.requests)).at(-1), expected);
      await page.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "hidden" });
    };

    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    await page.waitForFunction(() => window.saved["chat-1"]?.mode === "auto" && window.saved["chat-2"]?.mode === "auto");
    await open("Weekly report draft");
    await choose("Ask first");
    assert.match(await menu.innerText(), /Ask first/);
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await ask("Weekly report draft", "default");

    await page.keyboard.press("Meta+n");
    assert.match(await menu.innerText(), /Auto/);
    await choose("Chat only");
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await page.waitForFunction(() => window.saved["chat-2"]?.mode === "ask");

    await page.reload();
    await open("Weekly report draft");
    assert.match(await menu.innerText(), /Ask first/);
    await open("Fix the login redirect");
    assert.match(await menu.innerText(), /Auto/);
    await page.keyboard.press("Meta+n");
    assert.match(await menu.innerText(), /Chat only/);

    const request = (tool, input) => ({ type: "control_request", request_id: tool + input.file_path + input.command, request: { subtype: "can_use_tool", tool_name: tool, input } });
    const change = (id, path, kind, extra) => [
      { method: "item/started", params: { threadId: "t1", item: { id, type: "fileChange", changes: [{ path, kind, diff: "+x" }] } } },
      { id, method: "item/fileChange/requestApproval", params: { threadId: "t1", itemId: id, ...extra } },
    ];
    const runs = {
      "conn-cc": {
        lines: [
          request("Edit", { file_path: folder + "/src/a.txt", old_string: "a", new_string: "b" }),
          request("Write", { file_path: folder + "/.git/hooks/pre-commit", content: "x" }),
          request("Write", { file_path: "/Users/example/other/b.txt", content: "x" }),
          request("Write", { file_path: " /Users/example/other/c.txt", content: "x" }),
          request("NotebookEdit", { file_path: folder + "/a.ipynb", notebook_path: "/Users/example/other/a.ipynb", new_source: "x" }),
          request("Edit", { file_path: "/Users/example/other/d.txt", changes: [{ path: folder + "/src/a.txt", kind: "update" }] }),
          request("Bash", { command: "npm test" }),
        ],
        mode: "default", accepted: [{ behavior: "allow", updatedInput: { file_path: folder + "/src/a.txt", old_string: "a", new_string: "b" } }], asked: 6,
      },
      "conn-codex": {
        lines: [
          { type: "alter_thread", thread_id: "t1" },
          ...change("c1", folder + "/src/a.txt", { type: "update", move_path: null }),
          ...change("c2", folder + "/src/a.txt", { type: "update", move_path: "/Users/example/other/a.txt" }),
          ...change("c3", folder + "/src/a.txt", { type: "delete" }),
          ...change("c4", folder + "/src/a.txt", { type: "add" }, { grantRoot: "/Users/example" }),
          { id: "c5", method: "item/commandExecution/requestApproval", params: { threadId: "t1", itemId: "c5", command: "npm test" } },
        ],
        mode: "ask", accepted: [{ decision: "accept" }], asked: 4,
      },
      "conn-api": { lines: [], accepted: ["edit_file"], asked: 1 },
    };
    for (const [connection, run] of Object.entries(runs)) {
      const tab = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      tab.setDefaultTimeout(15000);
      tab.on("pageerror", e => errors.push(e.message));
      await tab.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", () => `
          window.modes = [];
          window.answered = [];
          const settings = JSON.parse(LS["alter.settings"]);
          settings.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          localStorage.setItem("alter.settings", JSON.stringify(settings));
          Object.assign(window.__HARNESS_CHATS__[0], { connectionId: ${JSON.stringify(connection)}, model: undefined });
          const turn = [...${JSON.stringify(run.lines)}.map(line => [30, JSON.stringify(line)]), [new Promise(() => {}), ""]];
          window.__HARNESS_REPLAY__ = { claude_code: [turn], codex_chat: [turn] };
          const CHATS =`)
          .replace("load_conversations: () => CHATS,", `load_conversations: () => CHATS,
            edit_targets: a => a.paths.every(p => (p.startsWith("/") ? p : a.folder + "/" + p).startsWith(a.folder + "/") && !p.includes("/.git/")) ? a.paths : null,
            edit_file: a => { if (a.apply) window.answered.push("edit_file"); return 1; },
            agent_reply: a => { window.answered.push(a.message.result ?? a.message.response.response); return null; },`)
          .replace("const SCENARIOS = {", `const SCENARIOS = {
            edits: [{ tool: ["edit_file", { path: "src/a.txt", old_string: "a", new_string: "b" }] }, { tool: ["edit_file", { path: "/Users/example/other/b.txt", old_string: "a", new_string: "b" }] }],`)
          .replace("log.push(cmd);", 'log.push(cmd); if (cmd === "claude_code" || cmd === "codex_chat") window.modes.push(args.permissionMode);');
        await route.fulfill({ response, body });
      });
      await tab.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await tab.getByText("Fix the login redirect", { exact: true }).first().click();
      const field = tab.getByLabel("Message Alter", { exact: true });
      await field.fill("/edits");
      await field.press("Enter");
      const picker = tab.getByRole("combobox", { name: "How Alter uses tools / permissions" });
      await tab.waitForFunction(() => document.body.innerText.includes("Accept edits"));
      if (shots && connection === "conn-cc") for (const theme of ["dark", "light"]) {
        await tab.evaluate(t => document.documentElement.setAttribute("data-theme", t), theme);
        await picker.click();
        await tab.getByRole("option", { name: /^Accept edits/ }).waitFor();
        await tab.waitForTimeout(400);
        await tab.screenshot({ path: `${shots}/accept-edits-menu-${theme}.png` });
        await tab.keyboard.press("Escape");
      }
      await field.fill("demo edits");
      await field.press("Enter");
      await tab.getByRole("button", { name: "Allow once" }).first().waitFor();
      await tab.waitForTimeout(500);
      if (run.mode) assert.deepEqual(await tab.evaluate(() => window.modes), [run.mode]);
      assert.deepEqual(await tab.evaluate(() => window.answered), run.accepted);
      let asked = 0;
      for (; asked < run.asked; asked++) {
        await tab.getByRole("button", { name: "Deny" }).first().click();
        await tab.waitForTimeout(150);
      }
      assert.equal(await tab.getByRole("button", { name: "Allow once" }).count(), 0);
      if (run.mode) assert.equal(await tab.evaluate(() => window.answered.length), run.accepted.length + run.asked);
      else assert.deepEqual(await tab.evaluate(() => window.answered), run.accepted);
      console.log(connection, "accepted edits inside the folder only");
      await tab.close();
    }

    assert.deepEqual(errors, []);
    console.log("Each chat keeps its own mode, also after a reload.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
