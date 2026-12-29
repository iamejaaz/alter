const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

const message = (role, content) => ({ role, content, createdAt: Date.now() - 60000 });
const chat = (id, title, messages, more = {}) => ({ id, title, messages, createdAt: Date.now(), ...more });

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 54014, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const theme = process.env.ALTER_SHOT_THEME || "dark";
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: theme });
    const disk = { order: [], files: {}, tails: {}, saves: [], index: 0 };
    let gate = Promise.resolve();
    let reject = false;
    const put = chats => Object.assign(disk, {
      order: chats.map(c => c.id), files: Object.fromEntries(chats.map(c => [c.id, JSON.stringify(c)])), tails: {}, saves: [], index: 0,
    });
    const read = id => {
      const data = disk.files[id];
      const value = JSON.parse(data);
      if (value.id !== id || !Array.isArray(value.messages)) throw new Error(`Invalid chat data in ${id}.json`);
      return `[${data.length},${data},${disk.tails[id] ?? "null"}]`;
    };
    await context.exposeFunction("disk", async (cmd, args) => {
      if (cmd === "chat_index") {
        disk.index++;
        const shown = id => { try { return !JSON.parse(disk.files[id]).archived; } catch { return false; } };
        const first = disk.order.find(id => id === args.open && shown(id)) ?? disk.order.find(shown);
        return `{"order":${JSON.stringify(disk.order)},"first":${first ? read(first) : "null"}}`;
      }
      if (cmd === "load_chats") {
        await gate;
        if (reject) throw new Error("Cannot read the chat folder");
        const chats = [], failed = [];
        for (const id of args.ids.slice(0, 2)) try { chats.push(read(id)); } catch (e) { failed.push([id, String(e.message)]); }
        return `{"read":${chats.length + failed.length},"chats":[${chats}],"failed":${JSON.stringify(failed)}}`;
      }
      disk.saves.push(args);
      for (const [id, text] of args.changed) { disk.files[id] = text; delete disk.tails[id]; }
      for (const [id, text] of args.tails) disk.tails[id] = text;
      for (const id of args.removed) { delete disk.files[id]; delete disk.tails[id]; }
      disk.order = args.order;
      return "null";
    });
    const errors = [];
    const open = async () => {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace("const CHATS =", `
          const settings = JSON.parse(localStorage.getItem("alter.settings"));
          const claude = settings.connections.find(c => c.baseUrl.startsWith("claude-code"));
          localStorage.setItem("alter.settings", JSON.stringify({ ...settings, activeConnectionId: claude.id, defaultConnectionId: claude.id, baseUrl: claude.baseUrl, model: claude.model }));
          if (localStorage.getItem("test.scheduled")) localStorage.setItem("alter.scheduled", localStorage.getItem("test.scheduled"));
          localStorage.removeItem("test.scheduled");
          window.turnEnd = new Promise(done => window.finishTurn = done);
          const CHATS =`).replace("log.push(cmd);", `
            log.push(cmd);
            if (["chat_index", "load_chats", "save_conversations"].includes(cmd)) return JSON.parse(await window.disk(cmd, args ?? {}));
            if (cmd === "claude_code") {
              const send = callbacks.get(args.onChunk.id);
              let index = 0;
              const event = e => send({ index: index++, message: typeof e === "string" ? e : JSON.stringify(e) });
              event({ type: "system", subtype: "init", session_id: "session-1" });
              for (let i = 0; i < 12; i++) {
                await new Promise(r => setTimeout(r, 150));
                const part = e => event({ type: "stream_event", event: e });
                part({ type: "content_block_delta", delta: { type: "text_delta", text: "Step note " + i + "." } });
                part({ type: "content_block_start", content_block: { type: "tool_use", id: "t" + i, name: "Bash" } });
                part({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: "echo step-" + i }) } });
                part({ type: "content_block_stop" });
                event({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" + i, content: "step-" + i }] } });
              }
              await window.turnEnd;
              event({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "All steps are finished." } } });
              event({ type: "result", subtype: "success", result: "All steps are finished.", session_id: "session-1" });
              event("alter_stream_end");
              return true;
            }
          `);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0]);
      return page;
    };
    const shot = async (page, name) => process.env.ALTER_SHOTS && page.screenshot({ path: `${process.env.ALTER_SHOTS}/${name}-${theme}.png` });
    const box = page => page.getByLabel("Message Alter", { exact: true });
    const row = (page, title) => page.getByRole("complementary", { name: "Chat sidebar" }).getByRole("button", { name: title, exact: true });

    const history = Array.from({ length: 400 }, (_, i) => message(i % 2 ? "assistant" : "user", `Line ${i} ` + "keeps the mapped rate ".repeat(20)));
    const base = [
      chat("old", "Archived plan", [message("user", "old")], { archived: true }),
      chat("last", "Order rates", [...history, message("user", "Does the total stay correct?"), message("assistant", "Yes, the **mapped rate** is kept.\n\n```js\nconst rate = 1;\n```")]),
      chat("two", "Weekly summary", [message("user", "hello"), message("assistant", "Hi")]),
      chat("three", "Export button", [message("user", "hello"), message("assistant", "Hi")]),
    ];

    put(base);
    let release;
    gate = new Promise(done => release = done);
    let page = await open();
    await page.getByText("Yes, the mapped rate is kept.").waitFor();
    assert.equal(await row(page, "Weekly summary").count(), 0);
    await box(page).pressSequentially("Typed early");
    await box(page).press("Enter");
    await page.getByText("Your chats are still loading. Your text is kept, so send it in a moment.").waitFor();
    await shot(page, "loading");
    assert.equal(await box(page).inputValue(), "Typed early");
    assert.equal(disk.saves.length, 0);
    release();
    await row(page, "Weekly summary").waitFor();
    await page.getByText("Yes, the mapped rate is kept.").waitFor();
    await shot(page, "loaded");
    assert.equal(await box(page).inputValue(), "Typed early");
    await page.keyboard.type(" and late");
    assert.equal(await box(page).inputValue(), "Typed early and late");
    await page.waitForTimeout(1200);
    assert.deepEqual(disk.saves, []);
    assert.deepEqual(JSON.parse(disk.files.last), base[1]);
    await box(page).fill("");
    await page.close();

    put(base);
    disk.files.two = "{";
    const page0 = await open();
    await row(page0, "Export button").waitFor();
    await page0.evaluate(() => localStorage.setItem("test.scheduled", JSON.stringify([
      { id: "retry", convId: "two", text: "Go on", at: Date.now() + 3600000, resume: { connection: "conn-cc", model: "claude-code", userAt: 1, mode: "auto" } },
    ])));
    await page0.close();
    page = await open();
    await page.getByText("1 chat could not be opened.").waitFor();
    await shot(page, "one-unread");
    await row(page, "Export button").waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await row(page, "Export button").click();
    await box(page).fill("Run the steps");
    await box(page).press("Enter");
    await page.getByText("Step note 11.").waitFor();
    await page.evaluate(() => window.finishTurn());
    await page.getByText("All steps are finished.").waitFor();
    await page.waitForTimeout(1200);
    assert.deepEqual(disk.order, ["old", "last", "two", "three"]);
    assert.equal(disk.files.two, "{");
    await page.waitForTimeout(6000);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("alter.scheduled")).some(x => x.id === "retry")), true);
    await page.close();

    put(base);
    reject = true;
    page = await open();
    await page.getByText("Alter couldn’t open your chats").waitFor();
    assert.equal(disk.saves.length, 0);
    reject = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await row(page, "Weekly summary").waitFor();
    assert.equal(await row(page, "Export button").getAttribute("aria-current"), "page");
    await row(page, "Order rates").click();

    const full = () => disk.saves.flatMap(s => s.changed).filter(([id]) => id === "last");
    await box(page).fill("Run the steps");
    await box(page).press("Enter");
    await page.getByText("Step note 11.").waitFor();
    await page.waitForTimeout(1200);
    assert.equal(full().length, 1);
    const tails = disk.saves.flatMap(s => s.tails);
    assert.ok(tails.length > 0 && tails.length < 12, `${tails.length} partial saves`);
    assert.ok(tails.every(([, text]) => text.length < full()[0][1].length / 10));
    await page.close({ runBeforeUnload: false });

    page = await open();
    await row(page, "Weekly summary").waitFor();
    await page.getByText("Step note 11.").waitFor();
    await page.getByText(/previous run ended|Work was interrupted/).waitFor();
    await page.waitForTimeout(1200);
    assert.equal(disk.tails.last, undefined);
    const saved = JSON.parse(disk.files.last);
    assert.equal(saved.messages.length > 402, true);
    assert.deepEqual(saved.messages.slice(0, 402), base[1].messages);
    assert.match(JSON.stringify(saved.messages.slice(402)), /Run the steps.*echo step-11/);
    await page.close();
    assert.deepEqual(errors, []);
    console.log("Start and saving checks passed");
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
