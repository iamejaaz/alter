import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("Linux user service installs and removes a hidden desktop session unit", { skip: process.platform === "win32" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "alter-service-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const executable = (name, body) => {
    const path = join(dir, name);
    writeFileSync(path, "#!/bin/sh\n" + body, { mode: 0o700 });
    return path;
  };
  executable("uname", "echo Linux");
  executable("systemctl", 'echo "$*" >> "$HOME/calls"');
  const binary = executable('Alter 100% "$HOME".AppImage', "exit 1");
  const run = (action, ...args) => spawnSync("bash", [fileURLToPath(new URL("./" + action + "-service.sh", import.meta.url)), ...args], {
    env: { HOME: dir, XDG_CONFIG_HOME: join(dir, "my config"), PATH: dir + ":/usr/bin:/bin" },
  });
  const unit = join(dir, "my config/systemd/user/com.ejaaz.alter.service");
  assert.equal(run("install", "missing").status, 1);
  assert.equal(existsSync(unit), false);
  const result = run("install", binary);
  assert.equal(result.status, 0, result.stderr.toString());
  const text = readFileSync(unit, "utf8");
  assert.ok(text.includes('ExecStart=:"' + dir + '/Alter 100%% \\"$HOME\\".AppImage" --background'));
  assert.match(text, /WantedBy=graphical-session.target/);
  assert.match(text, /Restart=always/);
  assert.equal(run("uninstall").status, 0);
  assert.equal(existsSync(unit), false);
  assert.equal(run("uninstall").status, 0);
  assert.deepEqual(readFileSync(join(dir, "calls"), "utf8").trim().split("\n"), [
    "--user daemon-reload", "--user enable --now com.ejaaz.alter.service",
    "--user disable --now com.ejaaz.alter.service", "--user daemon-reload",
  ]);
});
