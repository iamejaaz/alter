import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/store.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
});
const store = {};
new Function("exports", "require", "window", outputText)(store, () => ({}), { addEventListener() {} });
const commands = (...names) => store.skillCommands(names.map(name => ({ name })));

test("all built-in commands are reserved even for older saved skills", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const names = [...app.matchAll(/cmd:\s*"\/([\w-]+)"/g)].map(match => match[1]);
  assert.deepEqual(new Set(names), store.builtInCommands);
  assert.deepEqual(commands(...names), names.map(name => name + "-skill"));
});

test("aliases never take an existing command or replace another skill", () => {
  assert.deepEqual(
    commands("Usage!", "usage-skill", "usage-skill-2", "USAGE", "Daily notes", "daily-notes", "☕"),
    ["usage-skill-3", "usage-skill", "usage-skill-2", "usage-skill-4", "daily-notes", "daily-notes-skill", "skill"]
  );
});

test("skill commands keep Unicode names and resolve canonically equivalent duplicates", () => {
  assert.deepEqual(commands("सारांश", "摘要 ２", "CAFÉ", "cafe\u0301"), ["सारांश", "摘要-２", "café", "café-skill"]);
});
