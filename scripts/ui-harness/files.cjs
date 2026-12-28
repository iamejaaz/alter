const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54870, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1400, height: 800 }, colorScheme: process.env.ALTER_LIGHT ? "light" : "dark" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const box = page.getByLabel("Message Alter", { exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        const [a, b] = window.__HARNESS_CHATS__;
        a.folder = "/projects/atlas";
        delete b.folder;
        window.__HARNESS_CHATS__[2].folder = "/projects/atlas";
        a.messages = [{ role: "user", content: "Where is the bug?" }, { role: "assistant", content: [
          "The redirect is lost in [login.py](src/login.py:40), and \`src/login.py:12-14\` builds the address.",
          "See [the config](file:///projects/atlas/config.json), [the lines](/projects/atlas/src/login.py#L20-L22), \`report.ts\` and \`frappe.get_doc\`.",
          "Outside: [hosts](/etc/hosts). Web: [docs](https://example.com/docs.py)."].join("\\n\\n") }];
        b.messages = [{ role: "assistant", content: "Look at [app](src/app.ts)." }];
        const py = ["import frappe", "", "", "def redirect(user):", '    """Send the user back.', "", '    Keeps the first page."""',
          ...Array.from({ length: 293 }, (_, i) => "    step_" + (i + 8) + " = user.get('page', " + i + ")  # keep")].join("\\n") + "\\n";
        window.disk ??= { "src/login.py": py, "config.json": '{\\r\\n  "name": "atlas"\\r\\n}\\r\\n', "src/app.ts": "export const a = 1;\\n",
          "src/reports/report.ts": "export {};\\n", "docs/login.md": "# Login\\n", "mixed.txt": "a\\r\\nb\\n" };
        window.diffs = {
          "docs/login.md": "diff --git a/docs/login.md b/docs/login.md\\n--- a/docs/login.md\\n+++ b/docs/login.md\\n@@ -1 +1,60 @@\\n # Login\\n" + Array.from({ length: 59 }, (_, i) => "+Line " + i + "\\n").join(""),
          "src/login.py": '@@ -38,6 +38,7 @@ def redirect(user):\\n     step_38 = 1\\n-    first = user.get("page")\\n-    second = "home"\\n+    first = user.get("page") or "home"\\n+    save(first)\\n+    return first\\n     step_41 = 1\\n',
          "src/old.py": "deleted file mode 100644\\n--- a/src/old.py\\n+++ /dev/null\\n@@ -1,2 +0,0 @@\\n-import os\\n-print(1)\\n\\\\ No newline at end of file\\n",
          "src/space.py": "@@ -1 +1 @@\\n-a = 1\\n+a  = 1\\n",
          "logo.png": "Binary files a/logo.png and b/logo.png differ\\n",
        };
        const hash = text => String(text.length) + ":" + text;
        const CHATS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "open_external") window.opened = args.url;
        if (cmd === "project_diff") {
          const files = Object.keys(window.diffs), file = args.file ?? files[0];
          (window.asked ??= []).push([args.file, !!args.hideSpace].join());
          return { files, file: file ?? null, patch: file === "src/space.py" && args.hideSpace ? "" : window.diffs[file] ?? "" };
        }
        if (cmd === "project_files") return Object.keys(window.disk);
        if (cmd === "open_in") { window.openedIn = args; return null; }
        if (cmd === "project_file_open" || cmd === "project_file_save") {
          const file = args.file.replace(/^\\/projects\\/atlas\\//, "");
          if (file.startsWith("/")) throw "This file is outside the project folder.";
          if (cmd === "project_file_save") {
            (window.saves ??= []).push(args);
            if (window.slowSave) await new Promise(done => { window.finishSave = done; });
            if (window.disk[file] === undefined || hash(window.disk[file]) !== args.version) throw "changed";
            window.disk[file] = args.text;
          }
          if (window.disk[file] === undefined) throw "This file is no longer there.";
          return { file, text: window.disk[file], version: hash(window.disk[file]) };
        }`);
      await route.fulfill({ response, body });
    });
    const shot = async name => { if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${process.env.ALTER_LIGHT ? "light" : "dark"}.png` }); };
    await page.goto(server.resolvedUrls.local[0]);
    const sidebar = page.getByLabel("Chat sidebar");
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    const find = page.getByRole("combobox", { name: "Find a file" });
    const line = n => page.locator(`.code-line[data-n$=" ${n}"]:visible`);
    const visible = async n => {
      await page.waitForFunction(n => {
        const el = document.querySelector(`.code-line[data-n$=" ${n}"]`), rect = el?.getBoundingClientRect();
        return rect && rect.top > 80 && rect.bottom < innerHeight;
      }, n);
    };

    await page.getByRole("link", { name: "login.py", exact: true }).click();
    await visible(40);
    assert.equal(await find.inputValue(), "src/login.py");
    assert.ok(await line(40).evaluate(el => el.classList.contains("shown")));
    assert.equal(await page.locator(".code-line .hljs-string").count() > 100, true);
    assert.match(await line(6).evaluate(el => el.innerHTML), /^<span class="hljs-string"><\/span>$/);
    assert.equal(await page.locator(".code-line").count(), 300);
    await shot("file-from-link");
    await page.getByRole("link", { name: "src/login.py:12-14" }).click();
    await visible(12);
    assert.deepEqual(await page.locator(".code-line.shown").evaluateAll(all => all.map(el => el.dataset.n.trim())), ["12", "13", "14"]);
    await page.getByRole("link", { name: "the lines" }).click();
    await visible(20);
    await page.getByRole("link", { name: "the config" }).click();
    await page.locator(".code-line").getByText('"atlas"').waitFor();
    await page.getByRole("link", { name: "report.ts" }).press("Enter");
    await page.locator(".code-line").getByText("export").waitFor();
    assert.equal(await find.inputValue(), "src/reports/report.ts");
    assert.equal(await page.locator(".file-ref").count(), 2);
    await page.getByRole("link", { name: "hosts" }).click();
    await page.getByText("This file is outside the project folder.").waitFor();
    await page.getByRole("link", { name: "docs" }).click();
    assert.equal(await page.evaluate(() => window.opened), "https://example.com/docs.py");

    await find.click();
    await find.fill("login");
    assert.deepEqual(await page.getByRole("option").evaluateAll(all => all.map(el => el.title)), ["src/login.py", "docs/login.md"]);
    await shot("file-search");
    await find.press("ArrowDown");
    assert.equal(await page.locator("[role=option][aria-selected=true]").getAttribute("title"), "docs/login.md");
    await find.fill("src login:30");
    await find.press("Enter");
    await visible(30);

    await box.fill("Two things");
    await line(30).click({ position: { x: 10, y: 8 } });
    await line(32).click({ position: { x: 10, y: 8 }, modifiers: ["Shift"] });
    const note = page.getByRole("textbox", { name: "Comment on src/login.py:30-32" });
    await note.fill("Use one helper");
    await shot("file-comment");
    await button("Work").click();
    await button("Work").click();
    assert.equal(await note.inputValue(), "Use one helper");
    await note.press("Enter");
    await note.waitFor({ state: "detached" });
    assert.equal(await box.inputValue(), "Two things");
    const chip = page.locator(".chat-composer").getByTitle("src/login.py:30-32\nUse one helper");
    await chip.waitFor();
    const from = await line(33).boundingBox(), to = await line(35).boundingBox();
    await page.mouse.move(from.x + 10, from.y + 8);
    await page.mouse.down();
    await page.mouse.move(to.x + 10, to.y + 8, { steps: 4 });
    await page.mouse.up();
    await page.getByRole("textbox", { name: "Comment on src/login.py:33-35" }).press("Escape");
    await page.getByRole("form", { name: "Comment on code" }).waitFor({ state: "detached" });
    await line(31).click({ position: { x: 200, y: 8 } });
    await page.getByRole("textbox", { name: "Comment on src/login.py:31" }).press("Escape");

    await button("Edit this file").click();
    const editor = page.getByRole("textbox", { name: "Edit login.py" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Edit login.py" && document.activeElement.scrollTop > 100);
    await editor.press("ControlOrMeta+ArrowUp");
    await editor.evaluate(el => el.setSelectionRange(0, 0));
    await page.keyboard.type("# first");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await shot("file-edit");
    await page.keyboard.press("Escape");
    await editor.waitFor();
    await sidebar.getByText("Weekly report draft", { exact: true }).click();
    await page.getByRole("link", { name: "app" }).click();
    await page.getByText("Attach a folder to this chat to open its files here.").waitFor();
    await page.reload();
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    await page.getByText("1 file not saved").waitFor();
    await chip.waitFor();
    assert.equal(await box.inputValue(), "Two things");
    await button("Project changes, files and terminal 1 file not saved").click();
    await button("Files").click();
    await page.getByRole("option", { name: /login\.py.*Not saved/ }).click();
    assert.match(await editor.inputValue(), /^# first\n {4}import frappe\n/);
    await editor.press("ControlOrMeta+s");
    await button("Done").waitFor();
    assert.match(await page.evaluate(() => window.disk["src/login.py"]), /^# first\n {4}import frappe\n/);
    assert.equal(await page.evaluate(() => localStorage.getItem("alter.fileEdits")), null);
    assert.ok(await editor.evaluate(el => el === document.activeElement));

    await editor.evaluate(el => el.setSelectionRange(0, 0));
    await page.keyboard.type("mine ");
    await page.evaluate(() => { window.disk["src/login.py"] = "agent\n"; });
    await button("Save").click();
    await page.getByRole("alert").getByText("This file changed on disk after you opened it. Nothing was overwritten, and your edits are kept here.").waitFor();
    assert.equal(await page.evaluate(() => window.disk["src/login.py"]), "agent\n");
    assert.match(await editor.inputValue(), /^mine # first/);
    assert.ok(await button("Save").isDisabled());
    await shot("file-conflict");
    await button("Load the new version").click();
    await button("Cancel").click();
    assert.match(await editor.inputValue(), /^mine # first/);
    await button("Load the new version").click();
    await button("Discard edits").click();
    await page.locator(".code-line").getByText("agent").waitFor();
    await page.evaluate(() => { window.disk["src/login.py"] = "agent again\n"; window.dispatchEvent(new Event("focus")); });
    await page.locator(".code-line").getByText("agent again").waitFor();

    await page.getByRole("link", { name: "the config" }).click();
    await button("Edit this file").click();
    const json = page.getByRole("textbox", { name: "Edit config.json" });
    await json.evaluate(el => el.setSelectionRange(0, 0));
    await page.keyboard.type(" ");
    await button("Save").click();
    await button("Done").click();
    assert.equal(await page.evaluate(() => window.disk["config.json"]), ' {\r\n  "name": "atlas"\r\n}\r\n');
    await find.click();
    await find.fill("mixed");
    await find.press("Enter");
    await page.getByLabel("Contents of mixed.txt").getByText("b").waitFor();
    assert.ok(await button("Edit this file").isDisabled());
    await box.focus();
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Find a file");
    await page.keyboard.press("Escape");
    assert.equal(await find.inputValue(), "mixed.txt");
    await button("Terminal").click();
    await page.getByRole("link", { name: "login.py", exact: true }).click();
    await page.locator(".code-line").getByText("agent again").waitFor();

    await button("Changes").click();
    await page.getByText("5 changed files").waitFor();
    const changes = file => page.locator(`[data-changes="${file}"]`);
    await changes("docs/login.md").getByText("+59").waitFor();
    const doc = changes("docs/login.md").getByRole("button").first();
    await doc.click();
    const open = await doc.getAttribute("aria-expanded");
    await button("Files").click();
    await button("Changes").click();
    assert.equal(await doc.getAttribute("aria-expanded"), open);
    await changes("src/login.py").getByText("save(first)").waitFor();
    assert.equal(await changes("src/login.py").locator(".code-line .hljs-string").first().textContent(), '"page"');
    assert.deepEqual(await changes("src/login.py").locator(".code-line").evaluateAll(all => all.map(el => el.dataset.n.trim().replace(/ +/g, " "))),
      ["", "38 38", "39 -", "40 -", "39 +", "40 +", "41 +", "41 42"]);
    await changes("logo.png").getByText("Binary files").waitFor();
    await changes("src/old.py").getByText("No newline at end of file").waitFor();
    assert.equal(await changes("src/old.py").getByRole("button", { name: "Show the whole file src/old.py" }).count(), 0);
    await changes("src/login.py").getByText("second =").click();
    await changes("src/login.py").getByText("save(first)").click({ modifiers: ["Shift"] });
    await page.getByRole("textbox", { name: "Comment on src/login.py:39-40", exact: true }).fill("Keep the old default");
    await shot("diff-comment");
    await button("Cancel").click();
    await changes("src/login.py").getByRole("group").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByRole("textbox", { name: "Comment on src/login.py:39-40 (removed)" }).press("Escape");
    const pick = async choice => { await page.getByRole("combobox", { name: "View changes as" }).click(); await page.getByRole("option", { name: choice }).click(); };
    await pick("Hide whitespace changes");
    await changes("src/space.py").getByText("Only whitespace changes").waitFor();
    await pick("Fold all files");
    assert.equal(await page.locator("[data-changes] .code-line").count(), 0);
    await shot("diff-folded");
    await pick("Unfold all files");
    await changes("src/space.py").getByText("Only whitespace changes").waitFor();
    await changes("src/login.py").getByRole("button", { name: "Show the whole file src/login.py" }).click();
    await page.locator(".code-line:visible").getByText("agent again").waitFor();
    await button("Changes").click();
    await pick("Show whitespace changes");
    await changes("src/space.py").getByText("+1").waitFor();

    await page.setViewportSize({ width: 1900, height: 800 });
    const login = changes("src/login.py").locator(".split");
    await login.waitFor();
    await login.scrollIntoViewIfNeeded();
    const place = text => login.locator(".half").filter({ hasText: text }).first().boundingBox();
    const [old, now, more, gone] = [await place('user.get("page")'), await place('or "home"'), await place("save(first)"), await place('second = "home"')];
    assert.ok(old.y === now.y && old.x + old.width <= now.x + 1, "The old and the new line are side by side");
    assert.equal(more.y, gone.y);
    assert.deepEqual(await login.locator(".both:not(.note)").first().locator(".half").evaluateAll(all => all.map(el => el.dataset.n.trim())), ["38", "38"]);
    assert.equal(await changes("docs/login.md").locator(".split").count(), 0);
    await page.mouse.move(now.x + 10, now.y + 8);
    await page.mouse.down();
    await page.mouse.move(more.x + 10, more.y + 8, { steps: 4 });
    await page.mouse.up();
    await page.getByRole("textbox", { name: "Comment on src/login.py:39-40", exact: true }).waitFor();
    await shot("diff-side-by-side");
    await button("Cancel").click();
    await pick("Show in one column");
    await login.waitFor({ state: "detached" });
    await pick("Show side by side");
    await login.waitFor();
    await page.setViewportSize({ width: 1400, height: 800 });
    await login.waitFor({ state: "detached" });

    await page.getByRole("link", { name: "the config" }).click();
    await page.locator(".code-line:visible").getByText('"atlas"').waitFor();
    await page.evaluate(() => { window.disk["src/login.py"] = Array.from({ length: 300 }, (_, i) => "row " + (i + 1)).join("\n"); });
    await page.getByRole("link", { name: "login.py", exact: true }).click();
    await visible(40);
    const first = await line(38).boundingBox(), last = await line(42).boundingBox();
    await page.mouse.move(first.x + 10, first.y + 8);
    await page.mouse.down();
    await page.mouse.move(last.x + 10, last.y + 8, { steps: 4 });
    await page.mouse.move(300, last.y + 8);
    await page.mouse.up();
    await page.getByRole("textbox", { name: "Comment on src/login.py:38-42" }).fill("Only for this chat");
    await sidebar.locator("[data-chat], button").filter({ hasText: await page.evaluate(() => window.__HARNESS_CHATS__[2].title) }).first().click();
    if (!await find.isVisible()) {
      await button("Work").click();
      await page.getByRole("button", { name: /^Project changes, files and terminal/ }).click();
    }
    await page.getByRole("group", { name: "Project views" }).waitFor();
    assert.equal(await page.getByRole("form", { name: "Comment on code" }).count(), 0);
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "Comment on src/login.py:38-42" }).inputValue(), "Only for this chat");
    await button("Cancel").click();

    await button("Edit this file").click();
    await editor.waitFor();
    await editor.evaluate(el => el.setSelectionRange(0, 0));
    await page.keyboard.type("slow ");
    await page.evaluate(() => { window.slowSave = true; });
    await button("Save").click();
    await page.getByRole("link", { name: "the config" }).click();
    await page.locator(".code-line:visible").getByText('"atlas"').waitFor();
    await page.evaluate(() => { window.slowSave = false; window.finishSave(); });
    await page.waitForFunction(() => window.disk["src/login.py"].startsWith("slow row 1") && !localStorage.getItem("alter.fileEdits"));
    assert.equal(await page.locator(".code-line:visible").getByText('"atlas"').count(), 1);

    await page.evaluate(() => { window.disk["config.json"] = "a".repeat(900000); window.dispatchEvent(new Event("focus")); });
    await page.locator(".code-line:visible").getByText(/98,000 more characters/).waitFor();
    await page.locator(".code-line:visible").click({ position: { x: 10, y: 8 } });
    await page.keyboard.type("Too long");
    await page.keyboard.press("Enter");
    await page.locator(".chat-composer").getByText("First 20,000 characters only").waitFor();
    await page.evaluate(() => { window.diffs = Object.fromEntries(Array.from({ length: 450 }, (_, i) => ["src/f" + i + ".py", "@@ -1 +1 @@\n-a\n+b\n"])); });
    await button("Changes").click();
    await page.getByText("450 changed files").waitFor();
    assert.equal(await page.locator("[data-changes]").count(), 200);
    await button("Show 200 more files").click();
    await button("Show 50 more files").click();
    assert.equal(await page.locator("[data-changes]").count(), 450);
    assert.deepEqual(errors, []);
    console.log("Passed file links, search, line comments, editing, saving, conflicts and unsaved edits after a reload");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
