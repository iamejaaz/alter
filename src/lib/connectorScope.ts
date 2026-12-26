import { Connector, connectorKey, Project } from "./store";

let limited: Connector[] = [];
const chatProjects = new Map<string, string | undefined>();

export const setConnectorLimits = (connectors: Connector[] | undefined) => {
  limited = (connectors ?? []).filter((c) => c.projectIds || c.codexOnly);
};
export const setChatProject = (convId: string, projectId?: string | null) => void chatProjects.set(convId, projectId ?? undefined);

export function allowedServers(servers: Record<string, unknown>, convId: string, agent: "codex" | "claude") {
  const project = chatProjects.get(convId);
  const hidden = limited
    .filter((c) => (c.codexOnly && agent !== "codex") || (c.projectIds && (!project || !c.projectIds.includes(project))))
    .map((c) => connectorKey(c.name));
  return Object.fromEntries(Object.entries(servers).filter(([name]) => !hidden.includes(name)));
}

export function scopeText(c: Connector, projects: Project[]) {
  const names = projects.filter((p) => c.projectIds?.includes(p.id)).map((p) => p.name);
  return [
    c.codexOnly && "Codex only",
    c.projectIds && (names.length ? `Only in ${names.join(", ")}` : "In no project. Choose one."),
  ].filter(Boolean).join(" · ");
}

export interface ClaudeServer {
  name: string;
  what: string;
  command?: string;
  args?: string[];
  url?: string;
  keys?: string[];
}

export function codexCopy(s: ClaudeServer): Omit<Connector, "id" | "enabled"> | null {
  const keys = s.keys ?? [];
  if (s.url) return { name: s.name, kind: "url", url: s.url, headers: keys.map((k) => `${k}: `).join("\n"), codexOnly: true };
  const args = s.args ?? [];
  if (!s.command || args.some((a) => a.includes('"') && a.includes("'"))) return null;
  const quoted = args.map((a) => (a.includes('"') ? `'${a}'` : !a || /[\s']/.test(a) ? `"${a}"` : a));
  return { name: s.name, kind: "command", command: s.command, args: quoted.join(" "), env: keys.map((k) => `${k}=`).join("\n"), codexOnly: true };
}
