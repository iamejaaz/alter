import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Connector, connectorKey, newId } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import Row, { action, cancelAction, field, segment, SettingsBack, SettingsHeading } from "./SettingsRow";
import Switch from "./Switch";
import { useEscapeHold } from "../lib/escape";
import { confirmDiscard, heldForm, useHeldForm, useReturnFocus } from "../lib/settingsForm";

interface Props {
  active: boolean;
  connectors: Connector[];
  onChange: (c: Connector[]) => void;
  problems: Record<string, string>;
  browserOn: boolean;
  onBrowser: (on: boolean) => void;
}

const PRESETS: { name: string; c: Omit<Connector, "id" | "enabled"> }[] = [
  {
    name: "Files in a folder",
    c: { name: "files", kind: "command", command: "npx", args: "-y @modelcontextprotocol/server-filesystem ~/Documents" },
  },
  { name: "Remote URL", c: { name: "", kind: "url", url: "https://" } },
  { name: "Command", c: { name: "", kind: "command", command: "", args: "" } },
];

export default function ConnectorsPage({ active, connectors, onChange, problems, browserOn, onBrowser }: Props) {
  const [kept] = useState(() => heldForm<{ editing: Connector; start: Connector }>("connector"));
  const [editing, setEditing] = useState<Connector | null>(kept?.editing ?? null);
  const [start, setStart] = useState<Connector | null>(kept?.start ?? null);
  const dirty = !!editing && JSON.stringify(editing) !== JSON.stringify(start);
  useReturnFocus(editing?.id ?? null);
  useHeldForm("connector", dirty && { editing, start });
  const openForm = (c: Connector) => {
    setEditing(c);
    setStart(c);
  };
  const leave = async () => {
    if (!dirty || await confirmDiscard("connector")) setEditing(null);
  };
  useEscapeHold(active && editing !== null);
  const [claude, setClaude] = useState<{ name: string; what: string }[]>([]);
  useEffect(() => {
    if (!active) return;
    void invoke<{ name: string; what: string }[]>("claude_mcp_servers").then(setClaude).catch(() => {});
  }, [active]);
  if (!active) return null;

  const what = (c: Connector) =>
    c.kind === "url" ? c.url || "no URL" : [c.command, c.args].filter(Boolean).join(" ") || "no command";
  const taken = (name: string, id: string) =>
    connectorKey(name) === "browser" || connectors.some((x) => x.id !== id && connectorKey(x.name) === connectorKey(name));

  if (editing) {
    const e = editing;
    const set = (patch: Partial<Connector>) => setEditing({ ...e, ...patch });
    const saved = connectors.find((x) => x.id === e.id);
    const clash = !!e.name.trim() && taken(e.name, e.id);
    let validUrl = false;
    if (e.kind === "url" && e.url?.trim()) {
      try {
        validUrl = ["http:", "https:"].includes(new URL(e.url.trim()).protocol);
      } catch {}
    }
    const ready = !!e.name.trim() && !clash && (e.kind === "url" ? validUrl : !!e.command?.trim());
    const save = () => {
      if (!ready) return;
      onChange(saved ? connectors.map((x) => (x.id === e.id ? e : x)) : [...connectors, e]);
      setEditing(null);
    };
    return (
      <div>
        <div className="mb-1 flex items-center gap-2">
          <SettingsBack label="Back to connectors" onBack={() => void leave()} />
          <SettingsHeading>{saved ? "Edit connector" : "New connector"}</SettingsHeading>
        </div>
        <Row
          title={<label htmlFor="connector-name">Name</label>}
          desc={clash ? <span className="text-[var(--danger)]">That name is already used.</span> : "Short and unique. Tools show up to the model under this name."}
          control={<input id="connector-name" value={e.name} onChange={(ev) => set({ name: ev.target.value })} placeholder="github" className={field} autoFocus />}
        />
        <Row
          title="Type"
          desc={e.kind === "url" ? "A remote MCP server reached over HTTP." : "A local MCP server Alter starts as a command."}
          control={
            <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
              {(["command", "url"] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => set({ kind: k })}
                  aria-pressed={e.kind === k}
                  className={segment(e.kind === k)}
                >
                  {k === "command" ? "Command" : "URL"}
                </button>
              ))}
            </div>
          }
        />
        {e.kind === "url" ? (
          <>
          <Row
            title={<label htmlFor="connector-url">URL</label>}
            desc={!validUrl ? "Enter a complete HTTP or HTTPS address." : undefined}
            control={<input id="connector-url" value={e.url ?? ""} onChange={(ev) => set({ url: ev.target.value })} placeholder="https://example.com/mcp" className={`${field} font-mono`} />}
          />
            <Row title={<label htmlFor="connector-headers">Headers</label>} desc="One Name: value per line, for servers that need a token. Stored on this device.">
              <textarea id="connector-headers" value={e.headers ?? ""} onChange={(ev) => set({ headers: ev.target.value })} rows={2} placeholder="Authorization: Bearer ..." className={`${field} resize-none font-mono`} />
            </Row>
            </>
        ) : (
          <>
            <Row
              title={<label htmlFor="connector-command">Command</label>}
              desc="The program to run, like npx, uvx or a full path."
              control={<input id="connector-command" value={e.command ?? ""} onChange={(ev) => set({ command: ev.target.value })} placeholder="npx" className={`${field} font-mono`} />}
            />
            <Row title={<label htmlFor="connector-args">Arguments</label>} desc="Separated by spaces. Quote one that contains a space.">
              <input id="connector-args" value={e.args ?? ""} onChange={(ev) => set({ args: ev.target.value })} placeholder="-y @scope/server-name" className={`${field} font-mono`} />
            </Row>
            <Row title={<label htmlFor="connector-env">Environment</label>} desc="One KEY=value per line, for tokens the server needs. Stored on this device.">
              <textarea id="connector-env" value={e.env ?? ""} onChange={(ev) => set({ env: ev.target.value })} rows={3} placeholder="API_TOKEN=..." className={`${field} resize-none font-mono`} />
            </Row>
          </>
        )}
        {saved && (
          <Row
            title="Delete connector"
            control={
              <button
                onClick={async () => {
                  if (!(await confirmDialog(`Delete the connector "${saved.name}"?`))) return;
                  onChange(connectors.filter((x) => x.id !== saved.id));
                  setEditing(null);
                }}
                className={`${action} text-[var(--danger)]`}
              >
                Delete
              </button>
            }
          />
        )}
        <div className="flex items-center justify-end gap-2 pt-4">
          <button onClick={() => void leave()} className={cancelAction}>
            Cancel
          </button>
          <button onClick={save} disabled={!ready} className={`${action} bg-[var(--panel-2)]`}>
            {saved ? "Save changes" : "Add connector"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-2"><SettingsHeading>Connectors</SettingsHeading></div>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        MCP servers that give Claude Code and Codex chats extra tools. Turn one off and the next message in a chat runs without it. API connections use Alter's own tools.
      </p>
      <Row
        title="Browser"
        desc="Built in. Drives the agent browser window, so chats can open sites you are signed in to."
        control={<Switch title="Agent browser" on={browserOn} onChange={() => onBrowser(!browserOn)} />}
      />
      {connectors.map((c) => (
        <div key={c.id} className="flex items-center gap-4 border-b border-[var(--bd-soft)] py-3.5">
          <button data-item={c.id} onClick={() => openForm(c)} className="min-w-0 flex-1 text-left">
            <span className={`block truncate text-sm ${c.enabled ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}>{c.name}</span>
            <span className="mt-0.5 block truncate font-mono text-xs text-[var(--txt-dim)]" title={what(c)}>{what(c)}</span>
            {c.enabled && problems[connectorKey(c.name)] && <span className="mt-0.5 block text-xs text-[var(--danger)]">{problems[connectorKey(c.name)] === "needs-auth" ? "Needs sign-in. Claude Code could not use it in the last chat." : "Did not connect in the last Claude Code chat. Check the command or URL."}</span>}
          </button>
          <Switch title={c.name} on={c.enabled} onChange={() => onChange(connectors.map((x) => (x.id === c.id ? { ...x, enabled: !x.enabled } : x)))} />
        </div>
      ))}
      <Row title="Add a connector" desc="Start from one of these, then fill in the details.">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p, i) => (
            <button key={p.name} data-new-item={i ? undefined : true} onClick={() => openForm({ ...p.c, id: newId(), enabled: true })} className={action}>
              {p.name}
            </button>
          ))}
        </div>
      </Row>
      {claude.length > 0 && (
        <>
          <p className="pt-6 pb-1 text-sm font-medium text-[var(--txt)]">Already in Claude Code</p>
          <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
            Claude Code chats load these on their own. Manage them with <code className="rounded bg-[var(--input)] px-1 text-xs">claude mcp</code> in Terminal.
          </p>
          {claude.map((c) => (
            <div key={c.name} className="flex items-center gap-4 border-b border-[var(--bd-soft)] py-3 last:border-b-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-[var(--txt-dim)]">{c.name}</span>
                <span className="mt-0.5 block truncate font-mono text-xs text-[var(--txt-dim)]">{c.what}</span>
              </span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
