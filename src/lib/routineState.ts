import type { Settings, Routine, MemoryItem } from "./store";

export function routineState(settings: Settings, memories: MemoryItem[], routines: Routine[]) {
  const enabled = routines.filter((r) => r.enabled);
  const ids = new Set(enabled.map((r) => r.connectionId));
  const connections = (settings.connections ?? [])
    .filter((c) => ids.has(c.id) && !c.baseUrl.startsWith("codex://"))
    .map(({ id, baseUrl, model, apiKey, alterProfile }) => ({
      id, baseUrl, model, apiKey,
      ...(alterProfile && baseUrl.startsWith("claude-code://") && !apiKey ? { alterProfile: true } : {}),
    }));
  const { baseUrl, apiKey, model } = settings;
  const legacy = enabled.some((r) => !r.connectionId) && !baseUrl.startsWith("codex://");
  return {
    ...(settings.backgroundRoutines === true ? { backgroundRoutines: true } : {}),
    settings: { connections, ...(legacy ? { baseUrl, apiKey, model } : {}) },
    memories: connections.length || legacy ? memories.map(({ text }) => ({ text })) : [],
    routines: enabled,
  };
}
