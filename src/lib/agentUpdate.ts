import { invoke } from "@tauri-apps/api/core";

export type Agent = "claude" | "codex";
export type AgentVersion = { installed: string; latest: string | null; outdated: boolean; command: string | null; note: string | null; updating: boolean };

export const agentName = (kind: Agent) => kind === "claude" ? "Claude Code" : "Codex";
export const agentVersion = (kind: Agent) => invoke<AgentVersion | null>("cli_version", { kind });

export async function updateAgent(kind: Agent): Promise<{ ok: boolean; text: string; failed?: boolean }> {
  const name = agentName(kind);
  try {
    const { state, detail } = await invoke<{ state: "updated" | "same" | "busy" | "terminal" | "failed"; detail: string }>("cli_update", { kind });
    if (state === "updated") return { ok: true, text: `${name} is now version ${detail}.` };
    if (state === "same") return { ok: true, text: `There was nothing newer to install. ${name} is version ${detail}.` };
    if (state === "terminal") return { ok: true, text: "Finish the update in the window that opened, then come back to Alter." };
    if (state === "busy") return { ok: false, text: detail };
    return { ok: false, failed: true, text: `${name} was not updated. ${detail.replace(/[\s.]*$/, ".")}` };
  } catch (e) {
    return { ok: false, failed: true, text: `${name} was not updated. ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function outdatedAgent(error: string): Agent | null {
  if (/claude update|or newer is required|update the claude/i.test(error)) return "claude";
  return /newer version of codex|codex update|upgrade to the latest (?:app or cli|codex)/i.test(error) ? "codex" : null;
}
