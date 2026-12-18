import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/routineState.ts", import.meta.url), "utf8");
const api = {};
new Function("exports", ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(api);
const settings = {
  apiKey: "default-key", baseUrl: "https://example.invalid", model: "model", mariadbRootPassword: "root-secret", frappeApiSecret: "site-secret",
  connections: [
    { id: "one", apiKey: "one-key", baseUrl: "https://one.invalid", model: "first", extra: "unrelated" },
    { id: "two", apiKey: "two-key", baseUrl: "https://two.invalid", model: "second" },
  ],
};
const memories = [{ text: "private preference" }];
const active = { enabled: true, connectionId: "one" };
test("no enabled schedules retain no credentials, prompts or memories", () => {
  assert.deepEqual(api.routineState(settings, memories, [{ ...active, enabled: false, prompt: "private" }]),
    { settings: { connections: [] }, routines: [], memories: [] });
});
test("only the enabled schedule's saved provider is written", () => {
  const result = api.routineState(settings, memories, [active, { connectionId: "two", enabled: false }]);
  assert.deepEqual(result.settings, { connections: [{ id: "one", apiKey: "one-key", baseUrl: "https://one.invalid", model: "first" }] });
  assert.deepEqual(result.routines, [active]);
});
test("missing provider never acquires the default key", () => {
  assert.deepEqual(api.routineState(settings, memories, [{ enabled: true, connectionId: "deleted" }]).settings, { connections: [] });
});
test("legacy schedules get only the default connection fields", () => {
  assert.deepEqual(api.routineState(settings, memories, [{ enabled: true }]).settings,
    { connections: [], apiKey: "default-key", baseUrl: "https://example.invalid", model: "model" });
});
test("background routines require explicit opt-in and can be switched off", () => {
  for (const value of [undefined, false, "true", true, false]) {
    const state = api.routineState({ ...settings, backgroundRoutines: value }, memories, [active]);
    assert.equal(state.backgroundRoutines, value === true ? true : undefined);
  }
});
