import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/release.ts", import.meta.url), "utf8");
const load = new Function("exports", "fetch", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText);

async function check(tag, status = 200, assets) {
  const api = {};
  load(api, async () => ({ ok: status === 200, json: async () => ({ tag_name: tag, assets }) }));
  return api.checkRelease("0.2.9", assets !== undefined);
}

test("Debian upgrades link only to the matching official amd64 package", async () => {
  const name = "Alter_0.2.10_amd64.deb";
  const assets = [{ name, browser_download_url: "https://example.org/other" }];
  const result = await check("v0.2.10", 200, assets);
  assert.equal(result.deb, name);
  assert.equal(result.url, "https://github.com/iamejaaz/alter/releases/download/v0.2.10/" + name);
  assert.equal((await check("v0.2.9", 200, assets)).url, undefined);
  for (const other of ["Alter_0.2.9_amd64.deb", "Alter_0.2.10_arm64.deb", name + ".sig"]) {
    const missing = await check("v0.2.10", 200, [{ name: other }]);
    assert.equal(missing.ok, false);
    assert.equal(missing.deb, undefined);
    assert.equal(missing.url, "https://github.com/iamejaaz/alter/releases/tag/v0.2.10");
  }
});

test("update checks compare numeric versions and link to the exact release", async () => {
  for (const tag of ["v0.2.10", "v0.3.0", "v1.0.0"]) {
    const note = await check(tag);
    assert.equal(note.url, "https://github.com/iamejaaz/alter/releases/tag/" + tag);
    assert.equal(note.ok, true);
  }
  for (const tag of ["v0.2.9", "v0.1.10"]) {
    const note = await check(tag);
    assert.equal(note.url, undefined);
    assert.equal(note.ok, true);
  }
});

test("failed checks only offer the official download page", async () => {
  for (const note of [await check("v0.2.10", 403), await check(null), await check("v0.2.10/../other")]) {
    assert.equal(note.ok, false);
    assert.equal(note.url, "https://github.com/iamejaaz/alter/releases/latest");
  }
});
