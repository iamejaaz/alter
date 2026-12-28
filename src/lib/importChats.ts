import { invoke } from "@tauri-apps/api/core";
import { isClaudeCodeUrl, isCodexUrl, newId, type Connection, type Conversation, type Message, type Settings } from "./store";

export type SavedSession = { agent: "claude" | "codex"; id: string; title: string; folder: string; folderExists: boolean; at: number };
type Entry = { role: "user" | "assistant"; content: string; createdAt: number | null };

export const listSessions = () => invoke<{ sessions: SavedSession[]; compressed: boolean }>("import_sessions");

export const sessionKey = (s: Pick<SavedSession, "agent" | "id">) => `${s.agent}:${s.id}`;

export function knownSessions(chats: Conversation[]) {
  const known = new Set<string>();
  for (const c of chats) {
    if (c.importedFrom) known.add(c.importedFrom);
    if (c.claudeSessionId) known.add(`claude:${c.claudeSessionId}`);
    if (c.codexThreadId) known.add(`codex:${c.codexThreadId}`);
  }
  return known;
}

export function sessionConnection(agent: SavedSession["agent"], settings: Settings): Connection | undefined {
  const own = (settings.connections ?? []).filter((c) => !c.alterProfile && (agent === "codex" ? isCodexUrl(c.baseUrl) : isClaudeCodeUrl(c.baseUrl)));
  return own.find((c) => !c.apiKey) ?? own[0];
}

export async function savedMessages(agent: SavedSession["agent"], id: string) {
  const entries = await invoke<Entry[]>("import_session", { agent, id });
  return entries.map(({ role, content, createdAt }): Message => ({
    role, content, ...(createdAt && { createdAt }), ...(role === "assistant" && { localReply: agent }),
  }));
}

export async function importSession(session: SavedSession, settings: Settings): Promise<Conversation> {
  const messages = await savedMessages(session.agent, session.id);
  const conn = sessionConnection(session.agent, settings);
  const resume = conn && session.folderExists ? `fork:${session.id}` : undefined;
  const fallback = conn ?? settings.connections?.find((c) => c.id === settings.defaultConnectionId);
  return {
    id: newId(),
    title: session.title,
    titled: true,
    createdAt: messages[0].createdAt ?? session.at,
    lastAt: session.at,
    keptAt: Date.now(),
    importedFrom: sessionKey(session),
    connectionId: fallback?.id,
    model: fallback?.model,
    mode: settings.mode ?? "auto",
    folder: session.folderExists ? session.folder : undefined,
    ...(session.agent === "claude" ? { claudeSessionId: resume } : { codexThreadId: resume }),
    messages,
  };
}
