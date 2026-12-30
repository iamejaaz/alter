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
    manifest.background.service_worker, manifest.options_ui.page, manifest.side_panel.default_path, "buttons.js", "acting.js",
    ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...pages.flatMap(page => [...read("extension/" + page).matchAll(/(?:src|href)="([^":]+)"/g)].map(match => match[1])),
    ...files.filter(name => name.endsWith(".js")).flatMap(name => [...read("extension/" + name).matchAll(/importScripts\(([^)]*)\)/g)].flatMap(match => [...match[1].matchAll(/"([^"]+)"/g)].map(name => name[1]))),
  ];
  for (const name of named) assert.ok(files.includes(name), name);
});

test("the file holds only the shipped files, with the manifest at the top", () => {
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

test("the store file has no way to run a script that a chat wrote", () => {
  const folder = mkdtempSync(join(tmpdir(), "alter-pack-"));
  try {
    const text = file => execFileSync("unzip", ["-p", file, "*.js", "*.html", "*.json"], { encoding: "utf8" });
    const script = /run_script|Runtime\.evaluate|\beval\(|new Function/;
    const out = packExtension(folder, true);
    assert.ok(out.endsWith(`alter-extension-${manifest.version}-store.zip`));
    assert.deepEqual(execFileSync("unzip", ["-Z1", out], { encoding: "utf8" }).trim().split("\n").sort(), extensionFiles());
    assert.doesNotMatch(text(out), script);
    assert.match(text(packExtension(folder)), script);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the store page gives a reason for each permission", () => {
  const store = read("extension/STORE.md");
  for (const name of [...manifest.permissions, ...manifest.host_permissions]) assert.ok(store.includes("`" + name + "`"), name);
});
