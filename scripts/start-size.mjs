import { readFileSync, statSync } from "node:fs";

const LIMIT = 1150;
const dist = new URL("../dist/", import.meta.url);
const files = [...readFileSync(new URL("index.html", dist), "utf8").matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(m => m[1]);
if (!files.length) throw new Error("No start code found in dist/index.html. Run npm run build first.");
const size = Math.round(files.reduce((sum, name) => sum + statSync(new URL(name, dist)).size, 0) / 1000);
console.log(`Code loaded at start: ${size} kB of ${LIMIT} kB`);
if (size > LIMIT) {
  console.error("Load the new code when it is needed, as src/lib/math.ts does, or raise the limit in scripts/start-size.mjs.");
  process.exitCode = 1;
}
