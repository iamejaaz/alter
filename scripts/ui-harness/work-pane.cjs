const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52892, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, colorScheme: "light" });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const [a, b] = window.__HARNESS_CHATS__;
        a.folder = b.folder = "/projects/atlas";
        a.prs = ["sample/atlas#42"];
        a.edits = { folder: a.folder, files: ["src/login.ts"] };
        a.taskSnapshot = { runId: "prior", tasks: [{ id: "check", desc: "Check redirects", status: "completed" }] };
        b.title = "Weekly report draft";
        b.messages = [
          {role:"user", content:"Can the weekly report show how many signups came from each channel?"},
          {role:"assistant", content:"The report already has the signup totals. I can group them by referral source and keep direct visits separate."}
        ];
        b.prs = ["sample/atlas#58"];
        window.preview = {pid:18, started:"today", port:5173, host:"127.0.0.1", cwd:b.folder};
        const gate = new Promise(resolve => { window.finishReview = resolve; });
        const entry = (event, delay = 1) => [delay, JSON.stringify(event)];
        window.__HARNESS_FOLLOW_UP__ = { runs: [] };
        window.__HARNESS_REPLAY__ = { claude_code: [[
          entry({ type:"assistant", message:{content:[{type:"tool_use", id:"edit", name:"Edit", input:{file_path:b.folder+"/src/report.ts"}}]} }),
          entry({ type:"user", message:{content:[{type:"tool_result", tool_use_id:"edit", content:"Updated"}]} }),
          entry({ type:"assistant", message:{content:[{type:"text", text:"The breakdown is ready. Direct visits now have their own row, and the totals match the original report."}]} }),
          entry({ type:"system", subtype:"task_started", task_id:"review", subagent_type:"Reviewer", description:"Review the signup breakdown" }),
          entry({ type:"system", subtype:"task_progress", task_id:"review", description:"Checking totals across channels", usage:{tool_uses:3} }),
          entry({ type:"system", subtype:"task_notification", task_id:"review", status:"stopped", summary:"Review stopped" }, gate),
          entry({ type:"result", result:"Stopped the review." })
        ]] };
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "git_pr") return JSON.stringify({url:"https://github.com/sample/atlas/pull/99"});
          if (cmd === "pr_meta") return args.refs.map(key => ({
            key, number:Number(key.split("#")[1]), repo:"sample/atlas", state:"OPEN",
            title:key.endsWith("#58") ? "Group signups by referral source" : "Keep the login destination",
            branch:"report/channels", ci:"passing", ciPassed:7, ciTotal:7, additions:36, deletions:4, events:[]
          }));
          if (cmd === "chat_previews") return args.convId === b.id && window.preview ? [window.preview] : [];
          if (cmd === "worktree_branch") return "report/channels";
          if (cmd === "open_external") return window.opened = args.url;
          if (cmd === "stop_preview") {
            if (args.convId !== b.id || args.pid !== 18 || args.port !== 5173 || args.started !== "today") throw Error("Wrong server");
            return window.preview = null;
          }
          if (cmd === "claude_stop_task") {
            const run = window.__HARNESS_FOLLOW_UP__.runs[0];
            if (args.convId !== b.id || args.runId !== run.runId || args.child !== "review") throw Error("Wrong task");
            window.finishReview();
            return true;
          }
          if (cmd === "project_diff") {
            const file = window.stale ? "other.ts" : args.file;
            return {files:["src/login.ts",...(window.stale ? [] : ["src/report.ts"]),"other.ts"], file, patch:"@@ -1 +1 @@\\\\n+changed "+file};
          }
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const select = name => page.getByLabel("Chat sidebar").getByText(name, { exact: true }).click();
    const button = name => page.getByRole("button", { name, exact: true });
    const pane = page.getByRole("complementary", { name: "Work" });
    const previews = pane.getByRole("region", { name: "Previews" });
    const a = "Fix the login redirect", b = "Weekly report draft";
    const checkFirst = async () => {
      await pane.getByText("Check redirects").waitFor();
      await pane.getByText("Keep the login destination").waitFor();
      await pane.getByText("src/login.ts").waitFor();
      assert.doesNotMatch(await pane.innerText(), /signup breakdown|referral source|5173|report\.ts|This branch/);
    };
    await select(a);
    await checkFirst();
    assert.equal((await pane.boundingBox()).width, 320);
    const edge = await pane.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.borderLeftWidth, style.borderLeftStyle, style.backgroundColor];
    });
    assert.deepEqual(edge.slice(0, 2), ["1px", "solid"]);
    assert.notEqual(edge[2], await page.locator("main").first().evaluate(el => getComputedStyle(el).backgroundColor));
    const toggle = button("Work");
    const verifyToggle = async (expanded) => {
      assert.equal(await toggle.getAttribute("aria-expanded"), String(expanded));
      assert.equal(await toggle.innerText(), "");
      assert.equal(await toggle.locator("svg").count(), 1);
      const rect = await toggle.boundingBox();
      assert.ok(rect.x + rect.width >= page.viewportSize().width - 24);
    };
    await verifyToggle(true);
    await toggle.click();
    await pane.waitFor({ state: "hidden" });
    await verifyToggle(false);
    await toggle.press("Enter");
    await page.locator("#background-tasks:focus").waitFor();
    await page.keyboard.press("Escape");
    await pane.waitFor({ state: "hidden" });
    assert.ok(await toggle.evaluate(el => el === document.activeElement));
    await toggle.click();
    await checkFirst();
    const bar = await page.locator("main header").boundingBox();
    assert.equal((await pane.locator("[data-tauri-drag-region]").first().boundingBox()).height, bar.height);
    const size = el => el.evaluate(node => getComputedStyle(node).fontSize);
    assert.equal(await size(pane.getByText("Check redirects")), "14px");
    assert.equal(await size(pane.getByText("Project changes and terminal")), "13px");
    const completed = pane.getByRole("button", { name: /^Completed/ });
    await completed.click();
    await pane.getByText("Check redirects").waitFor({ state: "hidden" });
    await select(b);
    const box = page.getByLabel("Message Alter", { exact: true });
    await box.fill("Add the breakdown and check it against this week’s totals.");
    await box.press("Enter");
    const checkSecond = async () => {
      await pane.getByText("Review the signup breakdown").waitFor();
      await pane.getByText("Group signups by referral source").waitFor();
      await pane.getByText("src/report.ts").waitFor();
      await previews.getByText(/5173 · report\/channels/).waitFor();
      assert.doesNotMatch(await pane.innerText(), /redirects|login destination|login\.ts|This branch/);
      assert.doesNotMatch(await page.locator("main").innerText(), /signup breakdown|referral source\s*#58|Group signups|5173|src\/report\.ts|Checking totals/);
    };
    await checkSecond();
    await select(a);
    assert.equal(await completed.getAttribute("aria-expanded"), "false");
    await completed.click();
    await checkFirst();
    await button("Work").click();
    await select(b);
    await checkSecond();
    await pane.getByText("Review the signup breakdown").click();
    await pane.getByText("Reviewer · 3 tool calls").waitFor();
    await page.getByText(/totals match the original report\./).waitFor();
    await button("CI passing").click();
    await pane.getByText("Auto-fix CI & address comments").waitFor();
    if (process.env.ALTER_WORK_SHOT) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.ALTER_WORK_SHOT, animations: "disabled" });
    }
    await button("CI passing").click();
    await previews.getByRole("button", { name: "Open" }).click();
    assert.equal(await page.evaluate(() => window.opened), "http://127.0.0.1:5173");
    await previews.getByRole("button", { name: "Stop" }).click();
    await previews.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.preview), null);
    await button("Stop Review the signup breakdown").click();
    await pane.getByText("Review stopped").waitFor();
    await pane.getByText("src/report.ts").click();
    await page.getByText("+changed src/report.ts", { exact: false }).waitFor();
    await page.evaluate(() => { window.stale = true; });
    await button("Refresh changes").click();
    await page.getByText("No local changes").waitFor();
    assert.equal(await page.getByText(/changed other/).count(), 0);
    await button("Close project pane").click();
    await page.reload();
    await select(a);
    assert.equal(await button("Work").getAttribute("aria-expanded"), "false");
    await page.setViewportSize({ width: 900, height: 720 });
    await select(b);
    await button("Work").click();
    await pane.getByText("Group signups by referral source").waitFor();
    assert(await pane.evaluate(p => p.scrollWidth === p.clientWidth && p.getBoundingClientRect().right <= innerWidth));
    assert.deepEqual(errors, []);
    console.log("Passed shared-folder isolation, task and preview controls, CI, scoped diff, reload and narrow layout");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
