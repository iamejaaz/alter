import { IconCheck, IconClose } from "./Icons";
import PanelClose from "./PanelClose";
import { useSideWidth } from "../lib/useSideWidth";
import { Conversation, Routine, scheduleLabel } from "../lib/store";
import { confirmDialog } from "../lib/confirm";

interface Props {
  routine: Routine;
  runs: Conversation[];
  streamingIds: string[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onOpenRoutines: () => void;
  onClose: () => void;
}

const MIN_W = 220;
const MAX_W = 520;

// When a run happened, in the routine's own terms: the title only repeats the
// routine name, so the time is the identity.
function runLabel(c: Conversation, last = false) {
  const d = new Date((last && c.lastAt) || c.createdAt);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const days = Math.floor((midnight.getTime() - d.getTime()) / 86400000) + 1;
  if (days <= 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time}`;
}

function statusOf(c: Conversation, running: boolean): "running" | "failed" | "stopped" | "completed" {
  if (running) return "running";
  const asked = c.messages.map((m) => m.role === "user" && !m.hidden).lastIndexOf(true);
  if (c.messages[asked]?.failed) return "failed";
  if (c.messages[c.messages.length - 1]?.stopped) return "stopped";
  if (c.messages.slice(asked + 1).filter((m) => (m.content || "").trim()).pop()?.role === "tool") return "stopped";
  const answered = c.messages.some((m) => m.role === "assistant" && (m.content || "").trim());
  return answered ? "completed" : "failed";
}

export default function RunsPanel({
  routine,
  runs,
  streamingIds,
  activeId,
  onSelect,
  onDelete,
  onOpenRoutines,
  onClose,
}: Props) {
  const { width, separator } = useSideWidth("alter.runsWidth", 250, MIN_W, MAX_W);

  const rows = runs.map((c) => ({ run: c, status: statusOf(c, streamingIds.includes(c.id)) }));
  const groups = [
    { label: "Running", items: rows.filter((r) => r.status === "running") },
    { label: "Failed", items: rows.filter((r) => r.status === "failed") },
    { label: "Stopped", items: rows.filter((r) => r.status === "stopped") },
    { label: "Completed", items: rows.filter((r) => r.status === "completed") },
  ].filter((g) => g.items.length);

  return (
    <aside
      className="relative min-w-[220px] flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]"
      style={{ width, maxWidth: "42%" }}
    >
      <div
        {...separator} aria-label="Resize runs" className="pane-grip left-0 -translate-x-1/2" />
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] pl-4 pr-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]">{routine.name}</span>
        <button
          onClick={onOpenRoutines}
          className="h-7 shrink-0 rounded-md px-1.5 text-xs text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-colors"
        >
          Details
        </button>
        <PanelClose onClose={onClose} label="Close runs" />
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2">
        <p className="truncate px-2 pb-1 text-xs text-[var(--txt-faint)]">
          {scheduleLabel(routine)}
          {!routine.enabled && " · paused"}
        </p>
        {groups.map((g) => (
          <div key={g.label} className="mt-2">
            <p className="px-2 pb-1 text-xs text-[var(--txt-faint)]">{g.label}</p>
            {g.items.map(({ run, status }) => (
              <div
                key={run.id}
                className={`group flex items-center rounded-lg pr-1 transition-colors ${
                  run.id === activeId ? "bg-[var(--panel-2)]" : "hover:bg-[var(--panel)]"
                }`}
              >
                <button
                  type="button"
                  aria-current={run.id === activeId ? "page" : undefined}
                  onClick={() => onSelect(run.id)}
                  className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-lg pl-2 text-left"
                >
                  <span className="grid w-4 shrink-0 place-items-center" aria-hidden>
                    {status === "running" ? (
                      <span className="mx-auto block h-1.5 w-1.5 rounded-full bg-[var(--txt-dim)] animate-pulse" />
                    ) : status === "failed" ? (
                      <span className="text-[var(--danger)]"><IconClose /></span>
                    ) : status === "stopped" ? (
                      <span className="h-2 w-2 rounded-sm bg-[var(--txt-faint)]" />
                    ) : (
                      <span className="text-[var(--txt-faint)]"><IconCheck /></span>
                    )}
                  </span>
                  <span className={`min-w-0 flex-1 truncate text-[0.8125rem] ${run.id === activeId ? "text-[var(--selected-dim)]" : "text-[var(--txt-dim)]"} group-hover:text-[var(--txt)]`}>
                    {runLabel(run, routine.keepChat)}
                  </span>
                </button>
                <button
                  onClick={async () => {
                    if (await confirmDialog(`Delete this run?${status === "running" ? " It is still working and will be stopped." : ""} This can't be undone.`)) onDelete(run.id);
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--txt-faint)] opacity-0 transition-opacity hover:bg-[var(--panel-2)] hover:text-[var(--txt)] group-hover:opacity-100 focus-visible:opacity-100"
                  title="Delete run"
                  aria-label={`Delete run from ${runLabel(run)}`}
                >
                  <IconClose />
                </button>
              </div>
            ))}
          </div>
        ))}
        {!runs.length && (
          <p className="px-1.5 py-8 text-center text-xs text-[var(--txt-faint)]">
            {routine.enabled
              ? `No runs yet. This routine runs ${scheduleLabel(routine)}.`
              : "No runs yet. This routine is paused. Turn it on in Settings, Routines."}
          </p>
        )}
      </div>
    </aside>
  );
}
