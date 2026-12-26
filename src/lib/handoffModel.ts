import type { CodexModel } from "../components/SpeedField";
import { isClaudeCodeUrl, isCodexUrl, PROVIDER_PRESETS, type Connection } from "./store";

export interface HandoffModel { name: string; connection: Connection; model: string; label: string; detail: string }
type Option = { value: string; label: string };

export function modelOptions(c: Connection, claudeModels: { id: string; label: string }[], codexModels: Option[] = [], chosen = ""): Option[] {
  const preset = Object.values(PROVIDER_PRESETS).find(p => p.baseUrl.replace(/\/$/, "") === c.baseUrl.replace(/\/$/, ""))?.models ?? [];
  const list = isClaudeCodeUrl(c.baseUrl) ? claudeModels.map(m => ({ value: m.id, label: m.label }))
    : isCodexUrl(c.baseUrl) ? [{ value: "codex", label: "Default" }, ...codexModels]
    : preset.map(model => ({ value: model, label: model }));
  const extra = [c.model, chosen].filter(model => model && !list.some(option => option.value === model));
  return [...list, ...[...new Set(extra)].map(model => ({ value: model, label: model }))];
}

export const codexOptions = (models: CodexModel[]): Option[] => models.filter(m => m.id).map(m => ({ value: m.id, label: m.displayName || m.id }));
export const defaultModel = (c: Connection) => c.model || (isClaudeCodeUrl(c.baseUrl) ? "claude-code" : isCodexUrl(c.baseUrl) ? "codex" : "");

export function handoffModels(connections: Connection[], labels: Map<string, string>, optionsOf: (c: Connection) => Option[]): HandoffModel[] {
  const taken = new Set<string>();
  return connections.flatMap(connection => {
    const label = labels.get(connection.id) ?? connection.name;
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, "-").replace(/^-|-$/g, "") || "connection";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    const options = optionsOf(connection).filter(option => option.value !== "claude-code" && option.value !== "codex" && !/\s/.test(option.value));
    const usual = defaultModel(connection);
    return [
      ...(usual ? [{ name, connection, model: usual, label, detail: options.find(o => o.value === usual)?.label ?? "Default model" }] : []),
      ...options.map(option => ({ name: `${name}:${option.value}`, connection, model: option.value, label, detail: option.label })),
    ];
  });
}

export const handoffQuery = (text: string, caret: number) => /^\/handoff(?:-full)?\s+@(\S*)$/i.exec(text.slice(0, caret))?.[1];

export function searchHandoff(models: HandoffModel[], query: string) {
  const wanted = query.toLowerCase();
  const found = models.filter(m => `${m.name} ${m.label} ${m.detail}`.toLowerCase().includes(wanted));
  const rank = (m: HandoffModel) => (m.name.startsWith(wanted) ? 0 : 2) + +m.name.includes(":");
  return found.sort((a, b) => rank(a) - rank(b)).slice(0, 30);
}

export function findHandoff(models: HandoffModel[], name: string): HandoffModel | HandoffModel[] {
  const wanted = name.toLowerCase();
  const exact = models.find(m => m.name.toLowerCase() === wanted);
  if (exact) return exact;
  for (const list of [models.filter(m => !m.name.includes(":")), models.filter(m => m.name.includes(":"))]) {
    const near = list.filter(m => m.name.toLowerCase().includes(wanted));
    if (near.length) return near.length === 1 ? near[0] : near;
  }
  return [];
}
