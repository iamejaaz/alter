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
  task("c", "started", { task_type: "local_bash", description: "npm run lint" }),
  task("c", "notification", { status: "failed", summary: "Check the configuration" }),
  [3500, JSON.stringify({ type: "result", result: "Finished checking navigation." })],
];

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alter-background-tasks-"));
  let server, browser;
  try {
    for (const name of ["chats.json", "storage.json"]) {
      fs.copyFileSync(path.join(__dirname, "sample", name), path.join(dir, name));
    }
    fs.writeFileSync(path.join(dir, "replay.json"), JSON.stringify({ claude_code: [turn] }));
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
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    const chat = name => page.getByText(name, { exact: true }).first().click();
    const button = name => page.getByRole("button", { name, exact: true });
    const tasks = button("Background tasks");
    const pane = page.getByRole("complementary", { name: "Background tasks" });
    await chat("Weekly report draft");
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Review keyboard navigation and run the tests.");
    await box.press("Enter");
    await pane.getByText("focus checks", { exact: true }).waitFor();
    await pane.getByText("All tests passed").waitFor();
    await pane.getByText("Check the configuration").waitFor();
    await pane.getByText("Review keyboard navigation").click();
    await pane.getByText("Reviewer · 4 tool calls").waitFor();
    assert.equal(await tasks.getAttribute("aria-expanded"), "true");
    if (process.env.ALTER_TASK_SHOTS) await page.screenshot({ path: path.join(process.env.ALTER_TASK_SHOTS, "tasks-wide.png") });
    await button("Close background tasks").click();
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
    assert.equal(await tasks.count(), 0);
    await chat("Weekly report draft");
    await pane.waitFor();
    await page.setViewportSize({ width: 720, height: 560 });
    await page.keyboard.press("Control+=");
    await page.keyboard.press("Control+=");
    await pane.waitFor();
    if (process.env.ALTER_TASK_SHOTS) await page.screenshot({ path: path.join(process.env.ALTER_TASK_SHOTS, "tasks-narrow.png") });
    const main = await page.locator("main").boundingBox();
    const panel = await pane.boundingBox();
    assert(Math.abs(main.x + main.width - panel.x) < 1);
    assert(panel.x + panel.width <= 721);
    assert(await box.isVisible());
    await button("Close background tasks").click();
    await pane.waitFor({ state: "hidden" });
    await tasks.click();
    await pane.waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed background tasks, closing during a run, browser switching, chat isolation and narrow layout.");
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(dir, { recursive: true });
  }
})();
