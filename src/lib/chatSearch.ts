import type { Conversation } from "./store";

type Msg = Conversation["messages"][number];
const typedText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/\s+/g, " "));
const visibleText = (m: Msg) => typedText(m).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

export function messageSnippet(c: Conversation, q: string): string {
  for (const m of c.messages) {
    for (const text of m.role === "user" ? [visibleText(m), typedText(m)] : [visibleText(m)]) {
      const at = text.toLowerCase().indexOf(q);
      if (at >= 0) return (at > 20 ? "…" : "") + text.slice(Math.max(0, at - 20), at + q.length + 60);
    }
  }
  return "";
}
