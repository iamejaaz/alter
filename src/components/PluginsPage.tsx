import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import { focusNear } from "../lib/focusNear";
import type { Plugin } from "../lib/pluginPages";
import OpenIn from "./OpenIn";
import Row, { action, field, SettingsHeading } from "./SettingsRow";

const count = (n: number) => `${n} skill${n === 1 ? "" : "s"}`;

const AVAILABLE = [
  { name: "alter-frappe", title: "Frappe", description: "Set up a bench, debug, contribute and review pull requests in Frappe apps.", source: "https://github.com/iamejaaz/alter-frappe" },
  { name: "alter-frappe-support", title: "Frappe Support", description: "Diagnose helpdesk tickets, reproduce them on a bench and draft the reply.", source: "https://github.com/iamejaaz/alter-frappe-support" },
];

interface Props {
  active: boolean;
  onChange?: () => void;
  hasValues: (plugin: Plugin) => boolean;
  onForget: (plugin: Plugin) => Promise<void>;
  onSettings: (name: string) => void;
  onOpenFolder: (dir: string) => void;
}

export default function PluginsPage({ active, onChange, hasValues, onForget, onSettings, onOpenFolder }: Props) {
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState("");
  const [name, setName] = useState("");
  const [made, setMade] = useState("");
  const [createError, setCreateError] = useState("");
  const [note, setNote] = useState<{ key: string; ok: boolean; text: string } | null>(null);
  const load = () => invoke<Plugin[]>("plugin_list").then(setPlugins).catch(() => {});
  useEffect(() => {
    if (active) void load();
  }, [active]);
  const refocus = useRef<() => void>();
  useEffect(() => {
    if (busy) return;
    refocus.current?.();
    refocus.current = undefined;
  }, [busy]);
  if (!active) return null;

  const install = async (from: string, key: string, place: Element) => {
    refocus.current = focusNear(place);
    setBusy(key);
    setNote(null);
    try {
      const plugin = await invoke<Plugin>("plugin_install", { source: from });
      const kept = plugin.skipped.length ? ` Not installed because you already have your own: ${plugin.skipped.join(", ")}.` : "";
      const replaced = plugin.replaced?.length ? ` It replaced your own ${plugin.replaced.join(", ")}. Your copy comes back when you remove the plugin.` : "";
      const done = plugins.some((p) => p.name === plugin.name) ? `was updated${plugin.version && ` to version ${plugin.version}`} and has` : "is installed with";
      setNote({ key: key === "new" || key === "create" ? "new" : plugin.name, ok: true, text: `${plugin.title} ${done} ${count(plugin.skills.length)}.${kept}${replaced}` });
      if (key === "new") setSource("");
    } catch (e) {
      setNote({ key: key === "create" ? "new" : key, ok: false, text: String(e).replace(/^Error:\s*/, "") });
    }
    await load();
    onChange?.();
    setBusy("");
  };
  const create = async (form: Element) => {
    refocus.current = focusNear(form);
    setBusy("create");
    setNote(null);
    setMade("");
    setCreateError("");
    try {
      const dir = await invoke<string>("plugin_create", { title: name.trim() });
      setMade(dir);
      setName("");
      await install(dir, "create", form);
    } catch (e) {
      setCreateError(String(e).replace(/^Error:\s*/, ""));
      setBusy("");
    }
  };
  const remove = async (plugin: Plugin, button: Element) => {
    const place = focusNear(button);
    if (!await confirmDialog(`Remove the plugin "${plugin.title}" and its ${count(plugin.skills.length)}?${hasValues(plugin) ? " Its saved settings and secrets are deleted too." : ""}`, { confirmLabel: "Remove", destructive: true })) return;
    refocus.current = place;
    setBusy(plugin.name);
    setNote(null);
    try {
      await invoke("plugin_remove", { name: plugin.name });
      await onForget(plugin);
    } catch (e) {
      setNote({ key: plugin.name, ok: false, text: String(e).replace(/^Error:\s*/, "") });
    }
    await load();
    onChange?.();
    setBusy("");
  };
  const noteOf = (key: string) => note?.key === key && <p role="status" className={`text-[0.8125rem] [overflow-wrap:anywhere] ${key === "new" ? "mt-2 " : ""}${note.ok ? "text-[var(--txt-dim)]" : "text-[var(--danger)]"}`}>{note.text}</p>;
  const available = AVAILABLE.filter((a) => !plugins.some((p) => p.name === a.name));

  return (
    <div>
      <div className="mb-2"><SettingsHeading>Plugins</SettingsHeading></div>
      <p className="text-[0.8125rem] text-[var(--txt-dim)]">A plugin is a folder or Git repository with skills and, if it needs one, its own settings page. Alter copies its skills to this computer, where Claude Code, Codex and API models can all use them.</p>
      <Row
        title={<label htmlFor="plugin-source">Add a plugin</label>}
        desc="Paste a repository link or a folder path. A private repository uses your own Git sign-in."
      >
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (source.trim() && !busy) void install(source, "new", e.currentTarget);
          }}
        >
          <input id="plugin-source" value={source} onChange={(e) => setSource(e.target.value)} placeholder="https://github.com/owner/plugin" className={`${field} min-w-0 flex-1`} />
          <button type="submit" disabled={!source.trim() || !!busy} className={action}>{busy === "new" ? "Installing…" : "Install"}</button>
        </form>
        {noteOf("new")}
      </Row>
      <Row
        title={<label htmlFor="plugin-name">Create a plugin</label>}
        desc="Makes a folder with a starter skill and its own settings page. Then ask an agent to shape it, or edit the files yourself."
      >
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !busy) void create(e.currentTarget);
          }}
        >
          <input id="plugin-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="My plugin" className={`${field} min-w-0 flex-1`} />
          <button type="submit" disabled={!name.trim() || !!busy} className={action}>{busy === "create" ? "Creating…" : "Create plugin"}</button>
        </form>
        {createError && <p role="alert" className="mt-2 text-[0.8125rem] text-[var(--danger)]">{createError}</p>}
        {made && (
          <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-[0.8125rem] text-[var(--txt-dim)]">
            <span className="min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]">Made in {made}. After a change, choose Update here to see it.</span>
            <button onClick={() => onOpenFolder(made)} className={action}>Open in a chat</button>
            <OpenIn cwd={made} onError={setCreateError} className={action}>Open folder</OpenIn>
          </div>
        )}
      </Row>
      {plugins.map((plugin) => (
        <Row
          key={plugin.name}
          title={<>{plugin.title}{plugin.version && <span className="ml-2 text-[0.8125rem] font-normal text-[var(--txt-faint)]">{plugin.version}</span>}</>}
          desc={[plugin.description, plugin.skills.length ? `Skills: ${plugin.skills.join(", ")}` : "No skills installed", plugin.sites?.length ? `Buttons on ${plugin.sites.map((site) => site.replace("https://", "")).join(", ")}` : ""].filter(Boolean).join(" · ")}
          control={
            <div className="flex gap-2">
              {plugin.page && <button onClick={() => onSettings(plugin.name)} className={action} aria-label={`Settings of ${plugin.title}`}>Settings</button>}
              <button disabled={!!busy || !plugin.source} onClick={event => void install(plugin.source, plugin.name, event.currentTarget)} className={action} aria-label={`Update ${plugin.title}`}>{busy === plugin.name ? "Working…" : "Update"}</button>
              <button disabled={!!busy} onClick={event => void remove(plugin, event.currentTarget)} className={action} aria-label={`Remove ${plugin.title}`}>Remove</button>
            </div>
          }
        >
          {noteOf(plugin.name)}
        </Row>
      ))}
      {!plugins.length && <p className="py-4 text-sm text-[var(--txt-faint)]">No plugins installed</p>}
      {available.length > 0 && <h2 className="mt-4 text-sm font-medium text-[var(--txt-dim)]">Available</h2>}
      {available.map((a) => (
        <Row
          key={a.name}
          title={a.title}
          desc={a.description}
          control={<button disabled={!!busy} onClick={event => void install(a.source, a.name, event.currentTarget)} className={action} aria-label={`Install ${a.title}`}>{busy === a.name ? "Installing…" : "Install"}</button>}
        >
          {noteOf(a.name)}
        </Row>
      ))}
    </div>
  );
}
