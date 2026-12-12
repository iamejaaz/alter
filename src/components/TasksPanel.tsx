import { useState } from "react";
import type { AgentRun } from "../lib/api";
import { useSideWidth } from "../lib/useSideWidth";
import { IconCheck, IconChevronRight, IconClose } from "./Icons";
import PanelClose from "./PanelClose";

const groups = [
  ["running", "Running"],
  ["failed", "Failed"],
  ["stopped", "Stopped"],
  ["completed", "Completed"],
] as const;

function Task({ task }: { task: AgentRun }) {
  const [expanded, setExpanded] = useState(false);
  const title = task.desc || task.type || (task.backgroundTask ? "Command" : "Agent");
  const detail = task.status === "running" ? task.step : task.summary;
  const label = task.backgroundTask ? "Command" : task.type || "Agent";
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left text-[0.8125rem] leading-5 transition-colors hover:bg-[var(--panel)] aria-expanded:bg-[var(--panel)]"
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
    </li>
  );
}

export default function TasksPanel({ tasks, onClose }: { tasks: AgentRun[]; onClose: () => void }) {
  const { width, startDrag } = useSideWidth("alter.tasksWidth", 312, 240, 480);
  return (
    <aside id="background-tasks" aria-label="Background tasks" className="relative flex shrink-0 flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]" style={{ width, maxWidth: "40%" }}>
      <div onPointerDown={startDrag} title="Drag to resize" className="absolute left-0 top-0 z-10 h-full w-1.5 -translate-x-1/2 cursor-col-resize" />
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--bd-soft)] pl-4 pr-2" data-tauri-drag-region>
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]">Background tasks</h2>
        <PanelClose label="Close background tasks" onClose={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {groups.map(([status, label]) => {
          const items = tasks.filter(task => task.status === status);
          if (!items.length) return null;
          return (
            <section key={status} className="mb-3 last:mb-0">
              <h3 className="flex items-center gap-2 px-2 py-1.5 text-xs font-medium text-[var(--txt-dim)]">
                {label} <span className="tabular-nums text-[var(--txt-faint)]">{items.length}</span>
              </h3>
              <ul>{items.map(task => <Task key={task.id} task={task} />)}</ul>
            </section>
          );
        })}
      </div>
    </aside>
  );
}
