import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import ActionMenu from "./ActionMenu";
import CodeView from "./CodeView";
import OpenIn from "./OpenIn";
import { panelAction } from "./PanelClose";
import { RepoField, SourceField, type Source } from "./ChangeSource";
import type { Turn } from "./Checkpoints";
import { Chevron, IconChevronRight, IconExternal, IconEye, IconReload } from "./Icons";
import type { PickedCode } from "./CommentBar";
import { baseName, folderName, type FileRef } from "../lib/fileRef";
import { patchLines, patchPlace, sideBySide } from "../lib/patch";
import { repoOf, type RepoGroup } from "../lib/repoGroups";
import { shipLabel, type Ship, type ShipPlace } from "../lib/shipPrompt";

interface Changes {
  files: string[];
  file: string | null;
  patch: string;
  repos?: RepoGroup[];
  cut?: boolean;
}

interface Props {
  cwd: string;
  file?: string;
  scope?: string[];
  chat?: string;
  turns?: Turn[];
  hidden: boolean;
  busy: boolean;
  picked?: PickedCode;
  onPick: (picked: PickedCode, focus: boolean, look?: boolean) => boolean;
  onOpen: (ref: FileRef) => void;
  onShip: (action: Ship, clean: boolean, where?: ShipPlace) => void;
  onError: (message: string) => void;
}

const MANY = 20;
const PAGE = 200;
const spaceKey = "alter.hideWhitespace";
const columnKey = "alter.oneColumnDiff";
const WIDE = 760;
const menu = "relative h-8 shrink-0 rounded-lg pl-2 pr-5 text-[0.8125rem] font-medium text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] aria-expanded:bg-[var(--panel-2)]";

function FileChanges({ cwd, file, source, from, folded, onFold, hideSpace, split, stamp, scroller, queue, picked, onPick, onOpen, onError }: Pick<Props, "cwd" | "picked" | "onPick" | "onOpen" | "onError"> & {
  file: string; source?: Source; from: string; folded: boolean; onFold: () => void; hideSpace: boolean; split: boolean; stamp: number; scroller: RefObject<HTMLDivElement>; queue: { current: Promise<unknown> };
}) {
  const root = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const [patch, setPatch] = useState<string>();
  const [error, setError] = useState("");
  useEffect(() => {
    const observer = new IntersectionObserver(seen => {
      if (seen.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: scroller.current, rootMargin: "400px 0px" });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  const wanted = near && !folded;
  useEffect(() => {
    if (!wanted) return;
    let closed = false;
    queue.current = queue.current.then(async () => {
      if (closed) return;
      const [next, failed] = await invoke<Changes>("project_diff", { cwd, file, scope: [file], source, hideSpace }).then(
        result => [result.file === file ? result.patch : "", result.file === file ? "" : "No changes left in this file"], e => ["", String(e)]);
      if (closed) return;
      setPatch(next);
      setError(failed);
    });
    return () => { closed = true; };
  }, [cwd, file, wanted, hideSpace, stamp]);
  const { rows, added, removed, cut } = useMemo(() => patchLines(patch ?? "", file), [patch, file]);
  const lines = useMemo(() => split && added && removed ? sideBySide(rows) : rows, [rows, split]);
  const box = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  useEffect(() => {
    const above = root.current!.getBoundingClientRect().top < scroller.current!.getBoundingClientRect().top;
    const now = box.current?.offsetHeight ?? 0;
    if (above && height.current && !folded && !CSS.supports("overflow-anchor", "auto")) scroller.current!.scrollTop += now - height.current;
    height.current = now;
  }, [lines, folded]);
  const line = rows.find(row => row.kind === "add")?.after ?? rows.find(row => row.after)?.after;
  const chosen = picked?.view === "changes" && picked.file === file && picked.source === from ? picked : undefined;
  const now = chosen && patchPlace(rows, chosen.range, file);
  const marked = now && now.place === chosen.place && now.code === chosen.code ? chosen.range : undefined;
  const gone = !!patch && !added && removed > 0 && !rows.some(row => row.after);
  return (
    <section ref={root} data-changes={file} aria-label={`Changes in ${file}`} className="border-b border-[var(--bd-soft)]">
      <div className="sticky top-0 z-10 flex h-9 items-center gap-1 bg-[var(--bg)] pl-1 pr-2">
        <button className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-[0.8125rem] hover:bg-[var(--panel-2)]" aria-expanded={!folded} title={file} onClick={onFold}>
          <span aria-hidden className={`shrink-0 text-[var(--txt-dim)] transition-transform ${folded ? "" : "rotate-90"}`}><IconChevronRight /></span>
          <span className="max-w-full shrink-0 truncate text-[var(--txt)]">{baseName(file)}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-[var(--txt-faint)]">{folderName(file)}</span>
          {added + removed > 0 && <span className="shrink-0 text-xs tabular-nums"><span className="text-[var(--ok)]">+{added}</span> <span className="text-[var(--danger)]">−{removed}</span></span>}
        </button>
        {!gone && <button className={panelAction} title="Show the whole file" aria-label={`Show the whole file ${file}`} onClick={() => onOpen({ path: file, line })}><IconEye /></button>}
        {!gone && <OpenIn cwd={cwd} file={file} line={line} onError={onError} className={panelAction}><IconExternal /></OpenIn>}
      </div>
      {!folded && <div ref={box}>
        {patch === undefined ? <p className="h-40 px-3 py-2 text-sm text-[var(--txt-faint)]">Reading changes…</p>
          : error || !rows.length ? <p className="px-3 pb-3 pt-1 text-sm text-[var(--txt-dim)]">{error || (hideSpace ? "Only whitespace changes" : "No text changes")}</p>
          : <div className="overflow-x-auto overflow-y-hidden bg-[var(--code-bg)]">
            <CodeView label={`Changes in ${file}`} lines={lines} picked={marked}
              onPick={(range, focus, look) => onPick({ view: "changes", source: from, file, range, ...patchPlace(rows, range, file) }, focus, look)} />
          </div>}
        {cut && <p className="px-3 py-2 text-sm text-[var(--txt-dim)]">Preview limited to 5,000 lines.</p>}
      </div>}
    </section>
  );
}

export default function DiffView({ cwd, file, scope: edited, chat, turns = [], hidden, busy, picked, onPick, onOpen, onShip, onError }: Props) {
  const [source, setSource] = useState<Source>();
  const [repo, setRepo] = useState<string>();
  const [groups, setGroups] = useState<RepoGroup[]>([]);
  const [cut, setCut] = useState(false);
  const [all, setFiles] = useState<string[]>();
  const [error, setError] = useState("");
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [most, setMost] = useState(PAGE);
  const [stamp, setStamp] = useState(0);
  const fresh = useRef(false);
  const [whole, setWhole] = useState(false);
  const scope = source || whole ? undefined : edited;
  const [hideSpace, setHideSpace] = useState(() => localStorage.getItem(spaceKey) === "1");
  const [oneColumn, setOneColumn] = useState(() => localStorage.getItem(columnKey) === "1");
  const [wide, setWide] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width } }]) => { if (width) setWide(width >= WIDE); });
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const started = useRef(false);
  const before = useRef({ hidden, busy });
  useEffect(() => {
    if (!hidden && (before.current.hidden || before.current.busy && !busy)) setStamp(n => n + 1);
    before.current = { hidden, busy };
  }, [hidden, busy]);
  useEffect(() => {
    let closed = false;
    void invoke<Changes>("project_diff", { cwd, scope: scope ?? null, source, fresh: fresh.current }).then(result => {
      if (closed) return;
      fresh.current = false;
      setGroups(result.repos ?? []);
      setCut(!!result.cut);
      const found = scope ? result.files.filter(f => scope.includes(f)) : result.files;
      if (!started.current) {
        started.current = true;
        if (file && !source) setFolded(new Set(found.filter(f => f !== file)));
        else if (found.length > MANY) setFolded(new Set(found));
        if (file && !source) requestAnimationFrame(() => scroller.current?.querySelector(`[data-changes="${CSS.escape(file)}"]`)?.scrollIntoView());
      }
      setError("");
      setFiles(found);
    }, e => { if (!closed) setError(String(e)); });
    return () => { closed = true; };
  }, [cwd, scope, source, stamp]);
  const names = groups.map(group => group.name);
  const inRepo = (name: string) => repo === undefined || repoOf(name, names) === repo;
  const files = repo === undefined ? all : all?.filter(inRepo);
  const failed = groups.length > 1 ? groups.filter(group => group.error && inRepo(group.name + "/")) : [];
  const base = groups.find(group => group.name === repo)?.base ?? (groups.length === 1 ? groups[0].base : undefined);
  const none = !source ? "No local changes" : source.kind === "branch" ? "No changes in this branch" : "No changes in this turn";
  const from = !source ? "" : source.kind === "branch" ? "branch" : source.id;
  const clean = !scope && !files?.length;
  const several = groups.length > 1 || repo !== undefined;
  const where = several ? { repo, repos: groups.filter(group => group.count).map(group => group.name) } : undefined;
  const counted = !files?.length ? "" : scope ? `${files.length} ${files.length === 1 ? "file" : "files"} from this chat` : files.length === 1 ? "1 changed file" : `${files.length} changed files`;
  const allFolded = !!files?.length && files.every(f => folded.has(f));
  return (
    <div className={hidden ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
      <div className="flex flex-wrap items-center gap-1 px-2 pt-2">
        <SourceField chat={chat} turns={turns} value={source} base={base} limited={!!scope} onChange={next => {
          started.current = false;
          setRepo(undefined);
          setFolded(new Set());
          setMost(PAGE);
          setError("");
          setFiles(undefined);
          setWhole(true);
          setSource(next);
        }} />
        <p className="min-w-0 flex-1 basis-16 truncate pl-1 text-xs text-[var(--txt-faint)]">{!error && counted}</p>
        {!!files?.length && <ActionMenu label="View changes as" title="Fold files, hide whitespace changes or change the columns" className={menu}
          options={[{ value: "fold", label: allFolded ? "Unfold all files" : "Fold all files" }, { value: "space", label: hideSpace ? "Show whitespace changes" : "Hide whitespace changes" },
            ...(wide ? [{ value: "columns", label: oneColumn ? "Show side by side" : "Show in one column" }] : [])]}
          onPick={value => {
            if (value === "fold") return setFolded(new Set(allFolded ? [] : files));
            if (value === "columns") {
              localStorage.setItem(columnKey, oneColumn ? "0" : "1");
              return setOneColumn(!oneColumn);
            }
            localStorage.setItem(spaceKey, hideSpace ? "0" : "1");
            setHideSpace(!hideSpace);
          }}>View<Chevron /></ActionMenu>}
        {files && !source && <ActionMenu label="Commit and share" title="Ask the agent to commit or share this work" className={menu}
          options={(["commit", "push", "pr"] as Ship[]).filter(action => !clean || action !== "commit").map(action => ({ value: action, label: shipLabel(action, clean) }))}
          onPick={action => onShip(action as Ship, clean, where)}>
          {clean ? "Share" : "Commit"}<Chevron />
        </ActionMenu>}
        <button className={panelAction} title="Refresh changes" aria-label="Refresh changes" onClick={() => { fresh.current = true; setStamp(n => n + 1); }}><IconReload /></button>
      </div>
      {several && <div className="px-2 pt-2"><RepoField repos={groups} value={repo} onChange={setRepo} /></div>}
      <div className="border-b border-[var(--bd-soft)] pt-2">
        {(error || !counted) && <p className="px-3 pb-2 text-sm text-[var(--txt-dim)]">{error || (!files ? "Reading changes…" : none)}</p>}
      </div>
      {failed.length > 0 && <p className="px-3 pt-2 text-sm text-[var(--txt-dim)] [overflow-wrap:anywhere]">Could not read {failed.map(group => group.name || "this folder").join(", ")}. {failed.length === 1 ? failed[0].error : ""}</p>}
      {cut && <p className="px-3 pt-2 text-sm text-[var(--txt-dim)]">This folder has many repositories, so some may be missing here. Attach one of them to see it.</p>}
      {file && !source && all && !all.includes(file) && <p className="px-3 py-2 text-sm text-[var(--txt-dim)]">No changes left in {file}</p>}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        {(scope ? files : files?.slice(0, most))?.map(name => <FileChanges key={from + ":" + name} cwd={cwd} file={name} source={source} from={from} folded={folded.has(name)} hideSpace={hideSpace} split={wide && !oneColumn} stamp={stamp} scroller={scroller} queue={queue}
          onFold={() => setFolded(old => {
            const next = new Set(old);
            if (!next.delete(name)) next.add(name);
            return next;
          })}
          picked={picked} onPick={onPick} onOpen={onOpen} onError={onError} />)}
        {!scope && !!files && files.length > most && <button className="m-1 rounded-md px-2 py-1.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" onClick={() => setMost(n => n + PAGE)}>
          Show {Math.min(PAGE, files.length - most)} more files
        </button>}
      </div>
    </div>
  );
}
