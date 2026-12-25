const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({ configFile: "scripts/ui-harness/vite.config.mjs", server: { port: 54320, host: "127.0.0.1", hmr: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const errors = [];
    const open = async (scheme = "dark", tree = false) => {
      const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: scheme });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const LS =", `
          const [other, chat] = window.__HARNESS_CHATS__;
          const store = window.__HARNESS_LS__;
          store["alter.settings"] = JSON.stringify({ ...JSON.parse(store["alter.settings"]), theme: ${JSON.stringify(scheme)} });
          store["alter.projects"] = JSON.stringify([{ id: "bench", name: "Bench", folder: "/work/bench", setup: "npm install", commands: [{ id: "a", name: "Tests", command: "npm test" }, { id: "b", name: "", command: "npm run dev" }, { id: "c", name: "Empty", command: " " }] }]);
          chat.folder = "/work/bench";
          chat.projectId = "bench";
          const treePath = "/data/worktrees/alter/fix-print-1a2b3c";
          if (${tree}) Object.assign(chat, { folder: treePath, worktree: { source: "/work/bench", branch: "fix/print" } });
          chat.edits = { folder: chat.folder, files: ["apps/shop/src/cart.py", "apps/crm/lead.py"] };
          window.calls = [];
          const line = event => [1, JSON.stringify(event)];
          window.__HARNESS_REPLAY__ = { claude_code: [[
            line({ type: "assistant", uuid: "reply", session_id: "s", message: { content: [{ type: "text", text: "Opened the pull request." }] } }),
            line({ type: "result", session_id: "s", result: "Opened the pull request." }),
          ]] };
          window.typed = "";
          window.fail = {};
          const turn = { id: "t1", title: "Show the discount in the cart", at: new Date(2026, 1, 3, 9, 30).getTime(), late: false, restore: false, count: 2, skipped: 0, lost: ["apps/old"],
            files: [{ path: "apps/crm/lead.py", repo: "apps/crm", kind: "changed" }, { path: "apps/shop/src/cart.py", repo: "apps/shop", kind: "new" }] };
          const lists = {
            uncommitted: { "apps/crm": ["apps/crm/lead.py"], "apps/hr": [], "apps/shop": ["apps/shop/src/cart.py", "apps/shop/src/totals.py"] },
            branch: { "apps/crm": ["apps/crm/lead.py"], "apps/hr": ["apps/hr/leave.py"], "apps/shop": [] },
            turn: { "apps/crm": ["apps/crm/lead.py"], "apps/shop": ["apps/shop/src/cart.py"] },
          };
          window.trees = {
            [treePath]: { branch: "fix/print", repo: "/work/bench/apps/shop", keeps_branch: false, changes: 0, commits: 0, ignored: [".env", "node_modules/"], problem: null },
            "/data/worktrees/alter/task-1": { branch: "alter/task-1", repo: "/work/bench/apps/crm", keeps_branch: false, changes: 3, commits: 1, ignored: [], problem: null },
            "/data/worktrees/alter/task-2": { branch: "alter/task-2", repo: "/work/bench/apps/crm", keeps_branch: true, changes: 0, commits: 2, ignored: [], problem: null },
            "/data/worktrees/alter/task-3": { branch: "alter/task-3", repo: "/work/bench/apps/crm", keeps_branch: false, changes: 0, commits: 0, ignored: ["node_modules/"], problem: null },
            "/data/worktrees/alter/task-4": { branch: "", repo: null },
          };
          const LS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (/^(project_diff|new_worktree|worktree_remove|terminal_start)$/.test(cmd)) window.calls.push([cmd, JSON.parse(JSON.stringify(args))]);
          if (cmd === "git_pr") { window.asked = (window.asked || 0) + 1; return window.pr || ""; }
          if (cmd === "checkpoint_list") return args.chat === chat.id ? [turn] : [];
          if (cmd === "worktree_branch") { if (args.cwd === "/work/bench") throw "fatal: not a git repository"; return "fix/print"; }
          if (cmd === "project_repos") return ["apps/crm", "apps/hr", "apps/shop"].map(name => ({ name, folder: "/work/bench/" + name }));
          if (cmd === "project_diff") {
            const kind = args.source?.kind ?? "uncommitted";
            const groups = Object.entries(lists[kind]).map(([name, files]) => ({ name, files: files.filter(f => !args.scope || args.scope.includes(f)) }));
            const files = groups.flatMap(g => g.files);
            const file = files.includes(args.file) ? args.file : args.file && args.scope ? null : files[0] ?? null;
            return { files, file, patch: file ? "@@ -1,2 +1,2 @@\\n-old " + kind + "\\n+new " + file + "\\n end\\n" : "", cut: false,
              repos: [...groups.map(g => ({ name: g.name, count: g.files.length, base: kind === "branch" ? "upstream/develop" : null, error: null })), ...(kind === "branch" ? [{ name: "apps/old", count: 0, base: null, error: "Alter found no main branch to compare with." }] : [])] };
          }
          if (cmd === "worktree_starts") return { current: "develop", latest: ["refs/remotes/origin/develop", "refs/remotes/upstream/develop"], branches: ["refs/heads/develop", "refs/remotes/upstream/version-16"] };
          if (cmd === "new_worktree") {
            if (args.branch === "taken") throw "A branch named “taken” already exists. Choose another name.";
            return ["/data/worktrees/alter/fix-cart-9f8e7d", args.branch ?? "alter/task-new"];
          }
          if (cmd === "worktree_list") return Object.entries(window.trees).map(([path, t]) => ({ path, branch: t.branch, repo: t.repo }));
          if (cmd === "worktree_state") {
            if (window.slowState) await new Promise(resolve => setTimeout(resolve, window.slowState));
            const top = Object.keys(window.trees).find(p => args.path === p || args.path.startsWith(p + "/"));
            if (!top) throw "This worktree is already gone.";
            return { path: top, ...window.trees[top] };
          }
          if (cmd === "worktree_size") return 412_000_000;
          if (cmd === "worktree_remove") {
            const { branch, keeps_branch } = window.trees[args.path];
            delete window.trees[args.path];
            return { branch: keeps_branch ? branch : null };
          }
          if (cmd === "terminal_start") return "shell";
          if (cmd === "terminal_busy") return !!window.programRuns;
          if (cmd === "terminal_io") { window.typed += args.input || ""; return args.input ? Array.from(new TextEncoder().encode(args.input)) : []; }
        `);
        await route.fulfill({ response, body });
      });
      await page.goto("http://127.0.0.1:54320", { timeout: 60000 });
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      const button = name => page.getByRole("button", { name, exact: true });
      const pick = async (title, option) => {
        await page.getByRole("combobox", { name: title, exact: true }).click();
        await page.getByRole("option", { name: option, exact: true }).click();
      };
      return { page, context, button, pick, calls: name => page.evaluate(n => window.calls.filter(c => c[0] === n).map(c => c[1]), name) };
    };
    const shot = async (page, name) => { if (!process.env.ALTER_REPO_SHOTS) return; await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.ALTER_REPO_SHOTS, name + ".png") }); };
    const menu = page => page.getByRole("button", { name: /Chat folder and project/ }).click();

    for (const scheme of ["dark", "light"]) {
      const { page, context, button, pick, calls } = await open(scheme);
      const work = page.getByRole("complementary", { name: "Work", exact: true });
      const changed = work.getByRole("region", { name: "Changed files" });
      await changed.getByText("apps/shop", { exact: true }).waitFor();
      await changed.getByText("src/cart.py", { exact: true }).waitFor();
      await work.getByText("Show the discount in the cart").click();
      await work.getByText("Alter could not read apps/old after this turn", { exact: false }).waitFor();
      await shot(page, "repos-work-" + scheme);
      await button("Project changes, files and terminal").click();
      await page.getByText("new apps/crm/lead.py").waitFor();
      await page.getByText("3 changed files", { exact: true }).waitFor();
      await pick("Repository", "apps/shop");
      await page.getByText("new apps/shop/src/cart.py").waitFor();
      await page.getByText("2 changed files", { exact: true }).waitFor();
      assert.equal(await page.getByText("new apps/crm/lead.py").count(), 0);
      await shot(page, "repos-changes-" + scheme);
      await pick("Repository", "apps/hr");
      await page.getByText("No local changes", { exact: true }).waitFor();
      await pick("Repository", "All repositories");
      await page.getByRole("combobox", { name: "Show changes from", exact: true }).click();
      await shot(page, "changes-from-" + scheme);
      await page.keyboard.press("Escape");
      await pick("Show changes from", "Whole branch");
      await page.getByText("old branch").first().waitFor();
      await page.getByText("Could not read apps/old.", { exact: false }).waitFor();
      await shot(page, "changes-branch-" + scheme);
      await pick("Show changes from", "Show the discount in the cart");
      await page.getByText("old turn").first().waitFor();
      const last = (await calls("project_diff")).filter(call => !call.file).pop();
      assert.equal(last.source.id, "t1");
      assert.equal(last.scope, null);
      await button("Refresh changes").click();
      await page.waitForFunction(() => window.calls.some(c => c[0] === "project_diff" && c[1].fresh === true));
      const commands = page.getByRole("group", { name: "Project commands" });
      assert.deepEqual(await commands.getByRole("button").allInnerTexts(), ["Tests", "npm run dev"]);
      await commands.getByRole("button", { name: "Tests" }).click();
      await page.waitForFunction(() => window.typed === "\x05\x15npm test\r");
      await shot(page, "project-commands-" + scheme);
      await page.evaluate(() => { window.programRuns = true; });
      await commands.getByRole("button", { name: "npm run dev" }).click();
      await page.waitForFunction(() => window.typed === "\x05\x15npm test\r\x05\x15npm run dev\r");
      await button("Terminal 2").waitFor();
      assert.equal(await button("Terminal 2").getAttribute("aria-pressed"), "true");
      await context.close();
    }
    console.log("changes by repository, branch and turn, and project commands passed");

    for (const scheme of ["dark", "light"]) {
      const { page, context, button, pick, calls } = await open(scheme);
      await menu(page);
      const toggle = page.getByRole("switch", { name: "Undo file changes" });
      await toggle.getByText("On", { exact: true }).waitFor();
      assert.equal(await toggle.isDisabled(), false);
      await button("New chat in worktree…").click();
      const dialog = page.getByRole("dialog", { name: "New chat in a worktree" });
      await dialog.getByRole("button", { name: "Create worktree" }).waitFor();
      await pick("Repository", "apps/shop");
      await dialog.getByLabel("Branch name").fill("taken");
      await page.getByRole("combobox", { name: "Start from" }).click();
      await page.keyboard.press("Escape");
      assert.equal(await dialog.getByLabel("Branch name").inputValue(), "taken");
      await pick("Start from", "Newest upstream/develop");
      await shot(page, "worktree-new-" + scheme);
      await dialog.getByRole("button", { name: "Create worktree" }).click();
      await dialog.getByText("already exists", { exact: false }).waitFor();
      await dialog.getByLabel("Branch name").fill("fix/cart");
      await dialog.getByLabel("Branch name").press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual((await calls("new_worktree"))[1], { cwd: "/work/bench/apps/shop", branch: "fix/cart", from: "refs/remotes/upstream/develop" });
      await page.waitForFunction(() => window.typed === "\x05\x15npm install\r");
      assert.equal((await calls("terminal_start"))[0].cwd, "/data/worktrees/alter/fix-cart-9f8e7d");
      assert.equal(await button("Terminal").getAttribute("aria-pressed"), "true");
      await shot(page, "worktree-setup-" + scheme);
      await page.getByText("Weekly report draft", { exact: true }).first().click();
      await menu(page);
      await button("New chat in worktree…").click();
      await page.getByRole("combobox", { name: "Start from" }).getByText("Newest upstream/develop").waitFor();
      await page.getByRole("combobox", { name: "Repository" }).getByText("apps/shop").waitFor();
      await dialog.getByRole("checkbox").uncheck();
      await dialog.getByRole("button", { name: "Create worktree" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await calls("new_worktree"))[2].branch, undefined);
      assert.equal((await calls("terminal_start")).length, 1);
      await context.close();
    }
    console.log("a worktree with its own branch, start and setup passed");

    {
      const { page, context } = await open("dark", true);
      await page.waitForFunction(() => window.asked);
      await page.waitForTimeout(500);
      await page.evaluate(() => { window.asked = 0; window.pr = JSON.stringify({ url: "https://github.com/sample/shop/pull/12" }); });
      const input = page.getByLabel("Message Alter", { exact: true });
      await input.fill("Open a pull request");
      await input.press("Enter");
      await page.getByText("Opened the pull request.").first().waitFor();
      await page.waitForFunction(() => window.asked === 1);
      await page.getByText("#12", { exact: false }).first().waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      assert.equal(await page.evaluate(() => window.asked), 1);
      await context.close();
    }
    console.log("the pull request of a worktree shows after the turn that opened it");

    {
      const { page, context, button, calls } = await open("dark", true);
      const alert = page.getByRole("alertdialog");
      const menuItem = async name => {
        await page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click({ button: "right" });
        await page.getByRole("menuitem", { name, exact: true }).or(button(name)).first().click();
      };
      await menuItem("Archive");
      await alert.getByText("Remove the worktree of this chat too?", { exact: false }).waitFor();
      await alert.getByText("These files that Git ignores are deleted: .env.", { exact: false }).waitFor();
      await shot(page, "worktree-archive-dark");
      await page.keyboard.press("Enter");
      await alert.waitFor({ state: "hidden" });
      assert.deepEqual(await calls("worktree_remove"), []);
      await context.close();

      const two = await open("dark", true);
      await two.page.evaluate(() => { window.slowState = 1500; });
      await two.page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click({ button: "right" });
      await two.page.getByRole("menuitem", { name: "Archive", exact: true }).or(two.button("Archive")).first().click();
      await two.page.getByLabel("Chat sidebar").getByText("Fix the login redirect", { exact: true }).click({ button: "right" });
      await two.page.getByRole("menuitem", { name: "Delete", exact: true }).or(two.button("Delete")).first().click();
      await two.page.getByRole("alertdialog").getByText("Delete \"Fix the login redirect\"?", { exact: false }).waitFor();
      await two.page.waitForTimeout(2500);
      await two.page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await two.button("Keep worktree").click();
      assert.equal(await two.page.getByText("Fix the login redirect", { exact: true }).count(), 0);
      assert.deepEqual(await two.calls("worktree_remove"), []);
      await two.context.close();

      const kept = await open("dark", true);
      await kept.page.evaluate(() => { Object.values(window.trees)[0].changes = 2; });
      await kept.page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click({ button: "right" });
      await kept.page.getByRole("menuitem", { name: "Delete", exact: true }).or(kept.button("Delete")).first().click();
      await kept.page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await kept.page.getByText("The worktree of this chat was kept. It has 2 files not committed.", { exact: false }).waitFor();
      assert.deepEqual(await kept.calls("worktree_remove"), []);
      await kept.context.close();

      const gone = await open("dark", true);
      await gone.page.getByLabel("Chat sidebar").getByText("Weekly report draft", { exact: true }).click({ button: "right" });
      await gone.page.getByRole("menuitem", { name: "Delete", exact: true }).or(gone.button("Delete")).first().click();
      await gone.page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await gone.button("Remove worktree").click();
      await gone.page.getByText("Worktree and branch removed.").waitFor();
      assert.deepEqual(await gone.calls("worktree_remove"), [{ path: "/data/worktrees/alter/fix-print-1a2b3c" }]);
      await gone.context.close();
    }
    console.log("worktrees after archive and delete passed");

    for (const scheme of ["dark", "light"]) {
      const { page, context, button, calls } = await open(scheme, true);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+," : "Control+,");
      const row = page.getByText("Worktrees", { exact: true });
      await row.scrollIntoViewIfNeeded();
      await button("Show").last().click();
      await page.getByText("3 files not committed").waitFor();
      await page.getByText("2 commits only here").waitFor();
      await page.getByText("Its repository was moved or deleted").waitFor();
      await page.getByText(/412 MB/).first().waitFor();
      const remove = button("Remove");
      assert.deepEqual(await remove.evaluateAll(all => all.map(b => b.disabled)), [false, true, false, false, true]);
      await remove.nth(2).scrollIntoViewIfNeeded();
      await shot(page, "worktree-list-" + scheme);
      await remove.nth(2).click();
      await page.getByRole("alertdialog").getByText("The branch alter/task-2 and all commits stay in the repository.", { exact: false }).waitFor();
      await shot(page, "worktree-remove-" + scheme);
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove worktree" }).click();
      await page.getByText("Worktree removed. The branch alter/task-2 is still in the repository.").waitFor();
      await page.getByRole("button", { name: "Projects", exact: true }).first().click();
      await page.getByText("/work/bench").first().click();
      await page.getByLabel("Setup command", { exact: true }).fill("make setup");
      await button("Add command").click();
      await page.getByLabel("Command name").nth(3).fill("Lint");
      await shot(page, "project-setup-" + scheme);
      assert.equal((await calls("worktree_remove")).length, 1);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("alter.projects"))[0]);
      assert.deepEqual([saved.setup, saved.commands.length, saved.commands[3].name], ["make setup", 4, "Lint"]);
      await context.close();
    }
    assert.deepEqual(errors, []);
    console.log("the worktree list and project commands in Settings passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
