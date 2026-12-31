import { Fragment, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import type { Message } from "../lib/store";
import { Diff, diffLines } from "./AskCard";
import { IconChevronRight, IconReload } from "./Icons";
import WorkSection from "./WorkSection";

type Turn = {
  id: string;
  title: string;
  at: number;
  late: boolean;
  restore: boolean;
  count: number;
  files: { path: string; repo?: string; kind: "new" | "deleted" | "changed" }[];
  skipped: number;
  lost?: string[];
};
type Restored = { files: string[]; left: [string, string][] };
export type PutBackPlan = { from: string[]; files: string[]; left: string[]; elsewhere?: string[]; busy: boolean };

const storageKey = "alter.undoFolders";
const fileCount = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

export function restoredNote({ files: done, left }: Restored) {
  const names = left.slice(0, 5).map(([file, why]) => `${file} (${why})`).join(", ");
  const more = left.length > 5 ? ` and ${left.length - 5} more` : "";
  return [
    done.length ? `Put back ${fileCount(done.length)}.` : left.length ? "" : "These files were already back.",
    left.length ? `Left as ${left.length === 1 ? "it is" : "they are"}: ${names}${more}.` : "",
  ].filter(Boolean).join(" ");
}

export function useCheckpoints(chat: string | null) {
  const [turns, setTurns] = useState<Record<string, Turn[]>>({});
  const [folders, setFolders] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch { return {}; }
  });
  const finishing = useRef<Record<string, Promise<unknown>>>({});
  const load = async (id: string) => {
    const list = await invoke<Turn[] | null>("checkpoint_list", { chat: id }).catch(() => null);
    setTurns(old => list?.length || old[id]?.length ? { ...old, [id]: list ?? [] } : old);
  };
  useEffect(() => { if (chat) void load(chat); }, [chat]);
  const set = (folder: string, on: boolean) => setFolders(old => {
    const next = { ...old, [folder]: on };
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
    return next;
  });
  const start = async (id: string, folder: string, title: string, signal: AbortSignal): Promise<{ id?: string; note?: string; stop?: boolean }> => {
    if (folders[folder] === false) return {};
    await Promise.race([finishing.current[id], new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))]);
    if (signal.aborted) return {};
    const asked = folders[folder] === true;
    const fail = (why: string) => ({ note: `Could not get ready to undo this turn. ${why.replace(/[.\s]*$/, ".")}${asked ? "" : " This turn continues without it."}`, stop: asked });
    try {
      const started = await invoke<{ id?: string; why?: "not-git" | "ignored" | "slow" } | null>("checkpoint_start", { chat: id, cwd: folder, title, patient: asked });
      if (started?.id) return { id: started.id };
      if (started?.why === "slow") {
        if (asked) return fail("Reading this folder took too long");
        set(folder, false);
        return { note: "Undo is now off for this folder because reading it takes too long. You can switch it on again in the folder menu of the message box." };
      }
      if (started?.why && asked) return fail(started.why === "ignored" ? "Git ignores this folder" : "This folder does not use Git");
      return {};
    } catch (e) { return fail(String(e)); }
  };
  const finish = async (id: string, chatId: string) => {
    const finished = invoke("checkpoint_finish", { chat: chatId, id });
    finishing.current[chatId] = finished.catch(() => {});
    try { await finished; }
    finally { await load(chatId); }
  };
  const plan = async (id: string, messages: Message[]): Promise<PutBackPlan | undefined> => {
    const from = messages.flatMap(m => m.undo ?? []);
    if (!from.length || messages[0].followUpId) return;
    const found = await invoke<Omit<PutBackPlan, "from"> | null>("checkpoint_plan", { chat: id, from }).catch(() => null);
    return found?.files.length || found?.elsewhere?.length ? { ...found, from } : undefined;
  };
  const rewind = async (id: string, from: string[]) => {
    await finishing.current[id];
    try { return restoredNote(await invoke<Restored>("checkpoint_rewind", { chat: id, from })); }
    finally { await load(id); }
  };
  const forget = (id: string) => void invoke("checkpoint_forget", { chat: id }).catch(() => {});
  return { turns: (chat && turns[chat]) || [], load, on: (folder: string) => folders[folder] ?? true, set, start, finish, plan, rewind, forget };
}

export function useGit(folder: string | null) {
  const [plain, setPlain] = useState<string | null>(null);
  useEffect(() => {
    if (!folder) return;
    let live = true;
    void invoke("worktree_branch", { cwd: folder }).then(() => true, async e => {
      if (!/not a git repository/i.test(String(e))) return true;
      const repos = await invoke<unknown[] | null>("project_repos", { cwd: folder }).catch(() => null);
      return !!repos?.length;
    }).then(git => { if (live) setPlain(git ? null : folder); });
    return () => { live = false; };
  }, [folder]);
  return plain !== folder;
}

export function UndoSwitch({ folder, on, onChange }: { folder: string; on: boolean; onChange: (on: boolean) => void }) {
  const git = useGit(folder);
  return (
    <button role="switch" aria-checked={git && on} aria-label="Keep undo for file changes" disabled={!git} onClick={() => onChange(!on)}
      title={git ? "Remember the files before each turn, so you can put them back" : "Undo works in folders that use Git"}
      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-[var(--panel)] disabled:opacity-60">
      <span aria-hidden className="grid w-4 shrink-0 -scale-x-100 place-items-center"><IconReload /></span><span className="flex-1">Keep undo for file changes</span> <span className="text-[var(--txt-dim)]">{git ? on ? "On" : "Off" : "Needs Git"}</span>
    </button>
  );
}

export function PutBack({ plan, on, onChange }: { plan: PutBackPlan; on: boolean; onChange: (on: boolean) => void }) {
  const elsewhere = !!plan.elsewhere?.length && <p className={`mt-1 [overflow-wrap:anywhere]${plan.files.length ? " pl-6" : ""}`}>{plan.elsewhere.length === 1 ? "1 file in another folder stays as it is: " : `${plan.elsewhere.length} files in another folder stay as they are: `}{plan.elsewhere.slice(0, 5).join(", ")}{plan.elsewhere.length > 5 && " and more"}.</p>;
  if (!plan.files.length) return elsewhere;
  if (plan.busy) return <p className="mt-1">Another chat is working in this folder, so files cannot be put back now.</p>;
  return (
    <div className="mt-1.5">
      <label className="flex w-fit items-center gap-2 text-[var(--txt)]">
        <input type="checkbox" checked={on} onChange={event => onChange(event.target.checked)} className="accent-[var(--txt)]" />
        Also put back {fileCount(plan.files.length)} changed since then
      </label>
      {on && <ul className="mt-1 max-h-28 overflow-y-auto pl-6 font-mono text-xs [overflow-wrap:anywhere]">
        {plan.files.slice(0, 100).map(file => <li key={file}>{file}</li>)}
        {plan.files.length > 100 && <li>and {plan.files.length - 100} more</li>}
      </ul>}
      {on && plan.left.length > 0 && <p className="mt-1 pl-6">{plan.left.length === 1 ? "1 file stays as it is, because you or another chat changed it too." : `${plan.left.length} files stay as they are, because you or another chat changed them too.`}</p>}
      {on && elsewhere}
    </div>
  );
}

const small = "rounded-lg border border-[var(--bd)] px-2 py-1 text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50";

function FileReview({ chat, turn, file, disabled, working, undo }: { chat: string; turn: Turn; file: Turn["files"][number]; disabled: boolean; working: boolean; undo: () => void }) {
  const [preview, setPreview] = useState<[string, string] | "none">();
  const [error, setError] = useState("");
  const review = async () => {
    if (preview) return;
    try {
      setPreview(await invoke<[string, string] | null>("checkpoint_review", { chat, id: turn.id, file: file.path }) ?? "none");
      setError("");
    } catch (e) { setError(String(e)); }
  };
  return (
    <details className="group/file" onToggle={event => { if (event.currentTarget.open) void review(); }}>
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded-md py-1 hover:bg-[var(--panel)]">
        <span className="min-w-0 flex-1 font-mono text-xs leading-5 [overflow-wrap:anywhere]" title={file.path}>{file.repo ? file.path.slice(file.repo.length + 1) : file.path}</span>
        {file.kind !== "changed" && <span className="shrink-0 text-xs leading-5 text-[var(--txt-faint)]">{file.kind === "new" ? "New" : "Deleted"}</span>}
      </summary>
      {preview === "none" ? <p className="py-1 text-[var(--txt-dim)]">This file is binary or too large to show.</p>
        : preview && <Diff lines={diffLines(...preview).filter(line => line.text || !(line.sign === "-" ? preview[0] === "" : line.sign === "+" && preview[1] === ""))} />}
      {error && <p role="alert" className="py-1 text-[var(--danger)]">{error}</p>}
      {preview && <button className={small + " my-1.5"} disabled={disabled} aria-disabled={working} onClick={undo}>Undo this file</button>}
    </details>
  );
}

const when = (at: number) => {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], { ...(today ? {} : { day: "numeric", month: "short" }), hour: "numeric", minute: "2-digit" });
};

function TurnReview({ chat, turn, busy, changed }: { chat: string; turn: Turn; busy: boolean; changed: () => Promise<void> }) {
  const [shown, setShown] = useState(30);
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const undo = async (file?: string) => {
    if (busy || working) return;
    const one = !!file || turn.count === 1;
    const late = turn.late ? " Alter was closed during this turn, so this can include edits you made before it opened again." : "";
    if (!await confirmDialog([
      `Put ${file ?? fileCount(turn.count)} back to how ${one ? "it was" : "they were"} before this turn?`,
      `Edits you made during the turn go back too. ${one ? "If the file changed after the turn, it stays" : "Files that changed after the turn stay"} as ${one ? "it is" : "they are"}. ${file ? "If another chat changed this file at the same time, its edits go back too. " : ""}Commits stay.${late}`,
      "You can undo this step as well.",
    ].join("\n\n"), { confirmLabel: one ? "Put file back" : "Put files back", destructive: false })) return;
    setWorking(true);
    setNote("");
    setError("");
    try {
      setNote(restoredNote(await invoke<Restored>("checkpoint_restore", { chat, id: turn.id, file })));
      await changed();
    } catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  };
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-start gap-2 rounded-lg p-2 text-[length:var(--type-ui)] leading-5 hover:bg-[var(--panel)]">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="line-clamp-2 text-[var(--txt)]">{turn.restore ? "Files put back" : turn.title || "A turn"}</span>
          <span className="block text-xs text-[var(--txt-faint)]">{when(turn.at)} · {turn.count ? fileCount(turn.count) : "Nothing to undo"}</span>
        </span>
        <span aria-hidden className="grid h-5 shrink-0 place-items-center text-[var(--txt-faint)] group-open:rotate-90"><IconChevronRight /></span>
      </summary>
      <div className="px-2 pb-2">
        {turn.files.slice(0, shown).map((file, index, all) => <Fragment key={file.path}>
          {file.repo && all[index - 1]?.repo !== file.repo && <p className="pb-0.5 pt-1.5 text-xs text-[var(--txt-dim)] [overflow-wrap:anywhere]">{file.repo}</p>}
          <FileReview chat={chat} turn={turn} file={file} disabled={busy} working={working} undo={() => void undo(file.path)} />
        </Fragment>)}
        {turn.files.length > shown && <button className="py-1 text-[var(--txt-dim)] hover:text-[var(--txt)]" onClick={() => setShown(turn.files.length)}>Show {turn.files.length - shown} more</button>}
        {turn.count > turn.files.length && shown >= turn.files.length && <p className="py-1 text-[var(--txt-dim)]">And {turn.count - turn.files.length} more</p>}
        {turn.skipped > 0 && <p className="py-1 text-[var(--txt-dim)]">{fileCount(turn.skipped)} could not be saved and cannot be undone here.</p>}
        {!!turn.lost?.length && <p className="py-1 text-[var(--txt-dim)] [overflow-wrap:anywhere]">Alter could not read {turn.lost.join(", ")} after this turn, so changes there cannot be undone here.</p>}
        {note && <p role="status" className="py-1 text-[var(--txt-dim)] [overflow-wrap:anywhere]">{note}</p>}
        {error && <p role="alert" className="py-1 text-[var(--danger)]">{error}</p>}
        {turn.count > 0 && <button className={small + " mt-1.5"} disabled={busy} aria-disabled={working} title={busy ? "Wait for this chat to finish" : undefined} onClick={() => void undo()}>
          {working ? "Putting back…" : turn.restore ? "Undo this step" : "Undo this turn"}
        </button>}
      </div>
    </details>
  );
}

export function Checkpoints({ chat, turns, busy, changed }: { chat: string; turns: Turn[]; busy: boolean; changed: () => Promise<void> }) {
  const [shown, setShown] = useState(5);
  if (!turns.length) return null;
  return (
    <WorkSection label="Undo" count={turns.length}>
      {turns.slice(0, shown).map(turn => <TurnReview key={turn.id} chat={chat} turn={turn} busy={busy} changed={changed} />)}
      {turns.length > shown && <button className="px-2 py-1 text-[var(--txt-dim)] hover:text-[var(--txt)]" onClick={() => setShown(turns.length)}>Show {turns.length - shown} older</button>}
    </WorkSection>
  );
}
