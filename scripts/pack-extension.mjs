import { execFileSync } from "node:child_process";
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const app = fileURLToPath(new URL("../src-tauri/", import.meta.url));

export function extensionFiles() {
  const { resources } = JSON.parse(readFileSync(join(app, "tauri.conf.json"), "utf8")).bundle;
  return Object.keys(resources).filter(name => name.startsWith("../extension/"))
    .flatMap(name => globSync(name, { cwd: app })).map(name => name.replaceAll("\\", "/").replace("../extension/", "")).sort();
}

export function packExtension(folder, store = false) {
  const source = join(app, "../extension");
  const { version } = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
  const out = resolve(folder, `alter-extension-${version}${store ? "-store" : ""}.zip`);
  const work = mkdtempSync(join(tmpdir(), "alter-extension-"));
  try {
    const files = extensionFiles();
    for (const name of files) {
      mkdirSync(dirname(join(work, name)), { recursive: true });
      cpSync(join(source, name), join(work, name));
    }
    if (store) writeFileSync(join(work, "tabs-script.js"), "const SCRIPT_TOOLS = {};\n");
    mkdirSync(folder, { recursive: true });
    rmSync(out, { force: true });
    execFileSync("zip", ["-q", "-X", out, ...files], { cwd: work });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  console.log(packExtension(args.find(arg => arg !== "--store") ?? "dist", args.includes("--store")));
}
