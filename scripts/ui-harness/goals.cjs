const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54411, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: process.env.ALTER_LIGHT ? "light" : "dark" });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const shot = name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${process.env.ALTER_LIGHT ? "light" : "dark"}.png` });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", () => `
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        if (!settings.connections.some(c => c.id === "cx"))
          settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
        settings.theme = ${JSON.stringify(process.env.ALTER_LIGHT ? "light" : "dark")};
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        localStorage.setItem("alter.theme", ${JSON.stringify(process.env.ALTER_LIGHT ? "light" : "dark")});
        window.calls = [];
        const line = (event, wait = 5) => [wait, JSON.stringify(event)];
        const goal = (status, objective = "all tests pass") => line({ method: "thread/goal/updated", params: { threadId: "t1", goal: { objective, status } } });
        const say = (itemId, delta) => line({ method: "item/agentMessage/delta", params: { threadId: "t1", itemId, delta } });
        const done = line({ method: "turn/completed", params: { threadId: "t1", turn: { id: "x", status: "completed" } } });
        const claude = event => line({ session_id: "s1", ...event });
        const synthetic = text => claude({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text }] } });
        const said = text => claude({ type: "assistant", uuid: "u-" + text.length, message: { model: "claude-opus-5-5", content: [{ type: "text", text }] } });
        const checked = why => claude({ type: "user", isSynthetic: true, message: { role: "user", content: [{ type: "text", text: "Stop hook feedback:\\n[the report is short]: " + why }] } });
        const result = (text, num_turns) => claude({ type: "result", subtype: "success", is_error: false, result: text, num_turns });
        window.goalEnds = ["met", "open", "open", "failed", null];
        window.hold = new Promise(done => { window.letGo = done; });
        window.__HARNESS_REPLAY__ = {
          codex_chat: [
            [line({ type: "alter_thread", thread_id: "t1" }), goal("active"), say("a", "Two tests still fail."), done, line({ type: "alter_goal_next" }), say("b", "Fixing the second test."), [new Promise(done => { window.stopped = done; }), "{}"]],
            [line({ type: "alter_thread", thread_id: "t1" }), goal("active"), say("c", "Every test passes now."), goal("complete"), done],
            [line({ type: "alter_thread", thread_id: "t1" }), goal("active", "ship it"), say("d", "Started."), [window.hold, "{}"], done],
            [line({ type: "alter_thread", thread_id: "t1" }), line({ type: "alter_goal_cleared" })],
            [line({ type: "alter_thread", thread_id: "t1" }), goal("active"), say("e", "Half done."), goal("paused"), done],
            [line({ type: "alter_thread", thread_id: "t1" }), say("f", "A plain answer."), [new Promise(done => { window.plain = done; }), "{}"], done],
          ],
          claude_code: [
            [synthetic("Goal set: the report is short"), said("First draft."), checked("it still has five pages"), said("Now it is one page."), result("Now it is one page.", 3)],
            [synthetic("Goal set: the report is short"), said("Working."), checked("no"), claude({ type: "system", subtype: "notification", key: "stop-hook-block-cap" }), result("", 10)],
            [said("Two pages are left."), checked("no"), said("Still on it."), result("Still on it.", 2)],
            [said("Reading it again."), claude({ type: "system", subtype: "notification", key: "stop-hook-error" }), result("Reading it again.", 1)],
            [synthetic("Goal cleared: the report is short"), result("Goal cleared: the report is short", 0)],
            [synthetic("Goal set: the report is short"), said("It cannot be shorter."), result("It cannot be shorter.", 1)],
            [synthetic("Goal set: the report is short"), said("Claude is done."), result("Claude is done.", 1)],
          ],
        };
        const CHATS =`).replace("log.push(cmd);", `log.push(cmd);
          if (cmd === "claude_goal") return window.goalEnds.shift();
          if (["codex_chat", "claude_code", "codex_interrupt", "claude_interrupt"].includes(cmd)) window.calls.push({ cmd, prompt: args.prompt, goal: args.goal, background: args.background });`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const box = page.getByLabel("Message Alter", { exact: true });
    const goalBox = page.getByRole("region", { name: "Goal", exact: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const calls = () => page.evaluate(() => window.calls);
    const idle = () => button("Stop generating").waitFor({ state: "hidden" });
    const say = async text => { await box.fill(text); await box.press("Enter"); };
    const connect = async name => {
      await page.keyboard.press("Meta+n");
      await page.getByRole("button", { name: /Model and reasoning$/ }).click();
      await page.getByRole("combobox", { name: "Connection", exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
      await page.keyboard.press("Escape");
    };
    await box.waitFor();

    await connect("Codex");
    await box.pressSequentially("/goa");
    await page.getByText("Keep working until a goal is met").waitFor();
    await shot("goal-menu");
    await say("/goal ");
    await page.getByText("No goal in this chat.", { exact: false }).waitFor();
    assert.deepEqual(await calls(), []);
    await say("/goal all tests pass");
    await page.getByText("Fixing the second test.").waitFor();
    await page.getByText(/^Worked for/).first().click();
    await page.getByText("Goal not met yet, working on it again").first().waitFor();
    const first = (await calls())[0];
    assert.deepEqual(first.goal, { action: "set", text: "all tests pass" });
    assert.match(first.prompt, /Work toward this goal until it is met:\n\nall tests pass$/);
    if (!await goalBox.isVisible()) await button("Work").click();
    await goalBox.getByText("· Working").waitFor();
    await shot("goal-working");
    await goalBox.getByRole("button", { name: "Pause" }).click();
    await page.evaluate(() => window.stopped());
    await goalBox.getByText("· Paused").waitFor();
    await idle();
    assert.equal((await calls())[1].cmd, "codex_interrupt");
    await shot("goal-paused");
    await say("/goal ");
    await page.getByText("Goal, paused: all tests pass").waitFor();
    await goalBox.getByRole("button", { name: "Resume" }).click();
    await page.getByText("Goal met.", { exact: true }).waitFor();
    await goalBox.getByText("· Met").waitFor();
    assert.deepEqual((await calls())[2].goal, { action: "resume" });
    assert.equal(await goalBox.getByRole("button", { name: "Resume" }).count(), 0);
    await goalBox.getByRole("button", { name: "Clear" }).click();
    await goalBox.waitFor({ state: "hidden" });
    assert.equal((await calls()).length, 3);

    await say("/goal ship it");
    await page.getByText("Started.", { exact: true }).waitFor();
    await say("/goal clear");
    await page.waitForFunction(() => window.calls.length === 5);
    assert.deepEqual((await calls()).slice(3).map(c => c.goal ?? c.cmd), [{ action: "set", text: "ship it" }, "codex_interrupt"]);
    await page.evaluate(() => window.letGo());
    await page.getByText("Goal cleared.", { exact: true }).first().waitFor();
    assert.deepEqual((await calls())[5].goal, { action: "clear" });
    await goalBox.waitFor({ state: "hidden" });

    await say("/goal all tests pass");
    await page.getByText("Half done.", { exact: true }).waitFor();
    await idle();
    await say("What is left?");
    await page.getByText("A plain answer.", { exact: true }).waitFor();
    await say("/goal pause");
    await page.getByText("Goal, paused: all tests pass").waitFor();
    assert.equal((await calls()).length, 8);
    await say("/goal ship the release");
    await say("/plan");
    await page.evaluate(() => window.plain());
    await idle();
    await page.getByText("A goal needs a mode that can work.", { exact: false }).waitFor();
    await page.getByText("Queue paused").waitFor();
    await page.getByTitle("Edit queued message").click();
    assert.equal(await box.inputValue(), "/goal ship the release");
    await box.fill("");
    await say("/auto");

    await connect("Claude Code");
    await say("/goal the report is short");
    await page.getByText("Now it is one page.").waitFor();
    await page.getByText(/^Worked for/).first().click();
    await page.getByText("Goal not met yet: it still has five pages").first().waitFor();
    await page.getByText("Goal met.", { exact: true }).waitFor();
    const claude = (await calls())[8];
    assert.equal(claude.prompt, "/goal the report is short");
    assert.ok(!claude.background || /```context/.test(claude.background));
    assert.equal(await page.getByText("Goal set:").count(), 0);
    await say("/goal the report is short");
    await page.getByText("It is not met yet. Send /goal resume to go on.", { exact: false }).waitFor();
    if (!await goalBox.isVisible()) await button("Work").click();
    await goalBox.getByText("· Paused").waitFor();
    await say("/btw how much is left?");
    const side = page.getByRole("region", { name: "Side question" });
    await side.getByRole("button", { name: "Add to chat" }).waitFor();
    await side.getByText("Two pages are left.").waitFor();
    assert.equal(await side.getByText("Still on it.").count(), 0);
    assert.equal((await calls())[11].cmd, "claude_interrupt");
    await side.getByRole("button", { name: "Close side question" }).click();
    await goalBox.getByRole("button", { name: "Resume" }).click();
    await page.getByText("Claude Code could not check the goal", { exact: false }).waitFor();
    await goalBox.getByText("· Paused").waitFor();
    await goalBox.getByRole("button", { name: "Clear" }).click();
    await page.getByText("Goal cleared: the report is short").waitFor();
    await goalBox.waitFor({ state: "hidden" });
    assert.equal((await calls())[13].prompt, "/goal clear");

    for (const [answer, state, note] of [
      ["It cannot be shorter.", "· Cannot be met", "Claude found that the goal cannot be met. Read its last answer."],
      ["Claude is done.", "· Ended", "Goal ended. Read Claude's last answer to see if it was met."],
    ]) {
      await say("/goal the report is short");
      await page.getByText(answer, { exact: true }).waitFor();
      await page.getByText(note, { exact: true }).waitFor();
      await goalBox.getByText(state).waitFor();
      assert.equal(await page.getByText("Goal met.", { exact: true }).count(), 0);
      assert.equal(await goalBox.getByRole("button", { name: "Resume" }).count(), 0);
      await shot(`goal-${state.slice(2).toLowerCase().replaceAll(" ", "-")}`);
      await goalBox.getByRole("button", { name: "Clear" }).click();
      await goalBox.waitFor({ state: "hidden" });
    }

    await say("/plan");
    await say("/goal write a plan");
    await page.getByText("A goal needs a mode that can work.", { exact: false }).waitFor();
    assert.equal(await box.inputValue(), "/goal write a plan");
    assert.equal((await calls()).length, 16);

    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    await page.getByRole("button", { name: /Model and reasoning$/ }).getByText("example-model").waitFor();
    await say("/goal anything");
    await page.getByText("Goals work in Claude Code and Codex chats.", { exact: false }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed goals: set, pause, resume, clear and met on Codex, and set, checks, cap and clear on Claude Code.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
