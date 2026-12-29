import { goalOf, goalOver } from "./goal";
import type { Conversation } from "./store";

const day = 86_400_000;

export const lastUsed = (c: Conversation) =>
  Math.max(c.createdAt, c.lastAt ?? 0, c.keptAt ?? 0, c.messages[c.messages.length - 1]?.createdAt ?? 0);

const goalOpen = (c: Conversation) => {
  const goal = goalOf(c, !!c.goal?.codex);
  return !!goal && !goalOver(goal);
};

export const finishedChats = (chats: Conversation[], days: number, inUse: (c: Conversation) => boolean, now = Date.now()) =>
  chats.filter(c => !c.archived && !c.pinned && !c.unread && !c.snoozedUntil && !c.routineId && !c.queue?.length && !c.activeRun &&
    !c.peer && !goalOpen(c) && !(c.side && !c.side.closed) && c.messages.length > 0 && now - lastUsed(c) > days * day && !inUse(c));
