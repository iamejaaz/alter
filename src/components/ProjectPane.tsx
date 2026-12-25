import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ResizablePane from "./ResizablePane";
import SelectField from "./SelectField";
import PanelClose, { panelAction } from "./PanelClose";
import { IconReload } from "./Icons";
import { closeProjectShell, openProjectShell, projectShell, projectShellBusy, type ProjectShell } from "../lib/projectShell";
import { confirmDialog } from "../lib/confirm";
import { repoOf, type RepoGroup } from "../lib/repoGroups";
import type { ProjectCommand } from "../lib/store";
import type { Turn } from "./Checkpoints";
import { RepoField, SourceField, type Source } from "./ChangeSource";
import ProjectCommands from "./ProjectCommands";
import "@xterm/xterm/css/xterm.css";

interface Changes {
  files: string[];
  file: string | null;
  patch: string;
  repos?: RepoGroup[];
  cut?: boolean;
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
  chat?: string;
  turns?: Turn[];
  onComment: (line: string) => void;
}

function DiffView({ cwd, onComment, file, scope: edited, chat, turns = [] }: DiffProps) {
  const [request, setRequest] = useState<{ file?: string; source?: Source; fresh?: boolean; any?: boolean }>({ file });
  const [repo, setRepo] = useState<string>();
  const [groups, setGroups] = useState<RepoGroup[]>([]);
  const scope = request.source ? undefined : edited;
  const [data, setData] = useState<Changes>();
  const [error, setError] = useState("");
  const rows = useMemo(() => lines(data?.patch ?? ""), [data]);
  useEffect(() => {
    let closed = false;
    setError("");
    setData(undefined);
    queueMicrotask(() => {
      if (closed) return;
      void invoke<Changes>("project_diff", { cwd, file: request.file, scope, source: request.source, fresh: request.fresh }).then(
        result => {
          if (closed) return;
          setGroups(result.repos ?? []);
          if (!scope && (!request.file || request.any || result.file === request.file)) return setData(result);
          const files = scope ? result.files.filter(f => scope.includes(f)) : result.files;
          setData((request.any || result.file === request.file) && files.includes(result.file ?? "")
            ? { ...result, files } : { files, file: null, patch: "" });
        },
        e => { if (!closed) setError(String(e)); }
      );
    });
    return () => { closed = true; };
  }, [cwd, request, scope]);
  const names = groups.map(group => group.name);
  const inRepo = (file: string) => repo === undefined || repoOf(file, names) === repo;
  const listed = data?.files.filter(inRepo) ?? [];
  const failed = groups.filter(group => group.error && inRepo(group.name + "/"));
  const base = groups.find(group => group.name === repo)?.base ?? (groups.length === 1 ? groups[0].base : undefined);
  const none = !request.source ? "No local changes" : request.source.kind === "branch" ? "No changes in this branch" : "No changes in this turn";
  const open = data?.file ?? (data?.files.length ? request.file : undefined);
  const gone = open && !data!.file ? [open] : [];
  return (
    <>
      <div className="flex items-center gap-2 px-3 pt-2">
        <SourceField chat={chat} turns={turns} value={request.source} base={base} onChange={source => { setRepo(undefined); setRequest({ file: data?.file ?? undefined, source, any: true }); }} />
        {(groups.length > 1 || repo !== undefined) && <RepoField repos={groups} value={repo} onChange={next => {
          setRepo(next);
          const first = data?.files.find(file => next === undefined || repoOf(file, names) === next);
          if (first && !(data?.file && (next === undefined || repoOf(data.file, names) === next))) setRequest({ ...request, file: first, fresh: undefined, any: undefined });
        }} />}
      </div>
      <div className="flex items-center gap-2 border-b border-[var(--bd-soft)] px-3 py-2">
        {data && open && (listed.length || gone.length) ? (
          <SelectField className="flex-1" variant="compact" title="Changed file" value={open}
            options={[...gone, ...listed].map(file => ({ value: file, label: file.slice(file.lastIndexOf("/") + 1), description: folder(file), disabled: gone.includes(file) }))}
            detail={folder(open)} tooltip={open}
            onChange={file => setRequest({ ...request, file, fresh: undefined, any: undefined })} />
        ) : <p className="flex-1 text-sm text-[var(--txt-dim)]">{error || (data ? none : "Reading changes…")}</p>}
        {data?.file && listed.length > 1 && <span className="shrink-0 text-xs text-[var(--txt-dim)]">{listed.indexOf(data.file) + 1} of {listed.length}</span>}
        <button className={panelAction} title="Refresh changes" aria-label="Refresh changes" onClick={() => setRequest({ ...request, file: data?.file ?? request.file, fresh: true, any: !data?.file && request.any })}>
          <IconReload />
        </button>
      </div>
      {gone.length > 0 && <p className="px-3 py-2 text-sm text-[var(--txt-dim)]">No changes left in this file</p>}
      {failed.length > 0 && groups.length > 1 && <p className="px-3 pt-2 text-sm text-[var(--txt-dim)] [overflow-wrap:anywhere]">Could not read {failed.map(group => group.name || "this folder").join(", ")}. {failed.length === 1 ? failed[0].error : ""}</p>}
      {data?.cut && <p className="px-3 pt-2 text-sm text-[var(--txt-dim)]">This folder has many repositories, so some may be missing here. Attach one of them to see it.</p>}
      {data?.file && listed.includes(data.file) && <>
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

export default function ProjectPane({ chatKey, cwd, onClose, onComment, scope, file, hidden, focus, chat, turns, commands }: DiffProps & { commands?: ProjectCommand[]; chatKey: string; focus: boolean; onClose: () => void; hidden: boolean }) {
  const [session, setSession] = useState(() => projectShell(chatKey));
  const [shell, setShell] = useState(!!session?.shown);
  const show = (terminal: boolean) => {
    setShell(terminal);
    if (session) session.shown = terminal;
    else if (terminal) setSession(openProjectShell(chatKey, cwd));
  };
  const close = async () => {
    if (await projectShellBusy(chatKey) && !await confirmDialog("A program is running in this terminal. Stop it and close the pane?", { confirmLabel: "Stop and close", destructive: true })) return;
    closeProjectShell(chatKey);
    onClose();
  };
  return (
    <ResizablePane name="project" hidden={hidden} className="flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2">
        <button autoFocus={focus} className={action} aria-pressed={!shell} onClick={() => show(false)}>Changes</button>
        <button className={action} aria-pressed={shell} onClick={() => show(true)}>Terminal</button>
        <div className="flex-1" />
        <PanelClose onClose={() => void close()} label="Close project pane" hint={session ? "Close pane and stop terminal" : "Close pane"} />
      </div>
      <div className="truncate border-b border-[var(--bd-soft)] px-3 py-2 text-xs text-[var(--txt-dim)]" title={cwd}>{cwd}</div>
      <ProjectCommands chatKey={chatKey} cwd={cwd} commands={commands} onRun={shell => { setSession(shell); setShell(true); }} />
      {!shell && <DiffView cwd={cwd} file={file} scope={scope} chat={chat} turns={turns} onComment={onComment} />}
      {session && <div className={shell ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <Shell shell={session} restart={() => setSession(openProjectShell(chatKey, cwd))} />
      </div>}
    </ResizablePane>
  );
}
