import type { Conversation } from "./store";

type Msg = Conversation["messages"][number];
const typedText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/\s+/g, " "));
const plainText = (m: Msg) => (m.hidden ? "" : (m.content ?? "").replace(/<[^>]*>/g, " ").replace(/^([\s>]*)#{1,6}\s+/gm, "$1").replace(/[*`]+/g, "").replace(/\b_([^_\s](?:[^_\n]*[^_\s])?)_\b/g, "$1").replace(/\s+/g, " "));
const visibleText = (m: Msg) => plainText(m).replace(/\B!?\[([^\][]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1");

const accented = /[^\x00-\x7f]/;
export const fold = (text: string) =>
  (accented.test(text) ? text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/[\u02bc\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"') : text).toLowerCase().replace(/ς/g, "σ");

export function foldPlaces(text: string) {
  if (!accented.test(text) || !/\p{M}/u.test(text.normalize("NFD")) && !/[\u1160-\u11ff]/.test(text)) return { low: fold(text), at: (i: number) => i };
  let low = "";
  const places: number[] = [];
  for (const { 0: part, index } of text.matchAll(/[^\p{M}\u1160-\u11ff][\p{M}\u1160-\u11ff]*|[\p{M}\u1160-\u11ff]+/gu)) {
    const folded = fold(part);
    for (let i = 0; i < folded.length; i++) places.push(index! + (folded.length === part.length ? i : 0));
    low += folded;
  }
  places.push(text.length);
  return { low, at: (i: number) => places[i] };
}

const words = (q: string) => fold(q).split(/\s+/);

export const hasWords = (text: string, q: string) => {
  const low = fold(text);
  return words(q).every(word => low.includes(word));
};

export const missingWords = (text: string, q: string) => {
  const low = fold(text);
  return q.split(/\s+/).filter(word => !low.includes(fold(word))).join(" ");
};

export function messageSnippet(c: Conversation, q: string): string {
  const phrase = fold(q);
  const first = words(q)[0];
  for (const m of c.messages) {
    for (const text of m.role === "user" ? [visibleText(m), typedText(m)] : [visibleText(m), plainText(m)]) {
      if (!hasWords(text, q)) continue;
      const { low, at: place } = foldPlaces(text);
      const at = place(Math.max(0, low.indexOf(low.includes(phrase) ? phrase : first)));
      return (at > 20 ? "…" : "") + text.slice(Math.max(0, at - 20), at + q.length + 60);
    }
  }
  return "";
}

export function findTerm(c: Conversation, q: string): string {
  const lines = c.messages.flatMap(m => (m.content ?? "").split("\n").flatMap(content => {
    const line = { ...m, content };
    return m.role === "user" ? [visibleText(line), typedText(line)] : [visibleText(line)];
  })).map(fold);
  return [q, ...q.split(/\s+/).sort((a, b) => b.length - a.length)].find(term => lines.some(line => line.includes(fold(term)))) ?? q;
}
