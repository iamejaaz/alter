const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52849, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[1].prs = ["sample/app#17"];
        window.__HARNESS_CHATS__[1].connectionId = "conn-cc";
        if (location.search === "?hide" || location.search === "?merged") {
          window.__HARNESS_CHATS__[1].queue = [{ autoFixPr: "sample/app#17", text: "Fix pending review" }];
          if (location.search === "?hide") window.__HARNESS_CHATS__[1].queueHeld = "stopped";
        }
        window.checks = [];
        const originalTimer = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => originalTimer(fn, ms === 45000 ? 150 : ms, ...args);
        const state = window.__HARNESS_FOLLOW_UP__ = {
          runs: [], followUps: [], followUp(args) { this.followUps.push(args); return true; }
        };
        const gate = new Promise(resolve => { state.finish = resolve; });
        const entry = (event, delay = 5) => [delay, JSON.stringify(event)];
        window.__HARNESS_REPLAY__ = {
          claude_code: [[
            entry({ type: "assistant", message: { content: [{ type: "text", text: "The initial scan is complete." }] } }),
            entry({ type: "system", subtype: "task_started", task_id: "agent", subagent_type: "Reviewer", description: "Review navigation" }),
            entry({ type: "system", subtype: "task_notification", task_id: "agent", status: "completed", summary: "All checks passed" }, gate),
            entry({ type: "result", result: "Finished reviewing navigation." }),
          ], [
            entry({ type: "result", result: "The sidebar looks good." }),
          ], [
            entry({ type: "result", result: "Checked the new reply." }),
          ]],
        };
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "notify") (window.notes ??= []).push(args.title + ": " + args.body);
          if(cmd === "pr_meta") {
            window.polls = (window.polls ?? 0) + 1;
            if (window.blind) return args.refs.map(key => ({ key, error: "Sign in to the GitHub CLI to see details here." }));
            return args.refs.map(key => ({
              key, number: 17, repo: "sample/app", branch: "test", headSha: "same",
              state: location.search === "?merged" ? "MERGED" : "OPEN", ci: window.ci ?? "passing", conflicts: !!window.conflict, ciPassed: 1, ciTotal: 1, additions: 124, deletions: 62, threads: 2, events: window.checks
            }));
          }
        `);
      await route.fulfill({ response, body });
    });
    const box = page.getByLabel("Message Alter", { exact: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const user = page.locator('[data-chat-message="user"]');
    const assistant = page.locator('[data-chat-message="assistant"]');
    const followUp = "Also check the sidebar.";
    await page.goto(server.resolvedUrls.local[0] + "?accepted");
    const chat = name => page.getByText(name, { exact: true }).first().click();
    await chat("Weekly report draft");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === "conn-cc");
    await box.fill("Review navigation.");
    await box.press("Enter");
    const toggle = button("Work");
    const panel = page.getByRole("complementary", { name: "Work" });
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await panel.getByText("Review navigation", { exact: true }).waitFor();
    await panel.getByLabel("Hide pull request #17").waitFor();
    await page.setViewportSize({ width: 720, height: 560 });
    await panel.getByTitle("1/1 checks passed").press("Enter");
    await panel.getByText("Review comments").waitFor();
    await page.getByLabel("Auto-fix CI, comments and conflicts").check();
    assert(await page.locator("main").evaluate(el => el.clientWidth >= 330 && el.scrollWidth === el.clientWidth));
    assert(await panel.evaluate(el => el.scrollWidth === el.clientWidth));
    await panel.getByLabel("Auto-fix CI, comments and conflicts").press("Escape");
    await panel.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1360, height: 800 });
    await chat("Fix the login redirect");
    await page.evaluate(() => { window.checks = ["review-1"]; });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.prWatch"))["sample/app#17"].handled?.includes("review-1"));
    await page.evaluate(() => { window.checks.push("failed-check"); });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.prWatch"))["sample/app#17"].handled?.includes("failed-check"));
    await chat("Weekly report draft");
    await button("Remove queued message").waitFor();
    assert.equal(await button("Remove queued message").count(), 1);
    assert.equal(await page.getByText("Interrupt and send").count(), 0);
    await toggle.click();
    const autoFix = panel.getByLabel("Auto-fix CI, comments and conflicts");
    if (!await autoFix.isVisible()) await panel.getByTitle("1/1 checks passed").click();
    await autoFix.uncheck();
    await button("Remove queued message").waitFor({ state: "detached" });
    await autoFix.check();
    await page.evaluate(() => window.checks.push("new-review"));
    await button("Remove queued message").waitFor();
    await toggle.click();
    await box.fill(followUp);
    await button("Send while running").click();
    await user.getByText(followUp, { exact: true }).waitFor();
    await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.finish());
    await assistant.getByText("The sidebar looks good.", { exact: true }).waitFor();
    await page.waitForTimeout(480);
    const runs = await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs);
    assert.equal(runs.length, 2);
    assert.match(runs[1].prompt, /gh pr checks/);
    await page.evaluate(() => window.checks.push("new-reply-same-head"));
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 3);
    await button("Stop generating").waitFor({state:"detached"});
    await page.goto(server.resolvedUrls.local[0] + "?stop");
    await chat("Weekly report draft");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.settings")).activeConnectionId === "conn-cc");
    await box.fill("Check the release.");
    await box.press("Enter");
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 1);
    await button("Stop generating").click();
    await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.finish());
    await button("Stop generating").waitFor({ state: "detached" });
    await button("Resume Auto-fix").waitFor();
    await page.evaluate(() => window.checks.push("late-comment"));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.prWatch"))["sample/app#17"].handled?.includes("late-comment"));
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length > 1 || document.body.innerText.includes("Resume queue"));
    assert.equal(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.length), 1, "A new comment restarted a stopped chat");
    await button("Resume queue").click();
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 2);
    await page.goto(server.resolvedUrls.local[0] + "?hide");
    await chat("Weekly report draft");
    await button("Remove queued message").waitFor();
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await button("Hide pull request #17").click();
    await button("Remove queued message").waitFor({ state: "detached" });
    await page.goto(server.resolvedUrls.local[0] + "?merged");
    await chat("Weekly report draft");
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("alter.prWatch"))["sample/app#17"].autoFix === false);
    await button("Remove queued message").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.length), 0);
    await page.goto(server.resolvedUrls.local[0] + "?green");
    await chat("Weekly report draft");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await panel.getByTitle("1/1 checks passed").click();
    await autoFix.check();
    await chat("Fix the login redirect");
    const polls = async n => {
      const from = await page.evaluate(() => window.polls);
      await page.waitForFunction(from => window.polls >= from, from + n);
    };
    await polls(4);
    assert.equal(await page.evaluate(() => window.notes?.length ?? 0), 0, "Checks that were already green sent a notification");
    await page.evaluate(() => { window.ci = "pending"; });
    await polls(2);
    await page.evaluate(() => { window.ci = "passing"; });
    await page.waitForFunction(() => window.notes?.length === 1);
    await polls(4);
    assert.deepEqual(await page.evaluate(() => window.notes), ["Weekly report draft: All checks pass on sample/app#17."]);
    assert.equal(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs.length), 0);
    await page.evaluate(() => { window.blind = true; });
    await polls(14);
    assert.deepEqual(await page.evaluate(() => window.notes.slice(1)), ["Weekly report draft: Auto-fix cannot check sample/app#17. Sign in to the GitHub CLI to see details here."]);
    await chat("Weekly report draft");
    await panel.getByText(/^Not up to date/).waitFor();
    await page.evaluate(() => { window.blind = false; });
    await panel.getByText(/^Not up to date/).waitFor({ state: "detached" });
    await page.evaluate(() => { window.conflict = true; });
    await panel.getByText("Conflicts", { exact: true }).waitFor();
    if (!await autoFix.isVisible()) await panel.getByTitle("1/1 checks passed").click();
    await panel.getByRole("button", { name: "Resolve conflicts" }).click();
    await user.getByText("Resolve the merge conflicts on sample/app#17", { exact: true }).waitFor();
    await page.waitForFunction(() => window.__HARNESS_FOLLOW_UP__.runs.length === 1);
    assert.match(await page.evaluate(() => window.__HARNESS_FOLLOW_UP__.runs[0].prompt), /merge the latest base branch into the PR branch.*never force push/);
    assert.deepEqual(errors, []);
    console.log("Inactive chat, same-head feedback, direct follow-up, deferred Auto-fix, green checks and conflicts passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
