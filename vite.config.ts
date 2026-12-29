import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const woff2Only = {
  name: "katex-woff2-only",
  enforce: "pre" as const,
  transform: (css: string, id: string) =>
    /katex[^?]*\.css/.test(id) ? css.replace(/src:[^;}]*?(url\([^)]*\.woff2["']?\)\s*format\([^)]*\))[^;}]*/g, "src:$1") : undefined,
};

export default defineConfig({
  plugins: [react(), woff2Only],
  build: { modulePreload: false, assetsInlineLimit: file => (file.endsWith(".woff2") ? false : undefined) },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
  },
});
