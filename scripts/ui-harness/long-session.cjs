const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const steps = 125;
const chunk = (delta, finish_reason = null) => [1, "data: " + JSON.stringify({ choices: [{ delta, finish_reason }] })];
const replay = Array.from({ length: steps }, (_, index) => [
  chunk({ tool_calls: [{
    index: 0, id: "call_" + index, type: "function",
    function: { name: "read_file", arguments: JSON.stringify({ path: "task-" + index + ".txt" }) },
  }] }),
  chunk({}, "tool_calls"),
  [1, "data: [DONE]"],
]);
const abort = [1, 'data: {"error":{"message":"Connection aborted by provider"}}'];
replay.push([chunk({ content: "All reads finished. Preparing summary." }), abort]);
replay.push([chunk({ content: "Recovered with no duplicate work." }), chunk({}, "stop"), [1, "data: [DONE]"]]);
for (const [name, args] of [["browser_open", { url: "https://example.com" }], ["browser_read", {}]]) {
  replay.push([chunk({ tool_calls: [{
    index: 0, id: name, type: "function", function: { name, arguments: JSON.stringify(args) },
  }] }), chunk({}, "tool_calls"), [1, "data: [DONE]"]]);
}
replay.push([chunk({ content: "Finished browsing." }), chunk({}, "stop"), [1, "data: [DONE]"]]);
const waits = [2, 5, 15, 30, 60, 60, 60, 60, 60];
replay.push(...Array.from({ length: waits.length + 1 }, () => [abort]));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alter-long-session-"));
  let server, browser;
  try {
    for (const name of ["chats.json", "storage.json"]) {
      fs.copyFileSync(path.join(__dirname, "sample", name), path.join(dir, name));
    }
    fs.writeFileSync(path.join(dir, "replay.json"), JSON.stringify({ stream_chat: replay, static: { browser_open: "Example", browser_read: "Example" } }));
    process.env.ALTER_HARNESS_DIR = dir;
    const { createServer } = await import("vite");
    server = await createServer({
      configFile: "scripts/ui-harness/vite.config.mjs",
      server: { port: 52933, host: "127.0.0.1", hmr: false },
      logLevel: "error",
    });
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const count = (command) => page.evaluate((cmd) => window.__HARNESS_LOG__.filter((x) => x === cmd).length, command);
    await page.clock.install();
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText("Fix the login redirect", { exact: true }).first().click();
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Check the task files in order.");
    await box.press("Enter");
    const show = page.getByRole("button", { name: "Show steps", exact: true });
    await show.click();
    await page.getByRole("button", { name: "Hide steps", exact: true }).click();
    await page.getByText("Recovered with no duplicate work.", { exact: true }).first().waitFor({ timeout: 75000 });
    await page.getByText("All reads finished. Preparing summary.", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "125 steps", exact: true }).first().waitFor({ timeout: 4000 });
    assert.equal(await count("read_file"), steps);
    assert.equal(await count("stream_chat"), steps + 2);

    await box.fill("Open the example page and read it again.");
    await box.press("Enter");
    await page.getByText("Finished browsing.", { exact: true }).first().waitFor({ timeout: 6000 });
    assert.equal(await count("browser_open"), 1);
    assert.equal(await count("browser_read"), 1);
    await page.getByRole("button", { name: "Close browser pane" }).click({ timeout: 4000 });

    await box.fill("Check the remaining files.");
    await box.press("Enter");
    for (const [index, seconds] of waits.entries()) {
      await page.getByText(new RegExp(`attempt ${index + 2} of 10`)).first().waitFor({ timeout: 6000 });
      assert.equal(await count("stream_chat"), steps + 6 + index);
      await page.clock.fastForward((seconds - 1) * 1000);
      assert.equal(await count("stream_chat"), steps + 6 + index);
      await page.clock.fastForward(1000);
    }
    await page.getByText(/Connection aborted by provider/i).first().waitFor({ timeout: 6000 });
    assert.equal(await count("stream_chat"), steps + 5 + waits.length + 1);
    assert.equal(await count("read_file"), steps);
    assert.deepEqual(errors, []);
    console.log("Passed 125 tool calls, recovery after partial output and visible failure after ten tries.");
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(dir, { recursive: true });
  }
})();
