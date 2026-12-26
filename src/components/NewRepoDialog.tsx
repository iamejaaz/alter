import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useDialogFocus } from "../lib/dialogFocus";
import { repoAddress } from "../lib/repoAddress";
import { newId } from "../lib/store";
import { pickFolder } from "../lib/tools";
import { action, cancelAction, field } from "./SettingsRow";

const parentKey = "alter.repoParent";

export default function NewRepoDialog({ clone, near, onReady, onClose }: { clone: boolean; near?: string; onReady: (folder: string, name: string) => void; onClose: () => void }) {
  const box = useRef<HTMLFormElement>(null);
  const [link, setLink] = useState("");
  const [typedName, setName] = useState<string>();
  const [parent, setParent] = useState(() => localStorage.getItem(parentKey) ?? near?.replace(/[\\/]+[^\\/]+[\\/]*$/, "") ?? "");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const job = useRef("");
  const address = repoAddress(link);
  const name = typedName ?? (clone ? address.name : "");
  const stop = () => {
    if (!job.current) return onClose();
    void invoke("stop_clone", { id: job.current });
    setStep("Stopping…");
  };
  useDialogFocus(box, true, () => { if (!step) onClose(); });
  useEffect(() => () => { if (job.current) void invoke("stop_clone", { id: job.current }); }, []);
  const create = async () => {
    if (step) return;
    setError("");
    setStep(clone ? "Connecting…" : "Creating…");
    try {
      const args = { parent, name: name.trim() };
      let folder: string;
      if (clone) {
        const id = job.current = newId();
        const onProgress = new Channel<string>();
        onProgress.onmessage = line => { if (job.current === id) setStep(now => now === "Stopping…" ? now : line); };
        folder = await invoke<string>("clone_repo", { id, url: address.url, ...args, onProgress });
      } else folder = await invoke<string>("create_repo", args);
      job.current = "";
      try { localStorage.setItem(parentKey, parent); } catch {}
      onReady(folder, args.name);
    } catch (reason) {
      job.current = "";
      setStep("");
      setError(String(reason) === "Stopped." ? "" : String(reason));
    }
  };
  const choose = async () => {
    const dir = await pickFolder().catch(() => null);
    if (dir) setParent(dir);
  };
  const label = "mb-1 block text-[0.8125rem] text-[var(--txt-dim)]";
  const title = clone ? "Clone a repository" : "Create a repository";
  const plain = { autoComplete: "off", autoCapitalize: "off", autoCorrect: "off", spellCheck: false, disabled: !!step } as const;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={() => { if (!step) onClose(); }}>
      <form ref={box} role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); void create(); }}
        className="flex max-h-[85vh] w-[420px] max-w-[92vw] flex-col rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl animate-fade-up">
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--txt)]">{title}</h2>
            <p className="mt-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">{clone ? "Alter copies it to a new folder, adds a project for it and opens a chat there." : "Alter makes an empty Git repository, adds a project for it and opens a chat there."}</p>
          </div>
          {clone && <label className="block">
            <span className={label}>Repository link</span>
            <input aria-label="Repository link" value={link} onChange={event => setLink(event.target.value)} placeholder="https://… or owner/name on GitHub" {...plain} className={`${field} font-mono`} />
          </label>}
          <label className="block">
            <span className={label}>Folder name</span>
            <input aria-label="Folder name" value={name} onChange={event => setName(event.target.value)} {...plain} className={`${field} font-mono`} />
          </label>
          <div>
            <span className={label}>Put it in</span>
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--txt)] [direction:rtl] text-left" title={parent}><bdi>{parent || "No folder chosen"}</bdi></span>
              <button type="button" disabled={!!step} onClick={() => void choose()} className={action}>{parent ? "Change" : "Choose folder"}</button>
            </div>
          </div>
          {step && <p role="status" className="truncate text-[0.8125rem] tabular-nums text-[var(--txt-dim)]">{step}</p>}
          {error && <p role="alert" className="whitespace-pre-line text-[0.8125rem] text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button type="button" disabled={step === "Stopping…" || (!!step && !clone)} onClick={stop} className={cancelAction}>{step && clone ? "Stop" : "Cancel"}</button>
          <button type="submit" disabled={!!step || !parent || !name.trim() || (clone && !link.trim())} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
            {step ? clone ? "Cloning…" : "Creating…" : clone ? "Clone" : "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}
