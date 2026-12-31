import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { baseName } from "../lib/chatProject";
import { confirmDialog } from "../lib/confirm";
import { changedText, commitsText, ignoredNames, inFolder, lossText, removeWorktree, type WorktreeState } from "../lib/worktrees";
import { busyProjectShells, projectShells } from "../lib/projectShell";
import { FILES } from "./OpenIn";
import Row, { action } from "./SettingsRow";

interface Entry { path: string; branch: string; repo: string | null }
export interface WorktreeChat { id: string; title: string; folder?: string; archived?: boolean; busy: boolean }

const sizeText = (bytes: number) => bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

export default function Worktrees({ chats, unread, onRelease }: { chats: WorktreeChat[]; unread: boolean; onRelease: (path: string) => void }) {
  const [list, setList] = useState<Entry[]>();
  const [states, setStates] = useState<Record<string, WorktreeState | string>>({});
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const round = useRef(0);
  const load = async () => {
    const mine = ++round.current;
    const live = () => mine === round.current;
    try {
      const found = await invoke<Entry[] | null>("worktree_list") ?? [];
      if (!live()) return;
      setList(found);
      const read = async (cmd: string, done: (path: string, value: never) => void, failed: (path: string, why: string) => void) => {
        const left = found.filter(entry => entry.repo);
        await Promise.all([0, 1, 2].map(async () => {
          for (let entry = left.shift(); entry && live(); entry = left.shift()) {
            const { path } = entry;
            await invoke<never>(cmd, { path }).then(value => { if (live()) done(path, value); }, why => { if (live()) failed(path, String(why)); });
          }
        }));
      };
      await read("worktree_state", (path, state) => setStates(old => ({ ...old, [path]: state })), (path, why) => setStates(old => ({ ...old, [path]: why })));
      await read("worktree_size", (path, size) => setSizes(old => ({ ...old, [path]: size })), () => {});
    } catch (e) { if (live()) setError(String(e)); }
  };
  useEffect(() => () => { round.current++; }, []);
  const toggle = () => {
    setOpen(!open);
    setNote("");
    setError("");
    if (open) round.current++;
    else void load();
  };
  const info = (entry: Entry) => {
    const users = chats.filter(chat => inFolder(chat.folder, entry.path));
    const state = states[entry.path];
    const ready = typeof state === "object" ? state : undefined;
    const why = !entry.repo ? "Its repository was moved or deleted" : users.some(chat => chat.busy) ? "A chat is working here"
      : typeof state === "string" ? state : ready?.changes ? changedText(ready.changes) : ready?.problem;
    return { users, ready, why, can: !!ready && !why, spare: !!ready && !why && !ready.commits && !(unread && !users.length) && users.every(chat => chat.archived) };
  };
  const remove = async (entries: Entry[]) => {
    const rows = entries.map(entry => ({ entry, ...info(entry) })).filter(row => row.can);
    if (!rows.length || working) return;
    for (const chat of rows.flatMap(row => row.users)) {
      if (await busyProjectShells(projectShells(chat.id))) return setError(`A program is running in the terminal of “${chat.title}”. Stop it first.`);
    }
    const chatNames = rows.flatMap(row => row.users.map(chat => `“${chat.title}”`));
    const affected = chatNames.length ? `\n\n${chatNames.slice(0, 3).join(", ")}${chatNames.length > 3 ? ` and ${chatNames.length - 3} more` : ""} cannot work in ${rows.length === 1 ? "this folder" : "these folders"} again. The messages stay.` : "";
    const question = rows.length === 1 ? `Remove the worktree ${rows[0].entry.branch || rows[0].entry.path}?` : `Remove ${rows.length} worktrees?`;
    if (!await confirmDialog(`${question}\n\n${rows.length === 1 ? lossText([rows[0].ready!]) : lossText(rows.map(row => row.ready!)).replace("Its commits are", "Their commits are").replace("so the branch goes", "so the branches go")}${affected}`, { confirmLabel: rows.length === 1 ? "Remove worktree" : "Remove worktrees", destructive: true })) return;
    setWorking(true);
    setNote("");
    setError("");
    const failed: string[] = [];
    let last = "";
    for (const { entry } of rows) {
      onRelease(entry.path);
      try { last = await removeWorktree(entry.path); }
      catch (e) { failed.push(`${entry.branch || entry.path}: ${String(e)}`); }
    }
    const done = rows.length - failed.length;
    setNote(done > 1 ? `${done} worktrees removed.` : last);
    setError(failed.join("\n"));
    setWorking(false);
    await load();
  };
  const spare = (list ?? []).filter(entry => info(entry).spare);
  return (
    <Row title="Worktrees" desc="Separate folders Alter made for parallel chats. See what is in them and remove the ones you no longer need."
      control={<button className={action} aria-expanded={open} onClick={toggle}>{open ? "Hide" : "Show"}</button>}>
      {open && <div>
        {!list && !error && <p className="text-[0.8125rem] text-[var(--txt-dim)]">Reading worktrees…</p>}
        {list && !list.length && <p className="text-[0.8125rem] text-[var(--txt-dim)]">No worktrees.</p>}
        {!!list?.length && <ul className="divide-y divide-[var(--bd-soft)] rounded-xl border border-[var(--bd)]">
          {list.map(entry => {
            const { users, ready, why, can } = info(entry);
            const size = sizes[entry.path];
            return (
              <li key={entry.path} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1 text-[0.8125rem] leading-snug" title={entry.path}>
                  <p className="truncate text-[var(--txt)]">{entry.branch || baseName(entry.path)}</p>
                  <p className="truncate text-[var(--txt-dim)]">{[entry.repo && baseName(entry.repo), users.length ? users.map(chat => chat.title + (chat.archived ? " (archived)" : "")).join(", ") : unread ? "Maybe used by a chat that could not be opened" : "No chat", size !== undefined && sizeText(size)].filter(Boolean).join(" · ")}</p>
                  <p className={can ? "text-[var(--txt-faint)]" : "text-[var(--txt-dim)]"}>{why || (!ready ? "Checking…" : [ready.commits && commitsText(ready.commits), ignoredNames([ready]) && `Files Git ignores: ${ignoredNames([ready])}`].filter(Boolean).join(" · ") || "Nothing to lose")}</p>
                </div>
                {!entry.repo ? <button className={action} onClick={() => { setError(""); void invoke("media_reveal", { path: entry.path }).catch(e => setError(String(e))); }}>Show in {FILES}</button>
                : <button className={action} disabled={!can || working} title={can ? undefined : why || "Checking"} onClick={() => void remove([entry])}>Remove</button>}
              </li>
            );
          })}
        </ul>}
        {spare.length > 1 && <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-[0.8125rem] text-[var(--txt-dim)]">{spare.length} have no changes or commits of their own and no open chat.</p>
          <button className={action} disabled={working} onClick={() => void remove(spare)}>{working ? "Removing…" : `Remove these ${spare.length}`}</button>
        </div>}
        {note && <p role="status" className="mt-3 text-[0.8125rem] text-[var(--txt-dim)]">{note}</p>}
        {error && <p role="alert" className="mt-3 whitespace-pre-wrap text-[0.8125rem] text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
      </div>}
    </Row>
  );
}
