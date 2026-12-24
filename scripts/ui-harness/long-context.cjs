const { webkit } = require("playwright-core");
const assert = require("node:assert/strict");

const provider = () => {
  const text = m => typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  const finding = i => `FINDING-${String(i).padStart(3, "0")}`;
  const pairs = messages => {
    const open = new Set();
    for (const m of messages) {
      if (m.role === "tool") {
        if (!open.delete(m.tool_call_id)) return false;
      } else {
        if (open.size) return false;
        for (const call of m.tool_calls ?? []) open.add(call.id);
      }
    }
    return !open.size;
  };
  const t = window.__CONTEXT__ = { window: 128000, size: 4000, until: 0, multi: 1, step: 0, reads: 0, requests: [], summaries: 0, rejected: 0, sent: 0, fresh: 0, broken: 0, pairs };
  let previous = "";
  t.read = async ({ path }) => {
    t.reads++;
    return ("x".repeat(t.size / 5) + finding(path.match(/\d+/)[0]) + " ").padEnd(t.size, "line of code; ");
  };
  t.stream = async (body, send) => {
    const { messages } = body;
    const all = JSON.stringify(messages);
    let same = 0;
    while (same < previous.length && all.charCodeAt(same) === previous.charCodeAt(same)) same++;
    previous = all;
    t.requests.push(messages);
    t.sent += all.length;
    t.fresh += all.length - same;
    if (!pairs(messages)) t.broken++;
    const emit = value => send("data: " + JSON.stringify(value));
    const finish = reason => {
      emit({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
      send("data: [DONE]");
    };
    const say = content => {
      emit({ choices: [{ index: 0, delta: { content } }] });
      finish("stop");
    };
    await new Promise(resolve => setTimeout(resolve, 2));
    if (JSON.stringify(body).length / 4 > t.window) {
      t.rejected++;
      throw `HTTP 400 — {"error":{"message":"This model's maximum context length is ${t.window} tokens.","code":"context_length_exceeded"}}`;
    }
    if (/^Summarize this conversation/.test(text(messages.at(-1)))) {
      t.summaries++;
      if (t.failSummary) throw "HTTP 400 — bad request";
      if (t.dropSummary) {
        t.dropSummary = false;
        throw "HTTP 503 — overloaded";
      }
      const found = [...new Set(all.match(/FINDING-\d+/g))];
      if (t.forget) return say(t.summaries > 1 ? "I can't summarize this." : `Going on.\n\nExact facts:\n${found.filter(f => f !== "FINDING-007").map(f => "- " + f).join("\n")}`);
      return say("Found " + found.join(" "));
    }
    if (t.down) throw "HTTP 503 — overloaded";
    if (t.step >= t.until && t.lookup) {
      const query = t.lookup;
      t.lookup = "";
      emit({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "look", type: "function", function: { name: "search_chat", arguments: JSON.stringify({ query }) } }] } }] });
      return finish("tool_calls");
    }
    if (t.step >= t.until) return say("ALLDONE " + t.step);
    emit({ choices: [{ index: 0, delta: { tool_calls: Array.from({ length: t.multi }, (_, index) => ({
      index, id: t.sameIds ? "call_" + index : "call_" + t.step, type: "function",
      function: { name: "read_file", arguments: JSON.stringify({ path: `/x/file-${t.step++}.ts` }) },
    })) } }] });
    finish("tool_calls");
  };
};

(async () => {
  process.env.ALTER_HARNESS = "sample";
  delete process.env.ALTER_HARNESS_DIR;
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: "scripts/ui-harness/vite.config.mjs",
    server: { port: 53941, host: "127.0.0.1", hmr: false },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const errors = [];
    const chat = async (options, run) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(60000);
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/@harness/boot.js", async route => {
        const response = await route.fetch();
        const body = (await response.text())
          .replace("const CHATS =", `(${provider})(); Object.assign(window.__CONTEXT__, ${JSON.stringify(options)}); const CHATS =`)
          .replace("save_conversations: () => null,", `save_conversations: a => { for (const [id, data] of a.changed) if (id === "chat-1") window.__CONTEXT__.saved = JSON.parse(data).messages; return null; },`)
          .replace("read_file: (a) =>", "read_file: (a) => window.__CONTEXT__.read(a) ??")
          .replace(`stream_chat: (a) => replay("stream_chat", a) ?? fakeModel(a),`, `stream_chat: async a => {
            const channel = callbacks.get(a.onChunk.id); let index = 0;
            await window.__CONTEXT__.stream(JSON.parse(a.body), message => channel({ message, index: index++ }));
            return null;
          },`);
        await route.fulfill({ response, body });
      });
      await page.goto(server.resolvedUrls.local[0], { timeout: 60000 });
      await page.getByText("Fix the login redirect", { exact: true }).first().click();
      const box = page.getByLabel("Message Alter", { exact: true });
      const send = async text => {
        await box.fill(text);
        await box.press("Enter");
      };
      const done = () => page.waitForFunction(() => {
        const t = window.__CONTEXT__;
        return t.saved?.at(-1).content === "ALLDONE " + t.until;
      });
      const result = () => page.evaluate(async () => {
        const { buildHistory } = await import("/src/lib/api.ts");
        const t = window.__CONTEXT__;
        const count = messages => new Set(JSON.stringify(messages).match(/FINDING-\d+/g)).size;
        const saved = buildHistory(t.saved, true);
        return { reads: t.reads, summaries: t.summaries, rejected: t.rejected, fresh: t.fresh / t.sent, found: count(t.requests.at(-1)),
          savedFound: count(saved), valid: !t.broken && t.pairs(saved), last: JSON.stringify(t.requests.at(-1)), requests: t.requests.length };
      });
      await run({ page, send, done, result });
      await page.close();
    };

    await chat({ until: 300 }, async ({ page, send, done, result }) => {
      await send("Read every file and list each finding.");
      await done();
      const long = await result();
      assert.equal(long.reads, 300);
      assert.ok(long.valid);
      assert.equal(long.found, 300);
      assert.ok(long.summaries > 1 && long.summaries < 7, String(long.summaries));
      assert.ok(long.fresh < 0.05, String(long.fresh));
      await page.evaluate(() => { window.__CONTEXT__.until = 301; });
      await send("Now fix the first one.");
      await done();
      const next = await result();
      assert.ok(next.valid);
      assert.equal(next.found, 301);
    });

    for (const [name, options, least] of [
      ["32K server", { until: 100, window: 32000 }, 85],
      ["failing summary", { until: 150, failSummary: true }, 15],
      ["summary dropped once", { until: 100, dropSummary: true }, 100],
      ["repeated call ids", { until: 100, sameIds: true }, 100],
      ["five large results in one step", { until: 40, size: 30000, multi: 5, window: 32000 }, 5],
    ]) await chat(options, async ({ send, done, result }) => {
      await send("Read every file and list each finding.");
      await done();
      const r = await result();
      const detail = name + " " + JSON.stringify({ ...r, last: undefined });
      assert.equal(r.reads, options.until, detail);
      assert.ok(r.valid && r.summaries && r.found >= least && r.savedFound >= least, detail);
      assert.doesNotMatch(r.last, /No result was saved/, detail);
    });

    await chat({ until: 200, size: 9000, forget: true, lookup: "finding file-7.ts" }, async ({ send, done, result }) => {
      await send("Read every file and list each finding.");
      await done();
      const r = await result();
      assert.ok(r.summaries > 1, String(r.summaries));
      for (const n of ["001", "007", "020"]) assert.ok(r.last.includes("FINDING-" + n), n);
    });

    await chat({ until: 30, size: 2000 }, async ({ send, done, result }) => {
      await send("Check this log. " + "log line; ".repeat(33000));
      await done();
      const r = await result();
      assert.equal(r.summaries, 0);
      assert.equal(r.found, 30);
    });

    await chat({ until: 0 }, async ({ page, send, done, result }) => {
      const say = async text => {
        const seen = await page.evaluate(() => window.__CONTEXT__.requests.length);
        await send(text);
        await page.waitForFunction(n => window.__CONTEXT__.requests.length > n && !document.querySelector('[title^="Stop"],[aria-label="Stop"]'), seen);
        await done();
      };
      await say("hi");
      await say("Rules: " + "one rule; ".repeat(300) + "RULES-END");
      await say("Always use tabs. TABS");
      await say("Error log: " + "trace; ".repeat(4000));
      await page.evaluate(() => { window.__CONTEXT__.until = 90; });
      await say("Fix it all. " + "detail; ".repeat(400) + "DETAIL-END");
      await say("continue");
      const r = await result();
      assert.equal(r.summaries, 1);
      for (const word of ["RULES-END", "TABS", "DETAIL-END"]) assert.ok(r.last.includes(word), word);
    });

    await chat({ until: 3 }, async ({ page, send, done }) => {
      await send("Start.");
      await done();
      await page.evaluate(() => Object.assign(window.__CONTEXT__, { until: 5, down: false }));
      await page.evaluate(() => {
        const t = window.__CONTEXT__;
        const read = t.read;
        t.read = a => { t.down = true; return read(a); };
      });
      await send("Go on.");
      await page.getByText(/attempt 2 of 10/).first().waitFor();
      await send("Use staging instead.");
      await page.evaluate(() => Object.assign(window.__CONTEXT__, { until: 4, down: false }));
      await page.getByRole("button", { name: "Interrupt and send" }).click();
      await done();
      const asked = await page.evaluate(() => window.__CONTEXT__.requests.at(-1).filter(m => m.role === "user" && m.content === "Use staging instead.").length);
      assert.equal(asked, 1);
      await page.evaluate(() => { window.__CONTEXT__.down = true; });
      await send("One more.");
      await page.getByText(/attempt 2 of 10/).first().waitFor();
      await page.locator('[title^="Stop"],[aria-label="Stop"]').first().click();
      await page.getByText("Stopped before an answer arrived.").last().waitFor({ timeout: 3000 });
    });

    assert.deepEqual(errors, []);
    console.log("Passed a 300 step task, a small server, failed and dropped summaries, repeated call ids, long requests, and interrupts during a retry.");
  } finally {
    await browser?.close();
    await server.close();
  }
})();
