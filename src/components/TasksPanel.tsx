import { useState, type ReactNode } from "react";
import type { AgentRun } from "../lib/api";
import { useSideWidth } from "../lib/useSideWidth";
import { IconCheck, IconChevronRight, IconClose } from "./Icons";
import PanelClose, { panelAction } from "./PanelClose";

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

function Task({ task, expanded, onToggle, onClear, onStop, onMessage }: TaskProps) {
  const [stopping, setStopping] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const title = task.desc || task.type || (task.backgroundTask ? "Command" : "Agent");
  const detail = task.status === "running" ? task.step : task.summary;
  const label = task.backgroundTask ? "Command" : task.type || "Agent";
  return (
    <li className="flex flex-wrap items-start rounded-lg hover:bg-[var(--panel)] focus-within:bg-[var(--panel)]">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-lg p-2 text-left text-[0.8125rem] leading-5 transition-colors hover:bg-[var(--panel)] aria-expanded:bg-[var(--panel)]"
      >
        <span aria-hidden className="grid h-5 w-4 shrink-0 place-items-center">
          {task.status === "running" ? (
            <span className="h-2 w-2 rounded-full bg-indigo-500 motion-safe:animate-pulse" />
          ) : task.status === "completed" ? (
            <span className="text-emerald-500"><IconCheck /></span>
          ) : task.status === "failed" ? (
            <span className="text-red-500"><IconClose /></span>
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
          onClick={() => onClear([task])}
          className={`${panelAction} mt-1 mr-1`}
        >
          <IconClose />
        </button>
      )}
      {expanded && <div className="basis-full px-2 pb-2 text-[0.8125rem] leading-5">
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

export default function TasksPanel({ label, tasks, onClose, onClear, onStop, onMessage, children }: {
  label: string;
  children: ReactNode;
  tasks: AgentRun[];
  onClose: () => void;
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
  const { width, startDrag } = useSideWidth("alter.tasksWidth", 312, 240, 480);
  return (
    <aside
      id="background-tasks"
      aria-label={label}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
      className="relative flex shrink-0 flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]"
      style={{ width, maxWidth: "50%" }}
    >
      <div onPointerDown={startDrag} title="Drag to resize" className="absolute left-0 top-0 z-10 h-full w-1.5 -translate-x-1/2 cursor-col-resize" />
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--bd-soft)] pl-4 pr-2" data-tauri-drag-region>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]">{label}</h2>
        <PanelClose label={`Close ${label.toLowerCase()}`} onClose={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {groups.map(([status, label]) => {
          const items = tasks.filter(task => task.status === status);
          if (!items.length) return null;
          return (
            <section key={status} className="mb-3 last:mb-0">
              <div className="flex min-h-7 items-center justify-between gap-1 pl-2 pr-1 text-xs font-medium text-[var(--txt-dim)]">
                <h3 className="flex items-center gap-2">
                  {label} <span className="tabular-nums text-[var(--txt-faint)]">{items.length}</span>
                </h3>
                {status !== "running" && (
                  <button
                    type="button"
                    aria-label={`Clear ${status} tasks`}
                    onClick={() => onClear(items)}
                    className="h-7 rounded-md px-1.5 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                  >
                    Clear
                  </button>
                )}
              </div>
              <ul>{items.map(task => (
                <Task key={task.id} task={task} onStop={onStop} onMessage={onMessage} expanded={expanded.has(task.id)} onToggle={() => toggle(task.id)} onClear={onClear} />
              ))}</ul>
            </section>
          );
        })}
        {children}
      </div>
    </aside>
  );
}
