import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import { Diff, diffLines } from "./AskCard";

type Snapshot = { id: string; chat: string; folder: string; at: number; files: string[]; skipped: number };

export function useCheckpoints() {
  const [runs, setRuns] = useState<Snapshot[]>([]);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const on = (folder: string, isolated: boolean) => enabled[folder] ?? isolated;
  const toggle = async (folder: string, isolated: boolean) => {
    if (!on(folder, isolated) && await invoke("worktree_branch", { cwd: folder }).then(() => false, e => /not a git repository/i.test(String(e)))) return false;
    setEnabled(old => ({ ...old, [folder]: !(old[folder] ?? isolated) }));
    return true;
  };
  const finish = async (id: string, chat: string, folder: string, at: number) => {
    const [files, skipped] = await invoke<[string[], number]>("checkpoint_finish", { id });
    if (files.length) setRuns(old => [{ id, chat, folder, at, files, skipped }, ...old].slice(0, 8));
    return files.length ? 0 : skipped;
  };
  const restored = (id: string, file: string) => setRuns(old => old.map(run => run.id !== id ? run :
    { ...run, files: run.files.filter(f => f !== file) }).filter(run => run.files.length));
  return { runs, on, toggle, finish, restored };
}

function FileReview({ run, file, busy, restored }: { run: Snapshot; file: string; busy: boolean; restored: (id: string, file: string) => void }) {
  const [preview, setPreview] = useState<[string, string]>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const review = async () => {
    if (preview) return;
    try {
      setPreview(await invoke<[string, string]>("checkpoint_review", { id: run.id, file }));
    } catch (e) { setError(String(e)); }
  };
  const undo = async () => {
    if (!preview || busy || saving) return;
    if (!await confirmDialog(`Restore ${file} in ${run.folder} to its contents before this turn? This includes any edits made by other people or tools during the turn.`, { confirmLabel: "Restore file", destructive: true })) return;
    setSaving(true);
    try {
      await invoke("checkpoint_restore", { id: run.id, file });
      restored(run.id, file);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <details className="my-1" onToggle={event => { if (event.currentTarget.open) void review(); }}>
      <summary className="cursor-pointer break-all font-mono">{file}</summary>
      {preview && <>
        <Diff lines={diffLines(...preview)} />
        <button className="mt-2 rounded-lg border border-[var(--bd)] px-2 py-1 hover:bg-[var(--panel)] disabled:opacity-50" disabled={busy || saving} onClick={() => void undo()}>Undo file changes</button>
      </>}
      {error && <p role="alert" className="mt-1 text-[var(--danger)]">{error}</p>}
    </details>
  );
}

export function Checkpoints({ runs, busy, restored }: { runs: Snapshot[]; busy: boolean; restored: (id: string, file: string) => void }) {
  if (!runs.length) return null;
  return (
    <details className="max-h-[40%] shrink-0 overflow-auto border-b border-[var(--bd-soft)] px-5 pb-2 text-[0.8125rem]">
      <summary className="cursor-pointer">Review checkpoints ({runs.length})</summary>
      <p className="my-2 text-[var(--txt-dim)]">Tracked text files changed during each turn, including edits from other tools. Up to eight checkpoints are kept until you quit or reload.</p>
      {runs.map(run => <section key={run.id} className="mt-3">
        <h3 className="font-medium">{new Date(run.at).toLocaleString()} · {run.files.length} changed{run.skipped ? ` · ${run.skipped} skipped` : ""}</h3>
        {run.files.map(file => <FileReview key={file} run={run} file={file} busy={busy} restored={restored} />)}
      </section>)}
    </details>
  );
}
