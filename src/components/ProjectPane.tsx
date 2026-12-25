import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ResizablePane from "./ResizablePane";
import SelectField from "./SelectField";
import OpenIn from "./OpenIn";
import FileView from "./FileView";
import CommentBar, { useCommentDraft } from "./CommentBar";
import type { FileRef } from "../lib/fileRef";
import ActionMenu from "./ActionMenu";
import { shipLabel, type Ship } from "../lib/shipPrompt";
import PanelClose, { panelAction } from "./PanelClose";
import { Chevron, IconChevronRight, IconClose, IconExternal, IconPlus, IconReload } from "./Icons";
import { busyProjectShells, closeProjectShell, openProjectShell, projectShells, showProjectShell, type ProjectShell } from "../lib/projectShell";
import { confirmDialog } from "../lib/confirm";
import "@xterm/xterm/css/xterm.css";

interface Changes {
  files: string[];
  file: string | null;
  patch: string;
}

function lines(patch: string) {
  let before = 0, after = 0;
  return patch.split("\n", 5001).map(text => {
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
    } else if (before || after) {
      if (text.startsWith("+")) return { text, after: after++ };
      if (text.startsWith("-")) return { text, before: before++ };
      if (text.startsWith(" ")) return { text, before: before++, after: after++ };
    }
    return { text };
  });
}

const folder = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

const action = "rounded-md px-2 py-1 text-sm text-[var(--txt-dim)] hover:bg-[var(--panel-2)] aria-pressed:bg-[var(--panel-2)] aria-pressed:text-[var(--txt)]";

interface DiffProps {
  cwd: string;
  file?: string;
  scope?: string[];
  onComment: (line: string) => void;
  onShip: (action: Ship, clean: boolean) => void;
}

function DiffView({ cwd, onComment, onShip, file, scope, onError }: DiffProps & { onError: (message: string) => void }) {
  const [request, setRequest] = useState<{ file?: string }>({ file });
  const [data, setData] = useState<Changes>();
  const [error, setError] = useState("");
  const rows = useMemo(() => lines(data?.patch ?? ""), [data]);
  useEffect(() => {
    let closed = false;
    setError("");
    setData(undefined);
    queueMicrotask(() => {
      if (closed) return;
      void invoke<Changes>("project_diff", { cwd, file: request.file, scope }).then(
        result => {
          if (closed) return;
          if (!scope && (!request.file || result.file === request.file)) return setData(result);
          const files = scope ? result.files.filter(f => scope.includes(f)) : result.files;
          setData(result.file === request.file && files.includes(request.file ?? "")
            ? { ...result, files } : { files, file: null, patch: "" });
        },
        e => { if (!closed) setError(String(e)); }
      );
    });
    return () => { closed = true; };
  }, [cwd, request, scope]);
  const open = data?.file ?? (data?.files.length ? request.file : undefined);
  const gone = open && !data!.file ? [open] : [];
  const clean = !scope && !data?.files.length;
  return (
    <>
      <div className="flex items-center gap-2 border-b border-[var(--bd-soft)] px-3 py-2">
        {data && open ? (
          <SelectField className="flex-1" variant="compact" title="Changed file" value={open}
            options={[...gone, ...data.files].map(file => ({ value: file, label: file.slice(file.lastIndexOf("/") + 1), description: folder(file), disabled: gone.includes(file) }))}
            detail={folder(open)} tooltip={open}
            onChange={file => setRequest({ file })} />
        ) : <p className="flex-1 text-sm text-[var(--txt-dim)]">{error || (data ? "No local changes" : "Reading changes…")}</p>}
        {data?.file && data.files.length > 1 && <span className="shrink-0 text-xs text-[var(--txt-dim)]">{data.files.indexOf(data.file) + 1} of {data.files.length}</span>}
        {data && <ActionMenu label="Commit and share" title="Ask the agent to commit or share this work"
          className="relative h-8 shrink-0 rounded-lg pl-2 pr-5 text-[0.8125rem] font-medium text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] aria-expanded:bg-[var(--panel-2)]"
          options={(["commit", "push", "pr"] as Ship[]).filter(action => !clean || action !== "commit").map(action => ({ value: action, label: shipLabel(action, clean) }))}
          onPick={action => onShip(action as Ship, clean)}>
          {clean ? "Share" : "Commit"}<Chevron />
        </ActionMenu>}
        {data?.file && <OpenIn cwd={cwd} file={data.file} onError={onError} className={panelAction}><IconExternal /></OpenIn>}
        <button className={panelAction} title="Refresh changes" aria-label="Refresh changes" onClick={() => setRequest({ file: data?.file ?? request.file })}>
          <IconReload />
        </button>
      </div>
      {gone.length > 0 && <p className="px-3 py-2 text-sm text-[var(--txt-dim)]">No changes left in this file</p>}
      {data?.file && <>
        <p className="px-3 py-2 text-xs text-[var(--txt-faint)]">Click a line to draft feedback in the chat.</p>
        <div key={data.file} className="min-h-0 flex-1 overflow-auto bg-[var(--code-bg)] font-mono text-xs leading-5">
          {rows.slice(0, 5000).map(({ text, before, after }, index) => {
            if (!before && !after) return <div key={index} className="whitespace-pre px-2 text-[var(--txt-faint)]">{text}</div>;
            const number = after || before;
            const side = after ? "new" : "old";
            return (
              <button key={index} className={`flex min-w-full w-max whitespace-pre text-left hover:bg-[var(--panel-2)] ${!after ? "text-[var(--hl-keyword)]" : !before ? "text-[var(--hl-type)]" : "text-[var(--code-txt)]"}`}
                title={`Comment on ${side} line ${number}`}
                onClick={() => onComment(`${data.file}:${number} (${side} line) ${text.slice(1, 501)}\nFeedback: `)}>
                <span className="w-12 text-right text-[var(--txt-faint)]">{before}</span>
                <span className="mr-3 w-12 text-right text-[var(--txt-faint)]">{after}</span>
                {text}
              </button>
            );
          })}
          {rows.length > 5000 && <p className="p-2">Preview limited to 5,000 lines.</p>}
        </div>
      </>}
    </>
  );
}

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
    <div ref={host} aria-label="Project shell" className="min-h-0 flex-1 overflow-hidden bg-[var(--code-bg)] p-2" onKeyDown={e => e.stopPropagation()} />
    {message && <div className="flex items-center justify-between gap-1 p-2 text-sm"><span role="status">{message}</span>{shell.ended && <button className={action} onClick={restart}>Restart</button>}</div>}
  </>;
}

export interface ProjectView {
  file?: string;
  files?: boolean;
  target?: FileRef;
  find?: boolean;
}

export default function ProjectPane({ chatKey, cwd, onClose, onComment, onShip, scope, view, onView, busy, hidden, focus }: Omit<DiffProps, "file"> & {
  chatKey: string; view: ProjectView; onView: (view: ProjectView) => void; busy: boolean; focus: boolean; onClose: () => void; hidden: boolean;
}) {
  const [shells, setShells] = useState(() => projectShells(chatKey));
  const [shell, setShell] = useState(() => shells.find(s => s.shown));
  const [error, setError] = useState("");
  const comment = useCommentDraft(cwd);
  const files = !!view.files && !shell;
  const [filesUsed, useFiles] = useState(files);
  if (files && !filesUsed) useFiles(true);
  useEffect(() => { setShell(projectShells(chatKey).find(s => s.shown)); }, [view]);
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
        <div role="group" aria-label="Project views" className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <button autoFocus={focus} className={action} aria-pressed={!shell && !files} onClick={() => { show(); onView({ ...view, files: false }); }}>Changes</button>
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
      {!shell && !files && <DiffView cwd={cwd} file={view.file} scope={scope} onComment={onComment} onShip={onShip} onError={setError} />}
      {filesUsed && <FileView cwd={cwd} target={view.target} hidden={hidden || !files} busy={busy} find={!!view.find} onFind={() => onView({ ...view, find: undefined })} picked={comment.draft.picked} onPick={comment.pick} onError={setError}
        onOpen={target => { setError(""); onView({ ...view, files: true, target }); }} />}
      {!shell && <CommentBar {...comment} onAdd={({ place, code }, text) => onComment(`${place} ${code.includes("\n") ? `\n${code}` : code.trim()}\nFeedback: ${text}`)} />}
      {shells.map(item => <div key={item.number} className={item === shell ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <Shell shell={item} restart={() => open(item)} />
      </div>)}
    </ResizablePane>
  );
}
