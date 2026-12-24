import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/routineState.ts", import.meta.url), "utf8");
const api = {};
new Function("exports", ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(api);
const settings = { apiKey: "default-key", connections: [{ id: "one", apiKey: "one-key", baseUrl: "https://one.invalid" }] };
const schedule = { kind: "daily", time: "09:00" };
const active = { id: "a", name: "Plan", prompt: "private", enabled: true, connectionId: "one", schedule, everyMinutes: 60, since: 1, lastRun: null };

test("the schedule file holds only the times of enabled routines", () => {
  assert.deepEqual(api.routineState(settings, [active, { ...active, id: "b", enabled: false }]),
    { routines: [{ id: "a", enabled: true, schedule, everyMinutes: 60, since: 1 }] });
});
test("background routines require explicit opt-in and can be switched off", () => {
  for (const value of [undefined, false, "true", true, false]) {
    const state = api.routineState({ ...settings, backgroundRoutines: value }, [active]);
    assert.equal(state.backgroundRoutines, value === true ? true : undefined);
  }
});
