import WorkSection from "./WorkSection";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { focusNear } from "../lib/focusNear";
import { IconExternal } from "./Icons";
import { panelAction } from "./PanelClose";

interface Server {
  pid: number;
  port: number;
  host: string;
  started: string;
  cwd: string;
}

function Preview({ server, convId, refresh, onOpen }: { server: Server; convId: string; refresh: () => void; onOpen?: (url: string) => void }) {
  const { pid, port, started, cwd, host } = server;
  const [branch, setBranch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (cwd) void invoke<string>("worktree_branch", { cwd }).then(name => {
      if (live) setBranch(name);
    }).catch(() => {});
    return () => { live = false; };
  }, [cwd]);
  const url = `http://${host === "::1" || host === "[::1]" ? "[::1]" : "127.0.0.1"}:${port}`;
  const external = () => void invoke("open_external", { url }).catch(() => setError("Couldn’t open the preview."));
  const refocus = useRef<() => void>();
  useEffect(() => () => refocus.current?.(), []);
  const stop = async (button: Element) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("stop_preview", { convId, pid, port, started });
      refocus.current = focusNear(button);
      refresh();
    } catch {
      setError("Couldn’t stop the preview. Check the server and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="p-2">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
        <span title={cwd} className="min-w-0 flex-1 truncate text-[length:var(--type-ui)] leading-5 font-medium">{cwd.split(/[\\/]/).filter(Boolean).pop() || "Local server"}</span>
        <button className="rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)]" title={onOpen && "Open beside the chat"} onClick={() => onOpen ? onOpen(url) : external()}>Open</button>
        <button className="rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)] aria-disabled:opacity-50" aria-disabled={busy} onClick={event => void stop(event.currentTarget)}>Stop</button>
        {onOpen && <button className={panelAction} title="Open in your default browser" aria-label="Open in your default browser" onClick={external}><IconExternal /></button>}
      </div>
      <div className="pl-4 text-[var(--txt-dim)] [overflow-wrap:anywhere]">{url}{branch && ` · ${branch}`}</div>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

export default function Previews({ convId, onOpen }: { convId: string; onOpen?: (url: string) => void }) {
  const [servers, setServers] = useState<Server[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    const read = async () => {
      if (document.hidden) return;
      const list = await invoke<Server[]>("chat_previews", { convId }).catch(() => []);
      if (!live) return;
      setServers(list ?? []);
      timer = window.setTimeout(read, 4000);
    };
    void read();
    const refresh = () => setRevision(v => v + 1);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [convId, revision]);
  if (!servers.length) return null;
  return <WorkSection label="Previews" count={servers.length}>
    <ul>{servers.map(server => <Preview key={`${server.pid}:${server.started}:${server.port}`}
      server={server} convId={convId} onOpen={onOpen} refresh={() => setRevision(v => v + 1)} />)}</ul>
  </WorkSection>;
}
