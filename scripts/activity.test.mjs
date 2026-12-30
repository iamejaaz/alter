import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/activity.ts", import.meta.url), "utf8");
const activity = {};
new Function("exports", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(activity);

test("activity keeps raw commands and paths out of live labels", () => {
  for (const command of ["Bash: S=/tmp/build; echo $S", "Running npm run build"]) {
    assert.equal(activity.activityLabel(command), "Running a command");
  }
  assert.equal(activity.activityLabel("12 KB received · Running echo test"), "Running a command · 12 KB received");
  assert.equal(activity.liveLabel("Running npm test"), "Running npm test");
  assert.equal(activity.liveLabel("12 KB received · Running npm test"), "Running npm test · 12 KB received");
  assert.equal(activity.liveLabel("Bash: npm test"), "Running npm test");
  assert.equal(activity.activityLabel("Waiting for approval"), "Waiting for approval");
  assert.equal(activity.activityLabel("Writing response"), "Writing response");
  assert.equal(activity.stepSummary(["Read x", "Read y", "Bash: ls"]), "Read files, ran a command");
});
