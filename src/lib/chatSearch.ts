import type { Conversation } from "./store";

type Msg = Conversation["messages"][number];
const typedText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/\s+/g, " "));
const plainText = (m: Msg) => typedText(m).replace(/<[^>]*>/g, " ").replace(/[*_`#]+/g, "").replace(/\s+/g, " ");
const visibleText = (m: Msg) => plainText(m).replace(/\B!?\[([^\][]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1");

export const hasWords = (text: string, q: string) => {
  const low = text.toLowerCase();
  return q.split(/\s+/).every(word => low.includes(word));
};

export function messageSnippet(c: Conversation, q: string): string {
  const first = q.split(/\s+/)[0];
  for (const m of c.messages) {
    for (const text of m.role === "user" ? [visibleText(m), typedText(m)] : [visibleText(m), plainText(m)]) {
      if (!hasWords(text, q)) continue;
      const low = text.toLowerCase();
      const at = low.includes(q) ? low.indexOf(q) : low.indexOf(first);
      return (at > 20 ? "…" : "") + text.slice(Math.max(0, at - 20), at + q.length + 60);
    }
  }
  return "";
}
