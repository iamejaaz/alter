import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const root = dirname(dirname(self));
let built;
const [first, ...rest] = process.argv.slice(2);

if (first === "agent") await agent(rest[0], rest.slice(1));
else run();

function run() {
  const args = process.argv.slice(2);
  const usage = "Usage: node scripts/three-tasks.mjs [--real] [--keep] [claude] [codex]\nWithout --real it uses stand-ins and needs no account. --real uses your own sign in and spends usage.";
  if (args.some(a => !["--real", "--keep", "claude", "codex"].includes(a))) {
    console.error(usage);
    process.exit(2);
  }
  const real = args.includes("--real");
  const picked = ["claude", "codex"].filter(p => args.includes(p));
  const paths = real ? JSON.parse(harness("locate", {}).match(/found (\{.*\})/)[1]) : {};
  let failed = false;
  for (const provider of picked.length ? picked : ["claude", "codex"]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "alter-tasks-")));
    for (const name of ["bin", "work", "home"]) mkdirSync(join(dir, name));
    shim(join(dir, "bin"), provider);
    const env = {
      ALTER_CHECK_DIR: dir, ALTER_CHECK_PROVIDER: provider, ALTER_CHECK_AGENT: paths[provider] ?? "",
      PATH: join(dir, "bin") + delimiter + process.env.PATH,
      ...(real ? {} : { HOME: join(dir, "home"), XDG_DATA_HOME: "", APPDATA: join(dir, "home"), ALTER_CHECK_STEP: "0.4", ALTER_CHECK_GAP: "100", ALTER_CHECK_MODEL: "" }),
    };
    try {
      harness("drive", env, real ? 900 : 120);
      if (!report(provider, dir)) failed = true;
      if (!real && provider === "codex") for (const name of ["codex_stays_open_only_while_idle", "codex_works_until_the_goal_is_met"]) harness(name, env, 120);
    } finally {
      if (args.includes("--keep")) console.log(`  Log: ${join(dir, "log.jsonl")}`);
      else rmSync(dir, { recursive: true, force: true });
    }
  }
  process.exitCode = failed ? 1 : 0;
}

function harness(name, extra, seconds = 60) {
  const env = { ...process.env, ...extra };
  if (env.CLAUDECODE) for (const key of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC_)/.test(key)) delete env[key];
  const test = ["--ignored", "--exact", "follow_up_check::" + name, "--nocapture"];
  const { stdout, stderr, status, error } = spawnSync(built ??= process.env.ALTER_CHECK_BIN || build(), test, { env, encoding: "utf8", maxBuffer: 1 << 28, timeout: seconds * 1000 });
  if (error) throw error;
  if (status) throw new Error(`${name} failed\n${stdout}${stderr}`);
  return stdout;
}

function build() {
  const { stdout, status } = spawnSync("cargo", ["test", "--lib", "--no-run", "--message-format=json"], {
    cwd: join(root, "src-tauri"), encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"],
  });
  if (status !== 0) throw new Error("Could not build the check.");
  return stdout.trim().split("\n").map(line => JSON.parse(line)).findLast(m => m.executable && m.target.name === "alter_lib").executable;
}

function shim(dir, name) {
  if (process.platform === "win32") {
    writeFileSync(join(dir, name + ".cmd"), `@"${process.execPath}" "${self}" agent ${name} %*\r\n`);
    return;
  }
  writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${self}" agent ${name} "$@"\n`);
  chmodSync(join(dir, name), 0o755);
}

function report(provider, dir) {
  const log = readFileSync(join(dir, "log.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const lines = file => existsSync(join(dir, "work", file)) ? readFileSync(join(dir, "work", file), "utf8").trim().split(/\s+/) : [];
  const mark = (key, value) => log.find(e => e.alter?.[key] === value);
  const since = (from, test) => log.find(e => e.at >= from && test(e));
  const out = test => e => e.dir === "out" && test(e.msg);
  const codex = provider === "codex";
  const next = mark("turn", "next").at;
  const early = log.filter(e => e.at < next);
  const ended = codex ? m => m.method === "turn/completed" : m => m.type === "result";
  const taskEnd = early.findIndex(out(ended));
  const reads = ["1", "2", "3"].map(id => {
    const said = `echo extra-${id} `;
    const found = early.filter(out(m => codex
      ? m.method === "item/completed" && m.params.item.type === "userMessage" && JSON.stringify(m).includes(said)
      : m.type === "user" && m.isReplay && JSON.stringify(m).includes(said)));
    const read = found[0];
    return { id, times: found.length, index: early.indexOf(read), seconds: read && (read.at - mark("sent", id).at) / 1000 };
  });
  const inTurn = reads.filter(r => r.times === 1 && r.index < taskEnd);
  const order = reads.filter(r => r.times).sort((a, b) => a.index - b.index).map(r => r.id).join("");
  const turns = Math.max(0, early.filter(out(ended)).length - 1);
  const processes = early.filter(e => e.dir === "start").length - 1;
  const steps = lines("steps.txt").join(" ") === "step-1 step-2 step-3 step-4 step-5 step-6";
  const extras = lines("extras.txt");
  const compactions = log.filter(e => out(codex
    ? m => m.method === "item/started" && m.params.item.type === "contextCompaction"
    : m => m.type === "system" && m.subtype === "compact_boundary")(e)).length;
  const session = turn => mark("ended", turn).session;
  const kept = session("recall") === session("next");
  const recall = mark("turn", "recall").at;
  const answer = log.filter(e => e.at >= recall).filter(out(codex
    ? m => m.method === "item/completed" && m.params.item.type === "agentMessage"
    : m => m.type === "result")).map(e => codex ? e.msg.params.item.text : e.msg.result)[0];
  let answers = 0;
  let most = 0;
  for (const { msg } of codex ? log.filter(e => e.dir === "out") : []) {
    if (msg.method === "turn/started") answers = 0;
    if (msg.method === "item/completed" && msg.params.item.type === "agentMessage" && msg.params.item.phase !== "commentary") most = Math.max(most, ++answers);
  }
  const notes = log.filter(e => e.dir === "in" && JSON.stringify(e.msg).includes("KESTREL")).length;
  const errors = log.filter(e => e.alter?.error).map(e => `${e.alter.ended}: ${e.alter.error}`);
  const s = ms => ms === undefined || Number.isNaN(ms) ? "not seen" : (ms / 1000).toFixed(2) + " s";

  console.log(codex ? "Codex" : "Claude Code");
  console.log(`  Read inside the running turn: ${inTurn.length} of 3, order ${order || "none"}`);
  console.log(`  New turns: ${turns}, new processes: ${processes}`);
  console.log(`  Send to read: ${reads.map(r => s(r.seconds === undefined ? undefined : r.seconds * 1000)).join(", ")}`);
  console.log(`  First task finished: ${steps ? "yes" : "no"}, follow-ups done: ${extras.join(" ") || "none"}`);

  console.log(`  Compactions: ${compactions}, notes sent after them: ${notes}${codex ? `, final answers in one turn: ${most}` : ""}`);
  console.log(`  Session kept after /compact: ${kept ? "yes" : "no"}, asked from memory: ${answer?.replace(/\s*\n\s*/g, " ")}`);

  const started = since(next, e => e.dir === "start");
  const request = method => since(next, e => e.dir === "in" && e.msg.method === method);
  const reply = req => req && since(req.at, out(m => m.id === req.msg.id && !m.method));
  const model = since(next, out(m => codex
    ? /^item\/(agentMessage|reasoning)\//.test(m.method) || (m.method === "item/started" && m.params.item.type !== "userMessage")
    : m.type === "assistant" || m.type === "stream_event"));
  const resume = request("thread/resume");
  const resumed = reply(resume);
  const start = request("turn/start");
  const prompt = start && since(start.at, out(m => m.method === "item/completed" && m.params.item.type === "userMessage"));
  const parts = codex && started ? [
    `process start ${s(resume?.at - next)}`, `thread/resume ${s(resumed?.at - resume?.at)}`, `turn setup ${s(prompt?.at - start?.at)}`, `model wait ${s(model?.at - prompt?.at)}`,
  ] : [started ? "new process" : "same process"];
  console.log(`  Next message to first model event: ${s(model?.at - next)} (${parts.join(", ")})`);
  for (const error of errors) console.log(`  Error in ${error}`);
  return inTurn.length === 3 && order === "123" && !turns && !processes && steps && [...extras].sort().join(" ") === "extra-1 extra-2 extra-3" && notes === compactions && most <= 1 && kept && !errors.length && !started;
}

async function agent(name, args) {
  if (args.includes("--version")) return void console.log("99999.0.0");
  const record = (dir, line) => {
    let msg;
    try { msg = line && JSON.parse(line); } catch { return; }
    appendFileSync(join(process.env.ALTER_CHECK_DIR, "log.jsonl"), JSON.stringify({ at: Date.now(), dir, msg }) + "\n");
  };
  record("start");
  const real = process.env.ALTER_CHECK_AGENT;
  if (real) {
    const child = spawn(real, args, { stdio: ["pipe", "pipe", "inherit"] });
    createInterface({ input: process.stdin }).on("line", line => { record("in", line); child.stdin.write(line + "\n"); }).on("close", () => child.stdin.end());
    createInterface({ input: child.stdout }).on("line", line => { record("out", line); process.stdout.write(line + "\n"); });
    child.on("close", code => process.exit(code ?? 1));
    return;
  }
  const say = msg => { record("out", JSON.stringify(msg)); process.stdout.write(JSON.stringify(msg) + "\n"); };
  const input = createInterface({ input: process.stdin });
  const waiting = [];
  let compact;
  let wake;
  let busy = false;
  const work = async (text, tool, read) => {
    const queue = commands(text);
    for (let n = 0; n < queue.length; n++) {
      tool(queue[n].text, n, false);
      await new Promise(done => setTimeout(done, queue[n].ms));
      appendFileSync(queue[n].file, queue[n].word + "\n");
      tool(queue[n].text, n, true);
      if (queue[n].word === "step-2") await compact();
      for (const message of waiting.splice(0)) queue.push(...commands(read(message)));
    }
  };
  if (name === "claude") {
    const session = "session-1";
    let hook;
    let answered;
    compact = async () => {
      say({ type: "system", subtype: "status", status: "compacting", session_id: session });
      if (hook) {
        const answer = new Promise(done => { answered = done; });
        say({ type: "control_request", request_id: "hook-1", request: { subtype: "hook_callback", callback_id: hook, input: { hook_event_name: "SessionStart", source: "compact" } } });
        await answer;
      }
      say({ type: "system", subtype: "compact_boundary", session_id: session });
    };
    const read = m => {
      say({ ...m, isReplay: true, parent_tool_use_id: null, session_id: session });
      return m.message.content[0].text;
    };
    input.on("line", line => {
      record("in", line);
      const m = JSON.parse(line);
      if (m.type === "user") { waiting.push(m); wake?.(); }
      else if (m.type === "control_response") answered?.();
      else if (m.type === "control_request") {
        hook = m.request.hooks?.SessionStart[0].hookCallbackIds[0] ?? hook;
        say({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { backgrounded: false } } });
      }
    }).on("close", () => process.exit(0));
    for (;;) {
      if (!waiting.length) await new Promise(done => { wake = done; });
      say({ type: "system", subtype: "init", session_id: session });
      if (waiting[0].message.content[0].text === "/compact") {
        waiting.shift();
        await compact();
        say({ type: "result", subtype: "success", is_error: false, result: "", session_id: session });
        continue;
      }
      await work(read(waiting.shift()), (command, n, done) => say(done
        ? { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-" + n, content: "" }] } }
        : { type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "tool_use", id: "tool-" + n, name: "Bash", input: { command } }] } }), read);
      say({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "done" }] } });
      say({ type: "result", subtype: "success", is_error: false, result: "done", session_id: session });
      say({ type: "command_lifecycle", state: "completed", session_id: session });
    }
  }
  const threadId = "thread-1";
  const history = join(process.env.ALTER_CHECK_DIR, "history.jsonl");
  const goal = join(process.env.ALTER_CHECK_DIR, "goal");
  const tellGoal = status => say({ method: "thread/goal/updated", params: { threadId, goal: { threadId, status } } });
  const ownFile = join(process.env.ALTER_CHECK_DIR, "own-goal");
  let own = existsSync(ownFile) ? JSON.parse(readFileSync(ownFile, "utf8")) : null;
  const saveGoal = next => {
    own = next;
    writeFileSync(ownFile, JSON.stringify(own));
    say(own ? { method: "thread/goal/updated", params: { threadId, goal: { threadId, ...own } } } : { method: "thread/goal/cleared", params: { threadId } });
  };
  const goalTurns = async () => {
    while (own?.status === "active") {
      const turnId = busy = `turn-${process.pid}-${++turns}`;
      say({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      const stopped = await Promise.race([pause(), new Promise(done => { interrupted = done; })]);
      interrupted = undefined;
      if (stopped !== undefined) say({ id: stopped, result: {} });
      const count = own.turns + 1;
      saveGoal({ ...own, turns: count, status: own.objective === "three turns" && count === 3 ? "complete" : own.status });
      busy = false;
      say({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: stopped !== undefined ? "interrupted" : "completed" } } });
      if (stopped !== undefined) return;
    }
  };
  let turns = 0;
  let interrupted;
  let injected = false;
  const pause = () => new Promise(done => setTimeout(done, 100));
  compact = async () => {
    for (const state of ["started", "completed"]) {
      say({ method: "item/" + state, params: { threadId, turnId: busy, item: { type: "contextCompaction", id: "compaction" } } });
      await pause();
    }
  };
  input.on("line", async line => {
    record("in", line);
    const m = JSON.parse(line);
    const ok = result => say({ id: m.id, result });
    if (m.method === "initialize") ok({});
    else if (m.method === "config/read") ok({ config: {} });
    else if (m.method === "model/list") ok({ data: [] });
    else if (m.method === "thread/start" || m.method === "thread/resume") {
      ok({ thread: { id: threadId, path: history } });
      if (existsSync(goal)) tellGoal("active");
    }
    else if (m.method === "turn/interrupt" && interrupted) interrupted(m.id);
    else if (m.method === "thread/inject_items") {
      injected = !!busy;
      ok({});
    } else if (m.method === "turn/steer") {
      if (!busy || m.params.expectedTurnId !== busy) return say({ id: m.id, error: { code: -32600, message: "no active turn to steer" } });
      waiting.push(m.params.input);
      ok({ turnId: busy });
    } else if (m.method === "turn/start") {
      const turnId = busy = `turn-${process.pid}-${++turns}`;
      const item = (state, value) => say({ method: "item/" + state, params: { threadId, turnId, item: value } });
      const read = content => {
        item("completed", { type: "userMessage", id: "user", content });
        return content[0].text;
      };
      const text = m.params.input[0].text;
      if (text === "crash") return void process.stderr.write("\x1b[2m2026-01-01\x1b[0m \x1b[1;31mERROR\x1b[0m bad [config]\n\x1b[0m\n", () => process.exit(1));
      appendFileSync(history, '{"type":"task_started"}\n');
      ok({ turn: { id: turnId } });
      say({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      if (text.includes("the word ready")) await compact();
      await work(read(m.params.input), (command, n, done) => {
        if (done) injected = false;
        item(done ? "completed" : "started",
          { type: "commandExecution", id: "command-" + n, command, status: done ? "completed" : "inProgress", exitCode: done ? 0 : null });
      }, read);
      for (let again = true; again;) {
        item("started", { type: "agentMessage", id: "answer", text: "" });
        item("completed", { type: "agentMessage", id: "answer", text: "done" });
        await pause();
        again = injected;
        injected = false;
      }
      if (text === "start a goal") { writeFileSync(goal, ""); tellGoal("active"); }
      if (text === "finish the goal") { rmSync(goal); tellGoal("complete"); }
      if (text === "leave a command") item("started", { type: "commandExecution", id: "left", command: "sleep 60" });
      if (text === "end as it is stopped") {
        item("started", { type: "commandExecution", id: "last", command: "true" });
        item("completed", { type: "commandExecution", id: "last", command: "true" });
        const id = await new Promise(done => { interrupted = done; });
        setTimeout(() => say({ id, error: { code: -32600, message: "no active turn to interrupt" } }), 700);
      }
      busy = false;
      say({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: text === "fail" ? "failed" : "completed" } } });
      if (text === "wake up later") setTimeout(() => appendFileSync(history, '{"type":"task_started"}\n'), 300);
      if (own?.status === "active") {
        own.turns++;
        await goalTurns();
      }
    } else if (m.method === "thread/goal/set") {
      saveGoal({ turns: 0, ...(m.params.objective ? {} : own), ...(m.params.objective && { objective: m.params.objective }), status: m.params.status });
      ok({ goal: own });
    } else if (m.method === "thread/goal/get") ok({ goal: own });
    else if (m.method === "thread/goal/clear") {
      ok({ cleared: !!own });
      saveGoal(null);
    } else if (m.method === "thread/compact/start") {
      busy = "turn-compact";
      ok({});
      say({ method: "turn/started", params: { threadId, turn: { id: busy } } });
      await compact();
      say({ method: "turn/completed", params: { threadId, turn: { id: busy, status: "completed" } } });
      busy = false;
    } else if (m.id !== undefined && m.method) ok({});
  }).on("close", () => process.exit(0));
}

function commands(text) {
  return [...text.matchAll(/(?:sleep ([\d.]+); )?echo (\S+) >> (\S+)/g)].map(([text, seconds, word, file]) => ({ text, ms: Number(seconds ?? 0) * 1000, word, file }));
}
