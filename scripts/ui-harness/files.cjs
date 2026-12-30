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
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const LS =", `
        const [a, b] = window.__HARNESS_CHATS__;
        a.folder = "/projects/atlas";
        delete b.folder;
        a.messages = [{ role: "user", content: "Where is the bug?" }, { role: "assistant", content: [
          "The redirect is lost in [login.py](src/login.py:40), and \`src/login.py:12-14\` builds the address.",
          "See [the config](file:///projects/atlas/config.json), [the lines](/projects/atlas/src/login.py#L20-L22), \`report.ts\` and \`frappe.get_doc\`.",
          "Outside: [hosts](/etc/hosts). Web: [docs](https://example.com/docs.py)."].join("\\n\\n") }];
        b.messages = [{ role: "assistant", content: "Look at [app](src/app.ts)." }];
        const store = window.__HARNESS_LS__;
        store["alter.fileEdits"] = JSON.stringify({ "/projects/atlas\\nsrc/login.py": { text: "not saved", version: "1" } });
        store["alter.shortcuts"] = JSON.stringify({ file: "mod+shift+y", changes: "mod+shift+l", terminal: "mod+shift+u" });
        store["alter.workPanels"] = JSON.stringify({ [a.id]: true });
        store["alter.draftComments"] = JSON.stringify({ [a.id]: [{ id: "note", kind: "text", name: "src/login.py:30", text: "step_30\\n\\nComment: Use one helper", comment: "Use one helper" }] });
        const LS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "open_external") window.opened = args.url;
        if (cmd === "installed_editors") return window.editors ?? [{ id: "vscode", name: "VS Code" }, { id: "zed", name: "Zed" }];
        if (cmd === "stream_chat") throw "HTTP 400: The request failed.";
        if (cmd === "terminal_start") return "shell";
        if (cmd === "terminal_io") return [];
        if (cmd === "open_in") {
          (window.openedIn ??= []).push(JSON.parse(JSON.stringify(args)));
          if (args.file.startsWith("/etc/")) throw "This file is outside the project folder.";
          return null;
        }`);
      await route.fulfill({ response, body });
    });
    const shot = async name => { if (process.env.ALTER_SHOTS) await page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${process.env.ALTER_LIGHT ? "light" : "dark"}.png` }); };
    await page.goto(server.resolvedUrls.local[0]);
    const sidebar = page.getByLabel("Chat sidebar");
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    const link = name => page.getByRole("link", { name, exact: true });
    const opened = async count => {
      await page.waitForFunction(count => window.openedIn?.length === count, count);
      return page.evaluate(() => window.openedIn.at(-1));
    };
    const cwd = "/projects/atlas";
    await link("login.py").click();
    assert.deepEqual(await opened(1), { cwd, file: "src/login.py", line: 40, editor: "vscode" });
    await link("src/login.py:12-14").click();
    assert.deepEqual(await opened(2), { cwd, file: "src/login.py", line: 12, editor: "vscode" });
    await link("the lines").click();
    assert.deepEqual(await opened(3), { cwd, file: "/projects/atlas/src/login.py", line: 20, editor: "vscode" });
    await link("the config").click();
    assert.deepEqual(await opened(4), { cwd, file: "/projects/atlas/config.json", editor: "vscode" });
    await link("report.ts").press("Enter");
    assert.deepEqual(await opened(5), { cwd, file: "report.ts", editor: "vscode" });
    assert.equal(await page.locator(".file-ref").count(), 2);
    await link("hosts").click();
    const outside = page.getByText("This file is outside the project folder.");
    await outside.waitFor();
    await link("docs").click();
    assert.equal(await page.evaluate(() => window.opened), "https://example.com/docs.py");
    await page.evaluate(() => { window.editors = []; window.dispatchEvent(new Event("focus")); });
    await link("login.py").click();
    assert.deepEqual(await opened(7), { cwd, file: "src/login.py", line: 40 });
    await outside.waitFor({ state: "hidden" });
    await shot("file-links");

    const work = page.getByRole("complementary", { name: "Work", exact: true });
    await work.getByRole("button", { name: "Terminal", exact: true }).waitFor();
    await page.locator(".chat-composer").getByTitle("src/login.py:30\nUse one helper").waitFor();
    for (const keys of ["ControlOrMeta+Shift+Y", "ControlOrMeta+Shift+L", "ControlOrMeta+Shift+P"]) await page.keyboard.press(keys);
    assert.equal(await page.getByRole("group", { name: "Terminals" }).count(), 0);
    await page.keyboard.press("ControlOrMeta+Shift+U");
    await page.getByRole("group", { name: "Terminals" }).getByRole("button", { name: "Terminal", exact: true }).waitFor();
    assert.doesNotMatch(await page.locator("aside").last().innerText(), /change|files/i);
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Shortcuts", exact: true }).click();
    await page.getByText("Open terminal", { exact: true }).waitFor();
    assert.equal(await page.getByText(/^(Find a file|Show changes)$/).count(), 0);
    await page.keyboard.press("Escape");

    await sidebar.getByText("Weekly report draft", { exact: true }).click();
    await link("app").click();
    await page.getByText("Attach a folder to this chat to open its files.").waitFor();
    assert.equal(await page.evaluate(() => window.openedIn.length), 7);
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    await page.locator(".chat-composer textarea").first().fill("Try again");
    await page.keyboard.press("Enter");
    await page.getByText(/^Failed ·/).waitFor();
    await link("hosts").click();
    await outside.waitFor();
    assert.deepEqual(errors, []);
    console.log("Passed file links in an editor and in the file manager, and saved state of the removed file views");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
