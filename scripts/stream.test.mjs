import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/api.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
});
const loadApi = new Function("exports", "require", "requestAnimationFrame", outputText);
const done = "data: [DONE]";
const delta = { choices: [{ delta: { content: "Hello" } }] };
const finish = (finish_reason) => ({ choices: [{ finish_reason }] });
const tool = (args) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id: "call", function: { name: "read_file", arguments: args } }] } }],
});
const codex = { method: "item/agentMessage/delta", params: { itemId: "m", delta: "Hello" } };
const turn = (status, error) => ({ method: "turn/completed", params: { turn: { status, error } } });
const claude = { type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } };
const result = { type: "result", result: "Hello" };

function check(provider, name, lines, expected, { painted, offline, cancelled } = {}) {
  test(`${provider} · ${name}`, { timeout: 2000 }, async () => {
    const api = {};
    let lastText = "";
    let calls = 0;
    const paint = (text) => { lastText = text; };
    const invoke = async (cmd, { onChunk }) => {
      calls++;
      assert.equal(cmd, { http: "stream_chat", codex: "codex_chat", claude: "claude_code" }[provider]);
      for (const line of lines) onChunk.onmessage(typeof line === "string" ? line : JSON.stringify(line));
      if (offline) throw new Error("offline");
    };
    const modules = {
      "@tauri-apps/api/core": { Channel: class {}, invoke },
      "./store": {},
      "./tools": { TOOL_DEFINITIONS: [] },
    };
    const pausedFrameClock = () => 1;
    loadApi(api, (id) => modules[id], pausedFrameClock);
    const signal = cancelled ? AbortSignal.abort() : new AbortController().signal;
    const local = [null, null, null, null, paint, () => {}, signal];
    const run = {
      http: () => api.streamChat({ baseUrl: "https://example.invalid", model: "sample" }, [], paint, signal),
      codex: () => api.codexChat("", [], null, "chat", "run", ...local),
      claude: () => api.claudeCodeChat("", [], null, "chat", ...local),
    };
    if (expected instanceof RegExp) await assert.rejects(run[provider](), expected);
    else if (typeof expected === "string") assert.equal((await run[provider]()).content, expected);
    else assert.deepEqual((await run[provider]()).toolCalls, expected);
    assert.equal(calls, cancelled ? 0 : 1);
    if (painted !== undefined) assert.equal(lastText, painted);
  });
}

const partial = { painted: "Hello" };
check("http", "premature EOF", [delta], /closed the stream/, partial);
check("http", "in-band error after text", [delta, { error: { message: "rate limit" } }, done], /rate limit/, partial);
check("http", "choice error", [{ choices: [{ finish_reason: "error", error: { message: "quota" } }] }, done], /quota/);
check("http", "malformed SSE", ['data: {"choices":', done], /unreadable response/);
check("http", "SSE metadata", [": ping", "event: message", "id: 2", "data: " + JSON.stringify(delta), done], "Hello");
check("http", "finish without sentinel", [delta, finish("stop")], "Hello");
check("http", "complete JSON response", [{ choices: [{ message: { content: "full" } }] }], "full");
check("http", "text at output limit", [delta, finish("length")], "Hello");
check("http", "missing arguments", [tool(""), done], /incomplete tool call/);
check("http", "truncated arguments", [tool('{"a":'), done], /incomplete tool call/);
check("http", "tool at output limit", [tool("{}"), finish("length"), done], /incomplete tool call/);
check("http", "complete tool", [tool('{"a":1}'), done], [
  { id: "call", type: "function", function: { name: "read_file", arguments: '{"a":1}' } },
]);

check("codex", "paused animation frames", [codex, turn("completed")], "Hello", partial);
check("codex", "failed turn", [codex, turn("failed", { message: "Mock failed" })], /Mock failed/, partial);
check("codex", "interrupted turn", [codex, turn("interrupted")], "Hello", partial);
check("codex", "interrupt fallback", [codex, { type: "alter_interrupted" }], "Hello", partial);
check("claude", "paused animation frames", [claude, result], "Hello", partial);
check("claude", "failed result", [claude, { ...result, is_error: true, result: "Max turns" }], /Max turns/, partial);
check("claude", "error list", [{ type: "result", subtype: "error_during_execution", errors: ["limit reached"] }], /limit reached/);
check("claude", "interrupted turn", [claude, { type: "alter_interrupted" }, { ...result, is_error: true }], "", partial);

for (const [provider, first] of Object.entries({ codex, claude })) {
  check(provider, "premature EOF", [first], /stopped before finishing/, partial);
  check(provider, "transport error", [first], /offline/, { ...partial, offline: true });
}
for (const provider of ["codex", "claude", "http"]) {
  check(provider, "cancelled before launch", [], /AbortError/, { cancelled: true });
}
