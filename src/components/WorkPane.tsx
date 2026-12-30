import { useEffect, useRef, useState, type ComponentProps, useLayoutEffect } from "react";
import { useSideWidth } from "../lib/useSideWidth";
import { IconChevronRight } from "./Icons";
import { Checkpoints } from "./Checkpoints";
import Previews from "./Previews";
import GoalSection from "./GoalSection";
import { WorkChat } from "./WorkSection";
import PrChips from "./PrChips";
import TasksPanel from "./TasksPanel";
import ProjectPane from "./ProjectPane";
import { closeProjectShells, moveProjectShells, openProjectShell, projectShells, runInProjectShell, showProjectShell } from "../lib/projectShell";
import type { ProjectCommand } from "../lib/store";

const storageKey = "alter.workPanels";
interface OpenProject { cwd: string }
const openProjects = new Map<string, OpenProject>();
const panes = new Map<string, (project: OpenProject) => void>();

export function openProjectTerminal(chatKey: string, cwd: string) {
  const open = projectShells(chatKey);
  const shell = open.find(item => item.shown) ?? open[open.length - 1] ?? openProjectShell(chatKey, cwd);
  const project = { cwd };
  openProjects.set(chatKey, project);
  showProjectShell(chatKey, shell);
  panes.get(chatKey)?.(project);
  requestAnimationFrame(() => shell.terminal?.focus());
}

export function runInProject(chatKey: string, cwd: string, command: string) {
  openProjects.set(chatKey, { cwd });
  runInProjectShell(chatKey, cwd, command);
}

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
  const forget = (key: string, to?: string) => {
    const project = openProjects.get(key);
    openProjects.delete(key);
    if (to && project) openProjects.set(to, project);
    if (to) moveProjectShells(key, to);
    else closeProjectShells(key);
    setPanels(prev => {
      if (!to && !(key in prev)) return prev;
      const { [key]: value = false, ...rest } = prev;
      return to ? { ...rest, [to]: value } : rest;
    });
  };
  return { panels, forget, set: (key: string, open: boolean) => setPanels(prev => ({ ...prev, [key]: open })) };
}

interface Props extends ComponentProps<typeof TasksPanel> {
  goal?: ComponentProps<typeof GoalSection>;
  chatKey: string;
  prs: ComponentProps<typeof PrChips>;
  cwd: string | null;
  checkpoints?: ComponentProps<typeof Checkpoints>;
  onPreview?: (url: string) => void;
  onClose: () => void;
  routine?: string;
  onRuns: () => void;
  hidden: boolean;
  commands?: ProjectCommand[];
}

const entry = "w-full rounded-lg p-2 text-left text-[length:var(--type-ui)] leading-5 hover:bg-[var(--panel)]";

export default function WorkPane({ goal, chatKey, prs, cwd, checkpoints, onPreview, onClose, routine, onRuns, hidden, commands, ...tasks }: Props) {
  const [project, showProject] = useState(() => {
    const saved = openProjects.get(chatKey);
    return saved?.cwd === cwd && projectShells(chatKey).some(shell => shell.cwd === cwd) ? saved : undefined;
  });
  const entryButton = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const closeProject = () => {
    openProjects.delete(chatKey);
    back.current = true;
    showProject(undefined);
  };
  useEffect(() => {
    panes.set(chatKey, showProject);
    return () => { panes.delete(chatKey); };
  }, [chatKey]);
  const { width, separator } = useSideWidth("alter.tasksWidth", 320, 240, 480);
  const projectOpen = !!(project && cwd);
  const terminals = projectShells(chatKey).length;
  useLayoutEffect(() => {
    if (projectOpen || hidden) return;
    const shell = document.querySelector(".alter-shell");
    shell?.classList.add("has-work");
    return () => shell?.classList.remove("has-work");
  }, [projectOpen, hidden]);
  useEffect(() => {
    if (projectOpen || !back.current) return;
    back.current = false;
    if (document.activeElement === document.body) entryButton.current?.focus();
  }, [projectOpen]);
  if (project && cwd) return <ProjectPane chatKey={chatKey} hidden={hidden} cwd={cwd} view={project} commands={commands} onClose={closeProject} />;
  return (
    <aside
      id="background-tasks"
      aria-label="Work"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
      tabIndex={-1}
      className="relative flex min-w-[240px] flex-col border-l border-[var(--bd)] bg-[var(--sidebar)]"
      style={{ width, maxWidth: "50%", display: hidden ? "none" : undefined }}
    >
      <div {...separator} aria-label="Resize work" className="pane-grip left-0 -translate-x-1/2" />
      <div className="h-[var(--header-height)] shrink-0" data-tauri-drag-region />
      <div className="min-h-0 overflow-y-auto p-2">
        <WorkChat.Provider value={chatKey}>
          <div className="work-card">
            {goal && <GoalSection {...goal} />}
            <TasksPanel {...tasks} />
            {routine && <button className={entry} onClick={onRuns}>Runs · {routine}</button>}
            {(prs.keys.length > 0 || prs.hiddenCount > 0) && <PrChips {...prs} />}
            {prs.monitor.chatId && <Previews convId={prs.monitor.chatId} onOpen={onPreview} />}
            {checkpoints && <Checkpoints {...checkpoints} />}
            {cwd && (
              <button
                ref={entryButton}
                className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-[length:var(--type-meta)] leading-5 font-medium text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                onClick={() => openProjectTerminal(chatKey, cwd)}
              >
                <span>Terminal{terminals > 0 && <span className="block font-normal text-[var(--txt-faint)]">{terminals === 1 ? "1 terminal open" : `${terminals} terminals open`}</span>}</span>
                <span aria-hidden className="shrink-0"><IconChevronRight /></span>
              </button>
            )}
            <p className="only:block hidden px-1.5 py-3 text-[var(--txt-dim)]">No activity in this chat yet</p>
          </div>
        </WorkChat.Provider>
      </div>
    </aside>
  );
}
