import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDialogFocus } from "../lib/dialogFocus";
import SelectField from "./SelectField";
import { cancelAction, field } from "./SettingsRow";

export interface NewWorktree { cwd: string; branch?: string; from?: string; setup?: string }
interface Repo { name: string; folder: string }
interface Starts { current: string | null; latest: string[]; branches: string[] }

const storageKey = "alter.worktreeStarts";
const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, "");
const remembered = (): Record<string, string> => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch { return {}; }
};

export default function WorktreeDialog({ cwd, setup, onCreate, onClose }: { cwd: string; setup?: string; onCreate: (options: NewWorktree) => Promise<string | undefined>; onClose: () => void }) {
  const box = useRef<HTMLFormElement>(null);
  useDialogFocus(box, true, onClose);
  const [repos, setRepos] = useState<Repo[]>();
  const [repo, setRepo] = useState<Repo>();
  const [starts, setStarts] = useState<Starts>();
  const [from, setFrom] = useState("");
  const [branch, setBranch] = useState("");
  const [runSetup, setRunSetup] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const folder = repo?.name ? repo.folder : cwd;
  useEffect(() => {
    let live = true;
    void invoke<Repo[] | null>("project_repos", { cwd }).then(found => {
      if (!live) return;
      const list = found ?? [];
      const last = remembered()["repo:" + cwd];
      setRepos(list);
      setRepo(list.find(item => item.name === last) ?? list[0]);
      if (!list.length) setError("Attach a folder that uses Git, then try again.");
    }, e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [cwd]);
  useEffect(() => {
    if (!repo) return;
    let live = true;
    setStarts(undefined);
    setError("");
    void invoke<Starts>("worktree_starts", { cwd: folder }).then(found => {
      if (!live) return;
      const last = remembered()[folder] ?? "";
      setStarts(found);
      setFrom([...found.latest, ...found.branches].includes(last) ? last : "");
    }, e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [repo, folder]);
  const create = async () => {
    if (!starts || creating) return;
    setCreating(true);
    setError("");
    try { localStorage.setItem(storageKey, JSON.stringify({ ...remembered(), [folder]: from, ...(repo?.name ? { ["repo:" + cwd]: repo.name } : {}) })); } catch {}
    const failed = await onCreate({ cwd: folder, branch: branch.trim() || undefined, from: from || undefined, setup: runSetup ? setup : undefined });
    setCreating(false);
    if (failed) setError(failed);
  };
  const label = "mb-1 block text-[0.8125rem] text-[var(--txt-dim)]";
  const remote = from.startsWith("refs/remotes/");
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={onClose}>
      <form ref={box} role="dialog" aria-modal="true" aria-label="New chat in a worktree" onClick={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); void create(); }}
        className="flex max-h-[85vh] w-[420px] max-w-[92vw] flex-col rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl animate-fade-up">
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--txt)]">New chat in a worktree</h2>
            <p className="mt-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">The chat gets its own folder and branch. Your uncommitted changes stay where they are.</p>
          </div>
          {repos && (repos.length > 1 || !!repo?.name) && <div>
            <span className={label}>Repository</span>
            <SelectField title="Repository" value={repo?.name || "."} options={repos.map(item => ({ value: item.name || ".", label: item.name || "This folder" }))}
              onChange={name => setRepo(repos.find(item => (item.name || ".") === name))} />
          </div>}
          <div>
            <span className={label}>Start from</span>
            <SelectField title="Start from" value={from}
              options={[
                { value: "", label: "Current commit", description: starts?.current ? `On ${starts.current}` : undefined },
                ...(starts?.latest ?? []).map(ref => ({ value: ref, label: `Newest ${short(ref)}`, description: "Alter fetches it first" })),
                ...(starts?.branches ?? []).map(ref => ({ value: ref, label: short(ref), description: ref.startsWith("refs/remotes/") ? "Remote branch, fetched first" : "Local branch" })),
              ]} onChange={setFrom} />
          </div>
          <label className="block">
            <span className={label}>Branch name</span>
            <input aria-label="Branch name" value={branch} onChange={event => setBranch(event.target.value)} placeholder="Chosen for you if empty" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} className={`${field} font-mono`} />
          </label>
          {setup ? <label className="flex items-start gap-2 text-[0.8125rem] text-[var(--txt)]">
            <input type="checkbox" checked={runSetup} onChange={event => setRunSetup(event.target.checked)} className="mt-0.5 accent-[var(--txt)]" />
            <span className="min-w-0">Run the setup command<span className="mt-0.5 line-clamp-2 block font-mono text-xs text-[var(--txt-dim)] [overflow-wrap:anywhere]">{setup}</span></span>
          </label> : <p className="text-xs leading-snug text-[var(--txt-faint)]">To install packages in each new worktree by itself, add a setup command to the project in Settings.</p>}
          {error && <p role="alert" className="text-[0.8125rem] text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button type="button" onClick={onClose} className={cancelAction}>{creating ? "Close" : "Cancel"}</button>
          <button type="submit" disabled={!starts || creating} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
            {creating ? remote ? "Fetching and creating…" : "Creating…" : "Create worktree"}
          </button>
        </div>
      </form>
    </div>
  );
}
