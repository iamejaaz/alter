import hljs from "highlight.js/lib/common";
import { baseName } from "./fileRef";

const LIMIT = 300_000;
const WIDE = 2000;
const NAMES: Record<string, string> = {
  vue: "xml", svelte: "xml", astro: "xml", jinja: "xml", jinja2: "xml", j2: "xml", pyi: "python", cfg: "ini", conf: "ini", env: "ini",
  jsonc: "json", json5: "json", mdx: "markdown", zsh: "bash", mts: "typescript", cts: "typescript", patch: "diff",
};

const escape = (text: string) => text.replace(/[&<>]/g, c => c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;");

function language(file: string) {
  const name = baseName(file).toLowerCase();
  const ext = name.slice(name.lastIndexOf(".") + 1);
  const known = NAMES[ext] ?? ext;
  return hljs.getLanguage(known) ? known : undefined;
}

export function codeLines(text: string, file: string) {
  const lines = text.split("\n");
  if (lines.some(line => line.length > WIDE))
    return lines.map(line => escape(line.length > WIDE ? `${line.slice(0, WIDE)} … ${(line.length - WIDE).toLocaleString()} more characters` : line));
  const name = language(file);
  const html = name && text.length <= LIMIT ? hljs.highlight(text, { language: name, ignoreIllegals: true }).value : escape(text);
  const open: string[] = [];
  return html.split("\n").map(line => {
    const before = open.join("");
    for (const tag of line.match(/<span[^>]*>|<\/span>/g) ?? []) tag === "</span>" ? open.pop() : open.push(tag);
    return before + line + "</span>".repeat(open.length);
  });
}
