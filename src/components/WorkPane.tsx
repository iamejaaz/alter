import { Fragment, useEffect, useRef, useState, type ComponentProps, useLayoutEffect } from "react";
import { useSideWidth } from "../lib/useSideWidth";
import { invoke } from "@tauri-apps/api/core";
import { IconChevronRight } from "./Icons";
import { Checkpoints } from "./Checkpoints";
import Previews from "./Previews";
import GoalSection from "./GoalSection";
import WorkSection, { WorkChat } from "./WorkSection";
import PrChips from "./PrChips";
import TasksPanel from "./TasksPanel";
import ProjectPane, { type ProjectView } from "./ProjectPane";
import { moveCommentDrafts } from "./CommentBar";
import { editedFiles } from "../lib/fileEdits";
import type { FileRef } from "../lib/fileRef";
import { closeProjectShells, moveProjectShells, openProjectShell, projectShells, runInProjectShell, showProjectShell, type ProjectShell } from "../lib/projectShell";
import { groupByRepo } from "../lib/repoGroups";
import type { ProjectCommand } from "../lib/store";

const storageKey = "alter.workPanels";
const openProjects = new Map<string, ProjectView & { cwd: string }>();
const panes = new Map<string, (view: ProjectView) => void>();

function openView(chatKey: string, cwd: string, change: ProjectView, shell?: ProjectShell) {
  const saved = openProjects.get(chatKey);
  const view = { ...(saved?.cwd === cwd ? saved : undefined), cwd, ...change };
  openProjects.set(chatKey, view);
  showProjectShell(chatKey, shell);
  panes.get(chatKey)?.(view);
}

export const openProjectFile = (chatKey: string, cwd: string, target?: FileRef) =>
  openView(chatKey, cwd, { files: true, ...(target ? { target: { ...target } } : { find: true }) });

export const openProjectChanges = (chatKey: string, cwd: string) => openView(chatKey, cwd, { files: false, file: undefined });

export function openProjectTerminal(chatKey: string, cwd: string) {
  const open = projectShells(chatKey);
  const shell = open.find(item => item.shown) ?? open[open.length - 1] ?? openProjectShell(chatKey, cwd);
  openView(chatKey, cwd, {}, shell);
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
    moveCommentDrafts(key, to);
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
  edits?: string[];
  checkpoints?: ComponentProps<typeof Checkpoints>;
  onComment: ComponentProps<typeof ProjectPane>["onComment"];
  onPreview?: (url: string) => void;
  onShip: ComponentProps<typeof ProjectPane>["onShip"];
  busy: boolean;
  onClose: () => void;
  closeProject: { current: (() => void) | null };
  routine?: string;
  onRuns: () => void;
  hidden: boolean;
  commands?: ProjectCommand[];
}

const entry = "w-full rounded-lg p-2 text-left text-[length:var(--type-ui)] leading-5 hover:bg-[var(--panel)]";

export default function WorkPane({ goal, chatKey, prs, cwd, edits, checkpoints, onComment, onPreview, onShip, busy, onClose, closeProject, routine, onRuns, hidden, commands, ...tasks }: Props) {
  const [project, showProject] = useState<ProjectView | undefined>(() => {
    const saved = openProjects.get(chatKey);
    return saved?.cwd === cwd ? saved : undefined;
  });
  const opened = useRef<string>();
  const pane = useRef<HTMLElement>(null);
  const setProject = (next?: ProjectView) => {
    if (next && cwd) openProjects.set(chatKey, { ...next, cwd });
    else openProjects.delete(chatKey);
    if (next) opened.current = next.file ?? "";
    else opened.current ??= project?.file ?? "";
    if (next?.file) showProjectShell(chatKey);
    showProject(next);
  };
  useEffect(() => {
    panes.set(chatKey, showProject);
    return () => { panes.delete(chatKey); };
  }, [chatKey]);
  const viewProject = (view: ProjectView) => {
    openProjects.set(chatKey, { ...view, cwd: cwd! });
    showProject(view);
  };
  const [files, setFiles] = useState<string[]>([]);
  const [repos, setRepos] = useState<string[]>([]);
  useEffect(() => {
    if (!cwd || !edits?.length || project) return;
    let live = true;
    const refresh = () => {
      void invoke<{ files: string[]; repos?: { name: string }[] }>("project_diff", { cwd, scope: edits }).then(result => {
        if (!live) return;
        setRepos(result?.repos?.map(repo => repo.name) ?? []);
        setFiles((result?.files ?? []).filter(file => edits.includes(file)));
      }).catch(() => { if (live) setFiles([]); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, [cwd, edits, project]);
  const { width, separator } = useSideWidth("alter.tasksWidth", 320, 240, 480);
  const projectOpen = !!(project && cwd);
  const terminals = projectShells(chatKey).length;
  const unsaved = cwd ? editedFiles(cwd).length : 0;
  useLayoutEffect(() => {
    if (projectOpen || hidden) return;
    const shell = document.querySelector(".alter-shell");
    shell?.classList.add("has-work");
    return () => shell?.classList.remove("has-work");
  }, [projectOpen, hidden]);
  useEffect(() => {
    if (!projectOpen || hidden) return;
    const close = () => { if (!projectShells(chatKey).length) setProject(undefined); };
    closeProject.current = close;
    return () => { if (closeProject.current === close) closeProject.current = null; };
  });
  useEffect(() => {
    if (projectOpen || opened.current === undefined) return;
    const rows = [...pane.current!.querySelectorAll<HTMLElement>("[data-project]")];
    if (document.activeElement === document.body) (rows.find(row => row.dataset.project === opened.current) ?? rows[rows.length - 1])?.focus();
    opened.current = undefined;
  }, [projectOpen]);
  if (project && cwd) return <ProjectPane focus={opened.current !== undefined} chatKey={chatKey} hidden={hidden} cwd={cwd} view={project} onView={viewProject} busy={busy} scope={project.file ? edits : undefined} chat={checkpoints?.chat} turns={checkpoints?.turns} commands={commands} onClose={() => setProject(undefined)} onComment={onComment} onShip={onShip} />;
  return (
    <aside
      ref={pane}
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
            {files.length > 0 && <WorkSection label="Changed files" count={files.length}>
              {groupByRepo(files, file => file, repos).map(({ name, items }) => <Fragment key={name}>
                {name && <p className="px-2 pt-1.5 text-xs text-[var(--txt-dim)] [overflow-wrap:anywhere]">{name}</p>}
                {items.map(file => <button key={file} data-project={file} title={file} className={entry + " [overflow-wrap:anywhere]"} onClick={() => setProject({ file })}>{name ? file.slice(name.length + 1) : file}</button>)}
              </Fragment>)}
            </WorkSection>}
            {checkpoints && <Checkpoints {...checkpoints} />}
            {cwd && (
              <button
                data-project=""
                className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-left text-[length:var(--type-meta)] leading-5 font-medium text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                onClick={() => setProject({})}
              >
                <span>Project changes, files and terminal{unsaved > 0 && <span className="block font-normal text-[var(--txt-faint)]">{unsaved === 1 ? "1 file not saved" : `${unsaved} files not saved`}</span>}{terminals > 0 && <span className="block font-normal text-[var(--txt-faint)]">{terminals === 1 ? "1 terminal open" : `${terminals} terminals open`}</span>}</span>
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
