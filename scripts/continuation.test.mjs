import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/continuation.ts", import.meta.url), "utf8");
const api = {};
new Function("exports", ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(api);
for (const [text, open, expected, tools = true, finish = "stop"] of [
  ["I’ll inspect src/App.tsx and run the tests.", false, "progress"],
  ["I’ll inspect src/App.tsx. The tests passed.", false, undefined],
  ["I’ll check the build and push the fix.", false, "progress"],
  ["Tests passed. Next, I will verify the installer.", false, "progress"],
  ["I’ll check the build.", false, undefined, false],
  ["I’ll check the build if you want.", true, undefined],
  ["Which branch should I use?", true, undefined],
  ["Please confirm the target before I start.", true, undefined],
  ["Blocked by missing credentials.", true, undefined],
  ["All steps are complete.", true, undefined],
  ["Finished checking the first module.", true, "plan"],
  ["Read /api?limit=10 successfully.", true, "plan"],
  ["I’ll check the build.", true, undefined, true, "content_filter"],
  ["Partial output", false, "length", false, "length"],
  ["", false, "empty"],
  ["The test passed.", false, undefined],
]) test(JSON.stringify([text, tools, finish]), () => assert.equal(api.continuation(text, finish, tools, open), expected));
