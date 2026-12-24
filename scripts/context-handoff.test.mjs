import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/api.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
});
const load = new Function("exports", "require", "requestAnimationFrame", outputText);

function provider(events = []) {
  const api = {};
  const core = {
    Channel: class {},
    invoke: async (_, { onChunk }) => {
      for (const event of events) onChunk.onmessage(JSON.stringify(event));
      return false;
    },
  };
  load(api, name => name === "@tauri-apps/api/core" ? core : {}, () => 1);
  return api;
}

const { localTurnContext, localHistory, localUsage } = provider();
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

test("Codex records current usage and window for the matching thread only", async () => {
  const reading = (threadId, totalTokens) => ({
    method: "thread/tokenUsage/updated", params: { threadId, tokenUsage: {
      last: { totalTokens }, total: { totalTokens: 900000 }, modelContextWindow: 180000,
    } },
  });
  const result = await provider([
    reading("session", 123456), reading("other", 999),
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
      { ...user("migration private"), failed: "offline" },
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
