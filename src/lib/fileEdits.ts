export interface FileEdit { text: string; version: string }

const storageKey = "alter.fileEdits";
const key = (cwd: string, file: string) => cwd + "\n" + file;
const edits = new Map<string, FileEdit>((() => {
  try { return Object.entries(JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, FileEdit>).filter(([, e]) => typeof e?.text === "string"); }
  catch { return []; }
})());
let timer: ReturnType<typeof setTimeout> | undefined;

const store = (failed?: () => void) => {
  clearTimeout(timer);
  timer = undefined;
  try {
    if (edits.size) localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(edits)));
    else localStorage.removeItem(storageKey);
  } catch { failed?.(); }
};
window.addEventListener("pagehide", () => { if (timer) store(); });

export const fileEdit = (cwd: string, file: string) => edits.get(key(cwd, file));

export function setFileEdit(cwd: string, file: string, edit?: FileEdit, failed?: () => void) {
  if (edit) edits.set(key(cwd, file), edit);
  else if (!edits.delete(key(cwd, file))) return;
  if (!edit) return store();
  timer ??= setTimeout(() => store(failed), 400);
}

export const editedFolders = () => [...edits.keys()].map(k => k.slice(0, k.indexOf("\n")));
export const editedFiles = (cwd: string) => [...edits.keys()].filter(k => k.startsWith(cwd + "\n")).map(k => k.slice(cwd.length + 1));
