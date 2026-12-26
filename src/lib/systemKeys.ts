import { invoke } from "@tauri-apps/api/core";
import { connectorLine, type Connection, type Connector, type Settings } from "./store";

const REFERENCE = /alter-keyring:[\w-]+/g;
const HIDDEN = "••••••••";

export const isSystemKey = (value: string) => value.startsWith("alter-keyring:");
export const dropKey = (reference: string) => invoke("delete_api_key", { reference });

type Field = "headers" | "env";
export const secretField = (c: Connector): Field => (c.kind === "url" ? "headers" : "env");
const lines = (c: Connector) => (c[secretField(c)] ?? "").split("\n").map((text) => ({ text, pair: text.match(connectorLine[secretField(c)]) }));
const plain = (value?: string) => !!value?.trim() && !isSystemKey(value.trim());

export const hasPlainValues = (c: Connector) => lines(c).some(({ pair }) => plain(pair?.[2]));
export const hasSystemValues = (c: Connector) => lines(c).some(({ pair }) => !!pair && isSystemKey(pair[2].trim()));
const references = (connectors: Connector[]) => new Set(connectors.flatMap((c) => `${c.headers ?? ""}\n${c.env ?? ""}`.match(REFERENCE) ?? []));

export type ConnectorForm = Connector & { system?: boolean };

const shown = (text?: string) => text?.replace(REFERENCE, HIDDEN);
export const connectorForm = (c: Connector): ConnectorForm => ({ ...c, headers: shown(c.headers), env: shown(c.env), system: !hasPlainValues(c) });

export function typedValues({ system: _, ...c }: ConnectorForm, saved?: Connector): Connector {
  const field = secretField(c);
  const other = field === "env" ? "headers" : "env";
  const kept = new Map((saved?.[field] ?? "").split("\n").flatMap((line) => {
    const pair = line.match(connectorLine[field]);
    return pair && isSystemKey(pair[2].trim()) ? [[pair[1], pair[2].trim()] as const] : [];
  }));
  return { ...c, [other]: saved?.[other], [field]: c[field]?.split("\n").map((line) => {
    const pair = line.match(connectorLine[field]);
    const reference = pair && pair[2].trim() === HIDDEN && kept.get(pair[1]);
    return reference ? line.replace(HIDDEN, reference) : line;
  }).join("\n") };
}

const origin = (url?: string) => { try { return new URL(url?.trim() ?? "").origin; } catch { return ""; } };

export function valuesProblem(c: Connector, system: boolean, saved?: Connector) {
  for (const { text, pair } of lines(c)) {
    if (text.includes("•") || (!system && pair && isSystemKey(pair[2].trim()))) return pair ? `Enter the value of ${pair[1]} again.` : "Enter the hidden value again.";
    if (c.codexOnly && pair && !pair[2].trim()) return `Enter the value of ${pair[1]}.`;
    if (text.trim() && !pair && !text.trim().startsWith("#")) return c.kind === "url" ? "Write each line as Name: value." : "Write each line as KEY=value.";
  }
  if (c.kind === "url" && hasSystemValues(c) && origin(c.url) !== origin(saved?.url)) return "The address changed. Enter the values again.";
  return "";
}

export async function protectConnector(c: Connector): Promise<Connector> {
  if (!hasPlainValues(c)) return c;
  const field = secretField(c);
  const values = Object.fromEntries(lines(c).flatMap(({ pair }) => (pair?.[2].trim() ? [[pair[1], pair[2].trim()]] : [])));
  const reference = await invoke<string>("store_connector_values", { url: c.kind === "url" ? c.url?.trim() : null, values });
  if (!reference || !isSystemKey(reference)) throw new Error("The system credential store is unavailable.");
  return { ...c, [field]: lines(c).map(({ text, pair }) => {
    const value = pair?.[2].trim();
    return value ? text.slice(0, text.lastIndexOf(value)) + reference : text;
  }).join("\n") };
}

export function dropUnused(before: Connector[], after: Connector[]) {
  const used = references(after);
  return Promise.all([...references(before)].filter((reference) => !used.has(reference)).map((reference) => dropKey(reference).catch(() => {})));
}

const movableKey = (c: Connection) => plain(c.apiKey) && (c.baseUrl.startsWith("claude-code") || !!origin(c.baseUrl));
const movableConnector = (c: Connector) => hasPlainValues(c) && (c.kind === "command" || !!origin(c.url));

export const plainCount = (s: Settings, kind: "connections" | "connectors") =>
  kind === "connections" ? (s.connections ?? []).filter(movableKey).length : (s.connectors ?? []).filter(movableConnector).length;

export async function moveToSystem(settings: Settings, kind: "connections" | "connectors", apply: (edit: (s: Settings) => Settings) => Settings | null) {
  const created: string[] = [];
  const keys = new Map<string, string>();
  const connectors = new Map<string, Connector>();
  const drop = (list: string[]) => Promise.all(list.map((reference) => dropKey(reference).catch(() => {})));
  try {
    for (const c of kind === "connections" ? (settings.connections ?? []).filter(movableKey) : []) {
      const reference = await invoke<string>("store_api_key", { url: c.baseUrl, key: c.apiKey });
      if (!reference || !isSystemKey(reference)) throw new Error("The system credential store is unavailable.");
      created.push(reference);
      keys.set(`${c.id}\n${c.apiKey}`, reference);
    }
    for (const c of kind === "connectors" ? (settings.connectors ?? []).filter(movableConnector) : []) {
      const next = await protectConnector(c);
      created.push(...references([next]));
      connectors.set(JSON.stringify(c), next);
    }
    const moved = apply((s) => {
      const top = keys.get(`${s.activeConnectionId}\n${s.apiKey}`);
      return {
        ...s,
        ...(top && { apiKey: top }),
        connections: s.connections?.map((c) => ({ ...c, apiKey: keys.get(`${c.id}\n${c.apiKey}`) ?? c.apiKey })),
        connectors: s.connectors?.map((c) => connectors.get(JSON.stringify(c)) ?? c),
      };
    });
    if (!moved) throw new Error("Could not save settings, so your keys stay where they were.");
    const text = JSON.stringify(moved);
    await drop([...created, ...references(settings.connectors ?? [])].filter((reference) => !text.includes(reference)));
  } catch (error) {
    await drop(created);
    throw error;
  }
}
