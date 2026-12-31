import { useEffect, useRef, useState } from "react";
import { cliInstallTerminal } from "../lib/api";
import { agentName, agentVersion, updateAgent, type Agent, type AgentVersion } from "../lib/agentUpdate";
import Row, { action } from "./SettingsRow";

function VersionRow({ kind }: { kind: Agent }) {
  const [version, setVersion] = useState<AgentVersion | null>();
  const [updating, setUpdating] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; failed?: boolean }>();
  const alive = useRef(true);
  const load = () => agentVersion(kind).catch(() => null).then((next) => { if (alive.current) setVersion(next); });
  useEffect(() => {
    alive.current = true;
    void load();
    const refresh = () => void load();
    window.addEventListener("focus", refresh);
    return () => { alive.current = false; window.removeEventListener("focus", refresh); };
  }, [kind]);
  if (!version) return null;
  const busy = updating || version.updating;
  const update = async () => {
    setUpdating(true);
    setResult(undefined);
    const done = await updateAgent(kind);
    if (!alive.current) return;
    setResult(done);
    await load();
    if (alive.current) setUpdating(false);
  };
  const terminal = () => cliInstallTerminal(kind, true)
    .then(() => setResult({ ok: true, text: "Finish the update in Terminal, then come back to Alter." }))
    .catch((e) => setResult({ ok: false, text: e instanceof Error ? e.message : String(e) }));
  return (
    <Row
      title={`${agentName(kind)} version`}
      desc={
        <>
          {version.installed} is installed.{" "}
          {version.outdated ? `${version.latest} is available.` : version.latest ? "Up to date." : "Couldn’t check for a newer version."}
          {version.outdated && version.note && <> {version.note}</>}
          {busy && <span role="status" className="mt-1 block">Updating with <code className="text-xs [overflow-wrap:anywhere]">{version.command}</code>. This can take a few minutes. Keep Alter open until it is done.</span>}
          {!busy && result && (
            <span role={result.ok ? "status" : "alert"} className={`mt-1 block ${result.ok ? "" : "text-[var(--danger)]"}`}>
              {result.text}{" "}
              {result.failed && version.command && <button onClick={() => void terminal()} className="underline">Update in Terminal</button>}
            </span>
          )}
        </>
      }
      control={version.outdated && version.command && (
        <button onClick={() => void update()} disabled={busy} title={version.command} aria-label={`Update ${agentName(kind)}`} className={action}>
          {busy ? "Updating…" : "Update"}
        </button>
      )}
    />
  );
}

export default function AgentVersions({ kinds }: { kinds: Agent[] }) {
  if (!kinds.length) return null;
  return (
    <section aria-label="Agent versions" className="mt-8 empty:hidden border-t border-[var(--bd-soft)]">
      {kinds.map((kind) => <VersionRow key={kind} kind={kind} />)}
    </section>
  );
}
