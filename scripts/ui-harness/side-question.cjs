const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

const say = text => ({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const init = id => ({ type: "system", subtype: "init", session_id: id });
const claude = (id, text) => [init(id), say(text), { type: "result", result: text, session_id: id }];
const codex = (id, text) => [
  { type: "alter_thread", thread_id: id },
  { method: "item/completed", params: { threadId: id, item: { id: "m-" + text.length, type: "agentMessage", text } } },
  { method: "turn/completed", params: { turn: { status: "completed" } } },
];

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const shots = process.env.ALTER_SIDE_SHOTS;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54230, host: "127.0.0.1", hmr: false },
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
        window.__CALLS__ = [];
        window.__GATE__ = new Promise(resolve => { window.__RELEASE__ = resolve; });
        const stored = JSON.parse(localStorage.getItem("alter.settings"));
        if (!stored.connections.some(c => c.id === "conn-codex")) {
          stored.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          localStorage.setItem("alter.settings", JSON.stringify(stored));
        }
        window.__HARNESS_CHATS__[1].folder = "/Users/example/projects/demo";
        window.__HARNESS_CHATS__.push({ ...window.__HARNESS_CHATS__[1], id: "chat-codex", title: "Codex notes", connectionId: "conn-codex", model: "codex", messages: [] });
        for (const [id, chat] of JSON.parse(sessionStorage.getItem("saved") ?? "[]")) {
          const at = window.__HARNESS_CHATS__.findIndex(c => c.id === id);
          window.__HARNESS_CHATS__.splice(at < 0 ? window.__HARNESS_CHATS__.length : at, at < 0 ? 0 : 1, JSON.parse(chat));
        }
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "plugin:dialog|open") return "/Users/example/Old site";
          if (["claude_code", "codex_chat", "stream_chat", "checkpoint_start", "cancel_chat", "claude_close"].includes(cmd)) window.__CALLS__.push({ cmd, ...args, onChunk: undefined });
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
    const card = page.getByRole("region", { name: "Side question" });
    const text = (value, scope = page) => scope.getByText(value, { exact: true });
    const shot = async name => {
      if (!shots) return;
      for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
      }
      await page.emulateMedia({ colorScheme: "dark" });
    };
    const ask = async (cmd, prompt, before, after) => {
      await page.evaluate(([cmd, before, after]) => window.__HARNESS_REPLAY__[cmd].push([
        ...before.map(e => [0, JSON.stringify(e)]),
        ...(after ? after.map((e, i) => [i ? 0 : window.__GATE__, JSON.stringify(e)]) : []),
      ]), [cmd, before, after]);
      await box.fill(prompt);
      await box.press("Enter");
    };
    const calls = cmd => page.evaluate(cmd => window.__CALLS__.filter(c => c.cmd === cmd), cmd);
    const last = async cmd => (await calls(cmd)).at(-1);
    const saved = id => page.evaluate(id => JSON.parse(new Map(JSON.parse(sessionStorage.getItem("saved"))).get(id)), id);
    const settle = () => page.waitForTimeout(1200);

    await open("Weekly report draft");
    await ask("claude_code", "Tighten the draft", claude("main-1", "The draft is tighter."));
    await text("The draft is tighter.").waitFor();
    await ask("claude_code", "Now check every link", [init("main-1"), say("Checking the links.")], [say(" All links work."), { type: "result", result: "Checking the links. All links work.", session_id: "main-1" }]);
    await text("Checking the links.").waitFor();
    await button("Stop generating").waitFor();
    await settle();
    const before = await saved("chat-2");

    await box.fill("/bt");
    await text("Ask a side question while the task keeps running").waitFor();
    await ask("claude_code", "/btw Which bullets are in the draft?", claude("side-1", "The draft has **three** bullets:\n\n- Export button\n- Two layout fixes\n- Settings search"));
    await text("Two layout fixes", card).waitFor();
    await button("Stop generating").waitFor();
    assert.equal(await box.inputValue(), "");
    const first = await last("claude_code");
    assert.deepEqual([first.sessionId, first.fork, first.permissionMode, first.mcp], ["main-1", true, "review-plan", null]);
    assert.notEqual(first.convId, "chat-2");
    assert.match(first.prompt, /side question[\s\S]*Which bullets are in the draft\?$/);
    await settle();
    assert.equal((await calls("checkpoint_start")).filter(c => c.convId === first.convId).length, 0);
    assert.equal((await calls("cancel_chat")).length, 0);
    const during = await saved("chat-2");
    assert.deepEqual(during.messages, before.messages);
    assert.deepEqual([during.queue, during.followUps, during.claudeSessionId], [before.queue, before.followUps, "main-1"]);
    assert.equal(await text("Which bullets are in the draft?", sidebar).count(), 0);
    await shot("side-question");
    await page.evaluate(() => window.__RELEASE__());
    await text("Checking the links. All links work.").waitFor();
    await card.waitFor();

    await card.getByRole("button", { name: "Add to chat" }).click();
    await page.getByTitle("Drop the quote").waitFor();
    await ask("claude_code", "Add a fourth one", claude("main-1", "Added a fourth bullet."));
    await text("Added a fourth bullet.").waitFor();
    const main = await last("claude_code");
    assert.deepEqual([main.convId, main.sessionId, main.fork, main.permissionMode], ["chat-2", "main-1", false, "bypassPermissions"]);
    assert.match(main.prompt, /Settings search/);

    await settle();
    await page.reload();
    await open("Weekly report draft");
    await text("Two layout fixes", card).waitFor();
    await card.getByRole("button", { name: "Open", exact: true }).click();
    await text("Read only").waitFor();
    await text("Side question in Weekly report draft").waitFor();
    await text("Which bullets are in the draft?", sidebar).waitFor();
    await shot("side-open");
    await ask("claude_code", "Which is the longest?", claude("side-1", "The layout one."));
    await text("The layout one.").waitFor();
    const next = await last("claude_code");
    assert.deepEqual([next.convId, next.sessionId, next.fork, next.permissionMode], [first.convId, "side-1", false, "review-plan"]);

    await open("Weekly report draft");
    assert.equal(await card.count(), 0);
    await ask("claude_code", "/btw Does it fail?", [{ type: "result", is_error: true, subtype: "error_during_execution", errors: ["No conversation found with session ID: main-1"] }]);
    await card.getByRole("button", { name: "Try again" }).waitFor();
    await page.evaluate(turn => window.__HARNESS_REPLAY__.claude_code.push(turn), claude("side-2", "It works now.").map(e => [0, JSON.stringify(e)]));
    await card.getByRole("button", { name: "Try again" }).click();
    await text("It works now.", card).waitFor();
    const again = await last("claude_code");
    assert.deepEqual([again.sessionId, again.fork, again.permissionMode], [null, false, "review-plan"]);
    assert.match(again.prompt, /Shipped the export button/);
    await button("Close side question").click();
    assert.equal(await card.count(), 0);
    await settle();
    assert.equal((await saved(again.convId)).messages.at(-1).content, "It works now.");

    await button("Fork from here").last().click();
    await text("Forked from Weekly report draft").waitFor();
    await shot("fork");
    assert.equal((await saved("chat-2")).messages.at(-1).content, "Added a fourth bullet.");
    await ask("claude_code", "Try a shorter version", claude("fork-1", "Here is a shorter one."));
    await text("Here is a shorter one.").waitFor();
    const forked = await last("claude_code");
    assert.deepEqual([forked.sessionId, forked.fork, forked.permissionMode], ["main-1", true, "bypassPermissions"]);
    await ask("claude_code", "Even shorter", claude("fork-1", "One line."));
    await text("One line.").waitFor();
    const kept = await last("claude_code");
    assert.deepEqual([kept.sessionId, kept.fork], ["fork-1", false]);
    await open("Weekly report draft");
    assert.equal(await text("Here is a shorter one.").count(), 0);
    await button("Fork from here").first().click();
    await text("Forked from Weekly report draft").waitFor();
    assert.equal(await text("The draft is tighter.").count(), 0);
    await ask("claude_code", "Start over", claude("fork-2", "Starting over."));
    await text("Starting over.").waitFor();
    const early = await last("claude_code");
    assert.deepEqual([early.sessionId, early.fork], [null, false]);
    assert.match(early.prompt, /Shipped the export button/);
    assert.doesNotMatch(early.prompt, /tighter/);
    await open("Weekly report draft");
    await button("Fork from here").last().click();
    await text("Forked from Weekly report draft").waitFor();
    await open("Weekly report draft");
    await ask("claude_code", "One more thing", claude("main-1", "The original went on."));
    await text("The original went on.").waitFor();
    await sidebar.getByText("Weekly report draft (fork)", { exact: true }).last().click();
    await text("Added a fourth bullet.").waitFor();
    await ask("claude_code", "Continue here", claude("fork-3", "Continuing."));
    await text("Continuing.").waitFor();
    const late = await last("claude_code");
    assert.deepEqual([late.sessionId, late.fork], [null, false]);
    assert.doesNotMatch(late.prompt, /original went on/);

    await open("Weekly report draft");
    const slow = async (question, id) => {
      await page.evaluate(() => { window.__GATE__ = new Promise(resolve => { window.__RELEASE__ = resolve; }); });
      await ask("claude_code", `/btw ${question}`, [init(id), say("Half of it")], [say(" done."), { type: "result", result: "Half of it done.", session_id: id }]);
      await text("Half of it", card).waitFor();
      return (await last("claude_code")).convId;
    };
    const stopped = await slow("Close me early?", "side-3");
    await button("Close side question").click();
    await page.waitForTimeout(300);
    assert.equal(await text("Close me early?", sidebar).count(), 0);
    await page.evaluate(() => window.__RELEASE__());
    await settle();
    assert.equal(await text("Close me early?", sidebar).count(), 0);
    assert.deepEqual([(await saved(stopped)).archived, (await saved(stopped)).unread], [true, false]);
    assert.ok((await calls("claude_close")).some(c => c.convId === stopped));

    await button("Attach or schedule").click();
    await button("Attach a folder").click();
    await text("Old site").waitFor();
    const asked = (await calls("claude_code")).length;
    await box.fill("/btw What is in it?");
    await box.press("Enter");
    await page.getByText(/^A side question cannot open an attached file or folder/).waitFor();
    assert.equal(await box.inputValue(), "/btw What is in it?");
    assert.equal((await calls("claude_code")).length, asked);
    await button("Remove Old site").click();
    await box.fill("");

    await open("Codex notes");
    await ask("codex_chat", "Read the notes", codex("thread-1", "Read them."));
    await text("Read them.").waitFor();
    await ask("codex_chat", "/btw How many notes?", codex("thread-2", "Two notes."));
    await text("Two notes.", card).waitFor();
    const thread = await last("codex_chat");
    assert.deepEqual([thread.sessionId, thread.fork, thread.permissionMode, thread.mcp], ["thread-1", true, "reply", null]);
    await settle();
    assert.equal((await saved("chat-codex")).codexThreadId, "thread-1");

    await open("Fix the login redirect");
    await ask("stream_chat", "/btw Which file was it?", [{ choices: [{ delta: { content: "The login page." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
    await text("The login page.", card).waitFor();
    const request = JSON.parse((await last("stream_chat")).body);
    assert.ok(request.messages.some(m => /sends users to \/home/.test(m.content)));
    assert.match(request.messages[0].content, /answering a side question/);
    assert.doesNotMatch(request.messages[0].content, /PLAN mode/);
    const tools = request.tools.map(t => t.function.name);
    assert.ok(tools.includes("read_file"));
    for (const name of ["write_file", "edit_file", "run_command"]) assert.ok(!tools.includes(name));
    await box.fill("/ask");
    await box.press("Enter");
    await button("Close side question").click();
    await ask("stream_chat", "/btw Is it fixed?", [{ choices: [{ delta: { content: "Yes, it is." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
    await text("Yes, it is.", card).waitFor();
    assert.equal(JSON.parse((await last("stream_chat")).body).tools, undefined);
    await box.fill("/btw");
    await box.press("Enter");
    if (await box.inputValue() === "/btw ") await box.press("Enter");
    await page.getByText("Write your question after /btw.").waitFor();

    await open("Weekly report draft");
    await box.fill("/auto");
    await box.press("Enter");
    const orphan = await slow("Who stops me?", "side-4");
    await box.fill("/delete");
    await box.press("Enter");
    await button("Delete").click();
    await text("Weekly report draft", sidebar).waitFor({ state: "hidden" });
    await page.waitForTimeout(300);
    assert.ok((await calls("cancel_chat")).some(c => c.id === orphan));
    await page.evaluate(() => window.__RELEASE__());
    await settle();
    assert.equal((await saved(orphan)).archived, true);
    assert.equal(await text("Who stops me?", sidebar).count(), 0);

    assert.deepEqual(errors, []);
    console.log("Passed side questions, retry, reopening and forks on Claude Code, Codex and API chats.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
