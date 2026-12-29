import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { IS_MAC, type Settings } from "../lib/store";
import { pluginValue, savePluginValue, unsaved, type ApplySettings, type Plugin, type PluginField, type PluginSection } from "../lib/pluginPages";
import { composing } from "../lib/escape";
import { isSystemKey } from "../lib/systemKeys";
import { focusNear } from "../lib/focusNear";
import { IconClose } from "./Icons";
import Row, { action, field as input } from "./SettingsRow";
import SelectField from "./SelectField";
import Switch from "./Switch";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const turns = new Map<string, number>();
const saving = new Map<string, Promise<void>>();
const shown = new Set<(place: string) => void>();

interface FieldProps {
  id: string;
  field: PluginField;
  value: string;
  unreadable: boolean;
  save: (value: string, inSettings?: boolean) => Promise<void>;
}

function SecretField({ id: place, field, value, unreadable, save }: FieldProps) {
  const id = useId();
  const [typed, setTyped] = useState(unsaved.get(place)?.text ?? "");
  const [error, setError] = useState(unsaved.get(place)?.error ?? "");
  const text = useRef(typed);
  const commit = async (inSettings = false) => {
    const next = text.current.trim();
    if (!next) return;
    text.current = "";
    const turn = (turns.get(place) ?? 0) + 1;
    turns.set(place, turn);
    const done = (saving.get(place) ?? Promise.resolve()).then(() => save(next, inSettings));
    saving.set(place, done.catch(() => {}));
    try {
      await done;
      if (turns.get(place) !== turn) return;
      unsaved.delete(place);
      if (!text.current) setTyped("");
      setError("");
    } catch (e) {
      if (turns.get(place) !== turn) return;
      text.current ||= next;
      unsaved.set(place, { text: text.current, error: reason(e) });
      setError(reason(e));
      for (const tell of shown) tell(place);
    }
  };
  const latest = useRef(commit);
  const failed = useRef(false);
  failed.current = !!error;
  latest.current = commit;
  useEffect(() => () => { if (!failed.current) void latest.current(); }, []);
  useEffect(() => {
    const tell = (at: string) => {
      const left = at === place && !text.current ? unsaved.get(place) : undefined;
      if (!left) return;
      text.current = left.text;
      setTyped(left.text);
      setError(left.error);
    };
    shown.add(tell);
    return () => { shown.delete(tell); };
  }, [place]);
  return (
    <div>
      <label htmlFor={id} className="block text-[0.8125rem] text-[var(--txt-dim)]">{field.label}</label>
      <div className="mt-1 flex gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          value={typed}
          placeholder={value ? "•••••••• saved" : field.placeholder}
          onChange={(e) => {
            setTyped(e.target.value);
            text.current = e.target.value;
            setError("");
            unsaved.delete(place);
          }}
          onBlur={() => { if (!error) void commit(); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !composing(e.nativeEvent)) void commit(); }}
          className={`${input} min-w-0 flex-1 font-mono`}
        />
        {value && !typed && <button onClick={event => void save("").then(focusNear(event.currentTarget), (e) => setError(reason(e)))} className={action} aria-label={`Clear ${field.label}`}>Clear</button>}
      </div>
      {field.description && <p className="mt-1 text-xs text-[var(--txt-dim)]">{field.description}</p>}
      {unreadable && !typed && <p role="status" className="mt-1 text-xs text-[var(--danger)]">This saved value could not be read. Enter it again.</p>}
      {error && (
        <p role="alert" className="mt-1 text-xs text-[var(--danger)]">
          {error} <button onClick={() => void commit(true)} className="text-[var(--txt)] underline">Save in Alter settings instead</button>
        </p>
      )}
    </div>
  );
}

function PlainField({ field, value, save }: FieldProps) {
  const id = useId();
  const [error, setError] = useState("");
  const set = (next: string) => void save(next).then(() => setError(""), (e) => setError(reason(e)));
  const notes = (
    <>
      {field.description && <p className="mt-1 text-xs text-[var(--txt-dim)]">{field.description}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-[var(--danger)]">{error}</p>}
    </>
  );
  if (field.type === "switch") {
    return (
      <div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[0.8125rem] text-[var(--txt-dim)]">{field.label}</span>
          <Switch label={field.label} on={value === "1"} onChange={() => set(value === "1" ? "" : "1")} />
        </div>
        {notes}
      </div>
    );
  }
  return (
    <div>
      <label htmlFor={field.type === "text" ? id : undefined} className="block text-[0.8125rem] text-[var(--txt-dim)]">{field.label}</label>
      {field.type === "text" && <input id={id} value={value} placeholder={field.placeholder} onChange={(e) => set(e.target.value)} className={`${input} mt-1`} />}
      {field.type === "choice" && (
        <SelectField className="mt-1" title={field.label} value={value} onChange={set}
          options={[{ value: "", label: field.placeholder || "Not set" }, ...field.options]} />
      )}
      {field.type === "folder" && (
        <div className="mt-1 flex items-center gap-2">
          <div className="flex h-[calc(2rem+2px)] min-w-0 flex-1 items-center rounded-lg bg-[var(--input)] pl-2.5 pr-1">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--txt-dim)]" title={value || undefined}>{value || "not set"}</code>
            {value && (
              <button onClick={event => { const refocus = focusNear(event.currentTarget); set(""); refocus(); }} aria-label={`Clear ${field.label} folder`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
                <IconClose />
              </button>
            )}
          </div>
          <button
            aria-label={`Choose the ${field.label} folder`}
            onClick={async () => {
              const picked = await open({ directory: true, title: `Select the ${field.label} folder` });
              if (typeof picked === "string") set(picked);
            }}
            className={action}
          >
            Choose…
          </button>
        </div>
      )}
      {notes}
    </div>
  );
}

function ImportButton({ section, save }: { section: PluginSection; save: (field: PluginField, value: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      const found = await invoke<{ site: string; api_key: string; api_secret: string }>("import_frappe_credentials", {});
      const values: Record<string, string> = { FRAPPE_SITE: found.site, FRAPPE_API_KEY: found.api_key, FRAPPE_API_SECRET: found.api_secret };
      for (const field of section.fields) if (values[field.env]) await save(field, values[field.env]);
      setNote({ ok: true, text: "Imported from frappectl." });
    } catch (e) {
      setNote({ ok: false, text: reason(e) });
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button onClick={() => void run()} disabled={busy} className={action}>{busy ? "Importing…" : "Import from fr"}</button>
      {note && <span role="status" className={`text-xs ${note.ok ? "text-[var(--ok)]" : "text-[var(--danger)]"}`}>{note.text}</span>}
    </div>
  );
}

export default function PluginPage({ plugin, settings, apply, unreadable }: { plugin: Plugin; settings: Settings; apply: ApplySettings; unreadable: string[] }) {
  const save = (field: PluginField, value: string, inSettings?: boolean) => savePluginValue(apply, plugin.name, field, value, inSettings);
  return (
    <div>
      {plugin.page?.description && <p className="text-[0.8125rem] text-[var(--txt-dim)]">{plugin.page.description}</p>}
      <p className="text-[0.8125rem] text-[var(--txt-dim)]">This page comes from the plugin {plugin.title}. Every agent that Alter starts can read these values. Secrets are kept in the system credential store.</p>
      {plugin.page?.sections.map((section, i) => (
        <Row key={i} title={section.title || plugin.page?.title} desc={section.description || undefined}
          control={section.import && IS_MAC ? <ImportButton section={section} save={save} /> : undefined}>
          <div className="space-y-2.5">
            {section.fields.map((field) => {
              const value = pluginValue(settings, plugin.name, field);
              const Field = field.type === "secret" || isSystemKey(value) ? SecretField : PlainField;
              return <Field key={field.key} id={`${plugin.name}/${field.key}`} field={field} value={value} unreadable={unreadable.includes(`${plugin.name}/${field.key}`)} save={(next, inSettings) => save(field, next, inSettings)} />;
            })}
          </div>
        </Row>
      ))}
    </div>
  );
}
