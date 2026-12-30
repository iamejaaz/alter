import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirmDialog } from "./confirm";
import { AppSignin, Connection, connectionLabel, Connector, connectorKey, connectorServers, isCodexUrl, isLocalAgentUrl, Login, newId, profileOf, storage } from "./store";

export const APPS = [
  { name: "Notion", url: "https://mcp.notion.com/mcp" },
  { name: "Linear", url: "https://mcp.linear.app/mcp" },
  { name: "Supabase", url: "https://mcp.supabase.com/mcp" },
  { name: "Jira and Confluence", url: "https://mcp.atlassian.com/v1/mcp" },
];
export type App = (typeof APPS)[number];
export type NamedLogin = Login & { label: string };
export type Apps = ReturnType<typeof useApps>;
type CodexServer = { name: string; url: string | null };

export const hasHeaders = (c?: Connector) => !!c?.headers?.trim();

const isUrlOf = (app: App, url?: string | null) => url?.trim().replace(/\/+$/, "") === app.url;

export function appConnector(app: App, connectors: Connector[]) {
  const same = connectors.filter((c) => c.kind === "url" && isUrlOf(app, c.url));
  return same.find((c) => !hasHeaders(c)) ?? same[0];
}

function connectorFor(app: App, connectors: Connector[], codex: CodexServer[]): Connector {
  const saved = appConnector(app, connectors);
  if (saved) return { ...saved, enabled: true };
  const taken = new Set([...connectors.map((c) => connectorKey(c.name)), ...codex.filter((s) => !isUrlOf(app, s.url)).map((s) => s.name)]);
  let name = app.name;
  for (let n = 2; taken.has(connectorKey(name)); n++) name = `${app.name} ${n}`;
  return { id: newId(), name, kind: "url", url: app.url, enabled: true };
}

export const loginKey = (l: Login) => `${l.agent}|${l.alterProfile}`;
const rowKey = (app: string, l: Login) => `${app}|${loginKey(l)}`;

export function localLogins(connections: Connection[]) {
  const logins = new Map<string, NamedLogin>();
  for (const c of connections) {
    if (!isLocalAgentUrl(c.baseUrl)) continue;
    const login: Login = { agent: isCodexUrl(c.baseUrl) ? "codex" : "claude", alterProfile: profileOf(c) };
    logins.set(loginKey(login), { ...login, label: connectionLabel({ ...c, name: "", apiKey: "" }) });
  }
  return [...logins.values()];
}

export function useApps(connectors: Connector[], change: (edit: (list: Connector[]) => Connector[]) => void) {
  const [signins, setSignins] = useState(() =>
    Object.fromEntries(Object.entries(storage.loadAppSignins())
      .filter(([, row]) => row.state !== "error" || row.before)
      .map(([key, row]) => [key, row.state === "error" ? { ...row, state: "checking" as const, message: "" } : row])));
  const [codexServers, setCodexServers] = useState<CodexServer[]>([]);
  const [leaving, setLeaving] = useState<string[]>([]);
  const heard = useRef(new Set<string>());
  const latest = useRef(signins);
  latest.current = signins;
  const changeRef = useRef(change);
  changeRef.current = change;
  useEffect(() => {
    storage.saveAppSignins(signins);
  }, [signins]);
  const put = useCallback(({ app, agent, alterProfile, state, message }: AppSignin) => {
    const key = rowKey(app, { agent, alterProfile });
    heard.current.add(key);
    setSignins((all) => ({ ...all, [key]: { app, agent, alterProfile, state, message, before: state === "connected" || !!all[key]?.before } }));
  }, []);
  const loadCodexServers = useCallback(async () => {
    const servers = (await invoke<CodexServer[]>("codex_config_servers").catch(() => null)) ?? [];
    setCodexServers((last) => (JSON.stringify(last) === JSON.stringify(servers) ? last : servers));
    return servers;
  }, []);
  useEffect(() => void loadCodexServers(), [loadCodexServers]);
  const add = useCallback((name: string) => void loadCodexServers().then((codex) => changeRef.current((list) => {
    const added = APPS.map((app) => connectorFor(app, list, codex)).find((c) => connectorKey(c.name) === name);
    if (!added) return list;
    return list.some((c) => c.id === added.id) ? list.map((c) => (c.id === added.id ? added : c)) : [...list, added];
  })), [loadCodexServers]);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    void listen<AppSignin & { signedIn: boolean }>("alter://app-signin", ({ payload }) => {
      if (gone) return;
      put(payload);
      if (payload.signedIn) add(payload.app);
    }).then((un) => (gone ? un() : (stop = un))).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, [put, add]);

  const keyOf = (app: App) => connectorKey(connectorFor(app, connectors, codexServers).name);
  const signin = (app: App, login: Login): AppSignin | undefined => signins[rowKey(keyOf(app), login)];
  const checked = connectorServers(APPS.filter((app) => {
    const saved = appConnector(app, connectors);
    if (saved) return !hasHeaders(saved);
    return Object.values(signins).some((row) => row.app === keyOf(app) && row.state === "waiting");
  }).map((app) => connectorFor(app, connectors, codexServers)));

  const check = (logins: Login[]) => {
    void loadCodexServers();
    if (!logins.length || !Object.keys(checked).length) return;
    void invoke<AppSignin[]>("app_signin_states", { mcp: checked, logins }).then((rows) => {
      for (const row of rows ?? []) {
        const key = rowKey(row.app, row);
        const last = latest.current[key];
        if (!heard.current.has(key) && (row.state !== "checking" || !last || last.state === "waiting")) {
          put(row);
          if (row.state === "connected" && last?.state === "waiting") add(row.app);
        }
      }
    }).catch(() => {});
  };
  const checkAgain = async (app: App, { agent, alterProfile }: Login) => {
    const connector = connectorFor(app, connectors, codexServers);
    const login = { agent, alterProfile };
    const row = { app: connectorKey(connector.name), ...login };
    put({ ...row, state: "checking", message: "" });
    await invoke("app_signin_states", { mcp: connectorServers([connector]), logins: [login] })
      .catch((e) => put({ ...row, state: "error", message: String(e) }));
  };
  const signIn = async (app: App, { label, ...login }: NamedLogin) => {
    const connector = connectorFor(app, connectors, await loadCodexServers());
    const row = { app: connectorKey(connector.name), ...login };
    if (!(appConnector(app, connectors) && signin(app, login)?.before) && !(await confirmDialog(
      `Connect ${app.name} to ${label}?\n\nChats can then read and change data in ${app.name}. In Auto mode this happens without asking you first.`,
      { confirmLabel: "Connect" },
    ))) return;
    put({ ...row, state: "waiting", message: "" });
    await invoke("app_signin_start", { mcp: connectorServers([connector]), login })
      .catch((e) => put({ ...row, state: "error", message: String(e) }));
  };
  const cancel = async (app: App, login: Login) => {
    const name = keyOf(app);
    const key = rowKey(name, login);
    await invoke("app_signin_cancel", { name, login: { agent: login.agent, alterProfile: login.alterProfile } }).catch(() => {});
    setSignins((all) => (all[key]?.state === "waiting" ? { ...all, [key]: { ...all[key], state: "signedOut" } } : all));
  };
  const held = (app: App, offered: Login[]): Login[] => {
    const rows = Object.values(latest.current).filter((row) => row.app === keyOf(app));
    return [
      ...rows.filter((row) => ["connected", "waiting", "checking"].includes(row.state) || (row.state === "error" && row.before)),
      ...offered.filter((login) => !rows.some((row) => loginKey(row) === loginKey(login))),
    ];
  };
  const disconnect = async (app: App, offered: Login[], edited?: Connector) => {
    const connector = appConnector(app, connectors);
    const name = keyOf(app);
    if (!connector || leaving.includes(name)) return false;
    const used = held(app, offered);
    const terminal = [...new Set(used.filter((login) => !login.alterProfile).map((login) => (login.agent === "codex" ? "Codex" : "Claude Code")))].join(" and ");
    const notes = [
      edited ? `Save the new details of ${app.name}? This ends the sign in made with the old ones.` : `Disconnect ${app.name}? Chats can no longer use it.`,
      terminal && `If you use the same ${app.name} sign in with ${terminal} in Terminal, it ends there too.`,
      !edited && used.some((login) => login.agent === "codex") && `Codex only removes the sign in from this computer. To end its access fully, also remove Codex in the settings of ${app.name}.`,
    ].filter(Boolean).join("\n\n");
    if (!(await confirmDialog(notes, edited ? { confirmLabel: "Save" } : { confirmLabel: "Disconnect", destructive: true }))) return false;
    setLeaving((all) => [...all, name]);
    try {
      for (const { agent, alterProfile } of used) {
        try {
          await invoke("app_signin_out", { mcp: connectorServers([{ ...connector, enabled: true }]), login: { agent, alterProfile } });
        } catch (e) {
          const anyway = edited ? "save the new details" : `remove ${app.name} from Alter`;
          if (!(await confirmDialog(`${e}\n\nOr ${anyway} now. The sign in then stays in ${agent === "codex" ? "Codex" : "Claude Code"}.`, { confirmLabel: edited ? "Save" : "Remove", destructive: true }))) return false;
        }
      }
      changeRef.current((list) => (edited ? list.map((c) => (c.id === connector.id ? edited : c)) : list.filter((c) => c.id !== connector.id)));
      setSignins((all) => Object.fromEntries(Object.entries(all).filter(([, row]) => row.app !== name)));
      return true;
    } finally {
      setLeaving((all) => all.filter((x) => x !== name));
    }
  };
  return { codexNames: codexServers.map((s) => connectorKey(s.name)), signin, check, checked: JSON.stringify(checked), signIn, checkAgain, cancel, held, disconnect, leaving: (app: App) => leaving.includes(keyOf(app)) };
}
