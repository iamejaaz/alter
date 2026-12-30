import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { prepareRelease, signedFor } from "./update-manifest.mjs";

const config = { version: "1.0.1", plugins: { updater: { pubkey: "test" } } };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "alter-update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [folder, suffixes] of Object.entries({
    dmg: ["aarch64.dmg", "x64.dmg"], macos: ["aarch64.app.tar.gz", "x64.app.tar.gz"],
    appimage: ["amd64.AppImage"], deb: ["amd64.deb"], msi: ["x64_en-US.msi"], nsis: ["x64-setup.exe"],
  })) {
    mkdirSync(join(dir, folder));
    for (const suffix of suffixes) {
      const file = join(dir, folder, "Alter_1.0.1_" + suffix);
      writeFileSync(file, "fixture");
      if (folder !== "dmg" && folder !== "deb") writeFileSync(file + ".sig", basename(file) + "\n");
    }
  }
  return dir;
}

test("release includes all installers and maps each updater to its signed payload", t => {
  const dir = fixture(t);
  const verified = [];
  const files = prepareRelease(dir, "example/alter", config, (path, signature, key) => {
    assert.equal(key, "test");
    assert.equal(signature, basename(path));
    verified.push(signature);
  });
  assert.equal(verified.length, 5);
  assert.equal(new Set(files).size, 14);
  const { platforms, version, pub_date } = JSON.parse(readFileSync(join(dir, "latest.json")));
  assert.equal(version, "1.0.1");
  assert.ok(Date.parse(pub_date));
  for (const [target, suffix] of Object.entries({
    "darwin-aarch64": "aarch64.app.tar.gz", "darwin-x86_64": "x64.app.tar.gz",
    "linux-x86_64": "amd64.AppImage", "linux-x86_64-appimage": "amd64.AppImage",
    "windows-x86_64": "x64-setup.exe", "windows-x86_64-nsis": "x64-setup.exe", "windows-x86_64-msi": "x64_en-US.msi",
  })) {
    const name = "Alter_1.0.1_" + suffix;
    assert.deepEqual(platforms[target], { url: "https://github.com/example/alter/releases/download/v1.0.1/" + name, signature: name });
  }
});

test("release fails for missing installers, invalid signatures or incomplete updater files", t => {
  const dir = fixture(t);
  const prepare = (verify = () => {}) => prepareRelease(dir, "example/alter", config, verify);
  assert.throws(() => prepare(() => { throw new Error("incorrect key"); }), /incorrect key/);
  writeFileSync(join(dir, "macos/Alter_1.0.1_x64.app.tar.gz.sig"), " ");
  assert.throws(() => prepare(), /Empty signature/);
  rmSync(join(dir, "dmg/Alter_1.0.1_aarch64.dmg"));
  assert.throws(() => prepare(), /ENOENT/);
  assert.throws(() => readFileSync(join(dir, "latest.json")), /ENOENT/);
});

test("a signature names the file it was made for", () => {
  const signature = name => Buffer.from(`untrusted comment: file:other\nkey\ntrusted comment: timestamp:1\tfile:${name}\nglobal\n`).toString("base64");
  assert.equal(signedFor(signature("Alter_1.0.1_x64-setup.exe")), "Alter_1.0.1_x64-setup.exe");
  assert.equal(signedFor(signature("Alter.app.tar.gz")), "Alter.app.tar.gz");
  assert.equal(signedFor("no"), undefined);
});
