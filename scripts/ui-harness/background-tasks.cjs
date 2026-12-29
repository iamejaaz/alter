const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const task = (id, event, data) => [1, JSON.stringify({ type: "system", subtype: "task_" + event, task_id: id, ...data })];
const turn = [
  task("a", "started", { subagent_type: "Reviewer", description: "Review keyboard navigation" }),
  task("a", "progress", { description: "Running focus checks", usage: { tool_uses: 4 } }),
  task("b", "started", { task_type: "local_bash", description: "node scripts/test.js --fixture=mock --report=full" }),
  task("b", "notification", { status: "completed", summary: "All tests passed" }),
  task("c", "started", { task_type: "local_agent", subagent_type: "Reviewer", description: "npm run lint" }),
  task("c", "notification", { status: "failed", summary: "Check the configuration" }),
  task("d", "started", { task_type: "local_bash", description: "Check output" }),
  task("nested", "started", { parent_task_id: "a", owned_by_subagent: true, is_backgrounded: false,
    task_type: "local_bash", description: "for i in $(seq 1 60); do sysctl -n vm.loadavg; sleep 10; done" }),
  [2200, task("nested", "notification", { status: "completed" })[1]],
  [100, task("a", "notification", { status: "completed", summary: "Navigation works", usage: { tool_uses: 4 } })[1]],
  [2500, JSON.stringify({ type: "result", result: "Finished checking navigation." })],
];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alter-background-tasks-"));
  let server, browser;
  try {
    for (const name of ["chats.json", "storage.json"]) {
      fs.copyFileSync(path.join(__dirname, "sample", name), path.join(dir, name));
    }
    const chatsPath = path.join(dir, "chats.json");
    const chats = JSON.parse(fs.readFileSync(chatsPath, "utf8"));
    chats.push({
      id: "stopped", title: "Interrupted follow-up", createdAt: Date.now() - 86400000,
      connectionId: "conn-cc", model: "claude-code",
      messages: [
        { role: "user", content: "Is the change ready?" },
        { role: "tool", content: "▸ Agent stopped: agent" },
        { role: "tool", content: "▸ Agent stopped: agent" },
      ],
    });
    fs.writeFileSync(chatsPath, JSON.stringify(chats));
    const recovered = [[1, JSON.stringify({ type: "result", result: "The change is ready." })]];
    const capped = [
      task("cap", "started", { task_type: "local_agent", description: "Research in progress" }),
      [1, JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Saved preliminary findings." }] } })],
      [900, JSON.stringify({ type: "result", result: "You've hit your 5-hour limit · resets 3:20pm (Asia/Calcutta)" })],
    ];
    const resumed = [[1, JSON.stringify({ type: "result", result: "Research resumed." })]];
    fs.writeFileSync(path.join(dir, "replay.json"), JSON.stringify({ claude_code: [recovered, turn, turn, capped] }));
    process.env.ALTER_HARNESS_DIR = dir;
    const { createServer } = await import("vite");
    server = await createServer({
      configFile: "scripts/ui-harness/vite.config.mjs",
      server: { port: 52939, host: "127.0.0.1", hmr: false },
      logLevel: "error",
    });
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    const chat = name => page.getByText(name, { exact: true }).first().click();
    const button = name => page.getByRole("button", { name, exact: true });
    const tasks = button("Work");
    const pane = page.getByRole("complementary", { name: "Work" });
    await chat("Interrupted follow-up");
    await button("Resume").click();
    await page.getByText("The change is ready.", { exact: true }).waitFor();
    assert.equal(await button("Resume").count(), 0);
    assert.equal(await page.getByText("Is the change ready?", { exact: true }).count(), 1);
    await chat("Weekly report draft");
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Review keyboard navigation and run the tests.");
    await box.press("Enter");
    assert.equal(await tasks.textContent(), "");
    assert.equal(await tasks.locator("svg").count(), 1);
    assert.equal(await tasks.getAttribute("aria-expanded"), "true");
    await pane.getByText("Waiting for system load to drop", { exact: true }).waitFor();
    assert.equal(await page.locator("main").getByText("Waiting for system load to drop").count(), 0);
    await pane.getByText("All tests passed").waitFor();
    await pane.getByText("Check the configuration").waitFor();
    await pane.getByText("Review keyboard navigation").click();
    await pane.getByText("Reviewer · 4 tool calls").waitFor();
    assert.equal(await tasks.getAttribute("aria-expanded"), "true");
    if (process.env.ALTER_TASK_SHOTS) await page.screenshot({ path: path.join(process.env.ALTER_TASK_SHOTS, "tasks-wide.png") });
    assert.equal(await button("Clear running tasks").count(), 0);
    assert.equal(await button("Remove Check output from list").count(), 0);
    await pane.getByRole("button", { name: /^Remove node/ }).click();
    assert.equal(await pane.getByText("All tests passed").count(), 0);
    await pane.getByText("Navigation works").waitFor();
    assert.equal(await pane.getByText("All tests passed").count(), 0);
    assert(await pane.getByText("Reviewer · 4 tool calls").isVisible());
    await button("Clear failed tasks").click();
    assert.equal(await pane.getByText("Check the configuration").count(), 0);
    assert(await pane.getByText("Check output", { exact: true }).isVisible());
    await button("Work").click();
    await pane.waitFor({ state: "hidden" });
    assert.equal(await page.locator("main").getByText("Check output", { exact: true }).count(), 0);
    await tasks.getByLabel("1 running").waitFor();
    assert.equal(await button("View agent progress").count(), 0);
    assert.equal(await button("Show task details").count(), 0);
    await tasks.click();
    await pane.waitFor();
    await tasks.click();
    await pane.waitFor({ state: "hidden" });
    await page.getByText("Finished checking navigation.", { exact: true }).first().waitFor();
    assert.equal(await tasks.getAttribute("aria-expanded"), "false");
    await tasks.click();
    await pane.getByText(/Stopped/).waitFor();
    await button("Browser").click();
    await button("Close browser pane").waitFor();
    assert.equal(await pane.count(), 0);
    await tasks.click();
    assert.equal(await button("Close browser pane").count(), 0);
    await chat("Fix the login redirect");
    await tasks.click();
    await pane.waitFor();
    assert.equal(await pane.getByText("Check output", { exact: true }).count(), 0);
    await chat("Weekly report draft");
    await pane.waitFor();
    await page.setViewportSize({ width: 720, height: 560 });
    await page.keyboard.press("ControlOrMeta+=");
    await page.keyboard.press("ControlOrMeta+=");
    await pane.waitFor();
    if (process.env.ALTER_TASK_SHOTS) await page.screenshot({ path: path.join(process.env.ALTER_TASK_SHOTS, "tasks-narrow.png") });
    const main = await page.locator("main").boundingBox();
    const panel = await pane.boundingBox();
    assert(Math.abs(main.x + main.width - panel.x) < 1);
    assert(panel.x + panel.width <= 721);
    assert(await box.isVisible());
    await button("Work").click();
    await pane.waitFor({ state: "hidden" });
    await tasks.click();
    await pane.waitFor();
    await button("Clear completed tasks").click();
    assert.equal(await button("Clear completed tasks").count(), 0);
    await button("Remove Check output from list").click();
    assert(await pane.isVisible());
    assert.equal(await pane.getByText("Check output", { exact: true }).count(), 0);
    assert(await page.getByText("Finished checking navigation.", { exact: true }).first().isVisible());
    await box.fill("Review the same tasks again.");
    await box.press("Enter");
    await tasks.waitFor();
    if (await tasks.getAttribute("aria-expanded") === "false") await tasks.click();
    await pane.getByText("All tests passed").waitFor();
    await pane.getByText("Check the configuration").waitFor();
    await page.getByText("Finished checking navigation.", { exact: true }).last().waitFor();
    await pane.getByText(/Stopped/).waitFor();
    await button("Clear completed tasks").click();
    assert.equal(await button("Clear completed tasks").count(), 0);
    await button("Clear stopped tasks").click();
    await button("Clear failed tasks").click();
    assert(await pane.isVisible());
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      document.hasFocus = () => false;
      window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
        if (cmd === "notify") window.notice = args.body;
        return invoke(cmd, args);
      };
    });
    await box.fill("Continue the research.");
    await box.press("Enter");
    await pane.getByText("Research in progress").waitFor();
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 60000;
    });
    await button("Resume task").waitFor();
    await page.getByText("Saved preliminary findings.", { exact: true }).waitFor();
    assert.match(await page.evaluate(() => window.notice), /Usage limit reached/);
    if (await tasks.getAttribute("aria-expanded") === "false") await tasks.click();
    await pane.getByText("Stopped at the usage limit").waitFor();
    const saved = chats.find(chat => chat.title === "Weekly report draft");
    saved.messages = [
      { role: "user", content: "Continue the research." },
      { role: "assistant", content: JSON.parse(capped.at(-1)[1]).result },
    ];
    fs.writeFileSync(chatsPath, JSON.stringify(chats));
    fs.writeFileSync(path.join(dir, "replay.json"), JSON.stringify({ claude_code: [resumed] }));
    await page.setViewportSize({ width: 1360, height: 800 });
    await page.reload();
    await box.waitFor();
    assert.equal(await pane.getByText("Stopped at the usage limit").count(), 0);
    await chat("Weekly report draft");
    await button("Resume task").click();
    await page.getByText("Research resumed.", { exact: true }).waitFor();
    assert.equal(await button("Resume task").count(), 0);
    assert.deepEqual(errors, []);
    console.log("Passed background tasks, closing during a run, browser switching, chat isolation and narrow layout.");
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(dir, { recursive: true });
  }
})();
