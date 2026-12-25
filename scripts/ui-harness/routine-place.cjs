const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54016, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1060, height: 860 }, colorScheme: process.env.ALTER_SHOT_THEME || "dark" });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const shot = async name => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${process.env.ALTER_SHOT_THEME || "dark"}.png` });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.turns = [];
        window.bodies = [];
        window.notes = [];
        window.gone = [];
        window.chats = {};
        window.scheduled = [];
        const original = window.setInterval.bind(window);
        window.setInterval = (fn, ms, ...args) => original(fn, ms === 5000 ? 150 : ms, ...args);
        const settings = JSON.parse(localStorage.getItem("alter.settings"));
        settings.connections.push({ id: "cx", baseUrl: "codex://local", name: "Codex", model: "codex", apiKey: "" });
        settings.activeConnectionId = "cx";
        settings.baseUrl = "codex://local";
        settings.model = "codex";
        localStorage.setItem("alter.settings", JSON.stringify(settings));
        localStorage.setItem("alter.projects", JSON.stringify([
          { id: "p1", name: "Demo", folder: "/sample/demo", instructions: "Run the tests" },
        ]));
        localStorage.setItem("alter.routines", JSON.stringify([
          { id: "old", name: "Old", prompt: "No folder", everyMinutes: 60, connectionId: "conn-cc", enabled: true, lastRun: null },
          { id: "gone", name: "Lost project", prompt: "Never", everyMinutes: 60, connectionId: "conn-cc", projectId: "nope", enabled: true, lastRun: null },
        ]));
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "claude_code") {
            window.turns.push({ prompt: args.prompt, cwd: args.cwd, mode: args.permissionMode, unattended: args.unattended, chat: args.convId, session: args.sessionId });
            const send = callbacks.get(args.onChunk.id);
            await new Promise(r => setTimeout(r, 200));
            send({ index: 0, message: JSON.stringify({ type: "system", subtype: "init", session_id: "session-" + args.convId }) });
            send({ index: 1, message: JSON.stringify({ type: "result", subtype: "success", result: "Done.", session_id: "session-" + args.convId }) });
            return null;
          }
          if (cmd === "complete_once" && /scheduler/.test(args.system)) {
            window.read = args.baseUrl;
            return JSON.stringify({ name: "Weekly check", prompt: "Run this check", schedule: { kind: "weekly", time: "09:00", days: [1] } });
          }
          if (cmd === "notify") window.notes.push(args);
          if (cmd === "take_due_routines") return JSON.stringify(scheduled.splice(0));
          if (cmd === "plugin:dialog|open") return "/sample/picked";
          if (cmd === "folder_opens" && window.gone.includes(args.path)) throw "No such file or directory";
          if (cmd === "folder_opens" && window.slowDisk) await window.slowDisk;
          if (cmd === "save_conversations") for (const [id, data] of args.changed) window.chats[id] = JSON.parse(data);
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0]);
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
    const rail = page.getByRole("navigation", { name: "Workspace" });
    const turn = async n => {
      await page.waitForFunction(n => window.turns.length === n, n);
      return page.evaluate(() => window.turns.at(-1));
    };
    const runs = await page.evaluate(() => window.turns.length);
    assert.equal(runs, 0);
    await button("Routines", rail).click();
    await page.getByText("The project was removed", { exact: false }).waitFor();
    await button("New routine").click();
    await page.getByPlaceholder("Morning plan").fill("Check tests");
    await page.locator("#routine-prompt").fill("Check the failing tests");
    await page.getByRole("combobox", { name: "Run on", exact: true }).click();
    await page.getByRole("option", { name: "Claude Code", exact: true }).click();
    await page.getByRole("combobox", { name: "Project or folder", exact: true }).click();
    await shot("routine-place-menu");
    await page.getByRole("option", { name: "Demo", exact: true }).click();
    await page.getByText("/sample/demo", { exact: true }).waitFor();
    await shot("routine-place");
    await button("Create routine").click();
    await page.getByText("every day at", { exact: false }).filter({ hasText: "Demo" }).first().waitFor();
    await shot("routine-list");
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem("alter.routines")).at(-1).id);
    await button("Run now").last().click();
    let last = await turn(1);
    assert.equal(last.cwd, "/sample/demo");
    assert.equal(last.unattended, false);
    assert.match(last.prompt, /Run the tests/);
    await button("Send message").waitFor();
    await page.evaluate(id => window.scheduled.push(id), id);
    last = await turn(2);
    assert.deepEqual([last.cwd, last.unattended, last.mode], ["/sample/demo", true, "default"]);
    await page.waitForTimeout(800);

    await page.evaluate(() => window.gone.push("/sample/demo"));
    await page.evaluate(id => window.scheduled.push(id), id);
    await page.waitForFunction(() => window.notes.some(n => /could not be opened/.test(n.body)));
    await page.evaluate(id => window.scheduled.push(id), id);
    await page.waitForFunction(() => !window.scheduled.length);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.notes.filter(n => /could not be opened/.test(n.body)).length), 1);
    assert.equal(await page.evaluate(() => window.turns.length), 2);
    await button("Routines", rail).click();
    await page.getByText("could not be opened", { exact: false }).waitFor();
    await shot("routine-problem");
    await page.getByRole("button").filter({ hasText: "Check tests" }).last().click();
    await page.getByRole("combobox", { name: "Project or folder", exact: true }).click();
    await page.getByRole("option", { name: "Choose a folder…", exact: true }).click();
    await page.getByText("/sample/picked", { exact: true }).waitFor();
    await button("Save changes").click();
    assert.equal(await page.getByText("could not be opened", { exact: false }).count(), 0);
    await page.evaluate(() => window.scheduled.push("old"));
    last = await turn(3);
    await page.waitForTimeout(800);
    assert.deepEqual([last.prompt.endsWith("No folder"), last.cwd], [true, null]);
    await page.evaluate(id => window.scheduled.push(id), id);
    assert.equal((await turn(4)).cwd, "/sample/picked");
    await page.waitForTimeout(800);
    await button("Routines", rail).click();
    await page.getByRole("button").filter({ hasText: "Check tests" }).last().click();
    await button("Keep one").click();
    await page.getByText("continues the same chat", { exact: false }).waitFor();
    await button("Keep one").scrollIntoViewIfNeeded();
    await shot("routine-keep-chat");
    await button("Save changes").click();
    const again = async n => {
      await page.waitForTimeout(800);
      await page.evaluate(id => window.scheduled.push(id), id);
      return turn(n);
    };
    const first = await again(5);
    assert.equal(first.session, null);
    last = await again(6);
    assert.deepEqual([last.chat, last.session, last.prompt, last.mode], [first.chat, "session-" + first.chat, "Check the failing tests", "default"]);
    await page.evaluate(id => window.scheduled.push(id), id);
    await page.waitForFunction(() => !window.scheduled.length);
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.turns.length), 6);
    await button("Run now").last().click();
    last = await turn(7);
    assert.equal(last.chat, first.chat);
    assert.equal(await page.getByText("Check the failing tests", { exact: true }).count(), 3);
    await shot("routine-kept-chat");
    await page.waitForTimeout(800);
    await page.evaluate(() => { window.slowDisk = new Promise(done => window.diskReady = done); });
    await page.evaluate(id => window.scheduled.push(id), id);
    await page.waitForFunction(() => !window.scheduled.length);
    await page.waitForTimeout(400);
    await page.getByLabel("Message Alter", { exact: true }).fill("Sent while the disk wakes up");
    await page.getByLabel("Message Alter", { exact: true }).press("Enter");
    await turn(8);
    await page.waitForTimeout(800);
    await page.evaluate(() => { window.slowDisk = undefined; window.diskReady(); });
    assert.equal((await turn(9)).chat, first.chat);
    const run = await page.waitForFunction(id => window.chats[id]?.activeRun && window.chats[id], first.chat).then(v => v.jsonValue());
    assert.equal(run.messages[run.activeRun.start].content, "Check the failing tests");
    assert.equal(run.activeRun.start, run.messages.length - 2);
    await page.waitForTimeout(800);
    await button("Routines", rail).click();
    await page.getByRole("button").filter({ hasText: "Check tests" }).last().click();
    await page.getByRole("combobox", { name: "Project or folder", exact: true }).click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await button("Save changes").click();
    last = await again(10);
    assert.notEqual(last.chat, first.chat);
    assert.equal(last.cwd, null);
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: /^New chat/ }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("/routine every monday at 9am, run this check");
    await box.press("Enter");
    await page.getByText("Routine created: Weekly check", { exact: false }).waitFor();
    const made = await page.evaluate(() => [window.read, JSON.parse(localStorage.getItem("alter.routines")).at(-1).connectionId]);
    assert.deepEqual(made, ["claude-code://local", "cx"]);
    console.log("Routine folders, removed projects and missing folders passed");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
})();
