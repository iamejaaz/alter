import type { Conversation, Message } from "./store";

export interface Tail {
  rev: string;
  count: number;
  from: number;
  messages: Message[];
  set: Partial<Conversation>;
  gone: string[];
}

export function tailOf(base: Conversation, conv: Conversation): Omit<Tail, "rev"> {
  const shared = Math.min(base.messages.length, conv.messages.length);
  let from = 0;
  while (from < shared && base.messages[from] === conv.messages[from]) from++;
  const [old, now] = [base as unknown as Record<string, unknown>, conv as unknown as Record<string, unknown>];
  const set: Record<string, unknown> = {};
  const gone: string[] = [];
  for (const key of new Set([...Object.keys(old), ...Object.keys(now)])) {
    if (key === "messages" || old[key] === now[key]) continue;
    if (now[key] === undefined) gone.push(key);
    else set[key] = now[key];
  }
  return { count: base.messages.length, from, messages: conv.messages.slice(from), set, gone };
}

export function withTail(base: Conversation, tail: Tail): Conversation {
  if (tail.count !== base.messages.length) return base;
  const next = { ...base, ...tail.set, messages: [...base.messages.slice(0, tail.from), ...tail.messages] } as unknown as Record<string, unknown>;
  for (const key of tail.gone) delete next[key];
  return next as unknown as Conversation;
}

export function withUnread(order: string[], disk: string[], unread: ReadonlySet<string>): string[] {
  if (!unread.size) return order;
  const out = [...order];
  disk.forEach((id, i) => {
    if (!unread.has(id) || out.includes(id)) return;
    let before = i - 1;
    while (before >= 0 && !out.includes(disk[before])) before--;
    out.splice(before < 0 ? 0 : out.indexOf(disk[before]) + 1, 0, id);
  });
  return out;
}
