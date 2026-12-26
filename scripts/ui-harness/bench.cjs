const { webkit, chromium } = require("playwright-core");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const here = path.resolve(__dirname, "../..");
const others = process.argv.slice(2).map(dir => path.resolve(dir));
const RUNS = Number(process.env.RUNS) || 5;
const only = process.env.ONLY?.split(",");

const paragraph = n => `Part ${n} looks at how the import reads each row, keeps the **mapped rate** and writes the result back with \`save_row\`. It also covers the order in which two edits are joined.\n\n`;
const code = n => "```ts\n" + Array.from({ length: 8 }, (_, i) => `export const step${n}_${i} = (row: Row) => row.items.filter(item => item.qty > ${i}).length;`).join("\n") + "\n```\n\n";
const list = n => `- Checked file ${n}.\n- Kept the old name.\n- Added a guard for empty rows.\n\n`;
const table = n => `| Step | Time | Result |\n| --- | --- | --- |\n| build ${n} | 1.${n % 10} s | passed |\n| tests ${n} | 2.${n % 10} s | passed |\n\n`;
const sample = size => {
  let text = "";
  for (let n = 1; text.length < size; n++) text += (n % 5 ? "" : `## Section ${n}\n\n`) + paragraph(n) + (n % 3 ? list(n) : code(n)) + (n % 7 ? "" : table(n));
  return text.slice(0, size);
};
const messages = (count, size, name) => Array.from({ length: count }, (_, i) => i % 2
  ? { role: "assistant", createdAt: 1790000000000 + i * 1000, content: `${sample(size)}\n\nEnd of ${name} ${i}` }
  : { role: "user", createdAt: 1790000000000 + i * 1000, content: `Look at item ${i} of ${name}` });
const chat = (id, title, list, at) => ({ id, title, messages: list, createdAt: at, lastAt: at, connectionId: "conn-cc", model: "claude-code", mode: "auto" });
const CHATS = [
  chat("empty", "Empty chat", messages(2, 300, "empty"), 1790000900000),
  chat("long", "Long chat", messages(1000, 700, "long"), 1790000800000),
  { ...chat("api", "API chat", messages(40, 700, "api"), 1790000850000), connectionId: "conn-api", model: "example-model" },
  ...Array.from({ length: 60 }, (_, i) => chat(`c${i}`, `Chat number ${i}`, messages(40, 1500, `chat${i}`), 1790000700000 - i * 1000)),
  ...Array.from({ length: 240 }, (_, i) => chat(`s${i}`, `Small chat ${i}`, messages(4, 300, `small${i}`), 1790000100000 - i * 1000)),
];
const storage = JSON.parse(fs.readFileSync(path.join(__dirname, "sample/storage.json"), "utf8"));
storage["alter.settings"] = JSON.stringify({ ...JSON.parse(storage["alter.settings"]), activeConnectionId: "conn-cc", baseUrl: "claude-code://local", apiKey: "", model: "claude-code", suggestNext: "off" });
storage["alter.scheduled"] = "[]";

const STEADY = { size: 12_000, updates: 400, every: 20 };
const FAST = { size: 50_000, updates: 500, every: 5 };
const BOOT = `
window.__HARNESS_CHATS__ = [];
window.__HARNESS_LS__ = ${JSON.stringify(storage)};
window.bench = { commits: 0, app: 0, streaming: false };
{
  let seen;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot(id, root) {
    bench.commits++;
    let fiber = root.current;
    while (fiber && !(fiber.tag === 0 && fiber.return?.tag === 1) && !(fiber.tag === 0 && fiber.sibling)) fiber = fiber.child;
    if (fiber && fiber !== seen && fiber.flags & 1) bench.app++;
    seen = fiber;
  } };
}
${fs.readFileSync(path.join(__dirname, "mock.js"), "utf8")}
{
  const saved = ${JSON.stringify(JSON.stringify(CHATS.map(c => [JSON.stringify(c).length, c, null])))};
  const texts = ${JSON.stringify({ steady: sample(STEADY.size), fast: sample(FAST.size) })};
  const plans = ${JSON.stringify({ steady: STEADY, fast: FAST })};
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "chat_index") { const all = JSON.parse(saved); return { order: all.map(row => row[1].id), first: all[0] }; }
    if (cmd === "load_chats") { const all = JSON.parse(saved).filter(row => args.ids.includes(row[1].id)); return { read: all.length, chats: all, failed: [] }; }
    const api = cmd === "stream_chat";
    if (cmd !== "claude_code" && !api) return invoke(cmd, args);
    const channel = window["_" + args.onChunk.id];
    let index = 0;
    const send = message => channel({ message: (api ? "data: " : "") + JSON.stringify(message), index: index++ });
    const kind = api || args.prompt.includes("fast") ? "fast" : "steady";
    const { updates, every } = plans[kind];
    const text = texts[kind];
    const size = Math.ceil(text.length / updates);
    if (!api) send({ type: "system", subtype: "init", session_id: "bench" });
    const start = performance.now();
    bench.streaming = true;
    for (let i = 0; i < updates; i++) {
      const wait = start + i * every - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      const piece = text.slice(i * size, (i + 1) * size);
      send(api ? { choices: [{ index: 0, delta: { content: piece } }] } : { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
      bench.sent = Math.min(text.length, (i + 1) * size);
    }
    bench.sentAt = performance.now();
    bench.streaming = false;
    await new Promise(resolve => bench.finish = resolve);
    if (api) return void send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    send({ type: "assistant", message: { content: [{ type: "text", text }] } });
    send({ type: "result", subtype: "success", result: text, session_id: "bench" });
    return null;
  };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const painted = async () => { await frame(); await new Promise(resolve => { const c = new MessageChannel(); c.port1.onmessage = resolve; c.port2.postMessage(0); }); };
  bench.open = async (id, last) => {
    const row = document.querySelector('[data-chat="' + id + '"]');
    const start = performance.now();
    row.click();
    while (![...document.querySelectorAll(".chat-flow [data-chat-message]")].at(-1)?.textContent.includes(last)) await frame();
    await painted();
    return performance.now() - start;
  };
  bench.keys = [];
  addEventListener("keydown", event => { const at = event.timeStamp; void painted().then(() => bench.keys.push(performance.now() - at)); }, true);
  bench.frames = async ms => {
    const out = [];
    const start = performance.now();
    let last = start;
    while (last - start < ms) { await frame(); const now = performance.now(); out.push(now - last); last = now; }
    return out;
  };
  bench.scroll = async ms => {
    const el = document.querySelector(".chat-flow").closest(".overflow-y-auto");
    const out = [];
    const start = performance.now();
    let last = start;
    let step = -300;
    while (last - start < ms) {
      el.scrollTop += step;
      if (el.scrollTop <= 0) step = 300;
      await frame();
      const now = performance.now();
      out.push(now - last);
      last = now;
    }
    return out;
  };
}`;

const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))];
const median = list => quantile(list, 0.5);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function build(root) {
  const { build } = await import(pathToFileURL(require.resolve("vite", { paths: [root] }).replace(/index\.cjs$/, "dist/node/index.js")).href);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "alter-bench-"));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await build({ configFile: path.join(root, "scripts/ui-harness/vite.config.mjs"), logLevel: "error", build: { outDir, emptyOutDir: true, chunkSizeWarningLimit: 5000 } });
  } finally {
    process.chdir(cwd);
  }
  const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (name === "/@harness/boot.js") return void res.writeHead(200, { "Content-Type": "text/javascript" }).end(BOOT);
    const file = path.join(outDir, name === "/" ? "index.html" : name);
    if (!file.startsWith(outDir) || !fs.existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
  const eager = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(m => fs.statSync(path.join(outDir, m[1])).size);
  return { root, outDir, server, url: `http://127.0.0.1:${server.address().port}/`, eager: eager.reduce((a, b) => a + b, 0) / 1000 };
}

async function measure(engine, site) {
  const browser = await engine.launch();
  const out = {};
  const put = (name, value) => { out[name] = value; };
  const want = name => !only || only.includes(name);
  try {
    const context = await browser.newContext({ viewport: { width: 1360, height: 820 } });
    const page = await context.newPage();
    page.setDefaultTimeout(120000);
    page.on("pageerror", error => { throw error; });
    const cdp = engine === chromium ? await context.newCDPSession(page) : undefined;
    if (cdp) {
      await cdp.send("Performance.setTimeDomain", { timeDomain: "threadTicks" });
      await cdp.send("Performance.enable");
    }
    const metric = async name => (await cdp.send("Performance.getMetrics")).metrics.find(m => m.name === name).value;
    const busy = async run => {
      const before = cdp && await metric("TaskDuration");
      const value = await run();
      return [value, cdp && (await metric("TaskDuration") - before) * 1000];
    };
    const box = page.getByLabel("Message Alter", { exact: true });
    const load = async () => {
      await page.goto(site.url);
      await box.waitFor();
      await page.locator("[data-chat=long]").waitFor();
    };
    const send = async text => { await box.fill(text); await box.press("Enter"); await page.waitForFunction(() => bench.streaming); };
    const finish = async () => {
      await page.waitForFunction(() => bench.finish);
      await page.evaluate(() => { bench.finish(); bench.finish = undefined; });
      await page.locator(".live-dots").waitFor({ state: "detached" });
      await pause(300);
    };
    const type = async () => {
      await page.evaluate(() => { bench.keys.length = 0; });
      await box.focus();
      for (const letter of "please check the second import again and tell me ") {
        await page.keyboard.type(letter);
        await pause(35);
      }
      const keys = await page.evaluate(() => bench.keys);
      return [median(keys), quantile(keys, 0.95)];
    };

    const [, startCpu] = await busy(load);
    const paint = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime);
    if (want("start")) {
      put("start: first paint, ms", paint);
      const ready = await page.evaluate(() => performance.now());
      put("start: chat list and message box ready, ms", ready);
      if (cdp) put("start: main thread, ms", startCpu);
    }
    await pause(1500);

    if (want("switch")) {
      const cold = [], warm = [];
      for (const times of [cold, warm]) for (let i = 0; i < 8; i++) {
        times.push(await page.evaluate(i => bench.open(`c${i}`, `End of chat${i} 39`), i));
        await pause(300);
      }
      put("chat switch: first time, ms", median(cold));
      put("chat switch: again, ms", median(warm));
    }

    await page.evaluate(() => bench.open("long", "End of long 999"));
    await pause(500);
    if (want("typing")) {
      const [mid, slow] = await type();
      put("typing in a long chat: median letter, ms", mid);
      put("typing in a long chat: slow letter (p95), ms", slow);
      await box.fill("");
    }

    const steady = async () => {
      await page.waitForFunction(() => bench.sent > 1500);
      const read = () => page.evaluate(() => ({ commits: bench.commits, app: bench.app, at: performance.now() }));
      const from = await read();
      const [frames, cpu] = await busy(() => page.evaluate(() => bench.frames(4000)));
      const to = await read();
      const s = (to.at - from.at) / 1000;
      return { commits: (to.commits - from.commits) / s, app: (to.app - from.app) / s, cpu: cpu && cpu / s, slow: quantile(frames, 0.95) };
    };
    if (want("stream")) {
      await send("steady");
      const open = await steady();
      put("reply in the open chat: screen updates per s", open.commits);
      put("reply in the open chat: whole app renders per s", open.app);
      if (cdp) put("reply in the open chat: main thread, ms per s", open.cpu);
      put("reply in the open chat: slow frame (p95), ms", open.slow);
      await finish();
      await send("steady");
      await page.waitForFunction(() => bench.sent > 1500);
      const [mid, slow] = await type();
      put("typing while a reply streams: median letter, ms", mid);
      put("typing while a reply streams: slow letter (p95), ms", slow);
      await box.fill("");
      await finish();
      await send("steady");
      await page.evaluate(() => bench.open("c1", "End of chat1 39"));
      const away = await steady();
      put("reply in another chat: whole app renders per s", away.app);
      if (cdp) put("reply in another chat: main thread, ms per s", away.cpu);
      await finish();
      await page.evaluate(() => bench.open("long", ""));
    }

    if (want("fast")) for (const from of ["", ", API"]) {
      if (from) await page.evaluate(() => bench.open("api", "End of api 39"));
      const [late, cpu] = await busy(async () => {
        await send("fast");
        const seen = await page.evaluate(async () => {
          let behind = 0;
          while (bench.streaming) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const row = [...document.querySelectorAll(".chat-flow [data-chat-message=assistant] .prose-alter")].at(-1);
            behind = Math.max(behind, bench.sent - (row?.textContent.length ?? 0));
          }
          let size = -1, at = 0;
          for (let still = 0; still < 40;) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const now = [...document.querySelectorAll(".chat-flow [data-chat-message=assistant] .prose-alter")].at(-1).textContent.length;
            if (now === size) still++;
            else { size = now; still = 0; at = performance.now(); }
          }
          return Math.max(0, at - bench.sentAt);
        });
        return seen;
      });
      put(`50,000 characters in 2.5 s${from}: text is late by, ms`, late);
      if (cdp) put(`50,000 characters in 2.5 s${from}: main thread, ms`, cpu);
      await finish();
    }

    if (want("scroll")) {
      await page.evaluate(() => bench.open("c1", "End of chat1 39"));
      await page.evaluate(() => bench.open("long", ""));
      await pause(400);
      for (let i = 0; i < 6; i++) {
        await page.evaluate(() => { document.querySelector(".chat-flow").closest(".overflow-y-auto").scrollTop = 0; });
        await page.getByRole("button", { name: "Show earlier messages" }).click();
      }
      const [frames, cpu] = await busy(() => page.evaluate(() => bench.scroll(2500)));
      put("scroll with 560 messages open: slow frame (p95), ms", quantile(frames, 0.95));
      if (cdp) put("scroll with 560 messages open: main thread, ms per frame", cpu / frames.length);
      const [mid] = await type();
      put("typing with 560 messages open: median letter, ms", mid);
      await box.fill("");
    }

    if (cdp && want("memory")) {
      await load();
      const heap = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        await cdp.send("HeapProfiler.collectGarbage");
        return await metric("JSHeapUsedSize") / 1e6;
      };
      const pass = async () => {
        for (let i = 0; i < 60; i++) { await page.evaluate(i => bench.open(`c${i}`, `End of chat${i} 39`), i); await pause(120); }
        return heap();
      };
      put("memory: after start, MB", await heap());
      put("memory: after 60 chats, MB", await pass());
      put("memory: after 60 chats again, MB", await pass());
    }
  } finally {
    await browser.close();
  }
  return out;
}

(async () => {
  const roots = [...others, here];
  const sites = [];
  try {
    for (const root of roots) sites.push(await build(root));
    const engines = { WebKit: webkit, Chromium: chromium };
    const result = Object.fromEntries(Object.keys(engines).map(name => [name, sites.map(() => [])]));
    for (let run = 0; run < RUNS; run++) for (const [name, engine] of Object.entries(engines)) for (const i of sites.map((_, i) => (i + run) % sites.length)) {
      result[name][i].push(await measure(engine, sites[i]));
      process.stderr.write(".");
    }
    process.stderr.write("\n");
    const label = root => root === here ? "this checkout" : path.basename(root);
    console.log(`Median of ${RUNS} runs (lowest to highest). Load average ${os.loadavg()[0].toFixed(1)}.`);
    console.log(`Code loaded at start, kB: ${sites.map(site => `${label(site.root)} ${site.eager.toFixed(0)}`).join(", ")}`);
    for (const [engine, runs] of Object.entries(result)) {
      console.log(`\n${engine}`);
      const show = list => { const n = list.map(v => v === undefined ? NaN : v); return `${median(n).toFixed(1)} (${Math.min(...n).toFixed(1)} to ${Math.max(...n).toFixed(1)})`; };
      console.table(Object.fromEntries(Object.keys(runs[0][0]).map(name => [name, Object.fromEntries(runs.map((list, i) => [label(sites[i].root), show(list.map(r => r[name]))]))])));
    }
    if (process.env.ALTER_BENCH_OUT) fs.writeFileSync(process.env.ALTER_BENCH_OUT, JSON.stringify(result, null, 1));
  } finally {
    for (const site of sites) { site.server.close(); fs.rmSync(site.outDir, { recursive: true, force: true }); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
