import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

globalThis.document = { hidden: false };
const source = readFileSync(new URL("../src/lib/api.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
});
const load = new Function("exports", "require", "requestAnimationFrame", outputText);
const scope = {};
new Function("exports", "require", ts.transpileModule(readFileSync(new URL("../src/lib/connectorScope.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(scope, () => ({ connectorKey: name => name.toLowerCase() }));

function provider(events = []) {
  const api = {};
  const core = {
    Channel: class {},
    invoke: async (_, { onChunk }) => {
      for (const event of events) onChunk.onmessage(JSON.stringify(event));
      return false;
    },
  };
  load(api, name => name === "@tauri-apps/api/core" ? core : name === "./connectorScope" ? scope : {}, () => 1);
  return api;
}

const { localTurnContext, localHistory, localUsage, taskState, withoutTaskState, buildHistory, searchChat, splitFacts, keepFacts } = provider();
const user = content => ({ role: "user", content });
const assistant = content => ({ role: "assistant", content });
const start = ["Inspect", [], null, "id"];
const args = ["session", null, null, null, () => {}, () => {}, new AbortController().signal];

test("a rare search term brings back the matching passage from a long, older answer", () => {
  const history = [user("Original goal"),
    assistant("🟢".repeat(2000) + "cabernet results: 32 tests passed" + "🟢".repeat(2000)),
    ...Array.from({ length: 35 }, () => assistant("Other results " + "a".repeat(400))),
    user("What happened?"), assistant("Latest findings")];
  const summary = localHistory(history, "claude", false, 9000, "Show the cabernet results.");
  assert.match(summary, /Assistant: … .*cabernet results: 32 tests passed/);
  assert.ok(Buffer.byteLength(summary) <= 9000);
  assert.doesNotMatch(summary, /�/);
});

test("Claude uses the latest parent message with cache tokens, not the bill for the entire turn", async () => {
  const result = await provider([
    { type: "assistant", message: { model: "opus", usage: { input_tokens: 50 } } },
    { type: "assistant", message: { model: "opus", usage: {
      input_tokens: 2500, cache_read_input_tokens: 40000, cache_creation_input_tokens: 7500, output_tokens: 500,
    } } },
    { type: "assistant", parent_tool_use_id: "sub", message: { model: "other", usage: { input_tokens: 2 } } },
    { type: "result", result: "Answer", modelUsage: { opus: { contextWindow: 200000 } }, usage: { input_tokens: 190000 } },
  ]).claudeCodeChat(...start, ...args);
  assert.equal(result.tokens, 50500);
  assert.equal(result.capacity, 200000);
});

test("Claude reports the size left after /compact and accepts its empty answer", async () => {
  const result = await provider([
    { type: "system", subtype: "status", status: "compacting" },
    { type: "system", subtype: "status", status: null },
    { type: "system", subtype: "compact_boundary", compact_metadata: { pre_tokens: 45194, post_tokens: 15881 } },
    { type: "result", subtype: "success", result: "", session_id: "session", usage: { input_tokens: 0, output_tokens: 0 } },
  ]).claudeCodeChat("/compact", ...start.slice(1), ...args);
  assert.equal(result.content, "");
  assert.equal(result.tokens, 15881);
});

test("Codex records current usage and window for the matching thread only", async () => {
  const reading = (threadId, totalTokens) => ({
    method: "thread/tokenUsage/updated", params: { threadId, tokenUsage: {
      last: { totalTokens }, total: { totalTokens: 900000 }, modelContextWindow: 180000,
    } },
  });
  const result = await provider([
    reading("session", 123456), reading("other", 999),
    { method: "item/agentMessage/delta", params: { itemId: "answer", delta: "Answer" } },
    { method: "turn/completed", params: { turn: { status: "completed" } } },
  ]).codexChat(...start, "run", ...args);
  assert.equal(result.tokens, 123456);
  assert.equal(result.capacity, 180000);
});

for (const agent of ["codex", "claude"]) {
  test(`${agent} keeps a nearly full session and sends only what it missed`, () => {
    const history = [user("Goal"), {
      ...assistant("Progress"), localReply: agent, localUsage: localUsage("A", "current", 99000, 100000),
    }, user("New goal")];
    const next = (session, prompt) => localTurnContext(history, agent, session, "current", prompt, 1);
    assert.equal(next("A", "Follow up"), "User: New goal");
    assert.equal(next("A", "x".repeat(60000)), "User: New goal");
    assert.equal(next(null, "Follow up"), "User: Goal\n\nAssistant: Progress\n\nUser: New goal");
    assert.equal(localUsage("A", "current", 79000, undefined), undefined);
    assert.equal(localUsage("A", "current", 110000, 100000), undefined);
  });

  test(`${agent} preserves goals, relevant history, latest request and tool outcomes within a UTF-8 budget`, () => {
    const history = [
      user("Keep it read only."),
      assistant("✅".repeat(5000)),
      user("The migration branch is marigold."),
      ...Array.from({length: 80}, () => assistant("राम".repeat(100))),
      { ...user("migration private"), hidden: true, summary: "private summary" },
      { ...assistant("migration private"), peerPrompt: true },
      { ...user("migration private"), peer: { dir: "in" } },
      { ...user("migration on staging"), failed: "offline" },
      { ...user("Run the checks."), attachments: [{text: "private attachment"}] },
      { role: "tool", content: "test", toolResults: [{ name: "run_command", output: "🔍".repeat(5000) + "42 passed" }] },
      assistant("Final report"),
    ];
    const result = localHistory(history, agent, false, 8000, "Which migration branch?");
    assert.ok(Buffer.byteLength(result) <= 8000);
    assert.match(result, /^User: Keep it read only/);
    assert.match(result, /User: The migration branch is marigold/);
    assert.match(result, /messages omitted/);
    assert.match(result, /User: Run the checks/);
    assert.match(result, /Assistant: Final report/);
    assert.match(result, /42 passed/);
    assert.doesNotMatch(result, /private|�/);
  });
}

const planCall = items => ({ role: "tool", content: "Plan", tool_calls: [{ id: "p", type: "function", function: { name: "update_plan", arguments: JSON.stringify({ items }) } }] });

test("the note after a compaction names the request, open steps and waiting messages once", () => {
  const chat = {
    messages: [{ ...user("private"), hidden: true }, user("Rename the files. Never delete."), assistant("On it"),
      planCall([{ text: "alpha", status: "done" }, { text: "beta", status: "in_progress" }]), user("Go on"), assistant("Working")],
    followUps: [{ text: "Steered", runId: "r" }, { text: "Unsure", runId: "r", uncertain: true }],
    queue: [{ text: "Then run tests" }, { text: "fix ci", autoFixPr: "a#1" }],
  };
  const note = taskState(chat);
  for (const part of [/Original request: Rename the files\. Never delete\./, /Latest request: Go on/, /- in progress: beta/, /- Steered\n- Then run tests$/])
    assert.match(note, part);
  assert.doesNotMatch(note, /private|alpha|Unsure|fix ci/);
  assert.doesNotMatch(taskState(chat, "claude"), /beta/);
  assert.doesNotMatch(taskState(chat, "codex"), /Rename/);
  assert.equal(taskState({ messages: [user("Goal")] }, "codex"), "");
  assert.doesNotMatch(taskState(chat, "codex"), /beta/);
  const planned = { ...chat, codexThreadId: "t", codexPlan: { thread: "t", items: [{ text: "gamma", status: "done" }, { text: "delta", status: "pending" }] } };
  assert.match(taskState(planned, "codex"), /last plan:\n- pending: delta\n/);
  assert.doesNotMatch(taskState(planned, "codex"), /beta|gamma/);
  assert.doesNotMatch(taskState({ ...planned, codexThreadId: "new" }, "codex"), /delta/);
  const corrected = [user("Build the export page"), assistant("Done"), user("Add CSV export"), { ...user("Stop CSV, make it XLSX"), followUpId: "f" }, assistant("")];
  assert.match(taskState({ messages: corrected, activeRun: { id: "r", start: 2 } }, "claude"), /Latest request: Stop CSV, make it XLSX$/);
  const long = { messages: [user("x".repeat(9000)), user("Use tabs"), user("w".repeat(30000)), user("y".repeat(9000))], queue: Array.from({ length: 30 }, () => ({ text: "z".repeat(900) })) };
  assert.ok(taskState(long, "claude").length < 6000);
  assert.ok(taskState(long).length < 40000);
  assert.ok(taskState(long, undefined, 4000).length < 11000);
  assert.match(taskState(long), /x{3900}[^]*- Use tabs[^]*y{3900}/);
  const compacted = [...chat.messages, { ...assistant("Summary"), summary: "Summary\n\n" + note }];
  assert.equal(buildHistory(compacted, true)[0].content.split("Original request:").length, 2);
  assert.equal(withoutTaskState(compacted).at(-1).summary, "Summary");
});

const step = (output, command = "make") => ({ role: "tool", content: command,
  tool_calls: [{ id: "a", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command }) } }],
  toolResults: [{ id: "a", name: "run_command", output }] });

test("search_chat shows a changed value even when the old one fills a log", () => {
  const log = Array.from({ length: 40 }, (_, i) => `10:${i} signer listening port=4231`).join("\n");
  const found = searchChat([user("Go"), step(log), step("old address in use, signer bound to 127.0.0.1:7277"), user("Which signer port now?")], "signer listening port");
  assert.match(found, /port=4231\n.*7277/);
  assert.match(found, /39 similar lines/);
  assert.doesNotMatch(found, /Which signer/);
});

test("search_chat shows each different value of similar lines", () => {
  const ask = (query, ...outputs) => searchChat([user("Go"), ...outputs.map(o => step(o)), user("?")], query);
  assert.match(ask("first p95 latency", "p95 latency: 812 ms", "CREATE INDEX", "p95 latency: 341 ms"), /step 1.* 812 ms\n.*step 3.* 341 ms/);
  assert.match(ask("node port", "node1 port 8101\nnode2 port 8207\nnode3 port 8333"), /8101\n.*8207\n.*8333/);
});

test("the exact facts of a summary are read from any form of the heading", () => {
  for (const heading of ["Exact facts:", "**Exact facts:**", "- **Exact facts:**", "### 5. Exact facts", "## Exact facts (new):"])
    assert.deepEqual(splitFacts(`- goal\n\n${heading}\n- port 1\n- id 2`), { prose: "- goal", facts: ["port 1", "id 2"] }, heading);
  assert.deepEqual(splitFacts("- goal\n\n**Exact facts:** port 1, id 2"), { prose: "- goal", facts: ["port 1, id 2"] });
  assert.deepEqual(splitFacts("## Goal\n- x\n\n## Exact facts\n- port 1\n\n### Ids\n- id 2\n\n## Pending work\n- deploy"),
    { prose: "## Goal\n- x\n\n## Pending work\n- deploy", facts: ["port 1", "### Ids", "id 2"] });
  assert.deepEqual(splitFacts("- Exact facts from earlier are kept.\n- Next action: deploy\n\nExact facts:\n- none new"),
    { prose: "- Exact facts from earlier are kept.\n- Next action: deploy", facts: [] });
  assert.deepEqual(splitFacts("### Goal\n- x\n\n**Exact facts:**\n### Ports\n- port 1"), { prose: "### Goal\n- x", facts: ["### Ports", "port 1"] });
});

test("search_chat reads attached files, quotes, long lines and other scripts", () => {
  const notes = { ...user("Read my notes"), quote: "The queue is called amber-7", attachments: [{ id: "n", kind: "text", name: "notes.txt", text: "Staging port is 8123" }] };
  const ask = query => searchChat([notes, user("Go on")], query);
  assert.match(ask("staging port"), /notes\.txt\] Staging port is 8123/);
  assert.match(ask("queue called"), /amber-7/);
  const services = Array.from({ length: 150 }, (_, i) => ({ name: i === 120 ? "payments" : `service-${i}`, port: 9000 + i }));
  assert.match(searchChat([user("Go"), step(JSON.stringify(services))], "payments service port"), /"payments","port":9120/);
  assert.match(searchChat([user("Go"), step("लॉगिन सेवा का पोर्ट 8123 है")], "लॉगिन पोर्ट"), /8123/);
  assert.match(searchChat([user("Go"), step("登录服务的端口是 8123")], "登录服务端口"), /8123/);
});

test("facts without room in one summary are shown again in the next one", () => {
  const facts = ["port 8123", "id 77"];
  const tight = { ...assistant(""), summary: "Goal", facts, factsRoom: -10 };
  assert.doesNotMatch(buildHistory([tight], true)[0].content, /8123|77/);
  assert.match(buildHistory([{ ...assistant(""), summary: "Goal", facts: keepFacts(["pid 9"], [tight]) }], true)[0].content, /- port 8123\n- id 77\n- pid 9/);
});

test("facts with the same words in another order are both kept, a repeated one is not", () => {
  const facts = ["worker is 10.0.0.1", "worker is 10.0.1.0", "port 80"];
  assert.deepEqual(keepFacts(["port 80 is for web"], [{ ...assistant(""), summary: "Goal", facts }]), [...facts.slice(0, 2), "port 80 is for web"]);
  const both = ["API timeout: 30 s", "API upload timeout: 30 s", "drift is -14 EUR", "drift is 14 EUR"];
  assert.deepEqual(keepFacts(both, []), both);
});
