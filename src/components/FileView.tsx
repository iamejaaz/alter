import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CodeView, { type LineRange } from "./CodeView";
import FileEditor from "./FileEditor";
import OpenIn from "./OpenIn";
import { panelAction } from "./PanelClose";
import { IconExternal, IconPencil, IconReload, IconSearch } from "./Icons";
import type { PickedCode } from "./CommentBar";
import { composing } from "../lib/escape";
import { codeLines } from "../lib/codeLines";
import { hasWords } from "../lib/chatSearch";
import { confirmDialog } from "../lib/confirm";
import { editedFiles, fileEdit, setFileEdit } from "../lib/fileEdits";
import { baseName, folderName, parseFileRef, type FileRef } from "../lib/fileRef";

interface Opened { file: string; text: string; version: string }

interface Props {
  cwd: string;
  target?: FileRef;
  hidden: boolean;
  busy: boolean;
  find: boolean;
  onFind: () => void;
  picked?: PickedCode;
  onOpen: (ref: FileRef) => void;
  onPick: (picked: PickedCode, focus: boolean, look?: boolean) => boolean;
  onError: (message: string) => void;
}

const GONE = "This file is no longer there.";
const recent = new Map<string, string[]>();
const plain = (text: string) => text.replace(/\r\n?/g, "\n");
const lineHeight = (box: HTMLElement) => parseFloat(getComputedStyle(box.querySelector(".code-line")!).lineHeight);
const quiet = "h-7 shrink-0 rounded-md px-2 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";

function search(files: string[], query: string) {
  const q = query.toLowerCase();
  const rank = (file: string) => {
    const name = baseName(file).toLowerCase();
    return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
  };
  return files.filter(file => hasWords(file, q)).map(file => ({ file, rank: rank(file) }))
    .sort((a, b) => a.rank - b.rank || a.file.length - b.file.length).slice(0, 100).map(({ file }) => file);
}

export default function FileView({ cwd, target, hidden, busy, find, onFind, picked, onOpen, onPick, onError }: Props) {
  const [data, setData] = useState<Opened>();
  const [problem, setProblem] = useState("");
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState<string>();
  const [files, setFiles] = useState<string[]>();
  const [index, setIndex] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const shownFor = useRef<FileRef>();
  const wanted = useRef("");
  const savingFile = useRef<string>();
  const topLine = useRef(1);
  const [stamp, setStamp] = useState(0);

  const path = target?.path;
  const latest = useRef({ data, path });
  latest.current = { data, path };
  const readList = () => invoke<string[]>("project_files", { cwd }).then(found => { setFiles(found ?? []); return found ?? []; });

  const load = async (name: string, change: boolean) => {
    wanted.current = name;
    const current = () => wanted.current === name && (change || savingFile.current !== name);
    try {
      const next = await invoke<Opened>("project_file_open", { cwd, file: name });
      if (!current()) return;
      const edit = fileEdit(cwd, next.file);
      setProblem("");
      setConflict(!!edit && edit.version !== next.version);
      setEdited(!!edit);
      if (edit || change) setEditing(!!edit);
      const before = latest.current.data;
      if (!edit || change || before?.file !== next.file) {
        if (before?.text !== next.text) setStamp(n => n + 1);
        setData(next);
      }
      if (change) {
        recent.set(cwd, [next.file, ...(recent.get(cwd) ?? []).filter(f => f !== next.file)].slice(0, 8));
        if (next.file !== name) onOpen({ ...target!, path: next.file });
      }
    } catch (e) {
      if (!current()) return;
      const message = String(e);
      if (change && message === GONE && !fileEdit(cwd, name)) {
        const end = "/" + name.replace(/^(?:\.\/|[ab]\/|\/)+/, "");
        const found = (await readList().catch(() => [])).filter(file => ("/" + file).endsWith(end));
        if (!current()) return;
        if (found.length === 1) return onOpen({ ...target!, path: found[0] });
        if (found.length) {
          setQuery(end.slice(1));
          requestAnimationFrame(() => field.current?.focus());
          return;
        }
      }
      const edit = fileEdit(cwd, name);
      if (edit) {
        setData({ file: name, text: edit.text, version: edit.version });
        setEditing(true);
        setEdited(true);
        setConflict(true);
      }
      setProblem(message);
    }
  };

  useEffect(() => {
    if (!path) return;
    setQuery(undefined);
    if (latest.current.data?.file === path) void load(path, false);
    else {
      setData(undefined);
      setEditing(false);
      setEdited(false);
      setConflict(false);
      topLine.current = target.line ?? 1;
      void load(path, true);
    }
  }, [cwd, target]);
  useEffect(() => {
    if (hidden) return;
    const refresh = () => {
      const { data, path } = latest.current;
      if (data && data.file === path) void load(path, false);
    };
    if (!busy) refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [cwd, hidden, busy]);
  useEffect(() => { if (!hidden && !path) field.current?.focus(); }, [hidden]);
  useEffect(() => {
    if (!find || hidden) return;
    field.current?.focus();
    onFind();
  }, [find, hidden]);

  const text = useMemo(() => data ? plain(data.text) : "", [data]);
  const lines = useMemo(() => {
    const html = codeLines(text, data?.file ?? "");
    if (html.length > 1 && !html[html.length - 1]) html.pop();
    const width = Math.max(3, String(html.length).length);
    return html.map((html, i) => ({ html, number: String(i + 1).padStart(width) }));
  }, [text, data?.file]);
  const codeAt = ([from, to]: LineRange) => text.split("\n").slice(from, to + 1).join("\n");
  const shown = useMemo<LineRange | undefined>(() => target?.line ? [target.line - 1, (target.end ?? target.line) - 1] : undefined, [target]);
  useLayoutEffect(() => {
    if (!data || data.file !== path || hidden || editing || shownFor.current === target) return;
    shownFor.current = target;
    const box = scroller.current!;
    const line = shown && box.querySelector<HTMLElement>(`[data-i="${Math.min(shown[0], lines.length - 1)}"]`);
    box.scrollTop = line ? box.scrollTop + line.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3 : 0;
    box.scrollLeft = 0;
  }, [data, hidden, target, editing]);

  useLayoutEffect(() => {
    if (editing || topLine.current === 1 || !scroller.current) return;
    scroller.current.scrollTop = (topLine.current - 1) * lineHeight(scroller.current);
  }, [editing]);

  const eol = data?.text.includes("\r\n") ? "\r\n" : "\n";
  const editable = useMemo(() => !!data && text.replace(/\n/g, eol) === data.text, [data]);
  const edit = () => {
    const box = scroller.current!;
    topLine.current = Math.round(box.scrollTop / lineHeight(box)) + 1;
    setEditing(true);
  };
  const type = (value: string) => {
    if (!data) return;
    const changed = value !== text;
    setFileEdit(cwd, data.file, changed || conflict ? { text: value.replace(/\n/g, eol), version: fileEdit(cwd, data.file)?.version ?? data.version } : undefined,
      () => onError("There is no room to keep these edits after a restart. Save the file before you quit Alter."));
    setEdited(changed || conflict);
  };
  const save = async () => {
    const mine = data && fileEdit(cwd, data.file);
    if (!mine || saving || conflict) return;
    setSaving(true);
    savingFile.current = data.file;
    onError("");
    const open = () => latest.current.data?.file === data.file;
    try {
      const next = await invoke<Opened>("project_file_save", { cwd, file: data.file, text: mine.text, version: mine.version });
      const now = fileEdit(cwd, data.file);
      const more = !!now && now.text !== mine.text;
      setFileEdit(cwd, data.file, more ? { text: now.text, version: next.version } : undefined);
      if (!open()) return;
      setEdited(more);
      if (!more && next.text !== mine.text) setStamp(n => n + 1);
      setData(next);
    } catch (e) {
      if (String(e) === "changed") {
        if (open()) setConflict(true);
        else onError(`${baseName(data.file)} was not saved because it changed on disk. Your edits are kept.`);
      } else onError(`Not saved. ${String(e)}`);
    } finally {
      savingFile.current = undefined;
      setSaving(false);
    }
  };
  const discard = async () => {
    if (!data) return;
    if (edited && !await confirmDialog(`Discard your edits to ${baseName(data.file)}? They cannot be brought back.`, { confirmLabel: "Discard edits", destructive: true })) return;
    setFileEdit(cwd, data.file);
    setEdited(false);
    setConflict(false);
    finish();
    if (problem === GONE) setData(undefined);
    void load(data.file, false);
  };
  const pencil = useRef<HTMLButtonElement>(null);
  const finish = () => {
    setEditing(false);
    requestAnimationFrame(() => pencil.current?.focus());
  };
  const leave = () => { if (!edited) finish(); };

  const unsaved = query === undefined ? [] : editedFiles(cwd);
  const results = useMemo(() => {
    if (query === undefined) return [];
    const q = query.trim();
    const ref = parseFileRef(q);
    if (ref?.path) return search(files ?? [], ref.path);
    return [...new Set([...unsaved, ...(recent.get(cwd) ?? []), ...(files ?? [])])].slice(0, 100);
  }, [query, files]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [index, results]);
  const openResult = (file?: string) => {
    if (!file) return;
    onOpen({ path: file, line: parseFileRef(query ?? "")?.line });
    setQuery(undefined);
    field.current?.blur();
  };

  return (
    <div className={hidden ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
      <div className="flex items-center gap-1 border-b border-[var(--bd-soft)] px-3 py-2">
        <div className="relative min-w-0 flex-1">
          <span aria-hidden className="pointer-events-none absolute left-2 top-2 text-[var(--txt-faint)] [&_svg]:h-4 [&_svg]:w-4"><IconSearch /></span>
          <input ref={field} role="combobox" aria-label="Find a file" aria-expanded={query !== undefined} aria-controls="project-file-list"
            aria-activedescendant={results[index] ? `project-file-${index}` : undefined} autoComplete="off" spellCheck={false}
            placeholder="Find a file" title={path} value={query ?? path ?? ""}
            className="h-8 w-full truncate rounded-lg border border-[var(--bd)] bg-[var(--input)] pl-8 pr-2 text-[0.8125rem] text-[var(--txt)] focus:border-[var(--txt-faint)] focus:outline-none"
            onFocus={event => {
              if (query === undefined) setQuery("");
              setIndex(0);
              void readList().catch(e => onError(String(e)));
              event.currentTarget.select();
            }}
            onBlur={() => setQuery(undefined)}
            onChange={event => { setQuery(event.target.value); setIndex(0); }}
            onKeyDown={event => {
              if (composing(event.nativeEvent)) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setIndex(i => Math.max(0, Math.min(results.length - 1, i + (event.key === "ArrowDown" ? 1 : -1))));
              } else if (event.key === "Enter") {
                event.preventDefault();
                openResult(results[index]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }} />
        </div>
        {data && !editing && <button ref={pencil} className={panelAction + " disabled:opacity-40"} disabled={!editable} title={editable ? "Edit this file" : "This file mixes line endings. Edit it in your editor."} aria-label="Edit this file" onClick={edit}><IconPencil /></button>}
        {data && editing && <>
          {edited ? <button className={quiet} disabled={saving} onClick={() => void discard()}>Discard</button> : <button className={quiet} onClick={leave}>Done</button>}
          <button className="h-7 shrink-0 rounded-md bg-[var(--txt)] px-2.5 text-[0.8125rem] font-medium text-[var(--bg)] hover:opacity-80 disabled:opacity-25"
            disabled={!edited || saving || conflict} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
        </>}
        {path && (data || problem.includes("Open in")) && <OpenIn cwd={cwd} file={data?.file ?? path} line={target?.line} onError={onError} className={panelAction}><IconExternal /></OpenIn>}
        {data && !editing && <button className={panelAction} title="Refresh file" aria-label="Refresh file" onClick={() => void load(data.file, false)}><IconReload /></button>}
      </div>
      {conflict && data && (
        <div role="alert" className="border-b border-[var(--bd-soft)] bg-[var(--panel)] px-3 py-2 text-[0.8125rem] text-[var(--txt)]">
          <p>{problem === GONE ? "This file is no longer on disk. Your edits are kept here." : "This file changed on disk after you opened it. Nothing was overwritten, and your edits are kept here."}</p>
          <div className="mt-1.5 flex gap-1.5">
            <button className={`${quiet} border border-[var(--bd)]`} onClick={() => {
              void navigator.clipboard.writeText(plain(fileEdit(cwd, data.file)?.text ?? "")).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }, () => onError("Could not copy your text."));
            }}>{copied ? "Copied" : "Copy my text"}</button>
            <button className={quiet} onClick={() => void discard()}>{problem === GONE ? "Discard my edits" : "Load the new version"}</button>
          </div>
        </div>
      )}
      {problem && !conflict && query === undefined && <p role="alert" className="px-3 py-3 text-sm text-[var(--txt-dim)]">{problem}</p>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {query !== undefined && (
          <div ref={list} id="project-file-list" role="listbox" aria-label="Files" className="absolute inset-0 z-10 overflow-y-auto overscroll-contain bg-[var(--bg)] p-1.5" onMouseDown={event => event.preventDefault()}>
            {results.map((file, i) => (
              <button key={file} id={`project-file-${i}`} role="option" tabIndex={-1} aria-selected={i === index} title={file}
                className={`flex w-full min-w-0 items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-[0.8125rem] ${i === index ? "bg-[var(--panel-2)]" : ""}`}
                onMouseMove={() => setIndex(i)} onClick={() => openResult(file)}>
                <span className="max-w-full shrink-0 truncate text-[var(--txt)]">{baseName(file)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-[var(--txt-faint)]">{folderName(file)}</span>
                {unsaved.includes(file) && <span className="shrink-0 text-xs text-[var(--txt-dim)]">Not saved</span>}
              </button>
            ))}
            {!results.length && <p role="status" className="px-2 py-3 text-sm text-[var(--txt-dim)]">{files ? "No matching files" : "Reading files…"}</p>}
          </div>
        )}
        {!path && query === undefined && <p className="px-3 py-3 text-sm text-[var(--txt-dim)]">Find a file above, or select a file name in an answer.</p>}
        {data && editing && <FileEditor key={data.file + stamp} name={baseName(data.file)} text={plain(fileEdit(cwd, data.file)?.text ?? data.text)} line={topLine} onChange={type} onSave={() => void save()} onDone={leave} />}
        {data && !editing && (
          <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-[var(--code-bg)]">
            <CodeView label={`Contents of ${data.file}`} lines={lines} shown={shown} picked={picked?.view === "file" && picked.file === data.file && picked.code === codeAt(picked.range) ? picked.range : undefined}
              onPick={([from, to], focus, look) => onPick({
                view: "file", file: data.file, range: [from, to], place: `${data.file}:${from + 1}${to > from ? `-${to + 1}` : ""}`,
                code: codeAt([from, to]),
              }, focus, look)} />
          </div>
        )}
      </div>
    </div>
  );
}
