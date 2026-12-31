import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { APPS, App, appConnector, Apps, hasHeaders, localLogins, loginKey, NamedLogin } from "../lib/apps";
import { cliStatus } from "../lib/api";
import { Connection, Connector, connectorKey, connectorServers, newId, Project } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import Row, { action, cancelAction, field, segment, SettingsBack, SettingsHeading } from "./SettingsRow";
import Switch from "./Switch";
import MoveKeys from "./MoveKeys";
import { NeedsNode, useNodeMissing } from "./NeedsNode";
import ConnectorPlaces from "./ConnectorPlaces";
import { ClaudeServer, codexCopy, scopeText } from "../lib/connectorScope";
import { connectorForm, ConnectorForm, dropUnused, hasSystemValues, protectConnector, secretField, typedValues, valuesProblem } from "../lib/systemKeys";
import { focusNear } from "../lib/focusNear";
import { useEscapeHold } from "../lib/escape";
import { confirmDiscard, heldForm, useHeldForm, useReturnFocus } from "../lib/settingsForm";

interface Props {
  active: boolean;
  connectors: Connector[];
  onChange: (c: Connector[]) => void;
  persist: (c: Connector[]) => boolean;
  moveKeys: Omit<React.ComponentProps<typeof MoveKeys>, "kind">;
  problems: Record<string, string>;
  projects: Project[];
  browserOn: boolean;
  onBrowser: (on: boolean) => void;
  apps: Apps;
  connections: Connection[];
  onConnections: () => void;
}

const PRESETS: { name: string; c: Omit<Connector, "id" | "enabled"> }[] = [
  {
    name: "Files in a folder",
    c: { name: "files", kind: "command", command: "npx", args: "-y @modelcontextprotocol/server-filesystem ~/Documents" },
  },
  { name: "Remote URL", c: { name: "", kind: "url", url: "https://" } },
  { name: "Command", c: { name: "", kind: "command", command: "", args: "" } },
];

function Problem({ status, app }: { status?: string; app?: boolean }) {
  if (!status) return null;
  return <span className="mt-0.5 block text-xs text-[var(--danger)]">{status === "needs-auth" ? !app ? "Needs a sign-in that Alter cannot do for this address. If the server accepts a token, add it under Headers. Or add the server with claude mcp in Terminal and sign in there." : "Needs sign-in. Claude Code could not use it in the last chat." : "Did not connect in the last chat that uses it. Check the command or URL."}</span>;
}

function AppRow({ app, connector, logins, apps, problem, onToggle, onEdit }: {
  app: App;
  connector?: Connector;
  logins: NamedLogin[];
  apps: Apps;
  problem?: string;
  onToggle: () => void;
  onEdit: () => void;
}) {
  const own = hasHeaders(connector);
  const leaving = apps.leaving(app);
  const refocus = useRef<() => void>();
  useEffect(() => {
    if (leaving) return;
    refocus.current?.();
    refocus.current = undefined;
  }, [leaving]);
  const pressed = useRef("");
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const [only] = logins.length === 1 ? logins : [];
  const status = (login: NamedLogin) => {
    const row = apps.signin(app, login);
    const state = row?.state ?? "checking";
    if (state === "waiting") return { state, text: "Waiting for your browser", button: "Cancel" };
    if (state === "error") return { state, text: row?.message, button: "Try again", again: !!connector && !!row?.before };
    if (state === "notInstalled") return { state, text: "Not installed" };
    if (connector && state === "connected") return { state, text: connector.enabled ? "Connected" : "Connected, turned off" };
    if (connector && state === "checking") return { state, text: "Checking…" };
    if (connector && row?.before) return { state, text: "Signed out. Sign in again to use it.", button: "Sign in" };
    return { state, text: "Not connected", button: "Connect" };
  };
  const text = (login: NamedLogin) => {
    const s = status(login);
    return (
      <span role="status" className={`text-[0.8125rem] leading-snug ${s.state === "error" ? "text-[var(--danger)]" : "text-[var(--txt-dim)]"}`}>
        {s.state === "connected" && connector && <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-emerald-500 align-middle" />}
        {s.text}
      </span>
    );
  };
  const button = (login: NamedLogin) => {
    const { state, button: name, again } = status(login);
    if (!name) return null;
    const label = short && name === "Connect" ? `${name} to ${login.label}` : name;
    return (
      <button
        key={loginKey(login)}
        ref={(el) => { buttons.current[loginKey(login)] = el; }}
        disabled={leaving}
        aria-label={`${label}, ${app.name}${only || label !== name ? "" : `, ${login.label}`}`}
        onClick={() => {
          pressed.current = loginKey(login);
          void (state === "waiting" ? apps.cancel : again ? apps.checkAgain : apps.signIn)(app, login);
        }}
        className={action}
      >
        {label}
      </button>
    );
  };
  const busy = logins.filter((login) => status(login).text !== "Not connected");
  const short = !connector && logins.length > 1 && busy.length < 2;
  useLayoutEffect(() => {
    if (document.activeElement === document.body) buttons.current[pressed.current]?.focus();
  }, [short]);
  const named = connector && (own || connector.name !== app.name);
  return (
    <Row
      title={named ? <button data-item={connector.id} onClick={onEdit} className="text-left">{app.name}{connector.name !== app.name && ` · ${connector.name}`}</button> : app.name}
      desc={own ? <>Uses the headers you added.{connector?.enabled && <Problem app status={problem} />}</> : only ? text(only) : short ? <>{busy[0] && `${busy[0].label}: `}{text(busy[0] ?? logins[0])}</> : !logins.length && !connector ? "Not connected" : undefined}
      control={(connector || only || short) && (
        <div className="flex flex-wrap items-center gap-2">
          {!own && (short ? logins : only ? [only] : []).map(button)}
          {!own && connector && (
            <button disabled={leaving} aria-label={leaving ? undefined : `Disconnect, ${app.name}`} onClick={(e) => {
              refocus.current = focusNear(e.currentTarget);
              void apps.disconnect(app, logins);
            }} className={action}>
              {leaving ? "Disconnecting…" : "Disconnect"}
            </button>
          )}
          {connector && <Switch title={app.name} on={connector.enabled} onChange={onToggle} />}
        </div>
      )}
    >
      {!own && !short && logins.length > 1 && logins.map((login) => (
        <div key={loginKey(login)} className="flex min-h-10 items-center gap-4">
          <span className="min-w-0 flex-1 text-[0.8125rem] leading-snug text-[var(--txt)]">
            <span className="mr-2">{login.label}</span>
            {text(login)}
          </span>
          {button(login)}
        </div>
      ))}
    </Row>
  );
}

function AppList({ apps, connectors, connections, problems, onChange, onEdit, onConnections }:
  Pick<Props, "apps" | "connectors" | "connections" | "problems" | "onChange" | "onConnections"> & { onEdit: (c: Connector) => void }) {
  const saved = localLogins(connections);
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const logins = saved.filter((l) => installed[loginKey(l)] !== false);
  const savedKey = saved.map(loginKey).join();
  useEffect(() => {
    for (const l of saved) {
      void cliStatus(l.agent, l.alterProfile, true).then((s) => setInstalled((all) => ({ ...all, [loginKey(l)]: s.installed }))).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);
  useEffect(() => {
    apps.check(saved.map(({ agent, alterProfile }) => ({ agent, alterProfile })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey, apps.checked]);
  return (
    <>
      <p className="pb-1 text-sm font-medium text-[var(--txt)]">Apps</p>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        Sign in on the app's own page and your next message can use it. Claude Code or Codex keeps the sign in, not Alter. Chats with a custom API cannot use apps.
      </p>
      {!logins.length && (
        <Row
          title="Apps need Claude Code or Codex"
          desc="Set up one of them first."
          control={<button onClick={onConnections} className={action}>Open Connections</button>}
        />
      )}
      {APPS.map((app) => {
        const connector = appConnector(app, connectors);
        return (
          <AppRow
            key={app.name}
            app={app}
            connector={connector}
            logins={logins}
            apps={apps}
            problem={connector && problems[connectorKey(connector.name)]}
            onToggle={() => onChange(connectors.map((x) => (x.id === connector?.id ? { ...x, enabled: !x.enabled } : x)))}
            onEdit={() => connector && onEdit(connector)}
          />
        );
      })}
    </>
  );
}

const showTop = (form: HTMLElement | null) => form?.scrollIntoView();

export default function ConnectorsPage({ active, connectors, onChange, persist, moveKeys, problems, projects, browserOn, onBrowser, apps, connections, onConnections }: Props) {
  const [kept] = useState(() => heldForm<{ editing: ConnectorForm; start: ConnectorForm }>("connector"));
  const [editing, setEditing] = useState<ConnectorForm | null>(kept?.editing ?? null);
  const [start, setStart] = useState<ConnectorForm | null>(kept?.start ?? null);
  const dirty = !!editing && JSON.stringify(editing) !== JSON.stringify(start);
  useReturnFocus(editing?.id ?? null);
  useHeldForm("connector", dirty && { editing, start });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const openForm = (c: Connector) => {
    const form = connectorForm(c);
    setError("");
    setEditing(form);
    setStart(form);
  };
  const leave = async () => {
    if (!dirty || await confirmDiscard("connector")) setEditing(null);
  };
  useEscapeHold(active && editing !== null, () => void leave());
  const nodeMissing = useNodeMissing(active);
  const needsNode = (c: { kind: Connector["kind"]; command?: string }) => nodeMissing && c.kind === "command" && c.command?.trim() === "npx";
  const [claude, setClaude] = useState<ClaudeServer[]>([]);
  useEffect(() => {
    if (!active) return;
    void invoke<ClaudeServer[]>("claude_mcp_servers").then(setClaude).catch(() => {});
  }, [active]);
  if (!active) return null;

  const what = (c: Connector) =>
    c.kind === "url" ? c.url || "no URL" : [c.command, c.args].filter(Boolean).join(" ") || "no command";
  const taken = (name: string, id: string) =>
    connectorKey(name) === "browser" || connectors.some((x) => x.id !== id && connectorKey(x.name) === connectorKey(name));

  if (editing) {
    const e = editing;
    const set = (patch: Partial<ConnectorForm>) => {
      setError("");
      setEditing({ ...e, ...patch });
    };
    const saved = connectors.find((x) => x.id === e.id);
    const clash = !!e.name.trim() && taken(e.name, e.id);
    let validUrl = false;
    if (e.kind === "url" && e.url?.trim()) {
      try {
        validUrl = ["http:", "https:"].includes(new URL(e.url.trim()).protocol);
      } catch {}
    }
    const typed = typedValues(e, saved);
    const badValues = valuesProblem(typed, !!e.system, saved);
    const ready = !saving && !badValues && !!e.name.trim() && !clash && (!e.projectIds || projects.some((p) => e.projectIds?.includes(p.id))) && (e.kind === "url" ? validUrl : !!e.command?.trim());
    const save = async () => {
      if (!ready) return;
      setSaving(true);
      setError("");
      let next = typed;
      try {
        if (e.system) next = await protectConnector(typed);
        const app = saved && !hasHeaders(saved) && APPS.find((a) => appConnector(a, connectors) === saved);
        const passed = (c: Connector) => JSON.stringify(connectorServers([{ ...c, enabled: true }]));
        const logins = localLogins(connections);
        if (app && passed(saved) !== passed(typed) && apps.held(app, logins).length) {
          if (await apps.disconnect(app, logins, next)) setEditing(null);
          else await dropUnused([next], connectors);
          return;
        }
        const list = saved ? connectors.map((x) => (x.id === e.id ? next : x)) : [...connectors, next];
        if (persist(list)) {
          setEditing(null);
          await dropUnused(connectors, list);
        } else {
          await dropUnused([next], connectors);
          setError("Could not save settings. Nothing was changed.");
        }
      } catch (err) {
        setError(`${err instanceof Error ? err.message : err} Or turn off the system credential store for this connector.`);
      } finally {
        setSaving(false);
      }
    };
    const values = e[secretField(e)] ?? "";
    const valuesRow = !!values.trim() && (
      <Row
        title="Use system credential store"
        desc={hasSystemValues(typed) ? "The values are saved there and hidden here. Write a new value over a hidden one to replace it."
          : e.system ? "The values are saved there and hidden after you save." : "The values stay in Alter settings on this device."}
        control={<Switch title="Use system credential store" on={!!e.system} onChange={() => set({ system: !e.system })} />}
      />
    );
    const valuesNote = badValues && <span role="status" className="block text-[var(--danger)]">{badValues}</span>;
    return (
      <div ref={showTop}>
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
            desc={!validUrl ? "Enter a complete HTTP or HTTPS address." : "Put a key under Headers, not in the address."}
            control={<input id="connector-url" value={e.url ?? ""} onChange={(ev) => set({ url: ev.target.value })} placeholder="https://example.com/mcp" className={`${field} font-mono`} />}
          />
            <Row title={<label htmlFor="connector-headers">Headers</label>} desc={<>One Name: value per line, for servers that need a token.{valuesNote}</>}>
              <textarea id="connector-headers" value={e.headers ?? ""} onChange={(ev) => set({ headers: ev.target.value })} rows={2} placeholder="Authorization: Bearer ..." className={`${field} resize-none font-mono`} />
            </Row>
            </>
        ) : (
          <>
            <Row
              title={<label htmlFor="connector-command">Command</label>}
              desc={<>The program to run, like npx, uvx or a full path.{needsNode(e) && <NeedsNode />}</>}
              control={<input id="connector-command" value={e.command ?? ""} onChange={(ev) => set({ command: ev.target.value })} placeholder="npx" className={`${field} font-mono`} />}
            />
            <Row title={<label htmlFor="connector-args">Arguments</label>} desc="Separated by spaces. Quote one that contains a space.">
              <input id="connector-args" value={e.args ?? ""} onChange={(ev) => set({ args: ev.target.value })} placeholder="-y @scope/server-name" className={`${field} font-mono`} />
            </Row>
            <Row title={<label htmlFor="connector-env">Environment</label>} desc={<>One KEY=value per line, for tokens the server needs.{valuesNote}</>}>
              <textarea id="connector-env" value={e.env ?? ""} onChange={(ev) => set({ env: ev.target.value })} rows={3} placeholder="API_TOKEN=..." className={`${field} resize-none font-mono`} />
            </Row>
          </>
        )}
        {valuesRow}
        <ConnectorPlaces value={e} projects={projects} onChange={set} />
        {saved && (
          <Row
            title="Delete connector"
            control={
              <button
                onClick={async () => {
                  const app = APPS.find((a) => appConnector(a, connectors) === saved);
                  if (app && !hasHeaders(saved)) {
                    if (await apps.disconnect(app, localLogins(connections))) setEditing(null);
                    return;
                  }
                  if (!(await confirmDialog(`Delete the connector "${saved.name}"?`))) return;
                  const list = connectors.filter((x) => x.id !== saved.id);
                  if (!persist(list)) return setError("Could not save settings. Nothing was changed.");
                  setEditing(null);
                  await dropUnused(connectors, list);
                }}
                className={`${action} text-[var(--danger)]`}
              >
                Delete
              </button>
            }
          />
        )}
        {error && <p role="alert" className="pt-3 text-sm text-[var(--danger)]">{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-4">
          <button onClick={() => void leave()} className={cancelAction}>
            Cancel
          </button>
          <button onClick={() => void save()} disabled={!ready} className={`${action} bg-[var(--panel-2)]`}>
            {saving ? "Saving…" : saved ? "Save changes" : "Add connector"}
          </button>
        </div>
      </div>
    );
  }

  const others = connectors.filter((c) => !APPS.some((app) => appConnector(app, connectors) === c));
  return (
    <div>
      <div className="mb-2"><SettingsHeading>Connectors</SettingsHeading></div>
      <AppList apps={apps} connectors={connectors} connections={connections} problems={problems} onChange={onChange} onEdit={openForm} onConnections={onConnections} />
      <p className="pt-6 pb-1 text-sm font-medium text-[var(--txt)]">Other connectors</p>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        MCP servers that give Claude Code and Codex chats extra tools. Turn one off and the next message in a chat runs without it. API connections use Alter's own tools.
      </p>
      <Row
        title="Browser"
        desc={<>Built in. Drives the agent browser window, so chats can open sites you are signed in to.{nodeMissing && browserOn && <NeedsNode />}</>}
        control={<Switch title="Agent browser" on={browserOn} onChange={() => onBrowser(!browserOn)} />}
      />
      {others.map((c) => (
        <div key={c.id} className="flex items-center gap-4 border-b border-[var(--bd-soft)] py-3.5">
          <button data-item={c.id} onClick={() => openForm(c)} className="min-w-0 flex-1 text-left">
            <span className={`block truncate text-sm ${c.enabled ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}>{c.name}</span>
            <span className="mt-0.5 block truncate font-mono text-xs text-[var(--txt-dim)]" title={what(c)}>{what(c)}</span>
            {scopeText(c, projects) && <span className="mt-0.5 block truncate text-xs text-[var(--txt-dim)]">{scopeText(c, projects)}</span>}
            {c.enabled && !needsNode(c) && <Problem status={problems[connectorKey(c.name)]} />}
            {c.enabled && needsNode(c) && <NeedsNode plain />}
          </button>
          <Switch title={c.name} on={c.enabled} onChange={() => onChange(connectors.map((x) => (x.id === c.id ? { ...x, enabled: !x.enabled } : x)))} />
        </div>
      ))}
      <MoveKeys kind="connectors" {...moveKeys} />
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
          {claude.map((c) => ({ ...c, copy: apps.codexNames.includes(connectorKey(c.name)) || taken(c.name, "") ? null : codexCopy(c) })).map((c) => (
            <div key={c.name} className="flex items-center gap-4 border-b border-[var(--bd-soft)] py-3 last:border-b-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-[var(--txt-dim)]">{c.name}</span>
                <span className="mt-0.5 block truncate font-mono text-xs text-[var(--txt-dim)]">{c.what}</span>
              </span>
              {c.copy && <button aria-label={`Use ${c.name} in Codex too`} onClick={() => openForm({ ...c.copy!, id: newId(), enabled: true })} className={action}>Use in Codex too</button>}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
