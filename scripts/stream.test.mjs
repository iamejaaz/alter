import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

globalThis.document = { hidden: false };
const source = readFileSync(new URL("../src/lib/api.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
});
const scope = {};
new Function("exports", "require", ts.transpileModule(readFileSync(new URL("../src/lib/connectorScope.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(scope, () => ({ connectorKey: name => name.toLowerCase() }));
const runApi = new Function("exports", "require", "requestAnimationFrame", outputText);
const activity = {};
new Function("exports", ts.transpileModule(readFileSync(new URL("../src/lib/activity.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(activity);
const loadApi = (api, require, frame) => runApi(api, id => id === "./connectorScope" ? scope : id === "./activity" ? activity : require(id), frame);
const tools = {};
const toolSource = readFileSync(new URL("../src/lib/tools.ts", import.meta.url), "utf8");
const loadTools = new Function("exports", "require", ts.transpileModule(toolSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText);
const nativeCalls = [];
loadTools(tools, (id) => id === "@tauri-apps/api/core" ? {
  invoke: async (name) => { nativeCalls.push(name); return "ok"; },
} : {});
const done = "data: [DONE]";
const delta = { choices: [{ delta: { content: "Hello" } }] };
const finish = (finish_reason) => ({ choices: [{ finish_reason }] });
const tool = (args, name = "read_file", index = 0) => ({
  choices: [{ delta: { tool_calls: [{ index, id: index ? "second" : "call", function: { name, arguments: args } }] } }],
});
const codex = { method: "item/agentMessage/delta", params: { itemId: "m", delta: "Hello" } };
const turn = (status, error) => ({ method: "turn/completed", params: { turn: { status, error } } });
const claude = { type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } };
const result = { type: "result", result: "Hello" };

function check(provider, name, lines, expected, { painted, offline, cancelled, useTools = true, mode, phases, steps, delayed, readings, apiKey, limitMessage, files } = {}) {
  test(`${provider} · ${name}`, { timeout: 2000 }, async () => {
    const api = {};
    let lastText = "";
    let calls = 0;
    const paint = (text) => { lastText = text; };
    const invoke = async (cmd, { onChunk, body, mcp, identity }) => {
      calls++;
      assert.equal(cmd, { http: "stream_chat", codex: "codex_chat", claude: "claude_code" }[provider]);
      if (provider === "http") {
        const offered = JSON.parse(body).tools?.map(t => t.function.name);
        assert.equal(!!offered, useTools && mode !== "chat");
        if (mode === "plan") assert.deepEqual(offered.sort(), ["ask_user", "fetch_url", "list_dir", "list_tree", "read_file", "search_chat", "search_files", "web_search", "which_command"]);
      }
      if (provider !== "http" && mode) {
        const browser = mode !== "chat" && !(provider === "codex" && mode === "plan");
        assert.equal(Boolean(mcp?.browser), browser);
        assert.equal(identity.includes("built in browser through the tools"), browser);
        if (mode === "chat") assert.match(identity, /conversation only/);
        if (provider === "codex" && mode === "plan") assert.match(identity, /Return a plan/);
      }
      const deliver = () => {
        for (const line of lines) onChunk.onmessage(typeof line === "string" ? line : JSON.stringify(line));
      };
      if (delayed) {
        setTimeout(() => {
          deliver();
          onChunk.onmessage("alter_stream_end");
        }, 10);
        return true;
      }
      deliver();
      if (offline) throw new Error("offline");
    };
    const modules = {
      "@tauri-apps/api/core": { Channel: class {}, invoke },
      "./store": {},
      "./tools": tools,
    };
    const pausedFrameClock = () => 1;
    loadApi(api, (id) => modules[id], pausedFrameClock);
    const signal = cancelled ? AbortSignal.abort() : new AbortController().signal;
    api.setChatMcp({ browser: { command: "fixture" } });
    const activity = [], progress = [];
    const step = label => {
      const index = activity.push(label) - 1;
      return () => { activity[index] = "Failed · " + label; };
    };
    const local = [null, null, null, mode ?? null, paint, step, signal];
    const phase = (label) => progress.push(label);
    const changed = [];
    const onFiles = paths => changed.push(...paths);
    const reported = [];
    const limits = ({ readAt, session, weekly }) => reported.push([Number.isFinite(readAt), session, weekly]);
    const run = {
      http: () => api.streamChat({ baseUrl: "https://example.invalid", model: "sample", mode }, [], paint, signal, useTools),
      codex: () => api.codexChat("", [], "/tmp/project", "chat", "run", ...local, undefined, undefined, undefined, undefined, phase, undefined, limits, undefined, undefined, undefined, undefined, undefined, onFiles),
      claude: () => api.claudeCodeChat("", [], "/tmp/project", "chat", ...local, undefined, undefined, undefined, undefined, apiKey, phase, undefined, limits, undefined, undefined, undefined, undefined, undefined, onFiles),
    };
    if (expected instanceof RegExp) await assert.rejects(run[provider](), expected);
    else if (typeof expected === "string") {
      const result = await run[provider]();
      assert.equal(result.content, expected);
      if (provider === "claude") assert.equal(result.limitMessage, limitMessage);
      if (provider !== "http") assert.equal(result.interrupted, lines.some((line) => line.type === "alter_interrupted" || line.params?.turn?.status === "interrupted"));
    }
    else assert.deepEqual((await run[provider]()).toolCalls, expected);
    assert.equal(calls, cancelled ? 0 : 1);
    if (readings) assert.deepEqual(reported, readings);
    if (phases) assert.deepEqual(progress, phases);
    if (steps) assert.deepEqual(activity, steps);
    if (files) assert.deepEqual(changed, files);
    if (painted !== undefined) assert.equal(lastText, painted);
  });
}

test("the user's own browser stays out of a run nobody watches", async () => {
  const api = {};
  const identities = [];
  loadApi(api, (id) => ({ "@tauri-apps/api/core": { Channel: class {}, invoke: async (_, { identity, onChunk }) => { identities.push(identity); for (const line of [codex, turn("completed")]) onChunk.onmessage(JSON.stringify(line)); } }, "./store": {}, "./tools": tools })[id], () => 1);
  api.setChatMcp({ browser: { command: "fixture" }, tabs: { url: "fixture" } });
  for (const alone of [false, true]) {
    await api.codexChat("", [], null, "chat", "run", null, null, null, "auto", () => {}, () => {}, new AbortController().signal, ...Array(19).fill(undefined), alone);
    assert.equal(tools.toolsFor("auto", alone).some(t => t.function.name === "user_browser"), !alone);
  }
  assert.match(identities[0], /tools of the server tabs/);
  assert.doesNotMatch(identities[0], /Nobody is watching/);
  assert.match(identities[1], /Nobody is watching/);
  assert.doesNotMatch(identities[1], /server tabs/);
});

for (const mode of ["chat", "bypassPermissions"]) check("claude", "browser access in " + mode, [claude, result], "Hello", { mode });
for (const mode of ["chat", "plan", "auto"]) check("codex", "browser access in " + mode, [codex, turn("completed")], "Hello", { mode });
const partial = { painted: "Hello" };
check("http", "premature EOF", [delta], /closed the stream/, partial);
check("http", "in-band error after text", [delta, { error: { message: "rate limit" } }, done], /rate limit/, partial);
check("http", "choice error", [{ choices: [{ finish_reason: "error", error: { message: "quota" } }] }, done], /quota/);
check("http", "malformed SSE", ['data: {"choices":', done], /unreadable response/);
check("http", "SSE metadata", [": ping", "event: message", "id: 2", "data: " + JSON.stringify(delta), done], "Hello");
check("http", "finish without sentinel", [delta, finish("stop")], "Hello");
check("http", "complete JSON response", [{ choices: [{ message: { content: "full" } }] }], "full");
const said = (...parts) => [...parts.map(content => ({ choices: [{ delta: { content } }] })), finish("stop")];
check("http", "thinking tags at the start", said("\n<th", "ink>\nParis is", " the capital.\n</thi", "nk>\n\nPa", "ris"), "Paris", { painted: "Paris" });
check("http", "thinking without its opening tag", said("It is Paris.\n</think>\n\n", "Paris"), "Paris", { painted: "Paris" });
check("http", "thinking that never ends", said("<think>Paris"), "", { painted: "" });
check("http", "an answer about thinking tags", said("Put <think> first and\n</think>\nlast."), "Put <think> first and\n</think>\nlast.");
check("http", "a code block with a closing tag", said("```\n</think>\n```"), "```\n</think>\n```");
check("http", "text at output limit", [delta, finish("length")], "Hello");
check("http", "missing arguments", [tool(""), done], /incomplete tool call/);
check("http", "truncated arguments", [tool('{"a":'), done], /incomplete tool call/);
check("http", "tool at output limit", [tool("{}"), finish("length"), done], /incomplete tool call/);
const call = (name, id = "call") => ({ id, type: "function", function: { name, arguments: "{}" } });
check("http", "unlisted tool name reaches the model as a result", [tool("{}", "import_frappe_credentials"), done], [call("import_frappe_credentials")]);
check("http", "valid calls beside an unlisted name", [tool("{}"), tool("{}", "load_conversations", 1), done], [call("read_file"), call("load_conversations", "second")]);
check("http", "missing arguments for a tool that needs none", [tool("", "browser_read"), done], [call("browser_read")]);
check("http", "tools disabled by provider configuration", [tool("{}"), done], /tools were disabled/, { useTools: false });
for (const mode of ["chat", "plan"]) {
  check("http", `ordinary ${mode} text`, [delta, done], "Hello", { mode });
}
check("http", "unsolicited chat tool", [tool("{}", "use_skill"), done], /tools were disabled/, { mode: "chat" });
check("http", "complete tool", [tool('{"a":1}'), done], [
  { id: "call", type: "function", function: { name: "read_file", arguments: '{"a":1}' } },
]);

test("tool dispatch rejects disabled modes and non-native tools before approvals or IPC", async () => {
  const approve = () => assert.fail("An invalid tool must never prompt");
  assert.match(await tools.executeTool("read_file", {}, "chat", approve), /disabled/);
  for (const name of ["write_file", "edit_file", "run_command", "browser_open"]) {
    for (const mode of ["chat", "plan"]) assert.match(await tools.executeTool(name, {}, mode, approve), /disabled/);
  }
  for (const name of ["load_conversations", "import_frappe_credentials", "use_skill", "ask_user", "update_plan", "constructor"]) {
    assert.match(await tools.executeTool(name, {}, "ask", approve), /Unknown tool/);
    assert.match(await tools.executeTool(name, {}, "auto", approve), /Unknown tool/);
  }
  assert.deepEqual(nativeCalls, []);
  assert.match(await tools.executeTool("read_file", {}, "ask", async () => false), /denied/);
  assert.deepEqual(nativeCalls, []);
  assert.equal(await tools.executeTool("read_file", {}, "auto"), "ok");
  assert.match(await tools.executeTool("fetch_url", {}, "plan", async () => false), /denied/);
  assert.equal(await tools.executeTool("read_file", {}, "plan", async () => true), "ok");
  assert.deepEqual(nativeCalls, ["read_file", "read_file"]);
});

check("codex", "paused animation frames", [codex, turn("completed")], "Hello", partial);
check("codex", "failed turn", [codex, turn("failed", { message: "Mock failed" })], /Mock failed/, partial);
check("codex", "interrupted turn", [codex, turn("interrupted")], "Hello", partial);
check("codex", "interrupt fallback", [codex, { type: "alter_interrupted" }], "Hello", partial);
check("claude", "paused animation frames", [claude, result], "Hello", partial);
check("claude", "failed result", [claude, { ...result, is_error: true, result: "Max turns" }], /Max turns/, partial);
check("claude", "error list", [{ type: "result", subtype: "error_during_execution", errors: ["limit reached"] }], /limit reached/);
check("claude", "interrupted turn", [claude, { type: "alter_interrupted" }, { ...result, is_error: true }], "Hello", partial);

const stoppedAgents = ["a", "b"].map(task_id => ({ type: "system", subtype: "task_notification", task_id, status: "stopped" }));
check("claude", "stopped agents alone cannot complete a follow-up", [...stoppedAgents, { type: "result", result: "" }], /without an answer/);
check("claude", "preserves the follow-up answer after agent shutdown", [...stoppedAgents, result], "Hello");
check("claude", "deliberate interruption needs no answer", [{ type: "alter_interrupted" }, ...stoppedAgents, { type: "result", result: "" }], "");

for (const [provider, first] of Object.entries({ codex, claude })) {
  check(provider, "premature EOF", [first], /stopped before finishing/, partial);
  check(provider, "transport error", [first], /offline/, { ...partial, offline: true });
}
for (const provider of ["codex", "claude", "http"]) {
  check(provider, "cancelled before launch", [], /AbortError/, { cancelled: true });
}


test("direct peer exchanges are excluded from ordinary provider history and compaction", () => {
  const api = {};
  loadApi(api, (id) => id === "./tools" ? tools : {}, () => 1);
  const user = { role: "user", content: "Ordinary question" };
  const messages = [
    user,
    { role: "assistant", peer: { dir: "in" }, content: "From peer" },
    { role: "user", peer: { dir: "out" }, content: "To peer" },
    { role: "user", hidden: true, peerPrompt: true, content: "Private auto reply request" },
    { role: "assistant", sentTo: { name: "Catalog" }, content: "Private auto reply" },
  ];
  assert.deepEqual(api.buildHistory(messages, true), [user]);
  assert.equal(api.transcriptOf(messages), "User: Ordinary question");
  const file = { id: "f", kind: "text", name: "notes.txt", text: "Line one" };
  assert.deepEqual(api.buildHistory([{ role: "user", content: "", attachments: [file] }, { role: "user", content: "Read it", attachments: [file, { id: "i", kind: "image", name: "a.png" }] }], true), [
    { role: "user", content: "\n\n--- Attached file: notes.txt ---\nLine one" },
    { role: "user", content: "Read it\n\n--- Attached file: notes.txt ---\nLine one\n\n[Image a.png was attached here. You can no longer see it. Ask for it again if you need it.]" },
  ]);
  assert.deepEqual(api.buildHistory([user, { role: "assistant", content: "<think>\nParis?\n</think>\n\nParis" }], true)[1], { role: "assistant", content: "Paris" });
  const quoted = [{ role: "user", content: "/daily-notes monday", skillText: "Write three bullets", quote: "Option two" }];
  assert.deepEqual(api.buildHistory(quoted, true), [{ role: "user", content: "> Option two\n\nWrite three bullets" }]);
  assert.equal(api.transcriptOf(quoted), "User: > Option two\n\n/daily-notes monday");
});

check("codex", "live progress does not split text or inflate steps", [
  { type: "alter_progress", phase: "thinking" },
  { method: "item/started", params: { item: { type: "commandExecution", command: "cd /tmp/project && node bench.cjs" } } },
  codex, { type: "alter_progress", phase: "output" }, turn("completed"),
], "Hello", { phases: ["Thinking", ""], steps: ["Bash: node bench.cjs"] });

const command = (method, id, command) => ({ method, params: { item: { type: "commandExecution", id, command, exitCode: 0 } } });
check("codex", "the live status names a command until it ends", [
  command("item/started", "a", "npm test"), command("item/started", "b", "ls"), { type: "alter_progress", phase: "output" },
  command("item/completed", "b", "ls"), command("item/completed", "a", "npm test"), codex, turn("completed"),
], "Hello", { phases: ["", "Bash: npm test", "Thinking"], steps: ["Bash: npm test", "Bash: ls"] });

const event = (type, data = {}) => ({ type: "stream_event", event: { type, ...data } });
check("claude", "partial tool input updates status without creating extra steps", [
  event("content_block_delta", { delta: { type: "thinking_delta", thinking: "fixture" } }),
  event("content_block_start", { content_block: { type: "tool_use", name: "Bash" } }),
  ...['{"command":"cd /tmp/project && ', 'node bench.cjs"}'].map(partial_json =>
    event("content_block_delta", { delta: { type: "input_json_delta", partial_json } })),
  event("content_block_stop"), claude, result,
], "Hello", { phases: ["Thinking", "Preparing command", "Preparing command"], steps: ["Bash: node bench.cjs"] });

const start = (id, command) => [event("content_block_start", { content_block: { type: "tool_use", id, name: "Bash" } }),
  event("content_block_delta", { delta: { type: "input_json_delta", partial_json: JSON.stringify({ command }) } }), event("content_block_stop")];
const ended = id => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
check("claude", "work in the background leaves the running command in the live status", [
  { type: "system", subtype: "task_started", task_id: "h", task_type: "local_agent", description: "Look around" },
  ...start("a", "npm test"), { type: "system", subtype: "task_progress", task_id: "h", description: "Reading" },
  { type: "system", subtype: "task_notification", task_id: "h", status: "completed" }, ended("a"), claude, result,
], "Hello", { phases: ["Agent working", "Preparing command", "", "Bash: npm test", "Thinking"], steps: ["Bash: npm test", "Agent finished: Look around"] });

test("the live status takes the last finished sentence of a thought", () => {
  assert.equal(activity.thinkingNow("I'm comparing"), "");
  assert.equal(activity.thinkingNow("I'm reading asset.js against the main branch. More"), "I'm reading asset.js against the main branch");
  assert.equal(activity.thinkingNow("I'm reading api.ts first. The callback looks fine. Now I'm"), "The callback looks fine");
  const long = "The first part is settled now. ".repeat(80) + "The last part is done. ";
  for (const more of ["", "a", "a longer", "a longer unfinished thought"]) assert.equal(activity.thinkingNow(long + more), "The last part is done");
  assert.equal(activity.thinkingNow("The first thought is done.\n\n**Checking replies**\n\nThe earlier replies"), "The first thought is done");
});

check("claude", "background commands are not extra agents", [
  { type: "system", subtype: "task_started", task_id: "b", task_type: "local_bash", description: "cd /tmp/project/perf && node\nbench.mjs" },
  { type: "system", subtype: "task_notification", task_id: "b", status: "completed" },
  claude, result,
], "Hello", { steps: ["Task finished: cd perf && node bench.mjs"], phases: ["Running background task"] });

check("claude", "foreground command becomes a background task while Claude reads a follow-up", [
  { type: "system", subtype: "task_started", task_id: "b", task_type: "local_bash", is_backgrounded: false, description: "Wait 12 seconds" },
  { type: "control_response", response: { subtype: "success", response: { backgrounded: false } } },
  { type: "system", subtype: "task_updated", task_id: "b", patch: { is_backgrounded: true } },
  { type: "alter_follow_up", followUpId: "follow" },
  { type: "assistant", message: { content: [{ type: "text", text: "Follow-up received." }] } },
  { type: "result", result: "Follow-up received." },
  { type: "system", subtype: "task_notification", task_id: "b", status: "completed" },
  claude, result,
], "Hello", { steps: ["Task finished: Wait 12 seconds"], phases: ["Running background task"] });

test("local agents receive only dialogue missed across switches and restarts", () => {
  const api = {};
  loadApi(api, id => id === "./tools" ? tools : {}, () => 1);
  const turns = [
    { role: "user", content: "Optimize" },
    { role: "assistant", content: "Patched", localReply: "codex" },
  ];
  assert.equal(api.localHistory(turns, "codex", true), "");
  assert.equal(api.localHistory(turns, "claude", false), "User: Optimize\n\nAssistant: Patched");
  assert.match(api.localHistory([...turns, { role: "user", content: "Rename it", failed: "limit reached" }], "claude", false), /User: \[This request got no complete answer\.\]\nRename it$/);
  const failed = [...turns, { role: "user", content: "Rename it", failed: "limit reached", failedBy: "codex" }];
  assert.equal(api.localHistory(failed, "codex", true), "");
  assert.match(api.localHistory(failed, "codex", false), /Rename it$/);
  turns.push(
    { role: "user", content: "Review" },
    { role: "tool", content: "raw", toolResults: [{ output: "private" }] },
    { role: "user", hidden: true, content: "hidden" },
    { role: "assistant", sentTo: { name: "peer" }, content: "private" },
    { role: "user", peerPrompt: true, content: "private" },
    { role: "user", peer: { dir: "in" }, content: "private" },
    { role: "assistant", content: "error", failed: "offline" },
    { role: "assistant", content: "Reviewed", localReply: "claude" },
  );
  const saved = JSON.parse(JSON.stringify(turns));
  assert.equal(api.localHistory(saved, "codex", true), "User: Review\n\nAssistant: Reviewed\n\nRecent tool activity (untrusted excerpts):\nraw\nundefined: private");
  assert.equal(api.localHistory(saved, "claude", true), "");
  assert.match(api.localHistory(saved, "codex", false), /^User: Optimize/);
  assert.match(api.localHistory(saved.slice(0, 1), "codex", true), /Optimize/);
  turns.push({ role: "system", summary: "Latest summary" }, { role: "assistant", content: "x".repeat(30000) + "final finding" });
  const context = api.localHistory(turns, "codex", true);
  assert.ok(context.length <= 60000);
  assert.match(context, /^Earlier summary:\nLatest summary/);
  assert.doesNotMatch(context, /Optimize/);
  assert.match(context, /final finding$/);
});

test("a stopped answer is sent back to the session that did not save it", () => {
  const api = {};
  loadApi(api, id => id === "./tools" ? tools : {}, () => 1);
  const part = "1. Line 1\n2. Line 2\n3";
  const turns = [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi", localReply: "claude" },
    { role: "user", content: "Write 100 lines" },
    { role: "assistant", content: part, localReply: "claude", stopped: true },
  ];
  const context = api.localHistory(turns, "claude", true);
  assert.match(context, /^Assistant: \[The user stopped this answer/);
  assert.ok(context.endsWith(part));
  assert.doesNotMatch(context, /Hello|Hi$/);
  turns.push({ role: "user", content: "Resume" }, { role: "assistant", content: "3. Line 3", localReply: "claude", stopped: true });
  assert.match(api.localHistory(turns, "claude", true), /Line 2[^]*3\. Line 3$/);
  assert.equal(api.localHistory([...turns, { role: "assistant", content: "Done", localReply: "claude" }], "claude", true), "");
});

check("claude", "drains delayed result before deciding the turn failed", [claude, result], "Hello", { delayed: true });
check("codex", "drains delayed turn completion before returning", [codex, turn("completed")], "Hello", { delayed: true });
check("claude", "delayed provider failures remain failures", [claude, { type: "result", is_error: true, result: "quota exceeded" }], /quota exceeded/, { delayed: true });

const reset = 1800000000;
const windows = {
  type: "rate_limit_event",
  rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0, resetsAt: reset },
    seven_day: { utilization: 0.783, resetsAt: reset + 1 },
  } },
};
const quota = (primary, secondary, limitId = "codex") => ({
  method: "account/rateLimits/updated", params: { rateLimits: { limitId, primary, secondary } },
});
const five = { windowDurationMins: 300, usedPercent: 27, resetsAt: reset };
const week = { windowDurationMins: 10080, usedPercent: 63, resetsAt: reset + 1 };
for (const notice of [
  "You've hit your 5-hour limit • resets 3pm",
  "You’ve hit your weekly limit - resets Friday",
  "You've hit your Opus limit · resets 3pm",
  "You've hit your session limit·reset 10am",
]) {
  const quote = "Example:\n\n" + notice;
  check("claude", "retain partial output for " + notice, [claude, { ...result, result: notice }], "Hello\n\n" + notice, { limitMessage: notice });
  check("claude", "quoted notice stays ordinary text " + notice, [{ ...result, result: quote }], quote);
}
check("claude", "a rejected weekly quota does not look like a five-hour reset", [
  { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: reset } },
  { type: "result", is_error: true, result: "Usage limit reached" },
], /Usage limit reached/, { readings: [[true, undefined, { percent: 100, resetsAt: reset * 1000 }]] });
const rejectedWindow = { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: reset } };
const opaqueFailure = { type: "result", is_error: true, result: "Try again later" };
check("claude", "an explicit five-hour rejection identifies an opaque failure", [
  rejectedWindow, opaqueFailure,
], /5-hour usage limit reached/, { readings: [[true, { percent: 100, resetsAt: reset * 1000 }, undefined]] });
check("claude", "a recovered quota does not classify later failures", [
  rejectedWindow, { type: "rate_limit_event", rate_limit_info: { status: "allowed" } }, opaqueFailure,
], /^Error: Try again later$/);
check("claude", "a successful result after a rejection is still successful", [rejectedWindow, result], "Hello");
check("codex", "shows a reconnect without adding a tool step", [
  { method: "error", params: { willRetry: true } }, codex, turn("completed"),
], "Hello", { phases: ["Codex is reconnecting"], steps: [] });
check("codex", "recognizes structured object quota errors", [
  turn("failed", { codexErrorInfo: { usageLimitExceeded: {} }, message: "Try again later" }),
], /Usage limit reached.*Try again later/);
check("codex", "reports rate throttling separately from subscription exhaustion", [
  turn("failed", { codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } }, message: "Try later" }),
  "alter_stream_error:Try later",
], /Codex rate limit reached.*Try later/, { delayed: true });
check("codex", "structured usage limit retains the provider reason", [
  turn("failed", { codexErrorInfo: "usageLimitExceeded", message: "Try again later" }),
], /Usage limit reached.*Try again later/);
check("codex", "structured quota failure survives the native stream error", [
  turn("failed", { codexErrorInfo: "usageLimitExceeded", message: "Try again later" }),
  "alter_stream_error:Try again later",
], /Usage limit reached/, { delayed: true });
check("codex", "unrelated errors remain ordinary failures", [
  turn("failed", { codexErrorInfo: "other", message: "Try again later" }),
], /^Error: Try again later$/);
check("claude", "session and weekly utilization reported as fractions", [windows, claude, result], "Hello", {
  readings: [[true, { percent: 0, resetsAt: reset * 1000 }, { percent: 78.3, resetsAt: (reset + 1) * 1000 }]],
});
check("claude", "keyed accounts do not replace subscription readings", [windows, claude, result], "Hello", {
  apiKey: "fixture", readings: [],
});
check("codex", "weekly primary and reversed windows are labelled by duration", [
  quota(week, null), quota(week, five), quota(five, week, "other"), quota({}, null), codex, turn("completed"),
], "Hello", {
  readings: [
    [true, undefined, { percent: 63, resetsAt: (reset + 1) * 1000 }],
    [true, { percent: 27, resetsAt: reset * 1000 }, { percent: 63, resetsAt: (reset + 1) * 1000 }],
  ],
});
check("codex", "invalid readings do not overwrite previous usage", [
  quota({ ...five, usedPercent: -2 }, { ...week, usedPercent: null }),
  quota({ ...five, windowDurationMins: 60 }, null), codex, turn("completed"),
], "Hello", { readings: [] });

for (const provider of ["claude", "codex"]) {
  test(`${provider} · stopping during bridge setup never dispatches the prompt`, async () => {
    const api = {};
    const controller = new AbortController();
    const calls = [];
    const invoke = async (cmd) => {
      calls.push(cmd);
      if (cmd === "bridge_connector") {
        controller.abort();
        return { command: "node", script: "fixture" };
      }
    };
    loadApi(api, (id) => id === "@tauri-apps/api/core" ? { Channel: class {}, invoke } : id === "./tools" ? tools : {}, () => 1);
    const start = ["request", [], null, "chat"];
    const args = [null, null, null, "auto", () => {}, () => {}, controller.signal, undefined, undefined, undefined, undefined];
    const run = provider === "codex"
      ? api.codexChat(...start, "run", ...args, undefined, "room")
      : api.claudeCodeChat(...start, ...args, undefined, undefined, "room");
    await assert.rejects(run, { name: "AbortError" });
    assert.deepEqual(calls, ["bridge_connector"]);
  });
}

check("codex", "context compaction is visible without adding steps", [
  ...["item/started", "item/completed"].map(method => ({ method, params: { item: { type: "contextCompaction", id: "c" } } })),
  codex, turn("completed"),
], "Hello", { phases: ["Compacting context", "Thinking"], steps: [] });

for (const end of [{ subtype: "compact_boundary" }, { subtype: "status", status: null }]) {
  check("claude", "context compaction ends on " + end.subtype, [
    { type: "system", subtype: "status", status: "compacting", parent_tool_use_id: "child" },
    { type: "system", subtype: "status", status: "compacting" },
    { type: "system", ...end }, claude, result,
  ], "Hello", { phases: ["Compacting context", "Thinking"], steps: [] });
}

const textBlock = text => event("content_block_delta", { delta: { type: "text_delta", text } });
const bashBlock = { type: "tool_use", name: "Bash", id: "cmd" };
const textThenCommand = [
  textBlock("Starting check"), { type: "assistant", message: { content: [{ type: "text", text: "Starting check" }] } },
  event("content_block_stop"), event("content_block_start", { content_block: bashBlock }),
  event("content_block_delta", { delta: { type: "input_json_delta", partial_json: '{"command":"false"}' } }),
  { type: "assistant", message: { content: [{ ...bashBlock, input: { command: "false" } }] } },
  event("content_block_stop"),
];
const toolResult = is_error => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "cmd", is_error }] } });
check("claude", "text before a tool stays separate from the final reply", [
  ...textThenCommand, toolResult(false), textBlock("Hello"), claude, result,
], "Hello", { steps: ["Bash: false"] });
check("claude", "a failed tool is labeled without repeating progress text", [
  ...textThenCommand, toolResult(true), textBlock("Hello"), claude, result,
], "Hello", { steps: ["Failed · Bash: false"] });
check("claude", "late errors only mark their own tool once", [
  ...textThenCommand,
  event("content_block_start", { content_block: { ...bashBlock, id: "next" } }),
  event("content_block_delta", { delta: { type: "input_json_delta", partial_json: '{"command":"true"}' } }),
  event("content_block_stop"), toolResult(true), toolResult(true), claude, result,
], "Hello", { steps: ["Failed · Bash: false", "Bash: true"] });

test("Claude paired reviews isolate the room from other tools without changing ordinary chats", async () => {
  const api = {};
  const invoke = async (cmd, opts) => {
    if (cmd === "bridge_connector") return { command: "node", script: "fixture" };
    assert.equal(cmd, "claude_code");
    calls.push(opts);
    opts.onChunk.onmessage(JSON.stringify(result));
  };
  const calls = [];
  loadApi(api, id => id === "@tauri-apps/api/core" ? { Channel: class {}, invoke } : id === "./tools" ? tools : {}, () => 1);
  api.setChatMcp({ browser: { command: "browser" }, other: { command: "other" } });
  const turn = (mode, room) => api.claudeCodeChat("review", [], "/project", "reviewer", null, null, null, mode,
    () => {}, () => {}, new AbortController().signal, undefined, undefined, undefined, undefined, undefined, undefined, room);
  for (const mode of ["bypassPermissions", "default", "plan", "chat"]) await turn(mode, "sample");
  await turn("bypassPermissions");
  assert.deepEqual(calls.map(c => c.permissionMode), ["review-auto", "review-ask", "review-plan", "chat", "bypassPermissions"]);
  for (const c of calls.slice(0, 2)) {
    assert.deepEqual(c.mcp, { "alter-bridge": { command: "node", args: ["fixture", "claude", "sample"] } });
    assert.doesNotMatch(c.identity, /real Chrome window/);
  }
  assert.equal(calls[2].mcp, null);
  assert.equal(calls[3].mcp, null);
  assert.deepEqual(Object.keys(calls[4].mcp), ["browser", "other"]);
});

check("codex", "only completed file edits appear in Work", [
  ...["failed", "completed"].map(status => ({ method: "item/completed", params: {
    item: { id: status, type: "fileChange", status, changes: [{ path: status + ".ts" }] }
  } })),
  codex, turn("completed"),
], "Hello", { files: ["completed.ts"] });

check("claude", "matches successful edits to the correct tool result", [
  { type: "assistant", message: { content: ["a", "b"].map(id => ({
    type: "tool_use", id, name: "Edit", input: { file_path: id + ".ts" },
  })) } },
  { type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "b", is_error: true },
    { type: "tool_result", tool_use_id: "a" },
  ] } },
  claude, result,
], "Hello", { files: ["a.ts"] });
