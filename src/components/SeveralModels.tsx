import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { codexModels } from "../lib/api";
import { useDialogFocus } from "../lib/dialogFocus";
import { isClaudeCodeUrl, isCodexUrl, profileOf, PROVIDER_PRESETS, type Connection, type Conversation } from "../lib/store";
import { IconClose, IconPlus } from "./Icons";
import SelectField from "./SelectField";
import { cancelAction } from "./SettingsRow";

export interface ModelPick { id: string; model: string; name: string }
export interface SeveralStart { picks: ModelPick[]; repo?: string; setup?: string }
interface Repo { name: string; folder: string }
type Option = { value: string; label: string };
type Choice = { key: number; id: string; model: string };

const storageKey = "alter.severalModels";
const most = 4;
export const canEditFiles = (mode: Conversation["mode"]) => ["auto", "edits", "ask"].includes(mode ?? "auto");
export const hasTools = (c: Pick<Connection, "baseUrl">) => !/generativelanguage\.googleapis\.com/i.test(c.baseUrl);
const codexKey = (c: Connection) => String(profileOf(c));
const lastPicks = (): { id: string; model: string }[] => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter(p => typeof p?.id === "string" && typeof p.model === "string").slice(0, most) : [];
  } catch { return []; }
};

interface Props {
  message: string;
  connections: Connection[];
  labels: Map<string, string>;
  current?: { id: string; model: string };
  claudeModels: { id: string; label: string }[];
  mode: Conversation["mode"];
  cwd: string | null;
  setup?: string;
  onStart: (options: SeveralStart) => Promise<string | undefined>;
  onClose: () => void;
}

export default function SeveralModels({ message, connections, labels, current, claudeModels, mode, cwd, setup, onStart, onClose }: Props) {
  const box = useRef<HTMLFormElement>(null);
  const [starting, setStarting] = useState(false);
  const close = () => { if (!starting) onClose(); };
  useDialogFocus(box, true, close);
  const [codex, setCodex] = useState<Record<string, Option[]>>({});
  const [repos, setRepos] = useState<Repo[]>();
  const [repo, setRepo] = useState<Repo>();
  const [runSetup, setRunSetup] = useState(true);
  const [error, setError] = useState("");
  const nextKey = useRef(0);
  const byId = (id: string) => connections.find(c => c.id === id);
  const modelOf = (c: Connection) => c.model || (isClaudeCodeUrl(c.baseUrl) ? "claude-code" : isCodexUrl(c.baseUrl) ? "codex" : "");
  const optionsFor = (c: Connection, chosen: string): Option[] => {
    const preset = Object.values(PROVIDER_PRESETS).find(p => p.baseUrl.replace(/\/$/, "") === c.baseUrl.replace(/\/$/, ""))?.models ?? [];
    const list = isClaudeCodeUrl(c.baseUrl) ? claudeModels.map(m => ({ value: m.id, label: m.label }))
      : isCodexUrl(c.baseUrl) ? [{ value: "codex", label: "Default" }, ...(codex[codexKey(c)] ?? [])]
      : preset.map(model => ({ value: model, label: model }));
    const extra = [c.model, chosen].filter(model => model && !list.some(option => option.value === model));
    return [...list, ...[...new Set(extra)].map(model => ({ value: model, label: model }))];
  };
  const [choices, setChoices] = useState<Choice[]>(() => {
    const saved = lastPicks().filter(p => byId(p.id));
    const own = current && byId(current.id) ? [current] : [];
    const start = saved.length > 1 ? saved : [...own, ...connections.filter(c => c.id !== own[0]?.id).map(c => ({ id: c.id, model: modelOf(c) }))].slice(0, 2);
    const picks = start.length > 1 ? start : [...start, ...start];
    return picks.map(p => ({ ...p, key: nextKey.current++ }));
  });
  const wanted = [...new Set(choices.map(p => byId(p.id)).filter(c => c && isCodexUrl(c.baseUrl)).map(c => codexKey(c!)))].join();
  useEffect(() => {
    let live = true;
    for (const key of wanted.split(",").filter(k => k && !codex[k])) {
      void codexModels(profileOf(connections.find(c => isCodexUrl(c.baseUrl) && codexKey(c) === key)!)).then(models => {
        if (live) setCodex(all => ({ ...all, [key]: models.filter(m => m.id).map(m => ({ value: m.id, label: m.displayName || m.id })) }));
      }).catch(() => {});
    }
    return () => { live = false; };
  }, [wanted]);
  const edits = canEditFiles(mode);
  useEffect(() => {
    if (!edits || !cwd) return setRepos([]);
    let live = true;
    void invoke<Repo[] | null>("project_repos", { cwd }).then(found => {
      if (!live) return;
      setRepos(found ?? []);
      setRepo(found?.[0]);
    }, () => { if (live) setRepos([]); });
    return () => { live = false; };
  }, [cwd, edits]);
  const change = (key: number, next: Partial<Choice>) => setChoices(all => all.map(p => p.key === key ? { ...p, ...next } : p));
  const missingModel = choices.some(p => !p.model);
  const start = async () => {
    if (starting || !repos || missingModel) return;
    setStarting(true);
    setError("");
    try { localStorage.setItem(storageKey, JSON.stringify(choices.map(({ id, model }) => ({ id, model })))); } catch {}
    const failed = await onStart({
      picks: choices.map(({ id, model }) => {
        const c = byId(id)!;
        const label = optionsFor(c, model).find(option => option.value === model)?.label ?? model;
        return { id, model, name: label === "Default" ? labels.get(id) ?? c.name : label };
      }),
      repo: repo && (repo.name ? repo.folder : cwd!),
      setup: repo && runSetup ? setup : undefined,
    });
    setStarting(false);
    if (failed) setError(failed);
  };
  const label = "mb-1 block text-[0.8125rem] text-[var(--txt-dim)]";
  const readOnly = edits && repos && !repo;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={close}>
      <form ref={box} role="dialog" aria-modal="true" aria-label="Send to several models" onClick={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); void start(); }}
        className="flex max-h-[85vh] w-[540px] max-w-[92vw] flex-col rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl animate-fade-up">
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--txt)]">Send to several models</h2>
            <p className="mt-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">Each model gets this message in its own new chat and uses its own limits or credit.</p>
          </div>
          <p className="line-clamp-2 rounded-lg bg-[var(--panel-2)] px-3 py-2 text-[0.8125rem] leading-snug text-[var(--txt)] [overflow-wrap:anywhere]">{message}</p>
          <div className="space-y-2">
            {choices.map((choice, at) => {
              const connection = byId(choice.id)!;
              return (
                <div key={choice.key} role="group" aria-label={`Model ${at + 1}`} className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_1.75rem] items-center gap-2">
                  <SelectField title={`Connection ${at + 1}`} value={choice.id} options={connections.map(c => ({ value: c.id, label: labels.get(c.id) ?? c.name }))}
                    onChange={id => change(choice.key, { id, model: modelOf(byId(id)!) })} />
                  <SelectField title={`Model ${at + 1}`} value={choice.model} options={optionsFor(connection, choice.model)} onChange={model => change(choice.key, { model })} />
                  {choices.length > 2 ? <button type="button" aria-label={`Remove model ${at + 1}`} title="Remove" onClick={() => setChoices(all => all.filter(p => p.key !== choice.key))}
                    className="grid h-7 w-7 place-items-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"><IconClose /></button> : <span />}
                </div>
              );
            })}
            {choices.length < most && <button type="button" onClick={() => setChoices(all => [...all, { ...all[all.length - 1], key: nextKey.current++ }])}
              className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"><IconPlus />Add a model</button>}
          </div>
          {edits && repos && repos.length > 1 && <div>
            <span className={label}>Repository</span>
            <SelectField title="Repository" value={repo?.name || "."} options={repos.map(item => ({ value: item.name || ".", label: item.name || "This folder" }))}
              onChange={name => setRepo(repos.find(item => (item.name || ".") === name))} />
          </div>}
          {repo && setup && <label className="flex items-start gap-2 text-[0.8125rem] text-[var(--txt)]">
            <input type="checkbox" checked={runSetup} onChange={event => setRunSetup(event.target.checked)} className="mt-0.5 accent-[var(--txt)]" />
            <span className="min-w-0">Run the setup command in each<span className="mt-0.5 line-clamp-2 block font-mono text-xs text-[var(--txt-dim)] [overflow-wrap:anywhere]">{setup}</span></span>
          </label>}
          <p className="text-xs leading-snug text-[var(--txt-dim)]">
            {repo ? "Each chat works in its own worktree and branch, from the current commit. Your uncommitted changes are not in them."
              : readOnly ? `${cwd ? "This folder does not use Git" : "There is no Git folder here"}, so their edits cannot be kept apart. The chats start in Plan mode and only read.`
              : edits ? "Checking the folder…" : `The chats start in ${mode === "chat" ? "Chat only" : "Plan"} mode.`}
          </p>
          {error && <p role="alert" className="text-[0.8125rem] text-[var(--danger)] [overflow-wrap:anywhere]">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button type="button" disabled={starting} onClick={close} className={`${cancelAction} disabled:opacity-50`}>Cancel</button>
          <button type="submit" disabled={starting || !repos || missingModel} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">
            {starting ? repo ? "Creating worktrees…" : "Starting…" : `Send to ${choices.length} models`}
          </button>
        </div>
      </form>
    </div>
  );
}
