import WorkSection from "./WorkSection";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import { focusNear } from "../lib/focusNear";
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
  conflicts?: boolean;
}

interface Watch {
  autoFix?: boolean;
  autoMerge?: boolean;
  autoArchive?: boolean;
  chatId?: string;
  handled?: string[];
  passes?: number;
  fails?: number;
  retryAt?: number;
  stopped?: boolean;
  waiting?: boolean;
}

type Row = PrMeta | { key: string; error: string };

const MAX_PASSES = 3;
const BLIND_AFTER = 10;
const POLL = 45000;

const MERGE_LABEL: Record<string, string> = { squash: "Squash and merge", merge: "Merge", rebase: "Rebase and merge" };

export const CI_DOT: Record<string, string> = {
  passing: "bg-green-500",
  failing: "bg-red-500",
  pending: "bg-amber-400 animate-pulse",
  none: "bg-[var(--txt-faint)]",
};

export const CI_LABEL: Record<string, string> = {
  passing: "Passing",
  failing: "Failing",
  pending: "In progress",
  none: "No checks",
};

export const CLOSED_STYLE: Record<string, { ink: string; label: string }> = {
  MERGED: { ink: "text-violet-400 [[data-theme=light]_&]:text-violet-700", label: "Merged" },
  CLOSED: { ink: "text-[var(--danger)]", label: "Closed" },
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
  passed: (id: string, pr: PrMeta) => void,
  stopped: (id: string, key: string, passes: number) => void,
  blind: (id: string, key: string, problem: string) => void,
) {
  const [metas, setMetas] = useState<PrMeta[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [watch, setWatch] = useState<Record<string, Watch>>(loadWatch);
  const ref = useRef(watch);
  const setFlag = (key: string, patch: Watch | ((now: Watch) => Watch)) => {
    const now = ref.current[key];
    const next = { ...ref.current, [key]: { ...now, ...(typeof patch === "function" ? patch(now ?? {}) : patch) } };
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
  const callbacks = useRef({ enqueue, dismiss, passed, stopped, blind, owners, keys });
  callbacks.current = { enqueue, dismiss, passed, stopped, blind, owners, keys };
  const green = useRef(new Map<string, string>());
  const states = useRef(new Map<string, string>());
  const missed = useRef(new Map<string, number>());
  const refs = [...new Set([...owners.keys(), ...keys])];
  useEffect(() => {
    let live = true;
    let timer: number;
    let seen = 0;
    const open = (key: string) => (states.current.get(key) ?? "OPEN") === "OPEN";
    const poll = async (list: string[]) => {
      if (!document.hidden) seen = Date.now();
      for (let i = 0; live && i < list.length; i += 12) {
        const batch = list.slice(i, i + 12);
        const found = await invoke<Row[]>("pr_meta", { refs: batch }).catch(() => null);
        if (!live || !found) continue;
        const rows = found.filter((p): p is PrMeta => !("error" in p));
        const failed = found.filter((p): p is Exclude<Row, PrMeta> => "error" in p);
        setProblems(old => failed.length || batch.some(key => old[key])
          ? { ...Object.fromEntries(Object.entries(old).filter(([key]) => !batch.includes(key))), ...Object.fromEntries(failed.map(p => [p.key, p.error])) } : old);
        for (const { key, error } of failed) {
          const owner = callbacks.current.owners.get(key);
          if (!owner || !navigator.onLine) continue;
          const count = (missed.current.get(key) ?? 0) + 1;
          missed.current.set(key, count);
          if (count === BLIND_AFTER) callbacks.current.blind(owner, key, error);
        }
        setMetas(old => {
          const byKey = new Map([...old, ...rows].map(p => [p.key, p]));
          return refs.flatMap(key => byKey.get(key) ?? []);
        });
        for (const p of rows) {
          states.current.set(p.key, p.state);
          missed.current.delete(p.key);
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
          const checks = p.ci === "passing" ? `${p.headSha} ${p.ciTotal}` : "";
          if (checks && w.waiting && green.current.get(p.key) === checks) {
            setFlag(p.key, { waiting: false });
            current.passed(owner, p);
          } else if (!checks && p.ci !== "none" && !w.waiting) setFlag(p.key, { waiting: true });
          green.current.set(p.key, checks);
          const again = !!w.retryAt && w.retryAt <= Date.now();
          const seen = new Set(w.handled);
          if (!p.events?.some(event => again || !seen.has(event))) continue;
          const handled = [...new Set([...seen, ...p.events])].slice(-600);
          if ((w.passes ?? 0) >= MAX_PASSES) {
            setFlag(p.key, { autoFix: false, stopped: true, passes: 0 });
            current.stopped(owner, p.key, MAX_PASSES);
            continue;
          }
          current.enqueue(owner, p);
          setFlag(p.key, { chatId: owner, handled, retryAt: undefined, ...(!again && { fails: 0 }) });
        }
      }
    };
    const next = () => {
      if (!live || !refs.length) return;
      timer = window.setTimeout(() => void poll(refs.filter(key => owners.has(key) || ref.current[key]?.autoArchive || !document.hidden && open(key))).then(next), POLL);
    };
    void poll(refs).then(next);
    const shown = () => {
      if (!document.hidden && Date.now() - seen >= POLL) void poll(refs.filter(key => !owners.has(key)));
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [refs.join(","), [...owners.keys()].join(",")]);
  return { metas, problems, watch, setFlag, chatId, owners };
}

export function useBranchPr(cwd: string | null, chat: string | null, working: boolean) {
  const [branch, setBranch] = useState<{ cwd: string; chat: string; key: string }>();
  const checked = useRef({ at: 0, place: "" });
  useEffect(() => {
    const place = JSON.stringify([cwd, chat]);
    if (!cwd || !chat || (working && checked.current.place === place)) return;
    let live = true;
    const check = () => {
      checked.current = { at: Date.now(), place };
      void invoke<string>("git_pr", { cwd }).then(raw => {
        if (!live) return;
        if (!raw) return setBranch(undefined);
        const match = String(JSON.parse(raw).url).match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/);
        if (match) setBranch({ cwd, chat, key: match[1] + "#" + match[2] });
      }).catch(() => {});
    };
    check();
    const onFocus = () => { if (Date.now() - checked.current.at > 30_000) check(); };
    window.addEventListener("focus", onFocus);
    return () => { live = false; window.removeEventListener("focus", onFocus); };
  }, [cwd, chat, working]);
  return branch && branch.cwd === cwd && branch.chat === chat ? branch.key : undefined;
}

export default function PrChips({
  keys, hiddenCount, branchKey, onDismiss, onRestore, onFixComments, monitor,
}: {
  keys: string[];
  hiddenCount: number;
  branchKey?: string;
  onDismiss: (key: string) => void;
  onRestore: () => void;
  onFixComments: (pr: PrMeta, display: string) => void;
  monitor: ReturnType<typeof usePrMonitor>;
}) {
  const { metas, problems, watch, setFlag, chatId } = monitor;
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [mergeErr, setMergeErr] = useState<Record<string, string>>({});
  const merging = useRef(false);

  const setAutoMerge = async (p: PrMeta, on: boolean) => {
    if (merging.current) return;
    merging.current = true;
    setMergeErr((m) => ({ ...m, [p.key]: "" }));
    try {
      let plan: [string, boolean] | undefined;
      if (on) {
        plan = await invoke<[string, boolean]>("pr_merge_plan", { pr: p.key });
        const label = MERGE_LABEL[plan[0]];
        if (!await confirmDialog(plan[1]
          ? `${p.repo} #${p.number} is ready. ${label} now? This can't be undone.`
          : `${label} ${p.repo} #${p.number} when GitHub says it is ready?`,
        { confirmLabel: plan[1] ? label : "Turn on" })) return;
      }
      await invoke("pr_auto_merge", { pr: p.key, head: p.headSha, on, plan });
      setFlag(p.key, { autoMerge: on });
    } catch (err) {
      setMergeErr((m) => ({ ...m, [p.key]: String(err).replace(/^\w*Error:\s*/, "") }));
    } finally {
      merging.current = false;
    }
  };

  const byKey = new Map(metas.map(p => [p.key, p]));
  const visible = expanded ? keys : keys.slice(-2);
  const hidden = keys.length - visible.length;

  return (
    <WorkSection label="Pull requests" count={keys.length} divided>
      {visible.map((key) => {
        const p = byKey.get(key);
        const problem = problems[key] && <p className="mt-1 text-xs text-[var(--warn)]">{p ? "Not up to date. " : ""}{problems[key]}</p>;
        const branch = key === branchKey && <span className="text-xs text-[var(--txt-dim)]">This branch</span>;
        const hide = chatId && (
          <button
            onClick={event => { const refocus = focusNear(event.currentTarget); onDismiss(key); refocus(); }}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
            aria-label={`Hide pull request #${key.split("#")[1]}`}
            title="Stop tracking in this chat"
          >
            <IconClose />
          </button>
        );
        if (!p) return (
          <div key={key} className="p-2">
          <div className="flex items-center gap-1">
            {branch}
            <button className="min-w-0 flex-1 truncate text-left text-[length:var(--type-ui)] leading-5" onClick={() => void invoke("open_external", { url: `https://github.com/${key.replace("#", "/pull/")}` }).catch(() => {})}>{key}</button>
            {hide}
          </div>
          {problem}
          {watch[key]?.autoFix && monitor.owners.has(key) && (
            <p className="mt-1 flex gap-2 text-[var(--txt-dim)]">
              Auto-fix on
              <button className="text-[var(--txt)] underline" onClick={() => setFlag(key, { autoFix: false })}>Turn off</button>
            </p>
          )}
          </div>
        );
        const w = watch[p.key] ?? {};
        const done = CLOSED_STYLE[p.state];
        const stopped = !!w.stopped && !w.autoFix;
        const modes = [w.autoFix && monitor.owners.has(p.key) && "Auto-fix on", w.autoMerge && "Auto-merge on"].filter(Boolean).join(" · ");
        return (
          <div key={p.key} className="relative px-2 py-3 first:pt-1.5">
            {branch}
            <div className="flex items-start gap-1">
              <button
                onClick={() => void invoke("open_external", { url: p.url }).catch(() => {})}
                className="group grid min-w-0 flex-1 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-left"
                title={p.title || p.branch}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 fill-none stroke-current stroke-2 ${done ? done.ink : p.isDraft ? "text-[var(--txt-faint)]" : "text-[var(--ok)]"}`}>
                  <circle cx="6" cy="6" r="2.5" />
                  <circle cx="6" cy="18" r="2.5" />
                  <circle cx="18" cy="18" r="2.5" />
                  <path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2" />
                </svg>
                <span className="flex min-h-6 min-w-0 items-center gap-1.5">
                  <span className="truncate text-[var(--txt-dim)]" title={p.repo}>{p.repo}</span>
                  <span className="shrink-0 tabular-nums text-[var(--txt-faint)]">#{p.number}</span>
                </span>
                <span className="col-span-2 line-clamp-2 text-[length:var(--type-ui)] font-medium leading-[1.45] text-[var(--txt)] group-hover:underline [overflow-wrap:anywhere]">{p.title || p.branch}</span>
              </button>
              {hide}
            </div>
            <div className="mt-1.5 flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              {done ? (
                <span className={done.ink}>{done.label}</span>
              ) : (
                <>
                  <button
                    onClick={() => setOpen(open === p.key ? null : p.key)}
                    className="-ml-1 flex min-h-6 items-center gap-1.5 rounded-md px-1 text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                    aria-expanded={open === p.key}
                    title={`${p.ciPassed}/${p.ciTotal} checks passed`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${CI_DOT[p.ci]}`} />
                    {p.ci === "none" ? "No checks" : `CI ${CI_LABEL[p.ci].toLowerCase()}`}
                    <span aria-hidden="true" className={open === p.key ? "-rotate-90" : "rotate-90"}><IconChevronRight /></span>
                  </button>
                  {p.isDraft && <span className="text-[var(--txt-faint)]">Draft</span>}
                  {p.conflicts && <span className="text-[var(--warn)]" title="This branch conflicts with the base branch">Conflicts</span>}
                  <span className="flex items-center gap-1.5 tabular-nums">
                    <span className="text-[var(--ok)]">+{p.additions}</span>
                    <span className="text-[var(--danger)]">−{p.deletions}</span>
                  </span>
                </>
              )}
            </div>
            {!done && problem}
            {!done && open !== p.key && (stopped || modes) && (
              <p className="mt-1 flex flex-wrap gap-x-2 text-[var(--txt-dim)]">
                {stopped && <span className="text-[var(--warn)]">Auto-fix stopped</span>}
                {modes}
              </p>
            )}
            {(done || open === p.key) && p.branch && p.title && (
              <div className="mt-1.5 font-mono text-[0.71875rem] text-[var(--txt-dim)] [overflow-wrap:anywhere]">{p.branch}</div>
            )}
            {!done && open === p.key && (
              <div className="mt-2 min-w-0 rounded-lg bg-[var(--panel)] p-1 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 pl-2">
                  <span className="flex-1 text-[var(--txt-dim)]">{p.ciTotal ? `${p.ciPassed} of ${p.ciTotal} checks passed` : "No checks reported"}</span>
                  <button
                    onClick={() => void invoke("open_external", { url: `${p.url}/checks` }).catch(() => {})}
                    className="grid h-6 w-6 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                    title="Open the checks on GitHub"
                  >
                    <span className="rotate-45"><IconArrowUp /></span>
                  </button>
                </div>
                {w.autoFix && chatId && !monitor.owners.has(p.key) && (
                  <button className="px-2 text-xs text-[var(--warn)]" onClick={() => setFlag(p.key, { chatId })}>
                    Use this chat for Auto-fix
                  </button>
                )}
                {stopped && <p className="px-2 text-xs text-[var(--warn)]">Auto-fix stopped after {MAX_PASSES} passes. Turn it on again to continue.</p>}
                {p.feedbackOk === false && <p className="px-2 text-xs text-[var(--warn)]">Couldn’t load comments. Retrying automatically.</p>}
                {chatId && ([
                  [p.threads > 0, "Review comments", p.threads, `Fix the review comments on ${p.key}`],
                  [p.conflicts, "Resolve conflicts", "", `Resolve the merge conflicts on ${p.key}`],
                ] as const).map(([show, label, count, display]) => show && (
                  <button
                    key={label}
                    onClick={() => {
                      setOpen(null);
                      onFixComments(p, display);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-[var(--panel-2)]"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    <span className="flex-1 text-[var(--txt)]">{label}</span>
                    <span className="tabular-nums text-[var(--txt-faint)]">{count}</span>
                  </button>
                ))}
                <div className="my-1.5 border-t border-[var(--bd-soft)]" />
                {(
                  [
                    ["autoFix", "Auto-fix CI, comments and conflicts"],
                    ["autoMerge", "Auto-merge when ready"],
                    ["autoArchive", "Hide here after merge or close"],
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
                        if (flag === "autoMerge") return void setAutoMerge(p, e.target.checked);
                        setFlag(p.key, flag === "autoFix"
                          ? { autoFix: e.target.checked, chatId: chatId ?? undefined, passes: 0, fails: 0, retryAt: undefined, stopped: false, waiting: false }
                          : { [flag]: e.target.checked });
                      }}
                      className="h-3.5 w-3.5 shrink-0 accent-indigo-500"
                    />
                    <span className="text-[var(--txt)]">{label}</span>
                  </label>
                ))}
                {mergeErr[p.key] && <p className="px-2 pb-1 text-xs text-[var(--danger)]">Auto-merge: {mergeErr[p.key]}</p>}
              </div>
            )}
          </div>
        );
      })}
      {keys.length > 2 && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="w-full px-2 py-2 text-left text-[length:var(--type-meta)] leading-5 text-[var(--txt-faint)] hover:text-[var(--txt)]"
        >
          {expanded ? "Show less" : `Show ${hidden} more`}
        </button>
      )}
      {hiddenCount > 0 && (
        <button
          onClick={onRestore}
          className="w-full px-2 py-2 text-left text-[length:var(--type-meta)] leading-5 text-[var(--txt-faint)] hover:text-[var(--txt)]"
        >
          Show {hiddenCount} hidden
        </button>
      )}
    </WorkSection>
  );
}
