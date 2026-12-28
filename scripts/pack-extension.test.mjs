import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extensionFiles, packExtension } from "./pack-extension.mjs";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const manifest = JSON.parse(read("extension/manifest.json"));

test("the extension has the version of the app", () => {
  assert.equal(manifest.version, JSON.parse(read("package.json")).version);
  assert.equal(manifest.version, JSON.parse(read("src-tauri/tauri.conf.json")).version);
  assert.ok(manifest.description.length <= 132);
  assert.equal(manifest.key, undefined);
});

test("every file the extension names is shipped", () => {
  const files = extensionFiles();
  const pages = files.filter(name => name.endsWith(".html"));
  const named = [
    manifest.background.service_worker, manifest.options_ui.page, manifest.action.default_popup,
    ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap(script => [...script.js, ...(script.css ?? [])]),
    ...pages.flatMap(page => [...read("extension/" + page).matchAll(/(?:src|href)="([^":]+)"/g)].map(match => match[1])),
    ...files.filter(name => name.endsWith(".js")).flatMap(name => [...read("extension/" + name).matchAll(/importScripts\(([^)]*)\)/g)].flatMap(match => [...match[1].matchAll(/"([^"]+)"/g)].map(name => name[1]))),
  ];
  for (const name of named) assert.ok(files.includes(name), name);
});

test("the store file holds only the shipped files, with the manifest at the top", () => {
  const folder = mkdtempSync(join(tmpdir(), "alter-pack-"));
  try {
    const out = packExtension(folder);
    assert.ok(out.endsWith(`alter-extension-${manifest.version}.zip`));
    const inside = execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).trim().split("\n").sort();
    assert.deepEqual(inside, extensionFiles());
    assert.ok(inside.includes("manifest.json"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the store page gives a reason for each permission", () => {
  const store = read("extension/STORE.md");
  for (const name of [...manifest.permissions, ...manifest.host_permissions, ...manifest.optional_host_permissions]) assert.ok(store.includes("`" + name + "`"), name);
});
