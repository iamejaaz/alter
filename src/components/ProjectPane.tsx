import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import ResizablePane from "./ResizablePane";
import SelectField from "./SelectField";
import PanelClose, { panelAction } from "./PanelClose";
import { IconReload } from "./Icons";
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

const action = "rounded-md px-2 py-1 text-sm text-[var(--txt-dim)] hover:bg-[var(--panel-2)] aria-pressed:bg-[var(--panel-2)] aria-pressed:text-[var(--txt)]";

interface DiffProps {
  cwd: string;
  file?: string;
  scope?: string[];
  onComment: (line: string) => void;
}

function DiffView({ cwd, onComment, file, scope }: DiffProps) {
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
          if (!scope) return setData(result);
          const files = result.files.filter(f => scope.includes(f));
          setData(result.file === request.file && files.includes(request.file ?? "")
            ? { ...result, files } : { files, file: null, patch: "" });
        },
        e => { if (!closed) setError(String(e)); }
      );
    });
    return () => { closed = true; };
  }, [cwd, request, scope]);
  return (
    <>
      <div className="flex items-center gap-2 border-b border-[var(--bd-soft)] px-3 py-2">
        {data?.file ? (
          <SelectField className="flex-1" variant="compact" title="Changed file" value={data.file}
            options={data.files.map(file => ({ value: file, label: file }))}
            onChange={file => setRequest({ file })} />
        ) : <p className="flex-1 text-sm text-[var(--txt-dim)]">{error || (data ? "No local changes" : "Reading changes…")}</p>}
        <button className={panelAction} title="Refresh changes" aria-label="Refresh changes" onClick={() => setRequest({ file: data?.file ?? request.file })}>
          <IconReload />
        </button>
      </div>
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

function Shell({ cwd, restart }: { cwd: string; restart: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const root = host.current!;
    let closed = false;
    let id: string | undefined;
    let dispose: (() => void) | undefined;
    let timer: number | undefined;
    const stop = () => {
      closed = true;
      clearTimeout(timer);
      if (id) void invoke("terminal_close", { id }).catch(() => {});
      id = undefined;
    };
    const close = () => {
      stop();
      dispose?.();
      dispose = undefined;
    };
    async function start() {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (closed) return;
      const color = (key: string) => getComputedStyle(root).getPropertyValue(key).trim();
      const terminal = new Terminal({
        cursorBlink: true, fontSize: 13, scrollback: 3000,
        theme: { background: color("--code-bg"), foreground: color("--code-txt"), cursor: color("--txt") },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(root);
      fit.fit();
      let wake = () => {};
      const observer = new ResizeObserver(() => { if (root.clientWidth) { fit.fit(); wake(); } });
      observer.observe(root);
      dispose = () => { observer.disconnect(); terminal.dispose(); };
      id = await invoke<string>("terminal_start", { cwd, cols: terminal.cols, rows: terminal.rows });
      if (closed) return close();
      let pending = "";
      let resize: [number,number] | undefined = [terminal.cols,terminal.rows];
      let busy = false;
      const poll = async () => {
        if (closed || busy) return;
        busy = true;
        clearTimeout(timer);
        const request = { id, input: pending || undefined, resize };
        pending = "";
        resize = undefined;
        try {
          const bytes = await invoke<number[] | null>("terminal_io", request);
          if (closed) return;
          if (bytes === null) {
            setMessage("Shell exited.");
            terminal.options.disableStdin = true;
            stop();
            return;
          }
          if (bytes.length) await new Promise<void>(resolve => terminal.write(Uint8Array.from(bytes), resolve));
          if (!closed) timer = window.setTimeout(poll, pending || resize || bytes.length ? 0 : document.hidden || !root.clientWidth ? 1000 : 50);
        } catch (e) {
          if (!closed) setMessage(String(e));
          close();
        } finally {
          busy = false;
        }
      };
      terminal.onResize(({cols,rows}) => { resize = [cols,rows]; void poll(); });
      terminal.onKey(({ key, domEvent }) => {
        if (closed || !domEvent.isTrusted || !root.contains(document.activeElement)) return;
        pending += key;
        void poll();
      });
      const paste = (event: ClipboardEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (closed || !event.isTrusted || !root.contains(document.activeElement)) return;
        if (/[\x00-\x1f\x7f]/.test(text) || text.length > 8192) {
          terminal.writeln("\r\nPaste one line of up to 8,192 characters.");
          return;
        }
        pending += text;
        void poll();
      };
      root.addEventListener("paste", paste, true);
      const shown = () => { if (!document.hidden) void poll(); };
      wake = shown;
      document.addEventListener("visibilitychange", shown);
      dispose = () => { document.removeEventListener("visibilitychange", shown); root.removeEventListener("paste", paste, true); observer.disconnect(); terminal.dispose(); };
      if (root.clientWidth) terminal.focus();
      void poll();
    }
    void start().catch(e => { if (!closed) setMessage(String(e)); close(); });
    window.addEventListener("pagehide", close);
    return () => { window.removeEventListener("pagehide", close); close(); };
  }, [cwd]);
  return <>
    <div ref={host} aria-label="Project shell" className="min-h-0 flex-1 overflow-hidden bg-[var(--code-bg)] p-2" onKeyDown={e => e.stopPropagation()} />
    {message && <div className="flex items-center justify-between gap-1 p-2 text-sm">{message}<button className={action} onClick={restart}>Restart</button></div>}
  </>;
}

export default function ProjectPane({ cwd, onClose, onComment, scope, file, hidden }: DiffProps & { onClose: () => void; hidden: boolean }) {
  const [shell, setShell] = useState(false);
  const [session, setSession] = useState(0);
  return (
    <ResizablePane name="project" hidden={hidden} className="flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2">
        <button className={action} aria-pressed={!shell} onClick={() => setShell(false)}>Changes</button>
        <button className={action} aria-pressed={shell} onClick={() => { setShell(true); if (!session) setSession(1); }}>Terminal</button>
        <div className="flex-1" />
        <PanelClose onClose={onClose} label="Close project pane" hint={session ? "Close pane and stop terminal" : "Close pane"} />
      </div>
      <div className="truncate border-b border-[var(--bd-soft)] px-3 py-2 text-xs text-[var(--txt-dim)]" title={cwd}>{cwd}</div>
      {!shell && <DiffView cwd={cwd} file={file} scope={scope} onComment={onComment} />}
      {session > 0 && <div className={shell ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <Shell cwd={cwd} key={session} restart={() => setSession(session + 1)} />
      </div>}
    </ResizablePane>
  );
}
