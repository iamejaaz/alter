import { useEffect, useState, type ComponentProps } from "react";
import { useSideWidth } from "../lib/useSideWidth";
import { invoke } from "@tauri-apps/api/core";
import { IconChevronRight } from "./Icons";
import { Checkpoints } from "./Checkpoints";
import Previews from "./Previews";
import PanelClose from "./PanelClose";
import PrChips from "./PrChips";
import TasksPanel from "./TasksPanel";
import ProjectPane from "./ProjectPane";
import RunsPanel from "./RunsPanel";

const storageKey = "alter.workPanels";

export function useWorkPanels() {
  const [panels, setPanels] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return saved && typeof saved === "object" ? saved : {};
    } catch { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(panels)); } catch {}
  }, [panels]);
  const forget = (key: string, to?: string) => setPanels(prev => {
    if (!(key in prev)) return prev;
    const { [key]: value, ...rest } = prev;
    return to ? { ...rest, [to]: value } : rest;
  });
  return { panels, forget, set: (key: string, open: boolean) => setPanels(prev => ({ ...prev, [key]: open })) };
}

interface Props extends ComponentProps<typeof TasksPanel> {
  prs: ComponentProps<typeof PrChips>;
  cwd: string | null;
  edits?: string[];
  checkpoints?: ComponentProps<typeof Checkpoints>;
  onComment: (line: string) => void;
  onClose: () => void;
  routine?: string;
  onRuns: () => void;
  history?: ComponentProps<typeof RunsPanel>;
}

const entry = "w-full rounded-lg p-2 text-left text-[length:var(--type-ui)] leading-5 hover:bg-[var(--panel)]";

export default function WorkPane({ prs, cwd, edits, checkpoints, onComment, onClose, routine, onRuns, history, ...tasks }: Props) {
  const [project, setProject] = useState<{ file?: string }>();
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    if (!cwd || !edits?.length || project) return;
    let live = true;
    const refresh = () => {
      void invoke<{ files: string[] }>("project_diff", { cwd, scope: edits }).then(result => {
        if (live) setFiles((result?.files ?? []).filter(file => edits.includes(file)));
      }).catch(() => { if (live) setFiles([]); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, [cwd, edits, project]);
  const { width, startDrag } = useSideWidth("alter.tasksWidth", 320, 240, 480);
  if (history) return <RunsPanel {...history} />;
  if (project && cwd) return <ProjectPane cwd={cwd} file={project.file} scope={project.file ? edits : undefined} onClose={() => setProject(undefined)} onComment={onComment} />;
  return (
    <aside
      id="background-tasks"
      aria-label="Work"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
      className="relative flex shrink-0 flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]"
      style={{ width, maxWidth: "50%" }}
    >
      <div onPointerDown={startDrag} title="Drag to resize" className="absolute left-0 top-0 z-10 h-full w-1.5 -translate-x-1/2 cursor-col-resize" />
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-2 border-b border-[var(--bd-soft)] pl-4 pr-2" data-tauri-drag-region>
        <h2 className="min-w-0 flex-1 truncate text-[length:var(--type-ui)] leading-5 font-medium text-[var(--txt)]">Work</h2>
        <PanelClose label="Close work" onClose={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tasks.tasks.length ? <TasksPanel {...tasks} /> : <p className="p-2 text-[length:var(--type-meta)] leading-5 text-[var(--txt-dim)]">No background tasks</p>}
        {routine && <button className={entry} onClick={onRuns}>Runs · {routine}</button>}
        {prs.keys.length ? <PrChips {...prs} /> : <p className="p-2 text-[length:var(--type-meta)] leading-5 text-[var(--txt-dim)]">No pull requests</p>}
        {prs.monitor.chatId && <Previews convId={prs.monitor.chatId} />}
        {files.length > 0 && <section aria-label="Changed files" className="mb-3">
          <h3 className="border-b border-[var(--bd-soft)] px-2 py-1.5 text-[length:var(--type-meta)] leading-5 font-medium text-[var(--txt-dim)]">Changed files · {files.length}</h3>
          {files.map(file => <button key={file} className={entry + " [overflow-wrap:anywhere]"} onClick={() => setProject({ file })}>{file}</button>)}
        </section>}
        {checkpoints && <Checkpoints {...checkpoints} />}
        {cwd && (
          <button
            className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-[length:var(--type-meta)] leading-5 font-medium text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
            onClick={() => setProject({})}
          >
            Project changes and terminal
            <span aria-hidden className="shrink-0"><IconChevronRight /></span>
          </button>
        )}
      </div>
    </aside>
  );
}
