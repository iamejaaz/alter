import { newId, type Attachment } from "./store";

export interface Stashed { id: string; at: number; input: string; attachments: Attachment[]; quote: string | null; from?: string }

const storageKey = "alter.stash";
const most = 50;

export function stashed(): Stashed[] {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(list) ? list.filter(s => s?.id && typeof s.input === "string" && Array.isArray(s.attachments)) : [];
  } catch { return []; }
}

export function putAside(draft: Omit<Stashed, "id" | "at">): { id: string } | { problem: string } {
  const list = stashed();
  if (list.length >= most) return { problem: `${most} messages are set aside already. Bring one back first.` };
  const id = newId();
  const attachments = draft.attachments.map(a => a.kind === "image" && a.stored ? { ...a, dataUrl: undefined } : a);
  try {
    localStorage.setItem(storageKey, JSON.stringify([{ ...draft, attachments, id, at: Date.now() }, ...list]));
    return { id };
  } catch { return { problem: "There is no room to set this message aside, so it stays here." }; }
}

export function dropStashed(id: string) {
  const list = stashed().filter(s => s.id !== id);
  if (list.length) localStorage.setItem(storageKey, JSON.stringify(list));
  else localStorage.removeItem(storageKey);
}

export const stashedFiles = () => stashed().flatMap(s => s.attachments);

export const stashLabel = (s: Stashed) => s.input.trim().split("\n")[0].slice(0, 120) || s.quote?.trim().split("\n")[0].slice(0, 120) || s.attachments.map(a => a.name).join(", ");
