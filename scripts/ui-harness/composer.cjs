const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const shots = process.env.ALTER_COMPOSER_SHOTS;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54210, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ colorScheme: "dark", viewport: { width: 1200, height: 800 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/@harness/boot.js", async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace("const CHATS =", `
        window.requests = [];
        window.codexPrompts = [];
        window.__HARNESS_REPLAY__ = { codex_chat: [[
          [0, JSON.stringify({ method: "item/completed", params: { item: { type: "agentMessage", text: "Notes reviewed." } } })],
          [0, JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } })],
        ]] };
        window.__HARNESS_SKILLS__ = [
          { name: "review-notes", description: "Review the notes", project: false, file: "/Users/example/.claude/skills/review-notes/SKILL.md" },
          { name: "team-only", description: "Project skill", project: true, file: "/Users/example/projects/demo/.claude/skills/team-only/SKILL.md" },
        ];
        const stored = JSON.parse(localStorage.getItem("alter.settings"));
        if (!stored.connections.some(c => c.id === "conn-codex")) {
          stored.connections.push({ id: "conn-codex", name: "Codex", baseUrl: "codex://local", apiKey: "", model: "codex" });
          localStorage.setItem("alter.settings", JSON.stringify(stored));
        }
        window.__HARNESS_CHATS__.push({ ...window.__HARNESS_CHATS__[1], id: "chat-codex", title: "Codex notes", connectionId: "conn-codex", model: "codex", folder: "/Users/example/projects/demo", messages: [] });
        window.__HARNESS_CHATS__[0].messages = [
          { role: "user", content: "Check the redirect" },
          { role: "assistant", content: "It is broken." },
          { role: "user", content: "Fix it\\nand add a test" },
          { role: "assistant", content: "Done." },
          { role: "user", content: "Internal note", hidden: true },
          { role: "user", content: "/daily-notes today" },
          { role: "assistant", content: "Written." },
        ];
        const CHATS =`).replace("log.push(cmd);", `
          log.push(cmd);
          if (cmd === "mention_files" && window.slowFiles) {
            const count = window.fileSearches;
            count.all++;
            count.most = Math.max(count.most, ++count.now);
            await new Promise(resolve => setTimeout(resolve, window.slowFiles));
            count.now--;
          }
          if (cmd === "peers_list") return [{ pid: 12, name: "Review the login flow", cwd: "/Users/example/projects/demo", status: "idle", routeId: "r1", sessionId: "s-1" }];
          if (cmd === "import_session") {
            if (window.sessionGone) throw "This conversation is no longer on this computer.";
            return [{ role: "user", content: "Check the login flow", createdAt: 1 }, { role: "assistant", content: "Two steps are missing.", createdAt: 2 }];
          }
          if (cmd === "plugin:dialog|open") return "/Users/example/Old site";
          if (cmd === "delete_attachments") (window.deleted ??= []).push(...args.ids);
          if (cmd === "save_attached_file") {
            (window.copied ??= []).push(args);
            if (args.name === "full.zip" && args.offset) throw "No space left on device";
          }
          if (cmd === "codex_chat") codexPrompts.push(args.prompt);
          if (cmd === "stream_chat") requests.push(JSON.parse(args.body).messages.at(-1).content);
        `);
      await route.fulfill({ response, body });
    });
    await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
    const button = name => page.getByRole("button", { name, exact: true });
    const sidebar = page.getByLabel("Chat sidebar");
    const box = page.getByLabel("Message Alter", { exact: true });
    const open = title => sidebar.getByText(title, { exact: true }).click();
    const idle = () => button("Send message").waitFor();
    const lastRequest = () => page.evaluate(() => window.requests.at(-1));
    const shot = async name => {
      if (!shots) return;
      for (const colorScheme of ["dark", "light"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${shots}/${name}-${colorScheme}.png` });
      }
      await page.emulateMedia({ colorScheme: "dark" });
    };

    await open("Fix the login redirect");
    const press = async (key, value) => {
      await box.press(key);
      assert.equal(await box.inputValue(), value);
    };
    await box.click();
    await press("ArrowDown", "");
    await press("ArrowUp", "/daily-notes today");
    assert.equal(await page.getByRole("option").count(), 0);
    await press("ArrowUp", "Fix it\nand add a test");
    await press("ArrowUp", "Check the redirect");
    await press("ArrowUp", "Check the redirect");
    await box.pressSequentially("s now");
    assert.equal(await box.inputValue(), "Check the redirects now");
    await press("ArrowUp", "Check the redirects now");
    await box.fill("");
    await press("ArrowUp", "/daily-notes today");
    await press("ArrowUp", "Fix it\nand add a test");
    await press("ArrowDown", "/daily-notes today");
    await press("ArrowDown", "");
    await press("ArrowUp", "/daily-notes today");
    await press("ArrowUp", "Fix it\nand add a test");
    await box.press("Enter");
    await idle();
    assert.equal(await lastRequest(), "Fix it\nand add a test");
    await page.keyboard.press("Meta+n");
    await box.click();
    await press("ArrowUp", "");

    await open("Fix the login redirect");
    const option = name => page.getByRole("option", { name, exact: true });
    await box.fill("mail me@example.com ");
    assert.equal(await page.getByRole("listbox").count(), 0);
    await box.fill("");
    await box.pressSequentially("Look at @re");
    await option("redirect.ts src/lib").waitFor();
    await option("README.md").waitFor();
    await option("Weekly report draft").waitFor();
    await shot("mentions");
    await box.press("ArrowDown");
    await box.press("ArrowDown");
    await box.press("Tab");
    assert.equal(await box.inputValue(), "Look at src/lib/redirect.ts ");
    await box.pressSequentially("and @notes");
    await box.press("Enter");
    assert.equal(await box.inputValue(), 'Look at src/lib/redirect.ts and "docs/My notes.md" ');
    await box.pressSequentially("(@demo");
    await option("Demo ~/projects/demo").click();
    await box.pressSequentially("then @weekly");
    await option("Weekly report draft").click();
    await button("Remove Weekly report draft").waitFor();
    await box.pressSequentially("@nobody");
    assert.equal(await page.getByRole("listbox").count(), 0);
    await shot("mention-chat");
    await box.press("Enter");
    await idle();
    const mentioned = await lastRequest();
    assert.ok(mentioned.startsWith('Look at src/lib/redirect.ts and "docs/My notes.md" (/Users/example/projects/demo then "Weekly report draft" @nobody'));
    assert.match(mentioned, /Attached file: Weekly report draft \(Text of this chat\) ---\nUser: Draft this week's report\./);
    await page.evaluate(() => { window.slowFiles = 400; window.fileSearches = { now: 0, most: 0, all: 0 }; });
    await box.pressSequentially("@redirect.t");
    await option("redirect.ts src/lib").waitFor();
    assert.deepEqual(await page.evaluate(() => [window.fileSearches.most, window.fileSearches.all < 5]), [1, true]);
    await box.fill("");
    await box.pressSequentially("@redirect.t");
    await box.press("Enter");
    await page.waitForFunction(() => document.querySelector("textarea").value === "src/lib/redirect.ts ");
    await page.evaluate(() => { window.slowFiles = 0; });
    await box.fill("");
    await box.pressSequentially("Compare with @re");
    await option("redirect.ts src/lib").waitFor();
    const session = page.getByRole("option", { name: /^Review the login flow/ });
    const selected = () => page.locator("[role=option][aria-selected=true]").textContent();
    const file = await option("redirect.ts src/lib").boundingBox();
    await box.fill("");
    await page.mouse.move(file.x + 40, file.y + 10);
    await page.waitForTimeout(100);
    await box.pressSequentially("Compare with @re");
    await option("redirect.ts src/lib").waitFor();
    await page.waitForTimeout(100);
    assert.match(await selected(), /^Review the login flow/);
    await page.mouse.move(file.x + 60, file.y + 12);
    assert.match(await selected(), /^redirect\.ts/);
    await page.mouse.move(5, 5);
    assert.match(await page.getByRole("option").first().textContent(), /^Review the login flow/);
    await shot("mention-session");
    await session.click();
    assert.equal(await box.inputValue(), 'Compare with "Review the login flow" ');
    await button("Remove Review the login flow").waitFor();
    await box.press("Enter");
    await idle();
    assert.match(await lastRequest(), /Attached file: Review the login flow [^]*User: Check the login flow[^]*Two steps are missing\./);
    await page.evaluate(() => { window.sessionGone = true; });
    await box.pressSequentially("And @login");
    await session.click();
    await page.getByText("That session has no saved text to share yet.").waitFor();
    assert.equal(await button("Remove Review the login flow").count(), 0);
    await box.fill("@Review the");
    await session.waitFor();
    await box.fill("@zzz");
    await page.getByText("Nothing matches that name.").waitFor();
    await box.press("Escape");
    assert.equal(await page.getByRole("listbox").count(), 0);
    await box.fill("");

    await open("Codex notes");
    await box.fill("");
    await box.pressSequentially("today /");
    await option("/review-notes Review the notes").waitFor();
    assert.equal(await option("/team-only Project skill").count(), 0);
    await box.pressSequentially("rev");
    await box.press("Enter");
    assert.equal(await box.inputValue(), "/review-notes today ");
    await box.press("Enter");
    await page.waitForFunction(() => window.codexPrompts.length === 1);
    const codexPrompt = await page.evaluate(() => window.codexPrompts[0]);
    assert.match(codexPrompt, /First read all of \/Users\/example\/\.claude\/skills\/review-notes\/SKILL\.md/);
    assert.match(codexPrompt, /Request: today$/);
    assert.match(await page.locator('[data-chat-message="user"]').last().innerText(), /^You\n\/review-notes today\n/);
    await idle();

    await open("Fix the login redirect");
    const log = Array.from({ length: 2000 }, (_, i) => `line ${i + 1} of the build log`).join("\n");
    const paste = text => box.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      return el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
    assert.equal(await paste("short text"), true);
    assert.equal(await paste("a".repeat(200001)), true);
    await box.fill("Why does this fail?");
    assert.equal(await paste(log), false);
    assert.equal(await paste(log.replaceAll("build", "test")), false);
    await button("Remove pasted-text-2.txt").waitFor();
    assert.equal(await page.getByRole("status").filter({ hasText: "2,000 lines" }).count(), 2);
    assert.equal(await box.inputValue(), "Why does this fail?");
    await shot("large-paste");
    await page.waitForTimeout(600);
    await page.reload();
    await open("Fix the login redirect");
    await button("Remove pasted-text-2.txt").click();
    await box.press("Enter");
    await idle();
    assert.equal(await lastRequest(), `Why does this fail?\n\n--- Attached file: pasted-text.txt (2,000 lines) ---\n${log}`);
    await box.fill("See");
    await paste(log);
    await button("Put in message").click();
    assert.equal(await box.inputValue(), "See\n" + log);
    assert.equal(await button("Put in message").count(), 0);
    await box.fill("");
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => localStorage.getItem("alter.draftFiles")), null);

    await box.fill("Many pastes");
    for (let i = 0; i < 30; i++) await paste("\u0915".repeat(190000));
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.drafts"))["chat-1"]), "Many pastes");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.draftFiles"))["chat-1"].filter(a => !a.lost).length), 10);
    await page.reload();
    await open("Fix the login redirect");
    assert.equal(await box.inputValue(), "Many pastes");
    await page.getByText("pasted-text-11.txt, pasted-text-12.txt, pasted-text-13.txt and 17 more could not be kept with your draft. Attach them again before sending.").waitFor();
    while (await button("Put in message").count()) await page.getByRole("button", { name: /^Remove pasted-text/ }).first().click();
    await box.fill("");
    await page.waitForTimeout(600);

    await page.keyboard.press("Meta+n");
    const before = await page.evaluate(() => window.requests.length);
    for (const task of ["First background task", "Second background task"]) {
      await box.fill(task);
      await box.press("Meta+Enter");
      await sidebar.getByText(task, { exact: true }).waitFor();
      assert.equal(await box.inputValue(), "");
      assert.equal(await page.locator("[data-chat-message]").count(), 0);
    }
    await page.getByText("Started “Second background task” in the background.").waitFor();
    await shot("send-and-next");
    await page.waitForFunction(count => window.requests.length === count, before + 2);
    await box.fill("Stay in this one");
    await box.press("Enter");
    await page.locator('[data-chat-message="user"]').getByText("Stay in this one", { exact: true }).waitFor();
    await idle();
    await box.fill("Follow up here");
    await box.press("Meta+Enter");
    await page.locator('[data-chat-message="user"]').getByText("Follow up here", { exact: true }).waitFor();
    await idle();

    const attach = (...files) => page.locator("input[type=file]").first().setInputFiles(files.map(([name, mimeType, buffer]) => ({ name, mimeType, buffer })));
    const zip = Buffer.alloc(3 * 1024 * 1024 + 5, 7);
    zip.write("PK\0\0");
    const bmp = Buffer.from("Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AA==", "base64");
    await attach(["site backup.zip", "application/zip", zip], ["dot.bmp", "image/bmp", bmp], ["odd.heic", "image/heic", Buffer.from("not a photo")]);
    await button("Remove site backup.zip").waitFor();
    await button("Remove dot.jpg").waitFor();
    await button("Remove odd.heic").waitFor();
    const copied = await page.evaluate(() => window.copied.filter(c => c.name === "site backup.zip"));
    assert.deepEqual(copied.map(c => [c.offset, c.last]), [[0, false], [3 * 1024 * 1024, true]]);
    assert.ok(Buffer.concat(copied.map(c => Buffer.from(c.data, "base64"))).equals(zip));
    await button("Remove odd.heic").click();
    await button("Remove dot.jpg").click();
    await button("Attach or schedule").click();
    await shot("attach-menu");
    await button("Attach a folder").click();
    await button("Remove Old site").waitFor();
    await box.fill("Compare these");
    await shot("attached-files");
    await page.reload();
    await open("Fix the login redirect");
    await attach(["plan.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from("PK\0\0data")]);
    await button("Remove plan.xlsx").waitFor();
    await box.fill("Compare these");
    await page.waitForTimeout(600);
    await page.reload();
    await open("Fix the login redirect");
    await button("Remove plan.xlsx").waitFor();
    await button("Attach or schedule").click();
    await button("Attach a folder").click();
    await button("Remove Old site").waitFor();
    const mode = async name => {
      await page.getByRole("combobox", { name: "How Alter uses tools / permissions" }).click();
      await page.getByRole("option", { name }).click();
    };
    await mode(/^Chat only/);
    await box.press("Enter");
    await page.getByText("Chat only cannot open an attached file or folder.").waitFor();
    await shot("attached-chat-only");
    assert.equal(await box.inputValue(), "Compare these");
    await mode(/^Auto/);
    await box.press("Enter");
    await idle();
    const sentFiles = await lastRequest();
    assert.match(sentFiles, /^Compare these\n\n--- Attached file: plan\.xlsx \(1 KB\) ---\nPath: \/Users\/example\/attached-files\/[\w-]+\/plan\.xlsx\n/);
    assert.ok(sentFiles.endsWith("--- Attached folder: Old site ---\nPath: /Users/example/Old site"));
    await attach(["full.zip", "application/zip", zip]);
    await page.getByText("Could not copy full.zip. No space left on device").waitFor();
    assert.equal(await page.evaluate(() => window.deleted.length), 1);
    assert.equal(await button("Remove full.zip").count(), 0);

    assert.deepEqual(errors, []);
    console.log("Passed recalling prompts, mentions, Codex skills, long pastes, background starts and attached files.");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
