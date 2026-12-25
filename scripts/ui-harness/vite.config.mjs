import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = process.env.ALTER_HARNESS_DIR ?? path.join(here, process.env.ALTER_HARNESS === "mine" ? "data" : "sample");
const read = (name) => fs.readFileSync(path.join(source, name), "utf8");
const replay = () => (fs.existsSync(path.join(source, "replay.json")) ? read("replay.json") : "null");

export default defineConfig({
  root: path.resolve(here, "../.."),
  cacheDir: path.join(os.tmpdir(), "alter-ui-harness", path.resolve(here, "../..").replace(/[^\w-]+/g, "_").slice(-80)),
  optimizeDeps: { include: ["@xterm/xterm", "@xterm/addon-fit"] },
  plugins: [
    react(),
    {
      name: "alter-ui-harness",
      configureServer(server) {
        server.middlewares.use("/@harness/boot.js", (req, res) => {
          const site = req.headers["sec-fetch-site"];
          if (site && site !== "same-origin" && site !== "none") {
            res.statusCode = 403;
            res.end();
            return;
          }
          res.setHeader("Content-Type", "text/javascript");
          res.end(
            `window.__HARNESS_CHATS__=${read("chats.json")};window.__HARNESS_LS__=${read("storage.json")};window.__HARNESS_REPLAY__=${replay()};\n` +
              fs.readFileSync(path.join(here, "mock.js"), "utf8"),
          );
        });
      },
      transformIndexHtml(html) {
        return html.replace("<head>", '<head><script src="/@harness/boot.js"></script>');
      },
    },
  ],
  server: { port: 5174, strictPort: true },
});
