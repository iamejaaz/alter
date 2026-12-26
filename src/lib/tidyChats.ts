import { goalOf } from "./goal";
import type { Conversation } from "./store";

const day = 86_400_000;

export const lastUsed = (c: Conversation) =>
  Math.max(c.createdAt, c.lastAt ?? 0, c.keptAt ?? 0, c.messages[c.messages.length - 1]?.createdAt ?? 0);

export const finishedChats = (chats: Conversation[], days: number, inUse: (c: Conversation) => boolean, now = Date.now()) =>
  chats.filter(c => !c.archived && !c.pinned && !c.unread && !c.snoozedUntil && !c.routineId && !c.queue?.length && !c.activeRun &&
    !c.peer && (goalOf(c, !!c.goal?.codex)?.status ?? "met") === "met" && !(c.side && !c.side.closed) && c.messages.length > 0 && now - lastUsed(c) > days * day && !inUse(c));
