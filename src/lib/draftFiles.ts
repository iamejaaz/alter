import { newId, type Attachment } from "./store";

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

const kept = (files: Attachment[]) => files.filter(a => a.pasted || a.kind === "file");
let saved = "";

export function saveDraftFiles(drafts: [string, Attachment[]][]) {
  let room = mostSaved;
  const fits = (a: Attachment) => {
    const size = a.text?.length ?? 0;
    if (size > room) return false;
    room -= size;
    return true;
  };
  const files = drafts.map(([id, list]): [string, Attachment[]] => [id, kept(list).filter(fits)]).filter(([, list]) => list.length);
  const key = files.map(([id, list]) => [id, ...list.map(a => a.id)].join()).join(";");
  if (key === saved) return;
  saved = key;
  try {
    if (files.length) localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(files)));
    else localStorage.removeItem(storageKey);
  } catch {
    localStorage.removeItem(storageKey);
  }
}

export function loadDraftFiles(): Record<string, Attachment[]> {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    const files = Object.entries(stored).map(([id, list]) => [id, Array.isArray(list) ? list.filter(a => a?.id && a.name && a.kind) : []]);
    saved = "?";
    return Object.fromEntries(files);
  } catch {
    return {};
  }
}
