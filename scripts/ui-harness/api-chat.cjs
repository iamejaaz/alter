const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");

const folder = "/Users/example/projects/demo";
const nightly = mode => `localStorage.setItem("alter.routines", '[{"id":"r1","name":"Nightly","prompt":"Nightly push","everyMinutes":60,"connectionId":"conn-api","enabled":true,"mode":"${mode}"}]')`;

const scenarios = {
  mode: {
    model: n => n < 6 ? { tools: [["run_command", { command: "step " + n }]] } : { text: "Finished." },
    async test({ send, until, page, box, evaluate }) {
      await send("Run the steps");
      await until(() => calls.length === 2);
      await box.fill("/ask");
      await box.press("Enter");
      await page.getByRole("button", { name: /Allow once/ }).waitFor();
      const count = await evaluate(() => calls.length);
      await page.waitForTimeout(700);
      assert.equal(await evaluate(() => calls.length), count);
    },
  },
  "mode-elsewhere": {
    model: n => n < 6 ? { tools: [["run_command", { command: "step " + n }]] } : { text: "Finished." },
    async test({ send, until, page, box, evaluate }) {
      await evaluate(() => { window.delay = 500; });
      await send("Run the steps");
      await until(() => calls.length === 2);
      await page.keyboard.press("Meta+n");
      await box.fill("/chat");
      await box.press("Enter");
      await until(() => calls.length === 6);
      await page.getByText("Fix the login redirect", { exact: true }).first().click();
      await page.getByText("Finished.", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: /Allow once/ }).count(), 0);
      assert.ok(await evaluate(() => !JSON.stringify(bodies).includes("disabled in")));
    },
  },
  "routine-auto": {
    boot: nightly("auto"),
    model: (n, m) => m.at(-1).role === "user" ? { tools: [["run_command", { command: "git push origin nightly" }], ["ask_user", { question: "Which branch?", options: ["a", "b"] }]] } : { text: "Report." },
    async test({ until, evaluate, page }) {
      for (const runs of [1, 2]) {
        await evaluate(() => due.push("r1"));
        await until(n => bodies.length === n * 2, runs);
        await page.waitForTimeout(500);
      }
      const results = await evaluate(() => bodies[1].messages.slice(-2).map(m => m.content));
      assert.match(results[0], /No one is here to approve/);
      assert.match(results[1], /No one is here to answer/);
      assert.equal(await evaluate(() => calls.length), 0);
    },
  },
  "routine-ask": {
    boot: nightly("ask"),
    model: (n, m) => m.at(-1).role === "user" ? { tools: [["run_command", { command: "git status" }]] } : { text: "Report." },
    async test({ until, evaluate, page }) {
      await evaluate(() => due.push("r1"));
      await until(() => bodies.length === 1);
      await page.waitForTimeout(1000);
      assert.deepEqual(await evaluate(() => [bodies.length, calls.length]), [1, 0]);
    },
  },
  handoff: {
    model: (n, m) => m.at(-1).role === "user" ? { tools: [["run_command", { command: "git push origin main" }]] } : { text: "Pushed." },
    async test({ send, until, page, evaluate }) {
      await send("/handoff Push the branch");
      await until(() => bodies.length === 1);
      await page.getByText("↳ Push the branch").first().click();
      await page.getByRole("button", { name: /Allow once/ }).waitFor();
      assert.equal(await evaluate(() => calls.length), 0);
    },
  },
  reads: {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "ask"; localStorage.setItem("alter.settings", JSON.stringify(s));
      window.__HARNESS_CHATS__[0].messages[0].attachments = [{ id: "i1", kind: "image", name: "mockup.png" }];`,
    model: n => n ? { text: "Done." } : { tools: [["read_file", { path: "src/app.py" }], ["list_tree", { path: "." }], ["read_file", { path: "~/notes.md" }]] },
    async test({ send, until, page, evaluate }) {
      await send("Read them");
      await page.getByRole("button", { name: /Allow once/ }).waitFor();
      assert.deepEqual(await evaluate(() => calls.map(c => c[1].path)), [folder + "/src/app.py", folder]);
      await page.getByRole("button", { name: /Allow once/ }).click();
      await until(() => bodies.length === 2);
      assert.equal(await evaluate(() => calls[2][1].path), "/Users/example/notes.md");
      const { messages, stream_options } = await evaluate(() => bodies[0]);
      assert.deepEqual(stream_options, { include_usage: true });
      assert.match(messages[0].content, /RULES of \/Users\/example\/projects\/demo/);
      assert.ok(messages[0].content.includes("Today is " + new Date().toDateString()));
      assert.match(messages[1].content, /Image mockup\.png was attached here/);
    },
  },
  link: {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "ask"; localStorage.setItem("alter.settings", JSON.stringify(s));`,
    model: n => n ? { text: "Done." } : { tools: [["read_file", { path: "linked.txt" }]] },
    async test({ send, page, evaluate }) {
      await send("Read it");
      await page.getByRole("button", { name: /Allow once/ }).waitFor();
      assert.equal(await evaluate(() => calls.length), 0);
    },
  },
  escape: {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "ask"; localStorage.setItem("alter.settings", JSON.stringify(s));`,
    model: n => n ? { text: "Done." } : { tools: [["read_file", { path: "../other/file.txt" }], ...["../other/file.txt", "linked.txt", "file.txt"].flatMap(path => [["edit_file", { path, old_string: "a", new_string: "b" }], ["write_file", { path, content: "c" }]])] },
    async test({ send, page, until, evaluate }) {
      await send("Change it");
      for (const count of [0, 0, 0, 0, 0, 1, 2]) {
        await page.getByRole("button", { name: /Allow once/ }).waitFor();
        assert.equal(await evaluate(() => calls.length), count);
        await page.getByRole("button", { name: "Deny" }).click();
        await page.waitForTimeout(150);
      }
      await until(() => bodies.length === 2);
      assert.deepEqual(await evaluate(() => calls.map(c => c[0])), ["edit_file", "read_file"]);
    },
  },
  plan: {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "plan"; localStorage.setItem("alter.settings", JSON.stringify(s));`,
    model: n => n ? { text: "1. Edit src/app.py.\n\nI will update the login page." } : { tools: [["read_file", { path: "src/app.py" }], ["write_file", { path: "src/app.py", content: "x" }], ["run_command", { command: "ls" }]] },
    async test({ send, until, page, evaluate }) {
      await send("Plan a login page");
      await until(() => bodies.length === 2);
      await page.waitForTimeout(700);
      const [first, second] = await evaluate(() => bodies);
      assert.equal(await evaluate(() => bodies.length), 2);
      assert.deepEqual(await evaluate(() => calls.map(c => c[0])), ["read_file"]);
      assert.deepEqual(first.tools.map(t => t.function.name).sort(), ["ask_user", "fetch_url", "list_dir", "list_tree", "read_file", "search_chat", "search_files", "web_search", "which_command"]);
      assert.doesNotMatch(first.messages[0].content, /USE THE TOOLS IMMEDIATELY/);
      assert.match(second.messages.at(-2).content, /disabled in Plan mode/);
      assert.match(second.messages.at(-1).content, /disabled in Plan mode/);
    },
  },
  "plan-without-tools": {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "plan"; localStorage.setItem("alter.settings", JSON.stringify(s));`,
    model: (n, m, body) => body.tools ? { error: 'HTTP 400 — {"error":{"message":"example/model does not support tools"}}' } : { text: "1. Add the page." },
    async test({ send, until, page, evaluate }) {
      await send("Plan a login page");
      await page.getByText("Add the page.").first().waitFor();
      assert.deepEqual(await evaluate(() => bodies.map(b => [!!b.tools, !!b.stream_options])), [[true, true], [false, true]]);
    },
  },
  chat: {
    boot: `const s = JSON.parse(localStorage.getItem("alter.settings")); s.mode = "chat"; localStorage.setItem("alter.settings", JSON.stringify(s));`,
    model: () => ({ text: "Hello." }),
    async test({ send, until, evaluate }) {
      await send("Hello");
      await until(() => bodies.length === 1);
      const body = await evaluate(() => bodies[0]);
      assert.equal(body.tools, undefined);
      assert.match(body.messages[0].content, /You have no tools/);
      assert.doesNotMatch(body.messages[0].content, /list_tree|USE THE TOOLS/);
    },
  },
  web: {
    model: n => n ? { text: "Done." } : { tools: Array.from({ length: 6 }, (_, i) => ["fetch_url", { url: "https://example.com/" + i }]) },
    async test({ send, until, evaluate }) {
      await evaluate(() => { window.delay = 400; });
      await send("Read six pages");
      await until(() => bodies.length === 2);
      const { results, most, took } = await evaluate(() => ({ results: bodies[1].messages.slice(-6).map(m => m.content), most, took: calls.at(-1)[2] - calls[0][2] }));
      assert.deepEqual(results, Array.from({ length: 6 }, (_, i) => "page https://example.com/" + i));
      assert.equal(most, 4);
      assert.ok(took < 1500, "last page started after " + took + " ms");
    },
  },
  stop: {
    model: () => ({ tools: [["fetch_url", { url: "https://example.com/slow" }]] }),
    async test({ send, until, page, evaluate }) {
      await evaluate(() => { window.delay = 8000; });
      await send("Read a slow page");
      await until(() => calls.length === 1);
      const at = Date.now();
      await page.getByRole("button", { name: /^Stop/ }).first().click();
      await page.getByRole("button", { name: /^Stop/ }).first().waitFor({ state: "detached" });
      assert.ok(Date.now() - at < 2000);
      await page.waitForTimeout(500);
      assert.equal(await evaluate(() => bodies.length), 1);
    },
  },
  "send-or-queue": {
    model: n => n ? { text: n === 1 ? "First done." : "Second done." } : { tools: [["fetch_url", { url: "https://example.com/a" }]] },
    async test({ send, until, page, box, evaluate }) {
      await evaluate(() => { window.delay = 2500; });
      await send("Read a page");
      await until(() => calls.length === 1);
      await box.fill("After the task");
      await box.press("ControlOrMeta+Enter");
      await page.getByText("Queued until this turn finishes").waitFor();
      await send("Also look here");
      await page.getByText("Will be read after the current step").waitFor();
      await until(() => bodies.length === 3);
      const asked = await evaluate(() => bodies.map(b => b.messages.filter(m => m.role === "user").map(m => m.content)));
      assert.ok(asked[1].includes("Also look here") && !asked[1].includes("After the task"), JSON.stringify(asked));
      assert.equal(asked[2].at(-1), "After the task");
    },
  },
  usage: {
    model: (n, m, body) => body.stream_options ? { error: 'HTTP 400 — {"error":{"message":"Extra inputs are not permitted"}}' } : n === 1 ? { tools: [["list_dir", { path: "." }]] } : { text: "Done." },
    async test({ send, until, evaluate }) {
      await send("Go");
      await until(() => bodies.length === 3);
      assert.deepEqual(await evaluate(() => bodies.map(b => !!b.stream_options)), [true, false, false]);
    },
  },
  restart: {
    model: (n, m) => JSON.stringify(m).includes("app was quit") ? { text: "Continued." } : { tools: [["run_command", { command: "npm test" }]] },
    async test({ send, until, page, evaluate, open }) {
      await evaluate(() => { window.delay = 60000; });
      await send("Run the tests");
      await until(() => calls.length === 1);
      await page.waitForTimeout(1200);
      await open();
      await page.getByText("Continued.", { exact: true }).waitFor();
      const messages = await evaluate(() => bodies[0].messages);
      assert.match(messages.at(-2).content, /Check before running it again/);
      assert.match(messages.at(-1).content, /app was quit/);
      assert.equal(await evaluate(() => bodies.length), 1);
      await page.waitForTimeout(1200);
      await open();
      await page.waitForTimeout(1500);
      assert.equal(await evaluate(() => bodies.length), 0);
    },
  },
  "restart-accept-edits": {
    model: n => n ? { text: "Continued." } : { tools: [["run_command", { command: "npm test" }]] },
    async test({ send, until, page, evaluate, open }) {
      await evaluate(() => { window.delay = 60000; });
      await send("Build it");
      await until(() => calls.length === 1);
      await send("/edits");
      await page.waitForTimeout(1200);
      await open();
      await page.getByRole("button", { name: /Allow once/ }).click();
      await page.getByText("Continued.", { exact: true }).waitFor();
      assert.equal(await evaluate(() => calls.length), 1);
    },
  },
  "restart-after-stop": {
    model: () => ({ tools: [["run_command", { command: "npm test" }]] }),
    async test({ send, until, page, evaluate, open }) {
      await evaluate(() => { window.delay = 3000; });
      await send("Run the tests");
      await until(() => calls.length === 1);
      await page.getByRole("button", { name: /^Stop/ }).first().click();
      await page.getByRole("button", { name: /^Stop/ }).first().waitFor({ state: "detached" });
      await page.waitForTimeout(1200);
      await open();
      await page.waitForTimeout(1500);
      assert.equal(await evaluate(() => bodies.length), 0);
    },
  },
  "restart-approval": {
    model: () => ({ tools: [["run_command", { command: "git push origin main" }]] }),
    async test({ send, page, evaluate, open }) {
      await send("Push it");
      await page.getByRole("button", { name: /Allow once/ }).waitFor();
      await page.waitForTimeout(1200);
      await open();
      await page.getByText(/previous run ended/).waitFor();
      await page.waitForTimeout(1000);
      assert.deepEqual(await evaluate(() => [bodies.length, calls.length]), [0, 0]);
    },
  },
};

const page = (boot, model) => `
  window.bodies = []; window.calls = []; window.due = []; window.most = 0;
  let open = 0;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const every = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...rest) => every(fn, ms === 5000 ? 200 : ms, ...rest);
  if (!localStorage.getItem("h.saved")) { ${boot ?? ""} }
  const model = ${model};
  const native = name => async a => {
    calls.push([name, a, Date.now()]);
    most = Math.max(most, ++open);
    for (let ms = window.delay ?? 50; ms > 0 && !cancelled.has(a.commandId); ms -= 50) await wait(50);
    open--;
    return name === "fetch_url" ? "page " + a.url : "exit code 0";
  };
  const CHATS =`;

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 52993, host: "127.0.0.1", hmr: false }, logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch();
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (process.argv[2] && process.argv[2] !== name) continue;
      const context = await browser.newContext({ viewport: { width: 1200, height: 850 } });
      const tab = await context.newPage();
      tab.setDefaultTimeout(15000);
      const errors = [];
      tab.on("pageerror", e => errors.push(e.message));
      await tab.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text())
          .replace("const CHATS =", () => page(scenario.boot, scenario.model))
          .replace("load_conversations: () => CHATS,", () => `load_conversations: () => localStorage.getItem("h.saved") || CHATS,
            project_rules: a => "RULES of " + a.cwd, reads_inside: a => !a.path.endsWith("linked.txt"), fetch_url: native("fetch_url"), edit_file: native("edit_file"),
            take_due_routines: () => JSON.stringify(due.splice(0)),`)
          .replace("save_conversations: () => null,", () => `save_conversations: a => {
            const saved = new Map(JSON.parse(localStorage.getItem("h.saved") || CHATS).map(c => [c.id, c]));
            for (const [id, data] of a.changed) saved.set(id, JSON.parse(data));
            localStorage.setItem("h.saved", JSON.stringify(a.order.map(id => saved.get(id)).filter(Boolean)));
            return null;
          },`)
          .replace('take_due_routines: () => "[]",', "")
          .replace(/^    (run_command|read_file|list_tree|list_dir|write_file): .*$/gm, (_, cmd) => `    ${cmd}: native("${cmd}"),`)
          .replace('stream_chat: (a) => replay("stream_chat", a) ?? fakeModel(a),', () => `stream_chat: async a => {
            const body = JSON.parse(a.body);
            const n = bodies.push(body) - 1;
            cancelled.delete(a.id);
            await wait(30);
            const reply = model(n, body.messages, body);
            if (reply.error) throw reply.error;
            let index = 0;
            const send = message => callbacks.get(a.onChunk.id)({ message, index: index++ });
            send(chunk(reply.text ? { content: reply.text } : { tool_calls: reply.tools.map(([name, args], i) => ({ index: i, id: "c" + n + "_" + i, type: "function", function: { name, arguments: JSON.stringify(args) } })) }));
            send(chunk({}, reply.text ? "stop" : "tool_calls"));
            send("data: [DONE]");
            return null;
          },`)
          .replace('if (cmd.startsWith("plugin:")) return null;', 'if (cmd === "plugin:path|resolve_directory") return "/Users/example";\n      if (cmd.startsWith("plugin:")) return null;');
        await route.fulfill({ response, body });
      });
      const open = async () => {
        await tab.goto(server.resolvedUrls.local[0], { timeout: 60000 });
        await tab.getByText("Fix the login redirect", { exact: true }).first().click();
      };
      const box = tab.getByLabel("Message Alter", { exact: true });
      await open();
      await scenario.test({
        page: tab, box, open,
        evaluate: (fn, arg) => tab.evaluate(fn, arg),
        until: (fn, arg) => tab.waitForFunction(fn, arg),
        send: async text => { await box.fill(text); await box.press("Enter"); },
      });
      assert.deepEqual(errors, []);
      console.log(name, "passed");
      await context.close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
