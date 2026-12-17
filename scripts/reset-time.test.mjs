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

test("provider reset times use the supplied zone and include a minute of grace", () => {
  const now = Date.parse("2026-12-16T09:40:35Z");
  const at = text => store.limitResetAt("You've hit your 5-hour limit · resets " + text, now);
  assert.equal(at("3:20pm (Asia/Calcutta)"), Date.parse("2026-12-16T09:51:00Z"));
  assert.equal(at("1:50am (America/Los_Angeles)"), at("3:20pm (Asia/Calcutta)"));
  assert.equal(at("12pm (UTC)"), Date.parse("2026-12-16T12:01:00Z"));
  for (const bad of ["13pm", "0am", "3:65pm", "3pm (Invalid/Zone)", "3pm tomorrow", "9am (UTC)"]) assert.equal(at(bad), null);
});

test("a reset across midnight and a skipped daylight-saving hour are handled safely", () => {
  assert.equal(store.limitResetAt("session limit resets at 12am (UTC)", Date.parse("2026-12-31T23:58Z")), Date.parse("2027-01-01T00:01Z"));
  assert.equal(store.limitResetAt("session limit resets 2:30am (America/New_York)", Date.parse("2026-03-08T06:55Z")), null);
});
