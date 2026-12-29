import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { baseName } from "../lib/chatProject";
import { importSession, knownSessions, listSessions, sessionConnection, sessionKey, type SavedSession } from "../lib/importChats";
import type { Conversation, Settings } from "../lib/store";
import PanelClose from "./PanelClose";

const names = { claude: "Claude Code", codex: "Codex" };
const day = (at: number) => {
  const date = new Date(at);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};

export default function ImportChats({ settings, chats, onImport, onClose }: {
  settings: Settings;
  chats: Conversation[];
  onImport: (chats: Conversation[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [sessions, setSessions] = useState<SavedSession[]>();
  const [compressed, setCompressed] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const known = useMemo(() => knownSessions(chats), [chats]);
  const open = useRef(true);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    search.current?.focus();
    open.current = true;
    return () => { open.current = false; };
  }, []);
  useEffect(() => {
    listSessions().then((found) => { if (open.current) { setSessions(found.sessions); setCompressed(found.compressed); } })
      .catch((e) => { if (open.current) { setSessions([]); setError(String(e)); } });
  }, []);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (sessions ?? []).filter((s) => {
    const text = `${s.title} ${s.folder} ${names[s.agent]}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const toggle = (key: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const run = async () => {
    setBusy(true);
    setError("");
    const done: Conversation[] = [];
    const failed: string[] = [];
    let reason = "";
    for (const session of sessions!.filter((s) => picked.has(sessionKey(s)))) {
      try { done.push(await importSession(session, settings)); }
      catch (e) { failed.push(sessionKey(session)); reason = String(e); }
      if (!open.current) return;
    }
    if (done.length) onImport(done);
    if (!failed.length) return dialog.current?.close();
    setBusy(false);
    setPicked(new Set(failed));
    setError(`${failed.length === 1 ? "1 chat was" : `${failed.length} chats were`} not imported. ${reason}`);
  };
  const missing = (["claude", "codex"] as const).filter((agent) => sessions?.some((s) => s.agent === agent) && !sessionConnection(agent, settings));
  return (
    <dialog ref={dialog} aria-labelledby="import-title" onKeyDown={(e) => e.stopPropagation()} onClose={onClose}
      className="m-auto max-h-[88vh] w-[36rem] max-w-[92vw] overflow-hidden rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-0 text-sm text-[var(--txt)] shadow-2xl backdrop:bg-black/50">
      <div className="flex max-h-[88vh] flex-col p-5">
        <div className="flex shrink-0 items-center justify-between">
          <h2 id="import-title" className="text-base font-semibold">Import chats</h2>
          <PanelClose label="Close import" onClose={() => dialog.current?.close()} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <p className="mt-1 text-[0.8125rem] text-[var(--txt-dim)]">
            Continue a Claude Code or Codex conversation from this computer. Alter works on a copy, so the original does not change. The last 200 messages are shown.
          </p>
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title or folder" aria-label="Search conversations"
            className="mt-3 w-full rounded-lg border border-[var(--bd)] bg-[var(--input)] px-3 py-1.5 text-sm focus:outline-none focus:border-[var(--txt-faint)]" />
          <div className="mt-3 min-h-40 flex-1 overflow-y-auto" aria-busy={!sessions}>
            {!sessions ? <p role="status" className="px-2 py-3 text-[var(--txt-dim)]">Looking for conversations…</p>
              : !shown.length ? <p role="status" className="px-2 py-3 text-[var(--txt-dim)]">{sessions.length ? "No conversation matches." : "No Claude Code or Codex conversations found on this computer."}</p>
              : shown.map((s) => {
                const key = sessionKey(s);
                const here = known.has(key);
                return (
                  <label key={key} title={s.folder} className={`flex items-center gap-3 rounded-lg px-2 py-1.5 ${here ? "opacity-60" : "cursor-pointer hover:bg-[var(--panel)]"}`}>
                    <input type="checkbox" className="shrink-0 accent-[var(--txt-dim)]" checked={!here && picked.has(key)} disabled={here || busy} onChange={() => toggle(key)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{s.title}</span>
                      <span className="block truncate text-xs text-[var(--txt-dim)]">
                        {names[s.agent]} · {baseName(s.folder) || s.folder}{!s.folderExists && " · folder is gone, continues from the text only"}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-[var(--txt-dim)]">{here ? "In Alter" : day(s.at)}</span>
                  </label>
                );
              })}
          </div>
          {missing.length > 0 && <p className="mt-3 text-[0.8125rem] text-[var(--txt-dim)]">You have no {missing.map((a) => names[a]).join(" or ")} connection. Those chats continue on your default connection, from the text only.</p>}
          {compressed && <p className="mt-3 text-[0.8125rem] text-[var(--txt-dim)]">Older Codex conversations that Codex has compressed are not listed.</p>}
        </div>
        {error && <p role="alert" className="mt-3 max-h-24 shrink-0 overflow-y-auto break-words text-[0.8125rem] text-[var(--danger)]">{error}</p>}
        <div className="mt-4 flex shrink-0 justify-end gap-2">
          <button onClick={() => dialog.current?.close()} className="rounded-lg px-3 py-2 hover:bg-[var(--panel)]">Cancel</button>
          <button onClick={() => void run()} disabled={!picked.size || busy} className="rounded-lg bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
            {busy ? "Importing…" : picked.size > 1 ? `Import ${picked.size} chats` : "Import chat"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
