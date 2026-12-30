import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

export function signedFor(signature) {
  const comment = Buffer.from(signature, "base64").toString().split("\n")[2] ?? "";
  return comment.replace(/^trusted comment: /, "").split("\t").find(field => field.startsWith("file:"))?.slice(5);
}

function verifySignature(file, signature, publicKey) {
  const key = Buffer.from(publicKey, "base64").toString().trim().split("\n").at(-1);
  const path = file + ".minisig";
  writeFileSync(path, Buffer.from(signature, "base64"));
  execFileSync("minisign", ["-Vm", file, "-P", key, "-x", path]);
  if (signedFor(signature) !== basename(file)) throw new Error(`Signed under another name, so Alter would refuse it: ${file}`);
}

export function prepareRelease(directory, repository, config, verify = verifySignature) {
  const { version } = config;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Expected a stable release version");
  const manifest = { version, pub_date: new Date().toISOString(), platforms: {} };
  const files = [];
  function include(file) {
    if (!statSync(file).isFile() || !statSync(file).size) throw new Error(`Invalid release file: ${file}`);
    files.push(file);
  }
  function asset(folder, suffix, ...platforms) {
    const file = join(directory, folder, `Alter_${version}_${suffix}`);
    include(file);
    if (!platforms.length) return;
    include(file + ".sig");
    const signature = readFileSync(file + ".sig", "utf8").trim();
    if (!signature) throw new Error(`Empty signature: ${file}`);
    verify(file, signature, config.plugins.updater.pubkey);
    const url = `https://github.com/${repository}/releases/download/v${version}/${basename(file)}`;
    for (const platform of platforms) manifest.platforms[platform] = { url, signature };
  }
  asset("dmg", "aarch64.dmg");
  asset("dmg", "x64.dmg");
  asset("deb", "amd64.deb");
  asset("macos", "aarch64.app.tar.gz", "darwin-aarch64");
  asset("macos", "x64.app.tar.gz", "darwin-x86_64");
  asset("appimage", "amd64.AppImage", "linux-x86_64", "linux-x86_64-appimage");
  asset("msi", "x64_en-US.msi", "windows-x86_64-msi");
  asset("nsis", "x64-setup.exe", "windows-x86_64", "windows-x86_64-nsis");
  const path = join(directory, "latest.json");
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
  return [...files, path];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  console.log(prepareRelease(process.argv[2], process.env.GITHUB_REPOSITORY, config).join("\n"));
}
