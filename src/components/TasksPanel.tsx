import WorkSection from "./WorkSection";
import { useLayoutEffect, useRef, useState } from "react";
import type { AgentRun, AgentStep } from "../lib/api";
import { focusNear } from "../lib/focusNear";
import { IconCheck, IconChevronRight, IconClose } from "./Icons";
import { panelAction } from "./PanelClose";

const groups = [
  ["running", "Running"],
  ["failed", "Failed"],
  ["stopped", "Stopped"],
  ["completed", "Completed"],
] as const;

interface TaskProps {
  onStop?: (id: string) => Promise<boolean>;
  onMessage?: (id: string, text: string) => Promise<boolean>;
  task: AgentRun;
  expanded: boolean;
  onToggle: () => void;
  onClear: (items: AgentRun[]) => void;
}

function AgentLog({ log, live }: { log: AgentStep[]; live: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(live);
  useLayoutEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [log]);
  return (
    <div ref={box} role="log" aria-label="What this agent did" tabIndex={0}
      onScroll={e => { const el = e.currentTarget; following.current = live && el.scrollHeight - el.scrollTop - el.clientHeight < 20; }}
      className="mb-2 max-h-80 space-y-1 overflow-y-auto border-l border-[var(--bd)] pl-3 text-[var(--txt-dim)] [overflow-wrap:anywhere]">
      {log.map((step, i) => <p key={i} className={step.said ? "whitespace-pre-wrap py-1 text-[var(--txt)]" : undefined}>{step.text}</p>)}
    </div>
  );
}

function Task({ task, expanded, onToggle, onClear, onStop, onMessage }: TaskProps) {
  const [stopping, setStopping] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const title = task.desc || task.type || (task.backgroundTask ? "Command" : "Agent");
  const last = task.log?.[task.log.length - 1];
  const reported = expanded && last?.said && last.text.trim() === task.summary?.trim();
  const detail = task.status === "running" ? task.step : reported ? undefined : task.summary;
  const label = task.backgroundTask ? "Command" : task.type || "Agent";
  return (
    <li className="flex flex-wrap items-start rounded-lg hover:bg-[var(--panel)] focus-within:bg-[var(--panel)]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-lg p-2 text-left text-[length:var(--type-ui)] leading-5 transition-colors hover:bg-[var(--panel)] aria-expanded:bg-[var(--panel)]"
      >
        <span aria-hidden className="grid h-5 w-4 shrink-0 place-items-center">
          {task.status === "running" ? (
            <span className="h-2 w-2 rounded-full bg-indigo-500 motion-safe:animate-pulse" />
          ) : task.status === "completed" ? (
            <span className="text-[var(--ok)]"><IconCheck /></span>
          ) : task.status === "failed" ? (
            <span className="text-[var(--danger)]"><IconClose /></span>
          ) : (
            <span className="h-2 w-2 rounded-sm bg-[var(--txt-faint)]" />
          )}
        </span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className={`block text-[var(--txt)] ${expanded ? "whitespace-pre-wrap" : "line-clamp-2"}`}>{title}</span>
          {detail && detail !== title && (
            <span className={`mt-0.5 block text-[var(--txt-dim)] ${expanded ? "whitespace-pre-wrap" : "truncate"}`}>{detail}</span>
          )}
          {expanded && (
            <span className="mt-1 block text-xs text-[var(--txt-faint)]">
              {label}{task.tools != null && ` · ${task.tools} tool ${task.tools === 1 ? "call" : "calls"}`}
            </span>
          )}
        </span>
        <span aria-hidden className={`grid h-5 shrink-0 place-items-center text-[var(--txt-faint)] ${expanded ? "rotate-90" : ""}`}><IconChevronRight /></span>
      </button>
      {task.status === "running" && onStop && (
        <button type="button" className="mt-2 rounded-md px-2 py-1 text-xs text-[var(--txt-dim)] hover:bg-[var(--panel-2)] disabled:opacity-50"
          aria-label={`Stop ${title}`} disabled={stopping} onClick={async () => {
            setStopping(true);
            setError("");
            try {
              if (await onStop(task.id)) return;
              setError("Task no longer available.");
            } catch {
              setError("Couldn’t confirm the stop request.");
            }
            setStopping(false);
          }}>{stopping ? "Stopping…" : "Stop"}</button>
      )}
      {task.status !== "running" && (
        <button
          type="button"
          title="Remove from list"
          aria-label={`Remove ${title} from list`}
          onClick={event => { const refocus = focusNear(event.currentTarget); onClear([task]); refocus(); }}
          className={`${panelAction} mt-1 mr-1`}
        >
          <IconClose />
        </button>
      )}
      {expanded && <div className="basis-full px-2 pb-2 text-[length:var(--type-ui)] leading-5">
        {!!task.log?.length && <AgentLog log={task.log} live={task.status === "running"} />}
        {task.instructions?.map((text, index) => (
          <p key={index} className="mb-1 whitespace-pre-wrap [overflow-wrap:anywhere]">You · {text}</p>
        ))}
        {task.status === "running" && (task.type === "Codex" && onMessage ? (
          <form className="flex items-center gap-2" onSubmit={async event => {
            event.preventDefault();
            if (sending || !draft.trim()) return;
            setSending(true);
            setError("");
            try {
              if (await onMessage(task.id, draft.trim())) setDraft("");
              else setError("This worker isn't accepting messages. Nothing was sent.");
            } catch {
              setError("Delivery unconfirmed. Check the worker before sending again.");
            } finally {
              setSending(false);
            }
          }}>
            <input className="min-w-0 flex-1 rounded bg-[var(--panel)] p-2" aria-label={`Message ${title}`}
              placeholder="Message this worker" value={draft} disabled={sending}
              onChange={e => setDraft(e.target.value)} />
            <button type="submit" disabled={sending || !draft.trim()} className="disabled:opacity-50">
              {sending ? "Sending…" : "Send"}
            </button>
          </form>
        ) : <p className="text-[var(--txt-dim)]">Send follow-ups in the main chat.</p>)}
      </div>}
      {error && <p role="status" className="basis-full px-2 text-xs">{error}</p>}
    </li>
  );
}

export default function TasksPanel({ tasks, onClear, onStop, onMessage }: {
  tasks: AgentRun[];
  onClear: TaskProps["onClear"];
  onStop?: TaskProps["onStop"];
  onMessage?: TaskProps["onMessage"];
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return <>
    {groups.map(([status, label]) => {
      const items = tasks.filter(task => task.status === status);
      if (!items.length) return null;
      return (
        <WorkSection key={status} label={label} count={items.length}
          action={status !== "running" && (
            <button
              type="button"
              aria-label={`Clear ${status} tasks`}
              onClick={event => { const refocus = focusNear(event.currentTarget); onClear(items); refocus(); }}
              className="h-7 rounded-md px-1.5 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
            >
              Clear
            </button>
          )}>
          <ul>{items.map(task => (
            <Task key={task.id} task={task} onStop={onStop} onMessage={onMessage} expanded={expanded.has(task.id)} onToggle={() => toggle(task.id)} onClear={onClear} />
          ))}</ul>
        </WorkSection>
      );
    })}
  </>;
}
