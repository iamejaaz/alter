const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54310, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const shot = async name => {
      if (!process.env.ALTER_TERMINAL_SHOTS) return;
      for (const theme of ["dark", "light"]) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${process.env.ALTER_TERMINAL_SHOTS}/${name}-${theme}.png`, animations: "disabled" });
      }
    };
    const button = name => page.getByRole("button", { name, exact: true });
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.__HARNESS_CHATS__[0].folder = "/projects/first";
        window.shells = {};
        window.closedShells = [];
        const CHATS =`).replace("log.push(cmd);", `
        log.push(cmd);
        if (cmd === "terminal_start") {
          const id = "shell-" + (Object.keys(window.shells).length + 1);
          window.shells[id] = { typed: "", inputs: [], out: "", busy: false };
          return id;
        }
        if (cmd === "terminal_busy") return window.shells[args.id].busy;
        if (cmd === "terminal_chat") window.shells[args.id].chat = args.chat;
        if (cmd === "terminal_close") window.closedShells.push(args.id);
        if (cmd === "terminal_io") {
          const shell = window.shells[args.id];
          if (args.input) { shell.typed += args.input; shell.inputs.push(args.input.length); }
          const out = shell.out;
          shell.out = "";
          return Array.from(new TextEncoder().encode(out));
        }`);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const sidebar = page.getByLabel("Chat sidebar");
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    await button("Work").click();
    await button("Terminal").click();
    await page.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
    await page.waitForFunction(() => window.shells["shell-1"].chat === window.__HARNESS_CHATS__[0].id);
    const key = process.platform === "darwin" ? "Meta" : "Control";
    const typed = id => page.evaluate(id => window.shells[id].typed, id);
    const clear = id => page.evaluate(id => { window.shells[id].typed = ""; window.shells[id].inputs = []; }, id);
    const terminal = page.locator(".xterm-helper-textarea");
    const paste = async text => {
      await page.evaluate(text => {
        const box = document.createElement("textarea");
        box.id = "copy-source";
        document.body.append(box);
        box.value = text;
        box.focus();
        box.select();
      }, text);
      await page.keyboard.press(`${key}+c`);
      await page.evaluate(() => document.getElementById("copy-source").remove());
      await terminal.focus();
      await page.keyboard.press(`${key}+v`);
    };
    const until = (id, value) => page.waitForFunction(([id, value]) => window.shells[id].typed === value, [id, value]);

    await paste("git status\tnow\n");
    await until("shell-1", "git status\tnow");
    await clear("shell-1");
    await paste("one\ntwo\nthree\n");
    await page.getByText("Paste 3 lines? Each line runs as soon as it is pasted.").waitFor();
    assert.equal(await typed("shell-1"), "");
    await button("Cancel").click();
    await page.waitForTimeout(150);
    assert.equal(await typed("shell-1"), "");
    await paste("one\ntwo\nthree\n");
    await button("Paste").click();
    await until("shell-1", "one\rtwo\rthree");
    await clear("shell-1");

    await page.evaluate(() => { window.shells["shell-1"].out = "\x1b[?2004h$ "; });
    await page.locator(".xterm-rows").getByText("$").waitFor();
    await paste("cd app &&\r\n  npm test\x1b[201~\nrm x\n");
    await until("shell-1", "\x1b[200~cd app &&\r  npm test[201~\rrm x\x1b[201~");
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    await clear("shell-1");
    const long = "😀".repeat(20001) + "\nend";
    await paste(long);
    await until("shell-1", `\x1b[200~${long.replace("\n", "\r")}\x1b[201~`);
    assert.ok(await page.evaluate(() => Math.max(...window.shells["shell-1"].inputs) <= 16000));
    await clear("shell-1");
    await paste("x".repeat(500001));
    await page.getByText("This text is too long to paste. Paste up to 500,000 characters at a time.").waitFor();
    assert.equal(await typed("shell-1"), "");

    const pane = page.locator("aside").filter({ has: button("Close terminal pane") });
    const closed = () => page.evaluate(() => window.closedShells);
    const helper = page.locator(".xterm-helper-textarea:focus");
    const write = async (id, text) => {
      await page.waitForFunction(id => window.shells[id], id);
      await page.evaluate(([id, text]) => { window.shells[id].out = text; }, [id, text]);
    };
    await button("New terminal").click();
    await helper.waitFor({ state: "attached" });
    await write("shell-2", "second$ ");
    await pane.locator(".xterm-rows:visible").getByText("second$").waitFor();
    assert.equal(await button("Terminal 2").getAttribute("aria-pressed"), "true");
    await page.keyboard.type("ls");
    await until("shell-2", "ls");
    assert.equal(await typed("shell-1"), "");
    await button("Terminal 1").click();
    await helper.waitFor({ state: "attached" });
    assert.equal(await pane.locator(".xterm-rows:visible").getByText("second$").count(), 0);
    await button("New terminal").click();
    await helper.waitFor({ state: "attached" });
    await write("shell-3", "~/projects/first $ npm run dev\r\n\r\n  VITE ready in 212 ms\r\n\r\n  Local: http://localhost:5173/\r\n");
    await pane.locator(".xterm-rows:visible").getByText("VITE ready").waitFor();
    await shot("terminals");
    await button("Terminal 2").click();
    await button("Close terminal 2").click();
    await button("Terminal 2").waitFor({ state: "detached" });
    assert.deepEqual(await closed(), ["shell-2"]);
    assert.equal(await button("Terminal 3").getAttribute("aria-pressed"), "true");

    await button("Back to Work").click();
    await page.getByText("2 terminals open").waitFor();
    await shot("work-with-terminals");
    assert.deepEqual(await closed(), ["shell-2"]);
    await sidebar.getByText("Weekly report draft", { exact: true }).click();
    await sidebar.getByText("Fix the login redirect", { exact: true }).click();
    await button("Terminal 2 terminals open").click();
    assert.equal(await button("Terminal 3").getAttribute("aria-pressed"), "true");
    await pane.locator(".xterm-rows:visible").getByText("VITE ready").waitFor();

    await page.evaluate(() => { window.shells["shell-1"].busy = window.shells["shell-3"].busy = true; });
    await button("Close terminal 3").click();
    await page.getByText("A program is running in this terminal. Stop it and close the terminal?").waitFor();
    await button("Cancel").click();
    await button("Close terminal pane").click();
    await page.getByText("Programs are running in 2 terminals. Stop them and close the pane?").waitFor();
    await button("Cancel").click();
    assert.deepEqual(await closed(), ["shell-2"]);
    await button("Close terminal pane").click();
    await button("Stop and close").click();
    const work = page.getByRole("complementary", { name: "Work", exact: true });
    const entry = work.getByRole("button", { name: "Terminal", exact: true });
    await entry.waitFor();
    assert.deepEqual((await closed()).sort(), ["shell-1", "shell-2", "shell-3"]);

    await entry.click();
    await helper.waitFor({ state: "attached" });
    await button("Close terminal").click();
    await entry.waitFor();
    assert.equal((await closed()).at(-1), "shell-4");
    assert.ok(await entry.evaluate(el => el === document.activeElement));
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByPlaceholder(/Search|command/i).first();
    await palette.fill("Show changes");
    assert.equal(await page.getByRole("option", { name: /^(Show changes|Find a file)/ }).count(), 0);
    await palette.fill("Open terminal");
    await page.keyboard.press("Enter");
    await helper.waitFor({ state: "attached" });
    assert.equal(await button("Terminal").getAttribute("aria-pressed"), "true");
    assert.ok(await page.evaluate(() => window.shells["shell-5"]));

    assert.deepEqual(errors, []);
    console.log("Passed pasting into the terminal and several terminals in one chat");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
