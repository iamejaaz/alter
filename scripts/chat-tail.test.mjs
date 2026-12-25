import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/chatTail.ts", import.meta.url), "utf8");
const lib = {};
new Function("exports", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(lib);

const message = (content) => ({ role: "assistant", content });
const base = { id: "a", title: "Rates", messages: [message("one"), message("two"), message("")], plan: [{ text: "x" }], createdAt: 1 };
const stored = (value) => JSON.parse(JSON.stringify(value));

test("a tail holds only what changed and restores the chat", () => {
  const now = { ...base, title: "Order rates", plan: undefined, messages: [...base.messages.slice(0, 2), message("three"), message("four")], activeRun: { id: "r" } };
  const tail = lib.tailOf(base, now);
  assert.equal(tail.from, 2);
  assert.deepEqual(Object.keys(tail.set), ["title", "activeRun"]);
  assert.deepEqual(lib.withTail(stored(base), { rev: "r1", ...stored(tail) }), stored(now));
});

test("a tail also restores removed messages", () => {
  const now = { ...base, messages: base.messages.slice(0, 1) };
  assert.deepEqual(lib.withTail(stored(base), stored(lib.tailOf(base, now))), stored(now));
});

test("a tail of another version of the chat is not used", () => {
  const newer = { ...base, messages: [...base.messages, message("later")] };
  assert.equal(lib.withTail(newer, stored(lib.tailOf(base, { ...base, title: "Old" }))), newer);
});

test("unread chats keep their place in the order", () => {
  const disk = ["a", "b", "c", "d"];
  assert.deepEqual(lib.withUnread(["a", "c", "d"], disk, new Set()), ["a", "c", "d"]);
  assert.deepEqual(lib.withUnread(["new", "a", "c", "d"], disk, new Set(["b"])), ["new", "a", "b", "c", "d"]);
  assert.deepEqual(lib.withUnread(["c"], disk, new Set(["a", "b"])), ["a", "b", "c"]);
  assert.deepEqual(lib.withUnread([], disk, new Set(["b", "d"])), ["b", "d"]);
});
