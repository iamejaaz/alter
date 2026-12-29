import type { Conversation, Message, Profile } from "./store";

type Session = Pick<Conversation, "claudeSessionId" | "claudeAlterProfile" | "codexThreadId" | "codexAlterProfile">;
export type Fork = Session & { from: string; count?: number };

export const SIDE_NOTE = "This is a side question about the conversation so far. The main task goes on in another chat. " +
  "Do not continue that task and do not change anything. You can only read. Answer this question, briefly:\n\n";
export const SIDE_RULES = "\n\nYou are answering a side question. Any tools you have here only read.";

export function localSession(chat: Session | undefined, codex: boolean, profile: Profile) {
  if (((codex ? chat?.codexAlterProfile : chat?.claudeAlterProfile) || false) !== profile) return null;
  return (codex ? chat?.codexThreadId : chat?.claudeSessionId) ?? null;
}

const ownFolder = (chat: Conversation) => (chat.panel && !chat.folder) || undefined;

const session = ({ claudeSessionId, claudeAlterProfile, codexThreadId, codexAlterProfile }: Conversation): Session =>
  ({ claudeSessionId, claudeAlterProfile, codexThreadId, codexAlterProfile });

function written(messages: Message[]) {
  const last = messages[messages.length - 1];
  return last?.role === "assistant" && !last.content ? messages.slice(0, -1) : messages;
}

export function sideOf(chat: Conversation) {
  return {
    seed: { archived: true, speed: chat.speed, worktree: chat.worktree, side: { of: chat.id }, panel: chat.panel, fork: ownFolder(chat) ? undefined : { ...session(chat), from: chat.id } } satisfies Partial<Conversation>,
    messages: written(chat.messages).map(m => m.output || m.thought || m.undo ? { ...m, output: undefined, thought: undefined, undo: undefined } : m),
  };
}

export function forkAt(chat: Conversation, index: number, id: string): Conversation {
  const whole = index === chat.messages.length - 1;
  return {
    id, title: `${chat.title} (fork)`, titled: true, createdAt: Date.now(), messages: chat.messages.slice(0, index + 1).map(m => m.undo ? { ...m, undo: undefined } : m),
    connectionId: chat.connectionId, model: chat.model, effort: chat.effort, speed: chat.speed, mode: chat.mode,
    projectId: chat.projectId, folder: chat.folder, worktree: chat.worktree,
    goal: whole && chat.claudeSessionId && chat.goal?.status === "open" && !chat.goal.codex ? { ...chat.goal, session: undefined } : undefined,
    forkedFrom: chat.id, panel: chat.panel, plugin: chat.plugin, fork: whole && !ownFolder(chat) ? { ...session(chat), from: chat.id, count: chat.messages.length } : undefined,
  };
}

export function forkSession(fork: Fork | undefined, chats: Conversation[], folder: string | undefined, codex: boolean, profile: Profile) {
  const from = fork && chats.find(c => c.id === fork.from);
  if (!from || from.folder !== folder || (fork.count !== undefined && from.messages.length !== fork.count)) return null;
  return localSession(fork, codex, profile);
}
