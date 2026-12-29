import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CopyIconButton } from "./CopyButton";
import { panelAction } from "./PanelClose";
import type { Conversation } from "../lib/store";
import type { ToolAsk } from "../lib/api";

type Session = { id: string; host: string; key: string; approvals: boolean };
type Status = { paired: boolean; answer?: { id: string; allow: boolean } };
const tunnel = (host: string) => {
  const port = host.split(":")[1];
  return `ssh -N -L 127.0.0.1:${port}:127.0.0.1:${port} user@host`;
};
const stop = (id: string) => invoke("sync_companion", { id, snapshot: null });

const button = "rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40";

export default function Companion({ chat, here, closeSetup, sharingNow, ask, onAnswer, onClose }: {
  chat: Conversation;
  here: boolean;
  closeSetup: { current: (() => void) | null };
  sharingNow: { current: boolean };
  ask?: ToolAsk;
  onAnswer: (ask: ToolAsk, allow: boolean) => void;
  onClose: () => void;
}) {
  const [session, setSession] = useState<Session>();
  const [approvals, setApprovals] = useState(false);
  const [paired, setPaired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  const current = useRef({ chat, ask, onAnswer });
  useLayoutEffect(() => { current.current = { chat, ask, onAnswer }; });
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const close = () => { live.current = false; onClose(); };
  useEffect(() => {
    if (!here || session || busy) return;
    closeSetup.current = close;
    return () => { closeSetup.current = null; };
  });
  useEffect(() => {
    sharingNow.current = !!session || busy;
    return () => { sharingNow.current = false; };
  }, [session, busy]);
  async function start() {
    setBusy(true);
    setError("");
    try {
      const info = await invoke<Session>("start_companion");
      if (!live.current) return void stop(info.id).catch(() => {});
      setSession({ ...info, approvals });
    } catch { setError("Could not start the local companion."); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!session) return;
    let cancelled = false, timer = 0;
    let last: ToolAsk | undefined, lastRun: string | undefined, lastDetails = "", token = "";
    const sync = async () => {
      const { chat, ask } = current.current;
      const run = chat.activeRun?.id;
      const details = session.approvals && run && ask && !ask.questions && ask.tool !== "ExitPlanMode"
        ? ask.tool + "\n" + JSON.stringify(ask.input, null, 2) : "";
      if (last !== ask || lastRun !== run || lastDetails !== details) {
        last = ask;
        lastRun = run;
        lastDetails = details;
        token = crypto.randomUUID();
      }
      const snapshot = {
        title: chat.title,
        text: chat.messages.slice().reverse().find(m => m.role === "assistant" && m.content)?.content.slice(-4000),
        state: ask ? "Waiting for input" : run ? "Working" : "Idle",
        tasks: chat.taskSnapshot?.tasks.slice(0, 20).map(t => t.desc.slice(0, 160) + " · " + t.status),
        ask: details && details.length <= 12000 ? { id: token, details } : null,
      };
      try {
        const data = await invoke<Status>("sync_companion", { id: session.id, snapshot });
        if (!live.current || cancelled) return;
        setPaired(data.paired);
        if (data.answer && ask && snapshot.ask?.id === data.answer.id && current.current.ask === ask &&
          run === current.current.chat.activeRun?.id) current.current.onAnswer(ask, data.answer.allow);
        timer = window.setTimeout(sync, 1500);
      } catch {
        if (cancelled) return;
        setSession(undefined);
        setPaired(false);
        setError("Sharing stopped. Start a new pairing to reconnect.");
      }
    };
    void sync();
    return () => { cancelled = true; clearTimeout(timer); void stop(session.id).catch(() => {}); };
  }, [session]);
  if (!here) return !session && !error ? null : <section aria-label="Chat companion" className="flex items-center justify-between gap-2 border-b border-[var(--bd)] px-4 py-1 text-[0.8125rem] text-[var(--txt-dim)]">
    <span role={error ? "alert" : undefined} className="truncate">{error || (paired ? "Sharing" : "Waiting for the other device")} · {chat.title}</span>
    <button className="shrink-0 rounded-md px-2 py-1 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" onClick={close}>{session ? "Stop sharing" : "Dismiss"}</button>
  </section>;
  return <section aria-label="Chat companion" className="border-b border-[var(--bd)] px-4 py-3 text-sm">
    <div className="flex items-center justify-between gap-2">
      <strong>{paired ? "Sharing" : "Follow on another device"} · {chat.title}</strong>
      <button className={button} disabled={busy} onClick={close}>{session ? "Stop sharing" : "Cancel"}</button>
    </div>
    {!session ? <>
      <p className="my-2">Experimental. You need a terminal with SSH on the other device. Share this chat’s latest reply and task names over your SSH tunnel for up to four hours. Only pair a device you trust.</p>
      <label><input type="checkbox" disabled={busy} checked={approvals} onChange={e => setApprovals(e.target.checked)} /> Also share action details and allow one-time approvals</label>
      <button className={`${button} ml-4`} disabled={busy} onClick={start}>Start pairing</button>
    </> : !paired ? <ol className="mt-2 list-decimal space-y-1 pl-5 select-text">
      <li>On the other device, run this with your own login and this computer’s address:
        <span className="mt-1 flex items-center gap-1"><code className="min-w-0 [overflow-wrap:anywhere]">{tunnel(session.host)}</code><CopyIconButton text={tunnel(session.host)} label="Copy command" className={panelAction} /></span>
      </li>
      <li>Open http://{session.host} there.</li>
      <li>Enter this private code within five minutes: <code>{session.key}</code></li>
    </ol>
      : <p>{session.approvals ? "One-time approval controls enabled" : "View only"}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
