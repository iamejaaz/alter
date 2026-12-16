import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IconArrowUp, IconChevronRight, IconClose } from "./Icons";

export interface PrMeta {
  key: string;
  repo: string;
  number: number;
  title: string;
  branch: string;
  headSha: string;
  additions: number;
  deletions: number;
  state: string;
  isDraft: boolean;
  reviewDecision: string | null;
  url: string;
  ci: "passing" | "failing" | "pending" | "none";
  ciPassed: number;
  ciTotal: number;
  threads: number;
  events: string[];
  feedbackOk: boolean;
}

interface Watch {
  autoFix?: boolean;
  autoMerge?: boolean;
  autoArchive?: boolean;
  chatId?: string;
  handled?: string[];
}

const CI_DOT: Record<string, string> = {
  passing: "bg-green-500",
  failing: "bg-red-500",
  pending: "bg-amber-400 animate-pulse",
  none: "bg-[var(--txt-faint)]",
};

const CI_LABEL: Record<string, string> = {
  passing: "Passing",
  failing: "Failing",
  pending: "In progress",
  none: "No checks",
};

// A closed PR has no checks left to watch and nothing to fix, so the chip
// switches to a single state word on a tinted row, the way Claude shows it.
const CLOSED_STYLE: Record<string, { row: string; ink: string; dim: string; label: string }> = {
  MERGED: {
    row: "border-violet-500/25 bg-violet-500/12",
    ink: "text-violet-300",
    dim: "text-violet-300/60",
    label: "Merged",
  },
  CLOSED: {
    row: "border-red-500/25 bg-red-500/10",
    ink: "text-red-300",
    dim: "text-red-300/60",
    label: "Closed",
  },
};

const loadWatch = (): Record<string, Watch> => {
  try {
    return JSON.parse(localStorage.getItem("alter.prWatch") || "{}");
  } catch {
    return {};
  }
};

export function usePrMonitor(
  keys: string[],
  chatId: string | null,
  chats: { id: string; prs?: string[]; prsHidden?: string[] }[],
  enqueue: (id: string, pr: PrMeta) => void,
  dismiss: (key: string) => void,
) {
  const [metas, setMetas] = useState<PrMeta[]>([]);
  const [watch, setWatch] = useState<Record<string, Watch>>(loadWatch);
  const ref = useRef(watch);
  const setFlag = (key: string, patch: Watch) => {
    const next = { ...ref.current, [key]: { ...ref.current[key], ...patch } };
    ref.current = next;
    setWatch(next);
    try {
      localStorage.setItem("alter.prWatch", JSON.stringify(next));
    } catch (err) {
      console.warn("Could not save PR monitoring preferences", err);
    }
  };
  const owners = new Map<string, string>();
  for (const [key, w] of Object.entries(watch)) {
    if (!w.autoFix) continue;
    const matches = chats.filter(c => !c.prsHidden?.includes(key) &&
      (w.chatId ? c.id === w.chatId : c.prs?.includes(key)));
    if (matches.length === 1) owners.set(key, matches[0].id);
    else if (!w.chatId && matches.length === 0 && chatId && keys.includes(key)) owners.set(key, chatId);
  }
  const callbacks = useRef({ enqueue, dismiss, owners, keys });
  callbacks.current = { enqueue, dismiss, owners, keys };
  const refs = [...new Set([...owners.keys(), ...keys])];
  useEffect(() => {
    let live = true;
    let timer: number;
    const poll = async () => {
      for (let i = 0; live && i < refs.length; i += 12) {
        const batch = refs.slice(i, i + 12);
        const rows = await invoke<PrMeta[]>("pr_meta", { refs: batch }).catch(() => null);
        if (!live || !rows) continue;
        setMetas(old => {
          const byKey = new Map([...old, ...rows].map(p => [p.key, p]));
          return refs.flatMap(key => byKey.get(key) ?? []);
        });
        for (const p of rows) {
          const w = ref.current[p.key];
          if (!w) continue;
          const current = callbacks.current;
          if (p.state !== "OPEN") {
            if (w.autoArchive && current.keys.includes(p.key)) current.dismiss(p.key);
            if (w.autoFix) setFlag(p.key, { autoFix: false, handled: [] });
            continue;
          }
          const owner = current.owners.get(p.key);
          if (!owner || !w.autoFix) continue;
          const seen = new Set(w.handled);
          if (!p.events?.some(event => !seen.has(event))) continue;
          current.enqueue(owner, p);
          setFlag(p.key, { chatId: owner, handled: [...new Set([...seen, ...p.events])].slice(-600) });
        }
      }
      if (live && refs.length) timer = window.setTimeout(poll, 45000);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [refs.join(","), [...owners.keys()].join(",")]);
  return { metas, watch, setFlag, chatId, owners };
}

export default function PrChips({
  keys, onDismiss, onFixComments, monitor,
}: {
  keys: string[];
  onDismiss: (key: string) => void;
  onFixComments: (pr: PrMeta) => void;
  monitor: ReturnType<typeof usePrMonitor>;
}) {
  const { metas, watch, setFlag, chatId } = monitor;
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [mergeErr, setMergeErr] = useState<Record<string, string>>({});

  const byKey = new Map(metas.map(p => [p.key, p]));
  const visible = expanded ? keys : keys.slice(-2);
  const hidden = keys.length - visible.length;

  return (
    <section aria-label="Pull requests" className="mb-3 flex flex-col gap-1.5 text-xs">
      {visible.map((key) => {
        const p = byKey.get(key);
        const hide = chatId && (
          <button
            onClick={() => onDismiss(key)}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
            aria-label={`Hide pull request #${key.split("#")[1]}`}
            title="Stop tracking in this chat"
          >
            <IconClose />
          </button>
        );
        if (!p) return (
          <div key={key} className="flex items-center gap-1 rounded-lg border border-[var(--bd-soft)] p-2">
            <button className="min-w-0 flex-1 truncate text-left" onClick={() => void invoke("open_external", { url: `https://github.com/${key.replace("#", "/pull/")}` }).catch(() => {})}>{key}</button>
            {hide}
          </div>
        );
        const w = watch[p.key] ?? {};
        const done = CLOSED_STYLE[p.state];
        return (
          <div
            key={p.key}
            className={`flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5 ${
              done ? done.row : "border-[var(--bd-soft)] bg-[var(--panel)]"
            }`}
          >
            <button
              onClick={() => void invoke("open_external", { url: p.url }).catch(() => {})}
              className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left"
              title={p.title}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 fill-none stroke-current stroke-2 ${done ? done.ink : p.isDraft ? "text-[var(--txt-faint)]" : "text-green-500"}`}>
                <circle cx="6" cy="6" r="2.5" />
                <circle cx="6" cy="18" r="2.5" />
                <circle cx="18" cy="18" r="2.5" />
                <path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2" />
              </svg>
              <span className={`shrink-0 font-semibold tabular-nums ${done ? done.ink : "text-[var(--txt)]"}`}>#{p.number}</span>
              <span className={`truncate ${done ? done.dim : "text-[var(--txt-faint)]"}`}>{p.repo}</span>
            </button>
            {hide}
            <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5">
              <span className={`min-w-0 flex-1 truncate ${done ? done.ink : "text-[var(--txt-dim)]"}`} title={p.branch}>{p.branch}</span>
              {done ? (
                <span className={`shrink-0 ${done.ink}`}>{done.label}</span>
              ) : (
                <span className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-[var(--composer)] px-1.5 font-mono text-xs tabular-nums">
                  <span className="text-green-400 [[data-theme=light]_&]:text-green-700">+{p.additions}</span>
                  <span className="text-red-400 [[data-theme=light]_&]:text-red-700">−{p.deletions}</span>
                </span>
              )}
              {!done && <button
                onClick={() => setOpen(open === p.key ? null : p.key)}
                className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-[var(--composer)] px-1.5 text-xs text-[var(--txt-dim)] hover:text-[var(--txt)]"
                aria-expanded={open === p.key}
                title={`${p.ciPassed}/${p.ciTotal} checks passed`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${CI_DOT[p.ci]}`} />
                CI
                <span aria-hidden="true" className={open === p.key ? "-rotate-90" : "rotate-90"}><IconChevronRight /></span>
              </button>}
            </div>
            {!done && open === p.key && (
              <div className="w-full min-w-0 border-t border-[var(--bd-soft)] pt-1.5 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 pl-2 pb-1">
                  <span className="flex-1 text-[var(--txt-faint)]">CI monitoring</span>
                  <button
                    onClick={() => void invoke("open_external", { url: `${p.url}/checks` }).catch(() => {})}
                    className="grid h-6 w-6 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                    title="Open the checks on GitHub"
                  >
                    <span className="rotate-45"><IconArrowUp /></span>
                  </button>
                </div>
                <div className="flex items-center gap-2 px-2 py-1 text-[var(--txt)]">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${CI_DOT[p.ci]}`} />
                  <span className="flex-1">{CI_LABEL[p.ci]}</span>
                  {p.ciTotal > 0 && <span className="tabular-nums text-[var(--txt-faint)]">{p.ciTotal}</span>}
                </div>
                {w.autoFix && !w.chatId && !monitor.owners.has(p.key) && (
                  <button className="px-2 text-xs text-amber-500" onClick={() => chatId && setFlag(p.key, { chatId })}>
                    Use this chat for Auto-fix
                  </button>
                )}
                {p.feedbackOk === false && <p className="px-2 text-xs text-amber-500">Couldn’t load comments. Retrying automatically.</p>}
                {chatId && p.threads > 0 && (
                  <button
                    onClick={() => {
                      setOpen(null);
                      onFixComments(p);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-[var(--panel-2)]"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    <span className="flex-1 text-[var(--txt)]">Review comments</span>
                    <span className="tabular-nums text-[var(--txt-faint)]">{p.threads}</span>
                  </button>
                )}
                <div className="my-1.5 border-t border-[var(--bd-soft)]" />
                {(
                  [
                    ["autoFix", "Auto-fix CI & address comments"],
                    ["autoMerge", "Auto-merge when ready"],
                    ["autoArchive", "Auto-archive after PR merge or close"],
                  ] as [keyof Watch, string][]
                ).map(([flag, label]) => (
                  <label
                    key={flag}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-[var(--panel-2)]"
                  >
                    <input
                      type="checkbox"
                      disabled={flag === "autoFix" && !chatId}
                      checked={!!w[flag]}
                      onChange={(e) => {
                        setFlag(p.key, flag === "autoFix"
                          ? { autoFix: e.target.checked, chatId: chatId ?? undefined }
                          : { [flag]: e.target.checked });
                        // GitHub owns the merge queue: turning the toggle on hands
                        // it the PR, so Alter never polls to merge.
                        if (flag === "autoMerge") {
                          const on = e.target.checked;
                          setMergeErr((m) => ({ ...m, [p.key]: "" }));
                          void invoke("pr_auto_merge", { pr: p.key, on }).catch((err) => {
                            setFlag(p.key, { autoMerge: !on });
                            setMergeErr((m) => ({ ...m, [p.key]: String(err).replace(/^\w*Error:\s*/, "") }));
                          });
                        }
                      }}
                      className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                    />
                    <span className="text-[var(--txt)]">{label}</span>
                  </label>
                ))}
                {mergeErr[p.key] && <p className="px-2 pb-1 text-xs text-red-400">Auto-merge: {mergeErr[p.key]}</p>}
              </div>
            )}
          </div>
        );
      })}
      {keys.length > 2 && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="w-fit text-[0.8125rem] text-[var(--txt-faint)] hover:text-[var(--txt)]"
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </button>
      )}
    </section>
  );
}
