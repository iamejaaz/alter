export interface FileRef {
  path: string;
  line?: number;
  end?: number;
}

const LINK = "#file:";
const NAMED = /^(?!(?:console\.log|process\.env|import\.meta\.env)$)(?:~?\.{0,2}\/|[a-z]:[\\/])?[\w@.+()[\]-]+(?:[\\/][\w@.+()[\]-]+)*\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|xml|svg|s?css|less|sass|jsonc?|json5|ya?ml|toml|ini|cfg|conf|env|lock|mdx?|txt|rst|csv|log|py[iw]?|ipynb|rb|erb|php|go|rs|java|kts?|scala|swift|dart|cs|fs|[ch](?:pp|xx|c)?|hh|mm?|lua|pl|r|jl|exs?|erl|hs|clj|sql|graphql|proto|prisma|tf|gradle|sh|bash|zsh|fish|ps1|bat|cmd|patch|diff|jinja2?|j2)$/i;

export function parseFileRef(text: string): FileRef | undefined {
  const [, path, line, end] = text.trim().match(/^(.*?)(?:(?:#L|:)(\d+)(?::\d+)?(?:-L?(\d+)(?::\d+)?)?)?$/s) ?? [];
  if (!path || /[\n\0]/.test(path)) return;
  const from = Number(line) || undefined, to = Number(end) || undefined;
  return { path, line: from, end: from && to && to > from ? to : undefined };
}

export function namedFile(text: string) {
  const ref = text.length < 400 ? parseFileRef(text) : undefined;
  return ref && NAMED.test(ref.path) ? ref : undefined;
}

export function fileLink(href: string) {
  let path = href.trim();
  if (!path || /^(?:#|\/\/)/.test(path)) return;
  path = path.replace(/#(?!L\d)[^/]*$/, "");
  try { path = decodeURIComponent(path); } catch {}
  if (/^file:/i.test(path)) path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, "").replace(/^\/(?=[a-z]:)/i, "");
  else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path) && !/^[^:/]+\.[^:/]+:\d/.test(path)) return;
  return LINK + encodeURIComponent(path);
}

export const linkedFile = (href: string) => {
  const link = href.startsWith(LINK) ? href : fileLink(href);
  return link ? parseFileRef(decodeURIComponent(link.slice(LINK.length))) : undefined;
};

export const refLabel = ({ path, line, end }: FileRef) => path + (line ? `:${line}${end ? `-${end}` : ""}` : "");

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folderName = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
