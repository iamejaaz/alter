import { newId, storedAttachment, type Attachment } from "./store";

const storageKey = "alter.draftFiles";
const longPaste = 32_000;
const longestPaste = 200_000;
const mostSaved = 2_000_000;

export function pastedText(text: string, attached: Attachment[]): Attachment | undefined {
  if (text.length < longPaste || text.length > longestPaste) return;
  const count = attached.filter(a => a.pasted).length;
  const lines = text.replace(/\r?\n$/, "").split("\n").length;
  return {
    id: newId(), kind: "text", name: `pasted-text${count ? `-${count + 1}` : ""}.txt`, text, pasted: true,
    excerpt: `${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"}`,
  };
}

let saved = "";

export function saveDraftFiles(drafts: [string, Attachment[]][]) {
  let room = mostSaved;
  const lost = (a: Attachment) => ({ id: a.id, kind: a.kind, name: a.name, lost: true });
  const kept = (a: Attachment) => {
    const size = a.text?.length ?? 0;
    if (size > room || (a.kind === "image" && !a.stored)) return lost(a);
    room -= size;
    return storedAttachment(a);
  };
  const files = drafts.map(([id, list]): [string, Attachment[]] => [id, list.filter(a => a.comment === undefined)]).filter(([, list]) => list.length);
  const key = files.map(([id, list]) => [id, ...list.map(a => a.id)].join()).join(";");
  if (key === saved) return;
  saved = key;
  const write = (keep: (a: Attachment) => object) => localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(files.map(([id, list]) => [id, list.map(keep)]))));
  if (!files.length) return localStorage.removeItem(storageKey);
  try {
    write(kept);
  } catch {
    localStorage.removeItem(storageKey);
    try { write(lost); } catch {}
  }
}

export function loadDraftFiles(): Record<string, { files: Attachment[]; lost: string[] }> {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    saved = "?";
    return Object.fromEntries(Object.entries(stored).map(([id, value]) => {
      const list: (Attachment & { lost?: boolean })[] = Array.isArray(value) ? value.filter(a => a?.id && a.name && a.kind) : [];
      return [id, { files: list.filter(a => !a.lost), lost: list.filter(a => a.lost).map(a => a.name) }];
    }));
  } catch {
    return {};
  }
}
