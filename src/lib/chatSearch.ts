import type { Conversation } from "./store";

type Msg = Conversation["messages"][number];
const typedText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/\s+/g, " "));
const plainText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/<[^>]*>/g, " ").replace(/^([\s>]*)#{1,6}\s+/gm, "$1").replace(/[*`]+/g, "").replace(/\b_([^_\s](?:[^_\n]*[^_\s])?)_\b/g, "$1").replace(/\s+/g, " "));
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

export function findTerm(c: Conversation, q: string): string {
  const lines = c.messages.flatMap(m => (m.content ?? "").split("\n").flatMap(content => {
    const line = { ...m, content };
    return m.role === "user" ? [visibleText(line), typedText(line)] : [visibleText(line)];
  })).map(text => text.toLowerCase());
  return [q, ...q.split(/\s+/).sort((a, b) => b.length - a.length)].find(term => lines.some(line => line.includes(term))) ?? q;
}
