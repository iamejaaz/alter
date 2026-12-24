import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import { focusNear } from "../lib/focusNear";
import Row, { action, field, SettingsHeading } from "./SettingsRow";

interface Plugin {
  name: string;
  title: string;
  description: string;
  version: string;
  source: string;
  skills: string[];
  skipped: string[];
}

const count = (n: number) => `${n} skill${n === 1 ? "" : "s"}`;

const AVAILABLE = [
  { name: "alter-frappe", title: "Frappe", description: "Set up a bench, debug, contribute and review pull requests in Frappe apps.", source: "https://github.com/iamejaaz/alter-frappe" },
  { name: "alter-frappe-support", title: "Frappe Support", description: "Diagnose helpdesk tickets, reproduce them on a bench and draft the reply.", source: "https://github.com/iamejaaz/alter-frappe-support" },
];

export default function PluginsPage({ active, onChange }: { active: boolean; onChange?: () => void }) {
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => invoke<Plugin[]>("plugin_list").then(setPlugins).catch(() => {});
  useEffect(() => {
    if (active) void load();
  }, [active]);
  if (!active) return null;

  const install = async (from: string, key: string) => {
    setBusy(key);
    setNote(null);
    try {
      const plugin = await invoke<Plugin>("plugin_install", { source: from });
      const kept = plugin.skipped.length ? ` Not installed because you already have your own: ${plugin.skipped.join(", ")}.` : "";
      setNote({ ok: true, text: `${plugin.title} is installed with ${count(plugin.skills.length)}.${kept}` });
      if (key === "new") setSource("");
    } catch (e) {
      setNote({ ok: false, text: String(e).replace(/^Error:\s*/, "") });
    }
    await load();
    onChange?.();
    setBusy("");
  };
  const remove = async (plugin: Plugin, button: Element) => {
    const refocus = focusNear(button);
    if (!await confirmDialog(`Remove the plugin "${plugin.title}" and its ${count(plugin.skills.length)}?`, { confirmLabel: "Remove", destructive: true })) return;
    setBusy(plugin.name);
    setNote(null);
    try {
      await invoke("plugin_remove", { name: plugin.name });
    } catch (e) {
      setNote({ ok: false, text: String(e).replace(/^Error:\s*/, "") });
    }
    await load();
    onChange?.();
    setBusy("");
    refocus();
  };
  const available = AVAILABLE.filter((a) => !plugins.some((p) => p.name === a.name));

  return (
    <div>
      <div className="mb-2"><SettingsHeading>Plugins</SettingsHeading></div>
      <p className="text-[0.8125rem] text-[var(--txt-dim)]">A plugin is a Git repository with a skills folder. Alter copies its skills to this computer, where Claude Code, Codex and API models can all use them.</p>
      <Row
        title={<label htmlFor="plugin-source">Add a plugin</label>}
        desc="Paste the repository link. A private repository uses your own Git sign-in."
      >
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (source.trim() && !busy) void install(source, "new");
          }}
        >
          <input id="plugin-source" value={source} onChange={(e) => setSource(e.target.value)} placeholder="https://github.com/owner/plugin" className={`${field} min-w-0 flex-1`} />
          <button type="submit" disabled={!source.trim() || !!busy} className={action}>{busy === "new" ? "Installing…" : "Install"}</button>
        </form>
        {note && <p role="status" className={`mt-2 text-[0.8125rem] ${note.ok ? "text-[var(--txt-dim)]" : "text-[var(--danger)]"}`}>{note.text}</p>}
      </Row>
      {plugins.map((plugin) => (
        <Row
          key={plugin.name}
          title={<>{plugin.title}{plugin.version && <span className="ml-2 text-[0.8125rem] font-normal text-[var(--txt-faint)]">{plugin.version}</span>}</>}
          desc={[plugin.description, plugin.skills.length ? `Skills: ${plugin.skills.join(", ")}` : "No skills installed"].filter(Boolean).join(" · ")}
          control={
            <div className="flex gap-2">
              <button disabled={!!busy || !plugin.source} onClick={() => void install(plugin.source, plugin.name)} className={action} aria-label={`Update ${plugin.title}`}>{busy === plugin.name ? "Working…" : "Update"}</button>
              <button disabled={!!busy} onClick={event => void remove(plugin, event.currentTarget)} className={action} aria-label={`Remove ${plugin.title}`}>Remove</button>
            </div>
          }
        />
      ))}
      {!plugins.length && <p className="py-4 text-sm text-[var(--txt-faint)]">No plugins installed</p>}
      {available.length > 0 && <h2 className="mt-4 text-sm font-medium text-[var(--txt-dim)]">Available</h2>}
      {available.map((a) => (
        <Row
          key={a.name}
          title={a.title}
          desc={a.description}
          control={<button disabled={!!busy} onClick={() => void install(a.source, a.name)} className={action} aria-label={`Install ${a.title}`}>{busy === a.name ? "Installing…" : "Install"}</button>}
        />
      ))}
    </div>
  );
}
