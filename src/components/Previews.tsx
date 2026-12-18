import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Server {
  pid: number;
  port: number;
  host: string;
  started: string;
  cwd: string;
}

function Preview({ server, convId, refresh }: { server: Server; convId: string; refresh: () => void }) {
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
  const stop = async () => {
    setBusy(true);
    setError("");
    try {
      await invoke("stop_preview", { convId, pid, port, started });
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
        <span title={cwd} className="min-w-0 flex-1 truncate text-[length:var(--type-ui)] leading-5 font-medium">{cwd.split("/").pop() || "Local server"}</span>
        <button className="rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)]" onClick={() =>
          void invoke("open_external", { url }).catch(() => setError("Couldn’t open the preview."))}>Open</button>
        <button className="rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)] disabled:opacity-50" disabled={busy} onClick={stop}>Stop</button>
      </div>
      <div className="pl-4 text-[var(--txt-dim)] [overflow-wrap:anywhere]">{url}{branch && ` · ${branch}`}</div>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

export default function Previews({ convId }: { convId: string }) {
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
  return <section aria-label="Previews" className="mb-3 text-[length:var(--type-meta)] leading-5">
    <h3 className="border-b border-[var(--bd-soft)] px-2 py-1.5 font-medium text-[var(--txt-dim)]">Previews · {servers.length}</h3>
    <ul>{servers.map(server => <Preview key={`${server.pid}:${server.started}:${server.port}`}
      server={server} convId={convId} refresh={() => setRevision(v => v + 1)} />)}</ul>
  </section>;
}
