const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

const stream = (type, data) => ({ type: "stream_event", event: { type, ...data } });
const use = (id, name, input) => [
  stream("content_block_start", { content_block: { type: "tool_use", id, name } }),
  stream("content_block_delta", { delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
  stream("content_block_stop"),
];
const returned = (id, content, is_error = false) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const think = (id, text) => [
  stream("message_start", { message: { id } }),
  stream("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }),
  ...text.split(" ").map(word => stream("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: word + " " } })),
  stream("content_block_stop", { index: 0 }),
];
const say = text => stream("content_block_delta", { delta: { type: "text_delta", text } });
const done = text => ({ type: "result", result: text });

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const shots = process.env.ALTER_ACTIVITY_SHOTS;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54220, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_REPLAY__ = { claude_code: [], codex_chat: [], stream_chat: [] };
        const stored = JSON.parse(localStorage.getItem("alter.settings"));
        if (!stored.connections.some(c => c.id === "conn-codex")) {
          stored.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          localStorage.setItem("alter.settings", JSON.stringify(stored));
        }
        window.__HARNESS_CHATS__.push({ ...window.__HARNESS_CHATS__[1], id: "chat-codex", title: "Codex notes", connectionId: "conn-codex", model: "codex", folder: "/Users/example/projects/demo", messages: [] });
        for (const [id, chat] of JSON.parse(sessionStorage.getItem("saved") ?? "[]")) {
          const at = window.__HARNESS_CHATS__.findIndex(c => c.id === id);
          window.__HARNESS_CHATS__.splice(at < 0 ? window.__HARNESS_CHATS__.length : at, at < 0 ? 0 : 1, JSON.parse(chat));
        }
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "save_conversations") {
            const saved = new Map(JSON.parse(sessionStorage.getItem("saved") ?? "[]"));
            for (const [id, chat] of args.changed) saved.set(id, chat);
            sessionStorage.setItem("saved", JSON.stringify([...saved]));
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = title => sidebar.getByText(title, { exact: true }).click();
    const output = page.getByLabel("Output", { exact: true });
    const shot = async name => {
      if (!shots) return;
      for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
      }
      await page.emulateMedia({ colorScheme: "dark" });
    };
    const ask = async (cmd, text, events) => {
      await page.evaluate(([cmd, turn]) => window.__HARNESS_REPLAY__[cmd].push(turn), [cmd, events.map(e => [0, JSON.stringify(e)])]);
      await box.fill(text);
      await box.press("Enter");
    };
    const saved = id => page.evaluate(id => JSON.parse(new Map(JSON.parse(sessionStorage.getItem("saved"))).get(id)), id);

    await open("Weekly report draft");
    await ask("claude_code", "Run the tests", [
      ...use("t1", "Bash", { command: "npm test" }), returned("t1", "\u001b[31mFAIL\u001b[0m login.test.ts\nExpected /home, got /login", true),
      ...use("t2", "Edit", { file_path: "/Users/example/projects/demo/src/login.ts", old_string: "go('/login')", new_string: "go('/home')" }), returned("t2", "The file has been updated."),
      ...use("t3", "Bash", { command: "npm test -- --verbose" }), returned("t3", [{ type: "text", text: "start " + "x".repeat(50000) + " end" }]),
      ...use("t4", "Bash", { command: "true" }), returned("t4", ""),
      say("The redirect works now."), done("The redirect works now."),
    ]);
    await page.getByText("The redirect works now.", { exact: true }).waitFor();
    await button("4 steps").click();
    await button("Failed · Bash: npm test").click();
    assert.equal(await output.textContent(), "FAIL login.test.ts\nExpected /home, got /login");
    await button("Edit src/login.ts").click();
    assert.equal(await output.nth(1).textContent(), "- go('/login')\n+ go('/home')");
    await shot("step-output");
    await button("Edit src/login.ts").click();
    await button("Failed · Bash: npm test").click();
    assert.equal(await output.count(), 0);
    await button("Bash: npm test -- --verbose").click();
    const long = await output.textContent();
    assert.ok(long.length < 6100 && long.startsWith("start x") && long.endsWith("x end") && long.includes("characters cut]"));
    assert.equal(await button("Bash: true").count(), 0);
    await page.getByText("Bash: true", { exact: true }).waitFor();

    await page.waitForTimeout(1200);
    await page.reload();
    await open("Weekly report draft");
    await button("4 steps").click();
    await button("Failed · Bash: npm test").click();
    assert.match(await output.textContent(), /^FAIL login/);

    await ask("claude_code", "Read everything", [
      ...Array.from({ length: 40 }, (_, i) => [...use("r" + i, "Read", { file_path: `/tmp/file-${i}.txt` }), returned("r" + i, `${i} ` + "y".repeat(9000))]).flat(),
      say("Read 40 files."), done("Read 40 files."),
    ]);
    await page.getByText("Read 40 files.", { exact: true }).waitFor();
    await page.waitForTimeout(1200);
    const kept = (await saved("chat-2")).messages.filter(m => m.output);
    assert.ok(kept.reduce((n, m) => n + m.output.length, 0) <= 120000);
    assert.ok(kept.length >= 15 && kept.at(-1).output.startsWith("39 y"));

    await ask("claude_code", "What is next?", [...think("m1", "The report is short. I should name the next step."), say("Write the summary."), done("Write the summary.")]);
    await page.getByText("Write the summary.", { exact: true }).waitFor();
    await button("Show thinking").click();
    await page.getByText("The report is short. I should name the next step.", { exact: true }).waitFor();
    await button("Hide thinking").click();
    await ask("claude_code", "Then do it", [
      ...think("m2", "**First** the notes."), say("Reading the notes."),
      ...use("n1", "Read", { file_path: "/tmp/notes.md" }), returned("n1", "Shipped the export button"),
      ...think("m3", "The notes are enough. " + "The export button matters most. ".repeat(20)),
      ...use("n2", "Write", { file_path: "/tmp/summary.md", content: "Done" }), returned("n2", "Saved"),
      say("Saved the summary."), done("Saved the summary."),
    ]);
    await page.getByText("Saved the summary.", { exact: true }).waitFor();
    assert.equal(await button("Show thinking").count(), 2);
    await button("2 steps").click();
    await button("Thought").click();
    await shot("thinking");
    assert.match(await button("Thought").textContent(), /^The notes are enough\. The export/);
    assert.deepEqual(await page.locator("ol:has(button[aria-label='Thought']) > li[value]").evaluateAll(list => list.map(li => li.value)), [1, 2]);
    await button("Show thinking").last().click();
    await page.getByText("First the notes.", { exact: true }).waitFor();

    await ask("claude_code", "Think and fail", [...think("m4", "Let me see."), { type: "result", is_error: true, subtype: "error_during_execution", errors: ["The connection was lost"] }]);
    await page.evaluate(turn => window.__HARNESS_REPLAY__.claude_code.push(turn), [say("It went through."), done("It went through.")].map(e => [0, JSON.stringify(e)]));
    await button("Retry").last().click();
    await page.getByText("It went through.", { exact: true }).waitFor();
    assert.equal(await page.getByText("Resume interrupted task", { exact: true }).count(), 0);

    const inside = content => ({ type: "assistant", parent_tool_use_id: "a1", agent_id: "task-a", message: { content: [content] } });
    await ask("claude_code", "Send a researcher", [
      ...use("a1", "Agent", { description: "Check the changelog", prompt: "Look" }),
      { type: "system", subtype: "task_started", task_id: "task-a", tool_use_id: "a1", description: "Check the changelog", subagent_type: "general-purpose", task_type: "local_agent" },
      inside({ type: "text", text: "I will search the changelog first." }),
      ...Array.from({ length: 200 }, (_, i) => inside({ type: "tool_use", id: "g" + i, name: "Grep", input: { pattern: "entry " + i } })),
      inside({ type: "tool_use", id: "b1", name: "Bash", input: { command: "git log --oneline" } }),
      inside({ type: "text", text: "Three entries are missing." }),
      { type: "system", subtype: "task_notification", task_id: "task-a", tool_use_id: "a1", status: "completed", summary: "Three entries are missing.", usage: { tool_uses: 201 } },
      returned("a1", "Three entries are missing."),
      say("The changelog needs three entries."), done("The changelog needs three entries."),
    ]);
    await page.getByText("The changelog needs three entries.", { exact: true }).waitFor();
    const pane = page.getByRole("complementary", { name: "Work" });
    if (!await pane.isVisible()) await button("Work").click();
    await pane.getByRole("button", { name: /Check the changelog/ }).first().click();
    const work = pane.getByRole("log", { name: "What this agent did" });
    await work.getByText("Bash: git log --oneline", { exact: true }).waitFor();
    assert.equal(await work.locator("p").count(), 150);
    assert.equal(await pane.getByText("Three entries are missing.", { exact: true }).count(), 1);
    await work.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await shot("agent-work");
    await button("Work").click();

    await open("Codex notes");
    await ask("codex_chat", "Send a worker", [
      { type: "alter_thread", thread_id: "main" },
      { method: "item/completed", params: { threadId: "main", item: { id: "s1", type: "collabAgentToolCall", tool: "spawnAgent", status: "completed", receiverThreadIds: ["worker"], agentsStates: { worker: { status: "running" } }, prompt: "Read the docs" } } },
      { method: "item/completed", params: { threadId: "worker", item: { id: "w1", type: "commandExecution", command: "ls docs", status: "completed", exitCode: 0 } } },
      { method: "item/completed", params: { threadId: "worker", item: { id: "w2", type: "agentMessage", text: "Two pages found." } } },
      { method: "item/completed", params: { threadId: "main", item: { id: "s2", type: "agentMessage", text: "The worker found two pages." } } },
      { method: "turn/completed", params: { turn: { status: "completed" } } },
    ]);
    await page.getByText("The worker found two pages.", { exact: true }).waitFor();
    if (!await pane.isVisible()) await button("Work").click();
    await pane.getByRole("button", { name: /^Agent 1/ }).first().click();
    assert.deepEqual(await work.locator("p").allTextContents(), ["Bash: ls docs", "Two pages found."]);
    await button("Work").click();

    await ask("codex_chat", "Check the build", [
      { method: "item/completed", params: { item: { id: "t1", type: "reasoning", summary: ["**Checking the build**\n\nIt may fail on types."], content: [] } } },
      { method: "item/started", params: { item: { id: "c1", type: "commandExecution", command: "/bin/zsh -lc 'npm run build'" } } },
      { method: "item/completed", params: { item: { id: "c1", type: "commandExecution", command: "/bin/zsh -lc 'npm run build'", status: "failed", exitCode: 2, aggregatedOutput: "error TS2304\n" } } },
      { method: "item/completed", params: { item: { id: "f1", type: "fileChange", status: "completed", changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "-one\n+two" }, { path: "src/b.ts", kind: { type: "add" }, diff: "three" }] } } },
      { method: "item/completed", params: { item: { id: "m1", type: "agentMessage", text: "The build passes now." } } },
      { method: "turn/completed", params: { turn: { status: "completed" } } },
    ]);
    await page.getByText("The build passes now.", { exact: true }).waitFor();
    await button("3 steps").click();
    await button("Failed · Bash: npm run build").click();
    assert.equal(await output.textContent(), "Exit code 2\nerror TS2304");
    await button("Write src/b.ts").click();
    assert.equal(await output.nth(1).textContent(), "three");
    assert.equal(await button("Thought").textContent(), "Thought: Checking the build It may fail on types.");

    await open("Fix the login redirect");
    await box.fill("demo tools");
    await box.press("Enter");
    await page.getByText("I listed the folder, read the README, searched for exports and ran the tests. Everything passes.").waitFor();
    await button("4 steps").last().click();
    await button("Running npm test").click();
    assert.equal(await output.textContent(), "$ npm test\nok (harness)");
    const thinkingShown = await button("Show thinking").count();
    await ask("stream_chat", "And now?", [
      { choices: [{ delta: { reasoning_content: "All tests pass, " } }] }, { choices: [{ delta: { reasoning_content: "so it can ship." } }] },
      { choices: [{ delta: { content: "Ship it." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] },
    ]);
    await page.getByText("Ship it.", { exact: true }).waitFor();
    assert.equal(await button("Show thinking").count(), thinkingShown + 1);
    await button("Show thinking").last().click();
    await page.getByText("All tests pass, so it can ship.", { exact: true }).waitFor();

    await ask("stream_chat", "Write both", [
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: "w1", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "cat <<END\nhello\nEND" }) } },
        { index: 1, id: "w2", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "notes.md" }) } },
      ] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]);
    await page.getByText(/^This is the UI harness/).last().waitFor();
    await button("2 steps").last().click();
    await button("Reading notes.md").click();
    assert.match(await output.last().textContent(), /^contents of .*notes\.md/);

    const activity = async name => {
      await button("Settings").click();
      await page.getByRole("combobox", { name: "Agent activity" }).click();
      await page.getByRole("option", { name, exact: true }).click();
      if (name === "Always open") {
        await page.getByRole("combobox", { name: "Agent activity" }).scrollIntoViewIfNeeded();
        await shot("activity-setting");
      }
      await page.keyboard.press("Escape");
      await box.waitFor();
    };
    await activity("Always open");
    await page.getByText("All tests pass, so it can ship.", { exact: true }).waitFor();
    await button("Running npm test").waitFor();
    await button("4 steps").last().click();
    assert.equal(await button("Running npm test").count(), 0);
    await activity("Answers only");
    assert.equal(await page.getByRole("button", { name: /^(?:\d+ steps?|(?:Show|Hide) (?:steps|thinking))$/ }).count(), 0);
    await page.getByText("Ship it.", { exact: true }).waitFor();
    await activity("Folded");
    await button("4 steps").last().waitFor();

    assert.deepEqual(errors, []);
    console.log("Passed step output, its size limit, thinking, the work of agents and the activity setting.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
