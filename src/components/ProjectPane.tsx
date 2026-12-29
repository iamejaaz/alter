import { useEffect, useRef, useState, type ComponentProps } from "react";
import ResizablePane from "./ResizablePane";
import OpenIn from "./OpenIn";
import CommentBar, { useCommentDraft } from "./CommentBar";
import type { FileRef } from "../lib/fileRef";
import type { default as DiffPane } from "./DiffView";
import { late } from "../lib/late";
import PanelClose, { panelAction } from "./PanelClose";
import { IconChevronRight, IconClose, IconPlus } from "./Icons";
import { busyProjectShells, closeProjectShell, openProjectShell, projectShells, showProjectShell, type ProjectShell } from "../lib/projectShell";
import { confirmDialog } from "../lib/confirm";
import { IS_MAC, type ProjectCommand } from "../lib/store";
import ProjectCommands from "./ProjectCommands";
import "@xterm/xterm/css/xterm.css";

const [DiffView, loadChanges] = late(() => import("./DiffView"));
const [FileView, loadFiles] = late(() => import("./FileView"));
export const loadProjectViews = () => {
  loadChanges();
  loadFiles();
};

const LONGEST = 20_000;
const action = "rounded-md px-2 py-1 text-sm text-[var(--txt-dim)] hover:bg-[var(--panel-2)] aria-pressed:bg-[var(--panel-2)] aria-pressed:text-[var(--txt)]";

function Shell({ shell, restart }: { shell: ProjectShell; restart: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState(shell.message);
  useEffect(() => {
    host.current!.append(shell.root);
    shell.changed = () => setMessage(shell.message);
    shell.changed();
    return () => {
      shell.changed = undefined;
      shell.root.remove();
    };
  }, [shell]);
  return <>
    <div ref={host} aria-label="Project shell" className="min-h-0 flex-1 overflow-hidden bg-[var(--code-bg)] p-2" onKeyDown={e => { if (!(IS_MAC ? e.metaKey : e.ctrlKey && e.shiftKey)) e.stopPropagation(); }} />
    {message && <div className="flex items-center justify-between gap-1 p-2 text-sm"><span role="status">{message}</span>{shell.ended && <button className={action} onClick={restart}>Restart</button>}</div>}
  </>;
}

export interface ProjectView {
  file?: string;
  files?: boolean;
  target?: FileRef;
  find?: boolean;
}

export default function ProjectPane({ chatKey, cwd, onClose, onComment, onShip, scope, view, onView, busy, hidden, focus, chat, turns, commands }: Pick<ComponentProps<typeof DiffPane>, "cwd" | "scope" | "onShip" | "chat" | "turns"> & {
  commands?: ProjectCommand[];
  onComment: (comment: { name: string; text: string; comment: string; excerpt?: string }) => void; chatKey: string; view: ProjectView; onView: (view: ProjectView) => void; busy: boolean; focus: boolean; onClose: () => void; hidden: boolean;
}) {
  const [shells, setShells] = useState(() => projectShells(chatKey));
  const [shell, setShell] = useState(() => shells.find(s => s.shown));
  const [error, setError] = useState("");
  const comment = useCommentDraft(chatKey, cwd);
  const files = !!view.files && !shell;
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => { tabs.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [shell, files]);
  const [filesUsed, useFiles] = useState(files);
  if (files && !filesUsed) useFiles(true);
  const changes = !shell && !files;
  const [changesUsed, useChanges] = useState(changes);
  if (changes && !changesUsed) useChanges(true);
  useEffect(() => {
    setShells(projectShells(chatKey));
    setShell(projectShells(chatKey).find(s => s.shown));
  }, [view]);
  const openFile = (target: FileRef) => {
    setError("");
    onView({ ...view, files: true, target });
  };
  const show = (next?: ProjectShell) => {
    showProjectShell(chatKey, next);
    setShells(projectShells(chatKey));
    setShell(next);
    requestAnimationFrame(() => next?.terminal?.focus());
  };
  const open = (old?: ProjectShell) => show(openProjectShell(chatKey, cwd, old));
  const stop = async (list: ProjectShell[], action: string) => {
    const busy = await busyProjectShells(list);
    const message = busy > 1 ? `Programs are running in ${busy} terminals. Stop them and ${action}?` : `A program is running in this terminal. Stop it and ${action}?`;
    if (busy && !await confirmDialog(message, { confirmLabel: "Stop and close", destructive: true })) return false;
    for (const item of list) closeProjectShell(chatKey, item);
    return true;
  };
  const closeShell = async (item: ProjectShell) => {
    const next = shells[shells.indexOf(item) + 1] ?? shells[shells.indexOf(item) - 1];
    if (await stop([item], "close the terminal")) show(shell === item ? next : shell);
  };
  return (
    <ResizablePane name="project" hidden={hidden} className="flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2">
        {shells.length > 0 && <button className={panelAction} aria-label="Back to Work" title={`Back to Work. ${shells.length > 1 ? "Terminals keep" : "The terminal keeps"} running.`} onClick={onClose}>
          <span className="rotate-180"><IconChevronRight /></span>
        </button>}
        <div ref={tabs} role="group" aria-label="Project views" className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <button autoFocus={focus} className={action} aria-pressed={changes} onClick={() => { show(); onView({ ...view, files: false }); }}>Changes</button>
          <button className={action} aria-pressed={files} onClick={() => { show(); onView({ ...view, files: true }); }}>Files</button>
          {!shells.length && <button className={action} aria-pressed={false} onClick={() => open()}>Terminal</button>}
          {shells.map(item => {
            const name = shells.length > 1 ? `Terminal ${item.number}` : "Terminal";
            return (
              <div key={item.number} className={`flex shrink-0 items-center rounded-md ${item === shell ? "bg-[var(--panel-2)]" : ""}`}>
                <button className={action} aria-pressed={item === shell} onClick={() => show(item)}>{name}</button>
                {item === shell && <button aria-label={`Close ${name.toLowerCase()}`} title={`Close ${name.toLowerCase()}`} onClick={() => void closeShell(item)}
                  className="mr-1 grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--txt-faint)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"><IconClose /></button>}
              </div>
            );
          })}
        </div>
        {shells.length > 0 && <button className={panelAction} aria-label="New terminal" title="New terminal" onClick={() => open()}><IconPlus /></button>}
        <div className="flex-1" />
        <PanelClose onClose={() => void stop(shells, "close the pane").then(ok => { if (ok) onClose(); })} label="Close project pane"
          hint={shells.length > 1 ? "Close pane and stop terminals" : shells.length ? "Close pane and stop terminal" : "Close pane"} />
      </div>
      <div className="flex items-center gap-2 border-b border-[var(--bd-soft)] py-1 pl-3 pr-2 text-xs text-[var(--txt-dim)]">
        <span className="min-w-0 flex-1 truncate" title={cwd}>{cwd}</span>
        <OpenIn cwd={cwd} onError={setError} className="shrink-0 rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">Open in</OpenIn>
      </div>
      {error && <p role="alert" className="px-3 py-2 text-sm text-[var(--danger)]">{error}</p>}
      <ProjectCommands chatKey={chatKey} cwd={cwd} commands={commands} onRun={show} />
      {changesUsed && <DiffView hidden={hidden || !changes} cwd={cwd} chat={chat} turns={turns} file={view.file} scope={scope} busy={busy} picked={comment.draft.picked} onPick={comment.pick} onShip={onShip} onError={setError} onOpen={openFile} />}
      {filesUsed && <FileView cwd={cwd} target={view.target} hidden={hidden || !files} busy={busy} find={!!view.find} onFind={() => onView({ ...view, find: undefined })} picked={comment.draft.picked} onPick={comment.pick} onError={setError} onOpen={openFile} />}
      {!shell && <CommentBar {...comment} onAdd={({ place, code }, text) => onComment({
        name: place, comment: text, text: code.slice(0, LONGEST) + (text && `\n\nComment: ${text}`),
        excerpt: code.length > LONGEST ? "First 20,000 characters only" : undefined,
      })} />}
      {shells.map(item => <div key={item.number} className={item === shell ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <Shell shell={item} restart={() => open(item)} />
      </div>)}
    </ResizablePane>
  );
}
