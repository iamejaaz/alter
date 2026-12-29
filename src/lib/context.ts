import { contextWindowFor } from "./models";
import type { Conversation } from "./store";

export type ChatCost = { usd: number; session: string; seen: number };

export function addCost(cost: ChatCost | undefined, session: string | null | undefined, total: number | null): ChatCost | undefined {
  if (total == null || !Number.isFinite(total) || total < 0) return cost;
  const id = session ?? "";
  const seen = cost?.session === id && total >= cost.seen ? cost.seen : 0;
  return { usd: (cost?.usd ?? 0) + total - seen, session: id, seen: total };
}

export const costText = (usd: number) => usd < 0.01 ? "Less than $0.01" : `$${usd.toFixed(2)}`;

export function contextUse(chat: Conversation, model: string, claude: boolean, estimate: number, api?: { usage: Conversation["httpUsage"] }) {
  const id = chat.model ?? model;
  const usage = api?.usage && !chat.messages.some(m => m.summary && (m.createdAt ?? 0) > api.usage!.readAt) ? api.usage.tokens : undefined;
  const last = !api ? chat.lastTokens : usage?.input && usage.input + (usage.output ?? 0);
  const reading = !api && last ? chat.messages.slice(-4).reverse().find((m) => m.localUsage)?.localUsage : undefined;
  const window = reading?.model === id && reading.used === last ? reading.capacity : contextWindowFor(id, claude);
  const used = last || estimate;
  return { used, window, read: !!last, pct: window ? Math.min(100, Math.round((used / window) * 100)) : null };
}
