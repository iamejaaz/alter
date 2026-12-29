import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "./store";
import { dropKey, isSystemKey } from "./systemKeys";

export interface PluginField {
  key: string;
  label: string;
  type: "text" | "secret" | "folder" | "switch" | "choice";
  description: string;
  placeholder: string;
  options: { value: string; label: string }[];
  env: string;
}

export interface PluginSection {
  title: string;
  description: string;
  import: boolean;
  fields: PluginField[];
}

export interface Plugin {
  name: string;
  title: string;
  description: string;
  version: string;
  source: string;
  skills: string[];
  skipped: string[];
  replaced?: string[];
  sites?: string[];
  page?: { title: string; description: string; sections: PluginSection[] } | null;
}

export type ApplySettings = (edit: (s: Settings) => Settings) => Settings | null;

const bench = (version: string) => ({
  get: (s: Settings) => s.reproBenches?.[version],
  clear: (s: Settings): Settings => ({ ...s, reproBenches: Object.fromEntries(Object.entries(s.reproBenches ?? {}).filter(([name]) => name !== version)) }),
});
const plain = (name: "mariadbRootPassword" | "frappeSite" | "frappeApiKey" | "frappeApiSecret") => ({
  get: (s: Settings) => s[name],
  clear: (s: Settings): Settings => ({ ...s, [name]: undefined }),
});
const EARLIER: Record<string, { get: (s: Settings) => string | undefined; clear: (s: Settings) => Settings }> = {
  ALTER_REPRO_DEVELOP: bench("develop"),
  ALTER_REPRO_VERSION_16: bench("version-16"),
  ALTER_REPRO_VERSION_15: bench("version-15"),
  MYSQL_ROOT_PASSWORD: plain("mariadbRootPassword"),
  FRAPPE_SITE: plain("frappeSite"),
  FRAPPE_API_KEY: plain("frappeApiKey"),
  FRAPPE_API_SECRET: plain("frappeApiSecret"),
};

export const earlierValues = (s: Settings) =>
  Object.fromEntries(Object.entries(EARLIER).map(([name, place]) => [name, place.get(s)?.trim() || ""]).filter(([, value]) => value));

const earlier = (s: Settings, field: PluginField) => EARLIER[field.env]?.get(s)?.trim() || "";
const saved = (s: Settings, plugin: string, key: string) => s.pluginValues?.[plugin]?.[key] ?? "";
export const pluginValue = (s: Settings, plugin: string, field: PluginField) => earlier(s, field) || saved(s, plugin, field.key);

function withValue(s: Settings, plugin: string, field: PluginField, value: string): Settings {
  const next = EARLIER[field.env]?.get(s) ? EARLIER[field.env].clear(s) : s;
  const { [field.key]: _, ...rest } = s.pluginValues?.[plugin] ?? {};
  return { ...next, pluginValues: { ...s.pluginValues, [plugin]: value ? { ...rest, [field.key]: value } : rest } };
}

const drop = (value: string) => (isSystemKey(value) ? dropKey(value).catch(() => {}) : undefined);

async function protect(plugin: string, field: PluginField, value: string) {
  const reference = await invoke<string>("store_connector_values", { url: null, values: { [`${plugin}/${field.key}`]: value } });
  if (!reference || !isSystemKey(reference)) throw new Error("The system credential store is unavailable.");
  return reference;
}

export async function savePluginValue(apply: ApplySettings, plugin: string, field: PluginField, value: string, inSettings = false) {
  const next = field.type === "secret" && value && !inSettings ? await protect(plugin, field, value) : value;
  let before = "";
  const done = apply((s) => {
    before = saved(s, plugin, field.key);
    return withValue(s, plugin, field, next);
  });
  if (!done) {
    if (next !== value) await drop(next);
    throw new Error("Could not save settings.");
  }
  if (before !== next) await drop(before);
}

const fieldsOf = (plugin: Plugin) => plugin.page?.sections.flatMap((section) => section.fields) ?? [];
export const hasPluginValues = (s: Settings, plugin: Plugin) =>
  Object.keys(s.pluginValues?.[plugin.name] ?? {}).length > 0 || fieldsOf(plugin).some((field) => pluginValue(s, plugin.name, field));

export const unsaved = new Map<string, { text: string; error: string }>();

export async function forgetPlugin(apply: ApplySettings, plugin: Plugin) {
  let before: string[] = [];
  const done = apply((s) => {
    const { [plugin.name]: values, ...rest } = s.pluginValues ?? {};
    before = Object.values(values ?? {});
    const cleared = fieldsOf(plugin).reduce((all, field) => (EARLIER[field.env]?.get(all) ? EARLIER[field.env].clear(all) : all), s);
    return { ...cleared, pluginValues: rest };
  });
  for (const place of [...unsaved.keys()]) if (place.startsWith(`${plugin.name}/`)) unsaved.delete(place);
  if (done) await Promise.all(before.map(drop));
}

let moving = Promise.resolve();

async function moveNow(read: () => Settings, plugins: Plugin[], apply: ApplySettings) {
  const found: { plugin: string; field: PluginField; value: string; next: string }[] = [];
  const taken = new Set<string>();
  const now = read();
  for (const { name, page } of plugins) {
    for (const field of page?.sections.flatMap((section) => section.fields) ?? []) {
      const value = earlier(now, field);
      if (!value || taken.has(field.env)) continue;
      taken.add(field.env);
      found.push({ plugin: name, field, value, next: value });
    }
  }
  if (!found.length) return;
  const created: string[] = [];
  try {
    for (const item of found) {
      if (item.field.type !== "secret") continue;
      item.next = await protect(item.plugin, item.field, item.value);
      created.push(item.next);
    }
  } catch {
    await Promise.all(created.map(drop));
    return;
  }
  const replaced: string[] = [];
  const done = apply((s) => found.reduce((all, { plugin, field, value, next }) => {
    if (earlier(all, field) !== value) return all;
    replaced.push(saved(all, plugin, field.key));
    return withValue(all, plugin, field, next);
  }, s));
  const text = done ? JSON.stringify(done) : "";
  await Promise.all([...created, ...(done ? replaced : [])].filter((value) => !text.includes(value)).map(drop));
}

export const moveEarlierValues = (read: () => Settings, plugins: Plugin[], apply: ApplySettings) =>
  (moving = moving.then(() => moveNow(read, plugins, apply)).catch(() => {}));
