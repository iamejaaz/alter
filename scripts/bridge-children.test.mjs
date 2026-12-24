import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src-tauri/src/bridge.rs", import.meta.url), "utf8");

test("every browser agent launch registers a private process group before waiting for output", () => {
  const launches = source.replaceAll("crate::run_within(crate::agent_cmd(", "").split("crate::agent_cmd(").slice(1);
  assert.ok(launches.length >= 5);
  for (const launch of launches) {
    const firstSpawn = launch.match(/spawn_browser_agent\(cmd\)|spawn_with_prompt\(cmd, |cmd\.(?:output|spawn|status)\(/)?.[0];
    assert.ok(["spawn_browser_agent(cmd)", "spawn_with_prompt(cmd, "].includes(firstSpawn), firstSpawn);
  }
  assert.match(source, /fn spawn_with_prompt\([^{]*\{[^}]*spawn_browser_agent\(cmd\)\?/);
  assert.match(source, /crate::own_group\(cmd\)\.spawn\(\)\?;\s*crate::children::track\(child.id\(\)\);\s*Ok\(child\)/);
});
